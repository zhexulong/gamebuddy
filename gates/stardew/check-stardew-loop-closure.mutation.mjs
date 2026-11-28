#!/usr/bin/env node
/**
 * Mutation checks for the loop-closure gate.
 *
 * Each mutation targets a rule the gate claims to enforce. A mutation that stays
 * GREEN means the rule is not actually load-bearing. A mutation is written to the gate
 * file and restored in a `finally`, which is why the suite is run unmutated first: a
 * checkout with no decompiled source skips every case, and reading that skip as "catch"
 * or "survive" would be a verdict about nothing.
 *
 * red-proof: inject  the private-entry case removed from the loop-closure suite -> `STILL GREEN  M1 treat a private
 *                    entry as callable` + `SOME MUTATIONS SURVIVED`, exit 1; restored -> `all mutations caught`, exit 0
 */
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const GATE = path.join(ROOT, "gates", "stardew", "check-stardew-loop-closure.mjs");
const TEST = path.join(ROOT, "gates", "stardew", "check-stardew-loop-closure.test.mjs");

const MUTATIONS = [
  {
    name: "M1 treat a private entry as callable",
    apply: (src) => src.replace('if (i === 0 && h.vis !== "public")', 'if (false && h.vis !== "public")'),
  },
  {
    name: "M2 ignore realtime-input dependency",
    apply: (src) => src.replace("if (h.rt && !h.terminal)", "if (false && h.rt && !h.terminal)"),
  },
  {
    name: "M3 accept a menu-only terminal",
    apply: (src) => src.replace("if (h.menuOnly)", "if (false && h.menuOnly)"),
  },
  {
    name: "M4 skip a malformed anchor instead of reporting it",
    apply: (src) => src.replace("if (hops.length === 0) throw new Error", "if (false) throw new Error"),
  },
];

async function runTest(cwd) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ["--test", TEST], {
      encoding: "utf8",
      cwd,
      maxBuffer: 32 * 1024 * 1024,
    });
    return { green: true, out: stdout };
  } catch (e) {
    return { green: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

const original = await readFile(GATE, "utf8");
const baseline = await runTest(ROOT);
// The suite publishes its own not-measured verdict when the decompile is absent, and every mutation below would then be
// judged against a run that measured nothing - the shape that reports "caught" or "survived" about no case at all.
if (`${baseline.out}`.includes("loop_closure_not_measured:")) {
  console.log("loop_closure_mutations_not_measured: the suite these mutations are judged against cannot measure here");
  console.log(
    baseline.out
      .trim()
      .split("\n")
      .find((line) => line.includes("loop_closure_not_measured:")),
  );
  process.exitCode = 2;
} else {
  let allCaught = true;
  let caught = 0;
  try {
    for (const m of MUTATIONS) {
      const mutated = m.apply(original);
      if (mutated === original) {
        console.log(`MUTATION-NOT-APPLIED  ${m.name}`);
        allCaught = false;
        continue;
      }
      await writeFile(GATE, mutated);
      const r = await runTest(ROOT);
      if (r.green) {
        console.log(`STILL GREEN           ${m.name}`);
        allCaught = false;
      } else {
        caught += 1;
        const failed = (r.out.match(/^✖ (?!failing)/gm) ?? []).length;
        console.log(`CAUGHT (${failed} failing)   ${m.name}`);
      }
      await writeFile(GATE, original);
    }
    const restored = await runTest(ROOT);
    console.log(restored.green ? "restored -> GREEN (ok)" : "restored -> STILL RED (bad)");
    if (!restored.green) allCaught = false;
    console.log(`mutations examined ${MUTATIONS.length} · applied and caught ${caught}`);
    console.log(allCaught ? "all mutations caught" : "SOME MUTATIONS SURVIVED");
    process.exitCode = allCaught ? 0 : 1;
  } finally {
    await writeFile(GATE, original);
  }
}
