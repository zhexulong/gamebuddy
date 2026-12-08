import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  NativeSmokeHarnessError,
  assertRequiredCapabilities,
  delay,
  executeFreshAfterReobserve,
  observeFresh,
  summarizeReceipt,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";

const ACTION = "hold_up_item";
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", ACTION];

/**
 * `hold_up_item` live: she lifts what she is carrying, in the ordinary world with a fixture-held object.
 *
 * <p>
 * THE HAND MUST HOLD AN OBJECT, NOT A TOOL. `Farmer.showCarrying` shows `ActiveObject` - the item in the selected slot -
 * and a tool equipped through `equip_tool` sets `CurrentTool` instead. Measured 2026-12-08: a run that equipped the axe
 * first was refused by the Mod as `hold_up_item_nothing_held` with `active_object=none`, in a snapshot that clearly reported a
 * current tool. So the world supplies the hand (`NativeLocalPlayerFixture.HeldItemQualifiedId` mints an object into a free
 * slot and selects it) and this runner REFUSES TO MEASURE the gesture against a tool: a present `currentTool` beside the
 * occupant is a world the gesture cannot be observed in.
 * </p>
 * <p>
 * The success fact is the postcondition word the catalog declares (`item_held_up`), and the evidence is recorded verbatim
 * whichever shape the Mod publishes (the seat's receipt was `key=value`, the stand's a structured object).
 * </p>
 */
export async function runHoldUpItemSmoke(client, receipts, config, { resultFile = null } = {}) {
  if (config.NativeLocalPlayerFixture?.Enable !== true) throw new Error("native_local_fixture_not_enabled");
  if (
    config.Portfolio?.Enable === true ||
    config.HostAutomation?.Enable === true ||
    config.HostFarmhandProvisioning?.Enable === true ||
    config.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
  const scenario = config.NativeLocalPlayerFixture?.FixtureScenario ?? "";
  if (scenario !== "") throw new Error(`native_local_fixture_invalid_scenario:${scenario}`);

  const before = await waitForActionable(client, 30_000);
  assertRequiredCapabilities(before, REQUIRED_CAPABILITIES);

  // The hand the gesture lifts, waited for because the fixture's Given lands a frame or two after the world is actionable.
  const held = await waitForHand(client, 20_000);
  if (held === null)
    throw new NativeSmokeHarnessError(
      `native_hold_up_item_nothing_in_hand:location=${held0(before)};` +
        `slotItem=${JSON.stringify(before.currentToolSlotItem ?? null)};tool=${JSON.stringify(before.currentTool ?? null)}`,
    );

  const requestId = `native_hold_up_item_${Date.now()}`;
  const accepted = await executeFreshAfterReobserve(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: ACTION,
    args: {},
    timeoutMs: 25_000,
  });
  const terminal = await waitForTerminal(receipts, accepted, 30_000);
  if (terminal.state !== "succeeded" || terminal.reasonCode !== "item_held_up")
    throw new NativeSmokeHarnessError(
      `native_hold_up_item_not_completed:${terminal.state}/${terminal.reasonCode};` +
        `evidence=${JSON.stringify(terminal.evidence ?? null)};hand=${JSON.stringify(held)}`,
    );
  const after = await observeFresh(client).catch((error) => ({ error: String(error?.message ?? error) }));

  const result = {
    state: "passed",
    topology: "native_local_player_fixture",
    // The receipt this run is judged by: `live-action` looks up a terminal whose reasonCode IS this value.
    reasonCode: "item_held_up",
    schema: "stardew-native-local-hold-up-item-smoke/v1",
    action: ACTION,
    scenario,
    hand: held,
    terminal: summarizeReceipt(terminal),
    terminalState: terminal.state,
    terminalReasonCode: terminal.reasonCode,
    evidence: terminal.evidence ?? null,
    after: after?.error
      ? { observeError: after.error }
      : { revision: after.revision, location: after.location, tile: after.tile ?? null },
  };
  if (resultFile !== null) {
    mkdirSync(dirname(resultFile), { recursive: true });
    writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
  return result;
}

/**
 * The object in her hand, or null when the hand holds nothing showable.
 *
 * A present `currentTool` beside the occupant means the slot holds a TOOL, and `showCarrying` has no active object to show
 * in that case - the run refuses rather than dispatching into a refusal it already knows.
 */
function handOf(snapshot) {
  const occupant =
    typeof snapshot?.currentToolSlotItem === "string" && snapshot.currentToolSlotItem.length > 0
      ? snapshot.currentToolSlotItem
      : null;
  if (occupant === null) return { kind: "empty" };
  const tool = typeof snapshot?.currentTool === "string" && snapshot.currentTool.length > 0 ? snapshot.currentTool : null;
  if (tool !== null) return { kind: "tool", occupant, tool, slot: snapshot?.currentToolSlot ?? null };
  return { kind: "object", occupant, slot: Number.isInteger(snapshot?.currentToolSlot) ? snapshot.currentToolSlot : null };
}

async function waitForHand(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = await observeFresh(client);
  while (Date.now() < deadline) {
    const hand = handOf(latest);
    if (hand.kind === "object") return hand;
    if (hand.kind === "tool")
      throw new NativeSmokeHarnessError(
        `native_hold_up_item_holding_a_tool:occupant=${hand.occupant};tool=${hand.tool};slot=${String(hand.slot)}`,
      );
    await delay(100);
    try {
      latest = await observeFresh(client);
    } catch (error) {
      if (!(error instanceof NativeSmokeHarnessError && error.code === "stale_native_snapshot")) throw error;
    }
  }
  return null;
}

async function waitForActionable(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = await observeFresh(client);
  while (Date.now() < deadline) {
    if (latest?.actionable === true && latest.activeExecution == null) return latest;
    await delay(100);
    try {
      latest = await observeFresh(client);
    } catch (error) {
      if (!(error instanceof NativeSmokeHarnessError && error.code === "stale_native_snapshot")) throw error;
    }
  }
  throw new NativeSmokeHarnessError(
    `native_hold_up_item_actor_never_actionable:actionable=${String(latest?.actionable)}`,
  );
}

function held0(snapshot) {
  return typeof snapshot?.location === "string" ? snapshot.location : "unknown";
}
