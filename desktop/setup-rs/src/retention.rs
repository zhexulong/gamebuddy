use crate::failure::{SetupError, SetupFailure, SetupResult};
use crate::json;
use crate::layout::{
    POINTER_SCHEMA, RELEASE_RECORD_FILE_NAME, RELEASE_RECORD_SCHEMA, ROLLBACK_POINTER_FILE_NAME,
};
use crate::util::unique_token;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PointerDocument {
    pub schema: String,
    pub generation: String,
}

pub fn parse_pointer_document(bytes: &[u8]) -> Option<PointerDocument> {
    let document = json::parse(bytes)?;
    if !document.is_object() {
        return None;
    }
    let schema = document.get("schema")?.as_str()?.to_owned();
    let generation = document.get("generation")?.as_str()?.to_owned();
    Some(PointerDocument { schema, generation })
}

pub fn parse_release_version(value: Option<&str>) -> Option<String> {
    let value = value?;
    if value.is_empty() {
        return None;
    }
    let bytes = value.as_bytes();
    let candidate = if value.len() > 1 && bytes[0] == b'v' && bytes[1].is_ascii_digit() {
        &value[1..]
    } else {
        value
    };
    let core = candidate.split('-').next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    for part in parts {
        if part.is_empty() {
            return None;
        }
        for character in part.chars() {
            if !character.is_ascii_digit() {
                return None;
            }
        }
        if part.parse::<i32>().is_err() {
            return None;
        }
    }
    Some(candidate.to_owned())
}

pub struct InstalledGenerationRetention;

impl InstalledGenerationRetention {
    pub const ROLLBACK_POINTER_FILE_NAME: &'static str = ROLLBACK_POINTER_FILE_NAME;

    pub fn read_generation(pointer: Option<&[u8]>) -> Option<String> {
        let pointer = pointer?;
        if pointer.is_empty() {
            return None;
        }
        let document = parse_pointer_document(pointer)?;
        if document.schema != POINTER_SCHEMA {
            return None;
        }
        if document.generation.is_empty() {
            return None;
        }
        Some(document.generation)
    }

    pub fn generation_to_keep(
        previous_generation: Option<&str>,
        staged: &[String],
    ) -> Option<String> {
        let previous = previous_generation?;
        if staged.iter().any(|generation| generation == previous) {
            None
        } else {
            Some(previous.to_owned())
        }
    }

    pub fn write_rollback_pointer(
        program_root: &Path,
        previous_pointer: Option<&[u8]>,
        previous_generation: Option<&str>,
        staged: &[String],
        generations_root: &Path,
    ) -> SetupResult<()> {
        let rollback_path = program_root.join(ROLLBACK_POINTER_FILE_NAME);
        let keep = Self::generation_to_keep(previous_generation, staged);
        let keep_present = keep
            .as_deref()
            .map(|generation| generations_root.join(generation).is_dir())
            .unwrap_or(false);
        match (previous_pointer, keep, keep_present) {
            (Some(pointer), Some(_), true) => fs::write(rollback_path, pointer)
                .map_err(|_| SetupError::new(SetupFailure::Unhandled)),
            _ => {
                if rollback_path.exists() {
                    fs::remove_file(rollback_path)
                        .map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
                }
                Ok(())
            }
        }
    }
}

pub struct InstalledReleaseRecord;

impl InstalledReleaseRecord {
    pub const SCHEMA: &'static str = RELEASE_RECORD_SCHEMA;
    pub const FILE_NAME: &'static str = RELEASE_RECORD_FILE_NAME;

    pub fn version() -> SetupResult<String> {
        let raw = option_env!("GAMEBUDDY_RELEASE_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"));
        let candidate = raw.split('+').next().unwrap_or("").trim();
        parse_release_version(Some(candidate))
            .ok_or_else(|| SetupError::new(SetupFailure::Unhandled))
    }

    pub fn write(program_root: &Path) -> SetupResult<()> {
        let version = Self::version()?;
        let path = program_root.join(RELEASE_RECORD_FILE_NAME);
        let record = format!(
            "{{\"schema\":\"{}\",\"version\":\"{}\"}}",
            RELEASE_RECORD_SCHEMA,
            json_escape(&version)
        );
        let temporary = program_root.join(format!(
            "{}.{}.tmp",
            RELEASE_RECORD_FILE_NAME,
            unique_token()
        ));
        let result = (|| -> SetupResult<()> {
            fs::write(&temporary, record).map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            fs::rename(&temporary, &path).map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }

    pub fn parse_record(bytes: &[u8]) -> Option<String> {
        let document = json::parse(bytes)?;
        if !document.is_object() {
            return None;
        }
        if document.get("schema")?.as_str()? != RELEASE_RECORD_SCHEMA {
            return None;
        }
        let version = document.get("version")?.as_str()?;
        parse_release_version(Some(version))
    }

    pub fn read(program_root: &Path) -> Option<String> {
        let bytes = fs::read(program_root.join(RELEASE_RECORD_FILE_NAME)).ok()?;
        Self::parse_record(&bytes)
    }
}

fn json_escape(value: &str) -> String {
    let mut escaped = String::new();
    for character in value.chars() {
        match character {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            other => escaped.push(other),
        }
    }
    escaped
}

#[cfg(test)]
mod tests {
    use super::{
        InstalledGenerationRetention, InstalledReleaseRecord, parse_pointer_document,
        parse_release_version,
    };
    use crate::failure::SetupFailure;
    use crate::layout::{POINTER_SCHEMA, RELEASE_RECORD_SCHEMA};
    use crate::win::test_support::TempDir;
    use std::fs;
    use std::path::Path;

    fn pointer_for(generation: &str) -> Vec<u8> {
        format!(
            "{{\"schema\":\"{}\",\"generation\":\"{}\"}}",
            POINTER_SCHEMA, generation
        )
        .into_bytes()
    }

    #[test]
    fn release_version_parses_and_normalizes_like_release_contract() {
        assert_eq!(
            parse_release_version(Some("1.2.3")),
            Some(String::from("1.2.3"))
        );
        assert_eq!(
            parse_release_version(Some("v1.2.3-rc.72")),
            Some(String::from("1.2.3-rc.72"))
        );
        assert_eq!(
            parse_release_version(Some("1.2.3-rc.1")),
            Some(String::from("1.2.3-rc.1"))
        );
        assert_eq!(
            parse_release_version(Some("001.0002.3")),
            Some(String::from("001.0002.3"))
        );
        for invalid in [
            None,
            Some(""),
            Some("1.2"),
            Some("1.2.3.4"),
            Some("1.2.x"),
            Some("1..3"),
            Some(".1.2"),
            Some("1.2."),
            Some("2147483648.1.1"),
            Some("vv1.2.3"),
            Some("v"),
            Some("1.2.3 "),
        ] {
            assert_eq!(parse_release_version(invalid), None, "value {:?}", invalid);
        }
    }

    #[test]
    fn read_generation_accepts_only_matching_schema_and_nonempty_string() {
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(&pointer_for("g1"))),
            Some(String::from("g1"))
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(&pointer_for(""))),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(
                br#"{"schema":"other","generation":"g1"}"#
            )),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(
                br#"{"schema":"gamebuddy-host-production-current/v2"}"#
            )),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(
                br#"{"schema":"gamebuddy-host-production-current/v2","generation":7}"#
            )),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(br#"["not","object"]"#)),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(b"")),
            None
        );
        assert_eq!(InstalledGenerationRetention::read_generation(None), None);
        assert_eq!(
            InstalledGenerationRetention::read_generation(Some(b"not json")),
            None
        );
        assert_eq!(
            parse_pointer_document(br#"{"schema":"s","generation":"g","extra":true}"#),
            Some(super::PointerDocument {
                schema: String::from("s"),
                generation: String::from("g"),
            })
        );
    }

    #[test]
    fn generation_to_keep_protects_only_unstaged_previous_generation() {
        let staged = vec![String::from("g2"), String::from("g3")];
        assert_eq!(
            InstalledGenerationRetention::generation_to_keep(None, &staged),
            None
        );
        assert_eq!(
            InstalledGenerationRetention::generation_to_keep(Some("g1"), &staged),
            Some(String::from("g1"))
        );
        assert_eq!(
            InstalledGenerationRetention::generation_to_keep(Some("g2"), &staged),
            None
        );
    }

    #[test]
    fn rollback_pointer_written_only_for_different_generation_on_disk() {
        let temp = TempDir::new("retention-rollback");
        let program_root = temp.path().join("Programs").join("GameBuddy");
        let generations = program_root.join("generations");
        fs::create_dir_all(generations.join("g1")).expect("g1");
        fs::create_dir_all(generations.join("g2")).expect("g2");
        let previous = pointer_for("g1");
        let staged = vec![String::from("g2")];

        InstalledGenerationRetention::write_rollback_pointer(
            &program_root,
            Some(&previous),
            Some("g1"),
            &staged,
            &generations,
        )
        .expect("rollback write");
        let rollback = program_root.join("rollback.json");
        assert_eq!(fs::read(&rollback).expect("rollback read"), previous);

        InstalledGenerationRetention::write_rollback_pointer(
            &program_root,
            Some(&previous),
            Some("g2"),
            &staged,
            &generations,
        )
        .expect("same generation clears");
        assert!(!rollback.exists());

        fs::write(&rollback, b"stale").expect("stale rollback");
        InstalledGenerationRetention::write_rollback_pointer(
            &program_root,
            Some(&previous),
            Some("missing"),
            &staged,
            &generations,
        )
        .expect("missing generation clears");
        assert!(!rollback.exists());

        fs::write(&rollback, b"stale").expect("stale rollback");
        InstalledGenerationRetention::write_rollback_pointer(
            &program_root,
            None,
            Some("g1"),
            &staged,
            &generations,
        )
        .expect("no previous pointer clears");
        assert!(!rollback.exists());
    }

    #[test]
    fn release_record_round_trips_and_cleans_temporaries() {
        let temp = TempDir::new("retention-release");
        let program_root = temp.path().join("GameBuddy");
        fs::create_dir_all(&program_root).expect("program root");
        InstalledReleaseRecord::write(&program_root).expect("write record");
        let path = program_root.join("release.json");
        let content = fs::read_to_string(&path).expect("record text");
        assert!(content.starts_with("{\"schema\":\"gamebuddy-release-record/v1\",\"version\":\""));
        let parsed = InstalledReleaseRecord::parse_record(content.as_bytes()).expect("parse");
        assert_eq!(parsed, InstalledReleaseRecord::version().expect("version"));
        assert_eq!(
            InstalledReleaseRecord::read(&program_root),
            Some(parsed.clone())
        );
        assert_eq!(
            InstalledReleaseRecord::SCHEMA,
            "gamebuddy-release-record/v1"
        );
        assert_eq!(InstalledReleaseRecord::FILE_NAME, "release.json");

        InstalledReleaseRecord::write(&program_root).expect("overwrite record");
        assert_eq!(InstalledReleaseRecord::read(&program_root), Some(parsed));
        let entries: Vec<String> = fs::read_dir(&program_root)
            .expect("read dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(entries, vec![String::from("release.json")]);
    }

    #[test]
    fn release_record_parse_rejects_wrong_schema_or_version() {
        assert_eq!(
            InstalledReleaseRecord::parse_record(
                format!(
                    "{{\"schema\":\"{}\",\"version\":\"1.2.3\"}}",
                    RELEASE_RECORD_SCHEMA
                )
                .as_bytes()
            ),
            Some(String::from("1.2.3"))
        );
        for invalid in [
            r#"{"schema":"other","version":"1.2.3"}"#,
            r#"{"schema":"gamebuddy-release-record/v1","version":"bad"}"#,
            r#"{"schema":"gamebuddy-release-record/v1","version":7}"#,
            r#"{"schema":"gamebuddy-release-record/v1"}"#,
            r#"{"version":"1.2.3"}"#,
            r#"["gamebuddy-release-record/v1"]"#,
            "",
        ] {
            assert_eq!(
                InstalledReleaseRecord::parse_record(invalid.as_bytes()),
                None,
                "input {:?}",
                invalid
            );
        }
    }

    #[test]
    fn release_record_write_missing_root_reports_unhandled() {
        let temp = TempDir::new("retention-missing");
        let missing = temp.path().join("does-not-exist");
        assert_eq!(
            InstalledReleaseRecord::write(&missing)
                .unwrap_err()
                .failure(),
            SetupFailure::Unhandled
        );
        assert_eq!(InstalledReleaseRecord::read(Path::new(&missing)), None);
    }
}
