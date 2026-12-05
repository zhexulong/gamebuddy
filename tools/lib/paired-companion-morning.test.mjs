import assert from "node:assert/strict";
import test from "node:test";

import { morningSilenceCause, waitForMorningDispatch } from "./paired-companion-morning.mjs";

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

  // THE SHAPE THE RUNTIME ACTUALLY WRITES. Measured `multiplayer-loop-abbaa64a` (2026-12-05): the turn lived in
  // `message.content`, `parts` was absent, and a reader that looked only at `parts` called 90 characters of prose "an empty
  // turn" - naming a provider fault for a model that spoke and stopped. Both shapes are read, and the truncated one is
  // named for what it is.
  const fromContent = morningSilenceCause({
    stopReason: "stop",
    content: [{ type: "text", text: "种子数了下不够六十格，我去皮埃尔那儿补一" }],
  });
  assert.equal(fromContent.cause, "companion_spoke_without_dispatch");
  assert.match(
    fromContent.detail,
    /chars=20/u,
    "and the detail carries how much came back, so a cut-off turn is visible",
  );
  assert.equal(
    morningSilenceCause({ stopReason: "stop", content: [{ type: "toolCall", name: "stardew_plan_work" }] }).cause,
    "companion_called_a_tool_without_a_receipt",
  );
});

test("a quiet morning gets one nudge, and then the wall still holds", async () => {
  // MEASURED five times on 2026-12-05 (\`4a913d97\`, \`abbaa64a\`, \`2d4903f2\`, \`4a659d64\`, \`acbe8a7f\`): her turn came
  // back \`stop=stop\` with thinking plus one sentence and no tool call, and the wall then spent its whole window watching a
  // runtime that had already answered her. The day loop nudges that shape (\`day_stall_wake\`); the morning did not.
  const drive = async (receiptAfterCall) => {
    let clock = 0;
    // EVERY READ ADVANCES THE CLOCK, so the loop is deterministic without real timers.
    const now = () => {
      clock += 60;
      return clock;
    };
    const nudges = [];
    const outcome = await waitForMorningDispatch({
      activityAt: () => null,
      receipts: {
        get length() {
          return receiptAfterCall === undefined ? 0 : clock >= receiptAfterCall ? 1 : 0;
        },
      },
      taskMark: 0,
      now,
      pollMs: 1,
      waitMs: 300,
      ceilingMs: 6_000,
      nudge: async () => {
        nudges.push(clock);
      },
    });
    return { outcome, nudges };
  };

  const quiet = await drive(undefined);
  assert.equal(quiet.nudges.length, 1, "one nudge, not a silent wall and not a loop of nudges");
  assert.equal(quiet.outcome.nudged, true);
  assert.equal(quiet.outcome.dispatched, false);

  // A COMPANION THAT IS STILL SURVEYING IS NOT A DEAD ONE. Measured `4a913d97`/`d8a6f062`: her session advanced -
  // observe, look_up, equip_tool, catalogue - while no plan had been submitted, and the wall called that silence. Here the
  // session moves exactly once, shortly after the nudge, and never again: the wait must then spend its CEILING rather than
  // break on the next gap, and the ceiling is what the assertion measures.
  let reads = 0;
  const advancing = { clock: 0 };
  const outcome = await waitForMorningDispatch({
    activityAt: () => {
      reads += 1;
      return reads >= 6 ? 2 : 1;
    },
    receipts: {
      get length() {
        return 0;
      },
    },
    taskMark: 0,
    now: () => {
      advancing.clock += 60;
      return advancing.clock;
    },
    pollMs: 1,
    waitMs: 300,
    ceilingMs: 1_500,
    nudge: async () => {},
  });
  assert.equal(outcome.nudged, true, "the one nudge was still sent");
  assert.equal(outcome.dispatched, false, "and no receipt arrived, which is what the wall reports");
  assert.ok(
    outcome.waitedMs >= 1_440,
    `the wait ran to its ceiling because she moved after the nudge, got ${String(outcome.waitedMs)}ms`,
  );
});
