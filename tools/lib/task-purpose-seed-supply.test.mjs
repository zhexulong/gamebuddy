import assert from "node:assert/strict";
import test from "node:test";

import { judgeTaskPurpose, seedSupplyUnused } from "./task-purpose.mjs";

/**
 * THE STEP A DAY WAS MISSING, not only the shape of the day.
 *
 * <p>
 * MEASURED `multiplayer-loop-43288935` day one: `25/60 tiles in the window tilled and sown (sown 25, tilled 59 …)`, with
 * `seed_ledger:(O)433:sown=10;bought=0;left=0`, `seed_ledger:(O)472:sown=15;bought=0;left=0` and `tilled_not_sown:34`.
 * Everything in that list says she ran out; none of it said a shop was open, and `shop_purchase` never happened.
 * </p>
 *
 * <p>
 * THE END-TO-END CASE IS THE ONE THAT MATTERS. The first wiring was dead and this file's helper cases still passed: it
 * read the receipts directly, while `purposeReceipts` hands its callers `{ actionId, receipt }` wrappers, so every field
 * it looked for was `undefined`. Only judging a whole day the way the runner does showed it - so the last two cases
 * below feed **real receipt details** from that run through `judgeTaskPurpose` and assert the factor in
 * `limitingFactors`. Replaying the live day is what caught it; a unit test fed by hand did not.
 * </p>
 *
 * <p>
 * red-proof: with the receipt-parsing helper on the tree, the first end-to-end case fails with
 *   `expected an array that includes 'seed_supply:Pierre'` while `countDetail` still reads `25/60 …` - the day keeps
 *   saying it ran out and never says where seed is sold.
 * </p>
 */

/** The day's own tilling and sowing details, copied VERBATIM from the live run (both halves of the line, `folded` included). */
const TILL =
  "location=Farm;target=45,21;tool_selected=hoe;slot=1;tool_before=pickaxe;slot_before=3;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=40,16:50,26;tiles_changed=1;changed=45:21;stamina_before=166;stamina_after=164;stamina_delta=-2;expected_stamina_cost=2;steps=2;folded=accepted@location=Farm,target=till_soil_45_21,tile=45,21,distance=2,reach=1,approach=adjacent,stand_at=45,22|tool_approach_completed@tile=45,22,target=45,22,arrival=exact,path=stardew_native";
const PLANT = (item, after, tile) =>
  `location=Farm;target=seed_00bc93130ff74b58;tile=${tile};item=${item};crop=433;inventory_before=${String(after + 1)};inventory_after=${String(after)};steps=2;folded=accepted@location=Farm,target=seed_00bc93130ff74b58,tile=${tile},distance=3,reach=1,approach=adjacent,stand_at=47,19|tool_approach_completed@tile=47,19,target=47,19,arrival=exact,path=stardew_native`;
const TILE_TILLED = (tile) =>
  TILL.replaceAll("45,21", tile).replaceAll("45:21", tile.replace(",", ":")).replaceAll("45,22", tile);

const receipt = (actionId, reasonCode, detail) =>
  Object.freeze({ actionId, state: "succeeded", reasonCode, evidence: Object.freeze({ detail }) });

/** `multiplayer-loop-43288935` day one, in the shape the runner hands the judge: two packs, both spent. */
const LIVE_DAY = Object.freeze([
  ...Array.from({ length: 34 }, (_, index) =>
    receipt("till_soil", "soil_tilled", TILE_TILLED(`4${String(index % 10)},2${String(index % 6)}`)),
  ),
  receipt("plant_seed", "seed_planted", PLANT("(O)433", 0, "46,18")),
  receipt("plant_seed", "seed_planted", PLANT("(O)472", 0, "47,18")),
]);

const OPEN_SHOP = Object.freeze([
  Object.freeze({
    location: "Farm",
    hhmm: 1100,
    seedSupply: Object.freeze([Object.freeze({ displayName: "Pierre", openNow: true })]),
  }),
]);

test("a day that ran out of seed and bought none is told which shop was open", () => {
  const verdict = judgeTaskPurpose("clear_and_plant_long_patch", LIVE_DAY, OPEN_SHOP);
  assert.ok(
    (verdict.limitingFactors ?? []).includes("seed_supply:Pierre@1100"),
    `expected a limit naming the open shop and the hour it was read, got ${JSON.stringify(verdict.limitingFactors)}`,
  );
  assert.ok(
    (verdict.limitingFactors ?? []).some((row) => row.startsWith("tilled_not_sown:")),
    "the shape of the day is still named",
  );
});

test("a purchase the day's own contract refuses is not a purchase", () => {
  // NO REAL `shop_purchase` DETAIL EXISTS ON THIS TREE (the live run this file replays bought nothing, and the receipt
  // corpus has no purchase line). A fabricated one would test my guess at that contract, not the product - so the case
  // asserts the honest half instead: a purchase that was refused leaves the day where it was, and the limit stays.
  const refusedPurchase = Object.freeze({
    actionId: "shop_purchase",
    state: "succeeded",
    reasonCode: "item_purchased",
    evidence: Object.freeze({ detail: "location=Farm;item=(O)472;purchased=35;owned_after=35" }),
  });
  const verdict = judgeTaskPurpose(
    "clear_and_plant_long_patch",
    Object.freeze([...LIVE_DAY, refusedPurchase]),
    OPEN_SHOP,
  );
  assert.ok(
    (verdict.limitingFactors ?? []).includes("seed_supply:Pierre@1100"),
    "a receipt the contract does not accept is not a step the day took",
  );
});

test("ledger rows: every pack spent and an open shop names it", () => {
  const ledger = [
    Object.freeze({ item: "(O)433", before: "unknown", after: 0, sown: 10, bought: 0 }),
    Object.freeze({ item: "(O)472", before: "unknown", after: 0, sown: 15, bought: 0 }),
  ];
  assert.deepEqual(seedSupplyUnused(ledger, true, OPEN_SHOP), ["seed_supply:Pierre@1100"]);
});

test("ledger rows: a pack still holding, a purchase, or no unsown ground says nothing", () => {
  const holding = [Object.freeze({ item: "(O)472", before: "unknown", after: 4, sown: 1, bought: 0 })];
  const bought = [Object.freeze({ item: "(O)472", before: "unknown", after: 0, sown: 1, bought: 35 })];
  const unread = [Object.freeze({ item: "(O)472", before: "unknown", after: "unknown", sown: 1, bought: 0 })];
  assert.deepEqual(seedSupplyUnused(holding, true, OPEN_SHOP), []);
  assert.deepEqual(
    seedSupplyUnused(bought, true, OPEN_SHOP),
    ["seed_supply:Pierre@1100"],
    "a purchase that was planted and spent leaves her with nothing to sow and a counter that was open",
  );
  const boughtAndHolding = [Object.freeze({ item: "(O)472", before: "unknown", after: 9, sown: 1, bought: 35 })];
  assert.deepEqual(
    seedSupplyUnused(boughtAndHolding, true, OPEN_SHOP),
    [],
    "a pack still holding after the purchase says nothing",
  );
  assert.deepEqual(seedSupplyUnused(unread, true, OPEN_SHOP), [], "a pack nobody read is not a pack that is empty");
  assert.deepEqual(seedSupplyUnused(holding, false, OPEN_SHOP), []);
  assert.deepEqual(seedSupplyUnused([], true, OPEN_SHOP), []);
});

test("a reading that carried no shop rows is not a reading that says no shop is open", () => {
  // MEASURED `multiplayer-loop-6a68c094` (round 26): 566 `openNow:true` rows in her own sessions, and the day's fact said
  // `seed_supply:no_shop_open` - because the LAST observation was taken on the farm, where the family publishes no rows at
  // all. An empty list answers "this reading did not carry shops", never "no shop is open".
  const spent = [Object.freeze({ item: "(O)472", before: "unknown", after: 0, sown: 15, bought: 0 })];
  const inTownAtNine = Object.freeze({
    hhmm: 900,
    seedSupply: Object.freeze([Object.freeze({ displayName: "Pierre", openNow: true })]),
  });
  const onTheFarmAtNoon = Object.freeze({ hhmm: 1200, seedSupply: Object.freeze([]) });
  assert.deepEqual(
    seedSupplyUnused(spent, true, [inTownAtNine, onTheFarmAtNoon]),
    ["seed_supply:Pierre@900"],
    "the newest reading that HAD shop rows answers, and it carries its own hour",
  );
  // And when the newest shop reading was taken while every counter was shut, the fact says so and says when.
  const closedAtSix = Object.freeze({
    hhmm: 1800,
    seedSupply: Object.freeze([Object.freeze({ displayName: "Pierre", openNow: false })]),
  });
  assert.deepEqual(seedSupplyUnused(spent, true, [inTownAtNine, closedAtSix]), ["seed_supply:no_shop_open@1800"]);
});

/**
 * AN OPEN COUNTER THAT CANNOT NAME ITS STOCK IS STILL AN OPEN COUNTER, AND STILL NOT AN ID.
 *
 * MEASURED on the same family the ledger reads: `seedSupplyTargets`' `displayName` is `RequireDisplayName(seedId)`, which
 * answers the QUALIFIED ITEM ID when the game has no row for that item - so the shop sentence could say
 * 「有店在卖(O)472」 just as the ledger did, and a row with no name at all was filtered out of `open`, which made the day
 * answer `no_shop_open` about a counter that was open.
 */
test("an_open_counter_names_the_seed_it_sells_and_says_so_when_it_has_no_name_for_it", () => {
  const spent = [Object.freeze({ item: "(O)472", before: "unknown", after: 0, sown: 15, bought: 0 })];
  const atNine = (rows) => Object.freeze([Object.freeze({ hhmm: 900, seedSupply: Object.freeze(rows) })]);
  assert.deepEqual(
    seedSupplyUnused(
      spent,
      true,
      atNine([Object.freeze({ qualifiedItemId: "(O)472", displayName: "防风草种子", openNow: true })]),
    ),
    ["seed_supply:防风草种子@900"],
    "the name the row published is the name she hears",
  );
  assert.deepEqual(
    seedSupplyUnused(
      spent,
      true,
      atNine([Object.freeze({ qualifiedItemId: "(O)472", displayName: "(O)472", openNow: true })]),
    ),
    ["seed_supply:unnamed_seed@900"],
    "a display name equal to the item id is the Mod saying it has no name, not a name to speak",
  );
  assert.deepEqual(
    seedSupplyUnused(
      spent,
      true,
      atNine([Object.freeze({ qualifiedItemId: "(O)472", displayName: null, openNow: true })]),
    ),
    ["seed_supply:unnamed_seed@900"],
    "a row with no name is an open counter too - `no_shop_open` here would be false about the one thing the fact says",
  );
});

test("the absence is named by which absence it is", () => {
  const spent = [Object.freeze({ item: "(O)472", before: "unknown", after: 0, sown: 15, bought: 0 })];
  assert.deepEqual(seedSupplyUnused(spent, true, []), ["seed_supply:not_observed"]);
  assert.deepEqual(
    seedSupplyUnused(spent, true, [
      Object.freeze({
        hhmm: 1900,
        seedSupply: Object.freeze([Object.freeze({ displayName: "Pierre", openNow: false })]),
      }),
    ]),
    ["seed_supply:no_shop_open@1900"],
  );
  assert.deepEqual(
    seedSupplyUnused(spent, true, [Object.freeze({ hhmm: 1900, seedSupply: Object.freeze([]) })]),
    ["seed_supply:not_observed"],
    "an empty list is a reading that did not carry shops, not a day with no shops",
  );
  assert.deepEqual(
    seedSupplyUnused(spent, true, [
      Object.freeze({ hhmm: 1830, seedSupply: [Object.freeze({ displayName: "Pierre", openNow: false })] }),
    ]),
    ["seed_supply:no_shop_open@1830"],
    "a closed shop is not an open one",
  );
});
