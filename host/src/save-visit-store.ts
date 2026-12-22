import { dirname, join } from "node:path";

import { atomicWriteFile, withPathLock } from "./path-lock.js";
import { readStrictJsonFile } from "./strict-json-reader.js";

export const SAVE_VISITS_FILE = "save-visits-by-save.json";

export function saveVisitStorePath(runtimeCwd: string): string {
  return join(runtimeCwd, SAVE_VISITS_FILE);
}

const SCHEMA_VERSION = 1;

type StoredSaveEntry = Readonly<{
  lastVisitedTotalDays: number;
  updatedAtMs: number;
}>;

type StoredDocument = Readonly<{
  schemaVersion: typeof SCHEMA_VERSION;
  bySave: Readonly<Record<string, StoredSaveEntry>>;
}>;

export type SaveVisitRecord = Readonly<{
  saveId: string;
  lastVisitedTotalDays: number | null;
  updatedAtMs: number | null;
}>;

function validateSaveId(saveId: string): string {
  const trimmed = saveId.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw new Error("invalid_save_visit_save_id");
  }
  return trimmed;
}

function validateStoredDocument(raw: unknown): StoredDocument {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("invalid_save_visit_store");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== SCHEMA_VERSION) {
    throw new Error("invalid_save_visit_schema_version");
  }
  if (typeof obj.bySave !== "object" || obj.bySave === null || Array.isArray(obj.bySave)) {
    throw new Error("invalid_save_visit_entries");
  }
  const clean: Record<string, StoredSaveEntry> = {};
  for (const [saveId, entry] of Object.entries(obj.bySave as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`invalid_save_visit_entry:${saveId}`);
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.lastVisitedTotalDays !== "number" ||
      !Number.isSafeInteger(row.lastVisitedTotalDays) ||
      row.lastVisitedTotalDays <= 0 ||
      typeof row.updatedAtMs !== "number" ||
      !Number.isFinite(row.updatedAtMs)
    ) {
      throw new Error(`invalid_save_visit_entry:${saveId}`);
    }
    clean[saveId] = Object.freeze({
      lastVisitedTotalDays: row.lastVisitedTotalDays,
      updatedAtMs: row.updatedAtMs,
    });
  }
  return Object.freeze({ schemaVersion: SCHEMA_VERSION, bySave: Object.freeze(clean) });
}

/**
 * Per-(continuity × save) durable store of the highest observed in-game `totalDays`.
 * Used strictly as factual history to measure multi-day reunion gaps.
 */
export class SaveVisitStore {
  constructor(private readonly path: string) {}

  async read(saveId: string): Promise<SaveVisitRecord> {
    const cleanSaveId = validateSaveId(saveId);
    const doc = await this.load();
    const entry = doc.bySave[cleanSaveId];
    return Object.freeze({
      saveId: cleanSaveId,
      lastVisitedTotalDays: entry?.lastVisitedTotalDays ?? null,
      updatedAtMs: entry?.updatedAtMs ?? null,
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
      throw new Error("invalid_save_visit_total_days");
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
          lastVisitedTotalDays: nextTotalDays,
          updatedAtMs: Date.now(),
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
