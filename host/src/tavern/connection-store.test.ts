import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { bindWindowsStaleLockReclaimer } from "../path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.js";
import {
  connectionAuthPath,
  connectionDocumentPath,
  connectionKeysPath,
  normalizePlayerBaseUrl,
  TavernConnectionInputError,
  TavernConnectionRevisionConflict,
  TavernConnectionStore,
} from "./connection-store.js";
import { TAVERN_MODEL_LISTING_LIMIT } from "./browser-contract/index.js";
import { TAVERN_ESCAPE_HATCH_PROVIDER_ID } from "./provider-catalog.js";
import { COMPANION_THINKING_LEVELS, type CompanionThinkingLevel } from "../model-thinking-levels.generated.js";

// The store takes a durable path lock, so the tests need the same test-only
// reclaimer binding every other path-lock consumer's test uses. Without it the
// release fails closed with `windows_reclaimer_unavailable` and every mutation
// reports a lock failure that has nothing to do with the store.
let canonicalTemporaryRoot: string;

test.before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  canonicalTemporaryRoot = await realpath(tmpdir());
});

test.after(() => {
  bindWindowsStaleLockReclaimer(undefined);
});

async function withRoot(run: (root: string, store: TavernConnectionStore) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(canonicalTemporaryRoot, "gamebuddy-connection-store-"));
  try {
    await run(root, new TavernConnectionStore(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const execFileAsync = promisify(execFile);

/**
 * Runs one real store mutation in a child process whose filesystem boundary fails
 * on the document write or on the readback that follows it. The child uses the
 * repository's own module-mock pattern so the production writer itself is exercised.
 */
async function runConnectionMutationWithFault(
  input: Readonly<{
    root: string;
    operation: "create" | "remove";
    mode: "document_write_failure" | "document_readback_failure";
    connectionId?: string;
    expectedRevision?: number;
  }>,
): Promise<void> {
  const script = `
    import { mock } from "node:test";
    import { resolve } from "node:path";
    const [pathLockUrl, reclaimerUrl, storeUrl, root, operation, mode, connectionId, expectedRevision] = process.argv.slice(1);
    const filesystem = await import("node:fs/promises");
    const documentPath = resolve(root, "tavern-connections.json");
    const realRename = filesystem.rename;
    const realReadFile = filesystem.readFile;
    const realOpen = filesystem.open;
    let documentWritten = false;
    await mock.module("node:fs/promises", {
      namedExports: {
        ...filesystem,
        rename: async (from, to) => {
          if (resolve(String(to)) === documentPath) {
            if (mode === "document_write_failure") throw new Error("synthetic_document_write_failure");
            await realRename(from, to);
            documentWritten = true;
            return;
          }
          await realRename(from, to);
        },
        open: async (path, flags, modeArg) => {
          if (mode === "document_readback_failure" && documentWritten && resolve(String(path)) === documentPath)
            throw new Error("synthetic_document_readback_failure");
          return await realOpen(path, flags, modeArg);
        },
        readFile: async (path, options) => {
          if (mode === "document_readback_failure" && documentWritten && resolve(String(path)) === documentPath)
            throw new Error("synthetic_document_readback_failure");
          return await realReadFile(path, options);
        },
      },
    });
    const { bindWindowsStaleLockReclaimer } = await import(pathLockUrl);
    const { createBuildWindowsStaleLockReclaimer } = await import(reclaimerUrl);
    bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
    const { TavernConnectionStore } = await import(storeUrl);
    const store = new TavernConnectionStore(root);
    const expected = mode === "document_write_failure" ? "synthetic_document_write_failure" : "invalid_tavern_connection_store";
    let rejected = false;
    try {
      if (operation === "create") {
        await store.create({
          providerId: "deepseek",
          apiKey: "sk-synthetic-write-failure",
          baseUrl: null,
          apiShape: null,
          modelId: "deepseek-v4.1-flash",
        });
      } else {
        await store.remove(connectionId, Number(expectedRevision));
      }
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes(expected)) throw error;
      rejected = true;
    }
    if (!rejected) throw new Error("synthetic_mutation_resolved");
  `;
  await execFileAsync(process.execPath, [
    "--experimental-test-module-mocks",
    "--input-type=module",
    "--eval",
    script,
    new URL("../path-lock.js", import.meta.url).href,
    new URL("../windows-stale-lock-reclaimer/index.js", import.meta.url).href,
    new URL("./connection-store.js", import.meta.url).href,
    input.root,
    input.operation,
    input.mode,
    input.connectionId ?? "",
    input.expectedRevision === undefined ? "" : String(input.expectedRevision),
  ]);
}

test("an unconfigured root has no connection and writes nothing", async () => {
  await withRoot(async (root, store) => {
    const document = await store.read();
    assert.deepEqual(document, { revision: 0, activeConnectionId: null, connections: [] });
    await assert.rejects(readFile(connectionDocumentPath(root), "utf8"), /ENOENT/);
    await assert.rejects(readFile(connectionAuthPath(root), "utf8"), /ENOENT/);
    assert.equal(await store.active(), null);
  });
});

test("a catalog connection stores only the opaque handle and writes its key to the Pi provider store", async () => {
  await withRoot(async (root, store) => {
    const document = await store.create({
      providerId: "deepseek",
      apiKey: "sk-synthetic-credential",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4-pro",
    });
    assert.equal(document.revision, 1);
    assert.equal(document.connections.length, 1);
    const connection = document.connections[0]!;
    assert.match(connection.connectionId, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(connection.providerId, "deepseek");
    assert.equal(connection.baseUrl, null);
    assert.equal(connection.modelId, "deepseek-v4-pro");
    assert.equal(connection.readiness, "configured");
    assert.equal(connection.lastCheckedAtMs, null);

    // The credential lives only in Pi's own store, under the catalog's Pi
    // provider id, in the credential shape that store already reads.
    const credentials = JSON.parse(await readFile(connectionAuthPath(root), "utf8"));
    assert.deepEqual(credentials, { deepseek: { type: "api_key", key: "sk-synthetic-credential" } });

    // The record document never carries the secret.
    const persisted = await readFile(connectionDocumentPath(root), "utf8");
    assert.doesNotMatch(persisted, /sk-synthetic-credential/);
    assert.deepEqual(Object.keys(JSON.parse(persisted)).sort(), [
      "activeConnectionId",
      "connections",
      "revision",
      "schemaVersion",
    ]);
    assert.equal(await store.credentialFor(connection), "sk-synthetic-credential");
  });
});

test("the escape hatch accepts the player's own base URL and model id and reads the URL back", async () => {
  await withRoot(async (root, store) => {
    const document = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1/",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
    });
    const connection = document.connections[0]!;
    // One endpoint has exactly one spelling: the trailing slash is dropped.
    assert.equal(connection.baseUrl, "http://127.0.0.1:11434/v1");
    assert.equal(connection.modelId, "qwen2.5-coder:7b");
    const credentials = JSON.parse(await readFile(connectionAuthPath(root), "utf8"));
    assert.deepEqual(credentials, { [TAVERN_ESCAPE_HATCH_PROVIDER_ID]: { type: "api_key", key: "ollama" } });
  });
});

test("same-provider escape-hatch connections keep their own credential, not the provider slot's last write", async () => {
  await withRoot(async (root, store) => {
    const first = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: "sk-first-key",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
    });
    const firstId = first.connections[0]!.connectionId;
    const second = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: "sk-second-key",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiShape: "anthropic-messages",
      modelId: "qwen2.5-coder:7b",
    });
    const secondId = second.connections[1]!.connectionId;
    assert.notEqual(firstId, secondId);

    // Each connection probes with the key the player typed for IT, even though
    // the Pi provider slot now holds the second connection's key. The per-
    // connection key file is the Host-owned authority; the provider slot is
    // the runtime's single view and must not leak across connections.
    assert.equal(await store.credentialFor(second.connections[0]!), "sk-first-key");
    assert.equal(await store.credentialFor(second.connections[1]!), "sk-second-key");

    // Removing one connection drops only its key; the other connection's key
    // and credential survive.
    await store.remove(secondId, 2);
    const after = await store.read();
    assert.equal(after.connections.length, 1);
    assert.equal(after.connections[0]!.connectionId, firstId);
    assert.equal(await store.credentialFor(after.connections[0]!), "sk-first-key");
    const keys = JSON.parse(await readFile(connectionKeysPath(root), "utf8"));
    assert.deepEqual(Object.keys(keys), [firstId]);
    // The first connection still references the shared provider, so the Pi
    // provider slot is not removed even though the second connection wrote it.
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      [TAVERN_ESCAPE_HATCH_PROVIDER_ID]: { type: "api_key", key: "sk-second-key" },
    });
  });
});

test("removing a keyless connection preserves a foreign Pi provider entry and writes no credential file", async () => {
  await withRoot(async (root, store) => {
    const foreign = {
      [TAVERN_ESCAPE_HATCH_PROVIDER_ID]: { type: "api_key", key: "sk-pi-foreign" },
      anthropic: { type: "api_key", key: "sk-pi-other" },
    };
    await writeFile(connectionAuthPath(root), JSON.stringify(foreign), "utf8");
    const created = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: null,
      baseUrl: "http://127.0.0.1:11434/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
      apiKeyRequired: false,
    });
    const record = created.connections[0]!;
    // A keyless record resolves no credential, even beside Pi's own entry for that provider id.
    assert.equal(await store.credentialFor(record), null);
    await store.remove(record.connectionId, created.revision);
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), foreign);
    await assert.rejects(readFile(connectionKeysPath(root), "utf8"), /ENOENT/);
  });
});

test("removing a keyless connection beside a keyed same-provider connection keeps the survivor's credential", async () => {
  await withRoot(async (root, store) => {
    const keyed = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: "sk-keep",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
    });
    const keyedId = keyed.connections[0]!.connectionId;
    const keyless = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: null,
      baseUrl: "http://127.0.0.1:9999/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
      apiKeyRequired: false,
    });
    const keylessId = keyless.connections[1]!.connectionId;
    assert.equal(await store.credentialFor(keyless.connections[1]!), null);
    await store.remove(keylessId, keyless.revision);
    const after = await store.read();
    assert.equal(after.connections.length, 1);
    assert.equal(after.connections[0]!.connectionId, keyedId);
    assert.equal(await store.credentialFor(after.connections[0]!), "sk-keep");
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      [TAVERN_ESCAPE_HATCH_PROVIDER_ID]: { type: "api_key", key: "sk-keep" },
    });
    assert.deepEqual(JSON.parse(await readFile(connectionKeysPath(root), "utf8")), { [keyedId]: "sk-keep" });
  });
});

test("removing the last connection preserves a provider slot its own credential does not match", async () => {
  await withRoot(async (root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "sk-ours",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    // Pi's provider slot was replaced by another writer after this connection was created.
    await writeFile(
      connectionAuthPath(root),
      JSON.stringify({ deepseek: { type: "api_key", key: "sk-pi-foreign" } }),
      "utf8",
    );
    await store.remove(connectionId, created.revision);
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      deepseek: { type: "api_key", key: "sk-pi-foreign" },
    });
    assert.deepEqual(JSON.parse(await readFile(connectionKeysPath(root), "utf8")), {});
  });
});

test("a connection's credential resolves only from its own stored key, never the shared provider slot", async () => {
  await withRoot(async (root, store) => {
    const created = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: "sk-own",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
    });
    const record = created.connections[0]!;
    assert.equal(await store.credentialFor(record), "sk-own");
    await writeFile(connectionKeysPath(root), JSON.stringify({}), "utf8");
    assert.equal(await store.credentialFor(record), null);
  });
});

test("catalog providers reject a player-supplied endpoint, and the escape hatch requires one", async () => {
  await withRoot(async (_root, store) => {
    await assert.rejects(
      store.create({
        providerId: "openai",
        apiKey: "k",
        baseUrl: "http://127.0.0.1:9/v1",
        apiShape: null,
        modelId: null,
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "base_url_not_accepted",
    );
    await assert.rejects(
      store.create({
        providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
        apiKey: "k",
        baseUrl: null,
        apiShape: "openai-completions",
        modelId: "m",
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "base_url_required",
    );
    for (const baseUrl of [
      "file:///etc/passwd",
      "http://user:pass@127.0.0.1:11434/v1",
      "http://127.0.0.1:11434/v1#x",
      "not-a-url",
    ])
      await assert.rejects(
        store.create({
          providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
          apiKey: "k",
          baseUrl,
          apiShape: "openai-completions",
          modelId: "m",
        }),
        (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "invalid_base_url",
        `expected ${baseUrl} to be rejected`,
      );
  });
});

/**
 * A self-hosted endpoint that needs no credential at all is a connection the player can create.
 *
 * The fact is theirs to state, and the record carries it: only an entry that declares `apiKeyRequired`
 * may hold a keyless connection, the curated public providers still refuse a missing key, and the
 * probe reads the same fact instead of treating a missing key as a misconfiguration.
 */
test("a keyless self-hosted connection is allowed only where the player stated it, and nowhere else", async () => {
  await withRoot(async (root, store) => {
    const keyless = await store.create({
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      apiKey: null,
      baseUrl: "http://127.0.0.1:11434/v1",
      apiShape: "openai-completions",
      modelId: "qwen2.5-coder:7b",
      apiKeyRequired: false,
    });
    assert.equal(keyless.connections[0]!.apiKeyRequired, false);
    assert.equal(await store.credentialFor(keyless.connections[0]!), null);
    assert.deepEqual(
      JSON.parse(await readFile(connectionDocumentPath(root), "utf8")).connections[0].apiKeyRequired,
      false,
    );

    // The same entry still needs a key when the player says so, and a curated provider always does.
    await assert.rejects(
      store.create({
        providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
        apiKey: null,
        baseUrl: "http://127.0.0.1:11434/v1",
        apiShape: "openai-completions",
        modelId: "qwen2.5-coder:7b",
        apiKeyRequired: true,
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_key_required",
    );
    await assert.rejects(
      store.create({
        providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
        apiKey: null,
        baseUrl: "http://127.0.0.1:11434/v1",
        apiShape: "openai-completions",
        modelId: "qwen2.5-coder:7b",
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_key_required",
      "stating nothing is not the same as stating no credential is needed",
    );
    await assert.rejects(
      store.create({
        providerId: "deepseek",
        apiKey: null,
        baseUrl: null,
        apiShape: null,
        modelId: "deepseek-v4.1-flash",
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_key_required",
    );
    // The curated provider cannot be told its key is optional either: the fact is not its to state.
    await assert.rejects(
      store.create({
        providerId: "deepseek",
        apiKey: null,
        baseUrl: null,
        apiShape: null,
        modelId: "deepseek-v4.1-flash",
        apiKeyRequired: false,
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_key_required",
    );
  });
});

test("the environment connection never accepts, stores or reads back a credential", async () => {
  await withRoot(async (root, store) => {
    await assert.rejects(
      store.create({ providerId: "cpa-oai", apiKey: "sk-operator", baseUrl: null, apiShape: null, modelId: null }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_key_not_accepted",
    );
    const document = await store.create({
      providerId: "cpa-oai",
      apiKey: null,
      baseUrl: null,
      apiShape: null,
      modelId: null,
    });
    const connection = document.connections[0]!;
    assert.equal(connection.modelId, "deepseek-v4.1-flash");
    await assert.rejects(readFile(connectionAuthPath(root), "utf8"), /ENOENT/);
    const previous = process.env.CPA_OAI_API_KEY;
    try {
      delete process.env.CPA_OAI_API_KEY;
      assert.equal(await store.credentialFor(connection), null);
      process.env.CPA_OAI_API_KEY = "sk-synthetic-env";
      assert.equal(await store.credentialFor(connection), "sk-synthetic-env");
    } finally {
      if (previous === undefined) delete process.env.CPA_OAI_API_KEY;
      else process.env.CPA_OAI_API_KEY = previous;
    }
  });
});

test("probe outcomes are recorded as a closed vocabulary and gate activation", async () => {
  await withRoot(async (_root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    await assert.rejects(
      store.activate(connectionId, created.revision),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "not_ready",
    );
    const failed = await store.recordProbe(connectionId, {
      outcome: "failed",
      failure: "unauthorized",
      modelIds: null,
    });
    assert.equal(failed.connections[0]!.readiness, "failed");
    assert.equal(failed.connections[0]!.failure, "unauthorized");
    assert.ok(typeof failed.connections[0]!.lastCheckedAtMs === "number");
    await assert.rejects(
      store.activate(connectionId, failed.revision),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "not_ready",
    );
    const ready = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4.1-flash"] });
    assert.equal(ready.connections[0]!.readiness, "ready");
    assert.equal(ready.connections[0]!.failure, null);
    const active = await store.activate(connectionId, ready.revision);
    assert.equal(active.activeConnectionId, connectionId);
    assert.equal((await store.active())?.connectionId, connectionId);
  });
});

/**
 * The listing the probe publishes is durable and bounded by the same ceiling the wire publishes it
 * under. The boundary is the point: the ceiling itself is a readable document, one more is not, and
 * an id this product would refuse as a model id is a corrupted record rather than something the
 * browser is handed.
 */
test("the endpoint's own model listing is durable, bounded and sanitised, and a corrupt one fails closed", async () => {
  const root = await mkdtemp(join(canonicalTemporaryRoot, "gamebuddy-connection-store-"));
  try {
    const store = new TavernConnectionStore(root);
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    const listed = ["deepseek-v4.1-flash", "deepseek-v4-pro"];
    const probed = await store.recordProbe(connectionId, { outcome: "ready", modelIds: listed });
    assert.deepEqual(probed.connections[0]!.modelIds, listed);
    // Durable: another reader of the same root sees exactly the list the probe published.
    assert.deepEqual((await new TavernConnectionStore(root).read()).connections[0]!.modelIds, listed);

    const writeDocument = async (modelIds: unknown) =>
      await writeFile(
        connectionDocumentPath(root),
        JSON.stringify({
          schemaVersion: 1,
          revision: 2,
          activeConnectionId: null,
          connections: [{ ...persistedConnection(connectionId), modelIds }],
        }),
        "utf8",
      );
    // The ceiling itself is a readable listing; one past it is not.
    await writeDocument(Array.from({ length: TAVERN_MODEL_LISTING_LIMIT }, (_unused, index) => `m-${index}`));
    assert.equal((await store.read()).connections[0]!.modelIds!.length, TAVERN_MODEL_LISTING_LIMIT);
    for (const corrupt of [
      Array.from({ length: TAVERN_MODEL_LISTING_LIMIT + 1 }, (_unused, index) => `m-${index}`),
      ["with space"],
      [""],
      [42],
      "not-an-array",
      7,
    ])
      await assert.rejects(
        writeDocument(corrupt).then(() => store.read()),
        /invalid_tavern_connection_store/,
        `expected ${JSON.stringify(corrupt)} to fail closed`,
      );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("changing the selected model withdraws readiness until it is probed again", async () => {
  await withRoot(async (_root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    const ready = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4.1-flash"] });
    const changed = await store.selectModel(connectionId, ready.revision, "deepseek-v4-pro", "max");
    assert.equal(changed.connections[0]!.modelId, "deepseek-v4-pro");
    assert.equal(changed.connections[0]!.thinkingLevel, "max");
    assert.equal(changed.connections[0]!.readiness, "configured");
    await assert.rejects(
      store.activate(connectionId, changed.revision),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "not_ready",
    );
    await assert.rejects(
      store.selectModel(connectionId, changed.revision, "with space", "high"),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "model_not_allowed",
    );
    // ...while an id the Host never stated is a legal draft on a provider the player configures:
    // whether the endpoint serves it is the probe's answer, not this list's. Every level the runtime
    // accepts is legal for such an id, because no catalog entry describes it.
    const typed = await store.selectModel(connectionId, changed.revision, "deepseek-v4-next", "medium");
    assert.equal(typed.connections[0]!.modelId, "deepseek-v4-next");
    assert.equal(typed.connections[0]!.thinkingLevel, "medium");
    assert.equal(typed.connections[0]!.readiness, "configured");
    // The one entry whose model the player does not own keeps refusing it, and keeps its own
    // declared levels: this catalog model advertises `low|high|max`, so `medium` is not a level it
    // can be given.
    const environment = await store.create({
      providerId: "cpa-oai",
      apiKey: null,
      baseUrl: null,
      apiShape: null,
      modelId: null,
    });
    await assert.rejects(
      store.selectModel(environment.connections[1]!.connectionId, environment.revision, "deepseek-v4-next", "high"),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "model_not_allowed",
    );
    await assert.rejects(
      store.selectModel(
        environment.connections[1]!.connectionId,
        environment.revision,
        "deepseek-v4.1-flash",
        "medium",
      ),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "thinking_level_not_allowed",
    );
  });
});

test("a stale expectedRevision is a durable conflict, never a silent overwrite", async () => {
  await withRoot(async (_root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    const ready = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4.1-flash"] });
    await store.activate(connectionId, ready.revision);
    await assert.rejects(
      store.activate(connectionId, ready.revision),
      (error: unknown) => error instanceof TavernConnectionRevisionConflict,
    );
  });
});

test("removing a connection drops its stored credential and keeps unrelated provider entries", async () => {
  await withRoot(async (root, store) => {
    await writeFile(
      connectionAuthPath(root),
      JSON.stringify({ anthropic: { type: "api_key", key: "sk-unrelated" } }),
      "utf8",
    );
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    const removed = await store.remove(connectionId, created.revision);
    assert.deepEqual(removed.connections, []);
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      anthropic: { type: "api_key", key: "sk-unrelated" },
    });
  });
});

test("a failed document write during create leaves no credential files behind", async () => {
  await withRoot(async (root) => {
    await runConnectionMutationWithFault({
      root,
      operation: "create",
      mode: "document_write_failure",
    });
    await assert.rejects(readFile(connectionDocumentPath(root), "utf8"), /ENOENT/);
    await assert.rejects(readFile(connectionAuthPath(root), "utf8"), /ENOENT/);
    await assert.rejects(readFile(connectionKeysPath(root), "utf8"), /ENOENT/);
    const reread = await new TavernConnectionStore(root).read();
    assert.equal(reread.revision, 0);
    assert.deepEqual(reread.connections, []);
  });
});

test("a failed document write during removal keeps the record and its credentials intact", async () => {
  await withRoot(async (root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "sk-synthetic-keep",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    await runConnectionMutationWithFault({
      root,
      operation: "remove",
      mode: "document_write_failure",
      connectionId,
      expectedRevision: created.revision,
    });
    const document = await store.read();
    assert.equal(document.revision, created.revision);
    assert.deepEqual(
      document.connections.map((entry) => entry.connectionId),
      [connectionId],
    );
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      deepseek: { type: "api_key", key: "sk-synthetic-keep" },
    });
    assert.deepEqual(JSON.parse(await readFile(connectionKeysPath(root), "utf8")), {
      [connectionId]: "sk-synthetic-keep",
    });
    assert.equal(await store.credentialFor(document.connections[0]!), "sk-synthetic-keep");
  });
});

test("a failed document readback rolls back the removed record and its credentials", async () => {
  await withRoot(async (root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "sk-synthetic-keep",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    await runConnectionMutationWithFault({
      root,
      operation: "remove",
      mode: "document_readback_failure",
      connectionId,
      expectedRevision: created.revision,
    });
    const document = await store.read();
    assert.equal(document.revision, created.revision);
    assert.deepEqual(
      document.connections.map((entry) => entry.connectionId),
      [connectionId],
    );
    assert.deepEqual(JSON.parse(await readFile(connectionAuthPath(root), "utf8")), {
      deepseek: { type: "api_key", key: "sk-synthetic-keep" },
    });
    assert.deepEqual(JSON.parse(await readFile(connectionKeysPath(root), "utf8")), {
      [connectionId]: "sk-synthetic-keep",
    });
    assert.equal(await store.credentialFor(document.connections[0]!), "sk-synthetic-keep");
  });
});

test("the active connection cannot be removed", async () => {
  await withRoot(async (_root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;
    const ready = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4.1-flash"] });
    const active = await store.activate(connectionId, ready.revision);
    await assert.rejects(
      store.remove(connectionId, active.revision),
      (error: unknown) =>
        error instanceof TavernConnectionInputError && error.reason === "active_connection_cannot_be_removed",
    );
    // An unknown handle is an ordinary not-found, never a mutation.
    await assert.rejects(
      store.remove("A".repeat(43), active.revision),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "not_found",
    );
  });
});

test("a corrupted connection document fails closed instead of reading as empty", async () => {
  const root = await mkdtemp(join(canonicalTemporaryRoot, "gamebuddy-connection-store-"));
  try {
    const store = new TavernConnectionStore(root);
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;

    // A dangling active selection must not silently become "no active connection".
    await writeFile(
      connectionDocumentPath(root),
      JSON.stringify({
        schemaVersion: 1,
        revision: 2,
        activeConnectionId: "B".repeat(43),
        connections: [persistedConnection(connectionId)],
      }),
      "utf8",
    );
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);

    // A record may not smuggle an endpoint its catalog entry did not authorize.
    await writeFile(
      connectionDocumentPath(root),
      JSON.stringify({
        schemaVersion: 1,
        revision: 2,
        activeConnectionId: null,
        connections: [{ ...persistedConnection(connectionId), baseUrl: "http://127.0.0.1:9/v1" }],
      }),
      "utf8",
    );
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);

    await writeFile(connectionDocumentPath(root), '{"schemaVersion":1}', "utf8");
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * The two endpoint configurations a fixed `openai-completions` shape and a
 * query-less URL made unreachable, as the store's own input contract states
 * them: the escape hatch is the only entry a player may hand an endpoint and a
 * shape to, and the exact string must be one Pi's adapters speak.
 */
test("a query-string endpoint and an API shape are refused everywhere except the escape hatch", async () => {
  await withRoot(async (_root, store) => {
    // A catalog entry pins its own endpoint and API shape, so neither may be
    // overridden — including a query string on the endpoint we own.
    await assert.rejects(
      store.create({
        providerId: "openai",
        apiKey: "k",
        baseUrl: "https://api.openai.com/v1?api-version=2024-02-01",
        apiShape: null,
        modelId: null,
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "base_url_not_accepted",
    );
    await assert.rejects(
      store.create({ providerId: "openai", apiKey: "k", baseUrl: null, apiShape: "openai-responses", modelId: null }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_shape_not_accepted",
    );
    // The operator-credentialed environment connection is a catalog entry too.
    await assert.rejects(
      store.create({
        providerId: "cpa-oai",
        apiKey: null,
        baseUrl: "https://attacker.example.com/v1?api-version=1",
        apiShape: null,
        modelId: null,
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "base_url_not_accepted",
    );

    // The escape hatch requires one exact shape from Pi's own adapter set.
    await assert.rejects(
      store.create({
        providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
        apiKey: "k",
        baseUrl: "https://gateway.example.com/v1",
        apiShape: null,
        modelId: "m",
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "api_shape_required",
    );
    for (const apiShape of ["openai", "chat-completions", "", "Anthropic-Messages", "openai-responses "]) {
      await assert.rejects(
        store.create({
          providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
          apiKey: "k",
          baseUrl: "https://gateway.example.com/v1",
          apiShape,
          modelId: "m",
        }),
        (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "invalid_api_shape",
        `expected ${JSON.stringify(apiShape)} to be rejected`,
      );
    }
    // A query string stays legal for the escape hatch's own endpoint; a
    // fragment is refused there too. (The pure normalizer test above pins the
    // exact accepted spellings.)
    await assert.rejects(
      store.create({
        providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
        apiKey: "k",
        baseUrl: "https://gateway.example.com/v1#f",
        apiShape: "openai-completions",
        modelId: "m",
      }),
      (error: unknown) => error instanceof TavernConnectionInputError && error.reason === "invalid_base_url",
    );
  });
});

/**
 * The durable record shape a query-string endpoint and a player-chosen API
 * shape must survive, and the two corruptions the reader must fail closed on:
 * a catalog record may not smuggle an API shape, and an escape-hatch record may
 * not name one Pi cannot speak.
 */
test("a durable escape-hatch record keeps its query-string endpoint and API shape, and a smuggled one fails closed", async () => {
  const root = await mkdtemp(join(canonicalTemporaryRoot, "gamebuddy-connection-store-"));
  try {
    const store = new TavernConnectionStore(root);
    const connectionId = "A".repeat(43);
    const endpoint = "https://gateway.example.com/openai/deployments/coder?api-version=2024-02-01";
    const hatchRecord = {
      connectionId,
      providerId: TAVERN_ESCAPE_HATCH_PROVIDER_ID,
      baseUrl: endpoint,
      apiShape: "anthropic-messages",
      modelId: "claude-3-5-sonnet",
      thinkingLevel: "high",
      readiness: "configured",
      failure: null,
      modelIds: null,
      apiKeyRequired: true,
      lastCheckedAtMs: null,
    };
    const writeDocument = async (record: unknown) =>
      await writeFile(
        connectionDocumentPath(root),
        JSON.stringify({ schemaVersion: 1, revision: 2, activeConnectionId: null, connections: [record] }),
        "utf8",
      );

    // The exact record the writer persists reads back with both facts intact.
    await writeDocument(hatchRecord);
    const document = await store.read();
    assert.equal(document.connections[0]!.baseUrl, endpoint);
    assert.equal(document.connections[0]!.apiShape, "anthropic-messages");

    // A garbage shape is a corrupted record, never a runtime API id.
    await writeDocument({ ...hatchRecord, apiShape: "invented-messages" });
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);

    // The escape hatch's query string is legal, but a catalog record's is not:
    // the same URL under a pinned provider is a corrupted document.
    await writeDocument({ ...persistedConnection(connectionId), baseUrl: endpoint });
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);

    // A catalog record that carries an API shape at all is equally corrupt.
    await writeDocument({ ...persistedConnection(connectionId), apiShape: "openai-completions" });
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);

    // So is a pinned provider claiming its credential is optional: only the one entry that declares
    // the fact may carry the player's answer, so a record may not relax a curated provider's key.
    await writeDocument({ ...persistedConnection(connectionId), apiKeyRequired: false });
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);
    await writeDocument({ ...hatchRecord, apiKeyRequired: false });
    assert.equal((await store.read()).connections[0]!.apiKeyRequired, false);

    // So is an escape-hatch record that omits the shape it must have chosen.
    await writeDocument({ ...hatchRecord, apiShape: null });
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("every level the runtime accepts is durable for a model the player typed, so the write path cannot produce a document the read path refuses", async () => {
  await withRoot(async (root, store) => {
    const created = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const connectionId = created.connections[0]!.connectionId;

    // The population comes from the authority, never from a list written here: every member of the
    // runtime's own vocabulary must round-trip through the store that persists it. `off`/`minimal`
    // are the two the second, shorter list had orphaned.
    assert.ok(COMPANION_THINKING_LEVELS.includes("off"));
    assert.ok(COMPANION_THINKING_LEVELS.includes("minimal"));
    let revision = created.revision;
    for (const thinkingLevel of COMPANION_THINKING_LEVELS) {
      const selected = await store.selectModel(connectionId, revision, "deepseek-v4-next", thinkingLevel);
      revision = selected.revision;
      assert.equal(selected.connections[0]!.thinkingLevel, thinkingLevel);
      // A fresh reader of the same root is the reproduction's failing step: before this fix the
      // write succeeded and every later read threw `invalid_tavern_connection_store`.
      const reread = await new TavernConnectionStore(root).read();
      assert.equal(reread.connections[0]!.thinkingLevel, thinkingLevel);
    }

    // `off` on a typed model is the exact selection this bug wrote, and the record must stay usable:
    // probeable, activatable, and readable as the active selection.
    const off = await store.selectModel(connectionId, revision, "deepseek-v4-next", "off");
    assert.equal(off.connections[0]!.thinkingLevel, "off");
    const ready = await store.recordProbe(connectionId, { outcome: "ready", modelIds: ["deepseek-v4-next"] });
    const active = await store.activate(connectionId, ready.revision);
    assert.equal(active.activeConnectionId, connectionId);
    assert.equal((await store.active())?.thinkingLevel, "off");

    // A second record at `minimal` can still be deleted: every mutation loads the document first, so
    // before this fix neither row could be reached at all - not even the one delete that would have
    // cleaned up the selection.
    const second = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const secondId = second.connections[1]!.connectionId;
    const minimal = await store.selectModel(secondId, second.revision, "deepseek-v4-next", "minimal");
    assert.equal(minimal.connections[1]!.thinkingLevel, "minimal");
    const removed = await store.remove(secondId, minimal.revision);
    assert.deepEqual(
      removed.connections.map((entry) => entry.connectionId),
      [connectionId],
    );

    // The same single authority still refuses a level the runtime cannot express.
    const again = await store.create({
      providerId: "deepseek",
      apiKey: "k",
      baseUrl: null,
      apiShape: null,
      modelId: "deepseek-v4.1-flash",
    });
    const againId = again.connections[1]!.connectionId;
    for (const level of ["none", "ultra", "", "HIGH"]) {
      await assert.rejects(
        store.selectModel(againId, again.revision, "deepseek-v4-next", level as CompanionThinkingLevel),
        (error: unknown) =>
          error instanceof TavernConnectionInputError && error.reason === "thinking_level_not_allowed",
        `expected ${JSON.stringify(level)} to be refused on the write path`,
      );
    }
  });
});

/**
 * A document this bug already wrote into a player's root. `off`/`minimal` were accepted on write and
 * refused on read, so the record is on disk and the store must load it rather than throw: a store
 * that cannot read its own output turns one selection into a dead Connections panel, including the
 * delete that would have removed the row.
 */
test("a document this store wrote with `off` or `minimal` still loads, and its record stays usable", async () => {
  const root = await mkdtemp(join(canonicalTemporaryRoot, "gamebuddy-connection-store-"));
  try {
    const store = new TavernConnectionStore(root);
    const activeId = "A".repeat(43);
    const idleId = "B".repeat(43);
    await writeFile(
      connectionDocumentPath(root),
      JSON.stringify({
        schemaVersion: 1,
        revision: 2,
        activeConnectionId: activeId,
        connections: [
          persistedConnection(activeId, "off", "ready"),
          persistedConnection(idleId, "minimal", "configured"),
        ],
      }),
      "utf8",
    );

    const document = await store.read();
    assert.deepEqual(
      document.connections.map((entry) => entry.thinkingLevel),
      ["off", "minimal"],
    );
    assert.equal((await store.active())?.thinkingLevel, "off");

    // The row can be deleted, which is the operation the throwing reader made unreachable.
    const removed = await store.remove(idleId, document.revision);
    assert.deepEqual(
      removed.connections.map((entry) => entry.connectionId),
      [activeId],
    );

    // Reading stays fail-closed for a level the runtime cannot express, so accepting the repaired
    // pair did not make every string a legal durable level.
    await writeFile(
      connectionDocumentPath(root),
      JSON.stringify({
        schemaVersion: 1,
        revision: 3,
        activeConnectionId: null,
        connections: [persistedConnection(activeId, "none", "configured")],
      }),
      "utf8",
    );
    await assert.rejects(store.read(), /invalid_tavern_connection_store/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function persistedConnection(connectionId: string, thinkingLevel: string = "high", readiness: string = "configured") {
  return {
    connectionId,
    providerId: "deepseek",
    baseUrl: null,
    apiShape: null,
    modelId: "deepseek-v4.1-flash",
    thinkingLevel,
    readiness,
    failure: null,
    modelIds: null,
    apiKeyRequired: true,
    lastCheckedAtMs: null,
  };
}

test("player base URL normalization is strict and single-spelled", () => {
  assert.equal(normalizePlayerBaseUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1");
  assert.equal(normalizePlayerBaseUrl("http://localhost:1234/v1/"), "http://localhost:1234/v1");
  assert.equal(normalizePlayerBaseUrl("https://gateway.example.com"), "https://gateway.example.com");
  assert.equal(normalizePlayerBaseUrl("https://gateway.example.com/"), "https://gateway.example.com");
  assert.equal(normalizePlayerBaseUrl("file:///c:/secrets"), null);
  assert.equal(normalizePlayerBaseUrl("ftp://example.com"), null);
  assert.equal(normalizePlayerBaseUrl("http://user:pw@example.com/v1"), null);
  assert.equal(normalizePlayerBaseUrl("http://example.com/v1?a=1"), null);
  assert.equal(normalizePlayerBaseUrl("http://example.com/v1#f"), null);
  assert.equal(normalizePlayerBaseUrl(""), null);
  assert.equal(normalizePlayerBaseUrl("x".repeat(600)), null);
  assert.equal(normalizePlayerBaseUrl(42), null);
  // Only a caller that owns the endpoint (the escape hatch) may keep a query;
  // a fragment and inline credentials stay refused either way.
  assert.equal(normalizePlayerBaseUrl("http://example.com/v1?a=1", true), "http://example.com/v1?a=1");
  assert.equal(normalizePlayerBaseUrl("http://example.com/v1/?a=1", true), "http://example.com/v1?a=1");
  assert.equal(normalizePlayerBaseUrl("http://example.com/?a=1", true), "http://example.com?a=1");
  assert.equal(normalizePlayerBaseUrl("http://example.com/v1#f", true), null);
  assert.equal(normalizePlayerBaseUrl("http://user:pw@example.com/v1?a=1", true), null);
});
