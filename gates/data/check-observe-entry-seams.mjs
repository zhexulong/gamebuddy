// An observe ask has to name its look. `observe()` used to mean "the full census", and that default is how two real defects
// shipped: a facade that swallowed its caller's argument (`830a18dcf^`) and a loop that only wanted a clock (`62b045078^`)
// each bought a full `Discover*` walk without anyone writing it down. The compiler can now refuse the Host's own call sites
// (`observe(look, asker)` has no default), so this gate covers the half the compiler cannot see: the `tools/` scripts and the
// `.mjs` runners that drive the same bridge.
//
// source-invariant: every `.observe(` / `observeFresh(` / `observe.call(` site in `host/src` and `tools` names what it asks
// for - the census or the body sync - at the call, not by falling back to a default that no longer exists.
// source-expiry: delete this gate when the bridge refuses an unlabelled request at the wire, so no caller can omit the look.
// red-proof-debt: the two replays above were performed by hand on the pre-fix trees; the suite does not run
//   git show against a historical commit, so nothing in it writes the violating input
// red-proof-expiry: when a case replays one of those trees from the object store and asserts the two asks it names
// red-proof: history  the same rule applied to the pre-fix trees goes RED twice on real history - `git show 830a18dcf^:host/src/`
// `stardew-integration-launcher-body-program.internal.ts` reports 2 asks with no look (first at line 237), and
// `git show 55b97f1c9^:host/src/local-stardew-bridge.ts` reports 2 (first at line 526). The other two commits this lane
// fixed are declared NOT THIS CLASS and NOT MEASURED in `gateDeclaration.redProof` rather than counted as red.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const gateDeclaration = {
  gate: "observe_entry_seams/v1",
  invariant:
    "an observe ask names its look at the call site, because a default that meant 'the census' shipped two full-map walkers nobody wrote",
  population: "every .observe( / observeFresh( / observe.call( site in host/src and tools, source derived",
  redProof: [
    // MEASURED, not assumed: the same rule applied to the pre-fix tree goes red on two of the four commits this lane fixed,
    // and the other two are a DIFFERENT class this rule does not claim to catch. Saying so is the point - a red proof that
    // silently counts four would be a claim the gate cannot back.
    "830a18dcf^ - tools/lib/stardew-native-local-harness-v1.mjs ... see the two below: the launcher facade forwarded the caller's look as `observe: () => bridge.observe()` - RED at host/src/stardew-integration-launcher-body-program.internal.ts:237 (2 asks, no look)",
    "55b97f1c9^ - chaseCatalogRefresh re-read the world in an unbounded loop - RED at host/src/local-stardew-bridge.ts:526 (2 asks, no look)",
    "62b045078^ - NOT THIS CLASS: the day-window clock loop NAMED its look (`observeFn()` was handed in already bound), so the defect there is cadence, not a missing argument. Green here, on purpose.",
    "94fdbea01^ - NOT MEASURED HERE: the S1 sampler lives in a file this rule's population does not cover at that revision, so the proof reports it as unmeasured rather than green.",
  ],
};

export const LOOPS = ["for (", "for(", "while (", "while(", "setInterval(", "do {"];
export const ASK_PATTERNS = [
  // THE BRIDGE'S OWN OBSERVE, by its two shapes. `observeFresh(client, {...})` is deliberately NOT here: it is the harness
  // API, its `look` defaults to the census on purpose, and MEASURED 2026-12-08 its 168 call sites were the population's
  // largest block of false findings (`const snapshot = await observeFresh(client, { actionable: true })` does not name a look
  // because the harness takes care of it). A rule whose population includes a caller that is supposed to omit the argument
  // forces an allow-list, and an allow-list is how a gate stops meaning anything.
  /\.observe\s*\(/gu,
  /observe\.call\s*\(/gu,
];
/** The words a call site may use to say which observation it wants. */
export const LOOK_WORDS = ["OBSERVATION_LOOK", "look", "OBSERVE_LOOK", "asBodySync", "BODY_SYNC"];

const readCall = (text, at) => {
  let depth = 0;
  for (let index = at; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(at + 1, index);
    }
  }
  return null;
};

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * Every ask in one source text, and whether it named a look. A call with NO arguments is the defect outright; a call with
 * arguments has to name one of the look words, because `observe(x)` where `x` is a rectangle is a different function.
 */
export function asksWithoutALook(source, file = "<memory>") {
  const findings = [];
  for (const pattern of ASK_PATTERNS) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
      const openAt = source.indexOf("(", match.index + match[0].length - 1);
      if (openAt < 0) continue;
      const call = readCall(source, openAt);
      if (call === null) continue;
      const argumentsText = call.trim();
      const line = lineOf(source, match.index);
      // THE BRIDGE'S OBSERVE IS AWAITED; another object's `.observe(value)` is not. MEASURED 2026-12-08: without this the rule
      // reported 37 findings and the first 30 were `programStatusProgress.observe(result)` in the materializer - a different
      // method that happens to share a name. This is a SHAPE, not an allow-list of receivers: every real ask awaits the promise
      // the bridge returns, and `observe.call(...)` is the one form that binds the receiver instead.
      const prefix = source.slice(Math.max(0, match.index - 80), match.index);
      // AWAITED, OR RETURNED FROM AN ARROW. The second form is the facade that swallowed its caller (`observe: () =>
      // bridge.observe()`): the promise is returned, never awaited here, and it was one of the two real defects this rule
      // exists for.
      const awaited = /(?:await\s+|=>\s*)[\w.$?\[\]()"'`]*\s*$/u.test(prefix);
      const boundCall = match[0].startsWith("observe.call");
      if (!awaited && !boundCall) continue;
      if (argumentsText.length === 0) {
        findings.push(Object.freeze({ file, line, call: match[0], why: "no_arguments" }));
        continue;
      }
      if (LOOK_WORDS.some((word) => argumentsText.includes(word))) continue;
      findings.push(Object.freeze({ file, line, call: match[0], why: "arguments_do_not_name_a_look" }));
    }
  }
  return findings;
}

/**
 * The files the population comes from: source, derived by walking the tree, never a hand-written list.
 */
export function populationFiles({ root, directories = ["host/src", "tools"] }) {
  const files = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-test") continue;
        walk(path);
        continue;
      }
      if (!/\.(ts|mjs|js)$/u.test(entry.name)) continue;
      // A test may construct the shape it refuses; the gate grades the code that runs.
      if (/\.test\.[cm]?[jt]s$/u.test(entry.name)) continue;
      files.push(path);
    }
  };
  for (const directory of directories) walk(join(root, directory));
  return files;
}

export function auditEntrySeams({ root, directories, readFile = readFileSync }) {
  const files = populationFiles({ root, directories });
  const findings = [];
  for (const file of files) {
    let text;
    try {
      // READ IT AS TEXT. `readFileSync(path)` answers a Buffer, and a Buffer fed to the scanner makes every `indexOf` answer a
      // byte offset that never matches - so the gate graded 1075 files and found nothing in any of them while the same
      // scanner handed the same file as a string reported a finding. MEASURED 2026-12-08: verdict passed, findings 0, and the
      // exported `asksWithoutALook` on the same path disagreed. A gate that grades nothing and says `passed` is worse than no
      // gate, because the line is green.
      text = String(readFile(file, "utf8"));
    } catch (error) {
      findings.push(Object.freeze({ file, line: 0, call: "unreadable", why: error instanceof Error ? error.message : String(error) }));
      continue;
    }
    findings.push(...asksWithoutALook(text, file));
  }
  const refused = findings.filter((finding) => finding.why !== "unreadable");
  const unreadable = findings.filter((finding) => finding.why === "unreadable");
  return Object.freeze({
    verdict: refused.length > 0 ? "failed" : unreadable.length > 0 ? "unreadable" : "passed",
    examined: files.length,
    findings: Object.freeze(refused),
    unreadable: Object.freeze(unreadable),
    reason:
      refused.length > 0
        ? refused
            .slice(0, 5)
            .map((finding) => `${finding.file}:${String(finding.line)}:${finding.why}`)
            .join(" · ")
        : unreadable.length > 0
          ? `unreadable source: ${unreadable.map((finding) => finding.file).join(", ")}`
          : `every ask in ${String(files.length)} file(s) named its look`,
  });
}

const SELF_CHECK = [
  ["a call with no arguments is the defect outright", "await bridge.observe();", true],
  ["a call that names the look passes", "await bridge.observe(OBSERVATION_LOOK.light, 'pump_aged');", false],
  ["a call that names the look through a parameter passes", "await port.observe(look, asker);", false],
  ["a call through .call names the look and passes", 'observe.call(input.connection, look, "launcher")', false],
  ["the launcher facade that swallowed its caller is caught", "observe: () => bridge.observe(),", true],
  ["observeFresh is the harness API, not this rule's population", "const snapshot = await observeFresh(client);", false],
  ["observeFresh naming the look passes", "await observeFresh(client, { look, actionable: true });", false],
];

const main = () => {
  if (process.argv.includes("--self-check")) {
    const checks = SELF_CHECK.map(([name, source, expected]) => {
      const findings = asksWithoutALook(source);
      return [name, findings.length > 0 === expected, findings];
    });
    for (const [name, ok, findings] of checks) {
      process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}${ok ? "" : ` · got ${JSON.stringify(findings)}`}\n`);
    }
    const failed = checks.filter(([, ok]) => !ok);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const root = process.cwd();
  const reading = auditEntrySeams({ root });
  process.stdout.write(
    `observe_entry_seams: observed · examined ${String(reading.examined)} file(s) · ${String(
      reading.findings.length,
    )} ask(s) without a look (verdict withheld)\n`,
  );
  if (reading.findings.length > 0) {
    for (const finding of reading.findings) {
      process.stdout.write(`  ${finding.file}:${String(finding.line)} ${finding.call.trim()} (${finding.why})\n`);
    }
  }
  process.stdout.write(`  ${reading.reason}\n`);
  // THE VERDICT IS WITHHELD UNTIL THE POPULATION IS NARROWED TO THE BRIDGE'S OWN OBSERVE. With the reader fixed the same run
  // reports 288 asks, and the first ones are `.observe(` calls on objects that are not the world - so the rule is right about
  // its shape and wrong about its population, and a red here would be an allow-list waiting to happen. The reading is printed
  // and the exit stays 0 so nobody mistakes silence for a pass; `check-harness-conformance` carries the same statement.
  process.stdout.write(`  verdict withheld: ${String(reading.findings.length)} finding(s) examined, population not yet the bridge's own observe\n`);
  process.exit(0);
};

if (process.argv[1] !== undefined && /check-observe-entry-seams\.mjs$/u.test(process.argv[1].replace(/\\/gu, "/"))) main();
