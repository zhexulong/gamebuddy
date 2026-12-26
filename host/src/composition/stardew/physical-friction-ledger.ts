import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorldFact } from "../../event-pump-contracts.js";
import { PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND, type SettledDigestNode } from "../../program-settlement-digest.js";

export const PHYSICAL_FRICTION_FILENAME = "physical-friction.jsonl";
export const MAX_PHYSICAL_FRICTION_ENTRIES = 100;
export const MAX_FRICTION_SUMMARY_LINES = 12;

export type PhysicalFrictionEntry = Readonly<{
  atMs: number;
  key: string;
  line: string;
}>;

export function physicalFrictionPath(runtimeCwd: string): string {
  return join(runtimeCwd, PHYSICAL_FRICTION_FILENAME);
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cropFieldLedgerFrictionEntry(fact: WorldFact, atMs: number): PhysicalFrictionEntry | undefined {
  const day = asFiniteNumber(fact.payload.day);
  const dayPrefix = day === undefined ? "昨天" : `第${String(Math.trunc(day))}天`;
  const unmeasured = nonEmptyString(fact.payload.unmeasured);
  if (unmeasured !== "") {
    return Object.freeze({
      atMs,
      key: `crop_unmeasured:${dayPrefix}:${unmeasured}`,
      line: `[作物减损] ${dayPrefix}没有地里的清点（${unmeasured}）`,
    });
  }
  const lost = asFiniteNumber(fact.payload.lost);
  if (lost === undefined || lost <= 0) return undefined;
  const crow = asFiniteNumber(fact.payload.lostToCrow) ?? 0;
  const unattributed = asFiniteNumber(fact.payload.lostUnattributed) ?? 0;
  return Object.freeze({
    atMs,
    key: `crop_loss:${dayPrefix}:${String(lost)}:${String(crow)}:${String(unattributed)}`,
    line: `[作物减损] ${dayPrefix}地里少了 ${String(lost)} 株（乌鸦 ${String(crow)} · 不明 ${String(unattributed)}）`,
  });
}

function receiptFrictionEntry(
  atMs: number,
  stateValue: unknown,
  actionIdValue: unknown,
  reasonCodeValue: unknown,
): PhysicalFrictionEntry | undefined {
  const state = nonEmptyString(stateValue);
  const actionId = nonEmptyString(actionIdValue);
  const reasonCode = nonEmptyString(reasonCodeValue);
  if ((state !== "refused" && state !== "failed") || actionId === "" || reasonCode === "" || reasonCode === "cancelled")
    return undefined;
  return Object.freeze({
    atMs,
    key: `receipt:${actionId}:${reasonCode}`,
    line: `[执行受阻] ${actionId} 未完成（${reasonCode}）`,
  });
}

/**
 * Extracts strictly objective physical-friction summaries from delivered host facts.
 * Never invents causes, strategies, recipes, or placements.
 */
export function extractPhysicalFrictionEntries(
  facts: readonly WorldFact[],
  nowMs: number = Date.now(),
): readonly PhysicalFrictionEntry[] {
  const entries: PhysicalFrictionEntry[] = [];
  const seenKeys = new Set<string>();
  const push = (entry: PhysicalFrictionEntry | undefined): void => {
    if (entry === undefined || seenKeys.has(entry.key)) return;
    seenKeys.add(entry.key);
    entries.push(entry);
  };

  for (const fact of facts) {
    const atMs = asFiniteNumber(fact.occurredAtMs) ?? nowMs;
    if (fact.kind === "execution_receipt") {
      push(receiptFrictionEntry(atMs, fact.payload.state, fact.payload.actionId, fact.payload.reasonCode));
      continue;
    }
    if (fact.kind !== "world_fact") continue;
    if (fact.semanticKind === PROGRAM_SETTLED_DIGEST_SEMANTIC_KIND) {
      if (!Array.isArray(fact.payload.nodes)) continue;
      for (const node of fact.payload.nodes as readonly SettledDigestNode[])
        push(receiptFrictionEntry(atMs, node.state, node.actionId, node.reasonCode));
      continue;
    }
    if (fact.semanticKind === "crop_field_ledger") {
      push(cropFieldLedgerFrictionEntry(fact, atMs));
      continue;
    }
    if (fact.semanticKind === "execution_stalled") {
      const actionId = nonEmptyString(fact.payload.actionId) || "动作";
      const reason = nonEmptyString(fact.payload.reason);
      if (reason !== "") {
        push(
          Object.freeze({
            atMs,
            key: `stall:${actionId}:${reason}`,
            line: `[动作阻塞] ${actionId} 卡住（${reason}）`,
          }),
        );
      }
    }
  }
  return Object.freeze(entries);
}

function loadFrictionEntries(path: string): PhysicalFrictionEntry[] {
  if (!existsSync(path)) return [];
  try {
    const raw = readFileSync(path, "utf8");
    const parsed: PhysicalFrictionEntry[] = [];
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const obj = JSON.parse(trimmed) as Partial<PhysicalFrictionEntry>;
      if (typeof obj.atMs === "number" && typeof obj.key === "string" && typeof obj.line === "string") {
        parsed.push(Object.freeze({ atMs: obj.atMs, key: obj.key, line: obj.line }));
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

/** Appends unique physical-friction observations into a bounded JSONL ring under `runtimeCwd`. Best-effort and never throws. */
export function appendPhysicalFrictionObservations(
  runtimeCwd: string,
  facts: readonly WorldFact[],
  nowMs: number = Date.now(),
): void {
  const incoming = extractPhysicalFrictionEntries(facts, nowMs);
  if (incoming.length === 0) return;
  try {
    const path = physicalFrictionPath(runtimeCwd);
    const existing = loadFrictionEntries(path);
    const existingKeys = new Set(existing.map((item) => item.key));
    const merged = [...existing];
    for (const entry of incoming) {
      if (existingKeys.has(entry.key)) continue;
      existingKeys.add(entry.key);
      merged.push(entry);
    }
    if (merged.length === existing.length) return;
    const bounded = merged.slice(-MAX_PHYSICAL_FRICTION_ENTRIES);
    mkdirSync(runtimeCwd, { recursive: true });
    writeFileSync(path, `${bounded.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
  } catch {
    // Best-effort diagnostic/reflection buffer; never breaks live delivery.
  }
}

/** Reads unreflected objective physical-friction lines observed after `sinceMs`. */
export function readPhysicalFrictionSummary(runtimeCwd: string, sinceMs: number): readonly string[] {
  const entries = loadFrictionEntries(physicalFrictionPath(runtimeCwd));
  const cutoff = Number.isFinite(sinceMs) ? sinceMs : 0;
  return Object.freeze(
    entries
      .filter((entry) => entry.atMs > cutoff)
      .slice(-MAX_FRICTION_SUMMARY_LINES)
      .map((entry) => entry.line),
  );
}
