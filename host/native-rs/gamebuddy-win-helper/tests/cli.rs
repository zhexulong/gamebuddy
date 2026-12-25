use std::ffi::{c_void, OsStr, OsString};
use std::fs;
use std::net::TcpListener;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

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
extern "system" {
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
extern "system" {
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
            Json::Number(value) if *value >= 0 => *value as u64,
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

fn snapshot_processes() -> Vec<(u32, u32, String)> {
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Vec::new();
    }
    let mut entry: ProcessEntry32W = unsafe { std::mem::zeroed() };
    entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
    let mut rows = Vec::new();
    let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) };
    while ok != 0 {
        let end = entry
            .sz_exe_file
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(entry.sz_exe_file.len());
        let name = String::from_utf16_lossy(&entry.sz_exe_file[..end]);
        rows.push((entry.th32_process_id, entry.th32_parent_process_id, name));
        ok = unsafe { Process32NextW(snapshot, &mut entry) };
    }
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
    let words = (total_bytes + 7) / 8;
    let mut buffer = vec![0u64; words];
    let bytes =
        unsafe { std::slice::from_raw_parts_mut(buffer.as_mut_ptr() as *mut u8, total_bytes) };

    bytes[0..4].copy_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    bytes[4..6].copy_from_slice(&(data_length as u16).to_le_bytes());
    bytes[6..8].copy_from_slice(&0u16.to_le_bytes());

    let substitute_bytes = (substitute.len() * 2) as u16;
    let print_offset = ((substitute.len() + 1) * 2) as u16;
    let print_bytes = (print.len() * 2) as u16;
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
        return Err(format!("CreateFileW failed with win32 error {}", unsafe {
            GetLastError()
        }));
    }
    let mut returned = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            handle,
            FSCTL_SET_REPARSE_POINT,
            buffer.as_ptr() as *const c_void,
            total_bytes as u32,
            ptr::null_mut(),
            0,
            &mut returned,
            ptr::null_mut(),
        )
    };
    let error = if ok == 0 {
        Some(unsafe { GetLastError() })
    } else {
        None
    };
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
    let startup = unsafe { WSAStartup(0x0202, wsa_data.as_mut_ptr() as *mut c_void) };
    if startup != 0 {
        return Err(format!("WSAStartup failed with {}", startup));
    }

    let handle = unsafe { socket(1, 1, 0) };
    if handle == usize::MAX {
        let error = unsafe { WSAGetLastError() };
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
    let address_length = (2 + path_bytes.len() + 1) as i32;
    let result = unsafe {
        bind(
            handle,
            &address as *const SockAddrUn as *const c_void,
            address_length,
        )
    };
    if result != 0 {
        let error = unsafe { WSAGetLastError() };
        unsafe {
            closesocket(handle);
            WSACleanup();
        }
        return Err(format!("bind(AF_UNIX) failed with {}", error));
    }
    Ok((handle, true))
}

fn release_af_unix_socket(handle: usize) {
    unsafe {
        closesocket(handle);
        WSACleanup();
    }
}

fn open_exclusive(path: &Path) -> Result<isize, u32> {
    let path_wide = wide(path);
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
    assert_eq!(json.field("version").as_str(), "0.2.0");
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
            "pick-folder"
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

    unsafe {
        CloseHandle(handle);
    }

    let (success, json) = invoke(&probe_args);
    assert!(success);
    assert!(json.field("acquired").as_bool());
}

#[test]
fn ensure_owner_owned_directory() {
    let temp = TempDir::new("owner-owned");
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
            let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, child_pid) };
            if handle != 0 {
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
