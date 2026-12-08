/**
 * Injecting a violation into a COPY of a real source file, for a gate's red proof.
 *
 * WHY THIS IS SHARED AND WHY IT IS WHITESPACE-TOLERANT. A red proof works by editing real source until the gate reddens,
 * so the edit has to find the code it means. The first spelling of this helper matched the anchor as an EXACT string,
 * which couples the proof to the formatter: `dialogue-web/src/i18n.ts` had
 * `gameSettingsWindowModeHint: "…takes effect the next time the world loads.",` reflowed onto one line, the anchor stopped
 * matching, and the falsifier went red for a reason that had nothing to do with the property it protects (measured
 * 2026-12-07, paid in `b71786e1f`). A proof that fails on a reindent is not a proof of the gate.
 *
 * So the anchor is matched with any run of whitespace between its tokens, and the replacement is written without the
 * anchor's own indentation. What still fails, loudly and by name:
 *
 *   * an anchor that matches NOTHING - the code moved or was deleted, and the proof would otherwise search an unchanged
 *     tree and read a green verdict as success;
 *   * an anchor that matches MORE THAN ONCE - the proof would edit one site and claim the property for all of them.
 *
 * `label` is carried into both messages, because the reader needs to know which red proof drifted.
 */

const escapeToken = (token) => token.replaceAll(/[.*+?^${}()|[\]\\]/gu, (match) => `\\${match}`);

/**
 * The anchor as a pattern: its tokens, separated by any amount of whitespace - INCLUDING NONE.
 *
 * Zero is allowed because a formatter moves whitespace in both directions: it joins a wrapped argument list onto one line
 * (`compute(\n    a,\n    b,\n)` -> `compute(a, b)`) as readily as it wraps one. `\s+` would find the first and miss the
 * second. The cost is that two adjacent tokens could match a concatenation of themselves in real source
 * (`const value` matching `constvalue`); that string does not occur in this tree, and if it ever did the proof would edit
 * that one site visibly rather than pass silently, because a broken file makes the gate report its own parse failure.
 */
export function anchorPattern(find) {
  // `"".trim().split(/\s+/u)` is `[""]` - length 1 - so a length guard could never fire and a blank anchor produced an
  // empty pattern that matches EVERY position. The emptiness is about the string, not about what split returns.
  const trimmed = find.trim();
  if (trimmed === "") throw new Error("an injection anchor cannot be blank");
  return new RegExp(trimmed.split(/\s+/u).map(escapeToken).join("\\s*"), "gu");
}

/**
 * Replace `find` in `text`, tolerating any whitespace layout, and return the edited text.
 *
 * Throws with `label` when the anchor is missing, and when it is ambiguous UNLESS the caller asked for `all` - a proof
 * that means "every site that resolves the command" says so, and one that means "this site" gets an error rather than
 * silently editing a neighbour.
 */
export function replaceAnchor({ text, find, replace, label, all = false }) {
  const pattern = anchorPattern(find);
  const matches = [...text.matchAll(pattern)];
  if (matches.length === 0)
    throw new Error(
      `${label}: the anchor matched nothing, so this red proof would search an unchanged tree and prove nothing: ` +
        `${find.trim().slice(0, 120)}`,
    );
  if (matches.length > 1 && !all)
    throw new Error(
      `${label}: the anchor matched ${String(matches.length)} times, so editing one site would claim the property for all ` +
        `of them: ${find.trim().slice(0, 120)}`,
    );
  let edited = text;
  // Backwards, so an earlier replacement does not move a later match's offsets.
  for (const match of matches.slice().reverse()) {
    const start = match.index ?? 0;
    edited = `${edited.slice(0, start)}${replace.trim()}${edited.slice(start + match[0].length)}`;
  }
  return edited;
}
