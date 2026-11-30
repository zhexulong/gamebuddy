/**
 * Whether she used the rectangle reader, counted from the session she actually wrote.
 *
 * The observation surface can answer any rectangle tile-by-tile (`stardew_observe` with a `select`), and the
 * day's task names a shape - three wide, twenty long. So "did she ask about a rectangle" is the difference
 * between planning a strip and tilling whatever the neighbourhood list offered. Measured 2026-11-30:
 * `paired-verify-48` asked once and was answered with a false zero (fixed in `575117f9f`); `paired-verify-50`
 * never asked at all and tilled a 15x9 blob with holes, largest rectangle 12x1.
 *
 * This reads tool calls out of the JSONL rather than asking the model, because the model's own account of what
 * it did is the thing being checked.
 */

const OBSERVE_TOOL = "stardew_observe";

/**
 * @param {string} sessionJsonl the session file this run wrote
 * @returns {Readonly<{state: "measured", observeCalls: number, selectCalls: number, selectTiles: number}> |
 *   Readonly<{state: "not_measured", reason: string}>}
 */
export function readObservationUsage(sessionJsonl) {
  if (typeof sessionJsonl !== "string" || sessionJsonl.length === 0)
    return Object.freeze({ state: "not_measured", reason: "session_file_absent" });

  let observeCalls = 0;
  let selectCalls = 0;
  let selectTiles = 0;

  for (const rawLine of sessionJsonl.split(/\r?\n/)) {
    if (rawLine.length === 0 || !rawLine.includes(OBSERVE_TOOL)) continue;
    let entry;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    for (const call of observeCallsIn(entry)) {
      observeCalls += 1;
      const select = call.arguments?.select;
      if (!Array.isArray(select)) continue;
      selectCalls += 1;
      selectTiles += tilesNamed(select);
    }
  }

  return Object.freeze({ state: "measured", observeCalls, selectCalls, selectTiles });
}

/** Every `stardew_observe` tool CALL under this entry, in any of the shapes a session writes them. */
function observeCallsIn(node, found = []) {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const item of node) observeCallsIn(item, found);
    return found;
  }
  const name = node.toolName ?? node.name ?? node.tool;
  if (name === OBSERVE_TOOL && node.arguments !== undefined && typeof node.arguments === "object")
    found.push(node);
  for (const value of Object.values(node)) if (typeof value === "object") observeCallsIn(value, found);
  return found;
}

/** The tiles a selection names. An entry without both axes names no tiles (it is a kind filter). */
function tilesNamed(select) {
  let total = 0;
  for (const predicate of select) {
    if (predicate === null || typeof predicate !== "object") continue;
    const width = stepCount(predicate.x);
    const height = stepCount(predicate.y);
    if (width === 0 || height === 0) continue;
    total += width * height;
  }
  return total;
}

function stepCount(axis) {
  if (axis === undefined || axis === null) return 0;
  const from = Number(axis.from);
  const to = Number(axis.to);
  const step = axis.step === undefined ? 1 : Number(axis.step);
  if (!Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(step) || step <= 0 || to < from) return 0;
  return Math.floor((to - from) / step) + 1;
}
