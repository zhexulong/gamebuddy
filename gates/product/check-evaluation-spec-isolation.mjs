#!/usr/bin/env node
/**
 * The evaluation's own vocabulary never reaches the product layer.
 *
 * WHY. `tools/live-run/stardew/run-scenarios.test.mjs` already refuses a step-spoiler in the frame she is read
 * (`先/再/然后`, `stardew_`, `move_to_tile`, `农舍`): the spoken task must not enumerate the call sequence that finishes
 * it. Nothing refused the EVALUATION's own words, and the same overfit arrived twice through that hole:
 *
 *   003a988f3  taught the frame to say `连片最大的一块现在是 ${w}x${h} 格`, read from a `largest_rectangle:4x7` factor -
 *              the criterion's own verdict field, handed to her as a fact about the world. The shape she FORMED is a
 *              reading; the shape the DAY declared (`4x7` is the largest rectangle that was NOT the declared strip) is
 *              the judge talking about its own rubric.
 *   measured   a description sentence was written naming `chop_tree` for one task - the action one task happened to
 *              declare, spelled as a rule, so every other day inherited a sentence about that day's tool.
 *
 * Both are the same defect: a rule written BESIDE a task id is a rule that only that task's rubric satisfies. The task
 * boundary is the player's intent (`AGENTS.md` architecture, the product owner's rule: the task is defined by the prompt
 * and the world, never by a frozen action manifest or a scenario entry). A product comment that names the rotation entry
 * is how the next such rule gets written - it is not narration, it is a citation the code then leans on - so COMMENTS ARE
 * NOT EXEMPT here. A gate that read only string literals would have passed every one of the sites this lane fixed.
 *
 * POPULATION FROM AUTHORITY, not a list. Three sources, two of them imported rather than scraped so a task or a field
 * added tomorrow is a new member with no edit here:
 *
 *   tools/lib/multiday-daily-tasks.mjs   every task id the pool can rotate into a day: the keys of
 *                                        `DAILY_TASK_ACTION_HINTS` (the scenario tasks crossed with the sweep tasks the
 *                                        Mod's own families build), which is also the key set of `TASK_PRECONDITIONS`
 *                                        and the value set of `DAILY_TASK_ROTATION`.
 *   tools/lib/task-purpose.mjs           (a) the DECLARED EXTENT of a shape criterion: every `patch: {width, height}` in
 *                                        `TASK_PURPOSE_CRITERIA` and every `soil_ground` world precondition that states a
 *                                        rectangle, rendered the ways this tree writes an extent (see `extentTerms`).
 *                                        (b) the CRITERION'S FIELD NAMES: every object key declared inside a function of
 *                                        that module and of the `tools/lib` modules it delegates to (see
 *                                        `criterionSources`), kept only where it is identifier-shaped - `largestRectangle`,
 *                                        `patchWindow`, `patchTiles`, `tileCount`, `limitingFactors`. English cannot spell
 *                                        one of those, so a product line that contains one is quoting the criterion.
 *                                        Read from the syntax tree (`tools/lib/javascript-ast.mjs`), because a key is a
 *                                        declaration and a regex over the source would read prose about keys as one.
 *
 * The counts are printed per source (`vocabulary · task ids 21 · declared dimensions 12 · criterion fields 38`), so a
 * reading that shrank is visible instead of green.
 *
 * THE SCANNED LAYER is the product/prompt text, and only it: `host/src/**` (every text source there - a preset-shaped
 * `.json` or `.md` beside the code is product text too) minus `*.test.ts` and `*.test-support.ts`, and
 * `assets/tavern/presets/**` (the shipped companion card, world books and presets). `tools/**`, `gates/**` and
 * `integrations/**` are not this reading's reach: they are where the vocabulary is DECLARED, and a declaration that
 * could not name its own members would be a declaration of nothing.
 *
 * THE PROPERTY. No line of the scanned layer names a rotation task id, a declared extent, or a criterion field. The
 * failure names the file, the line, the term and its kind, and says why that kind is overfit - a finding a reader cannot
 * act on is a finding that gets baselined.
 *
 * TWO WORDS ARE EXEMPT, and the exemption is a declared row with a reason and a condition that ends it
 * (`SHARED_WITH_THE_PRODUCT_LAYER`). `actionId` and `reasonCode` are the criterion's field names AND the product's own
 * names for facts of its own - the wire's action identity and the Host's refusal code - so a Host file that writes one
 * is stating the product's fact, not quoting the verdict. Each row expires in both directions: the term leaving the
 * derived vocabulary is `exemption_expired`, and the term surviving in the vocabulary while no scanned file names it any
 * more is `exemption_unused`, so an exemption cannot outlive either half of what it was written for.
 *
 * BOUNDARY, stated rather than hidden. Two spellings of the same spoiler are out of this reading's reach and are named
 * rather than implied: a Chinese NUMERAL (`三格宽`, `二十格长`) is prose the gate cannot render from an integer, and a
 * dimension stated as a bare count (`六十格`) is indistinguishable from the count beside it, which the product
 * legitimately states. The extent is caught in the digit forms this tree writes (`3x20`, `20x3`, `3 格宽`, `20 格长`,
 * `3-wide, 20-long`). A term is matched on a word boundary, so `18x10` and `23 格宽` are not read as the declared
 * `3x20` or `3 格宽`.
 *
 * ZERO POPULATION IS BLOCKED, twice: no file in the scanned layer (`scanned_layer_empty`) and no term from the
 * authorities (`evaluation_vocabulary_empty`), plus `vocabulary_source_empty:<source>` when one source contributes
 * nothing - an empty vocabulary agrees with every line it was supposed to refuse. An authority that did not LOAD at all
 * is `authority_unreadable` and blocks for the same reason: the vocabulary is then unknown, and unknown is not smaller.
 *
 * Usage:
 *   node gates/product/check-evaluation-spec-isolation.mjs            # the gate; exit 2 when blocked, 1 on a finding
 *   node gates/product/check-evaluation-spec-isolation.mjs --json     # the report the falsifier reads
 *
 * red-proof: history  `d281707ab` put `mine_delve` into `host/src/stardew-completion-contracts.ts` - two comments, the
 *   file reads `Measured `round90` (2026-11-22, `mine_delve`)` today at `host/src/games/stardew/stardew-completion-contracts.ts:136`
 *   and `:1532` - and this gate answers both by name before they are reworded
 *   `task_id_in_the_product_layer: host/src/games/stardew/stardew-completion-contracts.ts:<line>:mine_delve`, failed, exit 1
 * red-proof: history  the same commit's runner half shipped `连片最大的一块现在是 ${w}x${h} 格` in `morningStallNudgeLines`,
 *   read off the criterion field `largestRectangle`; the sentence injected into a copy of a scanned file is refused as
 *   `criterion_field_in_the_product_layer` AND `declared_dimension_in_the_product_layer` for the `3x20` it also states
 * red-proof: history  the thirteen `3x20`/`20x3` comments in `host/src` (`game-connection.ts`, `game-world-vocabulary.ts`,
 *   `local-stardew-bridge.ts`, `stardew-action-remedy.ts`, `body-program-packing.ts`, `body-program-script.ts`), the
 *   `3-wide, 20-long` phrase in `game-world-vocabulary.ts`, `mine_ladder_to_depth`/`town_market`, and
 *   `admittedActionIds` in `stardew-completion-contracts.ts` are findings on this tree's own bytes - twenty of them,
 *   `blocked` on the two exemptions being unreachable at the time - so the gate was red on real bytes before this lane
 *   rewrote them, not only on an injection
 * red-proof: inject  `clear_and_plant_long_patch` into a description literal -> one finding naming that file and line,
 *   asserted by `check-evaluation-spec-isolation.test.mjs` "a rotation task id named beside a production rule is refused"
 * red-proof: inject  `3x20` into a comment -> `declared_dimension_in_the_product_layer`, the same reading with the
 *   comment syntax this gate refuses to exempt - `withFileTypes` (a Node option inside a reader helper) and
 *   `reasonCode` were the terms this gate first answered wrongly, and each of those readings is a test case below
 * red-proof: inject  a `soilGround` of `1x1` (the default `width`/`height`) -> no term: `extentTerms` refuses an extent
 *   that declares no rectangle, so the defaults cannot become a vocabulary of `1x1`
 * red-proof: inject  `actionId` into the criterion's own code with no Host file naming it -> `exemption_unused`, because a
 *   row that excuses nothing is a debt; and a Host file that names it is passed over, which is what the row is for
 * red-proof: inject  an empty authority (both modules handed nothing) -> `evaluation_vocabulary_empty`, blocked, exit 2
 * red-proof: inject  `task-purpose.mjs` throwing on import -> `authority_unreadable`, blocked, exit 2, rather than a
 *   `SyntaxError` with no verdict that reads as this gate being broken
 */

export const gateDeclaration = {
  id: "check-evaluation-spec-isolation",
  domain: "product",
  tier: "l1",
  kind: "totality",
  redProof: [
    "history  the seven `host/src` files as they stood at `30e445ba7` read `failed (20 finding(s))`: `mine_delve` twice (from " +
      "`d281707ab`), `mine_ladder_to_depth`, `town_market`, fourteen spellings of the declared `3x20`, and `admittedActionIds` twice",
    "inject  either authority handed nothing -> `evaluation_vocabulary_empty`, blocked, exit 2 (the falsifier's own case); " +
      "this tree reads `examined 437 file(s) · 71 term(s) · findings 0`, exit 0",
  ],
};

// source-invariant: the facts this gate needs are DECLARATIONS - the days the rotation can hand out, the extent one criterion
//   declares, and the field names one criterion answers with - and each is read from the single file that owns it rather than
//   from a mirror. What is scanned is source TEXT because the property is about words in a file (a task id or a `3x20` inside a
//   prompt), which no compiler relates to anything else; every term is derived at run time, the population is printed, and an
//   empty population blocks.
// source-expiry: when a prompt is built only from typed values a compiler carries (a `TaskId` union with no string spelling, an
//   extent that cannot be written as prose), the scanned text has no subject and this reading must be retired with that change.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { parseJavaScript } from "../../tools/lib/javascript-ast.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const gate = "evaluation_spec_isolation/v1";

/**
 * The two authorities, imported rather than scraped, and their absence a NAMED reason rather than a stack trace.
 *
 * A static import would make an authority that is mid-edit in another lane crash this gate with a `SyntaxError` and no
 * verdict - which reads as "this gate is broken" when the fact is "the module it judges by did not load", and the two
 * need different people. So the import is attempted here and a module that cannot load is `authority_unreadable`, which
 * BLOCKS: the vocabulary is then unknown, and an unknown vocabulary must never print as a smaller green one.
 */
async function loadAuthority(specifier) {
  try {
    return { module: await import(specifier) };
  } catch (error) {
    return { reason: String(error?.message ?? error).split("\n")[0] };
  }
}

/** What the authorities declare, and every one of them this process could not read. */
export async function loadAuthorities() {
  const tasks = await loadAuthority("../../tools/lib/multiday-daily-tasks.mjs");
  const criteria = await loadAuthority("../../tools/lib/task-purpose.mjs");
  const problems = [];
  if (tasks.reason !== undefined) problems.push({ path: VOCABULARY_SOURCES.tasks, reason: tasks.reason });
  if (criteria.reason !== undefined) problems.push({ path: VOCABULARY_SOURCES.criteria, reason: criteria.reason });
  return Object.freeze({
    problems: Object.freeze(problems),
    actionHints: tasks.module?.DAILY_TASK_ACTION_HINTS ?? {},
    sweepTasks: tasks.module?.SWEEP_DAILY_TASKS ?? [],
    preconditions: tasks.module?.TASK_PRECONDITIONS ?? {},
    criteria: criteria.module?.TASK_PURPOSE_CRITERIA ?? {},
  });
}

/** The three kinds of term, and the sentence a finding gives for each: what it is and why it is overfit there. */
export const TERM_KINDS = Object.freeze({
  task_id: Object.freeze({
    code: "task_id_in_the_product_layer",
    because:
      "a rotation task id is the evaluation's own schedule. A product line that names one ties a rule, a comment or a " +
      "sentence to the day that rubric happens to schedule, so the rule reads as satisfied by that task and by nothing " +
      "else - the same overfit as teaching her the steps.",
  }),
  declared_dimension: Object.freeze({
    code: "declared_dimension_in_the_product_layer",
    because:
      "an extent the criterion declares (`width`/`height` of a shape criterion) is the judge's rubric, not a fact of " +
      "the world. Printed in the product layer it is measured against the day it was written for, and a different farm " +
      "or a different day then reads as a failure to hold a size nobody asked her for.",
  }),
  criterion_field: Object.freeze({
    code: "criterion_field_in_the_product_layer",
    because:
      "a criterion field name is the verdict's own vocabulary. A product line that writes one hands the evaluation's " +
      "reading to the model as a fact about the game - measured in `003a988f3`, where `largestRectangle` reached the " +
      "frame as `连片最大的一块现在是 4x7 格` - so the product states a number only its rubric can produce.",
  }),
});

/** The two authorities the vocabulary is derived from, named so a finding says where a term came from. */
export const VOCABULARY_SOURCES = Object.freeze({
  tasks: "tools/lib/multiday-daily-tasks.mjs",
  criteria: "tools/lib/task-purpose.mjs",
});

/** The product/prompt layer: every text file here is read, minus the falsifiers that live beside their subject. */
export const SCANNED_ROOTS = Object.freeze(["host/src", "assets/tavern/presets"]);

/** A text source, by extension: the extensions the scanned layer is written in. Anything else is counted, not read. */
const TEXT_EXTENSIONS = Object.freeze([".ts", ".json", ".md"]);

/** A file whose subject is another file: a test, or the fixture module a test builds its input with. */
const FALSIFIER_SUFFIX = /(?:\.test|\.test-support)\.ts$/u;

/** A name English cannot spell: an underscore, a dot, a dollar, or a lowercase-to-uppercase hump. */
const IDENTIFIER_SHAPED = /[_.$]|[a-z][A-Z]/u;

/**
 * Words the criterion declares that the PRODUCT also declares, for a fact of its own.
 *
 * Each row is a debt with a reason and a condition that ends it, for the reason every exemption in this tree is
 * declared: an exclusion nobody enumerates is a debt nobody can retire. The row is checked in both directions, so it
 * cannot outlive the vocabulary member it excuses (`exemption_expired`) or the product line that needed it
 * (`exemption_unused`).
 */
export const SHARED_WITH_THE_PRODUCT_LAYER = Object.freeze({
  actionId: Object.freeze({
    because:
      "the wire's own name for an action's identity (`protocol/bridge-v1.schema.json`, carried by every receipt), so a " +
      "Host file writing `actionId` states the protocol's fact and not the criterion's",
    expires: "expires when the criterion stops carrying `actionId`, or when no Host source names it any more",
  }),
  reasonCode: Object.freeze({
    because:
      "the Host's own name for why an admission, a plan or an action was refused " +
      "(`action-execution-counter`/`action-execution-coordinator.internal.ts`), which a run's verdict happens to carry " +
      "under the same word",
    expires: "expires when the criterion stops carrying `reasonCode`, or when no Host source names it any more",
  }),
});

/** The shortest reason and expiry a row may carry and still be a declaration rather than a shrug. */
const MIN_EXEMPTION_REASON = 40;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * The ways this tree writes one declared extent, in both orientations the criterion accepts.
 *
 * A shape criterion is tried in both orientations (`judgePatch`: "the same strip laid across the farm and laid down it
 * is the same work"), so a rule that stated the rotated extent would spoil the same day. The Chinese half is derived
 * with and without the space because a prompt writes either; a Chinese NUMERAL is not derived at all - `三格宽` is prose
 * this gate cannot render from an integer, and that ceiling is stated in the preamble rather than papered over. The
 * English prose form (`3-wide, 20-long`) is derived because it is digits, and it is the spelling this tree actually used
 * for the strip in a product comment.
 */
export function extentTerms({ width, height }) {
  const terms = [];
  const add = (term) => {
    if (!terms.includes(term)) terms.push(term);
  };
  for (const [across, down] of [
    [width, height],
    [height, width],
  ]) {
    add(`${across}x${down}`);
    add(`${across} 格宽`);
    add(`${across}格宽`);
    add(`${down} 格长`);
    add(`${down}格长`);
    add(`${across}-wide, ${down}-long`);
  }
  return Object.freeze(terms);
}

/**
 * Whether a declared shape is a rectangle at all: `soilGround` defaults `width`/`height` to 1 for the count-shaped
 * requirement (`buy_seeds_and_expand_plot` asks for twenty tiles "by area"), and a default is not a declared extent.
 */
function declaresARectangle({ width, height }) {
  return Number.isInteger(width) && Number.isInteger(height) && Math.max(width, height) >= 2;
}

/**
 * The declared extents of the shape criteria and the shape preconditions, as `{ width, height, because }`.
 *
 * Both authorities are read because they are two declarations of one day: `TASK_PURPOSE_CRITERIA` is what decides the
 * day and `TASK_PRECONDITIONS` is what the world must hold for it, and a size that moved in one and not the other would
 * leave the other spelling unflagged.
 */
export function declaredExtents({ criteria = {}, preconditions = {} } = {}) {
  const extents = [];
  const seen = new Set();
  const add = (extent, because) => {
    if (!declaresARectangle(extent)) return;
    const key = `${String(extent.width)}x${String(extent.height)}`;
    if (seen.has(key)) return;
    seen.add(key);
    extents.push(Object.freeze({ width: extent.width, height: extent.height, because }));
  };
  for (const [taskId, entry] of Object.entries(criteria)) {
    if (entry?.patch === undefined) continue;
    add(entry.patch, `${VOCABULARY_SOURCES.criteria} TASK_PURPOSE_CRITERIA.${taskId}.patch`);
  }
  for (const [taskId, requirements] of Object.entries(preconditions ?? {})) {
    for (const requirement of Array.isArray(requirements) ? requirements : []) {
      if (requirement?.fact !== "soil_ground" || requirement.tiles !== null) continue;
      add(requirement, `${VOCABULARY_SOURCES.tasks} TASK_PRECONDITIONS.${taskId} soil_ground`);
    }
  }
  return Object.freeze(extents);
}

/**
 * The criterion's field names: every object key declared inside a function of the criterion's own code, kept where it
 * is identifier-shaped.
 *
 * WHY THE MODULE GRAPH AND NOT ONE FILE. The criterion is one subject written across a few modules (`task-purpose.mjs`
 * declares the table, the judgement and the readings it composes, and delegates parts of it to neighbours beside it), so
 * the reading is the module and every `tools/lib` module it imports from, followed transitively. Naming one file would
 * make the population a fact about a file layout: a lane that splits the module would silently shrink this gate to the
 * keys left behind, which is the failure `exemption_expired` cannot see because the term simply disappeared.
 *
 * THE POOL MODULE IS NOT PART OF IT. `multiday-daily-tasks.mjs` is this gate's TASK authority - it is read for the ids a
 * day can be given - and it is also imported by the criteria module for the action hints. Following that edge would put
 * its own helpers' keys in the population: measured on this tree, `readdirSync(..., { withFileTypes: true })` inside its
 * reader walk made a Node option a `criterion field` and the gate red on two Host files that call the same API. A file
 * tree walker is not the criterion, so that edge is not followed.
 *
 * WHY INSIDE A FUNCTION. The modules also declare the criteria themselves at module scope (`TASK_PURPOSE_CRITERIA`,
 * `TOWN_MAP_ANSWERS`), whose keys are the criterion's DECLARATION vocabulary (`tilledBy`, `sownBy`, `atLeast`) - the
 * names of things a criterion wants, not of things its verdict reports. Both are this gate's subject, and the verdict
 * half is the one `003a988f3` leaked; the function scope is where `judgePatch`'s and `patchTally`'s fields are written
 * down, so that is the reading.
 *
 * WHY IDENTIFIER-SHAPED ONLY. `state`, `detail`, `purpose`, `patch`, `window` are ordinary English a product sentence
 * may legitimately use about the world; `largestRectangle` is not, so a product line containing one is quoting. A key
 * that is not the verdict's at all - a Node option in a reader helper - rides along by the same rule and costs nothing,
 * because English cannot spell one of those either.
 */
export async function criterionSources(root, readFile) {
  const libraryDirectory = path.join(root, "tools/lib");
  const poolModule = path.join(root, VOCABULARY_SOURCES.tasks);
  const sources = new Map();
  const queue = [path.join(libraryDirectory, "task-purpose.mjs")];
  while (queue.length > 0) {
    const file = queue.shift();
    if (sources.has(file)) continue;
    let source;
    try {
      source = readFile(file);
    } catch {
      continue;
    }
    sources.set(file, source);
    const tree = await parseJavaScript(source, path.basename(file));
    for (const statement of tree.rootNode.descendantsOfType("import_statement")) {
      const specifier = statement.childForFieldName("source")?.text?.slice(1, -1);
      if (typeof specifier !== "string" || !specifier.startsWith(".")) continue;
      const resolved = path.resolve(path.dirname(file), specifier);
      if (!resolved.startsWith(libraryDirectory)) continue;
      if (resolved === poolModule) continue;
      queue.push(resolved);
    }
  }
  return sources;
}

/** The identifier-shaped object keys the criterion's code declares inside its functions, deduplicated and sorted. */
export async function criterionFieldNames(sources) {
  const names = new Set();
  for (const [file, source] of sources) {
    const tree = await parseJavaScript(source, path.basename(file));
    for (const declaration of tree.rootNode.descendantsOfType("function_declaration")) {
      const body = declaration.childForFieldName("body");
      if (body === null || body === undefined) continue;
      for (const pair of body.descendantsOfType("pair")) {
        const key = pair.childForFieldName("key");
        if (key === null || key === undefined || key.type !== "property_identifier") continue;
        if (IDENTIFIER_SHAPED.test(key.text)) names.add(key.text);
      }
    }
  }
  return Object.freeze([...names].sort());
}

/**
 * The vocabulary, from the authorities, with the exemption rows applied.
 *
 * `declared` is every term the authorities derive and `terms` is that set minus the exemption rows, so an exemption's
 * own expiry can be read against what the criterion still declares (`exemption_expired`) instead of against the
 * filtered set, which would always answer "gone". `terms` is `{ term, kind, because }` deduplicated by term - one term
 * may be two members (a task id that is also a field name) and the first kind in `TERM_KINDS` order wins, so a finding
 * names the reason a reader can act on.
 */
export async function evaluationVocabulary({ criteria, preconditions, taskIds, criterionFields }) {
  const declared = [];
  const seen = new Set();
  const add = (term, kind, because) => {
    if (typeof term !== "string" || term.length === 0) return;
    if (seen.has(term)) return;
    seen.add(term);
    declared.push(Object.freeze({ term, kind, because }));
  };
  for (const taskId of taskIds) add(taskId, "task_id", `${VOCABULARY_SOURCES.tasks} ${taskId}`);
  for (const extent of declaredExtents({ criteria, preconditions }))
    for (const term of extentTerms(extent)) add(term, "declared_dimension", extent.because);
  for (const field of criterionFields) add(field, "criterion_field", `${VOCABULARY_SOURCES.criteria} ${field}`);
  const terms = declared.filter((entry) => !Object.hasOwn(SHARED_WITH_THE_PRODUCT_LAYER, entry.term));
  return Object.freeze({ terms: Object.freeze(terms), declared: Object.freeze(declared) });
}

/** Every task id the pool can rotate into a day, derived from the two declarations that spell the set. */
export function rotationTaskIds({ actionHints = {}, sweepTasks = [] } = {}) {
  const ids = new Set(Object.keys(actionHints));
  for (const task of sweepTasks) if (typeof task?.id === "string") ids.add(task.id);
  return Object.freeze([...ids].sort());
}

/** Every text file the scanned layer holds, relative to the repository root, and the entries this reading skipped. */
export function scannedFiles(root) {
  const files = [];
  const skipped = [];
  const walk = (relative) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (FALSIFIER_SUFFIX.test(entry.name)) continue;
      if (!TEXT_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) {
        skipped.push(child);
        continue;
      }
      files.push(child);
    }
  };
  for (const scannedRoot of SCANNED_ROOTS) {
    if (!statSync(path.join(root, scannedRoot), { throwIfNoEntry: false })?.isDirectory()) continue;
    walk(scannedRoot);
  }
  return { files: Object.freeze(files.sort()), skipped: Object.freeze(skipped.sort()) };
}

/** One regex over every term, longest alternative first so a shorter term cannot mask a longer one. */
export function termMatcher(terms) {
  const byTerm = new Map(terms.map((entry) => [entry.term, entry]));
  const alternatives = [...byTerm.keys()]
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|");
  return { byTerm, pattern: new RegExp(`(?<![\\w$])(?:${alternatives})(?![\\w$])`, "gu") };
}

/**
 * Every line of the scanned layer that names a term, as `{ file, line, term, kind }`.
 *
 * Line by line rather than over the whole file, because the finding has to name the line: a reader cannot act on "this
 * file names the task id somewhere".
 */
export function vocabularyFindings(files, terms, read) {
  if (terms.length === 0) return Object.freeze([]);
  const { byTerm, pattern } = termMatcher(terms);
  const findings = [];
  for (const file of files) {
    const source = read(file);
    if (typeof source !== "string") continue;
    const lines = source.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      pattern.lastIndex = 0;
      for (const match of lines[index].matchAll(pattern)) {
        const entry = byTerm.get(match[0]);
        if (entry === undefined) continue;
        findings.push(
          Object.freeze({ file, line: index + 1, term: entry.term, kind: entry.kind, because: entry.because }),
        );
      }
    }
  }
  return Object.freeze(findings);
}

/**
 * The exemption rows as findings: one that excuses nothing left is a debt, and one that is unused is a debt too.
 *
 * `declared` is the UNFILTERED vocabulary, which is the only set that can say whether the member still exists.
 */
export function exemptionFindings(declared, findings) {
  const derived = new Set(declared.map((entry) => entry.term));
  const named = new Set(findings.map((finding) => finding.term));
  const exceeded = [];
  for (const [term, row] of Object.entries(SHARED_WITH_THE_PRODUCT_LAYER)) {
    const reasoned = typeof row?.because === "string" && row.because.trim().length >= MIN_EXEMPTION_REASON;
    const expiring = typeof row?.expires === "string" && row.expires.trim().length >= MIN_EXEMPTION_REASON;
    if (!(reasoned && expiring)) {
      exceeded.push(
        Object.freeze({
          code: "exemption_unreasoned",
          member: term,
          detail: `${term}: the ${reasoned ? "expiry" : "reason"} does not say what ends the exemption`,
        }),
      );
      continue;
    }
    if (!derived.has(term)) {
      exceeded.push(
        Object.freeze({
          code: "exemption_expired",
          member: term,
          detail:
            `${term} is exempt from this gate but the criterion declares it no longer ` +
            `(${row.expires}); delete the row, or point it at the member that replaced it`,
        }),
      );
      continue;
    }
    if (!named.has(term)) {
      exceeded.push(
        Object.freeze({
          code: "exemption_unused",
          member: term,
          detail: `no scanned file names ${term} any more (${row.expires}); delete the row`,
        }),
      );
    }
  }
  return Object.freeze(exceeded);
}

/** The rules this gate asserts, one entry per finding code it can report red with. */
export const RULES = Object.freeze([
  {
    id: "authorities_loaded",
    codes: ["authority_unreadable"],
    prerequisite: "an authority did not load, so the terms it declares were never read",
  },
  {
    id: "vocabulary_derived_from_the_authorities",
    codes: ["evaluation_vocabulary_empty", "vocabulary_source_empty"],
    prerequisite: "an authority contributed no term, so an empty vocabulary agreed with every line",
  },
  {
    id: "scanned_layer_populated",
    codes: ["scanned_layer_empty"],
    prerequisite: "the product/prompt layer resolved to no file, so nothing was examined",
  },
  {
    id: "exemptions_expire",
    codes: ["exemption_expired", "exemption_unused", "exemption_unreasoned"],
    prerequisite:
      "an exemption row outlived what it was written for, so the vocabulary it hides is not the criterion's",
  },
  {
    id: "no_evaluation_vocabulary_in_the_product_layer",
    codes: [
      "task_id_in_the_product_layer",
      "declared_dimension_in_the_product_layer",
      "criterion_field_in_the_product_layer",
    ],
  },
]);

function ruleChecks(findings) {
  const checks = RULES.map((rule) => {
    const hits = findings.filter((finding) => rule.codes.includes(finding.code));
    if (hits.length === 0) return { id: rule.id, status: "passed" };
    const named = hits.map((finding) => `${finding.code}:${finding.member}`);
    return rule.prerequisite === undefined
      ? { id: rule.id, status: "failed", findings: named }
      : { id: rule.id, status: "not_measured", findings: named, reason: rule.prerequisite };
  });
  const covered = RULES.flatMap((rule) => rule.codes);
  for (const finding of findings) {
    if (covered.includes(finding.code)) continue;
    checks.push({
      id: `unclassified:${finding.code}`,
      status: "failed",
      findings: [`${finding.code}:${finding.member}`],
    });
  }
  return checks;
}

/**
 * @param {{
 *   root?: string,
 *   overrides?: Record<string, string>,
 *   authorities?: {
 *     loaded?: Awaited<ReturnType<typeof loadAuthorities>>,
 *     taskIds?: string[],
 *     criterionFields?: string[],
 *   }
 * }} options
 */
export async function checkEvaluationSpecIsolation({ root = repositoryRoot, overrides = {}, authorities = {} } = {}) {
  const read = (relativePath) => overrides[relativePath] ?? readFileSync(path.join(root, relativePath), "utf8");
  const findings = [];
  const push = (code, member, detail, extra = {}) => findings.push({ code, member, detail, ...extra });

  const loaded = authorities.loaded ?? (await loadAuthorities());
  for (const problem of loaded.problems)
    push(
      "authority_unreadable",
      problem.path,
      `${problem.path} did not load (${problem.reason}), so the vocabulary it declares is unknown - this gate cannot ` +
        "read the terms it would refuse, and an unknown vocabulary must not print as a smaller green one",
    );
  const { criteria, preconditions, actionHints, sweepTasks } = loaded;
  const taskIds = authorities.taskIds ?? rotationTaskIds({ actionHints, sweepTasks });
  const criterionFields =
    authorities.criterionFields ??
    (await criterionFieldNames(
      await criterionSources(root, (file) => read(path.relative(root, file).replace(/\\/gu, "/"))),
    ));

  // THE VOCABULARY.
  if (taskIds.length === 0)
    push(
      "vocabulary_source_empty",
      VOCABULARY_SOURCES.tasks,
      "this module declares no task id, so a product line naming one agrees with an empty vocabulary",
    );
  if (criterionFields.length === 0)
    push(
      "vocabulary_source_empty",
      VOCABULARY_SOURCES.criteria,
      "this module declares no criterion field name, so the verdict vocabulary is not being read at all",
    );
  const extents = declaredExtents({ criteria, preconditions });
  if (extents.length === 0)
    push(
      "vocabulary_source_empty",
      `${VOCABULARY_SOURCES.criteria}/${VOCABULARY_SOURCES.tasks}`,
      "neither authority declares a shape criterion's extent, so no dimension is watched",
    );
  const { terms, declared } = await evaluationVocabulary({ criteria, preconditions, taskIds, criterionFields });
  if (terms.length === 0)
    push(
      "evaluation_vocabulary_empty",
      VOCABULARY_SOURCES.tasks,
      "the authorities derived no term at all, so this gate would pass over every line it exists to refuse",
    );

  // THE POPULATION.
  const scanned = scannedFiles(root);
  if (scanned.files.length === 0)
    push(
      "scanned_layer_empty",
      SCANNED_ROOTS.join(","),
      "the product/prompt layer resolved to no text file, so nothing was examined",
    );

  // THE PROPERTY. The scan runs over the DECLARED set, because the exemption rows have to be checked against the lines
  // that name them (`exemption_unused`) before they are skipped.
  const named = vocabularyFindings(scanned.files, declared, read);
  for (const finding of named) {
    if (Object.hasOwn(SHARED_WITH_THE_PRODUCT_LAYER, finding.term)) continue;
    push(
      TERM_KINDS[finding.kind].code,
      `${finding.file}:${String(finding.line)}:${finding.term}`,
      `${TERM_KINDS[finding.kind].because} Derived from ${finding.because}.`,
      { file: finding.file, line: finding.line, term: finding.term, kind: finding.kind },
    );
  }
  for (const exemption of exemptionFindings(declared, named)) push(exemption.code, exemption.member, exemption.detail);

  findings.sort((left, right) => `${left.code}:${left.member}`.localeCompare(`${right.code}:${right.member}`));
  const checks = ruleChecks(findings);
  const status = statusOf(checks);
  const countByKind = (kind) => terms.filter((entry) => entry.kind === kind).length;
  return Object.freeze({
    gate,
    status,
    examined: Object.freeze({
      files: scanned.files.length,
      terms: terms.length,
      skippedEntries: scanned.skipped.length,
      taskIds: countByKind("task_id"),
      declaredDimensions: countByKind("declared_dimension"),
      criterionFields: countByKind("criterion_field"),
      exemptedTerms: Object.keys(SHARED_WITH_THE_PRODUCT_LAYER).length,
    }),
    extents: Object.freeze(extents.map((extent) => `${String(extent.width)}x${String(extent.height)}`)),
    skipped: scanned.skipped,
    findings: Object.freeze(findings),
    checks: Object.freeze(checks),
  });
}

/** The one place a status becomes an exit code: blocked is 2 because nothing was measured, failed is 1. */
export function exitCodeOf(status) {
  if (status === "passed") return 0;
  return status === "blocked" ? 2 : 1;
}

/**
 * The verdict from the per-rule outcomes: `blocked` when a rule could not be measured at all, because a reading over a
 * population that was never derived must not print as a green one.
 */
function statusOf(checks) {
  if (checks.some((check) => check.status === "not_measured")) return "blocked";
  return checks.some((check) => check.status === "failed") ? "failed" : "passed";
}

export function renderReport(result) {
  const lines = [
    `examined ${String(result.examined.files)} file(s) · ${String(result.examined.terms)} term(s)`,
    `vocabulary · task ids ${String(result.examined.taskIds)} · declared dimensions ` +
      `${String(result.examined.declaredDimensions)} (${result.extents.join(",") || "none"}) · criterion fields ` +
      `${String(result.examined.criterionFields)} · exempt ${String(result.examined.exemptedTerms)}`,
    `scanned layer · ${SCANNED_ROOTS.join(", ")} · ${String(result.examined.skippedEntries)} non-text entr(ies) skipped`,
  ];
  for (const finding of result.findings) lines.push(`${finding.code}: ${finding.member} · ${finding.detail}`);
  lines.push(`${gate}: ${result.status} (${String(result.findings.length)} finding(s))`);
  lines.push(
    JSON.stringify({ gate: result.gate, examined: result.examined, checks: result.checks, status: result.status }),
  );
  return { lines, exitCode: exitCodeOf(result.status) };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkEvaluationSpecIsolation();
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = exitCodeOf(result.status);
  } else {
    const { lines, exitCode } = renderReport(result);
    process.stdout.write(`${lines.join("\n")}\n`);
    process.exitCode = exitCode;
  }
}
