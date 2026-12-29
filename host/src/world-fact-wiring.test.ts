import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { composeFactBrief } from "./fact-brief.js";
import { STARDEW_REFUSAL_VOCABULARY } from "./extensions/stardew/stardew-action-remedy.js";

/**
 * THE TWO FACTS THE MOD PUBLISHED AND NOBODY READ, RENDERED.
 *
 * <p>
 * `gates/data/check-world-fact-consumption.mjs` proves a kind is NAMED in `fact-brief.ts`; it cannot prove the branch produces
 * a sentence. MEASURED 2026-12-07: `crop_field_ledger` (shipped `3018bea5a`) and `noticed_critter` (shipped `7dbd15c43`) were
 * both published by the Mod and named by no Host file at all - so this suite asserts what a reader actually gets, from the
 * payloads those two producers really write.
 * </p>
 *
 * <p>
 * THE PAYLOADS ARE COPIED FROM THE PRODUCERS, not invented: `CropFieldLedger.PayloadJson` writes
 * `day/censusBefore/censusAfter/vanished/withered/lost/lostToCrow/lostUnattributed`, and its no-census variant writes
 * `day/censusAfter/unmeasured`. `NoticedCritters` writes `day/species/location/x/y/disturbed_by`.
 * </p>
 *
 * <p>
 * THIS SUITE RUNS UNDER `node:test` AND ON THE COMPILED ARTIFACT, because `host/scripts/build-test-artifact.mjs` typechecks
 * every `.ts` under `host/src` - importing `bun:test` here made that build red for the whole tree, which is worse than the
 * defect it was covering.
 * </p>
 */
const worldFact = (semanticKind: string, payload: Readonly<Record<string, unknown>>) => ({
  kind: "world_fact" as const,
  revision: 12,
  atMs: 0,
  gameTime: null,
  payload,
  semanticKind,
});

const brief = (...events: readonly unknown[]) =>
  composeFactBrief({
    events,
    snapshot: undefined,
    inputs: [],
    inFlightTiles: undefined,
    locale: "zh-CN",
    refusalVocabulary: STARDEW_REFUSAL_VOCABULARY,
  } as never);

test("a crop field ledger says how many plants the field lost, and to what", () => {
  const text = brief(
    worldFact("crop_field_ledger", {
      day: 5,
      censusBefore: 60,
      censusAfter: 37,
      vanished: 23,
      withered: 0,
      lost: 23,
      lostToCrow: 23,
      lostUnattributed: 0,
    }),
  );
  assert.match(text, /23/u);
  assert.match(text, /乌鸦/u);
});

test("a ledger with no census before it says it cannot measure, instead of printing a zero", () => {
  const text = brief(worldFact("crop_field_ledger", { day: 1, censusAfter: 37, unmeasured: "census_before_none" }));
  assert.match(text, /没有地里的清点/u);
});

test("a crop field ledger with zero loss suppresses per-turn prompt noise while preserving unattributed loss", () => {
  const zero = brief(
    worldFact("crop_field_ledger", {
      day: 4,
      censusBefore: 60,
      censusAfter: 60,
      vanished: 0,
      withered: 0,
      lost: 0,
      lostToCrow: 0,
      lostUnattributed: 0,
    }),
  );
  assert.doesNotMatch(zero, /昨天地里少了|<world-facts>/u);

  const unattributedOnly = brief(
    worldFact("crop_field_ledger", {
      day: 4,
      censusBefore: 60,
      censusAfter: 58,
      vanished: 2,
      withered: 0,
      lost: 2,
      lostToCrow: 0,
      lostUnattributed: 2,
    }),
  );
  assert.match(unattributedOnly, /少了 2 株（乌鸦 0 · 不明 2）/u);
});

test("a noticed critter names the species and where it jumped out", () => {
  const text = brief(
    worldFact("noticed_critter", {
      day: 3,
      species: "青蛙",
      location: "Farm",
      x: 56,
      y: 11,
      disturbed_by: "cut_weeds",
    }),
  );
  assert.match(text, /青蛙/u);
  assert.match(text, /56,11/u);
  assert.match(text, /割草/u);
});

test("a hook_candidate renders no world-facts line and names no habit or tool", () => {
  const texts = [
    brief(
      worldFact("hook_candidate", {
        point: "on_idle_tick",
        actionId: "sit_seat",
        evidence: "point=on_idle_tick;priority=1;candidates=1;scan_hz=5",
      }),
    ),
    brief(
      worldFact("hook_candidate", {
        point: "on_player_nearby",
        actionId: "face_direction",
        evidence: "point=on_player_nearby;priority=4;candidates=2;scan_hz=5",
      }),
    ),
    brief(
      worldFact("hook_candidate", {
        point: "on_idle_tick",
        actionId: "invented_action",
        evidence: "point=on_idle_tick;priority=1",
      }),
    ),
  ];
  for (const text of texts) {
    assert.equal(text.includes("<world-facts>"), false, `hook_candidate must not push into <world-facts>: ${text}`);
    assert.equal(/\bstardew_\w+/u.test(text), false, `hook_candidate must not name a tool: ${text}`);
    assert.doesNotMatch(text, /找张椅子坐下|朝那边转过身/u);
  }
});

test("both kinds are in the names table, so a reader is never shown a bare protocol word", () => {
  // RESOLVED FROM THIS FILE, not from the caller's cwd: a path relative to `host/` works only when the suite is run from
  // there, and MEASURED 2026-12-07 the same test passed under `host/` and threw ENOENT from the repo root.
  const source = readFileSync(fileURLToPath(new URL("../src/fact-brief.ts", import.meta.url)), "utf8");
  assert.match(source, /noticed_critter: "/u);
  assert.match(source, /crop_field_ledger: "/u);
});
