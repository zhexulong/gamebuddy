import type { StardewTileObservation, StardewTileReading } from "../../../game-connection.js";
import { SNAPSHOT_FAMILY_RULES, SNAPSHOT_KEYS, type Snapshot, type TileAreaRow } from "../bridge/protocol.js";
import { occupantClearingPairs } from "../stardew-occupant-clearing.js";

/**
 * The tiles one range of coordinates covers, on both axes: what the comparisons in the caller's own script name.
 *
 * <p>
 * A plan script selects work with a guard, and the guard is written in the script - `t.x >= 51 && t.x <= 53 && t.y >= 17
 * && t.y <= 36` - so the region is the caller's own words and never this side's guess. It is carried as a REGION rather
 * than as a predicate on purpose: whether a row is in it is arithmetic, and repeating the caller's expression would be a
 * second spelling of a fact only she wrote.
 * </p>
 */
export type PlanScriptRegion = Readonly<{ x: readonly [number, number]; y: readonly [number, number] }>;

/**
 * One name the script read off `snapshot`, and what the snapshot it read answered for it.
 *
 * <p>
 * THE THREE ANSWERS ARE DIFFERENT CORRECTIONS. `published: false` is a name no snapshot has - a typo, or a family this
 * Mod does not publish - and its repair is the name (`plan_script_unknown_family:<name>`). `rows: 0` with
 * `published: true` is a family that exists and had nothing here. And rows counted `inside` the region the script's own
 * comparisons name is the fact a bare row count cannot state: four rows, none inside the box, and four rows inside it, all
 * fail the same guard and need opposite repairs.
 * </p>
 * <p>
 * `inside`/`outside`/`extent` are present exactly when they can be measured - a region the script named, and rows that
 * carry a tile - so an answer never claims a split it could not compute.
 * </p>
 */
export type PlanFamilyReading = Readonly<{
  family: string;
  published: boolean;
  rows: number;
  inside?: number;
  outside?: number;
  /** The tile rectangle the family's rows span, spelled `x<low>..<high>,y<low>..<high>`. */
  extent?: string;
}>;

/** What a script that composed nothing actually read, plus the family-by-family answer the empty plan owes it. */
export type PlanSnapshotReads = Readonly<{
  collections: readonly string[];
  collectionsCount: number;
  emptyReadings?: readonly string[];
  /** The caller-facing words of every empty reading whose family publishes only work: an empty read of one is a fact. */
  emptyWorkOnly?: readonly string[];
  availableCollections?: readonly string[];
  discoveryRadius?: number;
  sample?: string;
  /** One entry per name the script read, in the order it read them. */
  families?: readonly PlanFamilyReading[];
  /** The tile region the script's own comparisons name, when they name exactly one. */
  region?: string;
  /** The names the script read that no snapshot publishes at all. */
  unpublishedFamilies?: readonly string[];
  /**
   * How many tiles the ONE rectangle read (`snapshot.observed`) holds, present only when the script's own comparisons name
   * a region.
   *
   * <p>
   * THE REGION IS THE CONDITION BECAUSE IT IS THE ONLY READER: the rectangle is what a BOX plan iterates, and it is the one
   * reading that holds a tile outside every family's discovery radius (`boxNotCoveredWords`). A script that named no box
   * reads nothing from this count, and a reading that carried it anyway would be a number nothing in the answer consumes.
   * </p>
   */
  observedTiles?: number;
}>;

/** One row's tile, or `undefined` when the row carries no coordinate pair - a slot row, a fact row, a letter. */
function planRowTile(entry: unknown): Readonly<{ x: number; y: number }> | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const row = entry as Readonly<Record<string, unknown>>;
  const { x, y } = row;
  return typeof x === "number" && typeof y === "number" && Number.isSafeInteger(x) && Number.isSafeInteger(y)
    ? { x, y }
    : undefined;
}

/** Whether a row's tile falls inside the region the script's own comparisons name. */
function planTileInRegion(tile: Readonly<{ x: number; y: number }>, region: PlanScriptRegion): boolean {
  return tile.x >= region.x[0] && tile.x <= region.x[1] && tile.y >= region.y[0] && tile.y <= region.y[1];
}

/** `<x><low>..<high>,y<low>..<high>`: the region and each family's extent, in one spelling. */
export function planRegionText(region: PlanScriptRegion): string {
  return `x${String(region.x[0])}..${String(region.x[1])},y${String(region.y[0])}..${String(region.y[1])}`;
}

function planSampleText(name: string, entry: unknown, maxSampleChars: number): string {
  const text = JSON.stringify(entry) ?? String(entry);
  const cut = text.length <= maxSampleChars ? text : `${text.slice(0, maxSampleChars)}…`;
  return `${name}[0]=${cut}`;
}

/**
 * One family's reading: its row count, and - when a region and tiles exist - how many of its rows the region holds.
 *
 * The order of `entries` is the order the script read them, so a caller reading `families` reads its own script's order
 * rather than an order this side decided.
 */
function planFamilyReading(
  family: string,
  published: boolean,
  entries: readonly unknown[],
  region: PlanScriptRegion | undefined,
): PlanFamilyReading {
  if (!published) return Object.freeze({ family, published, rows: 0 });
  if (entries.length === 0) return Object.freeze({ family, published, rows: 0 });
  const tiles = entries.flatMap((entry) => {
    const tile = planRowTile(entry);
    return tile === undefined ? [] : [tile];
  });
  const extent =
    tiles.length === 0
      ? undefined
      : planRegionText({
          x: [Math.min(...tiles.map((tile) => tile.x)), Math.max(...tiles.map((tile) => tile.x))],
          y: [Math.min(...tiles.map((tile) => tile.y)), Math.max(...tiles.map((tile) => tile.y))],
        });
  if (region === undefined)
    return Object.freeze({ family, published, rows: entries.length, ...(extent === undefined ? {} : { extent }) });
  // THE SPLIT IS CLAIMED ONLY WHEN EVERY ROW NAMES A TILE. A family whose rows carry no coordinate (a slot, a held item)
  // cannot be judged against a region, and counting those as `outside` would blame the caller's box for a family with
  // nothing to place in it.
  if (tiles.length !== entries.length)
    return Object.freeze({ family, published, rows: entries.length, ...(extent === undefined ? {} : { extent }) });
  const inside = tiles.filter((tile) => planTileInRegion(tile, region)).length;
  return Object.freeze({
    family,
    published,
    rows: entries.length,
    inside,
    outside: tiles.length - inside,
    ...(extent === undefined ? {} : { extent }),
  });
}

/**
 * Collect every collection the script read, the family-by-family answer, and one real entry for the answer to show.
 *
 * THE SAMPLE IS READ INSIDE THE REGION WHEN THE SCRIPT NAMED ONE. Round 27 answered an empty plan with
 * `weedTargets[0]={x:45,y:8}` while her own guard asked for `x51..53,y17..36`: real, and beside the point. A row outside
 * the region she selected is not evidence about her guard, so the aid is offered only for a row the region holds - and not
 * at all when no row does, because the counts already say why.
 */
export function buildPlanSnapshotReads({
  readCollections,
  observedRows,
  snapshot,
  workOnlyWords = new Map<string, string>(),
  unpublishedFamilies = [],
  region,
  maxReadings,
  maxSampleChars,
}: Readonly<{
  readCollections: ReadonlyMap<string, readonly unknown[]>;
  /**
   * How many tiles each of the two rectangle readings would hand over, so the offer names the field that HAS rows.
   *
   * Two counts and not one: `snapshot.observed` is the rectangle read last and `snapshot.observedOnThisMap` is every
   * rectangle this map has been read for, and an empty plan is offered whichever of them holds a reading.
   */
  observedRows: Readonly<{ observed: number; observedOnThisMap: number }>;
  snapshot: Snapshot | undefined;
  /**
   * The families that publish only rows needing the work, in the words the caller reads.
   *
   * The compiler owns it (`PLAN_ITERATION_CONDITIONS`), because it is the same fact as the citation that says every
   * published row needs the work; this reader only carries it to the answer, so an empty read of such a family is not a
   * count a caller has to interpret.
   */
  workOnlyWords?: ReadonlyMap<string, string>;
  /** The names the script read that no snapshot publishes at all, in the order it read them. */
  unpublishedFamilies?: readonly string[];
  /** The region the script's own comparisons name, when they name exactly one. */
  region?: PlanScriptRegion;
  maxReadings: number;
  maxSampleChars: number;
}>): PlanSnapshotReads {
  const collections: string[] = [];
  const emptyReadings: string[] = [];
  const emptyWorkOnly: string[] = [];
  const families: PlanFamilyReading[] = [];
  const sampleOf: { sample: string | undefined } = { sample: undefined };
  for (const [name, entries] of readCollections) {
    collections.push(`${name}[${String(entries.length)}]`);
    if (entries.length === 0) {
      emptyReadings.push(name);
      const words = workOnlyWords.get(name);
      if (words !== undefined) emptyWorkOnly.push(words);
    }
    families.push(planFamilyReading(name, true, entries, region));
    if (sampleOf.sample === undefined) {
      const firstInside = planFirstRowInside(entries, region);
      if (firstInside !== undefined) sampleOf.sample = planSampleText(name, firstInside, maxSampleChars);
    }
  }
  for (const name of unpublishedFamilies) families.push(Object.freeze({ family: name, published: false, rows: 0 }));
  const availableCollections = planAvailableCollections({
    readCollections,
    observedRows,
    snapshot,
    readCount: collections.length,
    emptyCount: emptyReadings.length,
  });
  const discoveryRadius =
    collections.length > 0 &&
    emptyReadings.length === collections.length &&
    region === undefined &&
    typeof snapshot?.discoveryRadius === "number" &&
    Number.isSafeInteger(snapshot.discoveryRadius) &&
    snapshot.discoveryRadius > 0
      ? snapshot.discoveryRadius
      : undefined;
  return Object.freeze({
    collections: Object.freeze(collections.slice(0, maxReadings)),
    collectionsCount: collections.length,
    ...(region === undefined || observedRows.observed === 0 ? {} : { observedTiles: observedRows.observed }),
    ...(emptyReadings.length === 0 ? {} : { emptyReadings: Object.freeze(emptyReadings.slice(0, maxReadings)) }),
    ...(emptyWorkOnly.length === 0 ? {} : { emptyWorkOnly: Object.freeze(emptyWorkOnly.slice(0, maxReadings)) }),
    ...(availableCollections.length === 0
      ? {}
      : { availableCollections: Object.freeze(availableCollections.slice(0, maxReadings)) }),
    ...(discoveryRadius === undefined ? {} : { discoveryRadius }),
    ...(families.length === 0 ? {} : { families: Object.freeze(families.slice(0, maxReadings)) }),
    ...(region === undefined ? {} : { region: planRegionText(region) }),
    ...(unpublishedFamilies.length === 0
      ? {}
      : { unpublishedFamilies: Object.freeze(unpublishedFamilies.slice(0, maxReadings)) }),
    ...(sampleOf.sample === undefined ? {} : { sample: sampleOf.sample }),
  });
}

/** How many characters of one family's sample one answer spends. Kept here so the two readers agree by construction. */
function planFirstRowInside(entries: readonly unknown[], region: PlanScriptRegion | undefined): unknown {
  if (region === undefined) return entries[0];
  return entries.find((entry) => {
    const tile = planRowTile(entry);
    return tile !== undefined && planTileInRegion(tile, region);
  });
}

/**
 * The other collections on the live snapshot a caller could have read instead, named with their row counts.
 *
 * Only when EVERY read was empty: a snapshot whose alternative families were populated while the ones she read were not
 * is the one case where the answer can point somewhere else without second-guessing her.
 */
function planAvailableCollections({
  readCollections,
  observedRows,
  snapshot,
  readCount,
  emptyCount,
}: Readonly<{
  readCollections: ReadonlyMap<string, readonly unknown[]>;
  observedRows: Readonly<{ observed: number; observedOnThisMap: number }>;
  snapshot: Snapshot | undefined;
  readCount: number;
  emptyCount: number;
}>): readonly string[] {
  if (readCount === 0 || emptyCount !== readCount || snapshot === undefined) return [];
  const available: string[] = [];
  for (const name of ["observed", "observedOnThisMap"] as const)
    if (observedRows[name] > 0 && !readCollections.has(name)) available.push(`${name}[${String(observedRows[name])}]`);
  for (const [key, value] of Object.entries(snapshot)) {
    if (
      !(
        key.endsWith("Targets") ||
        key === "inventoryItemFacts" ||
        key === "harvestWhereabouts" ||
        key === "wateringWhereabouts"
      )
    )
      continue;
    if (!Array.isArray(value) || value.length === 0 || readCollections.has(key)) continue;
    available.push(`${key}[${String(value.length)}]`);
  }
  return available;
}

/** One family's line in the empty-plan sentence: its rows, and the split against the region when it can be computed. */
function planFamilyWords(reading: PlanFamilyReading): string {
  if (!reading.published) return `${reading.family} is not a name any snapshot publishes`;
  if (reading.rows === 0) return `${reading.family} no rows`;
  if (reading.inside === undefined || reading.outside === undefined)
    return `${reading.family} ${String(reading.rows)} ${reading.rows === 1 ? "row" : "rows"}`;
  return `${reading.family} ${String(reading.rows)} ${reading.rows === 1 ? "row" : "rows"}, ${String(
    reading.inside,
  )} inside, ${String(reading.outside)} outside${reading.extent === undefined ? "" : ` (spanning ${reading.extent})`}`;
}

/**
 * What a family that published rows and none of them inside her box means, and the reading a box plan iterates instead.
 *
 * <p>
 * MEASURED (`multiplayer-loop-1d1b05d0`, twelve refusals, and `multiplayer-loop-c0483a92`, sixteen): she wrapped a
 * six-radius family - `weedTargets`, `debrisTargets`, the clump and tree families - in a rectangle drawn past that radius,
 * so every loop ran over rows that were real and none of them inside her box. The answer stated the in/out split and
 * stopped there, and the split is not the repair: A TARGET FAMILY IS PUBLISHED ONLY FOR THE TILES ITS OWN DISCOVERY RADIUS
 * REACHES, so a family with rows outside the box does not COVER the box. That is a different fact from a family with
 * nothing in it, and its repair is neither re-reading that family nor widening the filter - it is the rectangle read,
 * which is the only reading that holds a tile outside every family's radius.
 * </p>
 * <p>
 * THE STEP EACH TILE ADMITS COMES FROM THE TILE. `occupantKind` names what stands there, and the relation between that word
 * and the action that clears it is declared once (`stardew-occupant-clearing.ts`) and read here and by the refusal table -
 * so this sentence does not grow a verb list of its own, and the reader who was taught `sweep_scythe` for a twig reads the
 * pair that says otherwise.
 * </p>
 */
function boxNotCoveredWords(reads: PlanSnapshotReads, unreached: readonly PlanFamilyReading[]): string {
  const rows = unreached.reduce((total, reading) => total + reading.rows, 0);
  const names = unreached.map((reading) => reading.family).join(", ");
  const rectangle =
    reads.observedTiles === undefined
      ? "Iterate `snapshot.observed`, the one rectangle your own `stardew_observe` selected"
      : `Iterate \`snapshot.observed\` (${String(reads.observedTiles)} tiles here), the rectangle your own \`stardew_observe\` selected`;
  return (
    `${names} published ${String(rows)} ${rows === 1 ? "row" : "rows"} and none inside ${reads.region ?? "your box"}: a ` +
    "target family publishes only the tiles its own discovery radius reaches, so it does not cover a box past that " +
    "radius - which is not the same as a box holding nothing. " +
    `${rectangle}, taking each tile's step from that tile's \`occupantKind\`: ${occupantClearingPairs()}.`
  );
}

/**
 * The sentence an empty plan owes her: what every name she read answered, and how those answers relate to the region her
 * own comparisons named.
 *
 * <p>
 * FOUR SHAPES, AND THEY STAY FOUR. When every read was empty and other collections on the live snapshot carry entries,
 * the world (or the name) is the answer. When the reads had entries, the guard is the answer - unless every one of those
 * rows fell OUTSIDE the region her own comparisons name, in which case the family never reached the box she asked about
 * and the rectangle reading is the answer (`boxNotCoveredWords`). And in all of them the family list says WHICH family
 * had which: a name no snapshot publishes, a family that published nothing, and a family whose rows all fell outside the
 * region she selected are three different sentences, because they are three different mistakes.
 * </p>
 */
export function describeEmptyPlanHint(reads: PlanSnapshotReads | undefined): string | null {
  if (reads === undefined) return null;
  const populated = reads.collections.filter((entry) => !entry.endsWith("[0]"));
  const empty = reads.emptyReadings ?? [];
  const families = reads.families ?? [];
  const familyWords = families.map(planFamilyWords).join("; ");
  const regionWords =
    reads.region === undefined
      ? ""
      : `your own comparisons name the region ${reads.region}, so a row outside it was not the row you asked about. `;
  const familySentence = familyWords === "" ? "" : `Family by family: ${familyWords}. `;
  // THE FAMILIES THAT DID NOT REACH THE BOX: they published rows, and not one of those rows is inside it. Only measurable
  // where a region exists, which is exactly where the fact is about her own words.
  const unreached = families.filter((reading) => reading.published && reading.rows > 0 && reading.inside === 0);
  if (populated.length === 0) {
    const available = reads.availableCollections ?? [];
    if (familyWords === "" && (empty.length === 0 || available.length === 0)) return null;
    // WHAT AN EMPTY READ OF THAT FAMILY MEANS, before the alternative collections: a family that publishes only rows needing
    // the work is empty because the work is done, which is a different fact from a family the caller read wrong - and the
    // measured retry is the same loop again (`multiplayer-loop-b7aa8017`, round 24: two `plan_script_empty_no_builder_call`
    // refusals over `snapshot.cropTargets`, the second one with `if (c.watered) continue` added).
    const workOnly = (reads.emptyWorkOnly ?? []).map((words) => `${words}. `).join("");
    const emptyWords =
      empty.length === 0
        ? ""
        : `you composed no step because ${empty.join(", ")} had 0 entries (in \`<name>[0]\`, 0 is the count, not index 0). `;
    const discoveryWords =
      reads.discoveryRadius === undefined || reads.region !== undefined
        ? ""
        : `Local tile arrays only list targets within ${String(reads.discoveryRadius)} tiles of you; for farther targets use \`stardew_observe({ select: [...] })\` into \`snapshot.observed\` or walk closer. `;
    return (
      emptyWords +
      workOnly +
      discoveryWords +
      regionWords +
      familySentence +
      (available.length === 0 ? "" : `Non-empty collections available on this snapshot: ${available.join(", ")}.`)
    ).trim();
  }
  if (unreached.length > 0)
    // THE REGION IS ALREADY NAMED by `boxNotCoveredWords`, so this branch does not repeat it: the sentence about a box that
    // was never covered is where the reader meets the coordinates, and they are the ones her own comparisons wrote.
    return (
      `you composed no step, and ${boxNotCoveredWords(reads, unreached)} ` +
      (empty.length === 0 ? "" : `(${empty.join(", ")} really were empty.) `) +
      familySentence
    ).trim();
  return (
    `you composed no step, and ${populated.join(", ")} each came back with entries — so the loop ran and its guard said ` +
    `false rather than the world being empty${empty.length === 0 ? "" : ` (${empty.join(", ")} really were empty)`}. ` +
    regionWords +
    familySentence +
    (reads.sample === undefined
      ? `No row of any family you read falls inside ${reads.region ?? "a region your script names"}.`
      : `Compare the field names on the sample entry with the ones your guard tests: ${reads.sample}.`)
  );
}

/**
 * The lower or upper bound one comparison writes, as the number a tile coordinate must clear.
 *
 * A strict comparison moves the bound by one (`t.x > 51` admits 52), which is arithmetic about the caller's own words and
 * not a second reading of them.
 */
function planTileBound(
  operator: string,
  literal: number,
  coordinateOnLeft: boolean,
): Readonly<{ edge: "lower" | "upper"; value: number }> {
  const strict = operator === ">" || operator === "<";
  const lower = coordinateOnLeft ? operator === ">" || operator === ">=" : operator === "<" || operator === "<=";
  const edge = lower ? ("lower" as const) : ("upper" as const);
  const value = strict ? (edge === "lower" ? literal + 1 : literal - 1) : literal;
  return Object.freeze({ edge, value });
}

/**
 * The tile region the SCRIPT'S OWN comparisons name, or `null` when they name none.
 *
 * <p>
 * MEASURED round 27 (`multiplayer-loop-cf23f2ae`): her guard was `t.x>=51&&t.x<=53&&t.y>=17&&t.y<=36`, one weed sat at
 * `(45,8)`, and the empty-plan answer offered that weed as its one sample row - real evidence, about a corner of the map
 * her own predicate had already excluded. "How many rows were there" is not the question; "how many of them are where I
 * looked" is, and only her own words answer it.
 * </p>
 * <p>
 * THE ANSWER IS CONSERVATIVE BY CONSTRUCTION. It is `null` - and nothing is claimed - when the comparisons do not bound
 * both axes, when the bounds contradict each other, or when they are written about more than one subject (`t.x` and
 * `u.y` are two predicates, and their union is not one region). One subject, one lower and one upper bound per axis, is
 * the only shape this reads: a guess would put a region in her answer that her script never named.
 * </p>
 */
export function planScriptTileRegion(script: string): PlanScriptRegion | null {
  const bounds = {
    x: { lower: [], upper: [] } as { lower: number[]; upper: number[] },
    y: { lower: [], upper: [] } as { lower: number[]; upper: number[] },
  };
  const subjects = new Set<string>();
  for (const match of script.matchAll(PLAN_TILE_COMPARISON)) {
    const coordinateFirst = match[2] !== undefined;
    const axis = (coordinateFirst ? match[2] : (match[7] as string | undefined)) as "x" | "y" | undefined;
    const operator = coordinateFirst ? match[3] : match[6];
    const literalText = coordinateFirst ? match[4] : match[5];
    const subject = coordinateFirst ? match[1] : match[8];
    if (axis === undefined || operator === undefined || literalText === undefined || subject === undefined) continue;
    const literal = Number(literalText);
    if (!Number.isSafeInteger(literal)) continue;
    subjects.add(subject);
    const bound = planTileBound(operator, literal, coordinateFirst);
    bounds[axis][bound.edge].push(bound.value);
  }
  if (subjects.size !== 1) return null;
  const axis = (values: { lower: number[]; upper: number[] }): readonly [number, number] | null =>
    values.lower.length === 0 || values.upper.length === 0
      ? null
      : ([Math.max(...values.lower), Math.min(...values.upper)] as const);
  const x = axis(bounds.x);
  const y = axis(bounds.y);
  if (x === null || y === null || x[0] > x[1] || y[0] > y[1]) return null;
  return Object.freeze({ x, y });
}

/**
 * One tile comparison, in either word order: `<name>.x >= 51` and `51 <= <name>.x` are the same bound.
 *
 * The subject must be an IDENTIFIER followed by `.x`/`.y`, so a bare `x > 5` - a local variable, not a row's tile - is not
 * read as a region, and a numeric literal must be a whole coordinate.
 */
const PLAN_TILE_COMPARISON =
  /([A-Za-z_$][A-Za-z0-9_$]*)\.([xy])\s*(>=|<=|>|<)\s*(-?\d+)|(-?\d+)\s*(>=|<=|>|<)\s*([A-Za-z_$][A-Za-z0-9_$]*)\.([xy])/gu;

/**
 * ONE READ OF `snapshot`, and the three answers a name can have.
 *
 * <p>
 * A row family the snapshot carries is recorded with its rows. A row family the WIRE publishes but this frame omitted is
 * recorded as empty, because the Mod leaves out a family it published nothing for - and a zero is a fact about the world
 * rather than a name to correct. A name no snapshot has at all is recorded as unpublished, and that is the one answer
 * that must never be read as "nothing here": `snapshot.debrisTarget ?? []` loops zero times and says nothing.
 * </p>
 * <p>
 * THE WIRE'S OWN KEY SET DECIDES, never a table kept here: `SNAPSHOT_KEYS` is what the bridge admits, so a family the Mod
 * adds is a name the compiler already knows, and a scalar this frame did not measure is not a family.
 * </p>
 */
export function recordPlanSnapshotRead(
  readCollections: Map<string, readonly unknown[]>,
  unpublishedFamilies: string[],
  snapshot: Readonly<Record<string, unknown>>,
  name: string,
  value: unknown,
): void {
  if (Array.isArray(value)) {
    if (!readCollections.has(name)) readCollections.set(name, value);
    return;
  }
  if (name in snapshot) return;
  if (PLAN_SNAPSHOT_ROW_FAMILIES.has(name)) {
    if (!readCollections.has(name)) readCollections.set(name, PLAN_SNAPSHOT_NO_ROWS);
    return;
  }
  if ((SNAPSHOT_KEYS as readonly string[]).includes(name)) return;
  if (!unpublishedFamilies.includes(name)) unpublishedFamilies.push(name);
}

/** The row families the wire declares, so a family this snapshot omitted is read as a zero rather than as a typo. */
const PLAN_SNAPSHOT_ROW_FAMILIES: ReadonlySet<string> = new Set(SNAPSHOT_FAMILY_RULES.map((rule) => rule.field));

/** The rows of a family the Mod published nothing for: the snapshot's own answer, spelled as an empty list. */
const PLAN_SNAPSHOT_NO_ROWS: readonly unknown[] = Object.freeze([]);

/**
 * One tile of the rectangle reading: the answer's own facts for it, plus the two the plan needs beside them.
 *
 * <p>
 * `hoeDirt` IS THE WIRE'S `hoed` UNDER THE NAME THE OTHER SOIL FAMILY USES. `soilTiles[].hoeDirt` and `tileAreaRow.hoed`
 * are one boolean about one tile, and the measured loop guards on `s.hoeDirt !== true`: carrying only the rectangle's
 * spelling would make that guard true for an already-hoed tile (a till bought for nothing) or false for a bare one (the
 * tile dropped), so the name travels derived, and `body-program-script.test.ts` refuses two spellings that disagree.
 * </p>
 * <p>
 * `observedAtRevision` and `observedAtMs` are the answer's world revision and the Host clock it was recorded at, PUBLISHED
 * AND NEVER COMPARED: staleness is the Mod's refusal at dispatch, which re-reads the tile every action needs, and what the
 * two buy is the one thing this side can state - how old the reading a plan was written from already was.
 * </p>
 */
export type PlanObservedTile = Readonly<
  TileAreaRow & {
    readonly hoeDirt: boolean;
    readonly observedAtRevision: number;
    readonly observedAtMs: number;
  }
>;

/** One read of a cleared tile: which tile, what cleared it, and how many of her calls had been written when it was read. */
export type PlanReadAfterClear = Readonly<{ tile: string; clearedBy: string; call: number }>;

/**
 * The part of one run the rectangle rows need: what this script has cleared, and the reads it has taken since.
 *
 * A narrow shape rather than the compiler's whole state, so this module reads readings and nothing about the program
 * being composed - the run's state satisfies it structurally.
 */
export type PlanObservedReadRecorder = Readonly<{
  clearedTiles: ReadonlyMap<string, string>;
  snapshotReadsAfterClear: PlanReadAfterClear[];
  observedTargetIdTiles: Set<string>;
  builderCalls: number;
}>;

/**
 * The tiles EVERY rectangle this map keeps hands a script through `snapshot.observedOnThisMap`, one entry per tile.
 *
 * The rows are the Mod's own, bounded where they are published, so this is a retention and never a second bound; the
 * ambient radius families are NOT read here even when they publish rows for the same tiles, because `DiscoverSoilTiles`
 * reaches six tiles from the actor and a twenty-tile strip it truncated is exactly the answer she did not ask for.
 *
 * EACH ROW IS HANDED OVER RECORDING (`planReadRecordingObservedTile`), because whether a read is stale is a fact about
 * WHEN in the script it happened: the same frozen row is the world before a step and the wrong world after it. It carries
 * its OWN rectangle's revision and clock, so a merge of two readings stays readable part by part.
 */
export function planObservedMapTiles(
  observation: StardewTileObservation,
  read: PlanObservedReadRecorder,
): readonly PlanObservedTile[] {
  return Object.freeze(observation.tiles.map((reading) => planObservedTileOf(reading, read)));
}

/**
 * The tiles of the ONE rectangle this map answered last, as `snapshot.observed` hands them over.
 *
 * Same rows, same recording, same withdrawal as the map-wide list: the difference is the population, which is the whole
 * reason the two fields exist as two names.
 */
export function planObservedSelectedTiles(
  observation: StardewTileObservation,
  read: PlanObservedReadRecorder,
): readonly PlanObservedTile[] {
  return Object.freeze(observation.newestRead.map((reading) => planObservedTileOf(reading, read)));
}

/** One kept tile as the script reads it: the answer's row, the derived `hoeDirt`, and the read's own clock. */
function planObservedTileOf(reading: StardewTileReading, read: PlanObservedReadRecorder): PlanObservedTile {
  return planReadRecordingObservedTile(
    Object.freeze({
      ...reading.row,
      // Every wire fact is loopable beside the read's own clock, including the structured tool block when it is null.
      toolBlock: reading.row.toolBlock ?? null,
      hoeDirt: reading.row.hoed,
      observedAtMs: reading.atMs,
    }),
    read,
  );
}

/**
 * One kept tile that records its own reads, so a read of a tile this script already cleared is named.
 *
 * <p>
 * RECORDED AT THE PROPERTY, because that is where the script reads a decision from: `filter(t => t.occupantKind ===
 * "none")` touches `occupantKind` of every row it walks, and a loop that reads `x`/`y` to address a tile it already
 * knows is not deciding anything about that tile's contents.
 * </p>
 *
 * <p>
 * A PROXY AND NOT A COPY, because the row the decision was read from must be the row the program's arguments came from -
 * a copy would answer the same values and be a second object claiming to be the first. Only the read is added; every
 * property still answers from the frozen target, so `Object.isFrozen` and every guard behave as before.
 * </p>
 */
function planReadRecordingObservedTile(tile: PlanObservedTile, read: PlanObservedReadRecorder): PlanObservedTile {
  return new Proxy(tile, {
    get(target, property) {
      if (typeof property === "string") {
        if (property === "targetId" && !(property in target))
          read.observedTargetIdTiles.add(`${String(target.x)},${String(target.y)}`);
        recordReadAfterClear(read, `${String(target.x)},${String(target.y)}`);
      }
      return (target as unknown as Record<PropertyKey, unknown>)[property];
    },
  }) as PlanObservedTile;
}

/**
 * Keep the first read of a tile whose occupant this script already scheduled a step to clear.
 *
 * The first, because one entry per tile is the honest granularity: the row is one tile, and a second read of it answers
 * the same frozen values. Whether the tile then got a step is decided once the program is complete (the compiler's
 * `snapshotReadsAfterClear`), because that is the fact the diagnostic is about.
 */
function recordReadAfterClear(read: PlanObservedReadRecorder, tile: string): void {
  const clearedBy = read.clearedTiles.get(tile);
  if (clearedBy === undefined) return;
  if (read.snapshotReadsAfterClear.some((entry) => entry.tile === tile)) return;
  read.snapshotReadsAfterClear.push(Object.freeze({ tile, clearedBy, call: read.builderCalls }));
}

/**
 * Bind ONE of the two rectangle populations, refusing by name when it is empty.
 *
 * The refusal is a getter's and not the script's own `length` check, because an empty list loops zero times and would be
 * answered as a plan that composed nothing rather than as a reading this session does not have. `refuse` is the
 * compiler's own, passed in rather than imported: this module owns what a reading IS, and the compiler owns what a
 * refusal does.
 */
export function planBindObserved(
  clone: Record<string, unknown>,
  name: "observed" | "observedOnThisMap",
  tiles: readonly PlanObservedTile[],
  refuse: (reasonCode: string) => never,
  refusal: () => string,
): void {
  Object.defineProperty(clone, name, {
    enumerable: false,
    get() {
      if (tiles.length === 0) refuse(refusal());
      return tiles;
    },
  });
}

/**
 * WHICH of the three empty readings a plan hit on `snapshot.observedOnThisMap`, from the merged observation.
 *
 * The order is the order of the facts: tiles that survived and were withdrawn (she read here, and this snapshot replaced
 * it) before tiles that were never read (another map, then no read at all).
 */
export function planNoObservationRefusal(observation: StardewTileObservation, snapshot: Snapshot): string {
  if (observation.keptRectangles > 0 && observation.superseded.length > 0)
    return `plan_reads_an_observation_this_snapshot_replaced:${String(observation.superseded.length)}tiles:read_at_revision=${String(observation.superseded[0]!.revision)}:snapshot_revision=${String(snapshot.revision)}:next_step=observe_here`;
  if (observation.keptRectangles > 0) return "plan_reads_an_empty_observation";
  if (observation.readLocations.length > 0)
    return `plan_observed_is_from_another_map:${observation.readLocations[0] ?? "unstated"}:${snapshot.location}:next_step=observe_here`;
  return "plan_reads_an_empty_observation";
}

/**
 * WHICH of the three empty readings a plan hit on `snapshot.observed`, from the ONE rectangle read last.
 *
 * The same codes and the same order as the map's, over the population that field answers with: this map keeps no
 * rectangle (another map, then no read at all) is unchanged, and "she read here but every tile of that rectangle was
 * re-measured by this snapshot" is the withdrawal counted for THAT rectangle rather than for the whole map.
 */
export function planSelectedReadRefusal(observation: StardewTileObservation, snapshot: Snapshot): string {
  if (observation.newestReadWithdrawn.length > 0)
    return `plan_reads_an_observation_this_snapshot_replaced:${String(observation.newestReadWithdrawn.length)}tiles:read_at_revision=${String(observation.newestReadWithdrawn[0]!.revision)}:snapshot_revision=${String(snapshot.revision)}:next_step=observe_here`;
  if (observation.keptRectangles > 0) return "plan_reads_an_empty_observation";
  if (observation.readLocations.length > 0)
    return `plan_observed_is_from_another_map:${observation.readLocations[0] ?? "unstated"}:${snapshot.location}:next_step=observe_here`;
  return "plan_reads_an_empty_observation";
}

/**
 * Count-only summary of world/target/tool snapshot collections accessed during a refused script
 * when full `snapshotReads` is absent, never copying private row payloads.
 */
export function planReadCounts(
  readCollections: ReadonlyMap<string, readonly unknown[]> | undefined,
  snapshotReads: PlanSnapshotReads | undefined,
  maxReadings: number,
): Readonly<{ readCounts?: readonly string[] }> {
  if (readCollections === undefined || snapshotReads !== undefined) return Object.freeze({});
  const readCounts = [...readCollections]
    .filter(([name]) =>
      /^(?:[a-zA-Z]{1,48}Targets|observed|observedOnThisMap|soilTiles|chests|wateringCanFacts|toolSlots|panSites|lanternSlots|warps)$/.test(
        name,
      ),
    )
    .slice(0, maxReadings)
    .map(([name, rows]) => `${name}[${String(rows.length)}]`);
  return readCounts.length === 0 ? Object.freeze({}) : Object.freeze({ readCounts: Object.freeze(readCounts) });
}

/** A coordinate box in a compiled script that extended past the snapshot's tile discovery radius while reading only radius-bounded families. */
export type RegionOutsideDiscoveryRadius = Readonly<{
  families: readonly string[];
  region: string;
  discoveryExtent: string;
  discoveryRadius: number;
  observedTiles: number;
}>;

/**
 * Detect when a script filtered spatial snapshot families using a coordinate box larger than the actor's
 * discovery window without reading `snapshot.observed` or `snapshot.observedOnThisMap`.
 */
export function planRegionOutsideDiscoveryRadius(
  state: Readonly<{
    region: PlanScriptRegion | null;
    readCollections: ReadonlyMap<string, readonly unknown[]>;
    observation: Readonly<{ newestRead: readonly unknown[] }>;
  }>,
  snapshot: Readonly<{ tile?: Readonly<{ x: number; y: number }>; discoveryRadius?: unknown }>,
  defaultRadius: number,
): Readonly<{ regionOutsideDiscoveryRadius?: RegionOutsideDiscoveryRadius }> {
  const { region, readCollections } = state;
  const actorTile = snapshot.tile;
  const observedTiles = state.observation.newestRead.length;
  const discoveryRadius =
    typeof snapshot.discoveryRadius === "number" &&
    Number.isSafeInteger(snapshot.discoveryRadius) &&
    snapshot.discoveryRadius > 0
      ? snapshot.discoveryRadius
      : defaultRadius;
  if (region === null || actorTile === undefined) return {};
  if (!Number.isSafeInteger(actorTile.x) || !Number.isSafeInteger(actorTile.y) || discoveryRadius < 1) return {};
  if (readCollections.has("observed") || readCollections.has("observedOnThisMap")) return {};

  const minX = actorTile.x - discoveryRadius;
  const maxX = actorTile.x + discoveryRadius;
  const minY = actorTile.y - discoveryRadius;
  const maxY = actorTile.y + discoveryRadius;
  if (region.x[0] >= minX && region.x[1] <= maxX && region.y[0] >= minY && region.y[1] <= maxY) return {};

  const families: string[] = [];
  for (const [family, entries] of readCollections) {
    if (family === "observed" || family === "observedOnThisMap" || entries.length === 0) continue;
    const tiles = entries.flatMap((entry) => {
      const tile = planRowTile(entry);
      return tile === undefined ? [] : [tile];
    });
    if (tiles.length !== entries.length) continue;
    if (
      tiles.every((tile) => Math.max(Math.abs(tile.x - actorTile.x), Math.abs(tile.y - actorTile.y)) <= discoveryRadius)
    )
      families.push(family);
  }
  if (families.length === 0) return {};

  return Object.freeze({
    regionOutsideDiscoveryRadius: Object.freeze({
      families: Object.freeze(families),
      region: planRegionText(region),
      discoveryExtent: planRegionText({ x: [minX, maxX], y: [minY, maxY] }),
      discoveryRadius,
      observedTiles,
    }),
  });
}

/** Caller-facing guidance when a compiled/partial box plan missed tiles outside the snapshot's discovery radius. */
export function describeRegionOutsideDiscoveryRadius(reading: RegionOutsideDiscoveryRadius): string {
  const familyList = reading.families.join(", ");
  const rectangle =
    reading.observedTiles > 0
      ? `Iterate \`snapshot.observed\` (${String(reading.observedTiles)} tiles here) or \`snapshot.observedOnThisMap\` instead, taking each tile's clearing step from \`occupantKind\`: ${occupantClearingPairs()}.`
      : `Call \`stardew_observe({ select: [...] })\` over ${reading.region} and iterate \`snapshot.observed\` instead (clearing by \`occupantKind\`: ${occupantClearingPairs()}), or move closer.`;
  return (
    `${familyList} only publishes targets within ${String(reading.discoveryRadius)} tiles of you (${reading.discoveryExtent}), ` +
    `so your filter ${reading.region} silently skipped every tile outside that radius. ${rectangle}`
  );
}

const TILE_SOWN_TWICE_PREFIX = "plan_script_tile_sown_twice:";
const ROWS_FOR_TILE_PATTERN = /:rows_for_tile=(\d+)/u;

/**
 * Explains WHY `plan_script_tile_sown_twice` fired on a partial or refused batch.
 *
 * <p>
 * When `rows_for_tile >= 2`, `DiscoverSeedTargets` emitted one row per held seed stack, so iterating `seedTargets`
 * without filtering `qualifiedItemId` or deduplicating `(x,y)` submits two `plant_seed` calls for the same tile.
 * </p>
 */
export function describeTileSownTwiceHint(
  source:
    | string
    | Readonly<{ reasonCode?: string; rejected?: readonly Readonly<{ reasonCode?: string }>[] }>
    | undefined,
): string | null {
  const reasonCode =
    typeof source === "string" || source === undefined
      ? source
      : [source.reasonCode, ...(source.rejected ?? []).map((entry) => entry.reasonCode)].find(
          (code) => typeof code === "string" && code.startsWith(TILE_SOWN_TWICE_PREFIX),
        );
  if (reasonCode === undefined || !reasonCode.startsWith(TILE_SOWN_TWICE_PREFIX)) return null;
  const match = ROWS_FOR_TILE_PATTERN.exec(reasonCode);
  const rowsForTile = match === null ? null : Number(match[1]);
  if (rowsForTile !== null && Number.isSafeInteger(rowsForTile) && rowsForTile >= 2) {
    return (
      `\`snapshot.seedTargets\` emits one row per held seed stack (this batch hit \`rows_for_tile=${String(rowsForTile)}\` on the same tile). ` +
      "Filter `seedTargets` by `s.qualifiedItemId === '<id>'`, deduplicate by `(x,y)`, " +
      "or iterate `snapshot.observed` tiles (`t.hoed && !t.crop`)."
    );
  }
  return (
    `The same tile received a second \`plant_seed\` call (\`${reasonCode}\`); ` +
    "each tile only takes one crop—deduplicate by `(x,y)` in your script."
  );
}

/** Explains why `t.targetId` guards on `snapshot.observed` / `snapshot.observedOnThisMap` silently skip clearing steps. */
export function describeObservedTargetIdHint(observedTargetIdReads: number | undefined): string | null {
  if (observedTargetIdReads === undefined || observedTargetIdReads <= 0) return null;
  return (
    `\`snapshot.observed\` / \`snapshot.observedOnThisMap\` rows carry no \`targetId\` (this script read missing \`t.targetId\` on ${String(observedTargetIdReads)} tile(s), getting \`undefined\`). ` +
    "Remove `t.targetId` checks and omit `expectedTargetId` when iterating `observed`; clearing, tilling, and planting actions resolve targets by `(x,y)` at execution."
  );
}

/** Joins independent plan hints without letting one overwrite another. */
export function joinPlanHints(...parts: readonly (string | null | undefined)[]): string | null {
  const nonEmpty = parts.filter((part): part is string => typeof part === "string" && part.length > 0);
  return nonEmpty.length === 0 ? null : nonEmpty.join(" ");
}
