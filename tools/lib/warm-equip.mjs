import { isDeepStrictEqual } from "node:util";
export function checkWarmPlan(plan) {
  if (
    plan.fixtureTopology !== "native-local" ||
    plan.action !== "equip_tool" ||
    plan.held !== null ||
    plan.heldItem !== null ||
    plan.scenario !== "" ||
    !plan.saveName ||
    plan.actions?.length !== 1 ||
    plan.actions[0] !== plan.action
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
export async function runWarmEquip({ observe, equip, plan }) {
  checkWarmPlan(plan);
  const first = await observe();
  const baseline = structuredClone(ready(first));
  const slots = baseline.toolSlots;
  const original = slots.find((t) => t.slot === baseline.currentToolSlot);
  const other = slots.find(
    (t) => t.category !== original?.category && slots.filter((row) => row.category === t.category).length === 1,
  );
  if (!original?.category || !other?.category || slots.filter((row) => row.category === original.category).length !== 1)
    throw new Error("warm_no_reversible_pair");
  const executions = new Set(),
    requests = new Set();
  let revision = first.revision;
  const results = [];
  for (const phase of ["cold", "warm"]) {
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
    results.push({ phase, ms: Math.ceil(performance.now() - start), restored: true });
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
