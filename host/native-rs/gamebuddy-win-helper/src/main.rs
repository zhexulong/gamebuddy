mod win;

use std::ffi::{c_void, OsStr, OsString};
use std::os::windows::ffi::OsStrExt;
use std::ptr;

const SCHEMA: &str = "gamebuddy-win-helper/v1";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const TARGET: &str = "x86_64-pc-windows-msvc";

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
        unsafe {
            win::close_handle(self.0);
        }
    }
}

struct ParsedArgs {
    flags: Vec<(String, OsString)>,
}

impl ParsedArgs {
    fn parse(args: &[OsString], allowed: &[&str]) -> Result<Self, CliError> {
        let mut flags: Vec<(String, OsString)> = Vec::new();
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
        Ok(Self { flags })
    }

    fn get(&self, name: &str) -> Option<&OsString> {
        self.flags
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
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
    Ok(format!(
        "{{ \"ok\": true, \"schema\": {}, \"version\": {}, \"target\": {}, \"crtStatic\": true }}",
        json_string(SCHEMA),
        json_string(VERSION),
        json_string(TARGET)
    ))
}

fn cmd_inspect_reparse(args: &[OsString]) -> Result<String, CliError> {
    let parsed = ParsedArgs::parse(args, &["path"])?;
    let path = parsed.require("path")?;
    let path_text = path.to_string_lossy().into_owned();
    let wide = to_wide(path);

    let attributes = unsafe { win::get_file_attributes_w(wide.as_ptr()) };
    if attributes == win::INVALID_FILE_ATTRIBUTES {
        let error = unsafe { win::get_last_error() };
        return Err(map_path_error(error, "GetFileAttributesW"));
    }

    if attributes & win::FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(format!(
            "{{ \"ok\": true, \"path\": {}, \"classification\": \"not_reparse\", \"reparseTag\": null }}",
            json_string(&path_text)
        ));
    }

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
        let error = unsafe { win::get_last_error() };
        return Err(map_path_error(error, "CreateFileW"));
    }
    let handle = OwnedHandle::from_raw(handle_raw).ok_or_else(|| {
        CliError::new(
            "reparse_query_failed",
            "CreateFileW returned an invalid handle",
        )
    })?;

    let mut buffer = vec![0u64; REPARSE_BUFFER_BYTES / std::mem::size_of::<u64>()];
    let mut returned: u32 = 0;
    let success = unsafe {
        win::device_io_control(
            handle.raw(),
            win::FSCTL_GET_REPARSE_POINT,
            ptr::null(),
            0,
            buffer.as_mut_ptr() as *mut c_void,
            REPARSE_BUFFER_BYTES as u32,
            &mut returned,
            ptr::null_mut(),
        )
    };
    if success == 0 {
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
    if unsafe { win::open_process_token(process, win::TOKEN_QUERY, &mut token_raw) } == 0 {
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
        let byte_length = (capacity_words * std::mem::size_of::<u64>()) as u32;
        let mut return_length: u32 = 0;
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
        let error = unsafe { win::get_last_error() };
        if error == ERROR_INSUFFICIENT_BUFFER && return_length as usize > byte_length as usize {
            capacity_words = ((return_length as usize) + std::mem::size_of::<u64>() - 1)
                / std::mem::size_of::<u64>();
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

    let process_raw = unsafe { win::open_process(win::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process_raw == 0 {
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
        let error = unsafe { win::get_last_error() };
        return Err(map_access_error(error, "GetProcessTimes"));
    }
    let creation_file_time = ((creation.high as u64) << 32) | creation.low as u64;

    let mut image_buffer = vec![0u16; 32768];
    let mut image_length = image_buffer.len() as u32;
    if unsafe {
        win::query_full_process_image_name_w(
            process.raw(),
            0,
            image_buffer.as_mut_ptr(),
            &mut image_length,
        )
    } == 0
    {
        let error = unsafe { win::get_last_error() };
        return Err(map_access_error(error, "QueryFullProcessImageNameW"));
    }
    let image_path = String::from_utf16_lossy(&image_buffer[..image_length as usize]);

    let target_user = token_user_buffer(process.raw())?;
    let current_user = token_user_buffer(unsafe { win::get_current_process() })?;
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

    if let Some(expected) = expected_creation {
        if expected != creation_file_time {
            return Err(CliError::new(
                "creation_time_mismatch",
                format!(
                    "expected creation filetime {}, actual {}",
                    expected, creation_file_time
                ),
            ));
        }
    }

    if let Some(expected) = expected_image {
        if !expected.eq_ignore_ascii_case(&image_path) {
            return Err(CliError::new(
                "image_mismatch",
                format!("expected image {}, actual {}", expected, image_path),
            ));
        }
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
    let words = ((needed as usize) + word_bytes - 1) / word_bytes;
    let mut buffer = vec![0u64; words];
    let mut size = (words * word_bytes) as u32;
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
        _ => Err(CliError::new(
            "unknown_command",
            format!("unknown subcommand: {}", command.to_string_lossy()),
        )),
    }
}

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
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
}
