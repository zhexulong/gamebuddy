use std::fs;
use std::io;
use std::path::Path;

pub const WAV_HEADER_BYTES: usize = 44;
pub const WAV_FORMAT_PCM: u16 = 1;
pub const WAV_CHANNELS: u16 = 1;
pub const WAV_SAMPLE_RATE: u32 = 16_000;
pub const WAV_BITS_PER_SAMPLE: u16 = 16;
pub const WAV_BLOCK_ALIGN: u16 = WAV_CHANNELS * (WAV_BITS_PER_SAMPLE / 8);
pub const WAV_BYTE_RATE: u32 = WAV_SAMPLE_RATE * (WAV_BLOCK_ALIGN as u32);

pub fn encode_wav_pcm16_mono16k(samples: &[i16]) -> Vec<u8> {
    let data_bytes = samples.len() * 2;
    let riff_size = u32::try_from(36 + data_bytes).expect("wav payload exceeds u32 sz");
    let data_size = u32::try_from(data_bytes).expect("wav data exceeds u32 size");
    let mut bytes = Vec::with_capacity(WAV_HEADER_BYTES + data_bytes);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&riff_size.to_le_bytes());
    bytes.extend_from_slice(b"WAVE");
    bytes.extend_from_slice(b"fmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&WAV_FORMAT_PCM.to_le_bytes());
    bytes.extend_from_slice(&WAV_CHANNELS.to_le_bytes());
    bytes.extend_from_slice(&WAV_SAMPLE_RATE.to_le_bytes());
    bytes.extend_from_slice(&WAV_BYTE_RATE.to_le_bytes());
    bytes.extend_from_slice(&WAV_BLOCK_ALIGN.to_le_bytes());
    bytes.extend_from_slice(&WAV_BITS_PER_SAMPLE.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_size.to_le_bytes());
    for sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    bytes
}

pub fn write_wav_pcm16_mono16k(path: &Path, samples: &[i16]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(path, encode_wav_pcm16_mono16k(samples))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_u16(bytes: &[u8], offset: usize) -> u16 {
        u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
    }

    fn read_u32(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ])
    }

    #[test]
    fn encodes_canonical_16khz_mono_pcm16_header() {
        let samples = vec![0i16; 4_800];
        let wav = encode_wav_pcm16_mono16k(&samples);
        assert_eq!(wav.len(), WAV_HEADER_BYTES + samples.len() * 2);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(read_u32(&wav, 4), (wav.len() - 8) as u32);
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(read_u32(&wav, 16), 16);
        assert_eq!(read_u16(&wav, 20), 1);
        assert_eq!(read_u16(&wav, 22), 1);
        assert_eq!(read_u32(&wav, 24), 16_000);
        assert_eq!(read_u32(&wav, 28), 32_000);
        assert_eq!(read_u16(&wav, 32), 2);
        assert_eq!(read_u16(&wav, 34), 16);
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(read_u32(&wav, 40), (samples.len() * 2) as u32);
        assert_eq!(read_u32(&wav, 40) / 2, 4_800);
    }

    #[test]
    fn round_trips_signed_pcm16_samples_little_endian() {
        let samples = vec![0i16, 1, -1, 32_767, -32_768, 1234, -1234];
        let wav = encode_wav_pcm16_mono16k(&samples);
        assert_eq!(wav.len(), WAV_HEADER_BYTES + samples.len() * 2);
        for (index, expected) in samples.iter().enumerate() {
            let offset = WAV_HEADER_BYTES + index * 2;
            assert_eq!(
                i16::from_le_bytes([wav[offset], wav[offset + 1]]),
                *expected
            );
        }
    }

    #[test]
    fn encodes_empty_and_single_frame_buffers() {
        let empty = encode_wav_pcm16_mono16k(&[]);
        assert_eq!(empty.len(), WAV_HEADER_BYTES);
        assert_eq!(read_u32(&empty, 4), 36);
        assert_eq!(read_u32(&empty, 40), 0);

        let single = encode_wav_pcm16_mono16k(&[-32_768]);
        assert_eq!(single.len(), WAV_HEADER_BYTES + 2);
        assert_eq!(read_u32(&single, 4), 38);
        assert_eq!(read_u32(&single, 40), 2);
        assert_eq!(i16::from_le_bytes([single[44], single[45]]), -32_768);
    }
}
