/**
 * THE COMPANION'S NOTE DOMAIN, STATED WHERE MAGIC CONTEXT READS IT.
 *
 * <p>
 * `ctx_note`'s copy is derived from three facts: whether smart notes are enabled, whether `todowrite` is
 * enabled, and which memory domain the run is in. The vendor's `adaptCtxNoteDescription` turns those into
 * the companion wording - "unfinished goal / deferred commitment" instead of "Use todos for active work",
 * no repository paths, no outside checker - and the Pi entry feeds it from the config it loads:
 * `registerMagicContextTools({ memoryDomain: config.memory.domain, todowriteEnabled: config.todowrite.enabled })`.
 * </p>
 *
 * <p>
 * THE BOUNDARY THIS FILE GUARDS. A key is only worth writing where the loader actually reads it, and the two
 * tiers are not interchangeable: `config/project-security.ts` deletes `smart_notes.enabled` from a project
 * file before the merge, so that key is user-tier only, while `memory.domain` and `todowrite.enabled` are
 * stated in the project file the loader reads for the session cwd and are stripped nowhere. Measured:
 * `loadPiConfig({ cwd: runtimeCwd })` over exactly the two files this writer produces yields
 * `memoryDomain: "ongoing-interaction"`, `todowriteEnabled: false`, `smartNotesEnabled: false`. So a refactor
 * that moves either domain key to the user tier (a copy nothing reads) or drops it from the project tier
 * must come out red here, by name.
 * </p>
 *
 * <p>
 * The assertions read the files the Host's OWN writer produced after a real Game mount, never a hand-written
 * fixture, and they also pin the population: a third `magic-context.jsonc` under the root would drift with
 * no reader, because the extension loads exactly the cwd's project file and the `XDG_CONFIG_HOME` user file.
 * </p>
 */
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import {
  type CompanionIdentity,
  createCompanionRuntime,
  MAGIC_CONTEXT_MEMORY_DOMAIN,
  resolveRuntimePaths,
} from "./runtime.js";
import { memoryRecallSpanAttributes } from "./runtime-core.internal.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const identity: CompanionIdentity = Object.freeze({
  continuityId: "continuity_note_domain",
  playerId: "player_note_domain",
  saveId: "save_note_domain",
  worldId: "world_note_domain",
  companionId: "companion_note_domain",
});

function canonicalRootParent(): string {
  const root = process.platform === "win32" ? (process.env.LOCALAPPDATA ?? tmpdir()) : tmpdir();
  return realpathSync(root);
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(canonicalRootParent(), "gamebuddy-note-domain-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

const field = (document: Record<string, unknown>, path: readonly string[]): unknown => {
  let current: unknown = document;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
};

/**
 * The two files the extension resolves for its own process: the project tier for the runtime cwd (which the
 * loader seam pins around `loader.reload()`) and the user tier under the runtime's `XDG_CONFIG_HOME`.
 */
async function writtenConfigs(root: string): Promise<{
  project: Record<string, unknown>;
  user: Record<string, unknown>;
  projectPath: string;
  userPath: string;
}> {
  const runtimeCwd = resolveRuntimePaths(identity, root).runtimeCwd;
  const projectPath = join(runtimeCwd, ".cortexkit", "magic-context.jsonc");
  const userPath = join(runtimeCwd, "config", "cortexkit", "magic-context.jsonc");
  return {
    project: JSON.parse(await readFile(projectPath, "utf8")) as Record<string, unknown>,
    user: JSON.parse(await readFile(userPath, "utf8")) as Record<string, unknown>,
    projectPath,
    userPath,
  };
}

async function mountGameSurface(root: string) {
  return await createCompanionRuntime(
    identity,
    root,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "game_note_domain_01",
    undefined,
    "game",
  );
}

/** Every `magic-context.jsonc` the mount left anywhere under its root. */
async function configFilesUnder(root: string, directory = root, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await configFilesUnder(root, join(directory, entry.name), relative)));
    else if (entry.name === "magic-context.jsonc") found.push(relative);
  }
  return found.sort();
}

test("a Game mount states the companion's note domain where Magic Context reads it, once", async () => {
  await withRoot(async (root) => {
    const runtime = await mountGameSurface(root);
    try {
      const { project, user, projectPath, userPath } = await writtenConfigs(root);

      // The value the extension hands to `adaptCtxNoteDescription`.
      assert.equal(MAGIC_CONTEXT_MEMORY_DOMAIN, "ongoing-interaction");
      assert.equal(
        field(project, ["memory", "domain"]),
        MAGIC_CONTEXT_MEMORY_DOMAIN,
        `the project-tier config at ${projectPath} must carry the run's memory domain`,
      );
      // The other half: with todowrite off, ctx_note is the surface that owns unfinished work.
      assert.equal(field(project, ["todowrite", "enabled"]), false);

      // The one key the project tier refuses: config/project-security.ts deletes `smart_notes.enabled`
      // before the merge, so anywhere else it would be a silent no-op.
      assert.equal(field(user, ["smart_notes", "enabled"]), false);
      assert.equal(field(project, ["smart_notes", "enabled"]), undefined);

      // One spelling per fact: neither domain key is restated in the user file - a second copy is a
      // second thing that can disagree, and the merge would have no rule for which one wins.
      assert.equal(
        field(user, ["memory"]),
        undefined,
        `the user-tier config at ${userPath} must not restate a fact the project tier already states`,
      );
      assert.equal(field(user, ["todowrite"]), undefined);

      // And these two files are the whole population: a third copy would drift silently, because the
      // extension loads exactly the cwd's project file and the `XDG_CONFIG_HOME` user file.
      const runtimeCwd = resolveRuntimePaths(identity, root).runtimeCwd;
      assert.deepEqual(await configFilesUnder(runtimeCwd), [
        ".cortexkit/magic-context.jsonc",
        "config/cortexkit/magic-context.jsonc",
      ]);
    } finally {
      runtime.session.dispose();
    }
  });
});

/**
 * The other half of the same seam: what the Host records when Magic Context reports a recall decision.
 *
 * The extension now reports a decision that injected NOTHING with the same observation shape plus a
 * `skipReason` naming the gate that stopped it. That is only useful if the trace distinguishes "the gate
 * fired" from "no gate was named": the projection must not turn an absent reason into an attribute.
 */
test("a recall observation without a skip reason records no skipReason attribute", () => {
  const hiddenMemory = { id: 7, category: "SEMANTIC_MEMORY", preview: "strawberries go in the kegs" };
  const hit = memoryRecallSpanAttributes(
    {
      sessionId: "pi-session-hit",
      messageId: "msg-1",
      mode: "scene_cues",
      memoryIds: [7, 9],
      categories: ["SEMANTIC_MEMORY", "INTERACTION_EPISODE"],
      fragments: 2,
      chars: 61,
      entries: [hiddenMemory],
    },
    "game",
  );
  // The hit names no gate at all. An attribute coerced from the absent reason (`?? ""`) would be stored
  // and read back as a gate that fired with no reason, which is the one reading this trace must not allow.
  assert.equal(Object.hasOwn(hit, "skipReason"), false);
  assert.deepEqual(Object.keys(hit).sort(), [
    "categories",
    "chars",
    "entriesJson",
    "fragments",
    "memoryIds",
    "messageId",
    "mode",
    "surface",
  ]);
  // The gate that DID stop a recall is carried, with the empty counts that make it a decision rather
  // than a hit - which is the whole reason this observation exists.
  const skipped = memoryRecallSpanAttributes(
    {
      sessionId: "pi-session-skip",
      messageId: "msg-2",
      mode: "scene_cues",
      skipReason: "no_scene_cues",
      memoryIds: [],
      categories: [],
      fragments: 0,
      chars: 0,
      entries: [],
    },
    "game",
  );
  assert.equal(skipped.skipReason, "no_scene_cues");
  assert.equal(skipped.fragments, 0);
  assert.equal(skipped.memoryIds, "");
  assert.equal(skipped.chars, 0);
  assert.equal(skipped.mode, "scene_cues");
});
