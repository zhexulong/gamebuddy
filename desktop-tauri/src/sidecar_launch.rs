use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::StartupPlan;
use crate::bootstrap::{self, BootstrapClient, BootstrapSession};
use crate::companion_switch;
use crate::handoff;
use crate::instance::{
    self, DISCOVERY_PROTOCOL_VERSION, DiscoveryContext, DiscoveryRecord, DiscoveryRejection,
};
use crate::job::{JobChild, JobObject};
use crate::layout::{self, RootLayout};
use crate::rollback;
use crate::rollback::{CURRENT_POINTER_FILE_NAME, HOST_POINTER_SCHEMA};
use crate::runtime_supervisor::{
    self, BootstrapExpectation, BootstrapFrameKind, HostBootstrapResult,
};
use crate::sha256::sha256_hex;
use crate::update::{
    JsonRootError, is_ordinary_directory, is_ordinary_file, is_reparse, top_level_entries,
    valid_digest, valid_generation,
};
use crate::voice_supervisor;

pub(crate) const HOST_DISCOVERY_FILE_NAME: &str = "host-discovery.json";
pub(crate) const DEPLOYMENT_MANIFEST_FILE_NAME: &str = "deployment-manifest.json";
pub(crate) const HOST_RUNTIME_ADMISSION_FILE_NAME: &str = "host-runtime-admission.json";
pub(crate) const HOST_RUNTIME_ADMISSION_SCHEMA: &str = "host-runtime-admission/v1";
pub(crate) const HOST_RUNTIME_CLOSURE_SCHEMA: &str = "host-bundled-runtime-closure/v1";
pub(crate) const HOST_RUNTIME_RELATIVE_PATH: &str = "runtime/node.exe";
pub(crate) const HOST_BOOTSTRAP_RELATIVE_PATH: &str =
    "bootstrap/entry/desktop-host-entry.internal.js";
pub(crate) const HOST_RUNTIME_VERSION: &str = "v24.20.0";
pub(crate) const HOST_RUNTIME_PLATFORM: &str = "win32";
pub(crate) const HOST_RUNTIME_ARCH: &str = "x64";
pub(crate) const HOST_SURFACE: &str = "composed-reference-game";
pub(crate) const HOST_EMBEDDED_RUNTIME: &str = "1";
pub(crate) const DEV_BROWSER_HOOK_ENABLE_ENV: &str = "GAMEBUDDY_DEV_BROWSER_HOOK";
pub(crate) const DEV_BROWSER_HOOK_COMMAND_ENV: &str = "GAMEBUDDY_DESKTOP_BROWSER_COMMAND";
pub(crate) const DEV_BROWSER_HOOK_ENABLE_VALUE: &str = "1";
pub(crate) const DEV_BROWSER_UNAVAILABLE_CATEGORY: &str = "presentation_dev_browser_unavailable";

pub(crate) const REQUIRED_HOST_ENVIRONMENT: [&str; 7] = [
    "PATH",
    "WINDIR",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "LOCALAPPDATA",
];
pub(crate) const OPTIONAL_HOST_ENVIRONMENT: [&str; 4] =
    ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "CPA_OAI_API_KEY"];

pub(crate) const DEFAULT_BOOTSTRAP_SILENCE_TIMEOUT: Duration = Duration::from_secs(300);
pub(crate) const DEFAULT_BOOTSTRAP_CEILING: Duration = Duration::from_secs(600);
pub(crate) const DEFAULT_PRESENTATION_HANDOFF_WAIT: Duration = Duration::from_secs(30);
pub(crate) const BOOTSTRAP_POLL_INTERVAL: Duration = Duration::from_millis(5);
pub(crate) const STDERR_CAPTURE_LIMIT_BYTES: usize = 64 * 1024;

pub(crate) const NOT_INSTALLED_HEADING: &str = "GameBuddy 本地服务尚未安装";
pub(crate) const NOT_INSTALLED_LEAD: &str = "这台电脑上还没有完整安装 GameBuddy 的本地服务。请先运行 GameBuddy 安装程序，然后再重新打开应用。";
pub(crate) const INVALID_INSTALL_HEADING: &str = "GameBuddy 本地服务安装信息异常";
pub(crate) const INVALID_INSTALL_LEAD: &str = "GameBuddy 本地服务的安装记录无法通过校验。应用已停止启动以保护你的数据，请重新安装或修复 GameBuddy。";
pub(crate) const ALREADY_RUNNING_HEADING: &str = "GameBuddy 已经在运行";
pub(crate) const ALREADY_RUNNING_LEAD: &str = "这台电脑上已经有一个 GameBuddy 实例正在运行，但当前无法直接接管它的界面。请到屏幕右下角的托盘图标处右键点击 GameBuddy，并选择“退出”，然后再重新打开 GameBuddy。";
pub(crate) const LAUNCH_FAILED_HEADING: &str = "GameBuddy 本地服务启动失败";
pub(crate) const LAUNCH_FAILED_LEAD: &str = "GameBuddy 的本地服务没有能完成启动。应用已停止本次启动并清理了子进程，请重新打开 GameBuddy 重试；如果问题持续出现，请点开下方“查看技术详情”并复制诊断信息发给支持人员。";

const POINTER_KEYS: [&str; 4] = [
    "schema",
    "generation",
    "inventoryDigest",
    "runtimeAdmissionSha256",
];
const ADMISSION_KEYS: [&str; 11] = [
    "schema",
    "inventoryDigest",
    "generation",
    "runtimePath",
    "runtimeSha256",
    "bootstrapPath",
    "bootstrapSha256",
    "runtimeVersion",
    "runtimePlatform",
    "runtimeArch",
    "runtimeClosure",
];
const CLOSURE_KEYS: [&str; 2] = ["schema", "files"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LaunchTimeouts {
    pub(crate) silence_timeout: Duration,
    pub(crate) ceiling_timeout: Duration,
    pub(crate) handoff_timeout: Duration,
}

impl Default for LaunchTimeouts {
    fn default() -> Self {
        Self {
            silence_timeout: DEFAULT_BOOTSTRAP_SILENCE_TIMEOUT,
            ceiling_timeout: DEFAULT_BOOTSTRAP_CEILING,
            handoff_timeout: DEFAULT_PRESENTATION_HANDOFF_WAIT,
        }
    }
}

#[cfg(windows)]
pub(crate) struct HostStdin {
    _handle: windows_runtime::OwnedHandle,
}

#[cfg(not(windows))]
pub(crate) struct HostStdin;

pub(crate) struct SidecarProcess {
    pub(crate) job: JobObject,
    pub(crate) child: Option<JobChild>,
    pub(crate) host_stdin: Option<HostStdin>,
    pub(crate) voice_gateway: Option<voice_supervisor::VoiceGatewaySupervisor>,
    pub(crate) shutdown_deadlines: Option<(i64, i64)>,
}

pub(crate) struct StartupRequest<'a> {
    pub(crate) program_root: Option<&'a str>,
    pub(crate) local_application_data: Option<&'a str>,
    pub(crate) discovery_path: Option<&'a Path>,
    pub(crate) registration_error: Option<&'a str>,
    pub(crate) now_unix_ms: u64,
    pub(crate) environment: &'a dyn Fn(&str) -> Option<String>,
    pub(crate) process_matches: &'a dyn Fn(u32, u64) -> bool,
    pub(crate) timeouts: LaunchTimeouts,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InstalledGeneration {
    pub(crate) generation: String,
    pub(crate) inventory_digest: String,
    pub(crate) runtime_admission_sha256: String,
    pub(crate) generation_root: PathBuf,
    pub(crate) runtime_path: PathBuf,
    pub(crate) bootstrap_entry_path: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveHostStatus {
    Absent,
    Stale,
    Invalid,
    Active,
}

struct InstalledPointer {
    generation: String,
    inventory_digest: String,
    runtime_admission_sha256: String,
}

#[derive(Debug)]
struct FailureNotice {
    heading: &'static str,
    lead: &'static str,
    rows: Vec<(&'static str, String)>,
}

impl FailureNotice {
    fn new(heading: &'static str, lead: &'static str) -> Self {
        Self {
            heading,
            lead,
            rows: Vec::new(),
        }
    }

    fn row(mut self, label: &'static str, value: impl Into<String>) -> Self {
        self.rows.push((label, value.into()));
        self
    }

    fn into_html(self) -> String {
        bootstrap::render_error_page(self.heading, self.lead, &self.rows)
    }
}

fn path_text(path: &Path) -> String {
    path.display().to_string()
}

fn not_installed_notice(
    code: &str,
    reason: impl Into<String>,
    program_root: Option<&Path>,
    current_pointer: Option<&Path>,
) -> FailureNotice {
    let mut notice = FailureNotice::new(NOT_INSTALLED_HEADING, NOT_INSTALLED_LEAD)
        .row("错误代码", code.to_owned())
        .row("原因", reason.into());
    if let Some(root) = program_root {
        notice = notice.row("安装位置", path_text(root));
    }
    if let Some(pointer) = current_pointer {
        notice = notice.row("current.json", path_text(pointer));
    }
    notice
}

fn invalid_install_notice(
    code: &str,
    reason: impl Into<String>,
    program_root: &Path,
    current_pointer: &Path,
) -> FailureNotice {
    FailureNotice::new(INVALID_INSTALL_HEADING, INVALID_INSTALL_LEAD)
        .row("错误代码", code.to_owned())
        .row("原因", reason.into())
        .row("安装位置", path_text(program_root))
        .row("current.json", path_text(current_pointer))
}

fn missing_registration_notice(
    reason: Option<&str>,
    local_application_data: Option<&str>,
) -> FailureNotice {
    let mut notice = FailureNotice::new(NOT_INSTALLED_HEADING, NOT_INSTALLED_LEAD)
        .row("错误代码", "root_registration_unavailable")
        .row("注册位置", layout::ROOT_REGISTRATION_SUBKEY)
        .row(
            "原因",
            reason
                .unwrap_or("root registration is unavailable")
                .to_owned(),
        );
    if let Some(local) = local_application_data {
        notice = notice.row("本地数据目录", local.to_owned());
    }
    notice
}

fn already_running_notice(record: &DiscoveryRecord) -> FailureNotice {
    FailureNotice::new(ALREADY_RUNNING_HEADING, ALREADY_RUNNING_LEAD)
        .row("错误代码", "host_already_running")
        .row("进程号", record.pid.to_string())
        .row("端口", record.port.to_string())
        .row("数据根", path_text(&record.root))
        .row("协议版本", record.protocol_version.to_string())
}

fn launch_failure_notice(
    code: &str,
    phase: &str,
    detail: impl Into<String>,
    last_stage: Option<&str>,
    generation: &InstalledGeneration,
    stderr: Option<&str>,
) -> FailureNotice {
    let mut notice = FailureNotice::new(LAUNCH_FAILED_HEADING, LAUNCH_FAILED_LEAD)
        .row("错误代码", code.to_owned())
        .row("失败阶段", phase.to_owned())
        .row("原因", detail.into())
        .row("服务程序", path_text(&generation.runtime_path))
        .row("服务入口", path_text(&generation.bootstrap_entry_path))
        .row("版本", generation.generation.clone());
    if let Some(stage) = last_stage {
        notice = notice.row("最后阶段", stage.to_owned());
    }
    if let Some(stderr) = stderr {
        notice = notice.row("本地服务 stderr", stderr.to_owned());
    }
    notice
}

fn unix_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub(crate) fn dev_browser_hook_enabled(environment: &dyn Fn(&str) -> Option<String>) -> bool {
    environment(DEV_BROWSER_HOOK_ENABLE_ENV).as_deref() == Some(DEV_BROWSER_HOOK_ENABLE_VALUE)
}

pub(crate) fn dev_browser_hook_command(
    environment: &dyn Fn(&str) -> Option<String>,
) -> Option<Option<String>> {
    if !dev_browser_hook_enabled(environment) {
        return None;
    }
    let command = environment(DEV_BROWSER_HOOK_COMMAND_ENV)
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    Some(command)
}

fn invoke_dev_browser_hook(command: Option<&str>, entry: &str) -> bool {
    let Some(command) = command else {
        return false;
    };
    let mut process = std::process::Command::new(command);
    process
        .arg(entry)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        process.creation_flags(CREATE_NO_WINDOW);
    }
    process.spawn().is_ok()
}

#[cfg(windows)]
pub(crate) fn plan_no_arg_startup(slot: &mut Option<SidecarProcess>) -> StartupPlan {
    let registration = layout::read_current_user_root_registration();
    let registration_error = match &registration {
        Ok(record) if record.schema() == layout::ROOT_REGISTRATION_SCHEMA => None,
        Ok(_) => Some("root registration schema is unsupported".to_owned()),
        Err(error) => Some(error.to_string()),
    };
    let program_root = if registration_error.is_none() {
        registration
            .as_ref()
            .ok()
            .map(|record| record.program_root().to_owned())
    } else {
        None
    };
    let local_application_data = std::env::var("LOCALAPPDATA").ok();
    let environment = |name: &str| std::env::var(name).ok();
    let process_matches = windows_process_matches;
    let request = StartupRequest {
        program_root: program_root.as_deref(),
        local_application_data: local_application_data.as_deref(),
        discovery_path: None,
        registration_error: registration_error.as_deref(),
        now_unix_ms: unix_ms_now(),
        environment: &environment,
        process_matches: &process_matches,
        timeouts: LaunchTimeouts::default(),
    };
    plan_startup(&request, slot)
}

#[cfg(not(windows))]
pub(crate) fn plan_no_arg_startup(_slot: &mut Option<SidecarProcess>) -> StartupPlan {
    StartupPlan::ErrorHtml(
        launch_failure_notice(
            "host_runtime_unavailable",
            "spawn",
            "installed Host sidecar launch is only supported on Windows",
            None,
            &InstalledGeneration {
                generation: "g-unavailable-0-00000000000000000000000000000000".to_owned(),
                inventory_digest: "0".repeat(64),
                runtime_admission_sha256: "0".repeat(64),
                generation_root: PathBuf::new(),
                runtime_path: PathBuf::new(),
                bootstrap_entry_path: PathBuf::new(),
            },
            None,
        )
        .into_html(),
    )
}

pub(crate) fn plan_startup(
    request: &StartupRequest<'_>,
    slot: &mut Option<SidecarProcess>,
) -> StartupPlan {
    let Some(program_root) = request.program_root else {
        return StartupPlan::ErrorHtml(
            missing_registration_notice(request.registration_error, request.local_application_data)
                .into_html(),
        );
    };
    let layout = match locate_layout(program_root, request.local_application_data) {
        Ok(layout) => layout,
        Err(notice) => return StartupPlan::ErrorHtml(notice.into_html()),
    };
    let generation = match resolve_installed_generation(&layout) {
        Ok(generation) => generation,
        Err(notice) => return StartupPlan::ErrorHtml(notice.into_html()),
    };
    match rollback::verify_startup_pointer_health(layout.program_root()) {
        Ok(health) => {
            if health.rollback_target != rollback::RollbackTargetHealth::Healthy
                && health.rollback_target != rollback::RollbackTargetHealth::Absent
            {
                eprintln!(
                    "{{\"event\":\"startup_rollback_pointer_health\",\"rollbackTarget\":\"invalid\",\"recoveredJournal\":{}}}",
                    health.recovered_journal
                );
            }
        }
        Err(result) => {
            return StartupPlan::ErrorHtml(
                FailureNotice::new(INVALID_INSTALL_HEADING, INVALID_INSTALL_LEAD)
                    .row("错误代码", "host_rollback_pointer_unhealthy")
                    .row(
                        "原因",
                        format!("startup rollback pointer verification failed: {result:?}"),
                    )
                    .row("安装位置", path_text(layout.program_root()))
                    .into_html(),
            );
        }
    }
    let update_check =
        crate::update::inspect_startup_update(layout.program_root(), layout.operational_root());
    let update_verdict = match update_check.verdict {
        crate::update::UpdateVerdict::UpToDate => "up_to_date",
        crate::update::UpdateVerdict::Available => "available",
        crate::update::UpdateVerdict::InstalledVersionUnknown => "installed_version_unknown",
        crate::update::UpdateVerdict::ManifestUnusable => "manifest_unusable",
        crate::update::UpdateVerdict::SourceUnavailable => "source_unavailable",
    };
    eprintln!("{{\"event\":\"startup_update_inspection\",\"verdict\":\"{update_verdict}\"}}");
    match companion_switch::preflight_before_sidecar_spawn(
        layout.data_root(),
        layout.operational_root(),
        request.now_unix_ms.min(i64::MAX as u64) as i64,
        Duration::from_secs(5),
    ) {
        Ok(outcome) => {
            if outcome.status == companion_switch::CompanionSwitchStatus::Refused {
                let _ = companion_switch::write_companion_switch_verdict(
                    layout.operational_root(),
                    &outcome,
                    request.now_unix_ms.min(i64::MAX as u64) as i64,
                );
            }
        }
        Err(error) => {
            return StartupPlan::ErrorHtml(
                FailureNotice::new(INVALID_INSTALL_HEADING, INVALID_INSTALL_LEAD)
                    .row("错误代码", "companion_switch_unavailable")
                    .row(
                        "原因",
                        format!("companion switch preflight failed: {error:?}"),
                    )
                    .row("安装位置", path_text(layout.program_root()))
                    .into_html(),
            );
        }
    }
    if let Err(error) = companion_switch::establish_deployment_identity(
        layout.data_root(),
        layout.operational_root(),
    ) {
        return StartupPlan::ErrorHtml(
            FailureNotice::new(INVALID_INSTALL_HEADING, INVALID_INSTALL_LEAD)
                .row("错误代码", error.code())
                .row("原因", error.detail())
                .row("安装位置", path_text(layout.program_root()))
                .into_html(),
        );
    }
    let Some(local_application_data) = request.local_application_data else {
        return StartupPlan::ErrorHtml(
            FailureNotice::new(NOT_INSTALLED_HEADING, NOT_INSTALLED_LEAD)
                .row("错误代码", "local_application_data_unavailable")
                .row("原因", "LocalApplicationData is unavailable")
                .into_html(),
        );
    };
    let discovery_path = request
        .discovery_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| layout.operational_root().join(HOST_DISCOVERY_FILE_NAME));
    if inspect_live_host(
        &layout,
        Path::new(local_application_data),
        &generation.runtime_path,
        &discovery_path,
        request.now_unix_ms,
        request.process_matches,
    ) == LiveHostStatus::Active
        && let Ok(record) = read_validated_live_record(
            &layout,
            Path::new(local_application_data),
            &generation.runtime_path,
            &discovery_path,
            request.now_unix_ms,
        )
    {
        return StartupPlan::ErrorHtml(already_running_notice(&record).into_html());
    }
    spawn_installed_host(&layout, &generation, request, slot)
}

fn locate_layout(
    program_root: &str,
    local_application_data: Option<&str>,
) -> Result<RootLayout, FailureNotice> {
    let Some(local) = local_application_data else {
        return Err(
            FailureNotice::new(NOT_INSTALLED_HEADING, NOT_INSTALLED_LEAD)
                .row("错误代码", "local_application_data_unavailable")
                .row("原因", "LocalApplicationData is unavailable"),
        );
    };
    let mut values = BTreeMap::new();
    values.insert(
        layout::ROOT_REGISTRATION_SCHEMA_VALUE.to_owned(),
        layout::RegistrationValue::string(layout::ROOT_REGISTRATION_SCHEMA),
    );
    values.insert(
        layout::ROOT_REGISTRATION_PROGRAM_ROOT_VALUE.to_owned(),
        layout::RegistrationValue::string(program_root),
    );
    let registration = layout::parse_registration_values(&values).map_err(|error| {
        not_installed_notice(
            "root_registration_invalid",
            error.to_string(),
            Some(Path::new(program_root)),
            None,
        )
        .row("本地数据目录", local.to_owned())
    })?;
    layout::provision_mutable_roots(&registration, local).map_err(|error| {
        not_installed_notice(
            "mutable_roots_unavailable",
            error.to_string(),
            Some(Path::new(program_root)),
            None,
        )
        .row("本地数据目录", local.to_owned())
    })?;
    let layout = layout::derive(&registration, local).map_err(|error| {
        not_installed_notice(
            "root_layout_unavailable",
            error.to_string(),
            Some(Path::new(program_root)),
            Some(&Path::new(program_root).join(CURRENT_POINTER_FILE_NAME)),
        )
        .row("本地数据目录", local.to_owned())
    })?;
    layout::validate_on_disk(&layout, local).map_err(|error| {
        not_installed_notice(
            "root_layout_unavailable",
            error.to_string(),
            Some(Path::new(program_root)),
            Some(&Path::new(program_root).join(CURRENT_POINTER_FILE_NAME)),
        )
        .row("本地数据目录", local.to_owned())
    })?;
    Ok(layout)
}

fn exact_keys(entries: &[(String, Value)], expected: &[&str]) -> bool {
    entries.len() == expected.len()
        && expected
            .iter()
            .all(|key| entries.iter().filter(|(name, _)| name == key).count() == 1)
}

fn field<'a>(entries: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
}

fn parse_installed_pointer(bytes: &[u8]) -> Option<InstalledPointer> {
    let entries = top_level_entries(bytes).ok()?;
    if !exact_keys(&entries, &POINTER_KEYS) {
        return None;
    }
    if field(&entries, "schema").and_then(Value::as_str) != Some(HOST_POINTER_SCHEMA) {
        return None;
    }
    let generation = field(&entries, "generation")
        .and_then(Value::as_str)
        .filter(|value| valid_generation(value))?;
    let inventory_digest = field(&entries, "inventoryDigest")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))?;
    let runtime_admission_sha256 = field(&entries, "runtimeAdmissionSha256")
        .and_then(Value::as_str)
        .filter(|value| valid_digest(value))?;
    Some(InstalledPointer {
        generation: generation.to_owned(),
        inventory_digest: inventory_digest.to_owned(),
        runtime_admission_sha256: runtime_admission_sha256.to_owned(),
    })
}

enum ChildFileProblem {
    Missing,
    Invalid,
}

fn resolve_child_file(root: &Path, relative: &str) -> Result<PathBuf, ChildFileProblem> {
    let segments: Vec<&str> = relative.split('/').collect();
    let mut current = root.to_path_buf();
    for (index, segment) in segments.iter().enumerate() {
        if segment.is_empty() || *segment == "." || *segment == ".." {
            return Err(ChildFileProblem::Invalid);
        }
        current.push(segment);
        let metadata = match fs::symlink_metadata(&current) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err(ChildFileProblem::Missing);
            }
            Err(_) => return Err(ChildFileProblem::Invalid),
        };
        if is_reparse(&metadata) {
            return Err(ChildFileProblem::Invalid);
        }
        if index + 1 < segments.len() {
            if !metadata.is_dir() {
                return Err(ChildFileProblem::Invalid);
            }
        } else if !metadata.is_file() {
            return Err(ChildFileProblem::Invalid);
        }
    }
    Ok(current)
}

fn valid_runtime_closure(value: &Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    let entries: Vec<(String, Value)> = object
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    exact_keys(&entries, &CLOSURE_KEYS)
        && field(&entries, "schema").and_then(Value::as_str) == Some(HOST_RUNTIME_CLOSURE_SCHEMA)
        && field(&entries, "files")
            .map(|files| files.is_array())
            .unwrap_or(false)
}

fn resolve_generation_file(
    layout: &RootLayout,
    generation_root: &Path,
    pointer_path: &Path,
    relative: &str,
    code_missing: &str,
    code_invalid: &str,
) -> Result<PathBuf, FailureNotice> {
    match resolve_child_file(generation_root, relative) {
        Ok(path) => Ok(path),
        Err(ChildFileProblem::Missing) => Err(not_installed_notice(
            code_missing,
            format!("{relative} is missing"),
            Some(layout.program_root()),
            Some(pointer_path),
        )),
        Err(ChildFileProblem::Invalid) => Err(invalid_install_notice(
            code_invalid,
            format!("{relative} is not an ordinary file"),
            layout.program_root(),
            pointer_path,
        )),
    }
}

fn resolve_installed_generation(layout: &RootLayout) -> Result<InstalledGeneration, FailureNotice> {
    let pointer_path = layout.program_root().join(CURRENT_POINTER_FILE_NAME);
    let pointer_metadata = match fs::symlink_metadata(&pointer_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(not_installed_notice(
                "host_generation_missing",
                "current.json is missing",
                Some(layout.program_root()),
                Some(&pointer_path),
            ));
        }
        Err(_) => {
            return Err(invalid_install_notice(
                "host_generation_unreadable",
                "current.json is unreadable",
                layout.program_root(),
                &pointer_path,
            ));
        }
    };
    if !pointer_metadata.is_file() || is_reparse(&pointer_metadata) {
        return Err(invalid_install_notice(
            "host_generation_invalid",
            "current.json is not an ordinary file",
            layout.program_root(),
            &pointer_path,
        ));
    }
    let pointer_bytes = fs::read(&pointer_path).map_err(|_| {
        invalid_install_notice(
            "host_generation_unreadable",
            "current.json is unreadable",
            layout.program_root(),
            &pointer_path,
        )
    })?;
    let pointer = parse_installed_pointer(&pointer_bytes).ok_or_else(|| {
        invalid_install_notice(
            "host_generation_invalid",
            "current.json does not match the gamebuddy-host-production-current/v2 shape",
            layout.program_root(),
            &pointer_path,
        )
    })?;

    let generations_root = layout.program_root().join("generations");
    if !is_ordinary_directory(&generations_root) {
        return Err(not_installed_notice(
            "host_generation_directory_missing",
            "generations directory is missing or not an ordinary directory",
            Some(layout.program_root()),
            Some(&pointer_path),
        ));
    }
    let generation_root = generations_root.join(&pointer.generation);
    if !is_ordinary_directory(&generation_root) {
        return Err(not_installed_notice(
            "host_generation_directory_missing",
            format!(
                "selected generation directory {} is missing",
                pointer.generation
            ),
            Some(layout.program_root()),
            Some(&pointer_path),
        ));
    }

    let admission_path =
        match resolve_child_file(&generation_root, HOST_RUNTIME_ADMISSION_FILE_NAME) {
            Ok(path) => path,
            Err(ChildFileProblem::Missing) => {
                return Err(not_installed_notice(
                    "host_runtime_admission_missing",
                    "host-runtime-admission.json is missing",
                    Some(layout.program_root()),
                    Some(&pointer_path),
                ));
            }
            Err(ChildFileProblem::Invalid) => {
                return Err(invalid_install_notice(
                    "host_runtime_admission_invalid",
                    "host-runtime-admission.json is not an ordinary file",
                    layout.program_root(),
                    &pointer_path,
                ));
            }
        };
    let admission_bytes = fs::read(&admission_path).map_err(|_| {
        invalid_install_notice(
            "host_runtime_admission_unreadable",
            "host-runtime-admission.json is unreadable",
            layout.program_root(),
            &pointer_path,
        )
    })?;
    if sha256_hex(&admission_bytes) != pointer.runtime_admission_sha256 {
        return Err(invalid_install_notice(
            "host_runtime_admission_digest_mismatch",
            "host-runtime-admission.json does not match runtimeAdmissionSha256",
            layout.program_root(),
            &pointer_path,
        ));
    }

    let entries = top_level_entries(&admission_bytes).map_err(|error| {
        let reason = match error {
            JsonRootError::NotJson => "host-runtime-admission.json is not valid JSON",
            JsonRootError::NotObject => "host-runtime-admission.json is not a JSON object",
        };
        invalid_install_notice(
            "host_runtime_admission_invalid",
            reason,
            layout.program_root(),
            &pointer_path,
        )
    })?;
    if !exact_keys(&entries, &ADMISSION_KEYS) {
        return Err(invalid_install_notice(
            "host_runtime_admission_invalid",
            "host-runtime-admission.json does not carry the exact key set",
            layout.program_root(),
            &pointer_path,
        ));
    }
    let str_field = |name: &str| field(&entries, name).and_then(Value::as_str);
    if str_field("schema") != Some(HOST_RUNTIME_ADMISSION_SCHEMA)
        || str_field("inventoryDigest") != Some(pointer.inventory_digest.as_str())
        || str_field("generation") != Some(pointer.generation.as_str())
        || str_field("runtimePath") != Some(HOST_RUNTIME_RELATIVE_PATH)
        || str_field("bootstrapPath") != Some(HOST_BOOTSTRAP_RELATIVE_PATH)
        || str_field("runtimeVersion") != Some(HOST_RUNTIME_VERSION)
        || str_field("runtimePlatform") != Some(HOST_RUNTIME_PLATFORM)
        || str_field("runtimeArch") != Some(HOST_RUNTIME_ARCH)
    {
        return Err(invalid_install_notice(
            "host_runtime_admission_invalid",
            "host-runtime-admission.json fields do not match the installed generation",
            layout.program_root(),
            &pointer_path,
        ));
    }
    let runtime_sha256 = str_field("runtimeSha256")
        .filter(|value| valid_digest(value))
        .ok_or_else(|| {
            invalid_install_notice(
                "host_runtime_admission_invalid",
                "runtimeSha256 is not a lowercase sha256 digest",
                layout.program_root(),
                &pointer_path,
            )
        })?;
    let bootstrap_sha256 = str_field("bootstrapSha256")
        .filter(|value| valid_digest(value))
        .ok_or_else(|| {
            invalid_install_notice(
                "host_runtime_admission_invalid",
                "bootstrapSha256 is not a lowercase sha256 digest",
                layout.program_root(),
                &pointer_path,
            )
        })?;
    if !field(&entries, "runtimeClosure")
        .map(valid_runtime_closure)
        .unwrap_or(false)
    {
        return Err(invalid_install_notice(
            "host_runtime_admission_invalid",
            "runtimeClosure does not match host-bundled-runtime-closure/v1",
            layout.program_root(),
            &pointer_path,
        ));
    }

    let runtime_path = resolve_generation_file(
        layout,
        &generation_root,
        &pointer_path,
        HOST_RUNTIME_RELATIVE_PATH,
        "host_runtime_missing",
        "host_runtime_invalid",
    )?;
    let bootstrap_entry_path = resolve_generation_file(
        layout,
        &generation_root,
        &pointer_path,
        HOST_BOOTSTRAP_RELATIVE_PATH,
        "host_bootstrap_entry_missing",
        "host_bootstrap_entry_invalid",
    )?;
    let runtime_bytes = fs::read(&runtime_path).map_err(|_| {
        invalid_install_notice(
            "host_runtime_unreadable",
            "runtime/node.exe is unreadable",
            layout.program_root(),
            &pointer_path,
        )
    })?;
    if sha256_hex(&runtime_bytes) != runtime_sha256 {
        return Err(invalid_install_notice(
            "host_runtime_digest_mismatch",
            "runtime/node.exe does not match runtimeSha256",
            layout.program_root(),
            &pointer_path,
        ));
    }
    let bootstrap_bytes = fs::read(&bootstrap_entry_path).map_err(|_| {
        invalid_install_notice(
            "host_bootstrap_entry_unreadable",
            "desktop-host-entry.internal.js is unreadable",
            layout.program_root(),
            &pointer_path,
        )
    })?;
    if sha256_hex(&bootstrap_bytes) != bootstrap_sha256 {
        return Err(invalid_install_notice(
            "host_bootstrap_entry_digest_mismatch",
            "desktop-host-entry.internal.js does not match bootstrapSha256",
            layout.program_root(),
            &pointer_path,
        ));
    }

    Ok(InstalledGeneration {
        generation: pointer.generation,
        inventory_digest: pointer.inventory_digest,
        runtime_admission_sha256: pointer.runtime_admission_sha256,
        generation_root,
        runtime_path,
        bootstrap_entry_path,
    })
}

fn read_validated_live_record(
    layout: &RootLayout,
    local_application_data: &Path,
    controlled_node_path: &Path,
    discovery_path: &Path,
    now_unix_ms: u64,
) -> Result<DiscoveryRecord, DiscoveryRejection> {
    let bytes = fs::read(discovery_path).map_err(|_| DiscoveryRejection::NotValidJson)?;
    let context = DiscoveryContext {
        local_application_data,
        controlled_generation_node_path: controlled_node_path,
        allow_dev_attach: false,
        now_unix_ms,
    };
    let record = instance::parse_and_validate_discovery_record(&bytes, &context)?;
    if !layout::same_windows_path(&record.root, layout.data_root()) {
        return Err(DiscoveryRejection::InvalidRoot);
    }
    Ok(record)
}

pub(crate) fn inspect_live_host(
    layout: &RootLayout,
    local_application_data: &Path,
    controlled_node_path: &Path,
    discovery_path: &Path,
    now_unix_ms: u64,
    process_matches: &dyn Fn(u32, u64) -> bool,
) -> LiveHostStatus {
    let metadata = match fs::symlink_metadata(discovery_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return LiveHostStatus::Absent,
        Err(_) => return LiveHostStatus::Invalid,
    };
    if !metadata.is_file() || is_reparse(&metadata) {
        return LiveHostStatus::Invalid;
    }
    let record = match read_validated_live_record(
        layout,
        local_application_data,
        controlled_node_path,
        discovery_path,
        now_unix_ms,
    ) {
        Ok(record) => record,
        Err(DiscoveryRejection::StaleRecord) => return LiveHostStatus::Stale,
        Err(_) => return LiveHostStatus::Invalid,
    };
    if record.protocol_version != DISCOVERY_PROTOCOL_VERSION {
        return LiveHostStatus::Invalid;
    }
    if !process_matches(record.pid, record.creation_time) {
        return LiveHostStatus::Stale;
    }
    LiveHostStatus::Active
}

pub(crate) fn build_bootstrap_frame(
    generation: &InstalledGeneration,
    layout: &RootLayout,
    bootstrap_id: &str,
) -> Result<Vec<u8>, String> {
    if !handoff::is_valid_bootstrap_id(bootstrap_id) {
        return Err("bootstrapId must be 64 hexadecimal characters".to_owned());
    }
    let path_json = |path: &Path| serde_json::to_string(&path_text(path)).unwrap_or_default();
    let mut frame = format!(
        concat!(
            "{{\"schema\":\"{}\",\"protocolVersion\":1,\"bootstrapId\":\"{}\",",
            "\"generation\":\"{}\",\"inventoryDigest\":\"{}\",",
            "\"runtimeAdmissionSha256\":\"{}\",\"rootLayout\":{{",
            "\"schema\":\"{}\",\"programRoot\":{},\"dataRoot\":{},",
            "\"operationalRoot\":{},\"presentationRoot\":{}"
        ),
        runtime_supervisor::BOOTSTRAP_FRAME_SCHEMA,
        bootstrap_id,
        generation.generation,
        generation.inventory_digest,
        generation.runtime_admission_sha256,
        runtime_supervisor::ROOT_LAYOUT_SCHEMA,
        path_json(layout.program_root()),
        path_json(layout.data_root()),
        path_json(layout.operational_root()),
        path_json(layout.presentation_root()),
    );
    frame.push_str("}}\n");
    let bytes = frame.into_bytes();
    runtime_supervisor::validate_one_wire_document(&bytes).map_err(|error| error.to_string())?;
    Ok(bytes)
}

pub(crate) fn build_host_environment(
    layout: &RootLayout,
    environment: &dyn Fn(&str) -> Option<String>,
    ptt_control_pipe: &str,
    revocation_token: &str,
) -> Result<Vec<(String, String)>, String> {
    if !crate::ptt_hotkey::is_valid_ptt_control_pipe_path(ptt_control_pipe) {
        return Err(
            "PTT control pipe path must match \\\\.\\pipe\\gamebuddy-ptt-<16..=64 hex>".to_owned(),
        );
    }
    if !crate::consent_revocation::is_valid_revocation_token(revocation_token) {
        return Err("revocation token must be 32 hexadecimal characters".to_owned());
    }
    let manifest_path = layout
        .operational_root()
        .join(DEPLOYMENT_MANIFEST_FILE_NAME);
    if !is_ordinary_file(&manifest_path) {
        return Err(format!(
            "deployment manifest is missing or not an ordinary file: {}",
            path_text(&manifest_path)
        ));
    }
    let mut values = BTreeMap::<String, String>::new();
    for name in REQUIRED_HOST_ENVIRONMENT {
        let value = environment(name)
            .filter(|value| !value.trim().is_empty() && !value.contains('\0'))
            .ok_or_else(|| format!("required environment variable is missing: {name}"))?;
        values.insert(name.to_owned(), value);
    }
    values.insert("OS".to_owned(), "Windows_NT".to_owned());
    for name in OPTIONAL_HOST_ENVIRONMENT {
        if let Some(value) =
            environment(name).filter(|value| !value.trim().is_empty() && !value.contains('\0'))
        {
            values.insert(name.to_owned(), value);
        }
    }
    values.insert(
        "GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST".to_owned(),
        path_text(&manifest_path),
    );
    values.insert("GAMEBUDDY_HOST_SURFACE".to_owned(), HOST_SURFACE.to_owned());
    values.insert(
        "GAMEBUDDY_EMBEDDED_RUNTIME".to_owned(),
        HOST_EMBEDDED_RUNTIME.to_owned(),
    );
    values.insert(
        crate::ptt_hotkey::PTT_CONTROL_PIPE_ENV.to_owned(),
        ptt_control_pipe.to_owned(),
    );
    values.insert(
        crate::consent_revocation::REVOCATION_TOKEN_ENV.to_owned(),
        revocation_token.to_owned(),
    );
    Ok(values.into_iter().collect())
}

#[cfg(windows)]
fn windows_process_matches(pid: u32, creation_time: u64) -> bool {
    windows_runtime::process_matches(pid, creation_time)
}

#[cfg(not(windows))]
fn windows_process_matches(_pid: u32, _creation_time: u64) -> bool {
    false
}

#[cfg(windows)]
fn spawn_installed_host(
    layout: &RootLayout,
    generation: &InstalledGeneration,
    request: &StartupRequest<'_>,
    slot: &mut Option<SidecarProcess>,
) -> StartupPlan {
    windows_runtime::spawn_installed_host(layout, generation, request, slot)
}

#[cfg(not(windows))]
fn spawn_installed_host(
    _layout: &RootLayout,
    generation: &InstalledGeneration,
    _request: &StartupRequest<'_>,
    _slot: &mut Option<SidecarProcess>,
) -> StartupPlan {
    StartupPlan::ErrorHtml(
        launch_failure_notice(
            "host_runtime_unavailable",
            "spawn",
            "installed Host sidecar launch is only supported on Windows",
            None,
            generation,
            None,
        )
        .into_html(),
    )
}

#[cfg(windows)]
mod windows_runtime {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread::{self, JoinHandle};

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_BROKEN_PIPE, ERROR_PIPE_CONNECTED, GetLastError, HANDLE,
        HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX, ReadFile,
        WriteFile,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, CreatePipe, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT, PeekNamedPipe,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, GetExitCodeProcess, GetProcessTimes, OpenProcess,
        PROCESS_QUERY_LIMITED_INFORMATION, ResetEvent, WaitForSingleObject,
    };

    use super::*;
    use crate::job::ChildStdio;

    const STILL_ACTIVE_EXIT_CODE: u32 = 259;

    pub(super) struct OwnedHandle(HANDLE);

    // OwnedHandle exclusively owns one Win32 kernel handle.
    // SAFETY: OwnedHandle exclusively owns one Win32 kernel handle and transfers that ownership between threads.
    unsafe impl Send for OwnedHandle {}

    impl OwnedHandle {
        fn new(handle: HANDLE) -> io::Result<Self> {
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        fn raw(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            // SAFETY: OwnedHandle exclusively owns the Win32 handle being closed in Drop.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    pub(super) fn process_matches(pid: u32, creation_time: u64) -> bool {
        if pid == 0 {
            return false;
        }
        // SAFETY: OpenProcess opens the inspected host pid with query-limited-information access and returns a checked handle.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut creation = windows_sys::Win32::Foundation::FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut exit = windows_sys::Win32::Foundation::FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut kernel = windows_sys::Win32::Foundation::FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut user = windows_sys::Win32::Foundation::FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        // SAFETY: GetProcessTimes queries the checked process handle into four initialized FILETIME output pointers.
        let times_ok = unsafe {
            GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) != 0
        };
        let mut exit_code = 0_u32;
        // SAFETY: GetExitCodeProcess queries the checked process handle into a valid exit-code output pointer.
        let exit_ok = unsafe { GetExitCodeProcess(handle, &mut exit_code) != 0 };
        // SAFETY: CloseHandle closes the process handle opened by OpenProcess after both queries complete.
        unsafe {
            let _ = CloseHandle(handle);
        }
        let creation_value =
            u64::from(creation.dwLowDateTime) | (u64::from(creation.dwHighDateTime) << 32);
        times_ok
            && exit_ok
            && exit_code == STILL_ACTIVE_EXIT_CODE
            && creation_value == creation_time
    }

    fn wide_null(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn random_hex_bytes<const N: usize>() -> io::Result<String> {
        let mut bytes = [0_u8; N];
        let byte_len = u32::try_from(bytes.len()).unwrap_or(0);
        // SAFETY: BCryptGenRandom fills the fixed N-byte array using the system preferred RNG.
        let status = unsafe {
            BCryptGenRandom(
                null_mut(),
                bytes.as_mut_ptr(),
                byte_len,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return Err(io::Error::other(format!(
                "BCryptGenRandom failed: {status:#x}"
            )));
        }
        let mut output = String::with_capacity(N * 2);
        for byte in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut output, "{byte:02x}");
        }
        Ok(output)
    }

    fn random_bootstrap_id() -> io::Result<String> {
        random_hex_bytes::<32>()
    }

    pub(super) fn random_revocation_token() -> io::Result<String> {
        let token = random_hex_bytes::<16>()?;
        if !crate::consent_revocation::is_valid_revocation_token(&token) {
            return Err(io::Error::other("generated revocation token is invalid"));
        }
        Ok(token)
    }

    fn random_ptt_control_pipe_path() -> io::Result<String> {
        let pipe_path = format!(
            "{}{}",
            crate::ptt_hotkey::PTT_CONTROL_PIPE_PREFIX,
            random_hex_bytes::<16>()?
        );
        if !crate::ptt_hotkey::is_valid_ptt_control_pipe_path(&pipe_path) {
            return Err(io::Error::other(
                "generated PTT control pipe path is invalid",
            ));
        }
        Ok(pipe_path)
    }

    fn create_pipe_pair() -> io::Result<(OwnedHandle, OwnedHandle)> {
        let mut read = null_mut();
        let mut write = null_mut();
        // SAFETY: CreatePipe creates the anonymous pipe with null SECURITY_ATTRIBUTES and valid read/write output pointers.
        if unsafe { CreatePipe(&mut read, &mut write, null(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((OwnedHandle::new(read)?, OwnedHandle::new(write)?))
    }

    fn set_handle_inheritable(handle: HANDLE, inheritable: bool) -> io::Result<()> {
        let flags = if inheritable { HANDLE_FLAG_INHERIT } else { 0 };
        // SAFETY: SetHandleInformation updates inheritance flags on the valid pipe handle.
        if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, flags) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn write_all(handle: HANDLE, bytes: &[u8]) -> io::Result<()> {
        let mut offset = 0_usize;
        while offset < bytes.len() {
            let write_len = u32::try_from(bytes.len() - offset)
                .map_err(|_| io::Error::other("pipe write length exceeds u32"))?;
            let mut written = 0_u32;
            // SAFETY: WriteFile writes a bounded byte slice to the valid pipe handle with a valid written output pointer.
            let ok = unsafe {
                WriteFile(
                    handle,
                    bytes[offset..].as_ptr(),
                    write_len,
                    &mut written,
                    null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            if written == 0 {
                return Err(io::Error::other("pipe write made no progress"));
            }
            offset += written as usize;
        }
        Ok(())
    }

    fn remaining_ms(deadline: Instant) -> u32 {
        let now = Instant::now();
        if now >= deadline {
            return 0;
        }
        u32::try_from(deadline.duration_since(now).as_millis()).unwrap_or(u32::MAX)
    }

    fn last_error_code() -> u32 {
        // SAFETY: GetLastError reads the thread-local error immediately after the failed Win32 call.
        unsafe { GetLastError() }
    }

    struct HandoffPipe {
        handle: OwnedHandle,
        event: OwnedHandle,
    }

    enum HandoffPipeFailure {
        Timeout,
        ClientRefused,
        FrameTooLarge,
        Io(String),
    }

    impl HandoffPipe {
        fn create(bootstrap_id: &str) -> io::Result<Self> {
            let path = handoff::pipe_path(bootstrap_id)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.to_string()))?;
            let wide = wide_null(&path);
            let frame_limit = u32::try_from(handoff::MAX_FRAME_BYTES).unwrap_or(u32::MAX);
            // SAFETY: CreateNamedPipeW receives a NUL-terminated pipe path, bounded frame sizes, and null security attributes.
            let handle = unsafe {
                CreateNamedPipeW(
                    wide.as_ptr(),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    frame_limit,
                    frame_limit,
                    0,
                    null(),
                )
            };
            let handle = OwnedHandle::new(handle)?;
            // SAFETY: CreateEventW is called with null security and name pointers and its handle is validated by OwnedHandle::new.
            let event = OwnedHandle::new(unsafe { CreateEventW(null(), 0, 0, null()) })?;
            Ok(Self { handle, event })
        }

        fn wait_overlapped(
            &self,
            overlapped: &mut OVERLAPPED,
            deadline: Instant,
        ) -> Result<u32, HandoffPipeFailure> {
            let timeout = remaining_ms(deadline);
            if timeout == 0 {
                // SAFETY: CancelIoEx cancels the pending overlapped operation on the owned pipe handle with a live OVERLAPPED pointer.
                unsafe {
                    let _ = CancelIoEx(self.handle.raw(), overlapped as *const _);
                }
                return Err(HandoffPipeFailure::Timeout);
            }
            // SAFETY: WaitForSingleObject waits on the owned event handle that stays alive for this call.
            let waited = unsafe { WaitForSingleObject(self.event.raw(), timeout) };
            if waited == WAIT_TIMEOUT || waited != WAIT_OBJECT_0 {
                // SAFETY: CancelIoEx cancels the pending overlapped operation on the owned pipe handle with a live OVERLAPPED pointer.
                unsafe {
                    let _ = CancelIoEx(self.handle.raw(), overlapped as *const _);
                }
                return Err(HandoffPipeFailure::Timeout);
            }
            let mut transferred = 0_u32;
            let ok =
                // SAFETY: GetOverlappedResult reads completion status for the owned pipe handle and live OVERLAPPED into a valid output pointer.
                unsafe { GetOverlappedResult(self.handle.raw(), overlapped, &mut transferred, 0) };
            if ok == 0 {
                let error = io::Error::last_os_error();
                let code = error.raw_os_error().map(|value| value.cast_unsigned());
                if code == Some(ERROR_BROKEN_PIPE) || code == Some(ERROR_PIPE_CONNECTED) {
                    return Ok(0);
                }
                return Err(HandoffPipeFailure::Io(error.to_string()));
            }
            Ok(transferred)
        }

        fn connect(&self, deadline: Instant) -> Result<(), HandoffPipeFailure> {
            // SAFETY: ResetEvent resets the event handle owned by HandoffPipe.
            unsafe {
                ResetEvent(self.event.raw());
            }
            // SAFETY: OVERLAPPED is a C struct of plain integers and pointers where all-zero is a valid initialized value.
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = self.event.raw();
            // SAFETY: ConnectNamedPipe connects the owned pipe handle with the initialized OVERLAPPED structure.
            let connected = unsafe { ConnectNamedPipe(self.handle.raw(), &mut overlapped) };
            if connected != 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            let code = error.raw_os_error().map(|value| value.cast_unsigned());
            if code == Some(ERROR_PIPE_CONNECTED) {
                return Ok(());
            }
            if code == Some(windows_sys::Win32::Foundation::ERROR_IO_PENDING) {
                self.wait_overlapped(&mut overlapped, deadline)?;
                return Ok(());
            }
            Err(HandoffPipeFailure::Io(error.to_string()))
        }

        fn read_frame(
            &self,
            expected_child_pid: u32,
            timeout: Duration,
        ) -> Result<Vec<u8>, HandoffPipeFailure> {
            let deadline = Instant::now() + timeout;
            self.connect(deadline)?;
            if !handoff::verify_pipe_client_is_child(self.handle.raw(), expected_child_pid) {
                return Err(HandoffPipeFailure::ClientRefused);
            }
            let mut frame = Vec::new();
            let mut chunk = [0_u8; 512];
            loop {
                let deadline_expired = Instant::now() >= deadline;
                if deadline_expired {
                    return Err(HandoffPipeFailure::Timeout);
                }
                let remaining_capacity = handoff::MAX_FRAME_BYTES + 1 - frame.len();
                let want = u32::try_from(remaining_capacity.min(chunk.len())).unwrap_or(0);
                // SAFETY: ResetEvent resets the event handle owned by HandoffPipe.
                unsafe {
                    ResetEvent(self.event.raw());
                }
                // SAFETY: OVERLAPPED is a C struct of plain integers and pointers where all-zero is a valid initialized value.
                let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
                overlapped.hEvent = self.event.raw();
                let mut read = 0_u32;
                // SAFETY: ReadFile reads up to want bytes into the bounded chunk buffer from the owned pipe handle with valid OVERLAPPED and read pointers.
                let ok = unsafe {
                    ReadFile(
                        self.handle.raw(),
                        chunk.as_mut_ptr(),
                        want,
                        &mut read,
                        &mut overlapped,
                    )
                };
                let got = if ok != 0 {
                    read
                } else {
                    let error = io::Error::last_os_error();
                    let code = error.raw_os_error().map(|value| value.cast_unsigned());
                    if code == Some(windows_sys::Win32::Foundation::ERROR_IO_PENDING) {
                        self.wait_overlapped(&mut overlapped, deadline)?
                    } else if code == Some(ERROR_BROKEN_PIPE) {
                        0
                    } else {
                        return Err(HandoffPipeFailure::Io(error.to_string()));
                    }
                };
                if got == 0 {
                    return Ok(frame);
                }
                frame.extend_from_slice(&chunk[..got as usize]);
                if frame.len() > handoff::MAX_FRAME_BYTES {
                    return Err(HandoffPipeFailure::FrameTooLarge);
                }
                if frame.contains(&b'\n') {
                    return Ok(frame);
                }
            }
        }
    }

    struct StderrDrain {
        stop: Arc<AtomicBool>,
        join: Option<JoinHandle<Vec<u8>>>,
    }

    impl StderrDrain {
        fn start(handle: OwnedHandle) -> Self {
            let stop = Arc::new(AtomicBool::new(false));
            let thread_stop = Arc::clone(&stop);
            let join = thread::spawn(move || {
                let raw = handle.raw();
                let mut captured = Vec::new();
                let mut chunk = [0_u8; 4096];
                loop {
                    let stopping = thread_stop.load(Ordering::Acquire);
                    let mut available = 0_u32;
                    // SAFETY: PeekNamedPipe queries the owned pipe handle into a valid available-bytes output pointer.
                    let peeked = unsafe {
                        PeekNamedPipe(raw, null_mut(), 0, null_mut(), &mut available, null_mut())
                    };
                    if peeked == 0 {
                        break;
                    }
                    if available > 0 {
                        let chunk_len = u32::try_from(chunk.len()).unwrap_or(0);
                        let want = available.min(chunk_len);
                        let mut read = 0_u32;
                        // SAFETY: ReadFile reads at most want bytes into the bounded chunk buffer from the owned pipe handle.
                        let ok = unsafe {
                            ReadFile(raw, chunk.as_mut_ptr(), want, &mut read, null_mut())
                        };
                        if ok == 0 || read == 0 {
                            break;
                        }
                        if captured.len() < STDERR_CAPTURE_LIMIT_BYTES {
                            let room = STDERR_CAPTURE_LIMIT_BYTES - captured.len();
                            let take = room.min(read as usize);
                            captured.extend_from_slice(&chunk[..take]);
                        }
                        continue;
                    }
                    if stopping {
                        break;
                    }
                    thread::sleep(BOOTSTRAP_POLL_INTERVAL);
                }
                captured
            });
            Self {
                stop,
                join: Some(join),
            }
        }

        fn stop_and_collect(&mut self) -> Vec<u8> {
            self.stop.store(true, Ordering::Release);
            self.join
                .take()
                .and_then(|handle| handle.join().ok())
                .unwrap_or_default()
        }

        fn detach(&mut self) {
            self.join.take();
        }
    }

    struct ReadAckFailure {
        code: &'static str,
        detail: String,
        last_stage: Option<String>,
    }

    fn read_acknowledgement(
        stdout: &OwnedHandle,
        child: &JobChild,
        expectation: &BootstrapExpectation<'_>,
        timeouts: &LaunchTimeouts,
    ) -> Result<HostBootstrapResult, ReadAckFailure> {
        let started = Instant::now();
        let mut silence_deadline = started + timeouts.silence_timeout;
        let ceiling_deadline = started + timeouts.ceiling_timeout;
        let mut silence_paused = false;
        let mut last_stage: Option<String> = None;
        let mut buffer = Vec::new();
        loop {
            while let Some(position) = buffer.iter().position(|byte| *byte == b'\n') {
                let frame: Vec<u8> = buffer.drain(..=position).collect();
                match runtime_supervisor::classify_bootstrap_frame(&frame, expectation) {
                    Ok(BootstrapFrameKind::Status {
                        stage,
                        waiting_for_player_input,
                    }) => {
                        last_stage = Some(stage);
                        silence_paused = waiting_for_player_input;
                        if !waiting_for_player_input {
                            silence_deadline = Instant::now() + timeouts.silence_timeout;
                        }
                    }
                    Ok(BootstrapFrameKind::Acknowledgement(result)) => return Ok(result),
                    Err(error) => {
                        return Err(ReadAckFailure {
                            code: "host_bootstrap_frame_invalid",
                            detail: error.to_string(),
                            last_stage: last_stage.clone(),
                        });
                    }
                }
            }
            if buffer.len() > runtime_supervisor::MAX_WIRE_BYTES {
                return Err(ReadAckFailure {
                    code: "host_bootstrap_frame_invalid",
                    detail: "wire frame exceeds 32768 bytes".to_owned(),
                    last_stage: last_stage.clone(),
                });
            }
            let now = Instant::now();
            if now >= ceiling_deadline {
                return Err(ReadAckFailure {
                    code: "host_bootstrap_timeout",
                    detail: "bootstrap ceiling deadline elapsed".to_owned(),
                    last_stage: last_stage.clone(),
                });
            }
            if !silence_paused && now >= silence_deadline {
                return Err(ReadAckFailure {
                    code: "host_bootstrap_timeout",
                    detail: "bootstrap silence deadline elapsed".to_owned(),
                    last_stage: last_stage.clone(),
                });
            }
            let mut available = 0_u32;
            // SAFETY: PeekNamedPipe queries the owned stdout pipe handle into a valid available-bytes output pointer.
            let peeked = unsafe {
                PeekNamedPipe(
                    stdout.raw(),
                    null_mut(),
                    0,
                    null_mut(),
                    &mut available,
                    null_mut(),
                )
            };
            if peeked != 0 && available > 0 {
                let want = available.min(4096);
                let mut chunk = [0_u8; 4096];
                let mut read = 0_u32;
                // SAFETY: ReadFile reads at most want bytes into the bounded chunk buffer from the owned stdout pipe handle.
                let read_ok = unsafe {
                    ReadFile(
                        stdout.raw(),
                        chunk.as_mut_ptr(),
                        want,
                        &mut read,
                        null_mut(),
                    )
                };
                if read_ok != 0 && read > 0 {
                    buffer.extend_from_slice(&chunk[..read as usize]);
                    continue;
                }
                let error = io::Error::last_os_error();
                let code = error.raw_os_error().map(|value| value.cast_unsigned());
                if read_ok == 0 && code != Some(ERROR_BROKEN_PIPE) {
                    return Err(ReadAckFailure {
                        code: "host_runtime_unavailable",
                        detail: format!("host stdout read failed: {error}"),
                        last_stage: last_stage.clone(),
                    });
                }
            } else if peeked == 0 {
                let code = last_error_code();
                if code == ERROR_BROKEN_PIPE {
                    return Err(ReadAckFailure {
                        code: "host_runtime_unavailable",
                        detail: "host closed standard output before acknowledgement".to_owned(),
                        last_stage: last_stage.clone(),
                    });
                }
            }
            match child.wait(0) {
                Ok(Some(exit_code)) => {
                    return Err(ReadAckFailure {
                        code: "host_runtime_unavailable",
                        detail: format!(
                            "host process exited before acknowledgement with code {exit_code}"
                        ),
                        last_stage: last_stage.clone(),
                    });
                }
                Ok(None) => {}
                Err(error) => {
                    return Err(ReadAckFailure {
                        code: "host_runtime_unavailable",
                        detail: format!("host process wait failed: {error}"),
                        last_stage: last_stage.clone(),
                    });
                }
            }
            thread::sleep(BOOTSTRAP_POLL_INTERVAL);
        }
    }

    fn spawn_failure(
        code: &str,
        phase: &str,
        detail: impl Into<String>,
        generation: &InstalledGeneration,
    ) -> StartupPlan {
        StartupPlan::ErrorHtml(
            launch_failure_notice(code, phase, detail, None, generation, None).into_html(),
        )
    }

    pub(super) fn spawn_installed_host(
        layout: &RootLayout,
        generation: &InstalledGeneration,
        request: &StartupRequest<'_>,
        slot: &mut Option<SidecarProcess>,
    ) -> StartupPlan {
        let Some(slot_process) = slot.as_mut() else {
            return spawn_failure(
                "host_process_slot_missing",
                "spawn",
                "sidecar process slot is unavailable",
                generation,
            );
        };
        let bootstrap_id = match random_bootstrap_id() {
            Ok(value) => value,
            Err(error) => {
                return spawn_failure(
                    "host_bootstrap_id_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let frame = match build_bootstrap_frame(generation, layout, &bootstrap_id) {
            Ok(frame) => frame,
            Err(error) => {
                return spawn_failure("host_bootstrap_frame_invalid", "spawn", error, generation);
            }
        };
        let ptt_control_pipe = match random_ptt_control_pipe_path() {
            Ok(value) => value,
            Err(error) => {
                return spawn_failure(
                    "host_ptt_control_pipe_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let revocation_token = match random_revocation_token() {
            Ok(value) => value,
            Err(error) => {
                return spawn_failure(
                    "host_revocation_token_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let (voice_gateway, voice_host_environment) =
            voice_supervisor::start_voice_gateway_on_startup(
                voice_supervisor::VoiceGatewayStartup {
                    generation_root: &generation.generation_root,
                    expected_generation: &generation.generation,
                    expected_inventory_digest: &generation.inventory_digest,
                    node_path: &generation.runtime_path,
                    data_root: layout.data_root(),
                    operational_root: layout.operational_root(),
                    now_unix_ms: request.now_unix_ms.min(i64::MAX as u64) as i64,
                },
                request.environment,
            );
        let environment = match build_host_environment(
            layout,
            request.environment,
            &ptt_control_pipe,
            &revocation_token,
        ) {
            Ok(mut environment) => {
                for (key, value) in voice_host_environment {
                    environment.retain(|(existing, _)| existing != &key);
                    environment.push((key, value));
                }
                environment.sort_by(|left, right| left.0.cmp(&right.0));
                environment
            }
            Err(error) => {
                drop(voice_gateway);
                return spawn_failure("host_environment_unavailable", "spawn", error, generation);
            }
        };
        let handoff_pipe = match HandoffPipe::create(&bootstrap_id) {
            Ok(pipe) => pipe,
            Err(error) => {
                return spawn_failure(
                    "host_handoff_pipe_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };

        let (child_stdin, parent_stdin) = match create_pipe_pair() {
            Ok(pair) => pair,
            Err(error) => {
                return spawn_failure(
                    "host_stdio_pipe_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let (parent_stdout, child_stdout) = match create_pipe_pair() {
            Ok(pair) => pair,
            Err(error) => {
                return spawn_failure(
                    "host_stdio_pipe_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let (parent_stderr, child_stderr) = match create_pipe_pair() {
            Ok(pair) => pair,
            Err(error) => {
                return spawn_failure(
                    "host_stdio_pipe_unavailable",
                    "spawn",
                    error.to_string(),
                    generation,
                );
            }
        };
        let inherit_result = (|| -> io::Result<()> {
            set_handle_inheritable(child_stdin.raw(), true)?;
            set_handle_inheritable(parent_stdin.raw(), false)?;
            set_handle_inheritable(parent_stdout.raw(), false)?;
            set_handle_inheritable(child_stdout.raw(), true)?;
            set_handle_inheritable(parent_stderr.raw(), false)?;
            set_handle_inheritable(child_stderr.raw(), true)?;
            Ok(())
        })();
        if let Err(error) = inherit_result {
            return spawn_failure(
                "host_stdio_pipe_unavailable",
                "spawn",
                error.to_string(),
                generation,
            );
        }

        let args = vec![path_text(&generation.bootstrap_entry_path)];
        let child = {
            let stdio = ChildStdio {
                stdin: child_stdin.raw(),
                stdout: child_stdout.raw(),
                stderr: child_stderr.raw(),
            };
            match slot_process.job.spawn_in_job_with_stdio(
                &generation.runtime_path,
                &args,
                &environment,
                stdio,
            ) {
                Ok(child) => child,
                Err(error) => {
                    return spawn_failure(
                        "host_spawn_failed",
                        "spawn",
                        error.to_string(),
                        generation,
                    );
                }
            }
        };
        drop(child_stdin);
        drop(child_stdout);
        drop(child_stderr);

        let mut stderr = StderrDrain::start(parent_stderr);
        let expectation = BootstrapExpectation {
            bootstrap_id: &bootstrap_id,
            generation: &generation.generation,
            inventory_digest: &generation.inventory_digest,
            runtime_admission_sha256: &generation.runtime_admission_sha256,
        };
        let mut acknowledged_deadlines: Option<(i64, i64)> = None;
        let outcome = (|| -> Result<
            Option<BootstrapSession>,
            (String, &'static str, String, Option<String>),
        > {
                write_all(parent_stdin.raw(), &frame).map_err(|error| {
                    (
                        "host_runtime_unavailable".to_owned(),
                        "handshake",
                        format!("failed to write bootstrap frame: {error}"),
                        None,
                    )
                })?;
                let ack =
                    read_acknowledgement(&parent_stdout, &child, &expectation, &request.timeouts)
                        .map_err(|failure| {
                        (
                            failure.code.to_owned(),
                            "handshake",
                            failure.detail,
                            failure.last_stage,
                        )
                    })?;
                acknowledged_deadlines = Some((ack.drain_deadline_ms, ack.step_hang_deadline_ms));
                companion_switch::clear_first_run_staging(layout.data_root());
                match child.wait(0) {
                    Ok(Some(exit_code)) => {
                        return Err((
                            "host_runtime_unavailable".to_owned(),
                            "handshake",
                            format!(
                                "host process exited after acknowledgement with code {exit_code}"
                            ),
                            None,
                        ));
                    }
                    Ok(None) => {}
                    Err(error) => {
                        return Err((
                            "host_runtime_unavailable".to_owned(),
                            "handshake",
                            format!("host process wait failed: {error}"),
                            None,
                        ));
                    }
                }
                let pipe_frame = match handoff_pipe
                    .read_frame(child.id(), request.timeouts.handoff_timeout)
                {
                    Ok(frame) => frame,
                    Err(HandoffPipeFailure::Io(error)) => {
                        eprintln!(
                            "{{\"event\":\"presentation_handoff\",\"category\":\"{}\",\"reason\":\"{}\"}}",
                            handoff::OUTCOME_ABSENT,
                            error.replace('"', "")
                        );
                        return Ok(None);
                    }
                    Err(failure) => {
                        let category = match failure {
                            HandoffPipeFailure::Timeout => handoff::OUTCOME_ABSENT,
                            HandoffPipeFailure::ClientRefused => handoff::OUTCOME_CLIENT_REFUSED,
                            HandoffPipeFailure::FrameTooLarge => handoff::OUTCOME_FRAME_REFUSED,
                            HandoffPipeFailure::Io(_) => handoff::OUTCOME_ABSENT,
                        };
                        eprintln!(
                            "{{\"event\":\"presentation_handoff\",\"category\":\"{category}\"}}"
                        );
                        return Ok(None);
                    }
                };
                let handoff_outcome = handoff::evaluate_frame(&bootstrap_id, &pipe_frame);
                let Some(launch_url) = handoff_outcome.launch_url.clone() else {
                    eprintln!(
                        "{{\"event\":\"presentation_handoff\",\"category\":\"{}\"}}",
                        handoff_outcome.category
                    );
                    return Ok(None);
                };
                let expected_origin = format!("http://127.0.0.1:{}", launch_url.port());
                if launch_url.origin() != expected_origin
                    || launch_url.profile() != bootstrap::COMPOSED_PROFILE
                {
                    eprintln!(
                        "{{\"event\":\"presentation_handoff\",\"category\":\"{}\"}}",
                        handoff::OUTCOME_FRAME_REFUSED
                    );
                    return Ok(None);
                }
                if let Some(hook_command) = dev_browser_hook_command(request.environment) {
                    let raw_entry = launch_url.raw_url_for_dev_browser_hook();
                    let opened = invoke_dev_browser_hook(hook_command.as_deref(), &raw_entry);
                    let category = if opened {
                        "presentation_dev_browser_hook"
                    } else {
                        DEV_BROWSER_UNAVAILABLE_CATEGORY
                    };
                    eprintln!(
                        "{{\"event\":\"presentation_handoff\",\"category\":\"{category}\",\"opened\":{opened}}}"
                    );
                    return Ok(None);
                }
                let session = match BootstrapClient::no_proxy().bootstrap(&launch_url) {
                    Ok(session) => session,
                    Err(error) => {
                        eprintln!(
                            "{{\"event\":\"presentation_handoff\",\"category\":\"host_bootstrap_session_failed\",\"reason\":\"{}\"}}",
                            error.to_string().replace('"', "")
                        );
                        return Ok(None);
                    }
                };
                if session.clean_url != launch_url.clean_url() {
                    eprintln!(
                        "{{\"event\":\"presentation_handoff\",\"category\":\"host_bootstrap_session_failed\"}}"
                    );
                    return Ok(None);
                }
                Ok(Some(session))
            })();

        match outcome {
            Ok(session) => {
                let child_pid = child.id();
                slot_process.child = Some(child);
                slot_process.host_stdin = Some(HostStdin {
                    _handle: parent_stdin,
                });
                slot_process.voice_gateway = voice_gateway;
                slot_process.shutdown_deadlines = acknowledged_deadlines;
                stderr.detach();
                let discovery_path = request
                    .discovery_path
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| layout.operational_root().join(HOST_DISCOVERY_FILE_NAME));
                match session {
                    Some(session) => StartupPlan::BootstrapReady {
                        clean_url: session.clean_url,
                        cookie: session.cookie,
                        renewal: Box::new(crate::RenewalRoute::Spawned {
                            discovery_path,
                            local_application_data: PathBuf::from(
                                request.local_application_data.unwrap_or_default(),
                            ),
                            controlled_node_path: generation.runtime_path.clone(),
                            data_root: layout.data_root().to_path_buf(),
                            expected_host_pid: child_pid,
                        }),
                        ptt_control_pipe: Some(ptt_control_pipe),
                        expected_host_pid: Some(child_pid),
                        revocation_token: Some(revocation_token),
                        operational_root: Some(layout.operational_root().to_path_buf()),
                    },
                    None => StartupPlan::HostRunning,
                }
            }
            Err((code, phase, detail, last_stage)) => {
                drop(voice_gateway);
                let _ = child.terminate();
                let _ = child.wait(5_000);
                let stderr_bytes = stderr.stop_and_collect();
                let excerpt = runtime_supervisor::render_child_stderr_excerpt(&stderr_bytes);
                let formatted = runtime_supervisor::format_child_stderr_excerpt(&excerpt);
                *slot = None;
                drop(child);
                StartupPlan::ErrorHtml(
                    launch_failure_notice(
                        &code,
                        phase,
                        detail,
                        last_stage.as_deref(),
                        generation,
                        Some(&formatted),
                    )
                    .into_html(),
                )
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    const GENERATION: &str = "g-test-1-00000000000000000000000000000001";

    struct Scratch {
        root: PathBuf,
        local: PathBuf,
        program: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!(
                "gamebuddy-sidecar-test-{name}-{}-{stamp}",
                std::process::id()
            ));
            let local = root.join("LocalAppData");
            let program = local.join("Programs").join("GameBuddy");
            fs::create_dir_all(&program).unwrap();
            Self {
                root,
                local,
                program,
            }
        }

        fn local_text(&self) -> String {
            self.local.to_string_lossy().into_owned()
        }

        fn program_text(&self) -> String {
            self.program.to_string_lossy().into_owned()
        }

        fn layout(&self) -> RootLayout {
            locate_layout(&self.program_text(), Some(&self.local_text()))
                .expect("locate isolated layout")
        }

        fn write_deployment_manifest(&self) {
            let layout = self.layout();
            let _ = companion_switch::establish_deployment_identity(
                layout.data_root(),
                layout.operational_root(),
            )
            .unwrap();
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn install_generation(
        scratch: &Scratch,
        runtime_bytes: &[u8],
        entry_bytes: &[u8],
        generation: &str,
    ) -> InstalledGeneration {
        let _ = scratch.layout();
        let generation_root = scratch.program.join("generations").join(generation);
        let runtime_path = generation_root.join("runtime").join("node.exe");
        let entry_path = generation_root
            .join("bootstrap")
            .join("entry")
            .join("desktop-host-entry.internal.js");
        fs::create_dir_all(runtime_path.parent().unwrap()).unwrap();
        fs::create_dir_all(entry_path.parent().unwrap()).unwrap();
        fs::write(&runtime_path, runtime_bytes).unwrap();
        fs::write(&entry_path, entry_bytes).unwrap();
        let runtime_sha256 = sha256_hex(runtime_bytes);
        let bootstrap_sha256 = sha256_hex(entry_bytes);
        let inventory_digest = "d".repeat(64);
        let admission = json!({
            "schema": HOST_RUNTIME_ADMISSION_SCHEMA,
            "inventoryDigest": inventory_digest,
            "generation": generation,
            "runtimePath": HOST_RUNTIME_RELATIVE_PATH,
            "runtimeSha256": runtime_sha256,
            "bootstrapPath": HOST_BOOTSTRAP_RELATIVE_PATH,
            "bootstrapSha256": bootstrap_sha256,
            "runtimeVersion": HOST_RUNTIME_VERSION,
            "runtimePlatform": HOST_RUNTIME_PLATFORM,
            "runtimeArch": HOST_RUNTIME_ARCH,
            "runtimeClosure": {
                "schema": HOST_RUNTIME_CLOSURE_SCHEMA,
                "files": []
            }
        });
        let admission_bytes = serde_json::to_vec(&admission).unwrap();
        fs::write(
            generation_root.join(HOST_RUNTIME_ADMISSION_FILE_NAME),
            &admission_bytes,
        )
        .unwrap();
        let runtime_admission_sha256 = sha256_hex(&admission_bytes);
        let pointer = json!({
            "schema": HOST_POINTER_SCHEMA,
            "generation": generation,
            "inventoryDigest": inventory_digest,
            "runtimeAdmissionSha256": runtime_admission_sha256,
        });
        fs::write(
            scratch.program.join(CURRENT_POINTER_FILE_NAME),
            serde_json::to_vec(&pointer).unwrap(),
        )
        .unwrap();
        InstalledGeneration {
            generation: generation.to_owned(),
            inventory_digest,
            runtime_admission_sha256,
            generation_root: scratch.program.join("generations").join(generation),
            runtime_path,
            bootstrap_entry_path: entry_path,
        }
    }

    fn assert_error_html(plan: StartupPlan) -> String {
        match plan {
            StartupPlan::ErrorHtml(html) => html,
            _ => panic!("expected StartupPlan::ErrorHtml"),
        }
    }

    fn node_executable() -> PathBuf {
        if let Some(candidate) = std::env::var_os("GAMEBUDDY_TEST_NODE") {
            let path = PathBuf::from(candidate);
            if path.is_file() {
                return path;
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            for directory in std::env::split_paths(&path) {
                let candidate = directory.join("node.exe");
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
        panic!("node.exe is required on PATH for sidecar integration tests");
    }

    fn mock_generation(scratch: &Scratch, script: &str) -> InstalledGeneration {
        let node = node_executable();
        let runtime = fs::read(&node).expect("read node executable");
        install_generation(scratch, &runtime, script.as_bytes(), GENERATION)
    }

    fn install_voice_admission(generation: &InstalledGeneration, entry_bytes: &[u8]) {
        let voice_root = generation.generation_root.join("voice");
        fs::create_dir_all(&voice_root).unwrap();
        fs::write(voice_root.join("entry.mjs"), entry_bytes).unwrap();
        let protocol_bytes = b"export const protocol = 1;\n";
        fs::write(voice_root.join("protocol.mjs"), protocol_bytes).unwrap();
        let admission = json!({
            "schema": voice_supervisor::VOICE_GATEWAY_ADMISSION_SCHEMA,
            "generation": generation.generation,
            "inventoryDigest": generation.inventory_digest,
            "entryPath": "voice/entry.mjs",
            "entrySha256": sha256_hex(entry_bytes),
            "protocolPath": "voice/protocol.mjs",
            "protocolSha256": sha256_hex(protocol_bytes),
            "nodeVersion": voice_supervisor::VOICE_GATEWAY_NODE_VERSION,
            "platform": voice_supervisor::VOICE_GATEWAY_PLATFORM,
            "arch": voice_supervisor::VOICE_GATEWAY_ARCH,
        });
        fs::write(
            generation
                .generation_root
                .join(voice_supervisor::VOICE_GATEWAY_ADMISSION_FILE_NAME),
            serde_json::to_vec(&admission).unwrap(),
        )
        .unwrap();
    }

    fn controlled_environment(scratch: &Scratch) -> BTreeMap<String, String> {
        let mut environment = BTreeMap::new();
        environment.insert(
            "PATH".to_owned(),
            r"C:\Windows\System32;C:\Windows".to_owned(),
        );
        environment.insert("WINDIR".to_owned(), r"C:\Windows".to_owned());
        environment.insert("SystemRoot".to_owned(), r"C:\Windows".to_owned());
        environment.insert(
            "USERPROFILE".to_owned(),
            scratch.root.join("User").to_string_lossy().into_owned(),
        );
        environment.insert(
            "TEMP".to_owned(),
            scratch.root.join("Temp").to_string_lossy().into_owned(),
        );
        environment.insert(
            "TMP".to_owned(),
            scratch.root.join("Temp").to_string_lossy().into_owned(),
        );
        environment.insert("LOCALAPPDATA".to_owned(), scratch.local_text());
        environment
    }

    #[test]
    fn missing_registration_returns_friendly_error_html() {
        let scratch = Scratch::new("missing-registration");
        let local = scratch.local_text();
        let environment = |_: &str| None;
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: None,
            local_application_data: Some(&local),
            discovery_path: None,
            registration_error: Some("root registration store is unavailable"),
            now_unix_ms: 1_700_000_010_000,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains(NOT_INSTALLED_HEADING));
        assert!(html.contains("尚未安装"));
        assert!(html.contains("root registration store is unavailable"));
        assert!(html.contains("<details>"));
        assert!(html.contains("id=\"gb-copy-button\""));
        assert!(html.contains("查看技术详情"));
        assert!(!html.contains("infinite"));
    }

    #[test]
    fn missing_current_pointer_returns_not_installed_error_html() {
        let scratch = Scratch::new("missing-current");
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let environment = |_: &str| None;
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains(NOT_INSTALLED_HEADING));
        assert!(html.contains("尚未安装"));
        assert!(html.contains(CURRENT_POINTER_FILE_NAME));
        assert!(html.contains(&program));
        assert!(html.contains("<details>"));
        assert!(html.contains("id=\"gb-copy-button\""));
        assert!(!html.contains("infinite"));
    }

    #[test]
    fn corrupt_current_pointer_and_generation_fail_closed_error_html() {
        let cases = [
            ("invalid-json", b"{ not json".to_vec()),
            (
                "wrong-schema",
                serde_json::to_vec(&json!({
                    "schema": "gamebuddy-host-production-current/v1",
                    "generation": GENERATION,
                    "inventoryDigest": "d".repeat(64),
                    "runtimeAdmissionSha256": "e".repeat(64),
                }))
                .unwrap(),
            ),
            (
                "missing-key",
                serde_json::to_vec(&json!({
                    "schema": HOST_POINTER_SCHEMA,
                    "generation": GENERATION,
                    "inventoryDigest": "d".repeat(64),
                }))
                .unwrap(),
            ),
            (
                "bad-generation",
                serde_json::to_vec(&json!({
                    "schema": HOST_POINTER_SCHEMA,
                    "generation": "g-BAD",
                    "inventoryDigest": "d".repeat(64),
                    "runtimeAdmissionSha256": "e".repeat(64),
                }))
                .unwrap(),
            ),
        ];
        for (name, pointer_bytes) in cases {
            let scratch = Scratch::new(name);
            let _ = scratch.layout();
            fs::write(
                scratch.program.join(CURRENT_POINTER_FILE_NAME),
                pointer_bytes,
            )
            .unwrap();
            let program = scratch.program_text();
            let local = scratch.local_text();
            let discovery = scratch.root.join("no-discovery.json");
            let environment = |_: &str| None;
            let process_matches = |_: u32, _: u64| false;
            let request = StartupRequest {
                program_root: Some(&program),
                local_application_data: Some(&local),
                discovery_path: Some(&discovery),
                registration_error: None,
                now_unix_ms: 1_700_000_010_000,
                environment: &environment,
                process_matches: &process_matches,
                timeouts: LaunchTimeouts::default(),
            };
            let mut slot = None;
            let html = assert_error_html(plan_startup(&request, &mut slot));
            assert!(
                html.contains(INVALID_INSTALL_HEADING),
                "{name}: expected invalid install heading, got {html}"
            );
            assert!(html.contains("id=\"gb-copy-button\""));
            assert!(html.contains("<details>"));
        }

        let scratch = Scratch::new("admission-mismatch");
        let generation = install_generation(&scratch, b"runtime-one", b"entry-one", GENERATION);
        fs::write(
            generation
                .runtime_path
                .parent()
                .unwrap()
                .parent()
                .unwrap()
                .join(HOST_RUNTIME_ADMISSION_FILE_NAME),
            b"{}\n",
        )
        .unwrap();
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let environment = |_: &str| None;
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains("host_runtime_admission_digest_mismatch"));
        assert!(html.contains(INVALID_INSTALL_HEADING));

        let scratch = Scratch::new("runtime-missing");
        let generation = install_generation(&scratch, b"runtime-two", b"entry-two", GENERATION);
        fs::remove_file(&generation.runtime_path).unwrap();
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains(NOT_INSTALLED_HEADING));
        assert!(html.contains("host_runtime_missing"));

        let scratch = Scratch::new("runtime-digest");
        let generation = install_generation(&scratch, b"runtime-three", b"entry-three", GENERATION);
        fs::write(&generation.runtime_path, b"tampered").unwrap();
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains(INVALID_INSTALL_HEADING));
        assert!(html.contains("host_runtime_digest_mismatch"));
    }

    #[test]
    fn validated_live_discovery_record_blocks_duplicate_launch_with_tray_guidance() {
        let scratch = Scratch::new("live-discovery");
        let generation = install_generation(&scratch, b"runtime", b"entry", GENERATION);
        let layout = scratch.layout();
        let local = scratch.local_text();
        let now = 1_700_000_010_000_u64;
        let record = json!({
            "schema": instance::DISCOVERY_SCHEMA,
            "owner": "attached",
            "root": layout.data_root().to_string_lossy(),
            "pid": 4242,
            "creationTime": 133_801_234_567_890_123_u64,
            "executablePath": generation.runtime_path.to_string_lossy(),
            "port": 51234,
            "launchGeneration": "pl_0123456789abcdef",
            "protocolVersion": 1,
            "handoffControlPipe": r"\\.\pipe\GameBuddy.Desktop.Handoff.v1.abcdef0123456789",
            "recordedAtUnixMs": 1_700_000_000_000_u64,
        });
        let discovery = scratch.root.join(HOST_DISCOVERY_FILE_NAME);
        fs::write(&discovery, serde_json::to_vec(&record).unwrap()).unwrap();
        let process_matches =
            |pid: u32, creation_time: u64| pid == 4242 && creation_time == 133_801_234_567_890_123;
        assert_eq!(
            inspect_live_host(
                &layout,
                Path::new(&local),
                &generation.runtime_path,
                &discovery,
                now,
                &process_matches,
            ),
            LiveHostStatus::Active
        );
        assert_eq!(
            inspect_live_host(
                &layout,
                Path::new(&local),
                &generation.runtime_path,
                &discovery,
                now,
                &|_: u32, _: u64| false,
            ),
            LiveHostStatus::Stale
        );
        assert_eq!(
            inspect_live_host(
                &layout,
                Path::new(&local),
                &generation.runtime_path,
                &discovery,
                1_700_000_030_001,
                &process_matches,
            ),
            LiveHostStatus::Stale
        );
        assert_eq!(
            inspect_live_host(
                &layout,
                Path::new(&local),
                &generation.runtime_path,
                &scratch.root.join("absent.json"),
                now,
                &process_matches,
            ),
            LiveHostStatus::Absent
        );

        let program = scratch.program_text();
        let environment = |_: &str| None;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: now,
            environment: &environment,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts::default(),
        };
        let mut slot = None;
        let html = assert_error_html(plan_startup(&request, &mut slot));
        assert!(html.contains(ALREADY_RUNNING_HEADING));
        assert!(html.contains("已经在运行"));
        assert!(html.contains("托盘"));
        assert!(html.contains("退出"));
        assert!(html.contains("host_already_running"));
        assert!(html.contains("4242"));
        assert!(html.contains("51234"));
        assert!(html.contains("<details>"));
        assert!(slot.is_none());
    }

    #[test]
    fn bootstrap_frame_matches_frozen_wire_contract_and_key_order() {
        let scratch = Scratch::new("frame");
        let layout = scratch.layout();
        let generation = InstalledGeneration {
            generation: GENERATION.to_owned(),
            inventory_digest: "a".repeat(64),
            runtime_admission_sha256: "b".repeat(64),
            generation_root: PathBuf::from(r"C:\Programs\GameBuddy"),
            runtime_path: PathBuf::from(r"C:\Programs\GameBuddy\runtime\node.exe"),
            bootstrap_entry_path: PathBuf::from(r"C:\Programs\GameBuddy\entry.js"),
        };
        let bootstrap_id = "c".repeat(64);
        let frame = build_bootstrap_frame(&generation, &layout, &bootstrap_id).unwrap();
        let json_path = |path: &Path| serde_json::to_string(&path_text(path)).unwrap();
        let expected = format!(
            "{{\"schema\":\"gamebuddy-desktop-host-bootstrap/v1\",\"protocolVersion\":1,\"bootstrapId\":\"{bootstrap_id}\",\"generation\":\"{generation}\",\"inventoryDigest\":\"{inventory}\",\"runtimeAdmissionSha256\":\"{admission}\",\"rootLayout\":{{\"schema\":\"gamebuddy-windows-root-layout/v1\",\"programRoot\":{program},\"dataRoot\":{data},\"operationalRoot\":{operational},\"presentationRoot\":{presentation}}}}}\n",
            generation = GENERATION,
            inventory = "a".repeat(64),
            admission = "b".repeat(64),
            program = json_path(layout.program_root()),
            data = json_path(layout.data_root()),
            operational = json_path(layout.operational_root()),
            presentation = json_path(layout.presentation_root()),
        );
        assert_eq!(String::from_utf8(frame.clone()).unwrap(), expected);
        assert!(runtime_supervisor::validate_one_wire_document(&frame).is_ok());
        assert!(frame.len() <= runtime_supervisor::MAX_WIRE_BYTES);
        assert!(build_bootstrap_frame(&generation, &layout, "short").is_err());
    }

    #[test]
    fn host_environment_matches_the_declared_bootstrap_block() {
        let scratch = Scratch::new("environment");
        let layout = scratch.layout();
        let environment = |name: &str| -> Option<String> {
            match name {
                "PATH" => Some(r"C:\Windows\System32".to_owned()),
                "WINDIR" | "SystemRoot" => Some(r"C:\Windows".to_owned()),
                "USERPROFILE" => Some(r"C:\Users\player".to_owned()),
                "TEMP" | "TMP" => Some(r"C:\Temp".to_owned()),
                "LOCALAPPDATA" => Some(scratch.local_text()),
                "HTTP_PROXY" => Some("http://127.0.0.1:9".to_owned()),
                _ => None,
            }
        };
        let ptt_pipe = format!(
            "{}0123456789abcdef0123456789abcdef",
            crate::ptt_hotkey::PTT_CONTROL_PIPE_PREFIX
        );
        let revocation_token = "0123456789abcdef0123456789abcdef";
        let error =
            build_host_environment(&layout, &environment, &ptt_pipe, revocation_token).unwrap_err();
        assert!(error.contains(DEPLOYMENT_MANIFEST_FILE_NAME));

        scratch.write_deployment_manifest();
        let values =
            build_host_environment(&layout, &environment, &ptt_pipe, revocation_token).unwrap();
        let map: BTreeMap<String, String> = values.into_iter().collect();
        assert_eq!(map.get("OS").map(String::as_str), Some("Windows_NT"));
        assert_eq!(
            map.get(crate::ptt_hotkey::PTT_CONTROL_PIPE_ENV)
                .map(String::as_str),
            Some(ptt_pipe.as_str())
        );
        assert_eq!(
            map.get("GAMEBUDDY_HOST_SURFACE").map(String::as_str),
            Some(HOST_SURFACE)
        );
        assert_eq!(
            map.get("GAMEBUDDY_EMBEDDED_RUNTIME").map(String::as_str),
            Some(HOST_EMBEDDED_RUNTIME)
        );
        assert_eq!(
            map.get("GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST")
                .map(String::as_str),
            Some(
                layout
                    .operational_root()
                    .join(DEPLOYMENT_MANIFEST_FILE_NAME)
                    .to_string_lossy()
                    .as_ref()
            )
        );
        assert_eq!(
            map.get("HTTP_PROXY").map(String::as_str),
            Some("http://127.0.0.1:9")
        );
        assert!(!map.contains_key("CPA_OAI_API_KEY"));
        assert!(!map.contains_key("MIMO_API_KEY"));
        assert_eq!(
            map.get(crate::consent_revocation::REVOCATION_TOKEN_ENV)
                .map(String::as_str),
            Some(revocation_token)
        );
        assert!(
            build_host_environment(&layout, &environment, &ptt_pipe, "not-a-revocation-token")
                .unwrap_err()
                .contains("revocation token")
        );

        let missing_path = |name: &str| -> Option<String> {
            if name == "PATH" {
                None
            } else {
                environment(name)
            }
        };
        let error = build_host_environment(&layout, &missing_path, &ptt_pipe, revocation_token)
            .unwrap_err();
        assert!(error.contains("PATH"));

        let error = build_host_environment(
            &layout,
            &environment,
            r"\\.\pipe\gamebuddy-ptt-UPPERCASE012345",
            revocation_token,
        )
        .unwrap_err();
        assert!(error.contains("PTT control pipe path"));
    }

    const MOCK_SUCCESS_SCRIPT: &str = r#"
const net = require("node:net");
const http = require("node:http");
let started = false;
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  const newline = input.indexOf("\n");
  if (newline < 0 || started) return;
  started = true;
  start(JSON.parse(input.slice(0, newline)));
});
function emit(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
function start(frame) {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const body = "{}";
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
        "Set-Cookie": "gb_composed_reference_game_session=test-cookie-value-123456; HttpOnly; SameSite=Strict; Path=/",
      });
      response.end(body);
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    emit({
      schema: "gamebuddy-desktop-host-bootstrap-status/v1",
      protocolVersion: 1,
      stage: "bootstrap-frame",
    });
    const launchUrl = `http://127.0.0.1:${port}/#profile=composed-reference-game&boot=test-bootstrap-token-0123456789`;
    const socket = net.connect("\\\\.\\pipe\\GameBuddy.DesktopPresentationHandoff." + frame.bootstrapId);
    socket.on("error", () => {
      process.stderr.write("mock_handoff_pipe_error\n");
      process.exit(2);
    });
    socket.on("connect", () => {
      const handoff = JSON.stringify({
        schema: "gamebuddy-desktop-presentation-handoff/v1",
        protocolVersion: 1,
        bootstrapId: frame.bootstrapId,
        launchUrl,
      }) + "\n";
      socket.end(handoff);
    });
    emit({
      schema: "gamebuddy-desktop-host-bootstrap/v1",
      protocolVersion: 1,
      status: "accepted",
      bootstrapId: frame.bootstrapId,
      generation: frame.generation,
      inventoryDigest: frame.inventoryDigest,
      runtimeAdmissionSha256: frame.runtimeAdmissionSha256,
      rootLayoutSchema: "gamebuddy-windows-root-layout/v1",
      drainDeadlineMs: 600000,
      stepHangDeadlineMs: 30000,
      sessionEntry: {
        kind: "http",
        method: "POST",
        route: "/api/composed-reference-game/v1/bootstrap",
        bodyKeys: ["apiVersion", "bootstrapToken"],
      },
    });
  });
}
"#;

    const MOCK_TIMEOUT_SCRIPT: &str = r#"
const fs = require("node:fs");
const path = require("node:path");
fs.writeFileSync(path.join(__dirname, "mock-host.pid"), String(process.pid));
process.stdin.resume();
setInterval(() => {}, 1000);
"#;

    const MOCK_STDERR_FAILURE_SCRIPT: &str = r#"
process.stdin.once("data", () => {
  const message =
    "Authorization: Bearer supersecret-bearer-0123456789\n" +
    "api_key=very-secret-token-value\n" +
    "host startup refused\n";
  process.stderr.write(message, () => process.exit(3));
});
"#;

    const MOCK_INVALID_FRAME_SCRIPT: &str = r#"
process.stdin.once("data", () => {
  process.stdout.write("{\"unexpected\":true}\n");
  setInterval(() => {}, 1000);
});
"#;

    const MOCK_VOICE_ENV_SCRIPT: &str = r#"
import fs from "node:fs";
import path from "node:path";
const keys = [
  "GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION",
  "GAMEBUDDY_VOICE_CAPTURE_ADMISSION",
  "GAMEBUDDY_WINDOWS_INPUT_DEVICE",
  "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE",
  "GAMEBUDDY_MIMO_PERSONA",
];
const env = {};
for (const key of keys) if (process.env[key] !== undefined) env[key] = process.env[key];
fs.mkdirSync(process.env.TEMP, { recursive: true });
fs.writeFileSync(path.join(process.env.TEMP, "voice-env.json"), JSON.stringify({ pid: process.pid, env }));
process.stdin.resume();
setInterval(() => {}, 1000);
"#;

    #[cfg(windows)]
    fn process_is_gone(pid: u32, timeout_ms: u32) -> bool {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};

        // SAFETY: OpenProcess opens the test host pid with synchronize access and returns a checked handle.
        let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return true;
        }
        // SAFETY: WaitForSingleObject waits on the test process handle with a bounded timeout.
        let waited = unsafe { WaitForSingleObject(handle, timeout_ms) };
        // SAFETY: CloseHandle closes the test process handle opened by OpenProcess.
        unsafe {
            let _ = CloseHandle(handle);
        }
        waited == WAIT_OBJECT_0
    }

    #[cfg(windows)]
    fn run_with_mock_generation(
        scratch: &Scratch,
        script: &str,
        timeouts: LaunchTimeouts,
    ) -> (StartupPlan, Option<SidecarProcess>) {
        scratch.write_deployment_manifest();
        let _generation = mock_generation(scratch, script);
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let environment = controlled_environment(scratch);
        let environment_lookup = |name: &str| environment.get(name).cloned();
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment_lookup,
            process_matches: &process_matches,
            timeouts,
        };
        let mut slot = Some(SidecarProcess {
            job: JobObject::new_kill_on_close().expect("create test job object"),
            child: None,
            host_stdin: None,
            voice_gateway: None,
            shutdown_deadlines: None,
        });
        let plan = plan_startup(&request, &mut slot);
        (plan, slot)
    }

    #[cfg(windows)]
    #[test]
    fn legacy_seven_key_preference_launches_voice_before_host_in_sidecar_startup() {
        let scratch = Scratch::new("voice-legacy-preference");
        scratch.write_deployment_manifest();
        let generation = mock_generation(&scratch, MOCK_SUCCESS_SCRIPT);
        install_voice_admission(&generation, MOCK_VOICE_ENV_SCRIPT.as_bytes());
        let layout = scratch.layout();
        let settings = layout.data_root().join("settings");
        fs::create_dir_all(&settings).unwrap();
        let legacy_preference = json!({
            "schemaVersion": 1,
            "revision": 3,
            "disclosureVersion": voice_supervisor::VOICE_DISCLOSURE_CONTRACT,
            "consent": "accepted",
            "decidedAtMs": 1_700_000_000_123_i64,
            "outputDevice": "waveout:2",
            "persona": null,
        });
        fs::write(
            settings.join("player-preference.json"),
            serde_json::to_vec(&legacy_preference).unwrap(),
        )
        .unwrap();
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let environment = controlled_environment(&scratch);
        let environment_lookup = |name: &str| environment.get(name).cloned();
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment_lookup,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts {
                silence_timeout: Duration::from_secs(5),
                ceiling_timeout: Duration::from_secs(10),
                handoff_timeout: Duration::from_secs(5),
            },
        };
        let mut slot = Some(SidecarProcess {
            job: JobObject::new_kill_on_close().expect("create test job object"),
            child: None,
            host_stdin: None,
            voice_gateway: None,
            shutdown_deadlines: None,
        });
        let plan = plan_startup(&request, &mut slot);
        match plan {
            StartupPlan::BootstrapReady { .. } => {}
            StartupPlan::ErrorHtml(html) => panic!("expected BootstrapReady, got: {html}"),
            StartupPlan::HostRunning => panic!("expected BootstrapReady, got HostRunning"),
        }
        let env_path = scratch.root.join("Temp").join("voice-env.json");
        for _ in 0..200 {
            if env_path.is_file() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let observed: Value = serde_json::from_slice(
            &fs::read(&env_path).expect("voice gateway wrote its launch environment before host"),
        )
        .unwrap();
        assert_eq!(
            observed["env"]["GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"],
            json!(voice_supervisor::VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE)
        );
        assert!(
            observed["env"]
                .get("GAMEBUDDY_VOICE_CAPTURE_ADMISSION")
                .is_none()
        );
        assert!(
            observed["env"]
                .get("GAMEBUDDY_WINDOWS_INPUT_DEVICE")
                .is_none()
        );
        assert_eq!(
            observed["env"]["GAMEBUDDY_WINDOWS_OUTPUT_DEVICE"],
            json!("waveout:2")
        );
        let voice_pid = observed["pid"]
            .as_u64()
            .and_then(|pid| u32::try_from(pid).ok())
            .expect("voice pid fits u32");
        let host_pid = slot.as_ref().unwrap().child.as_ref().unwrap().id();
        drop(slot.take());
        assert!(
            process_is_gone(voice_pid, 5_000),
            "voice process {voice_pid} survived SidecarProcess drop"
        );
        assert!(
            process_is_gone(host_pid, 5_000),
            "host process {host_pid} survived SidecarProcess drop"
        );
    }

    #[cfg(windows)]
    #[test]
    fn spawn_mock_host_completes_bootstrap_and_job_drop_cleans_child_tree() {
        let scratch = Scratch::new("spawn-success");
        let timeouts = LaunchTimeouts {
            silence_timeout: Duration::from_secs(5),
            ceiling_timeout: Duration::from_secs(10),
            handoff_timeout: Duration::from_secs(5),
        };
        let (plan, mut slot) = run_with_mock_generation(&scratch, MOCK_SUCCESS_SCRIPT, timeouts);
        let (clean_url, cookie, ptt_control_pipe, expected_host_pid) = match plan {
            StartupPlan::BootstrapReady {
                clean_url,
                cookie,
                ptt_control_pipe,
                expected_host_pid,
                ..
            } => (clean_url, cookie, ptt_control_pipe, expected_host_pid),
            StartupPlan::ErrorHtml(html) => panic!("expected BootstrapReady, got: {html}"),
            StartupPlan::HostRunning => panic!("expected BootstrapReady, got HostRunning"),
        };
        let ptt_control_pipe = ptt_control_pipe.expect("spawned host ptt control pipe");
        assert!(crate::ptt_hotkey::is_valid_ptt_control_pipe_path(
            &ptt_control_pipe
        ));
        let expected_host_pid = expected_host_pid.expect("spawned host pid");
        assert!(clean_url.starts_with("http://127.0.0.1:"));
        assert!(clean_url.ends_with("/#profile=composed-reference-game"));
        assert!(!clean_url.contains("boot="));
        assert_eq!(cookie.name(), bootstrap::SESSION_COOKIE_NAME);
        assert_eq!(
            cookie.value_for_webview_injection(),
            "test-cookie-value-123456"
        );
        assert!(!cookie.secure());
        let process = slot.as_ref().expect("sidecar process is retained");
        let child = process.child.as_ref().expect("host child is retained");
        let pid = child.id();
        assert_eq!(expected_host_pid, pid);
        assert!(process.host_stdin.is_some());
        assert!(child.wait(0).expect("probe child").is_none());
        drop(slot.take());
        assert!(
            process_is_gone(pid, 5_000),
            "spawned host process {pid} survived SidecarProcess drop"
        );
    }

    #[cfg(windows)]
    #[test]
    fn handshake_timeout_kills_spawned_host_and_returns_error_html() {
        let scratch = Scratch::new("spawn-timeout");
        let timeouts = LaunchTimeouts {
            silence_timeout: Duration::from_millis(500),
            ceiling_timeout: Duration::from_secs(2),
            handoff_timeout: Duration::from_millis(500),
        };
        let (plan, slot) = run_with_mock_generation(&scratch, MOCK_TIMEOUT_SCRIPT, timeouts);
        let html = assert_error_html(plan);
        assert!(html.contains(LAUNCH_FAILED_HEADING));
        assert!(html.contains("host_bootstrap_timeout"));
        assert!(html.contains("id=\"gb-copy-button\""));
        assert!(html.contains("<details>"));
        assert!(slot.is_none(), "failed launch must close the sidecar job");
        let pid_text = fs::read_to_string(
            scratch
                .program
                .join("generations")
                .join(GENERATION)
                .join("bootstrap")
                .join("entry")
                .join("mock-host.pid"),
        )
        .expect("mock host wrote its pid");
        let pid = pid_text.trim().parse::<u32>().expect("valid host pid");
        assert!(
            process_is_gone(pid, 5_000),
            "timed-out host process {pid} survived cleanup"
        );
    }

    #[cfg(windows)]
    #[test]
    fn handshake_child_exit_redacts_stderr_and_returns_error_html() {
        let scratch = Scratch::new("spawn-stderr");
        let timeouts = LaunchTimeouts {
            silence_timeout: Duration::from_secs(5),
            ceiling_timeout: Duration::from_secs(10),
            handoff_timeout: Duration::from_secs(5),
        };
        let (plan, slot) = run_with_mock_generation(&scratch, MOCK_STDERR_FAILURE_SCRIPT, timeouts);
        let html = assert_error_html(plan);
        assert!(html.contains(LAUNCH_FAILED_HEADING));
        assert!(html.contains("host_runtime_unavailable"));
        assert!(html.contains("api_key=&lt;redacted&gt;") || html.contains("api_key=<redacted>"));
        assert!(!html.contains("very-secret-token-value"));
        assert!(!html.contains("supersecret-bearer-0123456789"));
        assert!(html.contains("host startup refused"));
        assert!(html.contains("<details>"));
        assert!(slot.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn handshake_invalid_frame_returns_error_html_and_kills_child() {
        let scratch = Scratch::new("spawn-invalid-frame");
        let timeouts = LaunchTimeouts {
            silence_timeout: Duration::from_secs(5),
            ceiling_timeout: Duration::from_secs(10),
            handoff_timeout: Duration::from_secs(5),
        };
        let (plan, slot) = run_with_mock_generation(&scratch, MOCK_INVALID_FRAME_SCRIPT, timeouts);
        let html = assert_error_html(plan);
        assert!(html.contains(LAUNCH_FAILED_HEADING));
        assert!(html.contains("host_bootstrap_frame_invalid"));
        assert!(html.contains("acknowledgement field is missing: schema"));
        assert!(slot.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn fresh_install_without_preexisting_deployment_manifest_mints_identity_and_clears_staging_after_ack()
     {
        let scratch = Scratch::new("fresh-install-no-manifest");
        let _generation = mock_generation(&scratch, MOCK_SUCCESS_SCRIPT);
        let program = scratch.program_text();
        let local = scratch.local_text();
        let discovery = scratch.root.join("no-discovery.json");
        let environment = controlled_environment(&scratch);
        let environment_lookup = |name: &str| environment.get(name).cloned();
        let process_matches = |_: u32, _: u64| false;
        let request = StartupRequest {
            program_root: Some(&program),
            local_application_data: Some(&local),
            discovery_path: Some(&discovery),
            registration_error: None,
            now_unix_ms: 1_700_000_010_000,
            environment: &environment_lookup,
            process_matches: &process_matches,
            timeouts: LaunchTimeouts {
                silence_timeout: Duration::from_secs(5),
                ceiling_timeout: Duration::from_secs(10),
                handoff_timeout: Duration::from_secs(5),
            },
        };
        let mut slot = Some(SidecarProcess {
            job: JobObject::new_kill_on_close().expect("create test job object"),
            child: None,
            host_stdin: None,
            voice_gateway: None,
            shutdown_deadlines: None,
        });
        let plan = plan_startup(&request, &mut slot);
        match plan {
            StartupPlan::BootstrapReady { .. } => {}
            StartupPlan::ErrorHtml(html) => panic!("expected BootstrapReady, got: {html}"),
            StartupPlan::HostRunning => panic!("expected BootstrapReady, got HostRunning"),
        }
        let layout = scratch.layout();
        assert!(
            layout
                .operational_root()
                .join(DEPLOYMENT_MANIFEST_FILE_NAME)
                .is_file()
        );
        assert!(
            layout
                .data_root()
                .join(companion_switch::IDENTITY_FILE_NAME)
                .is_file()
        );
        assert!(
            !layout
                .data_root()
                .join("deployment-first-run-staging.json")
                .exists(),
            "first-run staging marker must be cleared once Host acknowledges bootstrap"
        );
        drop(slot.take());
    }

    #[cfg(windows)]
    #[test]
    fn mock_node_runtime_is_exercised_by_spawn_tests() {
        let node = node_executable();
        assert!(node.is_file());
        let output = Command::new(node)
            .args(["-e", "process.stdout.write('ok')"])
            .output()
            .expect("probe node executable");
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout), "ok");
    }

    #[test]
    fn dev_browser_hook_is_strictly_gated_on_exact_one_and_rejects_empty_commands() {
        for disabled in [
            None,
            Some(""),
            Some("0"),
            Some("true"),
            Some("1 "),
            Some(" 1"),
        ] {
            let env = |name: &str| match name {
                DEV_BROWSER_HOOK_ENABLE_ENV => disabled.map(str::to_owned),
                DEV_BROWSER_HOOK_COMMAND_ENV => Some(r"C:\never-should-run.exe".to_owned()),
                _ => None,
            };
            assert!(!dev_browser_hook_enabled(&env));
            assert_eq!(dev_browser_hook_command(&env), None);
        }

        for empty_cmd in [None, Some(""), Some("   ")] {
            let env = |name: &str| match name {
                DEV_BROWSER_HOOK_ENABLE_ENV => Some("1".to_owned()),
                DEV_BROWSER_HOOK_COMMAND_ENV => empty_cmd.map(str::to_owned),
                _ => None,
            };
            assert!(dev_browser_hook_enabled(&env));
            assert_eq!(dev_browser_hook_command(&env), Some(None));
        }

        let enabled = |name: &str| match name {
            DEV_BROWSER_HOOK_ENABLE_ENV => Some("1".to_owned()),
            DEV_BROWSER_HOOK_COMMAND_ENV => Some(r" C:\url-capture.exe ".to_owned()),
            _ => None,
        };
        assert_eq!(
            dev_browser_hook_command(&enabled),
            Some(Some(r"C:\url-capture.exe".to_owned()))
        );
        assert!(!invoke_dev_browser_hook(
            None,
            "http://127.0.0.1:41234/#profile=composed-reference-game&boot=0123456789abcdef"
        ));
    }
}
