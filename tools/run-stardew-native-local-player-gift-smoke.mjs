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
    const recipient = await waitForOtherFarmer(client, 60_000);
    await standBeside(client, recipient);
    let carried = chooseGiftableItemOrNull(await waitForActionableObservation(client, 60_000));
    if (carried === null) {
      // A GIFT MUST BE A NON-TOOL OBJECT, AND THE PAIRED FIXTURE KEEPS THE ONLY ONE IN A CHEST (`chestItem (O)388` at
      // 43,9 in its own placement record). So the run takes one: measured `gift-gate-122442`, where the whole chain
      // worked and stopped at `gift_item_none_carried`.
      const taken = await takeOneFromAChest(client, receipts);
      trace.push({ step: "chest_retrieve", receipt: taken.summary, evidence: taken.evidence });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      carried = chooseGiftableItem(await waitForActionableObservation(client, 60_000));
    }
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
      snapshot: before,
      timeoutMs: 30_000,
    });
    trace.push({
      action: ACTION,
      recipient: recipient.playerId,
      item: carried.qualifiedItemId,
      receipt: summarizeReceipt(accepted),
    });

    if (accepted.state !== "accepted" || accepted.reasonCode !== "gift_offered")
      throw new Error(`offer_gift_refused:${accepted.reasonCode}`);

    const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
    if (terminal.executionId !== accepted.executionId || terminal.requestId !== requestId)
      throw new Error("offer_gift_terminal_identity_mismatch");
    const evidence = parseEvidence(terminal.evidence);
    const unanswered =
      terminal.state === "uncertain" &&
      terminal.reasonCode === "gift_unanswered" &&
      evidence.result === "pending";
    const declined = terminal.state === "failed" && terminal.reasonCode === "gift_declined";
    const answered = terminal.state === "succeeded" && terminal.reasonCode === "gift_accepted";
    const passed =
      Boolean(evidence.proposal_id) &&
      evidence.recipient_player_id === recipient.playerId &&
      evidence.qualified_item_id === carried.qualifiedItemId &&
      (unanswered || declined || answered);
    return {
      state: passed ? "passed" : "blocked",
      topology: "native_local_player_fixture",
      reasonCode: passed ? terminal.reasonCode : "offer_gift_postcondition_mismatch",
      recipient,
      carried,
      receipt: summarizeReceipt(terminal),
      evidence,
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
    args: {
      x: chest.x,
      y: chest.y,
      slot: item.slot,
      expectedQualifiedItemId: item.qualifiedItemId,
      expectedTargetId: chest.chestId,
    },
    snapshot,
    timeoutMs: 30_000,
  });
  const terminal = await waitForTerminal(receipts, receipt, 30_000);
  return { summary: summarizeReceipt(terminal), evidence: parseEvidence(terminal.evidence) };
}
function chooseGiftableItem(snapshot) {
  const carried = Array.isArray(snapshot.chestStoreTargets) ? snapshot.chestStoreTargets : [];
  const giftable = carried.filter(
    (entry) =>
      typeof entry?.qualifiedItemId === "string" &&
      entry.qualifiedItemId.length > 0 &&
      (Number.isInteger(entry.slot) || entry.slot === 0),
  );
  if (giftable.length === 0) throw new Error("gift_item_none_carried");
  return giftable[0];
}

if (import.meta.main) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    const result = await runOfferGiftToPlayerSmoke(session.client, session.receipts, config);
    console.log(JSON.stringify(result));
    if (result.state !== "passed") process.exitCode = 2;
  } finally {
    session.close();
  }
}
