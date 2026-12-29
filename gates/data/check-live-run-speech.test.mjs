import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import {
  bubbleGaps,
  cardConductRules,
  CARD_PATH,
  countedGateChecks,
  deliveredBubbles,
  METRONOME_RULE,
  progressReportClauses,
  readMetronome,
  readProgressReports,
  rulesChecks,
  rulesUnderTest,
  runDirChecks,
  SHORTEST_BUBBLE_GAP_MS,
  speechRules,
  TEXT_TESTS,
} from "./check-live-run-speech.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const CARD = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, CARD_PATH), "utf8"));

/**
 * `round73`'s seven delivered bubbles, verbatim from that run's own `result.json` (`presentation.pieces`), with the
 * moments the presentation port committed them at.
 *
 * THE RED CASE IS REAL HISTORY, not a shape written for this suite: the run was handed the shipped card, the card
 * declared `不报进度` in its own words, and the fifth bubble spelled `掰下来了`. Two of the seven report a finished step
 * and the other five say why they are not one - which is the narrowness this suite pins.
 */
const ROUND73 = {
  startedAtMs: 1794984809363,
  endedAtMs: 1794985062407,
  presentation: {
    pieceCount: 7,
    speechFrequency: {
      bubbles: 7,
      placedBubbles: 7,
      turns: 7,
      spanMs: 253044,
      oneEveryMs: 36149,
      shortestGapMs: 7133,
      shortestGap: { fromIndex: 2, toIndex: 3, gapMs: 7133 },
      notMeasured: null,
    },
    pieces: [
      { index: 0, atMs: 1794984854863, text: "醒了就起，趁日头还软。门口那三棵花椰菜该掰了，我出门了。" },
      {
        index: 1,
        atMs: 1794984901571,
        text:
          "嗯。 行，镇上你去忙，家里这摊我收拾。屋里刚出去，先把门口那三棵熟的花椰菜掰下来，再顺着地边把草和石头" +
          "一处处清了。 还落了一棵没掰，我这就过去。",
      },
      { index: 2, atMs: 1794984918904, text: "还剩一棵花椰菜卡在那块地上，我绕到它边上再掰。" },
      { index: 3, atMs: 1794984926037, text: "掰下来了。这边草和石头我接着往西捋。" },
      { index: 4, atMs: 1794984998509, text: "西头这片的草有点密，我顺着往西捋。花椰菜先揣包里，傍晚一并塞出货箱。" },
      {
        index: 5,
        atMs: 1794985036604,
        text:
          "西头这一圈总算能看出地皮了，地上落的东西我也顺手揣进兜里。你在镇上要是路过种子店，看看有没有便宜货。 " +
          "这几棵挡在院子中间的树我一并放倒，木头留着以后打箱子。西边这一片清完，下午我再看北头。",
      },
      { index: 6, atMs: 1794985051954, text: "树桩一个个挖掉，地上散的木头也捡了。中午前后我该把这些菜先送去过秤。" },
    ],
  },
};

function withTempDir(run) {
  const root = mkdtempSync(join(tmpdir(), "live-run-speech-"));
  try {
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the population is the card's own text: sections and bullets, parsed rather than listed", () => {
  const parsed = cardConductRules(CARD);
  assert.ok(parsed.sections.length > 0, "the shipped card declares at least one section");
  const bulletLines = CARD.data.system_prompt.split(/\r?\n/u).filter((line) => line.trim().startsWith("- "));
  assert.equal(
    parsed.rules.length,
    bulletLines.length,
    "every bullet in the card's system prompt is one rule, and none is invented",
  );
  assert.equal(parsed.sections.filter((section) => section.rules.length > 0).length, 1);
  for (const rule of parsed.rules)
    assert.equal(
      rule.section,
      parsed.sections.find((section) => section.rules.length > 0)?.name ?? "",
      `the rule "${rule.text}" sits in the card's section`,
    );
  // The property, not today's number: a rule added to the card tomorrow is in the population without an edit here.
  const grown = { data: { system_prompt: `${CARD.data.system_prompt}\n- 一条新加的规则。\n` } };
  assert.equal(cardConductRules(grown).rules.length, parsed.rules.length + 1);
  // And a card that declares nothing yields nothing rather than a fixture's opinion.
  assert.equal(cardConductRules({ data: {} }).rules.length, 0);
  assert.equal(cardConductRules(null).rules.length, 0);
});

test("the stated test is bound to the card's own phrase, and a card that stops saying it leaves the binding empty", () => {
  const bound = rulesUnderTest(CARD);
  assert.equal(bound.bindings.length, TEXT_TESTS.length, "every stated test has a rule in the shipped card");
  for (const binding of bound.bindings)
    assert.ok(binding.rules > 0, `the bound section "${binding.section}" declares the rules it governs`);
  // THE EXPIRY: remove the card's phrase everywhere and the binding is gone - the gate then blocks instead of passing
  // over nothing. The anchor is a phrase the card uses twice (the header and the bullet), so both have to go: a card
  // that still declares 不报进度在 its bullets is still declaring the rule this test reads.
  const reworded = {
    data: { system_prompt: CARD.data.system_prompt.split("不报进度").join("不絮叼") },
  };
  assert.equal(rulesUnderTest(reworded).bindings.length, 0, "no rule carries the anchor any more");
});

test("a finished step is a report and the clause that stated it is the one named", () => {
  assert.deepEqual(progressReportClauses("掰下来了。这边草和石头我接着往西捋。"), ["掰下来了"]);
  assert.deepEqual(progressReportClauses("树桩一个个挖掉，地上散的木头也捡了。"), [
    "树桩一个个挖掉",
    "地上散的木头也捡了",
  ]);
  // One bubble, one report entry per clause: the population counted is clauses, so a bubble that lists three finished
  // steps is three reports, not one.
  assert.equal(progressReportClauses("草清完了，石头捡了，木头也收完了。").length, 3);
});

test("the test is narrow on purpose: a plan, a remaining count and a condition are not reports", () => {
  // THE FALSIFIER FOR NARROWNESS. Each of these is a bubble the contract forbids and this test does not catch, and the
  // shape of each is named here so the gap is a decision rather than an accident.
  assert.deepEqual(
    progressReportClauses("门口那三棵花椰菜该掰了，我出门了。"),
    [],
    "a forward marker keeps a plan out",
  );
  assert.deepEqual(
    progressReportClauses("还落了一棵没掰，我这就过去。"),
    [],
    "a negated verb keeps a remaining count out",
  );
  assert.deepEqual(progressReportClauses("还剩一棵花椰菜卡在那块地上，我绕到它边上再掰。"), []);
  assert.deepEqual(
    progressReportClauses("西边这一片清完，下午我再看北头。"),
    [],
    "a consequent clause keeps a condition out",
  );
  // And the deliberate omission, as a decision: 总算 … 了 would catch bubble#5 and would also fire on a greeting.
  assert.deepEqual(progressReportClauses("总算回来了，饭在锅里。"), [], "a greeting is not a progress report");
});

test("round73's seven bubbles: two report a finished step, five do not, and which is which is pinned", () => {
  const result = ROUND73;
  const bubbles = deliveredBubbles(result);
  assert.equal(bubbles.length, deliveredBubbles(result).length, "the reading sees every bubble the bundle delivered");
  const { bindings } = rulesUnderTest(CARD);
  const reading = readProgressReports({ bindings, bubbles });
  const flagged = [...new Set(reading.reports.map((report) => report.bubble))];
  assert.deepEqual(flagged, [3, 6], `flagged bubbles: ${flagged.join(",")} of ${bubbles.length} delivered`);
  assert.equal(reading.reports.length, 3, "bubble#6 states two finished steps, so it is two report clauses");
  // The ones it misses, named with the reason each is missed - a test that caught all seven on the run it was written
  // against would not have been shown to be narrow at all.
  const missed = bubbles.filter((bubble) => !flagged.includes(bubble.index)).map((bubble) => bubble.index);
  assert.deepEqual(missed, [0, 1, 2, 4, 5]);
  // The rule the reading names is the card's, in the card's own words.
  assert.deepEqual([...new Set(reading.reports.map((report) => report.rule))], [""]);
  const [check] = reading.checks;
  assert.equal(check.status, "failed");
  assert.match(check.id, /^a_turn_reports_progress_it_was_told_not_to:$/u);
  assert.match(check.detail, /rules 8 · bubbles examined 7 · reports 3/u);
  assert.match(check.detail, /bubble#3 「掰下来了」/u);
  assert.match(check.detail, /in 「掰下来了。这边草和石头我接着往西捋。」/u, "the failure quotes the bubble it read");
});

test("the metronome clause fails a 7-second gap by name, passes a turn-per-bubble cadence, and never passes unmeasured", () => {
  const fast = readMetronome({
    gaps: [ROUND73.presentation.speechFrequency.shortestGapMs],
    bubbles: 7,
  });
  assert.equal(fast.status, "failed");
  assert.equal(fast.id, `speech_is_not_a_metronome:${String(fast.gapMs)}`);
  assert.equal(fast.floorMs, SHORTEST_BUBBLE_GAP_MS);
  assert.match(fast.detail, /shortest gap 7133 ms between two of 7 bubbles/u);
  const slow = readMetronome({ gaps: [SHORTEST_BUBBLE_GAP_MS, 31_000], bubbles: 7 });
  assert.equal(slow.status, "passed", "a gap exactly at the floor is not under it");
  const unmeasured = readMetronome({ gaps: [], bubbles: 7 });
  assert.equal(unmeasured.status, "unmeasured");
  assert.match(unmeasured.detail, /an absent reading is not a passing one/u);
});

// The reading that started this: `round84`'s published `shortestGapMs: 2850` was read as one tight pair, and the bundle's
// own pieces carry ELEVEN of its sixty-one gaps under the floor. The minimum is not the population, and a verdict about a
// cadence that prints only its extreme either gets dismissed as a fluke or buys a raised floor.
test("a cadence is a population: the reading prints how many of the gaps are under the floor", () => {
  const gaps = [9_103, 4_496, 7_836, 3_916, 33_000, 15_000];
  const reading = readMetronome({ gaps, bubbles: 7 });
  assert.equal(reading.gapMs, 3_916);
  assert.equal(reading.gapsUnderFloor, 4);
  assert.equal(reading.gapsMeasured, gaps.length);
  assert.match(reading.detail, /shortest gap 3916 ms between two of 7 bubbles/u);
  assert.match(reading.detail, /4 of 6 gaps under the floor/u);
  const quiet = readMetronome({ gaps: [20_000, 30_000], bubbles: 3 });
  assert.match(quiet.detail, /0 of 2 gaps under the floor - no two bubbles arrived closer than the floor/u);
  assert.equal(quiet.status, "passed");
});

// RED ON REAL HISTORY. `round84`'s 2 850 ms was read as one tight pair and dismissed; its own pieces carry ELEVEN of
// sixty-one gaps under the floor, and `round82` eleven of forty-seven - the same rate, so the cadence is the run's and
// not the minimum's. Skipped when the bundle is not on this machine, like the other artifact comparisons here.
test("round84 is not one tight pair: its own pieces put 11 of 61 gaps under the floor", () => {
  const bundles = [
    [".live-runs/game-ladder/2026-11-20T13-52-51-386Z-multiday_routine", 11, 61],
    [".live-runs/game-ladder/2026-11-20T09-09-58-562Z-multiday_routine", 11, 47],
  ];
  for (const [relative, under, measured] of bundles) {
    const path = resolve(REPOSITORY_ROOT, relative, "result.json");
    if (!existsSync(path)) continue;
    const result = JSON.parse(readFileSync(path, "utf8"));
    const bubbles = deliveredBubbles(result);
    const read = bubbleGaps(result, bubbles);
    const metronome = readMetronome({
      gaps: read.gaps,
      bubbles: bubbles.length,
      published: read.publishedShortestGapMs,
    });
    assert.equal(metronome.gapsUnderFloor, under, `${relative}: gaps under the floor`);
    assert.equal(metronome.gapsMeasured, measured, `${relative}: gaps measured`);
    assert.equal(metronome.status, "failed");
  }
});

test("the gaps are measured from the pieces' own moments and a disagreement with the run's reading is printed", () => {
  const placed = deliveredBubbles(ROUND73);
  const read = bubbleGaps(ROUND73, placed);
  assert.equal(read.placed, 7);
  assert.equal(read.gaps.length, 6);
  assert.equal(read.publishedShortestGapMs, 7_133);
  assert.equal(Math.min(...read.gaps), 7_133, "the pieces reproduce the run's own published shortest gap");
  const disagreeing = readMetronome({ gaps: read.gaps, bubbles: 7, published: 9_999 });
  assert.match(disagreeing.detail, /the run published 9999 ms/u);
});

test("a when-clause is a plan, not a receipt: V完/了就… is out of the progress-report population", () => {
  // Both are `round84`'s own bubbles, verbatim, and both were counted as progress reports before this rule.
  assert.deepEqual(progressReportClauses("这一小片扫完我就去捡地上那些零碎，捡完再看看有啥别的可干。"), []);
  assert.deepEqual(progressReportClauses("天擦黑了，我把地上这点零碎捡完就回屋。"), []);
  assert.deepEqual(progressReportClauses("木料进包了，树桩也清干净，剩最后一颗零碎捡了我就换活儿。"), []);
  // And a receipt that happens to mention 就 elsewhere in the clause is still a receipt.
  assert.deepEqual(progressReportClauses("门口那两块石头我顺手敲了。"), ["门口那两块石头我顺手敲了"]);
  // The shape this rule does NOT read, stated so the gap is a decision: 完 in a subordinate clause whose forward marker
  // sits in the next clause.
  assert.deepEqual(progressReportClauses("西头这片清完，我把地上的木料石头零碎挨个捡一圈再收手。"), ["西头这片清完"]);
});

test("every speech gate names what it counted, and threshold-stated is all of them", () => {
  const counted = countedGateChecks();
  assert.ok(counted.gates > 0, "a population of zero agrees with itself");
  assert.equal(counted.checks.length, counted.gates);
  assert.equal(counted.thresholdStated, counted.gates, `reading: ${counted.reading}`);
  assert.match(
    counted.reading,
    /gates \d+ · count-sentences \d+ · count-chars \d+ · count-bubbles \d+ · threshold-stated \d+/u,
  );
  for (const check of counted.checks) assert.equal(check.status, "passed", `${check.id}: ${String(check.detail)}`);
  // The population is derived: both modules' gates are in it, by name.
  assert.ok(counted.checks.some((check) => check.id.endsWith(":turn-initiative-split")));
  assert.ok(counted.checks.some((check) => check.id.endsWith(`:${METRONOME_RULE.id}`)));
  assert.equal(speechRules().length, TEXT_TESTS.length + 1);
});

test("a gate that stops stating its bound fails by name instead of passing over an untraceable verdict", () => {
  const falsified = countedGateChecks({
    dialogueGates: [{ id: "a_gate_with_no_bound", measure: { unit: "chars" } }],
    rules: [],
  });
  assert.equal(falsified.thresholdStated, 0);
  assert.equal(falsified.checks[0].id, "a_speech_gate_names_what_it_counted:a_gate_with_no_bound");
  assert.equal(falsified.checks[0].status, "failed");
  // A unit this repository has no word for is unmeasured, not passed: the count cannot be read by anything downstream.
  const alien = countedGateChecks({
    dialogueGates: [{ id: "counts_vibes", measure: { unit: "vibes", threshold: 3 } }],
    rules: [],
  });
  assert.equal(alien.checks[0].status, "unmeasured");
});

test("the gate cannot pass without being able to fail: every rule in --rules mode is exercised", () => {
  const reading = rulesChecks({ root: REPOSITORY_ROOT });
  assert.ok(reading.examined > 0, "a report over zero cases agrees with itself");
  assert.equal(reading.checks.length, reading.examined);
  for (const check of reading.checks)
    assert.equal(check.status, "passed", `${check.id} did not pass on the shipped tree: ${String(check.detail)}`);
  assert.ok(reading.boundRules > 0, "the shipped card binds a stated test to at least one rule");
});

test("a real run dir: a clean bundle passes, round73's bundle fails, and a bundle with no bubble blocks", () => {
  withTempDir((root) => {
    const clean = {
      presentation: {
        pieces: [
          { index: 0, atMs: 0, text: "今天风不大，适合把手头这点活干完。" },
          { index: 1, atMs: 60_000, text: "你回来啦，锅里热着汤。" },
        ],
      },
    };
    writeFileSync(join(root, "result.json"), JSON.stringify(clean), "utf8");
    const passing = runDirChecks(root, { root: REPOSITORY_ROOT });
    assert.equal(passing.checks.filter((check) => check.status === "failed").length, 0);
    assert.equal(passing.gapMs, 60_000);
    assert.equal(passing.bubbles, 2);

    writeFileSync(join(root, "result.json"), JSON.stringify(ROUND73), "utf8");
    const red = runDirChecks(root, { root: REPOSITORY_ROOT });
    assert.ok(red.checks.some((check) => check.status === "failed" && check.id.startsWith("a_turn_reports_progress")));

    writeFileSync(join(root, "result.json"), JSON.stringify({ presentation: { pieces: [] } }), "utf8");
    assert.equal(runDirChecks(root, { root: REPOSITORY_ROOT }).blocked, "run_presented_no_bubble");

    rmSync(join(root, "result.json"));
    assert.equal(runDirChecks(root, { root: REPOSITORY_ROOT }).blocked, "result_json_unreadable");
  });
});

// red-proof: inject  round73's own seven bubbles against the card's `不当对讲机，不报进度` rule -> the check
//   `a_turn_reports_progress` fails quoting the bubble it read (`in 「掰下来了。这边草和石头我接着往西捋。」`); two
//   bubbles closer than SHORTEST_BUBBLE_GAP_MS -> `speech_is_not_a_metronome:<gapMs>`; and a run directory whose
//   bundle presented no bubble -> blocked `run_presented_no_bubble` (tools/check-live-run-speech.test.mjs)

test("a paired run is graded by the cadence its own report publishes", () => {
  const root = mkdtempSync(join(tmpdir(), "speech-paired-"));
  mkdirSync(join(root, "trace"), { recursive: true });
  const write = (cadence) =>
    writeFileSync(
      join(root, "trace", "paired-report.json"),
      JSON.stringify({ readings: { presentationDelivery: { examined: 13, cadence } } }),
    );

  // paired-verify-66's own numbers: 13 bubbles, shortest gap 6,681 ms, under the card's 10,000 ms floor.
  write({ state: "measured", bubbles: 13, shortestGapMs: 6_681, medianGapMs: 73_000, gaps: 12 });
  const red = runDirChecks(root);
  assert.equal(red.checks.find((entry) => entry.id.startsWith("speech_is_not_a_metronome:")).status, "failed");

  // The single lane's own cadence on the same rule: 47,360 ms is not a metronome.
  write({ state: "measured", bubbles: 14, shortestGapMs: 47_360, medianGapMs: 123_000, gaps: 13 });
  const green = runDirChecks(root);
  assert.equal(green.checks.find((entry) => entry.id.startsWith("speech_is_not_a_metronome:")).status, "passed");

  // A report written before the reading existed is BLOCKED by name, never passed by absence.
  write({ state: "not_measured", reason: "fewer_than_two_absolute_moments", bubbles: 1 });
  assert.equal(runDirChecks(root).blocked, "paired_report_carries_no_measured_cadence");
});

test("a rule nobody could judge is not a green gate", () => {
  // Measured 2026-12-01 (reviewer on 8300dcdbb): a paired artifact that publishes no bubble text leaves the text rules
  // `unmeasured` by name, and the gate's own status still read `passed`, so a CI consumer reading status alone read
  // "never judged" as green. The status now names the third answer, and the exit code distinguishes it from both others.
  const dir = mkdtempSync(join(tmpdir(), "speech-unmeasured-"));
  mkdirSync(join(dir, "trace"), { recursive: true });
  writeFileSync(
    join(dir, "trace", "paired-report.json"),
    JSON.stringify({
      readings: {
        presentationDelivery: { cadence: { state: "measured", bubbles: 4, shortestGapMs: 30_000, gaps: [30_000] } },
      },
      multiplayer: {},
    }),
  );
  const run = spawnSync(process.execPath, [join("gates", "data", "check-live-run-speech.mjs"), "--run-dir", dir], {
    encoding: "utf8",
  });
  const printed = JSON.parse(run.stdout.trim().split(/\r?\n/u).pop());
  assert.equal(printed.status, "unmeasured", "a rule this artifact cannot answer is neither passed nor failed");
  assert.ok((printed.unmeasured ?? []).length > 0, "and the unanswered rules are named");
  assert.equal(run.status, 3, "the third answer has its own exit code");
  rmSync(dir, { recursive: true, force: true });
});

test("a paired artifact's single gap is not a population", async () => {
  // Measured 2026-12-01 (reviewer on 8300dcdbb): the paired branch handed readMetronome a one-element gaps array holding the
  // shortest gap, so the detail read "1 of 1 gaps under the floor" about a run with nineteen gaps.
  const { readMetronome } = await import("./check-live-run-speech.mjs");
  const paired = readMetronome({ gaps: [5_048], bubbles: 20, published: 5_048, gapsArePopulation: false });
  assert.equal(paired.status, "failed", "the shortest gap still decides the verdict");
  assert.match(paired.detail, /only its shortest gap/u, "the population is named as unknown, not invented");
  assert.equal(paired.gapsUnderFloor, 1);
  assert.equal(paired.gapsMeasured, 1);

  const bundle = readMetronome({ gaps: [5_048, 9_000], bubbles: 20, published: 5_048 });
  assert.match(bundle.detail, /2 of 2 gaps under the floor/u, "a bundle that measured every gap still prints them");
});

test("the gate names a cadence that speaks about a different population", () => {
  // Two denominators, one fact each: cadence.bubbles counts every piece with an absolute moment, presentationDelivery.examined
  // counts the committed pieces. A report whose two numbers disagree cannot be graded as if they were the same population.
  const dir = mkdtempSync(join(tmpdir(), "speech-denominators-"));
  mkdirSync(join(dir, "trace"), { recursive: true });
  writeFileSync(
    join(dir, "trace", "paired-report.json"),
    JSON.stringify({
      readings: {
        presentationDelivery: {
          examined: 17,
          cadence: { state: "measured", bubbles: 20, shortestGapMs: 30_000, gaps: [30_000] },
        },
      },
      multiplayer: {},
    }),
  );
  const run = spawnSync(process.execPath, [join("gates", "data", "check-live-run-speech.mjs"), "--run-dir", dir], {
    encoding: "utf8",
  });
  const printed = JSON.parse(run.stdout.trim().split(/\r?\n/u).pop());
  const named = printed.checks.find((entry) => entry.id === "paired_cadence_population_disagrees");
  assert.ok(named, "the disagreement is a named check, not a silent pass");
  assert.match(named.detail, /20 bubbles while the delivery examined 17/u);
  assert.equal(printed.status, "unmeasured", "and it keeps the gate from claiming green");
  rmSync(dir, { recursive: true, force: true });
});
