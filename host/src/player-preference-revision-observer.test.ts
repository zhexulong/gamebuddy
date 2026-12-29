import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";
import {
  PlayerPreferenceRevisionConflict,
  PlayerPreferenceStore,
  subscribePlayerPreferenceRevisions,
  VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
  type PlayerPreference,
} from "./settings/player-preference-store.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

async function temporaryRoot(): Promise<string> {
  const root = process.platform === "win32" ? process.env.LOCALAPPDATA : tmpdir();
  if (typeof root !== "string" || root.length === 0) throw new Error("test_local_app_data_unavailable");
  return realpath(root);
}

async function withPreferencePath(run: (path: string, root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(await temporaryRoot(), "gamebuddy-preference-observer-"));
  try {
    await run(join(root, "settings", "player-preference.json"), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("committed preference writes notify every subscriber sharing the resolved path with monotonic revisions", async () => {
  await withPreferencePath(async (path, root) => {
    const store = new PlayerPreferenceStore(path);
    const alternatePath = join(root, "settings", "..", "settings", "player-preference.json");
    const alternateStore = new PlayerPreferenceStore(alternatePath);
    const first: PlayerPreference[] = [];
    const second: PlayerPreference[] = [];
    const detached: PlayerPreference[] = [];
    const detachFirst = store.subscribeRevision((preference) => first.push(preference));
    const detachSecond = subscribePlayerPreferenceRevisions(alternatePath, (preference) => second.push(preference));
    const detachDetached = alternateStore.subscribeRevision((preference) => detached.push(preference));
    assert.equal(resolve(path), resolve(alternatePath));

    const accepted = await alternateStore.update(0, {
      action: "accept",
      disclosureVersion: VOICE_CLOUD_TTS_DISCLOSURE_VERSION,
    });
    assert.equal(accepted.revision, 1);
    assert.deepEqual(
      first.map((preference) => preference.revision),
      [1],
    );
    assert.deepEqual(
      second.map((preference) => preference.revision),
      [1],
    );
    assert.deepEqual(
      detached.map((preference) => preference.revision),
      [1],
    );
    assert.equal(first[0]!.consent, "accepted");

    await assert.rejects(store.update(0, { action: "revoke" }), PlayerPreferenceRevisionConflict);
    assert.deepEqual(
      first.map((preference) => preference.revision),
      [1],
      "a conflicting write must not notify",
    );

    detachDetached();
    detachDetached();
    const revoked = await store.update(accepted.revision, { action: "revoke" });
    assert.equal(revoked.revision, 2);
    assert.deepEqual(
      first.map((preference) => preference.revision),
      [1, 2],
    );
    assert.deepEqual(
      second.map((preference) => preference.revision),
      [1, 2],
    );
    assert.deepEqual(
      detached.map((preference) => preference.revision),
      [1],
      "a detached listener must stop receiving commits",
    );

    detachFirst();
    detachSecond();
    await store.update(revoked.revision, { action: "revoke" });
    assert.deepEqual(
      first.map((preference) => preference.revision),
      [1, 2],
      "a detached listener must stop receiving commits",
    );
  });
});

test("subscribers are isolated per resolved path and a throwing listener cannot fail a committed write", async () => {
  await withPreferencePath(async (path, root) => {
    const otherPath = join(root, "other", "player-preference.json");
    const store = new PlayerPreferenceStore(path);
    const otherStore = new PlayerPreferenceStore(otherPath);
    let otherNotifications = 0;
    const received: number[] = [];
    otherStore.subscribeRevision(() => {
      otherNotifications += 1;
    });
    store.subscribeRevision(() => {
      throw new Error("subscriber_failure_fixture");
    });
    store.subscribeRevision((preference) => received.push(preference.revision));

    const updated = await store.update(0, { action: "setLocale", locale: "en-US" });
    assert.equal(updated.revision, 1);
    assert.deepEqual(received, [1]);
    assert.equal(otherNotifications, 0);
  });
});
