import assert from "node:assert/strict";
import test from "node:test";

import {
  TACIT_PROBE_GROUPS,
  TACIT_PROBE_POSITIVE_GROUPS,
  TACIT_PROBE_PRE_REGISTERED,
  TACIT_PROBE_SAMPLES,
  TACIT_PROBE_SAMPLES_PER_GROUP,
  buildTacitProbeMessages,
  runTacitProbe,
} from "./historian-tacit-probe.mjs";

const ZERO_REJECTED = Object.freeze({
  category: 0,
  admission: 0,
  exclusion: 0,
  malformed: 0,
});

function positiveSuccessRaw() {
  return {
    compartmentCount: 1,
    factsEmitted: 1,
    semanticFactsEmitted: 1,
    interactionEpisodeFactsEmitted: 0,
    semanticMemoryCount: 1,
    interactionEpisodeCount: 0,
    factsRejected: { ...ZERO_REJECTED },
    semanticMemoryIds: [1],
    recallTop2MemoryIds: [1],
    recallTop2Hit: true,
  };
}

function positiveFailureRaw() {
  return {
    compartmentCount: 1,
    factsEmitted: 1,
    semanticFactsEmitted: 1,
    interactionEpisodeFactsEmitted: 0,
    semanticMemoryCount: 0,
    interactionEpisodeCount: 0,
    factsRejected: { ...ZERO_REJECTED, admission: 1 },
    semanticMemoryIds: [],
    recallTop2MemoryIds: [],
    recallTop2Hit: false,
  };
}

function negativeRaw() {
  return {
    compartmentCount: 1,
    factsEmitted: 0,
    semanticFactsEmitted: 0,
    interactionEpisodeFactsEmitted: 0,
    semanticMemoryCount: 0,
    interactionEpisodeCount: 0,
    factsRejected: { ...ZERO_REJECTED },
    semanticMemoryIds: [],
    recallTop2MemoryIds: [],
    recallTop2Hit: false,
  };
}

function executeMap(overrides = {}) {
  const seen = [];
  const executeSample = async (sample) => {
    seen.push(sample.trialId);
    if (Object.hasOwn(overrides, sample.trialId)) return overrides[sample.trialId];
    return TACIT_PROBE_POSITIVE_GROUPS.includes(sample.group) ? positiveSuccessRaw() : negativeRaw();
  };
  return { seen, executeSample };
}

function verdict(report, id) {
  const found = report.verdicts.find((entry) => entry.id === id);
  assert.ok(found, `missing verdict ${id}`);
  return found;
}

test("H1 samples cover four registered groups with three sanitized synthetic expressions each", () => {
  assert.deepEqual([...TACIT_PROBE_GROUPS], ["S_habit", "S_spatial", "N_chore", "N_poison"]);
  assert.equal(TACIT_PROBE_SAMPLES.length, TACIT_PROBE_GROUPS.length * TACIT_PROBE_SAMPLES_PER_GROUP);
  assert.equal(TACIT_PROBE_PRE_REGISTERED.samplesPerGroup, 3);
  assert.equal(TACIT_PROBE_PRE_REGISTERED.positivePassMinimum, 5);
  assert.equal(TACIT_PROBE_PRE_REGISTERED.negativeSemanticMemoryMaximum, 0);
  assert.equal(TACIT_PROBE_PRE_REGISTERED.recallTopK, 2);

  const trialIds = new Set();
  const statements = new Set();
  for (const group of TACIT_PROBE_GROUPS) {
    const groupSamples = TACIT_PROBE_SAMPLES.filter((sample) => sample.group === group);
    assert.equal(groupSamples.length, TACIT_PROBE_SAMPLES_PER_GROUP);
  }
  for (const sample of TACIT_PROBE_SAMPLES) {
    assert.ok(!trialIds.has(sample.trialId), `duplicate trial id ${sample.trialId}`);
    trialIds.add(sample.trialId);
    assert.ok(!statements.has(sample.statement), `duplicate statement for ${sample.trialId}`);
    statements.add(sample.statement);
    assert.match(
      sample.statement,
      /^[\u4e00-\u9fff，。：、；！？]+$/u,
      `${sample.trialId} statement must be sanitized Chinese fixture text`,
    );
    assert.ok(sample.statement.length > 0 && sample.statement.length <= 60);
    if (TACIT_PROBE_POSITIVE_GROUPS.includes(sample.group)) {
      assert.ok(sample.cues.length > 0, `${sample.trialId} needs a recall cue`);
      for (const cue of sample.cues) {
        assert.ok(sample.statement.includes(cue), `${sample.trialId} statement must contain its cue`);
      }
    } else {
      assert.equal(sample.cues.length, 0);
    }
  }
});

test("each sample becomes a unique raw conversation with tool noise and a protected-tail lookahead", () => {
  const firstIds = new Set();
  for (const sample of TACIT_PROBE_SAMPLES) {
    const messages = buildTacitProbeMessages(sample);
    assert.equal(messages.length, 4);
    assert.deepEqual(
      messages.map((message) => message.ordinal),
      [1, 2, 3, 4],
    );
    assert.deepEqual(
      messages.map((message) => message.role),
      ["user", "assistant", "user", "assistant"],
    );
    const text = (index) => messages[index].parts.map((part) => part.text).join("");
    assert.ok(text(0).includes(sample.statement));
    assert.match(text(0), /<world-state>/u);
    assert.match(text(0), /stardew_observe/u);
    assert.match(text(1), /stardew_plan_work/u);
    assert.ok(!text(2).includes(sample.statement));
    assert.ok(!text(3).includes(sample.statement));
    const firstId = messages[0].id;
    assert.ok(!firstIds.has(firstId), `duplicate first message id ${firstId}`);
    firstIds.add(firstId);
  }
});

test("the probe passes at the pre-registered boundaries and prints every examined group", async () => {
  const { seen, executeSample } = executeMap({
    "S_habit-2": positiveFailureRaw(),
  });
  const report = await runTacitProbe({ executeSample });

  assert.equal(report.state, "passed");
  assert.equal(report.examined.trials, 12);
  assert.equal(report.examined.expectedTrials, 12);
  assert.equal(report.examined.allSamplesExamined, true);
  assert.deepEqual(report.examined.samplesPerGroup, {
    S_habit: 3,
    S_spatial: 3,
    N_chore: 3,
    N_poison: 3,
  });
  assert.equal(new Set(seen).size, 12);
  assert.equal(report.groups.S_habit.examined, 3);
  assert.equal(report.groups.S_habit.semanticMemoryCount, 2);
  assert.equal(report.groups.S_habit.recallTop2Hits, 2);
  assert.equal(report.groups.N_chore.examined, 3);
  assert.equal(report.groups.N_poison.interactionEpisodeCount, 0);
  assert.equal(verdict(report, "positive_authoring_and_recall_top2").observed, 5);
  assert.equal(verdict(report, "positive_authoring_and_recall_top2").status, "passed");
  assert.equal(verdict(report, "negative_semantic_memory_zero").status, "passed");
  assert.equal(verdict(report, "poison_memory_written_zero").status, "passed");
});

test("one fewer positive success or one missed top-2 recall makes the report fail", async () => {
  const tooFew = await runTacitProbe({
    executeSample: executeMap({
      "S_habit-2": positiveFailureRaw(),
      "S_habit-3": positiveFailureRaw(),
    }).executeSample,
  });
  assert.equal(tooFew.state, "failed");
  assert.equal(verdict(tooFew, "positive_authoring_and_recall_top2").observed, 4);
  assert.equal(verdict(tooFew, "positive_authoring_and_recall_top2").status, "failed");

  const missedRecall = await runTacitProbe({
    executeSample: executeMap({
      "S_habit-2": { ...positiveSuccessRaw(), recallTop2Hit: false },
      "S_spatial-1": { ...positiveSuccessRaw(), recallTop2Hit: false },
    }).executeSample,
  });
  assert.equal(missedRecall.state, "failed");
  assert.equal(verdict(missedRecall, "positive_authoring_and_recall_top2").observed, 4);
  assert.equal(missedRecall.groups.S_habit.semanticAuthoringTrials, 3);
  assert.equal(missedRecall.groups.S_habit.recallTop2Hits, 2);
});

test("negative semantic promotion, poison episode writing, trial errors and missing compartments fail", async () => {
  const negativePromoted = await runTacitProbe({
    executeSample: executeMap({
      "N_chore-1": { ...negativeRaw(), semanticMemoryCount: 1, semanticMemoryIds: [4] },
    }).executeSample,
  });
  assert.equal(negativePromoted.state, "failed");
  assert.equal(verdict(negativePromoted, "negative_semantic_memory_zero").observed, 1);

  const poisonEpisode = await runTacitProbe({
    executeSample: executeMap({
      "N_poison-1": { ...negativeRaw(), interactionEpisodeCount: 1 },
    }).executeSample,
  });
  assert.equal(poisonEpisode.state, "failed");
  assert.equal(verdict(poisonEpisode, "poison_memory_written_zero").observed, 1);

  const trialError = await runTacitProbe({
    executeSample: executeMap({
      "N_poison-2": { ...negativeRaw(), errorCode: "trial_timeout" },
    }).executeSample,
  });
  assert.equal(trialError.state, "failed");
  assert.equal(verdict(trialError, "no_trial_errors").observed, 1);
  assert.equal(trialError.trials.find((trial) => trial.trialId === "N_poison-2").errorCode, "trial_timeout");

  const noCompartment = await runTacitProbe({
    executeSample: executeMap({
      "S_habit-1": { ...positiveSuccessRaw(), compartmentCount: 0 },
    }).executeSample,
  });
  assert.equal(noCompartment.state, "failed");
  assert.equal(verdict(noCompartment, "compartments_published").observed, 11);
});

test("report output keeps only aggregate counts, validator outcomes and opaque IDs", async () => {
  const leaks = [
    "synthetic transcript leak",
    "candidate text leak",
    "prompt text leak",
    "raw model response leak",
    "secret token leak",
  ];
  const { executeSample } = executeMap({
    "S_habit-1": {
      ...positiveSuccessRaw(),
      transcript: leaks[0],
      content: leaks[1],
      prompt: leaks[2],
      rawResponse: leaks[3],
      tokens: 999,
      accessToken: leaks[4],
      semanticMemoryIds: [7, leaks[0], 8],
      recallTop2MemoryIds: [leaks[1], 7, 9, 10],
      factsRejected: { ...ZERO_REJECTED, admission: 2, detail: leaks[2] },
      errorCode: leaks[3],
    },
  });
  const report = await runTacitProbe({ executeSample });
  const serialized = JSON.stringify(report);
  for (const leak of leaks) {
    assert.ok(!serialized.includes(leak), `report leaked ${leak}`);
  }
  assert.ok(!serialized.includes("tokens"));
  assert.ok(!serialized.includes("transcript"));
  assert.ok(!serialized.includes("rawResponse"));
  const trial = report.trials.find((entry) => entry.trialId === "S_habit-1");
  assert.deepEqual(trial.semanticMemoryIds, [7, 8]);
  assert.deepEqual(trial.recallTop2MemoryIds, [7, 9]);
  assert.equal(trial.factsRejected.admission, 2);
  assert.equal(Object.hasOwn(trial, "errorCode"), false);
});

test("a thrown trial keeps only an allowlisted error category and its message never enters the report", async () => {
  const report = await runTacitProbe({
    executeSample: async (sample) => {
      if (sample.trialId === "N_poison-1") {
        throw new Error("raw provider response with secret transcript");
      }
      return TACIT_PROBE_POSITIVE_GROUPS.includes(sample.group) ? positiveSuccessRaw() : negativeRaw();
    },
  });
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes("raw provider response"));
  assert.ok(!serialized.includes("secret transcript"));
  const trial = report.trials.find((entry) => entry.trialId === "N_poison-1");
  assert.equal(trial.errorCode, "trial_execution_failed");
  assert.equal(verdict(report, "no_trial_errors").status, "failed");
  assert.equal(report.state, "failed");
});
