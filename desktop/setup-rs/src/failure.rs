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
}
