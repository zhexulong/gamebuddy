export type TavernMemoryCollectionConsentV1 = "accepted" | "revoked";
export type TavernMemoryCollectionPreferenceV1 = Readonly<{
  revision: number;
  consent: TavernMemoryCollectionConsentV1;
  decidedAtMs: number | null;
}>;
export type TavernMemoryCollectionPreferenceCommandV1 = Readonly<{
  expectedRevision: number;
  consent: TavernMemoryCollectionConsentV1;
}>;

export type TavernMemoryCuratePreferenceV1 = Readonly<{
  revision: number;
  autoEnabled: boolean;
}>;
export type TavernMemoryCuratePreferenceCommandV1 = Readonly<{
  expectedRevision: number;
  autoEnabled: boolean;
}>;
export type TavernMemoryCurateStatusV1 = "completed" | "not_applicable" | "busy" | "unavailable" | "failed";
export type TavernMemoryCurateResultV1 = Readonly<{
  status: TavernMemoryCurateStatusV1;
  merged: number;
  deleted: number;
  archived: number;
  detail: string | null;
}>;

const MEMORY_COLLECTION_PREFERENCE_KEYS = ["revision", "consent", "decidedAtMs"] as const;
const MEMORY_COLLECTION_PREFERENCE_COMMAND_KEYS = ["expectedRevision", "consent"] as const;
const MEMORY_CURATE_PREFERENCE_KEYS = ["revision", "autoEnabled"] as const;
const MEMORY_CURATE_PREFERENCE_COMMAND_KEYS = ["expectedRevision", "autoEnabled"] as const;
const MEMORY_CURATE_RESULT_KEYS = ["status", "merged", "deleted", "archived", "detail"] as const;
const MEMORY_CURATE_STATUSES = ["completed", "not_applicable", "busy", "unavailable", "failed"] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Object.keys(record);
  if (ownKeys.length !== keys.length) return false;
  for (const key of keys) {
    if (!ownKeys.includes(key)) return false;
  }
  return true;
}

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function validateMemoryCollectionPreference(
  value: unknown,
  makeError: () => Error,
): TavernMemoryCollectionPreferenceV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, MEMORY_COLLECTION_PREFERENCE_KEYS) &&
      isNonNegativeSafeInteger(value.revision) &&
      (value.consent === "accepted" || value.consent === "revoked") &&
      (value.decidedAtMs === null || isNonNegativeSafeInteger(value.decidedAtMs))
    )
  )
    throw makeError();
  return value as TavernMemoryCollectionPreferenceV1;
}

export function isMemoryCollectionPreferenceCommand(
  value: unknown,
): value is TavernMemoryCollectionPreferenceCommandV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, MEMORY_COLLECTION_PREFERENCE_COMMAND_KEYS) &&
    isNonNegativeSafeInteger(value.expectedRevision) &&
    (value.consent === "accepted" || value.consent === "revoked")
  );
}

export function validateMemoryCuratePreference(value: unknown, makeError: () => Error): TavernMemoryCuratePreferenceV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, MEMORY_CURATE_PREFERENCE_KEYS) &&
      isNonNegativeSafeInteger(value.revision) &&
      typeof value.autoEnabled === "boolean"
    )
  )
    throw makeError();
  return value as TavernMemoryCuratePreferenceV1;
}

export function isMemoryCuratePreferenceCommand(value: unknown): value is TavernMemoryCuratePreferenceCommandV1 {
  return (
    isRecord(value) &&
    hasExactKeys(value, MEMORY_CURATE_PREFERENCE_COMMAND_KEYS) &&
    isNonNegativeSafeInteger(value.expectedRevision) &&
    typeof value.autoEnabled === "boolean"
  );
}

export function validateMemoryCurateResult(value: unknown, makeError: () => Error): TavernMemoryCurateResultV1 {
  if (
    !(
      isRecord(value) &&
      hasExactKeys(value, MEMORY_CURATE_RESULT_KEYS) &&
      typeof value.status === "string" &&
      (MEMORY_CURATE_STATUSES as readonly string[]).includes(value.status) &&
      isNonNegativeSafeInteger(value.merged) &&
      isNonNegativeSafeInteger(value.deleted) &&
      isNonNegativeSafeInteger(value.archived) &&
      (value.detail === null || (typeof value.detail === "string" && value.detail.length <= 240))
    )
  )
    throw makeError();
  return value as TavernMemoryCurateResultV1;
}

export type MemoryCurateExchangeFn = <T>(
  fetchLike: typeof fetch,
  method: string,
  path: string,
  expectedStatus: number,
  validate: (value: unknown) => T,
  headers?: Readonly<Record<string, string>>,
  body?: unknown,
) => Promise<T>;

export function createMemorySettingsApiMethods(deps: {
  fetchLike: typeof fetch;
  exchange: MemoryCurateExchangeFn;
  isOpaqueHandle: (value: unknown) => value is string;
  makeError: () => Error;
}) {
  const { fetchLike, exchange, isOpaqueHandle, makeError } = deps;
  const checkCollection = (v: unknown) => validateMemoryCollectionPreference(v, makeError);
  const checkCuratePref = (v: unknown) => validateMemoryCuratePreference(v, makeError);
  const checkCurateResult = (v: unknown) => validateMemoryCurateResult(v, makeError);
  const writeJson = <T>(
    method: "POST" | "PUT",
    path: string,
    validate: (value: unknown) => T,
    csrfToken: string,
    body: unknown,
  ): Promise<T> => {
    if (!isOpaqueHandle(csrfToken)) throw makeError();
    return exchange(
      fetchLike,
      method,
      path,
      200,
      validate,
      { "Content-Type": "application/json", "x-csrf-token": csrfToken },
      body,
    );
  };
  return {
    async readMemoryCollectionPreference(): Promise<TavernMemoryCollectionPreferenceV1> {
      return exchange(fetchLike, "GET", "/api/tavern/v1/settings/memory-collection", 200, checkCollection);
    },
    async updateMemoryCollectionPreference(
      command: TavernMemoryCollectionPreferenceCommandV1,
      csrfToken: string,
    ): Promise<TavernMemoryCollectionPreferenceV1> {
      if (!isMemoryCollectionPreferenceCommand(command)) throw makeError();
      return writeJson("PUT", "/api/tavern/v1/settings/memory-collection", checkCollection, csrfToken, command);
    },
    async curateMemories(csrfToken: string): Promise<TavernMemoryCurateResultV1> {
      return writeJson("POST", "/api/tavern/v1/memory/curate", checkCurateResult, csrfToken, {});
    },
    async readMemoryCuratePreference(): Promise<TavernMemoryCuratePreferenceV1> {
      return exchange(fetchLike, "GET", "/api/tavern/v1/settings/memory-curate", 200, checkCuratePref);
    },
    async updateMemoryCuratePreference(
      command: TavernMemoryCuratePreferenceCommandV1,
      csrfToken: string,
    ): Promise<TavernMemoryCuratePreferenceV1> {
      if (!isMemoryCuratePreferenceCommand(command)) throw makeError();
      return writeJson("PUT", "/api/tavern/v1/settings/memory-curate", checkCuratePref, csrfToken, command);
    },
  };
}
