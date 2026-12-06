import assert from "node:assert/strict";
import test from "node:test";

import { seedSupplyUnused } from "./task-purpose.mjs";

/**
 * THE STEP A DAY WAS MISSING, not only the shape of the day.
 *
 * <p>
 * MEASURED `multiplayer-loop-43288935` day one: `25/60 tiles in the window tilled and sown (sown 25, tilled 59 …)`, with
 * `seed_ledger:(O)433:sown=10;bought=0;left=0`, `seed_ledger:(O)472:sown=15;bought=0;left=0` and `tilled_not_sown:34`.
 * Everything in that list says she ran out; none of it said a shop was open, and `shop_purchase` never happened. The
 * ledger rows come from the world (`seedSupplyTargets`), so the day's own verdict can name them.
 * </p>
 *
 * <p>
 * red-proof: call this with an entry carrying no seeds (`SEEDS_EMPTY`) on the pre-fix tree, where no such factor existed
 * -> `expected [ 'seed_supply:…' ] to deeply equal []` (the verdict carried only `tilled_not_sown`).
 * </p>
 */

const ENTRY = Object.freeze({ patch: Object.freeze({ width: 3, height: 20 }), seeds: Object.freeze(["(O)472", "(O)433"]) });

/** The measured day one: every seed spent, nothing bought. */
const SPENT = Object.freeze([
  Object.freeze({ actionId: "plant_seed", state: "succeeded", reasonCode: "seed_planted", evidence: { detail: "item=(O)472;slot=0;inventory_after=0" } }),
  Object.freeze({ actionId: "plant_seed", state: "succeeded", reasonCode: "seed_planted", evidence: { detail: "item=(O)433;slot=1;inventory_after=0" } }),
]);

/** The same day, with one purchase. */
const BOUGHT = Object.freeze([
  ...SPENT,
  Object.freeze({ actionId: "shop_purchase", state: "succeeded", reasonCode: "item_purchased", evidence: { detail: "item=(O)472;bought=35;owned_after=35" } }),
]);

/** A day that still holds seed when it stops sowing. */
const SOME_LEFT = Object.freeze([
  Object.freeze({ actionId: "plant_seed", state: "succeeded", reasonCode: "seed_planted", evidence: { detail: "item=(O)472;slot=0;inventory_after=4" } }),
]);

const OPEN_SHOP = Object.freeze([
  Object.freeze({ seedSupply: null }),
  Object.freeze({
    seedSupply: Object.freeze([
      Object.freeze({ displayName: "Pierre", openNow: true }),
      Object.freeze({ displayName: "Joja", openNow: false }),
    ]),
  }),
]);

test("ground left unsown with every seed spent names the open shop", () => {
  assert.deepEqual(seedSupplyUnused(SPENT, true, OPEN_SHOP), ["seed_supply:Pierre"]);
});

test("a day that bought seed is not told to buy it", () => {
  assert.deepEqual(seedSupplyUnused(BOUGHT, true, OPEN_SHOP), []);
});

test("a day that still holds seed is not told to buy it", () => {
  assert.deepEqual(seedSupplyUnused(SOME_LEFT, true, OPEN_SHOP), []);
});

test("a day with no unsown ground is not told to buy seed", () => {
  assert.deepEqual(seedSupplyUnused(SPENT, false, OPEN_SHOP), []);
});

test("the absence is named by which absence it is", () => {
  assert.deepEqual(seedSupplyUnused(SPENT, true, []), ["seed_supply:not_observed"]);
  assert.deepEqual(seedSupplyUnused(SPENT, true, [Object.freeze({ seedSupply: [] })]), ["seed_supply:no_shop_open"]);
  assert.deepEqual(
    seedSupplyUnused(SPENT, true, [Object.freeze({ seedSupply: [Object.freeze({ displayName: "Pierre", openNow: false })] })]),
    ["seed_supply:no_shop_open"],
    "a closed shop is not an open one",
  );
});
