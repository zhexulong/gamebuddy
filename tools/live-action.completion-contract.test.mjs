import assert from "node:assert/strict";
import test from "node:test";
import { loadCompletionContractJudge } from "./lib/live-action-completion-contract.mjs";
import { describeBlockers } from "./live-action.mjs";

test("live-action describeBlockers rejects a succeeded receipt that omits Host completion-contract keys (red-first for loop-1209-161905 cut_weeds)", async () => {
  const judgeCompletion = await loadCompletionContractJudge();

  // Exact cut_weeds settlement shape from loop-1209-161905 where selection facts were omitted from Succeeded settlement.
  const incompleteCutWeeds = {
    actionId: "cut_weeds",
    requestId: "req_1",
    state: "succeeded",
    reasonCode: "weeds_cut",
    evidence:
      "target=weed_79abedda41b6f5c9;type=weed;tool=scythe;qualified_item_id=(O)674;health_before=0;health_after=removed;swings=1;removed=true;stamina_before=254.7;stamina_after=254.7;stamina_delta=0;expected_stamina_cost=0",
  };
  const blockers = describeBlockers({
    action: "cut_weeds",
    executorState: "passed",
    executorReason: "weeds_cut",
    receipts: [incompleteCutWeeds],
    held: null,
    perturbation: null,
    ending: null,
    judgeCompletion,
  });
  assert.ok(
    blockers.some((entry) => entry.startsWith("succeeded_receipt_without_its_own_postcondition:")),
    `expected Host completion contract blocker, got ${JSON.stringify(blockers)}`,
  );

  // Complete settled receipt carrying tool_selected/slot/tool_before/slot_before/tool_restored passes cleanly.
  const completeCutWeeds = {
    ...incompleteCutWeeds,
    requestId: "req_2",
    evidence: `${incompleteCutWeeds.evidence};tool_selected=scythe;slot=2;tool_before=pickaxe;slot_before=0;tool_restored=pickaxe`,
  };
  assert.deepEqual(
    describeBlockers({
      action: "cut_weeds",
      executorState: "passed",
      executorReason: "weeds_cut",
      receipts: [completeCutWeeds],
      held: null,
      perturbation: null,
      ending: null,
      judgeCompletion,
    }),
    [],
  );
});
