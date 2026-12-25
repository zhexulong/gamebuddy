import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, win32 } from "node:path";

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
export const HOST_MAGIC_CONTEXT_MODEL_CACHE_DIR_ENV = "MAGIC_CONTEXT_MODEL_CACHE_DIR";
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

function selectionConfig(selection: string | null | undefined): HostMagicContextEmbeddingConfig | undefined {
  if (selection === null) return OFF_CONFIG;
  if (selection === undefined) return undefined;
  const normalized = normalizedSelection(selection);
  if (normalized.length === 0) return undefined;
  if (normalized === "para-minilm" || normalized === "paraphrase-multilingual-minilm-l12-v2") {
    return PARA_MINILM_CONFIG;
  }
  if (normalized === "local" || normalized === "bge-small-zh" || normalized === "bge-small-zh-v1.5") {
    return BGE_ZH_CONFIG;
  }
  return OFF_CONFIG;
}

/**
 * The one authority for the Host's Magic Context embedding configuration.
 *
 * Production defaults to the local Chinese `bge-small-zh-v1.5` model on `q8` unless the player preference disables
 * local embedding. An explicit test/operator selection (the argument or `GAMEBUDDY_LOCAL_EMBEDDING`) overrides the
 * preference; every unrecognised non-empty value fails closed to `off`.
 */
export function resolveHostMagicContextEmbeddingConfig(
  explicitSelection?: string | null,
  env: HostMagicContextEmbeddingEnvironment = process.env,
  preferenceEnabled = true,
): HostMagicContextEmbeddingConfig {
  const explicit = selectionConfig(explicitSelection);
  if (explicit !== undefined) return explicit;
  const fromEnvironment = selectionConfig(env[HOST_MAGIC_CONTEXT_EMBEDDING_ENV]);
  if (fromEnvironment !== undefined) return fromEnvironment;
  if (preferenceEnabled === false) return OFF_CONFIG;
  return BGE_ZH_CONFIG;
}

export function resolveHostMagicContextModelCacheDir(
  env: HostMagicContextEmbeddingEnvironment = process.env,
  platform = process.platform,
): string {
  const override = env[HOST_MAGIC_CONTEXT_MODEL_CACHE_DIR_ENV]?.trim();
  if (override !== undefined && override.length > 0 && isAbsolute(override)) return override;
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData !== undefined && localAppData.length > 0) {
      return win32.join(localAppData, "GameBuddy", "data", "models");
    }
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  return join(
    xdgDataHome !== undefined && xdgDataHome.length > 0 ? xdgDataHome : join(homedir(), ".local", "share"),
    "gamebuddy",
    "models",
  );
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
  const modelCacheDir = resolveHostMagicContextModelCacheDir();
  return Object.freeze({
    runtimeCwd: absoluteRuntimeCwd,
    dataHome,
    storageDir,
    modelCacheDir,
    poolingMetadataDir: join(modelCacheDir, ".pooling-metadata"),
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
