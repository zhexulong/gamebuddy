// red-proof: fixture  a two-stack machine_load variant shrinks to one stack while the Mod rejects -> `machine_load_unsupported_input` (tools/eval/stardew/headless-variant-radar.test.mjs)
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runHeadlessScenario } from "./headless-action-runner.mjs";
import { validateScenario } from "./headless-scenario-contract.mjs";
import {
  generateDeterministicVariants,
  harvestContractDivergences,
  shrinkDivergenceScenario,
  summarizeSemanticDiscoveryReport,
} from "./headless-variant-radar.mjs";
import { BLIND_EVAL_HEADLESS_RADAR } from "./host-tool-blind-eval.mjs";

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

test("Stage D variants derive bounds, tool claims and consume effects from the published action surface", () => {
  const source = JSON.parse(
    readFileSync(
      new URL(
        "../../../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const till = source.actions.find((action) => action.actionId === "till_soil");
  till.argumentSchema.charge.maximum = 3;
  const dir = mkdtempSync(join(tmpdir(), "radar-surface-"));
  try {
    const surfacePath = join(dir, "action-surface.json");
    writeFileSync(surfacePath, JSON.stringify(source));
    const variants = generateDeterministicVariants({ seed: 20261217, surfacePath });
    const schemaMax = variants.find((scenario) => scenario.scenarioId === "radar_till_soil_charge_schema_max");
    assert.ok(schemaMax);
    assert.match(schemaMax.actionSteps[0].script, /charge: 3 \}/u);
    assert.equal(schemaMax.expectedInvariants[0].reasonCode, "charge_exceeds_tool_upgrade:3:0");
    const toolAblation = variants.find((scenario) => scenario.scenarioId === "radar_till_soil_tool_ablation");
    assert.equal(toolAblation.expectedInvariants[0].reasonCode, "tool_not_owned:hoe");
    const missingInput = variants.find((scenario) => scenario.scenarioId === "radar_machine_load_missing_input");
    assert.equal(missingInput.expectedInvariants[0].reasonCode, "machine_load_input_not_owned_in_pack");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "Stage D failing shrinking replays each accepted reduction through the real worker",
  { timeout: 120_000 },
  async () => {
    const variants = generateDeterministicVariants({ seed: 20261217 });
    const twoStacks = variants.find((scenario) => scenario.scenarioId === "radar_machine_load_same_item_two_stacks");
    assert.ok(twoStacks);
    assert.equal(twoStacks.arrangeOverrides.packItems.length, 2);
    const shrunk = await shrinkDivergenceScenario({
      scenario: twoStacks,
      expectedReasonCode: "machine_load_unsupported_input",
    });
    assert.equal(shrunk.minimized, true);
    assert.ok(shrunk.attempts > 0);
    assert.equal(shrunk.scenario.arrangeOverrides.packItems.length, 1, "the duplicate stack removed by shrinking");
    assert.equal(
      shrunk.scenario.arrangeOverrides.packTools,
      undefined,
      "empty packTools override is not needed for the refusal",
    );
    assert.equal(shrunk.scenario.expectedInvariants[0].reasonCode, "machine_load_unsupported_input");
    const replay = await runHeadlessScenario({ scenario: shrunk.scenario, maxFrames: 60 });
    assert.equal(replay.receipts[0].receipt.reasonCode, "machine_load_unsupported_input");
    assert.equal(replay.receipts[0].receipt.state, "rejected");
  },
);

test("Stage D radar population is registered with the single blind-eval host", () => {
  assert.equal(BLIND_EVAL_HEADLESS_RADAR.scenarios, generateDeterministicVariants);
  assert.equal(BLIND_EVAL_HEADLESS_RADAR.harvest, harvestContractDivergences);
  assert.equal(BLIND_EVAL_HEADLESS_RADAR.shrink, shrinkDivergenceScenario);
  assert.equal(BLIND_EVAL_HEADLESS_RADAR.summarizeSemanticDiscovery, summarizeSemanticDiscoveryReport);
});
