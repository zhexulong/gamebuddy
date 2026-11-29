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
 *   node tools/check-paired-run-locale.mjs --run-root .tmp/paired-verify-27
 *
 * Exit: 0 every client agrees with the run's locale, 1 a client drifted (each named), 2 nothing to compare.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPANION_LOCALE } from "./lib/companion-locale.mjs";
import { localeMismatchesForRun, smapiLogPaths } from "./live-run/game/game-locale-attribution.mjs";

const argv = process.argv.slice(2);
const runRootAt = argv.indexOf("--run-root");

function report(body, exitCode) {
  console.log(JSON.stringify(body));
  process.exitCode = exitCode;
}

if (runRootAt < 0 || argv[runRootAt + 1] === undefined) {
  report({ gate: "paired-run-locale", status: "not_measured", detail: "usage: --run-root <dir>" }, 2);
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
        detail: "the run's farmhand manifest carries no observedSaveSlot, so no SMAPI line can be attributed to it",
      },
      2,
    );
  } else {
    const paths = smapiLogPaths();
    const findings = localeMismatchesForRun({ paths, saveName: saveSlot, expected: COMPANION_LOCALE });
    const examined = paths.length;
    report(
      {
        gate: "paired-run-locale",
        examined,
        saveSlot,
        expected: COMPANION_LOCALE,
        findings,
        status: findings.length === 0 ? (examined === 0 ? "not_measured" : "passed") : "failed",
      },
      findings.length === 0 ? 0 : 1,
    );
  }
}
