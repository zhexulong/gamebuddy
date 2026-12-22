/**
 * The action-deadline gate's falsifier: `tools/check-action-deadline-agreement.mjs`, driven over a surface and a
 * producer export this file controls, plus the shipped tree's own agreement.
 *
 * red-proof: inject  a runner writing a 120 s window against the surface's own 60 s -> `disagree 1`, the line naming both
 *                    numbers (the measured 2026-11-10 refusal); an export naming no action -> blocked; an empty
 *                    population -> blocked; a runner file that cannot be read -> blocked and named.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkActionDeadlineAgreement,
  declaredDispatchWindows,
  deriveDeadlineAgreement,
  EXIT,
  formatDeadlineAgreement,
} from "./check-action-deadline-agreement.mjs";
import { STARDEW_PUBLISHED_ACTION_GATES } from "../../tools/stardew-action-gate-descriptors.mjs";

/**
 * A surface + producer export pair over the actions the tests name, so the derivation can be falsified on a
 * population this file controls instead of on the shipped tree.
 */
function world({ actions = ["accompany_player"], windows, runners = {} } = {}) {
  return {
    surface: {
      schema: "gamebuddy-action-descriptors/v1",
      catalogRevision: 1,
      actions: actions.map((id) => ({ actionId: id })),
    },
    windows: {
      schema: "gamebuddy-action-deadline-windows/v1",
      catalogRevision: 1,
      windows: actions.map((id) => ({ actionId: id, admittedMs: windows?.[id] ?? 60_000 })),
    },
    readRunnerFile: (file) => (file in runners ? runners[file] : null),
  };
}

const FISH_RUNNER = STARDEW_PUBLISHED_ACTION_GATES.find((entry) => entry.actionId === "accompany_player").runner;

test("a runner that writes the action's own window agrees", () => {
  const report = deriveDeadlineAgreement(
    world({
      runners: { [FISH_RUNNER]: `executeFresh(client, {\n  action: "accompany_player",\n  timeoutMs: 60_000,\n});` },
    }),
  );
  assert.equal(report.examined, 1);
  assert.equal(report.agree, 1);
  assert.equal(report.disagree, 0);
});

test("a runner that writes a wider window is red, and the line names both numbers", () => {
  // The measured defect: `accompany_player` publishes 60 s, its runner wrote 120 s, and the live slice came back
  // `bridge_rejected:invalid_deadline` after a game launch.
  const report = deriveDeadlineAgreement(
    world({
      runners: { [FISH_RUNNER]: `executeFresh(client, {\n  action: "accompany_player",\n  timeoutMs: 120_000,\n});` },
    }),
  );
  assert.equal(report.disagree, 1);
  assert.deepEqual(formatDeadlineAgreement(report).slice(0, 3), [
    "actions examined 1 · agree 0 · disagree 1",
    "actions dispatched by a gate runner 1 of 1 · runner-declared windows read 1",
    "action_deadline_disagreement:accompany_player:sender=120000:receiver=60000",
  ]);
});

test("a runner that names no window writes the published one, so it agrees by construction", () => {
  const report = deriveDeadlineAgreement(
    world({ runners: { [FISH_RUNNER]: `executeFresh(client, {\n  action: "accompany_player",\n  args: {},\n});` } }),
  );
  assert.equal(report.agree, 1);
  assert.equal(report.declaredWindowsRead, 0);
  assert.equal(report.dispatchedByARunner, 1);
});

test("a longer LOCAL wait is not a wider request", () => {
  // `waitForTerminal(..., 90_000)` polls the receipt buffer; the request it waits on is not held for 90 s. Only the
  // dispatch's own `timeoutMs` is the deadline under test, or every runner with a generous poll would be red.
  const source = [
    "const accepted = await executeFresh(client, {",
    '  action: "accompany_player",',
    "  timeoutMs: 30_000,",
    "});",
    "await waitForTerminal(receipts, accepted, { timeoutMs: 90_000 });",
  ].join("\n");
  const report = deriveDeadlineAgreement(world({ runners: { [FISH_RUNNER]: source } }));
  assert.equal(report.declaredWindowsRead, 1);
  assert.equal(report.agree, 1);
});

test("the scan reads a dispatch's own call, not a nested object literal's key", () => {
  const source = `executeFresh(client, { action: "accompany_player", args: { nested: { timeoutMs: 600_000 } } });`;
  assert.deepEqual(declaredDispatchWindows(source), [{ line: 1, value: 600_000 }]);
  assert.deepEqual(declaredDispatchWindows(`waitForActionable(client, snapshot, 60_000);`), []);
});

test("an action with no gate runner is counted, and says why it cannot disagree", () => {
  const report = deriveDeadlineAgreement(
    world({
      actions: ["accompany_player", "inspect_world_map"],
      runners: { [FISH_RUNNER]: "executeFresh(client, {});" },
    }),
  );
  assert.equal(report.examined, 2);
  assert.equal(report.agree, 2);
  assert.equal(report.dispatchedByARunner, 1);
});

test("an empty population is blocked rather than green", () => {
  assert.throws(
    () =>
      deriveDeadlineAgreement({
        surface: { actions: [] },
        windows: { windows: [{ actionId: "accompany_player", admittedMs: 60_000 }] },
        readRunnerFile: () => null,
      }),
    /action_deadline_population_empty/u,
  );
  assert.throws(
    () =>
      deriveDeadlineAgreement({
        surface: { actions: [{ actionId: "accompany_player" }] },
        windows: { windows: [] },
        readRunnerFile: () => null,
      }),
    /action_deadline_windows_unreadable/u,
  );
});

test("a runner file that cannot be read is blocked, and named", () => {
  assert.throws(
    () => deriveDeadlineAgreement(world({ runners: {} })),
    (error) => {
      assert.match(error.message, /action_deadline_runner_unreadable/u);
      assert.match(error.message, new RegExp(FISH_RUNNER.replaceAll(".", "\\."), "u"));
      return true;
    },
  );
});

test("an action the producer's export never names is blocked, not silently agreed", () => {
  const inputs = world({ actions: ["accompany_player"], runners: { [FISH_RUNNER]: "executeFresh(client, {});" } });
  assert.throws(
    () =>
      deriveDeadlineAgreement({
        surface: inputs.surface,
        windows: { windows: [{ actionId: "move_to_tile", admittedMs: 60_000 }] },
        readRunnerFile: inputs.readRunnerFile,
      }),
    /action_deadline_window_missing:accompany_player/u,
  );
});

test("the shipped tree agrees, and the exit codes separate green from red from blocked", () => {
  const report = checkActionDeadlineAgreement();
  assert.ok(report.examined > 0, "the population comes from the generated surface");
  assert.equal(report.disagree, 0, formatDeadlineAgreement(report).join("\n"));
  assert.equal(report.agree, report.examined);
  assert.deepEqual(EXIT, { agreed: 0, disagreement: 1, blocked: 2 });
});

test("const-bound timeoutMs values wider than admitted windows also fail RED while comments are ignored", () => {
  const verdict = deriveDeadlineAgreement(
    world({
      actions: ["accompany_player"],
      admittedMs: 60_000,
      runners: {
        [FISH_RUNNER]: [
          "// executeFresh(client, { timeoutMs: 999_000 });",
          "const widerMs = 120_000;",
          "executeFresh(client, { timeoutMs: widerMs });",
        ].join("\n"),
      },
    }),
  );
  assert.equal(verdict.disagree, 1);
  assert.equal(verdict.disagreements[0].senderMs, 120_000);
});
