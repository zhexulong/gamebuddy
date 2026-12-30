/**
 * Resident-stream Windows PCM16 render mixer (Phase 2 Slice 2 wiring).
 *
 * The reference-repo pattern (pipecat keeps the output device open and streams
 * 20ms frames in; livekit uses a fake/WebRTC stream) requires a render process
 * that opens the device once. `gamebuddy-win-helper.exe voice-playback --mode
 * stream` is that process: it reads [4-byte LE length][PCM16 bytes] frames from
 * stdin, plays them in order, and exits on a zero-length stop frame. This mixer
 * owns the child, feeds frames from `play()`, and sends the stop frame on
 * `stop()` — so 20ms micro-chunks physically stride the device with no
 * per-chunk spawn.
 */
import { spawn } from "node:child_process";

import type { Mixer } from "./gateway.js";
import {
  discoverWindowsNativeHelperExecutable,
  HELPER_EXECUTABLE_NAME,
  parseWindowsPlaybackFailureReason,
  resolveWindowsNativeHelperExecutable,
} from "./windows-native-helper.js";

const PLAYBACK_SUBCOMMAND = "voice-playback";
const MAX_FRAME_BYTES = 1_920_000;
const STARTUP_TIMEOUT_MS = 12_000;

export type StreamingWindowsAudioMixer = Mixer &
  Readonly<{
    readonly device: string;
    readonly failureReason?: string;
    readonly playoutStats?: PlayoutStats;
    probePcm(pcm16: Uint8Array): Promise<void>;
    close(): Promise<void>;
  }>;

export type PlayoutStats = Readonly<{
  frames: number;
  audioMs: number;
  wallMs: number;
  maxGapMs: number;
  gapsOverStepMs: number;
}>;

export async function createStreamingWindowsAudioMixer(
  selection: string,
  spawnStream?: typeof spawn,
): Promise<StreamingWindowsAudioMixer> {
  const device = validateSelection(selection);
  const helperCommand =
    spawnStream === undefined
      ? resolveWindowsNativeHelperExecutable()
      : (discoverWindowsNativeHelperExecutable() ?? HELPER_EXECUTABLE_NAME);
  const spawnChild = spawnStream ?? spawn;
  const child = spawnChild(
    helperCommand,
    [PLAYBACK_SUBCOMMAND, "--mode", "stream", "--device", device],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  let childStderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    childStderr += chunk;
  });
  // The render script prints one final JSON line to stdout with playout
  // statistics (frame-completion gap distribution). Keep its parse result so
  // a live/rehearsal harness can assert stutter objectively without ears.
  let childStdout = "";
  let readySettled = false;
  let resolveReady: (() => void) | undefined;
  let rejectReady: ((error: Error) => void) | undefined;
  const readyPromise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolveReady = resolvePromise;
    rejectReady = rejectPromise;
  });
  readyPromise.catch(() => undefined);
  let playoutStats: PlayoutStats | undefined;
  const captureStats = (): void => {
    if (playoutStats !== undefined) return;
    const line = childStdout
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part.startsWith('{"frames"'));
    if (line === undefined) return;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (
        typeof parsed.frames === "number" &&
        typeof parsed.audioMs === "number" &&
        typeof parsed.wallMs === "number" &&
        typeof parsed.maxGapMs === "number" &&
        typeof parsed.gapsOverStepMs === "number"
      ) {
        playoutStats = {
          frames: parsed.frames,
          audioMs: parsed.audioMs,
          wallMs: parsed.wallMs,
          maxGapMs: parsed.maxGapMs,
          gapsOverStepMs: parsed.gapsOverStepMs,
        };
      }
    } catch {
      /* non-JSON progress noise */
    }
  };
  const isReadyLine = (line: string): boolean => {
    if (!line.startsWith('{"state":"stream_ready"')) return false;
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return parsed.state === "stream_ready" && parsed.mode === "stream";
    } catch {
      return false;
    }
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    childStdout += chunk;
    captureStats();
    if (readySettled) return;
    const line = childStdout
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => isReadyLine(part));
    if (line !== undefined) {
      readySettled = true;
      resolveReady?.();
    }
  });

  let failed: string | undefined;
  let closed = false;
  let pending: Readonly<{ reject(error: Error): void }> | undefined;
  let bytesQueued = 0;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;

  const fail = (reason: string, error?: Error): void => {
    if (failed !== undefined) return;
    failed = reason;
    if (startupTimer !== undefined) clearTimeout(startupTimer);
    const reject = pending?.reject;
    pending = undefined;
    reject?.(error ?? new Error(reason));
    if (!readySettled) {
      readySettled = true;
      rejectReady?.(error ?? new Error(reason));
    }
    try {
      child.stdin.end();
    } catch {
      /* already closed */
    }
  };

  child.once("error", () => fail("windows_stream_spawn_failed"));
  child.once("close", (code) => {
    if (failed !== undefined) return;
    fail(childStderr.length > 0 ? safeReason(childStderr) : `windows_stream_exit_${code ?? -1}`);
  });

  // Startup: wait until the child prints the device-open ready line. The
  // render child owns the device before that frame, so no audio probe is
  // needed and playout stats only cover real played frames.
  startupTimer = setTimeout(() => {
    if (failed === undefined) fail("windows_stream_startup_timeout");
  }, STARTUP_TIMEOUT_MS);
  await readyPromise.catch((error: unknown) => {
    if (startupTimer !== undefined) clearTimeout(startupTimer);
    try {
      child.kill();
    } catch {
      /* already gone */
    }
    throw error;
  });
  if (startupTimer !== undefined) clearTimeout(startupTimer);
  pending = undefined;

      const play = (_jobId: string, _epoch: number, pcm16: Uint8Array): Promise<void> => {
    if (closed) return Promise.reject(new Error("windows_stream_closed"));
    if (failed !== undefined) return Promise.reject(new Error(failed));
    if (pcm16.byteLength === 0 || pcm16.byteLength > MAX_FRAME_BYTES || pcm16.byteLength % 2 !== 0) {
      fail("windows_playback_rejected");
      return Promise.reject(new Error("windows_playback_rejected"));
    }
    bytesQueued += pcm16.byteLength;
    return new Promise<void>((resolvePromise, rejectPromise) => {
      pending = { reject: rejectPromise };
      child.stdin.write(encodeFrame(pcm16), (error) => {
        if (error !== undefined && error !== null) {
          fail("windows_stream_write_failed", error);
          return;
        }
        // Write acceptance only means the frame reached the OS pipe; the
        // render child paces the device from its own queue.
        resolvePromise();
      });
    });
  };

  const stop = (): void => {
    if (closed || failed !== undefined) return;
    closed = true;
    try {
      child.stdin.write(encodeFrame(new Uint8Array(0))); // immediate abort (cancel path)
    } catch {
      /* closing anyway */
    }
  };

  return Object.freeze({
    device,
    get ready() {
      return failed === undefined && !closed;
    },
    get failureReason() {
      return failed;
    },
    get playoutStats() {
      return playoutStats;
    },
    get debugStdout() {
      return childStdout;
    },
    get debugStderr() {
      return childStderr;
    },
    async probePcm(pcm16: Uint8Array) {
      await play("voice_probe", 0, pcm16);
    },
    play,
    stop,
    async close() {
      if (!closed) {
        // Graceful drain: EOF lets the render child play every queued frame,
        // then it prints the complete stats line and exits on its own. stop()
        // (a zero-length frame) is only for immediate aborts.
        closed = true;
        try {
          child.stdin.end();
        } catch {
          /* already ending */
        }
      }
      // Wait for the render child to exit (stats line follows) OR for the
      // stats line itself, whichever lands first. The deadline scales with the
      // audio actually queued: EOF drains the device at real-time pace.
      const drainMs = Math.min(30_000, bytesQueued / 32 + 3_000);
      await new Promise<void>((resolvePromise) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          resolvePromise();
        };
        child.once("close", finish);
        const timer = setTimeout(finish, drainMs);
        timer.unref();
        const poll = (): void => {
          if (settled) return;
          if (playoutStats !== undefined) return finish();
          setTimeout(poll, 25);
        };
        poll();
      }).catch(() => undefined);
      captureStats();
    },
  });
}

function encodeFrame(pcm16: Uint8Array): Uint8Array {
  const frame = new Uint8Array(4 + pcm16.byteLength);
  new DataView(frame.buffer).setUint32(0, pcm16.byteLength, true);
  frame.set(pcm16, 4);
  return frame;
}

function validateSelection(value: string): "default" | `waveout:${number}` {
  if (value === "default" || /^waveout:[0-9]{1,4}$/.test(value)) return value as "default" | `waveout:${number}`;
  throw new Error("invalid_windows_output_device");
}

function safeReason(stderr: string): string {
  return parseWindowsPlaybackFailureReason(stderr) ?? "windows_audio_failed";
}