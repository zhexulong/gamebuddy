import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import {
  type ChatRuntimeBindingExecution,
  withConsumedChatRuntimeBinding,
} from "./continuity-semantic-chat-runtime-binding.internal.js";
import { createTestChatRuntimeBinding } from "./continuity-semantic-chat-runtime-binding.test-support.js";
import type { ProductionChatRuntimePermit } from "../continuity-semantic-store/continuity-semantic-production-store.js";
import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { identityKey, resolveRuntimePaths } from "../runtime.js";
import { buildChatCompanionSystemPrompt } from "../companion-prompt-assembly.js";
import {
  DEFAULT_IDENTITY_PROFILE,
  identityProfileHash,
  identityProfileMetadata,
  readIdentityProfile,
  writeIdentityProfile,
} from "../identity-profile.js";
import { createChatThreadStore, createProfileAwareChatThreadCreationCapability } from "../tavern/chat-thread-store.js";
import { TavernConnectionStore, connectionDocumentPath } from "../tavern/connection-store.js";
import { updateMountedCompanionVoice } from "../tavern/companion-voice-service.js";
import { macroTable } from "../tavern/macro-engine.js";
import { createManagedWorldInfoBindingResolver } from "../tavern/world-info-binding/managed-world-info-binding.js";
import { createWorldInfoManagementRepository } from "../tavern/world-info-management/world-info-management.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import {
  PlayerPreferenceStore,
  playerPreferencePath,
  resolveCompanionLocale,
} from "../settings/player-preference-store.js";
import { prepareExactChatRuntimeConstruction } from "./continuity-semantic-chat-runtime-construction.internal.js";
import { isWorldBookSurfaceVisible, validateWorldBook, writeWorldBook } from "../worldbook.js";
import { TavernArtifactStore } from "../tavern/artifact-store.js";
import { resolveTavernPaths, tavernRevisionPath } from "../tavern/tavern-paths.js";
import { validateTavernArtifact } from "../tavern/types.js";

const principal = Object.freeze({ continuityId: "continuity_01", companionId: "companion_01", playerId: "player_01" });

/** One ready, active player connection in that runtime's own connection directory. */
async function activateConnection(agentDir: string): Promise<void> {
  const store = new TavernConnectionStore(agentDir);
  const created = await store.create({
    providerId: "deepseek",
    apiKey: "sk-synthetic-connection-key",
    baseUrl: null,
    apiShape: null,
    modelId: "deepseek-v4-pro",
  });
  const connectionId = created.connections[0]!.connectionId;
  const probed = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4-pro"] });
  await store.activate(connectionId, probed.revision);
}

test.before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

test.after(() => {
  bindWindowsStaleLockReclaimer(undefined);
});

function permit(execution: ChatRuntimeBindingExecution): ProductionChatRuntimePermit {
  return Object.freeze({
    principal: execution.principal,
    operationId: "operation_01",
    requestId: "request_01",
    chatThreadId: "thread_01",
    chatSurfaceSessionId: "chat_session_01",
    runtimeBindingDigest: execution.bindingFacts.runtimeBindingDigest,
    owner: execution.bindingFacts.owner,
    deadlineAtMs: Date.now() + 5_000,
    expected: Object.freeze({ partitionRevision: 1, fenceEpoch: 1, selectionRevision: 1 }),
    payloadDigest: "b".repeat(64),
    fenceToken: "fence_01",
    prepared: Object.freeze({ partitionRevision: 2, fenceEpoch: 2, selectionRevision: 1 }),
  });
}

type FixtureOptions = Readonly<{
  worldInfo?: Readonly<{
    publicTitle: string;
    summary: string;
    entries: readonly Readonly<{ scope: "companion" | "setting"; publicTitle: string; summary: string }>[];
    selectedRevision?: number;
  }>;
  /** The companion's OWN world book, as production binds it: a native binding whose metadata is read from
   * the very file the runtime will read (no `source` field, which is what distinguishes it from a managed
   * World Info binding). This is the path `createManifestDerivedInitialChatExactContentPort` takes. */
  ownWorldBookPath?: string;
  /** A scenario artifact bound on the thread, as a card-provisioned companion binds one. */
  scenario?: Readonly<{ text: string }>;
  /** A player persona artifact bound on the thread, as the Characters panel's own record binds one. */
  persona?: Readonly<{ name: string; description?: string }>;
}>;

async function fixture(options: FixtureOptions = {}) {
  const root = await canonicalTestRoot("chat-runtime-construction-");
  const runtimeRoot = join(root, "runtime");
  await mkdir(runtimeRoot);
  // The player's own connection, because this product ships no model endpoint: a Chat runtime has a
  // model only through what the player activated. Everything below is about the CONTENT a
  // construction materializes, so the model half is established once here instead of in every test.
  // `activateConnection` below is the seam a test uses when the model half is its subject.
  await activateConnection(resolveRuntimePaths(principal, runtimeRoot).agentDir);
  const manifest = Object.freeze({
    schemaVersion: 2 as const,
    topology: "independent_chat_and_game_surfaces" as const,
    runtimeRoot,
    principal,
    bootstrapOperationId: "bootstrap_01",
    authorityGeneration: 1,
  });
  const binding = createTestChatRuntimeBinding({
    manifest,
    ownerProof: Object.freeze({ processId: 42, creationTime100ns: "123456" }),
  });
  let companionWorldBookBinding: import("../tavern/chat-thread-store.js").TavernStableWorldBookBinding | undefined;
  let managedWorldInfoBinding: import("../tavern/chat-thread-store.js").TavernStableManagedWorldInfoBinding | undefined;
  if (options.worldInfo !== undefined) {
    const repository = createWorldInfoManagementRepository(runtimeRoot);
    const created = await repository.create(options.worldInfo);
    managedWorldInfoBinding = await createManagedWorldInfoBindingResolver(repository).bindExact(
      options.worldInfo.publicTitle,
      options.worldInfo.selectedRevision ?? created.revision,
    );
  } else if (options.ownWorldBookPath !== undefined) {
    const { copyFile } = await import("node:fs/promises");
    const { readWorldBook, worldBookMetadata } = await import("../worldbook.js");
    const { identityKey } = await import("../runtime-identity.js");
    // The RUNTIME CWD, not the root: `runtime-identity.ts:107` puts the cwd at
    // `<root>/contexts/<identityKey(identity)>`, provisioning writes the book there
    // (`new-companion-service.ts:202`), and construction reads it there
    // (`continuity-semantic-chat-runtime-construction.internal.ts:306`). Writing it to the root instead is the
    // defect this fixture now guards against: the book was on disk, the runtime never read it, and the
    // companion answered as if it had no book at all.
    const runtimeCwd = join(runtimeRoot, "contexts", identityKey(principal));
    await mkdir(runtimeCwd, { recursive: true });
    const bookPath = join(runtimeCwd, "worldbook.json");
    await copyFile(options.ownWorldBookPath, bookPath);
    const book = await readWorldBook(bookPath);
    const metadata = worldBookMetadata(book);
    companionWorldBookBinding = Object.freeze({
      worldBookId: book.worldBookId,
      revision: metadata.revision,
      canonicalHash: metadata.canonicalHash,
      // Required by the store's validator: a native binding carries its provenance (the reviewed card import
      // is "reviewed-import"; omitting it fails with `invalid_tavern_worldbook_binding`).
      provenance: "reviewed-import" as const,
    });
  }
  const threads = createChatThreadStore(runtimeRoot, identityKey(principal));
  const profile = Object.freeze({
    ...DEFAULT_IDENTITY_PROFILE,
    profileId: "profile_01",
    identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
  });
  const profileMetadata = identityProfileMetadata(profile);
  const profilePaths = resolveRuntimePaths(principal, runtimeRoot, "chat_session_01");
  await writeIdentityProfile(profilePaths.identityProfilePath, profile);
  let scenarioBinding:
    | Readonly<{ kind: "scenario"; sourceId: string; revision: number; canonicalHash: string }>
    | undefined;
  let personaBinding:
    | Readonly<{ kind: "persona"; sourceId: string; revision: number; canonicalHash: string }>
    | undefined;
  if (options.persona !== undefined) {
    const tavernPaths = resolveTavernPaths(profilePaths, principal);
    const sourceId = "persona";
    const written = await new TavernArtifactStore(runtimeRoot).write(
      tavernRevisionPath(join(tavernPaths.playerRoot, "personas", sourceId), 1),
      {
        schemaVersion: 1 as const,
        revision: 1,
        personaId: sourceId,
        name: options.persona.name,
        ...(options.persona.description === undefined ? {} : { description: options.persona.description }),
      },
      validateTavernArtifact,
    );
    personaBinding = Object.freeze({
      kind: "persona" as const,
      sourceId,
      revision: 1,
      canonicalHash: written.canonicalHash,
    });
  }
  if (options.scenario !== undefined) {
    const tavernPaths = resolveTavernPaths(profilePaths, principal);
    const sourceId = "scenario";
    const scenario = await new TavernArtifactStore(runtimeRoot).write(
      tavernRevisionPath(join(tavernPaths.companionRoot, "scenarios", sourceId), 1),
      {
        schemaVersion: 1 as const,
        revision: 1,
        scenarioId: sourceId,
        name: "Scenario",
        description: options.scenario.text,
        text: options.scenario.text,
        provenance: "authored" as const,
        owner: "chat_override" as const,
      },
      validateTavernArtifact,
    );
    scenarioBinding = Object.freeze({
      kind: "scenario" as const,
      sourceId,
      revision: 1,
      canonicalHash: scenario.canonicalHash,
    });
  }
  const creation = createProfileAwareChatThreadCreationCapability(threads, {
    async readExact() {
      return profileMetadata;
    },
  });
  await creation.createExplicit({
    chatThreadId: "thread_01",
    chatSurfaceSessionId: "chat_session_01",
    companionId: principal.companionId,
    continuityId: principal.continuityId,
    ...(companionWorldBookBinding === undefined ? {} : { companionWorldBookBinding }),
    ...(managedWorldInfoBinding === undefined ? {} : { managedWorldInfoBinding }),
    ...(scenarioBinding === undefined ? {} : { scenarioId: scenarioBinding.sourceId }),
    ...(personaBinding === undefined ? {} : { personaId: personaBinding.sourceId }),
    ...(scenarioBinding === undefined && personaBinding === undefined
      ? {}
      : {
          stableArtifactBindings: Object.freeze([
            ...(scenarioBinding === undefined ? [] : [scenarioBinding]),
            ...(personaBinding === undefined ? [] : [personaBinding]),
          ]),
        }),
    opening: "blank",
  });
  return Object.freeze({ root, runtimeRoot, binding, threads, creation });
}

/**
 * Releases both stores a fixture owns before its runtime root is removed.
 *
 * The fixture opens its own store, and `prepareExactChatRuntimeConstruction`
 * opens a second one on the same root. Production releases the construction's
 * store through `closeChatThreadStore()`; the fixture's belongs to the test. Both
 * hold a live SQLite connection, and an unclosed one keeps the runtime root from
 * being removed on Windows.
 */
async function releaseConstructionAndFixture(
  prepared: { readonly closeChatThreadStore?: () => void } | undefined,
  value: { readonly threads: { close?: () => void }; readonly root: string },
): Promise<void> {
  prepared?.closeChatThreadStore?.();
  value.threads.close?.();
  await rm(value.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
test("a root whose player has activated no connection constructs with no Chat model instead of refusing", async () => {
  // The premise this states, and the one `fixture()` above deliberately satisfies: this product
  // ships no model endpoint, so the model a Chat runs with is what the player activated. A root
  // with nothing configured therefore has no model - and it still constructs. A product with no
  // model must open: the player reads the conversation while Settings is where a model is brought,
  // and the surface (not this construction) says the model is missing.
  const root = await canonicalTestRoot("chat-runtime-construction-no-model-");
  const runtimeRoot = join(root, "runtime");
  await mkdir(runtimeRoot);
  const binding = createTestChatRuntimeBinding({
    manifest: Object.freeze({
      schemaVersion: 2 as const,
      topology: "independent_chat_and_game_surfaces" as const,
      runtimeRoot,
      principal,
      bootstrapOperationId: "bootstrap_01",
      authorityGeneration: 1,
    }),
    ownerProof: Object.freeze({ processId: 42, creationTime100ns: "123456" }),
  });
  const threads = createChatThreadStore(runtimeRoot, identityKey(principal));
  const profilePaths = resolveRuntimePaths(principal, runtimeRoot, "chat_session_01");
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    await mkdir(dirname(profilePaths.identityProfilePath), { recursive: true });
    const profile = Object.freeze({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "profile_01",
      identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
    });
    await writeIdentityProfile(profilePaths.identityProfilePath, profile);
    await createProfileAwareChatThreadCreationCapability(threads, {
      async readExact() {
        return identityProfileMetadata(profile);
      },
    }).createExplicit({
      chatThreadId: "thread_01",
      chatSurfaceSessionId: "chat_session_01",
      companionId: principal.companionId,
      continuityId: principal.continuityId,
      opening: "blank",
    });
    prepared = await binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    // `null` is the positive answer: the read happened and found no selection, which is not the same
    // fact as a read that failed. The profile revision is still read, because the thinking level lives
    // there and a player may set it before owning a connection.
    assert.equal(prepared.modelConfig, null);
    assert.equal(prepared.modelProfileRevision, 0);
    // And the same root still selects a model the moment one exists, through the SAME function a
    // mount uses - which is what makes acquiring one a reload rather than a remount.
    assert.equal((await prepared.resolveModelSelection()).modelConfig, null);
    await activateConnection(resolveRuntimePaths(principal, runtimeRoot).agentDir);
    const acquired = await prepared.resolveModelSelection();
    assert.equal(acquired.modelConfig?.provider, "deepseek");
    assert.equal(acquired.modelConfig?.modelId, "deepseek-v4-pro");
  } finally {
    await binding.close();
    prepared?.closeChatThreadStore?.();
    threads.close?.();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Chat construction exposes only the exact catalog materialization handoff", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeStableContextForPiSession("pi_session_01");
    assert.equal(catalog.scope.threadId, "thread_01");
    assert.equal("publishStableContextForPiSession" in prepared, false);
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("a Chat whose connection store cannot be read still mounts, and takes no model from a store it could not read", async () => {
  // The third state, and the one the Chat surface must not turn into a refusal: the mount is what
  // lets the player read the conversation while Settings is where the store is repaired. What it must
  // NOT do is present the broken store as "nothing configured" inside the selection itself - the one
  // owner of the rule answers `unreadable`, and this surface's translation is the single place that
  // decides both outcomes open here.
  const root = await canonicalTestRoot("chat-runtime-construction-unreadable-");
  const runtimeRoot = join(root, "runtime");
  await mkdir(runtimeRoot);
  const binding = createTestChatRuntimeBinding({
    manifest: Object.freeze({
      schemaVersion: 2 as const,
      topology: "independent_chat_and_game_surfaces" as const,
      runtimeRoot,
      principal,
      bootstrapOperationId: "bootstrap_01",
      authorityGeneration: 1,
    }),
    ownerProof: Object.freeze({ processId: 42, creationTime100ns: "123456" }),
  });
  const threads = createChatThreadStore(runtimeRoot, identityKey(principal));
  const profilePaths = resolveRuntimePaths(principal, runtimeRoot, "chat_session_01");
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    await mkdir(dirname(profilePaths.identityProfilePath), { recursive: true });
    const profile = Object.freeze({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "profile_01",
      identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
    });
    await writeIdentityProfile(profilePaths.identityProfilePath, profile);
    await createProfileAwareChatThreadCreationCapability(threads, {
      async readExact() {
        return identityProfileMetadata(profile);
      },
    }).createExplicit({
      chatThreadId: "thread_01",
      chatSurfaceSessionId: "chat_session_01",
      companionId: principal.companionId,
      continuityId: principal.continuityId,
      opening: "blank",
    });
    const agentDir = resolveRuntimePaths(principal, runtimeRoot).agentDir;
    await mkdir(agentDir, { recursive: true });
    await writeFile(connectionDocumentPath(agentDir), "{ not a connection document", "utf8");
    prepared = await binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    assert.equal(prepared.modelConfig, null);
    // The profile was still read, so the level and its revision survive the connection defect.
    assert.equal(prepared.modelProfileRevision, 0);
  } finally {
    await binding.close();
    prepared?.closeChatThreadStore?.();
    threads.close?.();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Chat construction publishes an exact managed World Info revision into the stable catalog", async () => {
  const value = await fixture({
    worldInfo: {
      publicTitle: "Pelican Town",
      summary: "Original town facts.",
      entries: [{ scope: "setting", publicTitle: "Square", summary: "Original square." }],
    },
  });
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeStableContextForPiSession("pi_session_world_info");
    assert.deepEqual(
      catalog.stableSources.map((source) => source.kind),
      ["lorebook_constant"],
    );
    assert.equal(catalog.stableSources[0]?.revision, "1");
    assert.match(catalog.stableSources[0]?.sourceId ?? "", /^managed_world_info_[a-f0-9]{32}$/);
    assert.equal(catalog.stableSources[0]?.content.includes("Original town facts."), true);
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction derives model and exact stable Tavern snapshot from the binding-owned root", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    assert.deepEqual(prepared.identity, principal);
    assert.equal(prepared.runtimeRoot, value.runtimeRoot);
    assert.equal(prepared.surfaceSessionId, "chat_session_01");
    // Nothing to reconcile: the thread runs with the profile it opened under, so the mount states no divergence.
    assert.equal(prepared.profileReconciliation, undefined);
    // The provider and the model are the connection the player activated, read through the same
    // identity-scoped directory the runtime resolves its provider entry from.
    assert.equal(prepared.modelConfig?.provider, "deepseek");
    assert.equal(prepared.modelConfig?.modelId, "deepseek-v4-pro");
    assert.equal(prepared.modelConfig?.thinkingLevel, "high");
    assert.equal(prepared.modelProfileRevision, 0);
    // Chat mounts no speaking pseudo-tool or presentation callback. Native
    // assistant content is observed privately by the bound provider invocation.
    assert.equal(prepared.presentation.admissionProvider, undefined);
    assert.equal(prepared.presentation.textPort, undefined);
    const stableContext = await prepared.materializeStableContextForPiSession("pi_session_genuine");
    assert.equal(stableContext.scope.continuityId, principal.continuityId);
    assert.equal(stableContext.scope.sessionId, "pi_session_genuine");
    assert.notEqual(stableContext.scope.sessionId, prepared.surfaceSessionId);
    assert.deepEqual(stableContext.stableSources, []);
    assert.match(stableContext.canonicalHash, /^[a-f0-9]{64}$/);
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction regenerates the canonical hash for each actual Pi session", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const first = await prepared.materializeStableContextForPiSession("pi_session_one");
    const second = await prepared.materializeStableContextForPiSession("pi_session_two");
    assert.notEqual(first.canonicalHash, second.canonicalHash);
    assert.equal(first.scope.sessionId, "pi_session_one");
    assert.equal(second.scope.sessionId, "pi_session_two");
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("a character-directive save does not strand the Chats that already exist", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const paths = resolveRuntimePaths(principal, value.runtimeRoot, "chat_session_01");
    const refreshThreadBindings = value.threads.refreshCompanionProfileBinding;
    assert.ok(refreshThreadBindings !== undefined);
    const saved = await updateMountedCompanionVoice({
      identityProfilePath: paths.identityProfilePath,
      runtimeCwd: paths.runtimeCwd,
      containmentRoot: paths.root,
      identityKey: identityKey(principal),
      expectedProfileRevision: 1,
      macros: macroTable({ char: "Kohaku", locale: "zh-CN" }),
      voice: { text: "Speak in short, warm sentences." },
      refreshThreadBindings: async (previous, next) =>
        await refreshThreadBindings({
          companionId: principal.companionId,
          continuityId: principal.continuityId,
          previous: Object.freeze({
            profileId: previous.profileId,
            revision: previous.revision,
            canonicalHash: previous.canonicalHash,
          }),
          binding: Object.freeze({
            profileId: next.profileId,
            revision: next.revision,
            canonicalHash: next.canonicalHash,
          }),
        }),
    });
    assert.equal(saved.profileRevision, 2);
    const savedProfileHash = identityProfileHash(await readIdentityProfile(paths.identityProfilePath));
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeStableContextForPiSession("pi_session_after_directive_save");
    assert.equal(catalog.scope.threadId, "thread_01");
    // …and it mounts against the profile the save wrote, not merely against a matching revision:
    // the catalog's own scope carries the new triple, and the directive is what the prompt renders.
    assert.equal(catalog.scope.profile.revision, 2);
    assert.equal(catalog.scope.profile.canonicalHash, savedProfileHash);
    const prompt = buildChatCompanionSystemPrompt(
      await readIdentityProfile(paths.identityProfilePath),
      prepared.presentation.profile.locale,
    );
    assert.match(prompt, /Speak in short, warm sentences\./u, "the mounted prompt carries the new directive");
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction rejects profile metadata drift before publication", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const paths = resolveRuntimePaths(principal, value.runtimeRoot, "chat_session_01");
    const drifted = Object.freeze({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "profile_drift",
      identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
    });
    await writeIdentityProfile(paths.identityProfilePath, drifted);
    await assert.rejects(
      value.binding.executeWithBinding((token) =>
        withConsumedChatRuntimeBinding(token, (execution) =>
          prepareExactChatRuntimeConstruction(execution, permit(execution)),
        ),
      ),
      /chat_runtime_exact_content_unavailable/,
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction rejects a missing exact Tavern thread rather than creating or selecting one", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    await assert.rejects(
      value.binding.executeWithBinding((token) =>
        withConsumedChatRuntimeBinding(token, (execution) =>
          prepareExactChatRuntimeConstruction(
            execution,
            Object.freeze({ ...permit(execution), chatThreadId: "thread_missing" }),
          ),
        ),
      ),
      /chat_runtime_exact_content_unavailable/,
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction refuses a Chat the transcript authority archived", async () => {
  // ADR-0011's 2026-11-16 mediation says the transcript authority (`tavern.sqlite`
  // `lifecycle_status`) alone answers "is this Chat live". This is the refusal that
  // sentence names, driven on a real archive of a real thread: the mount does not
  // consult the semantic catalog here at all, so a semantic `lifecycle` row that still
  // reads `active` (the divergence the ADR records) cannot resurrect the conversation.
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const transitionLifecycle = value.threads.transitionLifecycle;
    if (transitionLifecycle === undefined) throw new Error("the fixture's store serves no lifecycle transition");
    // A survivor, so the archive under test is not the removal that would empty the active list:
    // that refusal is the store's own and belongs to its own test.
    await value.creation.createExplicit({
      chatThreadId: "thread_02",
      chatSurfaceSessionId: "chat_session_02",
      companionId: principal.companionId,
      continuityId: principal.continuityId,
      opening: "blank",
    });
    const archived = await transitionLifecycle({
      chatThreadId: "thread_01",
      chatSurfaceSessionId: "chat_session_01",
      companionId: principal.companionId,
      continuityId: principal.continuityId,
      expectedManagementRevision: 1,
      operation: "archive",
    });
    assert.equal(archived.lifecycleStatus, "archived");
    assert.equal(archived.managementRevision, 2);
    await assert.rejects(
      value.binding.executeWithBinding((token) =>
        withConsumedChatRuntimeBinding(token, (execution) =>
          prepareExactChatRuntimeConstruction(execution, permit(execution)),
        ),
      ),
      /chat_runtime_exact_content_unavailable/,
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction takes the companion language from the player's stored preference", async () => {
  // The runtime must not carry a locale of its own: the same root read by the
  // management surface is what decides the run's language. Since 2026-11-22 the locale states no INSTRUCTION - the
  // chain-of-thought language is the preset's Main, because the canon has no dedicated language setting - so the fact
  // reaches the prompt the way the assembler still owns it: the word that labels the player's own turn.
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const paths = resolveRuntimePaths(principal, value.runtimeRoot, "chat_session_01");
    const store = new PlayerPreferenceStore(playerPreferencePath(value.runtimeRoot));
    // Never configured: the runtime's own default, unchanged from before the
    // preference existed.
    assert.equal(await resolveCompanionLocale(value.runtimeRoot), "zh-CN");
    const english = await store.update(0, { action: "setLocale", locale: "en-US" });
    assert.equal(english.locale, "en-US");
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    assert.equal(prepared.presentation.profile.locale, "en-US");
    // And that value is exactly what the prompt's player-turn label will say.
    const prompt = buildChatCompanionSystemPrompt(DEFAULT_IDENTITY_PROFILE, prepared.presentation.profile.locale);
    assert.match(prompt, /^You: /mu);
    assert.doesNotMatch(prompt, /^你: /mu);
    // A second construction on the same root sees the update: the preference is
    // durable state, not a mount-time snapshot.
    await store.update(english.revision, { action: "setLocale", locale: "zh-CN" });
    assert.equal(await resolveCompanionLocale(value.runtimeRoot), "zh-CN");
    const chinese = buildChatCompanionSystemPrompt(DEFAULT_IDENTITY_PROFILE, "zh-CN");
    assert.match(chinese, /^你: /mu);
    assert.doesNotMatch(chinese, /^You: /mu);
    void paths;
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

test("Chat construction refuses an unreadable language preference instead of guessing", async () => {
  // A corrupt preference must not silently fall back to a language the player did
  // not choose.
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const path = playerPreferencePath(value.runtimeRoot);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not a preference", "utf8");
    await assert.rejects(() => resolveCompanionLocale(value.runtimeRoot), /invalid_player_preference_store/u);
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

// REMOVED (diagnosing-bugs Phase 3, hypothesis (a) confirmed): the test that stood here asserted that a
// keyword-gated entry from the companion's own world book reaches the STABLE catalog. It was red, but its
// red was not the product's behaviour: the fixture creates the thread through
// `createProfileAwareChatThreadCreationCapability` directly, while production creates it through
// `createManifestDerivedInitialChatExactContentPort`, whose `createExplicit` binds the companion's own book
// when the request carries none (`host/src/tavern/initial-chat-exact-content-port.ts:139-141`,
// `companionOwnWorldBookBinding`). With no binding on the thread, `resolveBoundWorldBookSource` is never
// called — a valid probe showed exactly that — so the assertion could never have been green, and removing
// the `constant === true` filter (the other candidate) legitimately changed nothing.
//
// The real seam for this symptom is therefore the PRODUCTION path: thread created through that port (native
// binding present) → construction → `resolveBoundWorldBookSource` forwards only `constant: true` entries
// (that file's L317) → 1 of the reviewed card's 37 entries reaches the context and the other 36
// (keyword-gated, e.g. the 大肥鱼 shyness and the two sisters) do not. The regression test belongs at that
// seam, with the volatile/per-turn channel in scope, and must state which channel it asserts.

// The seam this asserts is the PRODUCTION one: a thread carrying a NATIVE binding for the companion's own
// world book — what `createManifestDerivedInitialChatExactContentPort` binds when the request carries none —
// so `materializeContextForPiSession` reaches
// `resolveBoundWorldBookSource(effectiveBinding, runtimeCwd)`. Two directions: the always-on entry (control,
// which proves the machinery is reached at all) and a keyword-gated one (the reported symptom, where the
// companion answered as if it had no book).
test("Chat construction materializes the companion's own world book (always-on control + keyword-gated)", async () => {
  const { existsSync } = await import("node:fs");
  const { resolve: resolvePath } = await import("node:path");
  const { readWorldBook } = await import("../worldbook.js");
  const { renderWorldBookText } = await import("../tavern/macro-engine.js");
  let repoRoot: string | undefined;
  for (const candidate of [process.cwd(), resolvePath(process.cwd(), ".."), resolvePath(process.cwd(), "..", "..")]) {
    if (existsSync(resolvePath(candidate, "assets/tavern/presets/default-companion/worldbook.json"))) {
      repoRoot = candidate;
      break;
    }
  }
  assert.ok(repoRoot !== undefined, "the reviewed card must be findable from the test cwd");
  const bookPath = resolvePath(repoRoot, "assets/tavern/presets/default-companion/worldbook.json");
  const book = await readWorldBook(bookPath);
  const gameConstantEntry = book.entries.find((entry) => entry.constant === true && entry.surface === "game");
  const keywordEntry = book.entries.find(
    (entry) => entry.constant !== true && isWorldBookSurfaceVisible(entry.surface, "chat"),
  );
  assert.ok(
    gameConstantEntry !== undefined && keywordEntry !== undefined,
    "the reviewed card has a Game-only constant entry and a Chat-visible keyword-gated entry",
  );
  const constantEntry = {
    entryId: "wb-entry-chat-probe",
    title: "CHAT-CONSTANT: 聊天常驻条目",
    content: "SENTINEL-CHAT-CONSTANT: 两位老朋友在农场门口并肩坐着，天色慢慢暗下来。",
    scope: "setting" as const,
    provenance: "authored" as const,
    tokenBudget: "small" as const,
    constant: true,
  };
  const probeRoot = await canonicalTestRoot("chat-runtime-own-book-");
  const probeBookPath = join(probeRoot, "worldbook.json");
  await writeWorldBook(probeBookPath, validateWorldBook({ ...book, entries: [...book.entries, constantEntry] }));
  const value = await fixture({ ownWorldBookPath: probeBookPath });
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    // The DESIRED channel: in "mounted" mode a binding that has not been applied yet resolves to the
    // applied (undefined) one — that is the mount service's job, not construction's — so a fresh thread's
    // own book is reached through the desired materialization, which is exactly where
    // `resolveBoundWorldBookSource` runs.
    const catalog = await prepared.materializeDesiredStableContextForPiSession("pi_session_own_book");
    const materialized = catalog.stableSources.map((source) => source.content).join("\n");
    assert.doesNotMatch(materialized, /\{\{/u, "the book's macros are rendered into the materialization");
    assert.equal(
      materialized.includes(gameConstantEntry.content.slice(0, 12)),
      false,
      "the Game-only always-on entry stays out of the Chat materialization",
    );
    assert.equal(
      materialized.includes(
        renderWorldBookText(constantEntry.content, {
          char: DEFAULT_IDENTITY_PROFILE.identity.name,
          locale: "zh-CN",
        }).slice(0, 12),
      ),
      true,
      "control: the book's always-on entry reaches the materialization",
    );
    // A keyword-gated entry belongs to the PER-TURN channel: `deriveVolatileWorldInfoSources` exposes it as
    // a volatile selection candidate, and Magic Context selects it when the turn's text matches its key.
    // Asserting it on the stable channel (where the tests previously looked) asked the wrong question.
    const volatileContent = catalog.volatileSources.map((source) => source.content).join("\n");
    assert.equal(
      volatileContent.includes(keywordEntry.content.slice(0, 12)),
      true,
      "a keyword-gated fact from the companion's own world book must become a volatile per-turn candidate",
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
    await rm(probeRoot, { recursive: true, force: true });
  }
});

// The failures this catches, both halves of one defect. The Chat assembly rendered the
// book with `{ char: null }`, so an entry whose prose names the companion by {{char}}
// stayed unresolved, `hasUnrenderedMacro` classified it illegal, and it was filtered
// out - the entry never reached the model and nothing anywhere said so. The name is
// available on that path: the identity profile construction already verified against
// the thread binding, the same authority the Game surface renders its own book with.
test("a {{char}} entry reaches the materialization, and an entry nothing can render is reported instead of vanishing", async () => {
  const { join: joinPath } = await import("node:path");
  const bookRoot = await canonicalTestRoot("chat-runtime-worldbook-macros-");
  const bookPath = joinPath(bookRoot, "worldbook.json");
  await writeWorldBook(
    bookPath,
    validateWorldBook({
      schemaVersion: 1,
      worldBookId: "worldbook_macro",
      revision: 1,
      alwaysOnPremise: "农场的清晨。",
      entries: [
        {
          entryId: "wb-char",
          title: "{{char}}的农场誓约",
          content: "{{char}}与{{user}}共享农场。",
          scope: "setting",
          provenance: "authored",
          tokenBudget: "small",
          constant: true,
        },
        {
          entryId: "wb-unknown",
          title: "Unknown",
          content: "这行引用了{{not_a_macro}}。",
          scope: "setting",
          provenance: "authored",
          tokenBudget: "small",
          constant: true,
        },
      ],
    }),
  );
  const value = await fixture({ ownWorldBookPath: bookPath });
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  const stderrWrite = process.stderr.write;
  let diagnostics = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    diagnostics += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stderr.write;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeDesiredStableContextForPiSession("pi_session_macro_book");
    const materialized = catalog.stableSources.map((source) => source.content).join("\n");
    const companionName = DEFAULT_IDENTITY_PROFILE.identity.name;
    assert.equal(
      materialized.includes(`${companionName}的农场誓约`),
      true,
      "the companion's own name resolves {{char}} in the entry's title",
    );
    assert.equal(
      materialized.includes(`${companionName}与你共享农场。`),
      true,
      "and in its body, beside the player reference the run's language gives",
    );
    assert.doesNotMatch(materialized, /\{\{/u, "no raw macro reaches the companion's context");
    assert.doesNotMatch(materialized, /not_a_macro/u, "an entry the table cannot render is omitted");
    // A silently missing lorebook entry is a loss nobody notices until the companion
    // contradicts her own background, so the omission is named where it can be seen.
    assert.match(diagnostics, /omitting world book entry wb-unknown/u, "the omission is reported");
    assert.match(diagnostics, /Unknown/u, "the report names the entry");
  } finally {
    process.stderr.write = stderrWrite;
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

// The other half of "this entry reaches her context": an entry the player switched OFF must reach
// nothing. It stays in the book (so nothing was deleted on her behalf) and it is skipped at BOTH
// assembly seams - the always-on block and the per-turn candidates - because a switch that only
// silenced one of them would still let the entry ride into the prompt through the other.
test("a switched-off world-book entry reaches neither the always-on block nor the per-turn candidates", async () => {
  const { join: joinPath } = await import("node:path");
  const { readWorldBook } = await import("../worldbook.js");
  const bookRoot = await canonicalTestRoot("chat-runtime-worldbook-enabled-");
  const bookPath = joinPath(bookRoot, "worldbook.json");
  const entry = (entryId: string, title: string, content: string, extra: Record<string, unknown>) => ({
    entryId,
    title,
    content,
    scope: "setting" as const,
    provenance: "authored" as const,
    tokenBudget: "small" as const,
    ...extra,
  });
  await writeWorldBook(
    bookPath,
    validateWorldBook({
      schemaVersion: 1,
      worldBookId: "worldbook_switched",
      revision: 1,
      alwaysOnPremise: "农场的清晨。",
      entries: [
        entry("wb-const-on", "SENTINEL-CONSTANT-ON", "SENTINEL-CONSTANT-ON 始终随行。", { constant: true }),
        entry("wb-const-off", "SENTINEL-CONSTANT-OFF", "SENTINEL-CONSTANT-OFF 被停用。", {
          constant: true,
          enabled: false,
        }),
        entry("wb-key-on", "SENTINEL-KEYWORD-ON", "SENTINEL-KEYWORD-ON 是雨天的事。", { keys: ["雨天"] }),
        entry("wb-key-off", "SENTINEL-KEYWORD-OFF", "SENTINEL-KEYWORD-OFF 是晴天的事。", {
          keys: ["晴天"],
          enabled: false,
        }),
      ],
    }),
  );
  // The field is accepted AND stored: the durable book carries all four entries, two of them off.
  const stored = await readWorldBook(bookPath);
  assert.deepEqual(
    stored.entries.map((candidate) => candidate.enabled === false),
    [false, true, false, true],
    "the switch is a durable fact the book keeps, not a row the import threw away",
  );
  const value = await fixture({ ownWorldBookPath: bookPath });
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeDesiredStableContextForPiSession("pi_session_switched_book");
    const materialized = catalog.stableSources.map((source) => source.content).join("\n");
    const volatile = catalog.volatileSources.map((source) => source.content).join("\n");
    assert.equal(materialized.includes("SENTINEL-CONSTANT-ON"), true, "control: an enabled always-on entry is carried");
    assert.equal(materialized.includes("SENTINEL-CONSTANT-OFF"), false, "a switched-off always-on entry is not");
    assert.equal(volatile.includes("SENTINEL-KEYWORD-ON"), true, "control: an enabled keyword entry is a candidate");
    assert.equal(volatile.includes("SENTINEL-KEYWORD-OFF"), false, "a switched-off keyword entry is not");
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

// The scenario half of the same defect: the browser Scenario panel was fixed to
// render the card's own macros (`withScenarioSurfaceMacros`), but the Chat catalog
// still handed the scenario's raw `text` to the model. The companion's name and
// the run's language are already resolved on this path - the same authority the
// world book renders through - so the catalog must render the scenario with them.
test("Chat construction renders the bound scenario's own macros into the catalog", async () => {
  const authored = "{{user}}与青梅竹马{{char}}一起在农场收菜。";
  const value = await fixture({ scenario: { text: authored } });
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const catalog = await prepared.materializeStableContextForPiSession("pi_session_scenario_macros");
    const content = catalog.stableSources.find((source) => source.kind === "scenario")?.content ?? "";
    const companionName = DEFAULT_IDENTITY_PROFILE.identity.name;
    assert.equal(content.includes(companionName), true, "{{char}} resolves to the companion's profile name");
    assert.equal(content.includes("你"), true, "{{user}} resolves to the run's player reference");
    assert.doesNotMatch(content, /\{\{/u, "no raw macro reaches the companion's context");
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

/**
 * The preset's `{{persona}}` and `{{scenario}}` read the artifacts the THREAD bound, at the revision it bound - the same
 * two records the catalogue above renders, resolved by the same `readBoundStableArtifact`.
 *
 * The pair of readings is the point. Bound: both arrive, so a preset's Main Prompt renders the character instead of two
 * literal tokens. Unbound: neither key exists at all, because "this chat bound no persona" is what makes the macro keep
 * its token and report its name - an empty value would read as a persona that exists and is blank.
 */
test("Chat construction carries the thread's bound persona and scenario for the preset's macros", async () => {
  const bound = await fixture({
    persona: { name: "阿远", description: "星谷唯一会修水泵的人。" },
    scenario: { text: "夏末的傍晚，两人刚收完最后一筐防风草。" },
  });
  let preparedBound: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    preparedBound = await bound.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    assert.equal(preparedBound.presetThreadSources.persona?.name, "阿远");
    assert.equal(preparedBound.presetThreadSources.persona?.description, "星谷唯一会修水泵的人。");
    assert.equal(preparedBound.presetThreadSources.scenario?.text, "夏末的傍晚，两人刚收完最后一筐防风草。");
  } finally {
    await bound.binding.close();
    await releaseConstructionAndFixture(preparedBound, bound);
  }

  const bare = await fixture();
  let preparedBare: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    preparedBare = await bare.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    assert.deepEqual(
      preparedBare.presetThreadSources,
      Object.freeze({}),
      "a chat with no bound persona or scenario carries neither, so those two macros keep their tokens",
    );
  } finally {
    await bare.binding.close();
    await releaseConstructionAndFixture(preparedBare, bare);
  }
});

/**
 * The profile file is MUTABLE and the transcript is not: a Chat written under profile revision 1 must still open after
 * the player saves her character to revision 2, even when nothing carried the pin forward.
 *
 * `character.voice.update` writes the profile FILE and then the thread pins, as two separate durable writes; a process
 * that dies between them - or a player who restores a root by hand - leaves every Chat of that companion pinned to a
 * profile the file no longer holds. Before this test the mount answered `chat_runtime_exact_content_unavailable` for
 * every such Chat, permanently, which made one interrupted save silently destroy the readability of the whole history.
 */
test("a profile saved behind the Chat still opens: the mount binds the current profile and says the pin moved", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const paths = resolveRuntimePaths(principal, value.runtimeRoot, "chat_session_01");
    const authored = Object.freeze({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "profile_01",
      identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
    });
    // The save the crash interrupted: the FILE moved to revision 2, the pins did not.
    const saved = Object.freeze({
      ...authored,
      revision: 2,
      identity: Object.freeze({ ...authored.identity, continuity: "Keep the shared evening, and remember the rain." }),
    });
    await writeIdentityProfile(paths.identityProfilePath, saved);
    const savedHash = identityProfileHash(saved);

    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    // The catalog the model reads is the CURRENT profile, not the one the pin still named.
    const catalog = await prepared.materializeStableContextForPiSession("pi_session_after_profile_save");
    assert.equal(catalog.scope.profile.revision, 2);
    assert.equal(catalog.scope.profile.canonicalHash, savedHash);
    // The mount says what it did, and both hashes are on the thread afterwards.
    const reconciled = prepared.profileReconciliation;
    assert.deepEqual(reconciled?.pinned, { revision: 1, canonicalHash: identityProfileHash(authored) });
    assert.deepEqual(reconciled?.mounted, { revision: 2, canonicalHash: savedHash });
    const thread = (await value.threads.resumeThread("thread_01", "chat_session_01")).thread;
    assert.equal(thread.profileRevision, 2);
    assert.equal(thread.profileCanonicalHash, savedHash);
    assert.equal(
      thread.authoredProfileCanonicalHash,
      identityProfileHash(authored),
      "the thread still says which profile its history was written under",
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

/**
 * The same divergence with the two sides swapped: the pin was carried to revision 2 while the file stayed at 1 (a save
 * whose file write was rolled back, or a hand-restored root).
 *
 * The file is the only profile that exists, so that is what the mount runs with - and the pin is re-recorded to it, so
 * nothing durable keeps claiming a revision the profile does not have.
 */
test("a pin ahead of the profile file still opens, and it is re-recorded to the profile the file holds", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const authored = Object.freeze({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "profile_01",
      identity: Object.freeze({ ...DEFAULT_IDENTITY_PROFILE.identity }),
    });
    const refresh = value.threads.refreshCompanionProfileBinding;
    assert.ok(refresh !== undefined, "the store that owns the pins must be able to move them");
    const ahead = Object.freeze({ profileId: "profile_01", revision: 2, canonicalHash: "c".repeat(64) });
    const moved = await refresh({
      companionId: principal.companionId,
      continuityId: principal.continuityId,
      previous: Object.freeze({
        profileId: authored.profileId,
        revision: authored.revision,
        canonicalHash: identityProfileHash(authored),
      }),
      binding: ahead,
    });
    assert.equal(moved, 1);

    prepared = await value.binding.executeWithBinding((token) =>
      withConsumedChatRuntimeBinding(token, (execution) =>
        prepareExactChatRuntimeConstruction(execution, permit(execution)),
      ),
    );
    const reconciled = prepared.profileReconciliation;
    assert.deepEqual(reconciled?.pinned, { revision: 2, canonicalHash: "c".repeat(64) });
    assert.deepEqual(reconciled?.mounted, { revision: 1, canonicalHash: identityProfileHash(authored) });
    const thread = (await value.threads.resumeThread("thread_01", "chat_session_01")).thread;
    assert.equal(thread.profileRevision, 1);
    assert.equal(thread.profileCanonicalHash, identityProfileHash(authored));
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});

/**
 * The one refusal that must survive: a profile file that cannot be parsed has no canonical bytes to bind to, so there is
 * nothing to run the conversation with - and the refusal names the parse failure instead of hiding it behind the
 * generic name.
 */
test("a profile file that cannot be parsed still refuses the mount, and it names the parse failure", async () => {
  const value = await fixture();
  let prepared: Awaited<ReturnType<typeof prepareExactChatRuntimeConstruction>> | undefined;
  try {
    const paths = resolveRuntimePaths(principal, value.runtimeRoot, "chat_session_01");
    await writeFile(paths.identityProfilePath, "{ not a profile", "utf8");
    await assert.rejects(
      value.binding.executeWithBinding((token) =>
        withConsumedChatRuntimeBinding(token, (execution) =>
          prepareExactChatRuntimeConstruction(execution, permit(execution)),
        ),
      ),
      (error: Error) =>
        /chat_runtime_exact_content_unavailable/u.test(error.message) &&
        /the identity profile could not be read: /u.test(error.message) &&
        /JSON/u.test(error.message),
    );
  } finally {
    await value.binding.close();
    await releaseConstructionAndFixture(prepared, value);
  }
});
