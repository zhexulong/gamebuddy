#!/usr/bin/env node
/**
 * A receiver that orders frames by a monotonic generation must have a RESTART case, and the sender that stamps that
 * generation must not count from zero per process.
 *
 * <p>
 * WHY, measured 2026-12-06. `LocalPipeBridge` counted connections from zero in every `ai_client` process, and
 * `CompanionStatusBoard.generationFloor` remembers the generation it last took. So after a drop the floor stood at 1 and
 * the resumed client's first frame was also 1: every frame of the reconnect was refused as `companion_status_stale` and the
 * capsule stayed amber for the rest of the night, with no error anywhere. Both halves were individually reasonable; only
 * their composition was wrong, and only a test that puts a RESTARTED sender in front of a raised floor can see it.
 * </p>
 *
 * <p>
 * THE POPULATION IS DERIVED from the declarations: every production file that declares a generation FLOOR (a field whose
 * name says the receiver remembers an accepted generation: `*generationFloor`, `acceptedGeneration`, `*SequenceFloor`).
 * </p>
 *
 * <p>
 * THE TWO PROPERTIES:
 * </p>
 * <list type="number">
 * <item>the sending counter behind a cross-process frame is seeded from something that moves forward across processes -
 * it may not start at zero (an uninitialised `long` is zero, so a bare declaration fails);</item>
 * <item>the receiving side has a case that feeds a frame from a RESTARTED sender, written against the same seeding rule
 * the sender uses (a clock), so "this is a new process's first frame" is never confused with "this is the old process's
 * late frame".</item>
 * </list>
 *
 * <p>
 * RED PROOF: `--root <export of 95ddd8767>` fails both - the sender declares `private long activeGeneration;` and no test
 * in that tree feeds a restarted generation. The current tree passes.
 * </p>
 * red-proof: history  `--root <export of 95ddd8767>` -> `activeGeneration is seeded from 0 (no initializer) and restarts in a new process`; and an injected copy whose clock seeding is a constant -> `a generation floor (CompanionStatus.cs:generationFloor) has no restart case` (integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/CompanionStatusBoardFuzzTests.cs)
 */
// source-invariant: The seeding of a cross-process counter and the existence of a restart case in a test body are properties of source text, not of types: a `long` counts from zero and a test file's contents are not part of any compiled contract.
// source-expiry: when the generation is injected from the Coordinator as an authenticated attachment generation, so no sender-side seeding rule exists to check
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT = rootArgument >= 0 && process.argv[rootArgument + 1] ? join(process.cwd(), process.argv[rootArgument + 1]) : REPOSITORY_ROOT;
const MOD = join(MEASURED_ROOT, "integrations", "stardew");

/** A field that remembers the generation a receiver already took. */
// THE RECEIVER'S OWN ORDERING STATE, whatever it is called and however it is raised: the accepted generation, the accepted
// rotation, and (while it existed) a floor. Keying only on `*Floor` made the gate go BLOCKED - a population of zero that
// agrees with itself - the moment the dead floor was deleted (measured 2026-12-06).
const FLOOR = /\b(?:private|internal)\s+long\s+(\w*(?:[Gg]eneration|[Ee]poch)\w*)\b/gu;
// THE POPULATION IS SCOPED TO THE RECEIVER THAT ORDERS THE STATUS FRAMES, derived from the frame type it mentions rather than
// from a path list: `acceptedGeneration` on the capsule's board and the epoch beside it are what a restarted client must not
// be refused by. Other sequences in this Mod (a navigation observation cursor, a bridge-generation mirror) order different
// things and would otherwise be dragged in by the word "sequence" - measured 2026-12-06, on the first widened attempt.
/** The counter a sender stamps onto a cross-process frame, and how it is seeded. */
const SENDER_COUNTER = /\bprivate\s+long\s+activeGeneration\s*(?:=\s*([^;]+))?;/u;
const CLOCK_SEED = /(Now|Clock|Ticks|UtcNow|Stopwatch|Environment)/u;

function walk(directory, predicate) {
  const found = [];
  const visit = (current) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const state = statSync(path);
      if (state.isDirectory()) {
        if (entry === "bin" || entry === "obj") continue;
        visit(path);
      } else if (predicate(entry)) {
        found.push(path);
      }
    }
  };
  visit(directory);
  return found.sort();
}

export function check(root) {
  const MOD = join(root, "integrations", "stardew");
  const productionFiles = walk(MOD, (name) => name.endsWith(".cs")).filter((path) => !path.includes(`${join(MOD, "tests")}`));
  const testFiles = walk(join(MOD, "tests"), (name) => name.endsWith(".cs"));
  // COMMENTS AND STRING LITERALS OUT OF THE TESTS TOO: a `CLOCK` mentioned in a comment or a `CompanionStatusMessage(...)`
// quoted in one satisfied this gate without a case having been written (measured by review 2026-12-06).
const withoutComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/\/\/[^\n]*/gu, " ");
const testText = testFiles.map((path) => withoutComments(readFileSync(path, "utf8"))).join("\n");

  const findings = [];
  const floors = [];
  for (const path of productionFiles) {
    const source = readFileSync(path, "utf8");
    const relativePath = relative(root, path).replaceAll("\\", "/");
    for (const match of source.matchAll(FLOOR)) {
      // EITHER ORDER, because the comparison reads naturally in both (`frame.Generation > this.acceptedGeneration` and
      // `this.acceptedGeneration < frame.Generation` are the same rule) - and matching only one of them made this population
      // empty for a receiver that was obviously ordering frames (measured 2026-12-06).
      const after = new RegExp(`\\b${match[1]}\\b[^;]*(?:\\.Generation|\\.Sequence)`, "u");
      const before = new RegExp(`(?:\\.Generation|\\.Sequence)[^;]*\\b${match[1]}\\b`, "u");
      if (!after.test(source) && !before.test(source)) continue;
      // A MIRROR OF THE LIVE CONNECTION IS NOT A REMEMBERED FLOOR. `LocalPipeBridge.connectedGeneration` is written by
      // `Interlocked.Exchange` when a connection is established and then only compared for equality: it does not survive the
      // connection it describes, so a restarted client cannot be refused by it. The property this gate protects - a floor the
      // receiver KEEPS across connections - is the shape an exchange-written mirror never has (measured 2026-12-06).
      if (new RegExp(`Interlocked\\.Exchange\\(\\s*ref\\s+this\\.${match[1]}\\b`, "u").test(source)) continue;
      floors.push(`${relativePath}:${match[1]}`);
    }

    const sender = SENDER_COUNTER.exec(source);
    if (sender !== null) {
      const seed = sender[1] ?? "0 (no initializer)";
      if (!CLOCK_SEED.test(seed)) {
        findings.push(`${relativePath}: activeGeneration is seeded from ${seed} and restarts in a new process`);
      }
    }
  }

  // THE RECEIVER'S OWN CASE, INSIDE ONE TEST. A restart case feeds a generation the SENDER would produce after a restart -
  // a clock reading - into the same entry point the late-frame rule guards. The two facts must meet in the SAME test body:
  // a file that seeds a clock somewhere and applies a frame somewhere else proves nothing about the composition.
  const CLOCK = /DateTimeOffset\.UtcNow\.ToUnixTimeMilliseconds\(\)|Environment\.TickCount64/u;
  const APPLIES_A_FRAME = /TryApplySemantic\s*\(\s*new\s+CompanionStatusMessage\s*\(|CompanionStatusMessage\s*\(\s*\w+\s*,/u;
  const testCases = [];
  for (const path of testFiles) {
    const source = withoutComments(readFileSync(path, "utf8")).replaceAll("\r\n", "\n");
    // The attribute may open the file, so the split cannot require a newline before it.
  const blocks = source.split(/\[(?:Fact|Theory)\]/u);
    for (const block of blocks.slice(1)) testCases.push({ path, block });
  }
  // PER FLOOR, not once for the repository: MEASURED BY REVIEW 2026-12-06 - one restart case anywhere satisfied the whole
  // tree, so a second `*GenerationFloor` added tomorrow would never be asked for its own. A floor's case must also NAME the
  // type that owns it, so the case has to be about THIS receiver.
  for (const floor of floors) {
    const [relativePath, field] = floor.split(":");
    const owner = /([A-Za-z0-9_]+)\.cs$/u.exec(relativePath ?? "")?.[1] ?? "";
    const named = testCases.some(
      ({ block }) => CLOCK.test(block) && APPLIES_A_FRAME.test(block) && (block.includes(field) || (owner !== "" && block.includes(owner))),
    );
    if (!named) {
      findings.push(
        `a generation floor (${floor}) has no restart case: no test feeds a frame whose generation comes from a clock into ${owner}`,
      );
    }
  }

  return { findings, examined: { productionFiles: productionFiles.length, testFiles: testFiles.length, testCases: testCases.length, floors: floors.length }, floors };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`). Guarded, so a test importing `check`
// does not measure the repository and cannot set this process's exit code by being imported.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, examined, floors } = check(MEASURED_ROOT);
  const summary = { gate: "generation_restart_cases/v1", status: findings.length === 0 ? "passed" : "failed", examined, floors, findings };
  if (floors.length === 0) {
    console.log(JSON.stringify({ gate: "generation_restart_cases/v1", status: "blocked", reason: "population_empty", examined }));
    process.exitCode = 2;
  } else if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(summary));
  }
}
