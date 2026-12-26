use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupFailure {
    None,
    UsageInvalid,
    PayloadUnavailable,
    ProgramRootUnavailable,
    RegistrationUnavailable,
    UninstallUnavailable,
    ProductRunning,
    Unhandled,
}

pub const SUCCESS_DIALOG_TITLE: &str = "GameBuddy 安装完成";
pub const SUCCESS_DIALOG_MESSAGE: &str = "GameBuddy 已安装完成，桌面和开始菜单中都创建了快捷方式。\n\n普通卸载默认会保留你的聊天和记忆数据。\n如需退出正在运行的 GameBuddy，请右键点击右下角托盘图标并选择“退出”。";
pub const PRODUCT_RUNNING_RETRY_MESSAGE: &str = "GameBuddy 正在运行，安装已暂停且未更改任何数据。\n\n请右键点击右下角托盘图标并选择“退出”，然后点击“重试”继续安装；如果暂时不方便退出，可以点击“取消”。";
pub const LAUNCH_AFTER_INSTALL_QUESTION: &str = "是否立即启动 GameBuddy？";

pub fn shortcut_warning_lines(diagnostics: &[String]) -> Vec<&'static str> {
    let desktop_failed = diagnostics
        .iter()
        .any(|line| line == crate::shortcut::SHORTCUT_CREATION_FAILED_DIAGNOSTIC);
    let start_menu_failed = diagnostics
        .iter()
        .any(|line| line == crate::shortcut::START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC);
    let mut warnings = Vec::new();
    if desktop_failed && start_menu_failed {
        warnings.push(
            "注意：桌面快捷方式和开始菜单快捷方式均未能创建，请打开 GameBuddy 安装目录并直接运行 GameBuddy.Desktop.exe。",
        );
    } else if desktop_failed {
        warnings.push("注意：桌面快捷方式未能创建，请从开始菜单中的 GameBuddy 快捷方式启动。");
    } else if start_menu_failed {
        warnings.push("注意：开始菜单快捷方式未能创建，请从桌面上的 GameBuddy 快捷方式启动。");
    }
    warnings
}

pub fn success_dialog_text(diagnostics: &[String]) -> String {
    let warnings = shortcut_warning_lines(diagnostics);
    let mut message = String::new();
    if warnings.is_empty() {
        message.push_str(SUCCESS_DIALOG_MESSAGE);
    } else {
        message.push_str("GameBuddy 已安装完成。\n\n");
        for warning in warnings {
            message.push_str(warning);
            message.push('\n');
        }
        message.push_str("普通卸载默认会保留你的聊天和记忆数据。\n如需退出正在运行的 GameBuddy，请右键点击右下角托盘图标并选择“退出”。");
    }
    message.push_str("\n\n");
    message.push_str(LAUNCH_AFTER_INSTALL_QUESTION);
    message
}

impl SetupFailure {
    pub fn code(self) -> &'static str {
        match self {
            SetupFailure::None => "installer_ok",
            SetupFailure::UsageInvalid => "installer_usage_invalid",
            SetupFailure::PayloadUnavailable => "installer_payload_unavailable",
            SetupFailure::ProgramRootUnavailable => "installer_program_root_unavailable",
            SetupFailure::RegistrationUnavailable => "installer_registration_unavailable",
            SetupFailure::UninstallUnavailable => "installer_uninstall_unavailable",
            SetupFailure::ProductRunning => "installer_product_running",
            SetupFailure::Unhandled => "installer_failed",
        }
    }

    pub fn support_code(self) -> &'static str {
        match self {
            SetupFailure::None => "",
            SetupFailure::UsageInvalid => "[E-USAGE]",
            SetupFailure::PayloadUnavailable => "[E-PAYLOAD]",
            SetupFailure::ProgramRootUnavailable => "[E-ROOT]",
            SetupFailure::RegistrationUnavailable => "[E-REGISTRY]",
            SetupFailure::UninstallUnavailable => "[E-UNINSTALL]",
            SetupFailure::ProductRunning => "[E-LOCK]",
            SetupFailure::Unhandled => "[E-UNKNOWN]",
        }
    }

    pub fn dialog_message_with_support_code(self) -> String {
        let message = self.dialog_message();
        let support_code = self.support_code();
        if support_code.is_empty() {
            message.to_owned()
        } else {
            format!("{message}\n\n支持代码：{support_code}")
        }
    }

    pub fn dialog_title(self) -> &'static str {
        match self {
            SetupFailure::None => SUCCESS_DIALOG_TITLE,
            SetupFailure::ProductRunning => "请先退出 GameBuddy",
            _ => "GameBuddy 安装未完成",
        }
    }

    pub fn dialog_message(self) -> &'static str {
        match self {
            SetupFailure::None => SUCCESS_DIALOG_MESSAGE,
            SetupFailure::UsageInvalid => {
                "安装指令无效。请直接双击安装程序，或使用官方提供的安装入口。"
            }
            SetupFailure::PayloadUnavailable => {
                "找不到完整的安装包内容，本次未更改任何现有数据。请重新下载 GameBuddy 安装程序后再试。"
            }
            SetupFailure::ProgramRootUnavailable => {
                "无法访问安装目录，本次未更改任何现有数据。请检查当前用户权限，或关闭占用该目录的程序后重试。"
            }
            SetupFailure::RegistrationUnavailable => {
                "无法写入安装登记信息，本次未更改任何现有数据。请确认系统权限后重试。"
            }
            SetupFailure::UninstallUnavailable => {
                "无法完成卸载操作。请稍后重试，或重新运行安装程序进行修复。"
            }
            SetupFailure::ProductRunning => {
                "GameBuddy 正在运行，安装已暂停且未更改任何数据。\n\n请右键点击右下角托盘图标并选择“退出”，然后重新运行安装程序。"
            }
            SetupFailure::Unhandled => {
                "安装过程中出现未知错误，本次未更改任何现有数据。请重新运行安装程序；若问题持续出现，请联系支持人员。"
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupError {
    failure: SetupFailure,
    detail: Option<String>,
}

impl SetupError {
    pub fn new(failure: SetupFailure) -> Self {
        Self {
            failure,
            detail: None,
        }
    }

    pub fn with_detail(failure: SetupFailure, detail: impl Into<String>) -> Self {
        Self {
            failure,
            detail: Some(detail.into()),
        }
    }

    pub fn failure(&self) -> SetupFailure {
        self.failure
    }

    pub fn code(&self) -> &'static str {
        self.failure.code()
    }

    pub fn detail(&self) -> Option<&str> {
        self.detail.as_deref()
    }
}

impl fmt::Display for SetupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.detail.as_deref() {
            Some(detail) => write!(formatter, "{}: {}", self.code(), detail),
            None => formatter.write_str(self.code()),
        }
    }
}

impl std::error::Error for SetupError {}

pub type SetupResult<T> = Result<T, SetupError>;

#[cfg(test)]
mod tests {
    use super::{SetupError, SetupFailure};

    #[test]
    fn failure_codes_match_setup_failure_contract() {
        let pairs = [
            (SetupFailure::None, "installer_ok"),
            (SetupFailure::UsageInvalid, "installer_usage_invalid"),
            (
                SetupFailure::PayloadUnavailable,
                "installer_payload_unavailable",
            ),
            (
                SetupFailure::ProgramRootUnavailable,
                "installer_program_root_unavailable",
            ),
            (
                SetupFailure::RegistrationUnavailable,
                "installer_registration_unavailable",
            ),
            (
                SetupFailure::UninstallUnavailable,
                "installer_uninstall_unavailable",
            ),
            (SetupFailure::ProductRunning, "installer_product_running"),
            (SetupFailure::Unhandled, "installer_failed"),
        ];
        for (failure, code) in pairs {
            assert_eq!(failure.code(), code);
        }
    }

    #[test]
    fn error_carries_code_and_only_explicit_bounded_detail() {
        let plain = SetupError::new(SetupFailure::UsageInvalid);
        assert_eq!(plain.code(), "installer_usage_invalid");
        assert_eq!(plain.failure(), SetupFailure::UsageInvalid);
        assert_eq!(plain.detail(), None);

        let detailed = SetupError::with_detail(
            SetupFailure::ProductRunning,
            "Close GameBuddy (GameBuddy.Desktop) and run Setup again. Nothing was changed.",
        );
        assert_eq!(detailed.code(), "installer_product_running");
        assert_eq!(
            detailed.detail(),
            Some("Close GameBuddy (GameBuddy.Desktop) and run Setup again. Nothing was changed.")
        );
        assert_eq!(
            detailed.to_string(),
            "installer_product_running: Close GameBuddy (GameBuddy.Desktop) and run Setup again. Nothing was changed."
        );
    }

    #[test]
    fn dialog_copy_is_friendly_chinese_and_explains_preservation_and_tray_exit() {
        let variants = [
            SetupFailure::None,
            SetupFailure::UsageInvalid,
            SetupFailure::PayloadUnavailable,
            SetupFailure::ProgramRootUnavailable,
            SetupFailure::RegistrationUnavailable,
            SetupFailure::UninstallUnavailable,
            SetupFailure::ProductRunning,
            SetupFailure::Unhandled,
        ];
        for failure in variants {
            let title = failure.dialog_title();
            let message = failure.dialog_message();
            assert!(!title.is_empty());
            assert!(!message.is_empty());
            assert!(
                title.chars().any(|character| !character.is_ascii()),
                "dialog title must be Chinese for {failure:?}"
            );
            assert!(
                message.chars().any(|character| !character.is_ascii()),
                "dialog message must be Chinese for {failure:?}"
            );
        }

        let success = SetupFailure::None.dialog_message();
        assert!(success.contains("卸载"));
        assert!(success.contains("保留"));
        assert!(success.contains("聊天"));
        assert!(success.contains("记忆"));

        let running = SetupFailure::ProductRunning;
        assert_ne!(running.dialog_title(), SetupFailure::None.dialog_title());
        let running_message = running.dialog_message();
        assert!(running_message.contains("右键"));
        assert!(running_message.contains("托盘"));
        assert!(running_message.contains("退出"));
    }

    #[test]
    fn success_dialog_collects_shortcut_failure_warnings_without_false_claim() {
        let clean = super::success_dialog_text(&[]);
        assert!(clean.contains("GameBuddy 已安装完成"));
        assert!(clean.contains("是否立即启动 GameBuddy？"));
        assert!(!clean.contains("可以从桌面快捷方式启动"));

        let desktop_failed = super::success_dialog_text(&[String::from("shortcut:create_failed")]);
        assert!(desktop_failed.contains("注意：桌面快捷方式未能创建"));
        assert!(desktop_failed.contains("开始菜单中的 GameBuddy 快捷方式"));
        assert!(!desktop_failed.contains("可以从桌面快捷方式启动"));
        assert!(desktop_failed.contains("是否立即启动 GameBuddy？"));

        let start_menu_failed =
            super::success_dialog_text(&[String::from("shortcut:start_menu_create_failed")]);
        assert!(start_menu_failed.contains("注意：开始菜单快捷方式未能创建"));
        assert!(!start_menu_failed.contains("可以从桌面快捷方式启动"));

        let both = super::success_dialog_text(&[
            String::from("shortcut:create_failed"),
            String::from("shortcut:start_menu_create_failed"),
        ]);
        assert!(both.contains("桌面快捷方式和开始菜单快捷方式均未能创建"));
        assert!(both.contains("GameBuddy.Desktop.exe"));
        assert!(!both.contains("可以从桌面快捷方式启动"));

        let unrelated = super::success_dialog_text(&[String::from("previous_removal:incomplete")]);
        assert!(!unrelated.contains("注意："));
    }

    #[test]
    fn interactive_failure_dialogs_include_short_support_codes() {
        let cases = [
            (SetupFailure::UsageInvalid, "[E-USAGE]"),
            (SetupFailure::PayloadUnavailable, "[E-PAYLOAD]"),
            (SetupFailure::ProgramRootUnavailable, "[E-ROOT]"),
            (SetupFailure::RegistrationUnavailable, "[E-REGISTRY]"),
            (SetupFailure::UninstallUnavailable, "[E-UNINSTALL]"),
            (SetupFailure::ProductRunning, "[E-LOCK]"),
            (SetupFailure::Unhandled, "[E-UNKNOWN]"),
        ];
        let mut seen = std::collections::HashSet::new();
        for (failure, expected_code) in cases {
            assert_eq!(failure.support_code(), expected_code);
            assert!(seen.insert(expected_code));
            let dialog = failure.dialog_message_with_support_code();
            assert!(dialog.contains(&format!("支持代码：{expected_code}")));
            assert!(dialog.contains(failure.dialog_message()));
        }
        assert_eq!(SetupFailure::None.support_code(), "");
        assert_eq!(
            SetupFailure::None.dialog_message_with_support_code(),
            SetupFailure::None.dialog_message()
        );
        assert!(!SetupFailure::None
            .dialog_message_with_support_code()
            .contains("支持代码"));
    }
}
