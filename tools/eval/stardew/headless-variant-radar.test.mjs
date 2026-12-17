import assert from "node:assert/strict";
import test from "node:test";

import { validateScenario } from "./headless-scenario-contract.mjs";
import { runHeadlessScenario } from "./headless-action-runner.mjs";
import {
  generateDeterministicVariants,
  harvestContractDivergences,
  summarizeSemanticDiscoveryReport,
} from "./headless-variant-radar.mjs";

test(
  "Stage D deterministic generator emits validated minimal Scenario JSON and stable contract-divergence harvest",
  { timeout: 240_000 },
  async () => {
    const first = generateDeterministicVariants({ seed: 20261217 });
    const second = generateDeterministicVariants({ seed: 20261217 });
    assert.deepEqual(first, second);
    assert.ok(first.length >= 4);
    for (const scenario of first) assert.deepEqual(validateScenario(scenario), { ok: true, errors: [] });

    const harvestA = await harvestContractDivergences({ seed: 20261217, runs: 2 });
    const harvestB = await harvestContractDivergences({ seed: 20261217, runs: 1 });
    assert.ok(harvestA.examined >= 4);
    assert.ok(harvestA.harvested.length >= 3, `harvested ${String(harvestA.harvested.length)} contract divergences`);
    const reasonCodes = harvestA.harvested.map((entry) => entry.divergence.receiptReasonCode).sort();
    assert.ok(reasonCodes.includes("machine_load_unsupported_input"));
    assert.ok(reasonCodes.includes("soil_not_diggable:not_map_diggable"));
    assert.deepEqual(
      harvestB.harvested.map((entry) => entry.divergence.receiptReasonCode).sort(),
      reasonCodes,
      "the same seed harvests the same divergence set",
    );
    for (const entry of harvestA.harvested) {
      assert.equal(entry.divergence.hostCompileStatus, "compiled");
      assert.equal(entry.divergence.receiptState, "rejected");
      assert.equal(entry.divergence.verdictRefusal, "receipt_not_succeeded:rejected");
      assert.equal(entry.divergence.receiptState, "rejected");
      assert.deepEqual(validateScenario(entry.scenario), { ok: true, errors: [] });
      const replay = await runHeadlessScenario({ scenario: entry.scenario, maxFrames: 60 });
      assert.equal(replay.receipts[0].receipt.reasonCode, entry.divergence.receiptReasonCode);
    }
  },
);

test("Stage D semantic discovery report stays non-blocking and ranks Discovery Tax from paired rounds", () => {
  const report = summarizeSemanticDiscoveryReport({
    rounds: [[], []],
    topK: 3,
  });
  assert.equal(report.nonBlocking, true);
  assert.equal(report.measured, true);
  assert.equal(report.discoveryTax.rounds, 2);
  assert.ok(Array.isArray(report.topReasonCodes));
  assert.match(report.note, /non-blocking/u);
  const empty = summarizeSemanticDiscoveryReport({ rounds: [] });
  assert.equal(empty.nonBlocking, true);
  assert.equal(empty.measured, false);
});
