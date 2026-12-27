use std::fmt;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::layout::{
    canonicalize_absolute_path, canonicalize_path, path_is_within, same_windows_path,
};
use crate::update::top_level_entries;

pub(crate) const PRIMARY_INTENT_FRAME_SCHEMA: &str = "gamebuddy-desktop-primary-intent/v1";
pub(crate) const PRIMARY_INTENT_MAX_FRAME_BYTES: usize = 512;
pub(crate) const PRIMARY_INSTANCE_LEASE_PREFIX: &str =
    r"Local\GameBuddy.Desktop.PrimaryAppInstance.v1.";
pub(crate) const PRIMARY_INSTANCE_RECOVERED_CATEGORY: &str = "primary_instance_recovered";
pub(crate) const PRIMARY_INTENT_PIPE_PREFIX: &str = "GameBuddy.Desktop.PrimaryIntent.v1.";
pub(crate) const INSTALLED_PARTITION: &str = "installed";

pub(crate) const DISCOVERY_SCHEMA: &str = "gamebuddy-desktop-host-discovery/v1";
pub(crate) const DISCOVERY_PROTOCOL_VERSION: u32 = 1;
pub(crate) const DISCOVERY_TTL_MS: u64 = 30_000;
pub(crate) const CONTROL_PIPE_PREFIX: &str = r"\\.\pipe\";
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
pub(crate) enum PrimaryIntent {
    Open,
    Focus,
}

impl PrimaryIntent {
    pub(crate) fn as_str(self) -> &'static str {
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
pub(crate) enum PrimaryIntentRejection {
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

pub(crate) fn compose_primary_intent_frame(intent: PrimaryIntent) -> Vec<u8> {
    format!(
        "{{\"schema\":\"{PRIMARY_INTENT_FRAME_SCHEMA}\",\"protocolVersion\":1,\"intent\":\"{}\"}}\n",
        intent.as_str()
    )
    .into_bytes()
}

pub(crate) fn validate_primary_intent_frame(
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

pub(crate) fn is_partition_token(partition: &str) -> bool {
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

pub(crate) fn primary_instance_lease_name(partition: &str) -> Result<String, InstanceError> {
    if !is_partition_token(partition) {
        return Err(InstanceError::InvalidPartition);
    }
    Ok(format!("{PRIMARY_INSTANCE_LEASE_PREFIX}{partition}"))
}

pub(crate) fn primary_intent_pipe_name(session_id: u32) -> String {
    format!("{PRIMARY_INTENT_PIPE_PREFIX}{session_id}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InstanceError {
    InvalidPartition,
    LeaseUnavailable,
}

impl fmt::Display for InstanceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPartition => {
                formatter.write_str("A bounded lowercase partition token is required.")
            }
            Self::LeaseUnavailable => {
                formatter.write_str("The primary instance lease could not be acquired.")
            }
        }
    }
}

impl std::error::Error for InstanceError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DiscoveryOwner {
    Spawned,
    Attached,
}

impl DiscoveryOwner {
    pub(crate) fn as_str(self) -> &'static str {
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
pub(crate) struct DiscoveryRecord {
    pub(crate) owner: DiscoveryOwner,
    pub(crate) root: PathBuf,
    pub(crate) pid: u32,
    pub(crate) creation_time: u64,
    pub(crate) executable_path: PathBuf,
    pub(crate) port: u16,
    pub(crate) launch_generation: String,
    pub(crate) protocol_version: u32,
    pub(crate) handoff_control_pipe: String,
    pub(crate) recorded_at_unix_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DiscoveryContext<'a> {
    pub(crate) local_application_data: &'a Path,
    pub(crate) controlled_generation_node_path: &'a Path,
    pub(crate) allow_dev_attach: bool,
    pub(crate) now_unix_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DiscoveryRejection {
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

pub(crate) fn is_discovery_identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

pub(crate) fn is_valid_control_pipe_path(value: &str) -> bool {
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

static NULL_VALUE: Value = Value::Null;

fn field<'a>(entries: &'a [(String, Value)], name: &str) -> &'a Value {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
        .unwrap_or(&NULL_VALUE)
}

pub(crate) fn parse_discovery_record(bytes: &[u8]) -> Result<DiscoveryRecord, DiscoveryRejection> {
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
        .and_then(|value| u32::try_from(value).ok())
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
        .and_then(|value| u16::try_from(value).ok())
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

pub(crate) fn discovery_record_is_fresh(recorded_at_unix_ms: u64, now_unix_ms: u64) -> bool {
    now_unix_ms >= recorded_at_unix_ms && now_unix_ms - recorded_at_unix_ms <= DISCOVERY_TTL_MS
}

pub(crate) fn validate_discovery_record(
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

pub(crate) fn parse_and_validate_discovery_record(
    bytes: &[u8],
    context: &DiscoveryContext<'_>,
) -> Result<DiscoveryRecord, DiscoveryRejection> {
    let record = parse_discovery_record(bytes)?;
    validate_discovery_record(&record, context)?;
    Ok(record)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PrimaryLeaseState {
    Primary { recovered: bool },
    Secondary,
}

pub(crate) struct PrimaryInstanceLease {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
impl Drop for PrimaryInstanceLease {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::ReleaseMutex;
        // SAFETY: PrimaryInstanceLease exclusively owns the CreateMutexW handle and releases and closes it once.
        unsafe {
            let _ = ReleaseMutex(self.handle);
            let _ = CloseHandle(self.handle);
        }
    }
}

pub(crate) fn acquire_primary_instance_lease(
    partition: &str,
) -> Result<(PrimaryLeaseState, Option<PrimaryInstanceLease>), InstanceError> {
    let name = primary_instance_lease_name(partition)?;
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{
            CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, WAIT_ABANDONED, WAIT_OBJECT_0,
            WAIT_TIMEOUT,
        };
        use windows_sys::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: CreateMutexW receives a NUL-terminated mutex name and its returned handle is checked.
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, wide.as_ptr()) };
        if handle.is_null() {
            return Err(InstanceError::LeaseUnavailable);
        }
        // SAFETY: GetLastError reads the thread-local error immediately after the mutex creation call.
        let _ = unsafe { GetLastError() };
        // SAFETY: WaitForSingleObject inspects the valid mutex handle with a zero timeout.
        match unsafe { WaitForSingleObject(handle, 0) } {
            WAIT_OBJECT_0 => Ok((
                PrimaryLeaseState::Primary { recovered: false },
                Some(PrimaryInstanceLease { handle }),
            )),
            WAIT_ABANDONED => Ok((
                PrimaryLeaseState::Primary { recovered: true },
                Some(PrimaryInstanceLease { handle }),
            )),
            WAIT_TIMEOUT => {
                // SAFETY: CloseHandle closes the mutex handle created in this scope after a timeout, with no further use.
                unsafe {
                    let _ = CloseHandle(handle);
                }
                let _ = ERROR_ALREADY_EXISTS;
                Ok((PrimaryLeaseState::Secondary, None))
            }
            _ => {
                // SAFETY: CloseHandle closes the mutex handle created in this scope on the error path, with no further use.
                unsafe {
                    let _ = CloseHandle(handle);
                }
                Err(InstanceError::LeaseUnavailable)
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Ok((
            PrimaryLeaseState::Primary { recovered: false },
            Some(PrimaryInstanceLease {}),
        ))
    }
}

#[cfg(windows)]
fn current_session_id() -> Option<u32> {
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    let mut session = 0_u32;
    // SAFETY: ProcessIdToSessionId receives the current process id and a valid output pointer for the session id.
    let ok = unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) };
    if ok == 0 { None } else { Some(session) }
}

pub(crate) fn send_primary_intent(
    intent: PrimaryIntent,
    timeout: std::time::Duration,
) -> Result<(), String> {
    if timeout.is_zero() {
        return Err("primary intent timeout must be positive".to_owned());
    }
    #[cfg(windows)]
    {
        use std::ptr::null_mut;
        use std::time::Instant;
        use windows_sys::Win32::Foundation::{
            CloseHandle, ERROR_PIPE_BUSY, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_GENERIC_WRITE, OPEN_EXISTING, WriteFile,
        };
        use windows_sys::Win32::System::Pipes::WaitNamedPipeW;

        let session_id = current_session_id().ok_or_else(|| {
            "current Windows session id is unavailable for the primary intent channel".to_owned()
        })?;
        let pipe_name = format!(r"\\.\pipe\{}", primary_intent_pipe_name(session_id));
        let wide: Vec<u16> = pipe_name.encode_utf16().chain(std::iter::once(0)).collect();
        let deadline = Instant::now() + timeout;
        let handle: HANDLE = loop {
            // SAFETY: CreateFileW receives a NUL-terminated pipe path and returns a checked handle before any use.
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    FILE_GENERIC_WRITE,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    null_mut(),
                )
            };
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                break handle;
            }
            // SAFETY: GetLastError reads the thread-local error immediately after CreateFileW failed.
            let error = unsafe { GetLastError() };
            if error == ERROR_PIPE_BUSY {
                let now = Instant::now();
                if now >= deadline {
                    return Err("primary intent connect timed out".to_owned());
                }
                let wait =
                    u32::try_from(deadline.duration_since(now).as_millis()).unwrap_or(u32::MAX);
                // SAFETY: WaitNamedPipeW receives a NUL-terminated pipe path and a bounded millisecond timeout.
                if unsafe { WaitNamedPipeW(wide.as_ptr(), wait) } == 0 {
                    return Err("primary intent connect timed out".to_owned());
                }
                continue;
            }
            return Err(format!(
                "primary intent pipe could not be opened (error {error})"
            ));
        };
        let frame = compose_primary_intent_frame(intent);
        let mut offset = 0_usize;
        while offset < frame.len() {
            let mut written = 0_u32;
            let write_len = u32::try_from(frame.len() - offset)
                .map_err(|_| "primary intent frame is too large".to_owned())?;
            // SAFETY: WriteFile uses the open intent pipe handle, a bounded frame slice, and a valid written output pointer.
            let ok = unsafe {
                WriteFile(
                    handle,
                    frame[offset..].as_ptr(),
                    write_len,
                    &mut written,
                    null_mut(),
                )
            };
            if ok == 0 || written == 0 {
                // SAFETY: GetLastError reads the thread-local error immediately after WriteFile failed.
                let error = unsafe { GetLastError() };
                // SAFETY: CloseHandle closes the intent pipe handle owned by this function after the write failure.
                unsafe {
                    let _ = CloseHandle(handle);
                }
                return Err(format!("primary intent write failed (error {error})"));
            }
            offset += written as usize;
        }
        // SAFETY: CloseHandle closes the intent pipe handle owned by this function after the frame is written.
        unsafe {
            let _ = CloseHandle(handle);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (intent, timeout);
        Err("primary intent pipe is only supported on Windows".to_owned())
    }
}

#[cfg(windows)]
fn current_user_security_descriptor() -> std::io::Result<(
    *mut std::ffi::c_void,
    windows_sys::Win32::Security::SECURITY_ATTRIBUTES,
)> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    // SAFETY: Win32 token and SID conversion APIs receive valid open handles, live buffers, and checked returned descriptors.
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut needed = 0_u32;
        let _ = GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut needed);
        if needed == 0 {
            let error = std::io::Error::last_os_error();
            let _ = CloseHandle(token);
            return Err(error);
        }
        let mut buffer = vec![0_u8; needed as usize];
        let ok = GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        );
        if ok == 0 {
            let error = std::io::Error::last_os_error();
            let _ = CloseHandle(token);
            return Err(error);
        }
        let user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let mut sid_text = std::ptr::null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut sid_text) == 0 {
            let error = std::io::Error::last_os_error();
            let _ = CloseHandle(token);
            return Err(error);
        }
        let mut length = 0_usize;
        while *sid_text.add(length) != 0 {
            length += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(sid_text, length));
        let _ = LocalFree(sid_text as _);
        let _ = CloseHandle(token);
        let sddl = format!("D:P(A;;GA;;;{sid})");
        let sddl_wide: Vec<u16> = std::ffi::OsStr::new(&sddl)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut descriptor = std::ptr::null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_wide.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            std::ptr::null_mut(),
        ) == 0
        {
            return Err(std::io::Error::from_raw_os_error(GetLastError() as i32));
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: u32::try_from(std::mem::size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(0),
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        Ok((descriptor, attributes))
    }
}

pub(crate) fn start_primary_intent_server<F>(handler: F) -> std::io::Result<()>
where
    F: Fn(PrimaryIntent) + Send + 'static,
{
    #[cfg(windows)]
    {
        use std::time::{Duration, Instant};
        use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_INBOUND, ReadFile,
        };
        use windows_sys::Win32::System::Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
            PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT, PeekNamedPipe,
        };

        let session_id = current_session_id()
            .ok_or_else(|| std::io::Error::other("current Windows session id is unavailable"))?;
        let pipe_name = format!(r"\\.\pipe\{}", primary_intent_pipe_name(session_id));
        let wide: Vec<u16> = pipe_name.encode_utf16().chain(std::iter::once(0)).collect();
        let (descriptor, attributes) = current_user_security_descriptor()?;
        let frame_limit = u32::try_from(PRIMARY_INTENT_MAX_FRAME_BYTES).unwrap_or(u32::MAX);
        // SAFETY: CreateNamedPipeW receives a NUL-terminated pipe name and initialized SECURITY_ATTRIBUTES.
        let handle = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                frame_limit,
                frame_limit,
                0,
                &attributes,
            )
        };
        // SAFETY: LocalFree frees the security descriptor allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe {
            let _ = LocalFree(descriptor as _);
        }
        if handle.is_null() || handle as isize == -1 {
            return Err(std::io::Error::last_os_error());
        }
        let thread_handle = handle as usize;
        std::thread::Builder::new()
            .name("primary-intent-pipe".to_owned())
            .spawn(move || {
                let handle = thread_handle as windows_sys::Win32::Foundation::HANDLE;
                loop {
                    // SAFETY: ConnectNamedPipe uses the pipe handle created in this scope with a null OVERLAPPED pointer.
                    let connected = unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) };
                    if connected == 0 {
                        let error = std::io::Error::last_os_error();
                        let code = error.raw_os_error().map(|value| value.cast_unsigned());
                        if code != Some(windows_sys::Win32::Foundation::ERROR_PIPE_CONNECTED) {
                            break;
                        }
                    }
                    let deadline = Instant::now() + Duration::from_secs(5);
                    let mut frame = Vec::new();
                    let mut chunk = [0_u8; 512];
                    loop {
                        if Instant::now() >= deadline {
                            break;
                        }
                        let mut available = 0_u32;
                        // SAFETY: PeekNamedPipe queries the connected pipe handle into a valid available-bytes pointer.
                        let peeked = unsafe {
                            PeekNamedPipe(
                                handle,
                                std::ptr::null_mut(),
                                0,
                                std::ptr::null_mut(),
                                &mut available,
                                std::ptr::null_mut(),
                            )
                        };
                        if peeked == 0 {
                            break;
                        }
                        if available > 0 {
                            let frame_limit =
                                u32::try_from(PRIMARY_INTENT_MAX_FRAME_BYTES).unwrap_or(u32::MAX);
                            let frame_len = u32::try_from(frame.len()).unwrap_or(u32::MAX);
                            let chunk_len = u32::try_from(chunk.len()).unwrap_or(0);
                            let want = available.min(chunk_len).min(frame_limit + 1 - frame_len);
                            if want == 0 {
                                let mut discard = [0_u8; 64];
                                let mut read = 0_u32;
                                let discard_len = u32::try_from(discard.len()).unwrap_or(0);
                                // SAFETY: ReadFile reads into the bounded discard buffer from the connected pipe handle.
                                let _ = unsafe {
                                    ReadFile(
                                        handle,
                                        discard.as_mut_ptr(),
                                        discard_len,
                                        &mut read,
                                        std::ptr::null_mut(),
                                    )
                                };
                                break;
                            }
                            let mut read = 0_u32;
                            // SAFETY: ReadFile reads at most want bytes into the bounded chunk buffer from the connected pipe handle.
                            let ok = unsafe {
                                ReadFile(
                                    handle,
                                    chunk.as_mut_ptr(),
                                    want,
                                    &mut read,
                                    std::ptr::null_mut(),
                                )
                            };
                            if ok == 0 || read == 0 {
                                break;
                            }
                            frame.extend_from_slice(&chunk[..read as usize]);
                            if frame.contains(&b'\n')
                                || frame.len() > PRIMARY_INTENT_MAX_FRAME_BYTES
                            {
                                break;
                            }
                        } else {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                    }
                    if !frame.is_empty()
                        && let Ok(intent) = validate_primary_intent_frame(&frame)
                    {
                        handler(intent);
                    }
                    // SAFETY: DisconnectNamedPipe disconnects the pipe handle created in this scope before accepting the next client.
                    unsafe {
                        let _ = DisconnectNamedPipe(handle);
                    }
                }
                // SAFETY: CloseHandle closes the pipe handle created in this scope when the accept loop exits.
                unsafe {
                    let _ = CloseHandle(handle);
                }
            })?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = handler;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "primary intent pipe is only supported on Windows",
        ))
    }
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
