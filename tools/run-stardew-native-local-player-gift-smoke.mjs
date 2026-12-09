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
    const before = await observeFresh(client, { actionable: true });
    assertRequiredCapabilities(before, REQUIRED_CAPABILITIES);
    // THE OTHER FARMER ARRIVES; HE IS NOT THERE AT t=0. Measured 2026-12-09 (`gift-gate-110123`): 349 ms after the client
    // launched `otherFarmers` was empty, and the runner answered `gift_recipient_none_in_reach_of_0` - true of the first frame
    // and false of the world. Presence is waited for, then reach is walked to.
    const doorStep = await leaveTheHouse(client);
    if (doorStep) {
      trace.push({ step: "enter_exit", door: doorStep.door, receipt: doorStep.receipt });
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    const afterDoor = await observeFresh(client, { actionable: true });
    trace.push({
      step: "after_door",
      location: afterDoor.self?.location ?? null,
      otherFarmers: (afterDoor.otherFarmers ?? []).length,
      doorFound: Boolean(firstDoorTile(afterDoor)),
    });
    const recipient = await waitForOtherFarmer(client, 60_000);
    await standBeside(client, recipient);
    const carried = chooseGiftableItem(await observeFresh(client, { actionable: true }));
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

async function leaveTheHouse(client) {
  // SAME-MAP ONLY. `FarmhandTargetDiscovery.DiscoverOtherFarmers` drops every farmer whose `currentLocation` is not the
  // local actor's own map (`!ReferenceEquals(other.currentLocation, location) → omitted += 1`), so a companion standing in
  // her cabin cannot see the host walking about on the Farm - measured 2026-12-09: `otherFarmers` stayed empty for 60 s
  // while the host's own placement record said Farm 45,9. The door is the engine's own tile (`humanDoor`), which is what
  // `enter_exit` addresses.
  const snapshot = await observeFresh(client, { actionable: true });
  const door = firstDoorTile(snapshot);
  if (!door) return false;
  const requestId = `native_local_gift_door_${Date.now()}`;
  const receipt = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: "enter_exit",
    args: { x: door.x, y: door.y },
    snapshot,
    timeoutMs: 60_000,
  });
  return { door, receipt: summarizeReceipt(receipt) };
}

function firstDoorTile(snapshot) {
  const candidates = [];
  for (const building of Array.isArray(snapshot.buildings) ? snapshot.buildings : [])
    if (building?.humanDoor) candidates.push(building.humanDoor);
  for (const target of Array.isArray(snapshot.doorTargets) ? snapshot.doorTargets : []) candidates.push(target);
  return candidates.find((entry) => Number.isInteger(entry?.x) && Number.isInteger(entry?.y)) ?? null;
}

async function waitForOtherFarmer(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = await observeFresh(client, { actionable: true });
    const farmers = Array.isArray(snapshot.otherFarmers) ? snapshot.otherFarmers : [];
    const named = farmers.find((farmer) => farmer?.playerId !== undefined);
    if (named) return named;
    if (Date.now() >= deadline) throw new Error(`gift_recipient_absent_after_${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function standBeside(client, recipient) {
  if (!Number.isInteger(recipient.x) || !Number.isInteger(recipient.y)) return;
  const snapshot = await observeFresh(client, { actionable: true });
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
