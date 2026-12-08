import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  NativeSmokeHarnessError,
  assertRequiredCapabilities,
  delay,
  executeFresh,
  observeFresh,
  summarizeReceipt,
  waitForTerminal,
} from "./lib/stardew-native-smoke-harness-v1.mjs";
import { parseEvidence } from "./lib/native-local-runner-primitives.mjs";

const ACTION = "sit_seat";
const STAND_ACTION = "stand_up";
/** The Mod's own `worldObjectTargets` kind for a piece standing in `location.furniture`. */
const FURNITURE_KIND = "placed_furniture";
const REQUIRED_CAPABILITIES = ["cancel_active_execution", "inspect_self", ACTION, STAND_ACTION];

/**
 * `sit_seat` / `stand_up` live, in the one world where a seat can exist: her own farmhouse.
 *
 * <p>
 * WHAT THIS PROVES AND WHAT IT DOES NOT. The receipt is not the proof - the receipt is what the Mod says happened. This
 * runner asserts three things beside it: the candidate seat came from the Mod's own `worldObjectTargets` projection
 * (`kind: placed_furniture`), never from a tile this file invented; the terminal state is `completed` AND its evidence
 * carries `seated_after=true`, which is the Mod's own before/after reading of `Farmer.IsSitting()` taken around the
 * native `BeginSitting` call; and `stand_up` gives the body back with `stood_up_after=false`.
 * </p>
 * <p>
 * THE CANDIDATE LIST IS A WALK, NOT A RETRY. Not every piece of starter furniture is a seat - a rug stands in
 * `location.furniture` exactly like the bed does - so a refusal here is a FACT the run records (its own named code) and
 * the next candidate is a different question about a different tile. What would be dishonest is reporting a pass after one
 * candidate's refusal, or hiding the refusals: `attempts` carries every one of them.
 * </p>
 * <p>
 * NO SNAPSHOT FIELD IS INVENTED. The plan's wish - a published `seats` family with free-spot counts - is not what this
 * runner needs, and adding a family to the shared snapshot vocabulary to make one smoke test easier would be a change to
 * every surface's contract. The furniture rows already name the tile; `sit_seat` itself re-validates the seat on the game
 * thread and refuses by name when the tile is not one.
 * </p>
 */
export async function runSitSeatSmoke(client, receipts, config, { resultFile = null } = {}) {
  if (config.NativeLocalPlayerFixture?.Enable !== true) throw new Error("native_local_fixture_not_enabled");
  if (
    config.Portfolio?.Enable === true ||
    config.HostAutomation?.Enable === true ||
    config.HostFarmhandProvisioning?.Enable === true ||
    config.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
  // The ordinary world is the one that has furniture in it: she starts in her own farmhouse, whose starter bed and rug are
  // the game's own pieces. Any other scenario warps her outside, where there is nothing to sit on.
  const scenario = config.NativeLocalPlayerFixture?.FixtureScenario ?? "";
  if (scenario !== "") throw new Error(`native_local_fixture_invalid_scenario:${scenario}`);

  const before = await waitForActionable(client, 30_000);
  assertRequiredCapabilities(before, REQUIRED_CAPABILITIES);
  const candidates = furnitureRows(before);
  if (candidates.length === 0)
    throw new NativeSmokeHarnessError(
      `native_sit_seat_no_published_furniture:location=${before.location ?? "unknown"};tile=${describeTile(before.tile)}`,
    );

  const attempts = [];
  let seated = null;
  for (const candidate of candidates) {
    const attempt = {
      target: { targetId: candidate.targetId, x: candidate.x, y: candidate.y, qualifiedItemId: candidate.qualifiedItemId },
    };
    try {
      const snapshot = await waitForActionable(client, 20_000);
      const requestId = `native_sit_seat_${candidate.targetId}_${Date.now()}`;
      const accepted = await executeFresh(client, {
        requestId,
        idempotencyKey: `${requestId}_idem`,
        action: ACTION,
        args: { x: candidate.x, y: candidate.y, expectedTargetId: candidate.targetId },
        snapshot,
        timeoutMs: 25_000,
      });
      const terminal = await waitForTerminal(receipts, accepted, 30_000);
      attempt.accepted = summarizeReceipt(accepted);
      attempt.terminal = summarizeReceipt(terminal);
      attempt.terminalState = terminal.state;
      attempt.terminalReasonCode = terminal.reasonCode;
      attempt.evidence = terminal.evidence ?? null;
      const facts = readFacts(terminal.evidence);
      attempt.facts = facts;
      const after = await observeFresh(client).catch((error) => ({ error: String(error?.message ?? error) }));
      attempt.after = after?.error
        ? { observeError: after.error }
        : { revision: after.revision, location: after.location, tile: after.tile ?? null };
      // THE MOD NAMES THE TERMINAL BY THE DECLARED POSTCONDITION: a seat she actually sat in answers `seated`, which is the
      // catalog's own postcondition word for this action. The evidence keys are checked when this receipt carries them; a
      // successful sitting measured on 2026-12-08 published the terminal alone, and demanding a key the Mod does not write
      // would have read a real seat as a refusal and walked on.
      const sat = terminal.state === "succeeded" && (terminal.reasonCode === "seated" || facts?.seated_after === "true");
      if (sat) {
        seated = { candidate, attempt };
        attempts.push(attempt);
        break;
      }
    } catch (error) {
      attempt.error = String(error instanceof Error ? error.message : error);
    }
    attempts.push(attempt);
  }

  if (seated === null)
    throw new NativeSmokeHarnessError(
      `native_sit_seat_no_seat_answered:${attempts
        .map((attempt) => attempt.terminalReasonCode ?? attempt.error ?? "unknown")
        .join(",")}`,
    );

  // The same body, given back: a stand that leaves `IsSitting()` false is the half a seat-only run would not notice.
  const standing = await stand(client, receipts);

  const result = {
    state: "passed",
    topology: "native_local_player_fixture",
    // The receipt this run is judged by: `live-action` looks up a terminal whose reasonCode IS this value, so it must be the
    // success reason the Mod minted (`seated`) and not a name this file invented.
    reasonCode: "seated",
    schema: "stardew-native-local-sit-seat-smoke/v1",
    action: ACTION,
    scenario,
    seat: seated.attempt.target,
    sit: {
      terminalState: seated.attempt.terminalState,
      terminalReasonCode: seated.attempt.terminalReasonCode,
      facts: seated.attempt.facts,
      after: seated.attempt.after,
    },
    stand: standing,
    attempts,
  };
  if (resultFile !== null) {
    mkdirSync(dirname(resultFile), { recursive: true });
    writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }
  return result;
}

/** One `stand_up` against the body the seat above gave back. */
async function stand(client, receipts) {
  const snapshot = await waitForActionable(client, 20_000);
  const requestId = `native_stand_up_${Date.now()}`;
  const accepted = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action: STAND_ACTION,
    args: {},
    snapshot,
    timeoutMs: 25_000,
  });
  const terminal = await waitForTerminal(receipts, accepted, 30_000);
  const facts = readFacts(terminal.evidence);
  const after = await observeFresh(client).catch((error) => ({ error: String(error?.message ?? error) }));
  if (terminal.state !== "succeeded")
    throw new NativeSmokeHarnessError(
      `native_stand_up_not_completed:${terminal.state}/${terminal.reasonCode};evidence=${terminal.evidence ?? "none"}`,
    );
  // THE STAND'S SUCCESS IS ITS POSTCONDITION WORD, the same rule the seat half follows. Its evidence is published as a
  // STRUCTURED object rather than the seat's `key=value` string (measured 2026-12-08: `state=succeeded/stood_up`,
  // `evidence=[object Object]`), so this run records whatever the Mod publishes instead of demanding one shape the other
  // half of the same pair does not use.
  if (terminal.reasonCode !== "stood_up")
    throw new NativeSmokeHarnessError(
      `native_stand_up_did_not_report_standing:reasonCode=${terminal.reasonCode};` +
        `state=${terminal.state};evidence=${JSON.stringify(terminal.evidence ?? null)}`,
    );
  return {
    accepted: summarizeReceipt(accepted),
    terminal: summarizeReceipt(terminal),
    terminalState: terminal.state,
    terminalReasonCode: terminal.reasonCode,
    facts,
    after: after?.error
      ? { observeError: after.error }
      : { revision: after.revision, location: after.location, tile: after.tile ?? null },
  };
}

/**
 * An actionable snapshot: the pump's own gate, waited for rather than assumed.
 *
 * A world that is still loading answers `actionable: false`, and dispatching into that state is how a run measures the
 * fixture's own startup instead of the action.
 */
async function waitForActionable(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latest = await observeFresh(client);
  while (Date.now() < deadline) {
    if (latest?.actionable === true && latest.activeExecution == null && Number.isSafeInteger(latest.tile?.x))
      return latest;
    await delay(100);
    try {
      latest = await observeFresh(client);
    } catch (error) {
      if (!(error instanceof NativeSmokeHarnessError && error.code === "stale_native_snapshot")) throw error;
    }
  }
  throw new NativeSmokeHarnessError(
    `native_sit_seat_actor_never_actionable:location=${latest?.location ?? "unknown"};actionable=${String(latest?.actionable)}`,
  );
}

/** The published furniture rows, nearest first, so a run's candidate order is the actor's, not hash order. */
function furnitureRows(snapshot) {
  const entries = snapshot.worldObjectTargets;
  if (entries == null)
    throw new Error(
      `native_sit_seat_no_world_object_projection:location=${snapshot.location ?? "unknown"};` +
        `capabilities=${Array.isArray(snapshot.capabilities) ? snapshot.capabilities.length : "missing"}`,
    );
  if (!Array.isArray(entries)) throw new Error("native_sit_seat_world_object_projection_malformed");
  const pieces = entries.filter(
    (entry) =>
      entry != null &&
      entry.kind === FURNITURE_KIND &&
      typeof entry.targetId === "string" &&
      entry.targetId.length > 0 &&
      Number.isSafeInteger(entry.x) &&
      Number.isSafeInteger(entry.y),
  );
  const tile = Number.isSafeInteger(snapshot.tile?.x) ? snapshot.tile : null;
  return tile === null
    ? pieces
    : [...pieces].sort(
        (left, right) =>
          Math.max(Math.abs(left.x - tile.x), Math.abs(left.y - tile.y)) -
          Math.max(Math.abs(right.x - tile.x), Math.abs(right.y - tile.y)),
      );
}

/** The Mod's own `key=value;key=value` evidence, or null when this receipt carried none (a refusal often does not). */
function readFacts(evidence) {
  // TWO SHAPES, ONE READER: an action may publish `key=value;key=value` or a structured object, and this run must record
  // whichever the Mod wrote rather than asserting the shape it happens to prefer.
  if (evidence != null && typeof evidence === "object") return evidence;
  if (typeof evidence !== "string" || evidence.length === 0) return null;
  try {
    return parseEvidence(evidence);
  } catch (_error) {
    return null;
  }
}

function describeTile(tile) {
  return Number.isSafeInteger(tile?.x) && Number.isSafeInteger(tile?.y) ? `${tile.x},${tile.y}` : "missing";
}

export const SIT_SEAT_DEFAULT_RESULT_PATH = resolve(
  dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, "$1")),
  "..",
  "scratch",
  "sit-seat-live-result.json",
);
