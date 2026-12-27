import { createChatThreadStore, type ChatThreadStore } from "./chat-thread-store.js";

export function openTestChatThreadStore(root: string, key: string, now?: () => number): ChatThreadStore {
  return now === undefined ? createChatThreadStore(root, key) : createChatThreadStore(root, key, now);
}
