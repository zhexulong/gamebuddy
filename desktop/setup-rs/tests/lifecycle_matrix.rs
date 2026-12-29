#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use gamebuddy_setup::failure::{SetupFailure, SetupResult};
use gamebuddy_setup::flow::{self, SetupEnvironment};
use gamebuddy_setup::layout::{
    LAUNCHER_ENTRY_RELATIVE_PATH, MARKER_PROGRAM_ROOT_VALUE_NAME, MARKER_SCHEMA_VALUE_NAME,
    MARKER_SUB_KEY, POINTER_FILE_NAME, POINTER_SCHEMA, PRODUCT_DISPLAY_NAME, PRODUCT_PUBLISHER,
    REGISTRATION_SCHEMA_VERSION, RELEASE_RECORD_FILE_NAME, SetupLayout, UNINSTALL_SUB_KEY,
};
use gamebuddy_setup::payload;
use gamebuddy_setup::registry::{
    InMemoryRegistrationStore, LEGACY_UNINSTALL_SUB_KEY, RegistrationError, RegistrationStore,
};
use gamebuddy_setup::request::{SetupOperation, SetupRequest};
use gamebuddy_setup::retention::InstalledReleaseRecord;
use gamebuddy_setup::shortcut::{
    LEGACY_SHORTCUT_FILE_NAME, SHORTCUT_FILE_NAME, read_target_for_testing,
};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

const UNINSTALL_KEY_PREFIX: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\";

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "gb-setup-lifecycle-{}-{}-{}",
            std::process::id(),
            tag,
            unique
        ));
        fs::create_dir_all(&path).expect("create scratch temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct ZipFixtureEntry {
    name: String,
    data: Vec<u8>,
    crc_override: Option<u32>,
}

impl ZipFixtureEntry {
    fn stored(name: impl Into<String>, data: Vec<u8>) -> Self {
        Self {
            name: name.into(),
            data,
            crc_override: None,
        }
    }

    fn crc_override(mut self, crc: u32) -> Self {
        self.crc_override = Some(crc);
        self
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn build_stored_zip(entries: &[ZipFixtureEntry]) -> Vec<u8> {
    let mut output = Vec::new();
    let mut central = Vec::new();
    for entry in entries {
        let name = entry.name.as_bytes();
        let compressed_len = u32::try_from(entry.data.len()).expect("compressed size fits in u32");
        let uncompressed_size = compressed_len;
        let crc = entry.crc_override.unwrap_or_else(|| crc32(&entry.data));
        let name_len = u16::try_from(name.len()).expect("entry name fits in u16");
        let local_offset = u32::try_from(output.len()).expect("local offset fits in u32");

        output.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        output.extend_from_slice(&20u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(&crc.to_le_bytes());
        output.extend_from_slice(&compressed_len.to_le_bytes());
        output.extend_from_slice(&uncompressed_size.to_le_bytes());
        output.extend_from_slice(&name_len.to_le_bytes());
        output.extend_from_slice(&0u16.to_le_bytes());
        output.extend_from_slice(name);
        output.extend_from_slice(&entry.data);

        central.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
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
        central.extend_from_slice(&0u32.to_le_bytes());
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

fn pointer_json(generation: &str) -> Vec<u8> {
    format!(
        "{{\"schema\":\"{}\",\"generation\":\"{}\",\"digest\":\"isolated-matrix\"}}",
        POINTER_SCHEMA, generation
    )
    .into_bytes()
}

fn payload_for(generation: &str, launcher: &[u8], body: &[u8]) -> Vec<u8> {
    build_stored_zip(&[
        ZipFixtureEntry::stored("current.json", pointer_json(generation)),
        ZipFixtureEntry::stored(format!("generations/{generation}/app.bin"), body.to_vec()),
        ZipFixtureEntry::stored(
            format!("generations/{generation}/runtime/node-placeholder.txt"),
            b"runtime-placeholder\n".to_vec(),
        ),
        ZipFixtureEntry::stored("main.js", b"console.log(\"isolated\");\n".to_vec()),
        ZipFixtureEntry::stored(LAUNCHER_ENTRY_RELATIVE_PATH, launcher.to_vec()),
    ])
}

fn setup_image_bytes(payload: &[u8], magic: &[u8], declared_length: u64) -> Vec<u8> {
    let mut bytes = b"MZ-GAMEBUDDY-ISOLATED-SETUP-IMAGE\n".to_vec();
    bytes.extend_from_slice(payload);
    bytes.extend_from_slice(magic);
    bytes.extend_from_slice(&declared_length.to_le_bytes());
    bytes
}

fn write_trailer_setup(path: &Path, payload: &[u8]) -> PathBuf {
    let length = u64::try_from(payload.len()).expect("payload length fits in u64");
    write_trailer_with_magic(path, payload, payload::TRAILER_MAGIC, length)
}

fn write_trailer_with_magic(
    path: &Path,
    payload: &[u8],
    magic: &[u8],
    declared_length: u64,
) -> PathBuf {
    fs::write(path, setup_image_bytes(payload, magic, declared_length)).expect("write setup image");
    path.to_path_buf()
}

fn ensure_path(entries: &mut BTreeMap<String, BTreeMap<String, String>>, subkey: &str) {
    let mut prefix = String::new();
    for segment in subkey.split('\\') {
        if !prefix.is_empty() {
            prefix.push('\\');
        }
        prefix.push_str(segment);
        entries.entry(prefix.clone()).or_default();
    }
}

fn set_model_value(
    entries: &mut BTreeMap<String, BTreeMap<String, String>>,
    subkey: &str,
    name: &str,
    value: &str,
) {
    ensure_path(entries, subkey);
    entries
        .entry(subkey.to_owned())
        .or_default()
        .insert(name.to_owned(), value.to_owned());
}

fn delete_model_tree(entries: &mut BTreeMap<String, BTreeMap<String, String>>, subkey: &str) {
    let prefix = format!("{subkey}\\");
    entries.retain(|key, _| key != subkey && !key.starts_with(&prefix));
}

fn model_key_is_empty(
    entries: &BTreeMap<String, BTreeMap<String, String>>,
    subkey: &str,
) -> Option<bool> {
    let values = entries.get(subkey)?;
    let prefix = format!("{subkey}\\");
    let has_child = entries.keys().any(|key| key.starts_with(&prefix));
    Some(values.is_empty() && !has_child)
}

fn prune_model_empty_ancestor(
    entries: &mut BTreeMap<String, BTreeMap<String, String>>,
    subkey: &str,
) {
    if model_key_is_empty(entries, subkey) == Some(true) {
        delete_model_tree(entries, subkey);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct RegistryModel {
    entries: BTreeMap<String, BTreeMap<String, String>>,
    write_calls: Vec<(SetupLayout, String)>,
    remove_calls: usize,
}

struct RecordingRegistrationStore {
    inner: InMemoryRegistrationStore,
    model: Mutex<RegistryModel>,
}

impl RecordingRegistrationStore {
    fn new() -> Self {
        Self {
            inner: InMemoryRegistrationStore::new(),
            model: Mutex::new(RegistryModel::default()),
        }
    }

    fn with_model<T>(&self, action: impl FnOnce(&RegistryModel) -> T) -> T {
        let guard = self
            .model
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        action(&guard)
    }

    fn with_model_mut<T>(&self, action: impl FnOnce(&mut RegistryModel) -> T) -> T {
        let mut guard = self
            .model
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        action(&mut guard)
    }

    fn seed_value(&self, subkey: &str, name: &str, value: &str) {
        self.with_model_mut(|model| set_model_value(&mut model.entries, subkey, name, value));
    }

    fn value(&self, subkey: &str, name: &str) -> Option<String> {
        self.with_model(|model| {
            model
                .entries
                .get(subkey)
                .and_then(|values| values.get(name))
                .cloned()
        })
    }

    fn has_key(&self, subkey: &str) -> bool {
        self.with_model(|model| model.entries.contains_key(subkey))
    }

    fn write_calls(&self) -> Vec<(SetupLayout, String)> {
        self.with_model(|model| model.write_calls.clone())
    }

    fn remove_calls(&self) -> usize {
        self.with_model(|model| model.remove_calls)
    }

    fn arp_entry_keys(&self) -> Vec<String> {
        self.with_model(|model| {
            model
                .entries
                .keys()
                .filter(|key| {
                    key.starts_with(UNINSTALL_KEY_PREFIX)
                        && !key[UNINSTALL_KEY_PREFIX.len()..].contains('\\')
                })
                .cloned()
                .collect()
        })
    }

    fn snapshot(&self) -> RegistryModel {
        self.with_model(RegistryModel::clone)
    }
}

impl RegistrationStore for RecordingRegistrationStore {
    fn write(&self, layout: &SetupLayout, display_version: &str) -> Result<(), RegistrationError> {
        self.inner.write(layout, display_version)?;
        self.with_model_mut(|model| {
            model
                .write_calls
                .push((layout.clone(), display_version.to_owned()));
            let program_root = layout.program_root.to_string_lossy().into_owned();
            let uninstall_string = format!(
                "\"{}\" --uninstall",
                layout.uninstaller_path().to_string_lossy()
            );
            set_model_value(
                &mut model.entries,
                MARKER_SUB_KEY,
                MARKER_SCHEMA_VALUE_NAME,
                REGISTRATION_SCHEMA_VERSION,
            );
            set_model_value(
                &mut model.entries,
                MARKER_SUB_KEY,
                MARKER_PROGRAM_ROOT_VALUE_NAME,
                &program_root,
            );
            delete_model_tree(&mut model.entries, UNINSTALL_SUB_KEY);
            delete_model_tree(&mut model.entries, LEGACY_UNINSTALL_SUB_KEY);
            set_model_value(
                &mut model.entries,
                UNINSTALL_SUB_KEY,
                "DisplayName",
                PRODUCT_DISPLAY_NAME,
            );
            set_model_value(
                &mut model.entries,
                UNINSTALL_SUB_KEY,
                "Publisher",
                PRODUCT_PUBLISHER,
            );
            set_model_value(
                &mut model.entries,
                UNINSTALL_SUB_KEY,
                "DisplayVersion",
                display_version,
            );
            set_model_value(
                &mut model.entries,
                UNINSTALL_SUB_KEY,
                "InstallLocation",
                &program_root,
            );
            set_model_value(
                &mut model.entries,
                UNINSTALL_SUB_KEY,
                "UninstallString",
                &uninstall_string,
            );
        });
        Ok(())
    }

    fn remove(&self) -> Result<(), RegistrationError> {
        self.inner.remove()?;
        self.with_model_mut(|model| {
            model.remove_calls += 1;
            delete_model_tree(&mut model.entries, UNINSTALL_SUB_KEY);
            delete_model_tree(&mut model.entries, LEGACY_UNINSTALL_SUB_KEY);
            delete_model_tree(&mut model.entries, MARKER_SUB_KEY);
            prune_model_empty_ancestor(&mut model.entries, r"Software\GameBuddy\Registration");
            prune_model_empty_ancestor(&mut model.entries, r"Software\GameBuddy");
        });
        Ok(())
    }
}

struct Fixture {
    temp: TempDir,
    layout: SetupLayout,
    desktop: PathBuf,
    start_menu: PathBuf,
    setup_exe: PathBuf,
    store: RecordingRegistrationStore,
}

fn fixture(tag: &str) -> Fixture {
    let temp = TempDir::new(tag);
    let local = temp.path().join("Local");
    let layout = SetupLayout::resolve(Some(&local)).expect("resolve scratch layout");
    let desktop = temp.path().join("Desktop");
    let start_menu = temp.path().join("StartMenuPrograms");
    fs::create_dir_all(&desktop).expect("scratch desktop");
    fs::create_dir_all(&start_menu).expect("scratch start menu");
    let setup_exe = temp.path().join("GameBuddy.Setup.exe");
    Fixture {
        temp,
        layout,
        desktop,
        start_menu,
        setup_exe,
        store: RecordingRegistrationStore::new(),
    }
}

fn install_request(layout: &SetupLayout, display_version: Option<&str>) -> SetupRequest {
    SetupRequest {
        operation: SetupOperation::Install,
        local_application_data: Some(layout.local_application_data.clone()),
        display_version: display_version.map(str::to_owned),
        purge_data: false,
        payload: None,
    }
}

fn uninstall_request(layout: &SetupLayout, purge: bool) -> SetupRequest {
    SetupRequest {
        operation: SetupOperation::Uninstall,
        local_application_data: Some(layout.local_application_data.clone()),
        display_version: None,
        purge_data: purge,
        payload: None,
    }
}

fn attempt_install_with_trailer(
    fixture: &Fixture,
    current_exe: &Path,
    request: &SetupRequest,
) -> (SetupResult<()>, Vec<String>) {
    let environment = SetupEnvironment {
        desktop_directory: Some(&fixture.desktop),
        start_menu_directory: Some(&fixture.start_menu),
        current_exe,
    };
    let mut emitted = Vec::new();
    let mut emit = |line: &str| emitted.push(line.to_owned());
    let result = flow::install(
        &fixture.layout,
        request,
        &fixture.store,
        &environment,
        || payload::load_payload(None, current_exe),
        &mut emit,
    );
    (result, emitted)
}

fn attempt_uninstall(
    fixture: &Fixture,
    purge: bool,
    current_exe: &Path,
) -> (SetupResult<()>, Vec<String>) {
    let environment = SetupEnvironment {
        desktop_directory: Some(&fixture.desktop),
        start_menu_directory: Some(&fixture.start_menu),
        current_exe,
    };
    let mut emitted = Vec::new();
    let mut emit = |line: &str| emitted.push(line.to_owned());
    let result = flow::uninstall(
        &fixture.layout,
        &uninstall_request(&fixture.layout, purge),
        &fixture.store,
        &environment,
        &mut emit,
    );
    (result, emitted)
}

fn user_state_files(layout: &SetupLayout) -> Vec<(PathBuf, &'static [u8])> {
    vec![
        (
            layout.data_root.join("context.db"),
            b"SQLite-legacy-context-db" as &'static [u8],
        ),
        (
            layout.data_root.join("profile.json"),
            b"{\"profile\":\"isolated-legacy\"}",
        ),
        (
            layout.data_root.join("memory").join("durable-entry.json"),
            b"{\"memory\":\"keep\"}",
        ),
        (
            layout.data_root.join("drafts").join("unsent-chat.txt"),
            b"unsent draft text",
        ),
        (
            layout
                .data_root
                .join("EBWebView")
                .join("Default")
                .join("Cache")
                .join("data.bin"),
            b"ebwebview-cache-bytes",
        ),
    ]
}

fn seed_user_state(layout: &SetupLayout) {
    for (path, bytes) in user_state_files(layout) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create user state directory");
        }
        fs::write(&path, bytes).expect("seed user state file");
    }
}

fn assert_user_state_preserved(layout: &SetupLayout) {
    for (path, bytes) in user_state_files(layout) {
        assert_eq!(
            fs::read(&path).expect("read preserved user state file"),
            bytes,
            "user state file {} must be preserved byte-for-byte",
            path.display()
        );
    }
}

fn seed_legacy_dotnet_installation(fixture: &Fixture) {
    let layout = &fixture.layout;
    fs::create_dir_all(layout.program_root.join("generations").join("g1"))
        .expect("legacy program root");
    fs::write(
        layout.program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH),
        b"MZ-LEGACY-DOTNET-LAUNCHER",
    )
    .expect("legacy launcher");
    fs::write(
        layout
            .program_root
            .join("generations")
            .join("g1")
            .join("legacy.bin"),
        b"legacy-generation-body",
    )
    .expect("legacy generation file");
    fs::write(
        layout.program_root.join(POINTER_FILE_NAME),
        pointer_json("g1"),
    )
    .expect("legacy pointer");
    fs::write(
        layout.program_root.join(RELEASE_RECORD_FILE_NAME),
        b"{\"schema\":\"gamebuddy-release-record/v1\",\"version\":\"0.9.0\"}",
    )
    .expect("legacy release record");
    fs::create_dir_all(
        layout
            .uninstaller_path()
            .parent()
            .expect("uninstaller parent"),
    )
    .expect("legacy uninstaller directory");
    fs::write(layout.uninstaller_path(), b"LEGACY-DOTNET-UNINSTALLER").expect("legacy uninstaller");
    seed_user_state(layout);
    fs::write(
        fixture.desktop.join(LEGACY_SHORTCUT_FILE_NAME),
        b"legacy-desktop-shortcut",
    )
    .expect("legacy desktop shortcut");
    fs::write(
        fixture.start_menu.join(LEGACY_SHORTCUT_FILE_NAME),
        b"legacy-start-menu-shortcut",
    )
    .expect("legacy start menu shortcut");
    fs::write(
        fixture.desktop.join(SHORTCUT_FILE_NAME),
        b"stale-canonical-shortcut",
    )
    .expect("stale canonical shortcut");

    fixture
        .store
        .seed_value(LEGACY_UNINSTALL_SUB_KEY, "DisplayName", "GameBuddy .NET");
    fixture
        .store
        .seed_value(LEGACY_UNINSTALL_SUB_KEY, "DisplayVersion", "0.9.0");
    fixture
        .store
        .seed_value(UNINSTALL_SUB_KEY, "DisplayName", "GameBuddy");
    fixture
        .store
        .seed_value(UNINSTALL_SUB_KEY, "DisplayVersion", "0.9.0");
    fixture
        .store
        .seed_value(UNINSTALL_SUB_KEY, "LegacyDotNetValue", "stale");
    fixture.store.seed_value(
        MARKER_SUB_KEY,
        MARKER_SCHEMA_VALUE_NAME,
        REGISTRATION_SCHEMA_VERSION,
    );
    fixture.store.seed_value(
        MARKER_SUB_KEY,
        MARKER_PROGRAM_ROOT_VALUE_NAME,
        "C:\\LegacyRoot",
    );
}

fn snapshot_tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, current: &Path, records: &mut BTreeMap<String, Vec<u8>>) {
        let mut entries: Vec<_> = fs::read_dir(current)
            .expect("read snapshot directory")
            .map(|entry| entry.expect("snapshot entry"))
            .collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let relative = path
                .strip_prefix(root)
                .expect("snapshot relative path")
                .to_string_lossy()
                .into_owned();
            if entry.file_type().expect("snapshot entry type").is_dir() {
                records.insert(relative, b"<dir>".to_vec());
                walk(root, &path, records);
            } else if entry.file_type().expect("snapshot entry type").is_file() {
                records.insert(relative, fs::read(&path).expect("snapshot file bytes"));
            } else {
                records.insert(relative, b"<other>".to_vec());
            }
        }
    }
    let mut records = BTreeMap::new();
    records.insert(String::from("<root>"), b"<dir>".to_vec());
    walk(root, root, &mut records);
    records
}

fn staging_leftovers(program_root: &Path) -> Vec<String> {
    match fs::read_dir(program_root) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".staging-"))
            .collect(),
        Err(_) => Vec::new(),
    }
}

fn assert_clean_registration(
    store: &RecordingRegistrationStore,
    layout: &SetupLayout,
    display_version: &str,
) {
    assert_eq!(
        store
            .value(MARKER_SUB_KEY, MARKER_SCHEMA_VALUE_NAME)
            .as_deref(),
        Some(REGISTRATION_SCHEMA_VERSION)
    );
    assert_eq!(
        store
            .value(MARKER_SUB_KEY, MARKER_PROGRAM_ROOT_VALUE_NAME)
            .as_deref(),
        Some(layout.program_root.to_string_lossy().as_ref())
    );
    assert_eq!(
        store.value(UNINSTALL_SUB_KEY, "DisplayName").as_deref(),
        Some(PRODUCT_DISPLAY_NAME)
    );
    assert_eq!(
        store.value(UNINSTALL_SUB_KEY, "Publisher").as_deref(),
        Some(PRODUCT_PUBLISHER)
    );
    assert_eq!(
        store.value(UNINSTALL_SUB_KEY, "DisplayVersion").as_deref(),
        Some(display_version)
    );
    assert_eq!(
        store.value(UNINSTALL_SUB_KEY, "InstallLocation").as_deref(),
        Some(layout.program_root.to_string_lossy().as_ref())
    );
    assert_eq!(
        store.value(UNINSTALL_SUB_KEY, "UninstallString").as_deref(),
        Some(
            format!(
                "\"{}\" --uninstall",
                layout.uninstaller_path().to_string_lossy()
            )
            .as_str()
        )
    );
    assert!(
        store
            .value(UNINSTALL_SUB_KEY, "LegacyDotNetValue")
            .is_none()
    );
    assert!(!store.has_key(LEGACY_UNINSTALL_SUB_KEY));
    assert_eq!(
        store.arp_entry_keys(),
        vec![String::from(UNINSTALL_SUB_KEY)],
        "exactly one ARP uninstall entry must exist"
    );
}

fn assert_shortcuts_target(fixture: &Fixture) {
    let launcher = fixture
        .layout
        .program_root
        .join(LAUNCHER_ENTRY_RELATIVE_PATH);
    let expected = fs::canonicalize(&launcher).expect("canonical expected launcher");
    for directory in [&fixture.desktop, &fixture.start_menu] {
        let shortcut = directory.join(SHORTCUT_FILE_NAME);
        assert!(
            shortcut.is_file(),
            "missing shortcut {}",
            shortcut.display()
        );
        let resolved = read_target_for_testing(&shortcut).expect("shortcut target");
        assert_eq!(
            fs::canonicalize(Path::new(&resolved)).expect("canonical shortcut target"),
            expected,
            "shortcut {} must target the installed launcher",
            shortcut.display()
        );
        assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
    }
}

#[test]
fn fresh_install_from_gbpayld1_trailer_extracts_payload_registers_and_creates_shortcuts() {
    let fixture = fixture("fresh-install");
    let payload_bytes = payload_for("g2", b"MZ-NEW-LAUNCHER-G2", b"generation-two-app-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_bytes);

    assert_eq!(
        payload::read_trailer_payload(&setup_exe)
            .expect("read GBPAYLD1 trailer")
            .as_deref(),
        Some(payload_bytes.as_slice())
    );
    assert_eq!(
        payload::load_payload(None, &setup_exe).expect("load trailer payload"),
        payload_bytes
    );

    let request = install_request(&fixture.layout, Some("2.4.0-rc.1"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("fresh install succeeds");
    assert!(emitted.is_empty(), "unexpected diagnostics: {emitted:?}");

    let program_root = &fixture.layout.program_root;
    assert_eq!(
        fs::read(program_root.join(POINTER_FILE_NAME)).expect("current pointer"),
        pointer_json("g2")
    );
    assert_eq!(
        fs::read(program_root.join("generations").join("g2").join("app.bin"))
            .expect("generation file"),
        b"generation-two-app-body"
    );
    assert_eq!(
        fs::read(
            program_root
                .join("generations")
                .join("g2")
                .join("runtime")
                .join("node-placeholder.txt")
        )
        .expect("nested runtime placeholder"),
        b"runtime-placeholder\n"
    );
    assert_eq!(
        fs::read(program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH)).expect("launcher bytes"),
        b"MZ-NEW-LAUNCHER-G2"
    );
    assert_eq!(
        fs::read(program_root.join("main.js")).expect("main.js bytes"),
        b"console.log(\"isolated\");\n"
    );
    assert_eq!(
        InstalledReleaseRecord::read(program_root),
        Some(InstalledReleaseRecord::version().expect("compiled release version"))
    );
    assert!(program_root.join(RELEASE_RECORD_FILE_NAME).is_file());
    assert_eq!(
        fs::read(fixture.layout.uninstaller_path()).expect("installed uninstaller copy"),
        fs::read(&setup_exe).expect("setup image bytes")
    );
    assert!(!program_root.join("rollback.json").exists());
    assert!(staging_leftovers(program_root).is_empty());

    let write_calls = fixture.store.write_calls();
    assert_eq!(write_calls.len(), 1);
    assert_eq!(write_calls[0].0, fixture.layout);
    assert_eq!(write_calls[0].1, "2.4.0-rc.1");
    assert_eq!(fixture.store.remove_calls(), 0);
    assert_clean_registration(&fixture.store, &fixture.layout, "2.4.0-rc.1");
    assert_shortcuts_target(&fixture);
    assert!(!fixture.layout.data_root.exists());
}

#[test]
fn in_place_upgrade_over_legacy_dotnet_preserves_user_data_cleans_legacy_shortcut_and_arp() {
    let fixture = fixture("legacy-upgrade");
    seed_legacy_dotnet_installation(&fixture);
    let expected_user_state = user_state_files(&fixture.layout);

    let payload_g2 = payload_for("g2", b"MZ-NEW-LAUNCHER-G2", b"g2-app-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_g2);
    let request = install_request(&fixture.layout, Some("2.0.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("upgrade over legacy layout succeeds");
    assert!(emitted.is_empty(), "unexpected diagnostics: {emitted:?}");

    let program_root = &fixture.layout.program_root;
    assert_eq!(
        fs::read(program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH)).expect("upgraded launcher"),
        b"MZ-NEW-LAUNCHER-G2"
    );
    assert_eq!(
        fs::read(program_root.join(POINTER_FILE_NAME)).expect("upgraded pointer"),
        pointer_json("g2")
    );
    assert_eq!(
        fs::read(program_root.join("rollback.json")).expect("rollback pointer"),
        pointer_json("g1")
    );
    assert!(
        program_root
            .join("generations")
            .join("g1")
            .join("legacy.bin")
            .is_file()
    );
    assert!(
        program_root
            .join("generations")
            .join("g2")
            .join("app.bin")
            .is_file()
    );
    assert_eq!(
        fs::read(fixture.layout.uninstaller_path()).expect("upgraded uninstaller"),
        fs::read(&setup_exe).expect("setup image")
    );
    assert_eq!(
        InstalledReleaseRecord::read(program_root),
        Some(InstalledReleaseRecord::version().expect("release version"))
    );
    assert!(staging_leftovers(program_root).is_empty());

    for (path, bytes) in &expected_user_state {
        assert_eq!(
            fs::read(path)
                .expect("preserved legacy user state")
                .as_slice(),
            *bytes,
            "{} must survive the in-place upgrade",
            path.display()
        );
    }
    assert_eq!(fixture.store.write_calls().len(), 1);
    assert_eq!(fixture.store.write_calls()[0].1, "2.0.0");
    assert_eq!(fixture.store.remove_calls(), 0);
    assert_clean_registration(&fixture.store, &fixture.layout, "2.0.0");
    assert_shortcuts_target(&fixture);

    let payload_g3 = payload_for("g3", b"MZ-NEW-LAUNCHER-G3", b"g3-app-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_g3);
    let request = install_request(&fixture.layout, Some("2.1.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("second upgrade succeeds");
    assert!(emitted.is_empty(), "unexpected diagnostics: {emitted:?}");

    assert_eq!(
        fs::read(program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH)).expect("g3 launcher"),
        b"MZ-NEW-LAUNCHER-G3"
    );
    assert_eq!(
        fs::read(program_root.join("rollback.json")).expect("g3 rollback pointer"),
        pointer_json("g2")
    );
    assert!(
        program_root
            .join("generations")
            .join("g2")
            .join("app.bin")
            .is_file()
    );
    assert!(
        program_root
            .join("generations")
            .join("g3")
            .join("app.bin")
            .is_file()
    );
    assert!(!program_root.join("generations").join("g1").exists());
    assert_eq!(
        fixture.store.write_calls().len(),
        2,
        "each install must register once"
    );
    assert_eq!(fixture.store.write_calls()[0].1, "2.0.0");
    assert_eq!(fixture.store.write_calls()[1].1, "2.1.0");
    assert_eq!(fixture.store.remove_calls(), 0);
    assert_clean_registration(&fixture.store, &fixture.layout, "2.1.0");
    assert_shortcuts_target(&fixture);
    for (path, bytes) in &expected_user_state {
        assert_eq!(
            fs::read(path)
                .expect("preserved legacy user state after second upgrade")
                .as_slice(),
            *bytes
        );
    }
}

#[test]
fn update_active_marker_refuses_install_and_uninstall_before_payload_or_registration_changes() {
    let fixture = fixture("update-active");
    let installed_payload = payload_for("g1", b"MZ-INITIAL-LAUNCHER", b"initial-app-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &installed_payload);
    let request = install_request(&fixture.layout, Some("1.0.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("initial install");
    assert!(emitted.is_empty());
    seed_user_state(&fixture.layout);

    fs::write(fixture.layout.update_active_marker_path(), b"update-active").expect("marker");
    let update_exe = fixture.temp.path().join("GameBuddy.Update.Setup.exe");
    let update_payload = payload_for("g2", b"MZ-BLOCKED-LAUNCHER", b"blocked-app-body");
    write_trailer_setup(&update_exe, &update_payload);

    let before_tree = snapshot_tree(fixture.temp.path());
    let before_registry = fixture.store.snapshot();
    let loader_called = Cell::new(false);
    let environment = SetupEnvironment {
        desktop_directory: Some(&fixture.desktop),
        start_menu_directory: Some(&fixture.start_menu),
        current_exe: &update_exe,
    };
    let mut emitted = Vec::new();
    let mut emit = |line: &str| emitted.push(line.to_owned());
    let error = flow::install(
        &fixture.layout,
        &install_request(&fixture.layout, Some("2.0.0")),
        &fixture.store,
        &environment,
        || {
            loader_called.set(true);
            payload::load_payload(None, &update_exe)
        },
        &mut emit,
    )
    .expect_err("install must refuse while .update-active exists");
    assert_eq!(error.failure(), SetupFailure::ProductRunning);
    assert_eq!(
        error.detail(),
        Some(
            "Close GameBuddy (an update is in progress) and run Setup again. Nothing was changed."
        )
    );
    assert!(!loader_called.get(), "payload loader must not run");
    assert!(emitted.is_empty());
    assert_eq!(snapshot_tree(fixture.temp.path()), before_tree);
    assert_eq!(fixture.store.snapshot(), before_registry);
    assert_eq!(
        fs::read(fixture.layout.update_active_marker_path()).expect("marker remains"),
        b"update-active"
    );
    assert_eq!(
        fs::read(fixture.layout.program_root.join(POINTER_FILE_NAME)).expect("pointer remains"),
        pointer_json("g1")
    );
    assert_eq!(
        fixture
            .store
            .value(UNINSTALL_SUB_KEY, "DisplayVersion")
            .as_deref(),
        Some("1.0.0")
    );

    let mut uninstall_emitted = Vec::new();
    let mut uninstall_emit = |line: &str| uninstall_emitted.push(line.to_owned());
    let uninstall_error = flow::uninstall(
        &fixture.layout,
        &uninstall_request(&fixture.layout, true),
        &fixture.store,
        &environment,
        &mut uninstall_emit,
    )
    .expect_err("uninstall must refuse while .update-active exists");
    assert_eq!(uninstall_error.failure(), SetupFailure::ProductRunning);
    assert!(uninstall_emitted.is_empty());
    assert_eq!(snapshot_tree(fixture.temp.path()), before_tree);
    assert_eq!(fixture.store.snapshot(), before_registry);
}

#[test]
fn standard_uninstall_removes_shortcuts_registration_and_app_files_but_keeps_user_data_and_ebwebview()
 {
    let fixture = fixture("standard-uninstall");
    let payload_bytes = payload_for("g1", b"MZ-UNINSTALL-LAUNCHER", b"uninstall-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_bytes);
    let request = install_request(&fixture.layout, Some("3.0.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("install before uninstall");
    assert!(emitted.is_empty());
    seed_user_state(&fixture.layout);
    fs::write(
        fixture.desktop.join(LEGACY_SHORTCUT_FILE_NAME),
        b"legacy-shortcut-sentinel",
    )
    .expect("legacy shortcut sentinel");

    let (result, emitted) = attempt_uninstall(&fixture, false, &setup_exe);
    result.expect("standard uninstall succeeds");
    assert_eq!(
        emitted,
        vec![String::from("uninstall_strategy:synchronous")]
    );

    assert!(!fixture.layout.program_root.exists());
    assert!(!fixture.layout.operational_root.exists());
    assert!(!fixture.layout.presentation_root.exists());
    assert!(!fixture.layout.removal_marker_path().exists());
    assert!(fixture.layout.branch_diagnostics_path().is_file());
    assert_user_state_preserved(&fixture.layout);
    assert!(
        fixture
            .layout
            .data_root
            .join("EBWebView")
            .join("Default")
            .join("Cache")
            .join("data.bin")
            .is_file()
    );
    for directory in [&fixture.desktop, &fixture.start_menu] {
        assert!(!directory.join(SHORTCUT_FILE_NAME).exists());
        assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
    }
    assert_eq!(fixture.store.remove_calls(), 1);
    assert!(!fixture.store.has_key(UNINSTALL_SUB_KEY));
    assert!(!fixture.store.has_key(LEGACY_UNINSTALL_SUB_KEY));
    assert!(!fixture.store.has_key(MARKER_SUB_KEY));
    assert!(!fixture.store.has_key(r"Software\GameBuddy\Registration"));
    assert!(!fixture.store.has_key(r"Software\GameBuddy"));
}

#[test]
fn purge_uninstall_removes_user_data_and_ebwebview_cleanly() {
    let fixture = fixture("purge-uninstall");
    let payload_bytes = payload_for("g1", b"MZ-PURGE-LAUNCHER", b"purge-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_bytes);
    let request = install_request(&fixture.layout, Some("3.1.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("install before purge");
    assert!(emitted.is_empty());
    seed_user_state(&fixture.layout);
    let ebwebview = fixture.layout.data_root.join("EBWebView");
    assert!(ebwebview.is_dir());

    let (result, emitted) = attempt_uninstall(&fixture, true, &setup_exe);
    result.expect("purge uninstall succeeds");
    assert_eq!(
        emitted,
        vec![String::from("uninstall_strategy:synchronous")]
    );

    assert!(!fixture.layout.program_root.exists());
    assert!(!fixture.layout.operational_root.exists());
    assert!(!fixture.layout.presentation_root.exists());
    assert!(!fixture.layout.data_root.exists());
    assert!(!ebwebview.exists());
    for (path, _) in user_state_files(&fixture.layout) {
        assert!(!path.exists(), "purge must remove {}", path.display());
    }
    assert!(!fixture.layout.removal_marker_path().exists());
    for directory in [&fixture.desktop, &fixture.start_menu] {
        assert!(!directory.join(SHORTCUT_FILE_NAME).exists());
        assert!(!directory.join(LEGACY_SHORTCUT_FILE_NAME).exists());
    }
    assert_eq!(fixture.store.remove_calls(), 1);
    assert!(!fixture.store.has_key(UNINSTALL_SUB_KEY));
    assert!(!fixture.store.has_key(LEGACY_UNINSTALL_SUB_KEY));
    assert!(!fixture.store.has_key(MARKER_SUB_KEY));
    assert!(!fixture.store.has_key(r"Software\GameBuddy"));
}

fn prepare_failure_fixture(tag: &str) -> Fixture {
    let fixture = fixture(tag);
    let payload_bytes = payload_for("g1", b"MZ-INSTALLED-LAUNCHER", b"installed-body");
    let setup_exe = write_trailer_setup(&fixture.setup_exe, &payload_bytes);
    let request = install_request(&fixture.layout, Some("1.0.0"));
    let (result, emitted) = attempt_install_with_trailer(&fixture, &setup_exe, &request);
    result.expect("seed installation");
    assert!(emitted.is_empty());
    seed_user_state(&fixture.layout);
    fs::write(
        fixture.desktop.join(LEGACY_SHORTCUT_FILE_NAME),
        b"preexisting-legacy-shortcut",
    )
    .expect("preexisting legacy shortcut");
    fixture
}

fn assert_broken_update_fails_closed(
    fixture: &Fixture,
    broken_exe: &Path,
    expected_loader_error: bool,
) {
    if expected_loader_error {
        assert_eq!(
            payload::load_payload(None, broken_exe)
                .expect_err("broken payload source must fail")
                .failure(),
            SetupFailure::PayloadUnavailable
        );
    }
    let before_tree = snapshot_tree(fixture.temp.path());
    let before_registry = fixture.store.snapshot();
    let request = install_request(&fixture.layout, Some("9.9.9"));
    let (result, emitted) = attempt_install_with_trailer(fixture, broken_exe, &request);
    let error = result.expect_err("broken payload must fail closed");
    assert_eq!(error.failure(), SetupFailure::PayloadUnavailable);
    assert!(
        emitted.is_empty(),
        "failed install must not emit diagnostics: {emitted:?}"
    );
    assert_eq!(
        snapshot_tree(fixture.temp.path()),
        before_tree,
        "failed install must not alter any existing installation or user file"
    );
    assert_eq!(
        fixture.store.snapshot(),
        before_registry,
        "failed install must not touch registration"
    );
    assert_eq!(
        fs::read(fixture.layout.program_root.join(POINTER_FILE_NAME)).expect("pointer preserved"),
        pointer_json("g1")
    );
    assert_eq!(
        fs::read(
            fixture
                .layout
                .program_root
                .join(LAUNCHER_ENTRY_RELATIVE_PATH)
        )
        .expect("launcher preserved"),
        b"MZ-INSTALLED-LAUNCHER"
    );
    assert_eq!(
        fixture
            .store
            .value(UNINSTALL_SUB_KEY, "DisplayVersion")
            .as_deref(),
        Some("1.0.0")
    );
    assert!(staging_leftovers(&fixture.layout.program_root).is_empty());
    assert_user_state_preserved(&fixture.layout);
    assert!(fixture.desktop.join(SHORTCUT_FILE_NAME).is_file());
    assert!(fixture.desktop.join(LEGACY_SHORTCUT_FILE_NAME).is_file());
}

#[test]
fn wrong_trailer_magic_fails_closed_without_touching_existing_installation() {
    let fixture = prepare_failure_fixture("wrong-magic");
    let valid_payload = payload_for("g2", b"MZ-REPLACEMENT-LAUNCHER", b"replacement-body");
    let declared_length = u64::try_from(valid_payload.len()).expect("payload length fits u64");
    let broken_exe = write_trailer_with_magic(
        &fixture.temp.path().join("wrong-magic-setup.exe"),
        &valid_payload,
        b"GBPAYLD2",
        declared_length,
    );
    assert_eq!(
        payload::read_trailer_payload(&broken_exe).expect("wrong magic returns no trailer"),
        None
    );
    assert_broken_update_fails_closed(&fixture, &broken_exe, true);
}

#[test]
fn truncated_trailer_and_invalid_length_fail_closed_without_touching_existing_installation() {
    let fixture = prepare_failure_fixture("truncated-trailer");
    let truncated_footer = fixture.temp.path().join("truncated-footer.exe");
    fs::write(&truncated_footer, b"MZ-short").expect("truncated setup image");
    assert_broken_update_fails_closed(&fixture, &truncated_footer, true);

    let valid_payload = payload_for("g2", b"MZ-REPLACEMENT-LAUNCHER", b"replacement-body");
    let declared_length =
        u64::try_from(valid_payload.len() + 1_024).expect("declared length fits in u64");
    let excessive_length = write_trailer_with_magic(
        &fixture.temp.path().join("excessive-length.exe"),
        &valid_payload,
        payload::TRAILER_MAGIC,
        declared_length,
    );
    assert_broken_update_fails_closed(&fixture, &excessive_length, true);

    let zero_length = write_trailer_with_magic(
        &fixture.temp.path().join("zero-length.exe"),
        &valid_payload,
        payload::TRAILER_MAGIC,
        0,
    );
    assert_broken_update_fails_closed(&fixture, &zero_length, true);
}

#[test]
fn truncated_payload_zip_fails_closed_without_partial_commit() {
    let fixture = prepare_failure_fixture("truncated-zip");
    let valid_payload = payload_for("g2", b"MZ-REPLACEMENT-LAUNCHER", b"replacement-body");
    let truncated = &valid_payload[..valid_payload.len() / 2];
    let broken_exe = write_trailer_setup(&fixture.temp.path().join("truncated-zip.exe"), truncated);
    assert_eq!(
        payload::load_payload(None, &broken_exe).expect("trailer reads truncated zip bytes"),
        truncated
    );
    assert_broken_update_fails_closed(&fixture, &broken_exe, false);
}

#[test]
fn corrupt_payload_zip_after_valid_entry_fails_closed_without_partial_commit() {
    let fixture = prepare_failure_fixture("corrupt-zip");
    let corrupt_payload = build_stored_zip(&[
        ZipFixtureEntry::stored(
            "current.json",
            format!(
                "{{\"schema\":\"{}\",\"generation\":\"g2\"}}",
                POINTER_SCHEMA
            )
            .into_bytes(),
        ),
        ZipFixtureEntry::stored("generations/g2/part.bin", b"partial-app-body".to_vec())
            .crc_override(0x1234_5678),
        ZipFixtureEntry::stored(
            LAUNCHER_ENTRY_RELATIVE_PATH,
            b"MZ-CORRUPT-LAUNCHER".to_vec(),
        ),
    ]);
    let broken_exe = write_trailer_setup(
        &fixture.temp.path().join("corrupt-zip.exe"),
        &corrupt_payload,
    );
    assert_eq!(
        payload::load_payload(None, &broken_exe).expect("trailer reads corrupt zip bytes"),
        corrupt_payload
    );
    assert_broken_update_fails_closed(&fixture, &broken_exe, false);
}

#[test]
fn spawn_scheduled_removal_does_not_inherit_caller_stdout_redirect() {
    if let (Some(plan_path), Some(helper_path)) = (
        std::env::var_os("GB_TEST_SCHEDULED_PLAN"),
        std::env::var_os("GB_TEST_SCHEDULED_HELPER"),
    ) {
        let marker_path = PathBuf::from(
            std::env::var_os("GB_TEST_SCHEDULED_MARKER").expect("marker path env set"),
        );
        let scheduled = flow::ScheduledRemoval {
            helper_path: PathBuf::from(helper_path),
            plan_path: PathBuf::from(plan_path),
            marker_path,
            roots: Vec::new(),
        };
        flow::spawn_scheduled_removal(&scheduled).expect("spawn scheduled removal");
        println!("uninstall_strategy:scheduled");
        println!("installer_ok");
        return;
    }

    let temp = TempDir::new("scheduled-no-inherit");
    let layout = SetupLayout::resolve(Some(temp.path())).expect("layout");
    fs::create_dir_all(&layout.program_root).expect("create disposable root");

    let mut blocker = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "ping -n 30 127.0.0.1 >nul"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn blocker process");

    let plan_path = temp.path().join("cleanup.plan");
    let marker_path = layout.removal_marker_path();
    fs::create_dir_all(marker_path.parent().expect("marker parent")).expect("marker dir");
    let plan = flow::build_cleanup_plan(blocker.id(), &marker_path, &[layout.program_root]);
    fs::write(&plan_path, plan).expect("write cleanup plan");

    let helper_exe = PathBuf::from(env!("CARGO_BIN_EXE_gamebuddy-setup"));
    let current_test_exe = std::env::current_exe().expect("current test exe");
    let stdout_path = temp.path().join("uninstall-stdout.txt");
    let readback_path = temp.path().join("readback.txt");
    let batch_path = temp.path().join("verify-for-f.cmd");
    let batch = format!(
        "@echo off\r\n\"{}\" --exact spawn_scheduled_removal_does_not_inherit_caller_stdout_redirect --nocapture > \"{}\" 2>&1\r\nfor /f \"usebackq delims=\" %%L in (\"{}\") do echo %%L>> \"{}\"\r\n",
        current_test_exe.display(),
        stdout_path.display(),
        stdout_path.display(),
        readback_path.display()
    );
    fs::write(&batch_path, batch).expect("write batch script");

    let status = std::process::Command::new("cmd.exe")
        .args(["/d", "/c"])
        .arg(&batch_path)
        .env("GB_TEST_SCHEDULED_PLAN", &plan_path)
        .env("GB_TEST_SCHEDULED_HELPER", &helper_exe)
        .env("GB_TEST_SCHEDULED_MARKER", &marker_path)
        .status();

    let _ = blocker.kill();
    let _ = blocker.wait();

    assert!(status.expect("cmd status").success());
    let readback = fs::read_to_string(&readback_path).unwrap_or_default();
    assert!(
        readback.lines().any(|line| line.trim() == "installer_ok"),
        "cmd.exe for /f must read installer_ok immediately without sharing violation; got: {readback:?}"
    );
}
