import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { canonicalTestRootSync } from "./test-support/canonical-test-root.test-support.js";
import { after, before, test } from "node:test";

import { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { readSessionSharedPremises } from "./shared-premises-source.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "./shared-premises-store.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

const roots: string[] = [];

before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

function freshRoot(): string {
  const root = canonicalTestRootSync("gb-premises-source-");
  roots.push(root);
  return root;
}

after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Disposable root.
    }
  }
});

test("absent profile or missing memory database returns null tone gracefully", async () => {
  const root = freshRoot();
  const runtimeCwd = join(root, "contexts", "provisioned");
  assert.equal(
    await readSessionSharedPremises({
      runtimeRoot: runtimeCwd,
      continuityId: "c1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
    }),
    null,
  );
  await writeIdentityProfile(join(runtimeCwd, "identity-profile.json"), DEFAULT_IDENTITY_PROFILE);
  const res = await readSessionSharedPremises({
    runtimeRoot: runtimeCwd,
    continuityId: "c1",
    identityProfilePath: join(runtimeCwd, "identity-profile.json"),
  });
  assert.equal(res?.tone ?? null, null);
  assert.equal(res?.proposal ?? null, null);
});

test("player-authored continuity premise overrides historian save premise and blocks ungrounded rows", async () => {
  const root = freshRoot();
  const runtimeCwd = join(root, "contexts", "provisioned");
  await writeIdentityProfile(join(runtimeCwd, "identity-profile.json"), DEFAULT_IDENTITY_PROFILE);
  const store = new SharedPremisesStore(sharedPremisesStorePath(runtimeCwd));
  await store.applyHistorianUpdate("save_1", {
    premisesText: "雨天不用互相等着出门。",
    canonicalEvidenceIds: ["world_fact:wf_rain"],
    latestEvidenceAtMs: 1_000,
    writtenAtTotalDays: 3,
  });

  const withHistorian = await readSessionSharedPremises(
    {
      runtimeRoot: runtimeCwd,
      continuityId: "c1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
      saveId: "save_1",
      currentTotalDays: 3,
    },
    {
      async listMemories() {
        return [{ content: "旧总结句（无证据不应挂载）", category: "interaction", status: "permanent" }];
      },
    },
  );
  assert.equal(withHistorian?.tone, "雨天不用互相等着出门。");
  assert.equal(withHistorian?.playerLocked, false);

  // Loading save_1 at day 2 filters out day 3 historian premise.
  const rolledBack = await readSessionSharedPremises(
    {
      runtimeRoot: runtimeCwd,
      continuityId: "c1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
      saveId: "save_1",
      currentTotalDays: 2,
    },
    {
      async listMemories() {
        return [];
      },
    },
  );
  assert.equal(rolledBack?.tone, null);

  // Player-authored permanent row overrides historian row everywhere.
  const withPlayer = await readSessionSharedPremises(
    {
      runtimeRoot: runtimeCwd,
      continuityId: "c1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
      saveId: "save_1",
      currentTotalDays: 3,
    },
    {
      async listMemories() {
        return [
          {
            content: "还很生分，你靠得太近我会往后挪半步。",
            category: "interaction",
            status: "permanent",
            playerAuthored: true,
          },
        ];
      },
    },
  );
  assert.equal(withPlayer?.tone, "还很生分，你靠得太近我会往后挪半步。");
  assert.equal(withPlayer?.playerLocked, true);
});
