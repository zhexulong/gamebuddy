use crate::voice_capture::{WaveFormatEx, WaveHdr};
use crate::win;
use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read, Write};
use std::mem::{align_of, size_of};
use std::path::Path;
use std::ptr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const MAX_PCM_BYTES: usize = 1_920_000;
const PROBE_PCM_BYTES: usize = 320;
const STREAM_FRAME_LIMIT: usize = 1_920_000;
const STREAM_QUEUE_LIMIT: usize = 6000;
const STREAM_SLOTS: usize = 100;
const STREAM_GAP_SLACK_MS: u64 = 8;

const WAVE_MAPPER: u32 = u32::MAX;
const WHDR_DONE: u32 = 1;
const CALLBACK_EVENT: u32 = 0x0005_0000;

const WAVE_FORMAT_PCM: u16 = 1;
const PLAYBACK_CHANNELS: u16 = 1;
const PLAYBACK_SAMPLE_RATE: u32 = 16_000;
const PLAYBACK_AVG_BYTES_PER_SEC: u32 = 32_000;
const PLAYBACK_BLOCK_ALIGN: u16 = 2;
const PLAYBACK_BITS_PER_SAMPLE: u16 = 16;

const WAVEHDR_BYTES: u32 = 48;
const WAVEOUTCAPS_W_BYTES: u32 = 84;

#[repr(C)]
#[derive(Default)]
struct WaveOutCapsW {
    mid: u16,
    pid: u16,
    driver_version: u32,
    name: [u16; 32],
    formats: u32,
    channels: u16,
    reserved1: u16,
    support: u32,
}

const _: () = assert!(size_of::<WaveFormatEx>() == 18);
const _: () = assert!(align_of::<WaveFormatEx>() == 1);
const _: () = assert!(size_of::<WaveHdr>() == WAVEHDR_BYTES as usize);
const _: () = assert!(align_of::<WaveHdr>() == 8);
const _: () = assert!(size_of::<WaveOutCapsW>() == WAVEOUTCAPS_W_BYTES as usize);
const _: () = assert!(align_of::<WaveOutCapsW>() == 4);

#[link(name = "winmm")]
unsafe extern "system" {
    fn waveOutGetNumDevs() -> u32;

    #[link_name = "waveOutGetDevCapsW"]
    fn wave_out_get_dev_caps_w(device_id: usize, caps: *mut WaveOutCapsW, caps_size: u32) -> u32;

    #[link_name = "waveOutOpen"]
    fn wave_out_open(
        handle: *mut win::Handle,
        device_id: u32,
        format: *const WaveFormatEx,
        callback: usize,
        instance: usize,
        flags: u32,
    ) -> u32;

    #[link_name = "waveOutPrepareHeader"]
    fn wave_out_prepare_header(handle: win::Handle, header: *mut WaveHdr, header_size: u32) -> u32;

    #[link_name = "waveOutWrite"]
    fn wave_out_write(handle: win::Handle, header: *mut WaveHdr, header_size: u32) -> u32;

    #[link_name = "waveOutUnprepareHeader"]
    fn wave_out_unprepare_header(
        handle: win::Handle,
        header: *mut WaveHdr,
        header_size: u32,
    ) -> u32;

    #[link_name = "waveOutReset"]
    fn wave_out_reset(handle: win::Handle) -> u32;

    #[link_name = "waveOutClose"]
    fn wave_out_close(handle: win::Handle) -> u32;

    fn timeBeginPeriod(period: u32) -> u32;
    fn timeEndPeriod(period: u32) -> u32;
}

fn is_windows_os(value: Option<&str>) -> bool {
    value.is_some_and(|os| os.eq_ignore_ascii_case("Windows_NT"))
}

fn playback_format() -> WaveFormatEx {
    WaveFormatEx {
        format_tag: WAVE_FORMAT_PCM,
        channels: PLAYBACK_CHANNELS,
        samples_per_sec: PLAYBACK_SAMPLE_RATE,
        avg_bytes_per_sec: PLAYBACK_AVG_BYTES_PER_SEC,
        block_align: PLAYBACK_BLOCK_ALIGN,
        bits_per_sample: PLAYBACK_BITS_PER_SAMPLE,
        cb_size: 0,
    }
}

fn failure_json(reason: &str) -> String {
    format!(
        "{{\"state\":\"failed\",\"reason\":{}}}",
        crate::json_string(reason)
    )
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

fn fail_non_stream(reason: &str) -> i32 {
    emit_stderr_line(&failure_json(reason));
    1
}

fn fail_stream(reason: &str) -> i32 {
    emit_stderr_line(&failure_json(reason));
    3
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    List,
    Probe,
    Play,
    Stream,
}

impl Mode {
    fn label(self) -> &'static str {
        match self {
            Mode::List => "list",
            Mode::Probe => "probe",
            Mode::Play => "play",
            Mode::Stream => "stream",
        }
    }
}

#[derive(Debug)]
struct PlaybackArgs {
    mode: Mode,
    device: String,
    pcm_path: Option<OsString>,
}

struct ValidatedArgs {
    mode: Mode,
    device: String,
    device_id: u32,
    pcm_path: Option<OsString>,
}

fn generic_failure() -> String {
    String::from("windows_audio_failed")
}

fn parse_playback_args(args: &[OsString]) -> Result<PlaybackArgs, String> {
    let mut mode: Option<Mode> = None;
    let mut device: Option<String> = None;
    let mut pcm_path: Option<OsString> = None;
    let mut index = 0;
    while index < args.len() {
        let raw = args[index].to_string_lossy();
        let Some(name) = raw.strip_prefix("--") else {
            return Err(generic_failure());
        };
        if name.is_empty() || index + 1 >= args.len() {
            return Err(generic_failure());
        }
        let value = args[index + 1].clone();
        match name {
            "mode" => {
                if mode.is_some() {
                    return Err(generic_failure());
                }
                let text = value.to_str().ok_or_else(generic_failure)?;
                mode = Some(match text {
                    "list" => Mode::List,
                    "probe" => Mode::Probe,
                    "play" => Mode::Play,
                    "stream" => Mode::Stream,
                    _ => return Err(generic_failure()),
                });
            }
            "device" => {
                if device.is_some() {
                    return Err(generic_failure());
                }
                let text = value
                    .to_str()
                    .ok_or_else(|| String::from("invalid_windows_output_device"))?;
                device = Some(text.to_string());
            }
            "pcm-path" => {
                if pcm_path.is_some() {
                    return Err(generic_failure());
                }
                pcm_path = Some(value);
            }
            _ => return Err(generic_failure()),
        }
        index += 2;
    }
    let mode = mode.ok_or_else(generic_failure)?;
    Ok(PlaybackArgs {
        mode,
        device: device.unwrap_or_else(|| String::from("default")),
        pcm_path,
    })
}

fn resolve_device(device: &str) -> Result<u32, String> {
    if device == "default" {
        return Ok(WAVE_MAPPER);
    }
    let Some(rest) = device.strip_prefix("waveout:") else {
        return Err(String::from("invalid_windows_output_device"));
    };
    if !(1..=4).contains(&rest.len()) || !rest.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(String::from("invalid_windows_output_device"));
    }
    rest.parse::<u32>()
        .map_err(|_| String::from("invalid_windows_output_device"))
}

fn validate_playback_args(args: PlaybackArgs) -> Result<ValidatedArgs, String> {
    if !is_windows_os(std::env::var("OS").ok().as_deref()) {
        return Err(String::from("windows_audio_required"));
    }
    let device_id = resolve_device(&args.device)?;
    if args.mode == Mode::Play {
        let path_present = args
            .pcm_path
            .as_ref()
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty());
        if !path_present
            || !args
                .pcm_path
                .as_deref()
                .is_some_and(|value| Path::new(value).is_file())
        {
            return Err(String::from("pcm_file_required"));
        }
    }
    Ok(ValidatedArgs {
        mode: args.mode,
        device: args.device,
        device_id,
        pcm_path: args.pcm_path,
    })
}

fn wide_caps_name(caps: &WaveOutCapsW) -> String {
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

fn list_devices() -> Result<Vec<(u32, String)>, String> {
    // SAFETY: waveOutGetNumDevs takes no arguments and returns the number of waveOut output devices.
    let count = unsafe { waveOutGetNumDevs() };
    let mut devices = Vec::new();
    for index in 0..count {
        let mut caps = WaveOutCapsW::default();
        // SAFETY: index is within the count reported by waveOutGetNumDevs, caps is writable for WAVEOUTCAPS_W_BYTES bytes, and the size matches WAVEOUTCAPSW.
        let result =
            unsafe { wave_out_get_dev_caps_w(index as usize, &mut caps, WAVEOUTCAPS_W_BYTES) };
        if result != 0 {
            return Err(format!("waveout_get_caps_{}", result));
        }
        devices.push((index, wide_caps_name(&caps)));
    }
    Ok(devices)
}

fn list_json(devices: &[(u32, String)]) -> String {
    let mut output = String::from("[");
    for (index, (id, name)) in devices.iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"id\":");
        output.push_str(&crate::json_string(&format!("waveout:{}", id)));
        output.push_str(",\"name\":");
        output.push_str(&crate::json_string(name));
        output.push('}');
    }
    output.push(']');
    output
}

fn header_pointer(header: &mut Option<Box<WaveHdr>>) -> *mut WaveHdr {
    header
        .as_deref_mut()
        .map_or(ptr::null_mut(), |header| header as *mut WaveHdr)
}

struct OneShotSession {
    handle: win::Handle,
    data: Option<Box<[u8]>>,
    header: Option<Box<WaveHdr>>,
    prepared: bool,
}

impl OneShotSession {
    fn open(device_id: u32, pcm: Vec<u8>) -> Result<Self, String> {
        let length = u32::try_from(pcm.len()).map_err(|_| String::from("invalid_pcm16_audio"))?;
        let format = playback_format();
        let mut handle: win::Handle = 0;
        // SAFETY: format is a valid initialized WAVEFORMATEX, handle is a writable out parameter, a null callback/instance with flags 0 selects CALLBACK_NULL, and device_id is WAVE_MAPPER or a valid waveOut device id.
        let open_result = unsafe { wave_out_open(&mut handle, device_id, &format, 0, 0, 0) };
        if open_result != 0 {
            return Err(format!("waveout_open_{}", open_result));
        }
        if handle == 0 {
            return Err(generic_failure());
        }
        let mut buffer: Box<[u8]> = pcm.into_boxed_slice();
        let data_pointer = buffer.as_mut_ptr();
        let header = Box::new(WaveHdr {
            data: data_pointer,
            buffer_length: length,
            bytes_recorded: 0,
            user: 0,
            flags: 0,
            loops: 0,
            next: ptr::null_mut(),
            reserved: 0,
        });
        Ok(Self {
            handle,
            data: Some(buffer),
            header: Some(header),
            prepared: false,
        })
    }

    fn prepare(&mut self) -> Result<(), String> {
        let pointer = header_pointer(&mut self.header);
        if pointer.is_null() || self.data.is_none() {
            return Err(generic_failure());
        }
        // SAFETY: handle is a live waveOut handle, pointer references the Box-allocated WAVEHDR whose lpData points into the Box-allocated PCM buffer, and WAVEHDR_BYTES matches WAVEHDR.
        let result = unsafe { wave_out_prepare_header(self.handle, pointer, WAVEHDR_BYTES) };
        if result != 0 {
            return Err(format!("waveout_prepare_{}", result));
        }
        self.prepared = true;
        Ok(())
    }

    fn write(&mut self) -> Result<(), String> {
        let pointer = header_pointer(&mut self.header);
        if pointer.is_null() {
            return Err(generic_failure());
        }
        // SAFETY: handle is live, pointer references the prepared WAVEHDR, and WAVEHDR_BYTES matches WAVEHDR.
        let result = unsafe { wave_out_write(self.handle, pointer, WAVEHDR_BYTES) };
        if result != 0 {
            return Err(format!("waveout_write_{}", result));
        }
        Ok(())
    }

    fn is_done(&self) -> bool {
        let Some(header) = self.header.as_deref() else {
            return false;
        };
        let flags_pointer = ptr::addr_of!(header.flags);
        // SAFETY: header is owned by this session for its lifetime and the driver may update flags asynchronously, so it is read volatilely.
        let flags = unsafe { ptr::read_volatile(flags_pointer) };
        flags & WHDR_DONE != 0
    }
}

impl Drop for OneShotSession {
    fn drop(&mut self) {
        if self.handle == 0 {
            return;
        }
        let handle = self.handle;
        // SAFETY: handle is a live waveOut handle opened by waveOutOpen and not yet closed.
        unsafe {
            let _ = wave_out_reset(handle);
        }
        let mut unprepare_failed = false;
        if self.prepared {
            self.prepared = false;
            let pointer = header_pointer(&mut self.header);
            let result = if pointer.is_null() {
                1
            } else {
                // SAFETY: handle is live, pointer references the prepared Box-allocated WAVEHDR, and waveOutReset was attempted.
                unsafe { wave_out_unprepare_header(handle, pointer, WAVEHDR_BYTES) }
            };
            if result != 0 {
                unprepare_failed = true;
            }
        }
        // SAFETY: handle is a live waveOut handle and every prepared header was attempted to be unprepared above.
        unsafe {
            let _ = wave_out_close(handle);
        }
        self.handle = 0;
        if unprepare_failed {
            if let Some(header) = self.header.take() {
                std::mem::forget(header);
            }
            if let Some(data) = self.data.take() {
                std::mem::forget(data);
            }
        } else {
            self.header = None;
            self.data = None;
        }
    }
}

fn probe_or_play(validated: &ValidatedArgs) -> Result<(), String> {
    let pcm = if validated.mode == Mode::Probe {
        vec![0u8; PROBE_PCM_BYTES]
    } else {
        let Some(path) = validated.pcm_path.as_ref() else {
            return Err(String::from("pcm_file_required"));
        };
        fs::read(Path::new(path)).map_err(|_| generic_failure())?
    };
    if pcm.is_empty() || !pcm.len().is_multiple_of(2) || pcm.len() > MAX_PCM_BYTES {
        return Err(String::from("invalid_pcm16_audio"));
    }
    let pcm_length = u64::try_from(pcm.len()).unwrap_or(0);
    let mut session = OneShotSession::open(validated.device_id, pcm)?;
    session.prepare()?;
    session.write()?;
    let deadline_ms = std::cmp::max(5000, (pcm_length / 32) + 3000);
    let deadline = Instant::now() + Duration::from_millis(deadline_ms);
    while !session.is_done() {
        if Instant::now() >= deadline {
            return Err(String::from("waveout_playback_timeout"));
        }
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

struct StreamSlot {
    data: Option<Box<[u8]>>,
    header: Option<Box<WaveHdr>>,
    prepared: bool,
    active: bool,
}

impl StreamSlot {
    fn new() -> Self {
        Self {
            data: None,
            header: None,
            prepared: false,
            active: false,
        }
    }

    fn buffer_length(&self) -> usize {
        self.data.as_ref().map_or(0, |data| data.len())
    }

    fn is_done(&self) -> bool {
        let Some(header) = self.header.as_deref() else {
            return false;
        };
        let flags_pointer = ptr::addr_of!(header.flags);
        // SAFETY: header is owned by this slot for its lifetime and the waveOut driver may update flags asynchronously, so it is read volatilely.
        let flags = unsafe { ptr::read_volatile(flags_pointer) };
        flags & WHDR_DONE != 0
    }

    fn release_after_unprepare(&mut self) {
        self.active = false;
        self.prepared = false;
        self.header = None;
        self.data = None;
    }

    fn leak_pinned(&mut self) {
        if let Some(header) = self.header.take() {
            std::mem::forget(header);
        }
        if let Some(data) = self.data.take() {
            std::mem::forget(data);
        }
        self.active = false;
        self.prepared = false;
    }
}

struct StreamSession {
    handle: win::Handle,
    slots: Vec<StreamSlot>,
}

impl StreamSession {
    fn new(handle: win::Handle) -> Self {
        let mut slots = Vec::with_capacity(STREAM_SLOTS);
        for _ in 0..STREAM_SLOTS {
            slots.push(StreamSlot::new());
        }
        Self { handle, slots }
    }

    fn unprepare_slot(&mut self, slot_index: usize) -> Result<(), String> {
        let Some(slot) = self.slots.get_mut(slot_index) else {
            return Err(generic_failure());
        };
        if !slot.prepared {
            slot.active = false;
            slot.header = None;
            slot.data = None;
            return Ok(());
        }
        let pointer = header_pointer(&mut slot.header);
        let result = if pointer.is_null() {
            1
        } else {
            // SAFETY: handle is live, pointer references the prepared Box-allocated WAVEHDR owned by this slot, and WAVEHDR_BYTES matches WAVEHDR.
            unsafe { wave_out_unprepare_header(self.handle, pointer, WAVEHDR_BYTES) }
        };
        if result != 0 {
            return Err(format!("waveout_stream_unprepare_{}", result));
        }
        slot.release_after_unprepare();
        Ok(())
    }
}

impl Drop for StreamSession {
    fn drop(&mut self) {
        if self.handle == 0 {
            return;
        }
        let handle = self.handle;
        // SAFETY: handle is a live waveOut handle opened by waveOutOpen and not yet closed.
        unsafe {
            let _ = wave_out_reset(handle);
        }
        for slot in &mut self.slots {
            if slot.prepared {
                let pointer = header_pointer(&mut slot.header);
                let result = if pointer.is_null() {
                    1
                } else {
                    // SAFETY: handle is live, pointer references the prepared Box-allocated WAVEHDR owned by this slot, and waveOutReset was attempted.
                    unsafe { wave_out_unprepare_header(handle, pointer, WAVEHDR_BYTES) }
                };
                if result == 0 {
                    slot.prepared = false;
                } else {
                    slot.leak_pinned();
                }
            }
            slot.active = false;
        }
        // SAFETY: handle is a live waveOut handle and every prepared header was attempted to be unprepared above.
        unsafe {
            let _ = wave_out_close(handle);
        }
        self.handle = 0;
        for slot in &mut self.slots {
            slot.header = None;
            slot.data = None;
        }
    }
}

struct StreamQueue {
    frames: VecDeque<Vec<u8>>,
    input_ended: bool,
    stop_requested: bool,
}

type SharedQueue = Arc<Mutex<StreamQueue>>;

fn lock_queue(shared: &SharedQueue) -> MutexGuard<'_, StreamQueue> {
    match shared.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn read_exact_bytes(input: &mut impl Read, buffer: &mut [u8]) -> bool {
    let mut offset = 0usize;
    while offset < buffer.len() {
        match input.read(&mut buffer[offset..]) {
            Ok(0) => return false,
            Ok(count) => offset += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
    true
}

fn mark_queue_ended(shared: &SharedQueue, stop_requested: bool) {
    let mut state = lock_queue(shared);
    state.input_ended = true;
    if stop_requested {
        state.stop_requested = true;
    }
}

fn submit_slot(
    session: &mut StreamSession,
    shared: &SharedQueue,
    slot_index: usize,
) -> Result<bool, String> {
    let frame = {
        let mut state = lock_queue(shared);
        match state.frames.pop_front() {
            Some(frame) => frame,
            None => return Ok(false),
        }
    };
    let handle = session.handle;
    let Some(slot) = session.slots.get_mut(slot_index) else {
        return Err(generic_failure());
    };
    if slot.active || slot.prepared || slot.header.is_some() || slot.data.is_some() {
        return Err(generic_failure());
    }
    let mut buffer: Box<[u8]> = frame.into_boxed_slice();
    let length = u32::try_from(buffer.len()).map_err(|_| String::from("invalid_pcm16_audio"))?;
    let data_pointer = buffer.as_mut_ptr();
    slot.data = Some(buffer);
    slot.header = Some(Box::new(WaveHdr {
        data: data_pointer,
        buffer_length: length,
        bytes_recorded: 0,
        user: 0,
        flags: 0,
        loops: 0,
        next: ptr::null_mut(),
        reserved: 0,
    }));
    let pointer = header_pointer(&mut slot.header);
    // SAFETY: handle is live, pointer references the Box-allocated WAVEHDR whose lpData points into the Box-allocated PCM buffer, and WAVEHDR_BYTES matches WAVEHDR.
    let prepare_result = unsafe { wave_out_prepare_header(handle, pointer, WAVEHDR_BYTES) };
    if prepare_result != 0 {
        return Err(format!("waveout_stream_prepare_{}", prepare_result));
    }
    slot.prepared = true;
    // SAFETY: handle is live, pointer references the prepared WAVEHDR, and WAVEHDR_BYTES matches WAVEHDR.
    let write_result = unsafe { wave_out_write(handle, pointer, WAVEHDR_BYTES) };
    if write_result != 0 {
        return Err(format!("waveout_stream_write_{}", write_result));
    }
    slot.active = true;
    Ok(true)
}

fn wait_done(event: win::Handle, slot: &StreamSlot) -> bool {
    let buffer_length = u64::try_from(slot.buffer_length()).unwrap_or(0);
    let deadline_ms = std::cmp::max(5000, (buffer_length / 32) + 3000);
    let deadline = Instant::now() + Duration::from_millis(deadline_ms);
    loop {
        if slot.is_done() {
            return true;
        }
        // SAFETY: event is a live auto-reset event handle owned by the stream and zero is a valid non-blocking wait duration.
        let wait = unsafe { win::wait_for_single_object(event, 0) };
        if wait == win::WAIT_OBJECT_0 {
            if Instant::now() >= deadline {
                return false;
            }
            continue;
        }
        for _ in 0..64 {
            std::hint::spin_loop();
        }
        if Instant::now() >= deadline {
            return false;
        }
    }
}

fn flush_stream(session: &mut StreamSession) {
    // SAFETY: session.handle is a live waveOut handle opened by waveOutOpen and not yet closed.
    unsafe {
        let _ = wave_out_reset(session.handle);
    }
    for slot_index in 0..session.slots.len() {
        if let Ok(()) = session.unprepare_slot(slot_index) {
            continue;
        }
        if let Some(slot) = session.slots.get_mut(slot_index) {
            slot.leak_pinned();
        }
    }
}

fn stream_native(device_id: u32) -> Result<(), String> {
    // SAFETY: timeBeginPeriod accepts a valid timer resolution period of 1 millisecond.
    unsafe {
        let _ = timeBeginPeriod(1);
    }
    let result = stream_native_inner(device_id);
    // SAFETY: matches the successful timeBeginPeriod(1) call above.
    unsafe {
        let _ = timeEndPeriod(1);
    }
    result
}

struct StreamStats {
    audio_bytes: u64,
    max_gap_ms: u64,
    gaps_over_step_ms: u64,
    first_done: Option<Instant>,
    end: Instant,
}

fn stream_native_inner(device_id: u32) -> Result<(), String> {
    // SAFETY: CreateEventW accepts null security-attributes/name pointers, auto-reset and non-signaled initial state are valid flags.
    let raw_event = unsafe { win::create_event_w(ptr::null(), 0, 0, ptr::null()) };
    let event = crate::OwnedHandle::from_raw(raw_event).ok_or_else(generic_failure)?;
    let mut handle: win::Handle = 0;
    let format = playback_format();
    // SAFETY: format is a valid initialized WAVEFORMATEX, handle is a writable out parameter, event is a live event handle passed as the CALLBACK_EVENT target, and device_id is WAVE_MAPPER or a valid waveOut device id.
    let open_result = unsafe {
        wave_out_open(
            &mut handle,
            device_id,
            &format,
            event.raw().cast_unsigned(),
            0,
            CALLBACK_EVENT,
        )
    };
    if open_result != 0 {
        return Err(format!("waveout_stream_open_{}", open_result));
    }
    if handle == 0 {
        return Err(generic_failure());
    }
    let mut session = StreamSession::new(handle);
    let shared: SharedQueue = Arc::new(Mutex::new(StreamQueue {
        frames: VecDeque::new(),
        input_ended: false,
        stop_requested: false,
    }));
    let reader_shared = Arc::clone(&shared);
    let _reader = thread::Builder::new()
        .name(String::from("voice-playback-reader"))
        .spawn(move || {
            let stdin = io::stdin();
            let mut input = stdin.lock();
            let mut length_bytes = [0u8; 4];
            loop {
                if !read_exact_bytes(&mut input, &mut length_bytes) {
                    mark_queue_ended(&reader_shared, false);
                    return;
                }
                let length = i32::from_le_bytes(length_bytes);
                if length == 0 {
                    mark_queue_ended(&reader_shared, true);
                    return;
                }
                let Ok(frame_length) = usize::try_from(length) else {
                    mark_queue_ended(&reader_shared, true);
                    return;
                };
                if length < 0
                    || !frame_length.is_multiple_of(2)
                    || frame_length > STREAM_FRAME_LIMIT
                {
                    mark_queue_ended(&reader_shared, true);
                    return;
                }
                let mut frame = vec![0u8; frame_length];
                if !read_exact_bytes(&mut input, &mut frame) {
                    mark_queue_ended(&reader_shared, true);
                    return;
                }
                let mut state = lock_queue(&reader_shared);
                if state.frames.len() < STREAM_QUEUE_LIMIT {
                    state.frames.push_back(frame);
                }
            }
        })
        .map_err(|_| generic_failure())?;
    if !emit_stdout_line("{\"state\":\"stream_ready\",\"mode\":\"stream\"}") {
        return Err(generic_failure());
    }
    loop {
        let available = {
            let state = lock_queue(&shared);
            !state.frames.is_empty() || state.input_ended
        };
        if available {
            break;
        }
        thread::sleep(Duration::from_millis(1));
    }
    let mut audio_bytes: u64 = 0;
    let mut max_gap_ms: u64 = 0;
    let mut gaps_over_step_ms: u64 = 0;
    let mut first_done: Option<Instant> = None;
    let mut pending_starvation_nanos: u128 = 0;
    let mut active_count = 0usize;
    for slot_index in 0..STREAM_SLOTS {
        if !submit_slot(&mut session, &shared, slot_index)? {
            break;
        }
        let frame_length = session
            .slots
            .get(slot_index)
            .map_or(0, StreamSlot::buffer_length);
        audio_bytes = audio_bytes.saturating_add(u64::try_from(frame_length).unwrap_or(0));
        active_count += 1;
    }
    if active_count > 0 {
        let mut play_index = 0usize;
        while active_count > 0 {
            let stop_now = {
                let state = lock_queue(&shared);
                state.stop_requested
            };
            if stop_now {
                flush_stream(&mut session);
                break;
            }
            while session
                .slots
                .get(play_index)
                .is_some_and(|slot| !slot.active)
            {
                play_index = (play_index + 1) % STREAM_SLOTS;
            }
            let step_ms = {
                let Some(slot) = session.slots.get(play_index) else {
                    return Err(generic_failure());
                };
                u64::try_from(slot.buffer_length()).unwrap_or(0) / 32
            };
            if !session
                .slots
                .get(play_index)
                .is_some_and(StreamSlot::is_done)
            {
                let slot = session.slots.get(play_index).ok_or_else(generic_failure)?;
                if !wait_done(event.raw(), slot) {
                    return Err(String::from("waveout_stream_playback_timeout"));
                }
            }
            let now = Instant::now();
            if first_done.is_none() {
                first_done = Some(now);
            } else {
                let starvation_ms =
                    u64::try_from(pending_starvation_nanos / 1_000_000).unwrap_or(u64::MAX);
                let gap_ms = step_ms.saturating_add(starvation_ms);
                if gap_ms > max_gap_ms {
                    max_gap_ms = gap_ms;
                }
                if gap_ms > step_ms.saturating_add(STREAM_GAP_SLACK_MS) {
                    gaps_over_step_ms += 1;
                }
                pending_starvation_nanos = 0;
            }
            session.unprepare_slot(play_index)?;
            active_count -= 1;
            play_index = (play_index + 1) % STREAM_SLOTS;
            loop {
                if active_count >= STREAM_SLOTS {
                    break;
                }
                let refill_slot = (play_index + active_count) % STREAM_SLOTS;
                if !submit_slot(&mut session, &shared, refill_slot)? {
                    break;
                }
                let frame_length = session
                    .slots
                    .get(refill_slot)
                    .map_or(0, StreamSlot::buffer_length);
                audio_bytes = audio_bytes.saturating_add(u64::try_from(frame_length).unwrap_or(0));
                active_count += 1;
            }
            if active_count == 0 {
                let drained = {
                    let state = lock_queue(&shared);
                    state.input_ended
                };
                if drained {
                    break;
                }
                let starvation_start = Instant::now();
                loop {
                    thread::sleep(Duration::from_millis(1));
                    if submit_slot(&mut session, &shared, play_index)? {
                        let frame_length = session
                            .slots
                            .get(play_index)
                            .map_or(0, StreamSlot::buffer_length);
                        audio_bytes =
                            audio_bytes.saturating_add(u64::try_from(frame_length).unwrap_or(0));
                        active_count += 1;
                        pending_starvation_nanos = pending_starvation_nanos
                            .saturating_add(starvation_start.elapsed().as_nanos());
                        break;
                    }
                    let drained = {
                        let state = lock_queue(&shared);
                        state.input_ended
                    };
                    if drained {
                        break;
                    }
                }
            }
        }
    }
    let stats = StreamStats {
        audio_bytes,
        max_gap_ms,
        gaps_over_step_ms,
        first_done,
        end: Instant::now(),
    };
    let wall_ms = stats.first_done.map_or(0, |start| {
        u64::try_from(stats.end.saturating_duration_since(start).as_millis()).unwrap_or(0)
    });
    let stats_line = format!(
        "{{\"frames\":{},\"audioMs\":{},\"wallMs\":{},\"maxGapMs\":{},\"gapsOverStepMs\":{}}}",
        stats.audio_bytes / 640,
        stats.audio_bytes / 32,
        wall_ms,
        stats.max_gap_ms,
        stats.gaps_over_step_ms
    );
    if !emit_stdout_line(&stats_line) {
        return Err(generic_failure());
    }
    drop(session);
    Ok(())
}

fn passed_line(mode: Mode, device: &str) -> String {
    format!(
        "{{\"state\":\"passed\",\"mode\":{},\"device\":{}}}",
        crate::json_string(mode.label()),
        crate::json_string(device)
    )
}

fn run_stream(validated: &ValidatedArgs) -> i32 {
    match stream_native(validated.device_id) {
        Ok(()) => {
            let line = format!(
                "{{\"state\":\"stopped\",\"mode\":\"stream\",\"device\":{}}}",
                crate::json_string(&validated.device)
            );
            if emit_stdout_line(&line) {
                0
            } else {
                fail_stream("windows_audio_failed")
            }
        }
        Err(reason) => fail_stream(&reason),
    }
}

pub(crate) fn run(args: &[OsString]) -> i32 {
    let parsed = match parse_playback_args(args) {
        Ok(parsed) => parsed,
        Err(reason) => return fail_non_stream(&reason),
    };
    let validated = match validate_playback_args(parsed) {
        Ok(validated) => validated,
        Err(reason) => return fail_non_stream(&reason),
    };
    match validated.mode {
        Mode::List => match list_devices() {
            Ok(devices) => {
                let line = list_json(&devices);
                if emit_stdout_line(&line) {
                    0
                } else {
                    fail_non_stream("windows_audio_failed")
                }
            }
            Err(reason) => fail_non_stream(&reason),
        },
        Mode::Probe | Mode::Play => match probe_or_play(&validated) {
            Ok(()) => {
                let line = passed_line(validated.mode, &validated.device);
                if emit_stdout_line(&line) {
                    0
                } else {
                    fail_non_stream("windows_audio_failed")
                }
            }
            Err(reason) => fail_non_stream(&reason),
        },
        Mode::Stream => run_stream(&validated),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{Value, parse};

    fn arguments(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    fn string_field<'a>(value: &'a Value, key: &str) -> &'a str {
        match value {
            Value::Object(entries) => entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, entry)| entry)
                .and_then(|entry| match entry {
                    Value::String(text) => Some(text.as_str()),
                    _ => None,
                })
                .expect("missing JSON string field"),
            _ => panic!("expected JSON object"),
        }
    }

    #[test]
    fn parses_modes_and_rejects_malformed_flags() {
        let parsed =
            parse_playback_args(&arguments(&["--mode", "stream", "--device", "waveout:7"]))
                .expect("valid args");
        assert_eq!(parsed.mode.label(), "stream");
        assert_eq!(parsed.device, "waveout:7");
        assert!(parsed.pcm_path.is_none());

        let default_device = parse_playback_args(&arguments(&["--mode", "list"])).expect("list");
        assert_eq!(default_device.device, "default");

        for invalid in [
            vec![],
            vec!["--mode"],
            vec!["--mode", "bogus"],
            vec!["--bogus", "x"],
            vec!["--mode", "list", "--mode", "list"],
            vec!["--mode", "list", "extra"],
        ] {
            assert_eq!(
                parse_playback_args(&arguments(&invalid)).unwrap_err(),
                "windows_audio_failed",
                "arguments {:?} must be rejected",
                invalid
            );
        }
    }

    #[test]
    fn resolves_waveout_device_selections() {
        assert_eq!(resolve_device("default").unwrap(), WAVE_MAPPER);
        assert_eq!(resolve_device("waveout:0").unwrap(), 0);
        assert_eq!(resolve_device("waveout:0007").unwrap(), 7);
        assert_eq!(resolve_device("waveout:9999").unwrap(), 9999);
        for invalid in [
            "",
            "default ",
            "DEFAULT",
            "waveout:",
            "waveout:-1",
            "waveout:10000",
            "waveout:1a",
            "wavein:0",
        ] {
            assert_eq!(
                resolve_device(invalid).unwrap_err(),
                "invalid_windows_output_device",
                "device {} must be rejected",
                invalid
            );
        }
    }

    #[test]
    fn builds_list_and_passed_json_shapes() {
        assert_eq!(list_json(&[]), "[]");
        let listed = list_json(&[
            (0, String::from("Speakers \"Main\"")),
            (2, String::from("Headphones")),
        ]);
        let parsed = parse(&listed).expect("valid list JSON");
        match parsed {
            Value::Array(items) => {
                assert_eq!(items.len(), 2);
                match &items[0] {
                    Value::Object(entries) => {
                        assert!(entries.iter().any(|(key, value)| {
                            key == "id"
                                && matches!(value, Value::String(text) if text == "waveout:0")
                        }));
                        assert!(entries.iter().any(|(key, value)| {
                            key == "name"
                                && matches!(value, Value::String(text) if text == "Speakers \"Main\"")
                        }));
                    }
                    other => panic!("expected object, got {:?}", other),
                }
            }
            other => panic!("expected array, got {:?}", other),
        }
        let passed = passed_line(Mode::Probe, "waveout:2");
        let parsed_passed = parse(&passed).expect("valid passed JSON");
        assert_eq!(string_field(&parsed_passed, "state"), "passed");
        assert_eq!(string_field(&parsed_passed, "mode"), "probe");
        assert_eq!(string_field(&parsed_passed, "device"), "waveout:2");
    }

    #[test]
    fn layout_constants_match_win32_contracts() {
        assert_eq!(size_of::<WaveFormatEx>(), 18);
        assert_eq!(align_of::<WaveFormatEx>(), 1);
        assert_eq!(size_of::<WaveHdr>(), 48);
        assert_eq!(align_of::<WaveHdr>(), 8);
        assert_eq!(size_of::<WaveOutCapsW>(), 84);
        assert_eq!(align_of::<WaveOutCapsW>(), 4);
    }

    #[test]
    fn checks_windows_environment_flag() {
        assert!(is_windows_os(Some("Windows_NT")));
        assert!(is_windows_os(Some("windows_nt")));
        assert!(!is_windows_os(Some("Linux")));
        assert!(!is_windows_os(Some("")));
        assert!(!is_windows_os(None));
    }
}
