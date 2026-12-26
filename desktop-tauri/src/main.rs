#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod companion_switch;
mod handoff;
mod instance;
mod job;
mod layout;
mod release_manifest;
mod rollback;
mod runtime_supervisor;
mod sha256;
mod sidecar_launch;
mod tray_policy;
mod update;
mod voice_supervisor;
mod webview_policy;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use bootstrap::{
    parse_launch_url, render_native_error_html, BootstrapClient, BootstrapError, SessionCookie,
};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "gamebuddy-tray";
const TRAY_OPEN_ID: &str = "tray-open";
const TRAY_START_GAME_ID: &str = "tray-start-stardew-valley";
const TRAY_HIDE_ID: &str = "tray-hide-to-tray";
const TRAY_QUIT_ID: &str = "tray-quit";

pub(crate) enum StartupPlan {
    BootstrapReady {
        clean_url: String,
        cookie: SessionCookie,
    },
    ErrorHtml(String),
}

struct PendingStartup(Mutex<Option<StartupPlan>>);

struct SidecarJob(Mutex<Option<sidecar_launch::SidecarProcess>>);

struct CloseHintState {
    shown_hide_hint: AtomicBool,
}

fn build_startup_plan(
    args: impl Iterator<Item = String>,
    sidecar_process: &mut Option<sidecar_launch::SidecarProcess>,
) -> StartupPlan {
    let mut launch_url = None;
    let mut args = args;
    while let Some(argument) = args.next() {
        if argument == "--launch-url" {
            match args.next() {
                Some(value) => launch_url = Some(value),
                None => {
                    return StartupPlan::ErrorHtml(render_native_error_html(
                        &BootstrapError::LaunchUrl(bootstrap::LaunchUrlError::Malformed(
                            "--launch-url requires a value",
                        )),
                    ));
                }
            }
        }
    }

    let Some(launch_url) = launch_url else {
        return sidecar_launch::plan_no_arg_startup(sidecar_process);
    };
    let parsed = match parse_launch_url(&launch_url) {
        Ok(parsed) => parsed,
        Err(error) => {
            return StartupPlan::ErrorHtml(render_native_error_html(&BootstrapError::LaunchUrl(
                error,
            )));
        }
    };
    match BootstrapClient::no_proxy().bootstrap(&parsed) {
        Ok(session) => StartupPlan::BootstrapReady {
            clean_url: session.clean_url,
            cookie: session.cookie,
        },
        Err(error) => StartupPlan::ErrorHtml(render_native_error_html(&error)),
    }
}

fn html_data_url(html: &str) -> String {
    let mut url = String::from("data:text/html;charset=utf-8,");
    for byte in html.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            url.push(byte as char);
        } else {
            url.push_str(&format!("%{byte:02X}"));
        }
    }
    url
}

fn clear_error_data_url(allowed_error_data_url: &Arc<Mutex<Option<String>>>) {
    if let Ok(mut slot) = allowed_error_data_url.lock() {
        *slot = None;
    }
}

fn navigate_to_error_html(
    window: &WebviewWindow,
    allowed_error_data_url: &Arc<Mutex<Option<String>>>,
    html: &str,
) {
    clear_error_data_url(allowed_error_data_url);
    if let Ok(url) = tauri::Url::parse(&html_data_url(html)) {
        if let Ok(mut slot) = allowed_error_data_url.lock() {
            *slot = Some(url.as_str().to_owned());
        }
        let _ = window.navigate(url);
    }
}

fn tray_icon_image() -> Image<'static> {
    Image::new_owned(include_bytes!("../icons/tray-32x32.rgba").to_vec(), 32, 32)
}

struct ShellTrayActions {
    app: tauri::AppHandle,
    window: WebviewWindow,
}

impl tray_policy::TrayActionHandler for ShellTrayActions {
    fn open_presentation(&mut self) -> bool {
        let shown = self.window.show().is_ok();
        let unminimized = self.window.unminimize().is_ok();
        let focused = self.window.set_focus().is_ok();
        shown && unminimized && focused
    }

    fn hide_to_tray(&mut self) {
        let _ = self.window.hide();
    }

    fn launch_game(&mut self, target: &tray_policy::GameLaunchUri) -> bool {
        let Ok(validated) = tray_policy::registered_game_launch_uri(target.as_str()) else {
            return false;
        };
        launch_registered_uri(validated.as_str())
    }

    fn stop_epoch(&mut self) -> bool {
        let process = self
            .app
            .state::<SidecarJob>()
            .0
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        drop(process);
        self.app.exit(0);
        true
    }
}

#[cfg(windows)]
fn launch_registered_uri(uri: &str) -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let target: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    result as isize > 32
}

#[cfg(not(windows))]
fn launch_registered_uri(uri: &str) -> bool {
    let _ = uri;
    false
}

fn dispatch_tray_intent(app: &tauri::AppHandle, intent: tray_policy::TrayIntent) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let policy = app.state::<tray_policy::TrayPolicy>();
    let mut actions = ShellTrayActions {
        app: app.clone(),
        window,
    };
    let outcome = policy.dispatch(intent, &mut actions);
    if !matches!(outcome.intent, tray_policy::TrayIntent::Quit) {
        if let Some(tray) = app.tray_by_id(TRAY_ICON_ID) {
            let _ = tray.set_tooltip(Some(outcome.tooltip.as_str()));
        }
    }
}

#[cfg(windows)]
const TRAY_ICON_UID: u32 = 1;

#[cfg(windows)]
fn copy_utf16_field(text: &str, slots: &mut [u16]) {
    if slots.is_empty() {
        return;
    }
    let limit = slots.len() - 1;
    for (slot, unit) in slots.iter_mut().zip(text.encode_utf16()).take(limit) {
        *slot = unit;
    }
}

#[cfg(windows)]
fn show_tray_balloon(app: &tauri::AppHandle, title: &str, body: &str) -> bool {
    use std::mem::size_of;
    use windows_sys::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_INFO, NIIF_INFO, NIM_MODIFY, NOTIFYICONDATAW,
    };

    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return false;
    };
    let Ok(hwnd) = tray.with_inner_tray_icon(|inner| inner.window_handle() as usize) else {
        return false;
    };
    let mut data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd as _,
        uID: TRAY_ICON_UID,
        uFlags: NIF_INFO,
        dwInfoFlags: NIIF_INFO,
        ..Default::default()
    };
    copy_utf16_field(title, &mut data.szInfoTitle);
    copy_utf16_field(body, &mut data.szInfo);
    unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
}

fn handle_tray_menu(app: &tauri::AppHandle, menu_id: &str) {
    let intent = match menu_id {
        TRAY_OPEN_ID => tray_policy::TrayIntent::Open,
        TRAY_START_GAME_ID => tray_policy::TrayIntent::StartGame,
        TRAY_HIDE_ID => tray_policy::TrayIntent::HideToTray,
        TRAY_QUIT_ID => tray_policy::TrayIntent::Quit,
        _ => return,
    };
    dispatch_tray_intent(app, intent);
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, TRAY_OPEN_ID, "打开主界面", true, None::<&str>)?;
    let start_game = MenuItem::with_id(
        app,
        TRAY_START_GAME_ID,
        "启动星露谷物语",
        true,
        None::<&str>,
    )?;
    let hide = MenuItem::with_id(app, TRAY_HIDE_ID, "隐藏到托盘", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, TRAY_QUIT_ID, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &start_game, &hide, &separator, &quit])?;
    let _tray = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(tray_icon_image())
        .tooltip(tray_policy::truncate_tooltip(tray_policy::DEFAULT_STATUS))
        .menu(&menu)
        .on_menu_event(|app, event| handle_tray_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => dispatch_tray_intent(tray.app_handle(), tray_policy::TrayIntent::Open),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

#[cfg(windows)]
fn install_webview_guards(
    window: &WebviewWindow,
    active_origin: Arc<Mutex<Option<String>>>,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
) -> std::io::Result<()> {
    window
        .with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            if let Err(reason) =
                attach_webview_guards(controller, active_origin, allowed_error_data_url)
            {
                eprintln!("WebView2 security guard setup failed: {reason}");
            }
        })
        .map_err(|error| std::io::Error::other(format!("WebView2 guard dispatch failed: {error}")))
}

#[cfg(not(windows))]
fn install_webview_guards(
    _window: &WebviewWindow,
    _active_origin: Arc<Mutex<Option<String>>>,
    _allowed_error_data_url: Arc<Mutex<Option<String>>>,
) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
fn attach_webview_guards(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    active_origin: Arc<Mutex<Option<String>>>,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_4;
    use webview2_com::{
        take_pwstr, DownloadStartingEventHandler, NavigationStartingEventHandler,
        NewWindowRequestedEventHandler,
    };
    use windows_core::{Interface, PWSTR};

    unsafe {
        let core = controller
            .CoreWebView2()
            .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
        let navigation_origin = Arc::clone(&active_origin);
        let navigation_error_url = Arc::clone(&allowed_error_data_url);
        let mut navigation_token = 0_i64;
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let allowed_origin = navigation_origin.lock().ok().and_then(|slot| slot.clone());
                let allowed_error_url = navigation_error_url
                    .lock()
                    .ok()
                    .and_then(|slot| slot.clone());
                if webview_policy::decide_navigation(
                    &uri,
                    allowed_origin.as_deref(),
                    allowed_error_url.as_deref(),
                ) == webview_policy::NavigationDecision::Block
                {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut navigation_token,
        )
        .map_err(|error| format!("NavigationStarting guard unavailable: {error}"))?;

        let mut new_window_token = 0_i64;
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let decision = if args.Uri(&mut uri).is_ok() {
                    webview_policy::decide_new_window(&take_pwstr(uri))
                } else {
                    webview_policy::NavigationDecision::Block
                };
                if decision == webview_policy::NavigationDecision::Block {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut new_window_token,
        )
        .map_err(|error| format!("NewWindowRequested guard unavailable: {error}"))?;

        let core4: ICoreWebView2_4 = core
            .cast()
            .map_err(|error| format!("ICoreWebView2_4 unavailable: {error}"))?;
        let download_origin = Arc::clone(&active_origin);
        let mut download_token = 0_i64;
        core4
            .add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let uri = args.DownloadOperation().ok().and_then(|operation| {
                        let mut uri = PWSTR::null();
                        operation.Uri(&mut uri).ok().map(|_| take_pwstr(uri))
                    });
                    let allowed_origin = download_origin.lock().ok().and_then(|slot| slot.clone());
                    let decision = match uri {
                        Some(uri) => {
                            webview_policy::decide_download(&uri, allowed_origin.as_deref())
                        }
                        None => webview_policy::DownloadDecision::BlockExternal,
                    };
                    if decision == webview_policy::DownloadDecision::BlockExternal {
                        args.SetCancel(true)?;
                        args.SetHandled(true)?;
                    }
                    Ok(())
                })),
                &mut download_token,
            )
            .map_err(|error| format!("DownloadStarting guard unavailable: {error}"))?;
        let _ = (navigation_token, new_window_token, download_token);
    }
    Ok(())
}

#[cfg(windows)]
fn inject_cookie_into_webview2(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    cookie: &SessionCookie,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile5, ICoreWebView2_13, COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT,
    };
    use windows_core::{Interface, HSTRING};

    unsafe {
        let core = controller
            .CoreWebView2()
            .map_err(|error| format!("CoreWebView2 unavailable: {error}"))?;
        let core13: ICoreWebView2_13 = core
            .cast()
            .map_err(|error| format!("ICoreWebView2_13 unavailable: {error}"))?;
        let profile = core13
            .Profile()
            .map_err(|error| format!("WebView2 profile unavailable: {error}"))?;
        let profile5: ICoreWebView2Profile5 = profile
            .cast()
            .map_err(|error| format!("ICoreWebView2Profile5 unavailable: {error}"))?;
        let manager = profile5
            .CookieManager()
            .map_err(|error| format!("WebView2 CookieManager unavailable: {error}"))?;
        let name = HSTRING::from(cookie.name());
        let value = HSTRING::from(cookie.value_for_webview_injection());
        let domain = HSTRING::from("127.0.0.1");
        let path = HSTRING::from("/");
        let webview_cookie = manager
            .CreateCookie(&name, &value, &domain, &path)
            .map_err(|error| format!("CreateCookie failed: {error}"))?;
        webview_cookie
            .SetIsHttpOnly(true)
            .map_err(|error| format!("SetIsHttpOnly failed: {error}"))?;
        webview_cookie
            .SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT)
            .map_err(|error| format!("SetSameSite failed: {error}"))?;
        webview_cookie
            .SetIsSecure(cookie.secure())
            .map_err(|error| format!("SetIsSecure failed: {error}"))?;
        manager
            .AddOrUpdateCookie(&webview_cookie)
            .map_err(|error| format!("AddOrUpdateCookie failed: {error}"))?;
    }
    Ok(())
}

fn launch_bootstrapped(
    window: WebviewWindow,
    cookie: SessionCookie,
    clean_url: String,
    allowed_error_data_url: Arc<Mutex<Option<String>>>,
) {
    #[cfg(windows)]
    {
        let dispatch_window = window.clone();
        let navigation_window = window.clone();
        let webview_error_url = Arc::clone(&allowed_error_data_url);
        let dispatched = dispatch_window.with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            match inject_cookie_into_webview2(controller, &cookie) {
                Ok(()) => match tauri::Url::parse(&clean_url) {
                    Ok(url) => {
                        clear_error_data_url(&webview_error_url);
                        let _ = navigation_window.navigate(url);
                    }
                    Err(error) => {
                        let html = render_native_error_html(&BootstrapError::Protocol(format!(
                            "sanitized navigation URL rejected: {error}"
                        )));
                        navigate_to_error_html(&navigation_window, &webview_error_url, &html);
                    }
                },
                Err(reason) => {
                    let html = render_native_error_html(&BootstrapError::Protocol(format!(
                        "WebView2 cookie injection failed: {reason}"
                    )));
                    navigate_to_error_html(&navigation_window, &webview_error_url, &html);
                }
            }
        });
        if let Err(error) = dispatched {
            let html = render_native_error_html(&BootstrapError::Protocol(format!(
                "WebView2 dispatch failed: {error}"
            )));
            navigate_to_error_html(&window, &allowed_error_data_url, &html);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, cookie, clean_url, allowed_error_data_url);
    }
}

fn main() {
    let sidecar_job = match job::JobObject::new_kill_on_close() {
        Ok(job) => job,
        Err(error) => {
            eprintln!("failed to create the sidecar Job Object: {error}");
            std::process::exit(1);
        }
    };
    let mut sidecar_process = Some(sidecar_launch::SidecarProcess {
        job: sidecar_job,
        child: None,
        host_stdin: None,
    });
    let plan = build_startup_plan(std::env::args().skip(1), &mut sidecar_process);
    let active_origin = Arc::new(Mutex::new(None::<String>));
    let allowed_error_data_url = Arc::new(Mutex::new(None::<String>));

    tauri::Builder::default()
        .manage(PendingStartup(Mutex::new(Some(plan))))
        .manage(SidecarJob(Mutex::new(sidecar_process)))
        .manage(CloseHintState {
            shown_hide_hint: AtomicBool::new(false),
        })
        .manage(tray_policy::TrayPolicy::with_stardew_valley())
        .setup(move |app| {
            let window = app
                .get_webview_window(MAIN_WINDOW_LABEL)
                .ok_or_else(|| std::io::Error::other("main WebviewWindow is missing"))?;
            let plan = app
                .state::<PendingStartup>()
                .0
                .lock()
                .map_err(|_| std::io::Error::other("startup plan lock poisoned"))?
                .take();

            build_tray(app)?;
            let window_event_handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    dispatch_tray_intent(
                        &window_event_handle,
                        tray_policy::TrayIntent::CloseWindowX,
                    );
                    let hint = window_event_handle.state::<CloseHintState>();
                    if !hint.shown_hide_hint.swap(true, Ordering::AcqRel) {
                        if let Some(tray) = window_event_handle.tray_by_id(TRAY_ICON_ID) {
                            let _ = tray.set_tooltip(Some(tray_policy::truncate_tooltip(
                                tray_policy::HIDDEN_TO_TRAY_SENTENCE,
                            )));
                        }
                        #[cfg(windows)]
                        {
                            if !show_tray_balloon(
                                &window_event_handle,
                                tray_policy::HIDE_BALLOON_TITLE,
                                tray_policy::HIDE_BALLOON_BODY,
                            ) {
                                eprintln!("托盘气泡提示发送失败，已仅保留托盘图标提示。");
                            }
                        }
                        eprintln!("GameBuddy 已最小化到托盘；右键托盘图标选择“退出”可彻底退出。");
                    }
                }
            });

            install_webview_guards(
                &window,
                Arc::clone(&active_origin),
                Arc::clone(&allowed_error_data_url),
            )?;

            match plan {
                Some(StartupPlan::BootstrapReady { clean_url, cookie }) => {
                    if let Some(origin) = webview_policy::loopback_origin_from_url(&clean_url) {
                        if let Ok(mut slot) = active_origin.lock() {
                            *slot = Some(origin);
                        }
                    }
                    clear_error_data_url(&allowed_error_data_url);
                    launch_bootstrapped(window, cookie, clean_url, allowed_error_data_url)
                }
                Some(StartupPlan::ErrorHtml(html)) => {
                    navigate_to_error_html(&window, &allowed_error_data_url, &html)
                }
                None => {}
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("GameBuddy Tauri spike shell failed to run");
}

#[cfg(test)]
mod tests {
    use super::{build_startup_plan, StartupPlan};

    #[test]
    fn local_placeholder_shell_guides_shortcut_launch_and_tray_quit() {
        let shell = include_str!("../ui/index.html");
        assert!(shell.contains("正在叫醒你的伙伴…"));
        assert!(shell.contains("animation: gb-hint-in 0.6s ease 10s forwards;"));
        assert!(shell.contains("桌面快捷方式"));
        assert!(shell.contains("开始菜单快捷方式"));
        assert!(shell.contains("右下角托盘图标"));
        assert!(shell.contains("右键点击右下角托盘里的 GameBuddy 图标并选择“退出”"));
        assert!(!shell.contains("--card"));
    }

    #[test]
    fn launch_url_fast_path_rejects_missing_value_without_touching_sidecar_startup() {
        let mut slot = None;
        let plan = build_startup_plan(["--launch-url".to_owned()].into_iter(), &mut slot);
        assert!(matches!(plan, StartupPlan::ErrorHtml(html) if html.contains("启动链接无效")));
        assert!(slot.is_none());
    }
}
