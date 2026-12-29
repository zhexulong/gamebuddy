mod wasapi;

use std::path::PathBuf;
use std::process::ExitCode;

use serde::Serialize;

const SCHEMA: &str = "gamebuddy-wasapi-loopback/v1";
const TARGET_SAMPLE_RATE: u32 = 16_000;
const TARGET_CHANNELS: u16 = 1;
const MAX_DURATION_MS: u64 = 600_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeOutput {
    schema: &'static str,
    ok: bool,
    render_endpoint_id: String,
    mic_endpoint_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordOutput {
    schema: &'static str,
    ok: bool,
    sample_rate: u32,
    channels: u16,
    loopback_frames: u64,
    mic_frames: u64,
    silent_packets: u64,
    elapsed_ms: u64,
}

#[derive(Serialize)]
struct ErrorOutput<'a> {
    schema: &'static str,
    ok: bool,
    error: &'a str,
}

enum Command {
    Probe,
    Record {
        duration_ms: u64,
        loopback_wav: PathBuf,
        mic_wav: PathBuf,
    },
}

fn parse_args(args: &[String]) -> Result<Command, &'static str> {
    let mut mode: Option<&str> = None;
    let mut duration_ms: Option<u64> = None;
    let mut loopback_wav: Option<PathBuf> = None;
    let mut mic_wav: Option<PathBuf> = None;
    let mut index = 0;
    while index < args.len() {
        let argument = args[index].as_str();
        match argument {
            "--mode" => {
                index += 1;
                let value = args.get(index).ok_or("missing_mode")?;
                mode = Some(value.as_str());
            }
            "--duration-ms" => {
                index += 1;
                let value = args.get(index).ok_or("missing_duration_ms")?;
                let parsed = value.parse::<u64>().map_err(|_| "invalid_duration_ms")?;
                duration_ms = Some(parsed);
            }
            "--loopback-wav" => {
                index += 1;
                let value = args.get(index).ok_or("missing_loopback_wav")?;
                loopback_wav = Some(PathBuf::from(value));
            }
            "--mic-wav" => {
                index += 1;
                let value = args.get(index).ok_or("missing_mic_wav")?;
                mic_wav = Some(PathBuf::from(value));
            }
            _ => return Err("unknown_argument"),
        }
        index += 1;
    }
    match mode {
        Some("probe") => {
            if duration_ms.is_some() || loopback_wav.is_some() || mic_wav.is_some() {
                Err("unexpected_record_argument")
            } else {
                Ok(Command::Probe)
            }
        }
        Some("record") => {
            let duration_ms = duration_ms.ok_or("missing_duration_ms")?;
            if duration_ms == 0 || duration_ms > MAX_DURATION_MS {
                return Err("invalid_duration_ms");
            }
            let loopback_wav = loopback_wav.ok_or("missing_loopback_wav")?;
            let mic_wav = mic_wav.ok_or("missing_mic_wav")?;
            Ok(Command::Record {
                duration_ms,
                loopback_wav,
                mic_wav,
            })
        }
        Some(_) => Err("invalid_mode"),
        None => Err("missing_mode"),
    }
}

fn print_json<T: Serialize>(value: &T) {
    match serde_json::to_string(value) {
        Ok(serialized) => println!("{serialized}"),
        Err(_) => {
            println!("{{\"schema\":\"{SCHEMA}\",\"ok\":false,\"error\":\"json_serialize_failed\"}}")
        }
    }
}

fn fail(error: &'static str, exit_code: u8) -> ExitCode {
    print_json(&ErrorOutput {
        schema: SCHEMA,
        ok: false,
        error,
    });
    ExitCode::from(exit_code)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match parse_args(&args) {
        Ok(command) => command,
        Err(error) => return fail(error, 2),
    };
    match command {
        Command::Probe => match wasapi::probe() {
            Ok((render_endpoint_id, mic_endpoint_id)) => {
                print_json(&ProbeOutput {
                    schema: SCHEMA,
                    ok: true,
                    render_endpoint_id,
                    mic_endpoint_id,
                });
                ExitCode::SUCCESS
            }
            Err(error) => fail(error, 1),
        },
        Command::Record {
            duration_ms,
            loopback_wav,
            mic_wav,
        } => match wasapi::record(duration_ms, &loopback_wav, &mic_wav) {
            Ok(summary) => {
                print_json(&RecordOutput {
                    schema: SCHEMA,
                    ok: true,
                    sample_rate: TARGET_SAMPLE_RATE,
                    channels: TARGET_CHANNELS,
                    loopback_frames: summary.loopback_frames,
                    mic_frames: summary.mic_frames,
                    silent_packets: summary.silent_packets,
                    elapsed_ms: summary.elapsed_ms,
                });
                ExitCode::SUCCESS
            }
            Err(error) => fail(error, 1),
        },
    }
}
