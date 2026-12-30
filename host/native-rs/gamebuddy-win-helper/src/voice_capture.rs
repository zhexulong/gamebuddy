use crate::win;
use std::collections::VecDeque;
use std::ffi::{OsStr, OsString, c_void};
use std::fs;
use std::io::{self, Write};
use std::mem::{align_of, size_of};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_DURATION_MS: i32 = 30_000;
const MIN_DURATION_MS: i32 = 100;
const MAX_DURATION_MS: i32 = 60_000;
const PROBE_DURATION_MS: i32 = 250;
const MAX_CAPTURE_BYTES: usize = 960_000;
const MIN_CAPTURE_BUFFER_BYTES: i32 = 3_200;
const CAPTURE_BYTES_PER_MS: i64 = 32;
const CAPTURE_BUFFER_SLACK_BYTES: i64 = 3_200;
const MAX_RESIDENT_REQUEST_ID_UNITS: usize = 128;
const MAX_RESIDENT_REASON_BYTES: usize = 80;

const WAVE_MAPPER: u32 = u32::MAX;
const WHDR_DONE: u32 = 1;
const WAVE_FORMAT_PCM: u16 = 1;
const CAPTURE_SAMPLE_RATE: u32 = 16_000;
const CAPTURE_CHANNELS: u16 = 1;
const CAPTURE_BITS_PER_SAMPLE: u16 = 16;
const CAPTURE_BLOCK_ALIGN: u16 = 2;
const CAPTURE_AVG_BYTES_PER_SEC: u32 = 32_000;

const WAVEHDR_BYTES: u32 = 48;
const WAVEINCAPS_BYTES: u32 = 80;

const E_DATA_FLOW_RENDER: i32 = 0;
const E_DATA_FLOW_CAPTURE: i32 = 1;
const E_ROLE_CONSOLE: i32 = 0;
const DEVICE_STATE_ACTIVE: u32 = 1;
const STGM_READ: u32 = 0;

const CAPTURE_FORMAT_LABEL: &str = "16000Hz_1ch_16bit";

const CLSID_MM_DEVICE_ENUMERATOR: win::Guid = win::Guid {
    data1: 0xBCDE_0395,
    data2: 0xE52F,
    data3: 0x467C,
    data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
};

const IID_IMM_DEVICE_ENUMERATOR: win::Guid = win::Guid {
    data1: 0xA956_64D2,
    data2: 0x9614,
    data3: 0x4F35,
    data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
};

const IID_IMM_ENDPOINT: win::Guid = win::Guid {
    data1: 0x1BE0_9788,
    data2: 0x6894,
    data3: 0x4089,
    data4: [0x85, 0x86, 0x9A, 0x2A, 0x6C, 0x26, 0x5A, 0xC5],
};

const PKEY_DEVICE_FRIENDLY_NAME: PropertyKey = PropertyKey {
    fmtid: win::Guid {
        data1: 0xA45C_254E,
        data2: 0xDF1C,
        data3: 0x4EFD,
        data4: [0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0],
    },
    pid: 14,
};

const PKEY_AUDIO_ENDPOINT_FORM_FACTOR: PropertyKey = PropertyKey {
    fmtid: win::Guid {
        data1: 0x1DA5_D803,
        data2: 0xD492,
        data3: 0x4EDD,
        data4: [0x8C, 0x23, 0xE0, 0xC0, 0xFF, 0xEE, 0x7F, 0x0E],
    },
    pid: 0,
};

#[repr(C, packed(1))]
pub(crate) struct WaveFormatEx {
    pub(crate) format_tag: u16,
    pub(crate) channels: u16,
    pub(crate) samples_per_sec: u32,
    pub(crate) avg_bytes_per_sec: u32,
    pub(crate) block_align: u16,
    pub(crate) bits_per_sample: u16,
    pub(crate) cb_size: u16,
}

#[repr(C)]
pub(crate) struct WaveHdr {
    pub(crate) data: *mut u8,
    pub(crate) buffer_length: u32,
    pub(crate) bytes_recorded: u32,
    pub(crate) user: usize,
    pub(crate) flags: u32,
    pub(crate) loops: u32,
    pub(crate) next: *mut WaveHdr,
    pub(crate) reserved: usize,
}

#[repr(C)]
#[derive(Default)]
pub(crate) struct WaveInCapsW {
    pub(crate) mid: u16,
    pub(crate) pid: u16,
    pub(crate) driver_version: u32,
    pub(crate) name: [u16; 32],
    pub(crate) formats: u32,
    pub(crate) channels: u16,
    pub(crate) reserved1: u16,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct PropertyKey {
    pub(crate) fmtid: win::Guid,
    pub(crate) pid: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) union PropVariantValue {
    pub(crate) raw: [u64; 2],
    pub(crate) pointer: *mut c_void,
    pub(crate) uint_value: u32,
}

#[repr(C)]
pub(crate) struct PropVariant {
    pub(crate) vt: u16,
    pub(crate) reserved: [u16; 3],
    pub(crate) value: PropVariantValue,
}

const _: () = assert!(size_of::<WaveFormatEx>() == 18);
const _: () = assert!(align_of::<WaveFormatEx>() == 1);
const _: () = assert!(size_of::<WaveHdr>() == WAVEHDR_BYTES as usize);
const _: () = assert!(align_of::<WaveHdr>() == 8);
const _: () = assert!(size_of::<WaveInCapsW>() == WAVEINCAPS_BYTES as usize);
const _: () = assert!(align_of::<WaveInCapsW>() == 4);
const _: () = assert!(size_of::<PropertyKey>() == 20);
const _: () = assert!(align_of::<PropertyKey>() == 4);
const _: () = assert!(size_of::<PropVariant>() == 24);
const _: () = assert!(align_of::<PropVariant>() == 8);

#[link(name = "winmm")]
unsafe extern "system" {
    fn waveInGetNumDevs() -> u32;

    #[link_name = "waveInGetDevCapsW"]
    fn wave_in_get_dev_caps_w(device_id: usize, caps: *mut WaveInCapsW, caps_size: u32) -> u32;

    #[link_name = "waveInOpen"]
    fn wave_in_open(
        handle: *mut win::Handle,
        device_id: u32,
        format: *const WaveFormatEx,
        callback: usize,
        instance: usize,
        flags: u32,
    ) -> u32;

    #[link_name = "waveInGetID"]
    fn wave_in_get_id(handle: win::Handle, device_id: *mut u32) -> u32;

    #[link_name = "waveInPrepareHeader"]
    fn wave_in_prepare_header(handle: win::Handle, header: *mut WaveHdr, header_size: u32) -> u32;

    #[link_name = "waveInAddBuffer"]
    fn wave_in_add_buffer(handle: win::Handle, header: *mut WaveHdr, header_size: u32) -> u32;

    #[link_name = "waveInStart"]
    fn wave_in_start(handle: win::Handle) -> u32;

    #[link_name = "waveInStop"]
    fn wave_in_stop(handle: win::Handle) -> u32;

    #[link_name = "waveInReset"]
    fn wave_in_reset(handle: win::Handle) -> u32;

    #[link_name = "waveInUnprepareHeader"]
    fn wave_in_unprepare_header(handle: win::Handle, header: *mut WaveHdr, header_size: u32)
    -> u32;

    #[link_name = "waveInClose"]
    fn wave_in_close(handle: win::Handle) -> u32;
}

#[link(name = "ole32")]
unsafe extern "system" {
    #[link_name = "PropVariantClear"]
    fn prop_variant_clear(variant: *mut PropVariant) -> win::HResult;
}

unsafe fn enumerator_enum_audio_endpoints(
    enumerator: *mut c_void,
    data_flow: i32,
    state_mask: u32,
    collection: *mut *mut c_void,
) -> win::HResult {
    // SAFETY: enumerator is a live IMMDeviceEnumerator pointer, collection is a writable interface-pointer location, and vtable slot 3 is EnumAudioEndpoints.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            i32,
            u32,
            *mut *mut c_void,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(enumerator, 3));
        function(enumerator, data_flow, state_mask, collection)
    }
}

unsafe fn enumerator_get_default_audio_endpoint(
    enumerator: *mut c_void,
    data_flow: i32,
    role: i32,
    device: *mut *mut c_void,
) -> win::HResult {
    // SAFETY: enumerator is a live IMMDeviceEnumerator pointer, device is a writable interface-pointer location, and vtable slot 4 is GetDefaultAudioEndpoint.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            i32,
            i32,
            *mut *mut c_void,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(enumerator, 4));
        function(enumerator, data_flow, role, device)
    }
}

unsafe fn collection_get_count(collection: *mut c_void, count: *mut u32) -> win::HResult {
    // SAFETY: collection is a live IMMDeviceCollection pointer, count is a writable UINT location, and vtable slot 3 is GetCount.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut u32) -> win::HResult =
            std::mem::transmute(crate::vtable_entry(collection, 3));
        function(collection, count)
    }
}

unsafe fn collection_item(
    collection: *mut c_void,
    index: u32,
    device: *mut *mut c_void,
) -> win::HResult {
    // SAFETY: collection is a live IMMDeviceCollection pointer, device is a writable interface-pointer location, and vtable slot 4 is Item.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            u32,
            *mut *mut c_void,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(collection, 4));
        function(collection, index, device)
    }
}

unsafe fn device_open_property_store(
    device: *mut c_void,
    access: u32,
    store: *mut *mut c_void,
) -> win::HResult {
    // SAFETY: device is a live IMMDevice pointer, store is a writable interface-pointer location, and vtable slot 4 is OpenPropertyStore.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            u32,
            *mut *mut c_void,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(device, 4));
        function(device, access, store)
    }
}

unsafe fn device_get_id(device: *mut c_void, id: *mut *mut u16) -> win::HResult {
    // SAFETY: device is a live IMMDevice pointer, id is a writable string-pointer location, and vtable slot 5 is GetId.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut *mut u16) -> win::HResult =
            std::mem::transmute(crate::vtable_entry(device, 5));
        function(device, id)
    }
}

unsafe fn endpoint_get_data_flow(endpoint: *mut c_void, flow: *mut i32) -> win::HResult {
    // SAFETY: endpoint is a live IMMEndpoint pointer, flow is a writable EDataFlow location, and vtable slot 3 is GetDataFlow.
    unsafe {
        let function: unsafe extern "system" fn(*mut c_void, *mut i32) -> win::HResult =
            std::mem::transmute(crate::vtable_entry(endpoint, 3));
        function(endpoint, flow)
    }
}

unsafe fn unknown_query_interface(
    instance: *mut c_void,
    interface_id: *const win::Guid,
    result: *mut *mut c_void,
) -> win::HResult {
    // SAFETY: instance is a live COM interface pointer, interface_id is a valid GUID pointer, result is writable, and vtable slot 0 is QueryInterface.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            *const win::Guid,
            *mut *mut c_void,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(instance, 0));
        function(instance, interface_id, result)
    }
}

unsafe fn property_store_get_value(
    store: *mut c_void,
    key: *const PropertyKey,
    value: *mut PropVariant,
) -> win::HResult {
    // SAFETY: store is a live IPropertyStore pointer, key is a valid PROPERTYKEY pointer, value is a writable PROPVARIANT, and vtable slot 5 is GetValue.
    unsafe {
        let function: unsafe extern "system" fn(
            *mut c_void,
            *const PropertyKey,
            *mut PropVariant,
        ) -> win::HResult = std::mem::transmute(crate::vtable_entry(store, 5));
        function(store, key, value)
    }
}

struct Diagnostics {
    device_index: i32,
    endpoint_id: String,
    format: String,
    data_flow: String,
    form_factor: String,
}

impl Diagnostics {
    fn new() -> Self {
        Self {
            device_index: -1,
            endpoint_id: String::new(),
            format: String::from(CAPTURE_FORMAT_LABEL),
            data_flow: String::from("unknown"),
            form_factor: String::from("unknown"),
        }
    }

    fn reset(&mut self) {
        *self = Self::new();
    }

    fn begin_capture(&mut self, device_index: i32, selection: &str) {
        self.device_index = device_index;
        self.format = String::from(CAPTURE_FORMAT_LABEL);
        self.endpoint_id = selection
            .strip_prefix("wasapi:")
            .map(|value| safe_diagnostic_token(value, 64))
            .unwrap_or_default();
        self.data_flow = String::from("unknown");
        self.form_factor = String::from("unknown");
    }

    fn set_endpoint(&mut self, endpoint: &EndpointSnapshot) {
        self.endpoint_id = safe_diagnostic_token(&endpoint.endpoint_id, 64);
        self.data_flow = safe_diagnostic_token(&endpoint.data_flow, 32);
        self.form_factor = safe_diagnostic_token(&endpoint.form_factor, 48);
    }

    fn context_fields(&self) -> String {
        format!(
            "\"deviceIndex\":{},\"endpointId\":{},\"format\":{},\"dataFlow\":{},\"formFactor\":{}",
            self.device_index,
            crate::json_string(&self.endpoint_id),
            crate::json_string(&self.format),
            crate::json_string(&self.data_flow),
            crate::json_string(&self.form_factor)
        )
    }
}

#[derive(Debug)]
struct VoiceFailure {
    reason: String,
}

impl VoiceFailure {
    fn new(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
        }
    }
}

fn wavein_failure(operation: &str, code: u32) -> VoiceFailure {
    VoiceFailure::new(format!("{}_{}", operation, code))
}

fn failure_json(reason: &str, diagnostics: &Diagnostics) -> String {
    format!(
        "{{\"state\":\"failed\",\"reason\":{},{}}}",
        crate::json_string(reason),
        diagnostics.context_fields()
    )
}

fn resident_failure_json(
    request_id: Option<&str>,
    reason: &str,
    diagnostics: &Diagnostics,
) -> String {
    let mut output = String::from("{\"state\":\"failed\"");
    if let Some(id) = request_id {
        output.push_str(",\"requestId\":");
        output.push_str(&crate::json_string(id));
    }
    output.push_str(",\"reason\":");
    output.push_str(&crate::json_string(reason));
    output.push(',');
    output.push_str(&diagnostics.context_fields());
    output.push('}');
    output
}

fn emit_stdout_line(line: &str) -> bool {
    let stdout = io::stdout();
    let mut handle = stdout.lock();
    writeln!(handle, "{}", line).is_ok() && handle.flush().is_ok()
}

fn emit_stderr_line(line: &str) {
    let stderr = io::stderr();
    let mut handle = stderr.lock();
    let _ = writeln!(handle, "{}", line);
    let _ = handle.flush();
}

fn fail_non_resident(failure: &VoiceFailure, diagnostics: &Diagnostics) -> i32 {
    emit_stderr_line(&failure_json(&failure.reason, diagnostics));
    1
}

fn fail_resident_startup(failure: &VoiceFailure, diagnostics: &Diagnostics) -> i32 {
    let reason = resident_safe_reason(&failure.reason);
    let line = failure_json(&reason, diagnostics);
    let _ = emit_stdout_line(&line);
    emit_stderr_line(&line);
    3
}

fn safe_diagnostic_token(value: &str, max_length: usize) -> String {
    let mut output = String::new();
    for (length, unit) in value.encode_utf16().enumerate() {
        if length >= max_length {
            break;
        }
        let character = char::from_u32(u32::from(unit)).unwrap_or('_');
        let allowed = character.is_ascii_alphanumeric()
            || matches!(character, '_' | '.' | '{' | '}' | ':' | '-');
        output.push(if allowed { character } else { '_' });
    }
    output
}

fn resident_safe_reason(reason: &str) -> String {
    if !reason.is_empty()
        && reason.len() <= MAX_RESIDENT_REASON_BYTES
        && reason
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b':' | b'-'))
    {
        reason.to_string()
    } else {
        String::from("resident_capture_failed")
    }
}

#[derive(Clone, Default)]
struct EndpointSnapshot {
    name: String,
    data_flow: String,
    form_factor: String,
    endpoint_id: String,
    is_loopback: bool,
}

fn name_looks_like_loopback(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let lowered = value.to_lowercase();
    const HINTS: [&str; 11] = [
        "stereo mix",
        "立体声混音",
        "what u hear",
        "what you hear",
        "wave out mix",
        "loopback",
        "virtual audio",
        "vb-audio",
        "cable output",
        "voicemeeter",
        "virtual cable",
    ];
    HINTS.iter().any(|hint| lowered.contains(hint))
}

fn is_loopback(data_flow: &str, form_factor: &str, name: &str, wave_name: &str) -> bool {
    if data_flow == "render" {
        return true;
    }
    if matches!(
        form_factor,
        "Speakers"
            | "Headphones"
            | "SPDIF"
            | "DigitalAudioDisplayDevice"
            | "RemoteNetworkDevice"
            | "UnknownDigitalPassthrough"
    ) {
        return true;
    }
    name_looks_like_loopback(name) || name_looks_like_loopback(wave_name)
}

fn form_factor_name(value: u32) -> String {
    match value {
        0 => String::from("RemoteNetworkDevice"),
        1 => String::from("Speakers"),
        2 => String::from("LineLevel"),
        3 => String::from("Headphones"),
        4 => String::from("Microphone"),
        5 => String::from("Headset"),
        6 => String::from("Handset"),
        7 => String::from("UnknownDigitalPassthrough"),
        8 => String::from("SPDIF"),
        9 => String::from("DigitalAudioDisplayDevice"),
        10 => String::from("UnknownFormFactor"),
        other => format!("UnknownFormFactor_{}", other),
    }
}

fn data_flow_name(flow: i32) -> &'static str {
    match flow {
        E_DATA_FLOW_RENDER => "render",
        E_DATA_FLOW_CAPTURE => "capture",
        _ => "unknown",
    }
}

fn unknown_endpoint(wave_name: &str) -> EndpointSnapshot {
    EndpointSnapshot {
        name: wave_name.to_string(),
        data_flow: String::from("unknown"),
        form_factor: String::from("unknown"),
        endpoint_id: String::new(),
        is_loopback: is_loopback("unknown", "unknown", wave_name, wave_name),
    }
}

fn contains_ignore_case(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

fn equals_ignore_case(left: &str, right: &str) -> bool {
    left.eq_ignore_ascii_case(right) || left.to_lowercase() == right.to_lowercase()
}

fn match_endpoint(endpoints: &[EndpointSnapshot], wave_name: &str) -> EndpointSnapshot {
    let trimmed = wave_name.trim();
    let mut exact: Option<&EndpointSnapshot> = None;
    let mut partial: Option<&EndpointSnapshot> = None;
    for endpoint in endpoints {
        let endpoint_name = endpoint.name.trim();
        if !endpoint_name.is_empty()
            && !trimmed.is_empty()
            && equals_ignore_case(endpoint_name, trimmed)
        {
            if endpoint.data_flow == "capture" {
                exact = Some(endpoint);
                break;
            }
            if exact.is_none() {
                exact = Some(endpoint);
            }
        } else if partial.is_none()
            && !endpoint_name.is_empty()
            && !trimmed.is_empty()
            && (contains_ignore_case(endpoint_name, trimmed)
                || contains_ignore_case(trimmed, endpoint_name))
        {
            partial = Some(endpoint);
        }
    }
    if let Some(matched) = exact.or(partial) {
        EndpointSnapshot {
            name: matched.name.clone(),
            data_flow: matched.data_flow.clone(),
            form_factor: matched.form_factor.clone(),
            endpoint_id: matched.endpoint_id.clone(),
            is_loopback: is_loopback(
                &matched.data_flow,
                &matched.form_factor,
                &matched.name,
                trimmed,
            ),
        }
    } else {
        unknown_endpoint(trimmed)
    }
}

fn is_valid_endpoint_id(value: &str) -> bool {
    if value.is_empty() || value.len() > 128 {
        return false;
    }
    value.bytes().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'{' | b'}' | b':' | b'-')
    })
}

fn validate_device_selection(device: &str) -> Result<String, VoiceFailure> {
    if device == "default" {
        return Ok(String::from("default"));
    }
    if let Some(rest) = device.strip_prefix("wavein:") {
        if (1..=4).contains(&rest.len()) && rest.bytes().all(|byte| byte.is_ascii_digit()) {
            return Ok(device.to_string());
        }
    } else if let Some(rest) = device.strip_prefix("wasapi:")
        && is_valid_endpoint_id(rest)
    {
        return Ok(device.to_string());
    }
    Err(VoiceFailure::new("invalid_windows_input_device"))
}

fn is_windows_os(value: Option<&str>) -> bool {
    value.is_some_and(|os| os.eq_ignore_ascii_case("Windows_NT"))
}

fn capture_buffer_bytes(milliseconds: i32) -> Result<usize, VoiceFailure> {
    let requested = i64::from(milliseconds)
        .saturating_mul(CAPTURE_BYTES_PER_MS)
        .saturating_add(CAPTURE_BUFFER_SLACK_BYTES);
    let minimum = i64::from(MIN_CAPTURE_BUFFER_BYTES);
    let clamped = requested.clamp(minimum, MAX_CAPTURE_BYTES as i64);
    usize::try_from(clamped).map_err(|_| VoiceFailure::new("windows_capture_failed"))
}

fn capture_format() -> WaveFormatEx {
    WaveFormatEx {
        format_tag: WAVE_FORMAT_PCM,
        channels: CAPTURE_CHANNELS,
        samples_per_sec: CAPTURE_SAMPLE_RATE,
        avg_bytes_per_sec: CAPTURE_AVG_BYTES_PER_SEC,
        block_align: CAPTURE_BLOCK_ALIGN,
        bits_per_sample: CAPTURE_BITS_PER_SAMPLE,
        cb_size: 0,
    }
}

fn base64_digit(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, ()> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|byte| !(byte.is_ascii_whitespace() || *byte == 0x0b))
        .collect();
    if !cleaned.len().is_multiple_of(4) {
        return Err(());
    }
    let chunks = cleaned.as_chunks::<4>().0;
    let mut output = Vec::with_capacity(chunks.len() * 3);
    let chunk_count = chunks.len();
    for (chunk_index, chunk) in chunks.iter().enumerate() {
        let is_last = chunk_index + 1 == chunk_count;
        let mut values = [0u8; 4];
        let mut padding = 0usize;
        for (position, &byte) in chunk.iter().enumerate() {
            if byte == b'=' {
                if !is_last || position < 2 {
                    return Err(());
                }
                padding += 1;
                values[position] = 0;
            } else {
                if padding > 0 {
                    return Err(());
                }
                values[position] = base64_digit(byte).ok_or(())?;
            }
        }
        output.push((values[0] << 2) | (values[1] >> 4));
        if padding == 0 {
            output.push((values[1] << 4) | (values[2] >> 2));
            output.push((values[2] << 6) | values[3]);
        } else if padding == 1 {
            output.push((values[1] << 4) | (values[2] >> 2));
        }
    }
    Ok(output)
}

fn decode_base64_path(value: &str) -> Result<String, ()> {
    let bytes = decode_base64(value)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Debug)]
struct ParsedResidentCapture {
    request_id: String,
    pcm_path: PathBuf,
    ready_path: PathBuf,
    receipt_path: PathBuf,
    max_ms: i32,
}

fn parse_resident_capture_line(
    line: &str,
) -> Result<ParsedResidentCapture, (Option<String>, VoiceFailure)> {
    let parts: Vec<&str> = line.split('|').collect();
    if parts.len() != 6 {
        return Err((None, VoiceFailure::new("resident_protocol_invalid")));
    }
    let request_id = parts[1].to_string();
    let request_id_units = request_id.encode_utf16().count();
    if request_id_units == 0 || request_id_units > MAX_RESIDENT_REQUEST_ID_UNITS {
        return Err((
            Some(request_id),
            VoiceFailure::new("resident_request_invalid"),
        ));
    }
    let pcm_path = decode_base64_path(parts[2]).map_err(|_| {
        (
            Some(request_id.clone()),
            VoiceFailure::new("resident_capture_failed"),
        )
    })?;
    let ready_path = decode_base64_path(parts[3]).map_err(|_| {
        (
            Some(request_id.clone()),
            VoiceFailure::new("resident_capture_failed"),
        )
    })?;
    let receipt_path = decode_base64_path(parts[4]).map_err(|_| {
        (
            Some(request_id.clone()),
            VoiceFailure::new("resident_capture_failed"),
        )
    })?;
    let trimmed = parts[5].trim();
    let max_ms = match trimmed.parse::<i32>() {
        Ok(value) if (MIN_DURATION_MS..=MAX_DURATION_MS).contains(&value) => value,
        _ => {
            return Err((
                Some(request_id),
                VoiceFailure::new("invalid_capture_duration"),
            ));
        }
    };
    Ok(ParsedResidentCapture {
        request_id,
        pcm_path: PathBuf::from(pcm_path),
        ready_path: PathBuf::from(ready_path),
        receipt_path: PathBuf::from(receipt_path),
        max_ms,
    })
}

fn wide_caps_name(caps: &WaveInCapsW) -> String {
    let end = caps
        .name
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(caps.name.len());
    let name = String::from_utf16_lossy(&caps.name[..end]);
    if name.is_empty() {
        String::from("unknown")
    } else {
        name
    }
}

fn create_enumerator() -> Option<crate::ComPtr> {
    let mut raw: *mut c_void = ptr::null_mut();
    // SAFETY: both GUID pointers are valid statics, CLSCTX_INPROC_SERVER is valid, the outer pointer may be null, and raw is a valid writable output location.
    let hr = unsafe {
        win::co_create_instance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            ptr::null_mut(),
            win::CLSCTX_INPROC_SERVER,
            &IID_IMM_DEVICE_ENUMERATOR,
            &mut raw,
        )
    };
    let pointer = crate::ComPtr::new(raw);
    if hr < 0 {
        drop(pointer);
        return None;
    }
    pointer
}

fn read_device_id(device: *mut c_void) -> String {
    let mut raw: *mut u16 = ptr::null_mut();
    // SAFETY: device is a live IMMDevice pointer and raw is a valid writable string-pointer location.
    let hr = unsafe { device_get_id(device, &mut raw) };
    let result = if hr >= 0 && !raw.is_null() {
        crate::wide_ptr_to_string(raw)
    } else {
        String::new()
    };
    if !raw.is_null() {
        // SAFETY: raw is a non-null string pointer allocated by IMMDevice::GetId with CoTaskMemAlloc.
        unsafe {
            win::co_task_mem_free(raw.cast::<c_void>());
        }
    }
    result
}

fn open_property_store(device: *mut c_void) -> Option<crate::ComPtr> {
    let mut raw: *mut c_void = ptr::null_mut();
    // SAFETY: device is a live IMMDevice pointer, STGM_READ is a valid access mode, and raw is a writable interface-pointer location.
    let hr = unsafe { device_open_property_store(device, STGM_READ, &mut raw) };
    let pointer = crate::ComPtr::new(raw);
    if hr < 0 {
        drop(pointer);
        return None;
    }
    pointer
}

fn query_endpoint(device: *mut c_void) -> Option<crate::ComPtr> {
    let mut raw: *mut c_void = ptr::null_mut();
    // SAFETY: device is a live COM interface pointer, IID_IMM_ENDPOINT is a valid static GUID, and raw is a writable interface-pointer location.
    let hr = unsafe { unknown_query_interface(device, &IID_IMM_ENDPOINT, &mut raw) };
    let pointer = crate::ComPtr::new(raw);
    if hr < 0 {
        drop(pointer);
        return None;
    }
    pointer
}

fn prop_variant_zeroed() -> PropVariant {
    PropVariant {
        vt: 0,
        reserved: [0; 3],
        value: PropVariantValue { raw: [0; 2] },
    }
}

fn read_string_property(store: *mut c_void, key: *const PropertyKey) -> Option<String> {
    let mut value = prop_variant_zeroed();
    // SAFETY: store is a live IPropertyStore pointer, key is a valid PROPERTYKEY pointer, and value is a writable PROPVARIANT.
    let hr = unsafe { property_store_get_value(store, key, &mut value) };
    let result = if hr == 0 {
        let vt = value.vt;
        // SAFETY: union pointer field is only read when vt is VT_LPWSTR (31) or VT_BSTR (8) per the PROPVARIANT representation.
        let pointer = unsafe { value.value.pointer };
        if (vt == 31 || vt == 8) && !pointer.is_null() {
            Some(crate::wide_ptr_to_string(pointer.cast::<u16>()))
        } else {
            None
        }
    } else {
        None
    };
    if value.vt != 0 {
        // SAFETY: value.vt is non-zero so the PROPVARIANT was populated by GetValue and has not been cleared.
        unsafe {
            let _ = prop_variant_clear(&mut value);
        }
    }
    result
}

fn read_uint_property(store: *mut c_void, key: *const PropertyKey) -> Option<u32> {
    let mut value = prop_variant_zeroed();
    // SAFETY: store is a live IPropertyStore pointer, key is a valid PROPERTYKEY pointer, and value is a writable PROPVARIANT.
    let hr = unsafe { property_store_get_value(store, key, &mut value) };
    let result = if hr == 0 {
        // SAFETY: the union's uint_value overlays the first four bytes of the PROPVARIANT value union for the integer vt cases handled below.
        let raw = unsafe { value.value.uint_value };
        match value.vt {
            3 | 19 | 21 | 22 | 23 => Some(raw),
            2 | 18 => Some(raw & 0xFFFF),
            _ => None,
        }
    } else {
        None
    };
    if value.vt != 0 {
        // SAFETY: value.vt is non-zero so the PROPVARIANT was populated by GetValue and has not been cleared.
        unsafe {
            let _ = prop_variant_clear(&mut value);
        }
    }
    result
}

fn read_endpoint(device: *mut c_void, flow: i32) -> EndpointSnapshot {
    let endpoint_id = read_device_id(device);
    let mut name = String::from("unknown");
    let mut form_factor = String::from("UnknownFormFactor");
    if let Some(store) = open_property_store(device) {
        if let Some(friendly) = read_string_property(store.raw(), &PKEY_DEVICE_FRIENDLY_NAME)
            && !friendly.is_empty()
        {
            name = friendly.trim().to_string();
        }
        if let Some(value) = read_uint_property(store.raw(), &PKEY_AUDIO_ENDPOINT_FORM_FACTOR) {
            form_factor = form_factor_name(value);
        }
    }
    let mut actual_flow = flow;
    if let Some(endpoint) = query_endpoint(device) {
        let mut reported: i32 = 0;
        // SAFETY: endpoint is a live IMMEndpoint pointer and reported is a writable EDataFlow location.
        if unsafe { endpoint_get_data_flow(endpoint.raw(), &mut reported) } == 0 {
            actual_flow = reported;
        }
    }
    let data_flow = data_flow_name(actual_flow).to_string();
    let loopback = is_loopback(&data_flow, &form_factor, &name, "");
    EndpointSnapshot {
        name,
        data_flow,
        form_factor,
        endpoint_id,
        is_loopback: loopback,
    }
}

fn read_endpoints() -> Vec<EndpointSnapshot> {
    let mut result = Vec::new();
    let Some(_com) = crate::ComInit::new().ok() else {
        return result;
    };
    let Some(enumerator) = create_enumerator() else {
        return result;
    };
    for flow in E_DATA_FLOW_RENDER..=E_DATA_FLOW_CAPTURE {
        let mut collection_raw: *mut c_void = ptr::null_mut();
        // SAFETY: enumerator is live, flow is a valid EDataFlow value, DEVICE_STATE_ACTIVE is a valid state mask, and collection_raw is a writable output location.
        let hr = unsafe {
            enumerator_enum_audio_endpoints(
                enumerator.raw(),
                flow,
                DEVICE_STATE_ACTIVE,
                &mut collection_raw,
            )
        };
        let collection = crate::ComPtr::new(collection_raw);
        if hr < 0 || collection.is_none() {
            drop(collection);
            continue;
        }
        let Some(collection) = collection else {
            continue;
        };
        let mut count: u32 = 0;
        // SAFETY: collection is a live IMMDeviceCollection pointer and count is a writable UINT location.
        if unsafe { collection_get_count(collection.raw(), &mut count) } != 0 {
            continue;
        }
        for index in 0..count {
            let mut device_raw: *mut c_void = ptr::null_mut();
            // SAFETY: collection is live, index is within its reported count, and device_raw is a writable interface-pointer location.
            let item_hr = unsafe { collection_item(collection.raw(), index, &mut device_raw) };
            let device = crate::ComPtr::new(device_raw);
            if item_hr != 0 || device.is_none() {
                drop(device);
                continue;
            }
            let Some(device) = device else {
                continue;
            };
            result.push(read_endpoint(device.raw(), flow));
        }
    }
    result
}

fn read_default_capture_endpoint() -> Option<EndpointSnapshot> {
    let _com = crate::ComInit::new().ok()?;
    let enumerator = create_enumerator()?;
    let mut device_raw: *mut c_void = ptr::null_mut();
    // SAFETY: enumerator is live, E_DATA_FLOW_CAPTURE and E_ROLE_CONSOLE are valid enum values, and device_raw is a writable interface-pointer location.
    let hr = unsafe {
        enumerator_get_default_audio_endpoint(
            enumerator.raw(),
            E_DATA_FLOW_CAPTURE,
            E_ROLE_CONSOLE,
            &mut device_raw,
        )
    };
    let device = crate::ComPtr::new(device_raw);
    if hr < 0 {
        drop(device);
        return None;
    }
    let device = device?;
    Some(read_endpoint(device.raw(), E_DATA_FLOW_CAPTURE))
}

fn resolve_endpoint(
    endpoints: &[EndpointSnapshot],
    default_selection: bool,
    wave_name: &str,
) -> EndpointSnapshot {
    if default_selection && let Some(mut preferred) = read_default_capture_endpoint() {
        preferred.is_loopback = is_loopback(
            &preferred.data_flow,
            &preferred.form_factor,
            &preferred.name,
            wave_name,
        );
        return preferred;
    }
    match_endpoint(endpoints, wave_name)
}

fn resolve_single_endpoint(default_selection: bool, wave_name: &str) -> EndpointSnapshot {
    let endpoints = read_endpoints();
    resolve_endpoint(&endpoints, default_selection, wave_name)
}

fn resolve_selected_endpoint(
    selection: &str,
    default_selection: bool,
    wave_name: &str,
    diagnostics: &mut Diagnostics,
) -> Result<EndpointSnapshot, VoiceFailure> {
    if let Some(endpoint_id) = selection.strip_prefix("wasapi:") {
        diagnostics.endpoint_id = safe_diagnostic_token(endpoint_id, 64);
        let endpoints = read_endpoints();
        for endpoint in &endpoints {
            if !equals_ignore_case(&endpoint.endpoint_id, endpoint_id) {
                continue;
            }
            diagnostics.set_endpoint(endpoint);
            if endpoint.data_flow != "capture" || endpoint.is_loopback {
                return Err(VoiceFailure::new("input_device_loopback_rejected"));
            }
            let mut result = endpoint.clone();
            result.is_loopback = is_loopback(
                &endpoint.data_flow,
                &endpoint.form_factor,
                &endpoint.name,
                wave_name,
            );
            return Ok(result);
        }
        return Err(VoiceFailure::new("endpoint_not_found"));
    }
    let endpoint = resolve_single_endpoint(default_selection, wave_name);
    if endpoint.is_loopback {
        diagnostics.set_endpoint(&endpoint);
        return Err(VoiceFailure::new("input_device_loopback_rejected"));
    }
    Ok(endpoint)
}

fn resolve_selection(selection: &str, diagnostics: &mut Diagnostics) -> Result<i32, VoiceFailure> {
    diagnostics.reset();
    if selection.is_empty() || selection == "default" {
        return Ok(-1);
    }
    if let Some(rest) = selection.strip_prefix("wavein:") {
        let parsed =
            if (1..=4).contains(&rest.len()) && rest.bytes().all(|byte| byte.is_ascii_digit()) {
                rest.parse::<i32>()
                    .ok()
                    .filter(|value| (0..=9999).contains(value))
            } else {
                None
            };
        let Some(index) = parsed else {
            diagnostics.endpoint_id = safe_diagnostic_token(selection, 64);
            return Err(VoiceFailure::new("invalid_windows_input_device"));
        };
        diagnostics.device_index = index;
        return Ok(index);
    }
    let Some(endpoint_id) = selection.strip_prefix("wasapi:") else {
        diagnostics.endpoint_id = safe_diagnostic_token(selection, 64);
        return Err(VoiceFailure::new("invalid_windows_input_device"));
    };
    diagnostics.endpoint_id = safe_diagnostic_token(endpoint_id, 64);
    if !is_valid_endpoint_id(endpoint_id) {
        return Err(VoiceFailure::new("invalid_windows_input_device"));
    }
    let endpoints = read_endpoints();
    let Some(selected) = endpoints
        .iter()
        .find(|endpoint| equals_ignore_case(&endpoint.endpoint_id, endpoint_id))
    else {
        return Err(VoiceFailure::new("endpoint_not_found"));
    };
    diagnostics.set_endpoint(selected);
    if selected.data_flow != "capture" || selected.is_loopback {
        return Err(VoiceFailure::new("input_device_loopback_rejected"));
    }
    // SAFETY: waveInGetNumDevs takes no arguments and returns the number of waveIn input devices.
    let count = unsafe { waveInGetNumDevs() };
    for index in 0..count {
        let mut caps = WaveInCapsW::default();
        // SAFETY: index is within the count reported by waveInGetNumDevs, caps is writable for WAVEINCAPS_BYTES bytes, and the size matches WAVEINCAPSW.
        let result = unsafe { wave_in_get_dev_caps_w(index as usize, &mut caps, WAVEINCAPS_BYTES) };
        if result != 0 {
            continue;
        }
        let wave_name = wide_caps_name(&caps);
        let endpoint = resolve_endpoint(&endpoints, false, &wave_name);
        if equals_ignore_case(&endpoint.endpoint_id, endpoint_id) {
            let device_index =
                i32::try_from(index).map_err(|_| VoiceFailure::new("endpoint_not_found"))?;
            diagnostics.device_index = device_index;
            diagnostics.set_endpoint(&endpoint);
            if endpoint.is_loopback {
                return Err(VoiceFailure::new("input_device_loopback_rejected"));
            }
            return Ok(device_index);
        }
    }
    Err(VoiceFailure::new("endpoint_not_found"))
}

struct ListedDevice {
    id: String,
    name: String,
    is_loopback: bool,
    endpoint_data_flow: String,
    endpoint_form_factor: String,
    endpoint_id: String,
}

fn list_devices(diagnostics: &mut Diagnostics) -> Result<Vec<ListedDevice>, VoiceFailure> {
    // SAFETY: waveInGetNumDevs takes no arguments and returns the number of waveIn input devices.
    let count = unsafe { waveInGetNumDevs() };
    let endpoints = read_endpoints();
    let mut devices = Vec::new();
    for index in 0..count {
        diagnostics.reset();
        diagnostics.device_index = i32::try_from(index).unwrap_or(i32::MAX);
        let mut caps = WaveInCapsW::default();
        // SAFETY: index is within the count reported by waveInGetNumDevs, caps is writable for WAVEINCAPS_BYTES bytes, and the size matches WAVEINCAPSW.
        let result = unsafe { wave_in_get_dev_caps_w(index as usize, &mut caps, WAVEINCAPS_BYTES) };
        if result != 0 {
            return Err(wavein_failure("wavein_get_caps", result));
        }
        let name = wide_caps_name(&caps);
        let endpoint = resolve_endpoint(&endpoints, false, &name);
        diagnostics.set_endpoint(&endpoint);
        let id = if is_valid_endpoint_id(&endpoint.endpoint_id) {
            format!("wasapi:{}", endpoint.endpoint_id)
        } else {
            format!("wavein:{}", index)
        };
        devices.push(ListedDevice {
            id,
            name,
            is_loopback: endpoint.is_loopback,
            endpoint_data_flow: endpoint.data_flow,
            endpoint_form_factor: endpoint.form_factor,
            endpoint_id: endpoint.endpoint_id,
        });
    }
    Ok(devices)
}

fn list_json(devices: &[ListedDevice]) -> String {
    let mut output = String::from("[");
    for (index, device) in devices.iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"id\":");
        output.push_str(&crate::json_string(&device.id));
        output.push_str(",\"name\":");
        output.push_str(&crate::json_string(&device.name));
        output.push_str(",\"isLoopback\":");
        output.push_str(if device.is_loopback { "true" } else { "false" });
        output.push_str(",\"endpointDataFlow\":");
        output.push_str(&crate::json_string(&device.endpoint_data_flow));
        output.push_str(",\"endpointFormFactor\":");
        output.push_str(&crate::json_string(&device.endpoint_form_factor));
        output.push_str(",\"endpointId\":");
        output.push_str(&crate::json_string(&device.endpoint_id));
        output.push('}');
    }
    output.push(']');
    output
}

struct WaveInSession {
    handle: win::Handle,
    header: Option<Box<WaveHdr>>,
    buffer: Vec<u8>,
    prepared: bool,
}

impl WaveInSession {
    fn new(handle: win::Handle, buffer_length: usize) -> Self {
        let mut buffer = vec![0u8; buffer_length];
        // SAFETY: WaveHdr is a #[repr(C)] struct whose fields are raw pointers and integers, so an all-zero bit pattern is a valid null-initialized value.
        let mut header = Box::new(unsafe { std::mem::zeroed::<WaveHdr>() });
        header.data = buffer.as_mut_ptr();
        header.buffer_length = u32::try_from(buffer_length).unwrap_or(0);
        Self {
            handle,
            header: Some(header),
            buffer,
            prepared: false,
        }
    }

    fn header_ptr(&mut self) -> *mut WaveHdr {
        self.header
            .as_mut()
            .map_or(ptr::null_mut(), |header| header.as_mut() as *mut WaveHdr)
    }

    fn is_done(&self) -> bool {
        let Some(header) = self.header.as_deref() else {
            return false;
        };
        let flags_pointer = ptr::addr_of!(header.flags);
        // SAFETY: header is owned by this session for its lifetime and the waveIn driver may update flags asynchronously, so it is read volatilely.
        let flags = unsafe { ptr::read_volatile(flags_pointer) };
        flags & WHDR_DONE != 0
    }

    fn recorded_bytes(&self) -> u32 {
        let Some(header) = self.header.as_deref() else {
            return 0;
        };
        let recorded_pointer = ptr::addr_of!(header.bytes_recorded);
        // SAFETY: header is owned by this session for its lifetime and the waveIn driver may update bytes_recorded asynchronously, so it is read volatilely.
        unsafe { ptr::read_volatile(recorded_pointer) }
    }

    fn cleanup(&mut self) {
        if self.handle == 0 {
            return;
        }
        let handle = self.handle;
        self.handle = 0;
        // SAFETY: handle is a live waveIn handle opened by waveInOpen that has not been closed.
        unsafe {
            let _ = wave_in_reset(handle);
        }
        let mut unprepare_failed = false;
        if self.prepared {
            self.prepared = false;
            let header_pointer = self.header_ptr();
            let result = if header_pointer.is_null() {
                1
            } else {
                // SAFETY: header_pointer refers to the Box-allocated WAVEHDR prepared for this handle and waveInReset was attempted.
                unsafe { wave_in_unprepare_header(handle, header_pointer, WAVEHDR_BYTES) }
            };
            if result != 0 {
                unprepare_failed = true;
            }
        }
        // SAFETY: handle is a live waveIn handle opened by waveInOpen and not yet closed.
        unsafe {
            let _ = wave_in_close(handle);
        }
        if unprepare_failed {
            if let Some(header) = self.header.take() {
                std::mem::forget(header);
            }
            let buffer = std::mem::take(&mut self.buffer);
            std::mem::forget(buffer);
        } else {
            self.header = None;
            self.buffer = Vec::new();
        }
    }
}

impl Drop for WaveInSession {
    fn drop(&mut self) {
        self.cleanup();
    }
}

enum StopDecision {
    Continue,
    Stop,
    Cancel,
}

trait StopController {
    fn decide(&mut self, done: bool, expired: bool) -> Result<StopDecision, VoiceFailure>;
}

struct NamedEventStop {
    event: crate::OwnedHandle,
}

impl StopController for NamedEventStop {
    fn decide(&mut self, done: bool, expired: bool) -> Result<StopDecision, VoiceFailure> {
        if done || expired {
            return Ok(StopDecision::Continue);
        }
        // SAFETY: event is a live manual-reset event handle owned by this controller and 10 is a valid wait duration in milliseconds.
        let wait = unsafe { win::wait_for_single_object(self.event.raw(), 10) };
        if wait == win::WAIT_OBJECT_0 {
            Ok(StopDecision::Stop)
        } else {
            Ok(StopDecision::Continue)
        }
    }
}

#[derive(Default)]
struct ResidentProtocol {
    active_request_id: Option<String>,
    stop_kind: u8,
    pending_stop: Option<(String, u8)>,
    input_closed: bool,
    commands: VecDeque<String>,
}

enum ResidentEvent {
    Stop { request_id: String, cancel: bool },
    Line(String),
    Eof,
}

fn apply_resident_eof(protocol: &mut ResidentProtocol) {
    protocol.input_closed = true;
    if protocol.active_request_id.is_some() {
        protocol.stop_kind = 2;
    }
}

fn apply_resident_event(event: ResidentEvent, protocol: &mut ResidentProtocol) {
    match event {
        ResidentEvent::Stop { request_id, cancel } => {
            let kind = if cancel { 2 } else { 1 };
            if protocol.active_request_id.as_deref() == Some(request_id.as_str()) {
                protocol.stop_kind = kind;
            } else if protocol.active_request_id.is_none() {
                protocol.pending_stop = Some((request_id, kind));
            }
        }
        ResidentEvent::Line(line) => protocol.commands.push_back(line),
        ResidentEvent::Eof => apply_resident_eof(protocol),
    }
}

fn resident_stop_decision(protocol: &ResidentProtocol) -> Option<StopDecision> {
    match protocol.stop_kind {
        1 => Some(StopDecision::Stop),
        2 => Some(StopDecision::Cancel),
        _ => None,
    }
}

struct ResidentStop<'a> {
    receiver: &'a Receiver<ResidentEvent>,
    protocol: &'a mut ResidentProtocol,
}

impl ResidentStop<'_> {
    fn drain_events(&mut self) {
        while let Ok(event) = self.receiver.try_recv() {
            apply_resident_event(event, self.protocol);
        }
    }
}

impl StopController for ResidentStop<'_> {
    fn decide(&mut self, done: bool, expired: bool) -> Result<StopDecision, VoiceFailure> {
        self.drain_events();
        if let Some(decision) = resident_stop_decision(self.protocol) {
            return Ok(decision);
        }
        if done || expired {
            return Ok(StopDecision::Continue);
        }
        match self.receiver.recv_timeout(Duration::from_millis(2)) {
            Ok(event) => apply_resident_event(event, self.protocol),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => apply_resident_eof(self.protocol),
        }
        Ok(resident_stop_decision(self.protocol).unwrap_or(StopDecision::Continue))
    }
}

struct CaptureRequest<'a> {
    device_index: i32,
    selection: &'a str,
    ready_path: &'a OsStr,
    duration_ms: i32,
    event_name: Option<&'a OsStr>,
    generic_reason: &'static str,
}

struct CaptureData {
    pcm: Vec<u8>,
    actual_device: u32,
    device_name: String,
    endpoint: EndpointSnapshot,
}

enum CaptureOutcome {
    Completed(CaptureData),
    Cancelled,
}

fn capture_native(
    request: &CaptureRequest<'_>,
    diagnostics: &mut Diagnostics,
    external_control: Option<&mut dyn StopController>,
) -> Result<CaptureOutcome, VoiceFailure> {
    let generic = request.generic_reason;
    diagnostics.begin_capture(request.device_index, request.selection);
    let buffer_length = capture_buffer_bytes(request.duration_ms)?;
    let duration = u64::try_from(request.duration_ms).map_err(|_| VoiceFailure::new(generic))?;
    let format = capture_format();
    let open_device = if request.device_index < 0 {
        WAVE_MAPPER
    } else {
        u32::try_from(request.device_index).map_err(|_| VoiceFailure::new(generic))?
    };
    let mut handle: win::Handle = 0;
    // SAFETY: format is a valid initialized WAVEFORMATEX, handle is a writable out parameter, a null callback/instance with flags 0 selects CALLBACK_NULL, and open_device is a valid waveIn device id or WAVE_MAPPER.
    let open_result = unsafe { wave_in_open(&mut handle, open_device, &format, 0, 0, 0) };
    if open_result != 0 {
        return Err(wavein_failure("wavein_open", open_result));
    }
    if handle == 0 {
        return Err(VoiceFailure::new(generic));
    }
    let mut session = WaveInSession::new(handle, buffer_length);
    let mut actual_device: u32 = 0;
    // SAFETY: session.handle is a live waveIn handle and actual_device is a writable UINT location.
    let get_id_result = unsafe { wave_in_get_id(session.handle, &mut actual_device) };
    if get_id_result != 0 {
        return Err(wavein_failure("wavein_get_id", get_id_result));
    }
    let mut caps = WaveInCapsW::default();
    // SAFETY: actual_device came from waveInGetID, caps is writable for WAVEINCAPS_BYTES bytes, and the size matches WAVEINCAPSW.
    let caps_result =
        unsafe { wave_in_get_dev_caps_w(actual_device as usize, &mut caps, WAVEINCAPS_BYTES) };
    if caps_result != 0 {
        return Err(wavein_failure("wavein_get_caps", caps_result));
    }
    let header_pointer = session.header_ptr();
    // SAFETY: header_pointer points to the Box-allocated WAVEHDR owned by session, session.handle is live, and WAVEHDR_BYTES matches WAVEHDR.
    let prepare_result =
        unsafe { wave_in_prepare_header(session.handle, header_pointer, WAVEHDR_BYTES) };
    if prepare_result != 0 {
        return Err(wavein_failure("wavein_prepare", prepare_result));
    }
    session.prepared = true;
    // SAFETY: session.handle is live, header_pointer refers to the prepared WAVEHDR, and the allocated buffer bytes are pinned in session.buffer.
    let add_result = unsafe { wave_in_add_buffer(session.handle, header_pointer, WAVEHDR_BYTES) };
    if add_result != 0 {
        return Err(wavein_failure("wavein_add_buffer", add_result));
    }
    // SAFETY: session.handle is live and the buffer header has been prepared and queued.
    let start_result = unsafe { wave_in_start(session.handle) };
    if start_result != 0 {
        return Err(wavein_failure("wavein_start", start_result));
    }
    fs::write(Path::new(request.ready_path), b"ready").map_err(|_| VoiceFailure::new(generic))?;
    let mut named_stop: Option<NamedEventStop> = match request.event_name {
        Some(event_name) => {
            let wide = crate::to_wide(event_name);
            // SAFETY: wide is a NUL-terminated UTF-16 event name; manual reset is enabled, initial state is non-signaled, and a null security-attributes pointer is allowed.
            let raw_event = unsafe { win::create_event_w(ptr::null(), 1, 0, wide.as_ptr()) };
            let event = crate::OwnedHandle::from_raw(raw_event)
                .ok_or_else(|| VoiceFailure::new(generic))?;
            Some(NamedEventStop { event })
        }
        None => None,
    };
    let control: &mut dyn StopController = match (named_stop.as_mut(), external_control) {
        (Some(stop), _) => stop,
        (None, Some(stop)) => stop,
        (None, None) => return Err(VoiceFailure::new(generic)),
    };
    let deadline = Instant::now()
        .checked_add(Duration::from_millis(duration))
        .ok_or_else(|| VoiceFailure::new(generic))?;
    let mut cancelled = false;
    loop {
        let done = session.is_done();
        let expired = Instant::now() >= deadline;
        match control.decide(done, expired)? {
            StopDecision::Continue => {}
            StopDecision::Stop => break,
            StopDecision::Cancel => {
                cancelled = true;
                break;
            }
        }
        if done || expired {
            break;
        }
    }
    // SAFETY: session.handle is a live waveIn handle with a started buffer.
    let stop_result = unsafe { wave_in_stop(session.handle) };
    if stop_result != 0 {
        return Err(wavein_failure("wavein_stop", stop_result));
    }
    let recorded = session.recorded_bytes();
    // SAFETY: session.handle is live and has a prepared buffer header.
    let reset_result = unsafe { wave_in_reset(session.handle) };
    if reset_result != 0 {
        return Err(wavein_failure("wavein_reset", reset_result));
    }
    if cancelled {
        return Ok(CaptureOutcome::Cancelled);
    }
    let recorded_usize = usize::try_from(recorded).map_err(|_| VoiceFailure::new(generic))?;
    if recorded == 0 || recorded_usize > session.buffer.len() || !recorded.is_multiple_of(2) {
        return Err(VoiceFailure::new("wavein_no_pcm16"));
    }
    let pcm = session
        .buffer
        .get(..recorded_usize)
        .ok_or_else(|| VoiceFailure::new("wavein_no_pcm16"))?
        .to_vec();
    let device_name = wide_caps_name(&caps);
    let default_selection = request.device_index == -1 || actual_device == u32::MAX;
    let endpoint = resolve_selected_endpoint(
        request.selection,
        default_selection,
        &device_name,
        diagnostics,
    )?;
    diagnostics.set_endpoint(&endpoint);
    Ok(CaptureOutcome::Completed(CaptureData {
        pcm,
        actual_device,
        device_name,
        endpoint,
    }))
}

fn passed_json(mode: &str, request_id: Option<&str>, device: &str, data: &CaptureData) -> String {
    let resolved_id = if data.actual_device == u32::MAX {
        String::from("wavein:default")
    } else {
        format!("wavein:{}", data.actual_device)
    };
    let mut output = String::from("{\"state\":\"passed\",\"mode\":");
    output.push_str(&crate::json_string(mode));
    if let Some(id) = request_id {
        output.push_str(",\"requestId\":");
        output.push_str(&crate::json_string(id));
    }
    output.push_str(",\"device\":");
    output.push_str(&crate::json_string(device));
    output.push_str(",\"resolvedDeviceId\":");
    output.push_str(&crate::json_string(&resolved_id));
    output.push_str(",\"resolvedDeviceName\":");
    output.push_str(&crate::json_string(&data.device_name));
    output.push_str(",\"pcm16Bytes\":");
    output.push_str(&data.pcm.len().to_string());
    output.push_str(",\"isLoopback\":");
    output.push_str(if data.endpoint.is_loopback {
        "true"
    } else {
        "false"
    });
    output.push_str(",\"endpointDataFlow\":");
    output.push_str(&crate::json_string(&data.endpoint.data_flow));
    output.push_str(",\"endpointFormFactor\":");
    output.push_str(&crate::json_string(&data.endpoint.form_factor));
    output.push_str(",\"endpointId\":");
    output.push_str(&crate::json_string(&data.endpoint.endpoint_id));
    output.push('}');
    output
}

fn generate_guid_n() -> Result<String, VoiceFailure> {
    let mut guid = win::Guid {
        data1: 0,
        data2: 0,
        data3: 0,
        data4: [0; 8],
    };
    // SAFETY: guid is a writable GUID output location and CoCreateGuid takes no other pointer arguments.
    let hr = unsafe { win::co_create_guid(&mut guid) };
    if hr < 0 {
        return Err(VoiceFailure::new("windows_capture_failed"));
    }
    Ok(format!(
        "{:08x}{:04x}{:04x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        guid.data1,
        guid.data2,
        guid.data3,
        guid.data4[0],
        guid.data4[1],
        guid.data4[2],
        guid.data4[3],
        guid.data4[4],
        guid.data4[5],
        guid.data4[6],
        guid.data4[7]
    ))
}

static PROBE_COUNTER: AtomicU64 = AtomicU64::new(0);

fn probe_ready_path() -> PathBuf {
    let counter = PROBE_COUNTER.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "gamebuddy-wavein-probe-{}-{}.ready",
        std::process::id(),
        counter
    ))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    List,
    Probe,
    Capture,
    Stop,
    Resident,
}

struct VoiceArgs {
    mode: Mode,
    device: String,
    pcm_path: Option<OsString>,
    ready_path: Option<OsString>,
    receipt_path: Option<OsString>,
    event_name: Option<OsString>,
    max_duration_ms: i32,
}

struct ValidatedArgs {
    mode: Mode,
    selection: String,
    pcm_path: Option<OsString>,
    ready_path: Option<OsString>,
    receipt_path: Option<OsString>,
    event_name: Option<OsString>,
    max_duration_ms: i32,
}

fn args_contain_resident_mode(args: &[OsString]) -> bool {
    let mut index = 0;
    while index + 1 < args.len() {
        if args[index].to_str() == Some("--mode") && args[index + 1].to_str() == Some("resident") {
            return true;
        }
        index += 1;
    }
    false
}

fn parse_voice_args(args: &[OsString]) -> Result<VoiceArgs, VoiceFailure> {
    let invalid = || VoiceFailure::new("windows_capture_failed");
    let mut mode: Option<Mode> = None;
    let mut device: Option<String> = None;
    let mut pcm_path: Option<OsString> = None;
    let mut ready_path: Option<OsString> = None;
    let mut receipt_path: Option<OsString> = None;
    let mut event_name: Option<OsString> = None;
    let mut max_duration_ms: Option<i32> = None;
    let mut index = 0;
    while index < args.len() {
        let raw = args[index].to_string_lossy();
        let Some(name) = raw.strip_prefix("--") else {
            return Err(invalid());
        };
        if name.is_empty() || index + 1 >= args.len() {
            return Err(invalid());
        }
        let value = args[index + 1].clone();
        match name {
            "mode" => {
                if mode.is_some() {
                    return Err(invalid());
                }
                let text = value.to_str().ok_or_else(invalid)?;
                mode = Some(match text {
                    "list" => Mode::List,
                    "probe" => Mode::Probe,
                    "capture" => Mode::Capture,
                    "stop" => Mode::Stop,
                    "resident" => Mode::Resident,
                    _ => return Err(invalid()),
                });
            }
            "device" => {
                if device.is_some() {
                    return Err(invalid());
                }
                let text = value
                    .to_str()
                    .ok_or_else(|| VoiceFailure::new("invalid_windows_input_device"))?;
                device = Some(text.to_string());
            }
            "pcm-path" => {
                if pcm_path.is_some() {
                    return Err(invalid());
                }
                pcm_path = Some(value);
            }
            "ready-path" => {
                if ready_path.is_some() {
                    return Err(invalid());
                }
                ready_path = Some(value);
            }
            "receipt-path" => {
                if receipt_path.is_some() {
                    return Err(invalid());
                }
                receipt_path = Some(value);
            }
            "event-name" => {
                if event_name.is_some() {
                    return Err(invalid());
                }
                event_name = Some(value);
            }
            "max-duration-ms" => {
                if max_duration_ms.is_some() {
                    return Err(invalid());
                }
                let text = value
                    .to_str()
                    .ok_or_else(|| VoiceFailure::new("invalid_capture_duration"))?;
                let parsed = text
                    .trim()
                    .parse::<i32>()
                    .map_err(|_| VoiceFailure::new("invalid_capture_duration"))?;
                max_duration_ms = Some(parsed);
            }
            _ => return Err(invalid()),
        }
        index += 2;
    }
    let mode = mode.ok_or_else(invalid)?;
    Ok(VoiceArgs {
        mode,
        device: device.unwrap_or_else(|| String::from("default")),
        pcm_path,
        ready_path,
        receipt_path,
        event_name,
        max_duration_ms: max_duration_ms.unwrap_or(DEFAULT_DURATION_MS),
    })
}

fn has_directory_component(path: &OsStr) -> bool {
    let text = path.to_string_lossy();
    if text.trim().is_empty() {
        return false;
    }
    match Path::new(path).parent() {
        Some(parent) => {
            !parent.as_os_str().is_empty() && !parent.to_string_lossy().trim().is_empty()
        }
        None => false,
    }
}

fn validate_voice_args(args: VoiceArgs) -> Result<ValidatedArgs, VoiceFailure> {
    if !is_windows_os(std::env::var("OS").ok().as_deref()) {
        return Err(VoiceFailure::new("windows_audio_required"));
    }
    let selection = validate_device_selection(&args.device)?;
    if matches!(args.mode, Mode::Capture | Mode::Stop) {
        let event_present = args
            .event_name
            .as_ref()
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty());
        if !event_present {
            return Err(VoiceFailure::new("capture_event_required"));
        }
    }
    if args.mode == Mode::Capture {
        let pcm_present = args
            .pcm_path
            .as_ref()
            .is_some_and(|value| has_directory_component(value));
        let ready_present = args
            .ready_path
            .as_ref()
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty());
        let receipt_present = args
            .receipt_path
            .as_ref()
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty());
        if !(pcm_present && ready_present && receipt_present) {
            return Err(VoiceFailure::new("capture_path_required"));
        }
    }
    if !(MIN_DURATION_MS..=MAX_DURATION_MS).contains(&args.max_duration_ms) {
        return Err(VoiceFailure::new("invalid_capture_duration"));
    }
    Ok(ValidatedArgs {
        mode: args.mode,
        selection,
        pcm_path: args.pcm_path,
        ready_path: args.ready_path,
        receipt_path: args.receipt_path,
        event_name: args.event_name,
        max_duration_ms: args.max_duration_ms,
    })
}

fn run_stop(validated: &ValidatedArgs) -> Result<String, VoiceFailure> {
    let event_name = validated
        .event_name
        .as_ref()
        .ok_or_else(|| VoiceFailure::new("capture_event_required"))?;
    let wide = crate::to_wide(event_name);
    // SAFETY: wide is a NUL-terminated UTF-16 event name; EVENT_MODIFY_STATE provides SetEvent access and inherit is false.
    let raw_event = unsafe { win::open_event_w(win::EVENT_MODIFY_STATE, 0, wide.as_ptr()) };
    let event = crate::OwnedHandle::from_raw(raw_event)
        .ok_or_else(|| VoiceFailure::new("windows_capture_failed"))?;
    // SAFETY: event is a live event handle opened with EVENT_MODIFY_STATE access.
    let set_result = unsafe { win::set_event(event.raw()) };
    if set_result == 0 {
        return Err(VoiceFailure::new("windows_capture_failed"));
    }
    Ok(String::from("{\"state\":\"stopped\"}"))
}

fn run_probe_or_capture(
    validated: &ValidatedArgs,
    diagnostics: &mut Diagnostics,
) -> Result<String, VoiceFailure> {
    let device_index = resolve_selection(&validated.selection, diagnostics)?;
    match validated.mode {
        Mode::Probe => {
            let guid = generate_guid_n()?;
            let event_name = format!("GameBuddyWaveInProbe_{}", guid);
            let ready_path = probe_ready_path();
            let request = CaptureRequest {
                device_index,
                selection: &validated.selection,
                ready_path: ready_path.as_os_str(),
                duration_ms: PROBE_DURATION_MS,
                event_name: Some(OsStr::new(event_name.as_str())),
                generic_reason: "windows_capture_failed",
            };
            let outcome = capture_native(&request, diagnostics, None);
            let _ = fs::remove_file(&ready_path);
            let data = match outcome? {
                CaptureOutcome::Completed(data) => data,
                CaptureOutcome::Cancelled => {
                    return Err(VoiceFailure::new("windows_capture_failed"));
                }
            };
            Ok(passed_json("probe", None, &validated.selection, &data))
        }
        Mode::Capture => {
            let Some(pcm_path) = validated.pcm_path.as_ref() else {
                return Err(VoiceFailure::new("capture_path_required"));
            };
            let Some(ready_path) = validated.ready_path.as_ref() else {
                return Err(VoiceFailure::new("capture_path_required"));
            };
            let Some(receipt_path) = validated.receipt_path.as_ref() else {
                return Err(VoiceFailure::new("capture_path_required"));
            };
            let Some(event_name) = validated.event_name.as_ref() else {
                return Err(VoiceFailure::new("capture_event_required"));
            };
            let request = CaptureRequest {
                device_index,
                selection: &validated.selection,
                ready_path: ready_path.as_os_str(),
                duration_ms: validated.max_duration_ms,
                event_name: Some(event_name.as_os_str()),
                generic_reason: "windows_capture_failed",
            };
            let outcome = capture_native(&request, diagnostics, None)?;
            let data = match outcome {
                CaptureOutcome::Completed(data) => data,
                CaptureOutcome::Cancelled => {
                    return Err(VoiceFailure::new("windows_capture_failed"));
                }
            };
            let receipt = passed_json("capture", None, &validated.selection, &data);
            fs::write(pcm_path, &data.pcm)
                .map_err(|_| VoiceFailure::new("windows_capture_failed"))?;
            fs::write(receipt_path, receipt.as_bytes())
                .map_err(|_| VoiceFailure::new("windows_capture_failed"))?;
            Ok(receipt)
        }
        _ => Err(VoiceFailure::new("windows_capture_failed")),
    }
}

fn spawn_resident_reader(sender: Sender<ResidentEvent>) -> io::Result<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name(String::from("resident-reader"))
        .spawn(move || {
            let stdin = io::stdin();
            let input = stdin.lock();
            let mut reader = crate::json::LineReader::new(input);
            loop {
                match reader.read_line() {
                    Ok(Some(bytes)) => {
                        let line = String::from_utf8_lossy(&bytes).into_owned();
                        let event = if let Some(rest) = line.strip_prefix("stop|") {
                            ResidentEvent::Stop {
                                request_id: rest.to_string(),
                                cancel: false,
                            }
                        } else if let Some(rest) = line.strip_prefix("cancel|") {
                            ResidentEvent::Stop {
                                request_id: rest.to_string(),
                                cancel: true,
                            }
                        } else {
                            ResidentEvent::Line(line)
                        };
                        if sender.send(event).is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
            let _ = sender.send(ResidentEvent::Eof);
        })
}

struct ResidentContext {
    device_index: i32,
    device_selection: String,
    diagnostics: Diagnostics,
    protocol: ResidentProtocol,
}

fn resident_handle_capture(
    line: &str,
    context: &mut ResidentContext,
    receiver: &Receiver<ResidentEvent>,
) {
    context.diagnostics.reset();
    let parsed = match parse_resident_capture_line(line) {
        Ok(parsed) => parsed,
        Err((request_id, failure)) => {
            let reason = resident_safe_reason(&failure.reason);
            let output =
                resident_failure_json(request_id.as_deref(), &reason, &context.diagnostics);
            let _ = emit_stdout_line(&output);
            return;
        }
    };
    {
        let protocol = &mut context.protocol;
        protocol.active_request_id = Some(parsed.request_id.clone());
        protocol.stop_kind = 0;
        if let Some((pending_id, pending_kind)) = protocol.pending_stop.take()
            && pending_id == parsed.request_id
        {
            protocol.stop_kind = pending_kind;
        }
    }
    let response = {
        let request = CaptureRequest {
            device_index: context.device_index,
            selection: context.device_selection.as_str(),
            ready_path: parsed.ready_path.as_os_str(),
            duration_ms: parsed.max_ms,
            event_name: None,
            generic_reason: "resident_capture_failed",
        };
        let diagnostics = &mut context.diagnostics;
        let mut controller = ResidentStop {
            receiver,
            protocol: &mut context.protocol,
        };
        capture_native(&request, diagnostics, Some(&mut controller))
    };
    context.protocol.active_request_id = None;
    context.protocol.stop_kind = 0;
    match response {
        Ok(CaptureOutcome::Cancelled) => {
            let output = format!(
                "{{\"state\":\"cancelled\",\"requestId\":{}}}",
                crate::json_string(&parsed.request_id)
            );
            let _ = emit_stdout_line(&output);
        }
        Ok(CaptureOutcome::Completed(data)) => {
            let receipt = passed_json("capture", None, &context.device_selection, &data);
            let write_pcm = fs::write(&parsed.pcm_path, &data.pcm);
            let write_receipt = fs::write(&parsed.receipt_path, receipt.as_bytes());
            if write_pcm.is_err() || write_receipt.is_err() {
                let output = resident_failure_json(
                    Some(&parsed.request_id),
                    "resident_capture_failed",
                    &context.diagnostics,
                );
                let _ = emit_stdout_line(&output);
                return;
            }
            let passed = passed_json(
                "resident",
                Some(&parsed.request_id),
                &context.device_selection,
                &data,
            );
            let _ = emit_stdout_line(&passed);
        }
        Err(failure) => {
            let reason = resident_safe_reason(&failure.reason);
            let output =
                resident_failure_json(Some(&parsed.request_id), &reason, &context.diagnostics);
            let _ = emit_stdout_line(&output);
        }
    }
}

fn run_resident(selection: &str) -> i32 {
    let mut diagnostics = Diagnostics::new();
    let device_index = match resolve_selection(selection, &mut diagnostics) {
        Ok(index) => index,
        Err(failure) => {
            return fail_resident_startup(&failure, &diagnostics);
        }
    };
    let (sender, receiver) = mpsc::channel();
    let _reader = match spawn_resident_reader(sender) {
        Ok(handle) => handle,
        Err(_) => {
            let diagnostics = Diagnostics::new();
            let failure = VoiceFailure::new("resident_capture_failed");
            return fail_resident_startup(&failure, &diagnostics);
        }
    };
    let mut context = ResidentContext {
        device_index,
        device_selection: selection.to_string(),
        diagnostics: Diagnostics::new(),
        protocol: ResidentProtocol::default(),
    };
    if !emit_stdout_line("{\"state\":\"resident_ready\",\"mode\":\"resident\"}") {
        return 3;
    }
    loop {
        if let Some(line) = context.protocol.commands.pop_front() {
            if line == "shutdown" {
                break;
            }
            if line.starts_with("capture|") {
                resident_handle_capture(&line, &mut context, &receiver);
                continue;
            }
            let _ =
                emit_stdout_line("{\"state\":\"failed\",\"reason\":\"resident_unknown_command\"}");
            continue;
        }
        if context.protocol.input_closed {
            break;
        }
        match receiver.recv() {
            Ok(event) => apply_resident_event(event, &mut context.protocol),
            Err(_) => {
                context.protocol.input_closed = true;
            }
        }
    }
    let _ = emit_stdout_line("{\"state\":\"resident_closed\",\"mode\":\"resident\"}");
    0
}

pub(crate) fn run(args: &[OsString]) -> i32 {
    let resident_requested = args_contain_resident_mode(args);
    let parsed = match parse_voice_args(args) {
        Ok(parsed) => parsed,
        Err(failure) => {
            let diagnostics = Diagnostics::new();
            return if resident_requested {
                fail_resident_startup(&failure, &diagnostics)
            } else {
                fail_non_resident(&failure, &diagnostics)
            };
        }
    };
    let requested_mode = parsed.mode;
    let validated = match validate_voice_args(parsed) {
        Ok(validated) => validated,
        Err(failure) => {
            let diagnostics = Diagnostics::new();
            return if requested_mode == Mode::Resident {
                fail_resident_startup(&failure, &diagnostics)
            } else {
                fail_non_resident(&failure, &diagnostics)
            };
        }
    };
    match validated.mode {
        Mode::Resident => run_resident(&validated.selection),
        Mode::List => {
            let mut diagnostics = Diagnostics::new();
            match list_devices(&mut diagnostics) {
                Ok(devices) => {
                    let line = list_json(&devices);
                    if emit_stdout_line(&line) { 0 } else { 1 }
                }
                Err(failure) => fail_non_resident(&failure, &diagnostics),
            }
        }
        Mode::Stop => {
            let diagnostics = Diagnostics::new();
            match run_stop(&validated) {
                Ok(line) => {
                    if emit_stdout_line(&line) {
                        0
                    } else {
                        1
                    }
                }
                Err(failure) => fail_non_resident(&failure, &diagnostics),
            }
        }
        Mode::Probe | Mode::Capture => {
            let mut diagnostics = Diagnostics::new();
            match run_probe_or_capture(&validated, &mut diagnostics) {
                Ok(line) => {
                    if emit_stdout_line(&line) {
                        0
                    } else {
                        1
                    }
                }
                Err(failure) => fail_non_resident(&failure, &diagnostics),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{Value, parse};

    fn object_field<'a>(value: &'a Value, key: &str) -> &'a Value {
        match value {
            Value::Object(entries) => entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, entry)| entry)
                .expect("missing JSON field"),
            _ => panic!("expected JSON object"),
        }
    }

    fn string_field<'a>(value: &'a Value, key: &str) -> &'a str {
        match object_field(value, key) {
            Value::String(text) => text,
            other => panic!("expected string field, got {:?}", other),
        }
    }

    fn endpoint(
        name: &str,
        data_flow: &str,
        form_factor: &str,
        endpoint_id: &str,
        is_loopback: bool,
    ) -> EndpointSnapshot {
        EndpointSnapshot {
            name: name.to_string(),
            data_flow: data_flow.to_string(),
            form_factor: form_factor.to_string(),
            endpoint_id: endpoint_id.to_string(),
            is_loopback,
        }
    }

    #[test]
    fn validates_device_selections() {
        for valid in [
            "default",
            "wavein:0",
            "wavein:9999",
            "wavein:0000",
            "wasapi:{0.0.1.00000000}.{abc-123_456}",
            "wasapi:A",
        ] {
            assert_eq!(validate_device_selection(valid).unwrap(), valid);
        }
        for invalid in [
            "",
            "default ",
            "DEFAULT",
            "wavein:",
            "wavein:-1",
            "wavein:10000",
            "wavein:00000",
            "wavein:1a",
            "wasapi:",
            "wasapi:bad!id",
            "wasapi:has space",
        ] {
            assert_eq!(
                validate_device_selection(invalid).unwrap_err().reason,
                "invalid_windows_input_device",
                "selection {} must be rejected",
                invalid
            );
        }
        let long = format!("wasapi:{}", "a".repeat(129));
        assert_eq!(
            validate_device_selection(&long).unwrap_err().reason,
            "invalid_windows_input_device"
        );
        let max = format!("wasapi:{}", "a".repeat(128));
        assert_eq!(validate_device_selection(&max).unwrap(), max);
    }

    #[test]
    fn detects_loopback_from_flow_form_factor_and_names() {
        for hint in [
            "Stereo Mix (Realtek High Definition Audio)",
            "立体声混音 (Realtek Audio)",
            "What U Hear",
            "What You Hear",
            "Wave Out Mix",
            "Loopback Interface",
            "VB-Audio Virtual Cable",
            "CABLE Output (VB-Audio Point)",
            "VoiceMeeter Output",
            "Virtual Cable 1",
            "Virtual Audio Device",
        ] {
            assert!(
                name_looks_like_loopback(hint),
                "{} should look like loopback",
                hint
            );
            assert!(is_loopback("capture", "Microphone", hint, ""));
        }
        assert!(!name_looks_like_loopback("Microphone (USB Audio Device)"));
        assert!(!name_looks_like_loopback(""));
        assert!(!is_loopback(
            "capture",
            "Microphone",
            "Microphone (USB)",
            ""
        ));
        assert!(!is_loopback("capture", "Headset", "Headset Microphone", ""));
        assert!(!is_loopback("capture", "LineLevel", "Line In", ""));
        assert!(!is_loopback("capture", "Handset", "Handset", ""));
        assert!(!is_loopback(
            "capture",
            "UnknownFormFactor",
            "Microphone",
            ""
        ));
        assert!(is_loopback("render", "Microphone", "Microphone", ""));
        assert!(is_loopback(
            "capture",
            "Microphone",
            "Microphone",
            "Stereo Mix"
        ));
        for form_factor in [
            "Speakers",
            "Headphones",
            "SPDIF",
            "DigitalAudioDisplayDevice",
            "RemoteNetworkDevice",
            "UnknownDigitalPassthrough",
        ] {
            assert!(is_loopback("capture", form_factor, "Plain Name", ""));
        }
    }

    #[test]
    fn maps_form_factors_and_data_flows() {
        let expected = [
            (0, "RemoteNetworkDevice"),
            (1, "Speakers"),
            (2, "LineLevel"),
            (3, "Headphones"),
            (4, "Microphone"),
            (5, "Headset"),
            (6, "Handset"),
            (7, "UnknownDigitalPassthrough"),
            (8, "SPDIF"),
            (9, "DigitalAudioDisplayDevice"),
            (10, "UnknownFormFactor"),
            (11, "UnknownFormFactor_11"),
            (99, "UnknownFormFactor_99"),
        ];
        for (value, name) in expected {
            assert_eq!(form_factor_name(value), name);
        }
        assert_eq!(data_flow_name(0), "render");
        assert_eq!(data_flow_name(1), "capture");
        assert_eq!(data_flow_name(2), "unknown");
        assert_eq!(data_flow_name(-1), "unknown");
    }

    #[test]
    fn matches_endpoints_with_priority_and_trimming() {
        let render = endpoint("Speakers", "render", "Speakers", "render-id", true);
        let capture = endpoint("Speakers", "capture", "Microphone", "capture-id", false);
        let matched = match_endpoint(&[render.clone(), capture.clone()], "  speakers  ");
        assert_eq!(matched.data_flow, "capture");
        assert_eq!(matched.endpoint_id, "capture-id");
        assert!(!matched.is_loopback);

        let exact = match_endpoint(std::slice::from_ref(&render), "Speakers");
        assert_eq!(exact.data_flow, "render");
        assert!(exact.is_loopback);

        let partial_endpoint = endpoint(
            "Microphone (Realtek Audio)",
            "capture",
            "Microphone",
            "id-1",
            false,
        );
        let partial = match_endpoint(std::slice::from_ref(&partial_endpoint), "Microphone");
        assert_eq!(partial.name, "Microphone (Realtek Audio)");
        assert_eq!(partial.endpoint_id, "id-1");

        let short = endpoint("USB Mic", "capture", "Microphone", "id-2", false);
        let reverse_partial = match_endpoint(&[short], "USB Mic Array (USB)");
        assert_eq!(reverse_partial.endpoint_id, "id-2");

        let first = endpoint("USB Mic One", "capture", "Microphone", "id-a", false);
        let second = endpoint("USB Mic Two", "capture", "Microphone", "id-b", false);
        let ordered = match_endpoint(&[first, second], "USB Mic");
        assert_eq!(ordered.endpoint_id, "id-a");

        let unknown = match_endpoint(&[], "  Some Capture Device  ");
        assert_eq!(unknown.name, "Some Capture Device");
        assert_eq!(unknown.data_flow, "unknown");
        assert_eq!(unknown.form_factor, "unknown");
        assert_eq!(unknown.endpoint_id, "");
        assert!(!unknown.is_loopback);

        let loopback_unknown = match_endpoint(&[], "Stereo Mix");
        assert!(loopback_unknown.is_loopback);

        let empty = match_endpoint(&[partial_endpoint], "");
        assert_eq!(empty.name, "");
        assert_eq!(empty.data_flow, "unknown");
    }

    #[test]
    fn sanitizes_diagnostic_tokens() {
        assert_eq!(
            safe_diagnostic_token("{0.0.1.00000000}.{abc-123}:x_y", 64),
            "{0.0.1.00000000}.{abc-123}:x_y"
        );
        assert_eq!(safe_diagnostic_token("a b/c\\d!é", 64), "a_b_c_d__");
        assert_eq!(safe_diagnostic_token("abcdef", 3), "abc");
        assert_eq!(safe_diagnostic_token("", 64), "");
        assert_eq!(safe_diagnostic_token("😀x", 64), "__x");
        assert_eq!(safe_diagnostic_token("Ā", 64), "_");
    }

    #[test]
    fn computes_capture_buffer_bounds() {
        assert_eq!(capture_buffer_bytes(250).unwrap(), 11_200);
        assert_eq!(capture_buffer_bytes(100).unwrap(), 6_400);
        assert_eq!(capture_buffer_bytes(0).unwrap(), 3_200);
        assert_eq!(capture_buffer_bytes(-5).unwrap(), 3_200);
        assert_eq!(capture_buffer_bytes(1).unwrap(), 3_232);
        assert_eq!(capture_buffer_bytes(29_899).unwrap(), 959_968);
        assert_eq!(capture_buffer_bytes(29_900).unwrap(), 960_000);
        assert_eq!(capture_buffer_bytes(60_000).unwrap(), 960_000);
    }

    #[test]
    fn decodes_base64_paths() {
        assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("YQ==").unwrap(), b"a");
        assert_eq!(decode_base64("YWI=").unwrap(), b"ab");
        assert_eq!(decode_base64("aGVs\nbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64_path("QzpcVGVtcFx4").unwrap(), "C:\\Temp\\x");
        for invalid in [
            "abc", "a===", "====", "ab=c", "AAAA=", "A A=!", "aGVsbG8", "AA=A",
        ] {
            assert!(
                decode_base64(invalid).is_err(),
                "{} must be rejected",
                invalid
            );
        }
    }

    #[test]
    fn parses_resident_capture_protocol_lines() {
        let valid = "capture|req-1|QzpcVGVtcFx4|QzpcVGVtcFx4|QzpcVGVtcFx4|250";
        let parsed = parse_resident_capture_line(valid).unwrap();
        assert_eq!(parsed.request_id, "req-1");
        assert_eq!(parsed.pcm_path, PathBuf::from("C:\\Temp\\x"));
        assert_eq!(parsed.ready_path, PathBuf::from("C:\\Temp\\x"));
        assert_eq!(parsed.receipt_path, PathBuf::from("C:\\Temp\\x"));
        assert_eq!(parsed.max_ms, 250);

        let max_id = format!(
            "capture|{}|QzpcVGVtcFx4|QzpcVGVtcFx4|QzpcVGVtcFx4|100",
            "a".repeat(128)
        );
        assert_eq!(parse_resident_capture_line(&max_id).unwrap().max_ms, 100);

        let (request_id, failure) = parse_resident_capture_line("capture|req").unwrap_err();
        assert_eq!(request_id, None);
        assert_eq!(failure.reason, "resident_protocol_invalid");

        let (request_id, failure) =
            parse_resident_capture_line("capture||QzpcVGVtcFx4|QzpcVGVtcFx4|QzpcVGVtcFx4|250")
                .unwrap_err();
        assert_eq!(request_id.as_deref(), Some(""));
        assert_eq!(failure.reason, "resident_request_invalid");

        let long_id = format!(
            "capture|{}|QzpcVGVtcFx4|QzpcVGVtcFx4|QzpcVGVtcFx4|250",
            "b".repeat(129)
        );
        let (_, failure) = parse_resident_capture_line(&long_id).unwrap_err();
        assert_eq!(failure.reason, "resident_request_invalid");

        for duration in ["50", "60001", "abc", ""] {
            let line = format!(
                "capture|req-1|QzpcVGVtcFx4|QzpcVGVtcFx4|QzpcVGVtcFx4|{}",
                duration
            );
            let (request_id, failure) = parse_resident_capture_line(&line).unwrap_err();
            assert_eq!(request_id.as_deref(), Some("req-1"));
            assert_eq!(failure.reason, "invalid_capture_duration");
        }

        let (request_id, failure) =
            parse_resident_capture_line("capture|req-1|!!!!|QzpcVGVtcFx4|QzpcVGVtcFx4|250")
                .unwrap_err();
        assert_eq!(request_id.as_deref(), Some("req-1"));
        assert_eq!(failure.reason, "resident_capture_failed");
    }

    #[test]
    fn builds_and_escapes_resident_and_receipt_json() {
        let data = CaptureData {
            pcm: vec![0u8; 4],
            actual_device: 2,
            device_name: String::from("Mic \"Quoted\"\\Line\nBreak"),
            endpoint: endpoint(
                "Mic \"Quoted\"",
                "capture",
                "Microphone",
                "{0.0.1}.{abc}",
                false,
            ),
        };
        let receipt = passed_json("capture", None, "wasapi:{0.0.1}.{abc}", &data);
        let parsed = parse(&receipt).unwrap();
        assert_eq!(string_field(&parsed, "state"), "passed");
        assert_eq!(string_field(&parsed, "mode"), "capture");
        assert_eq!(string_field(&parsed, "device"), "wasapi:{0.0.1}.{abc}");
        assert_eq!(string_field(&parsed, "resolvedDeviceId"), "wavein:2");
        assert_eq!(
            string_field(&parsed, "resolvedDeviceName"),
            "Mic \"Quoted\"\\Line\nBreak"
        );
        match object_field(&parsed, "pcm16Bytes") {
            Value::Number(raw) => assert_eq!(raw, "4"),
            other => panic!("expected number, got {:?}", other),
        }
        assert!(matches!(
            object_field(&parsed, "isLoopback"),
            Value::Bool(false)
        ));
        assert_eq!(string_field(&parsed, "endpointDataFlow"), "capture");
        assert_eq!(string_field(&parsed, "endpointFormFactor"), "Microphone");
        assert_eq!(string_field(&parsed, "endpointId"), "{0.0.1}.{abc}");

        let resident = passed_json("resident", Some("req\"1"), "wavein:0", &data);
        let parsed_resident = parse(&resident).unwrap();
        assert_eq!(string_field(&parsed_resident, "mode"), "resident");
        assert_eq!(string_field(&parsed_resident, "requestId"), "req\"1");

        let default_device = CaptureData {
            pcm: vec![0u8; 2],
            actual_device: u32::MAX,
            device_name: String::from("Default Mic"),
            endpoint: endpoint("Default Mic", "capture", "Microphone", "ep", false),
        };
        let default_receipt = passed_json("probe", None, "default", &default_device);
        let parsed_default = parse(&default_receipt).unwrap();
        assert_eq!(
            string_field(&parsed_default, "resolvedDeviceId"),
            "wavein:default"
        );

        let mut diagnostics = Diagnostics::new();
        assert_eq!(diagnostics.device_index, -1);
        let failure = failure_json("input_device_loopback_rejected", &diagnostics);
        let parsed_failure = parse(&failure).unwrap();
        assert_eq!(string_field(&parsed_failure, "state"), "failed");
        assert_eq!(
            string_field(&parsed_failure, "reason"),
            "input_device_loopback_rejected"
        );
        match object_field(&parsed_failure, "deviceIndex") {
            Value::Number(raw) => assert_eq!(raw, "-1"),
            other => panic!("expected number, got {:?}", other),
        }
        assert_eq!(string_field(&parsed_failure, "endpointId"), "");
        assert_eq!(string_field(&parsed_failure, "format"), "16000Hz_1ch_16bit");
        assert_eq!(string_field(&parsed_failure, "dataFlow"), "unknown");

        diagnostics.device_index = 3;
        diagnostics.endpoint_id = String::from("{\"bad\"}");
        diagnostics.data_flow = String::from("capture");
        diagnostics.form_factor = String::from("Microphone");
        let resident_failure =
            resident_failure_json(Some("req-1"), "endpoint_not_found", &diagnostics);
        let parsed_resident_failure = parse(&resident_failure).unwrap();
        assert_eq!(string_field(&parsed_resident_failure, "requestId"), "req-1");
        assert_eq!(
            string_field(&parsed_resident_failure, "reason"),
            "endpoint_not_found"
        );
        assert_eq!(
            string_field(&parsed_resident_failure, "endpointId"),
            "{\"bad\"}"
        );
    }

    #[test]
    fn builds_list_json_for_zero_one_and_many_devices() {
        assert_eq!(list_json(&[]), "[]");
        let single = ListedDevice {
            id: String::from("wasapi:{0.0.1}.{abc}"),
            name: String::from("Mic \"One\""),
            is_loopback: false,
            endpoint_data_flow: String::from("capture"),
            endpoint_form_factor: String::from("Microphone"),
            endpoint_id: String::from("{0.0.1}.{abc}"),
        };
        let value = parse(&list_json(std::slice::from_ref(&single))).unwrap();
        match value {
            Value::Array(items) => {
                assert_eq!(items.len(), 1);
                assert_eq!(string_field(&items[0], "id"), "wasapi:{0.0.1}.{abc}");
                assert_eq!(string_field(&items[0], "name"), "Mic \"One\"");
                assert!(matches!(
                    object_field(&items[0], "isLoopback"),
                    Value::Bool(false)
                ));
            }
            other => panic!("expected array, got {:?}", other),
        }
        let second = ListedDevice {
            id: String::from("wavein:1"),
            name: String::from("Stereo Mix"),
            is_loopback: true,
            endpoint_data_flow: String::from("capture"),
            endpoint_form_factor: String::from("Microphone"),
            endpoint_id: String::new(),
        };
        let many = parse(&list_json(&[single, second])).unwrap();
        match many {
            Value::Array(items) => {
                assert_eq!(items.len(), 2);
                assert!(matches!(
                    object_field(&items[1], "isLoopback"),
                    Value::Bool(true)
                ));
            }
            other => panic!("expected array, got {:?}", other),
        }
    }

    #[test]
    fn layout_constants_match_win32_contracts() {
        assert_eq!(size_of::<WaveFormatEx>(), 18);
        assert_eq!(align_of::<WaveFormatEx>(), 1);
        assert_eq!(size_of::<WaveHdr>(), 48);
        assert_eq!(align_of::<WaveHdr>(), 8);
        assert_eq!(size_of::<WaveInCapsW>(), 80);
        assert_eq!(size_of::<PropertyKey>(), 20);
        assert_eq!(align_of::<PropertyKey>(), 4);
        assert_eq!(size_of::<PropVariant>(), 24);
        assert_eq!(align_of::<PropVariant>(), 8);
        assert_eq!(IID_IMM_ENDPOINT.data1, 0x1BE0_9788);
        assert_eq!(IID_IMM_ENDPOINT.data2, 0x6894);
        assert_eq!(IID_IMM_ENDPOINT.data3, 0x4089);
        assert_eq!(
            IID_IMM_ENDPOINT.data4,
            [0x85, 0x86, 0x9A, 0x2A, 0x6C, 0x26, 0x5A, 0xC5]
        );
        assert_eq!(PKEY_DEVICE_FRIENDLY_NAME.pid, 14);
        assert_eq!(PKEY_AUDIO_ENDPOINT_FORM_FACTOR.pid, 0);
    }

    #[test]
    fn checks_windows_environment_flag() {
        assert!(is_windows_os(Some("Windows_NT")));
        assert!(is_windows_os(Some("windows_nt")));
        assert!(!is_windows_os(Some("Linux")));
        assert!(!is_windows_os(Some("")));
        assert!(!is_windows_os(None));
    }

    #[test]
    fn validates_resident_safe_reasons() {
        assert_eq!(resident_safe_reason("wavein_open_2"), "wavein_open_2");
        assert_eq!(
            resident_safe_reason("input_device_loopback_rejected"),
            "input_device_loopback_rejected"
        );
        assert_eq!(resident_safe_reason("has space"), "resident_capture_failed");
        assert_eq!(resident_safe_reason(""), "resident_capture_failed");
        assert_eq!(
            resident_safe_reason(&"a".repeat(81)),
            "resident_capture_failed"
        );
    }
}
