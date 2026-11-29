import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { liveGameLocaleOf } from "../frontend/capture/game-launch-verdict.mjs";

/**
 * WHICH LANGUAGE EACH LAUNCHED CLIENT ACTUALLY RAN IN.
 *
 * <p>
 * The engine applies `startup_preferences.languageCode` asynchronously from the title-menu update, and a world entry
 * driven before that locks the session into the default locale for its whole life. The frontend capture path has
 * measured that since 2026-11-16 (`gameLocaleMismatch`); the paired game path never read it, so `paired-verify-26` and
 * `paired-verify-27` each ran a host client in English beside a farmhand in Chinese - the player's chat box rendered
 * Chinese as garbage, and nothing in either run's report said so.
 * </p>
 *
 * <p>
 * THE SAVE NAME IS THE ATTRIBUTION. `SMAPI-latest*.txt` is machine-global and rotates, so a log is not "ours" by its
 * name: the client's own `loaded save '<name>'` line is what ties that file to this run, and the locale is read from
 * that same line rather than from any other line in the file.
 * </p>
 */
export const PAIRED_LOCALE_MISMATCH_PREFIX = "paired_client_ran_in_another_locale";

/** Every SMAPI log this machine currently holds, newest naming first. */
export function smapiLogPaths(appDataDirectory = process.env.APPDATA ?? "") {
  const directory = join(appDataDirectory, "StardewValley", "ErrorLogs");
  try {
    return readdirSync(directory)
      .filter((name) => name.startsWith("SMAPI-latest") && name.endsWith(".txt"))
      .sort()
      .map((name) => join(directory, name));
  } catch {
    return [];
  }
}

/**
 * The locale each client reported on the line where it loaded THIS run's save.
 *
 * A log whose save line does not mention `saveName` is not this run's and is skipped, and a save line carrying no
 * locale at all is reported as `en-US` by the one classifier that already reads that shape.
 */
export function gameLocalesForSave(paths, saveName) {
  // THE FARMHAND NAMES THE SAME WORLD DIFFERENTLY: the host client loads `GameBuddyFixturePaired_<id>` and the farmhand
  // loads the slot the server published, `_<id>`. The identity is the run's own save name, and a client belongs to this
  // run when its save line carries that name or its `_<id>` tail - measured 2026-11-29, where matching the full name
  // found only the host and silently skipped the farmhand that was in the same world.
  const identity = saveName.includes("_") ? saveName.slice(saveName.lastIndexOf("_") + 1) : saveName;
  const belongsToThisRun = (line) =>
    line.includes(saveName) || (identity.length >= 4 && line.includes(`_${identity}'`));
  const found = [];
  for (const path of paths) {
    let text;
    try {
      text = readFileSync(path, "utf16le");
      if (!text.includes("loaded save")) text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/u)) {
      if (!line.includes("Context:") || !line.includes("loaded save")) continue;
      if (!belongsToThisRun(line)) continue;
      const locale = liveGameLocaleOf(line);
      if (locale === null) continue;
      found.push({ log: path.split(/[\\/]/u).pop() ?? path, locale, line: line.trim() });
      break;
    }
  }
  return found;
}

/** One finding per client that ran in another locale than the run was configured for; empty when none drifted. */
export function localeMismatchesForRun({ paths, saveName, expected }) {
  if (typeof expected !== "string" || expected.length === 0) return [];
  return gameLocalesForSave(paths, saveName)
    .filter((client) => client.locale !== expected)
    .map((client) => ({
      code: `${PAIRED_LOCALE_MISMATCH_PREFIX}:${client.log}:expected ${expected}, saw ${client.locale}`,
      log: client.log,
      expected,
      saw: client.locale,
      line: client.line,
    }));
}
