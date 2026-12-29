import type { DataQueryResult, Snapshot } from "./bridge-protocol/index.js";
import { SNAPSHOT_KEYS } from "./bridge-protocol/index.js";
import { PER_TURN_OMITTED_TARGET_FAMILIES } from "./game-world-vocabulary.js";

/**
 * Answers to questions the companion can already ask of the state it holds.
 *
 * <p>
 * The Host could dispatch actions but not answer a question, and that asymmetry was visible in play: a companion stood in
 * Town at 13:20 with 268/270 stamina while its own farm was dry, because nothing in its world model said "there are 34 dry
 * crop tiles". The facts were already being sent — `wateringWhereabouts` counts every loaded location, `chests` already
 * carries each chest's `items` — so "which chest has the iron ore" was answerable the whole time. This module is the asking.
 * </p>
 * <p>
 * Three rules, and every one of them exists because its absence was measured:
 * </p>
 * <list type="bullet">
 * <item>Every answer names the family it came from, so "we did not look" and "there is nothing" cannot be the same answer.
 * A subject the snapshot does not carry answers `source.family: null` — null is the only spelling of "not looked", and it
 * is never replaced by an empty list, which would be a claim about the world.</item>
 * <item>A fact the snapshot does not carry also NAMES the missing field — never a guess, never a silent omission.
 * `weatherTomorrow` and festival flags are exactly this today: the Mod does not publish them.</item>
 * <item>Every answer is bounded, and truncation is reported as `omitted`, present even when it is 0 so that "nothing was
 * dropped" is a measurement rather than an absent key. An unbounded lookup is `stardew_observe` again.</item>
 * </list>
 * <p>
 * One subject is DERIVED rather than read: `affordances` answers "what can be done here, now" by grouping the target families
 * the live surface declares into kinds, so its `source.family` names the derivation rather than a single wire field, and each
 * group carries the family it counted. Its population comes from the Mod's own `targetFamily` declarations (the same ones
 * the discovery audit's `TARGET_FIELD` verifies), never from a table here.
 * </p>
 */

/** Rows per answer before `omitted` starts counting. Small on purpose: this is a question, not a dump. */
export const MAX_LOOKUP_ROWS = 20;

/**
 * Kinds per affordance answer before `omitted` starts counting.
 *
 * Ten rows cost about 1.5 KB - a fifth of one observation - and a farm puts roughly that many kinds of target inside the
 * 13x13 view at once. The cap is not about saving bytes: an answer listing every family the Mod can ever publish is
 * `stardew_observe` with different field names.
 */
export const MAX_AFFORDANCE_GROUPS = 10;

const NON_SPATIAL_CATALOG_SUBJECTS: readonly string[] = Object.freeze(
  Object.entries(PER_TURN_OMITTED_TARGET_FAMILIES)
    .filter(([, reason]) => reason === "non_spatial_catalog")
    .map(([family]) => family),
);

export const LOOKUP_SUBJECTS = Object.freeze([
  "affordances",
  "crops",
  "chests",
  "inventory",
  "npcs",
  "shops",
  "players",
  "calendar",
  // The game's OWN content tables, read through the engine's loaders rather than from the snapshot; see `dataTable`.
  "data",
  // Non-spatial catalogue families (learned recipes, cookbook, wearables, quests) have no place in a spatial
  // observation, so the lookup is their query door; the population comes from the family taxonomy rather than a list.
  ...NON_SPATIAL_CATALOG_SUBJECTS,
] as const);

type LookupSubject = (typeof LOOKUP_SUBJECTS)[number];

/**
 * Where an answer came from.
 *
 * `family` is null exactly when nothing was read: an absent snapshot family, or a refused subject. `snapshotRevision`
 * names the revision the answer describes, because this module reads the snapshot the session already holds and a
 * revision the model cannot see is a stale coordinate it will act on.
 */
type LookupSource = Readonly<{ family: string | null; snapshotRevision: number | null }>;

export type LookupAnswer = Readonly<{
  // A named family answers under its own name, so this is the subject asked for, not only the five shaped ones.
  subject: string;
  source: LookupSource;
  answer: Readonly<Record<string, unknown>>;
}>;

export type LookupRefusal = Readonly<{
  source: LookupSource;
  refused: string;
  subjects: readonly LookupSubject[];
}>;

export type LookupUnknown = Readonly<{
  source: LookupSource;
  unknown: string;
  missingField: string;
}>;

function sourceOf(snapshot: Snapshot | null, family: string | null): LookupSource {
  return Object.freeze({ family, snapshotRevision: snapshot === null ? null : snapshot.revision });
}

/** The family this subject is computed from, or null when the answer is "not looked". */
const NOT_LOOKED: LookupSource = Object.freeze({ family: null, snapshotRevision: null });

function matches(needle: string, ...haystack: readonly (string | undefined)[]): boolean {
  const wanted = needle.trim().toLowerCase();
  if (wanted.length === 0) return true;
  return haystack.some((value) => typeof value === "string" && value.toLowerCase().includes(wanted));
}

/** Bounded rows plus the count that did not fit. `omitted` is always a number: 0 is a measurement, not a missing key. */
function bound<T>(rows: readonly T[], limit = MAX_LOOKUP_ROWS): Readonly<{ rows: readonly T[]; omitted: number }> {
  if (rows.length <= limit) return { rows, omitted: 0 };
  return { rows: rows.slice(0, limit), omitted: rows.length - limit };
}

/**
 * Crops: how many tiles are dry, how many are ripe, and where across every loaded location - plus how much ground
 * stands tilled, sown, watered and still open to the Hoe where the snapshot looks.
 *
 * `cropTargets` is Chebyshev-bounded to the player's neighbourhood, so it answers "what can I reach", never "what needs
 * doing". The two whole-world summaries (`wateringWhereabouts`, `harvestWhereabouts`) are the ones this reads, and
 * `groundCensus` counts the soil families beside them.
 */
function crops(snapshot: Snapshot): LookupAnswer | LookupUnknown {
  const watering = snapshot.wateringWhereabouts;
  const harvest = snapshot.harvestWhereabouts;
  if (watering === undefined && harvest === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot carries no whole-map crop summary",
      missingField: "wateringWhereabouts",
    };
  return {
    subject: "crops",
    source: sourceOf(snapshot, "wateringWhereabouts"),
    answer: {
      needsWater: (watering ?? []).map((row) => ({
        location: row.location,
        count: row.needsWaterCount,
        nearest: { x: row.nearestX, y: row.nearestY },
      })),
      readyForHarvest: (harvest ?? []).map((row) => ({
        location: row.location,
        count: row.readyForHarvestCount,
        nearest: { x: row.nearestX, y: row.nearestY },
      })),
      // The bounded family is reported as what it is, not as a total: two numbers that mean different things must not
      // arrive in one field.
      withinReach: snapshot.cropTargets?.length ?? 0,
      ground: groundCensus(snapshot),
      here: snapshot.location,
    },
  };
}

/**
 * How much ground stands in each state, counted from the two families that publish it.
 *
 * `hoeDirtTargets` carries the tilled tiles with the HoeDirt's own two flags - `watered` and `crop` - so tilled, sown and
 * watered are one family's rows counted three ways, while `soilTiles` carries the ground the Hoe still admits, which is the
 * tillable-but-empty count. Both families are published for the window `discoveryRadius` states, so the window is the first
 * thing this answer names: a bounded count read as a farm total is the defect `withinReach` beside it already exists to
 * prevent (`待浇水作物: 0` over a dry farm, measured 2026-10-31). The counts are the rows the Mod published, so neither
 * family's own row cap is papered over into an exact total.
 *
 * A family the snapshot does not carry contributes NO number and is named in `notMeasured`: "no tilled tile" and "nobody
 * read the tilled tiles" are different worlds, and the second one sends her back to a corner she already worked.
 */
function groundCensus(snapshot: Snapshot): Readonly<Record<string, unknown>> {
  const tilled = snapshot.hoeDirtTargets;
  const tillable = snapshot.soilTiles;
  const notMeasured = [
    ...(tilled === undefined ? ["hoeDirtTargets"] : []),
    ...(tillable === undefined ? ["soilTiles"] : []),
  ];
  return {
    location: snapshot.location,
    countedWithinRadius: snapshot.discoveryRadius,
    ...(tilled === undefined
      ? {}
      : {
          tilled: tilled.length,
          sown: tilled.filter((row) => row.crop === true).length,
          watered: tilled.filter((row) => row.watered === true).length,
        }),
    ...(tillable === undefined
      ? {}
      : { tillableEmpty: tillable.length, tillableEmptyOmitted: snapshot.soilTilesOmitted ?? 0 }),
    ...(notMeasured.length === 0 ? {} : { notMeasured }),
  };
}

const MAX_CHEST_PREVIEW_ITEMS = 3;
const MAX_CHEST_MATCHED_ITEMS = 8;

/** Chests: compact summaries when browsing (no query), or bounded item hits when searching by `query`. */
function chests(snapshot: Snapshot, query: string): LookupAnswer | LookupUnknown {
  const rows = snapshot.chests;
  const summary = snapshot.chestsSummary;
  if (rows === undefined && summary === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot carries no chest family",
      missingField: "chests",
    };
  const all = rows ?? [];
  const trimmed = query.trim();
  const bounded: { rows: readonly Record<string, unknown>[]; omitted: number } =
    trimmed.length === 0
      ? bound(
          all.map((chest) => ({
            chestId: chest.chestId,
            at: { x: chest.x, y: chest.y },
            displayName: chest.displayName,
            isFridge: chest.isFridge,
            itemCount: chest.items.length,
            preview: chest.items.slice(0, MAX_CHEST_PREVIEW_ITEMS).map((item) => item.displayName),
            itemsOmitted: Math.max(0, chest.items.length - MAX_CHEST_PREVIEW_ITEMS),
          })),
        )
      : bound(
          all
            .map((chest) => {
              const matched = chest.items.filter((item) => matches(trimmed, item.displayName, item.qualifiedItemId));
              return {
                chestId: chest.chestId,
                at: { x: chest.x, y: chest.y },
                displayName: chest.displayName,
                isFridge: chest.isFridge,
                items: matched.slice(0, MAX_CHEST_MATCHED_ITEMS),
                itemsOmitted: Math.max(0, matched.length - MAX_CHEST_MATCHED_ITEMS),
              };
            })
            .filter((chest) => chest.items.length > 0),
        );
  return {
    subject: "chests",
    source: sourceOf(snapshot, "chests"),
    answer: {
      searched: all.length,
      ...(all.length === 0 ? { note: "no chest is in reach; a chest across the farm is not in this family" } : {}),
      ...(trimmed.length === 0 && all.length > 0 ? { note: "pass query to search full contents inside chests" } : {}),
      matches: bounded.rows,
      omitted: bounded.omitted,
      summary: summary ?? null,
    },
  };
}

const STATIC_GEAR_PREFIXES = ["(T)", "(W)", "(H)", "(B)", "(S)", "(P)", "(R)"] as const;

/** Tools `(T)`, weapons `(W)`, wearables `(H)/(B)/(S)/(P)`, and rings `(R)` are fixed gear, not consumable produce. */
export function isStaticCarriedGear(qualifiedItemId: unknown): boolean {
  return (
    typeof qualifiedItemId === "string" && STATIC_GEAR_PREFIXES.some((prefix) => qualifiedItemId.startsWith(prefix))
  );
}

/** Slots the current snapshot's idle machines say they can take via `loadInputSlot`. */
export function loadableMachineSlotsOf(machineTargets: Snapshot["machineTargets"]): ReadonlySet<number> {
  const slots = new Set<number>();
  for (const row of Array.isArray(machineTargets) ? machineTargets : [])
    if (typeof row?.loadInputSlot === "number") slots.add(row.loadInputSlot);
  return slots;
}

/**
 * Order inventory rows so items a nearby machine can load come first, followed by remaining non-gear items, and static
 * gear last — preventing fixed tools and wearables from pushing newly harvested produce past small prompt/lookup bounds.
 */
export function prioritizeActionableInventoryRows<T extends Readonly<{ slot?: unknown; qualifiedItemId?: unknown }>>(
  rows: readonly T[],
  machineTargets: Snapshot["machineTargets"],
): readonly T[] {
  const loadable = loadableMachineSlotsOf(machineTargets);
  const loadableItems: T[] = [];
  const otherItems: T[] = [];
  const gear: T[] = [];
  for (const row of rows) {
    if (isStaticCarriedGear(row.qualifiedItemId)) gear.push(row);
    else if (typeof row.slot === "number" && loadable.has(row.slot)) loadableItems.push(row);
    else otherItems.push(row);
  }
  return [...loadableItems, ...otherItems, ...gear];
}

function inventory(snapshot: Snapshot, query: string): LookupAnswer | LookupUnknown {
  const rows = snapshot.inventoryItemFacts;
  if (rows === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot publishes no inventory facts",
      missingField: "inventoryItemFacts",
    };
  const prioritized = prioritizeActionableInventoryRows(
    rows.filter((item) => matches(query, item.displayName, item.qualifiedItemId)),
    snapshot.machineTargets,
  );
  const bounded = bound(prioritized);
  return {
    subject: "inventory",
    source: sourceOf(snapshot, "inventoryItemFacts"),
    answer: {
      rows: bounded.rows,
      omitted: bounded.omitted,
      // Said out loud, because a narrow family reported as "your inventory" is worse than no answer.
      note: "inventoryItemFacts is published for a subset of items today; a missing item is not proof it is not held",
    },
  };
}

function npcs(snapshot: Snapshot, query: string): LookupAnswer | LookupUnknown {
  const rows = snapshot.villagerWhereabouts;
  if (rows === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot carries no villager whereabouts",
      missingField: "villagerWhereabouts",
    };
  const filtered = rows.filter((row) => matches(query, row.npcName, row.displayName));
  const sorted = [...filtered].sort(
    (left, right) => Number(right.location === snapshot.location) - Number(left.location === snapshot.location),
  );
  const here = filtered.filter((row) => row.location === snapshot.location).length;
  const bounded = bound(
    sorted.map((row) => ({
      targetId: row.targetId,
      npcName: row.npcName,
      name: row.displayName,
      location: row.location,
      at: { x: row.x ?? null, y: row.y ?? null },
    })),
  );
  return {
    subject: "npcs",
    source: sourceOf(snapshot, "villagerWhereabouts"),
    answer: {
      location: snapshot.location,
      here,
      elsewhere: filtered.length - here,
      rows: bounded.rows,
      omitted: bounded.omitted,
      ...(rows.length === 0 ? { note: "no villager whereabouts are published at this moment" } : {}),
    },
  };
}

function stockPricesById(
  row: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, Readonly<{ price: number; isRecipe: boolean }>> {
  const stock = new Map<string, Readonly<{ price: number; isRecipe: boolean }>>();
  if (Array.isArray(row.stockPrices)) {
    for (const entry of row.stockPrices) {
      if (typeof entry !== "object" || entry === null) continue;
      const { qualifiedItemId, price, isRecipe } = entry as Record<string, unknown>;
      if (typeof qualifiedItemId === "string" && typeof price === "number" && !stock.has(qualifiedItemId))
        stock.set(qualifiedItemId, { price, isRecipe: isRecipe === true });
    }
  }
  return stock;
}

function allSellsOf(row: Readonly<Record<string, unknown>>): readonly AffordanceCounterSell[] {
  const ids = Array.isArray(row.stockItemIds)
    ? row.stockItemIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  const stock = stockPricesById(row);
  return ids.map((qualifiedItemId) => {
    const priced = stock.get(qualifiedItemId);
    return {
      qualifiedItemId,
      price: priced?.price ?? null,
      ...(priced?.isRecipe === true ? { isRecipe: true } : {}),
    };
  });
}

function shops(snapshot: Snapshot, query: string): LookupAnswer | LookupUnknown {
  const rows = snapshot.shopTargets;
  if (rows === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot carries no shop counters",
      missingField: "shopTargets",
    };
  const matched = rows
    .filter((row) => matches(query, row.shopId, row.ownerName, row.location))
    .map((row) => ({
      targetId: row.targetId,
      shopId: row.shopId,
      ownerName: row.ownerName,
      location: row.location,
      at: { x: row.ownerTileX, y: row.ownerTileY },
      tiles: Math.max(Math.abs(row.ownerTileX - snapshot.tile.x), Math.abs(row.ownerTileY - snapshot.tile.y)),
      ownerInReach: row.ownerInReach,
      stockCount: row.stockCount,
      sells: allSellsOf(row as unknown as Record<string, unknown>),
      ...(row.opensAt !== undefined ? { opensAt: row.opensAt } : {}),
      ...(row.closesAt !== undefined ? { closesAt: row.closesAt } : {}),
      ...(row.hoursUnknown !== undefined ? { hoursUnknown: row.hoursUnknown } : {}),
    }))
    .sort((left, right) => left.tiles - right.tiles || left.targetId.localeCompare(right.targetId));
  const bounded = bound(matched);
  return {
    subject: "shops",
    source: sourceOf(snapshot, "shopTargets"),
    answer: {
      location: snapshot.location,
      rows: bounded.rows,
      omitted: bounded.omitted,
      ...(rows.length === 0 ? { note: "no shop counter is published on this map at this moment" } : {}),
    },
  };
}

function players(snapshot: Snapshot, query: string): LookupAnswer | LookupUnknown {
  const rows = snapshot.otherFarmers;
  if (rows === undefined)
    return {
      source: sourceOf(snapshot, null),
      unknown: "this snapshot carries no other-farmer rows",
      missingField: "otherFarmers",
    };
  const matched = rows
    .filter((row) => matches(query, row.playerId, row.name, row.location))
    .map((row) => ({
      playerId: row.playerId,
      name: row.name,
      location: row.location,
      at: { x: row.x, y: row.y },
      facing: row.facing,
      doing: row.doing,
      heldDisplayName: row.heldDisplayName,
      heldQualifiedItemId: row.heldQualifiedItemId,
    }));
  const bounded = bound(matched);
  return {
    subject: "players",
    source: sourceOf(snapshot, "otherFarmers"),
    answer: {
      location: snapshot.location,
      rows: bounded.rows,
      omitted: bounded.omitted,
      ...(rows.length === 0 ? { note: "no other farmer is published in this frame" } : {}),
    },
  };
}

/**
 * Calendar: what the snapshot knows, and an explicit `unknown` for what it does not.
 *
 * Tomorrow's weather and today's festival are the obvious asks and the snapshot carries neither. Answering them from the
 * clock would be inventing a world, so they come back as `unknown` with the field named.
 */
function calendar(snapshot: Snapshot): LookupAnswer {
  return {
    subject: "calendar",
    source: sourceOf(snapshot, "dayOfMonth"),
    answer: {
      season: snapshot.seasonIndex,
      day: snapshot.dayOfMonth,
      year: snapshot.year,
      timeOfDay: snapshot.timeOfDay,
      weatherNow: snapshot.weather,
      weatherTomorrow: { unknown: "not published by the Mod", missingField: "weatherTomorrow" },
      festivalToday: { unknown: "not published by the Mod", missingField: "festivalToday" },
    },
  };
}

/** The answer to "no snapshot has been admitted yet": not a world with nothing in it, a world nobody has looked at. */
export function noSnapshot(reasonCode: string): LookupUnknown {
  return { source: NOT_LOOKED, unknown: `no authoritative snapshot: ${reasonCode}`, missingField: "snapshot" };
}

/** The largest single value a family answer will carry verbatim when it is not a row list. */
const MAX_LOOKUP_SCALAR_BYTES = 400;

/**
 * One action the surface publishes, with the snapshot family its targets come from.
 *
 * `targetFamily` is the Mod's OWN declaration on the action's descriptor (`FarmhandActionDescriptor.TargetFamily`, published
 * as `targetFamily` and admitted by `protocol.ts`). It is the same declaration the discovery audit's `TARGET_FIELD` table
 * verifies against the wire, so the grouping below is derived from the producer rather than from a second copy of it.
 */
export type AffordanceAction = Readonly<{ actionId: string; targetFamily: string }>;

/**
 * The noun a family's rows are reported under: `weedTargets` -> `weed`, `lanternSlots` -> `lantern`, `chests` -> `chests`.
 *
 * Derived from the family name so a family the Mod adds later arrives with a name and no edit here. The suffix list is a
 * SHAPE of the wire's naming (`*Targets`, `*Slots`, `*Sites`, `*Facts`), not a list of kinds.
 */
const FAMILY_NAME_SUFFIXES = ["Targets", "Slots", "Sites", "Facts"] as const;

function kindOf(family: string): string {
  const suffix = FAMILY_NAME_SUFFIXES.find(
    (candidate) => family.length > candidate.length && family.endsWith(candidate),
  );
  if (suffix === undefined) return family;
  const stem = family.slice(0, -suffix.length);
  return stem[0]!.toLowerCase() + stem.slice(1);
}

/**
 * A row's address, in the order every published row declares one.
 *
 * `targetId` is the wire's name for the opaque address, `chestId` is the container family's, and both are declared before
 * any other `*Id` property, so this reads the row's own first identifier rather than guessing from the value's shape.
 */
function targetIdOf(row: Readonly<Record<string, unknown>>): string | null {
  for (const key of ["targetId", "chestId"]) {
    const value = row[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  for (const [key, value] of Object.entries(row))
    if (key.endsWith("Id") && typeof value === "string" && value.length > 0) return value;
  return null;
}

function tilePair(x: unknown, y: unknown): Readonly<{ x: number; y: number }> | null {
  return typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y) ? { x, y } : null;
}

/**
 * A row's tile, in the two spellings the wire publishes it in.
 *
 * `x`/`y` is almost every family's. `ownerTileX`/`ownerTileY` is a shop counter's, and it is the COUNTER's own tile - the
 * Mod publishes `counter.CounterX/CounterY` there, the same pair its `targetId@x,y` counter token spells - which is the
 * tile a caller must stand beside. Read here and nowhere else, because its absence was measurable: after `round90` the
 * shop group answered `tiles: null` for nine counters that all publish a tile, so the answer named a walk to nowhere and
 * the one id it did carry was the only thing a caller could pass.
 */
function tileOf(row: Readonly<Record<string, unknown>>): Readonly<{ x: number; y: number }> | null {
  return tilePair(row.x, row.y) ?? tilePair(row.ownerTileX, row.ownerTileY);
}

/**
 * One row's address, which is what a caller dispatches with: the id the action takes, and the walk to it.
 *
 * A family whose rows publish no tile (a recipe, a tool slot) has no distance; those rows sort after the locatable ones
 * rather than pretending a distance of 0, and the answer says `tiles: null` instead of omitting the field.
 */
type AffordanceNearest = Readonly<{
  targetId: string | null;
  x: number | null;
  y: number | null;
  tiles: number | null;
}>;

function addressOf(
  row: Readonly<Record<string, unknown>>,
  actor: Readonly<{ x: number; y: number }>,
): AffordanceNearest {
  const targetId = targetIdOf(row);
  const at = tileOf(row);
  return at === null
    ? { targetId, x: null, y: null, tiles: null }
    : { targetId, x: at.x, y: at.y, tiles: Math.max(Math.abs(at.x - actor.x), Math.abs(at.y - actor.y)) };
}

/** A counted row with its address: the two things a group orders once and reports per kind. */
type AddressedRow = Readonly<{ row: Readonly<Record<string, unknown>>; at: AffordanceNearest }>;

/**
 * The family whose rows are shop COUNTERS, and the one family this module shapes past its `nearest`.
 *
 * <p>
 * `shop_purchase` resolves a counter's opaque `targetId` (`shop_<16 hex>`), and a row's `shopId` is not that value: a shop
 * has one counter per owner who can run it, and only some of them may be open today. Measured `round90`: `shopTargets`
 * published nine counters, two `shop_purchase` calls passed `SeedShop` - the shop id every counter's row carries beside it -
 * and both were refused `shop_target_is_a_shop_id_not_a_counter`. The refusal was right and the answer before it named the
 * shop: a count, an opaque id, and no tile at all (see `tileOf`).
 * </p>
 * <p>
 * Naming the counters is also the only way `stockPrices` reaches a caller: a price belongs to a counter, so an answer that
 * elides the counters hides the prices the wire just gained.
 * </p>
 */
const SHOP_COUNTER_FAMILY = "shopTargets";

/**
 * Counters one group names before `countersOmitted` starts counting.
 *
 * Ordered nearest first, so the bound keeps the counters a caller can act on soonest rather than an arbitrary prefix, and
 * the nearest counter - the one `nearest` already reports - is always in the answer.
 */
export const MAX_AFFORDANCE_COUNTERS = 3;

/**
 * Stock rows one counter names before it stops. The counter's own `stockCount` stays the total, so a bounded list is never
 * read as the whole menu.
 */
export const MAX_COUNTER_SELLS = 4;

/** One thing a counter sells, the number the menu charges for one unit of it (`null` when it published no price), and
 * whether that row is a recipe rather than the edible item it borrows its name from. */
type AffordanceCounterSell = Readonly<{ qualifiedItemId: string; price: number | null; isRecipe?: true }>;

/**
 * One shop counter in the shape `shop_purchase` takes it: the id to pass, the tile to walk to, whether the body can trade
 * without walking, and what it sells.
 *
 * `shopId` and `ownerName` are carried so a caller can recognise WHICH shop a counter belongs to - they are names, never
 * the value the action resolves - and every other member is read from the row the Mod published for that counter.
 */
type AffordanceCounter = Readonly<{
  targetId: string | null;
  shopId: string | null;
  ownerName: string | null;
  x: number | null;
  y: number | null;
  tiles: number | null;
  ownerInReach: boolean | null;
  /** How many rows the menu holds. Read, not counted: `sells` is bounded and this is the total. */
  stockCount: number | null;
  sells: readonly AffordanceCounterSell[];
}>;

/** A row's non-empty string member, or null: an empty string is not a name. */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * What one counter sells, joined to what the menu charges by item id - never by list position.
 *
 * The two lists are published side by side for exactly this join, and a price paired to an id by position is an identity
 * keyed on position. A named id with no published price answers `price: null`: NOT MEASURED, which is neither `0` nor
 * "free".
 */
function sellsOf(row: Readonly<Record<string, unknown>>): readonly AffordanceCounterSell[] {
  const ids = Array.isArray(row.stockItemIds)
    ? row.stockItemIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  const stock = stockPricesById(row);
  return ids.slice(0, MAX_COUNTER_SELLS).map((qualifiedItemId) => {
    const priced = stock.get(qualifiedItemId);
    return {
      qualifiedItemId,
      price: priced?.price ?? null,
      ...(priced?.isRecipe === true ? { isRecipe: true } : {}),
    };
  });
}

function counterOf(row: Readonly<Record<string, unknown>>, at: AffordanceNearest): AffordanceCounter {
  return {
    targetId: at.targetId,
    shopId: textOf(row.shopId),
    ownerName: textOf(row.ownerName),
    x: at.x,
    y: at.y,
    tiles: at.tiles,
    ownerInReach: typeof row.ownerInReach === "boolean" ? row.ownerInReach : null,
    stockCount:
      typeof row.stockCount === "number" && Number.isSafeInteger(row.stockCount) && row.stockCount >= 0
        ? row.stockCount
        : null,
    sells: sellsOf(row),
  };
}

type AffordanceGroup = Readonly<{
  kind: string;
  family: string;
  count: number;
  /** The action the caller would use first when a family has several consumers. */
  action: string;
  /** Every action that consumes this family, in surface order: `machineTargets` has three. */
  actions: readonly string[];
  nearest: AffordanceNearest;
  /** `SHOP_COUNTER_FAMILY` only: the counters this group counts, nearest first. Absent for every other family. */
  counters?: readonly AffordanceCounter[];
  /** `SHOP_COUNTER_FAMILY` only: the counters `MAX_AFFORDANCE_COUNTERS` left out. */
  countersOmitted?: number;
}>;

/** Whether `candidate` is the row to act on before `incumbent`: locatable first, then nearer, then the smaller id. */
function closer(candidate: AffordanceNearest, incumbent: AffordanceNearest): boolean {
  const candTiles = candidate.tiles === null ? Number.POSITIVE_INFINITY : candidate.tiles;
  const incumbentTiles = incumbent.tiles === null ? Number.POSITIVE_INFINITY : incumbent.tiles;
  if (candTiles !== incumbentTiles) return candTiles < incumbentTiles;
  return (candidate.targetId ?? "") < (incumbent.targetId ?? "");
}

/** `closer` as the comparator every group's rows are sorted by, so the nearest row is `[0]` and one order is used twice. */
function compareAddress(left: AddressedRow, right: AddressedRow): number {
  if (closer(left.at, right.at)) return -1;
  return closer(right.at, left.at) ? 1 : 0;
}

/**
 * Which empty this is, in words - because the three are three different facts.
 *
 * `declaredFamilies` is how many target families the live surface publishes, `measuredFamilies` how many of them this
 * snapshot actually carries. A caller that reads "no target of any published action is in this snapshot" over a frame that
 * measured two of seventy concludes there is no shop in the world, when the truth is that nobody looked.
 */
function emptyAnswerReason(declaredFamilies: number, measuredFamilies: number): string {
  if (declaredFamilies === 0) return "no published action declares a target family on this surface";
  if (measuredFamilies === 0)
    return `this snapshot carries none of the ${String(declaredFamilies)} target ${declaredFamilies === 1 ? "family" : "families"} the surface declares: nothing here was measured, so stardew_observe before acting`;
  return "no target of any published action is in this snapshot";
}

/**
 * What can be done HERE, NOW: one group per family that already has a target in the snapshot, with the action that consumes
 * it.
 *
 * <p>
 * This subject exists because actionability was never stated anywhere: a live run attempted 15 of 104 published actions,
 * and the only route to the other 89 was to read the descriptors one at a time and compare each exchange rate of
 * `*Targets` against the snapshot by hand. `stardew_plan_shape` was called 17 times in that session and the snapshot was
 * re-read beside it; nothing joined the two.
 * </p>
 * <p>
 * The population is derived twice over and neither half is a list in this file: the KINDS are the `targetFamily` values the
 * live surface publishes, and the ACTION beside each is the one whose descriptor declares it (a family with several
 * consumers, like `machineTargets`, names all of them). A family the snapshot carries with no row in view is absent rather
 * than reported with 0 - the answer is about this moment, and `stardew_observe` is the answer about what the world holds.
 * </p>
 * <p>
 * A family the surface declares and the snapshot does NOT carry is a different fact and is not passed over in silence:
 * `notMeasured` names it. Measured `round90`: the shop question was asked in a snapshot that published no `shopTargets`,
 * the answer said nothing about shops at all, and the sentence that stood in for it - "no target of any published action" -
 * is a claim about the WORLD where the truth was that nothing had been measured.
 * </p>
 * <p>
 * A caller must still read the row before it acts: `count` is the number of targets of that family IN VIEW, not the
 * subset the action's own preconditions admit (`harvest_crop` refuses an unready crop, `machine_collect_output` refuses a
 * machine with nothing to collect). Preconditions stay with the receipt that proves them.
 * </p>
 */
function affordances(snapshot: Snapshot, surface: readonly AffordanceAction[]): LookupAnswer {
  /** family -> the actions whose descriptor names it, in the order the surface publishes them. */
  const consumers = new Map<string, string[]>();
  for (const entry of surface) {
    const actions = consumers.get(entry.targetFamily);
    if (actions === undefined) consumers.set(entry.targetFamily, [entry.actionId]);
    else if (!actions.includes(entry.actionId)) actions.push(entry.actionId);
  }
  const fields = snapshot as unknown as Record<string, unknown>;
  const groups: AffordanceGroup[] = [];
  const notMeasured: string[] = [];
  for (const [family, actions] of consumers) {
    const value = fields[family];
    // Declared by the surface and absent from this frame: NOT MEASURED. It is never a group with a count of zero, and it
    // is not silence either - a caller told only "nothing actionable here" goes looking in the wrong place.
    if (!Array.isArray(value)) {
      notMeasured.push(family);
      continue;
    }
    // Carried this frame with nothing of that kind in view: measured emptiness. Absent, because a group of zero is a row
    // about a kind that has no row.
    if (value.length === 0) continue;
    const rows = value.filter(
      (row): row is Readonly<Record<string, unknown>> => typeof row === "object" && row !== null && !Array.isArray(row),
    );
    if (rows.length === 0) continue;
    // One ordering for every family: the nearest row first, then by id, so `nearest` and a bounded `counters` list are the
    // same measurement rather than two sortings that could disagree about which counter is closest.
    const addressed = rows
      .map((row): AddressedRow => ({ row, at: addressOf(row, snapshot.tile) }))
      .sort(compareAddress);
    groups.push({
      kind: kindOf(family),
      family,
      count: value.length,
      action: actions[0]!,
      actions: [...actions],
      nearest: addressed[0]!.at,
      ...(family === SHOP_COUNTER_FAMILY
        ? {
            counters: addressed.slice(0, MAX_AFFORDANCE_COUNTERS).map(({ row, at }) => counterOf(row, at)),
            countersOmitted: Math.max(0, addressed.length - MAX_AFFORDANCE_COUNTERS),
            // WHICH COUNTERS THE BOUND HID, by the two facts a caller needs to reach one: the shop and the tile.
            omittedCounters: addressed.slice(MAX_AFFORDANCE_COUNTERS).map(({ row, at }) => ({
              shopId: textOf(row.shopId),
              ownerName: textOf(row.ownerName),
              x: at.x,
              y: at.y,
            })),
          }
        : {}),
    });
  }
  // Count first, then name: the deterministic ordering that makes two runs on one farm answer the same bytes.
  groups.sort((left, right) =>
    right.count !== left.count ? right.count - left.count : left.kind.localeCompare(right.kind),
  );
  const bounded = bound(groups, MAX_AFFORDANCE_GROUPS);
  const boundedNotMeasured = bound([...notMeasured].sort((left, right) => left.localeCompare(right)));
  return {
    subject: "affordances",
    source: sourceOf(snapshot, "affordances"),
    answer: {
      location: snapshot.location,
      // A fact, not a filter: the kinds are what exists here, and this says whether the body can act on any of them.
      actionable: snapshot.actionable,
      groups: bounded.rows,
      omitted: bounded.omitted,
      // The declared families this snapshot does not carry, so "not looked" and "there is nothing" stay different
      // answers. Bounded like the groups, and `notMeasuredOmitted` counts what the bound dropped.
      notMeasured: boundedNotMeasured.rows,
      notMeasuredOmitted: boundedNotMeasured.omitted,
      ...(snapshot.fishingAdmitsHere === false
        ? {
            fishingAdmitsHere: false as const,
            fishingNote:
              "location_cannot_fish_here: this location does not allow fishing; waterTargets stays empty across the whole map and fish_here requires a location that admits fishing.",
          }
        : {}),
      ...(groups.length === 0
        ? {
            nothing_actionable_here: emptyAnswerReason(consumers.size, consumers.size - notMeasured.length),
          }
        : {}),
    },
  };
}

/**
 * A named snapshot family, answered as rows when it is a row list.
 *
 * `matched` and `omitted` are both measurements: `omitted: 0` says the answer is complete, and a family the snapshot
 * does not carry this frame is `unknown` with its own name, never an empty list - "I did not look" and "there is
 * nothing" must stay distinguishable.
 */
function familyRows(snapshot: Snapshot, family: string, query: string): LookupAnswer | LookupRefusal | LookupUnknown {
  const value = (snapshot as unknown as Record<string, unknown>)[family];
  if (value === undefined)
    return {
      source: sourceOf(snapshot, family),
      unknown: `this snapshot does not carry \`${family}\` this frame`,
      missingField: family,
    };
  if (!Array.isArray(value)) {
    const text = JSON.stringify(value);
    if (text !== undefined && text.length <= MAX_LOOKUP_SCALAR_BYTES)
      return { subject: family, source: sourceOf(snapshot, family), answer: { [family]: value } };
    return {
      source: sourceOf(snapshot, family),
      refused: `subject_not_a_row_family:${family}`,
      subjects: LOOKUP_SUBJECTS,
    };
  }
  const rows = value.filter((row) =>
    query.trim().length === 0
      ? true
      : matches(
          query,
          ...Object.values(row as Record<string, unknown>)
            .filter((field) => typeof field === "string" || typeof field === "number")
            .map((field) => String(field)),
        ),
  );
  const bounded = bound(rows);
  return {
    subject: family,
    source: sourceOf(snapshot, family),
    answer: { [family]: bounded.rows, matched: rows.length, omitted: bounded.omitted },
  };
}

/**
 * Node states, grouped into the buckets the answer prints, in the order it prints them.
 *
 * The population is the wire's own closed vocabulary - every state `BodyProgramNodeStatus.state` can hold has an arm - so a
 * state added to the Mod cannot arrive uncounted. `unsettled` is the four states that mean "not finished": pending, awaiting
 * admission, admitted and running. The two skip words share one bucket because the plan answer counts WORK, and neither
 * ran: which of the two causes is the plan's own node row (`planBatchAnswer`), never a total that would have to pick one.
 *
 * THE PLAN ANSWER COUNTS ONE PROGRAM WITH IT (`planNodeCounts` in
 * `continuity-semantic-game-runtime-materializer.ts`), so its `counts` and this table cannot disagree.
 */
export const MY_WORK_NODE_BUCKETS: readonly (readonly [string, readonly string[]])[] = Object.freeze([
  ["succeeded", ["succeeded"]],
  ["partiallySucceeded", ["partially_succeeded"]],
  ["failed", ["failed"]],
  ["cancelled", ["cancelled"]],
  ["rejected", ["rejected"]],
  ["skipped", ["skipped_dependency", "skipped_program_abandoned"]],
  ["abandoned", ["abandoned"]],
  ["recoveryRequired", ["recovery_required"]],
  ["unsettled", ["pending", "awaiting_host_admission", "host_admitted", "running"]],
]);

/**
 * `data`: the game's own content tables, answered by the Mod through the engine's loaders.
 *
 * <p>
 * This subject exists because the questions a player actually asks are about the TABLES, not about the world: what a
 * chicken costs, how many days until it lays, what a keg accepts and what comes out. Every one of those facts lives in
 * `Data/FarmAnimals`, `Data/Shops`, `Data/Machines` and their siblings, the engine already parses them into its own
 * caches, and nothing could ask. The observation baseline filed those caches as "never read" - this is the asking.
 * </p>
 * <p>
 * Three outcomes are named rather than inferred, because they need different corrections: `data_table_unknown:<table>`
 * (the engine has no such table - check the spelling), `data_row_absent:<table>:<key>` (the table exists and has no such
 * row), `data_row_found:<table>:<key>`. A table with ZERO rows is `data_table_index` with `population: 0`, never
 * unknown: "this table is empty" and "there is no such table" are different worlds.
 * </p>
 * <p>
 * An index is bounded by BYTES, not by rows, because a row id can be four characters (`72`) or forty (`(BC)67`): a fixed
 * row cap would make one table cost 200 bytes and the next 3 KB. `omitted` is always present, so "nothing was dropped"
 * is a measurement, and `population` sits beside `matched` so a short list can never be read as the whole table.
 * </p>
 */

/** Bytes one content-table index may spend on row ids. An observation is ~8 KB; this must stay cheaper than one. */
export const MAX_DATA_INDEX_BYTES = 1600;

/** The family every content-table answer names: the engine's loaders, not the snapshot this session holds. */
const DATA_SOURCE: LookupSource = Object.freeze({ family: "DataLoader", snapshotRevision: null });

/** No reader to ask: a named absence, never an empty table. */
export function dataQueryUnavailable(reason: string): LookupUnknown {
  return { source: NOT_LOOKED, unknown: reason, missingField: "dataQuery" };
}

/** The longest prefix of `ids` that fits `budget` bytes once quoted and comma-separated, plus what did not fit. */
function boundIds(
  ids: readonly string[],
  budget = MAX_DATA_INDEX_BYTES,
): Readonly<{ rows: readonly string[]; omitted: number }> {
  const rows: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    // Quotes and the separator are part of what the model is handed, so they are part of the budget.
    const cost = id.length + 4;
    if (bytes + cost > budget) break;
    rows.push(id);
    bytes += cost;
  }
  return { rows, omitted: ids.length - rows.length };
}

/**
 * The one content-table answer, shaped from the Mod's own result.
 *
 * Pure: the same result answers the same bytes, which is what lets the fixture-driven test assert the projection
 * without a bridge.
 */
export function dataTable(result: DataQueryResult, key: string | null): LookupAnswer {
  if (result.status === "unknown_table")
    return {
      subject: "data",
      source: NOT_LOOKED,
      answer: { code: `data_table_unknown:${result.table}`, table: result.table, detail: result.detail },
    };
  if (result.status === "not_projectable")
    return {
      subject: "data",
      source: NOT_LOOKED,
      answer: {
        code: `data_table_not_projectable:${result.table}:${result.detail}`,
        table: result.table,
        detail: result.detail,
      },
    };
  if (result.status === "absent_row")
    return {
      subject: "data",
      source: DATA_SOURCE,
      answer: {
        code: `data_row_absent:${result.table}:${key ?? ""}`,
        table: result.table,
        population: result.population,
        matched: 0,
        rows: [],
        omitted: 0,
        detail: result.detail,
      },
    };
  if (result.status === "row")
    return {
      subject: "data",
      source: DATA_SOURCE,
      answer: {
        code: `data_row_found:${result.table}:${result.row.id}`,
        table: result.table,
        population: result.population,
        matched: 1,
        row: result.row,
      },
    };
  const ids = result.status === "index" ? result.ids : [];
  const bounded = boundIds(ids);
  return {
    subject: "data",
    source: DATA_SOURCE,
    answer: {
      code: `data_table_index:${result.table}`,
      table: result.table,
      population: result.population,
      matched: ids.length,
      rows: bounded.rows,
      omitted: bounded.omitted,
      ...(result.population === 0 ? { note: "the table exists and has zero rows" } : {}),
    },
  };
}

export function lookUp(
  snapshot: Snapshot,
  subject: string,
  query = "",
  surface: readonly AffordanceAction[] = [],
): LookupAnswer | LookupRefusal | LookupUnknown {
  switch (subject) {
    case "affordances":
      return affordances(snapshot, surface);
    case "crops":
      return crops(snapshot);
    case "chests":
      return chests(snapshot, query);
    case "inventory":
      return inventory(snapshot, query);
    case "npcs":
      return npcs(snapshot, query);
    case "shops":
      return shops(snapshot, query);
    case "players":
      return players(snapshot, query);
    case "calendar":
      return calendar(snapshot);
    // `data` reads the game's own content tables through the bridge for the same reason: the tables are engine state,
    // not snapshot state, and a snapshot cannot carry them without becoming an observation.
    case "data":
      return dataQueryUnavailable("this session has no content-data reader");
    default: {
      // Any family the snapshot declares is answerable by name. The subjects above are shaped answers (five read a
      // family, `affordances` derives one from the whole surface); this is the door to the other ~100 rooms, and its
      // population comes from `SNAPSHOT_KEYS` so a family added later is queryable with no edit here. Without it the
      // tool has five doors and the building has a hundred rooms: the consumer audit measured 70 of 88 action-target
      // pairs with no way to ask (2026-11-06).
      if ((SNAPSHOT_KEYS as readonly string[]).includes(subject)) return familyRows(snapshot, subject, query);
      // The valid list is derived from the table, so adding a subject cannot leave this message stale.
      return { source: sourceOf(snapshot, null), refused: `unknown_subject:${subject}`, subjects: LOOKUP_SUBJECTS };
    }
  }
}
