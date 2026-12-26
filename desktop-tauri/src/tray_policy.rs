#![cfg_attr(not(test), allow(dead_code))]

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};

pub const PRODUCT_SURFACE_LABEL: &str = "GameBuddy 主界面";
pub const MAX_TRAY_TOOLTIP_CHARS: usize = 63;

pub const OPEN_ACCEPTED: &str = "shell_open_accepted";
pub const OPEN_UNAVAILABLE: &str = "shell_open_unavailable";
pub const LAUNCH_ACCEPTED: &str = "shell_stardew_launch_accepted";
pub const LAUNCH_UNAVAILABLE: &str = "shell_stardew_launch_unavailable";
pub const HIDDEN_TO_TRAY: &str = "shell_hidden_to_tray";
pub const QUIT_REQUESTED: &str = "shell_quit_requested";
pub const QUIT_UNAVAILABLE: &str = "shell_quit_unavailable";

pub const HIDDEN_TO_TRAY_SENTENCE: &str = "已最小化到右下角托盘，右键图标可彻底退出。";
pub const DEFAULT_STATUS: &str = "GameBuddy · 正在运行";
pub const HIDE_BALLOON_TITLE: &str = "GameBuddy 仍在运行";
pub const HIDE_BALLOON_BODY: &str =
    "GameBuddy 已最小化到右下角托盘。右键托盘图标并选择“退出”即可彻底退出。";

pub const STARDEW_VALLEY_STEAM_APP_ID: &str = "413150";
pub const STARDEW_VALLEY_LAUNCH_URI: &str = "steam://rungameid/413150";
const STEAM_RUN_GAME_PREFIX: &str = "steam://rungameid/";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIntent {
    Open,
    HideToTray,
    CloseWindowX,
    StartGame,
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayPolicyError {
    MalformedLaunchUri,
    LaunchUriNotRegistered,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameLaunchUri {
    uri: String,
}

impl GameLaunchUri {
    pub fn parse_registered(candidate: &str) -> Result<Self, TrayPolicyError> {
        registered_game_launch_uri(candidate)
    }

    pub fn stardew_valley() -> Self {
        Self {
            uri: STARDEW_VALLEY_LAUNCH_URI.to_owned(),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.uri
    }
}

pub fn registered_game_launch_uri(candidate: &str) -> Result<GameLaunchUri, TrayPolicyError> {
    let Some(rest) = candidate.strip_prefix(STEAM_RUN_GAME_PREFIX) else {
        return Err(TrayPolicyError::MalformedLaunchUri);
    };
    if rest.is_empty() || rest.len() > 20 || !rest.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(TrayPolicyError::MalformedLaunchUri);
    }
    let parsed = rest
        .parse::<u32>()
        .map_err(|_| TrayPolicyError::LaunchUriNotRegistered)?;
    if parsed == 0 {
        return Err(TrayPolicyError::LaunchUriNotRegistered);
    }
    Ok(GameLaunchUri {
        uri: candidate.to_owned(),
    })
}

pub trait TrayActionHandler {
    fn open_presentation(&mut self) -> bool;
    fn hide_to_tray(&mut self);
    fn launch_game(&mut self, target: &GameLaunchUri) -> bool;
    fn stop_epoch(&mut self) -> bool;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayOutcome {
    pub intent: TrayIntent,
    pub category: &'static str,
    pub status_text: String,
    pub tooltip: String,
    pub keeps_host_running: bool,
    pub stops_ai_authority: bool,
    pub stop_epoch_transition: bool,
}

pub fn truncate_tooltip(value: &str) -> String {
    value.chars().take(MAX_TRAY_TOOLTIP_CHARS).collect()
}

pub struct TrayPolicy {
    game_launch: GameLaunchUri,
    quit_requested: AtomicBool,
}

impl TrayPolicy {
    pub fn new(game_launch: GameLaunchUri) -> Self {
        Self {
            game_launch,
            quit_requested: AtomicBool::new(false),
        }
    }

    pub fn with_stardew_valley() -> Self {
        Self::new(GameLaunchUri::stardew_valley())
    }

    pub fn quit_requested(&self) -> bool {
        self.quit_requested.load(Ordering::Acquire)
    }

    pub fn dispatch(
        &self,
        intent: TrayIntent,
        actions: &mut impl TrayActionHandler,
    ) -> TrayOutcome {
        match intent {
            TrayIntent::Open => self.open(actions),
            TrayIntent::HideToTray | TrayIntent::CloseWindowX => {
                let _ = catch_unwind(AssertUnwindSafe(|| actions.hide_to_tray()));
                self.outcome(
                    intent,
                    HIDDEN_TO_TRAY,
                    HIDDEN_TO_TRAY_SENTENCE,
                    true,
                    false,
                    false,
                )
            }
            TrayIntent::StartGame => self.start_game(actions),
            TrayIntent::Quit => self.quit(actions),
        }
    }

    fn open(&self, actions: &mut impl TrayActionHandler) -> TrayOutcome {
        let accepted =
            catch_unwind(AssertUnwindSafe(|| actions.open_presentation())).unwrap_or(false);
        if accepted {
            self.outcome(
                TrayIntent::Open,
                OPEN_ACCEPTED,
                &format!("{PRODUCT_SURFACE_LABEL}已打开。"),
                true,
                false,
                false,
            )
        } else {
            self.outcome(
                TrayIntent::Open,
                OPEN_UNAVAILABLE,
                &format!("{PRODUCT_SURFACE_LABEL}暂时无法打开，请稍后重试。"),
                true,
                false,
                false,
            )
        }
    }

    fn start_game(&self, actions: &mut impl TrayActionHandler) -> TrayOutcome {
        let target = self.game_launch.clone();
        let accepted =
            catch_unwind(AssertUnwindSafe(|| actions.launch_game(&target))).unwrap_or(false);
        if accepted {
            self.outcome(
                TrayIntent::StartGame,
                LAUNCH_ACCEPTED,
                "已请求 Steam 启动星露谷物语。",
                true,
                false,
                false,
            )
        } else {
            self.outcome(
                TrayIntent::StartGame,
                LAUNCH_UNAVAILABLE,
                "无法通过 Steam 启动星露谷物语，请从 Steam 库中手动启动。",
                true,
                false,
                false,
            )
        }
    }

    fn quit(&self, actions: &mut impl TrayActionHandler) -> TrayOutcome {
        let first_request = !self.quit_requested.swap(true, Ordering::AcqRel);
        if !first_request {
            return self.outcome(
                TrayIntent::Quit,
                QUIT_REQUESTED,
                "正在退出 GameBuddy。",
                false,
                false,
                false,
            );
        }
        let transition = catch_unwind(AssertUnwindSafe(|| actions.stop_epoch())).unwrap_or(false);
        if transition {
            self.outcome(
                TrayIntent::Quit,
                QUIT_REQUESTED,
                "正在退出 GameBuddy。",
                false,
                true,
                true,
            )
        } else {
            self.quit_requested.store(false, Ordering::Release);
            self.outcome(
                TrayIntent::Quit,
                QUIT_UNAVAILABLE,
                "无法确认退出，GameBuddy 仍在运行。",
                true,
                false,
                false,
            )
        }
    }

    fn outcome(
        &self,
        intent: TrayIntent,
        category: &'static str,
        status_text: &str,
        keeps_host_running: bool,
        stops_ai_authority: bool,
        stop_epoch_transition: bool,
    ) -> TrayOutcome {
        TrayOutcome {
            intent,
            category,
            status_text: status_text.to_owned(),
            tooltip: truncate_tooltip(status_text),
            keeps_host_running,
            stops_ai_authority,
            stop_epoch_transition,
        }
    }
}

impl Default for TrayPolicy {
    fn default() -> Self {
        Self::with_stardew_valley()
    }
}

impl Default for GameLaunchUri {
    fn default() -> Self {
        Self::stardew_valley()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct RecordingHandler {
        opens: usize,
        open_result: bool,
        hides: usize,
        launches: usize,
        launch_result: bool,
        last_target: Option<String>,
        stops: usize,
        stop_result: bool,
        panic_on_open: bool,
    }

    impl TrayActionHandler for RecordingHandler {
        fn open_presentation(&mut self) -> bool {
            self.opens += 1;
            if self.panic_on_open {
                panic!("handler failed");
            }
            self.open_result
        }

        fn hide_to_tray(&mut self) {
            self.hides += 1;
        }

        fn launch_game(&mut self, target: &GameLaunchUri) -> bool {
            self.launches += 1;
            self.last_target = Some(target.as_str().to_owned());
            self.launch_result
        }

        fn stop_epoch(&mut self) -> bool {
            self.stops += 1;
            self.stop_result
        }
    }

    #[test]
    fn closed_intent_enum_matches_the_owner_ruling_vocabulary() {
        let intents = [
            TrayIntent::Open,
            TrayIntent::HideToTray,
            TrayIntent::CloseWindowX,
            TrayIntent::StartGame,
            TrayIntent::Quit,
        ];
        assert_eq!(intents.len(), 5);
        assert_eq!(TrayIntent::CloseWindowX, TrayIntent::CloseWindowX);
        assert_ne!(TrayIntent::HideToTray, TrayIntent::CloseWindowX);
    }

    #[test]
    fn close_window_x_maps_identically_to_hide_to_tray_and_keeps_authority_running() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut hide_handler = RecordingHandler::default();
        let hide = policy.dispatch(TrayIntent::HideToTray, &mut hide_handler);
        let mut close_handler = RecordingHandler::default();
        let close = policy.dispatch(TrayIntent::CloseWindowX, &mut close_handler);

        assert_eq!(hide.category, HIDDEN_TO_TRAY);
        assert_eq!(close.category, hide.category);
        assert_eq!(close.status_text, hide.status_text);
        assert_eq!(close.tooltip, hide.tooltip);
        assert_eq!(close.keeps_host_running, hide.keeps_host_running);
        assert_eq!(close.stops_ai_authority, hide.stops_ai_authority);
        assert_eq!(close.stop_epoch_transition, hide.stop_epoch_transition);
        assert!(hide.keeps_host_running && close.keeps_host_running);
        assert!(!hide.stops_ai_authority && !close.stops_ai_authority);
        assert!(!hide.stop_epoch_transition && !close.stop_epoch_transition);
        assert_eq!(hide_handler.hides, 1);
        assert_eq!(close_handler.hides, 1);
        assert_eq!(hide_handler.stops, 0);
        assert_eq!(close_handler.stops, 0);
        assert!(hide.tooltip.chars().count() <= MAX_TRAY_TOOLTIP_CHARS);
        assert!(!hide.tooltip.is_empty());
        assert_eq!(hide.status_text, HIDDEN_TO_TRAY_SENTENCE);
        assert!(hide.status_text.contains("托盘"));
        assert!(!hide.status_text.contains("Host"));
    }

    #[test]
    fn hide_to_tray_never_touches_the_host_or_ai_authority_or_quit_path() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut handler = RecordingHandler::default();
        for _ in 0..3 {
            let outcome = policy.dispatch(TrayIntent::HideToTray, &mut handler);
            assert_eq!(outcome.category, HIDDEN_TO_TRAY);
            assert!(outcome.keeps_host_running);
            assert!(!outcome.stops_ai_authority);
        }
        assert_eq!(handler.hides, 3);
        assert_eq!(handler.stops, 0);
        assert_eq!(handler.opens, 0);
        assert_eq!(handler.launches, 0);
        assert!(!policy.quit_requested());
    }

    #[test]
    fn quit_is_idempotent_single_shot_and_returns_the_stop_epoch_transition_once() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut handler = RecordingHandler {
            stop_result: true,
            ..RecordingHandler::default()
        };
        let first = policy.dispatch(TrayIntent::Quit, &mut handler);
        assert_eq!(first.category, QUIT_REQUESTED);
        assert!(first.stop_epoch_transition);
        assert!(first.stops_ai_authority);
        assert!(!first.keeps_host_running);
        assert_eq!(handler.stops, 1);
        assert!(policy.quit_requested());

        let second = policy.dispatch(TrayIntent::Quit, &mut handler);
        assert_eq!(second.category, QUIT_REQUESTED);
        assert!(!second.stop_epoch_transition);
        assert!(!second.stops_ai_authority);
        assert_eq!(handler.stops, 1);

        let third = policy.dispatch(TrayIntent::Quit, &mut handler);
        assert_eq!(third.category, QUIT_REQUESTED);
        assert!(!third.stop_epoch_transition);
        assert_eq!(handler.stops, 1);
    }

    #[test]
    fn failed_quit_resets_quit_requested_and_second_click_retries_stop_epoch() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut handler = RecordingHandler {
            stop_result: false,
            ..RecordingHandler::default()
        };
        let first = policy.dispatch(TrayIntent::Quit, &mut handler);
        assert_eq!(first.category, QUIT_UNAVAILABLE);
        assert!(!first.stop_epoch_transition);
        assert!(!policy.quit_requested());
        assert_eq!(handler.stops, 1);

        handler.stop_result = true;
        let second = policy.dispatch(TrayIntent::Quit, &mut handler);
        assert_eq!(second.category, QUIT_REQUESTED);
        assert!(second.stop_epoch_transition);
        assert!(second.stops_ai_authority);
        assert!(!second.keeps_host_running);
        assert!(policy.quit_requested());
        assert_eq!(handler.stops, 2);
    }

    #[test]
    fn open_and_start_game_route_through_registered_targets_and_report_unavailable() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut handler = RecordingHandler::default();
        let unavailable_open = policy.dispatch(TrayIntent::Open, &mut handler);
        assert_eq!(unavailable_open.category, OPEN_UNAVAILABLE);
        assert_eq!(handler.opens, 1);

        let unavailable_launch = policy.dispatch(TrayIntent::StartGame, &mut handler);
        assert_eq!(unavailable_launch.category, LAUNCH_UNAVAILABLE);
        assert_eq!(handler.launches, 1);
        assert_eq!(
            handler.last_target.as_deref(),
            Some(STARDEW_VALLEY_LAUNCH_URI)
        );
        assert!(unavailable_launch.tooltip.chars().count() <= MAX_TRAY_TOOLTIP_CHARS);

        let mut handler = RecordingHandler {
            open_result: true,
            launch_result: true,
            ..RecordingHandler::default()
        };
        let accepted_open = policy.dispatch(TrayIntent::Open, &mut handler);
        assert_eq!(accepted_open.category, OPEN_ACCEPTED);
        let accepted_launch = policy.dispatch(TrayIntent::StartGame, &mut handler);
        assert_eq!(accepted_launch.category, LAUNCH_ACCEPTED);
        assert_eq!(
            handler.last_target.as_deref(),
            Some(STARDEW_VALLEY_LAUNCH_URI)
        );
        assert_eq!(handler.launches, 1);
    }

    #[test]
    fn panicking_menu_callbacks_never_escape_dispatch() {
        let policy = TrayPolicy::with_stardew_valley();
        let mut handler = RecordingHandler {
            panic_on_open: true,
            ..RecordingHandler::default()
        };
        let outcome = policy.dispatch(TrayIntent::Open, &mut handler);
        assert_eq!(outcome.category, OPEN_UNAVAILABLE);
    }

    #[test]
    fn game_launch_uri_whitelist_accepts_only_registered_steam_run_game_digits() {
        assert_eq!(STARDEW_VALLEY_STEAM_APP_ID, "413150");
        let stardew =
            registered_game_launch_uri(STARDEW_VALLEY_LAUNCH_URI).expect("registered URI");
        assert_eq!(stardew.as_str(), "steam://rungameid/413150");
        assert_eq!(GameLaunchUri::stardew_valley(), stardew);
        let other_digits = registered_game_launch_uri("steam://rungameid/12345")
            .expect("steam launch digit shape");
        assert_eq!(other_digits.as_str(), "steam://rungameid/12345");

        let rejected = [
            "",
            "steam://rungameid/",
            "steam://rungameid/abc",
            "steam://rungameid/413150/extra",
            "steam://rungameid/413150?x=1",
            "steam://rungameid/413150#frag",
            "STEAM://rungameid/413150",
            "steam://runegameid/413150",
            "file:///C:/Windows/System32/cmd.exe",
            "https://example.com/GameBuddy.Setup.exe",
            "C:\\Windows\\System32\\cmd.exe",
            "steam://rungameid/413150 with space",
            "steam://rungameid/413150;calc",
        ];
        for candidate in rejected {
            assert!(
                registered_game_launch_uri(candidate).is_err(),
                "must reject unsafe game launch URI: {candidate}"
            );
        }
    }

    #[test]
    fn game_launch_uri_parse_rejects_free_form_paths_and_credentials() {
        assert_eq!(
            GameLaunchUri::parse_registered("C:\\Users\\player\\game.exe"),
            Err(TrayPolicyError::MalformedLaunchUri)
        );
        assert_eq!(
            GameLaunchUri::parse_registered("steam://rungameid/0"),
            Err(TrayPolicyError::LaunchUriNotRegistered)
        );
        let direct =
            GameLaunchUri::parse_registered(STARDEW_VALLEY_LAUNCH_URI).expect("registered URI");
        assert_eq!(direct.as_str(), STARDEW_VALLEY_LAUNCH_URI);
        assert_eq!(direct, GameLaunchUri::stardew_valley());
        assert!(GameLaunchUri::parse_registered("steam://rungameid/999999").is_ok());
    }

    #[test]
    fn tooltip_truncation_is_bounded_to_63_characters() {
        let long = "x".repeat(200);
        let truncated = truncate_tooltip(&long);
        assert_eq!(truncated.chars().count(), MAX_TRAY_TOOLTIP_CHARS);
        assert_eq!(MAX_TRAY_TOOLTIP_CHARS, 63);
        let unicode = "é".repeat(100);
        assert_eq!(truncate_tooltip(&unicode).chars().count(), 63);
        assert!(truncate_tooltip(DEFAULT_STATUS).chars().count() <= 63);
    }

    #[test]
    fn player_facing_tray_strings_are_localized_chinese_without_developer_phrases() {
        let forbidden = [
            "Desktop Browser Presentation",
            "opened.",
            "not available right now",
            "Asked Steam",
            "Stardew Valley",
            "Closing GameBuddy",
            "could not confirm the close",
            "It is still running",
            "Start it manually",
        ];
        let mut strings = vec![
            PRODUCT_SURFACE_LABEL.to_owned(),
            DEFAULT_STATUS.to_owned(),
            HIDDEN_TO_TRAY_SENTENCE.to_owned(),
            HIDE_BALLOON_TITLE.to_owned(),
            HIDE_BALLOON_BODY.to_owned(),
        ];
        for accepted in [false, true] {
            for intent in [TrayIntent::Open, TrayIntent::StartGame, TrayIntent::Quit] {
                let policy = TrayPolicy::with_stardew_valley();
                let mut handler = RecordingHandler {
                    open_result: accepted,
                    launch_result: accepted,
                    stop_result: accepted,
                    ..RecordingHandler::default()
                };
                let outcome = policy.dispatch(intent, &mut handler);
                assert!(
                    outcome
                        .status_text
                        .chars()
                        .any(|character| !character.is_ascii()),
                    "tray status must be Chinese: {}",
                    outcome.status_text
                );
                assert!(outcome.tooltip.chars().count() <= MAX_TRAY_TOOLTIP_CHARS);
                strings.push(outcome.status_text);
                strings.push(outcome.tooltip);
            }
        }
        strings.push(
            TrayPolicy::with_stardew_valley()
                .dispatch(TrayIntent::HideToTray, &mut RecordingHandler::default())
                .status_text,
        );
        for value in strings {
            assert!(
                value.chars().any(|character| !character.is_ascii()),
                "tray string must be localized Chinese: {value}"
            );
            for phrase in forbidden {
                assert!(
                    !value.contains(phrase),
                    "tray string leaked developer phrase {phrase:?}: {value}"
                );
            }
        }
        assert!(DEFAULT_STATUS.contains("正在运行"));
        assert!(HIDE_BALLOON_TITLE.contains("仍在运行"));
        assert!(HIDE_BALLOON_BODY.contains("托盘"));
        assert!(HIDE_BALLOON_BODY.contains("退出"));
        assert!(HIDE_BALLOON_TITLE.chars().count() <= MAX_TRAY_TOOLTIP_CHARS);
    }
}
