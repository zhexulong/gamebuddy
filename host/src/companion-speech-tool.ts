import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { NativeCompanionTurnBubble } from "./native-companion-content.js";

export const STARDEW_SAY_TOOL_NAME = "stardew_say" as const;
export const STARDEW_SAY_MAX_CHARS = 400;

export type CompanionTurnSpeechResult = Readonly<
  { ok: true; text: string; bubble: NativeCompanionTurnBubble } | { ok: false; reasonCode: string }
>;

export type CompanionTurnSpeechLoop = Readonly<{
  speakInTurn: (rawText: string) => Promise<CompanionTurnSpeechResult>;
}>;

/** Bridges the materializer's fixed tool closure to whichever `CompanionLoop` is built later. */
export function createCompanionTurnSpeechBridge(): Readonly<{
  speak: (rawText: string) => Promise<CompanionTurnSpeechResult>;
  bindLoop: (loop: CompanionTurnSpeechLoop) => void;
}> {
  let boundLoop: CompanionTurnSpeechLoop | undefined;
  return Object.freeze({
    speak: async (rawText: string): Promise<CompanionTurnSpeechResult> => {
      if (boundLoop === undefined) return Object.freeze({ ok: false as const, reasonCode: "no_active_turn" });
      return await boundLoop.speakInTurn(rawText);
    },
    bindLoop: (loop: CompanionTurnSpeechLoop): void => {
      boundLoop = loop;
    },
  });
}

function formatRefusal(reasonCode: string): string {
  switch (reasonCode) {
    case "already_spoken_this_turn":
    case "already_delivered":
      return (
        `${reasonCode}: this turn already sent its one bubble (1 turn = 1 bubble) — ` +
        "another tool step or volatile-context refresh is STILL inside the same active turn, so do NOT call " +
        "stardew_say again; finish any remaining tools and end this turn with an empty reply so the next message starts a new turn."
      );
    case "stage_direction_not_allowed":
      return (
        "stage_direction_not_allowed: body actions and stage directions go through `stardew_express_emote` or " +
        "`stardew_face_direction`, never inside `stardew_say`. Pass pure spoken words with no `*...*` stage directions."
      );
    case "blank_text":
    case "empty_after_projection":
    case "undrawable_text":
      return (
        `${reasonCode}: pass pure spoken words in \`text\`, not whitespace, bracketed actions, or stage-direction-only text; ` +
        "use `stardew_express_emote` or `stardew_face_direction` for body actions."
      );
    case "silent_turn_closed":
      return "silent_turn_closed: this turn has already ended silently.";
    case "no_active_turn":
      return "no_active_turn: `stardew_say` can only speak inside an active turn.";
    default:
      return reasonCode.startsWith("punctuation_only:")
        ? `${reasonCode}: pass real spoken words in \`text\`, not punctuation marks alone.`
        : reasonCode;
  }
}

type StardewSayToolDetails = Readonly<{
  spoken: boolean;
  reasonCode?: string;
  chars?: number;
  text?: string;
}>;

export function createStardewSayTool(speak: (rawText: string) => Promise<CompanionTurnSpeechResult>): ToolDefinition {
  const parameters = Type.Object(
    {
      text: Type.String({
        minLength: 1,
        maxLength: STARDEW_SAY_MAX_CHARS,
        description:
          "Pure spoken dialogue for this turn's bubble (`text`): spoken words only, with no `*...*` stage directions, bracketed action prose, or system jargon — use `stardew_express_emote` or `stardew_face_direction` for body actions.",
      }),
    },
    { additionalProperties: false },
  );
  return Object.freeze(
    defineTool<typeof parameters, StardewSayToolDetails>({
      name: STARDEW_SAY_TOOL_NAME,
      label: "Speak While Acting",
      description:
        "Emit one pure spoken line immediately to the player in the SAME turn while also calling work or observation tools. " +
        "Pass `text`: plain spoken words only (body movements/emotes belong in `stardew_express_emote` or `stardew_face_direction`, not `*...*` or bracketed action text). TURN-LOOP MECHANICS: " +
        "(1) A plain-text reply with zero tool calls ends the turn immediately until the next player message or external event — " +
        "there is NO automatic follow-up turn; pair `stardew_say` with action/observation tools in the SAME turn whenever actions " +
        "must execute in this turn. " +
        "(2) Each turn renders AT MOST ONE bubble (1 turn = 1 bubble): after `stardew_say` succeeds, subsequent calls return " +
        "`already_delivered`; calling `stardew_say` before a read tool resolves consumes this turn's 1 bubble slot before seeing " +
        "read output; once your tools finish, end with an empty reply (no `stardew_yield_turn` needed). " +
        "WHEN THE TURN OPENS WITH THE PLAYER'S OWN WORDS: do at most ONE parallel round of memory/lookup tools " +
        "(ctx_search plus any needed ctx_expand/ctx_note), then call `stardew_say` on the next step; never chain " +
        "several retrieval rounds while the player is waiting for your answer.",
      parameters,
      execute: async (_toolCallId, params) => {
        if (typeof params !== "object" || params === null || Array.isArray(params)) {
          throw new Error("invalid_tool_parameters");
        }
        const record = params as Readonly<Record<string, unknown>>;
        const keys = Object.keys(record);
        if (keys.length !== 1 || keys[0] !== "text" || typeof record.text !== "string") {
          throw new Error("invalid_tool_parameters");
        }
        const outcome = await speak(record.text);
        if (!outcome.ok) {
          return {
            content: [{ type: "text" as const, text: formatRefusal(outcome.reasonCode) }],
            details: { spoken: false, reasonCode: outcome.reasonCode },
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text:
                `spoken_to_player (${String(outcome.bubble.chars)} chars). ` +
                "The player already sees this turn's one bubble — do NOT repeat it or call stardew_say again for this prompt. " +
                "If a new steered player message or later prompt inside this run arrives next, that opens a fresh prompt that may call stardew_say once; " +
                "otherwise continue your remaining action/observation tools or stop cleanly with an empty reply.",
            },
          ],
          details: { spoken: true, chars: outcome.bubble.chars, text: outcome.text },
        };
      },
    }),
  );
}
