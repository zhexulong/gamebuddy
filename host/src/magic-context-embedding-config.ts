import { isAbsolute, join, relative, resolve } from "node:path";

export type HostMagicContextLocalEmbeddingModel =
  | "Xenova/bge-small-zh-v1.5"
  | "Xenova/paraphrase-multilingual-MiniLM-L12-v2";

export type HostMagicContextEmbeddingConfig =
  | Readonly<{ provider: "off" }>
  | Readonly<{
      provider: "local";
      model: HostMagicContextLocalEmbeddingModel;
      local_dtype: "q8";
    }>;

export const HOST_MAGIC_CONTEXT_EMBEDDING_ENV = "GAMEBUDDY_LOCAL_EMBEDDING";
export const HOST_MAGIC_CONTEXT_EMBEDDING_MODEL_BGE_ZH = "Xenova/bge-small-zh-v1.5" as const;
export const HOST_MAGIC_CONTEXT_EMBEDDING_MODEL_PARA_MINILM = "Xenova/paraphrase-multilingual-MiniLM-L12-v2" as const;

const OFF_CONFIG: HostMagicContextEmbeddingConfig = Object.freeze({ provider: "off" });
const BGE_ZH_CONFIG: HostMagicContextEmbeddingConfig = Object.freeze({
  provider: "local",
  model: HOST_MAGIC_CONTEXT_EMBEDDING_MODEL_BGE_ZH,
  local_dtype: "q8",
});
const PARA_MINILM_CONFIG: HostMagicContextEmbeddingConfig = Object.freeze({
  provider: "local",
  model: HOST_MAGIC_CONTEXT_EMBEDDING_MODEL_PARA_MINILM,
  local_dtype: "q8",
});

export type HostMagicContextEmbeddingEnvironment = Readonly<Record<string, string | undefined>>;

function normalizedSelection(selection: string | null | undefined): string {
  return typeof selection === "string" ? selection.trim().toLowerCase() : "";
}

/**
 * The one authority for the Host's Magic Context embedding configuration.
 *
 * Production defaults to `{ provider: "off" }` until local model packaging/download UX is finalized. An explicit
 * test/operator opt-in (`GAMEBUDDY_LOCAL_EMBEDDING` or the explicit argument) selects one of the two audited Chinese
 * local models on `q8`; every other value fails closed to `off`.
 */
export function resolveHostMagicContextEmbeddingConfig(
  explicitSelection?: string | null,
  env: HostMagicContextEmbeddingEnvironment = process.env,
): HostMagicContextEmbeddingConfig {
  const raw = explicitSelection === undefined ? env[HOST_MAGIC_CONTEXT_EMBEDDING_ENV] : explicitSelection;
  const selection = normalizedSelection(raw);
  if (selection === "para-minilm" || selection === "paraphrase-multilingual-minilm-l12-v2") return PARA_MINILM_CONFIG;
  if (selection === "local" || selection === "bge-small-zh" || selection === "bge-small-zh-v1.5") return BGE_ZH_CONFIG;
  return OFF_CONFIG;
}

export function hostMagicContextEmbeddingIsLocal(
  config: HostMagicContextEmbeddingConfig,
): config is Extract<HostMagicContextEmbeddingConfig, { provider: "local" }> {
  return config.provider === "local";
}

export type HostMagicContextRuntimeStorageLayout = Readonly<{
  runtimeCwd: string;
  dataHome: string;
  storageDir: string;
  modelCacheDir: string;
  poolingMetadataDir: string;
}>;

export function hostMagicContextRuntimeStorageLayout(runtimeCwd: string): HostMagicContextRuntimeStorageLayout {
  const absoluteRuntimeCwd = resolve(runtimeCwd);
  const dataHome = join(absoluteRuntimeCwd, "data");
  const storageDir = join(dataHome, "cortexkit", "magic-context");
  return Object.freeze({
    runtimeCwd: absoluteRuntimeCwd,
    dataHome,
    storageDir,
    modelCacheDir: join(storageDir, "models"),
    poolingMetadataDir: join(storageDir, "models", ".pooling-metadata"),
  });
}

export function hostMagicContextPathInsideRuntimeRoot(runtimeCwd: string, candidate: string): boolean {
  const root = resolve(runtimeCwd);
  const target = resolve(candidate);
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export const HOST_LOCAL_EMBEDDING_PREWARM_OBSERVATION_SCHEMA = "gamebuddy-local-embedding-prewarm/v1" as const;

export type HostLocalEmbeddingPrewarmObservation = Readonly<{
  schema: typeof HOST_LOCAL_EMBEDDING_PREWARM_OBSERVATION_SCHEMA;
  model: HostMagicContextLocalEmbeddingModel;
  local_dtype: "q8";
  runtimeCwd: string;
  storageDir: string;
  modelCacheDir: string;
  storageInsideRuntimeRoot: boolean;
  status: "completed" | "failed";
  elapsedMs: number;
  errorName?: string;
}>;

export type HostLocalEmbeddingPrewarmHandle = Readonly<{
  cancel: () => void;
  completed: Promise<HostLocalEmbeddingPrewarmObservation | null>;
}>;

export type ScheduleHostLocalEmbeddingPrewarmInput = Readonly<{
  embeddingConfig: HostMagicContextEmbeddingConfig;
  runtimeCwd: string;
  run: (signal: AbortSignal) => Promise<void>;
  controller?: AbortController;
  delayMs?: number;
  now?: () => number;
  observe?: (observation: HostLocalEmbeddingPrewarmObservation) => void;
}>;

export function scheduleHostLocalEmbeddingPrewarm(
  input: ScheduleHostLocalEmbeddingPrewarmInput,
): HostLocalEmbeddingPrewarmHandle | null {
  const embeddingConfig = input.embeddingConfig;
  if (!hostMagicContextEmbeddingIsLocal(embeddingConfig)) return null;
  const layout = hostMagicContextRuntimeStorageLayout(input.runtimeCwd);
  const now = input.now ?? Date.now;
  const observe = input.observe;
  const controller = input.controller ?? new AbortController();
  let cancelled = false;
  let settled = false;
  let settle: (observation: HostLocalEmbeddingPrewarmObservation | null) => void = () => undefined;
  const completed = new Promise<HostLocalEmbeddingPrewarmObservation | null>((resolvePromise) => {
    settle = resolvePromise;
  });
  const settleOnce = (observation: HostLocalEmbeddingPrewarmObservation | null) => {
    if (settled) return;
    settled = true;
    settle(observation);
  };
  const timer = setTimeout(() => {
    if (cancelled || controller.signal.aborted) {
      settleOnce(null);
      return;
    }
    void (async () => {
      const startedAt = now();
      let observation: HostLocalEmbeddingPrewarmObservation;
      try {
        await input.run(controller.signal);
        if (cancelled || controller.signal.aborted) {
          settleOnce(null);
          return;
        }
        observation = Object.freeze({
          schema: HOST_LOCAL_EMBEDDING_PREWARM_OBSERVATION_SCHEMA,
          model: embeddingConfig.model,
          local_dtype: embeddingConfig.local_dtype,
          runtimeCwd: layout.runtimeCwd,
          storageDir: layout.storageDir,
          modelCacheDir: layout.modelCacheDir,
          storageInsideRuntimeRoot: hostMagicContextPathInsideRuntimeRoot(layout.runtimeCwd, layout.modelCacheDir),
          status: "completed",
          elapsedMs: Math.max(0, now() - startedAt),
        });
      } catch (error) {
        if (cancelled || controller.signal.aborted) {
          settleOnce(null);
          return;
        }
        observation = Object.freeze({
          schema: HOST_LOCAL_EMBEDDING_PREWARM_OBSERVATION_SCHEMA,
          model: embeddingConfig.model,
          local_dtype: embeddingConfig.local_dtype,
          runtimeCwd: layout.runtimeCwd,
          storageDir: layout.storageDir,
          modelCacheDir: layout.modelCacheDir,
          storageInsideRuntimeRoot: hostMagicContextPathInsideRuntimeRoot(layout.runtimeCwd, layout.modelCacheDir),
          status: "failed",
          elapsedMs: Math.max(0, now() - startedAt),
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
      if (cancelled || controller.signal.aborted) {
        settleOnce(null);
        return;
      }
      try {
        observe?.(observation);
      } catch {
        // An observation listener must never turn a background prewarm into a foreground failure.
      }
      settleOnce(observation);
    })();
  }, input.delayMs ?? 1_000);
  timer.unref?.();
  return Object.freeze({
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      settleOnce(null);
    },
    completed,
  });
}
