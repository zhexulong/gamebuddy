import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserMessageV1 } from "../reference-pipeline-api";
import { validateChatMessagesPage } from "../chat-messages-page-api";
import { mergeOlderMessages, sliceVisibleTail } from "./use-older-messages";

function msg(order: number, text = `m${order}`): BrowserMessageV1 {
  return Object.freeze({
    handle: `h_${String(order).padStart(4, "0")}`,
    role: order % 2 === 0 ? "companion" : "player",
    text,
    locale: "und",
    order,
    revision: 1,
  });
}

test("mergeOlderMessages deduplicates by handle, prefers current copy, and stays ascending", () => {
  const older = [msg(0, "old0"), msg(1, "old1"), msg(2, "stale2")];
  const current = [msg(2, "fresh2"), msg(3, "fresh3")];
  const merged = mergeOlderMessages(older, current);
  assert.deepEqual(
    merged.map((m) => [m.order, m.text]),
    [
      [0, "old0"],
      [1, "old1"],
      [2, "fresh2"],
      [3, "fresh3"],
    ],
  );
});

test("sliceVisibleTail keeps newest rows without dropping tail order", () => {
  const rows = [0, 1, 2, 3, 4].map((n) => msg(n));
  assert.deepEqual(
    sliceVisibleTail(rows, 2).map((m) => m.order),
    [3, 4],
  );
  assert.deepEqual(
    sliceVisibleTail(rows, 10).map((m) => m.order),
    [0, 1, 2, 3, 4],
  );
});

test("validateChatMessagesPage accepts valid pages and rejects mismatched handles or cursors", () => {
  const valid = validateChatMessagesPage(
    {
      apiVersion: 1,
      chatHandle: "chat_abc",
      messages: [msg(0), msg(1)],
      nextBefore: null,
      hasMore: false,
      totalCount: 2,
    },
    "chat_abc",
  );
  assert.equal(valid.totalCount, 2);
  assert.throws(() =>
    validateChatMessagesPage(
      { apiVersion: 1, chatHandle: "other", messages: [], nextBefore: null, hasMore: false, totalCount: 0 },
      "chat_abc",
    ),
  );
  assert.throws(() =>
    validateChatMessagesPage(
      { apiVersion: 1, chatHandle: "chat_abc", messages: [], nextBefore: null, hasMore: true, totalCount: 5 },
      "chat_abc",
    ),
  );
});
