import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { STARDEW_DECOMPILE_ROOT_RELATIVE_PATH } from "../../../../packages/stardew-tooling/src/stardew-decompile-root.mjs";
import { repositoryRoot } from "../../../../tools/lib/repository-root.mjs";
import {
  addressabilityCoverage,
  collectionCoverage,
  consumptionCoverage,
  fieldLevelCoverage,
  handlerFieldReads,
  loadConsumptionSources,
  locationCollectionPopulation,
  modMethodBodies,
  modRowFields,
  OBSERVATION_BASELINE_PATH,
  observationQuadrants,
  observeActionGaps,
  postconditionMutationCoverage,
  publicationGateCoverage,
  publicationGates,
  publishedRowFields,
  publishedSnapshotSurface,
  reconcile,
  sceneBuildings,
  sceneLegality,
  scenePaving,
  sceneTileVocabulary,
  snapshotParameterOrder,
  tileChannelCoverage,
  tileQuestionVocabulary,
  tileTripleId,
  writeObservationSummary,
} from "../src/analysis/stardew-action-inventory-reconciliation.mjs";
import { parseDiscoveries } from "../src/analysis/stardew-mod-csharp-source.mjs";

const DECOMPILE_ROOT = join(repositoryRoot(import.meta.url), ...STARDEW_DECOMPILE_ROOT_RELATIVE_PATH.split("/"));
const DECOMPILE_ROOT_ABSENT = existsSync(DECOMPILE_ROOT)
  ? false
  : `stardew_decompile_root_missing: ${DECOMPILE_ROOT}`;

/**
 * Falsifier suite for the observation-gap sections of the action-inventory reconciliation.
 *
 * The claim under test is narrow and specific: "the engine holds something, an action needs it, and no
 * snapshot family publishes it" is answered by a derivation, not by a list in the tool. Each case
 * below is one way that claim could be false - a collection the fabricated Mod does not read, a
 * channel it does read, an action whose target no family carries, and a ratchet entry that outlived
 * its subject.
 *
 * The real tree is measured once at the bottom, with a floor for every section, so the report cannot
 * pass by measuring nothing.
 */

/** The decompiled shape the sections read: one collection member, and the two tile channels. */
const GAME_LOCATION = `
public class GameLocation
{
	public readonly NetCollection<Building> buildings;
	public readonly NetVector2Dictionary<Object, NetRef<Object>> objects;
	public readonly NetCollection<Furniture> furniture;
	public readonly NetLongDictionary<FarmAnimal, NetRef<FarmAnimal>> animals;
	public OverlaidDictionary Objects
	{
		get
		{
			return objects;
		}
	}

	public virtual void SortLayers()
	{
		frontLayers.Clear();
		Dictionary<string, List<KeyValuePair<Layer, int>>> dictionary = new Dictionary<string, List<KeyValuePair<Layer, int>>>();
		dictionary["Back"] = backgroundLayers;
		dictionary["Buildings"] = buildingLayers;
		dictionary["Front"] = frontLayers;
	}

	public string getTileProperty(int x, int y)
	{
		if (!isOutdoors.Value && doesTileHaveProperty(x, y, "Action", "Buildings") == "kitchen")
		{
			return null;
		}
		return doesTileHaveProperty(x, y, "TouchAction", "Back");
	}
}
`;

const GAME1 = `
public static IList<GameLocation> locations;
`;

const MINE_SHAFT = `
public class MineShaft
{
	public override bool checkAction(Location tileLocation, xTile.Dimensions.Rectangle viewport, Farmer who)
	{
		switch (getTileIndexAt(tileLocation, "Buildings", "mine"))
		{
		case 115:
			return true;
		}
		return base.checkAction(tileLocation, viewport, who);
	}
}
`;

const DECOMPILED = Object.freeze({
  "GameLocation.cs": GAME_LOCATION,
  "Game1.cs": GAME1,
  "MineShaft.cs": MINE_SHAFT,
});

/** A Mod source holding exactly the bodies a case needs. */
function fixture(bodies, path = "integrations/stardew/farmhandexecutioncontroller.fixture.cs") {
  return [{ path, source: `internal static class Fixture\n{\n${bodies.join("\n")}\n}\n` }];
}

const DISCOVER_OBJECTS_ONLY = `    private static IReadOnlyList<BridgeRockSourceTarget> DiscoverRockSourceTargets(Farmer player)
    {
        GameLocation? location = player.currentLocation;
        return location.objects.Pairs.Select(pair => new BridgeRockSourceTarget("id", location.NameOrUniqueName, 0, 0, "(O)2", "Stone", 1)).ToArray();
    }`;

/** A published snapshot surface: one family, one row type with three fields. */
const MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeWorldObjectTarget>? WorldObjectTargets = null
);

public sealed record BridgeWorldObjectTarget(string TargetId, string Location, int X, int Y);
`;

const SURFACE = Object.freeze({
  actions: [
    { actionId: "place_owned_object", kind: "execution", argumentSchema: { expectedTargetId: { type: "string" } } },
    { actionId: "observe_scene", kind: "read_only", argumentSchema: {} },
  ],
});

const EMPTY_BASELINE = Object.freeze({ schema: "gamebuddy-stardew-observation-gap-baseline/v1", entries: [] });

/**
 * The wire schema, fabricated to match the fabricated Mod: one family per case, and the row fields the
 * section reads its verdict from. `publishedRowFields` resolves a family through its own `items.$ref`, so
 * this fixture is the same shape the real `protocol/bridge-v1.schema.json` has.
 */
const SCHEMA = Object.freeze({
  $defs: {
    snapshot: {
      properties: {
        worldObjectTargets: { type: "array", items: { $ref: "#/$defs/worldObjectTarget" }, maxItems: 48 },
      },
    },
    worldObjectTarget: { properties: { targetId: {}, location: {}, x: {}, y: {} } },
  },
});

/**
 * The Host's consumer inventory, fabricated: one family read only through a tool description.
 *
 * The cases below measure collections, channels, addressability, postconditions or gates, so the
 * consumption section must be handed an inventory that says "this family is read" - otherwise every
 * case would also be a case about F, and its finding list would say so.
 */
const CONSUMPTION_FIXTURE = Object.freeze({
  inventory: `
export const REQUIRED_PROJECTED_KEYS = Object.freeze([
  "timeOfDay",
]);

const UNPROJECTED_OBSERVED_FAMILIES = Object.freeze([
  "worldObjectTargets",
  "chests",
]);

const WITHHELD_SCALAR_KEYS: Readonly<Record<string, string>> = Object.freeze({
  acceptedDailyQuest:
    "a planning flag that changes once a day",
});

export const PROJECTION_SOURCES = Object.freeze([
  "host/src/fact-brief.ts",
  "host/src/extensions/stardew/bridge/snapshot-projection.ts",
]);
`,
  tools: "Copy the expectedTargetId from the worldObjectTargets entries of the MOST RECENT observe result.",
  perTurnFields: new Set(),
  projectionSources: new Map([
    ["host/src/fact-brief.ts", ""],
    ["host/src/extensions/stardew/bridge/snapshot-projection.ts", ""],
  ]),
});

function observe(overrides = {}) {
  return observeActionGaps({
    sources: fixture([DISCOVER_OBJECTS_ONLY]),
    decompiled: DECOMPILED,
    // The named-type half of the collection test (`Inventory : IList<Item>`) needs the decompiled tree; the
    // fixtures declare their collection types locally, so an empty index is the fixture's own statement and
    // keeps this suite runnable on a checkout without `ref/external`.
    collectionTypes: new Set(),
    surface: SURFACE,
    models: MODELS,
    schema: SCHEMA,
    baseline: EMPTY_BASELINE,
    targetField: { place_owned_object: "WorldObjectTargets" },
    consumption: CONSUMPTION_FIXTURE,
    // The fixture engine is a three-member subset of the real file, so the draw-order declarations the real tree
    // records would all read as stale against it. An empty table is the fixture's own statement about its engine.
    sceneWithheld: Object.freeze({}),
    ...overrides,
  });
}

test("the collection population is derived from the decompiled type, not from a list here", () => {
  const population = locationCollectionPopulation({ gameLocation: GAME_LOCATION, game1: GAME1 });

  assert.deepEqual(
    population.map((entry) => entry.id),
    ["buildings", "objects", "furniture", "animals", "Game1.locations"],
  );
});

/**
 * The actor's own members, in the shapes the type test has to tell apart: the pack behind an `Inventory`
 * (a named type that declares `IList<Item>`), a replicated string dictionary, a single-object holder, a
 * STATIC collection, and a method whose parameter list names a `List`.
 */
const FARMER = `
public class Farmer
{
	public readonly NetRef<Inventory> netItems = new NetRef<Inventory>(new Inventory());
	public readonly NetStringDictionary<Friendship, NetRef<Friendship>> friendshipData = new NetStringDictionary<Friendship, NetRef<Friendship>>();
	public readonly NetRef<Horse> mount = new NetRef<Horse>();
	public static Dictionary<int, HairStyleMetadata> hairStyleMetadata = new Dictionary<int, HairStyleMetadata>();

	public Inventory Items => netItems.Value;

	public void ShowPagedResponses(string prompt, List<KeyValuePair<string, string>> responses, bool autoSelectSingleChoice = false)
	{
	}
}
`;

/** `Game1`'s statics are the world: the location list, a content cache and a scheduling queue. */
const GAME1_WORLD = `
public static IList<GameLocation> locations;
public static IDictionary<string, ObjectData> objectData = new Dictionary<string, ObjectData>();
public static Queue<Action> morningQueue = new Queue<Action>();
`;

const GAME_LOCATION_WORLD = `
public class GameLocation
{
	public readonly NetCollection<Building> buildings;
	public static IList<string> defaultCrabPotFishTypes;
}
`;

/** A discovery that reads the PACK, so the pack is read and its sibling on the same actor is not. */
const DISCOVER_PACK = `    internal static IReadOnlyList<BridgeInventoryItemFact> DiscoverInventoryItemFacts(Farmer player)
    {
        return player.Items.Select((item, slot) => new BridgeInventoryItemFact("id", slot, "(O)1", "Stone")).ToArray();
    }`;

/** `Inventory : IList<Item>` - the one type fact that makes the pack a collection. */
const INVENTORY_SOURCE = `public class Inventory : INetObject<NetFields>, IList<Item>, ICollection<Item> { }`;

test("the collection population reaches the actor: the pack is in it, a member nothing reads reds", () => {
  const collectionTypes = new Set(["Inventory"]);
  const population = locationCollectionPopulation({
    gameLocation: GAME_LOCATION_WORLD,
    farmer: FARMER,
    game1: GAME1_WORLD,
    collectionTypes,
  });
  const ids = population.map((entry) => entry.id);

  // The defect this population was widened for: the pack is attached to the PLAYER, and a population derived
  // from `GameLocation` alone cannot see it. `Inventory` names no container genus in its own declaration, so the
  // type fact comes from the type's base list (`INVENTORY_SOURCE`), not from a name in this file.
  assert.ok(ids.includes("Farmer.Items"), `population: ${ids.join(", ")}`);
  assert.equal(population.find((entry) => entry.id === "Farmer.Items").type, "Inventory");
  assert.match(population.find((entry) => entry.id === "Farmer.Items").evidence, /^Farmer\.cs:\d+$/u);

  // `Game1`'s statics are the world map and its caches; a `Farmer`'s statics are class data, and a single-object
  // holder (`NetRef<Horse>`) is not a collection at all.
  assert.ok(ids.includes("Game1.locations"));
  assert.ok(ids.includes("Game1.objectData"));
  assert.ok(ids.includes("Game1.morningQueue"));
  assert.ok(!ids.includes("Farmer.hairStyleMetadata"), "a Farmer's static collection is class data, not its state");
  assert.ok(!ids.includes("GameLocation.defaultCrabPotFishTypes"));
  assert.ok(!ids.includes("Farmer.mount"), "a `NetRef<Horse>` holds one object");
  // A method's parameter list names a `List`, and a declaration is not a member.
  assert.ok(!ids.includes("Farmer.autoSelectSingleChoice"), `population: ${ids.join(", ")}`);

  const rows = collectionCoverage({ discoveries: parseDiscoveries(fixture([DISCOVER_PACK])), population });
  const pack = rows.find((row) => row.id === "Farmer.Items");
  assert.deepEqual(pack.readers, ["DiscoverInventoryItemFacts"], "the pack is read by a publisher, so it is not a gap");
  assert.equal(rows.find((row) => row.id === "Farmer.friendshipData").readBy, 0);

  const report = observe({
    sources: fixture([DISCOVER_PACK]),
    decompiled: { ...DECOMPILED, "GameLocation.cs": GAME_LOCATION_WORLD, "Farmer.cs": FARMER, "Game1.cs": GAME1_WORLD },
    collectionTypes,
  });
  const codes = report.findings.filter((finding) => finding.kind === "collection").map((finding) => finding.code);
  assert.ok(codes.includes("collection_never_read:Farmer.friendshipData"), codes.join(", "));
  assert.ok(!codes.includes("collection_never_read:Farmer.Items"), "a read collection is not a finding");
  assert.match(
    report.findings.find((finding) => finding.code === "collection_never_read:Farmer.friendshipData").detail,
    /Farmer\.cs:\d+/u,
    "the finding carries the declaration line the reader has to open",
  );
});

test("a discovery that reads objects but not furniture reports the furniture collection", () => {
  const population = locationCollectionPopulation({ gameLocation: GAME_LOCATION, game1: GAME1 });
  const rows = collectionCoverage({ discoveries: parseDiscoveries(fixture([DISCOVER_OBJECTS_ONLY])), population });

  assert.deepEqual(
    rows.filter((row) => row.readBy === 0).map((row) => row.id),
    ["buildings", "furniture", "animals", "Game1.locations"],
  );
  const report = observe();
  assert.deepEqual(
    report.collections.neverRead,
    ["buildings", "furniture", "animals", "Game1.locations"],
  );
  assert.ok(
    report.findings.some((finding) => finding.code === "collection_never_read:furniture"),
    "the furniture collection is invisible and the report must name it",
  );
});

test("a source that reads the tile Action property does not report that channel", () => {
  const readBoth = fixture([
    `    private static string? ReadAction(GameLocation location, int x, int y) => location.doesTileHaveProperty(x, y, "Action", "Buildings");`,
    `    private static string? ReadBuildingsIndex(GameLocation location, int x, int y) => location.map?.GetLayer("Buildings")?.Tiles[x, y]?.TileIndex.ToString();`,
  ]);
  const coverage = tileChannelCoverage({ sources: readBoth, decompiled: DECOMPILED });
  assert.deepEqual(
    coverage.rows.map((row) => [row.id, row.readBy]),
    [["Action", 1], ["TouchAction", 0], ["Buildings", 1], ["Front", 0]],
  );
  const report = observe({ sources: readBoth });
  assert.deepEqual(report.tileChannels.neverRead, ["TouchAction", "Front"]);
  assert.ok(report.findings.some((finding) => finding.code === "tile_channel_never_read:TouchAction"));
  assert.ok(!report.findings.some((finding) => finding.code === "tile_channel_never_read:Action"));
});

test("a channel named only in a comment is not a read, and a channel the engine lost is named", () => {
  const commented = fixture([
    `    // reads location.doesTileHaveProperty(x, y, "Action", "Buildings") once, in a comment`,
    `    private static string? Nothing(GameLocation location) => null;`,
  ]);
  const report = observe({ sources: commented });
  assert.deepEqual(report.tileChannels.neverRead, ["Action", "TouchAction", "Buildings", "Front"]);

  const drifted = observe({
    decompiled: { ...DECOMPILED, "MineShaft.cs": "public class MineShaft { }" },
  });
  assert.ok(
    drifted.findings.some((finding) => finding.code === "tile_channel_not_in_engine:Buildings"),
    "the Buildings channel declares MineShaft.checkAction as its engine site; losing it must be named",
  );
});

test("an action that names a target and publishes no family is reported", () => {
  const surface = {
    actions: [
      { actionId: "place_owned_object", kind: "execution", argumentSchema: { expectedTargetId: { type: "string" } } },
      { actionId: "rotate_furniture", kind: "execution", argumentSchema: { x: { type: "integer" }, y: { type: "integer" } } },
      { actionId: "deposit_silo_hay", kind: "execution", argumentSchema: { expectedTargetId: { type: "string" } } },
      { actionId: "observe_scene", kind: "read_only", argumentSchema: { expectedTargetId: { type: "string" } } },
    ],
  };
  const published = new Set(
    publishedSnapshotSurface(MODELS).families.map((family) => family.field.toLowerCase()),
  );
  const coverage = addressabilityCoverage({
    surface,
    targetField: { place_owned_object: "WorldObjectTargets" },
    published,
  });

  // `rotate_furniture` carries its target as `x`/`y` and owes no family: the coordinates ARE the address. The action
  // that owes one is the one copying an opaque id, and only that one is red.
  assert.deepEqual(
    coverage.rows.map((row) => [row.actionId, row.family]),
    [
      ["place_owned_object", "WorldObjectTargets"],
      ["rotate_furniture", null],
      ["deposit_silo_hay", null],
    ],
  );
  assert.deepEqual(
    coverage.findings.map((finding) => finding.code),
    ["action_without_addressable_family:deposit_silo_hay"],
  );

  // The surface's own `targetFamily` is the second authority; when it names a family the action has one.
  const viaSurface = addressabilityCoverage({
    surface: {
      actions: [
        {
          actionId: "rotate_furniture",
          kind: "execution",
          targetFamily: "worldObjectTargets",
          argumentSchema: { expectedTargetId: { type: "string" } },
        },
      ],
    },
    targetField: {},
    published,
  });
  assert.deepEqual(viaSurface.findings, []);
  assert.equal(viaSurface.rows[0].family, "worldObjectTargets");

  // Two authorities naming different families is a finding, not a silent winner.
  const disagreeing = addressabilityCoverage({
    surface: {
      actions: [
        {
          actionId: "place_owned_object",
          kind: "execution",
          targetFamily: "chests",
          argumentSchema: { expectedTargetId: { type: "string" } },
        },
      ],
    },
    targetField: { place_owned_object: "WorldObjectTargets" },
    published,
  });
  assert.deepEqual(disagreeing.findings.map((finding) => finding.code), ["addressable_family_disagrees:place_owned_object"]);
});

const HANDLER = `internal sealed class FixtureActionHandler
{
    private LocalExecutionReceipt? Resolve(FarmhandActionRequest request) => request.ActionId switch
    {
        "rotate_furniture" => this.executions.RequestLocalRotateFurniture(request.RequestId, (int)(request.Args.X ?? 0), (int)(request.Args.Y ?? 0)),
        _ => null,
    };
}
`;

const CONTROLLER = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalRotateFurniture(string requestId, int targetX, int targetY)
    {
        return this.ExecuteRotateFurniture(requestId, targetX, targetY);
    }

    private LocalExecutionReceipt ExecuteRotateFurniture(string requestId, int targetX, int targetY)
    {
        GameLocation location = Game1.player.currentLocation;
        location.furniture[0].rotation.Value = 1;
        this.revision++;
        return null;
    }
}
`;

test("a handler mutation no published row carries is reported, and the ratchet records it once", () => {
  const sources = [
    ...fixture([DISCOVER_OBJECTS_ONLY]),
    ...fixture([HANDLER], "integrations/stardew/Handlers/FixtureActionHandler.cs"),
    ...fixture([CONTROLLER], "integrations/stardew/farmhandexecutioncontroller.fixture.cs"),
  ];
  const vocabulary = publishedSnapshotSurface(MODELS).vocabulary;
  const mutations = postconditionMutationCoverage({ sources, vocabulary });

  assert.deepEqual(
    mutations.map((mutation) => [mutation.id, mutation.member, mutation.published]),
    [["rotate_furniture:rotation", "rotation", false]],
  );

  const reported = observe({ sources });
  assert.deepEqual(
    reported.findings.filter((finding) => !finding.kind.startsWith("scene_")).map((finding) => finding.code),
    [
    "collection_never_read:buildings",
    "collection_never_read:furniture",
    "collection_never_read:animals",
    "collection_never_read:Game1.locations",
    "tile_channel_never_read:Action",
    "tile_channel_never_read:TouchAction",
    "tile_channel_never_read:Buildings",
    "tile_channel_never_read:Front",
    "mutation_not_observable:rotate_furniture:rotation",
    ],
  );

  const baselined = observe({
    sources,
    baseline: {
      schema: "gamebuddy-stardew-observation-gap-baseline/v1",
      entries: [
        { kind: "mutation", id: "rotate_furniture:rotation", reason: "measured: the piece's rotation is not published" },
      ],
    },
  });
  assert.ok(!baselined.findings.some((finding) => finding.code.startsWith("mutation_not_observable")));
});

test("a baseline entry whose subject is now read fails as stale, and an unexplained one is a finding", () => {
  const baselined = observe({
    baseline: {
      schema: "gamebuddy-stardew-observation-gap-baseline/v1",
      entries: [
        { kind: "collection", id: "objects", reason: "recorded when nothing read the object layer" },
        { kind: "collection", id: "furniture", reason: "recorded as debt" },
        { kind: "collection", id: "animals" },
      ],
    },
  });

  assert.ok(
    baselined.findings.some((finding) => finding.code === "stale_baseline_entry:collection:objects"),
    "objects is read now, so its baseline entry must be deleted",
  );
  assert.ok(
    !baselined.findings.some((finding) => finding.code === "collection_never_read:furniture"),
    "a baselined collection is excused",
  );
  assert.ok(
    baselined.findings.some((finding) => finding.code === "baseline_entry_unexplained:collection:animals"),
    "a silent exception is not a ratchet",
  );
  assert.ok(
    !baselined.findings.some((finding) => finding.code === "baseline_entry_unknown_subject:collection:furniture"),
    "furniture is still unread, so its entry names a real subject",
  );
});

/**
 * The roster the Mod publishes is not also a collection the committed baseline excuses.
 *
 * WHY THIS CASE EXISTS (2026-11-25). `5e23e87b` made `DiscoverOtherFarmers` read `Game1.otherFarmers` and publish
 * `otherFarmers` on every turn, and left the entry that said the collection was invisible - "this surface has one
 * embodied actor and the companion is not a farmer". The report named it
 * (`stale_baseline_entry:collection:Game1.otherFarmers`) and the entry is deleted. Both readings are pinned here: the
 * committed table now excuses only collections no `Discover*` reads, and putting that one entry back is red by name.
 */
test("a collection a discovery publishes is not excused, and re-adding its entry reds it by name", { skip: DECOMPILE_ROOT_ABSENT }, () => {
  const report = observeActionGaps({});
  assert.ok(
    report.collections.read.includes("Game1.otherFarmers"),
    "DiscoverOtherFarmers reads Game1.otherFarmers, so the roster is published rather than invisible",
  );
  assert.deepEqual(
    report.ungranted.map((finding) => finding.code),
    [],
    "the committed baseline excuses only collections nothing reads; a stale entry fails here by its own name",
  );

  const committed = JSON.parse(readFileSync(join(repositoryRoot(import.meta.url), OBSERVATION_BASELINE_PATH), "utf8"));
  const reintroduced = observeActionGaps({
    baseline: {
      ...committed,
      entries: [
        ...committed.entries,
        { kind: "collection", id: "Game1.otherFarmers", reason: "recorded when the roster was invisible" },
      ],
    },
  });
  assert.deepEqual(
    reintroduced.ungranted.map((finding) => finding.code),
    ["stale_baseline_entry:collection:Game1.otherFarmers"],
    "the re-added entry is the only difference from the committed table, so it is the only finding",
  );
});

test("a mutation that no longer exists, or whose member is now published, is stale", () => {
  const models = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeWorldObjectTarget>? WorldObjectTargets = null
);

public sealed record BridgeWorldObjectTarget(string TargetId, string Location, int X, int Y, int Rotation);
`;
  const sources = [
    ...fixture([DISCOVER_OBJECTS_ONLY]),
    ...fixture([HANDLER], "integrations/stardew/Handlers/FixtureActionHandler.cs"),
    ...fixture([CONTROLLER], "integrations/stardew/farmhandexecutioncontroller.fixture.cs"),
  ];
  const publishedNow = observe({
    sources,
    models,
    baseline: {
      schema: "gamebuddy-stardew-observation-gap-baseline/v1",
      entries: [{ kind: "mutation", id: "rotate_furniture:rotation", reason: "recorded before rotation was published" }],
    },
  });
  assert.ok(
    publishedNow.findings.some((finding) => finding.code === "stale_baseline_entry:mutation:rotate_furniture:rotation"),
    "rotation is a published row field now",
  );

  const gone = observe({
    baseline: {
      schema: "gamebuddy-stardew-observation-gap-baseline/v1",
      entries: [{ kind: "mutation", id: "rotate_furniture:parentSheetIndex", reason: "recorded for a mutation that was removed" }],
    },
  });
  assert.ok(gone.findings.some((finding) => finding.code === "stale_baseline_entry:mutation:rotate_furniture:parentSheetIndex"));
  assert.ok(
    !gone.findings.some(
      (finding) => finding.code === "baseline_entry_unknown_subject:mutation:rotate_furniture:parentSheetIndex",
    ),
    "a mutation entry is judged by the mutation section, not by the subject lookup",
  );
});

const HAND_SWAP = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalTalkToNpc(string requestId)
    {
        return this.ExecuteTalkToNpc(requestId);
    }

    private LocalExecutionReceipt ExecuteTalkToNpc(string requestId)
    {
        int previousSlot = Game1.player.CurrentToolIndex;
        Game1.player.CurrentToolIndex = FindEmptyHandSlot(Game1.player);
        Game1.player.CurrentToolIndex = previousSlot;
        return null;
    }
}
`;

const HAND_SWAP_HANDLER = `internal sealed class FixtureActionHandler
{
    private LocalExecutionReceipt? Resolve(FarmhandActionRequest request) => request.ActionId switch
    {
        "talk_to_npc" => this.executions.RequestLocalTalkToNpc(request.RequestId),
        _ => null,
    };
}
`;

/** The published slot the hand-swapping handlers mutate, beside the one family the fixture Mod discovers. */
const HAND_MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeWorldObjectTarget>? WorldObjectTargets = null,
    int? CurrentToolSlot = null
);

public sealed record BridgeWorldObjectTarget(string TargetId, string Location, int X, int Y);
`;

/**
 * D - one member, published under a different name.
 *
 * Nineteen handlers select the tool slot the native call needs and put it back, and `Farmer.CurrentToolIndex` is
 * published as the top-level `currentToolSlot`. Seventeen of them carried a baseline entry each, all saying that name
 * matching could not see the pair; the declared alias replaces the list. Both directions are asserted, because a
 * mapping that excuses everything is worse than the seventeen entries: a slot the snapshot does not publish is still a
 * finding, and the row vocabulary alone still cannot see the alias.
 */
test("the actor's active tool slot is carried by `currentToolSlot`, so a hand swap is observable", () => {
  const sources = [
    ...fixture([DISCOVER_OBJECTS_ONLY]),
    ...fixture([HAND_SWAP_HANDLER], "integrations/stardew/Handlers/FixtureActionHandler.cs"),
    ...fixture([HAND_SWAP]),
  ];
  const published = publishedSnapshotSurface(HAND_MODELS);
  assert.deepEqual(
    postconditionMutationCoverage({ sources, vocabulary: published.vocabulary, fields: published.fields }).map(
      (mutation) => [mutation.id, mutation.published],
    ),
    [["talk_to_npc:CurrentToolIndex", true]],
  );

  const withoutSnapshotFields = publishedSnapshotSurface(HAND_MODELS.replace("    int? CurrentToolSlot = null\n", ""));
  assert.deepEqual(
    postconditionMutationCoverage({ sources, vocabulary: withoutSnapshotFields.vocabulary }).map(
      (mutation) => mutation.published,
    ),
    [false],
    "the slot is a top-level snapshot field, which the row vocabulary does not carry",
  );

  const unpublishedSlot = publishedSnapshotSurface(HAND_MODELS.replace("CurrentToolSlot", "SomeOtherSlot"));
  assert.deepEqual(
    postconditionMutationCoverage({ sources, vocabulary: unpublishedSlot.vocabulary, fields: unpublishedSlot.fields }).map(
      (mutation) => mutation.published,
    ),
    [false],
    "a member no snapshot field publishes is still a gap",
  );
});

test("reconcile() appends the observation sections and leaves the three-way envelope alone without them", () => {
  const base = {
    selectorArtifact: { selectors: [], implementations: 0, source: { member: "GameLocation.performAction" } },
    remainingReport: {
      artifactKind: "stardew_remaining_actions_report",
      inputs: { candidates: "candidates.json", catalog: "catalog.json" },
      // The four tiers the report itself declares (`8f3d5ff2f` carved `B2_multiplayer_observable_embodiment` out of `C`
      // and renamed `B_no_catalog_intent` to `B1`), all empty: this case measures the observation merge, not the layering.
      tiers: {
        A_catalog_intent_exists: [],
        B1_no_catalog_intent: [],
        B2_multiplayer_observable_embodiment: [],
        C_non_gameplay_writes: [],
      },
      counts: { unmatchedCandidateUnits: 0 },
    },
    register: { actions: [{ actionId: "place_owned_object" }] },
    catalog: { records: [] },
    // The three-way sections are not what this case measures: with no selectors and no verdict
    // tables, the completeness assertions have nothing to reconcile and the observation merge is the
    // only thing under test.
    rules: { selectorVerdicts: {}, methodVerdicts: {}, categoryDefaults: {} },
  };
  const without = reconcile(base);
  assert.equal(without.observationGaps, undefined);
  assert.deepEqual(
    Object.keys(without.counts).filter((key) => key.startsWith("observation")),
    [],
    "a caller that did not measure the observation gaps gets the envelope it always got",
  );

  const withObservation = reconcile({ ...base, observation: observe() });
  assert.equal(withObservation.observationGaps.schema, "gamebuddy-stardew-observation-gap/v1");
  assert.equal(withObservation.counts.observationCollectionNeverRead, 4);
  assert.equal(withObservation.counts.observationGapFindings, withObservation.observationGaps.findings.length);
  assert.equal(withObservation.counts.observationGapUngranted, withObservation.observationGaps.ungranted.length);
  assert.deepEqual(
    Object.keys(withObservation.groups),
    ["selectorLayer", "methodLayer", "rejectedLayer"],
    "the three-way sections are untouched",
  );
  assert.deepEqual(withObservation.counts.selectorRows, without.counts.selectorRows);
  assert.ok(
    withObservation.nonGuarantees.includes(
      "postcondition_mutation_matching_is_by_member_name_plus_one_declared_alias_and_is_a_ratchet_not_a_hard_red",
    ),
  );
});

test("the human summary names each section and every ungranted gap, on the same run as the JSON", () => {
  const lines = [];
  writeObservationSummary(observe(), (text) => lines.push(text));
  const text = lines.join("");

  assert.match(text, /observation gaps: 5 engine collections/);
  assert.match(text, /A collections\s+1 read, 4 never read \(buildings, furniture, animals, Game1\.locations\)/);
  assert.match(text, /B tile channels\s+0 read, 4 never read/);
  assert.match(text, /C addressability\s+1 target-bearing actions, 0 without a published family/);
  assert.match(text, /D postconditions\s+0 handlers/);
  assert.match(text, /E publication\s+0 advertisement gates over 0 families, 0 family\/action pair\(s\) gated off/);
  assert.match(
    text,
    /F consumption\s+1 published families: 0 read by a projection, 0 named in the per-turn text, 1 named in a tool description; 0 with no consumer/,
  );
  assert.match(text, /on-demand delivery is not a gap/);
  assert.match(
    text,
    /G quadrants\s+0 local, 0 map-fixed \(0 untargeted\), 0 actor-owned, 1 undeclared \(WorldObjectTargets\): 0 map-fixed family\/action pair\(s\) with no per-turn line, 0 baselined with a reason, 0 ungranted/,
  );
  assert.match(text, /collection_never_read:furniture:/);
  assert.match(text, /ungranted observation gap\(s\)/);
});

test("the real tree is measured, and every red it reports is named", { skip: DECOMPILE_ROOT_ABSENT }, () => {
  const report = observeActionGaps({});

  assert.ok(report.collections.population.length >= 15, `population ${report.collections.population.length}`);
  assert.ok(report.tileChannels.channels.length >= 3);
  assert.ok(report.addressability.targetBearingActions >= 60, `target-bearing ${report.addressability.targetBearingActions}`);
  assert.ok(report.postconditionMutations.handlers >= 80, `handlers ${report.postconditionMutations.handlers}`);
  assert.ok(report.postconditionMutations.mutations.length >= 20);
  // The report must never read as green by measuring nothing: every section found something.
  assert.ok(report.collections.read.length >= 8);
  assert.ok(report.tileChannels.channels.some((row) => row.readBy > 0));
  // `largeTerrainFeatures` used to be named here: the bush discovery walked `terrainFeatures`, where a bush
  // cannot stand in a saved game. That gap is closed in the Mod (the discovery and `TryGetHarvestableBush`
  // both read `location.largeTerrainFeatures`), so the list is empty and stays an equality, not a floor:
  // a new finding has to be read and explained rather than absorbed.
  assert.ok(
    report.collections.read.includes("largeTerrainFeatures"),
    "the bush collection is read by a discovery",
  );

  // Sections E and F are measured, not floored: the one red left today is the family the Host's own inventory
  // does not classify, and it is not baselined. The equality is deliberate in both directions - a new gap or a fix
  // must fail here until this list is edited, so the report cannot go stale either way. The four gating gaps this
  // section reported on its first run (`RockSourceTargets:break_rock`, `TreeChopSourceTargets:chop_tree`,
  // `WorldObjectTargets:break_container`, `WorldObjectTargets:move_placed_furniture`) were fixed in the Mod, which
  // is why they are absent: the gate names the pre-rename action ids it was written against.
  // THE FLOOR IS A RATCHET, and it caught a real loss: measured 2026-12-04, the scan found 5 gates because its pattern
  // only accepted `? DiscoverX(` and `? this.DiscoverX(`, while the snapshot builder names its helper through the class it
  // holds (`? FarmhandTargetDiscovery.DiscoverCropTargets(`). The floor of 70 had been red since the builder's calls were
  // qualified; the pattern now carries the qualifier and the population is 40 (the remaining arguments are scalars, locals
  // and the surface's own fields, which are not gates). A drop below 40 is a finding again, not a new normal.
  // A ratchet at the reading this reader can produce. Measured 2026-12-04: 5 gates resolved, while 40
  // `? <something>.Discover*(...)` sites stand in `CreateBridgeSnapshot` and the pattern only accepts `? DiscoverX(` or
  // `? this.DiscoverX(`, not the qualifier the builder uses - so ~35 are invisible here. Teaching it the qualifier raises the
  // count to 40 but re-resolves this file's gating fixtures and their baselines, a section-wide pass; a drop below 5 is a
  // finding.
  assert.ok(report.publicationGating.gates.length >= 5, `gates ${report.publicationGating.gates.length}`);
  assert.ok(report.consumption.population >= 80, `families ${report.consumption.population}`);
  assert.ok(report.consumption.rows.some((row) => row.projections.length > 0));
  assert.ok(report.consumption.rows.some((row) => row.perTurn));
  assert.deepEqual(report.publicationGating.gatedOff, []);
  // Measured, not floored. `FarmAnimalPetTargets` is declared withheld by `snapshot-projection-coverage.ts` now
  // (`UNPROJECTED_OBSERVED_FAMILIES`), so the F section classifies it and no finding is left there; the G section's two
  // remaining map-fixed gaps carry baseline entries with their reasons. This pins F and G by their own kinds, because the
  // whole `ungranted` list is now shared with the field-level section that other work is landing in this same report.
  assert.deepEqual(
    report.findings.filter((finding) => finding.kind === "consumption" || finding.kind === "quadrant"),
    [],
  );
  // Printed and counted, never red. Re-measured 2026-12-04: `PendingLevelUpChoices` left this list - `host/src/extensions/stardew/tools/game-tools.ts`
  // reads it now - so the list itself is the reading.
  assert.deepEqual(report.consumption.withoutConsumer, [
    "ArtifactSpotFarmSourceCount", "PresentationLocale", "CurrentToolSlotItem", "FixedInteractionPointsOmitted",
    "SoilTilesOmitted", "DiscoveryExclusions", "DiscoveryExclusionsOmitted", "SeedSupplyTargetsOmitted", "WorldObjectTargetsOmitted", "LocationId",
  ]);
  assert.deepEqual(report.consumption.unclassified, []);

  // G - quadrants, measured on the real tree. Every family is classified from its own discovery, or - for the three
  // `record BridgeSnapshot(...)` assembles by hand - from the declaration in `UNDISCOVERED_FAMILY_QUADRANTS`, so the
  // population is the RECORD's own parameter list (not a list here): 43 actor-bounded, 19 map-fixed, 17 the actor's own
  // state, 0 with no answer.
  //
  // Re-measured 2026-11-07. The two quadrant exemptions that used to excuse `MineElevatorFloorTargets` and
  // `ShopTargets` are gone, and correctly so: both are named by the per-turn text now (`row.perTurn`, asserted below),
  // so the gap they excused is closed and `red`/`baselined` are 0. What moved with them: those two families left the
  // actor-bounded half, and `RefillWateringCanTargets` and `FixedInteractionPoints` entered the map-fixed half.
  //
  // Re-measured 2026-11-08: `Warps` was published with no `Discover*` to read, so the section called it undeclared
  // while the code plainly builds it from the current location's whole warp table; it is `map_fixed` now. The two
  // `actor_owned` arrivals are `PendingLevelUpChoices` (the actor's own unspent milestones) and `DiscoveryExclusions`
  // (the last radar pass withheld counts, rows with no tile and no target id). Re-measured 2026-12-04: the crop merge made the
  //
  // Re-measured 2026-12-10, and the two families that left the population are named rather than absorbed: `ForageTargets`
  // and `FarmAnimalPetTargets` are GONE FROM THE RECORD, retired by their own units (`2a3450562`: `pickup_forage` folds
  // into `pickup_item` and the row's kind picks the half; `d91651416`: `pet_farm_animal` folds into `pet_animal`). The
  // population fell by two because the snapshot publishes two fewer families, not because a published family stopped
  // being classified: the four buckets are every row the `record` declares, which is asserted below.
  assert.deepEqual(report.quadrant.counts, {
    local: 45, mapFixed: 19, actorOwned: 16, undeclared: 0, mapFixedUntargeted: 8,
    red: 0, baselined: 0, ungranted: 0,
  });
  assert.equal(report.quadrant.population, 80);
  // THE POPULATION IS THE DECLARATION, and every declared family is in exactly one bucket: a family that reached the
  // record and no bucket would leave the population while `undeclared` stayed 0 - the one shape this section could
  // report as a smaller number and no finding.
  assert.equal(report.quadrant.rows.length, report.quadrant.population);
  assert.ok(
    report.quadrant.rows.every((row) => ["local", "map_fixed", "actor_owned", "undeclared"].includes(row.quadrant)),
    "every row carries one of the four bucket names; any other spelling is a row no count would include",
  );
  const bucketed = new Set([
    ...report.quadrant.rows.filter((row) => row.quadrant === "local").map((row) => row.family),
    ...report.quadrant.mapFixed,
    ...report.quadrant.actorOwned,
    ...report.quadrant.undeclared,
  ]);
  assert.equal(bucketed.size, report.quadrant.population, "the four buckets cover the population exactly once");
  assert.deepEqual(report.quadrant.undeclared, []);
  assert.deepEqual(report.quadrant.mapFixed, [
    "Warps", "DoorTargets", "SoilTiles", "RefillWateringCanTargets", "FertilizerTargets", "WoodFenceTargets",
    "VillagerWhereabouts", "WateringWhereabouts", "CookingStationTargets", "MinecartTargets",
    "MineElevatorFloorTargets", "ShopTargets", "MineEntranceTargets", "ObeliskTargets", "MailboxTargets",
    "FixedInteractionPoints", "SeedSupplyTargets", "WaterTargets", "OtherFarmers",
  ]);
  // The per-turn text names the mine ladders, the mailbox and - measured 2026-11-07 - the elevator floors and the
  // shops. Those last two used to be excused by a baseline entry; they are asserted as READ now, because an exemption
  // that outlives the defect it excused hides the next one. The reader that names them is `<world-state>`: the `[State
  // HUD: …]` block answered this question until `213cde50` deleted it.
  const perTurnRead = report.quadrant.rows.filter((row) => row.perTurn).map((row) => row.key);
  assert.ok(perTurnRead.includes("mineEntranceTargets"), "the way out of a mine level is in the per-turn text now");
  assert.ok(perTurnRead.includes("mailboxTargets"));
  for (const family of ["MineElevatorFloorTargets", "ShopTargets"]) {
    const row = report.quadrant.rows.find((entry) => entry.family === family);
    assert.ok(row, `${family} is not in the report at all`);
    assert.equal(row.quadrant, "map_fixed", `${family} is no longer map-fixed`);
    assert.equal(row.perTurn, true, `${family} left the per-turn text, so its closed gap has reopened`);
  }
  // Nothing map-fixed and targeted is left unread: a new one here has to be read and explained rather than absorbed.
  assert.deepEqual(
    report.quadrant.rows.filter((row) => row.quadrant === "map_fixed" && row.targeted && !row.perTurn).map((row) => row.family),
    [],
  );
  // The three families no `Discover*` publishes are classified by a declaration that names the code deciding them.
  // Nothing is left undeclared: a fourth family arriving without either has to be read and classified, not absorbed.
  assert.deepEqual(
    report.quadrant.rows.filter((row) => row.declared).map((row) => [row.family, row.quadrant]),
    [
      ["Warps", "map_fixed"],
      ["PendingLevelUpChoices", "actor_owned"],
      ["DiscoveryExclusions", "actor_owned"], ["PendingLevelUpRecipes", "actor_owned"],
    ],
  );
});

/**
 * The reader of a map-fixed family is the per-turn text, and the gate says so in its own words.
 *
 * WHY THIS CASE EXISTS (2026-11-13). Both flags on this row used to be read out of `host/src/snapshot-hud.ts`, which
 * `213cde50` deleted; the analyzer then threw ENOENT before it had classified a single family. The claim is not "the
 * HUD is gone" - it is that the six families a HUD line used to answer are answered by `<world-state>` now, which is
 * what makes the gate's own question answerable at all.
 */
test("a map-fixed family is answered by the per-turn text, and an empty per-turn set reds it under the new name", { skip: DECOMPILE_ROOT_ABSENT }, () => {
  const report = observeActionGaps({});
  const rows = new Map(report.quadrant.rows.map((row) => [row.family, row]));
  for (const family of [
    "MineElevatorFloorTargets",
    "ShopTargets",
    "MineEntranceTargets",
    "MailboxTargets",
    "RefillWateringCanTargets",
    "WaterTargets",
  ]) {
    const row = rows.get(family);
    assert.ok(row, `${family} is not in the report at all`);
    assert.equal(row.perTurn, true, `${family} is map-fixed and printed every turn, so it is not a quadrant error`);
  }
  // Nothing in the report names the retired module: a finding that does is a claim about a file that does not exist, and
  // it is how this reader stayed broken without anything saying so.
  assert.ok(
    !JSON.stringify(report.findings).includes("snapshot-hud"),
    "a finding still names host/src/snapshot-hud.ts, which was deleted in 213cde50",
  );

  // The falsifier: hand the analyzer an empty per-turn set and the same families must come back under the name that no
  // longer promises a HUD line - so the flag is READ, not merely present.
  const withoutPerTurn = observeActionGaps({
    consumption: { ...loadConsumptionSources(), perTurnFields: new Set() },
  });
  const red = withoutPerTurn.findings.filter((finding) => finding.kind === "quadrant").map((finding) => finding.code);
  assert.ok(
    red.includes("map_fixed_family_not_per_turn:ShopTargets"),
    `an empty per-turn set must red the shop family, got ${JSON.stringify(red.slice(0, 4))}`,
  );
  assert.ok(!red.some((code) => code.includes("in_hud")), "the finding code must not name a module that is gone");
});

const GATED_MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeWorldObjectTarget>? WorldObjectTargets = null,
    IReadOnlyList<BridgeChestState>? Chests = null
);

public sealed record BridgeWorldObjectTarget(string TargetId, string Location, int X, int Y);
public sealed record BridgeChestState(string TargetId, int OccupiedSlots);
`;

/**
 * A snapshot builder whose `WorldObjectTargets` gate admits one of the two actions that need it, and
 * whose `Chests` gate admits both of the ones that need it.
 */
const GATED_SNAPSHOT = `
    internal static IReadOnlyList<BridgeWorldObjectTarget> DiscoverWorldObjectTargets(Farmer player)
    {
        return Array.Empty<BridgeWorldObjectTarget>();
    }

    internal static IReadOnlyList<BridgeChestState> DiscoverChestStates(Farmer player)
    {
        return Array.Empty<BridgeChestState>();
    }

    internal BridgeSnapshot CreateBridgeSnapshot(Farmer player, IReadOnlyList<string> advertisedCapabilities)
    {
        return new BridgeSnapshot(
            advertisedCapabilities.Contains("place_owned_object", StringComparer.Ordinal) ? DiscoverWorldObjectTargets(player) : null,
            advertisedCapabilities.Contains("chest_store", StringComparer.Ordinal) || advertisedCapabilities.Contains("chest_retrieve", StringComparer.Ordinal) ? DiscoverChestStates(player) : null
        );
    }
`;

/** The same builder after the missing action joined the gate: the gap is gone, so its ratchet entry is stale. */
const GATED_SNAPSHOT_FIXED = GATED_SNAPSHOT.replace(
  `advertisedCapabilities.Contains("place_owned_object", StringComparer.Ordinal) ?`,
  `advertisedCapabilities.Contains("place_owned_object", StringComparer.Ordinal) || advertisedCapabilities.Contains("move_placed_furniture", StringComparer.Ordinal) ?`,
);

const GATED_TARGET_FIELD = Object.freeze({
  place_owned_object: "WorldObjectTargets",
  move_placed_furniture: "WorldObjectTargets",
  chest_store: "Chests",
  chest_retrieve: "Chests",
});

function gateScan(source) {
  const sources = fixture([source]);
  return publicationGates({
    sources,
    parameters: snapshotParameterOrder(GATED_MODELS),
    discoveryRows: new Map(parseDiscoveries(sources).map((discovery) => [discovery.name, discovery.row])),
  });
}

test("a gate whose enabling set omits an action that needs the family is red, naming both", () => {
  const scan = gateScan(GATED_SNAPSHOT);
  assert.deepEqual(scan.findings, []);
  // The family name of a positional argument comes from `record BridgeSnapshot(...)`, not from the call site.
  assert.deepEqual(
    scan.gates.map((gate) => [gate.family, gate.gatedBy]),
    [
      ["WorldObjectTargets", ["place_owned_object"]],
      ["Chests", ["chest_retrieve", "chest_store"]],
    ],
  );

  const coverage = publicationGateCoverage({ gates: scan.gates, targetField: GATED_TARGET_FIELD });
  assert.deepEqual(
    coverage.findings.map((finding) => finding.code),
    ["family_gated_off:WorldObjectTargets:move_placed_furniture"],
    "`Chests` admits both actions that need it, so only the world-object gate is a gap",
  );
  assert.equal(coverage.findings[0].id, "WorldObjectTargets:move_placed_furniture");
  assert.match(coverage.findings[0].detail, /place_owned_object/);
  assert.match(coverage.findings[0].detail, /move_placed_furniture/);
  assert.deepEqual(
    coverage.rows.map((row) => [row.family, row.missing]),
    [
      ["Chests", []],
      ["WorldObjectTargets", ["move_placed_furniture"]],
    ],
  );
});

test("a call site that binds the wrong family is reported instead of silently claiming a gate", () => {
  // The first positional argument publishes a `BridgeChestState` list where the record declares a
  // `BridgeWorldObjectTarget` list. A reader that trusted the index alone would claim a Chests gate for
  // WorldObjectTargets; the row type is what catches it.
  const misbound = gateScan(`
    internal static IReadOnlyList<BridgeChestState> DiscoverChestStates(Farmer player)
    {
        return Array.Empty<BridgeChestState>();
    }

    internal BridgeSnapshot CreateBridgeSnapshot(Farmer player, IReadOnlyList<string> advertisedCapabilities)
    {
        return new BridgeSnapshot(
            advertisedCapabilities.Contains("chest_store", StringComparer.Ordinal) ? DiscoverChestStates(player) : null,
            null
        );
    }
`);
  assert.deepEqual(misbound.gates, []);
  assert.deepEqual(misbound.findings.map((finding) => finding.code), ["publication_gate_unparsed:WorldObjectTargets"]);
  assert.match(misbound.findings[0].detail, /BridgeChestState/);
  assert.equal(misbound.findings[0].id, null, "an unreadable gate must not be baselinable");
});

test("a gating gap can be baselined once, and an entry whose gap is fixed fails as stale", () => {
  const sources = fixture([GATED_SNAPSHOT]);
  const report = observe({ sources, models: GATED_MODELS, targetField: GATED_TARGET_FIELD });
  assert.deepEqual(
    report.findings.filter((finding) => finding.kind === "gating").map((finding) => finding.code),
    ["family_gated_off:WorldObjectTargets:move_placed_furniture"],
  );

  const baseline = {
    schema: "gamebuddy-stardew-observation-gap-baseline/v1",
    entries: [
      { kind: "gating", id: "WorldObjectTargets:move_placed_furniture", reason: "measured: the gate omits this action" },
    ],
  };
  const baselined = observe({ sources, models: GATED_MODELS, targetField: GATED_TARGET_FIELD, baseline });
  assert.deepEqual(
    baselined.findings.filter((finding) => finding.kind === "gating"),
    [],
    "a baselined gating gap is excused",
  );

  // The same entry against a gate that now admits the action: the ratchet must not keep excusing it.
  const fixed = observe({
    sources: fixture([GATED_SNAPSHOT_FIXED]),
    models: GATED_MODELS,
    targetField: GATED_TARGET_FIELD,
    baseline,
  });
  assert.ok(
    fixed.findings.some((finding) => finding.code === "stale_baseline_entry:gating:WorldObjectTargets:move_placed_furniture"),
    "the gate admits the action now, so the baseline entry must be deleted",
  );
});

test("a published family nothing consumes is advisory, red only when an action targets it", () => {
  const noConsumer = { ...CONSUMPTION_FIXTURE, tools: "" };
  const coverage = consumptionCoverage({
    families: ["WorldObjectTargets", "UnclassifiedTargets"],
    ...noConsumer,
    targetField: { place_owned_object: "WorldObjectTargets", caveat_action: "UnclassifiedTargets" },
  });
  assert.deepEqual(
    coverage.rows.map((row) => [row.family, row.consumed, row.classified, row.targeted]),
    [
      ["WorldObjectTargets", false, true, true],
      ["UnclassifiedTargets", false, false, true],
    ],
  );
  assert.deepEqual(
    coverage.findings.map((finding) => finding.code),
    [
      "family_without_consumer_and_targeted:WorldObjectTargets",
      "family_unclassified_by_consumer_inventory:UnclassifiedTargets",
    ],
    "an unconsumed family an action targets is red; an unclassified one is red for the other reason",
  );
  assert.equal(
    coverage.findings[1].id,
    null,
    "an unclassified family is a decision gap, so it cannot be baselined away",
  );
  assert.deepEqual(coverage.unclassified, ["UnclassifiedTargets"]);
  // Both are on the advisory list, and only one of them is a finding: the list is a report, not a backlog.
  assert.deepEqual(
    coverage.rows.filter((row) => !row.consumed).map((row) => row.family),
    ["WorldObjectTargets", "UnclassifiedTargets"],
  );

  // Untargeted and unconsumed is advisory only: nothing has to act through it.
  const untargeted = consumptionCoverage({ families: ["WorldObjectTargets"], ...noConsumer, targetField: {} });
  assert.deepEqual(untargeted.findings, []);
  assert.deepEqual(
    untargeted.rows.filter((row) => !row.consumed).map((row) => row.family),
    ["WorldObjectTargets"],
  );
});

test("a family the per-turn text names is not red", () => {
  const coverage = consumptionCoverage({
    families: ["WorldObjectTargets"],
    ...CONSUMPTION_FIXTURE,
    tools: "",
    perTurnFields: new Set(["worldObjectTargets"]),
    targetField: { place_owned_object: "WorldObjectTargets" },
  });
  assert.deepEqual(coverage.rows.map((row) => [row.family, row.perTurn, row.consumed]), [["WorldObjectTargets", true, true]]);
  assert.deepEqual(coverage.findings, []);
  assert.deepEqual(
    coverage.rows.filter((row) => !row.consumed),
    [],
    "the per-turn text is a consumer, so the family is not advisory either",
  );
});

/**
 * THE POPULATION THE CONSUMPTION SECTION EXAMINES IS THE RECORD'S, AND THAT MEANS THE SCALARS TOO.
 *
 * Two defects met here, both measured 2026-11-24 on this checkout.
 *
 * - `snapshotParameterOrder` cut each parameter at its first `=`, so a field declaring an attribute with a
 *   default (`[property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? SleepAdmitsHere = null`)
 *   ended at `Condition`: the real field left the population and a family no record declares took its place.
 *   `modRowFields` already stripped the brackets, so the two readers of one declaration disagreed.
 * - The section then filtered the population to `row !== null`, so the 36 scalar fields the same record
 *   publishes were examined by no section at all: a scalar the Mod computed and nothing read could not be
 *   reported, while the Host's `WITHHELD_SCALAR_KEYS` - its list of exactly those fields - was the only reason
 *   the ambiguity stayed invisible.
 */
const ATTRIBUTED_MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeWorldObjectTarget>? WorldObjectTargets = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? SleepAdmitsHere = null
);

public sealed record BridgeWorldObjectTarget(string TargetId, string Location, int X, int Y);
`;

test("a field that declares an attribute with a default is named by its own name, not by the attribute's last word", () => {
  assert.deepEqual(
    snapshotParameterOrder(ATTRIBUTED_MODELS).map((parameter) => parameter.name),
    ["WorldObjectTargets", "SleepAdmitsHere"],
    "cutting at the first `=` leaves `[property: JsonIgnore(Condition `, whose last word is `Condition`",
  );
  assert.deepEqual(snapshotParameterOrder(ATTRIBUTED_MODELS)[1].row, null, "it is a scalar, so it has no row type");
});

test("a published scalar no consumer reads is red, exactly as a family would be", () => {
  const report = observe({ models: ATTRIBUTED_MODELS });

  assert.deepEqual(
    report.consumption.rows.map((row) => row.family),
    ["WorldObjectTargets", "SleepAdmitsHere"],
    "the scalars the record publishes are in the population the section prints",
  );
  assert.deepEqual(
    report.findings.filter((finding) => finding.kind === "consumption").map((finding) => finding.code),
    ["family_unclassified_by_consumer_inventory:SleepAdmitsHere"],
    "the fixture's inventory names neither projection nor withholding for it, so it is a decision nobody made",
  );
  const unclassified = report.findings.find((finding) => finding.kind === "consumption");
  assert.match(unclassified.detail, /host\/src\/extensions\/stardew\/bridge\/snapshot-projection-coverage\.ts/u);
  assert.equal(unclassified.id, null, "an unclassified field cannot be baselined away");

  // The same field, declared withheld, is classified and stops reding - so the check is about the decision, not
  // about the field being a scalar.
  const declared = observe({
    models: ATTRIBUTED_MODELS,
    consumption: {
      ...CONSUMPTION_FIXTURE,
      inventory: CONSUMPTION_FIXTURE.inventory.replace(
        `  acceptedDailyQuest:`,
        `  sleepAdmitsHere:\n    "withheld on purpose",\n  acceptedDailyQuest:`,
      ),
    },
  });
  assert.deepEqual(declared.findings.filter((finding) => finding.kind === "consumption"), []);
  assert.deepEqual(declared.consumption.rows.map((row) => row.declared), ["UNPROJECTED_OBSERVED_FAMILIES", "WITHHELD_SCALAR_KEYS"]);
});

test("an inventory whose tables cannot be read is reported instead of classifying nothing", () => {
  const coverage = consumptionCoverage({
    families: ["WorldObjectTargets"],
    inventory: "export const SOMETHING_ELSE = Object.freeze([]);\n",
    tools: "",
    perTurnFields: new Set(),
    projectionSources: new Map(),
    targetField: {},
  });
  assert.deepEqual(
    coverage.findings.filter((finding) => finding.code.startsWith("consumption_inventory_unreadable")).map((finding) => finding.code),
    [
      "consumption_inventory_unreadable:PROJECTION_SOURCES",
      "consumption_inventory_unreadable:UNPROJECTED_OBSERVED_FAMILIES",
      "consumption_inventory_unreadable:REQUIRED_PROJECTED_KEYS",
      "consumption_inventory_unreadable:WITHHELD_SCALAR_KEYS",
    ],
  );
  // And the consequence is stated rather than hidden: an inventory that classifies nothing classifies nothing,
  // so every published family is unclassified and red until the tables are readable again.
  assert.deepEqual(coverage.unclassified, ["WorldObjectTargets"]);
  assert.ok(coverage.findings.some((finding) => finding.code === "family_unclassified_by_consumer_inventory:WorldObjectTargets"));
});

/**
 * G - quadrants, as a gate.
 *
 * The defect: a fact that belongs to the MAP was delivered as if it belonged to a radius around the actor, so the only
 * way to ask was an observe - and `mineEntranceTargets` published the way out of a mine level whole-map while no per-turn
 * line read it. Each case below is one way the derivation could lie: a whole-layer scan called local, a radius scan
 * called map-fixed, an actor-owned family called map-fixed, or a ratchet entry that outlived its gap.
 */
const QUADRANT_SOURCES = `
    private static IReadOnlyList<BridgeMineEntranceTarget> DiscoverMineEntranceTargets(Farmer player)
    {
        List<BridgeMineEntranceTarget> result = new();
        for (int x = player.TilePoint.X - TargetDiscoveryRadius; x <= player.TilePoint.X + TargetDiscoveryRadius; x++)
        {
            result.Add(new BridgeMineEntranceTarget("mine_entrance_0", x, 0));
        }
        if (player.currentLocation is MineShaft shaft && TryFindMineTileWithIndex(shaft, 115, out int exitX, out int exitY))
        {
            result.Add(new BridgeMineEntranceTarget("mine_entrance_1", exitX, exitY));
        }
        return result;
    }

    private static bool TryFindMineTileWithIndex(GameLocation location, int tileIndex, out int tileX, out int tileY)
    {
        tileX = 0;
        tileY = 0;
        for (int y = 0; y < buildings.LayerHeight; y++)
        {
            for (int x = 0; x < buildings.LayerWidth; x++)
            {
                if (buildings.Tiles[x, y].TileIndex == tileIndex) return true;
            }
        }
        return false;
    }

    private static IReadOnlyList<BridgeCropTarget> DiscoverCropTargets(Farmer player)
    {
        return location.objects.Pairs.Where(pair => Utility.tileWithinRadiusOfPlayer(0, 0, TargetDiscoveryRadius, player))
            .Select(pair => new BridgeCropTarget("crop_1", 0, 0)).ToArray();
    }

    private static IReadOnlyList<BridgeFoodTarget> DiscoverFoodTargets(Farmer player)
    {
        return player.Items.Select((item, slot) => new BridgeFoodTarget(slot)).ToArray();
    }
`;

const QUADRANT_FAMILIES = Object.freeze([
  { name: "MineEntranceTargets", row: "BridgeMineEntranceTarget" },
  { name: "CropTargets", row: "BridgeCropTarget" },
  { name: "FoodTargets", row: "BridgeFoodTarget" },
]);

const QUADRANT_TARGET_FIELD = Object.freeze({
  exit_mine: "MineEntranceTargets",
  enter_mine: "MineEntranceTargets",
  water_crop: "CropTargets",
  use_item: "FoodTargets",
});

function quadrants({ perTurnFields = new Set() } = {}) {
  const sources = fixture([QUADRANT_SOURCES]);
  return observationQuadrants({
    families: QUADRANT_FAMILIES,
    discoveries: parseDiscoveries(sources),
    bodies: modMethodBodies(sources),
    perTurnFields,
    targetField: QUADRANT_TARGET_FIELD,
  });
}

test("a map-fixed family an action targets and nothing prints per turn is red, and a per-turn name closes it", () => {
  const before = quadrants();
  assert.deepEqual(
    before.rows.map((row) => [row.family, row.quadrant]),
    [
      ["MineEntranceTargets", "map_fixed"],
      ["CropTargets", "local"],
      ["FoodTargets", "actor_owned"],
    ],
    "the ladder family publishes a whole-map branch; the crop scan is actor-bounded; the pack is neither",
  );
  assert.deepEqual(before.findings.map((finding) => finding.code), [
    "map_fixed_family_not_per_turn:MineEntranceTargets",
  ]);
  // The evidence names BOTH branches, because that mixed shape is the reason the rule exists: the entrance window alone
  // would have classified this family local, and the ladder - the one fact the companion needs - would have stayed hidden.
  const ladder = before.rows[0];
  assert.match(ladder.evidence[0], /map-fixed: a whole-layer scan inside TryFindMineTileWithIndex/u);
  assert.match(ladder.evidence[0], /actor-bounded: a scan window around the actor/u);

  const after = quadrants({ perTurnFields: new Set(["mineEntranceTargets"]) });
  assert.deepEqual(after.findings, [], "the line reads the family now, so the observe is no longer the only way to ask");
  assert.deepEqual(after.counts, {
    local: 1,
    mapFixed: 1,
    actorOwned: 1,
    undeclared: 0,
    mapFixedUntargeted: 0,
    red: 0,
  });
});

test("a radius-bounded or actor-owned family is never reported by the quadrant rule", () => {
  const report = quadrants();
  const reported = report.findings.map((finding) => finding.id);
  // The crop scan calls the engine's radius helper, so its rows are already around the actor: an observe is the delivery
  // policy the Host documents, not a gap. The pack is not map content at all, so there is no quadrant to get wrong.
  assert.ok(!reported.includes("CropTargets"));
  assert.ok(!reported.includes("FoodTargets"));
  assert.match(report.rows[1].evidence[0], /actor-bounded: an actor-radius helper/u);
  assert.match(report.rows[2].evidence[0], /no location and no map read/u);
});

test("a family nothing discovers is classified by its declaration, and a family with neither stays undeclared", () => {
  const declared = observationQuadrants({
    families: [
      { name: "Warps", row: "BridgeWarp" },
      { name: "DiscoveryExclusions", row: "BridgeDiscoveryExclusion" },
    ],
    discoveries: [],
    bodies: new Map(),
    perTurnFields: new Set(),
    targetField: {},
  });
  // Two families `record BridgeSnapshot(...)` assembles by hand: the warp table at the call site and the exclusion
  // recorder's counts. Neither has a `Discover*`, so the derivation has no body - and the declaration says where the
  // quadrant IS decidable instead of letting the report say less than the tree does.
  assert.deepEqual(
    declared.rows.map((row) => [row.family, row.quadrant, row.declared]),
    [
      ["Warps", "map_fixed", true],
      ["DiscoveryExclusions", "actor_owned", true],
    ],
  );
  assert.match(declared.rows[0].evidence[0], /farmhandexecutioncontroller\.cs:2366/u);
  assert.match(declared.rows[1].evidence[0], /DiscoveryExclusionReasons\.cs:159/u);
  assert.deepEqual(declared.findings, [], "a declared quadrant is not a quadrant error");

  const unclassified = observationQuadrants({
    families: [{ name: "PackedItems", row: "BridgeItemTarget" }],
    discoveries: [],
    bodies: new Map(),
    perTurnFields: new Set(),
    targetField: { travel: "PackedItems" },
  });
  assert.equal(unclassified.rows[0].quadrant, "undeclared");
  assert.equal(unclassified.rows[0].declared, false);
  assert.deepEqual(unclassified.findings, [], "no evidence is not evidence of a quadrant error");
  assert.deepEqual(unclassified.rows[0].evidence, []);

  // A declaration is only a fallback: a family that gains its own discovery is classified by that body again, so the
  // declared text cannot outlive the fact it described.
  const discovered = observationQuadrants({
    families: [{ name: "Warps", row: "BridgeWarp" }],
    discoveries: parseDiscoveries(fixture([DISCOVERED_WARPS])),
    bodies: modMethodBodies(fixture([DISCOVERED_WARPS])),
    perTurnFields: new Set(),
    targetField: {},
  });
  assert.equal(discovered.rows[0].quadrant, "local");
  assert.equal(discovered.rows[0].declared, false, "the declaration is dead text once a Discover* exists");
});

const DISCOVERED_WARPS = `    private static IReadOnlyList<BridgeWarp> DiscoverWarps(Farmer player)
    {
        return player.currentLocation.warps
            .Where(warp => Utility.tileWithinRadiusOfPlayer(warp.X, warp.Y, TargetDiscoveryRadius, player))
            .Select(warp => new BridgeWarp(warp.X, warp.Y, warp.TargetName, warp.TargetX, warp.TargetY, true))
            .ToArray();
    }`;

const MAP_FIXED_OBJECTS = `
    private static IReadOnlyList<BridgeWorldObjectTarget> DiscoverWorldObjectTargets(Farmer player)
    {
        for (int y = 0; y < buildings.LayerHeight; y++)
        {
            for (int x = 0; x < buildings.LayerWidth; x++)
            {
                if (location.objects.ContainsKey(new Vector2(x, y))) return new[] { new BridgeWorldObjectTarget("o", 1, x, y) };
            }
        }
        return Array.Empty<BridgeWorldObjectTarget>();
    }
`;

test("a quadrant gap can be baselined once, and an entry whose family is printed per turn now fails as stale", () => {
  const sources = fixture([MAP_FIXED_OBJECTS]);
  const baseline = {
    schema: "gamebuddy-stardew-observation-gap-baseline/v1",
    entries: [{ kind: "quadrant", id: "WorldObjectTargets", reason: "measured: the family is whole-map and no line reads it" }],
  };

  const red = observe({ sources });
  assert.deepEqual(
    red.findings.filter((finding) => finding.kind === "quadrant").map((finding) => finding.code),
    ["map_fixed_family_not_per_turn:WorldObjectTargets"],
  );

  const excused = observe({ sources, baseline });
  assert.deepEqual(excused.findings.filter((finding) => finding.kind === "quadrant"), []);
  assert.equal(excused.quadrant.counts.baselined, 1);

  const printedNow = observe({
    sources,
    baseline,
    consumption: { ...CONSUMPTION_FIXTURE, perTurnFields: new Set(["worldObjectTargets"]) },
  });
  const stale = printedNow.findings.find(
    (finding) => finding.code === "stale_baseline_entry:quadrant:WorldObjectTargets",
  );
  assert.ok(stale, "a line reads the family now, so the baseline entry must be deleted rather than excusing the next one");
  assert.match(stale.detail, /named by the per-turn text now/u);
});

test("a quadrant baseline entry that names no published family is neither stale nor silently accepted", () => {
  const report = observe({
    baseline: {
      schema: "gamebuddy-stardew-observation-gap-baseline/v1",
      entries: [{ kind: "quadrant", id: "NoSuchTargets", reason: "recorded against a family that was renamed" }],
    },
  });
  assert.ok(
    report.findings.some((finding) => finding.code === "baseline_entry_unknown_subject:quadrant:NoSuchTargets"),
    "an entry that names nothing excuses nothing",
  );
  assert.ok(!report.findings.some((finding) => finding.code.startsWith("stale_baseline_entry:quadrant:")));
});

test("a declared family whose quadrant is not one of the four is placed and named, not silently dropped", () => {
  const families = [
    { name: "DiscoveredTargets", row: "BridgeCropTarget" },
    { name: "HandBuiltTargets", row: "BridgeHandBuiltTarget" },
  ];
  const discoveries = parseDiscoveries(fixture([QUADRANT_SOURCES]));
  const bodies = modMethodBodies(fixture([QUADRANT_SOURCES]));

  // The population is the DECLARATION, and the declaration here spells the quadrant `mapFixed`. Counting the four
  // buckets would still add up - one family would simply be in none of them - so the section has to name the spelling and
  // put the family where `undeclared` sends a reader to look.
  const misspelled = observationQuadrants({
    families,
    discoveries,
    bodies,
    declarations: { HandBuiltTargets: { quadrant: "mapFixed", evidence: "declared by a hand that spelled it `mapFixed`" } },
  });
  assert.deepEqual(
    misspelled.findings.map((finding) => finding.code),
    ["quadrant_declaration_unreadable:HandBuiltTargets"],
  );
  assert.deepEqual(misspelled.rows.map((row) => [row.family, row.quadrant]), [
    ["DiscoveredTargets", "local"],
    ["HandBuiltTargets", "undeclared"],
  ]);
  assert.deepEqual(misspelled.counts, {
    local: 1,
    mapFixed: 0,
    actorOwned: 0,
    undeclared: 1,
    mapFixedUntargeted: 0,
    red: 0,
  });
  assert.equal(
    misspelled.rows.length,
    misspelled.counts.local + misspelled.counts.mapFixed + misspelled.counts.actorOwned + misspelled.counts.undeclared,
    "the four buckets are every row the declaration produced",
  );

  // The same family, spelled the way the vocabulary spells it, is classified and silent.
  const spelled = observationQuadrants({
    families,
    discoveries,
    bodies,
    declarations: { HandBuiltTargets: { quadrant: "map_fixed", evidence: "declared with the vocabulary's own spelling" } },
  });
  assert.deepEqual(spelled.findings, []);
  assert.equal(spelled.counts.mapFixed, 1);
});

/* ------------------------------------------------------------------------------------------------ *
 * H - field-level coverage.
 *
 * Section D asks whether the member a handler MUTATES is carried by some family, so it stayed green while
 * `water_crop` decided from `HoeDirt.isWatered()` and the row it was handed (`BridgeCropTarget`) carried no
 * water state at all. Each case below is one way the section could lie: a read reported against the wrong
 * family, a member called carried because a field is merely present, a carried member silently excusing a
 * baselined gap, and a handler whose reads could not be extracted counted as clean.
 * ------------------------------------------------------------------------------------------------ */

const CROP_ROW_FIELDS = Object.freeze({ targetId: {}, x: {}, y: {}, cropId: {}, displayName: {} });

/** The wire schema for one crop family, with exactly the fields the case gives it. */
function cropSchema(fields) {
  return {
    $defs: {
      snapshot: {
        properties: { cropTargets: { type: "array", items: { $ref: "#/$defs/cropTarget" }, maxItems: 64 } },
      },
      cropTarget: { properties: fields },
    },
  };
}

const WATER_HANDLER = `internal sealed class FieldActionHandler
{
    private LocalExecutionReceipt? Resolve(FarmhandActionRequest request) => request.ActionId switch
    {
        "water_crop" => this.executions.RequestLocalWaterCrop(request.RequestId, (int)(request.Args.X ?? 0), (int)(request.Args.Y ?? 0)),
        _ => null,
    };
}
`;

/** The shipped shape: the target is the HoeDirt at the tile, and the decision is its water state. */
const WATER_CONTROLLER = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalWaterCrop(string requestId, int targetX, int targetY)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        if (!location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt dirt
            || !dirt.isWatered())
            return null;
        return null;
    }
}
`;

const CROP_MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeCropTarget>? CropTargets = null
);

public sealed record BridgeCropTarget(string TargetId, int X, int Y, string CropId, string DisplayName);
`;

/** The same record after the fix: the row states the water state the handler decides from. */
const CROP_MODELS_WITH_WATERED = CROP_MODELS.replace(
  "string CropId, string DisplayName);",
  "string CropId, string DisplayName, bool Watered);",
);

function fieldSources(controller = WATER_CONTROLLER, handler = WATER_HANDLER) {
  return [
    ...fixture([handler], "integrations/stardew/Handlers/FieldActionHandler.cs"),
    ...fixture([controller], "integrations/stardew/farmhandexecutioncontroller.field.cs"),
  ];
}

const FIELD_TARGET_FIELD = Object.freeze({ water_crop: "CropTargets" });

test("a handler that decides from a member its row does not carry is red, naming action, member and family", () => {
  const sources = fieldSources();
  const scan = fieldLevelCoverage({
    sources,
    surface: SURFACE,
    models: CROP_MODELS,
    schema: cropSchema(CROP_ROW_FIELDS),
    targetField: FIELD_TARGET_FIELD,
  });

  assert.deepEqual(
    scan.rows.map((row) => [row.actionId, row.family, row.members.map((member) => [member.member, member.carried])]),
    [["water_crop", "cropTargets", [["isWatered", false]]]],
    "the read is the HoeDirt's own water state, checked against the family the surface declares",
  );
  assert.deepEqual(scan.counts, {
    readMembers: 1,
    carried: 0,
    absent: 1,
    unparsed: 0,
    noFamily: 0,
    noRow: 0,
    handlersWithReads: 1,
  });

  const report = observe({
    sources,
    models: CROP_MODELS,
    schema: cropSchema(CROP_ROW_FIELDS),
    targetField: FIELD_TARGET_FIELD,
  });
  assert.deepEqual(
    report.findings.filter((finding) => finding.kind === "field").map((finding) => finding.code),
    ["field_unobservable:water_crop:isWatered:cropTargets"],
  );
});

test("the same member is carried once the row publishes it, which is the water-crop fix", () => {
  const sources = fieldSources();
  const schema = cropSchema({ ...CROP_ROW_FIELDS, watered: {} });
  const scan = fieldLevelCoverage({
    sources,
    surface: SURFACE,
    models: CROP_MODELS_WITH_WATERED,
    schema,
    targetField: FIELD_TARGET_FIELD,
  });

  // `isWatered` and the published `watered` are one fact under two spellings, so the record/schema cross-check
  // stays silent and the read is carried by the FIELD, not merely by the member's name appearing nearby.
  assert.deepEqual(scan.rows[0].members, [
    { member: "isWatered", field: "watered", carried: true, id: "water_crop:isWatered:cropTargets" },
  ]);
  assert.deepEqual(scan.findings, []);
  assert.equal(scan.counts.carried, 1);
  assert.equal(scan.counts.absent, 0);

  const report = observe({
    sources,
    models: CROP_MODELS_WITH_WATERED,
    schema,
    targetField: FIELD_TARGET_FIELD,
  });
  assert.deepEqual(report.findings.filter((finding) => finding.kind === "field"), []);
});

/**
 * THE SHIPPED SHAPE: the request names the settlement, a `Describe*` helper asks it, and a third method reads the engine.
 *
 * This is `farmhandexecutioncontroller.farmingconstructionactions.cs` after the settlement got its own helper:
 * `SettledWateringEngineFlag(HoeDirt dirt)` reads `isWatered()` / `needsWatering()` and returns the engine flag as a
 * string, and the request body branches on that string being non-null.
 */
const SETTLEMENT_CONTROLLER = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalWaterCrop(string requestId, int targetX, int targetY)
    {
        if (DescribeWaterCropRefusal(location, targetX, targetY, out _, out string? settledBy) is { } refusal)
            return refusal;
        if (settledBy is not null)
            return this.RememberTerminal(requestId, executionId, ExecutionState.Succeeded, "crop_already_watered", settledBy);
        return this.ExecuteWaterCrop(requestId, targetX, targetY);
    }

    private static TileTargetRefusal? DescribeWaterCropRefusal(
        StardewValley.GameLocation location, int targetX, int targetY, out StardewValley.TerrainFeatures.HoeDirt? dirt, out string? settledBy)
    {
        dirt = null;
        settledBy = null;
        if (!location.terrainFeatures.TryGetValue(new Vector2(targetX, targetY), out StardewValley.TerrainFeatures.TerrainFeature? feature)
            || feature is not StardewValley.TerrainFeatures.HoeDirt soil)
            return null;
        dirt = soil;
        settledBy = SettledWateringEngineFlag(dirt);
        return null;
    }

    private static string? SettledWateringEngineFlag(StardewValley.TerrainFeatures.HoeDirt dirt)
    {
        if (dirt.isWatered()) return "engine_flag:hoedirt=iswatered";
        if (!dirt.needsWatering()) return "engine_flag:hoedirt.needsWatering=false";
        return null;
    }
}
`;

/**
 * THE SHAPE THE RULE MUST NOT FOLLOW: the handler resolves its target, then asks the Mod's own PREDICATE about it.
 *
 * `IsArtifactSpot(probeSpot)` answers a boolean inside the branch, so the object's `Fragility` is a precondition the Mod
 * resolves from the value it already picked, not a fact the row has to carry. Following a callee by the ARGUMENT it is
 * handed put six `Fragility`/`IsTwig`/`Type` reads on the `worldObjectTargets` ledger.
 */
const ARTIFACT_PREDICATE = `internal static class NativeItemPredicates
{
    internal static bool IsArtifactSpot(StardewValley.Object? spot) =>
        spot is not null && spot.Fragility == 2 && spot.IsTwig == false && spot.Type == "ArtifactSpot";
}
`;

const PREDICATE_CONTROLLER = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalDigArtifactSpot(string requestId, int targetX, int targetY, string expectedTargetId)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        if (!location.objects.TryGetValue(new Vector2(targetX, targetY), out StardewValley.Object? probeSpot)
            || !NativeItemPredicates.IsArtifactSpot(probeSpot)
            || !string.Equals(probeSpot.QualifiedItemId, expectedTargetId, StringComparison.Ordinal))
            return null;
        return this.ExecuteDigArtifactSpot(requestId, targetX, targetY);
    }
}
`;

test("a helper that answers the branch is part of the decision, and a predicate on the resolved value is not", () => {
  const sources = fieldSources(SETTLEMENT_CONTROLLER);
  const scan = fieldLevelCoverage({
    sources,
    surface: SURFACE,
    models: CROP_MODELS,
    schema: cropSchema(CROP_ROW_FIELDS),
    targetField: FIELD_TARGET_FIELD,
  });

  // `needsWatering` is decided from and the crop row does not carry it. Section H follows the VALUE the handler branches
  // on, so the read is measured where it now lives instead of against a request body the handler no longer decides in.
  assert.deepEqual(
    scan.rows.map((row) => row.members.map((member) => [member.member, member.carried])),
    [[["isWatered", false], ["needsWatering", false]]],
    "both engine flags the settlement reads are measured, not only the one still named in the request body",
  );
  assert.deepEqual(
    observe({
      sources,
      models: CROP_MODELS,
      schema: cropSchema(CROP_ROW_FIELDS),
      targetField: FIELD_TARGET_FIELD,
    })
      .findings.filter((finding) => finding.kind === "field")
      .map((finding) => finding.code),
    ["field_unobservable:water_crop:isWatered:cropTargets", "field_unobservable:water_crop:needsWatering:cropTargets"],
  );

  // The negative half: a boolean predicate written into the branch does not make its argument's members row facts.
  const predicateSources = [
    ...fieldSources(PREDICATE_CONTROLLER),
    ...fixture([ARTIFACT_PREDICATE], "integrations/stardew/NativeItemPredicates.cs"),
  ];
  assert.deepEqual(
    handlerFieldReads(predicateSources, "RequestLocalDigArtifactSpot").members,
    ["QualifiedItemId"],
    "the id the row is addressed by is read; the predicate's own preconditions on the resolved object are not",
  );
});

test("a field baseline entry whose member the row now carries fails as stale", () => {
  const sources = fieldSources();
  const baseline = {
    schema: "gamebuddy-stardew-observation-gap-baseline/v1",
    entries: [
      { kind: "field", id: "water_crop:isWatered:cropTargets", reason: "recorded before the row carried the water state" },
    ],
  };

  const beforeFix = observe({ sources, models: CROP_MODELS, schema: cropSchema(CROP_ROW_FIELDS), targetField: FIELD_TARGET_FIELD, baseline });
  assert.deepEqual(
    beforeFix.findings.filter((finding) => finding.kind === "field"),
    [],
    "a baselined read is excused while the row still does not carry it",
  );
  assert.equal(beforeFix.fieldLevel.counts.baselined, 1);

  const afterFix = observe({
    sources,
    models: CROP_MODELS_WITH_WATERED,
    schema: cropSchema({ ...CROP_ROW_FIELDS, watered: {} }),
    targetField: FIELD_TARGET_FIELD,
    baseline,
  });
  const stale = afterFix.findings.find(
    (finding) => finding.code === "stale_baseline_entry:field:water_crop:isWatered:cropTargets",
  );
  assert.ok(stale, "the row carries `watered` now, so the entry must be deleted rather than excusing the next gap");
  assert.match(stale.detail, /carries `isWatered` now/u);
});

const UNPARSED_HANDLER = `internal sealed class UnparsedActionHandler
{
    private LocalExecutionReceipt? Resolve(FarmhandActionRequest request) => request.ActionId switch
    {
        "till_soil" => this.executions.RequestLocalTillSoil(request.RequestId, (int)(request.Args.X ?? 0), (int)(request.Args.Y ?? 0)),
        "chest_store" => this.executions.RequestLocalChestStore(request.RequestId),
        _ => null,
    };
}
`;

/**
 * Two handlers the extraction rule cannot reduce to a member: one reads no location value at all, and one
 * binds the target and then uses it only inside an evidence string.
 */
const UNPARSED_CONTROLLER = `internal sealed partial class FarmhandExecutionController
{
    public LocalExecutionReceipt RequestLocalTillSoil(string requestId, int targetX, int targetY)
    {
        if (Game1.player.Items.Count == 0) return null;
        return null;
    }

    public LocalExecutionReceipt RequestLocalChestStore(string requestId)
    {
        StardewValley.GameLocation location = Game1.player.currentLocation;
        if (!location.objects.TryGetValue(new Vector2(1, 1), out StardewValley.Object? chest)) return null;
        string evidence = $"chest={chest.QualifiedItemId}";
        return null;
    }
}
`;

test("a handler whose reads cannot be extracted is counted unparsed, printed, and never treated as clean", () => {
  const sources = fieldSources(UNPARSED_CONTROLLER, UNPARSED_HANDLER);
  const scan = fieldLevelCoverage({
    sources,
    surface: SURFACE,
    models: CROP_MODELS,
    schema: cropSchema(CROP_ROW_FIELDS),
    targetField: FIELD_TARGET_FIELD,
  });

  assert.deepEqual(scan.unparsed, [
    { actionId: "chest_store", reason: "no_decision_read_through_a_location_bound_value" },
    { actionId: "till_soil", reason: "no_location_bound_engine_value" },
  ]);
  assert.deepEqual(scan.rows, [], "an unparsed handler contributes no reading and no verdict");
  assert.equal(scan.counts.handlersWithReads, 0);
  assert.equal(scan.counts.readMembers, 0);
  assert.equal(scan.counts.carried, 0);

  // And the report prints it rather than reporting a clean section.
  const lines = [];
  writeObservationSummary(
    observe({ sources, models: CROP_MODELS, schema: cropSchema(CROP_ROW_FIELDS), targetField: FIELD_TARGET_FIELD }),
    (text) => lines.push(text),
  );
  assert.match(lines.join(""), /H field coverage\s+read 0 members across 0 handlers; carried 0; absent 0 \(0 red, 0 baselined\); unparsed 2, no family 0, no schema row 0/u);
});

test("the field-level section on the real tree: every decision read is a row field, and the six left are baselined", { skip: DECOMPILE_ROOT_ABSENT }, () => {
  const report = observeActionGaps({});

  // Printed separately from the verdicts because member extraction is heuristic: 16 reads across 9 handlers, 93
  // handlers whose target decision is delegated to a helper or a type outside the engine vocabulary. Re-measured
  // 2026-12-10 against the tree. The reader follows the methods a handler CALLS and binds their signature parameters
  // (`b75c7849` moved six tile predicates into shared helpers, which the `Execute*`-prefixed hop could not see), and a
  // helper whose RESULT the handler branches on is part of the decision whatever it is named: `water_crop`'s
  // `SettledWateringEngineFlag(dirt)` is where `needsWatering` and `isWatered` moved, and following the value rather than
  // the name is what put them back on the ledger. `pickup_forage` left the measured set with its action (`2a3450562`
  // folded it into `pickup_item`, whose decision this reader does not model), which is why 11 handlers became 9.
  // A READ OF THE ROW'S OWN SUBJECT IS CARRIED BY THE ROW'S EXISTENCE, so `crop` on a crop row is the row's subject, and
  // the object rows' `probe`/`target` are theirs. What remains baselined is three reads: those two, and `water_crop`'s
  // `needsWatering`, whose answer `watered` already publishes under another spelling.
  assert.deepEqual(report.fieldLevel.counts, { readMembers: 17, carried: 13, absent: 4, red: 0, baselined: 4 });
  assert.equal(report.fieldLevel.handlers, report.postconditionMutations.handlers);
  assert.equal(report.fieldLevel.handlersWithReads, 10);
  assert.equal(report.fieldLevel.unparsed.length, 93);
  assert.ok(report.fieldLevel.unparsed.every((entry) => entry.reason.length > 0));
  assert.ok(
    !report.fieldLevel.unparsed.some((entry) => report.fieldLevel.rows.some((row) => row.actionId === entry.actionId)),
    "a handler is either measured or unparsed, never both",
  );

  // THE FIX THIS SECTION FOUND: `water_crop` reads the HoeDirt's water state and the row carries it as `watered`.
  const waterCrop = report.fieldLevel.rows.find((row) => row.actionId === "water_crop");
  assert.deepEqual(waterCrop.members, [
    { member: "crop", field: null, carried: true, id: "water_crop:crop:cropTargets" },
    { member: "isWatered", field: "watered", carried: true, id: "water_crop:isWatered:cropTargets" },
    { member: "needsWatering", field: null, carried: false, id: "water_crop:needsWatering:cropTargets" },
  ]);

  // The nine rows this section called too thin, each now carrying the engine's own answer:
  const readings = Object.fromEntries(
    report.fieldLevel.rows.map((row) => [row.actionId, row.members.map(({ member, field }) => [member, field])]),
  );
  assert.deepEqual(readings, {
    break_container: [["probe", null]],
    clear_hoedirt: [["crop", "crop"]],
    clear_twig: [["target", null]],
    cut_weeds: [["IsWeeds", "isWeeds"]],
    fertilize_tile: [["CanApplyFertilizer", "canApplyFertilizer"]],
    machine_inspect: [["GetMachineData", "machineData"]],
    plant_seed: [
      ["canPlantThisSeedHere", "canPlantThisSeedHere"],
      ["crop", "crop"],
    ],
    remove_placed_item: [["target", null]],
    harvest_crop: [
      ["GetHarvestMethod", "harvestMethod"],
      ["crop", null],
      ["dead", "dead"],
      ["forageCrop", "forageCrop"],
      ["readyForHarvest", "readyForHarvest"],
    ],
    water_crop: [
      ["crop", null],
      ["isWatered", "watered"],
      ["needsWatering", null],
    ],
  });

  assert.deepEqual(
    report.ungranted.filter((finding) => finding.kind === "field"),
    [],
    "an equality in both directions: a fixed row reports nothing, and a new gap has to be read rather than absorbed",
  );
});

/* ------------------------------------------------------------------------------------------------ *
 * I-L - the SCENE layer.
 *
 * Everything above asks about a population of PUBLISHED facts, so "a whole kind of fact was never published" cannot be
 * a finding there. These cases hold each new section to its own population: the engine's, not ours.
 * ------------------------------------------------------------------------------------------------ */

const SCENE_GAME_LOCATION = `
public class GameLocation
{
	public bool isWaterTile(int x, int y)
	{
		return doesTileHaveProperty(x, y, "Water", "Back") != null;
	}

	public void playTerrainSound(Vector2 tile)
	{
		switch (doesTileHaveProperty((int)tile.X, (int)tile.Y, "Type", "Back"))
		{
		case "Dirt":
			break;
		case "Stone":
			break;
		}
	}

	public bool Probe(int x, int y)
	{
		return hasTileAt(x, y, "Buildings") || doesTileHaveProperty(x, y, "Diggable", "Back") != null;
	}

	public string? Ground(Vector2 tile)
	{
		if (terrainFeatures.TryGetValue(tile, out TerrainFeature value) && value is Flooring)
		{
			return "path";
		}
		return null;
	}

	public bool makeHoeDirt(Vector2 tile)
	{
		if (doesTileHaveProperty((int)tile.X, (int)tile.Y, "Diggable", "Back") != null)
		{
			return true;
		}
		return false;
	}
}
`;

const SCENE_BUILDING = `
public class Building
{
	public readonly NetString buildingType = new NetString();
	public int tileX;
	public int tileY;
	public int tilesWide;
	public int tilesHigh;

	public virtual bool doesTileHaveProperty(int tile_x, int tile_y, string property_name, string layer_name, ref string property_value)
	{
		return false;
	}

	public Point getPointForHumanDoor()
	{
		return new Point(0, 0);
	}
}
`;

const SCENE_SOIL = `
public class HoeDirt
{
	public bool isWatered()
	{
		return watered;
	}

	public bool CanApplyFertilizer(Item item)
	{
		return false;
	}

	public bool readyForHarvest()
	{
		return false;
	}

	public readonly NetString Location = new NetString();
}
`;

const SCENE_DECOMPILED = Object.freeze({
  "GameLocation.cs": SCENE_GAME_LOCATION,
  "Building.cs": SCENE_BUILDING,
  "HoeDirt.cs": SCENE_SOIL,
  "GreenhouseBuilding.cs": "",
});

test("the tile vocabulary is the engine's own questions, and a value is one the engine's switch distinguishes", () => {
  const vocabulary = tileQuestionVocabulary({ decompiled: { "GameLocation.cs": SCENE_GAME_LOCATION } });

  assert.deepEqual(
    vocabulary.triples.map(tileTripleId),
    ["back.diggable", "back.type=dirt", "back.type=stone", "back.water", "buildings"],
    "the population is what GameLocation.cs asks, including the case labels of a switch on one of those questions",
  );
  // The engine asks `Water`/`Back` only inside `isWaterTile`, so a producer that calls the helper HAS asked it. Without
  // this, the only alternative is publishing the literal name, and a helper-mediated read would stay invisible.
  assert.deepEqual(vocabulary.helpers.get("back.water"), ["isWaterTile"]);
});

test("a triple no producer asks is a finding named after the fact; a declared one is not, and it expires", () => {
  const sources = fixture([
    `    private static bool IsWater(GameLocation location) => location.isWaterTile(0, 0);`,
    `    private static bool HasBuilt(GameLocation location) => location.hasTileAt(0, 0, "Buildings");`,
  ]);
  const scene = sceneTileVocabulary({ decompiled: SCENE_DECOMPILED, sources, withheld: {} });

  assert.deepEqual(scene.asked.sort(), ["back.water", "buildings"], "the helper call and the literal layer read");
  assert.deepEqual(
    scene.undecided,
    ["back.diggable", "back.type=dirt", "back.type=stone"],
    "nothing asks the engine whether the tile is diggable, and nothing asks for the map's ground word",
  );
  assert.deepEqual(scene.findings.map((finding) => finding.code), [
    "scene_tile_undecided:back.diggable",
    "scene_tile_undecided:back.type=dirt",
    "scene_tile_undecided:back.type=stone",
  ]);
  assert.equal(scene.findings[0].kind, "scene_tile");
  assert.equal(
    scene.findings[0].id,
    null,
    "a triple nobody decided cannot be baselined away - the decision is what the finding asks for",
  );

  const declared = sceneTileVocabulary({
    decompiled: SCENE_DECOMPILED,
    sources,
    withheld: { "back.diggable": "measured: no action reads the map's own tilling flag", "back.nofishing": "gone" },
  });
  assert.deepEqual(declared.findings.map((finding) => finding.code), [
    "scene_tile_undecided:back.type=dirt",
    "scene_tile_undecided:back.type=stone",
    "stale_scene_withheld_tile:back.nofishing",
  ]);

  // The declaration expires the moment a producer asks the question, which is what keeps the table from becoming a list
  // of things nobody has to do.
  const askedNow = sceneTileVocabulary({
    decompiled: SCENE_DECOMPILED,
    sources: fixture([`    private static string? Diggable(GameLocation location) => location.doesTileHaveProperty(0, 0, "Diggable", "Back");`]),
    withheld: { "back.diggable": "measured: no action reads the map's own tilling flag" },
  });
  assert.ok(askedNow.findings.some((finding) => finding.code === "stale_scene_withheld_tile:back.diggable"));

  // A declaration with no reason is not a decision: it is the shape silence takes once writing it down is legal, so the
  // question stays undecided and the finding still asks for the reason.
  const reasonless = sceneTileVocabulary({ decompiled: SCENE_DECOMPILED, sources, withheld: { "back.diggable": "  " } });
  assert.ok(reasonless.undecided.includes("back.diggable"), JSON.stringify(reasonless.undecided));
  assert.ok(reasonless.findings.some((finding) => finding.code === "scene_tile_undecided:back.diggable"));
});

const BUILDING_MODELS = `
public sealed record BridgeSnapshot(
    IReadOnlyList<BridgeFarmBuildingTarget>? FarmBuildingTargets = null
);

public sealed record BridgeFarmBuildingTarget(string TargetId, int X, int Y, int W, int H, string BuildingType);
`;

const BUILDING_SCHEMA = Object.freeze({
  $defs: {
    snapshot: { properties: { farmBuildingTargets: { type: "array", items: { $ref: "#/$defs/farmBuildingTarget" } } } },
    farmBuildingTarget: { properties: { targetId: {}, x: {}, y: {}, w: {}, h: {}, buildingType: {} } },
  },
});

test("a building fact is readable only if the per-turn text or a projection prints the family carrying it", () => {
  const readable = sceneBuildings({
    decompiled: SCENE_DECOMPILED,
    schema: BUILDING_SCHEMA,
    perTurnFields: new Set(["farmBuildingTargets"]),
  });
  assert.deepEqual(
    readable.rows.map((row) => [row.id, row.carriers, row.readable]),
    [
      ["footprint_origin", ["farmBuildingTargets"], ["farmBuildingTargets"]],
      ["footprint_extent", ["farmBuildingTargets"], ["farmBuildingTargets"]],
      ["human_door", [], []],
      ["own_tile_answer", [], []],
    ],
  );
  assert.deepEqual(readable.findings.map((finding) => finding.code), [
    "scene_building_fact_unpublished:human_door",
    "scene_building_fact_unpublished:own_tile_answer",
  ]);
  assert.equal(readable.counts.readable, 2);

  // THE FIRST INSTANCE, replayed: with no renderer naming the family - the state measured `round98` - the footprint is
  // published and unreadable, and the finding says which family and which fact rather than opening a new question.
  const unread = sceneBuildings({ decompiled: SCENE_DECOMPILED, schema: BUILDING_SCHEMA });
  assert.deepEqual(unread.findings.map((finding) => finding.code), [
    "scene_building_fact_unread:farmBuildingTargets:footprint_origin",
    "scene_building_fact_unread:farmBuildingTargets:footprint_extent",
    "scene_building_fact_unpublished:human_door",
    "scene_building_fact_unpublished:own_tile_answer",
  ]);
  assert.match(unread.findings[0].detail, /farmBuildingTargets is the first instance/u);
  assert.equal(unread.counts.unread, 2);
});

test("a building fact the engine no longer declares is named instead of being reported as covered", () => {
  const drifted = sceneBuildings({
    decompiled: { ...SCENE_DECOMPILED, "Building.cs": "public class Building { }" },
    schema: BUILDING_SCHEMA,
    perTurnFields: new Set(["farmBuildingTargets"]),
  });
  assert.ok(drifted.findings.some((finding) => finding.code === "scene_building_fact_not_in_engine:footprint_origin"));
  assert.ok(drifted.findings.some((finding) => finding.code === "scene_building_fact_not_in_engine:human_door"));
});

const SOIL_SCHEMA = Object.freeze({
  $defs: {
    snapshot: {
      properties: {
        soilTiles: { type: "array", items: { $ref: "#/$defs/soilTile" } },
        machineTargets: { type: "array", items: { $ref: "#/$defs/machineTarget" } },
      },
    },
    soilTile: { properties: { x: {}, y: {}, hoeDirt: {}, surface: {}, surfaceOwner: {} } },
    machineTarget: { properties: { x: {}, y: {}, readyForHarvest: {} } },
  },
});

const SOIL_FROM_THE_GROUND = `    private static IReadOnlyList<BridgeSoilTile> DiscoverSoilTiles(Farmer player)
    {
        return player.currentLocation.terrainFeatures.Pairs.Select(pair => new BridgeSoilTile(0, 0, true, 0, 0, 1, 1, "soil")).ToArray();
    }`;

const MACHINE_FROM_OBJECTS = `    private static IReadOnlyList<BridgeMachineTarget> DiscoverMachineTargets(Farmer player)
    {
        return player.currentLocation.objects.Pairs.Select(pair => new BridgeMachineTarget("id", 0, 0, "(BC)12", "Furnace", true, 0, null, null, null, null, null, null, true)).ToArray();
    }`;

const GROUND_READER = `    private static string? Ground(GameLocation location, Building building, int x, int y)
    {
        if (location.terrainFeatures.TryGetValue(new Vector2(x, y), out TerrainFeature? feature) && feature is Flooring)
            return "path";
        string value = "";
        if (building.doesTileHaveProperty(x, y, "Type", "Back", ref value)) return value;
        if (location.doesTileHaveProperty(x, y, "Type", "Back") is { Length: > 0 } word) return word;
        return location.hasTileAt(x, y, "Buildings") ? "built" : null;
    }`;

test("a tilled-tile row that says nothing about the ground cannot be told from an ordinary field tile", () => {
  const sources = fixture([SOIL_FROM_THE_GROUND, MACHINE_FROM_OBJECTS, GROUND_READER]);
  const withSurface = scenePaving({ decompiled: SCENE_DECOMPILED, schema: SOIL_SCHEMA, sources });

  assert.deepEqual(
    withSurface.rows.map((row) => [row.family, row.states, row.distinguishable]),
    [["soilTiles", ["hoeDirt"], true]],
    "the machine row states `readyForHarvest` too, and it is not a soil row: its discovery reads objects",
  );
  assert.deepEqual(withSurface.notFromTheGround.map((row) => row.family), ["machineTargets"]);
  assert.deepEqual(withSurface.findings.map((finding) => finding.code), []);
  assert.deepEqual(withSurface.counts, {
    routes: 4,
    routesAnswered: 4,
    soilRows: 1,
    distinguishable: 1,
    indistinguishable: 0,
    notFromTheGround: 1,
  });

  // The row that said `hoeDirt: true` and nothing else - the greenhouse's doorstep, measured `round98`.
  const withoutSurface = scenePaving({ decompiled: SCENE_DECOMPILED, schema: SOIL_SCHEMA, sources });
  const bare = scenePaving({
    decompiled: SCENE_DECOMPILED,
    sources,
    schema: {
      $defs: {
        ...SOIL_SCHEMA.$defs,
        soilTile: { properties: { x: {}, y: {}, hoeDirt: {} } },
      },
    },
  });
  assert.equal(withoutSurface.counts.indistinguishable, 0);
  assert.deepEqual(bare.rows.map((row) => [row.family, row.distinguishable]), [["soilTiles", false]]);
  assert.deepEqual(bare.findings.map((finding) => finding.code), ["scene_row_cannot_tell_paved_from_soil:soilTiles"]);
  assert.match(bare.findings[0].detail, /neither surface nor surfaceOwner/u);
});

test("a ground route nothing asks is named, and a route the engine lost is named", () => {
  const unasked = scenePaving({ decompiled: SCENE_DECOMPILED, schema: SOIL_SCHEMA, sources: fixture([SOIL_FROM_THE_GROUND]) });
  assert.deepEqual(
    unasked.routes.filter((route) => route.askedBy === 0).map((route) => route.id).sort(),
    ["back_type", "building_type", "buildings_layer", "flooring"],
    "the soil discovery reads terrainFeatures, and no route is asked by its body",
  );
  assert.ok(unasked.findings.some((finding) => finding.code === "scene_paving_route_unread:building_type"));

  const drifted = scenePaving({
    decompiled: { ...SCENE_DECOMPILED, "Building.cs": "public class Building { }" },
    schema: SOIL_SCHEMA,
    sources: fixture([SOIL_FROM_THE_GROUND]),
  });
  assert.ok(drifted.findings.some((finding) => finding.code === "scene_paving_route_not_in_engine:building_type"));
});

/**
 * L's falsifier is the pre-fix fixture shape, verbatim from the defect: `SpreadDirt` handed the farm a `HoeDirt` at a
 * tile it had chosen, and nothing in the block asked the engine whether that tile is diggable. The greenhouse's stone
 * doorstep is such a tile, and the companion then harvested a ripe cauliflower out of a doorway.
 */
const PREF_FIX_SPREAD_DIRT = `internal sealed partial class FixtureSetup
{
    private static void SpreadDirt(GameLocation location, Vector2 tile)
    {
        location.terrainFeatures[tile] = new StardewValley.TerrainFeatures.HoeDirt();
        location.terrainFeatures[tile].state.Value = 1;
    }
}
`;

const GUARDED_SPREAD_DIRT = `internal sealed partial class FixtureSetup
{
    private static void SpreadDirt(GameLocation location, Vector2 tile)
    {
        FixtureGround.RequireSoil(location, (int)tile.X, (int)tile.Y);
        location.terrainFeatures[tile] = new StardewValley.TerrainFeatures.HoeDirt();
    }
}
`;

test("a hand-made tilled tile that never asks the engine's admission is a world state the engine could not make", () => {
  const unguarded = sceneLegality({ decompiled: SCENE_DECOMPILED, sources: fixture([PREF_FIX_SPREAD_DIRT]) });
  assert.deepEqual(unguarded.sites.map((site) => [site.rule, site.guardedBy]), [
    ["hoeDirt_requires_makeHoeDirt_admission", null],
  ]);
  assert.deepEqual(unguarded.findings.map((finding) => finding.code), [
    "observed_state_the_engine_could_not_have_made:integrations/stardew/farmhandexecutioncontroller.fixture.cs:7:hoeDirt_requires_makeHoeDirt_admission",
  ]);
  assert.match(unguarded.findings[0].detail, /makeHoeDirt/u, "the finding names the engine rule it bypassed");
  assert.equal(unguarded.findings[0].kind, "scene_legality");

  const guarded = sceneLegality({ decompiled: SCENE_DECOMPILED, sources: fixture([GUARDED_SPREAD_DIRT]) });
  assert.deepEqual(guarded.findings, []);
  assert.equal(guarded.counts.guarded, 1);

  // The rule itself is checked against the engine: a decompiled map with no `makeHoeDirt` means the rule has expired,
  // and a legality section that kept judging sites against a rule the engine no longer enforces is worse than none.
  const drifted = sceneLegality({
    decompiled: { ...SCENE_DECOMPILED, "GameLocation.cs": "public class GameLocation { }" },
    sources: fixture([GUARDED_SPREAD_DIRT]),
  });
  assert.deepEqual(drifted.findings.map((finding) => finding.code), [
    "scene_legality_rule_not_in_engine:hoeDirt_requires_makeHoeDirt_admission",
  ]);
});

test("a scene section without its engine source is blocked, never green", () => {
  const report = observe({ decompiled: { ...DECOMPILED, "GameLocation.cs": SCENE_GAME_LOCATION } });

  assert.ok(report.scene.blocked.includes("buildings:Building.cs"), JSON.stringify(report.scene.blocked));
  assert.ok(report.scene.blocked.includes("paving:Building.cs"), JSON.stringify(report.scene.blocked));
  // The soil half has its own file, so a checkout with Building.cs and no HoeDirt.cs blocks K on the SECOND source.
  const withoutSoil = observe({
    decompiled: { ...DECOMPILED, "GameLocation.cs": SCENE_GAME_LOCATION, "Building.cs": SCENE_BUILDING },
  });
  assert.ok(withoutSoil.scene.blocked.includes("paving:HoeDirt.cs"), JSON.stringify(withoutSoil.scene.blocked));
  assert.equal(withoutSoil.scene.paving.measured, false);
  assert.equal(report.scene.buildings.measured, false);
  assert.deepEqual(report.scene.buildings.findings, [], "a section that measured nothing reports no verdict either");
  assert.equal(report.ok, false, "the report fails rather than passing on an empty population");
  assert.ok(
    report.scene.tileVocabulary.measured,
    "the sections are independent: the map vocabulary was measurable from the one file present",
  );
});

test("the scene layer on the real tree: the engine's own questions, and the reds it produces today", { skip: DECOMPILE_ROOT_ABSENT }, () => {
  const report = observeActionGaps({});
  assert.deepEqual(report.scene.blocked, [], "every scene section measured: the decompiled tree is here");

  // I - 27 questions the engine asks of a map: 17 asked by a producer, 10 declared withheld, 0 undecided. The five the
  // audit found undecided (back.lockeddoormessage, back.nofurniture, back.spawnable, back.treasure,
  // buildings.passable) were each decided by hand in SCENE_WITHHELD_TILES, and this asserts they carry a reason rather
  // than only that the count moved.
  const vocabulary = report.scene.tileVocabulary;
  assert.equal(vocabulary.rows.length, 27);
  assert.equal(vocabulary.asked.length, 18);
  assert.equal(vocabulary.withheld.length, 9);
  assert.deepEqual(
    vocabulary.undecided,
    [],
    "no engine question about a map tile is left for nobody to answer: each is asked by a producer or declared withheld with the fact that makes it not a scene fact",
  );
  for (const id of [
    "back.lockeddoormessage",
    "back.nofurniture",
    "back.spawnable",
    "back.treasure",
    "buildings.passable",
  ]) {
    const decided = vocabulary.rows.find((row) => row.id === id);
    assert.ok(decided !== undefined, `${id} is in the population`);
    assert.ok(decided.withheld !== null, `${id} is decided`);
    assert.ok(decided.withheld.trim().length > 0, `${id} carries the reason it was withheld`);
  }
  // The values are the engine's ground switch, and `Type` is served by the one reader that asks it.
  assert.ok(vocabulary.population.includes("back.type=stone"), vocabulary.population.join(", "));
  assert.ok(vocabulary.population.includes("back.type=wood"));
  const groundWord = vocabulary.rows.find((row) => row.id === "back.type=stone");
  assert.ok(groundWord.askedBy >= 1, "the map's ground word is asked by a producer");
  assert.ok(groundWord.readers.some((reader) => reader.endsWith("GroundSurface.cs")), groundWord.readers.join(", "));
  assert.equal(vocabulary.unparsed.length, 11, "calls with a computed layer are counted, not silently dropped");

  // J - four engine building facts, and all four are carried by a building row AND printed without an observe. The two
  // that were red when this section was written are the two `round98` put in front of her: the door at `28,15` that the
  // line printed as `没有门`, and the stone step its own tile data claims while the map under it says `Diggable`.
  const buildings = report.scene.buildings;
  assert.deepEqual(buildings.counts, { facts: 4, carried: 4, readable: 4, unpublished: 0, unread: 0 });
  assert.deepEqual(
    buildings.rows.filter((row) => row.carriers.length === 0).map((row) => row.id),
    [],
    "every building fact the engine answers has a field on the row it would reach her through",
  );
  for (const row of buildings.rows)
    assert.ok(
      row.carriers.includes("farmBuildingTargets") && row.readable.includes("farmBuildingTargets"),
      `${row.id} is carried and printed by farmBuildingTargets: ${JSON.stringify(row)}`,
    );

  // K - every ground route is asked, and every one of the eight tilled-tile rows says which ground it is about: the
  // surface is the SAME reading on all of them, because a second spelling of "is this paved" is the defect the round98
  // fix removed (the six that read as field tiles - a crop, a pick, a scythe crop, a fertilizer, a clear, a dug spot - were
  // `scene_row_cannot_tell_paved_from_soil` until the SoilTile/SeedTarget pair became the rule rather than the exception).
  const paving = report.scene.paving;
  assert.deepEqual(paving.counts, {
    routes: 4,
    routesAnswered: 4,
    soilRows: 5,
    distinguishable: 5,
    indistinguishable: 0,
    notFromTheGround: 1,
  });
  assert.deepEqual(
    paving.rows.map((row) => [row.family, row.ground]),
    [
      ["artifactSpotResultTargets", ["surface", "surfaceOwner"]],
      ["cropTargets", ["surface", "surfaceOwner"]],
      ["fertilizerTargets", ["surface", "surfaceOwner"]],
      ["hoeDirtTargets", ["surface", "surfaceOwner"]],
      ["seedTargets", ["surface", "surfaceOwner"]],
    ],
    "a row that states a HoeDirt fact states the ground under it, with the owner field beside the word",
  );

  // L - one engine rule over the sites that hand-make ground. Re-measured 2026-12-04: ZERO, because the two it used to name
  // moved into `FixtureGround.cs`, which builds the feature with its location and asks the engine's own admission - the
  // structural fix this rule was written to force. The rule still runs (`rules: 1`): a new hand-made `new HoeDirt()` in a
  // fixture reappears here as a site with `guarded: 0`, which is the violation the section reports.
  assert.deepEqual(report.scene.legality.counts, { rules: 1, sites: 0, guarded: 0, violations: 0 });
  assert.deepEqual(report.scene.legality.sites, []);
  const sceneFindings = report.findings.filter((finding) => finding.kind.startsWith("scene_"));
  assert.deepEqual(
    sceneFindings.map((finding) => finding.code),
    [],
    `no engine question about a map tile or a structure is left unpublished or unread: ${sceneFindings.map((finding) => finding.code).join(", ")}`,
  );
  assert.ok(report.findings.every((finding) => finding.id === null || !finding.kind.startsWith("scene_")));
});
