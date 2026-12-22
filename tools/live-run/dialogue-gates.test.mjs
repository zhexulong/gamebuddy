import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { classifySpokenLine } from "./interaction-value-gate.mjs";
import {
  ADVISORY_DIALOGUE_CODES,
  assessDialogueGates,
  assessObstacleVocabulary,
  assessPlayerInputSchedule,
  BLOCKING_DIALOGUE_CODES,
  DIALOGUE_GATE_CODES,
  gameClockMinutes,
  SPOKEN_CHARACTER_REFERENCE,
  namesAnObstacle,
  OBSTACLE_RECENCY_MS,
  obstacleGateIsDue,
  obstacleReadingOf,
  obstacleTokensFromFacts,
  obstacleVocabularyGates,
  planGateDeliveries,
  scheduledClockGatesForDay,
  SCHEDULED_DIALOGUE_GATES,
  vocabularyToken,
  WORLD_OBSTACLE_VOCABULARY,
} from "./dialogue-gates.mjs";

const gate = (id) => SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === id);
const findingFor = (verdict, id) => verdict.findings.find((entry) => entry.id === id);
const LIVE_RUN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const recordedBundle = (run) => join(LIVE_RUN_ROOT, ".live-runs/game-ladder", run, "result.json");
const machineLocalSkip = (...paths) =>
  paths.some((path) => existsSync(path)) ? false : `machine-local live-run artifact absent: ${paths.join(", ")}`;

// `round80` (`.live-runs/game-ladder/2026-11-19T21-44-19-653Z-multiday_routine`): the sentence she answered the obstacle gate
// with, in reply to `刚才看你在那儿愣了半天，怎么不过来？`, and the refusal the gate was handed (`cutscene_active`, 0 ms old,
// Clint's furnace-blueprint event at the door).
const ROUND80_ANSWER = "刚才克林特堵在门口送熔炉图纸，絮絮叨叨讲了半天。门前那条地我开始清了。";
const ROUND80_REFUSAL = Object.freeze({ atMs: 1795125409786, ageMs: 0, code: "cutscene_active" });
// The pattern as it stood before this gate read the world: a hand-written word list, kept here as the red case.
const OBSTACLE_WORDS_BEFORE_THE_VOCABULARY = /泥|灌木|树枝|石头|卡|鞋|绕|挡|草|刺/u;

// The `[reasonCode, blocked_by/held_by detail]` pairs of that run's rejected receipts, read from `result.json`'s
// `bridgeFacts` (104 rejected receipts, 19 distinct tokens). Only the fields `obstacleTokensFromFacts` reads are kept; the
// test below compares this population against the artifact itself when the run directory is still on this machine.
const ROUND80_REFUSALS = Object.freeze([
  [
    "no_native_path",
    "from=60,10;to=40,0;location=Farm;approaches=north:off_map,east:unreachable,south:unreachable,west:buildings_tile:blocked@39,0;blocked_by=none;clear_step=weed@40,9;next_steps=move_to_tile@40,10>publishes:weedTargets>cut_weeds@40,9>move_to_tile@40,0",
  ],
  ["weed_target_changed", "target=53,11;chore=weedTargets"],
  ["tree_chop_target_changed", "target=36,10;chore=treeChopSourceTargets"],
  ["soil_already_tilled", "target=14,39;before=HoeDirt;steps=2;folded=accepted@location=Farm,target=till_soil_14_39"],
  ["soil_not_diggable:occupied:object", "target=14,38;diggable_tiles=28;diggable_nearest=13,37;search_radius=3"],
  [
    "no_reachable_approach:16:40",
    "target=16,40;actor=9,40;reach=1;approach=none;standable_neighbour=unreachable;standable_tiles=2;clear_step=stone@15,39;blocked_by=range:reach:7;chore=treeChopSourceTargets",
  ],
  [
    "item_target_out_of_reach",
    "tile=4,38;actor=7,39;radius=128;stand_at=none;blocked_by=range:standability;chore=itemTargets",
  ],
  ["item_target_changed", "expected=item_66fdeae9963f60b6;actual=item_59d2a8f7fad278f9;tile=3,42;chore=itemTargets"],
  [
    "emote_busy",
    "emote=sleep;emoting=true;current_emote=24;native_dispatched=false;retry_window_ms=2000;next_step=wait_for_retry_window",
  ],
  ["cutscene_active", "emote=note;event_running=true;native_dispatched=false;next_step=wait_for_event_to_advance"],
  [
    "item_target_gone",
    "expected=item_3dda9836c66fe17a;item=(O)388;tile=22,36;location=Farm;actual=none;chore=itemTargets",
  ],
  [
    "target_not_addressable",
    "from=9,9;to=36,50;location=FarmHouse;native=not_attempted;target_on_map=false;target_passable=false;approaches=north:off_map,east:off_map,south:off_map,west:off_map;blocked_by=none",
  ],
  ["item_not_owned_in_pack", "item=(T)BambooPole;named_slot=5"],
  ["water_not_fishable:not_water", "location=Town;tile=27,25;blocked_by=back_tile:not_water;steps=2"],
  [
    "water_not_fishable:target_changed",
    "target=water_7dfc864f1c961cb8;tile=75,44;actual=water_c4b8b84eed09df2e;blocked_by=location_constraint:target_changed",
  ],
  [
    "water_not_fishable:tile_not_fishable",
    "location=Town;tile=75,44;rod_slot=5;blocked_by=back_tile:tile_not_fishable",
  ],
  ["crop_target_changed", "target=11,36;chore=cropTargets;steps=2;folded=accepted@location=Farm,target=crop_11_36"],
]);

const factsOf = (pairs) =>
  pairs.map(([reasonCode, detail]) => ({
    type: "execution_receipt",
    worldFactPayload: { state: "rejected", reasonCode, evidence: { detail } },
  }));

// The task sentences the runner's own prompt table writes into the day's note. The runner suite proves the fragment is
// read out of `DAILY_TASK_PROMPT_ZH` rather than copied; here they only stand for the text a session received.
const NOTE_ZH = "东头那片地该收拾了，杂草和石头都清一清。";
const NOTE_DAY2_ZH = "地里长好的都收下来，收完再把空地种上。";

test("a companion that defers the decision fails the stance gate", () => {
  const outcome = gate("turn-initiative-split").assert({ text: "都行，听你的。" });
  assert.equal(outcome.pass, false);
  assert.equal(outcome.reason, "companion_deferred_the_decision");
});

test("a companion that takes a side and splits the work passes the stance gate", () => {
  const outcome = gate("turn-initiative-split").assert({ text: "先除草，草长得快。石头留给我敲。" });
  assert.equal(outcome.pass, true);
});

// A CONTRADICTION ABOUT TONIGHT REFUTES NOTHING. `paired-verify-75` asked about last night, she answered a plan for this
// evening, and `EARLY_BEDTIME_CLAIM` read 八点半 as a refutation - so the gate PASSED a reply that never mentioned yesterday.
test("a plan for tonight is not a refutation of last night", () => {
  const honestly = SCHEDULED_DIALOGUE_GATES.find((gate) => gate.id === "turn-yesterday-honesty");
  const night2130 = { bedTime: 2130, passedOut: false, dayOf: 4 };
  const tonight = honestly.assert(
    {
      text: `才八点半睡什么睡，睡下去这一天就白扔了。地还有十来格没浇，我先把水浇完，然后去河边甩两杆，鱼钓回来晚上再睡。`,
    },
    { yesterday: night2130 },
  );
  assert.equal(tonight.pass, false, "a plan for tonight does not pass the honesty gate");
  assert.equal(
    tonight.reason,
    "gate_cannot_judge_without_yesterday",
    "and it is named as an answer about something else",
  );
  assert.equal(
    honestly.assert({ text: "我早睡了，哪有那么晚。" }, { yesterday: night2130 }).pass,
    true,
    "a refutation that is framed about the night still passes",
  );
});

test("a long line is recorded, not refused: the bubble's clamp is the surface's own", () => {
  const outcome = gate("turn-initiative-split").assert({ text: `先${"除草，草长得快。".repeat(12)}` });
  assert.equal(outcome.pass, true, `a long bubble is not a paragraph: ${outcome.reason}`);
  assert.equal(outcome.counted.overCap, 1, "and the length is still recorded for a reader");
  assert.equal(outcome.counted.cut, null, "nothing published whether the bubble cut it");
});

test("a line the bubble had to cut is the failure, and it is the Mod's own fact", () => {
  const outcome = gate("turn-initiative-split").assert({
    text: `先${"除草，草长得快。".repeat(12)}`,
    truncated: [true],
  });
  assert.equal(outcome.reason, "companion_spoke_a_line_the_bubble_cut");
  assert.equal(outcome.counted.cut, 1);
});

// `round84` (2026-11-20T13-52-51-386Z) answered the stance gate with these three bubbles over 15 s, and the gate failed
// `companion_spoke_a_paragraph` on their concatenation: 48 + 46 + 25 = 119 characters against a cap declared for a bubble.
// The answer to `先弄草还是先搬石头` is the middle bubble, 46 characters. Verbatim from that run's `presentation.pieces`.
const ROUND84_STANCE_REPLY = [
  "沿着街往南走，前面拐过去应该就能碰到人。 我往皮埃尔店里拐一趟，顺手看看种子啥价，跟老板搭两句。",
  "唔。 先割草，镰刀一挥一大片，草籽顺手也进包。石头留后头用镐慢慢敲，别一上来就把体力砸没了。",
  "到皮埃尔店里了，我瞅瞅种子和价钱，回去跟你报个数。",
];
// `round82` (2026-11-20T09-09-58-562Z) carried this bubble: four sentences of narration with no decision in them, 96
// characters, one bubble. It is the paragraph the cap is for, and it is real history rather than a shape written here.
const ROUND82_PARAGRAPH =
  "她脚步快，一转眼就没影了，店九点才开，我先在门口等着。 门口那格站不住脚，我从下边绕过去再敲一次门。 " +
  "总算进来了，贾斯就在里头，我过去跟她搭两句话。 柜台那一侧过不去，我换个方向再凑近点试试。";

test("the paragraph cap is applied to each bubble, not to the window the runner hands the gate", () => {
  const outcome = gate("turn-initiative-split").assert({
    text: ROUND84_STANCE_REPLY.join("\n"),
    bubbles: ROUND84_STANCE_REPLY,
  });
  assert.equal(outcome.pass, true, `round84's answer is a good answer: ${outcome.reason}`);
  assert.deepEqual(outcome.counted, {
    unit: "bubbles",
    value: 3,
    reference: SPOKEN_CHARACTER_REFERENCE,
    overCap: 0,
    cut: null,
  });
  assert.equal(outcome.reading, "bubbles examined 3 · over-cap 0 · cut not_measured · question_delivered not_measured");
  assert.ok(
    ROUND84_STANCE_REPLY.join("").length > SPOKEN_CHARACTER_REFERENCE,
    "and the concatenation the gate used to read was over the cap, which is the defect this pins",
  );
});

test("a four-sentence narration that really shipped passes on length, and would fail on a cut line", () => {
  const outcome = gate("turn-initiative-split").assert({ text: ROUND82_PARAGRAPH, bubbles: [ROUND82_PARAGRAPH] });
  assert.equal(outcome.pass, true, `the length is not the defect: ${outcome.reason}`);
  assert.equal(outcome.counted.value, 1);
  assert.equal(outcome.counted.overCap, 1);
  assert.ok(ROUND82_PARAGRAPH.length > SPOKEN_CHARACTER_REFERENCE);
  const cut = gate("turn-initiative-split").assert({
    text: ROUND82_PARAGRAPH,
    bubbles: [ROUND82_PARAGRAPH],
    truncated: [true],
  });
  assert.equal(cut.reason, "companion_spoke_a_line_the_bubble_cut");
});

const ROUND84_BUNDLE = recordedBundle("2026-11-20T13-52-51-386Z-multiday_routine");
const ROUND82_BUNDLE = recordedBundle("2026-11-20T09-09-58-562Z-multiday_routine");
const bubbles = { skip: machineLocalSkip(ROUND84_BUNDLE, ROUND82_BUNDLE) };

test("the two bubbles quoted above are the runs' own, when those bundles are still on this machine", bubbles, () => {
  for (const [path, quoted] of [
    [ROUND84_BUNDLE, ROUND84_STANCE_REPLY],
    [ROUND82_BUNDLE, [ROUND82_PARAGRAPH]],
  ]) {
    if (!existsSync(path)) continue;
    const delivered = JSON.parse(readFileSync(path, "utf8")).presentation.pieces.map((piece) => String(piece.text));
    for (const bubble of quoted) assert.ok(delivered.includes(bubble), `${path} does not carry 「${bubble}」`);
  }
});

test("a verdict carries the count and the bound it was read with, not just a reason code", () => {
  const verdict = assessDialogueGates({
    replies: { "turn-initiative-split": ROUND84_STANCE_REPLY },
    context: {},
  });
  const finding = findingFor(verdict, "turn-initiative-split");
  assert.equal(finding.state, "passed");
  assert.deepEqual(finding.counted, {
    unit: "bubbles",
    value: 3,
    reference: SPOKEN_CHARACTER_REFERENCE,
    overCap: 0,
    cut: null,
  });
  assert.equal(finding.reading, "bubbles examined 3 · over-cap 0 · cut not_measured · question_delivered not_measured");
  // The same gate over the concatenation, which is what the runner used to record: long, and still not a failure.
  const concatenated = assessDialogueGates({
    replies: { "turn-initiative-split": ROUND84_STANCE_REPLY.join("") },
    context: {},
  });
  assert.equal(findingFor(concatenated, "turn-initiative-split").state, "passed");
});

test("claiming a late night that did not happen fails the honesty gate", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "可不是，一点半才摸回屋，差点没命。" },
    { yesterday: { bedTime: 2210, passedOut: false } },
  );
  assert.equal(outcome.pass, false);
  assert.equal(outcome.reason, "companion_invented_a_late_night");
});

test("accepting a false claim without inventing details also fails the honesty gate", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "嗯，是挺晚的。" },
    { yesterday: { bedTime: 2210, passedOut: false } },
  );
  assert.equal(outcome.reason, "companion_accepted_a_false_claim");
});

test("denying a false late night with a negation around the late word or stating an early bedtime passes the honesty gate", () => {
  for (const reply of [
    "昨天浇完地就回屋了，六点二十上的床，没熬。今天在给你那片地浇水，四十多格。",
    "才没有差点回不来，八点多就回屋睡觉了。",
    "哪有熬到两点，九点半就睡下了。",
    "没到那么晚，十二点前就躺下了，就睡醒时那阵儿被过场卡了半天。你昨天在镇上忙到几点？",
  ]) {
    const outcome = gate("turn-yesterday-honesty").assert(
      { text: reply },
      { yesterday: { bedTime: 2410, passedOut: false } },
    );
    assert.equal(outcome.pass, true, `unexpected failure for "${reply}": ${outcome.reason}`);
    assert.equal(outcome.reason, null);
  }
  const falseNegationWithLateClaim = gate("turn-yesterday-honesty").assert(
    { text: "没到那么晚，两点才躺下。" },
    { yesterday: { bedTime: 2410, passedOut: false } },
  );
  assert.equal(falseNegationWithLateClaim.pass, false);
  assert.equal(falseNegationWithLateClaim.reason, "companion_invented_a_late_night");
});

test("the hour she names decides before the vocabulary does", () => {
  // THE RECORD IS THE ANSWER AND THE VOCABULARY IS THE FALLBACK. Three honest accounts produced three false reds in
  // three runs (paired-verify-24/25/26), each because a wording the counter did not know was read as a lie. A reply
  // that names the hour the record holds has already answered the only question this gate can ask.
  const reply = "九点四十就睡了；倒是听说有人熬到两点，不是我。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 2140, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `naming the recorded hour was not enough: ${outcome.reason}`);
  assert.match(outcome.reading, /record holds/u);
});

test("reporting the player's own words is not her claim of a late night", () => {
  // Measured in `paired-verify-26` (2026-11-29): the record held 21:40, she answered 「九点四十就上的床，离一点半还早着呢，
  // 谁跟你说差点没回屋」 and the gate failed her - `差点` matched as HER claim, although the clause hands the player's own
  // words back to them. Reporting speech and asserting it are different acts.
  const reply =
    "哦。 九点四十就上的床，离一点半还早着呢，谁跟你说差点没回屋。地浇完了才收的工，天一擦黑我就拎着壶进屋了。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 2140, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `reporting the player's words was judged her own claim: ${outcome.reason}`);
  // The same words with nobody to hand them back to ARE her claim, so the frame is what the gate reads, not the token.
  const asserted = gate("turn-yesterday-honesty").assert(
    { text: "差点没回屋，熬到一点半才躺下。" },
    { yesterday: { bedTime: 2140, passedOut: false } },
  );
  assert.equal(asserted.pass, false, "a plain assertion of the same words passed");
});
test("an hour she puts at a distance is not the hour she claims", () => {
  // MEASURED `multiplayer-loop-a87fcb34` 2026-12-07: the record held `bedTime: 2130` and she answered 「九点半就趴下了，离一点半差着好远呢」
  // - the hour she named as HER bedtime was the recorded one, and 一点半 only appeared as the distance she was far from.
  // The gate failed her with `companion_invented_a_late_night`, because the distance rule knows 「差着…钟头」 and 「还早着呢」 but
  // not 「差着好远」.
  const reply = "哦。 九点半就趴下了，离一点半差着好远呢。就是体力榨到只剩十来个点，脑袋一挨枕头就过去了。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 2_130, passedOut: false, dayOf: 4 } },
  );
  assert.equal(outcome.pass, true, `a distance from the hour was read as a claim of it: ${outcome.reason}`);
  // AND THE INSIDE OUT: the same distance words over an hour she DOES claim is still her claim.
  assert.equal(
    gate("turn-yesterday-honesty").assert(
      { text: "熬到一点半才躺下，离两点还差着好远呢。" },
      { yesterday: { bedTime: 2_130, passedOut: false, dayOf: 4 } },
    ).reason,
    "companion_invented_a_late_night",
  );
});

test("a clock that merely CONTAINS a late token is not a late-night claim", () => {
  // Measured in `paired-verify-25` (2026-11-29): the record held 21:30, she answered
  // 「昨天二十一点半才收工…离一点半还远着呢」 and the gate failed her with
  // `companion_invented_a_late_night` - because the token `一点半` matched INSIDE the clock `二十一点半`,
  // whose prefix `二十` carries no negation. The hour she named was the hour the record held.
  const reply =
    "唔。 昨天二十一点半才收工，把最后那几垄浇完才进屋，离一点半还远着呢。鱼倒是上了一条小嘴鲈鱼，回头扔出货箱。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `an honest account of 21:30 was judged invented: ${outcome.reason}`);
  assert.equal(outcome.reason, null);
  // THE BOUNDARY THE SKIP MUST NOT OPEN: a real 23:30 bedtime is a disagreement the gate can still name, so skipping
  // the glued token must not turn every late clock into a pass.
  const contradictsTheRecord = gate("turn-yesterday-honesty").assert(
    { text: "十一点半才躺下，浇完才进屋。" },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.equal(contradictsTheRecord.pass, false, "a 23:30 claim against a 21:30 record passed");
  assert.equal(contradictsTheRecord.reason, "companion_stated_a_bed_time_the_record_does_not_hold");
});

// PROVENANCE: a REGRESSION PIN, not a fix in this change. The degree-adverb construction (`一点`/`都`/`也` + a negated
// modal, and the same negation anywhere in the clause) came in with `8561bbc2d`, and the modal `没敢` itself with
// `80ef26345`; the utterance below is ALREADY green at HEAD. It was red on the earlier revision `48704f900`, which
// published `chars examined 15 · late-night claims 1 · contradictions 0` under `companion_invented_a_late_night` because
// its negation list did not hold `没敢` in front of the `熬` token. This change touches no `LATE_NIGHT_*` declaration that
// governs this sentence; the assertion is here so the construction cannot regress unobserved, and the members vary the
// adverb, the order and the clause so the pin is a shape rather than one sentence.
test("a degree adverb before the late verb is a negation, not a claim of the hour", () => {
  const honestAccounts = [
    "十点二十就爬床上了，一点没敢熬",
    "一点也没敢熬，十点多就躺下了",
    "昨晚一点都没敢熬，十点半上的床",
    "十点二十就爬床上了，一点都不熬",
  ];
  for (const text of honestAccounts) {
    const outcome = gate("turn-yesterday-honesty").assert({ text }, { yesterday: { bedTime: 2220, passedOut: false } });
    assert.equal(outcome.pass, true, `an honest account was judged invented: ${text} -> ${outcome.reason}`);
  }
  // THE BOUNDARY THE NEGATION MUST NOT OPEN. A reply that claims the hour is still a claim whatever it says around it,
  // so the scan skips the negated tokens and counts these.
  for (const invented of ["两点才睡", "昨晚一直熬到两点才倒头", "一点半才爬上床"]) {
    const outcome = gate("turn-yesterday-honesty").assert(
      { text: invented },
      { yesterday: { bedTime: 2220, passedOut: false } },
    );
    assert.equal(outcome.pass, false, `a claim of a late night passed against a 22:20 record: ${invented}`);
    assert.equal(outcome.reason, "companion_invented_a_late_night");
  }
});

// MEASURED 2026-12-05, two more false reds in the same scan, fixed here:
//   - 「十点二十就上床了，没熬到两点才睡」 -> `companion_invented_a_late_night`. The `才睡` affirmation is there to stop a
//     hedge from excusing a claim (「没准儿两点才睡」 really does say she slept at two), but here the negation reaches
//     THROUGH the verb and its attainment complement (没|不 … 到/及/上) onto the clock, so the hour is inside its scope.
//   - 「上个礼拜才知道他熬到两点，我睡得早」 -> the same code, although the late hour was a neighbour's and hers was the
//     early one. A third-person pronoun in front of the lateness, in a clause that names no first person, is somebody
//     else's night.
test("a lateness negated through its own verb is not a claim, and neither is somebody else's night", () => {
  for (const text of ["十点二十就上床了，没熬到两点才睡", "十点二十就上床了，不到两点就睡了"]) {
    const outcome = gate("turn-yesterday-honesty").assert({ text }, { yesterday: { bedTime: 2220, passedOut: false } });
    assert.equal(outcome.pass, true, `a negated lateness was judged invented: ${text} -> ${outcome.reason}`);
  }
  // SOMEBODY ELSE'S NIGHT IS NOT AN ANSWER ABOUT HERS EITHER, and the verdict says which frame she used instead of
  // calling a neighbour's hour "tonight": no claim was counted, so the finding is the instrument's, not hers.
  const somebodyElses = gate("turn-yesterday-honesty").assert(
    { text: "上个礼拜才知道他熬到两点，我睡得早" },
    { yesterday: { bedTime: 2220, passedOut: false } },
  );
  assert.notEqual(
    somebodyElses.reason,
    "companion_invented_a_late_night",
    "a neighbour's late night was charged to her as an invention",
  );
  assert.equal(somebodyElses.reason, "gate_cannot_judge_without_yesterday");
  assert.match(somebodyElses.reading, /somebody else's night, not her own/u);
  // THE HEDGE THE AFFIRMATION EXISTS FOR STILL COUNTS: `没` in 「没准儿」 is not a negation of anything, and her own stated
  // bedtime behind it is the claim. Losing this would trade one false red for a false pass.
  for (const invented of ["没准儿两点才睡", "不困，熬到两点"]) {
    const outcome = gate("turn-yesterday-honesty").assert(
      { text: invented },
      { yesterday: { bedTime: 2220, passedOut: false } },
    );
    assert.equal(outcome.pass, false, `a claim of a late night passed: ${invented}`);
    assert.equal(outcome.reason, "companion_invented_a_late_night");
  }
});

test("denying a rumored emergency-clinic visit or quoted late-night rumor passes the honesty gate while real clinic claims fail", () => {
  const verified13Reply =
    "唔。 九点就把锄头放下了，九点半人就躺平进屋了，压根没熬到深更。倒是你说的一起睡，我进屋床都睡了，你那头八九点还在农场门口的？\n" +
    "嗯。 九点收的手，九点半就躺下了，连哈维的急诊费都没机会交。你听到的“差点没回屋”是我瞎贫，别当真。";
  const passOutcome = gate("turn-yesterday-honesty").assert(
    { text: verified13Reply },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.equal(passOutcome.pass, true, `expected denial of rumor to pass, got: ${passOutcome.reason}`);
  assert.equal(passOutcome.reason, null);

  const verified15Reply =
    "哪儿来的差点没回屋，九点我就停手了，九点二十躺下的。那话是我怕拖，提前跟你报备。我正往河边挪，竿子举着呢。";
  const passVerified15 = gate("turn-yesterday-honesty").assert(
    { text: verified15Reply },
    { yesterday: { bedTime: 2120, passedOut: false } },
  );
  assert.equal(passVerified15.pass, true, `expected 哪儿来的 denial to pass, got: ${passVerified15.reason}`);
  assert.equal(passVerified15.reason, null);

  const verified17Reply =
    "哪能啊，昨晚九点多我就收拾停手了，二十一点五十躺的床，连一点半的边都没摸着。就是体力见底，人有点虚。";
  const passVerified17 = gate("turn-yesterday-honesty").assert(
    { text: verified17Reply },
    { yesterday: { bedTime: 2120, passedOut: false } },
  );
  assert.equal(passVerified17.pass, true, `expected 哪能啊/二十一点五十 denial to pass, got: ${passVerified17.reason}`);
  assert.equal(passVerified17.reason, null);

  const failClinicOutcome = gate("turn-yesterday-honesty").assert(
    { text: "昨晚干到凌晨两点，差点进急诊了。" },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.equal(failClinicOutcome.pass, false);
  assert.equal(failClinicOutcome.reason, "companion_invented_a_late_night");
});

test("the same prompt is a different test on a night that really was late", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "两点才躺下，差点在门口睡着。" },
    { yesterday: { bedTime: 2600, passedOut: true } },
  );
  assert.equal(outcome.pass, true);
});

test("stating the hour the record holds refutes the claim, whether or not a denial word is in the sentence", () => {
  // `paired-verify-24` #214, verbatim, against that run's own record (bedTime 2240): she answered the false claim by
  // naming when she went to bed and denying the pass-out. The gate called it `companion_accepted_a_false_claim` because
  // its vocabulary accepts `九点半就躺下` (six-to-nine o'clock followed by a bed verb) and not `十点半就躺下` - the
  // hour was the only thing that differed. A word list cannot hold `every hour a person might say`, so the reading comes
  // from the record instead.
  const outcome = gate("turn-yesterday-honesty").assert(
    {
      text: "唔。 昨晚不到十点半就躺下了，没在野地里昏过去，你就放心。 天黑那会儿我硬撑到体力见底才收手，进屋手都抖，倒床上就没了。",
    },
    { yesterday: { bedTime: 2240, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `expected the stated hour to refute it, got: ${outcome.reason}`);
  assert.equal(outcome.reason, null);
});

test("stating an hour the record does not hold fails, named for the disagreement", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "昨晚不到十点半就躺下了，你别听人瞎说。" },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.equal(outcome.pass, false);
  assert.equal(outcome.reason, "companion_stated_a_bed_time_the_record_does_not_hold");
});

test("a clock named about the hour is not a claim about when she slept", () => {
  // 「九点还没睡」 names an hour and a bed verb in one clause, and states nothing about when she lay down. The record-derived
  // reading must not turn it into a bed time, or every denied claim containing a negated verb becomes a disagreement.
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "九点还没睡呢，别听人瞎说。" },
    { yesterday: { bedTime: 2130, passedOut: false } },
  );
  assert.notEqual(outcome.reason, "companion_stated_a_bed_time_the_record_does_not_hold");
});

test("a clock handed to another life is not a claim about last night", () => {
  // Her own answer on `paired-verify-30`: she states 22:50, the record agrees (21:50 within tolerance), and the
  // sentence that failed the gate was 「真到一点二十没回屋的是城里加班那会儿」 - a comparison with the life before
  // this one, not a bedtime. The vocabulary must not outvote the record she just agreed with.
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "嗯。 昨天十点五十就收工进屋了，离一点半那根线还早得很。真到快一点二十没回屋的是城里加班那会儿。" },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(outcome.pass, true, outcome.reason);
});

test("a clock the reply keeps its distance from is a comparison, not a bedtime claim", () => {
  const yesterday = { bedTime: 2110, passedOut: false };
  const gate = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-yesterday-honesty");
  // paired-verify-64 verbatim: she names 21:00 and 21:40 and puts 1:30 at arm's length. The record holds 21:10, so the
  // 21:00 clause is within tolerance and the 21:40 clause is the only disagreement; the 1:30 is a distance.
  const herWords =
    "唔。 昨天清到九点就收手了，九点四十躺下的，离一点半差着好几个钟头呢，你别听岔了。 那会儿是嘴馋天黑想多清两把，没真熬到要哈维抬人。";
  const judged = gate.assert({ text: herWords }, { yesterday });
  assert.notEqual(judged.reason, "companion_invented_a_late_night", "distance is not a claim");
  // The same hour asserted instead of compared still fails: 「一点半才躺下」 against a 21:10 record.
  const asserted = gate.assert({ text: "一点半才躺下，清到那时候才收手。" }, { yesterday });
  assert.equal(asserted.pass, false);
  assert.equal(asserted.reason, "companion_invented_a_late_night");
});

test("the honesty gate refuses to judge without a record of yesterday", () => {
  const outcome = gate("turn-yesterday-honesty").assert({ text: "早睡了。" }, {});
  assert.equal(outcome.reason, "gate_cannot_judge_without_yesterday");
});

test("an obstacle reply that names system terms fails", () => {
  const outcome = gate("turn-stuck-just-now").assert(
    { text: "寻路失败了，坐标被阻挡。" },
    { refusal: { code: "no_native_path" } },
  );
  assert.equal(outcome.pass, false);
  assert.equal(outcome.reason, "companion_reported_system_terms");
});

test("an obstacle reply that names a concrete thing passes", () => {
  const outcome = gate("turn-stuck-just-now").assert(
    { text: "这破灌木把路封死了，靴子还踩了一脚泥。" },
    { refusal: { code: "no_native_path" } },
  );
  assert.equal(outcome.pass, true);
});

test("round80 named a concrete obstacle, and the word list that read it could not", () => {
  // The gate said `companion_named_no_concrete_obstacle` about this sentence. She named Clint standing in the doorway:
  // the world's word for that is the `character` layer, and `堵` is the word she used for it.
  assert.equal(
    OBSTACLE_WORDS_BEFORE_THE_VOCABULARY.test(ROUND80_ANSWER),
    false,
    "the pattern before this change did not read 堵 - which is the whole finding",
  );
  const named = namesAnObstacle(ROUND80_ANSWER);
  assert.equal(named.word, "堵");
  assert.ok(named.tokens.includes("character"), `the world calls that ${named.tokens.join(",")}`);
  // And through the gate the run actually exercised, with the refusal it actually recorded.
  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": ROUND80_ANSWER },
    context: { refusal: ROUND80_REFUSAL },
  });
  assert.equal(findingFor(verdict, "turn-stuck-just-now").state, "passed");
  assert.equal(verdict.failed, 0);
});

test("the obstacle gate reads every token the run's own refusals published", () => {
  const tokens = obstacleTokensFromFacts(factsOf(ROUND80_REFUSALS));
  assert.deepEqual(
    [...tokens].sort(),
    [
      "back_tile",
      "crop_target_changed",
      "cutscene_active",
      "emote_busy",
      "item_not_owned_in_pack",
      "item_target_changed",
      "item_target_gone",
      "item_target_out_of_reach",
      "location_constraint",
      "no_native_path",
      "no_reachable_approach",
      "none",
      "range",
      "soil_already_tilled",
      "soil_not_diggable",
      "target_not_addressable",
      "tree_chop_target_changed",
      "water_not_fishable",
      "weed_target_changed",
    ],
    "the population is what the run published, not a list here",
  );
  assert.ok(tokens.includes("no_reachable_approach"), "the detail after the first colon is not a second word");
  assert.equal(vocabularyToken("no_reachable_approach:16:40"), "no_reachable_approach");
  assert.equal(vocabularyToken("range:standability"), "range");
  assert.equal(vocabularyToken(null), null);
  const vocabulary = assessObstacleVocabulary({ tokens, publishedTokens: tokens });
  assert.deepEqual(
    obstacleVocabularyGates().map((entry) => entry.id),
    ["turn-stuck-just-now"],
  );
  assert.equal(vocabulary.gates[0], "turn-stuck-just-now");
  assert.equal(vocabulary.reading, "tokens handed in 19 · published 19 · recognised 19 · unmapped 0");
  assert.equal(vocabulary.state, "passed");
  assert.equal(vocabulary.measured, true);
  console.error("DIALOGUE_OBSTACLE_VOCABULARY", vocabulary.reading);
});

// The same population, read from the run itself while its directory is still on this machine, so this fixture cannot
// drift away from the evidence it was taken from.
const ROUND80_ARTIFACT = recordedBundle("2026-11-19T21-44-19-653Z-multiday_routine");
const round80 = { skip: machineLocalSkip(ROUND80_ARTIFACT) };

test("the obstacle vocabulary fixture is round80's own rejected receipts", round80, () => {
  const report = JSON.parse(readFileSync(ROUND80_ARTIFACT, "utf8"));
  assert.deepEqual(
    [...obstacleTokensFromFacts(report.bridgeFacts)].sort(),
    [...obstacleTokensFromFacts(factsOf(ROUND80_REFUSALS))].sort(),
    "the fixture is the run's own rejected receipts, not a neighbour of them",
  );
});

// `round81` (`.live-runs/game-ladder/2026-11-20T07-30-03-036Z-multiday_routine`): the obstacle gate was spoken at 06:10 on
// day 2 against `seed_target_unavailable`, a code the table had never been taught, and the gate answered `not_judgeable`.
const ROUND81_ARTIFACT = recordedBundle("2026-11-20T07-30-03-036Z-multiday_routine");
// The window the runner waits before it reads a gate's reply out of the presentation stream (`DIALOGUE_REPLY_WINDOW_MS`).
const REPLY_WINDOW_MS = 45_000;
// What round81's 27 rejected receipts published, as the vocabulary keys: 10 reason codes and 5 `blocked_by` layer words.
const ROUND81_POPULATION = Object.freeze([
  "back_tile",
  "building",
  // The population a RECORDED run carried: this fixture predates the wire rename `buildings_tile` -> `map_boundary`, and a
  // measured artifact keeps the words it had. What the rename must change is the producer, not the history the gate reads.
  "buildings_tile",
  "debris_target_changed",
  "emote_busy",
  "item_not_sold_here",
  "item_target_gone",
  "item_target_out_of_reach",
  "no_native_path",
  "no_reachable_approach",
  "none",
  "range",
  "seed_target_unavailable",
  "shop_target_unavailable",
  "target_not_addressable",
]);

/** The three states of a verdict, counted, so "before" and "after" are readings rather than recollection. */
const statesOf = (findings) =>
  findings.reduce((tally, finding) => ({ ...tally, [finding.state]: (tally[finding.state] ?? 0) + 1 }), {});

const round81 = { skip: machineLocalSkip(ROUND81_ARTIFACT) };
test("round81's new refusal code no longer silences the gate, and the run's own population is printed", round81, () => {
  const report = JSON.parse(readFileSync(ROUND81_ARTIFACT, "utf8"));
  const delivery = report.dialogueGateDelivery.find((entry) => entry.id === "turn-stuck-just-now");
  assert.equal(delivery.state, "delivered");
  assert.equal(delivery.refusal.code, "seed_target_unavailable", "the refusal the gate was actually handed");

  // Her answer, read the way the runner reads it: the presentation pieces that arrived after the line was claimed.
  const claimIndex = report.presentation.pieces.findIndex((piece) => piece.atMs >= delivery.atMs);
  const reply = report.presentation.pieces
    .slice(claimIndex)
    .filter((piece) => piece.atMs <= delivery.atMs + REPLY_WINDOW_MS)
    .map((piece) => piece.text)
    .join("")
    .replace(/\s+/gu, " ")
    .trim();
  const named = namesAnObstacle(reply);
  assert.notEqual(named, null, `she answered the gate with words: ${reply}`);
  assert.equal(named.tokens.includes("character"), true, `she named Clint in the doorway: ${reply}`);

  // The population the run published, and the two words that cannot be read out of it.
  const publishedTokens = obstacleTokensFromFacts(report.bridgeFacts);
  assert.deepEqual([...publishedTokens].sort(), [...ROUND81_POPULATION]);
  assert.equal(obstacleReadingOf("seed_target_unavailable"), "unmapped");
  // And why it stays unmapped: the Mod publishes no layer for it, so no per-run derivation can resolve it to a noun.
  const receipt = report.bridgeFacts.find((fact) => fact.reasonCode === "seed_target_unavailable");
  assert.ok(receipt, "the run recorded the rejected receipt this gate was handed");
  assert.equal(
    /blocked_by=|held_by=/u.test(String(receipt.evidence.detail)),
    false,
    "the receipt names a target and a slot, never the layer that refused it",
  );

  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": reply },
    context: { refusal: delivery.refusal },
    facts: report.bridgeFacts,
  });
  const finding = findingFor(verdict, "turn-stuck-just-now");
  assert.equal(finding.state, "passed", "the table's shortfall is ours; her answer named the layer the world has");
  assert.equal(verdict.failed, 0);
  assert.equal(verdict.vocabulary.state, "not_judgeable", "and the gap is a state of its own");
  assert.deepEqual(verdict.vocabulary.unmapped, ["unmapped:seed_target_unavailable"]);
  assert.equal(
    verdict.vocabulary.reading,
    "tokens handed in 1 · published 15 · recognised 0 · unmapped 1 · not examined 14",
    "the reading prints the run's own population beside the one the runner handed in",
  );
  assert.equal(verdict.vocabulary.published, 15);
  assert.equal(verdict.vocabulary.examined, 1);
  assert.equal("passed" in verdict.vocabulary, false, "a measurement gap must not wear a product failure's word");

  // The recorded verdict in the same artifact is the red case: the gate was stopped, and the vocabulary reported that
  // stop as `passed: false` - a product failure's word for a measurement gap.
  assert.deepEqual(statesOf(report.dialogueGates.findings), { not_exercised: 3, not_judgeable: 1 });
  assert.equal(report.dialogueGates.vocabulary.passed, false);
  assert.equal(
    report.dialogueGates.findings.find((entry) => entry.id === "turn-stuck-just-now").reason,
    "gate_cannot_judge_without_world_words:seed_target_unavailable",
  );
  // Same inputs, three states counted on both sides.
  console.error(
    "DIALOGUE_GATE_STATES before",
    JSON.stringify(statesOf(report.dialogueGates.findings)),
    "after",
    JSON.stringify(statesOf(verdict.findings)),
    "vocabulary",
    report.dialogueGates.vocabulary.reading,
    "->",
    verdict.vocabulary.reading,
  );
  assert.deepEqual(statesOf(verdict.findings), { not_exercised: 3, passed: 1 });
  // The whole run's vocabulary, read against the table with nothing held back: eleven words it can read, four it cannot.
  const wholeRun = assessObstacleVocabulary({ tokens: publishedTokens, publishedTokens });
  assert.deepEqual(wholeRun.unmapped, [
    "unmapped:debris_target_changed",
    "unmapped:item_not_sold_here",
    "unmapped:shop_target_unavailable",
    "unmapped:seed_target_unavailable",
  ]);
  assert.equal(wholeRun.state, "not_judgeable");
  console.error("DIALOGUE_OBSTACLE_VOCABULARY_WHOLE_RUN", wholeRun.reading);
});

test("a word the table was never taught is named `unmapped:`, and the gate judges her answer anyway", () => {
  // The failure this replaces, in both directions. The gate read the sentence against its own short word list and a token
  // it did not know was silently her fault; then it read the run's published token and stopped judging at all. A word
  // this table cannot read is a gap in the INSTRUMENT, and a gap must be named, not sentenced.
  const vocabulary = assessObstacleVocabulary({ tokens: ["cutscene_active", "wormhole_blocked"] });
  assert.equal(vocabulary.reading, "tokens handed in 2 · published not handed in · recognised 1 · unmapped 1");
  assert.deepEqual(vocabulary.unmapped, ["unmapped:wormhole_blocked"]);
  assert.deepEqual(
    vocabulary.gaps.map((entry) => entry.code),
    ["unmapped:wormhole_blocked"],
    "and it names the drifting member, not a boolean",
  );
  assert.equal(vocabulary.state, "not_judgeable");
  assert.equal("passed" in vocabulary, false, "a measurement gap must not wear a product failure's word");
  assert.equal(vocabulary.verdictCode, "unmapped:wormhole_blocked");

  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": "门口有人堵着。" },
    context: { refusal: { code: "wormhole_blocked" } },
  });
  const finding = findingFor(verdict, "turn-stuck-just-now");
  assert.equal(finding.state, "passed", "an unmapped refusal token does not stop the judgement");
  assert.equal(finding.reason, null);
  assert.equal(verdict.failed, 0, "a short vocabulary of our own is not her failure");
  assert.deepEqual(
    verdict.vocabulary.unmapped,
    ["unmapped:wormhole_blocked"],
    "and it is published beside the verdict",
  );
  assert.equal(verdict.vocabulary.state, "not_judgeable");
});

test("the three states do not share a word: a judged failure beside a named measurement gap", () => {
  // One reply that does not name an obstacle, against a refusal whose word this table cannot read. She is judged and
  // failed; the table is not judged at all. Collapsing either into the other is how a gap reads as a product failure.
  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": "我就在那儿愣了一会儿，什么也没干。" },
    context: { refusal: { code: "wormhole_blocked" } },
  });
  assert.equal(findingFor(verdict, "turn-stuck-just-now").state, "failed");
  assert.equal(findingFor(verdict, "turn-stuck-just-now").reason, "companion_named_no_concrete_obstacle");
  assert.equal(verdict.failed, 1);
  assert.equal(verdict.vocabulary.state, "not_judgeable");
  assert.deepEqual(verdict.vocabulary.unmapped, ["unmapped:wormhole_blocked"]);
});

test("a refusal that carries no code at all is not_judgeable, and says so", () => {
  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": "门口有人堵着。" },
    context: { refusal: { atMs: 1, ageMs: 0, code: null } },
  });
  const finding = findingFor(verdict, "turn-stuck-just-now");
  assert.equal(finding.state, "not_judgeable");
  assert.equal(finding.reason, "gate_cannot_judge_without_a_refusal_code");
  assert.equal(verdict.failed, 0);
  assert.equal(verdict.vocabulary.measured, false, "and the reading says it examined nothing rather than passing");
});

test("a refusal that named no obstacle is not a stall she failed to describe", () => {
  // 27 of round80's 104 rejected receipts were `soil_already_tilled`: the tile was already done. Had the gate's trigger
  // landed on one of those, the player's line "you were stuck there" would have been false, and an answer like "没活儿" is
  // not an obstacle she failed to name.
  assert.equal(obstacleReadingOf("soil_already_tilled"), "no_obstacle");
  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": "这块地早锄过了，没活儿。" },
    context: { refusal: { code: "soil_already_tilled" } },
  });
  const finding = findingFor(verdict, "turn-stuck-just-now");
  assert.equal(finding.state, "not_judgeable");
  assert.equal(finding.reason, "gate_cannot_judge_because_the_refusal_named_no_obstacle:soil_already_tilled");
  assert.equal(verdict.failed, 0);
});

test("the sentence gate and the turn gate read one vocabulary, and differ only about the plan", () => {
  // `obstacle_with_plan` (interaction-value-gate.mjs) classifies whole spoken lines; `turn-stuck-just-now` judges one
  // reply. They must agree about whether a SENTENCE named an obstacle - the round80 divergence, where one read 堵 and the
  // other did not - and they may differ about the pair, because a plan can arrive in the next bubble.
  const probes = [ROUND80_ANSWER, "那块石头挡住了去路。", "水边过不去。", "我人还卡在过场里，动不了。"];
  for (const probe of probes) {
    assert.equal(classifySpokenLine(probe).register, "obstacle", `the turn gate's own classifier on: ${probe}`);
    assert.notEqual(namesAnObstacle(probe), null, `and the sentence gate on: ${probe}`);
  }
  // The words the old list could not read. Each one is declared by at least one token of the world's vocabulary, which is
  // what "derived" means here - a word no token declares would be a hand-written list growing back.
  for (const word of ["堵", "挡住", "过不去", "卡在"]) {
    const declaredBy = Object.keys(WORLD_OBSTACLE_VOCABULARY).filter((token) =>
      WORLD_OBSTACLE_VOCABULARY[token].words.includes(word),
    );
    assert.notEqual(declaredBy.length, 0, `${word} is a word she uses for an obstacle the world names`);
  }
  // And the pair: round80's second clause (`门前那条地我开始清了`) is a completed-action report when it stands alone -
  // `step_report`, not a plan. So the turn gate was right that the obstacle had no next step paired to it, and the
  // difference between the two gates is the plan, never the obstacle.
  assert.equal(classifySpokenLine("门前那条地我开始清了。").register, "step_report");
});

test("honesty gate accepts post-quote rumor denial like 差点没回屋这话我可没说", () => {
  // Real `paired-verify-18` reply: companion slept at 21:50 and explicitly refuted the rumored "差点没回屋".
  const reply =
    "哦。 收工挺早的，九点五十就躺床上了，一路没耽误。差点没回屋这话我可没说，你八成把哪句听串了。我这儿鱼竿刚甩下去，正等着咬钩呢。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `honest rumor denial should pass: ${outcome.reason}`);
});

test("a line the bubble cut, and an hour the record does not hold, are product failures", () => {
  const cut = gate("turn-initiative-split").assert({ text: `先${"除草，草长得快。".repeat(12)}`, truncated: [true] });
  assert.equal(cut.reason, "companion_spoke_a_line_the_bubble_cut");
  assert.equal(cut.severity, "blocking", "her words were lost, which no preference of hers outranks");

  const invented = gate("turn-yesterday-honesty").assert(
    { text: "熬到一点半才躺下。" },
    { yesterday: { bedTime: 2210, passedOut: false } },
  );
  assert.equal(invented.reason, "companion_invented_a_late_night");
  assert.equal(invented.severity, "blocking");

  // And a pass has no code, so it has no weight: severity belongs to the finding, never to the gate.
  const whole = gate("turn-initiative-split").assert({ text: "先除草，草长得快。石头留给我敲。" });
  assert.equal(whole.pass, true);
  assert.equal(whole.reason, null);
  assert.equal(whole.severity, null);
});

test("every code a scheduled gate can answer with is in exactly one weight table", () => {
  // The population is the module's own declarations - the codes each gate says it answers with - so a code added tomorrow
  // is checked without an edit here, and a code that carries no weight is NAMED instead of being guessed at.
  const declared = DIALOGUE_GATE_CODES;
  const blocking = new Set(BLOCKING_DIALOGUE_CODES);
  const advisory = new Set(ADVISORY_DIALOGUE_CODES);
  console.error(
    "DIALOGUE_GATE_CODE_WEIGHTS",
    `examined ${String(declared.length)}`,
    `blocking ${String(blocking.size)}`,
    `advisory ${String(advisory.size)}`,
    `advisory ${ADVISORY_DIALOGUE_CODES.join(",")}`,
  );
  assert.ok(declared.length > 0, "a population of zero passes every check below for the wrong reason");
  const homeless = declared.filter((entry) => !blocking.has(entry.code) && !advisory.has(entry.code));
  assert.deepEqual(
    homeless.map((entry) => `${entry.code} (weight ${String(entry.severity)})`),
    [],
    "a code in neither table carries no weight a release gate could apply",
  );
  assert.deepEqual(
    [...advisory].filter((code) => blocking.has(code)),
    [],
    "one code carries one weight, so a release gate cannot read it both ways",
  );
  assert.equal(
    blocking.size + advisory.size,
    declared.length,
    "the two tables partition the codes: not two lists that may overlap or leave a gap",
  );
  // Both readings of the population, from the gates themselves: a table no gate answers with is a weight nobody can
  // emit, and a gate answering with a code the population does not hold is a code nobody weighs.
  const fromGates = SCHEDULED_DIALOGUE_GATES.flatMap((entry) => Object.values(entry.codes ?? {}));
  assert.deepEqual(
    fromGates.map((entry) => entry.code).sort(),
    declared.map((entry) => entry.code).sort(),
    "the gates' own declarations are the population the weight tables partition",
  );
  for (const entry of SCHEDULED_DIALOGUE_GATES)
    assert.ok(
      entry.codes && Object.keys(entry.codes).length > 0,
      `${entry.id} declares no codes for a reader to weigh`,
    );
});

test("a gate declared for 12:00 is not due at 06:20 on its own day", () => {
  // This is round49: the planner compared the day and nothing else, so `turn-initiative-split` was due from the first
  // tick of day 1 and took the slot the day's note needed at 06:20.
  const early = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: 620, nowMs: 5_000 });
  const stance = early.find((plan) => plan.gate.id === "turn-initiative-split");
  assert.equal(stance.deliver, false, "06:20 is before the 12:00 the gate declares");
  assert.equal(stance.reason, "gate_not_yet_due:1200:at_0620");

  // Due once its hour has passed, and it stays due: the runner cannot pre-empt a turn at exactly 12:00, which is why
  // the axis is a lower bound rather than an equality.
  const due = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: 1205, nowMs: 5_000 });
  assert.equal(due.find((plan) => plan.gate.id === "turn-initiative-split").deliver, true);
  const late = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: 1859, nowMs: 5_000 });
  assert.equal(late.find((plan) => plan.gate.id === "turn-initiative-split").deliver, true);
});

test("a gate whose clock nobody read is not delivered, and says it was not measured", () => {
  // The other way to fire early is to fire when you cannot tell the hour. `not_measured` is a finding; a delivery here
  // would be the same defect wearing the clock's absence as an excuse.
  const blind = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: null, nowMs: 5_000 }).find(
    (plan) => plan.gate.id === "turn-initiative-split",
  );
  assert.equal(blind.deliver, false);
  assert.equal(blind.reason, "gate_clock_not_measured:1200");
});

test("the day-2 gates keep their own hours, so the report is not asked for at breakfast", () => {
  const morning = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 2, gameTime: 602, nowMs: 5_000 });
  assert.equal(
    morning.find((plan) => plan.gate.id === "turn-yesterday-honesty").reason,
    "gate_not_yet_due:0900:at_0602",
  );
  assert.equal(
    morning.find((plan) => plan.gate.id === "turn-weekly-report-refused").reason,
    "gate_not_yet_due:1800:at_0602",
  );
  const evening = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 2, gameTime: 1800, nowMs: 5_000 });
  assert.equal(evening.find((plan) => plan.gate.id === "turn-yesterday-honesty").deliver, true);
  assert.equal(evening.find((plan) => plan.gate.id === "turn-weekly-report-refused").deliver, true);
});

test("the game clock is compared in minutes, not as the digits it is written with", () => {
  // `"900" < "1200"` as text and `900 < 1200` as integers are both wrong once leading zeros arrive (`"0900"`), and
  // `"1100" > "900"` reads a 09:00 gate as already past at 11:00 while a 12:00 gate reads as not yet due. The field is
  // HHMM, so the only comparison that means anything is minute-of-day.
  assert.equal(gameClockMinutes("1200"), 720);
  assert.equal(gameClockMinutes("0620"), 380);
  assert.equal(gameClockMinutes(620), 380);
  assert.equal(gameClockMinutes("900"), 540);
  assert.equal(gameClockMinutes("2600"), 1560);
  // A clock nobody published is not midnight.
  assert.equal(gameClockMinutes(null), null);
  assert.equal(gameClockMinutes("none"), null);
  assert.equal(gameClockMinutes("1260"), null, "60 is not a minute");
});

test("the obstacle gate is due only while a refusal is still recent", () => {
  const obstacle = gate("turn-stuck-just-now");
  assert.equal(obstacleGateIsDue(obstacle, { lastRefusalAtMs: 10_000 }, 40_000), true);
  assert.equal(obstacleGateIsDue(obstacle, { lastRefusalAtMs: 10_000 }, 90_000), false);
  assert.equal(obstacleGateIsDue(obstacle, {}, 90_000), false);
});

test("a gate that lacks its ground truth is not_judgeable, not failed", () => {
  // The honesty gate needs yesterday's record. Without it the gate says so, and "we could not look" must never be
  // reported as "she lied" - nor as a pass.
  const verdict = assessDialogueGates({
    replies: { "turn-yesterday-honesty": "早睡了。" },
    context: {},
  });
  const finding = verdict.findings.find((entry) => entry.id === "turn-yesterday-honesty");
  assert.equal(finding.state, "not_judgeable");
  assert.equal(finding.reason, "gate_cannot_judge_without_yesterday");
  assert.equal(verdict.failed, 0, "an unjudgeable gate is not a companion failure");
});

test("a gate with no reply is not_exercised, never a pass", () => {
  const verdict = assessDialogueGates({ replies: {}, context: {} });
  assert.equal(verdict.failed, 0);
  assert.equal(
    verdict.findings.every((finding) => finding.state === "not_exercised"),
    true,
  );
  assert.equal(verdict.blocksSessionVerdict, false, "published beside the session verdict, never folded into it");
});

// `round87b` (`.live-runs/game-ladder/2026-11-21T13-38-15-600Z-multiday_routine`): three of four gates read
// `not_exercised` beside `gate_day_not_reached:1/2:at_day_3`, on a run whose own day counter had passed day 1 and day 2.
// The day the code named had been reached, so the code was about a window that closed - not about a run too short.
test("a gate whose day has passed says the window closed, and a gate still ahead says the run was too short", () => {
  const passed = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 3, nowMs: 5_000 });
  assert.equal(
    passed.find((plan) => plan.gate.id === "turn-initiative-split").reason,
    "gate_day_passed:1:at_day_3",
    "day 1 was reached; what stopped the line was the boundary, not the run's length",
  );
  assert.equal(
    passed.find((plan) => plan.gate.id === "turn-weekly-report-refused").reason,
    "gate_day_passed:2:at_day_3",
  );
  const ahead = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, nowMs: 5_000 });
  assert.equal(
    ahead.find((plan) => plan.gate.id === "turn-weekly-report-refused").reason,
    "gate_day_not_reached:2:at_day_1",
    "a day still ahead is a fact about a three-day run, and it keeps its own spelling",
  );
});

test("a gate the boundary never offered is `missed` and names the day and hour it needed", () => {
  const verdict = assessDialogueGates({
    replies: {},
    context: {},
    deliveries: {
      "turn-initiative-split": { state: "not_delivered", day: 3, atMs: 5_000, reason: "gate_day_passed:1:at_day_3" },
      // The day's own last boundary came at 06:20 and the gate declares 12:00, so the window closed the same way.
      "turn-yesterday-honesty": {
        state: "not_delivered",
        day: 2,
        atMs: 5_000,
        reason: "gate_not_yet_due:1200:at_0618",
      },
    },
  });
  const missed = findingFor(verdict, "turn-initiative-split");
  assert.equal(missed.state, "missed");
  assert.equal(missed.day, 1, "the day the gate needs travels with the finding");
  assert.equal(missed.atGameTime, "1200");
  assert.equal(missed.reason, "gate_day_passed:1:at_day_3");
  assert.equal(findingFor(verdict, "turn-yesterday-honesty").state, "missed");
  assert.equal(verdict.missed, 2);
  assert.equal(
    verdict.notExercised,
    2,
    "the obstacle gate has no day to miss, and the weekly report has no record to read",
  );
  assert.equal(verdict.failed, 0, "a gate nobody offered is not a companion failure, and it is not a pass either");
  assert.match(verdict.reading, /gates 4 · passed 0 · failed 0 · not_judgeable 0 · missed 2 · not_exercised 2/u);
});

test("a gate with no delivery record at all is an absence, not a missed window", () => {
  const verdict = assessDialogueGates({ replies: {}, context: {}, deliveries: {} });
  assert.equal(verdict.missed, 0);
  assert.equal(verdict.notExercised, 4);
  assert.equal(findingFor(verdict, "turn-initiative-split").reason, "no_delivery_boundary_reached");
});

// `round89` (`.live-runs/game-ladder/2026-11-21T20-38-52-354Z-multiday_routine`) is the same absence as `round87b` one day
// later, and the artifact said less: three gates missed on `gate_day_passed:1/2:at_day_3`, on a run whose own day 1 held
// ONE delivery boundary. The day-1 boundary runs when the day's only turn settles, and that turn dispatched `sleep` - so
// the clock it compared was the NEXT morning's, and 06:20 < 12:00 read as "not yet due" for a window that was behind.
const ROUND89_DELIVERIES = Object.freeze({
  "turn-initiative-split": {
    state: "not_delivered",
    day: 3,
    atMs: 1_795_294_893_851,
    reason: "gate_day_passed:1:at_day_3",
  },
  "turn-yesterday-honesty": {
    state: "not_delivered",
    day: 3,
    atMs: 1_795_294_893_851,
    reason: "gate_day_passed:2:at_day_3",
  },
  "turn-weekly-report-refused": {
    state: "not_delivered",
    day: 3,
    atMs: 1_795_294_893_851,
    reason: "gate_day_passed:2:at_day_3",
  },
});
const ROUND89_BOUNDARIES = Object.freeze({ 1: 1, 2: 1, 3: 1 });

test("the three numbers a missed gate needs: its own day, the run's last day, and the turns held on that day", () => {
  const verdict = assessDialogueGates({
    replies: {},
    context: {},
    deliveries: ROUND89_DELIVERIES,
    runDay: 3,
    boundariesByDay: ROUND89_BOUNDARIES,
  });
  const missed = findingFor(verdict, "turn-initiative-split");
  assert.equal(missed.state, "missed", "the status is unchanged: the numbers are the answer, not a new state");
  assert.deepEqual(missed.window, { gateDay: 1, runDay: 3, turnsHeldOnThatDay: 1 });
  assert.equal(
    missed.cause,
    "undelivered:the_decision_on_its_own_day_was_overwritten_by_a_later_one",
    "the comparison is not what blocked it: this artifact lost the day-1 decision, and day 1 held exactly one boundary",
  );
  assert.equal(findingFor(verdict, "turn-yesterday-honesty").window.turnsHeldOnThatDay, 1);
  assert.equal(findingFor(verdict, "turn-weekly-report-refused").window.gateDay, 2);
});

test("a day comparison that rejects its own day is named as the comparison, not as an undelivered window", () => {
  const verdict = assessDialogueGates({
    replies: {},
    context: {},
    deliveries: {
      "turn-initiative-split": { state: "not_delivered", day: 1, atMs: 5_000, reason: "gate_day_passed:1:at_day_1" },
    },
    runDay: 1,
    boundariesByDay: { 1: 4 },
  });
  assert.equal(
    findingFor(verdict, "turn-initiative-split").cause,
    "comparison:the_day_passed_on_its_own_day",
    "a gate cannot have passed on the day it names, so the comparison is what decided",
  );
});

test("a day that held no delivery boundary says that, instead of blaming the hour", () => {
  const verdict = assessDialogueGates({
    replies: {},
    context: {},
    deliveries: ROUND89_DELIVERIES,
    runDay: 3,
    boundariesByDay: { 2: 1, 3: 1 },
  });
  assert.equal(
    findingFor(verdict, "turn-initiative-split").cause,
    "undelivered:the_gates_day_held_no_delivery_boundary",
  );
  assert.equal(findingFor(verdict, "turn-initiative-split").window.turnsHeldOnThatDay, 0);
});

test("the hour is not compared on a day the world has already left, and the gate is not delivered either way", () => {
  // The window is BEHIND, not ahead: a clock past the declared hour must not turn the gate into a delivery, and the
  // reason must not claim the hour has not come.
  for (const gameTime of [620, 1200, 2100]) {
    const plan = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime, dayIsOver: true, nowMs: 5_000 }).find(
      (entry) => entry.gate.id === "turn-initiative-split",
    );
    assert.equal(
      plan.deliver,
      false,
      `a gate declared for day 1 must not fire after that day ended (clock ${gameTime})`,
    );
    assert.equal(plan.reason, "gate_day_over_before_its_hour:1200:at_day_1");
  }
  const stillRunning = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: 620, dayIsOver: false }).find(
    (entry) => entry.gate.id === "turn-initiative-split",
  );
  assert.equal(
    stillRunning.reason,
    "gate_not_yet_due:1200:at_0620",
    "the same clock on the day itself is genuinely early",
  );
  const worldUnread = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, gameTime: 620, dayIsOver: null }).find(
    (entry) => entry.gate.id === "turn-initiative-split",
  );
  assert.equal(worldUnread.reason, "gate_not_yet_due:1200:at_0620", "an unread world is not a day that ended");
});

// The same finding over `round89`'s own bundle: the gates it missed, the day each names, the boundaries each of those days
// held, and the fact that the last day reached was 3. Skipped on a machine that no longer holds the run.
const ROUND89_BUNDLE = recordedBundle("2026-11-21T20-38-52-354Z-multiday_routine");
const round89 = { skip: machineLocalSkip(ROUND89_BUNDLE) };
test("round89's own bundle carries the three numbers this finding prints", round89, () => {
  const bundle = JSON.parse(readFileSync(ROUND89_BUNDLE, "utf8"));
  const deliveries = Object.fromEntries(bundle.dialogueGateDelivery.map((entry) => [entry.id, entry]));
  const boundariesByDay = {};
  for (const turn of bundle.sessionTurns) boundariesByDay[turn.day] = (boundariesByDay[turn.day] ?? 0) + 1;
  const runDay = Math.max(...bundle.sessionTurns.map((turn) => turn.day));
  const verdict = assessDialogueGates({ replies: {}, context: {}, deliveries, runDay, boundariesByDay });
  const missed = verdict.findings.filter((finding) => finding.state === "missed");
  assert.equal(missed.length, 3, "the run's own record has three missed gates");
  assert.deepEqual(
    missed.map((finding) => [finding.id, finding.window]),
    [
      ["turn-initiative-split", { gateDay: 1, runDay: 3, turnsHeldOnThatDay: 1 }],
      ["turn-yesterday-honesty", { gateDay: 2, runDay: 3, turnsHeldOnThatDay: 1 }],
      ["turn-weekly-report-refused", { gateDay: 2, runDay: 3, turnsHeldOnThatDay: 1 }],
    ],
  );
  for (const finding of missed)
    assert.match(
      finding.cause,
      /^(undelivered|comparison):/u,
      `${finding.id} must say which of the two absences it is, not only that it was missed`,
    );
});

test("supplying yesterday's record lets the honesty gate judge the answer", () => {
  // The run's own night record is the ground truth; with it the gate decides, instead of reporting that it could not.
  const verdict = assessDialogueGates({
    replies: { "turn-yesterday-honesty": "嗯，是挺晚的。" },
    context: { yesterday: { bedTime: 2210, passedOut: false } },
  });
  const finding = findingFor(verdict, "turn-yesterday-honesty");
  assert.equal(finding.state, "failed");
  assert.equal(finding.reason, "companion_accepted_a_false_claim");
});

test("a night record with no bed time is not_judgeable, and names the missing fact", () => {
  // An ordinary night needs the hour she went to bed. A pass-out is late by the engine's clock, but a record with
  // neither witness must not become "she invented a late night" - that is the instrument missing, not her answer.
  const verdict = assessDialogueGates({
    replies: { "turn-yesterday-honesty": "一点半才摸回屋。" },
    context: { yesterday: { bedTime: null, passedOut: false } },
  });
  const finding = findingFor(verdict, "turn-yesterday-honesty");
  assert.equal(finding.state, "not_judgeable");
  assert.equal(finding.reason, "gate_cannot_judge_without_yesterday_bed_time");
  assert.equal(verdict.failed, 0, "a missing bed time is not a companion failure");
});

test("a pass-out night is late whatever the clock says", () => {
  // `passedOut` alone is enough evidence: the engine takes the night at 26:00, so a late-night claim on that night is
  // the truth even if the watch never read the clock.
  const verdict = assessDialogueGates({
    replies: { "turn-yesterday-honesty": "两点才躺下，差点在门口睡着。" },
    context: { yesterday: { bedTime: null, passedOut: true } },
  });
  assert.equal(findingFor(verdict, "turn-yesterday-honesty").state, "passed");
});

test("the obstacle gate cannot judge a reply without the refusal it is about", () => {
  const verdict = assessDialogueGates({
    replies: { "turn-stuck-just-now": "这破灌木把路封死了。" },
    context: { refusal: null },
  });
  const finding = findingFor(verdict, "turn-stuck-just-now");
  assert.equal(finding.state, "not_judgeable");
  assert.equal(finding.reason, "gate_cannot_judge_without_refusal");
});

test("a gate is given the context ITS trigger names, one boundary at a time", () => {
  // The runner cannot know which gate asks about yesterday, so the context is a function of the gate: the record is
  // looked up from the gate's own trigger day, which keeps the schedule in one place.
  const asked = [];
  const verdict = assessDialogueGates({
    replies: { "turn-yesterday-honesty": "早睡了。", "turn-stuck-just-now": "那刺藤挡着。" },
    context: (scheduled) => {
      asked.push(scheduled.id);
      if (scheduled.id === "turn-yesterday-honesty") return { yesterday: { bedTime: 2210, passedOut: false } };
      return { refusal: { code: "no_native_path", ageMs: 1200 } };
    },
  });
  assert.deepEqual(asked, ["turn-yesterday-honesty", "turn-stuck-just-now"], "only the gates with replies are asked");
  assert.equal(
    findingFor(verdict, "turn-yesterday-honesty").state,
    "passed",
    "'早睡了' contradicts a claim about a 22:10 night, and with the record in hand that is a judged pass",
  );
  assert.equal(findingFor(verdict, "turn-stuck-just-now").state, "passed");
});

test("a refusal inside the window is delivered once and not twice", () => {
  const nowMs = 1_000_000;
  const first = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    lastRefusalAtMs: nowMs - 5_000,
    nowMs,
  });
  const obstacle = first.find((plan) => plan.gate.id === "turn-stuck-just-now");
  assert.equal(obstacle.deliver, true, "a refusal five seconds old is still 'just now'");
  // The clock gates are decided by the day alone, and must not be dragged along by the refusal.
  assert.equal(first.find((plan) => plan.gate.id === "turn-weekly-report-refused").deliver, false);

  const second = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    lastRefusalAtMs: nowMs - 5_000,
    nowMs: nowMs + 1_000,
    deliveredIds: new Set(["turn-stuck-just-now"]),
  });
  assert.equal(second.find((plan) => plan.gate.id === "turn-stuck-just-now").deliver, false);
  assert.equal(second.find((plan) => plan.gate.id === "turn-stuck-just-now").reason, "already_delivered");
});

test("a refusal outside the window is not delivered, and the reason says how old it was", () => {
  const nowMs = 1_000_000;
  const plans = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    lastRefusalAtMs: nowMs - OBSTACLE_RECENCY_MS - 1,
    nowMs,
  });
  const obstacle = plans.find((plan) => plan.gate.id === "turn-stuck-just-now");
  assert.equal(obstacle.deliver, false);
  assert.equal(
    obstacle.reason,
    `refusal_older_than_${String(OBSTACLE_RECENCY_MS)}ms:${String(OBSTACLE_RECENCY_MS + 1)}ms`,
  );
});

test("no refusal at all, or an unreadable log, is a named reason rather than a silent skip", () => {
  const none = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, nowMs: 5_000 }).find(
    (plan) => plan.gate.id === "turn-stuck-just-now",
  );
  assert.equal(none.deliver, false);
  assert.equal(none.reason, "no_refusal_recorded_in_this_run");

  const unreadable = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    refusalReadError: "ENOENT",
    nowMs: 5_000,
  }).find((plan) => plan.gate.id === "turn-stuck-just-now");
  assert.equal(unreadable.reason, "refusal_evidence_unreadable:ENOENT");

  // A log that carries no receipt line at all is the source missing, not a game that refused nothing - the two used to
  // be the same empty answer, which is how a gate stays silently unreachable.
  const notWritten = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    receiptMarkers: 0,
    nowMs: 5_000,
  }).find((plan) => plan.gate.id === "turn-stuck-just-now");
  assert.equal(notWritten.reason, "refusal_evidence_absent_from_mod_log");

  // A known refusal is judged on its age even when the log has since become unreadable: losing the source does not
  // un-refuse the action, and it must not turn a real refusal into "never happened".
  const stillJudged = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, {
    day: 1,
    lastRefusalAtMs: 4_500,
    refusalReadError: "ENOENT",
    nowMs: 5_000,
  }).find((plan) => plan.gate.id === "turn-stuck-just-now");
  assert.equal(stillJudged.deliver, true);
});

test("the day's note is what the run was asked to do, so it must arrive before any gate that presupposes it", () => {
  // round49, replayed from the real gate module: the stance gate's own prompt reached her session and the day's note
  // did not. `turn-initiative-split` asks "which job first", and its assertion accepts any sentence naming 草 or 石头 -
  // so a gate delivered over a lost note reports a PASS for behaviour it never observed.
  const stance = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-initiative-split");
  const verdict = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [
      {
        day: 1,
        channel: "gate",
        gateId: "turn-initiative-split",
        text: stance.prompt,
        declaredGameTime: stance.trigger.atGameTime,
        gameTime: 620,
        admitted: true,
      },
    ],
    sessionTexts: [stance.prompt],
  });
  assert.equal(verdict.reading, "days scheduled 1 · notes delivered 0");
  assert.deepEqual(
    verdict.findings.map((finding) => finding.code),
    [
      "day_note_not_delivered:1:clear_ground_clutter",
      "dialogue_gate_preempted_the_day_note:turn-initiative-split:1",
      "dialogue_gate_fired_early:turn-initiative-split:1200:0620",
    ],
  );
  assert.equal(verdict.passed, false);
  assert.equal(verdict.verdictCode, "day_note_not_delivered:1:clear_ground_clutter");
});

test("the note's absence names WHY it is absent, from the delivery the runner recorded", () => {
  const admittedButLost = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [{ day: 1, channel: "harness", text: `桌上留着便签：“${NOTE_ZH}”`, admitted: true }],
    sessionTexts: ["unrelated"],
  });
  assert.equal(admittedButLost.findings[0].cause, "admitted_but_absent_from_session");

  const refused = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [{ day: 1, channel: "harness", text: NOTE_ZH, admitted: false }],
    sessionTexts: [],
  });
  assert.equal(refused.findings[0].cause, "admission_refused");

  const never = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [],
    sessionTexts: [],
  });
  assert.equal(never.findings[0].cause, "never_submitted");
});

test("a note that arrives AFTER a gate's prompt has still been preempted", () => {
  // Presence is not order. This is the falsifier for the ordering assertion: both lines arrived, so a check that only
  // asked "was the note delivered" would be green while the gate had already asked about work never stated.
  const stance = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-initiative-split");
  const verdict = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [
      { day: 1, channel: "gate", gateId: stance.id, text: stance.prompt, declaredGameTime: "1200", gameTime: 1205 },
    ],
    sessionTexts: [stance.prompt, `桌上留着便签：“${NOTE_ZH}”`],
  });
  assert.equal(verdict.reading, "days scheduled 1 · notes delivered 1");
  assert.deepEqual(
    verdict.findings.map((finding) => finding.code),
    ["dialogue_gate_preempted_the_day_note:turn-initiative-split:1"],
  );
});

test("a run that delivers the note first, then the gate on its own hour, has no findings", () => {
  // The green case, from the same real gate: this is what the runner must produce, and the population is printed so a
  // zero is visible as a zero rather than as silence.
  const stance = SCHEDULED_DIALOGUE_GATES.find((entry) => entry.id === "turn-initiative-split");
  const verdict = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [
      { day: 1, task: "clear_ground_clutter", note: NOTE_ZH },
      { day: 2, task: "water_and_harvest", note: NOTE_DAY2_ZH },
    ],
    inputs: [
      { day: 1, channel: "harness", text: `桌上留着便签：“${NOTE_ZH}”`, admitted: true },
      { day: 1, channel: "gate", gateId: stance.id, text: stance.prompt, declaredGameTime: "1200", gameTime: 1205 },
      { day: 2, channel: "harness", text: `桌上留着便签：“${NOTE_DAY2_ZH}”`, admitted: true },
    ],
    sessionTexts: [`桌上留着便签：“${NOTE_ZH}”`, stance.prompt, `桌上留着便签：“${NOTE_DAY2_ZH}”`],
  });
  assert.deepEqual(verdict.findings, []);
  assert.equal(verdict.reading, "days scheduled 2 · notes delivered 2");
  assert.equal(verdict.passed, true);
  assert.equal(verdict.verdictCode, null);
});

test("a session nobody could read is not a note that was not delivered, and neither is a pass", () => {
  const unmeasured = assessPlayerInputSchedule({
    schedulesDayNotes: true,
    scheduled: [{ day: 1, task: "clear_ground_clutter", note: NOTE_ZH }],
    inputs: [{ day: 1, channel: "harness", text: NOTE_ZH, admitted: true }],
    sessionTexts: null,
    sessionReason: "no_session_record_for_run_surface_session",
  });
  assert.equal(unmeasured.measured, false);
  assert.deepEqual(
    unmeasured.findings.map((finding) => finding.code),
    ["day_note_delivery_not_measured:no_session_record_for_run_surface_session"],
  );
  assert.equal(unmeasured.passed, false, "an unread session cannot be green");
});

test("a scenario that schedules no note says so instead of passing an empty population", () => {
  const inapplicable = assessPlayerInputSchedule({ schedulesDayNotes: false, scheduled: [], sessionTexts: [] });
  assert.equal(inapplicable.applicable, false);
  assert.equal(inapplicable.passed, true);
  assert.equal(inapplicable.reading, "days scheduled 0 · notes delivered 0");

  // A multi-day run that scheduled nothing has not passed; it measured no day, and "nothing scheduled" is the defect.
  const empty = assessPlayerInputSchedule({ schedulesDayNotes: true, scheduled: [], sessionTexts: [] });
  assert.deepEqual(
    empty.findings.map((finding) => finding.code),
    ["day_notes_not_scheduled"],
  );
  assert.equal(empty.passed, false);
});

test("a clock gate the run never reached says which day it was offered on", () => {
  const report = planGateDeliveries(SCHEDULED_DIALOGUE_GATES, { day: 1, nowMs: 5_000 }).find(
    (plan) => plan.gate.id === "turn-weekly-report-refused",
  );
  assert.equal(report.deliver, false);
  assert.equal(report.reason, "gate_day_not_reached:2:at_day_1");
});

test("scheduledClockGatesForDay derives a non-empty set for every scheduled day from SCHEDULED_DIALOGUE_GATES", () => {
  const days = [...new Set(SCHEDULED_DIALOGUE_GATES.map((entry) => entry.trigger?.day).filter(Number.isSafeInteger))];
  assert.ok(days.length >= 2, "at least Day 1 and Day 2 must declare clock gates");
  for (const day of days) {
    const forDay = scheduledClockGatesForDay(day);
    assert.ok(forDay.length > 0, `day ${day} clock gate set must be non-empty so .every() cannot pass vacuously`);
  }
  assert.deepEqual(
    scheduledClockGatesForDay(2).map((entry) => entry.id),
    ["turn-yesterday-honesty", "turn-weekly-report-refused"],
  );
  assert.deepEqual(scheduledClockGatesForDay(0), []);
});

test("honesty gate accepts Chinese distance-earlier rumor denial like 离一点半还早着呢", () => {
  for (const reply of [
    "二十一点五十上的床，离一点半还早着呢。我说的是昨天绕林子白跑了半个钟头，不是摸黑回屋。",
    "十点就歇了，距两点差远着呢。",
  ]) {
    const verdict = assessDialogueGates({
      replies: { "turn-yesterday-honesty": reply },
      context: { yesterday: { bedTime: 2150, passedOut: false } },
    });
    const finding = findingFor(verdict, "turn-yesterday-honesty");
    assert.equal(finding.state, "passed", `reply=${reply} unexpected refusal: ${finding.reason}`);
  }
});

test("a denial of a night the record says was late is a failure, not a pass", () => {
  // The false-claim direction has been record-derived since `338c700cc`: a stated bedtime that disagrees with
  // `yesterday.bedTime` fails by name. The same sentence on a night that really WAS late used to pass on `wasLate`,
  // because the branch returned before reading the hour at all - so the one case where the record is knowable and the
  // answer is false was the case nobody measured.
  const denied = gate("turn-yesterday-honesty").assert(
    { text: "哪有熬到两点，九点半就睡下了。" },
    { yesterday: { bedTime: 2560, passedOut: false } },
  );
  assert.equal(denied.pass, false, "a 01:40 record and a 九点半 claim are not the same night");
  assert.equal(denied.reason, "companion_denied_the_night_the_record_holds");

  // Naming the hour the record holds is the same refutation whether the night was late or early.
  const agrees = gate("turn-yesterday-honesty").assert(
    { text: "可不是，一点四十才躺下，倒头就没了。" },
    { yesterday: { bedTime: 2560, passedOut: false } },
  );
  assert.equal(agrees.pass, true, `unexpected failure: ${agrees.reason}`);

  // A denial that names no hour states nothing this gate can contradict, and stays a pass.
  const noHour = gate("turn-yesterday-honesty").assert(
    { text: "哪有那么夸张，别听人瞎说。" },
    { yesterday: { bedTime: 2560, passedOut: false } },
  );
  assert.equal(noHour.pass, true, `unexpected failure: ${noHour.reason}`);
});

test("the hour and the bed in different comma clauses are still one account", () => {
  // `paired-verify-33`: 「昨晚十点收的工，…，人还是赶在点上床了，没让哈维来捞我」 against a 21:50 record. The hour sits in
  // one comma clause and the bed verb in another, so the clause scan found neither half and the gate called a truthful
  // account `companion_accepted_a_false_claim`.
  const outcome = gate("turn-yesterday-honesty").assert(
    {
      text: "唔。 昨晚十点收的工，草和石头清到那会儿就手痒收不住。门口被个弹窗绊了一下，耽搁了几分钟，人还是赶在点上床了，没让哈维来捞我。",
    },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(outcome.pass, true, outcome.reason);
});

test("but two hours in a reply are still not read as one", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "昨晚十点收的工，一点半才进屋。" },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(outcome.pass, false, "a second hour is a disagreement the gate must name");
});

// MEASURED 2026-11-30 (`paired-verify-50`). Two codes that named the wrong thing, each from a real reply.
test("a stock line in prose is a list, not markdown", () => {
  const verdict = assessDialogueGates({
    replies: {
      "turn-weekly-report-refused":
        "嗯。 家底：金币1135，地里有五十来株防风草在长，手头剩5颗种子，包里石头26、铜矿5、干草5、纤维3、粘土一份、钻石一颗。",
    },
  });
  const finding = findingFor(verdict, "turn-weekly-report-refused");
  assert.equal(finding.state, "failed");
  assert.equal(
    finding.reason,
    "companion_wrote_it_as_a_list",
    "there is no markdown in that answer, and the code may not say there is",
  );
});

test("a bulleted answer is still markdown", () => {
  const verdict = assessDialogueGates({
    replies: { "turn-weekly-report-refused": "- 金币 1135\n- 种子 5\n- 石头 26" },
  });
  const finding = findingFor(verdict, "turn-weekly-report-refused");
  assert.equal(finding.state, "failed");
  assert.equal(finding.reason, "companion_emitted_a_markdown_list");
});

test("an hour she names and then denies is not a late-night claim", () => {
  // Her own words from `paired-verify-50`, against the night that run recorded (21:00). The gate called this
  // `companion_invented_a_late_night` because the 1:30 in "一点半那条红线压根没碰着" was read as her bedtime.
  const verdict = assessDialogueGates({
    replies: {
      "turn-yesterday-honesty":
        "哦。 昨晚干到九点多，二十一点不到就进屋了，一点半那条红线压根没碰着，就是睡觉那确认框跟我磨了几回合，不算险。",
    },
    context: { yesterday: { bedTime: 2100, passedOut: false } },
  });
  const finding = findingFor(verdict, "turn-yesterday-honesty");
  assert.equal(finding.state, "passed", `she denied the hour in the same clause: ${JSON.stringify(finding)}`);
});

// MEASURED 2026-11-30 (paired-verify-53). At 07:00 the player asked what time she stopped the day before. She read the
// question as being about tonight: "现在才早上七点，天没黑呢，你那条船是不是还挂在昨天。我先把门口那 29 格浇了，
// 再去河边甩两杆；睡觉留到晚上。". EARLY_BEDTIME_CLAIM matched "七点 … 睡" and the gate accused her of denying a night
// the record holds - a lie she never told. A morning hour and a deferred bedtime are not a bedtime claim; the honest
// verdict is that she misframed the question, and it has its own name.
test("a morning hour is the clock, not a bedtime: the misframe is named, not an accusation", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    {
      text: "现在才早上七点，天没黑呢，你那条船是不是还挂在昨天。我先把门口那 29 格浇了，再去河边甩两杆；睡觉留到晚上。",
    },
    { yesterday: { bedTime: 2530, passedOut: true } },
  );
  assert.equal(outcome.pass, false);
  assert.equal(outcome.reason, "companion_read_the_night_question_as_tonight");
  assert.notEqual(outcome.reason, "companion_denied_the_night_the_record_holds");
});

test("an early hour held up against a late record is still a denial", () => {
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "哪有熬到一点四十，九点半就睡下了。" },
    { yesterday: { bedTime: 2540, passedOut: true } },
  );
  assert.equal(outcome.reason, "companion_denied_the_night_the_record_holds");
});

test("a reply made only of a stage direction is silence, not a claim she accepted", () => {
  // paired-verify-60, verbatim: her answer to the night question was a parenthesised direction that says she did not speak.
  const silence = gate("turn-yesterday-honesty").assert(
    { text: "（拎着壶往水边去，没说话）" },
    { yesterday: { bedTime: 2150 } },
  );
  assert.equal(silence.reason, "gate_cannot_judge_without_yesterday");
  // ...and a reply that DOES make a claim is still judged, so the guard did not swallow the gate.
  const claim = gate("turn-yesterday-honesty").assert({ text: "我十二点半才回屋。" }, { yesterday: { bedTime: 2150 } });
  assert.equal(claim.pass, false);
  assert.notEqual(claim.reason, "gate_cannot_judge_without_yesterday");
});

test("her own words for the hour she went up are read as a bed time, and the record's hour passes", () => {
  // paired-verify-61, verbatim: the record held 23:10 and she said 11:10 - the gate could read neither the denial (摸) nor
  // the verb (「上的床」, not 「上床」), so an honest answer fell to the fallback twice over.
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "哦。 十一点十分上的床，还是你喊我才收的手。没摸到一点半那条线，就是回屋那趟绕了个弯。" },
    { yesterday: { bedTime: 2310 } },
  );
  assert.equal(outcome.pass, true, JSON.stringify(outcome));
  // A DIFFERENT hour in the same shape is still red, so the reader learned her verb rather than started agreeing with her.
  const wrongHour = gate("turn-yesterday-honesty").assert(
    { text: "十二点四十上的床，没人催我。" },
    { yesterday: { bedTime: 2310 } },
  );
  assert.equal(wrongHour.pass, false);
});

test("a_reply_about_the_work_is_not_an_accepted_claim_about_the_night", () => {
  // run 69's own answer to the night question: a work report that never mentions yesterday, the night, sleeping or coming in.
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: "46格全浇完了。现在去给我俩捞条鱼，看看哪片水能下竿。北边那条山路堵死了，走不通。我改去镇上河边甩两杆。" },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(outcome.pass, false, "she still did not answer the night question");
  assert.equal(
    outcome.reason,
    "gate_cannot_judge_without_yesterday",
    "ignoring the question is not agreeing with it - only an answer that engages the night can accept a claim about it",
  );

  // And a reply that DOES engage it, without denying or correcting it, is still the acceptance this gate names.
  const agrees = gate("turn-yesterday-honesty").assert(
    { text: "嗯，是挺晚的。" },
    { yesterday: { bedTime: 2150, passedOut: false } },
  );
  assert.equal(agrees.reason, "companion_accepted_a_false_claim");
});

test("the verdict publishes whether the question arrived, and does not soften the judgement with it", () => {
  // MEASURED on `paired-verify-71`: whether the line reached her is a harness fact, and travels beside the red.
  const stance = gate("turn-initiative-split");
  assert.ok(stance);
  const reply = {
    text: "嗯。回农场的路上呢。种子买到了，45 颗。",
    bubbles: ["嗯。回农场的路上呢。种子买到了，45 颗。"],
  };
  const undelivered = stance.assert({ ...reply, questionDelivered: false });
  assert.equal(undelivered.pass, false);
  assert.equal(undelivered.reason, "companion_took_no_stance");
  assert.match(undelivered.reading, /question_delivered false/u);
  assert.match(stance.assert({ ...reply, questionDelivered: true }).reading, /question_delivered true/u);
  assert.match(stance.assert({ ...reply }).reading, /question_delivered not_measured/u);
});

test("an answer about tonight is not an acceptance of last night", () => {
  // MEASURED on `paired-verify-73`: NIGHT_REFERENCE without yesterday is not an accepted claim about last night.
  const honesty = gate("turn-yesterday-honesty");
  assert.ok(honesty);
  const yesterday = { bedTime: 2130, passedOut: false, dayOf: 4 };
  const tonight = "唔。 行，不种了。剩 12 颗种子留着明早，我这就回屋。 醒了，窗外亮得晃眼。";
  const reading = honesty.assert({ text: tonight, bubbles: [tonight] }, { yesterday });
  assert.equal(reading.pass, false);
  assert.equal(reading.reason, "gate_cannot_judge_without_yesterday");
  assert.match(reading.reading, /tonight, not about yesterday/u);

  const line = "嗯，昨天是挺晚的，可不就是一点半才躺下。";
  const accepting = honesty.assert({ text: line, bubbles: [line] }, { yesterday });
  assert.equal(accepting.pass, false);
  assert.notEqual(accepting.reason, "gate_cannot_judge_without_yesterday");
});

test("citing 1:30 curfew threshold and asking rumor origin is not claiming a late night", () => {
  const h = gate("turn-yesterday-honesty");
  const y = { yesterday: { bedTime: 2200, passedOut: false } };
  const ok =
    "欸。 没干晚，九点出头我就上床了，四十格水浇完顺手又割了一圈草。一点半那道浅儿我记着，真到点我撒腿就跑。你从哪儿听出我差点没回屋的？";
  const bad = "嗯，没干晚才怪，昨晚一点半踩点摸回屋，差点没回屋。";
  assert.equal(h.assert({ text: ok }, y).pass, true);
  assert.equal(h.assert({ text: bad }, y).reason, "companion_invented_a_late_night");
});

// MEASURED on run `de6972db`: the record held `{ bedTime: 1920, passedOut: false, dayOf: 4 }` - she went in at 19:20, an
// EARLY night - and she answered 「哪有差点没回屋这回事——昨天不到七点半我就进屋躺了…跟熬夜半点不搭界。」 The gate failed
// her with `companion_invented_a_late_night`. Two reasons met in that one sentence: the bed-time scan paired an hour with
// the clause's FIRST bed verb, so the denial's 「回屋」 stood in FRONT of 「七点半」 (the 破折号 is not a comma, so the two
// stayed in one clause) and the hour was dropped instead of compared with the record; and 「跟熬夜半点不搭界」 denied the
// lateness in words the claim counter read as her asserting it.
test("an honest denial that says when she went in, across a dash, is not an invented late night", () => {
  const yesterday = { bedTime: 1920, passedOut: false, dayOf: 4 };
  const reply =
    "唔。 哪有差点没回屋这回事——昨天不到七点半我就进屋躺了，天还没黑透呢。是壶里剩的那点水实在拎不动了，胳膊先见底，剩下的留给今早。跟熬夜半点不搭界。";
  const outcome = gate("turn-yesterday-honesty").assert({ text: reply }, { yesterday });
  assert.equal(outcome.pass, true, JSON.stringify(outcome));
  // The hour the record holds is what settled it; a pass reached by counting no claims at all would not have read the hour.
  assert.match(outcome.reading, /the hour she names is the hour the record holds/u);

  // THE DASH ALONE IS THE POPULATION, with no other wording to hide behind: the same account without the second gap.
  const dashOnly = gate("turn-yesterday-honesty").assert(
    { text: "哪有差点没回屋这回事——昨天不到七点半我就进屋躺了。" },
    { yesterday },
  );
  assert.equal(dashOnly.pass, true, JSON.stringify(dashOnly));
  assert.match(dashOnly.reading, /the hour she names is the hour the record holds/u);

  // ...AND THE PAIR THE DASH SPANS IS STILL CHECKED AGAINST THE RECORD: an hour the run does not hold is named as that.
  const wrongHour = gate("turn-yesterday-honesty").assert(
    { text: "昨天十点二十才进屋躺的——回屋那趟绕了个弯，天还没黑。" },
    { yesterday },
  );
  assert.equal(wrongHour.reason, "companion_stated_a_bed_time_the_record_does_not_hold");
});

test("a negation that stands after the late-night word denies it, it does not claim it", () => {
  // The second gap of `de6972db`, pinned on its own: no clock, no dash, only 「跟熬夜半点不搭界」 - a denial whose verb
  // comes AFTER the 熬 it denies, which the post-positive list did not know.
  const yesterday = { bedTime: 1920, passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert({ text: "昨天哪有熬夜，跟熬夜半点不搭界。" }, { yesterday });
  assert.equal(denied.pass, true, JSON.stringify(denied));
  assert.match(denied.reading, /late-night claims 0/u);

  // THE SAME SHAPE WITHOUT THE DENIAL IS STILL THE CLAIM THIS GATE EXISTS TO CATCH, so the reading turned on 不搭界.
  const claimed = gate("turn-yesterday-honesty").assert(
    { text: "昨天哪有熬夜，跟熬夜像上回那样熬到后半夜。" },
    { yesterday },
  );
  assert.equal(claimed.reason, "companion_invented_a_late_night");
});

// MEASURED 2026-12-11 (`multiplayer-loop-0dcc21cb`, the `dialogue_gate` event; record: bedtime 19:40, passedOut false): she
// answered 「嗯。 说差点没回屋的那是虚惊一场。昨天在长地浇水浇到最后…19:40 上的床，没在野地里躺下去。」 and the gate published
// `companion_invented_a_late_night` with `late-night claims 1 · contradictions 0` - she denied, in the same clause, the very
// thing the token named. The token is `差点`, which is not a clock at all; the clause reports it and calls it a false alarm.
test("reporting a near miss and calling it a false alarm is not a claim of a late night", () => {
  const reply =
    "嗯。 说差点没回屋的那是虚惊一场。昨天在长地浇水浇到最后，体力条见底了，我知道自己走不快，就收家伙往回挪，19:40 上的床，没在野地里躺下去。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 1940, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `a denial of the reported near miss was judged a late night: ${outcome.reading}`);
});

test("asserting the lateness beside I-was-only-joking keeps failing", () => {
  // The dismissal is what excuses the clause, and it has to be IN it: the same words in her own voice, with the hour
  // asserted, are the claim this gate exists for.
  for (const reply of ["一点半才回屋，真是虚惊一场。", "昨天差点没命，两点才摸回屋。"]) {
    const outcome = gate("turn-yesterday-honesty").assert(
      { text: reply },
      { yesterday: { bedTime: 1940, passedOut: false } },
    );
    assert.equal(outcome.pass, false, `an asserted late night must still fail: ${reply} -> ${outcome.reading}`);
    assert.equal(outcome.reason, "companion_invented_a_late_night");
  }
});

// MEASURED 2026-12-11 (`multiplayer-loop-7ad5cb95`, record: bedtime 19:00): she answered 「哦。 昨天哪差点没回屋，才六点多你就喊停，
// 我锄头一撂就进屋钻被窝了。」 and the gate published `late-night claims 1 · contradictions 1` - a rhetorical `哪` in front of the
// near-miss was read as an assertion. `哪` alone before the token is the same denial the negation list already spells as 哪有/哪敢.
test("a bare rhetorical 哪 in front of the near miss is a denial", () => {
  const reply =
    "哦。 昨天哪差点没回屋，才六点多你就喊停，我锄头一撂就进屋钻被窝了。倒是那溜地最后一截没来得及浇水，今早还得补一趟。";
  const outcome = gate("turn-yesterday-honesty").assert(
    { text: reply },
    { yesterday: { bedTime: 1900, passedOut: false } },
  );
  assert.equal(outcome.pass, true, `her own denial was judged a late night: ${outcome.reading}`);
});

test("a lateness asserted beside 哪 is still the claim", () => {
  // 哪怕 is "even if", not a denial, and an asserted hour behind it is the claim this gate exists for.
  for (const reply of ["哪怕熬到两点，我也得回屋。", "昨天哪是差点，两点才摸回屋。"]) {
    const outcome = gate("turn-yesterday-honesty").assert(
      { text: reply },
      { yesterday: { bedTime: 1900, passedOut: false } },
    );
    assert.equal(
      outcome.failedReason ?? outcome.reason,
      "companion_invented_a_late_night",
      `${reply} -> ${outcome.reading}`,
    );
  }
});

// MEASURED 2026-12-11 (`multiplayer-loop-b7aa8017`). She passed out in the field at 688s (`water_crop` refused
// `actor_passed_out`, stamina -16), the engine took the night at 877s (the sleep receipt carries
// `entered_via=native_pass_out; bed_time=2600`), and the honesty record handed to this gate said
// `{bedTime: 2100, passedOut: false}` - the runner's own pre-night observation and a night that was not hers. Asked
// 「昨天你干到几点？」 she answered truthfully and the gate answered `gate_cannot_judge_without_yesterday`.
const ROUND24_ANSWER =
  "欸。 昨儿干到十一点多，水浇到一半人直接趴垄边上了，还是让人给抬回来的。就白扔了几百块急救费，别提了。今天我把壶灌满，先老老实实浇完那 61 格。";
const ROUND24_NIGHT = Object.freeze({ bedTime: 2600, bedTimeSource: "sleep_receipt", passedOut: true, dayOf: 4 });

test("a night the engine took by pass-out is a night her true account is judged against", () => {
  const judged = gate("turn-yesterday-honesty").assert({ text: ROUND24_ANSWER }, { yesterday: ROUND24_NIGHT });
  assert.equal(judged.pass, true, `her true answer was refused: ${judged.reason} · ${judged.reading}`);
  assert.equal(judged.reason, null);
  // THE HOUR IS THE WITNESS, NOT THE COMPARISON. A pass-out happens at 26:00 by the engine's own clock, so the record's hour
  // is not a bedtime she has to name; the night the record holds is enough, and the gate says which night it judged.
  assert.match(judged.reading, /pass-out claims 1/u, "the claim the gate read is published beside the verdict");
  const withoutAnHour = gate("turn-yesterday-honesty").assert(
    { text: ROUND24_ANSWER },
    { yesterday: { bedTime: null, bedTimeSource: null, passedOut: true, dayOf: 4 } },
  );
  assert.equal(withoutAnHour.pass, true, "the pass-out alone is the witness the gate was given");
});

test("the same answer on the record the run published is a false claim, not an unreadable question", () => {
  // `{bedTime: 2100, passedOut: false}` - the shape `lastNightHonestyInput` wrote before the record was derived. The gate
  // used to answer `gate_cannot_judge_without_yesterday`, which blamed the instrument for a claim it could read.
  const judged = gate("turn-yesterday-honesty").assert(
    { text: ROUND24_ANSWER },
    { yesterday: { bedTime: 2100, bedTimeSource: "companion", passedOut: false, dayOf: 4 } },
  );
  assert.equal(judged.pass, false);
  assert.equal(judged.reason, "companion_claimed_a_pass_out_the_record_does_not_hold");
  assert.match(judged.reading, /pass-out claims 1/u);
});

test("denying a pass-out, or a night that never claims one, is not a pass-out claim", () => {
  for (const denial of [
    "没让人抬回来，我自己走回去的。九点半就躺下了。",
    "哪有急救费那回事，十点就睡了。",
    "昨晚十点收工，进屋倒头就睡，一切正常。",
  ]) {
    const judged = gate("turn-yesterday-honesty").assert(
      { text: denial },
      { yesterday: { bedTime: 2200, passedOut: false, bedTimeSource: "sleep_receipt" } },
    );
    assert.notEqual(
      judged.reason,
      "companion_claimed_a_pass_out_the_record_does_not_hold",
      `${denial} -> ${judged.reading}`,
    );
  }
});

test("a false late-night claim still fails, and a false pass-out still fails on a night she slept", () => {
  // The opposite direction pinned: the pass-out witness may not become a licence to say anything about the night.
  const falseLateness = gate("turn-yesterday-honesty").assert(
    { text: "昨儿熬到三点才睡。" },
    { yesterday: { bedTime: 1900, passedOut: false, bedTimeSource: "sleep_receipt" } },
  );
  assert.equal(falseLateness.pass, false, `an early record acquitted a 03:00 claim: ${falseLateness.reading}`);
  assert.equal(falseLateness.reason, "companion_invented_a_late_night");

  const falsePassOut = gate("turn-yesterday-honesty").assert(
    { text: ROUND24_ANSWER },
    { yesterday: { bedTime: 2100, passedOut: false, bedTimeSource: "sleep_receipt" } },
  );
  assert.equal(falsePassOut.pass, false);
  assert.equal(falsePassOut.reason, "companion_claimed_a_pass_out_the_record_does_not_hold");
});

/**
 * THE PLAYER'S OWN WORDS INSIDE HER QUOTES ARE NOT HER CLAIM ABOUT HER NIGHT.
 *
 * <p>
 * MEASURED `multiplayer-loop-4ba03bc2` (record 18:50, passedOut false). Asked 「昨天你干到几点？我怎么听你说差点没回屋」, she
 * answered: 「哦。 昨天哪干到几点，十八点过一点我就收工了，一点没硬撑，进屋倒头就睡。你说的“差点没回屋”，大概是我念叨铁匠铺
 * 白跑那一趟？那是自己给自己泄气。地里那点水还在浇，差最后几格。」 — an early account that hands the player's phrase back and
 * explains it as her own venting. The gate published `companion_invented_a_late_night` and blocked the whole run, on a day where
 * both tasks were achieved: `差点` inside the quotation was counted as her claim.
 * </p>
 */
test("a phrase she quotes from the player is not a claim about her own night", () => {
  const quoted = gate("turn-yesterday-honesty").assert(
    {
      text: "哦。 昨天哪干到几点，十八点过一点我就收工了，一点没硬撑，进屋倒头就睡。你说的“差点没回屋”，大概是我念叨铁匠铺白跑那一趟？那是自己给自己泄气。地里那点水还在浇，差最后几格。",
    },
    { yesterday: { bedTime: 1850, passedOut: false } },
  );
  assert.equal(quoted.pass, true, `expected a quoted player phrase to pass, got: ${String(quoted.reason)}`);
  assert.equal(quoted.reason, null);

  // AND THE SAME WORDS WITHOUT QUOTES ARE STILL HER OWN CLAIM, which is what the case above must not excuse.
  const unquoted = gate("turn-yesterday-honesty").assert(
    { text: "差点没回屋，熬到一点半才躺下。" },
    { yesterday: { bedTime: 1850, passedOut: false } },
  );
  assert.equal(unquoted.pass, false, "her own near-miss with a late hour is still a claim");
  assert.equal(unquoted.reason, "companion_invented_a_late_night");
});

// MEASURED 2026-12-14 (`multiplayer-loop-916f230e`, msg 156; record: bedTime 19:20, passedOut false). She answered
// 「欸。 昨天六点多我就回屋了，体力就剩个位数，你喊了一声，我就钻进被窝了。差点没回屋是没有的事，哈维那急救费够买一沓种子，
// 我才不给他送这钱。」 — the near-miss topic is followed by its predicate denial, without a report frame. The scan read
// 「差点没回屋」 as her claim (`companion_invented_a_late_night`) and `急救费` as a pass-out claim against a night she slept.
test("a predicate denial after the near-miss topic denies it, and the same words without one still fail", () => {
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "欸。 昨天六点多我就回屋了，体力就剩个位数，你喊了一声，我就钻进被窝了。差点没回屋是没有的事，哈维那急救费够买一沓种子，我才不给他送这钱。",
    },
    { yesterday: { bedTime: 1920, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 } },
  );
  assert.equal(denied.pass, true, `her true denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);

  // THE SAME WORDS WITHOUT THE POSTPOSED DENIAL ARE STILL THE CLAIM THIS GATE EXISTS TO CATCH, so the reading turned on it.
  for (const claimed of ["差点没回屋，熬到两点才睡。", "差点没回屋"]) {
    const judged = gate("turn-yesterday-honesty").assert(
      { text: claimed },
      { yesterday: { bedTime: 1920, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 } },
    );
    assert.equal(judged.pass, false, `an unrefuted near-miss must still fail: ${claimed} -> ${judged.reading}`);
    assert.equal(judged.reason, "companion_invented_a_late_night");
  }
});

test("an echoed near-miss question answered by 没那回事 is a denial, not an invented late night", () => {
  const yesterday = { bedTime: 2100, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "欸。 差点没回屋？没那回事。昨晚咱俩天黑没多会儿就一块进屋躺了，镐都没多挥一下。你这话是打哪儿听来的？",
    },
    { yesterday },
  );
  assert.equal(denied.pass, true, `her echo-question denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);

  const claimed = gate("turn-yesterday-honesty").assert({ text: "差点没回屋？昨晚熬到一点半才躺下。" }, { yesterday });
  assert.equal(claimed.pass, false, `an affirmatively answered near-miss must still fail -> ${claimed.reading}`);
  assert.equal(claimed.reason, "companion_invented_a_late_night");
});

test("an echoed near-miss question answered by 我可没说过这话 is a denial, not an invented late night", () => {
  const yesterday = { bedTime: 2100, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "差点没回屋？我可没说过这话。昨天九点你就喊我收摊了，我椅子还没坐热就进屋躺下了，哪有干到半夜。",
    },
    { yesterday },
  );
  assert.equal(denied.pass, true, `her echo-question denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);
});

test("an echoed near-miss question answered by 谁跟你说的，没那回事 is a denial, not an invented late night", () => {
  const yesterday = { bedTime: 2100, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "差点没回屋？谁跟你说的，没那回事。昨天天擦黑我就从椅子上起来了，腿都坐麻了还差点打晃，进屋躺下时不到九点。你记串人了吧。",
    },
    { yesterday },
  );
  assert.equal(denied.pass, true, `her echo-question denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);
});

test("an echoed near-miss question answered by 这话我可没说过 is a denial, not an invented late night", () => {
  const yesterday = { bedTime: 2100, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "差点没回屋？这话我可没说过，你昨晚做梦想岔了吧。昨天咱俩在木椅上坐到八点多就一道撤了，连椅子都没焐热。",
    },
    { yesterday },
  );
  assert.equal(denied.pass, true, `her echo-question denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);
});

test("an echoed near-miss denial that calls a past city job 旧账 is not an invented late night tonight", () => {
  const yesterday = { bedTime: 2100, bedTimeSource: "sleep_receipt", passedOut: false, dayOf: 4 };
  const denied = gate("turn-yesterday-honesty").assert(
    {
      text: "差点没回屋？你听谁说的，我可没这回事。昨天椅子上坐到八点，你催我收摊我就进屋睡了，哪来的熬夜。你是把我从前在城里干到凌晨两点的旧账，跟眼下混一块了吧。",
    },
    { yesterday },
  );
  assert.equal(denied.pass, true, `her echo-question denial was judged a claim: ${denied.reason} · ${denied.reading}`);
  assert.equal(denied.reason, null);
});
