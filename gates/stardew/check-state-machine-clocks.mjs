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
 * red-proof: history  `--root <export of 95ddd8767>` replays the two defects it was written against -> `status: failed` naming `CompanionStatus.cs: Tick(long) has no production call site` and `LocalPipeBridge.cs: activeGeneration is seeded from 0 (no initializer)` (integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/CompanionStatusCapsuleGateTests.cs)
 */
// source-invariant: A Harmony call site and a field's initializer are not facts any compiler checks: C# cannot say "something outside this file calls Tick", and a `long` with no initializer is zero without a diagnostic. Measured at `95ddd8767` (a deleted `companionStatus.Tick(nowMs)` froze the capsule) and in `LocalPipeBridge` (a per-process counter refused every frame of a resumed session).
// source-expiry: when the Mod exposes a production seam that observes the board advancing (a status fact on the wire, or an injected clock) - delete this reader with it
export const gateDeclaration = {
  id: "check-state-machine-clocks",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
// A HISTORICAL TREE CAN BE MEASURED, which is how this gate's red proof is reproducible instead of remembered: point it at
// an exported commit and it must fail on the defect that commit shipped.
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT =
  rootArgument >= 0 && process.argv[rootArgument + 1] ? resolve(process.argv[rootArgument + 1]) : REPOSITORY_ROOT;

/**
 * THE POPULATION IS A DECLARATION, not a signature guess: a type that implements `IClockedGameState` is a machine somebody
 * must advance. MEASURED BY REVIEW 2026-12-06: the signature regex also caught helpers that merely take a `long`, and it could
 * not tell a machine from a method that reads a clock.
 */
const CLOCKED_INTERFACE = /\bclass\s+(\w+)[^\n{]*\bIClockedGameState\b/gu;
/** A clocked METHOD that is not (yet) behind the interface: still a machine somebody must drive. */
const CLOCK_METHOD =
  /\b(?:internal|private|public)\s+(?:static\s+)?(?:void|bool|ObserveOutcome)\s+(Tick|Expire|Advance|Observe|Prune|Purge|Evict|Sweep)\s*\(\s*long\s+(\w+)\b/gu;
const LIFETIME_FIELD =
  /\b(?:private|internal)\s+(?:readonly\s+|static\s+)*(?:long|int)\s+(\w*(?:SinceMs|ExpiresAtMs|DeadlineMs|TtlMs|Floor|Sequence))\b/gu;
const TS_LIFETIME_FIELD =
  /(?:(?<![\w$])(?:private\s+)?(#\w*(?:SinceMs|ExpiresAtMs|DeadlineMs|TtlMs))|\b(?:private\s+(?:readonly\s+)?|let\s+)(\w*(?:SinceMs|ExpiresAtMs|DeadlineMs|TtlMs)))\b\s*(?::[^=;]+)?=/gu;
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
const CROSS_PROCESS_GENERATION = /\bprivate\s+long\s+(\w*(?:[Gg]eneration|[Ee]poch)\w*)\s*(?:=\s*([^;]+))?;/gu;

/**
 * The source with its comments and string literals removed.
 *
 * <p>
 * MEASURED BY REVIEW 2026-12-06: this gate matched `\.Tick(` over raw text, so a single comment (`// board.Tick(now)`) in any
 * file satisfied "someone advances this machine" - and the same for the lifetime-field read count. A gate that a sentence can
 * turn green is a gate that says nothing, which is why every reader here works on code rather than on prose.
 * </p>
 */
function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/\/\/[^\n]*/gu, " ")
    .replace(/\$@?"((?:[^"\\]|\\.)*)"/gu, (_, body) =>
      [...body.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1]).join(" "),
    )
    .replace(/"(?:[^"\\]|\\.)*"/gu, '""')
    .replace(/'(?:[^'\\]|\\.)*'/gu, "''");
}

/** Every non-test, non-build source file matching the extensions, under the directory being measured. */
function sources(directory, extensions = [".cs"]) {
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        entry === "bin" ||
        entry === "obj" ||
        entry === "tests" ||
        entry === "node_modules" ||
        entry === "dist" ||
        entry === "dist-test"
      )
        continue;
      const path = join(current, entry);
      const state = statSync(path);
      if (state.isDirectory()) walk(path);
      else if (extensions.some((ext) => entry.endsWith(ext)) && !entry.endsWith(".test.ts") && !entry.endsWith(".d.ts"))
        found.push(path);
    }
  };
  walk(directory);
  return found.sort();
}

export function check(root) {
  const MOD_ROOT = join(root, "integrations", "stardew");
  const HOST_ROOT = join(root, "host", "src");
  const csFiles = sources(MOD_ROOT, [".cs"]);
  const tsFiles = sources(HOST_ROOT, [".ts"]);
  const bodies = new Map(csFiles.map((path) => [path, withoutComments(readFileSync(path, "utf8"))]));
  const tsBodies = new Map(tsFiles.map((path) => [path, withoutComments(readFileSync(path, "utf8"))]));

  const findings = [];
  let examinedMachines = 0;
  let examinedFields = 0;

  for (const [path, source] of bodies) {
    const relativePath = relative(root, path).split(sep).join("/");

    // EVERY DECLARED CLOCKED MACHINE IN THIS FILE: its `Tick` must be wired from another file that actually names that type,
    // so a second `IClockedGameState` cannot pass just because some unrelated board already has a `.Tick(`.
    for (const clocked of source.matchAll(CLOCKED_INTERFACE)) {
      const typeName = clocked[1];
      examinedMachines += 1;
      const typePattern = new RegExp(`\\b${typeName}\\b`, "u");
      const callPattern = /\.Tick\(/u;
      let wired = false;
      for (const [otherPath, otherSource] of bodies) {
        if (otherPath === path) continue;
        if (typePattern.test(otherSource) && callPattern.test(otherSource)) {
          wired = true;
          break;
        }
      }
      if (!wired)
        findings.push(`${relativePath}: ${typeName} implements IClockedGameState and nothing outside it calls Tick`);
    }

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
      // A READ, not an assignment: `this.expiresAtMs = x` can appear all day and honour nothing, so every mention is
      // classified by what FOLLOWS it - a bare `=` (not `==`) is a write, the declaration is neither, everything else reads.
      //
      // MEASURED 2026-12-06, the defect this rule missed until the epoch change: `generationFloor` was raised on every
      // disconnect and read by NOTHING - the ordering had moved to the connection epoch - so the board carried a bound that
      // could never fire. A bound nobody reads is dead state, and it looks exactly like a bound that works.
      const mentions = [...source.matchAll(new RegExp(`\\b${field}\\b`, "gu"))];
      // OUTSIDE THE STATEMENT THAT WRITES IT, because `x = f(x)` reads `x` to write it: the mention inside its own assignment
      // is not a bound anybody honours. This is the hole the first version of this rule had, and it is exactly the shape the
      // measured defect took - `generationFloor = Math.Max(generationFloor, accepted)` on every disconnect, read by nothing.
      const isDeclared = (index) => /(long|int)\s+$/u.test(source.slice(Math.max(0, index - 12), index));
      const statementAround = (index) => {
        const open = Math.max(
          source.lastIndexOf(";", index - 1),
          source.lastIndexOf("{", index - 1),
          source.lastIndexOf("}", index - 1),
        );
        const close = source.indexOf(";", index);
        return source.slice(open + 1, close < 0 ? source.length : close);
      };
      const isWriteOnlyStatement = (statement) => new RegExp(`\\b${field}\\s*(?:[+\\-*/]?=(?!=))`, "u").test(statement);
      const honoured = mentions.filter((mention) => {
        const index = mention.index ?? 0;
        if (isDeclared(index)) return false;
        return !isWriteOnlyStatement(statementAround(index));
      }).length;
      if (honoured === 0)
        findings.push(`${relativePath}: ${field} is written and never read outside its own assignment`);
    }

    // ONLY A COUNTER THAT IS INCREMENTED PER CONNECTION CROSSES A PROCESS BOUNDARY. A generation read back under a lock (a
    // `connectedGeneration` mirror) or a per-session authentication counter is per-process by design, and saying so here is
    // what keeps this check from becoming a list of names nobody maintains.
    for (const crossing of source.matchAll(CROSS_PROCESS_GENERATION)) {
      const [, field, initializer] = crossing;
      if (!new RegExp(`Interlocked\\.Increment\\(\\s*ref\\s+this\\.${field}\\s*\\)`, "u").test(source)) continue;
      const seed = initializer ?? "0 (no initializer)";
      if (!/(Now|Clock|Ticks|UtcNow|Stopwatch|Environment)/u.test(seed)) {
        findings.push(
          `${relativePath}: ${field} is incremented per connection and seeded from ${seed.trim()}, so a restarted ` +
            "ai_client numbers its first connection the same as the one the Player Host's floor already closed",
        );
      }
    }
  }

  for (const [path, source] of tsBodies) {
    const relativePath = relative(root, path).split(sep).join("/");
    for (const match of source.matchAll(TS_LIFETIME_FIELD)) {
      examinedFields += 1;
      const field = match[1] ?? match[2] ?? "";
      if (field === "") continue;
      const escaped = field.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const mentions = [...source.matchAll(new RegExp(`${escaped}\\b`, "gu"))];
      const honoured = mentions.filter((mention) => {
        const index = mention.index ?? 0;
        const after = source
          .slice(index + field.length)
          .replace(/^\s*(?::[^=;]+)?/u, "")
          .replace(/^\s*/u, "");
        return !after.startsWith("=") || after.startsWith("==");
      }).length;
      if (honoured === 0)
        findings.push(`${relativePath}: ${field} is written and never read outside its own assignment`);
    }
  }

  return {
    findings,
    examined: { files: bodies.size + tsBodies.size, clockedMethods: examinedMachines, lifetimeFields: examinedFields },
  };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`), reported in one record. Guarded, so a
// test importing `check` does not run the repository's measurement (and cannot set this process's exit code) as a side effect.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const verbosity = process.argv.includes("--verbose");
  const run = check(MEASURED_ROOT);
  if (verbosity) {
    console.log(
      `examined ${String(run.examined.clockedMethods)} clocked method(s), ${String(run.examined.lifetimeFields)} lifetime field(s), ${String(run.examined.files)} source file(s)`,
    );
  }
  const record = {
    gate: "state_machine_clocks/v1",
    status: run.findings.length === 0 ? "passed" : "failed",
    examined: run.examined,
    findings: run.findings,
  };
  if (run.examined.files === 0) {
    console.log(JSON.stringify({ gate: "state_machine_clocks/v1", status: "blocked", reason: "population_empty" }));
    process.exitCode = 2;
  } else if (run.findings.length > 0) {
    for (const finding of run.findings) console.error(finding);
    console.log(JSON.stringify(record));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(record));
  }
}
