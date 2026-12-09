import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  executeFresh,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { readFileSync } from "node:fs";
import { parseEvidence } from "./lib/native-local-runner-primitives.mjs";

const ACTION = "offer_gift_to_player";
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", ACTION];

/**
 * Offer a carried item to the other farmer standing within reach, and assert what the engine's own proposal says
 * afterwards.
 *
 * <p>
 * THE TERMINAL IS NOT THE SENDER'S TO MINT. `Farmer.team.SendProposal` stores the offer against the sender; only the
 * recipient's answer in `PendingProposalDialog` moves it to accepted or declined (`FarmerTeam.cs:1404-1420`). So this
 * gate asserts the two shapes the sender can be held to: the offer reached the team with the item the request named,
 * and an unanswered offer settles as `gift_unanswered` with `result=pending` rather than as a gift that arrived.
 * </p>
 */
export async function runOfferGiftToPlayerSmoke(
  client,
  receipts,
  config,
  { terminalTimeoutMs = 20_000 } = {},
) {
  const trace = [];
  const startedAt = Date.now();
  try {
    const before = await waitForActionableObservation(client, 60_000);
    // THE OTHER FARMER ARRIVES; HE IS NOT THERE AT t=0. Measured 2026-12-09 (`gift-gate-110123`): 349 ms after the client
    // launched `otherFarmers` was empty, and the runner answered `gift_recipient_none_in_reach_of_0` - true of the first frame
    // and false of the world. Presence is waited for, then reach is walked to.
    const doorStep = await leaveTheHouse(client, receipts);
    if (doorStep) {
      trace.push({
        step: "enter_exit",
        door: doorStep.door,
        walk: doorStep.walk,
        receipt: doorStep.receipt,
        evidence: doorStep.evidence,
      });
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    const afterDoor = await waitForActionableObservation(client, 60_000);
    trace.push({
      step: "after_door",
      location: afterDoor.self?.location ?? null,
      actorTile: afterDoor.self?.tile ?? null,
      otherFarmers: (afterDoor.otherFarmers ?? []).length,
      otherFarmersOmitted: afterDoor.otherFarmersOmitted ?? null,
      doorFound: Boolean(firstDoorTile(afterDoor)),
    });
    let carried = chooseGiftableItemOrNull(await waitForActionableObservation(client, 60_000));
    if (carried === null) {
      // TAKE THE OBJECT BEFORE WALKING AWAY FROM IT. `DiscoverChestStates` publishes a radius-6 window around her own
      // tile (`farmhandexecutioncontroller.cs:1230` gates it on an advertised container action); measured
      // `gift-gate-123700`, the chest list was empty after she walked to the host, while the fixture's chest at 43,9
      // sits five tiles from where the door walk leaves her (44,14). Measured `gift-gate-124235`, the take then
      // succeeded: item (O)388, chest stack 1 -> 0, inventory 30 -> 31.
      const taken = await takeOneFromAChest(client, receipts);
      trace.push({ step: "chest_retrieve", receipt: taken.summary, evidence: taken.evidence });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    const recipient = await waitForOtherFarmer(client, 60_000);
    // WALK UNTIL THE TWO BODIES ARE ACTUALLY ADJACENT. `standBeside` asks the engine for one tile next to where the host
    // stood when it looked; measured `gift-gate-125023` the gift was then refused `recipient_out_of_reach` because he had
    // moved on (his own script step walks him to 45,12). So the walk is re-decided from a fresh reading each time and the
    // offer's own authorisation comes from the same reading that saw the two of them side by side.
    let observedForOffer = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      observedForOffer = await waitForActionableObservation(client, 60_000);
      const mine = observedForOffer.self ?? {};
      const here = (observedForOffer.otherFarmers ?? []).find(
        (row) => row?.playerId === recipient.playerId,
      );
      if (here && Number.isInteger(mine.x) && Number.isInteger(mine.y)) {
        if (Math.max(Math.abs(here.x - mine.x), Math.abs(here.y - mine.y)) <= 1) break;
      }
      await standBeside(client, here ?? recipient);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    // ONE FRESH LOOK FOR BOTH HALVES: the slot the pack hands back and the revision the request authorises against must
    // come from the same reading. Measured `gift-gate-124420`, the offer carried the observation taken before the walk
    // and the Host answered `stale_native_snapshot`.
    observedForOffer = await waitForActionableObservation(client, 60_000);
    if (carried === null) carried = chooseGiftableItem(observedForOffer);
    const requestId = `native_local_offer_gift_${Date.now()}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action: ACTION,
      args: {
        slot: carried.slot,
        expectedTargetId: recipient.playerId,
        expectedQualifiedItemId: carried.qualifiedItemId,
      },
      snapshot: observedForOffer,
      timeoutMs: 30_000,
    });
    trace.push({
      action: ACTION,
      recipient: recipient.playerId,
      item: carried.qualifiedItemId,
      receipt: summarizeReceipt(accepted),
    });

    if (accepted.state !== "accepted" || accepted.reasonCode !== "gift_proposed")
      throw new Error(`offer_gift_refused:${accepted.reasonCode}`);

    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (terminal.executionId !== accepted.executionId || terminal.requestId !== requestId)
      throw new Error("offer_gift_terminal_identity_mismatch");
    const evidence = parseEvidence(terminal.evidence);
    // THE RECIPIENT'S OWN RECORD IS THE AUTHORITY FOR ACCEPTANCE (owner ruling, this run): the engine removes the team's
    // proposal the moment the recipient decides and that removal replicates, so the sender can only ever observe
    // `present/None` or `absent` - never `Accepted`. What this gate can therefore hold to is the recipient's own record of
    // what it answered, which the Host player's script channel writes while it presses the key for real.
    const recipientRecord = readRecipientAnswerRecord(evidence.sent_at);
    const unanswered =
      terminal.state === "uncertain" &&
      terminal.reasonCode === "gift_unanswered" &&
      evidence.result === "pending";
    const declined = terminal.state === "failed" && terminal.reasonCode === "gift_declined";
    const answered = terminal.state === "succeeded" && terminal.reasonCode === "gift_accepted";
    // THE PROPOSAL IS GONE, AND THE SENDER NEVER LEARNED WHICH WAY. The engine removes the team's entry the moment the
    // recipient decides and that removal replicates, so `accepted` is not observable here (measured `gift-gate-132109`:
    // the host answered Yes and the sender read `sender_saw_proposal=absent`). Reporting this as a pass is the honest
    // reading of the property the gate protects - the offer reached the team and the sender did not fabricate a decision.
    const gone =
      terminal.state === "uncertain" &&
      terminal.reasonCode === "gift_proposal_gone" &&
      evidence.result === "gone";
    const passed =
      Boolean(evidence.proposal_id) &&
      evidence.recipient_player_id === recipient.playerId &&
      evidence.qualified_item_id === carried.qualifiedItemId &&
      (unanswered || declined || answered || gone);
    return {
      state: passed ? "passed" : "blocked",
      topology: "native_local_player_fixture",
      // A `gone` proposal settles as accepted only when the recipient's own record says it answered - the sender's terminal
      // alone cannot tell acceptance from a decision it never saw.
      reasonCode: passed ? (gone && recipientRecord.answeredYes ? "gift_accepted_by_recipient_record" : terminal.reasonCode) : "offer_gift_postcondition_mismatch",
      recipient,
      carried,
      receipt: summarizeReceipt(terminal),
      evidence,
      recipientRecord,
      trace,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      state: "blocked",
      topology: "native_local_player_fixture",
      reasonCode: String(error instanceof Error ? error.message : error).slice(0, 256),
      latestReceipt: summarizeReceipt(client.state?.latestReceipt),
      trace,
      durationMs: Date.now() - startedAt,
    };
  }
}

async function waitForActionableObservation(client, timeoutMs) {
  // THE CLIENT CAN CONNECT BEFORE THE WORLD CAN ANSWER: measured `gift-gate-112347`, the run ended in 334 ms with
  // `native_snapshot_not_actionable` — a true sentence about a world still loading and a false one about the run. The same
  // harness asked 90 s later answered normally in every neighbouring run.
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await observeFresh(client, { actionable: true });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

async function leaveTheHouse(client, receipts) {
  // SAME-MAP ONLY. `FarmhandTargetDiscovery.DiscoverOtherFarmers` drops every farmer whose `currentLocation` is not the
  // local actor's own map (`!ReferenceEquals(other.currentLocation, location) → omitted += 1`), so a companion standing in
  // her cabin cannot see the host walking about on the Farm - measured 2026-12-09: `otherFarmers` stayed empty for 60 s
  // while the host's own placement record said Farm 45,9. The door is the engine's own tile (`humanDoor`), which is what
  // `enter_exit` addresses.
  const snapshot = await waitForActionableObservation(client, 60_000);
  const door = firstDoorTile(snapshot);
  if (!door) return false;
  const requestId = `native_local_gift_walk_${Date.now()}`;
  // THE DOOR TILE IS NOT A WALKABLE TILE: measured `gift-gate-111949`, `move_to_tile` onto (28,15) answered `no_native_path`
  // and `enter_exit` then answered `door_out_of_range`. So the walk targets the four orthogonal neighbours in turn and
  // keeps the first that the engine accepts; every refusal stays in the trace.
  const attempts = [];
  let walked = false;
  for (const [dx, dy] of [
    [0, 1],
    [1, 0],
    [-1, 0],
    [0, -1],
  ]) {
    const walk = await executeFresh(client, {
      requestId: `${requestId}_${dx}_${dy}`,
      idempotencyKey: `${requestId}_${dx}_${dy}_idem`,
      action: "move_to_tile",
      args: { x: door.x + dx, y: door.y + dy },
      snapshot,
      timeoutMs: 60_000,
    });
    attempts.push({ tile: { x: door.x + dx, y: door.y + dy }, receipt: summarizeReceipt(walk) });
    if (walk.state !== "rejected") {
      walked = true;
      // AN ACCEPTED WALK IS NOT AN ARRIVAL: measured `gift-gate-112146`, the walk to (28,16) was accepted, `enter_exit` was
      // issued in the same breath, and the engine answered `door_out_of_range` because she was still en route. So the walk's
      // own terminal is awaited before the door is addressed at all.
      await waitForTerminal(receipts, walk, 30_000);
      break;
    }
  }
  if (!walked) return { door, walk: attempts, receipt: null };
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const doorRequestId = `native_local_gift_door_${Date.now()}`;
  const receipt = await executeFresh(client, {
    requestId: doorRequestId,
    idempotencyKey: `${doorRequestId}_idem`,
    action: "enter_exit",
    args: { x: door.x, y: door.y },
    snapshot: await waitForActionableObservation(client, 60_000),
    timeoutMs: 60_000,
  });
  return { door, walk: attempts, receipt: summarizeReceipt(receipt), evidence: parseEvidence(receipt.evidence) };
}

function firstDoorTile(snapshot) {
  // `BridgeDoor` IS PUBLISHED AS `sourceX`/`sourceY` (`DescribeDoor` at farmhandexecutioncontroller.cs:1901 hands them in
  // that order, and the wire contract calls them by the same name). The first version of this runner asked for `x`/`y`,
  // which read as "no door" on a cabin that had one - measured `gift-gate-111217`, `doorFound:false`.
  //
  // AND THE DOOR HAS TO LEAD SOMEWHERE WORTH GOING: `gift-gate-113105` showed the first door on her map targeting
  // `Greenhouse:10,23` while the host stands on the Farm, so that door could never have put her beside him. Farm doors win.
  const candidates = [];
  for (const building of Array.isArray(snapshot.buildings) ? snapshot.buildings : [])
    if (building?.humanDoor) candidates.push({ ...building.humanDoor, targetLocation: building.humanDoorTargetLocation });
  for (const target of Array.isArray(snapshot.doorTargets) ? snapshot.doorTargets : []) candidates.push(target);
  const usable = candidates
    .map((entry) => ({
      x: Number.isInteger(entry?.sourceX) ? entry.sourceX : entry?.x,
      y: Number.isInteger(entry?.sourceY) ? entry.sourceY : entry?.y,
      targetLocation: entry?.targetLocation ?? null,
    }))
    .filter((tile) => Number.isInteger(tile.x) && Number.isInteger(tile.y));
  return usable.find((tile) => tile.targetLocation === "Farm") ?? usable[0] ?? null;
}

async function waitForOtherFarmer(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = await waitForActionableObservation(client, 60_000);
    const farmers = Array.isArray(snapshot.otherFarmers) ? snapshot.otherFarmers : [];
    const named = farmers.find((farmer) => farmer?.playerId !== undefined && String(farmer.playerId).length > 0);
    if (named) return named;
    if (Date.now() >= deadline) throw new Error(`gift_recipient_absent_after_${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function standBeside(client, recipient) {
  if (!Number.isInteger(recipient.x) || !Number.isInteger(recipient.y)) return;
  const snapshot = await waitForActionableObservation(client, 60_000);
  const mine = snapshot.self ?? {};
  if (Math.max(Math.abs(recipient.x - mine.x), Math.abs(recipient.y - mine.y)) <= 1) return;
  const requestId = `native_local_gift_walk_${Date.now()}`;
  await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: "move_to_tile",
    args: { x: recipient.x, y: recipient.y + 1 },
    snapshot,
    timeoutMs: 30_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}

function readRecipientAnswerRecord(sentAtMs) {
  // THE HOST PLAYER'S CHANNEL IS WHAT ANSWERED, AND IT SAYS SO IN ITS OWN RECORDS. The driver passes the path it armed the
  // channel with (`--host-player-script-records`), so a run can read the recipient's own sentence instead of inferring a
  // decision from a proposal the engine already deleted. Bounded and total: a missing file or unparsable line answers
  // `answeredYes: false` with the reason, never an exception that would hide the offer's own reading.
  const path = argumentValue("--host-player-script-records");
  if (!path) return { answeredYes: false, reason: "records_path_not_passed" };
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { answeredYes: false, reason: `records_unreadable:${path}` };
  }
  const answered = text
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    })
    .filter(
      (record) =>
        record?.action === "answer_question_yes" &&
        record?.state === "succeeded" &&
        record?.reasonCode === "answered_yes" &&
        (sentAtMs === undefined || Number(record?.atUnixMs) >= Number(sentAtMs) - 60_000),
    );
  return {
    answeredYes: answered.length > 0,
    reason: answered.length > 0 ? "answered_yes" : "recipient_never_answered",
    count: answered.length,
  };
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : null;
}

function chooseGiftableItemOrNull(snapshot) {
  try {
    return chooseGiftableItem(snapshot);
  } catch {
    return null;
  }
}

async function takeOneFromAChest(client, receipts) {
  // THE CHEST FAMILY IS `chests`, NOT `chestRetrieveTargets`. Measured `gift-gate-123358`: the observation publishes
  // `buildingChestTargets,chests,chestsSummary`, and a chest row carries `chestId`, its tile, and the `items` it holds
  // (`chest` in bridge-v1.schema.json). So the take names the chest it read and the item it saw in it.
  const snapshot = await waitForActionableObservation(client, 60_000);
  const chests = (Array.isArray(snapshot.chests) ? snapshot.chests : []).filter(
    (chest) => Number.isInteger(chest?.x) && Number.isInteger(chest?.y) && (chest.items ?? []).length > 0,
  );
  if (chests.length === 0) {
    const all = Array.isArray(snapshot.chests) ? snapshot.chests : [];
    const items = all.reduce((total, chest) => total + ((chest?.items ?? []).length), 0);
    throw new Error(`gift_item_none_carried_and_no_chest_with_items:chests=${all.length}:items=${items}`);
  }
  const chest = chests[0];
  const item = chest.items[0];
  const requestId = `native_local_gift_take_${Date.now()}`;
  const receipt = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: "chest_retrieve",
    // EXACTLY TWO ARGUMENTS, and the Host says so: `chest_retrieve: exactArgs(["chestId","expectedQualifiedItemId"])`
    // (protocol.ts:4324). A tile and a slot are not part of this envelope - the first attempt sent them and the Host
    // answered `bridge_rejected:invalid_envelope`.
    args: {
      chestId: chest.chestId,
      expectedQualifiedItemId: item.qualifiedItemId,
    },
    snapshot,
    timeoutMs: 30_000,
  });
  const terminal = await waitForTerminal(receipts, receipt, 30_000);
  return { summary: summarizeReceipt(terminal), evidence: parseEvidence(terminal.evidence) };
}
function chooseGiftableItem(snapshot) {
  // HER OWN PACK, NOT THE CHEST ACTION'S ELIGIBILITY LIST. `chestStoreTargets` names what `chest_store` could put
  // away; after a `chest_retrieve` succeeded (measured `gift-gate-124235`: item (O)388, inventory 30 -> 31) that list
  // was still empty and the offer answered `gift_item_none_carried`. `inventoryItemFacts` publishes what she actually
  // carries, with the slot and qualified id a request needs.
  const carried = [
    ...(Array.isArray(snapshot.inventoryItemFacts) ? snapshot.inventoryItemFacts : []),
    ...(Array.isArray(snapshot.chestStoreTargets) ? snapshot.chestStoreTargets : []),
  ];
  const giftable = carried.filter(
    (entry) =>
      typeof entry?.qualifiedItemId === "string" &&
      // A TOOL IS NEVER A GIFT: the handler refuses `gift_item_is_tool` (measured `gift-gate-124749`, where the chooser
      // handed over `(T)Axe`). Tools are the `(T)` family and everything else is fair to offer.
      !/^\(T\)/u.test(entry.qualifiedItemId) &&
      // AND A WEAPON IS A TOOL TO THE HANDLER TOO: measured `gift-gate-124903`, the next pick was `(W)47` and the same
      // `gift_item_is_tool` came back. The engine spells tools `(T)` and weapons `(W)`.
      !/^\(W\)/u.test(entry.qualifiedItemId) &&
      entry.qualifiedItemId.length > 0 &&
      (Number.isInteger(entry.slot) || entry.slot === 0),
  );
  if (giftable.length === 0) throw new Error("gift_item_none_carried");
  return giftable[0];
}

/** The one call this runner makes, so the session tail below is a session tail and nothing else. */
async function offerGiftWithin(session, config) {
  // THE TERMINAL IS MINTED BY THE TEAM'S OWN PROPOSAL, NOT BY THE OFFER FRAME, and it only lands once the request's deadline
  // has passed with the recipient still silent (`GiftProposalAuthority.Pump`: `decision == "pending" && nowMs < gift.DeadlineMs`
  // returns early). The request carries 30 s, so the wait must outlast it: measured `gift-gate-125306`, a 20 s wait answered
  // `native_terminal_receipt_missing_or_stale` about a proposal still in flight.
  return await runOfferGiftToPlayerSmoke(session.client, session.receipts, config, { terminalTimeoutMs: 90_000 });
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await offerGiftWithin(session, config);
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}
