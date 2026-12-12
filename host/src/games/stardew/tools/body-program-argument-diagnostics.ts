import { assertNever } from "../../../assert-never.js";
import type { Snapshot } from "../bridge/protocol.js";

/** How many keys of an object argument a refusal quotes back, so a wide record cannot spend the answer on its own shape. */
const PLAN_RECEIVED_MAX_KEYS = 6;
/** How many rows of one family are sampled when deriving the fields it publishes. */
const PLAN_SOURCE_ROWS_SAMPLED = 4;
/** How many field paths one family may contribute, so a wide record cannot spend a refusal on its own shape. */
const PLAN_SOURCE_MAX_FIELDS = 24;
/** Agreement threshold between an argument name and a snapshot field name before the field counts as the same fact. */
const PLAN_SOURCE_MATCH_FLOOR = 0.6;
/** How much of a value the script passed is quoted back in a refusal, in code points. */
const PLAN_REASON_VALUE_CHARS = 24;

type PlanSnapshotRowFamily = Readonly<{ name: string; fields: readonly string[]; rows: number }>;

export type PlanDiagnosticAction = Readonly<{
  actionId: string;
  targetFamily: string | null;
  arguments: readonly Readonly<{ name: string; type: string }>[];
}>;

function isRecordValue(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The row families the snapshot currently publishes, with the field paths each one carries (one nesting level). */
function planSnapshotRowFamilies(snapshot: Snapshot): readonly PlanSnapshotRowFamily[] {
  const families: PlanSnapshotRowFamily[] = [];
  for (const [name, value] of Object.entries(snapshot as Readonly<Record<string, unknown>>)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    const fields = new Set<string>();
    for (const row of value.slice(0, PLAN_SOURCE_ROWS_SAMPLED)) {
      if (!isRecordValue(row)) continue;
      for (const [field, fieldValue] of Object.entries(row)) {
        if (fields.size >= PLAN_SOURCE_MAX_FIELDS) break;
        fields.add(field);
        if (!Array.isArray(fieldValue)) continue;
        const nested = fieldValue.find((entry) => isRecordValue(entry));
        if (!isRecordValue(nested)) continue;
        for (const nestedField of Object.keys(nested)) fields.add(`${field}[].${nestedField}`);
      }
    }
    if (fields.size > 0)
      families.push(Object.freeze({ name, fields: Object.freeze([...fields].sort()), rows: value.length }));
  }
  return families;
}

/** `qualifiedItemId` -> [qualified, item, id]. Both argument names and field names split the same way. */
export function planNameWords(name: string): readonly string[] {
  return name
    .replaceAll("[]", ".")
    .split(/(?=[A-Z])|[._]/u)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0);
}

/** `expected` is the caller's word for "this is my assertion", not part of the fact it names. */
export function planArgumentFieldWords(argumentName: string): readonly string[] {
  const words = planNameWords(argumentName);
  return words[0] === "expected" ? words.slice(1) : words;
}

/** How much of a field name and an argument name agree: shared words over the words either one has. */
function planFieldMatch(field: string, words: readonly string[]): number {
  if (words.length === 0) return 0;
  const fieldWords = planNameWords(field);
  if (fieldWords.length === 0) return 0;
  let shared = 0;
  for (const word of words) if (fieldWords.includes(word)) shared += 1;
  return shared === 0 ? 0 : shared / (words.length + fieldWords.length - shared);
}

/** Whether a field path is the fact the argument names, word for word (`expectedTargetId` -> `targetId`). */
function planFieldIsTheArgument(field: string, words: readonly string[]): boolean {
  return planNameWords(field).join(" ") === words.join(" ");
}

/** The row families of this snapshot, ordered by how much of this action they answer. */
function planRowFamiliesFor(action: PlanDiagnosticAction, snapshot: Snapshot): readonly PlanSnapshotRowFamily[] {
  const actionWords = planNameWords(action.actionId);
  return planSnapshotRowFamilies(snapshot)
    .map((family) => {
      let answered = 0;
      for (const argument of action.arguments) {
        const words = planArgumentFieldWords(argument.name);
        const best = Math.max(0, ...family.fields.map((field) => planFieldMatch(field, words)));
        if (best >= PLAN_SOURCE_MATCH_FLOOR) answered += 1;
      }
      const named = planNameWords(family.name).filter((word) => actionWords.includes(word)).length;
      return { family, answered, named };
    })
    .sort(
      (left, right) =>
        right.answered - left.answered ||
        right.named - left.named ||
        right.family.rows - left.family.rows ||
        left.family.name.localeCompare(right.family.name),
    )
    .map((entry) => entry.family);
}

/** Whether this action names a target at all, which decides where its tile coordinates are published. */
function planNamesATarget(action: PlanDiagnosticAction): boolean {
  return action.arguments.some((argument) => planArgumentFieldWords(argument.name).at(-1) === "id");
}

/** A one-level path into the snapshot that ends in the fact an argument names (`snapshot.tile.x`), if present. */
function planSnapshotScalarPath(snapshot: Snapshot, argumentWords: readonly string[]): string | undefined {
  for (const [name, value] of Object.entries(snapshot as Readonly<Record<string, unknown>>)) {
    if (isRecordValue(value)) {
      for (const field of Object.keys(value))
        if (planFieldIsTheArgument(field, argumentWords)) return `snapshot.${name}.${field}`;
      continue;
    }
    if (Array.isArray(value)) continue;
    if (planFieldIsTheArgument(name, argumentWords)) return `snapshot.${name}`;
  }
  return undefined;
}

/** The families to read a value from, prioritizing the declared target family when populated. */
function planDeclaredFamilyFirst(
  action: PlanDiagnosticAction,
  families: readonly PlanSnapshotRowFamily[],
): readonly PlanSnapshotRowFamily[] {
  if (action.targetFamily === null) return families;
  const declared = families.filter((family) => family.name === action.targetFamily);
  if (declared.length === 0) return families;
  return [...declared, ...families.filter((family) => family.name !== action.targetFamily)];
}

/**
 * Where the value for one argument is published: the third part of the answer for an argument the CALLER supplies.
 *
 * An argument the BODY mints (`resolvedAtExecution`) is not answered here at all - nothing published in the snapshot is
 * the value that compiles for it, because the compiling call leaves it out. See `planArgumentRefusal`.
 */
export function planArgumentSource(
  action: PlanDiagnosticAction,
  snapshot: Snapshot,
  argumentName: string,
  destinationDiscoveryActionId: string,
): string {
  const declaration = action.arguments.find((argument) => argument.name === argumentName);
  if (declaration?.type === "destination_selector") return destinationDiscoveryActionId;
  if ((argumentName === "x" || argumentName === "y") && !planNamesATarget(action))
    return `snapshot.tile.${argumentName}`;
  const words = planArgumentFieldWords(argumentName);
  const families = planDeclaredFamilyFirst(action, planRowFamiliesFor(action, snapshot));
  for (const family of families) {
    const exact = family.fields.find((candidate) => planFieldIsTheArgument(candidate, words));
    if (exact !== undefined) return `snapshot.${family.name}[].${exact}`;
    const approximate = family.fields.find((candidate) => planFieldMatch(candidate, words) >= PLAN_SOURCE_MATCH_FLOOR);
    if (approximate !== undefined) return `snapshot.${family.name}[].${approximate}`;
  }
  return planSnapshotScalarPath(snapshot, words) ?? "not_in_snapshot";
}

function planBoundedReasonText(value: string): string {
  const readable = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  if (readable.length === 0) return value.length === 0 ? "<empty>" : `<invisible ${String([...value].length)}>`;
  const points = [...readable];
  return points.length > PLAN_REASON_VALUE_CHARS ? `${points.slice(0, PLAN_REASON_VALUE_CHARS).join("")}...` : readable;
}

/** What the script passed for a rejected argument, in one bounded word. */
export function planReceivedValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const valueType = typeof value;
  switch (valueType) {
    case "number":
      return `number(${planBoundedReasonText(String(value))})`;
    case "string":
      return `string(${planBoundedReasonText(value as string)})`;
    case "boolean":
      return `boolean(${String(value)})`;
    case "object": {
      const keys = Object.keys(value as Readonly<Record<string, unknown>>)
        .slice(0, PLAN_RECEIVED_MAX_KEYS)
        .map((key) => planBoundedReasonText(key))
        .sort()
        .join(",");
      return keys.length === 0 ? "object{}" : `object{${keys}}`;
    }
    case "undefined":
      return "missing";
    case "bigint":
    case "symbol":
    case "function":
      return valueType;
    default:
      return assertNever(valueType);
  }
}
