import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { canonicalTestRoot } from "../test-support/canonical-test-root.test-support.js";
import {
  type CreateChatThreadRequest,
  createChatThreadStore,
  createInitialChatExactContentCapability,
  createProfileAwareChatThreadCreationCapability,
} from "./chat-thread-store.js";
import {
  createInitialChatExactContentPort,
  isTrustedTavernExactContentReceipt,
  TavernInitialChatExactContentPortError,
} from "./initial-chat-exact-content-port.js";

const binding = Object.freeze({
  chatThreadId: "thread_01",
  companionId: "companion_01",
  continuityId: "continuity_01",
  chatSurfaceSessionId: "surface_01",
});
const request: CreateChatThreadRequest = Object.freeze({ ...binding, opening: "blank" });
function stateDigest(state: unknown): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>)
              .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
              .sort()
              .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(canonical({ binding, state })), "utf8")
    .digest("hex");
}

async function capability() {
  const root = await canonicalTestRoot("gamebuddy-exact-content-");
  const store = createChatThreadStore(
    root,
    "a".repeat(64),
    (() => {
      let now = 10;
      return () => now++;
    })(),
  );
  const reader = {
    async readExact() {
      return { profileId: "profile", revision: 1, canonicalHash: "a".repeat(64) };
    },
  };
  const creation = createProfileAwareChatThreadCreationCapability(store, reader);
  return { root, store, creation, capability: createInitialChatExactContentCapability(store, reader) };
}
function expectCode(code: TavernInitialChatExactContentPortError["code"]): (error: unknown) => boolean {
  return (error): boolean => error instanceof TavernInitialChatExactContentPortError && error.code === code;
}

/**
 * The one path the store owns for a continuity key, once the schema exists.
 * Keeping this in one place means a schema version bump cannot leave the
 * durability tests writing into a directory no reader looks at.
 */
function durableDatabasePath(root: string): string {
  return join(root, "tavern", "v3", "continuities", "a".repeat(64), "tavern.sqlite");
}

/**
 * A second reader over an already-provisioned root.
 *
 * The durability tests close the first store to force a WAL checkpoint, then
 * damage the database file; reopening is what makes the damage observable,
 * because the store that made the writes still holds its pages in memory.
 */
function reopen(root: string) {
  const store = createChatThreadStore(root, "a".repeat(64), () => 10);
  const reader = {
    async readExact() {
      return { profileId: "profile", revision: 1, canonicalHash: "a".repeat(64) };
    },
  };
  return { store, port: createInitialChatExactContentPort(createInitialChatExactContentCapability(store, reader)) };
}
async function assertNoDurableThreadArtifacts(root: string, rejectedResult: unknown): Promise<void> {
  assert.deepEqual(await readdir(root, { recursive: true }), []);
  assert.equal(isTrustedTavernExactContentReceipt(rejectedResult), false);
}

test("exact resume of missing content fails closed; explicit creation reads back a trusted receipt", async () => {
  const fixture = await capability();
  try {
    const port = createInitialChatExactContentPort(fixture.capability);
    await assert.rejects(
      () =>
        port.resumeExact(binding.chatThreadId, binding.companionId, binding.continuityId, binding.chatSurfaceSessionId),
      expectCode("chat_thread_not_found"),
    );
    assert.equal(isTrustedTavernExactContentReceipt(undefined), false);
    const receipt = await port.createExplicit(request);
    const durableState = await fixture.store.resumeThread(binding.chatThreadId, binding.chatSurfaceSessionId);
    assert.deepEqual(receipt, { ...binding, digest: stateDigest(durableState) });
    assert.ok(isTrustedTavernExactContentReceipt(receipt));
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("genuine exact capability resumes an existing thread", async () => {
  const fixture = await capability();
  try {
    await fixture.creation.createExplicit(request);
    const receipt = await createInitialChatExactContentPort(fixture.capability).resumeExact(
      binding.chatThreadId,
      binding.companionId,
      binding.continuityId,
      binding.chatSurfaceSessionId,
    );
    assert.equal(
      isTrustedTavernExactContentReceipt(receipt),
      true,
      "a resumed thread must carry a genuine exact-content receipt",
    );
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("receipt digest covers complete durable state and changes for binding-preserving metadata or message changes", async () => {
  const fixture = await capability();
  try {
    const port = createInitialChatExactContentPort(fixture.capability);
    await fixture.creation.createExplicit(request);
    const initial = await port.resumeExact(
      binding.chatThreadId,
      binding.companionId,
      binding.continuityId,
      binding.chatSurfaceSessionId,
    );
    await fixture.store.renameThreadTitle!({
      chatThreadId: binding.chatThreadId,
      chatSurfaceSessionId: binding.chatSurfaceSessionId,
      expectedManagementRevision: 1,
      title: "A durable title",
    });
    const afterMetadata = await port.resumeExact(
      binding.chatThreadId,
      binding.companionId,
      binding.continuityId,
      binding.chatSurfaceSessionId,
    );
    assert.notEqual(afterMetadata.digest, initial.digest);
    assert.equal(
      afterMetadata.digest,
      stateDigest(await fixture.store.resumeThread(binding.chatThreadId, binding.chatSurfaceSessionId)),
    );

    await fixture.store.appendPlayer(binding.chatThreadId, {
      messageId: "player_01",
      text: "Hello",
      occurredAtMs: 100,
    });
    const afterMessage = await port.resumeExact(
      binding.chatThreadId,
      binding.companionId,
      binding.continuityId,
      binding.chatSurfaceSessionId,
    );
    assert.notEqual(afterMessage.digest, afterMetadata.digest);
    assert.equal(
      afterMessage.digest,
      stateDigest(await fixture.store.resumeThread(binding.chatThreadId, binding.chatSurfaceSessionId)),
    );
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("collision does not fall back and broad not-found Error text cannot create", async () => {
  const fixture = await capability();
  try {
    const port = createInitialChatExactContentPort(fixture.capability);
    await fixture.creation.createExplicit(request);
    assert.ok(
      isTrustedTavernExactContentReceipt(
        await port.resumeExact(
          binding.chatThreadId,
          binding.companionId,
          binding.continuityId,
          binding.chatSurfaceSessionId,
        ),
      ),
    );
    const missing = { ...binding, chatThreadId: "missing_01" };
    // Make the damage durable before presenting it. The store writes WAL, so the
    // committed pages sit in `-wal` until a checkpoint; closing first checkpoints
    // them back and removes the WAL, and only then does overwriting the main file
    // produce a genuinely malformed durable state.
    fixture.store.close?.();
    await writeFile(durableDatabasePath(fixture.root), "{ broken", "utf8");
    const reopened = reopen(fixture.root);
    try {
      // A damaged store must fail closed as a database fault. It must never be
      // reported as an absent thread, because `chat_thread_not_found` is the
      // answer that lets a caller create new content over the damage.
      await assert.rejects(
        () =>
          reopened.port.resumeExact(
            missing.chatThreadId,
            missing.companionId,
            missing.continuityId,
            missing.chatSurfaceSessionId,
          ),
        (error: unknown) =>
          !expectCode("chat_thread_not_found")(error) && /(?:sqlite|database|malformed)/i.test(String(error)),
      );
      await assert.rejects(
        () => reopened.store.resumeThread("missing_01", binding.chatSurfaceSessionId),
        /(?:sqlite|database|malformed)/i,
      );
    } finally {
      reopened.store.close?.();
    }
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("malformed durable state fails closed without a receipt", async () => {
  const fixture = await capability();
  try {
    await fixture.creation.createExplicit(request);
    // Close first so the WAL is checkpointed into the database file; otherwise
    // the committed pages survive in `-wal` and overwriting the main file
    // cannot produce the malformed durable state this test means to present.
    fixture.store.close?.();
    await writeFile(durableDatabasePath(fixture.root), "{ malformed", "utf8");
    // Reopen: the store that made the writes still holds its pages in memory,
    // so only a fresh reader can observe the damaged file.
    const reopened = reopen(fixture.root);
    try {
      await assert.rejects(
        () =>
          reopened.port.resumeExact(
            binding.chatThreadId,
            binding.companionId,
            binding.continuityId,
            binding.chatSurfaceSessionId,
          ),
        /(?:sqlite|database|malformed)/i,
      );
    } finally {
      reopened.store.close?.();
    }
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("genuine stores reject proxy and spread clones without durable artifacts or receipts", async () => {
  const fixture = await capability();
  try {
    for (const candidate of [new Proxy(fixture.store, {}), { ...fixture.store }]) {
      let rejectedResult: unknown;
      assert.throws(() => {
        rejectedResult = createInitialChatExactContentCapability(candidate as never, {
          async readExact() {
            return { profileId: "profile", revision: 1, canonicalHash: "a".repeat(64) };
          },
        });
      }, /untrusted_chat_thread_store/);
      await assertNoDurableThreadArtifacts(fixture.root, rejectedResult);
    }
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("genuine capabilities reject proxy, clones, promises, and thenables without durable artifacts or receipts", async () => {
  const fixture = await capability();
  try {
    const resolvedCapability = Promise.resolve(fixture.capability);
    const thenableResolvingCapability = Object.freeze({
      then(resolve: (value: typeof fixture.capability) => unknown): unknown {
        return resolve(fixture.capability);
      },
    });
    assert.equal(await resolvedCapability, fixture.capability);
    assert.equal(await Promise.resolve(thenableResolvingCapability), fixture.capability);

    for (const candidate of [
      new Proxy(fixture.capability, {}),
      { ...fixture.capability },
      resolvedCapability,
      thenableResolvingCapability,
    ]) {
      let rejectedResult: unknown;
      assert.throws(() => {
        rejectedResult = createInitialChatExactContentPort(candidate as never);
      }, /untrusted_initial_chat_exact_content_capability/);
      await assertNoDurableThreadArtifacts(fixture.root, rejectedResult);
    }
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("fake stores, capabilities, and receipts are rejected", async () => {
  const fake = Object.freeze({
    resumeExact: async () => ({ kind: "found", receipt: {} }),
    createExplicit: async () => ({ kind: "created" }),
  });
  assert.throws(
    () =>
      createInitialChatExactContentCapability(fake as never, {
        async readExact() {
          return { profileId: "profile", revision: 1, canonicalHash: "a".repeat(64) };
        },
      }),
    /untrusted_chat_thread_store/,
  );
  assert.throws(
    () => createInitialChatExactContentPort(fake as never),
    /untrusted_initial_chat_exact_content_capability/,
  );
  const fixture = await capability();
  try {
    const port = createInitialChatExactContentPort(fixture.capability);
    const receipt = await port.createExplicit(request);
    assert.equal(isTrustedTavernExactContentReceipt({ ...receipt }), false);
    assert.equal(isTrustedTavernExactContentReceipt(JSON.parse(JSON.stringify(receipt))), false);
    assert.equal(isTrustedTavernExactContentReceipt(new Proxy(receipt, {})), false);
    assert.equal(isTrustedTavernExactContentReceipt({ ...receipt, digest: "0".repeat(64) }), false);
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("public initial content port exposes distinct explicit creation and exact resume operations", async () => {
  const fixture = await capability();
  try {
    const port = createInitialChatExactContentPort(fixture.capability);
    assert.deepEqual(Object.keys(port).sort(), ["createExplicit", "resumeExact"]);
    assert.equal("ensureExactContent" in port, false);
  } finally {
    fixture.store.close?.();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("port has no semantic, selector, or mutex imports", async () => {
  const source = await readFile(new URL("./initial-chat-exact-content-port.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^import(?:\s+type)?\s+.*(?:continuity-semantic|mutex)/mu);
  assert.doesNotMatch(source, /latest|title/imu);
});
