import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import type { ChatImportContext } from "./chat-import.js";
import type { ChatThreadStore } from "./chat-thread-store.js";
import { openTestChatThreadStore } from "./chat-thread-store.test-support.js";

export const CHAT_IMPORT_TEST_STORE_KEY = createHash("sha256")
  .update(["player_01", "companion_01", "continuity_01"].join("\u001f"))
  .digest("hex");

export const CHAT_IMPORT_TEST_PROFILE_READER = Object.freeze({
  async readExact() {
    return { profileId: "profile_01", revision: 1, canonicalHash: "a".repeat(64) };
  },
});

export function projectTestChatHandle(chatThreadId: string, chatSurfaceSessionId: string): string {
  return createHash("sha256").update(`${chatThreadId}\u001f${chatSurfaceSessionId}`, "utf8").digest("base64url");
}

export async function withChatImportStore(
  run: (root: string, store: ChatThreadStore, context: ChatImportContext) => Promise<void>,
): Promise<void> {
  const root = await canonicalTestRoot("gamebuddy-chat-import-");
  let time = 10_000;
  const store = openTestChatThreadStore(root, CHAT_IMPORT_TEST_STORE_KEY, () => time++);
  const context: ChatImportContext = Object.freeze({
    store,
    profileReader: CHAT_IMPORT_TEST_PROFILE_READER,
    companionId: "companion_01",
    continuityId: "continuity_01",
    projectChatHandle: projectTestChatHandle,
    now: () => 50_000,
  });
  try {
    await run(root, store, context);
  } finally {
    store.close?.();
    await rm(root, { recursive: true, force: true });
  }
}
