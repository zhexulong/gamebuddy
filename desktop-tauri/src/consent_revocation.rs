use std::fs;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::update::{is_reparse, top_level_entries};
use crate::voice_supervisor::{
    ConsentState, VOICE_DISCLOSURE_CONTRACT, VOICE_MIC_DISCLOSURE_CONTRACT, VoiceAdmissionControl,
    VoiceAdmissions, VoiceSupervisorTransition,
};
use crate::webview_permission::{ForcedStopDiagnostics, WebViewPermissionState};

pub(crate) const REVOCATION_TOKEN_ENV: &str = "GAMEBUDDY_DESKTOP_REVOCATION_TOKEN";
pub(crate) const CONSENT_REVOCATION_ENDPOINT_FILE_NAME: &str = "consent-revocation-endpoint.json";
pub(crate) const CONSENT_REVOCATION_ENDPOINT_SCHEMA: &str =
    "gamebuddy-desktop-consent-revocation-endpoint/v1";
pub(crate) const CONSENT_REVOCATION_EVENT_SCHEMA: &str = "gamebuddy-desktop-consent-revocation/v1";
pub(crate) const CONSENT_REVOCATION_EVENTS_PATH: &str = "/events";
pub(crate) const REVOCATION_TOKEN_HEADER: &str = "x-gamebuddy-revocation-token";
pub(crate) const REVOCATION_HEARTBEAT_TIMEOUT_MS: u64 = 15_000;
const REVOCATION_CONNECT_TIMEOUT_MS: u64 = 1_000;
const REVOCATION_RECONNECT_DELAY_MS: u64 = 500;
const REVOCATION_READ_POLL_TIMEOUT_MS: u64 = 100;
const REVOCATION_RECONNECT_SLICE_MS: u64 = 25;
const MAX_HTTP_HEADER_BYTES: usize = 32 * 1024;
const MAX_CHUNK_BYTES: usize = 256 * 1024;
const MAX_SSE_FRAME_BYTES: usize = 64 * 1024;
const CONSENT_EVENT_FIELDS: [&str; 7] = [
    "schema",
    "revision",
    "cloudTtsConsent",
    "micConsent",
    "micDisclosureVersion",
    "cloudTtsDisclosureVersion",
    "issuedAtMs",
];

pub(crate) fn is_valid_revocation_token(token: &str) -> bool {
    (32..=128).contains(&token.len())
        && token
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConsentRevocationEndpoint {
    pub(crate) pid: u32,
    pub(crate) port: u16,
}

fn unique_field<'a>(entries: &'a [(String, Value)], name: &str) -> Result<&'a Value, &'static str> {
    let mut found = None;
    for (key, value) in entries {
        if key == name {
            if found.is_some() {
                return Err("duplicate_field");
            }
            found = Some(value);
        }
    }
    found.ok_or("missing_field")
}

const ENDPOINT_FIELDS: usize = 4;

fn parse_endpoint(
    bytes: &[u8],
    expected_host_pid: Option<u32>,
) -> Result<ConsentRevocationEndpoint, &'static str> {
    let entries = top_level_entries(bytes).map_err(|_| "endpoint_invalid_json")?;
    if entries.len() != ENDPOINT_FIELDS {
        return Err("endpoint_unexpected_field_count");
    }
    let schema = unique_field(&entries, "schema")?
        .as_str()
        .ok_or("endpoint_invalid_schema")?;
    if schema != CONSENT_REVOCATION_ENDPOINT_SCHEMA {
        return Err("endpoint_invalid_schema");
    }
    let pid_value = unique_field(&entries, "pid")?
        .as_i64()
        .ok_or("endpoint_invalid_pid")?;
    let pid = u32::try_from(pid_value).map_err(|_| "endpoint_invalid_pid")?;
    if pid == 0 {
        return Err("endpoint_invalid_pid");
    }
    if expected_host_pid.is_some_and(|expected| expected != pid) {
        return Err("endpoint_pid_mismatch");
    }
    let port_value = unique_field(&entries, "port")?
        .as_i64()
        .ok_or("endpoint_invalid_port")?;
    let port = u16::try_from(port_value).map_err(|_| "endpoint_invalid_port")?;
    if port == 0 {
        return Err("endpoint_invalid_port");
    }
    unique_field(&entries, "recordedAtUnixMs")?
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or("endpoint_invalid_recorded_at")?;
    Ok(ConsentRevocationEndpoint { pid, port })
}

fn parse_consent_state(value: &Value) -> Result<ConsentState, &'static str> {
    match value.as_str() {
        Some("accepted") => Ok(ConsentState::Accepted),
        Some("revoked") => Ok(ConsentState::Revoked),
        Some("undecided") => Ok(ConsentState::Undecided),
        _ => Err("invalid_consent_state"),
    }
}

fn parse_optional_disclosure(value: &Value) -> Result<Option<String>, &'static str> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) if !text.is_empty() => Ok(Some(text.clone())),
        _ => Err("invalid_disclosure_version"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConsentSnapshot {
    pub(crate) revision: i64,
    pub(crate) cloud_tts_consent: ConsentState,
    pub(crate) mic_consent: ConsentState,
    pub(crate) cloud_tts_disclosure_version: Option<String>,
    pub(crate) mic_disclosure_version: Option<String>,
    pub(crate) issued_at_ms: Option<i64>,
}

impl ConsentSnapshot {
    pub(crate) fn new(
        revision: i64,
        cloud_tts_consent: ConsentState,
        mic_consent: ConsentState,
        cloud_tts_disclosure_version: Option<String>,
        mic_disclosure_version: Option<String>,
        issued_at_ms: Option<i64>,
    ) -> Self {
        Self {
            revision,
            cloud_tts_consent,
            mic_consent,
            cloud_tts_disclosure_version,
            mic_disclosure_version,
            issued_at_ms,
        }
    }

    pub(crate) fn cloud_tts_admitted(&self) -> bool {
        self.cloud_tts_consent == ConsentState::Accepted
            && self.cloud_tts_disclosure_version.as_deref() == Some(VOICE_DISCLOSURE_CONTRACT)
    }

    pub(crate) fn mic_admitted(&self) -> bool {
        self.mic_consent == ConsentState::Accepted
            && self.mic_disclosure_version.as_deref() == Some(VOICE_MIC_DISCLOSURE_CONTRACT)
    }

    pub(crate) fn admissions(&self) -> VoiceAdmissions {
        VoiceAdmissions {
            cloud_tts_admitted: self.cloud_tts_admitted(),
            capture_admitted: self.mic_admitted(),
        }
    }

    fn same_consent_payload(&self, other: &Self) -> bool {
        self.cloud_tts_consent == other.cloud_tts_consent
            && self.mic_consent == other.mic_consent
            && self.cloud_tts_disclosure_version == other.cloud_tts_disclosure_version
            && self.mic_disclosure_version == other.mic_disclosure_version
    }
}

pub(crate) fn parse_consent_event(bytes: &[u8]) -> Result<ConsentSnapshot, &'static str> {
    let entries = top_level_entries(bytes).map_err(|_| "event_invalid_json")?;
    if entries.len() != CONSENT_EVENT_FIELDS.len() {
        return Err("event_unexpected_field_count");
    }
    let schema = unique_field(&entries, "schema")?
        .as_str()
        .ok_or("event_invalid_schema")?;
    if schema != CONSENT_REVOCATION_EVENT_SCHEMA {
        return Err("event_invalid_schema");
    }
    let revision = unique_field(&entries, "revision")?
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or("event_invalid_revision")?;
    let cloud_tts_consent = parse_consent_state(unique_field(&entries, "cloudTtsConsent")?)?;
    let mic_consent = parse_consent_state(unique_field(&entries, "micConsent")?)?;
    let mic_disclosure_version =
        parse_optional_disclosure(unique_field(&entries, "micDisclosureVersion")?)?;
    let cloud_tts_disclosure_version =
        parse_optional_disclosure(unique_field(&entries, "cloudTtsDisclosureVersion")?)?;
    let issued_at_ms = unique_field(&entries, "issuedAtMs")?
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or("event_invalid_issued_at_ms")?;
    Ok(ConsentSnapshot::new(
        revision,
        cloud_tts_consent,
        mic_consent,
        cloud_tts_disclosure_version,
        mic_disclosure_version,
        Some(issued_at_ms),
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RevisionApplyOutcome {
    Updated,
    IdempotentNoOp,
    FreshSyncRestored,
    StaleIgnored,
    ConflictFailClosed,
}

impl RevisionApplyOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Updated => "updated",
            Self::IdempotentNoOp => "idempotent_noop",
            Self::FreshSyncRestored => "fresh_sync_restored",
            Self::StaleIgnored => "stale_ignored",
            Self::ConflictFailClosed => "conflict_fail_closed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FailClosedReason {
    HostUnreachable,
    HeartbeatTimeout,
    RevisionConflict,
    ProtocolViolation,
}

impl FailClosedReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::HostUnreachable => "host_unreachable",
            Self::HeartbeatTimeout => "heartbeat_timeout",
            Self::RevisionConflict => "revision_conflict",
            Self::ProtocolViolation => "protocol_violation",
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct RevisionTracker {
    last_applied: Option<ConsentSnapshot>,
    fail_closed: Option<FailClosedReason>,
}

impl RevisionTracker {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn last_applied(&self) -> Option<&ConsentSnapshot> {
        self.last_applied.as_ref()
    }

    pub(crate) fn fail_closed(&self) -> Option<FailClosedReason> {
        self.fail_closed
    }

    pub(crate) fn mark_fail_closed(&mut self, reason: FailClosedReason) {
        self.fail_closed = Some(reason);
    }

    pub(crate) fn apply(&mut self, snapshot: ConsentSnapshot) -> RevisionApplyOutcome {
        match &self.last_applied {
            None => {
                self.fail_closed = None;
                self.last_applied = Some(snapshot);
                RevisionApplyOutcome::Updated
            }
            Some(current) if snapshot.revision > current.revision => {
                self.fail_closed = None;
                self.last_applied = Some(snapshot);
                RevisionApplyOutcome::Updated
            }
            Some(current) if snapshot.revision == current.revision => {
                if snapshot.same_consent_payload(current) {
                    RevisionApplyOutcome::IdempotentNoOp
                } else {
                    self.fail_closed = Some(FailClosedReason::RevisionConflict);
                    RevisionApplyOutcome::ConflictFailClosed
                }
            }
            Some(current) => {
                if snapshot.same_consent_payload(current) {
                    RevisionApplyOutcome::StaleIgnored
                } else {
                    self.fail_closed = Some(FailClosedReason::RevisionConflict);
                    RevisionApplyOutcome::ConflictFailClosed
                }
            }
        }
    }

    pub(crate) fn apply_fresh(&mut self, snapshot: ConsentSnapshot) -> RevisionApplyOutcome {
        match &self.last_applied {
            None => {
                self.fail_closed = None;
                self.last_applied = Some(snapshot);
                RevisionApplyOutcome::Updated
            }
            Some(current) if snapshot.revision > current.revision => {
                self.fail_closed = None;
                self.last_applied = Some(snapshot);
                RevisionApplyOutcome::Updated
            }
            Some(current) if snapshot.revision == current.revision => {
                if snapshot.same_consent_payload(current) {
                    if self.fail_closed.is_some() {
                        self.fail_closed = None;
                        RevisionApplyOutcome::FreshSyncRestored
                    } else {
                        RevisionApplyOutcome::IdempotentNoOp
                    }
                } else {
                    self.fail_closed = Some(FailClosedReason::RevisionConflict);
                    RevisionApplyOutcome::ConflictFailClosed
                }
            }
            Some(_) => {
                self.fail_closed = Some(FailClosedReason::RevisionConflict);
                RevisionApplyOutcome::ConflictFailClosed
            }
        }
    }
}

pub(crate) trait ForcedStopActuator: Send + Sync {
    fn trigger_forced_stop(
        &self,
        permission_state: &Arc<WebViewPermissionState>,
        now_unix_ms: u64,
        reason: &str,
    ) -> ForcedStopDiagnostics;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ConsentCoordinatorOutcome {
    pub(crate) revision_outcome: Option<RevisionApplyOutcome>,
    pub(crate) fail_closed: Option<FailClosedReason>,
    pub(crate) live_admissions: VoiceAdmissions,
    pub(crate) permission_mic_accepted: bool,
    pub(crate) permission_open_mic_enabled: bool,
    pub(crate) forced_stop_triggered: bool,
    pub(crate) forced_stop: Option<ForcedStopDiagnostics>,
    pub(crate) voice_transition: Option<VoiceSupervisorTransition>,
}

impl ConsentCoordinatorOutcome {
    fn log(&self) {
        let revision_outcome = self
            .revision_outcome
            .map(RevisionApplyOutcome::as_str)
            .unwrap_or("none");
        let fail_closed = self
            .fail_closed
            .map(FailClosedReason::as_str)
            .unwrap_or("none");
        let voice_action = self
            .voice_transition
            .as_ref()
            .map(|transition| {
                format!(
                    "{}:running={}:cloud={}:capture={}",
                    transition.action.as_str(),
                    transition.gateway_running,
                    transition.live_admissions.cloud_tts_admitted,
                    transition.live_admissions.capture_admitted
                )
            })
            .unwrap_or_else(|| "none".to_owned());
        let forced_stop = self
            .forced_stop
            .as_ref()
            .map(|diagnostics| {
                format!(
                    "{}:acked={}:timedOut={}:teardown={}:succeeded={}",
                    match diagnostics.last_outcome {
                        crate::webview_permission::ForcedStopOutcome::NotRequested =>
                            "not_requested",
                        crate::webview_permission::ForcedStopOutcome::AwaitingPageAck =>
                            "awaiting_page_ack",
                        crate::webview_permission::ForcedStopOutcome::PageAcknowledged =>
                            "page_acknowledged",
                        crate::webview_permission::ForcedStopOutcome::TimedOutTeardownRequired =>
                            "timed_out_teardown_required",
                        crate::webview_permission::ForcedStopOutcome::TeardownIssued =>
                            "teardown_issued",
                        crate::webview_permission::ForcedStopOutcome::TeardownFailed =>
                            "teardown_failed",
                    },
                    diagnostics.page_acknowledged,
                    diagnostics.timed_out,
                    diagnostics.teardown_triggered,
                    diagnostics.teardown_succeeded
                )
            })
            .unwrap_or_else(|| "none".to_owned());
        eprintln!(
            "{{\"event\":\"consent_revocation_projection\",\"revision\":\"{revision_outcome}\",\"failClosed\":\"{fail_closed}\",\"cloudTtsAdmitted\":{},\"captureAdmitted\":{},\"permissionMicAccepted\":{},\"permissionOpenMicEnabled\":{},\"forcedStopTriggered\":{},\"forcedStop\":\"{forced_stop}\",\"voice\":\"{voice_action}\"}}",
            self.live_admissions.cloud_tts_admitted,
            self.live_admissions.capture_admitted,
            self.permission_mic_accepted,
            self.permission_open_mic_enabled,
            self.forced_stop_triggered
        );
    }
}

struct CoordinatorInner {
    tracker: RevisionTracker,
    live_admissions: VoiceAdmissions,
}

pub(crate) struct ConsentRevocationCoordinator {
    permission_state: Arc<WebViewPermissionState>,
    voice: Arc<dyn VoiceAdmissionControl>,
    forced_stop: Arc<dyn ForcedStopActuator>,
    inner: Mutex<CoordinatorInner>,
}

fn to_i64_saturating(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

impl ConsentRevocationCoordinator {
    pub(crate) fn new(
        permission_state: Arc<WebViewPermissionState>,
        voice: Arc<dyn VoiceAdmissionControl>,
        forced_stop: Arc<dyn ForcedStopActuator>,
    ) -> Self {
        Self {
            permission_state,
            voice,
            forced_stop,
            inner: Mutex::new(CoordinatorInner {
                tracker: RevisionTracker::new(),
                live_admissions: VoiceAdmissions::NONE,
            }),
        }
    }

    fn lock_inner(&self) -> MutexGuard<'_, CoordinatorInner> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub(crate) fn apply_event_json(
        &self,
        bytes: &[u8],
        now_ms: u64,
        fresh_connection: bool,
    ) -> ConsentCoordinatorOutcome {
        match parse_consent_event(bytes) {
            Ok(snapshot) => self.apply_snapshot(snapshot, now_ms, fresh_connection),
            Err(code) => {
                eprintln!(
                    "{{\"event\":\"consent_revocation_event_parse\",\"status\":\"rejected\",\"code\":\"{code}\"}}"
                );
                self.fail_closed(FailClosedReason::ProtocolViolation, now_ms)
            }
        }
    }

    pub(crate) fn apply_snapshot(
        &self,
        snapshot: ConsentSnapshot,
        now_ms: u64,
        fresh_connection: bool,
    ) -> ConsentCoordinatorOutcome {
        let (revision_outcome, previous_effective, previous_fail, fail_after, applied_snapshot) = {
            let mut inner = self.lock_inner();
            let previous_effective = inner.live_admissions;
            let previous_fail = inner.tracker.fail_closed();
            let revision_outcome = if fresh_connection {
                inner.tracker.apply_fresh(snapshot)
            } else {
                inner.tracker.apply(snapshot)
            };
            let fail_after = inner.tracker.fail_closed();
            let applied_snapshot = inner.tracker.last_applied().cloned();
            if revision_outcome == RevisionApplyOutcome::ConflictFailClosed {
                inner.live_admissions = VoiceAdmissions::NONE;
            }
            (
                revision_outcome,
                previous_effective,
                previous_fail,
                fail_after,
                applied_snapshot,
            )
        };

        if revision_outcome == RevisionApplyOutcome::ConflictFailClosed {
            return self.finish_fail_closed(
                Some(revision_outcome),
                FailClosedReason::RevisionConflict,
                previous_fail,
                previous_effective,
                now_ms,
            );
        }

        if matches!(
            revision_outcome,
            RevisionApplyOutcome::IdempotentNoOp | RevisionApplyOutcome::StaleIgnored
        ) {
            let outcome = if fail_after.is_some() {
                self.build_outcome(
                    Some(revision_outcome),
                    fail_after,
                    VoiceAdmissions::NONE,
                    false,
                    None,
                    None,
                )
            } else {
                self.build_outcome(
                    Some(revision_outcome),
                    None,
                    previous_effective,
                    false,
                    None,
                    None,
                )
            };
            outcome.log();
            return outcome;
        }

        let Some(applied) = applied_snapshot else {
            return self.fail_closed(FailClosedReason::ProtocolViolation, now_ms);
        };
        let admissions = applied.admissions();
        {
            let mut inner = self.lock_inner();
            inner.live_admissions = admissions;
        }
        let lost_cloud = previous_effective.cloud_tts_admitted && !admissions.cloud_tts_admitted;
        let lost_capture = previous_effective.capture_admitted && !admissions.capture_admitted;
        let revocation_triggered = lost_cloud || lost_capture;
        self.permission_state
            .apply_consent_admission(admissions.capture_admitted, revocation_triggered);
        let voice_transition = self
            .voice
            .apply_live_admissions(admissions, to_i64_saturating(now_ms));
        let forced_stop = if revocation_triggered {
            let reason = if lost_cloud && !lost_capture {
                "cloud_tts_consent_revoked"
            } else if lost_capture && !lost_cloud {
                "mic_consent_revoked"
            } else {
                "consent_revoked"
            };
            Some(
                self.forced_stop
                    .trigger_forced_stop(&self.permission_state, now_ms, reason),
            )
        } else {
            None
        };
        let outcome = self.build_outcome(
            Some(revision_outcome),
            None,
            admissions,
            revocation_triggered,
            forced_stop,
            Some(voice_transition),
        );
        outcome.log();
        outcome
    }

    pub(crate) fn fail_closed(
        &self,
        reason: FailClosedReason,
        now_ms: u64,
    ) -> ConsentCoordinatorOutcome {
        let (previous_effective, previous_fail) = {
            let mut inner = self.lock_inner();
            let previous_effective = inner.live_admissions;
            let previous_fail = inner.tracker.fail_closed();
            inner.tracker.mark_fail_closed(reason);
            inner.live_admissions = VoiceAdmissions::NONE;
            (previous_effective, previous_fail)
        };
        let outcome =
            self.finish_fail_closed(None, reason, previous_fail, previous_effective, now_ms);
        outcome.log();
        outcome
    }

    fn finish_fail_closed(
        &self,
        revision_outcome: Option<RevisionApplyOutcome>,
        reason: FailClosedReason,
        previous_fail: Option<FailClosedReason>,
        previous_effective: VoiceAdmissions,
        now_ms: u64,
    ) -> ConsentCoordinatorOutcome {
        {
            let mut inner = self.lock_inner();
            inner.live_admissions = VoiceAdmissions::NONE;
        }
        self.permission_state.revoke_all_admissions();
        let needs_actions = previous_fail != Some(reason) || previous_effective.any();
        let (forced_stop, voice_transition) = if needs_actions {
            let diagnostics = self.forced_stop.trigger_forced_stop(
                &self.permission_state,
                now_ms,
                reason.as_str(),
            );
            let transition = self
                .voice
                .apply_live_admissions(VoiceAdmissions::NONE, to_i64_saturating(now_ms));
            (Some(diagnostics), Some(transition))
        } else {
            (None, None)
        };
        let outcome = self.build_outcome(
            revision_outcome,
            Some(reason),
            VoiceAdmissions::NONE,
            needs_actions,
            forced_stop,
            voice_transition,
        );
        outcome.log();
        outcome
    }

    fn build_outcome(
        &self,
        revision_outcome: Option<RevisionApplyOutcome>,
        fail_closed: Option<FailClosedReason>,
        live_admissions: VoiceAdmissions,
        forced_stop_triggered: bool,
        forced_stop: Option<ForcedStopDiagnostics>,
        voice_transition: Option<VoiceSupervisorTransition>,
    ) -> ConsentCoordinatorOutcome {
        let permission = self.permission_state.diagnostics();
        ConsentCoordinatorOutcome {
            revision_outcome,
            fail_closed,
            live_admissions,
            permission_mic_accepted: permission.mic_consent_accepted,
            permission_open_mic_enabled: permission.open_mic_enabled,
            forced_stop_triggered,
            forced_stop,
            voice_transition,
        }
    }

    pub(crate) fn tick_voice_recovery(&self, now_ms: u64) -> Option<VoiceSupervisorTransition> {
        let transition = self.voice.recover_if_needed(to_i64_saturating(now_ms))?;
        eprintln!(
            "{{\"event\":\"voice_gateway_supervision_tick\",\"action\":\"{}\",\"gatewayRunning\":{},\"cloudTtsAdmitted\":{},\"captureAdmitted\":{}}}",
            transition.action.as_str(),
            transition.gateway_running,
            transition.live_admissions.cloud_tts_admitted,
            transition.live_admissions.capture_admitted
        );
        Some(transition)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct MonitorConfig {
    pub(crate) operational_root: PathBuf,
    pub(crate) revocation_token: String,
    pub(crate) expected_host_pid: Option<u32>,
    pub(crate) heartbeat_timeout_ms: u64,
    pub(crate) connect_timeout_ms: u64,
    pub(crate) reconnect_delay_ms: u64,
    pub(crate) read_poll_timeout_ms: u64,
}

impl MonitorConfig {
    pub(crate) fn production(
        operational_root: PathBuf,
        revocation_token: String,
        expected_host_pid: Option<u32>,
    ) -> Self {
        Self {
            operational_root,
            revocation_token,
            expected_host_pid,
            heartbeat_timeout_ms: REVOCATION_HEARTBEAT_TIMEOUT_MS,
            connect_timeout_ms: REVOCATION_CONNECT_TIMEOUT_MS,
            reconnect_delay_ms: REVOCATION_RECONNECT_DELAY_MS,
            read_poll_timeout_ms: REVOCATION_READ_POLL_TIMEOUT_MS,
        }
    }
}

pub(crate) struct ConsentRevocationMonitorHandle {
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl ConsentRevocationMonitorHandle {
    pub(crate) fn shutdown(mut self) {
        self.stop_and_join();
    }

    fn stop_and_join(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(join) = self.join.take()
            && join.join().is_err()
        {
            eprintln!(
                "{{\"event\":\"consent_revocation_monitor\",\"status\":\"thread_panicked\"}}"
            );
        }
    }
}

impl Drop for ConsentRevocationMonitorHandle {
    fn drop(&mut self) {
        self.stop_and_join();
    }
}

pub(crate) fn spawn_monitor(
    config: MonitorConfig,
    coordinator: Arc<ConsentRevocationCoordinator>,
) -> io::Result<ConsentRevocationMonitorHandle> {
    if !is_valid_revocation_token(&config.revocation_token) {
        let _ = coordinator.fail_closed(FailClosedReason::ProtocolViolation, unix_ms_now());
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "revocation token must be 32 hexadecimal characters",
        ));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop);
    let coordinator_thread = Arc::clone(&coordinator);
    let join = std::thread::Builder::new()
        .name("consent-revocation".to_owned())
        .spawn(move || {
            run_monitor_loop(&config, &coordinator_thread, &thread_stop);
        })?;
    Ok(ConsentRevocationMonitorHandle {
        stop,
        join: Some(join),
    })
}

fn unix_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

enum EndpointReadError {
    Unavailable,
    Invalid(&'static str),
}

fn read_endpoint_file(
    config: &MonitorConfig,
) -> Result<ConsentRevocationEndpoint, EndpointReadError> {
    let path = config
        .operational_root
        .join(CONSENT_REVOCATION_ENDPOINT_FILE_NAME);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(EndpointReadError::Unavailable);
        }
        Err(_) => return Err(EndpointReadError::Unavailable),
    };
    if !metadata.is_file() || is_reparse(&metadata) {
        return Err(EndpointReadError::Invalid("endpoint_not_ordinary_file"));
    }
    let bytes = fs::read(&path).map_err(|_| EndpointReadError::Unavailable)?;
    parse_endpoint(&bytes, config.expected_host_pid).map_err(EndpointReadError::Invalid)
}

#[derive(Debug, Clone, Copy)]
struct HttpResponseHead {
    chunked: bool,
}

fn parse_response_head(bytes: &[u8]) -> Result<HttpResponseHead, &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| "http_head_not_utf8")?;
    let mut lines = text.split("\r\n");
    let status_line = lines.next().ok_or("http_status_missing")?;
    let mut status_parts = status_line.split_whitespace();
    let version = status_parts.next().ok_or("http_status_missing")?;
    let status = status_parts.next().ok_or("http_status_missing")?;
    if !version.starts_with("HTTP/1.") {
        return Err("http_version_unsupported");
    }
    if status != "200" {
        return Err("http_status_not_ok");
    }
    let mut chunked = false;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err("http_header_invalid");
        };
        if name.trim().eq_ignore_ascii_case("transfer-encoding") {
            let lower = value.trim().to_ascii_lowercase();
            if lower.split(',').any(|token| token.trim() == "chunked") {
                chunked = true;
            }
        }
    }
    Ok(HttpResponseHead { chunked })
}

struct ChunkedBodyDecoder {
    remaining: usize,
    expect_trailing_crlf: bool,
}

impl ChunkedBodyDecoder {
    fn new() -> Self {
        Self {
            remaining: 0,
            expect_trailing_crlf: false,
        }
    }

    fn decode(&mut self, pending: &mut Vec<u8>) -> Result<(Vec<u8>, bool), &'static str> {
        let mut output = Vec::new();
        loop {
            if self.remaining > 0 {
                if pending.is_empty() {
                    break;
                }
                let take = self.remaining.min(pending.len());
                output.extend_from_slice(&pending[..take]);
                pending.drain(..take);
                self.remaining -= take;
                if self.remaining == 0 {
                    self.expect_trailing_crlf = true;
                }
                continue;
            }
            if self.expect_trailing_crlf {
                if pending.len() < 2 {
                    break;
                }
                if pending[0] != b'\r' || pending[1] != b'\n' {
                    return Err("chunk_trailing_crlf_invalid");
                }
                pending.drain(..2);
                self.expect_trailing_crlf = false;
                continue;
            }
            let Some(position) = find_crlf(pending) else {
                if pending.len() > 64 {
                    return Err("chunk_size_line_too_long");
                }
                break;
            };
            let line =
                std::str::from_utf8(&pending[..position]).map_err(|_| "chunk_size_invalid")?;
            let size_part = line.split(';').next().unwrap_or("").trim();
            if size_part.is_empty() || !size_part.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err("chunk_size_invalid");
            }
            let size = usize::from_str_radix(size_part, 16).map_err(|_| "chunk_size_invalid")?;
            if size > MAX_CHUNK_BYTES {
                return Err("chunk_too_large");
            }
            pending.drain(..position + 2);
            if size == 0 {
                return Ok((output, true));
            }
            self.remaining = size;
        }
        Ok((output, false))
    }
}

fn find_crlf(bytes: &[u8]) -> Option<usize> {
    bytes.windows(2).position(|window| window == b"\r\n")
}

fn find_header_end(bytes: &[u8]) -> Option<usize> {
    bytes.windows(4).position(|window| window == b"\r\n\r\n")
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SseItem {
    Event(String),
    Heartbeat,
}

struct SseParser {
    line: Vec<u8>,
    data_lines: Vec<String>,
    frame_bytes: usize,
}

impl SseParser {
    fn new() -> Self {
        Self {
            line: Vec::new(),
            data_lines: Vec::new(),
            frame_bytes: 0,
        }
    }

    fn feed(&mut self, bytes: &[u8]) -> Result<Vec<SseItem>, &'static str> {
        let mut items = Vec::new();
        for &byte in bytes {
            if byte == b'\n' {
                self.process_line(&mut items)?;
            } else {
                self.line.push(byte);
                if self.line.len() > MAX_SSE_FRAME_BYTES {
                    return Err("sse_line_too_long");
                }
            }
        }
        Ok(items)
    }

    fn process_line(&mut self, items: &mut Vec<SseItem>) -> Result<(), &'static str> {
        if self.line.last() == Some(&b'\r') {
            self.line.pop();
        }
        let line = std::str::from_utf8(&self.line).map_err(|_| "sse_line_not_utf8")?;
        if line.is_empty() {
            self.line.clear();
            if !self.data_lines.is_empty() {
                let payload = self.data_lines.join("\n");
                self.data_lines.clear();
                self.frame_bytes = 0;
                items.push(SseItem::Event(payload));
            }
            return Ok(());
        }
        if line.starts_with(':') {
            self.line.clear();
            items.push(SseItem::Heartbeat);
            return Ok(());
        }
        if let Some(rest) = line.strip_prefix("data:") {
            let value = rest.strip_prefix(' ').unwrap_or(rest);
            self.frame_bytes = self.frame_bytes.saturating_add(value.len());
            if self.frame_bytes > MAX_SSE_FRAME_BYTES {
                return Err("sse_frame_too_large");
            }
            self.data_lines.push(value.to_owned());
        }
        self.line.clear();
        Ok(())
    }
}

fn socket_would_block(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConnectionResult {
    Stopped,
    Disconnected,
    HeartbeatTimeout,
    Conflict,
    ProtocolViolation(&'static str),
}

struct MonitorRuntime<'a> {
    config: &'a MonitorConfig,
    coordinator: &'a ConsentRevocationCoordinator,
    stop: &'a AtomicBool,
    last_activity_ms: u64,
    reported_failure: Option<FailClosedReason>,
    ever_synced: bool,
}

impl<'a> MonitorRuntime<'a> {
    fn new(
        config: &'a MonitorConfig,
        coordinator: &'a ConsentRevocationCoordinator,
        stop: &'a AtomicBool,
    ) -> Self {
        Self {
            config,
            coordinator,
            stop,
            last_activity_ms: unix_ms_now(),
            reported_failure: None,
            ever_synced: false,
        }
    }

    fn heartbeat_expired(&self, now_ms: u64) -> bool {
        now_ms.saturating_sub(self.last_activity_ms) >= self.config.heartbeat_timeout_ms
    }

    fn report_failure(&mut self, reason: FailClosedReason, now_ms: u64) {
        if self.reported_failure != Some(reason) {
            let _ = self.coordinator.fail_closed(reason, now_ms);
            self.reported_failure = Some(reason);
        }
    }

    fn sleep_reconnect(&mut self) {
        let deadline = unix_ms_now().saturating_add(self.config.reconnect_delay_ms);
        while !self.stop.load(Ordering::Acquire) {
            let now = unix_ms_now();
            if now >= deadline {
                break;
            }
            let remaining = deadline.saturating_sub(now);
            std::thread::sleep(Duration::from_millis(
                remaining.min(REVOCATION_RECONNECT_SLICE_MS),
            ));
        }
    }

    fn run(&mut self) {
        while !self.stop.load(Ordering::Acquire) {
            match read_endpoint_file(self.config) {
                Err(EndpointReadError::Invalid(code)) => {
                    eprintln!(
                        "{{\"event\":\"consent_revocation_endpoint\",\"status\":\"invalid\",\"code\":\"{code}\"}}"
                    );
                    let now = unix_ms_now();
                    self.report_failure(FailClosedReason::ProtocolViolation, now);
                    self.sleep_reconnect();
                    continue;
                }
                Err(EndpointReadError::Unavailable) => {
                    let now = unix_ms_now();
                    if self.ever_synced || self.heartbeat_expired(now) {
                        self.report_failure(FailClosedReason::HostUnreachable, now);
                    }
                    let _ = self.coordinator.tick_voice_recovery(now);
                    self.sleep_reconnect();
                    continue;
                }
                Ok(endpoint) => {
                    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, endpoint.port));
                    let timeout = Duration::from_millis(self.config.connect_timeout_ms.max(1));
                    let stream = match TcpStream::connect_timeout(&address, timeout) {
                        Ok(stream) => stream,
                        Err(_) => {
                            let now = unix_ms_now();
                            if self.ever_synced || self.heartbeat_expired(now) {
                                self.report_failure(FailClosedReason::HostUnreachable, now);
                            }
                            let _ = self.coordinator.tick_voice_recovery(now);
                            self.sleep_reconnect();
                            continue;
                        }
                    };
                    let result = self.connect_and_stream(stream, endpoint.port);
                    match result {
                        ConnectionResult::Stopped => break,
                        ConnectionResult::Disconnected => {
                            let now = unix_ms_now();
                            self.report_failure(FailClosedReason::HostUnreachable, now);
                        }
                        ConnectionResult::HeartbeatTimeout => {
                            let now = unix_ms_now();
                            self.report_failure(FailClosedReason::HeartbeatTimeout, now);
                        }
                        ConnectionResult::Conflict => {
                            let now = unix_ms_now();
                            self.report_failure(FailClosedReason::RevisionConflict, now);
                        }
                        ConnectionResult::ProtocolViolation(code) => {
                            eprintln!(
                                "{{\"event\":\"consent_revocation_stream\",\"status\":\"protocol_violation\",\"code\":\"{code}\"}}"
                            );
                            let now = unix_ms_now();
                            self.report_failure(FailClosedReason::ProtocolViolation, now);
                        }
                    }
                    self.sleep_reconnect();
                }
            }
        }
    }

    fn connect_and_stream(&mut self, mut stream: TcpStream, port: u16) -> ConnectionResult {
        let read_timeout = Duration::from_millis(self.config.read_poll_timeout_ms.max(1));
        if stream.set_read_timeout(Some(read_timeout)).is_err()
            || stream
                .set_write_timeout(Some(Duration::from_millis(1_000)))
                .is_err()
        {
            return ConnectionResult::Disconnected;
        }
        let _ = stream.set_nodelay(true);
        self.last_activity_ms = unix_ms_now();
        let request = format!(
            "GET {CONSENT_REVOCATION_EVENTS_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{REVOCATION_TOKEN_HEADER}: {}\r\nAccept: text/event-stream\r\nCache-Control: no-cache\r\nAccept-Encoding: identity\r\nConnection: keep-alive\r\n\r\n",
            self.config.revocation_token
        );
        if stream.write_all(request.as_bytes()).is_err() || stream.flush().is_err() {
            return ConnectionResult::Disconnected;
        }

        let mut pending = Vec::new();
        let mut buffer = [0_u8; 8192];
        let header_end = loop {
            if self.stop.load(Ordering::Acquire) {
                return ConnectionResult::Stopped;
            }
            if let Some(position) = find_header_end(&pending) {
                break position;
            }
            if pending.len() > MAX_HTTP_HEADER_BYTES {
                return ConnectionResult::ProtocolViolation("http_header_too_large");
            }
            match stream.read(&mut buffer) {
                Ok(0) => return ConnectionResult::Disconnected,
                Ok(count) => pending.extend_from_slice(&buffer[..count]),
                Err(error) if socket_would_block(&error) => {
                    if error.kind() != io::ErrorKind::Interrupted {
                        let now = unix_ms_now();
                        if self.heartbeat_expired(now) {
                            return ConnectionResult::HeartbeatTimeout;
                        }
                        let _ = self.coordinator.tick_voice_recovery(now);
                    }
                }
                Err(_) => return ConnectionResult::Disconnected,
            }
        };

        let head_bytes = pending[..header_end].to_vec();
        let body_leftover = pending.split_off(header_end + 4);
        let head = match parse_response_head(&head_bytes) {
            Ok(head) => head,
            Err(code) => return ConnectionResult::ProtocolViolation(code),
        };
        self.last_activity_ms = unix_ms_now();
        pending = body_leftover;

        let mut chunked = ChunkedBodyDecoder::new();
        let mut sse = SseParser::new();
        let mut first_event = true;
        loop {
            if self.stop.load(Ordering::Acquire) {
                return ConnectionResult::Stopped;
            }
            let (body_bytes, stream_ended) = if head.chunked {
                match chunked.decode(&mut pending) {
                    Ok(decoded) => decoded,
                    Err(code) => return ConnectionResult::ProtocolViolation(code),
                }
            } else {
                (std::mem::take(&mut pending), false)
            };
            if !body_bytes.is_empty() {
                let items = match sse.feed(&body_bytes) {
                    Ok(items) => items,
                    Err(code) => return ConnectionResult::ProtocolViolation(code),
                };
                for item in items {
                    let now = unix_ms_now();
                    self.last_activity_ms = now;
                    match item {
                        SseItem::Heartbeat => {
                            let _ = self.coordinator.tick_voice_recovery(now);
                        }
                        SseItem::Event(payload) => {
                            let outcome = self.coordinator.apply_event_json(
                                payload.as_bytes(),
                                now,
                                first_event,
                            );
                            first_event = false;
                            if outcome.fail_closed == Some(FailClosedReason::ProtocolViolation) {
                                return ConnectionResult::ProtocolViolation("event_invalid");
                            }
                            if outcome.revision_outcome
                                == Some(RevisionApplyOutcome::ConflictFailClosed)
                            {
                                return ConnectionResult::Conflict;
                            }
                            if outcome.fail_closed.is_none() {
                                self.reported_failure = None;
                                self.ever_synced = true;
                            }
                        }
                    }
                }
            }
            if stream_ended {
                return ConnectionResult::Disconnected;
            }
            let now = unix_ms_now();
            if self.heartbeat_expired(now) {
                return ConnectionResult::HeartbeatTimeout;
            }
            match stream.read(&mut buffer) {
                Ok(0) => return ConnectionResult::Disconnected,
                Ok(count) => pending.extend_from_slice(&buffer[..count]),
                Err(error) if socket_would_block(&error) => {
                    if error.kind() != io::ErrorKind::Interrupted {
                        let now = unix_ms_now();
                        if self.heartbeat_expired(now) {
                            return ConnectionResult::HeartbeatTimeout;
                        }
                        let _ = self.coordinator.tick_voice_recovery(now);
                    }
                }
                Err(_) => return ConnectionResult::Disconnected,
            }
        }
    }
}

fn run_monitor_loop(
    config: &MonitorConfig,
    coordinator: &ConsentRevocationCoordinator,
    stop: &AtomicBool,
) {
    let mut runtime = MonitorRuntime::new(config, coordinator, stop);
    runtime.run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_supervisor::{
        GatewayProcessHandle, GatewayProcessSpawner, VoiceGatewaySupervision,
        VoiceGatewaySupervisor, VoiceSupervisorAction,
    };
    use crate::webview_permission::{
        ForcedStopOutcome, PermissionDecision, PermissionKind, WebViewPermissionState,
    };
    use std::net::TcpListener;
    use std::path::Path;
    use std::sync::mpsc;

    const ORIGIN: &str = "http://127.0.0.1:43111";
    const CLOUD_DISCLOSURE: &str = "mimo-cloud-tts-v1";
    const MIC_DISCLOSURE: &str = "mic-open-v1";
    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn snapshot(
        revision: i64,
        cloud: &str,
        mic: &str,
        cloud_disclosure: Option<&str>,
        mic_disclosure: Option<&str>,
    ) -> ConsentSnapshot {
        ConsentSnapshot::new(
            revision,
            parse_consent_state(&Value::String(cloud.to_owned())).unwrap(),
            parse_consent_state(&Value::String(mic.to_owned())).unwrap(),
            cloud_disclosure.map(str::to_owned),
            mic_disclosure.map(str::to_owned),
            Some(1_700_000_000_000_i64 + revision),
        )
    }

    fn accepted_both(revision: i64) -> ConsentSnapshot {
        snapshot(
            revision,
            "accepted",
            "accepted",
            Some(CLOUD_DISCLOSURE),
            Some(MIC_DISCLOSURE),
        )
    }

    fn event_json(
        revision: i64,
        cloud: &str,
        mic: &str,
        cloud_disclosure: Option<&str>,
        mic_disclosure: Option<&str>,
    ) -> String {
        let cloud_disc = cloud_disclosure
            .map(|value| format!("\"{value}\""))
            .unwrap_or_else(|| "null".to_owned());
        let mic_disc = mic_disclosure
            .map(|value| format!("\"{value}\""))
            .unwrap_or_else(|| "null".to_owned());
        format!(
            "{{\"schema\":\"{CONSENT_REVOCATION_EVENT_SCHEMA}\",\"revision\":{revision},\"cloudTtsConsent\":\"{cloud}\",\"micConsent\":\"{mic}\",\"micDisclosureVersion\":{mic_disc},\"cloudTtsDisclosureVersion\":{cloud_disc},\"issuedAtMs\":{}}}",
            1_700_000_000_000_i64 + revision
        )
    }

    struct FakeVoiceControl {
        admissions: Mutex<Vec<VoiceAdmissions>>,
    }

    impl FakeVoiceControl {
        fn new() -> Self {
            Self {
                admissions: Mutex::new(Vec::new()),
            }
        }

        fn admissions_seen(&self) -> Vec<VoiceAdmissions> {
            self.admissions.lock().unwrap().clone()
        }
    }

    impl VoiceAdmissionControl for FakeVoiceControl {
        fn apply_live_admissions(
            &self,
            admissions: VoiceAdmissions,
            _now_unix_ms: i64,
        ) -> VoiceSupervisorTransition {
            let action = if admissions.any() {
                VoiceSupervisorAction::StartedOrRestarted
            } else {
                VoiceSupervisorAction::StoppedNoAdmission
            };
            let transition = VoiceSupervisorTransition::new(action, admissions, admissions.any());
            self.admissions.lock().unwrap().push(admissions);
            transition
        }
    }

    struct FakeForcedStop {
        calls: Mutex<Vec<String>>,
        timeout: Mutex<bool>,
    }

    impl FakeForcedStop {
        fn new(timeout: bool) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                timeout: Mutex::new(timeout),
            }
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl ForcedStopActuator for FakeForcedStop {
        fn trigger_forced_stop(
            &self,
            permission_state: &Arc<WebViewPermissionState>,
            now_unix_ms: u64,
            reason: &str,
        ) -> ForcedStopDiagnostics {
            self.calls.lock().unwrap().push(reason.to_owned());
            let attempt = permission_state.begin_forced_stop(now_unix_ms);
            if *self.timeout.lock().unwrap() {
                let timed_out = permission_state.poll_forced_stop_timeout(
                    attempt.attempt,
                    attempt
                        .issued_at_ms
                        .saturating_add(crate::webview_permission::FORCED_STOP_ACK_TIMEOUT_MS),
                );
                if timed_out {
                    permission_state.record_teardown_issued(
                        attempt.attempt,
                        reason,
                        crate::webview_permission::TEARDOWN_NAVIGATION_URL,
                        true,
                    );
                }
            } else {
                assert!(
                    permission_state.acknowledge_forced_stop(attempt.attempt, now_unix_ms + 50)
                );
            }
            permission_state.forced_stop_diagnostics()
        }
    }

    struct CoordinatorFixture {
        permission: Arc<WebViewPermissionState>,
        voice: Arc<FakeVoiceControl>,
        forced: Arc<FakeForcedStop>,
        coordinator: ConsentRevocationCoordinator,
    }

    impl CoordinatorFixture {
        fn new(timeout: bool) -> Self {
            let permission = Arc::new(WebViewPermissionState::new());
            permission.set_expected_origin(Some(ORIGIN.to_owned()));
            let voice = Arc::new(FakeVoiceControl::new());
            let forced = Arc::new(FakeForcedStop::new(timeout));
            let coordinator = ConsentRevocationCoordinator::new(
                Arc::clone(&permission),
                Arc::clone(&voice) as Arc<dyn VoiceAdmissionControl>,
                Arc::clone(&forced) as Arc<dyn ForcedStopActuator>,
            );
            Self {
                permission,
                voice,
                forced,
                coordinator,
            }
        }
    }

    #[test]
    fn revision_tracker_enforces_monotonic_rules_and_conflict_fail_closed() {
        let mut tracker = RevisionTracker::new();
        assert_eq!(
            tracker.apply(accepted_both(1)),
            RevisionApplyOutcome::Updated
        );
        assert_eq!(tracker.last_applied().unwrap().revision, 1);
        assert!(tracker.fail_closed().is_none());

        let repeat = accepted_both(1);
        assert_eq!(tracker.apply(repeat), RevisionApplyOutcome::IdempotentNoOp);
        assert_eq!(tracker.last_applied().unwrap().revision, 1);

        let stale_same_payload = accepted_both(0);
        assert_eq!(
            tracker.apply(stale_same_payload),
            RevisionApplyOutcome::StaleIgnored
        );
        assert_eq!(tracker.last_applied().unwrap().revision, 1);
        assert!(tracker.fail_closed().is_none());

        let stale_conflict = snapshot(
            0,
            "revoked",
            "accepted",
            Some(CLOUD_DISCLOSURE),
            Some(MIC_DISCLOSURE),
        );
        assert_eq!(
            tracker.apply(stale_conflict),
            RevisionApplyOutcome::ConflictFailClosed
        );
        assert_eq!(
            tracker.fail_closed(),
            Some(FailClosedReason::RevisionConflict)
        );
        assert_eq!(tracker.last_applied().unwrap().revision, 1);

        let same_rev_conflict = snapshot(
            1,
            "accepted",
            "revoked",
            Some(CLOUD_DISCLOSURE),
            Some(MIC_DISCLOSURE),
        );
        assert_eq!(
            tracker.apply(same_rev_conflict),
            RevisionApplyOutcome::ConflictFailClosed
        );
        let fresh_lower = snapshot(
            0,
            "accepted",
            "accepted",
            Some(CLOUD_DISCLOSURE),
            Some(MIC_DISCLOSURE),
        );
        assert_eq!(
            tracker.apply_fresh(fresh_lower),
            RevisionApplyOutcome::ConflictFailClosed
        );

        let skipped = snapshot(3, "revoked", "accepted", None, Some(MIC_DISCLOSURE));
        assert_eq!(
            tracker.apply(skipped.clone()),
            RevisionApplyOutcome::Updated
        );
        assert!(tracker.fail_closed().is_none());
        assert_eq!(tracker.last_applied().unwrap().revision, 3);
        assert!(!tracker.last_applied().unwrap().cloud_tts_admitted());
        assert!(tracker.last_applied().unwrap().mic_admitted());

        let mut fresh = RevisionTracker::new();
        assert_eq!(
            fresh.apply_fresh(accepted_both(5)),
            RevisionApplyOutcome::Updated
        );
        fresh.mark_fail_closed(FailClosedReason::HeartbeatTimeout);
        assert_eq!(
            fresh.apply_fresh(accepted_both(5)),
            RevisionApplyOutcome::FreshSyncRestored
        );
        assert!(fresh.fail_closed().is_none());
        assert_eq!(fresh.last_applied().unwrap().revision, 5);
    }

    #[test]
    fn consent_event_parser_validates_schema_and_effective_disclosures() {
        let parsed = parse_consent_event(
            event_json(2, "accepted", "revoked", Some(CLOUD_DISCLOSURE), None).as_bytes(),
        )
        .unwrap();
        assert_eq!(parsed.revision, 2);
        assert_eq!(parsed.cloud_tts_consent, ConsentState::Accepted);
        assert_eq!(parsed.mic_consent, ConsentState::Revoked);
        assert_eq!(parsed.mic_disclosure_version, None);
        assert!(parsed.cloud_tts_admitted());
        assert!(!parsed.mic_admitted());

        let wrong_disclosure = snapshot(
            1,
            "accepted",
            "accepted",
            Some("mimo-cloud-tts-v2"),
            Some(MIC_DISCLOSURE),
        );
        assert!(!wrong_disclosure.cloud_tts_admitted());
        assert!(wrong_disclosure.mic_admitted());

        for invalid in [
            "not json",
            "[]",
            "{\"schema\":\"wrong\"}",
            &event_json(
                1,
                "maybe",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            ),
            &event_json(
                -1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            ),
            &event_json(1, "accepted", "accepted", Some(CLOUD_DISCLOSURE), Some("")).replace(
                "\"micDisclosureVersion\":\"\"",
                "\"micDisclosureVersion\":7",
            ),
            &format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_EVENT_SCHEMA}\",\"revision\":1,\"cloudTtsConsent\":\"accepted\",\"micConsent\":\"accepted\",\"micDisclosureVersion\":null,\"cloudTtsDisclosureVersion\":null,\"issuedAtMs\":1,\"extra\":true}}"
            ),
        ] {
            assert!(
                parse_consent_event(invalid.as_bytes()).is_err(),
                "must reject {invalid}"
            );
        }
    }

    #[test]
    fn endpoint_parser_requires_schema_live_pid_and_port() {
        let valid = format!(
            "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":51234,\"recordedAtUnixMs\":1700000000000}}"
        );
        assert_eq!(
            parse_endpoint(valid.as_bytes(), Some(4242)).unwrap(),
            ConsentRevocationEndpoint {
                pid: 4242,
                port: 51234
            }
        );
        assert_eq!(parse_endpoint(valid.as_bytes(), None).unwrap().port, 51234);
        for invalid in [
            "{\"schema\":\"wrong\",\"pid\":4242,\"port\":51234,\"recordedAtUnixMs\":1}".to_string(),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":0,\"port\":51234,\"recordedAtUnixMs\":1}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":0,\"recordedAtUnixMs\":1}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":65536,\"recordedAtUnixMs\":1}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"recordedAtUnixMs\":1}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":51234}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":51234,\"recordedAtUnixMs\":-1}}"
            ),
            format!(
                "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":4242,\"port\":51234,\"recordedAtUnixMs\":1,\"extra\":true}}"
            ),
            "not json".to_owned(),
        ] {
            assert!(parse_endpoint(invalid.as_bytes(), Some(4242)).is_err());
        }
        assert_eq!(
            parse_endpoint(valid.as_bytes(), Some(9999)).unwrap_err(),
            "endpoint_pid_mismatch"
        );
    }

    #[test]
    fn revocation_token_and_production_heartbeat_match_host_contract() {
        assert_eq!(REVOCATION_TOKEN_ENV, "GAMEBUDDY_DESKTOP_REVOCATION_TOKEN");
        assert_eq!(
            CONSENT_REVOCATION_ENDPOINT_FILE_NAME,
            "consent-revocation-endpoint.json"
        );
        assert_eq!(REVOCATION_TOKEN_HEADER, "x-gamebuddy-revocation-token");
        assert_eq!(CONSENT_REVOCATION_EVENTS_PATH, "/events");
        assert_eq!(
            CONSENT_REVOCATION_EVENT_SCHEMA,
            "gamebuddy-desktop-consent-revocation/v1"
        );
        assert_eq!(
            CONSENT_REVOCATION_ENDPOINT_SCHEMA,
            "gamebuddy-desktop-consent-revocation-endpoint/v1"
        );
        assert_eq!(REVOCATION_HEARTBEAT_TIMEOUT_MS, 15_000);
        let config = MonitorConfig::production(
            PathBuf::from(r"C:\tmp\operational"),
            TOKEN.to_owned(),
            Some(4242),
        );
        assert_eq!(config.heartbeat_timeout_ms, 15_000);
        assert!(is_valid_revocation_token(TOKEN));
        assert!(is_valid_revocation_token(&"a".repeat(128)));
        assert!(is_valid_revocation_token(&"0".repeat(32)));
        for invalid in [
            "",
            "0123456789abcdef0123456789abcde",
            "0123456789ABCDEF0123456789abcdef",
            "0123456789abcdef0123456789abcdeg",
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdefg",
        ] {
            assert!(
                !is_valid_revocation_token(invalid),
                "must reject token len={} value={invalid}",
                invalid.len()
            );
        }
        assert!(!is_valid_revocation_token(&"a".repeat(129)));
    }

    #[test]
    fn coordinator_cloud_consent_accepted_revoked_accepted_keeps_mic_admission_independent() {
        let fixture = CoordinatorFixture::new(false);
        let accepted = fixture.coordinator.apply_event_json(
            event_json(
                1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            1_000,
            true,
        );
        assert!(accepted.live_admissions.cloud_tts_admitted);
        assert!(accepted.live_admissions.capture_admitted);
        fixture.permission.set_open_mic_enabled(true);

        let cloud_revoked = fixture.coordinator.apply_event_json(
            event_json(2, "revoked", "accepted", None, Some(MIC_DISCLOSURE)).as_bytes(),
            2_000,
            false,
        );
        assert!(cloud_revoked.forced_stop_triggered);
        assert!(!cloud_revoked.live_admissions.cloud_tts_admitted);
        assert!(cloud_revoked.live_admissions.capture_admitted);
        assert!(cloud_revoked.permission_mic_accepted);
        assert!(!cloud_revoked.permission_open_mic_enabled);
        assert_eq!(
            fixture.forced.calls(),
            vec!["cloud_tts_consent_revoked".to_owned()]
        );
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions {
                cloud_tts_admitted: false,
                capture_admitted: true,
            })
        );

        let cloud_reaccepted = fixture.coordinator.apply_event_json(
            event_json(
                3,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            3_000,
            false,
        );
        assert!(!cloud_reaccepted.forced_stop_triggered);
        assert!(cloud_reaccepted.live_admissions.cloud_tts_admitted);
        assert!(cloud_reaccepted.live_admissions.capture_admitted);
        assert!(cloud_reaccepted.permission_mic_accepted);
        assert!(!cloud_reaccepted.permission_open_mic_enabled);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        fixture.permission.set_open_mic_enabled(true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );
        assert_eq!(fixture.forced.calls().len(), 1);
        assert_eq!(
            fixture.voice.admissions_seen(),
            vec![
                VoiceAdmissions {
                    cloud_tts_admitted: true,
                    capture_admitted: true,
                },
                VoiceAdmissions {
                    cloud_tts_admitted: false,
                    capture_admitted: true,
                },
                VoiceAdmissions {
                    cloud_tts_admitted: true,
                    capture_admitted: true,
                },
            ]
        );
    }

    #[test]
    fn coordinator_accepted_revoked_accepted_chain_revokes_permission_and_voice() {
        let fixture = CoordinatorFixture::new(false);
        let accepted = fixture.coordinator.apply_event_json(
            event_json(
                1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            1_000,
            true,
        );
        assert_eq!(
            accepted.revision_outcome,
            Some(RevisionApplyOutcome::Updated)
        );
        assert!(accepted.fail_closed.is_none());
        assert!(accepted.live_admissions.cloud_tts_admitted);
        assert!(accepted.live_admissions.capture_admitted);
        assert!(accepted.permission_mic_accepted);
        assert!(!accepted.permission_open_mic_enabled);
        assert!(!accepted.forced_stop_triggered);
        assert!(fixture.forced.calls().is_empty());
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        fixture.permission.set_open_mic_enabled(true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );

        let revoked = fixture.coordinator.apply_event_json(
            event_json(2, "accepted", "revoked", Some(CLOUD_DISCLOSURE), None).as_bytes(),
            2_000,
            false,
        );
        assert_eq!(
            revoked.revision_outcome,
            Some(RevisionApplyOutcome::Updated)
        );
        assert!(revoked.forced_stop_triggered);
        assert!(revoked.live_admissions.cloud_tts_admitted);
        assert!(!revoked.live_admissions.capture_admitted);
        assert!(!revoked.permission_mic_accepted);
        assert!(!revoked.permission_open_mic_enabled);
        assert_eq!(
            fixture.forced.calls(),
            vec!["mic_consent_revoked".to_owned()]
        );
        let diagnostics = fixture.permission.diagnostics();
        assert!(!diagnostics.mic_consent_accepted);
        assert!(!diagnostics.open_mic_enabled);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions {
                cloud_tts_admitted: true,
                capture_admitted: false,
            })
        );

        let reaccepted = fixture.coordinator.apply_event_json(
            event_json(
                3,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            3_000,
            false,
        );
        assert_eq!(
            reaccepted.revision_outcome,
            Some(RevisionApplyOutcome::Updated)
        );
        assert!(reaccepted.live_admissions.cloud_tts_admitted);
        assert!(reaccepted.live_admissions.capture_admitted);
        assert!(reaccepted.permission_mic_accepted);
        assert!(!reaccepted.permission_open_mic_enabled);
        assert!(!reaccepted.forced_stop_triggered);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        fixture.permission.set_open_mic_enabled(true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );
        assert_eq!(fixture.forced.calls().len(), 1);
        assert_eq!(fixture.voice.admissions_seen().len(), 3);
        assert_eq!(
            fixture.voice.admissions_seen(),
            vec![
                VoiceAdmissions {
                    cloud_tts_admitted: true,
                    capture_admitted: true,
                },
                VoiceAdmissions {
                    cloud_tts_admitted: true,
                    capture_admitted: false,
                },
                VoiceAdmissions {
                    cloud_tts_admitted: true,
                    capture_admitted: true,
                },
            ]
        );
    }

    #[test]
    fn coordinator_keeps_independent_cloud_and_mic_revocations_split() {
        let fixture = CoordinatorFixture::new(true);
        let accepted = fixture.coordinator.apply_event_json(
            event_json(
                1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            1_000,
            true,
        );
        assert!(accepted.live_admissions.any());
        fixture.permission.set_open_mic_enabled(true);

        let cloud_revoked = fixture.coordinator.apply_event_json(
            event_json(2, "revoked", "accepted", None, Some(MIC_DISCLOSURE)).as_bytes(),
            2_000,
            false,
        );
        assert!(cloud_revoked.forced_stop_triggered);
        assert!(cloud_revoked.permission_mic_accepted);
        assert!(!cloud_revoked.permission_open_mic_enabled);
        assert!(!cloud_revoked.live_admissions.cloud_tts_admitted);
        assert!(cloud_revoked.live_admissions.capture_admitted);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.forced.calls(),
            vec!["cloud_tts_consent_revoked".to_owned()]
        );
        let diagnostics = cloud_revoked.forced_stop.expect("forced stop diagnostics");
        assert!(diagnostics.timed_out);
        assert!(diagnostics.teardown_succeeded);
        assert_eq!(diagnostics.last_outcome, ForcedStopOutcome::TeardownIssued);
        assert_eq!(diagnostics.teardown_target.as_deref(), Some("about:blank"));

        let mic_revoked = fixture.coordinator.apply_event_json(
            event_json(3, "revoked", "revoked", None, None).as_bytes(),
            3_000,
            false,
        );
        assert!(mic_revoked.forced_stop_triggered);
        assert!(!mic_revoked.live_admissions.cloud_tts_admitted);
        assert!(!mic_revoked.live_admissions.capture_admitted);
        assert!(!mic_revoked.permission_mic_accepted);
        assert_eq!(fixture.forced.calls().len(), 2);
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );
    }

    #[test]
    fn coordinator_fail_closed_on_unreachable_and_conflict_denies_and_stops_everything() {
        let fixture = CoordinatorFixture::new(false);
        fixture.coordinator.apply_event_json(
            event_json(
                1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            1_000,
            true,
        );
        fixture.permission.set_open_mic_enabled(true);

        let unreachable = fixture
            .coordinator
            .fail_closed(FailClosedReason::HostUnreachable, 2_000);
        assert_eq!(
            unreachable.fail_closed,
            Some(FailClosedReason::HostUnreachable)
        );
        assert_eq!(unreachable.live_admissions, VoiceAdmissions::NONE);
        assert!(!unreachable.permission_mic_accepted);
        assert!(!unreachable.permission_open_mic_enabled);
        assert!(unreachable.forced_stop_triggered);
        assert_eq!(fixture.forced.calls(), vec!["host_unreachable".to_owned()]);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );

        let repeated = fixture
            .coordinator
            .fail_closed(FailClosedReason::HostUnreachable, 2_100);
        assert!(!repeated.forced_stop_triggered);
        assert_eq!(repeated.live_admissions, VoiceAdmissions::NONE);
        assert_eq!(fixture.forced.calls().len(), 1);

        let recovered = fixture
            .coordinator
            .apply_snapshot(accepted_both(1), 3_000, true);
        assert_eq!(
            recovered.revision_outcome,
            Some(RevisionApplyOutcome::FreshSyncRestored)
        );
        assert!(recovered.fail_closed.is_none());
        assert!(recovered.live_admissions.any());

        let conflict = fixture.coordinator.apply_event_json(
            event_json(1, "accepted", "revoked", Some(CLOUD_DISCLOSURE), None).as_bytes(),
            4_000,
            false,
        );
        assert_eq!(
            conflict.revision_outcome,
            Some(RevisionApplyOutcome::ConflictFailClosed)
        );
        assert_eq!(
            conflict.fail_closed,
            Some(FailClosedReason::RevisionConflict)
        );
        assert_eq!(conflict.live_admissions, VoiceAdmissions::NONE);
        assert!(!conflict.permission_mic_accepted);
        assert!(conflict.forced_stop_triggered);
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );

        let invalid = fixture
            .coordinator
            .apply_event_json(b"not json", 5_000, false);
        assert_eq!(
            invalid.fail_closed,
            Some(FailClosedReason::ProtocolViolation)
        );
        assert_eq!(invalid.live_admissions, VoiceAdmissions::NONE);
        assert!(!invalid.permission_mic_accepted);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
    }

    #[test]
    fn coordinator_idempotent_and_stale_events_do_not_actuate_again() {
        let fixture = CoordinatorFixture::new(false);
        fixture.coordinator.apply_event_json(
            event_json(
                2,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            1_000,
            true,
        );
        let voice_calls_before = fixture.voice.admissions_seen().len();
        let forced_before = fixture.forced.calls().len();

        let repeat = fixture.coordinator.apply_event_json(
            event_json(
                2,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            2_000,
            false,
        );
        assert_eq!(
            repeat.revision_outcome,
            Some(RevisionApplyOutcome::IdempotentNoOp)
        );
        assert!(!repeat.forced_stop_triggered);
        assert_eq!(fixture.voice.admissions_seen().len(), voice_calls_before);
        assert_eq!(fixture.forced.calls().len(), forced_before);

        let stale = fixture.coordinator.apply_event_json(
            event_json(
                1,
                "accepted",
                "accepted",
                Some(CLOUD_DISCLOSURE),
                Some(MIC_DISCLOSURE),
            )
            .as_bytes(),
            3_000,
            false,
        );
        assert_eq!(
            stale.revision_outcome,
            Some(RevisionApplyOutcome::StaleIgnored)
        );
        assert!(!stale.forced_stop_triggered);
        assert_eq!(fixture.forced.calls().len(), forced_before);
        assert_eq!(fixture.voice.admissions_seen().len(), voice_calls_before);
    }

    #[test]
    fn sse_parser_and_chunked_decoder_handle_heartbeats_and_split_frames() {
        let mut parser = SseParser::new();
        assert!(
            parser
                .feed(b": heartbeat\n")
                .unwrap()
                .contains(&SseItem::Heartbeat)
        );
        let bytes = b"data: {\"a\":1}\n\ndata: {\"b\":\ndata: 2}\n\n";
        let items = parser.feed(bytes).unwrap();
        assert_eq!(
            items,
            vec![
                SseItem::Event("{\"a\":1}".to_owned()),
                SseItem::Event("{\"b\":\n2}".to_owned()),
            ]
        );
        assert!(parser.feed(&[b'x'; MAX_SSE_FRAME_BYTES + 2]).is_err());

        let mut decoder = ChunkedBodyDecoder::new();
        let mut pending = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n".to_vec();
        let (first, ended) = decoder.decode(&mut pending).unwrap();
        assert!(ended);
        assert_eq!(first, b"hello world");

        let mut partial = b"4\r\nab".to_vec();
        let (piece, ended) = decoder.decode(&mut partial).unwrap();
        assert_eq!(piece, b"ab");
        assert!(!ended);
        partial.extend_from_slice(b"cd\r\n0\r\n\r\n");
        let (piece, ended) = decoder.decode(&mut partial).unwrap();
        assert_eq!(piece, b"cd");
        assert!(ended);
    }

    fn write_chunk(stream: &mut TcpStream, payload: &str) {
        let bytes = payload.as_bytes();
        let header = format!("{:x}\r\n", bytes.len());
        stream.write_all(header.as_bytes()).unwrap();
        stream.write_all(bytes).unwrap();
        stream.write_all(b"\r\n").unwrap();
        stream.flush().unwrap();
    }

    fn write_http_sse_head(stream: &mut TcpStream, chunked: bool, port: u16, token: &str) {
        let transfer = if chunked {
            "Transfer-Encoding: chunked\r\n"
        } else {
            ""
        };
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\n{transfer}Connection: keep-alive\r\n\r\n"
        );
        let _ = (port, token);
        stream.write_all(head.as_bytes()).unwrap();
        stream.flush().unwrap();
    }

    fn read_request_head(stream: &mut TcpStream) -> String {
        let mut request = Vec::new();
        let mut chunk = [0_u8; 1024];
        loop {
            let count = stream.read(&mut chunk).unwrap();
            if count == 0 {
                break;
            }
            request.extend_from_slice(&chunk[..count]);
            if request.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        String::from_utf8_lossy(&request).into_owned()
    }

    fn write_endpoint(root: &Path, pid: u32, port: u16) {
        let json = format!(
            "{{\"schema\":\"{CONSENT_REVOCATION_ENDPOINT_SCHEMA}\",\"pid\":{pid},\"port\":{port},\"recordedAtUnixMs\":1700000000000}}\n"
        );
        fs::write(root.join(CONSENT_REVOCATION_ENDPOINT_FILE_NAME), json).unwrap();
    }

    fn scratch_root(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "gamebuddy-consent-revocation-{name}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn test_config(root: PathBuf, pid: Option<u32>, heartbeat_timeout_ms: u64) -> MonitorConfig {
        MonitorConfig {
            operational_root: root,
            revocation_token: TOKEN.to_owned(),
            expected_host_pid: pid,
            heartbeat_timeout_ms,
            connect_timeout_ms: 100,
            reconnect_delay_ms: 10,
            read_poll_timeout_ms: 20,
        }
    }

    fn wait_until(mut predicate: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            if predicate() {
                return;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for condition"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn monitor_streams_authenticated_chunked_sse_accepted_revoked_accepted() {
        let root = scratch_root("chunked-chain");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        write_endpoint(&root, std::process::id(), port);
        let expected_token = TOKEN.to_owned();
        let (sent_initial_tx, sent_initial_rx) = mpsc::channel();
        let (allow_revoke_tx, allow_revoke_rx) = mpsc::channel();
        let (sent_revoked_tx, sent_revoked_rx) = mpsc::channel();
        let (allow_reaccept_tx, allow_reaccept_rx) = mpsc::channel();
        let (sent_reaccept_tx, sent_reaccept_rx) = mpsc::channel();
        let (close_tx, close_rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_request_head(&mut stream);
            assert!(
                request.starts_with("GET /events HTTP/1.1\r\n"),
                "request: {request}"
            );
            assert!(
                request.contains(&format!("{REVOCATION_TOKEN_HEADER}: {expected_token}\r\n")),
                "request: {request}"
            );
            write_http_sse_head(&mut stream, true, port, &expected_token);
            write_chunk(
                &mut stream,
                &format!(
                    ": heartbeat\n\ndata: {}\n\n",
                    event_json(
                        1,
                        "accepted",
                        "accepted",
                        Some(CLOUD_DISCLOSURE),
                        Some(MIC_DISCLOSURE)
                    )
                ),
            );
            let _ = sent_initial_tx.send(());
            allow_revoke_rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            write_chunk(
                &mut stream,
                &format!(
                    ": heartbeat\n\ndata: {}\n\n",
                    event_json(2, "accepted", "revoked", Some(CLOUD_DISCLOSURE), None)
                ),
            );
            let _ = sent_revoked_tx.send(());
            allow_reaccept_rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            write_chunk(
                &mut stream,
                &format!(
                    "data: {}\n\n",
                    event_json(
                        3,
                        "accepted",
                        "accepted",
                        Some(CLOUD_DISCLOSURE),
                        Some(MIC_DISCLOSURE)
                    )
                ),
            );
            let _ = sent_reaccept_tx.send(());
            let _ = close_rx.recv_timeout(Duration::from_secs(5));
        });

        let fixture = CoordinatorFixture::new(false);
        let coordinator = Arc::new(ConsentRevocationCoordinator::new(
            Arc::clone(&fixture.permission),
            Arc::clone(&fixture.voice) as Arc<dyn VoiceAdmissionControl>,
            Arc::clone(&fixture.forced) as Arc<dyn ForcedStopActuator>,
        ));
        let handle = spawn_monitor(
            test_config(root.clone(), Some(std::process::id()), 5_000),
            Arc::clone(&coordinator),
        )
        .unwrap();

        sent_initial_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        wait_until(|| fixture.permission.diagnostics().mic_consent_accepted);
        fixture.permission.set_open_mic_enabled(true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );

        allow_revoke_tx.send(()).unwrap();
        sent_revoked_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        wait_until(|| !fixture.permission.diagnostics().mic_consent_accepted);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        wait_until(|| {
            fixture
                .voice
                .admissions_seen()
                .last()
                .is_some_and(|value| value.cloud_tts_admitted && !value.capture_admitted)
        });
        assert_eq!(
            fixture.forced.calls(),
            vec!["mic_consent_revoked".to_owned()]
        );

        allow_reaccept_tx.send(()).unwrap();
        sent_reaccept_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        wait_until(|| fixture.permission.diagnostics().mic_consent_accepted);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        fixture.permission.set_open_mic_enabled(true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );

        let _ = close_tx.send(());
        handle.shutdown();
        server.join().unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn monitor_fail_closes_when_host_unreachable_at_startup() {
        let root = scratch_root("startup-unreachable");
        let fixture = CoordinatorFixture::new(false);
        fixture.permission.set_consent_for_test(true, true);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Allow
        );
        let coordinator = Arc::new(ConsentRevocationCoordinator::new(
            Arc::clone(&fixture.permission),
            Arc::clone(&fixture.voice) as Arc<dyn VoiceAdmissionControl>,
            Arc::clone(&fixture.forced) as Arc<dyn ForcedStopActuator>,
        ));
        let handle = spawn_monitor(
            test_config(root.clone(), None, 80),
            Arc::clone(&coordinator),
        )
        .unwrap();
        wait_until(|| {
            !fixture.permission.diagnostics().mic_consent_accepted
                && fixture
                    .forced
                    .calls()
                    .contains(&"host_unreachable".to_owned())
        });
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );
        handle.shutdown();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn monitor_fail_closes_on_runtime_disconnect_and_heartbeat_timeout() {
        let root = scratch_root("runtime-failures");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        write_endpoint(&root, std::process::id(), port);

        let fixture = CoordinatorFixture::new(false);
        let coordinator = Arc::new(ConsentRevocationCoordinator::new(
            Arc::clone(&fixture.permission),
            Arc::clone(&fixture.voice) as Arc<dyn VoiceAdmissionControl>,
            Arc::clone(&fixture.forced) as Arc<dyn ForcedStopActuator>,
        ));
        let handle = spawn_monitor(
            test_config(root.clone(), None, 80),
            Arc::clone(&coordinator),
        )
        .unwrap();

        let (disconnect_tx, disconnect_rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _request = read_request_head(&mut stream);
            write_http_sse_head(&mut stream, false, port, TOKEN);
            let event = format!(
                "data: {}\n\n",
                event_json(
                    10,
                    "accepted",
                    "accepted",
                    Some(CLOUD_DISCLOSURE),
                    Some(MIC_DISCLOSURE)
                )
            );
            stream.write_all(event.as_bytes()).unwrap();
            stream.flush().unwrap();
            let _ = disconnect_rx.recv_timeout(Duration::from_secs(5));
            drop(stream);
        });

        wait_until(|| fixture.permission.diagnostics().mic_consent_accepted);
        let _ = disconnect_tx.send(());
        server.join().unwrap();
        wait_until(|| {
            fixture
                .forced
                .calls()
                .contains(&"host_unreachable".to_owned())
        });
        assert!(!fixture.permission.diagnostics().mic_consent_accepted);
        assert!(!fixture.permission.diagnostics().open_mic_enabled);
        assert_eq!(
            fixture
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );
        handle.shutdown();

        let root2 = scratch_root("heartbeat-timeout");
        let listener2 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port2 = listener2.local_addr().unwrap().port();
        write_endpoint(&root2, std::process::id(), port2);
        let fixture2 = CoordinatorFixture::new(false);
        let coordinator2 = Arc::new(ConsentRevocationCoordinator::new(
            Arc::clone(&fixture2.permission),
            Arc::clone(&fixture2.voice) as Arc<dyn VoiceAdmissionControl>,
            Arc::clone(&fixture2.forced) as Arc<dyn ForcedStopActuator>,
        ));
        let handle2 = spawn_monitor(
            test_config(root2.clone(), None, 120),
            Arc::clone(&coordinator2),
        )
        .unwrap();
        let (close_tx2, close_rx2) = mpsc::channel();
        let server2 = std::thread::spawn(move || {
            let (mut stream, _) = listener2.accept().unwrap();
            let _request = read_request_head(&mut stream);
            write_http_sse_head(&mut stream, false, port2, TOKEN);
            let event = format!(
                "data: {}\n\n",
                event_json(
                    20,
                    "accepted",
                    "accepted",
                    Some(CLOUD_DISCLOSURE),
                    Some(MIC_DISCLOSURE)
                )
            );
            stream.write_all(event.as_bytes()).unwrap();
            stream.flush().unwrap();
            let _ = close_rx2.recv_timeout(Duration::from_secs(5));
        });
        wait_until(|| fixture2.permission.diagnostics().mic_consent_accepted);
        fixture2.permission.set_open_mic_enabled(true);
        wait_until(|| {
            fixture2
                .forced
                .calls()
                .contains(&"heartbeat_timeout".to_owned())
        });
        assert!(!fixture2.permission.diagnostics().mic_consent_accepted);
        assert!(!fixture2.permission.diagnostics().open_mic_enabled);
        assert_eq!(
            fixture2
                .permission
                .evaluate_permission_request(ORIGIN, PermissionKind::Microphone),
            PermissionDecision::Deny
        );
        assert_eq!(
            fixture2.voice.admissions_seen().last().copied(),
            Some(VoiceAdmissions::NONE)
        );
        let _ = close_tx2.send(());
        handle2.shutdown();
        server2.join().unwrap();
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(root2);
    }

    #[test]
    fn supervisor_recomputation_stops_gateway_and_does_not_resurrect_revoked_consent() {
        struct FakeProcess {
            alive: Arc<AtomicBool>,
            stopped: Arc<AtomicBool>,
        }
        impl GatewayProcessHandle for FakeProcess {
            fn is_alive(&mut self) -> bool {
                self.alive.load(Ordering::Acquire)
            }
            fn stop(&mut self) {
                self.stopped.store(true, Ordering::Release);
                self.alive.store(false, Ordering::Release);
            }
        }
        struct FakeSpawner {
            spawns: std::sync::atomic::AtomicUsize,
            alive_handles: Mutex<Vec<Arc<AtomicBool>>>,
            spawn_admissions: Mutex<Vec<VoiceAdmissions>>,
        }
        impl GatewayProcessSpawner for FakeSpawner {
            fn spawn(
                &self,
                plan: &crate::voice_supervisor::VoiceGatewayLaunchPlan,
                _environment: &std::collections::BTreeMap<String, String>,
            ) -> io::Result<Box<dyn GatewayProcessHandle>> {
                self.spawns.fetch_add(1, Ordering::AcqRel);
                self.spawn_admissions.lock().unwrap().push(VoiceAdmissions {
                    cloud_tts_admitted: plan.cloud_tts_admitted(),
                    capture_admitted: plan.capture_admitted(),
                });
                let alive = Arc::new(AtomicBool::new(true));
                self.alive_handles.lock().unwrap().push(Arc::clone(&alive));
                Ok(Box::new(FakeProcess {
                    alive,
                    stopped: Arc::new(AtomicBool::new(false)),
                }))
            }
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "gamebuddy-voice-supervisor-recompute-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        let node = dir.join("node.exe");
        let entry = dir.join("gateway.js");
        fs::write(&node, b"node").unwrap();
        fs::write(&entry, b"entry").unwrap();
        let mut base_environment = std::collections::BTreeMap::new();
        base_environment.insert("SystemRoot".to_owned(), r"C:\Windows".to_owned());
        base_environment.insert("TEMP".to_owned(), dir.to_string_lossy().into_owned());
        base_environment.insert("TMP".to_owned(), dir.to_string_lossy().into_owned());
        base_environment.insert(
            "LOCALAPPDATA".to_owned(),
            dir.to_string_lossy().into_owned(),
        );
        let recipe = crate::voice_supervisor::VoiceGatewayLaunchRecipe {
            node_path: node,
            entry_path: entry,
            port: 41235,
            token: "0123456789abcdef0123456789abcdef".to_owned(),
            persona: None,
            output_device: "default".to_owned(),
            input_device: None,
            base_environment,
            runtime_env: std::collections::BTreeMap::new(),
        };
        let spawner = Arc::new(FakeSpawner {
            spawns: std::sync::atomic::AtomicUsize::new(0),
            alive_handles: Mutex::new(Vec::new()),
            spawn_admissions: Mutex::new(Vec::new()),
        });
        struct SharedSpawner(Arc<FakeSpawner>);
        impl GatewayProcessSpawner for SharedSpawner {
            fn spawn(
                &self,
                plan: &crate::voice_supervisor::VoiceGatewayLaunchPlan,
                environment: &std::collections::BTreeMap<String, String>,
            ) -> io::Result<Box<dyn GatewayProcessHandle>> {
                self.0.spawn(plan, environment)
            }
        }
        let initial = VoiceAdmissions {
            cloud_tts_admitted: true,
            capture_admitted: true,
        };
        let initial_alive = Arc::new(AtomicBool::new(true));
        let initial_stopped = Arc::new(AtomicBool::new(false));
        let mut supervisor = VoiceGatewaySupervisor::new(
            Some(recipe),
            initial,
            Some(Box::new(FakeProcess {
                alive: initial_alive,
                stopped: initial_stopped,
            })),
            Box::new(SharedSpawner(Arc::clone(&spawner))),
        );
        assert_eq!(supervisor.live_admissions(), initial);
        let revoked = supervisor.apply_live_admissions(VoiceAdmissions::NONE, 1_000);
        assert_eq!(revoked.action, VoiceSupervisorAction::StoppedNoAdmission);
        assert!(!revoked.gateway_running);
        let tick = supervisor.recover_after_gateway_exit(2_000);
        assert_eq!(tick.action, VoiceSupervisorAction::NoAdmission);
        assert!(!tick.gateway_running);
        assert_eq!(spawner.spawns.load(Ordering::Acquire), 0);

        let partial_admissions = VoiceAdmissions {
            cloud_tts_admitted: false,
            capture_admitted: true,
        };
        let partial = supervisor.apply_live_admissions(partial_admissions, 3_000);
        assert_eq!(partial.action, VoiceSupervisorAction::StartedOrRestarted);
        assert!(partial.gateway_running);
        assert_eq!(spawner.spawns.load(Ordering::Acquire), 1);
        {
            let handles = spawner.alive_handles.lock().unwrap();
            handles.last().unwrap().store(false, Ordering::Release);
        }
        let recovered_from_crash = supervisor.recover_after_gateway_exit(3_500);
        assert_eq!(
            recovered_from_crash.action,
            VoiceSupervisorAction::StartedOrRestarted
        );
        assert!(recovered_from_crash.gateway_running);
        assert_eq!(recovered_from_crash.live_admissions, partial_admissions);
        assert_eq!(spawner.spawns.load(Ordering::Acquire), 2);
        assert_eq!(
            spawner.spawn_admissions.lock().unwrap().clone(),
            vec![partial_admissions, partial_admissions]
        );

        let stopped = supervisor.apply_live_admissions(VoiceAdmissions::NONE, 4_000);
        assert_eq!(stopped.action, VoiceSupervisorAction::StoppedNoAdmission);
        {
            let handles = spawner.alive_handles.lock().unwrap();
            handles.last().unwrap().store(false, Ordering::Release);
        }
        let recovered = supervisor.recover_after_gateway_exit(5_000);
        assert_eq!(recovered.action, VoiceSupervisorAction::NoAdmission);
        assert!(!recovered.gateway_running);
        assert_eq!(spawner.spawns.load(Ordering::Acquire), 2);
        let _ = VoiceGatewaySupervision::close;
        let _ = fs::remove_dir_all(dir);
    }
}
