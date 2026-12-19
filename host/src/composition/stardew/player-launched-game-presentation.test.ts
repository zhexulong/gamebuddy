import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { createPlayerLaunchedGamePresentation } from "./player-launched-game-presentation.js";

test("player-launched game presentation projects an attached companion and honest idle state", async () => {
  const runtimeRoot = await mkdtemp(join(tmpdir(), "gb-player-launched-presentation-"));
  try {
    const manifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
      bootstrapOperationId: "bootstrap",
      authorityGeneration: 1,
    }) as HostDeploymentManifest;
    let live = false;
    const presentation = createPlayerLaunchedGamePresentation({
      manifest,
      readState: () =>
        live
          ? Object.freeze({
              phase: "live",
              attached: true,
              generation: 1,
              connectionStatus: "connected_idle",
              actionAuthority: "active",
              capability: Object.freeze({ status: "published", count: 12 }),
              worldRef: "pl1_example",
              gameSessionId: "session",
              lastReason: "live",
            })
          : Object.freeze({
              phase: "idle",
              attached: false,
              generation: 0,
              connectionStatus: "none",
              actionAuthority: "unavailable",
              capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
              worldRef: null,
              gameSessionId: null,
              lastReason: "idle",
            }),
    });
    const context = { csrfToken: "A".repeat(22), browserSessionExpiresAtMs: Date.now() + 60_000 };
    const idle = await presentation.readGame(context);
    assert.equal(idle.game.attachment.status, "none");
    assert.equal(idle.game.actionAuthority, "unavailable");
    assert.equal(idle.game.capabilitySummary.status, "not_measured");

    live = true;
    const attached = await presentation.readGame(context);
    assert.equal(attached.game.attachment.status, "attached");
    assert.equal(attached.game.attachment.generation, 1);
    assert.equal(attached.game.connectionStatus, "connected_idle");
    assert.equal(attached.game.actionAuthority, "active");
    assert.equal(attached.game.selectedWorld, "pl1_example");
    assert.deepEqual(attached.game.capabilitySummary, { status: "published", count: 12 });
    assert.deepEqual(attached.game.prerequisites, { status: "met", detectedGame: "Stardew Valley" });
    presentation.close();
  } finally {
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
