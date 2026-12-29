import { strict as assert } from "node:assert";
import test from "node:test";

import {
  ACCUMULATOR_MS,
  MAX_ACCUMULATOR_WAIT_MS,
  MAX_CHUNK_LENGTH,
  MAX_TAG_LENGTH,
  StreamingSentenceChunker,
} from "./streaming-chunker.js";

function collect(chunker: StreamingSentenceChunker, deltas: readonly Readonly<{ text: string; atMs: number }>[]) {
  const out: Array<Readonly<{ text: string; complete: boolean }>> = [];
  for (const delta of deltas) out.push(...chunker.push(delta.text, delta.atMs));
  return out;
}

test("StreamingSentenceChunker emits complete sentences immediately on punctuation", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "早上好，伙伴。", atMs: 0 },
    { text: "今天天气不错。", atMs: 1 },
  ]);
  assert.deepEqual(chunks, [
    { text: "早上好，伙伴。", complete: true },
    { text: "今天天气不错。", complete: true },
  ]);
  assert.equal(chunker.bufferedLength, 0);
});

test("StreamingSentenceChunker keeps an unterminated tail until the accumulator threshold", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(collect(chunker, [{ text: "这是一句很长还没有结束的", atMs: 0 }]), []);
  assert.equal(chunker.bufferedLength > 0, true);
  const chunks = collect(chunker, [{ text: "内容在被念出来。", atMs: ACCUMULATOR_MS - 1 }]);
  assert.deepEqual(chunks, [{ text: "这是一句很长还没有结束的内容在被念出来。", complete: true }]);
});

test("StreamingSentenceChunker emits a partial chunk at the accumulator threshold (anti-swallow)", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "没有标点的一句话被", atMs: 0 },
    { text: "蓄水池推进", atMs: ACCUMULATOR_MS },
  ]);
  assert.deepEqual(chunks, [{ text: "没有标点的一句话被蓄水池推进", complete: false }]);
  assert.equal(chunker.bufferedLength, 0);
});

test("StreamingSentenceChunker hard-cuts an unterminated sentence over the length cap", () => {
  const chunker = new StreamingSentenceChunker("en-US");
  const long = "word ".repeat(100); // ~500 chars, no terminator
  const chunks = collect(chunker, [{ text: long, atMs: 0 }]);
  assert.equal(chunks.length >= 2, true);
  for (const chunk of chunks) {
    assert.equal(chunk.text.length <= MAX_CHUNK_LENGTH + 1, true);
    assert.equal(chunk.complete, false);
  }
  // The residual tail (< cap) stays buffered for the next delta or flush;
  // it is never discarded, so playback cannot swallow it.
  assert.equal(chunker.bufferedLength > 0, true);
  assert.equal(chunker.bufferedLength <= MAX_CHUNK_LENGTH, true);
  assert.deepEqual(chunker.flush(), [{ text: "word ".repeat(20).trim(), complete: false }]);
});

test("StreamingSentenceChunker skips symbol noise and fenced code blocks", () => {
  const chunker = new StreamingSentenceChunker("en-US");
  const chunks = collect(chunker, [
    { text: "```\nconst x = 1;\n```\n", atMs: 0 },
    { text: "---\n***\n...\n", atMs: 1 },
    { text: "Hello, world.", atMs: 2 },
  ]);
  assert.deepEqual(chunks, [{ text: "Hello, world.", complete: true }]);
});

test("StreamingSentenceChunker flush returns the pending tail exactly once", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(collect(chunker, [{ text: "还没有说完", atMs: 0 }]), []);
  assert.deepEqual(chunker.flush(), [{ text: "还没有说完", complete: false }]);
  assert.deepEqual(chunker.flush(), []);
});

test("StreamingSentenceChunker reset discards the buffer without emitting", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  collect(chunker, [{ text: "将被丢弃", atMs: 0 }]);
  chunker.reset();
  assert.equal(chunker.bufferedLength, 0);
  assert.deepEqual(chunker.flush(), []);
});

test("StreamingSentenceChunker groups newline-terminated sentences and keeps quotes attached", () => {
  const chunker = new StreamingSentenceChunker("en-US");
  const chunks = collect(chunker, [{ text: "Line one.\nLine two!\n", atMs: 0 }]);
  assert.deepEqual(chunks, [
    { text: "Line one.", complete: true },
    { text: "Line two!", complete: true },
  ]);
});

test("StreamingSentenceChunker strips character-card action beats but keeps dialogue", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  // *...* action beats are stage direction: dropped, dialogue survives.
  const chunks = collect(chunker, [
    { text: "*从屏幕边探出脑袋，尾巴轻轻晃了晃* 唔…今天帮你整理了文件。", atMs: 0 },
  ]);
  assert.deepEqual(chunks, [{ text: "唔…今天帮你整理了文件。", complete: true }]);
});

test("StreamingSentenceChunker keeps **emphasis** but not *beats* across deltas", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  // A beat can split across deltas; emphasis survives as spoken content.
  const chunks = collect(chunker, [
    { text: "*从屏", atMs: 0 },
    { text: "幕边探出脑袋，尾巴轻轻晃了晃* **很重要** 哦！", atMs: 1 },
    { text: " 要听吗？", atMs: 2 },
  ]);
  assert.deepEqual(chunks, [
    { text: "很重要 哦！", complete: true },
    { text: "要听吗？", complete: true },
  ]);
});

test("StreamingSentenceChunker drops a pure action-beat utterance entirely", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "*安静地喝了一口茶*", atMs: 0 },
  ]);
  assert.deepEqual(chunks, []);
  assert.deepEqual(chunker.flush(), []);
});

test("StreamingSentenceChunker strips parenthesised action beats but keeps short MiMo tags", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "（翻出记事本，笔尖轻点）歌词啊……让我想想。", atMs: 0 },
  ]);
  assert.deepEqual(chunks, [{ text: "歌词啊……让我想想。", complete: true }]);
  // Short emotion tags survive for the TTS.
  const tagChunker = new StreamingSentenceChunker("zh-CN");
  const tagChunks = collect(tagChunker, [
    { text: "（轻声）悄悄告诉你，今天风很舒服。", atMs: 0 },
  ]);
  assert.deepEqual(tagChunks, [{ text: "（轻声）悄悄告诉你，今天风很舒服。", complete: true }]);
});

test("StreamingSentenceChunker handles a parenthesised beat split across deltas", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "（翻出记事本，笔尖轻", atMs: 0 },
    { text: "点）好的，这就来。", atMs: 1 },
  ]);
  assert.deepEqual(chunks, [{ text: "好的，这就来。", complete: true }]);
});

test("StreamingSentenceChunker does not cut an unpunctuated token across a 60ms LLM inter-token gap", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(collect(chunker, [{ text: "我", atMs: 0 }, { text: "们", atMs: 60 }]), []);
  assert.deepEqual(collect(chunker, [{ text: "一起", atMs: ACCUMULATOR_MS - 1 }]), []);
  assert.deepEqual(collect(chunker, [{ text: "去", atMs: ACCUMULATOR_MS }]), [{ text: "我们一起去", complete: false }]);
});

test("StreamingSentenceChunker holds short unpunctuated CJK phrases across slow delta pauses", () => {
  const xie = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(
    collect(xie, [
      { text: "歇", atMs: 0 },
      { text: "一会", atMs: 400 },
    ]),
    [],
  );
  assert.equal(xie.bufferedLength, 3);
  assert.deepEqual(collect(xie, [{ text: "吧。", atMs: 500 }]), [{ text: "歇一会吧。", complete: true }]);
  assert.equal(xie.bufferedLength, 0);

  const follow = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(
    collect(follow, [
      { text: "跟", atMs: 0 },
      { text: "着你", atMs: 400 },
    ]),
    [],
  );
  assert.equal(follow.bufferedLength, 3);
  assert.deepEqual(
    collect(follow, [{ text: "一起走", atMs: 800 }]),
    [{ text: "跟着你一起走", complete: false }],
  );
  assert.equal(follow.bufferedLength, 0);
});

test("StreamingSentenceChunker releases a short phrase on a clause delimiter at ACCUMULATOR_MS", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "歇", atMs: 0 },
    { text: "一会，", atMs: 400 },
  ]);
  assert.deepEqual(chunks, [{ text: "歇一会，", complete: false }]);
  assert.equal(chunker.bufferedLength, 0);
});

test("StreamingSentenceChunker flushes a stalled short tail only at the bounded max wait", () => {
  const held = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(
    collect(held, [
      { text: "歇", atMs: 0 },
      { text: "一会", atMs: MAX_ACCUMULATOR_WAIT_MS - 1 },
    ]),
    [],
  );
  assert.deepEqual(
    collect(held, [{ text: "。", atMs: MAX_ACCUMULATOR_WAIT_MS }]),
    [{ text: "歇一会。", complete: true }],
  );

  const stalled = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(
    collect(stalled, [
      { text: "跟", atMs: 0 },
      { text: "着你", atMs: MAX_ACCUMULATOR_WAIT_MS - 100 },
    ]),
    [],
  );
  assert.deepEqual(
    collect(stalled, [{ text: "呀", atMs: MAX_ACCUMULATOR_WAIT_MS }]),
    [{ text: "跟着你呀", complete: false }],
  );
  assert.equal(stalled.bufferedLength, 0);
});

test("StreamingSentenceChunker strips every reasoning frame at any delta boundary", () => {
  const frames = [
    "<think>推理。</think>",
    "<thinking>推理。</thinking>",
    "<thought>推理。</thought>",
    "（思考：推理。）",
    "（内心：推理。）",
    "（脑内：推理。）",
    "【内心：推理。】",
    "(think)",
    "(thinking: 推理。)",
    "(thought: 推理。)",
    "（think）",
    "[think]",
    "[thinking: 推理。]",
  ];
  for (const frame of frames) {
    const input = `早安。${frame}今天有雨。`;
    for (const deltas of [
      [{ text: input, atMs: 0 }],
      [...input].map((text, index) => ({ text, atMs: index })),
    ]) {
      const chunker = new StreamingSentenceChunker("zh-CN");
      const chunks = collect(chunker, deltas);
      assert.deepEqual(
        chunks,
        [{ text: "早安。", complete: true }, { text: "今天有雨。", complete: true }],
        frame,
      );
    }
  }
});

test("StreamingSentenceChunker does not split inside unclosed parens or wipe prefix when * arrives", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "先听我说。（把水壶放下。", atMs: 0 },
    { text: "*轻手轻脚*", atMs: 1 },
    { text: "然后转身）准备好了！", atMs: 2 },
  ]);
  const flushed = chunker.flush();
  const spoken = [...chunks, ...flushed].map((c) => c.text).join("");
  assert.equal(spoken, "先听我说。准备好了！");
});

test("StreamingSentenceChunker flush strips unclosed action beats and stray dangling closers", () => {
  const beatTail = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(collect(beatTail, [{ text: "明天见。*挥手", atMs: 0 }]), [{ text: "明天见。", complete: true }]);
  assert.deepEqual(beatTail.flush(), []);

  const strayCloser = new StreamingSentenceChunker("zh-CN");
  const out = [...collect(strayCloser, [{ text: "日子呢。）", atMs: 0 }]), ...strayCloser.flush()];
  assert.deepEqual(out, [{ text: "日子呢。", complete: true }]);
});

test("StreamingSentenceChunker drops multi-token *action beats* and ```fences``` even on deltas containing no delimiter", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "*", atMs: 0 },
    { text: "侧过头看你一眼，", atMs: 10 },
    { text: "顺手把窗边那点光挡住了", atMs: 20 },
    { text: "*\n```\nconst a = 1;\n", atMs: 30 },
    { text: "console.log(a);\n", atMs: 40 },
    { text: "```\n今天天气不错。", atMs: 50 },
  ]);
  const all = [...chunks, ...chunker.flush()];
  assert.deepEqual(all, [{ text: "今天天气不错。", complete: true }]);
});

test("StreamingSentenceChunker keeps tag-only expressions attached to following dialogue and drops trailing tag-only flush", () => {
  const chunker = new StreamingSentenceChunker("zh-CN");
  const chunks = collect(chunker, [
    { text: "（声音放轻）\n\n", atMs: 0 },
    { text: "你好，今天天气不错。", atMs: 10 },
  ]);
  assert.deepEqual(chunks, [{ text: "（声音放轻）\n\n你好，今天天气不错。", complete: true }]);

  const loneTag = new StreamingSentenceChunker("zh-CN");
  assert.deepEqual(collect(loneTag, [{ text: "（笑）\n", atMs: 0 }]), []);
  assert.deepEqual(loneTag.flush(), []);
});
test("StreamingSentenceChunker can preserve action beats and long parenthesized narration while stripping reasoning", () => {
  const chunker = new StreamingSentenceChunker("zh-CN", { stripActionBeats: false });
  const chunks = collect(chunker, [
    {
      text: "\u003cthinking>推理不能念\u003c/thinking>*她笑着* 你好。（她慢慢走到窗边）今天有雨。",
      atMs: 0,
    },
  ]);
  assert.deepEqual(chunks, [
    { text: "*她笑着* 你好。（她慢慢走到窗边）今天有雨。", complete: true },
  ]);

  const reasoningOnly = new StreamingSentenceChunker("zh-CN", { stripActionBeats: false });
  assert.deepEqual(
    collect(reasoningOnly, [{ text: "（思考：这段不能念出来）你好。", atMs: 0 }]),
    [{ text: "你好。", complete: true }],
  );
});
