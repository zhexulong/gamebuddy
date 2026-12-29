use super::{
    ExtractionLimits, ExtractionSummary, TRAILER_MAGIC, extract_archive,
    lay_payload_into_program_root, load_payload, read_payload_file, read_trailer_payload,
    validate_entry_name,
};
use crate::failure::SetupFailure;
use crate::layout::{
    GENERATIONS_DIRECTORY_NAME, POINTER_FILE_NAME, POINTER_SCHEMA, RELEASE_RECORD_FILE_NAME,
    SetupLayout,
};
use crate::retention::InstalledReleaseRecord;
use crate::win::test_support::{TempDir, create_junction};
use flate2::Compression;
use flate2::write::DeflateEncoder;
use std::fs;
use std::io::Write;
use std::path::Path;

struct ZipFixtureEntry {
    name: String,
    data: Vec<u8>,
    method: u16,
    flags: u16,
    external_attributes: u32,
    crc_override: Option<u32>,
    compressed_override: Option<Vec<u8>>,
    uncompressed_override: Option<u32>,
}

impl ZipFixtureEntry {
    fn stored(name: &str, data: &[u8]) -> Self {
        Self {
            name: name.to_owned(),
            data: data.to_vec(),
            method: 0,
            flags: 0,
            external_attributes: 0,
            crc_override: None,
            compressed_override: None,
            uncompressed_override: None,
        }
    }

    fn deflated(name: &str, data: &[u8]) -> Self {
        Self {
            method: 8,
            ..Self::stored(name, data)
        }
    }

    fn directory(name: &str) -> Self {
        Self::stored(name, b"")
    }

    fn flags(mut self, flags: u16) -> Self {
        self.flags = flags;
        self
    }

    fn external_attributes(mut self, attributes: u32) -> Self {
        self.external_attributes = attributes;
        self
    }

    fn crc_override(mut self, crc: u32) -> Self {
        self.crc_override = Some(crc);
        self
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = super::Crc32::new();
    crc.update(bytes);
    crc.finalize()
}

fn deflate_bytes(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(bytes).expect("deflate write");
    encoder.finish().expect("deflate finish")
}

fn build_zip(entries: &[ZipFixtureEntry]) -> Vec<u8> {
    let mut output = Vec::new();
    let mut central = Vec::new();
    for entry in entries {
        let name = entry.name.as_bytes();
        let compressed = match entry.method {
            0 => entry.data.clone(),
            8 => deflate_bytes(&entry.data),
            _ => entry.data.clone(),
        };
        let compressed = entry.compressed_override.clone().unwrap_or(compressed);
        let uncompressed_size = entry
            .uncompressed_override
            .unwrap_or(u32::try_from(entry.data.len()).expect("uncompressed size fits in u32"));
        let crc = entry.crc_override.unwrap_or_else(|| crc32(&entry.data));
        let compressed_len = u32::try_from(compressed.len()).expect("compressed size fits in u32");
        let name_len = u16::try_from(name.len()).expect("entry name length fits in u16");
        let local_offset = u32::try_from(output.len()).expect("local offset fits in u32");
        output.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        output.extend_from_slice(&20u16.to_le_bytes());
        output.extend_from_slice(&entry.flags.to_le_bytes());
        output.extend_from_slice(&entry.method.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&crc.to_le_bytes());
        output.extend_from_slice(&compressed_len.to_le_bytes());
        output.extend_from_slice(&uncompressed_size.to_le_bytes());
        output.extend_from_slice(&name_len.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(name);
        output.extend_from_slice(&compressed);

        central.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&entry.flags.to_le_bytes());
        central.extend_from_slice(&entry.method.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&compressed_len.to_le_bytes());
        central.extend_from_slice(&uncompressed_size.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&entry.external_attributes.to_le_bytes());
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let central_offset = u32::try_from(output.len()).expect("central offset fits in u32");
    let central_size = u32::try_from(central.len()).expect("central size fits in u32");
    let entry_count = u16::try_from(entries.len()).expect("entry count fits in u16");
    output.extend_from_slice(&central);
    output.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());
    output.extend_from_slice(&entry_count.to_le_bytes());
    output.extend_from_slice(&entry_count.to_le_bytes());
    output.extend_from_slice(&central_size.to_le_bytes());
    output.extend_from_slice(&central_offset.to_le_bytes());
    output.extend_from_slice(&0u16.to_le_bytes());
    output
}

fn pointer_json(generation: &str) -> String {
    format!(
        "{{\"schema\":\"{}\",\"generation\":\"{}\",\"digest\":\"abc\"}}",
        POINTER_SCHEMA, generation
    )
}

pub(crate) fn payload_for_flow(generation: &str, content: &[u8]) -> Vec<u8> {
    payload_for(generation, "app.bin", content)
}

fn payload_for(generation: &str, generation_file: &str, content: &[u8]) -> Vec<u8> {
    build_zip(&[
        ZipFixtureEntry::directory("./"),
        ZipFixtureEntry::deflated("./current.json", pointer_json(generation).as_bytes()),
        ZipFixtureEntry::deflated(
            &format!("./generations/{}/{}", generation, generation_file),
            content,
        ),
        ZipFixtureEntry::directory("./generations/"),
        ZipFixtureEntry::stored("./GameBuddy.Desktop.exe", b"launcher-bytes"),
    ])
}

fn layout_for(root: &Path) -> SetupLayout {
    SetupLayout::resolve(Some(root)).expect("layout")
}

#[test]
fn entry_name_validation_accepts_tar_dot_prefix_and_rejects_traversal() {
    assert_eq!(
        validate_entry_name("./current.json"),
        Some((vec![String::from("current.json")], false))
    );
    assert_eq!(
        validate_entry_name("./generations/g1/app.exe"),
        Some((
            vec![
                String::from("generations"),
                String::from("g1"),
                String::from("app.exe"),
            ],
            false,
        ))
    );
    assert_eq!(validate_entry_name("./"), Some((Vec::new(), true)));
    assert_eq!(
        validate_entry_name("generations/"),
        Some((vec![String::from("generations")], true))
    );
    for bad in [
        "",
        ".",
        "..",
        "../evil.txt",
        "..\\evil.txt",
        "a/../../evil.txt",
        "/absolute.txt",
        "\\rooted.txt",
        "\\\\server\\share\\x.txt",
        "C:\\evil.txt",
        "C:evil.txt",
        "a/b:ads.txt",
        "a//b.txt",
        "file\0.txt",
        "foo./bar",
        "foo /bar",
    ] {
        assert_eq!(validate_entry_name(bad), None, "name {:?}", bad);
    }
}

#[test]
fn extract_archive_round_trips_stored_and_deflated_entries() {
    let temp = TempDir::new("payload-roundtrip");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let data = vec![b'a'; 150_000];
    let payload = build_zip(&[
        ZipFixtureEntry::directory("./"),
        ZipFixtureEntry::stored("./stored.txt", b"stored-content"),
        ZipFixtureEntry::deflated("./nested/deflated.bin", &data),
        ZipFixtureEntry::deflated("./empty.txt", b""),
        ZipFixtureEntry::deflated("./generations/g2/file.txt", b"generation-file"),
        ZipFixtureEntry::stored("./GameBuddy.Desktop.exe", b"launcher"),
    ]);
    let summary =
        extract_archive(&payload, &destination, &ExtractionLimits::default()).expect("extract");
    assert_eq!(
        summary,
        ExtractionSummary {
            entries: 6,
            files: 5,
            generations: vec![String::from("g2")],
        }
    );
    assert_eq!(
        fs::read(destination.join("stored.txt")).expect("stored"),
        b"stored-content"
    );
    assert_eq!(
        fs::read(destination.join("nested").join("deflated.bin")).expect("deflated"),
        data
    );
    assert_eq!(
        fs::read(destination.join("empty.txt")).expect("empty"),
        Vec::<u8>::new()
    );
    assert_eq!(
        fs::read(destination.join("generations").join("g2").join("file.txt"))
            .expect("generation file"),
        b"generation-file"
    );
}

#[test]
fn extract_archive_rejects_zip_slip_without_writing_outside_destination() {
    let temp = TempDir::new("payload-zipslip");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    for bad_name in [
        "../evil.txt",
        "..\\evil.txt",
        "/abs.txt",
        "\\rooted.txt",
        "C:\\evil.txt",
        "C:evil.txt",
        "a/../../outside.txt",
        "generations/g1/../../../outside.txt",
        "a/b:stream.txt",
    ] {
        let payload = build_zip(&[ZipFixtureEntry::stored(bad_name, b"evil")]);
        let error = extract_archive(&payload, &destination, &ExtractionLimits::default())
            .expect_err("zip slip must fail");
        assert_eq!(
            error.failure(),
            SetupFailure::PayloadUnavailable,
            "{}",
            bad_name
        );
        assert!(!temp.path().join("outside.txt").exists());
        assert!(!temp.path().join("evil.txt").exists());
        assert!(
            fs::read_dir(&destination)
                .expect("dest read")
                .next()
                .is_none()
        );
    }
}

#[test]
fn extract_archive_rejects_symlink_and_reparse_entries() {
    let temp = TempDir::new("payload-symlink");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let symlink = build_zip(&[
        ZipFixtureEntry::stored("link", b"target").external_attributes(0o120777u32 << 16)
    ]);
    assert_eq!(
        extract_archive(&symlink, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    let reparse =
        build_zip(&[ZipFixtureEntry::stored("link2", b"target").external_attributes(0x0400)]);
    assert_eq!(
        extract_archive(&reparse, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    let ordinary_mode = build_zip(&[
        ZipFixtureEntry::stored("regular", b"ok").external_attributes(0o100644u32 << 16)
    ]);
    extract_archive(&ordinary_mode, &destination, &ExtractionLimits::default())
        .expect("regular unix mode accepted");
}

#[test]
fn extract_archive_enforces_entry_count_and_uncompressed_budget() {
    let temp = TempDir::new("payload-bomb");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let three = build_zip(&[
        ZipFixtureEntry::stored("a", b"a"),
        ZipFixtureEntry::stored("b", b"b"),
        ZipFixtureEntry::stored("c", b"c"),
    ]);
    let count_limits = ExtractionLimits {
        max_entries: 2,
        max_total_uncompressed_bytes: 1024,
        max_entry_uncompressed_bytes: 1024,
    };
    assert_eq!(
        extract_archive(&three, &destination, &count_limits)
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    assert!(
        fs::read_dir(&destination)
            .expect("dest read")
            .next()
            .is_none()
    );

    let zeros = vec![0u8; 100_000];
    let deflated_bomb = build_zip(&[ZipFixtureEntry::deflated("bomb.bin", &zeros)]);
    let size_limits = ExtractionLimits {
        max_entries: 100,
        max_total_uncompressed_bytes: 1024,
        max_entry_uncompressed_bytes: 1024,
    };
    assert_eq!(
        extract_archive(&deflated_bomb, &destination, &size_limits)
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    assert!(
        fs::read_dir(&destination)
            .expect("dest read")
            .next()
            .is_none()
    );

    let small_limits = ExtractionLimits {
        max_entries: 100,
        max_total_uncompressed_bytes: 200_000,
        max_entry_uncompressed_bytes: 200_000,
    };
    extract_archive(&deflated_bomb, &destination, &small_limits).expect("within budget extracts");
    assert_eq!(
        fs::read(destination.join("bomb.bin"))
            .expect("bomb file")
            .len(),
        100_000
    );

    // Real production generations exceed 16,384 files (Node + closure + assets);
    // default extraction limits must handle archives beyond the historical 16k cap.
    let many_destination = temp.path().join("many-out");
    fs::create_dir(&many_destination).expect("many dest");
    let many_names: Vec<String> = (0..17_000)
        .map(|index| format!("dir/file-{index:05}.txt"))
        .collect();
    let many_entries: Vec<ZipFixtureEntry> = many_names
        .iter()
        .map(|name| ZipFixtureEntry::stored(name, b""))
        .collect();
    let many_archive = build_zip(&many_entries);
    let summary = extract_archive(
        &many_archive,
        &many_destination,
        &ExtractionLimits::default(),
    )
    .expect("default limits must extract >16,384 entries");
    assert_eq!(summary.files, 17_000);
}

#[test]
fn extract_archive_default_limits_handle_production_scale_entry_count() {
    let temp = TempDir::new("payload-production-scale");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let mut entries = Vec::with_capacity(22_000);
    for index in 0..22_000usize {
        entries.push(ZipFixtureEntry::stored(
            &format!("closure/file-{index}.txt"),
            b"x",
        ));
    }
    let archive = build_zip(&entries);
    let summary = extract_archive(&archive, &destination, &ExtractionLimits::default())
        .expect("default limits must accommodate production closure entry count");
    assert_eq!(summary.files, 22_000);
    assert!(destination.join("closure/file-21999.txt").is_file());
}

#[test]
fn extract_archive_rejects_lying_header_size_and_crc_mismatch() {
    let temp = TempDir::new("payload-lying");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let data = vec![b'z'; 1000];
    let compressed = deflate_bytes(&data);
    let lying = build_zip(&[ZipFixtureEntry {
        name: String::from("lie.bin"),
        data: data.clone(),
        method: 8,
        flags: 0,
        external_attributes: 0,
        crc_override: None,
        compressed_override: Some(compressed.clone()),
        uncompressed_override: Some(10),
    }]);
    assert_eq!(
        extract_archive(&lying, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );

    let mismatch = build_zip(&[ZipFixtureEntry::stored("bad.crc", b"hello").crc_override(1234)]);
    assert_eq!(
        extract_archive(&mismatch, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );

    let corrupt = build_zip(&[ZipFixtureEntry {
        name: String::from("corrupt.bin"),
        data,
        method: 8,
        flags: 0,
        external_attributes: 0,
        crc_override: None,
        compressed_override: Some(vec![0xFF, 0xFF, 0xFF]),
        uncompressed_override: None,
    }]);
    assert_eq!(
        extract_archive(&corrupt, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
}

#[test]
fn extract_archive_rejects_encrypted_unsupported_compression_and_malformed_headers() {
    let temp = TempDir::new("payload-malformed");
    let destination = temp.path().join("out");
    fs::create_dir(&destination).expect("dest");
    let encrypted = build_zip(&[ZipFixtureEntry::stored("a.txt", b"a").flags(1)]);
    assert_eq!(
        extract_archive(&encrypted, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    let unsupported = build_zip(&[ZipFixtureEntry {
        name: String::from("a.txt"),
        data: b"a".to_vec(),
        method: 12,
        flags: 0,
        external_attributes: 0,
        crc_override: None,
        compressed_override: None,
        uncompressed_override: None,
    }]);
    assert_eq!(
        extract_archive(&unsupported, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    assert_eq!(
        extract_archive(b"not a zip", &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    let mut bad_local = build_zip(&[ZipFixtureEntry::stored("a.txt", b"a")]);
    bad_local[0] ^= 0xFF;
    assert_eq!(
        extract_archive(&bad_local, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
    let mut zipped_64 = build_zip(&[ZipFixtureEntry::stored("a.txt", b"a")]);
    let eocd = zipped_64.len() - 22;
    zipped_64[eocd + 10..eocd + 12].copy_from_slice(&0xFFFFu16.to_le_bytes());
    zipped_64[eocd + 8..eocd + 10].copy_from_slice(&0xFFFFu16.to_le_bytes());
    assert_eq!(
        extract_archive(&zipped_64, &destination, &ExtractionLimits::default())
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
}

#[test]
fn trailer_payload_round_trips_and_rejects_invalid_footer() {
    let temp = TempDir::new("payload-trailer");
    let executable = temp.path().join("setup.exe");
    let payload = payload_for("g9", "app.bin", b"payload-body");
    let mut file_bytes = b"MZ-EXE-HEADER".to_vec();
    file_bytes.extend_from_slice(&payload);
    file_bytes.extend_from_slice(TRAILER_MAGIC);
    file_bytes.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    fs::write(&executable, &file_bytes).expect("write exe");
    assert_eq!(
        read_trailer_payload(&executable).expect("trailer read"),
        Some(payload.clone())
    );

    let plain = temp.path().join("plain.exe");
    fs::write(&plain, b"MZ-no-trailer").expect("plain exe");
    assert_eq!(read_trailer_payload(&plain).expect("no trailer"), None);

    let bad_length = temp.path().join("bad-length.exe");
    let mut invalid = b"MZ".to_vec();
    invalid.extend_from_slice(TRAILER_MAGIC);
    invalid.extend_from_slice(&(999_999u64).to_le_bytes());
    fs::write(&bad_length, invalid).expect("bad length exe");
    assert_eq!(
        read_trailer_payload(&bad_length).unwrap_err().failure(),
        SetupFailure::PayloadUnavailable
    );

    let zero_length = temp.path().join("zero-length.exe");
    let mut zero = b"MZ".to_vec();
    zero.extend_from_slice(TRAILER_MAGIC);
    zero.extend_from_slice(&0u64.to_le_bytes());
    fs::write(&zero_length, zero).expect("zero length exe");
    assert_eq!(
        read_trailer_payload(&zero_length).unwrap_err().failure(),
        SetupFailure::PayloadUnavailable
    );
}

#[test]
fn load_payload_respects_explicit_trailer_adjacent_and_missing_sources() {
    let temp = TempDir::new("payload-sources");
    let app_dir = temp.path().join("app");
    fs::create_dir_all(&app_dir).expect("app dir");
    let executable = app_dir.join("gamebuddy-setup.exe");
    fs::write(&executable, b"MZ").expect("exe");
    let explicit = temp.path().join("explicit.zip");
    let explicit_bytes = payload_for("g1", "a.bin", b"explicit");
    fs::write(&explicit, &explicit_bytes).expect("explicit payload");

    let loaded = load_payload(Some(&explicit), &executable).expect("explicit load");
    assert_eq!(loaded, explicit_bytes);
    assert_eq!(
        load_payload(Some(&temp.path().join("missing.zip")), &executable)
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );

    let adjacent_bytes = payload_for("g2", "b.bin", b"adjacent");
    fs::write(app_dir.join("payload.zip"), &adjacent_bytes).expect("adjacent payload");
    let loaded = load_payload(None, &executable).expect("adjacent load");
    assert_eq!(loaded, adjacent_bytes);

    let trailer_bytes = payload_for("g3", "c.bin", b"trailer");
    let mut trailer_exe = b"MZ".to_vec();
    trailer_exe.extend_from_slice(&trailer_bytes);
    trailer_exe.extend_from_slice(TRAILER_MAGIC);
    trailer_exe.extend_from_slice(&(trailer_bytes.len() as u64).to_le_bytes());
    fs::write(&executable, trailer_exe).expect("trailer exe");
    let loaded = load_payload(None, &executable).expect("trailer load");
    assert_eq!(loaded, trailer_bytes);

    fs::remove_file(app_dir.join("payload.zip")).expect("remove adjacent");
    fs::write(&executable, b"MZ").expect("reset exe");
    assert_eq!(
        load_payload(None, &executable).unwrap_err().failure(),
        SetupFailure::PayloadUnavailable
    );
    assert_eq!(
        read_payload_file(&temp.path().join("missing.zip"))
            .unwrap_err()
            .failure(),
        SetupFailure::PayloadUnavailable
    );
}

#[test]
fn lay_payload_installs_generation_retains_previous_and_writes_rollback_and_release() {
    let temp = TempDir::new("payload-install");
    let layout = layout_for(&temp.path().join("Local"));
    fs::create_dir_all(layout.program_root.join("generations").join("g1")).expect("g1");
    fs::write(
        layout
            .program_root
            .join("generations")
            .join("g1")
            .join("old.bin"),
        b"old",
    )
    .expect("old file");
    let previous_pointer = pointer_json("g1").into_bytes();
    fs::write(
        layout.program_root.join(POINTER_FILE_NAME),
        &previous_pointer,
    )
    .expect("previous pointer");
    fs::write(layout.program_root.join("rollback.json"), b"stale").expect("stale rollback");

    let payload = payload_for("g2", "new.bin", b"new-generation-content");
    lay_payload_into_program_root(&payload, &layout).expect("install payload");

    assert_eq!(
        fs::read(layout.program_root.join(POINTER_FILE_NAME)).expect("pointer"),
        pointer_json("g2").into_bytes()
    );
    assert_eq!(
        fs::read(
            layout
                .program_root
                .join("generations")
                .join("g2")
                .join("new.bin")
        )
        .expect("new file"),
        b"new-generation-content"
    );
    assert!(
        layout
            .program_root
            .join("generations")
            .join("g1")
            .join("old.bin")
            .is_file()
    );
    assert_eq!(
        fs::read(layout.program_root.join("rollback.json")).expect("rollback"),
        previous_pointer
    );
    assert_eq!(
        InstalledReleaseRecord::read(&layout.program_root),
        Some(InstalledReleaseRecord::version().expect("version"))
    );
    let staging_leftover: Vec<_> = fs::read_dir(&layout.program_root)
        .expect("read root")
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".staging-"))
        .collect();
    assert!(staging_leftover.is_empty());
}

#[test]
fn repeated_install_prunes_with_keep_one_and_clears_stale_rollback() {
    let temp = TempDir::new("payload-prune");
    let layout = layout_for(&temp.path().join("Local"));
    lay_payload_into_program_root(&payload_for("g1", "file.bin", b"one"), &layout).expect("g1");
    lay_payload_into_program_root(&payload_for("g2", "file.bin", b"two"), &layout).expect("g2");
    assert!(
        layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g1")
            .is_dir()
    );
    assert!(
        layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g2")
            .is_dir()
    );
    assert_eq!(
        fs::read(layout.program_root.join("rollback.json")).expect("rollback"),
        pointer_json("g1").into_bytes()
    );

    lay_payload_into_program_root(&payload_for("g3", "file.bin", b"three"), &layout).expect("g3");
    let generations: Vec<String> =
        fs::read_dir(layout.program_root.join(GENERATIONS_DIRECTORY_NAME))
            .expect("generations")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
    assert_eq!(generations.len(), 2);
    assert!(
        layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g2")
            .is_dir()
    );
    assert!(
        layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g3")
            .is_dir()
    );
    assert!(
        !layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g1")
            .exists()
    );
    assert_eq!(
        fs::read(layout.program_root.join("rollback.json")).expect("rollback"),
        pointer_json("g2").into_bytes()
    );

    lay_payload_into_program_root(&payload_for("g3", "file.bin", b"three-again"), &layout)
        .expect("same generation");
    assert!(!layout.program_root.join("rollback.json").exists());
    assert!(
        !layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g2")
            .exists()
    );
    assert!(
        layout
            .program_root
            .join(GENERATIONS_DIRECTORY_NAME)
            .join("g3")
            .is_dir()
    );
}

#[test]
fn lay_payload_rejects_invalid_payload_without_mutating_existing_root() {
    let temp = TempDir::new("payload-invalid");
    let layout = layout_for(&temp.path().join("Local"));
    fs::create_dir_all(&layout.program_root).expect("root");
    fs::write(layout.program_root.join("existing.txt"), b"keep").expect("existing");
    let cases = vec![
        build_zip(&[ZipFixtureEntry::stored("generations/g1/x", b"x")]),
        build_zip(&[
            ZipFixtureEntry::stored("current.json", br#"{"schema":"wrong","generation":"g1"}"#),
            ZipFixtureEntry::stored("generations/g1/x", b"x"),
            ZipFixtureEntry::stored("GameBuddy.Desktop.exe", b"x"),
        ]),
        build_zip(&[
            ZipFixtureEntry::stored(
                "current.json",
                format!(
                    r#"{{"schema":"{}","generation":"missing"}}"#,
                    POINTER_SCHEMA
                )
                .as_bytes(),
            ),
            ZipFixtureEntry::stored("GameBuddy.Desktop.exe", b"x"),
        ]),
        build_zip(&[
            ZipFixtureEntry::stored(
                "current.json",
                format!(r#"{{"schema":"{}","generation":"g1"}}"#, POINTER_SCHEMA).as_bytes(),
            ),
            ZipFixtureEntry::stored("generations/g1/x", b"x"),
        ]),
        build_zip(&[ZipFixtureEntry::stored("../escape", b"x")]),
    ];
    for payload in cases {
        assert_eq!(
            lay_payload_into_program_root(&payload, &layout)
                .unwrap_err()
                .failure(),
            SetupFailure::PayloadUnavailable
        );
        assert_eq!(
            fs::read(layout.program_root.join("existing.txt")).expect("existing kept"),
            b"keep"
        );
        assert!(!layout.program_root.join(RELEASE_RECORD_FILE_NAME).exists());
        let staging_leftover: Vec<_> = fs::read_dir(&layout.program_root)
            .expect("read root")
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".staging-"))
            .collect();
        assert!(staging_leftover.is_empty());
    }
}

#[test]
fn lay_payload_refuses_reparse_program_root_ancestor() {
    let temp = TempDir::new("payload-reparse");
    let local = temp.path().join("Local");
    let target = temp.path().join("Target");
    fs::create_dir_all(&target).expect("target");
    fs::create_dir_all(local.join("Programs")).expect("programs");
    let junction = local.join("Programs").join("GameBuddy");
    create_junction(&junction, &target).expect("junction");
    let layout = layout_for(&local);
    let payload = payload_for("g1", "file.bin", b"data");
    assert_eq!(
        lay_payload_into_program_root(&payload, &layout)
            .unwrap_err()
            .failure(),
        SetupFailure::ProgramRootUnavailable
    );
    assert!(fs::read_dir(&target).expect("target").next().is_none());
}

#[test]
fn extracts_archive_produced_by_windows_tar() {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows"));
    let tar = std::path::PathBuf::from(&system_root)
        .join("System32")
        .join("tar.exe");
    if !tar.is_file() {
        return;
    }
    let temp = TempDir::new("payload-tar");
    let source = temp.path().join("source");
    fs::create_dir_all(source.join("generations").join("g7")).expect("source");
    fs::write(source.join("current.json"), pointer_json("g7")).expect("pointer");
    let body = vec![b'k'; 200_000];
    fs::write(source.join("generations").join("g7").join("app.bin"), &body)
        .expect("generation file");
    fs::write(source.join("GameBuddy.Desktop.exe"), b"launcher").expect("launcher");
    let archive = temp.path().join("payload.zip");
    let output = std::process::Command::new(&tar)
        .arg("-a")
        .arg("-c")
        .arg("-f")
        .arg(&archive)
        .arg("-C")
        .arg(&source)
        .arg(".")
        .output()
        .expect("run tar");
    assert!(
        output.status.success(),
        "tar failed: {:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let payload = fs::read(&archive).expect("read tar zip");
    let layout = layout_for(&temp.path().join("Local"));
    lay_payload_into_program_root(&payload, &layout).expect("extract tar archive");
    assert_eq!(
        fs::read(
            layout
                .program_root
                .join("generations")
                .join("g7")
                .join("app.bin")
        )
        .expect("extracted app.bin"),
        body
    );
    assert_eq!(
        InstalledReleaseRecord::read(&layout.program_root),
        Some(InstalledReleaseRecord::version().expect("version"))
    );
    assert!(layout.program_root.join("GameBuddy.Desktop.exe").is_file());
}
