use std::sync::{Arc, Mutex, MutexGuard};

use crate::webview_policy;

pub(crate) const STOP_MICROPHONE_SCRIPT: &str = "window.__GAMEBUDDY_STOP_MICROPHONE__?.()";
pub(crate) const FORCED_STOP_ACK_TIMEOUT_MS: u64 = 1500;
pub(crate) const FORCED_STOP_POLL_INTERVAL: std::time::Duration =
    std::time::Duration::from_millis(25);
pub(crate) const TEARDOWN_NAVIGATION_URL: &str = "about:blank";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermissionKind {
    Microphone,
    Other,
}

impl PermissionKind {
    #[cfg(windows)]
    pub(crate) fn from_webview2_kind(kind: i32) -> Self {
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND_MICROPHONE;
        if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE.0 {
            Self::Microphone
        } else {
            Self::Other
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermissionDecision {
    Allow,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForcedStopOutcome {
    NotRequested,
    AwaitingPageAck,
    PageAcknowledged,
    TimedOutTeardownRequired,
    TeardownIssued,
    TeardownFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ForcedStopAttempt {
    pub(crate) attempt: u64,
    pub(crate) issued_at_ms: u64,
    pub(crate) deadline_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ForcedStopDiagnostics {
    pub(crate) attempts: u64,
    pub(crate) current_attempt: Option<u64>,
    pub(crate) issued_at_ms: Option<u64>,
    pub(crate) deadline_ms: Option<u64>,
    pub(crate) acknowledged_at_ms: Option<u64>,
    pub(crate) stop_script_issued: bool,
    pub(crate) page_acknowledged: bool,
    pub(crate) timed_out: bool,
    pub(crate) teardown_triggered: bool,
    pub(crate) teardown_succeeded: bool,
    pub(crate) teardown_target: Option<String>,
    pub(crate) last_reason: Option<String>,
    pub(crate) last_outcome: ForcedStopOutcome,
}

impl ForcedStopDiagnostics {
    fn initial() -> Self {
        Self {
            attempts: 0,
            current_attempt: None,
            issued_at_ms: None,
            deadline_ms: None,
            acknowledged_at_ms: None,
            stop_script_issued: false,
            page_acknowledged: false,
            timed_out: false,
            teardown_triggered: false,
            teardown_succeeded: false,
            teardown_target: None,
            last_reason: None,
            last_outcome: ForcedStopOutcome::NotRequested,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WebViewPermissionDiagnostics {
    pub(crate) expected_origin: Option<String>,
    pub(crate) mic_consent_accepted: bool,
    pub(crate) open_mic_enabled: bool,
    pub(crate) last_decision: Option<PermissionDecision>,
    pub(crate) forced_stop: ForcedStopDiagnostics,
}

struct PermissionInner {
    expected_origin: Option<String>,
    mic_consent_accepted: bool,
    open_mic_enabled: bool,
    last_decision: Option<PermissionDecision>,
    forced_stop: ForcedStopDiagnostics,
}

pub(crate) struct WebViewPermissionState {
    inner: Mutex<PermissionInner>,
}

impl WebViewPermissionState {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(PermissionInner {
                expected_origin: None,
                mic_consent_accepted: false,
                open_mic_enabled: false,
                last_decision: None,
                forced_stop: ForcedStopDiagnostics::initial(),
            }),
        }
    }

    fn lock_inner(&self) -> MutexGuard<'_, PermissionInner> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub(crate) fn set_expected_origin(&self, origin: Option<String>) {
        let canonical = origin.and_then(|value| strict_loopback_origin(&value));
        self.lock_inner().expected_origin = canonical;
    }

    pub(crate) fn apply_consent_admission(&self, mic_consent_accepted: bool, deny_open_mic: bool) {
        let mut inner = self.lock_inner();
        inner.mic_consent_accepted = mic_consent_accepted;
        if !mic_consent_accepted || deny_open_mic {
            inner.open_mic_enabled = false;
        }
    }

    pub(crate) fn revoke_all_admissions(&self) {
        let mut inner = self.lock_inner();
        inner.mic_consent_accepted = false;
        inner.open_mic_enabled = false;
    }

    #[cfg(test)]
    pub(crate) fn set_open_mic_enabled(&self, enabled: bool) {
        let mut inner = self.lock_inner();
        inner.open_mic_enabled = enabled && inner.mic_consent_accepted;
    }

    #[cfg(test)]
    pub(crate) fn set_consent_for_test(&self, mic_consent_accepted: bool, open_mic_enabled: bool) {
        let mut inner = self.lock_inner();
        inner.mic_consent_accepted = mic_consent_accepted;
        inner.open_mic_enabled = open_mic_enabled && mic_consent_accepted;
    }

    pub(crate) fn evaluate_permission_request(
        &self,
        origin_url: &str,
        kind: PermissionKind,
    ) -> PermissionDecision {
        let mut inner = self.lock_inner();
        let expected_origin = inner.expected_origin.clone().unwrap_or_default();
        let decision = evaluate_permission_request(
            origin_url,
            &expected_origin,
            kind,
            inner.mic_consent_accepted,
            inner.open_mic_enabled,
        );
        inner.last_decision = Some(decision);
        decision
    }

    pub(crate) fn begin_forced_stop(&self, now_ms: u64) -> ForcedStopAttempt {
        let mut inner = self.lock_inner();
        let attempt = inner.forced_stop.attempts.saturating_add(1);
        let deadline_ms = now_ms.saturating_add(FORCED_STOP_ACK_TIMEOUT_MS);
        inner.forced_stop.attempts = attempt;
        inner.forced_stop.current_attempt = Some(attempt);
        inner.forced_stop.issued_at_ms = Some(now_ms);
        inner.forced_stop.deadline_ms = Some(deadline_ms);
        inner.forced_stop.acknowledged_at_ms = None;
        inner.forced_stop.stop_script_issued = true;
        inner.forced_stop.page_acknowledged = false;
        inner.forced_stop.timed_out = false;
        inner.forced_stop.teardown_triggered = false;
        inner.forced_stop.teardown_succeeded = false;
        inner.forced_stop.teardown_target = None;
        inner.forced_stop.last_reason = None;
        inner.forced_stop.last_outcome = ForcedStopOutcome::AwaitingPageAck;
        ForcedStopAttempt {
            attempt,
            issued_at_ms: now_ms,
            deadline_ms,
        }
    }

    pub(crate) fn acknowledge_forced_stop(&self, attempt: u64, now_ms: u64) -> bool {
        let mut inner = self.lock_inner();
        if inner.forced_stop.current_attempt != Some(attempt)
            || inner.forced_stop.page_acknowledged
            || inner.forced_stop.timed_out
            || inner.forced_stop.teardown_triggered
        {
            return false;
        }
        inner.forced_stop.page_acknowledged = true;
        inner.forced_stop.acknowledged_at_ms = Some(now_ms);
        inner.forced_stop.last_outcome = ForcedStopOutcome::PageAcknowledged;
        true
    }

    pub(crate) fn poll_forced_stop_timeout(&self, attempt: u64, now_ms: u64) -> bool {
        let mut inner = self.lock_inner();
        if inner.forced_stop.current_attempt != Some(attempt)
            || inner.forced_stop.timed_out
            || inner.forced_stop.page_acknowledged
            || inner.forced_stop.teardown_triggered
        {
            return false;
        }
        let Some(issued_at_ms) = inner.forced_stop.issued_at_ms else {
            return false;
        };
        if !should_trigger_teardown(issued_at_ms, now_ms, false) {
            return false;
        }
        inner.forced_stop.timed_out = true;
        inner.forced_stop.last_outcome = ForcedStopOutcome::TimedOutTeardownRequired;
        true
    }

    pub(crate) fn record_teardown_issued(
        &self,
        attempt: u64,
        reason: &str,
        target: &str,
        succeeded: bool,
    ) {
        let mut inner = self.lock_inner();
        if inner.forced_stop.current_attempt != Some(attempt) {
            return;
        }
        inner.forced_stop.teardown_triggered = true;
        inner.forced_stop.teardown_succeeded = succeeded;
        inner.forced_stop.teardown_target = Some(target.to_owned());
        inner.forced_stop.last_reason = Some(reason.to_owned());
        inner.forced_stop.last_outcome = if succeeded {
            ForcedStopOutcome::TeardownIssued
        } else {
            ForcedStopOutcome::TeardownFailed
        };
    }

    pub(crate) fn forced_stop_diagnostics(&self) -> ForcedStopDiagnostics {
        self.lock_inner().forced_stop.clone()
    }

    pub(crate) fn diagnostics(&self) -> WebViewPermissionDiagnostics {
        let inner = self.lock_inner();
        WebViewPermissionDiagnostics {
            expected_origin: inner.expected_origin.clone(),
            mic_consent_accepted: inner.mic_consent_accepted,
            open_mic_enabled: inner.open_mic_enabled,
            last_decision: inner.last_decision,
            forced_stop: inner.forced_stop.clone(),
        }
    }

    fn is_current_forced_stop(&self, attempt: u64) -> bool {
        self.lock_inner().forced_stop.current_attempt == Some(attempt)
    }

    fn forced_stop_acknowledged(&self, attempt: u64) -> bool {
        let inner = self.lock_inner();
        inner.forced_stop.current_attempt == Some(attempt) && inner.forced_stop.page_acknowledged
    }
}

fn strict_loopback_origin(expected: &str) -> Option<String> {
    let canonical = webview_policy::loopback_origin_from_url(expected)?;
    if canonical == expected {
        Some(canonical)
    } else {
        None
    }
}

pub(crate) fn evaluate_permission_request(
    origin_url: &str,
    expected_loopback_origin: &str,
    kind: PermissionKind,
    mic_consent_accepted: bool,
    open_mic_enabled: bool,
) -> PermissionDecision {
    if kind != PermissionKind::Microphone || !mic_consent_accepted || !open_mic_enabled {
        return PermissionDecision::Deny;
    }
    let Some(expected_origin) = strict_loopback_origin(expected_loopback_origin) else {
        return PermissionDecision::Deny;
    };
    let Some(actual_origin) = webview_policy::loopback_origin_from_url(origin_url) else {
        return PermissionDecision::Deny;
    };
    if actual_origin == expected_origin {
        PermissionDecision::Allow
    } else {
        PermissionDecision::Deny
    }
}

pub(crate) fn should_trigger_teardown(
    issued_at_ms: u64,
    now_ms: u64,
    page_acknowledged: bool,
) -> bool {
    !page_acknowledged && now_ms.saturating_sub(issued_at_ms) >= FORCED_STOP_ACK_TIMEOUT_MS
}

pub(crate) fn stop_script_result_acknowledged(result: &str) -> bool {
    let trimmed = result.trim();
    !trimmed.is_empty() && trimmed != "null" && trimmed != "undefined" && trimmed != "false"
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForcedStopResolution {
    Acknowledged,
    TeardownRequired,
}

pub(crate) fn await_forced_stop_resolution<FNow, FSleep>(
    state: &WebViewPermissionState,
    attempt: &ForcedStopAttempt,
    mut now_ms: FNow,
    mut sleep: FSleep,
) -> ForcedStopResolution
where
    FNow: FnMut() -> u64,
    FSleep: FnMut(std::time::Duration),
{
    loop {
        if state.forced_stop_acknowledged(attempt.attempt) {
            return ForcedStopResolution::Acknowledged;
        }
        if !state.is_current_forced_stop(attempt.attempt) {
            return ForcedStopResolution::TeardownRequired;
        }
        if state.poll_forced_stop_timeout(attempt.attempt, now_ms()) {
            return ForcedStopResolution::TeardownRequired;
        }
        sleep(FORCED_STOP_POLL_INTERVAL);
    }
}

pub(crate) fn attach_permission_requested_handler(
    window: &tauri::WebviewWindow,
    state: Arc<WebViewPermissionState>,
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        window
            .with_webview(move |platform_webview| {
                let controller = platform_webview.controller();
                if let Err(reason) = register_permission_requested(controller, state) {
                    eprintln!("WebView2 PermissionRequested guard setup failed: {reason}");
                }
            })
            .map_err(|error| {
                std::io::Error::other(format!(
                    "WebView2 PermissionRequested dispatch failed: {error}"
                ))
            })
    }
    #[cfg(not(windows))]
    {
        let _ = (window, state);
        Ok(())
    }
}

#[cfg(windows)]
fn register_permission_requested(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    state: Arc<WebViewPermissionState>,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    use webview2_com::{PermissionRequestedEventHandler, take_pwstr};
    use windows_core::PWSTR;

    // SAFETY: PermissionRequested registers on the live controller core and captures shared state whose Mutex guards every read.
    unsafe {
        let core = controller
            .CoreWebView2()
            .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
        let handler_state = Arc::clone(&state);
        let mut permission_token = 0_i64;
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let _ = args.Uri(&mut uri);
                let uri = take_pwstr(uri);
                let mut raw_kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                let kind = if args.PermissionKind(&mut raw_kind).is_ok() {
                    PermissionKind::from_webview2_kind(raw_kind.0)
                } else {
                    PermissionKind::Other
                };
                let decision = handler_state.evaluate_permission_request(&uri, kind);
                let webview_state = match decision {
                    PermissionDecision::Allow => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                    PermissionDecision::Deny => COREWEBVIEW2_PERMISSION_STATE_DENY,
                };
                let _ = args.SetState(webview_state);
                Ok(())
            })),
            &mut permission_token,
        )
        .map_err(|error| format!("PermissionRequested guard unavailable: {error}"))?;
        let _ = permission_token;
    }
    Ok(())
}

#[cfg(windows)]
fn issue_stop_script(
    window: &tauri::WebviewWindow,
    state: &Arc<WebViewPermissionState>,
    attempt: u64,
) -> Result<(), String> {
    use std::sync::mpsc;
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::HSTRING;

    let (sender, receiver) = mpsc::channel::<Result<(), String>>();
    let callback_state = Arc::clone(state);
    let script = HSTRING::from(STOP_MICROPHONE_SCRIPT);
    let dispatched = window.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        let result = (|| -> Result<(), String> {
            // SAFETY: ExecuteScript runs against the live WebView2 core and the completion callback only records an attempt-scoped ack.
            unsafe {
                let core = controller
                    .CoreWebView2()
                    .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
                let completion_state = Arc::clone(&callback_state);
                core.ExecuteScript(
                    &script,
                    &ExecuteScriptCompletedHandler::create(Box::new(move |error, result| {
                        if error.is_ok() && stop_script_result_acknowledged(&result) {
                            let _ = completion_state
                                .acknowledge_forced_stop(attempt, crate::unix_ms_now());
                        }
                        Ok(())
                    })),
                )
                .map_err(|error| format!("ExecuteScript failed: {error}"))?;
            }
            Ok(())
        })();
        let _ = sender.send(result);
    });
    if let Err(error) = dispatched {
        return Err(format!("WebView2 stop-script dispatch failed: {error}"));
    }
    match receiver.recv_timeout(std::time::Duration::from_millis(500)) {
        Ok(result) => result,
        Err(_) => Err("WebView2 stop-script dispatch did not complete in time".to_owned()),
    }
}

#[cfg(not(windows))]
fn issue_stop_script(
    _window: &tauri::WebviewWindow,
    _state: &Arc<WebViewPermissionState>,
    _attempt: u64,
) -> Result<(), String> {
    Err("WebView2 microphone stop requires Windows WebView2".to_owned())
}

fn perform_teardown(
    window: &tauri::WebviewWindow,
    state: &WebViewPermissionState,
    attempt: u64,
    reason: &str,
) -> bool {
    let outcome = tauri::Url::parse(TEARDOWN_NAVIGATION_URL)
        .map_err(|error| error.to_string())
        .and_then(|url| window.navigate(url).map_err(|error| error.to_string()));
    match outcome {
        Ok(()) => {
            state.record_teardown_issued(attempt, reason, TEARDOWN_NAVIGATION_URL, true);
            true
        }
        Err(error) => {
            eprintln!(
                "{{\"event\":\"webview_audio_teardown\",\"status\":\"failed\",\"reason\":\"{reason}\",\"error\":\"{error}\"}}"
            );
            state.record_teardown_issued(attempt, reason, TEARDOWN_NAVIGATION_URL, false);
            false
        }
    }
}

fn log_forced_stop(reason: &str, diagnostics: &ForcedStopDiagnostics) {
    let last_reason = diagnostics.last_reason.as_deref().unwrap_or("");
    let teardown_target = diagnostics.teardown_target.as_deref().unwrap_or("");
    let current_attempt = diagnostics
        .current_attempt
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    let issued_at_ms = diagnostics
        .issued_at_ms
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    let deadline_ms = diagnostics
        .deadline_ms
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    let acknowledged_at_ms = diagnostics
        .acknowledged_at_ms
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    eprintln!(
        "{{\"event\":\"webview_forced_stop\",\"reason\":\"{reason}\",\"lastReason\":\"{last_reason}\",\"attempts\":{},\"currentAttempt\":{current_attempt},\"issuedAtMs\":{issued_at_ms},\"deadlineMs\":{deadline_ms},\"acknowledgedAtMs\":{acknowledged_at_ms},\"stopScriptIssued\":{},\"pageAcknowledged\":{},\"timedOut\":{},\"teardownTriggered\":{},\"teardownSucceeded\":{},\"teardownTarget\":\"{teardown_target}\",\"lastOutcome\":\"{:?}\"}}",
        diagnostics.attempts,
        diagnostics.stop_script_issued,
        diagnostics.page_acknowledged,
        diagnostics.timed_out,
        diagnostics.teardown_triggered,
        diagnostics.teardown_succeeded,
        diagnostics.last_outcome
    );
}

pub(crate) fn trigger_forced_stop_and_teardown(
    window: &tauri::WebviewWindow,
    state: &Arc<WebViewPermissionState>,
    now_ms: u64,
    reason: &str,
) -> ForcedStopDiagnostics {
    let attempt = state.begin_forced_stop(now_ms);
    let issued = issue_stop_script(window, state, attempt.attempt);
    if let Err(error) = issued {
        eprintln!(
            "{{\"event\":\"webview_stop_script\",\"status\":\"dispatch_failed\",\"reason\":\"{reason}\",\"error\":\"{error}\"}}"
        );
        let _ = state.poll_forced_stop_timeout(attempt.attempt, attempt.deadline_ms);
        let _ = perform_teardown(window, state, attempt.attempt, reason);
        let diagnostics = state.forced_stop_diagnostics();
        log_forced_stop(reason, &diagnostics);
        return diagnostics;
    }
    let resolution =
        await_forced_stop_resolution(state, &attempt, crate::unix_ms_now, std::thread::sleep);
    if resolution == ForcedStopResolution::TeardownRequired {
        let _ = perform_teardown(window, state, attempt.attempt, reason);
    }
    let diagnostics = state.forced_stop_diagnostics();
    log_forced_stop(reason, &diagnostics);
    diagnostics
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "http://127.0.0.1:43111";

    fn allow_origin() -> &'static str {
        ORIGIN
    }

    #[test]
    fn permission_decision_allows_only_exact_loopback_microphone_with_both_consents() {
        assert_eq!(
            evaluate_permission_request(
                "http://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            PermissionDecision::Allow
        );
        assert_eq!(
            evaluate_permission_request(
                "http://127.0.0.1:43111",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            PermissionDecision::Allow
        );

        let denied = [
            (
                "http://127.0.0.1:43112/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://localhost:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "https://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://127.0.0.1.evil.com:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://example.com/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                "",
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                "http://127.0.0.1:43111/path",
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                "HTTP://127.0.0.1:43111",
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Other,
                true,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                false,
                true,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                false,
            ),
            (
                "http://127.0.0.1:43111/index.html",
                ORIGIN,
                PermissionKind::Microphone,
                false,
                false,
            ),
            (
                "about:blank",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            (
                "data:text/html,hello",
                ORIGIN,
                PermissionKind::Microphone,
                true,
                true,
            ),
            ("", ORIGIN, PermissionKind::Microphone, true, true),
            (
                "http://127.0.0.1:43111/index.html",
                "http://127.0.0.1:0",
                PermissionKind::Microphone,
                true,
                true,
            ),
        ];
        for (origin_url, expected, kind, mic, open) in denied {
            assert_eq!(
                evaluate_permission_request(origin_url, expected, kind, mic, open),
                PermissionDecision::Deny,
                "must silently deny origin={origin_url} expected={expected} kind={kind:?} mic={mic} open={open}"
            );
        }
    }

    #[test]
    fn permission_state_tracks_expected_origin_and_denies_until_all_conditions_hold() {
        let state = WebViewPermissionState::new();
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        state.set_expected_origin(Some("http://127.0.0.1:43111".to_owned()));
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        state.apply_consent_admission(true, false);
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        state.set_open_mic_enabled(true);
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Microphone),
            PermissionDecision::Allow
        );
        assert_eq!(
            state.evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Other),
            PermissionDecision::Deny
        );
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43112/", PermissionKind::Microphone),
            PermissionDecision::Deny
        );

        state.apply_consent_admission(true, true);
        assert_eq!(
            state
                .evaluate_permission_request("http://127.0.0.1:43111/", PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        state.set_open_mic_enabled(true);
        state.revoke_all_admissions();
        let diagnostics = state.diagnostics();
        assert_eq!(diagnostics.expected_origin.as_deref(), Some(ORIGIN));
        assert!(!diagnostics.mic_consent_accepted);
        assert!(!diagnostics.open_mic_enabled);
        assert_eq!(diagnostics.last_decision, Some(PermissionDecision::Deny));
        assert_eq!(
            diagnostics.forced_stop.last_outcome,
            ForcedStopOutcome::NotRequested
        );

        state.set_expected_origin(Some("http://127.0.0.1:43111/path".to_owned()));
        assert_eq!(state.diagnostics().expected_origin, None);
        let _ = allow_origin();
    }

    #[test]
    fn forced_stop_timeout_boundary_is_1500ms_and_requires_teardown_only_before_ack() {
        assert_eq!(
            STOP_MICROPHONE_SCRIPT,
            "window.__GAMEBUDDY_STOP_MICROPHONE__?.()"
        );
        assert!(!should_trigger_teardown(1_000, 2_499, false));
        assert!(should_trigger_teardown(1_000, 2_500, false));
        assert!(should_trigger_teardown(1_000, 9_999, false));
        assert!(!should_trigger_teardown(1_000, 2_500, true));

        let state = WebViewPermissionState::new();
        let attempt = state.begin_forced_stop(1_000);
        assert_eq!(attempt.attempt, 1);
        assert_eq!(attempt.deadline_ms, 2_500);
        assert!(!state.poll_forced_stop_timeout(attempt.attempt, 2_499));
        assert!(state.poll_forced_stop_timeout(attempt.attempt, 2_500));
        assert!(!state.poll_forced_stop_timeout(attempt.attempt, 2_501));
        let diagnostics = state.forced_stop_diagnostics();
        assert!(diagnostics.stop_script_issued);
        assert!(diagnostics.timed_out);
        assert_eq!(
            diagnostics.last_outcome,
            ForcedStopOutcome::TimedOutTeardownRequired
        );
        assert!(!diagnostics.page_acknowledged);
        assert!(!diagnostics.teardown_triggered);
    }

    #[test]
    fn forced_stop_ack_precedes_timeout_and_records_teardown_diagnostics() {
        assert!(stop_script_result_acknowledged("true"));
        assert!(stop_script_result_acknowledged("\"ack\""));
        assert!(!stop_script_result_acknowledged(""));
        assert!(!stop_script_result_acknowledged("null"));
        assert!(!stop_script_result_acknowledged("undefined"));
        assert!(!stop_script_result_acknowledged("false"));

        let state = WebViewPermissionState::new();
        let first = state.begin_forced_stop(1_000);
        assert!(state.acknowledge_forced_stop(first.attempt, 1_100));
        assert!(!state.acknowledge_forced_stop(first.attempt, 1_200));
        assert!(!state.poll_forced_stop_timeout(first.attempt, 2_600));
        let first_diag = state.forced_stop_diagnostics();
        assert!(first_diag.page_acknowledged);
        assert_eq!(first_diag.acknowledged_at_ms, Some(1_100));
        assert!(!first_diag.timed_out);
        assert!(!first_diag.teardown_triggered);
        assert_eq!(first_diag.last_outcome, ForcedStopOutcome::PageAcknowledged);

        let second = state.begin_forced_stop(3_000);
        assert_eq!(second.attempt, 2);
        assert!(!state.acknowledge_forced_stop(first.attempt, 3_100));
        assert!(state.poll_forced_stop_timeout(second.attempt, 4_500));
        state.record_teardown_issued(
            second.attempt,
            "mic_consent_revoked",
            TEARDOWN_NAVIGATION_URL,
            true,
        );
        let second_diag = state.forced_stop_diagnostics();
        assert_eq!(second_diag.attempts, 2);
        assert_eq!(second_diag.current_attempt, Some(2));
        assert!(second_diag.timed_out);
        assert!(second_diag.teardown_triggered);
        assert!(second_diag.teardown_succeeded);
        assert_eq!(second_diag.teardown_target.as_deref(), Some("about:blank"));
        assert_eq!(
            second_diag.last_reason.as_deref(),
            Some("mic_consent_revoked")
        );
        assert_eq!(second_diag.last_outcome, ForcedStopOutcome::TeardownIssued);
    }

    #[test]
    fn forced_stop_await_uses_injected_clock_and_triggers_teardown_at_exact_timeout() {
        let state = WebViewPermissionState::new();
        let attempt = state.begin_forced_stop(1_000);
        let now = std::cell::Cell::new(1_000_u64);
        let mut sleeps = 0_u32;
        let resolution = await_forced_stop_resolution(
            &state,
            &attempt,
            || now.get(),
            |duration| {
                assert_eq!(duration, FORCED_STOP_POLL_INTERVAL);
                now.set(now.get().saturating_add(100));
                sleeps += 1;
            },
        );
        assert_eq!(resolution, ForcedStopResolution::TeardownRequired);
        assert_eq!(sleeps, 15);
        assert_eq!(now.get(), 2_500);
        let diagnostics = state.forced_stop_diagnostics();
        assert!(diagnostics.timed_out);
        assert_eq!(
            diagnostics.last_outcome,
            ForcedStopOutcome::TimedOutTeardownRequired
        );
    }

    #[test]
    fn forced_stop_await_returns_acknowledged_without_teardown_when_page_acks() {
        let state = Arc::new(WebViewPermissionState::new());
        let attempt = state.begin_forced_stop(1_000);
        assert!(state.acknowledge_forced_stop(attempt.attempt, 1_100));
        let mut sleeps = 0_u32;
        let resolution = await_forced_stop_resolution(&state, &attempt, || 1_100, |_| sleeps += 1);
        assert_eq!(resolution, ForcedStopResolution::Acknowledged);
        assert_eq!(sleeps, 0);
        let diagnostics = state.forced_stop_diagnostics();
        assert!(!diagnostics.timed_out);
        assert!(!diagnostics.teardown_triggered);
        assert_eq!(
            diagnostics.last_outcome,
            ForcedStopOutcome::PageAcknowledged
        );
    }

    #[test]
    fn superseded_forced_stop_attempt_requires_teardown_for_stale_wait() {
        let state = Arc::new(WebViewPermissionState::new());
        let first = state.begin_forced_stop(1_000);
        let second = state.begin_forced_stop(1_000);
        assert_ne!(first.attempt, second.attempt);
        let resolution = await_forced_stop_resolution(&state, &first, || 1_000, |_| {});
        assert_eq!(resolution, ForcedStopResolution::TeardownRequired);
        assert!(state.acknowledge_forced_stop(second.attempt, 1_100));
    }
}
