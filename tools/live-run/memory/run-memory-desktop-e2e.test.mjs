import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runMemoryDesktopRealE2E } from "./run-memory-desktop-e2e.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const requireFromDialogueWeb = createRequire(join(REPO_ROOT, "dialogue-web", "package.json"));

test("D8 real desktop Memory & SharedPremises E2E drives create, edit, lock, pause, reload, archive, and backup export against real Host", async (t) => {
  let chromium;
  try {
    ({ chromium } = requireFromDialogueWeb("playwright"));
  } catch {
    t.skip("Playwright package not installed in this environment");
    return;
  }
  if (!existsSync(chromium.executablePath())) {
    t.skip("Playwright Chromium executable not installed in this environment");
    return;
  }
  const result = await runMemoryDesktopRealE2E();
  assert.equal(result.ok, true);
  assert.ok(result.sharedPremisesRevision >= 3);
  assert.ok(result.backupAuthorities >= 1);
  assert.ok(typeof result.backupFilename === "string" && result.backupFilename.endsWith(".json"));
  assert.ok(result.backedUpMemoryCount >= 1);
  assert.equal(result.backedUpSharedPremisesVerified, true);
});
