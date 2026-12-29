use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

pub(crate) const COMPOSED_PROFILE: &str = "composed-reference-game";
pub(crate) const SESSION_COOKIE_NAME: &str = "gb_composed_reference_game_session";

const BOOTSTRAP_PATH: &str = "/api/composed-reference-game/v1/bootstrap";
const BOOTSTRAP_CAUSE_HEADER: &str = "x-gamebuddy-bootstrap-cause";
const MAX_URL_BYTES: usize = 2048;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_DIAGNOSTIC_FIELD_BYTES: usize = 256;
const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_IO_TIMEOUT: Duration = Duration::from_secs(15);

fn is_bootstrap_token(value: &str) -> bool {
    (22..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

fn is_safe_profile(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LaunchUrlError {
    Malformed(&'static str),
    SchemeNotHttp,
    NonLoopbackHost,
    UserInfoNotAllowed,
    InvalidPort,
    DefaultPortNotAllowed,
    QueryNotAllowed,
    PathNotAllowed,
    MalformedFragment,
    InvalidProfile,
    InvalidBootToken,
}

impl fmt::Display for LaunchUrlError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(reason) => write!(formatter, "malformed launch URL: {reason}"),
            Self::SchemeNotHttp => write!(formatter, "launch URL must use the http scheme"),
            Self::NonLoopbackHost => {
                write!(formatter, "launch URL host must be exactly 127.0.0.1")
            }
            Self::UserInfoNotAllowed => {
                write!(formatter, "launch URL must not contain userinfo")
            }
            Self::InvalidPort => write!(formatter, "launch URL port must be an explicit u16"),
            Self::DefaultPortNotAllowed => {
                write!(formatter, "launch URL port must be a non-default port")
            }
            Self::QueryNotAllowed => write!(formatter, "launch URL must not contain a query"),
            Self::PathNotAllowed => {
                write!(formatter, "launch URL path must be empty or root")
            }
            Self::MalformedFragment => {
                write!(
                    formatter,
                    "launch URL fragment must be profile=<id>&boot=<token>"
                )
            }
            Self::InvalidProfile => write!(formatter, "launch URL profile is not whitelisted"),
            Self::InvalidBootToken => write!(formatter, "launch URL boot token shape is invalid"),
        }
    }
}

impl std::error::Error for LaunchUrlError {}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct LaunchUrl {
    port: u16,
    profile: String,
    bootstrap_token: String,
    origin: String,
    clean_url: String,
}

impl fmt::Debug for LaunchUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("LaunchUrl")
            .field("port", &self.port)
            .field("profile", &self.profile)
            .field("bootstrap_token", &"<redacted>")
            .field("origin", &self.origin)
            .field("clean_url", &self.clean_url)
            .finish()
    }
}

impl LaunchUrl {
    pub(crate) fn port(&self) -> u16 {
        self.port
    }

    pub(crate) fn profile(&self) -> &str {
        &self.profile
    }

    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    pub(crate) fn clean_url(&self) -> &str {
        &self.clean_url
    }

    pub(crate) fn raw_url_for_dev_browser_hook(&self) -> String {
        format!(
            "http://127.0.0.1:{}/#profile={}&boot={}",
            self.port, self.profile, self.bootstrap_token
        )
    }
}

pub(crate) fn parse_launch_url(input: &str) -> Result<LaunchUrl, LaunchUrlError> {
    if input.is_empty() || input.len() > MAX_URL_BYTES {
        return Err(LaunchUrlError::Malformed("invalid length"));
    }
    if input.bytes().any(|byte| byte <= 0x20 || byte == 0x7f) {
        return Err(LaunchUrlError::Malformed(
            "whitespace or control characters",
        ));
    }

    let (base, fragment) = input
        .split_once('#')
        .ok_or(LaunchUrlError::MalformedFragment)?;
    if fragment.contains('#') {
        return Err(LaunchUrlError::MalformedFragment);
    }
    if base.contains('?') {
        return Err(LaunchUrlError::QueryNotAllowed);
    }
    if base.contains('@') {
        return Err(LaunchUrlError::UserInfoNotAllowed);
    }

    let rest = base
        .strip_prefix("http://")
        .ok_or(LaunchUrlError::SchemeNotHttp)?;
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, "/"),
    };
    if path != "/" {
        return Err(LaunchUrlError::PathNotAllowed);
    }

    let (host, port_text) = authority
        .split_once(':')
        .ok_or(LaunchUrlError::InvalidPort)?;
    if host != "127.0.0.1" {
        return Err(LaunchUrlError::NonLoopbackHost);
    }
    if port_text.is_empty() || !port_text.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(LaunchUrlError::InvalidPort);
    }
    let port = port_text
        .parse::<u16>()
        .map_err(|_| LaunchUrlError::InvalidPort)?;
    if port == 0 || port == 80 {
        return Err(LaunchUrlError::DefaultPortNotAllowed);
    }

    let mut parts = fragment.split('&');
    let profile_part = parts.next().ok_or(LaunchUrlError::MalformedFragment)?;
    let boot_part = parts.next().ok_or(LaunchUrlError::MalformedFragment)?;
    if parts.next().is_some() {
        return Err(LaunchUrlError::MalformedFragment);
    }
    let profile = profile_part
        .strip_prefix("profile=")
        .ok_or(LaunchUrlError::MalformedFragment)?;
    let bootstrap_token = boot_part
        .strip_prefix("boot=")
        .ok_or(LaunchUrlError::MalformedFragment)?;
    if !is_safe_profile(profile) {
        return Err(LaunchUrlError::InvalidProfile);
    }
    if !is_bootstrap_token(bootstrap_token) {
        return Err(LaunchUrlError::InvalidBootToken);
    }

    let origin = format!("http://127.0.0.1:{port}");
    let clean_url = format!("{origin}/#profile={profile}");
    Ok(LaunchUrl {
        port,
        profile: profile.to_owned(),
        bootstrap_token: bootstrap_token.to_owned(),
        origin,
        clean_url,
    })
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct SessionCookie {
    name: String,
    value: String,
    secure: bool,
}

impl fmt::Debug for SessionCookie {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SessionCookie")
            .field("name", &self.name)
            .field("value", &"<redacted>")
            .field("http_only", &true)
            .field("same_site", &"Strict")
            .field("path", &"/")
            .field("secure", &self.secure)
            .finish()
    }
}

impl SessionCookie {
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn value_for_webview_injection(&self) -> &str {
        &self.value
    }

    pub(crate) fn secure(&self) -> bool {
        self.secure
    }

    #[cfg(test)]
    pub(crate) fn dummy_for_test() -> Self {
        Self {
            name: "sid".to_owned(),
            value: "token".to_owned(),
            secure: false,
        }
    }
}

fn is_cookie_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

fn parse_set_cookie(raw: &str) -> Result<SessionCookie, BootstrapError> {
    if raw.len() > 4096 || raw.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie contains a control character or exceeds the length bound".to_owned(),
        ));
    }

    let mut segments = raw.split(';');
    let pair = segments
        .next()
        .ok_or_else(|| BootstrapError::CookiePolicy("Set-Cookie has no cookie-pair".to_owned()))?
        .trim();
    let (name, value) = pair.split_once('=').ok_or_else(|| {
        BootstrapError::CookiePolicy("Set-Cookie cookie-pair has no separator".to_owned())
    })?;
    if name.is_empty() || !name.bytes().all(is_cookie_name_byte) {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie name is not a valid token".to_owned(),
        ));
    }
    if name != SESSION_COOKIE_NAME {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie name does not match the composed session cookie".to_owned(),
        ));
    }
    if value.is_empty()
        || value
            .bytes()
            .any(|byte| byte <= 0x20 || byte >= 0x7f || byte == b';' || byte == b',')
    {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie value shape is invalid".to_owned(),
        ));
    }

    let mut http_only = false;
    let mut same_site_strict = false;
    let mut path_root = false;
    let mut secure = false;

    for segment in segments {
        let attribute = segment.trim();
        if attribute.is_empty() {
            continue;
        }
        let (attribute_name, attribute_value) = match attribute.split_once('=') {
            Some((name, value)) => (name.trim(), Some(value.trim())),
            None => (attribute, None),
        };
        match attribute_name.to_ascii_lowercase().as_str() {
            "httponly" if attribute_value.is_none() => {
                if http_only {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie repeats HttpOnly".to_owned(),
                    ));
                }
                http_only = true;
            }
            "samesite" => {
                let value = attribute_value.ok_or_else(|| {
                    BootstrapError::CookiePolicy("Set-Cookie SameSite has no value".to_owned())
                })?;
                if same_site_strict {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie repeats SameSite".to_owned(),
                    ));
                }
                if !value.eq_ignore_ascii_case("strict") {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie SameSite must be Strict".to_owned(),
                    ));
                }
                same_site_strict = true;
            }
            "path" => {
                let value = attribute_value.ok_or_else(|| {
                    BootstrapError::CookiePolicy("Set-Cookie Path has no value".to_owned())
                })?;
                if path_root {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie repeats Path".to_owned(),
                    ));
                }
                if value != "/" {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie Path must be /".to_owned(),
                    ));
                }
                path_root = true;
            }
            "secure" if attribute_value.is_none() => {
                if secure {
                    return Err(BootstrapError::CookiePolicy(
                        "Set-Cookie repeats Secure".to_owned(),
                    ));
                }
                secure = true;
            }
            _ => {
                return Err(BootstrapError::CookiePolicy(format!(
                    "Set-Cookie attribute is not allowed: {}",
                    attribute_name
                        .chars()
                        .take(32)
                        .map(|character| if character.is_ascii_graphic() {
                            character
                        } else {
                            '?'
                        })
                        .collect::<String>()
                )));
            }
        }
    }

    if !http_only {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie is missing HttpOnly".to_owned(),
        ));
    }
    if !same_site_strict {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie is missing SameSite=Strict".to_owned(),
        ));
    }
    if !path_root {
        return Err(BootstrapError::CookiePolicy(
            "Set-Cookie is missing Path=/".to_owned(),
        ));
    }

    Ok(SessionCookie {
        name: name.to_owned(),
        value: value.to_owned(),
        secure,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BootstrapRefusal {
    pub(crate) status: u16,
    pub(crate) code: Option<String>,
    pub(crate) body_cause: Option<String>,
    pub(crate) problem_cause: Option<String>,
    pub(crate) header_cause: Option<String>,
}

impl BootstrapRefusal {
    pub(crate) fn effective_cause(&self) -> Option<&str> {
        self.header_cause
            .as_deref()
            .or(self.body_cause.as_deref())
            .or(self.problem_cause.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BootstrapError {
    LaunchUrl(LaunchUrlError),
    Transport(String),
    Protocol(String),
    Refused(BootstrapRefusal),
    CookiePolicy(String),
}

impl fmt::Display for BootstrapError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LaunchUrl(error) => write!(formatter, "launch URL rejected: {error}"),
            Self::Transport(reason) => write!(formatter, "bootstrap transport failed: {reason}"),
            Self::Protocol(reason) => {
                write!(formatter, "bootstrap response protocol error: {reason}")
            }
            Self::Refused(refusal) => write!(
                formatter,
                "bootstrap refused with HTTP {} (code={}, body_cause={}, problem_cause={}, header_cause={})",
                refusal.status,
                refusal.code.as_deref().unwrap_or("<absent>"),
                refusal.body_cause.as_deref().unwrap_or("<absent>"),
                refusal.problem_cause.as_deref().unwrap_or("<absent>"),
                refusal.header_cause.as_deref().unwrap_or("<absent>")
            ),
            Self::CookiePolicy(reason) => {
                write!(formatter, "bootstrap session cookie rejected: {reason}")
            }
        }
    }
}

impl std::error::Error for BootstrapError {}

impl From<LaunchUrlError> for BootstrapError {
    fn from(error: LaunchUrlError) -> Self {
        Self::LaunchUrl(error)
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct BootstrapSession {
    pub(crate) status: u16,
    pub(crate) clean_url: String,
    pub(crate) cookie: SessionCookie,
}

impl fmt::Debug for BootstrapSession {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BootstrapSession")
            .field("status", &self.status)
            .field("clean_url", &self.clean_url)
            .field("cookie", &self.cookie)
            .finish()
    }
}

#[derive(Clone)]
pub(crate) struct BootstrapClient {
    connect_timeout: Duration,
    io_timeout: Duration,
}

impl fmt::Debug for BootstrapClient {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BootstrapClient")
            .field("connect_timeout", &self.connect_timeout)
            .field("io_timeout", &self.io_timeout)
            .field("proxy", &"disabled")
            .finish()
    }
}

impl BootstrapClient {
    pub(crate) fn no_proxy() -> Self {
        Self {
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            io_timeout: DEFAULT_IO_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_timeouts(connect_timeout: Duration, io_timeout: Duration) -> Self {
        Self {
            connect_timeout,
            io_timeout,
        }
    }

    pub(crate) fn bootstrap(&self, launch: &LaunchUrl) -> Result<BootstrapSession, BootstrapError> {
        let address = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), launch.port);
        let mut stream =
            TcpStream::connect_timeout(&address, self.connect_timeout).map_err(|error| {
                BootstrapError::Transport(format!(
                    "connect to loopback port {} failed ({})",
                    launch.port,
                    error.kind()
                ))
            })?;
        let _ = stream.set_read_timeout(Some(self.io_timeout));
        let _ = stream.set_write_timeout(Some(self.io_timeout));
        let _ = stream.set_nodelay(true);

        let host_header = format!("127.0.0.1:{}", launch.port);
        let body = format!(
            "{{\"apiVersion\":1,\"bootstrapToken\":\"{}\"}}",
            launch.bootstrap_token
        );
        let request = format!(
            "POST {BOOTSTRAP_PATH} HTTP/1.1\r\nHost: {host_header}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}",
            origin = launch.origin,
            length = body.len(),
            body = body
        );
        stream.write_all(request.as_bytes()).map_err(|error| {
            BootstrapError::Transport(format!("write request failed ({})", error.kind()))
        })?;
        stream.flush().map_err(|error| {
            BootstrapError::Transport(format!("flush request failed ({})", error.kind()))
        })?;

        let response = read_http_response(stream)?;
        if response.status != 200 {
            let refusal = classify_refusal(&response);
            return Err(BootstrapError::Refused(refusal));
        }

        let set_cookie_headers = response.headers_named("set-cookie");
        if set_cookie_headers.len() != 1 {
            return Err(BootstrapError::CookiePolicy(format!(
                "expected exactly one Set-Cookie header, received {}",
                set_cookie_headers.len()
            )));
        }
        let cookie = parse_set_cookie(set_cookie_headers[0])?;

        Ok(BootstrapSession {
            status: response.status,
            clean_url: launch.clean_url.clone(),
            cookie,
        })
    }
}

struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn headers_named(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(header_name, _)| header_name == name)
            .map(|(_, value)| value.as_str())
            .collect()
    }

    fn header_first(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(header_name, _)| header_name == name)
            .map(|(_, value)| value.as_str())
    }
}

fn read_crlf_line<R: BufRead>(reader: &mut R) -> Result<String, BootstrapError> {
    let mut line = Vec::new();
    let read = reader.read_until(b'\n', &mut line).map_err(|error| {
        BootstrapError::Transport(format!("read response failed ({})", error.kind()))
    })?;
    if read == 0 {
        return Err(BootstrapError::Protocol(
            "response ended before a complete line".to_owned(),
        ));
    }
    if line.len() > MAX_HEADER_BYTES {
        return Err(BootstrapError::Protocol(
            "response line exceeds header bound".to_owned(),
        ));
    }
    if line.last() == Some(&b'\n') {
        line.pop();
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    String::from_utf8(line)
        .map_err(|_| BootstrapError::Protocol("response line is not UTF-8".to_owned()))
}

fn read_http_response(stream: TcpStream) -> Result<HttpResponse, BootstrapError> {
    let mut reader = BufReader::new(stream);
    let status_line = read_crlf_line(&mut reader)?;
    let mut status_parts = status_line.split_whitespace();
    let version = status_parts.next().unwrap_or("");
    if version != "HTTP/1.1" && version != "HTTP/1.0" {
        return Err(BootstrapError::Protocol(
            "response status line has an unsupported version".to_owned(),
        ));
    }
    let status = status_parts
        .next()
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|value| (100..=599).contains(value))
        .ok_or_else(|| {
            BootstrapError::Protocol("response status line has no valid status code".to_owned())
        })?;

    let mut headers = Vec::new();
    let mut header_bytes = status_line.len();
    loop {
        let line = read_crlf_line(&mut reader)?;
        if line.is_empty() {
            break;
        }
        header_bytes += line.len() + 2;
        if header_bytes > MAX_HEADER_BYTES {
            return Err(BootstrapError::Protocol(
                "response headers exceed the header bound".to_owned(),
            ));
        }
        if line.starts_with(' ') || line.starts_with('\t') {
            return Err(BootstrapError::Protocol(
                "obsolete folded response header is not accepted".to_owned(),
            ));
        }
        let (name, value) = line.split_once(':').ok_or_else(|| {
            BootstrapError::Protocol("response header has no separator".to_owned())
        })?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(BootstrapError::Protocol(
                "response header name is invalid".to_owned(),
            ));
        }
        headers.push((name.to_ascii_lowercase(), value.trim().to_owned()));
    }

    let response_head = HttpResponse {
        status,
        headers,
        body: Vec::new(),
    };

    let body = if (100..200).contains(&status) || status == 204 || status == 304 {
        Vec::new()
    } else if response_head
        .header_first("transfer-encoding")
        .map(|value| {
            value
                .split(',')
                .any(|coding| coding.trim().eq_ignore_ascii_case("chunked"))
        })
        .unwrap_or(false)
    {
        read_chunked_body(&mut reader)?
    } else if let Some(content_length) = response_head.header_first("content-length") {
        let length = content_length.parse::<usize>().map_err(|_| {
            BootstrapError::Protocol("response Content-Length is invalid".to_owned())
        })?;
        if length > MAX_BODY_BYTES {
            return Err(BootstrapError::Protocol(
                "response body exceeds the body bound".to_owned(),
            ));
        }
        let mut body = vec![0_u8; length];
        reader.read_exact(&mut body).map_err(|error| {
            BootstrapError::Transport(format!("read response body failed ({})", error.kind()))
        })?;
        body
    } else {
        let mut body = Vec::new();
        reader
            .by_ref()
            .take((MAX_BODY_BYTES + 1) as u64)
            .read_to_end(&mut body)
            .map_err(|error| {
                BootstrapError::Transport(format!("read response body failed ({})", error.kind()))
            })?;
        if body.len() > MAX_BODY_BYTES {
            return Err(BootstrapError::Protocol(
                "response body exceeds the body bound".to_owned(),
            ));
        }
        body
    };

    Ok(HttpResponse {
        status: response_head.status,
        headers: response_head.headers,
        body,
    })
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, BootstrapError> {
    let mut body = Vec::new();
    loop {
        let size_line = read_crlf_line(reader)?;
        let size_text = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16)
            .map_err(|_| BootstrapError::Protocol("chunk size is invalid".to_owned()))?;
        if size == 0 {
            loop {
                let trailer = read_crlf_line(reader)?;
                if trailer.is_empty() {
                    break;
                }
            }
            break;
        }
        if body.len().saturating_add(size) > MAX_BODY_BYTES {
            return Err(BootstrapError::Protocol(
                "chunked response body exceeds the body bound".to_owned(),
            ));
        }
        let start = body.len();
        body.resize(start + size, 0);
        reader.read_exact(&mut body[start..]).map_err(|error| {
            BootstrapError::Transport(format!("read response chunk failed ({})", error.kind()))
        })?;
        let mut terminator = [0_u8; 2];
        reader.read_exact(&mut terminator).map_err(|error| {
            BootstrapError::Transport(format!("read chunk terminator failed ({})", error.kind()))
        })?;
        if &terminator != b"\r\n" {
            return Err(BootstrapError::Protocol(
                "chunk is not terminated by CRLF".to_owned(),
            ));
        }
    }
    Ok(body)
}

fn bounded_diagnostic(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > MAX_DIAGNOSTIC_FIELD_BYTES
        || value.chars().any(|character| !character.is_ascii_graphic())
    {
        return None;
    }
    Some(value.to_owned())
}

fn classify_refusal(response: &HttpResponse) -> BootstrapRefusal {
    let mut code = None;
    let mut body_cause = None;
    let mut problem_cause = None;
    if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&response.body)
        && let Some(object) = value.as_object()
    {
        code = object
            .get("code")
            .and_then(|field| field.as_str())
            .and_then(bounded_diagnostic);
        body_cause = object
            .get("cause")
            .and_then(|field| field.as_str())
            .and_then(bounded_diagnostic);
        problem_cause = object
            .get("problem")
            .and_then(|field| field.as_object())
            .and_then(|problem| problem.get("cause"))
            .and_then(|field| field.as_str())
            .and_then(bounded_diagnostic);
    }
    let header_cause = response
        .header_first(BOOTSTRAP_CAUSE_HEADER)
        .and_then(bounded_diagnostic);
    BootstrapRefusal {
        status: response.status,
        code,
        body_cause,
        problem_cause,
        header_cause,
    }
}

fn html_escape(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(character),
        }
    }
    escaped
}

pub(crate) fn render_native_error_html(error: &BootstrapError) -> String {
    let mut rows: Vec<(&'static str, String)> = Vec::new();
    let (heading, lead) = match error {
        BootstrapError::Refused(refusal) => {
            let error_code = match &refusal.code {
                Some(code) => format!("HTTP {} · {}", refusal.status, code),
                None => format!("HTTP {}", refusal.status),
            };
            rows.push(("错误代码", error_code));
            rows.push(("HTTP 状态", refusal.status.to_string()));
            if let Some(code) = &refusal.code {
                rows.push(("响应代码", code.clone()));
            }
            if let Some(cause) = &refusal.body_cause {
                rows.push(("服务返回原因（body cause）", cause.clone()));
            }
            if let Some(cause) = &refusal.problem_cause {
                rows.push(("错误细分（problem.cause）", cause.clone()));
            }
            if let Some(cause) = &refusal.header_cause {
                rows.push(("响应头原因（x-gamebuddy-bootstrap-cause）", cause.clone()));
            }
            if let Some(cause) = refusal.effective_cause() {
                rows.push(("主要病因（effective cause）", cause.to_owned()));
            } else {
                rows.push(("原因（cause）", "未指定（unspecified）".to_owned()));
            }
            (
                "本地会话启动被拒绝",
                "本地服务拒绝了本次会话启动请求，应用已停止加载，未更改任何数据。",
            )
        }
        BootstrapError::LaunchUrl(url_error) => {
            rows.push(("错误代码", "launch_url_invalid".to_owned()));
            rows.push(("launch URL", url_error.to_string()));
            (
                "启动链接无效",
                "应用收到的启动链接格式不符合要求，已停止加载以保护你的数据。",
            )
        }
        BootstrapError::Transport(reason) => {
            rows.push(("错误代码", "transport_failed".to_owned()));
            rows.push(("transport", reason.clone()));
            (
                "无法连接本地服务",
                "未能连接到本机的 GameBuddy 服务，请确认程序已正常启动后重新尝试。",
            )
        }
        BootstrapError::Protocol(reason) => {
            rows.push(("错误代码", "protocol_error".to_owned()));
            rows.push(("protocol", reason.clone()));
            (
                "本地服务响应异常",
                "本地服务返回了无法识别的响应，应用已中止加载以避免显示错误内容。",
            )
        }
        BootstrapError::CookiePolicy(reason) => {
            rows.push(("错误代码", "cookie_policy_rejected".to_owned()));
            rows.push(("cookie policy", reason.clone()));
            (
                "会话凭证校验未通过",
                "本地服务返回的会话凭证不符合安全要求。应用没有写入无效凭证，也没有跳转页面。",
            )
        }
    };

    render_error_page(heading, lead, &rows)
}

pub(crate) fn render_error_page(
    heading: &str,
    lead: &str,
    rows: &[(&'static str, String)],
) -> String {
    let mut html = String::from(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\
         <title>GameBuddy · 无法启动会话</title>\
         <style>\
         :root{--bg:#131518;--card:#202226;--fg:#f1f2f5;--sec:#c4c7cd;--muted:#969aa0;\
         --border:rgba(214,224,240,.10);--chip-bg:#1a1c1f;--chip-border:rgba(214,224,240,.10);\
         --tone:#e38383;--tone-ink:#eab0b0;--tone-bg:rgba(227,131,131,.10);--tone-border:rgba(227,131,131,.26);\
         --shadow:0 12px 32px rgba(0,0,0,.38);color-scheme:dark light}\
         @media(prefers-color-scheme:light){:root{--bg:#f8f9fa;--card:#ffffff;--fg:#1c1e22;--sec:#474a51;\
         --muted:#5f636a;--border:rgba(0,0,0,.08);--chip-bg:#f1f3f5;--chip-border:rgba(0,0,0,.08);\
         --tone:#a32424;--tone-ink:#7f1d1d;--tone-bg:rgba(163,36,36,.07);--tone-border:rgba(163,36,36,.20);\
         --shadow:0 1px 3px rgba(0,0,0,.05),0 8px 16px -4px rgba(0,0,0,.02)}}\
         *,*::before,*::after{box-sizing:border-box}\
         html,body{margin:0;padding:0;height:100%;min-height:100dvh;background:var(--bg);color:var(--fg);\
         font-family:ui-sans-serif,system-ui,-apple-system,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif;\
         line-height:1.55;-webkit-font-smoothing:antialiased}\
         body{display:flex;align-items:center;justify-content:center;padding:24px}\
         .card{width:100%;max-width:520px;background:var(--card);border:1px solid var(--border);\
         border-radius:14px;box-shadow:var(--shadow);padding:28px}\
         .top{display:flex;align-items:center;gap:12px;margin-bottom:20px}\
         .mark{width:36px;height:36px;flex:0 0 auto;display:block}\
         .brand{font-size:14px;font-weight:600;color:var(--fg);line-height:1.2}\
         .pill{margin-inline-start:auto;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;\
         border-radius:999px;font-size:12px;font-weight:600;color:var(--tone-ink);\
         background:var(--tone-bg);border:1px solid var(--tone-border);white-space:nowrap}\
         .dot{width:6px;height:6px;border-radius:50%;background:var(--tone)}\
         .summary h1{margin:0 0 8px;font-size:18px;font-weight:600;line-height:1.35;letter-spacing:-.01em}\
         .lead{margin:0 0 18px;font-size:13.5px;color:var(--sec);line-height:1.65}\
         .actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin:0 0 18px}\
         .copy-button{cursor:pointer;font:inherit;font-size:12.5px;font-weight:600;color:var(--fg);\
         background:var(--chip-bg);border:1px solid var(--chip-border);border-radius:8px;padding:8px 12px;\
         min-height:44px}\
         .copy-button:hover{border-color:var(--tone-border)}\
         .copy-button:focus-visible{outline:2px solid #dcae64;outline-offset:3px}\
         @media(prefers-color-scheme:light){.copy-button:focus-visible{outline-color:#6f4d10}}\
         .copy-status{font-size:12px;color:var(--muted)}\
         .diag-source{position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none}\
         .steps{margin:0 0 20px;padding:14px 16px 14px 36px;border-top:1px solid var(--border);\
         border-bottom:1px solid var(--border);list-style:decimal;display:flex;flex-direction:column;gap:8px;\
         font-size:13px;color:var(--sec)}\
         .steps li{display:list-item;padding-inline-start:2px}\
         .steps li::marker{color:var(--muted);font-weight:600;font-size:12px}\
         details{margin-top:4px}\
         summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--muted);padding:6px 0;\
         min-height:44px;list-style:none;display:flex;align-items:center;gap:6px;user-select:none}\
         summary::-webkit-details-marker{display:none}\
         summary::before{content:\"\";width:6px;height:6px;border-right:1.5px solid currentColor;\
         border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform .15s ease}\
         details[open]>summary::before{transform:rotate(45deg)}\
         summary:focus-visible{outline:2px solid #dcae64;outline-offset:3px;border-radius:4px}\
         @media(prefers-color-scheme:light){summary:focus-visible{outline-color:#6f4d10}}\
         dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 16px;\
         margin:10px 0 0;padding:12px 14px;border-radius:8px;background:var(--chip-bg);\
         border:1px solid var(--chip-border);font-size:12px}\
         dt{color:var(--muted);font-weight:600}\
         dd{margin:0;color:var(--sec);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;\
         overflow-wrap:anywhere;user-select:all}\
         @media(max-width:480px){body{padding:16px}.card{padding:20px}\
         dl{grid-template-columns:minmax(0,1fr);gap:2px 0}dd{margin-bottom:8px}}\
         @media(prefers-reduced-motion:reduce){summary::before{transition:none}}\
         </style></head><body><main class=\"card\">\
         <div class=\"top\">\
         <svg class=\"mark\" viewBox=\"0 0 128 128\" fill=\"none\" aria-hidden=\"true\">\
         <defs>\
         <linearGradient id=\"gb-bg\" x1=\"16\" y1=\"8\" x2=\"112\" y2=\"120\" gradientUnits=\"userSpaceOnUse\">\
         <stop offset=\"0%\" stop-color=\"#3a1f24\"/>\
         <stop offset=\"48%\" stop-color=\"#22191b\"/>\
         <stop offset=\"100%\" stop-color=\"#191718\"/>\
         </linearGradient>\
         <linearGradient id=\"gb-spark\" x1=\"42\" y1=\"26\" x2=\"86\" y2=\"102\" gradientUnits=\"userSpaceOnUse\">\
         <stop offset=\"0%\" stop-color=\"#f2d294\"/>\
         <stop offset=\"50%\" stop-color=\"#e5bc73\"/>\
         <stop offset=\"100%\" stop-color=\"#c99645\"/>\
         </linearGradient>\
         </defs>\
         <rect x=\"4\" y=\"4\" width=\"120\" height=\"120\" rx=\"28\" fill=\"url(#gb-bg)\"/>\
         <rect x=\"5.5\" y=\"5.5\" width=\"117\" height=\"117\" rx=\"26.5\" stroke=\"#dcae64\" stroke-opacity=\"0.4\" stroke-width=\"2.5\"/>\
         <path d=\"M64 22 C67.5 44.5 83.5 60.5 106 64 C83.5 67.5 67.5 83.5 64 106 C60.5 83.5 44.5 67.5 22 64 C44.5 60.5 60.5 44.5 64 22 Z\" fill=\"url(#gb-spark)\"/>\
         <path d=\"M64 43 C65.8 54.2 73.8 62.2 85 64 C73.8 65.8 65.8 73.8 64 85 C62.2 73.8 54.2 65.8 43 64 C54.2 62.2 62.2 54.2 64 43 Z\" fill=\"#f6efe4\"/>\
         </svg>\
         <span class=\"brand\">GameBuddy</span>\
         <span class=\"pill\"><span class=\"dot\" aria-hidden=\"true\"></span>启动中断</span>\
         </div>\
         <div class=\"summary\" role=\"alert\">\
         <h1>",
    );
    html.push_str(heading);
    html.push_str(
        "</h1>\
         <p class=\"lead\">",
    );
    html.push_str(lead);
    html.push_str(
        "</p></div>\
         <div class=\"actions\"><button id=\"gb-copy-button\" class=\"copy-button\" type=\"button\">复制诊断信息</button><span id=\"gb-copy-status\" class=\"copy-status\" role=\"status\" aria-live=\"polite\"></span></div>\
         <ol class=\"steps\">\
         <li>点击右上角 × 只会隐藏到托盘，请在右下角托盘图标右键选择“退出”。</li>\
         <li>重新启动 GameBuddy 以建立新的安全会话。</li>\
         <li>若问题持续出现，请点开下方“查看技术详情”并点击“复制诊断信息”，把内容发给支持人员。</li>\
         </ol>\
         <details><summary>查看技术详情</summary><dl>",
    );
    for (label, value) in rows {
        html.push_str("<dt>");
        html.push_str(&html_escape(label));
        html.push_str("</dt><dd>");
        html.push_str(&html_escape(value));
        html.push_str("</dd>");
    }
    html.push_str(
        "</dl></details><textarea id=\"gb-diagnostic-text\" class=\"diag-source\" readonly tabindex=\"-1\" aria-hidden=\"true\"></textarea></main>\
         <script>(function(){var button=document.getElementById('gb-copy-button');var status=document.getElementById('gb-copy-status');var source=document.getElementById('gb-diagnostic-text');var details=document.querySelector('details');if(!button||!status||!source||!details){return;}function diagnosticText(){var lines=['GameBuddy 启动诊断'];var title=document.querySelector('h1');if(title&&title.textContent){lines.push(title.textContent.trim());}var terms=details.querySelectorAll('dt');for(var index=0;index<terms.length;index+=1){var term=terms[index];var value=term.nextElementSibling;lines.push(term.textContent.trim()+': '+(value?value.textContent.trim():''));}return lines.join('\\n');}function fallbackCopy(text){source.value=text;source.focus();source.select();var copied=false;try{copied=document.execCommand('copy');}catch(error){copied=false;}source.blur();button.focus();return copied;}function markResult(copied){var label=copied?'已复制':'复制失败';button.textContent=label;status.textContent=label;}button.addEventListener('click',function(){var text=diagnosticText();if(navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){navigator.clipboard.writeText(text).then(function(){markResult(true);},function(){markResult(fallbackCopy(text));});}else{markResult(fallbackCopy(text));}});})();</script></body></html>",
    );
    html
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    const TEST_TOKEN: &str = "test-bootstrap-token-0123456789";

    fn launch_url(port: u16) -> String {
        format!("http://127.0.0.1:{port}/#profile=composed-reference-game&boot={TEST_TOKEN}")
    }

    fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        haystack
            .windows(needle.len())
            .position(|window| window == needle)
    }

    fn spawn_mock_server(
        response: Vec<u8>,
    ) -> (u16, mpsc::Receiver<Vec<u8>>, thread::JoinHandle<()>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind mock listener");
        let port = listener.local_addr().expect("mock address").port();
        let (sender, receiver) = mpsc::channel();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept mock connection");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("mock read timeout");
            let mut buffer = Vec::new();
            let mut chunk = [0_u8; 1024];
            let header_end = loop {
                let read = stream.read(&mut chunk).expect("read request");
                assert!(read > 0, "client closed before sending request headers");
                buffer.extend_from_slice(&chunk[..read]);
                if let Some(position) = find_subslice(&buffer, b"\r\n\r\n") {
                    break position;
                }
            };
            let header_text = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
            let content_length = header_text
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") {
                        value.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while buffer.len() < header_end + 4 + content_length {
                let read = stream.read(&mut chunk).expect("read request body");
                if read == 0 {
                    break;
                }
                buffer.extend_from_slice(&chunk[..read]);
            }
            sender.send(buffer).expect("send captured request");
            stream.write_all(&response).expect("write mock response");
            stream.flush().expect("flush mock response");
        });
        (port, receiver, handle)
    }

    fn http_response(status: u16, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
        let mut response = format!("HTTP/1.1 {status} Test\r\n");
        for (name, value) in headers {
            response.push_str(&format!("{name}: {value}\r\n"));
        }
        response.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ));
        response.into_bytes()
    }

    fn chunked_http_response(status: u16, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
        let mut response = format!("HTTP/1.1 {status} Test\r\n").into_bytes();
        for (name, value) in headers {
            response.extend_from_slice(format!("{name}: {value}\r\n").as_bytes());
        }
        response.extend_from_slice(b"Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
        let body = body.as_bytes();
        let split = body.len() / 2;
        for part in [&body[..split], &body[split..]] {
            response.extend_from_slice(format!("{:x}\r\n", part.len()).as_bytes());
            response.extend_from_slice(part);
            response.extend_from_slice(b"\r\n");
        }
        response.extend_from_slice(b"0\r\n\r\n");
        response
    }

    struct EnvGuard {
        saved: Vec<(String, Option<String>)>,
    }

    impl EnvGuard {
        fn set_proxy_variables() -> Self {
            let names = [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
            ];
            let mut saved = Vec::new();
            for name in names {
                saved.push((name.to_owned(), std::env::var(name).ok()));
                // SAFETY: test-only proxy override; EnvGuard restores every saved variable on drop.
                unsafe {
                    std::env::set_var(name, "http://127.0.0.1:9");
                }
            }
            Self { saved }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (name, value) in &self.saved {
                // SAFETY: test-only EnvGuard restores the process environment captured at setup.
                unsafe {
                    match value {
                        Some(value) => std::env::set_var(name, value),
                        None => std::env::remove_var(name),
                    }
                }
            }
        }
    }

    #[test]
    fn parse_launch_url_extracts_and_strips_boot_token() {
        let parsed = parse_launch_url(&launch_url(49152)).expect("valid launch URL");
        assert_eq!(parsed.port(), 49152);
        assert_eq!(parsed.profile(), "composed-reference-game");
        assert_eq!(parsed.origin(), "http://127.0.0.1:49152");
        assert_eq!(
            parsed.clean_url(),
            "http://127.0.0.1:49152/#profile=composed-reference-game"
        );
        let debug = format!("{parsed:?}");
        assert!(
            !debug.contains(TEST_TOKEN),
            "token must be redacted in Debug"
        );
    }

    #[test]
    fn parse_launch_url_rejects_non_whitelisted_shapes() {
        let rejected = [
            format!("https://127.0.0.1:49152/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!("http://localhost:49152/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!("http://127.0.0.2:49152/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!(
                "http://user@127.0.0.1:49152/#profile=composed-reference-game&boot={TEST_TOKEN}"
            ),
            format!("http://127.0.0.1:80/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!("http://127.0.0.1/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!("http://127.0.0.1:0/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            format!(
                "http://127.0.0.1:49152/path#profile=composed-reference-game&boot={TEST_TOKEN}"
            ),
            format!(
                "http://127.0.0.1:49152/?q=1#profile=composed-reference-game&boot={TEST_TOKEN}"
            ),
            format!("http://[::1]:49152/#profile=composed-reference-game&boot={TEST_TOKEN}"),
            "http://127.0.0.1:49152/#profile=composed-reference-game&boot=short".to_owned(),
            "http://127.0.0.1:49152/#profile=composed-reference-game".to_owned(),
            format!("http://127.0.0.1:49152/#profile=bad/profile&boot={TEST_TOKEN}"),
            format!(
                "http://127.0.0.1:49152/#profile=composed-reference-game&boot={TEST_TOKEN}&extra=1"
            ),
        ];
        for url in rejected {
            assert!(parse_launch_url(&url).is_err(), "must reject {url}");
        }
    }

    #[test]
    fn no_proxy_bootstrap_succeeds_with_proxy_environment_set() {
        let _env = EnvGuard::set_proxy_variables();
        let response = http_response(
            200,
            &[
                ("Content-Type", "application/json"),
                (
                    "Set-Cookie",
                    "gb_composed_reference_game_session=bearer-value-123; HttpOnly; SameSite=Strict; Path=/",
                ),
            ],
            "{\"ok\":true}",
        );
        let (port, receiver, handle) = spawn_mock_server(response);
        let parsed = parse_launch_url(&launch_url(port)).expect("valid URL");
        let session = BootstrapClient::no_proxy()
            .bootstrap(&parsed)
            .expect("bootstrap succeeds without proxy");
        let captured = String::from_utf8(receiver.recv().expect("captured request")).unwrap();
        handle.join().expect("mock server join");

        assert_eq!(session.status, 200);
        assert_eq!(
            session.clean_url,
            format!("http://127.0.0.1:{port}/#profile=composed-reference-game")
        );
        assert_eq!(session.cookie.name(), SESSION_COOKIE_NAME);
        assert_eq!(
            session.cookie.value_for_webview_injection(),
            "bearer-value-123"
        );
        assert!(!session.cookie.secure());
        assert!(
            captured.starts_with("POST /api/composed-reference-game/v1/bootstrap HTTP/1.1\r\n")
        );
        assert!(captured.contains(&format!("\r\nHost: 127.0.0.1:{port}\r\n")));
        assert!(captured.contains(&format!("\r\nOrigin: http://127.0.0.1:{port}\r\n")));
        assert!(captured.contains("\r\nContent-Type: application/json\r\n"));
        assert!(captured.contains(&format!("\"bootstrapToken\":\"{TEST_TOKEN}\"")));
        assert!(!captured.to_ascii_lowercase().contains("\r\ncookie:"));
        assert!(!captured.to_ascii_lowercase().contains("csrf"));
        let debug = format!("{session:?}");
        assert!(
            !debug.contains("bearer-value-123"),
            "cookie value must be redacted"
        );
        assert!(!debug.contains(TEST_TOKEN), "token must be redacted");
    }

    #[test]
    fn bootstrap_parses_409_and_header_diagnostic() {
        let response = http_response(
            409,
            &[
                ("Content-Type", "application/json"),
                (
                    "x-gamebuddy-bootstrap-cause",
                    "composed_root_projection_failed",
                ),
            ],
            "{\"code\":\"state_unavailable\",\"cause\":\"composed_root_projection_failed\"}",
        );
        let (port, _receiver, handle) = spawn_mock_server(response);
        let parsed = parse_launch_url(&launch_url(port)).expect("valid URL");
        let error = BootstrapClient::no_proxy()
            .bootstrap(&parsed)
            .expect_err("409 must be a refusal");
        handle.join().expect("mock server join");

        match &error {
            BootstrapError::Refused(refusal) => {
                assert_eq!(refusal.status, 409);
                assert_eq!(refusal.code.as_deref(), Some("state_unavailable"));
                assert_eq!(
                    refusal.body_cause.as_deref(),
                    Some("composed_root_projection_failed")
                );
                assert_eq!(
                    refusal.header_cause.as_deref(),
                    Some("composed_root_projection_failed")
                );
            }
            other => panic!("expected refusal, got {other:?}"),
        }
        let rendered = render_native_error_html(&error);
        assert!(rendered.contains("409"));
        assert!(rendered.contains("state_unavailable"));
        assert!(rendered.contains("composed_root_projection_failed"));
    }

    #[test]
    fn bootstrap_parses_nested_problem_cause_and_escapes_error_html() {
        let response = http_response(
            409,
            &[("Content-Type", "application/json")],
            "{\"code\":\"state_unavailable\",\"problem\":{\"cause\":\"nested_<cause>\"}}",
        );
        let (port, _receiver, handle) = spawn_mock_server(response);
        let parsed = parse_launch_url(&launch_url(port)).expect("valid URL");
        let error = BootstrapClient::no_proxy()
            .bootstrap(&parsed)
            .expect_err("409 must be a refusal");
        handle.join().expect("mock server join");

        match &error {
            BootstrapError::Refused(refusal) => {
                assert_eq!(refusal.status, 409);
                assert_eq!(refusal.problem_cause.as_deref(), Some("nested_<cause>"));
                assert_eq!(refusal.header_cause, None);
            }
            other => panic!("expected refusal, got {other:?}"),
        }
        let rendered = render_native_error_html(&error);
        assert!(rendered.contains("nested_&lt;cause&gt;"));
        assert!(!rendered.contains("nested_<cause>"));
    }

    #[test]
    fn set_cookie_parser_enforces_strict_in_memory_policy() {
        let cookie = parse_set_cookie(
            "gb_composed_reference_game_session=bearer-value-123; HttpOnly; SameSite=Strict; Path=/",
        )
        .expect("valid cookie");
        assert_eq!(cookie.name(), SESSION_COOKIE_NAME);
        assert_eq!(cookie.value_for_webview_injection(), "bearer-value-123");
        assert!(!format!("{cookie:?}").contains("bearer-value-123"));

        let rejected = [
            "gb_composed_reference_game_session=bearer; SameSite=Strict; Path=/",
            "gb_composed_reference_game_session=bearer; HttpOnly; SameSite=Lax; Path=/",
            "gb_composed_reference_game_session=bearer; HttpOnly; SameSite=Strict; Path=/admin",
            "gb_composed_reference_game_session=bearer; HttpOnly; SameSite=Strict; Path=/; Domain=127.0.0.1",
            "gb_composed_reference_game_session=; HttpOnly; SameSite=Strict; Path=/",
            "not-a-pair; HttpOnly; SameSite=Strict; Path=/",
            "gb_composed_reference_game_session=bearer\r\nInjected: 1; HttpOnly; SameSite=Strict; Path=/",
        ];
        for raw in rejected {
            assert!(parse_set_cookie(raw).is_err(), "must reject {raw:?}");
        }
    }

    #[test]
    fn bootstrap_never_returns_success_without_cookie() {
        let response = http_response(200, &[("Content-Type", "application/json")], "{}");
        let (port, _receiver, handle) = spawn_mock_server(response);
        let parsed = parse_launch_url(&launch_url(port)).expect("valid URL");
        let error = BootstrapClient::no_proxy()
            .bootstrap(&parsed)
            .expect_err("200 without Set-Cookie must not succeed");
        handle.join().expect("mock server join");
        assert!(matches!(error, BootstrapError::CookiePolicy(_)));
    }

    #[test]
    fn bootstrap_decodes_chunked_refusal_response() {
        let response = chunked_http_response(
            409,
            &[
                ("Content-Type", "application/json; charset=utf-8"),
                (
                    "x-gamebuddy-bootstrap-cause",
                    "composed_root_projection_failed",
                ),
            ],
            "{\"code\":\"state_unavailable\",\"cause\":\"composed_root_projection_failed\"}",
        );
        let (port, _receiver, handle) = spawn_mock_server(response);
        let parsed = parse_launch_url(&launch_url(port)).expect("valid URL");
        let error = BootstrapClient::no_proxy()
            .bootstrap(&parsed)
            .expect_err("chunked 409 must be a refusal");
        handle.join().expect("mock server join");

        match &error {
            BootstrapError::Refused(refusal) => {
                assert_eq!(refusal.status, 409);
                assert_eq!(refusal.code.as_deref(), Some("state_unavailable"));
                assert_eq!(
                    refusal.body_cause.as_deref(),
                    Some("composed_root_projection_failed")
                );
                assert_eq!(
                    refusal.header_cause.as_deref(),
                    Some("composed_root_projection_failed")
                );
            }
            other => panic!("expected refusal, got {other:?}"),
        }
    }

    #[test]
    fn reserved_bootstrap_helpers_remain_addressable() {
        assert_eq!(COMPOSED_PROFILE, "composed-reference-game");
        let refusal = BootstrapRefusal {
            status: 409,
            code: Some("code".to_owned()),
            body_cause: Some("body_cause".to_owned()),
            problem_cause: None,
            header_cause: Some("header_cause".to_owned()),
        };
        assert_eq!(refusal.effective_cause(), Some("header_cause"));
        let client = BootstrapClient::with_timeouts(Duration::from_secs(1), Duration::from_secs(1));
        assert!(format!("{client:?}").contains("disabled"));
    }

    #[test]
    fn native_error_html_has_semantic_landmarks_and_accessible_styles() {
        let rendered =
            render_native_error_html(&BootstrapError::Transport("connect refused".to_owned()));
        assert!(rendered.contains("<main class=\"card\">"));
        assert!(!rendered.contains("<main class=\"card\" role=\"alert\""));
        assert!(rendered.contains("<div class=\"summary\" role=\"alert\">"));
        assert!(rendered.contains("summary:focus-visible{outline:2px solid #dcae64"));
        assert!(rendered.contains(
            "@media(prefers-color-scheme:light){summary:focus-visible{outline-color:#6f4d10}}"
        ));
        assert!(rendered.contains("min-height:44px"));
        assert!(!rendered.contains("min-height:36px"));
        assert!(rendered.contains("border-radius:8px;padding:8px 12px;min-height:44px}"));
        assert!(rendered.contains("margin-inline-start:auto"));
        assert!(rendered.contains("<ol class=\"steps\">"));
        assert!(rendered.contains("</ol>"));
        assert!(!rendered.contains("<ul"));
        assert!(rendered.contains("user-select:all"));
        assert!(rendered.contains("linearGradient id=\"gb-bg\""));
        assert!(rendered.contains("linearGradient id=\"gb-spark\""));
        assert!(rendered.contains("fill=\"url(#gb-spark)\""));
        assert!(rendered.contains("stroke-opacity=\"0.4\""));
    }

    #[test]
    fn native_error_html_copy_differs_per_variant_and_explains_tray_exit() {
        let cases = [
            (
                BootstrapError::Refused(BootstrapRefusal {
                    status: 409,
                    code: Some("state_unavailable".to_owned()),
                    body_cause: Some("composed_root_projection_failed".to_owned()),
                    problem_cause: Some("nested_<cause>".to_owned()),
                    header_cause: Some("header_cause".to_owned()),
                }),
                "本地会话启动被拒绝",
            ),
            (
                BootstrapError::LaunchUrl(LaunchUrlError::SchemeNotHttp),
                "启动链接无效",
            ),
            (
                BootstrapError::Transport("connect refused".to_owned()),
                "无法连接本地服务",
            ),
            (
                BootstrapError::Protocol("bad status line".to_owned()),
                "本地服务响应异常",
            ),
            (
                BootstrapError::CookiePolicy("missing HttpOnly".to_owned()),
                "会话凭证校验未通过",
            ),
        ];
        let mut headings = std::collections::HashSet::new();
        for (error, expected_heading) in &cases {
            let rendered = render_native_error_html(error);
            assert!(
                rendered.contains(expected_heading),
                "missing variant heading {expected_heading}"
            );
            assert!(
                rendered
                    .contains("点击右上角 × 只会隐藏到托盘，请在右下角托盘图标右键选择“退出”。")
            );
            assert!(!rendered.contains("关闭此窗口并确认没有残留的 GameBuddy 后台进程"));
            headings.insert(*expected_heading);
        }
        assert_eq!(headings.len(), 5);

        let refusal = render_native_error_html(&cases[0].0);
        let (summary, diagnostics) = refusal.split_once("<details>").expect("details block");
        assert!(!summary.contains("x-gamebuddy-bootstrap-cause"));
        assert!(!summary.contains("problem.cause"));
        assert!(!summary.contains("nested_<cause>"));
        assert!(diagnostics.contains("x-gamebuddy-bootstrap-cause"));
        assert!(diagnostics.contains("problem.cause"));
        assert!(diagnostics.contains("nested_&lt;cause&gt;"));
    }

    #[test]
    fn native_error_html_keeps_raw_protocol_jargon_inside_technical_details() {
        let variants = [
            BootstrapError::Refused(BootstrapRefusal {
                status: 409,
                code: Some("state_unavailable".to_owned()),
                body_cause: Some("composed_root_projection_failed".to_owned()),
                problem_cause: Some("nested_cause".to_owned()),
                header_cause: Some("header_cause".to_owned()),
            }),
            BootstrapError::LaunchUrl(LaunchUrlError::SchemeNotHttp),
            BootstrapError::Transport("connect refused".to_owned()),
            BootstrapError::Protocol("bad status line".to_owned()),
            BootstrapError::CookiePolicy("missing HttpOnly".to_owned()),
        ];
        let jargon = [
            "HTTP 409",
            "launch_url_invalid",
            "transport_failed",
            "protocol_error",
            "cookie_policy_rejected",
            "body cause",
            "problem.cause",
            "x-gamebuddy-bootstrap-cause",
        ];
        for error in &variants {
            let rendered = render_native_error_html(error);
            let (primary, technical) = rendered.split_once("<details>").expect("technical details");
            assert!(
                !primary.contains("<summary"),
                "summary must live inside details"
            );
            for token in jargon {
                assert!(
                    !primary.contains(token),
                    "primary card must not expose protocol token {token} for {error:?}"
                );
            }
            assert!(rendered.contains("查看技术详情"));
            assert!(!technical.is_empty());
        }
        let refused = render_native_error_html(&variants[0]);
        let (_, technical) = refused.split_once("<details>").expect("technical details");
        for token in [
            "HTTP 409",
            "state_unavailable",
            "body cause",
            "problem.cause",
            "x-gamebuddy-bootstrap-cause",
        ] {
            assert!(
                technical.contains(token),
                "technical details missing {token}"
            );
        }
        for (error, token) in [
            (&variants[1], "launch_url_invalid"),
            (&variants[2], "transport_failed"),
            (&variants[3], "protocol_error"),
            (&variants[4], "cookie_policy_rejected"),
        ] {
            let rendered = render_native_error_html(error);
            let (_, technical) = rendered.split_once("<details>").expect("technical details");
            assert!(
                technical.contains(token),
                "technical details missing {token}"
            );
        }
    }

    #[test]
    fn native_error_html_copy_diagnostics_is_offline_and_accessible() {
        let rendered =
            render_native_error_html(&BootstrapError::Transport("connect refused".to_owned()));
        assert!(rendered.contains("<summary>查看技术详情</summary>"));
        assert!(rendered.contains(">复制诊断信息</button>"));
        assert!(rendered.contains("role=\"status\" aria-live=\"polite\""));
        assert!(rendered.contains("已复制"));
        assert!(rendered.contains("<textarea"));
        assert!(rendered.contains("navigator.clipboard.writeText"));
        assert!(rendered.contains("document.execCommand('copy')"));
        assert!(rendered.contains("source.blur();button.focus();return copied;"));
        assert!(rendered.contains("script-src 'unsafe-inline'"));
        assert!(!rendered.contains("__TAURI__"));
        assert!(!rendered.contains("invoke("));
    }

    #[test]
    fn native_error_html_technical_details_label_chinese_fields() {
        let refused = render_native_error_html(&BootstrapError::Refused(BootstrapRefusal {
            status: 409,
            code: Some("state_unavailable".to_owned()),
            body_cause: Some("composed_root_projection_failed".to_owned()),
            problem_cause: Some("nested_cause".to_owned()),
            header_cause: Some("header_cause".to_owned()),
        }));
        let (primary, technical) = refused.split_once("<details>").expect("technical details");
        for label in [
            "服务返回原因（body cause）",
            "错误细分（problem.cause）",
            "响应头原因（x-gamebuddy-bootstrap-cause）",
        ] {
            assert!(technical.contains(label), "missing Chinese label {label}");
            assert!(!primary.contains(label), "label leaked into primary card");
        }
        let unspecified = render_native_error_html(&BootstrapError::Refused(BootstrapRefusal {
            status: 409,
            code: Some("state_unavailable".to_owned()),
            body_cause: None,
            problem_cause: None,
            header_cause: None,
        }));
        assert!(unspecified.contains("未指定"));
        assert!(unspecified.contains("unspecified"));
    }

    #[test]
    fn native_error_html_centers_and_matches_main_app_palette() {
        let rendered =
            render_native_error_html(&BootstrapError::Transport("connect refused".to_owned()));
        assert!(rendered.contains("html,body{margin:0;padding:0;height:100%;min-height:100dvh"));
        assert!(rendered.contains("--bg:#131518"));
        assert!(rendered.contains("--card:#202226"));
        assert!(rendered.contains("--bg:#f8f9fa"));
        assert!(rendered.contains("--card:#ffffff"));
        assert!(rendered.contains("--fg:#1c1e22"));
    }

    #[test]
    fn loading_shell_is_centered_and_matches_main_app_palette() {
        let shell = include_str!("../ui/index.html");
        assert!(shell.contains("height: 100%;"));
        assert!(shell.matches("height: 100%;").count() >= 2);
        assert!(shell.contains("min-height: 100dvh;"));
        assert!(shell.contains("min-height: 100%;"));
        assert!(shell.contains("justify-content: center;"));
        assert!(shell.contains("--bg: #131518;"));
        assert!(!shell.contains("--card"));
        assert!(shell.contains("--bg: #f8f9fa;"));
        assert!(shell.contains("--fg: #1c1e22;"));
        assert!(shell.contains("正在叫醒你的伙伴…"));
        assert!(shell.contains("animation: gb-hint-in 0.6s ease 10s forwards;"));
        assert!(shell.contains("托盘"));
        assert!(shell.contains("桌面快捷方式"));
        assert!(shell.contains("开始菜单"));
        assert!(shell.contains("“退出”"));
    }
}
