// red-proof: before `deriveLauncherPlan` existed the getting-going guide offered every unfinished step at once
// (`GameStatePanel`'s activation + setup + launch controls, each drawn whenever its own flag was set), so a player who was
// installed, activated and set up still saw separate buttons whose own words were `activate`/`setup`/`launch`, and nothing
// said which single press would do all of it. The first assertion below is the one that had no answer: the sequence one
// press runs is exactly the launcher steps the state's own `forwardActions` declares, in that order.
import assert from "node:assert/strict";
import test from "node:test";

import { deriveLauncherPlan, runLauncherSequence } from "../src/game-launcher-plan.js";

const LAUNCHER_STEPS = Object.freeze(["activate", "setup", "launch"]);

/**
 * Controls with the four fields the launcher reads, and nothing else invented.
 *
 * The launcher's contract is over `GameSessionControls`, and `forwardActions` is the phase's own declaration of the steps
 * it offers - so a test builds the controls rather than a fake game projection, and the property under test is "the press
 * is a function of that declaration and of nothing else".
 */
function controlsOf(forwardActions, overrides = {}) {
  return Object.freeze({
    phase: "activated_not_launched",
    stopAvailable: false,
    disconnectAvailable: false,
    endgameAvailable: false,
    resumeAvailable: false,
    retryResumeAvailable: false,
    cancelResumeAvailable: false,
    createAvailable: false,
    reopenAvailable: false,
    companionInFarm: false,
    cabinLabel: null,
    forwardActions: Object.freeze([...forwardActions]),
    waitingForGame: false,
    restartRequired: false,
    installationRequired: false,
    rereadAvailable: false,
    disconnectedWorldRunning: false,
    ...overrides,
  });
}

test("the_launcher_presses_exactly_the_steps_the_state_declares, in that order", () => {
  // THE POPULATION IS THE `forwardActions` VOCABULARY: every shape a state can hand the launcher, including the ones that
  // must NOT press. The property is one line each, and a launcher that invented a step, reordered, or pressed a step the
  // state withholds fails by name.
  const shapes = [
    [["activate", "setup", "launch"], "activate,setup,launch"],
    [["setup", "launch"], "setup,launch"],
    [["launch"], "launch"],
    [["terminal"], ""],
    [["resume"], ""],
    [["activate", "resume", "setup"], "activate,setup"],
  ];

  const findings = [];
  for (const [forwardActions, expected] of shapes) {
    const plan = deriveLauncherPlan(controlsOf(forwardActions));
    const pressed = plan.steps.join(",");
    if (pressed !== expected)
      findings.push(`declares ${forwardActions.join(",") || "nothing"}: pressed ${pressed || "nothing"}, wanted ${expected || "nothing"}`);
    for (const step of plan.steps)
      if (!forwardActions.includes(step)) findings.push(`pressed ${step}, which the state does not offer`);
    if (plan.blockedBy !== null && plan.steps.length > 0) findings.push(`blocked by ${plan.blockedBy.step} and still pressing`);
  }
  assert.ok(shapes.length > 0, "the population is the shapes above and it must not be empty");
  assert.deepEqual(findings, []);
});

test("an_installed_activated_attempt_is_one_press_and_its_label_is_not_a_lifecycle_verb", () => {
  // THE SHAPE the plan's 根因 A measured: installed, activated, set up, with the launch still owed.
  const plan = deriveLauncherPlan(controlsOf(["setup", "launch"]));
  assert.deepEqual(plan.steps, ["setup", "launch"], "one press runs the rest of the way in");
  assert.equal(plan.blockedBy, null, "nothing blocks a state whose folder is registered");
  assert.doesNotMatch(plan.label, /activate|setup|launch|staging|attestation/iu, `not a lifecycle verb: ${plan.label}`);
});

test("an_unregistered_folder_names_the_one_step_before_the_launcher_runs", () => {
  const plan = deriveLauncherPlan(controlsOf(["activate", "setup", "launch"], { installationRequired: true }));
  assert.deepEqual(plan.steps, [], "the sequence cannot start");
  assert.equal(plan.blockedBy?.step, "activate", "registration is what the first press waits on");
  assert.match(plan.blockedBy?.reason ?? "", /文件夹/u, `the player's own word for it: ${plan.blockedBy?.reason}`);
});

test("a_state_with_nothing_left_to_press_offers_no_press_and_does_not_pretend_to_be_blocked", () => {
  const plan = deriveLauncherPlan(controlsOf(["terminal"], { waitingForGame: true }));
  assert.deepEqual(plan.steps, [], "nothing is pressed while the game starts");
  assert.equal(plan.blockedBy, null, "and nothing blocks it: the game is what happens next");
});

test("one_press_runs_the_steps_in_order_and_stops_at_the_first_that_fails", async () => {
  // THE SEQUENCE IS THE POINT: a player presses once, and what the surface must never do is run a later step on top of a
  // failure (that is how a player ends up holding a launched game whose setup never happened).
  const ran = [];
  const allOk = await runLauncherSequence(["activate", "setup", "launch"], async (step) => {
    ran.push(step);
    return { ok: true };
  });
  assert.deepEqual(ran, ["activate", "setup", "launch"], "every step runs, in the declared order");
  assert.deepEqual(allOk.pressed, ["activate", "setup", "launch"]);
  assert.equal(allOk.failed, null);

  const stoppedAt = [];
  const setupFails = await runLauncherSequence(["activate", "setup", "launch"], async (step) => {
    stoppedAt.push(step);
    return step === "setup" ? { ok: false, reason: "房间还没准备好" } : { ok: true };
  });
  assert.deepEqual(stoppedAt, ["activate", "setup"], "the launch is never attempted after a failed setup");
  assert.deepEqual(setupFails.pressed, ["activate"], "and the answer says only what really ran");
  assert.deepEqual(setupFails.failed, { step: "setup", reason: "房间还没准备好" });
});

test("a_press_that_throws_is_a_named_failure_and_not_a_success", async () => {
  // A rejection is the worst case to swallow: the player would be told the sequence ran.
  const result = await runLauncherSequence(["activate", "setup"], async (step) => {
    if (step === "activate") throw new Error("bridge closed");
    return { ok: true };
  });
  assert.deepEqual(result.pressed, []);
  assert.deepEqual(result.failed, { step: "activate", reason: "bridge closed" });
});
