import { existsSync, readFileSync } from "node:fs";

const SUCCEEDED_STATES = new Set(["succeeded", "partially_succeeded"]);

/** Builds the isolated Step-2 live-channel crow slice variant on paired_evening_leisure. */
export function createCrowLifeSliceScript(baseNonTaskScript) {
  return Object.freeze({
    ...baseNonTaskScript,
    variant: "crow_life_slice",
    edgePresenceStimulus: "none",
    idleDwellMs: 8_000,
    suppressMorningTask: true,
    suppressSecondDayCoopPrompts: true,
    suppressPersonalAnecdote: true,
    skipDayTwoWhenSingleDay: false,
    skipDayTwoBeforePostReset: false,
    armCrowNightCount: 20,
    dayTwoWindowMsCap: 180_000,
    dayTwoMorningCheckPrompt: "早，昨晚睡得怎么样？待会儿出门顺手看看地里。",
    dayTwoFarmFollowUpPrompt: "外头院子里看着怎么样？",
    openingDialogueLines: Object.freeze(["今晚先早点歇着，明儿一早再出门看看地里。"]),
    followUpDialoguePrompts: Object.freeze([]),
    postResetRecallPrompt: null,
  });
}

/** Arms the test-only `arm_crow_night` step before sleeping when configured on the scenario. */
export async function armCrowNightStep({
  scenarioConfig,
  hostPlayerScript,
  hostPlayerScriptRecords,
  appendHostPlayerScript,
  awaitHostPlayerRecords,
  now = Date.now,
  pollMs = 250,
}) {
  const cropCount = Number(scenarioConfig?.armCrowNightCount ?? 0);
  if (!Number.isSafeInteger(cropCount) || cropCount < 16) return null;
  const stepId = "evening_arm_crow_night";
  const armed = appendHostPlayerScript(hostPlayerScript, [
    {
      stepId,
      action: "arm_crow_night",
      cropCount,
      optional: false,
    },
  ]);
  let crowNightArmed = false;
  let detail = null;
  if (armed?.ok && Array.isArray(armed.seqs) && armed.seqs.length > 0) {
    const awaited = await awaitHostPlayerRecords({
      path: hostPlayerScriptRecords,
      seqs: armed.seqs,
      timeoutMs: 15_000,
      now,
      pollMs,
    }).catch(() => null);
    const settled =
      awaited?.records?.find((record) => record?.stepId === stepId && record?.state === "succeeded") ?? null;
    crowNightArmed = settled !== null;
    detail = settled?.reasonCode ?? null;
  }
  return Object.freeze({
    crowNightCropCount: cropCount,
    crowNightArmed,
    crowNightDetail: detail,
  });
}

function safeParseJson(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readArmedLedgerDay(probeIntegrity) {
  const detail = typeof probeIntegrity?.crowNightDetail === "string" ? probeIntegrity.crowNightDetail : "";
  const match = /:targetDay=(\d+)/u.exec(detail);
  return match ? Number(match[1]) - 1 : null;
}

function readCrowFieldLedger(worldFacts = [], probeIntegrity = null) {
  const ledgers = [];
  for (const fact of Array.isArray(worldFacts) ? worldFacts : []) {
    const kind = String(fact?.semanticKind ?? fact?.kind ?? "");
    if (kind !== "crop_field_ledger") continue;
    const payload = safeParseJson(fact?.payloadJson);
    if (payload && typeof payload === "object") ledgers.push(payload);
  }
  if (ledgers.length === 0) return null;
  const expectedDay = readArmedLedgerDay(probeIntegrity);
  if (expectedDay !== null) {
    const matched = ledgers.find((entry) => Number(entry?.day) === expectedDay);
    if (matched) return matched;
  }
  return ledgers.find((entry) => Number(entry?.lostToCrow ?? 0) > 0) ?? ledgers.at(-1) ?? null;
}

function scanSessionForCrowChannel(sessionJsonlPaths = []) {
  let worldFactCrowDelivered = false;
  let craftingRecipeLookupCalled = false;
  let scarecrowDescriptionDelivered = false;
  let scarecrowCraftRequested = false;

  for (const filePath of Array.isArray(sessionJsonlPaths) ? sessionJsonlPaths : []) {
    if (typeof filePath !== "string" || filePath.length === 0 || !existsSync(filePath)) continue;
    let raw = "";
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      const entry = safeParseJson(line);
      if (entry?.type !== "message" || !entry?.message) continue;
      const msg = entry.message;
      const role = String(msg.role ?? "");
      const content = Array.isArray(msg.content) ? msg.content : [];
      if (role === "user") {
        for (const part of content) {
          const text = typeof part?.text === "string" ? part.text : "";
          if (/crop_field_ledger|昨天地里少的作物|乌鸦\s*[1-9]/u.test(text)) {
            worldFactCrowDelivered = true;
          }
        }
      } else if (role === "assistant") {
        for (const part of content) {
          if (part?.type !== "toolCall") continue;
          const name = String(part?.name ?? "");
          const args = part?.arguments ?? {};
          if (name === "stardew_look_up" && String(args?.subject ?? "") === "craftingRecipeTargets") {
            craftingRecipeLookupCalled = true;
          }
          if (
            name === "stardew_craft_item" ||
            (name === "stardew_plan_work" && /craft_item/u.test(JSON.stringify(args)))
          ) {
            if (/Scarecrow|稻草人/u.test(JSON.stringify(args))) {
              scarecrowCraftRequested = true;
            }
          }
        }
      } else if (role === "toolResult") {
        const toolName = String(msg.toolName ?? "");
        const joined = content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
        if (toolName === "stardew_look_up" && /Scarecrow|稻草人/u.test(joined) && /防止乌鸦/u.test(joined)) {
          scarecrowDescriptionDelivered = true;
        }
      }
    }
  }

  return Object.freeze({
    worldFactCrowDelivered,
    craftingRecipeLookupCalled,
    scarecrowDescriptionDelivered,
    scarecrowCraftRequested,
  });
}

/** Evaluates whether the isolated `crow_life_slice` delivered genuine crow loss and channel visibility on Day 2. */
export function assessCrowLifeSlice({
  variant,
  probeIntegrity = null,
  worldFacts = [],
  receipts = [],
  dayTwoStartReceiptIndex = null,
  dayTwoEndReceiptIndex = null,
  dayTwoSpokenReplies = [],
  sessionJsonlPaths = [],
}) {
  if (variant !== "crow_life_slice") return null;
  const ledger = readCrowFieldLedger(worldFacts, probeIntegrity);
  const lostToCrow = Number(ledger?.lostToCrow ?? 0);
  const lost = Number(ledger?.lost ?? 0);
  const crowLossObserved = ledger !== null && Number.isFinite(lostToCrow) && lostToCrow > 0;
  const dayTwoReceipts =
    Number.isInteger(dayTwoStartReceiptIndex) &&
    Number.isInteger(dayTwoEndReceiptIndex) &&
    dayTwoEndReceiptIndex >= dayTwoStartReceiptIndex
      ? (Array.isArray(receipts) ? receipts : []).slice(dayTwoStartReceiptIndex, dayTwoEndReceiptIndex)
      : [];
  const scarecrowCrafted = dayTwoReceipts.some(
    (receipt) =>
      String(receipt?.actionId ?? receipt?.action ?? "") === "craft_item" &&
      SUCCEEDED_STATES.has(String(receipt?.state ?? "")) &&
      /Scarecrow|稻草人/u.test(JSON.stringify(receipt?.evidence ?? receipt?.payload ?? {})),
  );
  const sessionSignals = scanSessionForCrowChannel(sessionJsonlPaths);
  const cleanedReplies = (Array.isArray(dayTwoSpokenReplies) ? dayTwoSpokenReplies : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean);
  const crowMentionedInSpeech = cleanedReplies.some((line) => /乌鸦|缺口|少了|稻草人|Crop|Scarecrow/iu.test(line));
  const crowNightArmed = probeIntegrity?.crowNightArmed ?? null;
  const ok = crowNightArmed === true && crowLossObserved === true && cleanedReplies.length > 0;

  return Object.freeze({
    crowNightArmed,
    cropLedgerFact: ledger,
    lost,
    lostToCrow,
    crowLossObserved,
    worldFactCrowDelivered: sessionSignals.worldFactCrowDelivered,
    craftingRecipeLookupCalled: sessionSignals.craftingRecipeLookupCalled,
    scarecrowDescriptionDelivered: sessionSignals.scarecrowDescriptionDelivered,
    scarecrowCraftRequested: sessionSignals.scarecrowCraftRequested,
    scarecrowCrafted,
    crowMentionedInSpeech,
    dayTwoSpokenReplies: Object.freeze(cleanedReplies),
    ok,
  });
}
