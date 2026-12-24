import { HOOK_CANDIDATE_SEMANTIC_KIND, type WorldFact } from "./event-pump-contracts.js";

/**
 * Pure state-transition helpers for retaining same-day unresolved crop-loss anomalies and filtering
 * idle-chair noise out of the event pump's turn-opening path.
 */
export type RetainedCropLossState = Readonly<{
  fact: WorldFact;
  dayKey: string | undefined;
  ledgerDay: number | undefined;
}>;

export type DeliveredBatchView = Readonly<{
  inputs: readonly Readonly<{ text: string }>[];
  facts: readonly WorldFact[];
}>;

const CROP_LOSS_MENTION_PATTERN = /(?:乌鸦|\bcrow\b|作物|\bcrops?\b|庄稼|收成|少了|\blost\b)/iu;
const CROP_INVESTIGATION_ACTION_PATTERN = /(?:craft|recipe|scarecrow|look_?up)/iu;
const CROP_REPLANT_ACTION_PATTERN = /(?:plant_?seed|sow)/iu;

export function snapshotDayKey(payload: Readonly<Record<string, unknown>> | undefined): string | undefined {
  if (payload === undefined) return undefined;
  const year = typeof payload.year === "number" ? payload.year : 1;
  const season = typeof payload.seasonIndex === "number" ? payload.seasonIndex : 0;
  const day = typeof payload.dayOfMonth === "number" ? payload.dayOfMonth : 0;
  return day > 0 ? `${String(year)}-${String(season)}-${String(day)}` : undefined;
}

function snapshotAbsoluteDay(payload: Readonly<Record<string, unknown>> | undefined): number | undefined {
  if (payload === undefined) return undefined;
  const year = typeof payload.year === "number" ? payload.year : 1;
  const season = typeof payload.seasonIndex === "number" ? payload.seasonIndex : 0;
  const day = typeof payload.dayOfMonth === "number" ? payload.dayOfMonth : 0;
  if (day <= 0) return undefined;
  return (year - 1) * 112 + season * 28 + day;
}

export function isIdleChairHookCandidateFact(fact: WorldFact): boolean {
  return (
    fact.kind === "world_fact" &&
    fact.semanticKind === HOOK_CANDIDATE_SEMANTIC_KIND &&
    fact.payload.point === "on_idle_tick" &&
    fact.payload.actionId === "sit_seat"
  );
}

function isDayStartedFact(fact: WorldFact): boolean {
  if (fact.kind === "world_fact" && (fact.semanticKind === "day_started" || fact.payload.kind === "day_started"))
    return true;
  return fact.kind === "lifecycle" && (fact.payload.kind === "day_started" || fact.payload.state === "day_started");
}

function batchActorDisposition(batch: DeliveredBatchView): unknown {
  for (const fact of batch.facts) {
    if (fact.kind === "snapshot") return fact.payload.actorDispositionKind;
  }
  return undefined;
}

function humanFactText(payload: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const key of ["notice", "text", "title", "content", "message", "speaker"] as const) {
    if (typeof payload[key] === "string") parts.push(payload[key]);
  }
  if (Array.isArray(payload.pages)) {
    for (const page of payload.pages) {
      if (typeof page === "string") parts.push(page);
    }
  }
  return parts.join("\n");
}

function batchAddressesCropLoss(batch: DeliveredBatchView, retained: WorldFact): boolean {
  const hasCrowLoss = typeof retained.payload.lostToCrow === "number" && retained.payload.lostToCrow > 0;
  for (const input of batch.inputs) {
    if (CROP_LOSS_MENTION_PATTERN.test(input.text)) return true;
  }
  for (const fact of batch.facts) {
    if (fact === retained) continue;
    if (fact.kind === "snapshot" || fact.kind === "lifecycle") continue;
    const actionId = typeof fact.payload.actionId === "string" ? fact.payload.actionId : "";
    if (
      actionId !== "" &&
      (CROP_INVESTIGATION_ACTION_PATTERN.test(actionId) || (!hasCrowLoss && CROP_REPLANT_ACTION_PATTERN.test(actionId)))
    )
      return true;
    if (fact.kind === "execution_receipt" || fact.kind === "semantic_event") continue;
    if (fact.kind === "world_fact" && fact.semanticKind === "crop_field_ledger") continue;
    const text = humanFactText(fact.payload);
    if (text !== "" && CROP_LOSS_MENTION_PATTERN.test(text)) return true;
  }
  return false;
}

export function retainCropLossOnSnapshot(
  retained: RetainedCropLossState | undefined,
  snapshotPayload: Readonly<Record<string, unknown>>,
): RetainedCropLossState | undefined {
  if (retained === undefined) return undefined;
  const key = snapshotDayKey(snapshotPayload);
  if (key === undefined) return retained;
  if (retained.dayKey === undefined) {
    const absolute = snapshotAbsoluteDay(snapshotPayload);
    if (absolute !== undefined && retained.ledgerDay !== undefined && absolute > retained.ledgerDay + 1) {
      return undefined;
    }
    return Object.freeze({ fact: retained.fact, dayKey: key, ledgerDay: retained.ledgerDay });
  }
  return key === retained.dayKey ? retained : undefined;
}

export function retainCropLossOnFact(
  retained: RetainedCropLossState | undefined,
  fact: WorldFact,
  lastSnapshot: Readonly<{ payload: Readonly<Record<string, unknown>> }> | undefined,
): RetainedCropLossState | undefined {
  if (isDayStartedFact(fact)) return undefined;
  if (fact.kind !== "world_fact" || fact.semanticKind !== "crop_field_ledger") return retained;
  const lost = fact.payload.lost;
  const unmeasured = fact.payload.unmeasured !== undefined;
  if (!(unmeasured || (typeof lost === "number" && lost > 0))) return retained;
  return Object.freeze({
    fact,
    dayKey: snapshotDayKey(lastSnapshot?.payload),
    ledgerDay: typeof fact.payload.day === "number" ? fact.payload.day : undefined,
  });
}

export function resolveCropLossAfterDelivery(
  retained: RetainedCropLossState | undefined,
  batch: DeliveredBatchView,
): RetainedCropLossState | undefined {
  if (retained === undefined) return undefined;
  if (batchActorDisposition(batch) === "event") return retained;
  return batchAddressesCropLoss(batch, retained.fact) ? undefined : retained;
}

export function hasPendingTimeMilestone(worldFacts: Iterable<WorldFact>, retryFacts?: readonly WorldFact[]): boolean {
  for (const fact of worldFacts) if (fact.kind === "world_fact" && fact.semanticKind === "time_milestone") return true;
  return retryFacts?.some((fact) => fact.kind === "world_fact" && fact.semanticKind === "time_milestone") ?? false;
}
