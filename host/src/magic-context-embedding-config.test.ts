import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve, win32 } from "node:path";
import test from "node:test";

import {
  HOST_MAGIC_CONTEXT_EMBEDDING_ENV,
  HOST_MAGIC_CONTEXT_MODEL_CACHE_DIR_ENV,
  hostMagicContextPathInsideRuntimeRoot,
  hostMagicContextRuntimeStorageLayout,
  resolveHostMagicContextEmbeddingConfig,
  resolveHostMagicContextModelCacheDir,
  scheduleHostLocalEmbeddingPrewarm,
  type HostLocalEmbeddingPrewarmObservation,
} from "./magic-context-embedding-config.js";

const BGE_EXPECTED = Object.freeze({
  provider: "local" as const,
  model: "Xenova/bge-small-zh-v1.5" as const,
  local_dtype: "q8" as const,
});

const PARA_EXPECTED = Object.freeze({
  provider: "local" as const,
  model: "Xenova/paraphrase-multilingual-MiniLM-L12-v2" as const,
  local_dtype: "q8" as const,
});

test("host embedding config defaults to the local Chinese q8 model and recognises explicit, env, and preference precedence", () => {
  assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, {}), BGE_EXPECTED);
  assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "" }), {
    ...BGE_EXPECTED,
  });
  assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, {}, false), { provider: "off" });
  assert.deepEqual(resolveHostMagicContextEmbeddingConfig(undefined, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "off" }), {
    provider: "off",
  });
  assert.deepEqual(
    resolveHostMagicContextEmbeddingConfig(undefined, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "unknown" }),
    {
      provider: "off",
    },
  );
  for (const value of ["local", "bge-small-zh", "  BGE-SMALL-ZH  "]) {
    assert.deepEqual(
      resolveHostMagicContextEmbeddingConfig(undefined, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: value }),
      BGE_EXPECTED,
      `expected ${JSON.stringify(value)} to select bge-small-zh`,
    );
  }
  for (const value of ["para-minilm", "paraphrase-multilingual-minilm-l12-v2"]) {
    assert.deepEqual(
      resolveHostMagicContextEmbeddingConfig(undefined, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: value }),
      PARA_EXPECTED,
      `expected ${JSON.stringify(value)} to select paraphrase-multilingual-MiniLM-L12-v2`,
    );
  }
  assert.deepEqual(
    resolveHostMagicContextEmbeddingConfig("local", { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "para-minilm" }),
    BGE_EXPECTED,
    "the explicit option takes precedence over the environment",
  );
  assert.deepEqual(
    resolveHostMagicContextEmbeddingConfig("local", { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "para-minilm" }, false),
    BGE_EXPECTED,
    "the explicit option takes precedence over the preference",
  );
  assert.deepEqual(
    resolveHostMagicContextEmbeddingConfig(null, { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "local" }),
    { provider: "off" },
    "an explicit null is an explicit off, not a fall-through to the environment",
  );
  assert.deepEqual(
    resolveHostMagicContextEmbeddingConfig("unknown", { [HOST_MAGIC_CONTEXT_EMBEDDING_ENV]: "local" }),
    { provider: "off" },
    "an explicit unknown non-empty value fails closed to off",
  );
});

test("model cache dir uses an absolute override, the shared Windows GameBuddy data root, or the POSIX GameBuddy root", () => {
  const absoluteOverride = resolve("gamebuddy-models-cache");
  assert.equal(
    resolveHostMagicContextModelCacheDir(
      { [HOST_MAGIC_CONTEXT_MODEL_CACHE_DIR_ENV]: `  ${absoluteOverride}  ` },
      "win32",
    ),
    absoluteOverride,
  );
  assert.equal(
    resolveHostMagicContextModelCacheDir(
      {
        [HOST_MAGIC_CONTEXT_MODEL_CACHE_DIR_ENV]: "relative/models",
        LOCALAPPDATA: "C:\\Users\\player\\AppData\\Local",
      },
      "win32",
    ),
    win32.join("C:\\Users\\player\\AppData\\Local", "GameBuddy", "data", "models"),
    "a relative override falls through to the platform default",
  );
  assert.equal(
    resolveHostMagicContextModelCacheDir({ LOCALAPPDATA: "C:\\Users\\player\\AppData\\Local" }, "win32"),
    win32.join("C:\\Users\\player\\AppData\\Local", "GameBuddy", "data", "models"),
  );
  assert.equal(
    resolveHostMagicContextModelCacheDir({ XDG_DATA_HOME: "/home/player/.local/share" }, "linux"),
    join("/home/player/.local/share", "gamebuddy", "models"),
  );
  assert.equal(
    resolveHostMagicContextModelCacheDir({}, "linux"),
    join(homedir(), ".local", "share", "gamebuddy", "models"),
  );
});

test("runtime storage layout keeps storage strictly inside the opaque runtime root and shares the user-level model cache", () => {
  const runtimeCwd = resolve("runtime-root");
  const layout = hostMagicContextRuntimeStorageLayout(runtimeCwd);
  const modelCacheDir = resolveHostMagicContextModelCacheDir();
  assert.equal(layout.runtimeCwd, runtimeCwd);
  assert.equal(layout.dataHome, join(runtimeCwd, "data"));
  assert.equal(layout.storageDir, join(runtimeCwd, "data", "cortexkit", "magic-context"));
  assert.equal(layout.modelCacheDir, modelCacheDir);
  assert.equal(layout.poolingMetadataDir, join(modelCacheDir, ".pooling-metadata"));
  assert.equal(hostMagicContextPathInsideRuntimeRoot(runtimeCwd, layout.storageDir), true);
  assert.equal(hostMagicContextPathInsideRuntimeRoot(runtimeCwd, join(runtimeCwd, "..", "outside-models")), false);
  assert.equal(hostMagicContextPathInsideRuntimeRoot(runtimeCwd, resolve(runtimeCwd)), true);
});

test("local embedding prewarm is skipped when off and runs non-blocking inside the runtime root when opted in", async () => {
  const skipped = scheduleHostLocalEmbeddingPrewarm({
    embeddingConfig: { provider: "off" },
    runtimeCwd: resolve("runtime-root"),
    run: async () => {
      throw new Error("must not run while embedding is off");
    },
  });
  assert.equal(skipped, null, "default off schedules no prewarm at all");

  const runtimeCwd = resolve("runtime-root");
  let releaseRun: (() => void) | undefined;
  const runGate = new Promise<void>((resolveGate) => {
    releaseRun = resolveGate;
  });
  let runCalls = 0;
  let receivedSignal: AbortSignal | undefined;
  const observations: HostLocalEmbeddingPrewarmObservation[] = [];
  const handle = scheduleHostLocalEmbeddingPrewarm({
    embeddingConfig: BGE_EXPECTED,
    runtimeCwd,
    delayMs: 0,
    run: async (signal) => {
      runCalls += 1;
      receivedSignal = signal;
      await runGate;
    },
    observe: (observation) => observations.push(observation),
  });
  assert.ok(handle !== null, "local opt-in schedules prewarm");
  assert.equal(runCalls, 0, "scheduling returns before the background work starts");
  await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 10));
  assert.equal(runCalls, 1, "the background prewarm starts after the timer yields");
  assert.ok(receivedSignal !== undefined, "the background run receives an AbortSignal");
  assert.equal(receivedSignal?.aborted, false);
  releaseRun?.();
  const observation = await handle.completed;
  assert.ok(observation !== null);
  assert.equal(observation.schema, "gamebuddy-local-embedding-prewarm/v1");
  assert.equal(observation.model, "Xenova/bge-small-zh-v1.5");
  assert.equal(observation.local_dtype, "q8");
  assert.equal(observation.status, "completed");
  assert.equal(
    observation.storageInsideRuntimeRoot,
    hostMagicContextPathInsideRuntimeRoot(runtimeCwd, observation.modelCacheDir),
  );
  assert.equal(observation.modelCacheDir, resolveHostMagicContextModelCacheDir());
  assert.ok(observation.elapsedMs >= 0);
  assert.deepEqual(observations, [observation]);

  let cancelledRunCalls = 0;
  const cancelled = scheduleHostLocalEmbeddingPrewarm({
    embeddingConfig: PARA_EXPECTED,
    runtimeCwd,
    delayMs: 30,
    run: async () => {
      cancelledRunCalls += 1;
    },
  });
  assert.ok(cancelled !== null);
  cancelled.cancel();
  assert.equal(await cancelled.completed, null);
  await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 50));
  assert.equal(cancelledRunCalls, 0, "cancelling before the timer fires prevents the background run");
});

test("cancelling an in-flight prewarm aborts its signal, resolves null, and never emits completed", async () => {
  let signal: AbortSignal | undefined;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const observations: HostLocalEmbeddingPrewarmObservation[] = [];
  const handle = scheduleHostLocalEmbeddingPrewarm({
    embeddingConfig: BGE_EXPECTED,
    runtimeCwd: resolve("runtime-root"),
    delayMs: 0,
    run: async (received) => {
      signal = received;
      await gate;
    },
    observe: (observation) => observations.push(observation),
  });
  assert.ok(handle !== null);
  await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 10));
  assert.ok(signal !== undefined);
  assert.equal(signal?.aborted, false);
  handle.cancel();
  assert.equal(signal?.aborted, true, "cancel aborts the in-flight run's signal");
  assert.equal(await handle.completed, null, "an aborted prewarm resolves null rather than completed");
  release?.();
  await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, 10));
  assert.deepEqual(observations, [], "an aborted run never emits a completed observation");
});
