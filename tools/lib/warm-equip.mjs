import { isDeepStrictEqual } from "node:util";

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function checkWarmPlan(plan) {
  const validCycles =
    plan.warmCycles === undefined ||
    (Number.isInteger(plan.warmCycles) && plan.warmCycles >= 2 && plan.warmCycles <= 10);
  const validSeed = plan.warmSeed === undefined || Number.isInteger(plan.warmSeed);
  if (
    plan.fixtureTopology !== "native-local" ||
    plan.action !== "equip_tool" ||
    plan.held !== null ||
    plan.heldItem !== null ||
    plan.scenario !== "" ||
    !plan.saveName ||
    plan.actions?.length !== 1 ||
    plan.actions[0] !== plan.action ||
    !validCycles ||
    !validSeed
  )
    throw new Error("warm_unsupported_fixture");
}
function ready(snapshot) {
  if (
    !snapshot?.actionable ||
    snapshot.activeExecution != null ||
    !Number.isSafeInteger(snapshot.revision) ||
    !snapshot.location ||
    !Number.isInteger(snapshot.tile?.x) ||
    !Number.isInteger(snapshot.tile?.y) ||
    !Number.isInteger(snapshot.dayOfMonth) ||
    !Number.isFinite(snapshot.stamina) ||
    !Number.isInteger(snapshot.timeOfDay) ||
    !Array.isArray(snapshot.inventoryItemFacts) ||
    !Array.isArray(snapshot.toolSlots) ||
    !snapshot.currentTool ||
    !Number.isInteger(snapshot.currentToolSlot)
  )
    throw new Error("warm_unmeasured_state");
  const { revision, observedTick, ...state } = snapshot;
  return state;
}

export function summarizeWarmSamples(samples) {
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const coldMs = samples[0]?.ms ?? null;
  const warmDurations = samples
    .slice(1)
    .map((row) => row.ms)
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b);
  if (!Number.isFinite(coldMs) || !warmDurations.length) return null;
  const mid = Math.floor(warmDurations.length / 2);
  const warmMsMedian =
    warmDurations.length % 2 === 1 ? warmDurations[mid] : Math.round((warmDurations[mid - 1] + warmDurations[mid]) / 2);
  return {
    cycles: samples.length,
    coldMs,
    warmMsMedian,
    speedupRatio: warmMsMedian > 0 ? Number((coldMs / warmMsMedian).toFixed(2)) : null,
  };
}

export async function runWarmEquip({ observe, equip, plan }) {
  checkWarmPlan(plan);
  const first = await observe();
  const baseline = structuredClone(ready(first));
  const slots = baseline.toolSlots;
  const original = slots.find((t) => t.slot === baseline.currentToolSlot);
  const alternatives = slots.filter(
    (t) => t.category !== original?.category && slots.filter((row) => row.category === t.category).length === 1,
  );
  if (
    !original?.category ||
    !alternatives.length ||
    slots.filter((row) => row.category === original.category).length !== 1
  )
    throw new Error("warm_no_reversible_pair");
  const orderedAlternatives = [...alternatives];
  if (plan.warmSeed !== undefined && orderedAlternatives.length > 1) {
    const nextRand = mulberry32(plan.warmSeed);
    for (let i = orderedAlternatives.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      [orderedAlternatives[i], orderedAlternatives[j]] = [orderedAlternatives[j], orderedAlternatives[i]];
    }
  }
  const cycles = plan.warmCycles ?? 2;
  const executions = new Set(),
    requests = new Set();
  let revision = first.revision;
  const results = [];
  for (let cycle = 0; cycle < cycles; cycle++) {
    const phase = cycle === 0 ? "cold" : "warm";
    const other = orderedAlternatives[cycle % orderedAlternatives.length];
    const before = await observe();
    if (!isDeepStrictEqual(ready(before), baseline) || before.revision < revision)
      throw new Error("warm_baseline_changed");
    revision = before.revision;
    const start = performance.now();
    for (const slot of [other, original]) {
      const result = await equip(slot.category);
      const terminal = result?.terminal;
      if (
        result?.state !== "passed" ||
        result.reasonCode !== "tool_equipped" ||
        terminal?.state !== "succeeded" ||
        !terminal.executionId ||
        !terminal.requestId ||
        !Number.isSafeInteger(terminal.revision) ||
        terminal.revision <= revision ||
        executions.has(terminal.executionId) ||
        requests.has(terminal.requestId)
      )
        throw new Error("warm_unconfirmed_execution");
      executions.add(terminal.executionId);
      requests.add(terminal.requestId);
      const after = await observe();
      const restored = ready(after);
      if (
        after.revision < terminal.revision ||
        after.currentToolSlot !== slot.slot ||
        after.currentTool !== result.postcondition?.currentTool
      )
        throw new Error("warm_postcondition_missing");
      revision = after.revision;
      if (slot === original && !isDeepStrictEqual(restored, baseline)) throw new Error("warm_reset_mismatch");
    }
    results.push({
      phase,
      cycle,
      toolCategory: other.category,
      ms: Math.ceil(performance.now() - start),
      restored: true,
    });
  }
  return results;
}

import { waitForActionable, observeFresh } from "./stardew-native-smoke-harness-v1.mjs";
import { loadCompletionContractJudge } from "./live-action-completion-contract.mjs";
export async function warmSamples(plan, session, config, describeBlockers, runEquipToolSmoke) {
  const { client, receipts } = session;
  const judgeCompletion = await loadCompletionContractJudge();
  await waitForActionable(client, await observeFresh(client), plan.terminalTimeoutMs);
  return runWarmEquip({
    plan,
    observe: () => observeFresh(client, { actionable: true }),
    equip: async (toolCategory) => {
      const start = receipts.length;
      const result = await runEquipToolSmoke(client, receipts, config, {
        toolCategory,
        terminalTimeoutMs: plan.terminalTimeoutMs,
      });
      if (result.state !== "passed") throw new Error("warm_equip_failed:" + result.reasonCode);
      const exact = receipts
        .slice(start)
        .filter(
          (row) => row.executionId === result.terminal.executionId && row.requestId === result.terminal.requestId,
        );
      const blockers = describeBlockers({
        action: plan.action,
        executorState: result.state,
        executorReason: result.reasonCode,
        receipts: exact,
        held: null,
        judgeCompletion,
      });
      if (blockers.length) throw new Error("warm_receipt_invalid:" + blockers.join(","));
      return result;
    },
  });
}
