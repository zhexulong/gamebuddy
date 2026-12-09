import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  ACTION_SURFACE_PATH,
  catalogDefaultLifecycle,
  checkPromotionPlaces,
} from "./check-stardew-promotion-parity.mjs";
import { PROMOTION_PATHS } from "../../tools/promote-stardew-action.mjs";
import { parseKnownFixtureScenarios } from "../../tools/prelive.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

/**
 * Falsifiers for "a promotion has one path".
 *
 * `tools/promote-stardew-action.mjs` moves an action through four places in one pass: the Mod catalog's
 * lifecycle, the published gate table, the experimental runner map and the fixture scenario. Nothing could
 * see a hand edit that moved two of them, so an action could sit at `live_verified` with its runner still in
 * the experimental map (or with no gate row at all) and every other gate stayed green.
 *
 * Every case below injects the half-promotion into the REAL catalog and gate-descriptor sources - the
 * parsers are the promotion tool's own, imported here rather than restated, so a case that cannot apply its
 * mutation fails loudly instead of asserting against an unchanged tree.
 *
 * red-proof: inject  deleting use_mine_ladder's published gate row -> `promotion_places_disagree:use_mine_ladder:`
 *   `catalog=live_verified;gate=absent` (tools/check-stardew-promotion-parity.test.mjs)
 */

const root = repositoryRoot(import.meta.url);
const catalogSource = await readFile(resolve(root, PROMOTION_PATHS.modCatalog), "utf8");
const gateDescriptorSource = await readFile(resolve(root, PROMOTION_PATHS.gateDescriptors), "utf8");
const knownScenarios = parseKnownFixtureScenarios(
  await readFile(resolve(root, "integrations/stardew/ModConfig.cs"), "utf8"),
);
const actionSurfaceSource = JSON.parse(await readFile(resolve(root, ACTION_SURFACE_PATH), "utf8"));

/** The fixture's own answer, injected so a case can state what the library does or does not model. */
const noFixture = () => ({ modelled: false, scenario: null });

function check({
  catalog = catalogSource,
  gates = gateDescriptorSource,
  surface = actionSurfaceSource,
  fixtureScenarioFor = noFixture,
} = {}) {
  return checkPromotionPlaces({
    catalogSource: catalog,
    gateDescriptorSource: gates,
    knownScenarios,
    actionSurface: surface,
    fixtureScenarioFor,
  });
}

/** Replace exactly one occurrence, and fail the case if the anchor no longer exists. */
function replaceOnce(source, search, replacement) {
  const at = source.indexOf(search);
  assert.ok(at >= 0, `the mutation anchor must still exist: ${search.slice(0, 80)}`);
  return source.slice(0, at) + replacement + source.slice(at + search.length);
}

/**
 * The experimental catalog rows, each bounded by its OWN lifecycle token so a match cannot slide into a later row.
 * `(?!E\(")` is what bounds it: a row that carries no lifecycle token stops the scan instead of swallowing the next.
 */
function experimentalCatalogRows(source) {
  const row =
    /E\("([a-z][a-z0-9_]*)"(?:(?!E\(")[\s\S])*?FarmhandActionLifecycle\.(Experimental|LiveVerified|Published)/gu;
  return [...source.matchAll(row)].map((match) => ({ actionId: match[1], lifecycle: match[2], at: match.index }));
}

/**
 * The catalog's experimental rows, and the one this case mutates: the FIRST of them.
 *
 * THE SUBJECT IS DERIVED, never named. It used to be `rotate_furniture` - "experimental today" - and when that row
 * was promoted on 2026-11-14 the case's non-greedy anchor slid into the NEXT Experimental row, so it kept passing
 * while asserting about a different action. Deriving it means the case survives any promotion; the injection below
 * supplies the second half itself, so the case no longer depends on the tree already holding a half-write.
 */
const FIRST_EXPERIMENTAL_ROW = (() => {
  const row = experimentalCatalogRows(catalogSource).find((candidate) => candidate.lifecycle === "Experimental");
  assert.ok(
    row !== undefined,
    "no Experimental catalog action is left, so this case cannot construct the half-write it asserts about",
  );
  return Object.freeze({ actionId: row.actionId });
})();

/** A well-formed runner name for the synthetic experimental entry, derived from the subject so it cannot be mistaken
 * for a runner this tree really ships. */
const SYNTHETIC_EXPERIMENTAL_RUNNER = `run-stardew-native-local-player-${FIRST_EXPERIMENTAL_ROW.actionId.replaceAll("_", "-")}-smoke.mjs`;

/** The experimental runner map's opening line: the anchor the synthetic entry is injected after. */
const EXPERIMENTAL_MAP_ANCHOR = "STARDEW_EXPERIMENTAL_ACTION_RUNNERS = Object.freeze({";

/** Replace the lifecycle token of ONE row, located from that row's own start, without touching any other row. */
function spliceRowLifecycle(source, actionId, lifecycle) {
  const start = source.indexOf(`E("${actionId}"`);
  assert.ok(start >= 0, `the row must still exist: ${actionId}`);
  const token = source.indexOf("FarmhandActionLifecycle.Experimental", start);
  assert.ok(token >= 0, `the row must still carry its own lifecycle token: ${actionId}`);
  const end = source.indexOf("FarmhandActionLifecycle.", start);
  assert.equal(token, end, "the first lifecycle token after the row's start must be the row's own");
  return `${source.slice(0, token)}FarmhandActionLifecycle.${lifecycle}${source.slice(token + "FarmhandActionLifecycle.Experimental".length)}`;
}

const USE_MINE_LADDER_ROW = `  gate(
    "use_mine_ladder",
    1,
    "run-stardew-native-local-player-use-mine-ladder-smoke.mjs",
    "mine_left",
    "native_mine_use_ladder_exit_v1",
  ),
`;

test("the real tree's four places agree for every catalog action", () => {
  const report = check();
  assert.deepEqual(report.findings, [], JSON.stringify(report.findings, null, 2));
  assert.ok(report.checked > 90, `the population is the catalog, measured ${report.checked}`);
  assert.equal(report.checked, report.total, "every catalog registration is compared, none skipped");
});

test("a live_verified action with no gate row names the catalog's rung and the missing place", () => {
  const gates = replaceOnce(gateDescriptorSource, USE_MINE_LADDER_ROW, "");
  assert.deepEqual(check({ gates }).findings, [
    "promotion_places_disagree:use_mine_ladder:catalog=live_verified;gate=absent",
  ]);
});

test("the half-promotion - catalog promoted, runner still in the experimental map - is named", () => {
  const experimentalEntry = `  hold_absorption: "run-stardew-native-local-player-hold-absorption-smoke.mjs",\n`;
  const gates = replaceOnce(
    gateDescriptorSource,
    experimentalEntry,
    `${experimentalEntry}  use_mine_ladder: "run-stardew-native-local-player-use-mine-ladder-smoke.mjs",\n`,
  );
  assert.deepEqual(check({ gates }).findings, [
    "promotion_places_disagree:use_mine_ladder:catalog=live_verified;experimental=present:run-stardew-native-local-player-use-mine-ladder-smoke.mjs",
  ]);
});

test("a gate row whose fixture scenario disagrees with the fixture library is named on both sides", () => {
  const gates = replaceOnce(
    gateDescriptorSource,
    USE_MINE_LADDER_ROW,
    USE_MINE_LADDER_ROW.replace('    "native_mine_use_ladder_exit_v1",\n', ""),
  );
  const report = check({
    gates,
    fixtureScenarioFor: (actionId) =>
      actionId === "use_mine_ladder"
        ? { modelled: true, scenario: "native_mine_use_ladder_exit_v1" }
        : { modelled: false, scenario: null },
  });
  assert.deepEqual(report.findings, [
    "promotion_places_disagree:use_mine_ladder:catalog=live_verified;fixture=none;fixture_library=native_mine_use_ladder_exit_v1",
  ]);
});

test("a gate row naming a scenario the Mod does not declare is named, even when the library cannot model it", () => {
  const gates = replaceOnce(
    gateDescriptorSource,
    USE_MINE_LADDER_ROW,
    USE_MINE_LADDER_ROW.replace("native_mine_use_ladder_exit_v1", "native_invented_world_v9"),
  );
  assert.deepEqual(check({ gates }).findings, [
    "promotion_places_disagree:use_mine_ladder:catalog=live_verified;fixture=native_invented_world_v9",
  ]);
});

test("an experimental action that already carries a gate row is named", () => {
  // BOTH HALVES ARE INJECTED, because neither belongs in a tree whose promotions are complete: the catalog rung is
  // promoted here, and the runner entry this case must see is inserted into the experimental map (a half-write no
  // promotion tool can produce, which is exactly what a hand edit leaves behind).
  const subject = FIRST_EXPERIMENTAL_ROW;
  const catalog = spliceRowLifecycle(catalogSource, subject.actionId, "LiveVerified");
  assert.notEqual(catalog, catalogSource, "the mutation must actually apply");
  const gates = replaceOnce(
    gateDescriptorSource,
    EXPERIMENTAL_MAP_ANCHOR,
    `${EXPERIMENTAL_MAP_ANCHOR}\n  ${subject.actionId}: "${SYNTHETIC_EXPERIMENTAL_RUNNER}",`,
  );
  assert.notEqual(gates, gateDescriptorSource, "the runner entry must actually be injected");
  const report = check({ catalog, gates });
  // Both halves of the half-write are named: no gate row appeared, and the runner never left the map.
  assert.deepEqual(report.findings, [
    `promotion_places_disagree:${subject.actionId}:catalog=live_verified;gate=absent;experimental=present:${SYNTHETIC_EXPERIMENTAL_RUNNER};surface=experimental`,
  ]);
});

test("an unreadable catalog default lifecycle is a finding, never a guessed rung", () => {
  assert.equal(catalogDefaultLifecycle(catalogSource), "published");
  const catalog = replaceOnce(
    catalogSource,
    "FarmhandActionLifecycle lifecycle = FarmhandActionLifecycle.Published",
    "FarmhandActionLifecycle lifecycle = FarmhandActionLifecycle.Unstated",
  );
  assert.equal(catalogDefaultLifecycle(catalog), null);
  const report = check({ catalog });
  assert.ok(report.findings.includes("catalog_default_lifecycle_unreadable"), JSON.stringify(report.findings));
});

test("a stale derived action-surface artifact whose lifecycle still says experimental is named", () => {
  const staleSurface = {
    ...actionSurfaceSource,
    actions: actionSurfaceSource.actions.map((entry) =>
      entry.actionId === "use_bomb" ? { ...entry, lifecycle: "experimental" } : entry,
    ),
  };
  assert.deepEqual(check({ surface: staleSurface }).findings, [
    "promotion_places_disagree:use_bomb:catalog=live_verified;surface=experimental",
  ]);
});

test("a read-only R(...) catalog action drifting or missing in action-surface is named", () => {
  const staleSurface = {
    ...actionSurfaceSource,
    actions: actionSurfaceSource.actions.filter((entry) => entry.actionId !== "observe_scene"),
  };
  assert.deepEqual(check({ surface: staleSurface }).findings, [
    "promotion_places_disagree:observe_scene:catalog=published;surface=absent",
  ]);
});

test("an empty population is blocked by name instead of passing", () => {
  const report = check({ catalog: "public static class Empty { }", gates: "", surface: null });
  assert.ok(report.findings.includes("promotion_parity_population_empty"), JSON.stringify(report.findings));
});

test("sharedWorldDriverFindings catches hardcoded experimental flags in run-stardew-shared-world-action.ps1", async () => {
  const { SHARED_WORLD_DRIVER_PATH, sharedWorldDriverFindings } = await import("./check-stardew-promotion-parity.mjs");
  const liveDriver = await readFile(resolve(root, SHARED_WORLD_DRIVER_PATH), "utf8");
  assert.deepEqual(sharedWorldDriverFindings(liveDriver), []);
  const mutated = replaceOnce(
    liveDriver,
    'ship_item       = @{ scenario = "native_ship_item_v1" }',
    'ship_item       = @{ scenario = "native_ship_item_v1"; experimental = $true }',
  );
  assert.deepEqual(sharedWorldDriverFindings(mutated), ["shared_world_driver_hardcodes_experimental:ship_item"]);
});
