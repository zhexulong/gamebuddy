use crate::failure::{SetupError, SetupFailure, SetupResult};
use crate::layout::{
    GENERATIONS_DIRECTORY_NAME, LAUNCHER_ENTRY_RELATIVE_PATH, POINTER_FILE_NAME, POINTER_SCHEMA,
    SetupLayout, ensure_current_user_owner, is_directory_like, is_reparse_metadata,
};
use crate::retention::{
    InstalledGenerationRetention, InstalledReleaseRecord, parse_pointer_document,
};
use crate::util::unique_token;
use flate2::read::DeflateDecoder;
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

pub const TRAILER_MAGIC: &[u8; 8] = b"GBPAYLD1";
const TRAILER_LENGTH: usize = 16;
const EOCD_SIGNATURE: u32 = 0x0605_4B50;
const CENTRAL_DIRECTORY_SIGNATURE: u32 = 0x0201_4B50;
const LOCAL_FILE_SIGNATURE: u32 = 0x0403_4B50;
const MAX_PAYLOAD_BYTES: u64 = 1_073_741_824;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/embedded_payload.rs"));
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtractionLimits {
    pub max_entries: usize,
    pub max_total_uncompressed_bytes: u64,
    pub max_entry_uncompressed_bytes: u64,
}

impl Default for ExtractionLimits {
    fn default() -> Self {
        Self {
            max_entries: 65_534,
            max_total_uncompressed_bytes: 2_147_483_648,
            max_entry_uncompressed_bytes: 536_870_912,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractionSummary {
    pub entries: usize,
    pub files: usize,
    pub generations: Vec<String>,
}

#[derive(Debug, Clone)]
struct ZipEntry {
    method: u16,
    crc32: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    local_header_offset: u32,
    segments: Vec<String>,
    is_dir: bool,
}

fn payload_unavailable() -> SetupError {
    SetupError::new(SetupFailure::PayloadUnavailable)
}

pub fn load_payload(explicit: Option<&Path>, current_exe: &Path) -> SetupResult<Vec<u8>> {
    if let Some(path) = explicit {
        return read_payload_file(path);
    }
    if let Some(trailer) = read_trailer_payload(current_exe)? {
        return Ok(trailer);
    }
    if let Some(embedded_payload) = embedded::EMBEDDED_PAYLOAD {
        return Ok(embedded_payload.to_vec());
    }
    let adjacent = current_exe
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("payload.zip");
    if fs::symlink_metadata(&adjacent).is_ok() {
        return read_payload_file(&adjacent);
    }
    Err(payload_unavailable())
}

pub fn read_payload_file(path: &Path) -> SetupResult<Vec<u8>> {
    let metadata = fs::symlink_metadata(path).map_err(|_| payload_unavailable())?;
    if metadata.is_dir() || is_reparse_metadata(&metadata) || metadata.len() > MAX_PAYLOAD_BYTES {
        return Err(payload_unavailable());
    }
    let file = File::open(path).map_err(|_| payload_unavailable())?;
    let mut bytes = Vec::new();
    file.take(MAX_PAYLOAD_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| payload_unavailable())?;
    if bytes.len() as u64 > MAX_PAYLOAD_BYTES {
        return Err(payload_unavailable());
    }
    Ok(bytes)
}

pub fn read_trailer_payload(executable: &Path) -> SetupResult<Option<Vec<u8>>> {
    let mut file = match File::open(executable) {
        Ok(file) => file,
        Err(_) => return Ok(None),
    };
    let file_length = match file.metadata() {
        Ok(metadata) => metadata.len(),
        Err(_) => return Ok(None),
    };
    let trailer_length = u64::try_from(TRAILER_LENGTH).map_err(|_| payload_unavailable())?;
    if file_length < trailer_length {
        return Ok(None);
    }
    let trailer_offset = i64::try_from(TRAILER_LENGTH).map_err(|_| payload_unavailable())?;
    file.seek(SeekFrom::End(-trailer_offset))
        .map_err(|_| payload_unavailable())?;
    let mut footer = [0u8; TRAILER_LENGTH];
    file.read_exact(&mut footer)
        .map_err(|_| payload_unavailable())?;
    if &footer[..8] != TRAILER_MAGIC {
        return Ok(None);
    }
    let length = u64::from_le_bytes([
        footer[8], footer[9], footer[10], footer[11], footer[12], footer[13], footer[14],
        footer[15],
    ]);
    if length == 0 || length > MAX_PAYLOAD_BYTES || length > file_length - trailer_length {
        return Err(payload_unavailable());
    }
    let payload_offset = file_length - trailer_length - length;
    file.seek(SeekFrom::Start(payload_offset))
        .map_err(|_| payload_unavailable())?;
    let payload_length = usize::try_from(length).map_err(|_| payload_unavailable())?;
    let mut payload = vec![0u8; payload_length];
    file.read_exact(&mut payload)
        .map_err(|_| payload_unavailable())?;
    Ok(Some(payload))
}

pub fn extract_archive(
    payload: &[u8],
    destination: &Path,
    limits: &ExtractionLimits,
) -> SetupResult<ExtractionSummary> {
    let entries = parse_archive(payload, limits)?;
    let metadata = fs::symlink_metadata(destination).map_err(|_| payload_unavailable())?;
    if !metadata.is_dir() || is_reparse_metadata(&metadata) {
        return Err(payload_unavailable());
    }

    let mut generations = BTreeSet::new();
    let mut files = 0usize;
    for entry in &entries {
        if entry.is_dir {
            continue;
        }
        let target = entry_target(destination, entry)?;
        ensure_parent_directories(destination, &entry.segments[..entry.segments.len() - 1])?;
        match fs::symlink_metadata(&target) {
            Ok(metadata) => {
                if metadata.is_dir() || is_reparse_metadata(&metadata) {
                    return Err(payload_unavailable());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(payload_unavailable()),
        }
        let mut file = File::create(&target).map_err(|_| payload_unavailable())?;
        extract_entry_data(payload, entry, &mut file)?;
        file.flush().map_err(|_| payload_unavailable())?;
        files += 1;
        if entry.segments.len() >= 2 && entry.segments[0].eq_ignore_ascii_case("generations") {
            generations.insert(entry.segments[1].clone());
        }
    }
    Ok(ExtractionSummary {
        entries: entries.len(),
        files,
        generations: generations.into_iter().collect(),
    })
}

fn entry_target(destination: &Path, entry: &ZipEntry) -> SetupResult<PathBuf> {
    let mut target = destination.to_path_buf();
    for segment in &entry.segments {
        target.push(segment);
    }
    let relative = target
        .strip_prefix(destination)
        .map_err(|_| payload_unavailable())?;
    if relative.as_os_str().is_empty() {
        return Err(payload_unavailable());
    }
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(payload_unavailable());
    }
    Ok(target)
}

fn ensure_parent_directories(destination: &Path, segments: &[String]) -> SetupResult<()> {
    let mut current = destination.to_path_buf();
    for segment in segments {
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if !metadata.is_dir() || is_reparse_metadata(&metadata) {
                    return Err(payload_unavailable());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current).map_err(|_| payload_unavailable())?;
            }
            Err(_) => return Err(payload_unavailable()),
        }
    }
    Ok(())
}

fn extract_entry_data(payload: &[u8], entry: &ZipEntry, target: &mut File) -> SetupResult<()> {
    let local_offset = entry.local_header_offset as usize;
    if local_offset
        .checked_add(30)
        .filter(|end| *end <= payload.len())
        .is_none()
        || read_u32(payload, local_offset) != Some(LOCAL_FILE_SIGNATURE)
    {
        return Err(payload_unavailable());
    }
    let name_length =
        read_u16(payload, local_offset + 26).ok_or_else(payload_unavailable)? as usize;
    let extra_length =
        read_u16(payload, local_offset + 28).ok_or_else(payload_unavailable)? as usize;
    let data_start = local_offset
        .checked_add(30)
        .and_then(|value| value.checked_add(name_length))
        .and_then(|value| value.checked_add(extra_length))
        .ok_or_else(payload_unavailable)?;
    let data_end = data_start
        .checked_add(entry.compressed_size as usize)
        .ok_or_else(payload_unavailable)?;
    if data_end > payload.len() {
        return Err(payload_unavailable());
    }
    let compressed = &payload[data_start..data_end];
    let mut crc = Crc32::new();
    let written = match entry.method {
        0 => {
            if entry.compressed_size != entry.uncompressed_size {
                return Err(payload_unavailable());
            }
            crc.update(compressed);
            target
                .write_all(compressed)
                .map_err(|_| payload_unavailable())?;
            compressed.len() as u64
        }
        8 => {
            let decoder = DeflateDecoder::new(compressed);
            let mut limited = decoder.take(entry.uncompressed_size as u64 + 1);
            let mut buffer = [0u8; 65_536];
            let mut total: u64 = 0;
            loop {
                let read = limited
                    .read(&mut buffer)
                    .map_err(|_| payload_unavailable())?;
                if read == 0 {
                    break;
                }
                total += read as u64;
                if total > entry.uncompressed_size as u64 {
                    return Err(payload_unavailable());
                }
                crc.update(&buffer[..read]);
                target
                    .write_all(&buffer[..read])
                    .map_err(|_| payload_unavailable())?;
            }
            total
        }
        _ => return Err(payload_unavailable()),
    };
    if written != entry.uncompressed_size as u64 {
        return Err(payload_unavailable());
    }
    if crc.finalize() != entry.crc32 {
        return Err(payload_unavailable());
    }
    Ok(())
}

fn parse_archive(payload: &[u8], limits: &ExtractionLimits) -> SetupResult<Vec<ZipEntry>> {
    parse_archive_inner(payload, limits).ok_or_else(payload_unavailable)
}

fn parse_archive_inner(payload: &[u8], limits: &ExtractionLimits) -> Option<Vec<ZipEntry>> {
    let eocd = find_eocd(payload)?;
    let disk = read_u16(payload, eocd + 4)?;
    let central_disk = read_u16(payload, eocd + 6)?;
    let entries_on_disk = read_u16(payload, eocd + 8)?;
    let entries_total = read_u16(payload, eocd + 10)?;
    let central_size = read_u32(payload, eocd + 12)?;
    let central_offset = read_u32(payload, eocd + 16)?;
    if disk != 0 || central_disk != 0 || entries_on_disk != entries_total {
        return None;
    }
    if entries_total == 0xFFFF || central_size == 0xFFFF_FFFF || central_offset == 0xFFFF_FFFF {
        return None;
    }
    let total_entries = entries_total as usize;
    if total_entries > limits.max_entries {
        return None;
    }
    let central_start = central_offset as usize;
    let central_end = central_start.checked_add(central_size as usize)?;
    if central_end > eocd || central_end > payload.len() {
        return None;
    }

    let mut entries = Vec::with_capacity(total_entries);
    let mut position = central_start;
    let mut total_uncompressed: u64 = 0;
    for _ in 0..total_entries {
        if position
            .checked_add(46)
            .filter(|end| *end <= central_end)
            .is_none()
            || read_u32(payload, position) != Some(CENTRAL_DIRECTORY_SIGNATURE)
        {
            return None;
        }
        let flags = read_u16(payload, position + 8)?;
        let method = read_u16(payload, position + 10)?;
        let crc32 = read_u32(payload, position + 16)?;
        let compressed_size = read_u32(payload, position + 20)?;
        let uncompressed_size = read_u32(payload, position + 24)?;
        let name_length = read_u16(payload, position + 28)? as usize;
        let extra_length = read_u16(payload, position + 30)? as usize;
        let comment_length = read_u16(payload, position + 32)? as usize;
        let disk_start = read_u16(payload, position + 34)?;
        let external_attributes = read_u32(payload, position + 38)?;
        let local_header_offset = read_u32(payload, position + 42)?;

        if flags & 0x0001 != 0 || flags & 0x0040 != 0 {
            return None;
        }
        if method != 0 && method != 8 {
            return None;
        }
        if disk_start != 0 {
            return None;
        }
        if compressed_size == 0xFFFF_FFFF
            || uncompressed_size == 0xFFFF_FFFF
            || local_header_offset == 0xFFFF_FFFF
        {
            return None;
        }
        let unix_mode = (external_attributes >> 16) & 0xFFFF;
        let file_type = unix_mode & 0xF000;
        if file_type == 0xA000 {
            return None;
        }
        if file_type != 0 && file_type != 0x8000 && file_type != 0x4000 {
            return None;
        }
        if external_attributes & 0x0400 != 0 {
            return None;
        }

        if uncompressed_size as u64 > limits.max_entry_uncompressed_bytes {
            return None;
        }
        total_uncompressed = total_uncompressed.checked_add(uncompressed_size as u64)?;
        if total_uncompressed > limits.max_total_uncompressed_bytes {
            return None;
        }

        let name_start = position + 46;
        let name_end = name_start.checked_add(name_length)?;
        let next = name_end
            .checked_add(extra_length)?
            .checked_add(comment_length)?;
        if next > central_end {
            return None;
        }
        let name_bytes = payload.get(name_start..name_end)?;
        let name = std::str::from_utf8(name_bytes).ok()?.to_owned();
        let (segments, is_dir) = validate_entry_name(&name)?;
        if is_dir && file_type == 0x8000 {
            return None;
        }
        if file_type == 0x4000 && !is_dir {
            return None;
        }
        entries.push(ZipEntry {
            method,
            crc32,
            compressed_size,
            uncompressed_size,
            local_header_offset,
            segments,
            is_dir,
        });
        position = next;
    }
    if position != central_end {
        return None;
    }
    Some(entries)
}

fn validate_entry_name(raw: &str) -> Option<(Vec<String>, bool)> {
    if raw.is_empty() || raw.contains('\0') || raw.contains(':') {
        return None;
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        return None;
    }
    let is_dir = raw.ends_with('/') || raw.ends_with('\\');
    let trimmed = raw.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    let mut segments = Vec::new();
    for part in trimmed.split(['/', '\\']) {
        if part.is_empty() || part == ".." {
            return None;
        }
        if part == "." {
            continue;
        }
        if part.ends_with('.') || part.ends_with(' ') {
            return None;
        }
        segments.push(part.to_owned());
    }
    if segments.is_empty() {
        if is_dir {
            return Some((segments, true));
        }
        return None;
    }
    Some((segments, is_dir))
}

fn find_eocd(payload: &[u8]) -> Option<usize> {
    if payload.len() < 22 {
        return None;
    }
    let earliest = payload.len().saturating_sub(22 + 65_535);
    let latest = payload.len() - 22;
    for position in (earliest..=latest).rev() {
        if read_u32(payload, position) == Some(EOCD_SIGNATURE) {
            let comment_length = read_u16(payload, position + 20)? as usize;
            if position.checked_add(22)?.checked_add(comment_length)? == payload.len() {
                return Some(position);
            }
        }
    }
    None
}

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

const fn make_crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut value = 0u32;
    while value < 256 {
        let mut crc = value;
        let mut bit = 0;
        while bit < 8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        table[value as usize] = crc;
        value += 1;
    }
    table
}

static CRC32_TABLE: [u32; 256] = make_crc_table();

struct Crc32 {
    state: u32,
}

impl Crc32 {
    fn new() -> Self {
        Self { state: 0xFFFF_FFFF }
    }

    fn update(&mut self, bytes: &[u8]) {
        for byte in bytes {
            let index = ((self.state ^ u32::from(*byte)) & 0xFF) as usize;
            self.state = (self.state >> 8) ^ CRC32_TABLE[index];
        }
    }

    fn finalize(self) -> u32 {
        !self.state
    }
}

pub fn lay_payload_into_program_root(payload: &[u8], layout: &SetupLayout) -> SetupResult<()> {
    layout.ensure_ordinary_ancestors(&layout.program_root)?;
    fs::create_dir_all(&layout.program_root)
        .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
    let root_metadata = fs::symlink_metadata(&layout.program_root)
        .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
    if !root_metadata.is_dir() || is_reparse_metadata(&root_metadata) {
        return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
    }
    if !ensure_current_user_owner(&layout.program_root) {
        return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
    }

    let pointer_path = layout.program_root.join(POINTER_FILE_NAME);
    let previous_pointer: Option<Vec<u8>> = match fs::symlink_metadata(&pointer_path) {
        Ok(metadata) => {
            if metadata.is_dir() || is_reparse_metadata(&metadata) {
                return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
            }
            Some(fs::read(&pointer_path).map_err(|_| SetupError::new(SetupFailure::Unhandled))?)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(SetupError::new(SetupFailure::Unhandled)),
    };
    let previous_generation =
        InstalledGenerationRetention::read_generation(previous_pointer.as_deref());

    let staging = layout
        .program_root
        .join(format!(".staging-{}", unique_token()));
    fs::create_dir(&staging).map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
    let staging_guard = StagingGuard(staging.clone());
    let summary = extract_archive(payload, &staging, &ExtractionLimits::default())?;
    verify_installed_program_root(&staging)?;
    commit_staged_tree(&staging, &layout.program_root)?;
    drop(staging_guard);

    let generations_root = layout.program_root.join(GENERATIONS_DIRECTORY_NAME);
    let keep = InstalledGenerationRetention::generation_to_keep(
        previous_generation.as_deref(),
        &summary.generations,
    );
    if let Ok(metadata) = fs::symlink_metadata(&generations_root)
        && metadata.is_dir()
        && !is_reparse_metadata(&metadata)
    {
        let read_dir = fs::read_dir(&generations_root)
            .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
        for entry in read_dir {
            let entry = entry.map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if summary
                .generations
                .iter()
                .any(|generation| generation == &name)
            {
                continue;
            }
            if keep.as_deref() == Some(name.as_str()) {
                continue;
            }
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            if is_directory_like(&metadata) {
                delete_tree_no_follow(&path)
                    .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            }
        }
    }

    InstalledGenerationRetention::write_rollback_pointer(
        &layout.program_root,
        previous_pointer.as_deref(),
        previous_generation.as_deref(),
        &summary.generations,
        &generations_root,
    )?;
    verify_installed_program_root(&layout.program_root)?;
    InstalledReleaseRecord::write(&layout.program_root)?;
    Ok(())
}

struct StagingGuard(PathBuf);

impl Drop for StagingGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn commit_staged_tree(staging: &Path, program_root: &Path) -> SetupResult<()> {
    let mut stack = vec![staging.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let entries =
            fs::read_dir(&directory).map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
        for entry in entries {
            let entry = entry.map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            if is_reparse_metadata(&metadata) {
                return Err(SetupError::new(SetupFailure::Unhandled));
            }
            if metadata.is_dir() {
                stack.push(path);
                continue;
            }
            let relative = path
                .strip_prefix(staging)
                .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            let target = program_root.join(relative);
            if let Some(parent) = target.parent() {
                ensure_program_root_parent(program_root, parent)?;
            }
            if let Ok(existing) = fs::symlink_metadata(&target)
                && (existing.is_dir() || is_reparse_metadata(&existing))
            {
                return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
            }
            if fs::rename(&path, &target).is_err() {
                if target.is_file() {
                    fs::remove_file(&target)
                        .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
                    fs::rename(&path, &target)
                        .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
                } else {
                    return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
                }
            }
        }
    }
    Ok(())
}

fn ensure_program_root_parent(program_root: &Path, parent: &Path) -> SetupResult<()> {
    let relative = parent
        .strip_prefix(program_root)
        .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
    let mut current = program_root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(segment) = component else {
            return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
        };
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if !metadata.is_dir() || is_reparse_metadata(&metadata) {
                    return Err(SetupError::new(SetupFailure::ProgramRootUnavailable));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current)
                    .map_err(|_| SetupError::new(SetupFailure::ProgramRootUnavailable))?;
            }
            Err(_) => return Err(SetupError::new(SetupFailure::ProgramRootUnavailable)),
        }
    }
    Ok(())
}

fn verify_installed_program_root(program_root: &Path) -> SetupResult<()> {
    let pointer_path = program_root.join(POINTER_FILE_NAME);
    let pointer_metadata =
        fs::symlink_metadata(&pointer_path).map_err(|_| payload_unavailable())?;
    if !pointer_metadata.is_file() || is_reparse_metadata(&pointer_metadata) {
        return Err(payload_unavailable());
    }
    let pointer_bytes = fs::read(&pointer_path).map_err(|_| payload_unavailable())?;
    let document = parse_pointer_document(&pointer_bytes).ok_or_else(payload_unavailable)?;
    if document.schema != POINTER_SCHEMA {
        return Err(payload_unavailable());
    }
    let generation = document.generation;
    if generation.trim().is_empty()
        || generation.contains("..")
        || generation.contains('/')
        || generation.contains('\\')
        || generation == "."
        || generation.contains(':')
    {
        return Err(payload_unavailable());
    }
    let generation_root = program_root
        .join(GENERATIONS_DIRECTORY_NAME)
        .join(&generation);
    let generation_metadata =
        fs::symlink_metadata(&generation_root).map_err(|_| payload_unavailable())?;
    if !generation_metadata.is_dir() || is_reparse_metadata(&generation_metadata) {
        return Err(payload_unavailable());
    }
    let launcher = program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH);
    let launcher_metadata = fs::symlink_metadata(&launcher).map_err(|_| payload_unavailable())?;
    if !launcher_metadata.is_file() || is_reparse_metadata(&launcher_metadata) {
        return Err(payload_unavailable());
    }
    Ok(())
}

fn delete_tree_no_follow(path: &Path) -> std::io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if is_reparse_metadata(&metadata) {
        if is_directory_like(&metadata) {
            return fs::remove_dir(path);
        }
        return fs::remove_file(path);
    }
    if metadata.is_dir() {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            delete_tree_no_follow(&entry.path())?;
        }
        return fs::remove_dir(path);
    }
    fs::remove_file(path)
}
#[cfg(test)]
#[path = "payload_tests.rs"]
pub(crate) mod tests;
