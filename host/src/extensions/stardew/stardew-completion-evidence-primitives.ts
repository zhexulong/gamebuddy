export function integerEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export function finiteEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function isNoneOrOpaqueEvidenceValue(value: string | undefined): value is string {
  return value === "none" || hasOpaqueEvidenceValue(value);
}

export function signedIntegerEvidenceValue(value: string | undefined): number | null {
  if (value === undefined || !/^-?(?:0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export function positiveIntegerEvidence(value: string | undefined): number | null {
  const number = integerEvidenceValue(value);
  return number !== null && number > 0 ? number : null;
}

export function hasBoundedNonemptyEvidenceValue(value: string | undefined): value is string {
  return hasOpaqueEvidenceValue(value);
}

export function isToolSelectionBeforeValue(value: string | undefined): value is string {
  return value === "none" || hasOpaqueEvidenceValue(value);
}

export function hasTileEvidenceValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const match = /^(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/.exec(value);
  return match !== null && Number(match[1]) <= 1000 && Number(match[2]) <= 1000;
}

export function hasFootprintEvidenceValue(value: string | undefined): boolean {
  return value !== undefined && /^(?:0|[1-9][0-9]*),(?:0|[1-9][0-9]*):[1-9][0-9]*x[1-9][0-9]*$/.test(value);
}

export function hasOpaqueEvidenceValue(value: string | undefined): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !["none", "null", "undefined", "true", "false", "nan", "infinity"].includes(value.toLowerCase())
  );
}

export function hasModalOwnerEvidenceValue(value: string | undefined): boolean {
  return value === "none" || (value !== undefined && /^execution:[A-Za-z0-9_-]{1,128}$/.test(value));
}

export function hasOpaqueIdEvidenceValue(value: string | undefined): value is string {
  return hasOpaqueEvidenceValue(value) && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/**
 * What one completion row is handed: the terminal the receipt claims, and the evidence it claims it from.
 *
 * <p>
 * IT LIVES HERE, WITH THE PRIMITIVES, because two tables read it and neither may import the other: the wire union's
 * table (`stardew-completion-contracts.ts`) types every row with it, and the tree rows
 * (`stardew-completion-tree-contracts.ts`) are written against the same claim. Declaring it in either table made the
 * pair a cycle, which is one fact with two owners - the shape of a claim is the leaf's, and both tables are leaves'
 * readers.
 * </p>
 */
export type CompletionClaim = Readonly<{
  /** The `reasonCode` the Mod minted with this receipt. */
  reasonCode: string;
  /** The receipt's evidence string, already narrowed to a non-empty bounded string by the fold's guard. */
  detail: string;
}>;

/** One action's completion contract: the couple `(terminal, evidence shape)` its own handler mints. */
export type CompletionContract = (claim: CompletionClaim) => boolean;

/** The receipt-detail keys a growing or wild sapling's clear publishes, shared by the tree table and the wire union's. */
export const CLEAR_TREE_SAPLING_EVIDENCE_KEYS = Object.freeze([
  "target",
  "type",
  "tree",
  "growth_stage",
  "tool",
  "tool_level",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "health_before",
  "health_after",
  "swings",
  "sapling_removed",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
  "tool_restored",
] as const);

/** The receipt-detail keys `harvest_tree_moss` publishes: the moss left a mature tree and the tree still stands. */
export const HARVEST_TREE_MOSS_EVIDENCE_KEYS = Object.freeze([
  "target",
  "type",
  "tree",
  "growth_stage_before",
  "growth_stage_after",
  "moss_before",
  "moss_after",
  "moss_harvested",
  "tool",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
  "tool_restored",
] as const);

/** The four clauses of a settlement that names an identity the world no longer holds (`tile=none`, and who settled it). */
export const GONE_SOURCE_SETTLEMENT_KEYS = Object.freeze(["target", "named_tile", "tile", "settled_by"] as const);
