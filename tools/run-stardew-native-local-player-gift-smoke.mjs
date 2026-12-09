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
    const recipient = chooseRecipientInReach(before);
    const carried = chooseGiftableItem(before);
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

function chooseRecipientInReach(snapshot) {
  const farmers = Array.isArray(snapshot.otherFarmers) ? snapshot.otherFarmers : [];
  const mine = snapshot.self ?? {};
  const near = farmers.filter(
    (farmer) =>
      farmer?.playerId !== undefined &&
      Number.isInteger(farmer.x) &&
      Number.isInteger(farmer.y) &&
      Math.max(Math.abs(farmer.x - mine.x), Math.abs(farmer.y - mine.y)) <= 1,
  );
  if (near.length === 0) throw new Error(`gift_recipient_none_in_reach_of_${farmers.length}`);
  return near[0];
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
