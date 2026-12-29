import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";

import type { StardewBridgeConnection } from "./game-connection.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import { SPATIAL_QUERY_SHAPES, type SpatialQueryShape } from "./game-world-vocabulary.js";
import {
  newEnvelope,
  type Scope,
  type Snapshot,
  type TileAreaQuery,
  type TileAreaRequest,
  type TileAreaResult,
  validateBridgeMessage,
} from "./extensions/stardew/bridge/protocol.js";

/**
 * One RECTANGLE of the live world, through `stardew_observe` - the tool that absorbed the rectangle query.
 *
 * <p>
 * Measured round42, live: a 3-wide x 20-long strip was asked for, the observation's soil family is a square window
 * around the actor with a cap, and the run produced a 7x8 blob at 55% density over 21 two-or-three-node scripts while
 * the companion re-observed every three or four tiles. The missing channel was the whole finding: nothing she could ask
 * answered "what is at (44..46, 12..31)".
 * </p>
 * <p>
 * What this file pins is the FRAME and the ANSWER CONTRACT of that channel, now that the tool which used to own it is
 * gone: a selection naming a rectangle forwards exactly that rectangle, the Mod's answer reaches the model verbatim in
 * its own facts (including its own refusals - the Host does not decide the area bound), and the bytes on the wire are
 * the bytes the protocol validator and the committed schema both admit. The frame half matters because a key the Host
 * does not know rejects the WHOLE envelope, which this repo has paid for three times.
 * </p>
 * <p>
 * THE CAPABILITIES the deleted tool promised are not asserted here: they belong to
 * `tool-capability-lost-in-a-merge.test.ts`, which reads its population from the wire and from the Mod instead of from
 * this file's memory.
 * </p>
 */

const scope: Scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
};

const snapshot: Snapshot = {
  revision: 412,
  location: "Farm",
  tile: { x: 47, y: 15 },
  discoveryRadius: 6,
  stamina: 270,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: [],
  presentationLocale: "en-US",
  exhausted: false,
  timeOfDay: 620,
  dayOfMonth: 3,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
};

/** The answer the Mod sends for a 3x20 strip: sixty rows, every one a fact read from the live world. */
function answered(x: number, y: number, w: number, h: number): TileAreaResult {
  const rows = [];
  for (let tileY = y; tileY < y + h; tileY += 1)
    for (let tileX = x; tileX < x + w; tileX += 1) {
      const tree = tileY % 7 === 0;
      rows.push({
        x: tileX,
        y: tileY,
        tillable: !tree,
        occupant: tree ? "tree" : "none",
        occupantKind: tree ? "tree" : "none",
        hoed: false,
        watered: false,
        crop: false,
        passable: !tree,
        surface: tree ? "grass" : "soil",
        // A TREELESS TILE PUBLISHES NULL, not false: the five tree facts are the tree's own state, and "no tree here"
        // is a different fact from "a tree without moss".
        treeSpecies: tree ? "Oak" : null,
        treeGrowthStage: tree ? 5 : null,
        treeMoss: tree ? tileX % 2 === 0 : null,
        treeStump: tree ? false : null,
        treeTapped: tree ? false : null,
        toolBlock: null,
        detail: null,
        observedAtRevision: snapshot.revision,
      });
    }
  return {
    status: "answered",
    detail: null,
    x,
    y,
    w,
    h,
    location: "Farm",
    revision: snapshot.revision,
    areaLimit: 40000,
    rows,
    omitted: 0,
  };
}

/** The Mod's own refusal for a rectangle over its area bound. */
function overTheArea(x: number, y: number, w: number, h: number): TileAreaResult {
  return {
    status: "area_too_large",
    detail: `inspect_tiles_area_too_large:40000:${String(w)}x${String(h)}`,
    x,
    y,
    w,
    h,
    location: null,
    revision: snapshot.revision,
    areaLimit: 40000,
    rows: null,
    omitted: 0,
  };
}

/**
 * ONE ANSWER AS THE WIRE CARRIES IT: a grid instead of rows, and the page that says which slice it is.
 *
 * A hand-written projection of the Mod's encoder, used ONLY by the frame tests here. The encoder itself is the C#'s, and
 * `tile-area-wire-conformance.test.ts` drives that real binary through this Host's real validator and decoder; these
 * fixtures exist to ask a different question - whether the VALIDATOR's own shape rules hold (a dropped cell, a box that
 * disagrees with its page) - and a unit test cannot ask the Mod's-bytes question without a game.
 */
function wire(answer: TileAreaResult): Record<string, unknown> {
  const rows = answer.rows ?? [];
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const legend: Record<string, unknown>[] = [];
  const index = new Map<string, number>();
  const details: { index: number; text: string }[] = [];
  let cells = "";
  rows.forEach((row, at) => {
    const { x: _x, y: _y, detail, observedAtRevision: _revision, toolBlock, ...rest } = row;
    const cell = { ...rest, toolBlock: toolBlock ?? null };
    const key = JSON.stringify(cell);
    let slot = index.get(key);
    if (slot === undefined) {
      slot = legend.length;
      index.set(key, slot);
      legend.push(cell);
    }
    if (slot >= alphabet.length) throw new Error(`tile_area_wire_fixture_legend_too_wide:${String(legend.length)}`);
    cells += alphabet[slot];
    if (detail !== null) details.push({ index: at, text: detail });
  });
  return {
    status: answer.status,
    detail: answer.detail,
    x: answer.x,
    y: answer.y,
    w: answer.w,
    h: answer.h,
    location: answer.location,
    revision: answer.revision,
    areaLimit: answer.areaLimit,
    omitted: answer.omitted,
    page: { start: 0, total: answer.status === "answered" ? rows.length : 0, hasMore: false, cursor: null },
    grid:
      answer.status === "answered"
        ? {
            cellWidth: 1,
            cells,
            legend,
            details,
            points:
              answer.detail?.startsWith("inspect_tiles_points:") === true
                ? rows.map((row) => ({ x: row.x, y: row.y }))
                : null,
          }
        : null,
  };
}

function integration(
  tileArea?: (request: TileAreaQuery) => Promise<TileAreaResult>,
  observed: Snapshot = snapshot,
): StardewBridgeConnection {
  const connection: StardewBridgeConnection = {
    scope,
    module: {} as StardewBridgeConnection["module"],
    state: {
      connected: true,
      sessionId: "session_01",
      capabilities: [],
      catalogRegistrations: [],
      catalogRevision: 1,
      enabledActionIds: [],
      snapshot: observed,
      latestReceipt: null,
      latestReasonCode: null,
    },
    ...(tileArea === undefined ? {} : { tileArea }),
  };
  return connection;
}

/** A tile reader that answers RECTANGLES and POINTS only: a page token is the Mod's own and never reaches this stub. */
function rectanglesOnly(
  answer: (request: TileAreaRequest) => TileAreaResult,
): (request: TileAreaQuery) => Promise<TileAreaResult> {
  return async (request) => {
    if ("tiles" in request) throw new Error(`unexpected_tile_points_request:${JSON.stringify(request)}`);
    if ("cursor" in request) throw new Error(`unexpected_tile_cursor_request:${JSON.stringify(request)}`);
    return answer(request);
  };
}

/** The strip as a selection: `x` and `y` together are the rectangle, and nothing else is a shape. */
const strip = (x: number, y: number, w: number, h: number) => ({
  select: [{ x: { from: x, to: x + w - 1 }, y: { from: y, to: y + h - 1 } }],
});

async function ask(connection: StardewBridgeConnection, params: unknown) {
  const tool = createStardewObservationTools(connection).find((candidate) => candidate.name === "stardew_observe");
  assert.ok(tool, "the rectangle is a question stardew_observe answers; it is the observation class's one tool for it");
  const result = await tool.execute("observe_01", params as never, new AbortController().signal, () => {}, {} as never);
  const content = result.content[0];
  assert.ok(content !== undefined && content.type === "text", "the answer is one text block, like every observation");
  return { text: content.text, details: result.details as unknown as Record<string, unknown> };
}

test("the rectangle is forwarded exactly as asked, and the Mod's rows reach the model", async () => {
  const asked: TileAreaRequest[] = [];
  const connection = integration(
    rectanglesOnly((request) => {
      asked.push(request);
      return answered(request.x, request.y, request.w, request.h);
    }),
  );

  const { text, details } = await ask(connection, strip(44, 12, 3, 20));

  assert.deepEqual(asked, [{ x: 44, y: 12, w: 3, h: 20 }], "the four numbers are the whole request");
  const selection = (details as unknown as { selection: { rowType: string; revision?: number } }).selection;
  assert.equal(selection.rowType, "tile", "a rectangle answers in the tile row type");
  assert.equal(asked.length, 1, "one round trip, which is the whole point of asking for a rectangle");
  // Sixty tiles, of which the ones with a tree are the ones the strip's own rows report.
  assert.match(text, /3×20 = 60 格/u, `the answer states the shape it read: ${text}`);
  assert.match(text, /格子：/u, "and how many tiles hold something");
  assert.match(text, /revision 412/u, "the answer names the snapshot it describes");
});

/** The Mod's own refusal for a rectangle whose corner stands outside the map. */
function offTheMap(x: number, y: number, w: number, h: number): TileAreaResult {
  return {
    status: "off_map",
    detail: `inspect_tiles_off_map:${String(x + w)},${String(y)}:map=0..159,0..119`,
    x,
    y,
    w,
    h,
    location: null,
    revision: snapshot.revision,
    areaLimit: 40000,
    rows: null,
    omitted: 0,
  };
}

test("an off-map rectangle tells her where the map ends, in the Mod's own words", async () => {
  const connection = integration(rectanglesOnly((request) => offTheMap(request.x, request.y, request.w, request.h)));

  const { text } = await ask(connection, strip(200, 0, 8, 24));

  // THE MAP'S OWN EXTENT, as the Mod already reported it in `detail` (`...:map=0..159,0..119`). Without it the refusal says
  // "pick a rectangle that lands on this map" and leaves her to guess where that is - and the editor asked wider than the
  // map, not larger than the area bound (MEASURED `multiplayer-loop-86c8e618`:
  // `observation_rectangle_refused:off_map:192:40000`).
  assert.match(text, /0\.\.159/u, `the map's own extent reaches her: ${text}`);
  assert.match(text, /0\.\.119/u, `both sides of it: ${text}`);
  assert.match(text, /208,0/u, `and the corner that stood outside is named: ${text}`);
  assert.match(text, /收回/u, `the remedy is to bring the rectangle inside: ${text}`);
});

test("an over-area answer is the MOD's refusal, delivered with the limit and the size that was asked for", async () => {
  const asked: TileAreaRequest[] = [];
  const connection = integration(
    rectanglesOnly((request) => {
      asked.push(request);
      return overTheArea(request.x, request.y, request.w, request.h);
    }),
  );

  const { text, details } = await ask(connection, strip(0, 0, 33, 32));

  assert.equal(asked.length, 1, "the bound is the Mod's to enforce; the Host must not pre-empt it with a schema error");
  assert.match(text, /33×32/u, `the refusal names the size that was asked for: ${text}`);
  assert.match(text, /40000 格/u, `and the limit it broke: ${text}`);
  assert.equal((details as unknown as { selection: unknown }).selection, null, "a refusal publishes no rows");
});

test("a session with no rectangle reader says so instead of answering an empty rectangle", async () => {
  const { text, details } = await ask(integration(), strip(44, 12, 3, 20));
  assert.match(text, /^tile_area_query_unavailable/u, text);
  assert.equal((details as unknown as { reasonCode: string }).reasonCode, "tile_area_query_unavailable");
});

test("a rectangle is still a READ: no argument and no selection is exactly the whole world", async () => {
  const connection = integration(rectanglesOnly((request) => answered(request.x, request.y, request.w, request.h)));
  const plain = await ask(connection, {});
  assert.equal(plain.text.includes("矩形（"), false, "the plain observation is not a rectangle read");
  assert.equal((plain.details as unknown as { selection: unknown }).selection, null);
});

test("the frames both sides send are the frames the protocol validator and the committed schema admit", async () => {
  const validate = await schemaValidator();
  const now = Date.now();

  const request = newEnvelope("tile_area_request", scope, { x: 44, y: 12, w: 3, h: 20 }, "corr_01", now);
  assert.equal(validateBridgeMessage(request, scope, now), null);
  assert.equal(validate(request), true, JSON.stringify(validate.errors));

  const result = newEnvelope("tile_area_result", scope, wire(answered(44, 12, 3, 20)) as never, "corr_01", now);
  assert.equal(validateBridgeMessage(result, scope, now), null);
  assert.equal(validate(result), true, JSON.stringify(validate.errors));

  const refusal = newEnvelope("tile_area_result", scope, wire(overTheArea(0, 0, 41_000, 1)) as never, "corr_01", now);
  assert.equal(validateBridgeMessage(refusal, scope, now), null);
  assert.equal(validate(refusal), true, JSON.stringify(validate.errors));

  // An empty side and an unknown key are both refused before the Mod reads anything.
  for (const payload of [
    { x: 0, y: 0, w: 0, h: 5 },
    { x: 0, y: 0, w: 3, h: 5, radius: 4 },
  ])
    assert.equal(
      validateBridgeMessage(newEnvelope("tile_area_request", scope, payload, "corr_01", now), scope, now),
      "invalid_tile_area_request",
    );
});

test("a page whose cells do not cover its own question is refused by the Host validator", () => {
  const now = Date.now();
  const full = wire(answered(44, 12, 3, 20));
  const grid = full.grid as { cellWidth: number; cells: string };
  const truncated = {
    ...full,
    grid: { ...grid, cells: grid.cells.slice(0, 59) },
    page: { ...(full.page as object), total: 60 },
  };

  assert.equal(
    validateBridgeMessage(newEnvelope("tile_area_result", scope, truncated as never, "corr_01", now), scope, now),
    null,
    "A PAGE IS A SLICE, and a page of 59 cells of a 60-tile question is a legitimate first page",
  );
  const overrun = { ...full, grid: { ...grid, cells: `${grid.cells}X` } };
  assert.equal(
    validateBridgeMessage(newEnvelope("tile_area_result", scope, overrun as never, "corr_01", now), scope, now),
    "invalid_tile_area_result",
    "but a page whose box is 60 tiles and whose cells are 61 is refused: `page.start + cells` may not pass `page.total`",
  );
  const pastTheEnd = { ...full, page: { start: 60, total: 60, hasMore: false, cursor: null } };
  assert.equal(
    validateBridgeMessage(newEnvelope("tile_area_result", scope, pastTheEnd as never, "corr_01", now), scope, now),
    "invalid_tile_area_result",
    "and a page that starts where the question ends has nothing left to name",
  );
});

/** The far point the dispatch gate names: 23 tiles east and 25 south of the actor at (47,15). */
const FAR = Object.freeze({ x: 70, y: 40 });

/**
 * The Mod's own answer to a POINT list, in the shape `TileAreaQuery.AnswerTiles` writes it.
 *
 * `w` is the number of points, `h` is 1, `x`/`y` are the first point, and `detail` says which form the answer is - so
 * its `3x1` box can never be read as a three-tile strip. The far point is a mature tree, because that is the fact the
 * snapshot could not have held: it stands twenty-five tiles outside the published radius.
 */
function pointsAnswered(points: readonly Readonly<{ x: number; y: number }>[]): TileAreaResult {
  const first = points[0] ?? { x: 0, y: 0 };
  return {
    status: "answered",
    detail: `inspect_tiles_points:${String(points.length)}`,
    x: first.x,
    y: first.y,
    w: points.length,
    h: 1,
    location: "Farm",
    revision: snapshot.revision,
    areaLimit: 40000,
    rows: points.map((point) => {
      const tree = point.x === FAR.x && point.y === FAR.y;
      return {
        x: point.x,
        y: point.y,
        tillable: !tree,
        occupant: tree ? "tree" : "none",
        occupantKind: tree ? "tree" : "none",
        hoed: false,
        watered: false,
        crop: false,
        passable: !tree,
        surface: tree ? "grass" : "soil",
        treeSpecies: tree ? "Oak" : null,
        treeGrowthStage: tree ? 5 : null,
        treeMoss: tree ? true : null,
        treeStump: tree ? false : null,
        treeTapped: tree ? false : null,
        toolBlock: null,
        detail: null,
        observedAtRevision: snapshot.revision,
      };
    }),
    omitted: 0,
  };
}

/**
 * GATE `tile_area_shape_dispatch`: every spatial question `stardew_observe` accepts, and the channel that answers it.
 *
 * <p>
 * Measured 2026-12-05 (`cadc09cb`, line 24): `stardew_observe({ tiles: [...] })` with no `kinds` named two tree
 * coordinates and was told `未覆盖` about both, because the enumeration was filtered out of the six-tile published
 * snapshot instead of read from the map that already held the trees. The defect is the DISPATCH, not the tile, so the
 * population here is every shape a spatial question comes in - `SPATIAL_QUERY_SHAPES`, the dispatcher's own
 * declaration, so a shape cannot be added without a case for it - and what each case asserts is WHERE its answer came
 * from: the request the session's tile reader received, or the absence of one.
 * </p>
 */
test("tile_area_shape_dispatch: the channel follows the shape, and a named point is read wherever it stands", async (t) => {
  // THE CONTROL THE POINT CASE RESTS ON. The published world holds one weed beside the actor and nothing at `FAR`, so a
  // snapshot answer to that coordinate could only have been 未覆盖 - which is exactly what the model was told before
  // this dispatch existed.
  const published: Snapshot = {
    ...snapshot,
    weedTargets: [{ targetId: "weed_60_18", location: "Farm", x: 60, y: 18, health: 1 }],
  };
  const farDistance = Math.max(Math.abs(FAR.x - snapshot.tile.x), Math.abs(FAR.y - snapshot.tile.y));
  assert.ok(
    farDistance > 20 && farDistance > snapshot.discoveryRadius,
    `the gate's far point lies outside the published radius: ${String(farDistance)} tiles from the actor`,
  );

  const shapes: Record<
    SpatialQueryShape,
    Readonly<{
      params: unknown;
      from: "live" | "published";
      check: (
        asked: readonly TileAreaQuery[],
        answer: Readonly<{ text: string; details: Record<string, unknown> }>,
      ) => void;
    }>
  > = {
    rectangle: {
      params: strip(44, 12, 3, 2),
      from: "live",
      check: (asked, answer) => {
        assert.deepEqual(asked, [{ x: 44, y: 12, w: 3, h: 2 }], "a rectangle is one live read of exactly its own box");
        assert.match(answer.text, /3×2 = 6 格/u, `the answer states what it read: ${answer.text}`);
      },
    },
    points: {
      params: {
        tiles: [
          [60, 18],
          [FAR.x, FAR.y],
        ],
      },
      from: "live",
      check: (asked, answer) => {
        assert.deepEqual(
          asked,
          [
            {
              tiles: [
                { x: 60, y: 18 },
                { x: FAR.x, y: FAR.y },
              ],
            },
          ],
          "a point list is one live read of the points the model named, and of no box around them",
        );
        const selection = answer.details.selection as {
          tiles?: { named?: number; unreadable?: number; withRows?: number; empty?: number };
        } | null;
        assert.equal(selection?.tiles?.named, 2);
        assert.equal(selection?.tiles?.withRows, 1, "the tree at the far point was read");
        assert.equal(selection?.tiles?.empty, 1, "and the bare tile came back MEASURED EMPTY, not unreadable");
        assert.equal(selection?.tiles?.unreadable, 0, "a named tile is not 未覆盖 once the map has answered it");
        assert.equal(answer.text.includes("未覆盖"), false, answer.text);
        assert.match(answer.text, /\(70,40\)/u, `the far tile's own facts are in the answer: ${answer.text}`);
      },
    },
    rows: {
      params: { tiles: [[60, 18]], select: [{ kinds: ["weedTargets"] }] },
      from: "published",
      check: (asked, answer) => {
        assert.deepEqual(asked, [], "an explicit kinds filter is answered from the rows the observation published");
        const selection = answer.details.selection as { rowType?: string } | null;
        assert.equal(selection?.rowType, "family", "and the answer says which reading produced it");
        assert.match(answer.text, /杂草 1/u, `the published row is what answered: ${answer.text}`);
      },
    },
  };

  let examined = 0;
  const sources = { live: 0, published: 0 };
  for (const shape of SPATIAL_QUERY_SHAPES) {
    const asked: TileAreaQuery[] = [];
    const connection = integration(async (request) => {
      asked.push(request);
      if ("cursor" in request) throw new Error(`unexpected_tile_cursor_request:${JSON.stringify(request)}`);
      return "tiles" in request ? pointsAnswered(request.tiles) : answered(request.x, request.y, request.w, request.h);
    }, published);
    const answer = await ask(connection, shapes[shape].params);
    shapes[shape].check(asked, answer);
    const live = asked.length > 0;
    assert.equal(
      live,
      shapes[shape].from === "live",
      `${shape}: a ${shapes[shape].from} answer must come from the ${shapes[shape].from === "live" ? "live" : "published"} channel`,
    );
    sources[live ? "live" : "published"] += 1;
    examined += 1;
  }

  t.diagnostic(
    `examined ${String(examined)} shapes · live reads ${String(sources.live)} · published rows ${String(
      sources.published,
    )} · shapes ${SPATIAL_QUERY_SHAPES.join("/")}`,
  );
  // A zero population agrees with itself: the dispatcher must declare the shapes this gate measured.
  assert.equal(examined, SPATIAL_QUERY_SHAPES.length);
  assert.ok(examined >= 3, `blocked: read only ${String(examined)} spatial shapes`);
});

test("the Mod's point answer is admitted by the Host validator, and one whose count disagrees with its box is not", () => {
  // THE OTHER HALF OF THE SAME WIRE. A Host that did not know `detail: inspect_tiles_points:<n>` on an ANSWERED answer
  // would refuse a legitimate answer as `invalid_tile_area_result` and close the bridge - the failure this vocabulary
  // cost once already, when `answer_too_large` was the word it did not know.
  const now = Date.now();
  const answer = wire(
    pointsAnswered([
      { x: 44, y: 12 },
      { x: FAR.x, y: FAR.y },
    ]),
  );
  assert.equal(
    validateBridgeMessage(newEnvelope("tile_area_result", scope, answer as never, "corr_01", now), scope, now),
    null,
    "an answered point list is a legitimate answer: the point form is named in `detail` and carries its coordinates",
  );
  const miscounted = { ...answer, detail: "inspect_tiles_points:3" };
  assert.equal(
    validateBridgeMessage(newEnvelope("tile_area_result", scope, miscounted as never, "corr_01", now), scope, now),
    "invalid_tile_area_result",
    "the count in `detail` IS `w`: an answer that states two different sizes is refused",
  );
});

async function schemaValidator() {
  const schema = JSON.parse(
    await readFile(fileURLToPath(new URL("../../protocol/bridge-v1.schema.json", import.meta.url)), "utf8"),
  ) as object;
  return new Ajv2020({ allErrors: true, strict: true }).compile(schema);
}
