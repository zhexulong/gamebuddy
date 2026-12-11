import type { Snapshot } from "../bridge/protocol.js";

/** What a script that composed nothing actually read, plus alternative non-empty snapshot collections. */
export type PlanSnapshotReads = Readonly<{
  collections: readonly string[];
  collectionsCount: number;
  emptyReadings?: readonly string[];
  /** The caller-facing words of every empty reading whose family publishes only work: an empty read of one is a fact. */
  emptyWorkOnly?: readonly string[];
  availableCollections?: readonly string[];
  sample?: string;
}>;

function planSampleText(name: string, entry: unknown, maxSampleChars: number): string {
  const text = JSON.stringify(entry) ?? String(entry);
  const cut = text.length <= maxSampleChars ? text : `${text.slice(0, maxSampleChars)}…`;
  return `${name}[0]=${cut}`;
}

/** Collect every collection the script read plus alternative populated collections when every read was empty. */
export function buildPlanSnapshotReads({
  readCollections,
  observedRowsCount,
  snapshot,
  workOnlyWords = new Map<string, string>(),
  maxReadings,
  maxSampleChars,
}: Readonly<{
  readCollections: ReadonlyMap<string, readonly unknown[]>;
  observedRowsCount: number;
  snapshot: Snapshot | undefined;
  /**
   * The families that publish only rows needing the work, in the words the caller reads.
   *
   * The compiler owns it (`PLAN_ITERATION_CONDITIONS`), because it is the same fact as the citation that says every
   * published row needs the work; this reader only carries it to the answer, so an empty read of such a family is not a
   * count a caller has to interpret.
   */
  workOnlyWords?: ReadonlyMap<string, string>;
  maxReadings: number;
  maxSampleChars: number;
}>): PlanSnapshotReads {
  const collections: string[] = [];
  const emptyReadings: string[] = [];
  const emptyWorkOnly: string[] = [];
  let sample: string | undefined;
  for (const [name, entries] of readCollections) {
    collections.push(`${name}[${String(entries.length)}]`);
    if (entries.length === 0) {
      emptyReadings.push(name);
      const words = workOnlyWords.get(name);
      if (words !== undefined) emptyWorkOnly.push(words);
    }
    if (sample === undefined && entries.length > 0) sample = planSampleText(name, entries[0], maxSampleChars);
  }
  const availableCollections: string[] = [];
  if (collections.length > 0 && emptyReadings.length === collections.length && snapshot !== undefined) {
    if (observedRowsCount > 0 && !readCollections.has("observed")) {
      availableCollections.push(`observed[${String(observedRowsCount)}]`);
    }
    for (const [key, value] of Object.entries(snapshot)) {
      if ((key.endsWith("Targets") || key === "inventoryItemFacts") && Array.isArray(value) && value.length > 0) {
        if (!readCollections.has(key)) availableCollections.push(`${key}[${String(value.length)}]`);
      }
    }
  }
  return Object.freeze({
    collections: Object.freeze(collections.slice(0, maxReadings)),
    collectionsCount: collections.length,
    ...(emptyReadings.length === 0 ? {} : { emptyReadings: Object.freeze(emptyReadings.slice(0, maxReadings)) }),
    ...(emptyWorkOnly.length === 0 ? {} : { emptyWorkOnly: Object.freeze(emptyWorkOnly.slice(0, maxReadings)) }),
    ...(availableCollections.length === 0
      ? {}
      : { availableCollections: Object.freeze(availableCollections.slice(0, maxReadings)) }),
    ...(sample === undefined ? {} : { sample }),
  });
}

/**
 * The sentence an empty plan owes her when it read non-empty collections whose guard evaluated false, or when every
 * collection it read was empty while other collections on the live snapshot carry entries.
 */
export function describeEmptyPlanHint(reads: PlanSnapshotReads | undefined): string | null {
  if (reads === undefined) return null;
  const populated = reads.collections.filter((entry) => !entry.endsWith("[0]"));
  const empty = reads.emptyReadings ?? [];
  if (populated.length === 0) {
    const available = reads.availableCollections ?? [];
    if (empty.length === 0 || available.length === 0) return null;
    // WHAT AN EMPTY READ OF THAT FAMILY MEANS, before the alternative collections: a family that publishes only rows needing
    // the work is empty because the work is done, which is a different fact from a family the caller read wrong - and the
    // measured retry is the same loop again (`multiplayer-loop-b7aa8017`, round 24: two `plan_script_empty_no_builder_call`
    // refusals over `snapshot.cropTargets`, the second one with `if (c.watered) continue` added).
    const workOnly = (reads.emptyWorkOnly ?? []).map((words) => `${words}. `).join("");
    return (
      `you composed no step because ${empty.join(", ")} had 0 entries (in \`<name>[0]\`, 0 is the count, not index 0). ` +
      workOnly +
      `Non-empty collections available on this snapshot: ${available.join(", ")}.`
    );
  }
  return (
    `you composed no step, and ${populated.join(", ")} each came back with entries — so the loop ran and its guard said ` +
    `false rather than the world being empty${empty.length === 0 ? "" : ` (${empty.join(", ")} really were empty)`}. ` +
    `Compare the field names on the sample entry with the ones your guard tests` +
    `${reads.sample === undefined ? "" : `: ${reads.sample}`}` +
    `.`
  );
}
