/**
 * THE TILE WIRE, DRIVEN BY THE MOD'S OWN ENCODER: one black-box conformance suite over the process boundary.
 *
 * <p>
 * The compact grid is a contract between two languages, so a Host validated against a hand-written fixture would prove
 * nothing about what the Mod actually writes. This suite states a page as the two things a fixture can afford - a PALETTE
 * of distinct readings and which of them each tile is - hands that to the REAL C# encoder
 * (`stardew-wire-parity-contract --encode-tile-area-page`, which goes through `BridgeTileAreaQueryResult`, the grid
 * converter and `BridgeProtocol.TrySerialize`), and then does the two things the Host does to a real frame: validate it
 * with `validateTileAreaResult` and rebuild the rows with `decodeTileAreaRows`. A field the legend dropped, a cell
 * character the two sides spell differently, or a page start the decoder ignored each fails here by name.
 * </p>
 *
 * <p>
 * WHY A PALETTE. 4,800 fat rows cannot cross a 128 KiB process boundary - that is the very cost this wire removed - so the
 * fixture names the handful of readings a page repeats and one character per tile saying which. The encoder under test
 * still receives the same `BridgeTileAreaRow`s it always did, from the contract program's own `BridgeTileAreaRow`
 * construction, so nothing about the compaction is bypassed; only the fixture is compact.
 * </p>
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import test, { before } from "node:test";

import {
  type TileAreaCell,
  type TileAreaPageResult,
  type TileAreaRow,
  decodeTileAreaRows,
  validateTileAreaResult,
} from "./protocol-observe-navigation.js";

const repositoryRoot = resolve(fileURLToPath(new URL("../../../../../", import.meta.url)));
const contractProject = resolve(
  repositoryRoot,
  "integrations/stardew/tests/stardew-wire-parity-contract/stardew-wire-parity-contract.csproj",
);
const contractAssembly = resolve(
  repositoryRoot,
  "integrations/stardew/tests/stardew-wire-parity-contract/bin/Debug/net6.0/GameBuddy.Stardew.WireParityContract.dll",
);

/** One tile as the fixture states it: a cell's facts, its position and the detail addressed to it. */
type FixtureTile = TileAreaCell & Readonly<{ x: number; y: number; detail: string | null }>;

type PageSpec = Readonly<{
  x: number;
  y: number;
  w: number;
  h: number;
  location: string;
  revision: number;
  areaLimit: number;
  start: number;
  total: number;
  hasMore: boolean;
  cursor: string | null;
  points: boolean;
  palette: readonly TileAreaCell[];
  cells: string;
  details: readonly Readonly<{ index: number; text: string }>[];
  pointsList: readonly Readonly<{ x: number; y: number }>[];
}>;

/** A plain tile: the reading a farm is mostly made of, with every fact stated so a dropped one is visible. */
function cell(overrides: Partial<TileAreaCell> = {}): TileAreaCell {
  return {
    tillable: true,
    occupant: "none",
    occupantKind: "none",
    hoed: false,
    watered: false,
    crop: false,
    passable: true,
    surface: "soil",
    treeSpecies: null,
    treeGrowthStage: null,
    treeMoss: null,
    treeStump: null,
    treeTapped: null,
    toolBlock: null,
    ...overrides,
  };
}

const PLAIN = cell();
const MOSSY_TREE = cell({
  tillable: false,
  occupant: "tree",
  occupantKind: "tree",
  passable: false,
  surface: "grass",
  treeSpecies: "Oak",
  treeGrowthStage: 5,
  treeMoss: true,
  treeStump: false,
  treeTapped: false,
});
const BARE_TREE = cell({ ...MOSSY_TREE, treeMoss: false });
const HOED_SOIL = cell({ tillable: false, hoed: true, watered: true, crop: true });

/**
 * Build the REAL encoder once, so the suite fails on a wire disagreement rather than on a missing artifact. The suite
 * drives the Mod's result type, its converter and its frame bound; a TypeScript copy of that arithmetic would agree with
 * itself and prove nothing.
 */
before(() => {
  if (existsSync(contractAssembly)) return;
  execFileSync("dotnet", ["build", contractProject, "--nologo"], {
    cwd: repositoryRoot,
    stdio: "ignore",
    timeout: 300_000,
  });
});

/** The REAL encoder: the Mod's result type, its grid converter and its frame bound, through the contract binary. */
function encodeByTheMod(spec: PageSpec): string {
  assert.ok(existsSync(contractAssembly), `the contract assembly is built: ${contractAssembly}`);
  return execFileSync("dotnet", [contractAssembly, "--encode-tile-area-page", "-"], {
    cwd: repositoryRoot,
    input: JSON.stringify(spec),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
}

/** The Host's own path over those bytes: validate, then decode. A non-null verdict is the Mod writing what it may not. */
function accept(raw: string): readonly TileAreaRow[] {
  const page = JSON.parse(raw) as TileAreaPageResult;
  const verdict = validateTileAreaResult(page as unknown as Record<string, unknown>);
  assert.equal(verdict, null, `the Host refused the Mod's own frame: ${String(verdict)}\n${raw.slice(0, 400)}`);
  return decodeTileAreaRows(page);
}

/** One decoded row against the tile it was built from: EVERY fact, not a sample of them. */
function assertSameTile(row: TileAreaRow | undefined, expected: FixtureTile, revision: number): void {
  assert.ok(row !== undefined, `a row for (${String(expected.x)},${String(expected.y)})`);
  assert.deepEqual(
    {
      x: row.x,
      y: row.y,
      tillable: row.tillable,
      occupant: row.occupant,
      occupantKind: row.occupantKind,
      hoed: row.hoed,
      watered: row.watered,
      crop: row.crop,
      passable: row.passable,
      surface: row.surface,
      treeSpecies: row.treeSpecies,
      treeGrowthStage: row.treeGrowthStage,
      treeMoss: row.treeMoss,
      treeStump: row.treeStump,
      treeTapped: row.treeTapped,
      toolBlock: row.toolBlock ?? null,
      detail: row.detail,
    },
    { ...expected },
    `the compact grid dropped or changed a fact of (${String(expected.x)},${String(expected.y)})`,
  );
  assert.equal(row.observedAtRevision, revision, "the row carries the page's revision as ITS OWN observed revision");
}

/** One rectangle's tiles in the reading order the Mod publishes: row by row, west to east, trees every seventh row. */
function rectangle(x: number, y: number, w: number, h: number): FixtureTile[] {
  const tiles: FixtureTile[] = [];
  for (let tileY = y; tileY < y + h; tileY += 1)
    for (let tileX = x; tileX < x + w; tileX += 1)
      tiles.push({
        ...(tileY % 7 === 0 ? (tileX % 2 === 0 ? MOSSY_TREE : BARE_TREE) : PLAIN),
        x: tileX,
        y: tileY,
        detail: tileY % 7 === 0 && tileX % 5 === 0 ? "橡树 阶段5/5" : null,
      });
  return tiles;
}

function pageOf(
  tiles: readonly FixtureTile[],
  box: Readonly<{ x: number; y: number; w: number; h: number }>,
  overrides: Partial<PageSpec> = {},
): PageSpec {
  const palette: TileAreaCell[] = [];
  const slot = new Map<string, number>();
  let cells = "";
  const details: { index: number; text: string }[] = [];
  tiles.forEach((entry, at) => {
    const { x: _x, y: _y, detail, ...facts } = entry;
    const key = JSON.stringify(facts);
    let index = slot.get(key);
    if (index === undefined) {
      index = palette.length;
      slot.set(key, index);
      palette.push(facts);
    }
    assert.ok(index < 16, "a fixture palette is one hex digit per tile");
    cells += index.toString(16);
    if (detail !== null) details.push({ index: at, text: detail });
  });
  return {
    ...box,
    location: "Farm",
    revision: 412,
    areaLimit: 40_000,
    start: 0,
    total: tiles.length,
    hasMore: false,
    cursor: null,
    points: false,
    palette,
    cells,
    details,
    pointsList: [],
    ...overrides,
  };
}

test("the Mod's own encoding of a 3x20 strip is admitted by the Host and rebuilds every fact", () => {
  const tiles = rectangle(44, 12, 3, 20);
  const raw = encodeByTheMod(pageOf(tiles, { x: 44, y: 12, w: 3, h: 20 }));
  const rows = accept(raw);
  assert.equal(
    rows.length,
    tiles.length,
    "every tile the Mod was given comes back: 3 x 20 is 60, and 60 is the strip a run asks for",
  );
  rows.forEach((row, at) => assertSameTile(row, tiles[at] as FixtureTile, 412));
});

test("a 60x80 farm region is ONE frame, and the Host rebuilds all 4,800 tiles from it", () => {
  const tiles = rectangle(0, 0, 60, 80);
  const raw = encodeByTheMod(pageOf(tiles, { x: 0, y: 0, w: 60, h: 80 }));
  const bytes = Buffer.byteLength(raw, "utf8");
  // THE MEASUREMENT THAT REPLACED THE BOUND: at ~263 bytes per fat row this rectangle is ~1.26 MB, past the 128 KiB frame,
  // which is why a farm region could not be read at all. The number is printed so the commit carries a measured fact.
  process.stdout.write(`60x80 farm = ${String(tiles.length)} tiles = ${String(bytes)} bytes\n`);
  assert.ok(bytes < 128 * 1024, `a farm region must fit one message, and this one is ${String(bytes)} bytes`);
  const rows = accept(raw);
  assert.equal(rows.length, tiles.length);
  rows.forEach((row, at) => assertSameTile(row, tiles[at] as FixtureTile, 412));
});

test("a page that starts late decodes to ITS OWN tiles, so a page set reassembles into the rectangle", () => {
  const whole = rectangle(0, 0, 60, 80);
  // The second page of a paged farm read: 4,800 tiles total, starting at index 2,000. The page states the QUESTION's box
  // and its own start, so a decoder that ignored `start` would rebuild the first 40 tiles instead of these.
  const slice = whole.slice(2_000, 2_040);
  const raw = encodeByTheMod(
    pageOf(slice, { x: 0, y: 0, w: 60, h: 80 }, { start: 2_000, total: 4_800, hasMore: true, cursor: "next_page" }),
  );
  const rows = accept(raw);
  assert.equal(rows.length, slice.length);
  rows.forEach((row, at) => assertSameTile(row, slice[at] as FixtureTile, 412));
  assert.deepEqual(
    rows.map((row) => [row.x, row.y]),
    slice.map((entry) => [entry.x, entry.y]),
    "positions are the QUESTION's arithmetic from the page's start, not a rectangle of the page's own",
  );
});

test("a point page carries its coordinates, because a scatter has no arithmetic that recovers them", () => {
  const named: FixtureTile[] = [
    {
      ...cell({ tillable: false, occupant: "weed", occupantKind: "weed", passable: false }),
      x: 18,
      y: 18,
      detail: null,
    },
    { ...cell({ surface: "water", tillable: false, passable: false }), x: 17, y: 18, detail: null },
    { ...HOED_SOIL, x: 18, y: 1, detail: "草莓 可收" },
  ];
  const raw = encodeByTheMod(
    pageOf(
      named,
      { x: 18, y: 18, w: named.length, h: 1 },
      { points: true, pointsList: named.map(({ x, y }) => ({ x, y })) },
    ),
  );
  const rows = accept(raw);
  assert.equal(rows.length, named.length);
  rows.forEach((row, at) => assertSameTile(row, named[at] as FixtureTile, 412));
});
