import { dirname, join } from "node:path";

import { atomicWriteFile, withPathLock } from "./path-lock.js";
import { readStrictJsonFile } from "./strict-json-reader.js";

/** Player-facing proactiveness dial for one companion continuity × save file. */
export const COMPANION_PROACTIVENESS_LEVELS = Object.freeze(["chatty", "normal", "quiet"] as const);

export type CompanionProactivenessLevel = (typeof COMPANION_PROACTIVENESS_LEVELS)[number];

/** @public */
export const COMPANION_PROACTIVENESS_LABELS: Readonly<Record<CompanionProactivenessLevel, string>> = Object.freeze({
  chatty: "话多",
  normal: "正常",
  quiet: "安静",
});

export const DEFAULT_COMPANION_PROACTIVENESS: CompanionProactivenessLevel = "normal";

export type CompanionProactivenessPolicy = Readonly<{
  suppressCalmIdleIntention: boolean;
  suppressCalmPartnerPresence: boolean;
  cadenceMultiplier: number;
}>;

const PROACTIVENESS_POLICIES: Readonly<Record<CompanionProactivenessLevel, CompanionProactivenessPolicy>> =
  Object.freeze({
    chatty: Object.freeze({
      suppressCalmIdleIntention: false,
      suppressCalmPartnerPresence: false,
      cadenceMultiplier: 0.6,
    }),
    normal: Object.freeze({
      suppressCalmIdleIntention: false,
      suppressCalmPartnerPresence: false,
      cadenceMultiplier: 1,
    }),
    quiet: Object.freeze({
      suppressCalmIdleIntention: true,
      suppressCalmPartnerPresence: true,
      cadenceMultiplier: 1,
    }),
  });

export function isCompanionProactivenessLevel(value: unknown): value is CompanionProactivenessLevel {
  return typeof value === "string" && (COMPANION_PROACTIVENESS_LEVELS as readonly string[]).includes(value);
}

export function proactivenessPolicy(level: CompanionProactivenessLevel): CompanionProactivenessPolicy {
  return PROACTIVENESS_POLICIES[level];
}

export function scaleProactiveDelay(level: CompanionProactivenessLevel, baseMs: number): number {
  return Math.round(baseMs * PROACTIVENESS_POLICIES[level].cadenceMultiplier);
}

export const COMPANION_PROACTIVENESS_FILE = "proactiveness-by-save.json";

export function companionProactivenessStorePath(runtimeCwd: string): string {
  return join(runtimeCwd, COMPANION_PROACTIVENESS_FILE);
}

const SCHEMA_VERSION = 1;

type StoredSaveEntry = Readonly<{
  revision: number;
  level: CompanionProactivenessLevel;
  updatedAtMs: number;
  lastVisitedTotalDays?: number | null;
}>;

type StoredDocument = Readonly<{
  schemaVersion: typeof SCHEMA_VERSION;
  bySave: Readonly<Record<string, StoredSaveEntry>>;
}>;

export type CompanionProactivenessRecord = Readonly<{
  saveId: string;
  revision: number;
  level: CompanionProactivenessLevel;
  updatedAtMs: number | null;
  lastVisitedTotalDays: number | null;
}>;

export class CompanionProactivenessRevisionConflict extends Error {
  constructor() {
    super("companion_proactiveness_revision_conflict");
  }
}

function validateSaveId(saveId: string): string {
  const trimmed = saveId.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new Error("invalid_companion_proactiveness_save_id");
  }
  return trimmed;
}

function validateStoredDocument(raw: unknown): StoredDocument {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("invalid_companion_proactiveness_store");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== SCHEMA_VERSION) {
    throw new Error("invalid_companion_proactiveness_schema_version");
  }
  if (typeof obj.bySave !== "object" || obj.bySave === null || Array.isArray(obj.bySave)) {
    throw new Error("invalid_companion_proactiveness_entries");
  }
  const clean: Record<string, StoredSaveEntry> = {};
  for (const [saveId, entry] of Object.entries(obj.bySave as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`invalid_companion_proactiveness_entry:${saveId}`);
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.revision !== "number" ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0 ||
      !isCompanionProactivenessLevel(row.level) ||
      typeof row.updatedAtMs !== "number" ||
      !Number.isFinite(row.updatedAtMs)
    ) {
      throw new Error(`invalid_companion_proactiveness_entry:${saveId}`);
    }
    clean[saveId] = Object.freeze({
      revision: row.revision,
      level: row.level,
      updatedAtMs: row.updatedAtMs,
      ...(typeof row.lastVisitedTotalDays === "number" &&
      Number.isSafeInteger(row.lastVisitedTotalDays) &&
      row.lastVisitedTotalDays > 0
        ? { lastVisitedTotalDays: row.lastVisitedTotalDays }
        : {}),
    });
  }
  return Object.freeze({ schemaVersion: SCHEMA_VERSION, bySave: Object.freeze(clean) });
}

/**
 * Per-(continuity × save) durable store for the companion proactiveness dial.
 * Lives inside `<runtimeCwd>/proactiveness-by-save.json` so continuities share nothing
 * with unrelated continuities while distinct save slots remain isolated.
 */
export class CompanionProactivenessStore {
  constructor(private readonly path: string) {}

  async read(saveId: string): Promise<CompanionProactivenessRecord> {
    const cleanSaveId = validateSaveId(saveId);
    const doc = await this.load();
    const entry = doc.bySave[cleanSaveId];
    return Object.freeze({
      saveId: cleanSaveId,
      revision: entry?.revision ?? 0,
      level: entry?.level ?? DEFAULT_COMPANION_PROACTIVENESS,
      updatedAtMs: entry?.updatedAtMs ?? null,
      lastVisitedTotalDays: entry?.lastVisitedTotalDays ?? null,
    });
  }

  async update(
    saveId: string,
    expectedRevision: number,
    level: CompanionProactivenessLevel,
  ): Promise<CompanionProactivenessRecord> {
    const cleanSaveId = validateSaveId(saveId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isCompanionProactivenessLevel(level)) {
      throw new Error("invalid_companion_proactiveness_update");
    }
    return await withPathLock(this.path, async () => {
      const currentDoc = await this.load();
      const currentEntry = currentDoc.bySave[cleanSaveId];
      const currentRevision = currentEntry?.revision ?? 0;
      if (currentRevision !== expectedRevision) {
        throw new CompanionProactivenessRevisionConflict();
      }
      const nextEntry: StoredSaveEntry = Object.freeze({
        revision: currentRevision + 1,
        level,
        updatedAtMs: Date.now(),
        ...(currentEntry?.lastVisitedTotalDays === undefined
          ? {}
          : { lastVisitedTotalDays: currentEntry.lastVisitedTotalDays }),
      });
      const nextDoc: StoredDocument = Object.freeze({
        schemaVersion: SCHEMA_VERSION,
        bySave: Object.freeze({
          ...currentDoc.bySave,
          [cleanSaveId]: nextEntry,
        }),
      });
      await atomicWriteFile(this.path, JSON.stringify(nextDoc, null, 2), dirname(this.path));
      return Object.freeze({
        saveId: cleanSaveId,
        revision: nextEntry.revision,
        level: nextEntry.level,
        updatedAtMs: nextEntry.updatedAtMs,
        lastVisitedTotalDays: nextEntry.lastVisitedTotalDays ?? null,
      });
    });
  }

  /**
   * Advances `lastVisitedTotalDays` for one save and returns elapsed game days (>= 3 triggers reunion).
   * Never lowers the stored high-water mark so save reloads do not falsely inflate absent duration.
   */
  async recordSaveVisitTotalDays(
    saveId: string,
    currentTotalDays: number,
  ): Promise<Readonly<{ daysAbsent: number; previousTotalDays: number | null; currentTotalDays: number }>> {
    const cleanSaveId = validateSaveId(saveId);
    if (!Number.isSafeInteger(currentTotalDays) || currentTotalDays <= 0) {
      throw new Error("invalid_companion_proactiveness_total_days");
    }
    return await withPathLock(this.path, async () => {
      const currentDoc = await this.load();
      const currentEntry = currentDoc.bySave[cleanSaveId];
      const previousTotalDays = currentEntry?.lastVisitedTotalDays ?? null;
      const daysAbsent =
        previousTotalDays !== null && currentTotalDays - previousTotalDays >= 3
          ? currentTotalDays - previousTotalDays
          : 0;
      const nextTotalDays = Math.max(previousTotalDays ?? 0, currentTotalDays);
      if (currentEntry?.lastVisitedTotalDays !== nextTotalDays) {
        const nextEntry: StoredSaveEntry = Object.freeze({
          revision: currentEntry?.revision ?? 0,
          level: currentEntry?.level ?? DEFAULT_COMPANION_PROACTIVENESS,
          updatedAtMs: currentEntry?.updatedAtMs ?? Date.now(),
          lastVisitedTotalDays: nextTotalDays,
        });
        const nextDoc: StoredDocument = Object.freeze({
          schemaVersion: SCHEMA_VERSION,
          bySave: Object.freeze({
            ...currentDoc.bySave,
            [cleanSaveId]: nextEntry,
          }),
        });
        await atomicWriteFile(this.path, JSON.stringify(nextDoc, null, 2), dirname(this.path));
      }
      return Object.freeze({ daysAbsent, previousTotalDays, currentTotalDays });
    });
  }

  private async load(): Promise<StoredDocument> {
    try {
      return validateStoredDocument(await readStrictJsonFile(this.path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return Object.freeze({ schemaVersion: SCHEMA_VERSION, bySave: Object.freeze({}) });
      }
      throw error;
    }
  }
}
