import assert from "node:assert/strict";
import test from "node:test";
import { TARGETS_NAMED_PER_PLAN } from "./extensions/stardew/tools/body-program-script.js";
import type { StardewBridgeConnection } from "./game-connection.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { boundObservedSnapshot } from "./extensions/stardew/stardew-observation-budget.js";

/**
 * W5: the observation payload is the largest per-turn cost the Host hands the model. Measured on the
 * 2026-10-26 multi-day run (26 calls, 643,712 bytes, mean 24,758): two families carried bytes no
 * dispatch decision can consume, and both are bounded here.
 *
 * The same measurement on 2026-10-29 (`round7`, 33 calls, 1,720 KB, 90.6% of every tool result) added
 * two plantable CATALOGUES: `seedTargets` and `treeSaplingTargets` published 64 rows for a single held
 * stack. A row there is addressable, so the bound is sized by what a plan can actually name - one plan
 * can name `TARGETS_NAMED_PER_PLAN` distinct targets - rather than by an arbitrary cap. It is NOT sized by
 * `MAX_PLAN_NODES`, which is the journal's read-back corruption bound and answers a different question.
 *
 * Everything a dispatched action needs to be issued - target ids, tiles, tool slots, inventory,
 * clock and calendar - must survive the bound unchanged. An EMPTY family stays present, because a
 * plan script loops `for (const row of snapshot.<family>)` and an elided key throws in the compiler.
 */

const scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
} as const;

/** A snapshot whose bounded families are populated the way the live Mod publishes them. */
const snapshot: Snapshot = {
  revision: 412,
  location: "Farm",
  tile: { x: 64, y: 15 },
  discoveryRadius: 6,
  stamina: 270,
  health: 100,
  exhausted: false,
  actionable: true,
  capabilities: ["plant_seed", "craft_item", "cook_recipe", "talk_to_npc"],
  catalogRevision: 9,
  enabledActionIds: ["plant_seed", "craft_item", "cook_recipe", "talk_to_npc"],
  presentationLocale: "zh-CN",
  weather: "sunny",
  timeOfDay: 1400,
  dayOfMonth: 12,
  seasonIndex: 2,
  year: 2,
  currentTool: "(T)Hoe",
  currentToolSlot: 1,
  inventorySlots: 36,
  // Dispatch-bearing: the plan copies slot/x/y/expectedTargetId verbatim.
  seedTargets: [
    { targetId: "seed_aaa", slot: 5, x: 58, y: 19, qualifiedItemId: "(O)474", displayName: "花椰菜种子" },
    { targetId: "seed_bbb", slot: 5, x: 59, y: 18, qualifiedItemId: "(O)474", displayName: "花椰菜种子" },
  ],
  toolSlots: [{ slot: 1, label: "(T)Hoe", upgradeLevel: 2, category: "hoe" }],
  // Bounded: villagers elsewhere whose coordinates no action can reach, plus one in this location.
  villagerWhereabouts: [
    {
      targetId: "npc_relationship_marlon",
      npcName: "Marlon",
      displayName: "马龙",
      location: "AdventureGuild",
      x: 5,
      y: 11,
      inCurrentLocation: false,
    },
    {
      targetId: "npc_relationship_jas",
      npcName: "Jas",
      displayName: "贾斯",
      location: "AnimalShop",
      x: 4,
      y: 6,
      inCurrentLocation: false,
    },
    {
      targetId: "npc_relationship_abigail",
      npcName: "Abigail",
      displayName: "阿比盖尔",
      location: "Farm",
      x: 70,
      y: 20,
      inCurrentLocation: true,
    },
  ],
  // NOT bounded: a recipe the inventory cannot make keeps its row and the ingredients it is short of (measured
  // `round87b`: the row was dropped here and `craft_item(Furnace)` was then refused `craft_ingredients_missing`).
  craftingRecipeTargets: [
    {
      targetId: "Campfire",
      displayName: "篝火",
      ingredientsAvailable: false,
      missingIngredients: [{ qualifiedItemId: "(O)390", displayName: "石头", needed: 10, held: 2 }],
    },
    {
      targetId: "Chest",
      displayName: "宝箱",
      ingredientsAvailable: false,
      missingIngredients: [{ qualifiedItemId: "(O)388", displayName: "木头", needed: 50, held: 12 }],
    },
    { targetId: "Wood_Fence", displayName: "木栅栏", ingredientsAvailable: true, missingIngredients: [] },
  ],
  cookingRecipeTargets: [
    {
      targetId: "Fried_Egg",
      displayName: "煎蛋",
      ingredientsAvailable: false,
      missingIngredients: [{ qualifiedItemId: "(O)180", displayName: "蛋", needed: 1, held: 0 }],
    },
  ],
};

interface Observation {
  /** The JSON the model receives. */
  readonly published: Readonly<Record<string, unknown>>;
  /** The bound's operator accounting, which the provider never sends. */
  readonly budget: Readonly<{
    elidedVillagerRows: number;
    withheldDistantSeedTargets: number;
    withheldDistantSaplingTargets: number;
    bytesRemoved: number;
  }>;
}

function connectionFor(candidate: Snapshot): StardewBridgeConnection {
  return {
    scope,
    module: {} as StardewBridgeConnection["module"],
    state: {
      connected: true,
      sessionId: "session_01",
      capabilities: ["plant_seed"],
      catalogRegistrations: [],
      catalogRevision: 9,
      enabledActionIds: ["plant_seed"],
      snapshot: candidate,
      latestReceipt: null,
      latestReasonCode: null,
    },
  };
}

async function observe(candidate: Snapshot): Promise<Observation> {
  const tool = createStardewObservationTools(connectionFor(candidate)).find(
    (entry) => entry.name === "stardew_observe",
  );
  if (tool === undefined) throw new Error("stardew_observe_tool_missing");
  const result = await tool.execute("t", {}, new AbortController().signal, () => {}, {} as never);
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  const budget = (result.details as { observationBudget?: unknown }).observationBudget;
  if (budget === undefined || typeof budget !== "object" || budget === null)
    throw new Error("observation_budget_missing_from_details");
  // What the model READ is `<world-state>` prose now, so the bounded snapshot itself is taken from the details the
  // tool publishes for exactly this kind of operator reading - the same object the text was composed from.
  const publishedJson = (result.details as { snapshotJson?: unknown }).snapshotJson;
  if (typeof publishedJson !== "string") throw new Error("observation_snapshot_missing_from_details");
  assert.match(text, /^<world-state>$/mu, "the answer is the state block, and the bound's own object rides in details");
  return {
    published: JSON.parse(publishedJson) as Readonly<Record<string, unknown>>,
    budget: budget as Observation["budget"],
  };
}

test("an observation drops the coordinates and the redundant flag of villagers outside the actor's location", async () => {
  const { published } = await observe(snapshot);
  const whereabouts = published.villagerWhereabouts as readonly Readonly<Record<string, unknown>>[];

  // The roster fact survives: the model can still tell a villager is elsewhere, and where.
  assert.equal(whereabouts.length, 3, "every villager stays listed");
  const marlon = whereabouts.find((row) => row.npcName === "Marlon");
  assert.ok(marlon !== undefined, "an off-location villager must still be named");
  assert.equal(marlon.location, "AdventureGuild");
  // And the facts no action could use are gone. The tile is unreachable from here; the flag could only have
  // said `false`, because this row is elided exactly when both signals already said "elsewhere". `targetId`
  // STAYS, and that is the row's one action-bearing field: it is what `talk_to_npc` is dispatched with, it is
  // location-scoped, and it is the address a villager past the 6-tile discovery envelope has nowhere else -
  // `npcRelationshipTargets` is bounded to that envelope (stardew-observation-budget.ts:140-145,
  // `stardew-observation-budget-reachability.test.ts:579`). Dropping it here left a villager callable only
  // after the actor happened to walk within six tiles of them.
  assert.deepEqual(Object.keys(marlon).sort(), ["displayName", "location", "npcName", "targetId"]);
  assert.equal("x" in marlon, false, "an off-location tile is unreachable and must not be published");
  assert.equal("y" in marlon, false);
  assert.equal("inCurrentLocation" in marlon, false, "a `false` here restates the elision it was elided for");

  // Positive control: the villager standing here keeps the tile an action is dispatched at.
  const abigail = whereabouts.find((row) => row.npcName === "Abigail");
  assert.ok(abigail !== undefined);
  assert.equal(abigail.x, 70);
  assert.equal(abigail.y, 20);
  assert.equal(abigail.inCurrentLocation, true, "a row that IS here keeps every field, flag included");
});

test("an observation publishes a container's contents whole, whatever the budget does to other families", async () => {
  // The bound is the one layer between the Mod and the model that TRIMS families, so this is where a
  // "reasonable" per-container window would reappear even after the wire stopped carrying one. The ruling is that
  // perception mirrors the world: a container's contents are a fact about that container, and a companion told about
  // 16 of 36 items cannot plan the other 20. Both directions are asserted - the count survives, and so do the item ids
  // themselves, because a bound that kept the count and dropped the rows would satisfy the first alone.
  const items = Array.from({ length: 36 }, (_, slot) => ({
    slot,
    qualifiedItemId: `(O)${100 + slot}`,
    displayName: `Item ${slot}`,
    stack: slot + 1,
  }));
  const chest = {
    chestId: "chest_0123456789abcdef",
    x: 62,
    y: 18,
    displayName: "Chest",
    isFridge: false,
    items,
  };
  const { published, budget } = await observe({ ...snapshot, chests: [chest] });
  assert.deepEqual(published.chests, [chest]);
  assert.equal((published.chests as readonly { items: readonly unknown[] }[])[0]!.items.length, items.length);
  assert.deepEqual(
    (published.chests as readonly { items: readonly { qualifiedItemId: string }[] }[])[0]!.items.map(
      (item) => item.qualifiedItemId,
    ),
    items.map((item) => item.qualifiedItemId),
  );
  // Nothing was withheld, because a container is not a family this bound shortens.
  assert.equal("chests" in budget, false, "the budget has no per-container withholding to report");
});

test("a recipe the inventory cannot make keeps its row, and the row says what is short", async () => {
  // `round87b` (2026-11-21): a `Furnace` row was absent from every observation while `craft_item(Furnace)` was
  // dispatched and refused `craft_ingredients_missing`. This bound had removed exactly the row that explained the
  // refusal and left `withheldUnavailableRecipes` behind - a count nobody can price a plan from, beside a row that
  // said which ingredient and how many. The row IS the reason, so it arrives whole.
  const furnace = {
    targetId: "Furnace",
    displayName: "熔炉",
    ingredientsAvailable: false,
    missingIngredients: [
      { qualifiedItemId: "(O)378", displayName: "铜矿石", needed: 20, held: 3 },
      { qualifiedItemId: "-5", displayName: "蛋", needed: 1, held: 0 },
    ],
  };
  const { published, budget } = await observe({ ...snapshot, craftingRecipeTargets: [furnace] });

  assert.deepEqual(
    published.craftingRecipeTargets,
    [furnace],
    'the row that says "you cannot craft this, and here is why" must survive the bound untouched',
  );
  // The one disclosure this payload still earns is the villager roster's (two of the three are on other maps); the
  // recipe count that stood in for the dropped row is gone from both the payload and the operator ledger.
  assert.equal(
    "withheldUnavailableRecipes" in (published.observationBudget as object),
    false,
    "a count of reasons is not a reason: nothing stands in for the row any more",
  );
  assert.equal(
    "withheldUnavailableRecipes" in budget,
    false,
    "the counter that replaced the dropped row is gone with it",
  );
});

test("the recipe family is bounded by the Mod's own row cap, not by this bound", async () => {
  // The old trim's whole justification was size. Measured: 64 rows carrying one short ingredient each are
  // MEASURED below, and the family is already capped at 64 rows by the Mod (`DiscoverCraftingRecipeTargets`'s
  // `Take(64)`), so the bound's job - bounding SIZE - is done by that cap while every row keeps its reason.
  const rows = Array.from({ length: 64 }, (_, index) => ({
    targetId: `Recipe_${String(index)}`,
    displayName: `配方 ${String(index)}`,
    ingredientsAvailable: false,
    missingIngredients: [{ qualifiedItemId: "(O)378", displayName: "铜矿石", needed: 20, held: 3 }],
  }));
  const { published } = await observe({ ...snapshot, craftingRecipeTargets: rows });
  const kept = published.craftingRecipeTargets as readonly Readonly<{ targetId: string }>[];

  assert.equal(kept.length, rows.length, "no recipe row is withheld, whatever the family's size");
  assert.deepEqual(
    kept.map((row) => row.targetId),
    rows.map((row) => row.targetId),
    "and the Mod's own order survives - the bound re-ranks nothing it does not shorten",
  );
  const bytes = Buffer.byteLength(JSON.stringify(kept), "utf8");
  assert.ok(
    bytes <= 64 * 200,
    `64 recipe rows with their reasons measured ${String(bytes)} B (${String(Math.round(bytes / 64))} B a row); ` +
      "a row that fits the observation is not a row this bound may spend its budget on",
  );
});

test("an observation keeps every fact an action is dispatched with", async () => {
  const { published } = await observe(snapshot);

  // Identity and geometry of the targets themselves.
  const seeds = published.seedTargets as readonly Readonly<Record<string, unknown>>[];
  assert.equal(seeds.length, 2);
  assert.deepEqual(
    seeds.map((row) => [row.targetId, row.slot, row.x, row.y]),
    [
      ["seed_aaa", 5, 58, 19],
      ["seed_bbb", 5, 59, 18],
    ],
  );

  // The actor's own place, tools and pack.
  assert.deepEqual(published.tile, { x: 64, y: 15 });
  assert.equal(published.location, "Farm");
  assert.equal(published.currentTool, "(T)Hoe");
  assert.equal(published.currentToolSlot, 1);
  assert.equal(published.inventorySlots, 36);
  assert.equal((published.toolSlots as readonly unknown[]).length, 1);

  // The clock and calendar.
  assert.equal(published.timeOfDay, 1400);
  assert.equal(published.dayOfMonth, 12);
  assert.equal(published.seasonIndex, 2);
  assert.equal(published.year, 2);

  // The revision an action's preconditions are bound to.
  assert.equal(published.revision, 412);
});

test("an empty target family stays present so a plan loop over it still runs", async () => {
  const { published } = await observe({ ...snapshot, weedTargets: [], machineTargets: [] });

  // A plan script writes `for (const weed of snapshot.weedTargets)`. An elided key is a TypeError in
  // the compiler, so an empty family is published as an empty array, never dropped.
  assert.deepEqual(published.weedTargets, []);
  assert.deepEqual(published.machineTargets, []);
});

/**
 * One catalog-shaped family: `count` plantable tiles in rotation around the actor's own tile, every row
 * in ONE stack, the way the Mod publishes 64 rows for a single seed slot.
 */
function catalogue(
  count: number,
  { slot, item }: Readonly<{ slot: number; item: string }>,
  origin = { x: 64, y: 15 },
): readonly Readonly<{
  targetId: string;
  slot: number;
  x: number;
  y: number;
  qualifiedItemId: string;
  displayName: string;
}>[] {
  return Array.from({ length: count }, (_, index) => ({
    targetId: `target_${String(index).padStart(3, "0")}`,
    slot,
    x: origin.x + (index % 6),
    y: origin.y + Math.floor(index / 6),
    qualifiedItemId: item,
    displayName: item,
  }));
}

test("a plantable catalogue is published nearest-first and no plan can name a row it withheld", async () => {
  // Measured 2026-10-29 `round7`: 64 rows in ONE stack on 22 of 33 observations (7.2 KB of the 32.8 KB
  // largest), while one plan can name TARGETS_NAMED_PER_PLAN distinct targets and so can plant at most that many
  // times.
  const rows = catalogue(64, { slot: 13, item: "(O)309" });
  const { published, budget } = await observe({
    ...snapshot,
    seedTargets: [],
    treeSaplingTargets: rows,
  });
  const kept = published.treeSaplingTargets as readonly Readonly<{ targetId: string; x: number; y: number }>[];
  const distance = (row: Readonly<{ x: number; y: number }>) =>
    Math.max(Math.abs(row.x - snapshot.tile.x), Math.abs(row.y - snapshot.tile.y));

  assert.equal(kept.length, TARGETS_NAMED_PER_PLAN, "one stack keeps exactly one plan's worth of choices");
  assert.equal(budget.withheldDistantSaplingTargets, rows.length - TARGETS_NAMED_PER_PLAN);

  // The window is the NEAREST rows, in that order: a script that slices the list (`slice(0, 6)`) gets the tiles
  // it can reach soonest, and `[0]` is the nearest of all rather than whatever the Mod's scan happened to hit first.
  const ranked = [...rows].sort((left, right) => distance(left) - distance(right));
  assert.deepEqual(
    kept.map((row) => row.targetId),
    ranked.slice(0, TARGETS_NAMED_PER_PLAN).map((row) => row.targetId),
    "the published prefix is exactly the nearest rows a plan can name",
  );
  assert.equal(
    distance(kept[TARGETS_NAMED_PER_PLAN - 1]!),
    distance(ranked[TARGETS_NAMED_PER_PLAN - 1]!),
    "the last published row is on the window's edge - nothing farther survived",
  );
  assert.ok(
    distance(kept[0]!) < distance(ranked[0]!) + 1,
    "the first published row is the nearest tile, not a far corner",
  );

  // Every row that survives keeps the identity a plan echoes: nothing is re-typed or renumbered.
  for (const row of kept) assert.equal(typeof row.targetId, "string");
});

test("each held stack keeps its own window, so a plan that mixes two seeds still has both", async () => {
  const first = catalogue(30, { slot: 7, item: "(O)474" });
  const second = catalogue(30, { slot: 14, item: "(O)770" });
  const { published, budget } = await observe({
    ...snapshot,
    treeSaplingTargets: [],
    seedTargets: [...first, ...second],
  });
  const kept = published.seedTargets as readonly Readonly<{ slot: number }>[];

  assert.equal(kept.filter((row) => row.slot === 7).length, TARGETS_NAMED_PER_PLAN);
  assert.equal(kept.filter((row) => row.slot === 14).length, TARGETS_NAMED_PER_PLAN);
  assert.equal(budget.withheldDistantSeedTargets, 60 - 2 * TARGETS_NAMED_PER_PLAN);
});

test("a plantable family that already fits a plan's reach is published untouched", async () => {
  // The bound must not touch the ordinary case: a family with no more rows than one plan can name is
  // copied through, so its byte count and its order are exactly what the Mod published.
  const rows = catalogue(TARGETS_NAMED_PER_PLAN, { slot: 13, item: "(O)309" });
  const { published, budget } = await observe({ ...snapshot, seedTargets: [], treeSaplingTargets: rows });

  assert.deepEqual(published.treeSaplingTargets, rows);
  assert.equal(budget.withheldDistantSaplingTargets, 0);
  assert.equal(budget.withheldDistantSeedTargets, 0);
});

test("a withheld plantable tile is counted in the payload, not silently missing", async () => {
  // The refusal this bound could otherwise cause: a plan names a tile, the tile is absent from the
  // observation, and nothing says why. The count makes "not published" legible as "too far to matter".
  const { published } = await observe({
    ...snapshot,
    seedTargets: [],
    treeSaplingTargets: catalogue(40, { slot: 13, item: "(O)309" }),
  });
  const disclosed = published.observationBudget as Readonly<{
    withheldDistantSaplingTargets: number;
    withheldDistantSeedTargets: number;
  }>;

  assert.equal(disclosed.withheldDistantSaplingTargets, 40 - TARGETS_NAMED_PER_PLAN);
  assert.equal(disclosed.withheldDistantSeedTargets, 0, "a family that fit did not withhold anything");
});

test("the bound reports the NET bytes the model stops receiving", async () => {
  // The disclosure block itself costs payload bytes. A gross figure would overstate the saving by
  // exactly the size of the block that carries it - the same class of error as a ledger that counts
  // inserts but not deletes. The recipe family no longer contributes a saving at all (its rows are
  // copied through, reasons included), so the payload measured here also carries a catalogue the bound
  // really does shorten: a ledger that can only be non-zero when something else is withheld is still
  // the right ledger, but it would test nothing on the recipe fixture alone.
  const realized = { ...snapshot, treeSaplingTargets: catalogue(40, { slot: 13, item: "(O)309" }) };
  const { published, budget } = await observe(realized);

  assert.equal(
    budget.bytesRemoved,
    Buffer.byteLength(JSON.stringify(realized), "utf8") - Buffer.byteLength(JSON.stringify(published), "utf8"),
    "the reported saving must equal the measured payload difference",
  );
  assert.ok(budget.bytesRemoved > 0, "on a real-shaped payload with a catalogue, the bound must be a net saving");
  assert.equal(budget.elidedVillagerRows, 2);
});

test("an observation with nothing to bound is published unchanged and disclosed as no cost", async () => {
  const clean: Snapshot = {
    ...snapshot,
    villagerWhereabouts: [
      {
        targetId: "npc_relationship_abigail",
        npcName: "Abigail",
        displayName: "阿比盖尔",
        location: "Farm",
        x: 70,
        y: 20,
        inCurrentLocation: true,
      },
    ],
    craftingRecipeTargets: [
      { targetId: "Wood_Fence", displayName: "木栅栏", ingredientsAvailable: true, missingIngredients: [] },
    ],
    cookingRecipeTargets: [],
  };
  const { published, budget } = await observe(clean);

  // No disclosure block: a block that says "nothing was withheld" is pure cost on every clean
  // observation, and there is nothing for it to disclose.
  assert.equal("observationBudget" in published, false);
  assert.deepEqual(published.villagerWhereabouts, clean.villagerWhereabouts);
  assert.deepEqual(published.craftingRecipeTargets, clean.craftingRecipeTargets);
  assert.equal(budget.bytesRemoved, 0);
  assert.equal(budget.elidedVillagerRows, 0);
});

test("the action surface is described once per catalog revision, not on every observation", () => {
  // Measured 2026-10-27: `capabilities` (97 strings) and `enabledActionIds` (92) are 2634 of 2781 bytes on a
  // minimal snapshot - the largest single block in the payload, and it changes only when the Mod republishes.
  const surface = {
    capabilities: Array.from({ length: 97 }, (_, index) => `capability_${String(index)}`),
    enabledActionIds: Array.from({ length: 92 }, (_, index) => `action_${String(index)}`),
    catalogRevision: 7,
  };
  const base = {
    location: "Farm",
    tile: { x: 64, y: 15 },
    stamina: 270,
    health: 100,
    actionable: true,
  };
  const snapshot = { ...base, ...surface } as unknown as Snapshot;

  const first = boundObservedSnapshot(snapshot);
  assert.deepEqual(first.snapshot.capabilities, surface.capabilities, "the first observation describes the surface");
  assert.deepEqual(first.snapshot.enabledActionIds, surface.enabledActionIds);

  const again = boundObservedSnapshot(snapshot, 7);
  assert.equal("capabilities" in again.snapshot, false, "an unchanged surface is not re-described");
  assert.equal("enabledActionIds" in again.snapshot, false);
  assert.equal(again.snapshot.actionSurfaceUnchangedSinceRevision, 7, "the revision still travels with the omission");

  const republished = boundObservedSnapshot({ ...base, ...surface, catalogRevision: 8 } as unknown as Snapshot, 7);
  assert.deepEqual(
    republished.snapshot.capabilities,
    surface.capabilities,
    "a NEW revision must re-send the surface, or the model cannot act on it",
  );

  const saving =
    Buffer.byteLength(JSON.stringify(snapshot), "utf8") - Buffer.byteLength(JSON.stringify(again.snapshot), "utf8");
  assert.ok(saving > 1500, `the omission must be worth real bytes, saved ${String(saving)}`);
});
