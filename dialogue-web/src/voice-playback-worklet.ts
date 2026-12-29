import {
  VOICE_PLAYBACK_FRAME_MAGIC,
  VOICE_PLAYBACK_MAX_QUEUED_BYTES,
  VOICE_PLAYBACK_SAMPLE_RATE,
  VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME,
  decodePcm16LeToFloat32,
  decodeVoicePlaybackFrame,
  type VoicePlaybackFrameRejection,
  type VoicePlaybackTerminalStatus,
} from "./voice-playback-protocol";

export { VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME };
export const VOICE_PLAYBACK_RING_CAPACITY_FRAMES = VOICE_PLAYBACK_SAMPLE_RATE * 2;

declare class AudioWorkletProcessor {
  readonly port: {
    postMessage(message: unknown, transfer?: readonly Transferable[]): void;
    onmessage: ((event: { data: unknown }) => void) | null;
  };
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare const sampleRate: number;

export type VoicePlaybackWorkletRenderResult = Readonly<{
  rendered: number;
  terminalStatus?: VoicePlaybackTerminalStatus;
}>;

export type VoicePlaybackWorkletEnqueueResult =
  | Readonly<{ ok: true; frames: number; terminalStatus?: VoicePlaybackTerminalStatus }>
  | Readonly<{ ok: false; reason: VoicePlaybackFrameRejection }>;

class BoundedFloat32Ring {
  readonly #data: Float32Array;
  #read = 0;
  #write = 0;
  #size = 0;

  constructor(capacityFrames: number) {
    this.#data = new Float32Array(capacityFrames);
  }

  get capacity(): number {
    return this.#data.length;
  }

  get size(): number {
    return this.#size;
  }

  shift(): number | undefined {
    if (this.#size === 0) return undefined;
    const value = this.#data[this.#read]!;
    this.#read = (this.#read + 1) % this.#data.length;
    this.#size -= 1;
    return value;
  }

  clear(): void {
    this.#read = 0;
    this.#write = 0;
    this.#size = 0;
  }

  push(samples: Float32Array): number {
    if (samples.length === 0) return 0;
    let dropped = 0;
    let offset = 0;
    if (samples.length > this.#data.length) {
      dropped += this.#size + (samples.length - this.#data.length);
      offset = samples.length - this.#data.length;
      this.clear();
    }
    while (this.#size + (samples.length - offset) > this.#data.length) {
      if (this.shift() === undefined) break;
      dropped += 1;
    }
    for (let index = offset; index < samples.length; index += 1) {
      this.#data[this.#write] = samples[index]!;
      this.#write = (this.#write + 1) % this.#data.length;
      this.#size += 1;
    }
    return dropped;
  }
}

export class VoicePlaybackWorkletCore {
  readonly #ring: BoundedFloat32Ring;
  readonly #outputSampleRate: number;
  readonly #sourceSampleRate: number;
  #framesRendered = 0;
  #droppedFrames = 0;
  #ending = false;
  #ended = false;
  #cancelled = false;
  #currentSample: number | undefined;
  #phase = 0;

  constructor(
    options: Readonly<{
      capacityFrames?: number;
      outputSampleRate?: number;
      sourceSampleRate?: number;
    }> = {},
  ) {
    const capacityFrames = options.capacityFrames ?? VOICE_PLAYBACK_RING_CAPACITY_FRAMES;
    if (!Number.isSafeInteger(capacityFrames) || capacityFrames < 1) {
      throw new Error("voice_playback_worklet_capacity_invalid");
    }
    const outputSampleRate = options.outputSampleRate ?? VOICE_PLAYBACK_SAMPLE_RATE;
    if (!Number.isFinite(outputSampleRate) || outputSampleRate <= 0) {
      throw new Error("voice_playback_worklet_sample_rate_invalid");
    }
    const sourceSampleRate = options.sourceSampleRate ?? VOICE_PLAYBACK_SAMPLE_RATE;
    if (!Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
      throw new Error("voice_playback_worklet_sample_rate_invalid");
    }
    this.#ring = new BoundedFloat32Ring(capacityFrames);
    this.#outputSampleRate = outputSampleRate;
    this.#sourceSampleRate = sourceSampleRate;
  }

  get framesRendered(): number {
    return this.#framesRendered;
  }

  get queuedFrames(): number {
    return this.#ring.size;
  }

  get droppedFrames(): number {
    return this.#droppedFrames;
  }

  get isEnding(): boolean {
    return this.#ending;
  }

  get isEnded(): boolean {
    return this.#ended;
  }

  get isCancelled(): boolean {
    return this.#cancelled;
  }

  enqueueFloat32(samples: Float32Array): number {
    if (this.#ended || this.#cancelled) return 0;
    const dropped = this.#ring.push(samples);
    this.#droppedFrames += dropped;
    return dropped;
  }

  enqueuePcm16Le(bytes: Uint8Array): number {
    return this.enqueueFloat32(decodePcm16LeToFloat32(bytes));
  }

  enqueueGpbpBytes(bytes: Uint8Array): VoicePlaybackWorkletEnqueueResult {
    let offset = 0;
    let frames = 0;
    while (offset < bytes.length) {
      const remaining = bytes.length - offset;
      if (remaining < 23) return Object.freeze({ ok: false, reason: "frame_too_short" });
      const base = offset;
      const magic = String.fromCharCode(bytes[base]!, bytes[base + 1]!, bytes[base + 2]!, bytes[base + 3]!);
      if (magic !== VOICE_PLAYBACK_FRAME_MAGIC) return Object.freeze({ ok: false, reason: "magic_mismatch" });
      const speechJobIdLength = bytes[base + 22]!;
      if (speechJobIdLength < 1 || speechJobIdLength > 128) {
        return Object.freeze({ ok: false, reason: "speech_job_id_invalid" });
      }
      const headerBytes = 27 + speechJobIdLength;
      if (remaining < headerBytes) return Object.freeze({ ok: false, reason: "frame_too_short" });
      const view = new DataView(bytes.buffer, bytes.byteOffset + base, remaining);
      const payloadLength = view.getUint32(23 + speechJobIdLength, false);
      if (payloadLength > VOICE_PLAYBACK_MAX_QUEUED_BYTES) {
        return Object.freeze({ ok: false, reason: "payload_length_mismatch" });
      }
      const totalLength = headerBytes + payloadLength;
      if (remaining < totalLength) return Object.freeze({ ok: false, reason: "frame_too_short" });
      const decoded = decodeVoicePlaybackFrame(bytes.subarray(base, base + totalLength));
      if (!decoded.ok) return Object.freeze({ ok: false, reason: decoded.reason });
      if (decoded.frame.frameType === "data") {
        this.enqueuePcm16Le(decoded.frame.payload);
        frames += 1;
      } else if (decoded.frame.frameType === "cancel") {
        this.cancel();
        return Object.freeze({ ok: true, frames, terminalStatus: "cancelled" });
      } else {
        this.markEnding();
        return Object.freeze({ ok: true, frames });
      }
      offset += totalLength;
    }
    return Object.freeze({ ok: true, frames });
  }

  markEnding(): void {
    if (this.#ended || this.#cancelled) return;
    this.#ending = true;
  }

  cancel(): Readonly<{ terminalStatus: "cancelled"; framesRendered: number }> {
    this.#ring.clear();
    this.#currentSample = undefined;
    this.#phase = 0;
    this.#ending = false;
    this.#cancelled = true;
    this.#ended = true;
    return Object.freeze({ terminalStatus: "cancelled", framesRendered: this.#framesRendered });
  }

  reset(): void {
    this.#ring.clear();
    this.#currentSample = undefined;
    this.#phase = 0;
    this.#framesRendered = 0;
    this.#droppedFrames = 0;
    this.#ending = false;
    this.#ended = false;
    this.#cancelled = false;
  }

  render(output: Float32Array): VoicePlaybackWorkletRenderResult {
    output.fill(0);
    if (this.#ended) return Object.freeze({ rendered: 0 });
    let rendered = 0;
    if (this.#outputSampleRate === this.#sourceSampleRate) {
      const count = Math.min(output.length, this.#ring.size);
      for (let index = 0; index < count; index += 1) {
        output[index] = this.#ring.shift()!;
      }
      rendered = count;
      this.#framesRendered += count;
    } else {
      const step = this.#sourceSampleRate / this.#outputSampleRate;
      for (let index = 0; index < output.length; index += 1) {
        if (this.#currentSample === undefined) {
          const next = this.#ring.shift();
          if (next === undefined) break;
          this.#currentSample = next;
          this.#framesRendered += 1;
        }
        output[index] = this.#currentSample;
        rendered += 1;
        this.#phase += step;
        while (this.#phase >= 1) {
          this.#phase -= 1;
          const next = this.#ring.shift();
          if (next === undefined) {
            this.#currentSample = undefined;
            break;
          }
          this.#currentSample = next;
          this.#framesRendered += 1;
        }
      }
    }
    if (this.#ending && this.#ring.size === 0 && this.#currentSample === undefined && !this.#ended) {
      this.#ended = true;
      return Object.freeze({ rendered, terminalStatus: "completed" });
    }
    return Object.freeze({ rendered });
  }
}

function toBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return undefined;
}

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function") {
  class GameBuddyVoicePlaybackProcessor extends AudioWorkletProcessor {
    readonly #core: VoicePlaybackWorkletCore;
    #progressCounter = 0;

    constructor() {
      super();
      this.#core = new VoicePlaybackWorkletCore({ outputSampleRate: sampleRate });
      this.port.onmessage = (event) => {
        this.#handleMessage(event.data);
      };
    }

    #postProgress(requestId?: number): void {
      this.port.postMessage({
        type: "progress",
        ...(requestId === undefined ? {} : { requestId }),
        framesRendered: this.#core.framesRendered,
        queuedFrames: this.#core.queuedFrames,
        droppedFrames: this.#core.droppedFrames,
        isEnding: this.#core.isEnding,
        isEnded: this.#core.isEnded,
        isCancelled: this.#core.isCancelled,
      });
    }

    #handleMessage(data: unknown): void {
      if (typeof data !== "object" || data === null) return;
      const message = data as Record<string, unknown>;
      const type = message.type;
      if (type === "pcm") {
        const samples = message.samples;
        if (samples instanceof Float32Array) this.#core.enqueueFloat32(samples);
        else if (samples instanceof ArrayBuffer) this.#core.enqueueFloat32(new Float32Array(samples));
        return;
      }
      if (type === "pcm16") {
        const bytes = toBytes(message.bytes);
        if (bytes !== undefined) this.#core.enqueuePcm16Le(bytes);
        return;
      }
      if (type === "gbpb") {
        const bytes = toBytes(message.buffer);
        if (bytes === undefined) return;
        const result = this.#core.enqueueGpbpBytes(bytes);
        if (!result.ok) {
          this.port.postMessage({ type: "error", reason: result.reason });
          return;
        }
        if (result.terminalStatus !== undefined) {
          this.port.postMessage({
            type: "terminal",
            terminalStatus: result.terminalStatus,
            framesRendered: this.#core.framesRendered,
          });
        }
        return;
      }
      if (type === "end") {
        this.#core.markEnding();
        return;
      }
      if (type === "cancel") {
        const result = this.#core.cancel();
        this.port.postMessage({
          type: "terminal",
          terminalStatus: result.terminalStatus,
          framesRendered: result.framesRendered,
        });
        return;
      }
      if (type === "reset") {
        this.#core.reset();
        this.#postProgress();
        return;
      }
      if (type === "query") {
        const requestId = typeof message.requestId === "number" ? message.requestId : undefined;
        this.#postProgress(requestId);
      }
    }

    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const output = outputs[0]?.[0];
      let terminalStatus: VoicePlaybackTerminalStatus | undefined;
      if (output !== undefined) {
        const result = this.#core.render(output);
        terminalStatus = result.terminalStatus;
      } else {
        const scratch = new Float32Array(128);
        terminalStatus = this.#core.render(scratch).terminalStatus;
      }
      if (terminalStatus !== undefined) {
        this.port.postMessage({
          type: "terminal",
          terminalStatus,
          framesRendered: this.#core.framesRendered,
        });
        this.#progressCounter = 0;
        return true;
      }
      this.#progressCounter += 1;
      if (this.#progressCounter >= 16) {
        this.#progressCounter = 0;
        this.#postProgress();
      }
      return true;
    }
  }
  registerProcessor(VOICE_PLAYBACK_WORKLET_PROCESSOR_NAME, GameBuddyVoicePlaybackProcessor);
}
