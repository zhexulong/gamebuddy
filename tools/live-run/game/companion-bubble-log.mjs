/**
 * THE MOD'S OWN ANSWER TO "DID THE BUBBLE CUT HER LINE", read out of the SMAPI log.
 *
 * <p>
 * The bubble is drawn by the Mod, and only the Mod knows whether the text it received fits the two lines the speaker's
 * sprite allows: `CompanionBubble.ClampToLines` is where a line becomes a line with a `…` in it. The live-run gate that
 * judges her reply used to count characters against 80 - a number no product rule named - and failed an 86-character
 * answer whose bubble showed it whole. The gate now reads the Mod's fact instead (`truncated`), and this module is where
 * that fact leaves the log.
 * </p>
 *
 * <p>
 * ABSENT IS NOT FALSE. A log line written by a build that predates the fact carries no `truncated=` field, and reading
 * that silence as "it fitted" would invent an answer the Mod never gave. Those broadcasts report `truncated: null`, and
 * the gate says `cut not_measured`.
 * </p>
 */
const BROADCAST = /\[companion-bubble\] broadcast;(?<fields>[^\r\n]*)/u;

function field(fields, name) {
  const match = new RegExp(`(?:^|;)${name}=([^;]*)`, "u").exec(fields);
  return match === null ? null : match[1];
}

/**
 * Every bubble broadcast this log recorded, in the order the Mod wrote them.
 *
 * @param {string} logText One or more SMAPI logs, joined or separate; lines are read independently.
 * @returns {{location: string | null, tile: string | null, chars: number | null, truncated: boolean | null}[]}
 */
export function readBubbleBroadcasts(logText) {
  const broadcasts = [];
  for (const line of String(logText ?? "").split(/\r?\n/u)) {
    const match = BROADCAST.exec(line);
    if (match === null) continue;
    const fields = match.groups?.fields ?? "";
    const chars = field(fields, "chars");
    const truncated = field(fields, "truncated");
    // C# WRITES `bool.ToString()`: `True` / `False`, capitals and all (`ModEntry.cs`). Reading only lower case answered
    // `null` for every broadcast the Mod ever made, so the gate reported `cut not_measured` on a run whose log said
    // `truncated=False` (measured 2026-11-30, `paired-verify-33`).
    const truncatedWord = truncated === null ? null : truncated.trim().toLowerCase();
    broadcasts.push({
      location: field(fields, "location"),
      tile: field(fields, "tile"),
      chars: chars === null || !/^\d+$/u.test(chars) ? null : Number(chars),
      truncated: truncatedWord === "true" ? true : truncatedWord === "false" ? false : null,
    });
  }
  return broadcasts;
}

/**
 * The truncation facts, aligned with the bubbles the gate was handed.
 *
 * <p>
 * Alignment is by position and only when the populations agree: a log that recorded a different number of broadcasts
 * than the runner delivered is not evidence about those bubbles, so the answer is `null` (the gate's
 * `cut not_measured`) rather than a guess.
 * </p>
 */
export function truncationsForDeliveredBubbles(logText, deliveredCount, bubbleLengths = null) {
  const broadcasts = readBubbleBroadcasts(logText);
  if (!Number.isInteger(deliveredCount) || deliveredCount <= 0) return null;
  if (broadcasts.length === deliveredCount) {
    const facts = broadcasts.map((broadcast) => broadcast.truncated);
    return facts.includes(null) ? null : facts;
  }
  // A GATE JUDGES ONE REPLY, NOT THE RUN: the log holds every bubble the game drew, so a count mismatch is the normal
  // case and returning null alone threw the fact away on runs that had it. When the caller can name each bubble's
  // character count, a broadcast whose own count matches UNIQUELY is that bubble - and anything less unique is still
  // `null`, because a wrong fact is worse than a missing one (measured 2026-11-30, `paired-verify-33`: 23/108/46
  // character broadcasts against one 23-character bubble).
  if (!Array.isArray(bubbleLengths) || bubbleLengths.length !== deliveredCount) return null;
  const facts = [];
  for (const length of bubbleLengths) {
    const candidates = broadcasts.filter((broadcast) => broadcast.chars === length);
    if (candidates.length !== 1 || candidates[0].truncated === null) return null;
    facts.push(candidates[0].truncated);
  }
  return facts;
}
