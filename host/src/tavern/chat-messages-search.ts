import { type BrowserMessageV1, TAVERN_BROWSER_API_VERSION } from "./browser-contract/index.js";

export const CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT = 30;
export const CHAT_MESSAGES_SEARCH_MAX_LIMIT = 100;
export const CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH = 200;

export type ChatMessagesSearchQuery = Readonly<{
  q: string;
  limit: number;
}>;

export type ChatMessagesSearchHitV1 = Readonly<{
  handle: string;
  order: number;
  role: BrowserMessageV1["role"];
  snippet: string;
  matchStart: number;
  matchLength: number;
}>;

export type ChatMessagesSearchV1 = Readonly<{
  apiVersion: 1;
  chatHandle: string;
  query: string;
  totalMatches: number;
  truncated: boolean;
  hits: readonly ChatMessagesSearchHitV1[];
}>;

const NON_NEGATIVE_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/u;
const ALLOWED_QUERY_KEYS = new Set(["apiVersion", "q", "limit"]);
const SNIPPET_LENGTH = 80;

function parsePositiveSafeInteger(raw: string): number | null {
  if (!NON_NEGATIVE_INTEGER_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

export function parseChatMessagesSearchQuery(searchParams: URLSearchParams): ChatMessagesSearchQuery | null {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_QUERY_KEYS.has(key)) return null;
  }
  const apiVersions = searchParams.getAll("apiVersion");
  if (apiVersions.length !== 1 || apiVersions[0] !== String(TAVERN_BROWSER_API_VERSION)) return null;

  const qValues = searchParams.getAll("q");
  if (qValues.length !== 1) return null;
  const q = qValues[0]!.trim();
  if (q.length < 1 || q.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH) return null;

  const limitValues = searchParams.getAll("limit");
  if (limitValues.length > 1) return null;
  let limit = CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT;
  if (limitValues.length === 1) {
    const parsed = parsePositiveSafeInteger(limitValues[0]!);
    if (parsed === null || parsed < 1 || parsed > CHAT_MESSAGES_SEARCH_MAX_LIMIT) return null;
    limit = parsed;
  }

  return Object.freeze({ q, limit });
}

function buildHit(message: BrowserMessageV1, index: number, matchLength: number): ChatMessagesSearchHitV1 {
  const text = message.text;
  let snippetStart: number;
  let snippetEnd: number;
  if (matchLength >= SNIPPET_LENGTH) {
    snippetStart = index;
    snippetEnd = Math.min(text.length, index + matchLength);
  } else {
    const context = Math.floor((SNIPPET_LENGTH - matchLength) / 2);
    snippetStart = Math.max(0, index - context);
    snippetEnd = Math.min(text.length, Math.max(index + matchLength, snippetStart + SNIPPET_LENGTH));
    if (snippetEnd - snippetStart < SNIPPET_LENGTH) {
      snippetStart = Math.max(0, snippetEnd - SNIPPET_LENGTH);
    }
    if (snippetStart > index) snippetStart = index;
  }
  const snippet = text.slice(snippetStart, snippetEnd);
  return Object.freeze({
    handle: message.handle,
    order: message.order,
    role: message.role,
    snippet,
    matchStart: index - snippetStart,
    matchLength: Math.min(matchLength, Math.max(0, snippetEnd - index)),
  });
}

function foldWithOriginalOffsets(text: string): Readonly<{ folded: string; starts: number[]; ends: number[] }> {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i)!;
    const width = codePoint > 0xffff ? 2 : 1;
    const lowered = text.slice(i, i + width).toLowerCase();
    for (let j = 0; j < lowered.length; j += 1) {
      starts.push(i);
      ends.push(i + width);
    }
    folded += lowered;
    i += width;
  }
  return { folded, starts, ends };
}

export function searchBrowserMessages(
  chatHandle: string,
  transcript: readonly BrowserMessageV1[],
  query: ChatMessagesSearchQuery,
): ChatMessagesSearchV1 {
  if (
    typeof query.q !== "string" ||
    query.q.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH ||
    query.q.trim().length < 1 ||
    !Number.isSafeInteger(query.limit) ||
    query.limit < 1 ||
    query.limit > CHAT_MESSAGES_SEARCH_MAX_LIMIT
  ) {
    throw new Error("invalid_request");
  }
  const normalizedQuery = query.q.trim();
  const needle = normalizedQuery.toLowerCase();
  const ordered = [...transcript].sort((left, right) => left.order - right.order);
  const hits: ChatMessagesSearchHitV1[] = [];
  let totalMatches = 0;
  for (const message of ordered) {
    const { folded, starts, ends } = foldWithOriginalOffsets(message.text);
    let from = 0;
    while (from <= folded.length - needle.length) {
      const index = folded.indexOf(needle, from);
      if (index < 0) break;
      totalMatches += 1;
      if (hits.length < query.limit) {
        const originalStart = starts[index]!;
        const originalEnd = ends[index + needle.length - 1]!;
        hits.push(buildHit(message, originalStart, Math.max(1, originalEnd - originalStart)));
      }
      from = index + Math.max(1, needle.length);
    }
  }
  return Object.freeze({
    apiVersion: TAVERN_BROWSER_API_VERSION,
    chatHandle,
    query: normalizedQuery,
    totalMatches,
    truncated: totalMatches > hits.length,
    hits: Object.freeze(hits),
  });
}

function isValidSearchHit(hit: unknown): hit is ChatMessagesSearchHitV1 {
  if (typeof hit !== "object" || hit === null || Array.isArray(hit)) return false;
  const entry = hit as Record<string, unknown>;
  if (Object.keys(entry).length !== 6) return false;
  if (typeof entry.handle !== "string" || entry.handle.length < 1 || entry.handle.length > 128) return false;
  if (!Number.isSafeInteger(entry.order) || (entry.order as number) < 0) return false;
  if (entry.role !== "player" && entry.role !== "companion") return false;
  if (typeof entry.snippet !== "string") return false;
  if (!Number.isSafeInteger(entry.matchStart) || (entry.matchStart as number) < 0) return false;
  if (
    !Number.isSafeInteger(entry.matchLength) ||
    (entry.matchLength as number) < 1 ||
    (entry.matchLength as number) > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH
  ) {
    return false;
  }
  return (entry.matchStart as number) + (entry.matchLength as number) <= entry.snippet.length;
}

export function isValidChatMessagesSearchV1(value: unknown): value is ChatMessagesSearchV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 6) return false;
  if (record.apiVersion !== TAVERN_BROWSER_API_VERSION) return false;
  if (typeof record.chatHandle !== "string" || record.chatHandle.length < 22 || record.chatHandle.length > 128) {
    return false;
  }
  if (
    typeof record.query !== "string" ||
    record.query.length < 1 ||
    record.query.length > CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH ||
    record.query.trim().length < 1
  ) {
    return false;
  }
  if (!Number.isSafeInteger(record.totalMatches) || (record.totalMatches as number) < 0) return false;
  if (typeof record.truncated !== "boolean") return false;
  if (!Array.isArray(record.hits) || record.hits.length > CHAT_MESSAGES_SEARCH_MAX_LIMIT) return false;
  if (record.truncated !== (record.totalMatches as number) > record.hits.length) return false;
  return record.hits.every(isValidSearchHit);
}
