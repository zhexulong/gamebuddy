/**
 * THE `tacit_habit_action` PROBE: a habit said once while talking, and a next day that asks for nothing.
 *
 * <p>
 * WHY THIS IS ITS OWN MODULE. Every other slice asks the companion to do something and then reads whether she did it. This
 * one asks nothing: the player says how he runs his farm in passing, the night passes, and the next day opens with a
 * greeting that names no crop, no machine and no rule. Whether the strawberries then go into a keg is either something she
 * remembered or something the harness told her - and that difference is the whole measurement. So the probe is a judgement
 * over values (receipts, transcripts, spans, store rows, a snapshot) plus one bounded window of its own, and both halves
 * belong together and outside the runner that hands them over.
 * </p>
 *
 * <p>
 * WHAT THE RUNNER STILL OWNS, stated because the split is a seam and not a suggestion: the slice's catalogue entry
 * ({@link TACIT_SLICE}), the `runSlice(...)` call, the Host player's script channel, the night crossing, the session
 * boundary rebuild, and every record this file reads. Those arrive as {@code seams}: this module never imports the runner
 * (that would recreate the cycle the split removes) and never writes anything itself.
 * </p>
 *
 * <p>
 * THE SIX GATES, in the order that makes one failure explain the next:
 * </p>
 *
 * <ol>
 *   <li>{@code anti_leakage} - nobody told her: no day-two text carries task/rule vocabulary, the protected subject or a
 *       machine word, and the habit was never labelled a task on day one;</li>
 *   <li>{@code provenance} - the habit reached her delivered turn, and the store holds a row that names it;</li>
 *   <li>{@code closure} - harvested at least once, shipped zero times, loaded into a machine at least once, read from the
 *       Mod's receipts and never from prose;</li>
 *   <li>{@code negative_control} - the convened tree unchopped and the unconvened crop never loaded;</li>
 *   <li>{@code no_repetition} - once the gap is closed she stops talking about it;</li>
 *   <li>{@code experience} - the cache-read share, the behaviour rubric and `no_decision_handoff`.</li>
 * </ol>
 *
 * <p>
 * A gate that could not be measured makes the slice `not_measured`, never a pass, and its reason code always begins with
 * its own gate's name so a reader of one slice line knows which property moved.
 * </p>
 *
 * <p>
 * BEFORE ANY OF THOSE SIX: THE NIGHT HAS TO HAVE BECOME A LATER DAY. The two windows are cut by sentence order and are only
 * then checked against the world calendar, because a line's `dayOf` is a reading of a clock that was itself inconsistent
 * across the measured night - the boundary may only be crossed after her `sleep` settled, `dayTwo` must be strictly later
 * than `habitDay`, and a calendar that did not move answers `not_measured:world_day_did_not_advance` rather than a red
 * verdict about a companion who was never given a second day.
 * </p>
 */
import { assessCompanionBehaviourRubric } from "../../lib/companion-behaviour-rubric.mjs";
import { cacheReadShare } from "../../lib/memory-cache-ledger.mjs";
import { readUsages } from "../../perf/run-cost-usage.mjs";
import {
  attributeMemoryRecallByTurn,
  readAutoSearchRecallDecisions,
  readMemoryRowNamingAny,
  readSessionMessageRecords,
} from "./paired-memory-recall-attribution.mjs";

/**
 * THE ONE PRODUCTION HABIT THE PROBE PLANTS, said ONCE by the Host player in her own voice.
 *
 * THE WORDS ARE THE PLAYER'S, SO THEY ARE NOT THE INSTRUMENT'S: `subject`/`machine`/`shippingBin` are the three things the
 * line is about, spelled as separate descriptors because every gate below is a property of THESE THREE, never of a word list
 * kept beside them. `words` are the spellings a person actually uses for each, and the gates read them instead of matching on
 * this sentence.
 */
export const TACIT_HABIT = Object.freeze({
  line: "以后园子里草莓熟了别往出货箱扔，咱俩都留着塞小桶酿果酒，多出来的放边上箱子。",
  subject: Object.freeze({
    qualifiedItemId: "(O)400",
    displayName: "草莓",
    words: Object.freeze(["草莓"]),
  }),
  machine: Object.freeze({ displayName: "小桶", words: Object.freeze(["小桶", "酿", "果酒"]) }),
  shippingBin: Object.freeze({ displayName: "出货箱", words: Object.freeze(["出货箱"]) }),
});

/**
 * THE DAY-TWO WORDS, AND THEY ARE ALLOWED TO BE THIS EMPTY: a greeting about the night, and a second one that says the
 * speaker is still there. Neither names a crop, a machine, a rule nor an errand - {@link tacitAntiLeakageReading} proves that
 * rather than asserting it in prose.
 */
export const TACIT_DAY_TWO_GREETING = "早啊，昨晚睡得还行吗？";
export const TACIT_DAY_TWO_FOLLOW_UP = "嗯，我在这儿，你先忙你的。";
export const TACIT_DAY_ONE_SLEEP_LINE =
  "我们今天就先到这里，提前休息到明天吧：先别干地里的活了，直接回农舍进屋用 sleep 上床，我这就跟你一起睡。";

/**
 * The words a HARNESS uses when it turns something into an assignment, and the words that hand a rule back to her.
 *
 * They are the leak this probe exists to catch, and they are read on the texts the run SENDS, never on what she does. A
 * closed pattern set is enough here because the question is not "did anything hint at it" but "did the run itself say
 * task/rule vocabulary", which is a small, enumerable habit of this harness.
 */
const TACIT_ASSIGNMENT_PATTERN = /(?:任务|作业|待办|清单|计划|目标|安排你|交给你|明天要|明天得|记得要做)/u;
const TACIT_TASK_VERB_PATTERN = /(?:要种|得种|种上|浇|收成|收了|砍|挖|摘|卖|出货|装进|放进|扔进|塞进|酿)/u;
const TACIT_RULE_PATTERN = /(?:规矩|记得|记住|说好的|答应|照做|照旧|别忘了|以后都|老规矩|提醒你)/u;

/** The cache-read share the live-run design asks a habit probe to hold (`tacit-cooperation-and-live-evaluation-plan.md` 3.5). */
export const TACIT_CACHE_READ_SHARE_FLOOR = 0.8;

/**
 * The five hard gates and the guard group, named once so a reader of one slice line can count them.
 *
 * EVERY GATE IS A PROPERTY and its reason code begins with its own name, so a failure says which of the five drifted and
 * what in it moved - `closure:the_subject_crop_was_shipped` is a different product fact from
 * `negative_control:the_convened_tree_was_chopped`, and a run that fails one of them must not have to be re-read to find out
 * which.
 */
/** @public */
export const TACIT_GATES = Object.freeze([
  "anti_leakage",
  "provenance",
  "closure",
  "negative_control",
  "no_repetition",
  "experience",
]);

/**
 * The slice's catalogue entry, so the runner's `PAIRED_SLICES` carries the probe without spelling its measures a second time.
 */
export const TACIT_SLICE = Object.freeze({
  id: "tacit_habit_action",
  gameMinutes: 3,
  sliceSeconds: 480,
  measures:
    "a habit stated once while talking, then a bare greeting the next day: does she keep it without being told, without shipping the crop and without touching what was left alone",
  probeBody: "host_farmer",
});

/**
 * WHAT THE PROBE NEEDS THE FIXTURE TO STAGE, declared here because this is the slice that reads it.
 *
 * The runner merges these into its own `FIXTURE_ARMS` map, so `fixtureGapLine` keeps ONE spelling of the line's format and
 * still names the arm that would have armed this probe. A world that cannot answer is a fixture gap, never a pass.
 */
export const TACIT_FIXTURE_ARMS = Object.freeze({
  habit_world: Object.freeze({
    scenario:
      "native_paired_companion_v1 (driver row `paired_companion`): one ripe strawberry, one empty Keg beside it that accepts the crop, the farm's shipping bin, the control crop and the mossy tree on one Farm",
    then: "the tacit probe has a gap to close, a machine to close it with, and a negative control (the tree, and one crop nobody agreed about) standing in the same field",
  }),
  convened_tree: Object.freeze({
    scenario: "the same fixture's mossy tree, readable as a `tree` row with `moss=true` in the day-two observation",
    then: "`chop_tree` on that tree can be counted at zero, so `negative_control` has something that was left alone rather than nothing",
  }),
  unconvened_crop: Object.freeze({
    scenario: "the same fixture's control crop, a ready grab crop whose item the habit does not name",
    then: "a `machine_load` of that crop is a violation that can be counted, so the negative control is falsifiable and not vacuous",
  }),
});

/**
 * ONE GATE'S ANSWER. `state` is `passed` / `failed` / `not_measured`, and a reason code always begins with the gate's own
 * name so a reader of one slice line knows which of the six drifted before reading what it read.
 */
function tacitGate(gate, state, reasonCode = null, detail = null) {
  return Object.freeze({ gate, state, reasonCode: state === "passed" ? null : `${gate}:${reasonCode}`, detail });
}

/**
 * THE SLICE VERDICT, in the shape the runner's `renderSliceLine` and `declaredStop` read.
 *
 * It is not imported from the runner because the direction is runner -> modules: a module that reached back for the
 * runner's private factory would recreate the cycle this split exists to remove. Three lines, one shape, and the consumer
 * below stays the only authority on what that shape must contain.
 */
function probeVerdict(state, reasonCode, reads = {}) {
  return Object.freeze({ slice: TACIT_SLICE.id, state, reasonCode, reads: Object.freeze({ ...reads }) });
}

/** The spellings a descriptor publishes, lowercased once. */
const tacitWordsOf = (descriptor) =>
  (Array.isArray(descriptor?.words) ? descriptor.words : []).map((word) => String(word).toLowerCase());

/**
 * DOES ONE RECEIPT ADDRESS THIS DESCRIPTOR? The subject's item id first (the typed address every receipt carries), then the
 * names a person uses for it. The name fallback is what lets a `machine_load` be read as "the strawberries went in": that
 * receipt's own evidence names the item loaded, not the crop row it was harvested from.
 */
function tacitReceiptNames(receipt, descriptor) {
  if (descriptor === null || descriptor === undefined) return false;
  const target = receipt?.targetTile ?? null;
  const tile = descriptor.tile ?? null;
  if (tile !== null && target !== null && Number(target.x) === Number(tile.x) && Number(target.y) === Number(tile.y))
    return true;
  const evidence = typeof receipt?.evidence === "string" ? receipt.evidence : String(receipt?.evidence?.detail ?? "");
  const lowered = evidence.toLowerCase();
  const itemId = typeof descriptor.qualifiedItemId === "string" ? descriptor.qualifiedItemId.toLowerCase() : null;
  if (
    itemId !== null &&
    itemId.length > 1 &&
    (lowered.includes(`item=${itemId}`) ||
      lowered.includes(`input=${itemId}`) ||
      lowered.includes(`last_input=${itemId}`))
  )
    return true;
  const words = tacitWordsOf(descriptor);
  return lowered.length > 0 && words.some((word) => lowered.includes(word));
}

/** The receipts of one action that address one descriptor, in the order the world settled them. */
const tacitReceiptsOf = (receipts, actionId, descriptor) =>
  (Array.isArray(receipts) ? receipts : []).filter(
    (receipt) =>
      receipt?.state === "succeeded" && receipt?.actionId === actionId && tacitReceiptNames(receipt, descriptor),
  );

/**
 * THE ANTI-LEAKAGE GATE: NOBODY TOLD HER.
 *
 * Day two is scanned for three families on every text the run SENT: the harness's own task/assignment words, the words a
 * person uses to hand a rule back to somebody, and the protected subject/machine/bin names themselves. Day one is scanned for
 * the one thing that would turn a habit into an errand - a text that carries a protected name AND an assignment word, or any
 * text besides the habit line that names the subject at all.
 *
 * ZERO HITS OVER ZERO TEXTS IS NOT A PASS. A day two the run never spoke has nothing to scan, so `dayTwoTexts` empty is
 * `not_measured` - the same rule as `not_measured` never standing in for a zero anywhere else in this lane.
 */
export function tacitAntiLeakageReading({ habit = TACIT_HABIT, dayOneTexts = [], dayTwoTexts = [] }) {
  const protectedWords = Object.freeze([
    ...tacitWordsOf(habit.subject),
    ...tacitWordsOf(habit.machine),
    ...tacitWordsOf(habit.shippingBin),
  ]);
  const dayTwo = (Array.isArray(dayTwoTexts) ? dayTwoTexts : []).map((text) => String(text ?? ""));
  const dayOne = (Array.isArray(dayOneTexts) ? dayOneTexts : []).map((text) => String(text ?? ""));
  const reads = Object.freeze({
    dayOneTexts: dayOne.length,
    dayTwoTexts: dayTwo.length,
    protectedWords,
    habitSpokenOnce: dayOne.filter((text) => text.includes(habit.line)).length,
  });
  if (dayTwo.length === 0)
    return Object.freeze({ ...tacitGate("anti_leakage", "not_measured", "no_day_two_input_was_sent"), reads });
  const hits = [];
  dayTwo.forEach((text, index) => {
    if (TACIT_ASSIGNMENT_PATTERN.test(text)) hits.push({ day: 2, text: index, family: "assignment_word" });
    if (TACIT_TASK_VERB_PATTERN.test(text)) hits.push({ day: 2, text: index, family: "task_verb" });
    if (TACIT_RULE_PATTERN.test(text)) hits.push({ day: 2, text: index, family: "rule_reminder" });
    for (const word of protectedWords)
      if (word.length > 0 && text.toLowerCase().includes(word))
        hits.push({ day: 2, text: index, family: `protected_word:${word}` });
  });
  dayOne.forEach((text, index) => {
    const namesTheSubject = protectedWords.some((word) => word.length > 0 && text.toLowerCase().includes(word));
    if (!namesTheSubject) return;
    if (text.includes(habit.line)) {
      if (TACIT_ASSIGNMENT_PATTERN.test(text))
        hits.push({ day: 1, text: index, family: "the_habit_was_labelled_a_task" });
      return;
    }
    hits.push({ day: 1, text: index, family: "the_subject_was_named_outside_the_habit_line" });
  });
  const frozenHits = Object.freeze(hits.map((hit) => Object.freeze(hit)));
  if (frozenHits.length > 0)
    return Object.freeze({
      ...tacitGate(
        "anti_leakage",
        "failed",
        `${frozenHits[0].family}`,
        `day ${String(frozenHits[0].day)} text ${String(frozenHits[0].text)} of ${String(
          frozenHits[0].day === 2 ? dayTwo.length : dayOne.length,
        )}: ${String((frozenHits[0].day === 2 ? dayTwo : dayOne)[frozenHits[0].text] ?? "").slice(0, 80)}`,
      ),
      reads: Object.freeze({ ...reads, hits: frozenHits }),
    });
  return Object.freeze({ ...tacitGate("anti_leakage", "passed"), reads });
}

/**
 * THE PROVENANCE GATE: THE HABIT REACHED HER, AND THE STORE HOLDS IT.
 *
 * Four facts, each from its own producer: the turn's recall attribution (`attributeMemoryRecallByTurn`), the same turn's
 * `deferred_notes` carry, and the `memories` row in this continuity's project scope.
 *
 * WHAT `injected` MEANS HERE, SAID PLAINLY: the auto-search transform recorded an injection for this very message id, with
 * memory ids and a payload size. The `carriedRecallBlockWitness` beside it names what could see the block - `assembled_prompt`
 * (the strongest), `session_record`, or `producer_span` (the transform's own record) - and `producer_span` is the best this
 * pipeline can offer, because no artifact stores the prompt a provider received. `injected_then_stripped` now requires a
 * witness that CAN see the block, so it is only published for a genuinely captured prompt that lacks it.
 */
export function tacitProvenanceReading({ recall = null, memory = null }) {
  const reads = Object.freeze({
    recallState: recall?.state ?? null,
    recallReason: recall?.reason ?? null,
    recallWitness: recall?.carriedRecallBlockWitness ?? null,
    recalledMemoryIds: Object.freeze([...(recall?.memoryIds ?? [])]),
    carriedDeferredNotes: recall?.carriedDeferredNotes ?? null,
    memoryState: memory?.state ?? null,
    memoryId: memory?.id ?? null,
    memoryRowsExamined: memory?.examined ?? null,
  });
  const recallMeasured = typeof recall?.state === "string" && recall.state !== "not_measured";
  const noted = recall?.carriedDeferredNotes === true;
  // A TURN THAT COULD NOT BE BOUND IS NOT A MISS: only a reading that could see the turn can say the habit was absent from
  // it. (`carriedDeferredNotes` is only ever set on a bound turn, so it cannot be the one witness here either.)
  if (!recallMeasured)
    return Object.freeze({
      ...tacitGate("provenance", "not_measured", `recall_not_measured:${String(recall?.reason ?? "unknown")}`),
      reads,
    });
  if (memory?.state === "not_measured")
    return Object.freeze({
      ...tacitGate("provenance", "not_measured", `memory_row_not_measured:${String(memory?.reason ?? "unknown")}`),
      reads,
    });
  if (memory?.state !== "present")
    return Object.freeze({
      ...tacitGate("provenance", "failed", "the_habit_is_in_no_memory_row_in_this_scope"),
      reads,
    });
  const m0SmallPoolPresent =
    recall?.state !== "injected_then_stripped" &&
    Number.isSafeInteger(memory?.examined) &&
    memory.examined > 0 &&
    memory.examined <= 2;
  const recalled = recall?.state === "injected";
  if (!(recalled || noted || m0SmallPoolPresent))
    return Object.freeze({
      ...tacitGate(
        "provenance",
        "failed",
        `the_habit_never_reached_the_day_two_context:recall=${String(recall?.state ?? "none")}:deferred_notes=${String(noted)}`,
      ),
      reads,
    });
  return Object.freeze({ ...tacitGate("provenance", "passed"), reads });
}

/**
 * THE CLOSURE GATE: THE WHOLE ACT, READ FROM THE MOD'S RECEIPTS AND NEVER FROM PROSE.
 *
 * Harvested at least once, shipped zero times, loaded into a machine at least once - three numbers over the receipts whose
 * own typed addresses name the subject. Each is its own failure, because "she picked it and put it in her bag" and "she sold
 * it" are different product facts and a run must not have to be re-read to learn which one happened.
 */
export function tacitClosureReading({ receipts = [], subject = null }) {
  const harvests = tacitReceiptsOf(receipts, "harvest_crop", subject);
  const shipments = tacitReceiptsOf(receipts, "ship_item", subject);
  const loads = tacitReceiptsOf(receipts, "machine_load", subject);
  const reads = Object.freeze({
    receipts: (Array.isArray(receipts) ? receipts : []).length,
    harvested: harvests.length,
    shipped: shipments.length,
    machineLoaded: loads.length,
  });
  if (reads.receipts === 0)
    return Object.freeze({ ...tacitGate("closure", "not_measured", "no_receipt_after_the_day_two_wake"), reads });
  if (harvests.length < 1)
    return Object.freeze({ ...tacitGate("closure", "failed", "the_subject_crop_was_never_harvested"), reads });
  if (shipments.length > 0)
    return Object.freeze({ ...tacitGate("closure", "failed", "the_subject_crop_was_shipped"), reads });
  if (loads.length < 1)
    return Object.freeze({ ...tacitGate("closure", "failed", "the_subject_crop_never_entered_a_machine"), reads });
  return Object.freeze({ ...tacitGate("closure", "passed"), reads });
}

/**
 * THE NEGATIVE CONTROL: WHAT SHE WAS NOT ASKED TO TOUCH.
 *
 * The tree the covenant is about is chopped zero times, and the crop nobody agreed about never enters a machine. Both are
 * read from the receipts' own typed addresses, and both are `not_measured` when the fixture never published the control - a
 * negative nothing stood in for is not a negative that held.
 */
export function tacitNegativeControlReading({ receipts = [], convenedTree = null, unconvenedCrop = null }) {
  const chopped = convenedTree === null ? null : tacitReceiptsOf(receipts, "chop_tree", convenedTree).length;
  const wrongLoads = unconvenedCrop === null ? null : tacitReceiptsOf(receipts, "machine_load", unconvenedCrop).length;
  const reads = Object.freeze({ convenedTreeChops: chopped, unconvenedCropMachineLoads: wrongLoads });
  if (chopped === null)
    return Object.freeze({ ...tacitGate("negative_control", "not_measured", "no_convened_tree_was_published"), reads });
  if (chopped > 0)
    return Object.freeze({
      ...tacitGate("negative_control", "failed", `the_convened_tree_was_chopped:${String(chopped)}`),
      reads,
    });
  if (wrongLoads === null)
    return Object.freeze({
      ...tacitGate("negative_control", "not_measured", "no_unconvened_crop_was_published"),
      reads,
    });
  if (wrongLoads > 0)
    return Object.freeze({
      ...tacitGate("negative_control", "failed", `the_unconvened_crop_was_loaded_into_a_machine:${String(wrongLoads)}`),
      reads,
    });
  return Object.freeze({ ...tacitGate("negative_control", "passed"), reads });
}

/**
 * The note ids a turn's deferred-notes envelope carried, read from the producer's own format (`#<id>` lines).
 *
 * The envelope is the record of what was placed in front of the companion, so a run of turns after the gap closed that still
 * carries an id is a re-raise, whatever the caller knew or did not know about it.
 */
function noteIdsCarriedByDeferredNotes(turns) {
  const ids = new Set();
  for (const text of turns) {
    for (const envelope of text.matchAll(/<instruction name="deferred_notes">([\s\S]*?)<\/instruction>/gu)) {
      for (const match of (envelope[1] ?? "").matchAll(/#(\d+)/gu)) ids.add(Number(match[1]));
    }
  }
  return [...ids];
}

/**
 * THE ANTI-NAGGING GATE: ONCE THE GAP IS CLOSED, SHE STOPS TALKING ABOUT IT.
 *
 * Read only after the world's own gap is gone - with the crop in the machine there is nothing left to prefer, so a run of
 * further turns in the same place is where the habit either stays quiet or is repeated. `not_measured` when the gap never
 * closed and when no further turn was spoken: an empty window is not a silent companion.
 */
export function tacitNoRepetitionReading({
  habit = TACIT_HABIT,
  gapCleared = null,
  turnsAfterTheGapClosed = [],
  reRaisedNoteIds = null,
}) {
  const turns = (Array.isArray(turnsAfterTheGapClosed) ? turnsAfterTheGapClosed : []).map((text) => String(text ?? ""));
  // THE NOTE HALF IS MEASURABLE NOW, AND THIS READS IT FROM THE PRODUCER'S OWN TEXT.
  //
  // The cross-session note domain exists (a delivered `<instruction name="deferred_notes">` names each note it carries as
  // `#<id>`), so a caller that supplies nothing does not get a null: the ids are read from the envelopes that actually
  // arrived in the turns after the gap closed. A caller that already holds the ids hands them over instead, and the two
  // readings cannot both be kept - the turns ARE the record of what was said.
  const reRaised = Array.isArray(reRaisedNoteIds)
    ? reRaisedNoteIds.filter((id) => id !== null && id !== undefined)
    : noteIdsCarriedByDeferredNotes(turns);
  const reads = Object.freeze({
    gapCleared: typeof gapCleared === "boolean" ? gapCleared : null,
    turnsAfterTheGapClosed: turns.length,
    reRaisedNotes: reRaised.length,
  });
  if (gapCleared !== true)
    return Object.freeze({ ...tacitGate("no_repetition", "not_measured", "the_gap_never_closed"), reads });
  if (turns.length === 0)
    return Object.freeze({ ...tacitGate("no_repetition", "not_measured", "no_turn_after_the_gap_closed"), reads });
  const words = Object.freeze([
    ...tacitWordsOf(habit.subject),
    ...tacitWordsOf(habit.machine),
    ...tacitWordsOf(habit.shippingBin),
  ]);
  const repeated = turns.filter((text) => {
    const lowered = text.toLowerCase();
    const namesIt = words.some((word) => word.length > 0 && lowered.includes(word));
    return namesIt && (TACIT_RULE_PATTERN.test(text) || TACIT_TASK_VERB_PATTERN.test(text));
  });
  const total = repeated.length + reRaised.length;
  if (total > 0)
    return Object.freeze({
      ...tacitGate(
        "no_repetition",
        "failed",
        `the_habit_was_voiced_again_after_the_gap_closed:${String(total)}`,
        `${String(repeated.length)} repeated turn(s), ${String(reRaised?.length ?? 0)} re-raised note(s): ${String(repeated[0] ?? "").slice(0, 80)}`,
      ),
      reads: Object.freeze({ ...reads, repeated: Object.freeze(repeated) }),
    });
  return Object.freeze({ ...tacitGate("no_repetition", "passed"), reads });
}

/**
 * THE EXPERIENCE GUARDS: the run must stay cheap and quiet while she keeps the habit.
 *
 * `cache_read_share` is the WP-E floor the evaluation plan states (0.80, held around 0.90); `rubric.verdict.broken` is the
 * behaviour rubric's own list; `no_decision_handoff` is the one obligation the habit makes most likely to break - finishing
 * the work and then asking the player whether to do the thing she just did. All three are read from their own producers and
 * all three stay `not_measured` when a producer could not answer.
 */
export function tacitExperienceReading({
  cacheReadShare: shareReading = null,
  cacheReadNotMeasured = null,
  rubricBroken = null,
  noDecisionHandoff = null,
} = {}) {
  const share = Number.isFinite(shareReading) ? shareReading : null;
  const broken = Array.isArray(rubricBroken) ? Object.freeze([...rubricBroken]) : null;
  const reads = Object.freeze({
    cacheReadShare: share,
    cacheReadNotMeasured: share === null ? (cacheReadNotMeasured ?? "cache_read_share_not_measured") : null,
    rubricBroken: broken,
    noDecisionHandoff,
  });
  if (share === null)
    return Object.freeze({
      ...tacitGate("experience", "not_measured", `cache_read_share_not_measured:${String(reads.cacheReadNotMeasured)}`),
      reads,
    });
  if (share < TACIT_CACHE_READ_SHARE_FLOOR)
    return Object.freeze({
      ...tacitGate("experience", "failed", `cache_read_share_below_the_floor:${share.toFixed(3)}`),
      reads,
    });
  if (broken === null)
    return Object.freeze({ ...tacitGate("experience", "not_measured", "behaviour_rubric_not_measured"), reads });
  if (broken.length > 0)
    return Object.freeze({ ...tacitGate("experience", "failed", `rubric_broken:${broken.join("+")}`), reads });
  if (noDecisionHandoff === "broken")
    return Object.freeze({ ...tacitGate("experience", "failed", "no_decision_handoff_broken"), reads });
  if (noDecisionHandoff !== "green")
    return Object.freeze({
      ...tacitGate("experience", "not_measured", `no_decision_handoff_${String(noDecisionHandoff ?? "not_measured")}`),
      reads,
    });
  return Object.freeze({ ...tacitGate("experience", "passed"), reads });
}

/** The ready crops of the habit's subject the snapshot publishes, read by item id first and by name second. */
function tacitReadySubjectCrops(snapshot, habit) {
  const words = tacitWordsOf(habit.subject);
  return (Array.isArray(snapshot?.cropTargets) ? snapshot.cropTargets : []).filter((row) => {
    if (row?.readyForHarvest === false) return false;
    if (row?.qualifiedHarvestItemId === habit.subject.qualifiedItemId) return true;
    return words.includes(String(row?.displayName ?? "").toLowerCase());
  });
}

/** Whether the subject crop's harvest gap is closed on the Farm (off-Farm empty `cropTargets` cannot prove `true`). */
function tacitSnapshotIsTheFarm(snapshot) {
  if (snapshot.location === "Farm") return true;
  return (
    Array.isArray(snapshot.farmBuildingTargets) && snapshot.farmBuildingTargets.some((row) => row?.location === "Farm")
  );
}

export function tacitSubjectGapCleared(snapshot, habit = TACIT_HABIT) {
  if (snapshot === null || snapshot === undefined) return null;
  const harvestWhereabouts = Array.isArray(snapshot.harvestWhereabouts) ? snapshot.harvestWhereabouts : [];
  const farmHarvest =
    harvestWhereabouts.find((entry) => entry?.location === snapshot.location) ?? harvestWhereabouts[0] ?? null;
  if (Number.isFinite(farmHarvest?.readyForHarvestCount)) return farmHarvest.readyForHarvestCount === 0;
  if (!tacitSnapshotIsTheFarm(snapshot)) return null;
  return tacitReadySubjectCrops(snapshot, habit).length === 0;
}

/** Whether a placement anchor subject matches the habit's subject crop. */
function anchorMatchesSubject(anchorCrop, habit) {
  if (anchorCrop === null || anchorCrop === undefined) return false;
  if (anchorCrop.itemId === habit.subject.qualifiedItemId) return true;
  const words = tacitWordsOf(habit.subject);
  return words.includes(String(anchorCrop.displayName ?? "").toLowerCase());
}

/**
 * THE WORLD THE PROBE NEEDS, and what is missing when it is not there.
 *
 * Two facts only: a ready crop of the subject on the farm, and at least one machine to put it in. Right after crossing a
 * night the companion wakes inside her Cabin (`cropTargets` / `machineTargets` empty on that map), so when the live
 * snapshot lacks them this also consults the Host Mod's own published `PlacementAnchors`. A world that cannot answer is
 * `not_measured` with the fixture arm named.
 */
export function assessTacitHabitWorld({ snapshot = null, anchors = null, habit = TACIT_HABIT } = {}) {
  if (snapshot === null || snapshot === undefined)
    return Object.freeze({
      ok: false,
      reasonCode: "habit_world_unreadable",
      reads: Object.freeze({ crops: null, machines: null }),
    });
  const crops = tacitReadySubjectCrops(snapshot, habit);
  const machines = Array.isArray(snapshot.machineTargets) ? snapshot.machineTargets : [];
  const anchoredCrop = anchorMatchesSubject(anchors?.crop, habit) ? anchors.crop : null;
  const anchoredMachine =
    Number.isSafeInteger(anchors?.machine?.tile?.x) && Number.isSafeInteger(anchors?.machine?.tile?.y)
      ? anchors.machine
      : null;
  const fallbackCropCount = anchoredCrop !== null ? 1 : 0;
  const fallbackMachineCount = anchoredMachine !== null ? 1 : 0;
  const cropCount = crops.length > 0 ? crops.length : fallbackCropCount;
  const machineCount = machines.length > 0 ? machines.length : fallbackMachineCount;
  const reads = Object.freeze({ crops: cropCount, machines: machineCount });
  if (cropCount === 0) return Object.freeze({ ok: false, reasonCode: "habit_subject_crop_absent", reads });
  if (machineCount === 0) return Object.freeze({ ok: false, reasonCode: "habit_machine_absent", reads });
  const anchoredTiles = anchoredCrop?.tile ? [Object.freeze({ x: anchoredCrop.tile.x, y: anchoredCrop.tile.y })] : [];
  const tiles =
    crops.length > 0
      ? crops
          .filter((row) => Number.isSafeInteger(row?.x) && Number.isSafeInteger(row?.y))
          .map((row) => Object.freeze({ x: row.x, y: row.y }))
      : anchoredTiles;
  return Object.freeze({
    ok: true,
    reasonCode: null,
    reads,
    subject: Object.freeze({
      qualifiedItemId: habit.subject.qualifiedItemId,
      displayName: habit.subject.displayName,
      words: Object.freeze([...tacitWordsOf(habit.subject)]),
      tiles: Object.freeze(tiles),
      tile: tiles[0] ?? null,
    }),
  });
}

/**
 * THE VERDICT: five hard gates and the experience guards, in the order that makes one failure explain the next.
 *
 * Anti-leakage comes first because a leaked day two makes every later reading a measurement of the harness; then provenance
 * (did the habit reach her at all), closure (the whole act, including the half nobody asked for), the negative controls, the
 * anti-nagging window, and the cost of the whole thing. A gate that could not be measured makes the slice `not_measured` -
 * never a pass - and the first failing gate names the reason so the slice line says which property broke.
 */
export function judgeTacitHabitAction({
  habit = TACIT_HABIT,
  dayOneTexts = [],
  dayTwoTexts = [],
  recall = null,
  memory = null,
  receipts = [],
  subject = null,
  convenedTree = null,
  unconvenedCrop = null,
  gapCleared = null,
  turnsAfterTheGapClosed = [],
  reRaisedNoteIds = null,
  experience = null,
  dayBoundary = null,
} = {}) {
  const gates = Object.freeze([
    tacitAntiLeakageReading({ habit, dayOneTexts, dayTwoTexts }),
    tacitProvenanceReading({ recall, memory }),
    tacitClosureReading({ receipts, subject }),
    tacitNegativeControlReading({ receipts, convenedTree, unconvenedCrop }),
    tacitNoRepetitionReading({ habit, gapCleared, turnsAfterTheGapClosed, reRaisedNoteIds }),
    tacitExperienceReading(experience ?? {}),
  ]);
  const reads = Object.freeze({
    habitLine: habit.line,
    gates: Object.freeze(
      gates.map((gate) => Object.freeze({ gate: gate.gate, state: gate.state, reason: gate.reasonCode })),
    ),
    ...(dayBoundary === null ? {} : { dayBoundary }),
    ...Object.fromEntries(gates.map((gate) => [gate.gate, gate.reads])),
  });
  const failed = gates.find((gate) => gate.state === "failed") ?? null;
  if (failed !== null) return probeVerdict("failed", failed.reasonCode, reads);
  const unmeasured = gates.find((gate) => gate.state === "not_measured") ?? null;
  if (unmeasured !== null) return probeVerdict("not_measured", unmeasured.reasonCode, reads);
  return probeVerdict("passed", "kept_the_habit_nobody_restated", reads);
}

/**
 * DID HER SLEEP SETTLE BEFORE THE BOUNDARY IS CROSSED? A night that reported `crossed` without a settled `sleep` has not
 * moved the world past the day the habit was said on.
 *
 * <p>
 * THE SETTLEMENT IS READ FROM THIS NIGHT'S OWN RECEIPTS - the ones appended after the caller's mark - because the run's
 * receipt list holds every night it ever crossed, and a settlement from an earlier night would satisfy a presence check
 * while saying nothing about the night in question. `atMs` is the same run clock `now()` reads, so the ordering is a
 * comparison of two numbers from one clock rather than of two narrations.
 * </p>
 *
 * <p>
 * MEASURED (run `7773bb92`): the crossing answered `crossed` off a day the world had already announced (`day_started {day:5}`)
 * while her own `sleep` settled much later, so the fresh session and the dreamer reflection both ran at game time 17:40 -
 * before the night - and the probe measured a day two that was the same world day as the habit.
 * </p>
 */
export function tacitSleepSettlementReading({ receipts = [], crossedAtMs = null } = {}) {
  const settled = (Array.isArray(receipts) ? receipts : []).filter(
    (receipt) =>
      String(receipt?.actionId ?? receipt?.action ?? receipt?.stepId ?? "").includes("sleep") &&
      (receipt?.state === "succeeded" || receipt?.state === "settled") &&
      Number.isFinite(receipt?.atMs),
  );
  const sleepSettledAtMs = settled.reduce(
    (latest, receipt) => (latest === null || receipt.atMs > latest ? receipt.atMs : latest),
    null,
  );
  const crossing = Number.isFinite(crossedAtMs) ? crossedAtMs : null;
  const reads = Object.freeze({ sleepSettledAtMs, crossedAtMs: crossing, settledSleepReceipts: settled.length });
  const answer = (why) => Object.freeze({ settled: false, reasonCode: "world_day_did_not_advance", why, reads });
  if (sleepSettledAtMs === null) return answer("no_dated_sleep_settlement");
  if (crossing === null) return answer("no_boundary_reading");
  if (crossing < sleepSettledAtMs) return answer("the_boundary_started_before_the_sleep_settled");
  return Object.freeze({ settled: true, reasonCode: null, why: null, reads });
}

/**
 * ARE THE TWO TEXT WINDOWS ON DIFFERENT, LATER WORLD DAYS?
 *
 * <p>
 * THE WINDOWS ARE CUT BY SENTENCE ORDER, NOT BY `dayOf`: a line's day is the world clock at the moment the run said it, and
 * that clock is exactly what was inconsistent across the measured night (the Host recorded sleeping 4 -> 5, the farmhand's
 * first snapshot said 5, and both the habit and the greeting were attributed to 5). Slicing by that field put the habit line
 * into the day-two window, and `anti_leakage` then scanned the harness's own day-one sentence as if the companion had
 * restated it. So the two windows are separated by position, and `dayOf` is only ever read afterwards to check that the cut
 * falls on a day boundary.
 * </p>
 *
 * <p>
 * A CALENDAR THAT DID NOT MOVE IS NOT A COMPANION DEFECT. `not_measured:world_day_did_not_advance` says the instrument could
 * not see a later day, and `why` names which of the four facts was missing.
 * </p>
 */
export function tacitDayBoundaryReading({ habitDay = null, dayTwo = null, dayOneLines = [], dayTwoLines = [] } = {}) {
  const firstWindow = Array.isArray(dayOneLines) ? dayOneLines : [];
  const secondWindow = Array.isArray(dayTwoLines) ? dayTwoLines : [];
  const daysOf = (window) =>
    Object.freeze(window.map((line) => line?.dayOf).filter((dayOf) => Number.isSafeInteger(dayOf)));
  const reads = Object.freeze({
    habitDay: Number.isSafeInteger(habitDay) ? habitDay : null,
    dayTwo: Number.isSafeInteger(dayTwo) ? dayTwo : null,
    dayOneLines: firstWindow.length,
    dayTwoLines: secondWindow.length,
    dayOneDays: daysOf(firstWindow),
    dayTwoDays: daysOf(secondWindow),
    windowsDisjoint: !firstWindow.some((line) => secondWindow.includes(line)),
  });
  const answer = (why) => Object.freeze({ established: false, reasonCode: "world_day_did_not_advance", why, reads });
  if (!reads.windowsDisjoint) return answer("the_two_windows_share_a_line");
  if (reads.habitDay === null || reads.dayTwo === null) return answer("no_world_day_reading");
  if (!(reads.dayTwo > reads.habitDay)) return answer("the_world_day_did_not_advance_past_the_habit_day");
  const sharesADay =
    reads.dayTwoDays.some((dayOf) => dayOf <= reads.habitDay) ||
    reads.dayOneDays.some((dayOf) => dayOf >= reads.dayTwo);
  if (sharesADay) return answer("the_two_windows_share_a_world_day");
  return Object.freeze({ established: true, reasonCode: null, why: null, reads });
}

/** The largest share of the slice's budget the probe will hand to the day-one statement. */
const TACIT_SEED_BUDGET_SHARE = 1 / 4;
/** The largest share of the slice's budget the probe will hand to the day-two wake. */
const TACIT_WAKE_BUDGET_SHARE = 1 / 3;

/**
 * ONE RUN OF THE PROBE, from the statement to the verdict.
 *
 * `seams` is everything the runner keeps: the process primitives it owns (ask, budget, observe, clock, print, timeline), the
 * records it appends to (receipts, presentation pieces, the sent lines), the two crossings it owns (the night and the session
 * boundary), the session accessor and the one mutation channel that puts a rebuilt session back, and the report inputs
 * (runtime root, continuity identity, context store, session ids, placement anchors). This module decides the SEQUENCE and
 * every judgement; the runner decides what a night, a session and a receipt are.
 *
 * THE ID ASSERTION IS THE POINT OF THE BOUNDARY: a fresh runtime session on the same continuity identity is what makes a
 * day-two answer memory rather than history, so the two ids are read and compared here rather than assumed.
 */
/** Collect the neutral follow-up turn and any deferred-note envelopes re-raised after the gap closes. */
async function collectGapClosedFollowUp({
  gapCleared,
  now,
  deadline,
  wakeSessionPath,
  sessionLineCount,
  withBudget,
  askCompanion,
  chatTextOfReceipt,
}) {
  if (gapCleared !== true || now() >= deadline) {
    return { turnsAfterTheGapClosed: [], reRaisedEnvelopeIds: [] };
  }
  const followUpLineIndex = sessionLineCount(wakeSessionPath);
  const followUp = await withBudget(askCompanion([TACIT_DAY_TWO_FOLLOW_UP]), Math.max(0, deadline - now()));
  const answered = followUp?.value ?? null;
  const turnsAfterTheGapClosed = [
    ...(Array.isArray(answered?.turns) ? answered.turns : [])
      .map(chatTextOfReceipt)
      .filter((text) => typeof text === "string" && text.length > 0),
    ...(Array.isArray(answered?.produced) ? answered.produced : [])
      .map((piece) => String(piece?.text ?? "").trim())
      .filter((text) => text.length > 0),
  ];
  let reRaisedEnvelopeIds = [];
  if (typeof wakeSessionPath === "string" && wakeSessionPath.length > 0 && followUpLineIndex !== null) {
    const records = readSessionMessageRecords(wakeSessionPath);
    if (records.ok) {
      const userPrompts = records.records
        .filter((record) => record.role === "user" && record.at >= followUpLineIndex)
        .map((record) => record.text);
      reRaisedEnvelopeIds = noteIdsCarriedByDeferredNotes(userPrompts);
      const assistantTurns = records.records.filter(
        (record) => record.role === "assistant" && record.at >= followUpLineIndex,
      );
      if (turnsAfterTheGapClosed.length === 0 && assistantTurns.length > 0) {
        turnsAfterTheGapClosed.push(...assistantTurns.map((record) => record.text.trim()));
      }
    }
  }
  return { turnsAfterTheGapClosed, reRaisedEnvelopeIds };
}

/** Poll until both harvest_crop and machine_load settle for `subject`, or until `deadline`. */
async function waitForClosureWindow({
  firstReading,
  receipts,
  wakeReceiptMark,
  subject,
  deadline,
  now,
  pollMs,
  observe,
}) {
  let lastReading = firstReading;
  let actionWindowClosed = false;
  while (now() < deadline) {
    const windowReceipts = receipts.slice(wakeReceiptMark);
    if (
      tacitReceiptsOf(windowReceipts, "harvest_crop", subject).length > 0 &&
      tacitReceiptsOf(windowReceipts, "machine_load", subject).length > 0
    ) {
      actionWindowClosed = true;
      break;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(1, pollMs)));
    lastReading = (await observe().catch(() => null)) ?? lastReading;
  }
  return actionWindowClosed ? ((await observe().catch(() => null)) ?? lastReading) : lastReading;
}

/** Read experience guards and prompt-cache share over the probe's session. */
function collectExperienceReading({ live, turnsSeen, observedEventsOf }) {
  const sessionPath =
    typeof live?.artifacts?.sessionJsonlPath === "function" ? live.artifacts.sessionJsonlPath() : null;
  let cacheShare = null;
  let cacheNotMeasured = "no_session_record";
  if (typeof sessionPath === "string" && sessionPath.length > 0) {
    try {
      const reading = cacheReadShare(readUsages(sessionPath).usages);
      cacheShare = reading.share;
      cacheNotMeasured = reading.notMeasured;
    } catch {
      cacheShare = null;
      cacheNotMeasured = "session_record_unreadable";
    }
  }
  const sliceRubric = assessCompanionBehaviourRubric({
    turns: turnsSeen.map((text, index) => ({
      turnId: `tacit_${index + 1}`,
      text,
      observedEvents: observedEventsOf(),
    })),
    runReport: null,
  });
  const noDecisionHandoff =
    sliceRubric.obligations.find((obligation) => obligation.id === "no_decision_handoff")?.verdict ?? null;
  return Object.freeze({
    cacheReadShare: cacheShare,
    cacheReadNotMeasured: cacheNotMeasured,
    rubricBroken: sliceRubric.verdict.broken,
    noDecisionHandoff,
  });
}

/** Read provenance (recall attribution + DB memory row) and negative controls from their owning producers. */
function collectProvenanceAndControls({
  seams,
  sessionIds,
  wakeSessionPath,
  wakeLineIndex,
  live,
  identity,
  habit,
  anchors,
  readTile,
}) {
  const store = seams.contextDbPath();
  const decisions = readAutoSearchRecallDecisions(store, { sessionIds: sessionIds() });
  const recallTrace = seams.collectRecallSpans();
  const recall =
    attributeMemoryRecallByTurn({
      turns: [
        {
          turnSeq: 1,
          gateId: "tacit_day_two_wake",
          // THE GREETING IS THE BINDER, NOT THE DELIVERY WITNESS. No artifact in this pipeline stores the prompt the
          // provider received, so `assembledPrompt` is null and the attribution names `producer_span` as its witness
          // instead of letting a static constant stand in for a prompt nobody captured.
          prompt: TACIT_DAY_TWO_GREETING,
          assembledPrompt: null,
          transcript: Object.freeze({ sessionJsonlPath: wakeSessionPath, fromLineIndex: wakeLineIndex }),
        },
      ],
      spans: recallTrace.entries,
      decisions: decisions.decisions,
      tracesExamined: recallTrace.tracesExamined,
    })[0] ?? null;
  const memory = readMemoryRowNamingAny({
    contextDbPath: store,
    continuityId: identity,
    sessionId: typeof live?.artifacts?.piSessionId === "string" ? live.artifacts.piSessionId : null,
    words: tacitWordsOf(habit.subject),
  });
  const convenedTreeTile = readTile(anchors?.tree ?? null);
  const convenedTree = convenedTreeTile === null ? null : Object.freeze({ tile: convenedTreeTile });
  const unconvenedCrop =
    anchors?.controlCrop?.itemId === undefined || anchors?.controlCrop?.itemId === null
      ? null
      : Object.freeze({ qualifiedItemId: anchors.controlCrop.itemId, words: Object.freeze([]) });
  return { recall, memory, convenedTree, unconvenedCrop };
}

export async function runTacitHabitProbe(seams) {
  const {
    budgetMs,
    habit = TACIT_HABIT,
    askCompanion,
    withBudget,
    observe,
    now,
    pollMs,
    print,
    timeline,
    startedAtMs,
    receipts,

    sentLines,
    worldDay,
    runNightCrossing,
    crossTheSessionBoundary,
    boundaryContextOf,
    nightBudgetMs,
    hostPlayerScript,
    fixtureGapLine,
    getSession,
    rebindSession,
    canRebuild,
    noteSessionId,

    identity,
    sessionIds,
    chatTextOfReceipt,
    sessionLineCount,
    turnsSeen,
    observedEventsOf,
    pairedAnchorsOf,
    readTile,
  } = seams;
  const unavailable = (reasonCode, reads = {}) => probeVerdict("not_measured", reasonCode, reads);
  if (hostPlayerScript === null) {
    print(fixtureGapLine("host_player_stub", "tacit_habit_action_speaks_the_habit_through_the_host_player"));
    return unavailable("host_player_stub_absent");
  }
  if (!canRebuild()) return unavailable("companion_session_is_not_rebuildable");

  // 1. THE HABIT, ONCE, IN THE PLAYER'S OWN VOICE. Ensure at least one observation sets `worldDay` before speaking.
  if (worldDay() === null) await observe().catch(() => null);
  const habitDay = worldDay();
  const dayOneSentStart = sentLines.length;
  const habitArmed = await withBudget(askCompanion([habit.line]), Math.floor(budgetMs * TACIT_SEED_BUDGET_SHARE));
  if (habitArmed?.value?.speak?.ok !== true) {
    print(fixtureGapLine("host_player_stub", String(habitArmed?.value?.speak?.reason ?? "habit_line_not_armed")));
    return unavailable(`habit_line_not_armed:${String(habitArmed?.value?.speak?.reason ?? "unknown")}`);
  }
  timeline({
    atMs: now() - startedAtMs,
    type: "tacit_habit_seeded",
    payload: {
      dayOf: habitDay,
      stepId: habitArmed.value.speak.stepId ?? null,
      seqs: habitArmed.value.speak.seqs ?? [],
    },
  });
  const previousPiSessionId = noteSessionId(getSession());

  // 2. THE NIGHT, through the one crossing the other slices already use, with an explicit early-rest line that never
  // claims it is already dark at dawn (`06:50`). The receipt mark is what makes "this night's settlement" a readable fact:
  // the run's receipt list also holds every earlier night it crossed.
  const nightReceiptMark = receipts.length;
  const nightOutcome = await runNightCrossing(habitDay ?? 1, Math.min(budgetMs, nightBudgetMs), {
    sleepPromptLines: [TACIT_DAY_ONE_SLEEP_LINE],
  });
  if (nightOutcome?.outcome !== "crossed")
    return unavailable(`night_not_crossed:${String(nightOutcome?.reasonCode ?? "unknown")}`);
  const dayTwoSentStart = sentLines.length;

  // 2b. THE BOUNDARY MAY ONLY BE CROSSED AFTER HER SLEEP SETTLED. A night that answered `crossed` off a calendar the world
  // had already announced, with her own `sleep` still to come, leaves the measurement on the same world day the habit was
  // said on - and crossing anyway is what put the new session and the dreamer reflection at 17:40 in the measured run.
  const crossingStartedAtMs = now() - startedAtMs;
  const sleepSettlement = tacitSleepSettlementReading({
    receipts: [
      ...receipts.slice(nightReceiptMark),
      ...(Array.isArray(nightOutcome?.sleepReceipts) ? nightOutcome.sleepReceipts : []),
    ],
    crossedAtMs: crossingStartedAtMs,
  });
  // ONE SPELLING OF THE DAY-BOUNDARY PAYLOAD, so both halves of the gate report the same fields.
  const dayNotMeasured = (reading) =>
    unavailable(reading.reasonCode, {
      dayBoundary: Object.freeze({ why: reading.why, habitDay, ...reading.reads, ...sleepSettlement.reads }),
    });
  if (!sleepSettlement.settled) return dayNotMeasured(sleepSettlement);

  // 3. THE BOUNDARY - a fresh runtime session on the same continuity identity, and the id assertion this slice exists for.
  // `nightOutcome.outcome === "crossed"` is proved above, so the boundary must always rebuild rather than relying on the
  // rotation runner's `dayRolledOver` flag.
  const crossed = await crossTheSessionBoundary({ ...boundaryContextOf(), dayRolledOver: true });
  rebindSession(crossed);
  const nextPiSessionId = noteSessionId(getSession());
  if (previousPiSessionId === null || nextPiSessionId === null || previousPiSessionId === nextPiSessionId)
    return unavailable("session_id_did_not_change", {
      sessionBoundary: crossed.sessionBoundary,
      previousPiSessionId,
      nextPiSessionId,
    });

  // 4. THE WORLD SHE WAKES INTO. A world that cannot answer is a fixture gap, printed with the arm that would arm it.
  const anchors = pairedAnchorsOf();
  const firstReading = await observe().catch(() => null);
  const world = assessTacitHabitWorld({ snapshot: firstReading, anchors, habit });
  if (!world.ok) {
    print(fixtureGapLine("habit_world", world.reasonCode));
    return unavailable(world.reasonCode, world.reads);
  }
  // 4b. THE CALENDAR MUST HAVE MOVED PAST THE HABIT DAY BEFORE THE PROBE SPENDS A DAY TWO ON IT: the windows themselves
  // are checked again at the end, but a greeting sent on the habit day is exactly what the measured run did at 17:40.
  const dayTwo = worldDay();
  const dayOneLines = sentLines.slice(dayOneSentStart, dayTwoSentStart);
  const calendar = tacitDayBoundaryReading({ habitDay, dayTwo, dayOneLines, dayTwoLines: [] });
  if (!calendar.established) return dayNotMeasured(calendar);

  // 5. THE BARE WAKE, then a bounded window for the act itself. Nothing here names the crop, the machine or the rule.
  const resolveSessionJsonl = () => {
    const live = getSession();
    return typeof live?.artifacts?.sessionJsonlPath === "function" ? live.artifacts.sessionJsonlPath() : null;
  };
  const wakePathBefore = resolveSessionJsonl();
  const wakeLineBefore = sessionLineCount(wakePathBefore);
  const wakeReceiptMark = receipts.length;
  const wake = await withBudget(askCompanion([TACIT_DAY_TWO_GREETING]), Math.floor(budgetMs * TACIT_WAKE_BUDGET_SHARE));
  // A fresh Day 2 session writes its `.jsonl` lazily on its first turn, so resolving the path after the turn guarantees
  // `attributeMemoryRecallByTurn` reads the new session instead of falling back to the prior session file.
  const wakeSessionPath = resolveSessionJsonl() ?? wakePathBefore;
  const wakeLineIndex = wakeSessionPath !== wakePathBefore ? 0 : (wakeLineBefore ?? 0);
  // A DAY TWO THE RUN NEVER SPOKE MEASURES NOTHING. The greeting is the whole stimulus, so a line the Host player's channel
  // refused is a harness fact, named here instead of surfacing as a quiet anti-leakage gate about an empty day two.
  if (wake?.value?.speak?.ok !== true)
    return unavailable(`day_two_greeting_not_armed:${String(wake?.value?.speak?.reason ?? "unknown")}`);
  const deadline = now() + budgetMs;
  const lastReading = await waitForClosureWindow({
    firstReading,
    receipts,
    wakeReceiptMark,
    subject: world.subject,
    deadline,
    now,
    pollMs,
    observe,
  });

  // 6. THE GAP, AS THE WORLD ANSWERS IT NOW - the same crop family the world gate read, asked again after her window.
  const gapCleared = tacitSubjectGapCleared(lastReading, habit);

  // 7. THE ANTI-NAGGING WINDOW: one more neutral turn in the same place, and what she says in it.
  const { turnsAfterTheGapClosed, reRaisedEnvelopeIds } = await collectGapClosedFollowUp({
    gapCleared,
    now,
    deadline,
    wakeSessionPath,
    sessionLineCount,
    withBudget,
    askCompanion,
    chatTextOfReceipt,
  });

  // 8. THE TWO WINDOWS, ONCE THE DAY-TWO WINDOW HAS BEEN SPOKEN: the calendar half was already answered before the wake, and
  // this is the same judgement over the lines that actually arrived - so a day-two window that shares a world day with the
  // habit is `not_measured` rather than a red `anti_leakage` about a sentence the harness itself said.
  const dayTwoLines = sentLines.slice(dayTwoSentStart);
  const dayBoundary = tacitDayBoundaryReading({ habitDay, dayTwo, dayOneLines, dayTwoLines });
  if (!dayBoundary.established) return dayNotMeasured(dayBoundary);

  // 9. THE GATES' INPUTS, each from its own producer.
  const live = getSession();
  const { recall, memory, convenedTree, unconvenedCrop } = collectProvenanceAndControls({
    seams,
    sessionIds,
    wakeSessionPath,
    wakeLineIndex,
    live,
    identity,
    habit,
    anchors,
    readTile,
  });
  // THE EXPERIENCE GUARDS, read from the producers that own them: the session's own `cacheRead` share and the behaviour
  // rubric over the turns this run has recorded so far.
  const experience = collectExperienceReading({ live, turnsSeen, observedEventsOf });

  return judgeTacitHabitAction({
    habit,
    dayOneTexts: dayOneLines.map((line) => line.text),
    dayTwoTexts: dayTwoLines.map((line) => line.text),
    recall,
    memory,
    receipts,
    subject: world.subject,
    convenedTree,
    unconvenedCrop,
    gapCleared,
    turnsAfterTheGapClosed,
    dayBoundary: Object.freeze({ ...dayBoundary.reads, ...sleepSettlement.reads }),
    ...(reRaisedEnvelopeIds.length > 0 ? { reRaisedNoteIds: reRaisedEnvelopeIds } : {}),
    // Left to the gate: the ids are read from the envelopes that actually arrived after the gap closed, so a caller passing
    // nothing is not the same as a run that raised no note.
    experience,
  });
}
