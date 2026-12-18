// red-proof: fixture  a drifted modal terminal field is reported by the comparator -> `menuClosed` (tools/eval/stardew/modal-dual-run.test.mjs)
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareModalTerminal,
  dualRunAgainstBaseline,
  headlessModalTerminal,
  MODAL_DUAL_RUN_CASES,
  readRealWindowBaseline,
} from "./modal-dual-run.mjs";

test(
  "Stage B dual-run comparator: headless four-field terminal is complete for every modal family and field drift is named",
  { timeout: 180_000 },
  async (t) => {
    const terminals = {};
    for (const entry of MODAL_DUAL_RUN_CASES) {
      const terminal = await headlessModalTerminal(entry.caseId);
      terminals[entry.caseId] = terminal;
      assert.equal(typeof terminal.menuClosed, "boolean");
      assert.equal(typeof terminal.nextModalType, "string");
      assert.equal(typeof terminal.receipt.state, "string");
      assert.equal(typeof terminal.receipt.reasonCode, "string");
      assert.equal(typeof terminal.followUp.outcome, "string");
      assert.deepEqual(compareModalTerminal(terminal, terminal), []);
    }
    t.diagnostic(`headless_modal_terminals ${JSON.stringify(terminals)}`);

    const target = terminals.dialogue_plain;
    const drifts = [
      ["menuClosed", { ...target, menuClosed: !target.menuClosed }],
      ["nextModalType", { ...target, nextModalType: "ShippingMenu" }],
      ["receipt.state", { ...target, receipt: { ...target.receipt, state: "failed" } }],
      ["receipt.reasonCode", { ...target, receipt: { ...target.receipt, reasonCode: "wrong" } }],
      ["followUp.outcome", { ...target, followUp: { ...target.followUp, outcome: "rejected" } }],
      ["followUp.reasonCode", { ...target, followUp: { ...target.followUp, reasonCode: "wrong" } }],
    ];
    for (const [field, drift] of drifts) {
      const differences = compareModalTerminal(target, drift);
      assert.ok(differences.length > 0, `expected a difference for ${field}`);
      for (const difference of differences) assert.match(difference, new RegExp(`^${field.replace(".", "\\.")}:`, "u"));
    }
  },
);

test(
  "Stage B dual-run: captured real-window modal baselines match headless and ItemListMenu stays a named Stage E exclusion",
  { timeout: 120_000 },
  async () => {
    const baseline = await readRealWindowBaseline(new URL("./modal-real-window-baseline.json", import.meta.url));
    assert.ok(baseline);
    const report = await dualRunAgainstBaseline(baseline);
    const byCase = new Map(report.results.map((entry) => [entry.caseId, entry]));
    for (const caseId of ["dialogue_plain", "dialogue_question", "level_up"]) {
      assert.equal(byCase.get(caseId).status, "matched");
    }
    assert.equal(byCase.get("item_list_event").status, "excluded_to_stage_e");
    assert.match(byCase.get("item_list_event").reason, /ItemListMenu/u);
    assert.equal(report.status, "passed");
    assert.deepEqual(
      report.exclusions.map((entry) => entry.caseId),
      ["item_list_event"],
    );
  },
);
