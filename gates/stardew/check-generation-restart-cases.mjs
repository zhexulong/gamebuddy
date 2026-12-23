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
 * red-proof: history  `--root <export of 95ddd8767>` -> `activeGeneration is seeded from 0 (no initializer) and restarts in a new process`; and an injected copy of the current tree whose clock seeding is a constant -> `a generation floor (CompanionStatus.cs:acceptedGeneration) has no restart case` (integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/CompanionStatusBoardFuzzTests.cs)
 */
// source-invariant: The seeding of a cross-process counter and the existence of a restart case in a test body are properties of source text, not of types: a `long` counts from zero and a test file's contents are not part of any compiled contract.
// source-expiry: when the generation is injected from the Coordinator as an authenticated attachment generation, so no sender-side seeding rule exists to check
export const gateDeclaration = {
  id: "check-generation-restart-cases",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT =
  rootArgument >= 0 && process.argv[rootArgument + 1]
    ? join(process.cwd(), process.argv[rootArgument + 1])
    : REPOSITORY_ROOT;

/** A field that remembers the generation a receiver already took. */
// THE RECEIVER'S OWN ORDERING STATE, whatever it is called and however it is raised: the accepted generation, the accepted
// rotation, and (while it existed) a floor. Keying only on `*Floor` made the gate go BLOCKED - a population of zero that
// agrees with itself - the moment the dead floor was deleted (measured 2026-12-06).
const FLOOR =
  /\b(?:private|internal)\s+(?:readonly\s+)?(?:long|int|Dictionary<[^>\n]+,\s*(?:long|int)>)\s+(\w*(?:[Gg]eneration|[Ee]poch|[Ss]equence|generationFloor)\w*)\b|\b(?:\w+\.)(StopEpoch|CancelEpoch|Generation|Sequence)\b/gu;
// THE POPULATION IS SCOPED TO THE RECEIVER THAT ORDERS THE STATUS FRAMES, derived from the frame type it mentions rather than
// from a path list: `acceptedGeneration` on the capsule's board and the epoch beside it are what a restarted client must not
// be refused by. Other sequences in this Mod (a navigation observation cursor, a bridge-generation mirror) order different
// things and would otherwise be dragged in by the word "sequence" - measured 2026-12-06, on the first widened attempt.
/** The counter a sender stamps onto a cross-process frame, and how it is seeded. */
const SENDER_COUNTER = /\bprivate\s+long\s+activeGeneration\s*(?:=\s*([^;]+))?;/u;
const CLOCK_SEED = /(Now|Clock|Ticks|UtcNow|Stopwatch|Environment)/u;

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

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
  const productionFiles = walk(MOD, (name) => name.endsWith(".cs")).filter(
    (path) => !path.includes(`${join(MOD, "tests")}`),
  );
  const testFiles = walk(join(MOD, "tests"), (name) => name.endsWith(".cs"));
  // COMMENTS AND STRING LITERALS OUT OF THE TESTS TOO: a `CLOCK` mentioned in a comment or a `CompanionStatusMessage(...)`
  // quoted in one satisfied this gate without a case having been written (measured by review 2026-12-06).
  const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ");
  const testText = testFiles.map((path) => withoutComments(readFileSync(path, "utf8"))).join("\n");

  const findings = [];
  const floors = [];
  for (const path of productionFiles) {
    const source = readFileSync(path, "utf8");
    const rawCode = withoutComments(source);
    const prodCode = rawCode
      .replace(/=>/gu, "  ")
      .replace(/\b[A-Za-z_]\w*<\s*[A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*\s*>/gu, " ");
    const relativePath = relative(root, path).replaceAll("\\", "/");
    for (const match of prodCode.matchAll(FLOOR)) {
      const field = match[1] ?? match[2] ?? "";
      if (field === "") continue;
      const cmp = new RegExp(
        `(?:\\b${escapeRegExp(field)}\\b\\s*(?:<=|<|>=|>)\\s*(?!-?\\d+\\b)[A-Za-z_]|(?<!\\bnew\\s)(?!-?\\d+\\b)[A-Za-z_][\\w.]*\\s*(?:<=|<|>=|>)\\s*(?:this\\.)?(?:\\w+\\.)*\\b${escapeRegExp(field)}\\b)`,
        "u",
      );
      const cmpIndex = prodCode.search(cmp);
      if (cmpIndex < 0) continue;
      const rawCmpIndex = rawCode.search(cmp);
      const beforeCmp = (rawCmpIndex >= 0 ? rawCode : prodCode).slice(
        Math.max(0, (rawCmpIndex >= 0 ? rawCmpIndex : cmpIndex) - 2500),
        rawCmpIndex >= 0 ? rawCmpIndex : cmpIndex,
      );
      const methodMatches = [
        ...beforeCmp.matchAll(/\b(?:internal|private|public)\s+(?:static\s+)?\S+\s+([A-Za-z_]\w*)\s*\(/gu),
      ];
      const enforcerMethod = methodMatches.length > 0 ? methodMatches[methodMatches.length - 1][1] : "";
      if (new RegExp(`Interlocked\\.Exchange\\(\\s*ref\\s+this\\.${escapeRegExp(field)}\\b`, "u").test(prodCode))
        continue;
      const entry = `${relativePath}:${field}:${enforcerMethod}`;
      if (!floors.includes(entry)) floors.push(entry);
    }

    const sender = SENDER_COUNTER.exec(prodCode);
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
  const APPLIES_OR_REJECTS_ORDER =
    /(?:TryApplySemantic|TryPresentCompanionStatus|TryCancel|TryStop|TryAccept|TryValidate\w*|Orders)\s*\(|stale|out_of_order|InvalidInput/u;
  const testCases = [];
  for (const path of testFiles) {
    const source = withoutComments(readFileSync(path, "utf8")).replaceAll("\r\n", "\n");
    // The attribute may open the file, so the split cannot require a newline before it.
    const blocks = source.split(/\[(?:Fact|Theory)\]/u);
    for (const block of blocks.slice(1)) testCases.push({ path, block });
  }
  const hasEpochInterface = productionFiles.some((path) =>
    /\binterface\s+IEpochOrderedReceiver\b/u.test(readFileSync(path, "utf8")),
  );
  const hasReflectionContract = /\btypeof\(\s*IEpochOrderedReceiver\s*\)/u.test(testText);
  const STALE_ORDER_REJECTION = /\b(?:stale|stale_cancel|companion_status_out_of_order|out_of_order|InvalidInput)\b/u;
  for (const floor of floors) {
    const [relativePath, field, enforcerMethod = ""] = floor.split(":");
    const owner = /([A-Za-z0-9_]+)\.cs$/u.exec(relativePath ?? "")?.[1] ?? "";
    const prodSource = readFileSync(join(root, relativePath), "utf8");
    const isEpochStatusReceiver =
      hasEpochInterface &&
      (/\([^)\n]*\bCompanionStatusMessage\b/u.test(prodSource) ||
        /\bclass\s+\w+[^\n{]*\bIEpochOrderedReceiver\b/u.test(prodSource));
    if (isEpochStatusReceiver && !/\bclass\s+\w+[^\n{]*\bIEpochOrderedReceiver\b/u.test(prodSource)) {
      findings.push(
        `a generation receiver (${relativePath}:${field}) does not implement IEpochOrderedReceiver, so the assembly restart contract test does not cover ${owner}`,
      );
      continue;
    }
    const isStatusReceiverFile = /\([^)\n]*\bCompanionStatusMessage\b/u.test(prodSource);
    const matchesEnforcer = (block) =>
      isStatusReceiverFile ||
      enforcerMethod === "" ||
      enforcerMethod.startsWith("TryValidate") ||
      new RegExp(`\\b${escapeRegExp(enforcerMethod)}\\s*\\(`, "u").test(block);
    const namedInContract = testCases.some(
      ({ block }) =>
        CLOCK.test(block) &&
        APPLIES_OR_REJECTS_ORDER.test(block) &&
        matchesEnforcer(block) &&
        (new RegExp(`\\b${escapeRegExp(field)}\\b`, "u").test(block) ||
          (isStatusReceiverFile && owner !== "" && block.includes(owner))),
    );
    const coveredByReflection =
      hasEpochInterface && hasReflectionContract && /\bclass\s+\w+[^\n{]*\bIEpochOrderedReceiver\b/u.test(prodSource);
    const nonStatusFloorCovered =
      !isEpochStatusReceiver &&
      testCases.some(
        ({ block }) =>
          STALE_ORDER_REJECTION.test(block) &&
          matchesEnforcer(block) &&
          new RegExp(`\\b${escapeRegExp(field)}\\b`, "u").test(block),
      );
    if (!(namedInContract || coveredByReflection || nonStatusFloorCovered)) {
      findings.push(
        `a generation floor (${relativePath}:${field}) has no restart case: no test exercises ${enforcerMethod || field} stale/restart ordering for ${owner}`,
      );
    }
  }

  return {
    findings,
    examined: {
      productionFiles: productionFiles.length,
      testFiles: testFiles.length,
      testCases: testCases.length,
      floors: floors.length,
    },
    floors,
  };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`). Guarded, so a test importing `check`
// does not measure the repository and cannot set this process's exit code by being imported.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, examined, floors } = check(MEASURED_ROOT);
  const summary = {
    gate: "generation_restart_cases/v1",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    floors,
    findings,
  };
  if (floors.length === 0) {
    console.log(
      JSON.stringify({ gate: "generation_restart_cases/v1", status: "blocked", reason: "population_empty", examined }),
    );
    process.exitCode = 2;
  } else if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(summary));
  }
}
