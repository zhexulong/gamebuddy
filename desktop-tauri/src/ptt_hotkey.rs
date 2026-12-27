use std::fmt;

use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;

pub(crate) const PTT_CONTROL_FRAME_SCHEMA: &str = "gamebuddy-desktop-ptt-control/v1";
pub(crate) const MAX_PTT_FRAME_BYTES: usize = 1_024;
pub(crate) const VK_F13: u16 = 0x7C;
pub(crate) const TYPING_COOLDOWN_MS: u64 = 400;

const PTT_CONTROL_PROTOCOL_VERSION: u8 = 1;
const VK_TAB: u16 = 0x09;
const VK_RETURN: u16 = 0x0D;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_ESCAPE: u16 = 0x1B;
const VK_SPACE: u16 = 0x20;
const VK_A: u16 = 0x41;
const VK_D: u16 = 0x44;
const VK_S: u16 = 0x53;
const VK_W: u16 = 0x57;
const VK_LWIN: u16 = 0x5B;
const VK_RWIN: u16 = 0x5C;
const VK_F4: u16 = 0x73;
const VK_LSHIFT: u16 = 0xA0;
const VK_RSHIFT: u16 = 0xA1;
const VK_LCONTROL: u16 = 0xA2;
const VK_RCONTROL: u16 = 0xA3;
const VK_LMENU: u16 = 0xA4;
const VK_RMENU: u16 = 0xA5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PttBinding(u16);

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
    pub(crate) fn new(virtual_key: u16) -> Result<Self, PttBindingError> {
        validate_virtual_key(virtual_key)?;
        Ok(Self(virtual_key))
    }

    pub(crate) fn virtual_key(self) -> u16 {
        self.0
    }
}

impl Default for PttBinding {
    fn default() -> Self {
        Self::new(VK_F13).unwrap_or(Self(VK_F13))
    }
}

fn validate_virtual_key(virtual_key: u16) -> Result<(), PttBindingError> {
    if !(0x08..=0xFE).contains(&virtual_key) {
        return Err(PttBindingError::Invalid);
    }
    if matches!(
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
    ) {
        return Err(PttBindingError::ModifierOnly);
    }
    if matches!(
        virtual_key,
        VK_ESCAPE
            | VK_RETURN
            | VK_SPACE
            | VK_TAB
            | VK_A
            | VK_D
            | VK_S
            | VK_W
            | VK_LWIN
            | VK_RWIN
            | VK_F4
    ) {
        return Err(PttBindingError::Reserved);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PttKeyEvent {
    KeyDown,
    KeyUp,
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

#[cfg(windows)]
mod keyboard_hook {
    use std::ptr;
    use std::sync::{Arc, Mutex};

    use windows_sys::Win32::Foundation::{GetLastError, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HHOOK, KBDLLHOOKSTRUCT, SetWindowsHookExW, UnhookWindowsHookEx,
        WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    use super::PttKeyEvent;

    type HookSink = Arc<dyn Fn(PttKeyEvent) + Send + Sync>;

    struct HookRegistration {
        virtual_key: u16,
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
        virtual_key: u16,
        sink: impl Fn(PttKeyEvent) + Send + Sync + 'static,
    ) -> Result<HookGuard, u32> {
        let mut registration = HOOK_REGISTRATION.lock().map_err(|_| 0_u32)?;
        if registration.is_some() {
            return Err(windows_sys::Win32::Foundation::ERROR_ALREADY_EXISTS);
        }
        *registration = Some(HookRegistration {
            virtual_key,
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

    unsafe extern "system" fn keyboard_hook_proc(
        code: i32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let event = if code >= 0 && lparam != 0 {
            u32::try_from(wparam)
                .ok()
                .and_then(|message| match message {
                    WM_KEYDOWN | WM_SYSKEYDOWN => Some(PttKeyEvent::KeyDown),
                    WM_KEYUP | WM_SYSKEYUP => Some(PttKeyEvent::KeyUp),
                    _ => None,
                })
        } else {
            None
        };
        if let Some(event) = event {
            // SAFETY: For a non-negative hook code the OS supplies lparam as a valid pointer to KBDLLHOOKSTRUCT for the duration of this callback.
            let keyboard = unsafe {
                &*ptr::with_exposed_provenance::<KBDLLHOOKSTRUCT>(lparam.cast_unsigned())
            };
            let sink = HOOK_REGISTRATION.lock().ok().and_then(|registration| {
                let active = registration.as_ref()?;
                if keyboard.vkCode == u32::from(active.virtual_key) {
                    Some(Arc::clone(&active.sink))
                } else {
                    None
                }
            });
            if let Some(sink) = sink {
                sink(event);
            }
        }
        // SAFETY: CallNextHookEx receives a null hook handle and the original callback code and arguments to continue the hook chain.
        unsafe { CallNextHookEx(ptr::null_mut(), code, wparam, lparam) }
    }
}

#[cfg(windows)]
pub(crate) use keyboard_hook::{HookGuard, install_keyboard_hook};

#[cfg(not(windows))]
pub(crate) struct HookGuard;

#[cfg(not(windows))]
pub(crate) fn install_keyboard_hook(
    _virtual_key: u16,
    _sink: impl Fn(PttKeyEvent) + Send + Sync + 'static,
) -> Result<HookGuard, u32> {
    Err(0)
}

#[cfg(test)]
mod tests {
    use super::{
        HookStatus, MAX_PTT_FRAME_BYTES, PTT_CONTROL_FRAME_SCHEMA, PttAction, PttBinding,
        PttBindingError, PttControlFrame, PttFrameRejection, PttHotkeyController, PttKeyEvent,
        TYPING_COOLDOWN_MS, VK_F13, validate_ptt_control_frame,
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
    fn default_binding_uses_f13_and_rejects_conflicting_or_modifier_keys() {
        let binding = PttBinding::default();
        assert_eq!(binding.virtual_key(), VK_F13);
        assert_eq!(binding.virtual_key(), 0x7C);
        assert_eq!(PttBinding::new(VK_F13), Ok(PttBinding(VK_F13)));
        for virtual_key in [
            0x00, 0x07, 0x1B, 0x0D, 0x20, 0x57, 0x41, 0x53, 0x44, 0x09, 0x10, 0x11, 0x12, 0xA0,
            0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x73, 0x5B, 0x5C, 0xFF,
        ] {
            assert!(
                PttBinding::new(virtual_key).is_err(),
                "conflicting virtual key 0x{virtual_key:02X} must be rejected"
            );
        }
        assert_eq!(PttBinding::new(0).unwrap_err(), PttBindingError::Invalid);
        assert_eq!(
            PttBinding::new(0x10).unwrap_err(),
            PttBindingError::ModifierOnly
        );
        assert_eq!(
            PttBinding::new(0x57).unwrap_err(),
            PttBindingError::Reserved
        );
        assert_eq!(
            PttBinding::new(0x57).unwrap_err().to_string(),
            "virtual key conflicts with a reserved game or system shortcut"
        );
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
}
