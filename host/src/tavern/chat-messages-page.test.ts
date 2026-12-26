import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserMessageV1 } from "./browser-contract/index.js";
import {
  CHAT_MESSAGES_PAGE_DEFAULT_LIMIT,
  isValidChatMessagesPageV1,
  parseChatMessagesPageQuery,
  sliceBrowserMessagesPage,
} from "./chat-messages-page.js";

const CHAT_HANDLE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeMessage(order: number): BrowserMessageV1 {
  return Object.freeze({
    handle: Buffer.alloc(32, order + 1).toString("base64url"),
    role: order % 2 === 0 ? "companion" : "player",
    text: `Message ${order}`,
    locale: "und",
    order,
    revision: 1,
  });
}

test("parseChatMessagesPageQuery accepts valid bounds and rejects malformed or duplicate params", () => {
  assert.deepEqual(parseChatMessagesPageQuery(new URLSearchParams("apiVersion=1")), {
    limit: CHAT_MESSAGES_PAGE_DEFAULT_LIMIT,
  });
  assert.deepEqual(parseChatMessagesPageQuery(new URLSearchParams("apiVersion=1&before=0&limit=1")), {
    before: 0,
    limit: 1,
  });
  assert.deepEqual(parseChatMessagesPageQuery(new URLSearchParams("apiVersion=1&before=42&limit=100")), {
    before: 42,
    limit: 100,
  });

  const invalid = [
    "",
    "apiVersion=2",
    "apiVersion=1&apiVersion=1",
    "apiVersion=1&extra=1",
    "apiVersion=1&before=-1",
    "apiVersion=1&before=1.5",
    "apiVersion=1&before=01",
    "apiVersion=1&before=1&before=2",
    "apiVersion=1&limit=0",
    "apiVersion=1&limit=101",
    "apiVersion=1&limit=abc",
    "apiVersion=1&limit=10&limit=20",
  ];
  for (const raw of invalid) {
    assert.equal(parseChatMessagesPageQuery(new URLSearchParams(raw)), null, `expected null for ${raw}`);
  }
});

test("sliceBrowserMessagesPage walks backwards deterministically without gaps or duplicates", () => {
  const empty = sliceBrowserMessagesPage(CHAT_HANDLE, [], { limit: 2 });
  assert.deepEqual(empty, {
    apiVersion: 1,
    chatHandle: CHAT_HANDLE,
    messages: [],
    nextBefore: null,
    hasMore: false,
    totalCount: 0,
  });
  assert.equal(isValidChatMessagesPageV1(empty), true);

  const transcript = [0, 1, 2, 3, 4].map(makeMessage);
  const page1 = sliceBrowserMessagesPage(CHAT_HANDLE, transcript, { limit: 2 });
  assert.deepEqual(
    page1.messages.map((m) => m.order),
    [3, 4],
  );
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextBefore, 3);
  assert.equal(page1.totalCount, 5);
  assert.equal(isValidChatMessagesPageV1(page1), true);

  const page2 = sliceBrowserMessagesPage(CHAT_HANDLE, transcript, { before: page1.nextBefore!, limit: 2 });
  assert.deepEqual(
    page2.messages.map((m) => m.order),
    [1, 2],
  );
  assert.equal(page2.hasMore, true);
  assert.equal(page2.nextBefore, 1);
  assert.equal(isValidChatMessagesPageV1(page2), true);

  const page3 = sliceBrowserMessagesPage(CHAT_HANDLE, transcript, { before: page2.nextBefore!, limit: 2 });
  assert.deepEqual(
    page3.messages.map((m) => m.order),
    [0],
  );
  assert.equal(page3.hasMore, false);
  assert.equal(page3.nextBefore, null);
  assert.equal(isValidChatMessagesPageV1(page3), true);

  const beforeZero = sliceBrowserMessagesPage(CHAT_HANDLE, transcript, { before: 0, limit: 2 });
  assert.deepEqual(beforeZero.messages, []);
  assert.equal(beforeZero.hasMore, false);
  assert.equal(beforeZero.nextBefore, null);
  assert.equal(beforeZero.totalCount, 5);
  assert.equal(isValidChatMessagesPageV1(beforeZero), true);

  const beyondEnd = sliceBrowserMessagesPage(CHAT_HANDLE, transcript, { before: 99, limit: 3 });
  assert.deepEqual(
    beyondEnd.messages.map((m) => m.order),
    [2, 3, 4],
  );
  assert.equal(beyondEnd.hasMore, true);
  assert.equal(beyondEnd.nextBefore, 2);
});
