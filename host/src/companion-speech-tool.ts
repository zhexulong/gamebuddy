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
        `${reasonCode}: this turn already sent its one bubble (1 turn = 1 bubble); ` +
        "do NOT call stardew_say again or repeat yourself at the end of this turn."
      );
    case "blank_text":
    case "empty_after_projection":
    case "undrawable_text":
      return `${reasonCode}: pass natural spoken words in \`text\`, not whitespace or stage-direction-only text.`;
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
          "The spoken line for this turn's bubble (`text`): natural in-character speech with no stage directions or system jargon.",
      }),
    },
    { additionalProperties: false },
  );
  return Object.freeze(
    defineTool<typeof parameters, StardewSayToolDetails>({
      name: STARDEW_SAY_TOOL_NAME,
      label: "Speak While Acting",
      description:
        "Speak one short in-character line immediately to the player in the SAME turn while also calling work or " +
        "observation tools, instead of waiting until a multi-step tool chain finishes. Pass `text`: plain spoken dialogue " +
        "for this turn's speech bubble. STRICT BOUNDARIES: " +
        "(1) A plain-text reply with no tool call ends the turn immediately until the next player message or clock wake — there is NO automatic 'next turn'! NEVER write plain-text replies saying you are about to go/walk/fish/head inside ('正打算去…'/'这就去…'/'下一轮再…') without calling tools: if you want to say something right as you move, check, or work, pair `stardew_say` with your action or observation tool in the SAME turn. Only reply in plain text with zero tools when you intend to stay put. " +
        "(2) Each turn renders AT MOST ONE bubble (1 turn = 1 bubble): once `stardew_say` succeeds, this turn's speech is " +
        "already visible to the player — do NOT call `stardew_say` again, do NOT repeat or paraphrase it at the end of " +
        "this turn; once your tools finish, simply stop with an empty reply (no `stardew_yield_turn` needed). " +
        "(3) Do NOT spend your one bubble on empty filler ('等一下/我看看') before a read tool if you still need that read " +
        "tool's result to answer a factual question — read silently first, then reply once you know. " +
        "(4) Do NOT use `stardew_say` for routine solo narration! During autonomous walking between maps, `stardew_observe` " +
        "inspections, or step-by-step mining/farming (especially when the player is away on another map and did not just " +
        "speak), dispatch `stardew_plan_work` / `stardew_observe` silently without calling `stardew_say` — save speech for " +
        "answering the player, genuine surprises/blocks, or finishing up. On quiet idle wakes with nothing to do or say, end " +
        "with `stardew_yield_turn`.",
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
                "The player already sees this turn's one bubble — do NOT call stardew_say again or repeat it at the end of this turn. " +
                "Continue your remaining action/observation tools, or once finished stop cleanly with an empty reply.",
            },
          ],
          details: { spoken: true, chars: outcome.bubble.chars, text: outcome.text },
        };
      },
    }),
  );
}
