/**
 * The pairing rule `audit-totality`'s `bounds` class uses: which writer constant governs one contract cap.
 *
 * It lives beside the gate rather than inside it because it is a rule made of words (concept names, a generic-word list,
 * a singular/plural fold) and the audit file had grown past its recorded size ceiling to hold it. Nothing here reads the
 * tree: the caller hands in the caps and the numeric constants it already collected.
 *
 * A CAP THAT NAMES ITS OWN CONSTANT IS ALREADY PAIRED, and that is the rule this module exists for: a
 * `maxLength: MAX_PRESET_ENTRY_IDENTIFIER_LENGTH` is the number declared once in the module that owns the field, so name
 * affinity must not overrule it - measured 2026-11-29, a cap that named its own constant was still scored against
 * `MAX_IDENTIFIER_LENGTH = 128` in `companion-interruption.ts` (a STOP/source-event id) and the false pair decided the
 * whole audit as a blocking `bounds` disagreement.
 */

export function conceptWords(text) {
  const spaced = text
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[^A-Za-z0-9]+/gu, " ")
    .toLowerCase();
  return spaced.split(" ").filter((word) => word.length > 0);
}

export const SINGULAR = (word) =>
  word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.endsWith("s") ? word.slice(0, -1) : word;

/** Words that carry no concept: a cap named after them says nothing. */
export const GENERIC_WORDS = new Set([
  "max",
  "min",
  "limit",
  "length",
  "chars",
  "bytes",
  "count",
  "index",
  "internal",
  "service",
  "services",
  "store",
  "management",
  "manager",
  "schema",
  "schemas",
  "v1",
  "v2",
  "type",
]);

export function capAffinity(entry, constant) {
  if (entry.limit === null || constant.concept.size === 0) return 0;
  const propertyWords = new Set(
    conceptWords(entry.property)
      .filter((word) => !GENERIC_WORDS.has(word))
      .map(SINGULAR),
  );
  const schemaWords = new Set(
    conceptWords(entry.schema)
      .filter((word) => !GENERIC_WORDS.has(word))
      .map(SINGULAR),
  );
  // A constant that names more concepts than the property does is not this
  // property's writer: `MAX_NOTE_TITLE_LENGTH` says nothing about `notes`.
  for (const word of constant.concept) if (!propertyWords.has(word)) return 0;
  let fileFit = 0;
  for (const word of constant.fileWords) {
    const matched = [...schemaWords].some((candidate) => candidate.includes(word) || word.includes(candidate));
    if (matched) fileFit += 1;
  }
  // A constant that names more of the property is a closer name; a constant whose own module is
  // named after the schema breaks the tie between two that name it equally well.
  return constant.concept.size * 10 + fileFit;
}

/**
 * Pairs each contract cap with the single writer constant that best names it.
 *
 * <p>
 * A CAP THAT NAMES ITS OWN CONSTANT IS ALREADY PAIRED. `maxLength: MAX_PRESET_ENTRY_IDENTIFIER_LENGTH` is the strongest
 * statement the tree can make about that field: the number is declared once, in the module that owns the field, and the
 * schema cites it. Name affinity has no business overriding that - measured 2026-11-29, a cap naming its own constant was
 * still scored against `MAX_IDENTIFIER_LENGTH` (128) in `companion-interruption.ts`, a STOP/source-event id that has nothing
 * to do with a Tavern world-book entry, and the audit read the false pair as a blocking `bounds` disagreement. Such a cap is
 * left out of `pairs` entirely: `classifyCap` decides it from the constant it names.
 * </p>
 */

function pairCaps(caps, constants) {
  const pairs = [];
  const unpaired = [];
  for (const entry of caps) {
    if (entry.identifier !== null) {
      unpaired.push(entry);
      continue;
    }
    const scored = constants
      .map((constant) => ({ constant, score: capAffinity(entry, constant) }))
      .filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score);
    if (scored.length === 0) {
      unpaired.push(entry);
      continue;
    }
    const best = scored[0];
    const ambiguous = scored.filter((candidate) => candidate.score === best.score);
    pairs.push({ entry, constant: best.constant, tie: ambiguous.length > 1 });
  }
  return { pairs, unpaired };
}

export { pairCaps };
