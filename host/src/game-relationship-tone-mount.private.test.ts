import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  createGameBuddyPlayerMemoryCrudFacade,
  resolveGameBuddyMemoryProjectPath,
} from "@cortexkit/pi-magic-context/memory";

import { DEFAULT_IDENTITY_PROFILE } from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { type CompanionIdentity, createRuntimeWithFixedToolsCore } from "./runtime-core.internal.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const rootsToClean: string[] = [];
process.once("exit", () => {
  for (const root of rootsToClean) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Disposable test root.
    }
  }
});

async function resolveContextDb(runtimeCwd: string): Promise<string> {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "context.db") found.push(full);
    }
  };
  walk(runtimeCwd);
  assert.equal(found.length, 1, `expected one context.db under ${runtimeCwd}, found ${found.length}`);
  return found[0]!;
}

test("Game mount reads pinned relationship tone and unpinned proposal from continuity memory into systemPrompt", async () => {
  const root = await canonicalTestRoot("mc-game-tone-mount-");
  rootsToClean.push(root);
  const continuityId = "continuity_game_tone_mount_01";
  const identity: CompanionIdentity = Object.freeze({
    continuityId,
    playerId: "player_game_tone_01",
    saveId: "save_game_tone_01",
    worldId: "world_game_tone_01",
    companionId: "companion_game_tone_01",
  });

  // 1. Fresh continuity with no tone or proposal renders neither block on Game mount.
  const firstMount = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_1_tone",
    undefined,
    "game",
  );
  let runtimeCwd: string;
  try {
    runtimeCwd = firstMount.paths.runtimeCwd;
    const initialPrompt = firstMount.session.systemPrompt;
    assert.equal(initialPrompt.includes("<<<SHARED PREMISES"), false);

    // Ensure SQLite storage is initialized under this continuity partition.
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
    await facade.listMemories({
      continuityId,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
  } finally {
    firstMount.session.dispose();
  }

  // 2. Two active interaction episodes trigger the proposal slot on the next Game mount.
  const dbPath = await resolveContextDb(runtimeCwd);
  const projectPath = resolveGameBuddyMemoryProjectPath(runtimeCwd, continuityId);
  const now = 1_700_060_000_000;
  {
    const db = new DatabaseSync(dbPath);
    try {
      const insertStmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, 'INTERACTION_EPISODE', ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', 80)`,
      );
      insertStmt.run(projectPath, "昨晚一起修完北墙篱笆", "tone-mount-hash-1", now, now, now, now);
      insertStmt.run(
        projectPath,
        "他在雨夜把最后一块热面包留给我",
        "tone-mount-hash-2",
        now + 1,
        now + 1,
        now + 1,
        now + 1,
      );
    } finally {
      db.close();
    }
  }

  const proposalMount = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_2_proposal",
    undefined,
    "game",
  );
  try {
    const proposalPrompt = proposalMount.session.systemPrompt;
    assert.match(proposalPrompt, /<<<SHARED PREMISES - SOMETHING TO NOTICE/u);
    assert.equal(proposalPrompt.includes("记忆面板"), false);
  } finally {
    proposalMount.session.dispose();
  }

  // 3. Pinning a player-authored premise mounts <<<SHARED PREMISES and stops the proposal on the next Game mount.
  const pinnedTone = "跟他说话不用再客套，忙完各自歇脚时多聊几句";
  {
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance, metadata_json
        ) VALUES (?, 'INTERACTION_EPISODE', ?, ?, 'agent', 1, 0, ?, ?, ?, ?, 'permanent', 'verified', 95, ?)`,
      ).run(
        projectPath,
        pinnedTone,
        "tone-mount-hash-3",
        now + 2,
        now + 2,
        now + 2,
        now + 2,
        JSON.stringify({ governance: { authority: "player" } }),
      );
    } finally {
      db.close();
    }
  }

  const toneMount = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_3_tone",
    undefined,
    "game",
  );
  try {
    const tonePrompt = toneMount.session.systemPrompt;
    assert.match(tonePrompt, /<<<SHARED PREMISES\n跟他说话不用再客套，忙完各自歇脚时多聊几句\nSHARED PREMISES>>>/u);
    assert.equal(tonePrompt.includes("<<<SHARED PREMISES - SOMETHING TO NOTICE"), false);
  } finally {
    toneMount.session.dispose();
  }
});
