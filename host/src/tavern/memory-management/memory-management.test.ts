import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { describe } from "node:test";
import type { MountedChatRuntimeLease } from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { canonicalTestRoot } from "../../test-support/canonical-test-root.test-support.js";
import { readSourceShape } from "../../test-support/source-shape.test-support.js";
import { composeTavernProfile } from "../browser-contract/index.js";
import { createMemoryManagementService } from "./memory-management.js";

const principal = Object.freeze({ playerId: "player_01", companionId: "companion_01", continuityId: "continuity_01" });

function manifest(root: string): HostDeploymentManifest {
  return Object.freeze({
    schemaVersion: 2,
    topology: "independent_chat_and_game_surfaces",
    runtimeRoot: root,
    principal,
    bootstrapOperationId: "bootstrap_01",
    authorityGeneration: 1,
  });
}

function memoryReadProfile() {
  return composeTavernProfile({
    profileId: "gamebuddy.tavern-management.memory-read",
    releaseTier: "tavern_management",
    routeIds: [
      "bootstrap",
      "state.read",
      "draft.read",
      "draft.save",
      "draft.discard",
      "chat.list",
      "chat.rename",
      "memory.read",
      "memory.mutate",
    ],
    operationIds: ["draft.save", "draft.discard", "chat.rename", "memory.mutate"],
    navigationItemIds: ["chat", "memory"],
  });
}

function chatListTitleProfile() {
  return composeTavernProfile({
    profileId: "gamebuddy.tavern-management.chat-list-title",
    releaseTier: "tavern_management",
    routeIds: ["bootstrap", "state.read", "draft.read", "draft.save", "draft.discard", "chat.list", "chat.rename"],
    operationIds: ["draft.save", "draft.discard", "chat.rename"],
    navigationItemIds: ["chat"],
  });
}

function forgedLease(): MountedChatRuntimeLease {
  return Object.freeze({
    runtimeSession: Object.freeze({}),
    chatThreadId: "thread_01",
    chatSurfaceSessionId: "surface_01",
    browserProjection: Object.freeze({
      chatHandle: "forged-chat",
      selectionGeneration: 1,
      selectionStateRevision: "forged-revision",
      projectMessageHandle: () => "forged-message",
      projectTurnHandle: () => "forged-turn",
      projectChatHandle: () => "forged-thread",
    }),
    attachPresentation: () => () => undefined,
    close: async () => undefined,
  }) as unknown as MountedChatRuntimeLease;
}

test("memory service rejects forged structural mounted leases and wrong profiles before any durable access", async () => {
  const root = await canonicalTestRoot("gamebuddy-memory-forged-");
  try {
    const forged = forgedLease();
    assert.throws(
      () => createMemoryManagementService({ manifest: manifest(root), lease: forged, profile: memoryReadProfile() }),
      /memory_read_service_unavailable/,
    );
    assert.throws(
      () =>
        createMemoryManagementService({
          manifest: manifest(root),
          lease: forged,
          profile: { ...memoryReadProfile() },
        }),
      /memory_read_service_unavailable/,
    );
    // Profile without memory.read is rejected at construction.
    assert.throws(
      () =>
        createMemoryManagementService({
          manifest: manifest(root),
          lease: forged,
          profile: chatListTitleProfile(),
        }),
      /memory_read_service_unavailable/,
    );
    // A non-composed profile is rejected before durable access.
    assert.throws(
      () =>
        createMemoryManagementService({
          manifest: manifest(root),
          lease: forged,
          profile: { ...memoryReadProfile(), routeIds: ["memory.read"] } as unknown as ReturnType<
            typeof composeTavernProfile
          >,
        }),
      /memory_read_service_unavailable/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("memory service source keeps the store, lease and coordinator authority private", async () => {
  const { raw: source, shape: sourceShape } = readSourceShape(new URL("./memory-management.js", import.meta.url));
  // The service composes browser DTOs, the coordinator lease check, and the vendor read projection.
  // It owns no HTTP or direct SQLite access. It no longer resolves the extension ENTRY: the
  // context-engine decoupling moved that to the runtime, and the service imports the vendor's
  // `/memory` facade instead - which is what this asserts now. (The previous assertion named the
  // entry resolver, so it had been failing since that move.)
  // It is loaded DYNAMICALLY (the service keeps the vendor extension out of its static import graph),
  // so this matches the specifier as the compiler emits it.
  assert.match(source, /["']@cortexkit\/pi-magic-context\/memory["']/);
  assert.match(sourceShape, /from ["']\.\.\/browser-contract\/index\.js["']/);
  assert.match(sourceShape, /from ["']\.\.\/\.\.\/runtime\.js["']/);
  assert.match(sourceShape, /from ["']\.\.\/\.\.\/continuity-semantic-production/);
  assert.doesNotMatch(
    source,
    /continuity-semantic-production-coordinator\.internal|transitionMountedProviderStart|transitionMountedPresentation/,
  );
  assert.doesNotMatch(sourceShape, /from ["'][^"']*(node:http|express|router|fetch)[^"']*["']/);
  // Read as the committed bytes, because this one scopes itself with `[^\n]`: on the normalised shape there are no line
  // breaks left to bound it, so the same pattern would scan the whole file and report a match that is not there.
  const executableSource = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(executableSource, /(?:from|import\s*\()[^\n]*sqlite|context\.db|openDatabase/);
});

const mountedPreamble = `
  const [coordinatorUrl, deploymentUrl, serviceUrl, contractUrl, manifestPath, teardownCheckUrl] = process.argv.slice(2);
  const { bindWindowsStaleLockReclaimer } = await import(new URL("../path-lock.js", coordinatorUrl).href);
  const { createBuildWindowsStaleLockReclaimer } = await import(new URL("../windows-stale-lock-reclaimer/index.js", coordinatorUrl).href);
  await bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const { createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest } = await import(coordinatorUrl);
  const { loadHostDeploymentManifest } = await import(deploymentUrl);
  const { createMemoryManagementService } = await import(serviceUrl);
  const { composeTavernProfile } = await import(contractUrl);
  const manifest = await loadHostDeploymentManifest(manifestPath);
  const profile = composeTavernProfile({
    profileId: "gamebuddy.tavern-management.memory-read",
    releaseTier: "tavern_management",
    routeIds: ["bootstrap","state.read","draft.read","draft.save","draft.discard","chat.list","chat.rename","memory.read","memory.mutate"],
    operationIds: ["draft.save","draft.discard","chat.rename","memory.mutate"],
    navigationItemIds: ["chat","memory"],
  });
  const authority = await createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(manifest);
  const lease = await authority.startMountedChatRuntime();
  const run = async (fn) => { try { return { ok: true, value: await fn() }; } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; } };
`;

async function runMountedChild(body: string, root: string): Promise<Record<string, unknown>> {
  const coordinatorUrl = new URL(
    "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js",
    import.meta.url,
  ).href;
  const deploymentUrl = new URL("../../deployment-manifest.js", import.meta.url).href;
  const serviceUrl = new URL("./memory-management.js", import.meta.url).href;
  const teardownCheckUrl = new URL("../../test-fixtures/in-flight-teardown.js", import.meta.url).href;
  const contractUrl = new URL("../browser-contract/index.js", import.meta.url).href;
  const manifestPath = join(root, "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot: root,
      principal,
      bootstrapOperationId: "bootstrap_01",
      authorityGeneration: 1,
    }),
  );
  // The child runs from a real file rather than `--eval`. A child launched with `--input-type=module`
  // carries that flag in its CLI options, Node's Worker inherits the parent's CLI options, and the
  // vendor migration worker loads a file - so it would start as `node --input-type=module <file>` and
  // refuse to load. A script file leaves the child's CLI options empty and every worker starts normally.
  const childPath = join(root, "mounted-child.mjs");
  await writeFile(childPath, mountedPreamble + body);
  const child = spawn(
    process.execPath,
    [childPath, coordinatorUrl, deploymentUrl, serviceUrl, contractUrl, manifestPath, teardownCheckUrl],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  const output: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
  const [code] = (await once(child, "exit")) as [number | null];
  const stderr = Buffer.concat(errors).toString("utf8");
  assert.equal(code, 0, stderr);
  // The child's stderr is where the service reports one bounded reason per failed read or
  // mutation, so every mounted result carries it: a case that asserts the reason sees the bytes.
  return {
    ...(JSON.parse(Buffer.concat(output).toString("utf8")) as Record<string, unknown>),
    stderr,
  };
}

async function mounted(body: string): Promise<Record<string, unknown>> {
  const root = await canonicalTestRoot("gamebuddy-memory-service-");
  try {
    return await runMountedChild(body, root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => undefined);
  }
}

const realWindowsMount = {
  skip:
    process.platform !== "win32"
      ? "the case mounts the real Windows production coordinator, which a POSIX host cannot construct; CI's windows-latest `pnpm test` job is where it runs."
      : false,
};

describe("concurrent cases", { concurrency: 3, ...realWindowsMount }, () => {
  test("mounted memory service projects only safe DTOs for the exact continuity", async () => {
    const results = await mounted(`
    const { TavernBrowserValidatorsV1 } = await import(contractUrl);
    const stub = Object.freeze({
      listMemories: async (input) => {
        if (input.continuityId !== manifest.principal.continuityId) throw new Error("gamebuddy_memory_continuity_mismatch");
        return [
          { playerAuthored: false, stateToken: "tok_abc_original", content: "  The farmer  loves  blueberries.   ", category: "semantic", status: "active" },
          { playerAuthored: false, stateToken: "tok_xyz_original", content: "Mira is a forest spirit.", category: "interaction", status: "permanent" },
          { playerAuthored: false, stateToken: "tok_789_original", content: "Old quest notes.", category: "semantic", status: "archived" },
        ];
      },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const result = await service.read();
    const second = await service.read();
    await service.close();
    const afterClose = await run(async () => await service.read());
    const rawTokens = ["tok_abc_original", "tok_xyz_original", "tok_789_original"];
    const leakedRaw = result.memories.some((m) => rawTokens.includes(m.handle));
    const stableRevision = result.projectionRevision === second.projectionRevision;
    const rawContents = ["The farmer  loves  blueberries.", "Mira is a forest spirit.", "Old quest notes."];
    const contentLeak = rawContents.some((content) => JSON.stringify(result).includes(content));
    process.stdout.write(JSON.stringify({
      result,
      hasPermanent: result.memories.some((m) => m.status === "permanent" && m.pinned === true),
      // Provenance reaches the player: the store only distinguishes the player's own writing from what
      // the companion's machinery produced, and that is the distinction a player audits.
      origins: Object.freeze(result.memories.map((m) => m.origin)),
      hasActiveUnpinned: result.memories.some((m) => m.status === "active" && m.pinned === false),
      hasArchivedUnpinned: result.memories.some((m) => m.status === "archived" && m.pinned === false),
      leakedRaw,
      contentLeak,
      stableRevision,
      schemaOk: TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(result),
      afterClose,
      continuityId: manifest.principal.continuityId,
      exposedKeys: result.memories.map((m) => Object.keys(m).sort()),
      projectionRevisionLen: result.projectionRevision.length,
    }));
    await lease.close();
    await authority.close();
  `);
    const result = results.result as {
      apiVersion: number;
      memories: ReadonlyArray<Readonly<Record<string, unknown>>>;
    };
    assert.equal(result.apiVersion, 1);
    assert.equal(result.memories.length, 3);
    assert.equal(results.hasPermanent, true);
    assert.equal(results.hasActiveUnpinned, true);
    assert.equal(results.hasArchivedUnpinned, true);
    assert.equal(results.leakedRaw, false);
    assert.equal(results.contentLeak, true);
    assert.equal(results.stableRevision, true);
    assert.equal(results.schemaOk, true);
    // Every fixture row is a system-written row, so the projection must call it the companion's - the
    // mapping is the whole point of carrying provenance at all.
    assert.deepEqual(results.origins, ["companion", "companion", "companion"]);
    // Exposure is exactly the bounded player-managed browser DTO, nothing else.
    for (const keys of results.exposedKeys as readonly (readonly string[])[]) {
      assert.deepEqual(keys, ["category", "content", "handle", "origin", "pinned", "status", "title"]);
    }
    assert.equal(results.projectionRevisionLen, 43);
    assert.equal((results.afterClose as { ok: boolean }).ok, false);
    assert.equal(results.continuityId, "continuity_01");
  });

  test("mounted memory service projects a chapter's lifecycle and its provenance as two separate facts", async () => {
    const results = await mounted(`
    const { TavernBrowserValidatorsV1 } = await import(contractUrl);
    const chapter = (chapterId, status, editedAt, content) => ({
      chapterId,
      title: "Week " + chapterId,
      spanStartSequence: chapterId,
      spanEndSequence: chapterId + 10,
      startDate: "2026-10-0" + chapterId,
      endDate: "2026-10-0" + chapterId,
      content,
      status,
      editedAt,
    });
    const stub = Object.freeze({
      listMemories: async () => [],
      // Three rows the store distinguishes by ONE column: the fold's own text, the player's correction of it,
      // and the player's removal of it. The correction replaces the body, not the chapter.
      listChapters: async () => [
        chapter(1, "sealed", null, "She wrote this one."),
        chapter(2, "edited", 1760000000000, "She wrote this one; you corrected it."),
        chapter(3, "deleted", 1760000000001, "She wrote this one; you removed it."),
      ],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const read = await service.read();
    process.stdout.write(JSON.stringify({
      chapters: read.chapters.map((entry) => ({
        status: entry.status,
        editedByPlayer: entry.editedByPlayer,
        content: entry.content,
      })),
      keys: Object.keys(read.chapters[0]).sort(),
      handleCount: new Set(read.chapters.map((entry) => entry.handle)).size,
      schemaOk: TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(read),
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    const chapters = results.chapters as ReadonlyArray<{
      status: string;
      editedByPlayer: boolean;
      content: string;
    }>;
    assert.equal(results.schemaOk, true);
    assert.equal(chapters.length, 3);
    // The lifecycle answers "is this chapter still in her long story": a correction does not take it out, only a
    // removal does. Reading the store's status verbatim made a corrected chapter report itself as `edited`, which
    // is not a lifecycle at all - nothing could then tell a corrected chapter from a missing one.
    assert.deepEqual(
      chapters.map((entry) => entry.status),
      ["sealed", "sealed", "deleted"],
    );
    // The provenance answers "whose words are these": the fold's on the untouched chapter, the player's on the
    // correction, and the player's removal on the tombstone.
    assert.deepEqual(
      chapters.map((entry) => entry.editedByPlayer),
      [false, true, true],
    );
    assert.equal(chapters[1]?.content, "She wrote this one; you corrected it.");
    // Exposure stays the bounded browser DTO: no chapter id, no timestamp, nothing durable.
    assert.deepEqual(results.keys, ["content", "editedByPlayer", "handle", "span", "status", "title"]);
    assert.equal(results.handleCount, 3);
  });

  test("mounted memory service projects every injected Memory row and fingerprints changes beyond row 500", async () => {
    const results = await mounted(`
    const { TavernBrowserValidatorsV1 } = await import(contractUrl);
    let changed = false;
    const stub = Object.freeze({
      listMemories: async () => Array.from({ length: 800 }, (_, i) => ({
        playerAuthored: false,
        stateToken: "tok_" + i,
        content: changed && i === 500 ? "changed row 500" : "row " + i,
        category: i % 2 === 0 ? "semantic" : "interaction",
        status: i % 3 === 0 ? "permanent" : i % 3 === 1 ? "active" : "archived",
      })),
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const first = await service.read();
    const same = await service.read();
    changed = true;
    const changedRead = await service.read();
    process.stdout.write(JSON.stringify({
      first,
      same,
      changedRead,
      firstSchemaOk: TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(first),
      changedSchemaOk: TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(changedRead),
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    const first = results.first as { memories: ReadonlyArray<{ content: string }>; projectionRevision: string };
    const same = results.same as { memories: ReadonlyArray<{ content: string }>; projectionRevision: string };
    const changedRead = results.changedRead as {
      memories: ReadonlyArray<{ content: string }>;
      projectionRevision: string;
    };
    assert.equal(first.memories.length, 800);
    assert.equal(same.memories.length, 800);
    assert.equal(changedRead.memories.length, 800);
    assert.equal(
      first.memories.some((memory) => memory.content === "row 500"),
      true,
    );
    assert.equal(
      changedRead.memories.some((memory) => memory.content === "changed row 500"),
      true,
    );
    assert.equal(results.firstSchemaOk, true);
    assert.equal(results.changedSchemaOk, true);
    assert.equal(first.projectionRevision, same.projectionRevision);
    assert.notEqual(first.projectionRevision, changedRead.projectionRevision);
  });

  test("mounted memory service reads the exact embedded runtime's vendor Memory partition", async () => {
    const results = await mounted(`
    const runtime = await import(new URL("../../runtime.js", serviceUrl).href);
    const { pathToFileURL } = await import("node:url");
    const actualRuntimeCwd = runtime.resolveRuntimePaths(
      manifest.principal,
      manifest.runtimeRoot,
      lease.chatSurfaceSessionId,
    ).runtimeCwd;
    // The player-memory read projection lives on the vendor's /memory subpath, next to the extension
   // entry the runtime resolves. The ENTRY (dist/index.js) boots the Pi extension and does not export
   // it - importing the entry here and reaching for the facade is what this test did, and it had been
   // failing since the facade moved.
   const memoryEntry = new URL("./memory/index.js", pathToFileURL(runtime.resolveMagicContextExtensionEntry()).href);
   const extension = await import(memoryEntry.href);
   // The facade validates its profile binding (profileId + profileRevision), so the direct leg has to
   // pass the same one the service derives from the mounted runtime's identity profile - the earlier
   // two-field call was rejected with invalid_memory_profile_binding.
   const identityProfile = lease.runtimeSession.profile;
   const directFacade = extension.createGameBuddyPlayerMemoryCrudFacade({
   continuityId: manifest.principal.continuityId,
   runtimeCwd: actualRuntimeCwd,
   profileId: identityProfile.profileId,
   profileRevision: identityProfile.revision,
   });
    await directFacade.create({
   continuityId: manifest.principal.continuityId,
   profileId: identityProfile.profileId,
   profileRevision: identityProfile.revision,
   content: "Memory created in the exact mounted runtime",
   });
    const service = createMemoryManagementService({ manifest, lease, profile });
    const read = await service.read();
    process.stdout.write(JSON.stringify({
      actualRuntimeCwd,
      rootRuntimeCwd: manifest.runtimeRoot,
      read,
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.notEqual(results.actualRuntimeCwd, results.rootRuntimeCwd);
    assert.equal(
      (results.read as { memories: Array<{ content: string }> }).memories.some(
        (memory) => memory.content === "Memory created in the exact mounted runtime",
      ),
      true,
    );
  });

  test("a memory the player writes through the panel reads as the player's, and the companion's own reads as hers", async () => {
    const results = await mounted(`
    // The panel's create, over the real vendor store: this is the row the defect made indistinguishable
    // from the companion's own, because the store records it as an agent-path write.
    const service = createMemoryManagementService({ manifest, lease, profile });
    const before = await service.read();
    const written = await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: before.projectionRevision,
      content: "I told her: the farmer likes blueberries.",
    });
    // The companion's side of the same projection, carried by a store row with no player authority
    // behind it. The real authoring path for it is the fork's own test (a historian/agent write), which
    // asserts the field this mapping reads; here the question is only what the Host tells the player.
    const companionRow = Object.freeze({
      listMemories: async () => [{
        playerAuthored: false,
        stateToken: "tok_companion",
        content: "She remembers: the mill opens at nine.",
        category: "semantic",
        status: "active",
      }],
      listChapters: async () => [],
    });
    const companionService = createMemoryManagementService({ manifest, lease, profile }, companionRow);
    const companionRead = await companionService.read();
    process.stdout.write(JSON.stringify({
      written: written.memories.map((memory) => ({ content: memory.content, origin: memory.origin })),
      reread: (await service.read()).memories.map((memory) => ({ content: memory.content, origin: memory.origin })),
      companion: companionRead.memories.map((memory) => ({ content: memory.content, origin: memory.origin })),
    }));
    await companionService.close();
    await service.close();
    await lease.close();
    await authority.close();
  `);
    // The defect: this read was ["companion"], so the panel said "She remembers this" about the player's
    // own sentence and the "I told her this" filter chip was always empty.
    assert.deepEqual(results.reread, [{ content: "I told her: the farmer likes blueberries.", origin: "player" }]);
    // The mutation's own reread agrees with the next read, so the row does not change author on the way out.
    assert.deepEqual(results.written, results.reread);
    assert.deepEqual(results.companion, [{ content: "She remembers: the mill opens at nine.", origin: "companion" }]);
  });

  test("a memory the player locks stays locked until the player unlocks it", async () => {
    const results = await mounted(`
    const service = createMemoryManagementService({ manifest, lease, profile });
    const before = await service.read();
    const written = await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: before.projectionRevision,
      content: "I told her: lock this one.",
    });
    const row = written.memories.find((memory) => memory.content === "I told her: lock this one.");
    const pinned = await service.mutate({
      apiVersion: 1,
      operation: "pin",
      expectedProjectionRevision: written.projectionRevision,
      handle: row.handle,
    });
    const pinnedRow = pinned.memories.find((memory) => memory.content === "I told her: lock this one.");
    const reread = await service.read();
    const rereadRow = reread.memories.find((memory) => memory.content === "I told her: lock this one.");
    const unpinned = await service.mutate({
      apiVersion: 1,
      operation: "unpin",
      expectedProjectionRevision: reread.projectionRevision,
      handle: rereadRow.handle,
    });
    const activeRow = unpinned.memories.find((memory) => memory.content === "I told her: lock this one.");
    process.stdout.write(JSON.stringify({
      pinnedStatus: pinnedRow.status,
      pinnedFlag: pinnedRow.pinned,
      rereadPinned: rereadRow.pinned,
      unpinnedStatus: activeRow.status,
      unpinnedFlag: activeRow.pinned,
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.deepEqual(
      {
        pinnedStatus: results.pinnedStatus,
        pinnedFlag: results.pinnedFlag,
        rereadPinned: results.rereadPinned,
        unpinnedStatus: results.unpinnedStatus,
        unpinnedFlag: results.unpinnedFlag,
      },
      {
        pinnedStatus: "permanent",
        pinnedFlag: true,
        rereadPinned: true,
        unpinnedStatus: "active",
        unpinnedFlag: false,
      },
    );
  });

  test("ongoing notes are visible with their kind and save, can be dismissed, and a locked note survives the drain", async () => {
    const results = await mounted(`
    const { resolveRuntimePaths } = await import(new URL("../../runtime.js", serviceUrl));
    const vendorMemoryUrl = new URL("../../../node_modules/@cortexkit/pi-magic-context/dist/memory/index.js", serviceUrl).href;
    const { recordGameBuddyOngoingNote, pruneGameBuddyOngoingNotes } = await import(vendorMemoryUrl);
    const runtimeCwd = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId).runtimeCwd;
    const continuityId = manifest.principal.continuityId;
    const service = createMemoryManagementService({ manifest, lease, profile });
    await recordGameBuddyOngoingNote({
      continuityId,
      runtimeCwd,
      content: "雨停了她还想着院子里的木椅。",
      ongoingKind: "aftermath",
      saveId: "save_a",
      writtenAtTotalDays: 4,
    });
    await recordGameBuddyOngoingNote({
      continuityId,
      runtimeCwd,
      content: "下次想给他泡热姜茶。",
      ongoingKind: "personal_thought",
      saveId: null,
      writtenAtTotalDays: 4,
    });
    const read = await service.read();
    const first = read.notes.map((note) => ({
      kind: note.kind,
      saveId: note.saveId,
      locked: note.locked,
      content: note.content,
    }));
    const aftermath = read.notes.find((note) => note.kind === "aftermath");
    const locked = await service.mutate({
      apiVersion: 1,
      operation: "lock_note",
      expectedProjectionRevision: read.projectionRevision,
      handle: aftermath.handle,
    });
    const lockFlag = locked.notes.find((note) => note.kind === "aftermath").locked;
    const survived = await pruneGameBuddyOngoingNotes({ continuityId, runtimeCwd, saveId: "save_a", currentTotalDays: 20 });
    const afterPrune = await service.read();
    const withheld = afterPrune.notes.map((note) => note.kind);
    const remaining = afterPrune.notes[0];
    const dismissed = await service.mutate({
      apiVersion: 1,
      operation: "dismiss_note",
      expectedProjectionRevision: afterPrune.projectionRevision,
      handle: remaining.handle,
    });
    const afterDismiss = dismissed.notes.map((note) => note.kind);
    process.stdout.write(JSON.stringify({ first, lockFlag, survived, withheld, afterDismiss }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal(results.lockFlag, true);
    // The personal_thought was drained by the age rule; the locked aftermath survives the same drain.
    assert.equal(results.survived, 1);
    assert.deepEqual(results.withheld, ["aftermath"]);
    assert.deepEqual(results.afterDismiss, []);
    const first = results.first as ReadonlyArray<Record<string, unknown>>;
    assert.equal(first.length, 2);
    assert.ok(first.some((note) => note.kind === "aftermath" && note.saveId === "save_a" && note.locked === false));
    assert.ok(first.some((note) => note.kind === "personal_thought" && note.saveId === null));
  });

  test("mounted memory service mutates only after projection CAS and always returns a fresh safe reread", async () => {
    const results = await mounted(`
    let rows = [{ playerAuthored: false, stateToken: "tok_original", content: "Original", category: "semantic", status: "active" }];
    const writes = [];
    const stub = Object.freeze({
      listMemories: async () => rows,
      create: async ({ content }) => {
        writes.push({ operation: "create", content });
        rows = [...rows, { playerAuthored: true, stateToken: "tok_created", content, category: "semantic", status: "active" }];
      },
      update: async ({ stateToken, content }) => {
        writes.push({ operation: "update", stateToken, content });
        rows = rows.map((row) => row.stateToken === stateToken ? { ...row, stateToken: "tok_updated", content } : row);
      },
      archive: async ({ stateToken }) => {
        writes.push({ operation: "archive", stateToken });
        rows = rows.map((row) => row.stateToken === stateToken ? { ...row, stateToken: "tok_archived", status: "archived" } : row);
      },
      restore: async ({ stateToken }) => {
        writes.push({ operation: "restore", stateToken });
        rows = rows.map((row) => row.stateToken === stateToken ? { ...row, stateToken: "tok_restored", status: "active" } : row);
      },
      delete: async ({ stateToken }) => {
        writes.push({ operation: "delete", stateToken });
        rows = rows.filter((row) => row.stateToken !== stateToken);
      },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const initial = await service.read();
    const created = await service.mutate({ apiVersion: 1, operation: "create", expectedProjectionRevision: initial.projectionRevision, content: "Created" });
    const createdRow = created.memories.find((row) => row.content === "Created");
    const updated = await service.mutate({ apiVersion: 1, operation: "update", expectedProjectionRevision: created.projectionRevision, handle: createdRow.handle, content: "Updated" });
    const updatedRow = updated.memories.find((row) => row.content === "Updated");
    const archived = await service.mutate({ apiVersion: 1, operation: "archive", expectedProjectionRevision: updated.projectionRevision, handle: updatedRow.handle });
    const stale = await run(async () => await service.mutate({ apiVersion: 1, operation: "create", expectedProjectionRevision: initial.projectionRevision, content: "Stale" }));
    process.stdout.write(JSON.stringify({ created, updated, archived, writes, stale }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.deepEqual(results.writes, [
      { operation: "create", content: "Created" },
      { operation: "update", stateToken: "tok_created", content: "Updated" },
      { operation: "archive", stateToken: "tok_updated" },
    ]);
    assert.equal(
      (results.archived as { memories: Array<{ content: string; status: string }> }).memories.find(
        (row) => row.content === "Updated",
      )?.status,
      "archived",
    );
    assert.equal((results.stale as { ok: boolean }).ok, false);
    assert.match((results.stale as { error: string }).error, /memory_mutation_conflict/);
  });

  test("a projection the browser holds still verifies after the service is rebuilt, because it is the row's and not the process's", async () => {
    const results = await mounted(`
    const row = (stateToken, content) => ({ playerAuthored: false, stateToken, content, category: "semantic", status: "active" });
    let rows = [row("tok_keep", "The farmer loves blueberries.")];
    const writes = [];
    const stub = Object.freeze({
      listMemories: async () => rows,
      listChapters: async () => [],
      create: async () => { throw new Error("unexpected create"); },
      update: async ({ stateToken, content }) => {
        writes.push({ stateToken, content });
        rows = rows.map((entry) => entry.stateToken === stateToken ? { ...entry, stateToken: "tok_keep_v2", content } : entry);
      },
      archive: async () => { throw new Error("unexpected archive"); },
      restore: async () => { throw new Error("unexpected restore"); },
      delete: async () => { throw new Error("unexpected delete"); },
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    // The service a page's first read came from: it answers, then it goes away exactly as it does when a
    // mount is rotated, a Chat is torn down and remounted, or the Host restarts.
    const before = createMemoryManagementService({ manifest, lease, profile }, stub);
    const held = await before.read();
    await before.close();
    // The service that answers the NEXT request, over the same durable row.
    const after = createMemoryManagementService({ manifest, lease, profile }, stub);
    const rebuilt = await after.read();
    const outcome = await run(async () => await after.mutate({
      apiVersion: 1,
      operation: "update",
      expectedProjectionRevision: held.projectionRevision,
      handle: held.memories[0].handle,
      content: "The farmer loves strawberries.",
    }));
    process.stdout.write(JSON.stringify({ held, rebuilt, outcome, writes }));
    await after.close();
    await lease.close();
    await authority.close();
  `);
    const held = results.held as {
      projectionRevision: string;
      memories: ReadonlyArray<{ handle: string; content: string }>;
    };
    const rebuilt = results.rebuilt as {
      projectionRevision: string;
      memories: ReadonlyArray<{ handle: string; content: string }>;
    };
    const outcome = results.outcome as { ok: boolean; error?: string; value?: { projectionRevision: string } };
    // The write the browser sends from its held projection lands. Keyed on a per-construction secret it did not:
    // the next service had never minted these values, so the CAS and the handle lookup both refused a row nobody
    // had touched (`memory_mutation_conflict`).
    assert.equal(outcome.ok, true, `the write from the held projection was refused: ${outcome.error ?? "no error"}`);
    assert.deepEqual(results.writes, [{ stateToken: "tok_keep", content: "The farmer loves strawberries." }]);
    // The projection is a function of the rows: a rebuild over unchanged rows reproduces both the handle and the
    // revision, which is what makes the projection the panel holds a value the next service can verify.
    assert.equal(rebuilt.memories[0]!.handle, held.memories[0]!.handle);
    assert.equal(rebuilt.projectionRevision, held.projectionRevision);
    // And the revision is still a CAS: the row it changed now projects a different one.
    assert.notEqual(outcome.value!.projectionRevision, held.projectionRevision);
  });

  test("a read parked inside the service when it is closed is refused by name, and the handle it was holding still addresses the row", async () => {
    const results = await mounted(`
    const { withInFlightTeardownCheck } = await import(teardownCheckUrl);
    let rows = [{ playerAuthored: false, stateToken: "tok_keep", content: "The farmer loves blueberries.", category: "semantic", status: "active" }];
    const writes = [];
    let park;
    const stub = Object.freeze({
      // The second read of this case parks here: that is the panel's read still inside the service
      // when the service behind it is closed.
      listMemories: async () => {
        const held = park;
        park = undefined;
        if (held !== undefined) { held.enter(); await held.released; }
        return rows;
      },
      listChapters: async () => [],
      create: async () => { throw new Error("unexpected create"); },
      update: async ({ stateToken, content }) => {
        writes.push({ stateToken, content });
        rows = rows.map((entry) => entry.stateToken === stateToken ? { ...entry, stateToken: "tok_keep_v2", content } : entry);
      },
      archive: async () => { throw new Error("unexpected archive"); },
      restore: async () => { throw new Error("unexpected restore"); },
      delete: async () => { throw new Error("unexpected delete"); },
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    const before = createMemoryManagementService({ manifest, lease, profile }, stub);
    const held = await before.read();
    const reading = await withInFlightTeardownCheck({
      name: "memory management service: a read parked inside the service when it is closed",
      start: async (inFlight) => { park = inFlight; return await before.read(); },
      teardown: () => before.close(),
      refusals: ["memory_read_service_unavailable"],
    });
    // The service that answers the NEXT request, over the same durable row.
    const after = createMemoryManagementService({ manifest, lease, profile }, stub);
    const outcome = await run(async () => await after.mutate({
      apiVersion: 1,
      operation: "update",
      expectedProjectionRevision: held.projectionRevision,
      handle: held.memories[0].handle,
      content: "The farmer loves strawberries.",
    }));
    process.stdout.write(JSON.stringify({ reading, outcome, writes, held }));
    await after.close();
    await lease.close();
    await authority.close();
  `);
    // The read that was inside the closed service ends: it is refused by the service's own code, not by a
    // closed storage handle and not by hanging.
    assert.equal((results.reading as { outcome: string }).outcome, "refused");
    assert.equal((results.reading as { refusal: string }).refusal, "memory_read_service_unavailable");
    // And the handle the refused read held still addresses the row for the service that replaced it.
    assert.equal((results.outcome as { ok: boolean }).ok, true, (results.outcome as { error?: string }).error);
    assert.deepEqual(results.writes, [{ stateToken: "tok_keep", content: "The farmer loves strawberries." }]);
  });

  test("a handle minted for another continuity never resolves here, even over the same row", async () => {
    const results = await mounted(`
    const rows = [{ playerAuthored: false, stateToken: "tok_shared", content: "The farmer loves blueberries.", category: "semantic", status: "active" }];
    const writes = [];
    const stub = Object.freeze({
      listMemories: async () => rows,
      listChapters: async () => [],
      create: async () => { throw new Error("unexpected create"); },
      update: async (input) => { writes.push(input); },
      archive: async () => { throw new Error("unexpected archive"); },
      restore: async () => { throw new Error("unexpected restore"); },
      delete: async () => { throw new Error("unexpected delete"); },
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    const otherManifest = { ...manifest, principal: { ...manifest.principal, continuityId: "continuity_02" } };
    const mine = createMemoryManagementService({ manifest, lease, profile }, stub);
    const elsewhere = createMemoryManagementService({ manifest: otherManifest, lease, profile }, stub);
    const mineRead = await mine.read();
    const elsewhereRead = await elsewhere.read();
    const stolen = await run(async () => await mine.mutate({
      apiVersion: 1,
      operation: "update",
      expectedProjectionRevision: elsewhereRead.projectionRevision,
      handle: elsewhereRead.memories[0].handle,
      content: "written from the other continuity",
    }));
    const own = await run(async () => await mine.mutate({
      apiVersion: 1,
      operation: "update",
      expectedProjectionRevision: mineRead.projectionRevision,
      handle: mineRead.memories[0].handle,
      content: "written by this continuity",
    }));
    process.stdout.write(JSON.stringify({
      mineHandle: mineRead.memories[0].handle,
      elsewhereHandle: elsewhereRead.memories[0].handle,
      mineRevision: mineRead.projectionRevision,
      elsewhereRevision: elsewhereRead.projectionRevision,
      stolen,
      own,
      writes,
    }));
    await elsewhere.close();
    await mine.close();
    await lease.close();
    await authority.close();
  `);
    // One durable row, two continuities: the handle is a function of both, so it differs.
    assert.notEqual(results.mineHandle, results.elsewhereHandle);
    assert.notEqual(results.mineRevision, results.elsewhereRevision);
    // A command carrying the other continuity's projection is refused...
    assert.equal((results.stolen as { ok: boolean }).ok, false);
    assert.match((results.stolen as { error: string }).error, /memory_mutation_conflict/);
    // ...and the same command from the continuity that owns the row lands, so the refusal is the scope and
    // not a writer that refuses everything.
    assert.equal((results.own as { ok: boolean }).ok, true);
    assert.deepEqual(
      (results.writes as ReadonlyArray<{ continuityId: string; content: string }>).map((write) => ({
        continuityId: write.continuityId,
        content: write.content,
      })),
      [{ continuityId: "continuity_01", content: "written by this continuity" }],
    );
  });

  test("mounted memory service rejects concurrent creates sharing the same projection revision", async () => {
    const results = await mounted(`
    let rows = [];
    const stub = Object.freeze({
      listMemories: async () => rows,
      create: async ({ content }) => {
        rows = [...rows, { playerAuthored: true, stateToken: "tok_" + content, content, category: "semantic", status: "active" }];
      },
      update: async () => { throw new Error("unexpected update"); },
      archive: async () => { throw new Error("unexpected archive"); },
      restore: async () => { throw new Error("unexpected restore"); },
      delete: async () => { throw new Error("unexpected delete"); },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const initial = await service.read();
    const first = await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: initial.projectionRevision,
      content: "First concurrent create",
    });
    const second = await run(async () => await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: initial.projectionRevision,
      content: "Second stale create",
    }));
    const reread = await service.read();
    process.stdout.write(JSON.stringify({ first, second, reread }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.second as { ok: boolean }).ok, false);
    assert.match((results.second as { error: string }).error, /memory_mutation_conflict/);
    assert.deepEqual(
      (results.reread as { memories: Array<{ content: string }> }).memories.map((memory) => memory.content),
      ["First concurrent create"],
    );
  });

  test("mounted memory service maps a vendor CAS conflict to 409 without a stale success projection", async () => {
    const results = await mounted(`
    let rows = [{ playerAuthored: false, stateToken: "tok_original", content: "Original", category: "semantic", status: "active" }];
    const stub = Object.freeze({
      listMemories: async () => rows,
      create: async () => { throw new Error("unexpected create"); },
      update: async () => {
        rows = [{ playerAuthored: false, stateToken: "tok_newer", content: "Concurrent writer won", category: "semantic", status: "active" }];
        throw new Error("Memory state token was not found or is stale");
      },
      archive: async () => { throw new Error("unexpected archive"); },
      restore: async () => { throw new Error("unexpected restore"); },
      delete: async () => { throw new Error("unexpected delete"); },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
      updateChapter: async () => { throw new Error("unexpected chapter update"); },
      deleteChapter: async () => { throw new Error("unexpected chapter delete"); },
      pin: async () => { throw new Error("unexpected pin"); },
      unpin: async () => { throw new Error("unexpected unpin"); },
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, stub);
    const initial = await service.read();
    const target = initial.memories[0];
    const outcome = await run(async () => await service.mutate({
      apiVersion: 1,
      operation: "update",
      expectedProjectionRevision: initial.projectionRevision,
      handle: target.handle,
      content: "Stale browser write",
    }));
    const reread = await service.read();
    process.stdout.write(JSON.stringify({ outcome, reread }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.outcome as { ok: boolean }).ok, false);
    assert.match((results.outcome as { error: string }).error, /memory_mutation_conflict/);
    assert.deepEqual(
      (results.reread as { memories: Array<{ content: string }> }).memories.map((row) => row.content),
      ["Concurrent writer won"],
    );
  });

  test("mounted memory service fails closed on continuity mismatch without exposing partial state", async () => {
    const results = await mounted(`
    const errorStub = Object.freeze({
      listMemories: async () => { throw new Error("gamebuddy_memory_continuity_mismatch"); },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, errorStub);
    const outcome = await run(async () => await service.read());
    process.stdout.write(JSON.stringify({ outcome }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.outcome as { ok: boolean }).ok, false);
    assert.match((results.outcome as { error: string }).error, /memory_read_unavailable/);
  });

  test("mounted memory service fails closed on storage errors and after lease revocation", async () => {
    const results = await mounted(`
    const storageStub = Object.freeze({
      listMemories: async () => { throw new Error("sqlite: database disk image is malformed"); },
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, storageStub);
    const storageOutcome = await run(async () => await service.read());
    // Closing the lease revokes the mount, so a fresh read must fail closed.
    await lease.close();
    const revokedOutcome = await run(async () => await service.read());
    process.stdout.write(JSON.stringify({ storageOutcome, revokedOutcome }));
    await service.close();
    await authority.close();
  `);
    const storageOutcome = results.storageOutcome as { ok: boolean; error: string };
    assert.equal(storageOutcome.ok, false);
    assert.match(storageOutcome.error, /memory_read_storage_unavailable/);
    assert.equal((results.revokedOutcome as { ok: boolean }).ok, false);
    assert.match((results.revokedOutcome as { error: string }).error, /memory_read_service_unavailable/);
  });

  test("mounted memory service rejects malformed or oversized vendor content before it reaches the browser projection", async () => {
    const results = await mounted(`
    const oversizedStub = Object.freeze({
      listMemories: async () => [{
        playerAuthored: false,
        stateToken: "tok_oversized",
        content: "x".repeat(4097),
        category: "semantic",
        status: "active",
      }],
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, oversizedStub);
    const outcome = await run(async () => await service.read());
    process.stdout.write(JSON.stringify({ outcome }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.outcome as { ok: boolean }).ok, false);
    assert.match((results.outcome as { error: string }).error, /memory_read_service_unavailable/);
  });

  test("mounted memory service retains all rows when the projected set exceeds 200 items", async () => {
    const results = await mounted(`
    const { TavernBrowserValidatorsV1 } = await import(contractUrl);
    const largeStub = Object.freeze({
      listMemories: async () => Array.from({ length: 201 }, (_, i) => ({
        playerAuthored: false,
        stateToken: "tok_" + i,
        content: "row " + i,
        category: "semantic",
        status: "active",
      })),
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, largeStub);
    const result = await service.read();
    process.stdout.write(JSON.stringify({
      result,
      schemaOk: TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(result),
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.result as { memories: unknown[] }).memories.length, 201);
    assert.equal(results.schemaOk, true);
  });

  test("mounted memory service uses fixed category labels that never derive from content", async () => {
    const results = await mounted(`
    const longStub = Object.freeze({
      listMemories: async () => [{
        playerAuthored: false,
        stateToken: "tok_long",
        content: "player-private-content-" + "x".repeat(1000),
        category: "semantic",
        status: "active",
      }],
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, longStub);
    const result = await service.read();
    process.stdout.write(JSON.stringify({ title: result.memories[0].title }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal(results.title, "Semantic memory");
  });

  test("a failed read reports one bounded reason on stderr: no stack, no unbounded vendor text", async () => {
    const results = await mounted(`
    const mismatched = Object.freeze({
      listMemories: async () => {
        throw new Error("gamebuddy_memory_continuity_mismatch\\n    at MemoryStore.list (store.js:1:1)");
      },
      listChapters: async () => [],
    });
    const mismatchedService = createMemoryManagementService({ manifest, lease, profile }, mismatched);
    const mismatch = await run(async () => await mismatchedService.read());
    await mismatchedService.close();
    const long = Object.freeze({
      listMemories: async () => { throw new Error("sqlite_outage_marker_" + "x".repeat(900)); },
      listChapters: async () => [],
    });
    const longService = createMemoryManagementService({ manifest, lease, profile }, long);
    const truncated = await run(async () => await longService.read());
    await longService.close();
    process.stdout.write(JSON.stringify({ mismatch, truncated }));
    await lease.close();
    await authority.close();
  `);
    assert.match((results.mismatch as { error: string }).error, /memory_read_unavailable/);
    assert.match((results.truncated as { error: string }).error, /memory_read_storage_unavailable/);
    const reasons = (results.stderr as string).split("\n").filter((line) => line.startsWith("[memory] read failed: "));
    assert.equal(reasons.length, 2);
    // The vendor message's newline is collapsed, so one failure is exactly one line and never a stack.
    assert.match(
      reasons[0]!,
      /^\[memory\] read failed: gamebuddy_memory_continuity_mismatch\s+at MemoryStore\.list \(store\.js:1:1\)$/u,
    );
    // The reason is bounded, so a vendor message cannot grow this channel without limit.
    assert.equal(reasons[1], `[memory] read failed: sqlite_outage_marker_${"x".repeat(279)}`);
  });

  test("a failed mutation reports one bounded reason on stderr", async () => {
    const results = await mounted(`
    const incomplete = Object.freeze({
      listMemories: async () => [{
        playerAuthored: false,
        stateToken: "tok_original",
        content: "Original",
        category: "semantic",
        status: "active",
      }],
      // Chapters: this stub holds none - a valid history for a continuity before its first fold.
      listChapters: async () => [],
      // No create/update/archive: a facade that cannot serve the command it advertises.
    });
    const service = createMemoryManagementService({ manifest, lease, profile }, incomplete);
    const initial = await service.read();
    const outcome = await run(async () => await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: initial.projectionRevision,
      content: "Created",
    }));
    process.stdout.write(JSON.stringify({ outcome }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
    assert.equal((results.outcome as { ok: boolean }).ok, false);
    assert.match((results.outcome as { error: string }).error, /memory_read_service_unavailable/);
    // The client still sees only the canonical code; the reason that distinguishes this from a
    // storage outage is the one bounded line on the diagnostic channel, and nothing else.
    //
    // The child's stderr is shared with the other channels a mounted runtime writes to (the
    // narrative-gate reporter, for one), so this selects the memory channel's own lines exactly as
    // the read test above does. The force is unchanged: exactly one bounded memory-mutation line,
    // and it carries the reason.
    const reasons = (results.stderr as string)
      .split("\n")
      .filter((line) => line.startsWith("[memory] mutation failed: "));
    assert.deepEqual(reasons, ["[memory] mutation failed: memory_read_service_unavailable"]);
  });
});

test("mounted memory service exposes save-bound shared premises and applies player edit, lock and pause through memory.mutate", async () => {
  const results = await mounted(`
    const runtime = await import(new URL("../../runtime.js", serviceUrl).href);
    const { SharedPremisesStore, sharedPremisesStorePath } = await import(new URL("../../shared-premises-store.js", serviceUrl).href);
    const actualRuntimeCwd = runtime.resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId).runtimeCwd;
    const store = new SharedPremisesStore(sharedPremisesStorePath(actualRuntimeCwd));
    await store.applyHistorianUpdate("save_ui", {
      premisesText: "靠窗那张木椅傍晚留给两个人歇脚。",
      canonicalEvidenceIds: ["world_fact:wf_rain"],
      latestEvidenceAtMs: 1,
      writtenAtTotalDays: 5,
    });
    const service = createMemoryManagementService({ manifest, lease, profile });
    const read = await service.read();
    const edited = await service.mutate({
      apiVersion: 1,
      operation: "shared_premises_edit",
      expectedProjectionRevision: read.projectionRevision,
      saveId: "save_ui",
      content: "木椅留给傍晚歇脚，工具别堆上面。",
    });
    const paused = await service.mutate({
      apiVersion: 1,
      operation: "shared_premises_pause",
      expectedProjectionRevision: edited.projectionRevision,
      saveId: "save_ui",
      paused: false,
    });
    const unlocked = await service.mutate({
      apiVersion: 1,
      operation: "shared_premises_lock",
      expectedProjectionRevision: paused.projectionRevision,
      saveId: "save_ui",
      locked: false,
    });
    const stale = await run(async () => await service.mutate({
      apiVersion: 1,
      operation: "shared_premises_pause",
      expectedProjectionRevision: read.projectionRevision,
      saveId: "save_ui",
      paused: true,
    }));
    process.stdout.write(JSON.stringify({
      read: read.sharedPremises,
      edited: edited.sharedPremises,
      paused: paused.sharedPremises,
      unlocked: unlocked.sharedPremises,
      stale,
    }));
    await service.close();
    await lease.close();
    await authority.close();
  `);
  const first = (results.read as Array<Record<string, unknown>>)[0];
  assert.equal(first?.saveId, "save_ui");
  assert.equal(first?.origin, "historian");
  assert.equal(first?.playerLocked, false);
  assert.equal(first?.autoUpdatePaused, false);
  const edited = (results.edited as Array<Record<string, unknown>>)[0];
  assert.equal(edited?.premisesText, "木椅留给傍晚歇脚，工具别堆上面。");
  assert.equal(edited?.origin, "player");
  assert.equal(edited?.playerLocked, true);
  assert.equal(edited?.autoUpdatePaused, true);
  assert.equal((results.paused as Array<Record<string, unknown>>)[0]?.autoUpdatePaused, false);
  assert.equal((results.unlocked as Array<Record<string, unknown>>)[0]?.playerLocked, false);
  assert.equal((results.stale as { ok?: boolean }).ok, false);
});

test("real HTTP management server serves shared premises and persists edits through SharedPremisesStore", async () => {
  const results = await mounted(`
    const runtime = await import(new URL("../../runtime.js", serviceUrl).href);
    const { SharedPremisesStore, sharedPremisesStorePath } = await import(new URL("../../shared-premises-store.js", serviceUrl).href);
    const { startTavernManagementDialogueWebServer } = await import(new URL("../../tavern-management-dialogue-web.js", serviceUrl).href);
    const actualRuntimeCwd = runtime.resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId).runtimeCwd;
    const store = new SharedPremisesStore(sharedPremisesStorePath(actualRuntimeCwd));
    await store.applyHistorianUpdate("save_http", {
      premisesText: "雨天一起煮热姜茶，不匆忙出货。",
      canonicalEvidenceIds: ["world_fact:wf_http"],
      latestEvidenceAtMs: 1,
      writtenAtTotalDays: 2,
    });
    const { PlayerPreferenceStore, playerPreferencePath } = await import(new URL("../../settings/player-preference-store.js", serviceUrl).href);
    const serverProfile = composeTavernProfile({
      profileId: "gamebuddy.tavern-management.chat-list-title",
      releaseTier: "tavern_management",
      routeIds: ["bootstrap", "state.read", "draft.read", "draft.save", "draft.discard", "chat.list", "chat.rename", "memory.read", "memory.mutate", "world-info.read", "world-info.bind", "settings.voice.read", "settings.voice.consent"],
      operationIds: ["draft.save", "draft.discard", "chat.rename", "memory.mutate", "world-info.bind", "settings.voice.read", "settings.voice.consent"],
      navigationItemIds: ["chat", "memory"],
    });
    const service = createMemoryManagementService({ manifest, lease, profile: serverProfile });
    const handle = "A".repeat(43);
    const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const facade = {
      read: async () => ({
        selection: { chatHandle: handle, generation: 1, stateRevision: handle },
        companionDisplayName: "Mira",
        companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
        title: "Farm Chat",
        transcript: [],
        draft: { revision: 0, text: null },
        turn: null,
        worldInfo: null,
        operations: [
          { operationId: "draft.save", labelKey: "tavern.operation.draft.save", availability: "available", routeId: "draft.save" },
          { operationId: "draft.discard", labelKey: "tavern.operation.draft.discard", availability: "available", routeId: "draft.discard" },
          { operationId: "chat.rename", labelKey: "tavern.operation.rename", availability: "available", routeId: "chat.rename" },
        ],
        eventStream: null,
      }),
      readDraft: async () => ({ apiVersion: 1, revision: 0, text: null }),
    };
    const noopService = {
      listChats: async () => ({ apiVersion: 1, chats: [{ handle, title: "Farm Chat", status: "active", managementRevision: 1, isSelected: true, updatedAtMs: 1 }] }),
      renameChatTitle: async () => ({ apiVersion: 1, title: "Farm Chat", managementRevision: 2 }),
      commitOpeningVariant: async () => { throw new Error("unused"); },
      transitionLifecycle: async () => { throw new Error("unused"); },
      readDraft: async () => ({ apiVersion: 1, revision: 0, text: null }),
      saveDraft: async () => ({ apiVersion: 1, revision: 1, text: "draft" }),
      discardDraft: async () => ({ apiVersion: 1, revision: 1, text: null }),
      close: async () => undefined,
    };
    const noopWorldInfo = {
      read: async () => ({ state: "none", revision: handle, items: [] }),
      bind: async () => ({ state: "none", revision: handle, items: [] }),
      close: async () => undefined,
    };
    const prefStore = new PlayerPreferenceStore(playerPreferencePath(actualRuntimeCwd));
    const server = await startTavernManagementDialogueWebServer({
      managementStateFacade: facade,
      managementService: noopService,
      memoryService: service,
      worldInfoService: noopWorldInfo,
      playerPreferenceStore: prefStore,
      profile: serverProfile,
      bootstrapToken: token,
    });
    try {
      const boot = await fetch(server.origin + "/api/tavern/v1/bootstrap", {
        method: "POST",
        headers: { Origin: server.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
      });
      const bootJson = await boot.json();
      const cookie = boot.headers.get("set-cookie").split(";", 1)[0];
      const headers = { Origin: server.origin, Cookie: cookie, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", "X-CSRF-Token": bootJson.csrfToken };
      const initialRes = await fetch(server.origin + "/api/tavern/v1/memory", { headers });
      const initial = await initialRes.json();
      const editedRes = await fetch(server.origin + "/api/tavern/v1/memory", {
        method: "PUT",
        headers,
        body: JSON.stringify({ apiVersion: 1, operation: "shared_premises_edit", expectedProjectionRevision: initial.projectionRevision, saveId: "save_http", content: "热姜茶之外把铜矿也留下。" }),
      });
      const editedJson = await editedRes.json();
      if (boot.status !== 200 || initialRes.status !== 200 || editedRes.status !== 200) {
        throw new Error(JSON.stringify({ bootStatus: boot.status, bootJson, initialStatus: initialRes.status, editedStatus: editedRes.status, editedJson }));
      }
      const pausedRes = await fetch(server.origin + "/api/tavern/v1/memory", {
        method: "PUT",
        headers,
        body: JSON.stringify({ apiVersion: 1, operation: "shared_premises_pause", expectedProjectionRevision: editedJson.projectionRevision, saveId: "save_http", paused: false }),
      });
      const pausedJson = await pausedRes.json();
      await fetch(server.origin + "/api/tavern/v1/memory", {
        method: "PUT",
        headers,
        body: JSON.stringify({ apiVersion: 1, operation: "shared_premises_lock", expectedProjectionRevision: pausedJson.projectionRevision, saveId: "save_http", locked: false }),
      });
      const reloadedService = createMemoryManagementService({ manifest, lease, profile: serverProfile });
      const persisted = await reloadedService.read();
      await reloadedService.close();
      process.stdout.write(JSON.stringify({ bootStatus: boot.status, initialStatus: initialRes.status, editedStatus: editedRes.status, persisted: persisted.sharedPremises, edited: editedJson.sharedPremises }));
    } finally {
      await server.close();
      await service.close();
      await lease.close();
      await authority.close();
    }
  `);
  assert.equal(results.bootStatus, 200);
  assert.equal(results.initialStatus, 200);
  assert.equal(results.editedStatus, 200);
  const persisted = (results.persisted as Array<Record<string, unknown>>)[0];
  assert.equal(persisted?.saveId, "save_http");
  assert.equal(persisted?.premisesText, "热姜茶之外把铜矿也留下。");
  assert.equal(persisted?.origin, "player");
  assert.equal(persisted?.playerLocked, false);
  assert.equal(persisted?.autoUpdatePaused, false);
});
