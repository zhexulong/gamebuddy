#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use gamebuddy_setup::failure::{
    PRODUCT_RUNNING_RETRY_MESSAGE, SUCCESS_DIALOG_TITLE, SetupError, SetupFailure, SetupResult,
    success_dialog_text,
};
use gamebuddy_setup::flow;
use gamebuddy_setup::layout::{
    LAUNCHER_ENTRY_RELATIVE_PATH, SetupLayout, current_user_desktop_directory,
    current_user_start_menu_programs_directory,
};
use gamebuddy_setup::payload;
use gamebuddy_setup::registry::HkcuRegistrationStore;
use gamebuddy_setup::request::{SetupOperation, SetupRequest};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

const MB_ICONERROR: u32 = 0x0000_0010;
const MB_ICONWARNING: u32 = 0x0000_0030;
const MB_ICONINFORMATION: u32 = 0x0000_0040;
const MB_YESNO: u32 = 0x0000_0004;
const MB_RETRYCANCEL: u32 = 0x0000_0005;
const IDYES: i32 = 6;
const IDRETRY: i32 = 4;
const PRODUCT_RUNNING_RETRY_LIMIT: u32 = 5;
const PROGRESS_WINDOW_TITLE: &str = "GameBuddy 安装";
const PROGRESS_STATUS_TEXT: &str = "正在安装 GameBuddy…";

struct InteractiveSuccess {
    launcher: PathBuf,
    diagnostics: Vec<String>,
}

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
        execute(args).map(|_| ())
    };
    match outcome {
        Ok(_) => {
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
    let mut retries_remaining = PRODUCT_RUNNING_RETRY_LIMIT;
    loop {
        match run_interactive_install() {
            Ok(success) => {
                let response = message_box(
                    SUCCESS_DIALOG_TITLE,
                    &success_dialog_text(&success.diagnostics),
                    MB_ICONINFORMATION | MB_YESNO,
                );
                if response == IDYES && !launch_installed(&success.launcher) {
                    let _ = message_box(
                        SUCCESS_DIALOG_TITLE,
                        "GameBuddy 已安装完成，但未能自动启动，请手动打开 GameBuddy。",
                        MB_ICONWARNING,
                    );
                }
                return 0;
            }
            Err(error) => {
                let failure = error.failure();
                if failure == SetupFailure::ProductRunning && retries_remaining > 0 {
                    retries_remaining -= 1;
                    let response = message_box(
                        failure.dialog_title(),
                        &format!(
                            "{}\n\n支持代码：{}",
                            PRODUCT_RUNNING_RETRY_MESSAGE,
                            failure.support_code()
                        ),
                        MB_ICONWARNING | MB_RETRYCANCEL,
                    );
                    if response == IDRETRY {
                        continue;
                    }
                    return 1;
                }
                show_dialog(failure);
                return 1;
            }
        }
    }
}

#[cfg(windows)]
fn run_interactive_install() -> SetupResult<InteractiveSuccess> {
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    let mut progress = ProgressWindow::show(PROGRESS_WINDOW_TITLE, PROGRESS_STATUS_TEXT);
    let worker = std::thread::spawn(move || {
        let mut emit = |line: &str| {
            let _ = sender.send(line.to_owned());
        };
        execute_with_emit(Vec::new(), &mut emit)
    });
    while !worker.is_finished() {
        progress.pump();
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    progress.close();
    let layout = worker
        .join()
        .unwrap_or_else(|_| Err(SetupError::new(SetupFailure::Unhandled)))?;
    let diagnostics: Vec<String> = receiver.try_iter().collect();
    Ok(InteractiveSuccess {
        launcher: layout.program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH),
        diagnostics,
    })
}

#[cfg(not(windows))]
fn run_interactive_install() -> SetupResult<InteractiveSuccess> {
    let mut diagnostics = Vec::new();
    let mut emit = |line: &str| diagnostics.push(line.to_owned());
    let layout = execute_with_emit(Vec::new(), &mut emit)?;
    Ok(InteractiveSuccess {
        launcher: layout.program_root.join(LAUNCHER_ENTRY_RELATIVE_PATH),
        diagnostics,
    })
}

fn execute(args: Vec<OsString>) -> SetupResult<SetupLayout> {
    let mut emit = |line: &str| println!("{}", line);
    execute_with_emit(args, &mut emit)
}

fn execute_with_emit(args: Vec<OsString>, emit: &mut dyn FnMut(&str)) -> SetupResult<SetupLayout> {
    let request = SetupRequest::parse(args)?;
    let layout = SetupLayout::resolve(request.local_application_data.as_deref())?;
    let store = HkcuRegistrationStore::new();
    let desktop_directory = current_user_desktop_directory();
    let start_menu_directory = current_user_start_menu_programs_directory();
    let current_exe =
        std::env::current_exe().map_err(|_| SetupError::new(SetupFailure::Unhandled))?;
    let environment = flow::SetupEnvironment {
        desktop_directory: desktop_directory.as_deref(),
        start_menu_directory: start_menu_directory.as_deref(),
        current_exe: &current_exe,
    };
    match request.operation {
        SetupOperation::Install => flow::install(
            &layout,
            &request,
            &store,
            &environment,
            || payload::load_payload(request.payload.as_deref(), &current_exe),
            emit,
        )?,
        SetupOperation::Uninstall => {
            flow::uninstall(&layout, &request, &store, &environment, emit)?
        }
    }
    Ok(layout)
}

fn launch_installed(launcher: &Path) -> bool {
    if !launcher.is_file() {
        return false;
    }
    let Some(directory) = launcher.parent() else {
        return false;
    };
    std::process::Command::new(launcher)
        .current_dir(directory)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

fn dialog_icon(failure: SetupFailure) -> u32 {
    match failure {
        SetupFailure::None => MB_ICONINFORMATION,
        SetupFailure::ProductRunning => MB_ICONWARNING,
        _ => MB_ICONERROR,
    }
}

fn show_dialog(failure: SetupFailure) {
    let _ = message_box(
        failure.dialog_title(),
        &failure.dialog_message_with_support_code(),
        dialog_icon(failure),
    );
}

#[cfg(windows)]
type Hwnd = *mut core::ffi::c_void;

#[cfg(windows)]
#[repr(C)]
struct WndClassW {
    style: u32,
    wnd_proc: Option<unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize>,
    cls_extra: i32,
    wnd_extra: i32,
    instance: *mut core::ffi::c_void,
    icon: *mut core::ffi::c_void,
    cursor: *mut core::ffi::c_void,
    background: *mut core::ffi::c_void,
    menu_name: *const u16,
    class_name: *const u16,
}

#[cfg(windows)]
#[repr(C)]
struct Msg {
    hwnd: Hwnd,
    message: u32,
    w_param: usize,
    l_param: isize,
    time: u32,
    point_x: i32,
    point_y: i32,
}

#[cfg(windows)]
struct ProgressWindow {
    hwnd: Hwnd,
    class_name: Vec<u16>,
    instance: *mut core::ffi::c_void,
}

#[cfg(windows)]
impl ProgressWindow {
    fn show(title: &str, status: &str) -> Self {
        let class_name: Vec<u16> = "GameBuddySetupProgress"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: Passing a null module name asks for a handle to the current process image.
        let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
        let class = WndClassW {
            style: 0,
            wnd_proc: Some(progress_window_proc),
            cls_extra: 0,
            wnd_extra: 0,
            instance,
            icon: std::ptr::null_mut(),
            cursor: std::ptr::null_mut(),
            background: 16usize as *mut core::ffi::c_void,
            menu_name: std::ptr::null(),
            class_name: class_name.as_ptr(),
        };
        // SAFETY: `class` is a fully initialized WNDCLASSW with a static window procedure and
        // a class name that stays alive until `ProgressWindow` is dropped and unregisters it.
        unsafe {
            RegisterClassW(&class);
        }
        let title_wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        let status_wide: Vec<u16> = status.encode_utf16().chain(std::iter::once(0)).collect();
        let static_class: Vec<u16> = "STATIC".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: The window class is registered, all wide strings are null-terminated and live
        // through the call, and the owner/menu parameters are intentionally null.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class_name.as_ptr(),
                title_wide.as_ptr(),
                WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                380,
                140,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            )
        };
        if !hwnd.is_null() {
            // SAFETY: `hwnd` is a live window handle, the static class and status strings are
            // null-terminated and live, and the child coordinates are valid.
            unsafe {
                CreateWindowExW(
                    0,
                    static_class.as_ptr(),
                    status_wide.as_ptr(),
                    WS_CHILD | WS_VISIBLE | SS_CENTER,
                    16,
                    48,
                    332,
                    32,
                    hwnd,
                    std::ptr::null_mut(),
                    instance,
                    std::ptr::null(),
                );
                ShowWindow(hwnd, SW_SHOWNORMAL);
                UpdateWindow(hwnd);
            }
        }
        Self {
            hwnd,
            class_name,
            instance,
        }
    }

    fn pump(&self) {
        // SAFETY: `msg` is an initialized MSG buffer and `hwnd` is the null filter for all
        // thread messages; the loop dispatches each retrieved message before reusing `msg`.
        unsafe {
            let mut msg = Msg {
                hwnd: std::ptr::null_mut(),
                message: 0,
                w_param: 0,
                l_param: 0,
                time: 0,
                point_x: 0,
                point_y: 0,
            };
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    fn close(&mut self) {
        if !self.hwnd.is_null() {
            // SAFETY: `self.hwnd` is non-null and was created by this window instance.
            unsafe {
                DestroyWindow(self.hwnd);
            }
            self.hwnd = std::ptr::null_mut();
        }
        if !self.instance.is_null() && !self.class_name.is_empty() {
            // SAFETY: The class name and module instance match the registered window class
            // and are unregistered once when the window closes.
            unsafe {
                UnregisterClassW(self.class_name.as_ptr(), self.instance);
            }
        }
    }
}

#[cfg(windows)]
impl Drop for ProgressWindow {
    fn drop(&mut self) {
        self.close();
    }
}

// SAFETY: Windows invokes this WNDPROC with a valid window handle and message parameters from
// the registered class; forwarding to DefWindowProcW preserves default handling.
#[cfg(windows)]
unsafe extern "system" fn progress_window_proc(
    hwnd: Hwnd,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    // SAFETY: `hwnd`, `msg`, `wparam`, and `lparam` are supplied by Windows for this window.
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

#[cfg(windows)]
const WS_CAPTION: u32 = 0x00C0_0000;
#[cfg(windows)]
const WS_SYSMENU: u32 = 0x0008_0000;
#[cfg(windows)]
const WS_VISIBLE: u32 = 0x1000_0000;
#[cfg(windows)]
const WS_CHILD: u32 = 0x4000_0000;
#[cfg(windows)]
const SS_CENTER: u32 = 0x0000_0001;
#[cfg(windows)]
const SW_SHOWNORMAL: i32 = 1;
#[cfg(windows)]
const PM_REMOVE: u32 = 0x0001;
#[cfg(windows)]
const CW_USEDEFAULT: i32 = i32::MIN;

#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn RegisterClassW(lpwndclass: *const WndClassW) -> u16;
    fn UnregisterClassW(lpclassname: *const u16, hinstance: *mut core::ffi::c_void) -> i32;
    fn CreateWindowExW(
        dwexstyle: u32,
        lpclassname: *const u16,
        lpwindowname: *const u16,
        dwstyle: u32,
        x: i32,
        y: i32,
        nwidth: i32,
        nheight: i32,
        hwndparent: *mut core::ffi::c_void,
        hmenu: *mut core::ffi::c_void,
        hinstance: *mut core::ffi::c_void,
        lpparam: *const core::ffi::c_void,
    ) -> Hwnd;
    fn DestroyWindow(hwnd: Hwnd) -> i32;
    fn ShowWindow(hwnd: Hwnd, ncmdshow: i32) -> i32;
    fn UpdateWindow(hwnd: Hwnd) -> i32;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn PeekMessageW(
        lpmsg: *mut Msg,
        hwnd: Hwnd,
        wmsgfiltermin: u32,
        wmsgfiltermax: u32,
        wremovemsg: u32,
    ) -> i32;
    fn TranslateMessage(lpmsg: *const Msg) -> i32;
    fn DispatchMessageW(lpmsg: *const Msg) -> isize;
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleW(lpmodulename: *const u16) -> *mut core::ffi::c_void;
}

#[cfg(windows)]
fn message_box(title: &str, message: &str, box_type: u32) -> i32 {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            box_type: u32,
        ) -> i32;
    }
    let title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let message: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `message` and `title` are null-terminated UTF-16 buffers that outlive the call;
    // a null owner window is allowed for a standalone message box.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            box_type,
        )
    }
}

#[cfg(not(windows))]
fn message_box(_title: &str, _message: &str, _box_type: u32) -> i32 {
    0
}

#[cfg(test)]
mod tests {
    use super::{
        IDRETRY, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING, MB_RETRYCANCEL, MB_YESNO,
        PRODUCT_RUNNING_RETRY_LIMIT, PROGRESS_STATUS_TEXT, PROGRESS_WINDOW_TITLE, dialog_icon,
        launch_installed, success_dialog_text,
    };
    use gamebuddy_setup::failure::{
        LAUNCH_AFTER_INSTALL_QUESTION, PRODUCT_RUNNING_RETRY_MESSAGE, SetupFailure,
    };
    use gamebuddy_setup::shortcut::{
        SHORTCUT_CREATION_FAILED_DIAGNOSTIC, START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC,
    };
    use std::path::Path;

    #[test]
    fn interactive_progress_copy_is_visible_and_chinese() {
        assert_eq!(PROGRESS_STATUS_TEXT, "正在安装 GameBuddy…");
        assert!(PROGRESS_STATUS_TEXT.contains("正在安装 GameBuddy"));
        assert!(PROGRESS_STATUS_TEXT.contains('…'));
        assert!(PROGRESS_WINDOW_TITLE.contains("GameBuddy"));
        assert!(!PROGRESS_WINDOW_TITLE.is_ascii());
    }

    #[test]
    fn interactive_dialog_icons_match_outcome_severity() {
        assert_eq!(dialog_icon(SetupFailure::None), MB_ICONINFORMATION);
        assert_eq!(dialog_icon(SetupFailure::ProductRunning), MB_ICONWARNING);
        assert_eq!(dialog_icon(SetupFailure::PayloadUnavailable), MB_ICONERROR);
    }

    #[test]
    fn interactive_success_asks_to_launch_and_includes_shortcut_warnings() {
        let clean = success_dialog_text(&[]);
        assert!(clean.contains("GameBuddy 已安装完成"));
        assert!(clean.contains(LAUNCH_AFTER_INSTALL_QUESTION));
        assert!(clean.contains("桌面"));
        assert!(clean.contains("开始菜单"));
        assert!(!clean.contains("注意："));
        assert!(!clean.contains("可以从桌面快捷方式启动"));

        let desktop_failed =
            success_dialog_text(&[String::from(SHORTCUT_CREATION_FAILED_DIAGNOSTIC)]);
        assert!(desktop_failed.contains("注意：桌面快捷方式未能创建"));
        assert!(desktop_failed.contains("开始菜单中的 GameBuddy 快捷方式"));
        assert!(!desktop_failed.contains("可以从桌面快捷方式启动"));
        assert!(desktop_failed.contains(LAUNCH_AFTER_INSTALL_QUESTION));

        let start_menu_failed =
            success_dialog_text(&[String::from(START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC)]);
        assert!(start_menu_failed.contains("注意：开始菜单快捷方式未能创建"));
        assert!(!start_menu_failed.contains("可以从桌面快捷方式启动"));

        let both = success_dialog_text(&[
            String::from(SHORTCUT_CREATION_FAILED_DIAGNOSTIC),
            String::from(START_MENU_SHORTCUT_CREATION_FAILED_DIAGNOSTIC),
        ]);
        assert!(both.contains("桌面快捷方式和开始菜单快捷方式均未能创建"));
        assert!(both.contains("GameBuddy.Desktop.exe"));
        assert!(!both.contains("可以从桌面快捷方式启动"));
    }

    #[test]
    fn interactive_retry_prompt_uses_retry_cancel_with_bounded_guard() {
        assert_eq!(MB_YESNO, 0x4);
        assert_eq!(MB_RETRYCANCEL, 0x5);
        assert_eq!(IDYES, 6);
        assert_eq!(IDRETRY, 4);
        assert!((1..=10).contains(&PRODUCT_RUNNING_RETRY_LIMIT));
        assert!(PRODUCT_RUNNING_RETRY_MESSAGE.contains("右键点击右下角托盘图标"));
        assert!(PRODUCT_RUNNING_RETRY_MESSAGE.contains("退出"));
        assert!(PRODUCT_RUNNING_RETRY_MESSAGE.contains("重试"));
    }

    #[test]
    fn launch_installed_refuses_missing_launcher() {
        assert!(!launch_installed(Path::new("")));
        assert!(!launch_installed(Path::new(
            r"C:\definitely-missing\GameBuddy.Desktop.exe"
        )));
    }
}
