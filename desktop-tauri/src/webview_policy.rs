#![cfg_attr(not(test), allow(dead_code))]

const LOOPBACK_HOST: &str = "127.0.0.1";
const ERROR_DATA_URL_PREFIX: &str = "data:text/html;charset=utf-8,";
const ALLOWED_DATA_EXPORT_MEDIA_TYPES: [&str; 8] = [
    "application/json",
    "text/plain",
    "text/csv",
    "application/octet-stream",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadDecision {
    AllowLocalExport,
    BlockExternal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    Allow,
    Block,
}

fn strip_prefix_ignore_ascii_case<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    if value.len() >= prefix.len()
        && value.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
    {
        Some(&value[prefix.len()..])
    } else {
        None
    }
}

fn has_control_or_edge_whitespace(uri: &str) -> bool {
    uri.is_empty()
        || uri.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
        || uri
            .as_bytes()
            .first()
            .map(|byte| byte.is_ascii_whitespace())
            .unwrap_or(true)
        || uri
            .as_bytes()
            .last()
            .map(|byte| byte.is_ascii_whitespace())
            .unwrap_or(true)
}

fn split_authority(rest: &str) -> (&str, &str) {
    let authority_end = rest
        .find(|character| matches!(character, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    (&rest[..authority_end], &rest[authority_end..])
}

fn parse_loopback_authority(authority: &str) -> Option<u16> {
    let (host, port) = authority.rsplit_once(':')?;
    if !host.eq_ignore_ascii_case(LOOPBACK_HOST) {
        return None;
    }
    if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let parsed = port.parse::<u16>().ok()?;
    if parsed == 0 || parsed.to_string() != port {
        return None;
    }
    Some(parsed)
}

fn parse_loopback_origin(origin: &str) -> Option<u16> {
    if has_control_or_edge_whitespace(origin) {
        return None;
    }
    let rest = strip_prefix_ignore_ascii_case(origin, "http://")?;
    let (authority, remainder) = split_authority(rest);
    if !remainder.is_empty() {
        return None;
    }
    parse_loopback_authority(authority)
}

fn is_allowed_loopback_navigation(uri: &str, allowed_origin: Option<&str>) -> bool {
    let Some(allowed_port) = allowed_origin.and_then(parse_loopback_origin) else {
        return false;
    };
    let Some(rest) = strip_prefix_ignore_ascii_case(uri, "http://") else {
        return false;
    };
    let (authority, _) = split_authority(rest);
    parse_loopback_authority(authority) == Some(allowed_port)
}

fn data_media_type(uri: &str) -> Option<&str> {
    let header = strip_prefix_ignore_ascii_case(uri, "data:")?;
    let end = header
        .find(|character| character == ';' || character == ',')
        .unwrap_or(header.len());
    let media_type = &header[..end];
    if media_type.is_empty() {
        None
    } else {
        Some(media_type)
    }
}

fn is_allowed_data_export(uri: &str) -> bool {
    let Some(media_type) = data_media_type(uri) else {
        return false;
    };
    ALLOWED_DATA_EXPORT_MEDIA_TYPES
        .iter()
        .any(|allowed| media_type.eq_ignore_ascii_case(allowed))
}

fn is_allowed_blob_download(uri: &str, allowed_origin: Option<&str>) -> bool {
    let Some(allowed_port) = allowed_origin.and_then(parse_loopback_origin) else {
        return false;
    };
    let Some(rest) = strip_prefix_ignore_ascii_case(uri, "blob:") else {
        return false;
    };
    let Some(after_scheme) = strip_prefix_ignore_ascii_case(rest, "http://") else {
        return false;
    };
    let (authority, remainder) = split_authority(after_scheme);
    if parse_loopback_authority(authority) != Some(allowed_port) {
        return false;
    }
    remainder.starts_with('/') && remainder.len() > 1
}

fn is_native_error_data_url(uri: &str) -> bool {
    strip_prefix_ignore_ascii_case(uri, ERROR_DATA_URL_PREFIX).is_some()
}

pub fn decide_download(uri: &str, allowed_origin: Option<&str>) -> DownloadDecision {
    if has_control_or_edge_whitespace(uri) {
        return DownloadDecision::BlockExternal;
    }
    if is_allowed_data_export(uri) || is_allowed_blob_download(uri, allowed_origin) {
        DownloadDecision::AllowLocalExport
    } else {
        DownloadDecision::BlockExternal
    }
}

pub fn loopback_origin_from_url(uri: &str) -> Option<String> {
    if has_control_or_edge_whitespace(uri) {
        return None;
    }
    let rest = strip_prefix_ignore_ascii_case(uri, "http://")?;
    let (authority, _) = split_authority(rest);
    let port = parse_loopback_authority(authority)?;
    Some(format!("http://{LOOPBACK_HOST}:{port}"))
}

pub fn decide_navigation(
    uri: &str,
    allowed_origin: Option<&str>,
    allowed_error_data_url: Option<&str>,
) -> NavigationDecision {
    if has_control_or_edge_whitespace(uri) {
        return NavigationDecision::Block;
    }
    if is_allowed_loopback_navigation(uri, allowed_origin)
        || uri.eq_ignore_ascii_case("about:blank")
        || (allowed_error_data_url == Some(uri) && is_native_error_data_url(uri))
    {
        NavigationDecision::Allow
    } else {
        NavigationDecision::Block
    }
}

pub fn decide_new_window(_uri: &str) -> NavigationDecision {
    NavigationDecision::Block
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "http://127.0.0.1:43111";

    #[test]
    fn download_allows_bounded_data_exports_and_blocks_active_content() {
        let allowed = [
            "data:application/json,%7B%7D",
            "data:application/json;charset=utf-8,%7B%7D",
            "data:text/plain,hello",
            "data:text/plain;charset=utf-8;base64,aGVsbG8=",
            "data:text/csv,a%2Cb%0A1%2C2",
            "data:application/octet-stream;base64,AAEC",
            "data:image/png;base64,iVBORw0KGgo=",
            "data:image/jpeg;base64,/9j/4AAQ",
            "data:image/gif,R0lGODlh",
            "data:image/webp,UklGRg==",
            "DATA:APPLICATION/JSON;CHARSET=UTF-8,%7B%7D",
            "data:text/plain",
        ];
        for uri in allowed {
            assert_eq!(
                decide_download(uri, Some(ORIGIN)),
                DownloadDecision::AllowLocalExport,
                "must allow bounded local export {uri}"
            );
            assert_eq!(
                decide_download(uri, None),
                DownloadDecision::AllowLocalExport,
                "data exports do not need an active origin: {uri}"
            );
        }

        let blocked = [
            "data:text/html,<script>alert(1)</script>",
            "data:text/html;charset=utf-8,<p>hi</p>",
            "data:image/svg+xml,<svg onload='alert(1)'/>",
            "data:image/svg+xml;base64,PHN2Zy8+",
            "data:application/javascript,alert(1)",
            "data:text/javascript,alert(1)",
            "data:application/x-msdownload,AA",
            "data:application/x-sh,AA",
            "data:application/xml,<x/>",
            "data:text/xml,<x/>",
            "data:application/pdf,AA",
            "data:,plain",
            "data:text/html",
            "DATA:TEXT/HTML,<p>x</p>",
            "http://127.0.0.1:43111/file.json",
            "https://github.com/zhexulong/gamebuddy/releases/download/v1/GameBuddy.Setup.exe",
            "HTTPS://example.com/GameBuddy.Setup.exe",
            "HTTP://127.0.0.1:43111/export.json",
            "file:///C:/Users/player/secrets.txt",
            "FILE:///C:/Windows/System32/cmd.exe",
            "ftp://example.com/file.bin",
            "FTP://example.com/file.bin",
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "vbscript:msgbox(1)",
            "about:blank",
            "blob:https://example.com/abc",
            "blob:file:///C:/Users/player/secret",
            "blob:http://127.0.0.1:43112/abc",
            "blob:http://127.0.0.1.evil.com:43111/abc",
            "blob:http://127.0.0.1:43111@evil.com/abc",
            "blob:http://127.0.0.1:43111abc/abc",
            "blob:http://127.0.0.1:43111",
            "blob:http://127.0.0.1:43111/",
            "blob:http://localhost:43111/abc",
            "https:github.com/x",
            "//example.com/x",
            "/relative/file",
            "C:/Users/player/file.json",
            "",
        ];
        for uri in blocked {
            assert_eq!(
                decide_download(uri, Some(ORIGIN)),
                DownloadDecision::BlockExternal,
                "must block external download {uri}"
            );
        }

        assert_eq!(
            decide_download("blob:http://127.0.0.1:43111/uuid-1", None),
            DownloadDecision::BlockExternal
        );
        for invalid_origin in [
            Some("http://127.0.0.1:43112"),
            Some("http://localhost:43111"),
            Some("https://127.0.0.1:43111"),
            Some("http://127.0.0.1"),
            Some("http://127.0.0.1:43111/"),
            Some("http://127.0.0.1:0"),
            Some("http://127.0.0.1:65536"),
            Some("http://127.0.0.1:08080"),
            Some("http://127.0.0.1:43111?x"),
        ] {
            assert_eq!(
                decide_download("blob:http://127.0.0.1:43111/uuid-1", invalid_origin),
                DownloadDecision::BlockExternal,
                "origin must match active loopback origin: {invalid_origin:?}"
            );
        }
    }

    #[test]
    fn download_allows_matching_origin_blobs_including_case_variants() {
        let allowed = [
            "blob:http://127.0.0.1:43111/8a1b2c3d-0000-4000-8000-000000000000",
            "blob:http://127.0.0.1:43111/export.json",
            "BLOB:http://127.0.0.1:43111/export.csv",
            "blob:HTTP://127.0.0.1:43111/export.txt",
            "blob:http://127.0.0.1:43111/a/b?download=1",
        ];
        for uri in allowed {
            assert_eq!(
                decide_download(uri, Some(ORIGIN)),
                DownloadDecision::AllowLocalExport,
                "must allow matching-origin blob download {uri}"
            );
        }

        assert_eq!(
            decide_download(
                "blob:http://127.0.0.1:43111/uuid",
                Some("HTTP://127.0.0.1:43111")
            ),
            DownloadDecision::AllowLocalExport
        );
        assert_eq!(
            decide_download(
                "blob:http://127.0.0.1:43111/uuid",
                Some("http://127.0.0.1:43111/export")
            ),
            DownloadDecision::BlockExternal
        );
        assert_eq!(
            decide_download(
                "blob:http://127.0.0.1:43111/uuid",
                Some("http://127.0.0.1:43111/path")
            ),
            DownloadDecision::BlockExternal
        );
        assert_eq!(
            decide_download("blob:https://127.0.0.1:43111/uuid", Some(ORIGIN)),
            DownloadDecision::BlockExternal
        );
        assert_eq!(
            decide_download("blob:blob:http://127.0.0.1:43111/uuid", Some(ORIGIN)),
            DownloadDecision::BlockExternal
        );
    }

    #[test]
    fn navigation_allows_only_the_exact_active_loopback_origin() {
        let allowed = [
            "http://127.0.0.1:43111",
            "http://127.0.0.1:43111/",
            "http://127.0.0.1:43111/index.html",
            "http://127.0.0.1:43111/bootstrap?token=opaque#section",
            "http://127.0.0.1:43111/a/b/c/",
            "HTTP://127.0.0.1:43111/path",
            "http://127.0.0.1:43111?query-only",
            "http://127.0.0.1:43111#fragment-only",
        ];
        for uri in allowed {
            assert_eq!(
                decide_navigation(uri, Some(ORIGIN), None),
                NavigationDecision::Allow,
                "must allow active loopback navigation {uri}"
            );
        }

        let blocked = [
            "http://127.0.0.1:43112/path",
            "http://127.0.0.1:1/path",
            "http://127.0.0.1/path",
            "http://127.0.0.1:43111.evil.com/path",
            "http://127.0.0.1.evil.com:43111/path",
            "http://127.0.0.1:43111@evil.com/path",
            "http://user@127.0.0.1:43111/path",
            "http://127.0.0.1:43111\\@evil.com/path",
            "http://127.0.0.1:43111%2f@evil.com/path",
            "http://localhost:43111/path",
            "http://[::1]:43111/path",
            "https://127.0.0.1:43111/path",
            "HTTPS://127.0.0.1:43111/path",
            "http://example.com/",
            "https://example.com/",
            "file:///C:/Users/player/index.html",
            "javascript:alert(1)",
            "vbscript:msgbox(1)",
            "data:text/html,<p>not allowed</p>",
            "data:image/svg+xml,<svg/>",
            "blob:http://127.0.0.1:43111/uuid",
            "ftp://127.0.0.1:43111/path",
            "//127.0.0.1:43111/path",
            "127.0.0.1:43111/path",
            "",
        ];
        for uri in blocked {
            assert_eq!(
                decide_navigation(uri, Some(ORIGIN), None),
                NavigationDecision::Block,
                "must block navigation {uri}"
            );
        }

        let error_page = "data:text/html;charset=utf-8,%3Chtml%3Eerror%3C/html%3E";
        for invalid_origin in [
            None,
            Some("http://127.0.0.1:43112"),
            Some("http://127.0.0.1"),
            Some("https://127.0.0.1:43111"),
            Some("http://localhost:43111"),
            Some("http://127.0.0.1:0"),
            Some("http://127.0.0.1:65536"),
            Some("http://127.0.0.1:08080"),
            Some("http://127.0.0.1:43111/"),
            Some("http://127.0.0.1:43111?x"),
        ] {
            assert_eq!(
                decide_navigation(
                    "http://127.0.0.1:43111/path",
                    invalid_origin,
                    Some(error_page)
                ),
                NavigationDecision::Block,
                "must require a valid active loopback origin: {invalid_origin:?}"
            );
        }
    }

    #[test]
    fn navigation_allows_about_blank_and_native_error_page_only_when_permitted() {
        let error_page = "data:text/html;charset=utf-8,%3Chtml%3Eerror%3C/html%3E";
        for allowed_error in [None, Some(error_page)] {
            assert_eq!(
                decide_navigation("about:blank", None, allowed_error),
                NavigationDecision::Allow
            );
            assert_eq!(
                decide_navigation("ABOUT:BLANK", None, allowed_error),
                NavigationDecision::Allow
            );
        }

        assert_eq!(
            decide_navigation(error_page, None, Some(error_page)),
            NavigationDecision::Allow
        );
        assert_eq!(
            decide_navigation(error_page, Some(ORIGIN), Some(error_page)),
            NavigationDecision::Allow
        );
        assert_eq!(
            decide_navigation(error_page, None, None),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(error_page, Some(ORIGIN), None),
            NavigationDecision::Block
        );

        for blocked_data in [
            "data:text/html,<p>arbitrary</p>",
            "data:text/html;charset=utf-8x,<p>x</p>",
            "data:text/plain,hello",
            "data:application/json,%7B%7D",
            "data:image/png;base64,AA==",
            "data:image/svg+xml,<svg/>",
            "DATA:TEXT/HTML,<p>x</p>",
        ] {
            assert_eq!(
                decide_navigation(blocked_data, Some(ORIGIN), Some(error_page)),
                NavigationDecision::Block,
                "must block non-native data navigation {blocked_data}"
            );
        }
    }

    #[test]
    fn navigation_blocks_arbitrary_error_data_url_unless_exact_url_is_stored() {
        let expected = "data:text/html;charset=utf-8,%3Chtml%3Ememory%3C/html%3E";
        let forged = "data:text/html;charset=utf-8,%3Cscript%3Efake%3C/script%3E";
        assert_eq!(
            decide_navigation(forged, None, None),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(forged, Some(ORIGIN), None),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(forged, None, Some(expected)),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(forged, Some(ORIGIN), Some(expected)),
            NavigationDecision::Block
        );
        let extended = format!("{expected}%3Cscript%3Efake%3C/script%3E");
        assert_eq!(
            decide_navigation(&extended, None, Some(expected)),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(forged, None, Some(forged.to_ascii_uppercase().as_str())),
            NavigationDecision::Block
        );
        assert_eq!(
            decide_navigation(expected, None, Some(expected)),
            NavigationDecision::Allow
        );
    }

    #[test]
    fn new_windows_are_always_denied() {
        let candidates = [
            "http://127.0.0.1:43111/path",
            "https://example.com/",
            "https://github.com/zhexulong/gamebuddy/releases/download/v0.1.0/GameBuddy.Setup.exe",
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
            "vbscript:msgbox(1)",
            "about:blank",
            "data:text/html;charset=utf-8,%3Chtml%3E%3C/html%3E",
            "blob:http://127.0.0.1:43111/uuid",
            "",
        ];
        for uri in candidates {
            assert_eq!(
                decide_new_window(uri),
                NavigationDecision::Block,
                "must always deny new window {uri}"
            );
        }
    }

    #[test]
    fn loopback_origin_from_url_extracts_only_canonical_loopback_http_origins() {
        assert_eq!(
            loopback_origin_from_url("http://127.0.0.1:43111/bootstrap?x=1#y").as_deref(),
            Some("http://127.0.0.1:43111")
        );
        assert_eq!(
            loopback_origin_from_url("http://127.0.0.1:43111").as_deref(),
            Some("http://127.0.0.1:43111")
        );
        assert_eq!(
            loopback_origin_from_url("HTTP://127.0.0.1:43111/path").as_deref(),
            Some("http://127.0.0.1:43111")
        );
        for rejected in [
            "",
            "https://127.0.0.1:43111/path",
            "http://localhost:43111/path",
            "http://127.0.0.1/path",
            "http://127.0.0.1:0/path",
            "http://127.0.0.1:65536/path",
            "http://127.0.0.1:08080/path",
            "http://127.0.0.1:43111@evil.com/path",
            "http://127.0.0.1:43111evil/path",
            "http://127.0.0.1.evil.com:43111/path",
            "file:///C:/Users/player/index.html",
            "about:blank",
        ] {
            assert_eq!(
                loopback_origin_from_url(rejected),
                None,
                "must not derive an origin from {rejected}"
            );
        }
    }
}
