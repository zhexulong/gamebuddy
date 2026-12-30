#!/usr/bin/env node
/**
 * Gate input: harvest the terminal receipts the Mod ACTUALLY minted, out of the live runs, into a committed corpus.
 *
 * WHY THIS EXISTS. The Host's completion contracts are the consumer of a receipt shape the Mod produces, and until now
 * both sides were checked against HAND-WRITTEN fixtures. So when the Mod published one more field, the Mod's tests were
 * green, the Host's tests were green, and only a 35-minute live run reddened - four times, for four different actions
 * (`remove_placed_item` on round92; `pickup_forage`, `place_owned_object`, `move_placed_furniture` and
 * `rotate_furniture` on round93). A fixture written by the same hand as the rule cannot see that.
 *
 * WHAT IT WRITES, AND WHERE. `host/src/test-fixtures/stardew-receipts/corpus.json`:
 *   - `receipts`: one entry per distinct (action, terminal, FIELD SET) the runs produced, in the Mod's own field order,
 *     carrying the run it came from - so a failure names the receipt and the field rather than a count;
 *   - `runs`: the run directories harvested, with how many successes each contributed;
 *   - `modSourceDigest`: the Mod code the harvest describes (comments stripped), which the Host test re-derives and
 *     compares - a corpus that stops being regenerated fails there instead of silently reading an older producer.
 *
 * SELECTION IS THE NEWEST RUN OF EACH SCENARIO. A receipt corpus must describe the producer that exists NOW: an older
 * run's shape that the Mod has since stopped minting is not a shape the Host has to read. The scenario is the run
 * directory's trailing name (`2026-11-22T13-10-47-678Z-multiday_routine` -> `multiday_routine`), and the newest
 * timestamp wins. Passing directories on the command line (or `--only`) harvests ONLY those directories without
 * mixing in stale mounted batch runs (pass `--with-batch` if you explicitly want both).
 *
 * The reading of a run is `tools/record-stardew-live-receipts.mjs`'s own: `timeline.jsonl`'s `execution_receipt` rows
 * for the game ladder, and `live.out.txt`'s result lines for the dialogue batch. This tool writes the corpus; that one
 * writes the per-terminal fixture the receipt-parity test reads, so both ends of the wire are read by one reader.
 *
 * THE CORPUS'S SCHEMA AND ITS STALENESS DIGEST BELONG TO THE HOST, AND ARE LOADED WHERE THE CORPUS IS WRITTEN.
 * `RECEIPT_CORPUS_SCHEMA` and `modSourceDigest` are compiled from `host/src/extensions/stardew/stardew-receipt-corpus.ts` into
 * `host/dist-test`, which `pnpm --dir host build:test` writes and which is disposable. As a static import, an artifact
 * that was never built made this whole tool unloadable - `ERR_MODULE_NOT_FOUND`, naming a FILE, which reads as a missing
 * file rather than a missing fact - and an artifact older than the `host/src` it claims to be was followed in silence.
 * So it is probed here, before the first run directory is walked, and read where the corpus object is assembled.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fromLiveOut, fromTimeline } from "./record-stardew-live-receipts.mjs";

/** The compiled Host module carrying the corpus schema and the digest of the Mod code a harvest describes. */
const RECEIPT_CORPUS_ARTIFACT = "../host/dist-test/extensions/stardew/stardew-receipt-corpus.js";
const RECEIPT_CORPUS_FACT = "the schema the corpus is filed under and the Mod digest that makes it expire";
const requireFromHere = createRequire(import.meta.url);
const HOST_ARTIFACT_ABSENT = "host_dist_test_artifact_absent: run pnpm --dir host build:test";
if (!existsSync(new URL(RECEIPT_CORPUS_ARTIFACT, import.meta.url)))
  throw new Error(`${HOST_ARTIFACT_ABSENT} (asked for ${RECEIPT_CORPUS_FACT})`);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BATCH = join(
  process.env.GAMEBUDDY_STARDEW_FIXTURE_ROOT ?? "D:/gb-fixture-lane/stardew-fixtures",
  "live-batch-dialogue",
);
const LADDER = join(ROOT, ".live-runs", "game-ladder");
const CORPUS = join(ROOT, "host", "src", "test-fixtures", "stardew-receipts", "corpus.json");

/**
 * The newest run overall: the producer generation that exists NOW.
 *
 * NOT ONE RUN PER SCENARIO, because a scenario nobody has run for a month was produced by a month-old Mod: harvesting
 * `morning_routine`'s October shapes beside `multiday_routine`'s November ones puts two different producers in one
 * corpus, and every receipt the current Host refuses then looks like a contract defect instead of an artifact of age.
 * One generation per corpus, and regenerating it is what moving to the next generation costs.
 */
function newestRun() {
  if (!existsSync(LADDER)) return [];
  const runs = readdirSync(LADDER)
    .filter((name) => existsSync(join(LADDER, name, "timeline.jsonl")))
    .sort();
  const newest = runs.at(-1);
  return newest === undefined ? [] : [join(LADDER, newest)];
}

/** The `.cs` sources at the Mod root, by path, for the staleness digest. */
function modSources() {
  const directory = join(ROOT, "integrations", "stardew");
  return readdirSync(directory)
    .filter((name) => name.endsWith(".cs"))
    .map((name) => ({ path: `integrations/stardew/${name}`, source: readFileSync(join(directory, name), "utf8") }));
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const requested = args.filter((arg) => !arg.startsWith("--"));
const noBatch = flags.has("--no-batch") || flags.has("--only");
const withBatch = flags.has("--with-batch");
const runDirectories = requested.length > 0 ? requested : newestRun();
if (existsSync(BATCH) && !noBatch && (requested.length === 0 || withBatch)) runDirectories.unshift(BATCH);
if (runDirectories.length === 0) {
  console.error(
    `no run directory to harvest: ${LADDER} holds no timeline.jsonl, and no directory was passed on the command line`,
  );
  process.exit(1);
}

/**
 * THE ACTION IDS THIS BUILD DECLARES, read from the declaration that owns them.
 *
 * <p>
 * source-invariant: `integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs` is the one place an action id is
 * declared (`["<id>"] = ...`), so a harvest that asks this table cannot disagree with the Mod about what exists.
 * source-expiry: when the exporter publishes `action-surface.v1.json` into the tree (it is gitignored today, so a harvest
 * cannot assume it), read that instead and this declaration retires.
 * </p>
 */
function declaredActionIds() {
  const source = readFileSync(
    join(ROOT, "integrations", "stardew", "src", "Core", "Policy", "FarmhandActionDefinitions.cs"),
    "utf8",
  );
  const ids = new Set();
  for (const line of source.split(/\r?\n/u))
    for (const match of line.matchAll(/^\s*\["([a-z0-9_]+)"\]/gu)) ids.add(match[1]);
  return ids;
}

const declared = declaredActionIds();

/** A batch directory holds one directory per scenario; a run directory IS one run (directly or under trace/). */
const isRunDirectory = (directory) =>
  existsSync(join(directory, "live.out.txt")) ||
  existsSync(join(directory, "timeline.jsonl")) ||
  existsSync(join(directory, "trace", "timeline.jsonl"));

const scenariosOf = (directory) =>
  isRunDirectory(directory)
    ? [directory]
    : readdirSync(directory)
        .sort()
        .map((name) => join(directory, name));

/** The scenario a run directory is, without its timestamp: `2026-11-24T09-55-06-982Z-multiday_routine` -> `multiday_routine`. */
const scenarioNameOf = (directory) => basename(directory).replace(/^\d{4}-\d{2}-\d{2}T[0-9-]+Z-/u, "");

/**
 * ONE RUN PER SCENARIO, THE NEWEST - and this now covers the batch too.
 *
 * <p>
 * The docstring has always said the corpus describes the producer that exists NOW, and the selection applied that to the game
 * ladder only: the dialogue batch was harvested wholesale, so `live-batch-dialogue`'s month-old `multiday_routine` came back
 * every time and its `pet_farm_animal` receipt - an action the Mod stopped declaring - reddened
 * `stardew-completion-evidence-coverage` with two findings about a producer that no longer exists (measured 2026-12-06).
 * </p>
 */
function newestPerScenario(directories) {
  const newest = new Map();
  for (const directory of directories) {
    const name = scenarioNameOf(directory);
    const held = newest.get(name);
    if (held === undefined || basename(directory) > basename(held)) newest.set(name, directory);
  }
  return [...newest.values()].sort();
}

const runs = [];
const harvested = [];
for (const directory of runDirectories) {
  if (!existsSync(directory)) {
    console.error("no run directory at " + directory + " - pass one, or set GAMEBUDDY_STARDEW_FIXTURE_ROOT");
    process.exit(1);
  }
}
const candidates = runDirectories.flatMap((directory) => scenariosOf(directory));
const selected = newestPerScenario(candidates);
if (selected.length !== candidates.length) {
  const dropped = candidates
    .filter((directory) => !selected.includes(directory))
    .map((directory) => basename(directory));
  process.stdout.write(
    `skipped ${String(dropped.length)} run(s) an older generation of the same scenario: ${dropped.join(", ")}\n`,
  );
}
for (const scenario of selected) {
  {
    let timelineDirectory = scenario;
    if (!existsSync(join(scenario, "timeline.jsonl")) && existsSync(join(scenario, "trace", "timeline.jsonl"))) {
      timelineDirectory = join(scenario, "trace");
    }
    const entries = [...fromLiveOut(scenario), ...fromTimeline(timelineDirectory)];
    const successes = entries.filter((entry) => entry.state === "succeeded");
    if (successes.length === 0) continue;
    runs.push({ run: basename(scenario), receipts: successes.length });
    for (const entry of successes)
      harvested.push({
        run: basename(scenario),
        actionId: entry.actionId,
        state: entry.state,
        reasonCode: entry.reasonCode,
        evidence: entry.evidence,
      });
  }
}

// ONE LAST FILTER, FROM THE AUTHORITY: a receipt for an action this build no longer declares is a shape of a producer that no
// longer exists, and the Host has no contract to judge it with - it reads as a contract defect about an action nobody ships.
const retired = new Set();
const kept = harvested.filter((entry) => {
  if (declared.has(entry.actionId)) return true;
  retired.add(entry.actionId);
  return false;
});
if (retired.size > 0)
  process.stdout.write(
    `skipped ${String(harvested.length - kept.length)} receipt(s) an action this build no longer declares: ${[...retired].join(", ")}\n`,
  );
if (kept.length === 0) {
  console.error("every harvested receipt names an action this build does not declare; nothing to write");
  process.exit(1);
}
harvested.length = 0;
harvested.push(...kept);

if (harvested.length === 0) {
  console.error("no succeeded receipt found under " + runDirectories.join(", "));
  process.exit(1);
}

// ONE ENTRY PER DISTINCT SHAPE, and the shape is the FIELD SET: two runs that publish the same terminal over the same
// fields are one fact about the producer, while a field added on one side is a different entry - which is the drift this
// corpus exists to make visible.
const shapes = new Map();
for (const entry of harvested) {
  const shape = `${entry.actionId}|${entry.reasonCode}|${Object.keys(entry.evidence).join(",")}`;
  if (shapes.has(shape)) continue;
  shapes.set(shape, {
    run: entry.run,
    actionId: entry.actionId,
    state: entry.state,
    reasonCode: entry.reasonCode,
    evidence: entry.evidence,
  });
}

mkdirSync(dirname(CORPUS), { recursive: true });
const { modSourceDigest, RECEIPT_CORPUS_SCHEMA } = requireFromHere(RECEIPT_CORPUS_ARTIFACT);
const corpus = {
  schema: RECEIPT_CORPUS_SCHEMA,
  generator: "tools/harvest-stardew-receipts.mjs",
  modSourceDigest: modSourceDigest(modSources()),
  runs,
  receipts: [...shapes.values()].sort(
    (left, right) =>
      left.actionId.localeCompare(right.actionId) ||
      left.reasonCode.localeCompare(right.reasonCode) ||
      Object.keys(left.evidence).join(",").localeCompare(Object.keys(right.evidence).join(",")),
  ),
};
writeFileSync(CORPUS, `${JSON.stringify(corpus, null, 2)}\n`);
console.log(
  `harvested ${corpus.receipts.length} receipt shape(s) from ${runs.length} run(s) into ${CORPUS.slice(ROOT.length + 1)}`,
);
for (const run of runs) console.log(`  ${run.run}: ${run.receipts} succeeded receipt(s)`);
