#!/usr/bin/env node
/**
 * A fail-closed state must tell the player what to do next - and the answer must be the product's.
 *
 * WHY. `dialogue-web/src/composed-problem-view.ts` words every refusal the two browser contracts can
 * produce: fifty-five sentence families over sixty-one tavern codes and twenty-three game ones. The
 * sentence pair was the whole answer until now, and the card that shows it (`ProblemView`) carried one
 * control for all of them: the read taken again. So `turn_busy` (the Host is working), `session_expired`
 * (nothing can be read until GameBuddy starts again) and `payload_too_large` (send a smaller message)
 * each offered the same press, and for every one of them it was a step that cannot help. The opposite
 * defect is the same defect: a card that says "nothing can be done" where the product does have a
 * control one surface away is a promise withdrawn.
 *
 * THE ANSWER IS NOW A TYPE (`ProblemStep`, four kinds - `control`, `outside_surface`, `self_heals`,
 * `no_step`), required by `sentence(title, detail, step)`, so a family without one does not compile.
 * This gate is the other half: a type can be satisfied with a control id that names nothing, a
 * "clears by itself" that does not clear, or a "nothing to do" where a control exists.
 *
 * WHAT IT ASSERTS, per population member:
 *
 *   1. it HAS a step (a member with no answer is the finding, and the symmetric difference against the
 *      declarations is printed both ways, so a step declared for a member nobody enumerates shows up
 *      too);
 *   2. the step's own fields are inside the closed vocabulary (`outside_surface.step`,
 *      `self_heals.because`, `no_step.because` are unions in the product; a free-text answer would
 *      make every later reading of this gate a matter of opinion);
 *   3. every `control.id` names a marker the product really puts on an element - `data-testid="x"`,
 *      `data-testid={CONST}` with `CONST` a literal declared in the web sources, or the bare
 *      `data-x` markers the panels use. A control id is a claim that the player can press something,
 *      so it is checked against the markup rather than trusted;
 *   4. every `control` whose control is NOT the card's own (`elsewhere`) has `said_as` as a literal
 *      substring of that family's own `detail` in the default catalogue. This is the one place the
 *      claim "the sentence already tells you which control" can be held to account, and a family
 *      whose sentence does not say it is named;
 *   5. every phase of `GAME_SESSION_PHASES` still offers at least one forward action, and every
 *      action it offers is a member of the declared step vocabulary - read off the derivation's own
 *      `build(...)` calls. The vocabulary is TWO unions at its owning layer, and the gate demands an
 *      in-system step:
 *        - `InSystemAction` is a step taken inside GameBuddy (a control this surface draws, the
 *          shell's surface switch, the game's own progress);
 *        - `OutOfBandIntervention` is a step that leaves the software (`restart_gamebuddy`).
 *      A non-terminal phase whose steps are ALL interventions is `phase_without_in_system_step`,
 *      naming the phase and the step it is owed. This was the hole: the rule used to be "at least
 *      one forward action", `restart_gamebuddy` is a declared action, so `crashed ->
 *      ["restart_gamebuddy"]` passed while a browser player had no button - it took a live run to
 *      find, and the phase that shipped it was `game_ended` (`6a822da9` retired it). The one phase
 *      that is intervention-only today is declared in `INTERVENTION_ONLY_DEBT` with the step it
 *      needs and the Host record that owns it; that entry EXPIRES by itself (see its own comment).
 *   6. a `self_heals` step's REASON is held to its own evidence. Union membership is not evidence: the
 *      reason is a claim about the Host ("it ends its own work", "the stream catches the page up") and a
 *      claim nobody can read is the alibi this item exists for. So `host_retries` is accepted only when
 *      the Chat turn ledger really does reach a terminal from a level where no live turn is held - a
 *      settlement that rereads the turn durably and names the holding statuses.
 *      Absent evidence is `self_heals_without_evidence`, naming the step and the thing not found. This
 *      was the hole that certified two shipped defects: `turn_busy` said "the Host is working, and it
 *      ends its own work" over a crashed turn nothing settled, and the gate printed `passed`.
 *   7. every non-terminal `ChatTurnLedger["status"]` has a reachable terminal in the same population
 *      (`hold_without_reachable_release`). A holding state whose only release is a transition no code
 *      performs is the zombie turn; prose about it is not a release.
 *
 * THE POPULATION IS DERIVED from declarations the product already owns: `PROBLEM_CODES` (the browser
 * mirror of the tavern contract's closed union), `GAME_PROBLEM_CODES`, the turn's
 * `TURN_PROBLEM_CODES`, the classifier's `PROVIDER_FAILURES`, `GAME_SESSION_PHASES` with the two
 * halves of the step vocabulary (`InSystemAction`, `OutOfBandIntervention`), and the members of the
 * `ChatTurnLedger` union (their `status` literals, split into terminal and holding by the product's
 * own `isTerminalTurnStatus`). A code, a turn status or a step added anywhere joins this gate without
 * an edit here; the counts are printed per axis - including `phases examined N · with an in-system
 * step M · intervention-only K` - and an empty population is `blocked` with exit 1, because a gate
 * that examined nothing has not passed.
 *
 * WHAT IT DOES NOT ASSERT, stated so a green run is not read as more than it is: that a named control
 * is *enabled* in the state the sentence describes, and that pressing it reaches the Host. Both need a
 * browser and a fixture per state; the first is asserted for the whole-window card by
 * `dialogue-web/tests/first-viewport-forward-path.spec.ts`, which mounts every tavern code at 400x800
 * and requires either an enabled control or a step sentence inside the first viewport. The Game
 * surface's controls are measured there too.
 *
 * Nor does it assert that a release it found is the one the player's situation takes: the ledger graph
 * says a terminal is reachable from a holding status, not that every refusal path leads there. The
 * reason `stream_resumes` has no reader here is stated rather than papered over: a step that waits on
 * the event stream is `self_heals_without_evidence` until this gate learns to read a resume path,
 * because an unread reason must fail closed rather than pass on a union.
 *
 * red-proof: inject  a family loses its step argument (`sentence(title, detail)`) -> the typecheck
 *                    reports `TS2554: Expected 3 arguments, but got 2` in
 *                    dialogue-web/src/composed-problem-view.ts, and a control id that names no marker
 *                    (`message-delete` -> `message-del` ) is `control_id_not_a_control` naming that
 *                    family (gates/product/check-fail-closed-forward-path.test.mjs)
 * red-proof: history `6a822da9^` - the shape a live run measured, where a crash and the player's own
 *                    quit both reached a phase whose only step was the tray quit - reads
 *                    `phase_without_in_system_step: phase/game_ended` and exits 1; the phase that
 *                    entry retired (`ended_attempt_ready -> activate`) is why HEAD reads 18 of 19
 *                    phases with an in-system step (gates/product/check-fail-closed-forward-path.test.mjs)
 */

export const gateDeclaration = {
  id: "check-fail-closed-forward-path",
  domain: "product",
  tier: "l0",
  kind: "totality",
};

import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { blockedOnEmptyPopulation } from "../../tools/lib/gate-population.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const ROOT = repositoryRoot(import.meta.url);
const WEB_ROOT = join(ROOT, "dialogue-web");
const SRC_ROOT = join(WEB_ROOT, "src");
const HOST_SRC = join(ROOT, "host", "src");
/** The TypeScript compiler the web workspace builds with: the same parser, not a second spelling of it. */
const typescript = createRequire(join(WEB_ROOT, "package.json"))("typescript");

export const SOURCES = {
  tavernApi: join(SRC_ROOT, "reference-pipeline-api.ts"),
  gameApi: join(SRC_ROOT, "composed-reference-game-browser-api.ts"),
  problemView: join(SRC_ROOT, "composed-problem-view.ts"),
  turnFailure: join(SRC_ROOT, "components", "turn-failure-text.ts"),
  lifecycle: join(SRC_ROOT, "game-lifecycle-controls.ts"),
  catalogue: join(SRC_ROOT, "i18n.ts"),
  srcRoot: SRC_ROOT,
  // The Chat turn's own state machine: the ledger whose `status` the twelve refusals above wait on.
  turnLedger: join(HOST_SRC, "tavern", "chat-thread-store.ts"),
  turnRecovery: join(
    HOST_SRC,
    "continuity-semantic-production-coordinator",
    "continuity-semantic-production-coordinator.internal.ts",
  ),
  // The Host's own record of the terminals no in-process transition leaves. `launch_quarantined`
  // there is why `launch_failed` has a tray quit and no press, and it is the authority the one
  // intervention-only debt entry rests on.
  trappedTerminals: join(HOST_SRC, "games", "stardew", "lifecycle", "stardew-game-lifecycle-state.internal.ts"),
};

/**
 * The falsifier seam: run the same checks over another tree.
 *
 * `gates/product/check-fail-closed-forward-path.test.mjs` turns each finding red by pointing one source at a
 * throwaway copy - so the proof drives the gate's own readers rather than a second implementation of
 * them. Nothing else swaps a source; the default run reads the real tree above.
 */
export function checkForwardPathOf(overrides) {
  const saved = { ...SOURCES };
  Object.assign(SOURCES, overrides);
  try {
    return checkForwardPath();
  } finally {
    Object.assign(SOURCES, saved);
  }
}

const STEP_KINDS = Object.freeze(["control", "outside_surface", "self_heals", "no_step"]);
/**
 * The closed vocabulary of `outside_surface.step`, which means "off this card" - NOT "off the
 * software". Read against where each is drawn: `open_settings` is a press in this window (the
 * AppBar's Settings surface), while `retry_bootstrap` ("open GameBuddy again") and
 * `restart_gamebuddy` ("start it again, then open the page it shows") both leave the software. The
 * phase rule below is the one that reads that difference; this list only holds the kind's members
 * closed.
 */
const OUTSIDE_SURFACE_STEPS = Object.freeze(["open_settings", "retry_bootstrap", "restart_gamebuddy"]);
const SELF_HEALS_REASONS = Object.freeze(["host_retries", "stream_resumes"]);
const NO_STEP_REASONS = Object.freeze(["over_a_ceiling", "already_true", "not_this_artifact"]);

/**
 * The phases whose only step leaves the software today, each with the step it is owed and the Host
 * record that owes it.
 *
 * AN ENTRY IS A DEBT, NOT A DECISION, and it EXPIRES MECHANICALLY - `stale_intervention_only_exemption`
 * turns red in all three directions that would make it a lie: the phase gains an in-system step (the
 * debt is paid), the phase leaves `GAME_SESSION_PHASES` (the entry excuses nothing), or the Host
 * stops declaring `trapped` in `STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS` (the terminal is no longer
 * terminal, so a press must exist). The entry is therefore deleted rather than kept, and it cannot
 * outlive its own reason.
 */
export const INTERVENTION_ONLY_DEBT = Object.freeze([
  Object.freeze({
    phase: "launch_failed",
    /** The Host terminal this phase is the surface's word for, read from the record that declares it. */
    trapped: "launch_quarantined",
    /** The in-system step the phase is owed, in the product's own words. */
    needs:
      "a recovery press for a launch that never created a runtime: the `never_spawned` proof kind, which " +
      "releases the installation on evidence of non-existence (`STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS`)",
  }),
]);

/**
 * What each reason owes, in the words of the failure a missing one is. A reason absent here has no
 * reader in this gate at all, and a step waiting on it fails closed - see `selfHealsEvidence`.
 */
const MISSING_EVIDENCE = Object.freeze({
  host_retries:
    "no settlement rereads the turn durably and names a holding status, so nothing the Host does ends a turn whose owner is gone",
  stream_resumes: "this gate reads no event-stream resume path, so the claim cannot be checked here",
});

// ---------------------------------------------------------------------------------------------------
// TypeScript reading: declarations, not text
// ---------------------------------------------------------------------------------------------------

function parseFile(path) {
  const kind = path.endsWith(".tsx") ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS;
  return typescript.createSourceFile(path, readFileSync(path, "utf8"), typescript.ScriptTarget.Latest, true, kind);
}

/** Every `const <name> = <initializer>` the file declares, nested scope included. */
function constantsOf(sourceFile) {
  const constants = new Map();
  const visit = (node) => {
    if (typescript.isVariableDeclaration(node) && typescript.isIdentifier(node.name) && node.initializer !== undefined)
      constants.set(node.name.text, node.initializer);
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return constants;
}

/** `x as const`, `(x)`, `x satisfies T` and `Object.freeze(x)` all still name `x`. */
function unwrap(node) {
  let current = node;
  while (
    typescript.isAsExpression(current) ||
    typescript.isParenthesizedExpression(current) ||
    typescript.isSatisfiesExpression(current) ||
    typescript.isNonNullExpression(current)
  )
    current = current.expression;
  if (
    typescript.isCallExpression(current) &&
    typescript.isPropertyAccessExpression(current.expression) &&
    current.expression.name.text === "freeze" &&
    current.arguments.length === 1
  )
    return unwrap(current.arguments[0]);
  return current;
}

/** Every string literal inside a node, in source order: a union's members, an array's items. */
function stringLiterals(node) {
  const values = [];
  const visit = (current) => {
    if (typescript.isStringLiteral(current)) values.push(current.text);
    typescript.forEachChild(current, visit);
  };
  visit(node);
  return values;
}

function resolveImportedStringArray(sourceFile, name) {
  for (const statement of sourceFile.statements) {
    if (!typescript.isImportDeclaration(statement) || !typescript.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith(".")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !typescript.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.name.text !== name) continue;
      const dir = resolve(sourceFile.fileName, "..");
      const target = specifier.endsWith(".js")
        ? resolve(dir, `${specifier.slice(0, -3)}.ts`)
        : resolve(dir, `${specifier}.ts`);
      if (statSync(target, { throwIfNoEntry: false })?.isFile()) {
        return stringArray(parseFile(target), (element.propertyName ?? element.name).text);
      }
    }
  }
  return null;
}

/** The string members of a string-literal array constant, by name (following a relative import when moved). */
function stringArray(sourceFile, name) {
  const initializer = constantsOf(sourceFile).get(name);
  if (initializer !== undefined) return stringLiterals(unwrap(initializer));
  return resolveImportedStringArray(sourceFile, name);
}

/** The properties of an object literal (symbol-named, string-literal-named and identifier-named). */
function objectProperties(node) {
  const literal = unwrap(node);
  if (!typescript.isObjectLiteralExpression(literal)) return null;
  const properties = new Map();
  for (const property of literal.properties) {
    if (!typescript.isPropertyAssignment(property)) continue;
    const name = property.name;
    const key = typescript.isIdentifier(name) || typescript.isStringLiteral(name) ? name.text : null;
    if (key !== null) properties.set(key, property.initializer);
  }
  return properties;
}

/** `labels.problemFooDetail` -> `problemFooDetail`; anything else -> null. */
function catalogueKey(node) {
  const unwrapped = unwrap(node);
  if (
    typescript.isPropertyAccessExpression(unwrapped) &&
    typescript.isIdentifier(unwrapped.expression) &&
    unwrapped.expression.text === "labels"
  )
    return unwrapped.name.text;
  return null;
}

/**
 * One `ProblemStep` literal, resolved.
 *
 * A step is either written where it is used or named by a constant beside the families that share it
 * (`RETRY_READ`, `HOST_RETRIES`, ...), so an identifier is followed to its declaration in the same
 * file. A node this reader cannot resolve is `null`, and the caller reports it: an answer nobody can
 * read is not an answer.
 */
function readStep(node, constants) {
  const value = unwrap(node);
  if (typescript.isIdentifier(value)) {
    const declaration = constants.get(value.text);
    return declaration === undefined ? null : readStep(declaration, constants);
  }
  const properties = objectProperties(value);
  if (properties === null) return null;
  const literal = (key) => {
    const property = properties.get(key);
    if (property === undefined) return null;
    let node = unwrap(property);
    // A field may name a constant (`id: PROBLEM_RETRY_READ`), so an identifier is followed to its
    // declaration for the same reason a whole step is: the value is what the product declared.
    for (let hops = 0; hops < 8 && typescript.isIdentifier(node); hops += 1) {
      const declaration = constants.get(node.text);
      if (declaration === undefined) return null;
      node = unwrap(declaration);
    }
    return typescript.isStringLiteral(node) ? node.text : null;
  };
  const step = { kind: literal("kind"), id: literal("id"), step: literal("step"), because: literal("because") };
  const elsewhere = properties.get("elsewhere");
  if (elsewhere !== undefined) {
    const saidAs = objectProperties(elsewhere);
    const phrase = saidAs === null ? undefined : saidAs.get("said_as");
    step.said_as =
      phrase === undefined ? null : typescript.isStringLiteral(unwrap(phrase)) ? unwrap(phrase).text : null;
  }
  return step;
}

/**
 * The `sentence(title, detail, step)` call a family returns, as its three arguments.
 *
 * A family is `const name: ProblemSentence = (labels) => sentence(...)`, occasionally wrapped in
 * parentheses; the game map's one templated entry is the same call inside an object literal. Anything
 * that is not that shape is reported rather than guessed at.
 */
function sentenceCall(node) {
  const visit = (current) => {
    if (
      typescript.isCallExpression(current) &&
      typescript.isIdentifier(current.expression) &&
      current.expression.text === "sentence"
    )
      return current;
    let found = null;
    typescript.forEachChild(current, (child) => {
      if (found === null) found = visit(child);
    });
    return found;
  };
  return visit(unwrap(node));
}

// ---------------------------------------------------------------------------------------------------
// The declarations this gate derives its population and its answers from
// ---------------------------------------------------------------------------------------------------

function readViews() {
  const problemFile = parseFile(SOURCES.problemView);
  const problemConstants = constantsOf(problemFile);
  const families = new Map();
  for (const [name, initializer] of problemConstants) {
    const call = sentenceCall(initializer);
    if (call === null) continue;
    families.set(name, {
      detailKey: call.arguments.length > 1 ? catalogueKey(call.arguments[1]) : null,
      step: call.arguments.length > 2 ? readStep(call.arguments[2], problemConstants) : null,
    });
  }
  return { families, problemConstants };
}

/** One member's answer: the step, and the catalogue key its own sentence is. */
function tavernMembers() {
  const problemFile = parseFile(SOURCES.problemView);
  const { families } = readViews();
  const codes = stringArray(parseFile(SOURCES.tavernApi), "PROBLEM_CODES");
  const sentences = objectProperties(constantsOf(problemFile).get("PROBLEM_SENTENCES") ?? problemFile);
  return (codes ?? []).map((code) => {
    const family = sentences === null ? undefined : sentences.get(code);
    const familyName = family !== undefined && typescript.isIdentifier(unwrap(family)) ? unwrap(family).text : null;
    const resolved = familyName === null ? null : (families.get(familyName) ?? null);
    return {
      axis: "tavern",
      member: code,
      family: familyName,
      detailKey: resolved?.detailKey ?? null,
      step: resolved?.step ?? null,
    };
  });
}

function gameMembers() {
  const problemFile = parseFile(SOURCES.problemView);
  const problemConstants = constantsOf(problemFile);
  const { families } = readViews();
  const codes = stringArray(parseFile(SOURCES.gameApi), "GAME_PROBLEM_CODES");
  const views = objectProperties(problemConstants.get("GAME_PROBLEM_VIEWS"));
  return (codes ?? []).map((code) => {
    const entry = views === null ? undefined : views.get(code);
    if (entry === undefined) return { axis: "game", member: code, family: null, detailKey: null, step: null };
    // A view is written in place (`gameUnavailable`) or named beside it (`refused(family)`), so an
    // identifier is followed to its declaration before anything is read: `game_unavailable` is the
    // one named view, and reading the name instead of the view reported a family that has a step as
    // one that has none.
    let value = unwrap(entry);
    for (let hops = 0; hops < 8 && typescript.isIdentifier(value); hops += 1) {
      const declaration = problemConstants.get(value.text);
      if (declaration === undefined) break;
      value = unwrap(declaration);
    }
    // `refused(family)` / `unsettled(family)` name a family; `game_unavailable` writes its templated
    // sentence in place, so its own `sentence(...)` call is read instead.
    if (
      typescript.isCallExpression(value) &&
      value.arguments.length === 1 &&
      typescript.isIdentifier(unwrap(value.arguments[0]))
    ) {
      const familyName = unwrap(value.arguments[0]).text;
      const resolved = families.get(familyName) ?? null;
      return {
        axis: "game",
        member: code,
        family: familyName,
        detailKey: resolved?.detailKey ?? null,
        step: resolved?.step ?? null,
      };
    }
    const call = sentenceCall(value);
    const step = call === null ? null : readStep(call.arguments[2], problemConstants);
    return { axis: "game", member: code, family: `${code} (inline)`, detailKey: null, step: step ?? null };
  });
}

function turnMembers() {
  const apiFile = parseFile(SOURCES.tavernApi);
  const turnFile = parseFile(SOURCES.turnFailure);
  const turnConstants = constantsOf(turnFile);
  const steps = objectProperties(turnConstants.get("TURN_FAILURE_STEPS"));
  const byCode = objectProperties(turnConstants.get("byCode"));
  const byProvider = objectProperties(turnConstants.get("byProviderFailure"));
  const members = [];
  for (const [axis, codes] of [
    ["turn", stringArray(apiFile, "TURN_PROBLEM_CODES") ?? []],
    ["provider", stringArray(apiFile, "PROVIDER_FAILURES") ?? []],
  ]) {
    for (const code of codes) {
      const declared = steps === null ? undefined : steps.get(code);
      const detail = (axis === "turn" ? byCode : byProvider)?.get(code);
      members.push({
        axis,
        member: code,
        family: `turn-failure-text.ts ${code}`,
        detailKey: detail === undefined ? null : catalogueKey(detail),
        step: declared === undefined ? null : readStep(declared, turnConstants),
      });
    }
  }
  return members;
}

/**
 * The Game phases and the forward actions their own derivation offers, classified by the two halves
 * of the step vocabulary the product declares.
 *
 * A phase's steps come from the derivation's own calls. Every one of them names a phase in its first
 * argument and the steps it offers in its third, and the callee may be `build` or a wrapper this
 * module defines around it (`inFarm`, the attached block's one-line pass-through): requiring the
 * callee to be named `build` is how ten of nineteen phases stopped being read when `9682e223`
 * introduced that wrapper, so the call is recognised by what it declares instead of by its name.
 * Two of the calls pass a variable (`phase`) or a ternary, so the phase names are read from the
 * argument's own initializer rather than from a list retyped here. Which step is pressable is the
 * product's own declaration too (`InSystemAction` / `OutOfBandIntervention`): this gate classifies
 * nothing by a list of its own, so a step added to either half is classified where it is written.
 */
function phaseMembers() {
  const file = parseFile(SOURCES.lifecycle);
  const constants = constantsOf(file);
  const phases = stringArray(file, "GAME_SESSION_PHASES") ?? [];
  const phaseNames = new Set(phases);
  const inSystem = new Set(stringLiterals(unionTypeMembers(file, "InSystemAction")));
  const outOfBand = new Set(stringLiterals(unionTypeMembers(file, "OutOfBandIntervention")));
  const offered = new Map();
  const visit = (node) => {
    if (typescript.isCallExpression(node) && node.arguments.length >= 3) {
      const phaseArgument = unwrap(node.arguments[0]);
      const named = stringLiterals(
        typescript.isIdentifier(phaseArgument)
          ? unwrap(constants.get(phaseArgument.text) ?? phaseArgument)
          : phaseArgument,
      ).filter((name) => phaseNames.has(name));
      if (named.length > 0) {
        const actions = stringLiterals(unwrap(node.arguments[2]));
        for (const phase of named) offered.set(phase, [...(offered.get(phase) ?? []), ...actions]);
      }
    }
    typescript.forEachChild(node, visit);
  };
  visit(file);
  return {
    inSystem,
    outOfBand,
    members: phases.map((phase) => {
      const actions = offered.get(phase) ?? [];
      return {
        axis: "phase",
        member: phase,
        family: `GAME_SESSION_PHASES ${phase}`,
        detailKey: null,
        step: null,
        actions,
        inSystemActions: actions.filter((action) => inSystem.has(action)),
        interventions: actions.filter((action) => outOfBand.has(action)),
      };
    }),
  };
}

/** The members of a `type Name = "a" | "b";` union alias, as declaration nodes. */
function unionTypeMembers(sourceFile, name) {
  let found = typescript.factory.createUnionTypeNode([]);
  const visit = (node) => {
    if (typescript.isTypeAliasDeclaration(node) && node.name.text === name) found = node.type;
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * The Host's own record of the lifecycle states no in-process transition leaves, by state.
 *
 * It is the authority the one intervention-only debt rests on: while `launch_quarantined` is trapped,
 * a launch whose outcome nobody knows has no egress inside the Host, so the surface's word for it
 * (`launch_failed`) can honestly name nothing but the tray quit. The record's entries are prose, so a
 * state present with a non-empty reason is what "still declared" means here.
 */
function trappedTerminals() {
  const file = parseFile(SOURCES.trappedTerminals);
  const declaration = constantsOf(file).get("STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS");
  const properties = declaration === undefined ? null : objectProperties(declaration);
  const trapped = new Map();
  if (properties !== null)
    for (const [state, initializer] of properties)
      trapped.set(state, stringLiterals(initializer).join("").trim().length > 0);
  return trapped;
}

/**
 * The declared debt, resolved against the tree it claims something about: the entries that still
 * excuse a phase, and the finding for every entry that does not.
 *
 * The three expiry directions are checked here rather than described, so "declared with an owner and
 * an expiry" is a reading of the product instead of a note beside it.
 */
function resolvedDebt(phases, trapped) {
  const byPhase = new Map();
  const findings = [];
  for (const entry of INTERVENTION_ONLY_DEBT) {
    const member = phases.members.find((phase) => phase.member === entry.phase);
    if (member === undefined) {
      findings.push(
        finding(
          "stale_intervention_only_exemption",
          `${entry.phase} is not a phase this surface can be in, so the entry excuses nothing`,
        ),
      );
      continue;
    }
    if (member.inSystemActions.length > 0) {
      findings.push(
        finding(
          "stale_intervention_only_exemption",
          `${entry.phase} now names ${member.inSystemActions.join("/")}, so the debt is paid and the entry must go`,
        ),
      );
      continue;
    }
    if (trapped.get(entry.trapped) !== true) {
      findings.push(
        finding(
          "stale_intervention_only_exemption",
          `${entry.phase} rests on the Host trapping ${entry.trapped}, which STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS ` +
            `no longer declares as a terminal no transition leaves - so a press must exist and the entry must go`,
        ),
      );
      continue;
    }
    byPhase.set(entry.phase, entry);
  }
  return { byPhase, findings };
}

// ---------------------------------------------------------------------------------------------------
// The Chat turn's state machine: the states the two shipped defects lived in
// ---------------------------------------------------------------------------------------------------

/**
 * `ChatTurnLedger` is a union of member types, and each member declares its own `status` literal. The
 * states therefore come from the type rather than from a list here: a status added to a member joins
 * the population of its own accord, and one whose member type is deleted leaves it.
 */
function turnStates() {
  const file = parseFile(SOURCES.turnLedger);
  const members = typeAliasTypes(file);
  const terminal = terminalStatuses(file);
  const states = [];
  for (const name of typeReferenceNames(unionTypeMembers(file, "ChatTurnLedger"))) {
    const status = statusLiteralOf(members.get(name));
    if (status !== null) states.push(status);
  }
  const holding = states.filter((status) => !terminal.has(status));
  const releases = releaseGraph(file, states);
  return {
    states,
    holding,
    terminal: states.filter((status) => terminal.has(status)),
    reaches: new Map(holding.map((status) => [status, reachableTerminals(status, releases, terminal)])),
  };
}

/** Every type alias in a file, by name, as its right-hand type. */
function typeAliasTypes(sourceFile) {
  const aliases = new Map();
  const visit = (node) => {
    if (typescript.isTypeAliasDeclaration(node)) aliases.set(node.name.text, node.type);
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return aliases;
}

/** The type names a node refers to, in source order: a union's members, a wrapper's argument. */
function typeReferenceNames(node) {
  const names = [];
  const visit = (current) => {
    if (typescript.isTypeReferenceNode(current)) names.push(current.typeName.getText());
    typescript.forEachChild(current, visit);
  };
  visit(node);
  return names;
}

/** The `status: "<literal>"` a member type declares, wherever it sits in that member's own type. */
function statusLiteralOf(node) {
  if (node === undefined) return null;
  let found = null;
  const visit = (current) => {
    if (
      typescript.isPropertySignature(current) &&
      current.name !== undefined &&
      current.name.getText() === "status" &&
      current.type !== undefined &&
      typescript.isLiteralTypeNode(current.type) &&
      typescript.isStringLiteral(current.type.literal)
    )
      found = current.type.literal.text;
    typescript.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

/**
 * The statuses the product calls terminal, by asking the function that says so.
 *
 * `isTerminalTurnStatus` is the one place the answer lives - it decides which transitions the store
 * refuses to make - so the split between holding and terminal is read from its body rather than
 * restated here. A status the predicate does not name is holding, which is the safe direction: it owes
 * a release until the product says otherwise.
 */
function terminalStatuses(sourceFile) {
  let body = null;
  const visit = (node) => {
    if (typescript.isFunctionDeclaration(node) && node.name !== undefined && node.name.text === "isTerminalTurnStatus")
      body = node.body;
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return new Set(body === null ? [] : stringLiterals(body));
}

const isFunctionLike = (node) =>
  typescript.isFunctionDeclaration(node) ||
  typescript.isFunctionExpression(node) ||
  typescript.isArrowFunction(node) ||
  typescript.isMethodDeclaration(node) ||
  typescript.isGetAccessorDeclaration(node);

/**
 * One function's own body, with nested functions left out.
 *
 * A site is the smallest function that contains the write: reading a store factory's whole body would
 * make every status mention every other one through its methods, and a graph where everything reaches
 * everything agrees with itself. This is the same defect the gate exists for, one level down.
 */
function ownBody(node) {
  const statuses = { written: [], named: [] };
  const visit = (current) => {
    if (typescript.isPropertyAssignment(current)) {
      const name = current.name;
      const key = typescript.isIdentifier(name) || typescript.isStringLiteral(name) ? name.text : null;
      const value = unwrap(current.initializer);
      if (key === "status" && typescript.isStringLiteral(value)) statuses.written.push(value.text);
    }
    typescript.forEachChild(current, (child) => {
      if (!isFunctionLike(child)) visit(child);
    });
  };
  if (node.body !== undefined) {
    visit(node.body);
    const literals = [];
    const collect = (current) => {
      if (typescript.isStringLiteral(current)) literals.push(current.text);
      typescript.forEachChild(current, (child) => {
        if (!isFunctionLike(child)) collect(child);
      });
    };
    collect(node.body);
    statuses.named = literals;
  }
  return statuses;
}

function functionLikeNodes(sourceFile) {
  const nodes = [];
  const visit = (node) => {
    if (isFunctionLike(node)) nodes.push(node);
    typescript.forEachChild(node, visit);
  };
  visit(sourceFile);
  return nodes;
}

/**
 * The release graph: `from -> to` when one site both names `from` and writes `to`.
 *
 * This is the only mechanical reading of "a transition exists" available without running the store:
 * a function that checks a holding status and writes a terminal is a release, and one that names a
 * holding status while writing another holding status is the step before it.
 */
function releaseGraph(sourceFile, states) {
  const edges = new Map(states.map((status) => [status, new Set()]));
  for (const node of functionLikeNodes(sourceFile)) {
    const { written, named } = ownBody(node);
    const from = named.filter((value) => states.includes(value));
    const to = written.filter((value) => states.includes(value));
    if (to.length === 0) continue;
    for (const source of from) for (const target of to) if (source !== target) edges.get(source).add(target);
  }
  return { edges };
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
}

/** Every terminal reachable from one holding status by following written transitions. */
function reachableTerminals(start, releases, terminal) {
  const terminals = [];
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const next of releases.edges.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      if (terminal.has(next)) terminals.push(next);
      queue.push(next);
    }
  }
  return terminals;
}

/**
 * A release that does not need the process that wrote the turn: a settlement that REREADS it.
 *
 * The distinguishing shape is the parameter, not the name: a callback that returns the ledger is the
 * only way to close a turn whose in-memory owner no longer exists. `settleAbandonedChatTurnOnStartup`
 * has it (`readTurn: () => Promise<ChatTurnLedger | null>`) and takes the holding statuses from the
 * durable row it read; the pre-fix tree had no such function, which is exactly the zombie turn this
 * evidence requirement was written for.
 */
function durableTurnRereadSettlements(sourceFile, holding) {
  const settlements = [];
  for (const node of functionLikeNodes(sourceFile)) {
    if (!typescript.isFunctionDeclaration(node) || node.name === undefined) continue;
    const rereads = node.parameters.some(
      (parameter) =>
        parameter.type !== undefined &&
        typescript.isFunctionTypeNode(parameter.type) &&
        parameter.type.type.getText().includes("ChatTurnLedger"),
    );
    if (!rereads) continue;
    const closed = ownBody(node).named.filter((value) => holding.includes(value));
    if (closed.length === 0) continue;
    settlements.push({ site: node.name.text, line: lineOf(sourceFile, node), statuses: closed });
  }
  return settlements;
}

/**
 * What each `self_heals` reason is worth, read from the tree rather than from the reason's wording.
 *
 * A reason in the union with no reader here is absent from the map on purpose: a step that waits on it
 * fails closed with the gap named, because a reason this gate cannot read is a reason it cannot certify.
 */
function selfHealsEvidence() {
  const states = turnStates();
  const settlements = durableTurnRereadSettlements(parseFile(SOURCES.turnRecovery), states.holding);
  const evidence = new Map();
  const released = states.holding.filter((status) => states.reaches.get(status).length > 0);
  if (settlements.length > 0 && released.length > 0)
    evidence.set(
      "host_retries",
      `${settlements.map((entry) => `${entry.site}:${entry.line}`).join(", ")} rereads the turn durably and settles ` +
        `${settlements.flatMap((entry) => entry.statuses).join("/")}; ${released.length} of ${states.holding.length} holding ` +
        `statuses reach a terminal (${states.states.length} states read)`,
    );
  return { states, settlements, evidence };
}

/**
 * Every marker the web sources put on an element: `data-testid="x"`, `data-x`, and
 * `data-testid={CONST}` where `CONST` is a string literal declared anywhere in the sources.
 *
 * The panels name their controls with bare `data-*` attributes (`data-world-book-submit`), the
 * message and game surfaces with `data-testid`; both are the product's own vocabulary and a control
 * id has to be one of them.
 */
function controlMarkers() {
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".tsx") || name.endsWith(".ts")) files.push(path);
    }
  };
  walk(SRC_ROOT);
  const literals = new Map();
  const pending = [];
  const markers = new Set();
  for (const path of files) {
    const sourceFile = parseFile(path);
    for (const [name, initializer] of constantsOf(sourceFile)) {
      const value = unwrap(initializer);
      if (typescript.isStringLiteral(value)) literals.set(name, value.text);
    }
    const visit = (node) => {
      if (typescript.isJsxAttribute(node) && typescript.isIdentifier(node.name)) {
        const attribute = node.name.text;
        const initializer = node.initializer;
        if (attribute === "data-testid") {
          if (initializer !== undefined && typescript.isStringLiteral(initializer)) markers.add(initializer.text);
          else if (initializer !== undefined && typescript.isJsxExpression(initializer)) {
            const expression = initializer.expression === undefined ? null : unwrap(initializer.expression);
            if (expression !== null && typescript.isIdentifier(expression)) pending.push(expression.text);
          }
        } else if (attribute.startsWith("data-") && attribute.length > 5) markers.add(attribute.slice(5));
      }
      typescript.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  for (const name of pending) if (literals.has(name)) markers.add(literals.get(name));
  // A computed testid whose name is not a string constant is a prop (`SurfaceView` renders
  // `data-testid={testId}` from its caller): it is reported as unread, never assumed to be a marker.
  return { markers, unread: pending.filter((name) => !literals.has(name)) };
}

/** The catalogue's own message sets, key by key: the default one first, every one for existence. */
function catalogues() {
  const file = parseFile(SOURCES.catalogue);
  const sets = new Map();
  for (const [name, initializer] of constantsOf(file)) {
    const properties = objectProperties(initializer);
    if (properties === null) continue;
    const values = new Map();
    for (const [key, value] of properties) {
      const unwrapped = unwrap(value);
      if (typescript.isStringLiteral(unwrapped)) values.set(key, unwrapped.text);
    }
    if (values.size > 0) sets.set(name, values);
  }
  return sets;
}

// ---------------------------------------------------------------------------------------------------
// The assertions
// ---------------------------------------------------------------------------------------------------

const finding = (code, detail) => ({ code, detail });

/**
 * Whether a phase's whole answer leaves the software: every step it names is an out-of-band
 * intervention, and none is in-system. A step the vocabulary does not declare is not counted here -
 * that is `phase_action_not_declared`'s finding, and calling it out-of-band would be the gate
 * deciding a kind the product never declared.
 */
const isInterventionOnly = (member, outOfBand) =>
  member.actions.length > 0 &&
  member.inSystemActions.length === 0 &&
  member.actions.every((action) => outOfBand.has(action));

/** `+ newly added: [x]` / `- missing: [y]`: a difference, printed in both directions. */
function difference(declared, members) {
  const declaredSet = new Set(declared);
  const memberSet = new Set(members);
  const added = declared.filter((name) => !memberSet.has(name));
  const missing = members.filter((name) => !declaredSet.has(name));
  if (added.length === 0 && missing.length === 0) return "";
  return (
    `${added.length === 0 ? "" : ` + newly added: [${added.join(", ")}]`}` +
    `${missing.length === 0 ? "" : ` - missing: [${missing.join(", ")}]`}`
  );
}

export function checkForwardPath() {
  const findings = [];
  const { markers, unread } = controlMarkers();
  const catalogues = readCatalogues();
  const defaultCatalogue = catalogues.values().next().value ?? new Map();
  const phases = phaseMembers();
  const debt = resolvedDebt(phases, trappedTerminals());
  const selfHeals = selfHealsEvidence();
  const members = [
    ...tavernMembers(),
    ...gameMembers(),
    ...turnMembers(),
    ...phases.members,
    ...turnStateMembers(selfHeals.states),
  ];
  const phaseCounts = {
    examined: phases.members.length,
    withInSystem: phases.members.filter((phase) => phase.inSystemActions.length > 0).length,
    interventionOnly: phases.members.filter((phase) => isInterventionOnly(phase, phases.outOfBand)).length,
    exempt: [...debt.byPhase.keys()],
  };
  findings.push(...debt.findings);

  if (markers.size === 0)
    findings.push(finding("no_control_markers", "no data-testid or data-* marker was read from dialogue-web/src"));
  for (const name of unread)
    console.log(`[forward-path] unread marker: data-testid={${name}} is not a string constant`);
  for (const status of selfHeals.states.holding) {
    const reaches = selfHeals.states.reaches.get(status) ?? [];
    if (reaches.length === 0)
      findings.push(
        finding(
          "hold_without_reachable_release",
          `turn_status/${status} is not a terminal, and no site both names it and writes a terminal, so a turn in ` +
            `this state has no release in the tree`,
        ),
      );
  }

  const answerable = [];
  const answered = [];
  for (const member of members) {
    const label = `${member.axis}/${member.member}`;
    if (member.axis === "phase") {
      if (member.actions.length === 0) findings.push(finding("phase_without_forward_action", label));
      for (const action of member.actions) {
        const inSystem = phases.inSystem.has(action);
        const outOfBand = phases.outOfBand.has(action);
        if (!(inSystem || outOfBand))
          findings.push(
            finding(
              "phase_action_not_declared",
              `${label} offers "${action}", which neither InSystemAction nor OutOfBandIntervention declares`,
            ),
          );
        else if (inSystem && outOfBand)
          findings.push(
            finding(
              "phase_action_double_classified",
              `${label} offers "${action}", which both halves declare, so whether a player can press it is two answers`,
            ),
          );
      }
      // The rule this gate was missing: a phase whose whole answer is a step off the software is a
      // dead end for a player sitting in the browser, whatever the step is called.
      if (isInterventionOnly(member, phases.outOfBand) && !debt.byPhase.has(member.member))
        findings.push(
          finding(
            "phase_without_in_system_step",
            `${label} names only out-of-band intervention(s) ${member.interventions.map((action) => `"${action}"`).join("/")}: ` +
              `a player inside the browser has nothing to press, so the phase needs an InSystemAction`,
          ),
        );
      continue;
    }
    if (member.axis === "turn_status") continue;
    answerable.push(label);
    if (member.step === null) {
      findings.push(finding("step_missing", `${label} (${member.family ?? "no family"}) has no step`));
      continue;
    }
    answered.push(label);
    checkStep(member, label, { findings, markers, defaultCatalogue, catalogues, evidence: selfHeals.evidence });
  }

  // Three populations can be empty, and each is blocked rather than green: a gate that examined
  // nothing agrees with itself, and a vocabulary with no in-system member would make every phase a
  // finding for a reason the tree does not hold.
  const blocked = [];
  if (members.length === 0 || answerable.length === 0)
    blocked.push(
      finding(
        "population_empty",
        `examined ${members.length} members and found ${answerable.length} that owe a step, so this gate agreed with itself`,
      ),
    );
  if (phaseCounts.examined === 0)
    blocked.push(finding("phase_population_empty", "GAME_SESSION_PHASES declared no phase, so no phase was examined"));
  if (phases.inSystem.size === 0)
    blocked.push(
      finding(
        "in_system_vocabulary_empty",
        "InSystemAction declared no member, so no phase could ever name an in-system step",
      ),
    );
  if (blocked.length > 0)
    return {
      status: "blocked",
      findings: [...blocked, ...findings],
      examined: members.length,
      difference: "",
      selfHeals,
      phases: phaseCounts,
    };

  return {
    status: findings.length === 0 ? "passed" : "failed",
    findings,
    examined: members.length,
    difference: difference(answered, answerable),
    selfHeals,
    phases: phaseCounts,
  };
}

/** One member per Chat turn state: it owes a release, not a step, and the loop above holds it to that. */
function turnStateMembers(states) {
  return states.states.map((status) => ({
    axis: "turn_status",
    member: status,
    family: `ChatTurnLedger ${status}`,
    detailKey: null,
    step: null,
  }));
}

/** Every per-member question, in one place, so the loop above reads as the list of them. */
function checkStep(member, label, { findings, markers, defaultCatalogue, catalogues, evidence }) {
  const step = member.step;
  if (!STEP_KINDS.includes(step.kind)) {
    findings.push(finding("step_kind_unknown", `${label} has step kind "${String(step.kind)}"`));
    return;
  }
  if (step.kind === "outside_surface" && !OUTSIDE_SURFACE_STEPS.includes(step.step))
    findings.push(
      finding("step_vocabulary", `${label} outside_surface.step "${String(step.step)}" is not a declared member`),
    );
  if (step.kind === "self_heals" && !SELF_HEALS_REASONS.includes(step.because))
    findings.push(
      finding("step_vocabulary", `${label} self_heals.because "${String(step.because)}" is not a declared member`),
    );
  if (step.kind === "no_step" && !NO_STEP_REASONS.includes(step.because))
    findings.push(
      finding("step_vocabulary", `${label} no_step.because "${String(step.because)}" is not a declared member`),
    );
  // A reason is a claim about the Host, so it is read against the Host: union membership alone told the
  // player to wait for a turn nothing would end, and printed `passed`.
  if (step.kind === "self_heals" && SELF_HEALS_REASONS.includes(step.because) && !evidence.has(step.because))
    findings.push(
      finding(
        "self_heals_without_evidence",
        `${label} (${member.family ?? "no family"}) waits on self_heals:${step.because}, and ${MISSING_EVIDENCE[step.because]}`,
      ),
    );
  if (step.kind !== "control") return;

  if (step.id === null || !markers.has(step.id))
    findings.push(
      finding(
        "control_id_not_a_control",
        `${label} names control "${String(step.id)}", which no element in dialogue-web/src carries`,
      ),
    );
  if (step.said_as === undefined) return;
  if (step.said_as === null || member.detailKey === null) {
    findings.push(
      finding(
        "said_as_unverifiable",
        `${label} says its step is elsewhere, but ${member.detailKey === null ? "its sentence is templated" : "its said_as is not a literal"}`,
      ),
    );
    return;
  }
  const detail = defaultCatalogue.get(member.detailKey) ?? "";
  if (!detail.includes(step.said_as))
    findings.push(
      finding(
        "said_as_not_in_sentence",
        `${label} says the step is elsewhere "${step.said_as}", and ${member.detailKey} reads: ${detail || "(absent)"}`,
      ),
    );
  for (const [name, values] of catalogues) {
    const text = values.get(member.detailKey);
    if (text === undefined || text.length === 0)
      findings.push(finding("said_as_catalogue_gap", `${label}: catalogue ${name} declares no ${member.detailKey}`));
  }
}

/** The catalogue's message sets, keyed by the constant's name (the default set first). */
function readCatalogues() {
  return catalogues();
}

export { controlMarkers, phaseMembers, tavernMembers, gameMembers, turnMembers, turnStates, selfHealsEvidence };

/**
 * The TypeScript readers themselves, for the gates that read the same declarations.
 *
 * `gates/product/check-state-sentences.mjs` holds a player sentence to the steps its state offers, and it reads the
 * lifecycle module's declaration nodes with exactly these - two gates with two copies of "what counts as an object
 * property" is two answers to one question, and the second copy is the one that goes stale.
 */
export { constantsOf, objectProperties, parseFile, stringArray, stringLiterals, unionTypeMembers, unwrap };

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------

function main() {
  const verdict = checkForwardPath();
  const members = [...tavernMembers(), ...gameMembers(), ...turnMembers(), ...phaseMembers().members];
  const count = (axis) => members.filter((member) => member.axis === axis).length;
  const families = new Map();
  const kinds = { control: 0, elsewhere: 0, outside_surface: 0, self_heals: 0, no_step: 0 };
  for (const member of members) {
    if (member.step === null) continue;
    const kind =
      member.step.kind === "control" ? (member.step.said_as === undefined ? "control" : "elsewhere") : member.step.kind;
    kinds[kind] += 1;
    if (member.family !== null) families.set(member.family, kind);
  }
  const familyKinds = { control: 0, elsewhere: 0, outside_surface: 0, self_heals: 0, no_step: 0 };
  for (const kind of families.values()) familyKinds[kind] += 1;
  const elsewhereChecked = members.filter(
    (member) => member.step?.said_as !== undefined && member.step?.said_as !== null,
  ).length;
  console.log(
    `[forward-path] examined ${verdict.examined} (tavern ${count("tavern")}, game ${count("game")}, ` +
      `turn ${count("turn")}, provider ${count("provider")}, game phases ${count("phase")}, ` +
      `chat turn states ${verdict.selfHeals.states.states.length})`,
  );
  const { holding, reaches } = verdict.selfHeals.states;
  const phaseCounts = verdict.phases;
  console.log(
    `[forward-path] phases examined ${phaseCounts.examined} · with an in-system step ${phaseCounts.withInSystem} · ` +
      `intervention-only ${phaseCounts.interventionOnly}` +
      (phaseCounts.exempt.length === 0 ? "" : ` (declared debt: ${phaseCounts.exempt.join(", ")})`),
  );
  for (const entry of INTERVENTION_ONLY_DEBT)
    if (phaseCounts.exempt.includes(entry.phase))
      console.log(
        `[forward-path] intervention-only debt ${entry.phase}: needs ${entry.needs}; rests on ${entry.trapped} in ` +
          `STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS`,
      );
  console.log(
    `[forward-path] chat turn states: holding ${holding.length} (` +
      `${holding.map((status) => `${status}->${reaches.get(status).join("/") || "NOTHING"}`).join(", ")}), ` +
      `terminal ${verdict.selfHeals.states.terminal.join("/")}`,
  );
  for (const because of SELF_HEALS_REASONS) {
    const held = verdict.selfHeals.evidence.get(because);
    console.log(
      `[forward-path] self_heals ${because}: ${held === undefined ? `NO EVIDENCE - ${MISSING_EVIDENCE[because]}` : held}`,
    );
  }
  console.log(
    `[forward-path] codes: control ${kinds.control}, control+elsewhere ${kinds.elsewhere}, ` +
      `outside_surface ${kinds.outside_surface}, self_heals ${kinds.self_heals}, no_step ${kinds.no_step}`,
  );
  console.log(
    `[forward-path] families ${families.size}: control ${familyKinds.control}, control+elsewhere ${familyKinds.elsewhere}, ` +
      `outside_surface ${familyKinds.outside_surface}, self_heals ${familyKinds.self_heals}, no_step ${familyKinds.no_step}; ` +
      `elsewhere claims verified against their sentence: ${elsewhereChecked}`,
  );
  if (verdict.difference.length > 0) console.log(`[forward-path] population vs steps:${verdict.difference}`);
  for (const entry of verdict.findings) console.log(`[forward-path] ${entry.code}: ${entry.detail}`);
  const failed = (code) => verdict.findings.some((entry) => entry.code === code);
  const failedWithPrefix = (prefix) => verdict.findings.some((entry) => entry.code.startsWith(prefix));
  // The rule's own verdict, in one place: blocked is its own answer (the phase population or the
  // in-system vocabulary was empty), and an empty family of findings is not green over either.
  const inSystemFinding =
    failed("phase_without_in_system_step") ||
    failed("phase_action_double_classified") ||
    failedWithPrefix("stale_intervention_only") ||
    failedWithPrefix("intervention_only_debt");
  const phaseInSystemStatus = verdict.status === "blocked" ? "blocked" : inSystemFinding ? "failed" : "passed";
  console.log(
    JSON.stringify({
      gate: "fail-closed-forward-path",
      status: verdict.status,
      examined: verdict.examined,
      checks: [
        {
          id: "step_declared",
          status: failed("step_missing") ? "failed" : verdict.status === "blocked" ? "blocked" : "passed",
        },
        {
          id: "step_vocabulary",
          status: failed("step_vocabulary") || failed("step_kind_unknown") ? "failed" : "passed",
        },
        { id: "control_id_names_a_control", status: failed("control_id_not_a_control") ? "failed" : "passed" },
        { id: "said_as_is_in_the_sentence", status: failedWithPrefix("said_as") ? "failed" : "passed" },
        {
          id: "phase_forward_action",
          status: failed("phase_without_forward_action") || failed("phase_action_not_declared") ? "failed" : "passed",
        },
        {
          id: "phase_in_system_step",
          status: phaseInSystemStatus,
        },
        { id: "self_heals_evidence", status: failed("self_heals_without_evidence") ? "failed" : "passed" },
        {
          id: "turn_status_release",
          status: failed("hold_without_reachable_release") ? "failed" : "passed",
        },
      ],
      findings: verdict.findings,
    }),
  );
  if (verdict.status === "blocked") {
    process.exit(blockedOnEmptyPopulation("forward-path", "this gate examined nothing"));
    process.exit(1);
  }
  process.exit(verdict.findings.length === 0 ? 0 : 1);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
