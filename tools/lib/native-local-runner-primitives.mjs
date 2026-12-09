/**
 * L1: THE PRIMITIVES every `run-stardew-native-local-*.mjs` runner imports, instead of spelling privately.
 *
 * WHY THIS FILE EXISTS, measured on the tree at `3f660c7e`: 122 runner files, and inside them
 *
 *     parseEvidence                    defined privately in 49 of them
 *     parseStrictEvidence              defined privately in 32
 *     validateNativeLocalFixtureConfig defined privately in 29
 *     adjacent / sameTile              in 37 and 14
 *     validFixtureSlotRelationship     in 9
 *     connectWithRetry                 in 4, byte-identical in each
 *     waitForNavigationTerminal        in 3, byte-identical in each
 *
 * The lifecycle template (`native-local-runner-scaffold.mjs`) asked one question - "does this runner's whole lifecycle
 * match the template's?" - and 87 of 110 answered no. But whether a runner submits one frame or five has nothing to do
 * with how it parses an evidence string. Splitting the two layers is what lets a five-frame runner share the parser it
 * already duplicates. So this module holds the parts that are INDEPENDENT of what a runner does with them: nothing here
 * knows about a lifecycle, a scenario or a definition.
 *
 * WHAT IS NOT A PRIMITIVE, and why each stays in its runner. A primitive is the SAME function subject to the action's
 * own words; a different grammar is a different function, and pretending otherwise would be a behaviour change wearing a
 * shared name. The measured exceptions, each of which keeps its own copy and is named in this module's gate baseline:
 *
 *   `ride_bus`'s evidence parse reports the SHAPE of a non-string input (`type=...;shape=...`) - a diagnostic the shared
 *   strict parse does not carry
 *   `fence`'s strict parse asserts an exact key SET and then reports a second, distinct code for an incomplete one
 *   `dig-artifact-spot`'s strict parse additionally requires four numeric fields to be finite decimals
 *   `feed-animal`'s adjacency compares against a collector's SOURCE tile (`sourceX`/`sourceY`), not the collector's own
 *   `scene-reachable-probe`'s fixture check refuses nothing but `Enable`, deliberately - it is a probe, not a gate
 *
 * THE OPTIONS ARE THE MEASURED DIFFERENCES, not a wish list. Every option below exists because at least one private copy
 * encoded it, and the value each copy encoded was read out of its body (the comment on each function says which copies
 * and how many). An option nobody's copy used was not added: `parseEvidence` has no `trim`, because not one lenient copy
 * trimmed, and a parser that starts trimming is a parser whose keys changed.
 */

import { loadHostTestModule } from "./host-test-module.mjs";
import {
  assertRequiredCapabilities,
  connectNativeLocalClient,
  delay,
  executeFresh,
  NativeSmokeHarnessError,
  observeFresh,
  readNativeClientConfig,
  summarizeReceipt,
  validateNativeLocalFixturePolicy,
  waitForActionable,
  waitForFreshSnapshot,
  waitForTerminal,
} from "./stardew-native-smoke-harness-v1.mjs";

/** The topology the primitives report, spelled once. */
export const NATIVE_LOCAL_TOPOLOGY = "native_local_player_fixture";

/** The game creates its named pipe asynchronously after launch, so a first connect legitimately fails with ENOENT. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

/* ---------------------------------------------------------------------------------------------------------------
 * EVIDENCE
 * ------------------------------------------------------------------------------------------------------------- */

/**
 * The LENIENT grammar: `a=1;b=2`, a pair without a name is dropped, an empty detail is a refusal.
 *
 * Verbatim from the 14 identical `parseEvidence` copies (`run-stardew-native-local-player-break-container-source-smoke.mjs`
 * and thirteen siblings) plus the 3 exported spellings (`dismount-transport`) and the 2 without the empty refusal
 * (`break-rock-source`, which now refuses on the emptiness it used to parse as `{}` - a runner whose evidence is empty
 * has no postcondition to assert, and this is the one place where the shared primitive is STRICTER than a copy).
 *
 * `requiredKeys`: the 6 `craft-partial-recovery-chain` copies took them and threw `native_local_evidence_missing_key:<k>`.
 * `emptyCode`: `enter-mine` spelled its own `enter_mine_evidence_empty`; every other copy used the default.
 *
 * `index > 0` is kept as it was: a leading `=` produces a pair with no name, which is a malformed detail rather than a
 * field called "".
 */
export function parseEvidence(evidence, { requiredKeys = [], emptyCode = "native_local_evidence_empty" } = {}) {
  const detail = typeof evidence?.detail === "string" ? evidence.detail : "";
  if (detail.length === 0) throw new Error(emptyCode);
  const fields = Object.fromEntries(
    detail
      .split(";")
      .map((pair) => {
        const index = pair.indexOf("=");
        return index > 0 ? [pair.slice(0, index), pair.slice(index + 1)] : null;
      })
      .filter(Boolean),
  );
  for (const key of requiredKeys)
    if (typeof fields[key] !== "string") throw new Error(`native_local_evidence_missing_key:${key}`);
  return fields;
}

/**
 * The STRICT grammar: a pair that is not `name=value` is a refusal, not a field to skip.
 *
 * From the copies that throw rather than drop - `till-soil` and `mine-elevator` (trailing empty value, duplicate key),
 * `fertilize-tile`, `harvest-crop` and `machine-inspect` (also a key-shape regex, a value-length cap, duplicate keys),
 * `place-wood-fence` (key regex and an exact key set). The options are exactly their differences:
 *
 *   code            the refusal word; `${code}` alone when the copy had one word for every malformation
 *                   (`invalid_fertilize_evidence`), and the base of the two below when it had two
 *   missingCode     the empty-detail word (`mine_elevator_evidence_missing`); defaults to `code`
 *   malformedCode   the per-pair word, reported with the offending pair (`shop_evidence_malformed:<pair>`); defaults to
 *                   `code`
 *   keys            the exact key set the evidence must be, in any order; a set that differs is a refusal
 *   keyPattern      the key-shape regex (`/^[a-z][a-z0-9_]{0,63}$/` in the five copies that had one); null for none
 *   maxValueLength  the value cap those copies carried (512); null for none
 *   trim            the `mine-elevator`/`shop`/`enter-mine-ladder` copies trimmed names and values; nothing else did
 *
 * A string is accepted as well as `{ detail }`, because `mine-elevator`, `shop` and `ride-bus` read the raw detail and the
 * object form loses nothing: no caller passes both, and `usage: "<absent>"` still refuses with `missingCode`.
 */
export function parseStrictEvidence(
  evidence,
  {
    code = "native_local_evidence_malformed",
    missingCode = code,
    malformedCode = code,
    keys = null,
    keyPattern = null,
    maxValueLength = null,
    trim = false,
  } = {},
) {
  const detail = typeof evidence === "string" ? evidence : typeof evidence?.detail === "string" ? evidence.detail : "";
  if (detail.length === 0) throw new Error(missingCode);
  const fields = {};
  for (const part of detail.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0 || index === part.length - 1) throw new Error(`${malformedCode}:${part}`);
    const key = trim ? part.slice(0, index).trim() : part.slice(0, index);
    const value = trim ? part.slice(index + 1).trim() : part.slice(index + 1);
    if (keyPattern !== null && !keyPattern.test(key)) throw new Error(`${malformedCode}:${part}`);
    if (maxValueLength !== null && value.length > maxValueLength) throw new Error(`${malformedCode}:${part}`);
    if (Object.hasOwn(fields, key)) throw new Error(`${malformedCode}:${part}`);
    fields[key] = value;
  }
  if (keys !== null) {
    const expected = new Set(keys);
    const actual = Object.keys(fields);
    const differs = actual.length !== expected.size || actual.some((key) => !expected.has(key));
    if (differs) throw new Error(`${malformedCode}:key_set:${actual.sort().join(",")}`);
  }
  return fields;
}

/**
 * The COMPLETE grammar: the same reading as `parseStrictEvidence`, answering `{}` instead of refusing.
 *
 * `wia-answer-question`'s four copies (and `respond-level-up`, `till-soil`, `place-wood-fence`'s second half) used this
 * to ask one question - "is this evidence mine?" - where a throw would have to be caught to answer it. That is a
 * different contract from a refusal, so it is a different primitive rather than an option on `parseStrictEvidence`: a
 * caller reading `{}` and a caller catching an error make different decisions about the same bytes.
 *
 * The empty-detail case answers `{}` as well, because every copy did: an evidence-less receipt is "not mine", not
 * "malformed".
 */
export function parseCompleteEvidence(evidence, { keys = null } = {}) {
  const detail = typeof evidence === "string" ? evidence : typeof evidence?.detail === "string" ? evidence.detail : "";
  if (detail.length === 0) return {};
  const fields = {};
  for (const part of detail.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0 || index === part.length - 1) return {};
    const key = part.slice(0, index);
    if (Object.hasOwn(fields, key)) return {};
    fields[key] = part.slice(index + 1);
  }
  if (keys !== null) {
    const expected = new Set(keys);
    const actual = Object.keys(fields);
    if (actual.length !== expected.size || actual.some((key) => !expected.has(key))) return {};
  }
  return fields;
}

/* ---------------------------------------------------------------------------------------------------------------
 * THE FIXTURE CONFIG REFUSAL
 * ------------------------------------------------------------------------------------------------------------- */

/** The fixture's logical save name and the slot it must be observed under (`craft-partial-recovery-chain` and 8 more). */
export function validFixtureSlotRelationship(logicalName, observedSaveSlot) {
  return (
    typeof logicalName === "string" &&
    /^GameBuddyFixture[A-Za-z0-9]{0,64}$/u.test(logicalName) &&
    typeof observedSaveSlot === "string" &&
    new RegExp(`^${logicalName}_[0-9]{1,32}$`).test(observedSaveSlot)
  );
}

/**
 * The fixture-config refusal: ONE vocabulary, and it names the action.
 *
 * WHAT IT REPLACES, measured. 51 runners spelled this refusal privately under three vocabularies and, for the shared
 * topology, five spellings of the same fact:
 *
 *   native_local_fixture_not_enabled                                          the 19 `enabled` copies
 *   native_local_fixture_config_invalid                                       the 8 `config_invalid` copies
 *   native_local_<action>_fixture_config_invalid                              the 14 `action_prefixed` copies and the
 *                                                                             template's own 12 runners
 *   native_local_fixture_topology_not_isolated[:<json>]                       35 copies
 *   native_local_<action>_topology_invalid / _action_policy_invalid            11 copies
 *
 * The three vocabularies were kept as an option while the copies existed, because a migration that changed a word
 * changed a live report. They are one vocabulary now, and the decision is the tree's own: a refusal has to name the
 * ACTION, because one blocked run's log carries the words of every runner the launcher touched, and
 * `native_local_fixture_config_invalid` alone cannot say which of them refused. The template's runners already spoke
 * that way, so the copies moved onto it rather than the other way round, and the three cause words stay distinct where
 * the cause is actionable:
 *
 *   native_local_<action>_fixture_config_invalid                          the fixture section is not a usable fixture
 *   native_local_<action>_fixture_scenario_mismatch:<found|missing>       the armed world is not the one asserted
 *   native_local_<action>_action_policy_invalid                          a shared topology feature is on
 *
 * The policy itself refuses in the harness's own words (`native_fixture_policy_denies_required:<action>` and
 * `native_fixture_policy_illegal_opt_in:<action>`), because that validator is the fixture's single authority for what a
 * derived policy means and a second copy of its decision is the defect this module exists to prevent.
 *
 * THE ORDER is shape, scenario, topology, policy. The 51 copies used two orders - 16 asserted the policy before the
 * topology, 35 after - and the two answer differently only for a config broken in two ways at once (`policy_before_topology`
 * in the corpus). Both refuse such a config; the order decides only which word is reported, so this is a wording
 * unification rather than a change of acceptance. The shape is read first because everything else is about a fixture the
 * shape already rejected, and the scenario before the topology because a wrong world is the more specific finding.
 *
 * `action` has NO default. It is the refusal's subject, and a default would be a word every future runner inherits
 * without deciding.
 *
 * `fixtureScenario: null` means "this runner arms no scenario of its own" - 39 of the copies never read one, and checking
 * a scenario they never armed would refuse configurations that work today. `requiredActions: null` means the copy made no
 * policy assertion: the 8 `enabled` copies and the two navigation runners made none.
 *
 * `slotRelationship` reads the logical-save/slot relationship 6 copies read; `validFixtureSlotRelationship` is that rule's
 * one spelling.
 *
 * THE BOOTSTRAP IS ALWAYS CHECKED, and that is the one place this primitive is STRICTER than eight of the copies it
 * replaced. `Bootstrap.Enable === true` is the title-screen bootstrap phase's own config - the phase in which no bridge
 * is opened - so an observed run that accepts it asserts postconditions against a world that has not been loaded. The
 * fixture's observed-phase config never carries the key at all (`configureNativeLocalPlayer` replaces the whole
 * `NativeLocalPlayerFixture` section), and `stardew-native-local-player-fixture.mjs` already refuses the same config with
 * the same test, so the check refuses nothing a real run produces.
 */
export function validateNativeLocalFixtureConfig(
  value,
  { action, fixtureScenario = null, slotRelationship = false, requiredActions = null, experimentalActions = null } = {},
) {
  if (typeof action !== "string" || action.length === 0)
    throw new Error(`native_local_fixture_config_action_missing:${String(action)}`);
  const fixture = value?.NativeLocalPlayerFixture;
  const shapeOk =
    fixture?.Enable === true &&
    fixture.Bootstrap?.Enable !== true &&
    (slotRelationship !== true || validFixtureSlotRelationship(fixture.LogicalSaveName, fixture.ObservedSaveSlot));
  if (!shapeOk) throw new Error(`native_local_${action}_fixture_config_invalid`);
  if (fixtureScenario !== null && fixture.FixtureScenario !== fixtureScenario)
    throw new Error(`native_local_${action}_fixture_scenario_mismatch:${fixture.FixtureScenario ?? "missing"}`);
  const topologyShared =
    value?.Portfolio?.Enable === true ||
    value?.HostAutomation?.Enable === true ||
    value?.HostFarmhandProvisioning?.Enable === true ||
    value?.FarmhandProvisioner?.Enable === true;
  if (topologyShared) throw new Error(`native_local_${action}_action_policy_invalid`);
  if (requiredActions !== null || experimentalActions !== null)
    validateNativeLocalFixturePolicy(value, {
      requiredActions: requiredActions ?? [],
      ...(experimentalActions === null ? {} : { experimentalActions }),
    });
}

/* ---------------------------------------------------------------------------------------------------------------
 * TILES
 * ------------------------------------------------------------------------------------------------------------- */

/**
 * The same tile, with the integer guard the majority spelling carries.
 *
 * `craft-partial-recovery-chain`'s 9 copies and `plant-seed`'s guarded spelling are this exactly. `break-resource-clump`'s
 * 3 copies omit the guard; on integer tiles the two agree, and where they do not - an absent or fractional coordinate -
 * this answers `false`, which is the reading a postcondition can act on. No snapshot publishes a fractional tile.
 */
export function sameTile(left, right) {
  return (
    Number.isInteger(left?.x) &&
    Number.isInteger(left?.y) &&
    Number.isInteger(right?.x) &&
    Number.isInteger(right?.y) &&
    left.x === right.x &&
    left.y === right.y
  );
}

/**
 * Within one step on both axes (Chebyshev distance <= 1), so a tile is adjacent to itself.
 *
 * 19 copies spell this with the integer guards (`enter-exit`'s 16, `craft-partial-recovery-chain`'s 3 written as
 * `Math.max(...) <= 1`); 12 more (`break-resource-clump`'s 11, `interact-npc-with-item`'s 1) omit them. The guarded
 * spelling is the primitive: on integer tiles the two agree, and on a missing coordinate the unguarded one computes
 * `NaN <= 1`, which is already `false`.
 */
export function tilesAdjacent(left, right) {
  return (
    Number.isInteger(left?.x) &&
    Number.isInteger(left?.y) &&
    Number.isInteger(right?.x) &&
    Number.isInteger(right?.y) &&
    Math.abs(left.x - right.x) <= 1 &&
    Math.abs(left.y - right.y) <= 1
  );
}

/**
 * Exactly one step on the wider axis (Chebyshev distance === 1), so a tile is NOT neighbouring itself.
 *
 * `water-pet-bowl`'s 2 copies. Kept separate from `tilesAdjacent` rather than a knob, because "adjacent" answering `true`
 * for the actor's own tile is the bug this predicate exists to avoid, and a `mode: "strict"` argument is the kind of
 * option a caller gets wrong silently.
 */
export function tilesNeighbouring(left, right) {
  return (
    Number.isInteger(left?.x) &&
    Number.isInteger(left?.y) &&
    Number.isInteger(right?.x) &&
    Number.isInteger(right?.y) &&
    Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y)) === 1
  );
}

/**
 * Exactly one step on ONE axis (Manhattan distance === 1) - the 5 `cardinalAdjacent` copies.
 *
 * Separate from `tilesAdjacent` because a cardinal predicate excludes the diagonal: a runner that walks to a cardinal
 * neighbour must not accept `{x+1,y+1}`, and the copies said so by spelling the sum instead of the maximum.
 */
export function tilesCardinallyAdjacent(left, right) {
  return (
    Number.isInteger(left?.x) &&
    Number.isInteger(left?.y) &&
    Number.isInteger(right?.x) &&
    Number.isInteger(right?.y) &&
    Math.abs(left.x - right.x) + Math.abs(left.y - right.y) === 1
  );
}

/** The distance itself (Chebyshev), for the 3 `chebyshev` copies that rank candidates rather than test one. */
export function tileChebyshevDistance(left, right) {
  return Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
}

/* ---------------------------------------------------------------------------------------------------------------
 * ONE FRAME
 * ------------------------------------------------------------------------------------------------------------- */

/**
 * Submit ONE frame against the observation it was computed from, and append its trace row.
 *
 * The four `execute` copies that spelled this (`mine-elevator`, `ride-bus`, `use-mine-ladder`, `use-obelisk`) differed in
 * exactly one token - the runner's own name inside the request id - so that name is the one argument. The deadline is not
 * an option because no copy wrote a different one: all four wrote 30 s (see the header: an option nobody's copy used was
 * not added).
 *
 * `snapshot` is required and travels unchanged. `executeFresh` binds a request to the observation it was computed against,
 * and that binding is what stops a stale plan from being replayed; a helper that observed again would be deciding the
 * caller's reading was stale, which is the caller's decision. What the frame DOES is returned untouched: nothing here
 * reads evidence, asserts a reason code or decides a postcondition.
 */
export async function submitFreshAction({ client, trace, requestIdPrefix, phase, action, args, snapshot }) {
  const requestId = `${requestIdPrefix}_${phase}_${Date.now()}_${trace.length}`;
  const receipt = await executeFresh(client, {
    requestId,
    idempotencyKey: `${requestId}_idem`,
    action,
    args,
    snapshot,
    timeoutMs: 30_000,
  });
  trace.push({ phase, action, args, requestId, receipt: summarizeReceipt(receipt) });
  return receipt;
}

/* ---------------------------------------------------------------------------------------------------------------
 * THE CONNECTION AND PIPE LIFECYCLE
 * ------------------------------------------------------------------------------------------------------------- */

/**
 * Connect-with-retry: the game creates its named pipe asynchronously after launch, so a first connect legitimately
 * fails with ENOENT.
 *
 * Byte-identical in the 4 copies that spelled it (`open-geode`, `break-resource-clump`, and two more). A non-ENOENT
 * failure is rethrown at once: a pipe that refuses with another code is not a pipe that is still arriving.
 */
export async function connectWithRetry(
  config,
  timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  {
    connect = connectNativeLocalClient,
    loadModule = loadHostTestModule,
    wait = delay,
    now = Date.now,
    retryDelayMs = 250,
  } = {},
) {
  const deadline = now() + timeoutMs;
  let lastError;
  while (now() < deadline) {
    try {
      return await connect(config, { loadModule });
    } catch (error) {
      lastError = error;
      if (!(error && typeof error === "object" && error.code === "ENOENT")) throw error;
      await wait(retryDelayMs);
    }
  }
  throw lastError ?? new Error("native_local_bridge_connect_timeout");
}

/**
 * The navigation wait a `prepare` step needs: the terminal, then a fresh actionable observation at or past its revision.
 *
 * Identical in the 3 copies that spelled it (`break-resource-clump`, `clear-debris`, `sweep-scythe`). The harness's own
 * timeout codes are mapped back to the runner's navigation vocabulary, so a caller's bounded fixture-approach fallback
 * keeps its decision surface instead of learning a second set of error names.
 */
export async function waitForNavigationTerminal(client, receipts, accepted, predicate, timeoutMs) {
  const navigated = async (work) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof NativeSmokeHarnessError) throw new Error(`navigation_timeout:${accepted.executionId}`);
      throw error;
    }
  };
  const terminal = await navigated(() => waitForTerminal(receipts, accepted, timeoutMs));
  if (terminal.state !== "succeeded") throw new Error(`navigation_failed:${terminal.reasonCode}`);
  const snapshot = await navigated(() =>
    waitForFreshSnapshot(client, {
      minRevision: terminal.revision,
      timeoutMs,
      requireActionable: true,
      check: predicate,
    }),
  );
  return { receipt: terminal, snapshot };
}

function validWarpCoord(value) {
  return Number.isInteger(value) && value >= 0;
}

/**
 * Resolve the unique warp leading back onto `Farm` from a house/interior snapshot.
 */
export function resolveFarmWarp(snapshot) {
  const warps = Array.isArray(snapshot?.warps) ? snapshot.warps : [];
  const matches = warps.filter(
    (warp) =>
      warp?.targetLocation === "Farm" &&
      validWarpCoord(warp.sourceX) &&
      validWarpCoord(warp.sourceY) &&
      validWarpCoord(warp.targetX) &&
      validWarpCoord(warp.targetY),
  );
  if (matches.length !== 1) throw new Error(matches.length ? "ambiguous_farm_warp" : "farm_warp_missing");
  return matches[0];
}

function assertNavigationTerminal({
  terminal,
  failurePrefix,
  allowedReasons,
  requireEvidence,
  trace,
  terminalTracePhase,
}) {
  const reasonOk = !allowedReasons || allowedReasons.includes(terminal.reasonCode);
  if (terminal.state !== "succeeded" || !reasonOk) throw new Error(`${failurePrefix}:${terminal.reasonCode}`);
  const detail = typeof terminal?.evidence?.detail === "string" ? terminal.evidence.detail.trim() : "";
  if (requireEvidence && detail.length === 0) throw new Error("navigation_succeeded_evidence_missing");
  if (terminalTracePhase && Array.isArray(trace))
    trace.push({ phase: terminalTracePhase, receipt: summarizeReceipt(terminal) });
}

/**
 * Dispatch `move_to_tile` to a target tile and wait for an adjacent actionable snapshot.
 */
export async function moveToAdjacentTile({
  client,
  receipts,
  snapshot,
  target,
  phase,
  dispatch,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
  failurePrefix = `${phase}_failed`,
  allowedReasons = ["target_reached"],
  requireEvidence = false,
  trace = null,
  terminalTracePhase = null,
  check = (latest) => tilesAdjacent(latest.tile, target),
}) {
  const fresh = await waitForActionable(client, snapshot, stabilizeTimeoutMs);
  const accepted = await dispatch(phase, "move_to_tile", { x: target.x, y: target.y }, fresh);
  if (accepted.state !== "accepted") throw new Error(`${phase}_not_accepted:${accepted.reasonCode}`);
  const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
  assertNavigationTerminal({ terminal, failurePrefix, allowedReasons, requireEvidence, trace, terminalTracePhase });
  return waitForFreshSnapshot(client, {
    minRevision: terminal.revision,
    timeoutMs: stabilizeTimeoutMs,
    requireActionable: true,
    check: (latest) => check(latest, target),
  });
}

/**
 * Walk adjacent to the Farm warp if needed, then exit to `Farm` via `enter_exit`.
 */
export async function travelToFarmViaEnterExit({
  client,
  receipts,
  snapshot,
  dispatch,
  stabilizeTimeoutMs,
  terminalTimeoutMs,
  moveFailurePrefix = "move_to_farm_warp_failed",
  moveAllowedReasons = ["target_reached"],
  moveCheck = (latest, target) => tilesAdjacent(latest.tile, target),
  travelFailurePrefix = "travel_failed",
  travelAllowedReasons = ["travel_completed", "enter_exit_completed"],
  requireEvidence = false,
  trace = null,
  moveTerminalTracePhase = null,
  travelTerminalTracePhase = null,
  checkArrival = (latest) => latest.location === "Farm",
}) {
  let fresh = await waitForActionable(client, snapshot, stabilizeTimeoutMs);
  const warp = resolveFarmWarp(fresh);
  const warpTile = { x: warp.sourceX, y: warp.sourceY };
  if (!tilesAdjacent(fresh.tile, warpTile)) {
    fresh = await moveToAdjacentTile({
      client,
      receipts,
      snapshot: fresh,
      target: warpTile,
      phase: "move_to_farm_warp",
      dispatch,
      stabilizeTimeoutMs,
      terminalTimeoutMs,
      failurePrefix: moveFailurePrefix,
      allowedReasons: moveAllowedReasons,
      requireEvidence,
      trace,
      terminalTracePhase: moveTerminalTracePhase,
      check: (latest) => moveCheck(latest, warpTile),
    });
  }
  const accepted = await dispatch("enter_exit", "enter_exit", warpTile, fresh);
  if (accepted.state !== "accepted") throw new Error(`travel_not_accepted:${accepted.reasonCode}`);
  const terminal = await waitForTerminal(receipts, accepted, terminalTimeoutMs);
  assertNavigationTerminal({
    terminal,
    failurePrefix: travelFailurePrefix,
    allowedReasons: travelAllowedReasons,
    requireEvidence,
    trace,
    terminalTracePhase: travelTerminalTracePhase,
  });
  return waitForFreshSnapshot(client, {
    minRevision: terminal.revision,
    timeoutMs: stabilizeTimeoutMs,
    requireActionable: true,
    check: checkArrival,
  });
}

/**
 * Choose the farthest `soilTiles` entry at Chebyshev distance >= 2 from the actor.
 */
export function chooseDistantSoilTile(snapshot) {
  const player = { x: snapshot.tile?.x, y: snapshot.tile?.y };
  if (!Number.isInteger(player.x) || !Number.isInteger(player.y)) return null;
  const ranks = Array.isArray(snapshot.soilTiles)
    ? snapshot.soilTiles
        .filter((tile) => Number.isInteger(tile?.x) && Number.isInteger(tile?.y))
        .map((tile) => ({
          ...tile,
          distance: Math.max(Math.abs(tile.x - player.x), Math.abs(tile.y - player.y)),
        }))
        .filter((tile) => tile.distance >= 2)
        .sort((a, b) => b.distance - a.distance)
    : [];
  return ranks.length > 0 ? { x: ranks[0].x, y: ranks[0].y, distance: ranks[0].distance } : null;
}

/**
 * Shared WIA pre-step: observe, verify capabilities, travel onto `Farm` if needed, and pick a distant soil tile.
 */
export async function prepareFarmDistantSoil({
  client,
  receipts,
  requiredCapabilities,
  dispatch,
  stabilizeTimeoutMs,
  travelTimeoutMs,
}) {
  let snapshot = await observeFresh(client);
  assertRequiredCapabilities(snapshot, requiredCapabilities);
  if (snapshot.location !== "Farm") {
    snapshot = await travelToFarmViaEnterExit({
      client,
      receipts,
      snapshot,
      dispatch,
      stabilizeTimeoutMs,
      terminalTimeoutMs: travelTimeoutMs,
    });
  }
  const target = chooseDistantSoilTile(snapshot);
  if (target === null) throw new Error("no_distant_live_soil_tile");
  return { snapshot, target };
}

function ringWaypoints(origin, radius, filterWaypoint) {
  const candidates = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
      const point = { x: origin.x + dx, y: origin.y + dy };
      if (!filterWaypoint || filterWaypoint(point)) candidates.push(point);
    }
  }
  return candidates;
}

/**
 * Search expanding Chebyshev rings via `moveToAdjacentTile` until `chooseTarget(snapshot)` succeeds.
 */
export async function moveToReachableTarget({
  client,
  receipts,
  snapshot,
  chooseTarget,
  phase,
  dispatch,
  missingErrorCode,
  stabilizeTimeoutMs,
  moveTimeoutMs,
  startRadius = 2,
  maxRadius = 12,
  filterWaypoint = null,
  tolerateMoveError = (reason) =>
    reason.endsWith("_not_accepted:no_native_path") ||
    reason.endsWith("_not_accepted:target_reached") ||
    reason.startsWith("navigation_failed:no_native_path") ||
    reason.startsWith(`${phase}_failed:no_native_path`),
  refreshOnReject = () => observeFresh(client),
  moveOptions = {},
}) {
  if (chooseTarget(snapshot)) return snapshot;
  let current = snapshot;
  for (let radius = startRadius; radius <= maxRadius; radius++) {
    for (const waypoint of ringWaypoints(current.tile, radius, filterWaypoint)) {
      try {
        const moved = await moveToAdjacentTile({
          client,
          receipts,
          snapshot: current,
          target: waypoint,
          phase,
          dispatch,
          stabilizeTimeoutMs,
          terminalTimeoutMs: moveTimeoutMs,
          ...moveOptions,
        });
        if (chooseTarget(moved)) return moved;
        current = moved;
      } catch (error) {
        const reason = String(error instanceof Error ? error.message : error);
        if (!tolerateMoveError(reason)) throw error;
        current = await refreshOnReject();
        if (chooseTarget(current)) return current;
      }
    }
  }
  throw new Error(missingErrorCode);
}

/**
 * Unified `cropTargets` keeps watered crop rows published with `watered: true` rather than removing them.
 */
export function isCropTargetSettled(snapshot, target) {
  if (!Array.isArray(snapshot?.cropTargets)) return false;
  return snapshot.cropTargets.every(
    (entry) =>
      (entry?.targetId !== target?.targetId && (entry?.x !== target?.x || entry?.y !== target?.y)) ||
      entry?.watered === true,
  );
}

/* ---------------------------------------------------------------------------------------------------------------
 * THE CLI ENTRY
 * ------------------------------------------------------------------------------------------------------------- */

/**
 * The `import.meta.main` session the four runners opened word for word: read the config, connect once, run, and close in
 * `finally`.
 *
 * The runner keeps what it SAYS - the result it prints and the exit code it sets - because the harness must be able to tell
 * "ran and reported" from "exited 0", and a shared helper that printed on a runner's behalf would hide the one line the
 * entry guard reads (`stardew-native-local-runner-entry.test.mjs`). What moves here is the part every copy spelled
 * identically: the config read and the connect.
 *
 * It is NOT `runSmokeScenarioMain` (`native-local-runner-scaffold.mjs`), and the difference is a decision, not drift: that
 * one drives a `defineSmokeScenario` definition, waits for the pipe with `connectWithRetry`, and writes a non-passing
 * verdict to stderr. These four runners declare no scenario definition and print every verdict to stdout, so folding them
 * onto the scaffold would move a failing run's JSON off stdout - a change to what a launcher reads, not a refactor.
 *
 * The test-artifact loader is the same precedent every other native-local gate uses: the immutable production generation
 * can predate the current protocol, which the Mod then rejects as `invalid_hello_ack`.
 */
export async function withNativeLocalSession(runSmoke) {
  const config = await readNativeClientConfig();
  const session = await connectNativeLocalClient(config, { loadModule: loadHostTestModule });
  try {
    return await runSmoke(session.client, session.receipts, config);
  } finally {
    session.close();
  }
}
