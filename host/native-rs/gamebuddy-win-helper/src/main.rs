#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod af_unix_fixture;
mod broker;
mod control_pipe;
mod job_runner;
mod json;
mod reclaimer;
mod reparse_inspector;
mod voice_capture;
mod voice_playback;
mod win;

use std::ffi::{OsStr, OsString, c_void};
use std::os::windows::ffi::OsStrExt;
use std::ptr;

const SCHEMA: &str = "gamebuddy-win-helper/v1";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const TARGET: &str = "x86_64-pc-windows-msvc";
const COMMANDS: &[&str] = &[
    "version",
    "inspect-reparse",
    "verify-pid",
    "find-port-owner",
    "lock-probe",
    "ensure-owner",
    "run-in-job",
    "pick-folder",
    "mutex-broker",
    "control-pipe",
    "reclaim-stale-lock",
    "af-unix-fixture",
    "job-runner",
    "reparse-inspector",
    "voice-capture",
    "voice-playback",
];

const ERROR_ACCESS_DENIED: u32 = 5;
const ERROR_FILE_NOT_FOUND: u32 = 2;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const ERROR_INVALID_PARAMETER: u32 = 87;
const ERROR_LOCK_VIOLATION: u32 = 33;
const ERROR_NO_DATA: u32 = 232;
const ERROR_PATH_NOT_FOUND: u32 = 3;
const ERROR_SHARING_VIOLATION: u32 = 32;
const ERROR_NOT_FOUND: u32 = 1168;

const REPARSE_BUFFER_BYTES: usize = 16 * 1024;

#[derive(Debug)]
struct CliError {
    code: &'static str,
    detail: String,
}

impl CliError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
}

struct OwnedHandle(win::Handle);

impl OwnedHandle {
    fn from_raw(handle: win::Handle) -> Option<Self> {
        if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
            None
        } else {
            Some(Self(handle))
        }
    }

    fn raw(&self) -> win::Handle {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        // SAFETY: OwnedHandle is only constructed from a valid non-null, non-INVALID_HANDLE_VALUE handle that it owns.
        unsafe {
            win::close_handle(self.0);
        }
    }
}

struct ParsedArgs {
    flags: Vec<(String, OsString)>,
    bool_flags: Vec<String>,
}

impl ParsedArgs {
    fn parse(args: &[OsString], allowed: &[&str]) -> Result<Self, CliError> {
        Self::parse_with_bool_flags(args, allowed, &[])
    }

    fn parse_with_bool_flags(
        args: &[OsString],
        allowed: &[&str],
        bool_allowed: &[&str],
    ) -> Result<Self, CliError> {
        let mut flags: Vec<(String, OsString)> = Vec::new();
        let mut bool_flags: Vec<String> = Vec::new();
        let mut index = 0;
        while index < args.len() {
            let raw = args[index].to_string_lossy();
            if !raw.starts_with("--") || raw.len() == 2 {
                return Err(CliError::new(
                    "invalid_arguments",
                    format!("unexpected argument: {}", raw),
                ));
            }
            let name = raw[2..].to_string();
            if bool_allowed.contains(&name.as_str()) {
                if bool_flags.iter().any(|existing| existing == &name) {
                    return Err(CliError::new(
                        "invalid_arguments",
                        format!("duplicate option: --{}", name),
                    ));
                }
                bool_flags.push(name);
                index += 1;
                continue;
            }
            if !allowed.contains(&name.as_str()) {
                return Err(CliError::new(
                    "invalid_arguments",
                    format!("unknown option: --{}", name),
                ));
            }
            if flags.iter().any(|(existing, _)| existing == &name) {
                return Err(CliError::new(
                    "invalid_arguments",
                    format!("duplicate option: --{}", name),
                ));
            }
            if index + 1 >= args.len() {
                return Err(CliError::new(
                    "invalid_arguments",
                    format!("missing value for --{}", name),
                ));
            }
            flags.push((name, args[index + 1].clone()));
            index += 2;
        }
        Ok(Self { flags, bool_flags })
    }

    fn get(&self, name: &str) -> Option<&OsString> {
        self.flags
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    }

    fn has_flag(&self, name: &str) -> bool {
        self.bool_flags.iter().any(|existing| existing == name)
    }

    fn require(&self, name: &str) -> Result<&OsStr, CliError> {
        self.get(name).map(OsString::as_os_str).ok_or_else(|| {
            CliError::new(
                "invalid_arguments",
                format!("missing required option: --{}", name),
            )
        })
    }

    fn require_u32(&self, name: &str) -> Result<u32, CliError> {
        let raw = self.require(name)?;
        let text = raw.to_str().ok_or_else(|| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} must be valid UTF-8", name),
            )
        })?;
        text.parse::<u32>().map_err(|_| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} requires a u32 value", name),
            )
        })
    }

    fn require_u16(&self, name: &str) -> Result<u16, CliError> {
        let raw = self.require(name)?;
        let text = raw.to_str().ok_or_else(|| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} must be valid UTF-8", name),
            )
        })?;
        text.parse::<u16>().map_err(|_| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} requires a u16 value", name),
            )
        })
    }

    fn optional_u64(&self, name: &str) -> Result<Option<u64>, CliError> {
        let Some(raw) = self.get(name) else {
            return Ok(None);
        };
        let text = raw.to_str().ok_or_else(|| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} must be valid UTF-8", name),
            )
        })?;
        text.parse::<u64>().map(Some).map_err(|_| {
            CliError::new(
                "invalid_arguments",
                format!("option --{} requires a u64 value", name),
            )
        })
    }
}

fn json_string(value: &str) -> String {
    let mut output = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            '\u{08}' => output.push_str("\\b"),
            '\u{0C}' => output.push_str("\\f"),
            ch if (ch as u32) < 0x20 => {
                output.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => output.push(ch),
        }
    }
    output.push('"');
    output
}

fn error_json(error: &CliError) -> String {
    format!(
        "{{ \"ok\": false, \"error\": {}, \"detail\": {} }}",
        json_string(error.code),
        json_string(&error.detail)
    )
}

fn to_wide(value: &OsStr) -> Vec<u16> {
    let mut wide: Vec<u16> = value.encode_wide().collect();
    wide.push(0);
    wide
}

fn map_path_error(win32_error: u32, context: &str) -> CliError {
    match win32_error {
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => {
            CliError::new("path_not_found", format!("{}: path not found", context))
        }
        ERROR_ACCESS_DENIED => {
            CliError::new("access_denied", format!("{}: access denied", context))
        }
        code => CliError::new("path_error", format!("{}: win32 error {}", context, code)),
    }
}

fn map_access_error(win32_error: u32, context: &str) -> CliError {
    match win32_error {
        ERROR_ACCESS_DENIED => {
            CliError::new("access_denied", format!("{}: access denied", context))
        }
        code => CliError::new(
            "process_error",
            format!("{}: win32 error {}", context, code),
        ),
    }
}

fn classify_reparse_tag(tag: u32) -> &'static str {
    match tag {
        win::IO_REPARSE_TAG_SYMLINK => "symlink",
        win::IO_REPARSE_TAG_MOUNT_POINT => "junction",
        win::IO_REPARSE_TAG_AF_UNIX => "af_unix",
        _ => "other_reparse",
    }
}

fn cmd_version(args: &[OsString]) -> Result<String, CliError> {
    ParsedArgs::parse(args, &[])?;
    let commands = COMMANDS
        .iter()
        .map(|command| json_string(command))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(format!(
        "{{ \"ok\": true, \"schema\": {}, \"version\": {}, \"target\": {}, \"crtStatic\": true, \"commands\": [{}] }}",
        json_string(SCHEMA),
        json_string(VERSION),
        json_string(TARGET),
        commands
    ))
}

fn cmd_inspect_reparse(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse(args, &["path"])?;
    let path = parsed.require("path")?;
    let path_text = path.to_string_lossy().into_owned();
    let wide = to_wide(path);

    // SAFETY: wide is a NUL-terminated UTF-16 path string.
    let attributes = unsafe { win::get_file_attributes_w(wide.as_ptr()) };
    if attributes == win::INVALID_FILE_ATTRIBUTES {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_path_error(error, "GetFileAttributesW"));
    }

    if attributes & win::FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(format!(
            "{{ \"ok\": true, \"path\": {}, \"classification\": \"not_reparse\", \"reparseTag\": null }}",
            json_string(&path_text)
        ));
    }

    // SAFETY: wide is a NUL-terminated UTF-16 path, the share/disposition/reparse flags are valid, and a null security-attributes pointer is allowed.
    let handle_raw = unsafe {
        win::create_file_w(
            wide.as_ptr(),
            0,
            win::FILE_SHARE_READ | win::FILE_SHARE_WRITE | win::FILE_SHARE_DELETE,
            ptr::null(),
            win::OPEN_EXISTING,
            win::FILE_FLAG_BACKUP_SEMANTICS | win::FILE_FLAG_OPEN_REPARSE_POINT,
            0,
        )
    };
    if handle_raw == win::INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_path_error(error, "CreateFileW"));
    }
    let handle = OwnedHandle::from_raw(handle_raw).ok_or_else(|| {
        CliError::new(
            "reparse_query_failed",
            "CreateFileW returned an invalid handle",
        )
    })?;

    let Ok(buffer_bytes) = u32::try_from(REPARSE_BUFFER_BYTES) else {
        return Err(CliError::new(
            "reparse_query_failed",
            "reparse buffer exceeds u32",
        ));
    };
    let mut buffer = vec![0u64; REPARSE_BUFFER_BYTES / std::mem::size_of::<u64>()];
    let mut returned: u32 = 0;
    // SAFETY: handle is a live file handle, buffer is writable for buffer_bytes bytes, and returned is a valid output location.
    let success = unsafe {
        win::device_io_control(
            handle.raw(),
            win::FSCTL_GET_REPARSE_POINT,
            ptr::null(),
            0,
            buffer.as_mut_ptr() as *mut c_void,
            buffer_bytes,
            &mut returned,
            ptr::null_mut(),
        )
    };
    if success == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "reparse_query_failed",
            format!("DeviceIoControl failed with win32 error {}", error),
        ));
    }
    drop(handle);

    if (returned as usize) < 4 {
        return Err(CliError::new(
            "reparse_query_failed",
            format!("DeviceIoControl returned {} bytes", returned),
        ));
    }
    // SAFETY: buffer is an initialized u64-aligned allocation of REPARSE_BUFFER_BYTES bytes, and returned is the byte count written by DeviceIoControl within that buffer.
    let bytes =
        unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, returned as usize) };
    let tag = u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let classification = classify_reparse_tag(tag);
    Ok(format!(
        "{{ \"ok\": true, \"path\": {}, \"classification\": {}, \"reparseTag\": \"0x{:08X}\" }}",
        json_string(&path_text),
        json_string(classification),
        tag
    ))
}

fn token_user_buffer(process: win::Handle) -> Result<Vec<u64>, CliError> {
    let mut token_raw: win::Handle = 0;
    // SAFETY: process is a live process handle and token_raw is a valid output location.
    if unsafe { win::open_process_token(process, win::TOKEN_QUERY, &mut token_raw) } == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_access_error(error, "OpenProcessToken"));
    }
    let token = OwnedHandle::from_raw(token_raw).ok_or_else(|| {
        CliError::new(
            "process_error",
            "OpenProcessToken returned an invalid handle",
        )
    })?;

    let mut capacity_words: usize = 64;
    loop {
        let mut buffer = vec![0u64; capacity_words];
        let Ok(byte_length) = u32::try_from(capacity_words * std::mem::size_of::<u64>()) else {
            return Err(CliError::new(
                "process_error",
                "token buffer size exceeds u32",
            ));
        };
        let mut return_length: u32 = 0;
        // SAFETY: token is a live token handle, buffer is writable for byte_length bytes, and return_length is a valid output location.
        let success = unsafe {
            win::get_token_information(
                token.raw(),
                win::TOKEN_USER,
                buffer.as_mut_ptr() as *mut c_void,
                byte_length,
                &mut return_length,
            )
        };
        if success != 0 {
            return Ok(buffer);
        }
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        if error == ERROR_INSUFFICIENT_BUFFER && return_length > byte_length {
            capacity_words = (return_length as usize).div_ceil(std::mem::size_of::<u64>());
            continue;
        }
        return Err(map_access_error(error, "GetTokenInformation"));
    }
}

fn cmd_verify_pid(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse(
        args,
        &["pid", "expected-creation-filetime", "expected-image"],
    )?;
    let pid = parsed.require_u32("pid")?;
    let expected_creation = parsed.optional_u64("expected-creation-filetime")?;
    let expected_image = parsed
        .get("expected-image")
        .map(|value| value.to_string_lossy().into_owned());

    // SAFETY: OpenProcess takes scalar access/inherit/pid values and returns a new handle without pointer arguments.
    let process_raw = unsafe { win::open_process(win::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process_raw == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(match error {
            ERROR_INVALID_PARAMETER | ERROR_NOT_FOUND => CliError::new(
                "pid_not_found",
                format!("OpenProcess: process {} not found", pid),
            ),
            ERROR_ACCESS_DENIED => CliError::new(
                "access_denied",
                format!("OpenProcess: access denied for process {}", pid),
            ),
            code => CliError::new(
                "open_process_failed",
                format!("OpenProcess failed with win32 error {}", code),
            ),
        });
    }
    let process = OwnedHandle::from_raw(process_raw)
        .ok_or_else(|| CliError::new("open_process_failed", "invalid process handle"))?;

    let mut creation = win::FileTime::default();
    let mut exit_time = win::FileTime::default();
    let mut kernel_time = win::FileTime::default();
    let mut user_time = win::FileTime::default();
    // SAFETY: process is a live process handle and all four FileTime locals are valid output locations.
    if unsafe {
        win::get_process_times(
            process.raw(),
            &mut creation,
            &mut exit_time,
            &mut kernel_time,
            &mut user_time,
        )
    } == 0
    {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_access_error(error, "GetProcessTimes"));
    }
    let creation_file_time = ((creation.high as u64) << 32) | creation.low as u64;

    let mut image_buffer = vec![0u16; 32768];
    let Ok(mut image_length) = u32::try_from(image_buffer.len()) else {
        return Err(CliError::new(
            "process_error",
            "process image buffer exceeds u32",
        ));
    };
    // SAFETY: process is a live process handle, image_buffer is writable for image_length UTF-16 units, and image_length is a valid in/out location.
    if unsafe {
        win::query_full_process_image_name_w(
            process.raw(),
            0,
            image_buffer.as_mut_ptr(),
            &mut image_length,
        )
    } == 0
    {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_access_error(error, "QueryFullProcessImageNameW"));
    }
    let image_path = String::from_utf16_lossy(&image_buffer[..image_length as usize]);

    let target_user = token_user_buffer(process.raw())?;
    // SAFETY: GetCurrentProcess returns a pseudo-handle valid for the caller process.
    let current_user = token_user_buffer(unsafe { win::get_current_process() })?;
    // SAFETY: both token user buffers are live and contain valid SID pointers at their first 64-bit word.
    let same_user = unsafe {
        win::equal_sid(
            target_user[0] as *mut c_void,
            current_user[0] as *mut c_void,
        )
    } != 0;
    if !same_user {
        return Err(CliError::new(
            "sid_mismatch",
            format!("process {} token user differs from current user", pid),
        ));
    }

    if let Some(expected) = expected_creation
        && expected != creation_file_time
    {
        return Err(CliError::new(
            "creation_time_mismatch",
            format!(
                "expected creation filetime {}, actual {}",
                expected, creation_file_time
            ),
        ));
    }

    if let Some(expected) = expected_image
        && !expected.eq_ignore_ascii_case(&image_path)
    {
        return Err(CliError::new(
            "image_mismatch",
            format!("expected image {}, actual {}", expected, image_path),
        ));
    }

    Ok(format!(
        "{{ \"ok\": true, \"pid\": {}, \"sameUser\": true, \"creationFileTime\": {}, \"imagePath\": {} }}",
        pid,
        creation_file_time,
        json_string(&image_path)
    ))
}

struct TcpListenerRow {
    local_addr: u32,
    local_port: u16,
    owning_pid: u32,
}

fn read_dword(bytes: &[u8], offset: usize) -> u32 {
    u32::from_ne_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn read_tcp_listeners() -> Result<Vec<TcpListenerRow>, CliError> {
    let mut needed: u32 = 0;
    // SAFETY: GetExtendedTcpTable accepts a null table with a valid size pointer for its sizing query, and the remaining arguments are valid table-selector constants.
    let first = unsafe {
        win::get_extended_tcp_table(
            ptr::null_mut(),
            &mut needed,
            0,
            win::AF_INET,
            win::TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if first == ERROR_NO_DATA {
        return Ok(Vec::new());
    }
    if first != 0 && first != ERROR_INSUFFICIENT_BUFFER {
        return Err(CliError::new(
            "tcp_table_failed",
            format!(
                "GetExtendedTcpTable sizing failed with win32 error {}",
                first
            ),
        ));
    }
    if needed < 4 {
        return Ok(Vec::new());
    }

    let word_bytes = std::mem::size_of::<u64>();
    let words = (needed as usize).div_ceil(word_bytes);
    let mut buffer = vec![0u64; words];
    let Ok(mut size) = u32::try_from(words * word_bytes) else {
        return Err(CliError::new(
            "tcp_table_failed",
            "TCP table buffer size exceeds u32",
        ));
    };
    // SAFETY: buffer is writable for words * word_bytes bytes, size is initialized to that capacity, and the remaining arguments are valid table-selector constants.
    let result = unsafe {
        win::get_extended_tcp_table(
            buffer.as_mut_ptr() as *mut c_void,
            &mut size,
            0,
            win::AF_INET,
            win::TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if result == ERROR_NO_DATA {
        return Ok(Vec::new());
    }
    if result != 0 {
        return Err(CliError::new(
            "tcp_table_failed",
            format!("GetExtendedTcpTable failed with win32 error {}", result),
        ));
    }

    // SAFETY: buffer is a live zero-initialized u64-aligned allocation of words * word_bytes bytes, and GetExtendedTcpTable wrote at most that capacity.
    let bytes =
        unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, words * word_bytes) };
    let count = read_dword(bytes, 0) as usize;
    let row_size = 24usize;
    let available = bytes.len().saturating_sub(4) / row_size;
    if count > available {
        return Err(CliError::new(
            "tcp_table_failed",
            format!(
                "GetExtendedTcpTable reported {} rows but buffer fits {}",
                count, available
            ),
        ));
    }

    let mut rows = Vec::with_capacity(count);
    for index in 0..count {
        let offset = 4 + index * row_size;
        let local_addr_raw = read_dword(bytes, offset + 4);
        let local_port_raw = read_dword(bytes, offset + 8);
        let owning_pid = read_dword(bytes, offset + 20);
        rows.push(TcpListenerRow {
            local_addr: u32::from_be(local_addr_raw),
            local_port: u16::from_be((local_port_raw & 0xFFFF) as u16),
            owning_pid,
        });
    }
    Ok(rows)
}

fn cmd_find_port_owner(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse(args, &["port"])?;
    let port = parsed.require_u16("port")?;
    let rows = read_tcp_listeners()?;
    let owner = rows
        .iter()
        .find(|row| row.local_addr == 0x7F00_0001 && row.local_port == port)
        .map(|row| row.owning_pid.to_string())
        .unwrap_or_else(|| String::from("null"));
    Ok(format!(
        "{{ \"ok\": true, \"port\": {}, \"pid\": {}, \"bindAddr\": \"127.0.0.1\" }}",
        port, owner
    ))
}

fn cmd_lock_probe(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse(args, &["path"])?;
    let path = parsed.require("path")?;
    let wide = to_wide(path);
    // SAFETY: wide is a NUL-terminated UTF-16 path, the access/share/disposition/flag values are valid, and a null security-attributes pointer is allowed.
    let handle_raw = unsafe {
        win::create_file_w(
            wide.as_ptr(),
            win::GENERIC_READ | win::GENERIC_WRITE,
            0,
            ptr::null(),
            win::OPEN_ALWAYS,
            win::FILE_ATTRIBUTE_NORMAL,
            0,
        )
    };
    if handle_raw == win::INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return match error {
            ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION => Ok(String::from(
                "{ \"ok\": true, \"acquired\": false, \"reason\": \"sharing_violation\" }",
            )),
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => {
                Err(map_path_error(error, "CreateFileW"))
            }
            ERROR_ACCESS_DENIED => Err(map_access_error(error, "CreateFileW")),
            code => Err(CliError::new(
                "lock_probe_failed",
                format!("CreateFileW failed with win32 error {}", code),
            )),
        };
    }
    let handle = OwnedHandle::from_raw(handle_raw)
        .ok_or_else(|| CliError::new("lock_probe_failed", "invalid file handle"))?;
    drop(handle);
    Ok(String::from("{ \"ok\": true, \"acquired\": true }"))
}

fn map_security_error(win32_error: u32, context: &str) -> CliError {
    match win32_error {
        ERROR_ACCESS_DENIED | 1314 => CliError::new(
            "access_denied",
            format!("{}: access denied (win32 error {})", context, win32_error),
        ),
        code => CliError::new(
            "security_error",
            format!("{}: win32 error {}", context, code),
        ),
    }
}

fn directory_owned_by_current_user(wide: &[u16], current_sid: win::Psid) -> Result<bool, CliError> {
    let mut owner: win::Psid = ptr::null_mut();
    let mut group: win::Psid = ptr::null_mut();
    let mut dacl: win::Pacl = ptr::null_mut();
    let mut sacl: win::Pacl = ptr::null_mut();
    let mut descriptor: win::Psd = ptr::null_mut();
    // SAFETY: wide is a NUL-terminated UTF-16 path, SE_FILE_OBJECT matches it, and all output pointers reference valid mutable locals initialized to null.
    let result = unsafe {
        win::get_named_security_info_w(
            wide.as_ptr(),
            win::SE_FILE_OBJECT,
            win::OWNER_SECURITY_INFORMATION,
            &mut owner,
            &mut group,
            &mut dacl,
            &mut sacl,
            &mut descriptor,
        )
    };
    if result != 0 {
        if !descriptor.is_null() {
            // SAFETY: descriptor was allocated by GetNamedSecurityInfoW with LocalAlloc and has not been freed yet.
            unsafe {
                win::local_free(descriptor);
            }
        }
        return Err(map_security_error(result, "GetNamedSecurityInfoW"));
    }
    let matches = if owner.is_null() {
        false
    } else {
        // SAFETY: owner is a non-null SID from the returned security descriptor and current_sid is a live SID pointer from the token buffer.
        (unsafe { win::equal_sid(owner, current_sid) }) != 0
    };
    if !descriptor.is_null() {
        // SAFETY: descriptor was allocated by GetNamedSecurityInfoW with LocalAlloc and has not been freed yet.
        unsafe {
            win::local_free(descriptor);
        }
    }
    Ok(matches)
}

fn cmd_ensure_owner(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse_with_bool_flags(args, &["path"], &["repair"])?;
    let path = parsed.require("path")?;
    let path_text = path.to_string_lossy().into_owned();
    let wide = to_wide(path);
    // SAFETY: wide is a NUL-terminated UTF-16 path string.
    let attributes = unsafe { win::get_file_attributes_w(wide.as_ptr()) };
    if attributes == win::INVALID_FILE_ATTRIBUTES {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(map_path_error(error, "GetFileAttributesW"));
    }
    if attributes & win::FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(CliError::new(
            "reparse_point",
            format!("path is a reparse point: {}", path_text),
        ));
    }
    if attributes & win::FILE_ATTRIBUTE_DIRECTORY == 0 {
        return Err(CliError::new(
            "not_directory",
            format!("path is not a directory: {}", path_text),
        ));
    }
    // SAFETY: GetCurrentProcess returns a pseudo-handle valid for the caller process.
    let current_user = token_user_buffer(unsafe { win::get_current_process() })?;
    let current_sid = current_user[0] as win::Psid;
    if directory_owned_by_current_user(&wide, current_sid)? {
        return Ok(format!(
            "{{ \"ok\": true, \"path\": {}, \"status\": \"already_owned\" }}",
            json_string(&path_text)
        ));
    }
    if !parsed.has_flag("repair") {
        return Err(CliError::new(
            "owner_mismatch",
            format!("directory {} is not owned by the current user", path_text),
        ));
    }
    let mut mutable_wide = wide;
    // SAFETY: mutable_wide is a NUL-terminated mutable UTF-16 path, current_sid is a live SID pointer, and null group/DACL/SACL parameters are allowed when only owner information is set.
    let set_result = unsafe {
        win::set_named_security_info_w(
            mutable_wide.as_mut_ptr(),
            win::SE_FILE_OBJECT,
            win::OWNER_SECURITY_INFORMATION,
            current_sid,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if set_result != 0 {
        return Err(map_security_error(set_result, "SetNamedSecurityInfoW"));
    }
    if !directory_owned_by_current_user(&mutable_wide, current_sid)? {
        return Err(CliError::new(
            "owner_mismatch",
            format!(
                "directory {} owner was not updated to the current user",
                path_text
            ),
        ));
    }
    Ok(format!(
        "{{ \"ok\": true, \"path\": {}, \"status\": \"repaired\" }}",
        json_string(&path_text)
    ))
}

fn parse_run_in_job_args(args: &[OsString]) -> Result<(&OsStr, Vec<OsString>), CliError> {
    let mut child: Option<&OsStr> = None;
    let mut child_args: Vec<OsString> = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let raw = args[index].to_string_lossy();
        if raw == "--" {
            child_args.extend(args[index + 1..].iter().cloned());
            break;
        }
        if raw == "--child" {
            if child.is_some() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "duplicate option: --child",
                ));
            }
            if index + 1 >= args.len() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "missing value for --child",
                ));
            }
            child = Some(args[index + 1].as_os_str());
            index += 2;
            continue;
        }
        return Err(CliError::new(
            "invalid_arguments",
            format!("unexpected argument: {}", raw),
        ));
    }
    let child = child
        .ok_or_else(|| CliError::new("invalid_arguments", "missing required option: --child"))?;
    Ok((child, child_args))
}

fn append_quoted_arg(output: &mut Vec<u16>, arg: &OsStr) {
    let units: Vec<u16> = arg.encode_wide().collect();
    let quote = u16::from(b'"');
    let slash = u16::from(b'\\');
    let requires_quotes = units.is_empty()
        || units
            .iter()
            .any(|&unit| unit == u16::from(b' ') || unit == u16::from(b'\t') || unit == quote);
    if !requires_quotes {
        output.extend_from_slice(&units);
        return;
    }
    output.push(quote);
    let mut backslashes = 0usize;
    for &unit in &units {
        if unit == slash {
            backslashes += 1;
            continue;
        }
        if unit == quote {
            for _ in 0..(backslashes * 2 + 1) {
                output.push(slash);
            }
            output.push(quote);
            backslashes = 0;
            continue;
        }
        for _ in 0..backslashes {
            output.push(slash);
        }
        backslashes = 0;
        output.push(unit);
    }
    for _ in 0..(backslashes * 2) {
        output.push(slash);
    }
    output.push(quote);
}

fn build_command_line(child: &OsStr, child_args: &[OsString]) -> Vec<u16> {
    let mut line: Vec<u16> = Vec::new();
    append_quoted_arg(&mut line, child);
    for arg in child_args {
        line.push(u16::from(b' '));
        append_quoted_arg(&mut line, arg.as_os_str());
    }
    line.push(0);
    line
}

fn inheritable_std_handle(std_id: u32, name: &str) -> Result<win::Handle, CliError> {
    // SAFETY: GetStdHandle takes a standard-handle constant and returns a handle without pointer arguments.
    let handle = unsafe { win::get_std_handle(std_id) };
    if handle == 0 || handle == win::INVALID_HANDLE_VALUE {
        return Err(CliError::new(
            "stdio_handle_missing",
            format!("{} handle is unavailable", name),
        ));
    }
    // SAFETY: handle is a live standard handle and the mask and flags both name the valid HANDLE_FLAG_INHERIT bit.
    if unsafe {
        win::set_handle_information(handle, win::HANDLE_FLAG_INHERIT, win::HANDLE_FLAG_INHERIT)
    } == 0
    {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "stdio_inherit_failed",
            format!(
                "SetHandleInformation({}) failed with win32 error {}",
                name, error
            ),
        ));
    }
    Ok(handle)
}

fn cmd_run_in_job(args: &[OsString]) -> Result<i32, CliError> {
    let (child, child_args) = parse_run_in_job_args(args)?;
    // SAFETY: CreateJobObjectW accepts null security-attributes and name pointers.
    let job_raw = unsafe { win::create_job_object_w(ptr::null(), ptr::null()) };
    if job_raw == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "job_create_failed",
            format!("CreateJobObjectW failed with win32 error {}", error),
        ));
    }
    let job = OwnedHandle::from_raw(job_raw)
        .ok_or_else(|| CliError::new("job_create_failed", "invalid job handle"))?;
    let mut limits = win::JobObjectExtendedLimitInformation::default();
    limits.basic_limit_information.limit_flags = win::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let Ok(limits_size) =
        u32::try_from(std::mem::size_of::<win::JobObjectExtendedLimitInformation>())
    else {
        return Err(CliError::new(
            "job_limit_failed",
            "JobObjectExtendedLimitInformation size exceeds u32",
        ));
    };
    // SAFETY: job is a live job handle, limits is a valid JobObjectExtendedLimitInformation, and limits_size is its exact byte length.
    if unsafe {
        win::set_information_job_object(
            job.raw(),
            win::JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            &limits as *const win::JobObjectExtendedLimitInformation as *const c_void,
            limits_size,
        )
    } == 0
    {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "job_limit_failed",
            format!("SetInformationJobObject failed with win32 error {}", error),
        ));
    }

    let std_input = inheritable_std_handle(win::STD_INPUT_HANDLE, "stdin")?;
    let std_output = inheritable_std_handle(win::STD_OUTPUT_HANDLE, "stdout")?;
    let std_error = inheritable_std_handle(win::STD_ERROR_HANDLE, "stderr")?;

    let application_wide = to_wide(child);
    let mut command_line = build_command_line(child, &child_args);
    // SAFETY: StartupInfoW is a #[repr(C)] Win32 struct whose zeroed representation is a valid initialized value with null pointers.
    let mut startup: win::StartupInfoW = unsafe { std::mem::zeroed() };
    let Ok(startup_size) = u32::try_from(std::mem::size_of::<win::StartupInfoW>()) else {
        return Err(CliError::new(
            "process_start_failed",
            "StartupInfoW size exceeds u32",
        ));
    };
    startup.cb = startup_size;
    startup.dw_flags = win::STARTF_USESTDHANDLES;
    startup.h_std_input = std_input;
    startup.h_std_output = std_output;
    startup.h_std_error = std_error;
    // SAFETY: ProcessInformation is a #[repr(C)] Win32 struct of scalar fields, so zeroed() is a valid initialized value.
    let mut info: win::ProcessInformation = unsafe { std::mem::zeroed() };
    // SAFETY: application_wide is a NUL-terminated UTF-16 path, command_line is a mutable NUL-terminated buffer, inherited std handles are valid, and startup/info are live mutable output structs.
    let created = unsafe {
        win::create_process_w(
            application_wide.as_ptr(),
            command_line.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            1,
            win::CREATE_SUSPENDED | win::CREATE_UNICODE_ENVIRONMENT | win::CREATE_NO_WINDOW,
            ptr::null(),
            ptr::null(),
            &mut startup,
            &mut info,
        )
    };
    if created == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "process_start_failed",
            format!("CreateProcessW failed with win32 error {}", error),
        ));
    }
    let process = OwnedHandle::from_raw(info.process)
        .ok_or_else(|| CliError::new("process_start_failed", "invalid process handle"))?;
    let thread = OwnedHandle::from_raw(info.thread)
        .ok_or_else(|| CliError::new("process_start_failed", "invalid thread handle"))?;

    // SAFETY: job and process are live handles owned by this function.
    if unsafe { win::assign_process_to_job_object(job.raw(), process.raw()) } == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        // SAFETY: process is a live process handle owned by this function.
        unsafe {
            win::terminate_process(process.raw(), 1);
        }
        return Err(CliError::new(
            "job_assign_failed",
            format!("AssignProcessToJobObject failed with win32 error {}", error),
        ));
    }
    // SAFETY: thread is a live thread handle owned by this function.
    let resumed = unsafe { win::resume_thread(thread.raw()) };
    if resumed == u32::MAX {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        // SAFETY: process is a live process handle owned by this function.
        unsafe {
            win::terminate_process(process.raw(), 1);
        }
        return Err(CliError::new(
            "resume_failed",
            format!("ResumeThread failed with win32 error {}", error),
        ));
    }
    drop(thread);

    // SAFETY: process is a live process handle and INFINITE is a valid wait duration.
    let wait = unsafe { win::wait_for_single_object(process.raw(), win::INFINITE) };
    if wait != 0 {
        return Err(CliError::new(
            "process_wait_failed",
            format!("WaitForSingleObject returned {}", wait),
        ));
    }
    let mut exit_code: u32 = 0;
    // SAFETY: process is a live process handle and exit_code is a valid output location.
    if unsafe { win::get_exit_code_process(process.raw(), &mut exit_code) } == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(CliError::new(
            "process_exit_code_failed",
            format!("GetExitCodeProcess failed with win32 error {}", error),
        ));
    }
    Ok(exit_code as i32)
}

const CLSID_FILE_OPEN_DIALOG: win::Guid = win::Guid {
    data1: 0xDC1C_5A9C,
    data2: 0xE88A,
    data3: 0x4DDE,
    data4: [0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7],
};

const IID_IFILE_OPEN_DIALOG: win::Guid = win::Guid {
    data1: 0xD57C_7288,
    data2: 0xD4AD,
    data3: 0x4768,
    data4: [0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60],
};

const IID_ISHELL_ITEM: win::Guid = win::Guid {
    data1: 0x4382_6D1E,
    data2: 0xE718,
    data3: 0x42EE,
    data4: [0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE],
};

const FOS_PICKFOLDERS: u32 = 0x20;
const FOS_FORCEFILESYSTEM: u32 = 0x40;
const FOS_NOCHANGEDIR: u32 = 0x8;
const FOS_PATHMUSTEXIST: u32 = 0x800;
const FOS_NODEREFERENCELINKS: u32 = 0x100000;
const SIGDN_FILESYSPATH: u32 = 0x8005_8000;
const HRESULT_CANCELLED: win::HResult = 0x8007_04C7u32 as win::HResult;

fn hresult_text(hr: win::HResult) -> String {
    format!("0x{:08X}", hr.cast_unsigned())
}

fn check_hresult(hr: win::HResult, code: &'static str, context: &str) -> Result<(), CliError> {
    if hr < 0 {
        Err(CliError::new(
            code,
            format!("{} failed with HRESULT {}", context, hresult_text(hr)),
        ))
    } else {
        Ok(())
    }
}

struct ComInit;

impl ComInit {
    fn new() -> Result<Self, CliError> {
        // SAFETY: CoInitializeEx accepts a null reserved pointer, and the apartment-threaded flags are valid COM initialization values.
        let hr = unsafe {
            win::co_initialize_ex(
                ptr::null_mut(),
                win::COINIT_APARTMENTTHREADED | win::COINIT_DISABLE_OLE1DDE,
            )
        };
        if hr < 0 {
            return Err(CliError::new(
                "com_init_failed",
                format!("CoInitializeEx failed with HRESULT {}", hresult_text(hr)),
            ));
        }
        Ok(Self)
    }
}

impl Drop for ComInit {
    fn drop(&mut self) {
        // SAFETY: ComInit is only constructed after a successful CoInitializeEx on this thread and is dropped exactly once.
        unsafe {
            win::co_uninitialize();
        }
    }
}

struct ComPtr {
    raw: *mut c_void,
}

impl ComPtr {
    fn new(raw: *mut c_void) -> Option<Self> {
        if raw.is_null() {
            None
        } else {
            Some(Self { raw })
        }
    }

    fn raw(&self) -> *mut c_void {
        self.raw
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            // SAFETY: self.raw is a live COM interface pointer owned by this ComPtr, and com_release calls its IUnknown::Release slot.
            unsafe {
                com_release(self.raw);
            }
        }
    }
}

struct TaskMemGuard(*mut u16);

impl Drop for TaskMemGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: self.0 is a non-null buffer allocated with CoTaskMemAlloc by IShellItem::GetDisplayName.
            unsafe {
                win::co_task_mem_free(self.0 as *mut c_void);
            }
        }
    }
}

unsafe fn vtable_entry(ptr: *mut c_void, index: usize) -> *const c_void {
    // SAFETY: ptr is a live COM interface pointer whose first word points to a valid vtable with at least index entries for the interface type the caller owns.
    unsafe {
        let vtable = *(ptr as *const *const *const c_void);
        *vtable.add(index)
    }
}

unsafe fn com_release(ptr: *mut c_void) -> u32 {
    // SAFETY: ptr is a live COM interface pointer, and slot 2 has the IUnknown::Release ABI signature returning a reference count.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void) -> u32 =
            std::mem::transmute(vtable_entry(ptr, 2));
        function(ptr)
    }
}

unsafe fn ifile_dialog_show(dialog: *mut c_void, owner: win::Handle) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, and slot 3 has the IFileDialog::Show ABI signature taking an owner HWND.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, win::Handle) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 3));
        function(dialog, owner)
    }
}

unsafe fn ifile_dialog_set_options(dialog: *mut c_void, options: u32) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, and slot 9 has the IFileDialog::SetOptions ABI signature taking a DWORD mask.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, u32) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 9));
        function(dialog, options)
    }
}

unsafe fn ifile_dialog_get_options(dialog: *mut c_void, options: *mut u32) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, options is a valid writable DWORD location, and slot 10 has the IFileDialog::GetOptions ABI signature.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut u32) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 10));
        function(dialog, options)
    }
}

unsafe fn ifile_dialog_set_folder(dialog: *mut c_void, item: *mut c_void) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, item is a live IShellItem interface pointer, and slot 12 has the IFileDialog::SetFolder ABI signature.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut c_void) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 12));
        function(dialog, item)
    }
}

unsafe fn ifile_dialog_set_title(dialog: *mut c_void, title: *const u16) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, title is a NUL-terminated UTF-16 string, and slot 17 has the IFileDialog::SetTitle ABI signature.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *const u16) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 17));
        function(dialog, title)
    }
}

unsafe fn ifile_dialog_get_result(dialog: *mut c_void, item: *mut *mut c_void) -> win::HResult {
    // SAFETY: dialog is a live IFileDialog interface pointer, item is a valid writable interface-pointer location, and slot 20 has the IFileDialog::GetResult ABI signature.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> win::HResult =
            std::mem::transmute(vtable_entry(dialog, 20));
        function(dialog, item)
    }
}

unsafe fn ishell_item_get_display_name(
    item: *mut c_void,
    sigdn: u32,
    name: *mut *mut u16,
) -> win::HResult {
    // SAFETY: item is a live IShellItem interface pointer, name is a valid writable string-pointer location, and slot 5 has the IShellItem::GetDisplayName ABI signature.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, u32, *mut *mut u16) -> win::HResult =
            std::mem::transmute(vtable_entry(item, 5));
        function(item, sigdn, name)
    }
}

fn create_file_open_dialog() -> Result<ComPtr, CliError> {
    let mut raw: *mut c_void = ptr::null_mut();
    // SAFETY: both GUID pointers are valid statics, CLSCTX_INPROC_SERVER is valid, the outer pointer may be null, and raw is a valid writable output location.
    let hr = unsafe {
        win::co_create_instance(
            &CLSID_FILE_OPEN_DIALOG,
            ptr::null_mut(),
            win::CLSCTX_INPROC_SERVER,
            &IID_IFILE_OPEN_DIALOG,
            &mut raw,
        )
    };
    if hr < 0 {
        if !raw.is_null() {
            // SAFETY: raw is a non-null COM interface pointer returned by CoCreateInstance and must be released.
            unsafe {
                com_release(raw);
            }
        }
        return Err(CliError::new(
            "dialog_create_failed",
            format!("CoCreateInstance failed with HRESULT {}", hresult_text(hr)),
        ));
    }
    ComPtr::new(raw).ok_or_else(|| {
        CliError::new(
            "dialog_create_failed",
            "CoCreateInstance returned a null interface",
        )
    })
}

fn folder_dialog_options(existing: u32) -> u32 {
    existing
        | FOS_PICKFOLDERS
        | FOS_FORCEFILESYSTEM
        | FOS_NOCHANGEDIR
        | FOS_PATHMUSTEXIST
        | FOS_NODEREFERENCELINKS
}

fn wide_ptr_to_string(pointer: *const u16) -> String {
    let mut units: Vec<u16> = Vec::new();
    let mut index = 0isize;
    // SAFETY: pointer is a NUL-terminated UTF-16 string owned by the caller for the duration of this call, and index starts at zero and advances until the terminator.
    unsafe {
        loop {
            let unit = *pointer.offset(index);
            if unit == 0 {
                break;
            }
            units.push(unit);
            index += 1;
        }
    }
    String::from_utf16_lossy(&units)
}

fn is_drive_rooted(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'\\'
        && !path.contains('/')
        && !path.contains('\0')
}

fn cmd_pick_folder(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse_with_bool_flags(
        args,
        &["title", "initial", "owner-hwnd"],
        &["dry-run-init"],
    )?;
    let dry_run = parsed.has_flag("dry-run-init");
    let owner = match parsed.optional_u64("owner-hwnd")? {
        Some(value) => {
            if value == 0 || value > i64::MAX.unsigned_abs() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "option --owner-hwnd requires a nonzero signed 64-bit window handle",
                ));
            }
            let Ok(handle) = win::Handle::try_from(value) else {
                return Err(CliError::new(
                    "invalid_arguments",
                    "option --owner-hwnd requires a nonzero signed 64-bit window handle",
                ));
            };
            handle
        }
        None => {
            if dry_run {
                0
            } else {
                // SAFETY: GetForegroundWindow takes no arguments and returns a window handle without pointer access.
                unsafe { win::get_foreground_window() }
            }
        }
    };
    let title = parsed.get("title").map(|value| to_wide(value));
    let initial = parsed.get("initial").map(|value| to_wide(value));

    let _com = ComInit::new()?;
    let dialog = create_file_open_dialog()?;
    if dry_run {
        let mut options: u32 = 0;
        // SAFETY: dialog owns a live IFileDialog interface and options is a valid writable DWORD location.
        let hr = unsafe { ifile_dialog_get_options(dialog.raw(), &mut options) };
        check_hresult(hr, "dialog_options_failed", "IFileDialog::GetOptions")?;
        // SAFETY: dialog owns a live IFileDialog interface and the options mask is an integer value.
        let hr = unsafe { ifile_dialog_set_options(dialog.raw(), folder_dialog_options(options)) };
        check_hresult(hr, "dialog_options_failed", "IFileDialog::SetOptions")?;
        return Ok(String::from(
            "{ \"ok\": true, \"dryRunInit\": true, \"comInitialized\": true, \"dialogCreated\": true, \"released\": true }",
        ));
    }

    let mut options: u32 = 0;
    // SAFETY: dialog owns a live IFileDialog interface and options is a valid writable DWORD location.
    let hr = unsafe { ifile_dialog_get_options(dialog.raw(), &mut options) };
    check_hresult(hr, "dialog_options_failed", "IFileDialog::GetOptions")?;
    // SAFETY: dialog owns a live IFileDialog interface and the options mask is an integer value.
    let hr = unsafe { ifile_dialog_set_options(dialog.raw(), folder_dialog_options(options)) };
    check_hresult(hr, "dialog_options_failed", "IFileDialog::SetOptions")?;
    if let Some(title) = title.as_ref() {
        // SAFETY: dialog owns a live IFileDialog interface and title is a live NUL-terminated UTF-16 buffer.
        let hr = unsafe { ifile_dialog_set_title(dialog.raw(), title.as_ptr()) };
        check_hresult(hr, "dialog_title_failed", "IFileDialog::SetTitle")?;
    }
    if let Some(initial) = initial.as_ref() {
        let mut item_raw: *mut c_void = ptr::null_mut();
        // SAFETY: initial is a NUL-terminated UTF-16 path, a null bind-context pointer is allowed, IID_ISHELL_ITEM is a valid static GUID, and item_raw is a valid output location.
        let hr = unsafe {
            win::sh_create_item_from_parsing_name(
                initial.as_ptr(),
                ptr::null_mut(),
                &IID_ISHELL_ITEM,
                &mut item_raw,
            )
        };
        if hr < 0 {
            if !item_raw.is_null() {
                // SAFETY: item_raw is a non-null COM interface pointer returned by SHCreateItemFromParsingName and must be released.
                unsafe {
                    com_release(item_raw);
                }
            }
            return Err(CliError::new(
                "dialog_initial_failed",
                format!(
                    "SHCreateItemFromParsingName failed with HRESULT {}",
                    hresult_text(hr)
                ),
            ));
        }
        let item = ComPtr::new(item_raw).ok_or_else(|| {
            CliError::new(
                "dialog_initial_failed",
                "SHCreateItemFromParsingName returned a null item",
            )
        })?;
        // SAFETY: dialog owns a live IFileDialog interface and item owns a live IShellItem interface.
        let hr = unsafe { ifile_dialog_set_folder(dialog.raw(), item.raw()) };
        check_hresult(hr, "dialog_initial_failed", "IFileDialog::SetFolder")?;
    }

    // SAFETY: dialog owns a live IFileDialog interface and owner is a valid window handle or zero.
    let hr = unsafe { ifile_dialog_show(dialog.raw(), owner) };
    if hr == HRESULT_CANCELLED {
        return Ok(String::from(
            "{ \"ok\": true, \"selectedPath\": null, \"cancelled\": true }",
        ));
    }
    check_hresult(hr, "dialog_failed", "IFileDialog::Show")?;

    let mut result_raw: *mut c_void = ptr::null_mut();
    // SAFETY: dialog owns a live IFileDialog interface and result_raw is a valid writable interface-pointer location.
    let hr = unsafe { ifile_dialog_get_result(dialog.raw(), &mut result_raw) };
    if hr < 0 {
        if !result_raw.is_null() {
            // SAFETY: result_raw is a non-null COM interface pointer returned by IFileDialog::GetResult and must be released.
            unsafe {
                com_release(result_raw);
            }
        }
        return Err(CliError::new(
            "selection_failed",
            format!(
                "IFileDialog::GetResult failed with HRESULT {}",
                hresult_text(hr)
            ),
        ));
    }
    let item = ComPtr::new(result_raw)
        .ok_or_else(|| CliError::new("selection_failed", "IFileDialog::GetResult returned null"))?;
    let mut display_name: *mut u16 = ptr::null_mut();
    // SAFETY: item owns a live IShellItem interface, SIGDN_FILESYSPATH is a valid display-name selector, and display_name is a valid output location.
    let hr =
        unsafe { ishell_item_get_display_name(item.raw(), SIGDN_FILESYSPATH, &mut display_name) };
    if hr < 0 {
        if !display_name.is_null() {
            // SAFETY: display_name is a non-null string allocated with CoTaskMemAlloc by IShellItem::GetDisplayName.
            unsafe {
                win::co_task_mem_free(display_name as *mut c_void);
            }
        }
        return Err(CliError::new(
            "selection_failed",
            format!(
                "IShellItem::GetDisplayName failed with HRESULT {}",
                hresult_text(hr)
            ),
        ));
    }
    if display_name.is_null() {
        return Err(CliError::new(
            "selection_failed",
            "IShellItem::GetDisplayName returned a null path",
        ));
    }
    let _display_guard = TaskMemGuard(display_name);
    let selected_path = wide_ptr_to_string(display_name);
    if !is_drive_rooted(&selected_path) {
        return Err(CliError::new(
            "invalid_selection",
            "selected path is not a drive-rooted filesystem path",
        ));
    }
    Ok(format!(
        "{{ \"ok\": true, \"selectedPath\": {} }}",
        json_string(&selected_path)
    ))
}

fn run(args: &[OsString]) -> Result<String, CliError> {
    let Some(command) = args.first() else {
        return Err(CliError::new("invalid_arguments", "missing subcommand"));
    };
    let command_text = command.to_str().unwrap_or("");
    let rest = &args[1..];
    match command_text {
        "version" => cmd_version(rest),
        "inspect-reparse" => cmd_inspect_reparse(rest),
        "verify-pid" => cmd_verify_pid(rest),
        "find-port-owner" => cmd_find_port_owner(rest),
        "lock-probe" => cmd_lock_probe(rest),
        "ensure-owner" => cmd_ensure_owner(rest),
        "pick-folder" => cmd_pick_folder(rest),
        _ => Err(CliError::new(
            "unknown_command",
            format!("unknown subcommand: {}", command.to_string_lossy()),
        )),
    }
}

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    match args.first().and_then(|arg| arg.to_str()) {
        Some("run-in-job") => match cmd_run_in_job(&args[1..]) {
            Ok(exit_code) => std::process::exit(exit_code),
            Err(error) => {
                if error.code == "invalid_arguments" {
                    println!("{}", error_json(&error));
                } else {
                    eprintln!("{}", error_json(&error));
                }
                std::process::exit(1);
            }
        },
        Some("job-runner") => std::process::exit(job_runner::run(&args[1..])),
        Some("mutex-broker") => match broker::run(&args[1..]) {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                println!("{}", error_json(&error));
                std::process::exit(1);
            }
        },
        Some("control-pipe") => match control_pipe::run(&args[1..]) {
            Ok(exit_code) => std::process::exit(exit_code),
            Err(error) => {
                println!("{}", error_json(&error));
                std::process::exit(1);
            }
        },
        Some("reclaim-stale-lock") => match reclaimer::run(&args[1..]) {
            Ok(exit_code) => std::process::exit(exit_code),
            Err(error) => {
                println!("{}", error_json(&error));
                std::process::exit(1);
            }
        },
        Some("af-unix-fixture") => std::process::exit(af_unix_fixture::run(&args[1..])),
        Some("reparse-inspector") => std::process::exit(reparse_inspector::run(&args[1..])),
        Some("voice-capture") => std::process::exit(voice_capture::run(&args[1..])),
        Some("voice-playback") => std::process::exit(voice_playback::run(&args[1..])),
        _ => {}
    }
    match run(&args) {
        Ok(output) => println!("{}", output),
        Err(error) => {
            println!("{}", error_json(&error));
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_reparse_tags() {
        assert_eq!(classify_reparse_tag(0xA000_000C), "symlink");
        assert_eq!(classify_reparse_tag(0xA000_0003), "junction");
        assert_eq!(classify_reparse_tag(0x8000_0023), "af_unix");
        assert_eq!(classify_reparse_tag(0x8000_001B), "other_reparse");
        assert_eq!(classify_reparse_tag(0), "other_reparse");
    }

    #[test]
    fn escapes_json_strings() {
        assert_eq!(json_string("plain"), "\"plain\"");
        assert_eq!(
            json_string("a\"b\\c\n\u{0001}"),
            "\"a\\\"b\\\\c\\n\\u0001\""
        );
        assert_eq!(
            json_string("C:\\Program Files\\gamebuddy"),
            "\"C:\\\\Program Files\\\\gamebuddy\""
        );
    }

    #[test]
    fn parses_flags_strictly() {
        let valid = vec![OsString::from("--path"), OsString::from("C:\\temp\\x")];
        let parsed = ParsedArgs::parse(&valid, &["path"]).expect("valid flags");
        assert_eq!(parsed.require("path").unwrap(), OsStr::new("C:\\temp\\x"));

        let missing_value = vec![OsString::from("--path")];
        assert_eq!(
            ParsedArgs::parse(&missing_value, &["path"])
                .err()
                .unwrap()
                .code,
            "invalid_arguments"
        );

        let unknown = vec![
            OsString::from("--port"),
            OsString::from("1"),
            OsString::from("--bogus"),
            OsString::from("x"),
        ];
        assert_eq!(
            ParsedArgs::parse(&unknown, &["port"]).err().unwrap().code,
            "invalid_arguments"
        );
    }

    #[test]
    fn decodes_network_byte_order_fields() {
        let addr_raw = read_dword(&[0x7F, 0x00, 0x00, 0x01], 0);
        assert_eq!(u32::from_be(addr_raw), 0x7F00_0001);
        let port_raw = 0x0000_901Fu32;
        let bytes = port_raw.to_ne_bytes();
        let raw = read_dword(&bytes, 0);
        assert_eq!(u16::from_be((raw & 0xFFFF) as u16), 8080);
    }

    #[test]
    fn quotes_child_command_line_without_shell() {
        let line = build_command_line(
            OsStr::new("C:\\Program Files\\child.exe"),
            &[
                OsString::from("plain"),
                OsString::from("two words"),
                OsString::from("a\"b"),
                OsString::from("trail space\\"),
                OsString::from(""),
            ],
        );
        let text = String::from_utf16(&line[..line.len() - 1]).expect("utf16 command line");
        assert_eq!(
            text,
            "\"C:\\Program Files\\child.exe\" plain \"two words\" \"a\\\"b\" \"trail space\\\\\" \"\""
        );
        assert_eq!(*line.last().unwrap(), 0);
    }
}
