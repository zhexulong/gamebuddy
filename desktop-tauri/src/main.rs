#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod companion_switch;
mod handoff;
mod instance;
mod job;
mod layout;
mod rollback;
mod runtime_supervisor;
mod tray_policy;
mod update;
mod voice_supervisor;

use std::sync::Mutex;

use bootstrap::{
    parse_launch_url, render_native_error_html, BootstrapClient, BootstrapError, SessionCookie,
};
use tauri::{Manager, WebviewWindow};

enum StartupPlan {
    LocalPlaceholder,
    BootstrapReady {
        clean_url: String,
        cookie: SessionCookie,
    },
    ErrorHtml(String),
}

struct PendingStartup(Mutex<Option<StartupPlan>>);

struct SidecarJob(#[allow(dead_code)] job::JobObject);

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

    tauri::Builder::default()
        .manage(PendingStartup(Mutex::new(Some(plan))))
        .manage(SidecarJob(sidecar_job))
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .ok_or_else(|| std::io::Error::other("main WebviewWindow is missing"))?;
            let plan = app
                .state::<PendingStartup>()
                .0
                .lock()
                .map_err(|_| std::io::Error::other("startup plan lock poisoned"))?
                .take();
            match plan {
                Some(StartupPlan::BootstrapReady { clean_url, cookie }) => {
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
