import assert from "node:assert/strict";
import test from "node:test";

import {
  createPairedTimelineWriter,
  enrichPairedReceiptPayload,
  isDuplicateProgramStatusReceipt,
  preparePairedReceiptTimelineRecord,
} from "./paired-receipt-context.mjs";

test("enrichPairedReceiptPayload reads structured context from detail and snapshot without inventing missing fields", () => {
  const payload = Object.freeze({
    actionId: "place_owned_object",
    state: "rejected",
    reasonCode: "place_owned_object_not_owned_in_slot",
    evidence: {
      detail: "target=58,57;location=Farm;tile=55,22;slot=-1;slot_item=none;expected_item=(O)645;held=(O)334",
    },
  });
  const enriched = enrichPairedReceiptPayload(payload, {
    snapshot: { timeOfDay: 610, location: "鹈鹕镇" },
  });
  assert.equal(enriched.gameTime, 610);
  assert.equal(enriched.location, "Farm", "the receipt's own location token wins over the snapshot label");
  assert.equal(enriched.tile, "55,22");
  assert.equal(enriched.itemId, "(O)645");
  assert.equal(enriched.slot, -1);
  assert.equal(enriched.slotItem, "none");
  assert.equal(enriched.actionId, "place_owned_object");
  assert.equal(enriched.state, "rejected");
  assert.equal(enriched.reasonCode, "place_owned_object_not_owned_in_slot");
  assert.equal(payload.evidence.detail.includes("location=Farm;tile=55,22"), true);

  const fromSnapshot = enrichPairedReceiptPayload(
    {
      actionId: "machine_load",
      state: "failed",
      reasonCode: "machine_load_target_changed",
      evidence: { detail: "held=(O)334;target=65,19" },
    },
    { snapshot: { gameTime: "0910", location: "Farm" } },
  );
  assert.equal(fromSnapshot.gameTime, "0910");
  assert.equal(fromSnapshot.location, "Farm");
  assert.equal(fromSnapshot.tile, "65,19");
  assert.equal(fromSnapshot.itemId, "(O)334");
  assert.equal("slot" in fromSnapshot, false, "an absent slot is omitted, not fabricated");
  assert.equal("slotItem" in fromSnapshot, false);

  const named = enrichPairedReceiptPayload(
    { evidence: { detail: "target=machine_1;named_tile=7,8;item=(O)1;held=(O)2" } },
    { snapshot: { location: "Town" } },
  );
  assert.equal(named.tile, "7,8");
  assert.equal(named.itemId, "(O)1");
  assert.equal(named.location, "Town");

  const fallback = enrichPairedReceiptPayload(
    { actionId: "cut_weeds", evidence: null },
    { fallbackDetail: "location=Farm;tile=4,5;slot=3;slot_item=stone" },
  );
  assert.equal(fallback.location, "Farm");
  assert.equal(fallback.tile, "4,5");
  assert.equal(fallback.slot, 3);
  assert.equal(fallback.slotItem, "stone");

  const empty = enrichPairedReceiptPayload({ actionId: "move_to_tile", evidence: { detail: "target=stone_1" } });
  assert.deepEqual(empty, { actionId: "move_to_tile", evidence: { detail: "target=stone_1" } });
});

test("enrichPairedReceiptPayload preserves existing structured fields before tokens", () => {
  const enriched = enrichPairedReceiptPayload(
    {
      gameTime: "0700",
      location: "Coop",
      tile: { x: 3, y: 4 },
      itemId: "(O)9",
      slot: "4",
      slotItem: "stone",
      evidence: { detail: "location=Farm;tile=9,9;slot=9;slot_item=coal;item=(O)1;expected_item=(O)2" },
    },
    { snapshot: { timeOfDay: 1200, location: "Town" } },
  );
  assert.equal(enriched.gameTime, "0700");
  assert.equal(enriched.location, "Coop");
  assert.equal(enriched.tile, "3,4");
  assert.equal(enriched.itemId, "(O)9");
  assert.equal(enriched.slot, 4);
  assert.equal(enriched.slotItem, "stone");
});

test("preparePairedReceiptTimelineRecord enriches native receipts and preserves derived identity fields", () => {
  const native = preparePairedReceiptTimelineRecord(
    {
      atMs: 12,
      type: "execution_receipt",
      requester: "companion",
      payload: {
        actionId: "place_owned_object",
        state: "rejected",
        reasonCode: "place_owned_object_not_owned_in_slot",
        evidence: { detail: "location=Farm;tile=55,22;slot=-1;slot_item=none;expected_item=(O)645" },
      },
    },
    { snapshot: { timeOfDay: 620, location: "Farm" }, recordedReceipts: [] },
  );
  assert.equal(native.payload.gameTime, 620);
  assert.equal(native.payload.location, "Farm");
  assert.equal(native.payload.tile, "55,22");
  assert.equal(native.payload.itemId, "(O)645");
  assert.equal(native.payload.slot, -1);
  assert.equal(native.payload.slotItem, "none");

  const derived = preparePairedReceiptTimelineRecord(
    {
      atMs: 20,
      type: "execution_receipt",
      requester: "companion",
      source: "program_status",
      executionId: "exec_from_row",
      requestId: "req_from_row",
      revision: 7,
      payload: {
        programId: "plan_1",
        nodeId: "n01",
        actionId: "until_replaced_by_no_match",
        state: "failed",
        reasonCode: "unique_reason",
        evidence: { detail: "tile=60,24" },
      },
    },
    { snapshot: { timeOfDay: 620, location: "Farm" }, recordedReceipts: [] },
  );
  assert.notEqual(derived, null);
  assert.equal(derived.payload.executionId, "exec_from_row");
  assert.equal(derived.payload.requestId, "req_from_row");
  assert.equal(derived.payload.revision, 7);
  assert.equal(derived.payload.gameTime, 620);
  assert.equal(derived.payload.tile, "60,24");

  const unchanged = preparePairedReceiptTimelineRecord(
    { type: "snapshot", payload: { timeOfDay: 600 } },
    { snapshot: { timeOfDay: 600 }, recordedReceipts: [] },
  );
  assert.deepEqual(unchanged, { type: "snapshot", payload: { timeOfDay: 600 } });
});

test("a derived program_status failure is skipped only when a matching native terminal receipt was recorded", () => {
  const native = [
    {
      requester: "companion",
      actionId: "fish_here",
      reasonCode: "fish_here_caught_junk",
      state: "failed",
      executionId: "exec_1",
      requestId: "req_1",
      revision: 3,
    },
  ];
  const derivedRecord = (overrides = {}) => ({
    atMs: 10,
    type: "execution_receipt",
    source: "program_status",
    payload: {
      programId: "plan_1",
      nodeId: "n01",
      actionId: "fish_here",
      state: "failed",
      reasonCode: "fish_here_caught_junk",
      evidence: { detail: "tile=82,75" },
      ...overrides,
    },
  });
  const duplicate = preparePairedReceiptTimelineRecord(derivedRecord(), {
    snapshot: { timeOfDay: 700 },
    recordedReceipts: native,
  });
  assert.equal(duplicate, null, "same action+reason terminal already recorded natively");
  assert.equal(isDuplicateProgramStatusReceipt(derivedRecord().payload, native), true);

  const differentReason = preparePairedReceiptTimelineRecord(derivedRecord({ reasonCode: "tile_target_absent" }), {
    recordedReceipts: native,
  });
  assert.notEqual(differentReason, null);

  const byRequest = preparePairedReceiptTimelineRecord(
    derivedRecord({ actionId: "water_crop", reasonCode: "crop_watered", state: "failed", requestId: "req_1" }),
    { recordedReceipts: native },
  );
  assert.equal(byRequest, null, "same requestId identifies the same execution terminal");

  const byExecution = preparePairedReceiptTimelineRecord(
    derivedRecord({ actionId: "water_crop", reasonCode: "crop_watered", executionId: "exec_1" }),
    { recordedReceipts: native },
  );
  assert.equal(byExecution, null, "same executionId identifies the same execution terminal");

  const conflictingIdentity = preparePairedReceiptTimelineRecord(
    derivedRecord({ requestId: "req_other", executionId: "exec_other" }),
    { recordedReceipts: native },
  );
  assert.notEqual(conflictingIdentity, null, "a conflicting execution identity is not a duplicate");

  const succeededNative = preparePairedReceiptTimelineRecord(derivedRecord(), {
    recordedReceipts: [{ ...native[0], state: "succeeded" }],
  });
  assert.notEqual(succeededNative, null, "a succeeded native receipt does not suppress a failure");

  const derivedAsBase = preparePairedReceiptTimelineRecord(derivedRecord(), {
    recordedReceipts: [{ ...native[0], source: "program_status" }],
  });
  assert.notEqual(derivedAsBase, null, "another program_status row is not a native receipt");

  const succeededDerived = preparePairedReceiptTimelineRecord(derivedRecord({ state: "succeeded" }), {
    recordedReceipts: native,
  });
  assert.notEqual(succeededDerived, null, "only failed derived rows are deduplicated");
});

test("createPairedTimelineWriter tracks snapshots, counts bytes, and suppresses duplicate program_status writes", () => {
  const written = [];
  let bytes = 0;
  const receipts = [];
  const timeline = createPairedTimelineWriter(
    "timeline.jsonl",
    receipts,
    (n) => (bytes += n),
    (_path, line) => written.push(JSON.parse(line)),
  );
  timeline({ type: "snapshot", payload: { timeOfDay: 630, location: "Farm" } });
  const native = { actionId: "fish_here", state: "failed", reasonCode: "fish_here_caught_junk" };
  receipts.push(native);
  timeline({ type: "execution_receipt", payload: { ...native, evidence: { detail: "tile=10,12" } } });
  const dup = { source: "program_status", actionId: "fish_here", state: "failed", reasonCode: "fish_here_caught_junk" };
  receipts.push(dup);
  timeline({ type: "execution_receipt", source: "program_status", payload: dup });

  assert.equal(written.length, 2);
  assert.equal(written[1].payload.gameTime, 630);
  assert.equal(written[1].payload.location, "Farm");
  assert.equal(written[1].payload.tile, "10,12");
  assert.ok(bytes > 0);
});
