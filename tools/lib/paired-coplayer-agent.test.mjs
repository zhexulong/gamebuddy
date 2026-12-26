import assert from "node:assert/strict";
import test from "node:test";
import {
  COPLAYER_MIN_COOLDOWN_MS,
  COPLAYER_NAME,
  createPairedCoPlayerAgent,
  parseCoPlayerMode,
  readConfiguredCoPlayerModel,
  sanitizeCoPlayerLine,
} from "./paired-coplayer-agent.mjs";

test("parseCoPlayerMode defaults to script and rejects unknown modes", () => {
  assert.equal(COPLAYER_NAME, "葡萄");
  assert.equal(parseCoPlayerMode(null), "script");
  assert.equal(parseCoPlayerMode(""), "script");
  assert.equal(parseCoPlayerMode("AGENT"), "agent");
  assert.throws(() => parseCoPlayerMode("bot"), /invalid_paired_coplayer_mode:bot/u);
});

test("readConfiguredCoPlayerModel reuses game.modelId from model-profiles.json", () => {
  const model = readConfiguredCoPlayerModel("/fake/runtime", {
    readFile: () => JSON.stringify({ game: { modelId: "custom-model-x" }, chat: { modelId: "chat-model" } }),
  });
  assert.equal(model, "custom-model-x");
  assert.equal(
    readConfiguredCoPlayerModel("/missing", {
      readFile: () => {
        throw new Error("ENOENT");
      },
    }),
    "deepseek-v4.1-flash",
  );
});

test("sanitizeCoPlayerLine rejects stage directions, meta jargon, lists, and overlong text", () => {
  assert.deepEqual(sanitizeCoPlayerLine("「你那边忙得咋样？歇会儿喝口水呗。」"), {
    ok: true,
    text: "你那边忙得咋样？歇会儿喝口水呗。",
    reason: null,
  });
  assert.equal(sanitizeCoPlayerLine("（挥挥手）你忙完没").reason, "stage_direction");
  assert.equal(sanitizeCoPlayerLine("请汇报当前任务进度。").reason, "meta_jargon");
  assert.equal(sanitizeCoPlayerLine("1. 先清地 2. 再浇水").reason, "list_format");
  assert.match(sanitizeCoPlayerLine("啊".repeat(50)).reason, /^too_long:/u);
});

test("createPairedCoPlayerAgent keeps script mode deterministic and enforces cooldown + fallback in agent mode", async () => {
  let called = 0;
  let nowMs = 100_000;
  const scriptAgent = createPairedCoPlayerAgent({
    mode: "script",
    fetchImpl: async () => {
      called += 1;
      throw new Error("must_not_call_fetch");
    },
  });
  const s = await scriptAgent.rewriteLine({ fallbackLine: "你那边顺不顺？" });
  assert.equal(s.source, "script");
  assert.equal(s.text, "你那边顺不顺？");
  assert.equal(called, 0);

  const liveAgent = createPairedCoPlayerAgent({
    mode: "agent",
    env: { GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "https://example.invalid/v1", CPA_OAI_API_KEY: "test-key" },
    now: () => nowMs,
    fetchImpl: async (_url, init) => {
      called += 1;
      const body = JSON.parse(init.body);
      assert.ok(body.messages[0].content.includes("葡萄"));
      assert.ok(body.messages[1].content.includes("刚钓到条小嘴鲈鱼"));
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: "哇你真钓上来了，晚上加餐！" } }] }),
      };
    },
  });
  const first = await liveAgent.rewriteLine({
    intent: "接她刚才的话",
    fallbackLine: "今天顺不顺？",
    hhmm: 1120,
    location: "Farm",
    weather: "Sunny",
    companionRecentLines: ["刚钓到条小嘴鲈鱼"],
  });
  assert.deepEqual(first, {
    text: "哇你真钓上来了，晚上加餐！",
    source: "agent",
    reason: null,
    model: "deepseek-v4.1-flash",
  });
  assert.equal(called, 1);

  nowMs += COPLAYER_MIN_COOLDOWN_MS - 1;
  const throttled = await liveAgent.rewriteLine({ fallbackLine: "兜底句" });
  assert.equal(throttled.source, "fallback");
  assert.equal(throttled.reason, "cooldown_active");
  assert.equal(throttled.text, "兜底句");
  assert.equal(called, 1);

  nowMs += 10;
  const guardFallbackAgent = createPairedCoPlayerAgent({
    mode: "agent",
    env: { GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "https://example.invalid/v1", CPA_OAI_API_KEY: "test-key" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "（点头）请汇报任务完成度。" } }] }),
    }),
  });
  const guarded = await guardFallbackAgent.rewriteLine({ fallbackLine: "刚看门口有点挡道，方便顺手清下？" });
  assert.equal(guarded.source, "fallback");
  assert.match(guarded.reason, /^guard_rejected:/u);
  assert.equal(guarded.text, "刚看门口有点挡道，方便顺手清下？");

  const truncatedAgent = createPairedCoPlayerAgent({
    mode: "agent",
    env: { GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: "https://example.invalid/v1", CPA_OAI_API_KEY: "test-key" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: "length", message: { content: "今天在家忙得还顺不" } }] }),
    }),
  });
  const truncated = await truncatedAgent.rewriteLine({ fallbackLine: "今天忙得咋样？" });
  assert.equal(truncated.source, "fallback");
  assert.equal(truncated.reason, "truncated_length");
  assert.equal(truncated.text, "今天忙得咋样？");
});
