// The efficiency block has to be refutable, and every number in it has to be read rather than assumed.
//
// Each fixture here is a run directory plus a session record, fabricated on purpose, so one property is stated per test:
// the two independent status-call counts agree (and DISAGREE out loud when they cannot), the same actions in fewer and
// larger plans price lower on both the floor and the ratio, and a run whose bundle never reached its directory still
// prints what it can measure with `not_measured` naming what it cannot. No game, and nothing read from `.live-runs`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readStardewActionIds } from "../../packages/stardew-tooling/src/stardew-published-action-registry.mjs";
import { ANIMATION_CLASS } from "../lib/action-pace.mjs";
import {
  readBodySlotActions,
  readNonSucceededStates,
  readProbeLines,
  USING_TOOL_BOUND_MS,
} from "../lib/body-hold-leak.mjs";

const REPO = resolve(import.meta.dirname, "..", "..");
const VERDICT = join(REPO, "tools", "live-run", "round-verdict.mjs");
const START = Date.parse("2026-11-10T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const RECORD = "session-1.jsonl";
// One player task, repeated: the objectives count dedupes by TEXT, so a fixture that delivers the same words in every
// batch asks for one task however many turns it takes.
const TASK_TEXT = "门前横着开一条长地，三格宽、二十格长，清出来种上。";
const SESSION_RELATIVE = ["runtime-root", "contexts", "ctx-1", "surface-sessions", "game-1", "sessions", RECORD];

const assistantTurn = (atMs, calls, text = "ok") => ({
  type: "message",
  // A turn whose timestamp cannot be read is a real shape (a killed run), and it is the one case where the bucket
  // seconds cannot add up to the measured wall - so the fixture has to be able to write one.
  timestamp: typeof atMs === "string" ? atMs : iso(atMs),
  message: {
    role: "assistant",
    durationMs: 1000,
    content: [
      { type: "text", text },
      ...calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments ?? {} })),
    ],
  },
});

const answer = (atMs, call, text) => ({
  type: "message",
  timestamp: iso(atMs),
  message: { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }] },
});

const planCall = (id, nodes, actionId, insertedNodeIds = []) => ({
  id,
  name: "stardew_plan_work",
  arguments: { script: `builder.${actionId}({});` },
  answer: {
    accepted: true,
    counts: { total: nodes },
    programId: `plan_${id}`,
    ...(insertedNodeIds.length === 0 ? {} : { insertedNodeIds }),
  },
});
const refusedPlanCall = (id) => ({
  id,
  name: "stardew_plan_work",
  arguments: { script: "builder.nope();" },
  answer: { accepted: false, planStatus: "refused", reasonCode: "plan_script_unknown_action" },
});
const statusCall = (id, programme, states) => ({
  id,
  name: "stardew_action_program_status",
  arguments: { programId: programme },
  answer: {
    code: "found",
    snapshot: {
      programId: programme,
      nodes: states.map(([nodeId, state, actionId]) => ({ nodeId, state, actionId })),
    },
  },
});
const observeCall = (id) => ({ id, name: "stardew_observe", arguments: {}, answer: { location: "Farm" } });
const stopCall = (id) => ({
  id,
  name: "stardew_stop_action",
  arguments: {},
  answer: "Game action was not created: no_active_execution.",
});

const playerTask = (atMs, text) => ({
  type: "message",
  timestamp: iso(atMs),
  message: {
    role: "user",
    content: [
      {
        type: "text",
        text: JSON.stringify({
          kind: "gamebuddy_fact_batch",
          batchId: `batch-${atMs}`,
          events: [{ eventId: `input-${atMs}`, kind: "player_input", input: { text } }],
        }),
      },
    ],
  },
});

/**
 * Lay the prompt turns out one per `stepMs`, writing each call's answer just before the next turn starts.
 *
 * A step OPENS a prompt turn by delivering a fact batch, unless it says `prompt: false` - which is how a fixture writes
 * the second and third assistant message of ONE turn. `text` sets that message's own text, because the speech-only
 * reading prices the text as well as the turn.
 *
 * `answered` decides which calls get an answer - a run killed inside a call is a real shape (its session ends on the
 * question), and it is the one case where the two status counts must disagree rather than be reconciled.
 */
function sessionFile({ steps, stepMs = 2000, answered = () => true }) {
  const entries = [{ type: "session", timestamp: iso(START) }];
  const at = (index) => START + (index + 1) * stepMs;
  steps.forEach((step, index) => {
    if (step.prompt !== false) entries.push(playerTask(at(index) - 500, TASK_TEXT));
    entries.push(assistantTurn(step.timestamp ?? at(index), step.calls, step.text));
    for (const call of step.calls) {
      if (call.answer === undefined || !answered(index, call)) continue;
      const text = typeof call.answer === "string" ? call.answer : JSON.stringify(call.answer);
      entries.push(answer(at(index) + 400, call, text));
    }
  });
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

function writeRun({
  root,
  session,
  withResult,
  record = RECORD,
  multiday = null,
  timeline = null,
  // The run's own receipt stream and its Mod log: the two artifacts the body-hold gate reads. `null` is a bundle that
  // published neither, which is the unaskable shape one test below is about.
  bridgeFacts = null,
  modLog = null,
  programOutcomes = null,
  // What the run's own records say she said, and how many bubbles it committed: the pair the speech reading compares.
  sessionTurns = null,
  presentation = null,
  actionCadence = null,
  // The run's own environment record: `null` is a bundle that holds none, which is the reading the verdict must name.
  environmentFacts = null,
  // The run's own progress record, written as the run happened: the witness each turn's lines are a reading of.
  progress = null,
  ending = "closed",
  startedAtMs = null,
  // The run's own verdict code, which the multi-day finding is printed under.
  sessionVerdict = null,
}) {
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "launch.json"),
    JSON.stringify({ schema: "gamebuddy-live-run-launch/v1", ...(startedAtMs === null ? {} : { startedAtMs }) }),
  );
  // THE RUN'S ENDING, written by default: every fixture below is about what a FINISHED run's files say, and a run directory
  // with a launch receipt and no closure is the blocked shape one test below is about. `ending: null` is that shape.
  if (ending !== null)
    writeFileSync(
      join(runDir, "closure.json"),
      JSON.stringify({
        schema: "gamebuddy-live-run-closure/v1",
        run: "run",
        state: ending,
        reasonCode: ending === "closed" ? "runner_exited:0" : "runner_exited:1",
        endedAtMs: START + 60_000,
        durationMs: 60_000,
        result: withResult === true ? "fresh" : "absent",
        progress: { present: true, lines: 2, lastEvent: "run_ended", lastTurn: 1 },
      }),
    );
  if (withResult === true)
    writeFileSync(
      join(runDir, "result.json"),
      JSON.stringify({
        state: "blocked",
        ...(sessionVerdict === null ? {} : { sessionVerdict }),
        toolTiming: { record },
        ...(multiday === null ? {} : { multiday }),
        ...(programOutcomes === null ? {} : { programOutcomes }),
        ...(sessionTurns === null ? {} : { sessionTurns }),
        ...(presentation === null ? {} : { presentation }),
        ...(actionCadence === null ? {} : { actionCadence }),
        ...(bridgeFacts === null ? {} : { bridgeFacts }),
      }),
    );
  if (progress !== null)
    writeFileSync(join(runDir, "run-progress.jsonl"), `${progress.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  if (timeline !== null)
    writeFileSync(join(runDir, "timeline.jsonl"), `${timeline.map((row) => JSON.stringify(row)).join("\n")}\n`);
  if (modLog !== null) writeFileSync(join(runDir, "mod-log.txt"), modLog);
  if (environmentFacts !== null) {
    const path = join(runDir, ...SESSION_RELATIVE.slice(0, -2), "environment-facts.jsonl");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${environmentFacts.map((line) => JSON.stringify(line)).join("\n")}\n`);
  }
  if (session !== null) {
    const path = join(runDir, ...SESSION_RELATIVE);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, session);
  }
  return runDir;
}

function verdictProcess(runDir, { cwd = REPO, extraArgs = [] } = {}) {
  const appData = join(runDir, "..", "appdata");
  mkdirSync(appData, { recursive: true });
  return spawnSync(process.execPath, [VERDICT, runDir, ...extraArgs], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, APPDATA: appData },
    maxBuffer: 32 * 1024 * 1024,
  });
}

function runVerdict(runDir, options = {}) {
  const result = verdictProcess(runDir, options);
  const output = `${result.stdout}${result.stderr}`;
  assert.notEqual(result.status, 2, `the verdict refused the run directory:\n${output}`);
  return output;
}

const efficiencyBlock = (output) => output.slice(output.indexOf("efficiency"));
const floorTurns = (output) => Number(/floor_turns\s+(\d+) = ceil\(/u.exec(output)?.[1]);
const ratioTurns = (output) => Number(/ratio\s+turns (\S+) \|/u.exec(output)?.[1]?.replace("x", ""));
const bucketTurns = (output, name) => Number(new RegExp(`^    ${name} +(\\d+) `, "mu").exec(output)?.[1]);

function withFixture(build, assertion) {
  const root = mkdtempSync(join(tmpdir(), "round-verdict-"));
  try {
    assertion(writeRun({ root, ...build() }), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the status-call count is read twice and the two readings are asserted to agree", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({
        steps: [
          { calls: [observeCall("c1")] },
          { calls: [planCall("c2", 4, "till_soil")] },
          {
            calls: [
              statusCall(
                "c3",
                "plan_c2",
                ["n1", "n2", "n3", "n4"].map((node) => [node, "succeeded", "till_soil"]),
              ),
            ],
          },
          { calls: [refusedPlanCall("c4")] },
          {
            calls: [
              statusCall(
                "c5",
                "plan_c2",
                ["n1", "n2", "n3", "n4"].map((node) => [node, "succeeded", "till_soil"]),
              ),
            ],
          },
          { calls: [stopCall("c6")] },
        ],
      }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.match(
        block,
        /stardew_action_program_status: 2 by the turn walk, 2 by a second parse of the raw file, 2 answers -> agree/u,
      );
      assert.equal(bucketTurns(block, "polls"), 2, "two status calls after a dispatch are two poll turns");
      assert.equal(bucketTurns(block, "questions"), 1);
      assert.equal(bucketTurns(block, "dispatches"), 1);
      assert.equal(bucketTurns(block, "refused_dispatches"), 1);
      assert.equal(
        bucketTurns(block, "housekeeping"),
        1,
        "a stop_action turn priced the run's bookkeeping, not a residual bucket",
      );
      assert.doesNotMatch(
        block,
        /^ {4}other\b/mu,
        "there is no residual bucket: every turn lands in one that names what it did",
      );
      assert.match(block, /accounting\s+6 bucket turns = 6 prompt turns/u);
      assert.equal(bucketTurns(block, "speech_only"), 0, "every turn here called something");
      assert.match(block, /assistant_messages\s+6 \(1\.0 per prompt turn\)/u);
      assert.match(block, /model_seconds_per_completed_action\s+6\.0s \/ 4 actions = 1\.5s per action/u);
      assert.match(block, /actions_done\s+4 nodes reached `succeeded` of 4 with a known state/u);
      assert.match(block, /objectives_done\s+2 = 1 declared player task\(s\)[^+]*\+ 1 target families \(till_soil\)/u);
      assert.match(block, /floor_turns\s+3 = ceil\(4\/4\) \+ 2/u);
      assert.match(block, /floor_native\s+0\.8s\s+<- status-call wait in this session/u);
      assert.match(block, /floor_wall\s+6\.8s = 3 turns x 2\.0s \+ 0\.8s/u);
      assert.match(block, /reading\s+with the same work at 4 nodes per plan and zero polls/u);
    },
  ));

test("a call that was never answered is reported as a DISAGREEMENT, not reconciled", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({
        steps: [
          { calls: [observeCall("c1")] },
          { calls: [planCall("c2", 3, "cut_weeds")] },
          { calls: [statusCall("c3", "plan_c2", [["n1", "succeeded", "cut_weeds"]])] },
          { calls: [statusCall("c4", "plan_c2", [["n1", "succeeded", "cut_weeds"]])] },
        ],
        answered: (_index, call) => call.id !== "c4",
      }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.match(
        block,
        /2 by the turn walk, 2 by a second parse of the raw file, 1 answers -> DISAGREE \(1 call\(s\) never answered\)/u,
      );
      assert.match(block, /this verdict does not pick one/u);
    },
  ));

test("the same actions in fewer, larger plans price lower on both the floor and the ratio", () => {
  const oneNodePlans = [];
  for (let index = 0; index < 12; index += 1) {
    oneNodePlans.push({ calls: [planCall(`p${index}`, 1, "cut_weeds")] });
    oneNodePlans.push({
      calls: [statusCall(`s${index}`, `plan_p${index}`, [[`n${index}`, "succeeded", "cut_weeds"]])],
    });
  }
  const sixNodePlans = [];
  for (let index = 0; index < 2; index += 1) {
    const states = Array.from({ length: 6 }, (_, node) => [`n${index}_${node}`, "succeeded", "cut_weeds"]);
    sixNodePlans.push({ calls: [planCall(`q${index}`, 6, "cut_weeds")] });
    sixNodePlans.push({ calls: [statusCall(`t${index}`, `plan_q${index}`, states)] });
  }

  const measure = (steps) => {
    let output = null;
    withFixture(
      () => ({ withResult: true, session: sessionFile({ steps }) }),
      (runDir) => {
        output = efficiencyBlock(runVerdict(runDir));
      },
    );
    return { output, floor: floorTurns(output), ratio: ratioTurns(output) };
  };

  const small = measure(oneNodePlans);
  const large = measure(sixNodePlans);
  assert.match(small.output, /W\s+measured 1 nodes/u);
  assert.match(large.output, /W\s+measured 6 nodes/u);
  assert.equal(small.floor, 12 + 2, "twelve one-node plans are twelve dispatches plus the two objectives");
  assert.equal(
    large.floor,
    2 + 2,
    "the same twelve actions in two six-node plans are two dispatches plus two objectives",
  );
  assert.equal(small.ratio, Number((24 / 14).toFixed(1)));
  assert.equal(large.ratio, Number((4 / 4).toFixed(1)));
  assert.ok(large.floor < small.floor, `floor did not fall: ${large.floor} vs ${small.floor}`);
  assert.ok(large.ratio < small.ratio, `ratio did not fall: ${large.ratio} vs ${small.ratio}`);
});

/**
 * THE INSERTED-NODE READING, AGAINST THE WORLD THE FIX EXISTS FOR.
 *
 * The population is the node ids the COMPILER reported, so the fixture carries them exactly as `body-program-script.ts`
 * publishes them, and the outcome is joined from the run's own bundle. A node the author never wrote that settled as a
 * failure fails the verdict by name; a run whose plans inserted nothing is `blocked` rather than green.
 */
test("an inserted node that settled as a failure is named and fails the verdict", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({
        steps: [
          {
            calls: [
              planCall("i1", 3, "talk_to_npc", ["auto_dismiss_02"]),
              statusCall("si1", "plan_i1", [
                ["n01", "succeeded", "talk_to_npc"],
                ["auto_dismiss_02", "failed", "dismiss_modal"],
                ["n03", "succeeded", "chop_tree"],
              ]),
            ],
          },
        ],
      }),
      programOutcomes: [
        {
          programId: "plan_i1",
          nodeOutcomes: [
            { nodeId: "n01", actionId: "talk_to_npc", state: "succeeded" },
            {
              nodeId: "auto_dismiss_02",
              actionId: "dismiss_modal",
              state: "failed",
              reasonCode: "no_modal_present",
            },
            { nodeId: "n03", actionId: "chop_tree", state: "succeeded" },
          ],
        },
      ],
    }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.match(output, /inserted_nodes\s+1 node\(s\) the compiler wrote across 1 plan\(s\), 1 not succeeded/u);
      assert.match(
        output,
        /inserted_node_failed:auto_dismiss_02:dismiss_modal:no_modal_present - the compiler wrote this node to give the body back/u,
      );
      assert.equal(result.status, 1, "an inserted node that failed is the defect this reading exists for");
    },
  ));

test("a run whose plans inserted nothing reports the inserted-node gate as blocked, not green", () =>
  withFixture(
    () => ({ withResult: true, session: sessionFile({ steps: [{ calls: [planCall("n1", 1, "cut_weeds")] }] }) }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.match(
        output,
        /inserted_nodes\s+blocked: this run's plans inserted nothing, so the gate examined 0 inserted node\(s\) - not green, nothing to check/u,
      );
      assert.doesNotMatch(output, /inserted_node_failed/u);
      assert.notEqual(result.status, 1, "nothing to check is blocked, not red");
    },
  ));

test("an inserted node whose outcome was never recorded is unmeasured, not zero", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({ steps: [{ calls: [planCall("u1", 2, "talk_to_npc", ["auto_dismiss_02"])] }] }),
    }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.match(output, /1 with no recorded outcome \(unmeasured, not zero\)/u);
      assert.doesNotMatch(output, /inserted_node_failed/u);
    },
  ));

test("a run whose bundle and session never reached its directory says not_measured and names both fields", () =>
  withFixture(
    () => ({ withResult: false, session: null }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.match(block, /^efficiency {10}not_measured$/mu);
      assert.match(
        block,
        /field {13}result\.json toolTiming\.record, and runtime-root\/contexts\/\*\*\/sessions\/\*\.jsonl/u,
      );
      assert.doesNotMatch(block, /\b0 turns\b/u);
    },
  ));

test("a stopped run prints the buckets it can measure and not_measured for what it cannot", () =>
  withFixture(
    () => ({
      withResult: false,
      session: sessionFile({
        steps: [{ calls: [planCall("c1", 5, "plant_seed")] }, { calls: [observeCall("c2")] }],
      }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.match(block, /dispatches\s+1 /u);
      assert.match(block, /questions\s+1\s/u);
      assert.match(
        block,
        /actions_done\s+0 nodes reached `succeeded` of 0 with a known state {2}<- session status snapshots/u,
      );
      assert.match(
        block,
        /not_measured: 1 accepted plan\(s\) \(5 nodes\) were never polled, so their node states are unknown - not zero - and the target families they named are not in this session either: a plan answer states the program's SIZE and its failures, and the program itself is read by id \(`stardew_action_program_status`\)/u,
      );
      // THE FLOOR MAY ONLY FALL. `floor_turns` is `ceil(succeeded / largest) + objectives`, and one of those objectives used
      // to be the family this unpolled plan named in its echoed node array - which the answer no longer carries. A floor is a
      // lower bound, so a smaller one is still a bound: what changed is that this reading can no longer count a family it
      // cannot read, and the line above says so.
      assert.match(block, /floor_turns\s+1 = ceil\(0\/5\) \+ 1/u);
      assert.match(
        block,
        /floor_native\s+not_measured\s+<- not_measured: neither result\.json programOutcomes\[\]\.executions\[\]\.atMs\/settledAtMs nor a status-call wait exists in this session/u,
      );
      assert.match(block, /floor_wall\s+not_measured = 1 turns x 2\.0s \+ not_measured/u);
    },
  ));

test("the declared cap is read from the file that enforces it, and named when it cannot be read", () =>
  withFixture(
    () => ({ withResult: false, session: sessionFile({ steps: [{ calls: [observeCall("c1")] }] }) }),
    (runDir, root) => {
      const fromRepo = efficiencyBlock(runVerdict(runDir));
      assert.match(
        fromRepo,
        /declared cap 256 nodes \(host\/src\/extensions\/stardew\/tools\/body-program-script\.ts\)/u,
      );
      const elsewhere = efficiencyBlock(runVerdict(runDir, { cwd: root }));
      assert.match(
        elsewhere,
        /declared cap not_measured: host\/src\/extensions\/stardew\/tools\/body-program-script\.ts MAX_PLAN_NODES was not readable/u,
      );
    },
  ));

test("a launch receipt with no closure is a BLOCKED reading that names the run and refuses to exit 0", () =>
  withFixture(
    () => ({ withResult: false, session: null, ending: null }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.match(
        output,
        /^0 run ended\s+BLOCKED\s+pid undefined, which armed this run directory at a time its receipt does not carry, never wrote a closure record/mu,
        "round67's shape: a launch receipt and nothing else",
      );
      assert.match(output, /never wrote a closure record/u);
      assert.match(output, /Not silent, not green/u);
      assert.equal(result.status, 2, "a refused reading must not exit 0");
    },
  ));

test("a run whose closure records a death reads DIED, beside the progress it reached", () =>
  withFixture(
    () => ({ withResult: false, session: null, ending: "died" }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.match(
        output,
        /^0 run ended\s+DIED\s+died at 2026-11-10T09:01:00\.000Z \(runner_exited:1; after 60s\), result absent, progress 2 line\(s\) last turn 1 last event run_ended/mu,
      );
      assert.notEqual(result.status, 2, "a recorded death is not a blocked reading");
    },
  ));

test("a directory nothing armed says NOT MEASURED rather than implying the run was fine", () =>
  withFixture(
    () => ({ withResult: false, session: null, ending: null }),
    (runDir) => {
      rmSync(join(runDir, "launch.json"), { force: true });
      const output = runVerdict(runDir);
      assert.match(output, /^0 run ended\s+NOT MEASURED\s+no launch receipt in this run directory/mu);
      assert.match(output, /not a claim that the run was fine/u);
    },
  ));

// THE CROSSINGS NUMBER. The loop counted the nights it watched and the artifact published that count as the nights the
// run lived; these fixtures are the shapes that difference takes, and the evidence that answers it.
const sleepReceipt = (atMs, requestId) => ({
  type: "execution_receipt",
  atMs,
  reasonCode: "day_advanced",
  requestId,
  evidence: { detail: "state=passed;reason=day_advanced;entered_via=native_sleep_prompt;day_before=4;day_after=5" },
});
const dayStartedFact = (day) => ({
  type: "world_fact",
  worldFactKind: "day_started",
  worldFactPayload: { eventId: `day_started_day_${String(day)}` },
});
const watchedNight = (day) => ({
  day,
  terminal: { state: "succeeded", reasonCode: "day_advanced" },
  after: { dayOfMonth: 5 },
  menus: [],
});
const twoTurns = () => sessionFile({ steps: [{ calls: [observeCall("c1")] }, { calls: [] }] });

test("a night crossed after the watcher stopped is counted, named post_watch beside all four numbers", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: { daysCrossed: 2, passOutNights: 0, unobservedNights: 0 },
      },
      timeline: [
        sleepReceipt(1794310882971, "r1"),
        sleepReceipt(1794311627708, "r2"),
        sleepReceipt(1794312231618, "r3"),
        dayStartedFact(5),
        dayStartedFact(6),
        dayStartedFact(7),
      ],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /nights\s+crossings 3 by the run's own evidence: 2 watched, 1 post_watch/u);
      assert.match(output, /sleep_receipts\s+3\s+<- timeline\.jsonl/u);
      assert.match(output, /day_started_facts\s+3\s+<- timeline\.jsonl/u);
      assert.match(output, /day_records\s+2\s+<- result\.json multiday\.dayRecords/u);
      assert.match(output, /recorded\s+2\s+<- result\.json multiday\.crossings/u);
      assert.match(output, /observed\s+watch, watch, post_watch/u);
      // THE DISAGREEMENT NAMES THE CLAIM, NOT THE EVIDENCE. The three nights are agreed by the receipts and the calendar
      // (3 = 3, printed above); what falls short is the loop's own watch and the number this artifact published, which is
      // the round44 defect - so those are the two sources named, and a run whose evidence also disagreed would name
      // every readable source instead (the fixture below).
      assert.match(output, /DISAGREEMENT\s+crossings_disagree:day_records=2:recorded=2/u);
      assert.match(output, /4 night mechanism\s+PASS\s+crossed=3 \(evidence: 2 watched, 1 post_watch\)/u);
      assert.doesNotMatch(output, /crossings 2 by the run's own evidence/u, "the watched count is not the crossings");
    },
  ));

test("evidence sources that disagree are printed with all their numbers rather than reconciled into one", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: { daysCrossed: 2, passOutNights: 0, unobservedNights: 0 },
      },
      timeline: [
        sleepReceipt(1, "r1"),
        sleepReceipt(2, "r2"),
        sleepReceipt(3, "r3"),
        dayStartedFact(5),
        dayStartedFact(6),
      ],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /nights\s+crossings not_decided/u);
      // The three EVIDENCE sources are named, because they are the ones in conflict (3 receipts against 2 days the world
      // opened, and no pass-out fact to explain the gap): a run that cannot state how many nights it lived names every
      // number that refused it. The two claim sources are printed above and are not part of the claim about reality.
      assert.match(output, /DISAGREEMENT\s+crossings_disagree:sleep_receipts=3:night_endings=0:day_started_facts=2/u);
      assert.match(output, /4 night mechanism\s+PASS\s+crossed=not_decided/u);
      assert.doesNotMatch(output, /crossings 3 by the run's own evidence/u, "two evidence sources, no single number");
    },
  ));

// THE FINDING BEHIND THE VERDICT. Measured 2026-11-23 (`round95`): every printed row was green - `crossed=3 passOut=0
// unobserved=0`, receipts `examined 3 paired 3 unpaired 0`, three `day_started` facts, three `sleep` receipts - while the
// run was blocked, because the one finding (`level_up_menu_not_resolved:level_up_pair_not_in_snapshot` at
// `dayRecords[0].menus`) lived only in `result.json`. A clause that can fail prints the fact that failed it.
const blockedAssessment = (overrides = {}) => ({
  ok: false,
  state: "blocked",
  daysCrossed: 2,
  passOutNights: 0,
  unobservedNights: 0,
  crossings: 2,
  ...overrides,
});

const nightEvidence = () => [
  sleepReceipt(1794310882971, "r1"),
  sleepReceipt(1794311627708, "r2"),
  sleepReceipt(1794312231618, "r3"),
  dayStartedFact(5),
  dayStartedFact(6),
  dayStartedFact(7),
];

test("a blocked multi-day assessment prints the finding that blocked it, under the verdict it decided", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      sessionVerdict: "multiday_routine_blocked",
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: blockedAssessment({
          violations: [
            { code: "level_up_menu_not_resolved:level_up_pair_not_in_snapshot", where: "dayRecords[0].menus" },
          ],
        }),
      },
      timeline: nightEvidence(),
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^multiday_routine_blocked:level_up_menu_not_resolved:level_up_pair_not_in_snapshot at dayRecords\[0\]\.menus {2}<- .*multiday\.assessment\.violations\[0\] of 1 recorded$/mu,
        "the harness's own code and the field it points at print beside the verdict, not only in result.json",
      );
      // THE ROWS AROUND IT STAY WHAT THEY WERE. The night-mechanism row reads `unobservedNights`, which is 0 here, so a
      // reader who takes that row for the reason is wrong - which is exactly what the line above prevents.
      assert.match(output, /4 night mechanism\s+PASS/u);
    },
  ));

test("every finding is printed, each with its own index in the population it came from", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      sessionVerdict: "multiday_routine_blocked",
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: blockedAssessment({
          violations: [
            { code: "night_raised_unclosable_menu:LetterViewerMenu", where: "dayRecords[0].menus" },
            { code: "level_up_menu_not_resolved:no_receipt", where: "dayRecords[1].menus" },
          ],
        }),
      },
      timeline: nightEvidence(),
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^multiday_routine_blocked:night_raised_unclosable_menu:LetterViewerMenu at dayRecords\[0\]\.menus {2}<- .*violations\[0\] of 2 recorded$/mu,
      );
      assert.match(
        output,
        /^multiday_routine_blocked:level_up_menu_not_resolved:no_receipt at dayRecords\[1\]\.menus {2}<- .*violations\[1\] of 2 recorded$/mu,
      );
    },
  ));

test("a block with no finding recorded names the comparison and both sides, never `0 violations`", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      sessionVerdict: "multiday_routine_blocked",
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: blockedAssessment({ violations: [] }),
      },
      timeline: nightEvidence(),
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^multiday_routine_blocked:state "blocked" != "passed" with 0 findings recorded {2}<- the comparison the verdict's own arm makes/mu,
      );
      assert.doesNotMatch(output, /multiday_routine_blocked:.*0 violations/u);
    },
  ));

test("a multi-day assessment that passed prints no blocked line at all", () =>
  withFixture(
    () => ({
      withResult: true,
      session: twoTurns(),
      sessionVerdict: "completed",
      multiday: {
        crossings: 2,
        dayRecords: [watchedNight(1), watchedNight(2)],
        assessment: blockedAssessment({ ok: true, state: "passed", violations: [] }),
      },
      timeline: nightEvidence(),
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.doesNotMatch(output, /multiday_routine_blocked:/u);
    },
  ));

test("a tool-less turn is speech_only, a plan turn is a dispatch, and no residual bucket holds either", () => {
  const steps = [];
  for (let index = 0; index < 20; index += 1) steps.push({ calls: [] });
  for (let index = 0; index < 20; index += 1) steps.push({ calls: [planCall(`p${index}`, 1, "cut_weeds")] });
  withFixture(
    () => ({ withResult: true, session: sessionFile({ steps }) }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.equal(bucketTurns(block, "speech_only"), 20);
      assert.equal(bucketTurns(block, "dispatches"), 20);
      assert.doesNotMatch(block, /^ {4}other\b/mu, "the 45 % bucket that described nothing is gone");
      assert.match(block, /accounting\s+40 bucket turns = 40 prompt turns/u);
      assert.match(block, /of the \S+ wall, nothing unaccounted/u);
      assert.match(block, /speech_only\s+20 of 40 prompt turns made no tool call: \S+ \(\d+\.\d% of the wall\)/u);
      assert.match(block, /median turn \d+\.\ds, median text 2 chars/u);
      assert.match(block, /speech_only_messages 20 messages · \S+ - the same turns read by message/u);
      assert.match(block, /against 0\.0s in 0 poll turn\(s\)/u);
    },
  );
});

// THE UNIT. A bucket is a prompt turn, so a turn that spoke, dispatched and then spoke again is ONE dispatch turn - and
// the messages it took are counted on the message line, not as three turns.
test("three assistant messages in one prompt turn are ONE dispatch turn, and the message line counts three", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({
        steps: [
          { calls: [], text: "先看一眼。" },
          { calls: [planCall("c1", 2, "cut_weeds")], prompt: false },
          { calls: [], prompt: false, text: "排好了，两格都交给你。" },
        ],
      }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.equal(bucketTurns(block, "dispatches"), 1, "two text messages do not make a second turn");
      assert.equal(bucketTurns(block, "speech_only"), 0);
      assert.match(block, /prompt_turns\s+1 - one turn per delivered user message/u);
      assert.match(block, /assistant_messages\s+3 \(3\.0 per prompt turn\)/u);
      assert.match(block, /^ {4}dispatches +1 +3\.0s/mu, "the turn's seconds are its three messages' seconds");
      assert.match(block, /accounting\s+1 bucket turns = 1 prompt turns/u);
      assert.match(block, /accounting_messages\s+3\.0s of assistant time over 3 messages/u);
    },
  ));

test("two text-only messages in one prompt turn are ONE speech_only turn, and the message line counts two", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({
        steps: [
          { calls: [], text: "嗯。" },
          { calls: [], prompt: false, text: "想想。" },
        ],
      }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.equal(bucketTurns(block, "speech_only"), 1);
      assert.match(block, /^ {4}speech_only +1 +2\.0s/mu);
      assert.match(block, /speech_only\s+1 of 1 prompt turns made no tool call/u);
      // 5 characters across two messages: the reading prices the turn's own text, so a short turn is visible as short.
      assert.match(block, /median text 5 chars, largest 5 chars/u);
      assert.match(block, /speech_only_messages 2 messages · 2\.0s/u);
    },
  ));

test("seconds that reach no bucket fail the verdict loudly, naming how many", () => {
  const steps = [
    { calls: [observeCall("c1")] },
    { calls: [observeCall("c2")], timestamp: "not-a-date" },
    { calls: [observeCall("c3")] },
  ];
  withFixture(
    () => ({ withResult: true, session: sessionFile({ steps }) }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.equal(result.status, 1, `an unbalanced accounting must exit non-zero:\n${output}`);
      assert.match(output, /accounting\s+.*MISSING \d+\.\ds in no bucket/u);
      assert.match(output, /ACCOUNTING FAILURE\s+\d+\.\ds of the \d+\.\ds wall reaches no bucket/u);
      assert.match(output, /the buckets do not add up, so no share here can be read/u);
    },
  );
});

// THE WAKE ACCOUNT, as the verdict must read it.
//
// The wall clock of a live run is 94% model time because the harness wakes her per programme rather than per objective.
// Two of the three readings are arithmetic on what the verdict already measures (prompt turns and the objectives they
// served, the buckets' seconds against the wall); the third - what was suppressed, and why - exists nowhere but in the
// runner's own account, so a run that did not publish it must say so by field name instead of printing a zero.
const WAKE_STEPS = [
  { calls: [observeCall("c1")] },
  { calls: [planCall("c2", 4, "till_soil")] },
  {
    calls: [
      statusCall(
        "c3",
        "plan_c2",
        ["n1", "n2", "n3", "n4"].map((node) => [node, "succeeded", "till_soil"]),
      ),
    ],
  },
  { calls: [refusedPlanCall("c4")] },
  { calls: [stopCall("c5")] },
  { calls: [observeCall("c6")] },
];

test("the verdict prices the wakes: how many per objective, and the model's share of the wall", () =>
  withFixture(
    () => ({
      withResult: true,
      multiday: {
        wakes: {
          total: 6,
          suppressed: 3,
          noWakeForMs: 92_000,
          noWakeTurns: 41,
          dayLoopWithheldWakeMs: 180_000,
          dayLoopWithheldWakeReason: "waiting_for_the_world",
          suppressedByReason: { body_still_working: 2, objective_met: 1 },
          byReason: { day_start: 1, continuation: 2, stall_wake: 0, day_end_offer: 1, player_input: 0 },
        },
      },
      session: sessionFile({ steps: WAKE_STEPS }),
    }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      // Six prompt turns serving two objectives: the number the round44 baseline is stated in.
      assert.match(block, /wakes_per_objective\s+3\.0 = 6 prompt turns \/ 2 objectives/u);
      // The model's own seconds against the measured wall, not against the buckets' own sum.
      assert.match(block, /wall_ms_in_model\s+[1-9]\d?\.\d% = 6\.0s model \/ \d+\.\ds wall/u);
      assert.match(block, /prompt_turns_by_reason\s+6 prompt turns/u);
      assert.match(block, /day_start 1, continuation 2, stall_wake 0, day_end_offer 1, player_input 0/u);
      assert.match(block, /suppressions_by_reason\s+3: body_still_working 2, objective_met 1/u);
      // THE SILENCE, IN THE FORM THE RUNNER PUBLISHES IT: how long she was left alone, read from the turn stream, and the
      // day loop's own share of the wait beside it - never one published as the other.
      assert.match(
        block,
        /no_wake_for_ms\s+no_wake_for_ms:92000 over 41 turn openings - the longest stretch with no turn opened; the day loop withheld its own wake for up to 180000 ms \(waiting_for_the_world\)/u,
      );
    },
  ));

test("a run that published no wake account says so by field name, never as a zero", () =>
  withFixture(
    () => ({ withResult: true, session: sessionFile({ steps: WAKE_STEPS }) }),
    (runDir) => {
      const block = efficiencyBlock(runVerdict(runDir));
      assert.match(block, /wakes_per_objective\s+3\.0 = 6 prompt turns \/ 2 objectives/u);
      assert.match(
        block,
        /prompt_turns_by_reason\s+not_measured \(result\.json multiday\.wakes was not published by this run\)/u,
        "an absent account is not an account of zero suppressions",
      );
    },
  ));

// THE RUN'S OTHER RECORD. A run directory armed by a launch receipt and holding no bundle is a run that has not finished -
// and that is when its work matters most, because a narrow run looks exactly like a working one. These two tests pin what
// the verdict now reads from the log, and what it refuses to read from a neighbour's file.
const START_MS = Date.parse("2026-11-19T10:30:34.853Z");
const receiptLine = (executionId, actionId, state, nodeId = "n01") =>
  `BRIDGE_FACT ${JSON.stringify({
    type: "execution_receipt",
    atMs: START_MS + 1000,
    executionId,
    requestId: `request-${executionId}`,
    reasonCode: state,
    worldFactPayload: {
      actionId,
      executionId,
      state,
      reasonCode: state,
      origin: { kind: "programme", programId: "plan_1", nodeId },
    },
  })}`;

/** The log a run writes while it is going: two successes and a rejection, keyed on their execution ids. */
const RUNNER_LOG_LINES = [
  `LAUNCH_PHASE {"phase":"launcher_start","atMs":${START_MS + 1654}}`,
  receiptLine("exec-1", "move_to_tile", "succeeded"),
  receiptLine("exec-2", "move_to_tile", "succeeded"),
  receiptLine("exec-3", "navigate_to_destination", "rejected"),
  'AGENT_PROGRAM_SUBMIT {"programId":"plan_1","code":"accepted","nodes":2}',
];

function writeRunnerLog(root, lines) {
  const directory = join(root, "logs");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "_multiday_routine-round99-live-runner.log"), `${lines.join("\n")}\n`, "utf8");
  return directory;
}

test("a run that never ended is read from its log, and its own missing Mod log is not filled from a neighbour", () =>
  withFixture(
    () => ({ withResult: false, session: null, ending: null, startedAtMs: START_MS }),
    (runDir, root) => {
      const logs = writeRunnerLog(root, RUNNER_LOG_LINES);
      const result = verdictProcess(runDir, { extraArgs: ["--log-dir", logs] });
      const output = `${result.stdout}${result.stderr}`;
      assert.match(
        output,
        /^1 contract errors\s+NOT EXERCISED\s+mod not measured: this run has no /mu,
        "a PASS from a rolling SMAPI window over every run on the machine is the false clean this row exists to prevent",
      );
      assert.match(output, /^work\s+3 executions keyed on the executionId/mu);
      assert.match(output, /^ {4}settled\s+succeeded 2, rejected 1 {2}<- live-runner\.log execution_receipt states/mu);
      assert.match(output, /^ {4}actions\s+move_to_tile 2, navigate_to_destination 1$/mu);
      assert.match(
        output,
        /^ {4}bundle\s+not_measured: this run has published no result\.json/mu,
        "what the run had done is not what it did: the bundle line says which of the two this is",
      );
      assert.match(
        output,
        /^a_reading_names_the_source_it_read readings examined \d+ · from-result 0 · from-log [1-9]\d* · unmeasured 0$/mu,
      );
      assert.equal(result.status, 2, "a launch receipt with no closure is still a refused reading");
    },
  ));

test("a finished run prints the bundle count and the log count side by side, never their sum", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      startedAtMs: START_MS,
      programOutcomes: [
        { programId: "plan_1", nodeOutcomes: [], executions: [{ atMs: START_MS, settledAtMs: START_MS + 10 }] },
        { programId: "plan_2", nodeOutcomes: [], executions: [{ atMs: START_MS, settledAtMs: START_MS + 20 }] },
      ],
    }),
    (runDir, root) => {
      const logs = writeRunnerLog(root, RUNNER_LOG_LINES);
      const output = runVerdict(runDir, { extraArgs: ["--log-dir", logs] });
      assert.match(
        output,
        /^ {4}bundle\s+result\.json records 2 executions in 2 programmes; 0 of them published no receipt/mu,
      );
      assert.match(output, /two readings of one run, never summed/u);
      assert.match(
        output,
        /^a_reading_names_the_source_it_read readings examined \d+ · from-result 1 · from-log [1-9]\d* · unmeasured 0$/mu,
      );
    },
  ));

// `round87b` (`.live-runs/game-ladder/2026-11-21T13-38-15-600Z-multiday_routine`): `sessionTurns[2].spokenLines` was `[]`
// while `run-progress.jsonl` presented nineteen bubbles after that turn's `turn_started`. Two artifacts, one population,
// two different values - and the reader trusted the turn record, which is the derived one.
const ROUND87B_PROGRESS = Object.freeze([
  { event: "turn_started", turn: 0, reason: "day_start" },
  { event: "presented", index: 0 },
  { event: "presented", index: 1 },
  { event: "turn_started", turn: 1, reason: "day_start" },
  { event: "presented", index: 2 },
  { event: "turn_started", turn: 2, reason: "day_start" },
  { event: "presented", index: 3 },
  { event: "presented", index: 4 },
]);

test("the turn record's lines are compared with the run's own progress record, and the derived one is named", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      sessionTurns: [
        { goalIndex: 0, day: 1, spokenLines: ["一", "二"] },
        { goalIndex: 1, day: 2, spokenLines: ["三"] },
        { goalIndex: 2, day: 3, spokenLines: [] },
      ],
      presentation: { pieceCount: 5 },
      progress: [...ROUND87B_PROGRESS],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /^speech {14}3 of 5 lines {2}DISAGREE {2}<- result\.json sessionTurns\[\]\.spokenLines/mu);
      assert.match(
        output,
        /run-progress\.jsonl presented 5 · result\.json presentation\.pieceCount 5 -> the two agree, so the population is 5 and sessionTurns\[\]\.spokenLines is the reading that is short/u,
      );
      // The per-turn windows are the progress record's own: the day-3 turn comes out at 0 of 2, which is the defect.
      assert.match(output, /turn 0 2 of 2 · turn 1 1 of 1 · turn 2 0 of 2/u);
    },
  ));

test("the turn record that reads the same windows as the progress record agrees with it", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      // The shape the fixed runner publishes: each turn's lines run to the NEXT turn's start.
      sessionTurns: [
        { goalIndex: 0, day: 1, spokenLines: ["一", "二"] },
        { goalIndex: 1, day: 2, spokenLines: ["三"] },
        { goalIndex: 2, day: 3, spokenLines: ["四", "五"] },
      ],
      presentation: { pieceCount: 5 },
      progress: [...ROUND87B_PROGRESS],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /^speech {14}5 of 5 lines {2}AGREE {2}<- result\.json sessionTurns\[\]\.spokenLines/mu);
      assert.doesNotMatch(output, /is the reading that is short/u);
    },
  ));

test("the speech reading is not_measured, never a pass, when only one side of the comparison exists", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      sessionTurns: [{ goalIndex: 0, day: 1, spokenLines: ["一"] }],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /^speech {14}not_measured$/mu);
      assert.match(output, /this run directory does not hold both sides/u);
    },
  ));

// `round89`'s eighteenth bubble, verbatim from that run's `presentation.pieces`: the provider's own stray `b` in front of
// her line. The verdict refuses it by name, and the turn record's two populations add back up to the run's own presented
// count, so a refused bubble is not a line the run lost.
const ROUND89_FRAGMENT_BUBBLE = "b 十五包防风草种子到手，兜里还剩七百六。回农场把它们都点进地里去。";

test("a delivered bubble that carries a fragment is refused by name, and the speech population still adds up", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      sessionTurns: [
        { goalIndex: 0, day: 1, spokenLines: ["一", "二"] },
        {
          goalIndex: 1,
          day: 2,
          spokenLines: ["三"],
          refusedBubbles: [{ index: 3, code: "bubble_carried_a_fragment:b 十五包防风草种子到手，兜里还剩七百六" }],
        },
        { goalIndex: 2, day: 3, spokenLines: ["四"] },
      ],
      presentation: {
        pieceCount: 5,
        pieces: [
          { index: 0, text: "一", locale: "zh-CN" },
          { index: 1, text: "二", locale: "zh-CN" },
          { index: 2, text: "三", locale: "zh-CN" },
          { index: 3, text: ROUND89_FRAGMENT_BUBBLE, locale: "zh-CN" },
          { index: 4, text: "四", locale: "zh-CN" },
        ],
      },
      progress: [
        { event: "turn_started", turn: 0, reason: "day_start" },
        { event: "presented", index: 0 },
        { event: "presented", index: 1 },
        { event: "turn_started", turn: 1, reason: "day_start" },
        { event: "presented", index: 2 },
        { event: "presented", index: 3 },
        { event: "turn_started", turn: 2, reason: "day_start" },
        { event: "presented", index: 4 },
      ],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^1b delivered bubble text +FAIL +examined 5 delivered bubble\(s\) · refused 1 · #3 bubble_carried_a_fragment:b 十五包防风草种子到手，兜里还剩七百六$/mu,
      );
      assert.match(
        output,
        /^speech {14}5 of 5 lines {2}AGREE/mu,
        "a refused bubble is counted with the lines it was refused beside, not dropped from the population",
      );
      assert.match(
        output,
        /^ {2}refused +bubble_carried_a_fragment:b 十五包防风草种子到手，兜里还剩七百六 {2}<- result\.json sessionTurns\[\]\.refusedBubbles/mu,
      );
    },
  ));

const ROUND87B_CADENCE = Object.freeze({
  actions: 293,
  measured: 293,
  unmeasured: 0,
  flat: 13,
  program: 280,
  execMs: Object.freeze({ median: 76, max: 50317, sum: 468501 }),
  thinkMs: Object.freeze({ median: 50382, max: 645115, sum: 1345364 }),
  idleMs: Object.freeze({ median: 50451, max: 645229, sum: 1346240 }),
});

test("a dispatch gap with program work inside it is printed as not_measured, never as the model's thinking", () =>
  withFixture(
    () => ({ withResult: true, session: null, actionCadence: ROUND87B_CADENCE }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^ {2}cadence {11}not_measured \(program_work_inside_the_gap:13_flat_of_293_actions\) · the flat channel measured 1345\.4s over 12 dispatch gap\(s\), longest 645\.1s/mu,
      );
      assert.match(output, /the number is the flat channel's, not the model's/u);
    },
  ));

test("a bundle that predates the split is read by the same rule, from the counts it does publish", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      // No `thinkMsNotMeasured`/`dispatchGapMs`: the field a reviewer quoted straight out of an older run's result.json.
      actionCadence: { ...ROUND87B_CADENCE, thinkMsNotMeasured: undefined, dispatchGapMs: undefined },
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /not_measured \(program_work_inside_the_gap:13_flat_of_293_actions\)/u);
      assert.match(output, /over 12 dispatch gap\(s\), longest 645\.1s/u);
    },
  ));

test("a run whose work all went through the flat clock keeps its thinkMs reading", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      actionCadence: {
        actions: 12,
        measured: 12,
        unmeasured: 0,
        flat: 12,
        program: 0,
        execMs: { median: 70, max: 300, sum: 900 },
        thinkMs: { median: 4000, max: 9000, sum: 22000 },
        idleMs: { median: 4100, max: 9100, sum: 23000 },
        thinkMsNotMeasured: null,
        dispatchGapMs: null,
      },
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^ {2}cadence {11}22\.0s of dispatch gap over 11 gap\(s\) \(median 4\.0s, longest 9\.0s\)/mu,
      );
    },
  ));

// ---------------------------------------------------------------------------------------------------------------
// A BODY THAT CAME BACK LOCKED AFTER AN EXECUTION ENDED.
//
// Every fixture below is the shape `round88` published on 2026-11-21 (`.live-runs/game-ladder/
// 2026-11-21T17-48-27-810Z-multiday_routine`): one `fish_here` cast settled `fish_here_catch_window_deadline_expired`
// at 18:08:32.593Z and the six `move_to_tile` refusals that followed - 18:08:38 to 18:12:48, as the game clock stood
// still - said `held_by=stalled_with_no_holder:CanMove`. The run's verdict read it as a bridge story, so these tests
// state the invariant that was missing: the code names the execution that ENDED, never the action that was refused
// afterwards, and the first screen carries the writer even when no artifact names one.
const ROUND88_ENDED_AT = Date.parse("2026-11-21T18:08:32.593Z");

const modReceipt = ({ atMs, actionId, state, reasonCode, detail = "" }) => ({
  type: "execution_receipt",
  atMs,
  reasonCode,
  requestId: `request-${String(atMs)}`,
  executionId: `execution-${String(atMs)}`,
  evidence: { detail },
  worldFactPayload: { actionId, state, reasonCode, evidence: { detail } },
});

// `round88`'s own refusal sentence, verbatim, for the six `move_to_tile` requests that followed the expired cast.
const STALLED_HOLD_DETAIL =
  "held_by=stalled_with_no_holder:CanMove;can_move=false;admissible_actions=none;next_step=report_the_stalled_body";
const stalledReceipts = (count) =>
  Array.from({ length: count }, (_, index) =>
    modReceipt({
      atMs: ROUND88_ENDED_AT + 6_000 + index * 62_000,
      actionId: "move_to_tile",
      state: "rejected",
      reasonCode: "transient_busy",
      detail: STALLED_HOLD_DETAIL,
    }),
  );
// The expired cast's own receipt: no `held_by=` anywhere in it, which is what makes it an execution that owned the body.
const expiredCast = (
  detail = "location=Forest;target=water_360abce006039168;tile=46,25;phase=awaiting_catch_window;steps=1",
) =>
  modReceipt({
    atMs: ROUND88_ENDED_AT,
    actionId: "fish_here",
    state: "expired",
    reasonCode: "fish_here_catch_window_deadline_expired",
    detail,
  });

const firstScreen = (output) => /^body {2}(.*)$/mu.exec(output)?.[1] ?? "";
const bodyHoldBlock = (output) => output.slice(output.indexOf("body-hold-leak"));

test("a slot-holding end followed by a stalled body blocks the verdict, and the code names the end", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      bridgeFacts: [expiredCast(), ...stalledReceipts(6)],
      // `round88`'s own Mod log: the probe landed after that run, so the file was read and carried no `[body-hold]`
      // line at all. A directory with no `mod-log.txt` is the other shape, and says `no_mod_log`.
      modLog: "[GameBuddy] GameBuddy engine-loop probe installed on StardewValley.Game1.Update with CountFrame.\n",
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^body {2}implicit_body_hold_leak:fish_here:fish_here_catch_window_deadline_expired {2}writer=none_logged$/mu,
        "the first screen carries the leak code and the writer, before the rows table",
      );
      assert.doesNotMatch(
        output,
        /implicit_body_hold_leak:move_to_tile/u,
        "`move_to_tile` was refused because the body was already held - it is the victim, not the writer",
      );
      assert.match(bodyHoldBlock(output), /BLOCKED {2}implicit_body_hold_leak:fish_here/u);
      assert.match(output, /stalled_with_no_holder:CanMove x6/u);
      assert.match(output, /slot-holding actions 15 · of \d+ mounted · windows examined 1 · blocked 1/u);
      assert.match(output, /writer {12}none_logged - mod-log\.txt carried no \[body-hold\] unattributed line/u);
    },
  ));

test("a [body-hold] line in the Mod log is the writer the first screen names", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      bridgeFacts: [expiredCast(), ...stalledReceipts(2)],
      modLog: [
        "[GameBuddy] GameBuddy engine-loop probe installed on StardewValley.Game1.Update with CountFrame.",
        "[GameBuddy] [body-hold] unattributed site=StardewValley.Farmer.set_CanMove;declared=native:StardewValley.Farmer.set_CanMove;open_ended=true;frames=set_CanMove<CanMoveSet<Update",
        "[GameBuddy] [body-hold] declared holder=body_pause:emote;reason=native_body_timer;pause_ms=200;site_duration_ms=200",
      ].join("\n"),
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(
        output,
        /^body {2}implicit_body_hold_leak:fish_here:fish_here_catch_window_deadline_expired {2}writer=StardewValley\.Farmer\.set_CanMove$/mu,
      );
      assert.match(
        bodyHoldBlock(output),
        /writer {12}StardewValley\.Farmer\.set_CanMove \(native:StardewValley\.Farmer\.set_CanMove; last of 1 \[body-hold\] unattributed line\(s\) in mod-log\.txt\)/u,
      );
    },
  ));

// ---------------------------------------------------------------------------------------------------------------
// A WRITER NAMED BUT NOT PLACED IN TIME.
//
// Measured `round89` (2026-11-21T20-38-52-354Z): 14 `[body-hold] unattributed` lines named seven frames and no line
// carried a clock, so the verdict could say `FishingRod.tickUpdate` and not when - which leaves the writer unjoinable to
// the receipt that would explain it. The fixtures below are that log's three shapes: a line carrying the probe's own
// clocks, an older line carrying only its `[hh:mm:ss]` prefix, and an untimed console copy of a write whose file copy is
// stamped.
const PROBE_INSTALL_LINE =
  "[GameBuddy] GameBuddy body-hold probe installed on 4 site(s): Farmer.CanMove(set),body_pause:emote,body_pause:pool_entrance,body_pause:emote_selector.";
const probeLine = ({ site, gameMs = null, wallMs = null, frames = "Farmer.Update<Game1.UpdateCharacters" }) =>
  `[GameBuddy] [body-hold] unattributed site=${site};declared=native:${site};open_ended=true` +
  `${gameMs === null ? "" : `;game_ms=${String(gameMs)}`}${wallMs === null ? "" : `;wall_ms=${String(wallMs)}`}` +
  `;frames=${frames}`;

test("a [body-hold] line carrying the probe's own clocks is placed against the nearest receipt", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      bridgeFacts: [expiredCast(), ...stalledReceipts(2)],
      modLog: [
        PROBE_INSTALL_LINE,
        probeLine({ site: "FishingRod.tickUpdate", gameMs: 12_345_678, wallMs: ROUND88_ENDED_AT + 1_250 }),
      ].join("\n"),
    }),
    (runDir) => {
      const block = bodyHoldBlock(runVerdict(runDir));
      assert.match(
        block,
        /^ {4}placement {9}\[body-hold\] writer=FishingRod\.tickUpdate at game_ms=12345678 -> nearest receipt fish_here_catch_window_deadline_expired \+1250 ms$/mu,
        "the line's own clock places it, and the row names the receipt it lands beside",
      );
      assert.match(block, /^ {4}placed {12}1 of 1 \[body-hold\] unattributed line\(s\) placed/mu);
    },
  ));

test("a [body-hold] line with only its log prefix is placed by the run's own start", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      // The run's clock. The prefix carries local time with no date and no zone, so the only reading of it is against
      // this instant: the log's first stamp is the session's own first second, and the offset that puts it nearest here
      // is the one the machine was on.
      startedAtMs: START,
      bridgeFacts: [
        modReceipt({
          atMs: START + 7_627,
          actionId: "cut_weeds",
          state: "succeeded",
          reasonCode: "weeds_cut",
          detail: "tile=1,2",
        }),
      ],
      modLog: [
        "[09:00:00 INFO  SMAPI] SMAPI 4.5.2 with Stardew Valley 1.6.15 build 24356 on Windows 11",
        "[09:00:08 WARN  GameBuddy] " +
          probeLine({ site: "Crop.harvest", frames: "Crop.harvest<HoeDirt.performUseAction" }),
      ].join("\n"),
    }),
    (runDir) => {
      const block = bodyHoldBlock(runVerdict(runDir));
      assert.match(
        block,
        /^ {4}placement {9}\[body-hold\] writer=Crop\.harvest at 09:00:08 \(log prefix, ±1 s\) -> nearest receipt weeds_cut \+373 ms$/mu,
        "an older line is placed by the only clock it has, and the row says how coarse that clock is",
      );
    },
  ));

test("a [body-hold] line farther than the tree's longest silence from any receipt says so", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      bridgeFacts: [
        modReceipt({
          atMs: START + 68_000,
          actionId: "cut_weeds",
          state: "succeeded",
          reasonCode: "weeds_cut",
          detail: "tile=1,2",
        }),
      ],
      modLog: probeLine({ site: "Game1.UpdateOther", gameMs: 900, wallMs: START + 8_000 }),
    }),
    (runDir) => {
      const block = bodyHoldBlock(runVerdict(runDir));
      assert.match(
        block,
        /writer=Game1\.UpdateOther at game_ms=900 -> no receipt within 10 s \(nearest weeds_cut -60\.0 s\)/u,
        "a write into a window the bridge did not speak in is a fact, not a placement: it names the bound it missed",
      );
    },
  ));

test("a [body-hold] line with no clock is placed by its own site's timed copy in the same log", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      startedAtMs: START,
      bridgeFacts: [
        modReceipt({
          atMs: START + 59_073,
          actionId: "cut_weeds",
          state: "succeeded",
          reasonCode: "weeds_cut",
          detail: "tile=1,2",
        }),
      ],
      // `round89`'s two sources: the launcher's console capture, which stamps nothing, and the SMAPI file, which stamps
      // every line. The Mod logs a site once per session, so the two rows for one site are one write.
      modLog: [
        "[SMAPI] SMAPI 4.5.2 with Stardew Valley 1.6.15 build 24356 on Windows 11",
        probeLine({ site: "Farmer.Update" }),
        "[09:00:59 INFO  SMAPI] SMAPI 4.5.2 with Stardew Valley 1.6.15 build 24356 on Windows 11",
        "[09:00:59 WARN  GameBuddy] " + probeLine({ site: "Farmer.Update" }),
      ].join("\n"),
    }),
    (runDir) => {
      const block = bodyHoldBlock(runVerdict(runDir));
      assert.match(
        block,
        /writer=Farmer\.Update at no clock on the line \(untimed copy: its same-site copy at 09:00:59 places the write\) -> nearest receipt weeds_cut -73 ms/u,
        "the untimed copy is not left unplaced while the log beside it carries the clock for the same write",
      );
      assert.match(block, /^ {4}placed {12}2 of 2 \[body-hold\] unattributed line\(s\) placed/mu);
    },
  ));

test("a tool still up at its own settlement is a leak past the tree's longest declared swing", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      // The shape `farmhandexecutioncontroller.fishingactions.cs` publishes when it settles beside the body:
      // `can_move=…|using_tool=…`. The longest animation the tree declares bounds it, so a settle-time
      // `using_tool=true` has outlived every one of them by construction.
      bridgeFacts: [expiredCast("location=Forest;can_move=false|using_tool=true")],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(firstScreen(output), /^implicit_body_hold_leak:fish_here:fish_here_catch_window_deadline_expired/u);
      assert.match(output, /using_tool=true x1/u);
      // The printed bound is the longest class the tree declares, derived here from that declaration rather than
      // restated: a fourth animation branch must move this line without this test editing the number.
      const [longestClass] = Object.entries(ANIMATION_CLASS)
        .filter(([, ms]) => typeof ms === "number")
        .reduce((best, entry) => (entry[1] > best[1] ? entry : best));
      assert.match(
        output,
        new RegExp(
          `bound\\s+${String(USING_TOOL_BOUND_MS)} ms <- tools/lib/action-pace\\.mjs ANIMATION_CLASS\\.${longestClass}`,
          "u",
        ),
        `the printed bound must name the longest declared class (${longestClass}), got:\n${output}`,
      );
    },
  ));

test("a run whose slot-holding ends left nothing locked is clear, and prints the population it examined", () =>
  withFixture(
    () => ({
      withResult: true,
      session: null,
      bridgeFacts: [
        modReceipt({
          atMs: ROUND88_ENDED_AT,
          actionId: "navigate_to_destination",
          state: "rejected",
          reasonCode: "no_native_path",
          detail: "from=37,48;to=40,0;location=Farm;native=not_attempted;probe=cardinal_flood",
        }),
        modReceipt({
          atMs: ROUND88_ENDED_AT + 60_000,
          actionId: "cut_weeds",
          state: "rejected",
          reasonCode: "no_reachable_approach:76:31",
          detail: "target=76,31;actor=75,22;reach=1;approach=none",
        }),
      ],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /^body {2}clear · examined 1 · blocked 0/mu);
      assert.match(output, /windows examined 1 · blocked 0/u);
      assert.doesNotMatch(output, /implicit_body_hold_leak/u);
    },
  ));

test("a bundle that published no receipt stream says not_measured and names the field, and refuses nothing", () =>
  withFixture(
    () => ({ withResult: true, session: null }),
    (runDir) => {
      const output = runVerdict(runDir);
      assert.match(output, /^body {2}not_measured · examined 0 · blocked 0 · writer=no_mod_log$/mu);
      assert.match(bodyHoldBlock(output), /NOT_MEASURED {2}not_measured \(result\.json carries no bridgeFacts\)/u);
    },
  ));

test("a stall no ended execution can explain is refused (exit 2), never attributed to a guess", () =>
  withFixture(
    () => ({ withResult: true, session: null, bridgeFacts: stalledReceipts(2) }),
    (runDir) => {
      const result = verdictProcess(runDir);
      const output = `${result.stdout}${result.stderr}`;
      assert.equal(result.status, 2, `a stall nobody can be blamed for is a refused reading:\n${output}`);
      assert.match(output, /^body {2}not_measured · examined 0 · blocked 0/mu);
      assert.match(output, /unattributed {6}.*no non-Succeeded end of a slot-holding action at or before/u);
    },
  ));

test("the population is the Mod's own slot table, and every row names an action or the spec that carries one", () => {
  const slots = readBodySlotActions();
  assert.deepEqual(
    [...slots.actionIds, ...slots.specCarried],
    [...slots.actionIds, ...slots.specCarried],
    "the derived sets are printed whole",
  );
  assert.equal(
    slots.actionIds.length + slots.specCarried.length,
    slots.rows,
    `every one of the ${String(slots.rows)} declared rows names one action, either as a literal or as the spec member it carries (${slots.specCarried.join(", ")}); a row that names neither would make this reading narrower than the Mod`,
  );
  assert.deepEqual(
    slots.specCarried,
    ["travel.Action", "approach.ActionId"],
    "the two holds whose action id only the running spec has, named so a reader can see what the population excludes",
  );
  const mounted = readStardewActionIds();
  const stale = slots.actionIds.filter((actionId) => !mounted.has(actionId));
  assert.deepEqual(
    stale,
    ["hazard_evade", "tool_swing"],
    "hazard_evade is an internal proactive slot and tool_swing is the fallback owner word for a spec-carried swing, neither a published request action; any other unmounted slot word makes the population stale",
  );
});

test("the non-Succeeded population is the Mod's own enum minus its own non-terminal states and its two successes", () => {
  const states = readNonSucceededStates();
  const settled = [...states.wireWords].filter((word) => !states.unsettled.includes(word));
  assert.deepEqual(
    [...states.nonSucceeded, "succeeded", "partially_succeeded"].sort(),
    settled.sort(),
    "every settled state is either a success or a non-Succeeded end - a new terminal state may not fall between them",
  );
  // The four the invariant names are read through the enum, not spelled as wire strings here: a state the Mod stops
  // declaring terminal fails by name rather than by a rewritten expectation.
  for (const name of ["Expired", "Cancelled", "Rejected", "Uncertain"])
    assert.ok(
      states.wireWords.includes(name.toLowerCase()),
      `${name} is a state the Mod declares, and its wire word is what a receipt publishes`,
    );
  assert.ok(
    states.nonSucceeded.includes("expired") && states.nonSucceeded.includes("rejected"),
    "expired and rejected are ends, so a run that published either is a window",
  );
});

test("the [body-hold] lines are read as sites with the clocks they carry, and a log with none is an empty population rather than a pass", () => {
  assert.deepEqual(readProbeLines(null), null, "no log at all is not the same fact as a log with no line");
  assert.deepEqual(readProbeLines(""), []);
  const read = readProbeLines(
    [
      "[GameBuddy] [body-hold] declared holder=body_pause:emote;reason=native_body_timer;pause_ms=200",
      "[GameBuddy] [body-hold] unattributed site=Foo.Bar;declared=native:Foo.Bar;open_ended=true;frames=a<b",
      `[09:00:08 WARN  GameBuddy] [body-hold] unattributed site=Baz.Qux;declared=native:Baz.Qux;open_ended=true;game_ms=4137;wall_ms=${String(START)};frames=c<d`,
    ].join("\n"),
  );
  assert.deepEqual(
    read.map((line) => line.site),
    ["Foo.Bar", "Baz.Qux"],
    "only the unattributed line names a writer; the declared ones are the holds this Mod already knew",
  );
  assert.deepEqual(
    read.map(({ gameMs, wallMs, logStamp }) => [gameMs, wallMs, logStamp]),
    [
      [null, null, null],
      [4_137, START, "09:00:08"],
    ],
    "a line from before the probe carried a clock is null, not 0 - and `game_ms=none` is the same absence",
  );
  assert.equal(
    readProbeLines("[GameBuddy] [body-hold] unattributed site=A.B;game_ms=none;wall_ms=7")[0].gameMs,
    null,
    "a write outside a game names its clock as absent rather than placing it at the engine's first millisecond",
  );
  assert.equal(
    USING_TOOL_BOUND_MS,
    Math.max(...Object.values(ANIMATION_CLASS).filter((ms) => typeof ms === "number")),
    "the bound is the longest tool animation the tree declares, derived rather than restated",
  );
});

// ROWS 2 AND 5: what the model was actually shown about the environment, from the record the TURN writes.
//
// Measured 2026-11-21 (`round95`): both rows came back `NOT EXERCISED` with "this run has no environment-facts.jsonl: it
// predates the record" - a sentence about the run's date, on a run that was supposed to have written one, which is why the
// missing producer went unnoticed for as long as it was explained away. The absence has to name the producer that did not
// write and what the bundle holds instead; and a bundle that does hold the record has to answer both rows from the line
// the turn stated.
const lineOf = (output, row) => output.split("\n").find((line) => line.startsWith(row)) ?? "";

test("the two prompt-level rows name the producer that did not write, never the run's date", () => {
  // Two shapes, because the file's absence has two causes and the detail must name the one this bundle shows: a bundle that
  // kept a runtime root and holds no record, and a bundle that never captured a root at all.
  for (const [build, flag] of [
    [
      () => ({ withResult: true, session: sessionFile({ steps: [{ calls: [observeCall("c1")] }] }) }),
      /holds a runtime root with no such file/u,
    ],
    [() => ({ withResult: false, session: null }), /holds no runtime root at all/u],
  ])
    withFixture(build, (runDir) => {
      const output = runVerdict(runDir);
      for (const row of ["2 unwatered false zero", "5 villager coordinates"]) {
        const line = lineOf(output, row);
        assert.match(line, /NOT EXERCISED/u, `${row} is not exercised without a record:\n${output}`);
        assert.match(line, /not_measured:environment-facts\.jsonl/u, "the absence is a `not_measured` reading");
        assert.match(line, /createEnvironmentFactsRecord/u, "and it names the producer that did not write");
        assert.match(line, flag, "and what this bundle holds instead of one");
        assert.doesNotMatch(line, /predates/u, "a run is never explained by its date");
      }
    });
});

test("a run whose record exists answers both prompt-level rows from the line the turn stated", () =>
  withFixture(
    () => ({
      withResult: true,
      session: sessionFile({ steps: [{ calls: [observeCall("c1")] }] }),
      environmentFacts: [
        {
          schema: "gamebuddy_environment_facts_render/v1",
          at: iso(START),
          revision: 7,
          bytes: 96,
          overCap: false,
          text: "06:00；位置: 农场；脚下: (60, 20)；本图可去: 谢恩(72,18)；待浇水作物: 24（最近: 18,16）；体力: 270",
        },
      ],
    }),
    (runDir) => {
      const output = runVerdict(runDir);
      const unwatered = lineOf(output, "2 unwatered false zero");
      assert.match(unwatered, /PASS/u, `a non-zero unwatered count was rendered:\n${output}`);
      assert.match(unwatered, /1 non-zero of 1 rendered/u, "and the row says how many lines it came out of");
      assert.match(
        lineOf(output, "5 villager coordinates"),
        /PASS/u,
        `a same-map villager arrived with a tile:\n${output}`,
      );
    },
  ));
