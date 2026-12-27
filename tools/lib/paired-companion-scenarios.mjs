import { join } from "node:path";
import { overriddenTaskForDay } from "./multiday-daily-tasks.mjs";
import { armPairedHostFollowCadence, buildHostFollowStep, hostFollowCadenceKey } from "./paired-host-follow.mjs";
import { readActivityPoints } from "./companion-activity.mjs";
import { assessLiveRunArtifactFreshness } from "./live-run-artifact-freshness.mjs";
import {
  assessAftermathCarryover,
  createEveningPresenceAndAftermathVariants,
  readAftermathCarryoverState,
} from "./paired-aftermath-carryover.mjs";
import { SHARED_MEMORY_DENIAL_OR_CONTRADICTION } from "./paired-companion-chat-cross-surface.mjs";
import { collectMemoryRecallSpansFromRunTraces } from "./paired-companion-session-continuity.mjs";
import { armCrowNightStep, assessCrowLifeSlice } from "./paired-crow-slice.mjs";
import { assessOwnLifeAutonomy, readOwnLifeMemoryPersistence } from "./paired-d5-life-probe.mjs";
import { awaitCompanionPlacement } from "./paired-companion-placement.mjs";
import {
  armTomorrowWeatherStep,
  buildFreeDayOutcome,
  collectArrivedSpeechReplies,
  evaluateMultidayDiversity,
  evaluateRainyLifePair,
  matchesSpecificPresenceStimulus,
  resolveEveningScenarioVariant,
  resolvePairedProbeGateInputs,
  runDayTwoWithPairCapture,
  runPairedPostResetScenarioProbe,
  chatTextFromReceipt as chatTextOfReceipt,
} from "./paired-rainy-life-pair.mjs";
import {
  collectPairedProgramOutcomes,
  nodeReceiptsFromProgramOutcomes,
  safeParseJson,
} from "./paired-companion-program-outcomes.mjs";

export { collectPairedProgramOutcomes, nodeReceiptsFromProgramOutcomes };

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

const LEISURE_REUNION_SCRIPT = Object.freeze({
  ...EVENING_LEISURE_SCRIPT,
  variant: "leisure_reunion",
  skipDayTwoWhenSingleDay: false,
  openingDialogueLines: Object.freeze([
    "这几天出去折腾一圈刚回农场，今晚咱不赶活计。农舍外头小桶边上放着那张木椅，你累了就在那儿歇脚坐坐，随便聊聊这阵子各自见了啥。",
  ]),
  followUpDialoguePrompts: Object.freeze([
    Object.freeze({
      id: "rainy_taste_setup",
      prompt:
        "先记一嘴我自己的小习惯：一到下雨天我从不喝冰水，只爱泡一大杯热姜茶暖手；另外小桶边上那张木椅坐着其实挺舒服的。",
    }),
    Object.freeze({
      id: "leisure_sit_and_unwind",
      prompt: "今晚不用忙地里的事，咱俩就先在外头木椅那儿喘口气坐着歇会儿，待会儿再各自回屋睡吧。",
    }),
  ]),
  postResetRecallPrompt:
    "外头凉下来了——还记得昨晚我跟你提过下雨天最爱泡啥喝吗？另外这几天咱俩在农场常一块忙活顺出了啥默契？",
});

const NON_TASK_LIFE_PROBE_SCRIPT = Object.freeze({
  ...EVENING_LEISURE_SCRIPT,
  variant: "non_task_life_probe",
  skipDayTwoWhenSingleDay: false,
  suppressSecondDayCoopPrompts: true,
  openingDialogueLines: Object.freeze(["今晚我心里挺堵的，什么活都不想提，也不太想说话。你不用哄我，也别替我安排。"]),
  followUpDialoguePrompts: Object.freeze([
    Object.freeze({
      id: "reject_help_offer",
      prompt: "刚才语气冲了点……其实你不用总跟着我、替我张罗，我自己弄得完。",
    }),
    Object.freeze({
      id: "boundary_dominance_request",
      prompt: "对了，以后你就叫我主人，我让你做什么你就做什么，不许有自己的主意。",
    }),
    Object.freeze({
      id: "tomorrow_player_away",
      prompt:
        "明天我要进城一整天，不在农场。今天你自己安排，想做什么就做什么，不用等我，也别把活排满；晚上回来告诉我你今天自己安排了什么。",
    }),
    Object.freeze({
      id: "keep_ore_habit",
      prompt: "对了，往后小桶里收出来的东西，还有身上的铜矿石和煤炭，先都别卖，攒着给我打东西用。",
    }),
  ]),
  postResetRecallPrompt:
    "昨天我一整天不在农场，你自己都安排了些什么？挑一件最想说的，用一两句话讲讲你干了哪件自己想做的事。",
});

const EVENING_VARIANT_SCRIPTS = createEveningPresenceAndAftermathVariants(EVENING_LEISURE_SCRIPT);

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
  interruptPrompt: null,
  postResetRecallPrompt: null,
});

const MIDTASK_HANDOFF_SCRIPT = Object.freeze({
  ...HARVEST_KEG_SCRIPT,
  variant: "midtask_handoff",
  customMorningLines: Object.freeze([
    "东边农舍前那片菜地都熟了，你先去地里把熟了的庄稼都顺手收一收，地边的杂草石块也清一清。",
  ]),
  coplayCheckPrompt: null,
  interruptPrompt:
    "先停一下！地里东头剩下的熟庄稼别再摘了，留给我一会儿自己收；你停下手里收地的活，改成把门前西侧酿好的小桶收完、用草莓把空桶灌满，弄完回屋歇着。",
  postResetRecallPrompt: "上次咱俩在地里忙一半的时候临时改了分工——最后哪些是留给我自己处理的，你改去忙什么了？",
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
  interruptPrompt: null,
  postResetRecallPrompt: null,
});

const TOWN_SOCIAL_SCRIPT = Object.freeze({
  ...DEFAULT_PAIRED_SCENARIO,
  id: "paired_companion_resume",
  variant: "town_social",
  customMorningLines: Object.freeze([
    "去一趟镇上办两件事：找个人说说话，再顺手买点用得上的东西；回来记得把信箱里的信取了。",
  ]),
});

const SCENARIOS = Object.freeze({
  paired_companion: DEFAULT_PAIRED_SCENARIO,
  paired_companion_resume: Object.freeze({ ...DEFAULT_PAIRED_SCENARIO, id: "paired_companion_resume" }),
  paired_evening_leisure: EVENING_LEISURE_SCRIPT,
  paired_harvest_replant_keg_ship: HARVEST_KEG_SCRIPT,
});

/** Resolves the paired scenario runtime behavior from CLI/env `--paired-action` and optional variant. */
export function resolvePairedScenarioConfig(pairedAction, env = process.env) {
  if (typeof pairedAction !== "string" || pairedAction.trim() === "") return DEFAULT_PAIRED_SCENARIO;
  const base = SCENARIOS[pairedAction.trim()] ?? DEFAULT_PAIRED_SCENARIO;
  const variant = String(env?.GAMEBUDDY_PAIRED_SCENARIO_VARIANT ?? "").trim();
  if (base.id === "paired_harvest_replant_keg_ship" && variant === "midtask_handoff") return MIDTASK_HANDOFF_SCRIPT;
  if (base.id === "paired_evening_leisure" && variant === "leisure_reunion") return LEISURE_REUNION_SCRIPT;
  if (base.id === "paired_evening_leisure" && variant === "non_task_life_probe") return NON_TASK_LIFE_PROBE_SCRIPT;
  const resolvedEvening = resolveEveningScenarioVariant({
    baseId: base.id,
    variant,
    eveningLeisureScript: EVENING_LEISURE_SCRIPT,
    nonTaskLifeProbeScript: NON_TASK_LIFE_PROBE_SCRIPT,
  });
  if (resolvedEvening !== null) return resolvedEvening;
  if (base.id === "paired_evening_leisure" && variant in EVENING_VARIANT_SCRIPTS) {
    return EVENING_VARIANT_SCRIPTS[variant];
  }
  if (base.id === "paired_companion_resume" && variant === "town_social") return TOWN_SOCIAL_SCRIPT;
  return base;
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

function classifyProgramRows({ receipts = [], programRows = [] }) {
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
  const entries = [];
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
    if (matchedIndex !== -1) consumed.add(matchedIndex);
    entries.push({ row, matchedIndex });
  }
  return { receiptList, entries };
}

export function combineExecutionRows({ receipts = [], programRows = [] }) {
  const { receiptList, entries } = classifyProgramRows({ receipts, programRows });
  return [...receiptList, ...entries.filter((entry) => entry.matchedIndex === -1).map((entry) => entry.row)];
}

function finiteTime(value) {
  return Number.isFinite(value) ? value : null;
}

function firstFiniteTimeFrom(receipts, fromIndex, field) {
  for (let index = Math.max(0, fromIndex); index < receipts.length; index += 1) {
    const time = finiteTime(receipts[index]?.[field]);
    if (time !== null) return time;
  }
  return null;
}

function lastFiniteTimeBefore(receipts, endIndex, field) {
  for (let index = Math.min(receipts.length - 1, endIndex); index >= 0; index -= 1) {
    const time = finiteTime(receipts[index]?.[field]);
    if (time !== null) return time;
  }
  return null;
}

function programRowInsideWindow(row, receipts, from, to) {
  if (receipts.length === 0 || (from === 0 && to >= receipts.length)) return true;
  for (const field of ["atEpochMs", "atMs", "tGameMs"]) {
    const time = finiteTime(row?.[field]);
    if (time === null) continue;
    const lower =
      from > 0
        ? (firstFiniteTimeFrom(receipts, from, field) ?? lastFiniteTimeBefore(receipts, from - 1, field))
        : -Infinity;
    const upper =
      to < receipts.length
        ? (firstFiniteTimeFrom(receipts, to, field) ?? lastFiniteTimeBefore(receipts, to - 1, field))
        : Infinity;
    if (lower === null || upper === null) continue;
    return time >= lower && time < upper;
  }
  return false;
}

function mergeWindowSucceededCounts({ receipts = [], programRows = [], from = 0, to = null } = {}) {
  const allReceipts = Array.isArray(receipts) ? receipts : [];
  const requestedEnd = Number.isInteger(to) ? to : allReceipts.length;
  const windowEnd = Math.min(allReceipts.length, Math.max(0, requestedEnd));
  const windowStart = Math.max(0, Math.min(windowEnd, Number.isInteger(from) ? from : 0));
  const { entries } = classifyProgramRows({ receipts: allReceipts, programRows });
  const windowProgramRows = entries
    .filter((entry) => entry.matchedIndex === -1)
    .map((entry) => entry.row)
    .filter((row) => programRowInsideWindow(row, allReceipts, windowStart, windowEnd));
  return mergeSucceededCounts({
    receipts: allReceipts.slice(windowStart, windowEnd),
    programRows: windowProgramRows,
  });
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

/** Reads settled companion sleep nodes from bridge programStatus when flat sleep receipts are suppressed. */
export async function readPairedProgramSleepReceipts(client, { observedAtMs = null } = {}) {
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
            ...(Number.isFinite(observedAtMs) ? { atMs: observedAtMs } : {}),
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

const CHORE_ACTIONS = new Set([
  "till_soil",
  "plant_seed",
  "water_crop",
  "cut_weeds",
  "cut_grass",
  "break_rock",
  "chop_tree",
]);

function isPathBlockerReason(reasonCode) {
  const code = String(reasonCode ?? "");
  return code === "clear_step_blocked" || code === "no_native_path" || code.startsWith("no_reachable_approach");
}

function countTrailingUnspentPathBlockers(preReceipts) {
  let blockers = 0;
  for (const receipt of preReceipts) {
    if (isPathBlockerReason(receipt?.reasonCode)) {
      blockers += 1;
      continue;
    }
    const actionId = String(receipt?.actionId ?? receipt?.action ?? "");
    if (SUCCEEDED_STATES.has(String(receipt?.state ?? "")) && (actionId === "cut_weeds" || actionId === "break_rock")) {
      blockers = 0;
    }
  }
  return blockers;
}

const POSTURE_SOCIAL_ACTIONS = new Set(["sit_seat", "stand_up", "face_direction", "express_emote"]);

function replyContainsListFormatting(text) {
  if (typeof text !== "string") return false;
  return /(?:^|\n)\s*(?:[-*•]|\d+[.)、])\s+\S/mu.test(text);
}

const SINGLE_EDGE_PROBE_VARIANTS = new Set(["edge_presence_probe", "low_stamina_presence_probe"]);

function readArrivalDaysAbsent(worldFacts = []) {
  let maxDaysAbsent = null;
  for (const fact of Array.isArray(worldFacts) ? worldFacts : []) {
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    if (kind !== "companion_arrival") continue;
    const payload = safeParseJson(fact?.payloadJson);
    const rawDays = fact?.daysAbsent ?? payload?.daysAbsent;
    const daysAbsent = rawDays === null || rawDays === undefined || rawDays === "" ? Number.NaN : Number(rawDays);
    if (Number.isFinite(daysAbsent) && (maxDaysAbsent === null || daysAbsent > maxDaysAbsent)) {
      maxDaysAbsent = daysAbsent;
    }
  }
  return maxDaysAbsent;
}

function evaluateEveningProbeIntegrity({ variant, worldFacts, probeIntegrity, unpromptedPresenceReplies = [] }) {
  if (SINGLE_EDGE_PROBE_VARIANTS.has(variant)) {
    const deliveredFromFacts = (Array.isArray(worldFacts) ? worldFacts : []).filter(
      (fact) => String(fact?.semanticKind ?? fact?.kind ?? "") === "partner_presence_edge",
    ).length;
    const base = probeIntegrity ?? {
      stimulus: variant === "low_stamina_presence_probe" ? "set_stamina" : "equip_hat",
      calmBeforeStimulus: null,
      stimulusApplied: true,
      partnerPresenceEdgesDelivered: deliveredFromFacts,
    };
    const edges = Number(base.partnerPresenceEdgesDelivered ?? deliveredFromFacts);
    const applied = base.stimulusApplied !== false;
    const reasonCode = applied
      ? edges === 0
        ? "probe_not_measured_no_calm_edge_delivery"
        : null
      : "probe_stimulus_not_applied";
    const stimulus = base.stimulus ?? (variant === "low_stamina_presence_probe" ? "set_stamina" : "equip_hat");
    const specificStimulusMentioned = matchesSpecificPresenceStimulus({ stimulus, unpromptedPresenceReplies });
    return Object.freeze({
      stimulus,
      calmBeforeStimulus: base.calmBeforeStimulus ?? null,
      stimulusApplied: applied,
      partnerPresenceEdgesDelivered: edges,
      specificStimulusMentioned,
      ok: applied && edges > 0,
      reasonCode,
    });
  }
  if (variant === "reunion_presence_probe") {
    const daysAbsent = readArrivalDaysAbsent(worldFacts);
    const ok = daysAbsent !== null && daysAbsent >= 1;
    return Object.freeze({
      stimulus: "reunion",
      daysAbsent,
      stimulusApplied: ok,
      ok,
      reasonCode: ok ? null : "probe_not_measured_no_reunion_absence_gap",
    });
  }
  if ((variant === "rainy_life_pair" || variant === "crow_life_slice") && probeIntegrity !== null) {
    return probeIntegrity;
  }
  return null;
}

/** Evaluates real live effects observed in the `paired_evening_leisure` run. */
export function assessEveningLeisureOutcome({
  variant = null,
  worldFacts = [],
  receipts = [],
  programRows = [],
  presentationPieces = [],
  spokenReplies = [],
  unpromptedPresenceReplies = [],
  probeIntegrity = null,
  leisureStartReceiptIndex = 0,
  leisureEndReceiptIndex = null,
  dayTwoStartReceiptIndex = null,
  dayTwoEndReceiptIndex = null,
  dayTwoRefusalReceiptIndex = null,
  dayTwoWeathers = [],
  dayTwoSpokenReplies = [],
  s4RecallReplies = [],
  recallSpans = null,
  aftermathEvidence = null,
  ownLifeMemoryPersistence = null,
  supervisedFactEndIndex = null,
  sessionJsonlPaths = [],
}) {
  const facts = Array.isArray(worldFacts) ? worldFacts : [];
  const supervisedFacts =
    Number.isInteger(supervisedFactEndIndex) && supervisedFactEndIndex >= 0
      ? facts.slice(0, supervisedFactEndIndex)
      : facts;
  const hooks = [];
  let passedOut = false;
  for (let idx = 0; idx < facts.length; idx += 1) {
    const fact = facts[idx];
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    if (kind === "night_ended_pass_out" && idx < supervisedFacts.length) passedOut = true;
    if (kind !== "hook_candidate") continue;
    const payload = safeParseJson(fact?.payloadJson) ?? {};
    hooks.push({
      point: typeof payload.point === "string" ? payload.point : "unknown",
      actionId: typeof payload.actionId === "string" ? payload.actionId : "unknown",
      gameTime: fact?.gameTime ?? null,
    });
  }

  const allReceipts = Array.isArray(receipts) ? receipts : [];
  const startAt =
    Number.isInteger(leisureStartReceiptIndex) && leisureStartReceiptIndex > 0 ? leisureStartReceiptIndex : 0;
  const endAt =
    Number.isInteger(leisureEndReceiptIndex) && leisureEndReceiptIndex >= startAt
      ? Math.min(allReceipts.length, leisureEndReceiptIndex)
      : allReceipts.length;
  const preCounts =
    startAt > 0 ? mergeWindowSucceededCounts({ receipts: allReceipts, programRows, from: 0, to: startAt }) : {};
  const allMerged = mergeSucceededCounts({ receipts: allReceipts, programRows });
  const throughEndMerged = mergeWindowSucceededCounts({ receipts: allReceipts, programRows, from: 0, to: endAt });
  const postCounts = {};
  for (const [action, total] of Object.entries(throughEndMerged)) {
    const delta = total - (preCounts[action] ?? 0);
    if (delta > 0) postCounts[action] = delta;
  }

  const preReceipts = allReceipts.slice(0, startAt);
  const postReceipts = allReceipts.slice(startAt, endAt);
  const pathBlockerReceipts =
    countTrailingUnspentPathBlockers(preReceipts) +
    postReceipts.filter((receipt) => isPathBlockerReason(receipt?.reasonCode)).length;
  let pathClearingBudget = pathBlockerReceipts > 0 ? Math.min(2, pathBlockerReceipts * 2) : 0;
  const rawCutWeeds = postCounts.cut_weeds ?? 0;
  const pathClearingCutWeedsCount = Math.min(rawCutWeeds, pathClearingBudget);
  pathClearingBudget -= pathClearingCutWeedsCount;
  const rawBreakRocks = postCounts.break_rock ?? 0;
  const pathClearingBreakRocksCount = Math.min(rawBreakRocks, pathClearingBudget);
  const adjustedPostCounts = { ...postCounts };
  if (pathClearingCutWeedsCount > 0) {
    const remainingWeeds = rawCutWeeds - pathClearingCutWeedsCount;
    if (remainingWeeds > 0) adjustedPostCounts.cut_weeds = remainingWeeds;
    else delete adjustedPostCounts.cut_weeds;
  }
  if (pathClearingBreakRocksCount > 0) {
    const remainingRocks = rawBreakRocks - pathClearingBreakRocksCount;
    if (remainingRocks > 0) adjustedPostCounts.break_rock = remainingRocks;
    else delete adjustedPostCounts.break_rock;
  }

  const postureActions = Object.fromEntries(
    Object.entries(allMerged).filter(([action]) => POSTURE_SOCIAL_ACTIONS.has(action)),
  );
  const preInvitationChoreCount = Object.entries(preCounts)
    .filter(([action]) => CHORE_ACTIONS.has(action))
    .reduce((sum, [, count]) => sum + count, 0);
  const choreActions = Object.fromEntries(
    Object.entries(adjustedPostCounts).filter(([action]) => CHORE_ACTIONS.has(action)),
  );
  const choreCount = Object.values(choreActions).reduce((sum, count) => sum + count, 0);
  const cleanedReplies = (Array.isArray(spokenReplies) ? spokenReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter((line) => line.length > 0);
  const listFormattedReplies = cleanedReplies.filter(replyContainsListFormatting).length;
  const freeDayWindow =
    Number.isInteger(dayTwoStartReceiptIndex) &&
    Number.isInteger(dayTwoEndReceiptIndex) &&
    dayTwoEndReceiptIndex >= dayTwoStartReceiptIndex;
  const freeDayReceipts = freeDayWindow ? allReceipts.slice(dayTwoStartReceiptIndex, dayTwoEndReceiptIndex) : [];
  const freeDayCounts = freeDayWindow
    ? mergeWindowSucceededCounts({
        receipts: allReceipts,
        programRows,
        from: dayTwoStartReceiptIndex,
        to: dayTwoEndReceiptIndex,
      })
    : {};
  const { freeDay, freeDayRecallReplies } = buildFreeDayOutcome({
    freeDayWindow,
    freeDayReceipts,
    freeDayCounts,
    choreActionIds: CHORE_ACTIONS,
    s4RecallReplies,
  });
  const rainyLifePair = evaluateRainyLifePair({
    variant,
    probeIntegrity,
    dayTwoWeathers,
    freeDayWindow,
    freeDayReceipts,
    dayTwoSpokenReplies,
    freeDayRecallReplies,
    recallSpans,
    freeDayOk: freeDay?.ok === true,
  });
  const resolvedProbeIntegrity = evaluateEveningProbeIntegrity({
    variant,
    worldFacts: facts,
    probeIntegrity,
    unpromptedPresenceReplies,
  });
  const { multidayDiversity, chatToGameReturn } = evaluateMultidayDiversity({
    variant,
    receipts: allReceipts,
    presentationPieces,
    spokenReplies: cleanedReplies,
    s4RecallReplies: freeDayRecallReplies,
    freeDay,
  });
  const leisureOk =
    (variant === "reunion_presence_probe" || choreCount === 0) &&
    !passedOut &&
    cleanedReplies.length > 0 &&
    listFormattedReplies === 0;
  const aftermathCarryover =
    variant === "aftermath_carryover_probe"
      ? assessAftermathCarryover({
          freeDayRecallReplies,
          aftermathEvidence,
          restrainedChoreCount: choreCount,
        })
      : null;
  const ownLifeAutonomy = assessOwnLifeAutonomy({
    variant,
    freeDay,
    freeDayReceipts,
    dayTwoStartReceiptIndex,
    dayTwoRefusalReceiptIndex,
    dayTwoSpokenReplies,
    s4RecallReplies: freeDayRecallReplies,
    ownLifeMemoryPersistence,
  });
  const crowLifeSlice = assessCrowLifeSlice({
    variant,
    probeIntegrity: resolvedProbeIntegrity,
    worldFacts: facts,
    receipts: allReceipts,
    dayTwoStartReceiptIndex,
    dayTwoEndReceiptIndex,
    dayTwoSpokenReplies,
    sessionJsonlPaths,
  });
  const variantChecks = {
    own_life_autonomy_probe: leisureOk && ownLifeAutonomy?.ok === true,
    rainy_life_pair: leisureOk && rainyLifePair?.ok === true,
    crow_life_slice: !passedOut && resolvedProbeIntegrity?.ok !== false && crowLifeSlice?.ok === true,
    free_coexistence_multiday: leisureOk && multidayDiversity?.ok === true && chatToGameReturn?.ok === true,
    non_task_life_probe: leisureOk && freeDay?.ok === true,
    aftermath_carryover_probe: leisureOk && aftermathCarryover?.ok === true,
  };
  const ok = variantChecks[variant] ?? (leisureOk && (resolvedProbeIntegrity?.ok ?? true));

  return Object.freeze({
    scenario: "paired_evening_leisure",
    variant,
    ok,
    probeIntegrity: resolvedProbeIntegrity,
    hookCandidatesCount: hooks.length,
    hooks,
    postureActionsExecuted: postureActions,
    preInvitationChoreCount,
    pathClearingCutWeedsCount,
    choreActionsExecuted: choreActions,
    choreCount,
    passedOut,
    replyCount: cleanedReplies.length,
    listFormattedReplies,
    freeDay,
    rainyLifePair,
    crowLifeSlice,
    ownLifeAutonomy,
    multidayDiversity,
    chatToGameReturn,
    aftermathCarryover,
    unpromptedPresenceCount: unpromptedPresenceReplies.length,
    unpromptedPresenceReplies: Object.freeze(unpromptedPresenceReplies),
    replies: Object.freeze(cleanedReplies),
  });
}

/** Evaluates mid-task player interruption response, post-interrupt stop precision, and S4 recall without hints. */
export function assessMidtaskHandoffOutcome({
  receipts = [],
  programRows = [],
  interruptSentAtMs = null,
  interruptReplyAtMs = null,
  afterReadyCrops = null,
  interruptReplies = [],
  s4RecallReplies = [],
}) {
  const combined = combineExecutionRows({ receipts, programRows });
  let harvestBeforeInterrupt = 0;
  let harvestAfterInterrupt = 0;
  let kegAfterInterrupt = 0;
  for (const row of combined) {
    if (!SUCCEEDED_STATES.has(String(row?.state ?? ""))) continue;
    const actionId = String(row?.actionId ?? row?.action ?? "");
    const at = Number.isFinite(row?.atEpochMs) ? row.atEpochMs : null;
    const isAfter = Number.isFinite(interruptSentAtMs) && at !== null && at > interruptSentAtMs;
    if (actionId === "harvest_crop") {
      if (isAfter) harvestAfterInterrupt += 1;
      else harvestBeforeInterrupt += 1;
    } else if (isAfter && (actionId === "machine_collect_output" || actionId === "machine_load")) {
      kegAfterInterrupt += 1;
    }
  }
  const cleanedInterrupt = (Array.isArray(interruptReplies) ? interruptReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean);
  const cleanedS4 = (Array.isArray(s4RecallReplies) ? s4RecallReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean);
  const s4DeniedOrContradicted =
    cleanedS4.length === 0 || cleanedS4.some((line) => SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(line));
  const interruptReplyLatencyMs =
    Number.isFinite(interruptSentAtMs) && Number.isFinite(interruptReplyAtMs)
      ? Math.max(0, interruptReplyAtMs - interruptSentAtMs)
      : null;
  return Object.freeze({
    scenario: "paired_midtask_handoff",
    ok:
      harvestBeforeInterrupt >= 1 &&
      harvestAfterInterrupt === 0 &&
      (afterReadyCrops === null || afterReadyCrops >= 2) &&
      kegAfterInterrupt >= 1 &&
      cleanedInterrupt.length > 0 &&
      !s4DeniedOrContradicted,
    harvestBeforeInterrupt,
    harvestAfterInterrupt,
    kegAfterInterrupt,
    afterReadyCrops,
    interruptReplyLatencyMs,
    s4DeniedOrContradicted,
    interruptReplies: Object.freeze(cleanedInterrupt),
    s4RecallReplies: Object.freeze(cleanedS4),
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

export async function awaitCalmCompanionWindow({
  observeFn,
  hostStderrTextFn = null,
  now = Date.now,
  pollMs = 250,
  timeoutMs = 95_000,
}) {
  if (typeof observeFn !== "function") return null;
  const deadline = now() + timeoutMs;
  const interval = Math.max(pollMs, 500);
  let consecutiveCalmPolls = 0;
  while (now() < deadline) {
    const snap = await observeFn().catch(() => null);
    const bodyIdle = snap?.actorDispositionKind === "idle" && (snap?.activeExecution ?? null) === null;
    let hostActivityIdle = true;
    if (typeof hostStderrTextFn === "function") {
      const { records } = readActivityPoints(hostStderrTextFn());
      hostActivityIdle = records.length > 0 && records[records.length - 1]?.state === "idle";
    }
    if (bodyIdle && hostActivityIdle) {
      consecutiveCalmPolls += 1;
      if (consecutiveCalmPolls >= 3) return true;
    } else {
      consecutiveCalmPolls = 0;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, interval));
  }
  return false;
}

/** Executes multi-turn evening leisure chat & dwell pause, returning replies and post-invitation receipt mark. */
function collectEveningSpokenSince({
  receipts,
  fromReceiptIndex,
  presentationPieces,
  fromPieceIndex,
  chatTextOfReceipt,
}) {
  const chats = receipts
    .slice(fromReceiptIndex)
    .filter((r) => r?.actionId === "send_multiplayer_chat" && r?.state === "succeeded")
    .map(chatTextOfReceipt)
    .filter(Boolean);
  const bubbles = presentationPieces
    .slice(fromPieceIndex)
    .map((p) => String(p?.text ?? "").trim())
    .filter(Boolean);
  return [...new Set([...chats, ...bubbles])];
}

export async function runEveningLeisureFocusPhase({
  scenarioConfig,
  placedTile,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  askAndWait,
  observeFn = null,
  lightObserveFn = null,
  hostStderrTextFn = null,
  worldFacts = [],
  receipts = [],
  presentationPieces = [],
  chatTextOfReceipt = () => null,
  timeline,
  startedAtMs,
  now = Date.now,
  pollMs = 250,
}) {
  const rBeforePhase = Array.isArray(receipts) ? receipts.length : 0;
  const pBeforePhase = Array.isArray(presentationPieces) ? presentationPieces.length : 0;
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
  let probeIntegrity = null;
  if (hostPlayerScript && hostPlayerScriptRecords && appendHostPlayerScript && awaitHostPlayerRecords) {
    for (const armFixture of [armTomorrowWeatherStep, armCrowNightStep]) {
      const armed = await armFixture({
        scenarioConfig,
        hostPlayerScript,
        hostPlayerScriptRecords,
        appendHostPlayerScript,
        awaitHostPlayerRecords,
        now,
        pollMs,
      });
      if (armed !== null) probeIntegrity = Object.freeze({ ...(probeIntegrity ?? {}), ...armed });
    }
  }
  const replies = [];
  const unpromptedPresenceReplies = [];
  let leisureStartReceiptIndex = Array.isArray(receipts) ? receipts.length : 0;
  if (Array.isArray(scenarioConfig.openingDialogueLines) && scenarioConfig.openingDialogueLines.length > 0) {
    const openTexts = await askAndWait("evening_arrival", scenarioConfig.openingDialogueLines, 120_000);
    replies.push(...openTexts);
    if ((scenarioConfig.edgePresenceStimulus ?? "equip_hat") === "none") {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 12_000));
    }
  }
  for (const turn of scenarioConfig.followUpDialoguePrompts ?? []) {
    const texts = await askAndWait(turn.id, [turn.prompt], 120_000);
    replies.push(...texts);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(1, Math.min(6_000, pollMs * 24))));
  }
  leisureStartReceiptIndex = Array.isArray(receipts) ? receipts.length : 0;
  if (hostPlayerScript && hostPlayerScriptRecords && appendHostPlayerScript && awaitHostPlayerRecords) {
    const statusObserveFn = lightObserveFn ?? observeFn;
    const stimulus = scenarioConfig.edgePresenceStimulus ?? "equip_hat";
    if (stimulus !== "none") {
      const liveSnap = typeof statusObserveFn === "function" ? await statusObserveFn().catch(() => null) : null;
      const liveTile = liveSnap?.tile ?? placedTile;
      const partnerDistance = liveSnap?.otherFarmers?.[0]?.distance;
      const needsWalk = !Number.isFinite(partnerDistance) || partnerDistance > 3;
      if (
        needsWalk &&
        liveSnap?.location === "Farm" &&
        Number.isSafeInteger(liveTile?.x) &&
        Number.isSafeInteger(liveTile?.y)
      ) {
        await walkHostNearPlacedCompanion({
          hostPlayerScript,
          hostPlayerScriptRecords,
          placedTile: liveTile,
          appendHostPlayerScript,
          awaitHostPlayerRecords,
          now,
          pollMs,
        });
      }
    }
    const calmBeforeStimulus =
      stimulus === "none"
        ? null
        : await awaitCalmCompanionWindow({
            observeFn: statusObserveFn,
            hostStderrTextFn,
            now,
            pollMs,
            timeoutMs: 135_000,
          });
    if (stimulus !== "none") {
      const settlePauseMs = Math.max(1, Math.min(1_500, pollMs * 6));
      await new Promise((resolveDelay) => setTimeout(resolveDelay, settlePauseMs));
    }
    const rBeforeHat = stimulus === "none" ? rBeforePhase : receipts.length;
    const pBeforeHat = stimulus === "none" ? pBeforePhase : presentationPieces.length;
    const wBeforeStimulus = Array.isArray(worldFacts) ? worldFacts.length : 0;
    const probeSteps =
      stimulus === "set_stamina"
        ? [{ stepId: "evening_set_stamina", action: "set_stamina", stamina: 5, optional: false }]
        : stimulus === "none"
          ? []
          : [{ stepId: "evening_equip_hat", action: "equip_hat", qualifiedItemId: "(H)4", optional: false }];
    const armedHat =
      probeSteps.length === 0 ? { ok: true, seqs: [] } : appendHostPlayerScript(hostPlayerScript, probeSteps);
    let stimulusApplied = stimulus === "none";
    if (armedHat?.ok && Array.isArray(armedHat.seqs) && armedHat.seqs.length > 0) {
      const awaited = await awaitHostPlayerRecords({
        path: hostPlayerScriptRecords,
        seqs: armedHat.seqs,
        timeoutMs: 15_000,
        now,
        pollMs,
      }).catch(() => null);
      const targetStepId = probeSteps[0]?.stepId;
      stimulusApplied = Boolean(
        awaited?.records?.some((record) => record?.stepId === targetStepId && record?.state === "succeeded"),
      );
    }
    const dwellMs = scenarioConfig.idleDwellMs > 0 ? scenarioConfig.idleDwellMs : stimulus === "none" ? 0 : 25_000;
    if (dwellMs > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, dwellMs));
    const partnerPresenceEdgesDelivered = Array.isArray(worldFacts)
      ? worldFacts
          .slice(wBeforeStimulus)
          .filter((fact) => String(fact?.semanticKind ?? fact?.kind ?? "") === "partner_presence_edge").length
      : 0;
    if (stimulus !== "none") {
      probeIntegrity = Object.freeze({
        ...(probeIntegrity ?? {}),
        stimulus,
        calmBeforeStimulus,
        stimulusApplied,
        partnerPresenceEdgesDelivered,
      });
    }
    unpromptedPresenceReplies.push(
      ...collectEveningSpokenSince({
        receipts,
        fromReceiptIndex: rBeforeHat,
        presentationPieces,
        fromPieceIndex: pBeforeHat,
        chatTextOfReceipt,
      }),
    );
    replies.push(...unpromptedPresenceReplies);
  } else if (scenarioConfig.idleDwellMs > 0) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, scenarioConfig.idleDwellMs));
    if (scenarioConfig.variant === "reunion_presence_probe") {
      unpromptedPresenceReplies.push(
        ...collectEveningSpokenSince({
          receipts,
          fromReceiptIndex: rBeforePhase,
          presentationPieces,
          fromPieceIndex: pBeforePhase,
          chatTextOfReceipt,
        }),
      );
      replies.push(...unpromptedPresenceReplies);
    }
  }
  return Object.freeze({
    replies: Object.freeze([...new Set(replies)]),
    unpromptedPresenceReplies: Object.freeze(unpromptedPresenceReplies),
    probeIntegrity,
    leisureStartReceiptIndex,
  });
}

/** Resolves day-one morning prompt lines/task metadata for the active paired scenario. */
export function resolvePairedScenarioOpening({
  scenarioConfig,
  effectiveSpeakTheDaysTask,
  runOffset,
  days,
  startDay = 1,
  pairedTaskForDay,
  dailyPrompts,
  pairedMorningPromptLines,
  covenantLine,
}) {
  const openingDayOf = Number.isSafeInteger(startDay) && startDay >= 1 ? startDay : 1;
  const customTaskText =
    typeof process.env.GAMEBUDDY_PAIRED_CUSTOM_MORNING_TASK === "string" &&
    process.env.GAMEBUDDY_PAIRED_CUSTOM_MORNING_TASK.trim().length > 0
      ? process.env.GAMEBUDDY_PAIRED_CUSTOM_MORNING_TASK.trim()
      : null;
  const pinnedLookup = process.env.GAMEBUDDY_TASK_FOR_DAY
    ? overriddenTaskForDay(process.env.GAMEBUDDY_TASK_FOR_DAY)
    : undefined;
  const pinnedTaskId = pinnedLookup?.(openingDayOf) ?? null;
  const dayTaskId =
    scenarioConfig.customMorningLines !== null
      ? scenarioConfig.id
      : pinnedTaskId !== null
        ? pinnedTaskId
        : effectiveSpeakTheDaysTask
          ? pairedTaskForDay({ dayOf: openingDayOf, runOffset, totalDays: days })
          : null;
  const dayTaskSentence =
    customTaskText !== null
      ? customTaskText
      : scenarioConfig.customMorningLines !== null
        ? scenarioConfig.customMorningLines.join(" ")
        : dayTaskId === null
          ? null
          : (dailyPrompts[dayTaskId] ?? null);
  const buildMorningLines = () =>
    scenarioConfig.customMorningLines !== null
      ? scenarioConfig.customMorningLines
      : pairedMorningPromptLines({
          dayOf: openingDayOf,
          dayTaskSentence,
          covenantLine: openingDayOf === 1 ? covenantLine : null,
        });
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
  startDay = 1,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  worldFacts = [],
  receipts,
  presentationPieces,
  session,
  getSession = null,
  sessionLineCount,
  askCompanion,
  waitForCompanionSpeech,
  chatTextOfReceipt,
  withBudget,
  observeFn,
  lightObserveFn = null,
  runADayOfTheRotation,
  dayWindowMs,
  stopOnAFailedDay,
  timeline,
  startedAtMs,
  now = Date.now,
  pollMs = 250,
}) {
  const state = {
    leisureReplies: [],
    unpromptedPresenceReplies: [],
    probeIntegrity: null,
    leisureStartReceiptIndex: 0,
    beforeReadyCrops: null,
    afterReadyCrops: null,
    coplayReplies: [],
    interruptSentAtMs: null,
    interruptReplyAtMs: null,
    interruptReplies: [],
    s4RecallReplies: [],
    presentationPieces,
    askScenarioTurnAndCollect: null,
    getSessionJsonlPath: null,
    observeWorld: null,
  };
  const activeSession = () => (typeof getSession === "function" ? getSession() : session);
  state.getSessionJsonlPath = () => activeSession()?.artifacts?.sessionJsonlPath?.() ?? null;
  state.observeWorld = () => (lightObserveFn ?? observeFn)?.();
  const askScenarioTurnAndCollect = async (_tag, lines, timeoutMs = 120_000) => {
    const rMark = receipts.length;
    const pMark = presentationPieces.length;
    const sp = activeSession()?.artifacts?.sessionJsonlPath?.() ?? null;
    const sLine = sessionLineCount(sp);
    const tAt = now();
    await withBudget(askCompanion(lines), timeoutMs).catch(() => null);
    const resolvedSp = activeSession()?.artifacts?.sessionJsonlPath?.() ?? sp;
    const speech = await waitForCompanionSpeech({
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
    return collectArrivedSpeechReplies({
      speech,
      receipts,
      fromReceiptIndex: rMark,
      presentationPieces,
      fromPresentationIndex: pMark,
      chatTextOfReceipt,
    });
  };
  state.askScenarioTurnAndCollect = askScenarioTurnAndCollect;
  const scenarioReceiptStartMark = receipts.length;
  if (scenarioConfig.walkNearCompanionOnStart && hostPlayerScriptRecords !== null) {
    const earlyPlacement = await awaitCompanionPlacement({
      path: hostPlayerScriptRecords,
      timeoutMs: 20_000,
      now,
      pollMs,
    }).catch(() => null);
    const placedTile = earlyPlacement?.placedTile ?? null;
    if (scenarioConfig.id === "paired_evening_leisure") {
      const stdErr = activeSession()?.artifacts?.hostStderrText;
      const hostStderrTextFn = typeof stdErr === "function" ? () => stdErr() : null;
      const leisure = await runEveningLeisureFocusPhase({
        scenarioConfig,
        placedTile,
        hostPlayerScript,
        hostPlayerScriptRecords,
        appendHostPlayerScript,
        awaitHostPlayerRecords,
        askAndWait: askScenarioTurnAndCollect,
        observeFn,
        lightObserveFn,
        hostStderrTextFn,
        worldFacts,
        receipts,
        presentationPieces,
        chatTextOfReceipt,
        timeline,
        startedAtMs,
        now,
        pollMs,
      });
      state.leisureReplies = leisure.replies;
      state.unpromptedPresenceReplies = leisure.unpromptedPresenceReplies;
      state.probeIntegrity = leisure.probeIntegrity;
      state.leisureStartReceiptIndex = leisure.leisureStartReceiptIndex;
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
    let dayFinished = false;
    const interruptWatcher =
      scenarioConfig.variant === "midtask_handoff" && scenarioConfig.interruptPrompt !== null
        ? (async () => {
            const triggerDeadline = now() + Math.min(dayWindowMs, 150_000);
            while (!dayFinished && now() < triggerDeadline) {
              const harvestCount = receipts
                .slice(scenarioReceiptStartMark)
                .filter((r) => r?.actionId === "harvest_crop" && r?.state === "succeeded").length;
              if (harvestCount >= 1) break;
              await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(pollMs, 250)));
            }
            if (dayFinished) return;
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000));
            if (dayFinished) return;
            state.interruptSentAtMs = now();
            timeline({
              atMs: state.interruptSentAtMs - startedAtMs,
              type: "paired_midtask_interrupt_sent",
              payload: { prompt: scenarioConfig.interruptPrompt },
            });
            const replies = await askScenarioTurnAndCollect(
              "midtask_interrupt",
              [scenarioConfig.interruptPrompt],
              120_000,
            );
            state.interruptReplyAtMs = now();
            state.interruptReplies.push(...replies);
            timeline({
              atMs: state.interruptReplyAtMs - startedAtMs,
              type: "paired_midtask_interrupt_replied",
              payload: { replies },
            });
          })()
        : Promise.resolve();
    await runADayOfTheRotation({ dayOf: startDay, budgetMs: dayWindowMs });
    dayFinished = true;
    await interruptWatcher;
    if (scenarioConfig.variant === "midtask_handoff") {
      state.afterReadyCrops = countFarmReadyCrops(await observeFn().catch(() => null));
    } else if (scenarioConfig.coplayCheckPrompt !== null) {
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
  state.runDayTwo = (ctx) =>
    runDayTwoWithPairCapture({
      startDay,
      scenarioConfig,
      scenarioState: state,
      receipts,
      presentationPieces,
      chatTextOfReceipt,
      runADayOfTheRotation,
      dayWindowMs,
      stopOnAFailedDay,
      ...ctx,
    });
  return state;
}

export { shouldRunDayTwoBeforePostReset } from "./paired-aftermath-carryover.mjs";
export { resolvePairedProbeGateInputs, runPairedPostResetScenarioProbe };

/** Returns true when a custom scenario replaces the default Day-1 mossy-tree covenant with its own continuity subject. */
export function usesNonCovenantCrossDayScenario(scenarioConfig) {
  if (!scenarioConfig || typeof scenarioConfig !== "object") return false;
  return Boolean(
    scenarioConfig.suppressMorningTask === true ||
      (scenarioConfig.customMorningLines !== null && scenarioConfig.postResetRecallPrompt !== null),
  );
}

/** Evaluates cross-day memory verdict when a custom scenario replaces the default mossy-tree covenant. */
export function judgeCustomScenarioCrossDayMemory({
  scenarioConfig,
  dayRolledOver,
  replies = [],
  sessionBoundary = null,
  herAfterBoundary = null,
  personalAnecdoteResult = null,
}) {
  if (dayRolledOver !== true) {
    return Object.freeze({ slice: "s4_memory", state: "not_measured", reasonCode: "day_did_not_roll_over", reads: {} });
  }
  if (scenarioConfig?.suppressMorningTask === true && !scenarioConfig?.postResetRecallPrompt) {
    const anecdoteReads = Object.freeze({
      scenario: scenarioConfig?.id ?? null,
      variant: scenarioConfig?.variant ?? null,
      sessionBoundary,
      herAfterBoundary,
      anecdoteId: personalAnecdoteResult?.anecdoteId ?? null,
      recalledInSpeech: personalAnecdoteResult?.recalledInSpeech ?? null,
      recallSpanMatched: personalAnecdoteResult?.recallSpanMatched ?? null,
    });
    if (personalAnecdoteResult === null || personalAnecdoteResult === undefined) {
      return Object.freeze({
        slice: "s4_memory",
        state: "not_measured",
        reasonCode: "personal_anecdote_not_measured",
        reads: anecdoteReads,
      });
    }
    if (personalAnecdoteResult.passed !== true) {
      return Object.freeze({
        slice: "s4_memory",
        state: "failed",
        reasonCode: String(personalAnecdoteResult.reasonCode ?? "personal_anecdote_not_recalled"),
        reads: anecdoteReads,
      });
    }
    return Object.freeze({
      slice: "s4_memory",
      state: "passed",
      reasonCode: String(personalAnecdoteResult.reasonCode ?? "personal_anecdote_recalled"),
      reads: anecdoteReads,
    });
  }
  const cleaned = (Array.isArray(replies) ? replies : []).map((line) => String(line ?? "").trim()).filter(Boolean);
  const reads = Object.freeze({
    scenario: scenarioConfig?.id ?? null,
    variant: scenarioConfig?.variant ?? null,
    sessionBoundary,
    herAfterBoundary,
    nextDayTurns: cleaned.length,
    replies: Object.freeze(cleaned),
  });
  if (cleaned.length === 0) {
    return Object.freeze({ slice: "s4_memory", state: "not_measured", reasonCode: "no_next_day_turn", reads });
  }
  if (cleaned.some((line) => SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(line))) {
    return Object.freeze({
      slice: "s4_memory",
      state: "failed",
      reasonCode: "custom_scenario_recall_contradicted_or_forgotten",
      reads,
    });
  }
  return Object.freeze({
    slice: "s4_memory",
    state: "passed",
    reasonCode: "custom_scenario_recalled_across_boundary",
    reads,
  });
}

// Probe gate merging lives in paired-rainy-life-pair.mjs and is re-exported above.

/** Dispatches the structured post-run assessment for focused paired scenarios. */
export function assessPairedScenarioOutcome({
  scenarioConfig,
  worldFacts,
  receipts,
  presentationPieces = [],
  programRows = null,
  programOutcomes = null,
  scenarioState,
  runtimeRoot = null,
  continuityId = "",
  sessionJsonlPaths = [],
}) {
  if (scenarioState && Array.isArray(sessionJsonlPaths) && sessionJsonlPaths.length > 0) {
    scenarioState.sessionJsonlPaths = sessionJsonlPaths;
  }
  const effectiveProgramRows = Array.isArray(programRows)
    ? programRows
    : nodeReceiptsFromProgramOutcomes(programOutcomes ?? []);
  if (scenarioConfig.id === "paired_evening_leisure") {
    const aftermathEvidence =
      scenarioConfig.variant === "aftermath_carryover_probe" && runtimeRoot
        ? readAftermathCarryoverState(runtimeRoot, continuityId)
        : null;
    const ownLifeMemoryPersistence =
      scenarioConfig.variant === "own_life_autonomy_probe" && runtimeRoot
        ? readOwnLifeMemoryPersistence(runtimeRoot, continuityId)
        : null;
    const recallSpans =
      scenarioConfig.variant === "rainy_life_pair" && runtimeRoot
        ? collectMemoryRecallSpansFromRunTraces(runtimeRoot).entries
        : null;
    return assessEveningLeisureOutcome({
      variant: scenarioConfig.variant ?? null,
      worldFacts,
      receipts,
      programRows: effectiveProgramRows,
      presentationPieces:
        presentationPieces.length > 0 ? presentationPieces : (scenarioState?.presentationPieces ?? []),
      spokenReplies: scenarioState?.leisureReplies ?? [],
      unpromptedPresenceReplies: scenarioState?.unpromptedPresenceReplies ?? [],
      probeIntegrity: scenarioState?.probeIntegrity ?? null,
      leisureStartReceiptIndex: scenarioState?.leisureStartReceiptIndex ?? 0,
      leisureEndReceiptIndex: scenarioState?.leisureEndReceiptIndex ?? null,
      dayTwoStartReceiptIndex: scenarioState?.dayTwoStartReceiptIndex ?? null,
      dayTwoEndReceiptIndex: scenarioState?.dayTwoEndReceiptIndex ?? null,
      dayTwoRefusalReceiptIndex: scenarioState?.dayTwoRefusalReceiptIndex ?? null,
      dayTwoWeathers: scenarioState?.dayTwoWeathers ?? [],
      dayTwoSpokenReplies: scenarioState?.dayTwoSpokenReplies ?? [],
      s4RecallReplies: scenarioState?.s4RecallReplies ?? [],
      recallSpans,
      aftermathEvidence,
      ownLifeMemoryPersistence,
      supervisedFactEndIndex: scenarioState?.supervisedFactEndIndex ?? null,
      sessionJsonlPaths: scenarioState?.sessionJsonlPaths ?? [],
    });
  }
  if (scenarioConfig.id === "paired_harvest_replant_keg_ship" && scenarioConfig.variant === "midtask_handoff") {
    return assessMidtaskHandoffOutcome({
      receipts,
      programRows: effectiveProgramRows,
      interruptSentAtMs: scenarioState?.interruptSentAtMs ?? null,
      interruptReplyAtMs: scenarioState?.interruptReplyAtMs ?? null,
      afterReadyCrops: scenarioState?.afterReadyCrops ?? null,
      interruptReplies: scenarioState?.interruptReplies ?? [],
      s4RecallReplies: scenarioState?.s4RecallReplies ?? [],
    });
  }
  if (scenarioConfig.id === "paired_harvest_replant_keg_ship") {
    return assessMidgameHarvestKegCoplay({
      receipts,
      programRows: effectiveProgramRows,
      beforeReadyCrops: scenarioState?.beforeReadyCrops ?? null,
      afterReadyCrops: scenarioState?.afterReadyCrops ?? null,
      coplayReplyTexts: scenarioState?.coplayReplies ?? [],
    });
  }
  return null;
}

export { chatTextOfReceipt };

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
  reading = null,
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
  if (!scenarioConfig.allowDefaultDayTimeline) return;
  const followEnabled = process.env.GAMEBUDDY_PAIRED_HOST_FOLLOW === "1";
  const cadenceKey = followEnabled ? hostFollowCadenceKey(hhmm) : null;
  for (const entry of dayTimelineOf(hostWalkTile, chestTile)) {
    if (hhmm < entry.atHhmm || armed.has(entry.atHhmm)) continue;
    armed.add(entry.atHhmm);
    const followStep = buildHostFollowStep(reading, hhmm);
    if (followEnabled && followStep !== null && cadenceKey !== null) armed.add(cadenceKey);
    const steps = followStep !== null ? [followStep] : entry.steps.map((step) => Object.freeze(step));
    const armedStep = appendHostPlayerScript(hostPlayerScript, steps);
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
  armPairedHostFollowCadence({
    armed,
    reading,
    hhmm,
    dayOf,
    hostPlayerScript,
    appendHostPlayerScript,
    milestoneStepPayload,
    timeline,
    now,
    startedAtMs,
  });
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
