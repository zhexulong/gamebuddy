import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { DEFAULT_IDENTITY_PROFILE, writeIdentityProfile } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { readSessionRelationshipTone } from "./relationship-tone-source.js";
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
