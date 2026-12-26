import {
  type BrowserMessageV1,
  TAVERN_BROWSER_API_VERSION,
  TavernBrowserValidatorsV1,
} from "./browser-contract/index.js";

export const CHAT_MESSAGES_PAGE_DEFAULT_LIMIT = 60;
export const CHAT_MESSAGES_PAGE_MAX_LIMIT = 100;

export type ChatMessagesPageQuery = Readonly<{
  before?: number;
  limit: number;
}>;

export type ChatMessagesPageV1 = Readonly<{
  apiVersion: 1;
  chatHandle: string;
  messages: readonly BrowserMessageV1[];
  nextBefore: number | null;
  hasMore: boolean;
  totalCount: number;
}>;

const NON_NEGATIVE_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/u;
const ALLOWED_QUERY_KEYS = new Set(["apiVersion", "before", "limit"]);

function parseNonNegativeSafeInteger(raw: string): number | null {
  if (!NON_NEGATIVE_INTEGER_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

export function parseChatMessagesPageQuery(searchParams: URLSearchParams): ChatMessagesPageQuery | null {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_QUERY_KEYS.has(key)) return null;
  }
  const apiVersions = searchParams.getAll("apiVersion");
  if (apiVersions.length !== 1 || apiVersions[0] !== String(TAVERN_BROWSER_API_VERSION)) return null;

  const beforeValues = searchParams.getAll("before");
  if (beforeValues.length > 1) return null;
  let before: number | undefined;
  if (beforeValues.length === 1) {
    const parsed = parseNonNegativeSafeInteger(beforeValues[0]!);
    if (parsed === null) return null;
    before = parsed;
  }

  const limitValues = searchParams.getAll("limit");
  if (limitValues.length > 1) return null;
  let limit = CHAT_MESSAGES_PAGE_DEFAULT_LIMIT;
  if (limitValues.length === 1) {
    const parsed = parseNonNegativeSafeInteger(limitValues[0]!);
    if (parsed === null || parsed < 1 || parsed > CHAT_MESSAGES_PAGE_MAX_LIMIT) return null;
    limit = parsed;
  }

  return before === undefined ? Object.freeze({ limit }) : Object.freeze({ before, limit });
}

export function sliceBrowserMessagesPage(
  chatHandle: string,
  transcript: readonly BrowserMessageV1[],
  query: ChatMessagesPageQuery,
): ChatMessagesPageV1 {
  if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > CHAT_MESSAGES_PAGE_MAX_LIMIT) {
    throw new Error("invalid_request");
  }
  if (query.before !== undefined && (!Number.isSafeInteger(query.before) || query.before < 0)) {
    throw new Error("invalid_request");
  }
  const totalCount = transcript.length;
  const eligible =
    query.before === undefined ? transcript : transcript.filter((message) => message.order < query.before!);
  const startIndex = Math.max(0, eligible.length - query.limit);
  const messages = Object.freeze(eligible.slice(startIndex));
  const hasMore = startIndex > 0;
  const nextBefore = hasMore && messages.length > 0 ? messages[0]!.order : null;
  return Object.freeze({
    apiVersion: TAVERN_BROWSER_API_VERSION,
    chatHandle,
    messages,
    nextBefore,
    hasMore,
    totalCount,
  });
}

export function isValidChatMessagesPageV1(value: unknown): value is ChatMessagesPageV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 6) return false;
  if (record.apiVersion !== TAVERN_BROWSER_API_VERSION) return false;
  if (typeof record.chatHandle !== "string" || record.chatHandle.length < 22 || record.chatHandle.length > 128) {
    return false;
  }
  if (!Number.isSafeInteger(record.totalCount) || (record.totalCount as number) < 0) return false;
  if (typeof record.hasMore !== "boolean") return false;
  if (record.hasMore) {
    if (!Number.isSafeInteger(record.nextBefore) || (record.nextBefore as number) < 0) return false;
  } else if (record.nextBefore !== null) {
    return false;
  }
  if (!Array.isArray(record.messages)) return false;
  if (record.messages.length > CHAT_MESSAGES_PAGE_MAX_LIMIT) return false;
  if (record.hasMore && record.messages.length === 0) return false;
  for (const message of record.messages) {
    if (!TavernBrowserValidatorsV1.BrowserMessageV1Schema.Check(message)) return false;
  }
  return true;
}
