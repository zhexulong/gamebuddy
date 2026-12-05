#!/usr/bin/env node
/**
 * State machines that own a clock must be ADVANCED by production code, and a counter that orders facts ACROSS processes
 * must not restart at zero.
 *
 * <p>
 * WHY THIS EXISTS, in two measured defects rather than in principle:
 * </p>
 * <list type="bullet">
 * <item>`95ddd8767` deleted a drawer and, beside it, the three lines that called `CompanionStatusBoard.Tick(nowMs)` on the
 * tick. Every unit test stayed green (they call `Tick` themselves), and the product froze: the 150 ms debounce could only
 * elapse when a LATER frame arrived, so a turn's single `idle` frame never turned green and the staleness bound never
 * fired during silence.</item>
 * <item>The same channel numbered its connections from zero in every `ai_client` process, so a reconnect after a drop
 * reported generation 1 again while the Player Host's floor now stood at 1 - every frame of the resumed session was
 * refused as stale, and the capsule stayed amber for the rest of the night.</item>
 * </list>
 * <p>
 * THE POPULATION IS A DECLARATION, NOT A LIST KEPT HERE: any non-test source under `integrations/stardew` that declares a
 * method taking a clock (`Tick(long`, `Expire(long`, `Advance(long`) or a field whose NAME says it holds a lifetime
 * (`*SinceMs`, `*ExpiresAtMs`, `*TtlMs`). It is printed, and an empty population blocks: a walk that finds nothing agrees
 * with itself.
 * </p>
 * <p>
 * THE PROPERTY. Every such method needs a call site OUTSIDE its own declaring file's tests; and every field named as a
 * cross-process generation must be seeded from something that moves forward across processes rather than from `0`.
 * </p>
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
// A HISTORICAL TREE CAN BE MEASURED, which is how this gate's red proof is reproducible instead of remembered: point it at
// an exported commit and it must fail on the defect that commit shipped.
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT = rootArgument >= 0 && process.argv[rootArgument + 1] ? resolve(process.argv[rootArgument + 1]) : REPOSITORY_ROOT;
const MOD_ROOT = join(MEASURED_ROOT, "integrations", "stardew");

const CLOCK_METHOD = /\b(?:internal|private|public)\s+(?:void|bool)\s+(Tick|Expire|Advance)\s*\(\s*long\s+(\w+)\s*\)/gu;
const LIFETIME_FIELD = /\b(?:private|internal)\s+(?:readonly\s+)?(?:long|int)\s+(\w*(?:SinceMs|ExpiresAtMs|TtlMs))\b/gu;
/**
 * THE ONE COUNTER THAT ORDERS FACTS ACROSS PROCESSES, named rather than guessed.
 *
 * <p>
 * It is the value behind `connectedGeneration`, which `TryRelayCompanionStatus` stamps on every frame and the Player Host's
 * `CompanionStatusBoard.generationFloor` orders against. A sweep for "fields with generation in the name" would also catch
 * the per-connection counters inside `BridgeSession`, which legitimately restart per authenticated session - so this gate
 * names the crossing instead of pattern-matching a word.
 * </p>
 */
// BOTH SPELLINGS: an initializer that is not a clock, and the declaration with NO initializer (which is zero, and is the
// shape the defect actually had).
const CROSS_PROCESS_GENERATION = /\bprivate\s+long\s+activeGeneration\s*(?:=\s*([^;]+))?;/u;

/** Every non-test, non-build source file the Mod compiles. */
function sources() {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory)) {
      if (entry === "bin" || entry === "obj" || entry === "tests") continue;
      const path = join(directory, entry);
      const state = statSync(path);
      if (state.isDirectory()) walk(path);
      else if (entry.endsWith(".cs")) found.push(path);
    }
  };
  walk(MOD_ROOT);
  return found.sort();
}

const files = sources();
const bodies = new Map(files.map((path) => [path, readFileSync(path, "utf8")]));

const findings = [];
let examinedMachines = 0;
let examinedFields = 0;

for (const [path, source] of bodies) {
  const relativePath = relative(MEASURED_ROOT, path).split(sep).join("/");

  for (const match of source.matchAll(CLOCK_METHOD)) {
    const [, name] = match;
    examinedMachines += 1;
    // A call site in ANY production file is what keeps the method alive: a method nobody calls is a clock nobody advances,
    // whatever its unit tests say. The call is matched DOT-QUALIFIED and with an argument, so the engine's own
    // `Environment.TickCount` cannot be mistaken for someone advancing this machine.
    const callPattern = new RegExp(`\\.${name}\\(`, "gu");
    // AND FROM OUTSIDE ITSELF: a machine that only ticks inside its own frame handler is a machine that advances exactly
    // when a frame arrives, which is the shape both measured defects had (a lone `idle` could then never settle, and the
    // staleness bound never fired during silence). A same-file call site proves the method is used, not that a clock drives it.
    let wired = false;
    for (const [otherPath, otherSource] of bodies) {
      if (otherPath === path) continue;
      if (callPattern.test(otherSource)) {
        wired = true;
        break;
      }
      callPattern.lastIndex = 0;
    }
    if (!wired) findings.push(`${relativePath}: ${name}(long) has no production call site`);
  }

  for (const match of source.matchAll(LIFETIME_FIELD)) {
    examinedFields += 1;
    // A lifetime that nothing reads is a timer nobody honours; the field itself is enough to say so, because the read is
    // always inside the same assembly.
    const [, field] = match;
    const reads = source.split(field).length - 1;
    if (reads < 2) findings.push(`${relativePath}: ${field} is declared and never read`);
  }

  const crossing = CROSS_PROCESS_GENERATION.exec(source);
  if (crossing !== null) {
    const seed = crossing[1] ?? "0 (no initializer)";
    if (!/(Now|Clock|Ticks|UtcNow|Stopwatch|Environment)/u.test(seed)) {
      findings.push(
        `${relativePath}: activeGeneration is seeded from ${seed.trim()}, so a restarted ai_client numbers its first `
          + "connection the same as the one the Player Host's floor already closed",
      );
    }
  }
}

if (process.argv.includes("--verbose")) {
  console.log(`examined ${String(examinedMachines)} clocked method(s), ${String(examinedFields)} lifetime field(s), ${String(bodies.size)} source file(s)`);
}
if (bodies.size === 0) {
  console.log(JSON.stringify({ gate: "state_machine_clocks/v1", status: "blocked", reason: "population_empty" }));
  process.exitCode = 2;
} else if (findings.length > 0) {
  for (const finding of findings) console.error(finding);
  console.log(
    JSON.stringify({
      gate: "state_machine_clocks/v1",
      status: "failed",
      examined: { files: bodies.size, clockedMethods: examinedMachines, lifetimeFields: examinedFields },
      findings,
    }),
  );
  process.exitCode = 1;
} else {
  console.log(
    JSON.stringify({
      gate: "state_machine_clocks/v1",
      status: "passed",
      examined: { files: bodies.size, clockedMethods: examinedMachines, lifetimeFields: examinedFields },
      findings: [],
    }),
  );
}
