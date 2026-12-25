import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import type { HostDeploymentManifest } from "../deployment-manifest.js";
import { identityKey } from "../runtime-identity.js";
import { exportProfileBackup } from "./profile-backup-export.js";
import {
  applyPendingProfileBackupRestore,
  commitProfileRestoreActions,
  PROFILE_RESTORE_DIRECTORY,
  stageProfileBackupRestore,
  validateProfileBackupDocument,
} from "./profile-backup-restore.js";

const principal = Object.freeze({
  playerId: "restore_player",
  companionId: "restore_companion",
  continuityId: "restore_continuity",
});

function manifestFor(runtimeRoot: string): HostDeploymentManifest {
  return Object.freeze({
    schemaVersion: 2 as const,
    topology: "independent_chat_and_game_surfaces" as const,
    runtimeRoot,
    principal,
    bootstrapOperationId: "bootstrap_restore",
    authorityGeneration: 1,
  });
}

async function writeText(root: string, relative: string, text: string): Promise<void> {
  const target = join(root, ...relative.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text, "utf8");
}

/**
 * One installation with every declared authority written under its production layout: the settings, roster,
 * player history, Chat store, world-info library, per-identity identity/worldbook/Magic Context files, and the
 * semantic authority at the runtime root.
 */
async function seedAuthorities(root: string, key: string): Promise<void> {
  await writeText(root, "settings/model-profiles.json", '{"schemaVersion":1}\n');
  await writeText(root, "tavern/v1/companions/c1/avatar.png", "png-bytes");
  await writeText(root, "tavern/v1/players/history.json", "[]\n");
  await writeText(root, `tavern/v3/continuities/${key}/tavern.sqlite`, "chat-db-bytes");
  await writeText(root, "world-info-management/books.json", "[]\n");
  await writeText(root, `contexts/${key}/identity-profile.json`, '{"name":"Buddy"}\n');
  await writeText(root, `contexts/${key}/worldbook.json`, '{"entries":[]}\n');
  await writeText(root, `contexts/${key}/data/cortexkit/magic-context/context.db`, "memory-bytes");
  await writeText(root, ".gamebuddy-semantic-continuity-v1/gamebuddy-continuity-v1.sqlite", "continuity-bytes");
  await writeText(root, ".gamebuddy-semantic-continuity-v1/production-authority-marker.json", '{"marker":true}\n');
}

/** Runtime-private state that no authority declares: a restore must leave it where it is. */
async function seedPrivate(root: string, key: string): Promise<void> {
  await writeText(root, `contexts/${key}/pi-agent/session.json`, "runtime-private");
  await writeText(root, `contexts/${key}/surface-sessions/surface-1/sessions/one.jsonl`, "session-line");
}

const KEY = identityKey(principal);

async function exportedDocument(): Promise<{ source: string; document: string }> {
  const source = await mkdtemp(join(tmpdir(), "profile-restore-source-"));
  await seedAuthorities(source, KEY);
  await seedPrivate(source, KEY);
  const exported = await exportProfileBackup({ deployment: manifestFor(source) });
  assert.equal(exported.status, "saved");
  return { source, document: exported.status === "saved" ? exported.document : "" };
}

function mutated(document: string, change: (value: Record<string, any>) => void): string {
  const parsed = JSON.parse(document) as Record<string, any>;
  change(parsed);
  return JSON.stringify(parsed);
}

test("an exported profile restores into another runtime root: authorities replaced, stale files gone, private state kept", async () => {
  const { source, document } = await exportedDocument();
  const target = await mkdtemp(join(tmpdir(), "profile-restore-target-"));
  try {
    // A stale file under an authority root must not survive a restore: the archive is the whole authority.
    await writeText(target, "settings/stale-setting.json", "stale");
    await writeText(target, "world-info-management/old.json", "old");
    await writeText(target, `contexts/${KEY}/pi-agent/session.json`, "target-private");

    const validated = validateProfileBackupDocument(document, manifestFor(target));
    assert.equal(
      validated.ok,
      true,
      "an archive from the same deployment identity validates for a different root path",
    );
    const staged = await stageProfileBackupRestore({ deployment: manifestFor(target), document });
    assert.equal(staged.status, "staged");
    assert.equal(staged.status === "staged" ? staged.restartRequired : false, true);
    // Staging writes only the pending archive: the authorities are still the target's own.
    assert.equal(await readFile(join(target, "settings", "stale-setting.json"), "utf8"), "stale");

    const applied = await applyPendingProfileBackupRestore({ deployment: manifestFor(target) });
    assert.equal(applied.status, "applied");
    assert.equal(applied.status === "applied" ? applied.authorities : 0, 8);
    await assert.rejects(lstat(join(target, PROFILE_RESTORE_DIRECTORY)), { code: "ENOENT" });

    assert.equal(await readFile(join(target, "settings", "model-profiles.json"), "utf8"), '{"schemaVersion":1}\n');
    assert.equal(await readFile(join(target, "tavern", "v1", "companions", "c1", "avatar.png"), "utf8"), "png-bytes");
    assert.equal(
      await readFile(join(target, `tavern/v3/continuities/${KEY}/tavern.sqlite`.replaceAll("/", "/")), "utf8"),
      "chat-db-bytes",
    );
    assert.equal(await readFile(join(target, `contexts/${KEY}/identity-profile.json`), "utf8"), '{"name":"Buddy"}\n');
    assert.equal(
      await readFile(join(target, `contexts/${KEY}/data/cortexkit/magic-context/context.db`), "utf8"),
      "memory-bytes",
    );
    assert.equal(
      await readFile(join(target, ".gamebuddy-semantic-continuity-v1/gamebuddy-continuity-v1.sqlite"), "utf8"),
      "continuity-bytes",
    );
    await assert.rejects(lstat(join(target, "settings", "stale-setting.json")), { code: "ENOENT" });
    await assert.rejects(lstat(join(target, "world-info-management", "old.json")), { code: "ENOENT" });
    // Runtime-private state is not an authority and is not touched.
    assert.equal(await readFile(join(target, `contexts/${KEY}/pi-agent/session.json`), "utf8"), "target-private");
    // A second start has nothing left to apply.
    assert.deepEqual(await applyPendingProfileBackupRestore({ deployment: manifestFor(target) }), {
      status: "nothing",
    });
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test("an archive from an unversioned SQLite authority carries schemaVersion 0 and still validates", async () => {
  const { source, document } = await exportedDocument();
  try {
    const withZeroVersion = mutated(document, (value) => {
      value.authorities.find((authority: { id: string }) => authority.id === "continuity").entries[0].schemaVersion = 0;
    });
    const validated = validateProfileBackupDocument(withZeroVersion, manifestFor(source));
    assert.equal(
      validated.ok,
      true,
      "PRAGMA user_version 0 is an ordinary unversioned SQLite authority, not a malformed entry",
    );
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

test("a malformed, foreign, tampered or escaping archive is refused with a named reason before anything is written", async () => {
  const { source, document } = await exportedDocument();
  try {
    const deployment = manifestFor(source);
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["not json", "{not json", "document_unreadable"],
      [
        "wrong format",
        mutated(document, (value) => {
          value.manifest.format = "gamebuddy.profile-backup/v0";
        }),
        "format_unrecognized",
      ],
      [
        "another deployment principal",
        mutated(document, (value) => {
          value.manifest.deployment.principal.companionId = "someone_else";
        }),
        "deployment_mismatch",
      ],
      [
        "missing authority record",
        mutated(document, (value) => {
          value.authorities.pop();
        }),
        "authority_set_mismatch",
      ],
      [
        "entry digest does not match its bytes",
        mutated(document, (value) => {
          value.authorities[0].entries[0].sha256 = "0".repeat(64);
        }),
        "entry_digest_mismatch",
      ],
      [
        "entry byte count does not match its content",
        mutated(document, (value) => {
          value.authorities[0].entries[0].bytes += 1;
        }),
        "entry_size_mismatch",
      ],
      [
        "entry path escapes its authority",
        mutated(document, (value) => {
          value.authorities[0].entries[0].path = "settings/../outside.json";
        }),
        "entry_invalid",
      ],
      [
        "entry path is not under the declared root",
        mutated(document, (value) => {
          value.authorities[0].entries[0].path = "elsewhere/file.json";
        }),
        "entry_invalid",
      ],
      [
        "per-identity entry names another identity partition",
        mutated(document, (value) => {
          const identityEntry = value.authorities.find((authority: { id: string }) => authority.id === "identity")
            .entries[0];
          identityEntry.path = `contexts/${"0".repeat(64)}/identity-profile.json`;
        }),
        "entry_invalid",
      ],
    ];
    for (const [label, candidate, reason] of cases) {
      const validated = validateProfileBackupDocument(candidate, deployment);
      assert.equal(validated.ok, false, label);
      assert.equal(validated.ok === false ? validated.reason : "ok", reason, label);
    }
    // Tampering with a base64 body while keeping its length: the decoded bytes no longer hash to the declared digest.
    const tamperedContent = mutated(document, (value) => {
      const entry = value.authorities[0].entries[0];
      const chars = [...entry.content];
      chars[0] = chars[0] === "A" ? "B" : "A";
      entry.content = chars.join("");
    });
    const validatedContent = validateProfileBackupDocument(tamperedContent, deployment);
    assert.equal(validatedContent.ok, false);
    assert.equal(validatedContent.ok === false ? validatedContent.reason : "ok", "entry_digest_mismatch");

    const target = await mkdtemp(join(tmpdir(), "profile-restore-refused-"));
    try {
      const refused = await stageProfileBackupRestore({ deployment: manifestFor(target), document: tamperedContent });
      assert.equal(refused.status, "refused");
      await assert.rejects(lstat(join(target, PROFILE_RESTORE_DIRECTORY)), { code: "ENOENT" });
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

test("a staged archive altered after staging is set aside rather than replayed on every start", async () => {
  const { source, document } = await exportedDocument();
  const target = await mkdtemp(join(tmpdir(), "profile-restore-tampered-"));
  try {
    const staged = await stageProfileBackupRestore({ deployment: manifestFor(target), document });
    assert.equal(staged.status, "staged");
    const pending = join(target, PROFILE_RESTORE_DIRECTORY, "pending.json");
    await writeFile(pending, "{tampered", "utf8");
    const applied = await applyPendingProfileBackupRestore({ deployment: manifestFor(target) });
    assert.equal(applied.status, "refused");
    assert.equal(applied.status === "refused" ? applied.reason : "ok", "document_unreadable");
    assert.deepEqual(await applyPendingProfileBackupRestore({ deployment: manifestFor(target) }), {
      status: "nothing",
    });
    await assert.rejects(lstat(pending), { code: "ENOENT" });
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test("the archive covers the semantic continuity authority the product writes at the runtime root", async () => {
  const { source, document } = await exportedDocument();
  try {
    const parsed = JSON.parse(document) as {
      authorities: ReadonlyArray<{ id: string; entries: ReadonlyArray<{ path: string; sha256: string }> }>;
    };
    const continuity = parsed.authorities.find((authority) => authority.id === "continuity");
    assert.ok(continuity, "the archive carries the continuity authority");
    const pathInArchive = `contexts/${KEY}/.gamebuddy-semantic-continuity-v1/gamebuddy-continuity-v1.sqlite`;
    assert.equal(
      continuity.entries.some((entry) => entry.path === pathInArchive),
      false,
      "the semantic authority is not a per-identity path: production writes it at the runtime root",
    );
    const needle = ".gamebuddy-semantic-continuity-v1/gamebuddy-continuity-v1.sqlite";
    assert.ok(
      continuity.entries.some((entry) => entry.path === needle),
      "the archive carries the semantic authority at its deployment-rooted path",
    );
    // The marker's bytes are the files on disk, not a re-serialisation.
    const marker = continuity.entries.find((entry) => entry.path.endsWith("production-authority-marker.json"));
    assert.ok(marker);
    assert.equal(marker.sha256, createHash("sha256").update('{"marker":true}\n').digest("hex"));
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

test("a failed later replacement rolls back every earlier target instead of leaving a mixed authority tree", async () => {
  const target = await mkdtemp(join(tmpdir(), "profile-restore-rollback-"));
  const stage = await mkdtemp(join(tmpdir(), "profile-restore-stage-"));
  try {
    await writeText(target, "settings/stale-setting.json", "stale");
    await writeText(target, "tavern/v1/companions/old-companion.json", "old");
    await writeText(stage, "settings-new/model-profiles.json", '{"schemaVersion":2}\n');
    const firstTarget = join(target, "settings");
    const secondTarget = join(target, "tavern", "v1", "companions");
    const firstStaged = join(stage, "settings-new");
    const missingStaged = join(stage, "missing-staged-tree");
    await assert.rejects(
      commitProfileRestoreActions(
        [
          { kind: "directory", target: firstTarget, staged: firstStaged },
          { kind: "directory", target: secondTarget, staged: missingStaged },
        ],
        join(target, "rollback"),
      ),
      /ENOENT|no such file|missing-staged-tree/i,
    );
    assert.equal(await readFile(join(target, "settings", "stale-setting.json"), "utf8"), "stale");
    await assert.rejects(lstat(join(target, "settings", "model-profiles.json")), { code: "ENOENT" });
    assert.equal(await readFile(join(target, "tavern", "v1", "companions", "old-companion.json"), "utf8"), "old");
    await assert.rejects(lstat(join(target, "tavern", "v1", "companions", "new-companion.json")), { code: "ENOENT" });
    await assert.rejects(lstat(join(target, "rollback")), { code: "ENOENT" });
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test("a symlink at an authority target is refused before any authority is replaced", async () => {
  const { source, document } = await exportedDocument();
  const target = await mkdtemp(join(tmpdir(), "profile-restore-symlink-"));
  const outside = await mkdtemp(join(tmpdir(), "profile-restore-symlink-outside-"));
  try {
    await writeText(target, "settings/stale-setting.json", "stale");
    await writeText(outside, "outside.json", "outside");
    await mkdir(join(target, "tavern", "v1"), { recursive: true });
    await symlink(
      outside,
      join(target, "tavern", "v1", "companions"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const staged = await stageProfileBackupRestore({ deployment: manifestFor(target), document });
    assert.equal(staged.status, "staged");
    const applied = await applyPendingProfileBackupRestore({ deployment: manifestFor(target) });
    assert.equal(applied.status, "refused");
    assert.equal(applied.status === "refused" ? applied.reason : "ok", "apply_failed");
    assert.equal(await readFile(join(target, "settings", "stale-setting.json"), "utf8"), "stale");
    await assert.rejects(lstat(join(target, "settings", "model-profiles.json")), { code: "ENOENT" });
    assert.equal((await lstat(join(target, "tavern", "v1", "companions"))).isSymbolicLink(), true);
    assert.equal(await readFile(join(outside, "outside.json"), "utf8"), "outside");
    assert.ok(
      (await lstat(join(target, PROFILE_RESTORE_DIRECTORY, "pending.json"))).isFile(),
      "the pending archive remains for a later retry after a fail-closed refusal",
    );
  } finally {
    await rm(outside, { recursive: true, force: true });
    await rm(source, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});
