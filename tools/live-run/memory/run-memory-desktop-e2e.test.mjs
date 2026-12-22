import assert from "node:assert/strict";
import test from "node:test";
import { runMemoryDesktopRealE2E } from "./run-memory-desktop-e2e.mjs";

test("D8 real desktop Memory & SharedPremises E2E drives create, edit, lock, pause, reload, archive, and backup export against real Host", async () => {
  const result = await runMemoryDesktopRealE2E();
  assert.equal(result.ok, true);
  assert.ok(result.sharedPremisesRevision >= 3);
  assert.ok(result.backupAuthorities >= 1);
  assert.ok(typeof result.backupFilename === "string" && result.backupFilename.endsWith(".json"));
  assert.ok(result.backedUpMemoryCount >= 1);
  assert.equal(result.backedUpSharedPremisesVerified, true);
});
