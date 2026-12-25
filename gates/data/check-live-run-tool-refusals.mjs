// red-proof: history the live-run roots in `.live-runs` - `2026-11-09T07-25-10-632Z-multiday_routine` settles three plans
// `partial` after dropping `plant_seed` steps whose `reasonCode` the model never saw, `2026-11-18T14-41-27-250Z-multiday_routine`
// refuses `observation_selection_unknown_kind:warps` to a model asking what it can see, and 2,394 `stardew_search_interactions`
// answers in the same tree carry `{actions: []}` - none of which the seven-string, consecutive-refusal gate that this file
// replaced could see. `multiplayer-loop-cf23f2ae` reads `tool_call_error 1` where Pi's own `validateToolArguments` had
// refused `stardew_observe`'s `select.0.limit` before `execute`: no tool ran, so no tool threw, and the split below (and
// its two `--self-check` directions) reads red on that record before it draws the line. `multiplayer-loop-8c2aa04d` (round
// 28) read `dropped_steps 11 vs limit 0` for a plan that named all eleven as `n17:plant_seed@46,23:plan_script_...`: the
// count was a receipt-shaped complaint about steps that never executed, which no receipt can ever answer.
// source-invariant: a run's own `sessions/*.jsonl` are read as the Host wrote them, and the friction in them is read by
// `tools/lib/host-tool-friction.mjs` - the one parser the run summary, the blind eval and the offline miner also read. This
// gate names no reason-code vocabulary of its own: it classifies every code by prefix and reports what does not fit. The
// ONE THING it reads itself is the plan answer's `dropped[]` account (`droppedStepAccount`): whether a dropped step is
// ADDRESSED is a property of the sentence, which the count in `planWork.droppedSteps` cannot carry.
// source-expiry: retire this gate's own walk when a finished run's `capture-summary.json` (which already carries the same
// `hostToolFriction` reading) is the artifact every reader opens - then the gate reads the summary, not the sessions.
/**
 * THE RUN'S HOST-TOOL FRICTION BILL.
 *
 * <p>
 * `check-live-run-tool-loop.mjs` reads `execution_receipt`s, i.e. what the world did. A Host-side tool that refuses never
 * reaches the world, so it leaves no receipt and no timeline line. The failures that stop inside the tool layer are:
 * </p>
 *
 * <ul>
 *   <li>a plan REFUSED by the compiler (`plan_script_empty_no_builder_call`, `plan_script_argument_not_canonical:...`);</li>
 *   <li>a plan settled PARTIAL, some steps dropped and the rest executed - the model is told its plan ran, and a dropped
 *       step it cannot name is work that appears in no receipt and no answer;</li>
 *   <li>a tool call that REFUSED (`observation_selection_unknown_kind:warps`, `active_plan_in_flight:...`);</li>
 *   <li>a call the HARNESS refused on its schema, before any tool ran - the model put a legal argument in an illegal
 *       place and read a validator report instead of the refusal sentence we wrote for that key;</li>
 *   <li>a discovery query answered with nothing;</li>
 *   <li>a call repeated with identical arguments after it already failed.</li>
 * </ul>
 *
 * <p>
 * WHAT WENT WRONG BEFORE. The gate this replaces held a hand-written list of seven refusal codes and failed only on three
 * CONSECUTIVE refusals of one tool. Over the real runs in this checkout that missed almost everything that repeats: a
 * partial plan is not a refusal at all, `active_plan_in_flight` and the resource-budget codes were not in the list, and a
 * chain broken by any success reset the counter. Two hand-maintained vocabularies - the codes and the loop shape - cannot
 * track a compiler whose codes grow with every action it learns.
 * </p>
 *
 * <p>
 * WHAT THIS COUNTS. Whatever `summarizeHostToolFriction` says about each session record under the run root, unioned by
 * `unionHostToolFriction`. The families below are PREFIX rules, not a list: a code this file has never seen lands in the
 * family its own prefix names (`plan_script_*`, `observation_selection_*`, ...), and a code outside every prefix is
 * reported under `unclassified` rather than dropped. Every threshold is zero, and each says why in `FRICTION_FINDINGS`.
 * </p>
 *
 * <p>
 * THE ONE POPULATION THIS GATE BUILDS ITSELF. `dropped_steps` cannot be a count, because what is wrong with a dropped step
 * is not that it was dropped: it is that nothing anywhere says WHICH step it was. The compiler settles a plan `partial`,
 * executes the rest and renders each dropped call into the answer (`n17:plant_seed@46,23:plan_script_tile_sown_twice:...`,
 * `planCallAccount` in `body-program-script-account.ts`), so the question the answer can settle is whether every counted
 * step is ADDRESSED there - a node of its own and its own refusal code - or only totalled. A step that exists only as a
 * number is the one the model cannot look up, retry, or report, so `dropped_steps` counts the UNNAMED steps and
 * `droppedStepAccount` reads them off the answers the run wrote. The count it is matched against stays
 * `planWork.droppedSteps`, and the two disagreeing is itself a finding: two readers of one answer cannot both be right
 * about how many steps it dropped.
 * </p>
 *
 * <p>
 * WHAT IT DOES NOT DO. It does not judge whether the model should have retried or whether the tool's refusal was correct:
 * one refused call can be the right answer. The finding is the BILL - how many calls the run spent learning nothing - and
 * the Top 3 reason codes print on every run, green or red, so a reader of a passing run still learns where the model
 * stumbled.
 * </p>
 */

export const gateDeclaration = {
  id: "check-live-run-tool-refusals",
  domain: "data",
  tier: "l2",
  kind: "contract",
};

import { readdirSync } from "node:fs";
import { join } from "node:path";

import {
  rankReasonCodes,
  summarizeHostToolFriction,
  summarizeHostToolFrictionFromEntries,
  TOOL_ARGUMENTS_REJECTED_BY_SCHEMA,
  unionHostToolFriction,
} from "../../tools/lib/host-tool-friction.mjs";
import { readSessionEntries, toolResultPayload } from "../../tools/lib/session-jsonl.mjs";

/**
 * Every `sessions/*.jsonl` under a run root, found by walking rather than by name.
 *
 * <p>
 * ON WINDOWS THE WALK HAS TO SURVIVE LONG PATHS. A run root is already deep
 * (`<dir>/multiplayer-loop-<uuid>/runtime-root/contexts/<64 hex>/surface-sessions/<surface>/sessions/<file>.jsonl`) and the
 * default `MAX_PATH` limit makes `readdirSync` throw `ENOENT` on the deepest directory - MEASURED 2026-12-07: the bill read
 * `0 session file(s)` for a finished run whose transcripts were right there, so the model's own looks were reported as
 * `not_measured` while 50 of them sat on disk. The extended-length prefix is the fix; a directory that still cannot be read is
 * counted as `unreadable` rather than silently treated as empty.
 * </p>
 */
export function sessionFiles(root) {
  const found = [];
  const unreadable = [];
  const read = (directory) => {
    try {
      return readdirSync(directory, { withFileTypes: true });
    } catch {
      try {
        return readdirSync(`\\\\?\\${directory}`, { withFileTypes: true });
      } catch {
        unreadable.push(directory);
        return [];
      }
    }
  };
  const walk = (directory) => {
    for (const entry of read(directory)) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith(".jsonl") && directory.endsWith("sessions")) found.push(path);
    }
  };
  walk(root);
  found.sort();
  if (unreadable.length > 0) found.unreadable = unreadable;
  return found;
}

/** The number a step is spelled by in an answer's account, in the answer's own spelling (`planStepName`: `n05`). */
function stepNumber(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? `n${String(value).padStart(2, "0")}` : null;
}

const STEP_ID_FIELDS = Object.freeze(["nodeId", "stepId"]);
const STEP_NUMBER_FIELDS = Object.freeze(["call", "node", "index", "step"]);
const STEP_CODE_FIELDS = Object.freeze(["reasonCode", "code", "reason"]);

/**
 * Whether one entry of a plan answer's `dropped[]` ADDRESSES its step: a node of its own and its own refusal code.
 *
 * <p>
 * THE TWO SHAPES THE COMPILER HAS PUBLISHED. The current one is a string, `n17:plant_seed@46,23:plan_script_tile_sown_twice:...`
 * (node, the step as a receipt names it, then the code); the older one is the same rendering without the middle part,
 * `n05:plan_script_argument_not_canonical:harvest_crop.expectedQualifiedItemId:got:missing`, and the older-still one is
 * an object, `{call, actionId, reasonCode}`. All three address a step; a bare total addresses none. So the test is
 * STRUCTURAL and vocabulary-free: a string needs a node and two more `:`-separated parts (whichever of them is the action
 * and whichever the code), an object needs a numbered call and a non-empty code field. A string that is only a code
 * (`plan_script_tile_sown_twice:seedTargets:52,32:sown_by=n01`) names no step, which is the defect this reads.
 * </p>
 */
function stepAddress(entry) {
  if (entry !== null && typeof entry === "object") {
    const node =
      STEP_NUMBER_FIELDS.map((field) => stepNumber(entry[field])).find((value) => value !== null) ??
      STEP_ID_FIELDS.map((field) => entry[field]).find((value) => typeof value === "string" && value.length > 0) ??
      null;
    const code =
      STEP_CODE_FIELDS.map((field) => entry[field]).find((value) => typeof value === "string" && value.length > 0) ??
      null;
    return Object.freeze({ node, code });
  }
  const text = typeof entry === "string" ? entry : "";
  const digits = /^n(?<digits>\d+):/u.exec(text)?.groups.digits ?? null;
  const rest = digits === null ? "" : text.slice(text.indexOf(":") + 1);
  return Object.freeze({
    node: digits === null ? null : `n${digits}`,
    code: /^[^:]+:\S/u.test(rest) ? rest : null,
  });
}

/** Whether a plan answer settled `partial` - the three verdict fields `recordPlanOutcome` reads before it counts a drop. */
function settledPartially(payload) {
  if (payload.accepted === false || payload.submitted === "rejected" || payload.planStatus === "refused") return false;
  const listed = Array.isArray(payload.dropped) ? payload.dropped.length : 0;
  const counted = typeof payload.droppedCount === "number" ? payload.droppedCount : listed;
  return counted > 0 || payload.planStatus === "partial";
}

/** The payload of a tool result, read in the precedence the shared parser reads it: its own `details`, then its text. */
function answerPayload(message) {
  if (message?.details !== null && typeof message?.details === "object") return message.details;
  return toolResultPayload(message);
}

/**
 * Every dropped step one session record's plan answers counted, and how many of them the answers ADDRESSED.
 *
 * <p>
 * The population is the answer's own arithmetic: `droppedCount` is what the compiler says it dropped, `dropped` is what
 * it rendered (`droppedOmitted: droppedCount - dropped.length` is the producer's own name for the difference). A step
 * among the first `min(listed, counted)` entries that `stepAddress` can name is NAMED; every other counted step is
 * reported under the reason it is silent - `dropped_step_unnamed:<node>` when the answer names the step but not its code,
 * `dropped_step_unnamed:unidentified` when nothing in the answer says which step it was (an entry with no node, or a step
 * the answer only counted). `drift` is `null` here because a disagreement is a fact about TWO readers of the answer, and
 * only `droppedStepsOf` holds both.
 * </p>
 */
export function droppedStepAccount(entries) {
  const codes = {};
  let examined = 0;
  let named = 0;
  const silent = (code) => {
    codes[code] = (codes[code] ?? 0) + 1;
  };
  for (const entry of entries) {
    const message = entry?.type === "message" ? entry.message : null;
    if (message?.role !== "toolResult") continue;
    const payload = answerPayload(message);
    if (payload === null || !settledPartially(payload)) continue;
    const listed = Array.isArray(payload.dropped) ? payload.dropped : [];
    const counted = Math.max(0, typeof payload.droppedCount === "number" ? payload.droppedCount : listed.length);
    const present = Math.min(listed.length, counted);
    examined += counted;
    for (let index = 0; index < present; index += 1) {
      const address = stepAddress(listed[index]);
      if (address.node !== null && address.code !== null) {
        named += 1;
        continue;
      }
      silent(`dropped_step_unnamed:${address.node ?? "unidentified"}`);
    }
    for (let index = present; index < counted; index += 1) silent("dropped_step_unnamed:unidentified");
  }
  return Object.freeze({ examined, named, codes: Object.freeze(codes), drift: null });
}

/**
 * The run's whole drop account, plus the one disagreement that can hide a step: the answers and the parser counting a
 * different number of dropped steps.
 *
 * <p>
 * The parser's `planWork.droppedSteps` is the population this finding has always been held to, and the account above
 * reads the same answers for the same settlement rule. When the two totals differ, one of the two readers is silent about
 * at least one dropped step, and which one it is cannot be settled from here - so the finding fails and names both
 * numbers rather than trusting either.
 * </p>
 */
function droppedStepsOf(files, reading) {
  const codes = {};
  let examined = 0;
  let named = 0;
  for (const path of files) {
    let entries;
    try {
      entries = readSessionEntries(path);
    } catch {
      continue;
    }
    const one = droppedStepAccount(entries);
    examined += one.examined;
    named += one.named;
    for (const [code, count] of Object.entries(one.codes)) codes[code] = (codes[code] ?? 0) + count;
  }
  const counted = reading.planWork.droppedSteps;
  const drift =
    examined === counted ? null : `dropped_step_population_drift:answers_${String(examined)}:parser_${String(counted)}`;
  if (drift !== null) codes[drift] = (codes[drift] ?? 0) + 1;
  return Object.freeze({ examined, named, codes: Object.freeze(codes), drift });
}

/**
 * The reason-code families, each decided by the code's own PREFIX - never by an enumeration of today's codes.
 *
 * <p>
 * Order decides the family when two prefixes match: `plan_script_exceeds_the_seeds_held` is a RESOURCE refusal, not
 * an ordinary compiler argument error, so that prefix is tested before `plan_script_`. `unclassified` matches
 * everything and is last, so a code from a family nobody has named yet is still counted, printed and failed on rather
 * than being silently skipped by a list that does not contain it.
 * </p>
 */
export const REASON_FAMILIES = Object.freeze([
  Object.freeze({
    id: "active_plan_in_flight",
    matches: /^active_plan_in_flight/u,
    why:
      "the plan was refused because another one is still running (`...:pass_stopActive_true_to_replace`), so nothing about the " +
      "script was wrong and the refusal does not say when to retry. Zero: an answer the model can neither fix nor schedule " +
      "is a turn spent waiting, and the ledger asked for it 129 times in the multiplayer roots on this machine.",
  }),
  Object.freeze({
    id: "resource_over_budget",
    matches: /^plan_script_(?:exceeds_|not_enough_)/u,
    why:
      "the plan asked for more seeds, water or money than the inventory holds (`exceeds_the_seeds_held:(O)472:planned=53:held=48`, " +
      "`not_enough_water:planned=60:held=40`), so a step was dropped or the plan refused and the model must re-derive what it " +
      "actually has. Zero: the inventory was in the snapshot it just read, so the number is a planning bug with a known fix.",
  }),
  Object.freeze({
    id: "observation_selection",
    matches: /^observation_selection_/u,
    why:
      "the model asked to observe a family the snapshot never publishes (`warps`, `rockTargets`, `npcs`, `toolSlots`), i.e. it is " +
      "guessing at the shape of the world; the refusal does list the families that do exist, and only sometimes. Zero: one " +
      "invented family sends every later selection the same way.",
  }),
  Object.freeze({
    id: TOOL_ARGUMENTS_REJECTED_BY_SCHEMA,
    matches: new RegExp(`^${TOOL_ARGUMENTS_REJECTED_BY_SCHEMA}`, "u"),
    why:
      "the harness refused the call's ARGUMENTS before the tool ran: Pi validates every call against the tool's own closed " +
      "`parameters` inside its agent loop and `execute` never starts, so the model is handed a validator report about the " +
      "shape of its JSON (`select.0.limit: schema is false`, `select.0: must not have additional properties`) instead of " +
      "an answer. MEASURED 2026-12-11 on `multiplayer-loop-cf23f2ae` (1 call, `stardew_observe`): `limit` was written " +
      "inside a `select` item when it is a top-level argument of the call. `stardew_observe` HAS our own sentence for that " +
      "exact key - `observation_selection_unknown_key:select.limit`, naming the keys a condition does accept - and this call " +
      "never reached the reader that says it, because the schema spoke first. Zero, because this shape is not the tool throwing " +
      "and not a refusal the model can act on either - nothing touched the world, a turn went by, and the correction we " +
      "already wrote never arrived. The fix is a decision about where the argument legal to the model lives (or a schema " +
      "that no longer refuses what our own reader would answer), which is why it is counted apart from both.",
  }),
  Object.freeze({
    id: "tool_call_error",
    matches: /^tool_call_error$/u,
    why:
      "the tool threw instead of answering, so the model received a failure with no decisive next step. Zero: an exception is a " +
      "defect in the tool rather than a mistake the model can learn from, and one is enough for the run to pay for a retry " +
      "(28,195 in the ladder rounds on this checkout, the largest single family in the whole population). A tool that answered " +
      "`isError: true` with a bare text and no reason code of its own lands here too: Pi hands both back as the same result " +
      "shape, so no reader can tell that arm from a throw.",
  }),
  Object.freeze({
    id: "plan_script",
    matches: /^plan_script_/u,
    why:
      "the compiler refused the script the model wrote - unknown, missing or non-canonical argument, empty plan, a thrown " +
      "script - so the model must rewrite it blind. Zero: each refusal is a model turn that changed nothing in the world.",
  }),
  Object.freeze({
    id: "unclassified",
    matches: /^/u,
    why:
      "a reason code outside every family above - still a refused call, and named here rather than skipped: this is where a new " +
      "family shows up until someone gives it a prefix (`tool_refused_unspecified`, `plan_snapshot_unavailable`, " +
      "`plan_cap_exceeded:*`). Zero, for the same reason as the rest.",
  }),
]);

/**
 * Every finding this gate reports, with the number it is compared against and why that number is the number.
 *
 * <p>
 * Each hook reads one `{reading, families, drops}` context: `observed` is what was counted, `codes` the counts it is
 * printed from, and `population` (optional) the number of opportunities a zero would be measured against - a run that made
 * no discovery call has not measured "no query matched", and says `not_measured` instead of a green zero.
 * </p>
 */
export const FRICTION_FINDINGS = Object.freeze([
  Object.freeze({
    id: "dropped_steps",
    limit: 0,
    why:
      "a plan the compiler settles `partial` executes the rest and counts the steps it dropped, and a step the answer only " +
      "COUNTS is invisible twice: no receipt exists for work that never started, and the model that asked for it cannot look " +
      "it up, retry it or report it. MEASURED over the live-run roots in this checkout: 1,476 partial plans dropped 3,474 " +
      "steps. MEASURED 2026-12-12 on `multiplayer-loop-8c2aa04d`, the first run whose compiler renders each dropped call as " +
      "`n17:plant_seed@46,23:plan_script_tile_sown_twice:...`: eleven steps, eleven addressed, nothing silent - where the " +
      "count alone read eleven. Zero, because every dropped step is work the player asked for and did not get, and the " +
      "answer is the only place the run can say which work that was.",
    observed: ({ drops }) => (drops === null ? 0 : drops.examined - drops.named + (drops.drift ? 1 : 0)),
    codes: ({ drops }) => drops?.codes ?? {},
    population: ({ drops }) => (drops === null ? 0 : 1),
  }),
  Object.freeze({
    id: "repeated_calls",
    limit: 0,
    why:
      "the same tool called again with identical arguments after it already failed: the model was given no new information " +
      "and could not have expected a different answer. MEASURED over the same roots: 4,257 such retries. Zero, because a " +
      "retry that carries no information is pure wall-clock.",
    observed: ({ reading }) => reading.repeatedCalls.count,
  }),
  Object.freeze({
    id: "zero_match_discovery",
    limit: 0,
    why:
      "a discovery query answered with an empty interaction list: the model asked what it could do here and was told " +
      "nothing, so its next call is a guess. MEASURED over the same roots: 2,394 `stardew_search_interactions` answers " +
      "carrying `{actions: []}`. Zero, because an empty answer costs a full round trip and buys no information.",
    observed: ({ reading }) => reading.discovery.zeroMatchCount,
    population: ({ reading }) => reading.discovery.calls,
  }),
  Object.freeze({
    id: "turn_errors",
    limit: 0,
    why:
      'an assistant turn ended with `stopReason: "error"`, so it executed no tool at all and the run spent its clock on nothing: the ' +
      "runtime wrote the reason down and every friction reading said zero, because only `toolCall` parts were counted. MEASURED " +
      "2026-12-10: `action_policy_catalogue_not_installed` ended 11 turns in `337333d7`, 15 in `36a999cc`, 16 in `a5a59ddf` and 26 " +
      "in `86d47ab2` - minutes of the game day per run, invisible in the report. Zero, because a turn that dies is not a turn that " +
      "decided anything.",
    observed: ({ reading }) => reading.turnErrors?.count ?? 0,
  }),
  ...REASON_FAMILIES.map((family) =>
    Object.freeze({
      id: family.id,
      limit: 0,
      why: family.why,
      codes: ({ families }) => families[family.id]?.codes ?? {},
      observed: ({ families }) => families[family.id]?.count ?? 0,
    }),
  ),
]);

/** The reason each count map is ranked for the reader, in the order the lines print. */
const TOP_MAPS = Object.freeze([
  Object.freeze({ id: "refusalReasons", of: (reading) => reading.planWork.refusalReasonCounts }),
  Object.freeze({ id: "droppedReasons", of: (reading) => reading.planWork.droppedReasonCounts }),
  Object.freeze({ id: "toolRefusalReasons", of: (reading) => reading.toolRefusals.reasonCounts }),
  Object.freeze({ id: "turnErrorReasons", of: (reading) => reading.turnErrors?.reasonCounts ?? {} }),
]);

const TOP_LIMIT = 3;

const EMPTY_FINDINGS = Object.freeze([]);
const EMPTY_TOP = Object.freeze({
  refusalReasons: Object.freeze([]),
  droppedReasons: Object.freeze([]),
  toolRefusalReasons: Object.freeze([]),
  turnErrorReasons: Object.freeze([]),
  zeroMatchQueries: Object.freeze([]),
});

/** Every reason code a run's refusals carried, sorted into its family, with the codes kept beside the count. */
function familyCodes(reading) {
  const sorted = {};
  for (const family of REASON_FAMILIES) sorted[family.id] = { count: 0, codes: {} };
  const add = (code, count) => {
    const owner = REASON_FAMILIES.find((family) => family.matches.test(code));
    sorted[owner.id].count += count;
    sorted[owner.id].codes[code] = (sorted[owner.id].codes[code] ?? 0) + count;
  };
  for (const counts of [reading.planWork.refusalReasonCounts, reading.toolRefusals.reasonCounts]) {
    for (const [code, count] of Object.entries(counts)) add(code, count);
  }
  return sorted;
}

/**
 * The findings for one unioned reading, each with its observed count, its named limit and the codes it counted.
 *
 * <p>
 * A finding is `not_measured` only when the thing it reads never happened in a measured run - no discovery call at all,
 * or `drops: null` for a caller that never read the plan answers. That is a different statement from "measured, and the
 * number is zero", which is the green this gate is allowed to print.
 * </p>
 */
export function frictionFindings(reading, drops = null) {
  const families = familyCodes(reading);
  const context = Object.freeze({ reading, families, drops });
  return Object.freeze(
    FRICTION_FINDINGS.map((finding) => {
      const population = finding.population === undefined ? null : finding.population(context);
      const observed = finding.observed(context);
      const codes =
        finding.codes === undefined ? Object.freeze([]) : rankReasonCodes(finding.codes(context), TOP_LIMIT);
      const measured = population === null || population > 0;
      return Object.freeze({
        id: finding.id,
        observed,
        limit: finding.limit,
        why: finding.why,
        measured,
        top: codes,
        verdict: measured ? (observed > finding.limit ? "failed" : "passed") : "not_measured",
      });
    }),
  );
}

/** The reader's lines: the Top 3 of every reason map, plus the zero-match queries, whether or not the gate fails. */
function topOf(reading) {
  const ranked = {};
  for (const map of TOP_MAPS) ranked[map.id] = rankReasonCodes(map.of(reading), TOP_LIMIT);
  const queries = {};
  for (const query of reading.discovery.zeroMatchQueries) {
    const key = `${query.tool}:${query.query ?? "(no query)"}`;
    queries[key] = (queries[key] ?? 0) + 1;
  }
  return Object.freeze({
    ...ranked,
    zeroMatchQueries: rankReasonCodes(queries, TOP_LIMIT),
  });
}

/** The one-line summary a reader of the run report sees, built from the findings rather than from a separate count. */
function reasonLine(findings, reading) {
  const failed = findings.filter((finding) => finding.verdict === "failed");
  const tops = topOf(reading);
  const codes = [...tops.refusalReasons, ...tops.toolRefusalReasons]
    .map((entry) => `${entry.code} x${String(entry.count)}`)
    .join(" · ");
  if (failed.length > 0) {
    return `${failed.map((finding) => `${finding.id}:${String(finding.observed)}>${String(finding.limit)}`).join(" · ")}${
      codes.length === 0 ? "" : ` · ${codes}`
    }`;
  }
  return `no_friction_past_its_limit${codes.length === 0 ? "" : ` · ${codes}`}`;
}

/**
 * The audit over one run root: every session record examined, the union read, every finding named.
 *
 * <p>
 * `allowEmpty` is a reason string, not a boolean: a run with no session record at all is `not_measured` and must say why,
 * where a run whose records carry no friction is a genuine zero this gate passes on.
 * </p>
 *
 * <p>
 * `loops` is kept as a LIST for the run report, which prints its length beside the refusal count: it is the identical
 * retries the parser kept (its list is capped at 50), while `reading.repeatedCalls.count` is the true number. `unreadable`
 * counts the records the reader could not open at all, so a small `examined` can never be mistaken for a quiet run.
 * `drops` is the plan answers' own account of their dropped steps - `examined` what they counted, `named` what they
 * addressed - which is the population `dropped_steps` is held to.
 * </p>
 */
export function auditToolRefusals({ root }) {
  const files = sessionFiles(root);
  if (files.length === 0)
    return Object.freeze({
      examined: 0,
      files: 0,
      measuredFiles: 0,
      unreadable: 0,
      reading: null,
      drops: null,
      findings: EMPTY_FINDINGS,
      top: EMPTY_TOP,
      loops: Object.freeze([]),
      verdict: "not_measured",
      reason: "no_session_files_under_this_run_root",
    });
  const readings = files.map((path) => summarizeHostToolFriction(path, { unboundReason: "run_session_not_bound" }));
  const reading = unionHostToolFriction(readings);
  const measuredFiles = readings.filter((entry) => entry.state === "measured").length;
  const unreadable = readings.filter((entry) =>
    /^(?:session_unreadable|session_file_missing)/u.test(String(entry.reason)),
  ).length;
  if (reading.state !== "measured")
    return Object.freeze({
      examined: 0,
      files: files.length,
      measuredFiles,
      unreadable,
      reading: null,
      drops: null,
      findings: EMPTY_FINDINGS,
      top: EMPTY_TOP,
      loops: Object.freeze([]),
      verdict: "not_measured",
      reason: `no_session_record_carried_an_assistant_turn:${String(reading.reason)}`,
    });
  const drops = droppedStepsOf(files, reading);
  const findings = frictionFindings(reading, drops);
  const failed = findings.filter((finding) => finding.verdict === "failed");
  return Object.freeze({
    examined: reading.planWork.refused + reading.toolRefusals.count + reading.discovery.zeroMatchCount,
    files: files.length,
    measuredFiles,
    unreadable,
    reading,
    drops,
    findings,
    top: topOf(reading),
    loops: reading.repeatedCalls.items,
    verdict: failed.length === 0 ? "passed" : "failed",
    reason: reasonLine(findings, reading),
  });
}

/** The lines the CLI prints for one audit; also what `--self-check` prints its directions through. */
export function formatAudit(reading) {
  const lines = [];
  const totals =
    reading.reading === null
      ? ""
      : ` · ${String(reading.reading.planWork.refused)} plan refusals, ${String(reading.reading.planWork.partialWithDrops)} partial plans, ${String(reading.reading.planWork.droppedSteps)} dropped steps, ${String(reading.reading.toolRefusals.count)} refusals, ${String(reading.reading.repeatedCalls.count)} identical retries`;
  lines.push(
    `${reading.verdict} · examined ${String(reading.examined)} rejected calls across ${String(reading.files)} session file(s)` +
      ` (${String(reading.measuredFiles)} measured)${totals}`,
  );
  if (reading.reading === null) {
    lines.push(`  ${reading.reason}`);
    return lines;
  }
  lines.push(
    `  dropped steps: examined ${String(reading.drops.examined)} dropped step(s) · named ${String(reading.drops.named)}`,
  );
  lines.push(
    `  thresholds ${FRICTION_FINDINGS.map((finding) => `${finding.id}=${String(finding.limit)}`).join(" · ")}`,
  );
  for (const finding of reading.findings) {
    const marker = finding.verdict === "failed" ? "FAIL" : finding.verdict === "not_measured" ? "n/a " : "ok  ";
    const codes =
      finding.top.length === 0
        ? ""
        : ` · ${finding.top.map((entry) => `${entry.code} x${String(entry.count)}`).join(", ")}`;
    lines.push(
      `  ${marker} ${finding.id} ${String(finding.observed)} vs limit ${String(finding.limit)}` +
        (finding.verdict === "failed" ? ` — ${finding.why}` : "") +
        codes,
    );
  }
  const rank = (label, entries) =>
    entries.length === 0
      ? `  top ${label}: (none)`
      : `  top ${label}: ${entries.map((entry) => `${String(entry.count)} ${entry.code}`).join(" · ")}`;
  lines.push(rank("refusal reasons", reading.top.refusalReasons));
  lines.push(rank("dropped reasons", reading.top.droppedReasons));
  lines.push(rank("tool refusal reasons", reading.top.toolRefusalReasons));
  lines.push(rank("zero-match queries", reading.top.zeroMatchQueries));
  return lines;
}

/**
 * The exit code one audit's verdict earns: only a run this gate MEASURED and found nothing past its limits in is a pass.
 *
 * <p>
 * `not_measured` exits non-zero on purpose. A run root with no session record, or one whose records carry no assistant
 * turn, is a population this gate could not read - and a gate that answers "nothing to report" for it is indistinguishable
 * from a green one in CI, which is the silence `not_measured` exists to break. A MEASURED run whose bill is zero is the
 * other thing entirely: it prints `examined 0` beside `passed` and exits 0.
 * </p>
 */
export function exitCodeForVerdict(verdict) {
  return verdict === "passed" ? 0 : 1;
}

if (process.argv[1]?.endsWith("live-run-tool-refusals.mjs")) {
  if (process.argv.includes("--self-check")) {
    // THE GATE'S OWN DIRECTIONS, exercised without a run: each of the six shapes the seven-string gate could not see is
    // red under its own family, and a run that stumbled on nothing is green while still printing its Top 3.
    const turn = (toolCalls) => ({ type: "message", message: { role: "assistant", content: toolCalls } });
    const result = (id, toolName, details) => ({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName,
        details,
        content: [{ type: "text", text: JSON.stringify(details) }],
      },
    });
    // A result the HARNESS produced rather than a tool: `isError`, no payload of its own and the failure text alone -
    // the shape `createErrorToolResult` writes for a schema refusal and for a thrown `execute` alike.
    const errorResult = (id, toolName, text) => ({
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName,
        details: {},
        isError: true,
        content: [{ type: "text", text }],
      },
    });
    // The directions are written as entries, so the reading they produce is the one a run root produces: same parser,
    // same union, same findings, and the same `dropped[]` account the run's own answers carry.
    const auditOfEntries = (entries) => {
      const reading = unionHostToolFriction([summarizeHostToolFrictionFromEntries(entries)]);
      const findings = frictionFindings(reading, droppedStepAccount(entries));
      return Object.freeze({
        verdict: findings.some((finding) => finding.verdict === "failed") ? "failed" : "passed",
        findings,
        top: topOf(reading),
        reason: reasonLine(findings, reading),
      });
    };
    const findingOf = (entries, id) => auditOfEntries(entries).findings.find((finding) => finding.id === id);
    const checks = [
      [
        "a partial plan whose dropped steps are ADDRESSED is not red: eleven named steps, zero silent",
        (() => {
          const finding = findingOf(
            [
              turn([{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }]),
              result("p1", "stardew_plan_work", {
                planStatus: "partial",
                accepted: true,
                acceptedStepsCount: 2,
                droppedCount: 2,
                dropped: [
                  "n17:plant_seed@46,23:plan_script_tile_sown_twice:seedTargets:46,23:sown_by=n01:rows_for_tile=3",
                  "n27:plant_seed@46,23:plan_script_orphaned_by_a_refused_predecessor:n27:plant_seed:n17:plant_seed",
                ],
              }),
            ],
            "dropped_steps",
          );
          return finding.observed === 0 && finding.verdict === "passed";
        })(),
      ],
      [
        "a partial plan that only COUNTS its dropped steps is red, and the silent step is named",
        (() => {
          const finding = findingOf(
            [
              turn([{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }]),
              result("p1", "stardew_plan_work", {
                planStatus: "partial",
                accepted: true,
                acceptedStepsCount: 2,
                droppedCount: 3,
                dropped: [],
              }),
            ],
            "dropped_steps",
          );
          return (
            finding.observed === 3 &&
            finding.verdict === "failed" &&
            finding.top[0]?.code === "dropped_step_unnamed:unidentified" &&
            finding.top[0]?.count === 3
          );
        })(),
      ],
      [
        "a dropped step with a node and no code of its own is named by that node",
        findingOf(
          [
            turn([{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }]),
            result("p1", "stardew_plan_work", {
              planStatus: "partial",
              accepted: true,
              droppedCount: 2,
              dropped: [
                "n05:plan_script_argument_not_canonical:harvest_crop.expectedQualifiedItemId:got:missing",
                "n06:cut_weeds@52,20",
              ],
            }),
          ],
          "dropped_steps",
        ).top.some((entry) => entry.code === "dropped_step_unnamed:n06"),
      ],
      [
        "a dropped step published as an OBJECT addresses itself by its call and its code",
        (() => {
          const finding = findingOf(
            [
              turn([{ type: "toolCall", id: "p1", name: "stardew_plan_work", arguments: { script: "x" } }]),
              result("p1", "stardew_plan_work", {
                planStatus: "partial",
                accepted: true,
                droppedCount: 1,
                dropped: [
                  { call: 2, actionId: "plant_seed", reasonCode: "plan_script_missing_argument:plant_seed.slot" },
                ],
              }),
            ],
            "dropped_steps",
          );
          return finding.observed === 0 && finding.verdict === "passed";
        })(),
      ],
      [
        "a plan refusal the seven-string list never held is red under plan_script",
        findingOf(
          [
            turn([{ type: "toolCall", id: "p2", name: "stardew_plan_work", arguments: { script: "x" } }]),
            result("p2", "stardew_plan_work", {
              planStatus: "refused",
              accepted: false,
              reasonCode: "plan_script_unknown_argument:navigate_to_destination.kind:allowed:destination",
            }),
          ],
          "plan_script",
        ).verdict === "failed",
      ],
      [
        "an observation selection for a kind the snapshot never publishes is red under observation_selection",
        findingOf(
          [
            turn([
              {
                type: "toolCall",
                id: "p3",
                name: "stardew_observe",
                arguments: { select: [{ kinds: ["fishableWaterTiles"] }] },
              },
            ]),
            result("p3", "stardew_observe", {
              reasonCode: "observation_selection_unknown_kind:fishableWaterTiles",
              accepted: false,
            }),
          ],
          "observation_selection",
        ).observed === 1,
      ],
      [
        "a plan asking for more seeds than the inventory holds is a resource refusal, not an ordinary argument error",
        findingOf(
          [
            turn([{ type: "toolCall", id: "p4", name: "stardew_plan_work", arguments: { script: "x" } }]),
            result("p4", "stardew_plan_work", {
              planStatus: "refused",
              accepted: false,
              reasonCode: "plan_script_exceeds_the_seeds_held:(O)472:planned=2:held=0",
            }),
          ],
          "resource_over_budget",
        ).observed === 1,
      ],
      [
        "a plan refused because another is still in flight is named as that, not swallowed by the catch-all",
        findingOf(
          [
            turn([{ type: "toolCall", id: "p5", name: "stardew_plan_work", arguments: { script: "x" } }]),
            result("p5", "stardew_plan_work", {
              planStatus: "refused",
              accepted: false,
              reasonCode: "active_plan_in_flight:plan_7f21:pass_stopActive_true_to_replace",
            }),
          ],
          "active_plan_in_flight",
        ).observed === 1,
      ],
      [
        "a search answered `{actions: []}` is a zero-match query, and the query comes from the call's own arguments",
        (() => {
          const reading = auditOfEntries([
            turn([{ type: "toolCall", id: "p6", name: "stardew_search_interactions", arguments: { query: "move" } }]),
            result("p6", "stardew_search_interactions", { actions: [] }),
          ]);
          const finding = reading.findings.find((entry) => entry.id === "zero_match_discovery");
          return finding.observed === 1 && reading.top.zeroMatchQueries[0]?.code === "stardew_search_interactions:move";
        })(),
      ],
      [
        "a turn that ended with an error and ran no tool is red, and the reason it wrote down is ranked",
        (() => {
          const reading = auditOfEntries([
            {
              type: "message",
              message: {
                role: "assistant",
                stopReason: "error",
                errorMessage: "action_policy_catalogue_not_installed",
                content: [],
              },
            },
          ]);
          const finding = reading.findings.find((entry) => entry.id === "turn_errors");
          return (
            finding.observed === 1 &&
            finding.verdict === "failed" &&
            reading.top.turnErrorReasons[0]?.code === "action_policy_catalogue_not_installed"
          );
        })(),
      ],
      [
        "a run whose tools answered everything is green, and still prints its (empty) Top 3",
        (() => {
          const reading = auditOfEntries([
            turn([{ type: "toolCall", id: "p7", name: "stardew_observe", arguments: {} }]),
            result("p7", "stardew_observe", { available: true, reasonCode: null }),
          ]);
          return reading.verdict === "passed" && reading.top.refusalReasons.length === 0;
        })(),
      ],
      [
        "a run with no session file measured nothing rather than passing",
        auditToolRefusals({ root: join(process.cwd(), ".tmp", "no-such-run-root") }).verdict === "not_measured",
      ],
      [
        "a code no family names is still counted, under unclassified",
        findingOf(
          [
            turn([{ type: "toolCall", id: "p8", name: "stardew_look_up", arguments: {} }]),
            result("p8", "stardew_look_up", {
              reasonCode: "something_new_from_a_tool_we_have_not_seen",
              accepted: false,
            }),
          ],
          "unclassified",
        ).observed === 1,
      ],
      [
        "an argument the harness's own schema refused is named as that, not as a thrown tool",
        (() => {
          const audit = auditOfEntries([
            turn([
              {
                type: "toolCall",
                id: "p9",
                name: "stardew_observe",
                arguments: { select: [{ limit: 64, x: { from: 48, to: 58 }, y: { from: 13, to: 34 } }] },
              },
            ]),
            errorResult(
              "p9",
              "stardew_observe",
              'Validation failed for tool "stardew_observe":\n  - select.0.limit: schema is false\n' +
                "  - select.0: must not have additional properties\n\nReceived arguments:\n" +
                '{\n  "select": [\n    {\n      "limit": 64\n    }\n  ]\n}',
            ),
          ]);
          const rejected = audit.findings.find((finding) => finding.id === TOOL_ARGUMENTS_REJECTED_BY_SCHEMA);
          const thrown = audit.findings.find((finding) => finding.id === "tool_call_error");
          return rejected.observed === 1 && rejected.verdict === "failed" && thrown.observed === 0;
        })(),
      ],
      [
        "a tool that actually threw is still tool_call_error, and the schema class stays zero",
        (() => {
          const audit = auditOfEntries([
            turn([{ type: "toolCall", id: "p10", name: "stardew_observe", arguments: { select: [] } }]),
            errorResult("p10", "stardew_observe", "TypeError: Cannot read properties of undefined (reading 'length')"),
          ]);
          const thrown = audit.findings.find((finding) => finding.id === "tool_call_error");
          const rejected = audit.findings.find((finding) => finding.id === TOOL_ARGUMENTS_REJECTED_BY_SCHEMA);
          return thrown.observed === 1 && thrown.verdict === "failed" && rejected.observed === 0;
        })(),
      ],
    ];
    const failed = checks.filter(([, ok]) => !ok);
    for (const [name, ok] of checks) process.stdout.write(`  ${ok ? "ok" : "MISMATCH"} ${name}\n`);
    process.stdout.write(
      failed.length === 0
        ? `self-check passed · examined ${String(checks.length)} directions\n`
        : `self-check failed · ${String(failed.length)} of ${String(checks.length)} directions\n`,
    );
    process.exit(failed.length === 0 ? 0 : 1);
  }
  const runDirFlag = process.argv.indexOf("--run-dir");
  const root = runDirFlag === -1 ? process.argv[2] : process.argv[runDirFlag + 1];
  if (typeof root !== "string" || root.length === 0) {
    process.stdout.write(
      "usage: node gates/data/check-live-run-tool-refusals.mjs <run-root> [--run-dir <run-root>] | --self-check\n",
    );
    process.exit(2);
  }
  const reading = auditToolRefusals({ root });
  for (const line of formatAudit(reading)) process.stdout.write(`${line}\n`);
  process.exit(exitCodeForVerdict(reading.verdict));
}
