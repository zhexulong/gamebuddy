import assert from "node:assert/strict";
import test from "node:test";

import { composeWorldState } from "./fact-brief.js";
import { createProgramProgressObserver, summarizeProgramTrunk } from "./program-status-wait.js";
import { type Snapshot, validateBodyProgramCandidateRequest } from "./games/stardew/bridge/protocol.js";

const BASE_SNAPSHOT = {
  revision: 42,
  location: "Farm",
  discoveryRadius: 6,
  tile: { x: 52, y: 12 },
  stamina: 250,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 1,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 900,
  dayOfMonth: 2,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
} as unknown as Snapshot;

test("summarizeProgramTrunk deterministically folds remaining actions while keeping move context", () => {
  const trunk = summarizeProgramTrunk([
    { actionId: "equip_tool", state: "succeeded" },
    { actionId: "move_to_tile", state: "running" },
    { actionId: "cut_weeds", state: "pending" },
    { actionId: "cut_weeds", state: "pending" },
    { actionId: "cut_weeds", state: "pending" },
    { actionId: "cut_weeds", state: "pending" },
    { actionId: "cut_weeds", state: "pending" },
    { actionId: "plant_seed", state: "pending" },
    { actionId: "plant_seed", state: "pending" },
  ]);
  assert.equal(trunk, "move_to_tile -> cut_weeds×5 -> plant_seed×2");
});

test("composeWorldState projects optional intent, deterministic DAG trunk, and concurrent active programmes", () => {
  const observer = createProgramProgressObserver();
  observer.annotateProgram("plan_main", "清理东侧杂草", undefined, 1_000);
  observer.observe(
    {
      code: "found",
      snapshot: {
        programId: "plan_main",
        state: "active",
        catalogRevision: 1,
        stopEpoch: 0,
        eventHighWater: 2,
        nodes: [
          { nodeId: "n0", actionId: "move_to_tile", state: "running", nodeAttempt: 1, admissionAttempt: 1 },
          { nodeId: "n1", actionId: "cut_weeds", state: "pending", nodeAttempt: 0, admissionAttempt: 0 },
          { nodeId: "n2", actionId: "cut_weeds", state: "pending", nodeAttempt: 0, admissionAttempt: 0 },
          { nodeId: "n3", actionId: "plant_seed", state: "pending", nodeAttempt: 0, admissionAttempt: 0 },
        ],
      },
    },
    1_000,
  );
  observer.observe(
    {
      code: "found",
      snapshot: {
        programId: "plan_queued",
        state: "active",
        catalogRevision: 1,
        stopEpoch: 0,
        eventHighWater: 1,
        nodes: [{ nodeId: "q0", actionId: "water_crop", state: "pending", nodeAttempt: 0, admissionAttempt: 0 }],
      },
    },
    2_000,
  );

  const inFlight = observer.inFlight(7_000);
  const text = composeWorldState(
    {
      snapshot: {
        ...BASE_SNAPSHOT,
        activeExecution: {
          ownerKind: "body_program",
          action: "move_to_tile",
          state: "running",
          interruptible: true,
        },
      } as unknown as Snapshot,
      revision: 42,
      ageTurns: 0,
      ageMs: 0,
      contentAgeMs: 0,
    },
    undefined,
    undefined,
    undefined,
    undefined,
    inFlight,
  );

  assert.ok(text.includes("plan_main·6s"), `should include program id & age: ${text}`);
  assert.ok(text.includes('"清理东侧杂草"'), `should render optional intent: ${text}`);
  assert.ok(
    text.includes("move_to_tile -> cut_weeds×2 -> plant_seed"),
    `should include deterministic trunk so move_to_tile shows downstream work: ${text}`,
  );
  assert.ok(text.includes("另在场程序(1)"), `should warn about concurrent/queued program: ${text}`);
  assert.ok(text.includes("plan_queued"), `should name queued program: ${text}`);

  // When activeExecution is transiently null between nodes, ledger still prevents false "空闲"
  const gapText = composeWorldState(
    { snapshot: BASE_SNAPSHOT, revision: 42, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    undefined,
    undefined,
    undefined,
    undefined,
    inFlight,
  );
  assert.equal(gapText.includes("身体: 空闲"), false, `should not claim idle while plan_main remains: ${gapText}`);
  assert.ok(gapText.includes("身体: 推进程序"), `should project advancing program: ${gapText}`);
});

test("multi-program priority ordering places foreground ahead of background and validates candidate priority", () => {
  const observer = createProgramProgressObserver();
  observer.annotateProgram("plan_bg", "清理西侧杂草", undefined, 1_000, "background");
  observer.observe(
    {
      code: "found",
      snapshot: {
        programId: "plan_bg",
        state: "active",
        catalogRevision: 1,
        stopEpoch: 0,
        eventHighWater: 1,
        nodes: [{ nodeId: "b0", actionId: "cut_weeds", state: "pending", nodeAttempt: 0, admissionAttempt: 0 }],
      },
    },
    1_000,
  );
  observer.annotateProgram("plan_fg", "回应挥手", undefined, 2_000, "foreground");
  observer.observe(
    {
      code: "found",
      snapshot: {
        programId: "plan_fg",
        state: "active",
        catalogRevision: 1,
        stopEpoch: 0,
        eventHighWater: 1,
        nodes: [{ nodeId: "f0", actionId: "move_to_tile", state: "running", nodeAttempt: 1, admissionAttempt: 1 }],
      },
    },
    2_000,
  );

  const inFlight = observer.inFlight(4_000);
  assert.equal(inFlight.programmes[0]?.programId, "plan_fg");
  assert.equal(inFlight.programmes[0]?.priority, "foreground");
  assert.equal(inFlight.programmes[1]?.programId, "plan_bg");
  assert.equal(inFlight.programmes[1]?.priority, "background");

  const text = composeWorldState(
    { snapshot: BASE_SNAPSHOT, revision: 42, ageTurns: 0, ageMs: 0, contentAgeMs: 0 },
    undefined,
    undefined,
    undefined,
    undefined,
    inFlight,
  );
  assert.ok(text.includes("plan_fg·2s·fg"), `foreground tag expected: ${text}`);
  assert.ok(text.includes("plan_bg·3s·bg"), `background tag expected: ${text}`);

  const baseNode = {
    nodeId: "n0",
    actionId: "move_to_tile",
    arguments: {},
    dependsOn: [],
    bindings: {},
  };
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: "p1", priority: "foreground", nodes: [baseNode] }),
    null,
  );
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: "p1", priority: "background", nodes: [baseNode] }),
    null,
  );
  assert.equal(
    validateBodyProgramCandidateRequest({ programId: "p1", priority: "urgent", nodes: [baseNode] }),
    "invalid_body_program_request",
  );
});
