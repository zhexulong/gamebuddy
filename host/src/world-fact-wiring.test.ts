import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

import { composeFactBrief } from "./fact-brief.js";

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
 */
const worldFact = (semanticKind, payload) => ({
  kind: "world_fact",
  revision: 12,
  atMs: 0,
  gameTime: null,
  payload,
  semanticKind,
});

const brief = (...events) =>
  composeFactBrief({ events, snapshot: undefined, inputs: [], inFlightTiles: undefined, locale: "zh-CN" });

describe("world facts the Mod publishes", () => {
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
    expect(text).toContain("23");
    expect(text).toContain("乌鸦");
  });

  test("a ledger with no census before it says it cannot measure, instead of printing a zero", () => {
    const text = brief(worldFact("crop_field_ledger", { day: 1, censusAfter: 37, unmeasured: "census_before_none" }));
    expect(text).toContain("没有地里的清点");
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
    expect(text).toContain("青蛙");
    expect(text).toContain("56,11");
    expect(text).toContain("割草");
  });

  test("both kinds are in the names table, so a reader is never shown a bare protocol word", () => {
    const source = readFileSync("src/fact-brief.ts", "utf8");
    expect(source).toContain('noticed_critter: "');
    expect(source).toContain('crop_field_ledger: "');
  });
});
