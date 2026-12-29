/**
 * `pnpm mutate:host-protocol` - the mutation experiment over `host/src/extensions/stardew/bridge/protocol-frame-diagnostics.ts`.
 *
 * WHAT IT MUTATES, AND WHY THE COMPILED FILE. The Host's tests run against `host/dist-test/*.js` (the emitted graph), so
 * that is what the experiment mutates: a mutant in `dist-test` is a mutant the suite actually executes. `pnpm --filter
 * @gamebuddy/companion-host build:test` produces it.
 *
 * BOTH SUITES, because one was not enough. `protocol-frame-diagnostics.test.js` imports `./protocol.js`, which is the
 * module that calls into the mutated file - running the diagnostics test alone scored 23.20%, and the gap was the tests
 * that reach the same functions through the protocol surface.
 *
 * THE CONFIG IS A WHITELIST, and that is the other half of the lesson. A blacklist of directories left `.claude`,
 * `.live-runs` and `node_modules` in the sandbox copy, so Stryker tried to copy 59,100 files and hit `EPERM` on an NTFS
 * directory junction - which read as "sandbox permissions" and was a configuration error. `["**", "!host/dist-test/*.js",
 * …]` copies what the run needs and nothing else, INCLUDING the JSON the tests read at run time
 * (`protocol/bridge-v1.schema.json`) - the first whitelist attempt omitted it and the dry run failed with `ENOENT`.
 *
 * `StringLiteral` is excluded, and the score is reported over the behavioural mutators only: the file is a validator whose
 * branches each produce a diagnostic message, so every message is a mutant, and a suite that asserts the CODE rather than
 * the sentence cannot kill them. Excluding them measures what the suite actually pins.
 *
 * WHY A RUNNER. `@stryker-mutator/core` is deliberately NOT a dependency of this workspace - it is a measurement tool, and
 * installing it next to the product would make `pnpm install` heavier for everyone. The runner looks for it where it was
 * installed for the experiment (`STRYKER_CORE` or `.tmp/stryker/node_modules`), and refuses with exit 2 and a named reason
 * when it is absent rather than reporting a score it did not measure.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const CONFIG = join(REPO, "tools", "mutation", "js-stryker.config.json");
const CANDIDATES = [
  process.env.STRYKER_CORE,
  join(REPO, ".tmp", "stryker", "node_modules", "@stryker-mutator", "core", "bin", "stryker.js"),
].filter((candidate) => typeof candidate === "string" && candidate.length > 0);

const stryker = CANDIDATES.find((candidate) => existsSync(candidate));
if (stryker === undefined) {
  process.stderr.write(
    "mutate:host-protocol: not measured - @stryker-mutator/core is not installed for this experiment.\n" +
      "  install it out of tree:  npm install --prefix .tmp/stryker --no-save @stryker-mutator/core\n" +
      "  or point STRYKER_CORE at its bin/stryker.js\n" +
      "  a mutation experiment that cannot run reports `not measured`, never a score.\n",
  );
  process.exit(2);
}

if (!existsSync(join(REPO, "host", "dist-test", "extensions", "stardew", "bridge", "protocol-frame-diagnostics.js"))) {
  process.stderr.write(
    "mutate:host-protocol: not measured - host/dist-test is absent. Build it first:\n" +
      "  pnpm --filter @gamebuddy/companion-host build:test\n",
  );
  process.exit(2);
}

const run = spawnSync(process.execPath, [stryker, "run", CONFIG], { cwd: REPO, encoding: "utf8", stdio: "inherit" });
if (run.status !== 0) {
  process.stderr.write(`mutate:host-protocol: the experiment failed with exit ${String(run.status)}\n`);
  process.exit(run.status ?? 1);
}

const reportPath = join(REPO, "tools", "mutation", "reports", "js-frame-diagnostics.json");
if (!existsSync(reportPath)) {
  process.stderr.write("mutate:host-protocol: the run produced no JSON report, so no score can be claimed\n");
  process.exit(1);
}
const parsed = JSON.parse(readFileSync(reportPath, "utf8"));
const mutants = Object.values(parsed.files).flatMap((entry) => entry.mutants);
const count = (status) => mutants.filter((mutant) => mutant.status === status).length;
const executed = mutants.length - count("Ignored");
const detected = count("Killed") + count("Timeout");
process.stdout.write(
  `mutate:host-protocol: ${String(mutants.length)} mutants · executed ${String(executed)} · killed ${String(count("Killed"))} · ` +
    `timeout ${String(count("Timeout"))} · survived ${String(count("Survived"))} · ignored ${String(count("Ignored"))} · ` +
    `score ${((detected / Math.max(executed, 1)) * 100).toFixed(2)}%\n`,
);
