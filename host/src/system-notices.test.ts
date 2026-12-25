import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  type PlayerInputRefusalNoticeKey,
  resolvePlayerInputRefusalNotice,
  resolveProviderFailureSystemNotice,
  resolveProviderTerminatedSystemNotice,
  resolveProviderWaitSystemNotice,
  resolveStopSystemNotice,
} from "./system-notices.js";

test("STOP system notices use the released Simplified Chinese copy while retaining the exact locale", () => {
  assert.deepEqual(resolveStopSystemNotice("active_turn_cancelled", "zh-CN"), {
    key: "system.stop.active_turn_cancelled",
    locale: "zh-CN",
    text: "已停止生成。",
  });
});

test("queued STOP confirms cancellation without claiming Pi already started", () => {
  assert.deepEqual(resolveStopSystemNotice("queued_turn_cancelled", "zh-CN"), {
    key: "system.stop.queued_turn_cancelled",
    locale: "zh-CN",
    text: "已停止生成。",
  });
});

test("STOP system notices use English fallback without rewriting the game locale", () => {
  assert.deepEqual(resolveStopSystemNotice("active_turn_cancelled", "en-US"), {
    key: "system.stop.active_turn_cancelled",
    locale: "en-US",
    text: "Generation stopped.",
  });
  assert.deepEqual(resolveStopSystemNotice("no_active_turn", "zh-TW"), {
    key: "system.stop.no_active_turn",
    locale: "zh-TW",
    text: "No reply is currently being generated.",
  });
});

test("STOP system notices reject malformed locales", () => {
  assert.throws(() => resolveStopSystemNotice("active_turn_cancelled", "zh_CN"), /invalid_system_notice_locale/);
});

/**
 * The provider lane: one line that dates the wait, and the provider's own words when it refuses.
 *
 * Both are STATUS, not speech: the key says so on the wire (`system.provider.*`, never a
 * `companion_text` piece), and the game thread checks the copy under each key before drawing it.
 */
test("the provider-wait line is registered copy in the player's own language", () => {
  assert.deepEqual(resolveProviderWaitSystemNotice("zh-CN"), {
    key: "system.provider.waiting",
    locale: "zh-CN",
    text: "已连上游戏，正在等待模型服务…",
  });
  assert.deepEqual(resolveProviderWaitSystemNotice("en-US"), {
    key: "system.provider.waiting",
    locale: "en-US",
    text: "Connected. Waiting for the provider…",
  });
  // A valid tag this build has no copy for falls back to English rather than mixing scripts.
  assert.equal(resolveProviderWaitSystemNotice("ja-JP").text, "Connected. Waiting for the provider…");
});

test("a provider refusal keeps its own words, behind a registered sentence in the player's language", () => {
  const line = '429: {"message":"the cell is at capacity; retry shortly (after 30 s)"}';
  assert.deepEqual(resolveProviderFailureSystemNotice("zh-CN", line), {
    key: "system.provider.unavailable",
    locale: "zh-CN",
    text: `模型服务暂时用不了：${line}`,
  });
  assert.equal(
    resolveProviderFailureSystemNotice("en-US", line).text,
    `The provider can't answer: ${line}`,
    "the provider's words are never translated, so only the sentence around them is",
  );
  // The wire admits 256 characters (`protocol/bridge-v1.schema.json`); a bounded provider line plus the registered
  // sentence has to stay inside it in both languages, or the game thread would refuse the very line that explains a stall.
  for (const locale of ["zh-CN", "en-US"])
    assert.ok(
      resolveProviderFailureSystemNotice(locale, "x".repeat(180)).text.length <= 256,
      `${locale} copy must fit the wire bound`,
    );
});

test("the provider notices reject malformed locales like every other registered line", () => {
  assert.throws(() => resolveProviderWaitSystemNotice("zh_CN"), /invalid_system_notice_locale/);
  assert.throws(() => resolveProviderFailureSystemNotice("", "429: slow down"), /invalid_system_notice_locale/);
  assert.throws(() => resolveProviderTerminatedSystemNotice("zh_CN"), /invalid_system_notice_locale/);
});

/**
 * The three refusals a player can be told about, and the one ending a run can name.
 *
 * MEASURED: `acceptPlayerInput` has returned these refusals by name for a long time, and the native-chat route dropped
 * them - the line left the player's chat box and the game said nothing. What is asserted here is the half that route
 * needed: a sentence per key, in both shipped locales, that never prints the code it was chosen by.
 */
test("every refused player input has a registered sentence in both shipped locales", () => {
  // TWO, not three: a closed Host has already detached the channel a notice would travel on, so `session_closed` has a
  // refusal code and deliberately no sentence (see `PlayerInputRefusalNoticeKey`).
  const keys: readonly PlayerInputRefusalNoticeKey[] = [
    "system.player_input.not_delivered",
    "system.player_input.run_ended",
  ];
  const seen = new Set<string>();
  for (const key of keys) {
    for (const locale of ["zh-CN", "en-US"]) {
      const notice = resolvePlayerInputRefusalNotice(key, locale);
      assert.equal(notice.key, key);
      assert.equal(notice.locale, locale, "the locale the words are written in travels with them");
      assert.ok(notice.text.trim().length > 0, `${key} / ${locale} says something`);
      assert.ok(notice.text.length <= 256, "the wire bound `systemNoticeRequest.text.maxLength` is 256");
      assert.doesNotMatch(notice.text, /[a-z]+_[a-z]+/u, `no wire code reaches the player: ${notice.text}`);
      seen.add(`${key}:${locale}:${notice.text}`);
    }
  }
  assert.equal(seen.size, keys.length * 2, "three refusals are three different sentences in each language");
});

test("a run the provider starved says so, once, in the player's language", () => {
  assert.deepEqual(resolveProviderTerminatedSystemNotice("zh-CN"), {
    key: "system.provider.terminated",
    locale: "zh-CN",
    text: "模型连续没有回应，这一轮已经结束。回 GameBuddy 面板检查模型设置后重新连接。",
  });
  const english = resolveProviderTerminatedSystemNotice("en-US");
  assert.match(english.text, /run has ended/u);
  assert.doesNotMatch(
    english.text,
    /provider_empty_completion/u,
    "the artifact's code is not something a player reads",
  );
  assert.ok(english.text.length <= 256);
  assert.throws(
    () => resolvePlayerInputRefusalNotice("system.player_input.not_delivered", "zh_CN"),
    /invalid_system_notice_locale/,
  );
});

/**
 * The schema is the language-neutral contract every layer validates against, and the resolvers in this file are the only
 * code that mints a key. A key the schema does not declare is a frame the Mod refuses; a key the schema declares and
 * nobody produces is dead vocabulary a reader would have to keep in step by hand. This crosses the two.
 */
test("the schema carries exactly the keys these resolvers can produce", () => {
  const schema = JSON.parse(readFileSync(new URL("../../protocol/bridge-v1.schema.json", import.meta.url), "utf8")) as {
    $defs: { systemNoticeRequest: { properties: { key: { enum: readonly string[] } } } };
  };
  const declared = schema.$defs.systemNoticeRequest.properties.key.enum;

  const produced = new Set<string>();
  for (const outcome of ["active_turn_cancelled", "queued_turn_cancelled", "no_active_turn"] as const)
    produced.add(resolveStopSystemNotice(outcome, "en-US").key);
  produced.add(resolveProviderWaitSystemNotice("en-US").key);
  produced.add(resolveProviderFailureSystemNotice("en-US", "429 slow down").key);
  produced.add(resolveProviderTerminatedSystemNotice("en-US").key);
  for (const key of ["system.player_input.not_delivered", "system.player_input.run_ended"] as const)
    produced.add(resolvePlayerInputRefusalNotice(key, "en-US").key);

  assert.deepEqual(
    [...produced].sort(),
    [...declared].sort(),
    "the schema's enum and the resolvers that mint keys are one set, not two hand-written lists",
  );
});
