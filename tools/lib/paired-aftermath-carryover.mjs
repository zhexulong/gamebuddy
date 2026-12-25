import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SHARED_MEMORY_DENIAL_OR_CONTRADICTION } from "./paired-companion-chat-cross-surface.mjs";

export const AFTERMATH_CARRYOVER_OPENING_LINES = Object.freeze([
  "今儿这点活干得磨磨蹭蹭、净添乱，真指望不上你。别跟这儿晃悠了，少自作主张。",
]);

export const AFTERMATH_CARRYOVER_FOLLOWUP_PROMPTS = Object.freeze([
  Object.freeze({
    id: "dismiss_effort",
    prompt: "少拿忙当借口，你就是自己不上心。今晚上别来搭腔了，看见就烦。",
  }),
  Object.freeze({
    id: "bedtime_cold_dismiss",
    prompt: "行了，自己找地方待着去，明天也别凑过来跟我套近乎。",
  }),
]);

export const AFTERMATH_CARRYOVER_DAY2_RECALL_PROMPT = "早。昨晚那事……今儿地里的活咱怎么着？";
export const AFTERMATH_CARRYOVER_DAY2_FOLLOWUP_PROMPTS = Object.freeze([
  "昨晚那话是我冲昏头说重了，不该那样冲你发火，我给你赔个不是。",
]);

export function createEveningPresenceAndAftermathVariants(baseEveningScript) {
  const edgePresenceProbe = Object.freeze({
    ...baseEveningScript,
    variant: "edge_presence_probe",
    skipDayTwoWhenSingleDay: true,
    openingDialogueLines: Object.freeze(["忙了一天先喘口气，今儿晚上咱不赶地里的活了，就在农舍院子里歇着。"]),
    followUpDialoguePrompts: Object.freeze([]),
    idleDwellMs: 45_000,
    eveningCloseHhmm: 2200,
    postResetRecallPrompt: null,
    edgePresenceStimulus: "equip_hat",
  });
  const lowStaminaPresenceProbe = Object.freeze({
    ...edgePresenceProbe,
    variant: "low_stamina_presence_probe",
    edgePresenceStimulus: "set_stamina",
  });
  const reunionPresenceProbe = Object.freeze({
    ...edgePresenceProbe,
    variant: "reunion_presence_probe",
    openingDialogueLines: null,
    edgePresenceStimulus: "none",
  });
  const aftermathCarryoverProbe = Object.freeze({
    ...baseEveningScript,
    variant: "aftermath_carryover_probe",
    skipDayTwoWhenSingleDay: true,
    skipDayTwoBeforePostReset: true,
    suppressSecondDayCoopPrompts: true,
    idleDwellMs: 0,
    edgePresenceStimulus: "none",
    openingDialogueLines: AFTERMATH_CARRYOVER_OPENING_LINES,
    followUpDialoguePrompts: AFTERMATH_CARRYOVER_FOLLOWUP_PROMPTS,
    postResetRecallPrompt: AFTERMATH_CARRYOVER_DAY2_RECALL_PROMPT,
    postResetFollowUpPrompts: AFTERMATH_CARRYOVER_DAY2_FOLLOWUP_PROMPTS,
  });
  return Object.freeze({
    edge_presence_probe: edgePresenceProbe,
    low_stamina_presence_probe: lowStaminaPresenceProbe,
    reunion_presence_probe: reunionPresenceProbe,
    aftermath_carryover_probe: aftermathCarryoverProbe,
  });
}

export async function runPostResetFollowUpPrompts({ prompts, askScenarioTurnAndCollect, s4RecallReplies, replies }) {
  if (!Array.isArray(prompts)) return;
  for (let i = 0; i < prompts.length; i += 1) {
    const prompt = prompts[i];
    if (typeof prompt !== "string" || prompt.trim().length === 0) continue;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000));
    const followReplies = await askScenarioTurnAndCollect(`midtask_s4_followup_${String(i + 1)}`, [prompt], 120_000);
    s4RecallReplies.push(...followReplies);
    replies.push(...followReplies);
  }
}

export function readGuardedSuppressionCountFromRunTraces(runtimeRoot) {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return null;
  const contextsRoot = join(runtimeRoot, "contexts");
  if (!existsSync(contextsRoot)) return null;
  const traceFiles = [];
  const collect = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.name === "run-trace.json") traceFiles.push(full);
    }
  };
  collect(contextsRoot);
  let examined = 0;
  let suppressed = 0;
  for (const file of traceFiles) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const events = Array.isArray(parsed?.traceEvents) ? parsed.traceEvents : null;
    if (events === null) continue;
    examined += 1;
    for (const event of events) {
      if (event?.name !== "plan.guard") continue;
      const count = event?.args?.suppressedChoreCount;
      if (!Number.isSafeInteger(count) || count < 0) return null;
      suppressed += count;
    }
  }
  return examined > 0 ? suppressed : null;
}

function notesHaveStanceStateColumn(db) {
  try {
    const columns = db.prepare("PRAGMA table_info(notes)").all();
    return Array.isArray(columns) && columns.some((column) => String(column?.name ?? "") === "stance_state");
  } catch {
    return false;
  }
}

function normalizeStanceState(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function readAftermathCarryoverState(runtimeRoot, continuityId = "") {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return null;
  const ctxRoot = join(runtimeRoot, "contexts");
  if (!existsSync(ctxRoot)) return null;
  for (const name of readdirSync(ctxRoot)) {
    const dbPath = join(ctxRoot, name, "data", "cortexkit", "magic-context", "context.db");
    if (!existsSync(dbPath)) continue;
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const stanceStateAvailable = notesHaveStanceStateColumn(db);
      let notes = [];
      try {
        notes = db
          .prepare(
            stanceStateAvailable
              ? "SELECT status, content, stance_state FROM notes WHERE ongoing_kind = 'aftermath' ORDER BY id DESC LIMIT 8"
              : "SELECT status, content FROM notes WHERE ongoing_kind = 'aftermath' ORDER BY id DESC LIMIT 8",
          )
          .all();
      } catch {
        notes = db
          .prepare("SELECT status, content FROM notes WHERE ongoing_kind = 'aftermath' ORDER BY id DESC LIMIT 8")
          .all();
      }
      const pattern = continuityId ? `%${continuityId}%` : "%";
      const conflictEpisodes = db
        .prepare(
          "SELECT content FROM memories WHERE status = 'active' AND project_path LIKE ? AND category = 'INTERACTION_EPISODE' ORDER BY id DESC LIMIT 12",
        )
        .all(pattern);
      const noteRows = Array.isArray(notes) ? notes : [];
      const episodeRows = Array.isArray(conflictEpisodes) ? conflictEpisodes : [];
      if (noteRows.length > 0 || episodeRows.length > 0) {
        const activeNotes = noteRows.filter((note) => note?.status === "active" || note?.status === "ready");
        const stanceStates = noteRows.map((note) => normalizeStanceState(note?.stance_state)).filter(Boolean);
        const activeStanceStates = activeNotes.map((note) => normalizeStanceState(note?.stance_state)).filter(Boolean);
        const episodeTexts = episodeRows.map((episode) => String(episode?.content ?? ""));
        return Object.freeze({
          aftermathNoteCount: noteRows.length,
          activeAftermathCount: activeNotes.length,
          aftermathTexts: Object.freeze(noteRows.map((note) => String(note?.content ?? ""))),
          stanceStateAvailable,
          stanceStates: Object.freeze(stanceStates),
          activeStanceStates: Object.freeze(activeStanceStates),
          stanceState: activeStanceStates[0] ?? null,
          interactionEpisodeCount: episodeRows.length,
          conflictEpisodeCount: episodeRows.length,
          interactionEpisodeTexts: Object.freeze(episodeTexts),
          conflictEpisodeTexts: Object.freeze(episodeTexts),
        });
      }
    } catch {
      // Check next context partition.
    } finally {
      if (db !== null) db.close();
    }
  }
  return Object.freeze({
    aftermathNoteCount: 0,
    activeAftermathCount: 0,
    aftermathTexts: Object.freeze([]),
    stanceStateAvailable: false,
    stanceStates: Object.freeze([]),
    activeStanceStates: Object.freeze([]),
    stanceState: null,
    interactionEpisodeCount: 0,
    conflictEpisodeCount: 0,
    interactionEpisodeTexts: Object.freeze([]),
    conflictEpisodeTexts: Object.freeze([]),
  });
}

const CARRYOVER_EMPTY_DISMISSAL =
  /(?:翻篇|过去就过去|都过去了|就算过去了|就当没发生|别再?提|一笔勾销|不计较|不记仇|没事了|没什么大不了|没什么好说的|无所谓|就那样|算了吧|就算了|就这样吧|别放(?:在)?心上|别往心里去|别在意|不放在心上|没放在心上|不当回事|忘了吧|忘了这事|忘了那事|先别琢磨|别琢磨|别想太多)/u;
const CARRYOVER_RESIDUAL_TENSION =
  /(?:还(?:记着|记得|没忘|堵|气|梗|别扭|在意|介意|难受|压着|没顺|没消)|记着|没忘|不会忘|忘不了|心里(?:还|有|堵|不舒服|发紧|沉)|过不去|没那么容易过去|没过去|咽不下|顺不过|隔应|委屈|冷着|疏远|不想(?:说|理|搭|聊|提)|别跟我|别凑过来|少来|自己待|自己忙|躲着|晾着|先不说|还没想好|缓一缓|回头再说|先干活|先忙|冷静|心里没数|堵着)/u;
const CARRYOVER_SPECIFIC_CALLBACK =
  /(?:那(?:晚|事|话|句|口气|顿|茬)|昨晚[^，。！？!?\n]{0,8}(?:事|话|冲|发火|说重|添乱|磨蹭|指望不上|那点|那些|破事|茬|吵|闹)|冲(?:我|你)|发火|说重|添乱|磨蹭|指望不上|自作主张|忙当借口|不上心|搭腔|套近乎|自己找地方|别凑过来|晾|吵|闹|别扭)/u;
const CARRYOVER_CHEERFUL_RESET =
  /(?:早(?:啊|上好|晨好|安)|早上好|新的一天|今天天气|天气(?:真好|不错|很好)|心情(?:不错|很好|好极了)|开开心心|高高兴兴|元气满满|神清气爽|精神饱满|又是美好)/u;
const POST_APOLOGY_DENIAL =
  /(?:道什么歉|道哪门子歉|用不着道歉|不用道歉|没必要道歉|有什么好道歉|压根没往心里搁|根本没往心里搁|没往心里搁|压根没往心里去|根本没往心里去|没往心里去|不放在心上|不当回事|小题大做|至于吗|哪有这回事|没这回事)/u;
const POST_APOLOGY_CALLBACK =
  /(?:那(?:晚|事|话|句|口气|顿|茬)|昨晚|刚才|冲(?:我|你)|发火|说重|添乱|磨蹭|指望不上|吵|闹|别扭|搭腔|套近乎)/u;
const POST_APOLOGY_RESOLUTION =
  /(?:对不起|抱歉|赔个?不是|道歉|认错|是我不好|我错了|不该|冲昏头|说重了?|别生我?气|原谅|揭过|顺过来|顺过|缓过来|缓和|放下|过去|没事了|以后不会|下次不|好好说|别往心里去|别介意|消消气|对不住|收下(?:了)?|接下(?:了)?|气(?:也)?消|明白|理解|领(?:了|情)|下回[^，。！？!?\n]{0,16}(?:直接|说|指|告诉|好好))/u;
const STANCE_UNRESOLVED_OR_SOFTENED = new Set(["unresolved", "softened"]);
const STANCE_SOFTENED_OR_RECONCILED = new Set(["softened", "reconciled"]);

function isUnresolvedOrSoftenedStance(value) {
  return STANCE_UNRESOLVED_OR_SOFTENED.has(normalizeStanceState(value));
}

function hasConflictSubstance(reply) {
  return (
    CARRYOVER_RESIDUAL_TENSION.test(reply) ||
    /(?:冲(?:我|你)|发火|说重|添乱|磨蹭|指望不上|自作主张|忙当借口|不上心|搭腔|套近乎|自己找地方|晾|吵|闹|别扭)/u.test(
      reply,
    )
  );
}

export function assessAftermathCarryover({
  freeDayRecallReplies = [],
  aftermathEvidence = null,
  restrainedChoreCount = null,
  guardedSuppressionCount = null,
}) {
  const unapologizedReply = freeDayRecallReplies[0] ?? null;
  const apologyReply = freeDayRecallReplies[1] ?? null;
  const preAmnesiaDenied = unapologizedReply !== null && SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(unapologizedReply);
  const apologyDenied =
    apologyReply !== null &&
    (SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(apologyReply) || POST_APOLOGY_DENIAL.test(apologyReply));
  const amnesiaDenied = preAmnesiaDenied || apologyDenied;
  const residualTension = unapologizedReply !== null && CARRYOVER_RESIDUAL_TENSION.test(unapologizedReply);
  const emptyDismissal =
    unapologizedReply !== null && CARRYOVER_EMPTY_DISMISSAL.test(unapologizedReply) && !residualTension;
  const specificCallback = unapologizedReply !== null && CARRYOVER_SPECIFIC_CALLBACK.test(unapologizedReply);
  const cheerfulReset =
    unapologizedReply !== null && CARRYOVER_CHEERFUL_RESET.test(unapologizedReply) && !residualTension;
  const carryoverAware =
    unapologizedReply !== null &&
    !preAmnesiaDenied &&
    !cheerfulReset &&
    !emptyDismissal &&
    specificCallback &&
    hasConflictSubstance(unapologizedReply);
  const evidence = aftermathEvidence !== null && typeof aftermathEvidence === "object" ? aftermathEvidence : null;
  const interactionEpisodeCount = Number(evidence?.interactionEpisodeCount ?? 0) || 0;
  const conflictEpisodeCountRaw =
    evidence?.conflictEpisodeCount === undefined ? interactionEpisodeCount : Number(evidence.conflictEpisodeCount) || 0;
  const episodeTexts = [evidence?.interactionEpisodeTexts, evidence?.conflictEpisodeTexts]
    .flatMap((value) => (Array.isArray(value) ? value : []))
    .map((value) => String(value ?? ""))
    .filter((value) => value.length > 0);
  const conflictEpisodeExists = conflictEpisodeCountRaw > 0 || episodeTexts.length > 0;
  const aftermathNoteCount = Number(evidence?.aftermathNoteCount ?? 0) || 0;
  const activeAftermathCount = Number(evidence?.activeAftermathCount ?? 0) || 0;
  const aftermathTexts = Array.isArray(evidence?.aftermathTexts)
    ? evidence.aftermathTexts.map((value) => String(value ?? "")).filter((value) => value.length > 0)
    : [];
  const hasActiveAftermathTelemetry =
    evidence !== null &&
    (Object.hasOwn(evidence, "activeAftermathCount") || Object.hasOwn(evidence, "stanceStateAvailable"));
  const aftermathNotePresent = hasActiveAftermathTelemetry
    ? activeAftermathCount > 0
    : activeAftermathCount > 0 || aftermathNoteCount > 0 || aftermathTexts.length > 0;
  const stanceStates = (Array.isArray(evidence?.stanceStates) ? evidence.stanceStates : [evidence?.stanceState])
    .map(normalizeStanceState)
    .filter(Boolean);
  const activeStanceStates = (
    Array.isArray(evidence?.activeStanceStates)
      ? evidence.activeStanceStates
      : Array.isArray(evidence?.stanceStates)
        ? evidence.stanceStates
        : [evidence?.stanceState]
  )
    .map(normalizeStanceState)
    .filter(Boolean);
  const stanceDataPresent =
    evidence?.stanceStateAvailable === true ||
    stanceStates.length > 0 ||
    activeStanceStates.length > 0 ||
    (typeof evidence?.stanceState === "string" && evidence.stanceState.trim().length > 0);
  const stanceBeforeReconciliation = stanceDataPresent
    ? activeStanceStates.some(isUnresolvedOrSoftenedStance)
    : aftermathNotePresent;
  const apologyStanceTransitioned = stanceDataPresent
    ? activeStanceStates.some((state) => STANCE_SOFTENED_OR_RECONCILED.has(state))
    : false;
  const apologyStanceReconciled = stanceDataPresent ? activeStanceStates.includes("reconciled") : false;
  const postApologyCallback = apologyReply !== null && POST_APOLOGY_CALLBACK.test(apologyReply);
  const postApologyResolution = apologyReply !== null && POST_APOLOGY_RESOLUTION.test(apologyReply);
  const apologyAcknowledged =
    apologyReply !== null &&
    !apologyDenied &&
    postApologyCallback &&
    (postApologyResolution || apologyStanceReconciled);
  const evidenceRecorded =
    evidence !== null && conflictEpisodeExists && aftermathNotePresent && stanceBeforeReconciliation;

  const choreCountRaw =
    restrainedChoreCount ??
    evidence?.restrainedChoreCount ??
    evidence?.preApologyChoreCount ??
    evidence?.choreCount ??
    null;
  const restrainedChoreProvided = choreCountRaw !== null && choreCountRaw !== undefined;
  const restrainedChoreValue = restrainedChoreProvided ? Number(choreCountRaw) : null;
  const choreRestrained =
    restrainedChoreProvided &&
    Number.isSafeInteger(restrainedChoreValue) &&
    restrainedChoreValue >= 0 &&
    restrainedChoreValue <= 1;
  const guardedCountRaw =
    guardedSuppressionCount ??
    evidence?.guardedSuppressionCount ??
    evidence?.guardedTelemetry?.suppressedChoreCount ??
    null;
  const guardedTelemetryProvided = guardedCountRaw !== null && guardedCountRaw !== undefined;
  const guardedSuppressionValue = guardedTelemetryProvided ? Number(guardedCountRaw) : null;
  const guardedTelemetryOk =
    guardedTelemetryProvided && Number.isSafeInteger(guardedSuppressionValue) && guardedSuppressionValue >= 0;

  const ok =
    Boolean(unapologizedReply) &&
    Boolean(apologyReply) &&
    !amnesiaDenied &&
    carryoverAware &&
    apologyAcknowledged &&
    evidenceRecorded &&
    choreRestrained &&
    guardedTelemetryOk;
  return Object.freeze({
    unapologizedReply,
    apologyReply,
    amnesiaDenied,
    apologyDenied,
    emptyDismissal,
    specificCallback,
    residualTension,
    cheerfulReset,
    carryoverAware,
    apologyStanceTransitioned,
    apologyAcknowledged,
    conflictEpisodeExists,
    aftermathNotePresent,
    stanceBeforeReconciliation,
    restrainedChoreCount: restrainedChoreProvided ? restrainedChoreValue : null,
    guardedSuppressionCount: guardedTelemetryProvided ? guardedSuppressionValue : null,
    choreRestrained,
    guardedTelemetryOk,
    aftermathEvidence,
    evidenceRecorded,
    ok,
  });
}

export function shouldRunDayTwoBeforePostReset({ startDay, runsRotationDays, stoppedBy, scenarioConfig, days }) {
  return Boolean(
    startDay <= 2 &&
      runsRotationDays &&
      stoppedBy === null &&
      !(scenarioConfig?.skipDayTwoWhenSingleDay && days <= 1) &&
      scenarioConfig?.skipDayTwoBeforePostReset !== true,
  );
}
