import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { atomicWriteFile, withPathLock } from "./path-lock.js";
import { extractCanonicalEvidenceIds, type SharedPremiseOrigin, validateSharedPremises } from "./shared-premises.js";

export const SHARED_PREMISES_STORE_FILE = "shared-premises-by-save.json";

export type SaveScopedPremisesRecord = Readonly<{
  premisesText: string | null;
  origin: SharedPremiseOrigin;
  playerLocked: boolean;
  autoUpdatePaused: boolean;
  canonicalEvidenceIds: readonly string[];
  latestEvidenceAtMs: number;
  writtenAtTotalDays: number | null;
  revision: number;
}>;

type StoreFile = Readonly<{
  schemaVersion: 1;
  entries: Record<string, SaveScopedPremisesRecord>;
}>;

function emptyRecord(): SaveScopedPremisesRecord {
  return Object.freeze({
    premisesText: null,
    origin: "historian",
    playerLocked: false,
    autoUpdatePaused: false,
    canonicalEvidenceIds: Object.freeze([]),
    latestEvidenceAtMs: 0,
    writtenAtTotalDays: null,
    revision: 0,
  });
}

export function sharedPremisesStorePath(runtimeCwd: string): string {
  return join(runtimeCwd, SHARED_PREMISES_STORE_FILE);
}

function assertSaveId(saveId: string): string {
  if (typeof saveId !== "string" || saveId.trim().length === 0) {
    throw new Error("invalid_shared_premises_save_id");
  }
  return saveId.trim();
}

function parseStoreFile(raw: string): StoreFile {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid_shared_premises_store");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !obj.entries || typeof obj.entries !== "object" || Array.isArray(obj.entries)) {
    throw new Error("invalid_shared_premises_store_schema");
  }
  const entries: Record<string, SaveScopedPremisesRecord> = {};
  for (const [saveId, value] of Object.entries(obj.entries as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    entries[saveId] = Object.freeze({
      premisesText: typeof rec.premisesText === "string" ? rec.premisesText : null,
      origin: rec.origin === "player" ? "player" : "historian",
      playerLocked: rec.playerLocked === true,
      autoUpdatePaused: rec.autoUpdatePaused === true,
      canonicalEvidenceIds: extractCanonicalEvidenceIds({
        content: "",
        category: "interaction",
        status: "permanent",
        canonicalEvidenceIds: Array.isArray(rec.canonicalEvidenceIds)
          ? rec.canonicalEvidenceIds.filter((v): v is string => typeof v === "string")
          : [],
      }),
      latestEvidenceAtMs: typeof rec.latestEvidenceAtMs === "number" ? rec.latestEvidenceAtMs : 0,
      writtenAtTotalDays: typeof rec.writtenAtTotalDays === "number" ? rec.writtenAtTotalDays : null,
      revision: typeof rec.revision === "number" ? rec.revision : 0,
    });
  }
  return { schemaVersion: 1, entries };
}

/**
 * Per-(continuity × save) durable store for background Historian premises, player locks, and rollback day fences.
 */
export class SharedPremisesStore {
  readonly #filePath: string;

  public constructor(filePath: string) {
    this.#filePath = filePath;
  }

  public async read(
    saveId: string,
    options?: Readonly<{ currentTotalDays?: number | null }>,
  ): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    let file: StoreFile;
    try {
      file = parseStoreFile(await readFile(this.#filePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyRecord();
      throw error;
    }
    const record = file.entries[key];
    if (!record) return emptyRecord();
    if (
      typeof options?.currentTotalDays === "number" &&
      typeof record.writtenAtTotalDays === "number" &&
      record.writtenAtTotalDays > options.currentTotalDays &&
      !record.playerLocked
    ) {
      // Loaded save rolled back earlier than the historian premise's day fence.
      return Object.freeze({ ...emptyRecord(), revision: record.revision });
    }
    return record;
  }

  public async list(): Promise<readonly Readonly<{ saveId: string; record: SaveScopedPremisesRecord }>[]> {
    let file: StoreFile;
    try {
      file = parseStoreFile(await readFile(this.#filePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return Object.entries(file.entries)
      .map(([saveId, record]) => Object.freeze({ saveId, record }))
      .sort((left, right) => left.saveId.localeCompare(right.saveId));
  }

  public async setPlayerLocked(saveId: string, locked: boolean): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    return await this.#mutate(key, (current) =>
      Object.freeze({
        ...current,
        playerLocked: locked,
        revision: current.revision + 1,
      }),
    );
  }

  public async applyHistorianUpdate(
    saveId: string,
    candidate: Readonly<{
      premisesText: string;
      canonicalEvidenceIds: readonly string[];
      latestEvidenceAtMs: number;
      writtenAtTotalDays: number;
    }>,
  ): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    const verdict = validateSharedPremises(candidate.premisesText, {
      origin: "historian",
      canonicalEvidenceIds: candidate.canonicalEvidenceIds,
      requireCanonicalEvidence: true,
    });
    if (!verdict.ok) {
      throw new Error(`${verdict.code}: ${verdict.detail}`);
    }
    return await this.#mutate(key, (current) => {
      if (current.playerLocked || current.autoUpdatePaused) return current;
      return Object.freeze({
        premisesText: verdict.text,
        origin: "historian",
        playerLocked: false,
        autoUpdatePaused: false,
        canonicalEvidenceIds: verdict.evidenceIds,
        latestEvidenceAtMs: candidate.latestEvidenceAtMs,
        writtenAtTotalDays: candidate.writtenAtTotalDays,
        revision: current.revision + 1,
      });
    });
  }

  public async applyPlayerEdit(
    saveId: string,
    text: string,
    options?: Readonly<{ pauseAutoUpdate?: boolean; writtenAtTotalDays?: number | null }>,
  ): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    const verdict = validateSharedPremises(text, { origin: "player" });
    if (!verdict.ok) throw new Error(`${verdict.code}: ${verdict.detail}`);
    return await this.#mutate(key, (current) =>
      Object.freeze({
        premisesText: verdict.text,
        origin: "player",
        playerLocked: true,
        autoUpdatePaused: options?.pauseAutoUpdate ?? true,
        canonicalEvidenceIds: Object.freeze([]),
        latestEvidenceAtMs: current.latestEvidenceAtMs,
        writtenAtTotalDays: options?.writtenAtTotalDays ?? null,
        revision: current.revision + 1,
      }),
    );
  }

  public async withdrawPremise(
    saveId: string,
    options?: Readonly<{ forceClearPlayer?: boolean }>,
  ): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    return await this.#mutate(key, (current) => {
      if (current.playerLocked && !options?.forceClearPlayer) return current;
      return Object.freeze({
        ...emptyRecord(),
        autoUpdatePaused: current.autoUpdatePaused,
        revision: current.revision + 1,
      });
    });
  }

  public async setAutoUpdatePaused(saveId: string, paused: boolean): Promise<SaveScopedPremisesRecord> {
    const key = assertSaveId(saveId);
    return await this.#mutate(key, (current) =>
      Object.freeze({
        ...current,
        autoUpdatePaused: paused,
        revision: current.revision + 1,
      }),
    );
  }

  async #mutate(
    key: string,
    updater: (current: SaveScopedPremisesRecord) => SaveScopedPremisesRecord,
  ): Promise<SaveScopedPremisesRecord> {
    return await withPathLock(this.#filePath, async () => {
      let currentFile: StoreFile;
      try {
        currentFile = parseStoreFile(await readFile(this.#filePath, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          currentFile = { schemaVersion: 1, entries: {} };
        } else {
          throw error;
        }
      }
      const prev = currentFile.entries[key] ?? emptyRecord();
      const next = updater(prev);
      if (next === prev) return prev;
      await mkdir(dirname(this.#filePath), { recursive: true });
      await atomicWriteFile(
        this.#filePath,
        `${JSON.stringify({ schemaVersion: 1, entries: { ...currentFile.entries, [key]: next } }, null, 2)}\n`,
      );
      return next;
    });
  }
}
