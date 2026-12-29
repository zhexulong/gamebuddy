use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;

pub(crate) const PTT_CONTROL_FRAME_SCHEMA: &str = "gamebuddy-desktop-ptt-control/v1";
pub(crate) const PTT_CONTROL_PIPE_ENV: &str = "GAMEBUDDY_DESKTOP_PTT_CONTROL_PIPE";
pub(crate) const PTT_CONTROL_PIPE_PREFIX: &str = r"\\.\pipe\gamebuddy-ptt-";
pub(crate) const MAX_PTT_FRAME_BYTES: usize = 1_024;
pub(crate) const TYPING_COOLDOWN_MS: u64 = 400;

const PTT_CONTROL_QUEUE_CAPACITY: usize = 64;

const PTT_CONTROL_PROTOCOL_VERSION: u8 = 1;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_SPACE: u16 = 0x20;
const VK_LWIN: u16 = 0x5B;
const VK_RWIN: u16 = 0x5C;
const VK_F1: u16 = 0x70;
const VK_F4: u16 = 0x73;
const VK_F12: u16 = 0x7B;
const VK_LSHIFT: u16 = 0xA0;
const VK_RSHIFT: u16 = 0xA1;
const VK_LCONTROL: u16 = 0xA2;
const VK_RCONTROL: u16 = 0xA3;
const VK_LMENU: u16 = 0xA4;
const VK_RMENU: u16 = 0xA5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct PttModifiers {
    pub(crate) ctrl: bool,
    pub(crate) alt: bool,
    pub(crate) win: bool,
    pub(crate) shift: bool,
}

impl PttModifiers {
    pub(crate) const NONE: Self = Self {
        ctrl: false,
        alt: false,
        win: false,
        shift: false,
    };

    pub(crate) const fn new(ctrl: bool, alt: bool, win: bool, shift: bool) -> Self {
        Self {
            ctrl,
            alt,
            win,
            shift,
        }
    }

    fn has_safe_modifier(self) -> bool {
        self.ctrl || self.alt || self.win
    }

    fn any(self) -> bool {
        self.has_safe_modifier() || self.shift
    }

    fn requires(self, group: ModifierGroup) -> bool {
        match group {
            ModifierGroup::Ctrl => self.ctrl,
            ModifierGroup::Alt => self.alt,
            ModifierGroup::Win => self.win,
            ModifierGroup::Shift => self.shift,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PttBinding {
    modifiers: PttModifiers,
    virtual_key: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttBindingError {
    Invalid,
    ModifierOnly,
    Reserved,
}

impl fmt::Display for PttBindingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::Invalid => "virtual key is outside the supported keyboard range",
            Self::ModifierOnly => "modifier-only keys cannot be used for hold-to-talk",
            Self::Reserved => "virtual key conflicts with a reserved game or system shortcut",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for PttBindingError {}

impl PttBinding {
    pub(crate) fn new(modifiers: PttModifiers, virtual_key: u16) -> Result<Self, PttBindingError> {
        validate_binding(modifiers, virtual_key)?;
        Ok(Self {
            modifiers,
            virtual_key,
        })
    }

    #[cfg(test)]
    pub(crate) fn modifiers(self) -> PttModifiers {
        self.modifiers
    }

    #[cfg(test)]
    pub(crate) fn virtual_key(self) -> u16 {
        self.virtual_key
    }

    pub(crate) fn parse_hotkey_string(value: &str) -> Result<Self, PttBindingError> {
        let trimmed = value.trim();
        if trimmed.is_empty() || trimmed.len() > 48 {
            return Err(PttBindingError::Invalid);
        }
        let mut parts = trimmed.split('+').peekable();
        let mut modifiers = PttModifiers::NONE;
        let mut key_token: Option<&str> = None;
        while let Some(part) = parts.next() {
            if part.is_empty() {
                return Err(PttBindingError::Invalid);
            }
            if parts.peek().is_some() {
                match part {
                    "Ctrl" => {
                        if modifiers.ctrl {
                            return Err(PttBindingError::Invalid);
                        }
                        modifiers.ctrl = true;
                    }
                    "Alt" => {
                        if modifiers.alt {
                            return Err(PttBindingError::Invalid);
                        }
                        modifiers.alt = true;
                    }
                    "Win" => {
                        if modifiers.win {
                            return Err(PttBindingError::Invalid);
                        }
                        modifiers.win = true;
                    }
                    "Shift" => {
                        if modifiers.shift {
                            return Err(PttBindingError::Invalid);
                        }
                        modifiers.shift = true;
                    }
                    _ => return Err(PttBindingError::Invalid),
                }
            } else {
                key_token = Some(part);
            }
        }
        let virtual_key = parse_hotkey_key_token(key_token.ok_or(PttBindingError::Invalid)?)?;
        Self::new(modifiers, virtual_key)
    }

    pub(crate) fn format_string(self) -> String {
        let mut parts: Vec<String> = Vec::with_capacity(5);
        if self.modifiers.ctrl {
            parts.push("Ctrl".to_owned());
        }
        if self.modifiers.alt {
            parts.push("Alt".to_owned());
        }
        if self.modifiers.win {
            parts.push("Win".to_owned());
        }
        if self.modifiers.shift {
            parts.push("Shift".to_owned());
        }
        parts.push(format_hotkey_virtual_key(self.virtual_key));
        parts.join("+")
    }
}

fn parse_hotkey_key_token(token: &str) -> Result<u16, PttBindingError> {
    if token == "Space" {
        return Ok(VK_SPACE);
    }
    if let Some(rest) = token.strip_prefix('F')
        && !rest.is_empty()
        && rest.bytes().all(|byte| byte.is_ascii_digit())
    {
        let number: u16 = rest.parse().map_err(|_| PttBindingError::Invalid)?;
        if (1..=24).contains(&number) {
            return Ok(VK_F1 + (number - 1));
        }
        return Err(PttBindingError::Invalid);
    }
    if token.len() == 1 {
        let byte = token.as_bytes()[0];
        if byte.is_ascii_uppercase() || byte.is_ascii_digit() {
            return Ok(u16::from(byte));
        }
    }
    Err(PttBindingError::Invalid)
}

fn format_hotkey_virtual_key(virtual_key: u16) -> String {
    if virtual_key == VK_SPACE {
        return "Space".to_owned();
    }
    if (VK_F1..=(VK_F1 + 23)).contains(&virtual_key) {
        return format!("F{}", (virtual_key - VK_F1) + 1);
    }
    if (b'A'..=b'Z').contains(&(virtual_key as u8)) || (b'0'..=b'9').contains(&(virtual_key as u8))
    {
        return String::from(virtual_key as u8 as char);
    }
    format!("0x{virtual_key:02X}")
}

impl Default for PttBinding {
    fn default() -> Self {
        let modifiers = PttModifiers::new(true, false, false, true);
        Self::new(modifiers, VK_SPACE).unwrap_or(Self {
            modifiers,
            virtual_key: VK_SPACE,
        })
    }
}

fn is_function_key_f1_to_f12(virtual_key: u16) -> bool {
    (VK_F1..=VK_F12).contains(&virtual_key)
}

fn is_modifier_only_key(virtual_key: u16) -> bool {
    matches!(
        virtual_key,
        VK_SHIFT
            | VK_CONTROL
            | VK_MENU
            | VK_LSHIFT
            | VK_RSHIFT
            | VK_LCONTROL
            | VK_RCONTROL
            | VK_LMENU
            | VK_RMENU
            | VK_LWIN
            | VK_RWIN
    )
}

fn validate_binding(modifiers: PttModifiers, virtual_key: u16) -> Result<(), PttBindingError> {
    if !(0x08..=0xFE).contains(&virtual_key) {
        return Err(PttBindingError::Invalid);
    }
    if is_modifier_only_key(virtual_key) {
        return Err(PttBindingError::ModifierOnly);
    }
    if is_function_key_f1_to_f12(virtual_key) {
        if virtual_key == VK_F4 && (modifiers.alt || !modifiers.any()) {
            return Err(PttBindingError::Reserved);
        }
        return Ok(());
    }
    if !modifiers.has_safe_modifier() {
        return Err(PttBindingError::Reserved);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModifierGroup {
    Ctrl,
    Alt,
    Win,
    Shift,
}

const TRACKED_MODIFIER_KEYS: [u16; 11] = [
    VK_SHIFT,
    VK_CONTROL,
    VK_MENU,
    VK_LSHIFT,
    VK_RSHIFT,
    VK_LCONTROL,
    VK_RCONTROL,
    VK_LMENU,
    VK_RMENU,
    VK_LWIN,
    VK_RWIN,
];

fn modifier_group(virtual_key: u16) -> Option<ModifierGroup> {
    match virtual_key {
        VK_SHIFT | VK_LSHIFT | VK_RSHIFT => Some(ModifierGroup::Shift),
        VK_CONTROL | VK_LCONTROL | VK_RCONTROL => Some(ModifierGroup::Ctrl),
        VK_MENU | VK_LMENU | VK_RMENU => Some(ModifierGroup::Alt),
        VK_LWIN | VK_RWIN => Some(ModifierGroup::Win),
        _ => None,
    }
}

fn tracked_modifier_index(virtual_key: u16) -> Option<usize> {
    TRACKED_MODIFIER_KEYS
        .iter()
        .position(|key| *key == virtual_key)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ModifierPresses {
    keys: [bool; TRACKED_MODIFIER_KEYS.len()],
}

impl Default for ModifierPresses {
    fn default() -> Self {
        Self {
            keys: [false; TRACKED_MODIFIER_KEYS.len()],
        }
    }
}

impl ModifierPresses {
    fn set(&mut self, virtual_key: u16, down: bool) -> bool {
        match tracked_modifier_index(virtual_key) {
            Some(index) => {
                self.keys[index] = down;
                true
            }
            None => false,
        }
    }

    fn snapshot(self) -> PttModifiers {
        let mut modifiers = PttModifiers::NONE;
        for (index, key) in TRACKED_MODIFIER_KEYS.iter().enumerate() {
            if !self.keys[index] {
                continue;
            }
            match modifier_group(*key) {
                Some(ModifierGroup::Ctrl) => modifiers.ctrl = true,
                Some(ModifierGroup::Alt) => modifiers.alt = true,
                Some(ModifierGroup::Win) => modifiers.win = true,
                Some(ModifierGroup::Shift) => modifiers.shift = true,
                None => {}
            }
        }
        modifiers
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttKeyEvent {
    KeyDown,
    KeyUp,
}

pub(crate) struct PttHookTracker {
    binding: PttBinding,
    modifiers: ModifierPresses,
    active: bool,
}

impl PttHookTracker {
    pub(crate) fn new(binding: PttBinding) -> Self {
        Self {
            binding,
            modifiers: ModifierPresses::default(),
            active: false,
        }
    }

    pub(crate) fn on_key_event(&mut self, virtual_key: u16, down: bool) -> Option<PttKeyEvent> {
        if let Some(group) = modifier_group(virtual_key) {
            if !self.modifiers.set(virtual_key, down) || down || !self.active {
                return None;
            }
            if self.binding.modifiers.requires(group) {
                self.active = false;
                return Some(PttKeyEvent::KeyUp);
            }
            return None;
        }
        if virtual_key != self.binding.virtual_key {
            return None;
        }
        if down {
            if self.active {
                return None;
            }
            if self.modifiers.snapshot() == self.binding.modifiers {
                self.active = true;
                return Some(PttKeyEvent::KeyDown);
            }
            return None;
        }
        if self.active {
            self.active = false;
            return Some(PttKeyEvent::KeyUp);
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttAction {
    Start { triggered_at_ms: u64 },
    Stop { triggered_at_ms: u64 },
    IgnoredRepeat,
    SuppressedEditing,
    SuppressedDisabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HookStatus {
    Active,
    Failed { code: u32 },
    Stopped,
}

pub(crate) struct PttHotkeyController {
    binding: PttBinding,
    held: bool,
    web_editing_focused: bool,
    last_typing_heartbeat_ms: Option<u64>,
    disabled: bool,
    hook_status: HookStatus,
}

impl PttHotkeyController {
    pub(crate) fn new(binding: PttBinding) -> Self {
        let mut controller = Self {
            binding,
            held: false,
            web_editing_focused: false,
            last_typing_heartbeat_ms: None,
            disabled: false,
            hook_status: HookStatus::Active,
        };
        controller.apply_typing_state(false, None);
        controller
    }

    pub(crate) fn binding(&self) -> PttBinding {
        self.binding
    }

    pub(crate) fn set_binding(&mut self, binding: PttBinding, now_ms: u64) -> Option<PttAction> {
        if self.binding == binding {
            return None;
        }
        self.binding = binding;
        self.release_if_held(now_ms)
    }

    fn apply_typing_state(&mut self, editing_focused: bool, heartbeat_at_ms: Option<u64>) {
        self.set_web_editing_focused(editing_focused);
        if let Some(heartbeat_at_ms) = heartbeat_at_ms {
            self.record_typing_heartbeat(heartbeat_at_ms);
        }
    }

    pub(crate) fn set_web_editing_focused(&mut self, focused: bool) {
        self.web_editing_focused = focused;
    }

    pub(crate) fn record_typing_heartbeat(&mut self, now_ms: u64) {
        self.last_typing_heartbeat_ms = Some(now_ms);
    }

    pub(crate) fn set_hook_status(&mut self, status: HookStatus, now_ms: u64) -> Option<PttAction> {
        self.hook_status = status;
        if matches!(status, HookStatus::Active) {
            None
        } else {
            self.release_if_held(now_ms)
        }
    }

    pub(crate) fn handle_key_event(
        &mut self,
        event: PttKeyEvent,
        now_ms: u64,
    ) -> Option<PttAction> {
        match event {
            PttKeyEvent::KeyDown => self.handle_key_down(now_ms),
            PttKeyEvent::KeyUp => self.release_if_held(now_ms),
        }
    }

    fn handle_key_down(&mut self, now_ms: u64) -> Option<PttAction> {
        if self.disabled || !matches!(self.hook_status, HookStatus::Active) {
            return Some(PttAction::SuppressedDisabled);
        }
        if self.held {
            return Some(PttAction::IgnoredRepeat);
        }
        if self.suppression_active(now_ms) {
            return Some(PttAction::SuppressedEditing);
        }
        self.held = true;
        Some(PttAction::Start {
            triggered_at_ms: now_ms,
        })
    }

    fn suppression_active(&self, now_ms: u64) -> bool {
        self.web_editing_focused
            || self
                .last_typing_heartbeat_ms
                .is_some_and(|last| now_ms.saturating_sub(last) < TYPING_COOLDOWN_MS)
    }

    pub(crate) fn release_if_held(&mut self, now_ms: u64) -> Option<PttAction> {
        if !self.held {
            return None;
        }
        self.held = false;
        Some(PttAction::Stop {
            triggered_at_ms: now_ms,
        })
    }

    pub(crate) fn disable(&mut self, now_ms: u64) -> Option<PttAction> {
        self.disabled = true;
        self.release_if_held(now_ms)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttControlFrame {
    PttStart {
        triggered_at_ms: u64,
    },
    PttStop {
        triggered_at_ms: u64,
    },
    TypingState {
        web_editing_focused: bool,
        heartbeat_at_ms: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttFrameRejection {
    FrameSize,
    MissingTerminator,
    EmbeddedLf,
    Bom,
    ControlCharacter,
    InvalidUtf8,
    InvalidJson,
    WrongShape,
    SchemaMismatch,
    ProtocolVersionUnsupported,
    FrameTypeUnsupported,
    FieldInvalid,
}

impl PttControlFrame {
    pub(crate) fn from_action(action: PttAction) -> Option<Self> {
        match action {
            PttAction::Start { triggered_at_ms } => Some(Self::PttStart { triggered_at_ms }),
            PttAction::Stop { triggered_at_ms } => Some(Self::PttStop { triggered_at_ms }),
            PttAction::IgnoredRepeat
            | PttAction::SuppressedEditing
            | PttAction::SuppressedDisabled => None,
        }
    }

    pub(crate) fn encode(&self) -> Result<Vec<u8>, PttFrameRejection> {
        let frame = match *self {
            Self::PttStart { triggered_at_ms } => format!(
                "{{\"schema\":\"{PTT_CONTROL_FRAME_SCHEMA}\",\"protocolVersion\":{PTT_CONTROL_PROTOCOL_VERSION},\"type\":\"ptt_start\",\"triggeredAtMs\":{triggered_at_ms}}}\n"
            ),
            Self::PttStop { triggered_at_ms } => format!(
                "{{\"schema\":\"{PTT_CONTROL_FRAME_SCHEMA}\",\"protocolVersion\":{PTT_CONTROL_PROTOCOL_VERSION},\"type\":\"ptt_stop\",\"triggeredAtMs\":{triggered_at_ms}}}\n"
            ),
            Self::TypingState {
                web_editing_focused,
                heartbeat_at_ms,
            } => format!(
                "{{\"schema\":\"{PTT_CONTROL_FRAME_SCHEMA}\",\"protocolVersion\":{PTT_CONTROL_PROTOCOL_VERSION},\"type\":\"typing_state\",\"webEditingFocused\":{web_editing_focused},\"heartbeatAtMs\":{heartbeat_at_ms}}}\n"
            ),
        }
        .into_bytes();
        if frame.len() > MAX_PTT_FRAME_BYTES {
            return Err(PttFrameRejection::FrameSize);
        }
        validate_ptt_control_frame(&frame)?;
        Ok(frame)
    }
}

pub(crate) fn validate_ptt_control_frame(
    frame: &[u8],
) -> Result<PttControlFrame, PttFrameRejection> {
    if frame.len() < 3 || frame.len() > MAX_PTT_FRAME_BYTES {
        return Err(PttFrameRejection::FrameSize);
    }
    if frame[frame.len() - 1] != b'\n' {
        return Err(PttFrameRejection::MissingTerminator);
    }
    let body = &frame[..frame.len() - 1];
    if body.contains(&b'\n') {
        return Err(PttFrameRejection::EmbeddedLf);
    }
    if frame.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(PttFrameRejection::Bom);
    }
    if body.iter().any(|byte| *byte == 0 || *byte == b'\r') {
        return Err(PttFrameRejection::ControlCharacter);
    }
    let text = std::str::from_utf8(body).map_err(|_| PttFrameRejection::InvalidUtf8)?;
    let document: Value = serde_json::from_str(text).map_err(|_| PttFrameRejection::InvalidJson)?;
    if !document.is_object() {
        return Err(PttFrameRejection::WrongShape);
    }
    let mut deserializer = serde_json::Deserializer::from_str(text);
    let entries = deserializer
        .deserialize_map(OrderedEntriesVisitor)
        .map_err(|_| PttFrameRejection::InvalidJson)?;
    deserializer
        .end()
        .map_err(|_| PttFrameRejection::InvalidJson)?;
    let [schema_entry, version_entry, type_entry, tail @ ..] = entries.as_slice() else {
        return Err(PttFrameRejection::WrongShape);
    };
    if schema_entry.0 != "schema" {
        return Err(PttFrameRejection::WrongShape);
    }
    if schema_entry.1.as_str() != Some(PTT_CONTROL_FRAME_SCHEMA) {
        return Err(PttFrameRejection::SchemaMismatch);
    }
    if version_entry.0 != "protocolVersion" || type_entry.0 != "type" {
        return Err(PttFrameRejection::WrongShape);
    }
    if version_entry.1.as_i64() != Some(i64::from(PTT_CONTROL_PROTOCOL_VERSION)) {
        return Err(PttFrameRejection::ProtocolVersionUnsupported);
    }
    let Some(frame_type) = type_entry.1.as_str() else {
        return Err(PttFrameRejection::WrongShape);
    };
    match frame_type {
        "ptt_start" | "ptt_stop" => {
            let [triggered_entry] = tail else {
                return Err(PttFrameRejection::WrongShape);
            };
            if triggered_entry.0 != "triggeredAtMs" {
                return Err(PttFrameRejection::WrongShape);
            }
            let Some(triggered_at_ms) = triggered_entry.1.as_u64() else {
                return Err(PttFrameRejection::FieldInvalid);
            };
            if frame_type == "ptt_start" {
                Ok(PttControlFrame::PttStart { triggered_at_ms })
            } else {
                Ok(PttControlFrame::PttStop { triggered_at_ms })
            }
        }
        "typing_state" => {
            let [focused_entry, heartbeat_entry] = tail else {
                return Err(PttFrameRejection::WrongShape);
            };
            if focused_entry.0 != "webEditingFocused" || heartbeat_entry.0 != "heartbeatAtMs" {
                return Err(PttFrameRejection::WrongShape);
            }
            let Some(web_editing_focused) = focused_entry.1.as_bool() else {
                return Err(PttFrameRejection::FieldInvalid);
            };
            let Some(heartbeat_at_ms) = heartbeat_entry.1.as_u64() else {
                return Err(PttFrameRejection::FieldInvalid);
            };
            Ok(PttControlFrame::TypingState {
                web_editing_focused,
                heartbeat_at_ms,
            })
        }
        _ => Err(PttFrameRejection::FrameTypeUnsupported),
    }
}

struct OrderedEntriesVisitor;

impl<'de> Visitor<'de> for OrderedEntriesVisitor {
    type Value = Vec<(String, Value)>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a PTT control frame object")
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

pub(crate) fn is_valid_ptt_control_pipe_path(value: &str) -> bool {
    let Some(entropy) = value.strip_prefix(PTT_CONTROL_PIPE_PREFIX) else {
        return false;
    };
    (16..=64).contains(&entropy.len())
        && entropy
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PttControlTarget {
    pub(crate) pipe_path: String,
    pub(crate) expected_host_pid: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttDeliveryOutcome {
    Delivered,
    Unconfigured,
    InvalidPipePath,
    ServerOwnerMismatch,
    ServerPidMismatch,
    ConnectFailed,
    ConnectBusyTimeout,
    WriteFailed,
}

impl PttDeliveryOutcome {
    fn status(self) -> &'static str {
        match self {
            Self::Delivered => "delivered",
            Self::Unconfigured
            | Self::InvalidPipePath
            | Self::ServerOwnerMismatch
            | Self::ServerPidMismatch => "refused",
            Self::ConnectFailed | Self::ConnectBusyTimeout | Self::WriteFailed => "failed",
        }
    }

    fn reason(self) -> &'static str {
        match self {
            Self::Delivered => "ok",
            Self::Unconfigured => "pipe_not_configured",
            Self::InvalidPipePath => "invalid_pipe_path",
            Self::ServerOwnerMismatch => "server_owner_mismatch",
            Self::ServerPidMismatch => "server_pid_mismatch",
            Self::ConnectFailed => "connect_failed",
            Self::ConnectBusyTimeout => "connect_busy_timeout",
            Self::WriteFailed => "write_failed",
        }
    }
}

fn log_ptt_event(event: &'static str, status: &'static str, reason: &'static str) {
    eprintln!("{{\"event\":\"{event}\",\"status\":\"{status}\",\"reason\":\"{reason}\"}}");
}

fn log_ptt_delivery(outcome: PttDeliveryOutcome) {
    if outcome == PttDeliveryOutcome::Delivered {
        return;
    }
    log_ptt_event("ptt_control_delivery", outcome.status(), outcome.reason());
}

#[cfg(windows)]
mod pipe_delivery {
    use std::ptr::null_mut;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{
        ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_BUSY, ERROR_PIPE_NOT_CONNECTED, GetLastError,
        HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING, WriteFile,
    };
    use windows_sys::Win32::System::Pipes::WaitNamedPipeW;

    use super::{PttControlTarget, PttDeliveryOutcome, is_valid_ptt_control_pipe_path};
    use crate::raii::OwnedHandle;

    const CONNECT_TIMEOUT: Duration = Duration::from_millis(250);

    pub(crate) struct PipeConnection {
        handle: Option<OwnedHandle>,
    }

    impl PipeConnection {
        pub(crate) fn new() -> Self {
            Self { handle: None }
        }

        pub(crate) fn deliver(
            &mut self,
            target: &PttControlTarget,
            frame: &[u8],
        ) -> PttDeliveryOutcome {
            if !is_valid_ptt_control_pipe_path(&target.pipe_path) {
                return PttDeliveryOutcome::InvalidPipePath;
            }
            for attempt in 0..2 {
                if let Err(outcome) = self.ensure_connected(target) {
                    self.handle = None;
                    return outcome;
                }
                let Some(raw) = self.handle.as_ref().map(OwnedHandle::raw) else {
                    self.handle = None;
                    return PttDeliveryOutcome::ConnectFailed;
                };
                match write_all(raw, frame) {
                    Ok(()) => return PttDeliveryOutcome::Delivered,
                    Err(error) => {
                        self.handle = None;
                        if attempt == 0 && is_transient_disconnect(error) {
                            continue;
                        }
                        return PttDeliveryOutcome::WriteFailed;
                    }
                }
            }
            PttDeliveryOutcome::WriteFailed
        }

        fn ensure_connected(
            &mut self,
            target: &PttControlTarget,
        ) -> Result<(), PttDeliveryOutcome> {
            if self.handle.is_some() {
                return Ok(());
            }
            let handle = connect_pipe(&target.pipe_path)?;
            if !crate::handoff::verify_pipe_server_owner_is_current_user(handle.raw()) {
                return Err(PttDeliveryOutcome::ServerOwnerMismatch);
            }
            if let Some(expected_host_pid) = target.expected_host_pid
                && !crate::handoff::verify_pipe_server_is_child(handle.raw(), expected_host_pid)
            {
                return Err(PttDeliveryOutcome::ServerPidMismatch);
            }
            self.handle = Some(handle);
            Ok(())
        }
    }

    fn connect_pipe(pipe_path: &str) -> Result<OwnedHandle, PttDeliveryOutcome> {
        let wide: Vec<u16> = pipe_path.encode_utf16().chain(std::iter::once(0)).collect();
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        loop {
            // SAFETY: CreateFileW receives a NUL-terminated pipe path and returns a checked handle before it is wrapped in OwnedHandle.
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    FILE_GENERIC_READ | FILE_GENERIC_WRITE,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    null_mut(),
                    OPEN_EXISTING,
                    0,
                    null_mut(),
                )
            };
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                return Ok(OwnedHandle::new(handle));
            }
            // SAFETY: GetLastError reads the calling thread's error immediately after CreateFileW failed.
            let error = unsafe { GetLastError() };
            if error != ERROR_PIPE_BUSY {
                return Err(PttDeliveryOutcome::ConnectFailed);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(PttDeliveryOutcome::ConnectBusyTimeout);
            }
            let wait_ms = u32::try_from(deadline.saturating_duration_since(now).as_millis())
                .unwrap_or(u32::MAX);
            if wait_ms == 0 {
                return Err(PttDeliveryOutcome::ConnectBusyTimeout);
            }
            // SAFETY: WaitNamedPipeW receives a NUL-terminated pipe path and a bounded millisecond timeout.
            if unsafe { WaitNamedPipeW(wide.as_ptr(), wait_ms) } == 0 {
                return Err(PttDeliveryOutcome::ConnectBusyTimeout);
            }
        }
    }

    fn write_all(handle: HANDLE, frame: &[u8]) -> Result<(), u32> {
        let mut offset = 0_usize;
        while offset < frame.len() {
            let remaining = u32::try_from(frame.len() - offset).map_err(|_| 0_u32)?;
            let mut written = 0_u32;
            // SAFETY: WriteFile uses the open pipe handle, a bounded frame slice, and a valid written output pointer.
            let ok = unsafe {
                WriteFile(
                    handle,
                    frame[offset..].as_ptr(),
                    remaining,
                    &mut written,
                    null_mut(),
                )
            };
            if ok == 0 {
                // SAFETY: GetLastError reads the calling thread's error immediately after WriteFile failed.
                return Err(unsafe { GetLastError() });
            }
            if written == 0 {
                return Err(0);
            }
            let written = usize::try_from(written).map_err(|_| 0_u32)?;
            offset += written;
        }
        Ok(())
    }

    fn is_transient_disconnect(error: u32) -> bool {
        error == ERROR_BROKEN_PIPE || error == ERROR_NO_DATA || error == ERROR_PIPE_NOT_CONNECTED
    }
}

#[cfg(not(windows))]
mod pipe_delivery {
    use super::{PttControlTarget, PttDeliveryOutcome, is_valid_ptt_control_pipe_path};

    pub(crate) struct PipeConnection;

    impl PipeConnection {
        pub(crate) fn new() -> Self {
            Self
        }

        pub(crate) fn deliver(
            &mut self,
            target: &PttControlTarget,
            _frame: &[u8],
        ) -> PttDeliveryOutcome {
            if is_valid_ptt_control_pipe_path(&target.pipe_path) {
                PttDeliveryOutcome::ConnectFailed
            } else {
                PttDeliveryOutcome::InvalidPipePath
            }
        }
    }
}

enum PttControlMessage {
    Frame(Vec<u8>),
    Shutdown,
}

pub(crate) struct PttControlSender {
    sender: SyncSender<PttControlMessage>,
    shutdown: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl PttControlSender {
    pub(crate) fn new(target: Option<PttControlTarget>) -> Self {
        let (sender, receiver) = sync_channel(PTT_CONTROL_QUEUE_CAPACITY);
        let shutdown = Arc::new(AtomicBool::new(false));
        let worker_shutdown = Arc::clone(&shutdown);
        let spawned = thread::Builder::new()
            .name("ptt-control-delivery".to_owned())
            .spawn(move || run_delivery_worker(receiver, target, worker_shutdown));
        let worker = match spawned {
            Ok(handle) => Some(handle),
            Err(_) => {
                log_ptt_event("ptt_control_worker", "unavailable", "thread_spawn_failed");
                None
            }
        };
        Self {
            sender,
            shutdown,
            worker: Mutex::new(worker),
        }
    }

    pub(crate) fn send_bytes(&self, bytes: Vec<u8>) {
        if self.shutdown.load(Ordering::Acquire) {
            return;
        }
        let _ = self.sender.try_send(PttControlMessage::Frame(bytes));
    }

    pub(crate) fn shutdown(&self) {
        self.shutdown.store(true, Ordering::Release);
        let _ = self.sender.try_send(PttControlMessage::Shutdown);
        if let Ok(mut worker) = self.worker.lock()
            && let Some(handle) = worker.take()
        {
            let _ = handle.join();
        }
    }
}

impl Drop for PttControlSender {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn run_delivery_worker(
    receiver: Receiver<PttControlMessage>,
    target: Option<PttControlTarget>,
    shutdown: Arc<AtomicBool>,
) {
    let mut connection = pipe_delivery::PipeConnection::new();
    loop {
        if shutdown.load(Ordering::Acquire) {
            break;
        }
        let message = match receiver.recv() {
            Ok(message) => message,
            Err(_) => break,
        };
        match message {
            PttControlMessage::Shutdown => break,
            PttControlMessage::Frame(bytes) => {
                if shutdown.load(Ordering::Acquire) {
                    break;
                }
                let outcome = match target.as_ref() {
                    Some(target) => connection.deliver(target, &bytes),
                    None => PttDeliveryOutcome::Unconfigured,
                };
                log_ptt_delivery(outcome);
            }
        }
    }
}

#[cfg(windows)]
mod keyboard_hook {
    use std::ptr;
    use std::sync::{Arc, Mutex};

    use windows_sys::Win32::Foundation::{GetLastError, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HHOOK, KBDLLHOOKSTRUCT, SetWindowsHookExW, UnhookWindowsHookEx,
        WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    use super::{PttBinding, PttHookTracker, PttKeyEvent};

    type HookSink = Arc<dyn Fn(PttKeyEvent) + Send + Sync>;

    struct HookRegistration {
        tracker: PttHookTracker,
        sink: HookSink,
    }

    static HOOK_REGISTRATION: Mutex<Option<HookRegistration>> = Mutex::new(None);

    pub(crate) struct HookGuard {
        handle: HHOOK,
    }

    // SAFETY: HookGuard uniquely owns one Win32 hook handle; moving the guard between threads cannot duplicate ownership, and Drop unhooks it exactly once.
    unsafe impl Send for HookGuard {}

    impl Drop for HookGuard {
        fn drop(&mut self) {
            if let Ok(mut slot) = HOOK_REGISTRATION.lock() {
                *slot = None;
            }
            // SAFETY: HookGuard exclusively owns this non-null Win32 hook handle and unhooks it exactly once.
            unsafe {
                let _ = UnhookWindowsHookEx(self.handle);
            }
        }
    }

    pub(crate) fn install_keyboard_hook(
        binding: PttBinding,
        sink: impl Fn(PttKeyEvent) + Send + Sync + 'static,
    ) -> Result<HookGuard, u32> {
        let mut registration = HOOK_REGISTRATION.lock().map_err(|_| 0_u32)?;
        if registration.is_some() {
            return Err(windows_sys::Win32::Foundation::ERROR_ALREADY_EXISTS);
        }
        *registration = Some(HookRegistration {
            tracker: PttHookTracker::new(binding),
            sink: Arc::new(sink),
        });
        // SAFETY: SetWindowsHookExW registers the in-process low-level keyboard hook procedure with a null module handle, which is accepted for a current-process WH_KEYBOARD_LL hook.
        let handle = unsafe {
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook_proc), ptr::null_mut(), 0)
        };
        if handle.is_null() {
            // SAFETY: GetLastError reads the calling thread's error immediately after SetWindowsHookExW failed.
            let code = unsafe { GetLastError() };
            *registration = None;
            return Err(code);
        }
        Ok(HookGuard { handle })
    }

    pub(crate) fn update_keyboard_hook_binding(binding: PttBinding) {
        if let Ok(mut registration) = HOOK_REGISTRATION.lock()
            && let Some(active) = registration.as_mut()
        {
            active.tracker = PttHookTracker::new(binding);
        }
    }

    unsafe extern "system" fn keyboard_hook_proc(
        code: i32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let down = if code >= 0 && lparam != 0 {
            u32::try_from(wparam)
                .ok()
                .and_then(|message| match message {
                    WM_KEYDOWN | WM_SYSKEYDOWN => Some(true),
                    WM_KEYUP | WM_SYSKEYUP => Some(false),
                    _ => None,
                })
        } else {
            None
        };
        if let Some(down) = down {
            // SAFETY: For a non-negative hook code the OS supplies lparam as a valid pointer to KBDLLHOOKSTRUCT for the duration of this callback.
            let keyboard = unsafe {
                &*ptr::with_exposed_provenance::<KBDLLHOOKSTRUCT>(lparam.cast_unsigned())
            };
            let emission = u16::try_from(keyboard.vkCode).ok().and_then(|virtual_key| {
                let mut registration = HOOK_REGISTRATION.lock().ok()?;
                let active = registration.as_mut()?;
                active
                    .tracker
                    .on_key_event(virtual_key, down)
                    .map(|event| (Arc::clone(&active.sink), event))
            });
            if let Some((sink, event)) = emission {
                sink(event);
            }
        }
        // SAFETY: CallNextHookEx receives a null hook handle and the original callback code and arguments to continue the hook chain.
        unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
    }
}

#[cfg(windows)]
pub(crate) use keyboard_hook::{HookGuard, install_keyboard_hook, update_keyboard_hook_binding};

#[cfg(not(windows))]
pub(crate) struct HookGuard;

#[cfg(not(windows))]
pub(crate) fn install_keyboard_hook(
    _binding: PttBinding,
    _sink: impl Fn(PttKeyEvent) + Send + Sync + 'static,
) -> Result<HookGuard, u32> {
    Err(0)
}

#[cfg(not(windows))]
pub(crate) fn update_keyboard_hook_binding(_binding: PttBinding) {}

#[cfg(test)]
mod tests {
    use super::{
        HookStatus, MAX_PTT_FRAME_BYTES, PTT_CONTROL_FRAME_SCHEMA, PTT_CONTROL_PIPE_ENV,
        PTT_CONTROL_PIPE_PREFIX, PTT_CONTROL_QUEUE_CAPACITY, PttAction, PttBinding,
        PttBindingError, PttControlFrame, PttControlSender, PttControlTarget, PttFrameRejection,
        PttHookTracker, PttHotkeyController, PttKeyEvent, PttModifiers, TYPING_COOLDOWN_MS, VK_F1,
        VK_F4, VK_F12, VK_SPACE, is_valid_ptt_control_pipe_path, validate_ptt_control_frame,
    };

    struct MockHookBackend {
        controller: PttHotkeyController,
    }

    impl MockHookBackend {
        fn new() -> Self {
            Self {
                controller: PttHotkeyController::new(PttBinding::default()),
            }
        }

        fn key_down(&mut self, now_ms: u64) -> Option<PttAction> {
            self.controller
                .handle_key_event(PttKeyEvent::KeyDown, now_ms)
        }

        fn key_up(&mut self, now_ms: u64) -> Option<PttAction> {
            self.controller.handle_key_event(PttKeyEvent::KeyUp, now_ms)
        }

        fn fails(&mut self, code: u32, now_ms: u64) -> Option<PttAction> {
            self.controller
                .set_hook_status(HookStatus::Failed { code }, now_ms)
        }
    }

    #[test]
    fn default_binding_is_ctrl_shift_space_and_holdable_matrix_matches_airi_rules() {
        let binding = PttBinding::default();
        assert_eq!(
            binding.modifiers(),
            PttModifiers::new(true, false, false, true)
        );
        assert_eq!(binding.virtual_key(), VK_SPACE);
        assert_eq!(
            PttBinding::new(PttModifiers::new(true, false, false, true), VK_SPACE),
            Ok(binding)
        );

        let allowed = [
            (PttModifiers::new(true, false, false, false), 0x41),
            (PttModifiers::new(false, true, false, false), 0x57),
            (PttModifiers::new(false, false, true, false), 0x44),
            (PttModifiers::new(true, true, false, true), 0x0D),
            (PttModifiers::new(true, false, false, false), 0x09),
            (PttModifiers::new(true, false, false, false), 0x1B),
            (PttModifiers::new(true, false, false, false), VK_F4),
        ];
        for (modifiers, virtual_key) in allowed {
            assert!(
                PttBinding::new(modifiers, virtual_key).is_ok(),
                "allowed binding modifiers={modifiers:?} key=0x{virtual_key:02X} must be accepted"
            );
        }

        for virtual_key in VK_F1..=VK_F12 {
            if virtual_key == VK_F4 {
                assert_eq!(
                    PttBinding::new(PttModifiers::NONE, virtual_key).unwrap_err(),
                    PttBindingError::Reserved
                );
                assert_eq!(
                    PttBinding::new(PttModifiers::new(false, true, false, false), virtual_key)
                        .unwrap_err(),
                    PttBindingError::Reserved
                );
                continue;
            }
            assert!(
                PttBinding::new(PttModifiers::NONE, virtual_key).is_ok(),
                "standalone function key 0x{virtual_key:02X} must be accepted"
            );
        }

        for virtual_key in [
            0x00, 0x07, 0x1B, 0x0D, 0x20, 0x57, 0x41, 0x53, 0x44, 0x09, 0x5B, 0x5C, 0x73, 0x7C,
            0xFF,
        ] {
            assert!(
                PttBinding::new(PttModifiers::NONE, virtual_key).is_err(),
                "unmodified or invalid key 0x{virtual_key:02X} must be rejected"
            );
        }
        for virtual_key in [
            0x10, 0x11, 0x12, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C,
        ] {
            assert_eq!(
                PttBinding::new(PttModifiers::new(true, false, false, true), virtual_key)
                    .unwrap_err(),
                PttBindingError::ModifierOnly,
                "standalone modifier key 0x{virtual_key:02X} must be rejected"
            );
        }
        for virtual_key in [0x41, 0x44, 0x53, 0x57, VK_SPACE] {
            assert_eq!(
                PttBinding::new(PttModifiers::new(false, false, false, true), virtual_key)
                    .unwrap_err(),
                PttBindingError::Reserved,
                "shift-only typing key 0x{virtual_key:02X} must be rejected"
            );
        }
        assert_eq!(
            PttBinding::new(PttModifiers::NONE, 0).unwrap_err(),
            PttBindingError::Invalid
        );
        assert_eq!(
            PttBinding::new(PttModifiers::NONE, 0x57).unwrap_err(),
            PttBindingError::Reserved
        );
        assert_eq!(
            PttBinding::new(PttModifiers::NONE, 0x57)
                .unwrap_err()
                .to_string(),
            "virtual key conflicts with a reserved game or system shortcut"
        );
    }

    #[test]
    fn hotkey_string_round_trips_and_rejects_invalid_or_reserved_combos() {
        let default = PttBinding::default();
        assert_eq!(default.format_string(), "Ctrl+Shift+Space");
        assert_eq!(
            PttBinding::parse_hotkey_string("Ctrl+Shift+Space"),
            Ok(default)
        );

        let alt_v = PttBinding::parse_hotkey_string("Alt+V").unwrap();
        assert_eq!(alt_v.format_string(), "Alt+V");
        let ctrl_f13 = PttBinding::parse_hotkey_string("Ctrl+F13").unwrap();
        assert_eq!(ctrl_f13.format_string(), "Ctrl+F13");
        assert!(PttBinding::parse_hotkey_string("F9").is_ok());

        for bad in [
            "",
            "A",
            "Space",
            "Shift+A",
            "Alt+F4",
            "F4",
            "F13",
            "Ctrl+Ctrl+A",
            "Ctrl+F25",
            "Ctrl+Unknown",
        ] {
            assert!(
                PttBinding::parse_hotkey_string(bad).is_err(),
                "invalid or reserved hotkey string {bad:?} must fail closed"
            );
        }

        let mut controller = PttHotkeyController::new(default);
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 100),
            Some(PttAction::Start {
                triggered_at_ms: 100
            })
        );
        assert_eq!(
            controller.set_binding(alt_v, 150),
            Some(PttAction::Stop {
                triggered_at_ms: 150
            })
        );
        assert_eq!(controller.binding(), alt_v);
        assert_eq!(controller.set_binding(alt_v, 160), None);
    }

    #[test]
    fn hook_tracker_fires_ctrl_shift_space_once_and_ignores_auto_repeat() {
        let mut tracker = PttHookTracker::new(PttBinding::default());
        assert_eq!(tracker.on_key_event(0xA2, true), None);
        assert_eq!(tracker.on_key_event(0xA0, true), None);
        assert_eq!(
            tracker.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(tracker.on_key_event(VK_SPACE, true), None);
        assert_eq!(tracker.on_key_event(0xA2, true), None);
        assert_eq!(
            tracker.on_key_event(VK_SPACE, false),
            Some(PttKeyEvent::KeyUp)
        );
        assert_eq!(tracker.on_key_event(VK_SPACE, false), None);
        assert_eq!(
            tracker.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(
            tracker.on_key_event(VK_SPACE, false),
            Some(PttKeyEvent::KeyUp)
        );
    }

    #[test]
    fn hook_tracker_releases_ptt_on_space_or_required_modifier_release() {
        let mut release_space = PttHookTracker::new(PttBinding::default());
        assert_eq!(release_space.on_key_event(0xA2, true), None);
        assert_eq!(release_space.on_key_event(0xA0, true), None);
        assert_eq!(
            release_space.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(
            release_space.on_key_event(VK_SPACE, false),
            Some(PttKeyEvent::KeyUp)
        );
        assert_eq!(release_space.on_key_event(0xA2, false), None);
        assert_eq!(release_space.on_key_event(0xA0, false), None);

        let mut release_ctrl = PttHookTracker::new(PttBinding::default());
        assert_eq!(release_ctrl.on_key_event(0xA2, true), None);
        assert_eq!(release_ctrl.on_key_event(0xA0, true), None);
        assert_eq!(
            release_ctrl.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(
            release_ctrl.on_key_event(0xA2, false),
            Some(PttKeyEvent::KeyUp)
        );
        assert_eq!(release_ctrl.on_key_event(VK_SPACE, false), None);
        assert_eq!(release_ctrl.on_key_event(0xA0, false), None);

        let mut release_shift = PttHookTracker::new(PttBinding::default());
        assert_eq!(release_shift.on_key_event(0xA2, true), None);
        assert_eq!(release_shift.on_key_event(0xA0, true), None);
        assert_eq!(
            release_shift.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(
            release_shift.on_key_event(0xA0, false),
            Some(PttKeyEvent::KeyUp)
        );
        assert_eq!(release_shift.on_key_event(VK_SPACE, false), None);
        assert_eq!(release_shift.on_key_event(0xA2, false), None);

        let mut right_side = PttHookTracker::new(PttBinding::default());
        assert_eq!(right_side.on_key_event(0xA3, true), None);
        assert_eq!(right_side.on_key_event(0xA1, true), None);
        assert_eq!(
            right_side.on_key_event(VK_SPACE, true),
            Some(PttKeyEvent::KeyDown)
        );
        assert_eq!(
            right_side.on_key_event(0xA3, false),
            Some(PttKeyEvent::KeyUp)
        );

        let mut extra_modifier = PttHookTracker::new(PttBinding::default());
        assert_eq!(extra_modifier.on_key_event(0xA2, true), None);
        assert_eq!(extra_modifier.on_key_event(0xA0, true), None);
        assert_eq!(extra_modifier.on_key_event(0xA4, true), None);
        assert_eq!(extra_modifier.on_key_event(VK_SPACE, true), None);

        let mut plain_space = PttHookTracker::new(PttBinding::default());
        assert_eq!(plain_space.on_key_event(VK_SPACE, true), None);
        assert_eq!(plain_space.on_key_event(VK_SPACE, false), None);
    }

    #[test]
    fn hook_tracker_function_keys_f1_to_f12_standalone_trigger_without_modifiers() {
        for virtual_key in VK_F1..=VK_F12 {
            if virtual_key == VK_F4 {
                continue;
            }
            let binding = PttBinding::new(PttModifiers::NONE, virtual_key)
                .expect("standalone function key binding");
            let mut tracker = PttHookTracker::new(binding);
            assert_eq!(
                tracker.on_key_event(virtual_key, true),
                Some(PttKeyEvent::KeyDown),
                "standalone function key 0x{virtual_key:02X} must fire KeyDown"
            );
            assert_eq!(
                tracker.on_key_event(virtual_key, true),
                None,
                "repeat for function key 0x{virtual_key:02X} must be ignored"
            );
            assert_eq!(
                tracker.on_key_event(virtual_key, false),
                Some(PttKeyEvent::KeyUp),
                "release for function key 0x{virtual_key:02X} must fire KeyUp"
            );
        }
        let f4 = PttBinding::new(PttModifiers::NONE, VK_F4);
        assert_eq!(f4.unwrap_err(), PttBindingError::Reserved);
    }

    #[test]
    fn shift_only_binding_is_rejected() {
        for virtual_key in [VK_SPACE, 0x41, 0x57, 0x0D, 0x09, 0x1B] {
            assert_eq!(
                PttBinding::new(PttModifiers::new(false, false, false, true), virtual_key)
                    .unwrap_err(),
                PttBindingError::Reserved,
                "shift-only key 0x{virtual_key:02X} must never be holdable"
            );
        }
    }

    #[test]
    fn press_repeat_release_emits_exactly_one_start_and_one_stop() {
        let mut backend = MockHookBackend::new();
        assert_eq!(
            backend.key_down(1_000),
            Some(PttAction::Start {
                triggered_at_ms: 1_000
            })
        );
        assert_eq!(backend.key_down(1_050), Some(PttAction::IgnoredRepeat));
        assert_eq!(backend.key_down(1_300), Some(PttAction::IgnoredRepeat));
        assert_eq!(
            backend.key_up(1_450),
            Some(PttAction::Stop {
                triggered_at_ms: 1_450
            })
        );
        assert_eq!(backend.key_up(1_500), None);
        assert_eq!(
            backend.key_down(1_600),
            Some(PttAction::Start {
                triggered_at_ms: 1_600
            })
        );
    }

    #[test]
    fn web_editing_focus_suppresses_new_keydown_but_not_held_release() {
        let mut controller = PttHotkeyController::new(PttBinding::default());
        controller.set_web_editing_focused(true);
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_000),
            Some(PttAction::SuppressedEditing)
        );
        assert_eq!(controller.handle_key_event(PttKeyEvent::KeyUp, 1_050), None);
        controller.set_web_editing_focused(false);
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_100),
            Some(PttAction::Start {
                triggered_at_ms: 1_100
            })
        );
        controller.set_web_editing_focused(true);
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_150),
            Some(PttAction::IgnoredRepeat)
        );
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyUp, 1_200),
            Some(PttAction::Stop {
                triggered_at_ms: 1_200
            })
        );
    }

    #[test]
    fn stale_typing_heartbeat_expires_after_cooldown_and_never_locks_out_ptt() {
        let mut controller = PttHotkeyController::new(PttBinding::default());
        controller.record_typing_heartbeat(1_000);
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_000),
            Some(PttAction::SuppressedEditing)
        );
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_399),
            Some(PttAction::SuppressedEditing)
        );
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_000 + TYPING_COOLDOWN_MS),
            Some(PttAction::Start {
                triggered_at_ms: 1_400
            })
        );
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyUp, 1_450),
            Some(PttAction::Stop {
                triggered_at_ms: 1_450
            })
        );
        let mut fresh = PttHotkeyController::new(PttBinding::default());
        assert_eq!(
            fresh.handle_key_event(PttKeyEvent::KeyDown, 10_000),
            Some(PttAction::Start {
                triggered_at_ms: 10_000
            })
        );
    }

    #[test]
    fn disable_and_hook_failure_while_held_always_emit_stop() {
        let mut controller = PttHotkeyController::new(PttBinding::default());
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_000),
            Some(PttAction::Start {
                triggered_at_ms: 1_000
            })
        );
        assert_eq!(
            controller.disable(1_100),
            Some(PttAction::Stop {
                triggered_at_ms: 1_100
            })
        );
        assert_eq!(
            controller.handle_key_event(PttKeyEvent::KeyDown, 1_200),
            Some(PttAction::SuppressedDisabled)
        );
        assert_eq!(controller.release_if_held(1_250), None);

        let mut backend = MockHookBackend::new();
        assert_eq!(
            backend.key_down(2_000),
            Some(PttAction::Start {
                triggered_at_ms: 2_000
            })
        );
        assert_eq!(
            backend.fails(5, 2_050),
            Some(PttAction::Stop {
                triggered_at_ms: 2_050
            })
        );
        assert_eq!(backend.key_down(2_100), Some(PttAction::SuppressedDisabled));

        let mut stopped = PttHotkeyController::new(PttBinding::default());
        assert_eq!(
            stopped.handle_key_event(PttKeyEvent::KeyDown, 3_000),
            Some(PttAction::Start {
                triggered_at_ms: 3_000
            })
        );
        assert_eq!(
            stopped.set_hook_status(HookStatus::Stopped, 3_050),
            Some(PttAction::Stop {
                triggered_at_ms: 3_050
            })
        );
        assert_eq!(
            stopped.handle_key_event(PttKeyEvent::KeyDown, 3_100),
            Some(PttAction::SuppressedDisabled)
        );
    }

    #[test]
    fn control_frames_round_trip_exact_wire_shapes() {
        let start = PttControlFrame::PttStart {
            triggered_at_ms: 1_500,
        };
        let start_bytes = start.encode().expect("start frame");
        assert_eq!(
            String::from_utf8(start_bytes.clone()).expect("utf8"),
            "{\"schema\":\"gamebuddy-desktop-ptt-control/v1\",\"protocolVersion\":1,\"type\":\"ptt_start\",\"triggeredAtMs\":1500}\n"
        );
        assert_eq!(validate_ptt_control_frame(&start_bytes), Ok(start));

        let stop = PttControlFrame::PttStop {
            triggered_at_ms: 1_650,
        };
        let stop_bytes = stop.encode().expect("stop frame");
        assert_eq!(
            String::from_utf8(stop_bytes.clone()).expect("utf8"),
            "{\"schema\":\"gamebuddy-desktop-ptt-control/v1\",\"protocolVersion\":1,\"type\":\"ptt_stop\",\"triggeredAtMs\":1650}\n"
        );
        assert_eq!(validate_ptt_control_frame(&stop_bytes), Ok(stop));

        let typing = PttControlFrame::TypingState {
            web_editing_focused: true,
            heartbeat_at_ms: 1_700,
        };
        let typing_bytes = typing.encode().expect("typing frame");
        assert_eq!(
            String::from_utf8(typing_bytes.clone()).expect("utf8"),
            "{\"schema\":\"gamebuddy-desktop-ptt-control/v1\",\"protocolVersion\":1,\"type\":\"typing_state\",\"webEditingFocused\":true,\"heartbeatAtMs\":1700}\n"
        );
        assert_eq!(validate_ptt_control_frame(&typing_bytes), Ok(typing));

        assert_eq!(
            PttControlFrame::from_action(PttAction::Start {
                triggered_at_ms: 1_500
            }),
            Some(start)
        );
        assert_eq!(
            PttControlFrame::from_action(PttAction::Stop {
                triggered_at_ms: 1_650
            }),
            Some(stop)
        );
        assert_eq!(PttControlFrame::from_action(PttAction::IgnoredRepeat), None);
        assert_eq!(
            PttControlFrame::from_action(PttAction::SuppressedEditing),
            None
        );
        assert_eq!(
            PttControlFrame::from_action(PttAction::SuppressedDisabled),
            None
        );
        assert_eq!(PTT_CONTROL_FRAME_SCHEMA, "gamebuddy-desktop-ptt-control/v1");
    }

    #[test]
    fn control_frame_rejects_renewal_unknown_keys_and_malformed_wire() {
        let renewal = b"{\"schema\":\"gamebuddy-desktop-bootstrap-renewal/v1\",\"protocolVersion\":1,\"requestId\":\"renew-0123456789abcdef\"}\n";
        assert_eq!(
            validate_ptt_control_frame(renewal),
            Err(PttFrameRejection::SchemaMismatch)
        );

        let valid = PttControlFrame::PttStart {
            triggered_at_ms: 1_000,
        }
        .encode()
        .expect("valid start");
        let valid_text = String::from_utf8(valid.clone()).expect("utf8");

        let extra = format!(
            "{}\n",
            valid_text.trim_end().replacen("}", ",\"unknown\":true}", 1)
        );
        assert_eq!(
            validate_ptt_control_frame(extra.as_bytes()),
            Err(PttFrameRejection::WrongShape)
        );

        let reordered = valid_text.replace(
            "\"protocolVersion\":1,\"type\":\"ptt_start\"",
            "\"type\":\"ptt_start\",\"protocolVersion\":1",
        );
        assert_eq!(
            validate_ptt_control_frame(reordered.as_bytes()),
            Err(PttFrameRejection::WrongShape)
        );

        let wrong_version = valid_text.replace("\"protocolVersion\":1", "\"protocolVersion\":2");
        assert_eq!(
            validate_ptt_control_frame(wrong_version.as_bytes()),
            Err(PttFrameRejection::ProtocolVersionUnsupported)
        );

        let unknown_type = valid_text.replace("\"type\":\"ptt_start\"", "\"type\":\"ptt_resume\"");
        assert_eq!(
            validate_ptt_control_frame(unknown_type.as_bytes()),
            Err(PttFrameRejection::FrameTypeUnsupported)
        );

        let bad_field = valid_text.replace("\"triggeredAtMs\":1000", "\"triggeredAtMs\":-1");
        assert_eq!(
            validate_ptt_control_frame(bad_field.as_bytes()),
            Err(PttFrameRejection::FieldInvalid)
        );

        let crlf = valid_text.replace('\n', "\r\n");
        assert_eq!(
            validate_ptt_control_frame(crlf.as_bytes()),
            Err(PttFrameRejection::ControlCharacter)
        );

        let mut nul = valid.clone();
        nul.insert(1, 0);
        assert_eq!(
            validate_ptt_control_frame(&nul),
            Err(PttFrameRejection::ControlCharacter)
        );

        let mut embedded_lf = valid.clone();
        embedded_lf.insert(1, b'\n');
        assert_eq!(
            validate_ptt_control_frame(&embedded_lf),
            Err(PttFrameRejection::EmbeddedLf)
        );

        let mut no_terminator = valid.clone();
        no_terminator.pop();
        assert_eq!(
            validate_ptt_control_frame(&no_terminator),
            Err(PttFrameRejection::MissingTerminator)
        );

        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(&valid);
        assert_eq!(
            validate_ptt_control_frame(&bom),
            Err(PttFrameRejection::Bom)
        );

        let mut invalid_utf8 = valid.clone();
        invalid_utf8.insert(1, 0xFF);
        assert_eq!(
            validate_ptt_control_frame(&invalid_utf8),
            Err(PttFrameRejection::InvalidUtf8)
        );

        assert_eq!(
            validate_ptt_control_frame(b"{\"schema\":\n"),
            Err(PttFrameRejection::InvalidJson)
        );
        assert_eq!(
            validate_ptt_control_frame(b"not json\n"),
            Err(PttFrameRejection::InvalidJson)
        );
        assert_eq!(
            validate_ptt_control_frame(b"[]\n"),
            Err(PttFrameRejection::WrongShape)
        );
        assert_eq!(
            validate_ptt_control_frame(b"[\"x\"]\n"),
            Err(PttFrameRejection::WrongShape)
        );
        let trailing = format!("{} trailing\n", valid_text.trim_end());
        assert_eq!(
            validate_ptt_control_frame(trailing.as_bytes()),
            Err(PttFrameRejection::InvalidJson)
        );

        let mut oversized = valid.clone();
        while oversized.len() <= MAX_PTT_FRAME_BYTES {
            oversized.insert(1, b' ');
        }
        assert_eq!(
            validate_ptt_control_frame(&oversized),
            Err(PttFrameRejection::FrameSize)
        );
        assert_eq!(
            validate_ptt_control_frame(b"\n"),
            Err(PttFrameRejection::FrameSize)
        );
    }

    #[test]
    fn ptt_control_pipe_path_requires_strict_prefix_and_lower_hex_entropy() {
        assert_eq!(PTT_CONTROL_PIPE_PREFIX, r"\\.\pipe\gamebuddy-ptt-");
        assert_eq!(PTT_CONTROL_PIPE_ENV, "GAMEBUDDY_DESKTOP_PTT_CONTROL_PIPE");
        let entropy_32 = "0123456789abcdef0123456789abcdef";
        assert!(is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}{entropy_32}"
        )));
        assert!(is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}{}",
            "a".repeat(16)
        )));
        assert!(is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}{}",
            "f".repeat(64)
        )));
        assert!(!is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}{}",
            "a".repeat(15)
        )));
        assert!(!is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}{}",
            "a".repeat(65)
        )));
        assert!(!is_valid_ptt_control_pipe_path(&format!(
            "{PTT_CONTROL_PIPE_PREFIX}0123456789ABCDEF0123456789ABCDEF"
        )));
        assert!(!is_valid_ptt_control_pipe_path(
            r"\\.\pipe\GameBuddy.Other.0123456789abcdef"
        ));
        assert!(!is_valid_ptt_control_pipe_path(
            r"\\server\pipe\gamebuddy-ptt-0123456789abcdef"
        ));
    }

    #[test]
    fn ptt_control_sender_enqueues_bounded_frames_without_blocking_and_shuts_down() {
        let started = std::time::Instant::now();
        let sender = PttControlSender::new(None);
        let frame = PttControlFrame::PttStart {
            triggered_at_ms: 1_500,
        }
        .encode()
        .expect("frame");
        for _ in 0..PTT_CONTROL_QUEUE_CAPACITY.saturating_mul(2) {
            sender.send_bytes(frame.clone());
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        sender.shutdown();
        sender.shutdown();
        let after_shutdown = std::time::Instant::now();
        sender.send_bytes(frame);
        assert!(after_shutdown.elapsed() < std::time::Duration::from_millis(100));
    }

    #[cfg(windows)]
    #[test]
    fn ptt_control_pipe_rejects_invalid_target_without_touching_windows_pipes() {
        let mut connection = super::pipe_delivery::PipeConnection::new();
        let target = PttControlTarget {
            pipe_path: r"\\.\pipe\gamebuddy-ptt-not-hex".to_owned(),
            expected_host_pid: Some(std::process::id()),
        };
        assert_eq!(
            connection.deliver(&target, b"{}"),
            super::PttDeliveryOutcome::InvalidPipePath
        );
    }

    #[cfg(windows)]
    #[test]
    fn ptt_control_sender_delivers_frames_over_windows_named_pipe_with_server_verification() {
        use std::sync::mpsc::channel;
        use std::time::Duration;

        let pipe_path = test_ptt_pipe_path();
        let start = PttControlFrame::PttStart {
            triggered_at_ms: 1_500,
        }
        .encode()
        .expect("start frame");
        let stop = PttControlFrame::PttStop {
            triggered_at_ms: 1_650,
        }
        .encode()
        .expect("stop frame");
        let expected = [start.clone(), stop.clone()].concat();
        let (ready_tx, ready_rx) = channel();
        let server_pipe_path = pipe_path.clone();
        let expected_len = expected.len();
        let server = std::thread::spawn(move || {
            serve_pipe_instance(
                &server_pipe_path,
                expected_len,
                &ready_tx,
                Duration::from_secs(2),
                Duration::from_secs(2),
            )
        });
        assert!(ready_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        let sender = PttControlSender::new(Some(PttControlTarget {
            pipe_path,
            expected_host_pid: Some(std::process::id()),
        }));
        sender.send_bytes(start);
        sender.send_bytes(stop);
        let (received, completed) = server.join().expect("pipe server join");
        assert!(completed, "server did not receive both frames");
        assert_eq!(received, expected);
        let mut lines = received.split_inclusive(|byte| *byte == b'\n');
        assert_eq!(
            validate_ptt_control_frame(lines.next().expect("first frame")),
            Ok(PttControlFrame::PttStart {
                triggered_at_ms: 1_500
            })
        );
        assert_eq!(
            validate_ptt_control_frame(lines.next().expect("second frame")),
            Ok(PttControlFrame::PttStop {
                triggered_at_ms: 1_650
            })
        );
        sender.shutdown();
    }

    #[cfg(windows)]
    #[test]
    fn ptt_control_sender_fails_closed_when_server_pid_does_not_match_expected_host() {
        use std::sync::mpsc::channel;
        use std::time::Duration;

        let pipe_path = test_ptt_pipe_path();
        let frame = PttControlFrame::PttStart {
            triggered_at_ms: 2_000,
        }
        .encode()
        .expect("frame");
        let (ready_tx, ready_rx) = channel();
        let server_pipe_path = pipe_path.clone();
        let server = std::thread::spawn(move || {
            serve_pipe_instance(
                &server_pipe_path,
                1,
                &ready_tx,
                Duration::from_secs(2),
                Duration::from_millis(500),
            )
        });
        assert!(ready_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        let wrong_pid = if std::process::id() == 4 { 8 } else { 4 };
        let sender = PttControlSender::new(Some(PttControlTarget {
            pipe_path,
            expected_host_pid: Some(wrong_pid),
        }));
        sender.send_bytes(frame);
        let (received, completed) = server.join().expect("pipe server join");
        assert!(
            received.is_empty(),
            "server pid mismatch must fail closed before writing"
        );
        assert!(!completed);
        sender.shutdown();
    }

    #[cfg(windows)]
    #[test]
    fn ptt_control_sender_fails_closed_without_configured_pipe() {
        use std::sync::mpsc::channel;
        use std::time::Duration;

        let pipe_path = test_ptt_pipe_path();
        let frame = PttControlFrame::PttStart {
            triggered_at_ms: 2_500,
        }
        .encode()
        .expect("frame");
        let (ready_tx, ready_rx) = channel();
        let server_pipe_path = pipe_path.clone();
        let server = std::thread::spawn(move || {
            serve_pipe_instance(
                &server_pipe_path,
                1,
                &ready_tx,
                Duration::from_millis(300),
                Duration::from_millis(300),
            )
        });
        assert!(ready_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        let sender = PttControlSender::new(None);
        sender.send_bytes(frame);
        let (received, completed) = server.join().expect("pipe server join");
        assert!(received.is_empty());
        assert!(!completed);
        sender.shutdown();
    }

    #[cfg(windows)]
    #[test]
    fn ptt_control_sender_reconnects_after_transient_pipe_disconnect() {
        use std::sync::mpsc::channel;
        use std::time::Duration;

        let pipe_path = test_ptt_pipe_path();
        let start = PttControlFrame::PttStart {
            triggered_at_ms: 3_000,
        }
        .encode()
        .expect("start frame");
        let stop = PttControlFrame::PttStop {
            triggered_at_ms: 3_100,
        }
        .encode()
        .expect("stop frame");
        let first_len = start.len();
        let second_len = stop.len();
        let expected = [start.clone(), stop.clone()].concat();
        let (ready_tx, ready_rx) = channel();
        let server_pipe_path = pipe_path.clone();
        let server = std::thread::spawn(move || {
            let (first, first_completed) = serve_pipe_instance(
                &server_pipe_path,
                first_len,
                &ready_tx,
                Duration::from_secs(2),
                Duration::from_secs(2),
            );
            let (second, second_completed) = serve_pipe_instance(
                &server_pipe_path,
                second_len,
                &ready_tx,
                Duration::from_secs(2),
                Duration::from_secs(2),
            );
            (
                [first, second].concat(),
                first_completed && second_completed,
            )
        });
        assert!(ready_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        let sender = PttControlSender::new(Some(PttControlTarget {
            pipe_path,
            expected_host_pid: Some(std::process::id()),
        }));
        sender.send_bytes(start);
        assert!(ready_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        sender.send_bytes(stop);
        let (received, completed) = server.join().expect("pipe server join");
        assert!(completed, "server did not receive both reconnected frames");
        assert_eq!(received, expected);
        sender.shutdown();
    }

    #[cfg(windows)]
    fn test_ptt_pipe_path() -> String {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let mixed = nanos ^ (u128::from(std::process::id()) << 64) ^ (u128::from(counter) << 96);
        let pipe_path = format!("{PTT_CONTROL_PIPE_PREFIX}{mixed:032x}");
        assert!(is_valid_ptt_control_pipe_path(&pipe_path));
        pipe_path
    }

    #[cfg(windows)]
    fn serve_pipe_instance(
        pipe_path: &str,
        expected_bytes: usize,
        ready_tx: &std::sync::mpsc::Sender<()>,
        connect_timeout: std::time::Duration,
        read_timeout: std::time::Duration,
    ) -> (Vec<u8>, bool) {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX};
        use windows_sys::Win32::System::Pipes::{
            CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
        };
        use windows_sys::Win32::System::Threading::CreateEventW;

        let wide: Vec<u16> = pipe_path.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: CreateNamedPipeW receives a NUL-terminated unique test pipe path and standard overlapped duplex options.
        let server = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                4_096,
                4_096,
                0,
                null(),
            )
        };
        let server_valid = !server.is_null() && server != INVALID_HANDLE_VALUE;
        let event = if server_valid {
            // SAFETY: CreateEventW receives null security, name, and valid manual-reset flags; the returned handle is checked.
            unsafe { CreateEventW(null(), 1, 0, null()) }
        } else {
            null_mut()
        };
        let event_valid = !event.is_null();
        let _ = ready_tx.send(());
        if !server_valid || !event_valid {
            // SAFETY: CloseHandle closes only handles that CreateNamedPipeW or CreateEventW produced as valid.
            unsafe {
                if server_valid {
                    let _ = CloseHandle(server);
                }
                if event_valid {
                    let _ = CloseHandle(event);
                }
            }
            return (Vec::new(), false);
        }
        let result = connect_and_read_pipe_instance(
            server,
            event,
            expected_bytes,
            connect_timeout,
            read_timeout,
        );
        // SAFETY: CloseHandle closes the test pipe and event handles exactly once after the helper finishes using them.
        unsafe {
            let _ = CloseHandle(server);
            let _ = CloseHandle(event);
        }
        result
    }

    #[cfg(windows)]
    fn connect_and_read_pipe_instance(
        server: windows_sys::Win32::Foundation::HANDLE,
        event: windows_sys::Win32::Foundation::HANDLE,
        expected_bytes: usize,
        connect_timeout: std::time::Duration,
        read_timeout: std::time::Duration,
    ) -> (Vec<u8>, bool) {
        use windows_sys::Win32::Foundation::{
            ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, GetLastError, WAIT_OBJECT_0,
        };
        use windows_sys::Win32::Storage::FileSystem::ReadFile;
        use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
        use windows_sys::Win32::System::Pipes::ConnectNamedPipe;
        use windows_sys::Win32::System::Threading::{ResetEvent, WaitForSingleObject};

        let connect_timeout_ms = u32::try_from(connect_timeout.as_millis()).unwrap_or(u32::MAX);
        let read_timeout_ms = u32::try_from(read_timeout.as_millis()).unwrap_or(u32::MAX);
        // SAFETY: OVERLAPPED is a C struct of plain integers and pointers for which all-zero is a valid initialized value.
        let mut connect_overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        connect_overlapped.hEvent = event;
        // SAFETY: ConnectNamedPipe receives the open test pipe handle and a live initialized OVERLAPPED pointer.
        let mut connected = unsafe { ConnectNamedPipe(server, &mut connect_overlapped) } != 0;
        if !connected {
            // SAFETY: GetLastError reads the calling thread's error immediately after ConnectNamedPipe returned zero.
            let error = unsafe { GetLastError() };
            if error == ERROR_IO_PENDING {
                // SAFETY: WaitForSingleObject waits on an owned event handle with a bounded timeout.
                if unsafe { WaitForSingleObject(event, connect_timeout_ms) } == WAIT_OBJECT_0 {
                    let mut transferred = 0_u32;
                    // SAFETY: GetOverlappedResult reads the completed connect operation on the open pipe handle.
                    connected = unsafe {
                        GetOverlappedResult(server, &connect_overlapped, &mut transferred, 0)
                    } != 0;
                    if !connected {
                        // SAFETY: GetLastError reads the completed connect operation error.
                        connected = unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                    }
                }
            } else {
                connected = error == ERROR_PIPE_CONNECTED;
            }
        }
        if !connected {
            return (Vec::new(), false);
        }
        let mut bytes = Vec::new();
        let mut completed = false;
        loop {
            // SAFETY: ResetEvent resets the owned event handle to nonsignaled before each overlapped read.
            unsafe {
                ResetEvent(event);
            }
            // SAFETY: OVERLAPPED is a C struct for which all-zero is a valid initialized value.
            let mut read_overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            read_overlapped.hEvent = event;
            let mut chunk = [0_u8; 256];
            let mut read = 0_u32;
            // SAFETY: ReadFile receives the open pipe handle, a bounded chunk buffer, and a live initialized OVERLAPPED pointer.
            let ok = unsafe {
                ReadFile(
                    server,
                    chunk.as_mut_ptr(),
                    u32::try_from(chunk.len()).unwrap_or(0),
                    &mut read,
                    &mut read_overlapped,
                )
            };
            let read_result: Result<u32, u32> = if ok != 0 {
                Ok(read)
            } else {
                // SAFETY: GetLastError reads the calling thread's error immediately after ReadFile returned zero.
                let error = unsafe { GetLastError() };
                if error == ERROR_IO_PENDING {
                    // SAFETY: WaitForSingleObject waits on an owned event handle with a bounded timeout.
                    if unsafe { WaitForSingleObject(event, read_timeout_ms) } == WAIT_OBJECT_0 {
                        let mut transferred = 0_u32;
                        // SAFETY: GetOverlappedResult reads the completed overlapped read on the open pipe handle.
                        if unsafe {
                            GetOverlappedResult(server, &read_overlapped, &mut transferred, 0)
                        } != 0
                        {
                            Ok(transferred)
                        } else {
                            // SAFETY: GetLastError reads the completed read operation error.
                            Err(unsafe { GetLastError() })
                        }
                    } else {
                        // SAFETY: CancelIoEx cancels the pending read on the open pipe handle with its live OVERLAPPED pointer.
                        unsafe {
                            let _ = CancelIoEx(server, &read_overlapped);
                        }
                        Err(0)
                    }
                } else {
                    Err(error)
                }
            };
            match read_result {
                Ok(0) => break,
                Ok(count) => {
                    let count = usize::try_from(count).unwrap_or(0).min(chunk.len());
                    bytes.extend_from_slice(&chunk[..count]);
                    if bytes.len() >= expected_bytes {
                        completed = true;
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        (bytes, completed)
    }
}
