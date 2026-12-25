#!/usr/bin/env node
/**
 * Did every client this paired run launched actually run in the locale the run was configured for?
 *
 * <p>
 * The engine applies `startup_preferences.languageCode` asynchronously from the title-menu update, and a world entry
 * driven before that locks the session into the default locale for its whole life. `paired-verify-26` and
 * `paired-verify-27` each ran the host client in English beside a farmhand in Chinese, so the player's chat box drew
 * Chinese as garbage and nothing in either report said so.
 * </p>
 *
 * <p>
 * THE RUN'S OWN ARTIFACT NAMES THE WORLD. `SMAPI-latest*.txt` is machine-global and rotates, so the save slot is read
 * from the run's farmhand manifest (`observedSaveSlot`) and only lines carrying that slot are attributed to it.
 * </p>
 *
 * Usage:
 *   node tools/check-paired-run-locale.mjs --run-root .tmp/paired-verify-27 [--smapi-dir <dir>]
 *
 * Exit: 0 every client agrees with the run's locale, 1 a client drifted (each named), 2 nothing was measured.
 *
 * `--smapi-dir` exists because the default (the machine's `%APPDATA%/StardewValley/ErrorLogs`) is not an input a
 * falsifier can write: without it this reading could only ever be exercised by a real pair of clients, and a gate whose
 * red direction no test can reach is a gate nobody knows still works.
 */
// red-proof: history  `paired-verify-26` and `paired-verify-27`: the host client loaded the save with an empty locale
//   (`locale set to .` -> `en-US`) beside a farmhand in `zh-CN`, so the player's chat box drew Chinese as garbage and
//   neither report carried a line about it -> `paired_client_ran_in_another_locale:SMAPI-latest.txt:expected zh-CN, saw
//   en-US`, exit 1 (tools/check-paired-run-locale.test.mjs, whose fixture logs are those two clients' lines)
// red-proof: inject  a run root whose farmhand manifest has no `observedSaveSlot` -> `status: "not_measured"`, exit 2
//   (tools/check-paired-run-locale.test.mjs)
// source-invariant: the run's farmhand manifest is the only record of which save slot this run loaded, and the SMAPI
//   logs are the only record of the locale each client applied - neither is reachable from a type, so this gate reads
//   those two files and names the slot it attributed to.
// source-expiry: when the launcher writes the clients' locales into the run's own artifacts (one line per client),
//   retire this reader and read that field.
export const gateDeclaration = {
  id: "check-paired-run-locale",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPANION_LOCALE } from "../packages/stardew-tooling/src/companion-locale.mjs";
import { localeMismatchesForRun, smapiLogPaths } from "./live-run/stardew/game-locale-attribution.mjs";

/** What kind of verifier this is, beside the outcome: a per-run reader, not a static gate. */
const GATE_MODE = "per_run_verifier";

const argv = process.argv.slice(2);
const runRootAt = argv.indexOf("--run-root");
const smapiDirAt = argv.indexOf("--smapi-dir");

function report(body, exitCode) {
  // A PROSE SUMMARY BESIDE THE JSON: `check-harness-conformance` reads a report, and a gate whose default run prints only a
  // machine line is `falsifier_signature_missing`.
  console.log(
    `paired run locale examined ${body.examined ?? 0} client log(s) · save ${body.saveSlot ?? "unattributed"} · expected ${COMPANION_LOCALE} · findings ${body.findings?.length ?? 0} · status ${body.status}`,
  );
  // `mode` is what makes this a self-verification REPORT rather than a machine line: `check-harness-conformance` reads
  // an outcome, a population and a mode (or a per-check table) and calls a report without one `falsifier_signature_missing`.
  console.log(JSON.stringify({ ...body, mode: GATE_MODE }));
  process.exitCode = exitCode;
}

if (runRootAt < 0 || argv[runRootAt + 1] === undefined) {
  report(
    { gate: "paired-run-locale", status: "not_measured", examined: 0, findings: [], detail: "usage: --run-root <dir>" },
    2,
  );
} else {
  const runRoot = argv[runRootAt + 1];
  let saveSlot = null;
  try {
    const manifest = JSON.parse(readFileSync(join(runRoot, "session", "stardew-farmhand-manifest.json"), "utf8"));
    saveSlot = typeof manifest.observedSaveSlot === "string" ? manifest.observedSaveSlot : null;
  } catch {
    saveSlot = null;
  }
  if (saveSlot === null) {
    report(
      {
        gate: "paired-run-locale",
        status: "not_measured",
        examined: 0,
        findings: [],
        detail: "the run's farmhand manifest carries no observedSaveSlot, so no SMAPI line can be attributed to it",
      },
      2,
    );
  } else {
    const paths = smapiDirAt < 0 ? smapiLogPaths() : smapiLogPaths(argv[smapiDirAt + 1]);
    const findings = localeMismatchesForRun({ paths, saveName: saveSlot, expected: COMPANION_LOCALE });
    const examined = paths.length;
    const status = findings.length > 0 ? "failed" : examined === 0 ? "not_measured" : "passed";
    report(
      {
        gate: "paired-run-locale",
        examined,
        saveSlot,
        expected: COMPANION_LOCALE,
        findings,
        status,
      },
      status === "failed" ? 1 : status === "passed" ? 0 : 2,
    );
  }
}
