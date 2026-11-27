import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bindWindowsStaleLockReclaimer } from "../../../path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../../../windows-stale-lock-reclaimer/index.js";
import { StardewPlayerSettingsStore } from "../stardew-player-settings.js";
import {
  prepareMaterializedAiClientFixture,
  temporaryRoots,
} from "./stardew-private-bootstrap-composer.test-fixtures.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

test.afterEach(async () => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

test("the player's chosen WindowMode reaches the staged AI-client config", async () => {
  const fixture = await prepareMaterializedAiClientFixture({}, async (runtimeRoot) => {
    await new StardewPlayerSettingsStore(runtimeRoot).update(0, {
      deniedActionFamilies: [],
      advanceDayMinimumOnlineFarmers: 1,
      windowMode: "background",
    });
  });
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const config = JSON.parse(
    await readFile(join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(config.WindowMode, "background");
});
