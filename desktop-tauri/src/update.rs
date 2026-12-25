#![cfg_attr(not(test), allow(dead_code))]

use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;
use std::cmp::Ordering;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const RELEASE_MANIFEST_SCHEMA: &str = "gamebuddy-player-release-manifest/v1";
pub const RELEASE_RECORD_SCHEMA: &str = "gamebuddy-release-record/v1";
pub const RELEASE_RECORD_FILE_NAME: &str = "release.json";
pub const INSTALLER_FILE_NAME: &str = "GameBuddy.Setup.exe";
pub const STAGING_DIRECTORY_NAME: &str = ".updates";
pub const ACTIVE_MARKER_FILE_NAME: &str = ".update-active";
pub const ACTIVE_MARKER_SCHEMA: &str = "gamebuddy-update-active/v1";
pub const ALLOWED_DOWNLOAD_HOSTS: [&str; 2] =
    ["github.com", "release-assets.githubusercontent.com"];
pub const MAX_DOWNLOAD_REDIRECTS: usize = 3;

const RELEASE_MANIFEST_ROOT_KEYS: [&str; 11] = [
    "schema",
    "version",
    "repository",
    "downloadUrl",
    "generation",
    "inventoryDigest",
    "runtimeAdmissionSha256",
    "payload",
    "configuration",
    "installer",
    "signature",
];

pub(crate) enum JsonRootError {
    NotJson,
    NotObject,
}

pub(crate) fn top_level_entries(utf8: &[u8]) -> Result<Vec<(String, Value)>, JsonRootError> {
    let parsed: Value = serde_json::from_slice(utf8).map_err(|_| JsonRootError::NotJson)?;
    if !parsed.is_object() {
        return Err(JsonRootError::NotObject);
    }
    let mut deserializer = serde_json::Deserializer::from_slice(utf8);
    let entries = deserializer
        .deserialize_map(EntriesVisitor)
        .map_err(|_| JsonRootError::NotJson)?;
    deserializer.end().map_err(|_| JsonRootError::NotJson)?;
    Ok(entries)
}

struct EntriesVisitor;

impl<'de> Visitor<'de> for EntriesVisitor {
    type Value = Vec<(String, Value)>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a JSON object")
    }

    fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
    where
        A: MapAccess<'de>,
    {
        let mut entries = Vec::new();
        while let Some(key) = map.next_key::<String>()? {
            let value = map.next_value::<Value>()?;
            entries.push((key, value));
        }
        Ok(entries)
    }
}

fn exact_keys(entries: &[(String, Value)], expected: &[&str]) -> bool {
    if entries.len() != expected.len() {
        return false;
    }
    for key in expected {
        if entries.iter().filter(|(name, _)| name == key).count() != 1 {
            return false;
        }
    }
    true
}

fn entry_value<'a>(entries: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value)
}

fn string_field<'a>(entries: &'a [(String, Value)], key: &str) -> &'a str {
    entry_value(entries, key)
        .and_then(Value::as_str)
        .unwrap_or("")
}

pub(crate) fn valid_generation(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    if parts.len() != 4 || parts[0] != "g" {
        return false;
    }
    let body = parts[1];
    let counter = parts[2];
    let suffix = parts[3];
    !body.is_empty()
        && body
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
        && !counter.is_empty()
        && counter.bytes().all(|byte| byte.is_ascii_digit())
        && suffix.len() == 32
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn parse_release_version(value: &str) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let candidate = match value.strip_prefix('v') {
        Some(rest)
            if rest
                .as_bytes()
                .first()
                .map(|byte| byte.is_ascii_digit())
                .unwrap_or(false) =>
        {
            rest
        }
        _ => value,
    };
    let core = candidate.split('-').next().unwrap_or(candidate);
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    for part in parts {
        if part.is_empty()
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || part.parse::<i32>().is_err()
        {
            return None;
        }
    }
    Some(candidate.to_owned())
}

fn split_version(value: &str) -> ([i32; 3], Option<&str>) {
    let candidate = match value.strip_prefix('v') {
        Some(rest)
            if rest
                .as_bytes()
                .first()
                .map(|byte| byte.is_ascii_digit())
                .unwrap_or(false) =>
        {
            rest
        }
        _ => value,
    };
    let (core, prerelease) = match candidate.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (candidate, None),
    };
    let mut numbers = [0_i32; 3];
    for (index, part) in core.split('.').enumerate().take(3) {
        numbers[index] = part.parse::<i32>().unwrap_or(0);
    }
    (numbers, prerelease)
}

fn numeric_identifier(value: &str) -> Option<i32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse::<i32>().ok()
}

fn compare_prerelease(left: &str, right: &str) -> Ordering {
    let left_parts: Vec<&str> = left.split('.').collect();
    let right_parts: Vec<&str> = right.split('.').collect();
    let shared = left_parts.len().min(right_parts.len());
    for index in 0..shared {
        let comparison = match (
            numeric_identifier(left_parts[index]),
            numeric_identifier(right_parts[index]),
        ) {
            (Some(left_value), Some(right_value)) => left_value.cmp(&right_value),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => left_parts[index].cmp(right_parts[index]),
        };
        if comparison != Ordering::Equal {
            return comparison;
        }
    }
    left_parts.len().cmp(&right_parts.len())
}

pub fn compare_release_versions(left: &str, right: &str) -> Ordering {
    let (left_core, left_pre) = split_version(left);
    let (right_core, right_pre) = split_version(right);
    for index in 0..3 {
        let comparison = left_core[index].cmp(&right_core[index]);
        if comparison != Ordering::Equal {
            return comparison;
        }
    }
    match (left_pre, right_pre) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(left_pre), Some(right_pre)) => compare_prerelease(left_pre, right_pre),
    }
}

fn parse_https_url_parts(url: &str) -> Option<(String, &str)> {
    let bytes = url.as_bytes();
    if bytes.len() < 8
        || !bytes[..8].eq_ignore_ascii_case(b"https://")
        || url.bytes().any(|byte| byte <= 0x20 || byte == 0x7f)
    {
        return None;
    }
    let rest = &url[8..];
    let authority_end = rest
        .find(|character| matches!(character, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let remainder = &rest[authority_end..];
    if authority.is_empty() {
        return None;
    }
    let host_port = match authority.rsplit_once('@') {
        Some((_, host_port)) => host_port,
        None => authority,
    };
    let host = if host_port.starts_with('[') {
        let close = host_port.find(']')?;
        &host_port[..=close]
    } else {
        match host_port.rsplit_once(':') {
            Some((host, port))
                if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                host
            }
            Some(_) => return None,
            None => host_port,
        }
    };
    if host.is_empty() {
        return None;
    }
    Some((host.to_ascii_lowercase(), remainder))
}

fn looks_like_repository(value: &str) -> bool {
    let parts: Vec<&str> = value.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

fn download_url_points_at_repository(url: &str, repository: &str, file: &str) -> bool {
    let Some((host, remainder)) = parse_https_url_parts(url) else {
        return false;
    };
    if host != "github.com" {
        return false;
    }
    let path = if remainder.is_empty() || remainder.starts_with('?') || remainder.starts_with('#') {
        "/"
    } else {
        remainder
            .split(|character| character == '?' || character == '#')
            .next()
            .unwrap_or("")
    };
    if !path.starts_with('/') {
        return false;
    }
    let expected_prefix = format!("/{repository}/releases/download/");
    let expected_suffix = format!("/{file}");
    path.starts_with(&expected_prefix) && path.ends_with(&expected_suffix)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseManifest {
    pub version: String,
    pub repository: String,
    pub download_url: String,
    pub generation: String,
    pub inventory_digest: String,
    pub runtime_admission_sha256: String,
    pub payload_sha256: String,
    pub payload_bytes: i64,
    pub installer_file: String,
    pub installer_bytes: i64,
    pub installer_sha256: String,
    pub signature_required: bool,
}

pub fn parse_release_manifest(utf8: &[u8]) -> Result<ReleaseManifest, &'static str> {
    let entries = match top_level_entries(utf8) {
        Ok(entries) => entries,
        Err(JsonRootError::NotJson) => return Err("not_json"),
        Err(JsonRootError::NotObject) => return Err("shape_mismatch"),
    };
    if !exact_keys(&entries, &RELEASE_MANIFEST_ROOT_KEYS) {
        return Err("shape_mismatch");
    }
    if string_field(&entries, "schema") != RELEASE_MANIFEST_SCHEMA {
        return Err("schema_mismatch");
    }
    let Some(version) = parse_release_version(string_field(&entries, "version")) else {
        return Err("version_invalid");
    };
    let repository = string_field(&entries, "repository");
    if !looks_like_repository(repository) {
        return Err("repository_invalid");
    }
    let download_url = string_field(&entries, "downloadUrl");
    if !download_url_points_at_repository(download_url, repository, INSTALLER_FILE_NAME) {
        return Err("download_url_off_repository");
    }
    let generation = string_field(&entries, "generation");
    if !valid_generation(generation) {
        return Err("generation_invalid");
    }
    let inventory_digest = string_field(&entries, "inventoryDigest");
    let runtime_admission_sha256 = string_field(&entries, "runtimeAdmissionSha256");
    if !valid_digest(inventory_digest) || !valid_digest(runtime_admission_sha256) {
        return Err("generation_digest_invalid");
    }

    let Some(payload) = entry_value(&entries, "payload").and_then(Value::as_object) else {
        return Err("payload_block_invalid");
    };
    let Some(payload_sha256) = payload
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))
    else {
        return Err("payload_block_invalid");
    };
    let Some(payload_bytes) = payload
        .get("bytes")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
    else {
        return Err("payload_block_invalid");
    };

    let Some(installer) = entry_value(&entries, "installer").and_then(Value::as_object) else {
        return Err("installer_block_invalid");
    };
    let Some(installer_sha256) = installer
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))
    else {
        return Err("installer_block_invalid");
    };
    let Some(installer_bytes) = installer
        .get("bytes")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
    else {
        return Err("installer_block_invalid");
    };
    let Some(installer_file) = installer.get("file").and_then(Value::as_str) else {
        return Err("installer_block_invalid");
    };
    if installer_bytes < payload_bytes {
        return Err("installer_smaller_than_payload");
    }

    let Some(signature) = entry_value(&entries, "signature").and_then(Value::as_object) else {
        return Err("signature_block_invalid");
    };
    let Some(signature_required) = signature.get("required").and_then(Value::as_bool) else {
        return Err("signature_block_invalid");
    };

    Ok(ReleaseManifest {
        version,
        repository: repository.to_owned(),
        download_url: download_url.to_owned(),
        generation: generation.to_owned(),
        inventory_digest: inventory_digest.to_owned(),
        runtime_admission_sha256: runtime_admission_sha256.to_owned(),
        payload_sha256: payload_sha256.to_owned(),
        payload_bytes,
        installer_file: installer_file.to_owned(),
        installer_bytes,
        installer_sha256: installer_sha256.to_owned(),
        signature_required,
    })
}

pub(crate) fn is_reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(crate) fn is_ordinary_directory(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(metadata) => metadata.is_dir() && !is_reparse(&metadata),
        Err(_) => false,
    }
}

pub(crate) fn is_ordinary_file(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(metadata) => !metadata.is_dir() && !is_reparse(&metadata),
        Err(_) => false,
    }
}

pub fn read_installed_version(program_root: &Path) -> Option<String> {
    if !is_ordinary_directory(program_root) {
        return None;
    }
    let record_path = program_root.join(RELEASE_RECORD_FILE_NAME);
    if !is_ordinary_file(&record_path) {
        return None;
    }
    let bytes = fs::read(&record_path).ok()?;
    let document: Value = serde_json::from_slice(&bytes).ok()?;
    let object = document.as_object()?;
    if object.get("schema").and_then(Value::as_str) != Some(RELEASE_RECORD_SCHEMA) {
        return None;
    }
    parse_release_version(object.get("version").and_then(Value::as_str)?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateVerdict {
    UpToDate,
    Available,
    InstalledVersionUnknown,
    ManifestUnusable,
    SourceUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateCheckResult {
    pub verdict: UpdateVerdict,
    pub installed_version: Option<String>,
    pub available_version: Option<String>,
    pub download_url: Option<String>,
    pub reason: Option<String>,
}

fn check_manifest_bytes(installed: &str, manifest_bytes: &[u8]) -> UpdateCheckResult {
    let manifest = match parse_release_manifest(manifest_bytes) {
        Ok(manifest) => manifest,
        Err(reason) => {
            return UpdateCheckResult {
                verdict: UpdateVerdict::ManifestUnusable,
                installed_version: Some(installed.to_owned()),
                available_version: None,
                download_url: None,
                reason: Some(reason.to_owned()),
            }
        }
    };
    if compare_release_versions(installed, &manifest.version) == Ordering::Less {
        UpdateCheckResult {
            verdict: UpdateVerdict::Available,
            installed_version: Some(installed.to_owned()),
            available_version: Some(manifest.version),
            download_url: Some(manifest.download_url),
            reason: None,
        }
    } else {
        UpdateCheckResult {
            verdict: UpdateVerdict::UpToDate,
            installed_version: Some(installed.to_owned()),
            available_version: Some(manifest.version),
            download_url: None,
            reason: None,
        }
    }
}

pub fn check_local_manifest(program_root: &Path, manifest_source: &Path) -> UpdateCheckResult {
    let Some(installed) = read_installed_version(program_root) else {
        return UpdateCheckResult {
            verdict: UpdateVerdict::InstalledVersionUnknown,
            installed_version: None,
            available_version: None,
            download_url: None,
            reason: None,
        };
    };
    let manifest_bytes = match fs::read(manifest_source) {
        Ok(bytes) => bytes,
        Err(_) => {
            return UpdateCheckResult {
                verdict: UpdateVerdict::SourceUnavailable,
                installed_version: Some(installed),
                available_version: None,
                download_url: None,
                reason: Some("unreachable".to_owned()),
            }
        }
    };
    check_manifest_bytes(&installed, &manifest_bytes)
}

pub fn is_redirect_status(status: u16) -> bool {
    (300..400).contains(&status)
}

pub fn allowed_download_host(url: &str) -> bool {
    let Some((host, _)) = parse_https_url_parts(url) else {
        return false;
    };
    ALLOWED_DOWNLOAD_HOSTS
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
}

pub fn next_allowed_redirect_url(
    current_url: &str,
    location: Option<&str>,
    hops_used: usize,
) -> Option<String> {
    if !allowed_download_host(current_url) || hops_used >= MAX_DOWNLOAD_REDIRECTS {
        return None;
    }
    let location = location?;
    if location.is_empty() || location.bytes().any(|byte| byte <= 0x20 || byte == 0x7f) {
        return None;
    }
    let next = if location.len() >= 8 && location.as_bytes()[..8].eq_ignore_ascii_case(b"https://")
    {
        location.to_owned()
    } else if location.starts_with("//") {
        format!("https:{location}")
    } else if location.len() >= 7 && location.as_bytes()[..7].eq_ignore_ascii_case(b"http://") {
        location.to_owned()
    } else if location.starts_with('/') {
        let rest = &current_url[8..];
        let authority_end = rest
            .find(|character| matches!(character, '/' | '?' | '#'))
            .unwrap_or(rest.len());
        format!("https://{}{}", &rest[..authority_end], location)
    } else {
        let rest = &current_url[8..];
        let authority_end = rest
            .find(|character| matches!(character, '/' | '?' | '#'))
            .unwrap_or(rest.len());
        let origin = format!("https://{}", &rest[..authority_end]);
        let path_and_more = &rest[authority_end..];
        let path = path_and_more
            .split(|character| character == '?' || character == '#')
            .next()
            .unwrap_or("/");
        let directory_end = path.rfind('/').map(|index| index + 1).unwrap_or(1);
        format!("{origin}{}{location}", &path[..directory_end])
    };
    if allowed_download_host(&next) {
        Some(next)
    } else {
        None
    }
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_length = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_length.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0_u32; 64];
        for index in 0..16 {
            w[index] = u32::from_be_bytes([
                chunk[index * 4],
                chunk[index * 4 + 1],
                chunk[index * 4 + 2],
                chunk[index * 4 + 3],
            ]);
        }
        for index in 16..64 {
            let s0 = w[index - 15].rotate_right(7)
                ^ w[index - 15].rotate_right(18)
                ^ (w[index - 15] >> 3);
            let s1 = w[index - 2].rotate_right(17)
                ^ w[index - 2].rotate_right(19)
                ^ (w[index - 2] >> 10);
            w[index] = w[index - 16]
                .wrapping_add(s0)
                .wrapping_add(w[index - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for index in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let choice = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(choice)
                .wrapping_add(K[index])
                .wrapping_add(w[index]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let majority = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(majority);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut output = [0_u8; 32];
    for (index, word) in state.iter().enumerate() {
        output[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    output
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut output = String::with_capacity(64);
    for byte in sha256(data) {
        use std::fmt::Write as _;
        let _ = write!(&mut output, "{byte:02x}");
    }
    output
}

pub fn matches_installer(
    body: &[u8],
    expected_bytes: i64,
    expected_sha256: &str,
) -> Result<(), String> {
    if body.len() as i64 != expected_bytes {
        return Err(format!("length:{}!={expected_bytes}", body.len()));
    }
    let digest = sha256_hex(body);
    if digest != expected_sha256 {
        return Err("sha256".to_owned());
    }
    Ok(())
}

static UNIQUE_COUNTER: AtomicU64 = AtomicU64::new(0);

pub(crate) fn unique_token_hex() -> String {
    let counter = UNIQUE_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos.wrapping_mul(0x9e3779b97f4a7c15)
        ^ ((pid << 32) | counter as u128).wrapping_mul(0xbf58476d1ce4e5b9);
    format!("{:032x}", mixed)
}

pub fn active_marker_path(program_root: &Path) -> PathBuf {
    program_root.join(ACTIVE_MARKER_FILE_NAME)
}

pub struct ActiveUpdateMarker {
    path: PathBuf,
}

impl ActiveUpdateMarker {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for ActiveUpdateMarker {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub fn acquire_active_update_marker(
    program_root: &Path,
) -> Result<ActiveUpdateMarker, &'static str> {
    let path = active_marker_path(program_root);
    let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            return Err("update_already_active");
        }
        Err(_) => {
            if path.exists() {
                return Err("update_already_active");
            }
            return Err("updater_marker_unwritable");
        }
    };
    let marker = format!(
        "{{\"schema\":\"{ACTIVE_MARKER_SCHEMA}\",\"pid\":{}}}\n",
        std::process::id()
    );
    if file.write_all(marker.as_bytes()).is_err() {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err("updater_marker_unwritable");
    }
    Ok(ActiveUpdateMarker { path })
}

pub fn stage_installer(program_root: &Path, body: &[u8]) -> io::Result<PathBuf> {
    let staging_root = program_root.join(STAGING_DIRECTORY_NAME);
    fs::create_dir_all(&staging_root)?;
    if let Ok(entries) = fs::read_dir(&staging_root) {
        for entry in entries.flatten() {
            if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    let attempt = staging_root.join(unique_token_hex());
    fs::create_dir(&attempt)?;
    let temporary = attempt.join(format!("{INSTALLER_FILE_NAME}.{}.tmp", unique_token_hex()));
    let final_path = attempt.join(INSTALLER_FILE_NAME);
    let write_result = (|| -> io::Result<()> {
        fs::write(&temporary, body)?;
        fs::rename(&temporary, &final_path)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    write_result.map(|_| final_path)
}

fn absolutize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|current| current.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

pub fn handoff_result_path(staged_path: &Path) -> Result<PathBuf, &'static str> {
    let absolute = std::path::absolute(staged_path).unwrap_or_else(|_| absolutize(staged_path));
    let attempt = absolute
        .parent()
        .ok_or("the staged installer has no attempt directory")?;
    let staging = attempt
        .parent()
        .ok_or("the staged installer is not inside the staging directory")?;
    let name = staging
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if !name.eq_ignore_ascii_case(STAGING_DIRECTORY_NAME) {
        return Err("the staged installer is not inside the staging directory");
    }
    Ok(staging.join("last-handoff.txt"))
}

pub fn write_handoff_result(result_path: &Path, outcome: &str) {
    if let Some(directory) = result_path.parent() {
        if !directory.as_os_str().is_empty() {
            let _ = fs::create_dir_all(directory);
        }
    }
    let _ = fs::write(result_path, outcome);
}

pub fn verify_installer_signature(
    manifest: &ReleaseManifest,
    installer_path: &Path,
) -> Result<(), &'static str> {
    if !manifest.signature_required {
        return Ok(());
    }
    #[cfg(windows)]
    {
        if win_verify_trust(installer_path) {
            Ok(())
        } else {
            Err("signature_required")
        }
    }
    #[cfg(not(windows))]
    {
        let _ = installer_path;
        Err("signature_verification_unavailable")
    }
}

#[cfg(windows)]
fn win_verify_trust(path: &Path) -> bool {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Security::WinTrust::{
        WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO,
        WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE,
        WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
    };

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut file_info: WINTRUST_FILE_INFO = unsafe { std::mem::zeroed() };
    file_info.cbStruct = size_of::<WINTRUST_FILE_INFO>() as u32;
    file_info.pcwszFilePath = wide.as_ptr();

    let mut data: WINTRUST_DATA = unsafe { std::mem::zeroed() };
    data.cbStruct = size_of::<WINTRUST_DATA>() as u32;
    data.dwUIChoice = WTD_UI_NONE;
    data.fdwRevocationChecks = WTD_REVOKE_NONE;
    data.dwUnionChoice = WTD_CHOICE_FILE;
    data.Anonymous.pFile = &mut file_info;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    data.dwProvFlags = WTD_REVOCATION_CHECK_NONE | WTD_CACHE_ONLY_URL_RETRIEVAL;

    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let hwnd: HWND = std::ptr::null_mut();
    let status = unsafe {
        WinVerifyTrust(
            hwnd,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        )
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    let _ = unsafe {
        WinVerifyTrust(
            hwnd,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        )
    };
    status == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateOutcome {
    Staged,
    NotNewer,
    Unusable,
    DownloadFailed,
    DigestMismatch,
    StagingFailed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateInstallResult {
    pub outcome: UpdateOutcome,
    pub staged_path: Option<PathBuf>,
    pub version: Option<String>,
    pub reason: Option<String>,
}

fn install_result(
    outcome: UpdateOutcome,
    staged_path: Option<PathBuf>,
    version: Option<String>,
    reason: Option<String>,
) -> UpdateInstallResult {
    UpdateInstallResult {
        outcome,
        staged_path,
        version,
        reason,
    }
}

pub fn apply_update<F, H>(
    program_root: &Path,
    manifest_source: &Path,
    download: F,
    handoff: H,
) -> UpdateInstallResult
where
    F: FnOnce(&str) -> Result<Option<Vec<u8>>, String>,
    H: FnOnce(&Path),
{
    let _marker = match acquire_active_update_marker(program_root) {
        Ok(marker) => marker,
        Err(reason) => {
            return install_result(
                UpdateOutcome::StagingFailed,
                None,
                None,
                Some(reason.to_owned()),
            )
        }
    };
    let Some(installed) = read_installed_version(program_root) else {
        return install_result(
            UpdateOutcome::Unusable,
            None,
            None,
            Some("InstalledVersionUnknown".to_owned()),
        );
    };
    let manifest_bytes = match fs::read(manifest_source) {
        Ok(bytes) => bytes,
        Err(_) => {
            return install_result(
                UpdateOutcome::Unusable,
                None,
                None,
                Some("unreachable".to_owned()),
            )
        }
    };
    let manifest = match parse_release_manifest(&manifest_bytes) {
        Ok(manifest) => manifest,
        Err(reason) => {
            return install_result(UpdateOutcome::Unusable, None, None, Some(reason.to_owned()))
        }
    };
    if compare_release_versions(&installed, &manifest.version) != Ordering::Less {
        return install_result(
            UpdateOutcome::NotNewer,
            None,
            Some(manifest.version),
            Some("not_newer".to_owned()),
        );
    }
    let body = match download(&manifest.download_url) {
        Ok(Some(body)) => body,
        Ok(None) => {
            return install_result(
                UpdateOutcome::DownloadFailed,
                None,
                Some(manifest.version),
                Some("unreachable".to_owned()),
            )
        }
        Err(reason) => {
            return install_result(
                UpdateOutcome::DownloadFailed,
                None,
                Some(manifest.version),
                Some(reason),
            )
        }
    };
    if let Err(reason) =
        matches_installer(&body, manifest.installer_bytes, &manifest.installer_sha256)
    {
        return install_result(
            UpdateOutcome::DigestMismatch,
            None,
            Some(manifest.version),
            Some(reason),
        );
    }
    match stage_installer(program_root, &body) {
        Ok(staged) => {
            handoff(&staged);
            install_result(
                UpdateOutcome::Staged,
                Some(staged),
                Some(manifest.version),
                None,
            )
        }
        Err(error) => install_result(
            UpdateOutcome::StagingFailed,
            None,
            Some(manifest.version),
            Some(error.to_string()),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::fs;
    use std::path::PathBuf;

    struct ScratchRoot {
        path: PathBuf,
    }

    impl ScratchRoot {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-tauri-update-{name}-{}",
                unique_token_hex()
            ));
            fs::create_dir_all(&path).expect("create scratch root");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }

        fn install_record(&self, version: &str) {
            fs::write(
                self.path.join(RELEASE_RECORD_FILE_NAME),
                format!("{{\"schema\":\"{RELEASE_RECORD_SCHEMA}\",\"version\":\"{version}\"}}"),
            )
            .expect("write release record");
        }

        fn write_manifest(&self, version: &str, body: &[u8]) -> PathBuf {
            let digest = sha256_hex(body);
            let payload_bytes = (body.len() / 2).max(1);
            let mut map = serde_json::Map::new();
            map.insert(
                "schema".to_owned(),
                Value::String(RELEASE_MANIFEST_SCHEMA.to_owned()),
            );
            map.insert("version".to_owned(), Value::String(version.to_owned()));
            map.insert(
                "repository".to_owned(),
                Value::String("zhexulong/gamebuddy".to_owned()),
            );
            map.insert(
                "downloadUrl".to_owned(),
                Value::String(format!(
                    "https://github.com/zhexulong/gamebuddy/releases/download/v{}/GameBuddy.Setup.exe",
                    version.trim_start_matches('v')
                )),
            );
            map.insert(
                "generation".to_owned(),
                Value::String(format!("g-mw6k4d6g-31568-{}", "0".repeat(32))),
            );
            map.insert("inventoryDigest".to_owned(), Value::String("d".repeat(64)));
            map.insert(
                "runtimeAdmissionSha256".to_owned(),
                Value::String("e".repeat(64)),
            );
            map.insert(
                "payload".to_owned(),
                serde_json::json!({"sha256": "b".repeat(64), "bytes": payload_bytes}),
            );
            map.insert(
                "configuration".to_owned(),
                Value::String("Debug".to_owned()),
            );
            map.insert(
                "installer".to_owned(),
                serde_json::json!({
                    "file": INSTALLER_FILE_NAME,
                    "bytes": body.len(),
                    "sha256": digest,
                }),
            );
            map.insert(
                "signature".to_owned(),
                serde_json::json!({"required": false, "scheme": "none", "thumbprint": Value::Null}),
            );
            let path = self.path.join("release-manifest.json");
            fs::write(&path, serde_json::to_vec(&Value::Object(map)).unwrap())
                .expect("write manifest");
            path
        }
    }

    impl Drop for ScratchRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn manifest_value(overrides: &[(&str, Value)]) -> Value {
        let mut map = serde_json::Map::new();
        map.insert(
            "schema".to_owned(),
            Value::String(RELEASE_MANIFEST_SCHEMA.to_owned()),
        );
        map.insert("version".to_owned(), Value::String("0.2.0".to_owned()));
        map.insert(
            "repository".to_owned(),
            Value::String("zhexulong/gamebuddy".to_owned()),
        );
        map.insert(
            "downloadUrl".to_owned(),
            Value::String(
                "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
                    .to_owned(),
            ),
        );
        map.insert(
            "generation".to_owned(),
            Value::String(format!("g-mw6k4d6g-31568-{}", "c".repeat(32))),
        );
        map.insert("inventoryDigest".to_owned(), Value::String("d".repeat(64)));
        map.insert(
            "runtimeAdmissionSha256".to_owned(),
            Value::String("e".repeat(64)),
        );
        map.insert(
            "payload".to_owned(),
            serde_json::json!({"sha256": "b".repeat(64), "bytes": 4096}),
        );
        map.insert(
            "configuration".to_owned(),
            Value::String("Debug".to_owned()),
        );
        map.insert(
            "installer".to_owned(),
            serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 8192, "sha256": "a".repeat(64)}),
        );
        map.insert(
            "signature".to_owned(),
            serde_json::json!({"required": false, "scheme": "none", "thumbprint": Value::Null}),
        );
        for (key, value) in overrides {
            map.insert((*key).to_owned(), value.clone());
        }
        Value::Object(map)
    }

    fn manifest_bytes(value: &Value) -> Vec<u8> {
        serde_json::to_vec(value).unwrap()
    }

    fn assert_reason(value: &Value, expected: &str) {
        let bytes = manifest_bytes(value);
        assert_eq!(
            parse_release_manifest(&bytes).expect_err("manifest must be rejected"),
            expected
        );
    }

    #[test]
    fn sha256_matches_fips_180_4_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            sha256_hex(&million_a),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }

    #[test]
    fn valid_manifest_parses_all_eleven_root_fields() {
        let manifest =
            parse_release_manifest(&manifest_bytes(&manifest_value(&[]))).expect("valid manifest");
        assert_eq!(manifest.version, "0.2.0");
        assert_eq!(manifest.repository, "zhexulong/gamebuddy");
        assert_eq!(
            manifest.download_url,
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
        );
        assert_eq!(
            manifest.generation,
            format!("g-mw6k4d6g-31568-{}", "c".repeat(32))
        );
        assert_eq!(manifest.inventory_digest, "d".repeat(64));
        assert_eq!(manifest.runtime_admission_sha256, "e".repeat(64));
        assert_eq!(manifest.payload_sha256, "b".repeat(64));
        assert_eq!(manifest.payload_bytes, 4096);
        assert_eq!(manifest.installer_file, INSTALLER_FILE_NAME);
        assert_eq!(manifest.installer_bytes, 8192);
        assert_eq!(manifest.installer_sha256, "a".repeat(64));
        assert!(!manifest.signature_required);

        let required = parse_release_manifest(&manifest_bytes(&manifest_value(&[(
            "signature",
            serde_json::json!({"required": true}),
        )])))
        .expect("required signature manifest");
        assert!(required.signature_required);
    }

    #[test]
    fn manifest_rejects_each_shape_and_value_violation_with_its_reason() {
        assert_eq!(parse_release_manifest(b"not json"), Err("not_json"));
        assert_eq!(parse_release_manifest(b"[]"), Err("shape_mismatch"));
        assert_eq!(parse_release_manifest(b"{}"), Err("shape_mismatch"));

        let mut map = serde_json::Map::new();
        let valid = manifest_value(&[]);
        for (key, value) in valid.as_object().unwrap() {
            if key != "configuration" {
                map.insert(key.clone(), value.clone());
            }
        }
        assert_reason(&Value::Object(map), "shape_mismatch");

        let mut extra = valid.clone();
        extra
            .as_object_mut()
            .unwrap()
            .insert("extra".to_owned(), Value::Bool(true));
        assert_reason(&extra, "shape_mismatch");

        let duplicate = String::from_utf8(manifest_bytes(&valid)).unwrap().replace(
            "{\"configuration\":",
            "{\"schema\":\"gamebuddy-player-release-manifest/v1\",\"configuration\":",
        );
        assert_eq!(
            parse_release_manifest(duplicate.as_bytes()),
            Err("shape_mismatch")
        );

        assert_reason(
            &manifest_value(&[("schema", Value::String("other/v1".to_owned()))]),
            "schema_mismatch",
        );
        for version in [
            "",
            "1.2",
            "1.2.3.4",
            "a.b.c",
            "1.2.x",
            "v",
            "2147483648.0.0",
        ] {
            assert_reason(
                &manifest_value(&[("version", Value::String(version.to_owned()))]),
                "version_invalid",
            );
        }
        for repository in ["", "no-slash", "a/b/c", "bad name/repo", "owner/repo/"] {
            assert_reason(
                &manifest_value(&[("repository", Value::String(repository.to_owned()))]),
                "repository_invalid",
            );
        }
        let off_repository_urls = [
            "https://example.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "http://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com.evil.example/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com/other/repo/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/Other.exe",
            "https://github.com/zhexulong/gamebuddy/releases/tag/v0.2.0/GameBuddy.Setup.exe",
            "https://objects.githubusercontent.com/x/GameBuddy.Setup.exe",
        ];
        for url in off_repository_urls {
            assert_reason(
                &manifest_value(&[("downloadUrl", Value::String(url.to_owned()))]),
                "download_url_off_repository",
            );
        }
        let invalid_generations = [
            String::new(),
            format!("g-abc-1-{}", "0".repeat(31)),
            format!("g-abc-1-{}", "0".repeat(33)),
            format!("g-ABC-1-{}", "0".repeat(32)),
            format!("g-abc-x-{}", "0".repeat(32)),
            format!("h-abc-1-{}", "0".repeat(32)),
            format!("g-abc-1-{}G", "0".repeat(31)),
        ];
        for generation in invalid_generations {
            assert_reason(
                &manifest_value(&[("generation", Value::String(generation))]),
                "generation_invalid",
            );
        }
        for key in ["inventoryDigest", "runtimeAdmissionSha256"] {
            assert_reason(
                &manifest_value(&[(key, Value::String("A".repeat(64)))]),
                "generation_digest_invalid",
            );
            assert_reason(
                &manifest_value(&[(key, Value::String("a".repeat(63)))]),
                "generation_digest_invalid",
            );
        }
        assert_reason(
            &manifest_value(&[(
                "payload",
                serde_json::json!({"sha256": "b".repeat(64), "bytes": 0}),
            )]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "payload",
                serde_json::json!({"sha256": "B".repeat(64), "bytes": 4096}),
            )]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[("payload", Value::String("block".to_owned()))]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": 1, "bytes": 8192, "sha256": "a".repeat(64)}),
            )]),
            "installer_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 0, "sha256": "a".repeat(64)}),
            )]),
            "installer_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 1024, "sha256": "a".repeat(64)}),
            )]),
            "installer_smaller_than_payload",
        );
        for signature in [
            serde_json::json!({"scheme": "none"}),
            serde_json::json!({"required": "false"}),
            Value::String("none".to_owned()),
        ] {
            assert_reason(
                &manifest_value(&[("signature", signature)]),
                "signature_block_invalid",
            );
        }
    }

    #[test]
    fn release_versions_parse_and_compare_including_prereleases() {
        assert_eq!(parse_release_version("1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(parse_release_version("v1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(
            parse_release_version("1.2.3-rc.4").as_deref(),
            Some("1.2.3-rc.4")
        );
        assert_eq!(
            parse_release_version("v1.2.3-rc.4").as_deref(),
            Some("1.2.3-rc.4")
        );
        for invalid in [
            "",
            "1.2",
            "1.2.3.4",
            "v",
            "vx1.2.3",
            "a.b.c",
            "1.2.x",
            "2147483648.0.0",
        ] {
            assert_eq!(
                parse_release_version(invalid),
                None,
                "must reject {invalid}"
            );
        }

        let table = [
            ("1.0.0", "1.0.0-rc.1", Ordering::Greater),
            ("1.0.0-rc.1", "1.0.0", Ordering::Less),
            ("1.0.0-rc.2", "1.0.0-rc.10", Ordering::Less),
            ("1.0.0-rc.10", "1.0.0-rc.9", Ordering::Greater),
            ("0.1.0", "v0.1.0", Ordering::Equal),
            ("1.10.0", "1.9.0", Ordering::Greater),
            ("1.0.0-alpha", "1.0.0-alpha.1", Ordering::Less),
            ("1.0.0-alpha.1", "1.0.0-alpha.beta", Ordering::Less),
            ("1.0.0-alpha.1", "1.0.0-alpha.2", Ordering::Less),
            ("1.0.0", "1.0.0", Ordering::Equal),
        ];
        for (left, right, expected) in table {
            assert_eq!(
                compare_release_versions(left, right),
                expected,
                "{left} vs {right}"
            );
        }
    }

    #[test]
    fn redirect_policy_pins_hosts_and_caps_hops_at_three() {
        for status in [301_u16, 302, 303, 307, 308] {
            assert!(is_redirect_status(status));
        }
        for status in [200_u16, 404, 500] {
            assert!(!is_redirect_status(status));
        }
        let allowed = [
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe",
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/x?sig=y",
            "https://GitHub.com/path",
        ];
        for url in allowed {
            assert!(allowed_download_host(url), "must allow {url}");
        }
        let refused = [
            "https://example.com/GameBuddy.Setup.exe",
            "http://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe",
            "https://github.com.evil.example/x",
            "https://objects.githubusercontent.com/x",
            "https://github.com:abc/x",
            "not a url",
            "ftp://github.com/x",
        ];
        for url in refused {
            assert!(!allowed_download_host(url), "must refuse {url}");
        }

        let start =
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe";
        let asset =
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/x";
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 0).as_deref(),
            Some(asset)
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some("/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"), 0)
                .as_deref(),
            Some("https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe")
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 1).as_deref(),
            Some(asset)
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 2).as_deref(),
            Some(asset)
        );
        assert_eq!(next_allowed_redirect_url(start, Some(asset), 3), None);
        assert_eq!(
            next_allowed_redirect_url(start, Some("https://example.com/x"), 0),
            None
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some("http://github.com/x"), 0),
            None
        );
        assert_eq!(next_allowed_redirect_url(start, None, 0), None);
        assert_eq!(
            next_allowed_redirect_url("https://example.com/x", Some(asset), 0),
            None
        );
        assert_eq!(MAX_DOWNLOAD_REDIRECTS, 3);
    }

    #[test]
    fn matches_installer_checks_length_before_digest_then_sha256() {
        assert!(matches_installer(&[1, 2, 3], 4, "unused")
            .unwrap_err()
            .starts_with("length:"));
        assert_eq!(
            matches_installer(&[1, 2, 3, 4], 4, &"a".repeat(64)),
            Err("sha256".to_owned())
        );
        let body = [9_u8, 8, 7];
        let digest = sha256_hex(&body);
        assert_eq!(matches_installer(&body, 3, &digest), Ok(()));
    }

    #[test]
    fn installed_version_reads_only_a_valid_release_record() {
        let root = ScratchRoot::new("installed");
        assert_eq!(read_installed_version(root.path()), None);
        root.install_record("0.1.0");
        assert_eq!(
            read_installed_version(root.path()).as_deref(),
            Some("0.1.0")
        );
        root.install_record("v0.2.0");
        assert_eq!(
            read_installed_version(root.path()).as_deref(),
            Some("0.2.0")
        );
        fs::write(
            root.path().join(RELEASE_RECORD_FILE_NAME),
            "{\"schema\":\"other/v1\",\"version\":\"0.1.0\"}",
        )
        .unwrap();
        assert_eq!(read_installed_version(root.path()), None);
        fs::write(
            root.path().join(RELEASE_RECORD_FILE_NAME),
            format!("{{\"schema\":\"{RELEASE_RECORD_SCHEMA}\",\"version\":\"bad\"}}"),
        )
        .unwrap();
        assert_eq!(read_installed_version(root.path()), None);
    }

    #[test]
    fn update_check_answers_available_up_to_date_and_unusable() {
        let root = ScratchRoot::new("check");
        root.install_record("0.1.0");
        let body = [1_u8, 2, 3, 4];
        let manifest = root.write_manifest("0.2.0", &body);
        let available = check_local_manifest(root.path(), &manifest);
        assert_eq!(available.verdict, UpdateVerdict::Available);
        assert_eq!(available.installed_version.as_deref(), Some("0.1.0"));
        assert_eq!(available.available_version.as_deref(), Some("0.2.0"));
        assert_eq!(
            available.download_url.as_deref(),
            Some("https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe")
        );

        root.install_record("0.2.0");
        assert_eq!(
            check_local_manifest(root.path(), &manifest).verdict,
            UpdateVerdict::UpToDate
        );
        root.install_record("0.3.0");
        assert_eq!(
            check_local_manifest(root.path(), &manifest).verdict,
            UpdateVerdict::UpToDate
        );

        root.install_record("0.1.0");
        assert_eq!(
            check_local_manifest(root.path(), &root.path().join("absent.json")).verdict,
            UpdateVerdict::SourceUnavailable
        );
        let broken = root.path().join("broken.json");
        fs::write(&broken, "{}").unwrap();
        let unusable = check_local_manifest(root.path(), &broken);
        assert_eq!(unusable.verdict, UpdateVerdict::ManifestUnusable);
        assert_eq!(unusable.reason.as_deref(), Some("shape_mismatch"));

        let missing_root = ScratchRoot::new("check-missing");
        assert_eq!(
            check_local_manifest(missing_root.path(), &manifest).verdict,
            UpdateVerdict::InstalledVersionUnknown
        );
    }

    #[test]
    fn active_marker_is_create_new_refuses_duplicate_and_is_removed_on_drop() {
        let root = ScratchRoot::new("marker");
        assert_eq!(
            active_marker_path(root.path()),
            root.path().join(".update-active")
        );
        let marker = acquire_active_update_marker(root.path()).expect("acquire marker");
        assert!(marker.path().exists());
        let content = fs::read_to_string(marker.path()).unwrap();
        assert!(content.contains(ACTIVE_MARKER_SCHEMA));
        assert!(content.contains(&format!("\"pid\":{}", std::process::id())));

        assert_eq!(
            acquire_active_update_marker(root.path()).err(),
            Some("update_already_active")
        );
        drop(marker);
        assert!(!root.path().join(".update-active").exists());

        fs::write(root.path().join(".update-active"), "existing\n").unwrap();
        assert_eq!(
            acquire_active_update_marker(root.path()).err(),
            Some("update_already_active")
        );
        assert_eq!(
            fs::read_to_string(root.path().join(".update-active")).unwrap(),
            "existing\n"
        );

        let missing = ScratchRoot::new("marker-missing");
        let missing_root = missing.path().join("does-not-exist");
        assert_eq!(
            acquire_active_update_marker(&missing_root).err(),
            Some("updater_marker_unwritable")
        );
    }

    #[test]
    fn staging_writes_verified_bytes_under_the_installer_name_and_drains_attempts() {
        let root = ScratchRoot::new("stage");
        let first = stage_installer(root.path(), &[5, 5, 5, 5]).expect("stage first");
        assert_eq!(first.file_name().unwrap(), INSTALLER_FILE_NAME);
        assert_eq!(fs::read(&first).unwrap(), vec![5, 5, 5, 5]);
        let attempts: Vec<_> = fs::read_dir(root.path().join(".updates"))
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .collect();
        assert_eq!(attempts.len(), 1);
        let temp_files: Vec<_> = walk_files(root.path())
            .into_iter()
            .filter(|path| path.extension().map(|ext| ext == "tmp").unwrap_or(false))
            .collect();
        assert!(
            temp_files.is_empty(),
            "temporary files left behind: {temp_files:?}"
        );

        let second = stage_installer(root.path(), &[2]).expect("stage second");
        assert_eq!(fs::read(&second).unwrap(), vec![2]);
        let attempt_dirs: Vec<_> = fs::read_dir(root.path().join(".updates"))
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .collect();
        assert_eq!(attempt_dirs.len(), 1);
        assert_ne!(first.parent(), second.parent());
        assert!(!first.exists());

        let occupied = ScratchRoot::new("stage-occupied");
        fs::write(occupied.path().join(".updates"), "occupied").unwrap();
        assert!(stage_installer(occupied.path(), &[1]).is_err());
    }

    fn walk_files(root: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                    files.extend(walk_files(&path));
                } else {
                    files.push(path);
                }
            }
        }
        files
    }

    #[test]
    fn handoff_result_path_lives_beside_the_attempt_inside_updates() {
        let root = ScratchRoot::new("handoff");
        let staged = stage_installer(root.path(), &[1, 2, 3]).expect("stage");
        let result = handoff_result_path(&staged).expect("result path");
        assert_eq!(result.parent().unwrap(), root.path().join(".updates"));
        assert_eq!(result.file_name().unwrap(), "last-handoff.txt");
        assert_ne!(result.parent(), staged.parent());
        assert!(handoff_result_path(&root.path().join(INSTALLER_FILE_NAME)).is_err());

        write_handoff_result(&result, "pending");
        assert_eq!(fs::read_to_string(&result).unwrap(), "pending");
        write_handoff_result(&result, "installed");
        assert_eq!(fs::read_to_string(&result).unwrap(), "installed");
    }

    #[test]
    fn signature_requirement_is_conditional_on_the_manifest_flag() {
        let optional = parse_release_manifest(&manifest_bytes(&manifest_value(&[]))).unwrap();
        assert!(!optional.signature_required);
        assert_eq!(
            verify_installer_signature(
                &optional,
                &Path::new("C:\\definitely\\not\\present\\GameBuddy.Setup.exe")
            ),
            Ok(())
        );

        let required = parse_release_manifest(&manifest_bytes(&manifest_value(&[(
            "signature",
            serde_json::json!({"required": true}),
        )])))
        .unwrap();
        assert!(required.signature_required);
        assert!(verify_installer_signature(
            &required,
            &Path::new("C:\\definitely\\not\\present\\GameBuddy.Setup.exe")
        )
        .is_err());
    }

    #[test]
    fn apply_update_publishes_marker_before_download_stages_and_hands_off() {
        let root = ScratchRoot::new("apply");
        root.install_record("0.1.0");
        let body = vec![7_u8; 6];
        let manifest = root.write_manifest("0.2.0", &body);
        let marker_seen = Cell::new(false);
        let staging_absent = Cell::new(false);
        let handed = Cell::new(None::<PathBuf>);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| {
                marker_seen.set(root.path().join(".update-active").exists());
                staging_absent.set(!root.path().join(".updates").exists());
                Ok(Some(body.clone()))
            },
            |staged| handed.set(Some(staged.to_path_buf())),
        );
        assert_eq!(result.outcome, UpdateOutcome::Staged);
        let staged = result.staged_path.clone().expect("staged path");
        assert_eq!(handed.into_inner().as_deref(), Some(staged.as_path()));
        assert_eq!(fs::read(&staged).unwrap(), body);
        assert_eq!(result.version.as_deref(), Some("0.2.0"));
        assert!(marker_seen.get());
        assert!(staging_absent.get());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_refuses_existing_marker_without_download_or_removing_it() {
        let root = ScratchRoot::new("apply-marker");
        root.install_record("0.1.0");
        let manifest = root.write_manifest("0.2.0", &[1, 2, 3]);
        let marker = root.path().join(".update-active");
        fs::write(&marker, "{\"schema\":\"gamebuddy-update-active/v1\"}\n").unwrap();
        let downloaded = Cell::new(false);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| {
                downloaded.set(true);
                Err("download must not start".to_owned())
            },
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::StagingFailed);
        assert_eq!(result.reason.as_deref(), Some("update_already_active"));
        assert!(!downloaded.get());
        assert!(!handed.get());
        assert!(marker.exists());
    }

    #[test]
    fn apply_update_rejects_mismatch_and_never_stages_or_hands_off() {
        let root = ScratchRoot::new("apply-mismatch");
        root.install_record("0.1.0");
        let manifest = root.write_manifest("0.2.0", &[1, 1, 1]);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| Ok(Some(vec![2, 2, 2])),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::DigestMismatch);
        assert_eq!(result.reason.as_deref(), Some("sha256"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_refuses_non_newer_manifest_and_missing_or_failed_downloads() {
        let root = ScratchRoot::new("apply-newer");
        root.install_record("0.3.0");
        let older = root.write_manifest("0.2.0", &[1]);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &older,
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::NotNewer);
        assert_eq!(result.reason.as_deref(), Some("not_newer"));
        assert!(!handed.get());
        assert!(!root.path().join(".update-active").exists());

        root.install_record("0.1.0");
        let body = vec![1, 2, 3];
        let manifest = root.write_manifest("0.2.0", &body);
        let none = apply_update(root.path(), &manifest, |_| Ok(None), |_| handed.set(true));
        assert_eq!(none.outcome, UpdateOutcome::DownloadFailed);
        assert_eq!(none.reason.as_deref(), Some("unreachable"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());

        let failed = apply_update(
            root.path(),
            &manifest,
            |_| Err("network unavailable".to_owned()),
            |_| handed.set(true),
        );
        assert_eq!(failed.outcome, UpdateOutcome::DownloadFailed);
        assert_eq!(failed.reason.as_deref(), Some("network unavailable"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_reports_staging_and_unusable_failures_and_cleans_marker() {
        let root = ScratchRoot::new("apply-staging");
        root.install_record("0.1.0");
        let body = vec![1, 2, 3];
        let manifest = root.write_manifest("0.2.0", &body);
        fs::write(root.path().join(".updates"), "occupied").unwrap();
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| Ok(Some(body.clone())),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::StagingFailed);
        assert!(!handed.get());
        assert!(!root.path().join(".update-active").exists());

        let other = ScratchRoot::new("apply-unusable");
        other.install_record("0.1.0");
        let missing = apply_update(
            other.path(),
            &other.path().join("absent.json"),
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(missing.outcome, UpdateOutcome::Unusable);
        assert_eq!(missing.reason.as_deref(), Some("unreachable"));
        assert!(!handed.get());
        assert!(!other.path().join(".updates").exists());
        assert!(!other.path().join(".update-active").exists());

        let unknown = ScratchRoot::new("apply-unknown");
        let unusable = apply_update(
            unknown.path(),
            &manifest,
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(unusable.outcome, UpdateOutcome::Unusable);
        assert_eq!(unusable.reason.as_deref(), Some("InstalledVersionUnknown"));
        assert!(!unknown.path().join(".update-active").exists());
    }
}
