use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows::core::PWSTR;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

use wasapi_loopback_tool::timing::{
    align_capture_pair, target_frames, FrameBuffer, TARGET_SAMPLE_RATE,
};
use wasapi_loopback_tool::wav::write_wav_pcm16_mono16k;

const CAPTURE_BUFFER_DURATION_HNS: i64 = 1_000_000;
const CAPTURE_POLL_INTERVAL_MS: u64 = 2;
const WAVEFORMAT_PCM: u16 = 1;
const BYTES_PER_FRAME: usize = 2;

#[derive(Debug)]
pub struct RecordSummary {
    pub loopback_frames: u64,
    pub mic_frames: u64,
    pub silent_packets: u64,
    pub elapsed_ms: u64,
}

struct ComGuard;

impl ComGuard {
    fn init() -> Result<Self, &'static str> {
        let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if result.is_ok() {
            Ok(Self)
        } else {
            Err("com_initialize_failed")
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

fn create_enumerator() -> Result<IMMDeviceEnumerator, &'static str> {
    unsafe {
        CoCreateInstance(
            &MMDeviceEnumerator,
            None::<&windows::core::IUnknown>,
            CLSCTX_ALL,
        )
    }
    .map_err(|_| "audio_device_enumerator_failed")
}

fn default_device(
    enumerator: &IMMDeviceEnumerator,
    dataflow: windows::Win32::Media::Audio::EDataFlow,
    missing_code: &'static str,
) -> Result<IMMDevice, &'static str> {
    unsafe { enumerator.GetDefaultAudioEndpoint(dataflow, eConsole) }.map_err(|_| missing_code)
}

fn endpoint_id(device: &IMMDevice) -> Result<String, &'static str> {
    let raw: PWSTR = unsafe { device.GetId() }.map_err(|_| "endpoint_id_failed")?;
    let decoded = unsafe { raw.to_string() };
    unsafe {
        CoTaskMemFree(Some(raw.0 as *const c_void));
    }
    let value = decoded.map_err(|_| "endpoint_id_invalid")?;
    if value.is_empty() {
        Err("endpoint_id_empty")
    } else {
        Ok(value)
    }
}

fn pcm16_format() -> WAVEFORMATEX {
    WAVEFORMATEX {
        wFormatTag: WAVEFORMAT_PCM,
        nChannels: 1,
        nSamplesPerSec: TARGET_SAMPLE_RATE,
        nAvgBytesPerSec: TARGET_SAMPLE_RATE * 2,
        nBlockAlign: BYTES_PER_FRAME as u16,
        wBitsPerSample: 16,
        cbSize: 0,
    }
}

struct CaptureStream {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    buffer: FrameBuffer,
    silent_packets: u64,
}

impl CaptureStream {
    fn new(device: &IMMDevice, loopback: bool) -> Result<Self, &'static str> {
        let client: IAudioClient = unsafe { device.Activate(CLSCTX_ALL, None) }
            .map_err(|_| "audio_client_activate_failed")?;
        let format = pcm16_format();
        let mut flags =
            AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        if loopback {
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        unsafe {
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                flags,
                CAPTURE_BUFFER_DURATION_HNS,
                0,
                &format,
                None,
            )
        }
        .map_err(|_| {
            if loopback {
                "loopback_client_initialize_failed"
            } else {
                "mic_client_initialize_failed"
            }
        })?;
        let capture: IAudioCaptureClient = unsafe { client.GetService() }.map_err(|_| {
            if loopback {
                "loopback_capture_service_failed"
            } else {
                "mic_capture_service_failed"
            }
        })?;
        Ok(Self {
            client,
            capture,
            buffer: FrameBuffer::new(),
            silent_packets: 0,
        })
    }

    fn start(&self) -> Result<(), &'static str> {
        unsafe { self.client.Start() }.map_err(|_| "capture_client_start_failed")
    }

    unsafe fn drain_packets(&mut self) -> Result<(), &'static str> {
        loop {
            let next_frames = self
                .capture
                .GetNextPacketSize()
                .map_err(|_| "capture_packet_size_failed")?;
            if next_frames == 0 {
                break;
            }
            let mut data: *mut u8 = std::ptr::null_mut();
            let mut frames_read: u32 = 0;
            let mut flags: u32 = 0;
            self.capture
                .GetBuffer(&mut data, &mut frames_read, &mut flags, None, None)
                .map_err(|_| "capture_get_buffer_failed")?;
            let frames = u64::from(frames_read);
            if frames > 0 {
                let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
                if silent || data.is_null() {
                    self.buffer.push_silence(frames);
                    self.silent_packets += 1;
                } else {
                    let byte_count = (frames_read as usize) * BYTES_PER_FRAME;
                    let slice = std::slice::from_raw_parts(data, byte_count);
                    let appended = self.buffer.push_pcm16_le_bytes(slice);
                    if appended != frames_read as usize {
                        return Err("capture_frame_count_mismatch");
                    }
                }
            }
            self.capture
                .ReleaseBuffer(frames_read)
                .map_err(|_| "capture_release_buffer_failed")?;
        }
        Ok(())
    }
}

impl Drop for CaptureStream {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
        }
    }
}

pub fn probe() -> Result<(String, String), &'static str> {
    let _com = ComGuard::init()?;
    let enumerator = create_enumerator()?;
    let render = default_device(&enumerator, eRender, "render_endpoint_unavailable")?;
    let mic = default_device(&enumerator, eCapture, "mic_endpoint_unavailable")?;
    let render_id = endpoint_id(&render).map_err(|code| {
        if code == "endpoint_id_failed"
            || code == "endpoint_id_invalid"
            || code == "endpoint_id_empty"
        {
            "render_endpoint_id_unavailable"
        } else {
            code
        }
    })?;
    let mic_id = endpoint_id(&mic).map_err(|code| {
        if code == "endpoint_id_failed"
            || code == "endpoint_id_invalid"
            || code == "endpoint_id_empty"
        {
            "mic_endpoint_id_unavailable"
        } else {
            code
        }
    })?;
    Ok((render_id, mic_id))
}

pub fn record(
    duration_ms: u64,
    loopback_wav_path: &std::path::Path,
    mic_wav_path: &std::path::Path,
) -> Result<RecordSummary, &'static str> {
    let _com = ComGuard::init()?;
    let enumerator = create_enumerator()?;
    let render_device = default_device(&enumerator, eRender, "render_endpoint_unavailable")?;
    let mic_device = default_device(&enumerator, eCapture, "mic_endpoint_unavailable")?;
    let mut loopback_stream = CaptureStream::new(&render_device, true)?;
    let mut mic_stream = CaptureStream::new(&mic_device, false)?;
    loopback_stream.start()?;
    mic_stream.start()?;

    let started_at = Instant::now();
    let deadline = started_at + Duration::from_millis(duration_ms);
    loop {
        unsafe {
            loopback_stream.drain_packets()?;
            mic_stream.drain_packets()?;
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(CAPTURE_POLL_INTERVAL_MS));
    }
    unsafe {
        loopback_stream.drain_packets()?;
        mic_stream.drain_packets()?;
    }
    let elapsed_ms = started_at.elapsed().as_millis() as u64;
    let expected_frames = target_frames(Duration::from_millis(duration_ms), TARGET_SAMPLE_RATE);
    align_capture_pair(
        &mut loopback_stream.buffer,
        &mut mic_stream.buffer,
        expected_frames,
    );

    let silent_packets = loopback_stream.silent_packets + mic_stream.silent_packets;
    let loopback_samples = loopback_stream.buffer.take_samples();
    let mic_samples = mic_stream.buffer.take_samples();
    write_wav_pcm16_mono16k(loopback_wav_path, &loopback_samples)
        .map_err(|_| "loopback_wav_write_failed")?;
    write_wav_pcm16_mono16k(mic_wav_path, &mic_samples).map_err(|_| "mic_wav_write_failed")?;

    Ok(RecordSummary {
        loopback_frames: loopback_samples.len() as u64,
        mic_frames: mic_samples.len() as u64,
        silent_packets,
        elapsed_ms,
    })
}
