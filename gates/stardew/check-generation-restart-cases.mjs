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
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT = rootArgument >= 0 && process.argv[rootArgument + 1] ? join(process.cwd(), process.argv[rootArgument + 1]) : REPOSITORY_ROOT;
const MOD = join(MEASURED_ROOT, "integrations", "stardew");

/** A field that remembers the generation a receiver already took. */
const FLOOR = /\b(?:private|internal)\s+long\s+(\w*[Gg]eneration(?:Floor|Seen|Accepted)|\w*[Ss]equenceFloor)\b/gu;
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

const productionFiles = walk(MOD, (name) => name.endsWith(".cs")).filter((path) => !path.includes(`${join(MOD, "tests")}`));
const testFiles = walk(join(MOD, "tests"), (name) => name.endsWith(".cs"));
const testText = testFiles.map((path) => readFileSync(path, "utf8")).join("\n");

const findings = [];
const floors = [];
for (const path of productionFiles) {
  const source = readFileSync(path, "utf8");
  const relativePath = relative(MEASURED_ROOT, path).replaceAll("\\", "/");
  for (const match of source.matchAll(FLOOR)) floors.push(`${relativePath}:${match[1]}`);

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
  const source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const blocks = source.split(/\n\s*\[(?:Fact|Theory)\]\n/u);
  for (const block of blocks.slice(1)) testCases.push({ path, block });
}
const hasRestartCase = testCases.some(({ block }) => CLOCK.test(block) && APPLIES_A_FRAME.test(block));
if (floors.length > 0 && !hasRestartCase) {
  findings.push(
    `a generation floor (${floors.join(", ")}) has no restart case: no test feeds a frame whose generation comes from a clock`,
  );
}

const summary = {
  gate: "generation_restart_cases/v1",
  status: findings.length === 0 ? "passed" : "failed",
  examined: { productionFiles: productionFiles.length, testFiles: testFiles.length, testCases: testCases.length, floors: floors.length },
  floors,
  findings,
};

if (floors.length === 0) {
  console.log(
    JSON.stringify({
      gate: "generation_restart_cases/v1",
      status: "blocked",
      reason: "population_empty",
      examined: summary.examined,
    }),
  );
  process.exitCode = 2;
} else if (findings.length > 0) {
  for (const finding of findings) console.error(finding);
  console.log(JSON.stringify(summary));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify(summary));
}
