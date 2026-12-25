#![cfg_attr(not(test), allow(dead_code))]

use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::layout::{
    canonicalize_absolute_path, canonicalize_path, path_is_within, same_windows_path,
};
use crate::update::top_level_entries;

pub const PRIMARY_INTENT_FRAME_SCHEMA: &str = "gamebuddy-desktop-primary-intent/v1";
pub const PRIMARY_INTENT_MAX_FRAME_BYTES: usize = 512;
pub const PRIMARY_INSTANCE_LEASE_PREFIX: &str = r"Local\GameBuddy.Desktop.PrimaryAppInstance.v1.";
pub const PRIMARY_INSTANCE_RECOVERED_CATEGORY: &str = "primary_instance_recovered";
pub const PRIMARY_INTENT_PIPE_PREFIX: &str = "GameBuddy.Desktop.PrimaryIntent.v1.";
pub const INSTALLED_PARTITION: &str = "installed";

pub const DISCOVERY_SCHEMA: &str = "gamebuddy-desktop-host-discovery/v1";
pub const DISCOVERY_PROTOCOL_VERSION: u32 = 1;
pub const DISCOVERY_TTL_MS: u64 = 30_000;
pub const CONTROL_PIPE_PREFIX: &str = r"\\.\pipe\";
const DISCOVERY_KEYS: [&str; 11] = [
    "schema",
    "owner",
    "root",
    "pid",
    "creationTime",
    "executablePath",
    "port",
    "launchGeneration",
    "protocolVersion",
    "handoffControlPipe",
    "recordedAtUnixMs",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimaryIntent {
    Open,
    Focus,
}

impl PrimaryIntent {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Focus => "focus",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "open" => Some(Self::Open),
            "focus" => Some(Self::Focus),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimaryIntentRejection {
    FrameTooLarge,
    MissingTerminator,
    EmbeddedLf,
    ControlCharacter,
    Bom,
    InvalidUtf8,
    InvalidJson,
    WrongShape,
    SchemaMismatch,
    ProtocolVersionUnsupported,
    IntentUnsupported,
}

impl fmt::Display for PrimaryIntentRejection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::FrameTooLarge => "primary intent frame exceeds 512 bytes",
            Self::MissingTerminator => "primary intent frame is not LF-terminated",
            Self::EmbeddedLf => "primary intent frame contains an embedded LF",
            Self::ControlCharacter => "primary intent frame contains CR or NUL",
            Self::Bom => "primary intent frame contains a UTF-8 BOM",
            Self::InvalidUtf8 => "primary intent frame is not valid UTF-8",
            Self::InvalidJson => "primary intent frame is not valid JSON",
            Self::WrongShape => "primary intent frame has the wrong shape",
            Self::SchemaMismatch => "primary intent frame schema is unsupported",
            Self::ProtocolVersionUnsupported => {
                "primary intent frame protocolVersion is unsupported"
            }
            Self::IntentUnsupported => "primary intent frame intent is unsupported",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for PrimaryIntentRejection {}

pub fn compose_primary_intent_frame(intent: PrimaryIntent) -> Vec<u8> {
    format!(
        "{{\"schema\":\"{PRIMARY_INTENT_FRAME_SCHEMA}\",\"protocolVersion\":1,\"intent\":\"{}\"}}\n",
        intent.as_str()
    )
    .into_bytes()
}

pub fn validate_primary_intent_frame(
    frame: &[u8],
) -> Result<PrimaryIntent, PrimaryIntentRejection> {
    if frame.len() > PRIMARY_INTENT_MAX_FRAME_BYTES {
        return Err(PrimaryIntentRejection::FrameTooLarge);
    }
    if frame.len() < 3 {
        return Err(PrimaryIntentRejection::MissingTerminator);
    }
    if frame.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(PrimaryIntentRejection::Bom);
    }
    if frame[frame.len() - 1] != b'\n' {
        return Err(PrimaryIntentRejection::MissingTerminator);
    }
    if frame[..frame.len() - 1].contains(&b'\n') {
        return Err(PrimaryIntentRejection::EmbeddedLf);
    }
    if frame[..frame.len() - 1]
        .iter()
        .any(|byte| *byte == b'\r' || *byte == 0)
    {
        return Err(PrimaryIntentRejection::ControlCharacter);
    }
    let text = std::str::from_utf8(&frame[..frame.len() - 1])
        .map_err(|_| PrimaryIntentRejection::InvalidUtf8)?;
    let entries = top_level_entries(text.as_bytes()).map_err(|error| match error {
        crate::update::JsonRootError::NotJson => PrimaryIntentRejection::InvalidJson,
        crate::update::JsonRootError::NotObject => PrimaryIntentRejection::WrongShape,
    })?;
    if entries.len() != 3
        || entries[0].0 != "schema"
        || entries[1].0 != "protocolVersion"
        || entries[2].0 != "intent"
    {
        return Err(PrimaryIntentRejection::WrongShape);
    }
    if entries[0].1.as_str() != Some(PRIMARY_INTENT_FRAME_SCHEMA) {
        return Err(PrimaryIntentRejection::SchemaMismatch);
    }
    if entries[1].1.as_i64() != Some(1) {
        return Err(PrimaryIntentRejection::ProtocolVersionUnsupported);
    }
    let intent = entries[2]
        .1
        .as_str()
        .and_then(PrimaryIntent::parse)
        .ok_or(PrimaryIntentRejection::IntentUnsupported)?;
    Ok(intent)
}

pub fn is_partition_token(partition: &str) -> bool {
    if partition.is_empty() || partition.len() > 32 {
        return false;
    }
    let bytes = partition.as_bytes();
    if !bytes[0].is_ascii_lowercase() {
        return false;
    }
    bytes
        .iter()
        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

pub fn primary_instance_lease_name(partition: &str) -> Result<String, InstanceError> {
    if !is_partition_token(partition) {
        return Err(InstanceError::InvalidPartition);
    }
    Ok(format!("{PRIMARY_INSTANCE_LEASE_PREFIX}{partition}"))
}

pub fn primary_intent_pipe_name(session_id: u32) -> String {
    format!("{PRIMARY_INTENT_PIPE_PREFIX}{session_id}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstanceError {
    InvalidPartition,
}

impl fmt::Display for InstanceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("A bounded lowercase partition token is required.")
    }
}

impl std::error::Error for InstanceError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoveryOwner {
    Spawned,
    Attached,
}

impl DiscoveryOwner {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Spawned => "spawned",
            Self::Attached => "attached",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "spawned" => Some(Self::Spawned),
            "attached" => Some(Self::Attached),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveryRecord {
    pub owner: DiscoveryOwner,
    pub root: PathBuf,
    pub pid: u32,
    pub creation_time: u64,
    pub executable_path: PathBuf,
    pub port: u16,
    pub launch_generation: String,
    pub protocol_version: u32,
    pub handoff_control_pipe: String,
    pub recorded_at_unix_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiscoveryContext<'a> {
    pub local_application_data: &'a Path,
    pub controlled_generation_node_path: &'a Path,
    pub allow_dev_attach: bool,
    pub now_unix_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoveryRejection {
    NotValidJson,
    NotAnObject,
    WrongKeys,
    SchemaMismatch,
    UnsupportedProtocolVersion,
    InvalidOwner,
    InvalidRoot,
    InvalidLocalApplicationData,
    RootOutsideLocalApplicationData,
    InvalidPid,
    InvalidCreationTime,
    InvalidExecutablePath,
    ExecutablePathNotControlledGeneration,
    InvalidPort,
    InvalidLaunchGeneration,
    InvalidHandoffControlPipe,
    InvalidRecordedAt,
    StaleRecord,
}

impl fmt::Display for DiscoveryRejection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::NotValidJson => "discovery record is not valid JSON",
            Self::NotAnObject => "discovery record is not an object",
            Self::WrongKeys => "discovery record does not carry the exact key set",
            Self::SchemaMismatch => "discovery record schema is unsupported",
            Self::UnsupportedProtocolVersion => "discovery record protocolVersion is unsupported",
            Self::InvalidOwner => "discovery record owner is invalid",
            Self::InvalidRoot => "discovery record root is not a fully qualified path",
            Self::InvalidLocalApplicationData => {
                "the local application data root is not a fully qualified path"
            }
            Self::RootOutsideLocalApplicationData => {
                "discovery record root is not under the current user LocalApplicationData"
            }
            Self::InvalidPid => "discovery record pid is invalid",
            Self::InvalidCreationTime => "discovery record creationTime is invalid",
            Self::InvalidExecutablePath => {
                "discovery record executablePath is not a fully qualified path"
            }
            Self::ExecutablePathNotControlledGeneration => {
                "discovery record executablePath is not the controlled generation node.exe"
            }
            Self::InvalidPort => "discovery record port is invalid",
            Self::InvalidLaunchGeneration => "discovery record launchGeneration is invalid",
            Self::InvalidHandoffControlPipe => "discovery record handoffControlPipe is invalid",
            Self::InvalidRecordedAt => "discovery record recordedAtUnixMs is invalid",
            Self::StaleRecord => "discovery record is stale",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for DiscoveryRejection {}

pub fn is_discovery_identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn is_valid_control_pipe_path(value: &str) -> bool {
    let Some(name) = value.strip_prefix(CONTROL_PIPE_PREFIX) else {
        return false;
    };
    (1..=200).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn exact_keys(entries: &[(String, Value)], expected: &[&str]) -> bool {
    if entries.len() != expected.len() {
        return false;
    }
    expected
        .iter()
        .all(|key| entries.iter().filter(|(name, _)| name == key).count() == 1)
}

fn field<'a>(entries: &'a [(String, Value)], name: &str) -> &'a Value {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
        .expect("required discovery key was checked")
}

pub fn parse_discovery_record(bytes: &[u8]) -> Result<DiscoveryRecord, DiscoveryRejection> {
    let entries = top_level_entries(bytes).map_err(|error| match error {
        crate::update::JsonRootError::NotJson => DiscoveryRejection::NotValidJson,
        crate::update::JsonRootError::NotObject => DiscoveryRejection::NotAnObject,
    })?;
    if !exact_keys(&entries, &DISCOVERY_KEYS) {
        return Err(DiscoveryRejection::WrongKeys);
    }
    if field(&entries, "schema").as_str() != Some(DISCOVERY_SCHEMA) {
        return Err(DiscoveryRejection::SchemaMismatch);
    }
    if field(&entries, "protocolVersion").as_i64() != Some(DISCOVERY_PROTOCOL_VERSION as i64) {
        return Err(DiscoveryRejection::UnsupportedProtocolVersion);
    }
    let owner = field(&entries, "owner")
        .as_str()
        .and_then(DiscoveryOwner::parse)
        .ok_or(DiscoveryRejection::InvalidOwner)?;
    let root_text = field(&entries, "root")
        .as_str()
        .ok_or(DiscoveryRejection::InvalidRoot)?;
    let root = canonicalize_absolute_path(root_text).ok_or(DiscoveryRejection::InvalidRoot)?;
    let pid = field(&entries, "pid")
        .as_u64()
        .filter(|value| *value > 0 && *value <= u64::from(u32::MAX))
        .map(|value| value as u32)
        .ok_or(DiscoveryRejection::InvalidPid)?;
    let creation_time = field(&entries, "creationTime")
        .as_u64()
        .filter(|value| *value > 0)
        .ok_or(DiscoveryRejection::InvalidCreationTime)?;
    let executable_text = field(&entries, "executablePath")
        .as_str()
        .ok_or(DiscoveryRejection::InvalidExecutablePath)?;
    let executable_path = canonicalize_absolute_path(executable_text)
        .ok_or(DiscoveryRejection::InvalidExecutablePath)?;
    let port = field(&entries, "port")
        .as_u64()
        .filter(|value| (1..=u64::from(u16::MAX)).contains(value))
        .map(|value| value as u16)
        .ok_or(DiscoveryRejection::InvalidPort)?;
    let launch_generation = field(&entries, "launchGeneration")
        .as_str()
        .filter(|value| is_discovery_identifier(value))
        .ok_or(DiscoveryRejection::InvalidLaunchGeneration)?
        .to_owned();
    let handoff_control_pipe = field(&entries, "handoffControlPipe")
        .as_str()
        .filter(|value| is_valid_control_pipe_path(value))
        .ok_or(DiscoveryRejection::InvalidHandoffControlPipe)?
        .to_owned();
    let recorded_at_unix_ms = field(&entries, "recordedAtUnixMs")
        .as_u64()
        .ok_or(DiscoveryRejection::InvalidRecordedAt)?;
    Ok(DiscoveryRecord {
        owner,
        root,
        pid,
        creation_time,
        executable_path,
        port,
        launch_generation,
        protocol_version: DISCOVERY_PROTOCOL_VERSION,
        handoff_control_pipe,
        recorded_at_unix_ms,
    })
}

pub fn discovery_record_is_fresh(recorded_at_unix_ms: u64, now_unix_ms: u64) -> bool {
    now_unix_ms >= recorded_at_unix_ms && now_unix_ms - recorded_at_unix_ms <= DISCOVERY_TTL_MS
}

pub fn validate_discovery_record(
    record: &DiscoveryRecord,
    context: &DiscoveryContext<'_>,
) -> Result<(), DiscoveryRejection> {
    if record.protocol_version != DISCOVERY_PROTOCOL_VERSION {
        return Err(DiscoveryRejection::UnsupportedProtocolVersion);
    }
    if record.pid == 0 {
        return Err(DiscoveryRejection::InvalidPid);
    }
    if record.creation_time == 0 {
        return Err(DiscoveryRejection::InvalidCreationTime);
    }
    if record.port == 0 {
        return Err(DiscoveryRejection::InvalidPort);
    }
    if !is_discovery_identifier(&record.launch_generation) {
        return Err(DiscoveryRejection::InvalidLaunchGeneration);
    }
    if !is_valid_control_pipe_path(&record.handoff_control_pipe) {
        return Err(DiscoveryRejection::InvalidHandoffControlPipe);
    }
    let local = canonicalize_path(context.local_application_data)
        .ok_or(DiscoveryRejection::InvalidLocalApplicationData)?;
    let root = canonicalize_path(&record.root).ok_or(DiscoveryRejection::InvalidRoot)?;
    if root == local || !path_is_within(&root, &local) {
        return Err(DiscoveryRejection::RootOutsideLocalApplicationData);
    }
    let executable = canonicalize_path(&record.executable_path)
        .ok_or(DiscoveryRejection::InvalidExecutablePath)?;
    if !context.allow_dev_attach {
        let controlled = canonicalize_path(context.controlled_generation_node_path)
            .ok_or(DiscoveryRejection::InvalidExecutablePath)?;
        if !same_windows_path(&executable, &controlled) {
            return Err(DiscoveryRejection::ExecutablePathNotControlledGeneration);
        }
    }
    if !discovery_record_is_fresh(record.recorded_at_unix_ms, context.now_unix_ms) {
        return Err(DiscoveryRejection::StaleRecord);
    }
    Ok(())
}

pub fn parse_and_validate_discovery_record(
    bytes: &[u8],
    context: &DiscoveryContext<'_>,
) -> Result<DiscoveryRecord, DiscoveryRejection> {
    let record = parse_discovery_record(bytes)?;
    validate_discovery_record(&record, context)?;
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn json_entries(value: Value) -> Vec<u8> {
        serde_json::to_vec(&value).unwrap()
    }

    fn valid_discovery_value() -> Value {
        json!({
            "schema": DISCOVERY_SCHEMA,
            "owner": "attached",
            "root": r"C:\Users\player\AppData\Local\GameBuddy\data",
            "pid": 4242,
            "creationTime": 133801234567890123_u64,
            "executablePath": r"C:\Users\player\AppData\Local\Programs\GameBuddy\generations\g-abc-1-0123456789abcdef0123456789abcdef\runtime\node.exe",
            "port": 51234,
            "launchGeneration": "pl_0123456789abcdef",
            "protocolVersion": 1,
            "handoffControlPipe": r"\\.\pipe\GameBuddy.Desktop.Handoff.v1.abcdef0123456789",
            "recordedAtUnixMs": 1_700_000_000_000_u64,
        })
    }

    fn context() -> (PathBuf, PathBuf, DiscoveryContext<'static>) {
        let local = PathBuf::from(r"C:\Users\player\AppData\Local");
        let node = PathBuf::from(
            r"C:\Users\player\AppData\Local\Programs\GameBuddy\generations\g-abc-1-0123456789abcdef0123456789abcdef\runtime\node.exe",
        );
        (
            local.clone(),
            node.clone(),
            DiscoveryContext {
                local_application_data: Box::leak(local.into_boxed_path()),
                controlled_generation_node_path: Box::leak(node.into_boxed_path()),
                allow_dev_attach: false,
                now_unix_ms: 1_700_000_010_000,
            },
        )
    }

    #[test]
    fn primary_intent_frames_round_trip_for_open_and_focus() {
        for intent in [PrimaryIntent::Open, PrimaryIntent::Focus] {
            let frame = compose_primary_intent_frame(intent);
            assert_eq!(validate_primary_intent_frame(&frame), Ok(intent));
        }
        assert_eq!(
            String::from_utf8(compose_primary_intent_frame(PrimaryIntent::Open)).unwrap(),
            "{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\"}\n"
        );
        assert_eq!(
            String::from_utf8(compose_primary_intent_frame(PrimaryIntent::Focus)).unwrap(),
            "{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"focus\"}\n"
        );
    }

    #[test]
    fn primary_intent_frame_rejects_shape_schema_version_intent_and_key_order() {
        let cases = [
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\"}".to_vec(),
                PrimaryIntentRejection::MissingTerminator,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\"}\n\n".to_vec(),
                PrimaryIntentRejection::EmbeddedLf,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\"}\r\n".to_vec(),
                PrimaryIntentRejection::ControlCharacter,
            ),
            (
                b"\xEF\xBB\xBF{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\"}\n".to_vec(),
                PrimaryIntentRejection::Bom,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"open\",\"extra\":1}\n".to_vec(),
                PrimaryIntentRejection::WrongShape,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1}\n".to_vec(),
                PrimaryIntentRejection::WrongShape,
            ),
            (
                b"{\"protocolVersion\":1,\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"intent\":\"open\"}\n".to_vec(),
                PrimaryIntentRejection::WrongShape,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v2\",\"protocolVersion\":1,\"intent\":\"open\"}\n".to_vec(),
                PrimaryIntentRejection::SchemaMismatch,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":2,\"intent\":\"open\"}\n".to_vec(),
                PrimaryIntentRejection::ProtocolVersionUnsupported,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":\"1\",\"intent\":\"open\"}\n".to_vec(),
                PrimaryIntentRejection::ProtocolVersionUnsupported,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"launch\"}\n".to_vec(),
                PrimaryIntentRejection::IntentUnsupported,
            ),
            (
                b"{\"schema\":\"gamebuddy-desktop-primary-intent/v1\",\"protocolVersion\":1,\"intent\":\"OPEN\"}\n".to_vec(),
                PrimaryIntentRejection::IntentUnsupported,
            ),
            (b"not-json\n".to_vec(), PrimaryIntentRejection::InvalidJson),
            (b"[]\n".to_vec(), PrimaryIntentRejection::WrongShape),
            (b"{\"schema\":\"\xFF\",\"protocolVersion\":1,\"intent\":\"open\"}\n".to_vec(), PrimaryIntentRejection::InvalidUtf8),
        ];
        for (frame, expected) in cases {
            assert_eq!(validate_primary_intent_frame(&frame), Err(expected));
        }
    }

    #[test]
    fn primary_intent_frame_enforces_512_byte_maximum_and_allows_exact_boundary() {
        let canonical =
            String::from_utf8(compose_primary_intent_frame(PrimaryIntent::Open)).unwrap();
        let base = canonical.trim_end_matches('\n').to_owned();
        let padding = 512 - 1 - base.len();
        let boundary = format!("{base}{}\n", " ".repeat(padding));
        assert_eq!(boundary.len(), 512);
        assert_eq!(
            validate_primary_intent_frame(boundary.as_bytes()),
            Ok(PrimaryIntent::Open)
        );
        let oversized = format!("{base}{}\n", " ".repeat(padding + 1));
        assert_eq!(oversized.len(), 513);
        assert_eq!(
            validate_primary_intent_frame(oversized.as_bytes()),
            Err(PrimaryIntentRejection::FrameTooLarge)
        );
    }

    #[test]
    fn partition_tokens_and_names_are_bounded_and_session_scoped() {
        assert_eq!(
            PRIMARY_INSTANCE_RECOVERED_CATEGORY,
            "primary_instance_recovered"
        );
        assert_eq!(INSTALLED_PARTITION, "installed");
        assert_eq!(
            primary_instance_lease_name("installed").unwrap(),
            r"Local\GameBuddy.Desktop.PrimaryAppInstance.v1.installed"
        );
        assert_eq!(
            primary_instance_lease_name(INSTALLED_PARTITION).unwrap(),
            r"Local\GameBuddy.Desktop.PrimaryAppInstance.v1.installed"
        );
        assert!(primary_instance_lease_name("portable-1").is_ok());
        assert!(primary_instance_lease_name("a").is_ok());
        let longest = format!("a{}", "b".repeat(31));
        assert!(primary_instance_lease_name(&longest).is_ok());
        for invalid in [
            "",
            "Installed",
            "1installed",
            "-installed",
            "portable_1",
            "portable.1",
            "a b",
            &format!("a{}", "b".repeat(32)),
        ] {
            assert_eq!(
                primary_instance_lease_name(invalid),
                Err(InstanceError::InvalidPartition)
            );
        }
        assert_eq!(
            primary_intent_pipe_name(42),
            "GameBuddy.Desktop.PrimaryIntent.v1.42"
        );
    }

    #[test]
    fn discovery_record_accepts_spawned_and_attached_records() {
        let (_local, _node, context) = context();
        for owner in ["spawned", "attached"] {
            let mut value = valid_discovery_value();
            value["owner"] = json!(owner);
            let bytes = json_entries(value);
            let record = parse_and_validate_discovery_record(&bytes, &context).unwrap();
            assert_eq!(record.owner.as_str(), owner);
            assert_eq!(record.pid, 4242);
            assert_eq!(record.creation_time, 133_801_234_567_890_123);
            assert_eq!(record.port, 51234);
            assert_eq!(record.launch_generation, "pl_0123456789abcdef");
            assert_eq!(
                record.handoff_control_pipe,
                r"\\.\pipe\GameBuddy.Desktop.Handoff.v1.abcdef0123456789"
            );
        }
    }

    #[test]
    fn discovery_record_rejects_missing_extra_and_wrong_typed_fields() {
        let (_local, _node, context) = context();
        let mut missing = valid_discovery_value();
        missing
            .as_object_mut()
            .unwrap()
            .remove("handoffControlPipe");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(missing), &context),
            Err(DiscoveryRejection::WrongKeys)
        );
        let mut extra = valid_discovery_value();
        extra["extra"] = json!("x");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(extra), &context),
            Err(DiscoveryRejection::WrongKeys)
        );
        let mut schema = valid_discovery_value();
        schema["schema"] = json!("gamebuddy-desktop-host-discovery/v2");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(schema), &context),
            Err(DiscoveryRejection::SchemaMismatch)
        );
        let mut owner = valid_discovery_value();
        owner["owner"] = json!("inherited");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(owner), &context),
            Err(DiscoveryRejection::InvalidOwner)
        );
        let mut pid = valid_discovery_value();
        pid["pid"] = json!(0);
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(pid), &context),
            Err(DiscoveryRejection::InvalidPid)
        );
        for bad_pid in [
            json!(-1),
            json!(1.5),
            json!("4242"),
            json!(u64::from(u32::MAX) + 1),
        ] {
            let mut value = valid_discovery_value();
            value["pid"] = bad_pid;
            assert_eq!(
                parse_and_validate_discovery_record(&json_entries(value), &context),
                Err(DiscoveryRejection::InvalidPid)
            );
        }
        let mut creation = valid_discovery_value();
        creation["creationTime"] = json!(0);
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(creation), &context),
            Err(DiscoveryRejection::InvalidCreationTime)
        );
        for bad_creation in [json!(-5), json!("133"), json!(1.25)] {
            let mut value = valid_discovery_value();
            value["creationTime"] = bad_creation;
            assert_eq!(
                parse_and_validate_discovery_record(&json_entries(value), &context),
                Err(DiscoveryRejection::InvalidCreationTime)
            );
        }
        for bad_port in [json!(0), json!(65536), json!(-1), json!("1234"), json!(1.5)] {
            let mut value = valid_discovery_value();
            value["port"] = bad_port;
            assert_eq!(
                parse_and_validate_discovery_record(&json_entries(value), &context),
                Err(DiscoveryRejection::InvalidPort)
            );
        }
        for bad_generation in [json!(""), json!("bad generation"), json!("x".repeat(129))] {
            let mut value = valid_discovery_value();
            value["launchGeneration"] = bad_generation;
            assert_eq!(
                parse_and_validate_discovery_record(&json_entries(value), &context),
                Err(DiscoveryRejection::InvalidLaunchGeneration)
            );
        }
        for bad_pipe in [
            json!(""),
            json!(r"\\.\pipe\"),
            json!(r"\\.\pipe\bad pipe"),
            json!(r"\\.\pipe\bad\slash"),
            json!(&format!(r"\\.\pipe\{}", "x".repeat(201))),
        ] {
            let mut value = valid_discovery_value();
            value["handoffControlPipe"] = bad_pipe;
            assert_eq!(
                parse_and_validate_discovery_record(&json_entries(value), &context),
                Err(DiscoveryRejection::InvalidHandoffControlPipe)
            );
        }
        let mut protocol = valid_discovery_value();
        protocol["protocolVersion"] = json!(2);
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(protocol), &context),
            Err(DiscoveryRejection::UnsupportedProtocolVersion)
        );
        let mut recorded = valid_discovery_value();
        recorded["recordedAtUnixMs"] = json!(-1);
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(recorded), &context),
            Err(DiscoveryRejection::InvalidRecordedAt)
        );
        assert_eq!(
            parse_and_validate_discovery_record(b"not json", &context),
            Err(DiscoveryRejection::NotValidJson)
        );
        assert_eq!(
            parse_and_validate_discovery_record(b"[]", &context),
            Err(DiscoveryRejection::NotAnObject)
        );
    }

    #[test]
    fn discovery_record_rejects_relative_and_outside_roots() {
        let (_local, _node, context) = context();
        let mut relative = valid_discovery_value();
        relative["root"] = json!(r"GameBuddy\data");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(relative), &context),
            Err(DiscoveryRejection::InvalidRoot)
        );
        let mut outside = valid_discovery_value();
        outside["root"] = json!(r"C:\Windows\GameBuddy\data");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(outside), &context),
            Err(DiscoveryRejection::RootOutsideLocalApplicationData)
        );
        let mut same = valid_discovery_value();
        same["root"] = json!(r"C:\Users\player\AppData\Local");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(same), &context),
            Err(DiscoveryRejection::RootOutsideLocalApplicationData)
        );
    }

    #[test]
    fn discovery_executable_must_match_controlled_generation_node_unless_dev_attach() {
        let (_local, node, context) = context();
        let mut wrong = valid_discovery_value();
        wrong["executablePath"] = json!(
            r"C:\Users\player\AppData\Local\Programs\GameBuddy\generations\g-other-2-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\runtime\node.exe"
        );
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(wrong.clone()), &context),
            Err(DiscoveryRejection::ExecutablePathNotControlledGeneration)
        );
        let dev_attach = DiscoveryContext {
            allow_dev_attach: true,
            ..context
        };
        let record =
            parse_and_validate_discovery_record(&json_entries(wrong.clone()), &dev_attach).unwrap();
        assert!(record.executable_path.ends_with("node.exe"));
        assert!(same_windows_path(
            &record.executable_path,
            &record.executable_path
        ));

        let mut relative = valid_discovery_value();
        relative["executablePath"] = json!(r"tools\node.exe");
        assert_eq!(
            parse_and_validate_discovery_record(&json_entries(relative), &dev_attach),
            Err(DiscoveryRejection::InvalidExecutablePath)
        );

        let mut same = valid_discovery_value();
        same["executablePath"] = json!(node.to_string_lossy());
        assert!(parse_and_validate_discovery_record(&json_entries(same), &context).is_ok());
    }

    #[test]
    fn discovery_record_ttl_rejects_stale_and_future_records_at_the_boundary() {
        let (_local, _node, context) = context();
        let recorded = 1_700_000_000_000_u64;
        let mut value = valid_discovery_value();
        value["recordedAtUnixMs"] = json!(recorded);
        let bytes = json_entries(value);
        let fresh = DiscoveryContext {
            now_unix_ms: recorded + DISCOVERY_TTL_MS,
            ..context
        };
        assert!(parse_and_validate_discovery_record(&bytes, &fresh).is_ok());
        let stale = DiscoveryContext {
            now_unix_ms: recorded + DISCOVERY_TTL_MS + 1,
            ..context
        };
        assert_eq!(
            parse_and_validate_discovery_record(&bytes, &stale),
            Err(DiscoveryRejection::StaleRecord)
        );
        let future = DiscoveryContext {
            now_unix_ms: recorded - 1,
            ..context
        };
        assert_eq!(
            parse_and_validate_discovery_record(&bytes, &future),
            Err(DiscoveryRejection::StaleRecord)
        );
    }
}
