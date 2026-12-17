import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFollowUpMessages,
  buildSparseMomentMessages,
  makeOpenAiVisionCompleter,
  parseProbeArgs,
  runSparseKeyframeProbe,
  SPARSE_KEYFRAME_MOMENTS,
  SPARSE_KEYFRAME_SYSTEM_PROMPT,
  SPARSE_KEYFRAME_TRIGGERS,
} from "./sparse-keyframe-image-probe.mjs";

const IMAGE = "data:image/png;base64,AAAA";
const MOMENT = Object.freeze({
  id: "probe_moment",
  trigger: "idle_scenery",
  imageId: "frame",
  context: "午后，玩家站在旁边。",
});

function containsImage(messages) {
  return JSON.stringify(messages).includes("data:image");
}

function imagePartCount(messages) {
  return messages.flatMap((message) =>
    Array.isArray(message.content) ? message.content.filter((part) => part.type === "image_url") : [],
  ).length;
}

test("sparse keyframe moments use the closed trigger set and unique ids", () => {
  assert.deepEqual(SPARSE_KEYFRAME_TRIGGERS, ["idle_scenery", "player_initiation", "new_scene", "player_talk"]);
  const ids = new Set();
  for (const moment of SPARSE_KEYFRAME_MOMENTS) {
    assert.ok(SPARSE_KEYFRAME_TRIGGERS.includes(moment.trigger), `${moment.id}: trigger must be sparse`);
    assert.equal(ids.has(moment.id), false, `${moment.id}: duplicate id`);
    ids.add(moment.id);
  }
  assert.throws(
    () => buildSparseMomentMessages({ ...MOMENT, trigger: "hourly_progress" }, null),
    /sparse_keyframe_trigger_unknown:hourly_progress/u,
  );
});

test("control is text-only, treatment carries exactly one image, follow-up carries none", () => {
  const control = buildSparseMomentMessages(MOMENT, null);
  assert.equal(containsImage(control), false);
  assert.equal(typeof control[1].content, "string");

  const treatment = buildSparseMomentMessages(MOMENT, IMAGE);
  assert.equal(imagePartCount(treatment), 1);
  assert.equal(treatment[1].content[1].image_url.url, IMAGE);
  assert.equal(treatment[0].content, SPARSE_KEYFRAME_SYSTEM_PROMPT);

  const followUp = buildFollowUpMessages(MOMENT, "风里有草的味道。[动作: 看向远处]");
  assert.equal(containsImage(followUp), false);
  assert.equal(followUp[2].content, "风里有草的味道。[动作: 看向远处]");
});

test("runSparseKeyframeProbe sends images only on treatment calls and keeps them out of history", async () => {
  const calls = [];
  const complete = async ({ messages, model, maxTokens }) => {
    calls.push({ messages, model, maxTokens });
    const hasImage = containsImage(messages);
    const isFollowUp = messages.some((message) => message.role === "assistant");
    const text = hasImage
      ? "阳光落在木屋前。[动作: 望向栅栏]"
      : isFollowUp
        ? "我还记得门口的木栅栏。"
        : "今天应该挺安静。";
    return { text, usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } };
  };
  const moments = [
    ...SPARSE_KEYFRAME_MOMENTS.slice(0, 2),
    { ...MOMENT, id: "home_arrive", trigger: "new_scene", imageId: "frame" },
  ];
  const report = await runSparseKeyframeProbe({
    moments,
    imageDataUrls: { "farm-exterior": IMAGE, "farmhouse-interior": IMAGE, frame: IMAGE },
    imageMetadata: { frame: { bytes: 2, sha256: "abc", mime: "image/png" } },
    complete,
    model: "vision-test",
  });
  assert.equal(report.moments.length, moments.length);
  assert.equal(calls.length, moments.length * 3);
  assert.equal(report.totals.calls, calls.length);
  assert.equal(report.totals.treatmentMicroActions, moments.length);
  assert.equal(report.totals.controlMicroActions, 0);
  assert.equal(report.totals.totalTokens, calls.length * 10);
  for (const [index, call] of calls.entries()) {
    const callKind = index % 3;
    assert.equal(containsImage(call.messages), callKind === 1, `call ${index}: only treatment carries the image`);
    if (callKind === 1) assert.equal(imagePartCount(call.messages), 1);
  }
  for (const row of report.moments) {
    assert.equal(row.persistedHistory.containsImage, false);
    assert.equal(row.persistedHistory.chars > 0, true);
  }
  assert.deepEqual(report.moments[2].image, { bytes: 2, sha256: "abc", mime: "image/png" });
});

test("runSparseKeyframeProbe refuses missing images, duplicate ids and empty moments", async () => {
  const complete = async () => ({ text: "ok", usage: null });
  await assert.rejects(
    () => runSparseKeyframeProbe({ moments: [], imageDataUrls: {}, complete, model: "m" }),
    /sparse_keyframe_moments_empty/u,
  );
  await assert.rejects(
    () => runSparseKeyframeProbe({ moments: [MOMENT], imageDataUrls: {}, complete, model: "m" }),
    /sparse_keyframe_image_missing:frame/u,
  );
  await assert.rejects(
    () => runSparseKeyframeProbe({ moments: [MOMENT, MOMENT], imageDataUrls: { frame: IMAGE }, complete, model: "m" }),
    /sparse_keyframe_moment_duplicate:probe_moment/u,
  );
  await assert.rejects(
    () =>
      runSparseKeyframeProbe({ moments: [MOMENT], imageDataUrls: { frame: "not-a-data-url" }, complete, model: "m" }),
    /sparse_keyframe_image_data_invalid:frame/u,
  );
});

test("the OpenAI vision completer sends the image content and parses text, usage and array content", async () => {
  const requests = [];
  const responses = [
    {
      choices: [{ message: { content: "text reply" } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    },
    {
      choices: [{ message: { content: [{ type: "text", text: "array reply" }] } }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  ];
  const complete = makeOpenAiVisionCompleter({
    baseUrl: "https://provider.test/v1",
    apiKey: "test-key",
    headers: { "x-provider-header": "yes" },
    fetchImpl: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      return { ok: true, json: async () => responses.shift() };
    },
  });
  const first = await complete({
    messages: buildSparseMomentMessages(MOMENT, IMAGE),
    model: "vision-model",
    maxTokens: 42,
  });
  assert.equal(first.text, "text reply");
  assert.deepEqual(first.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
  const second = await complete({
    messages: buildSparseMomentMessages(MOMENT, null),
    model: "vision-model",
    maxTokens: 17,
  });
  assert.equal(second.text, "array reply");
  assert.equal(requests[0].url, "https://provider.test/v1/chat/completions");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.authorization, "Bearer test-key");
  assert.equal(requests[0].init.headers["x-provider-header"], "yes");
  assert.equal(requests[0].body.model, "vision-model");
  assert.equal(requests[0].body.max_tokens, 42);
  assert.equal(imagePartCount(requests[0].body.messages), 1);
  assert.equal(imagePartCount(requests[1].body.messages), 0);
});

test("parseProbeArgs requires values and defaults the committed keyframe fixtures", () => {
  assert.equal(parseProbeArgs([]).model, null, "the runtime profile's own model is the default, not a hard-coded one");
  const defaults = parseProbeArgs(["--model", "vision-model", "--out", ".tmp/report.json"]);
  assert.equal(defaults.model, "vision-model");
  assert.equal(defaults.out, ".tmp/report.json");
  assert.match(defaults.exterior, /keyframes[\\/]farm-exterior\.jpg$/u);
  assert.match(defaults.interior, /keyframes[\\/]farmhouse-interior\.jpg$/u);
  assert.equal(defaults.maxTokens, 180);
  assert.throws(() => parseProbeArgs(["--model"]), /sparse_keyframe_argument_value_missing:--model/u);
  assert.throws(() => parseProbeArgs(["model"]), /sparse_keyframe_unexpected_argument:model/u);
});
