use crate::bootstrap::{LaunchUrl, parse_launch_url};
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;
use std::fmt;

pub(crate) const PIPE_NAME_PREFIX: &str = "GameBuddy.DesktopPresentationHandoff.";
pub(crate) const FRAME_SCHEMA: &str = "gamebuddy-desktop-presentation-handoff/v1";
pub(crate) const MAX_FRAME_BYTES: usize = 2_048;
pub(crate) const MAX_ENTRY_LENGTH: usize = 1_024;

pub(crate) const RENEWAL_REQUEST_SCHEMA: &str = "gamebuddy-desktop-bootstrap-renewal/v1";
pub(crate) const RENEWAL_RESPONSE_SCHEMA: &str = "gamebuddy-desktop-bootstrap-renewal-response/v1";
pub(crate) const MAX_RENEWAL_FRAME_BYTES: usize = 2_048;
pub(crate) const RENEWAL_REQUEST_ID_MIN_LENGTH: usize = 16;
pub(crate) const RENEWAL_REQUEST_ID_MAX_LENGTH: usize = 64;

pub(crate) const OUTCOME_ACCEPTED: &str = "presentation_entry_accepted";
pub(crate) const OUTCOME_ABSENT: &str = "presentation_entry_absent";
pub(crate) const OUTCOME_CLIENT_REFUSED: &str = "presentation_entry_client_refused";
pub(crate) const OUTCOME_FRAME_REFUSED: &str = "presentation_entry_frame_refused";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HandoffError {
    InvalidBootstrapId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FrameRejection {
    FrameSize,
    MissingTerminator,
    EmbeddedLf,
    Bom,
    ControlCharacter,
    InvalidUtf8,
    InvalidJson,
    WrongShape,
    SchemaMismatch,
    ProtocolVersionUnsupported,
    BootstrapIdMismatch,
    EntryInvalid,
    InvalidLaunchUrl,
}

impl FrameRejection {
    pub(crate) fn category(self) -> &'static str {
        OUTCOME_FRAME_REFUSED
    }
}

impl fmt::Display for HandoffError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBootstrapId => {
                write!(formatter, "bootstrap id must be 64 hexadecimal characters")
            }
        }
    }
}

impl std::error::Error for HandoffError {}

#[derive(Debug, Clone)]
pub(crate) struct HandoffOutcome {
    pub(crate) launch_url: Option<LaunchUrl>,
    pub(crate) category: &'static str,
}

pub(crate) fn is_valid_bootstrap_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn pipe_name(bootstrap_id: &str) -> Result<String, HandoffError> {
    if !is_valid_bootstrap_id(bootstrap_id) {
        return Err(HandoffError::InvalidBootstrapId);
    }
    Ok(format!("{PIPE_NAME_PREFIX}{bootstrap_id}"))
}

pub(crate) fn pipe_path(bootstrap_id: &str) -> Result<String, HandoffError> {
    Ok(format!(r"\\.\pipe\{}", pipe_name(bootstrap_id)?))
}

pub(crate) fn validate_frame(
    bootstrap_id: &str,
    frame: &[u8],
) -> Result<LaunchUrl, FrameRejection> {
    if !is_valid_bootstrap_id(bootstrap_id) {
        return Err(FrameRejection::WrongShape);
    }
    if frame.len() < 3 || frame.len() > MAX_FRAME_BYTES {
        return Err(FrameRejection::FrameSize);
    }
    if frame[frame.len() - 1] != b'\n' {
        return Err(FrameRejection::MissingTerminator);
    }
    if frame[..frame.len() - 1].contains(&b'\n') {
        return Err(FrameRejection::EmbeddedLf);
    }
    if frame.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(FrameRejection::Bom);
    }
    if frame[..frame.len() - 1]
        .iter()
        .any(|byte| *byte == 0 || *byte == b'\r')
    {
        return Err(FrameRejection::ControlCharacter);
    }
    let text =
        std::str::from_utf8(&frame[..frame.len() - 1]).map_err(|_| FrameRejection::InvalidUtf8)?;

    let document: Value = serde_json::from_str(text).map_err(|_| FrameRejection::InvalidJson)?;
    if !document.is_object() {
        return Err(FrameRejection::WrongShape);
    }
    let mut deserializer = serde_json::Deserializer::from_str(text);
    let entries = deserializer
        .deserialize_map(OrderedEntriesVisitor)
        .map_err(|_| FrameRejection::InvalidJson)?;
    deserializer
        .end()
        .map_err(|_| FrameRejection::InvalidJson)?;

    if entries.len() != 4
        || entries[0].0 != "schema"
        || entries[1].0 != "protocolVersion"
        || entries[2].0 != "bootstrapId"
        || entries[3].0 != "launchUrl"
    {
        return Err(FrameRejection::WrongShape);
    }
    if entries[0].1.as_str() != Some(FRAME_SCHEMA) {
        return Err(FrameRejection::SchemaMismatch);
    }
    if entries[1].1.as_i64() != Some(1) {
        return Err(FrameRejection::ProtocolVersionUnsupported);
    }
    match entries[2].1.as_str() {
        Some(value) if value == bootstrap_id => {}
        Some(_) => return Err(FrameRejection::BootstrapIdMismatch),
        None => return Err(FrameRejection::WrongShape),
    }
    let entry = match entries[3].1.as_str() {
        Some(value) if !value.is_empty() && value.len() <= MAX_ENTRY_LENGTH => value,
        _ => return Err(FrameRejection::EntryInvalid),
    };
    parse_launch_url(entry).map_err(|_| FrameRejection::InvalidLaunchUrl)
}

pub(crate) fn evaluate_frame(bootstrap_id: &str, frame: &[u8]) -> HandoffOutcome {
    match validate_frame(bootstrap_id, frame) {
        Ok(launch_url) => HandoffOutcome {
            launch_url: Some(launch_url),
            category: OUTCOME_ACCEPTED,
        },
        Err(rejection) => HandoffOutcome {
            launch_url: None,
            category: rejection.category(),
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RenewalError {
    pub(crate) code: &'static str,
    pub(crate) detail: String,
}

impl RenewalError {
    pub(crate) fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

impl fmt::Display for RenewalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.detail)
    }
}

impl std::error::Error for RenewalError {}

fn is_valid_renewal_request_id(value: &str) -> bool {
    (RENEWAL_REQUEST_ID_MIN_LENGTH..=RENEWAL_REQUEST_ID_MAX_LENGTH).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn is_bounded_status_code(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .next()
            .map(|byte| byte.is_ascii_lowercase())
            .unwrap_or(false)
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'_'
        })
}

pub(crate) fn new_renewal_request_id() -> String {
    format!("renew-{}", crate::update::unique_token_hex())
}

pub(crate) fn compose_renewal_request(request_id: &str) -> Result<Vec<u8>, RenewalError> {
    if !is_valid_renewal_request_id(request_id) {
        return Err(RenewalError::new(
            "renewal_request_id_invalid",
            "renewal request id must be 16..=64 bounded characters",
        ));
    }
    let frame = format!(
        "{{\"schema\":\"{}\",\"protocolVersion\":1,\"requestId\":\"{}\"}}\n",
        RENEWAL_REQUEST_SCHEMA, request_id
    )
    .into_bytes();
    if frame.len() > MAX_RENEWAL_FRAME_BYTES {
        return Err(RenewalError::new(
            "renewal_request_oversize",
            "renewal request frame exceeds the frame bound",
        ));
    }
    crate::runtime_supervisor::validate_one_wire_document(&frame).map_err(|_| {
        RenewalError::new("renewal_request_invalid", "renewal request wire is invalid")
    })?;
    Ok(frame)
}

pub(crate) fn evaluate_renewal_response(
    request_id: &str,
    expected_origin: &str,
    frame: &[u8],
) -> Result<LaunchUrl, RenewalError> {
    if !is_valid_renewal_request_id(request_id) {
        return Err(RenewalError::new(
            "renewal_request_id_invalid",
            "renewal request id must be 16..=64 bounded characters",
        ));
    }
    if frame.len() > MAX_RENEWAL_FRAME_BYTES {
        return Err(RenewalError::new(
            "renewal_response_oversize",
            "renewal response frame exceeds the frame bound",
        ));
    }
    let text = crate::runtime_supervisor::validate_one_wire_document(frame).map_err(|_| {
        RenewalError::new(
            "renewal_response_invalid",
            "renewal response wire is invalid",
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(text);
    let entries = deserializer
        .deserialize_map(OrderedEntriesVisitor)
        .map_err(|_| {
            RenewalError::new(
                "renewal_response_invalid",
                "renewal response is not a JSON object",
            )
        })?;
    deserializer.end().map_err(|_| {
        RenewalError::new(
            "renewal_response_invalid",
            "renewal response has trailing data",
        )
    })?;
    if entries.len() != 5
        || entries[0].0 != "schema"
        || entries[1].0 != "protocolVersion"
        || entries[2].0 != "requestId"
        || entries[3].0 != "status"
    {
        return Err(RenewalError::new(
            "renewal_response_invalid",
            "renewal response does not have the exact field order",
        ));
    }
    if entries[0].1.as_str() != Some(RENEWAL_RESPONSE_SCHEMA) {
        return Err(RenewalError::new(
            "renewal_response_invalid",
            "renewal response schema is unsupported",
        ));
    }
    if entries[1].1.as_i64() != Some(1) {
        return Err(RenewalError::new(
            "renewal_response_invalid",
            "renewal response protocolVersion is unsupported",
        ));
    }
    if entries[2].1.as_str() != Some(request_id) {
        return Err(RenewalError::new(
            "renewal_response_mismatch",
            "renewal response requestId does not match the request",
        ));
    }
    match entries[3].1.as_str() {
        Some("refused") => {
            let code = entries[4]
                .1
                .as_str()
                .filter(|value| is_bounded_status_code(value))
                .unwrap_or("renewal_refused_unspecified");
            let code = if entries[4].0 != "code" {
                "renewal_response_invalid"
            } else {
                code
            };
            Err(RenewalError::new("renewal_refused", code))
        }
        Some("accepted") => {
            if entries[4].0 != "launchUrl" {
                return Err(RenewalError::new(
                    "renewal_response_invalid",
                    "accepted renewal response is missing launchUrl",
                ));
            }
            let entry = entries[4]
                .1
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= MAX_ENTRY_LENGTH)
                .ok_or_else(|| {
                    RenewalError::new(
                        "renewal_response_invalid",
                        "accepted renewal launchUrl is invalid",
                    )
                })?;
            let launch_url = parse_launch_url(entry).map_err(|_| {
                RenewalError::new(
                    "renewal_response_invalid",
                    "renewal launchUrl is not a strict loopback bootstrap entry",
                )
            })?;
            if launch_url.origin() != expected_origin {
                return Err(RenewalError::new(
                    "renewal_origin_mismatch",
                    "renewal launchUrl origin does not match the active loopback origin",
                ));
            }
            if launch_url.profile() != crate::bootstrap::COMPOSED_PROFILE {
                return Err(RenewalError::new(
                    "renewal_profile_mismatch",
                    "renewal launchUrl profile is not the composed profile",
                ));
            }
            Ok(launch_url)
        }
        _ => Err(RenewalError::new(
            "renewal_response_invalid",
            "renewal response status is invalid",
        )),
    }
}

pub(crate) fn renew_bootstrap_session(
    pipe_path: &str,
    expected_server_pid: u32,
    expected_origin: &str,
    request_id: &str,
    timeout: std::time::Duration,
) -> Result<crate::bootstrap::BootstrapSession, RenewalError> {
    let launch_url = request_renewal_bootstrap_token(
        pipe_path,
        expected_server_pid,
        expected_origin,
        request_id,
        timeout,
    )?;
    crate::bootstrap::BootstrapClient::no_proxy()
        .bootstrap(&launch_url)
        .map_err(|error| {
            RenewalError::new("renewal_bootstrap_failed", {
                let message = error.to_string();
                message.chars().take(256).collect::<String>()
            })
        })
}

struct OrderedEntriesVisitor;

impl<'de> Visitor<'de> for OrderedEntriesVisitor {
    type Value = Vec<(String, Value)>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a presentation handoff frame object")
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

#[cfg(windows)]
pub(crate) fn verify_pipe_client_is_child(
    pipe_handle: windows_sys::Win32::Foundation::HANDLE,
    expected_child_pid: u32,
) -> bool {
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;

    // SAFETY: Win32 pipe and session query calls receive an open pipe handle and valid output pointers; handles are borrowed for this call.
    unsafe {
        let mut client_pid = 0_u32;
        if GetNamedPipeClientProcessId(pipe_handle, &mut client_pid) == 0 {
            return false;
        }
        if client_pid != expected_child_pid {
            return false;
        }
        let mut client_session = 0_u32;
        if ProcessIdToSessionId(client_pid, &mut client_session) == 0 {
            return false;
        }
        let mut current_session = 0_u32;
        if ProcessIdToSessionId(GetCurrentProcessId(), &mut current_session) == 0 {
            return false;
        }
        client_session == current_session
    }
}

#[cfg(not(windows))]
pub(crate) fn verify_pipe_client_is_child(_pipe_handle: usize, _expected_child_pid: u32) -> bool {
    false
}

#[cfg(windows)]
pub(crate) fn verify_pipe_server_owner_is_current_user(
    pipe_handle: windows_sys::Win32::Foundation::HANDLE,
) -> bool {
    use std::ffi::c_void;
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows_sys::Win32::Security::{
        EqualSid, GetTokenInformation, OWNER_SECURITY_INFORMATION, TOKEN_OWNER, TOKEN_QUERY,
        TOKEN_USER, TokenOwner, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    use crate::raii::{LocalAllocGuard, OwnedHandle};

    if pipe_handle.is_null() {
        return false;
    }
    // SAFETY: Win32 token and security descriptor APIs receive valid open handles and buffers sized from GetTokenInformation's reported requirement.
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let token = OwnedHandle::new(token);
        let mut user_needed = 0_u32;
        let _ = GetTokenInformation(
            token.raw(),
            TokenUser,
            std::ptr::null_mut(),
            0,
            &mut user_needed,
        );
        if user_needed == 0 {
            return false;
        }
        let mut user_buffer = vec![0_u8; user_needed as usize];
        if GetTokenInformation(
            token.raw(),
            TokenUser,
            user_buffer.as_mut_ptr() as *mut c_void,
            user_needed,
            &mut user_needed,
        ) == 0
        {
            return false;
        }
        let user = &*(user_buffer.as_ptr() as *const TOKEN_USER);

        // Elevated tokens default new kernel object ownership to `TokenOwner` (for example
        // `BUILTIN\Administrators`) rather than `TokenUser`. Accept either SID from our token.
        let mut owner_needed = 0_u32;
        let _ = GetTokenInformation(
            token.raw(),
            TokenOwner,
            std::ptr::null_mut(),
            0,
            &mut owner_needed,
        );
        let mut owner_buffer = vec![0_u8; owner_needed as usize];
        let token_owner_sid = if owner_needed > 0
            && GetTokenInformation(
                token.raw(),
                TokenOwner,
                owner_buffer.as_mut_ptr() as *mut c_void,
                owner_needed,
                &mut owner_needed,
            ) != 0
        {
            (*(owner_buffer.as_ptr() as *const TOKEN_OWNER)).Owner
        } else {
            std::ptr::null_mut()
        };

        let mut owner = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let status = GetSecurityInfo(
            pipe_handle,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut descriptor,
        );
        let _descriptor = LocalAllocGuard::new(descriptor);
        status == 0
            && !owner.is_null()
            && (EqualSid(owner, user.User.Sid) != 0
                || (!token_owner_sid.is_null() && EqualSid(owner, token_owner_sid) != 0))
    }
}

#[cfg(windows)]
pub(crate) fn verify_pipe_server_is_child(
    pipe_handle: windows_sys::Win32::Foundation::HANDLE,
    expected_pid: u32,
) -> bool {
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;

    // SAFETY: Win32 pipe and session query calls receive an open pipe handle and valid output pointers.
    unsafe {
        let mut server_pid = 0_u32;
        if GetNamedPipeServerProcessId(pipe_handle, &mut server_pid) == 0 {
            return false;
        }
        if expected_pid == 0 || server_pid != expected_pid {
            return false;
        }
        let mut server_session = 0_u32;
        if ProcessIdToSessionId(server_pid, &mut server_session) == 0 {
            return false;
        }
        let mut current_session = 0_u32;
        if ProcessIdToSessionId(GetCurrentProcessId(), &mut current_session) == 0 {
            return false;
        }
        server_session == current_session
    }
}

#[cfg(windows)]
pub(crate) fn request_renewal_bootstrap_token(
    pipe_path: &str,
    expected_server_pid: u32,
    expected_origin: &str,
    request_id: &str,
    timeout: std::time::Duration,
) -> Result<LaunchUrl, RenewalError> {
    use std::ptr::null_mut;
    use std::time::Instant;

    use windows_sys::Win32::Foundation::{
        ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND, ERROR_IO_PENDING, ERROR_PIPE_BUSY,
        ERROR_PIPE_CONNECTED, GetLastError, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_OVERLAPPED, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING, ReadFile, WriteFile,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};

    use crate::raii::OwnedHandle;

    if !crate::instance::is_valid_control_pipe_path(pipe_path) {
        return Err(RenewalError::new(
            "renewal_invalid_pipe_path",
            "renewal control pipe path is not a strict local named pipe",
        ));
    }
    if expected_origin.is_empty() || expected_server_pid == 0 {
        return Err(RenewalError::new(
            "renewal_context_invalid",
            "renewal context requires an active loopback origin and spawned host pid",
        ));
    }
    let request = compose_renewal_request(request_id)?;
    if timeout.is_zero() {
        return Err(RenewalError::new(
            "renewal_timeout",
            "renewal timeout must be positive",
        ));
    }
    let deadline = Instant::now() + timeout;
    let remaining_ms = |deadline: Instant| -> u32 {
        let now = Instant::now();
        if now >= deadline {
            0
        } else {
            u32::try_from(deadline.duration_since(now).as_millis()).unwrap_or(u32::MAX)
        }
    };
    let wide: Vec<u16> = pipe_path.encode_utf16().chain(std::iter::once(0)).collect();
    let pipe_handle: OwnedHandle = loop {
        // SAFETY: CreateFileW receives a NUL-terminated pipe path and its returned handle is checked before being stored in OwnedHandle.
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_GENERIC_READ | FILE_GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED,
                null_mut(),
            )
        };
        if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
            break OwnedHandle::new(handle);
        }
        // SAFETY: GetLastError reads the calling thread's error immediately after CreateFileW failed.
        let error = unsafe { GetLastError() };
        if error == ERROR_PIPE_BUSY {
            let wait = remaining_ms(deadline);
            // SAFETY: WaitNamedPipeW receives a NUL-terminated pipe path and a bounded millisecond timeout.
            if wait == 0 || unsafe { WaitNamedPipeW(wide.as_ptr(), wait) } == 0 {
                return Err(RenewalError::new(
                    "renewal_timeout",
                    "renewal control pipe did not become ready inside the timeout",
                ));
            }
            continue;
        }
        if error == ERROR_FILE_NOT_FOUND || error == ERROR_PIPE_CONNECTED {
            return Err(RenewalError::new(
                "renewal_pipe_unavailable",
                "renewal control pipe is not available",
            ));
        }
        return Err(RenewalError::new(
            "renewal_connect_failed",
            format!("renewal control pipe connect failed with error {error}"),
        ));
    };
    // SAFETY: CreateEventW is called with null security and name pointers; the returned handle is checked and guarded.
    let event = OwnedHandle::new(unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) });
    if event.raw().is_null() {
        return Err(RenewalError::new(
            "renewal_connect_failed",
            "renewal wait event could not be created",
        ));
    }
    if !verify_pipe_server_is_child(pipe_handle.raw(), expected_server_pid) {
        return Err(RenewalError::new(
            "renewal_server_identity_mismatch",
            "renewal control pipe server is not the active spawned host process",
        ));
    }
    if !verify_pipe_server_owner_is_current_user(pipe_handle.raw()) {
        return Err(RenewalError::new(
            "renewal_server_owner_mismatch",
            "renewal control pipe server is not owned by the current user",
        ));
    }

    let wait_overlapped = |overlapped: &mut OVERLAPPED,
                           deadline: Instant|
     -> Result<u32, RenewalError> {
        let wait = remaining_ms(deadline);
        if wait == 0 {
            // SAFETY: CancelIoEx cancels the pending overlapped operation using the open handle and live OVERLAPPED pointer.
            unsafe {
                let _ = CancelIoEx(pipe_handle.raw(), overlapped as *const _);
            }
            return Err(RenewalError::new(
                "renewal_timeout",
                "renewal control pipe operation timed out",
            ));
        }
        // SAFETY: WaitForSingleObject waits on an owned event handle that remains alive in this scope.
        let waited = unsafe { WaitForSingleObject(event.raw(), wait) };
        if waited == WAIT_TIMEOUT || waited != WAIT_OBJECT_0 {
            // SAFETY: CancelIoEx cancels the pending overlapped operation using the open handle and live OVERLAPPED pointer.
            unsafe {
                let _ = CancelIoEx(pipe_handle.raw(), overlapped as *const _);
            }
            return Err(RenewalError::new(
                "renewal_timeout",
                "renewal control pipe operation timed out",
            ));
        }
        let mut transferred = 0_u32;
        // SAFETY: GetOverlappedResult reads the completed overlapped operation on the open handle into a valid output pointer.
        let ok = unsafe { GetOverlappedResult(pipe_handle.raw(), overlapped, &mut transferred, 0) };
        if ok == 0 {
            let error = std::io::Error::last_os_error();
            let code = error.raw_os_error().map(|value| value.cast_unsigned());
            if code == Some(ERROR_BROKEN_PIPE) || code == Some(ERROR_PIPE_CONNECTED) {
                return Ok(0);
            }
            return Err(RenewalError::new(
                "renewal_io_failed",
                "renewal control pipe overlapped operation failed",
            ));
        }
        Ok(transferred)
    };

    let mut offset = 0_usize;
    while offset < request.len() {
        // SAFETY: ResetEvent receives the event handle owned by OwnedHandle.
        unsafe {
            ResetEvent(event.raw());
        }
        // SAFETY: OVERLAPPED is a C struct of plain integers and pointers for which all-zero is a valid initialized value.
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event.raw();
        let mut written = 0_u32;
        let write_len = u32::try_from(request.len() - offset).map_err(|_| {
            RenewalError::new(
                "renewal_io_failed",
                "renewal request frame is larger than a single Win32 write",
            )
        })?;
        // SAFETY: WriteFile uses the guarded pipe handle, a bounded request slice, and initialized OVERLAPPED and output buffers.
        let ok = unsafe {
            WriteFile(
                pipe_handle.raw(),
                request[offset..].as_ptr(),
                write_len,
                &mut written,
                &mut overlapped,
            )
        };
        let wrote = if ok != 0 {
            written
        } else {
            let error = std::io::Error::last_os_error();
            let code = error.raw_os_error().map(|value| value.cast_unsigned());
            if code == Some(ERROR_IO_PENDING) {
                wait_overlapped(&mut overlapped, deadline)?
            } else {
                return Err(RenewalError::new(
                    "renewal_io_failed",
                    "renewal request write failed",
                ));
            }
        };
        if wrote == 0 {
            return Err(RenewalError::new(
                "renewal_io_failed",
                "renewal request write made no progress",
            ));
        }
        offset += wrote as usize;
    }

    let mut frame = Vec::new();
    let mut chunk = [0_u8; 512];
    loop {
        if Instant::now() >= deadline {
            return Err(RenewalError::new(
                "renewal_timeout",
                "renewal response deadline elapsed",
            ));
        }
        let want = u32::try_from((MAX_RENEWAL_FRAME_BYTES + 1 - frame.len()).min(chunk.len()))
            .unwrap_or(0);
        // SAFETY: ResetEvent receives the event handle owned by OwnedHandle.
        unsafe {
            ResetEvent(event.raw());
        }
        // SAFETY: OVERLAPPED is a C struct of plain integers and pointers for which all-zero is a valid initialized value.
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event.raw();
        let mut read = 0_u32;
        // SAFETY: ReadFile uses the guarded pipe handle, a bounded chunk buffer, and initialized OVERLAPPED and output buffers.
        let ok = unsafe {
            ReadFile(
                pipe_handle.raw(),
                chunk.as_mut_ptr(),
                want,
                &mut read,
                &mut overlapped,
            )
        };
        let got = if ok != 0 {
            read
        } else {
            let error = std::io::Error::last_os_error();
            let code = error.raw_os_error().map(|value| value.cast_unsigned());
            if code == Some(ERROR_IO_PENDING) {
                wait_overlapped(&mut overlapped, deadline)?
            } else if code == Some(ERROR_BROKEN_PIPE) {
                0
            } else {
                return Err(RenewalError::new(
                    "renewal_io_failed",
                    "renewal response read failed",
                ));
            }
        };
        if got == 0 {
            break;
        }
        frame.extend_from_slice(&chunk[..got as usize]);
        if frame.len() > MAX_RENEWAL_FRAME_BYTES {
            return Err(RenewalError::new(
                "renewal_response_oversize",
                "renewal response frame exceeds the frame bound",
            ));
        }
        if frame.contains(&b'\n') {
            break;
        }
    }
    if frame.is_empty() {
        return Err(RenewalError::new(
            "renewal_response_invalid",
            "renewal response frame is empty",
        ));
    }
    evaluate_renewal_response(request_id, expected_origin, &frame)
}

#[cfg(not(windows))]
pub(crate) fn request_renewal_bootstrap_token(
    _pipe_path: &str,
    _expected_server_pid: u32,
    _expected_origin: &str,
    _request_id: &str,
    _timeout: std::time::Duration,
) -> Result<LaunchUrl, RenewalError> {
    Err(RenewalError::new(
        "renewal_unsupported",
        "named pipe renewal is only supported on Windows",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOOTSTRAP_ID: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const ENTRY: &str = "http://127.0.0.1:41234/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789";

    fn frame(schema: &str, protocol: &str, bootstrap_id: &str, entry: &str) -> Vec<u8> {
        format!(
            "{{\"schema\":\"{schema}\",\"protocolVersion\":{protocol},\"bootstrapId\":\"{bootstrap_id}\",\"launchUrl\":\"{entry}\"}}\n"
        )
        .into_bytes()
    }

    #[test]
    fn valid_frame_is_accepted_with_the_clean_launch_url() {
        let outcome = evaluate_frame(BOOTSTRAP_ID, &frame(FRAME_SCHEMA, "1", BOOTSTRAP_ID, ENTRY));
        assert_eq!(outcome.category, OUTCOME_ACCEPTED);
        let launch_url = outcome.launch_url.expect("accepted URL");
        assert_eq!(launch_url.port(), 41234);
        assert_eq!(launch_url.profile(), "composed-reference-game");
        assert_eq!(
            launch_url.clean_url(),
            "http://127.0.0.1:41234/#profile=composed-reference-game"
        );
        assert!(!launch_url.clean_url().contains("test-bootstrap-token"));
    }

    #[test]
    fn frame_rejects_wrong_schema_version_and_bootstrap_id() {
        assert_eq!(
            validate_frame(
                BOOTSTRAP_ID,
                &frame(
                    "gamebuddy-desktop-presentation-handoff/v2",
                    "1",
                    BOOTSTRAP_ID,
                    ENTRY
                )
            ),
            Err(FrameRejection::SchemaMismatch)
        );
        assert_eq!(
            validate_frame(
                BOOTSTRAP_ID,
                &frame(
                    "gamebuddy-desktop-host-bootstrap/v1",
                    "1",
                    BOOTSTRAP_ID,
                    ENTRY
                )
            ),
            Err(FrameRejection::SchemaMismatch)
        );
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &frame(FRAME_SCHEMA, "2", BOOTSTRAP_ID, ENTRY)),
            Err(FrameRejection::ProtocolVersionUnsupported)
        );
        assert_eq!(
            validate_frame(
                BOOTSTRAP_ID,
                &frame(FRAME_SCHEMA, "\"1\"", BOOTSTRAP_ID, ENTRY)
            ),
            Err(FrameRejection::ProtocolVersionUnsupported)
        );
        let other_id = "a".repeat(64);
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &frame(FRAME_SCHEMA, "1", &other_id, ENTRY)),
            Err(FrameRejection::BootstrapIdMismatch)
        );
    }

    #[test]
    fn frame_rejects_extra_missing_and_reordered_keys() {
        let extra = format!(
            "{{\"schema\":\"{FRAME_SCHEMA}\",\"protocolVersion\":1,\"bootstrapId\":\"{BOOTSTRAP_ID}\",\"launchUrl\":\"{ENTRY}\",\"root\":\"C:\\\\data\"}}\n"
        );
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, extra.as_bytes()),
            Err(FrameRejection::WrongShape)
        );

        let reordered = format!(
            "{{\"protocolVersion\":1,\"schema\":\"{FRAME_SCHEMA}\",\"bootstrapId\":\"{BOOTSTRAP_ID}\",\"launchUrl\":\"{ENTRY}\"}}\n"
        );
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, reordered.as_bytes()),
            Err(FrameRejection::WrongShape)
        );

        let missing = format!(
            "{{\"schema\":\"{FRAME_SCHEMA}\",\"protocolVersion\":1,\"bootstrapId\":\"{BOOTSTRAP_ID}\"}}\n"
        );
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, missing.as_bytes()),
            Err(FrameRejection::WrongShape)
        );

        let duplicate = format!(
            "{{\"schema\":\"{FRAME_SCHEMA}\",\"schema\":\"{FRAME_SCHEMA}\",\"bootstrapId\":\"{BOOTSTRAP_ID}\",\"launchUrl\":\"{ENTRY}\"}}\n"
        );
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, duplicate.as_bytes()),
            Err(FrameRejection::WrongShape)
        );
    }

    #[test]
    fn frame_rejects_entries_that_are_not_strict_loopback_origins() {
        let rejected = [
            "http://example.com/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "https://127.0.0.1:41234/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "http://127.0.0.1/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "http://127.0.0.1:80/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "http://user@127.0.0.1:41234/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "http://127.0.0.1:41234/path#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            "http://127.0.0.1:41234/?q=1#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
        ];
        for entry in rejected {
            assert_eq!(
                validate_frame(BOOTSTRAP_ID, &frame(FRAME_SCHEMA, "1", BOOTSTRAP_ID, entry)),
                Err(FrameRejection::InvalidLaunchUrl),
                "entry must be rejected: {entry}"
            );
        }
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &frame(FRAME_SCHEMA, "1", BOOTSTRAP_ID, "")),
            Err(FrameRejection::EntryInvalid)
        );
    }

    #[test]
    fn frame_wire_bounds_reject_bom_cr_nul_and_oversize() {
        let valid = frame(FRAME_SCHEMA, "1", BOOTSTRAP_ID, ENTRY);
        let mut no_lf = valid.clone();
        no_lf.pop();
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &no_lf),
            Err(FrameRejection::MissingTerminator)
        );

        let mut embedded_lf = valid.clone();
        embedded_lf.insert(1, b'\n');
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &embedded_lf),
            Err(FrameRejection::EmbeddedLf)
        );

        let mut cr = valid.clone();
        cr.insert(1, b'\r');
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &cr),
            Err(FrameRejection::ControlCharacter)
        );

        let mut nul = valid.clone();
        nul.insert(1, 0);
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &nul),
            Err(FrameRejection::ControlCharacter)
        );

        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(&valid);
        assert_eq!(validate_frame(BOOTSTRAP_ID, &bom), Err(FrameRejection::Bom));

        let mut oversize = valid.clone();
        while oversize.len() <= MAX_FRAME_BYTES {
            oversize.insert(1, b' ');
        }
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &oversize),
            Err(FrameRejection::FrameSize)
        );

        let too_small = b"\n".to_vec();
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, &too_small),
            Err(FrameRejection::FrameSize)
        );
    }

    #[test]
    fn frame_rejects_invalid_json_and_trailing_junk() {
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, b"{not json}\n"),
            Err(FrameRejection::InvalidJson)
        );
        let valid = String::from_utf8(frame(FRAME_SCHEMA, "1", BOOTSTRAP_ID, ENTRY)).unwrap();
        let trailing = format!("{} trailing\n", valid.trim_end());
        assert_eq!(
            validate_frame(BOOTSTRAP_ID, trailing.as_bytes()),
            Err(FrameRejection::InvalidJson)
        );
    }

    #[test]
    fn outcome_categories_are_fixed_tokens() {
        assert_eq!(OUTCOME_ABSENT, "presentation_entry_absent");
        assert_eq!(OUTCOME_CLIENT_REFUSED, "presentation_entry_client_refused");
        assert_eq!(OUTCOME_ACCEPTED, "presentation_entry_accepted");
        assert_eq!(OUTCOME_FRAME_REFUSED, "presentation_entry_frame_refused");
    }

    #[test]
    fn pipe_names_are_derived_from_a_strict_64_hex_bootstrap_id() {
        assert!(is_valid_bootstrap_id(BOOTSTRAP_ID));
        assert!(is_valid_bootstrap_id(&"A".repeat(64)));
        assert!(!is_valid_bootstrap_id(&"g".repeat(64)));
        assert!(!is_valid_bootstrap_id(&"a".repeat(63)));
        assert_eq!(
            pipe_name(BOOTSTRAP_ID).unwrap(),
            format!("{PIPE_NAME_PREFIX}{BOOTSTRAP_ID}")
        );
        assert_eq!(
            pipe_path(BOOTSTRAP_ID).unwrap(),
            format!(r"\\.\pipe\{PIPE_NAME_PREFIX}{BOOTSTRAP_ID}")
        );
        assert_eq!(pipe_name("short"), Err(HandoffError::InvalidBootstrapId));
        assert_eq!(
            pipe_path(&"a".repeat(63)),
            Err(HandoffError::InvalidBootstrapId)
        );
    }

    #[cfg(windows)]
    #[test]
    fn pipe_client_pid_helper_requires_the_exact_child_pid_in_the_same_session() {
        use std::sync::mpsc;
        use std::thread;

        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ, FILE_SHARE_WRITE,
            OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
        };
        use windows_sys::Win32::System::Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcessId;

        fn wide(value: &str) -> Vec<u16> {
            value.encode_utf16().chain(std::iter::once(0)).collect()
        }

        let name = format!(
            r"\\.\pipe\GameBuddy.Handoff.Test.{}.{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let wide_name = wide(&name);
        // SAFETY: CreateNamedPipeW receives a NUL-terminated unique test pipe name and standard duplex options.
        let server = unsafe {
            CreateNamedPipeW(
                wide_name.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                4_096,
                4_096,
                0,
                std::ptr::null(),
            )
        };
        assert!(
            !server.is_null() && server != INVALID_HANDLE_VALUE,
            "create named pipe"
        );

        let (ready_tx, ready_rx) = mpsc::channel::<bool>();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let client_name = wide_name.clone();
        let client_thread = thread::spawn(move || {
            // SAFETY: CreateFileW receives the NUL-terminated test pipe path and returns a checked handle.
            let handle: HANDLE = unsafe {
                CreateFileW(
                    client_name.as_ptr(),
                    FILE_GENERIC_READ | FILE_GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                )
            };
            let opened = !handle.is_null() && handle != INVALID_HANDLE_VALUE;
            let _ = ready_tx.send(opened);
            let _ = release_rx.recv();
            // SAFETY: CloseHandle closes the client test handle created by CreateFileW.
            unsafe {
                let _ = CloseHandle(handle);
            }
        });

        // SAFETY: ConnectNamedPipe uses the test pipe handle created in this scope with a null OVERLAPPED pointer.
        unsafe {
            let _ = ConnectNamedPipe(server, std::ptr::null_mut());
        }
        assert!(ready_rx.recv().expect("client open result"));
        // SAFETY: GetCurrentProcessId reads the current test process id and takes no pointers.
        let current_pid = unsafe { GetCurrentProcessId() };
        let child_pid = if current_pid == 4 { 8 } else { 4 };
        assert!(verify_pipe_client_is_child(server, current_pid));
        assert!(!verify_pipe_client_is_child(server, child_pid));
        let _ = release_tx.send(());
        client_thread.join().expect("client thread join");
        // SAFETY: CloseHandle closes the server test pipe handle created by CreateNamedPipeW.
        unsafe {
            let _ = CloseHandle(server);
        }
    }

    fn renewal_response_frame(
        request_id: &str,
        status: &str,
        tail_key: &str,
        tail: &str,
    ) -> Vec<u8> {
        format!(
            "{{\"schema\":\"{RENEWAL_RESPONSE_SCHEMA}\",\"protocolVersion\":1,\"requestId\":\"{request_id}\",\"status\":\"{status}\",\"{tail_key}\":\"{tail}\"}}\n"
        )
        .into_bytes()
    }

    #[test]
    fn renewal_frames_require_exact_loopback_entry_and_named_refusal() {
        let request_id = "renew-0123456789abcdef0123456789abcdef";
        let request = compose_renewal_request(request_id).expect("renewal request");
        assert_eq!(
            String::from_utf8(request).unwrap(),
            format!(
                "{{\"schema\":\"{RENEWAL_REQUEST_SCHEMA}\",\"protocolVersion\":1,\"requestId\":\"{request_id}\"}}\n"
            )
        );
        assert_eq!(
            compose_renewal_request("short").unwrap_err().code,
            "renewal_request_id_invalid"
        );
        assert_eq!(
            compose_renewal_request("bad id with spaces")
                .unwrap_err()
                .code,
            "renewal_request_id_invalid"
        );
        let origin = "http://127.0.0.1:41234";
        let entry = "http://127.0.0.1:41234/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789";
        let accepted = renewal_response_frame(request_id, "accepted", "launchUrl", entry);
        let launch_url = evaluate_renewal_response(request_id, origin, &accepted)
            .expect("accepted renewal response");
        assert_eq!(launch_url.origin(), origin);
        assert_eq!(launch_url.profile(), crate::bootstrap::COMPOSED_PROFILE);

        let refused = renewal_response_frame(request_id, "refused", "code", "host_refused");
        let error = evaluate_renewal_response(request_id, origin, &refused).unwrap_err();
        assert_eq!(error.code, "renewal_refused");
        assert_eq!(error.detail, "host_refused");

        for malformed in [
            renewal_response_frame("renew-other", "accepted", "launchUrl", entry),
            renewal_response_frame(
                request_id,
                "accepted",
                "launchUrl",
                "http://127.0.0.1:41235/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            ),
            renewal_response_frame(
                request_id,
                "accepted",
                "launchUrl",
                "http://example.com/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789",
            ),
            renewal_response_frame(
                request_id,
                "accepted",
                "launchUrl",
                "http://127.0.0.1:41234/#profile=other&boot=test-bootstrap-token-0123456789",
            ),
            renewal_response_frame(request_id, "accepted", "wrongKey", entry),
            renewal_response_frame(request_id, "refused", "code", "Bad Code"),
            b"not json\n".to_vec(),
            b"{\"schema\":\"wrong\"}\n".to_vec(),
        ] {
            assert!(
                evaluate_renewal_response(request_id, origin, &malformed).is_err(),
                "malformed renewal response must be rejected: {}",
                String::from_utf8_lossy(&malformed)
            );
        }
        let mut oversized = accepted.clone();
        while oversized.len() <= MAX_RENEWAL_FRAME_BYTES {
            oversized.insert(1, b' ');
        }
        assert_eq!(
            evaluate_renewal_response(request_id, origin, &oversized)
                .unwrap_err()
                .code,
            "renewal_response_oversize"
        );
    }

    #[cfg(windows)]
    #[test]
    fn renewal_pipe_client_reports_refusal_timeout_and_server_identity_mismatch() {
        use std::thread;
        use std::time::Duration;

        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{PIPE_ACCESS_DUPLEX, ReadFile, WriteFile};
        use windows_sys::Win32::System::Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcessId;

        fn wide(value: &str) -> Vec<u16> {
            value.encode_utf16().chain(std::iter::once(0)).collect()
        }

        fn spawn_server(
            mode: &'static str,
            request_id: &'static str,
        ) -> (String, thread::JoinHandle<()>) {
            let name = format!(
                r"\\.\pipe\GameBuddy.Renewal.Test.{}.{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let wide_name = wide(&name);
            // SAFETY: CreateNamedPipeW receives a NUL-terminated unique test renewal pipe name and standard duplex options.
            let server = unsafe {
                CreateNamedPipeW(
                    wide_name.as_ptr(),
                    PIPE_ACCESS_DUPLEX,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                    1,
                    4_096,
                    4_096,
                    0,
                    std::ptr::null(),
                )
            };
            assert!(
                !server.is_null() && server != INVALID_HANDLE_VALUE,
                "create mock renewal pipe"
            );
            let server_raw = server as usize;
            let handle = thread::spawn(move || {
                let server = server_raw as windows_sys::Win32::Foundation::HANDLE;
                // SAFETY: ConnectNamedPipe uses the mock renewal server handle created in this scope with a null OVERLAPPED pointer.
                let _ = unsafe { ConnectNamedPipe(server, std::ptr::null_mut()) };
                let mut buffer = [0_u8; 512];
                let mut read = 0_u32;
                // SAFETY: ReadFile reads into the bounded test buffer from the mock renewal server handle.
                let _ = unsafe {
                    ReadFile(
                        server,
                        buffer.as_mut_ptr(),
                        u32::try_from(buffer.len()).unwrap_or(0),
                        &mut read,
                        std::ptr::null_mut(),
                    )
                };
                if mode == "refused" {
                    let response =
                        renewal_response_frame(request_id, "refused", "code", "host_refused");
                    let mut written = 0_u32;
                    // SAFETY: WriteFile writes the bounded test refusal frame to the mock renewal server handle.
                    let _ = unsafe {
                        WriteFile(
                            server,
                            response.as_ptr(),
                            u32::try_from(response.len()).unwrap_or(0),
                            &mut written,
                            std::ptr::null_mut(),
                        )
                    };
                } else if mode == "timeout" {
                    thread::sleep(Duration::from_millis(400));
                }
                // SAFETY: CloseHandle closes the mock renewal server handle created in this scope.
                unsafe {
                    let _ = CloseHandle(server);
                }
            });
            (name, handle)
        }

        // SAFETY: GetCurrentProcessId reads the current test process id and takes no pointers.
        let current_pid = unsafe { GetCurrentProcessId() };
        let request_id = "renew-0123456789abcdef0123456789abcdef";
        let origin = "http://127.0.0.1:41234";

        let (name, server) = spawn_server("refused", request_id);
        let error = request_renewal_bootstrap_token(
            &name,
            current_pid,
            origin,
            request_id,
            Duration::from_secs(2),
        )
        .expect_err("refused renewal must fail closed");
        assert_eq!(error.code, "renewal_refused");
        assert_eq!(error.detail, "host_refused");
        server.join().expect("refused server join");

        let (name, server) = spawn_server("timeout", request_id);
        let error = request_renewal_bootstrap_token(
            &name,
            current_pid,
            origin,
            request_id,
            Duration::from_millis(150),
        )
        .expect_err("stalled renewal must time out");
        assert_eq!(error.code, "renewal_timeout");
        server.join().expect("timeout server join");

        let (name, server) = spawn_server("refused", request_id);
        let wrong_pid = if current_pid == 4 { 8 } else { current_pid + 1 };
        let error = request_renewal_bootstrap_token(
            &name,
            wrong_pid,
            origin,
            request_id,
            Duration::from_secs(2),
        )
        .expect_err("wrong server pid must fail closed");
        assert_eq!(error.code, "renewal_server_identity_mismatch");
        server.join().expect("identity server join");

        let error = request_renewal_bootstrap_token(
            r"\\server\pipe\GameBuddy.Desktop.Handoff.v1.test",
            current_pid,
            origin,
            request_id,
            Duration::from_secs(1),
        )
        .expect_err("non-local pipe path must fail closed");
        assert_eq!(error.code, "renewal_invalid_pipe_path");
        assert!(!verify_pipe_server_owner_is_current_user(
            std::ptr::null_mut()
        ));
    }
}
