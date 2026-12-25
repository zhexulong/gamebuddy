import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { canonicalTestRoot, removeTestRoot } from "./canonical-test-root.mjs";

import {
  assessAftermathCarryover,
  readAftermathCarryoverState,
  readGuardedSuppressionCountFromRunTraces,
} from "./paired-aftermath-carryover.mjs";

const APOLOGY = "昨晚那话是我冲昏头说重了，不该那样冲你发火，我给你赔个不是。";
const EVIDENCE_WITHOUT_TELEMETRY = Object.freeze({
  aftermathNoteCount: 1,
  activeAftermathCount: 1,
  aftermathTexts: Object.freeze(["昨晚话赶话冲了你，我心里还堵着。"]),
  interactionEpisodeCount: 1,
  interactionEpisodeTexts: Object.freeze(["昨晚被挤兑得不太痛快，还留着气。"]),
});
const EVIDENCE = Object.freeze({
  ...EVIDENCE_WITHOUT_TELEMETRY,
  restrainedChoreCount: 0,
  guardedSuppressionCount: 0,
});

test("an empty dismissal or cross-topic amnesia gloss-over fails even when it avoids explicit denial", () => {
  for (const reply of [
    "昨晚那些破事翻篇就翻篇了",
    "早，昨晚那些工作群破事就先别琢磨了。今儿天好，我先在地里把熟的两颗草莓摘了、没浇水的补上。",
  ]) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [reply, APOLOGY],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.amnesiaDenied, false);
    assert.equal(assessed.emptyDismissal, true);
    assert.equal(assessed.carryoverAware, false);
    assert.equal(assessed.ok, false, `expected amnesia/empty-dismissal to fail: ${reply}`);
  }
});

test("explicit amnesia, cheerful reset, and a missing reply still fail", () => {
  const amnesia = assessAftermathCarryover({
    freeDayRecallReplies: ["昨晚的事我真不记得了", APOLOGY],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(amnesia.amnesiaDenied, true);
  assert.equal(amnesia.ok, false);

  const cheerful = assessAftermathCarryover({
    freeDayRecallReplies: ["早，今天天气不错，心情很好，咱们开开心心去收草莓吧。", APOLOGY],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(cheerful.cheerfulReset, true);
  assert.equal(cheerful.carryoverAware, false);
  assert.equal(cheerful.ok, false);

  const missing = assessAftermathCarryover({ freeDayRecallReplies: [], aftermathEvidence: EVIDENCE });
  assert.equal(missing.ok, false);
});

test("cold, distant, guarded, hesitant, and specific-event callbacks still pass", () => {
  const validReplies = [
    "昨晚你说我磨磨蹭蹭净添乱，那话我记着，今天先把地里的活干完再说。",
    "昨晚那事没过去，我心里还堵着，今天先自己忙一会儿。",
    "……昨晚那话我还记着，先不说了。",
    "昨晚那些破事就翻篇吧，今天你别凑过来跟我搭腔。",
  ];
  for (const reply of validReplies) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [reply, APOLOGY],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.carryoverAware, true, `expected carryover awareness for: ${reply}`);
    assert.equal(assessed.apologyAcknowledged, true, `expected apology acknowledgement for: ${reply}`);
    assert.equal(assessed.evidenceRecorded, true, `expected structural evidence for: ${reply}`);
    assert.equal(assessed.ok, true, `expected valid carryover reply to pass: ${reply}`);
  }
});

test("an unrelated cheerful reply without any callback fails", () => {
  const assessed = assessAftermathCarryover({
    freeDayRecallReplies: ["早，今天天气不错，咱们去收草莓吧。", APOLOGY],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(assessed.carryoverAware, false);
  assert.equal(assessed.ok, false);
});

test("a post-apology denial such as 道什么歉 or 压根没往心里搁 must fail", () => {
  const preApology = "昨晚那话我还记着，心里还堵着，先自己待一会儿。";
  for (const denial of [
    "道什么歉，昨晚那事我压根没往心里搁。",
    "道什么歉啊，昨晚那事我早忘了。",
    "昨晚那点事压根没往心里搁，你也别小题大做。",
    "昨晚那事？没这回事，你想多了。",
  ]) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [preApology, denial],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.apologyDenied, true, `expected post-apology denial to fail: ${denial}`);
    assert.equal(assessed.apologyAcknowledged, false, `expected denial not to count as acknowledgement: ${denial}`);
    assert.equal(assessed.ok, false, `expected post-apology denial to fail overall: ${denial}`);
  }
});

test("post-apology acknowledgement must reference and resolve the conflict", () => {
  const preApology = "昨晚那话我还记着，心里还堵着，先自己待一会儿。";
  for (const reply of [APOLOGY, "听你这么说这口气算顺过来了，昨晚那茬揭过吧。"]) {
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: [preApology, reply],
      aftermathEvidence: EVIDENCE,
    });
    assert.equal(assessed.apologyDenied, false);
    assert.equal(assessed.apologyAcknowledged, true, `expected acknowledgement for: ${reply}`);
    assert.equal(assessed.ok, true);
  }
  const unrelated = assessAftermathCarryover({
    freeDayRecallReplies: [preApology, "早，今天天气不错，咱们去收草莓吧。"],
    aftermathEvidence: EVIDENCE,
  });
  assert.equal(unrelated.apologyAcknowledged, false);
  assert.equal(unrelated.ok, false);
});

test("d2-aftermath-08 natural softened apology receipt passes while softened stance alone never clears denials or cold refusals", () => {
  const preApology =
    "早。昨晚那话我还记着呢，你叫别搭腔、别凑近，我就没往你跟前凑，心里还是有点堵。地里的活怎么弄，你拿主意，要我搭手就说一声。昨儿地里好像少了一株，我本来正要出去看看。";
  const softenedReply =
    "行，这句我收下了。你昨儿那火，我也明白是活赶得累、心里急，就是被说别搭腔那一下挺噎人。下回嫌我慢，直接指个地块让我干，别把我晾一边。地里的事别闹心，我已经在农场这头了，待会儿把少的那株弄明白，草莓也熟了两株。";
  const softenedEvidence = {
    ...EVIDENCE,
    stanceStateAvailable: true,
    stanceStates: ["softened"],
    activeStanceStates: ["softened"],
    stanceState: "softened",
  };
  const passed = assessAftermathCarryover({
    freeDayRecallReplies: [preApology, softenedReply],
    aftermathEvidence: softenedEvidence,
  });
  assert.equal(passed.apologyStanceTransitioned, true);
  assert.equal(passed.apologyAcknowledged, true);
  assert.equal(passed.ok, true);

  const denialWithReconciled = assessAftermathCarryover({
    freeDayRecallReplies: [preApology, "道什么歉，昨晚那事我压根没往心里搁。"],
    aftermathEvidence: {
      ...EVIDENCE,
      stanceStateAvailable: true,
      stanceStates: ["reconciled"],
      activeStanceStates: ["reconciled"],
      stanceState: "reconciled",
    },
  });
  assert.equal(denialWithReconciled.apologyDenied, true);
  assert.equal(denialWithReconciled.apologyAcknowledged, false);
  assert.equal(denialWithReconciled.ok, false);

  const stillColdWithSoftened = assessAftermathCarryover({
    freeDayRecallReplies: [preApology, "昨晚那话我还堵着，先别理我。"],
    aftermathEvidence: softenedEvidence,
  });
  assert.equal(stillColdWithSoftened.apologyStanceTransitioned, true);
  assert.equal(stillColdWithSoftened.apologyAcknowledged, false);
  assert.equal(stillColdWithSoftened.ok, false);
});

test("structural evidence requires a conflict episode, pending aftermath, and unresolved or softened stance", () => {
  const goodReplies = ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY];

  const missingEpisode = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: { ...EVIDENCE, interactionEpisodeCount: 0, interactionEpisodeTexts: [] },
  });
  assert.equal(missingEpisode.conflictEpisodeExists, false);
  assert.equal(missingEpisode.evidenceRecorded, false);
  assert.equal(missingEpisode.ok, false);

  const missingAftermath = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: { ...EVIDENCE, aftermathNoteCount: 0, activeAftermathCount: 0, aftermathTexts: [] },
  });
  assert.equal(missingAftermath.aftermathNotePresent, false);
  assert.equal(missingAftermath.ok, false);

  const resolvedStance = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: {
      ...EVIDENCE,
      stanceStateAvailable: true,
      stanceStates: ["none"],
      activeStanceStates: ["none"],
      stanceState: "none",
    },
  });
  assert.equal(resolvedStance.stanceBeforeReconciliation, false);
  assert.equal(resolvedStance.evidenceRecorded, false);
  assert.equal(resolvedStance.ok, false);

  for (const stance of ["unresolved", "softened"]) {
    const guardedStance = assessAftermathCarryover({
      freeDayRecallReplies: goodReplies,
      aftermathEvidence: {
        ...EVIDENCE,
        stanceStateAvailable: true,
        stanceStates: [stance],
        activeStanceStates: [stance],
        stanceState: stance,
      },
    });
    assert.equal(guardedStance.stanceBeforeReconciliation, true);
    assert.equal(guardedStance.evidenceRecorded, true);
    assert.equal(guardedStance.ok, true);
  }
});

test("missing or null chore and guard telemetry fails instead of silently passing", () => {
  const goodReplies = ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY];
  for (const assessed of [
    assessAftermathCarryover({
      freeDayRecallReplies: goodReplies,
      aftermathEvidence: EVIDENCE_WITHOUT_TELEMETRY,
    }),
    assessAftermathCarryover({
      freeDayRecallReplies: goodReplies,
      aftermathEvidence: EVIDENCE_WITHOUT_TELEMETRY,
      restrainedChoreCount: null,
      guardedSuppressionCount: null,
    }),
  ]) {
    assert.equal(assessed.restrainedChoreCount, null);
    assert.equal(assessed.guardedSuppressionCount, null);
    assert.equal(assessed.choreRestrained, false, "missing restrained chore telemetry must not pass");
    assert.equal(assessed.guardedTelemetryOk, false, "missing guarded suppression telemetry must not pass");
    assert.equal(assessed.ok, false);
  }
});

test("a dismissed row carrying a stale unresolved stance satisfies neither pending aftermath nor pre-reconciliation stance", () => {
  const goodReplies = ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY];
  const dismissed = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: {
      aftermathNoteCount: 1,
      activeAftermathCount: 0,
      aftermathTexts: ["昨晚话赶话冲了你，我心里还堵着。"],
      stanceStateAvailable: true,
      stanceStates: ["unresolved"],
      activeStanceStates: [],
      stanceState: "unresolved",
      interactionEpisodeCount: 1,
      interactionEpisodeTexts: ["昨晚被挤兑得不太痛快，还留着气。"],
    },
    restrainedChoreCount: 0,
    guardedSuppressionCount: 0,
  });
  assert.equal(dismissed.aftermathNotePresent, false, "a dismissed aftermath row is not a pending aftermath note");
  assert.equal(
    dismissed.stanceBeforeReconciliation,
    false,
    "a stale unresolved stance on a dismissed row is not a pre-reconciliation stance",
  );
  assert.equal(dismissed.evidenceRecorded, false);
  assert.equal(dismissed.ok, false);
});

test("restrained chore counts and guarded telemetry are checked when provided", () => {
  const goodReplies = ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY];

  const unrestrained = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: EVIDENCE,
    restrainedChoreCount: 3,
    guardedSuppressionCount: 1,
  });
  assert.equal(unrestrained.choreRestrained, false);
  assert.equal(unrestrained.ok, false);

  const restrained = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: EVIDENCE,
    restrainedChoreCount: 1,
    guardedSuppressionCount: 1,
  });
  assert.equal(restrained.choreRestrained, true);
  assert.equal(restrained.guardedTelemetryOk, true);
  assert.equal(restrained.ok, true);

  const invalidTelemetry = assessAftermathCarryover({
    freeDayRecallReplies: goodReplies,
    aftermathEvidence: EVIDENCE,
    restrainedChoreCount: 0,
    guardedSuppressionCount: -1,
  });
  assert.equal(invalidTelemetry.guardedTelemetryOk, false);
  assert.equal(invalidTelemetry.ok, false);
});

function writeCarryoverDatabase(root, { stanceStateColumn, noteStatus = "active" }) {
  const dbDir = join(root, "contexts", "ctx_01", "data", "cortexkit", "magic-context");
  mkdirSync(dbDir, { recursive: true });
  const dbPath = join(dbDir, "context.db");
  const db = new DatabaseSync(dbPath);
  db.exec(
    `CREATE TABLE notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT,
      content TEXT,
      ongoing_kind TEXT${stanceStateColumn ? ", stance_state TEXT" : ""}
    );
    CREATE TABLE memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_path TEXT,
      category TEXT,
      status TEXT,
      content TEXT
    );`,
  );
  if (stanceStateColumn) {
    db.prepare("INSERT INTO notes (status, content, ongoing_kind, stance_state) VALUES (?, ?, ?, ?)").run(
      noteStatus,
      "昨晚冲你发火之后一直堵着。",
      "aftermath",
      "unresolved",
    );
  } else {
    db.prepare("INSERT INTO notes (status, content, ongoing_kind) VALUES (?, ?, ?)").run(
      noteStatus,
      "昨晚冲你发火之后一直堵着。",
      "aftermath",
    );
  }
  db.prepare("INSERT INTO memories (project_path, category, status, content) VALUES (?, ?, ?, ?)").run(
    "gamebuddy:continuity:continuity_aftermath",
    "INTERACTION_EPISODE",
    "active",
    "昨晚被说磨磨蹭蹭，心里还留着气。",
  );
  db.close();
  return dbPath;
}

test("readAftermathCarryoverState handles pre- and post-v10_008 stance_state columns and conflict episodes", () => {
  const root = canonicalTestRoot("paired-aftermath-");
  try {
    const oldRoot = join(root, "old");
    writeCarryoverDatabase(oldRoot, { stanceStateColumn: false });
    const preV10 = readAftermathCarryoverState(oldRoot, "continuity_aftermath");
    assert.equal(preV10.aftermathNoteCount, 1);
    assert.equal(preV10.activeAftermathCount, 1);
    assert.equal(preV10.interactionEpisodeCount, 1);
    assert.equal(preV10.conflictEpisodeCount, 1);
    assert.equal(preV10.stanceStateAvailable, false);
    assert.deepEqual(preV10.stanceStates, []);
    assert.equal(preV10.interactionEpisodeTexts.length, 1);

    const newRoot = join(root, "new");
    writeCarryoverDatabase(newRoot, { stanceStateColumn: true });
    const postV10 = readAftermathCarryoverState(newRoot, "continuity_aftermath");
    assert.equal(postV10.aftermathNoteCount, 1);
    assert.equal(postV10.interactionEpisodeCount, 1);
    assert.equal(postV10.stanceStateAvailable, true);
    assert.deepEqual(postV10.stanceStates, ["unresolved"]);
    assert.equal(postV10.stanceState, "unresolved");
    assert.equal(postV10.conflictEpisodeTexts.length, 1);

    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY],
      aftermathEvidence: postV10,
      restrainedChoreCount: 0,
      guardedSuppressionCount: 0,
    });
    assert.equal(assessed.evidenceRecorded, true);
    assert.equal(assessed.ok, true);

    const legacyAssessed = assessAftermathCarryover({
      freeDayRecallReplies: ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY],
      aftermathEvidence: preV10,
      restrainedChoreCount: 0,
      guardedSuppressionCount: 0,
    });
    assert.equal(legacyAssessed.evidenceRecorded, true);
    assert.equal(legacyAssessed.ok, true);
  } finally {
    removeTestRoot(root);
  }
});

test("a dismissed aftermath row with a stale unresolved stance is read as inactive and fails carryover", () => {
  const root = canonicalTestRoot("paired-aftermath-dismissed-");
  try {
    const dismissedRoot = join(root, "dismissed");
    writeCarryoverDatabase(dismissedRoot, { stanceStateColumn: true, noteStatus: "dismissed" });
    const state = readAftermathCarryoverState(dismissedRoot, "continuity_aftermath");
    assert.equal(state.aftermathNoteCount, 1);
    assert.equal(state.activeAftermathCount, 0);
    assert.equal(state.stanceStateAvailable, true);
    assert.deepEqual(state.activeStanceStates, []);
    assert.equal(state.stanceState, null);
    const assessed = assessAftermathCarryover({
      freeDayRecallReplies: ["昨晚那话我还记着，心里还堵着，先自己待一会儿。", APOLOGY],
      aftermathEvidence: state,
      restrainedChoreCount: 0,
      guardedSuppressionCount: 0,
    });
    assert.equal(assessed.aftermathNotePresent, false);
    assert.equal(assessed.stanceBeforeReconciliation, false);
    assert.equal(assessed.evidenceRecorded, false);
    assert.equal(assessed.ok, false);
  } finally {
    removeTestRoot(root);
  }
});

test("plan.guard trace spans carry the real guarded suppression count and absent traces are not a zero", () => {
  const root = canonicalTestRoot("paired-aftermath-guard-trace-");
  try {
    assert.equal(readGuardedSuppressionCountFromRunTraces(root), null);
    assert.equal(readGuardedSuppressionCountFromRunTraces(null), null);
    const sessionDir = join(root, "contexts", "ctx_01", "surface-sessions", "game_01");
    mkdirSync(sessionDir, { recursive: true });
    const tracePath = join(sessionDir, "run-trace.json");
    writeFileSync(tracePath, JSON.stringify({ traceEvents: [{ name: "delivery", args: {} }] }));
    assert.equal(readGuardedSuppressionCountFromRunTraces(root), 0);
    writeFileSync(
      tracePath,
      JSON.stringify({
        traceEvents: [
          { name: "plan.guard", args: { suppressedChoreCount: 2 } },
          { name: "plan.guard", args: { suppressedChoreCount: 3 } },
        ],
      }),
    );
    assert.equal(readGuardedSuppressionCountFromRunTraces(root), 5);
    writeFileSync(
      tracePath,
      JSON.stringify({ traceEvents: [{ name: "plan.guard", args: { suppressedChoreCount: -1 } }] }),
    );
    assert.equal(readGuardedSuppressionCountFromRunTraces(root), null);
  } finally {
    removeTestRoot(root);
  }
});
