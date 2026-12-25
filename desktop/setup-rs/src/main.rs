use gamebuddy_setup::failure::{SetupError, SetupFailure, SetupResult};
use gamebuddy_setup::flow;
use gamebuddy_setup::layout::{current_user_desktop_directory, SetupLayout};
use gamebuddy_setup::payload;
use gamebuddy_setup::registry::HkcuRegistrationStore;
use gamebuddy_setup::request::{SetupOperation, SetupRequest};
use std::ffi::OsString;
use std::path::Path;

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    std::process::exit(run_cli(args));
}

fn run_cli(args: Vec<OsString>) -> i32 {
    let outcome = if let Some(plan_path) = std::env::var_os(flow::CLEANUP_PLAN_ENV) {
        flow::run_cleanup_helper(Path::new(&plan_path))
    } else {
        execute(args)
    };
    match outcome {
        Ok(()) => {
            println!("installer_ok");
            0
        }
        Err(error) => {
            eprintln!("{}", error.code());
            if let Some(detail) = error.detail() {
                eprintln!("{}", detail);
            }
            1
        }
    }
}

fn execute(args: Vec<OsString>) -> SetupResult<()> {
    let request = SetupRequest::parse(args)?;
    let layout = SetupLayout::resolve(request.local_application_data.as_deref())?;
    let store = HkcuRegistrationStore::new();
    let desktop_directory = current_user_desktop_directory();
    let current_exe =
        std::env::current_exe().map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
    let mut emit = |line: &str| println!("{}", line);
    match request.operation {
        SetupOperation::Install => flow::install(
            &layout,
            &request,
            &store,
            desktop_directory.as_deref(),
            &current_exe,
            || payload::load_payload(request.payload.as_deref(), &current_exe),
            &mut emit,
        ),
        SetupOperation::Uninstall => flow::uninstall(
            &layout,
            &request,
            &store,
            desktop_directory.as_deref(),
            &current_exe,
            &mut emit,
        ),
    }
}
