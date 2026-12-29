import type { WorldFact } from "../../../event-pump.js";

export type GameNoteSaveScope = Readonly<{
  saveId: string;
  currentTotalDays(): number | null;
  setTotalDays(totalDays: number | null): void;
  observeFact(fact: WorldFact): void;
  activate(): () => void;
}>;

type ActiveGameNoteScopeRecord = {
  readonly saveId: string;
  totalDays: number | null;
  active: boolean;
};

const activeScopes = new Set<ActiveGameNoteScopeRecord>();
let baseEnvironment: Readonly<{ saveId: string | undefined; totalDays: string | undefined }> | undefined;

function normalizeTotalDays(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const truncated = Math.trunc(value);
  return Number.isSafeInteger(truncated) ? truncated : null;
}

function currentActiveScope(): ActiveGameNoteScopeRecord | undefined {
  let active: ActiveGameNoteScopeRecord | undefined;
  for (const record of activeScopes) active = record;
  return active;
}

function applyActiveEnvironment(): void {
  const active = currentActiveScope();
  const previousSaveId = process.env.GAMEBUDDY_SAVE_ID;
  const previousTotalDays = process.env.GAMEBUDDY_TOTAL_DAYS;
  try {
    if (active === undefined) {
      if (baseEnvironment === undefined) return;
      if (baseEnvironment.saveId === undefined) delete process.env.GAMEBUDDY_SAVE_ID;
      else process.env.GAMEBUDDY_SAVE_ID = baseEnvironment.saveId;
      if (baseEnvironment.totalDays === undefined) delete process.env.GAMEBUDDY_TOTAL_DAYS;
      else process.env.GAMEBUDDY_TOTAL_DAYS = baseEnvironment.totalDays;
      baseEnvironment = undefined;
      return;
    }
    process.env.GAMEBUDDY_SAVE_ID = active.saveId;
    if (active.totalDays === null) delete process.env.GAMEBUDDY_TOTAL_DAYS;
    else process.env.GAMEBUDDY_TOTAL_DAYS = String(active.totalDays);
  } catch (error) {
    if (previousSaveId === undefined) delete process.env.GAMEBUDDY_SAVE_ID;
    else process.env.GAMEBUDDY_SAVE_ID = previousSaveId;
    if (previousTotalDays === undefined) delete process.env.GAMEBUDDY_TOTAL_DAYS;
    else process.env.GAMEBUDDY_TOTAL_DAYS = previousTotalDays;
    throw error;
  }
}

export function totalDaysFromSnapshot(snapshot: unknown): number | null {
  if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) return null;
  const record = snapshot as Readonly<Record<string, unknown>>;
  const year = record.year;
  const season = record.seasonIndex;
  const day = record.dayOfMonth;
  if (
    typeof year !== "number" ||
    !Number.isSafeInteger(year) ||
    year < 1 ||
    typeof season !== "number" ||
    !Number.isSafeInteger(season) ||
    season < 0 ||
    season > 3 ||
    typeof day !== "number" ||
    !Number.isSafeInteger(day) ||
    day < 1 ||
    day > 28
  ) {
    return null;
  }
  return (year - 1) * 112 + season * 28 + day;
}

function totalDaysFromDayStartedPayload(payload: Readonly<Record<string, unknown>>): number | null {
  const nestedWorld =
    typeof payload.world === "object" && payload.world !== null
      ? (payload.world as Readonly<Record<string, unknown>>)
      : undefined;
  return normalizeTotalDays(payload.day ?? payload.totalDays ?? nestedWorld?.totalDays);
}

export function totalDaysFromWorldFact(fact: WorldFact): number | null {
  if (fact.kind === "snapshot") return totalDaysFromSnapshot(fact.payload);
  if (fact.kind === "world_fact") {
    const payload = fact.payload;
    if (fact.semanticKind === "day_started" || payload.kind === "day_started")
      return totalDaysFromDayStartedPayload(payload);
    return null;
  }
  if (fact.kind === "lifecycle") {
    const payload = fact.payload;
    if (payload.kind === "day_started" || payload.state === "day_started")
      return totalDaysFromDayStartedPayload(payload);
  }
  return null;
}

export function createGameNoteSaveScope(
  input: Readonly<{ saveId: string; totalDays?: number | null }>,
): GameNoteSaveScope {
  const saveId = input.saveId.trim();
  if (saveId.length === 0) throw new Error("invalid_game_note_save_id");
  const record: ActiveGameNoteScopeRecord = {
    saveId,
    totalDays: normalizeTotalDays(input.totalDays),
    active: false,
  };

  const setTotalDays = (totalDays: number | null): void => {
    const normalized = normalizeTotalDays(totalDays);
    if (normalized === null) return;
    record.totalDays = normalized;
    if (record.active) applyActiveEnvironment();
  };

  return Object.freeze({
    saveId,
    currentTotalDays: () => record.totalDays,
    setTotalDays,
    observeFact(fact: WorldFact) {
      const totalDays = totalDaysFromWorldFact(fact);
      if (totalDays !== null) setTotalDays(totalDays);
    },
    activate() {
      if (record.active) throw new Error("game_note_save_scope_already_active");
      if (activeScopes.size === 0) {
        baseEnvironment = Object.freeze({
          saveId: process.env.GAMEBUDDY_SAVE_ID,
          totalDays: process.env.GAMEBUDDY_TOTAL_DAYS,
        });
      }
      record.active = true;
      activeScopes.add(record);
      applyActiveEnvironment();
      return () => {
        if (!record.active) return;
        record.active = false;
        activeScopes.delete(record);
        applyActiveEnvironment();
      };
    },
  });
}
