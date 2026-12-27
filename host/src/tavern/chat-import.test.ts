import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import test from "node:test";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { PlayerPreferenceStore, playerPreferencePath } from "../settings/player-preference-store.js";
import { startTavernManagementDialogueWebServer } from "../tavern-management-dialogue-web.js";
import { composeTavernProfile, CHAT_EXPORT_JSONL_MAX_LENGTH } from "./browser-contract/index.js";
import type { ChatManagementService } from "./chat-management/chat-management-service.js";
import type { TavernManagementState, TavernManagementStateFacade } from "./tavern-management-state.js";
import type { WorldInfoBindingManagementService } from "./world-info-binding/world-info-binding-management-service.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import {
  type ChatImportContext,
  type ChatImportResultV1,
  chatImportIdentityFor,
  createChatImportService,
  importChatThread,
  isChatImportRequestV1,
  parseChatImportJsonl,
} from "./chat-import.js";
import {
  type ChatThreadMessage,
  type ChatThreadStore,
  createChatThreadStore,
  createProfileAwareChatThreadCreationCapability,
} from "./chat-thread-store.js";
import { exportSafeChat, TAVERN_INTERCHANGE_LIMITS_V1 } from "./interchange.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const STORE_KEY = createHash("sha256")
  .update(["player_01", "companion_01", "continuity_01"].join("\u001f"))
  .digest("hex");
const PROFILE_READER = Object.freeze({
  async readExact() {
    return { profileId: "profile_01", revision: 1, canonicalHash: "a".repeat(64) };
  },
});
const KEY = "A".repeat(22);
const SECOND_KEY = "B".repeat(22);

function projectChatHandle(chatThreadId: string, chatSurfaceSessionId: string): string {
  return createHash("sha256").update(`${chatThreadId}\u001f${chatSurfaceSessionId}`, "utf8").digest("base64url");
}

async function withStore(
  run: (root: string, store: ChatThreadStore, context: ChatImportContext) => Promise<void>,
): Promise<void> {
  const root = await canonicalTestRoot("gamebuddy-chat-import-");
  let time = 10_000;
  const store = createChatThreadStore(root, STORE_KEY, () => time++);
  const context: ChatImportContext = Object.freeze({
    store,
    profileReader: PROFILE_READER,
    companionId: "companion_01",
    continuityId: "continuity_01",
    projectChatHandle,
    now: () => 50_000,
  });
  try {
    await run(root, store, context);
  } finally {
    store.close?.();
    await rm(root, { recursive: true, force: true });
  }
}

function chatMessages(count: number): readonly ChatThreadMessage[] {
  const messages: ChatThreadMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    const role = index % 2 === 0 ? ("player" as const) : ("companion" as const);
    messages.push(
      Object.freeze({
        messageId: `message_${String(index).padStart(3, "0")}`,
        role,
        kind: index === 0 ? ("opening" as const) : role === "player" ? ("player" as const) : ("response" as const),
        text: index === 0 ? "Welcome, traveler." : `Message number ${index}.`,
        occurredAtMs: 1_700_000_000_000 + index,
        greetingSource: null,
      }),
    );
  }
  return Object.freeze(messages);
}

test("GameBuddy exportSafeChat round-trips losslessly from both JSONL and wrapped JSON", async () => {
  const source = chatMessages(5);
  const exported = exportSafeChat("chat-source", source, { userName: "Avery", characterName: "Mira" });
  const parsedJsonl = parseChatImportJsonl(exported.jsonl);
  const parsedWrapped = parseChatImportJsonl(JSON.stringify(exported));
  const expected = source.map((message) =>
    Object.freeze({
      role: message.role,
      text: message.text,
      sendDate: message.occurredAtMs,
    }),
  );
  assert.deepEqual(parsedJsonl.messages, expected);
  assert.deepEqual(parsedWrapped.messages, expected);
  assert.equal(parsedJsonl.skippedSystemCount, 0);
  assert.equal(parsedWrapped.skippedSystemCount, 0);
  assert.equal(parsedJsonl.header.characterName, "Mira");
  assert.equal(parsedJsonl.header.userName, "Avery");

  await withStore(async (_root, store, context) => {
    const result = await importChatThread(context, { apiVersion: 1, jsonl: exported.jsonl, title: "Round Trip" }, KEY);
    assert.equal(result.apiVersion, 1);
    assert.equal(result.importedMessageCount, source.length);
    assert.equal(result.skippedSystemCount, 0);
    assert.equal(result.chat.title, "Round Trip");
    assert.equal(result.chat.isSelected, false);
    const identity = chatImportIdentityFor(KEY);
    const state = await store.resumeThread(identity.chatThreadId, identity.chatSurfaceSessionId);
    assert.deepEqual(
      state.messages.map((message) => ({ role: message.role, text: message.text, occurredAtMs: message.occurredAtMs })),
      source.map((message) => ({ role: message.role, text: message.text, occurredAtMs: message.occurredAtMs })),
    );
  });
});

test("tolerant ST JSONL accepts extra fields, swipes fallback, string send_date, and skips system lines", async () => {
  const lines = [
    JSON.stringify({
      user_name: "Kai",
      character_name: "Mira",
      chat_metadata: { integrity: "x", chat_id: "chat-1" },
      create_date: "today",
      character_avatar: "mira.png",
    }),
    JSON.stringify({
      name: "Kai",
      is_user: true,
      is_system: false,
      send_date: "2025-05-12T22:00:00.000Z",
      mes: "Hello there",
      swipes: ["Hello there", "Other"],
      swipe_id: 0,
      extra: { source: "st" },
    }),
    JSON.stringify({
      name: "System",
      is_user: false,
      is_system: true,
      send_date: 123,
      mes: "A system note",
      extra: {},
    }),
    JSON.stringify({
      name: "Mira",
      is_user: false,
      is_system: false,
      send_date: "2025-05-12T22:05:00.000Z",
      mes: "",
      swipes: ["First reply", "Alt reply"],
      swipe_id: 1,
      extra: { model: "x" },
    }),
    JSON.stringify({
      name: "Kai",
      is_user: true,
      is_system: false,
      send_date: 1_700_000_000_000,
      mes: "Fourth line",
      swipes: ["ignored"],
      swipe_id: 5,
      extra: null,
    }),
  ];
  const input = `${lines.join("\n")}\n`;
  const parsed = parseChatImportJsonl(input);
  assert.equal(parsed.header.characterName, "Mira");
  assert.equal(parsed.header.userName, "Kai");
  assert.equal(parsed.skippedSystemCount, 1);
  assert.equal(parsed.messages.length, 3);
  assert.deepEqual(
    parsed.messages.map((message) => ({ role: message.role, text: message.text })),
    [
      { role: "player", text: "Hello there" },
      { role: "companion", text: "Alt reply" },
      { role: "player", text: "Fourth line" },
    ],
  );

  await withStore(async (_root, store, context) => {
    const result = await createChatImportService(context).importChat({ apiVersion: 1, jsonl: input }, SECOND_KEY);
    assert.equal(result.importedMessageCount, 3);
    assert.equal(result.skippedSystemCount, 1);
    assert.equal(result.chat.title, "Mira");
    const identity = chatImportIdentityFor(SECOND_KEY);
    const state = await store.resumeThread(identity.chatThreadId, identity.chatSurfaceSessionId);
    assert.deepEqual(
      state.messages.map((message) => ({
        role: message.role,
        text: message.text,
        occurredAtMs: message.occurredAtMs,
      })),
      [
        { role: "player", text: "Hello there", occurredAtMs: Date.parse("2025-05-12T22:00:00.000Z") },
        { role: "companion", text: "Alt reply", occurredAtMs: Date.parse("2025-05-12T22:05:00.000Z") },
        { role: "player", text: "Fourth line", occurredAtMs: 1_700_000_000_000 },
      ],
    );
  });
});

test("idempotent replay never clobbers existing chats, duplicates messages, or accepts a different payload", async () => {
  await withStore(async (_root, store, context) => {
    const creation = createProfileAwareChatThreadCreationCapability(store, PROFILE_READER);
    await creation.createExplicit({
      chatThreadId: "chat-existing",
      companionId: "companion_01",
      continuityId: "continuity_01",
      chatSurfaceSessionId: "surface-existing",
      opening: "blank",
    });
    await store.appendPlayer("chat-existing", {
      messageId: "existing_player",
      text: "Existing line",
      occurredAtMs: 100,
    });
    const existingBefore = await store.resumeThread("chat-existing", "surface-existing");
    const exported = exportSafeChat("chat-source", chatMessages(3), {
      userName: "Avery",
      characterName: "Mira",
    }).jsonl;

    const first = await importChatThread(context, { apiVersion: 1, jsonl: exported, title: "Imported" }, KEY);
    const second = await importChatThread(context, { apiVersion: 1, jsonl: exported, title: "Imported" }, KEY);
    assert.deepEqual(second, first);
    const identity = chatImportIdentityFor(KEY);
    const importedState = await store.resumeThread(identity.chatThreadId, identity.chatSurfaceSessionId);
    assert.equal(importedState.messages.length, 3);
    const existingAfter = await store.resumeThread("chat-existing", "surface-existing");
    assert.deepEqual(existingAfter.messages, existingBefore.messages);
    assert.equal(existingAfter.thread.updatedAtMs, existingBefore.thread.updatedAtMs);
    const threadIds = (await store.listThreads!()).map((thread) => thread.chatThreadId).sort();
    assert.deepEqual(threadIds, ["chat-existing", identity.chatThreadId].sort());

    const changed = exportSafeChat("chat-source", chatMessages(4), {
      userName: "Avery",
      characterName: "Mira",
    }).jsonl;
    await assert.rejects(
      () => importChatThread(context, { apiVersion: 1, jsonl: changed, title: "Imported" }, KEY),
      /idempotency_conflict/,
    );
    const afterConflict = await store.resumeThread(identity.chatThreadId, identity.chatSurfaceSessionId);
    assert.deepEqual(afterConflict.messages, importedState.messages);
  });
});

test("idempotent replay rejects identical messages with different title, header names, or skipped system count", async () => {
  await withStore(async (_root, store, context) => {
    const messageLines = [
      JSON.stringify({ name: "Avery", is_user: true, send_date: 1_700_000_000_000, mes: "Hello there" }),
      JSON.stringify({ name: "Mira", is_user: false, send_date: 1_700_000_001_000, mes: "Hello back" }),
    ];
    const jsonl = (header: Record<string, unknown>, extraLines: readonly string[] = []): string =>
      [JSON.stringify(header), ...extraLines, ...messageLines].join("\n");
    const systemLine = JSON.stringify({ name: "System", is_user: false, is_system: true, mes: "System note" });
    const baseHeader = { user_name: "Avery", character_name: "Mira", chat_metadata: {} };

    const titleKey = "C".repeat(22);
    const titleIdentity = chatImportIdentityFor(titleKey);
    await importChatThread(context, { apiVersion: 1, jsonl: jsonl(baseHeader), title: "Imported" }, titleKey);
    const titleState = await store.resumeThread(titleIdentity.chatThreadId, titleIdentity.chatSurfaceSessionId);
    await assert.rejects(
      () => importChatThread(context, { apiVersion: 1, jsonl: jsonl(baseHeader), title: "Renamed" }, titleKey),
      /idempotency_conflict/,
    );
    const titleAfter = await store.resumeThread(titleIdentity.chatThreadId, titleIdentity.chatSurfaceSessionId);
    assert.equal(titleAfter.thread.title, "Imported");
    assert.deepEqual(titleAfter.messages, titleState.messages);

    const headerKey = "D".repeat(22);
    await importChatThread(context, { apiVersion: 1, jsonl: jsonl(baseHeader), title: "Imported" }, headerKey);
    await assert.rejects(
      () =>
        importChatThread(
          context,
          { apiVersion: 1, jsonl: jsonl({ ...baseHeader, user_name: "Kai" }), title: "Imported" },
          headerKey,
        ),
      /idempotency_conflict/,
    );
    await assert.rejects(
      () =>
        importChatThread(
          context,
          { apiVersion: 1, jsonl: jsonl({ ...baseHeader, character_name: "Nova" }), title: "Imported" },
          headerKey,
        ),
      /idempotency_conflict/,
    );

    const skippedKey = "E".repeat(22);
    await importChatThread(context, { apiVersion: 1, jsonl: jsonl(baseHeader), title: "Imported" }, skippedKey);
    await assert.rejects(
      () =>
        importChatThread(
          context,
          { apiVersion: 1, jsonl: jsonl(baseHeader, [systemLine]), title: "Imported" },
          skippedKey,
        ),
      /idempotency_conflict/,
    );
  });
});

test("empty, malformed, and oversized inputs are rejected with named codes", () => {
  assert.throws(() => parseChatImportJsonl(""), /^Error: chat_import_empty$/);
  assert.throws(() => parseChatImportJsonl(" \n\t "), /^Error: chat_import_empty$/);
  assert.throws(() => parseChatImportJsonl("not json\n"), /^Error: invalid_interchange_jsonl$/);
  assert.throws(() => parseChatImportJsonl("[]"), /^Error: invalid_interchange_jsonl$/);
  assert.throws(() => parseChatImportJsonl("{}"), /^Error: invalid_interchange_jsonl$/);
  assert.throws(
    () => parseChatImportJsonl(`${JSON.stringify({ mes: 12, is_user: true })}\n`),
    /^Error: invalid_interchange_jsonl$/,
  );
  assert.throws(
    () => parseChatImportJsonl(`${JSON.stringify({ mes: "", swipes: "no", is_user: true })}\n`),
    /^Error: invalid_interchange_jsonl$/,
  );
  assert.throws(
    () => parseChatImportJsonl("x".repeat(CHAT_EXPORT_JSONL_MAX_LENGTH + 1)),
    /^Error: chat_import_too_large$/,
  );
  const header = JSON.stringify({ user_name: "Kai", character_name: "Mira", chat_metadata: {} });
  const tooLongText = "x".repeat(TAVERN_INTERCHANGE_LIMITS_V1.textBytes + 1);
  assert.throws(
    () => parseChatImportJsonl(`${header}\n${JSON.stringify({ mes: tooLongText, is_user: true })}\n`),
    /^Error: chat_import_too_large$/,
  );
  const tooMany = [header];
  for (let index = 0; index <= TAVERN_INTERCHANGE_LIMITS_V1.chatMessages; index += 1) {
    tooMany.push(JSON.stringify({ mes: `line ${index}`, is_user: index % 2 === 0 }));
  }
  assert.throws(() => parseChatImportJsonl(tooMany.join("\n")), /^Error: chat_import_too_large$/);
  assert.equal(isChatImportRequestV1({ apiVersion: 1, jsonl: "x" }), true);
  assert.equal(isChatImportRequestV1({ apiVersion: 2, jsonl: "x" }), false);
  assert.equal(isChatImportRequestV1({ apiVersion: 1, jsonl: "x", extra: true }), false);
  assert.equal(isChatImportRequestV1({ apiVersion: 1, jsonl: "x", title: 5 }), false);
});

const SERVER_TOKEN = "A".repeat(43);
const HANDLE = "A".repeat(43);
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

const STATE: TavernManagementState = {
  selection: { chatHandle: HANDLE, generation: 1, stateRevision: HANDLE },
  companionDisplayName: "Mira",
  companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
  title: "Farm Chat",
  transcript: [],
  draft: { revision: 0, text: null },
  turn: null,
  operations: [],
  worldInfo: null,
};
const FACADE: TavernManagementStateFacade = Object.freeze({
  read: async () => STATE,
  close: async () => undefined,
});
const WORLD_INFO_SERVICE: WorldInfoBindingManagementService = (() => {
  const bound = Object.freeze({ state: "none" as const, revision: HANDLE, items: [] });
  return Object.freeze({
    async read() {
      return bound;
    },
    async setBinding() {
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
})();
const MANAGEMENT_SERVICE: ChatManagementService = Object.freeze({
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

function routeProfile(withExport: boolean) {
  return composeTavernProfile({
    profileId: "gamebuddy.tavern-management.chat-list-title",
    releaseTier: "tavern_management",
    routeIds: withExport ? [...CORE_ROUTES, "chat.export"] : [...CORE_ROUTES],
    operationIds: [...CORE_OPERATIONS],
    navigationItemIds: ["chat", "characters"],
  });
}

async function withServer(
  options: Readonly<{ withExport: boolean; importChat?: ChatImportServiceLike }>,
  run: (origin: string) => Promise<void>,
): Promise<void> {
  const root = await canonicalTestRoot("gamebuddy-chat-import-web-");
  const server = await startTavernManagementDialogueWebServer({
    managementStateFacade: FACADE,
    managementService: MANAGEMENT_SERVICE,
    worldInfoService: WORLD_INFO_SERVICE,
    playerPreferenceStore: new PlayerPreferenceStore(playerPreferencePath(root)),
    ...(options.importChat === undefined ? {} : { chatImportService: options.importChat }),
    profile: routeProfile(options.withExport),
    bootstrapToken: SERVER_TOKEN,
  });
  try {
    await run(server.origin);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

type ChatImportServiceLike = Readonly<{
  importChat(
    command: { apiVersion: 1; jsonl: string; title?: string },
    idempotencyKey: string,
  ): Promise<ChatImportResultV1>;
}>;

async function bootstrapSession(origin: string): Promise<{ csrfToken: string; cookie: string }> {
  const response = await fetch(`${origin}/api/tavern/v1/bootstrap`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ apiVersion: 1, bootstrapToken: SERVER_TOKEN }),
  });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return {
    csrfToken: (JSON.parse(body) as { csrfToken: string }).csrfToken,
    cookie: response.headers.get("set-cookie")!.split(";", 1)[0]!,
  };
}

test("the HTTP chat-import route requires CSRF and key, returns 201, and isolates unavailable profiles", async () => {
  const sample: ChatImportResultV1 = Object.freeze({
    apiVersion: 1,
    chat: Object.freeze({
      handle: `${"C".repeat(42)}A`,
      title: "Imported",
      status: "active" as const,
      managementRevision: 1,
      isSelected: false,
      updatedAtMs: 100,
      preview: "Hello",
    }),
    importedMessageCount: 2,
    skippedSystemCount: 0,
  });
  let calls = 0;
  let seen: Readonly<{ command: unknown; key: string }> | undefined;
  const service: ChatImportServiceLike = Object.freeze({
    async importChat(command, key) {
      calls += 1;
      seen = { command, key };
      return sample;
    },
  });
  const requestBody = JSON.stringify({ apiVersion: 1, jsonl: "line", title: "Imported" });
  await withServer({ withExport: true, importChat: service }, async (origin) => {
    const noSession = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "idempotency-key": KEY },
      body: requestBody,
    });
    assert.equal(noSession.status, 401);
    const session = await bootstrapSession(origin);
    const noCsrf = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "idempotency-key": KEY,
      },
      body: requestBody,
    });
    assert.equal(noCsrf.status, 403);
    const noKey = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "x-csrf-token": session.csrfToken,
      },
      body: requestBody,
    });
    assert.equal(noKey.status, 400);
    const badBody = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "x-csrf-token": session.csrfToken,
        "idempotency-key": KEY,
      },
      body: JSON.stringify({ apiVersion: 1, jsonl: 5 }),
    });
    assert.equal(badBody.status, 400);
    assert.equal(calls, 0);
    const ok = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "x-csrf-token": session.csrfToken,
        "idempotency-key": KEY,
      },
      body: requestBody,
    });
    const body = await ok.text();
    assert.equal(ok.status, 201, body);
    assert.deepEqual(JSON.parse(body), sample);
    assert.deepEqual(seen, { command: { apiVersion: 1, jsonl: "line", title: "Imported" }, key: KEY });
  });
  await withServer({ withExport: false, importChat: service }, async (origin) => {
    const session = await bootstrapSession(origin);
    const response = await fetch(`${origin}/api/tavern/v1/chat/import`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "x-csrf-token": session.csrfToken,
        "idempotency-key": KEY,
      },
      body: requestBody,
    });
    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as { code: string }).code, "profile_operation_unavailable");
  });
});
