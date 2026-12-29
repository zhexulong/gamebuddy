import { loadHostTestModule } from "./host-test-module.mjs";
import { evidenceDetail } from "./level-up-evidence.mjs";

const MAX_EVIDENCE_CHARS = 1_024;

/**
 * Loads Host's compiled `judgeStardewCompletionEvidence` (`host/dist-test/extensions/stardew/stardew-completion-contracts.js`) through
 * `loadHostTestModule` (which enforces artifact freshness against `host/src`).
 */
export async function loadCompletionContractJudge({ loadModule = loadHostTestModule } = {}) {
  const mod = await loadModule("stardew-completion-contracts.js");
  if (typeof mod?.judgeStardewCompletionEvidence !== "function") {
    throw new Error("completion_contract_judge_unavailable");
  }
  return mod.judgeStardewCompletionEvidence;
}

/**
 * Validates a `succeeded` action receipt against Host's completion contract so `tools/live-action.mjs` never reports
 * `passed` for a receipt that Host (`stardew-completion-contracts.ts`) would reject as
 * `succeeded_receipt_without_its_own_postcondition`.
 */
export function completionContractBlocker({ action, receipt, judgeCompletion }) {
  if (receipt === null || receipt === undefined || receipt.state !== "succeeded") return null;
  if (typeof judgeCompletion !== "function") return null;
  const verdict = judgeCompletion(action, {
    actionId: action,
    state: "succeeded",
    reasonCode: typeof receipt.reasonCode === "string" ? receipt.reasonCode : "",
    evidence: { detail: evidenceDetail(receipt.evidence) ?? "" },
  });
  if (verdict?.accepted === true) return null;
  return `succeeded_receipt_without_its_own_postcondition:${verdict?.refusal ?? "unknown"}`;
}

export function bound(text, limit) {
  if (typeof text !== "string") return null;
  return text.length <= limit ? text : `${text.slice(0, safeSliceEnd(text, limit))}…`;
}

function safeSliceEnd(text, end) {
  if (end <= 0) return 0;
  if (end >= text.length) return text.length;
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

export function summarizeReceipt(receipt, parseReceiptFields) {
  if (receipt === null) return null;
  const fields = parseReceiptFields(evidenceDetail(receipt.evidence));
  return {
    actionId: receipt.actionId,
    state: receipt.state,
    reasonCode: receipt.reasonCode,
    revision: receipt.revision,
    evidence: bound(evidenceDetail(receipt.evidence), MAX_EVIDENCE_CHARS),
    target: fields?.get("target") ?? fields?.get("target_id") ?? null,
    tile: fields?.get("tile") ?? null,
  };
}

export function chosenTile(chosen) {
  return Number.isInteger(chosen?.x) && Number.isInteger(chosen?.y) ? `${chosen.x},${chosen.y}` : null;
}

export function tileOf(snapshot) {
  return Number.isInteger(snapshot?.tile?.x) && Number.isInteger(snapshot?.tile?.y)
    ? `${snapshot.tile.x},${snapshot.tile.y}`
    : null;
}

export function snapshotProjection(snapshot, targetField, { describeHeldState, targetRows }) {
  if (snapshot === null || snapshot === undefined) return null;
  return {
    revision: Number.isInteger(snapshot.revision) ? snapshot.revision : null,
    location: typeof snapshot.location === "string" ? snapshot.location : null,
    tile: tileOf(snapshot),
    actionable: snapshot.actionable === true,
    activeExecution:
      snapshot.activeExecution === null || snapshot.activeExecution === undefined
        ? null
        : { state: snapshot.activeExecution.state ?? null, reasonCode: snapshot.activeExecution.reasonCode ?? null },
    held: describeHeldState(snapshot),
    tools: Array.isArray(snapshot.toolSlots)
      ? snapshot.toolSlots.slice(0, 8).map((row) => ({ slot: row?.slot ?? null, label: row?.label ?? null }))
      : null,
    targets: targetField === null ? null : targetRows(snapshot, targetField),
  };
}

export function firstGroup(text, pattern) {
  return pattern.exec(text)?.[1] ?? null;
}

export function numberOrNull(value) {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/u.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isInteger(number) ? number : null;
}

export function describeCalendar(calendar) {
  if (calendar === null || typeof calendar !== "object") return "calendar=unreadable";
  const where =
    calendar.season === null
      ? "unknown season"
      : `${calendar.season} ${String(calendar.dayOfMonth)} Y${String(calendar.year)}`;
  return `calendar=${where} (dayOfMonth=${String(calendar.dayOfMonth)}, daysPlayed=${String(calendar.daysPlayed)})`;
}

export function describeRecovery(recovery) {
  return {
    state: recovery.transaction === null ? "clear" : "recoverable",
    fixtureRoot: recovery.fixtureRoot,
    modsPath: recovery.modsPath,
    releaseDir: recovery.releaseDir,
    backupName: recovery.transaction?.backupName ?? null,
    ownerId: recovery.transaction?.ownerId ?? null,
    workingSave: recovery.workingSave,
    bindingProblem: recovery.bindingProblem,
    note:
      recovery.transaction === null
        ? "no fixture transaction is live in this root"
        : "a dead run left this transaction behind; --recover releases it through the same restore the teardown uses",
  };
}

export function refusalNote(reasonCode) {
  if (reasonCode.startsWith("live_action_held_item_not_in_hand:"))
    return "not measured: the fixture declared this hand and the first snapshot does not show it in the selected slot, so no action ran. The Mod refuses a hand it cannot mint by name (`fixture_held_item_unknown`, `fixture_held_item_no_room`) — read its log for that code before looking anywhere else";
  if (reasonCode.startsWith("live_action_working_save_present:"))
    return "not measured: an earlier run left this working save behind, and the game would load that world instead of the fixture's. Nothing was mutated and no game was launched. Clear it with `node tools/live-action.mjs --recover` (which refuses while a game is running)";
  return undefined;
}

export function describeHeldState(snapshot) {
  return {
    tool: typeof snapshot?.currentTool === "string" && snapshot.currentTool.length > 0 ? snapshot.currentTool : null,
    slot: Number.isInteger(snapshot?.currentToolSlot) ? snapshot.currentToolSlot : null,
    item:
      typeof snapshot?.currentToolSlotItem === "string" && snapshot.currentToolSlotItem.length > 0
        ? snapshot.currentToolSlotItem
        : null,
  };
}
