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
  const rectangleRowTypes = {};
  let selectTiles = 0;
  for (const call of selects) {
    const tiles = call.arguments.select.reduce((sum, predicate) => sum + tileCount(predicate), 0);
    selectTiles += tiles;
    if (tiles === 0) continue;
    const result = rectangleResult(results.get(call.id));
    const bucket = result.state.startsWith("selectionAnswer") ? "selectionAnswer" : result.state;
    rectangleResults[bucket] = (rectangleResults[bucket] ?? 0) + 1;
    if (typeof result.rowType === "string")
      rectangleRowTypes[result.rowType] = (rectangleRowTypes[result.rowType] ?? 0) + 1;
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
    rectangleRowTypes,
    rectangles,
  };
}

/**
 * What a rectangle question came back as.
 *
 * A RECTANGLE WITH A KIND FILTER ANSWERS IN THAT FAMILY'S ROWS, not in tiles: measured 2026-12-04
 * (`multiplayer-loop-dd3a784b`) 15 of 21 rectangle calls carried `kinds` while looking for a machine, and every one was
 * counted `unclassified` although the tool had answered - the reading said "the rectangle question is not understood"
 * about a call that was understood and returned rows. The row type is now recorded instead of being required to be
 * `tile`: `tileAnswer` for a tile selection, `selectionAnswer:<rowType>` for any other answered selection, and
 * `unclassified` only for a successful result that carries no selection at all.
 */
function rectangleResult(result) {
  if (result === undefined) return { state: "missing" };
  const code = result.details?.reasonCode;
  if (typeof code === "string" && /^observation_rectangle_refused:[a-z_]+:\d+:\d+$/u.test(code))
    return { state: "refused", reasonCode: code };
  if (result.isError === true) return { state: "refused", reasonCode: "tool_result_error" };
  const rowType = result.details?.selection?.rowType;
  if (rowType === "tile") return { state: "tileAnswer", rowType };
  if (typeof rowType === "string" && rowType.length > 0)
    return { state: `selectionAnswer:${rowType}`, rowType, tilesAnswerable: false };
  return { state: "unclassified" };
}

function tileCount(predicate) {
  return stepCount(predicate?.x) * stepCount(predicate?.y);
}

function stepCount(axis) {
  const { from, to, step = 1 } = axis ?? {};
  if (![from, to, step].every(Number.isSafeInteger) || step <= 0 || to < from) return 0;
  return Math.floor((to - from) / step) + 1;
}
