import { createHash } from "node:crypto";
import {
  CHAT_EXPORT_JSONL_MAX_LENGTH,
  chatListPreviewText,
  type ChatListEntryV1,
  TAVERN_BROWSER_API_VERSION,
  TavernBrowserValidatorsV1,
} from "./browser-contract/index.js";
import {
  type ChatThreadState,
  type ChatThreadStore,
  classifyInitialChatExactContentFailure,
  createProfileAwareChatThreadCreationCapability,
  type IdentityProfileMetadataReader,
} from "./chat-thread-store.js";
import { decodeSafeInterchange, TAVERN_INTERCHANGE_LIMITS_V1 } from "./interchange.js";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;
const CHAT_IMPORT_THREAD_PREFIX = "chat-import-";
const CHAT_IMPORT_SURFACE_PREFIX = "surface-import-";

export type ChatImportRequestV1 = Readonly<{
  apiVersion: 1;
  jsonl: string;
  title?: string;
}>;

export type ChatImportResultV1 = Readonly<{
  apiVersion: 1;
  chat: ChatListEntryV1;
  importedMessageCount: number;
  skippedSystemCount: number;
}>;

export type ParsedChatImportMessage = Readonly<{
  role: "player" | "companion";
  text: string;
  sendDate: unknown;
}>;

export type ParsedChatImport = Readonly<{
  header: Readonly<{ userName: string | null; characterName: string | null }>;
  messages: readonly ParsedChatImportMessage[];
  skippedSystemCount: number;
}>;

export type ChatImportContext = Readonly<{
  store: ChatThreadStore;
  profileReader: IdentityProfileMetadataReader;
  companionId: string;
  continuityId: string;
  projectChatHandle: (chatThreadId: string, chatSurfaceSessionId: string) => string;
  now?: () => number;
}>;

export type ChatImportService = Readonly<{
  importChat(command: ChatImportRequestV1, idempotencyKey: string): Promise<ChatImportResultV1>;
}>;

export function chatImportIdentityFor(
  idempotencyKey: string,
): Readonly<{ chatThreadId: string; chatSurfaceSessionId: string }> {
  return Object.freeze({
    chatThreadId: `${CHAT_IMPORT_THREAD_PREFIX}${idempotencyKey}`,
    chatSurfaceSessionId: `${CHAT_IMPORT_SURFACE_PREFIX}${idempotencyKey}`,
  });
}

export function isChatImportRequestV1(value: unknown): value is ChatImportRequestV1 {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  if (!keys.every((key) => key === "apiVersion" || key === "jsonl" || key === "title")) return false;
  if (value.apiVersion !== 1 || typeof value.jsonl !== "string") return false;
  if ("title" in value && value.title !== undefined && typeof value.title !== "string") return false;
  return true;
}

export function isChatImportResultV1(value: unknown): value is ChatImportResultV1 {
  if (!record(value)) return false;
  const keys = Object.keys(value);
  if (
    !keys.every(
      (key) => key === "apiVersion" || key === "chat" || key === "importedMessageCount" || key === "skippedSystemCount",
    )
  )
    return false;
  return (
    value.apiVersion === 1 &&
    TavernBrowserValidatorsV1.ChatListEntryV1Schema.Check(value.chat) &&
    nonNegativeSafeInteger(value.importedMessageCount) &&
    nonNegativeSafeInteger(value.skippedSystemCount)
  );
}

export function parseChatImportJsonl(input: string): ParsedChatImport {
  if (typeof input !== "string") throw new Error("invalid_interchange_jsonl");
  if (input.length > CHAT_EXPORT_JSONL_MAX_LENGTH) throw new Error("chat_import_too_large");
  if (input.trim().length === 0) throw new Error("chat_import_empty");
  const strict = tryDecodeStrictInterchange(input);
  if (strict !== undefined) return strict;
  return parseTolerantStJsonl(input);
}

export function createChatImportService(context: ChatImportContext): ChatImportService {
  return Object.freeze({
    importChat: (command, idempotencyKey) => importChatThread(context, command, idempotencyKey),
  });
}

function importMetadataDigest(parsed: ParsedChatImport, explicitTitle: string | undefined): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "gamebuddy-chat-import-metadata/v1",
        parsed.header.characterName,
        parsed.header.userName,
        parsed.skippedSystemCount,
        explicitTitle ?? null,
      ]),
    )
    .digest("hex");
}

function assertReplayMatches(
  state: ChatThreadState,
  idempotencyKey: string,
  metadataDigest: string,
  messages: readonly ParsedChatImportMessage[],
): void {
  if (state.messages.length > messages.length) throw new Error("idempotency_conflict");
  for (let index = 0; index < state.messages.length; index += 1) {
    const existing = state.messages[index]!;
    const expected = messages[index]!;
    const expectedKind = expected.role === "player" ? "player" : "response";
    if (
      existing.role !== expected.role ||
      existing.kind !== expectedKind ||
      existing.text !== expected.text ||
      existing.messageId !== importedMessageId(idempotencyKey, metadataDigest, index)
    )
      throw new Error("idempotency_conflict");
  }
  if (state.messages.length < messages.length && (state.thread.title ?? null) !== null)
    throw new Error("idempotency_conflict");
}

async function openOrReplayImportThread(
  context: ChatImportContext,
  chatThreadId: string,
  chatSurfaceSessionId: string,
): Promise<{ state: ChatThreadState; replay: boolean }> {
  const creation = createProfileAwareChatThreadCreationCapability(context.store, context.profileReader);
  try {
    const state = await creation.createExplicit({
      chatThreadId,
      companionId: context.companionId,
      continuityId: context.continuityId,
      chatSurfaceSessionId,
      opening: "blank",
    });
    return { state, replay: false };
  } catch (error) {
    if (classifyInitialChatExactContentFailure(error) !== "already_exists") throw error;
    try {
      const state = await context.store.resumeThread(chatThreadId, chatSurfaceSessionId);
      return { state, replay: true };
    } catch {
      throw new Error("idempotency_conflict");
    }
  }
}

async function appendImportedMessages(
  store: ChatThreadStore,
  chatThreadId: string,
  idempotencyKey: string,
  metadataDigest: string,
  initial: ChatThreadState,
  messages: readonly ParsedChatImportMessage[],
  baseTimeMs: number,
): Promise<ChatThreadState> {
  let latest = initial;
  for (let index = initial.messages.length; index < messages.length; index += 1) {
    const message = messages[index]!;
    const input = Object.freeze({
      messageId: importedMessageId(idempotencyKey, metadataDigest, index),
      text: message.text,
      occurredAtMs: occurredAtMsFor(message.sendDate, baseTimeMs, index),
    });
    latest =
      message.role === "player"
        ? await store.appendPlayer(chatThreadId, input)
        : await store.commitResponse(chatThreadId, input);
  }
  return latest;
}

async function applyImportedTitle(
  store: ChatThreadStore,
  chatThreadId: string,
  chatSurfaceSessionId: string,
  latest: ChatThreadState,
  title: string | null,
  replay: boolean,
): Promise<void> {
  if (title === null) return;
  const currentTitle = latest.thread.title ?? null;
  if (replay ? currentTitle !== null : currentTitle === title) return;
  const renameThreadTitle = store.renameThreadTitle;
  if (renameThreadTitle === undefined) throw new Error("chat_import_unavailable");
  await renameThreadTitle({
    chatThreadId,
    chatSurfaceSessionId,
    expectedManagementRevision: latest.thread.managementRevision ?? 1,
    title,
  });
}

export async function importChatThread(
  context: ChatImportContext,
  request: ChatImportRequestV1,
  idempotencyKey: string,
): Promise<ChatImportResultV1> {
  if (!isChatImportRequestV1(request)) throw new Error("invalid_request");
  if (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))
    throw new Error("invalid_request");
  const parsed = parseChatImportJsonl(request.jsonl);
  const title = inferredTitle(request.title, parsed);
  const metadataDigest = importMetadataDigest(parsed, request.title);
  const { chatThreadId, chatSurfaceSessionId } = chatImportIdentityFor(idempotencyKey);
  const { store } = context;
  const baseTimeMs = (context.now ?? Date.now)();
  const { state, replay } = await openOrReplayImportThread(context, chatThreadId, chatSurfaceSessionId);
  if (replay) assertReplayMatches(state, idempotencyKey, metadataDigest, parsed.messages);
  const latest = await appendImportedMessages(
    store,
    chatThreadId,
    idempotencyKey,
    metadataDigest,
    state,
    parsed.messages,
    baseTimeMs,
  );
  await applyImportedTitle(store, chatThreadId, chatSurfaceSessionId, latest, title, replay);
  const finalState = await store.resumeThread(chatThreadId, chatSurfaceSessionId);
  const last = finalState.messages[finalState.messages.length - 1];
  const entry: ChatListEntryV1 = Object.freeze({
    handle: context.projectChatHandle(chatThreadId, chatSurfaceSessionId),
    title: finalState.thread.title ?? null,
    status: finalState.thread.lifecycleStatus,
    managementRevision: finalState.thread.managementRevision ?? 1,
    isSelected: false,
    updatedAtMs: finalState.thread.updatedAtMs,
    preview: chatListPreviewText(last === undefined ? null : last.text),
  });
  if (!TavernBrowserValidatorsV1.ChatListEntryV1Schema.Check(entry)) throw new Error("chat_import_unavailable");
  const result: ChatImportResultV1 = Object.freeze({
    apiVersion: TAVERN_BROWSER_API_VERSION,
    chat: entry,
    importedMessageCount: parsed.messages.length,
    skippedSystemCount: parsed.skippedSystemCount,
  });
  if (!isChatImportResultV1(result)) throw new Error("chat_import_unavailable");
  return result;
}

function tryDecodeStrictInterchange(input: string): ParsedChatImport | undefined {
  let decoded: ReturnType<typeof decodeSafeInterchange>;
  try {
    decoded = decodeSafeInterchange(input);
  } catch {
    return undefined;
  }
  if (decoded.kind !== "chat") throw new Error("invalid_interchange_jsonl");
  return Object.freeze({
    header: Object.freeze({
      userName: decoded.header.user_name,
      characterName: decoded.header.character_name,
    }),
    messages: Object.freeze(
      decoded.messages.map((message) =>
        Object.freeze({
          role: message.is_user ? ("player" as const) : ("companion" as const),
          text: message.mes,
          sendDate: message.send_date,
        }),
      ),
    ),
    skippedSystemCount: 0,
  });
}

function parseTolerantStJsonl(input: string): ParsedChatImport {
  const lines = input
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error("chat_import_empty");
  const objects: Record<string, unknown>[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index]!;
    if (index === 0 && line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error("invalid_interchange_jsonl");
    }
    if (!record(parsed)) throw new Error("invalid_interchange_jsonl");
    objects.push(parsed);
  }
  let header: Readonly<{ userName: string | null; characterName: string | null }> = Object.freeze({
    userName: null,
    characterName: null,
  });
  let startIndex = 0;
  if (isHeaderLine(objects[0]!)) {
    header = parseHeader(objects[0]!);
    startIndex = 1;
  }
  const messages: ParsedChatImportMessage[] = [];
  let skippedSystemCount = 0;
  for (let index = startIndex; index < objects.length; index += 1) {
    const raw = objects[index]!;
    if (raw.is_system === true) {
      skippedSystemCount += 1;
      continue;
    }
    if (isHeaderLine(raw)) throw new Error("invalid_interchange_jsonl");
    if (raw.is_user !== undefined && typeof raw.is_user !== "boolean") throw new Error("invalid_interchange_jsonl");
    const text = extractTolerantText(raw);
    if (!validMessageText(text)) throw new Error("invalid_interchange_jsonl");
    if (Buffer.byteLength(text, "utf8") > TAVERN_INTERCHANGE_LIMITS_V1.textBytes)
      throw new Error("chat_import_too_large");
    const normalized = text.normalize("NFC");
    if (Buffer.byteLength(normalized, "utf8") > TAVERN_INTERCHANGE_LIMITS_V1.textBytes)
      throw new Error("chat_import_too_large");
    if (messages.length >= TAVERN_INTERCHANGE_LIMITS_V1.chatMessages) throw new Error("chat_import_too_large");
    messages.push(
      Object.freeze({
        role: raw.is_user === true ? ("player" as const) : ("companion" as const),
        text: normalized,
        sendDate: raw.send_date,
      }),
    );
  }
  return Object.freeze({
    header,
    messages: Object.freeze(messages),
    skippedSystemCount,
  });
}

function isHeaderLine(value: Record<string, unknown>): boolean {
  if ("mes" in value) return false;
  return "chat_metadata" in value || "character_name" in value || "user_name" in value;
}

function parseHeader(
  value: Record<string, unknown>,
): Readonly<{ userName: string | null; characterName: string | null }> {
  const userName = value.user_name;
  const characterName = value.character_name;
  if (userName !== undefined && typeof userName !== "string") throw new Error("invalid_interchange_jsonl");
  if (characterName !== undefined && typeof characterName !== "string") throw new Error("invalid_interchange_jsonl");
  if (
    "chat_metadata" in value &&
    value.chat_metadata !== undefined &&
    value.chat_metadata !== null &&
    !record(value.chat_metadata)
  )
    throw new Error("invalid_interchange_jsonl");
  return Object.freeze({
    userName: typeof userName === "string" && userName.length > 0 ? userName : null,
    characterName: typeof characterName === "string" && characterName.length > 0 ? characterName : null,
  });
}

function extractTolerantText(value: Record<string, unknown>): string {
  const mes = value.mes;
  if (typeof mes === "string" && mes.length > 0) return mes;
  if (mes !== undefined && mes !== null && typeof mes !== "string") throw new Error("invalid_interchange_jsonl");
  const swipes = value.swipes;
  if (!Array.isArray(swipes) || swipes.length === 0 || !swipes.every((swipe) => typeof swipe === "string"))
    throw new Error("invalid_interchange_jsonl");
  const swipeId = value.swipe_id;
  const index =
    typeof swipeId === "number" && Number.isSafeInteger(swipeId) && swipeId >= 0 && swipeId < swipes.length
      ? swipeId
      : 0;
  const selected = swipes[index];
  if (typeof selected !== "string" || selected.length === 0) throw new Error("invalid_interchange_jsonl");
  return selected;
}

function validMessageText(value: string): boolean {
  return value.length > 0 && !CONTROL_CHARACTERS.test(value);
}

function inferredTitle(explicit: string | undefined, parsed: ParsedChatImport): string | null {
  return (
    normaliseTitle(explicit) ?? normaliseTitle(parsed.header.characterName) ?? normaliseTitle(parsed.messages[0]?.text)
  );
}

function normaliseTitle(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) return null;
  const bounded = Array.from(cleaned).slice(0, 120).join("").trim();
  return bounded.length === 0 ? null : bounded;
}

function importedMessageId(idempotencyKey: string, metadataDigest: string, index: number): string {
  return `import_${metadataDigest}_${idempotencyKey}_${String(index).padStart(3, "0")}`;
}

function occurredAtMsFor(sendDate: unknown, fallbackMs: number, index: number): number {
  if (typeof sendDate === "number" && Number.isSafeInteger(sendDate) && sendDate >= 0) return sendDate;
  if (typeof sendDate === "string") {
    const parsed = Date.parse(sendDate);
    if (Number.isFinite(parsed) && parsed >= 0 && Number.isSafeInteger(parsed)) return parsed;
  }
  const fallback = Number.isSafeInteger(fallbackMs) && fallbackMs >= 0 ? fallbackMs : 0;
  return fallback + index;
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
