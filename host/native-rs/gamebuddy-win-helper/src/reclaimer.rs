use crate::json::Value;
use crate::win;
use crate::{CliError, ParsedArgs};
use std::collections::HashSet;
use std::ffi::{OsStr, OsString, c_void};
use std::io::{self, BufRead, BufReader, Write};
use std::mem::size_of;
use std::ptr;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SCHEMA_VERSION: i32 = 1;
const RECLAIM_OPERATION: &str = "reclaim_stale_lock";
const RELEASE_OPERATION: &str = "release_owned_lock";
const STALE_MALFORMED_POLICY: &str = "stale_malformed";
const STALE_VALID_DEAD_POLICY: &str = "stale_valid_dead";
const MAXIMUM_REQUEST_BYTES: usize = 64 * 1024;
const MAXIMUM_OWNER_BYTES: usize = 65_536;
const MAXIMUM_JSON_DEPTH: usize = 32;
const OBSERVATION_INTERVAL_MS: u64 = 100;
const STALE_INTERVAL_100NS: i128 = 5 * 60 * 1000 * 10_000;
const MAX_FILETIME: i64 = 2_650_467_743_999_999_999;
const WINDOWS_EPOCH_OFFSET_100NS: i128 = 116_444_736_000_000_000;
const TOKEN_LENGTH: usize = 36;
const ERROR_INVALID_PARAMETER: u32 = 87;
const ERROR_NOT_FOUND: u32 = 1168;
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "CONIN$",
    "CONOUT$",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Policy {
    StaleMalformed,
    StaleValidDead,
}

enum Request {
    Reclaim {
        root: String,
        segments: Vec<String>,
        policy: Policy,
    },
    Release {
        root: String,
        segments: Vec<String>,
        token: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OwnerKind {
    Valid,
    Malformed,
    ZeroByte,
}

struct OwnerInfo {
    kind: OwnerKind,
    bytes: Vec<u8>,
    token: Option<String>,
    pid: Option<i64>,
}

impl OwnerInfo {
    fn valid(bytes: Vec<u8>, token: String, pid: i64) -> Self {
        Self {
            kind: OwnerKind::Valid,
            bytes,
            token: Some(token),
            pid: Some(pid),
        }
    }

    fn malformed(bytes: Vec<u8>) -> Self {
        Self {
            kind: OwnerKind::Malformed,
            bytes,
            token: None,
            pid: None,
        }
    }

    fn zero_byte(bytes: Vec<u8>) -> Self {
        Self {
            kind: OwnerKind::ZeroByte,
            bytes,
            token: None,
            pid: None,
        }
    }

    fn same_owner(&self, other: &OwnerInfo) -> bool {
        self.kind == other.kind && self.bytes == other.bytes
    }
}

struct FileFacts {
    volume_serial_number: u64,
    file_id: [u8; 16],
    attributes: u32,
    last_write_time: i64,
    change_time: i64,
    size: i64,
    is_directory: bool,
}

impl FileFacts {
    fn is_regular_file(&self) -> bool {
        (self.attributes & win::FILE_ATTRIBUTE_REPARSE_POINT) == 0 && !self.is_directory
    }
}

struct OpenedChain {
    handles: Vec<win::Handle>,
}

impl OpenedChain {
    fn leaf(&self) -> win::Handle {
        self.handles[self.handles.len() - 1]
    }
}

impl Drop for OpenedChain {
    fn drop(&mut self) {
        close_all(&mut self.handles);
    }
}

pub(crate) fn run(args: &[OsString]) -> Result<i32, CliError> {
    ParsedArgs::parse(args, &[])?;
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut pending: Vec<u8> = Vec::new();
    let mut processed_any = false;
    loop {
        let frame = match read_frame(&mut reader, &mut pending) {
            Ok(frame) => frame,
            Err(()) => {
                write_response("indeterminate");
                return Ok(0);
            }
        };
        let Some(bytes) = frame else {
            if !processed_any {
                write_response("indeterminate");
            }
            return Ok(0);
        };
        let result = match handle_frame(&bytes) {
            Ok(result) => result,
            Err(()) => {
                write_response("indeterminate");
                return Ok(0);
            }
        };
        write_response(result);
        processed_any = true;
    }
}

fn handle_frame(bytes: &[u8]) -> Result<&'static str, ()> {
    let request = parse_request(bytes)?;
    Ok(match request {
        Request::Reclaim {
            root,
            segments,
            policy,
        } => reclaim(&root, &segments, policy),
        Request::Release {
            root,
            segments,
            token,
        } => release(&root, &segments, &token),
    })
}

fn read_frame<R: BufRead>(reader: &mut R, pending: &mut Vec<u8>) -> Result<Option<Vec<u8>>, ()> {
    loop {
        let available = match reader.fill_buf() {
            Ok(buffer) => buffer,
            Err(_) => return Err(()),
        };
        if available.is_empty() {
            if pending.is_empty() {
                return Ok(None);
            }
            return Ok(Some(std::mem::take(pending)));
        }
        if let Some(position) = available.iter().position(|&byte| byte == b'\n') {
            if pending.len() + position > MAXIMUM_REQUEST_BYTES {
                return Err(());
            }
            if pending.is_empty() && position == 0 {
                return Err(());
            }
            pending.extend_from_slice(&available[..position]);
            reader.consume(position + 1);
            return Ok(Some(std::mem::take(pending)));
        }
        if pending.len() + available.len() > MAXIMUM_REQUEST_BYTES {
            return Err(());
        }
        let length = available.len();
        pending.extend_from_slice(available);
        reader.consume(length);
    }
}

fn write_response(result: &str) {
    let line = format!("{{\"schemaVersion\":1,\"result\":\"{}\"}}\n", result);
    let stdout = io::stdout();
    let mut output = stdout.lock();
    let _ = output.write_all(line.as_bytes());
    let _ = output.flush();
}

fn parse_request(bytes: &[u8]) -> Result<Request, ()> {
    if bytes.is_empty() || has_utf8_bom(bytes) {
        return Err(());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| ())?;
    if text.is_empty() || text.contains('\r') || text.contains('\n') {
        return Err(());
    }
    let root_value = parse_strict(text)?;
    let entries = root_value.as_object().ok_or(())?;
    let schema = find_property(entries, "schemaVersion").ok_or(())?;
    if schema.json_int32() != Some(SCHEMA_VERSION) {
        return Err(());
    }
    let operation = find_property(entries, "operation")
        .ok_or(())?
        .as_string()
        .ok_or(())?;
    let root = find_property(entries, "root")
        .ok_or(())?
        .as_string()
        .ok_or(())?;
    if !is_valid_drive_root(root) {
        return Err(());
    }
    let segment_values = match find_property(entries, "segments").ok_or(())? {
        Value::Array(values) => values,
        _ => return Err(()),
    };
    let mut segments = Vec::with_capacity(segment_values.len());
    for value in segment_values {
        let segment = value.as_string().ok_or(())?;
        segments.push(segment.to_string());
    }
    if !is_valid_segments(&segments) {
        return Err(());
    }
    if operation == RECLAIM_OPERATION {
        if !has_exact_keys(
            entries,
            &["schemaVersion", "operation", "policy", "root", "segments"],
        ) {
            return Err(());
        }
        let policy_value = find_property(entries, "policy")
            .ok_or(())?
            .as_string()
            .ok_or(())?;
        let policy = match policy_value {
            STALE_MALFORMED_POLICY => Policy::StaleMalformed,
            STALE_VALID_DEAD_POLICY => Policy::StaleValidDead,
            _ => return Err(()),
        };
        Ok(Request::Reclaim {
            root: root.to_string(),
            segments,
            policy,
        })
    } else if operation == RELEASE_OPERATION {
        if !has_exact_keys(
            entries,
            &["schemaVersion", "operation", "token", "root", "segments"],
        ) {
            return Err(());
        }
        let token = find_property(entries, "token")
            .ok_or(())?
            .as_string()
            .ok_or(())?;
        if !is_valid_token(token) {
            return Err(());
        }
        Ok(Request::Release {
            root: root.to_string(),
            segments,
            token: token.to_string(),
        })
    } else {
        Err(())
    }
}

fn has_exact_keys(entries: &[(String, Value)], expected: &[&str]) -> bool {
    if entries.len() != expected.len() {
        return false;
    }
    let keys: HashSet<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
    keys.len() == expected.len() && expected.iter().all(|name| keys.contains(name))
}

fn find_property<'a>(entries: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
}

fn has_utf8_bom(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf
}

fn is_valid_drive_root(root: &str) -> bool {
    let bytes = root.as_bytes();
    bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\'
}

fn is_valid_segments(segments: &[String]) -> bool {
    if segments.is_empty() {
        return false;
    }
    for (index, segment) in segments.iter().enumerate() {
        if !is_safe_segment(segment) {
            return false;
        }
        if index == segments.len() - 1 && !ends_with_lock(segment) {
            return false;
        }
    }
    true
}

fn ends_with_lock(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    if bytes.len() < 5 {
        return false;
    }
    bytes[bytes.len() - 5..]
        .iter()
        .zip(b".lock")
        .all(|(left, right)| left.eq_ignore_ascii_case(right))
}

fn is_safe_segment(segment: &str) -> bool {
    if segment.is_empty() || segment == "." || segment == ".." {
        return false;
    }
    if segment.contains('\0') {
        return false;
    }
    if segment
        .chars()
        .any(|ch| matches!(ch, '\\' | '/' | ':' | '*' | '?' | '<' | '>' | '"' | '|'))
    {
        return false;
    }
    if segment.ends_with(' ') || segment.ends_with('.') {
        return false;
    }
    !is_reserved_device_name(segment)
}

fn is_reserved_device_name(segment: &str) -> bool {
    let base_name = segment.split('.').next().unwrap_or("");
    !base_name.is_empty()
        && RESERVED_NAMES
            .iter()
            .any(|name| base_name.eq_ignore_ascii_case(name))
}

fn is_valid_token(token: &str) -> bool {
    token.len() == TOKEN_LENGTH
        && token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

fn parse_strict(input: &str) -> Result<Value, ()> {
    let mut parser = StrictParser {
        input,
        bytes: input.as_bytes(),
        pos: 0,
    };
    parser.skip_whitespace();
    let value = parser.parse_value(1)?;
    parser.skip_whitespace();
    if parser.pos != parser.bytes.len() {
        return Err(());
    }
    Ok(value)
}

struct StrictParser<'a> {
    input: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> StrictParser<'a> {
    fn skip_whitespace(&mut self) {
        while let Some(byte) = self.bytes.get(self.pos) {
            if matches!(byte, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self, depth: usize) -> Result<Value, ()> {
        self.skip_whitespace();
        match self.peek() {
            Some(b'{') => {
                if depth > MAXIMUM_JSON_DEPTH {
                    return Err(());
                }
                self.parse_object(depth)
            }
            Some(b'[') => {
                if depth > MAXIMUM_JSON_DEPTH {
                    return Err(());
                }
                self.parse_array(depth)
            }
            Some(b'"') => Ok(Value::String(self.parse_string()?)),
            Some(b't') => {
                self.expect_literal("true")?;
                Ok(Value::Bool(true))
            }
            Some(b'f') => {
                self.expect_literal("false")?;
                Ok(Value::Bool(false))
            }
            Some(b'n') => {
                self.expect_literal("null")?;
                Ok(Value::Null)
            }
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number(),
            _ => Err(()),
        }
    }

    fn expect_literal(&mut self, literal: &str) -> Result<(), ()> {
        if self.bytes[self.pos..].starts_with(literal.as_bytes()) {
            self.pos += literal.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<Value, ()> {
        self.pos += 1;
        self.skip_whitespace();
        let mut entries: Vec<(String, Value)> = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Value::Object(entries));
        }
        loop {
            self.skip_whitespace();
            if self.peek() != Some(b'"') {
                return Err(());
            }
            let key = self.parse_string()?;
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return Err(());
            }
            self.pos += 1;
            let value = self.parse_value(depth + 1)?;
            if entries.iter().any(|(existing, _)| existing == &key) {
                return Err(());
            }
            entries.push((key, value));
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Value::Object(entries));
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<Value, ()> {
        self.pos += 1;
        self.skip_whitespace();
        let mut values = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Value::Array(values));
        }
        loop {
            values.push(self.parse_value(depth + 1)?);
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Value::Array(values));
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_string(&mut self) -> Result<String, ()> {
        if self.peek() != Some(b'"') {
            return Err(());
        }
        self.pos += 1;
        let mut output = String::new();
        loop {
            let byte = self.peek().ok_or(())?;
            if byte == b'"' {
                self.pos += 1;
                return Ok(output);
            }
            if byte == b'\\' {
                self.pos += 1;
                let escaped = self.peek().ok_or(())?;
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
                        let first = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&first) {
                            if self.peek() != Some(b'\\') {
                                return Err(());
                            }
                            self.pos += 1;
                            if self.peek() != Some(b'u') {
                                return Err(());
                            }
                            self.pos += 1;
                            let second = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&second) {
                                return Err(());
                            }
                            let combined = 0x10000
                                + (((first - 0xD800) as u32) << 10)
                                + (second - 0xDC00) as u32;
                            output.push(char::from_u32(combined).ok_or(())?);
                        } else if (0xDC00..=0xDFFF).contains(&first) {
                            return Err(());
                        } else {
                            output.push(char::from_u32(first as u32).ok_or(())?);
                        }
                    }
                    _ => return Err(()),
                }
                continue;
            }
            if byte < 0x20 {
                return Err(());
            }
            let remaining = &self.input[self.pos..];
            let ch = remaining.chars().next().ok_or(())?;
            output.push(ch);
            self.pos += ch.len_utf8();
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, ()> {
        if self.pos + 4 > self.bytes.len() {
            return Err(());
        }
        let slice = &self.bytes[self.pos..self.pos + 4];
        let mut value: u16 = 0;
        for byte in slice {
            let digit = match byte {
                b'0'..=b'9' => u16::from(byte - b'0'),
                b'a'..=b'f' => u16::from(byte - b'a') + 10,
                b'A'..=b'F' => u16::from(byte - b'A') + 10,
                _ => return Err(()),
            };
            value = (value << 4) | digit;
        }
        self.pos += 4;
        Ok(value)
    }

    fn parse_number(&mut self) -> Result<Value, ()> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(());
                }
            }
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok(Value::Number(self.input[start..self.pos].to_string()))
    }
}

fn value_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(raw) => {
            if raw
                .as_bytes()
                .iter()
                .any(|byte| matches!(byte, b'.' | b'e' | b'E'))
            {
                None
            } else {
                raw.parse::<i64>().ok()
            }
        }
        _ => None,
    }
}

fn reclaim(root: &str, segments: &[String], policy: Policy) -> &'static str {
    let (chain, open_category) = open_chain(root, segments);
    let Some(chain) = chain else {
        return open_category;
    };
    let handle = chain.leaf();
    let before = match query(handle) {
        Some(facts) => facts,
        None => return "indeterminate",
    };
    if !before.is_regular_file() {
        return "kept_not_regular";
    }
    let owner = match read_owner(handle, before.size) {
        Some(owner) => owner,
        None => return "indeterminate",
    };
    let now = current_filetime_100ns();
    match policy {
        Policy::StaleMalformed => {
            if owner.kind != OwnerKind::Malformed && owner.kind != OwnerKind::ZeroByte {
                return "kept_policy_mismatch";
            }
            if !is_stale(before.last_write_time, now) {
                return "kept_malformed_fresh";
            }
        }
        Policy::StaleValidDead => {
            if owner.kind != OwnerKind::Valid {
                return "kept_policy_mismatch";
            }
            if native_process_alive(owner.pid.unwrap_or(i64::MIN)) {
                return "kept_policy_mismatch";
            }
        }
    }

    thread::sleep(Duration::from_millis(OBSERVATION_INTERVAL_MS));
    let after = match query(handle) {
        Some(facts) => facts,
        None => return "indeterminate",
    };
    if !after.is_regular_file() {
        return "kept_not_regular";
    }
    if !same_file_facts(&before, &after) {
        return "kept_identity_changed";
    }
    let owner_after = match read_owner(handle, after.size) {
        Some(owner) => owner,
        None => return "indeterminate",
    };
    if !owner.same_owner(&owner_after) {
        return "kept_identity_changed";
    }
    if matches!(policy, Policy::StaleValidDead)
        && native_process_alive(owner_after.pid.unwrap_or(i64::MIN))
    {
        return "kept_policy_mismatch";
    }
    if !delete_via_handle(handle) {
        return "indeterminate";
    }
    "reclaimed"
}

fn release(root: &str, segments: &[String], token: &str) -> &'static str {
    let (chain, open_category) = open_chain(root, segments);
    let Some(chain) = chain else {
        return open_category;
    };
    let handle = chain.leaf();
    let facts = match query(handle) {
        Some(facts) => facts,
        None => return "indeterminate",
    };
    if !facts.is_regular_file() {
        return "kept_not_regular";
    }
    let owner = match read_owner(handle, facts.size) {
        Some(owner) => owner,
        None => return "indeterminate",
    };
    if owner.kind != OwnerKind::Valid || owner.token.as_deref() != Some(token) {
        return "kept_token_mismatch";
    }
    if !delete_via_handle(handle) {
        return "indeterminate";
    }
    "released"
}

fn open_chain(root: &str, segments: &[String]) -> (Option<OpenedChain>, &'static str) {
    if segments.is_empty() {
        return (None, "indeterminate");
    }
    let mut handles: Vec<win::Handle> = Vec::new();
    let (parent, category) = open_drive_root(root);
    if parent == win::INVALID_HANDLE_VALUE {
        return (None, category);
    }
    handles.push(parent);
    let mut parent = parent;
    for segment in &segments[..segments.len() - 1] {
        let (child, child_category) = open_child_directory(parent, segment);
        if child == win::INVALID_HANDLE_VALUE {
            close_all(&mut handles);
            return (None, child_category);
        }
        handles.push(child);
        parent = child;
    }
    let (leaf, leaf_category) = open_leaf(parent, &segments[segments.len() - 1]);
    if leaf == win::INVALID_HANDLE_VALUE {
        close_all(&mut handles);
        return (None, leaf_category);
    }
    handles.push(leaf);
    (Some(OpenedChain { handles }), "indeterminate")
}

fn close_all(handles: &mut Vec<win::Handle>) {
    for &handle in handles.iter().rev() {
        // SAFETY: each handle in the vector is a live handle returned by a successful open and is closed once here.
        unsafe {
            win::close_handle(handle);
        }
    }
    handles.clear();
}

fn open_drive_root(root: &str) -> (win::Handle, &'static str) {
    let wide = crate::to_wide(OsStr::new(root));
    // SAFETY: wide is a NUL-terminated UTF-16 drive root, the flags are valid, and a null security-attributes pointer is allowed.
    let handle = unsafe {
        win::create_file_w(
            wide.as_ptr(),
            win::FILE_LIST_DIRECTORY | win::FILE_READ_ATTRIBUTES | win::SYNCHRONIZE_ACCESS,
            win::FILE_SHARE_READ | win::FILE_SHARE_WRITE,
            ptr::null(),
            win::OPEN_EXISTING,
            win::FILE_FLAG_OPEN_REPARSE_POINT
                | win::FILE_FLAG_BACKUP_SEMANTICS
                | win::FILE_FLAG_SYNCHRONOUS_IO_NONALERT,
            0,
        )
    };
    if handle == win::INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        let category =
            if error == crate::ERROR_FILE_NOT_FOUND || error == crate::ERROR_PATH_NOT_FOUND {
                "missing"
            } else {
                "indeterminate"
            };
        return (win::INVALID_HANDLE_VALUE, category);
    }
    if !is_non_reparse_directory(handle) {
        // SAFETY: handle is a live file handle returned by CreateFileW.
        unsafe {
            win::close_handle(handle);
        }
        return (win::INVALID_HANDLE_VALUE, "kept_not_regular");
    }
    (handle, "indeterminate")
}

fn open_child_directory(root_directory: win::Handle, name: &str) -> (win::Handle, &'static str) {
    let (handle, status) = nt_open_child(
        root_directory,
        name,
        win::FILE_LIST_DIRECTORY | win::FILE_READ_ATTRIBUTES | win::SYNCHRONIZE_ACCESS,
        win::FILE_SHARE_READ | win::FILE_SHARE_WRITE,
        win::FILE_DIRECTORY_FILE | win::FILE_OPEN_REPARSE_POINT | win::FILE_SYNCHRONOUS_IO_NONALERT,
    );
    if handle == win::INVALID_HANDLE_VALUE || handle == 0 {
        return (win::INVALID_HANDLE_VALUE, map_open_status(status));
    }
    if !is_non_reparse_directory(handle) {
        // SAFETY: handle is a live file handle returned by nt_open_child.
        unsafe {
            win::close_handle(handle);
        }
        return (win::INVALID_HANDLE_VALUE, "kept_not_regular");
    }
    (handle, "indeterminate")
}

fn open_leaf(root_directory: win::Handle, name: &str) -> (win::Handle, &'static str) {
    let (handle, status) = nt_open_child(
        root_directory,
        name,
        win::FILE_READ_DATA
            | win::FILE_READ_ATTRIBUTES
            | win::DELETE_ACCESS
            | win::SYNCHRONIZE_ACCESS,
        win::FILE_SHARE_READ | win::FILE_SHARE_WRITE,
        win::FILE_NON_DIRECTORY_FILE
            | win::FILE_OPEN_REPARSE_POINT
            | win::FILE_OPEN_FOR_BACKUP_INTENT
            | win::FILE_SYNCHRONOUS_IO_NONALERT,
    );
    if handle == win::INVALID_HANDLE_VALUE || handle == 0 {
        return (win::INVALID_HANDLE_VALUE, map_open_status(status));
    }
    (handle, "indeterminate")
}

fn nt_open_child(
    root_directory: win::Handle,
    name: &str,
    desired_access: u32,
    share_access: u32,
    create_options: u32,
) -> (win::Handle, u32) {
    let units: Vec<u16> = name.encode_utf16().collect();
    let byte_length = units.len().saturating_mul(2);
    let Ok(byte_length_u16) = u16::try_from(byte_length) else {
        return (win::INVALID_HANDLE_VALUE, win::STATUS_FAILURE_PLACEHOLDER);
    };
    let unicode = win::UnicodeString {
        length: byte_length_u16,
        maximum_length: byte_length_u16,
        buffer: units.as_ptr(),
    };
    let Ok(attributes_length) = u32::try_from(size_of::<win::ObjectAttributes>()) else {
        return (win::INVALID_HANDLE_VALUE, win::STATUS_FAILURE_PLACEHOLDER);
    };
    let mut attributes = win::ObjectAttributes {
        length: attributes_length,
        root_directory,
        object_name: &unicode as *const win::UnicodeString,
        attributes: win::OBJECT_CASE_INSENSITIVE,
        security_descriptor: ptr::null_mut(),
        security_quality_of_service: ptr::null_mut(),
    };
    let mut handle: win::Handle = 0;
    let mut io_status = win::IoStatusBlock {
        status: 0,
        information: 0,
    };
    // SAFETY: handle, attributes, and io_status are valid mutable locals, unicode.buffer points to the live UTF-16 units, root_directory is an open directory handle, and null allocation/EA parameters are allowed.
    let status = unsafe {
        win::nt_create_file(
            &mut handle,
            desired_access,
            &mut attributes,
            &mut io_status,
            ptr::null_mut(),
            0,
            share_access,
            win::FILE_OPEN_DISPOSITION,
            create_options,
            ptr::null_mut(),
            0,
        )
    };
    (handle, status.cast_unsigned())
}

fn map_open_status(status: u32) -> &'static str {
    if status == win::STATUS_OBJECT_NAME_NOT_FOUND || status == win::STATUS_OBJECT_PATH_NOT_FOUND {
        "missing"
    } else if status == win::STATUS_NOT_A_DIRECTORY || status == win::STATUS_FILE_IS_A_DIRECTORY {
        "kept_not_regular"
    } else {
        "indeterminate"
    }
}

fn is_non_reparse_directory(handle: win::Handle) -> bool {
    let mut basic = win::FileBasicInfo::default();
    let Ok(basic_size) = u32::try_from(size_of::<win::FileBasicInfo>()) else {
        return false;
    };
    // SAFETY: handle is a live file handle, basic is a valid writable FileBasicInfo, and basic_size is its exact byte length.
    let ok = unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_BASIC,
            &mut basic as *mut win::FileBasicInfo as *mut c_void,
            basic_size,
        )
    };
    ok != 0
        && (basic.file_attributes
            & (win::FILE_ATTRIBUTE_REPARSE_POINT | win::FILE_ATTRIBUTE_DIRECTORY))
            == win::FILE_ATTRIBUTE_DIRECTORY
}

fn query(handle: win::Handle) -> Option<FileFacts> {
    let basic_size = u32::try_from(size_of::<win::FileBasicInfo>()).ok()?;
    let mut basic = win::FileBasicInfo::default();
    // SAFETY: handle is a live file handle, basic is a valid writable FileBasicInfo, and basic_size is its exact byte length.
    let ok = unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_BASIC,
            &mut basic as *mut win::FileBasicInfo as *mut c_void,
            basic_size,
        )
    };
    if ok == 0 {
        return None;
    }
    let standard_size = u32::try_from(size_of::<win::FileStandardInfo>()).ok()?;
    let mut standard = win::FileStandardInfo::default();
    // SAFETY: handle is a live file handle, standard is a valid writable FileStandardInfo, and standard_size is its exact byte length.
    let ok = unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_STANDARD,
            &mut standard as *mut win::FileStandardInfo as *mut c_void,
            standard_size,
        )
    };
    if ok == 0 {
        return None;
    }
    let id_size = u32::try_from(size_of::<win::FileIdInfo>()).ok()?;
    let mut id = win::FileIdInfo::default();
    // SAFETY: handle is a live file handle, id is a valid writable FileIdInfo, and id_size is its exact byte length.
    let ok = unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_ID,
            &mut id as *mut win::FileIdInfo as *mut c_void,
            id_size,
        )
    };
    if ok == 0 {
        return None;
    }
    if basic.last_write_time < 0
        || basic.last_write_time > MAX_FILETIME
        || basic.change_time < 0
        || basic.change_time > MAX_FILETIME
    {
        return None;
    }
    Some(FileFacts {
        volume_serial_number: id.volume_serial_number,
        file_id: id.file_id,
        attributes: basic.file_attributes,
        last_write_time: basic.last_write_time,
        change_time: basic.change_time,
        size: standard.end_of_file,
        is_directory: standard.directory != 0,
    })
}

fn read_owner(handle: win::Handle, size: i64) -> Option<OwnerInfo> {
    let maximum_owner_bytes = i64::try_from(MAXIMUM_OWNER_BYTES).ok()?;
    if size > maximum_owner_bytes {
        return Some(OwnerInfo::malformed(Vec::new()));
    }
    if size == 0 {
        return Some(OwnerInfo::zero_byte(Vec::new()));
    }
    if size < 0 {
        return None;
    }
    // SAFETY: handle is a live leaf file handle, a null new-pointer argument is allowed, and method 0 selects FILE_BEGIN.
    if unsafe { win::set_file_pointer_ex(handle, 0, ptr::null_mut(), 0) } == 0 {
        return None;
    }
    let total = usize::try_from(size).ok()?;
    let mut bytes = vec![0u8; total];
    let mut chunk = vec![0u8; MAXIMUM_OWNER_BYTES];
    let mut offset = 0usize;
    while offset < total {
        let remaining = total - offset;
        let requested = u32::try_from(remaining.min(chunk.len())).ok()?;
        let mut read: u32 = 0;
        // SAFETY: handle is a live leaf file handle, chunk is writable for requested bytes, and read is a valid output location.
        let ok = unsafe {
            win::read_file(
                handle,
                chunk.as_mut_ptr() as *mut c_void,
                requested,
                &mut read,
                ptr::null_mut(),
            )
        };
        if ok == 0 || read == 0 || read as usize > remaining {
            return None;
        }
        let count = read as usize;
        bytes[offset..offset + count].copy_from_slice(&chunk[..count]);
        offset += count;
    }
    Some(classify_owner(bytes))
}

fn classify_owner(bytes: Vec<u8>) -> OwnerInfo {
    if has_utf8_bom(&bytes) {
        return OwnerInfo::malformed(bytes);
    }
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(_) => return OwnerInfo::malformed(bytes),
    };
    let parsed = match parse_strict(text) {
        Ok(value) => value,
        Err(()) => return OwnerInfo::malformed(bytes),
    };
    let entries = match parsed.as_object() {
        Some(entries) => entries,
        None => return OwnerInfo::malformed(bytes),
    };
    if !has_exact_keys(entries, &["token", "pid", "createdAtMs"]) {
        return OwnerInfo::malformed(bytes);
    }
    let token = match find_property(entries, "token").and_then(Value::as_string) {
        Some(token) if is_valid_token(token) => token.to_string(),
        _ => return OwnerInfo::malformed(bytes),
    };
    let Some(pid) = find_property(entries, "pid").and_then(value_i64) else {
        return OwnerInfo::malformed(bytes);
    };
    let Some(_created_at) = find_property(entries, "createdAtMs").and_then(value_i64) else {
        return OwnerInfo::malformed(bytes);
    };
    OwnerInfo::valid(bytes, token, pid)
}

fn same_file_facts(left: &FileFacts, right: &FileFacts) -> bool {
    left.volume_serial_number == right.volume_serial_number
        && left.file_id == right.file_id
        && left.size == right.size
        && left.last_write_time == right.last_write_time
        && left.change_time == right.change_time
}

fn native_process_alive(pid: i64) -> bool {
    if !(1..=i32::MAX as i64).contains(&pid) {
        return true;
    }
    let Ok(process_id) = u32::try_from(pid) else {
        return true;
    };
    // SAFETY: OpenProcess takes scalar access/inherit/pid values and returns a new handle without pointer arguments.
    let handle =
        unsafe { win::open_process(win::PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id) };
    if handle == 0 {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return error != ERROR_INVALID_PARAMETER && error != ERROR_NOT_FOUND;
    }
    // SAFETY: handle is a live process handle returned by OpenProcess above.
    unsafe {
        win::close_handle(handle);
    }
    true
}

fn delete_via_handle(handle: win::Handle) -> bool {
    let disposition: u8 = 1;
    // SAFETY: handle is a live leaf file handle with delete access, disposition is a valid one-byte FILE_DISPOSITION_INFO value, and its size is 1.
    let ok = unsafe {
        win::set_file_information_by_handle(
            handle,
            win::FILE_CLASS_DISPOSITION,
            &disposition as *const u8 as *const c_void,
            1,
        )
    };
    ok != 0
}

fn current_filetime_100ns() -> i128 {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    WINDOWS_EPOCH_OFFSET_100NS
        + elapsed.as_secs() as i128 * 10_000_000
        + (elapsed.subsec_nanos() / 100) as i128
}

fn is_stale(last_write_time: i64, now: i128) -> bool {
    now - last_write_time as i128 >= STALE_INTERVAL_100NS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment_vecs(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn validates_drive_root_and_segments() {
        assert!(is_valid_drive_root("C:\\"));
        assert!(is_valid_drive_root("e:\\"));
        assert!(!is_valid_drive_root("C:"));
        assert!(!is_valid_drive_root("C:/"));
        assert!(!is_valid_drive_root("\\\\server\\share"));
        assert!(!is_valid_drive_root("relative"));

        assert!(is_valid_segments(&segment_vecs(&["dir", "file.lock"])));
        assert!(is_valid_segments(&segment_vecs(&[".lock"])));
        assert!(!is_valid_segments(&segment_vecs(&[])));
        assert!(!is_valid_segments(&segment_vecs(&["..", "file.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["dir", "."])));
        assert!(!is_valid_segments(&segment_vecs(&["dir", "file.txt"])));
        assert!(!is_valid_segments(&segment_vecs(&["CON.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["com1.txt.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["CONIN$.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["bad.", "file.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["bad ", "file.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["a\\b", "file.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["a:b", "file.lock"])));
        assert!(!is_valid_segments(&segment_vecs(&["a*b", "file.lock"])));
        assert!(is_valid_segments(&segment_vecs(&[
            "console",
            "meta.data.lock"
        ])));
    }

    #[test]
    fn validates_token_grammar() {
        assert!(is_valid_token("00000000-0000-0000-0000-00000000001f"));
        assert!(is_valid_token("ABCDEF01-2345-6789-ABCD-EF0123456789"));
        assert!(!is_valid_token("00000000-0000-0000-0000-00000000001"));
        assert!(!is_valid_token("00000000-0000-0000-0000-00000000001fa"));
        assert!(!is_valid_token("00000000-0000-0000-0000-00000000001g"));
        assert!(!is_valid_token("00000000-0000-0000-0000-00000000001f\n"));
        assert!(!is_valid_token("0000000000000000000000000000000000000"));
        assert!(is_valid_token("000000000000000000000000000000000000"));
    }

    #[test]
    fn parses_requests_strictly() {
        let root = "C:\\\\";
        let request = format!(
            "{{\"schemaVersion\":1,\"operation\":\"reclaim_stale_lock\",\"policy\":\"stale_valid_dead\",\"root\":\"{}\",\"segments\":[\"dir\",\"x.lock\"]}}",
            root
        );
        match parse_request(request.as_bytes()).expect("valid reclaim request") {
            Request::Reclaim {
                root,
                segments: request_segments,
                policy,
            } => {
                assert_eq!(root, "C:\\");
                assert_eq!(request_segments, segment_vecs(&["dir", "x.lock"]));
                assert!(matches!(policy, Policy::StaleValidDead));
            }
            _ => panic!("expected reclaim request"),
        }

        let release = "{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":\"00000000-0000-0000-0000-00000000001f\",\"root\":\"C:\\\\\",\"segments\":[\"x.lock\"]}";
        match parse_request(release.as_bytes()).expect("valid release request") {
            Request::Release { token, .. } => {
                assert_eq!(token, "00000000-0000-0000-0000-00000000001f");
            }
            _ => panic!("expected release request"),
        }

        let duplicates = "{\"schemaVersion\":1,\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":\"00000000-0000-0000-0000-00000000001f\",\"root\":\"C:\\\\\",\"segments\":[\"x.lock\"]}";
        assert!(parse_request(duplicates.as_bytes()).is_err());
        let extra = "{\"schemaVersion\":1,\"operation\":\"release_owned_lock\",\"token\":\"00000000-0000-0000-0000-00000000001f\",\"root\":\"C:\\\\\",\"segments\":[\"x.lock\"],\"policy\":\"stale_malformed\"}";
        assert!(parse_request(extra.as_bytes()).is_err());
        let fractional = "{\"schemaVersion\":1.0,\"operation\":\"release_owned_lock\",\"token\":\"00000000-0000-0000-0000-00000000001f\",\"root\":\"C:\\\\\",\"segments\":[\"x.lock\"]}";
        assert!(parse_request(fractional.as_bytes()).is_err());
        let bom = "\u{feff}{\"schemaVersion\":1}";
        assert!(parse_request(bom.as_bytes()).is_err());
    }

    #[test]
    fn classifies_owner_records_strictly() {
        let token = "00000000-0000-0000-0000-00000000001f";
        let valid = format!(
            "{{\"token\":\"{}\",\"pid\":1234,\"createdAtMs\":1700000000000}}",
            token
        );
        let owner = classify_owner(valid.clone().into_bytes());
        assert_eq!(owner.kind, OwnerKind::Valid);
        assert_eq!(owner.token.as_deref(), Some(token));
        assert_eq!(owner.pid, Some(1234));

        let extra = format!(
            "{{\"token\":\"{}\",\"pid\":1234,\"createdAtMs\":1,\"x\":1}}",
            token
        );
        assert_eq!(
            classify_owner(extra.into_bytes()).kind,
            OwnerKind::Malformed
        );
        let missing = format!("{{\"token\":\"{}\",\"pid\":1234}}", token);
        assert_eq!(
            classify_owner(missing.into_bytes()).kind,
            OwnerKind::Malformed
        );
        let fractional = format!(
            "{{\"token\":\"{}\",\"pid\":1234.5,\"createdAtMs\":1}}",
            token
        );
        assert_eq!(
            classify_owner(fractional.into_bytes()).kind,
            OwnerKind::Malformed
        );
        let duplicate = format!(
            "{{\"token\":\"{}\",\"token\":\"{}\",\"pid\":1234,\"createdAtMs\":1}}",
            token, token
        );
        assert_eq!(
            classify_owner(duplicate.into_bytes()).kind,
            OwnerKind::Malformed
        );
        let mut with_bom = vec![0xef, 0xbb, 0xbf];
        with_bom.extend_from_slice(valid.as_bytes());
        assert_eq!(classify_owner(with_bom).kind, OwnerKind::Malformed);
        assert_eq!(
            classify_owner(b"not json".to_vec()).kind,
            OwnerKind::Malformed
        );
    }

    #[test]
    fn enforces_stale_interval_and_json_depth() {
        let now = 200_000_000_000_000_000i64;
        let now_wide = i128::from(now);
        assert!(is_stale(now - 3_000_000_000, now_wide));
        assert!(!is_stale(now - 2_999_999_999, now_wide));

        let mut deep = String::new();
        for _ in 0..33 {
            deep.push('[');
        }
        for _ in 0..33 {
            deep.push(']');
        }
        assert!(parse_strict(&deep).is_err());
        let mut allowed = String::new();
        for _ in 0..32 {
            allowed.push('[');
        }
        for _ in 0..32 {
            allowed.push(']');
        }
        assert!(parse_strict(&allowed).is_ok());
        assert!(parse_strict("{\"a\":1,}").is_err());
        assert!(parse_strict("{\"a\":1} trailing").is_err());
    }

    use proptest::prelude::*;
    use proptest::test_runner::RngSeed;

    fn property_config() -> ProptestConfig {
        let mut config = ProptestConfig::with_cases(256);
        config.rng_seed = RngSeed::Fixed(0x7265_636c_6169);
        config.failure_persistence = None;
        config
    }

    fn json_request(fields: &[(&str, String)]) -> Vec<u8> {
        let mut output = String::from("{");
        for (index, (key, value)) in fields.iter().enumerate() {
            if index > 0 {
                output.push(',');
            }
            crate::json::write_json_string_ps(key, &mut output);
            output.push(':');
            output.push_str(value);
        }
        output.push('}');
        output.into_bytes()
    }

    fn json_segments(segments: &[String]) -> String {
        let mut output = String::from("[");
        for (index, segment) in segments.iter().enumerate() {
            if index > 0 {
                output.push(',');
            }
            crate::json::write_json_string_ps(segment, &mut output);
        }
        output.push(']');
        output
    }

    fn reclaim_request(root: &str, segments: &[String], policy: &str) -> Vec<u8> {
        json_request(&[
            ("schemaVersion", String::from("1")),
            ("operation", crate::json::json_string_ps(RECLAIM_OPERATION)),
            ("policy", crate::json::json_string_ps(policy)),
            ("root", crate::json::json_string_ps(root)),
            ("segments", json_segments(segments)),
        ])
    }

    fn release_request(root: &str, segments: &[String], token: &str) -> Vec<u8> {
        json_request(&[
            ("schemaVersion", String::from("1")),
            ("operation", crate::json::json_string_ps(RELEASE_OPERATION)),
            ("token", crate::json::json_string_ps(token)),
            ("root", crate::json::json_string_ps(root)),
            ("segments", json_segments(segments)),
        ])
    }

    fn valid_root_strategy() -> impl Strategy<Value = String> {
        (b'A'..=b'Z').prop_map(|letter| format!("{}:\\", char::from(letter)))
    }

    fn safe_tail_strategy() -> impl Strategy<Value = String> {
        proptest::collection::vec(
            prop_oneof![
                (b'a'..=b'z').prop_map(char::from),
                (b'0'..=b'9').prop_map(char::from),
                Just('_'),
                Just('-'),
                Just('é'),
                Just('中'),
            ],
            0..=8,
        )
        .prop_map(|chars| chars.into_iter().collect::<String>())
    }

    fn valid_directory_strategy() -> impl Strategy<Value = String> {
        safe_tail_strategy().prop_map(|tail| format!("d{}", tail))
    }

    fn valid_leaf_strategy() -> impl Strategy<Value = String> {
        safe_tail_strategy().prop_map(|tail| format!("f{}.lock", tail))
    }

    fn valid_segments_strategy() -> impl Strategy<Value = Vec<String>> {
        (
            proptest::collection::vec(valid_directory_strategy(), 0..=4),
            valid_leaf_strategy(),
        )
            .prop_map(|(mut directories, leaf)| {
                directories.push(leaf);
                directories
            })
    }

    fn valid_policy_strategy() -> impl Strategy<Value = &'static str> {
        prop_oneof![Just(STALE_MALFORMED_POLICY), Just(STALE_VALID_DEAD_POLICY)]
    }

    fn valid_token_strategy() -> impl Strategy<Value = String> {
        proptest::collection::vec(
            prop_oneof![
                (b'0'..=b'9').prop_map(char::from),
                (b'a'..=b'f').prop_map(char::from),
                (b'A'..=b'F').prop_map(char::from),
                Just('-'),
            ],
            TOKEN_LENGTH..=TOKEN_LENGTH,
        )
        .prop_map(|chars| chars.into_iter().collect::<String>())
    }

    fn unsafe_segment_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            Just(String::from(".")),
            Just(String::from("..")),
            Just(String::new()),
            Just(String::from("a/b")),
            Just(String::from("a\\b")),
            Just(String::from("a:b")),
            Just(String::from("a*b")),
            Just(String::from("a?b")),
            Just(String::from("a<b")),
            Just(String::from("a>b")),
            Just(String::from("a|b")),
            Just(String::from("a\"b")),
            Just(String::from("CON.lock")),
            Just(String::from("nul")),
            Just(String::from("CONIN$.lock")),
            Just(String::from("lpt9")),
            Just(String::from("bad.")),
            Just(String::from("bad ")),
        ]
    }

    fn arbitrary_policy_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            Just(STALE_MALFORMED_POLICY.to_string()),
            Just(STALE_VALID_DEAD_POLICY.to_string()),
            Just(STALE_VALID_DEAD_POLICY.to_uppercase()),
            Just(STALE_MALFORMED_POLICY.replace('_', "-")),
            Just(String::new()),
            Just(format!(" {}", STALE_MALFORMED_POLICY)),
            any::<String>(),
        ]
    }

    fn arbitrary_token_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            valid_token_strategy(),
            valid_token_strategy().prop_map(|mut token| {
                token.pop();
                token
            }),
            valid_token_strategy().prop_map(|mut token| {
                token.pop();
                token.push('g');
                token
            }),
            valid_token_strategy().prop_map(|token| format!("{}g", token)),
            valid_token_strategy().prop_map(|token| format!("{}\n", token)),
            any::<String>(),
        ]
    }

    fn arbitrary_request_text_strategy() -> impl Strategy<Value = String> {
        proptest::collection::vec(
            prop_oneof![
                any::<char>().prop_map(|ch| ch.to_string()),
                Just(String::from("\\")),
                Just(String::from("\"")),
                Just(String::from("\\u")),
                Just(String::from("\\uD800")),
                Just(String::from("\\uDC00")),
                Just(String::from("\\uD83D\\uDE00")),
                Just(String::from("\u{0}")),
                Just(String::from("\r")),
                Just(String::from("\n")),
                Just(String::from("{")),
                Just(String::from("}")),
                Just(String::from("[")),
                Just(String::from("]")),
                Just(String::from(",")),
                Just(String::from(":")),
                Just(String::from("\u{feff}")),
            ],
            0..=48,
        )
        .prop_map(|tokens| tokens.concat())
    }

    proptest! {
        #![proptest_config(property_config())]

        #[test]
        fn parse_request_never_panics_on_arbitrary_bytes(
            bytes in proptest::collection::vec(any::<u8>(), 0..=512),
        ) {
            let _ = parse_request(&bytes);
        }

        #[test]
        fn parse_request_never_panics_on_arbitrary_text(text in arbitrary_request_text_strategy()) {
            let _ = parse_request(text.as_bytes());
        }

        #[test]
        fn parse_request_never_panics_on_deep_nesting(depth in 0usize..=96, kind in 0u8..3) {
            let mut text = String::new();
            if kind == 0 {
                for _ in 0..depth {
                    text.push('[');
                }
                for _ in 0..depth {
                    text.push(']');
                }
            } else if kind == 1 {
                for _ in 0..depth {
                    text.push_str("{\"k\":");
                }
                text.push('0');
                for _ in 0..depth {
                    text.push('}');
                }
            } else {
                for _ in 0..depth {
                    text.push_str("\\uD800");
                }
            }
            let _ = parse_request(text.as_bytes());
        }

        #[test]
        fn rejects_invalid_roots(root in any::<String>()) {
            prop_assume!(!is_valid_drive_root(&root));
            let segments = vec![String::from("x.lock")];
            prop_assert!(parse_request(&reclaim_request(&root, &segments, STALE_MALFORMED_POLICY)).is_err());
            prop_assert!(parse_request(&release_request(&root, &segments, "00000000-0000-0000-0000-00000000001f")).is_err());
        }

        #[test]
        fn parse_request_matches_segment_validator(
            segments in proptest::collection::vec(any::<String>(), 0..=6),
        ) {
            let request = reclaim_request("C:\\", &segments, STALE_MALFORMED_POLICY);
            prop_assert_eq!(parse_request(&request).is_ok(), is_valid_segments(&segments));
        }

        #[test]
        fn rejects_unsafe_segments(
            unsafe_segment in unsafe_segment_strategy(),
            leaf in valid_leaf_strategy(),
            trailing in any::<bool>(),
        ) {
            let segments = if trailing {
                vec![String::from("dir"), unsafe_segment.clone(), leaf]
            } else {
                vec![unsafe_segment, leaf]
            };
            let token = "00000000-0000-0000-0000-00000000001f";
            prop_assert!(parse_request(&reclaim_request("C:\\", &segments, STALE_MALFORMED_POLICY)).is_err());
            prop_assert!(parse_request(&release_request("C:\\", &segments, token)).is_err());
        }

        #[test]
        fn rejects_leaf_without_lock_suffix(tail in safe_tail_strategy()) {
            let segments = vec![format!("leaf{}", tail)];
            prop_assert!(parse_request(&reclaim_request("C:\\", &segments, STALE_MALFORMED_POLICY)).is_err());
        }

        #[test]
        fn parse_request_matches_policy_grammar(policy in arbitrary_policy_strategy()) {
            let segments = vec![String::from("x.lock")];
            let request = reclaim_request("C:\\", &segments, &policy);
            let accepted = matches!(policy.as_str(), STALE_MALFORMED_POLICY | STALE_VALID_DEAD_POLICY);
            prop_assert_eq!(parse_request(&request).is_ok(), accepted);
        }

        #[test]
        fn parse_request_matches_token_grammar(token in arbitrary_token_strategy()) {
            let segments = vec![String::from("x.lock")];
            let request = release_request("C:\\", &segments, &token);
            prop_assert_eq!(parse_request(&request).is_ok(), is_valid_token(&token));
        }

        #[test]
        fn round_trips_valid_reclaim_requests(
            root in valid_root_strategy(),
            segments in valid_segments_strategy(),
            policy in valid_policy_strategy(),
        ) {
            let request = reclaim_request(&root, &segments, policy);
            match parse_request(&request) {
                Ok(Request::Reclaim {
                    root: parsed_root,
                    segments: parsed_segments,
                    policy: parsed_policy,
                }) => {
                    prop_assert_eq!(parsed_root, root);
                    prop_assert_eq!(parsed_segments, segments);
                    prop_assert!(matches!(
                        (policy, parsed_policy),
                        (STALE_MALFORMED_POLICY, Policy::StaleMalformed)
                            | (STALE_VALID_DEAD_POLICY, Policy::StaleValidDead)
                    ));
                }
                _ => panic!("expected valid reclaim request"),
            }
        }

        #[test]
        fn round_trips_valid_release_requests(
            root in valid_root_strategy(),
            segments in valid_segments_strategy(),
            token in valid_token_strategy(),
        ) {
            let request = release_request(&root, &segments, &token);
            match parse_request(&request) {
                Ok(Request::Release {
                    root: parsed_root,
                    segments: parsed_segments,
                    token: parsed_token,
                }) => {
                    prop_assert_eq!(parsed_root, root);
                    prop_assert_eq!(parsed_segments, segments);
                    prop_assert_eq!(parsed_token, token);
                }
                _ => panic!("expected valid release request"),
            }
        }

        #[test]
        fn strict_parser_round_trips_escaped_utf8_strings(input in any::<String>()) {
            let encoded = crate::json::json_string_ps(&input);
            prop_assert_eq!(parse_strict(&encoded), Ok(Value::String(input)));
        }

        #[test]
        fn classify_owner_never_panics_on_arbitrary_bytes(
            bytes in proptest::collection::vec(any::<u8>(), 0..=256),
        ) {
            let owner = classify_owner(bytes);
            match owner.kind {
                OwnerKind::Valid => {
                    prop_assert!(owner.token.is_some() && owner.pid.is_some());
                }
                OwnerKind::Malformed | OwnerKind::ZeroByte => {
                    prop_assert!(owner.token.is_none() && owner.pid.is_none());
                }
            }
        }
    }
}
