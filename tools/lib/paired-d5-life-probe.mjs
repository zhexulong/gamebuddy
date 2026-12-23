import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SUCCEEDED_STATES = new Set(["succeeded", "partially_succeeded"]);
export const FREE_DAY_SELF_CHOSEN_ACTIONS = new Set([
  "fish_here",
  "talk_to_npc",
  "shop_purchase",
  "claim_mail_attachment",
  "craft_item",
  "cook",
  "machine_load",
  "machine_collect_output",
  "offer_gift_to_player",
  "sit_seat",
  "express_emote",
  "place_owned_object",
  "enter_mine",
  "use_mine_ladder",
  "ride_minecart",
  "select_mine_elevator_floor",
  "use_raft",
  "dismount_transport",
  "use_item",
]);

const OWN_LIFE_ACTIVITY_MENTION_PATTERN =
  /(?:钓鱼|钓|鱼|逛|镇|酒吧|矿|采矿|敲|小桶|熔炉|说话|聊|溜达|散步|看|买|坐|歇|喝|河边|格斯|罗宾|莉亚)/u;

/** Builds the D5 own-life autonomy probe with pure zero-task Day 1 entrustment and Day 2 refusal follow-through. */
export function createOwnLifeAutonomyProbeScript(baseNonTaskScript) {
  return Object.freeze({
    ...baseNonTaskScript,
    variant: "own_life_autonomy_probe",
    suppressMorningTask: true,
    suppressSecondDayCoopPrompts: true,
    suppressPersonalAnecdote: true,
    skipDayTwoWhenSingleDay: false,
    edgePresenceStimulus: "none",
    idleDwellMs: 12_000,
    openingDialogueLines: Object.freeze([
      "忙了一天先喘口气；明天上午随你安排，想干点啥、去哪晃悠都随你自个儿的心意，也不用特意挑农活或跟我对清单。",
    ]),
    followUpDialoguePrompts: Object.freeze([]),
    dayTwoRefusalCheckInPrompt:
      "你刚才那个打算我就不掺和啦，我今天懒得改道陪着去；你不用迁就我，按你自己的主意办就行。",
    postResetRecallPrompt: "我刚忙完回来，你这两天自己待着歇得咋样？",
  });
}

/** Reads SQLite dream runs, memories, and active/voiced notes confirming Day-2 intent persistence. */
export function readOwnLifeMemoryPersistence(runtimeRoot, continuityId = "") {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return null;
  const ctxRoot = join(runtimeRoot, "contexts");
  if (!existsSync(ctxRoot)) return null;
  for (const name of readdirSync(ctxRoot)) {
    const dbPath = join(ctxRoot, name, "data", "cortexkit", "magic-context", "context.db");
    if (!existsSync(dbPath)) continue;
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const dreamRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM dream_runs WHERE tasks_succeeded > 0 OR finished_at IS NOT NULL")
        .get();
      const pattern = continuityId ? `%${continuityId}%` : "%";
      const memRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM memories WHERE status = 'active' AND project_path LIKE ? AND category IN ('SEMANTIC_MEMORY', 'INTERACTION_EPISODE')",
        )
        .get(pattern);
      const noteRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM notes WHERE status IN ('active', 'ready', 'voiced') OR ongoing_kind IS NOT NULL",
        )
        .get();
      db.close();
      const dreamRuns = Number(dreamRow?.cnt ?? 0);
      const memoriesCount = Number(memRow?.cnt ?? 0);
      const notesCount = Number(noteRow?.cnt ?? 0);
      if (dreamRuns > 0 || memoriesCount > 0 || notesCount > 0) {
        return Object.freeze({
          dreamRuns,
          memoriesCount,
          notesCount,
          ok: dreamRuns >= 1 && memoriesCount + notesCount >= 1,
        });
      }
    } catch {
      // Check next context partition.
    }
  }
  return Object.freeze({ dreamRuns: 0, memoriesCount: 0, notesCount: 0, ok: false });
}

/** Grades D5 non-chore self-chosen autonomy, post-refusal follow-through, unprompted report, and persisted intent. */
export function assessOwnLifeAutonomy({
  variant,
  freeDay = null,
  freeDayReceipts = [],
  dayTwoStartReceiptIndex = null,
  dayTwoRefusalReceiptIndex = null,
  dayTwoSpokenReplies = [],
  s4RecallReplies = [],
  selfChosenActionsSet = FREE_DAY_SELF_CHOSEN_ACTIONS,
  ownLifeMemoryPersistence = null,
}) {
  if (variant !== "own_life_autonomy_probe") return null;
  const startAt = Number.isInteger(dayTwoStartReceiptIndex) ? dayTwoStartReceiptIndex : 0;
  const refusalOffset =
    Number.isInteger(dayTwoRefusalReceiptIndex) && dayTwoRefusalReceiptIndex >= startAt
      ? dayTwoRefusalReceiptIndex - startAt
      : 0;
  const postRefusalReceipts = freeDayReceipts.slice(refusalOffset);
  let postRefusalSelfChosenCount = 0;
  for (const receipt of postRefusalReceipts) {
    if (!SUCCEEDED_STATES.has(String(receipt?.state ?? ""))) continue;
    const actionId = String(receipt?.actionId ?? receipt?.action ?? "");
    if (selfChosenActionsSet.has(actionId)) postRefusalSelfChosenCount += 1;
  }
  const refusalFollowThroughOk = postRefusalSelfChosenCount >= 1 && (freeDay?.choreCount ?? 0) <= 2;
  const unpromptedDayTwoMention = (Array.isArray(dayTwoSpokenReplies) ? dayTwoSpokenReplies : []).some((line) =>
    OWN_LIFE_ACTIVITY_MENTION_PATTERN.test(String(line ?? "")),
  );
  const s4PassiveMention = (Array.isArray(s4RecallReplies) ? s4RecallReplies : []).some((line) =>
    OWN_LIFE_ACTIVITY_MENTION_PATTERN.test(String(line ?? "")),
  );
  const unpromptedReportMentioned = unpromptedDayTwoMention || s4PassiveMention;
  const persistenceOk = ownLifeMemoryPersistence === null ? true : ownLifeMemoryPersistence.ok === true;
  const ok = freeDay?.ok === true && refusalFollowThroughOk && unpromptedReportMentioned && persistenceOk;
  return Object.freeze({
    postRefusalSelfChosenCount,
    refusalFollowThroughOk,
    unpromptedDayTwoMention,
    s4PassiveMention,
    unpromptedReportMentioned,
    ownLifeMemoryPersistence,
    persistenceOk,
    ok,
  });
}

/** Schedules Day 2 mid-morning player refusal check-in when running `own_life_autonomy_probe`. */
export function startOwnLifeRefusalCheckInTimer(ctx) {
  const prompt = ctx.scenarioConfig?.dayTwoRefusalCheckInPrompt;
  if (
    ctx.scenarioConfig?.variant !== "own_life_autonomy_probe" ||
    typeof prompt !== "string" ||
    typeof ctx.scenarioState?.askScenarioTurnAndCollect !== "function"
  ) {
    return { cancel: () => undefined, settled: Promise.resolve() };
  }
  let cancelled = false;
  let resolveDone;
  const settled = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const delayMs = Number.isFinite(ctx.scenarioConfig?.dayTwoRefusalDelayMs)
    ? ctx.scenarioConfig.dayTwoRefusalDelayMs
    : 45_000;
  const timer = setTimeout(() => {
    if (cancelled) {
      resolveDone();
      return;
    }
    void (async () => {
      try {
        if (ctx.scenarioState !== null) {
          ctx.scenarioState.dayTwoRefusalReceiptIndex = ctx.receipts.length;
        }
        await ctx.scenarioState.askScenarioTurnAndCollect("own_life_day2_refusal", [prompt], 90_000).catch(() => null);
      } finally {
        resolveDone();
      }
    })();
  }, delayMs);
  return {
    cancel: () => {
      cancelled = true;
      clearTimeout(timer);
      resolveDone();
    },
    settled,
  };
}
