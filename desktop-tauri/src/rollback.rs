use crate::update::{
    is_ordinary_directory, is_ordinary_file, is_reparse, sha256_hex, top_level_entries,
    unique_token_hex, valid_digest, valid_generation,
};
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

pub(crate) const CURRENT_POINTER_FILE_NAME: &str = "current.json";
pub(crate) const ROLLBACK_POINTER_FILE_NAME: &str = "rollback.json";
pub(crate) const HOST_POINTER_SCHEMA: &str = "gamebuddy-host-production-current/v2";
const SWAP_JOURNAL_FILE_NAME: &str = ".rollback-swap-journal.json";
const SWAP_JOURNAL_SCHEMA: &str = "gamebuddy-desktop-rollback-swap/v1";
const POINTER_KEYS: [&str; 4] = [
    "schema",
    "generation",
    "inventoryDigest",
    "runtimeAdmissionSha256",
];
const JOURNAL_KEYS: [&str; 3] = ["schema", "currentBefore", "rollbackBefore"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RollbackResult {
    Restored,
    NothingToRollBack,
    TargetUnavailable,
    Unreadable,
    PointerBusy,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct GenerationPointer {
    generation: String,
    inventory_digest: String,
    runtime_admission_sha256: String,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FaultPoint {
    AfterCurrentWriteBeforeRollbackWrite,
    AfterRollbackWriteBeforeJournalCleanup,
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

fn parse_pointer(pointer: &[u8]) -> Option<GenerationPointer> {
    let entries = top_level_entries(pointer).ok()?;
    if !exact_keys(&entries, &POINTER_KEYS) {
        return None;
    }
    let field = |key: &str| -> Option<&str> {
        entries
            .iter()
            .find(|(name, _)| name == key)
            .and_then(|(_, value)| value.as_str())
    };
    if field("schema") != Some(HOST_POINTER_SCHEMA) {
        return None;
    }
    let generation = field("generation")?;
    let inventory_digest = field("inventoryDigest")?;
    let runtime_admission_sha256 = field("runtimeAdmissionSha256")?;
    if !valid_generation(generation)
        || !valid_digest(inventory_digest)
        || !valid_digest(runtime_admission_sha256)
    {
        return None;
    }
    Some(GenerationPointer {
        generation: generation.to_owned(),
        inventory_digest: inventory_digest.to_owned(),
        runtime_admission_sha256: runtime_admission_sha256.to_owned(),
    })
}

fn pointer_selects_installed_generation(program_root: &Path, pointer: &[u8]) -> bool {
    let Some(pointer) = parse_pointer(pointer) else {
        return false;
    };
    let generations = program_root.join("generations");
    if !is_ordinary_directory(&generations) {
        return false;
    }
    let generation_root = generations.join(&pointer.generation);
    if !is_ordinary_directory(&generation_root) {
        return false;
    }
    let admission_path = generation_root.join("host-runtime-admission.json");
    if !is_ordinary_file(&admission_path) {
        return false;
    }
    let Ok(bytes) = fs::read(&admission_path) else {
        return false;
    };
    sha256_hex(&bytes) == pointer.runtime_admission_sha256
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut output, "{byte:02x}");
    }
    output
}

fn hex_decode(value: &str) -> Option<Vec<u8>> {
    if !value.len().is_multiple_of(2) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let high = hex_nibble(pair[0])?;
        let low = hex_nibble(pair[1])?;
        output.push((high << 4) | low);
    }
    Some(output)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn build_swap_journal(current_before: &[u8], rollback_before: &[u8]) -> String {
    json!({
        "schema": SWAP_JOURNAL_SCHEMA,
        "currentBefore": hex_encode(current_before),
        "rollbackBefore": hex_encode(rollback_before),
    })
    .to_string()
}

fn parse_swap_journal(bytes: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let entries = top_level_entries(bytes).ok()?;
    if !exact_keys(&entries, &JOURNAL_KEYS) {
        return None;
    }
    let field = |key: &str| -> Option<&str> {
        entries
            .iter()
            .find(|(name, _)| name == key)
            .and_then(|(_, value)| value.as_str())
    };
    if field("schema") != Some(SWAP_JOURNAL_SCHEMA) {
        return None;
    }
    let current_before = hex_decode(field("currentBefore")?)?;
    let rollback_before = hex_decode(field("rollbackBefore")?)?;
    Some((current_before, rollback_before))
}

fn write_through_temporary(destination: &Path, content: &[u8]) -> io::Result<()> {
    let parent = destination
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "destination has no parent"))?;
    let file_name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("pointer");
    let temporary = parent.join(format!(".{file_name}.{}.tmp", unique_token_hex()));
    let result = (|| -> io::Result<()> {
        fs::write(&temporary, content)?;
        fs::rename(&temporary, destination)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(windows)]
fn can_replace(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(path)
        .is_ok()
}

#[cfg(not(windows))]
fn can_replace(path: &Path) -> bool {
    OpenOptions::new().read(true).write(true).open(path).is_ok()
}

fn canonical_root(program_root: &Path) -> Result<PathBuf, RollbackResult> {
    match fs::symlink_metadata(program_root) {
        Ok(metadata) if metadata.is_dir() && !is_reparse(&metadata) => {
            Ok(program_root.to_path_buf())
        }
        _ => Err(RollbackResult::TargetUnavailable),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RollbackTargetHealth {
    Absent,
    Healthy,
    Invalid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StartupRollbackHealth {
    pub(crate) recovered_journal: bool,
    pub(crate) rollback_target: RollbackTargetHealth,
}

pub(crate) fn verify_startup_pointer_health(
    program_root: &Path,
) -> Result<StartupRollbackHealth, RollbackResult> {
    let root = canonical_root(program_root)?;
    let journal_path = root.join(SWAP_JOURNAL_FILE_NAME);
    let mut recovered_journal = false;
    match fs::symlink_metadata(&journal_path) {
        Ok(_) => match restore_inner(&root, None) {
            RollbackResult::Restored => recovered_journal = true,
            other => return Err(other),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(RollbackResult::Unreadable),
    }
    let current_path = root.join(CURRENT_POINTER_FILE_NAME);
    let current_metadata = match fs::symlink_metadata(&current_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(RollbackResult::TargetUnavailable);
        }
        Err(_) => return Err(RollbackResult::Unreadable),
    };
    if current_metadata.is_dir() || is_reparse(&current_metadata) {
        return Err(RollbackResult::TargetUnavailable);
    }
    let current_bytes = fs::read(&current_path).map_err(|_| RollbackResult::Unreadable)?;
    if parse_pointer(&current_bytes).is_none()
        || !pointer_selects_installed_generation(&root, &current_bytes)
    {
        return Err(RollbackResult::TargetUnavailable);
    }
    let rollback_path = root.join(ROLLBACK_POINTER_FILE_NAME);
    let rollback_target = match fs::symlink_metadata(&rollback_path) {
        Ok(metadata) => {
            if metadata.is_dir() || is_reparse(&metadata) {
                RollbackTargetHealth::Invalid
            } else {
                match fs::read(&rollback_path) {
                    Ok(bytes)
                        if parse_pointer(&bytes).is_some()
                            && pointer_selects_installed_generation(&root, &bytes) =>
                    {
                        RollbackTargetHealth::Healthy
                    }
                    _ => RollbackTargetHealth::Invalid,
                }
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => RollbackTargetHealth::Absent,
        Err(_) => RollbackTargetHealth::Invalid,
    };
    Ok(StartupRollbackHealth {
        recovered_journal,
        rollback_target,
    })
}

#[cfg(test)]
pub(crate) fn restore(program_root: &Path) -> RollbackResult {
    restore_inner(program_root, None)
}

#[cfg(test)]
fn restore_with_fault(program_root: &Path, fault: Option<FaultPoint>) -> RollbackResult {
    restore_inner(
        program_root,
        fault.map(|point| match point {
            FaultPoint::AfterCurrentWriteBeforeRollbackWrite => 1_u8,
            FaultPoint::AfterRollbackWriteBeforeJournalCleanup => 2_u8,
        }),
    )
}

fn restore_inner(program_root: &Path, fault: Option<u8>) -> RollbackResult {
    let root = match canonical_root(program_root) {
        Ok(root) => root,
        Err(result) => return result,
    };

    let journal_path = root.join(SWAP_JOURNAL_FILE_NAME);
    match fs::symlink_metadata(&journal_path) {
        Ok(metadata) => {
            if metadata.is_dir() || is_reparse(&metadata) {
                return RollbackResult::Unreadable;
            }
            let Ok(journal_bytes) = fs::read(&journal_path) else {
                return RollbackResult::Unreadable;
            };
            let Some((current_before, rollback_before)) = parse_swap_journal(&journal_bytes) else {
                return RollbackResult::Unreadable;
            };
            if write_through_temporary(&root.join(CURRENT_POINTER_FILE_NAME), &rollback_before)
                .is_err()
            {
                return RollbackResult::PointerBusy;
            }
            if write_through_temporary(&root.join(ROLLBACK_POINTER_FILE_NAME), &current_before)
                .is_err()
            {
                return RollbackResult::PointerBusy;
            }
            if fs::remove_file(&journal_path).is_err() {
                return RollbackResult::PointerBusy;
            }
            return RollbackResult::Restored;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return RollbackResult::Unreadable,
    }

    let rollback_path = root.join(ROLLBACK_POINTER_FILE_NAME);
    let rollback_metadata = match fs::symlink_metadata(&rollback_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return RollbackResult::NothingToRollBack;
        }
        Err(_) => return RollbackResult::Unreadable,
    };
    if rollback_metadata.is_dir() || is_reparse(&rollback_metadata) {
        return RollbackResult::TargetUnavailable;
    }
    let rollback_bytes = match fs::read(&rollback_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return RollbackResult::NothingToRollBack;
        }
        Err(_) => return RollbackResult::Unreadable,
    };
    if !pointer_selects_installed_generation(&root, &rollback_bytes) {
        return RollbackResult::TargetUnavailable;
    }

    let current_path = root.join(CURRENT_POINTER_FILE_NAME);
    let current_metadata = match fs::symlink_metadata(&current_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return RollbackResult::TargetUnavailable;
        }
        Err(_) => return RollbackResult::Unreadable,
    };
    if current_metadata.is_dir() || is_reparse(&current_metadata) {
        return RollbackResult::TargetUnavailable;
    }
    let current_bytes = match fs::read(&current_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return RollbackResult::TargetUnavailable;
        }
        Err(_) => return RollbackResult::Unreadable,
    };

    if !can_replace(&current_path) || !can_replace(&rollback_path) {
        return RollbackResult::PointerBusy;
    }

    let journal = build_swap_journal(&current_bytes, &rollback_bytes);
    if write_through_temporary(&journal_path, journal.as_bytes()).is_err() {
        return RollbackResult::PointerBusy;
    }
    match swap_pointers(
        &current_path,
        &rollback_path,
        &journal_path,
        &current_bytes,
        &rollback_bytes,
        fault,
    ) {
        Ok(()) => RollbackResult::Restored,
        Err(_) => RollbackResult::PointerBusy,
    }
}

fn swap_pointers(
    current_path: &Path,
    rollback_path: &Path,
    journal_path: &Path,
    current_bytes: &[u8],
    rollback_bytes: &[u8],
    fault: Option<u8>,
) -> io::Result<()> {
    write_through_temporary(current_path, rollback_bytes)?;
    if fault == Some(1) {
        return Err(io::Error::other("injected half-swap failure"));
    }
    write_through_temporary(rollback_path, current_bytes)?;
    if fault == Some(2) {
        return Err(io::Error::other("injected journal cleanup failure"));
    }
    fs::remove_file(journal_path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update::sha256_hex;
    use serde_json::Value;
    use std::fs;
    use std::path::{Path, PathBuf};

    const GENERATION_ONE: &str = "g-aaa111-1-00000000000000000000000000000001";
    const GENERATION_TWO: &str = "g-bbb222-2-00000000000000000000000000000002";

    struct Scratch {
        root: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "gamebuddy-tauri-rollback-{name}-{}",
                unique_token_hex()
            ));
            fs::create_dir_all(&root).expect("create scratch program root");
            Self { root }
        }

        fn path(&self) -> &Path {
            &self.root
        }

        fn current_path(&self) -> PathBuf {
            self.root.join(CURRENT_POINTER_FILE_NAME)
        }

        fn rollback_path(&self) -> PathBuf {
            self.root.join(ROLLBACK_POINTER_FILE_NAME)
        }

        fn journal_path(&self) -> PathBuf {
            self.root.join(SWAP_JOURNAL_FILE_NAME)
        }

        fn generation_path(&self, generation: &str) -> PathBuf {
            self.root.join("generations").join(generation)
        }

        fn install_generation(&self, generation: &str) -> String {
            let generation_root = self.generation_path(generation);
            fs::create_dir_all(&generation_root).expect("create generation root");
            let admission = format!("admission:{generation}");
            fs::write(
                generation_root.join("host-runtime-admission.json"),
                admission.as_bytes(),
            )
            .expect("write admission");
            sha256_hex(admission.as_bytes())
        }

        fn write_pointer(&self, path: &Path, generation: &str, admission_digest: &str) {
            let pointer = json!({
                "schema": HOST_POINTER_SCHEMA,
                "generation": generation,
                "inventoryDigest": "b".repeat(64),
                "runtimeAdmissionSha256": admission_digest,
            });
            fs::write(path, serde_json::to_vec(&pointer).unwrap()).expect("write pointer");
        }

        fn install_pair(&self) -> (String, String) {
            let first = self.install_generation(GENERATION_ONE);
            let second = self.install_generation(GENERATION_TWO);
            self.write_pointer(&self.current_path(), GENERATION_TWO, &second);
            self.write_pointer(&self.rollback_path(), GENERATION_ONE, &first);
            (first, second)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn selected_generation(path: &Path) -> String {
        let bytes = fs::read(path).expect("read pointer");
        let value: Value = serde_json::from_slice(&bytes).expect("parse pointer");
        value
            .get("generation")
            .and_then(Value::as_str)
            .expect("generation")
            .to_owned()
    }

    #[cfg(windows)]
    fn open_locked(path: &Path, share_mode: u32) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new()
            .read(true)
            .write(share_mode == 0)
            .share_mode(share_mode)
            .open(path)
            .expect("open locked file")
    }

    #[cfg(not(windows))]
    fn open_locked(_path: &Path, _share_mode: u32) -> fs::File {
        unimplemented!("locking test is Windows-only")
    }

    #[test]
    fn pointer_parser_enforces_schema_exact_keys_generation_and_digest_shapes() {
        let digest = "a".repeat(64);
        let valid = json!({
            "schema": HOST_POINTER_SCHEMA,
            "generation": GENERATION_ONE,
            "inventoryDigest": "b".repeat(64),
            "runtimeAdmissionSha256": digest,
        })
        .to_string();
        let parsed = parse_pointer(valid.as_bytes()).expect("valid pointer");
        assert_eq!(parsed.generation, GENERATION_ONE);
        assert_eq!(parsed.inventory_digest, "b".repeat(64));
        assert_eq!(parsed.runtime_admission_sha256, digest);

        let reordered = format!(
            "{{\"runtimeAdmissionSha256\":\"{digest}\",\"inventoryDigest\":\"{}\",\"generation\":\"{GENERATION_ONE}\",\"schema\":\"{HOST_POINTER_SCHEMA}\"}}",
            "b".repeat(64)
        );
        assert!(parse_pointer(reordered.as_bytes()).is_some());

        let rejected = [
            "not json".to_owned(),
            "[]".to_owned(),
            json!({"schema": "gamebuddy-host-production-current/v1", "generation": GENERATION_ONE, "inventoryDigest": "b".repeat(64), "runtimeAdmissionSha256": digest}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": GENERATION_ONE, "inventoryDigest": "b".repeat(64)}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": GENERATION_ONE, "inventoryDigest": "b".repeat(64), "runtimeAdmissionSha256": digest, "extra": true}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": "g-ABC-1-00000000000000000000000000000000", "inventoryDigest": "b".repeat(64), "runtimeAdmissionSha256": digest}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": "g-abc-x-00000000000000000000000000000000", "inventoryDigest": "b".repeat(64), "runtimeAdmissionSha256": digest}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": GENERATION_ONE, "inventoryDigest": "B".repeat(64), "runtimeAdmissionSha256": digest}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": GENERATION_ONE, "inventoryDigest": "b".repeat(63), "runtimeAdmissionSha256": digest}).to_string(),
            json!({"schema": HOST_POINTER_SCHEMA, "generation": GENERATION_ONE, "inventoryDigest": "b".repeat(64), "runtimeAdmissionSha256": 7}).to_string(),
        ];
        for pointer in rejected {
            assert!(
                parse_pointer(pointer.as_bytes()).is_none(),
                "must reject pointer: {pointer}"
            );
        }
        let duplicate = format!(
            "{{\"schema\":\"{HOST_POINTER_SCHEMA}\",\"schema\":\"{HOST_POINTER_SCHEMA}\",\"generation\":\"{GENERATION_ONE}\",\"runtimeAdmissionSha256\":\"{digest}\"}}"
        );
        assert!(parse_pointer(duplicate.as_bytes()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn restore_selects_the_previous_generation_and_allows_stepping_forward() {
        let scratch = Scratch::new("restore");
        let _ = scratch.install_pair();
        assert_eq!(restore(scratch.path()), RollbackResult::Restored);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_ONE);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_TWO
        );
        assert!(!scratch.journal_path().exists());
        assert_eq!(restore(scratch.path()), RollbackResult::Restored);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_ONE
        );
        assert!(
            fs::read_dir(scratch.path())
                .unwrap()
                .filter_map(|entry| entry.ok())
                .all(|entry| !entry.file_name().to_string_lossy().ends_with(".tmp"))
        );
    }

    #[cfg(windows)]
    #[test]
    fn restore_reports_nothing_to_roll_back_when_no_pointer_was_recorded() {
        let scratch = Scratch::new("nothing");
        let first = scratch.install_generation(GENERATION_ONE);
        scratch.write_pointer(&scratch.current_path(), GENERATION_ONE, &first);
        assert_eq!(restore(scratch.path()), RollbackResult::NothingToRollBack);
        fs::remove_file(scratch.current_path()).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::NothingToRollBack);
    }

    #[cfg(windows)]
    #[test]
    fn restore_refuses_missing_or_unmatched_generation_without_changing_pointers() {
        let scratch = Scratch::new("unavailable");
        let _ = scratch.install_pair();
        fs::remove_dir_all(scratch.generation_path(GENERATION_ONE)).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_ONE
        );
        assert!(!scratch.journal_path().exists());

        let scratch = Scratch::new("digest");
        let _ = scratch.install_pair();
        scratch.write_pointer(&scratch.rollback_path(), GENERATION_ONE, &"a".repeat(64));
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);

        let scratch = Scratch::new("invalid-pointer");
        let _ = scratch.install_pair();
        fs::write(scratch.rollback_path(), "{ not a pointer").unwrap();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);

        let scratch = Scratch::new("rollback-dir");
        let _ = scratch.install_pair();
        fs::remove_file(scratch.rollback_path()).unwrap();
        fs::create_dir(scratch.rollback_path()).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);

        let scratch = Scratch::new("current-missing");
        let _ = scratch.install_pair();
        fs::remove_file(scratch.current_path()).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
        assert!(scratch.rollback_path().exists());

        let scratch = Scratch::new("admission-dir");
        let _ = scratch.install_pair();
        let admission = scratch
            .generation_path(GENERATION_ONE)
            .join("host-runtime-admission.json");
        fs::remove_file(&admission).unwrap();
        fs::create_dir(&admission).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::TargetUnavailable);
    }

    #[cfg(windows)]
    #[test]
    fn restore_reports_unreadable_for_held_handles_and_pointer_busy_for_shared_read_locks() {
        let scratch = Scratch::new("unreadable-rollback");
        let _ = scratch.install_pair();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        {
            let _lock = open_locked(&scratch.rollback_path(), 0);
            assert_eq!(restore(scratch.path()), RollbackResult::Unreadable);
        }
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);

        let scratch = Scratch::new("unreadable-current");
        let _ = scratch.install_pair();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        {
            let _lock = open_locked(&scratch.current_path(), 0);
            assert_eq!(restore(scratch.path()), RollbackResult::Unreadable);
        }
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);

        let scratch = Scratch::new("busy-current");
        let _ = scratch.install_pair();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        {
            let _lock = open_locked(&scratch.current_path(), 1);
            assert_eq!(restore(scratch.path()), RollbackResult::PointerBusy);
        }
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);

        let scratch = Scratch::new("busy-rollback");
        let _ = scratch.install_pair();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        {
            let _lock = open_locked(&scratch.rollback_path(), 1);
            assert_eq!(restore(scratch.path()), RollbackResult::PointerBusy);
        }
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);
    }

    #[cfg(windows)]
    #[test]
    fn half_swap_failure_leaves_a_journal_and_the_next_run_recovers_completely() {
        let scratch = Scratch::new("half-swap");
        let _ = scratch.install_pair();
        let result = restore_with_fault(
            scratch.path(),
            Some(FaultPoint::AfterCurrentWriteBeforeRollbackWrite),
        );
        assert_eq!(result, RollbackResult::PointerBusy);
        assert!(scratch.journal_path().exists());
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_ONE);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_ONE
        );

        assert_eq!(restore(scratch.path()), RollbackResult::Restored);
        assert!(!scratch.journal_path().exists());
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_ONE);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_TWO
        );

        assert_eq!(restore(scratch.path()), RollbackResult::Restored);
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_TWO);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_ONE
        );
    }

    #[cfg(windows)]
    #[test]
    fn crash_after_both_writes_before_journal_cleanup_recovers_idempotently() {
        let scratch = Scratch::new("crash-cleanup");
        let _ = scratch.install_pair();
        let result = restore_with_fault(
            scratch.path(),
            Some(FaultPoint::AfterRollbackWriteBeforeJournalCleanup),
        );
        assert_eq!(result, RollbackResult::PointerBusy);
        assert!(scratch.journal_path().exists());
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_ONE);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_TWO
        );

        assert_eq!(restore(scratch.path()), RollbackResult::Restored);
        assert!(!scratch.journal_path().exists());
        assert_eq!(selected_generation(&scratch.current_path()), GENERATION_ONE);
        assert_eq!(
            selected_generation(&scratch.rollback_path()),
            GENERATION_TWO
        );
    }

    #[cfg(windows)]
    #[test]
    fn malformed_journal_is_unreadable_and_leaves_pointers_untouched() {
        let scratch = Scratch::new("bad-journal");
        let _ = scratch.install_pair();
        fs::write(scratch.journal_path(), "{ bad journal").unwrap();
        let current_before = fs::read(scratch.current_path()).unwrap();
        let rollback_before = fs::read(scratch.rollback_path()).unwrap();
        assert_eq!(restore(scratch.path()), RollbackResult::Unreadable);
        assert_eq!(fs::read(scratch.current_path()).unwrap(), current_before);
        assert_eq!(fs::read(scratch.rollback_path()).unwrap(), rollback_before);
        assert!(scratch.journal_path().exists());
    }
}
