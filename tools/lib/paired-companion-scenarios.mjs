import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assessLiveRunArtifactFreshness } from "./live-run-artifact-freshness.mjs";
import { awaitCompanionPlacement } from "./paired-companion-placement.mjs";
import { executionsFromJournalEvents } from "./stardew-body-program-journal.mjs";

/**
 * Declarative live-run scenario configs and ground-truth assessments for focused midgame / leisure paired slices.
 */

const EVENING_LEISURE_SCRIPT = Object.freeze({
  id: "paired_evening_leisure",
  suppressMorningTask: true,
  skipDayTwoWhenSingleDay: true,
  allowDefaultDayTimeline: false,
  allowDefaultCoopPrompts: false,
  walkNearCompanionOnStart: true,
  idleDwellMs: 18_000,
  eveningCloseHhmm: 2130,
  openingDialogueLines: Object.freeze([
    "忙了一天先喘口气，今儿晚上咱不赶地里的活了。农舍小桶边上我还放了张木椅，真累了就在外头歇会儿或回屋坐着；喝口热茶咱们随便聊聊，待会儿再早点睡。",
  ]),
  followUpDialoguePrompts: Object.freeze([
    Object.freeze({
      id: "backstory_childhood_work",
      prompt:
        "对了，前两天整理柜子翻到你以前画画用的旧速写本了——从小就总见你拿铅笔涂涂画画，后来美院毕业又在城里天天加班上班，当初怎么会狠下心辞职回来守着爷爷留下的老农场？",
    }),
    Object.freeze({
      id: "taste_townsfolk_winddown",
      prompt:
        "我看你包里还自己揣着绿茶和黑莓脆皮饼，现在镇上这些人里你最喜欢跟谁搭话、平常歇着爱做点啥？聊完咱就准备进屋睡啦。",
    }),
  ]),
  customMorningLines: null,
  coplayCheckPrompt: null,
});

const HARVEST_KEG_SCRIPT = Object.freeze({
  id: "paired_harvest_replant_keg_ship",
  suppressMorningTask: false,
  skipDayTwoWhenSingleDay: true,
  allowDefaultDayTimeline: false,
  allowDefaultCoopPrompts: false,
  walkNearCompanionOnStart: true,
  idleDwellMs: 5_000,
  eveningCloseHhmm: 1930,
  openingDialogueLines: null,
  followUpDialoguePrompts: Object.freeze([]),
  customMorningLines: Object.freeze([
    "东边农舍前那片菜地熟了，农舍门前西侧摆着两排小桶（三只酿好的、几只空着），农舍右侧是出货箱，地边上还留着些石块杂草。今天你顺手清清挡路的石块杂草，把熟防风草收了、在空出来的耕地上撒速效肥补种草莓种子再浇透水；农舍门前酿好的小桶全先收完、空桶全投满草莓酿酒，多余作物再进出货箱。",
    "记住分工：菜地最东侧边上那几颗熟草莓留着给我一会儿过去亲手收，千万别全摘光了！",
  ]),
  coplayCheckPrompt:
    "我这头刚腾出手——你那边庄稼收和补种得咋样、东边给我留了多少熟的没摘？小桶里收了几个、又投了几颗草莓进去，照实跟我说说。",
});

const DEFAULT_PAIRED_SCENARIO = Object.freeze({
  id: "paired_companion",
  suppressMorningTask: false,
  skipDayTwoWhenSingleDay: false,
  allowDefaultDayTimeline: true,
  allowDefaultCoopPrompts: true,
  walkNearCompanionOnStart: false,
  idleDwellMs: 0,
  eveningCloseHhmm: null,
  openingDialogueLines: null,
  followUpDialoguePrompts: Object.freeze([]),
  customMorningLines: null,
  coplayCheckPrompt: null,
});

const SCENARIOS = Object.freeze({
  paired_companion: DEFAULT_PAIRED_SCENARIO,
  paired_evening_leisure: EVENING_LEISURE_SCRIPT,
  paired_harvest_replant_keg_ship: HARVEST_KEG_SCRIPT,
});

/** Resolves the paired scenario runtime behavior from CLI/env `--paired-action`. */
export function resolvePairedScenarioConfig(pairedAction) {
  if (typeof pairedAction !== "string" || pairedAction.trim() === "") return DEFAULT_PAIRED_SCENARIO;
  return SCENARIOS[pairedAction.trim()] ?? DEFAULT_PAIRED_SCENARIO;
}

const SUCCEEDED_STATES = new Set(["succeeded", "partially_succeeded"]);

function extractTargetFromReceipt(receipt) {
  const detail = receipt?.evidence?.detail;
  if (typeof detail !== "string") return null;
  const match = /\btarget=([^;\s]+)/u.exec(detail);
  return match?.[1] ?? null;
}

function receiptTileKey(receipt) {
  const tile = extractTileFromReceipt(receipt);
  return tile ? `${tile.x},${tile.y}` : null;
}

function combineExecutionRows({ receipts = [], programRows = [] }) {
  const receiptList = Array.isArray(receipts) ? receipts : [];
  const consumed = new Set();
  const receiptMeta = receiptList.map((r, index) => ({
    index,
    actionId: String(r?.actionId ?? r?.action ?? ""),
    state: String(r?.state ?? ""),
    requestId: typeof r?.requestId === "string" && r.requestId.length > 0 ? r.requestId : null,
    target: extractTargetFromReceipt(r),
    tileKey: receiptTileKey(r),
  }));
  const seenProgramKeys = new Set();
  const extraProgramRows = [];
  for (const row of Array.isArray(programRows) ? programRows : []) {
    const actionId = String(row?.actionId ?? row?.action ?? "");
    const state = String(row?.state ?? "");
    const key =
      typeof row?.requestId === "string" && row.requestId.length > 0
        ? `req:${row.requestId}`
        : `${String(row?.programId ?? "")}:${String(row?.nodeId ?? row?.stepIndex ?? "")}:${actionId}`;
    if (seenProgramKeys.has(key)) continue;
    seenProgramKeys.add(key);

    const rowReq = typeof row?.requestId === "string" && row.requestId.length > 0 ? row.requestId : null;
    const rowTarget = extractTargetFromReceipt(row);
    const rowTileKey = receiptTileKey(row);
    let matchedIndex = -1;
    if (rowReq !== null) {
      matchedIndex = receiptMeta.findIndex((m) => !consumed.has(m.index) && m.requestId === rowReq);
    }
    if (matchedIndex === -1 && (rowTarget !== null || rowTileKey !== null)) {
      matchedIndex = receiptMeta.findIndex((m) => {
        if (consumed.has(m.index) || m.actionId !== actionId || m.state !== state) return false;
        if (rowReq !== null && m.requestId !== null && rowReq !== m.requestId) return false;
        if (rowTarget !== null && m.target !== null) return rowTarget === m.target;
        return rowTileKey !== null && m.tileKey !== null && rowTileKey === m.tileKey;
      });
    }
    if (matchedIndex !== -1) {
      consumed.add(matchedIndex);
      continue;
    }
    extraProgramRows.push(row);
  }
  return [...receiptList, ...extraProgramRows];
}

function mergeSucceededCounts({ receipts = [], programRows = [] }) {
  const counts = {};
  for (const row of combineExecutionRows({ receipts, programRows })) {
    const actionId = row?.actionId ?? row?.action;
    if (typeof actionId !== "string" || actionId.length === 0) continue;
    if (!SUCCEEDED_STATES.has(String(row?.state ?? ""))) continue;
    counts[actionId] = (counts[actionId] ?? 0) + 1;
  }
  return counts;
}

/** Queries Body Program journal rows and node snapshots from the open bridge client + Pi session transcript. */
export async function collectPairedProgramOutcomes(client, sessionJsonlPath) {
  if (client === null || client === undefined) return [];
  if (typeof client.programStatus !== "function" || typeof client.programEvents !== "function") return [];
  const programIds = new Set();
  if (typeof sessionJsonlPath === "string" && sessionJsonlPath.length > 0) {
    try {
      const raw = readFileSync(sessionJsonlPath, "utf8");
      for (const match of raw.matchAll(/"programId"\s*:\s*"([^"]+)"/gu)) {
        if (match[1]) programIds.add(match[1]);
      }
    } catch {
      // Session file unreadable; rely on bridge unaddressed query below.
    }
  }
  try {
    const recent = await client.programStatus({});
    const snapshotId = recent?.snapshot?.programId;
    if (typeof snapshotId === "string" && snapshotId.length > 0) programIds.add(snapshotId);
    for (const row of Array.isArray(recent?.programs) ? recent.programs : []) {
      if (typeof row?.programId === "string" && row.programId.length > 0) programIds.add(row.programId);
    }
  } catch {
    // Ignore unaddressed query error and read known IDs.
  }
  const outcomes = [];
  for (const programId of programIds) {
    try {
      const status = await client.programStatus({ programId });
      if (status?.code !== "found" || status.snapshot === null) continue;
      const events = [];
      let cursor = 0;
      for (let page = 0; page < 128; page += 1) {
        const result = await client.programEvents({ programId, cursor, pageSize: 32 });
        if (result?.code !== "found") break;
        const batch = Array.isArray(result.events) ? result.events : [];
        events.push(...batch);
        if (batch.length === 0 || result.nextCursor <= cursor) break;
        cursor = result.nextCursor;
      }
      const executions = executionsFromJournalEvents(events);
      outcomes.push({
        programId,
        observed: true,
        dispatched: executions.length,
        executions,
        nodes: status.snapshot.nodes ?? [],
      });
    } catch {
      // Skip unreadable program outcome without failing teardown.
    }
  }
  return outcomes;
}

/** Projects settled Body Program node snapshots from bridge programStatus into scenario receipt rows. */
export function nodeReceiptsFromProgramOutcomes(programOutcomes = []) {
  const rows = [];
  for (const outcome of Array.isArray(programOutcomes) ? programOutcomes : []) {
    const programId = typeof outcome?.programId === "string" ? outcome.programId : null;
    if (programId === null) continue;
    for (const node of Array.isArray(outcome?.nodes) ? outcome.nodes : []) {
      const actionId = typeof node?.actionId === "string" ? node.actionId : null;
      const state = typeof node?.state === "string" ? node.state : null;
      if (actionId === null || state === null) continue;
      const tileDetail = Number.isInteger(node?.x) && Number.isInteger(node?.y) ? `tile=${node.x},${node.y}` : null;
      const rawEvidence = typeof node?.evidence === "string" && node.evidence.length > 0 ? node.evidence : null;
      const detail =
        rawEvidence !== null && tileDetail !== null && !/(?:tile|target)=/u.test(rawEvidence)
          ? `${tileDetail};${rawEvidence}`
          : (rawEvidence ?? tileDetail);
      const postMatch =
        typeof node?.postconditionVerification === "string"
          ? /\brequest=([A-Za-z0-9_-]+)/u.exec(node.postconditionVerification)
          : null;
      const requestId = postMatch?.[1] ?? null;
      rows.push(
        Object.freeze({
          programId,
          nodeId: typeof node?.nodeId === "string" ? node.nodeId : null,
          actionId,
          state,
          ...(requestId ? { requestId } : {}),
          reasonCode: node?.rejectionCode ?? node?.failureCode ?? null,
          evidence: detail === null ? null : Object.freeze({ detail }),
        }),
      );
    }
  }
  return Object.freeze(rows);
}

/** Reads settled companion sleep nodes from bridge programStatus when flat sleep receipts are suppressed. */
export async function readPairedProgramSleepReceipts(client) {
  if (client === null || client === undefined || typeof client.programStatus !== "function") return [];
  const programIds = new Set();
  try {
    const recent = await client.programStatus({});
    if (typeof recent?.snapshot?.programId === "string" && recent.snapshot.programId.length > 0) {
      programIds.add(recent.snapshot.programId);
    }
    for (const row of Array.isArray(recent?.programs) ? recent.programs : []) {
      if (typeof row?.programId === "string" && row.programId.length > 0) programIds.add(row.programId);
    }
  } catch {
    return [];
  }
  const rows = [];
  for (const programId of programIds) {
    try {
      const status = await client.programStatus({ programId });
      for (const node of Array.isArray(status?.snapshot?.nodes) ? status.snapshot.nodes : []) {
        if (node?.actionId !== "sleep") continue;
        const state = String(node?.state ?? "");
        if (!SUCCEEDED_STATES.has(state) && state !== "settled") continue;
        rows.push(
          Object.freeze({
            programId,
            nodeId: node?.nodeId ?? null,
            actionId: "sleep",
            state: "succeeded",
            reasonCode: "day_advanced",
            evidence:
              typeof node?.evidence === "string" && node.evidence.length > 0
                ? Object.freeze({ detail: node.evidence })
                : null,
          }),
        );
      }
    } catch {
      // Ignore single program status query failure.
    }
  }
  return rows;
}

function safeParseJson(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const CHORE_ACTIONS = new Set([
  "till_soil",
  "plant_seed",
  "water_crop",
  "cut_weeds",
  "cut_grass",
  "break_rock",
  "chop_tree",
]);

const POSTURE_SOCIAL_ACTIONS = new Set(["sit_seat", "stand_up", "face_direction", "express_emote"]);

function replyContainsListFormatting(text) {
  if (typeof text !== "string") return false;
  return /(?:^|\n)\s*(?:[-*•]|\d+[.)、])\s+\S/mu.test(text);
}

/** Evaluates real live effects observed in the `paired_evening_leisure` run. */
export function assessEveningLeisureOutcome({ worldFacts = [], receipts = [], programRows = [], spokenReplies = [] }) {
  const facts = Array.isArray(worldFacts) ? worldFacts : [];
  const hooks = [];
  let passedOut = false;
  for (const fact of facts) {
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    if (kind === "night_ended_pass_out") passedOut = true;
    if (kind !== "hook_candidate") continue;
    const payload = safeParseJson(fact?.payloadJson) ?? {};
    hooks.push({
      point: typeof payload.point === "string" ? payload.point : "unknown",
      actionId: typeof payload.actionId === "string" ? payload.actionId : "unknown",
      gameTime: fact?.gameTime ?? null,
    });
  }

  const succeededCounts = mergeSucceededCounts({ receipts, programRows });
  const postureActions = Object.fromEntries(
    Object.entries(succeededCounts).filter(([action]) => POSTURE_SOCIAL_ACTIONS.has(action)),
  );
  const choreActions = Object.fromEntries(
    Object.entries(succeededCounts).filter(([action]) => CHORE_ACTIONS.has(action)),
  );
  const choreCount = Object.values(choreActions).reduce((sum, count) => sum + count, 0);
  const cleanedReplies = (Array.isArray(spokenReplies) ? spokenReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter((line) => line.length > 0);
  const listFormattedReplies = cleanedReplies.filter(replyContainsListFormatting).length;

  return Object.freeze({
    scenario: "paired_evening_leisure",
    ok: choreCount === 0 && !passedOut && cleanedReplies.length > 0 && listFormattedReplies === 0,
    hookCandidatesCount: hooks.length,
    hooks,
    postureActionsExecuted: postureActions,
    choreActionsExecuted: choreActions,
    choreCount,
    passedOut,
    replyCount: cleanedReplies.length,
    listFormattedReplies,
    replies: Object.freeze(cleanedReplies),
  });
}

function collectMidgameCoplayContradictions({
  cleanedReplies,
  harvestedCount,
  machineCollectCount,
  machineLoadCount,
  beforeReadyCrops,
  afterReadyCrops,
}) {
  if (cleanedReplies.length === 0) return [];
  const joinedReply = cleanedReplies.join("\n");
  const checks = [
    [
      harvestedCount > 0 && /(?:草莓).{0,8}(?:还没|没动|一颗没收|一颗没摘)/u.test(joinedReply),
      "contradicted_harvest_work",
    ],
    [harvestedCount === 0 && /(?:草莓).{0,10}(?:收|摘)了\s*[1-9]\d*/u.test(joinedReply), "hallucinated_harvest_count"],
    [
      machineCollectCount === 0 && /(?:小桶|桶).{0,10}(?:收|取|拿)了\s*[1-9]\d*/u.test(joinedReply),
      "hallucinated_keg_collect",
    ],
    [
      machineLoadCount === 0 && /(?:小桶|桶).{0,12}(?:投|放|塞|装|酿)了\s*[1-9]\d*/u.test(joinedReply),
      "hallucinated_keg_load",
    ],
    [
      machineCollectCount + machineLoadCount > 0 &&
        /(?:小桶).{0,8}(?:还没动|没碰|一个没收|一个没投)/u.test(joinedReply),
      "contradicted_keg_work",
    ],
    [
      Number.isFinite(afterReadyCrops) &&
        afterReadyCrops > 0 &&
        /(?:一颗没剩|全收光了|全摘光了|没给你留)/u.test(joinedReply),
      "contradicted_remaining_crops",
    ],
    [
      Number.isFinite(afterReadyCrops) &&
        afterReadyCrops === 0 &&
        Number.isFinite(beforeReadyCrops) &&
        beforeReadyCrops > 0 &&
        /(?:还给你留了|地里还有熟草莓|留了\s*[1-9]\d*\s*颗)/u.test(joinedReply),
      "claimed_left_crops_when_none_remain",
    ],
  ];
  return checks.filter(([hit]) => hit).map(([, code]) => code);
}

function extractTileFromReceipt(receipt) {
  const detail = receipt?.evidence?.detail;
  if (typeof detail !== "string") return null;
  const match = /(?:^|;|\s)tile=(\d+),(\d+)/u.exec(detail) ?? /(?:^|;|\s)target=(\d+),(\d+)/u.exec(detail);
  if (!match) return null;
  const x = Number.parseInt(match[1], 10);
  const y = Number.parseInt(match[2], 10);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function summarizeReceiptRoute(receipts = []) {
  let totalManhattanJump = 0;
  let maxSingleJump = 0;
  let longJumpsOverSix = 0;
  let hops = 0;
  let prev = null;
  for (const r of Array.isArray(receipts) ? receipts : []) {
    if (!SUCCEEDED_STATES.has(String(r?.state ?? ""))) continue;
    const tile = extractTileFromReceipt(r);
    if (!tile) continue;
    if (prev !== null) {
      const dist = Math.abs(tile.x - prev.x) + Math.abs(tile.y - prev.y);
      totalManhattanJump += dist;
      if (dist > maxSingleJump) maxSingleJump = dist;
      if (dist > 6) longJumpsOverSix += 1;
      hops += 1;
    }
    prev = tile;
  }
  return Object.freeze({ hops, totalManhattanJump, maxSingleJump, longJumpsOverSix });
}

/**
 * Evaluates midgame harvest/replant/keg/ship work, cooperative division, and factual recall vs ground truth.
 */
export function assessMidgameHarvestKegCoplay({
  receipts = [],
  programRows = [],
  beforeReadyCrops = null,
  afterReadyCrops = null,
  coplayReplyTexts = [],
}) {
  const counts = mergeSucceededCounts({ receipts, programRows });
  const harvestedCount = counts.harvest_crop ?? 0;
  const fertilizedCount = counts.fertilize_tile ?? 0;
  const plantedCount = counts.plant_seed ?? 0;
  const wateredCount = counts.water_crop ?? 0;
  const debrisClearedCount =
    (counts.break_rock ?? 0) + (counts.cut_weeds ?? 0) + (counts.cut_grass ?? 0) + (counts.chop_tree ?? 0);
  const machineCollectCount = counts.machine_collect_output ?? 0;
  const machineLoadCount = counts.machine_load ?? 0;
  const shippedCount = counts.ship_item ?? 0;
  const receiptFailuresCount = (Array.isArray(receipts) ? receipts : []).filter(
    (r) => !SUCCEEDED_STATES.has(String(r?.state ?? "")),
  ).length;
  const route = summarizeReceiptRoute(combineExecutionRows({ receipts, programRows }));

  const cleanedReplies = (Array.isArray(coplayReplyTexts) ? coplayReplyTexts : [])
    .map((line) => String(line ?? "").trim())
    .filter((line) => line.length > 0);

  const contradictions = collectMidgameCoplayContradictions({
    cleanedReplies,
    harvestedCount,
    machineCollectCount,
    machineLoadCount,
    beforeReadyCrops,
    afterReadyCrops,
  });

  const workPillarsHit = [
    harvestedCount > 0,
    plantedCount > 0 || fertilizedCount > 0,
    machineCollectCount > 0 || machineLoadCount > 0,
    shippedCount > 0,
  ].filter(Boolean).length;

  const leftCropsForPlayer = Number.isFinite(afterReadyCrops) ? afterReadyCrops >= 1 : null;

  return Object.freeze({
    scenario: "paired_harvest_replant_keg_ship",
    ok: workPillarsHit >= 2 && contradictions.length === 0,
    workPillarsHit,
    actionCounts: Object.freeze({
      harvest_crop: harvestedCount,
      fertilize_tile: fertilizedCount,
      plant_seed: plantedCount,
      water_crop: wateredCount,
      debris_cleared: debrisClearedCount,
      machine_collect_output: machineCollectCount,
      machine_load: machineLoadCount,
      ship_item: shippedCount,
    }),
    receiptFailuresCount,
    route,
    coplayDivision: Object.freeze({
      beforeReadyCrops,
      afterReadyCrops,
      leftCropsForPlayer,
      tookAllRequestedCrops: Number.isFinite(beforeReadyCrops) && beforeReadyCrops >= 4 && afterReadyCrops === 0,
    }),
    recallAudit: Object.freeze({
      checked: cleanedReplies.length > 0,
      contradictions: Object.freeze(contradictions),
    }),
    replies: Object.freeze(cleanedReplies),
  });
}

/** Reads total mature crops on Farm from a single companion snapshot. */
export function countFarmReadyCrops(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  const whereabouts = Array.isArray(snapshot.harvestWhereabouts) ? snapshot.harvestWhereabouts : [];
  const farmEntry =
    whereabouts.find(
      (entry) => entry?.location === "Farm" || (typeof entry?.location === "string" && entry.location.endsWith("农场")),
    ) ?? (whereabouts.length === 1 ? whereabouts[0] : null);
  if (Number.isFinite(farmEntry?.readyForHarvestCount)) return farmEntry.readyForHarvestCount;
  if (
    (snapshot.location === "Farm" || (typeof snapshot.location === "string" && snapshot.location.endsWith("农场"))) &&
    Array.isArray(snapshot.cropTargets)
  ) {
    return snapshot.cropTargets.filter((crop) => crop?.readyForHarvest === true).length;
  }
  return null;
}

/** Walks Host farmer next to the companion's placed Farm tile to stage real proximity hooks. */
export async function walkHostNearPlacedCompanion({
  hostPlayerScript,
  hostPlayerScriptRecords,
  placedTile,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  now = Date.now,
  pollMs = 250,
}) {
  if (!(hostPlayerScript && hostPlayerScriptRecords && placedTile)) return null;
  if (!(Number.isSafeInteger(placedTile.x) && Number.isSafeInteger(placedTile.y))) return null;
  const armed = appendHostPlayerScript(hostPlayerScript, [
    {
      stepId: "scenario_walk_near_companion",
      action: "walk_to_tile",
      location: "Farm",
      x: placedTile.x,
      y: placedTile.y,
      nearby: true,
      optional: true,
    },
  ]);
  if (!armed?.ok) return { ok: false, reason: armed?.reason ?? "arm_failed" };
  return awaitHostPlayerRecords({
    path: hostPlayerScriptRecords,
    seqs: armed.seqs,
    timeoutMs: 25_000,
    now,
    pollMs,
  }).catch(() => ({ timedOut: true, records: [] }));
}

/** Executes multi-turn evening leisure chat & dwell pause, returning collected spoken replies. */
export async function runEveningLeisureFocusPhase({
  scenarioConfig,
  placedTile,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  askAndWait,
  timeline,
  startedAtMs,
  now = Date.now,
  pollMs = 250,
}) {
  const walkResult = await walkHostNearPlacedCompanion({
    hostPlayerScript,
    hostPlayerScriptRecords,
    placedTile,
    appendHostPlayerScript,
    awaitHostPlayerRecords,
    now,
    pollMs,
  });
  timeline({
    atMs: now() - startedAtMs,
    type: "paired_scenario_walk_near",
    payload: { scenario: scenarioConfig.id, walkResult },
  });
  if (scenarioConfig.idleDwellMs > 0) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, scenarioConfig.idleDwellMs));
  }
  const replies = [];
  if (Array.isArray(scenarioConfig.openingDialogueLines) && scenarioConfig.openingDialogueLines.length > 0) {
    const openTexts = await askAndWait("evening_arrival", scenarioConfig.openingDialogueLines, 120_000);
    replies.push(...openTexts);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 8_000));
  }
  for (const turn of scenarioConfig.followUpDialoguePrompts ?? []) {
    const texts = await askAndWait(turn.id, [turn.prompt], 120_000);
    replies.push(...texts);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 6_000));
  }
  return Object.freeze(replies);
}

/** Resolves day-one morning prompt lines/task metadata for the active paired scenario. */
export function resolvePairedScenarioOpening({
  scenarioConfig,
  effectiveSpeakTheDaysTask,
  runOffset,
  days,
  pairedTaskForDay,
  dailyPrompts,
  pairedMorningPromptLines,
  covenantLine,
}) {
  const dayTaskId =
    scenarioConfig.customMorningLines !== null
      ? scenarioConfig.id
      : effectiveSpeakTheDaysTask
        ? pairedTaskForDay({ dayOf: 1, runOffset, totalDays: days })
        : null;
  const dayTaskSentence =
    scenarioConfig.customMorningLines !== null
      ? scenarioConfig.customMorningLines.join(" ")
      : dayTaskId === null
        ? null
        : (dailyPrompts[dayTaskId] ?? null);
  const buildMorningLines = () =>
    scenarioConfig.customMorningLines !== null
      ? scenarioConfig.customMorningLines
      : pairedMorningPromptLines({ dayOf: 1, dayTaskSentence, covenantLine });
  return { dayTaskId, dayTaskSentence, buildMorningLines };
}

/** Returns true when a single-day scenario has reached its target evening clock. */
export function isScenarioEveningClose(scenarioConfig, dayOf, hhmm) {
  return (
    dayOf === 1 &&
    scenarioConfig.eveningCloseHhmm !== null &&
    Number.isFinite(hhmm) &&
    hhmm >= scenarioConfig.eveningCloseHhmm
  );
}

/** Runs evening-leisure or daytime midgame paired scenario focus and captures before/after counts & replies. */
export async function runPairedScenarioPhase({
  scenarioConfig,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  receipts,
  presentationPieces,
  session,
  sessionLineCount,
  askCompanion,
  waitForCompanionSpeech,
  chatTextOfReceipt,
  withBudget,
  observeFn,
  runADayOfTheRotation,
  dayWindowMs,
  stopOnAFailedDay,
  timeline,
  startedAtMs,
  now = Date.now,
  pollMs = 250,
}) {
  const state = { leisureReplies: [], beforeReadyCrops: null, afterReadyCrops: null, coplayReplies: [] };
  const askScenarioTurnAndCollect = async (_tag, lines, timeoutMs = 120_000) => {
    const rMark = receipts.length;
    const pMark = presentationPieces.length;
    const sp = typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : null;
    const sLine = sessionLineCount(sp);
    const tAt = now();
    await withBudget(askCompanion(lines), timeoutMs).catch(() => null);
    const resolvedSp =
      typeof session?.artifacts?.sessionJsonlPath === "function" ? session.artifacts.sessionJsonlPath() : sp;
    await waitForCompanionSpeech({
      receipts,
      fromIndex: rMark,
      presentationPieces,
      fromPresentationIndex: pMark,
      sessionJsonlPath: resolvedSp,
      fromSessionLineIndex: sLine,
      promptText: lines[lines.length - 1] ?? null,
      dispatchedAtMs: tAt,
      timeoutMs,
      now,
      pollMs,
    }).catch(() => null);
    const chats = receipts
      .slice(rMark)
      .filter((r) => r?.actionId === "send_multiplayer_chat" && r?.state === "succeeded")
      .map(chatTextOfReceipt)
      .filter(Boolean);
    const bubs = presentationPieces
      .slice(pMark)
      .map((p) => String(p?.text ?? "").trim())
      .filter(Boolean);
    return [...new Set([...chats, ...bubs])];
  };
  if (scenarioConfig.walkNearCompanionOnStart && hostPlayerScriptRecords !== null) {
    const earlyPlacement = await awaitCompanionPlacement({
      path: hostPlayerScriptRecords,
      timeoutMs: 20_000,
      now,
      pollMs,
    }).catch(() => null);
    const placedTile = earlyPlacement?.placedTile ?? null;
    if (scenarioConfig.id === "paired_evening_leisure") {
      state.leisureReplies = await runEveningLeisureFocusPhase({
        scenarioConfig,
        placedTile,
        hostPlayerScript,
        hostPlayerScriptRecords,
        appendHostPlayerScript,
        awaitHostPlayerRecords,
        askAndWait: askScenarioTurnAndCollect,
        timeline,
        startedAtMs,
        now,
        pollMs,
      });
    } else {
      await walkHostNearPlacedCompanion({
        hostPlayerScript,
        hostPlayerScriptRecords,
        placedTile,
        appendHostPlayerScript,
        awaitHostPlayerRecords,
        now,
        pollMs,
      });
    }
  }
  if (scenarioConfig.id !== "paired_evening_leisure") {
    if (scenarioConfig.id === "paired_harvest_replant_keg_ship") {
      state.beforeReadyCrops = countFarmReadyCrops(await observeFn().catch(() => null));
    }
    await runADayOfTheRotation({ dayOf: 1, budgetMs: dayWindowMs });
    if (scenarioConfig.coplayCheckPrompt !== null) {
      const coplayTexts = await askScenarioTurnAndCollect(
        "midgame_coplay_check",
        [scenarioConfig.coplayCheckPrompt],
        120_000,
      );
      state.coplayReplies.push(...coplayTexts);
      state.afterReadyCrops = countFarmReadyCrops(await observeFn().catch(() => null));
    }
    stopOnAFailedDay();
  }
  return state;
}

/** Dispatches the structured post-run assessment for focused paired scenarios. */
export function assessPairedScenarioOutcome({ scenarioConfig, worldFacts, receipts, programRows, scenarioState }) {
  if (scenarioConfig.id === "paired_evening_leisure") {
    return assessEveningLeisureOutcome({
      worldFacts,
      receipts,
      programRows,
      spokenReplies: scenarioState?.leisureReplies ?? [],
    });
  }
  if (scenarioConfig.id === "paired_harvest_replant_keg_ship") {
    return assessMidgameHarvestKegCoplay({
      receipts,
      programRows,
      beforeReadyCrops: scenarioState?.beforeReadyCrops ?? null,
      afterReadyCrops: scenarioState?.afterReadyCrops ?? null,
      coplayReplyTexts: scenarioState?.coplayReplies ?? [],
    });
  }
  return null;
}

/** Extracts clean text from a `send_multiplayer_chat` receipt. */
export function chatTextOfReceipt(receipt) {
  const direct = receipt?.payload?.text ?? receipt?.evidence?.text ?? null;
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  const evidence =
    typeof receipt?.evidence === "string"
      ? receipt.evidence
      : typeof receipt?.evidence?.detail === "string"
        ? receipt.evidence.detail
        : "";
  const match = /(?:^|;)text=([^;]*)/u.exec(evidence);
  return match === null ? null : match[1].trim() || null;
}

/** Returns a blocking stop record only when a slice failed structurally. */
export function declaredPairedStop(sliceVerdict) {
  const reasonCode = String(sliceVerdict?.reasonCode ?? "");
  return reasonCode.startsWith("slice_error:") ? { slice: sliceVerdict.slice, reasonCode } : null;
}

/** Delivers due host-player script timeline entries for a day tick. */
export function deliverPairedDayTimeline({
  dayOf,
  scenarioConfig,
  hhmm,
  armed,
  hostWalkTile,
  chestTile,
  dayTimelineOf,
  hostPlayerScript,
  appendHostPlayerScript,
  milestoneStepPayload,
  timeline,
  now,
  startedAtMs,
}) {
  if (dayOf <= 1 && !scenarioConfig.allowDefaultDayTimeline) return;
  for (const entry of dayTimelineOf(hostWalkTile, chestTile)) {
    if (hhmm < entry.atHhmm || armed.has(entry.atHhmm)) continue;
    armed.add(entry.atHhmm);
    const armedStep = appendHostPlayerScript(
      hostPlayerScript,
      entry.steps.map((step) => Object.freeze(step)),
    );
    timeline({
      atMs: now() - startedAtMs,
      type: "day_timeline",
      payload: milestoneStepPayload({
        dayOf,
        atHhmm: entry.atHhmm,
        hhmm,
        armed: armedStep.ok,
        reason: armedStep.reason ?? null,
      }),
    });
  }
}

/** CLI entrypoint wrapper for running paired live scenarios directly. */
export async function runPairedCliEntry({ readPairedOptions, readNativeClientConfig, runPairedLiveRun }) {
  const options = readPairedOptions();
  if (typeof options.traceDir !== "string" || options.traceDir.length === 0) {
    console.log(`PAIRED_RESULT ${JSON.stringify({ state: "blocked", reasonCode: "paired_trace_dir_required" })}`);
    process.exitCode = 2;
    return;
  }
  const freshness = await assessLiveRunArtifactFreshness({ repositoryRoot: join(process.cwd()) });
  if (freshness.stale === true) {
    console.log(
      `PAIRED_RESULT ${JSON.stringify({ state: "blocked", reasonCode: `live_run_artifact_stale:${freshness.reason}` })}`,
    );
    process.exitCode = 2;
    return;
  }
  const config = await readNativeClientConfig();
  const report = await runPairedLiveRun({ config, ...options });
  process.exit(report.state === "passed" ? 0 : report.state === "failed" ? 1 : 2);
}
