use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::update::{is_reparse, top_level_entries};

pub(crate) const REQUEST_FILE_NAME: &str = "companion-switch-request.json";
pub(crate) const REQUEST_SCHEMA: &str = "gamebuddy-companion-switch-request/v1";
const STATUS_REQUESTED: &str = "requested";
pub(crate) const PARKED_DIRECTORY_NAME: &str = "parked-companions";
pub(crate) const PARKED_INDEX_FILE_NAME: &str = "index.json";
pub(crate) const PARKED_INDEX_SCHEMA: &str = "gamebuddy-parked-companions/v1";
pub(crate) const IDENTITY_FILE_NAME: &str = "deployment-identity.json";
pub(crate) const IDENTITY_SCHEMA: &str = "gamebuddy-deployment-identity/v1";
pub(crate) const PRODUCTION_AUTHORITY_DIRECTORY_NAME: &str = ".gamebuddy-semantic-continuity-v1";
pub(crate) const PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME: &str =
    "production-authority-marker.json";

pub(crate) const VERDICT_SCHEMA: &str = "gamebuddy-desktop-companion-switch/v1";
pub(crate) const VERDICT_REFUSED_OUTCOME: &str = "companion_switch_refused";
pub(crate) const RETAINED_VERDICTS: usize = 20;
pub(crate) const PARKED_ROOT_REMEDY_ACTION: &str = "请先退出 GameBuddy，再把这个文件夹移出 parked-companions 目录并妥善保留；在确认文件夹内容之前，请不要删除 parked-companions/index.json 中对应这条目录的索引项。随后重新启动 GameBuddy 并再次选择她：如果该伙伴已没有停放的数据目录，切换会把她当作从未在此游玩过的伙伴并建立全新的基线。你的对话、记忆和游戏绑定都安全地保存在这个目录之外，不会被删除。";
pub(crate) const FIRST_RUN_STAGING_MARKER_FILE_NAME: &str = "deployment-first-run-staging.json";
const FIRST_RUN_STAGING_MARKER_SCHEMA: &str = "gamebuddy-deployment-first-run-staging/v1";
const MANIFEST_SCHEMA_VERSION: i64 = 2;
const MANIFEST_TOPOLOGY: &str = "independent_chat_and_game_surfaces";
const MANIFEST_TOP_LEVEL_KEYS: [&str; 6] = [
    "schemaVersion",
    "topology",
    "runtimeRoot",
    "principal",
    "bootstrapOperationId",
    "authorityGeneration",
];
const MANIFEST_PRINCIPAL_KEYS: [&str; 3] = ["continuityId", "companionId", "playerId"];

const REQUEST_KEYS: [&str; 6] = [
    "schemaVersion",
    "requestId",
    "status",
    "expectedActiveCompanionId",
    "targetCompanionId",
    "targetContinuityId",
];
const IDENTITY_KEYS: [&str; 6] = [
    "schemaVersion",
    "continuityId",
    "companionId",
    "playerId",
    "bootstrapOperationId",
    "authorityGeneration",
];
const PARKED_INDEX_KEYS: [&str; 2] = ["schemaVersion", "entries"];
const PARKED_ENTRY_KEYS: [&str; 6] = [
    "companionId",
    "continuityId",
    "playerId",
    "bootstrapOperationId",
    "authorityGeneration",
    "directoryName",
];

pub(crate) fn switch_request_path(data_root: &Path) -> PathBuf {
    data_root.join(REQUEST_FILE_NAME)
}

pub(crate) fn parked_directory_path(data_root: &Path) -> PathBuf {
    data_root.join(PARKED_DIRECTORY_NAME)
}

pub(crate) fn parked_root_path(data_root: &Path, directory_name: &str) -> PathBuf {
    parked_directory_path(data_root).join(directory_name)
}

pub(crate) fn parked_index_path(data_root: &Path) -> PathBuf {
    parked_directory_path(data_root).join(PARKED_INDEX_FILE_NAME)
}

pub(crate) fn production_authority_directory(data_root: &Path) -> PathBuf {
    data_root.join(PRODUCTION_AUTHORITY_DIRECTORY_NAME)
}

pub(crate) fn is_production_authority_complete_in(authority_root: &Path) -> bool {
    let marker = authority_root.join(PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME);
    match fs::symlink_metadata(marker) {
        Ok(_) => true,
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(_) => true,
    }
}

pub(crate) fn is_identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SwitchRequest {
    pub(crate) request_id: String,
    pub(crate) expected_active_companion_id: String,
    pub(crate) target_companion_id: String,
    pub(crate) target_continuity_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RequestRejection {
    InvalidJson,
    NotAnObject,
    WrongKeys,
    UnsupportedSchema,
    UnsupportedStatus,
    InvalidIdentifier(&'static str),
}

fn exact_key_set(entries: &[(String, Value)], expected: &[&str]) -> bool {
    if entries.len() != expected.len() {
        return false;
    }
    expected
        .iter()
        .all(|key| entries.iter().filter(|(name, _)| name == key).count() == 1)
}

static NULL_VALUE: Value = Value::Null;

fn entry_field<'a>(entries: &'a [(String, Value)], key: &str) -> &'a Value {
    entries
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value)
        .unwrap_or(&NULL_VALUE)
}

fn opaque_identifier<'a>(
    entries: &'a [(String, Value)],
    key: &'static str,
) -> Result<&'a str, RequestRejection> {
    entry_field(entries, key)
        .as_str()
        .filter(|value| is_identifier(value))
        .ok_or(RequestRejection::InvalidIdentifier(key))
}

pub(crate) fn validate_switch_request(bytes: &[u8]) -> Result<SwitchRequest, RequestRejection> {
    let entries = top_level_entries(bytes).map_err(|error| match error {
        crate::update::JsonRootError::NotJson => RequestRejection::InvalidJson,
        crate::update::JsonRootError::NotObject => RequestRejection::NotAnObject,
    })?;
    if !exact_key_set(&entries, &REQUEST_KEYS) {
        return Err(RequestRejection::WrongKeys);
    }
    if entry_field(&entries, "schemaVersion").as_str() != Some(REQUEST_SCHEMA) {
        return Err(RequestRejection::UnsupportedSchema);
    }
    if entry_field(&entries, "status").as_str() != Some(STATUS_REQUESTED) {
        return Err(RequestRejection::UnsupportedStatus);
    }
    Ok(SwitchRequest {
        request_id: opaque_identifier(&entries, "requestId")?.to_owned(),
        expected_active_companion_id: opaque_identifier(&entries, "expectedActiveCompanionId")?
            .to_owned(),
        target_companion_id: opaque_identifier(&entries, "targetCompanionId")?.to_owned(),
        target_continuity_id: opaque_identifier(&entries, "targetContinuityId")?.to_owned(),
    })
}

pub(crate) fn read_switch_request(
    data_root: &Path,
) -> Result<Option<SwitchRequest>, RequestRejection> {
    match fs::read(switch_request_path(data_root)) {
        Ok(bytes) => validate_switch_request(&bytes).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(RequestRejection::InvalidJson),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RefusalLifetime {
    Permanent,
    Transient,
}

impl RefusalLifetime {
    pub(crate) fn consumes_request(self) -> bool {
        self == Self::Permanent
    }

    #[cfg(test)]
    pub(crate) fn keeps_request(self) -> bool {
        self == Self::Transient
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RefusalReason {
    RecordUnreadable,
    RequestStale,
    TargetRootMissing,
    TargetAuthorityIncomplete,
    HostStillRunning,
    ParkedDirectoryCollision,
}

impl RefusalReason {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::RecordUnreadable => "companion_switch_record_unreadable",
            Self::RequestStale => "companion_switch_request_stale",
            Self::TargetRootMissing | Self::ParkedDirectoryCollision => {
                "companion_switch_unavailable"
            }
            Self::TargetAuthorityIncomplete => "companion_switch_target_authority_incomplete",
            Self::HostStillRunning => "companion_switch_host_still_running",
        }
    }

    pub(crate) fn lifetime(self) -> RefusalLifetime {
        match self {
            Self::RecordUnreadable
            | Self::RequestStale
            | Self::TargetRootMissing
            | Self::TargetAuthorityIncomplete => RefusalLifetime::Permanent,
            Self::HostStillRunning | Self::ParkedDirectoryCollision => RefusalLifetime::Transient,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CompanionSwitchStatus {
    None,
    Switched,
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CompanionSwitchParkedRoot {
    pub(crate) directory: String,
    pub(crate) contents: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CompanionSwitchOutcome {
    pub(crate) status: CompanionSwitchStatus,
    pub(crate) code: Option<&'static str>,
    pub(crate) active_companion_id: Option<String>,
    pub(crate) target_companion_id: Option<String>,
    pub(crate) lifetime: Option<RefusalLifetime>,
    pub(crate) parked_root: Option<CompanionSwitchParkedRoot>,
}

pub(crate) fn refuse_request(
    data_root: &Path,
    active_companion_id: Option<&str>,
    request: Option<&SwitchRequest>,
    reason: RefusalReason,
    parked_root: Option<CompanionSwitchParkedRoot>,
) -> CompanionSwitchOutcome {
    let lifetime = reason.lifetime();
    if lifetime.consumes_request() {
        let _ = fs::remove_file(switch_request_path(data_root));
    }
    CompanionSwitchOutcome {
        status: CompanionSwitchStatus::Refused,
        code: Some(reason.code()),
        active_companion_id: active_companion_id.map(str::to_owned),
        target_companion_id: request.map(|value| value.target_companion_id.clone()),
        lifetime: Some(lifetime),
        parked_root,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DeploymentIdentityValues {
    pub(crate) continuity_id: String,
    pub(crate) companion_id: String,
    pub(crate) player_id: String,
    pub(crate) bootstrap_operation_id: String,
    pub(crate) authority_generation: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParkedCompanion {
    pub(crate) companion_id: String,
    pub(crate) continuity_id: String,
    pub(crate) player_id: String,
    pub(crate) bootstrap_operation_id: String,
    pub(crate) authority_generation: i32,
    pub(crate) directory_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReconcileError {
    IdentityUnreadable,
    ParkedIndexUnavailable,
    Io,
}

pub(crate) fn read_active_identity(
    data_root: &Path,
) -> Result<DeploymentIdentityValues, ReconcileError> {
    let path = data_root.join(IDENTITY_FILE_NAME);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if is_reparse(&metadata) || metadata.is_dir() => {
            return Err(ReconcileError::IdentityUnreadable);
        }
        Ok(_) => {}
        Err(_) => return Err(ReconcileError::IdentityUnreadable),
    }
    let bytes = fs::read(&path).map_err(|_| ReconcileError::IdentityUnreadable)?;
    let entries = top_level_entries(&bytes).map_err(|_| ReconcileError::IdentityUnreadable)?;
    if !exact_key_set(&entries, &IDENTITY_KEYS)
        || entry_field(&entries, "schemaVersion").as_str() != Some(IDENTITY_SCHEMA)
    {
        return Err(ReconcileError::IdentityUnreadable);
    }
    let identifier = |key: &str| -> Result<String, ReconcileError> {
        entry_field(&entries, key)
            .as_str()
            .filter(|value| is_identifier(value))
            .map(str::to_owned)
            .ok_or(ReconcileError::IdentityUnreadable)
    };
    let generation = entry_field(&entries, "authorityGeneration")
        .as_i64()
        .filter(|value| (1..=i64::from(i32::MAX)).contains(value))
        .and_then(|value| i32::try_from(value).ok())
        .ok_or(ReconcileError::IdentityUnreadable)?;
    Ok(DeploymentIdentityValues {
        continuity_id: identifier("continuityId")?,
        companion_id: identifier("companionId")?,
        player_id: identifier("playerId")?,
        bootstrap_operation_id: identifier("bootstrapOperationId")?,
        authority_generation: generation,
    })
}

pub(crate) fn read_parked_index(data_root: &Path) -> Result<Vec<ParkedCompanion>, ReconcileError> {
    let path = parked_index_path(data_root);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(ReconcileError::ParkedIndexUnavailable),
    };
    let entries = top_level_entries(&bytes).map_err(|_| ReconcileError::ParkedIndexUnavailable)?;
    if !exact_key_set(&entries, &PARKED_INDEX_KEYS)
        || entry_field(&entries, "schemaVersion").as_str() != Some(PARKED_INDEX_SCHEMA)
    {
        return Err(ReconcileError::ParkedIndexUnavailable);
    }
    let entry_values = entry_field(&entries, "entries")
        .as_array()
        .ok_or(ReconcileError::ParkedIndexUnavailable)?;
    let mut parked = Vec::with_capacity(entry_values.len());
    for entry in entry_values {
        let entry_object = entry
            .as_object()
            .ok_or(ReconcileError::ParkedIndexUnavailable)?;
        let entry_entries: Vec<(String, Value)> = entry_object
            .iter()
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if !exact_key_set(&entry_entries, &PARKED_ENTRY_KEYS) {
            return Err(ReconcileError::ParkedIndexUnavailable);
        }
        let identifier = |key: &str| -> Result<String, ReconcileError> {
            entry_field(&entry_entries, key)
                .as_str()
                .filter(|value| is_identifier(value))
                .map(str::to_owned)
                .ok_or(ReconcileError::ParkedIndexUnavailable)
        };
        let generation = entry_field(&entry_entries, "authorityGeneration")
            .as_i64()
            .filter(|value| (1..=i64::from(i32::MAX)).contains(value))
            .and_then(|value| i32::try_from(value).ok())
            .ok_or(ReconcileError::ParkedIndexUnavailable)?;
        parked.push(ParkedCompanion {
            companion_id: identifier("companionId")?,
            continuity_id: identifier("continuityId")?,
            player_id: identifier("playerId")?,
            bootstrap_operation_id: identifier("bootstrapOperationId")?,
            authority_generation: generation,
            directory_name: identifier("directoryName")?,
        });
    }
    Ok(parked)
}

pub(crate) fn write_atomically(path: &Path, json: &str) -> io::Result<()> {
    let mut temporary_name = path.as_os_str().to_os_string();
    temporary_name.push(".tmp");
    let temporary = PathBuf::from(temporary_name);
    let result = (|| -> io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(json.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

pub(crate) fn write_parked_index(data_root: &Path, entries: &[ParkedCompanion]) -> io::Result<()> {
    fs::create_dir_all(parked_directory_path(data_root))?;
    let entries_json: Vec<Value> = entries
        .iter()
        .map(|entry| {
            json!({
                "companionId": entry.companion_id,
                "continuityId": entry.continuity_id,
                "playerId": entry.player_id,
                "bootstrapOperationId": entry.bootstrap_operation_id,
                "authorityGeneration": entry.authority_generation,
                "directoryName": entry.directory_name,
            })
        })
        .collect();
    let document = json!({
        "schemaVersion": PARKED_INDEX_SCHEMA,
        "entries": entries_json,
    });
    write_atomically(&parked_index_path(data_root), &document.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReconcileOutcome {
    IdentityMissing,
    ActiveRootPresent,
    ActiveRootCleanedNeverParked { removed: usize },
    NoMatchingParkedEntry,
    ParkedRootMissing,
    ParkedRootIncomplete,
    Restored { companion_id: String },
}

pub(crate) fn reconcile_startup(data_root: &Path) -> Result<ReconcileOutcome, ReconcileError> {
    let identity_path = data_root.join(IDENTITY_FILE_NAME);
    if !identity_path.exists() {
        return Ok(ReconcileOutcome::IdentityMissing);
    }
    let identity = read_active_identity(data_root)?;
    let mut parked = read_parked_index(data_root)?;
    let active_root = production_authority_directory(data_root);
    if active_root.is_dir() {
        let before = parked.len();
        parked.retain(|entry| {
            !(entry.companion_id == identity.companion_id
                && !parked_root_path(data_root, &entry.directory_name).is_dir())
        });
        let removed = before - parked.len();
        if removed > 0 {
            write_parked_index(data_root, &parked).map_err(|_| ReconcileError::Io)?;
            return Ok(ReconcileOutcome::ActiveRootCleanedNeverParked { removed });
        }
        return Ok(ReconcileOutcome::ActiveRootPresent);
    }
    let Some(position) = parked
        .iter()
        .position(|entry| entry.companion_id == identity.companion_id)
    else {
        return Ok(ReconcileOutcome::NoMatchingParkedEntry);
    };
    let mine = parked[position].clone();
    let mine_root = parked_root_path(data_root, &mine.directory_name);
    if !mine_root.is_dir() {
        return Ok(ReconcileOutcome::ParkedRootMissing);
    }
    if !is_production_authority_complete_in(&mine_root) {
        return Ok(ReconcileOutcome::ParkedRootIncomplete);
    }
    fs::rename(&mine_root, &active_root).map_err(|_| ReconcileError::Io)?;
    parked.remove(position);
    write_parked_index(data_root, &parked).map_err(|_| ReconcileError::Io)?;
    Ok(ReconcileOutcome::Restored {
        companion_id: identity.companion_id,
    })
}

pub(crate) fn build_companion_switch_verdict_json(
    outcome: &CompanionSwitchOutcome,
    recorded_at_unix_ms: i64,
) -> Option<String> {
    if outcome.status != CompanionSwitchStatus::Refused {
        return None;
    }
    let code = outcome.code?;
    let remedy = outcome.parked_root.as_ref().map(|parked_root| {
        json!({
            "directory": parked_root.directory,
            "contents": parked_root.contents,
            "action": PARKED_ROOT_REMEDY_ACTION,
        })
    });
    let record = json!({
        "schema": VERDICT_SCHEMA,
        "version": 1,
        "outcome": VERDICT_REFUSED_OUTCOME,
        "code": code,
        "targetCompanionId": outcome.target_companion_id.as_deref(),
        "activeCompanionId": outcome.active_companion_id.as_deref(),
        "requestKept": outcome.lifetime == Some(RefusalLifetime::Transient),
        "remedy": remedy,
        "recordedAtUnixMs": recorded_at_unix_ms,
    });
    Some(record.to_string())
}

pub(crate) fn prune_companion_switch_verdicts(operational_root: &Path) {
    prune_verdict_files(operational_root, "companion-switch-", RETAINED_VERDICTS);
}

pub(crate) fn write_companion_switch_verdict(
    operational_root: &Path,
    outcome: &CompanionSwitchOutcome,
    recorded_at_unix_ms: i64,
) -> bool {
    let Some(record) = build_companion_switch_verdict_json(outcome, recorded_at_unix_ms) else {
        return false;
    };
    let stamp = format_utc_stamp_ms(recorded_at_unix_ms);
    let path = operational_root.join(format!("companion-switch-{stamp}.json"));
    if fs::write(&path, format!("{record}\n")).is_err() {
        return false;
    }
    prune_companion_switch_verdicts(operational_root);
    true
}

pub(crate) fn prune_verdict_files(operational_root: &Path, prefix: &str, retained: usize) {
    let Ok(entries) = fs::read_dir(operational_root) else {
        return;
    };
    let mut verdicts: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .map(|name| name.starts_with(prefix) && name.ends_with(".json"))
                .unwrap_or(false)
        })
        .map(|entry| entry.path())
        .collect();
    if verdicts.len() <= retained {
        return;
    }
    verdicts.sort_by(|left, right| {
        left.file_name()
            .and_then(|name| name.to_str())
            .cmp(&right.file_name().and_then(|name| name.to_str()))
    });
    let remove_count = verdicts.len() - retained;
    for path in verdicts.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

fn parked_directory_name(unix_ms: i64, companion_id: &str) -> String {
    let days = unix_ms.div_euclid(86_400_000);
    let millis_of_day = unix_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let total_seconds = millis_of_day / 1_000;
    let hour = total_seconds / 3_600;
    let minute = (total_seconds % 3_600) / 60;
    let second = total_seconds % 60;
    format!("{year:04}{month:02}{day:02}T{hour:02}{minute:02}{second:02}Z-{companion_id}")
}

fn remove_request(data_root: &Path) {
    let _ = fs::remove_file(switch_request_path(data_root));
}

fn parked_root_contents(parked_root: &Path) -> Vec<String> {
    let mut names = Vec::new();
    if let Ok(entries) = fs::read_dir(parked_root) {
        for entry in entries.flatten() {
            if entry
                .file_type()
                .map(|kind| kind.is_file())
                .unwrap_or(false)
                && let Some(name) = entry.file_name().to_str()
            {
                names.push(name.to_owned());
            }
        }
    }
    names.sort();
    names
}

fn authority_files_are_free(authority_root: &Path) -> bool {
    let entries = match fs::read_dir(authority_root) {
        Ok(entries) => entries,
        Err(_) => return false,
    };
    for entry in entries.flatten() {
        if !entry
            .file_type()
            .map(|kind| kind.is_file())
            .unwrap_or(false)
        {
            continue;
        }
        let path = entry.path();
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            if fs::OpenOptions::new()
                .read(true)
                .write(true)
                .share_mode(0)
                .open(&path)
                .is_err()
            {
                return false;
            }
        }
        #[cfg(not(windows))]
        {
            if fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
                .is_err()
            {
                return false;
            }
        }
    }
    true
}

fn authority_is_released(authority_root: &Path, ceiling: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + ceiling;
    loop {
        if authority_files_are_free(authority_root) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn identity_json(values: &DeploymentIdentityValues) -> String {
    json!({
        "schemaVersion": IDENTITY_SCHEMA,
        "continuityId": values.continuity_id,
        "companionId": values.companion_id,
        "playerId": values.player_id,
        "bootstrapOperationId": values.bootstrap_operation_id,
        "authorityGeneration": values.authority_generation,
    })
    .to_string()
}

fn projection_json(data_root: &Path, values: &DeploymentIdentityValues) -> String {
    json!({
        "schemaVersion": 2,
        "topology": "independent_chat_and_game_surfaces",
        "runtimeRoot": data_root.to_string_lossy(),
        "principal": {
            "continuityId": values.continuity_id,
            "companionId": values.companion_id,
            "playerId": values.player_id,
        },
        "bootstrapOperationId": values.bootstrap_operation_id,
        "authorityGeneration": values.authority_generation,
    })
    .to_string()
}

fn write_identity(data_root: &Path, values: &DeploymentIdentityValues) -> io::Result<()> {
    write_atomically(&data_root.join(IDENTITY_FILE_NAME), &identity_json(values))
}

fn write_projection(
    operational_root: &Path,
    data_root: &Path,
    values: &DeploymentIdentityValues,
) -> io::Result<()> {
    write_atomically(
        &operational_root.join(crate::sidecar_launch::DEPLOYMENT_MANIFEST_FILE_NAME),
        &projection_json(data_root, values),
    )
}

fn entry_for(values: &DeploymentIdentityValues, directory_name: &str) -> ParkedCompanion {
    ParkedCompanion {
        companion_id: values.companion_id.clone(),
        continuity_id: values.continuity_id.clone(),
        player_id: values.player_id.clone(),
        bootstrap_operation_id: values.bootstrap_operation_id.clone(),
        authority_generation: values.authority_generation,
        directory_name: directory_name.to_owned(),
    }
}

fn apply_switch(
    data_root: &Path,
    operational_root: &Path,
    active: &DeploymentIdentityValues,
    request: &SwitchRequest,
    parked: &[ParkedCompanion],
    target: Option<&ParkedCompanion>,
    now_unix_ms: i64,
) -> Result<CompanionSwitchOutcome, ReconcileError> {
    let active_root = production_authority_directory(data_root);
    let active_root_exists = active_root.is_dir();
    let parked_name = parked_directory_name(now_unix_ms, &active.companion_id);
    let next = match target {
        Some(target) => DeploymentIdentityValues {
            continuity_id: target.continuity_id.clone(),
            companion_id: target.companion_id.clone(),
            player_id: target.player_id.clone(),
            bootstrap_operation_id: target.bootstrap_operation_id.clone(),
            authority_generation: target.authority_generation,
        },
        None => DeploymentIdentityValues {
            continuity_id: request.target_continuity_id.clone(),
            companion_id: request.target_companion_id.clone(),
            player_id: active.player_id.clone(),
            bootstrap_operation_id: format!("bootstrap-{}", crate::update::unique_token_hex()),
            authority_generation: 1,
        },
    };
    let parked_root = parked_root_path(data_root, &parked_name);
    let target_root = target.map(|entry| parked_root_path(data_root, &entry.directory_name));
    let manifest_path = operational_root.join(crate::sidecar_launch::DEPLOYMENT_MANIFEST_FILE_NAME);
    let manifest_existed = manifest_path.is_file();
    let mut moved_active = false;
    let mut wrote_projection = false;
    let mut identity_replaced = false;
    let mut moved_target = false;
    let mut index_updated_for_target = false;

    let result = (|| -> io::Result<()> {
        fs::create_dir_all(parked_directory_path(data_root))?;
        if active_root_exists {
            let mut entries = parked.to_vec();
            entries.push(entry_for(active, &parked_name));
            write_parked_index(data_root, &entries)?;
        }
        if manifest_path.exists() {
            fs::remove_file(&manifest_path)?;
            wrote_projection = true;
        }
        if active_root_exists {
            fs::rename(&active_root, &parked_root)?;
            moved_active = true;
        }
        write_identity(data_root, &next)?;
        identity_replaced = true;
        if let (Some(target), Some(target_root)) = (target, &target_root) {
            fs::rename(target_root, &active_root)?;
            moved_target = true;
            let remaining: Vec<ParkedCompanion> = parked
                .iter()
                .filter(|entry| entry.companion_id != target.companion_id)
                .cloned()
                .collect();
            write_parked_index(data_root, &remaining)?;
            index_updated_for_target = true;
        }
        remove_request(data_root);
        Ok(())
    })();

    if result.is_err() {
        if index_updated_for_target {
            let mut entries: Vec<ParkedCompanion> = parked
                .iter()
                .filter(|entry| {
                    entry.companion_id
                        != target
                            .map(|value| value.companion_id.as_str())
                            .unwrap_or("")
                })
                .cloned()
                .collect();
            entries.push(entry_for(active, &parked_name));
            let _ = write_parked_index(data_root, &entries);
        }
        if moved_target && let Some(target_root) = &target_root {
            let _ = fs::rename(&active_root, target_root);
        }
        if identity_replaced {
            let _ = write_identity(data_root, active);
        }
        if moved_active {
            let _ = fs::rename(&parked_root, &active_root);
        }
        if wrote_projection || manifest_existed {
            let _ = write_projection(operational_root, data_root, active);
        } else {
            let _ = fs::remove_file(&manifest_path);
        }
        return Err(ReconcileError::Io);
    }
    Ok(CompanionSwitchOutcome {
        status: CompanionSwitchStatus::Switched,
        code: None,
        active_companion_id: Some(next.companion_id.clone()),
        target_companion_id: Some(next.companion_id),
        lifetime: None,
        parked_root: None,
    })
}

pub(crate) fn preflight_before_sidecar_spawn(
    data_root: &Path,
    operational_root: &Path,
    now_unix_ms: i64,
    host_reclaim_ceiling: std::time::Duration,
) -> Result<CompanionSwitchOutcome, ReconcileError> {
    reconcile_startup(data_root)?;
    let request = match read_switch_request(data_root) {
        Ok(Some(request)) => request,
        Ok(None) => {
            return Ok(CompanionSwitchOutcome {
                status: CompanionSwitchStatus::None,
                code: None,
                active_companion_id: None,
                target_companion_id: None,
                lifetime: None,
                parked_root: None,
            });
        }
        Err(_) => {
            return Ok(refuse_request(
                data_root,
                None,
                None,
                RefusalReason::RecordUnreadable,
                None,
            ));
        }
    };
    let active = read_active_identity(data_root)?;
    if active.companion_id == request.target_companion_id {
        remove_request(data_root);
        return Ok(CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Switched,
            code: None,
            active_companion_id: Some(active.companion_id.clone()),
            target_companion_id: Some(active.companion_id),
            lifetime: None,
            parked_root: None,
        });
    }
    if active.companion_id != request.expected_active_companion_id {
        return Ok(refuse_request(
            data_root,
            Some(&active.companion_id),
            Some(&request),
            RefusalReason::RequestStale,
            None,
        ));
    }
    let parked = read_parked_index(data_root)?;
    let target = parked
        .iter()
        .find(|entry| entry.companion_id == request.target_companion_id);
    let active_root = production_authority_directory(data_root);
    let active_root_exists = active_root.is_dir();
    if let Some(target) = target {
        let target_root = parked_root_path(data_root, &target.directory_name);
        if !target_root.is_dir() {
            return Ok(refuse_request(
                data_root,
                Some(&active.companion_id),
                Some(&request),
                RefusalReason::TargetRootMissing,
                None,
            ));
        }
        if !is_production_authority_complete_in(&target_root) {
            let parked_root = CompanionSwitchParkedRoot {
                directory: target_root.to_string_lossy().into_owned(),
                contents: parked_root_contents(&target_root),
            };
            return Ok(refuse_request(
                data_root,
                Some(&active.companion_id),
                Some(&request),
                RefusalReason::TargetAuthorityIncomplete,
                Some(parked_root),
            ));
        }
    }
    let parked_name = parked_directory_name(now_unix_ms, &active.companion_id);
    if parked_root_path(data_root, &parked_name).exists() {
        return Ok(refuse_request(
            data_root,
            Some(&active.companion_id),
            Some(&request),
            RefusalReason::ParkedDirectoryCollision,
            None,
        ));
    }
    if active_root_exists && !authority_is_released(&active_root, host_reclaim_ceiling) {
        return Ok(refuse_request(
            data_root,
            Some(&active.companion_id),
            Some(&request),
            RefusalReason::HostStillRunning,
            None,
        ));
    }
    apply_switch(
        data_root,
        operational_root,
        &active,
        &request,
        &parked,
        target,
        now_unix_ms,
    )
}

pub(crate) fn format_utc_stamp_ms(unix_ms: i64) -> String {
    let days = unix_ms.div_euclid(86_400_000);
    let millis_of_day = unix_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let total_seconds = millis_of_day / 1_000;
    let milliseconds = millis_of_day % 1_000;
    let hour = total_seconds / 3_600;
    let minute = (total_seconds % 3_600) / 60;
    let second = total_seconds % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}-{minute:02}-{second:02}-{milliseconds:03}Z")
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = shifted - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = u32::try_from(day_of_year - (153 * month_prime + 2) / 5 + 1).unwrap_or(0);
    let month = u32::try_from(if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    })
    .unwrap_or(0);
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeploymentIdentityError {
    Unavailable,
    MintUnavailable,
    EstablishUnavailable,
    Conflict,
}

impl DeploymentIdentityError {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "deployment_identity_unavailable",
            Self::MintUnavailable => "deployment_identity_mint_unavailable",
            Self::EstablishUnavailable => "deployment_identity_establish_unavailable",
            Self::Conflict => "deployment_identity_conflict",
        }
    }

    pub(crate) fn detail(self) -> &'static str {
        match self {
            Self::Unavailable => "deployment manifest is unreadable or invalid",
            Self::MintUnavailable => "failed to mint initial deployment identity",
            Self::EstablishUnavailable => {
                "durable deployment identity record is unreadable or projection write failed"
            }
            Self::Conflict => {
                "operational deployment manifest disagrees with durable deployment identity"
            }
        }
    }
}

fn read_operational_manifest(
    manifest_path: &Path,
) -> Result<DeploymentIdentityValues, DeploymentIdentityError> {
    let metadata =
        fs::symlink_metadata(manifest_path).map_err(|_| DeploymentIdentityError::Unavailable)?;
    if is_reparse(&metadata) || metadata.is_dir() {
        return Err(DeploymentIdentityError::Unavailable);
    }
    let bytes = fs::read(manifest_path).map_err(|_| DeploymentIdentityError::Unavailable)?;
    let entries = top_level_entries(&bytes).map_err(|_| DeploymentIdentityError::Unavailable)?;
    if !exact_key_set(&entries, &MANIFEST_TOP_LEVEL_KEYS)
        || entry_field(&entries, "schemaVersion").as_i64() != Some(MANIFEST_SCHEMA_VERSION)
        || entry_field(&entries, "topology").as_str() != Some(MANIFEST_TOPOLOGY)
    {
        return Err(DeploymentIdentityError::Unavailable);
    }
    let runtime_root = entry_field(&entries, "runtimeRoot")
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or(DeploymentIdentityError::Unavailable)?;
    let runtime_metadata = fs::symlink_metadata(Path::new(runtime_root))
        .map_err(|_| DeploymentIdentityError::Unavailable)?;
    if !runtime_metadata.is_dir() || is_reparse(&runtime_metadata) {
        return Err(DeploymentIdentityError::Unavailable);
    }
    let principal_object = entry_field(&entries, "principal")
        .as_object()
        .ok_or(DeploymentIdentityError::Unavailable)?;
    let principal_entries: Vec<(String, Value)> = principal_object
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    if !exact_key_set(&principal_entries, &MANIFEST_PRINCIPAL_KEYS) {
        return Err(DeploymentIdentityError::Unavailable);
    }
    let principal_id = |key: &str| -> Result<String, DeploymentIdentityError> {
        entry_field(&principal_entries, key)
            .as_str()
            .filter(|value| is_identifier(value))
            .map(str::to_owned)
            .ok_or(DeploymentIdentityError::Unavailable)
    };
    let bootstrap_operation_id = entry_field(&entries, "bootstrapOperationId")
        .as_str()
        .filter(|value| is_identifier(value))
        .map(str::to_owned)
        .ok_or(DeploymentIdentityError::Unavailable)?;
    let authority_generation = entry_field(&entries, "authorityGeneration")
        .as_i64()
        .filter(|value| (1..=i64::from(i32::MAX)).contains(value))
        .and_then(|value| i32::try_from(value).ok())
        .ok_or(DeploymentIdentityError::Unavailable)?;
    Ok(DeploymentIdentityValues {
        continuity_id: principal_id("continuityId")?,
        companion_id: principal_id("companionId")?,
        player_id: principal_id("playerId")?,
        bootstrap_operation_id,
        authority_generation,
    })
}

fn write_create_new_json_line(path: &Path, json: &str) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(json.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    Ok(())
}

fn mark_first_run_staging_incomplete(data_root: &Path) -> Result<(), DeploymentIdentityError> {
    fs::create_dir_all(data_root).map_err(|_| DeploymentIdentityError::MintUnavailable)?;
    let marker_path = data_root.join(FIRST_RUN_STAGING_MARKER_FILE_NAME);
    let body = json!({ "schemaVersion": FIRST_RUN_STAGING_MARKER_SCHEMA }).to_string();
    match write_create_new_json_line(&marker_path, &body) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(&marker_path)
                .map_err(|_| DeploymentIdentityError::MintUnavailable)?;
            if !metadata.is_dir() && !is_reparse(&metadata) {
                Ok(())
            } else {
                Err(DeploymentIdentityError::MintUnavailable)
            }
        }
        Err(_) => Err(DeploymentIdentityError::MintUnavailable),
    }
}

pub(crate) fn clear_first_run_staging(data_root: &Path) {
    let _ = fs::remove_file(data_root.join(FIRST_RUN_STAGING_MARKER_FILE_NAME));
}

fn mint_deployment_identity() -> DeploymentIdentityValues {
    DeploymentIdentityValues {
        continuity_id: format!("continuity-{}", crate::update::unique_token_hex()),
        companion_id: format!("companion-{}", crate::update::unique_token_hex()),
        player_id: format!("player-{}", crate::update::unique_token_hex()),
        bootstrap_operation_id: format!("bootstrap-{}", crate::update::unique_token_hex()),
        authority_generation: 1,
    }
}

pub(crate) fn establish_deployment_identity(
    data_root: &Path,
    operational_root: &Path,
) -> Result<bool, DeploymentIdentityError> {
    let manifest_path = operational_root.join(crate::sidecar_launch::DEPLOYMENT_MANIFEST_FILE_NAME);
    let record_path = data_root.join(IDENTITY_FILE_NAME);

    match fs::symlink_metadata(&manifest_path) {
        Ok(_) => {
            let existing = read_operational_manifest(&manifest_path)?;
            match fs::symlink_metadata(&record_path) {
                Ok(_) => {
                    let durable = read_active_identity(data_root)
                        .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
                    if existing != durable {
                        return Err(DeploymentIdentityError::Conflict);
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(_) => return Err(DeploymentIdentityError::EstablishUnavailable),
            }
            return Ok(false);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(DeploymentIdentityError::Unavailable),
    }

    match fs::symlink_metadata(&record_path) {
        Ok(_) => {
            let durable = read_active_identity(data_root)
                .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
            fs::create_dir_all(operational_root)
                .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
            write_create_new_json_line(&manifest_path, &projection_json(data_root, &durable))
                .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
            return Ok(false);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(DeploymentIdentityError::EstablishUnavailable),
    }

    mark_first_run_staging_incomplete(data_root)?;
    let minted = mint_deployment_identity();
    write_create_new_json_line(&record_path, &identity_json(&minted))
        .map_err(|_| DeploymentIdentityError::MintUnavailable)?;
    fs::create_dir_all(operational_root)
        .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
    write_create_new_json_line(&manifest_path, &projection_json(data_root, &minted))
        .map_err(|_| DeploymentIdentityError::EstablishUnavailable)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Scratch {
        path: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-companion-switch-test-{name}-{}-{stamp}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }

        fn data(&self) -> PathBuf {
            self.path.join("data")
        }

        fn operational(&self) -> PathBuf {
            self.path.join("operational")
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn valid_request_json() -> Value {
        json!({
            "schemaVersion": REQUEST_SCHEMA,
            "requestId": "request-001",
            "status": "requested",
            "expectedActiveCompanionId": "companion-active",
            "targetCompanionId": "companion-target",
            "targetContinuityId": "continuity-target",
        })
    }

    fn valid_identity_json(companion_id: &str) -> Value {
        json!({
            "schemaVersion": IDENTITY_SCHEMA,
            "continuityId": "continuity-001",
            "companionId": companion_id,
            "playerId": "player-001",
            "bootstrapOperationId": "bootstrap-001",
            "authorityGeneration": 1,
        })
    }

    fn write_identity(data_root: &Path, companion_id: &str) {
        fs::create_dir_all(data_root).unwrap();
        fs::write(
            data_root.join(IDENTITY_FILE_NAME),
            serde_json::to_vec(&valid_identity_json(companion_id)).unwrap(),
        )
        .unwrap();
    }

    fn parked_entry(companion_id: &str, directory_name: &str) -> ParkedCompanion {
        ParkedCompanion {
            companion_id: companion_id.to_owned(),
            continuity_id: format!("continuity-{companion_id}"),
            player_id: "player-001".to_owned(),
            bootstrap_operation_id: format!("bootstrap-{companion_id}"),
            authority_generation: 1,
            directory_name: directory_name.to_owned(),
        }
    }

    fn value_text(value: Value) -> Vec<u8> {
        serde_json::to_vec(&value).unwrap()
    }

    #[test]
    fn switch_request_validator_accepts_exact_six_keys_and_rejects_other_shapes() {
        let request = validate_switch_request(&value_text(valid_request_json())).unwrap();
        assert_eq!(request.request_id, "request-001");
        assert_eq!(request.expected_active_companion_id, "companion-active");
        assert_eq!(request.target_companion_id, "companion-target");
        assert_eq!(request.target_continuity_id, "continuity-target");

        let mut missing = valid_request_json();
        missing
            .as_object_mut()
            .unwrap()
            .remove("targetContinuityId");
        assert_eq!(
            validate_switch_request(&value_text(missing)),
            Err(RequestRejection::WrongKeys)
        );
        let mut extra = valid_request_json();
        extra["extra"] = json!("no");
        assert_eq!(
            validate_switch_request(&value_text(extra)),
            Err(RequestRejection::WrongKeys)
        );
        let mut wrong_schema = valid_request_json();
        wrong_schema["schemaVersion"] = json!("gamebuddy-companion-switch-request/v2");
        assert_eq!(
            validate_switch_request(&value_text(wrong_schema)),
            Err(RequestRejection::UnsupportedSchema)
        );
        let mut wrong_status = valid_request_json();
        wrong_status["status"] = json!("applied");
        assert_eq!(
            validate_switch_request(&value_text(wrong_status)),
            Err(RequestRejection::UnsupportedStatus)
        );
        for key in [
            "requestId",
            "expectedActiveCompanionId",
            "targetCompanionId",
            "targetContinuityId",
        ] {
            for invalid in [
                json!(""),
                json!("has space"),
                json!("bad/slash"),
                json!("x".repeat(129)),
                json!(1),
            ] {
                let mut value = valid_request_json();
                value[key] = invalid;
                match validate_switch_request(&value_text(value)) {
                    Err(RequestRejection::InvalidIdentifier(name)) => assert_eq!(name, key),
                    other => panic!("unexpected {other:?}"),
                }
            }
        }
        assert_eq!(
            validate_switch_request(b"not json"),
            Err(RequestRejection::InvalidJson)
        );
        assert_eq!(
            validate_switch_request(b"[]"),
            Err(RequestRejection::NotAnObject)
        );
        assert!(is_identifier("A_b-9"));
        assert!(!is_identifier(""));
        assert!(!is_identifier("bad.id"));

        let scratch = Scratch::new("read-request");
        let data_root = scratch.data();
        fs::create_dir_all(&data_root).unwrap();
        assert_eq!(read_switch_request(&data_root), Ok(None));
        fs::write(
            switch_request_path(&data_root),
            value_text(valid_request_json()),
        )
        .unwrap();
        assert_eq!(
            read_switch_request(&data_root)
                .unwrap()
                .unwrap()
                .target_companion_id,
            "companion-target"
        );
        fs::write(switch_request_path(&data_root), b"not json").unwrap();
        assert_eq!(
            read_switch_request(&data_root),
            Err(RequestRejection::InvalidJson)
        );
    }

    #[test]
    fn refusal_classification_matches_permanent_and_transient_matrix() {
        let matrix = [
            (
                RefusalReason::RecordUnreadable,
                RefusalLifetime::Permanent,
                "companion_switch_record_unreadable",
            ),
            (
                RefusalReason::RequestStale,
                RefusalLifetime::Permanent,
                "companion_switch_request_stale",
            ),
            (
                RefusalReason::TargetRootMissing,
                RefusalLifetime::Permanent,
                "companion_switch_unavailable",
            ),
            (
                RefusalReason::TargetAuthorityIncomplete,
                RefusalLifetime::Permanent,
                "companion_switch_target_authority_incomplete",
            ),
            (
                RefusalReason::HostStillRunning,
                RefusalLifetime::Transient,
                "companion_switch_host_still_running",
            ),
            (
                RefusalReason::ParkedDirectoryCollision,
                RefusalLifetime::Transient,
                "companion_switch_unavailable",
            ),
        ];
        for (reason, lifetime, code) in matrix {
            assert_eq!(reason.lifetime(), lifetime);
            assert_eq!(reason.code(), code);
            assert_eq!(
                lifetime.consumes_request(),
                lifetime == RefusalLifetime::Permanent
            );
            assert_eq!(
                lifetime.keeps_request(),
                lifetime == RefusalLifetime::Transient
            );
        }
    }

    #[test]
    fn permanent_refusal_deletes_request_and_transient_refusal_keeps_it() {
        let request = SwitchRequest {
            request_id: "request-001".to_owned(),
            expected_active_companion_id: "companion-active".to_owned(),
            target_companion_id: "companion-target".to_owned(),
            target_continuity_id: "continuity-target".to_owned(),
        };
        for reason in [
            RefusalReason::RecordUnreadable,
            RefusalReason::RequestStale,
            RefusalReason::TargetRootMissing,
            RefusalReason::TargetAuthorityIncomplete,
        ] {
            let scratch = Scratch::new("permanent");
            fs::create_dir_all(scratch.data()).unwrap();
            let request_path = switch_request_path(&scratch.data());
            fs::write(&request_path, value_text(valid_request_json())).unwrap();
            let outcome = refuse_request(
                &scratch.data(),
                Some("companion-active"),
                Some(&request),
                reason,
                None,
            );
            assert_eq!(outcome.status, CompanionSwitchStatus::Refused);
            assert_eq!(outcome.code, Some(reason.code()));
            assert_eq!(outcome.lifetime, Some(RefusalLifetime::Permanent));
            assert_eq!(
                outcome.active_companion_id.as_deref(),
                Some("companion-active")
            );
            assert_eq!(
                outcome.target_companion_id.as_deref(),
                Some("companion-target")
            );
            assert!(!request_path.exists());
        }
        for reason in [
            RefusalReason::HostStillRunning,
            RefusalReason::ParkedDirectoryCollision,
        ] {
            let scratch = Scratch::new("transient");
            fs::create_dir_all(scratch.data()).unwrap();
            let request_path = switch_request_path(&scratch.data());
            let original = value_text(valid_request_json());
            fs::write(&request_path, &original).unwrap();
            let outcome = refuse_request(
                &scratch.data(),
                Some("companion-active"),
                Some(&request),
                reason,
                None,
            );
            assert_eq!(outcome.lifetime, Some(RefusalLifetime::Transient));
            assert!(request_path.exists());
            assert_eq!(fs::read(&request_path).unwrap(), original);
        }
    }

    #[test]
    fn reconcile_restores_complete_parked_root_when_identity_matches_and_active_slot_is_empty() {
        let scratch = Scratch::new("restore");
        let data = scratch.data();
        write_identity(&data, "companion-target");
        write_parked_index(
            &data,
            &[
                parked_entry("companion-target", "20260101T000000Z-companion-target"),
                parked_entry("companion-other", "20260101T000000Z-companion-other"),
            ],
        )
        .unwrap();
        let target_root = parked_root_path(&data, "20260101T000000Z-companion-target");
        fs::create_dir_all(&target_root).unwrap();
        fs::write(
            target_root.join(PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME),
            b"{}",
        )
        .unwrap();
        let other_root = parked_root_path(&data, "20260101T000000Z-companion-other");
        fs::create_dir_all(&other_root).unwrap();

        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::Restored {
                companion_id: "companion-target".to_owned(),
            })
        );
        let active = production_authority_directory(&data);
        assert!(active.is_dir());
        assert!(
            active
                .join(PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME)
                .exists()
        );
        assert!(!target_root.exists());
        assert!(other_root.is_dir());
        let remaining = read_parked_index(&data).unwrap();
        assert_eq!(
            remaining,
            vec![parked_entry(
                "companion-other",
                "20260101T000000Z-companion-other"
            )]
        );
    }

    #[test]
    fn reconcile_never_restores_incomplete_or_missing_or_non_active_parked_roots() {
        let scratch = Scratch::new("incomplete");
        let data = scratch.data();
        write_identity(&data, "companion-target");
        write_parked_index(
            &data,
            &[parked_entry(
                "companion-target",
                "20260101T000000Z-companion-target",
            )],
        )
        .unwrap();
        let target_root = parked_root_path(&data, "20260101T000000Z-companion-target");
        fs::create_dir_all(&target_root).unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::ParkedRootIncomplete)
        );
        assert!(target_root.is_dir());
        assert!(!production_authority_directory(&data).exists());
        assert_eq!(read_parked_index(&data).unwrap().len(), 1);

        let scratch = Scratch::new("missing-target");
        let data = scratch.data();
        write_identity(&data, "companion-target");
        write_parked_index(
            &data,
            &[parked_entry(
                "companion-target",
                "20260101T000000Z-companion-target",
            )],
        )
        .unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::ParkedRootMissing)
        );
        assert_eq!(read_parked_index(&data).unwrap().len(), 1);

        let scratch = Scratch::new("other-only");
        let data = scratch.data();
        write_identity(&data, "companion-active");
        write_parked_index(
            &data,
            &[parked_entry(
                "companion-other",
                "20260101T000000Z-companion-other",
            )],
        )
        .unwrap();
        let other_root = parked_root_path(&data, "20260101T000000Z-companion-other");
        fs::create_dir_all(&other_root).unwrap();
        fs::write(
            other_root.join(PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME),
            b"{}",
        )
        .unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::NoMatchingParkedEntry)
        );
        assert!(other_root.is_dir());
        assert_eq!(read_parked_index(&data).unwrap().len(), 1);
        assert!(!production_authority_directory(&data).exists());
    }

    #[test]
    fn reconcile_leaves_parked_root_alone_when_active_slot_is_occupied() {
        let scratch = Scratch::new("active-present");
        let data = scratch.data();
        write_identity(&data, "companion-target");
        write_parked_index(
            &data,
            &[parked_entry(
                "companion-target",
                "20260101T000000Z-companion-target",
            )],
        )
        .unwrap();
        let parked_root = parked_root_path(&data, "20260101T000000Z-companion-target");
        fs::create_dir_all(&parked_root).unwrap();
        fs::write(
            parked_root.join(PRODUCTION_AUTHORITY_COMPLETION_MARKER_FILE_NAME),
            b"{}",
        )
        .unwrap();
        let active = production_authority_directory(&data);
        fs::create_dir_all(&active).unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::ActiveRootPresent)
        );
        assert!(parked_root.is_dir());
        assert_eq!(read_parked_index(&data).unwrap().len(), 1);
    }

    #[test]
    fn reconcile_never_deletes_non_active_missing_entries_and_repairs_only_the_active_one() {
        let scratch = Scratch::new("repair");
        let data = scratch.data();
        write_identity(&data, "companion-active");
        write_parked_index(
            &data,
            &[
                parked_entry("companion-active", "20260101T000000Z-companion-active"),
                parked_entry("companion-other", "20260101T000000Z-companion-other"),
            ],
        )
        .unwrap();
        fs::create_dir_all(production_authority_directory(&data)).unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::ActiveRootCleanedNeverParked { removed: 1 })
        );
        let remaining = read_parked_index(&data).unwrap();
        assert_eq!(
            remaining,
            vec![parked_entry(
                "companion-other",
                "20260101T000000Z-companion-other"
            )]
        );

        let scratch = Scratch::new("no-identity");
        let data = scratch.data();
        fs::create_dir_all(&data).unwrap();
        write_parked_index(
            &data,
            &[parked_entry(
                "companion-other",
                "20260101T000000Z-companion-other",
            )],
        )
        .unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Ok(ReconcileOutcome::IdentityMissing)
        );
        assert_eq!(read_parked_index(&data).unwrap().len(), 1);
    }

    #[test]
    fn reconcile_rejects_unreadable_identity_and_malformed_index_without_moving() {
        let scratch = Scratch::new("unreadable-identity");
        let data = scratch.data();
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join(IDENTITY_FILE_NAME), b"{bad").unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Err(ReconcileError::IdentityUnreadable)
        );
        assert!(!production_authority_directory(&data).exists());

        let scratch = Scratch::new("bad-index");
        let data = scratch.data();
        write_identity(&data, "companion-target");
        fs::create_dir_all(parked_directory_path(&data)).unwrap();
        fs::write(
            parked_index_path(&data),
            value_text(json!({"schemaVersion": "wrong", "entries": []})),
        )
        .unwrap();
        assert_eq!(
            reconcile_startup(&data),
            Err(ReconcileError::ParkedIndexUnavailable)
        );
        assert!(!production_authority_directory(&data).exists());
    }

    #[test]
    fn verdict_json_builder_only_writes_refusals_and_maps_request_kept_from_lifetime() {
        let outcome = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Switched,
            code: None,
            active_companion_id: Some("companion-target".to_owned()),
            target_companion_id: Some("companion-target".to_owned()),
            lifetime: None,
            parked_root: None,
        };
        assert!(build_companion_switch_verdict_json(&outcome, 1_700_000_000_123).is_none());
        let none = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::None,
            code: None,
            active_companion_id: None,
            target_companion_id: None,
            lifetime: None,
            parked_root: None,
        };
        assert!(build_companion_switch_verdict_json(&none, 1_700_000_000_123).is_none());

        let permanent = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Refused,
            code: Some("companion_switch_request_stale"),
            active_companion_id: Some("companion-active".to_owned()),
            target_companion_id: Some("companion-target".to_owned()),
            lifetime: Some(RefusalLifetime::Permanent),
            parked_root: None,
        };
        let permanent_json =
            build_companion_switch_verdict_json(&permanent, 1_700_000_000_123).unwrap();
        let permanent_value: Value = serde_json::from_str(&permanent_json).unwrap();
        assert_eq!(permanent_value["schema"], json!(VERDICT_SCHEMA));
        assert_eq!(permanent_value["version"], json!(1));
        assert_eq!(permanent_value["outcome"], json!(VERDICT_REFUSED_OUTCOME));
        assert_eq!(
            permanent_value["code"],
            json!("companion_switch_request_stale")
        );
        assert_eq!(
            permanent_value["targetCompanionId"],
            json!("companion-target")
        );
        assert_eq!(
            permanent_value["activeCompanionId"],
            json!("companion-active")
        );
        assert_eq!(permanent_value["requestKept"], json!(false));
        assert_eq!(permanent_value["remedy"], Value::Null);
        assert_eq!(
            permanent_value["recordedAtUnixMs"],
            json!(1_700_000_000_123_i64)
        );

        let transient = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Refused,
            code: Some("companion_switch_unavailable"),
            active_companion_id: Some("companion-active".to_owned()),
            target_companion_id: Some("companion-target".to_owned()),
            lifetime: Some(RefusalLifetime::Transient),
            parked_root: Some(CompanionSwitchParkedRoot {
                directory: r"C:\Users\player\AppData\Local\GameBuddy\data\parked-companions\20260101T000000Z-companion-target".to_owned(),
                contents: vec!["production-authority-marker.json".to_owned()],
            }),
        };
        let transient_value: Value =
            serde_json::from_str(&build_companion_switch_verdict_json(&transient, 7).unwrap())
                .unwrap();
        assert_eq!(transient_value["requestKept"], json!(true));
        assert_eq!(
            transient_value["remedy"]["directory"],
            json!(
                r"C:\Users\player\AppData\Local\GameBuddy\data\parked-companions\20260101T000000Z-companion-target"
            )
        );
        assert_eq!(
            transient_value["remedy"]["contents"],
            json!(["production-authority-marker.json"])
        );
        assert_eq!(
            transient_value["remedy"]["action"],
            json!(PARKED_ROOT_REMEDY_ACTION)
        );
    }

    #[test]
    fn verdict_write_never_throws_and_prunes_to_latest_twenty() {
        let scratch = Scratch::new("verdicts");
        let operational = scratch.operational();
        fs::create_dir_all(&operational).unwrap();
        let outcome = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Refused,
            code: Some("companion_switch_request_stale"),
            active_companion_id: Some("companion-active".to_owned()),
            target_companion_id: Some("companion-target".to_owned()),
            lifetime: Some(RefusalLifetime::Permanent),
            parked_root: None,
        };
        let base = 1_700_000_000_000_i64;
        for index in 0..23 {
            let recorded = base + index * 1_001;
            assert!(write_companion_switch_verdict(
                &operational,
                &outcome,
                recorded
            ));
        }
        let mut names: Vec<String> = fs::read_dir(&operational)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names.len(), RETAINED_VERDICTS);
        assert!(names[0].starts_with("companion-switch-"));
        assert!(names[0] < names[names.len() - 1]);
        let newest_stamp = format_utc_stamp_ms(base + 22 * 1_001);
        assert_eq!(
            names[names.len() - 1],
            format!("companion-switch-{newest_stamp}.json")
        );
        let newest_bytes = fs::read(operational.join(&names[names.len() - 1])).unwrap();
        let newest_text = String::from_utf8(newest_bytes).unwrap();
        let written: Value = serde_json::from_str(newest_text.trim_end()).unwrap();
        assert_eq!(written["schema"], json!(VERDICT_SCHEMA));

        let missing = scratch.path.join("missing-operational");
        assert!(!write_companion_switch_verdict(&missing, &outcome, base));
        let switched = CompanionSwitchOutcome {
            status: CompanionSwitchStatus::Switched,
            code: None,
            active_companion_id: Some("companion-target".to_owned()),
            target_companion_id: Some("companion-target".to_owned()),
            lifetime: None,
            parked_root: None,
        };
        assert!(!write_companion_switch_verdict(
            &operational,
            &switched,
            base + 99_999
        ));
    }

    #[test]
    fn utc_stamp_format_matches_fixed_width_reference() {
        assert_eq!(format_utc_stamp_ms(0), "1970-01-01T00-00-00-000Z");
        assert_eq!(
            format_utc_stamp_ms(1_700_000_000_123),
            "2023-11-14T22-13-20-123Z"
        );
        assert_eq!(format_utc_stamp_ms(-1), "1969-12-31T23-59-59-999Z");
        assert_eq!(
            format_utc_stamp_ms(1_700_000_000_000),
            "2023-11-14T22-13-20-000Z"
        );
    }

    #[test]
    fn parked_root_remedy_is_game_neutral_chinese_and_preserves_player_data() {
        assert!(!PARKED_ROOT_REMEDY_ACTION.contains("cabin"));
        assert!(!PARKED_ROOT_REMEDY_ACTION.contains("Manual"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("对话"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("记忆"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("游戏绑定"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("安全地保存"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("索引项"));
        assert!(PARKED_ROOT_REMEDY_ACTION.contains("不会被删除"));
    }

    #[test]
    fn establish_deployment_identity_mints_projects_validates_and_rejects_conflicts() {
        let scratch = Scratch::new("establish-identity");
        let data = scratch.path.join("data");
        let operational = scratch.path.join("operational");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&operational).unwrap();

        let minted = establish_deployment_identity(&data, &operational).expect("initial mint");
        assert!(minted);
        assert!(data.join(FIRST_RUN_STAGING_MARKER_FILE_NAME).is_file());
        let record = read_active_identity(&data).expect("durable record readable");
        let manifest_path = operational.join(crate::sidecar_launch::DEPLOYMENT_MANIFEST_FILE_NAME);
        let manifest = read_operational_manifest(&manifest_path).expect("manifest readable");
        assert_eq!(record, manifest);

        clear_first_run_staging(&data);
        assert!(!data.join(FIRST_RUN_STAGING_MARKER_FILE_NAME).exists());

        // Removing the disposable manifest re-projects from durable record without minting.
        let original_bytes = fs::read(&manifest_path).unwrap();
        fs::remove_file(&manifest_path).unwrap();
        let projected = establish_deployment_identity(&data, &operational).expect("re-project");
        assert!(!projected);
        assert!(!data.join(FIRST_RUN_STAGING_MARKER_FILE_NAME).exists());
        assert_eq!(read_operational_manifest(&manifest_path).unwrap(), record);

        // Existing valid manifest stays untouched byte-for-byte.
        fs::write(&manifest_path, &original_bytes).unwrap();
        let preserved =
            establish_deployment_identity(&data, &operational).expect("existing preserved");
        assert!(!preserved);
        assert_eq!(fs::read(&manifest_path).unwrap(), original_bytes);

        // Conflict between manifest and durable record is refused without overwriting either.
        let other = DeploymentIdentityValues {
            continuity_id: "continuity-other".to_owned(),
            ..record.clone()
        };
        super::write_identity(&data, &other).unwrap();
        assert_eq!(
            establish_deployment_identity(&data, &operational).unwrap_err(),
            DeploymentIdentityError::Conflict
        );
        assert_eq!(read_operational_manifest(&manifest_path).unwrap(), record);
        assert_eq!(read_active_identity(&data).unwrap(), other);

        // Corrupt durable record with missing manifest refuses closed instead of minting over it.
        fs::remove_file(&manifest_path).unwrap();
        fs::write(data.join(IDENTITY_FILE_NAME), b"{corrupt").unwrap();
        assert_eq!(
            establish_deployment_identity(&data, &operational).unwrap_err(),
            DeploymentIdentityError::EstablishUnavailable
        );
        assert!(!manifest_path.exists());
    }
}
