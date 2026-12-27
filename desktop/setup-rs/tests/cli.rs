#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "gb-setup-cli-{}-{}-{}",
            std::process::id(),
            tag,
            unique
        ));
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

fn binary() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_gamebuddy-setup"))
}

fn run_binary(program: &Path, args: &[OsString]) -> Output {
    Command::new(program)
        .args(args)
        .output()
        .expect("spawn gamebuddy-setup")
}

fn run(args: &[OsString]) -> Output {
    run_binary(&binary(), args)
}

fn os_args(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

fn assert_clean_failure(output: &Output, expected_code: &str, expected_extra_lines: usize) {
    assert_eq!(
        output.status.code(),
        Some(1),
        "expected exit 1, stderr={:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stdout.is_empty(),
        "stdout must be clean on failure: {:?}",
        String::from_utf8_lossy(&output.stdout)
    );
    let stderr = String::from_utf8(output.stderr.clone()).expect("stderr utf8");
    let lines: Vec<&str> = stderr.lines().collect();
    assert_eq!(
        lines.len(),
        1 + expected_extra_lines,
        "stderr shape: {:?}",
        stderr
    );
    assert_eq!(lines[0], expected_code);
    assert!(!stderr.contains("panicked"));
    assert!(!stderr.contains("stack backtrace"));
    assert!(!stderr.contains("src\\"));
    assert!(!stderr.contains("src/"));
    assert!(!stderr.contains(".rs:"));
    assert!(!stderr.contains("HKEY_"));
    assert!(!stderr.contains("C:\\"));
    assert!(!stderr.contains("\\\\"));
}

#[test]
fn invalid_arguments_exit_one_with_bounded_usage_code_and_clean_output() {
    for case in [
        vec!["bogus"],
        vec!["--purge"],
        vec!["install", "--purge"],
        vec!["install", "uninstall"],
        vec!["--uninstall", "--uninstall"],
        vec!["--local-application-data"],
        vec!["--version"],
        vec!["--payload"],
        vec!["--unknown"],
    ] {
        let output = run(&os_args(&case));
        assert_clean_failure(&output, "installer_usage_invalid", 0);
    }
}

#[test]
fn relative_local_application_data_fails_program_root_unavailable_without_writing() {
    let temp = TempDir::new("relative");
    let relative = format!(
        "relative\\{}",
        temp.path().file_name().unwrap().to_string_lossy()
    );
    let output = run(&os_args(&[
        "install",
        "--local-application-data",
        &relative,
    ]));
    assert_clean_failure(&output, "installer_program_root_unavailable", 0);
    assert!(
        fs::read_dir(temp.path())
            .expect("read temp")
            .next()
            .is_none()
    );
}

#[test]
fn missing_explicit_payload_fails_cleanly_without_creating_files() {
    let temp = TempDir::new("missing-payload");
    let local = temp.path().join("Local");
    let missing = temp.path().join("missing.zip");
    let args = os_args(&[
        "install",
        "--local-application-data",
        &local.to_string_lossy(),
        "--payload",
        &missing.to_string_lossy(),
    ]);
    let output = run(&args);
    assert_clean_failure(&output, "installer_payload_unavailable", 0);
    assert!(!local.exists());
}

#[test]
fn missing_payload_without_explicit_path_resolves_to_payload_unavailable() {
    let temp = TempDir::new("isolated");
    let isolated_dir = temp.path().join("isolated");
    fs::create_dir_all(&isolated_dir).expect("isolated dir");
    let copied_binary = isolated_dir.join("gamebuddy-setup.exe");
    fs::copy(binary(), &copied_binary).expect("copy binary");
    let local = temp.path().join("Local");
    let args = os_args(&[
        "install",
        "--local-application-data",
        &local.to_string_lossy(),
    ]);
    let output = run_binary(&copied_binary, &args);
    assert_clean_failure(&output, "installer_payload_unavailable", 0);
    assert!(!local.exists());
}

#[test]
fn update_active_marker_refuses_install_before_payload_or_first_write() {
    let temp = TempDir::new("update-active");
    let local = temp.path().join("Local");
    let program_root = local.join("Programs").join("GameBuddy");
    fs::create_dir_all(&program_root).expect("program root");
    let marker = program_root.join(".update-active");
    fs::write(&marker, b"active").expect("active marker");
    let args = os_args(&[
        "install",
        "--local-application-data",
        &local.to_string_lossy(),
    ]);
    let output = run(&args);
    assert_clean_failure(&output, "installer_product_running", 1);
    let stderr = String::from_utf8(output.stderr).expect("stderr");
    let detail = stderr.lines().nth(1).expect("detail line");
    assert!(detail.contains("Close GameBuddy"));
    assert!(detail.contains("Nothing was changed."));
    assert_eq!(fs::read(&marker).expect("marker unchanged"), b"active");
    assert!(!program_root.join("current.json").exists());
    assert!(!program_root.join("release.json").exists());
    assert!(!program_root.join("uninstall").exists());
    assert!(!local.join("GameBuddy").exists());
}
