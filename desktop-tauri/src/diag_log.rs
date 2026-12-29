use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

pub(crate) const LOG_FILE_NAME: &str = "desktop.log";
pub(crate) const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MAX_LOG_FILES: usize = 3;
pub(crate) const MAX_DETAIL_BYTES: usize = 512;

static LOG_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

#[derive(Serialize)]
struct LogRecord {
    ts_unix_ms: u64,
    level: String,
    component: String,
    code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

pub(crate) fn init(operational_root: impl AsRef<Path>) {
    let logs_dir = operational_root.as_ref().join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let slot = LOG_DIR.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(logs_dir);
    }
}

pub(crate) fn log_event(level: &str, component: &str, code: &str, detail: Option<&str>) {
    let Some(slot) = LOG_DIR.get() else {
        return;
    };
    let Ok(guard) = slot.lock() else {
        return;
    };
    let Some(logs_dir) = guard.as_deref() else {
        return;
    };
    write_event(logs_dir, MAX_LOG_BYTES, level, component, code, detail);
}

pub(crate) fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|location| {
                format!(
                    "{}:{}:{}",
                    location.file(),
                    location.line(),
                    location.column()
                )
            })
            .unwrap_or_else(|| "unknown".to_owned());
        let message = panic_message(info.payload());
        log_event(
            "error",
            "panic",
            "panic",
            Some(&format!("{location} {message}")),
        );
        previous(info);
    }));
}

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(message) = payload.downcast_ref::<&str>() {
        (*message).to_owned()
    } else if let Some(message) = payload.downcast_ref::<String>() {
        message.clone()
    } else {
        "non-string panic payload".to_owned()
    }
}

fn write_event(
    logs_dir: &Path,
    max_bytes: u64,
    level: &str,
    component: &str,
    code: &str,
    detail: Option<&str>,
) {
    let record = LogRecord {
        ts_unix_ms: unix_ms_now(),
        level: single_line(level),
        component: single_line(component),
        code: single_line(code),
        detail: detail.map(sanitize_detail),
    };
    let Ok(serialized) = serde_json::to_string(&record) else {
        return;
    };
    let mut line = serialized;
    line.push('\n');
    append_line(logs_dir, max_bytes, line.as_bytes());
}

fn sanitize_detail(detail: &str) -> String {
    truncate_utf8(
        &single_line(&crate::runtime_supervisor::redact(detail)),
        MAX_DETAIL_BYTES,
    )
}

fn single_line(text: &str) -> String {
    let mut cleaned = String::with_capacity(text.len());
    for character in text.chars() {
        if character == '\r' || character == '\n' || character == '\t' {
            cleaned.push(' ');
        } else if !character.is_control() {
            cleaned.push(character);
        }
    }
    cleaned
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn append_line(logs_dir: &Path, max_bytes: u64, line: &[u8]) {
    if fs::create_dir_all(logs_dir).is_err() {
        return;
    }
    let log_path = logs_dir.join(LOG_FILE_NAME);
    let current_len = fs::metadata(&log_path).map(|meta| meta.len()).unwrap_or(0);
    let line_len = u64::try_from(line.len()).unwrap_or(u64::MAX);
    if current_len > 0 && current_len.saturating_add(line_len) > max_bytes {
        rotate(logs_dir, &log_path);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = file.write_all(line);
    }
}

fn rotate(logs_dir: &Path, log_path: &Path) {
    for index in (1..MAX_LOG_FILES).rev() {
        let destination = logs_dir.join(format!("{LOG_FILE_NAME}.{index}"));
        let source = if index == 1 {
            log_path.to_path_buf()
        } else {
            logs_dir.join(format!("{LOG_FILE_NAME}.{}", index - 1))
        };
        if index == MAX_LOG_FILES - 1 {
            let _ = fs::remove_file(&destination);
        }
        if fs::rename(&source, &destination).is_err() {
            let _ = fs::remove_file(&destination);
            let _ = fs::rename(&source, &destination);
        }
    }
}

fn unix_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "gamebuddy-diag-log-{name}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn write_event_redacts_detail_and_emits_single_line_jsonl() {
        let dir = scratch_dir("redact");
        let groq_key = "gsk_4f9a2b1c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a";
        let detail = format!(
            "Authorization: Bearer abcdefghijklmnop1234567890\nprovider key {groq_key}\n{}",
            "x".repeat(2_000)
        );
        write_event(
            &dir,
            MAX_LOG_BYTES,
            "warn",
            "voice_gateway",
            "stderr",
            Some(&detail),
        );
        let content = fs::read_to_string(dir.join(LOG_FILE_NAME)).unwrap();
        assert_eq!(content.lines().count(), 1);
        assert!(!content.contains("abcdefghijklmnop1234567890"));
        assert!(!content.contains(groq_key));
        let value: serde_json::Value = serde_json::from_str(content.trim_end()).unwrap();
        assert_eq!(value["level"], "warn");
        assert_eq!(value["component"], "voice_gateway");
        assert_eq!(value["code"], "stderr");
        assert!(value["detail"].as_str().unwrap().len() <= MAX_DETAIL_BYTES);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_event_rotates_and_keeps_at_most_three_bounded_files() {
        let dir = scratch_dir("rotate");
        let max_bytes = 256;
        for index in 0..100 {
            write_event(
                &dir,
                max_bytes,
                "info",
                "test",
                "tick",
                Some(&format!("event={index} {}", "a".repeat(64))),
            );
        }
        let mut names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["desktop.log", "desktop.log.1", "desktop.log.2"]);
        for name in &names {
            let len = fs::metadata(dir.join(name)).unwrap().len();
            assert!(len <= max_bytes, "{name} length {len} exceeds {max_bytes}");
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
