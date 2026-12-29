import { strict as assert } from "node:assert";
import test from "node:test";

import type { SpeechJob, TtsProvider } from "./gateway.js";
import { int16Samples, maxSampleJump, RecordingMixer, trailingSilenceRatio } from "./unattended-playback.js";
import { DEFAULT_SAMPLE_RATE, synthSinePcm16 } from "./synth-audio.js";
import { ACCUMULATOR_MS } from "./streaming-chunker.js";
import { createStreamingSpeechPipeline } from "./streaming-pipeline.js";

const MICRO_CHUNK_BYTES = ((DEFAULT_SAMPLE_RATE * 20) / 1_000) * 2; // 640 bytes at 16kHz

function synthTts(textDurationMsPerChar = 80): TtsProvider {
  return {
    providerId: "synth-tts",
    modelRevision: "synth-v1",
    ready: true,
    async *synthesize(job: SpeechJob, signal: AbortSignal) {
      if (signal.aborted) return;
      const durationMs = Math.max(120, job.text.length * textDurationMsPerChar);
      const burst = synthSinePcm16(durationMs / 1_000);
      // Fragment the utterance so the worker synthesizes progressively and the
      // pipeline can pump while later fragments are still being produced.
      for (let offset = 0; offset < burst.byteLength; offset += MICRO_CHUNK_BYTES) {
        if (signal.aborted) return;
        yield burst.subarray(offset, offset + MICRO_CHUNK_BYTES);
      }
    },
  };
}

test("unattended: sentences stream through TTS into bounded micro-chunks under parallel pre-synthesis", async () => {
  const mixer = new RecordingMixer();
  const pipeline = await createStreamingSpeechPipeline({ tts: synthTts(), mixer });
  try {
    await pipeline.pushText("早上好，伙伴。今天天气不错！你准备好了吗？");
    await pipeline.flush();
    await pipeline.pumpToIdle();
    assert.ok(mixer.plays.length >= 3, `expected several micro-chunks, got ${mixer.plays.length}`);
    for (const play of mixer.plays) {
      assert.ok(play.pcm16.byteLength % 2 === 0);
      assert.ok(play.pcm16.byteLength <= MICRO_CHUNK_BYTES, "no chunk may exceed the 20ms micro-chunk cap");
      assert.equal(play.seq, mixer.plays.indexOf(play), "plays must issue in FIFO order");
    }
  } finally {
    await pipeline.close();
  }
});

test("unattended: cancel mid-utterance fades then pads 10ms silence with no pop", async () => {
  const mixer = new RecordingMixer();
  const pipeline = await createStreamingSpeechPipeline({ tts: synthTts(120), mixer });
  try {
    await pipeline.pushText("这是一段足够长的文本，用来在播放中途打断。还有更多的内容持续到来。");
    await pipeline.flush();
    // The worker synthesizes progressively; let only a few micro-chunks reach
    // the mixer before cancelling mid-stream.
    for (let index = 0; index < 2 && pipeline.pump(); index += 1) {
      /* play only the first chunks */
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
    await pipeline.cancelSpeech();
    await pipeline.pumpToIdle();
    const all = mixer.pcm;
    const tailBytes = (DEFAULT_SAMPLE_RATE / 1_000) * 2 * 20;
    const tail = all.subarray(Math.max(0, all.byteLength - tailBytes));
    // Final 10ms must be near-silent (raised-cosine fade + silence pad).
    assert.ok(
      trailingSilenceRatio(tail, 0.01, 64) >= 0.99,
      `tail not silent: ${trailingSilenceRatio(tail, 0.01, 64)}`,
    );
    // No pop: largest jump stays far below full-scale.
    assert.ok(maxSampleJump(tail) <= 4_000, `pop detected: max jump ${maxSampleJump(tail)}`);
  } finally {
    await pipeline.close();
  }
});

test("unattended: sounded portion before cancel matches the synth source exactly", async () => {
  const mixer = new RecordingMixer();
  const tts: TtsProvider = {
    providerId: "synth-tts",
    modelRevision: "synth-v1",
    ready: true,
    async *synthesize(job, signal) {
      if (signal.aborted) return;
      const source = synthSinePcm16(0.3, { frequencyHz: 220 });
      for (let offset = 0; offset < source.byteLength; offset += MICRO_CHUNK_BYTES) {
        if (signal.aborted) return;
        yield source.subarray(offset, offset + MICRO_CHUNK_BYTES);
      }
    },
  };
  const pipeline = await createStreamingSpeechPipeline({ tts, mixer });
  try {
    await pipeline.pushText("确定声源。");
    await pipeline.flush();
    await pipeline.pumpToIdle();
    const merged = mixer.pcm;
    const expected = synthSinePcm16(0.3, { frequencyHz: 220 });
    assert.ok(merged.byteLength <= expected.byteLength + MICRO_CHUNK_BYTES * 2);
    const played = merged.subarray(0, expected.byteLength);
    const tolerance = 2; // rounding
    for (let index = 0; index < played.byteLength; index += 2) {
      const left = int16Samples(played)[index / 2]!;
      const right = int16Samples(expected)[index / 2]!;
      assert.ok(Math.abs(left - right) <= tolerance, `sample ${index / 2} drifted`);
    }
    assert.equal(maxSampleJump(merged), maxSampleJump(expected));
  } finally {
    await pipeline.close();
  }
});

test("unattended: long text without punctuation still emits (anti-swallow accumulator)", async () => {
  const mixer = new RecordingMixer();
  const pipeline = await createStreamingSpeechPipeline({ tts: synthTts(60), mixer });
  try {
    // Virtual clock: advance past ACCUMULATOR_MS so the accumulator promotes
    // an unterminated tail into a partial sentence.
    await pipeline.pushText("没有标点的一句话第一段", 0);
    await pipeline.pushText("第二段内容", ACCUMULATOR_MS + 10);
    await pipeline.pushText("第三段内容", (ACCUMULATOR_MS + 10) * 2);
    await pipeline.flush();
    await pipeline.pumpToIdle();
    assert.ok(mixer.plays.length > 0, "accumulator must emit partial sentences rather than swallow text");
  } finally {
    await pipeline.close();
  }
});

test("unattended: pipeline is voice-local; closed pipeline never emits", async () => {
  const mixer = new RecordingMixer();
  const pipeline = await createStreamingSpeechPipeline({ tts: synthTts(80), mixer });
  await pipeline.pushText("你好。");
  await pipeline.flush();
  await pipeline.pumpToIdle();
  await pipeline.close();
  const playsAtClose = mixer.plays.length;
  await pipeline.pushText("关闭后不再播放。");
  await pipeline.flush();
  await pipeline.pumpToIdle();
  assert.equal(mixer.plays.length, playsAtClose, "closed pipeline must not emit audio");
});

test("unattended: pumpToIdle waits for background synthesis to finish", async () => {
  const mixer = new RecordingMixer();
  const pipeline = await createStreamingSpeechPipeline({ tts: synthTts(40), mixer });
  try {
    await pipeline.pushText("第一句。第二句。第三句。");
    await pipeline.flush();
    // Immediately after push, synthesis is still in flight; pumpToIdle must
    // keep pumping until every sentence is voiced.
    await pipeline.pumpToIdle();
    assert.equal(mixer.plays.length > 0, true);
    assert.equal(pipeline.pendingWork, false, "no work may remain after pumpToIdle");
  } finally {
    await pipeline.close();
  }
});

test("unattended: sentence N+1 starts synthesizing while sentence N is still pending, with identical FIFO playout order", async () => {
  const mixer = new RecordingMixer();
  const starts: string[] = [];
  let active = 0;
  let maxActive = 0;
  let firstCall = true;
  let releaseFirst!: () => void;
  let released = false;
  const firstGate = new Promise<void>((resolvePromise) => {
    releaseFirst = () => {
      released = true;
      resolvePromise();
    };
  });
  const tts: TtsProvider = {
    providerId: "overlap-tts",
    modelRevision: "overlap-v1",
    ready: true,
    async *synthesize(job, signal) {
      starts.push(job.text);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (firstCall) {
          firstCall = false;
          yield new Uint8Array(MICRO_CHUNK_BYTES).fill(1);
          await firstGate;
          if (signal.aborted) return;
          yield new Uint8Array(MICRO_CHUNK_BYTES).fill(2);
          return;
        }
        yield new Uint8Array(MICRO_CHUNK_BYTES).fill(3);
        yield new Uint8Array(MICRO_CHUNK_BYTES).fill(4);
      } finally {
        active -= 1;
      }
    },
  };
  const pipeline = await createStreamingSpeechPipeline({ tts, mixer });
  try {
    await pipeline.pushText("第一句。第二句。");
    await pipeline.flush();
    const deadline = Date.now() + 1_500;
    while (starts.length < 2 && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1));
    }
    assert.deepEqual(starts, ["第一句。", "第二句。"], "second sentence must begin synthesizing before the first resolves");
    assert.equal(maxActive, 2, "exactly two TTS calls may be in flight (concurrency=2)");
    assert.equal(released, false, "sentence N is still blocked when N+1 has started");
    releaseFirst();
    await pipeline.pumpToIdle();
    const expected = new Uint8Array(MICRO_CHUNK_BYTES * 4);
    for (let chunk = 0; chunk < 4; chunk += 1) {
      expected.fill(chunk + 1, chunk * MICRO_CHUNK_BYTES, (chunk + 1) * MICRO_CHUNK_BYTES);
    }
    assert.deepEqual([...mixer.pcm], [...expected], "ordered buffer must preserve exact sentence FIFO PCM order");
  } finally {
    if (!released) releaseFirst();
    await pipeline.close();
  }
});
