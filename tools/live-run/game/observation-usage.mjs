import { sessionEntries } from "../../lib/session-jsonl.mjs";

const OBSERVE_TOOL = "stardew_observe";

export function readObservationUsage(sessionJsonl) {
  if (typeof sessionJsonl !== "string" || sessionJsonl.trim().length === 0)
    return { state: "not_measured", reason: "session_file_absent" };

  const messages = sessionEntries(sessionJsonl)
    .filter((entry) => entry?.type === "message")
    .map((entry) => entry.message);
  const assistantMessages = messages.filter((message) => message?.role === "assistant");
  if (assistantMessages.length === 0) return { state: "not_measured", reason: "session_has_no_assistant_messages" };

  const results = new Map(
    messages
      .filter((message) => message?.role === "toolResult" && message.toolName === OBSERVE_TOOL && message.toolCallId)
      .map((message) => [message.toolCallId, message]),
  );
  const calls = assistantMessages
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((part) => part?.type === "toolCall" && part.name === OBSERVE_TOOL);
  const selects = calls.filter((call) => Array.isArray(call.arguments?.select));
  const rectangles = [];
  const rectangleResults = { tileAnswer: 0, refused: 0, unclassified: 0, missing: 0 };
  let selectTiles = 0;
  for (const call of selects) {
    const tiles = call.arguments.select.reduce((sum, predicate) => sum + tileCount(predicate), 0);
    selectTiles += tiles;
    if (tiles === 0) continue;
    const result = rectangleResult(results.get(call.id));
    rectangleResults[result.state] += 1;
    rectangles.push({ toolCallId: call.id ?? null, tilesNamed: tiles, ...result });
  }
  return {
    state: "measured",
    window: "recorded_assistant_messages",
    examined: assistantMessages.length,
    observeCalls: calls.length,
    selectCalls: selects.length,
    selectTiles,
    rectangleCalls: rectangles.length,
    rectangleResults,
    rectangles,
  };
}

function rectangleResult(result) {
  if (result === undefined) return { state: "missing" };
  const code = result.details?.reasonCode;
  if (typeof code === "string" && /^observation_rectangle_refused:[a-z_]+:\d+:\d+$/u.test(code))
    return { state: "refused", reasonCode: code };
  if (result.isError === true) return { state: "refused", reasonCode: "tool_result_error" };
  return { state: result.details?.selection?.rowType === "tile" ? "tileAnswer" : "unclassified" };
}

function tileCount(predicate) {
  return stepCount(predicate?.x) * stepCount(predicate?.y);
}

function stepCount(axis) {
  const { from, to, step = 1 } = axis ?? {};
  if (![from, to, step].every(Number.isSafeInteger) || step <= 0 || to < from) return 0;
  return Math.floor((to - from) / step) + 1;
}
