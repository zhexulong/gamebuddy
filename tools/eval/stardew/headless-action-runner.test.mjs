// red-proof: fixture  a machine_load scenario without coal compiles but settles rejected -> `machine_load_unsupported_input` (tools/eval/stardew/headless-action-runner.test.mjs)
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { before } from "node:test";

import {
  ACTION_SURFACE_PATH,
  assertWorkerIdentity,
  ensureWorkerBuilt,
  HeadlessNdjsonProcess,
  openHeadlessRunner,
  readActionSurface,
  readProcessMetrics,
  resolveWorkerDll,
  runHeadlessScenario,
  safeRemoveOwnedTempRoot,
  sha256File,
} from "./headless-action-runner.mjs";
import { validateScenario } from "./headless-scenario-contract.mjs";

const GAME_DIR = process.env.GAMEBUDDY_STARDEW_GAME_PATH || "D:\\Steam\\steamapps\\common\\Stardew Valley";
const GAME_AVAILABLE = existsSync(join(GAME_DIR, "Stardew Valley.dll"));
const WORKER_DLL = resolveWorkerDll();

before(() => {
  if (GAME_AVAILABLE) ensureWorkerBuilt();
});

const skipReason = GAME_AVAILABLE ? false : "stardew_game_not_installed";

const baseScenario = (overrides = {}) => ({
  version: 1,
  scenarioId: "observe_probe",
  fixtureTemplate: "farm_content",
  seed: 1337,
  tickClock: { frameMs: 16 },
  arrangeOverrides: {
    actor: { x: 2, y: 2 },
    clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
  },
  actionSteps: [],
  expectedInvariants: [],
  ...overrides,
});

const machineLoadNoCoalScenario = () =>
  baseScenario({
    scenarioId: "machine_load_no_coal",
    arrangeOverrides: {
      actor: { x: 2, y: 2 },
      clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
      packItems: [{ slot: 0, qualifiedItemId: "(O)378", stack: 5 }],
      objects: [{ kind: "furnace", x: 3, y: 2 }],
    },
    actionSteps: [
      {
        id: "step_1",
        actionId: "machine_load",
        intent: "load parsnip into furnace",
        script: "builder.machine_load({ x: 3, y: 2, slot: 0, expectedQualifiedItemId: '(O)378' });",
      },
    ],
    expectedInvariants: [
      { kind: "receipt_terminal", stepId: "step_1", state: "rejected", reasonCode: "machine_load_unsupported_input" },
    ],
  });

const tillTwoStepScenario = () =>
  baseScenario({
    scenarioId: "till_two_tiles",
    arrangeOverrides: {
      actor: { x: 8, y: 7 },
      clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
      packTools: [{ slot: 0, kind: "Hoe", qualifiedItemId: "(T)Hoe", upgradeLevel: 0 }],
      diggableTiles: [
        { x: 8, y: 8 },
        { x: 9, y: 8 },
      ],
    },
    actionSteps: [
      {
        id: "step_1",
        actionId: "till_soil",
        intent: "till first tile",
        script: "builder.till_soil({ x: 8, y: 8, charge: 0 });",
      },
      {
        id: "step_2",
        actionId: "till_soil",
        intent: "till second tile",
        script: "builder.till_soil({ x: 9, y: 8, charge: 0 });",
      },
    ],
    expectedInvariants: [
      { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "soil_tilled" },
      { kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "soil_tilled" },
      { kind: "tile_feature", x: 8, y: 8, feature: "soil_target_absent" },
      { kind: "tile_feature", x: 9, y: 8, feature: "soil_target_absent" },
    ],
  });

const ATTRIBUTION_FIELDS = [
  "scenarioId",
  "seed",
  "templateVersion",
  "frame",
  "actionRequest",
  "modReceipt",
  "hostCompileResult",
  "protocolVersion",
  "workerBuildHash",
  "failedInvariant",
];

test(
  "Stage A1: a headless child process publishes a Host-valid BridgeSnapshot with the seeded clock",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const runner = await openHeadlessRunner();
    try {
      const surface = readActionSurface(ACTION_SURFACE_PATH);
      assert.equal(runner.ready.protocolVersion, runner.expectedIdentity.protocolVersion);
      assert.equal(runner.ready.workerBuildHash, sha256File(WORKER_DLL));
      assert.equal(runner.ready.modDllIdentity, sha256File(join(dirname(WORKER_DLL), "GameBuddy.Stardew.dll")));
      assert.equal(runner.ready.actionSurfaceRevision, surface.catalogRevision);
      const scenario = baseScenario();
      assert.deepEqual(validateScenario(scenario), { ok: true, errors: [] });
      const initialization = await runner.initializeScenario(scenario);
      assert.equal(initialization.catalogRevision, surface.catalogRevision);
      assert.deepEqual(initialization.scope, {
        integrationId: "stardew",
        saveId: "save_headless",
        worldId: "world_headless",
        playerId: "1001",
        companionId: "companion_headless",
      });
      assert.ok(initialization.arrange.some((entry) => entry.override === "clock"));
      const ack = await runner.authenticate();
      assert.equal(ack.catalogRevision, surface.catalogRevision);
      assert.equal(ack.bodyProgramUnavailableReason, undefined);
      const observation = await runner.observe();
      const snapshot = observation.snapshot;
      assert.equal(snapshot.location, "ProbeFarm");
      assert.deepEqual(snapshot.tile, { x: 2, y: 2 });
      assert.equal(snapshot.timeOfDay, 1000);
      assert.equal(snapshot.dayOfMonth, 5);
      assert.equal(snapshot.seasonIndex, 0);
      assert.equal(snapshot.year, 1);
      assert.ok(Array.isArray(snapshot.capabilities));
    } finally {
      await runner.stop();
    }
  },
);

test(
  "Stage A2 red ground: Host compile accepts machine_load without coal and the Mod rejects it by name",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const scenario = machineLoadNoCoalScenario();
    const result = await runHeadlessScenario({ scenario });
    assert.equal(result.ok, true);
    assert.equal(result.steps.length, 1);
    const step = result.steps[0];
    assert.equal(step.compiled.status, "compiled");
    assert.equal(step.compiled.acceptedStepsCount, 1);
    assert.equal(step.submit.code, "accepted");
    assert.equal(step.settled.status.state, "failed");
    assert.equal(step.settled.receipts.length, 1);
    const record = step.settled.receipts[0];
    assert.equal(record.receipt.state, "rejected");
    assert.equal(record.receipt.reasonCode, "machine_load_unsupported_input");
    assert.equal(record.verdict.accepted, false);
    assert.equal(record.verdict.refusal, "receipt_not_succeeded:rejected");
    assert.match(record.receipt.evidence.detail, /additional=\(O\)382 x1/u);
    assert.equal(result.observations.length, 2);
    assert.ok(result.observations[1].revision > result.observations[0].revision);
    for (const field of ATTRIBUTION_FIELDS) assert.ok(field in result.attribution, `attribution missing ${field}`);
    assert.equal(result.attribution.hostCompileResult.status, "compiled");
    assert.equal(result.attribution.modReceipt.reasonCode, "machine_load_unsupported_input");
    assert.equal(result.attribution.failedInvariant, null);

    const redScenario = machineLoadNoCoalScenario();
    redScenario.expectedInvariants = [
      { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "machine_input_loaded" },
    ];
    await assert.rejects(runHeadlessScenario({ scenario: redScenario }), (error) => {
      assert.match(error.code, /^receipt_invariant_failed:step_1/u);
      for (const field of ATTRIBUTION_FIELDS)
        assert.ok(field in error.attribution, `failure attribution missing ${field}`);
      assert.equal(error.attribution.failedInvariant.kind, "receipt_terminal");
      assert.equal(error.attribution.modReceipt.reasonCode, "machine_load_unsupported_input");
      return true;
    });
  },
);

test(
  "Stage A2 green: two till_soil plans settle through admission, judge clean, and refresh TryObserve",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const result = await runHeadlessScenario({ scenario: tillTwoStepScenario() });
    assert.equal(result.steps.length, 2);
    assert.deepEqual(
      result.receipts.map((record) => `${record.receipt.state}/${record.receipt.reasonCode}`),
      ["succeeded/soil_tilled", "succeeded/soil_tilled"],
    );
    assert.deepEqual(
      result.receipts.map((record) => record.verdict.accepted),
      [true, true],
    );
    assert.deepEqual(
      result.observations.map((snapshot) => snapshot.revision),
      [0, 2, 4],
    );
    const finalSoil = result.observations.at(-1).soilTiles ?? [];
    assert.equal(
      finalSoil.some((row) => (row.x === 8 || row.x === 9) && row.y === 8),
      false,
    );
    assert.ok(result.attribution.frame > 0);
    assert.equal(result.attribution.failedInvariant, null);
  },
);

const MODAL_UPDATE_ORDER = [
  "end_of_night_dequeue:none",
  "active_menu_update:none",
  "characters_update",
  "location_update_when_current",
  "location_update_even_if_farmer_elsewhere",
  "execution_manager_update",
  "after_engine_frame",
];

const modalScenario = (scenarioId, menu, actionSteps, expectedInvariants) =>
  baseScenario({
    scenarioId,
    arrangeOverrides: {
      actor: { x: 2, y: 2 },
      clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
      menu,
    },
    actionSteps,
    expectedInvariants,
  });

test(
  "Stage B menus: ItemListMenu, DialogueBox and LevelUpMenu settle through the real engine frame order",
  { skip: skipReason, timeout: 180_000 },
  async () => {
    const itemList = await runHeadlessScenario({
      scenario: modalScenario(
        "stage_b_item_list_menu",
        { kind: "item_list_event" },
        [
          {
            id: "step_1",
            actionId: "dismiss_modal",
            intent: "dismiss item list",
            script: "builder.dismiss_modal({});",
          },
        ],
        [{ kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "modal_dismissed" }],
      ),
      maxFrames: 60,
    });
    const itemReceipt = itemList.receipts[0].receipt;
    assert.equal(itemReceipt.state, "succeeded");
    assert.equal(itemReceipt.reasonCode, "modal_dismissed");
    assert.match(itemReceipt.evidence.detail, /modal_type=ItemListMenu/u);
    assert.match(itemReceipt.evidence.detail, /close_effect=event_advancing_menu_close/u);
    assert.match(itemReceipt.evidence.detail, /next_modal_type=none/u);
    assert.notEqual(itemList.observations.at(-1).actorDispositionKind, "modal");

    for (const entry of [
      {
        id: "dialogue_plain",
        menu: { kind: "dialogue", text: "Hello headless." },
        actionId: "dismiss_modal",
        script: "builder.dismiss_modal({});",
        reasonCode: "modal_dismissed",
        evidence: /close_effect=native_dialogue_close/u,
        followUp: true,
      },
      {
        id: "dialogue_question",
        menu: { kind: "dialogue", text: "How are you?", question: ["Yes", "No"] },
        actionId: "answer_dialogue",
        script: "builder.answer_dialogue({ responseKey: 'Yes' });",
        reasonCode: "answer_dialogue_answered",
        evidence: /native_answered=true;outro_started=true/u,
        followUp: true,
      },
      {
        id: "level_up",
        menu: { kind: "level_up", skill: 3, level: 1 },
        actionId: "respond_level_up",
        script: "builder.respond_level_up({ choice: 'confirm', expectedSkill: 3, expectedLevel: 1 });",
        reasonCode: "level_up_resolved",
        evidence: /menu_closed=true;pair_settled=true/u,
        followUp: true,
      },
    ]) {
      const steps = [
        { id: "step_1", actionId: entry.actionId, intent: entry.id, script: entry.script },
        ...(entry.followUp
          ? [{ id: "step_2", actionId: "dismiss_modal", intent: "follow-up", script: "builder.dismiss_modal({});" }]
          : []),
      ];
      const result = await runHeadlessScenario({
        scenario: modalScenario(`stage_b_${entry.id}`, entry.menu, steps, [
          { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: entry.reasonCode },
          ...(entry.followUp
            ? [{ kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "nothing_to_dismiss" }]
            : []),
        ]),
        maxFrames: 60,
      });
      assert.match(result.receipts[0].receipt.evidence.detail, entry.evidence);
      assert.equal(result.observations.at(-1).actorDispositionKind, "idle");
      if (entry.followUp) assert.equal(result.receipts[1].receipt.reasonCode, "nothing_to_dismiss");
    }

    const orderRunner = await openHeadlessRunner();
    try {
      const scenario = modalScenario(
        "stage_b_order_probe",
        { kind: "level_up", skill: 3, level: 1 },
        [
          {
            id: "step_1",
            actionId: "respond_level_up",
            intent: "probe",
            script: "builder.respond_level_up({ choice: 'confirm', expectedSkill: 3, expectedLevel: 1 });",
          },
        ],
        [],
      );
      await orderRunner.initializeScenario(scenario);
      await orderRunner.authenticate();
      const tick = await orderRunner.command("tick", { count: 1 });
      assert.equal(tick.ok, true);
      assert.match(tick.data.lastFrameOrder.join("|"), /active_menu_update:LevelUpMenu/u);
      assert.deepEqual(
        tick.data.lastFrameOrder,
        MODAL_UPDATE_ORDER.map((phase) =>
          phase === "active_menu_update:none" ? "active_menu_update:LevelUpMenu" : phase,
        ),
      );
    } finally {
      await orderRunner.stop();
    }
  },
);

test(
  "Stage B overnight stack: endOfNightMenus drains one real menu per engine frame and exposes the next modal",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const scenario = baseScenario({
      scenarioId: "stage_b_overnight_stack",
      arrangeOverrides: {
        actor: { x: 2, y: 2 },
        clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
        overnightMenus: [{ kind: "item_list_event" }, { kind: "dialogue", text: "night dialogue" }],
      },
      actionSteps: [
        {
          id: "step_1",
          actionId: "dismiss_modal",
          intent: "dismiss night dialogue",
          script: "builder.dismiss_modal({});",
        },
        { id: "step_2", actionId: "dismiss_modal", intent: "dismiss item list", script: "builder.dismiss_modal({});" },
        { id: "step_3", actionId: "dismiss_modal", intent: "nothing left", script: "builder.dismiss_modal({});" },
      ],
      expectedInvariants: [
        { kind: "receipt_terminal", stepId: "step_1", state: "succeeded", reasonCode: "modal_dismissed" },
        { kind: "receipt_terminal", stepId: "step_2", state: "succeeded", reasonCode: "modal_dismissed" },
        { kind: "receipt_terminal", stepId: "step_3", state: "succeeded", reasonCode: "nothing_to_dismiss" },
      ],
    });
    const result = await runHeadlessScenario({ scenario, maxFrames: 60 });
    assert.match(result.receipts[0].receipt.evidence.detail, /modal_type=DialogueBox/u);
    assert.match(result.receipts[1].receipt.evidence.detail, /modal_type=ItemListMenu/u);
    assert.equal(result.receipts[2].receipt.reasonCode, "nothing_to_dismiss");
  },
);

test(
  "Stage B deterministic interruption: a seeded menu arrival during a swing never deadlocks and the fresh observe is not stale",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const scenario = baseScenario({
      scenarioId: "stage_b_seeded_interruption",
      arrangeOverrides: {
        actor: { x: 8, y: 7 },
        clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
        packTools: [{ slot: 0, kind: "Hoe", qualifiedItemId: "(T)Hoe", upgradeLevel: 0 }],
        diggableTiles: [{ x: 8, y: 8 }],
        interruptions: [{ seed: 4, minFrame: 3, maxFrame: 5, menu: { kind: "dialogue", text: "excuse me" } }],
      },
      actionSteps: [
        {
          id: "step_1",
          actionId: "till_soil",
          intent: "till",
          script: "builder.till_soil({ x: 8, y: 8, charge: 0 });",
        },
      ],
      expectedInvariants: [],
    });
    const first = await runHeadlessScenario({ scenario, maxFrames: 60 });
    const second = await runHeadlessScenario({ scenario, maxFrames: 60 });
    const summarize = (result) => ({
      settled: result.steps.map(
        (step) =>
          `${step.settled.status.state}:${step.settled.receipts.map((record) => `${record.receipt.state}/${record.receipt.reasonCode}`).join(",")}`,
      ),
      revisions: result.observations.map((snapshot) => snapshot.revision),
      dispositions: result.observations.map(
        (snapshot) => `${snapshot.actorDispositionKind}:${snapshot.actorDispositionDetail ?? ""}`,
      ),
      frame: result.attribution.frame,
    });
    assert.deepEqual(summarize(first), summarize(second));
    assert.ok(
      first.steps[0].settled.receipts.length > 0,
      "the interrupted program must terminate with a named receipt",
    );
    const terminal = first.steps[0].settled.status.state;
    assert.notEqual(terminal, "active");
    const finalSnapshot = first.observations.at(-1);
    assert.equal(finalSnapshot.actorDispositionKind, "modal");
    assert.equal(finalSnapshot.actorDispositionDetail, "DialogueBox");
    assert.ok(finalSnapshot.revision > first.observations[0].revision);
  },
);

test(
  "NDJSON black-box: bad payload, missing field, unknown kind, expired deadline and cancel are named without killing the worker",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const runner = await openHeadlessRunner();
    try {
      await runner.initializeScenario(baseScenario());
      await runner.authenticate();

      const missing = await runner.process.run({
        kind: "observe",
        protocolVersion: runner.expectedIdentity.protocolVersion,
        deadlineMs: Date.now() + 5_000,
        cancel: false,
        modDllIdentity: runner.expectedIdentity.modDllIdentity,
        actionSurfaceRevision: runner.expectedIdentity.actionSurfaceRevision,
        payload: {},
      });
      assert.equal(missing.ok, false);
      assert.equal(missing.reasonCode, "missing_field:workerBuildHash");

      const badEnvelope = runner.protocol.newEnvelope(
        "observe_request",
        runner.scope,
        { unknownMember: true },
        "observe_bad_payload",
        Date.now(),
      );
      const bad = await runner.command("observe", { frame: badEnvelope });
      assert.equal(bad.ok, false);
      assert.equal(bad.reasonCode, "invalid_envelope");

      const unknown = await runner.command("nonsense", {});
      assert.equal(unknown.ok, false);
      assert.match(unknown.reasonCode, /^unknown_command_kind:nonsense/u);

      const expired = await runner.command("observe", {}, { deadlineMs: Date.now() - 1 });
      assert.equal(expired.ok, false);
      assert.equal(expired.reasonCode, "command_deadline_expired");

      const cancelled = await runner.command("observe", {}, { cancel: true });
      assert.equal(cancelled.ok, false);
      assert.equal(cancelled.reasonCode, "command_cancelled");

      const observation = await runner.observe();
      assert.equal(observation.snapshot.location, "ProbeFarm");
    } finally {
      await runner.stop();
    }
  },
);

test(
  "NDJSON transport: a command timeout kills only the timed-out worker/exact PID and a healthy sibling keeps serving",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const first = await openHeadlessRunner();
    const second = await openHeadlessRunner();
    try {
      await first.initializeScenario(baseScenario());
      await first.authenticate();
      await second.initializeScenario(baseScenario());
      await second.authenticate();
      const firstPid = first.process.pid;
      const secondPid = second.process.pid;
      assert.notEqual(firstPid, secondPid);
      const started = performance.now();
      await assert.rejects(first.command("tick", { count: 10_000 }, { timeoutMs: 5 }), (error) => {
        assert.equal(error.code, "worker_command_timeout:tick:5");
        return true;
      });
      assert.ok(performance.now() - started < 10_000);
      assert.notEqual(first.process.exit, null);
      assert.throws(() => process.kill(firstPid, 0));
      const alive = await second.observe();
      assert.equal(alive.snapshot.location, "ProbeFarm");
      assert.equal(second.process.pid, secondPid);
      await second.stop();
      assert.equal(second.process.exit.code, 0);
    } finally {
      await first.process.stop().catch(() => {});
      await second.process.stop().catch(() => {});
    }
  },
);

test(
  "NDJSON transport: stdout truncation, line cap, worker crash and worker-side identity mismatch fail closed",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const truncating = new HeadlessNdjsonProcess({
      command: process.execPath,
      args: [
        "-e",
        'process.stdout.write(\'{"type":"ready"}\\n\'); setTimeout(() => { process.stdout.write(\'{"type":"response","commandId":"cmd_1"\'); process.exit(0); }, 10);',
      ],
    });
    try {
      await truncating.start();
      await truncating.waitReady(5_000);
      await assert.rejects(truncating.run({ kind: "tick" }), (error) => {
        assert.match(error.code, /^stdout_truncated:/u);
        return true;
      });
    } finally {
      await truncating.killExact("test_cleanup");
    }

    const capped = new HeadlessNdjsonProcess({
      command: "dotnet",
      args: [WORKER_DLL],
      maxLineBytes: 128,
    });
    await assert.rejects(
      capped.start().then(() => capped.waitReady(10_000)),
      (error) => {
        assert.match(error.code, /^stdout_line_too_large:/u);
        return true;
      },
    );
    await capped.killExact("test_cleanup");

    const crashing = await openHeadlessRunner();
    await crashing.initializeScenario(baseScenario());
    await crashing.authenticate();
    const crashPid = crashing.process.pid;
    const inFlight = crashing.command("tick", { count: 10_000 }, { timeoutMs: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.kill(crashPid, "SIGKILL");
    await assert.rejects(inFlight, (error) => {
      assert.match(error.code, /^worker_crashed:/u);
      return true;
    });

    const worker = new HeadlessNdjsonProcess({ command: "dotnet", args: [WORKER_DLL] });
    try {
      await worker.start();
      const ready = await worker.waitReady(10_000);
      const response = await worker.run({
        kind: "shutdown",
        protocolVersion: ready.protocolVersion,
        deadlineMs: Date.now() + 1_000,
        cancel: false,
        workerBuildHash: ready.workerBuildHash,
        modDllIdentity: ready.modDllIdentity,
        actionSurfaceRevision: ready.actionSurfaceRevision + 1,
        payload: {},
      });
      assert.equal(response.ok, false);
      assert.equal(response.reasonCode, "identity_mismatch:actionSurfaceRevision");
      await Promise.race([worker.closedDeferred.promise, new Promise((resolve) => setTimeout(resolve, 3_000))]);
      assert.equal(worker.exit.code, 43);
    } finally {
      await worker.killExact("test_cleanup");
    }

    assert.throws(
      () =>
        assertWorkerIdentity(
          {
            protocolVersion: 1,
            workerBuildHash: "a".repeat(64),
            modDllIdentity: "b".repeat(64),
            actionSurfaceRevision: 1,
          },
          {
            protocolVersion: 1,
            workerBuildHash: "c".repeat(64),
            modDllIdentity: "b".repeat(64),
            actionSurfaceRevision: 1,
          },
        ),
      /handshake_mismatch:workerBuildHash/u,
    );
    await assert.rejects(
      openHeadlessRunner({
        expectedIdentity: {
          protocolVersion: 1,
          workerBuildHash: "0".repeat(64),
          modDllIdentity: sha256File(join(dirname(WORKER_DLL), "GameBuddy.Stardew.dll")),
          actionSurfaceRevision: readActionSurface(ACTION_SURFACE_PATH).catalogRevision,
        },
      }),
      /handshake_mismatch:workerBuildHash/u,
    );
  },
);

test(
  "NDJSON cleanup: runner-owned temp roots are removed, foreign paths are refused and a sibling temp root survives",
  { skip: skipReason, timeout: 120_000 },
  async () => {
    const sibling = mkdtempSync(join(tmpdir(), "gamebuddy-headless-sibling-"));
    const owned = mkdtempSync(join(tmpdir(), "gamebuddy-headless-action-"));
    try {
      safeRemoveOwnedTempRoot(owned);
      assert.throws(() => statSync(owned), { code: "ENOENT" });
      assert.ok(existsSync(sibling));
      assert.throws(() => safeRemoveOwnedTempRoot(sibling), /temp_root_not_owned/u);
      assert.ok(existsSync(sibling));
      assert.throws(() => safeRemoveOwnedTempRoot(join(process.cwd(), "tools")), /temp_root_not_owned/u);

      const arena = mkdtempSync(join(tmpdir(), "gamebuddy-headless-test-arena-"));
      try {
        await runHeadlessScenario({ scenario: machineLoadNoCoalScenario(), tempRootParent: arena });
        assert.deepEqual(readdirSync(arena), []);
      } finally {
        rmSync(arena, { recursive: true, force: true });
      }
    } finally {
      if (existsSync(sibling)) rmSync(sibling, { recursive: true, force: true });
      if (existsSync(owned)) rmSync(owned, { recursive: true, force: true });
    }
  },
);

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

test(
  "Stage A1 measurement: cold start, observe/tick_until_settled latency percentiles and 100-call memory/handles",
  { skip: skipReason, timeout: 180_000 },
  async (t) => {
    const tiles = [
      [7, 6],
      [8, 6],
      [9, 6],
      [7, 7],
      [9, 7],
      [7, 8],
      [8, 8],
      [9, 8],
    ];
    const scenario = baseScenario({
      scenarioId: "stage_a1_measurement",
      arrangeOverrides: {
        actor: { x: 8, y: 7 },
        clock: { timeOfDay: 1000, dayOfMonth: 5, seasonIndex: 0, year: 1 },
        packTools: [{ slot: 0, kind: "Hoe", qualifiedItemId: "(T)Hoe", upgradeLevel: 0 }],
        diggableTiles: tiles.map(([x, y]) => ({ x, y })),
      },
      actionSteps: tiles.map(([x, y], index) => ({
        id: `step_${String(index + 1)}`,
        actionId: "till_soil",
        intent: `till ${String(x)},${String(y)}`,
        script: `builder.till_soil({ x: ${String(x)}, y: ${String(y)}, charge: 0 });`,
      })),
      expectedInvariants: [
        { kind: "tile_feature", x: 7, y: 6, feature: "soil_target_absent" },
        { kind: "tile_feature", x: 9, y: 8, feature: "soil_target_absent" },
      ],
    });

    const runner = await openHeadlessRunner();
    try {
      const coldStartMs = runner.readyMs;
      const initializeStarted = performance.now();
      await runner.initializeScenario(scenario);
      await runner.authenticate();
      const firstObserve = await runner.observe();
      const initializeAndFirstObserveMs = performance.now() - initializeStarted;
      assert.equal(firstObserve.snapshot.timeOfDay, 1000);

      const observeMs = [];
      for (let index = 0; index < 100; index += 1) {
        const started = performance.now();
        const observation = await runner.observe();
        observeMs.push(performance.now() - started);
        assert.equal(observation.snapshot.revision, firstObserve.snapshot.revision);
      }
      const metricsBeforeTicks = await readProcessMetrics(runner);
      for (let index = 0; index < 100; index += 1) {
        const tick = await runner.command("tick", { count: 1 });
        assert.equal(tick.ok, true);
      }
      const metricsAfterTicks = await readProcessMetrics(runner);
      const observeSorted = [...observeMs].sort((left, right) => left - right);
      const tickSettleMs = [];
      let observation = firstObserve;
      for (const step of scenario.actionSteps) {
        const compiled = runner.compilePlanStep(step, observation.snapshot);
        assert.equal(compiled.status, "compiled", `${step.id}:${compiled.reasonCode}`);
        const submitted = await runner.submitProgram(compiled);
        assert.equal(submitted.result.code, "accepted");
        const started = performance.now();
        const settled = await runner.runProgramUntilSettled(submitted.programId);
        tickSettleMs.push(performance.now() - started);
        assert.equal(settled.status.state, "succeeded", JSON.stringify(settled.status));
        observation = await runner.observe();
      }
      const settleSorted = [...tickSettleMs].sort((left, right) => left - right);
      const reading = {
        coldStartMs: Number(coldStartMs.toFixed(2)),
        initializeAndFirstObserveMs: Number(initializeAndFirstObserveMs.toFixed(2)),
        observe: {
          samples: observeMs.length,
          p50Ms: Number(percentile(observeSorted, 0.5).toFixed(3)),
          p95Ms: Number(percentile(observeSorted, 0.95).toFixed(3)),
          p99Ms: Number(percentile(observeSorted, 0.99).toFixed(3)),
          maxMs: Number(observeSorted.at(-1).toFixed(3)),
        },
        tickUntilSettled: {
          samples: tickSettleMs.length,
          p50Ms: Number(percentile(settleSorted, 0.5).toFixed(3)),
          p95Ms: Number(percentile(settleSorted, 0.95).toFixed(3)),
          p99Ms: Number(percentile(settleSorted, 0.99).toFixed(3)),
          maxMs: Number(settleSorted.at(-1).toFixed(3)),
          ceiling: "small sample: p95 and p99 are nearest-rank ceiling readings",
        },
        processMetrics: {
          beforeObserveCalls: {
            managedBytes: metricsBeforeTicks.managedBytes,
            handleCount: metricsBeforeTicks.handleCount,
          },
          after100Ticks: {
            managedBytes: metricsAfterTicks.managedBytes,
            handleCount: metricsAfterTicks.handleCount,
            workingSetBytes: metricsAfterTicks.workingSetBytes,
            privateBytes: metricsAfterTicks.privateBytes,
          },
        },
      };
      t.diagnostic(`headless_runner_baseline ${JSON.stringify(reading)}`);
      assert.ok(reading.coldStartMs > 0);
      assert.ok(reading.observe.p50Ms > 0 && reading.observe.p95Ms >= reading.observe.p50Ms);
      assert.ok(reading.tickUntilSettled.p50Ms > 0);
      assert.equal(reading.processMetrics.after100Ticks.handleCount > 0, true);
      assert.equal(reading.processMetrics.after100Ticks.managedBytes > 0, true);
    } finally {
      await runner.stop();
    }
  },
);
