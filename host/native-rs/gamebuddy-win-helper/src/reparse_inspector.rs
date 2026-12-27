use crate::win;
use std::collections::HashSet;
use std::ffi::{OsString, c_void};
use std::io::{self, Read, Write};
use std::mem::size_of;
use std::ptr;

const LEGACY_SCHEMA_VERSION: i32 = 1;
const STRICT_IDENTITY_SCHEMA_VERSION: i32 = 2;
const STRICT_SECURITY_SCHEMA_VERSION: i32 = 3;
const INSPECT_OPERATION: &str = "inspect";
const INSPECT_IDENTITY_OPERATION: &str = "inspect_identity_v2";
const INSPECT_PATH_CHAIN_OPERATION: &str = "inspect_path_chain_v2";
const INSPECT_PATH_SECURITY_OPERATION: &str = "inspect_path_security_v3";
const MAXIMUM_REQUEST_BYTES: usize = 64 * 1024;
const MAXIMUM_PATH_CHARACTERS: usize = 32 * 1024;
const MAXIMUM_CHAIN_COMPONENTS: usize = 512;
const MAXIMUM_JSON_DEPTH: usize = 4;
const ERROR_FILE_NOT_FOUND: u32 = 2;
const ERROR_PATH_NOT_FOUND: u32 = 3;
const ERROR_INVALID_NAME: u32 = 123;

pub(crate) fn run(_args: &[OsString]) -> i32 {
    let mut attempted = AttemptedState::default();
    let response = match read_request_bytes() {
        Ok(bytes) => match parse_request(&bytes, &mut attempted) {
            Ok(request) => execute_request(&request),
            Err(()) => failure_response(&attempted),
        },
        Err(()) => failure_response(&attempted),
    };
    let stdout = io::stdout();
    let mut handle = stdout.lock();
    let _ = handle.write_all(response.as_bytes());
    let _ = handle.flush();
    0
}

fn read_request_bytes() -> Result<Vec<u8>, ()> {
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let read = match input.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => read,
            Err(_) => return Err(()),
        };
        if buffer.len() + read > MAXIMUM_REQUEST_BYTES {
            return Err(());
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    Ok(buffer)
}

#[derive(Default)]
struct AttemptedState {
    schema_version: Option<i32>,
    operation: Option<String>,
}

struct Request {
    operation: String,
    path: String,
}

enum JsonText {
    Valid(String),
    Invalid,
}

enum JsonValue {
    Null,
    Bool,
    Number(String),
    String(JsonText),
    Array,
    Object(Vec<(JsonText, JsonValue)>),
}

struct JsonParser<'a> {
    input: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_whitespace(&mut self) {
        while matches!(
            self.peek(),
            Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n')
        ) {
            self.pos += 1;
        }
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, ()> {
        self.skip_whitespace();
        match self.peek() {
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'"') => Ok(JsonValue::String(self.parse_string()?)),
            Some(b't') => {
                self.expect_literal("true")?;
                Ok(JsonValue::Bool)
            }
            Some(b'f') => {
                self.expect_literal("false")?;
                Ok(JsonValue::Bool)
            }
            Some(b'n') => {
                self.expect_literal("null")?;
                Ok(JsonValue::Null)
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

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, ()> {
        if depth > MAXIMUM_JSON_DEPTH {
            return Err(());
        }
        self.pos += 1;
        self.skip_whitespace();
        let mut entries: Vec<(JsonText, JsonValue)> = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(entries));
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
            let value = self.parse_value(depth)?;
            entries.push((key, value));
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, ()> {
        if depth > MAXIMUM_JSON_DEPTH {
            return Err(());
        }
        self.pos += 1;
        self.skip_whitespace();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array);
        }
        loop {
            self.parse_value(depth)?;
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array);
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_string(&mut self) -> Result<JsonText, ()> {
        if self.peek() != Some(b'"') {
            return Err(());
        }
        self.pos += 1;
        let mut units: Vec<u16> = Vec::new();
        loop {
            let byte = self.peek().ok_or(())?;
            if byte == b'"' {
                self.pos += 1;
                return Ok(match String::from_utf16(&units) {
                    Ok(value) => JsonText::Valid(value),
                    Err(_) => JsonText::Invalid,
                });
            }
            if byte == b'\\' {
                self.pos += 1;
                let escaped = self.peek().ok_or(())?;
                self.pos += 1;
                match escaped {
                    b'"' => units.push(b'"' as u16),
                    b'\\' => units.push(b'\\' as u16),
                    b'/' => units.push(b'/' as u16),
                    b'b' => units.push(8),
                    b'f' => units.push(12),
                    b'n' => units.push(10),
                    b'r' => units.push(13),
                    b't' => units.push(9),
                    b'u' => units.push(self.parse_hex4()?),
                    _ => return Err(()),
                }
                continue;
            }
            if byte < 0x20 {
                return Err(());
            }
            let remaining = &self.input[self.pos..];
            let ch = remaining.chars().next().ok_or(())?;
            let mut encoded = [0u16; 2];
            for unit in ch.encode_utf16(&mut encoded) {
                units.push(*unit);
            }
            self.pos += ch.len_utf8();
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, ()> {
        if self.pos + 4 > self.bytes.len() {
            return Err(());
        }
        let mut value: u16 = 0;
        for index in 0..4 {
            let byte = self.bytes[self.pos + index];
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

    fn parse_number(&mut self) -> Result<JsonValue, ()> {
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
        let raw = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| ())?;
        Ok(JsonValue::Number(raw.to_string()))
    }
}

fn parse_strict_json(input: &str) -> Result<JsonValue, ()> {
    let mut parser = JsonParser {
        input,
        bytes: input.as_bytes(),
        pos: 0,
    };
    parser.skip_whitespace();
    let value = parser.parse_value(0)?;
    parser.skip_whitespace();
    if parser.pos != parser.bytes.len() {
        return Err(());
    }
    Ok(value)
}

fn try_get<'a>(entries: &'a [(JsonText, JsonValue)], key: &str) -> Option<&'a JsonValue> {
    entries.iter().rev().find_map(|(name, value)| match name {
        JsonText::Valid(name) if name == key => Some(value),
        _ => None,
    })
}

fn json_int32(raw: &str) -> Option<i32> {
    if raw
        .as_bytes()
        .iter()
        .any(|byte| matches!(byte, b'.' | b'e' | b'E'))
    {
        return None;
    }
    raw.parse::<i32>().ok()
}

fn has_utf8_bom(bytes: &[u8]) -> bool {
    bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF
}

fn has_find_first_wildcard(path: &str) -> bool {
    path.chars()
        .any(|ch| matches!(ch, '*' | '?' | '<' | '>' | '"'))
}

fn is_directory_separator(byte: u8) -> bool {
    byte == b'\\' || byte == b'/'
}

fn is_path_fully_qualified(path: &str) -> bool {
    let bytes = path.as_bytes();
    if bytes.len() < 2 {
        return false;
    }
    if is_directory_separator(bytes[0]) {
        return is_directory_separator(bytes[1]);
    }
    if bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        if bytes.len() == 2 {
            return false;
        }
        return is_directory_separator(bytes[2]);
    }
    false
}

fn validate_strict_drive_path(path: &str) -> Result<(), ()> {
    if path.starts_with("\\\\") || path.contains('/') {
        return Err(());
    }
    let bytes = path.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return Err(());
    }
    let relative = &path[3..];
    if relative.is_empty() {
        return Ok(());
    }
    let components: Vec<&str> = relative.split('\\').collect();
    if components.len() > MAXIMUM_CHAIN_COMPONENTS {
        return Err(());
    }
    for component in components {
        if component.is_empty() || component == "." || component == ".." || component.contains(':')
        {
            return Err(());
        }
    }
    Ok(())
}

fn parse_request(bytes: &[u8], attempted: &mut AttemptedState) -> Result<Request, ()> {
    if bytes.is_empty() || has_utf8_bom(bytes) {
        return Err(());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| ())?;
    if text.is_empty() || text.contains('\r') || text.contains('\n') {
        return Err(());
    }
    let value = parse_strict_json(text)?;
    let entries = match &value {
        JsonValue::Object(entries) => entries,
        _ => return Err(()),
    };
    if let Some(JsonValue::Number(raw)) = try_get(entries, "schemaVersion")
        && let Some(version) = json_int32(raw)
    {
        attempted.schema_version = Some(version);
    }
    if let Some(JsonValue::String(text)) = try_get(entries, "operation") {
        match text {
            JsonText::Valid(operation) => attempted.operation = Some(operation.clone()),
            JsonText::Invalid => return Err(()),
        }
    }
    let mut keys: HashSet<&str> = HashSet::new();
    for (name, _) in entries {
        let name = match name {
            JsonText::Valid(name) => name.as_str(),
            JsonText::Invalid => return Err(()),
        };
        if !keys.insert(name) {
            return Err(());
        }
    }
    if keys.len() != 3
        || !keys.contains("schemaVersion")
        || !keys.contains("operation")
        || !keys.contains("path")
    {
        return Err(());
    }
    let schema_value = try_get(entries, "schemaVersion").ok_or(())?;
    let version = match schema_value {
        JsonValue::Number(raw) => json_int32(raw).ok_or(())?,
        _ => return Err(()),
    };
    attempted.schema_version = Some(version);
    let operation_text = match try_get(entries, "operation") {
        Some(JsonValue::String(text)) => text,
        _ => return Err(()),
    };
    let path_text = match try_get(entries, "path") {
        Some(JsonValue::String(text)) => text,
        _ => return Err(()),
    };
    let operation_value = match operation_text {
        JsonText::Valid(value) => value.clone(),
        JsonText::Invalid => return Err(()),
    };
    attempted.operation = Some(operation_value.clone());
    let path_value = match path_text {
        JsonText::Valid(value) => value.clone(),
        JsonText::Invalid => return Err(()),
    };
    if operation_value.is_empty()
        || path_value.is_empty()
        || path_value.encode_utf16().count() > MAXIMUM_PATH_CHARACTERS
        || path_value.contains('\0')
        || has_find_first_wildcard(&path_value)
        || !is_path_fully_qualified(&path_value)
    {
        return Err(());
    }
    if version == LEGACY_SCHEMA_VERSION && operation_value == INSPECT_OPERATION {
        return Ok(Request {
            operation: operation_value,
            path: path_value,
        });
    }
    let strict_identity = version == STRICT_IDENTITY_SCHEMA_VERSION
        && (operation_value == INSPECT_IDENTITY_OPERATION
            || operation_value == INSPECT_PATH_CHAIN_OPERATION);
    let strict_security = version == STRICT_SECURITY_SCHEMA_VERSION
        && operation_value == INSPECT_PATH_SECURITY_OPERATION;
    if strict_identity || strict_security {
        validate_strict_drive_path(&path_value)?;
        return Ok(Request {
            operation: operation_value,
            path: path_value,
        });
    }
    Err(())
}

fn failure_response(attempted: &AttemptedState) -> String {
    let strict_operation = if matches!(
        attempted.schema_version,
        Some(STRICT_IDENTITY_SCHEMA_VERSION) | Some(STRICT_SECURITY_SCHEMA_VERSION)
    ) {
        attempted.operation.as_deref()
    } else {
        None
    };
    match strict_operation {
        Some(INSPECT_PATH_SECURITY_OPERATION) => format!(
            "{{\"schemaVersion\":3,\"operation\":\"{}\",\"status\":\"indeterminate\"}}\n",
            INSPECT_PATH_SECURITY_OPERATION
        ),
        Some(INSPECT_PATH_CHAIN_OPERATION) => format!(
            "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"indeterminate\"}}\n",
            INSPECT_PATH_CHAIN_OPERATION
        ),
        Some(INSPECT_IDENTITY_OPERATION) => format!(
            "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"indeterminate\"}}\n",
            INSPECT_IDENTITY_OPERATION
        ),
        _ => legacy_response("indeterminate"),
    }
}

fn execute_request(request: &Request) -> String {
    match request.operation.as_str() {
        INSPECT_OPERATION => legacy_response(inspect_legacy(&request.path)),
        INSPECT_IDENTITY_OPERATION => identity_response(&inspect_identity(&request.path)),
        INSPECT_PATH_CHAIN_OPERATION => chain_response(inspect_path_chain(&request.path)),
        INSPECT_PATH_SECURITY_OPERATION => security_response(inspect_path_security(&request.path)),
        _ => legacy_response("indeterminate"),
    }
}

fn legacy_response(result: &str) -> String {
    format!("{{\"schemaVersion\":1,\"result\":\"{}\"}}\n", result)
}

fn bool_text(value: bool) -> &'static str {
    if value { "true" } else { "false" }
}

struct Identity {
    status: &'static str,
    object_kind: Option<&'static str>,
    is_reparse_point: bool,
    volume_identity: Option<String>,
    file_id: Option<String>,
}

impl Identity {
    fn failure(status: &'static str) -> Self {
        Self {
            status,
            object_kind: None,
            is_reparse_point: false,
            volume_identity: None,
            file_id: None,
        }
    }

    fn success(
        object_kind: &'static str,
        is_reparse_point: bool,
        volume_identity: String,
        file_id: String,
    ) -> Self {
        Self {
            status: "ok",
            object_kind: Some(object_kind),
            is_reparse_point,
            volume_identity: Some(volume_identity),
            file_id: Some(file_id),
        }
    }
}

fn identity_response(identity: &Identity) -> String {
    if identity.status != "ok" {
        return format!(
            "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"{}\"}}\n",
            INSPECT_IDENTITY_OPERATION, identity.status
        );
    }
    format!(
        "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"ok\",\"objectKind\":\"{}\",\"isReparsePoint\":{},\"volumeIdentity\":\"{}\",\"fileId\":\"{}\"}}\n",
        INSPECT_IDENTITY_OPERATION,
        identity.object_kind.unwrap_or(""),
        bool_text(identity.is_reparse_point),
        identity.volume_identity.as_deref().unwrap_or(""),
        identity.file_id.as_deref().unwrap_or("")
    )
}

fn chain_response(result: Result<Vec<Identity>, &'static str>) -> String {
    match result {
        Err(status) => format!(
            "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"{}\"}}\n",
            INSPECT_PATH_CHAIN_OPERATION, status
        ),
        Ok(components) => {
            let mut output = format!(
                "{{\"schemaVersion\":2,\"operation\":\"{}\",\"status\":\"ok\",\"components\":[",
                INSPECT_PATH_CHAIN_OPERATION
            );
            for (index, component) in components.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                output.push_str(&format!(
                    "{{\"objectKind\":\"{}\",\"isReparsePoint\":{},\"volumeIdentity\":\"{}\",\"fileId\":\"{}\"}}",
                    component.object_kind.unwrap_or(""),
                    bool_text(component.is_reparse_point),
                    component.volume_identity.as_deref().unwrap_or(""),
                    component.file_id.as_deref().unwrap_or("")
                ));
            }
            output.push_str("]}\n");
            output
        }
    }
}

fn security_response(result: Option<(Identity, bool)>) -> String {
    match result {
        None => format!(
            "{{\"schemaVersion\":3,\"operation\":\"{}\",\"status\":\"indeterminate\"}}\n",
            INSPECT_PATH_SECURITY_OPERATION
        ),
        Some((identity, current_user_owner)) => format!(
            "{{\"schemaVersion\":3,\"operation\":\"{}\",\"status\":\"ok\",\"objectKind\":\"{}\",\"isReparsePoint\":{},\"currentUserOwner\":{},\"volumeIdentity\":\"{}\",\"fileId\":\"{}\"}}\n",
            INSPECT_PATH_SECURITY_OPERATION,
            identity.object_kind.unwrap_or(""),
            bool_text(identity.is_reparse_point),
            bool_text(current_user_owner),
            identity.volume_identity.as_deref().unwrap_or(""),
            identity.file_id.as_deref().unwrap_or("")
        ),
    }
}

fn wide_units(text: &str) -> Vec<u16> {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    units
}

fn to_extended_length_path(path: &str) -> String {
    if path.starts_with("\\\\?\\") {
        return String::from(path);
    }
    if let Some(rest) = path.strip_prefix("\\\\") {
        return format!("\\\\?\\UNC\\{}", rest);
    }
    format!("\\\\?\\{}", path)
}

fn inspect_legacy(path: &str) -> &'static str {
    let extended = to_extended_length_path(path);
    let wide = wide_units(&extended);
    // SAFETY: Win32FindData is a #[repr(C)] plain-old-data struct whose fields are all scalar or arrays, so zeroed() is a valid value.
    let mut data: win::Win32FindData = unsafe { std::mem::zeroed() };
    // SAFETY: wide is a NUL-terminated UTF-16 buffer and data is a valid mutable Win32FindData.
    let handle = unsafe { win::find_first_file_w(wide.as_ptr(), &mut data) };
    if handle == win::INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return if error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND {
            "missing"
        } else {
            "indeterminate"
        };
    }
    let result = if data.file_attributes & win::FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        "reparse"
    } else {
        "regular"
    };
    // SAFETY: handle is a live search handle returned by FindFirstFileW.
    unsafe {
        win::find_close(handle);
    }
    result
}

fn is_missing_error(error: u32) -> bool {
    error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND || error == ERROR_INVALID_NAME
}

fn open_identity_handle(
    path: &str,
    retain_namespace_binding: bool,
) -> Result<win::Handle, &'static str> {
    let extended = to_extended_length_path(path);
    let wide = wide_units(&extended);
    let mut share_mode = win::FILE_SHARE_READ | win::FILE_SHARE_WRITE;
    if !retain_namespace_binding {
        share_mode |= win::FILE_SHARE_DELETE;
    }
    // SAFETY: wide is a NUL-terminated UTF-16 path, the access/share/disposition flags are valid, and a null security-attributes pointer is allowed.
    let handle = unsafe {
        win::create_file_w(
            wide.as_ptr(),
            win::FILE_READ_ATTRIBUTES,
            share_mode,
            ptr::null(),
            win::OPEN_EXISTING,
            win::FILE_FLAG_OPEN_REPARSE_POINT | win::FILE_FLAG_BACKUP_SEMANTICS,
            0,
        )
    };
    if handle == win::INVALID_HANDLE_VALUE {
        // SAFETY: GetLastError reads thread-local state and takes no arguments.
        let error = unsafe { win::get_last_error() };
        return Err(if is_missing_error(error) {
            "missing"
        } else {
            "indeterminate"
        });
    }
    Ok(handle)
}

fn query_identity(handle: win::Handle) -> Identity {
    let Ok(basic_size) = u32::try_from(size_of::<win::FileBasicInfo>()) else {
        return Identity::failure("indeterminate");
    };
    let mut basic = win::FileBasicInfo::default();
    // SAFETY: handle is a live file handle, basic is a valid writable FILE_BASIC_INFO, and basic_size is its exact byte length.
    if unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_BASIC,
            &mut basic as *mut win::FileBasicInfo as *mut c_void,
            basic_size,
        )
    } == 0
    {
        return Identity::failure("indeterminate");
    }
    let Ok(standard_size) = u32::try_from(size_of::<win::FileStandardInfo>()) else {
        return Identity::failure("indeterminate");
    };
    let mut standard = win::FileStandardInfo::default();
    // SAFETY: handle is a live file handle, standard is a valid writable FILE_STANDARD_INFO, and standard_size is its exact byte length.
    if unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_STANDARD,
            &mut standard as *mut win::FileStandardInfo as *mut c_void,
            standard_size,
        )
    } == 0
    {
        return Identity::failure("indeterminate");
    }
    let Ok(id_size) = u32::try_from(size_of::<win::FileIdInfo>()) else {
        return Identity::failure("indeterminate");
    };
    let mut id = win::FileIdInfo::default();
    // SAFETY: handle is a live file handle, id is a valid writable FILE_ID_INFO, and id_size is its exact byte length.
    if unsafe {
        win::get_file_information_by_handle_ex(
            handle,
            win::FILE_CLASS_ID,
            &mut id as *mut win::FileIdInfo as *mut c_void,
            id_size,
        )
    } == 0
    {
        return Identity::failure("indeterminate");
    }
    if basic.file_attributes & win::FILE_ATTRIBUTE_DEVICE != 0 {
        return Identity::failure("unsupported");
    }
    let object_kind = if standard.directory != 0 {
        "directory"
    } else {
        "regular_file"
    };
    let file_id = id
        .file_id
        .iter()
        .map(|byte| format!("{:02x}", byte))
        .collect::<String>();
    let volume_identity = format!("{:016x}", id.volume_serial_number);
    Identity::success(
        object_kind,
        basic.file_attributes & win::FILE_ATTRIBUTE_REPARSE_POINT != 0,
        volume_identity,
        file_id,
    )
}

fn inspect_identity(path: &str) -> Identity {
    let handle = match open_identity_handle(path, false) {
        Ok(handle) => handle,
        Err(status) => return Identity::failure(status),
    };
    let identity = query_identity(handle);
    // SAFETY: handle is a live file handle returned by open_identity_handle.
    unsafe {
        win::close_handle(handle);
    }
    identity
}

fn inspect_path_chain(path: &str) -> Result<Vec<Identity>, &'static str> {
    validate_strict_drive_path(path).map_err(|_| "indeterminate")?;
    let root = &path[..3];
    let mut component_paths: Vec<String> = Vec::new();
    component_paths.push(root.to_string());
    let mut current = root.trim_end_matches('\\').to_string();
    let relative = &path[3..];
    if !relative.is_empty() {
        for component in relative.split('\\') {
            current.push('\\');
            current.push_str(component);
            component_paths.push(current.clone());
        }
    }
    if component_paths.len() > MAXIMUM_CHAIN_COMPONENTS + 1 {
        return Err("unsupported");
    }
    let mut handles: Vec<win::Handle> = Vec::with_capacity(component_paths.len());
    let mut identities: Vec<Identity> = Vec::with_capacity(component_paths.len());
    let mut failure: Option<&'static str> = None;
    for component_path in &component_paths {
        let handle = match open_identity_handle(component_path, true) {
            Ok(handle) => handle,
            Err(status) => {
                failure = Some(status);
                break;
            }
        };
        handles.push(handle);
        let identity = query_identity(handle);
        if identity.status != "ok" {
            failure = Some(identity.status);
            break;
        }
        identities.push(identity);
    }
    for handle in handles.iter().rev() {
        // SAFETY: every handle in handles is a live file handle returned by open_identity_handle and is closed once here.
        unsafe {
            win::close_handle(*handle);
        }
    }
    match failure {
        Some(status) => Err(status),
        None => Ok(identities),
    }
}

fn open_security_handle(path: &str) -> Option<win::Handle> {
    let extended = to_extended_length_path(path);
    let wide = wide_units(&extended);
    // SAFETY: wide is a NUL-terminated UTF-16 path, the access/share/disposition flags are valid, and a null security-attributes pointer is allowed.
    let handle = unsafe {
        win::create_file_w(
            wide.as_ptr(),
            win::FILE_READ_ATTRIBUTES | win::READ_CONTROL,
            win::FILE_SHARE_READ | win::FILE_SHARE_WRITE | win::FILE_SHARE_DELETE,
            ptr::null(),
            win::OPEN_EXISTING,
            win::FILE_FLAG_OPEN_REPARSE_POINT | win::FILE_FLAG_BACKUP_SEMANTICS,
            0,
        )
    };
    if handle == win::INVALID_HANDLE_VALUE {
        None
    } else {
        Some(handle)
    }
}

fn free_security_descriptor(descriptor: win::Psd) {
    if !descriptor.is_null() {
        // SAFETY: descriptor was allocated by GetSecurityInfo with LocalAlloc and has not been freed yet.
        unsafe {
            win::local_free(descriptor);
        }
    }
}

fn is_current_user_owner(file_handle: win::Handle) -> Option<bool> {
    let mut owner: win::Psid = ptr::null_mut();
    let mut group: win::Psid = ptr::null_mut();
    let mut dacl: win::Pacl = ptr::null_mut();
    let mut sacl: win::Pacl = ptr::null_mut();
    let mut descriptor: win::Psd = ptr::null_mut();
    // SAFETY: file_handle is a live file handle, SE_FILE_OBJECT is the matching object type, and all output pointers reference valid mutable locals initialized to null.
    let security_result = unsafe {
        win::get_security_info(
            file_handle,
            win::SE_FILE_OBJECT,
            win::OWNER_SECURITY_INFORMATION,
            &mut owner,
            &mut group,
            &mut dacl,
            &mut sacl,
            &mut descriptor,
        )
    };
    if security_result != 0 || owner.is_null() {
        free_security_descriptor(descriptor);
        return None;
    }
    let outcome = (|| -> Option<bool> {
        let mut token: win::Handle = 0;
        // SAFETY: GetCurrentProcess returns a pseudo-handle valid for the caller process, and &mut token is a valid output location.
        if unsafe {
            win::open_process_token(win::get_current_process(), win::TOKEN_QUERY, &mut token)
        } == 0
        {
            return None;
        }
        let token_result = (|| -> Option<bool> {
            let mut required_length: u32 = 0;
            // SAFETY: token is a live token handle, and a null information buffer with length 0 is the documented size-query form of GetTokenInformation.
            unsafe {
                win::get_token_information(
                    token,
                    win::TOKEN_USER,
                    ptr::null_mut(),
                    0,
                    &mut required_length,
                );
            }
            if required_length == 0 || required_length > i32::MAX.unsigned_abs() {
                return None;
            }
            let byte_length = required_length as usize;
            let word_bytes = size_of::<u64>();
            let words = byte_length.div_ceil(word_bytes);
            let mut buffer = vec![0u64; words];
            let mut actual_length: u32 = 0;
            // SAFETY: token is a live token handle, buffer is writable for at least required_length bytes, and actual_length is a valid output location.
            let success = unsafe {
                win::get_token_information(
                    token,
                    win::TOKEN_USER,
                    buffer.as_mut_ptr() as *mut c_void,
                    required_length,
                    &mut actual_length,
                )
            };
            if success == 0
                || actual_length != required_length
                || byte_length < size_of::<win::Psid>()
            {
                return None;
            }
            // SAFETY: byte_length was checked to be at least size_of::<Psid>(), and buffer is 8-byte aligned with at least that many bytes.
            let user_sid = unsafe { *(buffer.as_ptr() as *const win::Psid) };
            // SAFETY: owner is a non-null SID from the security descriptor and user_sid points into the live token buffer.
            let same_owner = !user_sid.is_null() && unsafe { win::equal_sid(owner, user_sid) } != 0;
            Some(same_owner)
        })();
        // SAFETY: token is a live handle returned by OpenProcessToken.
        unsafe {
            win::close_handle(token);
        }
        token_result
    })();
    free_security_descriptor(descriptor);
    outcome
}

fn inspect_path_security(path: &str) -> Option<(Identity, bool)> {
    let handle = open_security_handle(path)?;
    let identity = query_identity(handle);
    let outcome = if identity.status != "ok" {
        None
    } else {
        is_current_user_owner(handle).map(|current_user_owner| (identity, current_user_owner))
    };
    // SAFETY: handle is a live file handle returned by open_security_handle.
    unsafe {
        win::close_handle(handle);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_strict_windows_paths() {
        assert!(is_path_fully_qualified("C:\\"));
        assert!(!is_path_fully_qualified("C:"));
        assert!(!is_path_fully_qualified("C:x"));
        assert!(is_path_fully_qualified("C:/foo"));
        assert!(!is_path_fully_qualified("\\foo"));
        assert!(!is_path_fully_qualified("/foo"));
        assert!(is_path_fully_qualified("\\\\server\\share"));
        assert!(is_path_fully_qualified("//server/share"));
        assert!(is_path_fully_qualified("\\\\?\\C:\\x"));
        assert!(is_path_fully_qualified("\\\\"));
        assert!(!is_path_fully_qualified("1:\\foo"));
        assert!(!is_path_fully_qualified("relative"));
        assert!(!is_path_fully_qualified(""));
        assert!(validate_strict_drive_path("C:\\").is_ok());
        assert!(validate_strict_drive_path("c:\\a\\b").is_ok());
        assert!(validate_strict_drive_path("C:\\a\\b\\").is_err());
        assert!(validate_strict_drive_path("C:\\a\\\\b").is_err());
        assert!(validate_strict_drive_path("C:\\a\\.\\b").is_err());
        assert!(validate_strict_drive_path("C:\\a\\..\\b").is_err());
        assert!(validate_strict_drive_path("C:\\a:b").is_err());
        assert!(validate_strict_drive_path("C:/a").is_err());
        assert!(validate_strict_drive_path("\\\\server\\share").is_err());
        assert!(validate_strict_drive_path("\\\\?\\C:\\a").is_err());
        let maximum = format!("C:\\{}", vec!["a"; 512].join("\\"));
        assert!(validate_strict_drive_path(&maximum).is_ok());
        let excess = format!("C:\\{}", vec!["a"; 513].join("\\"));
        assert!(validate_strict_drive_path(&excess).is_err());
    }

    #[test]
    fn strict_request_parser_rejects_invalid_and_captures_attempted_route() {
        let mut attempted = AttemptedState::default();
        let valid = br#"{"schemaVersion":1,"operation":"inspect","path":"C:\\work\\file.txt"}"#;
        assert!(parse_request(valid, &mut attempted).is_ok());
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(valid);
        attempted = AttemptedState::default();
        assert!(parse_request(&bom, &mut attempted).is_err());
        assert!(failure_response(&attempted).starts_with("{\"schemaVersion\":1,"));
        let duplicate = br#"{"schemaVersion":2,"operation":"inspect_identity_v2","path":"C:\\work\\file.txt","path":"C:\\work\\other.txt"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(duplicate, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let extra = br#"{"schemaVersion":2,"operation":"inspect_identity_v2","path":"C:\\work","extra":true}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(extra, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let unc = br#"{"schemaVersion":2,"operation":"inspect_identity_v2","path":"\\\\server\\share\\object"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(unc, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let device =
            br#"{"schemaVersion":2,"operation":"inspect_identity_v2","path":"\\\\?\\C:\\object"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(device, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let wildcard = br#"{"schemaVersion":1,"operation":"inspect","path":"C:\\work\\*.txt"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(wildcard, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":1,\"result\":\"indeterminate\"}\n"
        );
        let newline = br#"{"schemaVersion":1,"operation":"inspect","path":"C:\\work\\file.txt"}"#;
        let mut with_newline = newline.to_vec();
        with_newline.push(b'\n');
        attempted = AttemptedState::default();
        assert!(parse_request(&with_newline, &mut attempted).is_err());
        let deep = br#"{"a":{"b":{"c":{"d":{"e":1}}}}}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(deep, &mut attempted).is_err());
        let trailing_comma = br#"{"schemaVersion":1,"operation":"inspect","path":"C:\\work",}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(trailing_comma, &mut attempted).is_err());
        let escaped_surrogate =
            br#"{"schemaVersion":2,"operation":"inspect_identity_v2","path":"C:\\work\\\uD800"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(escaped_surrogate, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let swapped = br#"{"schemaVersion":3,"operation":"inspect_identity_v2","path":"C:\\work"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(swapped, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":2,\"operation\":\"inspect_identity_v2\",\"status\":\"indeterminate\"}\n"
        );
        let non_integer =
            br#"{"schemaVersion":2.0,"operation":"inspect_identity_v2","path":"C:\\work"}"#;
        attempted = AttemptedState::default();
        assert!(parse_request(non_integer, &mut attempted).is_err());
        assert_eq!(
            failure_response(&attempted),
            "{\"schemaVersion\":1,\"result\":\"indeterminate\"}\n"
        );
    }

    use proptest::prelude::*;
    use proptest::test_runner::RngSeed;

    fn property_config() -> ProptestConfig {
        let mut config = ProptestConfig::with_cases(256);
        config.rng_seed = RngSeed::Fixed(0x696e_7370_6563);
        config.failure_persistence = None;
        config
    }

    fn request_bytes(schema: i32, operation: &str, path: &str, reversed: bool) -> Vec<u8> {
        let mut fields = [
            (String::from("schemaVersion"), schema.to_string()),
            (
                String::from("operation"),
                crate::json::json_string_ps(operation),
            ),
            (String::from("path"), crate::json::json_string_ps(path)),
        ];
        if reversed {
            fields.reverse();
        }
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

    fn path_component_strategy() -> impl Strategy<Value = String> {
        let tail = proptest::collection::vec(
            prop_oneof![
                (b'a'..=b'z').prop_map(char::from),
                (b'0'..=b'9').prop_map(char::from),
                Just('_'),
                Just('-'),
                Just('é'),
                Just('中'),
                Just('😀'),
            ],
            0..=8,
        )
        .prop_map(|chars| chars.into_iter().collect::<String>());
        (tail, any::<bool>())
            .prop_map(|(tail, upper)| format!("{}{}", if upper { 'D' } else { 'd' }, tail))
    }

    fn strict_drive_path_strategy() -> impl Strategy<Value = String> {
        (
            (b'A'..=b'Z').prop_map(char::from),
            proptest::collection::vec(path_component_strategy(), 0..=6),
        )
            .prop_map(|(letter, components)| {
                let mut path = format!("{}:\\", letter);
                if !components.is_empty() {
                    path.push_str(&components.join("\\"));
                }
                path
            })
    }

    fn legacy_path_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            strict_drive_path_strategy(),
            strict_drive_path_strategy().prop_map(|path| path.replace('\\', "/")),
            proptest::collection::vec(path_component_strategy(), 0..=4).prop_map(|components| {
                if components.is_empty() {
                    String::from("\\\\server\\share")
                } else {
                    format!("\\\\server\\share\\{}", components.join("\\"))
                }
            }),
        ]
    }

    fn v2_operation_strategy() -> impl Strategy<Value = &'static str> {
        prop_oneof![
            Just(INSPECT_IDENTITY_OPERATION),
            Just(INSPECT_PATH_CHAIN_OPERATION),
        ]
    }

    fn forbidden_strict_path_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            Just(String::from("C:")),
            any::<String>().prop_map(|suffix| format!("C:x{}", suffix)),
            any::<String>().prop_map(|suffix| format!("relative\\{}", suffix)),
            any::<String>().prop_map(|suffix| format!("\\rooted{}", suffix)),
            any::<String>().prop_map(|suffix| format!("/rooted{}", suffix)),
            any::<String>().prop_map(|suffix| format!("1:\\{}", suffix)),
            any::<String>().prop_map(|suffix| format!("\\\\server\\share\\{}", suffix)),
            any::<String>().prop_map(|suffix| format!("\\\\?\\C:\\{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:/{}", suffix)),
        ]
    }

    fn forbidden_legacy_path_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            Just(String::new()),
            Just(String::from("C:")),
            Just(String::from("C:x")),
            any::<String>().prop_map(|suffix| format!("relative{}", suffix)),
            any::<String>().prop_map(|suffix| format!("\\rooted{}", suffix)),
            any::<String>().prop_map(|suffix| format!("/rooted{}", suffix)),
            any::<String>().prop_map(|suffix| format!("1:\\{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:\\work\\*{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:\\work\\?{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:\\work\\<{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:\\work\\>{}", suffix)),
            any::<String>().prop_map(|suffix| format!("C:\\work\\\"{}", suffix)),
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

    fn strict_operation_for_schema(schema: i32, alternate: bool) -> &'static str {
        if schema == STRICT_SECURITY_SCHEMA_VERSION {
            INSPECT_PATH_SECURITY_OPERATION
        } else if alternate {
            INSPECT_PATH_CHAIN_OPERATION
        } else {
            INSPECT_IDENTITY_OPERATION
        }
    }

    proptest! {
        #![proptest_config(property_config())]

        #[test]
        fn parse_request_never_panics_on_arbitrary_bytes(
            bytes in proptest::collection::vec(any::<u8>(), 0..=512),
        ) {
            let mut attempted = AttemptedState::default();
            let _ = parse_request(&bytes, &mut attempted);
            let _ = failure_response(&attempted);
        }

        #[test]
        fn parse_request_never_panics_on_arbitrary_text(text in arbitrary_request_text_strategy()) {
            let mut attempted = AttemptedState::default();
            let _ = parse_request(text.as_bytes(), &mut attempted);
            let _ = failure_response(&attempted);
        }

        #[test]
        fn parse_request_never_panics_on_arbitrary_paths(
            path in any::<String>(),
            schema in 1i32..=3,
            operation_index in 0usize..=3,
            reversed in any::<bool>(),
        ) {
            let operations = [
                INSPECT_OPERATION,
                INSPECT_IDENTITY_OPERATION,
                INSPECT_PATH_CHAIN_OPERATION,
                INSPECT_PATH_SECURITY_OPERATION,
            ];
            let operation = operations[operation_index % operations.len()];
            let bytes = request_bytes(schema, operation, &path, reversed);
            let mut attempted = AttemptedState::default();
            let result = parse_request(&bytes, &mut attempted);
            let _ = failure_response(&attempted);
            if let Ok(Request {
                operation: parsed_operation,
                path: parsed_path,
            }) = result
            {
                prop_assert_eq!(parsed_operation, operation.to_string());
                prop_assert_eq!(parsed_path, path);
            }
        }

        #[test]
        fn rejects_truncated_requests(path in strict_drive_path_strategy(), reversed in any::<bool>()) {
            let bytes = request_bytes(
                STRICT_IDENTITY_SCHEMA_VERSION,
                INSPECT_IDENTITY_OPERATION,
                &path,
                reversed,
            );
            for cut in 0..bytes.len() {
                let mut attempted = AttemptedState::default();
                prop_assert!(
                    parse_request(&bytes[..cut], &mut attempted).is_err(),
                    "truncated request accepted at prefix length {}",
                    cut
                );
            }
        }

        #[test]
        fn rejects_raw_control_characters_in_requests(
            control in prop_oneof![
                Just('\u{0}'),
                Just('\u{1}'),
                Just('\u{8}'),
                Just('\u{9}'),
                Just('\u{10}'),
                Just('\u{13}'),
                Just('\u{31}'),
            ],
        ) {
            let path = format!("C:\\work\\a{}b", control);
            let raw = format!(
                "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":\"{}\"}}",
                INSPECT_IDENTITY_OPERATION, path
            );
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(raw.as_bytes(), &mut attempted).is_err());
        }

        #[test]
        fn rejects_nul_in_escaped_paths(
            suffix in any::<String>(),
            schema in 1i32..=3,
            operation_index in 0usize..=3,
            reversed in any::<bool>(),
        ) {
            let path = format!("C:\\work\\a\u{0}{}", suffix);
            let operations = [
                INSPECT_OPERATION,
                INSPECT_IDENTITY_OPERATION,
                INSPECT_PATH_CHAIN_OPERATION,
                INSPECT_PATH_SECURITY_OPERATION,
            ];
            let operation = operations[operation_index % operations.len()];
            let bytes = request_bytes(schema, operation, &path, reversed);
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(&bytes, &mut attempted).is_err());
        }

        #[test]
        fn rejects_strict_paths_that_are_not_plain_drive_paths(
            path in forbidden_strict_path_strategy(),
            schema in prop_oneof![
                Just(STRICT_IDENTITY_SCHEMA_VERSION),
                Just(STRICT_SECURITY_SCHEMA_VERSION),
            ],
            alternate in any::<bool>(),
        ) {
            let operation = strict_operation_for_schema(schema, alternate);
            let bytes = request_bytes(schema, operation, &path, false);
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(&bytes, &mut attempted).is_err());
        }

        #[test]
        fn rejects_legacy_relative_and_wildcard_paths(path in forbidden_legacy_path_strategy()) {
            let bytes = request_bytes(LEGACY_SCHEMA_VERSION, INSPECT_OPERATION, &path, false);
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(&bytes, &mut attempted).is_err());
        }

        #[test]
        fn rejects_requests_with_extra_missing_or_duplicate_keys(path in strict_drive_path_strategy()) {
            let path_json = crate::json::json_string_ps(&path);
            let cases = [
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":{},\"extra\":true}}",
                    INSPECT_IDENTITY_OPERATION, path_json
                ),
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\"}}",
                    INSPECT_IDENTITY_OPERATION
                ),
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":{},\"path\":{}}}",
                    INSPECT_IDENTITY_OPERATION, path_json, path_json
                ),
                format!(
                    "{{\"schemaVersion\":true,\"operation\":\"{}\",\"path\":{}}}",
                    INSPECT_IDENTITY_OPERATION, path_json
                ),
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":{}}} trailing",
                    INSPECT_IDENTITY_OPERATION, path_json
                ),
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":{},}}",
                    INSPECT_IDENTITY_OPERATION, path_json
                ),
                format!(
                    "{{\"schemaVersion\":2,\"operation\":\"{}\",\"path\":{}}}",
                    INSPECT_PATH_SECURITY_OPERATION, path_json
                ),
            ];
            for case in cases {
                let mut attempted = AttemptedState::default();
                prop_assert!(
                    parse_request(case.as_bytes(), &mut attempted).is_err(),
                    "malformed request accepted: {}",
                    case
                );
            }
        }

        #[test]
        fn rejects_utf8_bom_prefixes(path in strict_drive_path_strategy()) {
            let mut bytes = vec![0xEF, 0xBB, 0xBF];
            bytes.extend_from_slice(&request_bytes(
                STRICT_IDENTITY_SCHEMA_VERSION,
                INSPECT_IDENTITY_OPERATION,
                &path,
                false,
            ));
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(&bytes, &mut attempted).is_err());
        }

        #[test]
        fn rejects_invalid_utf8_bytes(
            garbage in proptest::collection::vec(
                prop_oneof![Just(0x80u8), Just(0xBFu8), Just(0xF5u8), Just(0xFFu8)],
                1..=8,
            ),
        ) {
            let mut bytes = b"{\"schemaVersion\":1,\"operation\":\"inspect\",\"path\":\"C:\\\\x".to_vec();
            bytes.extend_from_slice(&garbage);
            bytes.extend_from_slice(b"\"}");
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(&bytes, &mut attempted).is_err());
        }

        #[test]
        fn rejects_json_nesting_beyond_depth_limit(depth in 5usize..=64) {
            let mut text = String::new();
            for _ in 0..depth {
                text.push('[');
            }
            for _ in 0..depth {
                text.push(']');
            }
            prop_assert!(parse_strict_json(&text).is_err());
            let mut attempted = AttemptedState::default();
            prop_assert!(parse_request(text.as_bytes(), &mut attempted).is_err());
        }

        #[test]
        fn round_trips_generated_v1_requests(path in legacy_path_strategy(), reversed in any::<bool>()) {
            let bytes = request_bytes(LEGACY_SCHEMA_VERSION, INSPECT_OPERATION, &path, reversed);
            let mut attempted = AttemptedState::default();
            match parse_request(&bytes, &mut attempted) {
                Ok(Request {
                    operation,
                    path: parsed_path,
                }) => {
                    prop_assert_eq!(operation, INSPECT_OPERATION.to_string());
                    prop_assert_eq!(parsed_path, path);
                    prop_assert_eq!(attempted.schema_version, Some(LEGACY_SCHEMA_VERSION));
                    prop_assert_eq!(attempted.operation.as_deref(), Some(INSPECT_OPERATION));
                }
                Err(()) => panic!("expected valid v1 request"),
            }
        }

        #[test]
        fn round_trips_generated_v2_requests(
            path in strict_drive_path_strategy(),
            operation in v2_operation_strategy(),
            reversed in any::<bool>(),
        ) {
            let bytes = request_bytes(STRICT_IDENTITY_SCHEMA_VERSION, operation, &path, reversed);
            let mut attempted = AttemptedState::default();
            match parse_request(&bytes, &mut attempted) {
                Ok(Request {
                    operation: parsed_operation,
                    path: parsed_path,
                }) => {
                    prop_assert_eq!(parsed_operation, operation.to_string());
                    prop_assert_eq!(parsed_path, path);
                    prop_assert_eq!(
                        attempted.schema_version,
                        Some(STRICT_IDENTITY_SCHEMA_VERSION)
                    );
                    prop_assert_eq!(attempted.operation.as_deref(), Some(operation));
                }
                Err(()) => panic!("expected valid v2 request"),
            }
        }

        #[test]
        fn round_trips_generated_v3_requests(
            path in strict_drive_path_strategy(),
            reversed in any::<bool>(),
        ) {
            let bytes = request_bytes(
                STRICT_SECURITY_SCHEMA_VERSION,
                INSPECT_PATH_SECURITY_OPERATION,
                &path,
                reversed,
            );
            let mut attempted = AttemptedState::default();
            match parse_request(&bytes, &mut attempted) {
                Ok(Request {
                    operation,
                    path: parsed_path,
                }) => {
                    prop_assert_eq!(operation, INSPECT_PATH_SECURITY_OPERATION.to_string());
                    prop_assert_eq!(parsed_path, path);
                    prop_assert_eq!(
                        attempted.schema_version,
                        Some(STRICT_SECURITY_SCHEMA_VERSION)
                    );
                    prop_assert_eq!(
                        attempted.operation.as_deref(),
                        Some(INSPECT_PATH_SECURITY_OPERATION)
                    );
                }
                Err(()) => panic!("expected valid v3 request"),
            }
        }

        #[test]
        fn strict_json_parser_round_trips_escaped_utf8_strings(input in any::<String>()) {
            let mut text = String::from("{\"value\":");
            crate::json::write_json_string_ps(&input, &mut text);
            text.push('}');
            match parse_strict_json(&text) {
                Ok(JsonValue::Object(entries)) => {
                    prop_assert_eq!(entries.len(), 1);
                    let Some((key, value)) = entries.first() else {
                        panic!("expected one entry");
                    };
                    match (key, value) {
                        (JsonText::Valid(name), JsonValue::String(JsonText::Valid(parsed))) => {
                            prop_assert_eq!(name.as_str(), "value");
                            prop_assert_eq!(parsed.as_str(), input.as_str());
                        }
                        _ => panic!("expected valid key and string value"),
                    }
                }
                _ => panic!("expected parsed object"),
            }
        }
    }
}
