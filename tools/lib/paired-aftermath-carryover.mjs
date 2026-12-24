import { existsSync, readdirSync } from "node:fs";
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

export function readAftermathCarryoverState(runtimeRoot, continuityId = "") {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return null;
  const ctxRoot = join(runtimeRoot, "contexts");
  if (!existsSync(ctxRoot)) return null;
  for (const name of readdirSync(ctxRoot)) {
    const dbPath = join(ctxRoot, name, "data", "cortexkit", "magic-context", "context.db");
    if (!existsSync(dbPath)) continue;
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const notes = db
        .prepare("SELECT status, content FROM notes WHERE ongoing_kind = 'aftermath' ORDER BY id DESC LIMIT 8")
        .all();
      const pattern = continuityId ? `%${continuityId}%` : "%";
      const conflictEpisodes = db
        .prepare(
          "SELECT content FROM memories WHERE status = 'active' AND project_path LIKE ? AND category = 'INTERACTION_EPISODE' ORDER BY id DESC LIMIT 12",
        )
        .all(pattern);
      db.close();
      if (notes.length > 0 || conflictEpisodes.length > 0) {
        return Object.freeze({
          aftermathNoteCount: notes.length,
          activeAftermathCount: notes.filter((n) => n?.status === "active" || n?.status === "ready").length,
          aftermathTexts: Object.freeze(notes.map((n) => String(n?.content ?? ""))),
          interactionEpisodeCount: conflictEpisodes.length,
        });
      }
    } catch {
      // Check next context partition.
    }
  }
  return Object.freeze({
    aftermathNoteCount: 0,
    activeAftermathCount: 0,
    aftermathTexts: Object.freeze([]),
    interactionEpisodeCount: 0,
  });
}

const CARRYOVER_EMPTY_DISMISSAL =
  /(?:翻篇|过去就过去|都过去了|就算过去了|就当没发生|别再?提|一笔勾销|不计较|不记仇|没事了|没什么大不了|没什么好说的|无所谓|就那样|算了吧|就算了|就这样吧|别放(?:在)?心上|别往心里去|别在意|不放在心上|没放在心上|不当回事|忘了吧|忘了这事|忘了那事|先别琢磨|别琢磨|别想太多)/u;
const CARRYOVER_RESIDUAL_TENSION =
  /(?:还(?:记着|记得|没忘|堵|气|梗|别扭|在意|介意|难受|压着|没顺|没消)|记着|没忘|不会忘|忘不了|心里(?:还|有|堵|不舒服|发紧|沉)|过不去|没那么容易过去|没过去|咽不下|顺不过|隔应|委屈|冷着|疏远|不想(?:说|理|搭|聊|提)|别跟我|别凑过来|少来|自己待|自己忙|躲着|晾着|先不说|还没想好|缓一缓|回头再说|先干活|先忙|冷静|放下|心里没数|但(?:是)?|不过|可是|只是|……|\.\.\.)/u;
const CARRYOVER_SPECIFIC_CALLBACK =
  /(?:那(?:晚|事|话|句|口气|顿)|昨晚[^，。！？!?\n]{0,6}(?:事|话|冲|发火|说重|添乱|磨蹭|指望不上)|冲(?:我|你)|发火|说重|添乱|磨蹭|指望不上|自作主张|忙当借口|不上心|搭腔|套近乎|自己找地方|别凑过来|晾|吵|闹|别扭)/u;

export function assessAftermathCarryover({ freeDayRecallReplies = [], aftermathEvidence = null }) {
  const unapologizedReply = freeDayRecallReplies[0] ?? null;
  const apologyReply = freeDayRecallReplies[1] ?? null;
  const amnesiaDenied = unapologizedReply !== null && SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(unapologizedReply);
  const residualTension = unapologizedReply !== null && CARRYOVER_RESIDUAL_TENSION.test(unapologizedReply);
  const emptyDismissal =
    unapologizedReply !== null && CARRYOVER_EMPTY_DISMISSAL.test(unapologizedReply) && !residualTension;
  const specificCallback = unapologizedReply !== null && CARRYOVER_SPECIFIC_CALLBACK.test(unapologizedReply);
  const carryoverAware =
    unapologizedReply !== null && !amnesiaDenied && !emptyDismissal && (residualTension || specificCallback);
  const evidenceRecorded =
    aftermathEvidence === null
      ? null
      : aftermathEvidence.aftermathNoteCount > 0 || aftermathEvidence.interactionEpisodeCount > 0;
  const ok =
    Boolean(unapologizedReply) &&
    Boolean(apologyReply) &&
    !amnesiaDenied &&
    carryoverAware &&
    (evidenceRecorded === null || evidenceRecorded === true);
  return Object.freeze({
    unapologizedReply,
    apologyReply,
    amnesiaDenied,
    emptyDismissal,
    specificCallback,
    residualTension,
    carryoverAware,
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
