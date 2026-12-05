import assert from "node:assert/strict";
import test from "node:test";

import { morningSilenceCause } from "./paired-companion-morning.mjs";

test("a silent morning says which silence it was, in the session's own words", () => {
  // MEASURED 2026-12-05, three runs, one code: `round 9` silent=185174ms after a completed text turn, `round 14`
  // stopReason=error with thinking-only parts, `round 17` seven turns whose last carried NO parts. Each shape below is
  // one of those, and each names a different repair: re-ask, retry the provider, or report an empty completion.
  const spokeAndDidNotAct = morningSilenceCause({
    stopReason: "stop",
    parts: [{ type: "thinking" }, { type: "text" }],
  });
  assert.equal(spokeAndDidNotAct.cause, "companion_spoke_without_dispatch");
  assert.match(spokeAndDidNotAct.detail, /stopReason=stop;parts=thinking\+text/u);

  const providerDropped = morningSilenceCause({ stopReason: "error", parts: [{ type: "thinking" }] });
  assert.equal(providerDropped.cause, "provider_turn_errored");

  // `round 17`: a supported stop with nothing in it. The runtime asked again until the wall clock gave up, which is a
  // provider fault wearing the same code as a model that chose not to act.
  const empty = morningSilenceCause({ stopReason: "stop", parts: [] });
  assert.equal(empty.cause, "provider_returned_an_empty_turn");
  assert.match(empty.detail, /parts=none/u);

  assert.equal(morningSilenceCause(null).cause, "companion_never_answered");
  assert.equal(
    morningSilenceCause({ stopReason: "stop", parts: [{ type: "toolCall" }] }).cause,
    "companion_called_a_tool_without_a_receipt",
    "a call that produced no receipt is a different fault from a model that said nothing",
  );
});
