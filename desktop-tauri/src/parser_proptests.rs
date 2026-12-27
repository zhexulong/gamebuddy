use proptest::collection::vec;
use proptest::prelude::{Just, ProptestConfig, Strategy, any, prop_oneof, proptest};
use proptest::test_runner::RngSeed;
use serde_json::{Map, Value, json};

use crate::bootstrap::{COMPOSED_PROFILE, LaunchUrl, LaunchUrlError, parse_launch_url};
use crate::handoff::{MAX_RENEWAL_FRAME_BYTES, RENEWAL_RESPONSE_SCHEMA, evaluate_renewal_response};
use crate::instance::{
    DISCOVERY_PROTOCOL_VERSION, DISCOVERY_SCHEMA, DiscoveryOwner, DiscoveryRecord,
    DiscoveryRejection, is_discovery_identifier, is_valid_control_pipe_path,
    parse_discovery_record,
};
use crate::layout::canonicalize_absolute_path;

const FIXED_ROOT: &str = r"C:\Users\player\AppData\Local\GameBuddy\data";
const FIXED_EXECUTABLE: &str =
    r"C:\Users\player\AppData\Local\Programs\GameBuddy\generations\g-test\runtime\node.exe";

fn proptest_config() -> ProptestConfig {
    ProptestConfig {
        rng_seed: RngSeed::Fixed(0x5EED_2026),
        failure_persistence: None,
        ..ProptestConfig::with_cases(256)
    }
}

fn arbitrary_text() -> impl Strategy<Value = String> {
    vec(any::<char>(), 0..=256).prop_map(|characters| characters.into_iter().collect())
}

fn arbitrary_json_document() -> impl Strategy<Value = Vec<u8>> {
    let entry_value = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i64>().prop_map(|value| json!(value)),
        any::<String>().prop_map(Value::String),
    ];
    vec(("[A-Za-z_][A-Za-z0-9_]{0,32}", entry_value), 0..=20).prop_map(|entries| {
        let object: Map<String, Value> = entries.into_iter().collect();
        serde_json::to_vec(&Value::Object(object)).expect("arbitrary JSON document")
    })
}

fn valid_port() -> impl Strategy<Value = u16> {
    (1u16..=u16::MAX).prop_filter("port 80 is the forbidden default", |port| *port != 80)
}

fn safe_profile() -> impl Strategy<Value = String> {
    "[A-Za-z0-9._-]{1,64}"
}

fn valid_bootstrap_token() -> impl Strategy<Value = String> {
    "[A-Za-z0-9_-]{22,128}"
}

fn compose_loopback_launch_url(port: u16, profile: &str, token: &str, with_slash: bool) -> String {
    let slash = if with_slash { "/" } else { "" };
    format!("http://127.0.0.1:{port}{slash}#profile={profile}&boot={token}")
}

fn check_launch_url_invariants(input: &str, parsed: &LaunchUrl) {
    let port = parsed.port();
    assert!(
        port != 0 && port != 80,
        "accepted port must be explicit and non-default: {port}"
    );
    let profile = parsed.profile();
    assert!(
        (1..=64).contains(&profile.len())
            && profile
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')),
        "accepted profile must satisfy the bounded safe shape: {profile:?}"
    );
    let origin = format!("http://127.0.0.1:{port}");
    assert_eq!(parsed.origin(), origin);
    let clean_url = format!("{origin}/#profile={profile}");
    assert_eq!(parsed.clean_url(), clean_url);
    assert!(input.len() <= 2_048, "accepted input exceeds URL bound");
    assert!(
        input.bytes().all(|byte| byte > 0x20 && byte != 0x7f),
        "accepted input must not carry whitespace or control bytes"
    );
    assert!(input.starts_with("http://127.0.0.1:"));
    assert_eq!(parse_launch_url(input).ok().as_ref(), Some(parsed));
    let (_, token) = input
        .split_once("&boot=")
        .expect("accepted launch URL carries a boot parameter");
    let canonical = parse_launch_url(&format!("{clean_url}&boot={token}"))
        .expect("canonical launch URL reparses");
    assert_eq!(&canonical, parsed);
    assert!(!format!("{parsed:?}").contains(token));
}

fn mutate_url(base: &str, index: usize, replacement: char, operation: u8) -> String {
    let mut characters: Vec<char> = base.chars().collect();
    let position = index % (characters.len() + 1);
    match operation {
        0 => characters.insert(position, replacement),
        1 => {
            let replace_at = position % characters.len();
            characters[replace_at] = replacement;
        }
        _ => {
            let remove_at = position % characters.len();
            characters.remove(remove_at);
        }
    }
    characters.into_iter().collect()
}

fn malformed_launch_url(
    kind: u8,
    port: u16,
    profile: &str,
    token: &str,
) -> (String, LaunchUrlError) {
    let origin = format!("http://127.0.0.1:{port}");
    match kind {
        0 => (origin, LaunchUrlError::MalformedFragment),
        1 => (
            format!("{origin}/#profile={profile}"),
            LaunchUrlError::MalformedFragment,
        ),
        2 => (
            format!("{origin}/#boot={token}"),
            LaunchUrlError::MalformedFragment,
        ),
        3 => (
            format!("{origin}/#profile={profile}&boot={token}&extra=1"),
            LaunchUrlError::MalformedFragment,
        ),
        4 => (
            format!("{origin}/#boot={token}&profile={profile}"),
            LaunchUrlError::MalformedFragment,
        ),
        5 => (format!("{origin}/#"), LaunchUrlError::MalformedFragment),
        6 => (
            format!("{origin}/#profile={profile}&boot={token}#extra"),
            LaunchUrlError::MalformedFragment,
        ),
        7 => (
            format!("{origin}/#profile={profile}boot={token}"),
            LaunchUrlError::MalformedFragment,
        ),
        8 => (
            format!("{origin}/#profile=&boot={token}"),
            LaunchUrlError::InvalidProfile,
        ),
        9 => (
            format!("{origin}/#profile={}&boot={token}", "a".repeat(65)),
            LaunchUrlError::InvalidProfile,
        ),
        10 => (
            format!("{origin}/#profile=bad/profile&boot={token}"),
            LaunchUrlError::InvalidProfile,
        ),
        11 => (
            format!("{origin}/#profile={profile}&boot=short"),
            LaunchUrlError::InvalidBootToken,
        ),
        12 => (
            format!("{origin}/#profile={profile}&boot={}", "a".repeat(129)),
            LaunchUrlError::InvalidBootToken,
        ),
        13 => (
            format!("{origin}/#profile={profile}&boot={token}."),
            LaunchUrlError::InvalidBootToken,
        ),
        14 => (
            format!("{origin}/#profile={profile}&boot="),
            LaunchUrlError::InvalidBootToken,
        ),
        _ => (
            format!("{origin}/#profile={profile}&profile={profile}&boot={token}"),
            LaunchUrlError::MalformedFragment,
        ),
    }
}

fn check_discovery_record_invariants(record: &DiscoveryRecord) {
    assert_eq!(record.protocol_version, DISCOVERY_PROTOCOL_VERSION);
    assert_ne!(record.pid, 0);
    assert_ne!(record.creation_time, 0);
    assert_ne!(record.port, 0);
    assert!(is_discovery_identifier(&record.launch_generation));
    assert!(is_valid_control_pipe_path(&record.handoff_control_pipe));
    assert!(record.root.is_absolute());
    assert!(record.executable_path.is_absolute());
}

fn valid_discovery_value() -> Value {
    json!({
        "schema": DISCOVERY_SCHEMA,
        "owner": "spawned",
        "root": FIXED_ROOT,
        "pid": 4242_u32,
        "creationTime": 133_801_234_567_890_123_u64,
        "executablePath": FIXED_EXECUTABLE,
        "port": 51234_u16,
        "launchGeneration": "pl_0123456789abcdef",
        "protocolVersion": DISCOVERY_PROTOCOL_VERSION,
        "handoffControlPipe": r"\\.\pipe\GameBuddy.Desktop.Handoff.v1.abcdef0123456789",
        "recordedAtUnixMs": 1_700_000_000_000_u64,
    })
}

fn encode_discovery(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).expect("discovery fixture serializes")
}

fn compose_renewal_response_frame(
    request_id: &str,
    status: &str,
    tail_key: &str,
    tail_value: &str,
) -> Vec<u8> {
    format!(
        "{{\"schema\":\"{RENEWAL_RESPONSE_SCHEMA}\",\"protocolVersion\":1,\"requestId\":\"{request_id}\",\"status\":\"{status}\",\"{tail_key}\":\"{tail_value}\"}}\n"
    )
    .into_bytes()
}

fn compose_reordered_renewal_response_frame(
    request_id: &str,
    status: &str,
    tail_key: &str,
    tail_value: &str,
    left: usize,
    right: usize,
) -> Vec<u8> {
    let mut fields = [
        (
            "schema".to_owned(),
            format!("\"{RENEWAL_RESPONSE_SCHEMA}\""),
        ),
        ("protocolVersion".to_owned(), "1".to_owned()),
        ("requestId".to_owned(), format!("\"{request_id}\"")),
        ("status".to_owned(), format!("\"{status}\"")),
        (tail_key.to_owned(), format!("\"{tail_value}\"")),
    ];
    fields.swap(left, right);
    let body = fields
        .iter()
        .map(|(key, value)| format!("\"{key}\":{value}"))
        .collect::<Vec<_>>()
        .join(",");
    format!("{{{body}}}\n").into_bytes()
}

fn alternate_valid_port(port: u16) -> u16 {
    let mut candidate = if port == u16::MAX { 1 } else { port + 1 };
    if candidate == 80 || candidate == 0 {
        candidate = 81;
    }
    candidate
}

fn toggle_last_character(value: &str) -> String {
    let mut characters: Vec<char> = value.chars().collect();
    if let Some(last) = characters.last_mut() {
        *last = if *last == 'a' { 'b' } else { 'a' };
    }
    characters.into_iter().collect()
}

proptest! {
    #![proptest_config(proptest_config())]

    #[test]
    fn parse_launch_url_never_panics_on_arbitrary_unicode_and_control_characters(
        input in arbitrary_text(),
    ) {
        if let Ok(parsed) = parse_launch_url(&input) {
            check_launch_url_invariants(&input, &parsed);
        }
    }

    #[test]
    fn parse_launch_url_never_panics_on_url_mutations(
        port in valid_port(),
        profile in safe_profile(),
        token in valid_bootstrap_token(),
        with_slash in any::<bool>(),
        index in 0usize..=4096,
        replacement in any::<char>(),
        operation in 0u8..3,
    ) {
        let base = compose_loopback_launch_url(port, &profile, &token, with_slash);
        let mutated = mutate_url(&base, index, replacement, operation);
        if let Ok(parsed) = parse_launch_url(&mutated) {
            check_launch_url_invariants(&mutated, &parsed);
        }
    }

    #[test]
    fn parse_launch_url_accepts_and_round_trips_generated_loopback_bootstrap_urls(
        port in valid_port(),
        profile in safe_profile(),
        token in valid_bootstrap_token(),
        with_slash in any::<bool>(),
    ) {
        let url = compose_loopback_launch_url(port, &profile, &token, with_slash);
        let parsed = parse_launch_url(&url).expect("generated loopback launch URL must parse");
        assert_eq!(parsed.port(), port);
        assert_eq!(parsed.profile(), profile);
        assert_eq!(parsed.origin(), format!("http://127.0.0.1:{port}"));
        assert_eq!(
            parsed.clean_url(),
            format!("http://127.0.0.1:{port}/#profile={profile}")
        );
        assert!(!parsed.clean_url().contains(&token));
        assert!(!format!("{parsed:?}").contains(&token));
        check_launch_url_invariants(&url, &parsed);
        let canonical = parse_launch_url(&format!("{}&boot={token}", parsed.clean_url()))
            .expect("canonical bootstrap URL must reparse");
        assert_eq!(canonical, parsed);
    }

    #[test]
    fn parse_launch_url_rejects_non_loopback_hosts(
        host in prop_oneof![
            Just("localhost"),
            Just("LOCALHOST"),
            Just("127.0.0.2"),
            Just("127.0.0.10"),
            Just("127.000.000.001"),
            Just("0.0.0.0"),
            Just("example.com"),
            Just("127.0.0.1.example.com"),
            Just("[::1]"),
            Just("::1"),
        ],
        port in valid_port(),
        profile in safe_profile(),
        token in valid_bootstrap_token(),
    ) {
        let url = format!("http://{host}:{port}/#profile={profile}&boot={token}");
        assert_eq!(
            parse_launch_url(&url),
            Err(LaunchUrlError::NonLoopbackHost),
            "non-loopback host must reject: {url}"
        );
    }

    #[test]
    fn parse_launch_url_rejects_wrong_schemes(
        scheme in "[A-Za-z][A-Za-z0-9+.-]{0,8}"
            .prop_filter("http is the accepted scheme", |scheme| scheme.as_str() != "http"),
        port in valid_port(),
        profile in safe_profile(),
        token in valid_bootstrap_token(),
    ) {
        let url = format!("{scheme}://127.0.0.1:{port}/#profile={profile}&boot={token}");
        assert_eq!(
            parse_launch_url(&url),
            Err(LaunchUrlError::SchemeNotHttp),
            "non-http scheme must reject: {url}"
        );
    }

    #[test]
    fn parse_launch_url_rejects_missing_extra_and_malformed_parameters(
        kind in 0u8..16,
        port in valid_port(),
        profile in safe_profile(),
        token in valid_bootstrap_token(),
    ) {
        let (url, expected) = malformed_launch_url(kind, port, &profile, &token);
        assert_eq!(
            parse_launch_url(&url),
            Err(expected),
            "malformed launch URL must reject: {url}"
        );
    }

    #[test]
    fn parse_discovery_record_never_panics_on_arbitrary_bytes(
        bytes in vec(any::<u8>(), 0..=1024),
    ) {
        if let Ok(record) = parse_discovery_record(&bytes) {
            check_discovery_record_invariants(&record);
        }
    }

    #[test]
    fn parse_discovery_record_never_panics_on_arbitrary_utf8(
        text in arbitrary_text(),
    ) {
        if let Ok(record) = parse_discovery_record(text.as_bytes()) {
            check_discovery_record_invariants(&record);
        }
    }

    #[test]
    fn parse_discovery_record_never_panics_on_arbitrary_json_documents(
        document in arbitrary_json_document(),
    ) {
        if let Ok(record) = parse_discovery_record(&document) {
            check_discovery_record_invariants(&record);
        }
    }

    #[test]
    fn parse_discovery_record_strictly_rejects_wrong_and_missing_keys(
        mutation in 0u8..4,
        key_index in 0usize..11,
    ) {
        let mut value = valid_discovery_value();
        let key = value
            .as_object()
            .expect("discovery fixture is an object")
            .keys()
            .nth(key_index)
            .cloned()
            .expect("key index selects one of the eleven discovery keys");
        match mutation {
            0 => {
                value.as_object_mut().expect("object").remove(&key);
            }
            1 => {
                value
                    .as_object_mut()
                    .expect("object")
                    .insert("extra".to_owned(), json!(1));
            }
            2 => {
                let field_value = value
                    .as_object_mut()
                    .expect("object")
                    .remove(&key)
                    .expect("existing key");
                value
                    .as_object_mut()
                    .expect("object")
                    .insert(format!("renamed_{key}"), field_value);
            }
            _ => {
                let field_value = value
                    .as_object_mut()
                    .expect("object")
                    .remove(&key)
                    .expect("existing key");
                value
                    .as_object_mut()
                    .expect("object")
                    .insert(String::new(), field_value);
            }
        }
        assert_eq!(
            parse_discovery_record(&encode_discovery(&value)),
            Err(DiscoveryRejection::WrongKeys),
            "wrong key set must reject: {value}"
        );
    }

    #[test]
    fn parse_discovery_record_strictly_rejects_bad_creation_time(
        bad in prop_oneof![
            Just(json!(0)),
            Just(json!(-1)),
            Just(json!(1.5)),
            Just(Value::Null),
            Just(json!(true)),
            any::<String>().prop_map(Value::String),
            any::<i64>().prop_map(|value| json!(value.min(-1))),
        ],
    ) {
        let mut value = valid_discovery_value();
        value["creationTime"] = bad.clone();
        assert_eq!(
            parse_discovery_record(&encode_discovery(&value)),
            Err(DiscoveryRejection::InvalidCreationTime),
            "bad creationTime must reject: {bad}"
        );
    }

    #[test]
    fn parse_discovery_record_strictly_rejects_bad_port(
        bad in prop_oneof![
            Just(json!(0)),
            Just(json!(65_536_u64)),
            Just(json!(-1)),
            Just(json!(1.5)),
            Just(Value::Null),
            Just(json!(true)),
            any::<String>().prop_map(Value::String),
            any::<u64>().prop_map(|value| json!(value.saturating_add(65_536))),
        ],
    ) {
        let mut value = valid_discovery_value();
        value["port"] = bad.clone();
        assert_eq!(
            parse_discovery_record(&encode_discovery(&value)),
            Err(DiscoveryRejection::InvalidPort),
            "bad port must reject: {bad}"
        );
    }

    #[test]
    fn parse_discovery_record_strictly_rejects_bad_handoff_control_pipe(
        bad in prop_oneof![
            Just(String::new()),
            Just(r"\\.\pipe\".to_owned()),
            Just(r"\\.\pipe\bad pipe".to_owned()),
            Just(r"\\.\pipe\bad\slash".to_owned()),
            Just(r"\\.\pipe\unicode-é".to_owned()),
            Just(r"\\server\pipe\ok".to_owned()),
            Just(format!(r"\\.\pipe\{}", "x".repeat(201))),
            any::<String>().prop_map(|name| format!(r"\\.\pipe\{name}!")),
            any::<u32>().prop_map(|offset| {
                let extra = usize::try_from(offset).unwrap_or(0) % 64;
                format!(r"\\.\pipe\{}", "x".repeat(201 + extra))
            }),
        ],
    ) {
        let mut value = valid_discovery_value();
        value["handoffControlPipe"] = Value::String(bad.clone());
        assert_eq!(
            parse_discovery_record(&encode_discovery(&value)),
            Err(DiscoveryRejection::InvalidHandoffControlPipe),
            "bad handoffControlPipe must reject: {bad:?}"
        );
    }

    #[test]
    fn parse_discovery_record_strictly_rejects_bad_launch_generation(
        bad in prop_oneof![
            Just(String::new()),
            Just("bad generation".to_owned()),
            Just("bad/generation".to_owned()),
            Just("é".to_owned()),
            Just("a".repeat(129)),
            any::<String>().prop_map(|value| format!("{value}!")),
            any::<u32>().prop_map(|offset| {
                let extra = usize::try_from(offset).unwrap_or(0) % 64;
                "a".repeat(129 + extra)
            }),
        ],
    ) {
        let mut value = valid_discovery_value();
        value["launchGeneration"] = Value::String(bad.clone());
        assert_eq!(
            parse_discovery_record(&encode_discovery(&value)),
            Err(DiscoveryRejection::InvalidLaunchGeneration),
            "bad launchGeneration must reject: {bad:?}"
        );
    }

    #[test]
    fn parse_discovery_record_round_trips_generated_valid_eleven_key_records(
        owner in prop_oneof![Just(DiscoveryOwner::Spawned), Just(DiscoveryOwner::Attached)],
        pid in 1u32..=u32::MAX,
        creation_time in any::<u64>().prop_map(|value| value.max(1)),
        port in 1u16..=u16::MAX,
        launch_generation in "[A-Za-z0-9_-]{1,128}",
        pipe_name in "[A-Za-z0-9._-]{1,200}",
        recorded_at in any::<u64>(),
    ) {
        let pipe = format!(r"\\.\pipe\{pipe_name}");
        let value = json!({
            "schema": DISCOVERY_SCHEMA,
            "owner": owner.as_str(),
            "root": FIXED_ROOT,
            "pid": pid,
            "creationTime": creation_time,
            "executablePath": FIXED_EXECUTABLE,
            "port": port,
            "launchGeneration": launch_generation,
            "protocolVersion": DISCOVERY_PROTOCOL_VERSION,
            "handoffControlPipe": pipe,
            "recordedAtUnixMs": recorded_at,
        });
        assert_eq!(
            value
                .as_object()
                .expect("generated record is an object")
                .len(),
            11
        );
        let bytes = encode_discovery(&value);
        let record = parse_discovery_record(&bytes).expect("generated discovery record must parse");
        assert_eq!(record.owner, owner);
        assert_eq!(
            record.root,
            canonicalize_absolute_path(FIXED_ROOT).expect("fixed root is absolute")
        );
        assert_eq!(record.pid, pid);
        assert_eq!(record.creation_time, creation_time);
        assert_eq!(
            record.executable_path,
            canonicalize_absolute_path(FIXED_EXECUTABLE).expect("fixed executable is absolute")
        );
        assert_eq!(record.port, port);
        assert_eq!(record.launch_generation, launch_generation);
        assert_eq!(record.protocol_version, DISCOVERY_PROTOCOL_VERSION);
        assert_eq!(record.handoff_control_pipe, pipe);
        assert_eq!(record.recorded_at_unix_ms, recorded_at);
        assert_eq!(parse_discovery_record(&bytes), Ok(record));
    }

    #[test]
    fn evaluate_renewal_response_never_panics_on_arbitrary_bytes(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        frame in vec(any::<u8>(), 0..=(MAX_RENEWAL_FRAME_BYTES + 256)),
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        if let Ok(launch_url) = evaluate_renewal_response(&request_id, &origin, &frame) {
            assert_eq!(launch_url.origin(), origin);
            assert_eq!(launch_url.profile(), COMPOSED_PROFILE);
            assert_eq!(launch_url.port(), port);
        }
    }

    #[test]
    fn evaluate_renewal_response_never_panics_on_arbitrary_utf8(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        text in arbitrary_text(),
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        if let Ok(launch_url) = evaluate_renewal_response(&request_id, &origin, text.as_bytes()) {
            assert_eq!(launch_url.origin(), origin);
            assert_eq!(launch_url.profile(), COMPOSED_PROFILE);
            assert_eq!(launch_url.port(), port);
        }
    }

    #[test]
    fn evaluate_renewal_response_rejects_embedded_lf_trailing_data_and_missing_terminator(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        mutation in 0u8..4,
        position in 0usize..=2048,
        suffix in "[A-Za-z0-9_][A-Za-z0-9_ ]{0,15}",
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        let entry = compose_loopback_launch_url(port, COMPOSED_PROFILE, &token, true);
        let base = compose_renewal_response_frame(&request_id, "accepted", "launchUrl", &entry);
        let mutated = match mutation {
            0 => {
                let mut bytes = base.clone();
                let insert_at = position % (bytes.len() + 1);
                bytes.insert(insert_at, b'\n');
                bytes
            }
            1 => {
                let mut bytes = base.clone();
                bytes.extend_from_slice(suffix.as_bytes());
                bytes
            }
            2 => {
                let mut bytes = base.clone();
                bytes.pop();
                bytes.extend_from_slice(suffix.as_bytes());
                bytes.push(b'\n');
                bytes
            }
            _ => {
                let mut bytes = base.clone();
                bytes.pop();
                bytes
            }
        };
        let error = evaluate_renewal_response(&request_id, &origin, &mutated)
            .expect_err("mutated renewal frame must reject");
        assert_eq!(error.code, "renewal_response_invalid");
        if mutation == 2 {
            assert!(
                error.detail.contains("trailing data"),
                "trailing JSON data must be named: {}",
                error.detail
            );
        } else {
            assert!(
                error.detail.contains("wire is invalid"),
                "wire framing mutation must be named: {}",
                error.detail
            );
        }
    }

    #[test]
    fn evaluate_renewal_response_rejects_wrong_key_order(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        left in 0usize..5,
        offset in 0usize..4,
        accepted in any::<bool>(),
    ) {
        let right = (left + 1 + offset) % 5;
        let origin = format!("http://127.0.0.1:{port}");
        let (status, tail_key, tail_value) = if accepted {
            (
                "accepted",
                "launchUrl",
                compose_loopback_launch_url(port, COMPOSED_PROFILE, &token, true),
            )
        } else {
            ("refused", "code", "host_refused".to_owned())
        };
        let frame = compose_reordered_renewal_response_frame(
            &request_id,
            status,
            tail_key,
            &tail_value,
            left,
            right,
        );
        let error = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect_err("reordered renewal response must reject");
        assert_eq!(error.code, "renewal_response_invalid");
        assert!(
            error.detail.contains("field order"),
            "reordered keys must be named: {}",
            error.detail
        );
    }

    #[test]
    fn evaluate_renewal_response_rejects_mismatched_request_id(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        accepted in any::<bool>(),
    ) {
        let other_request_id = toggle_last_character(&request_id);
        let origin = format!("http://127.0.0.1:{port}");
        let (status, tail_key, tail_value) = if accepted {
            (
                "accepted",
                "launchUrl",
                compose_loopback_launch_url(port, COMPOSED_PROFILE, &token, true),
            )
        } else {
            ("refused", "code", "host_refused".to_owned())
        };
        let frame = compose_renewal_response_frame(
            &other_request_id,
            status,
            tail_key,
            &tail_value,
        );
        let error = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect_err("mismatched requestId must reject");
        assert_eq!(error.code, "renewal_response_mismatch");
        assert!(
            error.detail.contains("requestId"),
            "mismatched requestId must be named: {}",
            error.detail
        );
    }

    #[test]
    fn evaluate_renewal_response_rejects_wrong_origin(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        with_slash in any::<bool>(),
    ) {
        let alternate_port = alternate_valid_port(port);
        let expected_origin = format!("http://127.0.0.1:{port}");
        let entry = compose_loopback_launch_url(
            alternate_port,
            COMPOSED_PROFILE,
            &token,
            with_slash,
        );
        let frame = compose_renewal_response_frame(&request_id, "accepted", "launchUrl", &entry);
        let error = evaluate_renewal_response(&request_id, &expected_origin, &frame)
            .expect_err("wrong renewal origin must reject");
        assert_eq!(error.code, "renewal_origin_mismatch");
        assert!(
            error.detail.contains("origin"),
            "origin mismatch must be named: {}",
            error.detail
        );
    }

    #[test]
    fn evaluate_renewal_response_rejects_non_composed_profile(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        profile_prefix in "[A-Za-z0-9_-]{1,60}",
    ) {
        let profile = format!("{profile_prefix}.");
        let origin = format!("http://127.0.0.1:{port}");
        let entry = compose_loopback_launch_url(port, &profile, &token, true);
        let frame = compose_renewal_response_frame(&request_id, "accepted", "launchUrl", &entry);
        let error = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect_err("non-composed renewal profile must reject");
        assert_eq!(error.code, "renewal_profile_mismatch");
        assert!(
            error.detail.contains("profile"),
            "profile mismatch must be named: {}",
            error.detail
        );
    }

    #[test]
    fn evaluate_renewal_response_rejects_oversize_frames(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        frame in vec(
            any::<u8>(),
            (MAX_RENEWAL_FRAME_BYTES + 1)..=(MAX_RENEWAL_FRAME_BYTES + 512),
        ),
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        let error = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect_err("oversize renewal frame must reject");
        assert_eq!(error.code, "renewal_response_oversize");
        assert!(
            error.detail.contains("frame bound"),
            "oversize frame must be named: {}",
            error.detail
        );
    }

    #[test]
    fn evaluate_renewal_response_accepts_frame_at_exact_byte_bound(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        let entry = compose_loopback_launch_url(port, COMPOSED_PROFILE, &token, true);
        let mut frame = compose_renewal_response_frame(&request_id, "accepted", "launchUrl", &entry);
        assert!(frame.len() < MAX_RENEWAL_FRAME_BYTES);
        let padding = MAX_RENEWAL_FRAME_BYTES - frame.len();
        frame.pop();
        frame.extend(std::iter::repeat_n(b' ', padding));
        frame.push(b'\n');
        assert_eq!(frame.len(), MAX_RENEWAL_FRAME_BYTES);
        let launch_url = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect("exactly bounded renewal frame must be accepted");
        assert_eq!(launch_url.origin(), origin);
        assert_eq!(launch_url.profile(), COMPOSED_PROFILE);
        assert_eq!(launch_url.port(), port);
        assert!(!format!("{launch_url:?}").contains(&token));
    }

    #[test]
    fn evaluate_renewal_response_accepts_and_round_trips_generated_accepted_responses(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        token in valid_bootstrap_token(),
        with_slash in any::<bool>(),
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        let entry = compose_loopback_launch_url(port, COMPOSED_PROFILE, &token, with_slash);
        let frame = compose_renewal_response_frame(&request_id, "accepted", "launchUrl", &entry);
        let launch_url = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect("accepted renewal response must evaluate");
        assert_eq!(launch_url.port(), port);
        assert_eq!(launch_url.profile(), COMPOSED_PROFILE);
        assert_eq!(launch_url.origin(), origin);
        assert_eq!(
            launch_url.clean_url(),
            format!("{origin}/#profile={COMPOSED_PROFILE}")
        );
        assert!(!launch_url.clean_url().contains(&token));
        assert!(!format!("{launch_url:?}").contains(&token));
        assert_eq!(
            launch_url,
            parse_launch_url(&entry).expect("accepted entry must match the returned launch URL")
        );
        let canonical = parse_launch_url(&format!("{}&boot={token}", launch_url.clean_url()))
            .expect("canonical accepted launch URL must reparse");
        assert_eq!(canonical, launch_url);
    }

    #[test]
    fn evaluate_renewal_response_accepts_and_round_trips_generated_refused_responses(
        request_id in "[A-Za-z0-9_-]{16,64}",
        port in valid_port(),
        status_code in "[a-z][a-z0-9_-]{0,63}",
    ) {
        let origin = format!("http://127.0.0.1:{port}");
        let frame = compose_renewal_response_frame(&request_id, "refused", "code", &status_code);
        let error = evaluate_renewal_response(&request_id, &origin, &frame)
            .expect_err("refused renewal response must fail closed");
        assert_eq!(error.code, "renewal_refused");
        assert_eq!(error.detail, status_code);
    }
}
