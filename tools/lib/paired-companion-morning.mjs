/**
 * WHICH SILENCE, read from the session's own last assistant turn.
 *
 * <p>
 * MEASURED, THREE TIMES IN ONE DAY (2026-12-05). `round 9`: silent=185174ms after a completed text turn - she spoke and
 * did not act. `round 14`: `stopReason=error` with thinking-only parts - the provider dropped the stream. `round 17`:
 * seven assistant turns, the last one carrying NO parts at all with `stopReason=stop` - the provider returned an empty
 * completion and the runtime asked again until the wall clock gave up. Three causes, one code
 * (`companion_dispatched_nothing_in_the_morning`), so the reading named the clock instead of the fault.
 * </p>
 */
import { readFileSync } from "node:fs";

export function morningSilenceCause(lastAssistantTurn) {
  if (lastAssistantTurn === null || lastAssistantTurn === undefined)
    return Object.freeze({ cause: "companion_never_answered", detail: "no_assistant_turn" });
  const parts = Array.isArray(lastAssistantTurn.parts) ? lastAssistantTurn.parts : [];
  const kinds = parts.map((part) => String(part?.type ?? "unknown"));
  const toolCalls = kinds.filter((kind) => kind === "toolCall").length;
  const stopReason = String(lastAssistantTurn.stopReason ?? "unknown");
  const detail = `stopReason=${stopReason};parts=${kinds.join("+") || "none"};toolCalls=${String(toolCalls)}`;
  if (stopReason === "error") return Object.freeze({ cause: "provider_turn_errored", detail });
  if (parts.length === 0) return Object.freeze({ cause: "provider_returned_an_empty_turn", detail });
  if (toolCalls > 0) return Object.freeze({ cause: "companion_called_a_tool_without_a_receipt", detail });
  if (kinds.includes("text")) return Object.freeze({ cause: "companion_spoke_without_dispatch", detail });
  return Object.freeze({ cause: "companion_reasoned_without_dispatch", detail });
}

// A HALF-WRITTEN LAST LINE IS NOT A READING, so the scan keeps the last COMPLETE assistant turn it can parse.
export function lastAssistantTurnOf(runtimeSession) {
  const sessionPath =
    typeof runtimeSession?.artifacts?.sessionJsonlPath === "function"
      ? runtimeSession.artifacts.sessionJsonlPath()
      : null;
  if (typeof sessionPath !== "string" || sessionPath.length === 0) return null;
  let records;
  try {
    records = readFileSync(sessionPath, "utf8").split("\n").filter(Boolean);
  } catch {
    return null;
  }
  let last = null;
  for (const line of records) {
    try {
      const record = JSON.parse(line);
      if (record?.message?.role === "assistant") last = record.message;
    } catch {
      // keep the previous complete turn
    }
  }
  return last;
}
