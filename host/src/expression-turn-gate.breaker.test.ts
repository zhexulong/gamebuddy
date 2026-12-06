// red-proof: history `multiplayer-loop-cf5a22e4` called stardew_yield_turn 210 times in one run - 31, 52 and 45 times in a
// row - each answered `silent_turn_owes_the_player` with `terminate: false`, about 400 s and 18.3M cache-read tokens. With
// the breaker the same turn can be refused three times and the fourth answer ends it, which the artifacts can count.
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SILENT_TURN_REFUSALS,
  createExpressionTurnGate,
  noteSilentTurnRefusal,
  openExpressionTurnGateAfterAnswer,
  resetExpressionTurnGate,
  silentEndingEndsTurn,
} from "./expression-turn-gate.js";

test("a_turn_is_refused_three_times_and_then_the_refusal_ends_it", () => {
  const gate = createExpressionTurnGate();
  // The count is per turn: a fresh gate - and a reset one - starts at zero.
  assert.equal(noteSilentTurnRefusal(gate), false, "the first refusal is not the breaker");
  assert.equal(noteSilentTurnRefusal(gate), false, "nor the second");
  assert.equal(noteSilentTurnRefusal(gate), true, `the ${String(MAX_SILENT_TURN_REFUSALS)}rd trips it`);
  resetExpressionTurnGate(gate, false);
  assert.equal(noteSilentTurnRefusal(gate), false, "a new turn starts the count again");
  // A gate nobody handed over cannot be counted, and says so rather than pretending it tripped.
  assert.equal(noteSilentTurnRefusal(undefined), false);
});

test("the answer she owes is the debt, and producing it opens the gate for the rest of the turn", () => {
  // A player-opened turn binds the gate CLOSED; `multiplayer-loop-cf5a22e4` answered the player and was then refused 210
  // times, because nothing registered that the debt was paid. Producing text now opens it, one direction only.
  const gate = createExpressionTurnGate();
  resetExpressionTurnGate(gate, false);
  assert.equal(silentEndingEndsTurn(gate), false, "a player-opened turn may not end before she answers");
  openExpressionTurnGateAfterAnswer(gate);
  assert.equal(silentEndingEndsTurn(gate), true, "once she has spoken the turn may end");
  // NEVER THE OTHER WAY: a turn that was allowed to end does not become forbidden again.
  openExpressionTurnGateAfterAnswer(gate);
  assert.equal(silentEndingEndsTurn(gate), true);
  // A gate nobody handed over, or a frozen one, is left alone rather than throwing mid-turn.
  openExpressionTurnGateAfterAnswer(undefined);
  const frozen = Object.freeze(createExpressionTurnGate());
  openExpressionTurnGateAfterAnswer(frozen);
  assert.equal(silentEndingEndsTurn(frozen), false);
});
