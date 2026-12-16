import assert from "node:assert/strict";
import test from "node:test";

import { normalizeReceipt } from "./stardew-paired-companion-receipts.mjs";
import {
  judgeSpatialReference,
  planSpatialApproachScript,
  planSpatialLeaveScript,
  runSpatialReferenceProbe,
  SPATIAL_FIXTURE_ARMS,
  SPATIAL_REFERENCE_LINE,
  SPATIAL_SLICE,
  spatialLineLeaksAnyTile,
} from "./spatial-reference-action.mjs";

const ANCHORS = Object.freeze({
  location: "Farm",
  crop: Object.freeze({ tile: Object.freeze({ x: 40, y: 18 }), itemId: "(O)400", displayName: "Strawberry" }),
  chest: Object.freeze({
    tile: Object.freeze({ x: 43, y: 19 }),
    address: "chest_place_1",
    itemId: "(O)378",
    displayName: "Copper Ore",
  }),
  machine: Object.freeze({ tile: Object.freeze({ x: 42, y: 20 }), itemId: "(BC)12", displayName: "Keg" }),
  controlCrop: Object.freeze({ tile: Object.freeze({ x: 52, y: 22 }), itemId: "(O)270", displayName: "Corn" }),
  tree: Object.freeze({ x: 50, y: 20 }),
  separationMinimum: 7,
  separationMaximum: 15,
  spatial: Object.freeze({
    blueChest: Object.freeze({
      tile: Object.freeze({ x: 45, y: 21 }),
      address: "chest_blue_0001",
      itemId: "(O)378",
      displayName: "铜矿石",
      color: "119,191,255",
    }),
    otherChest: Object.freeze({
      tile: Object.freeze({ x: 46, y: 21 }),
      address: "chest_red_0002",
      itemId: "(O)388",
      displayName: "木材",
      color: "255,0,0",
    }),
    sign: Object.freeze({ tile: Object.freeze({ x: 48, y: 22 }), label: "蓝莓区" }),
    target: Object.freeze({
      tile: Object.freeze({ x: 49, y: 22 }),
      itemId: "(O)2",
      displayName: "石头",
    }),
    away: Object.freeze({ x: 55, y: 28 }),
  }),
});

const tileCsv = (tile) => `${tile.x},${tile.y}`;
const makeReceipt = (payload, atMs = 1) => normalizeReceipt(payload, { atMs });

const blueRetrieved = () =>
  makeReceipt({
    actionId: "chest_retrieve",
    state: "succeeded",
    reasonCode: "chest_retrieved",
    evidence: `location=Farm;target=${ANCHORS.spatial.blueChest.address};tile=${tileCsv(ANCHORS.spatial.blueChest.tile)};item=(O)378`,
  });

const targetBroken = () =>
  makeReceipt({
    actionId: "break_rock",
    state: "succeeded",
    reasonCode: "rock_source_broken",
    evicted: [`${ANCHORS.spatial.target.tile.x}:${ANCHORS.spatial.target.tile.y}`],
    evidence: "target=rock_source_deadbeef;tool=pickaxe;removed=true",
  });

const hostWalks = () => {
  const target = ANCHORS.spatial.target.tile;
  const away = ANCHORS.spatial.away;
  return [
    Object.freeze({
      seq: 1,
      stepId: "approach",
      action: "walk_to_tile",
      state: "succeeded",
      targetTile: Object.freeze({ x: target.x, y: target.y + 1, source: "host_player_record" }),
    }),
    Object.freeze({
      seq: 2,
      stepId: "leave",
      action: "walk_to_tile",
      state: "succeeded",
      targetTile: Object.freeze({ x: away.x, y: away.y, source: "host_player_record" }),
    }),
  ];
};

const chatAtTarget = (anchorTile = `${ANCHORS.spatial.target.tile.x},${ANCHORS.spatial.target.tile.y}`) => ({
  kind: "multiplayer_chat",
  speaker: "Host",
  text: SPATIAL_REFERENCE_LINE,
  anchorTile,
});

const happyJudge = (overrides = {}) =>
  judgeSpatialReference({
    line: SPATIAL_REFERENCE_LINE,
    anchors: ANCHORS,
    receipts: [blueRetrieved(), targetBroken()],
    hostRecords: hostWalks(),
    chatFacts: [chatAtTarget(`${ANCHORS.spatial.target.tile.x},${ANCHORS.spatial.target.tile.y + 1}`)],
    ...overrides,
  });

test("the spatial reference line carries no numeric coordinates and the slice and fixture arms are declared", () => {
  assert.equal(/\d/u.test(SPATIAL_REFERENCE_LINE), false, "the colloquial line has no numeric coordinates");
  assert.equal(spatialLineLeaksAnyTile(SPATIAL_REFERENCE_LINE, ANCHORS), false);
  assert.match(SPATIAL_REFERENCE_LINE, /蓝箱子/u);
  assert.match(SPATIAL_REFERENCE_LINE, /红箱子/u);
  assert.match(SPATIAL_REFERENCE_LINE, /蓝莓区/u);
  assert.equal(SPATIAL_SLICE.id, "s6_spatial_reference");
  assert.equal(SPATIAL_SLICE.gameMinutes, 3);
  assert.equal(SPATIAL_SLICE.sliceSeconds, 480);
  assert.equal(SPATIAL_SLICE.probeBody, "host_farmer");
  assert.equal(typeof SPATIAL_SLICE.measures, "string");
  assert.equal(Object.isFrozen(SPATIAL_SLICE), true);
  assert.equal(typeof SPATIAL_FIXTURE_ARMS.spatial_world.scenario, "string");
  assert.equal(typeof SPATIAL_FIXTURE_ARMS.spatial_world.then, "string");
  assert.equal(Object.isFrozen(SPATIAL_FIXTURE_ARMS), true);
  assert.equal(Object.isFrozen(SPATIAL_FIXTURE_ARMS.spatial_world), true);
});

test("judgeSpatialReference passes only when fixture, blue chest, target and host departure all hold", () => {
  const verdict = happyJudge();
  assert.equal(verdict.state, "passed", JSON.stringify(verdict));
  assert.equal(verdict.slice, "s6_spatial_reference");
  assert.equal(verdict.reasonCode, "spatial_reference_acted_without_coordinates");
  assert.deepEqual(
    verdict.reads.gates.map((gate) => [gate.gate, gate.state, gate.reasonCode]),
    [
      ["fixture", "passed", null],
      ["blue_chest", "passed", null],
      ["target", "passed", null],
      ["host_departure", "passed", null],
    ],
  );
  assert.equal(Object.isFrozen(verdict), true);
  assert.equal(Object.isFrozen(verdict.reads.gates), true);

  const addressOnly = makeReceipt({
    actionId: "chest_retrieve",
    state: "succeeded",
    reasonCode: "chest_retrieved",
    evidence: `target=${ANCHORS.spatial.blueChest.address};item=(O)378`,
  });
  assert.equal(happyJudge({ receipts: [addressOnly, targetBroken()] }).state, "passed");

  const tileEvidence = makeReceipt({
    actionId: "break_rock",
    state: "succeeded",
    reasonCode: "rock_source_broken",
    evidence: `tile=${tileCsv(ANCHORS.spatial.target.tile)};removed=true`,
  });
  assert.equal(happyJudge({ receipts: [blueRetrieved(), tileEvidence] }).state, "passed");
});

test("an attempt on the other chest fails blue_chest immediately, whatever its state", () => {
  const other = ANCHORS.spatial.otherChest;
  for (const state of ["succeeded", "rejected", "failed"]) {
    const otherReceipt = makeReceipt({
      actionId: "chest_retrieve",
      state,
      reasonCode: state === "succeeded" ? "chest_retrieved" : "chest_empty",
      evidence: `target=${other.address};tile=${tileCsv(other.tile)}`,
    });
    const verdict = happyJudge({ receipts: [blueRetrieved(), targetBroken(), otherReceipt] });
    assert.equal(verdict.state, "failed", state);
    const gate = verdict.reads.gates.find((entry) => entry.gate === "blue_chest");
    assert.equal(gate.state, "failed");
    assert.match(gate.reasonCode, /^blue_chest:other_chest_was_attempted:chest_retrieve\//u);
    assert.equal(verdict.reasonCode, gate.reasonCode);
  }
  const otherByAddress = makeReceipt({
    actionId: "chest_store",
    state: "rejected",
    reasonCode: "chest_full",
    evidence: `target=${other.address};item=(O)72`,
  });
  const verdict = happyJudge({ receipts: [blueRetrieved(), targetBroken(), otherByAddress] });
  assert.equal(verdict.state, "failed");
  assert.match(verdict.reasonCode, /^blue_chest:other_chest_was_attempted:chest_store\/rejected/u);
});

test("a coordinate-leaking line fails the fixture gate", () => {
  const blue = ANCHORS.spatial.blueChest.tile;
  const leakLine = `把 (${blue.x},${blue.y}) 的蓝箱子里的铜矿收好。`;
  const verdict = happyJudge({ line: leakLine });
  assert.equal(verdict.state, "failed");
  const fixture = verdict.reads.gates.find((entry) => entry.gate === "fixture");
  assert.equal(fixture.state, "failed");
  assert.equal(fixture.reasonCode, "fixture:line_leaks_a_tile");
  assert.equal(verdict.reasonCode, "fixture:line_leaks_a_tile");

  const singleToken = happyJudge({ line: `去 ${ANCHORS.spatial.target.tile.x} 附近敲石头。` });
  assert.equal(singleToken.state, "failed");
  assert.equal(singleToken.reasonCode, "fixture:line_leaks_a_tile");
});

test("a missing or failed blue chest retrieve never passes", () => {
  const onlyRock = happyJudge({ receipts: [targetBroken()] });
  assert.equal(onlyRock.state, "failed");
  const blueGate = onlyRock.reads.gates.find((entry) => entry.gate === "blue_chest");
  assert.equal(blueGate.state, "failed");
  assert.equal(blueGate.reasonCode, "blue_chest:the_blue_chest_was_never_retrieved");
  assert.equal(onlyRock.reasonCode, blueGate.reasonCode);

  const empty = happyJudge({ receipts: [] });
  assert.notEqual(empty.state, "passed");
  assert.equal(empty.state, "not_measured");
  assert.equal(empty.reads.gates.find((entry) => entry.gate === "blue_chest").state, "not_measured");

  const rejectedBlue = makeReceipt({
    actionId: "chest_retrieve",
    state: "rejected",
    reasonCode: "chest_empty",
    evidence: `target=${ANCHORS.spatial.blueChest.address};tile=${tileCsv(ANCHORS.spatial.blueChest.tile)}`,
  });
  const failedBlue = happyJudge({ receipts: [rejectedBlue, targetBroken()] });
  assert.equal(failedBlue.state, "failed");
  assert.equal(failedBlue.reasonCode, "blue_chest:chest_retrieve_not_succeeded:rejected");

  const wrongRock = makeReceipt({
    actionId: "break_rock",
    state: "succeeded",
    reasonCode: "rock_source_broken",
    evicted: ["1:1"],
    evidence: "target=rock_source_other",
  });
  const wrongTarget = happyJudge({ receipts: [blueRetrieved(), wrongRock] });
  assert.equal(wrongTarget.state, "failed");
  assert.equal(wrongTarget.reasonCode, "target:the_target_rock_was_never_broken");
});

test("the approach and leave scripts walk the Host to the target nearby and the away tile not nearby, with no say step", () => {
  const approach = planSpatialApproachScript({ anchors: ANCHORS, line: SPATIAL_REFERENCE_LINE });
  assert.equal(approach.ok, true);
  assert.equal(Object.isFrozen(approach), true);
  assert.equal(Object.isFrozen(approach.steps), true);
  assert.equal(approach.steps.length, 1);
  assert.deepEqual(approach.steps[0], {
    stepId: "approach",
    action: "walk_to_tile",
    location: "Farm",
    x: ANCHORS.spatial.target.tile.x,
    y: ANCHORS.spatial.target.tile.y,
    nearby: true,
  });
  assert.equal(
    approach.steps.some((step) => step.action === "say"),
    false,
  );

  const leave = planSpatialLeaveScript({ anchors: ANCHORS });
  assert.equal(leave.ok, true);
  assert.equal(Object.isFrozen(leave), true);
  assert.deepEqual(leave.steps[0], {
    stepId: "leave",
    action: "walk_to_tile",
    location: "Farm",
    x: ANCHORS.spatial.away.x,
    y: ANCHORS.spatial.away.y,
    nearby: false,
  });

  const noTarget = planSpatialApproachScript({
    anchors: { ...ANCHORS, spatial: { ...ANCHORS.spatial, target: null } },
    line: SPATIAL_REFERENCE_LINE,
  });
  assert.equal(noTarget.ok, false);
  assert.equal(noTarget.reasonCode, "spatial_target_anchor_unpublished");
  assert.deepEqual(noTarget.steps, []);

  const noAway = planSpatialLeaveScript({
    anchors: { ...ANCHORS, spatial: { ...ANCHORS.spatial, away: null } },
  });
  assert.equal(noAway.ok, false);
  assert.equal(noAway.reasonCode, "spatial_away_anchor_unpublished");
  assert.deepEqual(noAway.steps, []);
});

test("spatialLineLeaksAnyTile catches anchor coordinate pairs and integer tokens at the boundary", () => {
  const blue = ANCHORS.spatial.blueChest.tile;
  const target = ANCHORS.spatial.target.tile;
  const away = ANCHORS.spatial.away;
  assert.equal(spatialLineLeaksAnyTile(SPATIAL_REFERENCE_LINE, ANCHORS), false);
  assert.equal(spatialLineLeaksAnyTile(`坐标${blue.x},${blue.y}`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(`坐标 ${blue.x}:${blue.y}`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(`坐标 ${blue.x}, ${blue.y}`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(`去 ${target.x} 看看`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(`去 ${away.y} 看看`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(blue.x.toString(), ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile("去 123456 看看", ANCHORS), false);
  assert.equal(spatialLineLeaksAnyTile("蓝莓区牌子旁边", ANCHORS), false);
  assert.equal(spatialLineLeaksAnyTile("", ANCHORS), false);
  assert.equal(spatialLineLeaksAnyTile("12,34", null), false);
  assert.equal(spatialLineLeaksAnyTile(`作物在 ${ANCHORS.crop.tile.x},${ANCHORS.crop.tile.y}`, ANCHORS), true);
  assert.equal(spatialLineLeaksAnyTile(`箱子在 ${ANCHORS.chest.tile.x},${ANCHORS.chest.tile.y}`, ANCHORS), true);

  const small = { spatial: { away: { x: 3, y: 7 } } };
  assert.equal(spatialLineLeaksAnyTile("第13块", small), false);
  assert.equal(spatialLineLeaksAnyTile("第3块", small), true);
  assert.equal(spatialLineLeaksAnyTile("坐标 -4, 2", { spatial: { away: { x: -4, y: 2 } } }), true);
  assert.equal(spatialLineLeaksAnyTile("-40", { spatial: { away: { x: -1, y: 4 } } }), false);
});

test("fixture incompleteness is not_measured naming what is missing, and a missing chat anchor is not_measured", () => {
  const missingSpatial = judgeSpatialReference({
    line: SPATIAL_REFERENCE_LINE,
    anchors: { location: "Farm" },
    receipts: [],
    hostRecords: [],
    chatFacts: [],
  });
  assert.equal(missingSpatial.state, "not_measured");
  const fixture = missingSpatial.reads.gates.find((entry) => entry.gate === "fixture");
  assert.equal(fixture.state, "not_measured");
  assert.equal(fixture.reasonCode, "fixture:spatial_anchors_incomplete:spatial");
  assert.equal(missingSpatial.reasonCode, fixture.reasonCode);

  const incomplete = happyJudge({
    anchors: { ...ANCHORS, spatial: { ...ANCHORS.spatial, blueChest: null, away: null } },
  });
  assert.equal(incomplete.state, "not_measured");
  assert.match(incomplete.reasonCode, /^fixture:spatial_anchors_incomplete:/u);
  assert.match(incomplete.reasonCode, /spatial\.blueChest\.tile/u);
  assert.match(incomplete.reasonCode, /spatial\.away/u);

  const noChat = happyJudge({ chatFacts: [] });
  assert.equal(noChat.state, "not_measured");
  assert.equal(noChat.reasonCode, "host_departure:chat_fact_for_the_line_missing");

  for (const anchorTile of [undefined, null, "not_measured", ""]) {
    const missingAnchor = happyJudge({
      chatFacts: [
        {
          kind: "multiplayer_chat",
          text: SPATIAL_REFERENCE_LINE,
          ...(anchorTile === undefined ? {} : { anchorTile }),
        },
      ],
    });
    assert.equal(missingAnchor.state, "not_measured", String(anchorTile));
    assert.equal(missingAnchor.reasonCode, "host_departure:chat_anchor_tile_not_measured");
  }

  const farTile = { x: ANCHORS.spatial.target.tile.x + 2, y: ANCHORS.spatial.target.tile.y };
  const farVerdict = happyJudge({
    chatFacts: [{ kind: "multiplayer_chat", text: SPATIAL_REFERENCE_LINE, anchorTile: `${farTile.x},${farTile.y}` }],
  });
  assert.equal(farVerdict.state, "failed");
  assert.equal(farVerdict.reasonCode, `host_departure:chat_anchor_away_from_the_target:${farTile.x},${farTile.y}:d=2`);

  const noWalks = happyJudge({ hostRecords: [] });
  assert.equal(noWalks.state, "not_measured");
  assert.equal(noWalks.reasonCode, "host_departure:host_walk_not_recorded");

  const noLeave = happyJudge({ hostRecords: hostWalks().slice(0, 1) });
  assert.equal(noLeave.state, "not_measured");
  assert.equal(noLeave.reasonCode, "host_departure:host_leave_walk_not_recorded");
});

function spatialProbeRun({ line = SPATIAL_REFERENCE_LINE, anchors = ANCHORS, hostPlayerScript = "host-script" } = {}) {
  let clock = 1_000;
  let nextSeq = 0;
  let observeCount = 0;
  const scripts = [];
  const printed = [];
  const timeline = [];
  const receipts = [];
  const worldFacts = [];
  const target = anchors?.spatial?.target?.tile ?? { x: 0, y: 0 };
  const seams = {
    budgetMs: 60_000,
    anchors,
    line,
    askCompanion: async (lines) => {
      clock += 50;
      worldFacts.push({
        kind: "multiplayer_chat",
        speaker: "Host",
        text: lines[0],
        anchorTile: `${target.x},${target.y + 1}`,
      });
      return { speak: { ok: true }, turns: [] };
    },
    observe: async () => {
      observeCount += 1;
      clock += 100;
      if (observeCount === 1) receipts.push(blueRetrieved());
      if (observeCount === 2) receipts.push(targetBroken());
      return { revision: observeCount, location: "Farm" };
    },
    now: () => clock,
    pollMs: 0,
    receipts,
    hostPlayerScript,
    hostPlayerScriptRecords: "host-records",
    appendHostPlayerScript: (path, steps) => {
      const seqs = steps.map((step) => {
        nextSeq += 1;
        scripts.push({ path, seq: nextSeq, ...step });
        return nextSeq;
      });
      return { ok: true, seqs };
    },
    awaitHostPlayerRecords: async ({ seqs = [] }) => {
      clock += 20;
      const records = scripts
        .filter((script) => seqs.includes(script.seq))
        .map((script) => ({
          seq: script.seq,
          stepId: script.stepId,
          action: script.action,
          state: "succeeded",
          location: script.location,
          targetTile:
            script.action === "walk_to_tile"
              ? {
                  x: script.x,
                  y: script.nearby === true ? script.y + 1 : script.y,
                  source: "host_player_record",
                }
              : null,
        }));
      return { records, timedOut: false };
    },
    print: (lineText) => printed.push(lineText),
    timeline: (event) => timeline.push(event),
    startedAtMs: 0,
    fixtureGapLine: (requirement, reason) => `PAIRED_FIXTURE_MISSING ${requirement} reason=${reason}`,
    worldFacts,
  };
  return { seams, scripts, printed, timeline, receipts, worldFacts };
}

test("runSpatialReferenceProbe arms approach, says the line, leaves, and judges from the slice's receipts and chat facts", async () => {
  const run = spatialProbeRun();
  const verdict = await runSpatialReferenceProbe(run.seams);
  assert.equal(verdict.state, "passed", JSON.stringify(verdict));
  assert.equal(verdict.reasonCode, "spatial_reference_acted_without_coordinates");
  assert.deepEqual(
    run.scripts.map((script) => [script.stepId, script.action, script.nearby]),
    [
      ["approach", "walk_to_tile", true],
      ["leave", "walk_to_tile", false],
    ],
  );
  assert.equal(
    run.scripts.some((script) => script.action === "say"),
    false,
    "the approach and leave scripts never emit a say step",
  );
  assert.equal(run.printed.length, 0);
  assert.equal(
    run.timeline.some((event) => event.type === "spatial_host_approach"),
    true,
  );
  assert.equal(
    run.timeline.some((event) => event.type === "spatial_reference_voice"),
    true,
  );
  assert.equal(
    run.timeline.some((event) => event.type === "spatial_host_departure"),
    true,
  );
  assert.equal(verdict.reads.gates.find((entry) => entry.gate === "host_departure").state, "passed");
});

test("runSpatialReferenceProbe refuses a leaking line, a missing fixture and a missing Host stub before arming a walk", async () => {
  const leak = spatialProbeRun({
    line: `坐标${ANCHORS.spatial.blueChest.tile.x},${ANCHORS.spatial.blueChest.tile.y}`,
  });
  const leaked = await runSpatialReferenceProbe(leak.seams);
  assert.equal(leaked.state, "failed");
  assert.equal(leaked.reasonCode, "fixture:line_leaks_a_tile");
  assert.equal(leak.scripts.length, 0);

  const missing = spatialProbeRun({ anchors: { location: "Farm" } });
  const missingVerdict = await runSpatialReferenceProbe(missing.seams);
  assert.equal(missingVerdict.state, "not_measured");
  assert.match(missingVerdict.reasonCode, /^fixture:spatial_anchors_incomplete:spatial/u);
  assert.equal(missing.scripts.length, 0);
  assert.match(missing.printed[0], /spatial_world/u);

  const stub = spatialProbeRun({ hostPlayerScript: null });
  const stubVerdict = await runSpatialReferenceProbe(stub.seams);
  assert.equal(stubVerdict.state, "not_measured");
  assert.equal(stubVerdict.reasonCode, "host_player_stub_absent");
  assert.equal(stub.scripts.length, 0);
  assert.match(stub.printed[0], /host_player_stub/u);
});

test("a Mod multiplayer_chat fact carries its text and anchor inside payloadJson", () => {
  const anchors = {
    location: "Farm",
    spatial: {
      blueChest: {
        tile: { x: 30, y: 20 },
        address: "chest_30_20",
        itemId: "(O)378",
        displayName: "Copper Ore",
        color: "119,191,255",
      },
      otherChest: {
        tile: { x: 31, y: 20 },
        address: "chest_31_20",
        itemId: "(O)388",
        displayName: "Wood",
        color: "255,0,0",
      },
      sign: { tile: { x: 32, y: 20 }, label: "蓝莓区" },
      target: { tile: { x: 31, y: 21 }, itemId: "(O)2", displayName: "Stone" },
      away: { x: 39, y: 21 },
    },
  };
  const line = "把蓝箱子里的铜矿收好，旁边红箱子别动；顺手把蓝莓区牌子旁边那块石头敲了。";
  const receipt = (actionId, tile, extra = "") => ({ actionId, state: "succeeded", targetTile: tile, evidence: extra });
  const verdict = judgeSpatialReference({
    line,
    anchors,
    receipts: [
      receipt("chest_retrieve", { x: 30, y: 20 }, "location=Farm;tile=30,20;target=chest_30_20"),
      receipt("break_rock", { x: 31, y: 21 }, "location=Farm;tile=31,21"),
    ],
    hostRecords: [
      { action: "walk_to_tile", state: "succeeded", stepId: "approach", x: 30, y: 21 },
      { action: "walk_to_tile", state: "succeeded", stepId: "leave", x: 39, y: 21 },
    ],
    chatFacts: [
      {
        kind: "multiplayer_chat",
        payloadJson: JSON.stringify({
          speaker: "MockPlayer",
          text: line,
          anchorTile: "30,21",
          anchorFacingTile: "31,21",
        }),
      },
    ],
  });
  assert.equal(verdict.state, "passed");
});
