#![cfg_attr(not(test), allow(dead_code))]

use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;
use std::cmp::Ordering;
use std::fmt;

pub const RELEASE_MANIFEST_SCHEMA: &str = "gamebuddy-player-release-manifest/v1";
pub const INSTALLER_FILE_NAME: &str = "GameBuddy.Setup.exe";

const RELEASE_MANIFEST_ROOT_KEYS: [&str; 11] = [
    "schema",
    "version",
    "repository",
    "downloadUrl",
    "generation",
    "inventoryDigest",
    "runtimeAdmissionSha256",
    "payload",
    "configuration",
    "installer",
    "signature",
];

pub(crate) enum JsonRootError {
    NotJson,
    NotObject,
}

pub(crate) fn top_level_entries(utf8: &[u8]) -> Result<Vec<(String, Value)>, JsonRootError> {
    let parsed: Value = serde_json::from_slice(utf8).map_err(|_| JsonRootError::NotJson)?;
    if !parsed.is_object() {
        return Err(JsonRootError::NotObject);
    }
    let mut deserializer = serde_json::Deserializer::from_slice(utf8);
    let entries = deserializer
        .deserialize_map(EntriesVisitor)
        .map_err(|_| JsonRootError::NotJson)?;
    deserializer.end().map_err(|_| JsonRootError::NotJson)?;
    Ok(entries)
}

struct EntriesVisitor;

impl<'de> Visitor<'de> for EntriesVisitor {
    type Value = Vec<(String, Value)>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a JSON object")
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

fn exact_keys(entries: &[(String, Value)], expected: &[&str]) -> bool {
    if entries.len() != expected.len() {
        return false;
    }
    for key in expected {
        if entries.iter().filter(|(name, _)| name == key).count() != 1 {
            return false;
        }
    }
    true
}

fn entry_value<'a>(entries: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value)
}

fn string_field<'a>(entries: &'a [(String, Value)], key: &str) -> &'a str {
    entry_value(entries, key)
        .and_then(Value::as_str)
        .unwrap_or("")
}

pub(crate) fn valid_generation(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    if parts.len() != 4 || parts[0] != "g" {
        return false;
    }
    let body = parts[1];
    let counter = parts[2];
    let suffix = parts[3];
    !body.is_empty()
        && body
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
        && !counter.is_empty()
        && counter.bytes().all(|byte| byte.is_ascii_digit())
        && suffix.len() == 32
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn parse_release_version(value: &str) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let candidate = match value.strip_prefix('v') {
        Some(rest)
            if rest
                .as_bytes()
                .first()
                .map(|byte| byte.is_ascii_digit())
                .unwrap_or(false) =>
        {
            rest
        }
        _ => value,
    };
    let core = candidate.split('-').next().unwrap_or(candidate);
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    for part in parts {
        if part.is_empty()
            || !part.bytes().all(|byte| byte.is_ascii_digit())
            || part.parse::<i32>().is_err()
        {
            return None;
        }
    }
    Some(candidate.to_owned())
}

fn split_version(value: &str) -> ([i32; 3], Option<&str>) {
    let candidate = match value.strip_prefix('v') {
        Some(rest)
            if rest
                .as_bytes()
                .first()
                .map(|byte| byte.is_ascii_digit())
                .unwrap_or(false) =>
        {
            rest
        }
        _ => value,
    };
    let (core, prerelease) = match candidate.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (candidate, None),
    };
    let mut numbers = [0_i32; 3];
    for (index, part) in core.split('.').enumerate().take(3) {
        numbers[index] = part.parse::<i32>().unwrap_or(0);
    }
    (numbers, prerelease)
}

fn numeric_identifier(value: &str) -> Option<i32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse::<i32>().ok()
}

fn compare_prerelease(left: &str, right: &str) -> Ordering {
    let left_parts: Vec<&str> = left.split('.').collect();
    let right_parts: Vec<&str> = right.split('.').collect();
    let shared = left_parts.len().min(right_parts.len());
    for index in 0..shared {
        let comparison = match (
            numeric_identifier(left_parts[index]),
            numeric_identifier(right_parts[index]),
        ) {
            (Some(left_value), Some(right_value)) => left_value.cmp(&right_value),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => left_parts[index].cmp(right_parts[index]),
        };
        if comparison != Ordering::Equal {
            return comparison;
        }
    }
    left_parts.len().cmp(&right_parts.len())
}

pub fn compare_release_versions(left: &str, right: &str) -> Ordering {
    let (left_core, left_pre) = split_version(left);
    let (right_core, right_pre) = split_version(right);
    for index in 0..3 {
        let comparison = left_core[index].cmp(&right_core[index]);
        if comparison != Ordering::Equal {
            return comparison;
        }
    }
    match (left_pre, right_pre) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(left_pre), Some(right_pre)) => compare_prerelease(left_pre, right_pre),
    }
}

pub(crate) fn parse_https_url_parts(url: &str) -> Option<(String, &str)> {
    let bytes = url.as_bytes();
    if bytes.len() < 8
        || !bytes[..8].eq_ignore_ascii_case(b"https://")
        || url.bytes().any(|byte| byte <= 0x20 || byte == 0x7f)
    {
        return None;
    }
    let rest = &url[8..];
    let authority_end = rest
        .find(|character| matches!(character, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let remainder = &rest[authority_end..];
    if authority.is_empty() {
        return None;
    }
    let host_port = match authority.rsplit_once('@') {
        Some((_, host_port)) => host_port,
        None => authority,
    };
    let host = if host_port.starts_with('[') {
        let close = host_port.find(']')?;
        &host_port[..=close]
    } else {
        match host_port.rsplit_once(':') {
            Some((host, port))
                if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) =>
            {
                host
            }
            Some(_) => return None,
            None => host_port,
        }
    };
    if host.is_empty() {
        return None;
    }
    Some((host.to_ascii_lowercase(), remainder))
}

fn looks_like_repository(value: &str) -> bool {
    let parts: Vec<&str> = value.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

fn download_url_points_at_repository(url: &str, repository: &str, file: &str) -> bool {
    let Some((host, remainder)) = parse_https_url_parts(url) else {
        return false;
    };
    if host != "github.com" {
        return false;
    }
    let path = if remainder.is_empty() || remainder.starts_with('?') || remainder.starts_with('#') {
        "/"
    } else {
        remainder
            .split(|character| character == '?' || character == '#')
            .next()
            .unwrap_or("")
    };
    if !path.starts_with('/') {
        return false;
    }
    let expected_prefix = format!("/{repository}/releases/download/");
    let expected_suffix = format!("/{file}");
    path.starts_with(&expected_prefix) && path.ends_with(&expected_suffix)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseManifest {
    pub version: String,
    pub repository: String,
    pub download_url: String,
    pub generation: String,
    pub inventory_digest: String,
    pub runtime_admission_sha256: String,
    pub payload_sha256: String,
    pub payload_bytes: i64,
    pub installer_file: String,
    pub installer_bytes: i64,
    pub installer_sha256: String,
    pub signature_required: bool,
}

pub fn parse_release_manifest(utf8: &[u8]) -> Result<ReleaseManifest, &'static str> {
    let entries = match top_level_entries(utf8) {
        Ok(entries) => entries,
        Err(JsonRootError::NotJson) => return Err("not_json"),
        Err(JsonRootError::NotObject) => return Err("shape_mismatch"),
    };
    if !exact_keys(&entries, &RELEASE_MANIFEST_ROOT_KEYS) {
        return Err("shape_mismatch");
    }
    if string_field(&entries, "schema") != RELEASE_MANIFEST_SCHEMA {
        return Err("schema_mismatch");
    }
    let Some(version) = parse_release_version(string_field(&entries, "version")) else {
        return Err("version_invalid");
    };
    let repository = string_field(&entries, "repository");
    if !looks_like_repository(repository) {
        return Err("repository_invalid");
    }
    let download_url = string_field(&entries, "downloadUrl");
    if !download_url_points_at_repository(download_url, repository, INSTALLER_FILE_NAME) {
        return Err("download_url_off_repository");
    }
    let generation = string_field(&entries, "generation");
    if !valid_generation(generation) {
        return Err("generation_invalid");
    }
    let inventory_digest = string_field(&entries, "inventoryDigest");
    let runtime_admission_sha256 = string_field(&entries, "runtimeAdmissionSha256");
    if !valid_digest(inventory_digest) || !valid_digest(runtime_admission_sha256) {
        return Err("generation_digest_invalid");
    }

    let Some(payload) = entry_value(&entries, "payload").and_then(Value::as_object) else {
        return Err("payload_block_invalid");
    };
    let Some(payload_sha256) = payload
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))
    else {
        return Err("payload_block_invalid");
    };
    let Some(payload_bytes) = payload
        .get("bytes")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
    else {
        return Err("payload_block_invalid");
    };

    let Some(installer) = entry_value(&entries, "installer").and_then(Value::as_object) else {
        return Err("installer_block_invalid");
    };
    let Some(installer_sha256) = installer
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))
    else {
        return Err("installer_block_invalid");
    };
    let Some(installer_bytes) = installer
        .get("bytes")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
    else {
        return Err("installer_block_invalid");
    };
    let Some(installer_file) = installer.get("file").and_then(Value::as_str) else {
        return Err("installer_block_invalid");
    };
    if installer_bytes < payload_bytes {
        return Err("installer_smaller_than_payload");
    }

    let Some(signature) = entry_value(&entries, "signature").and_then(Value::as_object) else {
        return Err("signature_block_invalid");
    };
    let Some(signature_required) = signature.get("required").and_then(Value::as_bool) else {
        return Err("signature_block_invalid");
    };

    Ok(ReleaseManifest {
        version,
        repository: repository.to_owned(),
        download_url: download_url.to_owned(),
        generation: generation.to_owned(),
        inventory_digest: inventory_digest.to_owned(),
        runtime_admission_sha256: runtime_admission_sha256.to_owned(),
        payload_sha256: payload_sha256.to_owned(),
        payload_bytes,
        installer_file: installer_file.to_owned(),
        installer_bytes,
        installer_sha256: installer_sha256.to_owned(),
        signature_required,
    })
}

#[cfg(test)]
pub(crate) fn manifest_value(overrides: &[(&str, Value)]) -> Value {
    let mut map = serde_json::Map::new();
    map.insert(
        "schema".to_owned(),
        Value::String(RELEASE_MANIFEST_SCHEMA.to_owned()),
    );
    map.insert("version".to_owned(), Value::String("0.2.0".to_owned()));
    map.insert(
        "repository".to_owned(),
        Value::String("zhexulong/gamebuddy".to_owned()),
    );
    map.insert(
        "downloadUrl".to_owned(),
        Value::String(
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
                .to_owned(),
        ),
    );
    map.insert(
        "generation".to_owned(),
        Value::String(format!("g-mw6k4d6g-31568-{}", "c".repeat(32))),
    );
    map.insert("inventoryDigest".to_owned(), Value::String("d".repeat(64)));
    map.insert(
        "runtimeAdmissionSha256".to_owned(),
        Value::String("e".repeat(64)),
    );
    map.insert(
        "payload".to_owned(),
        serde_json::json!({"sha256": "b".repeat(64), "bytes": 4096}),
    );
    map.insert(
        "configuration".to_owned(),
        Value::String("Debug".to_owned()),
    );
    map.insert(
        "installer".to_owned(),
        serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 8192, "sha256": "a".repeat(64)}),
    );
    map.insert(
        "signature".to_owned(),
        serde_json::json!({"required": false, "scheme": "none", "thumbprint": Value::Null}),
    );
    for (key, value) in overrides {
        map.insert((*key).to_owned(), value.clone());
    }
    Value::Object(map)
}

#[cfg(test)]
pub(crate) fn manifest_bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_reason(value: &Value, expected: &str) {
        let bytes = manifest_bytes(value);
        assert_eq!(
            parse_release_manifest(&bytes).expect_err("manifest must be rejected"),
            expected
        );
    }

    #[test]
    fn valid_manifest_parses_all_eleven_root_fields() {
        let manifest =
            parse_release_manifest(&manifest_bytes(&manifest_value(&[]))).expect("valid manifest");
        assert_eq!(manifest.version, "0.2.0");
        assert_eq!(manifest.repository, "zhexulong/gamebuddy");
        assert_eq!(
            manifest.download_url,
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
        );
        assert_eq!(
            manifest.generation,
            format!("g-mw6k4d6g-31568-{}", "c".repeat(32))
        );
        assert_eq!(manifest.inventory_digest, "d".repeat(64));
        assert_eq!(manifest.runtime_admission_sha256, "e".repeat(64));
        assert_eq!(manifest.payload_sha256, "b".repeat(64));
        assert_eq!(manifest.payload_bytes, 4096);
        assert_eq!(manifest.installer_file, INSTALLER_FILE_NAME);
        assert_eq!(manifest.installer_bytes, 8192);
        assert_eq!(manifest.installer_sha256, "a".repeat(64));
        assert!(!manifest.signature_required);

        let required = parse_release_manifest(&manifest_bytes(&manifest_value(&[(
            "signature",
            serde_json::json!({"required": true}),
        )])))
        .expect("required signature manifest");
        assert!(required.signature_required);
    }

    #[test]
    fn manifest_rejects_each_shape_and_value_violation_with_its_reason() {
        assert_eq!(parse_release_manifest(b"not json"), Err("not_json"));
        assert_eq!(parse_release_manifest(b"[]"), Err("shape_mismatch"));
        assert_eq!(parse_release_manifest(b"{}"), Err("shape_mismatch"));

        let mut map = serde_json::Map::new();
        let valid = manifest_value(&[]);
        for (key, value) in valid.as_object().unwrap() {
            if key != "configuration" {
                map.insert(key.clone(), value.clone());
            }
        }
        assert_reason(&Value::Object(map), "shape_mismatch");

        let mut extra = valid.clone();
        extra
            .as_object_mut()
            .unwrap()
            .insert("extra".to_owned(), Value::Bool(true));
        assert_reason(&extra, "shape_mismatch");

        let duplicate = String::from_utf8(manifest_bytes(&valid)).unwrap().replace(
            "{\"configuration\":",
            "{\"schema\":\"gamebuddy-player-release-manifest/v1\",\"configuration\":",
        );
        assert_eq!(
            parse_release_manifest(duplicate.as_bytes()),
            Err("shape_mismatch")
        );

        assert_reason(
            &manifest_value(&[("schema", Value::String("other/v1".to_owned()))]),
            "schema_mismatch",
        );
        for version in [
            "",
            "1.2",
            "1.2.3.4",
            "a.b.c",
            "1.2.x",
            "v",
            "2147483648.0.0",
        ] {
            assert_reason(
                &manifest_value(&[("version", Value::String(version.to_owned()))]),
                "version_invalid",
            );
        }
        for repository in ["", "no-slash", "a/b/c", "bad name/repo", "owner/repo/"] {
            assert_reason(
                &manifest_value(&[("repository", Value::String(repository.to_owned()))]),
                "repository_invalid",
            );
        }
        let off_repository_urls = [
            "https://example.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "http://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com.evil.example/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com/other/repo/releases/download/v0.2.0/GameBuddy.Setup.exe",
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/Other.exe",
            "https://github.com/zhexulong/gamebuddy/releases/tag/v0.2.0/GameBuddy.Setup.exe",
            "https://objects.githubusercontent.com/x/GameBuddy.Setup.exe",
        ];
        for url in off_repository_urls {
            assert_reason(
                &manifest_value(&[("downloadUrl", Value::String(url.to_owned()))]),
                "download_url_off_repository",
            );
        }
        let invalid_generations = [
            String::new(),
            format!("g-abc-1-{}", "0".repeat(31)),
            format!("g-abc-1-{}", "0".repeat(33)),
            format!("g-ABC-1-{}", "0".repeat(32)),
            format!("g-abc-x-{}", "0".repeat(32)),
            format!("h-abc-1-{}", "0".repeat(32)),
            format!("g-abc-1-{}G", "0".repeat(31)),
        ];
        for generation in invalid_generations {
            assert_reason(
                &manifest_value(&[("generation", Value::String(generation))]),
                "generation_invalid",
            );
        }
        for key in ["inventoryDigest", "runtimeAdmissionSha256"] {
            assert_reason(
                &manifest_value(&[(key, Value::String("A".repeat(64)))]),
                "generation_digest_invalid",
            );
            assert_reason(
                &manifest_value(&[(key, Value::String("a".repeat(63)))]),
                "generation_digest_invalid",
            );
        }
        assert_reason(
            &manifest_value(&[(
                "payload",
                serde_json::json!({"sha256": "b".repeat(64), "bytes": 0}),
            )]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "payload",
                serde_json::json!({"sha256": "B".repeat(64), "bytes": 4096}),
            )]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[("payload", Value::String("block".to_owned()))]),
            "payload_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": 1, "bytes": 8192, "sha256": "a".repeat(64)}),
            )]),
            "installer_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 0, "sha256": "a".repeat(64)}),
            )]),
            "installer_block_invalid",
        );
        assert_reason(
            &manifest_value(&[(
                "installer",
                serde_json::json!({"file": INSTALLER_FILE_NAME, "bytes": 1024, "sha256": "a".repeat(64)}),
            )]),
            "installer_smaller_than_payload",
        );
        for signature in [
            serde_json::json!({"scheme": "none"}),
            serde_json::json!({"required": "false"}),
            Value::String("none".to_owned()),
        ] {
            assert_reason(
                &manifest_value(&[("signature", signature)]),
                "signature_block_invalid",
            );
        }
    }

    #[test]
    fn release_versions_parse_and_compare_including_prereleases() {
        assert_eq!(parse_release_version("1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(parse_release_version("v1.2.3").as_deref(), Some("1.2.3"));
        assert_eq!(
            parse_release_version("1.2.3-rc.4").as_deref(),
            Some("1.2.3-rc.4")
        );
        assert_eq!(
            parse_release_version("v1.2.3-rc.4").as_deref(),
            Some("1.2.3-rc.4")
        );
        for invalid in [
            "",
            "1.2",
            "1.2.3.4",
            "v",
            "vx1.2.3",
            "a.b.c",
            "1.2.x",
            "2147483648.0.0",
        ] {
            assert_eq!(
                parse_release_version(invalid),
                None,
                "must reject {invalid}"
            );
        }

        let table = [
            ("1.0.0", "1.0.0-rc.1", Ordering::Greater),
            ("1.0.0-rc.1", "1.0.0", Ordering::Less),
            ("1.0.0-rc.2", "1.0.0-rc.10", Ordering::Less),
            ("1.0.0-rc.10", "1.0.0-rc.9", Ordering::Greater),
            ("0.1.0", "v0.1.0", Ordering::Equal),
            ("1.10.0", "1.9.0", Ordering::Greater),
            ("1.0.0-alpha", "1.0.0-alpha.1", Ordering::Less),
            ("1.0.0-alpha.1", "1.0.0-alpha.beta", Ordering::Less),
            ("1.0.0-alpha.1", "1.0.0-alpha.2", Ordering::Less),
            ("1.0.0", "1.0.0", Ordering::Equal),
        ];
        for (left, right, expected) in table {
            assert_eq!(
                compare_release_versions(left, right),
                expected,
                "{left} vs {right}"
            );
        }
    }
}
