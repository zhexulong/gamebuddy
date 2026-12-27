import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";

import { composeReferenceGameBrowserProfile } from "../composed-browser-contract/index.js";
import {
  createComposedReferenceGameBrowserRequestHandler,
  type ComposedReferenceGameBrowserReadContext,
} from "../composed-reference-game-browser.js";
import type { BrowserMessageV1 } from "./browser-contract/index.js";
import { composeTavernProfile, TavernBrowserFixtureV1 } from "./browser-contract/index.js";
import { createChatEventStream } from "./chat-event-stream.js";
import { sliceBrowserMessagesPage } from "./chat-messages-page.js";
import {
  CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT,
  CHAT_MESSAGES_SEARCH_MAX_LIMIT,
  CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH,
  isValidChatMessagesSearchV1,
  parseChatMessagesSearchQuery,
  searchBrowserMessages,
} from "./chat-messages-search.js";
import type { ReferencePipelineState, ReferencePipelineStateFacade } from "./reference-pipeline-state.js";

const CHAT_HANDLE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const bootstrapToken = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";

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

test("parseChatMessagesSearchQuery accepts valid bounds and rejects malformed, empty, overlong or duplicate params", () => {
  assert.deepEqual(parseChatMessagesSearchQuery(new URLSearchParams("apiVersion=1&q=hello")), {
    q: "hello",
    limit: CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT,
  });
  assert.deepEqual(parseChatMessagesSearchQuery(new URLSearchParams("apiVersion=1&q=%20hello%20&limit=1")), {
    q: "hello",
    limit: 1,
  });
  assert.deepEqual(parseChatMessagesSearchQuery(new URLSearchParams("apiVersion=1&q=a&limit=100")), {
    q: "a",
    limit: 100,
  });
  assert.deepEqual(
    parseChatMessagesSearchQuery(
      new URLSearchParams(`apiVersion=1&q=${"x".repeat(CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH)}`),
    ),
    { q: "x".repeat(CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH), limit: CHAT_MESSAGES_SEARCH_DEFAULT_LIMIT },
  );

  const invalid = [
    "",
    "apiVersion=2&q=hello",
    "apiVersion=1&apiVersion=1&q=hello",
    "apiVersion=1",
    "apiVersion=1&q=",
    "apiVersion=1&q=%20%20%20",
    "apiVersion=1&q=hello&q=world",
    `apiVersion=1&q=${"x".repeat(CHAT_MESSAGES_SEARCH_MAX_QUERY_LENGTH + 1)}`,
    "apiVersion=1&q=hello&unknown=1",
    "apiVersion=1&q=hello&limit=0",
    "apiVersion=1&q=hello&limit=101",
    "apiVersion=1&q=hello&limit=abc",
    "apiVersion=1&q=hello&limit=01",
    "apiVersion=1&q=hello&limit=10&limit=20",
  ];
  for (const raw of invalid) {
    assert.equal(parseChatMessagesSearchQuery(new URLSearchParams(raw)), null, `expected null for ${raw}`);
  }
});

test("searchBrowserMessages matches case-insensitive literal substrings in order with bounded snippets", () => {
  const longPrefix = "a".repeat(60);
  const longSuffix = "b".repeat(60);
  const transcript = [
    makeMessage(2, "The Quick Needle Fox"),
    makeMessage(0, `${longPrefix}NEEDLE${longSuffix}`),
    makeMessage(1, "no needle here"),
  ];
  const result = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "NeEdLe", limit: 30 });
  assert.equal(result.apiVersion, 1);
  assert.equal(result.chatHandle, CHAT_HANDLE);
  assert.equal(result.query, "NeEdLe");
  assert.equal(result.totalMatches, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(
    result.hits.map((hit) => hit.order),
    [0, 1, 2],
  );
  assert.equal(result.hits[0]!.matchLength, 6);
  assert.ok(result.hits[0]!.snippet.length <= 80, "snippet must stay bounded near 80 characters");
  assert.equal(
    result.hits[0]!.snippet.slice(result.hits[0]!.matchStart, result.hits[0]!.matchStart + 6).toLowerCase(),
    "needle",
  );
  assert.equal(isValidChatMessagesSearchV1(result), true);
});

test("searchBrowserMessages treats regex metacharacters literally and caps hits while counting all matches", () => {
  const transcript = [
    makeMessage(0, "price is a.b dollars"),
    makeMessage(1, "price is axb dollars"),
    makeMessage(2, "price is a.b again and a.b once more"),
  ];
  const literal = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "a.b", limit: 30 });
  assert.equal(literal.totalMatches, 3);
  assert.deepEqual(
    literal.hits.map((hit) => hit.order),
    [0, 2, 2],
  );

  const capped = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "a.b", limit: 1 });
  assert.equal(capped.totalMatches, 3);
  assert.equal(capped.hits.length, 1);
  assert.equal(capped.truncated, true);
  assert.equal(isValidChatMessagesSearchV1(capped), true);
  assert.equal(
    searchBrowserMessages(CHAT_HANDLE, transcript, { q: ".*", limit: 30 }).totalMatches,
    0,
    "regex metacharacters are literal text, not patterns",
  );
  assert.equal(
    searchBrowserMessages(CHAT_HANDLE, transcript, { q: "a.b", limit: CHAT_MESSAGES_SEARCH_MAX_LIMIT }).truncated,
    false,
  );
});

test("searchBrowserMessages rejects invalid query inputs and validator rejects malformed responses", () => {
  const transcript = [makeMessage(0, "hello")];
  assert.throws(() => searchBrowserMessages(CHAT_HANDLE, transcript, { q: "", limit: 30 }), /invalid_request/);
  assert.throws(() => searchBrowserMessages(CHAT_HANDLE, transcript, { q: "   ", limit: 30 }), /invalid_request/);
  assert.throws(
    () => searchBrowserMessages(CHAT_HANDLE, transcript, { q: "x".repeat(201), limit: 30 }),
    /invalid_request/,
  );
  assert.throws(() => searchBrowserMessages(CHAT_HANDLE, transcript, { q: "hello", limit: 0 }), /invalid_request/);
  assert.throws(() => searchBrowserMessages(CHAT_HANDLE, transcript, { q: "hello", limit: 101 }), /invalid_request/);

  const valid = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "hello", limit: 30 });
  assert.equal(isValidChatMessagesSearchV1(valid), true);
  assert.equal(isValidChatMessagesSearchV1({ ...valid, apiVersion: 2 }), false);
  assert.equal(isValidChatMessagesSearchV1({ ...valid, chatHandle: "short" }), false);
  assert.equal(isValidChatMessagesSearchV1({ ...valid, totalMatches: -1 }), false);
  assert.equal(isValidChatMessagesSearchV1({ ...valid, truncated: true }), false);
  assert.equal(isValidChatMessagesSearchV1({ ...valid, extra: 1 }), false);
  assert.equal(
    isValidChatMessagesSearchV1({
      ...valid,
      hits: [{ ...valid.hits[0]!, matchStart: 99 }],
    }),
    false,
  );
  assert.equal(isValidChatMessagesSearchV1(null), false);
});

test("delegated handler serves GET /api/tavern/v1/chats/:chatHandle/messages/search with identical guards", async () => {
  const { createReferencePipelineDialogueWebDelegatedHandler } = await import(
    "../reference-pipeline-dialogue-web.delegated.js"
  );
  const transcript = Object.freeze([
    makeMessage(0, "Turn zero greeting"),
    makeMessage(1, "Turn one reply"),
    makeMessage(2, "Another turn"),
  ]);
  const tavernProfile = composeTavernProfile({
    profileId: "gamebuddy.chat-core.reference-pipeline",
    releaseTier: "chat_core",
    routeIds: [
      "bootstrap",
      "state.read",
      "draft.read",
      "chat.submit",
      "chat.cancel",
      "chat.submission_status",
      "events",
    ],
    operationIds: ["chat.submit", "chat.cancel"],
    navigationItemIds: ["chat"],
  });
  const eventStream = createChatEventStream();
  const stateForChat = (context: ComposedReferenceGameBrowserReadContext) => {
    const base = TavernBrowserFixtureV1.snapshot();
    return {
      ...base,
      build: { ...base.build, profileId: tavernProfile.profileId },
      csrfToken: context.csrfToken,
      browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
    };
  };
  const state: ReferencePipelineState = Object.freeze({
    selection: Object.freeze({ chatHandle: CHAT_HANDLE, generation: 1, stateRevision: CHAT_HANDLE }),
    companionDisplayName: "Companion",
    companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
    title: "Search Chat",
    transcript,
    draft: Object.freeze({ revision: 4, text: "draft" }),
    turn: null,
    operations: Object.freeze([]),
    eventStream: Object.freeze({ epoch: eventStream.epoch, cursor: eventStream.cursor }),
    voice: null,
  });
  const facade: ReferencePipelineStateFacade = Object.freeze({
    read: async () => state,
    readDraft: async () => Object.freeze({ apiVersion: 1, revision: 4, text: "draft" }),
    readMessagesPage: async (chatHandle, query) =>
      chatHandle === CHAT_HANDLE ? sliceBrowserMessagesPage(chatHandle, transcript, query) : null,
    searchMessages: async (chatHandle, query) =>
      chatHandle === CHAT_HANDLE ? searchBrowserMessages(chatHandle, transcript, query) : null,
    close: async () => undefined,
  });
  const broker = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
  });
  const delegated = createReferencePipelineDialogueWebDelegatedHandler({
    profile: tavernProfile,
    referenceStateFacade: facade,
    eventStream,
    capability: broker.delegatedAuthCapability,
  });
  const server: Server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const pathname = new URL(request.url ?? "/", origin).pathname;
    if (pathname.startsWith("/api/composed-reference-game/")) broker.handle(request, response, origin);
    else delegated.handle(request, response, origin);
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const boot = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
    });
    assert.equal(boot.status, 200);
    const cookie = boot.headers.get("set-cookie")!.split(";", 1)[0]!;

    const unauth = await fetch(`${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages/search?apiVersion=1&q=turn`, {
      headers: { "sec-fetch-site": "same-origin" },
    });
    assert.equal(unauth.status, 401);

    const crossSite = await fetch(`${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages/search?apiVersion=1&q=turn`, {
      headers: { cookie, "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSite.status, 401);

    const badQuery = await fetch(`${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages/search?apiVersion=1&q=`, {
      headers: { cookie, "sec-fetch-site": "same-origin" },
    });
    assert.equal(badQuery.status, 400);
    assert.equal(((await badQuery.json()) as { code: string }).code, "invalid_request");

    const otherHandle = Buffer.alloc(32, 99).toString("base64url");
    const missing = await fetch(`${origin}/api/tavern/v1/chats/${otherHandle}/messages/search?apiVersion=1&q=turn`, {
      headers: { cookie, "sec-fetch-site": "same-origin" },
    });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, "chat_not_found");

    const found = await fetch(
      `${origin}/api/tavern/v1/chats/${CHAT_HANDLE}/messages/search?apiVersion=1&q=TURN&limit=2`,
      {
        headers: { cookie, "sec-fetch-site": "same-origin" },
      },
    );
    assert.equal(found.status, 200);
    const payload = (await found.json()) as {
      hits: Array<{ order: number }>;
      totalMatches: number;
      truncated: boolean;
      query: string;
    };
    assert.equal(payload.query, "TURN");
    assert.equal(payload.totalMatches, 3);
    assert.equal(payload.truncated, true);
    assert.deepEqual(
      payload.hits.map((hit) => hit.order),
      [0, 1],
    );
  } finally {
    await delegated.close();
    await broker.close();
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test("searchBrowserMessages maps length-changing Unicode case folding back to original UTF-16 offsets", () => {
  const transcript = [makeMessage(0, "İstanbul"), makeMessage(1, "Meet in İstanbul tomorrow")];
  const tailHit = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "l", limit: 10 });
  assert.equal(isValidChatMessagesSearchV1(tailHit), true);
  assert.equal(tailHit.totalMatches, 2);
  const first = tailHit.hits[0]!;
  assert.equal(first.snippet.slice(first.matchStart, first.matchStart + first.matchLength), "l");
  const second = tailHit.hits[1]!;
  assert.equal(second.snippet.slice(second.matchStart, second.matchStart + second.matchLength), "l");

  const dottedI = searchBrowserMessages(CHAT_HANDLE, transcript, { q: "İ", limit: 10 });
  assert.equal(isValidChatMessagesSearchV1(dottedI), true);
  assert.equal(dottedI.totalMatches, 2);
  assert.equal(
    dottedI.hits[0]!.snippet.slice(
      dottedI.hits[0]!.matchStart,
      dottedI.hits[0]!.matchStart + dottedI.hits[0]!.matchLength,
    ),
    "İ",
  );
});
