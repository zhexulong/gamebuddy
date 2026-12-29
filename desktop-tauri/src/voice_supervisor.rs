use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::companion_switch::{format_utc_stamp_ms, prune_verdict_files};
use crate::layout::is_fully_qualified_path;
use crate::update::is_ordinary_file;

pub(crate) const INVALID_PLAYER_PREFERENCE_STORE_CODE: &str = "invalid_player_preference_store";
pub(crate) const VOICE_PREFERENCE_SCHEMA_VERSION: i64 = 1;
pub(crate) const VOICE_DISCLOSURE_CONTRACT: &str = "mimo-cloud-tts-v1";
pub(crate) const VOICE_MIC_DISCLOSURE_CONTRACT: &str = "mic-open-v1";
pub(crate) const VOICE_PREFERENCE_CONSUMED_KEYS: [&str; 24] = [
    "schemaVersion",
    "revision",
    "disclosureVersion",
    "consent",
    "decidedAtMs",
    "outputDevice",
    "persona",
    "inputDevice",
    "micDisclosureVersion",
    "micConsent",
    "micDecidedAtMs",
    "pttHotkey",
    "transcriptDeliveryMode",
    "vadMode",
    "vadSensitivity",
    "vadHangoverMs",
    "bargeInEnabled",
    "bargeInSensitivity",
    "asrLocale",
    "outputVolume",
    "speechSpeed",
    "speechPitch",
    "stripActionBeats",
    "gameSurfaceTtsEnabled",
];
const VOICE_PREFERENCE_DEFAULTED_WHEN_ABSENT_KEYS: [&str; 17] = [
    "inputDevice",
    "micDisclosureVersion",
    "micConsent",
    "micDecidedAtMs",
    "pttHotkey",
    "transcriptDeliveryMode",
    "vadMode",
    "vadSensitivity",
    "vadHangoverMs",
    "bargeInEnabled",
    "bargeInSensitivity",
    "asrLocale",
    "outputVolume",
    "speechSpeed",
    "speechPitch",
    "stripActionBeats",
    "gameSurfaceTtsEnabled",
];

pub(crate) const VOICE_GATEWAY_TOKEN_MIN_LENGTH: usize = 16;
pub(crate) const VOICE_GATEWAY_TOKEN_MAX_LENGTH: usize = 256;
pub(crate) const VOICE_OWNER_WATCH_PRELOAD: &str =
    "data:text/javascript,process.stdin.on('end',()=>process.exit(0)).resume()";
pub(crate) const VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE: &str = "desktop-consent-v1";
pub(crate) const VOICE_CAPTURE_ADMISSION_ENV_VALUE: &str = "desktop-mic-consent-v1";
pub(crate) const VOICE_OPERATOR_CREDENTIAL_KEYS: [&str; 2] = ["MIMO_API_KEY", "GROQ_API_KEY"];
pub(crate) const VOICE_OUTPUT_DEVICE_DEFAULT: &str = "default";

pub(crate) const VOICE_LAUNCH_VERDICT_SCHEMA: &str = "gamebuddy-desktop-voice-launch/v1";
pub(crate) const VOICE_LAUNCH_REFUSED_OUTCOME: &str = "voice_launch_refused";
pub(crate) const VOICE_LAUNCH_START_FAILED_OUTCOME: &str = "voice_launch_start_failed";
pub(crate) const VOICE_LAUNCH_START_FAILED_CODE: &str = "voice_gateway_start_failed";
pub(crate) const RETAINED_VOICE_VERDICTS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConsentState {
    Undecided,
    Accepted,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct VoiceAdmissions {
    pub(crate) cloud_tts_admitted: bool,
    pub(crate) capture_admitted: bool,
}

impl VoiceAdmissions {
    pub(crate) const NONE: Self = Self {
        cloud_tts_admitted: false,
        capture_admitted: false,
    };

    pub(crate) fn any(self) -> bool {
        self.cloud_tts_admitted || self.capture_admitted
    }

    pub(crate) fn from_preference(preference: &VoicePreference) -> Self {
        Self {
            cloud_tts_admitted: preference.cloud_tts_admitted(),
            capture_admitted: preference.mic_admitted(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VoiceSupervisorAction {
    NoAdmission,
    StoppedNoAdmission,
    RunningUnchanged,
    StartedOrRestarted,
    SpawnFailed,
    RecipeUnavailable,
}

impl VoiceSupervisorAction {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::NoAdmission => "no_admission",
            Self::StoppedNoAdmission => "stopped_no_admission",
            Self::RunningUnchanged => "running_unchanged",
            Self::StartedOrRestarted => "started_or_restarted",
            Self::SpawnFailed => "spawn_failed",
            Self::RecipeUnavailable => "recipe_unavailable",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VoiceSupervisorTransition {
    pub(crate) action: VoiceSupervisorAction,
    pub(crate) live_admissions: VoiceAdmissions,
    pub(crate) gateway_running: bool,
}

impl VoiceSupervisorTransition {
    pub(crate) fn new(
        action: VoiceSupervisorAction,
        live_admissions: VoiceAdmissions,
        gateway_running: bool,
    ) -> Self {
        Self {
            action,
            live_admissions,
            gateway_running,
        }
    }

    pub(crate) fn unavailable(admissions: VoiceAdmissions) -> Self {
        Self::new(VoiceSupervisorAction::RecipeUnavailable, admissions, false)
    }
}

pub(crate) trait VoiceAdmissionControl: Send + Sync {
    fn apply_live_admissions(
        &self,
        admissions: VoiceAdmissions,
        now_unix_ms: i64,
    ) -> VoiceSupervisorTransition;

    fn recover_if_needed(&self, _now_unix_ms: i64) -> Option<VoiceSupervisorTransition> {
        None
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct VoicePreference {
    pub(crate) consent: ConsentState,
    pub(crate) disclosure_version: Option<String>,
    pub(crate) revision: i64,
    pub(crate) output_device: Option<String>,
    pub(crate) input_device: Option<String>,
    pub(crate) mic_disclosure_version: Option<String>,
    pub(crate) mic_consent: ConsentState,
    pub(crate) persona: Option<String>,
    pub(crate) ptt_hotkey: Option<String>,
    pub(crate) asr_locale: Option<String>,
    pub(crate) vad_sensitivity: Option<f64>,
    pub(crate) barge_in_enabled: bool,
    pub(crate) strip_action_beats: bool,
}

impl VoicePreference {
    pub(crate) fn cloud_tts_admitted(&self) -> bool {
        self.consent == ConsentState::Accepted
    }

    pub(crate) fn mic_admitted(&self) -> bool {
        self.mic_consent == ConsentState::Accepted
    }

    pub(crate) fn gateway_admitted(&self) -> bool {
        self.cloud_tts_admitted() || self.mic_admitted()
    }

    pub(crate) fn selected_output_device(&self) -> &str {
        self.output_device
            .as_deref()
            .unwrap_or(VOICE_OUTPUT_DEVICE_DEFAULT)
    }

    fn undecided() -> Self {
        Self {
            consent: ConsentState::Undecided,
            disclosure_version: None,
            revision: 0,
            output_device: None,
            input_device: None,
            mic_disclosure_version: None,
            mic_consent: ConsentState::Undecided,
            persona: None,
            ptt_hotkey: None,
            asr_locale: None,
            vad_sensitivity: None,
            barge_in_enabled: true,
            strip_action_beats: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VoicePreferenceRefusal {
    reason: String,
}

impl VoicePreferenceRefusal {
    fn new(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
        }
    }

    pub(crate) fn reason(&self) -> &str {
        &self.reason
    }

    pub(crate) fn message(&self) -> String {
        format!("{INVALID_PLAYER_PREFERENCE_STORE_CODE}:{}", self.reason())
    }
}

impl fmt::Display for VoicePreferenceRefusal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message())
    }
}

impl std::error::Error for VoicePreferenceRefusal {}

pub(crate) fn is_opaque_voice_persona(value: &str) -> bool {
    let bytes = value.as_bytes();
    (1..=32).contains(&bytes.len())
        && bytes[0].is_ascii_lowercase()
        && bytes[1..]
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_')
}

fn is_valid_preference_output_device(value: &str) -> bool {
    let Some(suffix) = value.strip_prefix("waveout:") else {
        return false;
    };
    (1..=4).contains(&suffix.len()) && suffix.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_valid_preference_input_device(value: &str) -> bool {
    if let Some(suffix) = value.strip_prefix("wavein:") {
        return (1..=4).contains(&suffix.len()) && suffix.bytes().all(|byte| byte.is_ascii_digit());
    }
    if let Some(suffix) = value.strip_prefix("wasapi:") {
        return (1..=128).contains(&suffix.len())
            && suffix.bytes().all(|byte| {
                byte.is_ascii_alphanumeric()
                    || matches!(byte, b'_' | b'.' | b'{' | b'}' | b':' | b'-')
            });
    }
    false
}

fn valid_gateway_token(value: &str) -> bool {
    (VOICE_GATEWAY_TOKEN_MIN_LENGTH..=VOICE_GATEWAY_TOKEN_MAX_LENGTH).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn valid_gateway_output_device(value: &str) -> bool {
    value == VOICE_OUTPUT_DEVICE_DEFAULT
        || value
            .strip_prefix("waveout:")
            .map(|suffix| {
                (1..=4).contains(&suffix.len()) && suffix.bytes().all(|byte| byte.is_ascii_digit())
            })
            .unwrap_or(false)
}

pub(crate) fn project_voice_preference(
    bytes: &[u8],
) -> Result<VoicePreference, VoicePreferenceRefusal> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| VoicePreferenceRefusal::new("unreadable_document"))?;
    let object = value
        .as_object()
        .ok_or_else(|| VoicePreferenceRefusal::new("not_an_object"))?;
    let required = |name: &str| -> Result<&Value, VoicePreferenceRefusal> {
        object
            .get(name)
            .ok_or_else(|| VoicePreferenceRefusal::new(format!("missing_field:{name}")))
    };
    for key in VOICE_PREFERENCE_CONSUMED_KEYS {
        if !object.contains_key(key) && VOICE_PREFERENCE_DEFAULTED_WHEN_ABSENT_KEYS.contains(&key) {
            continue;
        }
        let _ = required(key)?;
    }

    let schema_version = required("schemaVersion")?
        .as_i64()
        .filter(|value| *value == VOICE_PREFERENCE_SCHEMA_VERSION)
        .ok_or_else(|| VoicePreferenceRefusal::new("unsupported_schema_version"))?;
    let _ = schema_version;

    let revision = required("revision")?
        .as_i64()
        .filter(|value| *value >= 0)
        .ok_or_else(|| VoicePreferenceRefusal::new("invalid_revision"))?;

    let disclosure_version = match required("disclosureVersion")? {
        Value::Null => None,
        Value::String(text) if text == VOICE_DISCLOSURE_CONTRACT => Some(text.clone()),
        _ => return Err(VoicePreferenceRefusal::new("invalid_disclosure_version")),
    };

    let consent = match required("consent")? {
        Value::String(text) => match text.as_str() {
            "undecided" => ConsentState::Undecided,
            "accepted" => ConsentState::Accepted,
            "revoked" => ConsentState::Revoked,
            _ => return Err(VoicePreferenceRefusal::new("invalid_consent")),
        },
        _ => return Err(VoicePreferenceRefusal::new("invalid_consent")),
    };

    let decided_at_ms = match required("decidedAtMs")? {
        Value::Null => None,
        value => Some(
            value
                .as_i64()
                .filter(|decided| *decided >= 0)
                .ok_or_else(|| VoicePreferenceRefusal::new("invalid_decided_at_ms"))?,
        ),
    };

    if consent == ConsentState::Undecided
        && (disclosure_version.is_some() || decided_at_ms.is_some())
    {
        return Err(VoicePreferenceRefusal::new("consent_evidence_mismatch"));
    }
    if consent == ConsentState::Accepted
        && disclosure_version.as_deref() != Some(VOICE_DISCLOSURE_CONTRACT)
    {
        return Err(VoicePreferenceRefusal::new("consent_evidence_mismatch"));
    }
    if consent != ConsentState::Undecided && decided_at_ms.is_none() {
        return Err(VoicePreferenceRefusal::new("consent_evidence_mismatch"));
    }

    let output_device = match required("outputDevice")? {
        Value::Null => None,
        Value::String(text) if is_valid_preference_output_device(text) => Some(text.clone()),
        _ => return Err(VoicePreferenceRefusal::new("invalid_output_device")),
    };

    let persona = match required("persona")? {
        Value::Null => None,
        Value::String(text) if is_opaque_voice_persona(text) => Some(text.clone()),
        _ => return Err(VoicePreferenceRefusal::new("invalid_persona")),
    };

    let input_device = match object.get("inputDevice") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if is_valid_preference_input_device(text) => Some(text.clone()),
        _ => return Err(VoicePreferenceRefusal::new("invalid_input_device")),
    };

    let mic_disclosure_version = match object.get("micDisclosureVersion") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if text == VOICE_MIC_DISCLOSURE_CONTRACT => Some(text.clone()),
        _ => {
            return Err(VoicePreferenceRefusal::new(
                "invalid_mic_disclosure_version",
            ));
        }
    };

    let mic_consent = match object.get("micConsent") {
        None => ConsentState::Undecided,
        Some(Value::String(text)) => match text.as_str() {
            "undecided" => ConsentState::Undecided,
            "accepted" => ConsentState::Accepted,
            "revoked" => ConsentState::Revoked,
            _ => return Err(VoicePreferenceRefusal::new("invalid_mic_consent")),
        },
        Some(_) => return Err(VoicePreferenceRefusal::new("invalid_mic_consent")),
    };

    let mic_decided_at_ms = match object.get("micDecidedAtMs") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            value
                .as_i64()
                .filter(|decided| *decided >= 0)
                .ok_or_else(|| VoicePreferenceRefusal::new("invalid_mic_decided_at_ms"))?,
        ),
    };

    if mic_consent == ConsentState::Undecided
        && (mic_disclosure_version.is_some() || mic_decided_at_ms.is_some())
    {
        return Err(VoicePreferenceRefusal::new("mic_consent_evidence_mismatch"));
    }
    if mic_consent == ConsentState::Accepted
        && mic_disclosure_version.as_deref() != Some(VOICE_MIC_DISCLOSURE_CONTRACT)
    {
        return Err(VoicePreferenceRefusal::new("mic_consent_evidence_mismatch"));
    }
    if mic_consent != ConsentState::Undecided && mic_decided_at_ms.is_none() {
        return Err(VoicePreferenceRefusal::new("mic_consent_evidence_mismatch"));
    }

    let ptt_hotkey = match object.get("pttHotkey") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if !text.trim().is_empty() && text.len() <= 48 => {
            Some(text.trim().to_owned())
        }
        _ => return Err(VoicePreferenceRefusal::new("invalid_ptt_hotkey")),
    };
    let asr_locale = match object.get("asrLocale") {
        None | Some(Value::Null) => None,
        Some(Value::String(text))
            if !text.trim().is_empty()
                && text.len() <= 64
                && text
                    .trim()
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') =>
        {
            let trimmed = text.trim();
            if trimmed.eq_ignore_ascii_case("auto") {
                None
            } else {
                Some(trimmed.to_owned())
            }
        }
        _ => return Err(VoicePreferenceRefusal::new("invalid_asr_locale")),
    };
    let vad_sensitivity = match object.get("vadSensitivity") {
        None => None,
        Some(value) => Some(
            value
                .as_f64()
                .filter(|v| v.is_finite() && (0.05..=0.95).contains(v))
                .ok_or_else(|| VoicePreferenceRefusal::new("invalid_vad_sensitivity"))?,
        ),
    };
    let barge_in_enabled = match object.get("bargeInEnabled") {
        None => true,
        Some(Value::Bool(enabled)) => *enabled,
        _ => return Err(VoicePreferenceRefusal::new("invalid_barge_in_enabled")),
    };
    let strip_action_beats = match object.get("stripActionBeats") {
        None => true,
        Some(Value::Bool(enabled)) => *enabled,
        _ => return Err(VoicePreferenceRefusal::new("invalid_strip_action_beats")),
    };

    Ok(VoicePreference {
        consent,
        disclosure_version,
        revision,
        output_device,
        input_device,
        mic_disclosure_version,
        mic_consent,
        persona,
        ptt_hotkey,
        asr_locale,
        vad_sensitivity,
        barge_in_enabled,
        strip_action_beats,
    })
}

pub(crate) struct VoicePreferenceFileReader {
    path: PathBuf,
}

impl VoicePreferenceFileReader {
    pub(crate) fn new(path: impl AsRef<Path>) -> Result<Self, VoicePreferenceRefusal> {
        let path = path.as_ref();
        let fully_qualified = path.to_str().map(is_fully_qualified_path).unwrap_or(false);
        if !fully_qualified {
            return Err(VoicePreferenceRefusal::new("path_not_absolute"));
        }
        Ok(Self {
            path: path.to_path_buf(),
        })
    }

    #[cfg(test)]
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn read(&self) -> Result<VoicePreference, VoicePreferenceRefusal> {
        match fs::read(&self.path) {
            Ok(bytes) => project_voice_preference(&bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Ok(VoicePreference::undecided())
            }
            Err(_) => Err(VoicePreferenceRefusal::new("unreadable_document")),
        }
    }
}

pub(crate) fn read_voice_preference(
    path: impl AsRef<Path>,
) -> Result<VoicePreference, VoicePreferenceRefusal> {
    VoicePreferenceFileReader::new(path)?.read()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VoiceGatewayError {
    NodeNotAdmitted,
    EntryNotAdmitted,
    InvalidPort,
    InvalidToken,
    InvalidPersona,
    InvalidOutputDevice,
    InvalidInputDevice,
    MissingRequiredEnvironment(&'static str),
}

impl fmt::Display for VoiceGatewayError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NodeNotAdmitted => {
                formatter.write_str("Node runtime must be an admitted existing absolute file.")
            }
            Self::EntryNotAdmitted => {
                formatter.write_str("Gateway entry must be an admitted existing absolute file.")
            }
            Self::InvalidPort => formatter.write_str("Voice gateway port must be 1..65535."),
            Self::InvalidToken => formatter
                .write_str("Gateway token must be 16-256 opaque characters of [A-Za-z0-9_-]."),
            Self::InvalidPersona => formatter.write_str("Invalid persona."),
            Self::InvalidOutputDevice => {
                formatter.write_str("Output device must be `default` or `waveout:N`.")
            }
            Self::InvalidInputDevice => {
                formatter.write_str("Input device must be `wavein:N` or `wasapi:<id>`.")
            }
            Self::MissingRequiredEnvironment(name) => {
                write!(formatter, "Missing required environment variable: {name}")
            }
        }
    }
}

impl std::error::Error for VoiceGatewayError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VoiceGatewayLaunchOptions<'a> {
    pub(crate) cloud_tts_admitted: bool,
    pub(crate) capture_admitted: bool,
    pub(crate) persona: Option<&'a str>,
    pub(crate) output_device: &'a str,
    pub(crate) input_device: Option<&'a str>,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct VoiceGatewayLaunchPlan {
    node_path: PathBuf,
    entry_path: PathBuf,
    port: u16,
    token: String,
    cloud_tts_admitted: bool,
    capture_admitted: bool,
    persona: Option<String>,
    output_device: String,
    input_device: Option<String>,
    runtime_env: BTreeMap<String, String>,
}

impl fmt::Debug for VoiceGatewayLaunchPlan {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VoiceGatewayLaunchPlan")
            .field("node_path", &self.node_path)
            .field("entry_path", &self.entry_path)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("cloud_tts_admitted", &self.cloud_tts_admitted)
            .field("capture_admitted", &self.capture_admitted)
            .field("persona", &self.persona)
            .field("output_device", &self.output_device)
            .field("input_device", &self.input_device)
            .finish()
    }
}

impl VoiceGatewayLaunchPlan {
    pub(crate) fn new(
        node_path: impl AsRef<Path>,
        entry_path: impl AsRef<Path>,
        port: u16,
        token: &str,
        options: VoiceGatewayLaunchOptions<'_>,
    ) -> Result<Self, VoiceGatewayError> {
        let VoiceGatewayLaunchOptions {
            cloud_tts_admitted,
            capture_admitted,
            persona,
            output_device,
            input_device,
        } = options;
        let node_path = node_path.as_ref();
        let entry_path = entry_path.as_ref();
        let node_qualified = node_path
            .to_str()
            .map(is_fully_qualified_path)
            .unwrap_or(false);
        if !node_qualified || !is_ordinary_file(node_path) {
            return Err(VoiceGatewayError::NodeNotAdmitted);
        }
        let entry_qualified = entry_path
            .to_str()
            .map(is_fully_qualified_path)
            .unwrap_or(false);
        if !entry_qualified || !is_ordinary_file(entry_path) {
            return Err(VoiceGatewayError::EntryNotAdmitted);
        }
        if port == 0 {
            return Err(VoiceGatewayError::InvalidPort);
        }
        if !valid_gateway_token(token) {
            return Err(VoiceGatewayError::InvalidToken);
        }
        if let Some(persona) = persona
            && !is_opaque_voice_persona(persona)
        {
            return Err(VoiceGatewayError::InvalidPersona);
        }
        if !valid_gateway_output_device(output_device) {
            return Err(VoiceGatewayError::InvalidOutputDevice);
        }
        if let Some(input_device) = input_device
            && !is_valid_preference_input_device(input_device)
        {
            return Err(VoiceGatewayError::InvalidInputDevice);
        }
        Ok(Self {
            node_path: node_path.to_path_buf(),
            entry_path: entry_path.to_path_buf(),
            port,
            token: token.to_owned(),
            cloud_tts_admitted,
            capture_admitted,
            persona: persona.map(str::to_owned),
            output_device: output_device.to_owned(),
            input_device: input_device.map(str::to_owned),
            runtime_env: BTreeMap::new(),
        })
    }

    pub(crate) fn with_runtime_env(mut self, runtime_env: BTreeMap<String, String>) -> Self {
        self.runtime_env = runtime_env;
        self
    }

    pub(crate) fn node_path(&self) -> &Path {
        &self.node_path
    }

    pub(crate) fn entry_path(&self) -> &Path {
        &self.entry_path
    }

    pub(crate) fn port(&self) -> u16 {
        self.port
    }

    pub(crate) fn cloud_tts_admitted(&self) -> bool {
        self.cloud_tts_admitted
    }

    pub(crate) fn capture_admitted(&self) -> bool {
        self.capture_admitted
    }

    pub(crate) fn persona(&self) -> Option<&str> {
        self.persona.as_deref()
    }

    pub(crate) fn output_device(&self) -> &str {
        &self.output_device
    }

    pub(crate) fn input_device(&self) -> Option<&str> {
        self.input_device.as_deref()
    }

    pub(crate) fn arguments(&self) -> String {
        format!(
            "--import {} {}",
            quote_argument(VOICE_OWNER_WATCH_PRELOAD),
            quote_argument(self.entry_path.to_str().unwrap_or(""))
        )
    }

    pub(crate) fn environment_with<F>(
        &self,
        lookup: F,
    ) -> Result<BTreeMap<String, String>, VoiceGatewayError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let mut values = BTreeMap::new();
        for name in ["SystemRoot", "TEMP", "TMP", "LOCALAPPDATA"] {
            let value = lookup(name)
                .filter(|value| !value.trim().is_empty() && !value.contains('\0'))
                .ok_or(VoiceGatewayError::MissingRequiredEnvironment(name))?;
            values.insert(name.to_owned(), value);
        }
        values.insert("GAMEBUDDY_VOICE_PORT".to_owned(), self.port.to_string());
        values.insert("GAMEBUDDY_VOICE_TOKEN".to_owned(), self.token.clone());
        values.insert(
            "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE".to_owned(),
            self.output_device.clone(),
        );
        if self.cloud_tts_admitted {
            values.insert(
                "GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION".to_owned(),
                VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE.to_owned(),
            );
            if let Some(persona) = &self.persona {
                values.insert("GAMEBUDDY_MIMO_PERSONA".to_owned(), persona.clone());
            }
        }
        if self.capture_admitted {
            values.insert(
                "GAMEBUDDY_VOICE_CAPTURE_ADMISSION".to_owned(),
                VOICE_CAPTURE_ADMISSION_ENV_VALUE.to_owned(),
            );
        }
        if let Some(input_device) = &self.input_device {
            values.insert(
                "GAMEBUDDY_WINDOWS_INPUT_DEVICE".to_owned(),
                input_device.clone(),
            );
        }
        for (key, value) in &self.runtime_env {
            let is_tts_only = key.starts_with("GAMEBUDDY_VOICE_TTS_");
            let is_asr_only = key.starts_with("GAMEBUDDY_VOICE_ASR_");
            if is_tts_only && !self.cloud_tts_admitted {
                continue;
            }
            if is_asr_only && !self.capture_admitted && key != "GAMEBUDDY_VOICE_ASR_LOCALE" {
                continue;
            }
            values.insert(key.clone(), value.clone());
        }
        for key in VOICE_OPERATOR_CREDENTIAL_KEYS {
            if let Some(value) = lookup(key)
                && !value.is_empty()
            {
                values.insert(key.to_owned(), value);
            }
        }
        Ok(values)
    }

    #[cfg(test)]
    pub(crate) fn environment(&self) -> Result<BTreeMap<String, String>, VoiceGatewayError> {
        self.environment_with(|name| std::env::var(name).ok())
    }
}

fn quote_argument(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\\\""))
}

pub(crate) fn build_voice_launch_verdict_json(
    outcome: &str,
    code: &str,
    recorded_at_unix_ms: i64,
) -> String {
    json!({
        "schema": VOICE_LAUNCH_VERDICT_SCHEMA,
        "version": 1,
        "outcome": outcome,
        "code": code,
        "recordedAtUnixMs": recorded_at_unix_ms,
    })
    .to_string()
}

pub(crate) fn write_voice_launch_verdict(
    operational_root: &Path,
    outcome: &str,
    code: &str,
    recorded_at_unix_ms: i64,
) -> bool {
    let record = build_voice_launch_verdict_json(outcome, code, recorded_at_unix_ms);
    let stamp = format_utc_stamp_ms(recorded_at_unix_ms);
    let path = operational_root.join(format!("voice-launch-{stamp}.json"));
    if fs::write(&path, format!("{record}\n")).is_err() {
        return false;
    }
    prune_voice_launch_verdicts(operational_root);
    true
}

pub(crate) fn write_voice_launch_refused(
    operational_root: &Path,
    code: &str,
    recorded_at_unix_ms: i64,
) -> bool {
    write_voice_launch_verdict(
        operational_root,
        VOICE_LAUNCH_REFUSED_OUTCOME,
        code,
        recorded_at_unix_ms,
    )
}

pub(crate) fn write_voice_launch_start_failed(
    operational_root: &Path,
    recorded_at_unix_ms: i64,
) -> bool {
    write_voice_launch_verdict(
        operational_root,
        VOICE_LAUNCH_START_FAILED_OUTCOME,
        VOICE_LAUNCH_START_FAILED_CODE,
        recorded_at_unix_ms,
    )
}

pub(crate) fn prune_voice_launch_verdicts(operational_root: &Path) {
    prune_verdict_files(operational_root, "voice-launch-", RETAINED_VOICE_VERDICTS);
}

pub(crate) const VOICE_GATEWAY_ADMISSION_FILE_NAME: &str = "voice-gateway-admission.json";
pub(crate) const VOICE_GATEWAY_ADMISSION_SCHEMA: &str = "gamebuddy-host-voice-gateway-admission/v1";
pub(crate) const VOICE_GATEWAY_ADMISSION_KEYS: [&str; 10] = [
    "schema",
    "generation",
    "inventoryDigest",
    "entryPath",
    "entrySha256",
    "protocolPath",
    "protocolSha256",
    "nodeVersion",
    "platform",
    "arch",
];
pub(crate) const VOICE_GATEWAY_NODE_VERSION: &str = "v24.20.0";
pub(crate) const VOICE_GATEWAY_PLATFORM: &str = "win32";
pub(crate) const VOICE_GATEWAY_ARCH: &str = "x64";
const VOICE_GATEWAY_UNAVAILABLE_CODE: &str = "voice_gateway_unavailable";
const VOICE_GATEWAY_ADMISSION_INVALID_CODE: &str = "voice_gateway_admission_invalid";
const VOICE_GATEWAY_PLAN_INVALID_CODE: &str = "voice_gateway_plan_invalid";
const VOICE_GATEWAY_ENVIRONMENT_INVALID_CODE: &str = "voice_gateway_environment_invalid";
const GAMEBUDDY_VOICE_PORT_ENV: &str = "GAMEBUDDY_VOICE_PORT";
const GAMEBUDDY_VOICE_TOKEN_ENV: &str = "GAMEBUDDY_VOICE_TOKEN";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AdmittedVoiceGateway {
    entry_path: PathBuf,
    protocol_path: PathBuf,
}

impl AdmittedVoiceGateway {
    pub(crate) fn entry_path(&self) -> &Path {
        &self.entry_path
    }

    pub(crate) fn protocol_path(&self) -> &Path {
        &self.protocol_path
    }
}

fn valid_relative_file(value: &str) -> bool {
    if value.is_empty() || value.len() > 240 || value.starts_with('/') || value.contains(':') {
        return false;
    }
    value.split('/').all(|segment| {
        !segment.is_empty() && segment != "." && segment != ".." && !segment.contains('\\')
    })
}

fn resolve_generation_relative_file(generation_root: &Path, relative: &str) -> Option<PathBuf> {
    if !valid_relative_file(relative) {
        return None;
    }
    let root = crate::layout::canonicalize_path(generation_root)?;
    let mut candidate = root.clone();
    for segment in relative.split('/') {
        candidate.push(segment);
    }
    let candidate = crate::layout::canonicalize_path(&candidate)?;
    if !crate::layout::path_is_within(&candidate, &root) || candidate == root {
        return None;
    }
    if !is_ordinary_file(&candidate) {
        return None;
    }
    Some(candidate)
}

pub(crate) fn admit_voice_gateway(
    generation_root: &Path,
    expected_generation: &str,
    expected_inventory_digest: &str,
) -> Result<AdmittedVoiceGateway, &'static str> {
    let admission_path = generation_root.join(VOICE_GATEWAY_ADMISSION_FILE_NAME);
    if !is_ordinary_file(&admission_path) {
        return Err(VOICE_GATEWAY_UNAVAILABLE_CODE);
    }
    let bytes = fs::read(&admission_path).map_err(|_| VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let entries = crate::update::top_level_entries(&bytes)
        .map_err(|_| VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    if entries.len() != VOICE_GATEWAY_ADMISSION_KEYS.len()
        || !VOICE_GATEWAY_ADMISSION_KEYS
            .iter()
            .all(|key| entries.iter().filter(|(name, _)| name == key).count() == 1)
    {
        return Err(VOICE_GATEWAY_ADMISSION_INVALID_CODE);
    }
    let field = |name: &str| -> Option<&Value> {
        entries
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    };
    let string = |name: &str| -> Option<&str> { field(name).and_then(Value::as_str) };
    if string("schema") != Some(VOICE_GATEWAY_ADMISSION_SCHEMA)
        || string("generation") != Some(expected_generation)
        || string("inventoryDigest") != Some(expected_inventory_digest)
        || string("nodeVersion") != Some(VOICE_GATEWAY_NODE_VERSION)
        || string("platform") != Some(VOICE_GATEWAY_PLATFORM)
        || string("arch") != Some(VOICE_GATEWAY_ARCH)
    {
        return Err(VOICE_GATEWAY_ADMISSION_INVALID_CODE);
    }
    let entry_relative = string("entryPath").ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let entry_digest = string("entrySha256")
        .filter(|value| crate::update::valid_digest(value))
        .ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let protocol_relative = string("protocolPath").ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let protocol_digest = string("protocolSha256")
        .filter(|value| crate::update::valid_digest(value))
        .ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let entry_path = resolve_generation_relative_file(generation_root, entry_relative)
        .ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let protocol_path = resolve_generation_relative_file(generation_root, protocol_relative)
        .ok_or(VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let entry_bytes = fs::read(&entry_path).map_err(|_| VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    let protocol_bytes =
        fs::read(&protocol_path).map_err(|_| VOICE_GATEWAY_ADMISSION_INVALID_CODE)?;
    if crate::sha256::sha256_hex(&entry_bytes) != entry_digest
        || crate::sha256::sha256_hex(&protocol_bytes) != protocol_digest
    {
        return Err(VOICE_GATEWAY_ADMISSION_INVALID_CODE);
    }
    Ok(AdmittedVoiceGateway {
        entry_path,
        protocol_path,
    })
}

fn pick_free_loopback_port() -> Option<u16> {
    std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|address| address.port())
        .filter(|port| *port != 0)
}

fn generate_gateway_token() -> Option<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{
            BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
        };
        let mut bytes = [0_u8; 32];
        let byte_len = u32::try_from(bytes.len()).unwrap_or(0);
        // SAFETY: BCryptGenRandom fills the fixed 32-byte array using the system preferred RNG and byte_len matches the array length.
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                byte_len,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return None;
        }
        Some(crate::sha256::sha256_hex(&bytes))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub(crate) struct VoiceGatewaySupervision {
    child: std::process::Child,
    stdin: Option<std::process::ChildStdin>,
    _job: Option<crate::job::JobObject>,
    closed: bool,
}

impl VoiceGatewaySupervision {
    pub(crate) fn close(&mut self) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.stdin.take();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                _ => {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    break;
                }
            }
        }
    }
}

impl Drop for VoiceGatewaySupervision {
    fn drop(&mut self) {
        self.close();
    }
}

pub(crate) trait GatewayProcessHandle: Send {
    fn is_alive(&mut self) -> bool;
    fn stop(&mut self);
}

impl GatewayProcessHandle for VoiceGatewaySupervision {
    fn is_alive(&mut self) -> bool {
        if self.closed {
            return false;
        }
        match self.child.try_wait() {
            Ok(Some(status)) => {
                self.closed = true;
                self.stdin.take();
                let detail = match status.code() {
                    Some(code) => format!("exit_code={code}"),
                    None => format!("status={status}"),
                };
                crate::diag_log::log_event(
                    "error",
                    "voice_gateway",
                    "exited_unexpectedly",
                    Some(&detail),
                );
                false
            }
            Ok(None) => true,
            Err(error) => {
                crate::diag_log::log_event(
                    "warn",
                    "voice_gateway",
                    "exit_check_failed",
                    Some(&error.to_string()),
                );
                true
            }
        }
    }

    fn stop(&mut self) {
        self.close();
    }
}

pub(crate) trait GatewayProcessSpawner: Send {
    fn spawn(
        &self,
        plan: &VoiceGatewayLaunchPlan,
        environment: &BTreeMap<String, String>,
    ) -> io::Result<Box<dyn GatewayProcessHandle>>;
}

pub(crate) struct SystemGatewaySpawner;

impl GatewayProcessSpawner for SystemGatewaySpawner {
    fn spawn(
        &self,
        plan: &VoiceGatewayLaunchPlan,
        environment: &BTreeMap<String, String>,
    ) -> io::Result<Box<dyn GatewayProcessHandle>> {
        spawn_voice_gateway(plan, environment)
            .map(|process| Box::new(process) as Box<dyn GatewayProcessHandle>)
    }
}

#[derive(Clone)]
pub(crate) struct VoiceGatewayLaunchRecipe {
    pub(crate) node_path: PathBuf,
    pub(crate) entry_path: PathBuf,
    pub(crate) port: u16,
    pub(crate) token: String,
    pub(crate) persona: Option<String>,
    pub(crate) output_device: String,
    pub(crate) input_device: Option<String>,
    pub(crate) base_environment: BTreeMap<String, String>,
    pub(crate) runtime_env: BTreeMap<String, String>,
}

impl fmt::Debug for VoiceGatewayLaunchRecipe {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VoiceGatewayLaunchRecipe")
            .field("node_path", &self.node_path)
            .field("entry_path", &self.entry_path)
            .field("port", &self.port)
            .field("token", &"<redacted>")
            .field("persona", &self.persona)
            .field("output_device", &self.output_device)
            .field("input_device", &self.input_device)
            .finish()
    }
}

impl VoiceGatewayLaunchRecipe {
    fn plan_and_environment(
        &self,
        admissions: VoiceAdmissions,
    ) -> Result<(VoiceGatewayLaunchPlan, BTreeMap<String, String>), VoiceGatewayError> {
        let plan = VoiceGatewayLaunchPlan::new(
            &self.node_path,
            &self.entry_path,
            self.port,
            &self.token,
            VoiceGatewayLaunchOptions {
                cloud_tts_admitted: admissions.cloud_tts_admitted,
                capture_admitted: admissions.capture_admitted,
                persona: self.persona.as_deref(),
                output_device: &self.output_device,
                input_device: self.input_device.as_deref(),
            },
        )?;
        let plan = plan.with_runtime_env(self.runtime_env.clone());
        let environment = plan.environment_with(|name| self.base_environment.get(name).cloned())?;
        Ok((plan, environment))
    }
}

pub(crate) struct VoiceGatewaySupervisor {
    live_admissions: VoiceAdmissions,
    running_admissions: VoiceAdmissions,
    recipe: Option<VoiceGatewayLaunchRecipe>,
    running: Option<Box<dyn GatewayProcessHandle>>,
    spawner: Box<dyn GatewayProcessSpawner>,
}

impl fmt::Debug for VoiceGatewaySupervisor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VoiceGatewaySupervisor")
            .field("live_admissions", &self.live_admissions)
            .field("running_admissions", &self.running_admissions)
            .field("recipe", &self.recipe)
            .field("running", &self.running.is_some())
            .finish()
    }
}

impl VoiceGatewaySupervisor {
    pub(crate) fn new(
        recipe: Option<VoiceGatewayLaunchRecipe>,
        initial_admissions: VoiceAdmissions,
        initial_process: Option<Box<dyn GatewayProcessHandle>>,
        spawner: Box<dyn GatewayProcessSpawner>,
    ) -> Self {
        let running_admissions = if initial_process.is_some() {
            initial_admissions
        } else {
            VoiceAdmissions::NONE
        };
        Self {
            live_admissions: initial_admissions,
            running_admissions,
            recipe,
            running: initial_process,
            spawner,
        }
    }

    #[cfg(test)]
    pub(crate) fn live_admissions(&self) -> VoiceAdmissions {
        self.live_admissions
    }

    fn stop_running(&mut self) {
        if let Some(mut process) = self.running.take() {
            process.stop();
        }
        self.running_admissions = VoiceAdmissions::NONE;
    }

    fn refresh_process_liveness(&mut self) -> bool {
        let alive = match self.running.as_mut() {
            Some(process) => process.is_alive(),
            None => false,
        };
        if !alive && self.running.is_some() {
            self.running.take();
            self.running_admissions = VoiceAdmissions::NONE;
        }
        alive
    }

    fn start_from_live_recipe(&mut self, admissions: VoiceAdmissions) -> bool {
        let Some(recipe) = self.recipe.as_ref() else {
            crate::diag_log::log_event("error", "voice_gateway", "recipe_unavailable", None);
            return false;
        };
        let (plan, environment) = match recipe.plan_and_environment(admissions) {
            Ok(prepared) => prepared,
            Err(error) => {
                crate::diag_log::log_event(
                    "error",
                    "voice_gateway",
                    "plan_invalid",
                    Some(&error.to_string()),
                );
                eprintln!(
                    "{{\"event\":\"voice_gateway_admission_projection\",\"status\":\"plan_invalid\",\"error\":\"{error}\"}}"
                );
                return false;
            }
        };
        match self.spawner.spawn(&plan, &environment) {
            Ok(process) => {
                eprintln!(
                    "{{\"event\":\"voice_gateway_admission_projection\",\"status\":\"started\",\"cloudTtsAdmitted\":{},\"captureAdmitted\":{},\"port\":{}}}",
                    admissions.cloud_tts_admitted,
                    admissions.capture_admitted,
                    plan.port()
                );
                self.running = Some(process);
                self.running_admissions = admissions;
                true
            }
            Err(error) => {
                crate::diag_log::log_event(
                    "error",
                    "voice_gateway",
                    "spawn_failed",
                    Some(&error.to_string()),
                );
                eprintln!(
                    "{{\"event\":\"voice_gateway_admission_projection\",\"status\":\"spawn_failed\",\"error\":\"{error}\"}}"
                );
                false
            }
        }
    }

    pub(crate) fn apply_live_admissions(
        &mut self,
        admissions: VoiceAdmissions,
        now_unix_ms: i64,
    ) -> VoiceSupervisorTransition {
        self.live_admissions = admissions;
        let was_running = self.refresh_process_liveness();
        if !admissions.any() {
            let had_process = was_running || self.running.is_some();
            self.stop_running();
            let action = if had_process {
                VoiceSupervisorAction::StoppedNoAdmission
            } else {
                VoiceSupervisorAction::NoAdmission
            };
            return self.finish_transition(action, should_log(action), now_unix_ms);
        }
        if was_running && self.running_admissions == admissions {
            return self.finish_transition(
                VoiceSupervisorAction::RunningUnchanged,
                false,
                now_unix_ms,
            );
        }
        if self.running.is_some() {
            self.stop_running();
        }
        let action = if self.start_from_live_recipe(admissions) {
            VoiceSupervisorAction::StartedOrRestarted
        } else {
            VoiceSupervisorAction::SpawnFailed
        };
        self.finish_transition(action, true, now_unix_ms)
    }

    pub(crate) fn recover_after_gateway_exit(
        &mut self,
        now_unix_ms: i64,
    ) -> VoiceSupervisorTransition {
        let alive = self.refresh_process_liveness();
        if alive {
            return self.finish_transition(
                VoiceSupervisorAction::RunningUnchanged,
                false,
                now_unix_ms,
            );
        }
        if !self.live_admissions.any() {
            self.stop_running();
            return self.finish_transition(VoiceSupervisorAction::NoAdmission, true, now_unix_ms);
        }
        let admissions = self.live_admissions;
        if self.recipe.is_none() {
            crate::diag_log::log_event("error", "voice_gateway", "recipe_unavailable", None);
            return self.finish_transition(
                VoiceSupervisorAction::RecipeUnavailable,
                true,
                now_unix_ms,
            );
        }
        let action = if self.start_from_live_recipe(admissions) {
            VoiceSupervisorAction::StartedOrRestarted
        } else {
            VoiceSupervisorAction::SpawnFailed
        };
        self.finish_transition(action, true, now_unix_ms)
    }

    fn finish_transition(
        &mut self,
        action: VoiceSupervisorAction,
        log: bool,
        now_unix_ms: i64,
    ) -> VoiceSupervisorTransition {
        let gateway_running = match action {
            VoiceSupervisorAction::RunningUnchanged => self.running.is_some(),
            VoiceSupervisorAction::StartedOrRestarted => true,
            _ => false,
        };
        if log {
            eprintln!(
                "{{\"event\":\"voice_gateway_admission_projection\",\"action\":\"{}\",\"cloudTtsAdmitted\":{},\"captureAdmitted\":{},\"gatewayRunning\":{gateway_running},\"atUnixMs\":{now_unix_ms}}}",
                action.as_str(),
                self.live_admissions.cloud_tts_admitted,
                self.live_admissions.capture_admitted
            );
        }
        VoiceSupervisorTransition::new(action, self.live_admissions, gateway_running)
    }
}

fn should_log(action: VoiceSupervisorAction) -> bool {
    !matches!(
        action,
        VoiceSupervisorAction::RunningUnchanged | VoiceSupervisorAction::NoAdmission
    )
}

impl Drop for VoiceGatewaySupervisor {
    fn drop(&mut self) {
        self.stop_running();
    }
}

#[cfg(windows)]
const MAX_VOICE_STDERR_LINES: usize = 200;
#[cfg(windows)]
const MAX_VOICE_STDERR_LINE_BYTES: usize = 512;

#[cfg(windows)]
fn spawn_voice_gateway_stderr_reader(stderr: std::process::ChildStderr) {
    let spawned = std::thread::Builder::new()
        .name("voice-gateway-stderr".to_owned())
        .spawn(move || drain_voice_gateway_stderr(stderr));
    if let Err(error) = spawned {
        crate::diag_log::log_event(
            "warn",
            "voice_gateway",
            "stderr_reader_unavailable",
            Some(&error.to_string()),
        );
    }
}

#[cfg(windows)]
fn drain_voice_gateway_stderr(stderr: std::process::ChildStderr) {
    use std::io::Read;
    let mut stderr = stderr;
    let mut chunk = [0u8; 4096];
    let mut line: Vec<u8> = Vec::with_capacity(MAX_VOICE_STDERR_LINE_BYTES);
    let mut line_truncated = false;
    let mut logged_lines = 0usize;
    loop {
        let count = match stderr.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(_) => break,
        };
        for &byte in &chunk[..count] {
            if byte == b'\n' {
                if logged_lines < MAX_VOICE_STDERR_LINES {
                    emit_voice_gateway_stderr_line(&line, &mut logged_lines);
                }
                line.clear();
                line_truncated = false;
            } else if logged_lines < MAX_VOICE_STDERR_LINES && !line_truncated {
                if line.len() < MAX_VOICE_STDERR_LINE_BYTES {
                    line.push(byte);
                } else {
                    line_truncated = true;
                }
            }
        }
    }
    if logged_lines < MAX_VOICE_STDERR_LINES && (!line.is_empty() || line_truncated) {
        emit_voice_gateway_stderr_line(&line, &mut logged_lines);
    }
}

#[cfg(windows)]
fn emit_voice_gateway_stderr_line(bytes: &[u8], logged_lines: &mut usize) {
    *logged_lines += 1;
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim_end_matches('\r');
    if trimmed.is_empty() {
        return;
    }
    let capped = truncate_utf8(trimmed, MAX_VOICE_STDERR_LINE_BYTES);
    let redacted = crate::runtime_supervisor::redact(capped);
    crate::diag_log::log_event("warn", "voice_gateway", "stderr", Some(&redacted));
}

#[cfg(windows)]
fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[cfg(windows)]
fn spawn_voice_gateway(
    plan: &VoiceGatewayLaunchPlan,
    environment: &BTreeMap<String, String>,
) -> std::io::Result<VoiceGatewaySupervision> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let job = crate::job::JobObject::new_kill_on_close()?;
    let mut child = Command::new(plan.node_path());
    let _ = child.raw_arg(plan.arguments());
    child
        .env_clear()
        .envs(environment)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let mut spawned = child.spawn()?;
    job.assign_child(&spawned)?;
    if let Some(stderr) = spawned.stderr.take() {
        spawn_voice_gateway_stderr_reader(stderr);
    }
    let stdin = spawned.stdin.take();
    Ok(VoiceGatewaySupervision {
        child: spawned,
        stdin,
        _job: Some(job),
        closed: false,
    })
}

#[cfg(not(windows))]
fn spawn_voice_gateway(
    _plan: &VoiceGatewayLaunchPlan,
    _environment: &BTreeMap<String, String>,
) -> std::io::Result<VoiceGatewaySupervision> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "voice gateway supervision is only supported on Windows",
    ))
}

pub(crate) struct VoiceGatewayStartup<'a> {
    pub(crate) generation_root: &'a Path,
    pub(crate) expected_generation: &'a str,
    pub(crate) expected_inventory_digest: &'a str,
    pub(crate) node_path: &'a Path,
    pub(crate) data_root: &'a Path,
    pub(crate) operational_root: &'a Path,
    pub(crate) now_unix_ms: i64,
}

pub(crate) fn configure_voice_gateway_launch(
    preference: &VoicePreference,
    node_path: &Path,
    entry_path: &Path,
    port: u16,
    token: &str,
) -> Result<Option<VoiceGatewayLaunchPlan>, VoiceGatewayError> {
    if !preference.gateway_admitted() {
        return Ok(None);
    }
    let plan = VoiceGatewayLaunchPlan::new(
        node_path,
        entry_path,
        port,
        token,
        VoiceGatewayLaunchOptions {
            cloud_tts_admitted: preference.cloud_tts_admitted(),
            capture_admitted: preference.mic_admitted(),
            persona: preference.persona.as_deref(),
            output_device: preference.selected_output_device(),
            input_device: preference.input_device.as_deref(),
        },
    )?;
    let mut runtime_env = BTreeMap::new();
    if let Some(locale) = preference.asr_locale.as_deref() {
        runtime_env.insert("GAMEBUDDY_VOICE_ASR_LOCALE".to_owned(), locale.to_owned());
    }
    if let Some(sensitivity) = preference.vad_sensitivity {
        runtime_env.insert(
            "GAMEBUDDY_VOICE_VAD_SENSITIVITY".to_owned(),
            format!("{sensitivity:.2}"),
        );
    }
    runtime_env.insert(
        "GAMEBUDDY_VOICE_BARGE_IN_ENABLED".to_owned(),
        if preference.barge_in_enabled {
            "1"
        } else {
            "0"
        }
        .to_owned(),
    );
    runtime_env.insert(
        "GAMEBUDDY_VOICE_STRIP_ACTION_BEATS".to_owned(),
        if preference.strip_action_beats {
            "1"
        } else {
            "0"
        }
        .to_owned(),
    );
    Ok(Some(plan.with_runtime_env(runtime_env)))
}

pub(crate) fn read_optional_voice_provider_env(
    data_root: &Path,
    admissions: VoiceAdmissions,
) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    let providers_path = data_root.join("settings").join("voice-providers.json");
    let Ok(bytes) = fs::read(&providers_path) else {
        return env;
    };
    let Ok(doc) = serde_json::from_slice::<Value>(&bytes) else {
        return env;
    };
    let keys_path = data_root.join("settings").join("voice-provider-keys.json");
    let keys_doc = fs::read(&keys_path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());

    if admissions.cloud_tts_admitted
        && let Some(tts) = doc.get("tts").and_then(Value::as_object)
        && let Some(mode) = tts.get("mode").and_then(Value::as_str)
    {
        match mode {
            "openai_compatible" | "local" => {
                env.insert(
                    "GAMEBUDDY_VOICE_TTS_PROVIDER".to_owned(),
                    "openai_compatible".to_owned(),
                );
                if let Some(url) = tts.get("baseUrl").and_then(Value::as_str)
                    && !url.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_TTS_BASE_URL".to_owned(), url.to_owned());
                }
                if let Some(model) = tts.get("model").and_then(Value::as_str)
                    && !model.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_TTS_MODEL".to_owned(), model.to_owned());
                }
                if let Some(voice) = tts.get("voice").and_then(Value::as_str)
                    && !voice.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_TTS_VOICE".to_owned(), voice.to_owned());
                }
                if tts.get("allowLoopbackHttp").and_then(Value::as_bool) == Some(true) {
                    env.insert(
                        "GAMEBUDDY_VOICE_TTS_ALLOW_LOOPBACK_HTTP".to_owned(),
                        "1".to_owned(),
                    );
                }
                if let Some(key) = keys_doc
                    .as_ref()
                    .and_then(|k| k.get("tts"))
                    .and_then(Value::as_str)
                    && !key.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_TTS_API_KEY".to_owned(), key.to_owned());
                }
            }
            "builtin_mimo" => {
                env.insert("GAMEBUDDY_VOICE_TTS_PROVIDER".to_owned(), "mimo".to_owned());
            }
            _ => {}
        }
    }

    if admissions.capture_admitted
        && let Some(stt) = doc.get("stt").and_then(Value::as_object)
        && let Some(mode) = stt.get("mode").and_then(Value::as_str)
    {
        match mode {
            "openai_compatible" | "local" => {
                env.insert(
                    "GAMEBUDDY_VOICE_ASR_PROVIDER".to_owned(),
                    "openai_compatible".to_owned(),
                );
                if let Some(url) = stt.get("baseUrl").and_then(Value::as_str)
                    && !url.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_ASR_BASE_URL".to_owned(), url.to_owned());
                }
                if let Some(model) = stt.get("model").and_then(Value::as_str)
                    && !model.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_ASR_MODEL".to_owned(), model.to_owned());
                }
                if stt.get("allowLoopbackHttp").and_then(Value::as_bool) == Some(true) {
                    env.insert(
                        "GAMEBUDDY_VOICE_ASR_ALLOW_LOOPBACK_HTTP".to_owned(),
                        "1".to_owned(),
                    );
                }
                if let Some(key) = keys_doc
                    .as_ref()
                    .and_then(|k| k.get("stt"))
                    .and_then(Value::as_str)
                    && !key.is_empty()
                {
                    env.insert("GAMEBUDDY_VOICE_ASR_API_KEY".to_owned(), key.to_owned());
                }
            }
            "builtin_groq" => {
                env.insert("GAMEBUDDY_VOICE_ASR_PROVIDER".to_owned(), "groq".to_owned());
            }
            "local_sensevoice" => {
                env.insert(
                    "GAMEBUDDY_VOICE_ASR_PROVIDER".to_owned(),
                    "sensevoice".to_owned(),
                );
            }
            _ => {}
        }
    }
    env
}

pub(crate) fn start_voice_gateway_on_startup(
    startup: VoiceGatewayStartup<'_>,
    environment: &dyn Fn(&str) -> Option<String>,
) -> (Option<VoiceGatewaySupervisor>, Vec<(String, String)>) {
    let VoiceGatewayStartup {
        generation_root,
        expected_generation,
        expected_inventory_digest,
        node_path,
        data_root,
        operational_root,
        now_unix_ms,
    } = startup;
    let admission = match admit_voice_gateway(
        generation_root,
        expected_generation,
        expected_inventory_digest,
    ) {
        Ok(admission) => admission,
        Err(code) => {
            crate::diag_log::log_event("error", "voice_gateway", "admission_refused", Some(code));
            write_voice_launch_refused(operational_root, code, now_unix_ms);
            return (None, Vec::new());
        }
    };
    let preference_path = data_root.join("settings").join("player-preference.json");
    let preference = match read_voice_preference(&preference_path) {
        Ok(preference) => preference,
        Err(refusal) => {
            let message = refusal.message();
            crate::diag_log::log_event(
                "error",
                "voice_gateway",
                "preference_refused",
                Some(&message),
            );
            write_voice_launch_refused(operational_root, &message, now_unix_ms);
            return (None, Vec::new());
        }
    };
    if !preference.gateway_admitted() {
        return (None, Vec::new());
    }
    let Some(port) = pick_free_loopback_port() else {
        crate::diag_log::log_event("error", "voice_gateway", "port_unavailable", None);
        write_voice_launch_start_failed(operational_root, now_unix_ms);
        return (None, Vec::new());
    };
    let Some(token) = generate_gateway_token() else {
        crate::diag_log::log_event("error", "voice_gateway", "token_unavailable", None);
        write_voice_launch_start_failed(operational_root, now_unix_ms);
        return (None, Vec::new());
    };
    let plan = match configure_voice_gateway_launch(
        &preference,
        node_path,
        admission.entry_path(),
        port,
        &token,
    ) {
        Ok(Some(plan)) => {
            let mut runtime_env = plan.runtime_env.clone();
            let provider_env = read_optional_voice_provider_env(
                data_root,
                VoiceAdmissions::from_preference(&preference),
            );
            runtime_env.extend(provider_env);
            plan.with_runtime_env(runtime_env)
        }
        Ok(None) => return (None, Vec::new()),
        Err(error) => {
            crate::diag_log::log_event(
                "error",
                "voice_gateway",
                VOICE_GATEWAY_PLAN_INVALID_CODE,
                Some(&error.to_string()),
            );
            write_voice_launch_refused(
                operational_root,
                VOICE_GATEWAY_PLAN_INVALID_CODE,
                now_unix_ms,
            );
            return (None, Vec::new());
        }
    };
    let voice_environment = match plan.environment_with(environment) {
        Ok(environment) => environment,
        Err(error) => {
            crate::diag_log::log_event(
                "error",
                "voice_gateway",
                VOICE_GATEWAY_ENVIRONMENT_INVALID_CODE,
                Some(&error.to_string()),
            );
            write_voice_launch_refused(
                operational_root,
                VOICE_GATEWAY_ENVIRONMENT_INVALID_CODE,
                now_unix_ms,
            );
            return (None, Vec::new());
        }
    };
    let supervision = match spawn_voice_gateway(&plan, &voice_environment) {
        Ok(supervision) => supervision,
        Err(error) => {
            crate::diag_log::log_event(
                "error",
                "voice_gateway",
                VOICE_LAUNCH_START_FAILED_CODE,
                Some(&error.to_string()),
            );
            write_voice_launch_start_failed(operational_root, now_unix_ms);
            return (None, Vec::new());
        }
    };
    let voice_token = voice_environment
        .get(GAMEBUDDY_VOICE_TOKEN_ENV)
        .cloned()
        .unwrap_or_default();
    let host_environment = vec![
        (GAMEBUDDY_VOICE_PORT_ENV.to_owned(), plan.port().to_string()),
        (GAMEBUDDY_VOICE_TOKEN_ENV.to_owned(), voice_token),
    ];
    let mut base_environment = BTreeMap::new();
    for name in ["SystemRoot", "TEMP", "TMP", "LOCALAPPDATA"] {
        if let Some(value) = voice_environment.get(name) {
            base_environment.insert(name.to_owned(), value.clone());
        }
    }
    for key in VOICE_OPERATOR_CREDENTIAL_KEYS {
        if let Some(value) = voice_environment.get(key) {
            base_environment.insert(key.to_owned(), value.clone());
        }
    }
    let recipe = VoiceGatewayLaunchRecipe {
        node_path: node_path.to_path_buf(),
        entry_path: admission.entry_path().to_path_buf(),
        port,
        token,
        persona: preference.persona.clone(),
        output_device: preference.selected_output_device().to_owned(),
        input_device: preference.input_device.clone(),
        base_environment,
        runtime_env: plan.runtime_env.clone(),
    };
    let initial_admissions = VoiceAdmissions::from_preference(&preference);
    let supervisor = VoiceGatewaySupervisor::new(
        Some(recipe),
        initial_admissions,
        Some(Box::new(supervision)),
        Box::new(SystemGatewaySpawner),
    );
    eprintln!(
        "{{\"event\":\"voice_gateway_started\",\"cloudTtsAdmitted\":{},\"captureAdmitted\":{},\"persona\":{},\"outputDevice\":\"{}\",\"inputDevice\":{},\"protocol\":\"{}\",\"entry\":\"{}\"}}",
        plan.cloud_tts_admitted(),
        plan.capture_admitted(),
        plan.persona()
            .map(|value| format!("\"{value}\""))
            .unwrap_or_else(|| "null".to_owned()),
        plan.output_device(),
        plan.input_device()
            .map(|value| format!("\"{value}\""))
            .unwrap_or_else(|| "null".to_owned()),
        admission
            .protocol_path()
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(""),
        plan.entry_path()
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("")
    );
    (Some(supervisor), host_environment)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Scratch {
        path: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "gamebuddy-voice-supervisor-test-{name}-{}-{stamp}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }

        fn file(&self, name: &str, contents: &[u8]) -> PathBuf {
            let path = self.path.join(name);
            fs::write(&path, contents).unwrap();
            path
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn accepted_preference_json() -> Value {
        let mut value = legacy_seven_key_preference_json();
        value["inputDevice"] = Value::Null;
        value["micDisclosureVersion"] = Value::Null;
        value["micConsent"] = json!("undecided");
        value["micDecidedAtMs"] = Value::Null;
        value
    }

    fn legacy_seven_key_preference_json() -> Value {
        json!({
            "schemaVersion": 1,
            "revision": 7,
            "disclosureVersion": VOICE_DISCLOSURE_CONTRACT,
            "consent": "accepted",
            "decidedAtMs": 1_700_000_000_123_i64,
            "outputDevice": "waveout:2",
            "persona": "custom_persona_1",
        })
    }

    fn preference_bytes(value: Value) -> Vec<u8> {
        serde_json::to_vec(&value).unwrap()
    }

    fn launch_options<'a>(
        cloud_tts_admitted: bool,
        capture_admitted: bool,
        persona: Option<&'a str>,
        output_device: &'a str,
        input_device: Option<&'a str>,
    ) -> VoiceGatewayLaunchOptions<'a> {
        VoiceGatewayLaunchOptions {
            cloud_tts_admitted,
            capture_admitted,
            persona,
            output_device,
            input_device,
        }
    }

    #[test]
    fn preference_projects_only_consumed_keys_and_tolerates_extra_host_settings() {
        let mut value = accepted_preference_json();
        value["chatModel"] = json!("some-model");
        value["appearance"] = json!({"theme": "dark"});
        value["anotherHostSetting"] = json!(true);
        let preference = project_voice_preference(&preference_bytes(value)).unwrap();
        assert_eq!(preference.consent, ConsentState::Accepted);
        assert!(preference.cloud_tts_admitted());
        assert_eq!(preference.revision, 7);
        assert_eq!(
            preference.disclosure_version.as_deref(),
            Some(VOICE_DISCLOSURE_CONTRACT)
        );
        assert_eq!(preference.output_device.as_deref(), Some("waveout:2"));
        assert_eq!(preference.selected_output_device(), "waveout:2");
        assert_eq!(preference.input_device, None);
        assert_eq!(preference.mic_disclosure_version, None);
        assert_eq!(preference.mic_consent, ConsentState::Undecided);
        assert!(!preference.mic_admitted());
        assert_eq!(preference.persona.as_deref(), Some("custom_persona_1"));
        assert!(preference.gateway_admitted());
    }

    #[test]
    fn voice_tuning_and_provider_env_respect_consent_boundaries() {
        let scratch = Scratch::new("provider-env");
        let settings_dir = scratch.path.join("settings");
        fs::create_dir_all(&settings_dir).unwrap();
        fs::write(
            settings_dir.join("voice-providers.json"),
            serde_json::to_vec(&json!({
                "schemaVersion": 1,
                "revision": 2,
                "tts": {
                    "mode": "openai_compatible",
                    "baseUrl": "http://127.0.0.1:8880/v1",
                    "model": "kokoro",
                    "voice": "af_heart",
                    "locale": "zh-CN",
                    "allowLoopbackHttp": true
                },
                "stt": {
                    "mode": "openai_compatible",
                    "baseUrl": "https://asr.example.com/v1",
                    "model": "whisper-1",
                    "locale": "auto",
                    "allowLoopbackHttp": false
                }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            settings_dir.join("voice-provider-keys.json"),
            serde_json::to_vec(&json!({ "tts": "tts-secret-key", "stt": "stt-secret-key" }))
                .unwrap(),
        )
        .unwrap();

        let tts_only = read_optional_voice_provider_env(
            &scratch.path,
            VoiceAdmissions {
                cloud_tts_admitted: true,
                capture_admitted: false,
            },
        );
        assert_eq!(
            tts_only
                .get("GAMEBUDDY_VOICE_TTS_PROVIDER")
                .map(String::as_str),
            Some("openai_compatible")
        );
        assert_eq!(
            tts_only
                .get("GAMEBUDDY_VOICE_TTS_API_KEY")
                .map(String::as_str),
            Some("tts-secret-key")
        );
        assert_eq!(
            tts_only
                .get("GAMEBUDDY_VOICE_TTS_ALLOW_LOOPBACK_HTTP")
                .map(String::as_str),
            Some("1")
        );
        assert!(!tts_only.contains_key("GAMEBUDDY_VOICE_ASR_PROVIDER"));
        assert!(!tts_only.contains_key("GAMEBUDDY_VOICE_ASR_API_KEY"));

        let none = read_optional_voice_provider_env(&scratch.path, VoiceAdmissions::NONE);
        assert!(none.is_empty());

        let mut value = accepted_preference_json();
        value["pttHotkey"] = json!("Alt+V");
        value["asrLocale"] = json!("en-US");
        value["vadSensitivity"] = json!(0.8);
        value["bargeInEnabled"] = json!(false);
        value["stripActionBeats"] = json!(false);
        let preference = project_voice_preference(&preference_bytes(value)).unwrap();
        assert_eq!(preference.ptt_hotkey.as_deref(), Some("Alt+V"));
        assert_eq!(preference.asr_locale.as_deref(), Some("en-US"));
        assert_eq!(preference.vad_sensitivity, Some(0.8));
        assert!(!preference.barge_in_enabled);
        assert!(!preference.strip_action_beats);
    }

    #[test]
    fn preference_undecided_defaults_and_missing_file_are_not_admitted() {
        let value = json!({
            "schemaVersion": 1,
            "revision": 0,
            "disclosureVersion": null,
            "consent": "undecided",
            "decidedAtMs": null,
            "outputDevice": null,
            "persona": null,
        });
        let preference = project_voice_preference(&preference_bytes(value)).unwrap();
        assert_eq!(preference.consent, ConsentState::Undecided);
        assert!(!preference.cloud_tts_admitted());
        assert_eq!(preference.mic_consent, ConsentState::Undecided);
        assert!(!preference.mic_admitted());
        assert!(!preference.gateway_admitted());
        assert_eq!(preference.input_device, None);
        assert_eq!(preference.mic_disclosure_version, None);
        assert_eq!(preference.selected_output_device(), "default");
        assert_eq!(preference.disclosure_version, None);
        assert_eq!(preference.persona, None);

        let scratch = Scratch::new("missing");
        let missing_path = scratch.path.join("does-not-exist.json");
        let preference = read_voice_preference(&missing_path).unwrap();
        assert_eq!(preference.consent, ConsentState::Undecided);
        assert_eq!(preference.revision, 0);
        assert_eq!(preference.output_device, None);
        assert_eq!(preference.persona, None);
        assert_eq!(preference.selected_output_device(), "default");
    }

    #[test]
    fn preference_fails_by_name_for_each_missing_legacy_key_and_defaults_new_keys() {
        for key in VOICE_PREFERENCE_CONSUMED_KEYS {
            let mut value = accepted_preference_json();
            value.as_object_mut().unwrap().remove(key);
            value["extraHostSetting"] = json!("does not satisfy missing key");
            if VOICE_PREFERENCE_DEFAULTED_WHEN_ABSENT_KEYS.contains(&key) {
                let preference = project_voice_preference(&preference_bytes(value)).unwrap();
                match key {
                    "inputDevice" => assert_eq!(preference.input_device, None),
                    "micDisclosureVersion" => assert_eq!(preference.mic_disclosure_version, None),
                    "micConsent" => assert_eq!(preference.mic_consent, ConsentState::Undecided),
                    "micDecidedAtMs" => assert_eq!(preference.mic_consent, ConsentState::Undecided),
                    "pttHotkey" => assert_eq!(preference.ptt_hotkey, None),
                    "asrLocale" => assert_eq!(preference.asr_locale, None),
                    "vadSensitivity" => assert_eq!(preference.vad_sensitivity, None),
                    "bargeInEnabled" => assert!(preference.barge_in_enabled),
                    "stripActionBeats" => assert!(preference.strip_action_beats),
                    "transcriptDeliveryMode"
                    | "vadMode"
                    | "vadHangoverMs"
                    | "bargeInSensitivity"
                    | "outputVolume"
                    | "speechSpeed"
                    | "speechPitch"
                    | "gameSurfaceTtsEnabled" => {}
                    _ => unreachable!(),
                }
            } else {
                let refusal = project_voice_preference(&preference_bytes(value)).unwrap_err();
                assert_eq!(refusal.reason(), format!("missing_field:{key}"));
                assert_eq!(
                    refusal.message(),
                    format!("invalid_player_preference_store:missing_field:{key}")
                );
            }
        }
    }

    #[test]
    fn legacy_seven_key_preference_before_host_normalizes_new_fields() {
        let preference =
            project_voice_preference(&preference_bytes(legacy_seven_key_preference_json()))
                .unwrap();
        assert_eq!(preference.consent, ConsentState::Accepted);
        assert!(preference.cloud_tts_admitted());
        assert_eq!(preference.input_device, None);
        assert_eq!(preference.mic_disclosure_version, None);
        assert_eq!(preference.mic_consent, ConsentState::Undecided);
        assert!(!preference.mic_admitted());
        assert!(preference.gateway_admitted());
    }

    #[test]
    fn legacy_seven_key_preference_not_admitted_when_cloud_is_undecided() {
        let mut value = legacy_seven_key_preference_json();
        value["disclosureVersion"] = Value::Null;
        value["consent"] = json!("undecided");
        value["decidedAtMs"] = Value::Null;
        let preference = project_voice_preference(&preference_bytes(value)).unwrap();
        assert!(!preference.cloud_tts_admitted());
        assert!(!preference.mic_admitted());
        assert!(!preference.gateway_admitted());
    }

    #[test]
    fn preference_consent_evidence_consistency_matrix() {
        let accepted = accepted_preference_json();
        let preference = project_voice_preference(&preference_bytes(accepted)).unwrap();
        assert!(preference.cloud_tts_admitted());

        let mut revoked_with_disclosure = accepted_preference_json();
        revoked_with_disclosure["consent"] = json!("revoked");
        let preference =
            project_voice_preference(&preference_bytes(revoked_with_disclosure)).unwrap();
        assert_eq!(preference.consent, ConsentState::Revoked);
        assert!(!preference.cloud_tts_admitted());

        let mut revoked_without_disclosure = accepted_preference_json();
        revoked_without_disclosure["consent"] = json!("revoked");
        revoked_without_disclosure["disclosureVersion"] = Value::Null;
        let preference =
            project_voice_preference(&preference_bytes(revoked_without_disclosure)).unwrap();
        assert_eq!(preference.consent, ConsentState::Revoked);
        assert!(!preference.cloud_tts_admitted());

        let mut undecided_with_disclosure = json!({
            "schemaVersion": 1,
            "revision": 0,
            "disclosureVersion": VOICE_DISCLOSURE_CONTRACT,
            "consent": "undecided",
            "decidedAtMs": null,
            "outputDevice": null,
            "persona": null,
        });
        assert_eq!(
            project_voice_preference(&preference_bytes(undecided_with_disclosure.clone()))
                .unwrap_err()
                .reason(),
            "consent_evidence_mismatch"
        );
        undecided_with_disclosure["disclosureVersion"] = Value::Null;
        undecided_with_disclosure["decidedAtMs"] = json!(5);
        assert_eq!(
            project_voice_preference(&preference_bytes(undecided_with_disclosure))
                .unwrap_err()
                .reason(),
            "consent_evidence_mismatch"
        );

        let mut accepted_without_disclosure = accepted_preference_json();
        accepted_without_disclosure["disclosureVersion"] = Value::Null;
        assert_eq!(
            project_voice_preference(&preference_bytes(accepted_without_disclosure))
                .unwrap_err()
                .reason(),
            "consent_evidence_mismatch"
        );
        let mut accepted_without_decided = accepted_preference_json();
        accepted_without_decided["decidedAtMs"] = Value::Null;
        assert_eq!(
            project_voice_preference(&preference_bytes(accepted_without_decided))
                .unwrap_err()
                .reason(),
            "consent_evidence_mismatch"
        );
        let mut revoked_without_decided = accepted_preference_json();
        revoked_without_decided["consent"] = json!("revoked");
        revoked_without_decided["decidedAtMs"] = Value::Null;
        assert_eq!(
            project_voice_preference(&preference_bytes(revoked_without_decided))
                .unwrap_err()
                .reason(),
            "consent_evidence_mismatch"
        );
    }

    #[test]
    fn preference_mic_consent_is_independent_and_consistency_checked() {
        let accepted_cloud =
            project_voice_preference(&preference_bytes(accepted_preference_json())).unwrap();
        assert!(accepted_cloud.cloud_tts_admitted());
        assert!(!accepted_cloud.mic_admitted());

        let mut mic_accepted_cloud_revoked = accepted_preference_json();
        mic_accepted_cloud_revoked["consent"] = json!("revoked");
        mic_accepted_cloud_revoked["decidedAtMs"] = json!(1_700_000_000_200_i64);
        mic_accepted_cloud_revoked["micConsent"] = json!("accepted");
        mic_accepted_cloud_revoked["micDisclosureVersion"] = json!(VOICE_MIC_DISCLOSURE_CONTRACT);
        mic_accepted_cloud_revoked["micDecidedAtMs"] = json!(1_700_000_000_300_i64);
        let preference =
            project_voice_preference(&preference_bytes(mic_accepted_cloud_revoked)).unwrap();
        assert!(!preference.cloud_tts_admitted());
        assert!(preference.mic_admitted());
        assert!(preference.gateway_admitted());
        assert_eq!(
            preference.mic_disclosure_version.as_deref(),
            Some(VOICE_MIC_DISCLOSURE_CONTRACT)
        );

        let mut both_revoked = accepted_preference_json();
        both_revoked["consent"] = json!("revoked");
        both_revoked["disclosureVersion"] = Value::Null;
        both_revoked["decidedAtMs"] = json!(1_700_000_000_200_i64);
        both_revoked["micConsent"] = json!("revoked");
        both_revoked["micDecidedAtMs"] = json!(1_700_000_000_300_i64);
        let preference = project_voice_preference(&preference_bytes(both_revoked)).unwrap();
        assert!(!preference.cloud_tts_admitted());
        assert!(!preference.mic_admitted());
        assert!(!preference.gateway_admitted());

        for (field, field_value, reason) in [
            (
                "micConsent",
                json!("accepted"),
                "mic_consent_evidence_mismatch",
            ),
            (
                "micConsent",
                json!("revoked"),
                "mic_consent_evidence_mismatch",
            ),
            (
                "micDisclosureVersion",
                json!(VOICE_MIC_DISCLOSURE_CONTRACT),
                "mic_consent_evidence_mismatch",
            ),
            (
                "micDecidedAtMs",
                json!(1_700_000_000_400_i64),
                "mic_consent_evidence_mismatch",
            ),
            ("micConsent", json!("maybe"), "invalid_mic_consent"),
            ("micConsent", json!(true), "invalid_mic_consent"),
            (
                "micDisclosureVersion",
                json!("other-mic-v1"),
                "invalid_mic_disclosure_version",
            ),
            ("micDecidedAtMs", json!(-1), "invalid_mic_decided_at_ms"),
            ("micDecidedAtMs", json!("0"), "invalid_mic_decided_at_ms"),
        ] {
            let mut value = accepted_preference_json();
            value[field] = field_value;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                reason
            );
        }
    }

    #[test]
    fn preference_rejects_invalid_field_values_and_corrupt_documents() {
        let mut bad_schema = accepted_preference_json();
        bad_schema["schemaVersion"] = json!(2);
        assert_eq!(
            project_voice_preference(&preference_bytes(bad_schema))
                .unwrap_err()
                .reason(),
            "unsupported_schema_version"
        );
        let mut bad_schema_string = accepted_preference_json();
        bad_schema_string["schemaVersion"] = json!("1");
        assert_eq!(
            project_voice_preference(&preference_bytes(bad_schema_string))
                .unwrap_err()
                .reason(),
            "unsupported_schema_version"
        );
        for revision in [json!(-1), json!(1.5), json!("1")] {
            let mut value = accepted_preference_json();
            value["revision"] = revision;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_revision"
            );
        }
        for disclosure in [json!("mimo-cloud-tts-v2"), json!(1), json!("")] {
            let mut value = accepted_preference_json();
            value["disclosureVersion"] = disclosure;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_disclosure_version"
            );
        }
        for consent in [json!("unknown"), json!(true), Value::Null] {
            let mut value = accepted_preference_json();
            value["consent"] = consent;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_consent"
            );
        }
        for decided in [json!(-1), json!(1.5), json!("0")] {
            let mut value = accepted_preference_json();
            value["decidedAtMs"] = decided;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_decided_at_ms"
            );
        }
        for output in [
            json!("default"),
            json!("waveout:"),
            json!("waveout:12345"),
            json!("waveout:abcd"),
            json!("waveout:1 "),
            json!("speaker"),
            json!(10),
        ] {
            let mut value = accepted_preference_json();
            value["outputDevice"] = output;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_output_device"
            );
        }
        for persona in [
            json!(""),
            json!("Upper"),
            json!("1starts_digit"),
            json!("has-hyphen"),
            json!("has space"),
            json!(&"a".repeat(33)),
            json!(5),
        ] {
            let mut value = accepted_preference_json();
            value["persona"] = persona;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_persona"
            );
        }
        for input in [
            json!("default"),
            json!("wavein:"),
            json!("wavein:12345"),
            json!("wavein:abcd"),
            json!("wasapi:"),
            json!(&format!("wasapi:{}", "a".repeat(129))),
            json!("wasapi:has space"),
            json!("WASAPI:device"),
            json!(""),
            json!(10),
        ] {
            let mut value = accepted_preference_json();
            value["inputDevice"] = input;
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap_err()
                    .reason(),
                "invalid_input_device"
            );
        }
        for input in [
            "wavein:0",
            "wavein:9999",
            "wasapi:{0.0.0.00000000}.{microphone-device_1}",
        ] {
            let mut value = accepted_preference_json();
            value["inputDevice"] = json!(input);
            assert_eq!(
                project_voice_preference(&preference_bytes(value))
                    .unwrap()
                    .input_device
                    .as_deref(),
                Some(input)
            );
        }
        assert_eq!(
            project_voice_preference(b"{not json").unwrap_err().reason(),
            "unreadable_document"
        );
        assert_eq!(
            project_voice_preference(b"[]").unwrap_err().reason(),
            "not_an_object"
        );
        assert!(is_opaque_voice_persona("custom_persona_1"));
        assert!(is_opaque_voice_persona("another_voice"));
        assert!(!is_opaque_voice_persona("Bad"));
    }

    #[test]
    fn preference_reader_requires_absolute_path_and_reports_unreadable_document() {
        let scratch = Scratch::new("path");
        assert_eq!(
            VoicePreferenceFileReader::new(r"relative\preference.json")
                .err()
                .unwrap()
                .reason(),
            "path_not_absolute"
        );
        let unreadable = scratch.file("unreadable.json", b"{bad");
        let refusal = read_voice_preference(&unreadable).unwrap_err();
        assert_eq!(refusal.reason(), "unreadable_document");
        let directory = scratch.path.join("directory.json");
        fs::create_dir_all(&directory).unwrap();
        assert_eq!(
            read_voice_preference(&directory).unwrap_err().reason(),
            "unreadable_document"
        );
        let valid_path = scratch.file("valid.json", &preference_bytes(accepted_preference_json()));
        let reader = VoicePreferenceFileReader::new(&valid_path).unwrap();
        assert_eq!(reader.path(), valid_path.as_path());
        assert!(reader.read().unwrap().cloud_tts_admitted());
    }

    #[test]
    fn gateway_launch_plan_validates_admitted_inputs_and_keeps_token_out_of_debug() {
        let scratch = Scratch::new("gateway-plan");
        let node = scratch.file("node.exe", b"node");
        let entry = scratch.file("entry.mjs", b"entry");
        let token = "abcdefghijklmnop1234";
        let plan = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            token,
            launch_options(
                true,
                true,
                Some("custom_persona_1"),
                "waveout:3",
                Some("wavein:1"),
            ),
        )
        .unwrap();
        assert_eq!(plan.node_path(), node.as_path());
        assert_eq!(plan.entry_path(), entry.as_path());
        assert_eq!(plan.port(), 41234);
        assert!(plan.cloud_tts_admitted());
        assert!(plan.capture_admitted());
        assert_eq!(plan.persona(), Some("custom_persona_1"));
        assert_eq!(plan.output_device(), "waveout:3");
        assert_eq!(plan.input_device(), Some("wavein:1"));
        assert_eq!(
            plan.arguments(),
            format!(
                "--import \"{}\" \"{}\"",
                VOICE_OWNER_WATCH_PRELOAD,
                entry.to_string_lossy()
            )
        );
        let _ = plan.environment();
        let debug = format!("{plan:?}");
        assert!(!debug.contains(token));
        assert!(debug.contains("<redacted>"));
        assert!(debug.contains("capture_admitted"));
        assert!(debug.contains("input_device"));
        assert!(format!("{plan:?}").contains("VoiceGatewayLaunchPlan"));

        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                r"relative\node.exe",
                &entry,
                41234,
                token,
                launch_options(true, false, None, "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::NodeNotAdmitted
        );
        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                scratch.path.join("missing-node.exe"),
                &entry,
                41234,
                token,
                launch_options(true, false, None, "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::NodeNotAdmitted
        );
        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                &node,
                r"relative\entry.mjs",
                41234,
                token,
                launch_options(true, false, None, "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::EntryNotAdmitted
        );
        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                &node,
                scratch.path.join("missing-entry.mjs"),
                41234,
                token,
                launch_options(true, false, None, "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::EntryNotAdmitted
        );
        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                &node,
                &entry,
                0,
                token,
                launch_options(true, false, None, "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::InvalidPort
        );
        for invalid_token in [
            "short".to_owned(),
            "x".repeat(257),
            "invalid token with spaces".to_owned(),
            "invalid.token".to_owned(),
        ] {
            assert_eq!(
                VoiceGatewayLaunchPlan::new(
                    &node,
                    &entry,
                    41234,
                    &invalid_token,
                    launch_options(true, false, None, "default", None)
                )
                .unwrap_err(),
                VoiceGatewayError::InvalidToken
            );
        }
        assert_eq!(
            VoiceGatewayLaunchPlan::new(
                &node,
                &entry,
                41234,
                token,
                launch_options(true, false, Some("Bad Persona"), "default", None)
            )
            .unwrap_err(),
            VoiceGatewayError::InvalidPersona
        );
        for invalid_device in [
            "speaker",
            "waveout:",
            "waveout:12345",
            "waveout:abcd",
            "Default",
        ] {
            assert_eq!(
                VoiceGatewayLaunchPlan::new(
                    &node,
                    &entry,
                    41234,
                    token,
                    launch_options(true, false, None, invalid_device, None)
                )
                .unwrap_err(),
                VoiceGatewayError::InvalidOutputDevice
            );
        }
        for invalid_input in [
            "default",
            "wavein:",
            "wavein:12345",
            "wasapi:",
            "wasapi:has space",
            "WASAPI:device",
        ] {
            assert_eq!(
                VoiceGatewayLaunchPlan::new(
                    &node,
                    &entry,
                    41234,
                    token,
                    launch_options(false, true, None, "default", Some(invalid_input))
                )
                .unwrap_err(),
                VoiceGatewayError::InvalidInputDevice
            );
        }
        assert!(
            VoiceGatewayLaunchPlan::new(
                &node,
                &entry,
                41234,
                token,
                launch_options(true, false, None, "default", None)
            )
            .is_ok()
        );
        assert!(
            VoiceGatewayLaunchPlan::new(
                &node,
                &entry,
                41234,
                token,
                launch_options(
                    false,
                    true,
                    None,
                    "waveout:0001",
                    Some("wasapi:{device-id}")
                )
            )
            .is_ok()
        );
    }

    #[test]
    fn gateway_environment_is_allowlisted_and_injects_credentials_only_when_non_empty() {
        let scratch = Scratch::new("gateway-env");
        let node = scratch.file("node.exe", b"node");
        let entry = scratch.file("entry.mjs", b"entry");
        let token = "abcdefghijklmnop1234";
        let plan = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            token,
            launch_options(
                true,
                true,
                Some("another_voice"),
                "waveout:7",
                Some("wavein:2"),
            ),
        )
        .unwrap();
        let parent = std::collections::BTreeMap::from([
            ("SystemRoot".to_owned(), r"C:\Windows".to_owned()),
            ("TEMP".to_owned(), r"C:\Temp".to_owned()),
            ("TMP".to_owned(), r"C:\Temp".to_owned()),
            (
                "LOCALAPPDATA".to_owned(),
                r"C:\Users\player\AppData\Local".to_owned(),
            ),
            ("MIMO_API_KEY".to_owned(), "mimo-secret".to_owned()),
            ("GROQ_API_KEY".to_owned(), "groq-secret".to_owned()),
            ("PATH".to_owned(), r"C:\Windows\System32".to_owned()),
            ("USERPROFILE".to_owned(), r"C:\Users\player".to_owned()),
            ("EXTRA_PARENT_SECRET".to_owned(), "must-not-leak".to_owned()),
        ]);
        let environment = plan
            .environment_with(|name| parent.get(name).cloned())
            .unwrap();
        let expected_keys: BTreeMap<String, String> = BTreeMap::from([
            ("SystemRoot".to_owned(), r"C:\Windows".to_owned()),
            ("TEMP".to_owned(), r"C:\Temp".to_owned()),
            ("TMP".to_owned(), r"C:\Temp".to_owned()),
            (
                "LOCALAPPDATA".to_owned(),
                r"C:\Users\player\AppData\Local".to_owned(),
            ),
            ("GAMEBUDDY_VOICE_PORT".to_owned(), "41234".to_owned()),
            ("GAMEBUDDY_VOICE_TOKEN".to_owned(), token.to_owned()),
            (
                "GAMEBUDDY_WINDOWS_OUTPUT_DEVICE".to_owned(),
                "waveout:7".to_owned(),
            ),
            (
                "GAMEBUDDY_WINDOWS_INPUT_DEVICE".to_owned(),
                "wavein:2".to_owned(),
            ),
            (
                "GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION".to_owned(),
                VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE.to_owned(),
            ),
            (
                "GAMEBUDDY_VOICE_CAPTURE_ADMISSION".to_owned(),
                VOICE_CAPTURE_ADMISSION_ENV_VALUE.to_owned(),
            ),
            (
                "GAMEBUDDY_MIMO_PERSONA".to_owned(),
                "another_voice".to_owned(),
            ),
            ("MIMO_API_KEY".to_owned(), "mimo-secret".to_owned()),
            ("GROQ_API_KEY".to_owned(), "groq-secret".to_owned()),
        ]);
        assert_eq!(environment, expected_keys);
        assert!(!environment.contains_key("PATH"));
        assert!(!environment.contains_key("USERPROFILE"));
        assert!(!environment.contains_key("EXTRA_PARENT_SECRET"));
        assert_eq!(environment.len(), 13);

        let declined_plan = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            token,
            launch_options(false, false, Some("another_voice"), "default", None),
        )
        .unwrap();
        let environment = declined_plan
            .environment_with(|name| {
                if name == "MIMO_API_KEY" {
                    Some(String::new())
                } else if name == "GROQ_API_KEY" {
                    None
                } else {
                    parent.get(name).cloned()
                }
            })
            .unwrap();
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"));
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CAPTURE_ADMISSION"));
        assert!(!environment.contains_key("GAMEBUDDY_WINDOWS_INPUT_DEVICE"));
        assert!(!environment.contains_key("GAMEBUDDY_MIMO_PERSONA"));
        assert!(!environment.contains_key("MIMO_API_KEY"));
        assert!(!environment.contains_key("GROQ_API_KEY"));
        assert_eq!(environment["GAMEBUDDY_WINDOWS_OUTPUT_DEVICE"], "default");

        let admitted_without_persona = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            token,
            launch_options(true, false, None, "default", None),
        )
        .unwrap();
        let environment = admitted_without_persona
            .environment_with(|name| parent.get(name).cloned())
            .unwrap();
        assert_eq!(
            environment["GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"],
            VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE
        );
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CAPTURE_ADMISSION"));
        assert!(!environment.contains_key("GAMEBUDDY_WINDOWS_INPUT_DEVICE"));
        assert!(!environment.contains_key("GAMEBUDDY_MIMO_PERSONA"));

        let capture_only = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            token,
            launch_options(
                false,
                true,
                Some("another_voice"),
                "default",
                Some("wasapi:{device-id}"),
            ),
        )
        .unwrap();
        let environment = capture_only
            .environment_with(|name| parent.get(name).cloned())
            .unwrap();
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"));
        assert!(!environment.contains_key("GAMEBUDDY_MIMO_PERSONA"));
        assert_eq!(
            environment["GAMEBUDDY_VOICE_CAPTURE_ADMISSION"],
            VOICE_CAPTURE_ADMISSION_ENV_VALUE
        );
        assert_eq!(
            environment["GAMEBUDDY_WINDOWS_INPUT_DEVICE"],
            "wasapi:{device-id}"
        );
    }

    #[test]
    fn gateway_environment_requires_each_required_variable() {
        let scratch = Scratch::new("gateway-required");
        let node = scratch.file("node.exe", b"node");
        let entry = scratch.file("entry.mjs", b"entry");
        let plan = VoiceGatewayLaunchPlan::new(
            &node,
            &entry,
            41234,
            "abcdefghijklmnop1234",
            launch_options(false, false, None, "default", None),
        )
        .unwrap();
        let base = std::collections::BTreeMap::from([
            ("SystemRoot".to_owned(), r"C:\Windows".to_owned()),
            ("TEMP".to_owned(), r"C:\Temp".to_owned()),
            ("TMP".to_owned(), r"C:\Temp".to_owned()),
            ("LOCALAPPDATA".to_owned(), r"C:\Local".to_owned()),
        ]);
        for name in ["SystemRoot", "TEMP", "TMP", "LOCALAPPDATA"] {
            let mut parent = base.clone();
            parent.remove(name);
            assert_eq!(
                plan.environment_with(|key| parent.get(key).cloned())
                    .unwrap_err(),
                VoiceGatewayError::MissingRequiredEnvironment(name)
            );
            let mut blank = base.clone();
            blank.insert(name.to_owned(), "   ".to_owned());
            assert_eq!(
                plan.environment_with(|key| blank.get(key).cloned())
                    .unwrap_err(),
                VoiceGatewayError::MissingRequiredEnvironment(name)
            );
            let mut nul = base.clone();
            nul.insert(name.to_owned(), "C:\0bad".to_owned());
            assert_eq!(
                plan.environment_with(|key| nul.get(key).cloned())
                    .unwrap_err(),
                VoiceGatewayError::MissingRequiredEnvironment(name)
            );
        }
    }

    #[test]
    fn split_capture_and_tts_admission_decides_gateway_launch_independently() {
        let scratch = Scratch::new("gateway-launch-split");
        let node = scratch.file("node.exe", b"node");
        let entry = scratch.file("entry.mjs", b"entry");
        let token = "abcdefghijklmnop1234";
        let parent = |name: &str| -> Option<String> {
            match name {
                "SystemRoot" => Some(r"C:\Windows".to_owned()),
                "TEMP" | "TMP" => Some(r"C:\Temp".to_owned()),
                "LOCALAPPDATA" => Some(r"C:\Local".to_owned()),
                _ => None,
            }
        };

        let mut mic_accepted_cloud_revoked = accepted_preference_json();
        mic_accepted_cloud_revoked["consent"] = json!("revoked");
        mic_accepted_cloud_revoked["decidedAtMs"] = json!(1_700_000_000_200_i64);
        mic_accepted_cloud_revoked["micConsent"] = json!("accepted");
        mic_accepted_cloud_revoked["micDisclosureVersion"] = json!(VOICE_MIC_DISCLOSURE_CONTRACT);
        mic_accepted_cloud_revoked["micDecidedAtMs"] = json!(1_700_000_000_300_i64);
        mic_accepted_cloud_revoked["inputDevice"] = json!("wavein:3");
        let preference =
            project_voice_preference(&preference_bytes(mic_accepted_cloud_revoked)).unwrap();
        let plan = configure_voice_gateway_launch(&preference, &node, &entry, 41234, token)
            .unwrap()
            .expect("mic consent alone must still launch the gateway");
        let environment = plan.environment_with(parent).unwrap();
        assert_eq!(
            environment
                .get("GAMEBUDDY_VOICE_CAPTURE_ADMISSION")
                .map(String::as_str),
            Some(VOICE_CAPTURE_ADMISSION_ENV_VALUE)
        );
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"));
        assert_eq!(
            environment
                .get("GAMEBUDDY_WINDOWS_INPUT_DEVICE")
                .map(String::as_str),
            Some("wavein:3")
        );

        let cloud_preference =
            project_voice_preference(&preference_bytes(accepted_preference_json())).unwrap();
        let plan = configure_voice_gateway_launch(&cloud_preference, &node, &entry, 41234, token)
            .unwrap()
            .expect("cloud TTS consent alone must still launch the gateway");
        let environment = plan.environment_with(parent).unwrap();
        assert_eq!(
            environment
                .get("GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION")
                .map(String::as_str),
            Some(VOICE_CLOUD_TTS_ADMISSION_ENV_VALUE)
        );
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CAPTURE_ADMISSION"));

        let legacy =
            project_voice_preference(&preference_bytes(legacy_seven_key_preference_json()))
                .unwrap();
        let plan = configure_voice_gateway_launch(&legacy, &node, &entry, 41234, token)
            .unwrap()
            .expect("legacy seven-key cloud consent must still launch the gateway");
        let environment = plan.environment_with(parent).unwrap();
        assert!(environment.contains_key("GAMEBUDDY_VOICE_CLOUD_TTS_ADMISSION"));
        assert!(!environment.contains_key("GAMEBUDDY_VOICE_CAPTURE_ADMISSION"));

        let mut both_undecided = legacy_seven_key_preference_json();
        both_undecided["disclosureVersion"] = Value::Null;
        both_undecided["consent"] = json!("undecided");
        both_undecided["decidedAtMs"] = Value::Null;
        let preference = project_voice_preference(&preference_bytes(both_undecided)).unwrap();
        assert!(
            configure_voice_gateway_launch(&preference, &node, &entry, 41234, token)
                .unwrap()
                .is_none()
        );

        let mut both_revoked = accepted_preference_json();
        both_revoked["consent"] = json!("revoked");
        both_revoked["disclosureVersion"] = Value::Null;
        both_revoked["decidedAtMs"] = json!(1_700_000_000_200_i64);
        both_revoked["micConsent"] = json!("revoked");
        both_revoked["micDecidedAtMs"] = json!(1_700_000_000_300_i64);
        let preference = project_voice_preference(&preference_bytes(both_revoked)).unwrap();
        assert!(
            configure_voice_gateway_launch(&preference, &node, &entry, 41234, token)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn voice_launch_verdict_json_builder_matches_schema_and_constants() {
        let json_text = build_voice_launch_verdict_json(
            VOICE_LAUNCH_START_FAILED_OUTCOME,
            VOICE_LAUNCH_START_FAILED_CODE,
            1_700_000_000_123,
        );
        let value: Value = serde_json::from_str(&json_text).unwrap();
        assert_eq!(value["schema"], json!(VOICE_LAUNCH_VERDICT_SCHEMA));
        assert_eq!(value["version"], json!(1));
        assert_eq!(value["outcome"], json!("voice_launch_start_failed"));
        assert_eq!(value["code"], json!("voice_gateway_start_failed"));
        assert_eq!(value["recordedAtUnixMs"], json!(1_700_000_000_123_i64));
        assert!(json_text.contains("voice_launch_start_failed"));
        assert!(json_text.contains("voice_gateway_start_failed"));
    }

    #[test]
    fn voice_launch_verdict_writes_bounded_files_never_throws_and_prunes_to_twenty() {
        let scratch = Scratch::new("voice-verdicts");
        let base = 1_700_000_000_000_i64;
        for index in 0..23 {
            let recorded = base + index * 1_001;
            assert!(write_voice_launch_refused(
                &scratch.path,
                "invalid_player_preference_store:missing_field:persona",
                recorded
            ));
        }
        let mut names: Vec<String> = fs::read_dir(&scratch.path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names.len(), RETAINED_VOICE_VERDICTS);
        assert!(names[0].starts_with("voice-launch-"));
        assert!(names[0].ends_with(".json"));
        let newest_stamp = format_utc_stamp_ms(base + 22 * 1_001);
        assert_eq!(
            names[names.len() - 1],
            format!("voice-launch-{newest_stamp}.json")
        );
        let newest_contents =
            fs::read_to_string(scratch.path.join(&names[names.len() - 1])).unwrap();
        assert!(newest_contents.ends_with('\n'));
        let newest_value: Value = serde_json::from_str(newest_contents.trim_end()).unwrap();
        assert_eq!(newest_value["outcome"], json!(VOICE_LAUNCH_REFUSED_OUTCOME));
        assert_eq!(
            newest_value["code"],
            json!("invalid_player_preference_store:missing_field:persona")
        );
        let oldest_removed_stamp = format_utc_stamp_ms(base);
        assert!(
            !scratch
                .path
                .join(format!("voice-launch-{oldest_removed_stamp}.json"))
                .exists()
        );

        assert!(write_voice_launch_start_failed(
            &scratch.path,
            base + 100_000
        ));
        let start_failed: Value = serde_json::from_str(
            fs::read_to_string(scratch.path.join(format!(
                "voice-launch-{}.json",
                format_utc_stamp_ms(base + 100_000)
            )))
            .unwrap()
            .trim_end(),
        )
        .unwrap();
        assert_eq!(
            start_failed["outcome"],
            json!(VOICE_LAUNCH_START_FAILED_OUTCOME)
        );
        assert_eq!(start_failed["code"], json!(VOICE_LAUNCH_START_FAILED_CODE));

        let missing = scratch.path.join("missing-operational-root");
        assert!(!write_voice_launch_refused(&missing, "code", base));
        assert!(!write_voice_launch_start_failed(&missing, base));
    }
}
