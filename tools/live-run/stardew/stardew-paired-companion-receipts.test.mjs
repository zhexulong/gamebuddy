import assert from "node:assert/strict";
import test from "node:test";

import { createProgramReceiptSync, summarizeReceiptActions } from "./stardew-paired-companion-receipts.mjs";

const TILL_DETAIL =
  "location=Farm;target=47,17;tool_selected=hoe;slot=1;tool_before=pickaxe;slot_before=3;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=42,12:52,22;tiles_changed=1;changed=47:17;stamina_before=166.3;stamina_after=164.3;stamina_delta=-2;expected_stamina_cost=2";

test("createProgramReceiptSync feeds settled programme nodes into receipts, timeline, and deduplicates requestIds", async () => {
  const receipts = [
    {
      requester: "companion",
      actionId: "move_to_tile",
      requestId: "req_pipe_overlap",
      executionId: "exec_1",
      state: "succeeded",
      reasonCode: "target_reached",
      revision: 10,
      evidence: { detail: "tile=47,16" },
      evicted: [],
      targetTile: { x: 47, y: 16 },
      tGameMs: 100,
      atMs: 50,
    },
  ];
  const timelineEntries = [];
  let progressTicks = 0;

  let currentPrograms = [
    {
      programId: "plan_82",
      nodes: [
        {
          nodeId: "n01",
          nodeAttempt: 1,
          actionId: "move_to_tile",
          state: "succeeded",
          postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_pipe_overlap:revision=10",
        },
        {
          nodeId: "n02",
          nodeAttempt: 1,
          actionId: "till_soil",
          state: "succeeded",
          x: 47,
          y: 17,
          receiptReasonCode: "soil_tilled",
          evidence: TILL_DETAIL,
          postconditionVerification: "route_reentrant_terminal:state=Succeeded:request=req_prog_till:revision=12",
        },
        {
          nodeId: "n03",
          nodeAttempt: 1,
          actionId: "plant_seed",
          state: "running",
        },
      ],
    },
  ];

  const client = {
    async programStatus() {
      return { code: "found", snapshot: null, programs: currentPrograms };
    },
  };

  const sync = createProgramReceiptSync({
    getClient: () => client,
    receipts,
    timeline: (entry) => timelineEntries.push(entry),
    onProgress: () => {
      progressTicks += 1;
    },
    startedAtMs: 1_000,
    now: () => 2_500,
    readClockHhmm: () => "0930",
  });

  const firstAdded = await sync.sync(true);
  assert.equal(firstAdded, 1, "only settled non-overlapping till_soil is added");
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].actionId, "till_soil");
  assert.equal(receipts[1].reasonCode, "soil_tilled");
  assert.deepEqual(receipts[1].targetTile, { x: 47, y: 17, source: "evidence.target" });
  assert.equal(timelineEntries.length, 1);
  assert.equal(timelineEntries[0].type, "execution_receipt");
  assert.equal(progressTicks, 1);

  // Second poll with unchanged snapshot adds nothing.
  const secondAdded = await sync.sync(true);
  assert.equal(secondAdded, 0);
  assert.equal(receipts.length, 2);

  // Expanding a settled for_each batch feeds inner row reasonCode + coordinates + summary tally.
  currentPrograms = [
    ...currentPrograms,
    {
      programId: "plan_99",
      nodes: [
        {
          nodeId: "n01",
          nodeAttempt: 1,
          actionId: "for_each",
          state: "succeeded",
          evidence: JSON.stringify({
            rows: [
              {
                x: 48,
                y: 17,
                action: "water_crop",
                state: "succeeded",
                reasonCode: "crop_watered",
                detail: "location=Farm;target=48,17",
              },
            ],
          }),
        },
      ],
    },
  ];
  const thirdAdded = await sync.sync(true);
  assert.equal(thirdAdded, 1);
  assert.equal(receipts[2].actionId, "water_crop");
  assert.equal(receipts[2].reasonCode, "crop_watered");
  assert.deepEqual(receipts[2].targetTile, { x: 48, y: 17, source: "evidence.target" });
  assert.deepEqual(summarizeReceiptActions(receipts), {
    move_to_tile: 1,
    till_soil: 1,
    water_crop: 1,
  });
});
