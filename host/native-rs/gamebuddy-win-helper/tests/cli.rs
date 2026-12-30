#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::ffi::{OsStr, OsString, c_void};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread::{self, JoinHandle, sleep};
use std::time::{Duration, Instant, SystemTime};

const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const OPEN_EXISTING: u32 = 3;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
const INVALID_HANDLE_VALUE: isize = -1;
const TH32CS_SNAPPROCESS: u32 = 0x2;
const PROCESS_TERMINATE: u32 = 0x0001;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateFileW(
        path: *const u16,
        desired_access: u32,
        share_mode: u32,
        security_attributes: *const c_void,
        creation_disposition: u32,
        flags_and_attributes: u32,
        template_file: isize,
    ) -> isize;

    fn DeviceIoControl(
        device: isize,
        io_control_code: u32,
        in_buffer: *const c_void,
        in_buffer_size: u32,
        out_buffer: *mut c_void,
        out_buffer_size: u32,
        bytes_returned: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;

    fn CloseHandle(handle: isize) -> i32;

    fn GetLastError() -> u32;

    fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;

    fn Process32FirstW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;

    fn Process32NextW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;

    fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;

    fn TerminateProcess(process: isize, exit_code: u32) -> i32;

    fn WriteFile(
        file: isize,
        buffer: *const c_void,
        bytes_to_write: u32,
        bytes_written: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;

    fn ReadFile(
        file: isize,
        buffer: *mut c_void,
        bytes_to_read: u32,
        bytes_read: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;

    fn CreateMutexW(mutex_attributes: *const c_void, initial_owner: i32, name: *const u16)
    -> isize;
}

#[repr(C)]
struct ProcessEntry32W {
    dw_size: u32,
    cnt_usage: u32,
    th32_process_id: u32,
    th32_default_heap_id: usize,
    th32_module_id: u32,
    cnt_threads: u32,
    th32_parent_process_id: u32,
    pc_pri_class_base: i32,
    dw_flags: u32,
    sz_exe_file: [u16; 260],
}

#[link(name = "ws2_32")]
unsafe extern "system" {
    fn WSAStartup(version_requested: u16, data: *mut c_void) -> i32;
    fn WSACleanup() -> i32;
    fn socket(address_family: i32, socket_type: i32, protocol: i32) -> usize;
    fn bind(socket_handle: usize, name: *const c_void, name_length: i32) -> i32;
    fn closesocket(socket_handle: usize) -> i32;
    fn WSAGetLastError() -> i32;
}

#[derive(Debug, Clone, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Number(i64),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    fn field(&self, key: &str) -> &Json {
        match self {
            Json::Object(entries) => entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value)
                .unwrap_or_else(|| panic!("missing JSON field {}", key)),
            other => panic!("expected object, got {:?}", other),
        }
    }

    fn as_str(&self) -> &str {
        match self {
            Json::String(value) => value,
            other => panic!("expected string, got {:?}", other),
        }
    }

    fn as_u64(&self) -> u64 {
        match self {
            Json::Number(value) if *value >= 0 => (*value).cast_unsigned(),
            other => panic!("expected unsigned number, got {:?}", other),
        }
    }

    fn as_bool(&self) -> bool {
        match self {
            Json::Bool(value) => *value,
            other => panic!("expected bool, got {:?}", other),
        }
    }

    fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }

    fn as_array(&self) -> &[Json] {
        match self {
            Json::Array(values) => values,
            other => panic!("expected array, got {:?}", other),
        }
    }
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn parse(mut self) -> Json {
        self.skip_whitespace();
        let value = self.parse_value();
        self.skip_whitespace();
        assert_eq!(self.pos, self.bytes.len(), "trailing JSON bytes");
        value
    }

    fn skip_whitespace(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n')
        {
            self.pos += 1;
        }
    }

    fn parse_value(&mut self) -> Json {
        self.skip_whitespace();
        match self.bytes.get(self.pos).copied() {
            Some(b'{') => self.parse_object(),
            Some(b'[') => self.parse_array(),
            Some(b'"') => Json::String(self.parse_string()),
            Some(b't') => {
                self.expect_literal("true");
                Json::Bool(true)
            }
            Some(b'f') => {
                self.expect_literal("false");
                Json::Bool(false)
            }
            Some(b'n') => {
                self.expect_literal("null");
                Json::Null
            }
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number(),
            other => panic!("unexpected JSON byte {:?}", other),
        }
    }

    fn expect_literal(&mut self, literal: &str) {
        assert!(
            self.bytes[self.pos..].starts_with(literal.as_bytes()),
            "expected JSON literal {}",
            literal
        );
        self.pos += literal.len();
    }

    fn parse_object(&mut self) -> Json {
        assert_eq!(self.bytes[self.pos], b'{');
        self.pos += 1;
        self.skip_whitespace();
        let mut entries = Vec::new();
        if self.bytes.get(self.pos) == Some(&b'}') {
            self.pos += 1;
            return Json::Object(entries);
        }
        loop {
            self.skip_whitespace();
            assert_eq!(self.bytes.get(self.pos), Some(&b'"'));
            let key = self.parse_string();
            self.skip_whitespace();
            assert_eq!(self.bytes.get(self.pos), Some(&b':'));
            self.pos += 1;
            let value = self.parse_value();
            entries.push((key, value));
            self.skip_whitespace();
            match self.bytes.get(self.pos) {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    break;
                }
                other => panic!("unexpected JSON object delimiter {:?}", other),
            }
        }
        Json::Object(entries)
    }

    fn parse_array(&mut self) -> Json {
        assert_eq!(self.bytes[self.pos], b'[');
        self.pos += 1;
        self.skip_whitespace();
        let mut values = Vec::new();
        if self.bytes.get(self.pos) == Some(&b']') {
            self.pos += 1;
            return Json::Array(values);
        }
        loop {
            let value = self.parse_value();
            values.push(value);
            self.skip_whitespace();
            match self.bytes.get(self.pos) {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    break;
                }
                other => panic!("unexpected JSON array delimiter {:?}", other),
            }
        }
        Json::Array(values)
    }

    fn parse_string(&mut self) -> String {
        assert_eq!(self.bytes[self.pos], b'"');
        self.pos += 1;
        let mut output = String::new();
        loop {
            let byte = *self
                .bytes
                .get(self.pos)
                .unwrap_or_else(|| panic!("unterminated JSON string"));
            if byte == b'"' {
                self.pos += 1;
                break;
            }
            if byte == b'\\' {
                self.pos += 1;
                let escaped = *self.bytes.get(self.pos).expect("truncated escape");
                self.pos += 1;
                match escaped {
                    b'"' => output.push('"'),
                    b'\\' => output.push('\\'),
                    b'/' => output.push('/'),
                    b'b' => output.push('\u{08}'),
                    b'f' => output.push('\u{0C}'),
                    b'n' => output.push('\n'),
                    b'r' => output.push('\r'),
                    b't' => output.push('\t'),
                    b'u' => {
                        let first = self.parse_hex4();
                        if (0xD800..=0xDBFF).contains(&first) {
                            assert_eq!(self.bytes.get(self.pos), Some(&b'\\'));
                            assert_eq!(self.bytes.get(self.pos + 1), Some(&b'u'));
                            self.pos += 2;
                            let second = self.parse_hex4();
                            let combined = 0x10000
                                + (((first - 0xD800) as u32) << 10)
                                + (second - 0xDC00) as u32;
                            output.push(char::from_u32(combined).expect("valid surrogate pair"));
                        } else {
                            output.push(char::from_u32(first as u32).expect("valid BMP scalar"));
                        }
                    }
                    other => panic!("unsupported JSON escape {}", other),
                }
                continue;
            }
            let remaining =
                std::str::from_utf8(&self.bytes[self.pos..]).expect("valid UTF-8 in JSON string");
            let ch = remaining.chars().next().expect("character available");
            output.push(ch);
            self.pos += ch.len_utf8();
        }
        output
    }

    fn parse_hex4(&mut self) -> u16 {
        let slice = self
            .bytes
            .get(self.pos..self.pos + 4)
            .expect("four hex digits");
        let text = std::str::from_utf8(slice).expect("hex utf8");
        let value = u16::from_str_radix(text, 16).expect("valid hex");
        self.pos += 4;
        value
    }

    fn parse_number(&mut self) -> Json {
        let start = self.pos;
        if self.bytes.get(self.pos) == Some(&b'-') {
            self.pos += 1;
        }
        while matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).expect("utf8 number");
        Json::Number(text.parse::<i64>().expect("integer number"))
    }
}

fn wide(path: &Path) -> Vec<u16> {
    let mut value: Vec<u16> = path.as_os_str().encode_wide().collect();
    value.push(0);
    value
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("gbwh-{}-{}-{}", std::process::id(), tag, unique));
        fs::create_dir_all(&path).expect("create temp dir");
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

fn invoke_text(args: &[OsString]) -> Output {
    let program = env!("CARGO_BIN_EXE_gamebuddy-win-helper");
    Command::new(program)
        .args(args)
        .output()
        .expect("spawn helper binary")
}

fn invoke(args: &[OsString]) -> (bool, Json) {
    let output: Output = invoke_text(args);
    let stdout = String::from_utf8(output.stdout).expect("stdout must be UTF-8");
    let trimmed = stdout.trim_end_matches(['\r', '\n']);
    assert!(
        !trimmed.contains('\n') && !trimmed.contains('\r'),
        "stdout must be a single line, got: {:?}",
        stdout
    );
    assert!(
        !trimmed.is_empty(),
        "stdout must contain JSON; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let parsed = Parser::new(trimmed).parse();
    (output.status.success(), parsed)
}

fn args(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

fn args_os(values: &[&OsStr]) -> Vec<OsString> {
    values.iter().map(|value| value.to_os_string()).collect()
}

fn system32_exe(name: &str) -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| String::from("C:\\Windows"));
    let path = PathBuf::from(root).join("System32").join(name);
    assert!(
        path.is_file(),
        "required system executable missing: {}",
        path.display()
    );
    path
}

fn write_cscript(temp: &TempDir, name: &str, output_line: &str, exit_code: u32) -> PathBuf {
    let script = temp.path().join(name);
    let content = format!(
        "WScript.StdOut.WriteLine \"{}\"\r\nWScript.Quit {}\r\n",
        output_line, exit_code
    );
    fs::write(&script, content).expect("write cscript fixture");
    script
}

fn wide_str(text: &str) -> Vec<u16> {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    units
}

fn wire_json_string(value: &str) -> String {
    let mut output = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            other => output.push(other),
        }
    }
    output.push('"');
    output
}

fn request_id(seed: u64) -> String {
    format!("00000000-0000-0000-0000-{:012x}", seed)
}

fn unique_mutex_name(tag: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        r"Local\GameBuddy.Host.gbtest-{}-{}-{}",
        std::process::id(),
        tag,
        unique
    )
}

fn unique_pipe_name(tag: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("gbwh-{}-{}-{}", std::process::id(), tag, unique)
}

fn broker_command(
    id: &str,
    op: &str,
    name: &str,
    timeout_ms: u32,
    target_id: Option<&str>,
) -> String {
    let mut line = format!(
        "{{\"id\":{},\"op\":{},\"name\":{},\"timeoutMs\":{}",
        wire_json_string(id),
        wire_json_string(op),
        wire_json_string(name),
        timeout_ms
    );
    if let Some(target_id) = target_id {
        line.push_str(&format!(",\"targetId\":{}", wire_json_string(target_id)));
    }
    line.push('}');
    line
}

struct ChildLines {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    reader: Option<JoinHandle<()>>,
}

impl ChildLines {
    fn spawn(args: &[&str]) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_gamebuddy-win-helper"))
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn helper");
        let stdin = child.stdin.take().expect("helper stdin");
        let stdout = child.stdout.take().expect("helper stdout");
        let (sender, receiver) = mpsc::channel();
        let reader = thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
                        if sender.send(trimmed).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            child,
            stdin: Some(stdin),
            lines: receiver,
            reader: Some(reader),
        }
    }

    fn send_line(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("helper stdin open");
        stdin
            .write_all(line.as_bytes())
            .expect("write helper stdin");
        stdin.write_all(b"\n").expect("write helper newline");
        stdin.flush().expect("flush helper stdin");
    }

    fn expect_no_more_output(&self) {
        match self.lines.recv_timeout(Duration::from_secs(2)) {
            Err(RecvTimeoutError::Disconnected) => {}
            Err(RecvTimeoutError::Timeout) => panic!("helper stdout reader did not finish"),
            Ok(line) => panic!("unexpected extra helper stdout line: {:?}", line),
        }
    }

    fn read_line(&self) -> String {
        self.lines
            .recv_timeout(Duration::from_secs(10))
            .expect("timed out waiting for helper stdout line")
    }

    fn read_json(&self) -> Json {
        let line = self.read_line();
        Parser::new(&line).parse()
    }

    fn close_stdin(&mut self) {
        self.stdin.take();
    }

    fn wait_exit(&mut self, timeout: Duration) -> std::process::ExitStatus {
        let deadline = Instant::now() + timeout;
        loop {
            match self.child.try_wait().expect("try_wait helper") {
                Some(status) => return status,
                None => {
                    if Instant::now() >= deadline {
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        panic!("helper did not exit within {:?}", timeout);
                    }
                    sleep(Duration::from_millis(20));
                }
            }
        }
    }
}

impl Drop for ChildLines {
    fn drop(&mut self) {
        self.stdin.take();
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

fn create_pipe_client(pipe_name: &str) -> isize {
    let path = format!(r"\\.\pipe\{}", pipe_name);
    let path_wide = wide_str(&path);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // SAFETY: path_wide is a NUL-terminated UTF-16 pipe path, the access/share/disposition values are valid, and a null security-attributes pointer is allowed.
        let handle = unsafe {
            CreateFileW(
                path_wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                ptr::null(),
                OPEN_EXISTING,
                0,
                0,
            )
        };
        if handle != INVALID_HANDLE_VALUE {
            return handle;
        }
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { GetLastError() };
        if Instant::now() >= deadline {
            panic!(
                "CreateFileW named pipe client failed with win32 error {}",
                error
            );
        }
        sleep(Duration::from_millis(20));
    }
}

fn pipe_write_all(handle: isize, bytes: &[u8]) {
    let mut offset = 0usize;
    while offset < bytes.len() {
        let mut written = 0u32;
        let remaining = u32::try_from(bytes.len() - offset).expect("pipe write chunk fits u32");
        // SAFETY: handle is a live pipe handle, the remaining bytes slice is valid for remaining bytes, and written is a valid output location.
        let ok = unsafe {
            WriteFile(
                handle,
                bytes[offset..].as_ptr() as *const c_void,
                remaining,
                &mut written,
                ptr::null_mut(),
            )
        };
        assert!(
            ok != 0 && written > 0,
            "WriteFile to control pipe failed with win32 error {}",
            // SAFETY: GetLastError reads thread-local state and takes no arguments.
            unsafe { GetLastError() }
        );
        offset += written as usize;
    }
}

fn pipe_read_line(handle: isize) -> String {
    let mut bytes = Vec::new();
    loop {
        let mut chunk = [0u8; 256];
        let mut read = 0u32;
        let chunk_len = u32::try_from(chunk.len()).expect("pipe read chunk fits u32");
        // SAFETY: handle is a live pipe handle, chunk is writable for chunk_len bytes, and read is a valid output location.
        let ok = unsafe {
            ReadFile(
                handle,
                chunk.as_mut_ptr() as *mut c_void,
                chunk_len,
                &mut read,
                ptr::null_mut(),
            )
        };
        assert!(
            ok != 0,
            "ReadFile from control pipe failed with win32 error {}",
            // SAFETY: GetLastError reads thread-local state and takes no arguments.
            unsafe { GetLastError() }
        );
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..read as usize]);
        if bytes.contains(&b'\n') {
            break;
        }
    }
    String::from_utf8(bytes).expect("control pipe reply must be UTF-8")
}

fn snapshot_processes() -> Vec<(u32, u32, String)> {
    // SAFETY: CreateToolhelp32Snapshot takes scalar flag and process-id values and returns a snapshot handle.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Vec::new();
    }
    // SAFETY: ProcessEntry32W is a #[repr(C)] struct of scalar fields and a u16 array, so zeroed() is a valid value.
    let mut entry: ProcessEntry32W = unsafe { std::mem::zeroed() };
    entry.dw_size = u32::try_from(std::mem::size_of::<ProcessEntry32W>())
        .expect("ProcessEntry32W size fits u32");
    let mut rows = Vec::new();
    // SAFETY: snapshot is a live snapshot handle and entry is a valid writable ProcessEntry32W.
    let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) };
    while ok != 0 {
        let end = entry
            .sz_exe_file
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(entry.sz_exe_file.len());
        let name = String::from_utf16_lossy(&entry.sz_exe_file[..end]);
        rows.push((entry.th32_process_id, entry.th32_parent_process_id, name));
        // SAFETY: snapshot is a live snapshot handle and entry is a valid writable ProcessEntry32W.
        ok = unsafe { Process32NextW(snapshot, &mut entry) };
    }
    // SAFETY: snapshot is a live snapshot handle returned by CreateToolhelp32Snapshot.
    unsafe {
        CloseHandle(snapshot);
    }
    rows
}

fn process_alive(pid: u32) -> bool {
    snapshot_processes()
        .iter()
        .any(|(process_id, _, _)| *process_id == pid)
}

fn wait_for_ping_child(parent_pid: u32) -> Option<u32> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        for (process_id, parent, name) in snapshot_processes() {
            if parent == parent_pid && name.eq_ignore_ascii_case("ping.exe") {
                return Some(process_id);
            }
        }
        if Instant::now() >= deadline {
            return None;
        }
        sleep(Duration::from_millis(25));
    }
}

fn create_junction(link: &Path, target: &Path) -> Result<(), String> {
    let substitute: Vec<u16> = OsStr::new("\\??\\")
        .encode_wide()
        .chain(target.as_os_str().encode_wide())
        .collect();
    let print: Vec<u16> = target.as_os_str().encode_wide().collect();

    let name_units = substitute.len() + 1 + print.len() + 1;
    let data_length = 8 + name_units * 2;
    let total_bytes = 8 + data_length;
    let words = total_bytes.div_ceil(8);
    let mut buffer = vec![0u64; words];
    // SAFETY: buffer is a live u64-aligned allocation of words * 8 bytes where words covers total_bytes, and it is uniquely borrowed for mutation.
    let bytes =
        unsafe { std::slice::from_raw_parts_mut(buffer.as_mut_ptr() as *mut u8, total_bytes) };

    let data_length_u16 = u16::try_from(data_length).expect("reparse data length fits u16");
    bytes[0..4].copy_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    bytes[4..6].copy_from_slice(&data_length_u16.to_le_bytes());
    bytes[6..8].copy_from_slice(&0u16.to_le_bytes());

    let substitute_bytes = u16::try_from(substitute.len() * 2).expect("substitute bytes fit u16");
    let print_offset = u16::try_from((substitute.len() + 1) * 2).expect("print offset fits u16");
    let print_bytes = u16::try_from(print.len() * 2).expect("print bytes fit u16");
    bytes[8..10].copy_from_slice(&0u16.to_le_bytes());
    bytes[10..12].copy_from_slice(&substitute_bytes.to_le_bytes());
    bytes[12..14].copy_from_slice(&print_offset.to_le_bytes());
    bytes[14..16].copy_from_slice(&print_bytes.to_le_bytes());

    let mut cursor = 16;
    for unit in substitute.iter().chain(std::iter::once(&0u16)) {
        bytes[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
        cursor += 2;
    }
    for unit in print.iter().chain(std::iter::once(&0u16)) {
        bytes[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
        cursor += 2;
    }
    assert_eq!(cursor, total_bytes);

    let link_wide = wide(link);
    // SAFETY: link_wide is a NUL-terminated UTF-16 path, the access/share/disposition/reparse flags are valid, and a null security-attributes pointer is allowed.
    let handle = unsafe {
        CreateFileW(
            link_wide.as_ptr(),
            GENERIC_WRITE,
            0,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            0,
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(format!("CreateFileW failed with win32 error {}", {
            // SAFETY: GetLastError reads thread-local state and takes no arguments.
            unsafe { GetLastError() }
        }));
    }
    let total_bytes_u32 = u32::try_from(total_bytes).expect("reparse buffer length fits u32");
    let mut returned = 0u32;
    // SAFETY: handle is a live file handle, buffer is readable for total_bytes_u32 bytes, and returned is a valid output location.
    let ok = unsafe {
        DeviceIoControl(
            handle,
            FSCTL_SET_REPARSE_POINT,
            buffer.as_ptr() as *const c_void,
            total_bytes_u32,
            ptr::null_mut(),
            0,
            &mut returned,
            ptr::null_mut(),
        )
    };
    let error = if ok == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        Some(unsafe { GetLastError() })
    } else {
        None
    };
    // SAFETY: handle is a live file handle returned by CreateFileW.
    unsafe {
        CloseHandle(handle);
    }
    if let Some(code) = error {
        return Err(format!("DeviceIoControl failed with win32 error {}", code));
    }
    Ok(())
}

#[repr(C)]
struct SockAddrUn {
    sun_family: u16,
    sun_path: [u8; 108],
}

fn bind_af_unix_socket(path: &Path) -> Result<(usize, bool), String> {
    let path_text = path
        .to_str()
        .ok_or_else(|| String::from("socket path is not UTF-8"))?;
    let path_bytes = path_text.as_bytes();
    if path_bytes.len() >= 108 {
        return Err(format!(
            "socket path length {} exceeds AF_UNIX prerequisite",
            path_bytes.len()
        ));
    }

    let mut wsa_data = [0u64; 64];
    // SAFETY: wsa_data is a valid aligned 512-byte buffer large enough for WSADATA, and 0x0202 is a supported Winsock version request.
    let startup = unsafe { WSAStartup(0x0202, wsa_data.as_mut_ptr() as *mut c_void) };
    if startup != 0 {
        return Err(format!("WSAStartup failed with {}", startup));
    }

    // SAFETY: Winsock has been initialized by the successful WSAStartup call above, and socket takes no pointer arguments.
    let handle = unsafe { socket(1, 1, 0) };
    if handle == usize::MAX {
        // SAFETY: WSAGetLastError reads thread-local Winsock state and takes no arguments.
        let error = unsafe { WSAGetLastError() };
        // SAFETY: Winsock was initialized by the successful WSAStartup call above.
        unsafe {
            WSACleanup();
        }
        return Err(format!("socket(AF_UNIX) failed with {}", error));
    }

    let mut address = SockAddrUn {
        sun_family: 1,
        sun_path: [0u8; 108],
    };
    address.sun_path[..path_bytes.len()].copy_from_slice(path_bytes);
    let address_length =
        i32::try_from(2 + path_bytes.len() + 1).expect("socket path length fits i32");
    // SAFETY: handle is a live socket, address is a fully initialized SockAddrUn whose path length was checked to fit sun_path, and address_length covers the family plus path bytes.
    let result = unsafe {
        bind(
            handle,
            &address as *const SockAddrUn as *const c_void,
            address_length,
        )
    };
    if result != 0 {
        // SAFETY: WSAGetLastError reads thread-local Winsock state and takes no arguments.
        let error = unsafe { WSAGetLastError() };
        // SAFETY: handle is a live socket and Winsock is initialized.
        unsafe {
            closesocket(handle);
            WSACleanup();
        }
        return Err(format!("bind(AF_UNIX) failed with {}", error));
    }
    Ok((handle, true))
}

fn release_af_unix_socket(handle: usize) {
    // SAFETY: handle is a live socket from bind_af_unix_socket and Winsock was initialized there.
    unsafe {
        closesocket(handle);
        WSACleanup();
    }
}

fn open_exclusive(path: &Path) -> Result<isize, u32> {
    let path_wide = wide(path);
    // SAFETY: path_wide is a NUL-terminated UTF-16 path, the access/share/disposition values are valid, and a null security-attributes pointer is allowed.
    let handle = unsafe {
        CreateFileW(
            path_wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            0,
            ptr::null(),
            OPEN_EXISTING,
            0,
            0,
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        Err(unsafe { GetLastError() })
    } else {
        Ok(handle)
    }
}

#[test]
fn version_contract() {
    let (success, json) = invoke(&args(&["version"]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("schema").as_str(), "gamebuddy-win-helper/v1");
    assert_eq!(json.field("version").as_str(), "0.4.0");
    assert_eq!(json.field("target").as_str(), "x86_64-pc-windows-msvc");
    assert!(json.field("crtStatic").as_bool());
    let commands: Vec<&str> = json
        .field("commands")
        .as_array()
        .iter()
        .map(|value| value.as_str())
        .collect();
    assert_eq!(
        commands,
        vec![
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
            "voice-playback"
        ]
    );
}

#[test]
fn rejects_unknown_command_and_bad_arguments() {
    let (success, json) = invoke(&args(&["bogus"]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "unknown_command");

    let (success, json) = invoke(&args(&["inspect-reparse"]));
    assert!(!success);
    assert_eq!(json.field("error").as_str(), "invalid_arguments");

    let (success, json) = invoke(&args(&["run-in-job"]));
    assert!(!success);
    assert_eq!(json.field("error").as_str(), "invalid_arguments");
}

#[test]
fn inspect_reparse_regular_file_directory_and_missing_path() {
    let temp = TempDir::new("inspect");
    let file = temp.path().join("regular.txt");
    fs::write(&file, "hello").expect("write file");

    let file_arg = file.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        &file_arg,
    ]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("classification").as_str(), "not_reparse");
    assert!(json.field("reparseTag").is_null());
    assert_eq!(
        json.field("path").as_str(),
        file.to_string_lossy().into_owned()
    );

    let dir = temp.path().join("regular-dir");
    fs::create_dir(&dir).expect("create dir");
    let dir_arg = dir.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        &dir_arg,
    ]));
    assert!(success);
    assert_eq!(json.field("classification").as_str(), "not_reparse");
    assert!(json.field("reparseTag").is_null());

    let missing = temp.path().join("does-not-exist");
    let missing_arg = missing.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        &missing_arg,
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "path_not_found");
}

#[test]
fn inspect_reparse_real_directory_junction() {
    let temp = TempDir::new("junction");
    let target = temp.path().join("target");
    let link = temp.path().join("link");
    fs::create_dir(&target).expect("create target");
    fs::create_dir(&link).expect("create link dir");
    create_junction(&link, &target).expect("create junction");

    let link_arg = link.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        &link_arg,
    ]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("classification").as_str(), "junction");
    assert_eq!(json.field("reparseTag").as_str(), "0xA0000003");

    fs::remove_dir(&link).expect("remove junction");
}

#[test]
fn inspect_reparse_af_unix_socket_or_prerequisite_skip() {
    let temp = TempDir::new("unix");
    let socket_path = temp.path().join("s.sock");
    let (handle, started) = match bind_af_unix_socket(&socket_path) {
        Ok(value) => value,
        Err(reason) => {
            eprintln!(
                "SKIP inspect-reparse AF_UNIX: prerequisite unavailable ({})",
                reason
            );
            return;
        }
    };
    assert!(started);

    let socket_arg = socket_path.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        &socket_arg,
    ]));

    release_af_unix_socket(handle);
    let _ = fs::remove_file(&socket_path);

    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("classification").as_str(), "af_unix");
    assert_eq!(json.field("reparseTag").as_str(), "0x80000023");
}

#[test]
fn verify_pid_current_process_and_mismatches() {
    let pid = std::process::id().to_string();
    let (success, json) = invoke(&args(&["verify-pid", "--pid", &pid]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("pid").as_u64(), u64::from(std::process::id()));
    assert!(json.field("sameUser").as_bool());
    let creation = json.field("creationFileTime").as_u64();
    assert!(creation > 0);
    let image = json.field("imagePath").as_str().to_owned();
    assert!(!image.is_empty());

    let (success, json) = invoke(&args(&[
        "verify-pid",
        "--pid",
        &pid,
        "--expected-creation-filetime",
        &creation.to_string(),
        "--expected-image",
        &image,
    ]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("creationFileTime").as_u64(), creation);
    assert_eq!(json.field("imagePath").as_str(), image);

    let wrong_creation = creation + 1;
    let (success, json) = invoke(&args(&[
        "verify-pid",
        "--pid",
        &pid,
        "--expected-creation-filetime",
        &wrong_creation.to_string(),
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "creation_time_mismatch");

    let wrong_image = format!("C:\\definitely-not-this-process-{}.exe", pid);
    let (success, json) = invoke(&args(&[
        "verify-pid",
        "--pid",
        &pid,
        "--expected-image",
        &wrong_image,
    ]));
    assert!(!success);
    assert_eq!(json.field("error").as_str(), "image_mismatch");

    let missing_pid = 4_000_000_000u32.to_string();
    let (success, json) = invoke(&args(&["verify-pid", "--pid", &missing_pid]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "pid_not_found");
}

#[test]
fn find_port_owner_bound_and_unbound_ports() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind listener");
    let port = listener.local_addr().expect("listener addr").port();

    let (success, json) = invoke(&args(&["find-port-owner", "--port", &port.to_string()]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("port").as_u64(), u64::from(port));
    assert_eq!(json.field("pid").as_u64(), u64::from(std::process::id()));
    assert_eq!(json.field("bindAddr").as_str(), "127.0.0.1");
    drop(listener);

    let free_listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind free probe");
    let free_port = free_listener.local_addr().expect("free addr").port();
    drop(free_listener);

    let (success, json) = invoke(&args(&[
        "find-port-owner",
        "--port",
        &free_port.to_string(),
    ]));
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("port").as_u64(), u64::from(free_port));
    assert!(json.field("pid").is_null());
    assert_eq!(json.field("bindAddr").as_str(), "127.0.0.1");
}

#[test]
fn lock_probe_free_and_exclusively_held_file() {
    let temp = TempDir::new("lock");
    let file = temp.path().join("locked.bin");
    fs::write(&file, "content").expect("write locked file");

    let file_arg = file.as_os_str().to_os_string();
    let probe_args = args_os(&[OsStr::new("lock-probe"), OsStr::new("--path"), &file_arg]);

    let (success, json) = invoke(&probe_args);
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert!(json.field("acquired").as_bool());

    let handle = open_exclusive(&file).expect("open exclusive handle");
    let (success, json) = invoke(&probe_args);
    assert!(success);
    assert!(json.field("ok").as_bool());
    assert!(!json.field("acquired").as_bool());
    assert_eq!(json.field("reason").as_str(), "sharing_violation");

    // SAFETY: handle is a live file handle returned by open_exclusive.
    unsafe {
        CloseHandle(handle);
    }

    let (success, json) = invoke(&probe_args);
    assert!(success);
    assert!(json.field("acquired").as_bool());
}

fn claim_token_user_owner(path: &std::path::Path) {
    #[repr(C)]
    struct SidAndAttributes {
        sid: *mut std::ffi::c_void,
        attributes: u32,
    }
    #[repr(C)]
    struct TokenUser {
        user: SidAndAttributes,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> isize;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *const std::ffi::c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: isize,
        ) -> isize;
        fn CloseHandle(h_object: isize) -> i32;
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(
            process_handle: isize,
            desired_access: u32,
            token_handle: *mut isize,
        ) -> i32;
        fn GetTokenInformation(
            token_handle: isize,
            token_information_class: u32,
            token_information: *mut std::ffi::c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn SetSecurityInfo(
            handle: isize,
            object_type: i32,
            security_info: u32,
            psid_owner: *mut std::ffi::c_void,
            psid_group: *mut std::ffi::c_void,
            p_dacl: *mut std::ffi::c_void,
            p_sacl: *mut std::ffi::c_void,
        ) -> u32;
    }

    const INVALID_HANDLE_VALUE: isize = -1;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER_CLASS: u32 = 1;
    const OPEN_EXISTING: u32 = 3;
    const FILE_SHARE_ALL: u32 = 0x0000_0007;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const WRITE_OWNER: u32 = 0x0008_0000;
    const SE_FILE_OBJECT: i32 = 1;
    const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;

    let mut token: isize = 0;
    // SAFETY: GetCurrentProcess returns a pseudo-handle valid for the calling process, and `token` is a valid aligned out-pointer.
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    assert_ne!(opened, 0, "OpenProcessToken failed");
    let mut needed: u32 = 0;
    // SAFETY: `token` is a valid process token; passing a null buffer queries the required byte length into `needed`.
    unsafe {
        GetTokenInformation(
            token,
            TOKEN_USER_CLASS,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
    }
    assert!(needed > 0, "GetTokenInformation size query failed");
    let mut buf = vec![0u8; needed as usize];
    // SAFETY: `buf` is allocated with `needed` writable bytes for `TokenUser` and `token` stays open until after the call.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TOKEN_USER_CLASS,
            buf.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    };
    // SAFETY: `token` is an open Win32 token handle owned by this function.
    unsafe {
        CloseHandle(token);
    }
    assert_ne!(ok, 0, "GetTokenInformation failed");
    // SAFETY: GetTokenInformation succeeded with TokenUser into `buf`, which starts with a populated `TOKEN_USER` header whose SID pointer points inside `buf`.
    let owner_sid = unsafe { (*(buf.as_ptr().cast::<TokenUser>())).user.sid };

    let wide: Vec<u16> = std::os::windows::ffi::OsStrExt::encode_wide(path.as_os_str())
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `wide` is NUL-terminated UTF-16 and all handle flags/sharing options are standard Win32 constants.
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            WRITE_OWNER,
            FILE_SHARE_ALL,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            0,
        )
    };
    assert_ne!(
        handle,
        INVALID_HANDLE_VALUE,
        "CreateFileW failed for {}",
        path.display()
    );
    // SAFETY: `handle` is an open file/directory/reparse handle with WRITE_OWNER and `owner_sid` points inside `buf`, which remains alive across this call.
    let status = unsafe {
        SetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            owner_sid,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    // SAFETY: `handle` is a valid Win32 handle opened above.
    unsafe {
        CloseHandle(handle);
    }
    assert_eq!(
        status,
        0,
        "SetSecurityInfo failed for {}: error {}",
        path.display(),
        status
    );
}

#[test]
fn ensure_owner_owned_directory() {
    let temp = TempDir::new("owner-owned");
    claim_token_user_owner(temp.path());
    let path_arg = temp.path().as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("ensure-owner"),
        OsStr::new("--path"),
        &path_arg,
    ]));
    assert!(success, "ensure-owner failed: {:?}", json);
    assert!(json.field("ok").as_bool());
    assert_eq!(
        json.field("path").as_str(),
        temp.path().to_string_lossy().into_owned()
    );
    assert_eq!(json.field("status").as_str(), "already_owned");
}

#[test]
fn ensure_owner_file_is_not_directory() {
    let temp = TempDir::new("owner-file");
    let file = temp.path().join("regular.txt");
    fs::write(&file, "hello").expect("write file");
    let file_arg = file.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("ensure-owner"),
        OsStr::new("--path"),
        &file_arg,
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "not_directory");
}

#[test]
fn ensure_owner_missing_path() {
    let temp = TempDir::new("owner-missing");
    let missing = temp.path().join("does-not-exist");
    let missing_arg = missing.as_os_str().to_os_string();
    let (success, json) = invoke(&args_os(&[
        OsStr::new("ensure-owner"),
        OsStr::new("--path"),
        &missing_arg,
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "path_not_found");
}

#[test]
fn ensure_owner_junction_is_reparse_point() {
    let temp = TempDir::new("owner-junction");
    let target = temp.path().join("target");
    let link = temp.path().join("link");
    fs::create_dir(&target).expect("create target");
    fs::create_dir(&link).expect("create link dir");
    create_junction(&link, &target).expect("create junction");
    let link_arg = link.as_os_str().to_os_string();

    let (success, json) = invoke(&args_os(&[
        OsStr::new("ensure-owner"),
        OsStr::new("--path"),
        &link_arg,
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "reparse_point");

    let (success, json) = invoke(&args_os(&[
        OsStr::new("ensure-owner"),
        OsStr::new("--path"),
        &link_arg,
        OsStr::new("--repair"),
    ]));
    assert!(!success);
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "reparse_point");

    fs::remove_dir(&link).expect("remove junction");
}

#[test]
fn run_in_job_exits_zero_and_relays_stdout() {
    let temp = TempDir::new("job-zero");
    let script = write_cscript(&temp, "zero.vbs", "job-stdout-relay", 0);
    let cscript = system32_exe("cscript.exe");
    let mut argv = args(&["run-in-job", "--child"]);
    argv.push(cscript.as_os_str().to_os_string());
    argv.push(OsString::from("--"));
    argv.push(OsString::from("//nologo"));
    argv.push(script.as_os_str().to_os_string());

    let output = invoke_text(&argv);
    assert_eq!(output.status.code(), Some(0));
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert_eq!(stdout.trim(), "job-stdout-relay");
    assert!(!stdout.contains("\"ok\""));
}

#[test]
fn run_in_job_returns_exact_exit_code_seven() {
    let temp = TempDir::new("job-seven");
    let script = write_cscript(&temp, "seven.vbs", "job-exit-seven", 7);
    let cscript = system32_exe("cscript.exe");
    let mut argv = args(&["run-in-job", "--child"]);
    argv.push(cscript.as_os_str().to_os_string());
    argv.push(OsString::from("--"));
    argv.push(OsString::from("//nologo"));
    argv.push(script.as_os_str().to_os_string());

    let output = invoke_text(&argv);
    assert_eq!(output.status.code(), Some(7));
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        "job-exit-seven"
    );
}

#[test]
fn run_in_job_spawn_failure_reports_json_on_stderr_only() {
    let temp = TempDir::new("job-missing");
    let missing = temp.path().join("does-not-exist.exe");
    let argv = args_os(&[
        OsStr::new("run-in-job"),
        OsStr::new("--child"),
        missing.as_os_str(),
    ]);
    let output = invoke_text(&argv);
    assert!(!output.status.success());
    assert!(
        output.stdout.is_empty(),
        "stdout must stay clean on spawn failure: {:?}",
        String::from_utf8_lossy(&output.stdout)
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    let trimmed = stderr.trim_end_matches(['\r', '\n']);
    assert!(
        !trimmed.contains('\n') && !trimmed.contains('\r'),
        "stderr must be a single line: {:?}",
        stderr
    );
    let json = Parser::new(trimmed).parse();
    assert!(!json.field("ok").as_bool());
    assert_eq!(json.field("error").as_str(), "process_start_failed");
}

#[test]
fn run_in_job_kills_child_when_helper_is_killed() {
    let ping = system32_exe("ping.exe");
    let mut argv = args(&["run-in-job", "--child"]);
    argv.push(ping.as_os_str().to_os_string());
    argv.push(OsString::from("--"));
    argv.push(OsString::from("-n"));
    argv.push(OsString::from("60"));
    argv.push(OsString::from("127.0.0.1"));

    let mut helper = Command::new(env!("CARGO_BIN_EXE_gamebuddy-win-helper"))
        .args(&argv)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn run-in-job helper");
    let helper_pid = helper.id();
    let Some(child_pid) = wait_for_ping_child(helper_pid) else {
        let _ = helper.kill();
        let _ = helper.wait();
        panic!("run-in-job helper did not spawn a ping child");
    };
    assert!(
        process_alive(child_pid),
        "child {} must be running before helper termination",
        child_pid
    );

    helper.kill().expect("kill run-in-job helper");
    let _ = helper.wait();

    let deadline = Instant::now() + Duration::from_secs(5);
    while process_alive(child_pid) {
        if Instant::now() >= deadline {
            // SAFETY: OpenProcess takes scalar access/inherit/pid values and returns a new handle without pointer arguments.
            let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, child_pid) };
            if handle != 0 {
                // SAFETY: handle is a live process handle opened with PROCESS_TERMINATE above.
                unsafe {
                    TerminateProcess(handle, 1);
                    CloseHandle(handle);
                }
            }
            panic!("child {} survived run-in-job helper termination", child_pid);
        }
        sleep(Duration::from_millis(25));
    }
}

#[test]
fn pick_folder_dry_run_init_verifies_com_dialog_without_ui() {
    let (success, json) = invoke(&args(&["pick-folder", "--dry-run-init"]));
    assert!(success, "pick-folder dry run failed: {:?}", json);
    assert!(json.field("ok").as_bool());
    assert!(json.field("dryRunInit").as_bool());
    assert!(json.field("comInitialized").as_bool());
    assert!(json.field("dialogCreated").as_bool());
    assert!(json.field("released").as_bool());
}

#[test]
fn mutex_broker_acquire_duplicate_timeout_release_reacquire_and_eof() {
    let name = unique_mutex_name("cycle");
    let mut helper = ChildLines::spawn(&["mutex-broker"]);

    let id1 = request_id(1);
    helper.send_line(&broker_command(&id1, "acquire", &name, 5000, None));
    let reply = helper.read_json();
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("id").as_str(), id1);
    assert_eq!(reply.field("code").as_str(), "acquired");

    let id2 = request_id(2);
    let started = Instant::now();
    helper.send_line(&broker_command(&id2, "acquire", &name, 150, None));
    let reply = helper.read_json();
    assert!(
        started.elapsed() >= Duration::from_millis(100),
        "duplicate acquire must wait for its timeout instead of failing immediately"
    );
    assert_eq!(reply.field("id").as_str(), id2);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "timeout");

    let id3 = request_id(3);
    helper.send_line(&broker_command(&id3, "release", &name, 0, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), id3);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "released");

    let id4 = request_id(4);
    helper.send_line(&broker_command(&id4, "acquire", &name, 5000, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), id4);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "acquired");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "mutex-broker must exit 0 on stdin EOF, got {:?}",
        status
    );

    let mut verifier = ChildLines::spawn(&["mutex-broker"]);
    let id5 = request_id(5);
    verifier.send_line(&broker_command(&id5, "acquire", &name, 500, None));
    let reply = verifier.read_json();
    assert_eq!(reply.field("id").as_str(), id5);
    assert!(reply.field("ok").as_bool());
    assert_eq!(
        reply.field("code").as_str(),
        "acquired",
        "held mutex must be released on stdin EOF"
    );
    let id6 = request_id(6);
    verifier.send_line(&broker_command(&id6, "release", &name, 0, None));
    let reply = verifier.read_json();
    assert_eq!(reply.field("code").as_str(), "released");
    verifier.close_stdin();
    let status = verifier.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "verifier helper must exit cleanly, got {:?}",
        status
    );
}

#[test]
fn mutex_broker_cancels_waiting_acquire_and_reports_held_terminal() {
    let name = unique_mutex_name("cancel");
    let mut helper = ChildLines::spawn(&["mutex-broker"]);

    let holder = request_id(11);
    helper.send_line(&broker_command(&holder, "acquire", &name, 5000, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), holder);
    assert_eq!(reply.field("code").as_str(), "acquired");

    let waiter = request_id(12);
    helper.send_line(&broker_command(&waiter, "acquire", &name, 30000, None));
    let cancel = request_id(13);
    helper.send_line(&broker_command(&cancel, "cancel", &name, 0, Some(&waiter)));

    let replies = [helper.read_json(), helper.read_json()];
    let waiter_reply = replies
        .iter()
        .find(|reply| reply.field("id").as_str() == waiter.as_str())
        .expect("waiting acquire reply");
    assert!(!waiter_reply.field("ok").as_bool());
    assert_eq!(waiter_reply.field("code").as_str(), "cancelled");
    let cancel_reply = replies
        .iter()
        .find(|reply| reply.field("id").as_str() == cancel.as_str())
        .expect("cancel reply");
    assert!(cancel_reply.field("ok").as_bool());
    assert_eq!(cancel_reply.field("code").as_str(), "cancelled");
    assert_eq!(cancel_reply.field("targetId").as_str(), waiter.as_str());
    assert_eq!(cancel_reply.field("name").as_str(), name.as_str());
    assert_eq!(cancel_reply.field("terminal").as_str(), "cancelled");

    let cancel_held = request_id(14);
    helper.send_line(&broker_command(
        &cancel_held,
        "cancel",
        &name,
        0,
        Some(&holder),
    ));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), cancel_held);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "cancelled");
    assert_eq!(reply.field("targetId").as_str(), holder.as_str());
    assert_eq!(reply.field("terminal").as_str(), "held");

    let release = request_id(15);
    helper.send_line(&broker_command(&release, "release", &name, 0, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), release);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "released");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "mutex-broker must exit 0 on stdin EOF, got {:?}",
        status
    );
}

#[test]
fn mutex_broker_abandoned_disposition_and_safety_seal() {
    let name = unique_mutex_name("abandoned");
    let name_wide = wide_str(&name);
    let (sender, receiver) = mpsc::channel::<isize>();
    let owner_thread = thread::spawn(move || {
        // SAFETY: name_wide is a NUL-terminated UTF-16 mutex name, a null security-attributes pointer is allowed, and initial owner true is valid.
        let handle = unsafe { CreateMutexW(ptr::null(), 1, name_wide.as_ptr()) };
        assert!(
            handle != 0 && handle != INVALID_HANDLE_VALUE,
            "CreateMutexW failed with win32 error {}",
            // SAFETY: GetLastError reads thread-local state and takes no arguments.
            unsafe { GetLastError() }
        );
        sender.send(handle).expect("send abandoned mutex handle");
    });
    let original = receiver
        .recv_timeout(Duration::from_secs(5))
        .expect("receive mutex handle from owner thread");
    owner_thread
        .join()
        .expect("owner thread exits while owning");

    let mut helper = ChildLines::spawn(&["mutex-broker"]);
    let id1 = request_id(21);
    helper.send_line(&broker_command(&id1, "acquire", &name, 5000, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), id1);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "abandoned");

    let id2 = request_id(22);
    helper.send_line(&broker_command(&id2, "safety_seal", &name, 0, Some(&id1)));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), id2);
    assert!(reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "safety_sealed");
    assert_eq!(reply.field("targetId").as_str(), id1);
    assert_eq!(reply.field("name").as_str(), name.as_str());
    assert_eq!(reply.field("terminal").as_str(), "sealed");

    let id3 = request_id(23);
    helper.send_line(&broker_command(&id3, "acquire", &name, 100, None));
    let reply = helper.read_json();
    assert_eq!(reply.field("id").as_str(), id3);
    assert!(!reply.field("ok").as_bool());
    assert_eq!(reply.field("code").as_str(), "acquire_failed");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "sealed mutex-broker must exit 0 on stdin EOF, got {:?}",
        status
    );
    // SAFETY: original is a live mutex handle received from the owner thread.
    unsafe {
        CloseHandle(original);
    }
}

#[test]
fn control_pipe_relays_line_and_reply_then_exits_on_stdin_eof() {
    let pipe_name = unique_pipe_name("relay");
    let mut helper = ChildLines::spawn(&["control-pipe", "--pipe-name", &pipe_name]);
    let client = create_pipe_client(&pipe_name);
    pipe_write_all(client, b"hello-control-line\n");

    let frame_line = helper.read_line();
    let frame = Parser::new(&frame_line).parse();
    let connection_id = frame.field("connectionId").as_str().to_string();
    assert_eq!(connection_id.len(), 32);
    assert!(
        connection_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    );
    assert_eq!(frame.field("line").as_str(), "hello-control-line");

    let reply_expected =
        "{\"ok\":true,\"accepted\":\"player_input\",\"turnOutcome\":\"unobserved\"}";
    let envelope = format!(
        "{{\"connectionId\":\"{}\",\"reply\":{}}}",
        connection_id, reply_expected
    );
    helper.send_line(&envelope);
    let received = pipe_read_line(client);
    assert_eq!(received.trim_end_matches(['\r', '\n']), reply_expected);

    pipe_write_all(client, b"second-line\n");
    let second_frame = Parser::new(&helper.read_line()).parse();
    assert_eq!(second_frame.field("connectionId").as_str(), connection_id);
    assert_eq!(second_frame.field("line").as_str(), "second-line");
    let second_reply = "{\"ok\":true}";
    helper.send_line(&format!(
        "{{\"connectionId\":\"{}\",\"reply\":{}}}",
        connection_id, second_reply
    ));
    let received = pipe_read_line(client);
    assert_eq!(received.trim_end_matches(['\r', '\n']), second_reply);
    // SAFETY: client is a live named-pipe handle returned by create_pipe_client.
    unsafe {
        CloseHandle(client);
    }

    let second_client = create_pipe_client(&pipe_name);
    pipe_write_all(second_client, b"reconnect-line\n");
    let reconnect_frame = Parser::new(&helper.read_line()).parse();
    let second_connection_id = reconnect_frame.field("connectionId").as_str().to_string();
    assert_eq!(second_connection_id.len(), 32);
    assert_ne!(second_connection_id, connection_id);
    assert_eq!(reconnect_frame.field("line").as_str(), "reconnect-line");
    let reconnect_reply = "{\"ok\":true,\"accepted\":\"stop_all\"}";
    helper.send_line(&format!(
        "{{\"connectionId\":\"{}\",\"reply\":{}}}",
        second_connection_id, reconnect_reply
    ));
    let received = pipe_read_line(second_client);
    assert_eq!(received.trim_end_matches(['\r', '\n']), reconnect_reply);

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "control-pipe must exit 0 on stdin EOF, got {:?}",
        status
    );
    // SAFETY: second_client is a live named-pipe handle returned by create_pipe_client.
    unsafe {
        CloseHandle(second_client);
    }
}

#[test]
fn control_pipe_exits_cleanly_on_stdin_eof_without_client() {
    let pipe_name = unique_pipe_name("idle");
    let mut helper = ChildLines::spawn(&["control-pipe", "--pipe-name", &pipe_name]);
    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "idle control-pipe must exit 0 on stdin EOF, got {:?}",
        status
    );
}

fn root_and_segments(path: &Path) -> (String, Vec<String>) {
    let text = path.to_str().expect("temp path must be UTF-8");
    let bytes = text.as_bytes();
    assert!(
        bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\',
        "unexpected absolute temp path: {}",
        text
    );
    let root = format!("{}:\\", (bytes[0] as char).to_ascii_uppercase());
    let segments = text[3..]
        .split('\\')
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>();
    (root, segments)
}

fn segments_json(segments: &[String]) -> String {
    segments
        .iter()
        .map(|segment| wire_json_string(segment))
        .collect::<Vec<_>>()
        .join(",")
}

fn reclaim_request(policy: &str, root: &str, segments: &[String]) -> String {
    format!(
        "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":{},\"root\":{},\"segments\":[{}]}}",
        wire_json_string(policy),
        wire_json_string(root),
        segments_json(segments)
    )
}

fn release_request(token: &str, root: &str, segments: &[String]) -> String {
    format!(
        "{{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":{},\"root\":{},\"segments\":[{}]}}",
        wire_json_string(token),
        wire_json_string(root),
        segments_json(segments)
    )
}

fn valid_owner_json(token: &str, pid: u32) -> String {
    format!(
        "{{\"token\":{},\"pid\":{},\"createdAtMs\":1700000000000}}",
        wire_json_string(token),
        pid
    )
}

fn write_valid_owner(file: &Path, token: &str, pid: u32) {
    fs::write(file, valid_owner_json(token, pid)).expect("write owner record");
}

fn expect_reclaim_result(json: &Json, expected: &str) {
    assert_eq!(json.field("schemaVersion").as_u64(), 1);
    assert_eq!(
        json.field("result").as_str(),
        expected,
        "unexpected reclaim response: {:?}",
        json
    );
}

fn exited_process_pid() -> u32 {
    let mut child = Command::new(env!("CARGO_BIN_EXE_gamebuddy-win-helper"))
        .arg("version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn short-lived helper");
    let pid = child.id();
    let status = child.wait().expect("wait short-lived helper");
    assert!(status.success(), "short-lived helper failed: {:?}", status);
    pid
}

fn invoke_reclaimer_raw(input: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_gamebuddy-win-helper"))
        .arg("reclaim-stale-lock")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn reclaim-stale-lock helper");
    {
        let mut stdin = child.stdin.take().expect("reclaimer stdin");
        let _ = stdin.write_all(input);
    }
    child
        .wait_with_output()
        .expect("wait reclaim-stale-lock helper")
}

fn parse_single_response(output: &Output) -> Json {
    let stdout = String::from_utf8(output.stdout.clone()).expect("stdout must be UTF-8");
    let trimmed = stdout.trim_end_matches(['\r', '\n']);
    assert!(
        !trimmed.contains('\n') && !trimmed.contains('\r'),
        "stdout must be one line, got: {:?}",
        stdout
    );
    assert!(
        !trimmed.is_empty(),
        "stdout must contain response; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    Parser::new(trimmed).parse()
}

#[test]
fn af_unix_fixture_binds_socket_prints_ready_and_exits_on_stdin_eof() {
    let temp = TempDir::new("afi");
    let socket_path = temp.path().join("s.sock");
    let socket_text = socket_path.to_str().expect("socket path UTF-8").to_string();

    let mut helper = ChildLines::spawn(&["af-unix-fixture", &socket_text]);
    let ready = helper.read_line();
    assert_eq!(ready, "ready");

    let (success, json) = invoke(&args_os(&[
        OsStr::new("inspect-reparse"),
        OsStr::new("--path"),
        socket_path.as_os_str(),
    ]));
    assert!(success, "inspect-reparse failed: {:?}", json);
    assert!(json.field("ok").as_bool());
    assert_eq!(json.field("classification").as_str(), "af_unix");
    assert_eq!(json.field("reparseTag").as_str(), "0x80000023");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "af-unix-fixture must exit 0 on stdin EOF, got {:?}",
        status
    );
    helper.expect_no_more_output();
    let _ = fs::remove_file(&socket_path);
}

#[test]
fn af_unix_fixture_rejects_invalid_arguments_and_bind_error_with_exit_two() {
    let no_arg = invoke_text(&args(&["af-unix-fixture"]));
    assert_eq!(no_arg.status.code(), Some(2));
    assert!(no_arg.stdout.is_empty());

    let relative = invoke_text(&args(&["af-unix-fixture", "relative.sock"]));
    assert_eq!(relative.status.code(), Some(2));
    assert!(relative.stdout.is_empty());

    let extra = invoke_text(&args(&["af-unix-fixture", "C:\\x.sock", "extra"]));
    assert_eq!(extra.status.code(), Some(2));
    assert!(extra.stdout.is_empty());

    let temp = TempDir::new("afi-missing");
    let missing = temp.path().join("missing-dir").join("s.sock");
    let missing_text = missing.to_str().expect("missing path UTF-8").to_string();
    let bind_error = invoke_text(&args(&["af-unix-fixture", &missing_text]));
    assert_eq!(bind_error.status.code(), Some(2));
    assert!(bind_error.stdout.is_empty());
}

#[test]
fn reclaim_release_owned_lock_matches_uuid_and_keeps_on_mismatch() {
    let temp = TempDir::new("release");
    let file = temp.path().join("owned.lock");
    let token = request_id(0xabc);
    let other = request_id(0xdef);
    write_valid_owner(&file, &token, std::process::id());
    let (root, segments) = root_and_segments(&file);

    let mut helper = ChildLines::spawn(&["reclaim-stale-lock"]);

    helper.send_line(&release_request(&other, &root, &segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_token_mismatch");
    assert!(file.is_file(), "mismatched token must keep lock");

    helper.send_line(&release_request(&token.to_uppercase(), &root, &segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_token_mismatch");
    assert!(
        file.is_file(),
        "token comparison must be ordinal case-sensitive"
    );

    helper.send_line(&release_request(&token, &root, &segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "released");
    assert!(!file.exists(), "matching token must delete lock");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "reclaimer must exit 0 on EOF: {:?}",
        status
    );
}

#[test]
fn reclaim_stale_valid_dead_keeps_live_pid_and_reclaims_dead_pid() {
    let temp = TempDir::new("valid-dead");
    let live = temp.path().join("live.lock");
    let dead = temp.path().join("dead.lock");
    let ambiguous = temp.path().join("ambiguous.lock");
    let malformed = temp.path().join("malformed.lock");
    write_valid_owner(&live, &request_id(41), std::process::id());
    write_valid_owner(&dead, &request_id(42), exited_process_pid());
    write_valid_owner(&ambiguous, &request_id(43), 0);
    fs::write(&malformed, b"not-a-valid-owner").expect("write malformed owner");
    let (root, live_segments) = root_and_segments(&live);
    let (_, dead_segments) = root_and_segments(&dead);
    let (_, ambiguous_segments) = root_and_segments(&ambiguous);
    let (_, malformed_segments) = root_and_segments(&malformed);

    let mut helper = ChildLines::spawn(&["reclaim-stale-lock"]);

    helper.send_line(&reclaim_request("stale_valid_dead", &root, &live_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_policy_mismatch");
    assert!(live.is_file(), "live PID lock must be kept");

    helper.send_line(&reclaim_request(
        "stale_valid_dead",
        &root,
        &ambiguous_segments,
    ));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_policy_mismatch");
    assert!(
        ambiguous.is_file(),
        "non-positive PID must conservatively keep lock"
    );

    helper.send_line(&reclaim_request(
        "stale_valid_dead",
        &root,
        &malformed_segments,
    ));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_policy_mismatch");
    assert!(
        malformed.is_file(),
        "malformed owner cannot satisfy valid-dead policy"
    );

    let started = Instant::now();
    helper.send_line(&reclaim_request("stale_valid_dead", &root, &dead_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "reclaimed");
    assert!(
        started.elapsed() >= Duration::from_millis(90),
        "stale_valid_dead must retain the 100ms observation window"
    );
    assert!(!dead.exists(), "dead PID lock must be reclaimed");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "reclaimer must exit 0 on EOF: {:?}",
        status
    );
}

#[test]
fn reclaim_stale_malformed_keeps_fresh_residue_and_reclaims_aged_residue() {
    let temp = TempDir::new("malformed");
    let fresh = temp.path().join("fresh.lock");
    let aged = temp.path().join("aged.lock");
    let zero_fresh = temp.path().join("zero-fresh.lock");
    let zero_aged = temp.path().join("zero-aged.lock");
    let large = temp.path().join("large.lock");
    let valid = temp.path().join("valid.lock");
    fs::write(&fresh, b"not-json-residue").expect("write fresh residue");
    fs::write(&aged, b"not-json-residue").expect("write aged residue");
    fs::write(&zero_fresh, b"").expect("write fresh zero-byte residue");
    fs::write(&zero_aged, b"").expect("write aged zero-byte residue");
    fs::write(&large, vec![b'x'; 70_000]).expect("write oversized owner");
    write_valid_owner(&valid, &request_id(51), std::process::id());

    let old_time = SystemTime::now() - Duration::from_secs(600);
    for path in [&aged, &zero_aged] {
        let handle = fs::OpenOptions::new()
            .write(true)
            .open(path)
            .expect("open aged residue");
        handle.set_modified(old_time).expect("set aged mtime");
    }

    let (root, fresh_segments) = root_and_segments(&fresh);
    let (_, aged_segments) = root_and_segments(&aged);
    let (_, zero_fresh_segments) = root_and_segments(&zero_fresh);
    let (_, zero_aged_segments) = root_and_segments(&zero_aged);
    let (_, large_segments) = root_and_segments(&large);
    let (_, valid_segments) = root_and_segments(&valid);

    let mut helper = ChildLines::spawn(&["reclaim-stale-lock"]);

    helper.send_line(&reclaim_request("stale_malformed", &root, &fresh_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_malformed_fresh");
    assert!(fresh.is_file(), "fresh malformed residue must be kept");

    helper.send_line(&reclaim_request(
        "stale_malformed",
        &root,
        &zero_fresh_segments,
    ));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_malformed_fresh");
    assert!(zero_fresh.is_file(), "fresh zero-byte residue must be kept");

    helper.send_line(&reclaim_request("stale_malformed", &root, &large_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_malformed_fresh");
    assert!(
        large.is_file(),
        "oversized owner is malformed but still age-gated"
    );

    helper.send_line(&reclaim_request("stale_malformed", &root, &valid_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "kept_policy_mismatch");
    assert!(
        valid.is_file(),
        "valid owner must not match stale_malformed policy"
    );

    let started = Instant::now();
    helper.send_line(&reclaim_request("stale_malformed", &root, &aged_segments));
    let json = helper.read_json();
    expect_reclaim_result(&json, "reclaimed");
    assert!(
        started.elapsed() >= Duration::from_millis(90),
        "stale_malformed must retain the 100ms observation window"
    );
    assert!(!aged.exists(), "aged malformed residue must be reclaimed");

    helper.send_line(&reclaim_request(
        "stale_malformed",
        &root,
        &zero_aged_segments,
    ));
    let json = helper.read_json();
    expect_reclaim_result(&json, "reclaimed");
    assert!(
        !zero_aged.exists(),
        "aged zero-byte residue must be reclaimed"
    );

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "reclaimer must exit 0 on EOF: {:?}",
        status
    );
}

#[test]
fn reclaim_rejects_bad_request_grammar_and_stops_after_indeterminate() {
    let temp = TempDir::new("grammar");
    let file = temp.path().join("safe.lock");
    let token = request_id(0x123);
    write_valid_owner(&file, &token, std::process::id());
    let (root, segments) = root_and_segments(&file);

    let mut traversal = segments.clone();
    traversal.insert(traversal.len() - 1, String::from(".."));
    let mut non_lock = segments.clone();
    non_lock.pop();
    non_lock.push(String::from("safe.txt"));
    let mut reserved = segments.clone();
    reserved.pop();
    reserved.push(String::from("CON.lock"));
    let mut reserved_ext = segments.clone();
    reserved_ext.pop();
    reserved_ext.push(String::from("aux.txt.lock"));
    let mut double_dot_reserved = segments.clone();
    double_dot_reserved.pop();
    double_dot_reserved.push(String::from("NUL.lock"));
    let valid_segments = segments_json(&segments);
    let escaped_root = wire_json_string(&root);

    let bad_frames = vec![
        reclaim_request("stale_malformed", &root, &traversal),
        reclaim_request("stale_malformed", &root, &non_lock),
        reclaim_request("stale_malformed", &root, &reserved),
        reclaim_request("stale_malformed", &root, &reserved_ext),
        reclaim_request("stale_malformed", &root, &double_dot_reserved),
        String::from("{\"schemaVersion\":1"),
        String::from("not json at all"),
        String::from("[]"),
        format!(
            "{{\"schemaVersion\":1,\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[{}]}}",
            escaped_root, valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[{}],\"extra\":true}}",
            escaped_root, valid_segments
        ),
        format!(
            "{{\"schemaVersion\":2,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[{}]}}",
            escaped_root, valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"other\",\"root\":{},\"segments\":[{}]}}",
            escaped_root, valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":\"too-short\",\"root\":{},\"segments\":[{}]}}",
            escaped_root, valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":{},\"root\":{},\"segments\":[{}],\"policy\":\"stale_malformed\"}}",
            wire_json_string(&token),
            escaped_root,
            valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":{},\"root\":\"C:relative\\\\\",\"segments\":[{}]}}",
            wire_json_string(&token),
            valid_segments
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[\".\",\"bad.lock\"]}}",
            escaped_root
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[\"trailing.lock \"]}}",
            escaped_root
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[\"nested\\\\evil.lock\"]}}",
            escaped_root
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[\"colon:name.lock\"]}}",
            escaped_root
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[\"bad*wild.lock\"]}}",
            escaped_root
        ),
        format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_malformed\",\"root\":{},\"segments\":[]}}",
            escaped_root
        ),
    ];

    for bad in bad_frames {
        let later_valid = release_request(&token, &root, &segments);
        let input = format!("{}\n{}\n", bad, later_valid);
        let output = invoke_reclaimer_raw(input.as_bytes());
        let json = parse_single_response(&output);
        expect_reclaim_result(&json, "indeterminate");
        assert!(
            output.status.success(),
            "malformed frame must still exit 0: {:?}",
            output.status
        );
        assert!(
            file.is_file(),
            "malformed frame must never touch lock: {}",
            bad
        );
    }
}

#[test]
fn reclaim_raw_protocol_bounds_and_eof_terminated_frame() {
    let empty = invoke_reclaimer_raw(b"");
    expect_reclaim_result(&parse_single_response(&empty), "indeterminate");
    assert!(empty.status.success());

    let blank_line = invoke_reclaimer_raw(b"\n");
    expect_reclaim_result(&parse_single_response(&blank_line), "indeterminate");
    assert!(blank_line.status.success());

    let invalid_utf8 = invoke_reclaimer_raw(&[0xff, 0xfe, b'\n']);
    expect_reclaim_result(&parse_single_response(&invalid_utf8), "indeterminate");
    assert!(invalid_utf8.status.success());

    let mut bom_frame = vec![0xef, 0xbb, 0xbf];
    bom_frame.extend_from_slice(b"{\"schemaVersion\":1}\n");
    let bom = invoke_reclaimer_raw(&bom_frame);
    expect_reclaim_result(&parse_single_response(&bom), "indeterminate");
    assert!(bom.status.success());

    let mut oversized = vec![b'a'; 65_537];
    oversized.push(b'\n');
    let over = invoke_reclaimer_raw(&oversized);
    expect_reclaim_result(&parse_single_response(&over), "indeterminate");
    assert!(over.status.success());

    let temp = TempDir::new("protocol");
    let file = temp.path().join("eof.lock");
    let token = request_id(0x55);
    write_valid_owner(&file, &token, std::process::id());
    let (root, segments) = root_and_segments(&file);

    let crlf = format!("{}\r\n", release_request(&token, &root, &segments));
    let crlf_output = invoke_reclaimer_raw(crlf.as_bytes());
    expect_reclaim_result(&parse_single_response(&crlf_output), "indeterminate");
    assert!(file.is_file(), "CR in frame must fail closed");

    let unterminated = release_request(&token, &root, &segments);
    let eof_output = invoke_reclaimer_raw(unterminated.as_bytes());
    expect_reclaim_result(&parse_single_response(&eof_output), "released");
    assert!(eof_output.status.success());
    assert!(
        !file.exists(),
        "final frame without trailing newline must complete at EOF"
    );
}

#[test]
fn reclaim_reports_missing_and_non_regular_leaves_without_mutation() {
    let temp = TempDir::new("paths");
    let missing = temp.path().join("missing.lock");
    let missing_parent = temp.path().join("absent-dir").join("nested.lock");
    let directory_leaf = temp.path().join("directory.lock");
    let malformed = temp.path().join("malformed.lock");
    fs::create_dir(&directory_leaf).expect("create directory leaf");
    fs::write(&malformed, b"garbage").expect("write malformed owner");
    let (root, missing_segments) = root_and_segments(&missing);
    let (_, missing_parent_segments) = root_and_segments(&missing_parent);
    let (_, directory_segments) = root_and_segments(&directory_leaf);
    let (_, malformed_segments) = root_and_segments(&malformed);

    let mut helper = ChildLines::spawn(&["reclaim-stale-lock"]);

    helper.send_line(&reclaim_request(
        "stale_malformed",
        &root,
        &missing_segments,
    ));
    expect_reclaim_result(&helper.read_json(), "missing");

    helper.send_line(&reclaim_request(
        "stale_malformed",
        &root,
        &missing_parent_segments,
    ));
    expect_reclaim_result(&helper.read_json(), "missing");

    helper.send_line(&reclaim_request(
        "stale_malformed",
        &root,
        &directory_segments,
    ));
    expect_reclaim_result(&helper.read_json(), "kept_not_regular");
    assert!(directory_leaf.is_dir());

    helper.send_line(&release_request(
        &request_id(0x77),
        &root,
        &malformed_segments,
    ));
    expect_reclaim_result(&helper.read_json(), "kept_token_mismatch");
    assert!(malformed.is_file());

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "reclaimer must exit 0 on EOF: {:?}",
        status
    );
}

#[test]
fn reclaim_rejects_reparse_junction_ancestor() {
    let temp = TempDir::new("reclaim-junction");
    let target = temp.path().join("target");
    let link = temp.path().join("link");
    fs::create_dir(&target).expect("create target");
    fs::create_dir(&link).expect("create link dir");
    create_junction(&link, &target).expect("create junction");
    let file = target.join("held.lock");
    let token = request_id(0x88);
    write_valid_owner(&file, &token, std::process::id());

    let (root, mut segments) = root_and_segments(&link);
    segments.push(String::from("held.lock"));
    let mut helper = ChildLines::spawn(&["reclaim-stale-lock"]);

    helper.send_line(&reclaim_request("stale_malformed", &root, &segments));
    expect_reclaim_result(&helper.read_json(), "kept_not_regular");
    assert!(file.is_file(), "junction ancestor must never be traversed");

    helper.send_line(&release_request(&token, &root, &segments));
    expect_reclaim_result(&helper.read_json(), "kept_not_regular");
    assert!(file.is_file(), "release through junction must fail closed");

    helper.close_stdin();
    let status = helper.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "reclaimer must exit 0 on EOF: {:?}",
        status
    );
    fs::remove_dir(&link).expect("remove junction");
}

fn invoke_reparse_inspector_raw(input: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_gamebuddy-win-helper"))
        .arg("reparse-inspector")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn reparse-inspector helper");
    {
        let mut stdin = child.stdin.take().expect("reparse-inspector stdin");
        let _ = stdin.write_all(input);
    }
    child
        .wait_with_output()
        .expect("wait reparse-inspector helper")
}

fn reparse_inspector_stdout(input: &[u8]) -> String {
    let output = invoke_reparse_inspector_raw(input);
    assert_eq!(
        output.status.code(),
        Some(0),
        "reparse-inspector must exit 0; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "reparse-inspector stderr must stay empty: {:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).expect("reparse-inspector stdout must be UTF-8");
    assert!(
        stdout.ends_with('\n'),
        "stdout must be newline terminated: {:?}",
        stdout
    );
    let trimmed = &stdout[..stdout.len() - 1];
    assert!(
        !trimmed.contains('\n') && !trimmed.contains('\r'),
        "stdout must be a single compact line: {:?}",
        stdout
    );
    assert!(!trimmed.is_empty(), "stdout must contain compact JSON");
    stdout
}

fn parse_reparse_inspector_response(input: &[u8]) -> Json {
    let stdout = reparse_inspector_stdout(input);
    Parser::new(stdout.trim_end_matches('\n')).parse()
}

fn reparse_inspector_request(schema_version: i32, operation: &str, path: &str) -> String {
    format!(
        "{{\"schemaVersion\":{},\"operation\":{},\"path\":{}}}",
        schema_version,
        wire_json_string(operation),
        wire_json_string(path)
    )
}

fn assert_reparse_inspector_exact(input: &[u8], expected: &str) {
    assert_eq!(reparse_inspector_stdout(input), expected);
}

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn expected_chain_component_count(path: &Path) -> usize {
    let text = path.to_str().expect("test path must be UTF-8");
    let bytes = text.as_bytes();
    assert!(
        bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\',
        "unexpected absolute temp path: {}",
        text
    );
    let relative = &text[3..];
    1 + if relative.is_empty() {
        0
    } else {
        relative.split('\\').count()
    }
}

#[test]
fn reparse_inspector_inspect_and_identity_operations() {
    let temp = TempDir::new("reparse-inspect");
    let directory = temp.path().join("directory");
    let file = directory.join("regular.txt");
    let missing = temp.path().join("missing.txt");
    let target = temp.path().join("target");
    let junction = temp.path().join("junction");
    fs::create_dir(&directory).expect("create directory");
    fs::write(&file, "regular").expect("write file");
    fs::create_dir(&target).expect("create target");
    fs::create_dir(&junction).expect("create junction directory");
    create_junction(&junction, &target).expect("create junction");

    let file_path = file.to_string_lossy().into_owned();
    let directory_path = directory.to_string_lossy().into_owned();
    let junction_path = junction.to_string_lossy().into_owned();
    let missing_path = missing.to_string_lossy().into_owned();
    let target_path = target.to_string_lossy().into_owned();

    for (path, expected) in [
        (&file_path, "regular"),
        (&directory_path, "regular"),
        (&junction_path, "reparse"),
        (&missing_path, "missing"),
    ] {
        let response = parse_reparse_inspector_response(
            reparse_inspector_request(1, "inspect", path).as_bytes(),
        );
        assert_eq!(response.field("schemaVersion").as_u64(), 1);
        assert_eq!(response.field("result").as_str(), expected);
    }

    let file_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &file_path).as_bytes(),
    );
    assert_eq!(file_identity.field("schemaVersion").as_u64(), 2);
    assert_eq!(
        file_identity.field("operation").as_str(),
        "inspect_identity_v2"
    );
    assert_eq!(file_identity.field("status").as_str(), "ok");
    assert_eq!(file_identity.field("objectKind").as_str(), "regular_file");
    assert!(!file_identity.field("isReparsePoint").as_bool());
    let file_volume = file_identity.field("volumeIdentity").as_str().to_owned();
    let file_id = file_identity.field("fileId").as_str().to_owned();
    assert!(is_lower_hex(&file_volume, 16));
    assert!(is_lower_hex(&file_id, 32));

    let repeated_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &file_path).as_bytes(),
    );
    assert_eq!(
        repeated_identity.field("volumeIdentity").as_str(),
        file_volume
    );
    assert_eq!(repeated_identity.field("fileId").as_str(), file_id);

    let directory_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &directory_path).as_bytes(),
    );
    assert_eq!(directory_identity.field("status").as_str(), "ok");
    assert_eq!(directory_identity.field("objectKind").as_str(), "directory");
    assert!(!directory_identity.field("isReparsePoint").as_bool());
    assert!(is_lower_hex(
        directory_identity.field("volumeIdentity").as_str(),
        16
    ));
    assert!(is_lower_hex(
        directory_identity.field("fileId").as_str(),
        32
    ));

    let target_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &target_path).as_bytes(),
    );
    let junction_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &junction_path).as_bytes(),
    );
    assert_eq!(junction_identity.field("status").as_str(), "ok");
    assert_eq!(junction_identity.field("objectKind").as_str(), "directory");
    assert!(junction_identity.field("isReparsePoint").as_bool());
    assert!(
        junction_identity.field("volumeIdentity").as_str()
            != target_identity.field("volumeIdentity").as_str()
            || junction_identity.field("fileId").as_str()
                != target_identity.field("fileId").as_str(),
        "a junction must expose its own object identity instead of its target identity"
    );

    assert_reparse_inspector_exact(
        reparse_inspector_request(2, "inspect_identity_v2", &missing_path).as_bytes(),
        "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"missing\"}\n",
    );

    fs::remove_dir(&junction).expect("remove junction");
}

#[test]
fn reparse_inspector_chain_and_security_operations() {
    let temp = TempDir::new("reparse-chain-security");
    let directory = temp.path().join("directory");
    let file = directory.join("regular.txt");
    let missing = temp.path().join("missing.txt");
    let target = temp.path().join("target");
    let junction = temp.path().join("junction");
    fs::create_dir(&directory).expect("create directory");
    fs::write(&file, "regular").expect("write file");
    fs::create_dir(&target).expect("create target");
    fs::write(target.join("leaf.txt"), "leaf").expect("write junction leaf");
    fs::create_dir(&junction).expect("create junction directory");
    create_junction(&junction, &target).expect("create junction");
    claim_token_user_owner(&directory);
    claim_token_user_owner(&file);
    claim_token_user_owner(&junction);

    let file_path = file.to_string_lossy().into_owned();
    let directory_path = directory.to_string_lossy().into_owned();
    let junction_path = junction.to_string_lossy().into_owned();
    let junction_leaf_path = junction.join("leaf.txt").to_string_lossy().into_owned();
    let missing_path = missing.to_string_lossy().into_owned();

    let file_identity = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_identity_v2", &file_path).as_bytes(),
    );
    let file_volume = file_identity.field("volumeIdentity").as_str().to_owned();
    let file_id = file_identity.field("fileId").as_str().to_owned();

    let chain = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_path_chain_v2", &file_path).as_bytes(),
    );
    assert_eq!(chain.field("schemaVersion").as_u64(), 2);
    assert_eq!(chain.field("operation").as_str(), "inspect_path_chain_v2");
    assert_eq!(chain.field("status").as_str(), "ok");
    let components = chain.field("components").as_array();
    assert_eq!(components.len(), expected_chain_component_count(&file));
    assert!(components.len() >= 3);
    for component in &components[..components.len() - 1] {
        assert_eq!(component.field("objectKind").as_str(), "directory");
    }
    let leaf = components.last().expect("chain leaf");
    assert_eq!(leaf.field("objectKind").as_str(), "regular_file");
    assert!(!leaf.field("isReparsePoint").as_bool());
    assert_eq!(leaf.field("volumeIdentity").as_str(), file_volume);
    assert_eq!(leaf.field("fileId").as_str(), file_id);
    for component in components {
        assert_eq!(component.field("volumeIdentity").as_str(), file_volume);
        assert!(is_lower_hex(component.field("volumeIdentity").as_str(), 16));
        assert!(is_lower_hex(component.field("fileId").as_str(), 32));
    }

    let junction_chain = parse_reparse_inspector_response(
        reparse_inspector_request(2, "inspect_path_chain_v2", &junction_leaf_path).as_bytes(),
    );
    assert_eq!(junction_chain.field("status").as_str(), "ok");
    let junction_components = junction_chain.field("components").as_array();
    assert_eq!(
        junction_components.len(),
        expected_chain_component_count(Path::new(&junction_leaf_path))
    );
    assert!(junction_components.len() >= 2);
    let junction_component = &junction_components[junction_components.len() - 2];
    assert_eq!(junction_component.field("objectKind").as_str(), "directory");
    assert!(junction_component.field("isReparsePoint").as_bool());
    let junction_leaf = junction_components.last().expect("junction chain leaf");
    assert_eq!(junction_leaf.field("objectKind").as_str(), "regular_file");
    assert!(!junction_leaf.field("isReparsePoint").as_bool());
    let leaf_volume = junction_leaf.field("volumeIdentity").as_str().to_owned();
    for component in junction_components {
        assert_eq!(component.field("volumeIdentity").as_str(), leaf_volume);
    }

    assert_reparse_inspector_exact(
        reparse_inspector_request(2, "inspect_path_chain_v2", &missing_path).as_bytes(),
        "{\"schemaVersion\":2,\"operation\":\"inspect_path_chain_v2\",\"status\":\"missing\"}\n",
    );

    for (path, expected_kind, expected_reparse) in [
        (&file_path, "regular_file", false),
        (&directory_path, "directory", false),
        (&junction_path, "directory", true),
    ] {
        let security = parse_reparse_inspector_response(
            reparse_inspector_request(3, "inspect_path_security_v3", path).as_bytes(),
        );
        assert_eq!(security.field("schemaVersion").as_u64(), 3);
        assert_eq!(
            security.field("operation").as_str(),
            "inspect_path_security_v3"
        );
        assert_eq!(security.field("status").as_str(), "ok");
        assert_eq!(security.field("objectKind").as_str(), expected_kind);
        assert_eq!(security.field("isReparsePoint").as_bool(), expected_reparse);
        assert!(security.field("currentUserOwner").as_bool());
        assert!(is_lower_hex(security.field("volumeIdentity").as_str(), 16));
        assert!(is_lower_hex(security.field("fileId").as_str(), 32));
        if path == &file_path {
            assert_eq!(security.field("volumeIdentity").as_str(), file_volume);
            assert_eq!(security.field("fileId").as_str(), file_id);
        }
    }

    assert_reparse_inspector_exact(
        reparse_inspector_request(3, "inspect_path_security_v3", &missing_path).as_bytes(),
        "{\"schemaVersion\":3,\"operation\":\"inspect_path_security_v3\",\"status\":\"indeterminate\"}\n",
    );

    fs::remove_dir(&junction).expect("remove junction");
}

#[test]
fn reparse_inspector_rejects_invalid_protocol_inputs() {
    let temp = TempDir::new("reparse-invalid");
    let file = temp.path().join("regular.txt");
    fs::write(&file, "regular").expect("write file");
    let path = file.to_string_lossy().into_owned();
    let legacy_indeterminate = "{\"schemaVersion\":1,\"result\":\"indeterminate\"}\n";
    let identity_indeterminate = "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n";
    let chain_indeterminate = "{\"schemaVersion\":2,\"operation\":\"inspect_path_chain_v2\",\"status\":\"indeterminate\"}\n";
    let security_indeterminate = "{\"schemaVersion\":3,\"operation\":\"inspect_path_security_v3\",\"status\":\"indeterminate\"}\n";

    let valid_legacy = reparse_inspector_request(1, "inspect", &path);
    assert_reparse_inspector_exact(b"", legacy_indeterminate);
    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice(valid_legacy.as_bytes());
    assert_reparse_inspector_exact(&bom, legacy_indeterminate);
    assert_reparse_inspector_exact(&[0xFF, 0xFE], legacy_indeterminate);
    assert_reparse_inspector_exact(b"{", legacy_indeterminate);
    assert_reparse_inspector_exact(
        format!("{}\n", valid_legacy).as_bytes(),
        legacy_indeterminate,
    );
    assert_reparse_inspector_exact(
        format!("{}\r", valid_legacy).as_bytes(),
        legacy_indeterminate,
    );
    assert_reparse_inspector_exact(
        format!("{} // comment", valid_legacy).as_bytes(),
        legacy_indeterminate,
    );
    assert_reparse_inspector_exact(
        b"{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":1}}}}}",
        legacy_indeterminate,
    );
    let mut trailing_comma = valid_legacy.clone();
    trailing_comma.pop();
    trailing_comma.push_str(",}");
    assert_reparse_inspector_exact(trailing_comma.as_bytes(), legacy_indeterminate);
    let duplicate_key = format!(
        "{{\"schemaVersion\":1,\"schemaVersion\":1,\"operation\":\"inspect\",\"path\":{}}}",
        wire_json_string(&path)
    );
    assert_reparse_inspector_exact(duplicate_key.as_bytes(), legacy_indeterminate);
    let extra_key = format!(
        "{{\"schemaVersion\":1,\"operation\":\"inspect\",\"path\":{},\"extra\":true}}",
        wire_json_string(&path)
    );
    assert_reparse_inspector_exact(extra_key.as_bytes(), legacy_indeterminate);
    let wildcard = format!(
        "{}\\*.txt",
        temp.path().to_string_lossy().trim_end_matches('\\')
    );
    assert_reparse_inspector_exact(
        reparse_inspector_request(1, "inspect", &wildcard).as_bytes(),
        legacy_indeterminate,
    );
    let oversized = vec![b' '; 64 * 1024 + 1];
    assert_reparse_inspector_exact(&oversized, legacy_indeterminate);

    let v2_extra = format!(
        "{{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"path\":{},\"extra\":true}}",
        wire_json_string("C:\\valid")
    );
    assert_reparse_inspector_exact(v2_extra.as_bytes(), identity_indeterminate);
    let v2_duplicate = format!(
        "{{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"path\":{},\"path\":{}}}",
        wire_json_string("C:\\valid"),
        wire_json_string("C:\\other")
    );
    assert_reparse_inspector_exact(v2_duplicate.as_bytes(), identity_indeterminate);
    for invalid_path in [
        "\\\\server\\share\\object",
        "\\\\?\\C:\\object",
        "C:relative",
        "C:\\*.txt",
    ] {
        assert_reparse_inspector_exact(
            reparse_inspector_request(2, "inspect_identity_v2", invalid_path).as_bytes(),
            identity_indeterminate,
        );
    }
    for invalid_path in ["\\\\server\\share\\object", "\\\\?\\C:\\object"] {
        assert_reparse_inspector_exact(
            reparse_inspector_request(2, "inspect_path_chain_v2", invalid_path).as_bytes(),
            chain_indeterminate,
        );
        assert_reparse_inspector_exact(
            reparse_inspector_request(3, "inspect_path_security_v3", invalid_path).as_bytes(),
            security_indeterminate,
        );
    }
    assert_reparse_inspector_exact(
        reparse_inspector_request(2, "inspect_path_security_v3", "C:\\valid").as_bytes(),
        security_indeterminate,
    );
    assert_reparse_inspector_exact(
        reparse_inspector_request(3, "inspect_identity_v2", "C:\\valid").as_bytes(),
        identity_indeterminate,
    );
    assert_reparse_inspector_exact(
        b"{\"schemaVersion\":2.0,\"operation\":\"inspect_identity_v2\",\"path\":\"C:\\\\valid\"}",
        legacy_indeterminate,
    );
    assert_reparse_inspector_exact(
        b"{\"schemaVersion\":2,\"operation\":123,\"path\":\"C:\\\\valid\"}",
        legacy_indeterminate,
    );
}

fn parse_trailing_json_line(text: &str) -> Json {
    let line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| line.starts_with('{'))
        .unwrap_or_else(|| panic!("missing JSON error line in: {:?}", text));
    Parser::new(line).parse()
}

fn invoke_voice_failure(arguments: &[&str]) -> Json {
    let output = invoke_text(&args(arguments));
    assert_eq!(
        output.status.code(),
        Some(1),
        "voice-capture failure must exit 1; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stderr = String::from_utf8(output.stderr).expect("stderr must be UTF-8");
    let parsed = parse_trailing_json_line(&stderr);
    assert_eq!(parsed.field("state").as_str(), "failed");
    assert!(!parsed.field("reason").as_str().is_empty());
    assert!(parsed.field("format").as_str() == "16000Hz_1ch_16bit");
    parsed
}

fn invoke_voice_playback_failure(arguments: &[&str]) -> Json {
    let output = invoke_text(&args(arguments));
    assert_eq!(
        output.status.code(),
        Some(1),
        "voice-playback failure must exit 1; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stdout.is_empty(),
        "voice-playback failure must not write stdout; stdout={:?}",
        String::from_utf8_lossy(&output.stdout)
    );
    let stderr = String::from_utf8(output.stderr).expect("stderr must be UTF-8");
    let parsed = parse_trailing_json_line(&stderr);
    assert_eq!(parsed.field("state").as_str(), "failed");
    parsed
}

fn unique_voice_event(tag: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "GameBuddyVoiceTest_{}_{}_{}",
        std::process::id(),
        tag,
        unique
    )
}

#[test]
fn voice_capture_contract_and_fail_closed_arguments() {
    let (success, json) = invoke(&args(&["version"]));
    assert!(success);
    let commands: Vec<&str> = json
        .field("commands")
        .as_array()
        .iter()
        .map(|value| value.as_str())
        .collect();
    assert_eq!(commands.len(), 16);
    assert!(commands.contains(&"voice-capture"));
    assert!(commands.contains(&"voice-playback"));

    for arguments in [
        vec!["voice-capture"],
        vec!["voice-capture", "--mode", "bogus"],
        vec!["voice-capture", "--mode"],
        vec!["voice-capture", "--mode", "list", "--bogus", "x"],
        vec!["voice-capture", "--mode", "list", "--device"],
    ] {
        let failure = invoke_voice_failure(&arguments);
        assert_eq!(failure.field("reason").as_str(), "windows_capture_failed");
    }

    let missing_event = unique_voice_event("missing");
    let failure = invoke_voice_failure(&[
        "voice-capture",
        "--mode",
        "stop",
        "--device",
        "default",
        "--event-name",
        &missing_event,
    ]);
    assert_eq!(failure.field("reason").as_str(), "windows_capture_failed");

    let failure = invoke_voice_failure(&[
        "voice-capture",
        "--mode",
        "stop",
        "--device",
        "wasapi:bad!id",
        "--event-name",
        "ignored",
    ]);
    assert_eq!(
        failure.field("reason").as_str(),
        "invalid_windows_input_device"
    );

    let failure = invoke_voice_failure(&[
        "voice-capture",
        "--mode",
        "capture",
        "--device",
        "default",
        "--pcm-path",
        "C:\\temp\\x.pcm",
        "--ready-path",
        "C:\\temp\\x.ready",
        "--receipt-path",
        "C:\\temp\\x.json",
    ]);
    assert_eq!(failure.field("reason").as_str(), "capture_event_required");

    let failure = invoke_voice_failure(&[
        "voice-capture",
        "--mode",
        "capture",
        "--device",
        "default",
        "--event-name",
        "evt",
        "--pcm-path",
        "relative.pcm",
        "--ready-path",
        "C:\\temp\\x.ready",
        "--receipt-path",
        "C:\\temp\\x.json",
    ]);
    assert_eq!(failure.field("reason").as_str(), "capture_path_required");

    for duration in ["99", "60001", "not-a-number"] {
        let failure = invoke_voice_failure(&[
            "voice-capture",
            "--mode",
            "probe",
            "--device",
            "default",
            "--max-duration-ms",
            duration,
        ]);
        assert_eq!(failure.field("reason").as_str(), "invalid_capture_duration");
    }

    let output = invoke_text(&args(&[
        "voice-capture",
        "--mode",
        "resident",
        "--device",
        "wasapi:bad!id",
    ]));
    assert_eq!(output.status.code(), Some(3));
    let stdout = String::from_utf8(output.stdout).expect("resident stdout must be UTF-8");
    let line = stdout
        .lines()
        .next()
        .expect("resident startup failure line");
    let parsed = Parser::new(line.trim()).parse();
    assert_eq!(parsed.field("state").as_str(), "failed");
    assert_eq!(
        parsed.field("reason").as_str(),
        "invalid_windows_input_device"
    );
    let stderr = String::from_utf8(output.stderr).expect("resident stderr must be UTF-8");
    let parsed_stderr = parse_trailing_json_line(&stderr);
    assert_eq!(parsed_stderr.field("state").as_str(), "failed");
}

#[test]
fn voice_playback_contract_and_fail_closed_arguments() {
    let (success, json) = invoke(&args(&["version"]));
    assert!(success);
    let commands: Vec<&str> = json
        .field("commands")
        .as_array()
        .iter()
        .map(|value| value.as_str())
        .collect();
    assert_eq!(commands.len(), 16);
    assert!(commands.contains(&"voice-playback"));

    for arguments in [
        vec!["voice-playback"],
        vec!["voice-playback", "--mode", "bogus"],
        vec!["voice-playback", "--mode"],
        vec!["voice-playback", "--mode", "list", "--bogus", "x"],
    ] {
        let failure = invoke_voice_playback_failure(&arguments);
        assert_eq!(failure.field("reason").as_str(), "windows_audio_failed");
    }

    for arguments in [
        vec![
            "voice-playback",
            "--mode",
            "list",
            "--device",
            "waveout:bad",
        ],
        vec!["voice-playback", "--mode", "probe", "--device", "wavein:0"],
        vec![
            "voice-playback",
            "--mode",
            "list",
            "--device",
            "waveout:10000",
        ],
    ] {
        let failure = invoke_voice_playback_failure(&arguments);
        assert_eq!(
            failure.field("reason").as_str(),
            "invalid_windows_output_device"
        );
    }

    let failure = invoke_voice_playback_failure(&["voice-playback", "--mode", "play"]);
    assert_eq!(failure.field("reason").as_str(), "pcm_file_required");

    let temp = TempDir::new("voice-playback");
    let missing = temp.path().join("missing.pcm");
    let missing_text = missing.to_string_lossy().into_owned();
    let failure = invoke_voice_playback_failure(&[
        "voice-playback",
        "--mode",
        "play",
        "--device",
        "default",
        "--pcm-path",
        &missing_text,
    ]);
    assert_eq!(failure.field("reason").as_str(), "pcm_file_required");

    let odd_file = temp.path().join("odd.pcm");
    fs::write(&odd_file, [1u8, 2, 3]).expect("write odd pcm");
    let odd_text = odd_file.to_string_lossy().into_owned();
    let failure = invoke_voice_playback_failure(&[
        "voice-playback",
        "--mode",
        "play",
        "--device",
        "default",
        "--pcm-path",
        &odd_text,
    ]);
    assert_eq!(failure.field("reason").as_str(), "invalid_pcm16_audio");

    let empty_file = temp.path().join("empty.pcm");
    fs::write(&empty_file, []).expect("write empty pcm");
    let empty_text = empty_file.to_string_lossy().into_owned();
    let failure = invoke_voice_playback_failure(&[
        "voice-playback",
        "--mode",
        "play",
        "--device",
        "default",
        "--pcm-path",
        &empty_text,
    ]);
    assert_eq!(failure.field("reason").as_str(), "invalid_pcm16_audio");
}

#[test]
fn voice_playback_list_returns_json_array() {
    let output = invoke_text(&args(&["voice-playback", "--mode", "list"]));
    assert_eq!(
        output.status.code(),
        Some(0),
        "list must succeed; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).expect("list stdout must be UTF-8");
    let parsed = Parser::new(stdout.trim()).parse();
    for item in parsed.as_array() {
        let id = item.field("id").as_str();
        assert!(id.starts_with("waveout:"), "unexpected list id {}", id);
        let name = item.field("name").as_str();
        assert!(!name.trim().is_empty() && name.len() <= 256);
    }
}

#[test]
fn voice_capture_list_returns_json_array() {
    let output = invoke_text(&args(&["voice-capture", "--mode", "list"]));
    assert_eq!(
        output.status.code(),
        Some(0),
        "list must succeed; stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).expect("list stdout must be UTF-8");
    let trimmed = stdout.trim();
    let parsed = Parser::new(trimmed).parse();
    let items = parsed.as_array();
    for item in items {
        let id = item.field("id").as_str();
        assert!(
            id.starts_with("wasapi:") || id.starts_with("wavein:"),
            "unexpected list id {}",
            id
        );
        let name = item.field("name").as_str();
        assert!(!name.trim().is_empty() && name.len() <= 256);
        assert!(matches!(item.field("isLoopback"), Json::Bool(_)));
        assert!(matches!(item.field("endpointDataFlow"), Json::String(_)));
        assert!(matches!(item.field("endpointFormFactor"), Json::String(_)));
        assert!(matches!(item.field("endpointId"), Json::String(_)));
    }
}

#[test]
fn voice_capture_resident_lifecycle_over_stdin() {
    let mut child = ChildLines::spawn(&["voice-capture", "--mode", "resident"]);
    let ready = child.read_json();
    assert_eq!(ready.field("state").as_str(), "resident_ready");
    assert_eq!(ready.field("mode").as_str(), "resident");

    child.send_line("bogus-command");
    let unknown = child.read_json();
    assert_eq!(unknown.field("state").as_str(), "failed");
    assert_eq!(unknown.field("reason").as_str(), "resident_unknown_command");

    child.send_line("capture|broken");
    let invalid = child.read_json();
    assert_eq!(invalid.field("state").as_str(), "failed");
    assert_eq!(
        invalid.field("reason").as_str(),
        "resident_protocol_invalid"
    );

    child.send_line("shutdown");
    let closed = child.read_json();
    assert_eq!(closed.field("state").as_str(), "resident_closed");
    assert_eq!(closed.field("mode").as_str(), "resident");
    let status = child.wait_exit(Duration::from_secs(5));
    assert_eq!(status.code(), Some(0));
    child.close_stdin();
    child.expect_no_more_output();
}

#[test]
fn voice_capture_resident_exits_cleanly_on_eof() {
    let mut child = ChildLines::spawn(&["voice-capture", "--mode", "resident"]);
    let ready = child.read_json();
    assert_eq!(ready.field("state").as_str(), "resident_ready");
    child.close_stdin();
    let closed = child.read_json();
    assert_eq!(closed.field("state").as_str(), "resident_closed");
    let status = child.wait_exit(Duration::from_secs(5));
    assert_eq!(status.code(), Some(0));
    child.expect_no_more_output();
}
