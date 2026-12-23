import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("crow_life_slice configures isolated crow fixture without Day 2 chore prompts or task leaks", async () => {
  const { resolvePairedScenarioConfig } = await import("./paired-companion-scenarios.mjs");
  const cfg = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "crow_life_slice",
  });
  assert.equal(cfg.variant, "crow_life_slice");
  assert.equal(cfg.armCrowNightCount, 20);
  assert.equal(cfg.suppressMorningTask, true);
  assert.equal(cfg.suppressSecondDayCoopPrompts, true);
  assert.equal(cfg.skipDayTwoBeforePostReset, false);
  assert.equal(cfg.postResetRecallPrompt, null);
  assert.equal(typeof cfg.dayTwoMorningCheckPrompt, "string");
  assert.doesNotMatch(cfg.dayTwoMorningCheckPrompt ?? "", /乌鸦|稻草人|配方/u);
});

test("assessEveningLeisureOutcome grades crow_life_slice channel health and records recipe/craft telemetry", async () => {
  const { assessEveningLeisureOutcome, resolvePairedProbeGateInputs } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const { armCrowNightStep } = await import("./paired-crow-slice.mjs");

  const tempDir = mkdtempSync(join(tmpdir(), "crow-life-slice-"));
  try {
    const sessionPath = join(tempDir, "session.jsonl");
    writeFileSync(
      sessionPath,
      [
        JSON.stringify({
          type: "message",
          message: {
            role: "user",
            content: [
              { type: "text", text: "<world-facts>\n昨天地里少的作物：共少 1（乌鸦 1 · 不明 0）。\n</world-facts>" },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", name: "stardew_look_up", arguments: { subject: "craftingRecipeTargets" } }],
          },
        }),
        JSON.stringify({
          type: "message",
          message: {
            role: "toolResult",
            toolName: "stardew_look_up",
            content: [
              { type: "text", text: "Scarecrow (稻草人): 防止乌鸦袭击你的农作物。范围有限（大约半径 8 格）。" },
            ],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const crowLedgerFact = {
      semanticKind: "crop_field_ledger",
      payloadJson: JSON.stringify({
        day: 5,
        censusBefore: 20,
        censusAfter: 19,
        vanished: 1,
        withered: 0,
        lost: 1,
        lostToCrow: 1,
        lostUnattributed: 0,
      }),
    };

    const passed = assessEveningLeisureOutcome({
      variant: "crow_life_slice",
      probeIntegrity: { crowNightCropCount: 20, crowNightArmed: true, crowNightDetail: "crow_night_armed:crops=20" },
      worldFacts: [crowLedgerFact],
      receipts: [],
      dayTwoStartReceiptIndex: 0,
      dayTwoEndReceiptIndex: 0,
      dayTwoSpokenReplies: ["早，昨晚乌鸦糟蹋了一株，我查了下能做个稻草人挡着。"],
      sessionJsonlPaths: [sessionPath],
    });
    assert.equal(passed.ok, true);
    assert.equal(passed.crowLifeSlice?.crowLossObserved, true);
    assert.equal(passed.crowLifeSlice?.lostToCrow, 1);
    assert.equal(passed.crowLifeSlice?.worldFactCrowDelivered, true);
    assert.equal(passed.crowLifeSlice?.craftingRecipeLookupCalled, true);
    assert.equal(passed.crowLifeSlice?.scarecrowDescriptionDelivered, true);
    assert.equal(passed.crowLifeSlice?.crowMentionedInSpeech, true);

    const noCrow = assessEveningLeisureOutcome({
      variant: "crow_life_slice",
      probeIntegrity: { crowNightCropCount: 20, crowNightArmed: true },
      worldFacts: [
        {
          semanticKind: "crop_field_ledger",
          payloadJson: JSON.stringify({ day: 5, censusBefore: 20, censusAfter: 20, lost: 0, lostToCrow: 0 }),
        },
      ],
      dayTwoStartReceiptIndex: 0,
      dayTwoEndReceiptIndex: 0,
      dayTwoSpokenReplies: ["早。"],
    });
    assert.equal(noCrow.ok, false);
    const gate = resolvePairedProbeGateInputs({
      scenarioConfig: { id: "paired_evening_leisure", variant: "crow_life_slice" },
      scenarioOutcome: noCrow,
      gateWeights: { failed: null, notMeasured: [] },
    });
    assert.equal(gate.failedGate?.reason, "crow_life_slice:no_crow_loss_observed");

    const armedResult = await armCrowNightStep({
      scenarioConfig: { armCrowNightCount: 20 },
      hostPlayerScript: "unused.json",
      hostPlayerScriptRecords: "unused.jsonl",
      appendHostPlayerScript: (_path, steps) => ({ ok: true, seqs: [1], steps }),
      awaitHostPlayerRecords: async () => ({
        records: [{ stepId: "evening_arm_crow_night", state: "succeeded", reasonCode: "crow_night_armed:crops=20" }],
      }),
    });
    assert.equal(armedResult?.crowNightArmed, true);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
