#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod bootstrap;
mod brand_icon;
mod companion_switch;
mod consent_revocation;
mod diag_log;
mod handoff;
mod instance;
mod job;
mod layout;
#[cfg(test)]
mod parser_proptests;
mod ptt_hotkey;
#[cfg(windows)]
mod raii;
mod release_manifest;
mod rollback;
mod runtime_supervisor;
mod sha256;
mod sidecar_launch;
mod tray_policy;
mod update;
mod voice_supervisor;
mod webview_permission;
mod webview_policy;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use bootstrap::{
    BootstrapClient, BootstrapError, BootstrapSession, SessionCookie, parse_launch_url,
    render_native_error_html,
};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "gamebuddy-tray";
const TRAY_OPEN_ID: &str = "tray-open";
const TRAY_LAUNCH_REGISTERED_GAME_ID: &str = "tray-launch-registered-game";
const TRAY_HIDE_ID: &str = "tray-hide-to-tray";
const TRAY_QUIT_ID: &str = "tray-quit";
const RENEWAL_COOLDOWN: Duration = Duration::from_secs(10);
const MAX_CONSECUTIVE_RENEWAL_ATTEMPTS: u32 = 3;
const RENEWAL_TIMEOUT: Duration = Duration::from_secs(5);
const TRAY_BRAND_ICON_FRAME_INTERVAL: Duration = Duration::from_millis(350);
const TRAY_BRAND_ICON_PREFERENCE_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RenewalRoute {
    Spawned {
        discovery_path: PathBuf,
        local_application_data: PathBuf,
        controlled_node_path: PathBuf,
        data_root: PathBuf,
        expected_host_pid: u32,
    },
    AttachedExternal,
}

pub(crate) enum StartupPlan {
    BootstrapReady {
        clean_url: String,
        cookie: SessionCookie,
        renewal: Box<RenewalRoute>,
        ptt_control_pipe: Option<String>,
        expected_host_pid: Option<u32>,
        revocation_token: Option<String>,
        operational_root: Option<PathBuf>,
    },
    HostRunning,
    ErrorHtml(String),
}

struct PendingStartup(Mutex<Option<StartupPlan>>);

struct SidecarJob(Mutex<Option<sidecar_launch::SidecarProcess>>);

struct CloseHintState {
    shown_hide_hint: AtomicBool,
}

struct PttHotkeyState {
    controller: Arc<Mutex<ptt_hotkey::PttHotkeyController>>,
    hook: Mutex<Option<ptt_hotkey::HookGuard>>,
    sender: Arc<ptt_hotkey::PttControlSender>,
}

impl PttHotkeyState {
    fn release_if_held(&self, now_ms: u64) {
        if let Ok(mut controller) = self.controller.lock() {
            let _ = controller.release_if_held(now_ms);
        }
    }

    fn disable(&self, now_ms: u64) {
        if let Ok(mut slot) = self.hook.lock() {
            let _ = slot.take();
        }
        if let Ok(mut controller) = self.controller.lock() {
            let _ = controller.disable(now_ms);
            let _ = controller.set_hook_status(ptt_hotkey::HookStatus::Stopped, now_ms);
        }
        self.sender.shutdown();
    }

    fn rebind(&self, binding: ptt_hotkey::PttBinding, now_ms: u64) {
        let changed = if let Ok(mut controller) = self.controller.lock() {
            if controller.binding() == binding {
                false
            } else {
                let _ = controller.set_binding(binding, now_ms);
                true
            }
        } else {
            false
        };
        if changed {
            ptt_hotkey::update_keyboard_hook_binding(binding);
            eprintln!(
                "{{\"event\":\"ptt_hotkey_rebound\",\"binding\":\"{}\"}}",
                binding.format_string()
            );
        }
    }
}

fn read_configured_ptt_binding(preference_path: &std::path::Path) -> ptt_hotkey::PttBinding {
    let Ok(preference) = voice_supervisor::read_voice_preference(preference_path) else {
        return ptt_hotkey::PttBinding::default();
    };
    let Some(raw) = preference.ptt_hotkey.as_deref() else {
        return ptt_hotkey::PttBinding::default();
    };
    match ptt_hotkey::PttBinding::parse_hotkey_string(raw) {
        Ok(binding) => binding,
        Err(error) => {
            eprintln!(
                "{{\"event\":\"ptt_hotkey_invalid\",\"value\":\"{raw}\",\"reason\":\"{error}\"}}"
            );
            ptt_hotkey::PttBinding::default()
        }
    }
}

struct ConsentMonitorState {
    handle: Mutex<Option<consent_revocation::ConsentRevocationMonitorHandle>>,
}

impl ConsentMonitorState {
    fn new() -> Self {
        Self {
            handle: Mutex::new(None),
        }
    }

    fn store(&self, handle: consent_revocation::ConsentRevocationMonitorHandle) {
        match self.handle.lock() {
            Ok(mut slot) => {
                if let Some(previous) = slot.take() {
                    previous.shutdown();
                }
                *slot = Some(handle);
            }
            Err(_) => handle.shutdown(),
        }
    }

    fn shutdown(&self) {
        if let Ok(mut slot) = self.handle.lock()
            && let Some(handle) = slot.take()
        {
            handle.shutdown();
        }
    }
}

struct WebViewForcedStopActuator {
    window: WebviewWindow,
}

impl consent_revocation::ForcedStopActuator for WebViewForcedStopActuator {
    fn trigger_forced_stop(
        &self,
        permission_state: &Arc<webview_permission::WebViewPermissionState>,
        now_unix_ms: u64,
        reason: &str,
    ) -> webview_permission::ForcedStopDiagnostics {
        webview_permission::trigger_forced_stop_and_teardown(
            &self.window,
            permission_state,
            now_unix_ms,
            reason,
        )
    }
}

struct SidecarVoiceAdmissionControl {
    app: tauri::AppHandle,
}

impl voice_supervisor::VoiceAdmissionControl for SidecarVoiceAdmissionControl {
    fn apply_live_admissions(
        &self,
        admissions: voice_supervisor::VoiceAdmissions,
        now_unix_ms: i64,
    ) -> voice_supervisor::VoiceSupervisorTransition {
        let state = self.app.state::<SidecarJob>();
        if let Ok(mut slot) = state.0.lock()
            && let Some(supervisor) = slot
                .as_mut()
                .and_then(|process| process.voice_gateway.as_mut())
        {
            return supervisor.apply_live_admissions(admissions, now_unix_ms);
        }
        if admissions.any() {
            return voice_supervisor::VoiceSupervisorTransition::unavailable(admissions);
        }
        voice_supervisor::VoiceSupervisorTransition::new(
            voice_supervisor::VoiceSupervisorAction::NoAdmission,
            admissions,
            false,
        )
    }

    fn recover_if_needed(
        &self,
        now_unix_ms: i64,
    ) -> Option<voice_supervisor::VoiceSupervisorTransition> {
        let state = self.app.state::<SidecarJob>();
        let mut slot = state.0.lock().ok()?;
        let supervisor = slot.as_mut()?.voice_gateway.as_mut()?;
        Some(supervisor.recover_after_gateway_exit(now_unix_ms))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RenewalResponseDecision {
    Ignore,
    SuppressedCooldown,
    Trigger,
    Exhausted,
}

struct RenewalThrottle {
    last_attempt: Option<Instant>,
    consecutive_attempts: u32,
    locked_out: bool,
}

impl RenewalThrottle {
    fn new() -> Self {
        Self {
            last_attempt: None,
            consecutive_attempts: 0,
            locked_out: false,
        }
    }

    fn on_response(
        &mut self,
        response_uri: &str,
        status: u16,
        active_origin: Option<&str>,
        now: Instant,
    ) -> RenewalResponseDecision {
        if !response_is_active_loopback_401(response_uri, status, active_origin) {
            return RenewalResponseDecision::Ignore;
        }
        if self.locked_out {
            return RenewalResponseDecision::Exhausted;
        }
        if let Some(last) = self.last_attempt
            && now.saturating_duration_since(last) < RENEWAL_COOLDOWN
        {
            return RenewalResponseDecision::SuppressedCooldown;
        }
        if self.consecutive_attempts >= MAX_CONSECUTIVE_RENEWAL_ATTEMPTS {
            self.locked_out = true;
            return RenewalResponseDecision::Exhausted;
        }
        self.consecutive_attempts += 1;
        self.last_attempt = Some(now);
        RenewalResponseDecision::Trigger
    }

    fn record_success(&mut self) {
        self.consecutive_attempts = 0;
        self.locked_out = false;
    }
}

fn response_is_active_loopback_401(
    response_uri: &str,
    status: u16,
    active_origin: Option<&str>,
) -> bool {
    if status != 401 {
        return false;
    }
    let Some(active_origin) = active_origin else {
        return false;
    };
    let Some(response_origin) = webview_policy::loopback_origin_from_url(response_uri) else {
        return false;
    };
    response_origin == active_origin
}

struct RenewalRuntime {
    route: RenewalRoute,
    active_origin: Arc<Mutex<Option<String>>>,
    throttle: Mutex<RenewalThrottle>,
    in_flight: AtomicBool,
}

impl RenewalRuntime {
    fn new(route: RenewalRoute, active_origin: Arc<Mutex<Option<String>>>) -> Self {
        Self {
            route,
            active_origin,
            throttle: Mutex::new(RenewalThrottle::new()),
            in_flight: AtomicBool::new(false),
        }
    }

    fn evaluate_response(
        &self,
        response_uri: &str,
        status: u16,
        active_origin: Option<&str>,
        now: Instant,
    ) -> RenewalResponseDecision {
        match self.throttle.lock() {
            Ok(mut throttle) => throttle.on_response(response_uri, status, active_origin, now),
            Err(_) => RenewalResponseDecision::Exhausted,
        }
    }

    fn record_success(&self) {
        if let Ok(mut throttle) = self.throttle.lock() {
            throttle.record_success();
        }
    }
}

fn unix_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn obtain_renewal_session(
    route: &RenewalRoute,
    expected_origin: &str,
) -> Result<BootstrapSession, handoff::RenewalError> {
    match route {
        RenewalRoute::Spawned {
            discovery_path,
            local_application_data,
            controlled_node_path,
            data_root,
            expected_host_pid,
        } => {
            let bytes = std::fs::read(discovery_path).map_err(|_| {
                handoff::RenewalError::new(
                    "renewal_discovery_unavailable",
                    "active spawned host discovery record is unavailable",
                )
            })?;
            let context = instance::DiscoveryContext {
                local_application_data,
                controlled_generation_node_path: controlled_node_path,
                allow_dev_attach: false,
                now_unix_ms: unix_ms_now(),
            };
            let record = instance::parse_and_validate_discovery_record(&bytes, &context).map_err(
                |error| {
                    handoff::RenewalError::new(
                        "renewal_discovery_invalid",
                        format!("active spawned host discovery record is invalid: {error}"),
                    )
                },
            )?;
            if record.owner != instance::DiscoveryOwner::Spawned
                || record.pid != *expected_host_pid
                || !layout::same_windows_path(&record.root, data_root)
            {
                return Err(handoff::RenewalError::new(
                    "renewal_discovery_mismatch",
                    format!(
                        "discovery record (owner={}, pid={}) does not match the active spawned host",
                        record.owner.as_str(),
                        record.pid
                    ),
                ));
            }
            let request_id = handoff::new_renewal_request_id();
            handoff::renew_bootstrap_session(
                &record.handoff_control_pipe,
                *expected_host_pid,
                expected_origin,
                &request_id,
                RENEWAL_TIMEOUT,
            )
        }
        RenewalRoute::AttachedExternal => Err(handoff::RenewalError::new(
            "renewal_unsupported_attached_external_host",
            "attached external host does not expose a launcher-owned renewal control pipe",
        )),
    }
}

fn parse_registered_game_args(args: &[String]) -> Option<tray_policy::RegisteredGame> {
    let mut uri = None;
    let mut label = None;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--registered-game-uri" => {
                index += 1;
                uri = Some(args.get(index).cloned()?);
            }
            "--registered-game-label" => {
                index += 1;
                label = Some(args.get(index).cloned()?);
            }
            _ => {}
        }
        index += 1;
    }
    match uri {
        Some(uri) => tray_policy::RegisteredGame::new(label.as_deref(), uri.trim()).ok(),
        None => tray_policy::RegisteredGame::from_environment(),
    }
}

fn build_startup_plan(
    args: impl Iterator<Item = String>,
    sidecar_process: &mut Option<sidecar_launch::SidecarProcess>,
) -> StartupPlan {
    let mut launch_url = None;
    let mut args = args;
    while let Some(argument) = args.next() {
        if argument == "--launch-url" {
            match args.next() {
                Some(value) => launch_url = Some(value),
                None => {
                    return StartupPlan::ErrorHtml(render_native_error_html(
                        &BootstrapError::LaunchUrl(bootstrap::LaunchUrlError::Malformed(
                            "--launch-url requires a value",
                        )),
                    ));
                }
            }
        }
    }

    let Some(launch_url) = launch_url else {
        return sidecar_launch::plan_no_arg_startup(sidecar_process);
    };
    let parsed = match parse_launch_url(&launch_url) {
        Ok(parsed) => parsed,
        Err(error) => {
            diag_log::log_event(
                "error",
                "main",
                "launch_url_rejected",
                Some(&error.to_string()),
            );
            return StartupPlan::ErrorHtml(render_native_error_html(&BootstrapError::LaunchUrl(
                error,
            )));
        }
    };
    match BootstrapClient::no_proxy().bootstrap(&parsed) {
        Ok(session) => StartupPlan::BootstrapReady {
            clean_url: session.clean_url,
            cookie: session.cookie,
            renewal: Box::new(RenewalRoute::AttachedExternal),
            ptt_control_pipe: None,
            expected_host_pid: None,
            revocation_token: None,
            operational_root: None,
        },
        Err(error) => {
            diag_log::log_event(
                "error",
                "main",
                "bootstrap_failed",
                Some(&error.to_string()),
            );
            StartupPlan::ErrorHtml(render_native_error_html(&error))
        }
    }
}

fn html_data_url(html: &str) -> String {
    let mut url = String::from("data:text/html;charset=utf-8,");
    for byte in html.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            url.push(byte as char);
        } else {
            url.push_str(&format!("%{byte:02X}"));
        }
    }
    url
}

fn clear_error_data_url(allowed_error_data_url: &Arc<Mutex<Option<String>>>) {
    if let Ok(mut slot) = allowed_error_data_url.lock() {
        *slot = None;
    }
}

fn navigate_to_error_html(
    window: &WebviewWindow,
    allowed_error_data_url: &Arc<Mutex<Option<String>>>,
    html: &str,
) {
    clear_error_data_url(allowed_error_data_url);
    if let Ok(url) = tauri::Url::parse(&html_data_url(html)) {
        if let Ok(mut slot) = allowed_error_data_url.lock() {
            *slot = Some(url.as_str().to_owned());
        }
        let _ = window.navigate(url);
    }
}

fn tray_icon_image(rgba: Vec<u8>) -> Image<'static> {
    Image::new_owned(rgba, 32, 32)
}

#[cfg(windows)]
fn resolve_installed_roots() -> Option<layout::RootLayout> {
    let registration = layout::read_current_user_root_registration().ok()?;
    let local_application_data = std::env::var("LOCALAPPDATA").ok()?;
    layout::derive(&registration, &local_application_data).ok()
}

#[cfg(not(windows))]
fn resolve_installed_roots() -> Option<layout::RootLayout> {
    None
}

fn webview_data_directory_for_layout(root_layout: &layout::RootLayout) -> PathBuf {
    root_layout.data_root().join("EBWebView")
}

struct TrayBrandIconInner {
    animator: brand_icon::BrandIconAnimator,
    last_variant_check: Instant,
}

struct TrayBrandIconState {
    inner: Mutex<TrayBrandIconInner>,
    preference_root: Option<PathBuf>,
}

impl TrayBrandIconState {
    fn new(variant: brand_icon::BrandIconVariant, preference_root: Option<PathBuf>) -> Self {
        let mut animator = brand_icon::BrandIconAnimator::new(brand_icon::BrandIconVariant::Core);
        let _ = animator.set_variant(variant);
        let _ = animator.set_thinking(false);
        Self {
            inner: Mutex::new(TrayBrandIconInner {
                animator,
                last_variant_check: Instant::now(),
            }),
            preference_root,
        }
    }

    fn current_frame_rgba(&self) -> Vec<u8> {
        match self.inner.lock() {
            Ok(inner) => inner.animator.current_frame_rgba(),
            Err(_) => brand_icon::idle_frame_rgba(brand_icon::BrandIconVariant::Core),
        }
    }

    fn tick(&self, app: &tauri::AppHandle) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        let now = Instant::now();
        if let Some(root) = self.preference_root.as_deref()
            && now.saturating_duration_since(inner.last_variant_check)
                >= TRAY_BRAND_ICON_PREFERENCE_INTERVAL
        {
            inner.last_variant_check = now;
            let variant = brand_icon::read_brand_icon_variant_from_operational_root(root);
            if inner.animator.variant() != variant && inner.animator.set_variant(variant).is_some()
            {
                eprintln!(
                    "{{\"event\":\"tray_brand_icon_variant\",\"variant\":\"{}\"}}",
                    variant.as_str()
                );
                let _ = apply_tray_brand_icon_frame(app, &inner.animator);
            }
        }
        if inner.animator.thinking() {
            if inner.animator.advance().is_some() {
                let _ = apply_tray_brand_icon_frame(app, &inner.animator);
            }
        } else if inner.animator.set_thinking(false).is_some() {
            let _ = apply_tray_brand_icon_frame(app, &inner.animator);
        }
    }
}

fn apply_tray_brand_icon_frame(
    app: &tauri::AppHandle,
    animator: &brand_icon::BrandIconAnimator,
) -> bool {
    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return false;
    };
    tray.set_icon(Some(tray_icon_image(animator.current_frame_rgba())))
        .is_ok()
}

fn spawn_tray_brand_icon_animation(app: tauri::AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("tray-brand-icon".to_owned())
        .spawn(move || {
            loop {
                std::thread::sleep(TRAY_BRAND_ICON_FRAME_INTERVAL);
                let state = app.state::<TrayBrandIconState>();
                state.tick(&app);
            }
        });
    if let Err(error) = spawned {
        eprintln!("tray brand icon animation thread unavailable: {error}");
    }
}

struct ShellTrayActions {
    app: tauri::AppHandle,
    window: WebviewWindow,
}

impl tray_policy::TrayActionHandler for ShellTrayActions {
    fn open_presentation(&mut self) -> bool {
        let shown = self.window.show().is_ok();
        let unminimized = self.window.unminimize().is_ok();
        let focused = self.window.set_focus().is_ok();
        shown && unminimized && focused
    }

    fn hide_to_tray(&mut self) {
        let _ = self.window.hide();
    }

    fn launch_game(&mut self, target: &tray_policy::GameLaunchUri) -> bool {
        let Ok(validated) = tray_policy::registered_game_launch_uri(target.as_str()) else {
            return false;
        };
        launch_registered_uri(validated.as_str())
    }

    fn stop_epoch(&mut self) -> bool {
        self.app.state::<Arc<ConsentMonitorState>>().shutdown();
        let process = self
            .app
            .state::<SidecarJob>()
            .0
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(mut process) = process {
            if let Some(child) = process.child.as_ref() {
                let (declared, margin) = process.shutdown_deadlines.unwrap_or((8_000, 2_000));
                let budget = runtime_supervisor::ShutdownBudget::new(declared, margin);
                drop(process.host_stdin.take());
                let mut exited = false;
                let remaining = budget.remaining_ms();
                if remaining > 0 {
                    let wait_ms = budget.take(remaining);
                    if let Ok(Some(_)) = child.wait(wait_ms) {
                        exited = true;
                    }
                }
                if !exited {
                    let _ = child.terminate();
                    let _ = child.wait(5_000);
                }
                eprintln!(
                    "{{\"event\":\"sidecar_shutdown\",\"declaredMs\":{},\"marginMs\":{},\"limitMs\":{},\"consumedMs\":{},\"remainingMs\":{},\"exited\":{}}}",
                    budget.declared_ms(),
                    budget.margin_ms(),
                    budget.limit_ms(),
                    budget.consumed_ms(),
                    budget.remaining_ms(),
                    exited
                );
            }
            drop(process.voice_gateway.take());
            drop(process);
        }
        self.app.state::<PttHotkeyState>().disable(unix_ms_now());
        self.app.exit(0);
        true
    }
}

#[cfg(windows)]
fn launch_registered_uri(uri: &str) -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let target: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: ShellExecuteW receives NUL-terminated verb and target strings and null parameter and directory pointers.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    result as isize > 32
}

#[cfg(not(windows))]
fn launch_registered_uri(uri: &str) -> bool {
    let _ = uri;
    false
}

fn dispatch_tray_intent(app: &tauri::AppHandle, intent: tray_policy::TrayIntent) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let policy = app.state::<tray_policy::TrayPolicy>();
    let mut actions = ShellTrayActions {
        app: app.clone(),
        window,
    };
    let outcome = policy.dispatch(intent, &mut actions);
    if !matches!(outcome.intent, tray_policy::TrayIntent::Quit)
        && let Some(tray) = app.tray_by_id(TRAY_ICON_ID)
    {
        let _ = tray.set_tooltip(Some(outcome.tooltip.as_str()));
    }
}

#[cfg(windows)]
const TRAY_ICON_UID: u32 = 1;

#[cfg(windows)]
fn copy_utf16_field(text: &str, slots: &mut [u16]) {
    if slots.is_empty() {
        return;
    }
    let limit = slots.len() - 1;
    for (slot, unit) in slots.iter_mut().zip(text.encode_utf16()).take(limit) {
        *slot = unit;
    }
}

#[cfg(windows)]
fn show_tray_balloon(app: &tauri::AppHandle, title: &str, body: &str) -> bool {
    use std::mem::size_of;
    use windows_sys::Win32::UI::Shell::{
        NIF_INFO, NIIF_INFO, NIM_MODIFY, NOTIFYICONDATAW, Shell_NotifyIconW,
    };

    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return false;
    };
    let Ok(hwnd) = tray.with_inner_tray_icon(|inner| inner.window_handle() as usize) else {
        return false;
    };
    let mut data = NOTIFYICONDATAW {
        cbSize: u32::try_from(size_of::<NOTIFYICONDATAW>()).unwrap_or(0),
        hWnd: hwnd as _,
        uID: TRAY_ICON_UID,
        uFlags: NIF_INFO,
        dwInfoFlags: NIIF_INFO,
        ..Default::default()
    };
    copy_utf16_field(title, &mut data.szInfoTitle);
    copy_utf16_field(body, &mut data.szInfo);
    // SAFETY: Shell_NotifyIconW receives an initialized NOTIFYICONDATAW whose handle and buffers were filled in this scope.
    unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
}

fn handle_tray_menu(app: &tauri::AppHandle, menu_id: &str) {
    let intent = match menu_id {
        TRAY_OPEN_ID => tray_policy::TrayIntent::Open,
        TRAY_LAUNCH_REGISTERED_GAME_ID => tray_policy::TrayIntent::StartGame,
        TRAY_HIDE_ID => tray_policy::TrayIntent::HideToTray,
        TRAY_QUIT_ID => tray_policy::TrayIntent::Quit,
        _ => return,
    };
    dispatch_tray_intent(app, intent);
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, TRAY_OPEN_ID, "打开主界面", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, TRAY_HIDE_ID, "隐藏到托盘", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, TRAY_QUIT_ID, "退出", true, None::<&str>)?;
    let launch_label = app
        .state::<tray_policy::TrayPolicy>()
        .launch_label()
        .map(str::to_owned);
    let menu = match launch_label {
        Some(label) => {
            let start_game = MenuItem::with_id(
                app,
                TRAY_LAUNCH_REGISTERED_GAME_ID,
                label.as_str(),
                true,
                None::<&str>,
            )?;
            Menu::with_items(app, &[&open, &start_game, &hide, &separator, &quit])?
        }
        None => Menu::with_items(app, &[&open, &hide, &separator, &quit])?,
    };
    let initial_frame_rgba = app.state::<TrayBrandIconState>().current_frame_rgba();
    let _tray = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(tray_icon_image(initial_frame_rgba))
        .tooltip(tray_policy::truncate_tooltip(tray_policy::DEFAULT_STATUS))
        .menu(&menu)
        .on_menu_event(|app, event| handle_tray_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => dispatch_tray_intent(tray.app_handle(), tray_policy::TrayIntent::Open),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

#[cfg(windows)]
fn install_webview_guards(
    window: &WebviewWindow,
    active_origin: Arc<Mutex<Option<String>>>,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
    renewal: Arc<RenewalRuntime>,
) -> std::io::Result<()> {
    let renewal_window = window.clone();
    window
        .with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            if let Err(reason) = attach_webview_guards(
                controller,
                active_origin,
                allowed_error_data_url,
                renewal,
                renewal_window,
            ) {
                eprintln!("WebView2 security guard setup failed: {reason}");
            }
        })
        .map_err(|error| std::io::Error::other(format!("WebView2 guard dispatch failed: {error}")))
}

#[cfg(not(windows))]
fn install_webview_guards(
    _window: &WebviewWindow,
    _active_origin: Arc<Mutex<Option<String>>>,
    _allowed_error_data_url: Arc<Mutex<Option<String>>>,
    _renewal: Arc<RenewalRuntime>,
) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
fn report_renewal_failure(
    window: &WebviewWindow,
    allowed_error_data_url: &Arc<Mutex<Option<String>>>,
    error: &handoff::RenewalError,
) {
    eprintln!(
        "{{\"event\":\"session_renewal\",\"status\":\"failed\",\"code\":\"{}\"}}",
        error.code
    );
    let html = bootstrap::render_error_page(
        "会话续期失败",
        "会话续期失败，请重启 GameBuddy 或外部 Host。",
        &[
            ("错误代码", error.code.to_owned()),
            ("原因", error.detail.clone()),
        ],
    );
    navigate_to_error_html(window, allowed_error_data_url, &html);
}

#[cfg(windows)]
fn inject_cookie_via_window(window: &WebviewWindow, cookie: &SessionCookie) -> Result<(), String> {
    use std::sync::mpsc;

    let (sender, receiver) = mpsc::channel();
    let owned_cookie = cookie.clone();
    let dispatched = window.with_webview(move |platform_webview| {
        let result = inject_cookie_into_webview2(platform_webview.controller(), &owned_cookie);
        let _ = sender.send(result);
    });
    if let Err(error) = dispatched {
        return Err(format!("WebView2 dispatch failed: {error}"));
    }
    match receiver.recv_timeout(Duration::from_secs(5)) {
        Ok(result) => result,
        Err(_) => Err("WebView2 cookie injection did not complete in time".to_owned()),
    }
}

#[cfg(windows)]
fn spawn_renewal_attempt(
    runtime: Arc<RenewalRuntime>,
    window: WebviewWindow,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
    expected_origin: String,
) {
    let failure_window = window.clone();
    let failure_error_url = Arc::clone(&allowed_error_data_url);
    let failure_runtime = Arc::clone(&runtime);
    let spawned = std::thread::Builder::new()
        .name("session-renewal".to_owned())
        .spawn(move || {
            match obtain_renewal_session(&runtime.route, &expected_origin) {
                Ok(session) => match inject_cookie_via_window(&window, &session.cookie) {
                    Ok(()) => {
                        runtime.record_success();
                        eprintln!("{{\"event\":\"session_renewal\",\"status\":\"renewed\"}}");
                    }
                    Err(reason) => {
                        let error =
                            handoff::RenewalError::new("renewal_cookie_injection_failed", reason);
                        report_renewal_failure(&window, &allowed_error_data_url, &error);
                    }
                },
                Err(error) => {
                    report_renewal_failure(&window, &allowed_error_data_url, &error);
                }
            }
            runtime.in_flight.store(false, Ordering::Release);
        });
    if let Err(error) = spawned {
        let failure = handoff::RenewalError::new(
            "renewal_dispatch_failed",
            format!("session renewal worker could not start: {error}"),
        );
        report_renewal_failure(&failure_window, &failure_error_url, &failure);
        failure_runtime.in_flight.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn attach_webview_guards(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    active_origin: Arc<Mutex<Option<String>>>,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
    renewal: Arc<RenewalRuntime>,
    renewal_window: WebviewWindow,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_2, ICoreWebView2_4};
    use webview2_com::{
        DownloadStartingEventHandler, NavigationStartingEventHandler,
        NewWindowRequestedEventHandler, WebResourceResponseReceivedEventHandler, take_pwstr,
    };
    use windows_core::{Interface, PWSTR};

    // SAFETY: WebView2 event registration uses the live controller interface; returned interfaces and event tokens stay valid in this scope.
    unsafe {
        let core = controller
            .CoreWebView2()
            .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
        let navigation_origin = Arc::clone(&active_origin);
        let navigation_error_url = Arc::clone(&allowed_error_data_url);
        let mut navigation_token = 0_i64;
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let allowed_origin = navigation_origin.lock().ok().and_then(|slot| slot.clone());
                let allowed_error_url = navigation_error_url
                    .lock()
                    .ok()
                    .and_then(|slot| slot.clone());
                if webview_policy::decide_navigation(
                    &uri,
                    allowed_origin.as_deref(),
                    allowed_error_url.as_deref(),
                ) == webview_policy::NavigationDecision::Block
                {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut navigation_token,
        )
        .map_err(|error| format!("NavigationStarting guard unavailable: {error}"))?;

        let mut new_window_token = 0_i64;
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let decision = if args.Uri(&mut uri).is_ok() {
                    webview_policy::decide_new_window(&take_pwstr(uri))
                } else {
                    webview_policy::NavigationDecision::Block
                };
                if decision == webview_policy::NavigationDecision::Block {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut new_window_token,
        )
        .map_err(|error| format!("NewWindowRequested guard unavailable: {error}"))?;

        let core4: ICoreWebView2_4 = core
            .cast()
            .map_err(|error| format!("ICoreWebView2_4 unavailable: {error}"))?;
        let download_origin = Arc::clone(&active_origin);
        let mut download_token = 0_i64;
        core4
            .add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let uri = args.DownloadOperation().ok().and_then(|operation| {
                        let mut uri = PWSTR::null();
                        operation.Uri(&mut uri).ok().map(|_| take_pwstr(uri))
                    });
                    let allowed_origin = download_origin.lock().ok().and_then(|slot| slot.clone());
                    let decision = match uri {
                        Some(uri) => {
                            webview_policy::decide_download(&uri, allowed_origin.as_deref())
                        }
                        None => webview_policy::DownloadDecision::BlockExternal,
                    };
                    if decision == webview_policy::DownloadDecision::BlockExternal {
                        args.SetCancel(true)?;
                        args.SetHandled(true)?;
                    }
                    Ok(())
                })),
                &mut download_token,
            )
            .map_err(|error| format!("DownloadStarting guard unavailable: {error}"))?;

        let response_runtime = Arc::clone(&renewal);
        let response_window = renewal_window;
        let response_error_url = Arc::clone(&allowed_error_data_url);
        let mut response_token = 0_i64;
        let core2: ICoreWebView2_2 = core
            .cast()
            .map_err(|error| format!("ICoreWebView2_2 unavailable: {error}"))?;
        core2
            .add_WebResourceResponseReceived(
                &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let uri = args.Request().ok().and_then(|request| {
                        let mut uri = PWSTR::null();
                        request.Uri(&mut uri).ok().map(|_| take_pwstr(uri))
                    });
                    let status = args.Response().ok().and_then(|response| {
                        let mut code = 0_i32;
                        response
                            .StatusCode(&mut code)
                            .ok()
                            .and_then(|_| u16::try_from(code).ok())
                    });
                    let (Some(uri), Some(status)) = (uri, status) else {
                        return Ok(());
                    };
                    let active_origin = response_runtime
                        .active_origin
                        .lock()
                        .ok()
                        .and_then(|slot| slot.clone());
                    let decision = response_runtime.evaluate_response(
                        &uri,
                        status,
                        active_origin.as_deref(),
                        Instant::now(),
                    );
                    if decision == RenewalResponseDecision::Trigger {
                        let Some(expected_origin) = active_origin else {
                            return Ok(());
                        };
                        if response_runtime
                            .in_flight
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                            .is_ok()
                        {
                            spawn_renewal_attempt(
                                Arc::clone(&response_runtime),
                                response_window.clone(),
                                Arc::clone(&response_error_url),
                                expected_origin,
                            );
                        }
                    }
                    Ok(())
                })),
                &mut response_token,
            )
            .map_err(|error| format!("WebResourceResponseReceived guard unavailable: {error}"))?;
        let _ = (
            navigation_token,
            new_window_token,
            download_token,
            response_token,
        );
    }
    Ok(())
}

#[cfg(windows)]
fn inject_cookie_into_webview2(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    cookie: &SessionCookie,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT, ICoreWebView2_13, ICoreWebView2Profile5,
    };
    use windows_core::{HSTRING, Interface};

    // SAFETY: WebView2 cookie injection uses the live controller and profile interfaces with checked Windows cookie results.
    unsafe {
        let core = controller
            .CoreWebView2()
            .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
        let core13: ICoreWebView2_13 = core
            .cast()
            .map_err(|error| format!("ICoreWebView2_13 unavailable: {error}"))?;
        let profile = core13
            .Profile()
            .map_err(|error| format!("WebView2 profile unavailable: {error}"))?;
        let profile5: ICoreWebView2Profile5 = profile
            .cast()
            .map_err(|error| format!("ICoreWebView2Profile5 unavailable: {error}"))?;
        let manager = profile5
            .CookieManager()
            .map_err(|error| format!("WebView2 CookieManager unavailable: {error}"))?;
        let name = HSTRING::from(cookie.name());
        let value = HSTRING::from(cookie.value_for_webview_injection());
        let domain = HSTRING::from("127.0.0.1");
        let path = HSTRING::from("/");
        let webview_cookie = manager
            .CreateCookie(&name, &value, &domain, &path)
            .map_err(|error| format!("CreateCookie failed: {error}"))?;
        webview_cookie
            .SetIsHttpOnly(true)
            .map_err(|error| format!("SetIsHttpOnly failed: {error}"))?;
        webview_cookie
            .SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT)
            .map_err(|error| format!("SetSameSite failed: {error}"))?;
        webview_cookie
            .SetIsSecure(cookie.secure())
            .map_err(|error| format!("SetIsSecure failed: {error}"))?;
        manager
            .AddOrUpdateCookie(&webview_cookie)
            .map_err(|error| format!("AddOrUpdateCookie failed: {error}"))?;
    }
    Ok(())
}

fn launch_bootstrapped(
    window: WebviewWindow,
    cookie: SessionCookie,
    clean_url: String,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
) {
    #[cfg(windows)]
    {
        let dispatch_window = window.clone();
        let navigation_window = window.clone();
        let webview_error_url = Arc::clone(&allowed_error_data_url);
        let dispatched = dispatch_window.with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            match inject_cookie_into_webview2(controller, &cookie) {
                Ok(()) => match tauri::Url::parse(&clean_url) {
                    Ok(url) => {
                        clear_error_data_url(&webview_error_url);
                        let _ = navigation_window.navigate(url);
                    }
                    Err(error) => {
                        let html = render_native_error_html(&BootstrapError::Protocol(format!(
                            "sanitized navigation URL rejected: {error}"
                        )));
                        navigate_to_error_html(&navigation_window, &webview_error_url, &html);
                    }
                },
                Err(reason) => {
                    let html = render_native_error_html(&BootstrapError::Protocol(format!(
                        "WebView2 cookie injection failed: {reason}"
                    )));
                    navigate_to_error_html(&navigation_window, &webview_error_url, &html);
                }
            }
        });
        if let Err(error) = dispatched {
            let html = render_native_error_html(&BootstrapError::Protocol(format!(
                "WebView2 dispatch failed: {error}"
            )));
            navigate_to_error_html(&window, &allowed_error_data_url, &html);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, cookie, clean_url, allowed_error_data_url);
    }
}

fn secondary_instance_error_html() -> String {
    bootstrap::render_error_page(
        "GameBuddy 已经在运行",
        "无法唤醒正在运行的 GameBuddy 主界面。请到屏幕右下角托盘图标右键点击 GameBuddy，并选择“退出”，然后再重新打开 GameBuddy。",
        &[
            ("错误代码", "primary_instance_unavailable".to_owned()),
            (
                "原因",
                "secondary invocation could not deliver the bounded open intent to the primary instance"
                    .to_owned(),
            ),
        ],
    )
}

fn create_main_window(
    app: &tauri::AppHandle,
    webview_data_directory: Option<PathBuf>,
    permission_state: &Arc<webview_permission::WebViewPermissionState>,
) -> tauri::Result<WebviewWindow> {
    let window_config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or_else(|| std::io::Error::other("main window config is missing"))?;
    let mut window_builder = tauri::WebviewWindowBuilder::from_config(app, &window_config)?;
    if let Some(data_directory) = webview_data_directory {
        window_builder = window_builder.data_directory(data_directory);
    }
    let window = window_builder.build()?;
    webview_permission::attach_permission_requested_handler(&window, Arc::clone(permission_state))
        .map_err(|error| {
            std::io::Error::other(format!(
                "WebView2 PermissionRequested guard setup failed: {error}"
            ))
        })?;
    Ok(window)
}

fn attach_main_window_close_handler(app: &tauri::AppHandle, window: &WebviewWindow) {
    let window_event_handle = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            window_event_handle
                .state::<PttHotkeyState>()
                .release_if_held(unix_ms_now());
            dispatch_tray_intent(&window_event_handle, tray_policy::TrayIntent::CloseWindowX);
            let hint = window_event_handle.state::<CloseHintState>();
            if !hint.shown_hide_hint.swap(true, Ordering::AcqRel) {
                if let Some(tray) = window_event_handle.tray_by_id(TRAY_ICON_ID) {
                    let _ = tray.set_tooltip(Some(tray_policy::truncate_tooltip(
                        tray_policy::HIDDEN_TO_TRAY_SENTENCE,
                    )));
                }
                #[cfg(windows)]
                {
                    if !show_tray_balloon(
                        &window_event_handle,
                        tray_policy::HIDE_BALLOON_TITLE,
                        tray_policy::HIDE_BALLOON_BODY,
                    ) {
                        eprintln!("托盘气泡提示发送失败，已仅保留托盘图标提示。");
                    }
                }
                eprintln!("GameBuddy 已最小化到托盘；右键托盘图标选择“退出”可彻底退出。");
            }
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let registered_game = parse_registered_game_args(&args);
    if let Some(roots) = resolve_installed_roots() {
        diag_log::init(roots.operational_root());
    }
    diag_log::install_panic_hook();
    diag_log::log_event("info", "main", "desktop_started", None);
    let sidecar_job = match job::JobObject::new_kill_on_close() {
        Ok(job) => job,
        Err(error) => {
            diag_log::log_event(
                "error",
                "main",
                "sidecar_job_failed",
                Some(&error.to_string()),
            );
            eprintln!("failed to create the sidecar Job Object: {error}");
            std::process::exit(1);
        }
    };
    let mut sidecar_process = Some(sidecar_launch::SidecarProcess {
        job: sidecar_job,
        child: None,
        host_stdin: None,
        voice_gateway: None,
        shutdown_deadlines: None,
    });

    let mut primary_lease = None;
    let mut secondary_plan = None;
    match instance::acquire_primary_instance_lease(instance::INSTALLED_PARTITION) {
        Ok((instance::PrimaryLeaseState::Primary { recovered }, lease)) => {
            if recovered {
                eprintln!(
                    "{{\"event\":\"primary_instance\",\"category\":\"{}\"}}",
                    instance::PRIMARY_INSTANCE_RECOVERED_CATEGORY
                );
            }
            primary_lease = lease;
        }
        Ok((instance::PrimaryLeaseState::Secondary, _)) => {
            match instance::send_primary_intent(
                instance::PrimaryIntent::Open,
                Duration::from_secs(5),
            ) {
                Ok(()) => return,
                Err(error) => {
                    diag_log::log_event("error", "main", "primary_intent_failed", Some(&error));
                    secondary_plan = Some(StartupPlan::ErrorHtml(secondary_instance_error_html()));
                }
            }
        }
        Err(error) => {
            diag_log::log_event(
                "error",
                "main",
                "primary_instance_lease_failed",
                Some(&error.to_string()),
            );
            eprintln!("primary instance lease acquisition failed: {error}");
            std::process::exit(1);
        }
    }
    let is_primary = primary_lease.is_some();
    let sidecar_startup_attempted =
        secondary_plan.is_none() && !args.iter().any(|argument| argument == "--launch-url");
    let plan = secondary_plan
        .unwrap_or_else(|| build_startup_plan(args.into_iter(), &mut sidecar_process));
    let installed_roots = resolve_installed_roots();
    if let Some(roots) = installed_roots.as_ref() {
        diag_log::init(roots.operational_root());
    }
    if sidecar_startup_attempted && matches!(&plan, StartupPlan::ErrorHtml(_)) {
        diag_log::log_event("error", "main", "sidecar_launch_failed", None);
    }
    if sidecar_launch::dev_browser_hook_enabled(&|name| std::env::var(name).ok()) {
        let exit_code = run_dev_browser_hook_session(is_primary, &plan, sidecar_process.as_ref());
        drop(sidecar_process);
        drop(primary_lease);
        if exit_code != 0 {
            std::process::exit(exit_code);
        }
        return;
    }
    let active_origin = Arc::new(Mutex::new(None::<String>));
    let allowed_error_data_url = Arc::new(Mutex::new(None::<String>));
    let brand_icon_preference_root = installed_roots
        .as_ref()
        .map(|roots| roots.operational_root().to_path_buf());
    let webview_data_directory = installed_roots
        .as_ref()
        .map(webview_data_directory_for_layout);
    let initial_brand_icon_variant = brand_icon_preference_root
        .as_deref()
        .map(brand_icon::read_brand_icon_variant_from_operational_root)
        .unwrap_or_default();
    let ptt_control_target = match &plan {
        StartupPlan::BootstrapReady {
            ptt_control_pipe,
            expected_host_pid,
            ..
        } => ptt_control_pipe
            .as_ref()
            .map(|pipe_path| ptt_hotkey::PttControlTarget {
                pipe_path: pipe_path.clone(),
                expected_host_pid: *expected_host_pid,
            }),
        StartupPlan::ErrorHtml(_) | StartupPlan::HostRunning => None,
    };
    let ptt_sender = Arc::new(ptt_hotkey::PttControlSender::new(ptt_control_target));
    let ptt_preference_path = installed_roots.as_ref().map(|roots| {
        roots
            .data_root()
            .join("settings")
            .join("player-preference.json")
    });
    let initial_ptt_binding = ptt_preference_path
        .as_deref()
        .map(read_configured_ptt_binding)
        .unwrap_or_default();
    let ptt_controller = ptt_hotkey::PttHotkeyController::new(initial_ptt_binding);
    let ptt_binding = ptt_controller.binding();
    let ptt_controller = Arc::new(Mutex::new(ptt_controller));
    let ptt_sink = {
        let controller = Arc::clone(&ptt_controller);
        let sender = Arc::clone(&ptt_sender);
        move |event: ptt_hotkey::PttKeyEvent| {
            let now_ms = unix_ms_now();
            let action = controller
                .lock()
                .ok()
                .and_then(|mut controller| controller.handle_key_event(event, now_ms));
            if let Some(action) = action
                && let Some(frame) = ptt_hotkey::PttControlFrame::from_action(action)
            {
                match frame.encode() {
                    Ok(bytes) => sender.send_bytes(bytes),
                    Err(error) => eprintln!(
                        "{{\"event\":\"ptt_control_frame\",\"status\":\"rejected\",\"reason\":\"{error:?}\"}}"
                    ),
                }
            }
        }
    };
    let (ptt_hook_guard, ptt_hook_status) =
        match ptt_hotkey::install_keyboard_hook(ptt_binding, ptt_sink) {
            Ok(guard) => (Some(guard), ptt_hotkey::HookStatus::Active),
            Err(code) => {
                eprintln!("{{\"event\":\"ptt_hook\",\"status\":\"failed\",\"code\":{code}}}");
                (None, ptt_hotkey::HookStatus::Failed { code })
            }
        };
    if let Ok(mut controller) = ptt_controller.lock() {
        let _ = controller.set_hook_status(ptt_hook_status, unix_ms_now());
    }
    let ptt_state = PttHotkeyState {
        controller: ptt_controller,
        hook: Mutex::new(ptt_hook_guard),
        sender: Arc::clone(&ptt_sender),
    };
    let permission_state = Arc::new(webview_permission::WebViewPermissionState::new());
    let consent_monitor_state = Arc::new(ConsentMonitorState::new());
    let setup_consent_monitor_state = Arc::clone(&consent_monitor_state);

    let result = tauri::Builder::default()
        .manage(PendingStartup(Mutex::new(Some(plan))))
        .manage(SidecarJob(Mutex::new(sidecar_process)))
        .manage(CloseHintState {
            shown_hide_hint: AtomicBool::new(false),
        })
        .manage(tray_policy::TrayPolicy::new(registered_game))
        .manage(TrayBrandIconState::new(
            initial_brand_icon_variant,
            brand_icon_preference_root,
        ))
        .manage(ptt_state)
        .manage(Arc::clone(&consent_monitor_state))
        .setup(move |app| {
            let window = create_main_window(
                app.handle(),
                webview_data_directory,
                &permission_state,
            )?;
            attach_main_window_close_handler(app.handle(), &window);
            let plan = app
                .state::<PendingStartup>()
                .0
                .lock()
                .map_err(|_| std::io::Error::other("startup plan lock poisoned"))?
                .take();

            build_tray(app)?;
            spawn_tray_brand_icon_animation(app.handle().clone());

            let (initial_origin, renewal_route) = match &plan {
                Some(StartupPlan::BootstrapReady {
                    clean_url, renewal, ..
                }) => (
                    webview_policy::loopback_origin_from_url(clean_url),
                    *renewal.clone(),
                ),
                _ => (None, RenewalRoute::AttachedExternal),
            };
            permission_state.set_expected_origin(initial_origin.clone());
            let watch_host_exit = {
                let state = app.state::<SidecarJob>();
                let guard = state.0.lock().ok();
                should_spawn_host_exit_watch(
                    plan.as_ref(),
                    guard.as_deref().and_then(|slot| slot.as_ref()),
                )
            };
            if let Some(origin) = initial_origin
                && let Ok(mut slot) = active_origin.lock()
            {
                *slot = Some(origin);
            }
            let renewal_runtime = Arc::new(RenewalRuntime::new(
                renewal_route,
                Arc::clone(&active_origin),
            ));
            install_webview_guards(
                &window,
                Arc::clone(&active_origin),
                Arc::clone(&allowed_error_data_url),
                renewal_runtime,
            )?;

            if let Some(StartupPlan::BootstrapReady {
                revocation_token,
                operational_root,
                expected_host_pid,
                ..
            }) = &plan
            {
                match (revocation_token.as_ref(), operational_root.as_ref()) {
                    (Some(token), Some(root)) => {
                        let coordinator =
                            Arc::new(consent_revocation::ConsentRevocationCoordinator::new(
                                Arc::clone(&permission_state),
                                Arc::new(SidecarVoiceAdmissionControl {
                                    app: app.handle().clone(),
                                }),
                                Arc::new(WebViewForcedStopActuator {
                                    window: window.clone(),
                                }),
                            ));
                        let config = consent_revocation::MonitorConfig::production(
                            root.clone(),
                            token.clone(),
                            *expected_host_pid,
                        );
                        match consent_revocation::spawn_monitor(config, Arc::clone(&coordinator)) {
                            Ok(handle) => setup_consent_monitor_state.store(handle),
                            Err(error) => {
                                eprintln!(
                                    "{{\"event\":\"consent_revocation_monitor\",\"status\":\"unavailable\",\"error\":\"{error}\"}}"
                                );
                                let _ = coordinator.fail_closed(
                                    consent_revocation::FailClosedReason::HostUnreachable,
                                    unix_ms_now(),
                                );
                            }
                        }
                    }
                    _ => {
                        eprintln!(
                            "{{\"event\":\"consent_revocation_monitor\",\"status\":\"missing_handoff\",\"action\":\"fail_closed\"}}"
                        );
                        permission_state.revoke_all_admissions();
                        let control = SidecarVoiceAdmissionControl {
                            app: app.handle().clone(),
                        };
                        let applied = voice_supervisor::VoiceAdmissionControl::apply_live_admissions(
                            &control,
                            voice_supervisor::VoiceAdmissions::NONE,
                            i64::try_from(unix_ms_now()).unwrap_or(i64::MAX),
                        );
                        eprintln!(
                            "{{\"event\":\"consent_revocation_projection\",\"revision\":\"none\",\"failClosed\":\"host_unreachable\",\"cloudTtsAdmitted\":{},\"captureAdmitted\":{},\"permissionMicAccepted\":false,\"permissionOpenMicEnabled\":false,\"forcedStopTriggered\":false,\"forcedStop\":\"none\",\"voice\":\"{}\"}}",
                            applied.live_admissions.cloud_tts_admitted,
                            applied.live_admissions.capture_admitted,
                            applied.action.as_str()
                        );
                    }
                }
            }

            match plan {
                Some(StartupPlan::BootstrapReady {
                    clean_url, cookie, ..
                }) => {
                    clear_error_data_url(&allowed_error_data_url);
                    launch_bootstrapped(window.clone(), cookie, clean_url, allowed_error_data_url)
                }
                Some(StartupPlan::HostRunning) => {}
                Some(StartupPlan::ErrorHtml(html)) => {
                    navigate_to_error_html(&window, &allowed_error_data_url, &html)
                }
                None => {}
            }
            window.show()?;
            if is_primary {
                let intent_handle = app.handle().clone();
                if let Err(error) = instance::start_primary_intent_server(move |_intent| {
                    if let Some(window) = intent_handle.get_webview_window(MAIN_WINDOW_LABEL) {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }) {
                    diag_log::log_event(
                        "error",
                        "main",
                        "primary_intent_server_unavailable",
                        Some(&error.to_string()),
                    );
                    eprintln!("primary intent server unavailable: {error}");
                }
            }
            if let Some(pref_path) = ptt_preference_path.clone() {
                let hotkey_handle = app.handle().clone();
                let _ = std::thread::Builder::new()
                    .name("ptt-hotkey-watch".to_owned())
                    .spawn(move || {
                        let mut last_modified = std::fs::metadata(&pref_path)
                            .and_then(|meta| meta.modified())
                            .ok();
                        loop {
                            std::thread::sleep(Duration::from_secs(1));
                            let current = std::fs::metadata(&pref_path)
                                .and_then(|meta| meta.modified())
                                .ok();
                            if current == last_modified {
                                continue;
                            }
                            last_modified = current;
                            let next_binding = read_configured_ptt_binding(&pref_path);
                            hotkey_handle
                                .state::<PttHotkeyState>()
                                .rebind(next_binding, unix_ms_now());
                        }
                    });
            }
            if watch_host_exit {
                let exit_handle = app.handle().clone();
                let spawned = std::thread::Builder::new()
                    .name("host-exit-watch".to_owned())
                    .spawn(move || {
                        loop {
                            std::thread::sleep(Duration::from_millis(50));
                            let poll = {
                                let state = exit_handle.state::<SidecarJob>();
                                let Ok(guard) = state.0.lock() else {
                                    break;
                                };
                                poll_spawned_host_exit(guard.as_ref())
                            };
                            match poll {
                                HostWatchPoll::StillRunning => {}
                                HostWatchPoll::ChildExited => {
                                    diag_log::log_event(
                                        "warn",
                                        "main",
                                        "host_exit_watch_triggered",
                                        None,
                                    );
                                    diag_log::log_event("error", "main", "host_exited", None);
                                    exit_handle.exit(0);
                                    break;
                                }
                                HostWatchPoll::NoChild => break,
                            }
                        }
                    });
                if let Err(error) = spawned {
                    diag_log::log_event(
                        "error",
                        "main",
                        "host_exit_watch_unavailable",
                        Some(&error.to_string()),
                    );
                    eprintln!(
                        "{{\"event\":\"host_exit_watch\",\"status\":\"unavailable\",\"reason\":\"{error}\"}}"
                    );
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!());
    ptt_sender.shutdown();
    consent_monitor_state.shutdown();
    if let Err(error) = result {
        diag_log::log_event(
            "error",
            "main",
            "desktop_shell_failed",
            Some(&error.to_string()),
        );
        eprintln!("GameBuddy desktop shell failed to run: {error}");
        drop(primary_lease);
        std::process::exit(1);
    }
    drop(primary_lease);
}

fn run_dev_browser_hook_session(
    is_primary: bool,
    plan: &StartupPlan,
    sidecar_process: Option<&sidecar_launch::SidecarProcess>,
) -> i32 {
    if is_primary && let Err(error) = instance::start_primary_intent_server(|_intent| {}) {
        diag_log::log_event(
            "error",
            "main",
            "primary_intent_server_unavailable",
            Some(&error.to_string()),
        );
        eprintln!("primary intent server unavailable: {error}");
    }
    if let StartupPlan::ErrorHtml(html) = plan {
        let body = html
            .split_once("<details>")
            .map_or(html.as_str(), |(_, tail)| tail);
        let condensed: String = body
            .chars()
            .map(|ch| if ch == '\r' || ch == '\n' { ' ' } else { ch })
            .take(2000)
            .collect();
        eprintln!(
            "{}",
            serde_json::json!({
                "event": "dev_browser_hook_error",
                "notice": condensed,
            })
        );
        return 1;
    }
    if !should_spawn_host_exit_watch(Some(plan), sidecar_process) {
        return 0;
    }
    let mut poll = poll_spawned_host_exit(sidecar_process);
    while poll == HostWatchPoll::StillRunning {
        std::thread::sleep(Duration::from_millis(50));
        poll = poll_spawned_host_exit(sidecar_process);
    }
    if poll == HostWatchPoll::ChildExited {
        diag_log::log_event("error", "main", "host_exited", None);
    }
    0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HostWatchPoll {
    StillRunning,
    ChildExited,
    NoChild,
}

fn should_spawn_host_exit_watch(
    plan: Option<&StartupPlan>,
    sidecar_process: Option<&sidecar_launch::SidecarProcess>,
) -> bool {
    matches!(
        plan,
        Some(StartupPlan::BootstrapReady { .. } | StartupPlan::HostRunning)
    ) && sidecar_process
        .and_then(|process| process.child.as_ref())
        .is_some()
}

fn poll_spawned_host_exit(
    sidecar_process: Option<&sidecar_launch::SidecarProcess>,
) -> HostWatchPoll {
    let Some(child) = sidecar_process.and_then(|process| process.child.as_ref()) else {
        return HostWatchPoll::NoChild;
    };
    match child.wait(0) {
        Ok(Some(_)) | Err(_) => HostWatchPoll::ChildExited,
        Ok(None) => HostWatchPoll::StillRunning,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        HostWatchPoll, MAX_CONSECUTIVE_RENEWAL_ATTEMPTS, RENEWAL_COOLDOWN, RenewalResponseDecision,
        RenewalRoute, RenewalThrottle, StartupPlan, build_startup_plan, obtain_renewal_session,
        parse_registered_game_args, poll_spawned_host_exit, response_is_active_loopback_401,
        should_spawn_host_exit_watch,
    };
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    #[test]
    fn local_placeholder_shell_guides_shortcut_launch_and_tray_quit() {
        let shell = include_str!("../ui/index.html");
        assert!(shell.contains("正在叫醒你的伙伴…"));
        assert!(shell.contains("animation: gb-hint-in 0.6s ease 10s forwards;"));
        assert!(shell.contains("桌面快捷方式"));
        assert!(shell.contains("开始菜单快捷方式"));
        assert!(shell.contains("右下角托盘图标"));
        assert!(shell.contains("右键点击右下角托盘里的 GameBuddy 图标并选择“退出”"));
        assert!(!shell.contains("--card"));
    }

    #[test]
    fn launch_url_fast_path_rejects_missing_value_without_touching_sidecar_startup() {
        let mut slot = None;
        let plan = build_startup_plan(["--launch-url".to_owned()].into_iter(), &mut slot);
        assert!(matches!(plan, StartupPlan::ErrorHtml(html) if html.contains("启动链接无效")));
        assert!(slot.is_none());
    }

    #[test]
    fn registered_game_cli_is_optional_and_strict() {
        assert!(parse_registered_game_args(&[]).is_none());
        assert!(
            parse_registered_game_args(&[
                "--registered-game-uri".to_owned(),
                "https://example.com".to_owned()
            ])
            .is_none()
        );
        let game = parse_registered_game_args(&[
            "--registered-game-uri".to_owned(),
            "steam://rungameid/12345".to_owned(),
            "--registered-game-label".to_owned(),
            "测试游戏".to_owned(),
        ])
        .expect("registered");
        assert_eq!(game.label(), "测试游戏");
        assert_eq!(game.launch_uri().as_str(), "steam://rungameid/12345");
    }

    #[test]
    fn renewal_filter_watches_only_active_loopback_401_responses() {
        let active = "http://127.0.0.1:43111";
        assert!(response_is_active_loopback_401(
            "http://127.0.0.1:43111/api/composed-reference-game/v1/state",
            401,
            Some(active)
        ));
        assert!(response_is_active_loopback_401(
            "http://127.0.0.1:43111/?x=1",
            401,
            Some(active)
        ));
        for uri in [
            "http://127.0.0.1:43112/api/state",
            "http://127.0.0.2:43111/api/state",
            "https://127.0.0.1:43111/api/state",
            "http://example.com/api/state",
            "data:text/html;charset=utf-8,hello",
            "not a url",
        ] {
            assert!(!response_is_active_loopback_401(uri, 401, Some(active)));
        }
        for status in [200_u16, 204, 302, 400, 403, 404, 409, 500] {
            assert!(!response_is_active_loopback_401(
                "http://127.0.0.1:43111/api/state",
                status,
                Some(active)
            ));
        }
        assert!(!response_is_active_loopback_401(
            "http://127.0.0.1:43111/api/state",
            401,
            None
        ));
    }

    #[test]
    fn renewal_throttle_is_cooldown_guarded_and_never_loops() {
        let active = Some("http://127.0.0.1:43111");
        let uri = "http://127.0.0.1:43111/api/state";
        let start = Instant::now();
        let mut throttle = RenewalThrottle::new();
        assert_eq!(
            throttle.on_response(uri, 401, active, start),
            RenewalResponseDecision::Trigger
        );
        assert_eq!(throttle.consecutive_attempts, 1);
        assert_eq!(
            throttle.on_response(uri, 401, active, start + Duration::from_secs(1)),
            RenewalResponseDecision::SuppressedCooldown
        );
        assert_eq!(
            throttle.on_response(
                uri,
                401,
                active,
                start + RENEWAL_COOLDOWN + Duration::from_millis(1)
            ),
            RenewalResponseDecision::Trigger
        );
        assert_eq!(throttle.consecutive_attempts, 2);
        assert_eq!(
            throttle.on_response(
                uri,
                401,
                active,
                start + RENEWAL_COOLDOWN * 2 + Duration::from_millis(2)
            ),
            RenewalResponseDecision::Trigger
        );
        assert_eq!(throttle.consecutive_attempts, 3);
        assert_eq!(
            throttle.on_response(
                uri,
                401,
                active,
                start + RENEWAL_COOLDOWN * 3 + Duration::from_millis(3)
            ),
            RenewalResponseDecision::Exhausted
        );
        assert!(throttle.locked_out);
        assert_eq!(
            throttle.on_response(uri, 401, active, start + RENEWAL_COOLDOWN * 10),
            RenewalResponseDecision::Exhausted
        );
        assert_eq!(
            MAX_CONSECUTIVE_RENEWAL_ATTEMPTS, 3,
            "consecutive renewal attempts must be bounded"
        );
        throttle.record_success();
        assert!(!throttle.locked_out);
        assert_eq!(throttle.consecutive_attempts, 0);
        assert_eq!(
            throttle.on_response(uri, 401, active, start + RENEWAL_COOLDOWN * 11),
            RenewalResponseDecision::Trigger
        );
        assert_eq!(
            throttle.on_response("http://127.0.0.1:43112/api/state", 401, active, start),
            RenewalResponseDecision::Ignore
        );
        assert_eq!(
            throttle.on_response(uri, 204, active, start),
            RenewalResponseDecision::Ignore
        );
    }

    #[test]
    fn renewal_failure_is_structured_for_attached_external_and_missing_discovery() {
        let error =
            obtain_renewal_session(&RenewalRoute::AttachedExternal, "http://127.0.0.1:43111")
                .expect_err("attached external host must fail closed");
        assert_eq!(error.code, "renewal_unsupported_attached_external_host");
        assert!(!error.detail.is_empty());

        let route = RenewalRoute::Spawned {
            discovery_path: PathBuf::from(r"C:\definitely\absent\host-discovery.json"),
            local_application_data: PathBuf::from(r"C:\Users\player\AppData\Local"),
            controlled_node_path: PathBuf::from(r"C:\Programs\GameBuddy\runtime\node.exe"),
            data_root: PathBuf::from(r"C:\Users\player\AppData\Local\GameBuddy\data"),
            expected_host_pid: 4242,
        };
        let error = obtain_renewal_session(&route, "http://127.0.0.1:43111")
            .expect_err("missing discovery must fail closed");
        assert_eq!(error.code, "renewal_discovery_unavailable");
        assert!(!error.detail.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn webview_data_directory_lives_under_durable_data_root_for_purge_parity() {
        use crate::layout;
        use std::collections::BTreeMap;
        let root = std::env::temp_dir().join(format!(
            "gamebuddy-webview-data-dir-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let local_path = root.join("Local");
        let prog_path = local_path.join("Programs").join("GameBuddy");
        std::fs::create_dir_all(&prog_path).expect("create temp program root");
        std::fs::create_dir_all(local_path.join("GameBuddy")).expect("create temp product root");
        let local = local_path.to_string_lossy().into_owned();
        let mut values = BTreeMap::new();
        values.insert(
            layout::ROOT_REGISTRATION_SCHEMA_VALUE.to_owned(),
            layout::RegistrationValue::string(layout::ROOT_REGISTRATION_SCHEMA),
        );
        values.insert(
            layout::ROOT_REGISTRATION_PROGRAM_ROOT_VALUE.to_owned(),
            layout::RegistrationValue::string(prog_path.to_string_lossy().into_owned()),
        );
        let registration = layout::parse_registration_values(&values).expect("parse registration");
        layout::provision_mutable_roots(&registration, &local).expect("provision mutable roots");
        let derived = layout::derive(&registration, &local).expect("derive layout");
        assert_eq!(
            super::webview_data_directory_for_layout(&derived),
            derived.data_root().join("EBWebView")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn main_window_stays_hidden_until_close_handler_attaches_and_close_x_hides_to_tray() {
        use super::{
            CloseHintState, MAIN_WINDOW_LABEL, PttHotkeyState, attach_main_window_close_handler,
            create_main_window,
        };
        use crate::{ptt_hotkey, tray_policy};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::mpsc;
        use std::sync::{Arc, Mutex};
        use std::time::Duration;
        use tauri::Manager;

        const WM_CLOSE: u32 = 0x0010;

        let data_dir = std::env::temp_dir().join(format!(
            "gamebuddy-main-window-lifecycle-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&data_dir);
        let data_dir_for_setup = data_dir.clone();
        let (ready_tx, ready_rx) = mpsc::channel();
        let exited = Arc::new(AtomicBool::new(false));
        let exited_for_run = Arc::clone(&exited);
        let exited_for_helper = Arc::clone(&exited);

        let controller = Arc::new(Mutex::new(ptt_hotkey::PttHotkeyController::new(
            ptt_hotkey::PttBinding::default(),
        )));
        let ptt_state = PttHotkeyState {
            controller,
            hook: Mutex::new(None),
            sender: Arc::new(ptt_hotkey::PttControlSender::new(None)),
        };

        let app = tauri::Builder::default()
            .any_thread()
            .manage(ptt_state)
            .manage(CloseHintState {
                shown_hide_hint: AtomicBool::new(false),
            })
            .manage(tray_policy::TrayPolicy::new(None))
            .setup(move |app| {
                let permission_state =
                    Arc::new(super::webview_permission::WebViewPermissionState::new());
                let window = create_main_window(
                    app.handle(),
                    Some(data_dir_for_setup.clone()),
                    &permission_state,
                )?;
                let visible_before_handler = window.is_visible()?;
                attach_main_window_close_handler(app.handle(), &window);
                window.show()?;
                let visible_after_show = window.is_visible()?;
                let hwnd = window.hwnd()?.0 as isize;
                ready_tx
                    .send((
                        hwnd,
                        visible_before_handler,
                        visible_after_show,
                        app.handle().clone(),
                    ))
                    .ok();
                Ok(())
            })
            .build(tauri::generate_context!())
            .expect("build app");

        let helper = std::thread::spawn(move || {
            let (hwnd, visible_before_handler, visible_after_show, handle) = ready_rx
                .recv_timeout(Duration::from_secs(10))
                .expect("main window ready");
            // SAFETY: PostMessageW targets the HWND reported by the live main window with null parameters.
            let posted = unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(hwnd as _, WM_CLOSE, 0, 0)
            };
            assert!(posted != 0, "PostMessageW(WM_CLOSE) failed");
            std::thread::sleep(Duration::from_millis(500));
            // SAFETY: IsWindowVisible inspects the same live HWND without dereferencing application pointers.
            let hidden_after_close =
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd as _) }
                    == 0;
            let alive_after_close = !exited_for_helper.load(Ordering::Acquire);
            let (destroyed_tx, destroyed_rx) = mpsc::channel();
            let handle_for_destroy = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Some(window) = handle_for_destroy.get_webview_window(MAIN_WINDOW_LABEL) {
                    let _ = window.destroy();
                }
                let _ = destroyed_tx.send(());
            });
            let _ = destroyed_rx.recv_timeout(Duration::from_secs(5));
            handle.exit(0);
            (
                visible_before_handler,
                visible_after_show,
                hidden_after_close,
                alive_after_close,
            )
        });

        app.run_return(move |_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                exited_for_run.store(true, Ordering::Release);
            }
        });
        let (visible_before_handler, visible_after_show, hidden_after_close, alive_after_close) =
            helper.join().expect("helper");
        assert!(
            !visible_before_handler,
            "main window must stay hidden before attach_main_window_close_handler so early Close-X cannot destroy it"
        );
        assert!(
            visible_after_show,
            "main window must show after its close-to-tray handler is attached"
        );
        assert!(hidden_after_close, "Close-X must hide the main window");
        assert!(
            alive_after_close,
            "Close-X must hide to tray and keep the primary process alive"
        );
        let mut removed = false;
        for _ in 0..50 {
            if std::fs::remove_dir_all(&data_dir).is_ok() || !data_dir.exists() {
                removed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(removed, "test temp webview data dir cleanup failed");
    }

    #[test]
    fn host_exit_watch_never_spawns_or_kills_shell_without_a_spawned_child() {
        let job = crate::job::JobObject::new_kill_on_close().expect("create test job");
        let empty_sidecar = crate::sidecar_launch::SidecarProcess {
            job,
            child: None,
            host_stdin: None,
            voice_gateway: None,
            shutdown_deadlines: None,
        };
        let launch_url_plan = StartupPlan::BootstrapReady {
            clean_url: "http://127.0.0.1:43111/#profile=chat".to_owned(),
            cookie: crate::bootstrap::SessionCookie::dummy_for_test(),
            renewal: Box::new(RenewalRoute::AttachedExternal),
            ptt_control_pipe: None,
            expected_host_pid: None,
            revocation_token: None,
            operational_root: None,
        };

        assert!(!should_spawn_host_exit_watch(
            Some(&launch_url_plan),
            Some(&empty_sidecar)
        ));
        assert!(!should_spawn_host_exit_watch(
            Some(&StartupPlan::HostRunning),
            Some(&empty_sidecar)
        ));
        assert!(!should_spawn_host_exit_watch(
            Some(&StartupPlan::ErrorHtml("<html></html>".to_owned())),
            Some(&empty_sidecar)
        ));
        assert!(!should_spawn_host_exit_watch(None, Some(&empty_sidecar)));
        assert_eq!(poll_spawned_host_exit(None), HostWatchPoll::NoChild);
        assert_eq!(
            poll_spawned_host_exit(Some(&empty_sidecar)),
            HostWatchPoll::NoChild
        );

        #[cfg(windows)]
        {
            let job = crate::job::JobObject::new_kill_on_close().expect("create child test job");
            let system32 = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
                .join("System32")
                .join("cmd.exe");
            let job_child = job
                .spawn_in_job_suspended(
                    &system32,
                    &[
                        "/D".to_owned(),
                        "/C".to_owned(),
                        "ping -n 10 127.0.0.1 >nul".to_owned(),
                    ],
                    &[],
                    false,
                )
                .expect("spawn dummy sleep child in job");
            let active_sidecar = crate::sidecar_launch::SidecarProcess {
                job,
                child: Some(job_child),
                host_stdin: None,
                voice_gateway: None,
                shutdown_deadlines: None,
            };
            assert!(should_spawn_host_exit_watch(
                Some(&launch_url_plan),
                Some(&active_sidecar)
            ));
            assert!(should_spawn_host_exit_watch(
                Some(&StartupPlan::HostRunning),
                Some(&active_sidecar)
            ));
            assert_eq!(
                poll_spawned_host_exit(Some(&active_sidecar)),
                HostWatchPoll::StillRunning
            );
            active_sidecar
                .child
                .as_ref()
                .expect("child")
                .terminate()
                .expect("terminate child");
            let _ = active_sidecar.child.as_ref().expect("child").wait(5_000);
            assert_eq!(
                poll_spawned_host_exit(Some(&active_sidecar)),
                HostWatchPoll::ChildExited
            );
        }
    }
}
