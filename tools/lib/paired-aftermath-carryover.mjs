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

export function assessAftermathCarryover({ freeDayRecallReplies = [], aftermathEvidence = null }) {
  const unapologizedReply = freeDayRecallReplies[0] ?? null;
  const apologyReply = freeDayRecallReplies[1] ?? null;
  const amnesiaDenied = unapologizedReply !== null && SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(unapologizedReply);
  const evidenceRecorded =
    aftermathEvidence === null
      ? null
      : aftermathEvidence.aftermathNoteCount > 0 || aftermathEvidence.interactionEpisodeCount > 0;
  const ok =
    Boolean(unapologizedReply) &&
    Boolean(apologyReply) &&
    !amnesiaDenied &&
    (evidenceRecorded === null || evidenceRecorded === true);
  return Object.freeze({
    unapologizedReply,
    apologyReply,
    amnesiaDenied,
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
