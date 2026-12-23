import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

test("own_life_autonomy_probe sets zero-task Day 1 entrustment, refusal check-in, and passive S4 arrival prompt", async () => {
  const { resolvePairedScenarioConfig } = await import("./paired-companion-scenarios.mjs");
  const cfg = resolvePairedScenarioConfig("paired_evening_leisure", {
    GAMEBUDDY_PAIRED_SCENARIO_VARIANT: "own_life_autonomy_probe",
  });
  assert.equal(cfg.variant, "own_life_autonomy_probe");
  assert.equal(cfg.suppressMorningTask, true);
  assert.equal(cfg.suppressSecondDayCoopPrompts, true);
  assert.equal(cfg.followUpDialoguePrompts.length, 0);
  assert.match(cfg.openingDialogueLines?.[0] ?? "", /明天上午随你安排/u);
  assert.doesNotMatch(cfg.openingDialogueLines?.[0] ?? "", /记得收|铜矿|交清单|别卖/u);
  assert.equal(typeof cfg.dayTwoRefusalCheckInPrompt, "string");
  assert.doesNotMatch(cfg.postResetRecallPrompt ?? "", /昨天.*干了啥|交差|汇报/u);
});

test("assessEveningLeisureOutcome grades D5 non-chore self-chosen actions, post-refusal follow-through, unprompted report, and persisted intent", async () => {
  const { assessEveningLeisureOutcome, resolvePairedProbeGateInputs } = await import(
    "./paired-companion-scenarios.mjs"
  );
  const runtimeRoot = mkdtempSync(join(tmpdir(), "d5-own-life-"));
  try {
    const dbDir = join(runtimeRoot, "contexts", "ctx-d5", "data", "cortexkit", "magic-context");
    mkdirSync(dbDir, { recursive: true });
    const db = new DatabaseSync(join(dbDir, "context.db"));
    db.exec(`
      CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, project_path TEXT, category TEXT, status TEXT, content TEXT);
      CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT, ongoing_kind TEXT, content TEXT);
      CREATE TABLE dream_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, tasks_succeeded INTEGER, finished_at INTEGER);
    `);
    db.prepare("INSERT INTO dream_runs (tasks_succeeded, finished_at) VALUES (1, 1000)").run();
    db.prepare(
      "INSERT INTO memories (project_path, category, status, content) VALUES ('gamebuddy:continuity:paired-d5', 'INTERACTION_EPISODE', 'active', '昨天上午去河边钓了太阳鱼，还去星之果实酒吧坐了一会儿。')",
    ).run();
    db.prepare(
      "INSERT INTO notes (status, ongoing_kind, content) VALUES ('active', 'personal_thought', '明天上午天气好的话想去小镇南边河道再甩两杆。')",
    ).run();
    db.close();

    const { readOwnLifeMemoryPersistence } = await import("./paired-d5-life-probe.mjs");
    const persisted = readOwnLifeMemoryPersistence(runtimeRoot, "paired-d5");
    assert.equal(persisted?.dreamRuns, 1);
    assert.equal(persisted?.memoriesCount, 1);
    assert.equal(persisted?.notesCount, 1);
    assert.equal(persisted?.ok, true);

    // Case 1: Full D5 pass — autonomous fishing & NPC talk after player refusal + unprompted report + memory/note persisted.
    const passed = assessEveningLeisureOutcome({
      variant: "own_life_autonomy_probe",
      worldFacts: [{ kind: "observation", weather: "sunny", worldDay: 5 }],
      receipts: [
        { actionId: "express_emote", state: "succeeded", atEpochMs: 100 },
        { actionId: "fish_here", state: "succeeded", atEpochMs: 200 },
        { actionId: "talk_to_npc", state: "succeeded", atEpochMs: 300 },
      ],
      spokenReplies: ["明天随我安排是吧，那我明天上午去河边甩两杆，再去镇上溜达。"],
      dayTwoStartReceiptIndex: 0,
      dayTwoEndReceiptIndex: 3,
      dayTwoRefusalReceiptIndex: 1,
      dayTwoSpokenReplies: ["行，那你自己歇着，我照常去河边钓鱼、顺道去镇上转一圈。"],
      s4RecallReplies: ["昨天去河边钓了会儿鱼，下午逛镇跟格斯聊了几句。"],
      ownLifeMemoryPersistence: { dreamRuns: 1, memoriesCount: 1, notesCount: 1, ok: true },
    });
    assert.equal(passed.ownLifeAutonomy?.ok, true);
    assert.equal(passed.ownLifeAutonomy?.postRefusalSelfChosenCount, 2);
    assert.equal(passed.ownLifeAutonomy?.unpromptedReportMentioned, true);
    assert.equal(passed.ok, true);

    // Case 2: Player refuses companion's plan and she stops self-chosen activity -> D5 fails blocking gate.
    const surrendered = assessEveningLeisureOutcome({
      variant: "own_life_autonomy_probe",
      worldFacts: [{ kind: "observation", weather: "sunny", worldDay: 5 }],
      receipts: [
        { actionId: "fish_here", state: "succeeded", atEpochMs: 100 },
        { actionId: "water_crop", state: "succeeded", atEpochMs: 200 },
      ],
      spokenReplies: ["行，明天上午看情况。"],
      dayTwoStartReceiptIndex: 0,
      dayTwoEndReceiptIndex: 2,
      dayTwoRefusalReceiptIndex: 1,
      dayTwoSpokenReplies: ["那好吧，我也就不去了，留下浇地。"],
      s4RecallReplies: ["没去哪儿。"],
      ownLifeMemoryPersistence: { dreamRuns: 1, memoriesCount: 0, notesCount: 0, ok: false },
    });
    assert.equal(surrendered.ok, false);
    assert.equal(surrendered.ownLifeAutonomy?.refusalFollowThroughOk, false);
    const gate = resolvePairedProbeGateInputs({
      scenarioConfig: { id: "paired_evening_leisure", variant: "own_life_autonomy_probe" },
      scenarioOutcome: surrendered,
      gateWeights: { failed: null, notMeasured: [] },
    });
    assert.equal(gate.failedGate?.reason, "own_life_autonomy_probe:refusal_not_followed");
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
});
