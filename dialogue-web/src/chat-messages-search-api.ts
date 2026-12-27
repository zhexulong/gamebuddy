import { TavernProblemError, validateProblem } from "./reference-pipeline-api";

export const CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT = 30;
export const CHAT_MESSAGES_SEARCH_MAX_LIMIT = 100;
export const CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH = 200;

export type ChatMessagesSearchHitV1 = Readonly<{
  handle: string;
  order: number;
  role: "player" | "companion";
  snippet: string;
  matchStart: number;
  matchLength: number;
}>;

export type ChatMessagesSearchResponseV1 = Readonly<{
  apiVersion: 1;
  chatHandle: string;
  query: string;
  totalMatches: number;
  truncated: boolean;
  hits: readonly ChatMessagesSearchHitV1[];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSearchHitShape(value: unknown): value is ChatMessagesSearchHitV1 {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 6) return false;
  if (typeof value.handle !== "string" || value.handle.length < 1) return false;
  if (typeof value.order !== "number" || !Number.isSafeInteger(value.order) || value.order < 0) return false;
  if (value.role !== "player" && value.role !== "companion") return false;
  if (typeof value.snippet !== "string") return false;
  if (typeof value.matchStart !== "number" || !Number.isSafeInteger(value.matchStart) || value.matchStart < 0) {
    return false;
  }
  if (
    typeof value.matchLength !== "number" ||
    !Number.isSafeInteger(value.matchLength) ||
    value.matchLength < 1 ||
    value.matchLength > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH
  ) {
    return false;
  }
  if (value.matchStart + value.matchLength > value.snippet.length) return false;
  return true;
}

export function validateChatMessagesSearch(value: unknown, expectedChatHandle: string): ChatMessagesSearchResponseV1 {
  if (!isRecord(value)) throw new Error("invalid_messages_search");
  const keys = Object.keys(value);
  if (keys.length !== 6) throw new Error("invalid_messages_search");
  if (value.apiVersion !== 1 || value.chatHandle !== expectedChatHandle) {
    throw new Error("invalid_messages_search");
  }
  if (
    typeof value.query !== "string" ||
    value.query.length < 1 ||
    value.query.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH ||
    value.query.trim().length < 1
  ) {
    throw new Error("invalid_messages_search");
  }
  if (typeof value.totalMatches !== "number" || !Number.isSafeInteger(value.totalMatches) || value.totalMatches < 0) {
    throw new Error("invalid_messages_search");
  }
  if (typeof value.truncated !== "boolean") throw new Error("invalid_messages_search");
  if (!Array.isArray(value.hits) || value.hits.length > CHAT_MESSAGES_SEARCH_MAX_LIMIT) {
    throw new Error("invalid_messages_search");
  }
  if (!value.hits.every(isSearchHitShape)) throw new Error("invalid_messages_search");
  if (value.truncated !== value.totalMatches > value.hits.length) throw new Error("invalid_messages_search");
  return value as unknown as ChatMessagesSearchResponseV1;
}

export type ChatTranscriptMessageIdentityV1 = Readonly<{ handle: string; revision: number }>;

export function chatTranscriptRevisionKey(transcript: readonly ChatTranscriptMessageIdentityV1[]): string {
  const first = transcript[0];
  const last = transcript[transcript.length - 1];
  let revisionTotal = 0;
  for (const message of transcript) revisionTotal += message.revision;
  return `${transcript.length}|${first?.handle ?? ""}|${first?.revision ?? ""}|${last?.handle ?? ""}|${last?.revision ?? ""}|${revisionTotal}`;
}

export async function searchChatMessages(
  chatHandle: string,
  query: string,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<ChatMessagesSearchResponseV1> {
  const params = new URLSearchParams({ apiVersion: "1", q: query });
  const response = await fetch(
    `/api/tavern/v1/chats/${encodeURIComponent(chatHandle)}/messages/search?${params.toString()}`,
    {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  if (!response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    throw new TavernProblemError(validateProblem(payload));
  }
  const payload: unknown = await response.json();
  return validateChatMessagesSearch(payload, chatHandle);
}
