use crate::CliError;
use crate::json::{self, json_string_ps};
use crate::win;
use std::ffi::{OsString, c_void};
use std::io::Write;
use std::ptr;
use std::sync::mpsc::{self, Receiver};
use std::time::Instant;

const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const FRAME_PAYLOAD_LIMIT: usize = 16_384;

fn wide(text: &str) -> Vec<u16> {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    units
}

fn wide_ptr_to_string(pointer: *const u16) -> String {
    let mut units = Vec::new();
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

struct HandleGuard(win::Handle);

impl HandleGuard {
    fn new(raw: win::Handle) -> Option<Self> {
        if raw == 0 || raw == win::INVALID_HANDLE_VALUE {
            None
        } else {
            Some(Self(raw))
        }
    }

    fn raw(&self) -> win::Handle {
        self.0
    }
}

impl Drop for HandleGuard {
    fn drop(&mut self) {
        // SAFETY: HandleGuard is only constructed from a non-null, non-INVALID_HANDLE_VALUE handle that it owns.
        unsafe {
            win::close_handle(self.0);
        }
    }
}

struct LocalFreeGuard(*mut c_void);

impl Drop for LocalFreeGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: self.0 is a non-null allocation returned by a Windows API that allocates with LocalAlloc.
            unsafe {
                win::local_free(self.0);
            }
        }
    }
}

fn token_user_buffer(token: win::Handle) -> Option<Vec<u64>> {
    let mut capacity_words = 64usize;
    loop {
        let mut buffer = vec![0u64; capacity_words];
        let Ok(byte_length) = u32::try_from(capacity_words * std::mem::size_of::<u64>()) else {
            return None;
        };
        let mut return_length = 0u32;
        // SAFETY: token is a live token handle, buffer is writable for byte_length bytes, and return_length is a valid output location.
        let success = unsafe {
            win::get_token_information(
                token,
                win::TOKEN_USER,
                buffer.as_mut_ptr() as *mut c_void,
                byte_length,
                &mut return_length,
            )
        };
        if success != 0 {
            return Some(buffer);
        }
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        if error == ERROR_INSUFFICIENT_BUFFER && return_length > byte_length {
            capacity_words = (return_length as usize).div_ceil(std::mem::size_of::<u64>());
            continue;
        }
        return None;
    }
}

struct SecurityContext {
    _sid_buffer: Vec<u64>,
    sid_ptr: win::Psid,
    descriptor: win::Psd,
    attributes: win::SecurityAttributes,
}

impl SecurityContext {
    fn new() -> Result<Self, CliError> {
        let mut token_raw: win::Handle = 0;
        // SAFETY: GetCurrentProcess returns a pseudo-handle valid for the caller process, and token_raw is a valid output location.
        if unsafe {
            win::open_process_token(win::get_current_process(), win::TOKEN_QUERY, &mut token_raw)
        } == 0
        {
            return Err(CliError::new(
                "current_user_sid_unavailable",
                "OpenProcessToken failed for current process",
            ));
        }
        let token = HandleGuard::new(token_raw).ok_or_else(|| {
            CliError::new(
                "current_user_sid_unavailable",
                "OpenProcessToken returned an invalid handle",
            )
        })?;
        let buffer = token_user_buffer(token.raw()).ok_or_else(|| {
            CliError::new(
                "current_user_sid_unavailable",
                "GetTokenInformation failed for current user",
            )
        })?;
        if buffer.is_empty() || buffer[0] == 0 {
            return Err(CliError::new(
                "current_user_sid_unavailable",
                "current user SID is unavailable",
            ));
        }
        let sid_ptr = buffer[0] as win::Psid;
        let mut sid_string: *mut u16 = ptr::null_mut();
        // SAFETY: sid_ptr is a valid SID stored in the live token buffer, and sid_string is a valid output location for the returned LocalAlloc string.
        if unsafe { win::convert_sid_to_string_sid_w(sid_ptr, &mut sid_string) } == 0
            || sid_string.is_null()
        {
            return Err(CliError::new(
                "current_user_sid_unavailable",
                "ConvertSidToStringSidW failed",
            ));
        }
        let sid_text = {
            let _guard = LocalFreeGuard(sid_string as *mut c_void);
            wide_ptr_to_string(sid_string)
        };
        let sddl = format!("D:P(A;;0x1f019f;;;{})", sid_text);
        let sddl_wide = wide(&sddl);
        let mut descriptor: win::Psd = ptr::null_mut();
        let mut descriptor_size: u32 = 0;
        // SAFETY: sddl_wide is a NUL-terminated UTF-16 SDDL string, SDDL_REVISION_1 is valid, and descriptor/descriptor_size are valid output locations.
        if unsafe {
            win::convert_string_security_descriptor_to_security_descriptor_w(
                sddl_wide.as_ptr(),
                win::SDDL_REVISION_1,
                &mut descriptor,
                &mut descriptor_size,
            )
        } == 0
            || descriptor.is_null()
        {
            return Err(CliError::new(
                "control_pipe_setup_failed",
                "ConvertStringSecurityDescriptorToSecurityDescriptorW failed",
            ));
        }
        let Ok(attributes_length) = u32::try_from(std::mem::size_of::<win::SecurityAttributes>())
        else {
            return Err(CliError::new(
                "control_pipe_setup_failed",
                "SecurityAttributes size exceeds u32",
            ));
        };
        let attributes = win::SecurityAttributes {
            length: attributes_length,
            security_descriptor: descriptor,
            inherit_handle: 0,
        };
        Ok(Self {
            _sid_buffer: buffer,
            sid_ptr,
            descriptor,
            attributes,
        })
    }
}

impl Drop for SecurityContext {
    fn drop(&mut self) {
        if !self.descriptor.is_null() {
            // SAFETY: self.descriptor is a non-null security descriptor allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW with LocalAlloc.
            unsafe {
                win::local_free(self.descriptor);
            }
        }
    }
}

struct ControlArgs {
    pipe_name: String,
    frame_timeout_ms: u32,
}

fn valid_pipe_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 128 {
        return false;
    }
    bytes
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn parse_args(args: &[OsString]) -> Result<ControlArgs, CliError> {
    let mut pipe_name: Option<String> = None;
    let mut frame_timeout: Option<i64> = None;
    let mut index = 0;
    while index < args.len() {
        let raw = args[index]
            .to_str()
            .ok_or_else(|| CliError::new("invalid_arguments", "arguments must be valid UTF-8"))?;
        if raw == "--pipe-name" {
            if pipe_name.is_some() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "duplicate option: --pipe-name",
                ));
            }
            if index + 1 >= args.len() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "missing value for --pipe-name",
                ));
            }
            let value = args[index + 1].to_str().ok_or_else(|| {
                CliError::new(
                    "invalid_current_user_control_pipe",
                    "pipe name must be valid UTF-8",
                )
            })?;
            pipe_name = Some(value.to_string());
            index += 2;
            continue;
        }
        if raw == "--frame-timeout-ms" {
            if frame_timeout.is_some() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "duplicate option: --frame-timeout-ms",
                ));
            }
            if index + 1 >= args.len() {
                return Err(CliError::new(
                    "invalid_arguments",
                    "missing value for --frame-timeout-ms",
                ));
            }
            let value_text = args[index + 1].to_str().ok_or_else(|| {
                CliError::new(
                    "invalid_current_user_control_pipe",
                    "frame timeout must be valid UTF-8",
                )
            })?;
            let parsed = value_text.parse::<i64>().map_err(|_| {
                CliError::new(
                    "invalid_current_user_control_pipe",
                    "frame timeout must be an integer",
                )
            })?;
            frame_timeout = Some(parsed);
            index += 2;
            continue;
        }
        return Err(CliError::new(
            "invalid_arguments",
            format!("unexpected argument: {}", raw),
        ));
    }
    let pipe_name = pipe_name.ok_or_else(|| {
        CliError::new("invalid_arguments", "missing required option: --pipe-name")
    })?;
    let frame_timeout = frame_timeout.unwrap_or(10_000);
    if !valid_pipe_name(&pipe_name) || !(100..=60_000).contains(&frame_timeout) {
        return Err(CliError::new(
            "invalid_current_user_control_pipe",
            "invalid current user control pipe parameters",
        ));
    }
    if !std::env::var("OS")
        .map(|value| value.eq_ignore_ascii_case("Windows_NT"))
        .unwrap_or(false)
    {
        return Err(CliError::new(
            "invalid_current_user_control_pipe",
            "current user control pipe requires Windows_NT",
        ));
    }
    let Ok(frame_timeout_ms) = u32::try_from(frame_timeout) else {
        return Err(CliError::new(
            "invalid_current_user_control_pipe",
            "frame timeout exceeds u32",
        ));
    };
    Ok(ControlArgs {
        pipe_name,
        frame_timeout_ms,
    })
}

fn create_event() -> Result<HandleGuard, CliError> {
    // SAFETY: CreateEventW accepts null security-attributes and name pointers, and manual-reset/initial-state values 1/0 are valid flags.
    let raw = unsafe { win::create_event_w(ptr::null(), 1, 0, ptr::null()) };
    HandleGuard::new(raw).ok_or_else(|| {
        CliError::new(
            "control_pipe_setup_failed",
            "CreateEventW failed for control pipe",
        )
    })
}

fn win32_runtime_error(code: &'static str, context: &str) -> CliError {
    // SAFETY: GetLastError reads thread-local state and takes no arguments.
    let error = unsafe { win::get_last_error() };
    CliError::new(
        code,
        format!("{} failed with win32 error {}", context, error),
    )
}

fn revalidate_client_sid(pipe: win::Handle, expected_sid: win::Psid) -> bool {
    // SAFETY: pipe is a live connected server pipe handle, the Win32 token/impersonation calls receive valid handles and initialized out-pointers, and the temporary thread token is closed before RevertToSelf.
    unsafe {
        if win::impersonate_named_pipe_client(pipe) == 0 {
            let _ = win::revert_to_self();
            return false;
        }
        let mut token: win::Handle = 0;
        let opened =
            win::open_thread_token(win::get_current_thread(), win::TOKEN_QUERY, 1, &mut token) != 0
                && token != 0
                && token != win::INVALID_HANDLE_VALUE;
        let matched = if opened {
            match token_user_buffer(token) {
                Some(buffer) if !buffer.is_empty() && buffer[0] != 0 => {
                    win::equal_sid(buffer[0] as win::Psid, expected_sid) != 0
                }
                _ => false,
            }
        } else {
            false
        };
        if opened {
            let _ = win::close_handle(token);
        }
        let _ = win::revert_to_self();
        matched
    }
}

fn new_connection_id() -> Result<String, CliError> {
    let mut guid = win::Guid {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };
    // SAFETY: guid is a valid writable 16-byte GUID structure.
    let hr = unsafe { win::co_create_guid(&mut guid) };
    if hr < 0 {
        return Err(CliError::new(
            "control_pipe_setup_failed",
            format!(
                "CoCreateGuid failed with HRESULT 0x{:08X}",
                hr.cast_unsigned()
            ),
        ));
    }
    let mut output = format!("{:08x}{:04x}{:04x}", guid.data1, guid.data2, guid.data3);
    for byte in guid.data4 {
        output.push_str(&format!("{:02x}", byte));
    }
    Ok(output)
}

enum Inbound {
    Line(String),
    Eof,
}

fn start_stdin_reader(eof_event: win::Handle) -> Result<Receiver<Inbound>, CliError> {
    let (sender, receiver) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("GameBuddyControlStdin".to_string())
        .spawn(move || {
            let mut reader = json::LineReader::new(std::io::stdin());
            loop {
                match reader.read_line() {
                    Ok(Some(bytes)) => {
                        let line = String::from_utf8_lossy(&bytes).into_owned();
                        if sender.send(Inbound::Line(line)).is_err() {
                            break;
                        }
                    }
                    Ok(None) | Err(_) => {
                        let _ = sender.send(Inbound::Eof);
                        // SAFETY: eof_event is a live event handle created by create_event and kept open for the lifetime of this reader thread.
                        unsafe {
                            win::set_event(eof_event);
                        }
                        break;
                    }
                }
            }
        });
    if spawned.is_err() {
        return Err(CliError::new(
            "control_pipe_setup_failed",
            "failed to start control stdin reader",
        ));
    }
    Ok(receiver)
}

enum ConnectOutcome {
    Connected,
    StdinEof,
}

fn connect_named_pipe(
    pipe: win::Handle,
    io_event: win::Handle,
    eof_event: win::Handle,
) -> Result<ConnectOutcome, CliError> {
    // SAFETY: pipe, io_event, and eof_event are live Win32 handles owned by run(), and overlapped stays alive for every call in this block.
    unsafe {
        win::reset_event(io_event);
        let mut overlapped = win::Overlapped {
            h_event: io_event,
            ..Default::default()
        };
        let ok = win::connect_named_pipe(pipe, &mut overlapped);
        if ok != 0 {
            return Ok(ConnectOutcome::Connected);
        }
        let error = win::get_last_error();
        if error == win::ERROR_PIPE_CONNECTED {
            return Ok(ConnectOutcome::Connected);
        }
        if error != win::ERROR_IO_PENDING {
            return Err(win32_runtime_error(
                "control_pipe_connect_failed",
                "ConnectNamedPipe",
            ));
        }
        let handles = [io_event, eof_event];
        let wait = win::wait_for_multiple_objects(2, handles.as_ptr(), 0, win::INFINITE);
        if wait == win::WAIT_OBJECT_0 + 1 {
            win::cancel_io_ex(pipe, &mut overlapped);
            let mut ignored = 0u32;
            win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
            return Ok(ConnectOutcome::StdinEof);
        }
        if wait != win::WAIT_OBJECT_0 {
            win::cancel_io_ex(pipe, &mut overlapped);
            let mut ignored = 0u32;
            win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
            return Err(CliError::new(
                "control_pipe_connect_failed",
                format!("WaitForMultipleObjects returned {}", wait),
            ));
        }
        let mut ignored = 0u32;
        if win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 0) != 0 {
            return Ok(ConnectOutcome::Connected);
        }
        let result_error = win::get_last_error();
        if result_error == win::ERROR_PIPE_CONNECTED {
            return Ok(ConnectOutcome::Connected);
        }
        Err(CliError::new(
            "control_pipe_connect_failed",
            format!(
                "GetOverlappedResult(ConnectNamedPipe) failed with win32 error {}",
                result_error
            ),
        ))
    }
}

enum ByteRead {
    Data(u8),
    Eof,
    StdinEof,
    Timeout,
    Error,
}

fn read_one_byte(
    pipe: win::Handle,
    io_event: win::Handle,
    eof_event: win::Handle,
    remaining_ms: u32,
) -> ByteRead {
    // SAFETY: pipe, io_event, and eof_event are live Win32 handles, overlapped is initialized with a valid event handle and remains alive for every call in this block, and byte is a valid one-byte output buffer.
    unsafe {
        if win::wait_for_single_object(eof_event, 0) == win::WAIT_OBJECT_0 {
            return ByteRead::StdinEof;
        }
        win::reset_event(io_event);
        let mut byte: u8 = 0;
        let mut overlapped = win::Overlapped {
            h_event: io_event,
            ..Default::default()
        };
        let ok = win::read_file(
            pipe,
            &mut byte as *mut u8 as *mut c_void,
            1,
            ptr::null_mut(),
            &mut overlapped,
        );
        let mut transferred = 0u32;
        if ok != 0 {
            if win::get_overlapped_result(pipe, &mut overlapped, &mut transferred, 0) != 0 {
                return if transferred == 0 {
                    ByteRead::Eof
                } else {
                    ByteRead::Data(byte)
                };
            }
            let error = win::get_last_error();
            if error == win::ERROR_BROKEN_PIPE
                || error == win::ERROR_PIPE_NOT_CONNECTED
                || error == win::ERROR_NO_DATA
            {
                return ByteRead::Eof;
            }
            return ByteRead::Error;
        }
        let error = win::get_last_error();
        if error == win::ERROR_BROKEN_PIPE
            || error == win::ERROR_PIPE_NOT_CONNECTED
            || error == win::ERROR_NO_DATA
        {
            return ByteRead::Eof;
        }
        if error != win::ERROR_IO_PENDING {
            return ByteRead::Error;
        }
        let handles = [io_event, eof_event];
        let wait = win::wait_for_multiple_objects(2, handles.as_ptr(), 0, remaining_ms);
        if wait == win::WAIT_OBJECT_0 + 1 {
            win::cancel_io_ex(pipe, &mut overlapped);
            let mut ignored = 0u32;
            win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
            return ByteRead::StdinEof;
        }
        if wait == win::WAIT_TIMEOUT {
            win::cancel_io_ex(pipe, &mut overlapped);
            let mut ignored = 0u32;
            win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
            return ByteRead::Timeout;
        }
        if wait != win::WAIT_OBJECT_0 {
            win::cancel_io_ex(pipe, &mut overlapped);
            let mut ignored = 0u32;
            win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
            return ByteRead::Error;
        }
        if win::get_overlapped_result(pipe, &mut overlapped, &mut transferred, 0) != 0 {
            return if transferred == 0 {
                ByteRead::Eof
            } else {
                ByteRead::Data(byte)
            };
        }
        let result_error = win::get_last_error();
        if result_error == win::ERROR_BROKEN_PIPE
            || result_error == win::ERROR_PIPE_NOT_CONNECTED
            || result_error == win::ERROR_NO_DATA
        {
            return ByteRead::Eof;
        }
        if result_error == win::ERROR_OPERATION_ABORTED {
            return ByteRead::StdinEof;
        }
        ByteRead::Error
    }
}

enum FrameRead {
    Line(Option<String>),
    StdinEof,
    Timeout,
    Invalid,
    Error,
}

fn read_bounded_frame(
    pipe: win::Handle,
    timeout_ms: u32,
    io_event: win::Handle,
    eof_event: win::Handle,
) -> FrameRead {
    let started = Instant::now();
    let total_us = u128::from(timeout_ms) * 1000;
    let mut payload: Vec<u8> = Vec::new();
    let mut saw_cr = false;
    loop {
        let elapsed_us = started.elapsed().as_micros();
        if elapsed_us >= total_us {
            return FrameRead::Timeout;
        }
        let remaining_us = total_us - elapsed_us;
        let Ok(remaining_ms) = u32::try_from(remaining_us / 1000) else {
            return FrameRead::Timeout;
        };
        if remaining_ms == 0 {
            return FrameRead::Timeout;
        }
        match read_one_byte(pipe, io_event, eof_event, remaining_ms) {
            ByteRead::Eof => {
                if payload.is_empty() && !saw_cr {
                    return FrameRead::Line(None);
                }
                return FrameRead::Invalid;
            }
            ByteRead::Data(value) => {
                if saw_cr {
                    if value != b'\n' {
                        return FrameRead::Invalid;
                    }
                    break;
                }
                if value == b'\n' {
                    break;
                }
                if value == b'\r' {
                    saw_cr = true;
                    continue;
                }
                if payload.len() >= FRAME_PAYLOAD_LIMIT {
                    return FrameRead::Invalid;
                }
                payload.push(value);
            }
            ByteRead::StdinEof => return FrameRead::StdinEof,
            ByteRead::Timeout => return FrameRead::Timeout,
            ByteRead::Error => return FrameRead::Error,
        }
    }
    match String::from_utf8(payload) {
        Ok(line) => FrameRead::Line(Some(line)),
        Err(_) => FrameRead::Invalid,
    }
}

fn write_pipe_line(pipe: win::Handle, line: &str, io_event: win::Handle) -> Result<(), CliError> {
    let payload = format!("{}\r\n", line).into_bytes();
    let mut offset = 0usize;
    while offset < payload.len() {
        let Ok(remaining) = u32::try_from(payload.len() - offset) else {
            return Err(CliError::new(
                "control_pipe_write_failed",
                "reply exceeds WriteFile byte limit",
            ));
        };
        // SAFETY: pipe and io_event are live Win32 handles, overlapped is initialized with a valid event handle and remains alive for every call in this block, and the payload slice is valid for remaining bytes.
        unsafe {
            win::reset_event(io_event);
            let mut overlapped = win::Overlapped {
                h_event: io_event,
                ..Default::default()
            };
            let ok = win::write_file(
                pipe,
                payload[offset..].as_ptr() as *const c_void,
                remaining,
                ptr::null_mut(),
                &mut overlapped,
            );
            let mut transferred = 0u32;
            if ok == 0 {
                let error = win::get_last_error();
                if error != win::ERROR_IO_PENDING {
                    return Err(CliError::new(
                        "control_pipe_write_failed",
                        format!("WriteFile failed with win32 error {}", error),
                    ));
                }
                let wait = win::wait_for_single_object(io_event, win::INFINITE);
                if wait != win::WAIT_OBJECT_0 {
                    win::cancel_io_ex(pipe, &mut overlapped);
                    let mut ignored = 0u32;
                    win::get_overlapped_result(pipe, &mut overlapped, &mut ignored, 1);
                    return Err(CliError::new(
                        "control_pipe_write_failed",
                        format!("WaitForSingleObject(WriteFile) returned {}", wait),
                    ));
                }
            }
            if win::get_overlapped_result(pipe, &mut overlapped, &mut transferred, 0) == 0 {
                let error = win::get_last_error();
                return Err(CliError::new(
                    "control_pipe_write_failed",
                    format!(
                        "GetOverlappedResult(WriteFile) failed with win32 error {}",
                        error
                    ),
                ));
            }
            if transferred == 0 {
                return Err(CliError::new(
                    "control_pipe_write_failed",
                    "WriteFile transferred zero bytes",
                ));
            }
            offset += transferred as usize;
        }
    }
    Ok(())
}

fn write_stdout_line(line: &str) -> std::io::Result<()> {
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    output.write_all(line.as_bytes())?;
    output.write_all(b"\r\n")?;
    output.flush()
}

fn frame_line_json(connection_id: &str, line: &str) -> String {
    format!(
        "{{\"connectionId\":{},\"line\":{}}}",
        json_string_ps(connection_id),
        json_string_ps(line)
    )
}

fn parse_reply_envelope(response: &str, connection_id: &str) -> Result<String, ()> {
    let value = json::parse(response)?;
    let entries = value.as_object().ok_or(())?;
    let remote_id = entries
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("connectionId"))
        .map(|(_, value)| value)
        .and_then(|value| value.as_string())
        .ok_or(())?;
    if !remote_id.eq_ignore_ascii_case(connection_id) {
        return Err(());
    }
    let reply = entries
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("reply"))
        .map(|(_, value)| value)
        .ok_or(())?;
    if matches!(reply, json::Value::Null) {
        return Err(());
    }
    Ok(reply.compact_ps())
}

enum ConnectionOutcome {
    Disconnected,
    StdinEof,
}

fn serve_connection(
    pipe: win::Handle,
    connection_id: &str,
    frame_timeout_ms: u32,
    security: &SecurityContext,
    io_event: win::Handle,
    eof_event: win::Handle,
    receiver: &Receiver<Inbound>,
) -> Result<ConnectionOutcome, CliError> {
    let mut sid_validated = false;
    loop {
        match read_bounded_frame(pipe, frame_timeout_ms, io_event, eof_event) {
            FrameRead::Line(None) => return Ok(ConnectionOutcome::Disconnected),
            FrameRead::Line(Some(line)) => {
                if !sid_validated {
                    if !revalidate_client_sid(pipe, security.sid_ptr) {
                        return Err(CliError::new(
                            "client_sid_revalidation_failed",
                            "client sid revalidation failed",
                        ));
                    }
                    sid_validated = true;
                }
                let frame = frame_line_json(connection_id, &line);
                if write_stdout_line(&frame).is_err() {
                    return Err(CliError::new(
                        "control_pipe_stdout_failed",
                        "failed to write control frame to stdout",
                    ));
                }
                let response = match receiver.recv() {
                    Ok(Inbound::Line(line)) => line,
                    Ok(Inbound::Eof) | Err(_) => return Ok(ConnectionOutcome::StdinEof),
                };
                let reply_json = match parse_reply_envelope(&response, connection_id) {
                    Ok(value) => value,
                    Err(_) => {
                        return Err(CliError::new(
                            "control_broker_frame_invalid",
                            "invalid control broker frame",
                        ));
                    }
                };
                write_pipe_line(pipe, &reply_json, io_event)?;
            }
            FrameRead::StdinEof => return Ok(ConnectionOutcome::StdinEof),
            FrameRead::Timeout => {
                return Err(CliError::new(
                    "control_client_frame_timeout",
                    "control client frame timed out",
                ));
            }
            FrameRead::Invalid => {
                return Err(CliError::new(
                    "control_client_frame_invalid",
                    "control client frame invalid",
                ));
            }
            FrameRead::Error => {
                return Err(CliError::new(
                    "control_client_frame_invalid",
                    "control client frame read failed",
                ));
            }
        }
    }
}

pub(crate) fn run(args: &[OsString]) -> Result<i32, CliError> {
    let control_args = parse_args(args)?;
    let security = SecurityContext::new()?;
    let eof_event = create_event()?;
    let io_event = create_event()?;
    let receiver = start_stdin_reader(eof_event.raw())?;
    let pipe_full_name = format!(r"\\.\pipe\{}", control_args.pipe_name);
    let name_wide = wide(&pipe_full_name);
    let runtime_result = (|| -> Result<(), CliError> {
        loop {
            // SAFETY: eof_event is a live event handle owned by this function.
            if unsafe { win::wait_for_single_object(eof_event.raw(), 0) } == win::WAIT_OBJECT_0 {
                return Ok(());
            }
            // SAFETY: name_wide is a NUL-terminated UTF-16 pipe name, the creation flags and buffer sizes are valid constants, and security.attributes points to a live security descriptor.
            let pipe_raw = unsafe {
                win::create_named_pipe_w(
                    name_wide.as_ptr(),
                    win::PIPE_ACCESS_DUPLEX
                        | win::FILE_FLAG_OVERLAPPED
                        | win::FILE_FLAG_FIRST_PIPE_INSTANCE,
                    win::PIPE_REJECT_REMOTE_CLIENTS
                        | win::PIPE_TYPE_BYTE
                        | win::PIPE_READMODE_BYTE
                        | win::PIPE_WAIT,
                    1,
                    16_384,
                    16_384,
                    0,
                    &security.attributes,
                )
            };
            let pipe = HandleGuard::new(pipe_raw).ok_or_else(|| {
                win32_runtime_error("control_pipe_create_failed", "CreateNamedPipeW")
            })?;
            match connect_named_pipe(pipe.raw(), io_event.raw(), eof_event.raw())? {
                ConnectOutcome::StdinEof => return Ok(()),
                ConnectOutcome::Connected => {}
            }
            let connection_id = new_connection_id()?;
            match serve_connection(
                pipe.raw(),
                &connection_id,
                control_args.frame_timeout_ms,
                &security,
                io_event.raw(),
                eof_event.raw(),
                &receiver,
            )? {
                ConnectionOutcome::StdinEof => return Ok(()),
                ConnectionOutcome::Disconnected => {}
            }
            drop(pipe);
        }
    })();
    match runtime_result {
        Ok(()) => Ok(0),
        Err(error) => {
            eprintln!("{}", crate::error_json(&error));
            Ok(1)
        }
    }
}
