/**
 * The fixture's LANE KEY axis: does anything in this tree name the key, so the world it arms can be entered?
 *
 * WHY THIS IS NOT IN `check-stardew-fixture-scenario-wiring.mjs`. That gate's subject is the SCENARIO ID - a string like
 * `native_water_crop_v1` - compared between the tools side's `fixtureScenario` return literals and the Mod's armed config
 * and row table. A lane KEY is a different value with a different failure: `fixtureActions(key)` decides which
 * capabilities a world is armed with and `fixtureScenario(actions, key)` decides WHICH world it is, so a key that no
 * runner, table or test ever passes arms a world nobody enters while every scenario id it produces stays declared, wired
 * and green in that gate. Two subjects, two files: this one is a totality gate over the key table, the other is a
 * contract gate between the tools side and the Mod.
 *
 * THE DEFECT IT WAS WRITTEN FROM, measured on real history. `enter_mine_ladder` was the lane key for `enter_mine`'s
 * in-shaft descent branch (introduced `515d04c80`, re-filed against `enter_mine` when `5848bd69e` retired the id, which
 * the catalog has never declared). Its only consumer was
 * `tools/run-stardew-native-local-player-enter-mine-ladder-smoke.mjs`, and `d14b0aa3d` deleted that runner, its gate
 * descriptor row and its `CONFIG_DRIVER_ACTION` entry in one commit. From then on the key armed
 * `native_mine_enter_ladder_v1` - a world with a Mod row, a config entry and an initializer, so one the Mod happily
 * built - and NOTHING under `tools/` or `gates/` named it. The world was unenterable and the wiring gate stayed green
 * for four days, because a key is neither a scenario id nor a Mod declaration.
 *
 * THE RULE. A key is REACHABLE when either
 *   1. a runner-binding table names it as the lane a runner's fixture config is derived from. The three tables that
 *      actually pass a key are `STARDEW_PUBLISHED_ACTION_GATES` rows (`actionId`), `STARDEW_EXPERIMENTAL_ACTION_RUNNERS`
 *      keys, and `CONFIG_DRIVER_ACTION` values in `tools/stardew-native-local-runner-fixture-contract.test.mjs`. The
 *      smoke runners themselves are NOT a population: measured, none of the 90-odd
 *      `tools/run-stardew-native-local-player-*-smoke.mjs` files passes a lane key - each receives the config the
 *      launcher wrote and validates its scenario, so a runner reaches a key only through one of those tables; or
 *   2. some committed source file under `tools/` or `gates/` other than the fixture library itself names the key as a quoted
 *      literal in non-comment source. That half exists for the lanes no table binds because a slice, a ladder harness or
 *      the launcher CLI drives them (`play_session`, `crop_research`, `sleep_outdoor`, ...). It reads `.ps1` as well as
 *      `.mjs`/`.ts`, because `tools/run-stardew-sleep-modal-probe.ps1` is the only runner that arms three lanes
 *      (`sleep_lifecycle`, `sleep_pass_out_lifecycle`, `sleep_modal_probe`) - measured: without it, two of those were
 *      reported as dead lanes that a committed runner drives, which is exactly the kind of false finding that teaches a
 *      reader to ignore a gate.
 * Both halves are DERIVED - the key population from `fixtureActions` itself, the bindings from the tables, the names
 * from a directory scan - so a lane added tomorrow joins without editing this file, and a lane whose consumer is deleted
 * leaves without anything here being edited either, which is the direction that matters.
 *
 * WHAT A PASSING READING DOES NOT SAY. It does not say the lane is exercised: a key named only by the fixture library's
 * own unit test is reachable in the weak sense that a test writes and verifies that config offline. It says nothing
 * about whether the key's own spelling is a declared action id - `travel`, `pickup_forage`, `move_ladder`, `multi_day`
 * and `play_session` are all legitimate lane names the catalog does not declare, so "the key must be an action id" is a
 * rule with a permanent, growing exception list and this gate does not attempt it. What a lane GRANTS is
 * `check-stardew-fixture-action-coverage`'s subject; which scenario a key arms is
 * `check-stardew-fixture-scenario-wiring`'s.
 *
 * DECLARED DEBT. A lane that arms a world and is reachable by nothing is sometimes debt rather than a defect (the
 * descent branch is armed, its runner is not written yet). That is declared WHERE THE KEY IS DECLARED, as a comment line
 * above the key's own branch in `tools/lib/stardew-native-local-player-fixture.mjs`:
 *
 *     // fixture-lane-unarmed: <why nothing drives it yet; delete this line when a runner does>
 *     if (action === "enter_mine_descent") return ["move_to_tile", "enter_mine"];
 *
 * The declaration EXPIRES: once the lane becomes reachable the marker is reported instead of honoured, and a marker with
 * no reason, or one no longer followed by a key branch, is reported too. There is no list in this file, so exemptions
 * cannot grow without a reason sitting next to the key they exempt.
 *
 * red-proof: history  `d14b0aa3d` deleted the one runner that passed the lane `enter_mine_ladder`, together with its
 *   descriptor row and its `CONFIG_DRIVER_ACTION` entry, while the key and its `native_mine_enter_ladder_v1` row stayed ->
 *   replaying `tools/` and `gates/` from `d14b0aa3d^` and `d14b0aa3d` into two scratch roots and running this gate with
 *   `--root` on each (`git archive --format=tar <rev> tools gates | tar -x -C .tmp/<rev>`) reads `runner-bound 128 ·
 *   named-by-tooling 136` there and `runner-bound 127 · named-by-tooling 135` here, and the second reading carries
 *   `{"issue":"lane_key_no_runner_can_drive","lane":"enter_mine_ladder","world":"native_mine_enter_ladder_v1"}` with
 *   exit 1. The two violation lists differ by exactly that one lane; both also name the other unreachable lanes this
 *   tree carried at the time (`chop_tree_stump`, `scythe_crop`, ...), so the replay is a one-lane transition rather than a
 *   pass-to-fail flip - that direction is falsified in `check-stardew-fixture-key-reachability.test.mjs` with fabricated
 *   populations, and the tree's remaining lanes carry `fixture-lane-unarmed` declarations at their key sites.
 *
 *   node gates/stardew/check-stardew-fixture-key-reachability.mjs
 */

export const gateDeclaration = {
  id: "check-stardew-fixture-key-reachability",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

// source-invariant: the lane population is the `action === "<key>"` branches of `fixtureActions` and each key's world
//   comes from CALLING `fixtureScenario`, because the library exports functions rather than a key table. Both are
//   declarations, and reading them is the only way to enumerate a switch.
// source-expiry: when `tools/lib/stardew-native-local-player-fixture.mjs` exports its lane table as data (one frozen map
//   of key -> { actions, scenario }), read that instead and delete `laneKeys` with these markers.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GATE_TREE_ROOTS } from "../../gates/directories.mjs";
import { braceEnd, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import {
  STARDEW_EXPERIMENTAL_ACTION_RUNNERS,
  STARDEW_PUBLISHED_ACTION_GATES,
} from "../../tools/stardew-action-gate-descriptors.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, "..", "..");

/** The tools-side table that decides both halves of a lane: its capability set and the world it arms. */
export const FIXTURE_LIBRARY = "packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
/** The one runner-binding table no descriptor owns: the non-gate runners and the lane each is keyed on. */
export const RUNNER_CONTRACT = "tools/stardew-native-local-runner-fixture-contract.test.mjs";
/** Directories whose committed source is the second half of the reachability reading. */
// The tooling trees, from the one spelling of them (`gates/directories.mjs`) rather than a list here: the day a domain
// directory moves, a scanner that wrote its own answer keeps counting the old one and prints green.
export const SCAN_ROOTS = GATE_TREE_ROOTS;
const SCAN_ROOTS_TEXT = SCAN_ROOTS.join("/ or ");
/** The declaration a lane carries when nothing drives it yet. Read from the raw source, never from a strip. */
export const DEBT_MARKER = "fixture-lane-unarmed:";

const SOURCE_FILE = /\.(mjs|ts|ps1)$/u;
const KEY_BRANCH = /^\s*if \(action === "([a-z0-9_]+)"\)/u;

/**
 * Every lane key `fixtureActions` accepts, read from its own branches.
 *
 * `action === "X"` is the whole spelling the function uses - one per `if`, two on the `||` branch
 * (`harvest_tree_moss` and `plant_sapling`) - and `actions.includes(...)` is deliberately NOT matched: that is which
 * capability a set contains, a different question about a different population. Comments are blanked first, so a
 * commented-out branch is prose and not a lane.
 *
 * `null` when the function is absent: an unread population is a refusal, never an empty one.
 */
export function laneKeys(rawSource) {
  const source = withoutComments(rawSource);
  const start = source.indexOf("export function fixtureActions(");
  if (start < 0) return null;
  const open = source.indexOf("{", start);
  const end = open < 0 ? -1 : braceEnd(source, open);
  if (end < 0) return null;
  const keys = new Set([...source.slice(open, end).matchAll(/\baction === "([a-z0-9_]+)"/gu)].map((match) => match[1]));
  return keys.size === 0 ? null : keys;
}

/**
 * The lanes that declare their own unreachability, and the malformed declarations.
 *
 * The marker must be a comment DIRECTLY above the key's branch, so the reason and the key move together: a marker whose
 * following branch was renamed without it is reported as naming no lane, which is the only way a declaration can be
 * proved to still be about the key it was written for.
 */
export function laneDebts(source) {
  const lines = source.split("\n");
  const debts = new Map();
  const malformed = [];
  for (const [index, line] of lines.entries()) {
    const marker = line.indexOf(DEBT_MARKER);
    if (marker < 0) continue;
    const reason = line.slice(marker + DEBT_MARKER.length).trim();
    let lane = null;
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = KEY_BRANCH.exec(lines[next]);
      if (candidate !== null) {
        lane = candidate[1];
        break;
      }
      if (lines[next].includes(DEBT_MARKER)) break;
    }
    if (lane === null) malformed.push({ line: index + 1, reason });
    else debts.set(lane, reason);
  }
  return { debts, malformed };
}

/**
 * The lanes the three runner-binding tables name, or `null` when one of them cannot be read.
 *
 * `STARDEW_EXPERIMENTAL_ACTION_RUNNERS` maps an action id to its runner, so its KEYS are lane keys; a published gate row
 * carries its lane as `actionId`. `CONFIG_DRIVER_ACTION` lives in a test file rather than a module because it is a review
 * record, so it is read from source - and a missing table is a refusal, because half a population would report every
 * non-gate lane in the tree.
 */
export function runnerBoundLanes({ contractSource, gates, experimentalRunners } = {}) {
  const block = /const CONFIG_DRIVER_ACTION = Object\.freeze\(\{([\s\S]*?)\n\}\);/u.exec(contractSource ?? "");
  if (block === null) return null;
  const bound = new Set([
    ...(gates ?? STARDEW_PUBLISHED_ACTION_GATES).map((gate) => gate.actionId),
    ...Object.keys(experimentalRunners ?? STARDEW_EXPERIMENTAL_ACTION_RUNNERS),
    ...[...block[1].matchAll(/"[^"]+"\s*:\s*"([a-z0-9_]+)"/gu)].map((match) => match[1]),
  ]);
  return bound.size === 0 ? null : bound;
}

/** Every `.mjs`/`.ts`/`.ps1` file under `roots` (relative to `root`), as repo-relative POSIX paths. */
export function sourceFiles(root, roots = SCAN_ROOTS) {
  const files = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path.join(directory, entry.name));
        continue;
      }
      if (SOURCE_FILE.test(entry.name)) files.push(path.relative(root, path.join(directory, entry.name)));
    }
  };
  for (const name of roots) walk(path.join(root, name));
  return files.map((file) => file.split(path.sep).join("/")).sort();
}

/**
 * A source file with its comments removed.
 *
 * JavaScript and TypeScript go through the shared stripper. PowerShell needs its own because `#` is its comment character:
 * only whole-line comments are stripped, which is enough here - a lane literal reaches a `.ps1` as an element of an
 * argument array (`@('--action', 'sleep_modal_probe')`), never as the tail of a commented line.
 */
function withoutSourceComments(source, file) {
  return file.endsWith(".ps1") ? source.replace(/^[ \t]*#.*$/gmu, "") : withoutComments(source);
}

/**
 * Which lanes committed tooling names, and how many files were read to decide it.
 *
 * Comments are stripped first: the fixture library's prose names several lanes, and a lane whose only mention is a
 * sentence in a comment has been driven by nothing. Both quote styles count, because a PowerShell argument list writes
 * its literals with single quotes.
 */
export function namedLanes({ root, keys, roots = SCAN_ROOTS }) {
  const named = new Set();
  const files = sourceFiles(root, roots).filter((file) => file !== FIXTURE_LIBRARY);
  for (const file of files) {
    const source = withoutSourceComments(fs.readFileSync(path.join(root, file), "utf8"), file);
    for (const key of keys) if (source.includes(`"${key}"`) || source.includes(`'${key}'`)) named.add(key);
  }
  return { named, filesExamined: files.length };
}

/**
 * The detail on an unreachable lane, and the reason it distinguishes three shapes.
 *
 * A lane arming no world is a lane name with no consumer; a lane whose world another reachable lane also arms is a dead
 * KEY over a world that IS entered (`machine_a_to_b` arms the same `native_machine_coffee_load_v1` as the bound
 * `machine_load`); everything else is a world no run enters. A reader chasing the wrong one looks in the wrong place.
 */
function unreachableLaneDetail(world, others) {
  if (world.length === 0)
    return `no runner-binding table names this lane and no committed source file under ${SCAN_ROOTS_TEXT} does either; it arms no world of its own, so it is a lane name with no consumer`;
  if (others.length > 0)
    return `no runner-binding table names this lane and no committed source file under ${SCAN_ROOTS_TEXT} does either; it arms ${world}, which ${others.join(", ")} already arm, so the world is entered and this KEY is dead`;
  return `no runner-binding table names this lane and no committed source file under ${SCAN_ROOTS_TEXT} does either, so the world it arms (${world}) is one no run enters`;
}

/** Every world some lane arms, for the dead-key-over-a-live-world distinction above. */
function worldsToLanes(worlds) {
  const armsOf = new Map();
  for (const [lane, world] of worlds) {
    if (world === null || world.length === 0) continue;
    armsOf.set(world, [...(armsOf.get(world) ?? []), lane]);
  }
  return armsOf;
}

/**
 * The verdict, as data: pure, so every rule below is falsifiable without a game or a fixture.
 *
 * `worlds` maps a lane to the world `fixtureScenario` answered for it, or `null` when the fixture refused the key.
 */
export function evaluateLaneReachability({ lanes, worlds, bound, named, debts = new Map(), malformed = [] }) {
  const violations = [];
  const armsOf = worldsToLanes(worlds);
  const reachable = (lane) => bound.has(lane) || named.has(lane);

  for (const lane of [...lanes].sort()) {
    const world = worlds.get(lane);
    const reason = debts.get(lane);
    if (world === null) {
      violations.push({
        issue: "lane_key_the_fixture_refuses",
        lane,
        world: null,
        detail:
          "the key table declares this lane but fixtureActions/fixtureScenario threw for it, so no run can arm it",
      });
      continue;
    }
    if (reason !== undefined && reason.length === 0) {
      violations.push({
        issue: "lane_debt_without_a_reason",
        lane,
        world,
        detail: `${DEBT_MARKER} above this key declares no reason, so nothing says why the lane exists while nothing drives it`,
      });
    }
    if (reachable(lane) && reason !== undefined) {
      violations.push({
        issue: "lane_debt_outlived_by_reachability",
        lane,
        world,
        detail: `the lane is reachable again (${bound.has(lane) ? "a runner-binding table names it" : "committed tooling names it"}), so the ${DEBT_MARKER} declaration is stale and must be deleted`,
      });
    }
    if (reachable(lane) || (reason !== undefined && reason.length > 0)) continue;
    const others = (armsOf.get(world) ?? []).filter((other) => other !== lane && reachable(other));
    violations.push({
      issue: "lane_key_no_runner_can_drive",
      lane,
      world,
      detail: unreachableLaneDetail(world, others),
    });
  }
  for (const entry of malformed) {
    violations.push({
      issue: "lane_debt_names_no_lane",
      lane: null,
      detail: `the ${DEBT_MARKER} declaration at ${FIXTURE_LIBRARY}:${entry.line} is not followed by an \`if (action === "<lane>")\` branch, so it exempts nothing and would hide a key that was renamed`,
    });
  }
  for (const lane of debts.keys()) {
    if (lanes.has(lane)) continue;
    violations.push({
      issue: "lane_debt_names_no_lane",
      lane,
      detail: `${DEBT_MARKER} declares this lane unarmed, but fixtureActions has no such key`,
    });
  }

  return {
    state: violations.length === 0 ? "passed" : "failed",
    counts: {
      lanes: lanes.size,
      worlds: [...worlds.values()].filter((world) => world !== null && world.length > 0).length,
      runnerBound: [...lanes].filter((lane) => bound.has(lane)).length,
      named: [...lanes].filter((lane) => named.has(lane)).length,
      declaredUnarmed: [...debts.keys()].filter((lane) => debtReasonIsUsable(debts.get(lane))).length,
    },
    violations,
  };
}

function debtReasonIsUsable(reason) {
  return typeof reason === "string" && reason.length > 0;
}

/**
 * The reading.
 *
 * `worlds` is computed by CALLING the fixture's own two functions rather than by parsing `fixtureScenario`'s branches:
 * which world a key arms is a decision that function makes with `actions.includes(...)` fallbacks, and a second spelling
 * of it here would drift from the function that decides it.
 */
export async function checkStardewFixtureKeyReachability({ root = repositoryRoot, fixture } = {}) {
  const blocked = (code, at) => ({ state: "failed", blocked: code, path: at, counts: {}, violations: [] });
  const libraryPath = path.join(root, FIXTURE_LIBRARY);
  if (!fs.existsSync(libraryPath)) return blocked("fixture_library_missing", FIXTURE_LIBRARY);
  const librarySource = fs.readFileSync(libraryPath, "utf8");
  const lanes = laneKeys(librarySource);
  if (lanes === null) return blocked("fixture_lane_table_unreadable", FIXTURE_LIBRARY);
  const contractPath = path.join(root, RUNNER_CONTRACT);
  if (!fs.existsSync(contractPath)) return blocked("runner_contract_missing", RUNNER_CONTRACT);
  const bound = runnerBoundLanes({ contractSource: fs.readFileSync(contractPath, "utf8") });
  if (bound === null) return blocked("runner_binding_table_unreadable", RUNNER_CONTRACT);

  const library = fixture ?? (await import(`${pathToFileURL(libraryPath).href}?root=${encodeURIComponent(root)}`));
  const worlds = new Map();
  for (const lane of lanes) {
    try {
      worlds.set(lane, library.fixtureScenario(library.fixtureActions(lane), lane));
    } catch {
      worlds.set(lane, null);
    }
  }
  const { debts, malformed } = laneDebts(librarySource);
  const { named, filesExamined } = namedLanes({ root, keys: lanes });
  const report = evaluateLaneReachability({ lanes, worlds, bound, named, debts, malformed });
  return { ...report, blocked: null, counts: { ...report.counts, filesExamined } };
}

if (import.meta.main) {
  const rootIndex = process.argv.indexOf("--root");
  const root = rootIndex >= 0 ? path.resolve(process.argv[rootIndex + 1]) : repositoryRoot;
  const report = await checkStardewFixtureKeyReachability({ root });
  if (report.blocked !== null) {
    process.stdout.write(`not_measured:${report.blocked} ${report.path ?? ""}\n`);
    process.exitCode = 2;
  } else {
    const counts = report.counts;
    process.stdout.write(
      `lanes examined ${counts.lanes} · worlds ${counts.worlds} · runner-bound ${counts.runnerBound} · named-by-tooling ${counts.named} · declared-unarmed ${counts.declaredUnarmed} · files examined ${counts.filesExamined}\n`,
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.state !== "passed") process.exitCode = 1;
  }
}
