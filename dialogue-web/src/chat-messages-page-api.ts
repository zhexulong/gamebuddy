import type { BrowserMessageV1 } from "./reference-pipeline-api";

export const CHAT_MESSAGES_PAGE_LIMIT = 60;

export type ChatMessagesPageResponseV1 = Readonly<{
  apiVersion: 1;
  chatHandle: string;
  messages: readonly BrowserMessageV1[];
  nextBefore: number | null;
  hasMore: boolean;
  totalCount: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBrowserMessageShape(value: unknown): value is BrowserMessageV1 {
  if (!isRecord(value)) return false;
  return (
    typeof value.handle === "string" &&
    (value.role === "player" || value.role === "companion") &&
    typeof value.text === "string" &&
    typeof value.order === "number" &&
    Number.isSafeInteger(value.order) &&
    value.order >= 0 &&
    typeof value.revision === "number"
  );
}

export function validateChatMessagesPage(value: unknown, expectedChatHandle: string): ChatMessagesPageResponseV1 {
  if (!isRecord(value)) throw new Error("invalid_messages_page");
  if (value.apiVersion !== 1 || value.chatHandle !== expectedChatHandle) throw new Error("invalid_messages_page");
  if (!Array.isArray(value.messages) || !value.messages.every(isBrowserMessageShape)) {
    throw new Error("invalid_messages_page");
  }
  if (typeof value.hasMore !== "boolean") throw new Error("invalid_messages_page");
  if (typeof value.totalCount !== "number" || !Number.isSafeInteger(value.totalCount) || value.totalCount < 0) {
    throw new Error("invalid_messages_page");
  }
  if (value.hasMore) {
    if (typeof value.nextBefore !== "number" || !Number.isSafeInteger(value.nextBefore) || value.nextBefore < 0) {
      throw new Error("invalid_messages_page");
    }
  } else if (value.nextBefore !== null) {
    throw new Error("invalid_messages_page");
  }
  return value as unknown as ChatMessagesPageResponseV1;
}

export async function fetchOlderMessagesPage(
  chatHandle: string,
  before: number,
  limit = CHAT_MESSAGES_PAGE_LIMIT,
  signal?: AbortSignal,
): Promise<ChatMessagesPageResponseV1> {
  const params = new URLSearchParams({
    apiVersion: "1",
    before: String(before),
    limit: String(limit),
  });
  const response = await fetch(`/api/tavern/v1/chats/${encodeURIComponent(chatHandle)}/messages?${params.toString()}`, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new Error(`messages_page_http_${response.status}`);
  }
  const payload: unknown = await response.json();
  return validateChatMessagesPage(payload, chatHandle);
}
