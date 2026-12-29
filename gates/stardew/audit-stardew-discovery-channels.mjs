#!/usr/bin/env node
// red-proof: inject  renaming the schema's `cropTargets` property in protocol/bridge-v1.schema.json -> exit 1,
//   `[missing_envelope_schema_field] 1: water_crop`, `1 gap(s)`
//   (protocol/bridge-v1.schema.json)
// red-proof: history 8 executed over the Mod sources of 9bb16fda - the revision round57 measured - -> exit 1,
//   `tillability producers examined 11 · agree 2 · different word 1 (buildable) · disagree 8`, naming
//   FarmhandForEachFarmWorld.cs:393 (`assigns tillable from this.farm.doesTileHaveProperty(x, y, "Diggable", "Back")`),
//   farmhandexecutioncontroller.cs:3212 (the projection's own clause list), and the five ModEntry.Fixtures sites.
//   The same script over the fixed tree -> exit 0, `examined 5 · agree 4 · different word 1 · disagree 0`.
// Discovery-channel audit for the Stardew action surface.
//
// An action is not usable just because it is registered: the Agent must also be
// able to (1) see the action as a tool and (2) name a real target for it. The
// second leg is a four-hop chain owned by four different layers:
//
//   1. Mod wire        - integrations/stardew/src/Core/Models/BridgeProtocolModels.cs
//                        declares IReadOnlyList<BridgeXTarget>? XTargets
//   2. Host projection - host/src/extensions/stardew/bridge/protocol.ts validates and types the field
//   3. Envelope schema - protocol/bridge-v1.schema.json admits the field under
//                        $defs/snapshot (additionalProperties:false, so a
//                        missing entry makes the field unshippable)
//   4. Agent contract  - host/src/extensions/stardew/tools/game-tools.ts names the field in the tool
//                        description so the Agent knows where to read it
//
// Two more hops were added when the missing channels stopped being about targets:
//
//   5. Content tables   - every `Game1.*Data` cache the Mod's own C# touches must be askable through
//                        `look_up({ subject: "data", table })`, or carry a stated reason here. The
//                        population is scanned out of the Mod's sources (and, when the decompiled tree is
//                        present, out of `Game1.cs` too, so a table a future game version adds is a finding).
//   6. Building state   - the `Building` members an action depends on, and the channel that carries each to
//                        the Agent. This is where the owner's question is answered in code: a coop under
//                        construction, with no chest, no fish pond and no obelisk, is published as a row
//                        only by `farmBuildingTargets` - and that family is capped, so the cap must drop
//                        finished buildings before the one being built.
//
// Any hole in the chain is silent: the game state exists, the Mod sends it, and
// the Agent still cannot act. This tool reports per-action holes rather than a
// single pass/fail, and exits non-zero when a target-bearing action has one.

export const gateDeclaration = {
  id: "audit-stardew-discovery-channels",
  domain: "stardew",
  tier: "l1",
  kind: "contract",
};

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { frozenStringArray } from "./check-action-surface-parity.mjs";
import { blankCommentsAndStrings, braceEnd } from "../../tools/lib/gate-preamble.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SURFACE = "integrations/stardew/action-development/contracts/generated/action-surface.v1.json";
const MODELS = "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs";
const PROTOCOL = "host/src/extensions/stardew/bridge/protocol.ts";
const SCHEMA = "protocol/bridge-v1.schema.json";
const TOOLS = "host/src/extensions/stardew/tools/game-tools.ts";
const ACTION_REGISTRY = "host/src/extensions/stardew/tools/action-registry.ts";
const MOD_SOURCE_ROOT = "integrations/stardew";
const CONTENT_QUERY_FILE = "ContentDataQuery.cs";
const TILE_AREA_QUERY_FILE = "TileAreaQuery.cs";
// The compact tile wire moved the facts OUT of one fat row: the row itself is still built here, the legend and the
// addressed detail are written by the encoder. The gate reads both, because a fact the Mod reads and no surface publishes
// must stay a finding wherever it moved to.
const TILE_AREA_ROW_FILE = "BridgeTileAreaRow.cs";
const TILE_AREA_GRID_FILE = "TileAreaGridEncoding.cs";
const PLAN_SCRIPT = "host/src/extensions/stardew/tools/body-program-script.ts";
const PLAN_LIFECYCLE_DECLARATIONS = "host/src/plan-lifecycles/plan-action-lifecycles.ts";

/**
 * The snapshot field each action's opaque target is published under.
 *
 * This is the observation contract, declared once here rather than scraped from
 * tool prose: if the prose is wrong the audit must still catch it, which is
 * exactly how the craft_item/cook_recipe `recipeTargets` drift was found.
 */
export const TARGET_FIELD = Object.freeze({
  pickup_item: "ItemTargets",
  water_crop: "CropTargets",
  plant_seed: "SeedTargets",
  fertilize_tile: "FertilizerTargets",
  machine_inspect: "MachineTargets",
  machine_load: "MachineTargets",
  machine_collect_output: "MachineTargets",
  collect_animal_product: "AnimalProductTargets",
  feed_animal: "FeedTroughTargets",
  use_item: "FoodTargets",
  harvest_crop: "CropTargets",
  place_wood_fence: "WoodFenceTargets",
  place_crab_pot: "CrabPotPlacementTargets",
  bait_crab_pot: "CrabPotTargets",
  chop_tree: "TreeChopSourceTargets",
  break_rock: "RockSourceTargets",
  clear_hoedirt: "HoeDirtTargets",
  dig_artifact_spot: "ArtifactSpotTargets",
  refill_watering_can: "RefillWateringCanTargets",
  // This action reads the clump's own parentSheetIndex to decide which tool it demands, so its target is the clump entity.
  break_resource_clump: "DebrisTargets",
  npc_relationship: "NpcRelationshipTargets",
  interact_npc_with_item: "NpcRelationshipTargets",
  // talk_to_npc names the villager through the same published family target list
  // (see farmhandexecutioncontroller.npcactions.cs); only this declaration was
  // missing, so the audit could not verify its discovery leg at all.
  talk_to_npc: "NpcRelationshipTargets",
  // Both wearable actions name the actor's OWN body slots through the same published list
  // (WearableTargets). dismount_transport publishes no target list: its subject is the actor's own
  // mount, so it has no discovery leg to declare here (the same reason advance_day has none).
  // The chest repaint names the chest through ColorTargets, whose entries carry the tile AND the colour the
  // chest currently has (so a caller can see whether a repaint would move anything).
  color_placed_object: "ColorTargets",
  equip_wearable: "WearableTargets",
  unequip_wearable: "WearableTargets",
  pet_animal: "PetTargets",
  water_pet_bowl: "PetBowlTargets",
  water_slime_hutch_trough: "SlimeHutchTroughTargets",
  // The container pair names a container ENTITY through the one `chests` family: each row is the container and
  // its whole contents, and both actions take `chestId` + `expectedQualifiedItemId` straight out of it. The two
  // rows here used to name `ChestStoreTargets` / `ChestRetrieveTargets`, which were collected because the
  // actions could not yet name a container.
  chest_store: "Chests",
  chest_retrieve: "Chests",
  harvest_tree_moss: "TreeChopSourceTargets",
  plant_sapling: "TreeSaplingTargets",
  cut_weeds: "WeedTargets",
  craft_item: "CraftingRecipeTargets",
  cook_recipe: "CookingRecipeTargets",
  collect_crab_pot_output: "CrabPotTargets",
  ship_item: "ShippingBinTargets",
  // Loop-closure wave (2026-10-04): the 14 lane actions each advertise a
  // target/destination field in the Mod snapshot (and the corresponding Host
  // union + schema entry).
  harvest_bush: "BushTargets",
  harvest_fruit_tree: "FruitTreeTargets",
  shake_tree: "TreeChopSourceTargets",
  take_pedestal_item: "PedestalTargets",
  toggle_fence_gate: "FenceGateTargets",
  clear_cask: "CaskTargets",
  dress_mannequin: "MannequinTargets",
  set_sign_display: "SignTargets",
  deposit_silo_hay: "SiloTargets",
  toggle_tool_light: "LanternSlots",
  use_raft: "RaftTargets",
  mount_transport: "HorseTargets",
  enter_mine: "MineEntranceTargets",
  // The way OUT of a mine level reads the SAME family: `MineShaft.checkAction` opens the exit ladder's
  // `ExitMine` question from a tile in the same `Buildings` layer, and `DiscoverMineEntranceTargets`
  // publishes both ladder kinds under one opaque id family (`mine_entrance_<16 hex>`), because a caller
  // cannot tell the kinds apart. Declared here rather than adding a snapshot field the action never reads.
  exit_mine: "MineEntranceTargets",
  // `fish_here` names one water tile through the engine's own castable answer (`canFishHere` + `isTileFishable`),
  // published as `waterTargets`; the id each row carries is the address the handler recomputes for that tile before
  // it casts, so a stale row is refused by name rather than cast at.
  fish_here: "WaterTargets",
  // Added by the minecart lane after this table was written; the audit caught the
  // omission rather than letting the action ship with an unverified discovery leg.
  ride_minecart: "MinecartTargets",
  // cut_grass targets the TerrainFeature `Grass`, whose discovery field is
  // `grassTargets` — distinct from the Object-layer `cut_weeds`/`weedTargets`.
  cut_grass: "GrassTargets",
  // Actions added by the neighbouring lanes after this table was written. Their
  // snapshot fields already existed (`MineElevatorFloorTargets`, `ShopTargets`,
  // `ObeliskTargets`, `AnimalDoorTargets`) and `withdraw_silo_hay` shares the
  // `SiloTargets` list that `deposit_silo_hay` reads; only this declaration was
  // missing, so the audit could not verify their discovery leg at all. Declared
  // here rather than left out, so the remaining hops are checked for real.
  select_mine_elevator_floor: "MineElevatorFloorTargets",
  withdraw_silo_hay: "SiloTargets",
  use_obelisk: "ObeliskTargets",
  toggle_animal_door: "AnimalDoorTargets",
  // build_farm_building names its site AND reads back the buildings already standing through the
  // lane's one `farmBuildingTargets` array.
  build_farm_building: "FarmBuildingTargets",

  // The world-object lane. All three read the lane's single projection, so all three
  // discover their target through `worldObjectTargets`.
  place_owned_object: "WorldObjectTargets",
  clear_twig: "WorldObjectTargets",
  remove_placed_item: "WorldObjectTargets",
  // The furniture pickup names a piece through the same lane projection: `DiscoverWorldObjectTargets`
  // publishes `placed_furniture` rows with `slot: -1`, because no tool lifts one - the pickup is the
  // action that does.
  move_placed_furniture: "WorldObjectTargets",
  // The furniture-and-decoration wave names its target through the same array: the rotation and the
  // fence removal act on a `placed_furniture` row, and the tank and pedestal name the piece that holds
  // the item. Same projection, four more consumers.
  rotate_furniture: "WorldObjectTargets",
  // The posture lands on a seat the discovery already publishes: `sit_seat` names a `placed_furniture` row (the piece,
  // not the tile) exactly as the furniture wave does, so it declares the same projection it reads.
  // A TEAMMATE IS ADDRESSED THROUGH THE OBSERVATION'S OWN PLAYER LIST, not a target family: `expectedTargetId` is a
  // multiplayer player id, and the only place this snapshot publishes one is `otherFarmers` (the engine's dictionary of the
  // players standing on this map, `bridge-v1.schema.json`). Without this row the audit bails at `undeclared_target_field`
  // and never checks the payload against the schema at all.
  offer_gift_to_player: "OtherFarmers",
  sit_seat: "WorldObjectTargets",
  remove_fence: "WorldObjectTargets",
  put_item_in_fish_tank: "WorldObjectTargets",
  place_item_on_pedestal: "WorldObjectTargets",
  break_container: "WorldObjectTargets",
  shop_purchase: "ShopTargets",
  // The building-chest pair. Both name a chest a BUILDING declares in its own data
  // (Data/Buildings -> BuildingData.Chests), published as `buildingChestTargets`.
  load_building_chest: "BuildingChestTargets",
  collect_building_chest_output: "BuildingChestTargets",
  // The three newest discovery channels. Without these the audit reports the field as undeclared and
  // cannot verify the payload against the frozen schema at all.
  pan_ore: "PanSites",
  use_warp_item: "WarpItemTargets",
  claim_mail_attachment: "MailboxTargets",
  // The queue/museum/tailoring wave. The Mod publishes every one of these lists
  // (BridgeProtocolModels.cs) and the Host validates every field, but this table had
  // no row, so the audit bailed at `undeclared_target_field` without ever checking
  // the Mod/Host/schema legs. `build_farm_building` already had its row and was the
  // one that reached `missing_envelope_schema_field`.
  clear_fish_pond: "FishPondTargets",
  // `open_geode` takes no tile: its whole address is a backpack slot and the item id that slot must hold, which is
  // exactly what `inventoryItemFacts` rows carry (`BridgeInventoryItemFact(slot, qualifiedItemId, name, stack)`). The
  // counter it cracks at is the location's own, so there is no entity family to name here.
  open_geode: "InventoryItemFacts",
  accept_daily_quest: "DailyQuestTargets",
  accept_special_order: "SpecialOrderTargets",
  claim_museum_reward: "MuseumRewardTargets",
  // Both tailoring acts read the one sewing-machine projection.
  tailor_clothing: "TailoringTargets",
  dye_clothing_with_item: "TailoringTargets",
});

/** Actions that carry a target but whose target is not a snapshot list. */
const NON_SNAPSHOT_TARGET_ACTIONS = Object.freeze([
  "navigate_to_destination", // destination selector, resolved by the Mod
  "travel", // source tile of a native warp
  "enter_exit", // tile of a door/warp
  "move_to_tile", // raw coordinates
  "till_soil",
  "equip_tool",
  "express_emote",
  "face_direction",
  "advance_day", // no arguments at all: the actor's own bed is the target
]);

/**
 * The declaration that decides the plan vocabulary: which lifecycles a builder method is generated for, and which
 * argument kinds a Body Program node may carry.
 *
 * <p>
 * Read from the builder's own source rather than restated, because the two lists ARE the surface: `planActionsFromRegistrations`
 * filters on them, so a gate that spelled them again could agree with itself while the builder disagreed with both.
 * </p>
 */
export function planVocabularyDeclaration(source) {
  const read = (name) => {
    const match = String(source).match(
      new RegExp(`\\b(?:const|let|var)\\s+${name}\\b[^=]*=\\s*Object\\.freeze\\(\\[([^\\]]*)\\]`, "u"),
    );
    if (match === null) return null;
    const values = [...match[1].matchAll(/"([a-z_]+)"/gu)].map((entry) => entry[1]);
    return values.length === 0 ? null : values;
  };
  const lifecycles = read("PLAN_ACTION_LIFECYCLES");
  const argumentTypes = read("PLAN_ARGUMENT_TYPES");
  if (lifecycles === null || argumentTypes === null) return null;
  return Object.freeze({ lifecycles: Object.freeze(lifecycles), argumentTypes: Object.freeze(argumentTypes) });
}

/** Whether the plan builder generates a method for this action, by the same three tests the builder applies. */
export function inPlanVocabulary(action, declaration) {
  if (declaration === null || action.kind !== "execution") return false;
  if (!declaration.lifecycles.includes(action.lifecycle)) return false;
  const types = Object.values(action.argumentSchema ?? {}).map((argument) => argument?.type);
  return types.every((type) => declaration.argumentTypes.includes(type));
}

function read(relative) {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

/**
 * The engine content caches the Agent cannot ask about, and why not.
 *
 * <p>
 * Two kinds only, because they are the only two honest answers: the fact reaches the Agent some other way (an action
 * already publishes the row that carries it), or the table is engine bookkeeping no action chooses from. A third
 * kind - "nobody got round to it" - is what this table exists to make impossible; it is a finding, not a reason.
 * </p>
 * <p>
 * An entry EXPIRES: a reason naming a cache the Mod no longer references, or one a `look_up data` table now covers, is
 * `stale_content_table_reason`. The list may not silently outlive the tables it excuses.
 * </p>
 */
export const CONTENT_TABLE_REASONS = Object.freeze({
  "Game1.characterData": {
    kind: "published_by_action",
    reason:
      "`Data/Characters` describes the villagers the world already identifies by name; `npcRelationshipTargets` publishes the row an action chooses from (name, tile, relationship) and a handler reads the definition through `DataLoader` when the native call needs it",
  },
  "Game1.fruitTreeData": {
    kind: "published_by_action",
    reason:
      "a fruit tree's own growth state is published from `terrainFeatures` as `fruitTreeTargets`; the definition is read through `DataLoader` when an action needs it",
  },
  "Game1.pantsData": {
    kind: "published_by_action",
    reason:
      "the worn pants are published as the actor's equipped wearable (`wearableTargets`), which is what `unequip_wearable` names",
  },
  "Game1.shirtData": {
    kind: "published_by_action",
    reason:
      "the worn shirt is published as the actor's equipped wearable (`wearableTargets`), which is what `unequip_wearable` names",
  },
  "Game1.petData": {
    kind: "published_by_action",
    reason:
      "the household pet is published from the world as `petTargets` (tile, pet type, whether it was petted); the definition is read through `DataLoader`",
  },
  "Game1.floorPathData": {
    kind: "engine_bookkeeping",
    reason:
      "`Data/FloorsAndPaths` is the indoor walkability map the native pathfinder reads; `navigate_to_destination` drives that pathfinder and the path itself is the action's result, not a row",
  },
  "Game1.jukeboxTrackData": {
    kind: "engine_bookkeeping",
    reason: "`Data/JukeboxTracks` is the jukebox catalogue; no action plays a jukebox track",
  },
  "Game1.locationContextData": {
    kind: "engine_bookkeeping",
    reason:
      "`Data/LocationContexts` is the fish/forage/artifact table the ENGINE consults per location; no action chooses a target from it, and the definitions are read through `DataLoader` when a native call needs them",
  },
  "Game1.weaponData": {
    kind: "engine_bookkeeping",
    reason:
      "`Data/Weapons` (damage, knockback); the surface publishes no combat action, so no row is chosen from this table",
  },
});

/** The two kinds a content-table reason may be. */
export const CONTENT_TABLE_REASON_KINDS = Object.freeze(["published_by_action", "engine_bookkeeping"]);

/**
 * The `Building` members an action depends on, and the channel that carries each to the Agent.
 *
 * <p>
 * The owner's question lives in the second row: a coop under construction, with no chest, no fish pond and no obelisk,
 * reaches the Agent only through `doorTargets` (no radius bound, `farmhandexecutioncontroller.cs:2814/2823`, skipping
 * `!HasIndoors()`), and `doorTargets` carries a warp, not a countdown. So the countdown has exactly one channel -
 * `farmBuildingTargets` `built` rows - and that family is capped at `BuildFarmBuildingTargetLimit`. A cap that drops the
 * last building in `location.buildings` order can drop the one being built, which is why the Mod orders the countdown
 * first and why this audit goes red if that ordering disappears.
 * </p>
 */
export const BUILDING_STATE_CHANNELS = Object.freeze([
  { member: "buildingType", family: "FarmBuildingTargets", field: "buildingType" },
  { member: "daysOfConstructionLeft", family: "FarmBuildingTargets", field: "daysOfConstructionLeft" },
  // The boolean itself is not a fact the Agent acts on: the building's human door IS the fact, and it is published
  // exactly when `HasIndoors()` is true, which is the same test the discovery makes.
  { member: "HasIndoors()", family: "DoorTargets", field: null, source: "HasIndoors()" },
  { member: "humanDoor", family: "DoorTargets", field: null, source: "getPointForHumanDoor()" },
  { member: "animalDoor", family: "AnimalDoorTargets", field: null, source: "animalDoor" },
]);

/** Every `Game1.<name>Data` cache the Mod's own C# names. */
const CONTENT_TABLE_REFERENCE = /Game1\.(\w+Data)\b/gu;

/** Every content cache `Game1.cs` declares (`public static IDictionary<string, X> nameData;`). */
const ENGINE_CONTENT_TABLE = /public static IDictionary<[^>]*>\s+(\w+Data);/gu;

/**
 * The Mod's own sources, minus the test project and the build outputs.
 *
 * The population of the content-table hop is scanned out of these, never listed by hand: a cache the Mod starts
 * touching is a table the Agent must be able to ask about, and nothing in this file has to change for it to count.
 */
export function loadModSources({ root = ROOT, directory = MOD_SOURCE_ROOT } = {}) {
  const sources = [];
  const stack = [path.join(root, directory)];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (["tests", "bin", "obj", "action-development"].includes(entry.name)) continue;
        stack.push(absolute);
        continue;
      }
      if (!entry.name.endsWith(".cs")) continue;
      sources.push({
        path: path.relative(root, absolute).split(path.sep).join("/"),
        source: readFileSync(absolute, "utf8"),
      });
    }
  }
  return sources;
}

/**
 * The tables `look_up({ subject: "data" })` exposes, parsed from the Mod's own registry.
 *
 * The registry is the one place a table is declared: its engine asset and the cache property it is the parsed form
 * of. Parsing it here rather than keeping a list is what makes "the Agent can ask this table" a measurement instead of
 * a promise - and a formatting change that hides an entry fails CLOSED (every table then reads as unreachable).
 */
export function contentTableRegistry(query) {
  const tables = [];
  const marks = [...query.matchAll(/\["([A-Za-z]+)"\]\s*=/gu)];
  for (let index = 0; index < marks.length; index += 1) {
    const start = marks[index].index;
    const end = index + 1 < marks.length ? marks[index + 1].index : query.length;
    const block = query.slice(start, end);
    const asset = block.match(/"(Data\/[^"]+)"/u);
    const cache = block.match(/"(Game1\.\w+Data|DataLoader\.\w+)"/u);
    if (asset !== null && cache !== null) tables.push({ table: marks[index][1], asset: asset[1], cache: cache[1] });
  }
  return tables;
}

/**
 * The one function that answers "can this tile be hoed", and the boolean projection the publications read.
 *
 * <p>
 * `DescribeSoilRefusal` is the authority because it is what `till_soil` itself refuses on
 * (`farmhandexecutioncontroller.resourcetoolactions.cs` asks it at both the request and the execution site); the
 * boolean is a projection of it rather than a second clause list. The names are the population's two ends, declared
 * once here so a rename is a finding instead of a silently empty scan.
 * </p>
 */
export const TILLABILITY_AUTHORITY = "DescribeSoilRefusal";
export const TILLABILITY_PROJECTION = "IsTillableTile";

/**
 * The permanent half of that walk: the ground's own admission, with whatever stands on it left out.
 *
 * <p>
 * The walk answers two different questions of one tile - "will this ground ever admit the Hoe" and "does this tile admit
 * it now" - and the second is the first plus the occupant clause. A STRIP OF GROUND needs the first: the farm is one field
 * with rocks, weeds and grass on it, and a strip measured over ground that is already clear answered `28x19` for a field
 * that holds any patch you like. Splitting them is only lawful while they stay ONE walk, so this name is the join the
 * gate checks: the authority must call it, and its body must carry the map's `Diggable` read. Written in one member, the
 * paragraphs that explain the clauses and the clauses themselves had to travel together; split, the explanation would be
 * the only copy of the second half and nothing would fail when it drifted.
 * </p>
 */
export const TILLABILITY_GROUND_AUTHORITY = "DescribeSoilGroundRefusal";

/**
 * Members that read the engine's `Diggable` property while answering a DIFFERENT word.
 *
 * <p>
 * This bucket is not an exemption list and must not become one. An entry here says the member answers another
 * question - `IsBuildableAtLocation` answers `buildable`, which the engine itself treats as implied by `Diggable` -
 * so two words that happen to read one property stay two words. "We have not got to it yet" is a defect, not an
 * entry; the gate fails a stale entry the moment the member stops reading the property, and the test asserts that the
 * words the source actually answers are distinct and that none of them is `tillable` - a bucket holding the same word
 * twice would be a pattern rather than a different question.
 * </p>
 */
export const TILLABILITY_DIFFERENT_WORD = Object.freeze([
  {
    symbol: "IsBuildableAtLocation",
    word: "buildable",
    why: "a farm building's footprint is placeable ground, not the hoe's admission; the engine's own isBuildable accepts Diggable as one sufficient arm of a rule with its own Buildable property and rectangle",
  },
]);

/**
 * Every producer of a tillability answer, and whether it reaches the one authority.
 *
 * <p>
 * The population is scanned, not listed: a tillability answer in this Mod is either a READ of the map's own
 * `Diggable` property or a PUBLICATION of a field named `tillable` (`bool tillable = ...`, `["tillable"] = ...`,
 * `Tillable: ...`). Both shapes are found by their text, so a fourth producer written tomorrow is a finding without
 * this file changing - which is the property the previous population, the wire's `tileAreaRow`, did not have: it
 * examined the rectangle and never saw the `for_each` row where the disagreement actually shipped.
 * </p>
 * <p>
 * "Agree" is a chain, not a claim: a read agrees only inside the authority's own body (or inside a declared
 * different word), a publication agrees only when its expression calls the projection, and the projection agrees only
 * when it calls the authority and carries no clause of its own. A projection that grows a second `Diggable` read is
 * exactly the re-derivation this measures.
 * </p>
 */
export function tillabilityProducers(modSources) {
  const measured = modSources !== null;
  const sources = modSources ?? [];
  const authority = memberRange(sources, TILLABILITY_AUTHORITY);
  const ground = memberRange(sources, TILLABILITY_GROUND_AUTHORITY);
  const projection = memberRange(sources, TILLABILITY_PROJECTION);
  const otherWords = TILLABILITY_DIFFERENT_WORD.map((entry) => ({
    ...entry,
    range: memberRange(sources, entry.symbol),
  }));
  const { rows, words } = tillabilitySites(sources, authority, ground, otherWords);

  // The ends of the chain are producers in their own right, so they are counted even while they agree: the walk
  // that answers the question (in both its halves), and the boolean every publication reads. A population that only
  // listed the sites that had gone wrong could not say "examined 5, agree 4".
  if (authority !== null) rows.push(oneWalk(authority, ground));
  if (ground !== null) rows.push(oneGroundWalk(ground, authority));
  if (projection !== null) rows.push(oneBoolean(projection));

  const gaps = [];
  if (measured) {
    if (authority === null) gaps.push({ subject: TILLABILITY_AUTHORITY, gap: "tillability_authority_missing" });
    if (projection === null) gaps.push({ subject: TILLABILITY_PROJECTION, gap: "tillability_projection_missing" });
    for (const entry of otherWords)
      if (entry.range === null || !entry.range.text.includes('"Diggable"'))
        gaps.push({ subject: entry.symbol, gap: `tillability_different_word_stale:${entry.symbol}` });
    if (rows.length === 0) gaps.push({ subject: "tillability", gap: "tillability_producers_unread" });
    if (otherWords.length > 0 && words.length === 0)
      gaps.push({ subject: "tillability", gap: "tillability_different_words_unread" });
  }
  for (const found of rows)
    if (!found.agrees && found.word === null) gaps.push({ subject: found.site, gap: "tillability_producer_disagrees" });

  return {
    measured,
    examined: rows.length,
    agree: rows.filter((found) => found.agrees).length,
    differentWord: rows.filter((found) => !found.agrees && found.word !== null).length,
    disagree: rows.filter((found) => !found.agrees && found.word === null).length,
    words,
    rows,
    gaps,
  };
}

/** The one walk, counted as a producer of the answer it owns. */
function oneWalk(authority, ground) {
  const found = {
    site: `${authority.path}:${authority.line}`,
    kinds: [`is the one walk (${TILLABILITY_AUTHORITY})`],
    agrees: true,
    word: null,
    why: [],
  };
  // The map's `Diggable` read lives in the ground half now, so "this walk reads it" is true when the authority CALLS that
  // half. A body that reads the property itself is the older, single-member shape and is still the same walk.
  if (ground !== null && authority.text.includes(`${TILLABILITY_GROUND_AUTHORITY}(`)) return found;
  if (!authority.text.includes('"Diggable"'))
    refuse(found, `${TILLABILITY_AUTHORITY} no longer reads the map's Diggable property, so it answers nothing`);
  return found;
}

/** The permanent half of that walk, counted beside it - and red when the walk does not call it. */
function oneGroundWalk(ground, authority) {
  const found = {
    site: `${ground.path}:${ground.line}`,
    kinds: [`is the ground half of the walk (${TILLABILITY_GROUND_AUTHORITY})`],
    agrees: true,
    word: null,
    why: [],
  };
  if (!ground.text.includes('"Diggable"'))
    refuse(found, `${TILLABILITY_GROUND_AUTHORITY} no longer reads the map's Diggable property, so it answers nothing`);
  if (authority === null || !authority.text.includes(`${TILLABILITY_GROUND_AUTHORITY}(`))
    refuse(
      found,
      `is not called by ${TILLABILITY_AUTHORITY}, so the ground half and the occupancy half are two walks about one tile`,
    );
  return found;
}

/** The boolean every publication reads, counted beside the walk it must be a projection of. */
function oneBoolean(projection) {
  const found = {
    site: `${projection.path}:${projection.line}`,
    kinds: [`is the one boolean (${TILLABILITY_PROJECTION})`],
    agrees: true,
    word: null,
    why: [],
  };
  if (!projection.text.includes(`${TILLABILITY_AUTHORITY}(`))
    refuse(found, `does not ask ${TILLABILITY_AUTHORITY}, so it is a second clause list rather than a projection`);
  if (projection.text.includes('"Diggable"'))
    refuse(found, "reads the map's Diggable property itself, which is the re-derivation this measures");
  return found;
}

/**
 * Every site in the Mod's sources that answers the question, one row per `path:line`.
 *
 * <p>
 * A site can be several things at once - the `for_each` row both read the property and assigned the local - so the kinds
 * accumulate on one row and a reader sees one place to fix rather than two spellings of one defect.
 * </p>
 */
function tillabilitySites(sources, authority, ground, otherWords) {
  const sites = new Map();
  const at = (source, index, kind) => {
    const key = `${source.path}:${lineOf(source.source, index)}`;
    const existing = sites.get(key);
    if (existing !== undefined) {
      if (!existing.kinds.includes(kind)) existing.kinds.push(kind);
      return existing;
    }
    const created = { site: key, kinds: [kind], agrees: true, word: null, why: [] };
    sites.set(key, created);
    return created;
  };
  const words = [];
  for (const source of sources) {
    // A DOC COMMENT IS NOT A READ. The prose explaining the clauses quotes the property by name, and a scan of the raw
    // text counted that quotation as a producer - the gate's own defect, answered here rather than by asking the next
    // author not to name the thing they are explaining. Offsets are preserved, so every site still reports its line.
    const code = withoutDocComments(source.source);
    for (const match of code.matchAll(/"Diggable"/gu))
      if (!insideRange(authority, source.path, match.index) && !insideRange(ground, source.path, match.index))
        judgeRead(
          at(source, match.index, "reads the map's Diggable property"),
          source.path,
          match.index,
          otherWords,
          words,
        );
    for (const match of code.matchAll(/\bbool\s+tillable\s*=\s*([^;]+);/gu)) {
      const found = at(source, match.index, "assigns a local `tillable`");
      if (!match[1].includes(`${TILLABILITY_PROJECTION}(`))
        refuse(found, `assigns tillable from ${match[1].trim()} instead of ${TILLABILITY_PROJECTION}(`);
    }
    for (const match of source.source.matchAll(/\bTillable\s*:\s*([^,\n]+)/gu)) {
      const found = at(source, match.index, "publishes a `Tillable` field");
      if (!match[1].includes(`${TILLABILITY_PROJECTION}(`))
        refuse(found, `publishes Tillable: ${match[1].trim()} instead of ${TILLABILITY_PROJECTION}(`);
    }
  }
  return { rows: [...sites.values()], words };
}

/** One read of the map property: the authority itself (never reached here), a declared different word, or the finding. */
function judgeRead(found, sourcePath, index, otherWords, words) {
  const other = otherWords.find((entry) => insideRange(entry.range, sourcePath, index));
  if (other === undefined) {
    refuse(
      found,
      `reads the engine's Diggable outside ${TILLABILITY_AUTHORITY}: a tillability answer is that one walk, or a call to ${TILLABILITY_PROJECTION}`,
    );
    return;
  }
  if (!words.includes(other.word)) words.push(other.word);
  found.word = other.word;
  refuse(found, `answers ${other.word}, a different word: ${other.why}`);
}

/**
 * The source with its DOC comments blanked to spaces: a quotation in prose is not a read, and every offset keeps its
 * place so the line a site reports is the line it is on.
 *
 * Only the two doc shapes are blanked - `///` lines and star-banner blocks. Ordinary `//` comments are left alone on
 * purpose: the scan's job is to find answers, and a blanking rule that could swallow a line of code after a string would
 * fail open where this gate must fail closed.
 */
function withoutDocComments(source) {
  return source
    .replace(/\/\*\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "))
    .replace(/^[ \t]*\/\/\/[^\n]*/gmu, (line) => " ".repeat(line.length));
}

function refuse(found, why) {
  found.agrees = false;
  found.why.push(why);
}

/**
 * The body of one named member, as offsets into its own source, so two readers can ask "is this site inside that
 * function" without a second, home-made parser.
 *
 * <p>
 * The declaration is matched rather than the call site for the reason the tile-area hop already learned: a body sliced
 * from a CALL reads the calling method, so "what does this function do" would answer with its caller's lines.
 * </p>
 */
function memberRange(modSources, member) {
  const declaration = new RegExp(`(?:[A-Za-z_][\\w<>.,?\\[\\]]*\\s+)${member}\\s*\\(`, "u");
  for (const source of modSources ?? []) {
    const masked = blankCommentsAndStrings(source.source);
    const match = declaration.exec(masked);
    if (match === null) continue;
    const open = masked.indexOf("{", match.index + match[0].length);
    if (open < 0) continue;
    const close = braceEnd(masked, open);
    const end = close < 0 ? masked.length - 1 : close;
    return {
      path: source.path,
      start: open,
      end,
      line: lineOf(source.source, match.index),
      text: source.source.slice(open, end + 1),
    };
  }
  return null;
}

function insideRange(range, sourcePath, index) {
  return range !== null && range.path === sourcePath && index > range.start && index < range.end;
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/**
 * The facts a tile-area row publishes, and the Mod function that owns each one.
 *
 * <p>
 * The declaration lives where the projection lives (`TileAreaQuery.PublishedFacts`), because that is the code that
 * computes them; this hop only asks whether it still answers for the wire.
 * </p>
 * <p>
 * THE POPULATION IS THE ROW THE MOD BUILDS (`BridgeTileAreaRow`'s own parameters), and WHERE each fact reaches the wire is
 * derived from the encoder that carries it, not from a list here:
 * </p>
 * <ul>
 *   <li>the LEGEND - the row members `TileAreaGridEncoding.CellOf` copies into a cell, written once and referenced by
 *   every tile that reads the same way;</li>
 *   <li>the DETAIL - the row member `TileAreaGridEncoding.Encode` files as an addressed `BridgeTileAreaDetail`, because it
 *   is the one per-tile string with no shared vocabulary;</li>
 *   <li>the POSITION - whatever the encoder takes from neither, because a rectangle's coordinates are the page's own
 *   arithmetic (`x`/`y` plus `page.start`, or the point list).</li>
 * </ul>
 * <p>
 * A fact that lands in the position bucket and is NOT one of the two coordinates is a fact the compact wire stopped
 * publishing - the same finding the fat row produced when a field was added to it and nothing answered for it - and a
 * fact that lands in the legend but is missing from `$defs.tileAreaCell` is the same drift one step later.
 * </p>
 * <p>
 * The `SharedWith` column is the part with teeth: a fact whose owner is shared with ANOTHER publication must be
 * computed by that publication's own body. `tillable` names `DiscoverSoilTiles` because the companion plans from BOTH
 * lists, and two spellings of "this tile can be hoed" is how the answer in one channel and the answer in the other
 * become two different answers about the same tile.
 * </p>
 */
export function tileAreaFactOwners(query) {
  const block = query.match(/PublishedFacts\s*=\s*\[?\s*\{([\s\S]*?)\n\s*\};/u)?.[1];
  if (typeof block !== "string") return [];
  return [...block.matchAll(/\(\s*"([A-Za-z_]+)"\s*,\s*"([A-Za-z.]+)"\s*,\s*(?:null|"([A-Za-z.]+)")\s*\)/gu)].map(
    (match) => ({ fact: match[1], owner: match[2], sharedWith: match[3] ?? null }),
  );
}

/**
 * The frozen tool-area facts, checked against the wire and against the functions they name.
 *
 * <p>
 * A declaration entry is only a claim; the two things that make it a measurement are that the owner symbol EXISTS in
 * the Mod's own sources, and that a shared owner is what the other publication actually calls. Both are read off source
 * text, so a rename that leaves the prose behind is caught here and not by the next live run.
 * </p>
 */
/**
 * The parameter names of one positional C# record, lower-cased to the wire's spelling, or `null` when the declaration
 * cannot be read.
 *
 * Attributes are stripped because they are not facts: `[property: JsonIgnore(Condition = …)]` states how a member is
 * written, not what it is. Comma splitting is safe here because the attribute contents are removed first.
 */
function recordParameters(source, recordName) {
  const declared = source.indexOf(`record ${recordName}(`);
  if (declared < 0) return null;
  const open = source.indexOf("(", declared);
  let depth = 0;
  let close = -1;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    else if (source[index] === ")") {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0) return null;
  const parameters = source
    .slice(open + 1, close)
    // THE PROSE INSIDE A PARAMETER LIST IS NOT A PARAMETER. The five tree facts are documented between two of them, and a
    // comma in that sentence split it into rows called `nULL` and `set` until the comments were removed first.
    .replace(/\/\/[^\n]*/gu, " ")
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/\[[^\]]*\]/gu, " ")
    .split(",")
    .map((parameter) => parameter.trim())
    .filter((parameter) => parameter.length > 0)
    // A parameter default (`ToolBlock = null`) is not the parameter's name: the last identifier of the
    // declaration with a default would read as a member called `null` and hide the member it defaulted.
    .map((parameter) => /([A-Za-z_]\w*)\s*$/u.exec(parameter.split("=", 1)[0])?.[1] ?? null)
    .filter((name) => name !== null);
  return parameters.length === 0 ? null : parameters.map(lower);
}

/**
 * The row members one encoder method reads, taken from the method's own body.
 *
 * `CellOf` is an expression-bodied method (`=> new( … )`), so the body ends at the first `;` outside its parentheses. A
 * body that cannot be found answers `null`, which the hop reports as an unreadable wire rather than as zero facts.
 */
function encoderMethodFacts(source, name) {
  const at = source.indexOf(`${name}(`);
  if (at < 0) return null;
  let depth = 0;
  for (let index = at + name.length; index < source.length; index += 1) {
    const character = source[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === ";" && depth === 0)
      return [...source.slice(at, index).matchAll(/\brow\.([A-Za-z_]\w*)/gu)].map((match) => lower(match[1]));
  }
  return null;
}

/**
 * The wire carriers a compact tile page declares, read off the schema so a carrier that disappears is visible.
 *
 * `readable` is the CELL grid's presence: it is the one node without which no fact has a home, and a reading that found
 * nothing must be one instrument gap rather than one finding per fact.
 */
function tileAreaWire(schema) {
  const cell = Object.keys(schema?.$defs?.tileAreaCell?.properties ?? {});
  return {
    readable: cell.length > 0,
    cell,
    points: Object.keys(schema?.$defs?.tileAreaGrid?.properties?.points?.items?.properties ?? {}),
    answer: Object.keys(schema?.$defs?.tileAreaResult?.properties ?? {}),
    detail:
      schema?.$defs?.tileAreaGrid?.properties?.details?.items?.$ref === "#/$defs/tileAreaDetail"
        ? Object.keys(schema.$defs.tileAreaDetail.properties ?? {})
        : [],
  };
}

/** Whether the wire still carries one fact, in the carrier the encoder gave it. */
function tileAreaCarried(wire, carrier, fact) {
  if (carrier === "legend") return wire.cell.includes(fact);
  // A POSITION FACT IS CARRIED TWICE: the answer's box is the rectangle's origin, and the point form carries each of its
  // own coordinates. Only the point form can express a scatter, so both must admit the fact for it to be publishable.
  if (carrier === "position") return wire.points.includes(fact) && wire.answer.includes(fact);
  return wire.detail.includes("index") && wire.detail.includes("text");
}

export function tileAreaFacts(query, schema, modSources) {
  const declared = tileAreaFactOwners(query);
  const rowSource = (modSources ?? []).find((entry) => entry.path.endsWith(TILE_AREA_ROW_FILE))?.source ?? null;
  const gridSource = (modSources ?? []).find((entry) => entry.path.endsWith(TILE_AREA_GRID_FILE))?.source ?? null;
  const population = rowSource === null ? null : recordParameters(rowSource, "BridgeTileAreaRow");
  const legend = gridSource === null ? null : encoderMethodFacts(gridSource, "CellOf");
  // Every row member the encoder reads is carried; the ones `CellOf` copies into the legend are the ones written once, and
  // the rest are the detail it files (`Encode`) or the position the page's own arithmetic supplies.
  const encoded = gridSource === null ? null : [...gridSource.matchAll(/\b(?:row|rows\[at\])\.([A-Za-z_]\w*)/gu)];
  const encodedFacts = encoded === null ? null : [...new Set(encoded.map((match) => lower(match[1])))];
  const detailFacts =
    encodedFacts === null || legend === null ? null : encodedFacts.filter((fact) => !legend.includes(fact));
  const wire = tileAreaWire(schema);
  const facts = population ?? [];
  const rows = facts.map((fact) => {
    const entries = declared.filter((entry) => entry.fact === fact);
    const entry = entries[0];
    const memberOf = (symbol) => (symbol === null || symbol === undefined ? null : symbol.split(".").pop());
    // The DECLARATION, not the first call site: `DiscoverSoilTiles` is called from `CreateBridgeSnapshot` before its own
    // body appears, and slicing from a call site reads the calling method's body instead of the owner's. A declared
    // member is preceded by its return type, which is what distinguishes the two.
    const bodyOf = (symbol) => {
      const member = memberOf(symbol);
      return member === null ? null : (memberRange(modSources, member)?.text ?? null);
    };
    const ownerBody = entry === undefined ? null : bodyOf(entry.owner);
    const sharedBody = entry === undefined ? null : bodyOf(entry.sharedWith);
    const carrier =
      legend === null || detailFacts === null
        ? null
        : legend.includes(fact)
          ? "legend"
          : detailFacts.includes(fact)
            ? "detail"
            : "position";
    return {
      fact,
      carrier,
      carried: carrier === null ? null : tileAreaCarried(wire, carrier, fact),
      declared: entries.length === 1,
      owner: entry?.owner ?? null,
      duplicated: entries.length > 1,
      ownerDefined: ownerBody !== null,
      sharedWith: entry?.sharedWith ?? null,
      sharedCallsOwner:
        entry?.sharedWith === null || entry?.sharedWith === undefined
          ? null
          : sharedBody !== null && sharedBody.includes(`${memberOf(entry.owner)}(`),
    };
  });
  const orphans = declared.filter((entry) => !facts.includes(entry.fact)).map((entry) => entry.fact);
  return {
    measured: modSources !== null,
    wireReadable: wire.readable && legend !== null && detailFacts !== null,
    population: facts,
    declared,
    rows,
    orphans,
  };
}

/**
 * The gaps of hop 7: every fact the tile row carries must name the function that computes it and must still reach the
 * wire, and a shared owner must be what the other publication's own body calls.
 */
function tileAreaGaps(tileArea, tileAreaSource) {
  const gaps = [];
  if (tileArea.population.length === 0) gaps.push({ subject: "tileAreaRow", gap: "tile_area_rows_unread" });
  if (tileAreaSource === undefined) gaps.push({ subject: TILE_AREA_QUERY_FILE, gap: "tile_area_query_missing" });
  // ONE INSTRUMENT GAP, NOT ONE PER FACT: a wire nobody could read would otherwise manufacture a finding for every row
  // member and bury the reason in its own symptoms.
  if (!tileArea.wireReadable) {
    if (!gaps.some((gap) => gap.gap === "tile_area_rows_unread"))
      gaps.push({ subject: "tileAreaRow", gap: "tile_area_rows_unread" });
    return gaps;
  }
  for (const row of tileArea.rows) {
    if (row.duplicated) gaps.push({ subject: row.fact, gap: `tile_area_fact_duplicated:${row.fact}` });
    else if (!row.declared) gaps.push({ subject: row.fact, gap: `tile_area_fact_unowned:${row.fact}` });
    if (row.declared && !row.ownerDefined)
      gaps.push({ subject: row.fact, gap: `tile_area_fact_owner_missing:${row.fact}:${row.owner}` });
    if (row.sharedCallsOwner === false)
      gaps.push({ subject: row.fact, gap: `tile_area_fact_two_spellings:${row.fact}:${row.sharedWith ?? "none"}` });
  }
  for (const fact of tileArea.orphans) gaps.push({ subject: fact, gap: `tile_area_fact_unpublished:${fact}` });
  for (const row of tileArea.rows)
    if (row.carried === false) gaps.push({ subject: row.fact, gap: `tile_area_fact_unpublished:${row.fact}` });
  return gaps;
}

function lower(name) {
  return name[0].toLowerCase() + name.slice(1);
}

/**
 * The field names a sentence names, in the shapes the wire publishes.
 *
 * <p>
 * Most discovery arrays end in `Targets` or `Slots`, the ore-pan channel is `PanSites`, a backpack row family is
 * `...Facts`, and an entity-shaped family names the THING (`chests`) because a container is perceived whole instead of
 * being flattened into one row per (container, item) pair. Extend the SHAPE rather than renaming a wire field to suit
 * the checker: a name chosen to satisfy a checker is a second spelling of one fact.
 * </p>
 */
/**
 * The text of a `const NAME = …;` declaration in the same source, for mounts that name their description instead of writing it.
 * Cutting at the first `;` is enough for the shape this reads: the constants are string expressions, not statements.
 */
function constantText(source, name) {
  return source.match(new RegExp(`const ${name} =\\s*\\n?([\\s\\S]*?);\\n`))?.[1] ?? "";
}

function namedTargetFields(text, families = []) {
  const named = new Set(
    [
      ...text.matchAll(/\b([a-zA-Z]+Targets)\b/g),
      ...text.matchAll(/\b([a-zA-Z]+Slots)\b/g),
      ...text.matchAll(/\b([a-zA-Z]+Sites)\b/g),
      ...text.matchAll(/\b([a-zA-Z]+Facts)\b/g),
      ...text.matchAll(/\b(chests)\b/g),
    ].map((match) => match[1]),
  );
  // A family whose name carries no suffix (`otherFarmers`) is still a family the sentence can name, and the schema is the
  // authority for which names those are.
  for (const family of families) if (new RegExp(`\\b${family}\\b`, "iu").test(text)) named.add(family);
  return [...named];
}

/**
 * The sentence each descriptor-derived tool prints, keyed by action.
 *
 * <p>
 * Those tools are mounted by ONE projection block that passes `description: <TABLE>[actionId]`, so the sentence is not
 * next to the mount - it is a row of the table the block reads. That table is NOT named here: the mount names it and
 * this reader follows the expression, because the sentence's owner has moved once already. Measured 2026-11-25: this
 * reader looked for `DECLARED_ACTION_TOOL_PRESENTATION` by name, that table left the tree when the sentence stopped
 * being the Mod's descriptor's, and a reading of zero rows reported thirty-six mounted actions as naming no target field
 * while every one of them named it. The population is the table's own keys, so a row added for a new action is read
 * without this file changing.
 * </p>
 */
export function declaredToolPresentation(source) {
  const described = new Map();
  const table = descriptorDerivedSentenceTable(String(source));
  if (table === null) return described;
  // THE INDENT IS NOT A FACT. This read `^ {2}` - exactly two spaces - while the table's rows are indented four, so the
  // table was found and every row was skipped, which is the same silent zero the close-brace bug produced one layer down.
  for (const row of table.matchAll(/^\s+([a-z0-9_]+):\s*(?:"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`),?$/gmu))
    described.set(row[1], row[2] ?? row[3]);
  return described;
}

/**
 * The table body the derived-mount block reads its sentence from, or `null` when that block names none.
 *
 * <p>
 * Derived from the mount rather than from a constant, because the mount is the one place that says where the model's
 * prose for a descriptor-derived action comes from. A block that passes a per-mount literal instead has no table, and
 * the per-mount reader above is the one that answers it.
 * </p>
 */
/**
 * The sentence table a mount reads, located by the mount's own expression.
 *
 * <p>
 * THE CLOSE IS MATCHED BY BRACES, NOT BY A SPELLING. It was `text.indexOf("\n});")`, which is only true while the table
 * declaration sits at column zero; once it became `export const …` closing with an indented `  });`, the locator returned
 * `null` and `declaredToolPresentation` answered ZERO rows - and this audit then reported every descriptor-derived action as
 * naming no target field (79 gaps, measured 2026-11-29) while every one of those sentences names its field. A reader that
 * found nothing must say so, which is what `auditDiscoveryChannels` now does with `descriptor_sentence_table_unreadable`;
 * this function's job is to not be that reader.
 * </p>
 */
function descriptorDerivedSentenceTable(text) {
  const masked = blankCommentsAndStrings(text);
  const mount = /for \(const \w+ of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS\) \{/u.exec(masked);
  if (mount === null) return null;
  const read = /description:\s*([A-Za-z_$][\w$]*)\[/u.exec(masked.slice(mount.index));
  if (read === null) return null;
  const at = masked.indexOf(`const ${read[1]}`);
  if (at < 0) return null;
  const open = masked.indexOf("{", at);
  if (open < 0) return null;
  const close = braceEnd(masked, open);
  return close < 0 ? null : text.slice(at, close + 1);
}

/** The expression a derived mount reads its sentence from, or `null` when that block reads none. */
export function descriptorSentenceTableName(source) {
  const mount = /for \(const \w+ of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS\) \{/u.exec(String(source));
  if (mount === null) return null;
  const read = /description:\s*([A-Za-z_$][\w$]*)\[/u.exec(String(source).slice(mount.index));
  return read === null ? null : read[1];
}

export function auditDiscoveryChannels({
  surface = JSON.parse(read(SURFACE)),
  models = read(MODELS),
  protocol = read(PROTOCOL),
  schema = JSON.parse(read(SCHEMA)),
  schemaText = read(SCHEMA),
  gameTools = read(TOOLS),
  planScript = `${read(PLAN_SCRIPT)}
${read(PLAN_LIFECYCLE_DECLARATIONS)}`,
  actionRegistry = read(ACTION_REGISTRY),
  // Null means "not measured". A caller injecting a synthetic action surface must not be handed gaps about the real
  // Mod's content tables; the CLI and the committed-tree test pass the real sources, which is where these hops live.
  modSources = null,
  engine = null,
} = {}) {
  const modFields = new Set(
    [...models.matchAll(/IReadOnlyList<Bridge\w+>\??\s+(\w+)\b/g)].map((m) => m[1].toLowerCase()),
  );
  const schemaProps = new Set(Object.keys(schema.$defs?.snapshot?.properties ?? {}).map((k) => k.toLowerCase()));
  // THE WIRE'S OWN FAMILY NAMES, because a suffix is not a rule. `namedTargetFields` recognised a family by ending in
  // `Targets`/`Slots`/`Sites`/`Facts`, so `otherFarmers` - the only family that publishes a teammate's player id, and the
  // one `offer_gift_to_player` addresses - could never be found in a description, and the audit reported that sentence as
  // naming `toolSlots` instead. The population is the schema's own property list, so a family added there is recognised
  // without editing this reader.
  const schemaFamilyNames = Object.freeze(Object.keys(schema.$defs?.snapshot?.properties ?? {}));

  // Agent-facing tools: earlier the Host gated each tool with an `isVisible("<action>")`
  // marker, which this audit sliced on. Since 36608fa every Game Action tool is a
  // constant mount (`makeGameActionTool` with an `action: "<id>"` field) and
  // per-action authority is decided at execution, so the visible set is the set of
  // mounted tool ids. A mount counts only when its `action` id is immediately
  // followed by its `toArgs` projector, matching the promotion checker.
  const toolVisible = new Set(
    [...gameTools.matchAll(/makeGameActionTool\(\{[\s\S]*?\n\s*action: "([a-z0-9_]+)",\s*(?:\n\s*)?toArgs:/g)].map(
      (m) => m[1],
    ),
  );
  // Loop-mounted families (e.g. the facility actions built with a
  // for (const action of [...] as const) header) repeat the id through the loop
  // variable rather than a string literal next to the mount; expand them.
  for (const loop of gameTools.matchAll(
    /for \(const action of (\[[a-z0-9_"\s,]+\]) as const\) \{[\s\S]*?makeGameActionTool\(\{/g,
  )) {
    for (const id of [...loop[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1])) {
      toolVisible.add(id);
    }
  }
  // The descriptor-derived projection (39da4ec4): one block mounts all forty-eight ids in
  // `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS` with `action: actionId`, so those ids are in no literal and the population is
  // the registry's own list. A list this reader cannot read while the loop is there is BLOCKED by name rather than read
  // as "no tool", which is the same distinction the state semantics below draw for every other hop.
  const projectsDescriptorDerived = /for \(const [A-Za-z_$][\w$]* of STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS\) \{/u.test(
    gameTools,
  );
  const descriptorDerivedIds = projectsDescriptorDerived
    ? frozenStringArray(actionRegistry, "STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS")
    : null;
  for (const id of descriptorDerivedIds ?? []) toolVisible.add(id);

  // The snapshot list each tool description actually tells the Agent to read.
  //
  // Slice on the makeGameActionTool markers rather than requiring tools.push to
  // follow immediately: a few actions (pet_animal, interact_npc_with_item, ...)
  // run a descriptor-completeness guard and a schema build before pushing, so a
  // pattern anchored on tools.push would silently skip them and report a
  // "does not name its field" gap that is not real.
  const describedFields = new Map();
  // A MOUNT THAT NAMES A TABLE THIS READING CANNOT RESOLVE IS A GAP IN THE INSTRUMENT, NOT 79 DEFECTS IN THE PROSE.
  // Measured 2026-11-29: the locator looked for an unindented `\n});` and the row reader for exactly two spaces of
  // indent, so `declaredToolPresentation` answered zero rows and every descriptor-derived action was reported as naming no
  // target field - while every one of those sentences names its field. The population is derived here, so an empty one is
  // named with the table the mount asked for and the audit stops saying "no action names its target".
  const sentenceTable = descriptorSentenceTableName(gameTools);
  const sentenceRows = sentenceTable === null ? null : declaredToolPresentation(gameTools);
  const sentenceTableUnreadable = sentenceTable !== null && (sentenceRows === null || sentenceRows.size === 0);
  const chunks = gameTools.split(/makeGameActionTool\(\{/).slice(1);
  for (const chunk of chunks) {
    const visible = chunk.match(/\n\s*action: "([a-z0-9_]+)",/);
    if (!visible) continue;
    const desc = chunk.match(/description:\s*\n?\s*"([\s\S]*?)",\s*\n\s*parameters:/);
    // A MOUNT MAY NAME ITS DESCRIPTION AS A CONSTANT. `water_crop` writes `description: WATER_CROP_DESCRIPTION`, so reading only
    // an inline literal left its text empty and the audit answered "does not name its target field" about a description whose
    // first sentence names `cropTargets`. The constant is resolved from the same file, which is still a reading of what the
    // mount tells the Agent.
    const namedDescription = desc === null ? chunk.match(/description:\s*\n?\s*([A-Z][A-Z0-9_]*),/) : null;
    const text = desc ? desc[1] : namedDescription === null ? "" : constantText(gameTools, namedDescription[1]);
    describedFields.set(visible[1], namedTargetFields(text, schemaFamilyNames));
  }
  // The descriptor-derived projection mounts its blocks from the one presentation table, so the sentence for each of
  // those actions is read from its own row there rather than from a shared `description: presentation.description` line.
  for (const [id, sentence] of declaredToolPresentation(gameTools))
    describedFields.set(id, namedTargetFields(sentence, schemaFamilyNames));
  // Loop-mounted families mount several tools from one for-of header; the
  // description names the snapshot field through a per-action literal table
  // (labels / targetKey) rather than a literal in the description string. The
  // promotion checker and toolVisible already expand these; do the same here so
  // the discovery audit does not false-positive the loop family tools.
  const loopChunks = gameTools.split(/for \(const action of (\[[a-z0-9_"\s,]+\]) as const\)/).slice(1);
  for (let i = 0; i + 1 < loopChunks.length; i += 2) {
    const header = loopChunks[i];
    const body = loopChunks[i + 1] ?? "";
    const ids = [...(header?.matchAll(/"([a-z0-9_]+)"/g) ?? [])].map((m) => m[1]);
    const targets = [...body.matchAll(/\b([a-zA-Z]+Targets)\b/g)].map((m) => m[1]);
    if (ids.length === 0) continue;
    ids.forEach((id, idx) => {
      if (targets[idx]) {
        const existing = describedFields.get(id) ?? [];
        describedFields.set(id, [...new Set([...existing, targets[idx]])]);
      }
    });
  }

  const rows = [];
  // THE AGENT'S REAL SURFACE IS TWO SURFACES, and only one of them is a tool.
  //
  // `runtime-core.internal.ts` drops every adapter action tool when a composition declares `planActionSurface`, which the
  // live Game materializer does, so the companion reaches a Stardew action through `stardew_plan_work`'s builder methods
  // (`planWorkDescription`, generated from the same registrations) rather than through a tool named after it. A gate that
  // demanded a flat mount and nothing else would report an action the Agent can absolutely reach - and would demand one
  // of every EXPERIMENTAL action, whose whole point is that no surface offers it yet.
  //
  // So visibility is the union, and the eligibility is the plan builder's own lifecycle declaration: an action the
  // product claims is usable (`published` / `live_verified`) must be reachable through at least one of the two surfaces,
  // and an experimental action is reported as not-yet-reachable rather than as a hole.
  const planDeclaration = planVocabularyDeclaration(planScript);
  const planVisible = new Set(
    surface.actions.filter((action) => inPlanVocabulary(action, planDeclaration)).map((action) => action.actionId),
  );
  for (const action of surface.actions) {
    const args = Object.keys(action.argumentSchema ?? {});
    const needsTarget = args.includes("expectedTargetId");
    const field =
      TARGET_FIELD[action.actionId] ??
      (NON_SNAPSHOT_TARGET_ACTIONS.includes(action.actionId) ? null : needsTarget ? undefined : null);

    rows.push({
      actionId: action.actionId,
      lifecycle: action.lifecycle,
      kind: action.kind,
      needsTarget,
      field,
      toolVisible: toolVisible.has(action.actionId),
      planVisible: planVisible.has(action.actionId),
      inMod: field ? modFields.has(field.toLowerCase()) : null,
      inProtocol: field ? protocol.includes(lower(field)) || protocol.includes(field) : null,
      inSchema: field ? schemaProps.has(field.toLowerCase()) : null,
      describedAs: describedFields.get(action.actionId) ?? [],
      declared: action.actionId in TARGET_FIELD || NON_SNAPSHOT_TARGET_ACTIONS.includes(action.actionId),
    });
  }

  const gaps = [];
  // A declaration nobody could read is a blocked reading, never a smaller surface: without it the eligibility set is
  // empty and every action would look experimental, which is a green result that measures nothing.
  if (planDeclaration === null) gaps.push({ subject: PLAN_SCRIPT, gap: "plan_vocabulary_declaration_unreadable" });
  if (projectsDescriptorDerived && (descriptorDerivedIds === null || descriptorDerivedIds.length === 0))
    gaps.push({
      subject: ACTION_REGISTRY,
      gap: "descriptor_derived_action_ids_unreadable:STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS",
    });
  // Same discipline one hop over: a mount that names a sentence table, read as zero rows, cannot support any finding about
  // the sentence - so the reading is named and the per-action gaps it would generate are suppressed (they are one defect,
  // the instrument, repeated 79 times).
  if (sentenceTableUnreadable)
    gaps.push({ subject: TOOLS, gap: `descriptor_sentence_table_unreadable:${String(sentenceTable)}` });
  for (const row of rows) {
    if (sentenceTableUnreadable) break;
    if (row.kind === "read_only") continue;
    if (
      planDeclaration !== null &&
      planDeclaration.lifecycles.includes(row.lifecycle) &&
      !row.toolVisible &&
      !row.planVisible
    )
      gaps.push({ ...row, gap: "no_agent_tool" });
    if (row.field === undefined) gaps.push({ ...row, gap: "undeclared_target_field" });
    else if (row.field) {
      if (!row.inMod) gaps.push({ ...row, gap: "missing_mod_wire_field" });
      if (!row.inProtocol) gaps.push({ ...row, gap: "missing_host_protocol_field" });
      if (!row.inSchema) gaps.push({ ...row, gap: "missing_envelope_schema_field" });
      const real = row.describedAs.filter((n) => n.toLowerCase() === row.field.toLowerCase());
      const wrong = row.describedAs.filter((n) => n.toLowerCase() !== row.field.toLowerCase());
      // A description legitimately names several snapshot fields (e.g.
      // toolSlots AND the target list): only the absence of the target field
      // itself is a gap. Naming a different field instead of the target one
      // (real empty, wrong non-empty) is the real misdirection.
      if (real.length === 0 && wrong.length > 0)
        gaps.push({ ...row, gap: `tool_names_wrong_field:${wrong.join(",")}` });
      else if (real.length === 0) gaps.push({ ...row, gap: "tool_does_not_name_target_field" });
    }
  }

  // ---- hop 5: the game's own content tables ---------------------------------
  //
  // The population is scanned out of the Mod's own C#, never listed here: a cache the Mod starts touching is a table
  // the Agent must be able to ask about, and a table a future game version adds shows up the moment a handler reads it.
  // When the decompiled tree is available the ENGINE's own `Game1.*Data` declarations join the population, so a table
  // the game has that we neither expose nor explain is a finding rather than a silence.
  const querySource =
    modSources === null ? undefined : modSources.find((entry) => entry.path.endsWith(CONTENT_QUERY_FILE));
  const registry = querySource === undefined ? [] : contentTableRegistry(querySource.source);
  const coveredByCache = new Map(registry.map((entry) => [entry.cache, entry.table]));
  const referenced = new Set();
  for (const entry of modSources ?? [])
    for (const match of entry.source.matchAll(CONTENT_TABLE_REFERENCE)) referenced.add(`Game1.${match[1]}`);
  const enginePopulation =
    engine === null
      ? [...referenced]
      : [...new Set([...engine.matchAll(ENGINE_CONTENT_TABLE)].map((match) => `Game1.${match[1]}`))];
  const contentRows = enginePopulation.sort().map((cache) => {
    const reason = CONTENT_TABLE_REASONS[cache];
    return {
      cache,
      referencedByMod: referenced.has(cache),
      table: coveredByCache.get(cache) ?? null,
      reasonKind: reason === undefined ? null : reason.kind,
    };
  });
  if (querySource === undefined && modSources !== null)
    gaps.push({ subject: CONTENT_QUERY_FILE, gap: "content_data_query_missing" });
  for (const row of contentRows) {
    if (row.table !== null) continue;
    if (row.reasonKind === null)
      gaps.push({
        subject: row.cache,
        gap: `content_table_unreachable:${row.cache}`,
      });
    else if (!CONTENT_TABLE_REASON_KINDS.includes(row.reasonKind))
      gaps.push({ subject: row.cache, gap: `content_table_reason_invalid:${row.cache}` });
  }
  for (const cache of Object.keys(CONTENT_TABLE_REASONS)) {
    const coveredByTable = coveredByCache.has(cache);
    const absentFromMeasuredEngine = engine !== null && !enginePopulation.includes(cache);
    if (modSources !== null && (coveredByTable || absentFromMeasuredEngine))
      gaps.push({ subject: cache, gap: `stale_content_table_reason:${cache}` });
  }
  if (engine !== null)
    for (const cache of referenced)
      if (!enginePopulation.includes(cache)) gaps.push({ subject: cache, gap: `content_table_not_in_engine:${cache}` });

  // ---- hop 6: the building state an action depends on ------------------------
  //
  // `daysOfConstructionLeft` is the owner's question: a coop being built, with no chest, no pond and no obelisk, has
  // exactly one channel - the `built` rows of `farmBuildingTargets` - and that family is capped. The cap must therefore
  // drop finished buildings before the one under construction, which is a source fact this hop measures.
  const constructionFirst =
    modSources !== null &&
    modSources.some((entry) => /OrderByDescending\([^;]*daysOfConstructionLeft\.Value\s*>\s*0\)/u.test(entry.source));
  const buildingRows = BUILDING_STATE_CHANNELS.map((entry) => ({
    member: entry.member,
    family: entry.family,
    field: entry.field,
    inMod: modFields.has(entry.family.toLowerCase()),
    inProtocol: entry.field === null ? true : protocol.includes(entry.field),
    inSchema: entry.field === null ? true : schemaText.includes(entry.field),
    reader: (modSources ?? []).some((source) => source.source.includes(entry.source ?? entry.member)),
  }));
  for (const row of buildingRows) {
    if (modSources === null) break;
    if (!row.inMod) gaps.push({ subject: row.member, gap: `building_member_unpublished:${row.member}:${row.family}` });
    if (!row.inProtocol) gaps.push({ subject: row.member, gap: `building_member_not_on_wire:${row.member}` });
    if (!row.inSchema) gaps.push({ subject: row.member, gap: `building_member_not_in_schema:${row.member}` });
    if (!row.reader) gaps.push({ subject: row.member, gap: `building_member_unread:${row.member}` });
  }
  if (modSources !== null && !constructionFirst)
    gaps.push({
      subject: "daysOfConstructionLeft",
      gap: "building_construction_cap_can_drop_the_building:daysOfConstructionLeft",
    });

  // ---- hop 7: the facts one tile-area row publishes ---------------------------
  // ---- hops 7 and 8: one row's facts, and every producer of a tillability answer ------
  //
  // Hop 7 examines the rectangle's row, which is exactly why it went green while the `for_each` row handed the
  // companion two rows `till_soil` refused at the same revision: the third producer of the word was outside what hop 7
  // looked at. Hop 8's population is scanned out of the sources rather than taken from one row definition, so the next
  // site that answers "can this tile be hoed" is a finding without this file changing.
  const tileAreaSource = (modSources ?? []).find((entry) => entry.path.endsWith(TILE_AREA_QUERY_FILE));
  const tileArea =
    modSources === null
      ? { measured: false, population: [], declared: [], rows: [], orphans: [] }
      : tileAreaFacts(tileAreaSource?.source ?? "", schema, modSources);
  if (modSources !== null) gaps.push(...tileAreaGaps(tileArea, tileAreaSource));
  const tillability = tillabilityProducers(modSources);
  gaps.push(...tillability.gaps);

  return Object.freeze({
    schema: "gamebuddy-stardew-discovery-channel-audit/v1",
    actionCount: rows.length,
    targetBearingCount: rows.filter((r) => r.needsTarget).length,
    rows,
    agentSurface: Object.freeze({
      measured: planDeclaration !== null,
      flatMounts: rows.filter((row) => row.toolVisible).length,
      planVocabulary: rows.filter((row) => row.planVisible).length,
      // An action no surface offers, and the lifecycle that says whether that is a hole or the ladder's own design.
      unreachable: rows
        .filter((row) => row.kind !== "read_only" && !row.toolVisible && !row.planVisible)
        .map((row) => `${row.actionId}:${row.lifecycle}`),
      eligibleLifecycles: planDeclaration?.lifecycles ?? [],
    }),
    contentTables: Object.freeze({
      measured: modSources !== null,
      examined: contentRows.length,
      addressable: contentRows.filter((row) => row.table !== null).length,
      withReason: contentRows.filter((row) => row.table === null && row.reasonKind !== null).length,
      enginePopulationMeasured: engine !== null,
      rows: contentRows,
      registry,
    }),
    buildingState: Object.freeze({
      measured: modSources !== null,
      examined: buildingRows.length,
      carried: buildingRows.filter((row) => row.inMod && row.reader).length,
      constructionFirst,
      rows: buildingRows,
    }),
    tileArea: Object.freeze({
      measured: tileArea.measured,
      examined: tileArea.rows.length,
      owned: tileArea.rows.filter((row) => row.declared && row.ownerDefined).length,
      shared: tileArea.rows.filter((row) => row.sharedCallsOwner === true).length,
      rows: tileArea.rows,
    }),
    tillability: Object.freeze({
      measured: tillability.measured,
      examined: tillability.examined,
      agree: tillability.agree,
      differentWord: tillability.differentWord,
      disagree: tillability.disagree,
      words: tillability.words,
      rows: tillability.rows,
    }),
    gaps,
    ok: gaps.length === 0,
  });
}

/**
 * The engine's own content-table declarations, when the decompiled tree is present.
 *
 * `ref/` is gitignored, so a fresh checkout has no tree and cannot measure the engine side. That is reported as
 * `not measured` rather than as a pass: the Mod-referenced population is still measured, it is simply a smaller
 * population, and the summary line says which one was used.
 */
function readEngineGame1() {
  for (const relative of [
    "ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley/Game1.cs",
    "ref/external/StardewValleyDecompiled/Game1.cs",
  ]) {
    try {
      return readFileSync(path.join(ROOT, relative), "utf8");
    } catch {}
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const engine = readEngineGame1();
  const report = auditDiscoveryChannels({ modSources: loadModSources(), ...(engine === null ? {} : { engine }) });
  const byGap = new Map();
  for (const gap of report.gaps) {
    const list = byGap.get(gap.gap) ?? [];
    list.push(gap.subject ?? gap.actionId);
    byGap.set(gap.gap, list);
  }
  process.stdout.write(
    `discovery channels: ${report.actionCount} actions, ${report.targetBearingCount} target-bearing\n`,
  );
  const agentSurface = report.agentSurface;
  process.stdout.write(
    `  agent surface       flat mounts ${agentSurface.flatMounts}, plan vocabulary ${agentSurface.planVocabulary}` +
      ` (eligible lifecycles: ${agentSurface.eligibleLifecycles.join(", ") || "NOT MEASURED"})` +
      `${agentSurface.unreachable.length === 0 ? "" : `, offered by neither: ${agentSurface.unreachable.join(", ")}`}\n`,
  );
  const tables = report.contentTables;
  process.stdout.write(
    `  content tables      examined ${tables.examined}, addressable ${tables.addressable}, with a reason ${tables.withReason}${
      tables.enginePopulationMeasured
        ? " (engine population)"
        : " (Mod-referenced population; ref/ absent, engine side not measured)"
    }\n`,
  );
  const building = report.buildingState;
  process.stdout.write(
    `  building state      examined ${building.examined}, carried ${building.carried}, construction-first cap ${building.constructionFirst ? "yes" : "NO"}: ${building.rows
      .map((row) => `${row.member}->${row.family}${row.field === null ? "" : `.${row.field}`}`)
      .join(", ")}\n`,
  );
  for (const [gap, actions] of [...byGap].sort())
    process.stdout.write(`  [${gap}] ${actions.length}: ${actions.join(", ")}\n`);
  const tileArea = report.tileArea;
  if (tileArea.measured)
    process.stdout.write(
      `  tile-area facts     examined ${tileArea.examined}, owned ${tileArea.owned}, shared ${tileArea.shared}: ${tileArea.rows
        .map((row) => `${row.fact}->${row.owner ?? "none"}`)
        .join(", ")}\n`,
    );
  const tillability = report.tillability;
  if (tillability.measured)
    process.stdout.write(
      `  tillability producers examined ${tillability.examined} · agree ${tillability.agree} · different word ${tillability.differentWord} (${tillability.words.join(", ") || "none"}) · disagree ${tillability.disagree}\n`,
    );
  for (const row of tillability.rows)
    if (!row.agrees)
      process.stdout.write(`    ${row.word === null ? "DISAGREE" : "other-word"} ${row.site}: ${row.why.join("; ")}\n`);
  process.stdout.write(
    report.ok ? "  all target-bearing actions have a complete discovery chain\n" : `  ${report.gaps.length} gap(s)\n`,
  );
  process.exitCode = report.ok ? 0 : 1;
}
