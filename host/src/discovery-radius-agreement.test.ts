// source-invariant: the discovery window is declared once, in the Mod (`ExecutionManager.TargetDiscoveryRadius`), and
//   published with every observation as `discoveryRadius`; the Host reads that number and owns no copy of it.
// source-expiry: delete this file when the wire's `discoveryRadius` is generated from one contract both sides emit (the
//   schema's own number into the Mod and the Host), instead of the Mod declaring it and the snapshot carrying it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import test from "node:test";

import { SNAPSHOT_KEYS } from "./extensions/stardew/bridge/protocol.js";
import { TILE_COORDINATE_MAXIMUM } from "./extensions/stardew/bridge/protocol-target-facts.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CONTROLLER = resolve(hostRoot, "../integrations/stardew/farmhandexecutioncontroller.cs");
const MODELS = resolve(hostRoot, "../integrations/stardew/src/Core/Models/BridgeProtocolModels.cs");
const TILE_AREA_QUERY = resolve(hostRoot, "../integrations/stardew/TileAreaQuery.cs");
const SCHEMA = resolve(hostRoot, "../protocol/bridge-v1.schema.json");
const PROTOCOL = resolve(hostRoot, "src/extensions/stardew/bridge/protocol.ts");
const SNAPSHOT_TYPE = resolve(hostRoot, "src/bridge-protocol/observation-snapshot.ts");
const VOCABULARY = resolve(hostRoot, "src/game-world-vocabulary.ts");

/**
 * One integer constant, read out of the file that declares it.
 *
 * The Mod's are `internal const int <name> = N;`. The number is read from the SOURCE because the Mod is not a module this
 * side can import; the question this gate answers is whether the number the Host reads is still the number the Mod
 * enforces, and only the two declarations can answer it.
 */
function declaredModInteger(path: string, name: string): number {
  const match = new RegExp(`\\binternal const int ${name} = (\\d+);`, "u").exec(readFileSync(path, "utf8"));
  assert.ok(match !== null, `${name} is declared in ${path} as 'internal const int ${name} = N;'`);
  return Number(match[1]);
}

/**
 * Every `new BridgeSnapshot(...)` in the controller, as the argument text it passes.
 *
 * Balanced parentheses rather than a lazy regex: the arguments themselves carry calls with parentheses, and a lazy match
 * would end at the first `)` inside one of them and then read a site's arguments as truncated - which is the false green a
 * "is the expression there?" check must not have.
 */
function snapshotConstructionSites(source: string): readonly string[] {
  const marker = "new BridgeSnapshot(";
  const sites: string[] = [];
  for (let at = source.indexOf(marker); at >= 0; at = source.indexOf(marker, at + marker.length)) {
    let depth = 0;
    let end = at + marker.length - 1;
    for (; end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      else if (source[end] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    sites.push(source.slice(at, end + 1));
  }
  return Object.freeze(sites);
}

/** One declared property of the wire's snapshot object, by name. */
function snapshotProperty(name: string): unknown {
  const schema = JSON.parse(readFileSync(SCHEMA, "utf8")) as {
    $defs: { snapshot: { properties?: Record<string, unknown>; required?: readonly string[] } };
  };
  return schema.$defs.snapshot.properties?.[name];
}

function snapshotRequires(name: string): boolean {
  const schema = JSON.parse(readFileSync(SCHEMA, "utf8")) as {
    $defs: { snapshot: { required?: readonly string[] } };
  };
  return (schema.$defs.snapshot.required ?? []).includes(name);
}

/**
 * THE WINDOW EVERY PUBLISHED FAMILY IS CUT TO, and the one number the Host used to hold a copy of.
 *
 * `<world-state>` and `stardew_look_up` both have to answer "was this tile looked at": a tile inside the window that
 * carries no row was READ and holds nothing, one outside it was never looked at. The Host answered that from
 * `TARGET_DISCOVERY_RADIUS_TILES = 6`, tied to nothing, while the Mod enforced its own 6 - and `paired-verify-48` answered
 * "60 tiles measured, empty" about a strip that held weeds, a twig and a tree. The number is now the producer's: the
 * observation says how far it looked.
 */
test("the Mod declares its discovery window once, and every snapshot it builds publishes that same expression", () => {
  const radius = declaredModInteger(CONTROLLER, "TargetDiscoveryRadius");
  assert.ok(radius > 0, `TargetDiscoveryRadius is a window, not a placeholder: ${String(radius)}`);
  assert.match(
    readFileSync(MODELS, "utf8"),
    /int DiscoveryRadius,/u,
    "the Mod's record declares DiscoveryRadius as a REQUIRED parameter (no `= value`): an observation is the only thing " +
      "that knows its window, so the wire may not carry a default for it",
  );
  // AND DISCOVERY ITSELF USES IT: the soil family declares its radius as this constant, so the published number cannot be
  // a second policy beside the one the rows were cut to.
  assert.match(
    readFileSync(CONTROLLER, "utf8"),
    /internal const int SoilTileDiscoveryRadius = TargetDiscoveryRadius;/u,
    "the family radii are that constant, not a second number beside it",
  );
  const sites = snapshotConstructionSites(readFileSync(CONTROLLER, "utf8"));
  assert.ok(
    sites.length >= 2,
    `blocked: the controller builds ${String(sites.length)} snapshot(s); this gate reads them all`,
  );
  sites.forEach((site, index) => {
    assert.match(
      site,
      /DiscoveryRadius: TargetDiscoveryRadius,/u,
      `snapshot construction site ${String(index + 1)} does not publish TargetDiscoveryRadius: a typed-in number there is a ` +
        "window the Host would read as the Mod's",
    );
  });
});

/**
 * AND THE WIRE REQUIRES IT. A snapshot without the number cannot be answered: the reader would have to assume a window, and
 * assuming the wrong one turns "never read" into "measured empty". So the field is required rather than defaulted - an older
 * Mod that omits it is a frame this Host does not support, refused at admission instead of answered from a guess.
 */
test("the wire requires the window and bounds it by the coordinate limit the map shares", () => {
  assert.ok(snapshotRequires("discoveryRadius"), "bridge-v1.schema.json's snapshot must REQUIRE discoveryRadius");
  assert.deepEqual(
    snapshotProperty("discoveryRadius"),
    { type: "integer", minimum: 0, maximum: TILE_COORDINATE_MAXIMUM },
    `the wire's discoveryRadius is a non-negative integer within the map's own coordinate limit (${String(TILE_COORDINATE_MAXIMUM)})`,
  );
  // THE WIRE'S MAXIMUM IS THE MOD'S OWN COORDINATE BOUND: a window wider than the coordinates a tile can have is a number
  // no observation can publish, and the Host's `TILE_COORDINATE_MAXIMUM` is the copy it validates against.
  assert.equal(
    declaredModInteger(TILE_AREA_QUERY, "CoordinateLimit"),
    TILE_COORDINATE_MAXIMUM,
    "the Host's coordinate limit and the Mod's are one number, and the wire's discoveryRadius maximum is read off it",
  );
});

/** The production modules that read the published window: the vocabulary table and its label data. */
const READING_SOURCES: ReadonlySet<string> = new Set(["src/game-world-vocabulary.ts"]);

/** The reading the Host has to be able to do: the number, on the type, admitted by the validator. */
test("the Host's snapshot type carries the window, and its validator refuses a frame that does not say it", () => {
  const protocol = readFileSync(PROTOCOL, "utf8");
  const snapshotType = readFileSync(SNAPSHOT_TYPE, "utf8");
  assert.match(
    snapshotType,
    /discoveryRadius: number;/u,
    "Snapshot.discoveryRadius is REQUIRED on the Host's type: an optional member would make every consumer invent a window",
  );
  assert.ok(
    (SNAPSHOT_KEYS as readonly string[]).includes("discoveryRadius"),
    `the validator's whitelist is SNAPSHOT_KEYS, so a field missing there is refused as an unknown key: ${SNAPSHOT_KEYS.join(", ")}`,
  );
  assert.match(
    protocol,
    /isNonNegativeSafeInteger\(value\.discoveryRadius\)/u,
    "the decision path must refuse a snapshot whose window is absent or not a count",
  );
  assert.match(
    protocol,
    /value\.discoveryRadius <= TILE_COORDINATE_MAXIMUM/u,
    "and bound it by the same coordinate limit the wire's maximum states, rather than a literal beside it",
  );
});

/**
 * NO COPY OF THE NUMBER, ANYWHERE THE WINDOW IS READ. The Host reads `snapshot.discoveryRadius`; a constant of its own
 * would be a second authority that agrees the day it is written and drifts the first time the Mod's window moves - and
 * both failures it can cause are wrong in the direction that matters ("measured empty" for a tile nobody read, "unread"
 * for one that was).
 *
 * <p>
 * The population is deliberately the READING layer: `game-world-vocabulary.ts` and the label tables beside it.
 * `PLAN_SNAPSHOT_DISCOVERY_RADIUS` (`body-program-script.ts`) is a second Host copy of the same Mod number and is NOT in
 * this unit's scope - it decides how the compiler splits a plan's silence, not how an observation is read, and
 * `body-program-script.test.ts` already holds it to the Mod's declaration. Naming it here is the record that the copy
 * exists rather than a claim that there is none.
 * </p>
 */
test("no Host source that reads the window declares a radius of its own", () => {
  const copies: string[] = [];
  const patterns: readonly (readonly [string, RegExp])[] = [
    [
      "a named copy of the window",
      /\b(?:TARGET_DISCOVERY_RADIUS_TILES|MAX_NEARBY_VILLAGER_TILES|FAMILY_LOCAL_RADIUS)\b/u,
    ],
    ["a table entry's radius", /\bradius:\s*\d/u],
    ["a window constant", /const\s+[A-Z][A-Z0-9_]*DISCOVERY_RADIUS[A-Z0-9_]*\s*(?::[^=\n]+)?=\s*\d/u],
  ];
  for (const path of READING_SOURCES) {
    const text = readFileSync(resolve(hostRoot, path), "utf8");
    for (const [what, pattern] of patterns) if (pattern.test(text)) copies.push(`${path}: ${what}`);
  }
  assert.deepEqual(
    copies,
    [],
    `the discovery window is the Mod's and travels in the snapshot; a copy in the reading layer is the drift this gate is ` +
      `about (examined ${String(READING_SOURCES.size)} source(s))`,
  );
});

/**
 * ONE PREDICATE, TWO READERS. The Chebyshev test was spelled twice - once for the villager split, once for the selection
 * answer - which is how one copy learns a new window and the other keeps the old one. The arithmetic exists once
 * (`discoveryDistance`) and the window test derives from it.
 */
test("the window is one predicate: the Chebyshev arithmetic appears once and both readers call it", () => {
  const vocabulary = readFileSync(VOCABULARY, "utf8");
  const arithmetic = [...vocabulary.matchAll(/Math\.max\(\s*Math\.abs\(/gu)];
  assert.equal(
    arithmetic.length,
    1,
    `game-world-vocabulary.ts spells the Chebyshev arithmetic ${String(arithmetic.length)} time(s); a second spelling is a ` +
      "second answer to 'was this tile inside the window'",
  );
  const readers = [...vocabulary.matchAll(/withinDiscoveryWindow\(/gu)].length - 1;
  assert.ok(
    readers >= 2,
    `blocked: ${String(readers)} reader(s) call withinDiscoveryWindow in game-world-vocabulary.ts; the villager split and the ` +
      "selection answer are the two this gate is about",
  );
});
