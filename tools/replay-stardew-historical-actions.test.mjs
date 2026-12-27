import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadCompletionContractJudge } from "./lib/live-action-completion-contract.mjs";
import { fromTimeline } from "./record-stardew-live-receipts.mjs";
import { replayHistoricalActions } from "./replay-stardew-historical-actions.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const CLI = join(HERE, "replay-stardew-historical-actions.mjs");
const LIVE_RECEIPTS = JSON.parse(
  readFileSync(join(ROOT, "host", "src", "test-fixtures", "stardew-live-receipts.json"), "utf8"),
);
const fixtureReceipt = (actionId) => LIVE_RECEIPTS.receipts.find((receipt) => receipt.actionId === actionId);
const wireDetail = (evidence) =>
  Object.entries(evidence)
    .map(([key, value]) => `${key}=${value}`)
    .join(";");

function receiptPayload(actionId, state, reasonCode, evidence) {
  return { actionId, state, reasonCode, ...(evidence === undefined ? {} : { evidence }) };
}

function timelineRow(shape, payload) {
  const row = {
    type: "execution_receipt",
    atMs: 1,
    reasonCode: payload.reasonCode,
    ...(payload.evidence === undefined ? {} : { evidence: payload.evidence }),
  };
  row[shape] = payload;
  return JSON.stringify(row);
}

function runDirectory(t, lines) {
  const directory = mkdtempSync(join(tmpdir(), "gamebuddy-replay-historical-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "timeline.jsonl"), `${lines.join("\n")}\n`);
  return directory;
}

test("replay classifies every receipt shape and judges every succeeded receipt with the Host contract", async (t) => {
  const daily = fixtureReceipt("accept_daily_quest");
  const order = fixtureReceipt("accept_special_order");
  const dailyPayload = receiptPayload(daily.actionId, "succeeded", daily.reasonCode, {
    detail: wireDetail(daily.evidence),
  });
  const orderPayload = receiptPayload(order.actionId, "succeeded", order.reasonCode, {
    detail: wireDetail(order.evidence),
  });
  const refusedPayload = receiptPayload("place_owned_object", "succeeded", "placed", { detail: "x=1" });
  const directory = runDirectory(t, [
    timelineRow("worldFactPayload", dailyPayload),
    timelineRow("payload", orderPayload),
    timelineRow("worldFactPayload", refusedPayload),
    timelineRow("payload", receiptPayload("place_owned_object", "rejected", "inventory_full", { detail: "slot=1" })),
    timelineRow("worldFactPayload", receiptPayload("place_owned_object", "failed", "blocked", { detail: "slot=1" })),
    timelineRow("payload", receiptPayload("move_to_tile", "accepted", "move_accepted", { detail: "tile=1,1" })),
    JSON.stringify({ type: "snapshot", payload: { revision: 1 } }),
  ]);

  assert.deepEqual(
    fromTimeline(directory).map((entry) => [entry.actionId, entry.reasonCode]),
    [
      [daily.actionId, daily.reasonCode],
      [order.actionId, order.reasonCode],
      ["place_owned_object", "placed"],
    ],
  );

  const judge = await loadCompletionContractJudge();
  const result = replayHistoricalActions({ runDirectories: [directory], judge });
  assert.deepEqual(result.counts, {
    examined: 6,
    succeeded: 3,
    accepted: 2,
    unfinished: 0,
    refused: 1,
    rejected: 1,
    skipped: 2,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.payloadFormats, { worldFactPayload: 3, payload: 3, unknown: 0 });
  assert.deepEqual(result.refused, [
    {
      run: basename(directory),
      line: 3,
      actionId: "place_owned_object",
      reasonCode: "placed",
      refusal: "evidence_does_not_hold:placed",
      detail: "x=1",
    },
  ]);
});

test("the CLI prints the stable summary and exits nonzero on the first refused receipt", (t) => {
  const daily = fixtureReceipt("accept_daily_quest");
  const dailyPayload = receiptPayload(daily.actionId, "succeeded", daily.reasonCode, {
    detail: wireDetail(daily.evidence),
  });
  const green = runDirectory(t, [
    timelineRow("worldFactPayload", dailyPayload),
    timelineRow("payload", dailyPayload),
    timelineRow("payload", receiptPayload("place_owned_object", "rejected", "inventory_full", { detail: "slot=1" })),
    timelineRow("payload", receiptPayload("move_to_tile", "accepted", "move_accepted", { detail: "tile=1,1" })),
  ]);
  const greenRun = spawnSync(process.execPath, [CLI, green], { encoding: "utf8" });
  assert.equal(greenRun.status, 0, greenRun.stderr);
  assert.match(
    greenRun.stdout,
    /^examined 4 · succeeded 2 · accepted 2 · unfinished 0 · refused 0 · rejected 1 · skipped 1$/mu,
  );
  assert.match(greenRun.stdout, /^payloadFormats worldFactPayload 1 · payload 3 · unknown 0$/mu);
  assert.doesNotMatch(greenRun.stdout, /first refused:/u);

  const red = runDirectory(t, [
    timelineRow("worldFactPayload", dailyPayload),
    timelineRow("payload", receiptPayload("place_owned_object", "succeeded", "placed", { detail: "x=1" })),
  ]);
  const redRun = spawnSync(process.execPath, [CLI, red], { encoding: "utf8" });
  assert.notEqual(redRun.status, 0);
  assert.match(
    redRun.stdout,
    /^examined 2 · succeeded 2 · accepted 1 · unfinished 0 · refused 1 · rejected 0 · skipped 0$/mu,
  );
  assert.match(
    redRun.stdout,
    /^first refused: .*actionId=place_owned_object .*reasonCode=placed .*refusal=evidence_does_not_hold:placed .*detail=x=1$/mu,
  );

  const combinedRun = spawnSync(process.execPath, [CLI, green, red], { encoding: "utf8" });
  assert.notEqual(combinedRun.status, 0);
  assert.match(
    combinedRun.stdout,
    /^examined 6 · succeeded 4 · accepted 3 · unfinished 0 · refused 1 · rejected 1 · skipped 1$/mu,
  );
});

test("the CLI fails nonzero when the run directory, its timeline or the arguments are absent", (t) => {
  const empty = mkdtempSync(join(tmpdir(), "gamebuddy-replay-historical-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));

  const missingTimeline = spawnSync(process.execPath, [CLI, empty], { encoding: "utf8" });
  assert.notEqual(missingTimeline.status, 0);
  assert.match(missingTimeline.stderr, /timeline_absent:/u);

  const missingDirectory = spawnSync(process.execPath, [CLI, join(empty, "absent")], { encoding: "utf8" });
  assert.notEqual(missingDirectory.status, 0);
  assert.match(missingDirectory.stderr, /no run directory at /u);

  const noArguments = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.notEqual(noArguments.status, 0);
  assert.match(noArguments.stderr, /usage: node tools\/replay-stardew-historical-actions\.mjs/u);
});

test("a receipt row with no payload shape is examined as an unknown payload format instead of crashing", (t) => {
  const directory = runDirectory(t, [
    JSON.stringify({ type: "execution_receipt", atMs: 1, actionId: "unknown_shape", state: "rejected" }),
  ]);
  const judge = () => ({ accepted: false, refusal: "unexpected" });
  const result = replayHistoricalActions({ runDirectories: [directory], judge });
  assert.deepEqual(result.counts, {
    examined: 1,
    succeeded: 0,
    accepted: 0,
    unfinished: 0,
    refused: 0,
    rejected: 0,
    skipped: 1,
  });
  assert.deepEqual(result.payloadFormats, { worldFactPayload: 0, payload: 0, unknown: 1 });
});

test("a declared before-postcondition success is unfinished, not a refused completion", (t) => {
  const directory = runDirectory(t, [
    timelineRow(
      "payload",
      receiptPayload("break_rock", "succeeded", "rock_source_damaged", {
        detail: "durability_before=2;durability_after=1",
      }),
    ),
  ]);
  const judge = (actionId, receipt) =>
    actionId === "break_rock" && receipt.reasonCode === "rock_source_damaged"
      ? { accepted: false, refusal: "before_its_postcondition:rock_source_damaged" }
      : { accepted: false, refusal: "unexpected" };
  const result = replayHistoricalActions({ runDirectories: [directory], judge });
  assert.deepEqual(result.counts, {
    examined: 1,
    succeeded: 1,
    accepted: 0,
    unfinished: 1,
    refused: 0,
    rejected: 0,
    skipped: 0,
  });
  assert.equal(result.ok, true, "an explicitly unfinished success must not fail completion replay");
  assert.deepEqual(result.refused, []);
});
