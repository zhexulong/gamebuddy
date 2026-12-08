import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { readSessionRelationshipTone as readTone } from "./relationship-tone-source.js";

/** The mounted tone alone, which is what these cases are about; the proposal half has its own suite. */
const readSessionRelationshipTone = async (...input: Parameters<typeof readTone>) => (await readTone(...input))?.tone ?? null;
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

const roots: string[] = [];

before(async () => {
  // A profile write takes the durable path lock, whose only capability in this build is the build-only reclaimer.
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

function freshRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "gb-tone-source-"));
  roots.push(root);
  return root;
}

after(() => {
  for (const root of roots) {
    try {
      // The memory database and the path lock hold handles that outlive the assertion; a temp root that cannot be removed
      // right away is disposable, so this never turns a passing test into a failing one.
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Disposable by construction.
    }
  }
});

test("a continuity with no identity profile has no tone, and that is not a failure", async () => {
  const root = freshRoot();
  for (const tone of [
    await readSessionRelationshipTone({
      runtimeRoot: join(root, "contexts", "never-provisioned"),
      continuityId: "continuity-1",
      identityProfilePath: join(root, "contexts", "never-provisioned", "identity-profile.json"),
    }),
  ])
    assert.equal(tone, null);
});

test("a continuity whose memory database was never written has no tone either", async () => {
  // The profile exists (the runtime provisioned it), but nothing has written a memory row yet - the state of a fresh
  // session, where the answer must be "no block" rather than a mount failure.
  const root = freshRoot();
  const runtimeCwd = join(root, "contexts", "provisioned");
  await writeIdentityProfile(join(runtimeCwd, "identity-profile.json"), DEFAULT_IDENTITY_PROFILE);
  const tone = await readSessionRelationshipTone({
    runtimeRoot: runtimeCwd,
    continuityId: "continuity-1",
    identityProfilePath: join(runtimeCwd, "identity-profile.json"),
  });
  assert.equal(tone, null);
});

test("a pinned interaction row the player wrote is the tone the session mounts with", async () => {
  // THE POSITIVE PATH, at the boundary the mount uses: one pinned interaction row, read through the same selection the
  // production projection feeds. This is the half the null-path cases cannot prove - that a sentence saved in the panel is
  // the sentence a session mounts.
  const root = freshRoot();
  const runtimeCwd = join(root, "contexts", "provisioned");
  await writeIdentityProfile(join(runtimeCwd, "identity-profile.json"), DEFAULT_IDENTITY_PROFILE);
  const tone = await readSessionRelationshipTone(
    {
      runtimeRoot: runtimeCwd,
      continuityId: "continuity-1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
    },
    {
      async listMemories() {
        return [
          { content: "这条是世界知识，不是分寸。", category: "semantic" as const, status: "permanent" as const },
          { content: "还没定下来的话。", category: "interaction" as const, status: "active" as const },
          { content: "还很生分，你靠得太近我会往后挪半步。", category: "interaction" as const, status: "permanent" as const },
        ];
      },
    },
  );
  assert.equal(tone, "还很生分，你靠得太近我会往后挪半步。");
});

test("a pinned row that overreaches answers no tone rather than mounting it", async () => {
  // The hand-edited shape: a player pins a sentence that asserts their own side. The session mounts NO tone, because a
  // stance the validator refuses must not be frozen for a session's whole life.
  const root = freshRoot();
  const runtimeCwd = join(root, "contexts", "provisioned");
  await writeIdentityProfile(join(runtimeCwd, "identity-profile.json"), DEFAULT_IDENTITY_PROFILE);
  const tone = await readSessionRelationshipTone(
    {
      runtimeRoot: runtimeCwd,
      continuityId: "continuity-1",
      identityProfilePath: join(runtimeCwd, "identity-profile.json"),
    },
    {
      async listMemories() {
        return [
          { content: "The player is lonely, so I stay close.", category: "interaction" as const, status: "permanent" as const },
        ];
      },
    },
  );
  assert.equal(tone, null);
});
