use std::fmt;
use std::time::Instant;

use serde_json::Value;

use crate::update::{JsonRootError, top_level_entries};

pub(crate) const MAX_WIRE_BYTES: usize = 32_768;
pub(crate) const BOOTSTRAP_FRAME_SCHEMA: &str = "gamebuddy-desktop-host-bootstrap/v1";
pub(crate) const STATUS_FRAME_SCHEMA: &str = "gamebuddy-desktop-host-bootstrap-status/v1";
pub(crate) use crate::layout::ROOT_LAYOUT_SCHEMA;
pub(crate) const MAX_REPORTED_DEADLINE_MS: i64 = 3_600_000;
pub(crate) const ACK_REQUIRED_PROPERTIES: [&str; 10] = [
    "schema",
    "protocolVersion",
    "status",
    "bootstrapId",
    "generation",
    "inventoryDigest",
    "runtimeAdmissionSha256",
    "rootLayoutSchema",
    "drainDeadlineMs",
    "stepHangDeadlineMs",
];

pub(crate) const CHILD_STDERR_LABEL: &str = "host_child_stderr:";
pub(crate) const NOTHING_CAPTURED: &str = "host_child_stderr: (captured nothing)";
pub(crate) const MAX_EXCERPT_CHARACTERS: usize = 512;
const REDACTED: &str = "<redacted>";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WireRejection {
    FrameSize,
    MissingTerminator,
    EmbeddedLf,
    Bom,
    ControlCharacter,
    InvalidUtf8,
}

impl fmt::Display for WireRejection {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::FrameSize => "wire frame is empty or exceeds 32768 bytes",
            Self::MissingTerminator => "wire frame is not LF-terminated",
            Self::EmbeddedLf => "wire frame contains an embedded LF",
            Self::Bom => "wire frame contains a UTF-8 BOM",
            Self::ControlCharacter => "wire frame contains CR or NUL",
            Self::InvalidUtf8 => "wire frame is not valid UTF-8",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for WireRejection {}

pub(crate) fn validate_one_wire_document(bytes: &[u8]) -> Result<&str, WireRejection> {
    if bytes.is_empty() || bytes.len() > MAX_WIRE_BYTES {
        return Err(WireRejection::FrameSize);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(WireRejection::Bom);
    }
    if bytes.contains(&0) {
        return Err(WireRejection::ControlCharacter);
    }
    if bytes.contains(&b'\r') {
        return Err(WireRejection::ControlCharacter);
    }
    if bytes[bytes.len() - 1] != b'\n' {
        return Err(WireRejection::MissingTerminator);
    }
    if bytes[..bytes.len() - 1].contains(&b'\n') {
        return Err(WireRejection::EmbeddedLf);
    }
    std::str::from_utf8(&bytes[..bytes.len() - 1]).map_err(|_| WireRejection::InvalidUtf8)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BootstrapExpectation<'a> {
    pub(crate) bootstrap_id: &'a str,
    pub(crate) generation: &'a str,
    pub(crate) inventory_digest: &'a str,
    pub(crate) runtime_admission_sha256: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct HostBootstrapResult {
    pub(crate) drain_deadline_ms: i64,
    pub(crate) step_hang_deadline_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BootstrapFrameKind {
    Status {
        stage: String,
        waiting_for_player_input: bool,
    },
    Acknowledgement(HostBootstrapResult),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BootstrapFrameError {
    Wire(WireRejection),
    InvalidJson,
    NotAnObject,
    UnknownSchema,
    StatusKeyOrder,
    StatusSchemaMismatch,
    StatusProtocolUnsupported,
    StatusTokenInvalid,
    StatusWaitingInvalid,
    AcknowledgementFieldMissing(&'static str),
    AcknowledgementFieldInvalid(&'static str),
    ProtocolVersionUnsupported,
    DrainDeadlineOutOfBounds,
    StepHangDeadlineOutOfBounds,
}

impl fmt::Display for BootstrapFrameError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Wire(error) => write!(formatter, "wire frame rejected: {error}"),
            Self::InvalidJson => formatter.write_str("bootstrap frame is not valid JSON"),
            Self::NotAnObject => formatter.write_str("bootstrap frame is not a JSON object"),
            Self::UnknownSchema => formatter.write_str("bootstrap frame schema is unknown"),
            Self::StatusKeyOrder => formatter.write_str("status frame has an invalid key order"),
            Self::StatusSchemaMismatch => formatter.write_str("status frame schema is invalid"),
            Self::StatusProtocolUnsupported => {
                formatter.write_str("status frame protocolVersion is unsupported")
            }
            Self::StatusTokenInvalid => formatter.write_str("status frame token is invalid"),
            Self::StatusWaitingInvalid => {
                formatter.write_str("status frame waitingForPlayerInput is invalid")
            }
            Self::AcknowledgementFieldMissing(name) => {
                write!(formatter, "acknowledgement field is missing: {name}")
            }
            Self::AcknowledgementFieldInvalid(name) => {
                write!(formatter, "acknowledgement field is invalid: {name}")
            }
            Self::ProtocolVersionUnsupported => {
                formatter.write_str("acknowledgement protocolVersion is unsupported")
            }
            Self::DrainDeadlineOutOfBounds => {
                formatter.write_str("drainDeadlineMs is outside (0, 3600000]")
            }
            Self::StepHangDeadlineOutOfBounds => {
                formatter.write_str("stepHangDeadlineMs is outside (0, 3600000]")
            }
        }
    }
}

impl std::error::Error for BootstrapFrameError {}

fn valid_status_token(value: &str) -> bool {
    value.len() <= 64
        && value
            .as_bytes()
            .first()
            .map(|byte| byte.is_ascii_lowercase())
            .unwrap_or(false)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn unique_field<'a>(
    entries: &'a [(String, Value)],
    name: &'static str,
) -> Result<&'a Value, BootstrapFrameError> {
    let mut found = None;
    for (key, value) in entries {
        if key == name {
            if found.is_some() {
                return Err(BootstrapFrameError::AcknowledgementFieldInvalid(name));
            }
            found = Some(value);
        }
    }
    found.ok_or(BootstrapFrameError::AcknowledgementFieldMissing(name))
}

fn required_string<'a>(
    entries: &'a [(String, Value)],
    name: &'static str,
) -> Result<&'a str, BootstrapFrameError> {
    unique_field(entries, name)?
        .as_str()
        .ok_or(BootstrapFrameError::AcknowledgementFieldInvalid(name))
}

fn read_status(entries: &[(String, Value)]) -> Result<(String, bool), BootstrapFrameError> {
    let names: Vec<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
    let announced = names.len() == 4 && names[3] == "waitingForPlayerInput";
    if (names.len() != 3 && !announced)
        || names[0] != "schema"
        || names[1] != "protocolVersion"
        || names[2] != "stage"
    {
        return Err(BootstrapFrameError::StatusKeyOrder);
    }
    if entries[0].1.as_str() != Some(STATUS_FRAME_SCHEMA) {
        return Err(BootstrapFrameError::StatusSchemaMismatch);
    }
    if entries[1].1.as_i64() != Some(1) {
        return Err(BootstrapFrameError::StatusProtocolUnsupported);
    }
    let stage = entries[2]
        .1
        .as_str()
        .filter(|value| valid_status_token(value))
        .ok_or(BootstrapFrameError::StatusTokenInvalid)?
        .to_owned();
    if !announced {
        return Ok((stage, false));
    }
    entries[3]
        .1
        .as_str()
        .filter(|value| valid_status_token(value))
        .ok_or(BootstrapFrameError::StatusWaitingInvalid)?;
    Ok((stage, true))
}

fn read_acknowledgement(
    entries: &[(String, Value)],
    expected: &BootstrapExpectation<'_>,
) -> Result<HostBootstrapResult, BootstrapFrameError> {
    for name in ACK_REQUIRED_PROPERTIES {
        unique_field(entries, name)?;
    }
    let protocol = unique_field(entries, "protocolVersion")?;
    if protocol.as_i64() != Some(1) {
        return Err(BootstrapFrameError::ProtocolVersionUnsupported);
    }
    if required_string(entries, "status")? != "accepted" {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid("status"));
    }
    if required_string(entries, "bootstrapId")? != expected.bootstrap_id {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid(
            "bootstrapId",
        ));
    }
    if required_string(entries, "generation")? != expected.generation {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid(
            "generation",
        ));
    }
    if required_string(entries, "inventoryDigest")? != expected.inventory_digest {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid(
            "inventoryDigest",
        ));
    }
    if required_string(entries, "runtimeAdmissionSha256")? != expected.runtime_admission_sha256 {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid(
            "runtimeAdmissionSha256",
        ));
    }
    if required_string(entries, "rootLayoutSchema")? != ROOT_LAYOUT_SCHEMA {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid(
            "rootLayoutSchema",
        ));
    }
    let schema = required_string(entries, "schema")?;
    if schema != BOOTSTRAP_FRAME_SCHEMA {
        return Err(BootstrapFrameError::AcknowledgementFieldInvalid("schema"));
    }
    let drain_deadline_ms = unique_field(entries, "drainDeadlineMs")?.as_i64().ok_or(
        BootstrapFrameError::AcknowledgementFieldInvalid("drainDeadlineMs"),
    )?;
    if drain_deadline_ms <= 0 || drain_deadline_ms > MAX_REPORTED_DEADLINE_MS {
        return Err(BootstrapFrameError::DrainDeadlineOutOfBounds);
    }
    let step_hang_deadline_ms = unique_field(entries, "stepHangDeadlineMs")?
        .as_i64()
        .ok_or(BootstrapFrameError::AcknowledgementFieldInvalid(
            "stepHangDeadlineMs",
        ))?;
    if step_hang_deadline_ms <= 0 || step_hang_deadline_ms > MAX_REPORTED_DEADLINE_MS {
        return Err(BootstrapFrameError::StepHangDeadlineOutOfBounds);
    }
    Ok(HostBootstrapResult {
        drain_deadline_ms,
        step_hang_deadline_ms,
    })
}

pub(crate) fn classify_bootstrap_frame(
    frame: &[u8],
    expected: &BootstrapExpectation<'_>,
) -> Result<BootstrapFrameKind, BootstrapFrameError> {
    let text = validate_one_wire_document(frame).map_err(BootstrapFrameError::Wire)?;
    let entries = top_level_entries(text.as_bytes()).map_err(|error| match error {
        JsonRootError::NotJson => BootstrapFrameError::InvalidJson,
        JsonRootError::NotObject => BootstrapFrameError::NotAnObject,
    })?;
    let schema = entries
        .iter()
        .find(|(name, _)| name == "schema")
        .and_then(|(_, value)| value.as_str());
    match schema {
        Some(STATUS_FRAME_SCHEMA) => {
            let (stage, waiting_for_player_input) = read_status(&entries)?;
            Ok(BootstrapFrameKind::Status {
                stage,
                waiting_for_player_input,
            })
        }
        Some(BOOTSTRAP_FRAME_SCHEMA) => {
            read_acknowledgement(&entries, expected).map(BootstrapFrameKind::Acknowledgement)
        }
        None => read_acknowledgement(&entries, expected).map(BootstrapFrameKind::Acknowledgement),
        _ => Err(BootstrapFrameError::UnknownSchema),
    }
}

fn is_word_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_'
}

fn region_matches_ignore_case(chars: &[char], start: usize, needle: &str) -> bool {
    let needle_chars: Vec<char> = needle.chars().collect();
    if start + needle_chars.len() > chars.len() {
        return false;
    }
    chars[start..start + needle_chars.len()]
        .iter()
        .zip(needle_chars.iter())
        .all(|(left, right)| left.eq_ignore_ascii_case(right))
}

fn is_bearer_token_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '~' | '+' | '/' | '-')
}

fn redact_bearer(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        if (index == 0 || !is_word_character(chars[index - 1]))
            && region_matches_ignore_case(&chars, index, "Bearer")
        {
            let mut cursor = index + "Bearer".len();
            let whitespace_start = cursor;
            while cursor < chars.len() && chars[cursor].is_whitespace() {
                cursor += 1;
            }
            if cursor > whitespace_start {
                let token_start = cursor;
                while cursor < chars.len() && is_bearer_token_character(chars[cursor]) {
                    cursor += 1;
                }
                if cursor - token_start >= 8 {
                    while cursor < chars.len() && chars[cursor] == '=' {
                        cursor += 1;
                    }
                    output.extend("Bearer <redacted>".chars());
                    index = cursor;
                    continue;
                }
            }
        }
        output.push(chars[index]);
        index += 1;
    }
    output.into_iter().collect()
}

fn is_jwt_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '_' || character == '-'
}

fn redact_jwt(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        if (index == 0 || !is_word_character(chars[index - 1]))
            && region_matches_ignore_case(&chars, index, "eyJ")
        {
            let mut cursor = index + 3;
            let first_start = cursor;
            while cursor < chars.len() && is_jwt_character(chars[cursor]) {
                cursor += 1;
            }
            let first_len = cursor - first_start;
            if first_len >= 8 && chars.get(cursor) == Some(&'.') {
                cursor += 1;
                let second_start = cursor;
                while cursor < chars.len() && is_jwt_character(chars[cursor]) {
                    cursor += 1;
                }
                let second_len = cursor - second_start;
                if second_len >= 8 && chars.get(cursor) == Some(&'.') {
                    cursor += 1;
                    let third_start = cursor;
                    while cursor < chars.len() && is_jwt_character(chars[cursor]) {
                        cursor += 1;
                    }
                    if cursor - third_start >= 8 {
                        output.extend(REDACTED.chars());
                        index = cursor;
                        continue;
                    }
                }
            }
        }
        output.push(chars[index]);
        index += 1;
    }
    output.into_iter().collect()
}

fn is_name_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-')
}

const CREDENTIAL_KEYWORDS: [&str; 18] = [
    "apikey",
    "api-key",
    "api_key",
    "accesskey",
    "access-key",
    "access_key",
    "clientsecret",
    "client-secret",
    "client_secret",
    "secret",
    "token",
    "password",
    "passwd",
    "pwd",
    "authorization",
    "credential",
    "nonce",
    "signature",
];

fn name_says_credential(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    CREDENTIAL_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
}

fn credential_value_end(chars: &[char], value_start: usize) -> Option<usize> {
    if value_start >= chars.len() {
        return None;
    }
    match chars[value_start] {
        '"' | '\'' => {
            let quote = chars[value_start];
            let mut cursor = value_start + 1;
            while cursor < chars.len() && chars[cursor] != quote {
                cursor += 1;
            }
            if cursor >= chars.len() {
                None
            } else {
                Some(cursor + 1)
            }
        }
        _ => {
            let mut cursor = value_start;
            while cursor < chars.len()
                && !chars[cursor].is_whitespace()
                && !matches!(chars[cursor], ',' | ';' | '&')
            {
                cursor += 1;
            }
            if cursor == value_start {
                None
            } else {
                Some(cursor)
            }
        }
    }
}

fn redact_credential_pairs(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output: Vec<char> = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        if matches!(chars[index], '=' | ':') {
            let mut name_end = index;
            while name_end > 0 && chars[name_end - 1].is_whitespace() {
                name_end -= 1;
            }
            if name_end > 0 && matches!(chars[name_end - 1], '"' | '\'') {
                name_end -= 1;
            }
            let mut start = name_end;
            while start > 0 && is_name_character(chars[start - 1]) {
                start -= 1;
            }
            if start < name_end {
                let name: String = chars[start..name_end].iter().collect();
                let mut value_start = index + 1;
                while value_start < chars.len() && chars[value_start].is_whitespace() {
                    value_start += 1;
                }
                if name_says_credential(&name)
                    && let Some(value_end) = credential_value_end(&chars, value_start)
                {
                    let removable = index - start;
                    output.truncate(output.len() - removable);
                    output.extend(name.chars());
                    output.push('=');
                    output.extend(REDACTED.chars());
                    index = value_end;
                    continue;
                }
            }
        }
        output.push(chars[index]);
        index += 1;
    }
    output.into_iter().collect()
}

fn is_long_token_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '+' | '/' | '=' | '_' | '-')
}

const CREDENTIAL_PREFIXES: [&str; 9] = [
    "gsk_",
    "sk-",
    "sk_",
    "pk_",
    "ghp_",
    "github_pat_",
    "mimo_",
    "xai-",
    "AIza",
];

fn has_credential_prefix(value: &[char]) -> bool {
    CREDENTIAL_PREFIXES.iter().any(|prefix| {
        let prefix_chars: Vec<char> = prefix.chars().collect();
        value.len() > prefix_chars.len() && value[..prefix_chars.len()] == prefix_chars[..]
    })
}

fn looks_generated(value: &[char]) -> bool {
    let mut has_upper = false;
    let mut has_lower = false;
    let mut has_digit = false;
    let mut has_base64_marker = false;
    let mut has_hyphen = false;
    let mut has_underscore = false;
    let mut all_hex = true;
    for character in value {
        if character.is_ascii_uppercase() {
            has_upper = true;
        }
        if character.is_ascii_lowercase() {
            has_lower = true;
        }
        if character.is_ascii_digit() {
            has_digit = true;
        }
        if matches!(*character, '+' | '/' | '=') {
            has_base64_marker = true;
        }
        if *character == '-' {
            has_hyphen = true;
        }
        if *character == '_' {
            has_underscore = true;
        }
        if !character.is_ascii_hexdigit() {
            all_hex = false;
        }
    }
    all_hex
        || has_base64_marker
        || (has_upper && has_lower && has_digit)
        || (has_hyphen && has_lower && has_digit)
        || (has_underscore && has_lower && has_digit)
}

fn redact_long_tokens(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut output = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        if is_long_token_character(chars[index]) {
            let start = index;
            while index < chars.len() && is_long_token_character(chars[index]) {
                index += 1;
            }
            let run = &chars[start..index];
            if has_credential_prefix(run) || (run.len() >= 32 && looks_generated(run)) {
                output.extend(REDACTED.chars());
            } else {
                output.extend(run.iter());
            }
            continue;
        }
        output.push(chars[index]);
        index += 1;
    }
    output.into_iter().collect()
}

pub(crate) fn redact(text: &str) -> String {
    let bearer = redact_bearer(text);
    let jwt = redact_jwt(&bearer);
    let credentials = redact_credential_pairs(&jwt);
    redact_long_tokens(&credentials)
}

fn one_line(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut pending_space = false;
    for character in text.chars() {
        if character.is_whitespace() || character.is_control() {
            pending_space = !output.is_empty();
            continue;
        }
        if pending_space {
            output.push(' ');
            pending_space = false;
        }
        output.push(character);
    }
    output
}

fn cap(text: String) -> String {
    if text.chars().count() <= MAX_EXCERPT_CHARACTERS {
        text
    } else {
        let mut capped: String = text.chars().take(MAX_EXCERPT_CHARACTERS).collect();
        capped.push_str("...");
        capped
    }
}

pub(crate) fn render_child_stderr_excerpt(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    cap(one_line(&redact(&String::from_utf8_lossy(bytes))))
}

pub(crate) fn format_child_stderr_excerpt(excerpt: &str) -> String {
    if excerpt.is_empty() {
        NOTHING_CAPTURED.to_owned()
    } else {
        format!("{CHILD_STDERR_LABEL} {excerpt}")
    }
}

pub(crate) struct ShutdownBudget {
    started: Instant,
    declared_ms: i64,
    margin_ms: i64,
}

impl ShutdownBudget {
    pub(crate) fn new(declared_ms: i64, margin_ms: i64) -> Self {
        Self {
            started: Instant::now(),
            declared_ms: declared_ms.max(0),
            margin_ms: margin_ms.max(0),
        }
    }

    pub(crate) fn declared_ms(&self) -> i64 {
        self.declared_ms
    }

    pub(crate) fn margin_ms(&self) -> i64 {
        self.margin_ms
    }

    pub(crate) fn limit_ms(&self) -> i64 {
        self.declared_ms.saturating_add(self.margin_ms)
    }

    pub(crate) fn consumed_ms(&self) -> i64 {
        i64::try_from(self.started.elapsed().as_millis()).unwrap_or(i64::MAX)
    }

    pub(crate) fn remaining_ms(&self) -> i64 {
        self.limit_ms().saturating_sub(self.consumed_ms()).max(0)
    }

    pub(crate) fn take(&self, ceiling_ms: i64) -> u32 {
        let clamped = ceiling_ms
            .min(self.remaining_ms())
            .clamp(0, i64::from(i32::MAX));
        u32::try_from(clamped).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const BOOTSTRAP_ID: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const GENERATION: &str = "g-abc-1-0123456789abcdef0123456789abcdef";
    const INVENTORY_DIGEST: &str =
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const RUNTIME_DIGEST: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn expectation() -> BootstrapExpectation<'static> {
        BootstrapExpectation {
            bootstrap_id: BOOTSTRAP_ID,
            generation: GENERATION,
            inventory_digest: INVENTORY_DIGEST,
            runtime_admission_sha256: RUNTIME_DIGEST,
        }
    }

    fn ack_value() -> Value {
        json!({
            "schema": BOOTSTRAP_FRAME_SCHEMA,
            "protocolVersion": 1,
            "status": "accepted",
            "bootstrapId": BOOTSTRAP_ID,
            "generation": GENERATION,
            "inventoryDigest": INVENTORY_DIGEST,
            "runtimeAdmissionSha256": RUNTIME_DIGEST,
            "rootLayoutSchema": ROOT_LAYOUT_SCHEMA,
            "drainDeadlineMs": 600_000,
            "stepHangDeadlineMs": 30_000,
        })
    }

    fn frame_from_value(value: Value) -> Vec<u8> {
        let mut bytes = serde_json::to_vec(&value).unwrap();
        bytes.push(b'\n');
        bytes
    }

    fn ack_frame() -> Vec<u8> {
        frame_from_value(ack_value())
    }

    #[test]
    fn wire_document_enforces_size_single_lf_and_control_character_rules() {
        assert_eq!(
            validate_one_wire_document(b""),
            Err(WireRejection::FrameSize)
        );
        assert_eq!(
            validate_one_wire_document(&vec![b'x'; MAX_WIRE_BYTES + 1]),
            Err(WireRejection::FrameSize)
        );
        assert_eq!(validate_one_wire_document(b"{}\n"), Ok("{}"));
        assert_eq!(
            validate_one_wire_document(b"{}\r\n"),
            Err(WireRejection::ControlCharacter)
        );
        assert_eq!(
            validate_one_wire_document(b"{\"x\":\"a\x00b\"}\n"),
            Err(WireRejection::ControlCharacter)
        );
        assert_eq!(
            validate_one_wire_document(b"\xEF\xBB\xBF{}\n"),
            Err(WireRejection::Bom)
        );
        assert_eq!(
            validate_one_wire_document(b"{}\n\n"),
            Err(WireRejection::EmbeddedLf)
        );
        assert_eq!(
            validate_one_wire_document(b"{\"x\":\"\xFF\"}\n"),
            Err(WireRejection::InvalidUtf8)
        );
        let mut boundary = vec![b' '; MAX_WIRE_BYTES - 2];
        boundary.push(b'}');
        boundary.push(b'\n');
        assert_eq!(boundary.len(), MAX_WIRE_BYTES);
        assert!(validate_one_wire_document(&boundary).is_ok());
    }

    #[test]
    fn acknowledgement_accepts_ten_required_fields_in_any_order_and_ignores_additive_fields() {
        let expected = expectation();
        let classified = classify_bootstrap_frame(&ack_frame(), &expected).unwrap();
        assert_eq!(
            classified,
            BootstrapFrameKind::Acknowledgement(HostBootstrapResult {
                drain_deadline_ms: 600_000,
                step_hang_deadline_ms: 30_000,
            })
        );

        let mut additive = ack_value();
        additive["futureSessionEntry"] = json!("extra-additive-value");
        assert!(matches!(
            classify_bootstrap_frame(&frame_from_value(additive.clone()), &expected).unwrap(),
            BootstrapFrameKind::Acknowledgement(_)
        ));

        let mut reordered = Vec::new();
        reordered.push("{".to_owned());
        let object = additive.as_object().unwrap();
        let keys: Vec<&String> = object.keys().collect();
        for (position, key) in keys.iter().enumerate() {
            if position > 0 {
                reordered.push(",".to_owned());
            }
            reordered.push(format!(
                "\"{}\":{}",
                key,
                serde_json::to_string(&object[*key]).unwrap()
            ));
        }
        reordered.push("}\n".to_owned());
        let reordered = reordered.concat();
        assert!(matches!(
            classify_bootstrap_frame(reordered.as_bytes(), &expected).unwrap(),
            BootstrapFrameKind::Acknowledgement(_)
        ));
    }

    #[test]
    fn acknowledgement_rejects_missing_wrong_duplicate_and_out_of_bounds_fields() {
        let expected = expectation();
        for name in ACK_REQUIRED_PROPERTIES {
            let mut value = ack_value();
            value.as_object_mut().unwrap().remove(name);
            assert_eq!(
                classify_bootstrap_frame(&frame_from_value(value), &expected),
                Err(BootstrapFrameError::AcknowledgementFieldMissing(name))
            );
        }
        let mut wrong_status = ack_value();
        wrong_status["status"] = json!("refused");
        assert_eq!(
            classify_bootstrap_frame(&frame_from_value(wrong_status), &expected),
            Err(BootstrapFrameError::AcknowledgementFieldInvalid("status"))
        );
        let mut wrong_bootstrap = ack_value();
        wrong_bootstrap["bootstrapId"] = json!("other");
        assert_eq!(
            classify_bootstrap_frame(&frame_from_value(wrong_bootstrap), &expected),
            Err(BootstrapFrameError::AcknowledgementFieldInvalid(
                "bootstrapId"
            ))
        );
        for (key, replacement) in [
            ("generation", json!("g-other")),
            ("inventoryDigest", json!("cc")),
            ("runtimeAdmissionSha256", json!("dd")),
            (
                "rootLayoutSchema",
                json!("gamebuddy-windows-root-layout/v2"),
            ),
            ("schema", json!("gamebuddy-desktop-host-bootstrap/v2")),
            ("protocolVersion", json!(2)),
        ] {
            let mut value = ack_value();
            value[key] = replacement;
            let error = classify_bootstrap_frame(&frame_from_value(value), &expected).unwrap_err();
            if key == "protocolVersion" {
                assert_eq!(error, BootstrapFrameError::ProtocolVersionUnsupported);
            } else if key == "schema" {
                assert_eq!(error, BootstrapFrameError::UnknownSchema);
            } else {
                assert!(matches!(
                    error,
                    BootstrapFrameError::AcknowledgementFieldInvalid(_)
                ));
            }
        }
        for bad_deadline in [
            json!(0),
            json!(-1),
            json!(3_600_001),
            json!(1.5),
            json!("600000"),
        ] {
            let mut value = ack_value();
            value["drainDeadlineMs"] = bad_deadline;
            let error = classify_bootstrap_frame(&frame_from_value(value), &expected).unwrap_err();
            assert!(
                matches!(
                    error,
                    BootstrapFrameError::DrainDeadlineOutOfBounds
                        | BootstrapFrameError::AcknowledgementFieldInvalid("drainDeadlineMs")
                ),
                "unexpected error {error:?}"
            );
        }
        for bad_deadline in [
            json!(0),
            json!(-1),
            json!(3_600_001),
            json!(1.5),
            json!("30000"),
        ] {
            let mut value = ack_value();
            value["stepHangDeadlineMs"] = bad_deadline;
            let error = classify_bootstrap_frame(&frame_from_value(value), &expected).unwrap_err();
            assert!(
                matches!(
                    error,
                    BootstrapFrameError::StepHangDeadlineOutOfBounds
                        | BootstrapFrameError::AcknowledgementFieldInvalid("stepHangDeadlineMs")
                ),
                "unexpected error {error:?}"
            );
        }
        let mut value = ack_value();
        value["drainDeadlineMs"] = json!(3_600_000);
        value["stepHangDeadlineMs"] = json!(1);
        assert!(matches!(
            classify_bootstrap_frame(&frame_from_value(value), &expected).unwrap(),
            BootstrapFrameKind::Acknowledgement(_)
        ));
        let duplicate = format!(
            "{}\n",
            String::from_utf8(ack_frame()[..ack_frame().len() - 1].to_vec())
                .unwrap()
                .replacen(
                    "\"status\":\"accepted\"",
                    "\"status\":\"accepted\",\"status\":\"accepted\"",
                    1
                )
        );
        assert!(matches!(
            classify_bootstrap_frame(duplicate.as_bytes(), &expected),
            Err(BootstrapFrameError::AcknowledgementFieldInvalid("status"))
        ));
    }

    #[test]
    fn status_frames_require_exact_key_order_tokens_and_optional_wait_statement() {
        fn ordered_frame(entries: &[(&str, Value)]) -> Vec<u8> {
            let mut document = String::from("{");
            for (position, (key, value)) in entries.iter().enumerate() {
                if position > 0 {
                    document.push(',');
                }
                document.push_str(&format!(
                    "\"{key}\":{}",
                    serde_json::to_string(value).unwrap()
                ));
            }
            document.push_str("}\n");
            document.into_bytes()
        }
        let expected = expectation();
        let plain = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&plain, &expected).unwrap(),
            BootstrapFrameKind::Status {
                stage: "provisioning".to_owned(),
                waiting_for_player_input: false,
            }
        );
        let waiting = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
            ("waitingForPlayerInput", json!("tavern-consent")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&waiting, &expected).unwrap(),
            BootstrapFrameKind::Status {
                stage: "provisioning".to_owned(),
                waiting_for_player_input: true,
            }
        );
        let wrong_order = ordered_frame(&[
            ("protocolVersion", json!(1)),
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("stage", json!("provisioning")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&wrong_order, &expected),
            Err(BootstrapFrameError::StatusKeyOrder)
        );
        let extra = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
            ("extra", json!("no")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&extra, &expected),
            Err(BootstrapFrameError::StatusKeyOrder)
        );
        let fourth_wrong_name = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
            ("other", json!("no")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&fourth_wrong_name, &expected),
            Err(BootstrapFrameError::StatusKeyOrder)
        );
        let bad_stage = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("Provisioning")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&bad_stage, &expected),
            Err(BootstrapFrameError::StatusTokenInvalid)
        );
        let bad_waiting = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
            ("waitingForPlayerInput", json!("Bad Token")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&bad_waiting, &expected),
            Err(BootstrapFrameError::StatusWaitingInvalid)
        );
        let wrong_schema = ordered_frame(&[
            (
                "schema",
                json!("gamebuddy-desktop-host-bootstrap-status/v2"),
            ),
            ("protocolVersion", json!(1)),
            ("stage", json!("provisioning")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&wrong_schema, &expected),
            Err(BootstrapFrameError::UnknownSchema)
        );
        let wrong_version = ordered_frame(&[
            ("schema", json!(STATUS_FRAME_SCHEMA)),
            ("protocolVersion", json!(2)),
            ("stage", json!("provisioning")),
        ]);
        assert_eq!(
            classify_bootstrap_frame(&wrong_version, &expected),
            Err(BootstrapFrameError::StatusProtocolUnsupported)
        );
    }

    #[test]
    fn child_stderr_excerpt_redacts_bearer_jwt_credential_pairs_and_long_tokens() {
        let rendered = render_child_stderr_excerpt(
            b"Authorization: Bearer abcdefghijklmnop1234567890\napi_key=super-secret-value\n{\"token\":\"abcdef123\"}\neyJabcdefghijklmnop.abcdefghijklmnop.abcdefghijklmnop\nprovider failed",
        );
        assert!(!rendered.contains("abcdefghijklmnop1234567890"));
        assert!(!rendered.contains("super-secret-value"));
        assert!(!rendered.contains("abcdef123"));
        assert!(!rendered.contains("eyJabcdefghijklmnop"));
        assert!(!rendered.contains('\n'));
        assert!(rendered.contains("Authorization=<redacted>"));
        assert!(rendered.contains("api_key=<redacted>"));
        assert!(rendered.contains("token=<redacted>"));
        assert!(rendered.contains("<redacted>"));
        assert!(rendered.contains("provider failed"));
    }

    #[test]
    fn child_stderr_excerpt_redacts_quoted_and_single_quoted_credential_values() {
        let rendered = render_child_stderr_excerpt(
            b"password=\"detailed secret\"\nclient_secret='another one' credential=value1&foo=bar",
        );
        assert!(!rendered.contains("detailed secret"));
        assert!(!rendered.contains("another one"));
        assert!(!rendered.contains("value1"));
        assert!(rendered.contains("password=<redacted>"));
        assert!(rendered.contains("client_secret=<redacted>"));
        assert!(rendered.contains("credential=<redacted>"));
        assert!(rendered.contains("foo=bar"));
    }

    #[test]
    fn child_stderr_excerpt_redacts_generated_long_tokens_but_keeps_harmless_slugs() {
        let hex_token = "a".repeat(40);
        let base64_token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/==";
        let mixed_token = "MixedCaseToken1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let harmless_slug = "a-hyphenated-lowercase-word-without-digits-and-many-many-characters";
        let input = format!("{hex_token} {base64_token} {mixed_token} {harmless_slug}");
        let rendered = render_child_stderr_excerpt(input.as_bytes());
        assert!(!rendered.contains(&hex_token));
        assert!(!rendered.contains(base64_token));
        assert!(!rendered.contains(mixed_token));
        assert!(rendered.contains(harmless_slug));
    }

    #[test]
    fn child_stderr_excerpt_redacts_prefixed_and_delimited_credentials_but_keeps_snake_case_codes()
    {
        for prefix in [
            "gsk_",
            "sk-",
            "sk_",
            "pk_",
            "ghp_",
            "github_pat_",
            "mimo_",
            "xai-",
            "AIza",
        ] {
            let secret = format!("{prefix}abcdefghijklmnop1234567890");
            let rendered =
                render_child_stderr_excerpt(format!("provider failed {secret}").as_bytes());
            assert!(
                !rendered.contains(&secret),
                "credential prefix {prefix} leaked: {rendered}"
            );
            assert!(rendered.contains("<redacted>"));
        }
        let groq_key = "gsk_4f9a2b1c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a";
        let openai_key = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";
        let opaque_token = "abc_def0123456789_abc_def0123456789_xyz";
        let rendered = render_child_stderr_excerpt(
            format!("groq {groq_key} openai {openai_key} opaque {opaque_token}").as_bytes(),
        );
        assert!(!rendered.contains(groq_key));
        assert!(!rendered.contains(openai_key));
        assert!(!rendered.contains(opaque_token));
        assert!(rendered.contains("groq <redacted>"));
        assert!(rendered.contains("openai <redacted>"));
        assert!(rendered.contains("opaque <redacted>"));
        let short = render_child_stderr_excerpt(b"short sk-shortkey123");
        assert!(!short.contains("sk-shortkey123"));
        assert_eq!(short, "short <redacted>");
        for code in [
            "windows_capture_start_failed",
            "voice_gateway_admission_projection",
            "host_child_stderr",
        ] {
            assert_eq!(render_child_stderr_excerpt(code.as_bytes()), code);
        }
    }

    #[test]
    fn child_stderr_excerpt_is_one_line_lenient_utf8_and_capped_to_512_characters() {
        assert_eq!(render_child_stderr_excerpt(b""), "");
        assert_eq!(format_child_stderr_excerpt(""), NOTHING_CAPTURED);
        let rendered = render_child_stderr_excerpt(b"alpha\t\r\n  beta \x00 gamma \xFF delta");
        assert_eq!(rendered, "alpha beta gamma \u{FFFD} delta");
        assert_eq!(
            format_child_stderr_excerpt(&rendered),
            "host_child_stderr: alpha beta gamma \u{FFFD} delta"
        );
        let huge = "x".repeat(2_000);
        let rendered = render_child_stderr_excerpt(huge.as_bytes());
        assert_eq!(rendered.chars().count(), MAX_EXCERPT_CHARACTERS + 3);
        assert!(rendered.ends_with("..."));
        assert!(format_child_stderr_excerpt(&rendered).starts_with(CHILD_STDERR_LABEL));
    }

    #[test]
    fn child_stderr_excerpt_redacts_labelled_bearer_order_as_reference() {
        let standalone =
            render_child_stderr_excerpt(b"request failed with Bearer abcdefghijklmnop");
        assert_eq!(standalone, "request failed with Bearer <redacted>");
        let labelled = render_child_stderr_excerpt(b"Authorization: Bearer abcdefghijklmnop");
        assert!(!labelled.contains("abcdefghijklmnop"));
        assert!(labelled.contains("Authorization="));
        assert!(labelled.matches("<redacted>").count() >= 1);
    }

    #[test]
    fn shutdown_budget_is_monotonic_non_negative_and_clamps_take_ceiling() {
        let budget = ShutdownBudget::new(100, 50);
        assert_eq!(budget.declared_ms(), 100);
        assert_eq!(budget.margin_ms(), 50);
        assert_eq!(budget.limit_ms(), 150);
        let consumed_before = budget.consumed_ms();
        let remaining_before = budget.remaining_ms();
        assert!(consumed_before >= 0);
        assert!(remaining_before >= 0);
        assert!(remaining_before <= 150);
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(budget.consumed_ms() >= consumed_before);
        assert!(budget.remaining_ms() <= remaining_before);
        assert!(budget.remaining_ms() >= 0);

        let huge = ShutdownBudget::new(i64::MAX, i64::MAX);
        assert_eq!(huge.limit_ms(), i64::MAX);
        assert_eq!(huge.take(i64::MAX), i32::MAX as u32);
        assert_eq!(huge.take(-10), 0);

        let negative = ShutdownBudget::new(-100, -5);
        assert_eq!(negative.declared_ms(), 0);
        assert_eq!(negative.margin_ms(), 0);
        assert_eq!(negative.limit_ms(), 0);
        assert_eq!(negative.remaining_ms(), 0);
        assert_eq!(negative.take(1000), 0);

        let tight = ShutdownBudget::new(1000, 0);
        assert!(tight.take(i64::MAX) <= 1000);
        assert!(tight.take(500) <= 500);
        assert_eq!(tight.take(0), 0);
    }
}
