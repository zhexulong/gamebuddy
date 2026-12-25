use crate::failure::{SetupError, SetupFailure, SetupResult};
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupOperation {
    Install,
    Uninstall,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupRequest {
    pub operation: SetupOperation,
    pub local_application_data: Option<PathBuf>,
    pub display_version: Option<String>,
    pub purge_data: bool,
    pub payload: Option<PathBuf>,
}

impl SetupRequest {
    pub fn parse<I>(args: I) -> SetupResult<Self>
    where
        I: IntoIterator<Item = OsString>,
    {
        let args: Vec<OsString> = args.into_iter().collect();
        let mut operation = SetupOperation::Install;
        let mut operation_seen = false;
        let mut local_application_data: Option<PathBuf> = None;
        let mut display_version: Option<String> = None;
        let mut purge_data = false;
        let mut payload: Option<PathBuf> = None;
        let mut index = 0usize;

        while index < args.len() {
            let argument = &args[index];
            if argument == OsStr::new("install") {
                if operation_seen {
                    return Err(usage_invalid());
                }
                operation_seen = true;
                operation = SetupOperation::Install;
            } else if argument == OsStr::new("uninstall") || argument == OsStr::new("--uninstall") {
                if operation_seen {
                    return Err(usage_invalid());
                }
                operation_seen = true;
                operation = SetupOperation::Uninstall;
            } else if argument == OsStr::new("--local-application-data") {
                local_application_data = Some(PathBuf::from(next_value(&args, &mut index)?));
            } else if argument == OsStr::new("--version") {
                let value = next_value(&args, &mut index)?;
                let text = value.to_str().ok_or_else(usage_invalid)?;
                display_version = Some(text.to_owned());
            } else if argument == OsStr::new("--payload") {
                payload = Some(PathBuf::from(next_value(&args, &mut index)?));
            } else if argument == OsStr::new("--purge") {
                purge_data = true;
            } else {
                return Err(usage_invalid());
            }
            index += 1;
        }

        if purge_data && operation != SetupOperation::Uninstall {
            return Err(usage_invalid());
        }

        Ok(Self {
            operation,
            local_application_data,
            display_version,
            purge_data,
            payload,
        })
    }
}

fn usage_invalid() -> SetupError {
    SetupError::new(SetupFailure::UsageInvalid)
}

fn next_value(args: &[OsString], index: &mut usize) -> SetupResult<OsString> {
    let next_index = *index + 1;
    let Some(value) = args.get(next_index) else {
        return Err(usage_invalid());
    };
    if value.to_string_lossy().trim().is_empty() {
        return Err(usage_invalid());
    }
    *index = next_index;
    Ok(value.clone())
}

#[cfg(test)]
mod tests {
    use super::{SetupOperation, SetupRequest};
    use crate::failure::SetupFailure;
    use std::ffi::OsString;
    use std::path::PathBuf;

    fn parse(values: &[&str]) -> Result<SetupRequest, SetupFailure> {
        SetupRequest::parse(values.iter().map(OsString::from)).map_err(|error| error.failure())
    }

    #[test]
    fn defaults_to_install_and_accepts_explicit_install() {
        let default = parse(&[]).expect("default");
        assert_eq!(default.operation, SetupOperation::Install);
        assert_eq!(default.local_application_data, None);
        assert_eq!(default.display_version, None);
        assert!(!default.purge_data);
        assert_eq!(default.payload, None);

        let explicit = parse(&["install"]).expect("install");
        assert_eq!(explicit.operation, SetupOperation::Install);
    }

    #[test]
    fn parses_uninstall_aliases_and_purge() {
        for alias in ["uninstall", "--uninstall"] {
            let request = parse(&[alias, "--purge"]).expect("uninstall purge");
            assert_eq!(request.operation, SetupOperation::Uninstall);
            assert!(request.purge_data);
        }
    }

    #[test]
    fn parses_values_and_optional_payload() {
        let request = parse(&[
            "install",
            "--local-application-data",
            r"C:\Users\player\AppData\Local",
            "--version",
            "1.2.3-rc.1",
            "--payload",
            r"C:\staging\payload.zip",
        ])
        .expect("install request");
        assert_eq!(
            request.local_application_data,
            Some(PathBuf::from(r"C:\Users\player\AppData\Local"))
        );
        assert_eq!(request.display_version.as_deref(), Some("1.2.3-rc.1"));
        assert_eq!(
            request.payload,
            Some(PathBuf::from(r"C:\staging\payload.zip"))
        );
    }

    #[test]
    fn rejects_invalid_argument_combinations() {
        let invalid_cases: &[&[&str]] = &[
            &["--purge"],
            &["install", "--purge"],
            &["install", "uninstall"],
            &["uninstall", "install"],
            &["--uninstall", "uninstall"],
            &["--uninstall", "--uninstall"],
            &["unknown"],
            &["--unknown"],
            &["--local-application-data"],
            &["--local-application-data", ""],
            &["--local-application-data", "   "],
            &["--version"],
            &["--version", " "],
            &["--payload"],
            &["--payload", ""],
            &["uninstall", "--version"],
            &["install", "--payload"],
        ];
        for case in invalid_cases {
            assert_eq!(
                parse(case),
                Err(SetupFailure::UsageInvalid),
                "case {:?}",
                case
            );
        }
    }
}
