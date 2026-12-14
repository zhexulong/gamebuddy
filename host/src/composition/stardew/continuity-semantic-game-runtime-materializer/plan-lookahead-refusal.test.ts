import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compilePlanScript,
  lookaheadIneligibility,
  planActionsFromRegistrations,
} from "../../../games/stardew/tools/body-program-script.js";
import type {
  ActionRegistration,
  BodyProgramStopRequest,
  BodyProgramStopResult,
  Snapshot,
} from "../../../games/stardew/bridge/protocol.js";
import { validateBodyProgramSubmitResult } from "../../../games/stardew/bridge/protocol.js";
import { programStatusProgress, readInFlightProgrammes } from "../../../program-status-wait.js";
import { readSourceShape } from "../../../test-support/source-shape.test-support.js";
import {
  activePlanInFlightRefusal,
  planLookaheadRefusalForSubmission,
  planRefusalAnswer,
  stopBodyPrograms,
  stopSingleBodyProgram,
} from "./continuity-semantic-game-runtime-materializer.js";

/**
 * A PLAN IS NOT COMPOSED AHEAD OF A PROGRAMME THAT STILL HAS NODES, and the refusal names the action and the group.
 *
 * <p>
 * THE GAP WAS OPEN. The pump opens a turn when the plan in flight is down to `PLAN_LOW_WATER_NODES` (`8e8e625f`), so the
 * next plan is written from a snapshot read while the previous programme was still working - and the Mod QUEUES it
 * (`FarmhandBodyProgramController.ProgramWithNodeInFlight`), so its nodes run at least one node later than the picture
 * they were written from. `lookaheadIneligibility` already stated which actions cannot survive that gap, and NOTHING
 * ASKED IT: a `sleep` composed ahead would end a day the body had not finished.
 * </p>
 * <p>
 * WHAT IS DRIVEN HERE IS THE PRODUCTION ASK, in all three of its inputs. The nodes come from `compilePlanScript` (never
 * hand-written), the declarations are the connection state's own `catalogRegistrations`, and the in-flight reading is the
 * ledger's (`programStatusProgress.observe` -> `readInFlightProgrammes`, the reading the pump composes its batch from).
 * The answer is projected through the SAME reader the plan tool returns (`planRefusalAnswer`), because a refusal the
 * answer path cannot see is a refusal that arrives as an error.
 * </p>
 * <p>
 * THE THIRD DIRECTION IS A STATED GAP, NOT AN OVERSIGHT: a `movement` leg declares no scene binding, so a cross-map leg
 * stays composable here and is caught by the queued-tile subtraction instead. That residual is PRINTED beside the
 * verdict rather than left to be inferred, because the failure directions are asymmetric - an action wrongly excluded is
 * planned one turn later, an action wrongly included is planned THROUGH a day.
 * </p>
 */

/** The repository's `host/` root: four directories above this file, in the source tree and in the compiled artifact. */
const hostRoot = fileURLToPath(new URL("../../../../", import.meta.url));

const SURFACE = JSON.parse(
  readFileSync(
    join(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
    "utf8",
  ),
) as {
  actions: readonly Readonly<{
    actionId: string;
    lifecycle: string;
    kind: string;
    argumentSchema?: Readonly<Record<string, { type: string; enum?: readonly string[] }>>;
    outputFacts?: Readonly<Record<string, string>>;
  }>[];
};

const HANDLER_GROUPS = (
  JSON.parse(
    readFileSync(
      join(hostRoot, "../integrations/stardew/action-development/contracts/generated/action-handler-groups.v1.json"),
      "utf8",
    ),
  ) as { actions: readonly { actionId: string; handlerGroup: string }[] }
).actions;

/** The Mod's own publication of its registrations, with the descriptors the wire carries for each one. */
const REGISTRATIONS: readonly ActionRegistration[] = Object.freeze(
  SURFACE.actions.map((action) =>
    Object.freeze({
      actionId: action.actionId,
      familyId: "fixture_family",
      identityVersion: 1,
      lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
      kind: action.kind as ActionRegistration["kind"],
      ...(action.argumentSchema === undefined
        ? {}
        : { descriptor: { argumentSchema: action.argumentSchema, outputFacts: action.outputFacts ?? {} } }),
    }),
  ),
);

/** The connection state a submission is judged against: the same two fields `hello_ack` fills. */
const CONNECTION_STATE = Object.freeze({ catalogRegistrations: REGISTRATIONS, catalogRevision: 11 });

const ACTIONS = planActionsFromRegistrations(REGISTRATIONS);

const SNAPSHOT = {
  revision: 11,
  location: "Farm",
  tile: { x: 10, y: 10 },
  discoveryRadius: 6,
  stamina: 100,
  health: 100,
  actionable: true,
  exhausted: false,
  capabilities: [],
  catalogRevision: 11,
  enabledActionIds: [],
  presentationLocale: "en-US",
  timeOfDay: 600,
  dayOfMonth: 1,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
} as Snapshot;

const PROGRAMME_IN_FLIGHT = "plan_200_aaaaaaaaaaaaaaaa";

/** The nodes a script compiles to, so no case here writes a node the compiler would not. */
function planNodes(script: string): readonly Readonly<{ nodeId: string; actionId: string }>[] {
  const compiled = compilePlanScript({ script }, { snapshot: SNAPSHOT, actions: ACTIONS });
  if (compiled.status === "refused") assert.fail(`expected a plan, received ${compiled.reasonCode}`);
  return compiled.program.nodes;
}

/**
 * One programme the journal still calls `active`, with `settled` nodes done and `remaining` still to run.
 *
 * WRITTEN INTO THE LEDGER THE PUMP READS, through the one method every receiver of a status payload calls, so the
 * reading this test is judged on is the production reading rather than a stand-in for it.
 */
function readLedgerAfter(settled: number, remaining: number): void {
  const row = (nodeId: string, state: string): Readonly<Record<string, unknown>> =>
    Object.freeze({ nodeId, state, nodeAttempt: 1, admissionAttempt: 1, actionId: "till_soil" });
  programStatusProgress.observe({
    code: "found",
    snapshot: Object.freeze({
      programId: PROGRAMME_IN_FLIGHT,
      state: "active",
      catalogRevision: 11,
      stopEpoch: 0,
      eventHighWater: settled + remaining,
      nodes: Object.freeze([
        ...Array.from({ length: settled }, (_, index) => row(`n_done_${String(index)}`, "succeeded")),
        ...Array.from({ length: remaining }, (_, index) => row(`n_wait_${String(index)}`, "pending")),
      ]),
    }),
    programs: null,
    programCount: 1,
  });
}

/** The programme stops being news: the ledger keeps a programme only while the journal calls it `active`. */
function forgetProgramme(): void {
  programStatusProgress.observe({
    code: "found",
    snapshot: Object.freeze({
      programId: PROGRAMME_IN_FLIGHT,
      state: "succeeded",
      catalogRevision: 11,
      stopEpoch: 0,
      eventHighWater: 1,
      nodes: Object.freeze([]),
    }),
    programs: null,
    programCount: 1,
  });
}

/** What the plan answer says about a refusal: the projection `stardew_plan_work` hands the companion. */
function refusalAnswer(refusal: NonNullable<ReturnType<typeof planLookaheadRefusalForSubmission>>) {
  assert.equal(
    validateBodyProgramSubmitResult(refusal),
    null,
    "a refusal that does not satisfy the wire's own submit frame is one no reader on the other side accepts",
  );
  const answer = planRefusalAnswer(refusal.verification, refusal.code) as {
    readonly verification: {
      readonly catalogRevision: number | null;
      readonly rejectedNodeIds: readonly string[];
      readonly diagnostics: readonly Readonly<{
        readonly code: string;
        readonly nodeId: string | null;
        readonly message: string;
      }>[];
      readonly diagnosticsCount: number;
    };
  };
  return { result: refusal, verification: answer.verification };
}

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: a sleep is refused by name and by group", () => {
  const nodes = planNodes("builder.sleep({});");
  try {
    readLedgerAfter(1, 2);
    assert.deepEqual(
      readInFlightProgrammes().programmes.map((programme) => programme.remaining),
      [2],
      "the ledger's own reading, taken before the rule is asked: one programme, two nodes left",
    );
    const refusal = planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes);
    assert.notEqual(refusal, null, "a day-moving action is refused while another programme still has nodes to run");
    const { result, verification } = refusalAnswer(refusal!);
    assert.equal(result.code, "rejected", "the submission is refused, not failed");
    assert.equal(result.snapshot, null, "a refusal has no program, so it has no state to report");
    assert.equal(verification.catalogRevision, 11, "the refusal says which catalogue it was judged against");
    assert.deepEqual(verification.rejectedNodeIds, ["n01"], "the node to edit is named, not the whole program");
    assert.deepEqual(
      verification.diagnostics.map((diagnostic) => [diagnostic.nodeId, diagnostic.code]),
      [["n01", "plan_action_not_composable_ahead:sleep:world_lifecycle"]],
      "the exact refusal text: what refused it, which action, and which group - not a bare 'not composable'",
    );
    assert.match(
      verification.diagnostics[0]?.message ?? "",
      /still has nodes to run/u,
      "and the message says WHY, so the correction is one edit rather than a guess",
    );
    assert.match(
      verification.diagnostics[0]?.message ?? "",
      /stardew_action_program_cancel/u,
      "and names the programId and cancel tool so stalled menus can clear the queue",
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: the same sleep composes when nothing is in flight", () => {
  const nodes = planNodes("builder.sleep({});");
  forgetProgramme();
  assert.deepEqual(readInFlightProgrammes().programmes, [], "the world this case states: no programme in flight");
  assert.equal(
    planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes),
    null,
    "the first plan of a day has no lookahead context, and its last action may be the sleep that ends it",
  );
  // The boundary between "a programme is in the ledger" and "a programme still has work": a plan whose nodes have all
  // happened is a settlement the watch still owes, not work a next plan would queue behind.
  try {
    readLedgerAfter(2, 0);
    assert.deepEqual(
      readInFlightProgrammes().programmes.map((programme) => programme.remaining),
      [0],
      "the ledger still lists the programme, with nothing left",
    );
    assert.equal(
      planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes),
      null,
      "and with no node left to run there is nothing to be one node behind",
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: a movement leg with no scene binding composes, and the residual is printed", () => {
  const nodes = planNodes("builder.move_to_tile({ x: 12, y: 9 });");
  try {
    readLedgerAfter(1, 2);
    assert.equal(
      planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes),
      null,
      "a walk inside the map is composable from a slightly older picture - the Mod re-validates the tile on the game thread",
    );
    // THE RESIDUAL, printed where the verdict is: the movement legs this rule cannot name, because a `movement` action
    // declares no `sceneTarget`. A cross-map leg is the case the queued-tile subtraction catches instead.
    const residual = HANDLER_GROUPS.filter((row) => row.handlerGroup === "movement")
      .map((row) => row.actionId)
      .filter((actionId) => lookaheadIneligibility({ actionId }) === undefined)
      .sort();
    assert.ok(
      residual.includes("move_to_tile") && residual.includes("enter_exit"),
      `a movement leg must be in the residual this rule names: got ${residual.join(", ")}`,
    );
    console.log(
      `a_plan_is_not_composed_ahead_of_a_programme_in_flight: examined ${String(nodes.length)} node(s) against ` +
        `${String(readInFlightProgrammes().programmes.length)} programme(s) in flight · residual: movement legs ` +
        `composable ahead (${residual.join(", ")})`,
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: a declared scene binding is read from the descriptor", () => {
  // `action-handler-groups.v1.json` names the day and modal groups, and NO artifact publishes a scene binding - the live
  // `hello_ack` does (`descriptor-wire-keys.test.ts`). So the third arm can only be driven from the wire's own
  // descriptor shape, which is what a real `hello_ack` hands the same reader.
  const sceneBound = Object.freeze({
    actionId: "pickup_item",
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: "published" as const,
    kind: "execution" as const,
    descriptor: {
      sceneTarget: { type: "identity", version: 1, required: true, requiredProperties: ["targetId"] },
    },
  });
  const nodes = planNodes(
    'builder.pickup_item({ x: 12, y: 9, expectedQualifiedItemId: "(O)22", expectedTargetId: "forage_x" });',
  );
  assert.equal(nodes[0]?.actionId, "pickup_item");
  try {
    readLedgerAfter(1, 2);
    const refusal = planLookaheadRefusalForSubmission(
      { catalogRegistrations: [sceneBound], catalogRevision: 11 },
      nodes,
    );
    assert.equal(
      refusal?.verification.diagnostics[0]?.code,
      "plan_action_not_composable_ahead:pickup_item:scene_target",
      "an action bound to a scene somebody read is not composed from a scene that has since moved",
    );
    assert.equal(
      planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes),
      null,
      "and the same action without the declaration is eligible: the rule reads the descriptor, not an id list",
    );
    forgetProgramme();
    assert.equal(
      planLookaheadRefusalForSubmission({ catalogRegistrations: [sceneBound], catalogRevision: 11 }, nodes),
      null,
      "and with nothing in flight the declaration does not refuse it either",
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: the submission path asks the rule before it reaches the port", () => {
  // THE RULE HAD NO CALLER, which is the whole defect: `lookaheadIneligibility` was written, gated against the Mod's own
  // artifact, and asked by nothing - so the pump's low-water wake-up changed when a plan is WRITTEN without changing what
  // it may contain. This is the assertion that the production path asks it, and asks it as a REFUSAL.
  const materializer = join(
    hostRoot,
    "src/composition/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.ts",
  );
  const { shape } = readSourceShape(materializer);
  // THE SLICE ENDS WHERE `submitProgram` ENDS, and the end anchor is the tool list's own `return` rather than the next
  // declaration: this file's next declaration is `submitProgram`'s only caller (`stardew_plan_work`), and an anchor on a
  // deleted name is an anchor at -1 - `indexOf` answers -1 for a name that is gone, `slice(start, -1)` still returns
  // almost the whole file, and every assertion below would pass over text the function under test never wrote.
  const submissionAt = shape.indexOf("const submitProgram = async");
  const submissionEnd = shape.indexOf("return Object.freeze([", submissionAt);
  assert.ok(submissionAt >= 0 && submissionEnd > submissionAt, "`submitProgram` ends where the tool list is returned");
  const submission = shape.slice(submissionAt, submissionEnd);
  assert.ok(submission.length > 0, "the one submission path `submitProgram` was not found by name");
  const asked = submission.indexOf("planLookaheadRefusalForSubmission(connection.state, request.nodes)");
  const port = submission.indexOf("port.submit(");
  assert.ok(asked > 0, "submitProgram asks the lookahead rule of the nodes it is about to submit");
  assert.ok(port > asked, "and asks it BEFORE the port, or the program is already in the Mod's journal");
  assert.match(
    submission,
    /if \(ahead !== null\) return toolResult\(ahead, null\);/u,
    "a refusal RETURNS the Mod's own refused frame - thrown, it reads as a broken call and the answer loses the node",
  );
  assert.doesNotMatch(
    submission,
    /throw new Error\("plan_action_not_composable_ahead/u,
    'the refusal is not thrown: "not composable" is an answer about the plan, not a failure of the Host',
  );
});

/**
 * THE MOD'S OWN STOP ANSWER, as `OpenBodyProgramJournalAuthority.TryStop` composes it: `succeeded` settles the
 * programme and cancels every node it had not finished, and a failure settles nothing.
 *
 * The port is the boundary this Host does not own - a named pipe to the game - so it is the one thing doubled here.
 * Everything downstream of the answer (the ledger, the replacement's two refusals) is the production object.
 */
function stopPort(answer: BodyProgramStopResult["code"]) {
  const node = (nodeId: string, state: string) =>
    Object.freeze({ nodeId, state, nodeAttempt: 1, admissionAttempt: 1, actionId: "till_soil" });
  return {
    async stop(request: BodyProgramStopRequest): Promise<BodyProgramStopResult> {
      if (answer !== "succeeded") return { code: answer, snapshot: null };
      return {
        code: answer,
        snapshot: Object.freeze({
          programId: request.programId,
          state: "cancelled",
          catalogRevision: 11,
          stopEpoch: request.stopEpoch,
          eventHighWater: 3,
          nodes: Object.freeze([
            node("n_done_0", "succeeded"),
            node("n_wait_0", "cancelled"),
            node("n_wait_1", "cancelled"),
          ]),
        }),
      };
    },
  };
}

/** The refusal codes one submission is answered with, in the order the lookahead names its nodes. */
function lookaheadCodes(nodes: readonly Readonly<{ nodeId: string; actionId: string }>[]): readonly string[] {
  const refusal = planLookaheadRefusalForSubmission(CONNECTION_STATE, nodes);
  return refusal === null ? [] : refusal.verification.diagnostics.map((diagnostic) => diagnostic.code);
}

/**
 * A REPLACEMENT IS NOT REFUSED BY THE PLAN IT REPLACES. Measured `2a38ff31` (main session `01a26144`): at 18:45:22-26
 * (`dismiss_modal`) and 18:53:08-40 (`answer_dialogue`) a submission with no `stopActive` was refused
 * `active_plan_in_flight:<programId>:pass_stopActive_true_to_replace`; she passed exactly that, the stop was issued - and
 * the next refusal came from the lookahead, `plan_action_not_composable_ahead:<action>:modal`, four times for
 * `answer_dialogue` and once for `dismiss_modal`, until the reading aged out (`IN_FLIGHT_READING_MAX_AGE_MS`) and the
 * day moved again.
 *
 * <p>
 * THE DEFECT IS ONE FACT LEFT BEHIND. The lookahead asks "what will this submission queue behind?" and reads the Host's
 * ledger of programmes still in flight. A `succeeded` stop settles the programme and cancels every unfinished node
 * (`TryStop`), so nothing of the replaced plan can be ahead of the replacement - but the ledger is only fed by
 * `program_status` reads, and a stop is answered on the control path, so the row the stop had just cancelled went on
 * refusing the submission that cancelled it.
 * </p>
 * <p>
 * BOTH HALVES ARE ASSERTED HERE. Without `stopActive` the submission is still refused by name, and a stop the journal
 * did NOT settle leaves the row where it was, so the next submission is refused with the reason it deserves.
 * </p>
 */
test("a_plan_that_replaces_an_in_flight_one_is_not_refused_by_the_plan_it_replaces", async () => {
  const dismissModal = planNodes("builder.dismiss_modal({});");
  const answerDialogue = planNodes('builder.answer_dialogue({ responseKey: "accept" });');
  assert.deepEqual(
    [dismissModal[0]?.actionId, answerDialogue[0]?.actionId],
    ["dismiss_modal", "answer_dialogue"],
    "the two scripts are the two modal actions the run was refused on",
  );
  programStatusProgress.reset();
  try {
    readLedgerAfter(1, 2);
    // THE HONEST HALF: a submission that did not ask to replace the running plan is refused, and the refusal names the
    // remedy in the same breath.
    assert.equal(
      activePlanInFlightRefusal({}, "plan_replacement"),
      `active_plan_in_flight:${PROGRAMME_IN_FLIGHT}:pass_stopActive_true_to_replace:remaining=2`,
      "a submission beside an unsettled plan is still refused by name, with its remaining steps and replacement remedy",
    );
    assert.equal(
      activePlanInFlightRefusal({ stopActive: true }, "plan_replacement"),
      null,
      "and the remedy it names is accepted: `stopActive: true` is the caller saying replace",
    );
    // THE SEQUENCE THE RUN MEASURED, driven in its own order: stop first, then the lookahead on what is left.
    await stopBodyPrograms(stopPort("succeeded"), 7);
    const dismissCodes = lookaheadCodes(dismissModal);
    const answerCodes = lookaheadCodes(answerDialogue);
    const inFlight = readInFlightProgrammes().programmes.length;
    process.stderr.write(
      `replacement after stopBodyPrograms(succeeded) · in flight ${String(inFlight)} · ` +
        `dismiss_modal ${JSON.stringify(dismissCodes)} · answer_dialogue ${JSON.stringify(answerCodes)}\n`,
    );
    assert.deepEqual(
      dismissCodes,
      [],
      "the replacement is not refused by the programme the stop just cancelled: `dismiss_modal` composes",
    );
    assert.deepEqual(
      answerCodes,
      [],
      "nor is `answer_dialogue`: the modal it acts on is the one that was read, and nothing of the old plan runs first",
    );
    assert.equal(
      inFlight,
      0,
      `the stop's own answer settles the Host's ledger too, which still reads ${String(inFlight)} programme(s)`,
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_that_replaces_an_in_flight_one: a stop the journal did NOT settle leaves the refusal standing", async () => {
  programStatusProgress.reset();
  try {
    readLedgerAfter(1, 2);
    await stopBodyPrograms(stopPort("persistence_write_failed"), 9);
    assert.deepEqual(
      readInFlightProgrammes().programmes.map((programme) => programme.remaining),
      [2],
      "a stop the journal refused to persist settled nothing, so the programme still has its two nodes",
    );
    assert.equal(
      activePlanInFlightRefusal({}, "plan_replacement"),
      `active_plan_in_flight:${PROGRAMME_IN_FLIGHT}:pass_stopActive_true_to_replace:remaining=2`,
      "and a submission beside it is still refused by the programme's name and remaining steps",
    );
    assert.deepEqual(
      lookaheadCodes(planNodes("builder.sleep({});")),
      ["plan_action_not_composable_ahead:sleep:world_lifecycle"],
      "and the day-moving action is still refused with the reason it earned, not passed because a stop was asked for",
    );
  } finally {
    forgetProgramme();
  }
});

test("a_plan_is_not_composed_ahead_of_a_programme_in_flight: modal-clearing actions are allowed when a pending programme is held behind an open modal", () => {
  const nodes = planNodes('builder.respond_level_up({ choice: "confirm", expectedSkill: 0, expectedLevel: 1 });');
  try {
    readLedgerAfter(0, 3);
    const heldConnection = Object.freeze({
      ...CONNECTION_STATE,
      snapshot: { ...SNAPSHOT, actionable: true, actorDispositionKind: "modal", actorDispositionDetail: "LevelUpMenu" },
    });
    assert.equal(
      planLookaheadRefusalForSubmission(heldConnection, nodes),
      null,
      "when the only in-flight programme is Pending behind an open modal (nothing running), a modal-clearing action is what unblocks it",
    );
    // Sleep (world_lifecycle) stays refused ahead of a pending programme even while a modal stands.
    assert.equal(
      planLookaheadRefusalForSubmission(heldConnection, planNodes("builder.sleep({});"))?.verification.diagnostics[0]
        ?.code,
      "plan_action_not_composable_ahead:sleep:world_lifecycle",
    );
  } finally {
    forgetProgramme();
  }
});

test("plan_action_blocked_by_open_modal: non-modal plans refuse before queueing behind an unowned modal", () => {
  const moveNodes = Object.freeze([Object.freeze({ nodeId: "n01", actionId: "move_to_tile" })]);
  const levelUpConnection = Object.freeze({
    ...CONNECTION_STATE,
    snapshot: {
      ...SNAPSHOT,
      actionable: false,
      actorDispositionKind: "modal",
      actorDispositionDetail: "LevelUpMenu",
      actorDispositionActionOwned: false,
    },
  });
  const blockedByLevelUp = planLookaheadRefusalForSubmission(levelUpConnection, moveNodes);
  assert.equal(blockedByLevelUp?.code, "rejected");
  assert.match(
    String(blockedByLevelUp?.verification.diagnostics[0]?.code ?? ""),
    /^plan_action_blocked_by_open_modal:move_to_tile:LevelUpMenu:.*respond_level_up/u,
  );
  // A dismiss_modal cannot resolve LevelUpMenu; only respond_level_up may submit first.
  const wrongModal = planLookaheadRefusalForSubmission(levelUpConnection, planNodes("builder.dismiss_modal({});"));
  assert.equal(wrongModal?.code, "rejected");
  assert.match(
    String(wrongModal?.verification.diagnostics[0]?.code ?? ""),
    /^plan_action_blocked_by_open_modal:dismiss_modal:LevelUpMenu:.*respond_level_up/u,
  );
  assert.equal(
    planLookaheadRefusalForSubmission(
      levelUpConnection,
      planNodes('builder.respond_level_up({ choice: "confirm", expectedSkill: 3, expectedLevel: 2 });'),
    ),
    null,
  );

  const dialogueConnection = Object.freeze({
    ...CONNECTION_STATE,
    snapshot: {
      ...SNAPSHOT,
      actionable: false,
      actorDispositionKind: "modal",
      actorDispositionDetail: "DialogueBox",
      actorDispositionActionOwned: false,
    },
  });
  const blockedByDialogue = planLookaheadRefusalForSubmission(dialogueConnection, moveNodes);
  assert.equal(blockedByDialogue?.code, "rejected");
  assert.match(
    String(blockedByDialogue?.verification.diagnostics[0]?.code ?? ""),
    /^plan_action_blocked_by_open_modal:move_to_tile:DialogueBox:.*dismiss_modal/u,
  );
  assert.equal(
    planLookaheadRefusalForSubmission(dialogueConnection, planNodes("builder.dismiss_modal({});")),
    null,
  );
});

test("stardew_action_program_stop tool shares the stop ledger retirement helper with stopBodyPrograms", () => {
  const source = readFileSync(
    join(
      hostRoot,
      "src",
      "composition",
      "stardew",
      "continuity-semantic-game-runtime-materializer",
      "continuity-semantic-game-runtime-materializer.ts",
    ),
    "utf8",
  );
  const stopToolStart = source.indexOf('name: "stardew_action_program_stop"');
  assert.ok(stopToolStart > 0);
  const stopToolSlice = source.slice(stopToolStart, stopToolStart + 1800);
  assert.match(
    stopToolSlice,
    /stopSingleBodyProgram\(/u,
    "stardew_action_program_stop must go through stopSingleBodyProgram so programStatusProgress retires a stopped plan just like stopActive",
  );
});

test("stopSingleBodyProgram retires a succeeded/not_found stop from activePlanInFlightRefusal and leaves persistence failures active", async () => {
  programStatusProgress.reset();
  try {
    readLedgerAfter(27, 13);
    assert.equal(
      activePlanInFlightRefusal({}, "plan_next"),
      `active_plan_in_flight:${PROGRAMME_IN_FLIGHT}:pass_stopActive_true_to_replace:remaining=13`,
    );

    await stopSingleBodyProgram(stopPort("persistence_write_failed"), PROGRAMME_IN_FLIGHT, 1, true);
    assert.equal(
      activePlanInFlightRefusal({}, "plan_next"),
      `active_plan_in_flight:${PROGRAMME_IN_FLIGHT}:pass_stopActive_true_to_replace:remaining=13`,
      "a failed stop leaves the programme in flight",
    );

    await stopSingleBodyProgram(stopPort("succeeded"), PROGRAMME_IN_FLIGHT, 2, true);
    assert.equal(readInFlightProgrammes().programmes.length, 0);
    assert.equal(
      activePlanInFlightRefusal({}, "plan_next"),
      null,
      "after a succeeded stop the stopped programme must no longer refuse a subsequent plan",
    );
  } finally {
    forgetProgramme();
  }
});
