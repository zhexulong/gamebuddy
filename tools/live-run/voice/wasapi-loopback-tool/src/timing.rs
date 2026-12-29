use std::time::Duration;

pub const TARGET_SAMPLE_RATE: u32 = 16_000;

pub fn target_frames(elapsed: Duration, sample_rate: u32) -> u64 {
    if sample_rate == 0 {
        return 0;
    }
    ((elapsed.as_nanos() * u128::from(sample_rate)) / 1_000_000_000) as u64
}

pub fn pending_frames(elapsed: Duration, captured_frames: u64, sample_rate: u32) -> u64 {
    target_frames(elapsed, sample_rate).saturating_sub(captured_frames)
}

pub fn align_capture_pair(
    loopback: &mut FrameBuffer,
    mic: &mut FrameBuffer,
    target_frames: u64,
) -> ((u64, u64), (u64, u64)) {
    (
        loopback.align_to_frames(target_frames),
        mic.align_to_frames(target_frames),
    )
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FrameBuffer {
    samples: Vec<i16>,
    synthesized_silence_frames: u64,
    truncated_frames: u64,
}

impl FrameBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_capacity(frames: usize) -> Self {
        Self {
            samples: Vec::with_capacity(frames),
            synthesized_silence_frames: 0,
            truncated_frames: 0,
        }
    }

    pub fn push_silence(&mut self, frames: u64) {
        let frames =
            usize::try_from(frames).expect("silence frame count exceeds addressable memory");
        self.samples.resize(self.samples.len() + frames, 0);
        self.synthesized_silence_frames += frames as u64;
    }

    pub fn push_pcm16_le_bytes(&mut self, bytes: &[u8]) -> usize {
        let frames = bytes.len() / 2;
        for index in 0..frames {
            let sample = i16::from_le_bytes([bytes[index * 2], bytes[index * 2 + 1]]);
            self.samples.push(sample);
        }
        frames
    }

    pub fn pad_to_frames(&mut self, target_frames: u64) -> u64 {
        let deficit = target_frames.saturating_sub(self.frame_count());
        if deficit > 0 {
            self.push_silence(deficit);
        }
        deficit
    }

    pub fn truncate_to_frames(&mut self, target_frames: u64) -> u64 {
        let target = usize::try_from(target_frames).unwrap_or(usize::MAX);
        if self.samples.len() > target {
            let removed = (self.samples.len() - target) as u64;
            self.samples.truncate(target);
            self.truncated_frames += removed;
            return removed;
        }
        0
    }

    pub fn align_to_frames(&mut self, target_frames: u64) -> (u64, u64) {
        let deficit = target_frames.saturating_sub(self.frame_count());
        if deficit > 0 {
            self.push_silence(deficit);
            return (deficit, 0);
        }
        let removed = self.truncate_to_frames(target_frames);
        (0, removed)
    }

    pub fn frame_count(&self) -> u64 {
        self.samples.len() as u64
    }

    pub fn synthesized_silence_frames(&self) -> u64 {
        self.synthesized_silence_frames
    }

    pub fn truncated_frames(&self) -> u64 {
        self.truncated_frames
    }

    pub fn samples(&self) -> &[i16] {
        &self.samples
    }

    pub fn take_samples(&mut self) -> Vec<i16> {
        core::mem::take(&mut self.samples)
    }

    pub fn into_samples(self) -> Vec<i16> {
        self.samples
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_frames_maps_elapsed_time_to_sample_timebase() {
        assert_eq!(
            target_frames(Duration::from_millis(300), TARGET_SAMPLE_RATE),
            4_800
        );
        assert_eq!(
            target_frames(Duration::from_millis(1_000), TARGET_SAMPLE_RATE),
            16_000
        );
        assert_eq!(
            target_frames(Duration::from_millis(1), TARGET_SAMPLE_RATE),
            16
        );
        assert_eq!(
            target_frames(Duration::from_millis(0), TARGET_SAMPLE_RATE),
            0
        );
        assert_eq!(
            target_frames(Duration::from_nanos(1_234_567), TARGET_SAMPLE_RATE),
            19
        );
        assert_eq!(target_frames(Duration::from_millis(300), 0), 0);
    }

    #[test]
    fn pending_frames_never_underflows_after_timebase_arrives_late() {
        assert_eq!(
            pending_frames(Duration::from_millis(300), 4_000, TARGET_SAMPLE_RATE),
            800
        );
        assert_eq!(
            pending_frames(Duration::from_millis(300), 4_800, TARGET_SAMPLE_RATE),
            0
        );
        assert_eq!(
            pending_frames(Duration::from_millis(300), 4_950, TARGET_SAMPLE_RATE),
            0
        );
    }

    #[test]
    fn frame_buffer_synthesizes_silence_for_timeout_deficit_and_is_idempotent() {
        let mut buffer = FrameBuffer::with_capacity(16);
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&1i16.to_le_bytes());
        bytes.extend_from_slice(&(-1i16).to_le_bytes());
        bytes.extend_from_slice(&32_767i16.to_le_bytes());
        bytes.push(0x7f);

        assert_eq!(buffer.push_pcm16_le_bytes(&bytes), 3);
        assert_eq!(buffer.samples(), &[1, -1, 32_767]);
        assert_eq!(buffer.frame_count(), 3);
        assert_eq!(buffer.synthesized_silence_frames(), 0);

        assert_eq!(buffer.pad_to_frames(4_800), 4_797);
        assert_eq!(buffer.frame_count(), 4_800);
        assert_eq!(buffer.synthesized_silence_frames(), 4_797);
        assert_eq!(buffer.samples()[3], 0);
        assert_eq!(buffer.samples()[4_799], 0);
        assert_eq!(buffer.pad_to_frames(4_800), 0);
        assert_eq!(buffer.frame_count(), 4_800);
        assert_eq!(buffer.synthesized_silence_frames(), 4_797);
    }

    #[test]
    fn frame_buffer_aligns_overshoot_by_truncation_without_drift() {
        let mut buffer = FrameBuffer::new();
        buffer.push_silence(16_100);
        assert_eq!(buffer.align_to_frames(16_000), (0, 100));
        assert_eq!(buffer.frame_count(), 16_000);
        assert_eq!(buffer.truncated_frames(), 100);
        assert_eq!(buffer.synthesized_silence_frames(), 16_100);
        assert_eq!(buffer.truncate_to_frames(16_000), 0);
        assert_eq!(buffer.align_to_frames(16_000), (0, 0));
        assert_eq!(buffer.align_to_frames(16_032), (32, 0));
        assert_eq!(buffer.frame_count(), 16_032);
    }

    #[test]
    fn aligns_a_stalled_loopback_and_mic_pair_to_one_timebase() {
        let mut loopback = FrameBuffer::new();
        let mut mic = FrameBuffer::new();
        mic.push_silence(4_750);
        assert_eq!(
            align_capture_pair(&mut loopback, &mut mic, 4_800),
            ((4_800, 0), (50, 0))
        );
        assert_eq!(loopback.frame_count(), 4_800);
        assert_eq!(mic.frame_count(), 4_800);
        assert_eq!(loopback.synthesized_silence_frames(), 4_800);
        assert_eq!(mic.synthesized_silence_frames(), 4_800);

        let mut loopback_overshoot = FrameBuffer::new();
        let mut mic_overshoot = FrameBuffer::new();
        loopback_overshoot.push_silence(4_810);
        mic_overshoot.push_silence(4_800);
        assert_eq!(
            align_capture_pair(&mut loopback_overshoot, &mut mic_overshoot, 4_800),
            ((0, 10), (0, 0))
        );
        assert_eq!(loopback_overshoot.frame_count(), 4_800);
        assert_eq!(mic_overshoot.frame_count(), 4_800);
    }
}
