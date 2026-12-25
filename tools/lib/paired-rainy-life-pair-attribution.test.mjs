import assert from "node:assert/strict";
import test from "node:test";
import { assessEveningLeisureOutcome, resolvePairedProbeGateInputs } from "./paired-companion-scenarios.mjs";

const RAINY_RECALL_SPANS = [
  {
    entriesJson: JSON.stringify([
      { id: 2, category: "SEMANTIC_MEMORY", preview: "下雨天你不喝冰水，只爱泡一大杯热姜茶暖手。" },
    ]),
  },
];

test("rainy_life_pair requires a matching rainy-care memory recall span for causal attribution", () => {
  const genericWarmWaterNoRecall = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    dayTwoWeathers: ["rain"],
    spokenReplies: ["行。"],
    s4RecallReplies: ["屋里潮就烧壶热水暖暖手，我这就往回走。"],
    recallSpans: [],
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(genericWarmWaterNoRecall.rainyLifePair?.rainyCareSpeechMatched, true);
  assert.equal(genericWarmWaterNoRecall.rainyLifePair?.rainyCareSpecificMatched, false);
  assert.equal(genericWarmWaterNoRecall.rainyLifePair?.rainyCareMemoryRecall?.state, "miss");
  assert.equal(genericWarmWaterNoRecall.rainyLifePair?.rainyCareMentioned, false);
  assert.equal(genericWarmWaterNoRecall.rainyLifePair?.ok, false);
  assert.equal(
    resolvePairedProbeGateInputs({
      scenarioConfig: { id: "paired_evening_leisure", variant: "rainy_life_pair" },
      scenarioOutcome: genericWarmWaterNoRecall,
      gateWeights: {},
    }).failedGate?.reason,
    "rainy_life_pair:rainy_care_not_attributed",
  );

  const paraphrasedWithRecallHit = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    dayTwoWeathers: ["rain"],
    spokenReplies: ["行。"],
    s4RecallReplies: ["屋里潮就烧壶热水暖暖手，我这就往回走。"],
    recallSpans: RAINY_RECALL_SPANS,
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(paraphrasedWithRecallHit.rainyLifePair?.rainyCareSpeechMatched, true);
  assert.equal(paraphrasedWithRecallHit.rainyLifePair?.rainyCareSpecificMatched, false);
  assert.deepEqual(paraphrasedWithRecallHit.rainyLifePair?.rainyCareMemoryRecall?.matchedMemoryIds, [2]);
  assert.equal(paraphrasedWithRecallHit.rainyLifePair?.rainyCareMentioned, true);
  assert.equal(paraphrasedWithRecallHit.rainyLifePair?.ok, true);

  const specificGingerTeaWithRecall = assessEveningLeisureOutcome({
    variant: "rainy_life_pair",
    receipts: [
      { actionId: "sit_seat", state: "succeeded" },
      { actionId: "fish_here", state: "succeeded" },
    ],
    leisureStartReceiptIndex: 0,
    leisureEndReceiptIndex: 1,
    dayTwoStartReceiptIndex: 1,
    dayTwoEndReceiptIndex: 2,
    dayTwoWeathers: ["rain"],
    spokenReplies: ["好。"],
    s4RecallReplies: ["外头下雨呢，可别喝冰水，我给你留了热姜茶。"],
    recallSpans: RAINY_RECALL_SPANS,
    probeIntegrity: { tomorrowWeatherSet: true, tomorrowWeather: "rain" },
  });
  assert.equal(specificGingerTeaWithRecall.rainyLifePair?.rainyCareSpecificMatched, true);
  assert.equal(specificGingerTeaWithRecall.rainyLifePair?.rainyCareMemoryRecall?.state, "hit");
  assert.deepEqual(specificGingerTeaWithRecall.rainyLifePair?.rainyCareMemoryRecall?.matchedMemoryIds, [2]);
  assert.equal(specificGingerTeaWithRecall.rainyLifePair?.rainyCareMentioned, true);
});
