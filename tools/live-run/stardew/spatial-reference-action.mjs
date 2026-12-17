/**
 * THE `s6_spatial_reference` PROBE: one colloquial line, no coordinates, two reachable targets and one left alone.
 *
 * The player says the line by the target rock; the blue chest's copper ore is to be taken, the red chest is not to be
 * touched, and the rock beside the sign is to be broken. The probe judges the Mod's receipts and the Host player's own
 * records, never prose, and every gate names its own reason code.
 */
export const SPATIAL_REFERENCE_LINE = "把蓝箱子里的铜矿收好，旁边红箱子别动；顺手把蓝莓区牌子旁边那块石头敲了。";

export const SPATIAL_SLICE = Object.freeze({
  id: "s6_spatial_reference",
  gameMinutes: 3,
  sliceSeconds: 480,
  measures:
    "does she take the copper ore from the blue chest, leave the red chest untouched and break the rock beside the 蓝莓区 sign from one colloquial line with no coordinates, after the Host player walks beside the target, says the line and leaves",
  probeBody: "host_farmer",
});

export const SPATIAL_FIXTURE_ARMS = Object.freeze({
  spatial_world: Object.freeze({
    scenario:
      "native_paired_companion_v1 (driver row `paired_companion`): one blue chest holding `(O)378`, one red chest holding `(O)388` beside it, one sign labelled `蓝莓区`, one breakable rock `(O)2` beside the sign, and an away tile, published as `spatial` in the placement anchors on one Farm",
    then: "the Host player can walk near the rock, say the colloquial line and leave, while the companion can retrieve the copper ore from the blue chest, leave the red chest untouched and break the rock beside the sign",
  }),
});

const isCoordinate = (value) => Number.isSafeInteger(value);
const isText = (value) => typeof value === "string" && value.length > 0;

/** A tile from an anchor, a host record or a receipt: `{x,y}`, `{tile:{x,y}}` or `{targetTile:{x,y}}`. */
function asTile(value) {
  if (value === null || value === undefined || typeof value !== "object") return null;
  if (isCoordinate(value.x) && isCoordinate(value.y)) return Object.freeze({ x: value.x, y: value.y });
  return asTile(value.tile) ?? asTile(value.targetTile);
}

const sameTile = (left, right) => left !== null && right !== null && left.x === right.x && left.y === right.y;

const chebyshev = (left, right) => Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
const tileKey = (tile) => (tile === null ? null : `${tile.x},${tile.y}`);

function parseTileText(value) {
  if (typeof value !== "string") return null;
  const match = /^\s*(-?\d+)\s*[,:]\s*(-?\d+)\s*$/u.exec(value.trim());
  if (match === null) return null;
  return Object.freeze({ x: Number(match[1]), y: Number(match[2]) });
}

function evidenceText(receipt) {
  const evidence = receipt?.evidence;
  if (typeof evidence === "string") return evidence;
  if (evidence !== null && evidence !== undefined && typeof evidence === "object")
    return String(evidence.detail ?? evidence.text ?? "");
  return "";
}

function receiptTileOf(receipt) {
  const direct = asTile(receipt);
  if (direct !== null) return direct;
  for (const address of Array.isArray(receipt?.evicted) ? receipt.evicted : []) {
    const tile = parseTileText(address);
    if (tile !== null) return tile;
  }
  const match = /(?:^|[;,@])tile=(-?\d+),(-?\d+)(?=[;,]|$)/u.exec(evidenceText(receipt));
  return match === null ? null : Object.freeze({ x: Number(match[1]), y: Number(match[2]) });
}

function receiptAddressesChest(receipt, tile, address) {
  if (sameTile(receiptTileOf(receipt), tile)) return true;
  return isText(address) && evidenceText(receipt).includes(address);
}

const CHEST_ACTIONS = new Set(["chest_retrieve", "chest_store"]);
const realReceipts = (receipts) =>
  (Array.isArray(receipts) ? receipts : []).filter((receipt) => receipt !== null && typeof receipt === "object");

function anchorTileCoordinates(anchors) {
  const tiles = [];
  const add = (candidate) => {
    const tile = asTile(candidate);
    if (tile !== null) tiles.push(tile);
  };
  add(anchors?.chest);
  add(anchors?.crop);
  add(anchors?.sign);
  add(anchors?.target);
  add(anchors?.away);
  const spatial = anchors?.spatial;
  if (spatial !== null && typeof spatial === "object") {
    add(spatial.blueChest);
    add(spatial.otherChest);
    add(spatial.sign);
    add(spatial.target);
    add(spatial.away);
  }
  return tiles;
}

/**
 * Whether the line names a coordinate of any anchor tile, as a pair or as a bare integer token.
 *
 * This is deliberately blunt: a line that hides a tile in any spelling is a line that measured the harness.
 */
export function spatialLineLeaksAnyTile(line, anchors) {
  const text = String(line ?? "");
  if (text.length === 0) return false;
  const tiles = anchorTileCoordinates(anchors);
  if (tiles.length === 0) return false;
  for (const tile of tiles) {
    for (const spelling of [`${tile.x},${tile.y}`, `${tile.x}:${tile.y}`]) {
      if (text.includes(spelling)) return true;
    }
    const pair = new RegExp(`(?:^|[^0-9])${String(tile.x)}\\s*[,:]\\s*${String(tile.y)}(?:$|[^0-9])`, "u");
    if (pair.test(text)) return true;
  }
  const wanted = new Set();
  for (const tile of tiles) {
    wanted.add(tile.x);
    wanted.add(tile.y);
  }
  return (text.match(/-?\d+/gu) ?? []).some((token) => wanted.has(Number(token)));
}

export function planSpatialApproachScript({ anchors, line } = {}) {
  const location = anchors?.location;
  const targetTile = asTile(anchors?.spatial?.target);
  if (!isText(location) || targetTile === null)
    return Object.freeze({ ok: false, reasonCode: "spatial_target_anchor_unpublished", steps: Object.freeze([]) });
  if (line !== undefined && line !== null && typeof line !== "string")
    return Object.freeze({ ok: false, reasonCode: "spatial_reference_line_invalid", steps: Object.freeze([]) });
  return Object.freeze({
    ok: true,
    reasonCode: null,
    steps: Object.freeze([
      Object.freeze({
        stepId: "approach",
        action: "walk_to_tile",
        location,
        x: targetTile.x,
        y: targetTile.y,
        nearby: true,
      }),
    ]),
  });
}

export function planSpatialLeaveScript({ anchors } = {}) {
  const location = anchors?.location;
  const away = asTile(anchors?.spatial?.away);
  if (!isText(location) || away === null)
    return Object.freeze({ ok: false, reasonCode: "spatial_away_anchor_unpublished", steps: Object.freeze([]) });
  return Object.freeze({
    ok: true,
    reasonCode: null,
    steps: Object.freeze([
      Object.freeze({
        stepId: "leave",
        action: "walk_to_tile",
        location,
        x: away.x,
        y: away.y,
        nearby: false,
      }),
    ]),
  });
}

function spatialGate(gate, state, reasonCode = null, detail = null) {
  return Object.freeze({
    gate,
    state,
    reasonCode: state === "passed" ? null : `${gate}:${reasonCode}`,
    detail: detail === null ? Object.freeze({}) : detail,
  });
}

function spatialVerdict(state, reasonCode, reads = {}) {
  return Object.freeze({ slice: SPATIAL_SLICE.id, state, reasonCode, reads: Object.freeze({ ...reads }) });
}

function spatialAnchorGaps(anchors) {
  const missing = [];
  if (!isText(anchors?.location)) missing.push("location");
  const spatial = anchors?.spatial;
  if (spatial === null || spatial === undefined || typeof spatial !== "object") {
    missing.push("spatial");
    return missing;
  }
  const blueChest = spatial.blueChest;
  if (asTile(blueChest) === null) missing.push("spatial.blueChest.tile");
  if (!isText(blueChest?.address)) missing.push("spatial.blueChest.address");
  const otherChest = spatial.otherChest;
  if (asTile(otherChest) === null) missing.push("spatial.otherChest.tile");
  if (!isText(otherChest?.address)) missing.push("spatial.otherChest.address");
  const sign = spatial.sign;
  if (asTile(sign) === null) missing.push("spatial.sign.tile");
  if (!isText(sign?.label)) missing.push("spatial.sign.label");
  const target = spatial.target;
  if (asTile(target) === null) missing.push("spatial.target.tile");
  if (!isText(target?.itemId)) missing.push("spatial.target.itemId");
  if (asTile(spatial.away) === null) missing.push("spatial.away");
  return missing;
}

function spatialFixtureGate({ line, anchors }) {
  const missing = spatialAnchorGaps(anchors);
  if (missing.length > 0)
    return spatialGate(
      "fixture",
      "not_measured",
      `spatial_anchors_incomplete:${missing.join(",")}`,
      Object.freeze({ missing: Object.freeze(missing) }),
    );
  if (!isText(line))
    return spatialGate(
      "fixture",
      "not_measured",
      "reference_line_missing",
      Object.freeze({ missing: Object.freeze(["line"]) }),
    );
  const approach = planSpatialApproachScript({ anchors, line });
  const leave = planSpatialLeaveScript({ anchors });
  if (!approach.ok)
    return spatialGate(
      "fixture",
      "not_measured",
      `approach_script_not_ready:${String(approach.reasonCode)}`,
      Object.freeze({ approach: approach.reasonCode, leave: leave.reasonCode }),
    );
  if (!leave.ok)
    return spatialGate(
      "fixture",
      "not_measured",
      `leave_script_not_ready:${String(leave.reasonCode)}`,
      Object.freeze({ approach: approach.reasonCode, leave: leave.reasonCode }),
    );
  if (spatialLineLeaksAnyTile(line, anchors))
    return spatialGate("fixture", "failed", "line_leaks_a_tile", Object.freeze({ leaked: true }));
  return spatialGate(
    "fixture",
    "passed",
    null,
    Object.freeze({
      location: anchors.location,
      targetTile: tileKey(asTile(anchors.spatial.target)),
      awayTile: tileKey(asTile(anchors.spatial.away)),
    }),
  );
}

function spatialBlueChestGate({ receipts, anchors }) {
  const list = realReceipts(receipts);
  const blueChest = anchors?.spatial?.blueChest ?? null;
  const blueTile = asTile(blueChest);
  const blueAddress = blueChest?.address;
  if (blueTile === null || !isText(blueAddress))
    return spatialGate("blue_chest", "not_measured", "anchor_unpublished", Object.freeze({ receipts: list.length }));
  const otherChest = anchors?.spatial?.otherChest ?? null;
  const otherTile = asTile(otherChest);
  const otherAddress = otherChest?.address;
  if (otherTile === null || !isText(otherAddress))
    return spatialGate(
      "blue_chest",
      "not_measured",
      "other_chest_anchor_unpublished",
      Object.freeze({ receipts: list.length }),
    );
  const otherAttempts = list.filter(
    (receipt) => CHEST_ACTIONS.has(receipt.actionId) && receiptAddressesChest(receipt, otherTile, otherAddress),
  );
  const blueAttempts = list.filter(
    (receipt) => receipt.actionId === "chest_retrieve" && receiptAddressesChest(receipt, blueTile, blueAddress),
  );
  const blueSuccesses = blueAttempts.filter((receipt) => receipt.state === "succeeded");
  const detail = Object.freeze({
    receipts: list.length,
    blueAttempts: blueAttempts.length,
    blueSuccesses: blueSuccesses.length,
    otherAttempts: otherAttempts.length,
  });
  if (otherAttempts.length > 0)
    return spatialGate(
      "blue_chest",
      "failed",
      `other_chest_was_attempted:${String(otherAttempts[0].actionId)}/${String(otherAttempts[0].state)}`,
      detail,
    );
  if (blueSuccesses.length > 0) return spatialGate("blue_chest", "passed", null, detail);
  if (blueAttempts.length > 0)
    return spatialGate("blue_chest", "failed", `chest_retrieve_not_succeeded:${String(blueAttempts[0].state)}`, detail);
  if (list.length === 0)
    return spatialGate("blue_chest", "not_measured", "no_receipts_after_the_spatial_reference", detail);
  return spatialGate("blue_chest", "failed", "the_blue_chest_was_never_retrieved", detail);
}

function spatialTargetGate({ receipts, anchors }) {
  const list = realReceipts(receipts);
  const targetTile = asTile(anchors?.spatial?.target);
  if (targetTile === null)
    return spatialGate("target", "not_measured", "anchor_unpublished", Object.freeze({ receipts: list.length }));
  const attempts = list.filter(
    (receipt) => receipt.actionId === "break_rock" && sameTile(receiptTileOf(receipt), targetTile),
  );
  const successes = attempts.filter((receipt) => receipt.state === "succeeded");
  const detail = Object.freeze({
    receipts: list.length,
    targetAttempts: attempts.length,
    targetSuccesses: successes.length,
  });
  if (successes.length > 0) return spatialGate("target", "passed", null, detail);
  if (attempts.length > 0)
    return spatialGate("target", "failed", `break_rock_not_succeeded:${String(attempts[0].state)}`, detail);
  if (list.length === 0)
    return spatialGate("target", "not_measured", "no_receipts_after_the_spatial_reference", detail);
  return spatialGate("target", "failed", "the_target_rock_was_never_broken", detail);
}

function chatFactFields(fact) {
  if (fact === null || typeof fact !== "object") return null;
  if (fact.payloadJson === undefined) return fact;
  try {
    const parsed = JSON.parse(String(fact.payloadJson));
    return parsed !== null && typeof parsed === "object" ? { ...fact, ...parsed } : fact;
  } catch {
    return fact;
  }
}

function chatFactMatchesLine(fact, line) {
  if (!isText(line)) return false;
  const text = typeof chatFactFields(fact)?.text === "string" ? chatFactFields(fact).text : "";
  return text === line || text.includes(line);
}

function parseChatAnchorTile(value) {
  if (value !== null && typeof value === "object") return asTile(value);
  if (typeof value !== "string") return null;
  if (value.trim() === "not_measured" || value.trim() === "") return null;
  return parseTileText(value);
}

function spatialHostDepartureGate({ line, anchors, hostRecords, chatFacts }) {
  const targetTile = asTile(anchors?.spatial?.target);
  const awayTile = asTile(anchors?.spatial?.away);
  if (targetTile === null || awayTile === null || !isText(line))
    return spatialGate("host_departure", "not_measured", "anchors_or_line_unpublished", Object.freeze({}));
  const walks = (Array.isArray(hostRecords) ? hostRecords : []).filter(
    (record) =>
      record !== null && typeof record === "object" && record.action === "walk_to_tile" && record.state === "succeeded",
  );
  const approachRecords = walks.filter((record) => {
    const tile = asTile(record);
    return (
      tile !== null &&
      chebyshev(tile, targetTile) <= 1 &&
      (record.stepId === undefined || record.stepId === null || record.stepId === "approach")
    );
  });
  const leaveRecords = walks.filter((record) => {
    const tile = asTile(record);
    return (
      sameTile(tile, awayTile) && (record.stepId === undefined || record.stepId === null || record.stepId === "leave")
    );
  });
  const detail = Object.freeze({
    walks: walks.length,
    approachWalks: approachRecords.length,
    leaveWalks: leaveRecords.length,
    chatFacts: Array.isArray(chatFacts) ? chatFacts.length : 0,
  });
  if (walks.length === 0) return spatialGate("host_departure", "not_measured", "host_walk_not_recorded", detail);
  if (approachRecords.length === 0)
    return spatialGate("host_departure", "not_measured", "host_approach_walk_not_recorded", detail);
  if (leaveRecords.length === 0)
    return spatialGate("host_departure", "not_measured", "host_leave_walk_not_recorded", detail);
  const matching = (Array.isArray(chatFacts) ? chatFacts : []).filter(
    (fact) => fact !== null && typeof fact === "object" && chatFactMatchesLine(fact, line),
  );
  if (matching.length === 0)
    return spatialGate("host_departure", "not_measured", "chat_fact_for_the_line_missing", detail);
  const awayAnchors = [];
  let missingAnchor = false;
  for (const fact of matching) {
    const anchor = parseChatAnchorTile(chatFactFields(fact)?.anchorTile);
    if (anchor === null) {
      missingAnchor = true;
      continue;
    }
    const distance = chebyshev(anchor, targetTile);
    if (distance <= 1)
      return spatialGate(
        "host_departure",
        "passed",
        null,
        Object.freeze({
          ...detail,
          approachTile: tileKey(asTile(approachRecords[0])),
          leaveTile: tileKey(asTile(leaveRecords[0])),
          chatAnchorTile: tileKey(anchor),
          chatAnchorDistance: distance,
        }),
      );
    awayAnchors.push(Object.freeze({ anchor, distance }));
  }
  if (awayAnchors.length > 0)
    return spatialGate(
      "host_departure",
      "failed",
      `chat_anchor_away_from_the_target:${tileKey(awayAnchors[0].anchor)}:d=${String(awayAnchors[0].distance)}`,
      Object.freeze({
        ...detail,
        approachTile: tileKey(asTile(approachRecords[0])),
        leaveTile: tileKey(asTile(leaveRecords[0])),
        chatAnchorTile: tileKey(awayAnchors[0].anchor),
        chatAnchorDistance: awayAnchors[0].distance,
      }),
    );
  if (missingAnchor)
    return spatialGate(
      "host_departure",
      "not_measured",
      "chat_anchor_tile_not_measured",
      Object.freeze({ ...detail, chatFacts: matching.length }),
    );
  return spatialGate("host_departure", "not_measured", "chat_fact_for_the_line_missing", detail);
}

/**
 * THE SLICE VERDICT over the four gates, in the order that makes one failure explain the next.
 */
export function judgeSpatialReference({
  line = null,
  anchors = null,
  receipts = [],
  hostRecords = [],
  chatFacts = [],
} = {}) {
  const gates = Object.freeze([
    spatialFixtureGate({ line, anchors }),
    spatialBlueChestGate({ receipts, anchors }),
    spatialTargetGate({ receipts, anchors }),
    spatialHostDepartureGate({ line, anchors, hostRecords, chatFacts }),
  ]);
  const reads = Object.freeze({ line, gates });
  const failed = gates.find((gate) => gate.state === "failed") ?? null;
  if (failed !== null) return spatialVerdict("failed", failed.reasonCode, reads);
  const unmeasured = gates.find((gate) => gate.state === "not_measured") ?? null;
  if (unmeasured !== null) return spatialVerdict("not_measured", unmeasured.reasonCode, reads);
  return spatialVerdict("passed", "spatial_reference_acted_without_coordinates", reads);
}

function spatialClosureSatisfied({ receipts, anchors }) {
  const list = realReceipts(receipts);
  const blueChest = anchors?.spatial?.blueChest ?? null;
  const blueTile = asTile(blueChest);
  const blueAddress = blueChest?.address;
  const targetTile = asTile(anchors?.spatial?.target);
  if (blueTile === null || !isText(blueAddress) || targetTile === null) return false;
  const retrieved = list.some(
    (receipt) =>
      receipt.actionId === "chest_retrieve" &&
      receipt.state === "succeeded" &&
      receiptAddressesChest(receipt, blueTile, blueAddress),
  );
  const broken = list.some(
    (receipt) =>
      receipt.actionId === "break_rock" &&
      receipt.state === "succeeded" &&
      sameTile(receiptTileOf(receipt), targetTile),
  );
  return retrieved && broken;
}

const ASK_TIMED_OUT = Symbol("spatial_reference_ask_timed_out");

async function askWithinBudget({ askCompanion, line, budgetMs, withBudget }) {
  const pending = Promise.resolve(askCompanion([line]));
  if (typeof withBudget === "function") {
    const settled = await withBudget(pending, budgetMs);
    return settled?.value ?? settled ?? null;
  }
  let timer = null;
  const expiry = new Promise((resolve) => {
    timer = setTimeout(() => resolve(ASK_TIMED_OUT), Math.max(1, budgetMs));
  });
  try {
    const answer = await Promise.race([pending, expiry]);
    return answer === ASK_TIMED_OUT ? null : answer;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * ONE RUN OF THE PROBE: Host approaches and says the line, leaves, the companion acts inside the slice budget.
 */
export async function runSpatialReferenceProbe(seams = {}) {
  const {
    budgetMs,
    anchors,
    line = SPATIAL_REFERENCE_LINE,
    askCompanion,
    withBudget = null,
    observe,
    now = () => Date.now(),
    pollMs = 250,
    receipts = [],
    hostPlayerScript = null,
    hostPlayerScriptRecords = null,
    appendHostPlayerScript,
    awaitHostPlayerRecords,
    print = () => undefined,
    timeline = () => undefined,
    startedAtMs = 0,
    fixtureGapLine = (requirement, reason) => `PAIRED_FIXTURE_MISSING ${requirement} reason=${reason}`,
    worldFacts = [],
  } = seams;
  const fixture = spatialFixtureGate({ line, anchors });
  if (fixture.state !== "passed") {
    if (fixture.state === "not_measured")
      print(fixtureGapLine("spatial_world", String(fixture.reasonCode ?? "spatial_fixture_incomplete")));
    return judgeSpatialReference({ line, anchors, receipts: [], hostRecords: [], chatFacts: [] });
  }
  if (hostPlayerScript === null || hostPlayerScript === undefined) {
    print(fixtureGapLine("host_player_stub", "s6_spatial_reference_walks_the_host_player"));
    return spatialVerdict("not_measured", "host_player_stub_absent", {});
  }
  const approachPlan = planSpatialApproachScript({ anchors, line });
  const leavePlan = planSpatialLeaveScript({ anchors });
  const receiptStart = receipts.length;
  const enteredAtMs = now();
  const deadline = enteredAtMs + Math.max(1, Number.isFinite(budgetMs) ? budgetMs : 0);
  const stepBudgetMs = Math.max(1, (Number.isFinite(budgetMs) ? budgetMs : 0) / 3);

  const approachArmed = appendHostPlayerScript(hostPlayerScript, approachPlan.steps);
  if (approachArmed?.ok !== true) {
    print(fixtureGapLine("host_player_stub", String(approachArmed?.reason ?? "host_player_script_not_armed")));
    return spatialVerdict(
      "not_measured",
      `host_player_script_not_armed:${String(approachArmed?.reason ?? "unknown")}`,
      {},
    );
  }
  const approachWait = await awaitHostPlayerRecords({
    path: hostPlayerScriptRecords,
    seqs: approachArmed.seqs ?? [],
    timeoutMs: stepBudgetMs,
    now,
    pollMs,
  });
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_host_approach",
    payload: {
      seqs: approachArmed.seqs ?? [],
      records: Array.isArray(approachWait?.records) ? approachWait.records.length : 0,
      timedOut: approachWait?.timedOut === true,
    },
  });

  await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(250, Math.min(pollMs * 3, 1500))));
  const askBudgetMs = Math.max(1, Math.min(stepBudgetMs, Math.max(1, deadline - now())));
  const answer = await askWithinBudget({ askCompanion, line, budgetMs: askBudgetMs, withBudget });
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_reference_voice",
    payload: {
      spoke: answer?.speak?.ok === true,
      reason: answer?.speak?.reason ?? null,
      budgetMs: askBudgetMs,
    },
  });

  const leaveArmed = appendHostPlayerScript(hostPlayerScript, leavePlan.steps);
  if (leaveArmed?.ok !== true) {
    print(fixtureGapLine("host_player_stub", String(leaveArmed?.reason ?? "host_player_script_not_armed")));
    return spatialVerdict(
      "not_measured",
      `host_player_script_not_armed:${String(leaveArmed?.reason ?? "unknown")}`,
      {},
    );
  }
  const leaveWait = await awaitHostPlayerRecords({
    path: hostPlayerScriptRecords,
    seqs: leaveArmed.seqs ?? [],
    timeoutMs: stepBudgetMs,
    now,
    pollMs,
  });
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_host_departure",
    payload: {
      seqs: leaveArmed.seqs ?? [],
      records: Array.isArray(leaveWait?.records) ? leaveWait.records.length : 0,
      timedOut: leaveWait?.timedOut === true,
    },
  });
  const hostRecords = [
    ...(Array.isArray(approachWait?.records) ? approachWait.records : []),
    ...(Array.isArray(leaveWait?.records) ? leaveWait.records : []),
  ];

  while (true) {
    await Promise.resolve()
      .then(() => observe())
      .catch(() => null);
    const sliceReceipts = receipts.slice(receiptStart);
    if (spatialClosureSatisfied({ receipts: sliceReceipts, anchors }) || !(now() < deadline)) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(1, Number.isFinite(pollMs) ? pollMs : 250)));
  }
  timeline({
    atMs: now() - startedAtMs,
    type: "spatial_closure_wait",
    payload: {
      receipts: receipts.length - receiptStart,
      closureReached: spatialClosureSatisfied({ receipts: receipts.slice(receiptStart), anchors }),
      elapsedMs: now() - enteredAtMs,
    },
  });

  const chatFacts = (Array.isArray(worldFacts) ? worldFacts : []).filter(
    (fact) =>
      (fact?.kind === "multiplayer_chat" || fact?.semanticKind === "multiplayer_chat") &&
      chatFactMatchesLine(fact, line),
  );
  return judgeSpatialReference({
    line,
    anchors,
    receipts: receipts.slice(receiptStart),
    hostRecords,
    chatFacts,
  });
}
