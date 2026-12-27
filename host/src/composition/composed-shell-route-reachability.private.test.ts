import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installStardewActionPolicyCatalogueForTest } from "../action-policy/action-policy.test-support.js";
import { composeReferenceGameBrowserProfile } from "../composed-browser-contract/index.js";
import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { resolveRuntimePaths } from "../runtime-identity.js";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import { createTestWindowsReparseInspector } from "../windows-reparse-inspector/index.test-support.js";
import { TavernArtifactStore } from "../tavern/artifact-store.js";
import {
  TavernBrowserValidatorsV1,
  composeReferenceTavernProfile,
  composeTavernProfile,
} from "../tavern/browser-contract/index.js";
import type { BrowserMessageV1 } from "../tavern/browser-contract/index.js";
import { createChatEventStream } from "../tavern/chat-event-stream.js";
import { createChatImportService } from "../tavern/chat-import.js";
import { sliceBrowserMessagesPage } from "../tavern/chat-messages-page.js";
import { searchBrowserMessages } from "../tavern/chat-messages-search.js";
import { openTestChatThreadStore } from "../tavern/chat-thread-store.test-support.js";
import { createCompanionProfileService } from "../tavern/companion-profile-service.js";
import { startComposedReferenceGameStaticShellComposition } from "../tavern/composed-reference-game-static-shell-composition.js";
import { provisionNewCompanion } from "../tavern/new-companion-service.js";
import type { ReferencePipelineStateFacade } from "../tavern/reference-pipeline-state.js";
import { StCardImportService } from "../tavern/st-card-import-service.js";
import { resolveTavernPaths } from "../tavern/tavern-paths.js";

/**
 * The composed production shell, driven through its real loopback listener.
 *
 * The standalone management server can pass while the composed shell returns
 * 404 profile_operation_unavailable for the same route, which is how the chat
 * import route, the message page/search routes and the companion inspector all
 * escaped their focused suites. This suite boots the real composed shell with
 * the real reference/management profiles, real roles and real services, and
 * asserts the wire contract each of those seams owes the browser.
 */
installStardewActionPolicyCatalogueForTest();
bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const BOOTSTRAP_TOKEN = `${"A".repeat(42)}A`;
const PLAYER_ID = "player_composed_route";
const CHAT_HANDLE = `${"B".repeat(42)}A`;
const IMPORT_KEY = "C".repeat(22);
const MOUNTED_IDENTITY = Object.freeze({
  playerId: PLAYER_ID,
  companionId: "companion_composed_route_current",
  continuityId: "continuity_composed_route_current",
});

const CORE_ROUTES = [
  "bootstrap",
  "state.read",
  "draft.read",
  "draft.save",
  "draft.discard",
  "chat.list",
  "chat.rename",
  "world-info.read",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;

const CORE_OPERATIONS = [
  "draft.save",
  "draft.discard",
  "chat.rename",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;

const managementProfile = composeTavernProfile({
  profileId: "gamebuddy.tavern-management.chat-list-title",
  releaseTier: "tavern_management",
  routeIds: [...CORE_ROUTES, "chat.export", "companion.profile.read"],
  operationIds: [...CORE_OPERATIONS, "companion.profile.read"],
  navigationItemIds: ["chat", "characters"],
});

const handleFor = (value: string): string => createHash("sha256").update(value, "utf8").digest("base64url");

function makeMessage(order: number, text: string): BrowserMessageV1 {
  return Object.freeze({
    handle: Buffer.alloc(32, order + 1).toString("base64url"),
    role: order % 2 === 0 ? "companion" : "player",
    text,
    locale: "und",
    order,
    revision: 1,
  });
}

const transcript = Object.freeze([makeMessage(0, "İstanbul"), makeMessage(1, "Meet me in İstanbul tomorrow")]);

const fakeState = Object.freeze({
  selection: Object.freeze({ chatHandle: CHAT_HANDLE, generation: 1, stateRevision: CHAT_HANDLE }),
  companionDisplayName: "Mira",
  companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
  title: "Exact Chat",
  transcript,
  draft: Object.freeze({ revision: 0, text: null }),
  turn: null,
  operations: [],
  eventStream: null,
  worldInfo: null,
  voice: null,
});

const referenceStateFacade = Object.freeze({
  read: async () => fakeState,
  readDraft: async () => Object.freeze({ apiVersion: 1, revision: 0, text: null }),
  readMessagesPage: async (chatHandle: string, query: { before?: number; limit: number }) =>
    sliceBrowserMessagesPage(chatHandle, transcript, query),
  searchMessages: async (chatHandle: string, query: { q: string; limit: number }) =>
    searchBrowserMessages(chatHandle, transcript, query),
  close: async () => undefined,
}) as unknown as ReferencePipelineStateFacade;

const worldInfoService = Object.freeze({
  async read() {
    const bound = Object.freeze({ state: "none" as const, revision: CHAT_HANDLE, items: [] });
    return bound;
  },
  async setBinding() {
    const bound = Object.freeze({ state: "none" as const, revision: CHAT_HANDLE, items: [] });
    return bound;
  },
  async detail() {
    throw new Error("unused_world_info_detail");
  },
  async create() {
    throw new Error("unused_world_info_create");
  },
  async update() {
    throw new Error("unused_world_info_update");
  },
  async delete() {
    throw new Error("unused_world_info_delete");
  },
  async close() {},
});

const managementService = Object.freeze({
  async listChats() {
    return { apiVersion: 1 as const, chats: [] };
  },
  async renameChatTitle() {
    throw new Error("rename_not_used");
  },
  async transitionLifecycle() {
    throw new Error("retention_not_used");
  },
  async commitOpeningVariant() {
    throw new Error("opening_variant_not_used");
  },
  async readDraft() {
    return { apiVersion: 1 as const, revision: 0, text: null };
  },
  async saveDraft() {
    throw new Error("draft_save_not_used");
  },
  async discardDraft() {
    throw new Error("draft_discard_not_used");
  },
  async close() {},
});

const preference = Object.freeze({
  revision: 0,
  locale: null,
  disclosureVersion: null,
  consent: "undecided" as const,
  decidedAtMs: null,
  outputDevice: null,
  persona: null,
  paced: false,
  gamePromptAddition: "",
  appearance: "system" as const,
});

const playerPreferenceStore = Object.freeze({
  async read() {
    return preference;
  },
  async update() {
    return Object.freeze({ ...preference, revision: 1 });
  },
});

function inspector() {
  return createTestWindowsReparseInspector(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    child.stdin.on("data", () => {
      child.stdout.end('{"schemaVersion":1,"result":"regular"}\n');
      child.stderr.end();
      queueMicrotask(() => child.emit("close", 0, null));
    });
    return child as unknown as ChildProcess;
  });
}

async function artifactRoot(root: string): Promise<string> {
  const artifact = join(root, "artifact");
  await mkdir(join(artifact, "assets"), { recursive: true });
  const script = Buffer.from("console.log('shell');\n", "utf8");
  await writeFile(
    join(artifact, "index.html"),
    '<!doctype html><script src="/assets/app-abcdef12.js"></script>',
    "utf8",
  );
  await writeFile(join(artifact, "assets", "app-abcdef12.js"), script);
  await writeFile(
    join(artifact, "tavern-browser-artifact-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      browserContract: "tavern_browser_api/v1",
      profileId: "gamebuddy.tavern.browser.v1",
      entryHtml: "index.html",
      assets: [
        {
          path: "assets/app-abcdef12.js",
          sha256: createHash("sha256").update(script).digest("hex"),
          bytes: script.length,
          mime: "text/javascript",
        },
      ],
    }),
  );
  return artifact;
}

async function provisionImportedCard(root: string) {
  const store = new TavernArtifactStore(root);
  const tavernPaths = resolveTavernPaths(resolveRuntimePaths(MOUNTED_IDENTITY, root), MOUNTED_IDENTITY);
  const importer = new StCardImportService(store, tavernPaths);
  const importId = "import_route_01";
  const card = JSON.stringify({
    spec: "chara_card_v3",
    spec_version: "3.0",
    data: {
      name: "无相",
      description: "A warm, quietly persistent companion.",
      personality: "Attentive partner who listens closely.",
      first_mes: "你回来啦。",
    },
  });
  const imported = await importer.import(importId, card);
  const reviewedFields = imported.candidate.artifact.fields
    .filter((field) => field.eligibility === "profile_eligible_after_explicit_review")
    .map((field) => field.field);
  assert.equal(reviewedFields.length, 4);
  await importer.recordReview(importId, { reviewedFields, approvedAtMs: 1_700_000_000_000 });
  const review = await importer.confirmedReview(importId);
  return await provisionNewCompanion(
    root,
    MOUNTED_IDENTITY.playerId,
    imported.candidate.artifact,
    review,
    undefined as never,
  );
}

test("the real composed shell serves chat import, message page, Unicode message search and the inspector profile", async () => {
  const root = await canonicalTestRoot("gamebuddy-composed-shell-route-");
  const importThreads = openTestChatThreadStore(root, handleFor("chat-import-store"));
  let server: Awaited<ReturnType<typeof startComposedReferenceGameStaticShellComposition>> | undefined;
  try {
    const artifact = await artifactRoot(root);
    const provision = await provisionImportedCard(root);
    const importedHandle = handleFor(`companion:${provision.identity.companionId}`);
    const companionProfileService = createCompanionProfileService({
      store: new TavernArtifactStore(root),
      runtimeRoot: root,
      playerId: MOUNTED_IDENTITY.playerId,
      locale: async () => "zh-CN",
      resolveCompanion: async (handle) =>
        handle === importedHandle
          ? Object.freeze({
              companionId: provision.identity.companionId,
              continuityId: provision.identity.continuityId!,
              name: provision.companion.name,
            })
          : null,
    });
    const chatImportService = createChatImportService({
      store: importThreads,
      profileReader: Object.freeze({
        async readExact() {
          return Object.freeze({
            profileId: "gamebuddy.companion_composed_route_current",
            revision: 1,
            canonicalHash: "a".repeat(64),
          });
        },
      }),
      companionId: MOUNTED_IDENTITY.companionId,
      continuityId: MOUNTED_IDENTITY.continuityId,
      projectChatHandle: (threadId, surfaceId) => handleFor(`chat:${threadId}:${surfaceId}`),
    });
    server = await startComposedReferenceGameStaticShellComposition({
      profile: composeReferenceGameBrowserProfile({ tavernProfile: composeReferenceTavernProfile() }),
      bootstrapToken: BOOTSTRAP_TOKEN,
      referenceStateFacade,
      eventStream: createChatEventStream(),
      artifactRoot: artifact,
      inspector: inspector(),
      management: {
        profile: managementProfile,
        managementService,
        worldInfoService,
        playerPreferenceStore,
        chatImportService,
        companionProfileService,
      },
    });
    const origin = server.origin;
    const jsonl = [
      JSON.stringify({ user_name: "Kai", character_name: "Mira" }),
      JSON.stringify({
        name: "Kai",
        is_user: true,
        is_system: false,
        send_date: 1_700_000_000_000,
        mes: "Hello there",
      }),
      JSON.stringify({
        name: "Mira",
        is_user: false,
        is_system: false,
        send_date: 1_700_000_001_000,
        mes: "Welcome.",
      }),
    ].join("\n");
    const importBody = JSON.stringify({ apiVersion: 1, jsonl, title: "Imported" });

    const unauth = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "idempotency-key": IMPORT_KEY },
      body: importBody,
    });
    const unauthProblem = (await unauth.json()) as { code?: string };
    assert.equal(unauth.status, 401);
    assert.notEqual(unauthProblem.code, "profile_operation_unavailable");

    const bootstrap = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: BOOTSTRAP_TOKEN }),
    });
    const bootstrapText = await bootstrap.text();
    assert.equal(bootstrap.status, 200, bootstrapText);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
    const bootstrapRoot = JSON.parse(bootstrapText) as { chat: { csrfToken: string } };

    const imported = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "x-csrf-token": bootstrapRoot.chat.csrfToken,
        "idempotency-key": IMPORT_KEY,
      },
      body: importBody,
    });
    const importedText = await imported.text();
    assert.equal(imported.status, 201, importedText);
    const importedResult = JSON.parse(importedText) as {
      apiVersion: number;
      importedMessageCount: number;
      skippedSystemCount: number;
      chat: { title: string | null };
    };
    assert.equal(importedResult.apiVersion, 1);
    assert.equal(importedResult.importedMessageCount, 2);
    assert.equal(importedResult.skippedSystemCount, 0);
    assert.equal(importedResult.chat.title, "Imported");

    const pageResponse = await fetch(`${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages?apiVersion=1`, {
      headers: { Origin: origin, Cookie: cookie },
    });
    const pageText = await pageResponse.text();
    assert.equal(pageResponse.status, 200, pageText);
    const page = JSON.parse(pageText) as {
      apiVersion: number;
      chatHandle: string;
      totalCount: number;
      messages: readonly { text: string }[];
    };
    assert.equal(page.apiVersion, 1);
    assert.equal(page.chatHandle, CHAT_HANDLE);
    assert.equal(page.totalCount, 2);
    assert.deepEqual(
      page.messages.map((message) => message.text),
      ["İstanbul", "Meet me in İstanbul tomorrow"],
    );

    const searchResponse = await fetch(
      `${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages/search?apiVersion=1&q=l`,
      { headers: { Origin: origin, Cookie: cookie } },
    );
    const searchText = await searchResponse.text();
    assert.equal(searchResponse.status, 200, searchText);
    const search = JSON.parse(searchText) as {
      apiVersion: number;
      totalMatches: number;
      hits: readonly { snippet: string; matchStart: number; matchLength: number }[];
    };
    assert.equal(search.apiVersion, 1);
    assert.equal(search.totalMatches, 2);
    assert.equal(search.hits.length, 2);
    for (const hit of search.hits) {
      assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "l", searchText);
    }

    const profileResponse = await fetch(`${origin}/api/tavern/v1/companions/${importedHandle}/profile`, {
      headers: { Origin: origin, Cookie: cookie },
    });
    const profileText = await profileResponse.text();
    assert.equal(profileResponse.status, 200, profileText);
    const profile = JSON.parse(profileText) as {
      apiVersion: number;
      name: string;
      persona: { present: boolean; core: string | null; interactionStyle: string | null };
      greetings: { present: boolean };
      habits: { present: boolean; items: readonly unknown[]; staleDisabledIds: readonly unknown[] };
    };
    assert.equal(profile.apiVersion, 1);
    assert.equal(profile.name, "无相");
    assert.equal(profile.persona.present, true);
    assert.equal(profile.persona.core, "A warm, quietly persistent companion.");
    assert.equal(profile.persona.interactionStyle, "Attentive partner who listens closely.");
    assert.equal(profile.greetings.present, true);
    assert.deepEqual(profile.habits, { present: false, items: [], staleDisabledIds: [] });
    assert.equal(TavernBrowserValidatorsV1.CompanionProfileV1Schema.Check(profile), true);
  } finally {
    await server?.close();
    importThreads.close?.();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

type OwnerRouteReachabilityObservations = Readonly<{
  outcome: "resolved" | "rejected";
  errorMessage?: string;
  unauthImportStatus?: number;
  unauthImportCode?: string | null;
  importStatus?: number;
  importBody?: string;
  messagesStatus?: number;
  messagesBody?: string;
  searchStatus?: number;
  searchBody?: string;
}>;

function runOwnerRouteReachabilityFixture(): Promise<OwnerRouteReachabilityObservations> {
  const fixturePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "test-fixtures",
    "desktop-presentation-admission-owner-worker.js",
  );
  return new Promise((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, ["--experimental-test-module-mocks", fixturePath, "route-reachability"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      rejectResult(new Error("owner_route_reachability_fixture_timeout"));
    }, 30_000);
    timeout.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectResult(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectResult(new Error(`owner_route_reachability_fixture_exit_${String(code)}:${stderr || "<no stderr>"}`));
        return;
      }
      try {
        resolveResult(JSON.parse(output) as OwnerRouteReachabilityObservations);
      } catch {
        rejectResult(new Error(`owner_route_reachability_fixture_output_invalid:${output || "<no output>"}`));
      }
    });
  });
}

test("the presentation admission owner forwards the message page and search seams and routes chat import", async () => {
  const observed = await runOwnerRouteReachabilityFixture();
  assert.equal(observed.outcome, "resolved", String(observed.errorMessage ?? "none"));
  assert.equal(observed.unauthImportStatus, 401);
  assert.notEqual(observed.unauthImportCode, "profile_operation_unavailable");
  assert.equal(observed.importStatus, 201, String(observed.importBody ?? "none"));
  const imported = JSON.parse(observed.importBody ?? "null") as {
    apiVersion: number;
    importedMessageCount: number;
    chat: { title: string | null };
  };
  assert.equal(imported.apiVersion, 1);
  assert.equal(imported.importedMessageCount, 2);
  assert.equal(imported.chat.title, "Imported");
  assert.equal(observed.messagesStatus, 200, String(observed.messagesBody ?? "none"));
  const page = JSON.parse(observed.messagesBody ?? "null") as {
    apiVersion: number;
    totalCount: number;
    messages: readonly { text: string }[];
  };
  assert.equal(page.apiVersion, 1);
  assert.equal(page.totalCount, 2);
  assert.deepEqual(
    page.messages.map((message) => message.text),
    ["İstanbul", "Meet me in İstanbul tomorrow"],
  );
  assert.equal(observed.searchStatus, 200, String(observed.searchBody ?? "none"));
  const search = JSON.parse(observed.searchBody ?? "null") as {
    apiVersion: number;
    totalMatches: number;
    hits: readonly { snippet: string; matchStart: number; matchLength: number }[];
  };
  assert.equal(search.apiVersion, 1);
  assert.equal(search.totalMatches, 2);
  assert.equal(search.hits.length, 2);
  for (const hit of search.hits) {
    assert.equal(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength), "l", String(observed.searchBody));
  }
});
