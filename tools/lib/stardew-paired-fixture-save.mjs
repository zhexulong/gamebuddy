/**
 * Restore the clean paired-world fixture template into the machine save root.
 *
 * One implementation for both the paired live loop and the paired-live action
 * gate launcher: a run that mints a binding must start from the clean template,
 * while a run that names an existing binding must not touch the save because
 * the binding and the save are one fact.
 */
import { cpSync, existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PAIRED_TEMPLATE_SAVE_NAME = "GameBuddyFixtureNavigation_447088730";

export const DEFAULT_PAIRED_TEMPLATE_DIR = join(
  fileURLToPath(new URL("../../", import.meta.url)),
  "fixtures",
  "stardew",
  "templates",
  PAIRED_TEMPLATE_SAVE_NAME,
);

export function restoreCleanPairedFixtureSave({
  saveName,
  templateDir = DEFAULT_PAIRED_TEMPLATE_DIR,
  savesRoot = join(process.env.APPDATA ?? "", "StardewValley", "Saves"),
  templateSaveFileName = PAIRED_TEMPLATE_SAVE_NAME,
} = {}) {
  if (typeof saveName !== "string" || !/^GameBuddyFixture[A-Za-z0-9_-]{1,96}$/u.test(saveName))
    throw new Error(`invalid_paired_save_name:${String(saveName)}`);
  if (typeof savesRoot !== "string" || savesRoot.length === 0) throw new Error("paired_saves_root_missing");
  if (!existsSync(templateDir)) throw new Error(`paired_template_save_missing:${templateDir}`);
  const destination = join(savesRoot, saveName);
  rmSync(destination, { recursive: true, force: true });
  cpSync(templateDir, destination, { recursive: true, force: true });
  const copiedMain = join(destination, templateSaveFileName);
  const expectedMain = join(destination, saveName);
  if (saveName !== templateSaveFileName && existsSync(copiedMain)) renameSync(copiedMain, expectedMain);
  if (!(existsSync(expectedMain) && existsSync(join(destination, "SaveGameInfo"))))
    throw new Error(`paired_template_restore_incomplete:${destination}`);
  return destination;
}
