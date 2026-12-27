#[cfg(test)]
pub(crate) use crate::release_manifest::parse_https_url_parts;
#[cfg(test)]
pub(crate) use crate::release_manifest::{
    INSTALLER_FILE_NAME, RELEASE_MANIFEST_SCHEMA, ReleaseManifest,
};
pub(crate) use crate::release_manifest::{
    JsonRootError, top_level_entries, valid_digest, valid_generation,
};
pub(crate) use crate::release_manifest::{
    compare_release_versions, parse_release_manifest, parse_release_version,
};
pub(crate) use crate::sha256::sha256_hex;

use serde_json::Value;
use std::cmp::Ordering;
use std::fs;
#[cfg(test)]
use std::fs::OpenOptions;
#[cfg(test)]
use std::io;
#[cfg(test)]
use std::io::Write;
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const RELEASE_RECORD_SCHEMA: &str = "gamebuddy-release-record/v1";
pub(crate) const RELEASE_RECORD_FILE_NAME: &str = "release.json";
#[cfg(test)]
pub(crate) const STAGING_DIRECTORY_NAME: &str = ".updates";
#[cfg(test)]
pub(crate) const ACTIVE_MARKER_FILE_NAME: &str = ".update-active";
#[cfg(test)]
pub(crate) const ACTIVE_MARKER_SCHEMA: &str = "gamebuddy-update-active/v1";
#[cfg(test)]
pub(crate) const ALLOWED_DOWNLOAD_HOSTS: [&str; 2] =
    ["github.com", "release-assets.githubusercontent.com"];
#[cfg(test)]
pub(crate) const MAX_DOWNLOAD_REDIRECTS: usize = 3;

pub(crate) fn is_reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(crate) fn is_ordinary_directory(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(metadata) => metadata.is_dir() && !is_reparse(&metadata),
        Err(_) => false,
    }
}

pub(crate) fn is_ordinary_file(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(metadata) => !metadata.is_dir() && !is_reparse(&metadata),
        Err(_) => false,
    }
}

pub(crate) fn read_installed_version(program_root: &Path) -> Option<String> {
    if !is_ordinary_directory(program_root) {
        return None;
    }
    let record_path = program_root.join(RELEASE_RECORD_FILE_NAME);
    if !is_ordinary_file(&record_path) {
        return None;
    }
    let bytes = fs::read(&record_path).ok()?;
    let document: Value = serde_json::from_slice(&bytes).ok()?;
    let object = document.as_object()?;
    if object.get("schema").and_then(Value::as_str) != Some(RELEASE_RECORD_SCHEMA) {
        return None;
    }
    parse_release_version(object.get("version").and_then(Value::as_str)?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UpdateVerdict {
    UpToDate,
    Available,
    InstalledVersionUnknown,
    ManifestUnusable,
    SourceUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UpdateCheckResult {
    pub(crate) verdict: UpdateVerdict,
    pub(crate) installed_version: Option<String>,
    pub(crate) available_version: Option<String>,
    pub(crate) download_url: Option<String>,
    pub(crate) reason: Option<String>,
}

fn check_manifest_bytes(installed: &str, manifest_bytes: &[u8]) -> UpdateCheckResult {
    let manifest = match parse_release_manifest(manifest_bytes) {
        Ok(manifest) => manifest,
        Err(reason) => {
            return UpdateCheckResult {
                verdict: UpdateVerdict::ManifestUnusable,
                installed_version: Some(installed.to_owned()),
                available_version: None,
                download_url: None,
                reason: Some(reason.to_owned()),
            };
        }
    };
    if compare_release_versions(installed, &manifest.version) == Ordering::Less {
        UpdateCheckResult {
            verdict: UpdateVerdict::Available,
            installed_version: Some(installed.to_owned()),
            available_version: Some(manifest.version),
            download_url: Some(manifest.download_url),
            reason: None,
        }
    } else {
        UpdateCheckResult {
            verdict: UpdateVerdict::UpToDate,
            installed_version: Some(installed.to_owned()),
            available_version: Some(manifest.version),
            download_url: None,
            reason: None,
        }
    }
}

pub(crate) fn check_local_manifest(
    program_root: &Path,
    manifest_source: &Path,
) -> UpdateCheckResult {
    let Some(installed) = read_installed_version(program_root) else {
        return UpdateCheckResult {
            verdict: UpdateVerdict::InstalledVersionUnknown,
            installed_version: None,
            available_version: None,
            download_url: None,
            reason: None,
        };
    };
    let manifest_bytes = match fs::read(manifest_source) {
        Ok(bytes) => bytes,
        Err(_) => {
            return UpdateCheckResult {
                verdict: UpdateVerdict::SourceUnavailable,
                installed_version: Some(installed),
                available_version: None,
                download_url: None,
                reason: Some("unreachable".to_owned()),
            };
        }
    };
    check_manifest_bytes(&installed, &manifest_bytes)
}

pub(crate) fn inspect_startup_update(
    program_root: &Path,
    operational_root: &Path,
) -> UpdateCheckResult {
    let manifest_source = operational_root.join("release-manifest.json");
    if is_ordinary_file(&manifest_source) {
        return check_local_manifest(program_root, &manifest_source);
    }
    match read_installed_version(program_root) {
        Some(installed) => UpdateCheckResult {
            verdict: UpdateVerdict::SourceUnavailable,
            installed_version: Some(installed),
            available_version: None,
            download_url: None,
            reason: Some("release_manifest_absent".to_owned()),
        },
        None => UpdateCheckResult {
            verdict: UpdateVerdict::InstalledVersionUnknown,
            installed_version: None,
            available_version: None,
            download_url: None,
            reason: None,
        },
    }
}

#[cfg(test)]
pub(crate) fn is_redirect_status(status: u16) -> bool {
    (300..400).contains(&status)
}

#[cfg(test)]
pub(crate) fn allowed_download_host(url: &str) -> bool {
    let Some((host, _)) = parse_https_url_parts(url) else {
        return false;
    };
    ALLOWED_DOWNLOAD_HOSTS
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
}

#[cfg(test)]
pub(crate) fn next_allowed_redirect_url(
    current_url: &str,
    location: Option<&str>,
    hops_used: usize,
) -> Option<String> {
    if !allowed_download_host(current_url) || hops_used >= MAX_DOWNLOAD_REDIRECTS {
        return None;
    }
    let location = location?;
    if location.is_empty() || location.bytes().any(|byte| byte <= 0x20 || byte == 0x7f) {
        return None;
    }
    let next = if location.len() >= 8 && location.as_bytes()[..8].eq_ignore_ascii_case(b"https://")
    {
        location.to_owned()
    } else if location.starts_with("//") {
        format!("https:{location}")
    } else if location.len() >= 7 && location.as_bytes()[..7].eq_ignore_ascii_case(b"http://") {
        location.to_owned()
    } else if location.starts_with('/') {
        let rest = &current_url[8..];
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        format!("https://{}{}", &rest[..authority_end], location)
    } else {
        let rest = &current_url[8..];
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let origin = format!("https://{}", &rest[..authority_end]);
        let path_and_more = &rest[authority_end..];
        let path = path_and_more.split(['?', '#']).next().unwrap_or("/");
        let directory_end = path.rfind('/').map(|index| index + 1).unwrap_or(1);
        format!("{origin}{}{location}", &path[..directory_end])
    };
    if allowed_download_host(&next) {
        Some(next)
    } else {
        None
    }
}

#[cfg(test)]
pub(crate) fn matches_installer(
    body: &[u8],
    expected_bytes: i64,
    expected_sha256: &str,
) -> Result<(), String> {
    if body.len() as i64 != expected_bytes {
        return Err(format!("length:{}!={expected_bytes}", body.len()));
    }
    let digest = sha256_hex(body);
    if digest != expected_sha256 {
        return Err("sha256".to_owned());
    }
    Ok(())
}

static UNIQUE_COUNTER: AtomicU64 = AtomicU64::new(0);

pub(crate) fn unique_token_hex() -> String {
    let counter = UNIQUE_COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos.wrapping_mul(0x9e3779b97f4a7c15)
        ^ ((pid << 32) | counter as u128).wrapping_mul(0xbf58476d1ce4e5b9);
    format!("{:032x}", mixed)
}

#[cfg(test)]
pub(crate) fn active_marker_path(program_root: &Path) -> PathBuf {
    program_root.join(ACTIVE_MARKER_FILE_NAME)
}

#[cfg(test)]
pub(crate) struct ActiveUpdateMarker {
    path: PathBuf,
}

#[cfg(test)]
impl ActiveUpdateMarker {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

#[cfg(test)]
impl Drop for ActiveUpdateMarker {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(test)]
pub(crate) fn acquire_active_update_marker(
    program_root: &Path,
) -> Result<ActiveUpdateMarker, &'static str> {
    let path = active_marker_path(program_root);
    let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            return Err("update_already_active");
        }
        Err(_) => {
            if path.exists() {
                return Err("update_already_active");
            }
            return Err("updater_marker_unwritable");
        }
    };
    let marker = format!(
        "{{\"schema\":\"{ACTIVE_MARKER_SCHEMA}\",\"pid\":{}}}\n",
        std::process::id()
    );
    if file.write_all(marker.as_bytes()).is_err() {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err("updater_marker_unwritable");
    }
    Ok(ActiveUpdateMarker { path })
}

#[cfg(test)]
pub(crate) fn stage_installer(program_root: &Path, body: &[u8]) -> io::Result<PathBuf> {
    let staging_root = program_root.join(STAGING_DIRECTORY_NAME);
    fs::create_dir_all(&staging_root)?;
    if let Ok(entries) = fs::read_dir(&staging_root) {
        for entry in entries.flatten() {
            if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    let attempt = staging_root.join(unique_token_hex());
    fs::create_dir(&attempt)?;
    let temporary = attempt.join(format!("{INSTALLER_FILE_NAME}.{}.tmp", unique_token_hex()));
    let final_path = attempt.join(INSTALLER_FILE_NAME);
    let write_result = (|| -> io::Result<()> {
        fs::write(&temporary, body)?;
        fs::rename(&temporary, &final_path)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    write_result.map(|_| final_path)
}

#[cfg(test)]
fn absolutize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|current| current.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

#[cfg(test)]
pub(crate) fn handoff_result_path(staged_path: &Path) -> Result<PathBuf, &'static str> {
    let absolute = std::path::absolute(staged_path).unwrap_or_else(|_| absolutize(staged_path));
    let attempt = absolute
        .parent()
        .ok_or("the staged installer has no attempt directory")?;
    let staging = attempt
        .parent()
        .ok_or("the staged installer is not inside the staging directory")?;
    let name = staging
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if !name.eq_ignore_ascii_case(STAGING_DIRECTORY_NAME) {
        return Err("the staged installer is not inside the staging directory");
    }
    Ok(staging.join("last-handoff.txt"))
}

#[cfg(test)]
pub(crate) fn write_handoff_result(result_path: &Path, outcome: &str) {
    if let Some(directory) = result_path.parent()
        && !directory.as_os_str().is_empty()
    {
        let _ = fs::create_dir_all(directory);
    }
    let _ = fs::write(result_path, outcome);
}

#[cfg(test)]
pub(crate) fn verify_installer_signature(
    manifest: &ReleaseManifest,
    installer_path: &Path,
) -> Result<(), &'static str> {
    if !manifest.signature_required {
        return Ok(());
    }
    #[cfg(windows)]
    {
        if win_verify_trust(installer_path) {
            Ok(())
        } else {
            Err("signature_required")
        }
    }
    #[cfg(not(windows))]
    {
        let _ = installer_path;
        Err("signature_verification_unavailable")
    }
}

#[cfg(all(test, windows))]
fn win_verify_trust(path: &Path) -> bool {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Security::WinTrust::{
        WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_FILE_INFO,
        WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE, WTD_REVOKE_NONE,
        WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE, WinVerifyTrust,
    };

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: WINTRUST_FILE_INFO is a C struct where all-zero is a valid initialized value.
    let mut file_info: WINTRUST_FILE_INFO = unsafe { std::mem::zeroed() };
    file_info.cbStruct = u32::try_from(size_of::<WINTRUST_FILE_INFO>()).unwrap_or(0);
    file_info.pcwszFilePath = wide.as_ptr();

    // SAFETY: WINTRUST_DATA is a C struct where all-zero is a valid initialized value.
    let mut data: WINTRUST_DATA = unsafe { std::mem::zeroed() };
    data.cbStruct = u32::try_from(size_of::<WINTRUST_DATA>()).unwrap_or(0);
    data.dwUIChoice = WTD_UI_NONE;
    data.fdwRevocationChecks = WTD_REVOKE_NONE;
    data.dwUnionChoice = WTD_CHOICE_FILE;
    data.Anonymous.pFile = &mut file_info;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    data.dwProvFlags = WTD_REVOCATION_CHECK_NONE | WTD_CACHE_ONLY_URL_RETRIEVAL;

    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let hwnd: HWND = std::ptr::null_mut();
    // SAFETY: WinVerifyTrust receives an initialized WINTRUST_DATA pointing to the live wide file path and action GUID.
    let status = unsafe {
        WinVerifyTrust(
            hwnd,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        )
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    // SAFETY: WinVerifyTrust receives the same initialized action and WINTRUST_DATA with state action set to close.
    let _ = unsafe {
        WinVerifyTrust(
            hwnd,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        )
    };
    status == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg(test)]
pub(crate) enum UpdateOutcome {
    Staged,
    NotNewer,
    Unusable,
    DownloadFailed,
    DigestMismatch,
    StagingFailed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg(test)]
pub(crate) struct UpdateInstallResult {
    pub(crate) outcome: UpdateOutcome,
    pub(crate) staged_path: Option<PathBuf>,
    pub(crate) version: Option<String>,
    pub(crate) reason: Option<String>,
}

#[cfg(test)]
fn install_result(
    outcome: UpdateOutcome,
    staged_path: Option<PathBuf>,
    version: Option<String>,
    reason: Option<String>,
) -> UpdateInstallResult {
    UpdateInstallResult {
        outcome,
        staged_path,
        version,
        reason,
    }
}

#[cfg(test)]
pub(crate) fn apply_update<F, H>(
    program_root: &Path,
    manifest_source: &Path,
    download: F,
    handoff: H,
) -> UpdateInstallResult
where
    F: FnOnce(&str) -> Result<Option<Vec<u8>>, String>,
    H: FnOnce(&Path),
{
    let _marker = match acquire_active_update_marker(program_root) {
        Ok(marker) => marker,
        Err(reason) => {
            return install_result(
                UpdateOutcome::StagingFailed,
                None,
                None,
                Some(reason.to_owned()),
            );
        }
    };
    let Some(installed) = read_installed_version(program_root) else {
        return install_result(
            UpdateOutcome::Unusable,
            None,
            None,
            Some("InstalledVersionUnknown".to_owned()),
        );
    };
    let manifest_bytes = match fs::read(manifest_source) {
        Ok(bytes) => bytes,
        Err(_) => {
            return install_result(
                UpdateOutcome::Unusable,
                None,
                None,
                Some("unreachable".to_owned()),
            );
        }
    };
    let manifest = match parse_release_manifest(&manifest_bytes) {
        Ok(manifest) => manifest,
        Err(reason) => {
            return install_result(UpdateOutcome::Unusable, None, None, Some(reason.to_owned()));
        }
    };
    if compare_release_versions(&installed, &manifest.version) != Ordering::Less {
        return install_result(
            UpdateOutcome::NotNewer,
            None,
            Some(manifest.version),
            Some("not_newer".to_owned()),
        );
    }
    let body = match download(&manifest.download_url) {
        Ok(Some(body)) => body,
        Ok(None) => {
            return install_result(
                UpdateOutcome::DownloadFailed,
                None,
                Some(manifest.version),
                Some("unreachable".to_owned()),
            );
        }
        Err(reason) => {
            return install_result(
                UpdateOutcome::DownloadFailed,
                None,
                Some(manifest.version),
                Some(reason),
            );
        }
    };
    if let Err(reason) =
        matches_installer(&body, manifest.installer_bytes, &manifest.installer_sha256)
    {
        return install_result(
            UpdateOutcome::DigestMismatch,
            None,
            Some(manifest.version),
            Some(reason),
        );
    }
    match stage_installer(program_root, &body) {
        Ok(staged) => {
            handoff(&staged);
            install_result(
                UpdateOutcome::Staged,
                Some(staged),
                Some(manifest.version),
                None,
            )
        }
        Err(error) => install_result(
            UpdateOutcome::StagingFailed,
            None,
            Some(manifest.version),
            Some(error.to_string()),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::release_manifest::{manifest_bytes, manifest_value};
    use std::cell::Cell;
    use std::fs;
    use std::path::PathBuf;

    struct ScratchRoot {
        path: PathBuf,
    }

    impl ScratchRoot {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-tauri-update-{name}-{}",
                unique_token_hex()
            ));
            fs::create_dir_all(&path).expect("create scratch root");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }

        fn install_record(&self, version: &str) {
            fs::write(
                self.path.join(RELEASE_RECORD_FILE_NAME),
                format!("{{\"schema\":\"{RELEASE_RECORD_SCHEMA}\",\"version\":\"{version}\"}}"),
            )
            .expect("write release record");
        }

        fn write_manifest(&self, version: &str, body: &[u8]) -> PathBuf {
            let digest = sha256_hex(body);
            let payload_bytes = (body.len() / 2).max(1);
            let mut map = serde_json::Map::new();
            map.insert(
                "schema".to_owned(),
                Value::String(RELEASE_MANIFEST_SCHEMA.to_owned()),
            );
            map.insert("version".to_owned(), Value::String(version.to_owned()));
            map.insert(
                "repository".to_owned(),
                Value::String("zhexulong/gamebuddy".to_owned()),
            );
            map.insert(
                "downloadUrl".to_owned(),
                Value::String(format!(
                    "https://github.com/zhexulong/gamebuddy/releases/download/v{}/GameBuddy.Setup.exe",
                    version.trim_start_matches('v')
                )),
            );
            map.insert(
                "generation".to_owned(),
                Value::String(format!("g-mw6k4d6g-31568-{}", "0".repeat(32))),
            );
            map.insert("inventoryDigest".to_owned(), Value::String("d".repeat(64)));
            map.insert(
                "runtimeAdmissionSha256".to_owned(),
                Value::String("e".repeat(64)),
            );
            map.insert(
                "payload".to_owned(),
                serde_json::json!({"sha256": "b".repeat(64), "bytes": payload_bytes}),
            );
            map.insert(
                "configuration".to_owned(),
                Value::String("Debug".to_owned()),
            );
            map.insert(
                "installer".to_owned(),
                serde_json::json!({
                    "file": INSTALLER_FILE_NAME,
                    "bytes": body.len(),
                    "sha256": digest,
                }),
            );
            map.insert(
                "signature".to_owned(),
                serde_json::json!({"required": false, "scheme": "none", "thumbprint": Value::Null}),
            );
            let path = self.path.join("release-manifest.json");
            fs::write(&path, serde_json::to_vec(&Value::Object(map)).unwrap())
                .expect("write manifest");
            path
        }
    }

    impl Drop for ScratchRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn redirect_policy_pins_hosts_and_caps_hops_at_three() {
        for status in [301_u16, 302, 303, 307, 308] {
            assert!(is_redirect_status(status));
        }
        for status in [200_u16, 404, 500] {
            assert!(!is_redirect_status(status));
        }
        let allowed = [
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe",
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/x?sig=y",
            "https://GitHub.com/path",
        ];
        for url in allowed {
            assert!(allowed_download_host(url), "must allow {url}");
        }
        let refused = [
            "https://example.com/GameBuddy.Setup.exe",
            "http://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe",
            "https://github.com.evil.example/x",
            "https://objects.githubusercontent.com/x",
            "https://github.com:abc/x",
            "not a url",
            "ftp://github.com/x",
        ];
        for url in refused {
            assert!(!allowed_download_host(url), "must refuse {url}");
        }

        let start =
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe";
        let asset =
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/x";
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 0).as_deref(),
            Some(asset)
        );
        assert_eq!(
            next_allowed_redirect_url(
                start,
                Some("/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"),
                0
            )
            .as_deref(),
            Some(
                "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
            )
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 1).as_deref(),
            Some(asset)
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some(asset), 2).as_deref(),
            Some(asset)
        );
        assert_eq!(next_allowed_redirect_url(start, Some(asset), 3), None);
        assert_eq!(
            next_allowed_redirect_url(start, Some("https://example.com/x"), 0),
            None
        );
        assert_eq!(
            next_allowed_redirect_url(start, Some("http://github.com/x"), 0),
            None
        );
        assert_eq!(next_allowed_redirect_url(start, None, 0), None);
        assert_eq!(
            next_allowed_redirect_url("https://example.com/x", Some(asset), 0),
            None
        );
        assert_eq!(MAX_DOWNLOAD_REDIRECTS, 3);
    }

    #[test]
    fn matches_installer_checks_length_before_digest_then_sha256() {
        assert!(
            matches_installer(&[1, 2, 3], 4, "unused")
                .unwrap_err()
                .starts_with("length:")
        );
        assert_eq!(
            matches_installer(&[1, 2, 3, 4], 4, &"a".repeat(64)),
            Err("sha256".to_owned())
        );
        let body = [9_u8, 8, 7];
        let digest = sha256_hex(&body);
        assert_eq!(matches_installer(&body, 3, &digest), Ok(()));
    }

    #[test]
    fn installed_version_reads_only_a_valid_release_record() {
        let root = ScratchRoot::new("installed");
        assert_eq!(read_installed_version(root.path()), None);
        root.install_record("0.1.0");
        assert_eq!(
            read_installed_version(root.path()).as_deref(),
            Some("0.1.0")
        );
        root.install_record("v0.2.0");
        assert_eq!(
            read_installed_version(root.path()).as_deref(),
            Some("0.2.0")
        );
        fs::write(
            root.path().join(RELEASE_RECORD_FILE_NAME),
            "{\"schema\":\"other/v1\",\"version\":\"0.1.0\"}",
        )
        .unwrap();
        assert_eq!(read_installed_version(root.path()), None);
        fs::write(
            root.path().join(RELEASE_RECORD_FILE_NAME),
            format!("{{\"schema\":\"{RELEASE_RECORD_SCHEMA}\",\"version\":\"bad\"}}"),
        )
        .unwrap();
        assert_eq!(read_installed_version(root.path()), None);
    }

    #[test]
    fn update_check_answers_available_up_to_date_and_unusable() {
        let root = ScratchRoot::new("check");
        root.install_record("0.1.0");
        let body = [1_u8, 2, 3, 4];
        let manifest = root.write_manifest("0.2.0", &body);
        let available = check_local_manifest(root.path(), &manifest);
        assert_eq!(available.verdict, UpdateVerdict::Available);
        assert_eq!(available.installed_version.as_deref(), Some("0.1.0"));
        assert_eq!(available.available_version.as_deref(), Some("0.2.0"));
        assert_eq!(
            available.download_url.as_deref(),
            Some(
                "https://github.com/zhexulong/gamebuddy/releases/download/v0.2.0/GameBuddy.Setup.exe"
            )
        );

        root.install_record("0.2.0");
        assert_eq!(
            check_local_manifest(root.path(), &manifest).verdict,
            UpdateVerdict::UpToDate
        );
        root.install_record("0.3.0");
        assert_eq!(
            check_local_manifest(root.path(), &manifest).verdict,
            UpdateVerdict::UpToDate
        );

        root.install_record("0.1.0");
        assert_eq!(
            check_local_manifest(root.path(), &root.path().join("absent.json")).verdict,
            UpdateVerdict::SourceUnavailable
        );
        let broken = root.path().join("broken.json");
        fs::write(&broken, "{}").unwrap();
        let unusable = check_local_manifest(root.path(), &broken);
        assert_eq!(unusable.verdict, UpdateVerdict::ManifestUnusable);
        assert_eq!(unusable.reason.as_deref(), Some("shape_mismatch"));

        let missing_root = ScratchRoot::new("check-missing");
        assert_eq!(
            check_local_manifest(missing_root.path(), &manifest).verdict,
            UpdateVerdict::InstalledVersionUnknown
        );
    }

    #[test]
    fn active_marker_is_create_new_refuses_duplicate_and_is_removed_on_drop() {
        let root = ScratchRoot::new("marker");
        assert_eq!(
            active_marker_path(root.path()),
            root.path().join(".update-active")
        );
        let marker = acquire_active_update_marker(root.path()).expect("acquire marker");
        assert!(marker.path().exists());
        let content = fs::read_to_string(marker.path()).unwrap();
        assert!(content.contains(ACTIVE_MARKER_SCHEMA));
        assert!(content.contains(&format!("\"pid\":{}", std::process::id())));

        assert_eq!(
            acquire_active_update_marker(root.path()).err(),
            Some("update_already_active")
        );
        drop(marker);
        assert!(!root.path().join(".update-active").exists());

        fs::write(root.path().join(".update-active"), "existing\n").unwrap();
        assert_eq!(
            acquire_active_update_marker(root.path()).err(),
            Some("update_already_active")
        );
        assert_eq!(
            fs::read_to_string(root.path().join(".update-active")).unwrap(),
            "existing\n"
        );

        let missing = ScratchRoot::new("marker-missing");
        let missing_root = missing.path().join("does-not-exist");
        assert_eq!(
            acquire_active_update_marker(&missing_root).err(),
            Some("updater_marker_unwritable")
        );
    }

    #[test]
    fn staging_writes_verified_bytes_under_the_installer_name_and_drains_attempts() {
        let root = ScratchRoot::new("stage");
        let first = stage_installer(root.path(), &[5, 5, 5, 5]).expect("stage first");
        assert_eq!(first.file_name().unwrap(), INSTALLER_FILE_NAME);
        assert_eq!(fs::read(&first).unwrap(), vec![5, 5, 5, 5]);
        let attempts: Vec<_> = fs::read_dir(root.path().join(".updates"))
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .collect();
        assert_eq!(attempts.len(), 1);
        let temp_files: Vec<_> = walk_files(root.path())
            .into_iter()
            .filter(|path| path.extension().map(|ext| ext == "tmp").unwrap_or(false))
            .collect();
        assert!(
            temp_files.is_empty(),
            "temporary files left behind: {temp_files:?}"
        );

        let second = stage_installer(root.path(), &[2]).expect("stage second");
        assert_eq!(fs::read(&second).unwrap(), vec![2]);
        let attempt_dirs: Vec<_> = fs::read_dir(root.path().join(".updates"))
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .collect();
        assert_eq!(attempt_dirs.len(), 1);
        assert_ne!(first.parent(), second.parent());
        assert!(!first.exists());

        let occupied = ScratchRoot::new("stage-occupied");
        fs::write(occupied.path().join(".updates"), "occupied").unwrap();
        assert!(stage_installer(occupied.path(), &[1]).is_err());
    }

    fn walk_files(root: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                    files.extend(walk_files(&path));
                } else {
                    files.push(path);
                }
            }
        }
        files
    }

    #[test]
    fn handoff_result_path_lives_beside_the_attempt_inside_updates() {
        let root = ScratchRoot::new("handoff");
        let staged = stage_installer(root.path(), &[1, 2, 3]).expect("stage");
        let result = handoff_result_path(&staged).expect("result path");
        assert_eq!(result.parent().unwrap(), root.path().join(".updates"));
        assert_eq!(result.file_name().unwrap(), "last-handoff.txt");
        assert_ne!(result.parent(), staged.parent());
        assert!(handoff_result_path(&root.path().join(INSTALLER_FILE_NAME)).is_err());

        write_handoff_result(&result, "pending");
        assert_eq!(fs::read_to_string(&result).unwrap(), "pending");
        write_handoff_result(&result, "installed");
        assert_eq!(fs::read_to_string(&result).unwrap(), "installed");
    }

    #[test]
    fn signature_requirement_is_conditional_on_the_manifest_flag() {
        let optional = parse_release_manifest(&manifest_bytes(&manifest_value(&[]))).unwrap();
        assert!(!optional.signature_required);
        assert_eq!(
            verify_installer_signature(
                &optional,
                Path::new("C:\\definitely\\not\\present\\GameBuddy.Setup.exe")
            ),
            Ok(())
        );

        let required = parse_release_manifest(&manifest_bytes(&manifest_value(&[(
            "signature",
            serde_json::json!({"required": true}),
        )])))
        .unwrap();
        assert!(required.signature_required);
        assert!(
            verify_installer_signature(
                &required,
                Path::new("C:\\definitely\\not\\present\\GameBuddy.Setup.exe")
            )
            .is_err()
        );
    }

    #[test]
    fn apply_update_publishes_marker_before_download_stages_and_hands_off() {
        let root = ScratchRoot::new("apply");
        root.install_record("0.1.0");
        let body = vec![7_u8; 6];
        let manifest = root.write_manifest("0.2.0", &body);
        let marker_seen = Cell::new(false);
        let staging_absent = Cell::new(false);
        let handed = Cell::new(None::<PathBuf>);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| {
                marker_seen.set(root.path().join(".update-active").exists());
                staging_absent.set(!root.path().join(".updates").exists());
                Ok(Some(body.clone()))
            },
            |staged| handed.set(Some(staged.to_path_buf())),
        );
        assert_eq!(result.outcome, UpdateOutcome::Staged);
        let staged = result.staged_path.clone().expect("staged path");
        assert_eq!(handed.into_inner().as_deref(), Some(staged.as_path()));
        assert_eq!(fs::read(&staged).unwrap(), body);
        assert_eq!(result.version.as_deref(), Some("0.2.0"));
        assert!(marker_seen.get());
        assert!(staging_absent.get());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_refuses_existing_marker_without_download_or_removing_it() {
        let root = ScratchRoot::new("apply-marker");
        root.install_record("0.1.0");
        let manifest = root.write_manifest("0.2.0", &[1, 2, 3]);
        let marker = root.path().join(".update-active");
        fs::write(&marker, "{\"schema\":\"gamebuddy-update-active/v1\"}\n").unwrap();
        let downloaded = Cell::new(false);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| {
                downloaded.set(true);
                Err("download must not start".to_owned())
            },
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::StagingFailed);
        assert_eq!(result.reason.as_deref(), Some("update_already_active"));
        assert!(!downloaded.get());
        assert!(!handed.get());
        assert!(marker.exists());
    }

    #[test]
    fn apply_update_rejects_mismatch_and_never_stages_or_hands_off() {
        let root = ScratchRoot::new("apply-mismatch");
        root.install_record("0.1.0");
        let manifest = root.write_manifest("0.2.0", &[1, 1, 1]);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| Ok(Some(vec![2, 2, 2])),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::DigestMismatch);
        assert_eq!(result.reason.as_deref(), Some("sha256"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_refuses_non_newer_manifest_and_missing_or_failed_downloads() {
        let root = ScratchRoot::new("apply-newer");
        root.install_record("0.3.0");
        let older = root.write_manifest("0.2.0", &[1]);
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &older,
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::NotNewer);
        assert_eq!(result.reason.as_deref(), Some("not_newer"));
        assert!(!handed.get());
        assert!(!root.path().join(".update-active").exists());

        root.install_record("0.1.0");
        let body = vec![1, 2, 3];
        let manifest = root.write_manifest("0.2.0", &body);
        let none = apply_update(root.path(), &manifest, |_| Ok(None), |_| handed.set(true));
        assert_eq!(none.outcome, UpdateOutcome::DownloadFailed);
        assert_eq!(none.reason.as_deref(), Some("unreachable"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());

        let failed = apply_update(
            root.path(),
            &manifest,
            |_| Err("network unavailable".to_owned()),
            |_| handed.set(true),
        );
        assert_eq!(failed.outcome, UpdateOutcome::DownloadFailed);
        assert_eq!(failed.reason.as_deref(), Some("network unavailable"));
        assert!(!handed.get());
        assert!(!root.path().join(".updates").exists());
        assert!(!root.path().join(".update-active").exists());
    }

    #[test]
    fn apply_update_reports_staging_and_unusable_failures_and_cleans_marker() {
        let root = ScratchRoot::new("apply-staging");
        root.install_record("0.1.0");
        let body = vec![1, 2, 3];
        let manifest = root.write_manifest("0.2.0", &body);
        fs::write(root.path().join(".updates"), "occupied").unwrap();
        let handed = Cell::new(false);
        let result = apply_update(
            root.path(),
            &manifest,
            |_| Ok(Some(body.clone())),
            |_| handed.set(true),
        );
        assert_eq!(result.outcome, UpdateOutcome::StagingFailed);
        assert!(!handed.get());
        assert!(!root.path().join(".update-active").exists());

        let other = ScratchRoot::new("apply-unusable");
        other.install_record("0.1.0");
        let missing = apply_update(
            other.path(),
            &other.path().join("absent.json"),
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(missing.outcome, UpdateOutcome::Unusable);
        assert_eq!(missing.reason.as_deref(), Some("unreachable"));
        assert!(!handed.get());
        assert!(!other.path().join(".updates").exists());
        assert!(!other.path().join(".update-active").exists());

        let unknown = ScratchRoot::new("apply-unknown");
        let unusable = apply_update(
            unknown.path(),
            &manifest,
            |_| Ok(Some(vec![1])),
            |_| handed.set(true),
        );
        assert_eq!(unusable.outcome, UpdateOutcome::Unusable);
        assert_eq!(unusable.reason.as_deref(), Some("InstalledVersionUnknown"));
        assert!(!unknown.path().join(".update-active").exists());
    }
}
