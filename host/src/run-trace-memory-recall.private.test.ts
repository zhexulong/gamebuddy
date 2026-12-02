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
import { createRunTrace, RUN_SPAN_NAMES } from "./run-trace.js";
import {
  type CompanionIdentity,
  createRuntimeWithFixedToolsCore,
  resolveRuntimePaths,
} from "./runtime-core.internal.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const rootsToClean: string[] = [];
process.once("exit", () => {
  for (const root of rootsToClean) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup after Magic Context closes sqlite handles at exit.
    }
  }
});

function findContextDbPath(runtimeCwd: string): string {
  const base = join(runtimeCwd, ".cortexkit", "magic-context");
  throw new Error(`unused_placeholder:${base}`);
}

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

test("memory.recall spans record injected <memory-recall> entries into RunTrace", async () => {
  const root = await canonicalTestRoot("mc-recall-trace-");
  rootsToClean.push(root);
  const continuityId = "continuity_recall_trace_01";
  const identity: CompanionIdentity = Object.freeze({
    continuityId,
    playerId: "player_recall_trace_01",
    saveId: "save_recall_trace_01",
    worldId: "world_recall_trace_01",
    companionId: "companion_recall_trace_01",
  });
  const trace = createRunTrace("trace-recall-test");
  const runtime = await createRuntimeWithFixedToolsCore(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_day_2_trace",
    undefined,
    "game",
    undefined,
    undefined,
    undefined,
    undefined,
    { trace },
  );
  try {
    const facade = createGameBuddyPlayerMemoryCrudFacade({
      continuityId,
      runtimeCwd: runtime.paths.runtimeCwd,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
    });
    const anecdote = await facade.create({
      continuityId,
      profileId: DEFAULT_IDENTITY_PROFILE.profileId,
      profileRevision: DEFAULT_IDENTITY_PROFILE.revision,
      content: `玩家喝咖啡最怕酸味，绝对不放酸浆果，只爱烤得微苦的原味咖啡。${"日常咖啡冲泡口味记录细节补充备忘。".repeat(25)}`,
    });
    const dbPath = await resolveContextDb(runtime.paths.runtimeCwd);
    const projectPath = resolveGameBuddyMemoryProjectPath(runtime.paths.runtimeCwd, continuityId);
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare("UPDATE memories SET importance = 1, verification_status = 'unverified' WHERE content = ?").run(
        anecdote.content,
      );
      const now = 1_700_050_000_000;
      const stmt = db.prepare(
        `INSERT INTO memories (
          project_path, category, content, normalized_hash, source_type,
          seen_count, retrieval_count, first_seen_at, created_at, updated_at, last_seen_at,
          status, verification_status, importance
        ) VALUES (?, 'SEMANTIC_MEMORY', ?, ?, 'historian', 1, 0, ?, ?, ?, ?, 'active', 'verified', 95)`,
      );
      for (let i = 0; i < 80; i += 1) {
        const text = `Routine filler farm note #${i}: inspect fences and shipping bin every morning. `.repeat(15);
        stmt.run(projectPath, text, `hash-${i}-${text.length}`, now + i, now + i, now + i, now + i);
      }
    } finally {
      db.close();
    }

    runtime.sessionManager.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: "<world-state>07:00；第2天；农场</world-state>\n我们喝咖啡的时候最怕酸味和酸浆果，只喜欢烤得微苦的原味咖啡吗？",
        },
      ],
      timestamp: 1_700_050_010_000,
    });
    const out = await runtime.session.extensionRunner.emitContext(
      runtime.sessionManager.buildSessionContext().messages,
    );
    const tailText = JSON.stringify(out.at(-1));
    assert.ok(tailText.includes("<memory-recall>"), `expected <memory-recall> in tail: ${tailText}`);
    const recallSpans = trace.spans().filter((span) => span.name === RUN_SPAN_NAMES.memoryRecall);
    assert.equal(recallSpans.length >= 1, true, "expected memory.recall span to be recorded in RunTrace");
    const hitSpan = recallSpans[0]!;
    assert.notEqual(hitSpan.endMs, null);
    assert.equal(hitSpan.attributes.mode, "ongoing_fts5");
    assert.ok(Number(hitSpan.attributes.fragments) >= 1);
    assert.match(String(hitSpan.attributes.entriesJson ?? ""), /酸|咖啡/u);
    void resolveRuntimePaths;
    void findContextDbPath;
  } finally {
    runtime.session.dispose();
  }
});
