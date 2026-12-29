import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { STARDEW_ACTION_ADAPTERS } from "./extensions/stardew/tools/action-registry.js";
import type { StardewBridgeConnection } from "./game-connection.js";
import { LOOKUP_SUBJECTS, MAX_AFFORDANCE_GROUPS } from "./game-lookup.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import type { ActionRegistration, Snapshot } from "./extensions/stardew/bridge/protocol.js";

const scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
} as const;

const snapshot: Snapshot = {
  revision: 41,
  location: "Farm",
  tile: { x: 5, y: 10 },
  discoveryRadius: 6,
  stamina: 268,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 1320,
  dayOfMonth: 6,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  cropTargets: [],
  wateringWhereabouts: [{ location: "Farm", needsWaterCount: 34, nearestX: 12, nearestY: 20 }],
  harvestWhereabouts: [{ location: "Farm", readyForHarvestCount: 3, nearestX: 14, nearestY: 21 }],
  inventoryItemFacts: [{ slot: 0, qualifiedItemId: "(O)380", displayName: "Iron Ore", stack: 12 }],
  chests: [
    {
      chestId: "chest_a",
      x: 8,
      y: 9,
      displayName: "Chest",
      isFridge: false,
      items: [{ slot: 0, qualifiedItemId: "(O)380", displayName: "Iron Ore", stack: 12 }],
    },
  ],
  chestsSummary: { chestCount: 1, itemCount: 1, fullCount: 0 },
  villagerWhereabouts: [
    {
      targetId: "npc_relationship_0123456789abcdef",
      npcName: "Abigail",
      displayName: "Abigail",
      location: "Town",
      x: 40,
      y: 12,
      inCurrentLocation: false,
    },
  ],
};

const snapshotWithMapFamilies: Snapshot = {
  ...snapshot,
  shopTargets: [
    {
      targetId: "shop_0123456789abcdef",
      shopId: "SeedShop",
      ownerName: "Pierre",
      location: "Farm",
      ownerTileX: 4,
      ownerTileY: 17,
      ownerInReach: false,
      stockCount: 1,
      stockItemIds: ["(O)472"],
      stockPrices: [{ qualifiedItemId: "(O)472", price: 20 }],
      opensAt: 540,
      closesAt: 1200,
    },
  ],
  otherFarmers: [
    {
      playerId: "1002",
      location: "Farm",
      x: 9,
      y: 9,
      name: "MockPlayer",
      facing: "left",
      heldQualifiedItemId: "none",
      heldDisplayName: "none",
      doing: "idle",
      emote: "none",
      hatDisplayName: "none",
      shirtDisplayName: "none",
      pantsDisplayName: "none",
      bootsDisplayName: "none",
      staminaBand: "normal",
      caughtDisplayName: "none",
      witnessedNpcEvents: [],
    },
  ],
};

/**
 * A connected session holding `admitted` as its authoritative snapshot. `observe` counts fresh solicitations.
 *
 * `registrations` and `capabilities` default to the empty surface, so a test that is not about the catalogue keeps the
 * smallest session that answers.
 */
function integration(
  admitted: Snapshot | null = snapshot,
  observeCalls: { count: number; looks?: string[] } = { count: 0 },
  surface: Readonly<{ registrations?: readonly ActionRegistration[]; capabilities?: readonly string[] }> = {},
) {
  const capabilities = surface.capabilities ?? [];
  const connection: StardewBridgeConnection & { observe: (look?: string) => Promise<Snapshot> } = {
    scope,
    module: {} as StardewBridgeConnection["module"],
    state: {
      connected: admitted !== null,
      sessionId: "session_01",
      capabilities,
      catalogRegistrations: surface.registrations ?? [],
      catalogRevision: 1,
      enabledActionIds: [],
      snapshot: admitted,
      latestReceipt: null,
      latestReasonCode: null,
    },
    observe: async (look?: string) => {
      observeCalls.count++;
      if (look !== undefined) observeCalls.looks?.push(look);
      return admitted ?? snapshot;
    },
  };
  return connection;
}

function lookupTool(connection: StardewBridgeConnection) {
  const tool = createStardewObservationTools(connection).find((candidate) => candidate.name === "stardew_look_up");
  assert.ok(tool, "stardew_look_up must be a constant mount beside stardew_observe");
  return tool;
}

async function ask(connection: StardewBridgeConnection, params: unknown) {
  const tool = lookupTool(connection);
  const result = await tool.execute("lookup_01", params, new AbortController().signal, () => {}, {} as never);
  const text = result.content[0];
  assert.ok(text !== undefined && text.type === "text", "a lookup answers in one text block");
  return { text: text.text, body: JSON.parse(text.text) as Record<string, any> };
}

/**
 * The tool is only worth its schema if the model can reach it: registered by name, with the subject closed to the table
 * this module answers from and the filter optional. The subject list is read back out of the schema, so a subject added to
 * `LOOKUP_SUBJECTS` without reaching the schema - or a schema advertising a subject the module refuses - fails here.
 */
test("stardew_look_up is registered with the subject table as its closed vocabulary", () => {
  const tool = lookupTool(integration());
  const schema = tool.parameters as {
    properties?: Record<string, { anyOf?: readonly { const?: string }[]; type?: string }>;
    required?: readonly string[];
    additionalProperties?: boolean;
  };
  const subjectSchema = schema.properties?.subject;
  const advertised = (subjectSchema?.anyOf ?? []).map((member) => member.const);
  assert.deepEqual(
    advertised,
    [...LOOKUP_SUBJECTS],
    "the schema must advertise exactly the subjects the module answers",
  );
  assert.deepEqual(schema.required, ["subject"]);
  assert.equal(schema.additionalProperties, false, "the arguments are closed: no argument the module does not read");
  assert.ok(schema.properties?.query !== undefined, "the filter is part of the schema, or no subject can be narrowed");
});

test("every subject answers through the tool and names the family it read", async () => {
  // A session that has read the Mod's catalogue: `affordances` groups the families that catalogue declares, so it can
  // only answer once the catalogue has been admitted, and every other subject is unaffected by it being there.
  const { registrations, capabilities } = liveSurface();
  const connection = integration(
    { ...snapshotWithMapFamilies, capabilities },
    { count: 0 },
    { registrations, capabilities },
  );
  const filters: Record<string, unknown> = { chests: "iron", inventory: "iron", npcs: "abi" };
  for (const subject of LOOKUP_SUBJECTS) {
    // `data` reads the game's own content tables through the bridge rather than this snapshot, and this fixture carries no
    // content-data reader; `game-lookup-data.test.ts` drives it end to end.
    if (subject === "data") continue;
    const { body } = await ask(connection, { subject, ...(subject in filters ? { query: filters[subject] } : {}) });
    assert.ok(typeof body.source?.family === "string", `${subject} must name its source family`);
    assert.equal(body.source.snapshotRevision, snapshot.revision, `${subject} must name the revision it describes`);
  }
});

/**
 * THE SUBJECT THE OWNER REMOVED STAYS REMOVED, AND THE SCHEMA IS WHERE THAT IS DECIDED.
 *
 * <p>
 * `my_work` answered "what have I done" from the Mod's Body Program journal and was called 8 times against 8,185
 * `stardew_plan_work` calls: when a plan enumerates a rectangle by coordinate, every tile answers `succeeded` or a
 * refusal by name, so her own plan and her own receipts already say which tiles are left. The subject answered that
 * question a third time, from three disagreeing sources (`worked` from the journal, `soil`/`blockers` from the last
 * snapshot, `unread` from a six-tile radius that ignored the rectangle she had just read).
 * </p>
 * <p>
 * The assertion is on the schema's OWN vocabulary rather than on a list written here, because the union is what the
 * provider validates a call against: a subject that survives in the union is one the model can still ask for and the
 * tool still has to answer. `since` goes with it - it scoped this subject's journal by day and nothing else reads
 * it, so leaving it in the schema would advertise a parameter no arm consumes.
 * </p>
 */
test("my_work is not in the subject vocabulary the schema admits, and the tool refuses it by name", async () => {
  const tool = lookupTool(integration());
  const schema = tool.parameters as {
    properties?: Record<string, { anyOf?: readonly { const?: string }[] }>;
  };
  const advertised = (schema.properties?.subject?.anyOf ?? []).map((member) => member.const);
  assert.equal(
    advertised.includes("my_work"),
    false,
    `the schema still admits my_work, so the tool must still answer it: the vocabulary is ${advertised.join(", ")}`,
  );
  assert.equal(
    schema.properties?.since,
    undefined,
    "`since` scoped this subject's journal by day and has no other reader, so the schema may not advertise it",
  );
  // The refusal comes from the vocabulary's own fallthrough, so a call the schema no longer admits is refused by name
  // rather than silently degraded into another subject.
  const { body } = await ask(integration(), { subject: "my_work" });
  assert.equal(
    body.refused,
    "unknown_subject:my_work",
    `the removed subject must be refused by name: ${JSON.stringify(body)}`,
  );
  assert.equal("answer" in body, false, "a removed subject cannot answer");
});

test("a lookup refreshes the world at entry, because it answers about the world as it is now", async () => {
  // THE OPPOSITE OF WHAT THIS USED TO PIN. It answered from whatever cache the event pump or the last manual observe had left,
  // and a companion that had just cleared a batch of trees then read the pre-clear world: `tile_target_absent`,
  // `grass_target_changed` and `seed_target_unavailable` on the very next call were all that same staleness. A lookup IS a
  // question about the world now, so it buys one observation at entry - exactly one, not one per subject.
  const calls = { count: 0, looks: [] as string[] };
  const { body } = await ask(integration(snapshot, calls), { subject: "crops" });
  assert.equal(calls.count, 1, "one observation at entry, and the answer is read from what it left behind");
  assert.deepEqual(calls.looks, ["full"]);
  assert.equal(body.source.family, "wateringWhereabouts");
});

test("live-body subjects (players, calendar) use light body sync and static data skips map census", async () => {
  const playersCalls = { count: 0, looks: [] as string[] };
  await ask(integration(snapshotWithMapFamilies, playersCalls), { subject: "players" });
  assert.deepEqual(playersCalls.looks, ["light"]);

  const calendarCalls = { count: 0, looks: [] as string[] };
  await ask(integration(snapshot, calendarCalls), { subject: "calendar" });
  assert.deepEqual(calendarCalls.looks, ["light"]);

  const dataCalls = { count: 0, looks: [] as string[] };
  const conn = integration(snapshot, dataCalls) as StardewBridgeConnection & {
    dataQuery?: (req: { table: string; key: string | null }) => Promise<unknown>;
  };
  conn.dataQuery = async () => ({
    status: "index",
    table: "FarmAnimals",
    population: 1,
    ids: ["Chicken"],
    row: null,
    detail: null,
  });
  await ask(conn, { subject: "data", table: "FarmAnimals" });
  assert.equal(dataCalls.count, 0, "static game data queries must not pay for a map snapshot");
});

test("a refresh that fails rides back in details, and the cached world is never passed off as current", async () => {
  const connection = integration(snapshot);
  connection.observe = async () => {
    throw new Error("bridge_disconnected");
  };
  const tool = lookupTool(connection);
  const result = await tool.execute(
    "lookup_02",
    { subject: "crops" },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  const details = result.details as Record<string, unknown>;
  assert.equal(
    details.refreshError,
    "bridge_disconnected",
    "the failure has to be readable, or the caller cannot tell the world from a dead bridge",
  );
});

test("a subject the snapshot does not carry answers source.family null through the tool", async () => {
  const { inventoryItemFacts: _dropped, ...withoutInventory } = snapshot;
  const { body } = await ask(integration(withoutInventory as Snapshot), { subject: "inventory", query: "ore" });
  assert.equal(body.source.family, null, "not looked must never be reported as an empty inventory");
  assert.equal(body.missingField, "inventoryItemFacts");
  assert.equal("rows" in body, false, "an empty list would be a claim about the world");
});

test("a session with no snapshot answers not-looked and names the reason code", async () => {
  const { body } = await ask(integration(null), { subject: "crops" });
  assert.equal(body.source.family, null);
  assert.equal(body.source.snapshotRevision, null);
  assert.equal(body.missingField, "snapshot");
});

test("a subject outside the table is refused with the derived list rather than answered", async () => {
  const { body } = await ask(integration(), { subject: "rocks" });
  assert.match(body.refused, /unknown_subject:rocks/u);
  assert.deepEqual(body.subjects, [...LOOKUP_SUBJECTS]);
  assert.equal(body.source.family, null);
});

/**
 * AFFORDANCES: WHAT CAN BE DONE HERE, NOW.
 *
 * <p>
 * Measured in a 48-minute live run: 15 of 104 published actions were attempted. Not because the companion was idle - it
 * called `stardew_plan_shape` 17 times - but because the only way to learn what was actionable was to read descriptors
 * one at a time and then compare them against the snapshot by hand. Nothing ever said "here, right now, these things can
 * be done", so 89 actions stayed invisible even when their target sat inside the 13x13 view.
 * </p>
 * <p>
 * The population of a group is DERIVED: the family is the `targetFamily` the Mod's own catalogue descriptor declares for
 * the action (the same declaration `tools/audit-stardew-discovery-channels.mjs`'s `TARGET_FIELD` verifies against the
 * wire), and the action set is `visibleActionsFromModCatalog` - the one visibility definition. This file contains no
 * list of kinds, families or actions of its own.
 * </p>
 */
function repoRoot(start: string): string {
  let directory = start;
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`repository root not found from ${start}`);
    directory = parent;
  }
}

const ROOT = repoRoot(dirname(fileURLToPath(import.meta.url)));

type CatalogAction = Readonly<{
  actionId: string;
  lifecycle: "published" | "live_verified" | "experimental";
  kind: "execution" | "read_only";
  targetFamily?: string;
  argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[] }>>;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }> | string;
  effect?: "read" | "write";
  postcondition?: string | Readonly<{ name: string }>;
}>;

/** The Mod's generated catalogue: the authority for which actions exist and which family each one reads. */
const CATALOG: readonly CatalogAction[] = JSON.parse(
  readFileSync(
    join(ROOT, "integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
    "utf8",
  ),
).actions;

/**
 * The same catalogue as the registrations the bridge admits: identity, lifecycle and the descriptor the Mod publishes for
 * the action, which is what `visibleActionsFromModCatalog` reads (descriptor-derived actions are admitted only when their
 * descriptor is the one the surface declares).
 */
function registrationsFromCatalog(actions: readonly CatalogAction[]): readonly ActionRegistration[] {
  return actions.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle,
      kind: "execution" as const,
      descriptor: Object.freeze({
        ...(action.argumentSchema === undefined ? {} : { argumentSchema: action.argumentSchema }),
        ...(action.outputFacts === undefined ? {} : { outputFacts: action.outputFacts }),
        ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
        ...(action.effect === undefined ? {} : { effect: action.effect }),
        ...(action.postcondition === undefined ? {} : { postcondition: action.postcondition }),
        ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
      }),
    }),
  );
}

/**
 * The farm the brief measured: three weeds, a rock, a machine and a farm animal, all inside the view.
 *
 * No chest and no crop tile, so the four kinds are the whole answer and every row of it can be asserted.
 */
function fourKindsFarm(): Snapshot {
  const { chests: _chests, chestsSummary: _summary, cropTargets: _crops, ...bare } = snapshot;
  return {
    ...bare,
    location: "Farm",
    tile: { x: 40, y: 10 },
    weedTargets: [0, 1, 2].map((index) => ({
      targetId: `weed_0123456789abcde${String(index)}`,
      location: "Farm",
      x: 40 + index,
      y: 9,
      health: 1,
    })),
    rockSourceTargets: [
      {
        targetId: "rock_0123456789abcdef",
        location: "Farm",
        x: 44,
        y: 9,
        qualifiedItemId: "(O)32",
        health: 1,
        displayName: "Stone",
      },
    ],
    machineTargets: [
      {
        targetId: "machine_0123456789abcdef",
        displayName: "Furnace",
        x: 43,
        y: 12,
        qualifiedItemId: "(BC)13",
        readyForHarvest: false,
        minutesUntilReady: 30,
      },
    ],
    petTargets: [
      {
        targetId: "farm_animal_0123456789abcdef",
        x: 46,
        y: 8,
        kind: "farm_animal",
        type: "White Chicken",
        friendship: 40,
        pettedToday: false,
        stationary: true,
        wasAutoPet: false,
      },
    ],
  };
}

/** The same farm with eight more kinds of target in view, which is more than one answer has room for. */
function busyFarm(): Snapshot {
  return {
    ...fourKindsFarm(),
    cropTargets: [
      {
        targetId: "harvest_0123456789abcdef",
        x: 41,
        y: 11,
        cropId: "24",
        qualifiedHarvestItemId: "(O)24",
        displayName: "Parsnip",
        regrowsAfterHarvest: false,
        readyForHarvest: true,
      },
    ],
    debrisTargets: [
      {
        targetId: "debris_0123456789abcdef",
        slot: 3,
        x: 45,
        y: 11,
        parentSheetIndex: 600,
        toolKind: "axe",
        requiredUpgradeLevel: 0,
        health: 2,
      },
    ],
    treeChopSourceTargets: [
      {
        targetId: "tree_0123456789abcdef",
        location: "Farm",
        x: 47,
        y: 13,
        treeType: "1",
        growthStage: 5,
        health: 1,
        stump: false,
        moss: false,
        tapped: false,
        hasSeed: false,
        shakenToday: false,
      },
    ],
    itemTargets: [
      {
        targetId: "item_0123456789abcdef",
        displayName: "Stone",
        x: 48,
        y: 12,
        kind: "item",
        qualifiedItemId: "(O)32",
        stack: 1,
      },
      {
        targetId: "forage_0123456789abcdef",
        x: 49,
        y: 11,
        kind: "forage",
        qualifiedItemId: "(O)18",
        stack: 1,
        displayName: "Daffodil",
      },
    ],
    seedTargets: [
      {
        targetId: "seed_tile_0123456789abcdef",
        slot: 2,
        x: 42,
        y: 13,
        qualifiedItemId: "(O)472",
        displayName: "Parsnip Seeds",
      },
    ],
    fertilizerTargets: [
      {
        targetId: "fertilizer_tile_0123456789abcdef",
        slot: 3,
        x: 43,
        y: 13,
        qualifiedItemId: "(O)369",
        displayName: "Basic Fertilizer",
      },
    ],
    grassTargets: [
      { targetId: "grass_0123456789abcdef", location: "Farm", x: 39, y: 8, grassType: 1, numberOfWeeds: 2 },
    ],
  };
}

/** The live capability set and registrations for every action the catalogued surface declares a target family for. */ function liveSurface(): {
  registrations: readonly ActionRegistration[];
  capabilities: readonly string[];
} {
  const registrations = registrationsFromCatalog(CATALOG);
  return { registrations, capabilities: registrations.map((entry) => entry.actionId) };
}

async function affordances(admitted: Snapshot) {
  const { registrations, capabilities } = liveSurface();
  const connection = integration({ ...admitted, capabilities }, { count: 0 }, { registrations, capabilities });
  return ask(connection, { subject: "affordances" });
}

test("affordances names the actions that have a target in view and the nearest target for each", async () => {
  const { body } = await affordances(fourKindsFarm());
  const groups = body.answer?.groups as readonly Record<string, any>[] | undefined;
  assert.ok(Array.isArray(groups), `affordances must answer groups, got ${JSON.stringify(body).slice(0, 400)}`);
  // Four kinds in view, four kinds in the answer, in the one deterministic order.
  assert.deepEqual(
    groups.map((group) => group.kind),
    ["weed", "machine", "pet", "rockSource"],
  );
  const byFamily = new Map(groups.map((group) => [group.family, group]));
  // The weed family is the one with three rows, so its count is the row count, not a per-tile guess.
  const weeds = byFamily.get("weedTargets");
  assert.ok(weeds !== undefined, `the three weeds in view must produce a group: ${JSON.stringify(groups)}`);
  assert.equal(weeds.count, 3);
  assert.equal(weeds.action, "cut_weeds");
  assert.deepEqual(weeds.actions, ["cut_weeds"]);
  // (40,10) is the actor's own tile, so the first weed published is the nearest one by Chebyshev distance.
  assert.equal(weeds.nearest.targetId, "weed_0123456789abcde0");
  assert.deepEqual({ x: weeds.nearest.x, y: weeds.nearest.y, tiles: weeds.nearest.tiles }, { x: 40, y: 9, tiles: 1 });
  // A family with three consumers names all of them and leads with the first the catalogue publishes.
  const machines = byFamily.get("machineTargets");
  assert.ok(machines !== undefined, "the furnace in view must produce a machine group");
  assert.deepEqual(machines.actions, ["machine_inspect", "machine_load", "machine_collect_output"]);
  assert.equal(machines.action, "machine_inspect");
  assert.equal(byFamily.get("petTargets")?.action, "pet_animal");
  assert.equal(byFamily.get("rockSourceTargets")?.action, "break_rock");
  // The container family's address is `chestId`, and the answer still names it: an id is what a caller dispatches with.
  const { body: withChest } = await affordances({
    ...fourKindsFarm(),
    chests: [{ chestId: "chest_a", x: 8, y: 9, displayName: "Chest", isFridge: false, items: [] }],
  });
  const chestGroup = (withChest.answer.groups as readonly Record<string, any>[]).find(
    (group) => group.family === "chests",
  );
  assert.equal(chestGroup?.nearest.targetId, "chest_a");
});

test("a session that publishes no target-bearing action says so, instead of blaming the world", async () => {
  // The farm has weeds, rock and machines in view; the SURFACE is what is empty here, and an answer that said "nothing
  // here" without saying which of the two was empty would send the next reader looking in the wrong place.
  const { body } = await ask(integration(busyFarm(), { count: 0 }, { registrations: [] }), { subject: "affordances" });
  assert.deepEqual(body.answer.groups, []);
  assert.match(body.answer.nothing_actionable_here, /surface/u);
});

test("nothing in view answers nothing_actionable_here rather than silence", async () => {
  const { registrations, capabilities } = liveSurface();
  // A world with no target of any declared family in it: still connected, still observed, nothing to do.
  const { chests: _chests, chestsSummary: _summary, ...bare } = snapshot;
  const untouched: Snapshot = { ...bare, capabilities, chests: [] };
  const empty = integration(untouched, { count: 0 }, { registrations, capabilities });
  const { body } = await ask(empty, { subject: "affordances" });
  assert.deepEqual(body.answer.groups, []);
  assert.equal(body.answer.omitted, 0);
  assert.match(body.answer.nothing_actionable_here, /target/u);
});

/**
 * The room `round90` stood in: nine counters published, Pierre's seed counter among them.
 *
 * Every counter publishes its tile as `ownerTileX`/`ownerTileY`, its stock ids and the price the menu charges for each -
 * the three facts the answer has to carry for `shop_purchase` to be callable at all.
 */
function shopRoom(): Snapshot {
  const { chests: _chests, chestsSummary: _summary, cropTargets: _crops, ...bare } = snapshot;
  return {
    ...bare,
    location: "SeedShop",
    tile: { x: 4, y: 12 },
    shopTargets: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({
      targetId: `shop_${String(index).padStart(16, "0")}`,
      shopId: index === 0 ? "SeedShop" : `Shop${String(index)}`,
      ownerName: index === 0 ? "Pierre" : "Robin",
      location: "SeedShop",
      ownerTileX: 3 + index,
      ownerTileY: 11,
      ownerInReach: index === 0,
      stockCount: 2,
      stockItemIds: ["(O)472", "(O)378"],
      stockPrices: [
        { qualifiedItemId: "(O)472", price: 50 },
        { qualifiedItemId: "(O)378", price: 80 },
      ],
    })),
  };
}

test("the shop answer reaches the model with a counter id, its tile and its price", async () => {
  const { body } = await affordances(shopRoom());
  const groups = body.answer.groups as readonly Record<string, any>[];
  const shop = groups.find((group) => group.family === "shopTargets");
  assert.ok(
    shop !== undefined,
    `nine published counters must produce a shop group: ${JSON.stringify(groups).slice(0, 400)}`,
  );
  assert.equal(shop.action, "shop_purchase");
  const nearest = (shop.counters as readonly Record<string, any>[])[0];
  // The id the action resolves, spelled the way the refusal spells it - and the tile to walk to, which the answer used to
  // report as null for a family that publishes one.
  assert.match(String(nearest?.targetId), /^shop_[0-9a-f]{16}$/u);
  assert.equal(nearest?.targetId, shop.nearest.targetId);
  assert.deepEqual({ x: nearest?.x, y: nearest?.y, tiles: nearest?.tiles }, { x: 3, y: 11, tiles: 1 });
  assert.deepEqual(nearest?.sells, [
    { qualifiedItemId: "(O)472", price: 50 },
    { qualifiedItemId: "(O)378", price: 80 },
  ]);
  // The shop id travels BESIDE the counter, as a name to recognise it by - `SeedShop` is not what a caller passes.
  assert.equal(nearest?.shopId, "SeedShop");
  // And it stays a question: naming the counters must not turn a lookup into a second observation.
  const { text } = await affordances(shopRoom());
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(bytes <= 2560, `the shop answer is ${String(bytes)} bytes; a question has to stay question-sized`);
});

test("a room that published no counters says so, instead of leaving the shop question unanswerable", async () => {
  // The frame the Mod sends when `shop_purchase` is advertised and no counter is published: every family the catalogue
  // declares is carried, measured-empty, EXCEPT `shopTargets`. This is the world the answer used to pass over in silence.
  const { body } = await affordances(advertisedWorldWithoutShops());
  assert.deepEqual(
    body.answer.notMeasured,
    ["shopTargets"],
    `an unpublished family must be named, and only the unpublished one: ${JSON.stringify(body.answer.notMeasured)}`,
  );
  assert.equal(body.answer.notMeasuredOmitted, 0);
  assert.equal(
    (body.answer.groups as readonly Record<string, any>[]).some((group) => group.family === "shopTargets"),
    false,
    "a family that was not published has no group, and no count of 0",
  );
});

/** Every target family the Mod's catalogue declares, carried and measured-empty, minus `shopTargets`. */
function advertisedWorldWithoutShops(): Snapshot {
  const families = new Set(CATALOG.map((action) => action.targetFamily).filter((family) => family !== undefined));
  const measured: Record<string, unknown> = {};
  for (const family of families) if (family !== "shopTargets") measured[family] = [];
  return { ...snapshot, ...measured } as Snapshot;
}

test("the answer is bounded, and every kind it dropped is counted", async () => {
  const farm = busyFarm();
  const declaredFamilies = new Set(CATALOG.map((action) => action.targetFamily).filter(Boolean));
  // Derived from the fixture itself: the families that are in view AND that some declared action consumes.
  const inView = Object.entries(farm).filter(
    ([field, value]) => declaredFamilies.has(field) && Array.isArray(value) && value.length > 0,
  ).length;
  assert.ok(
    inView > MAX_AFFORDANCE_GROUPS,
    `the fixture must put more kinds in view than the answer has room for, saw ${String(inView)}`,
  );
  const { body } = await affordances(farm);
  const groups = body.answer.groups as readonly unknown[];
  const omitted = body.answer.omitted as number;
  assert.equal(groups.length, MAX_AFFORDANCE_GROUPS, "the answer is capped");
  assert.equal(groups.length + omitted, inView, "nothing in view is dropped without being counted");
});

/**
 * Every action an affordance names must be one the action surface really declares AND one the Host really mounts, so a
 * family wired to a nonexistent or unmounted action cannot reach the model.
 *
 * Both populations are derived - the generated catalogue for the Mod's vocabulary, the adapter table for what the Host can
 * actually call - so this is not a list of actions, and it is the gate that goes red if a hand-written kind -> action
 * table is ever introduced beside the descriptor's own `targetFamily`.
 */
function groupsNamingUncallableActions(
  groups: readonly Record<string, any>[],
  declared: ReadonlySet<string>,
  mounted: ReadonlySet<string>,
) {
  return groups
    .flatMap((group) => (group.actions as readonly string[]).map((action) => ({ kind: group.kind, action })))
    .filter((entry) => !(declared.has(entry.action) && mounted.has(entry.action)));
}

test("every action an affordance names is declared by the surface and mounted by the Host", async () => {
  const declared = new Set(CATALOG.map((action) => action.actionId));
  const mounted = new Set(STARDEW_ACTION_ADAPTERS.map((adapter) => adapter.actionId));
  assert.ok(declared.size > 50, `the Mod's catalogue must have been read (found ${String(declared.size)} actions)`);
  assert.ok(mounted.size > 50, `the Host's mount table must have been read (found ${String(mounted.size)} actions)`);
  const { body } = await affordances(busyFarm());
  const groups = body.answer.groups as readonly Record<string, any>[];
  const named = groups.flatMap((group) => group.actions as readonly string[]);
  assert.ok(named.length > 0, "the busy farm must name at least one action");
  const uncallable = groupsNamingUncallableActions(groups, declared, mounted);
  assert.deepEqual(
    uncallable,
    [],
    `an affordance naming an action the surface does not declare or the Host does not mount is an action the model cannot
call: ${JSON.stringify(uncallable)}`,
  );
  // Falsifier: the same check on a group naming an action neither side holds must report it by name.
  const fabricated = [{ kind: "weed", actions: ["cut_weeds", "ghost_action"] }];
  assert.deepEqual(groupsNamingUncallableActions(fabricated, declared, mounted), [
    { kind: "weed", action: "ghost_action" },
  ]);
});

test("a farm answer is a question-sized payload, not a second observation", async () => {
  // `stardew_observe` is ~6.9k tokens on a real farm. This is the answer that replaces reading 104 descriptors by hand and
  // comparing each family against the snapshot, so it has to stay cheap enough to ask on every plan step: ten kinds at
  // the cap measure 2015 bytes, and the ceiling leaves room for longer ids without becoming an observation.
  const { text } = await affordances(busyFarm());
  const bytes = Buffer.byteLength(text, "utf8");
  assert.equal(
    bytes <= 2560,
    true,
    `the affordance answer is ${String(bytes)} bytes; a question must stay question-sized`,
  );
});

test("a typical answer is a question-sized payload, not a second observation", async () => {
  // The point of a bounded answer: the model can afford to ask this mid-plan. An observation is 800-1500 tokens, so a
  // lookup that costs a kilobyte has already failed at being a question.
  const { text } = await ask(integration(), { subject: "crops" });
  const bytes = Buffer.byteLength(text, "utf8");
  assert.equal(bytes <= 1024, true, `the crops answer is ${String(bytes)} bytes; a lookup must stay question-sized`);
  // Falsifier in the same shape: the same subject on a farm whose whole-map summaries are empty still answers, and does
  // not pad itself up to a floor.
  const { text: emptyText } = await ask(integration({ ...snapshot, wateringWhereabouts: [], harvestWhereabouts: [] }), {
    subject: "crops",
  });
  assert.equal(
    Buffer.byteLength(emptyText, "utf8") < bytes,
    true,
    "an empty farm must not answer larger than a busy one",
  );
});

test("stardew_look_up shops enriches sells with Object display names through the content-data reader", async () => {
  const connection = integration(snapshotWithMapFamilies, { count: 0 });
  const asked: string[] = [];
  (connection as unknown as { dataQuery: (request: { table: string; key: string }) => Promise<unknown> }).dataQuery =
    async (request) => {
      asked.push(`${request.table}:${request.key}`);
      return {
        status: "row",
        table: request.table,
        population: 807,
        ids: null,
        row: {
          id: request.key,
          fields: {
            name: "Parsnip Seeds",
            displayName: "[LocalizedText Strings\\Objects:472]",
          },
        },
      };
    };
  const { body } = await ask(connection, { subject: "shops" });
  const rows = body.answer.rows as readonly {
    sells: readonly { qualifiedItemId: string; price: number; displayName: string | null }[];
  }[];
  assert.deepEqual(asked, ["Objects:472"]);
  assert.deepEqual(rows[0]?.sells, [{ qualifiedItemId: "(O)472", price: 20, displayName: "Parsnip Seeds" }]);
  assert.match(String(rows[0] ? JSON.stringify(body) : ""), /displayName/u);
});
