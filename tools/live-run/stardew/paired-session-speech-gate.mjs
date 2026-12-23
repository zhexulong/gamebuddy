import { existsSync, readFileSync } from "node:fs";
import { pollTurn } from "../../lib/poll-turn.mjs";
import { presentedReplyOf } from "./turn-settled.mjs";

function readSessionLines(sessionJsonlPath) {
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0 || !existsSync(sessionJsonlPath)) {
    return null;
  }
  try {
    return readFileSync(sessionJsonlPath, "utf8")
      .split(/\r?\n/u)
      .filter((line) => line.length > 0);
  } catch {
    return null;
  }
}

function messageRecordText(message) {
  return Array.isArray(message?.content)
    ? message.content
        .map((part) => {
          if (typeof part?.text === "string") return part.text;
          if (part?.type === "toolCall") return JSON.stringify(part.arguments ?? {});
          return "";
        })
        .join("\n")
    : String(message?.content ?? "");
}

function chatTextOfReceipt(receipt) {
  const direct = receipt?.payload?.text ?? receipt?.evidence?.text ?? null;
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  let evidence = "";
  if (typeof receipt?.evidence === "string") evidence = receipt.evidence;
  else if (typeof receipt?.evidence?.detail === "string") evidence = receipt.evidence.detail;
  const match = /(?:^|;)text=([^;]*)/u.exec(evidence);
  return match === null ? null : match[1].trim() || null;
}

function inspectSessionPromptDelivery({ sessionJsonlPath, fromLineIndex = 0, promptText }) {
  if (typeof promptText !== "string" || promptText.length === 0) {
    return { gated: false, deliveredAtMs: null, promptLineIndex: -1, prePromptCorpus: "", postPromptCorpus: "" };
  }
  const lines = readSessionLines(sessionJsonlPath);
  if (lines === null) {
    return { gated: false, deliveredAtMs: null, promptLineIndex: -1, prePromptCorpus: "", postPromptCorpus: "" };
  }
  const records = lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
  const clampFrom = Math.max(0, fromLineIndex);
  const matchesPromptUser = (record) => {
    const message = record?.message ?? record;
    return record?.type === "message" && message?.role === "user" && messageRecordText(message).includes(promptText);
  };
  let promptLineIndex = records.findIndex((record, idx) => idx >= clampFrom && matchesPromptUser(record));
  let foundFromHead = false;
  if (promptLineIndex < 0) {
    promptLineIndex = records.findIndex((record, idx) => idx < clampFrom && matchesPromptUser(record));
    foundFromHead = promptLineIndex >= 0;
  }
  let deliveredAtMs = null;
  if (promptLineIndex >= 0) {
    const matched = records[promptLineIndex];
    const message = matched?.message ?? matched;
    const parsed = Date.parse(matched?.timestamp ?? "");
    const fallbackMs = Number.isFinite(message?.timestamp) ? message.timestamp : null;
    deliveredAtMs = Number.isFinite(parsed) ? parsed : fallbackMs;
  }
  const preLimit = promptLineIndex >= 0 ? promptLineIndex : records.length;
  const preParts = [];
  const postParts = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const message = record?.message ?? record;
    if (record?.type !== "message" || message?.role !== "assistant") continue;
    const text = messageRecordText(message);
    if (i < preLimit) preParts.push(text);
    else postParts.push(text);
  }
  return {
    gated: true,
    deliveredAtMs,
    ...(foundFromHead ? { foundFromHead: true } : {}),
    promptLineIndex,
    prePromptCorpus: preParts.join("\n"),
    postPromptCorpus: postParts.join("\n"),
  };
}

/** Probe a Pi session transcript to determine whether `promptText` has entered as a user message and when. */
export function promptDeliveredAtFromSessionJsonl({ sessionJsonlPath, fromLineIndex = 0, promptText }) {
  const result = inspectSessionPromptDelivery({ sessionJsonlPath, fromLineIndex, promptText });
  if (!result.gated) return { gated: false, deliveredAtMs: null };
  return {
    gated: true,
    deliveredAtMs: result.deliveredAtMs,
    ...(result.foundFromHead ? { foundFromHead: true } : {}),
  };
}

function isPreGateSessionText(sessionContext, candidateText) {
  const normalized = String(candidateText ?? "").trim();
  if (normalized.length === 0 || !sessionContext?.gated) return false;
  if (!sessionContext.prePromptCorpus.includes(normalized)) return false;
  return !sessionContext.postPromptCorpus.includes(normalized);
}

function findCompanionSpeechCandidate({
  receipts,
  fromIndex,
  presentationPieces,
  fromPresentationIndex,
  effectiveSince,
  sessionContext,
  hasPromptText,
}) {
  const said = receipts.slice(fromIndex).find((receipt) => {
    if (receipt.actionId !== "send_multiplayer_chat") return false;
    if (Number.isFinite(receipt?.atEpochMs) && receipt.atEpochMs < effectiveSince) return false;
    const text = chatTextOfReceipt(receipt);
    return !isPreGateSessionText(sessionContext, text);
  });
  if (said !== undefined) {
    const text = chatTextOfReceipt(said);
    return Object.freeze({
      kind: "receipt",
      text,
      bubbles: text ? Object.freeze([text]) : undefined,
      actionId: said.actionId,
      answerDeliveredAtMs: Number.isFinite(said?.atEpochMs) ? said.atEpochMs : null,
    });
  }
  const eligiblePieces = presentationPieces.slice(fromPresentationIndex).filter((piece) => {
    if (isPreGateSessionText(sessionContext, piece?.text)) return false;
    if (
      hasPromptText &&
      !Number.isFinite(sessionContext?.deliveredAtMs) &&
      Number.isFinite(piece?.atMs) &&
      Number.isFinite(piece?.sinceTurnStartMs) &&
      piece.atMs - piece.sinceTurnStartMs < effectiveSince
    ) {
      return false;
    }
    return true;
  });
  const presentedReply = presentedReplyOf({
    presentationPieces: eligiblePieces,
    fromPresentationIndex: 0,
    sinceMs: effectiveSince,
  });
  if (presentedReply !== null) {
    return Object.freeze({
      kind: "presentation",
      text: presentedReply.text,
      bubbles: presentedReply.bubbles,
      actionId: "companion_presentation",
      answerDeliveredAtMs: presentedReply.answerDeliveredAtMs,
    });
  }
  return null;
}

/** Wait for the companion's reply after a gate prompt, ignoring pre-prompt in-flight chats. */
export async function waitForCompanionSpeech({
  receipts = [],
  fromIndex = 0,
  presentationPieces = [],
  fromPresentationIndex = 0,
  sessionJsonlPath = null,
  fromSessionLineIndex = 0,
  promptText = null,
  dispatchedAtMs = null,
  timeoutMs,
  now,
  pollMs,
}) {
  const deadline = now() + timeoutMs;
  const since = Number.isFinite(dispatchedAtMs) ? dispatchedAtMs : -Infinity;
  const hasPromptText = typeof promptText === "string" && promptText.length > 0;
  const effectiveSinceOf = (ctx) => (Number.isFinite(ctx?.deliveredAtMs) ? Math.max(since, ctx.deliveredAtMs) : since);
  const settleWindowMs = Math.min(1_000, Math.max(0, Math.floor(timeoutMs / 4)));
  let pendingUnconfirmedSinceMs = null;

  let currentMs = now();
  while (currentMs < deadline) {
    const sessionContext = inspectSessionPromptDelivery({
      sessionJsonlPath,
      fromLineIndex: fromSessionLineIndex,
      promptText,
    });
    const candidate = findCompanionSpeechCandidate({
      receipts,
      fromIndex,
      presentationPieces,
      fromPresentationIndex,
      effectiveSince: effectiveSinceOf(sessionContext),
      sessionContext,
      hasPromptText,
    });
    if (candidate !== null) {
      if (sessionContext.gated && !Number.isFinite(sessionContext.deliveredAtMs)) {
        if (pendingUnconfirmedSinceMs === null) {
          pendingUnconfirmedSinceMs = currentMs;
        }
        if (currentMs - pendingUnconfirmedSinceMs < settleWindowMs) {
          await pollTurn(pollMs);
          currentMs = now();
          continue;
        }
      }
      return Object.freeze({
        arrived: true,
        text: candidate.text,
        bubbles: candidate.bubbles,
        actionId: candidate.actionId,
        questionDeliveredAtMs: sessionContext.deliveredAtMs,
        answerDeliveredAtMs: candidate.answerDeliveredAtMs,
        answerPresentedAtMs: currentMs,
      });
    }
    pendingUnconfirmedSinceMs = null;
    await pollTurn(pollMs);
    currentMs = now();
  }
  const sessionContext = inspectSessionPromptDelivery({
    sessionJsonlPath,
    fromLineIndex: fromSessionLineIndex,
    promptText,
  });
  const late = findCompanionSpeechCandidate({
    receipts,
    fromIndex,
    presentationPieces,
    fromPresentationIndex,
    effectiveSince: effectiveSinceOf(sessionContext),
    sessionContext,
    hasPromptText,
  });
  if (late !== null) {
    return Object.freeze({
      arrived: false,
      text: late.text || null,
      bubbles: late.kind === "presentation" ? late.bubbles : undefined,
      reasonCode: `companion_answered_late:${timeoutMs}`,
    });
  }
  return Object.freeze({ arrived: false, text: null, reasonCode: `companion_never_answered:${timeoutMs}` });
}
