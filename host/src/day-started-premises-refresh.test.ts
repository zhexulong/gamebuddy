import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";

import { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { createRuntimeWithFixedToolsCore, type CompanionIdentity } from "./runtime-core.internal.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "./shared-premises-store.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const roots: string[] = [];
process.once("exit", () => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Disposable test root.
    }
  }
});

test("day_started refreshes systemPrompt preamble ONLY when reflect settled AND premises changed", async () => {
  const root = await canonicalTestRoot("gb-day-refresh-");
  roots.push(root);
  const identity: CompanionIdentity = Object.freeze({
    continuityId: "continuity_day_refresh",
    playerId: "player_day_refresh",
    saveId: "save_day_refresh",
    worldId: "world_day_refresh",
    companionId: "companion_day_refresh",
  });

  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_refresh",
    undefined,
    "game",
  );

  try {
    await writeIdentityProfile(runtime.paths.identityProfilePath, DEFAULT_IDENTITY_PROFILE);
    const store = new SharedPremisesStore(sharedPremisesStorePath(runtime.paths.runtimeCwd));
    await store.applyHistorianUpdate(identity.saveId!, {
      premisesText: "刚搬来那两天各自忙各自的，昨晚一起吃过防风草汤。",
      canonicalEvidenceIds: ["world_fact:wf_soup"],
      latestEvidenceAtMs: 1_000,
      writtenAtTotalDays: 2,
    });

    // Unsettled reflect must defer cleanly without altering prompt.
    const deferred = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: false,
    });
    assert.deepEqual(deferred, { refreshed: false, reason: "deferred_reflect_unsettled" });
    assert.equal(runtime.session.systemPrompt.includes("刚搬来那两天各自忙各自的"), false);

    // Settled reflect with changed premises refreshes prompt once.
    const refreshed = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: true,
    });
    assert.deepEqual(refreshed, { refreshed: true, reason: "day_started_updated" });
    assert.equal(runtime.session.systemPrompt.includes("刚搬来那两天各自忙各自的"), true);

    // Subsequent intra-day check with no change preserves prefix byte-identically.
    const unchanged = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 3,
      reflectSettled: true,
    });
    assert.deepEqual(unchanged, { refreshed: false, reason: "unchanged" });

    // Rolling back save totalDays filters out future day-2 premise on day 1 boundary.
    const rolledBack = await runtime.refreshSharedPremisesAtDayBoundary({
      currentTotalDays: 1,
      reflectSettled: true,
    });
    assert.deepEqual(rolledBack, { refreshed: true, reason: "day_started_updated" });
    assert.equal(runtime.session.systemPrompt.includes("刚搬来那两天各自忙各自的"), false);
  } finally {
    runtime.session.dispose();
  }
});
