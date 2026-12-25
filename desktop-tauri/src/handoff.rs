#![cfg_attr(not(test), allow(dead_code))]

use crate::bootstrap::{parse_launch_url, LaunchUrl};
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;
use std::fmt;

pub const PIPE_NAME_PREFIX: &str = "GameBuddy.DesktopPresentationHandoff.";
pub const FRAME_SCHEMA: &str = "gamebuddy-desktop-presentation-handoff/v1";
pub const MAX_FRAME_BYTES: usize = 2_048;
pub const MAX_ENTRY_LENGTH: usize = 1_024;

pub const OUTCOME_ACCEPTED: &str = "presentation_entry_accepted";
pub const OUTCOME_ABSENT: &str = "presentation_entry_absent";
pub const OUTCOME_CLIENT_REFUSED: &str = "presentation_entry_client_refused";
pub const OUTCOME_FRAME_REFUSED: &str = "presentation_entry_frame_refused";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandoffError {
    InvalidBootstrapId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameRejection {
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
    pub fn category(self) -> &'static str {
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
pub struct HandoffOutcome {
    pub launch_url: Option<LaunchUrl>,
    pub category: &'static str,
}

pub fn is_valid_bootstrap_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub fn pipe_name(bootstrap_id: &str) -> Result<String, HandoffError> {
    if !is_valid_bootstrap_id(bootstrap_id) {
        return Err(HandoffError::InvalidBootstrapId);
    }
    Ok(format!("{PIPE_NAME_PREFIX}{bootstrap_id}"))
}

pub fn pipe_path(bootstrap_id: &str) -> Result<String, HandoffError> {
    Ok(format!(r"\\.\pipe\{}", pipe_name(bootstrap_id)?))
}

pub fn validate_frame(bootstrap_id: &str, frame: &[u8]) -> Result<LaunchUrl, FrameRejection> {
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

pub fn evaluate_frame(bootstrap_id: &str, frame: &[u8]) -> HandoffOutcome {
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
pub fn verify_pipe_client_is_child(
    pipe_handle: windows_sys::Win32::Foundation::HANDLE,
    expected_child_pid: u32,
) -> bool {
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;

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
pub fn verify_pipe_client_is_child(_pipe_handle: usize, _expected_child_pid: u32) -> bool {
    false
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
            unsafe {
                let _ = CloseHandle(handle);
            }
        });

        unsafe {
            let _ = ConnectNamedPipe(server, std::ptr::null_mut());
        }
        assert!(ready_rx.recv().expect("client open result"));
        let current_pid = unsafe { GetCurrentProcessId() };
        let child_pid = if current_pid == 4 { 8 } else { 4 };
        assert!(verify_pipe_client_is_child(server, current_pid));
        assert!(!verify_pipe_client_is_child(server, child_pid));
        let _ = release_tx.send(());
        client_thread.join().expect("client thread join");
        unsafe {
            let _ = CloseHandle(server);
        }
    }
}
