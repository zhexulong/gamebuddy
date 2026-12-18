/**
 * The prerequisites a contract may declare before its judged action.
 *
 * WHY THIS EXISTS. A fixture scenario is allowed to start the actor inside the FarmHouse while the action's own
 * targets live on the Farm, and the published target families are distance-gated - a crop, seed tile, rock or NPC
 * on the Farm is not discoverable from inside the house. The hand-written runners each opened with the same prelude:
 * observe, wait until actionable, travel to the Farm through production `move_to_tile`/`enter_exit`, then observe
 * again before choosing the target. A contract could not state that prelude, so every such action stayed on a
 * hand-written runner even though the judged action and its postcondition were already data.
 *
 * WHAT THIS OWNS. One table of supported prerequisite kinds and the execution of one prerequisite over a real
 * bridge session. The kind table is the single authority for:
 *   - which production bridge actions a kind dispatches (`requiredActions`), which the contract schema checks
 *     against the fixture's own action list;
 *   - the production helper that performs it.
 *
 * NO FAKE-WORLD PROBES. The prerequisite dispatches the class's real production helper
 * (`travelToFarmViaEnterExit`: resolve the unique Farm warp, walk adjacent through `move_to_tile`, exit through
 * `enter_exit`, wait for the terminal and a fresh actionable Farm snapshot). Nothing here invents target
 * coordinates or bypasses the Mod's admission: every frame goes through `executeFresh` against the observation it
 * was computed from, and the returned snapshot is what the contract's discovery/row bindings are evaluated
 * against.
 *
 * A `travel_to_farm` PREREQUISITE IS IDEMPOTENT. An actor already on the Farm dispatches no frame and keeps the
 * observed snapshot; the runner preludes all guarded their travel the same way.
 */

import { fixtureActions } from "../../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import { travelToFarmViaEnterExit } from "./native-local-runner-primitives.mjs";
import {
  assertRequiredCapabilities,
  executeFresh,
  observeFresh,
  summarizeReceipt,
  waitForActionable,
} from "./stardew-native-smoke-harness-v1.mjs";

const PREREQUISITE_KEYS = Object.freeze(["kind"]);

/**
 * Validate a contract's prerequisite declarations against the supported kinds and the fixture's armed actions.
 *
 * Refusals are reported through the contract loader's own `fail`, so every refusal carries the schema's
 * `smoke_contract_` name and code rather than a second error vocabulary here.
 */
export function validatePrerequisiteDeclarations(prerequisites, facts, { assertKeys, fail }) {
  const { actionId } = facts;
  if (prerequisites === undefined) return Object.freeze([]);
  if (!Array.isArray(prerequisites) || prerequisites.length === 0) fail("prerequisites_invalid", actionId);
  const kinds = [];
  const seen = new Set();
  for (const entry of prerequisites) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) fail("prerequisites_invalid", actionId);
    assertKeys(entry, PREREQUISITE_KEYS, "prerequisites[]");
    if (typeof entry.kind !== "string" || entry.kind.trim().length === 0) fail("prerequisite_kind_missing", actionId);
    const kind = entry.kind;
    if (!Object.hasOwn(PREREQUISITE_KINDS, kind)) fail("prerequisite_kind_unsupported", `${actionId}:${kind}`);
    if (seen.has(kind)) fail("prerequisite_duplicate_kind", `${actionId}:${kind}`);
    seen.add(kind);
    kinds.push(kind);
  }
  const armedActions = facts.fixtureActions ?? fixtureActions(actionId);
  return Object.freeze(
    kinds.map((kind) => {
      const missing = PREREQUISITE_KINDS[kind].requiredActions.filter((action) => !armedActions.includes(action));
      if (missing.length > 0) fail("prerequisite_action_not_armed", `${actionId}:${kind}:${missing.join(",")}`);
      return Object.freeze({ kind });
    }),
  );
}

/** The timeouts the hand-written travel preludes used for the same helper. */
export const PREREQUISITE_TIMEOUTS = Object.freeze({
  stabilizeTimeoutMs: 10_000,
  terminalTimeoutMs: 15_000,
});

async function travelToFarm({
  client,
  receipts,
  snapshot,
  trace,
  requestIdPrefix,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
}) {
  if (snapshot.location === "Farm") {
    trace.push({
      step: "prerequisite_complete",
      kind: "travel_to_farm",
      location: snapshot.location,
      revision: snapshot.revision,
      travelled: false,
    });
    return snapshot;
  }
  const dispatch = async (phase, action, args, current) => {
    if (current.actionable !== true || current.activeExecution != null)
      throw new Error(`prerequisite_player_not_actionable:${phase}`);
    const requestId = `${requestIdPrefix}_travel_to_farm_${phase}_${Date.now()}_${trace.length}`;
    const accepted = await executeFresh(client, {
      requestId,
      idempotencyKey: `${requestId}_idem`,
      action,
      args,
      snapshot: current,
    });
    trace.push({
      step: "prerequisite_dispatch",
      kind: "travel_to_farm",
      phase,
      action,
      args,
      requestId,
      receipt: summarizeReceipt(accepted),
    });
    return accepted;
  };
  const arrived = await travelToFarmViaEnterExit({
    client,
    receipts,
    snapshot,
    dispatch,
    stabilizeTimeoutMs,
    terminalTimeoutMs,
    moveFailurePrefix: "prerequisite_move_to_farm_warp_failed",
    travelFailurePrefix: "prerequisite_travel_failed",
    checkArrival: (latest) =>
      latest.actionable === true && latest.activeExecution == null && latest.location !== snapshot.location,
  });
  trace.push({
    step: "prerequisite_complete",
    kind: "travel_to_farm",
    location: arrived.location,
    revision: arrived.revision,
    travelled: true,
  });
  return arrived;
}

/**
 * The supported prerequisite kinds, and nothing else.
 *
 * `travel_to_farm` is the one supported kind today because it is the one every multi-step/travel contract-route
 * action actually needs, and it is backed by the existing production helper. A generic action chain is still a
 * program or a runner: a contract entry names a kind here, never a script.
 */
export const PREREQUISITE_KINDS = Object.freeze({
  travel_to_farm: Object.freeze({
    requiredActions: Object.freeze(["move_to_tile", "enter_exit"]),
    run: travelToFarm,
  }),
});

/**
 * Run every prerequisite the contract declares, in order, over one connected session.
 *
 * `snapshot` is the observation the caller already took when it has one (the direct slice engine already waits for
 * an actionable world); when it is null - the compiled-program path runs before its own observation - this takes
 * the actionable observation itself. The returned snapshot is always the post-prerequisite observation the next
 * stage must bind against.
 */
export async function runContractPrerequisites({
  client,
  receipts,
  contract,
  snapshot = null,
  trace = [],
  requestIdPrefix,
  actionableTimeoutMs = 15_000,
  prerequisiteTimeouts = PREREQUISITE_TIMEOUTS,
}) {
  const prerequisites = contract?.prerequisites ?? [];
  if (prerequisites.length === 0) return Object.freeze({ snapshot, trace, applied: Object.freeze([]) });
  const { stabilizeTimeoutMs, terminalTimeoutMs } = {
    ...PREREQUISITE_TIMEOUTS,
    ...(prerequisiteTimeouts ?? {}),
  };
  let current = snapshot;
  if (current === null) {
    const first = await observeFresh(client);
    current = await waitForActionable(client, first, actionableTimeoutMs);
  }
  const applied = [];
  for (const prerequisite of prerequisites) {
    if (!Object.hasOwn(PREREQUISITE_KINDS, prerequisite.kind))
      throw new Error(`slice_prerequisite_kind_unsupported:${String(prerequisite.kind)}`);
    const spec = PREREQUISITE_KINDS[prerequisite.kind];
    try {
      assertRequiredCapabilities(current, spec.requiredActions);
      current = await spec.run({
        client,
        receipts,
        snapshot: current,
        trace,
        requestIdPrefix,
        stabilizeTimeoutMs,
        terminalTimeoutMs,
      });
    } catch (error) {
      const detail = String(error instanceof Error ? error.message : error);
      throw new Error(`slice_prerequisite_failed:${prerequisite.kind}:${detail}`);
    }
    applied.push(prerequisite.kind);
  }
  return Object.freeze({ snapshot: current, trace, applied: Object.freeze(applied) });
}
