use gamebuddy_setup::failure::{SetupError, SetupFailure, SetupResult};
use gamebuddy_setup::flow;
use gamebuddy_setup::layout::{current_user_desktop_directory, SetupLayout};
use gamebuddy_setup::payload;
use gamebuddy_setup::registry::HkcuRegistrationStore;
use gamebuddy_setup::request::{SetupOperation, SetupRequest};
use std::ffi::OsString;
use std::path::Path;

const MB_ICONERROR: u32 = 0x0000_0010;
const MB_ICONWARNING: u32 = 0x0000_0030;
const MB_ICONINFORMATION: u32 = 0x0000_0040;

fn main() {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let exit_code = if args.is_empty() {
        run_interactive()
    } else {
        run_cli(args)
    };
    std::process::exit(exit_code);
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

fn run_interactive() -> i32 {
    if std::env::var_os(flow::CLEANUP_PLAN_ENV).is_some() {
        return run_cli(Vec::new());
    }
    let mut silent = |_line: &str| {};
    match execute_with_emit(Vec::new(), &mut silent) {
        Ok(()) => {
            show_dialog(SetupFailure::None);
            0
        }
        Err(error) => {
            show_dialog(error.failure());
            1
        }
    }
}

fn execute(args: Vec<OsString>) -> SetupResult<()> {
    let mut emit = |line: &str| println!("{}", line);
    execute_with_emit(args, &mut emit)
}

fn execute_with_emit(args: Vec<OsString>, emit: &mut dyn FnMut(&str)) -> SetupResult<()> {
    let request = SetupRequest::parse(args)?;
    let layout = SetupLayout::resolve(request.local_application_data.as_deref())?;
    let store = HkcuRegistrationStore::new();
    let desktop_directory = current_user_desktop_directory();
    let current_exe =
        std::env::current_exe().map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
    match request.operation {
        SetupOperation::Install => flow::install(
            &layout,
            &request,
            &store,
            desktop_directory.as_deref(),
            &current_exe,
            || payload::load_payload(request.payload.as_deref(), &current_exe),
            emit,
        ),
        SetupOperation::Uninstall => flow::uninstall(
            &layout,
            &request,
            &store,
            desktop_directory.as_deref(),
            &current_exe,
            emit,
        ),
    }
}

fn dialog_icon(failure: SetupFailure) -> u32 {
    match failure {
        SetupFailure::None => MB_ICONINFORMATION,
        SetupFailure::ProductRunning => MB_ICONWARNING,
        _ => MB_ICONERROR,
    }
}

fn show_dialog(failure: SetupFailure) {
    message_box(
        failure.dialog_title(),
        failure.dialog_message(),
        dialog_icon(failure),
    );
}

#[cfg(windows)]
fn message_box(title: &str, message: &str, icon: u32) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            box_type: u32,
        ) -> i32;
    }
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), icon);
    }
}

#[cfg(not(windows))]
fn message_box(_title: &str, _message: &str, _icon: u32) {}
