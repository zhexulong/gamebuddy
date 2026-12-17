import { installedExpressionOnlyToolNames, isExpressionOnlyAction } from "./action-policy/action-policy.js";

/**
 * The one Host-owned answer to "may an expression result end THIS turn", written by the turn boundary and read by the
 * expression action's own tool result.
 *
 * <p>
 * THE TOOL CALL IS THE ONE CHANNEL THAT NEVER WRITES PROSE. Measured `round78` (2026-11-19, 32 consumed batches, 88
 * assistant rounds): `tool rounds 62 · with text 0`, and every line she wrote sat in a SEPARATE no-tool round after the
 * last tool result - `no-tool rounds 26 · with text 25 · chars 322`, of which 21 were narration. Pi sends that round
 * because a tool result asks the model again, and the only interface Pi offers to skip it is the result's own
 * `terminate` hint (`pi-agent-core` `AgentToolResult`: "Hint that the agent should stop after the current tool batch.
 * Early termination only happens when every finalized tool result in the batch sets this to true").
 * </p>
 * <p>
 * WHY THE ALGEBRA GUARDS THE GUARD. Termination needs EVERY finalized result in the batch to set the hint, so
 * `emote + cut_weeds` cannot end the turn - the work action's own result does not set it, and no rule here has to look at
 * the batch. The predicate therefore only has to be right about the expression action itself.
 * </p>
 * <p>
 * WHY THE OPENER DECIDES IT. A turn the PLAYER opened is owed an answer: if she says hello or replies to a question, that
 * line is the product, and ending the turn at her gesture would swallow it. So this gate opens only for a turn a fact
 * opened, and its default is CLOSED: an unwritten gate, an unknown opener, or a surface with no turn boundary never
 * terminates anything - the failure direction is one extra narrated line, never a swallowed answer.
 * </p>
 */
export type ExpressionTurnGate = {
  worldOpened: boolean;
  highSalience?: boolean;
  consecutiveExpressionCalls?: number;
  /** How many times this turn `stardew_yield_turn` has been refused. Turn-scoped like the rest of the gate. */
  silentTurnRefusals?: number;
};

/**
 * HOW MANY TIMES ONE TURN MAY BE REFUSED BEFORE THE TOOL STOPS ASKING.
 *
 * <p>
 * A refusal that only says "not yet" is a question the model can only ask again, and it did: `multiplayer-loop-cf5a22e4`
 * called `stardew_yield_turn` 210 times in one run, each answered `silent_turn_owes_the_player` with `terminate: false` - about
 * 400 seconds and 18.3M cache-read tokens spent asking the same wall the same question. The refusal is still right (a turn
 * the player opened is owed an answer); what it must not be is unbounded. At this count the tool ends the turn itself and
 * says so, which is a fact the artifacts can count.
 * </p>
 */
export const MAX_SILENT_TURN_REFUSALS = 3;

/** The gate before any turn has bound it. Closed, so a tool that runs outside a turn can never end one. */
export function createExpressionTurnGate(): ExpressionTurnGate {
  return { worldOpened: false, highSalience: false, consecutiveExpressionCalls: 0 };
}

function setConsecutiveExpressionCalls(gate: ExpressionTurnGate, count: number): void {
  if (Object.isFrozen(gate)) return;
  if (Object.isExtensible(gate) || Object.hasOwn(gate, "consecutiveExpressionCalls"))
    gate.consecutiveExpressionCalls = count;
}

/** Reset turn-scoped gate state at a turn boundary. */
export function resetExpressionTurnGate(gate: ExpressionTurnGate, worldOpened = false, highSalience = false): void {
  if (Object.isFrozen(gate)) return;
  gate.worldOpened = worldOpened;
  if (Object.isExtensible(gate) || Object.hasOwn(gate, "highSalience")) gate.highSalience = highSalience;
  setConsecutiveExpressionCalls(gate, 0);
  if (Object.isExtensible(gate) || Object.hasOwn(gate, "silentTurnRefusals")) gate.silentTurnRefusals = 0;
}

/**
 * Open the gate once the turn's own answer has been produced.
 *
 * <p>
 * A turn the PLAYER opened binds the gate CLOSED, because it is owed a line. That debt is paid the moment she produces
 * text - and nothing used to notice: `multiplayer-loop-cf5a22e4` answered the player, then asked to stay quiet and was
 * refused, 210 times across the run. The gate is the one object both ending tools read, so paying the debt here is what
 * makes the refusal stop being permanent for the rest of the turn.
 * </p>
 *
 * <p>
 * ONE DIRECTION ONLY: this opens the gate and never closes it. A turn that was allowed to end does not become forbidden
 * by a later message.
 * </p>
 */
export function openExpressionTurnGateAfterAnswer(gate: ExpressionTurnGate | undefined): void {
  if (gate === undefined || Object.isFrozen(gate)) return;
  gate.worldOpened = true;
}

/**
 * Record one refusal of the silent-ending tool and say whether the turn has now been refused too often.
 *
 * <p>
 * The count lives on the gate because the gate is the one object both ending tools already receive and the turn boundary
 * already resets - so "this turn" means what it means everywhere else here, and a new turn starts the count at zero without
 * a second reset path to keep in step.
 * </p>
 */
export function noteSilentTurnRefusal(gate: ExpressionTurnGate | undefined): boolean {
  if (gate === undefined) return false;
  const next = (gate.silentTurnRefusals ?? 0) + 1;
  if (!Object.isFrozen(gate)) gate.silentTurnRefusals = next;
  return next >= MAX_SILENT_TURN_REFUSALS;
}

/** Whether this action's result may carry the early-termination hint for the turn currently bound to the gate. */
export function expressionResultEndsTurn(actionId: string, gate: ExpressionTurnGate | undefined): boolean {
  return (
    gate !== undefined &&
    isExpressionOnlyAction(actionId) &&
    (gate.worldOpened === true || (gate.consecutiveExpressionCalls ?? 0) >= 2)
  );
}

/** Record one finalized tool call and return whether this result carries the early-termination hint. */
export function noteExpressionGateToolResult(
  actionId: string,
  gate: ExpressionTurnGate | undefined,
  receiptPresent: boolean,
): boolean {
  if (gate === undefined) return false;
  if (!isExpressionOnlyAction(actionId)) {
    setConsecutiveExpressionCalls(gate, 0);
    return false;
  }
  if (!receiptPresent) return false;
  setConsecutiveExpressionCalls(gate, (gate.consecutiveExpressionCalls ?? 0) + 1);
  return expressionResultEndsTurn(actionId, gate);
}

/**
 * Whether the SILENT ENDING may close THIS turn - the same opener rule the gesture gate uses, asked by the other tool that
 * can end a turn.
 *
 * <p>
 * MEASURED `396fd97f` (and `0e0aca71` before it): the player opened the turn with four lines at 0.7 s, the companion spent a
 * minute reading the world, and at 61.2 s called `stardew_yield_turn({})` - which answered `terminate: true`
 * unconditionally - so the opening turn ended with zero words to the player, and her first sentence arrived at 228.8 s. The
 * gesture gate already refused to end a player-opened turn ("a turn the PLAYER opened is owed an answer"); the silent tool
 * simply was not wired to it.
 * </p>
 * <p>
 * THE DEFAULT IS CLOSED here too: an unbound gate, a gate nobody reset, or a turn the player opened all answer false, so the
 * failure direction is one extra line rather than a swallowed answer. It is a named function rather than an inline field
 * read so both ending tools ask one question, and so a third one cannot re-derive it wrongly.
 * </p>
 */
export function silentEndingEndsTurn(gate: ExpressionTurnGate | undefined): boolean {
  return gate !== undefined && gate.worldOpened === true;
}

/**
 * The tool names the hint may ride on, read from the composed game's own declaration.
 *
 * <p>
 * The turn boundary sees Pi's `tool_execution_end` (a tool NAME) and the game's declaration speaks action ids, so the
 * two spellings meet here. It is a live view of the installed catalogue rather than a copy built here, because the
 * names belong to whichever game the composition installed - see `host/src/action-policy/action-policy.ts`.
 * </p>
 */
export const EXPRESSION_ONLY_TOOL_NAMES: ReadonlySet<string> = installedExpressionOnlyToolNames();
