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
mod tray_policy;
mod update;
mod voice_supervisor;
mod webview_policy;

use std::sync::{Arc, Mutex};

use bootstrap::{
    parse_launch_url, render_native_error_html, BootstrapClient, BootstrapError, SessionCookie,
};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Manager, WebviewWindow};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "gamebuddy-tray";
const TRAY_OPEN_ID: &str = "tray-open";
const TRAY_START_GAME_ID: &str = "tray-start-stardew-valley";
const TRAY_HIDE_ID: &str = "tray-hide-to-tray";
const TRAY_QUIT_ID: &str = "tray-quit";

enum StartupPlan {
    LocalPlaceholder,
    BootstrapReady {
        clean_url: String,
        cookie: SessionCookie,
    },
    ErrorHtml(String),
}

struct PendingStartup(Mutex<Option<StartupPlan>>);

struct SidecarJob(Mutex<Option<job::JobObject>>);

fn build_startup_plan(args: impl Iterator<Item = String>) -> StartupPlan {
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
        return StartupPlan::LocalPlaceholder;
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

fn navigate_to_html(window: &WebviewWindow, html: &str) {
    if let Ok(url) = tauri::Url::parse(&html_data_url(html)) {
        let _ = window.navigate(url);
    }
}

fn tray_icon_image() -> Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let edge = x == 0 || y == 0 || x == SIZE - 1 || y == SIZE - 1;
            let core = (10..22).contains(&x) && (10..22).contains(&y);
            let pixel = if edge {
                [0x10, 0x2a, 0x43, 0xff]
            } else if core {
                [0x3b, 0xa8, 0xff, 0xff]
            } else {
                [0x1b, 0x4f, 0x7a, 0xff]
            };
            rgba.extend_from_slice(&pixel);
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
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
        let job = self
            .app
            .state::<SidecarJob>()
            .0
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        drop(job);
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
    let open = MenuItem::with_id(app, TRAY_OPEN_ID, "Open", true, None::<&str>)?;
    let start_game = MenuItem::with_id(
        app,
        TRAY_START_GAME_ID,
        "Start Stardew Valley",
        true,
        None::<&str>,
    )?;
    let hide = MenuItem::with_id(app, TRAY_HIDE_ID, "Hide to Tray", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, TRAY_QUIT_ID, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &start_game, &hide, &separator, &quit])?;
    let _tray = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(tray_icon_image())
        .tooltip(tray_policy::truncate_tooltip(tray_policy::DEFAULT_STATUS))
        .menu(&menu)
        .on_menu_event(|app, event| handle_tray_menu(app, event.id().as_ref()))
        .build(app)?;
    Ok(())
}

#[cfg(windows)]
fn install_webview_guards(
    window: &WebviewWindow,
    active_origin: Arc<Mutex<Option<String>>>,
) -> std::io::Result<()> {
    window
        .with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            if let Err(reason) = attach_webview_guards(controller, active_origin) {
                eprintln!("WebView2 security guard setup failed: {reason}");
            }
        })
        .map_err(|error| std::io::Error::other(format!("WebView2 guard dispatch failed: {error}")))
}

#[cfg(not(windows))]
fn install_webview_guards(
    _window: &WebviewWindow,
    _active_origin: Arc<Mutex<Option<String>>>,
) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
fn attach_webview_guards(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    active_origin: Arc<Mutex<Option<String>>>,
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
                if webview_policy::decide_navigation(&uri, allowed_origin.as_deref(), true)
                    == webview_policy::NavigationDecision::Block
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

fn launch_bootstrapped(window: WebviewWindow, cookie: SessionCookie, clean_url: String) {
    #[cfg(windows)]
    {
        let dispatch_window = window.clone();
        let navigation_window = window.clone();
        let dispatched = dispatch_window.with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            match inject_cookie_into_webview2(controller, &cookie) {
                Ok(()) => match tauri::Url::parse(&clean_url) {
                    Ok(url) => {
                        let _ = navigation_window.navigate(url);
                    }
                    Err(error) => {
                        let html = render_native_error_html(&BootstrapError::Protocol(format!(
                            "sanitized navigation URL rejected: {error}"
                        )));
                        navigate_to_html(&navigation_window, &html);
                    }
                },
                Err(reason) => {
                    let html = render_native_error_html(&BootstrapError::Protocol(format!(
                        "WebView2 cookie injection failed: {reason}"
                    )));
                    navigate_to_html(&navigation_window, &html);
                }
            }
        });
        if let Err(error) = dispatched {
            let html = render_native_error_html(&BootstrapError::Protocol(format!(
                "WebView2 dispatch failed: {error}"
            )));
            navigate_to_html(&window, &html);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, cookie, clean_url);
    }
}

fn main() {
    let plan = build_startup_plan(std::env::args().skip(1));
    let sidecar_job = match job::JobObject::new_kill_on_close() {
        Ok(job) => job,
        Err(error) => {
            eprintln!("failed to create the sidecar Job Object: {error}");
            std::process::exit(1);
        }
    };
    let active_origin = Arc::new(Mutex::new(None::<String>));

    tauri::Builder::default()
        .manage(PendingStartup(Mutex::new(Some(plan))))
        .manage(SidecarJob(Mutex::new(Some(sidecar_job))))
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
                }
            });

            install_webview_guards(&window, Arc::clone(&active_origin))?;

            match plan {
                Some(StartupPlan::BootstrapReady { clean_url, cookie }) => {
                    if let Some(origin) = webview_policy::loopback_origin_from_url(&clean_url) {
                        if let Ok(mut slot) = active_origin.lock() {
                            *slot = Some(origin);
                        }
                    }
                    launch_bootstrapped(window, cookie, clean_url)
                }
                Some(StartupPlan::ErrorHtml(html)) => navigate_to_html(&window, &html),
                Some(StartupPlan::LocalPlaceholder) | None => {}
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("GameBuddy Tauri spike shell failed to run");
}
