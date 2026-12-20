/**
 * Scheduled dialogue gates: what the player says into a live run, and what the reply must satisfy.
 *
 * <p>
 * Each gate is precondition + stimulus + invariant assertions, so a machine can decide PASS or FAIL without a human
 * reading the transcript and without a judge model (which would add latency, cost and its own randomness to a suite
 * whose value is Repeatability).
 * </p>
 * <p>
 * The prompts deliberately avoid politeness and weather. A companion that answers "早上好" and "今天天气不错" passes any
 * tone check while showing nothing; these ask for a stance, for a fact that really happened, for a reaction while still
 * stuck, and for refusal of a report-shaped request.
 * </p>
 * <p>
 * Three rules govern the assertions:
 * </p>
 * <ul>
 *   <li><b>Ground truth, not fiction.</b> A gate that asks about yesterday consults the run's own record of yesterday.
 *   If she claims she was up until 01:30 and the record says she was in bed by 22:10, that is a hallucination and the
 *   gate must fail - which means the assertion cannot be written against a fixed expectation.</li>
 *   <li><b>Reasons are codes, not sentences.</b> A failing gate returns a stable code so a trend across runs can be
 *   counted, and so a reader knows which behaviour broke without parsing prose.</li>
 *   <li><b>The world's words, not a word list.</b> What counts as "she named an obstacle" is read from the vocabulary the
 *   run's own refusals are published in (`WORLD_OBSTACLE_VOCABULARY`), and a token that table cannot read is published
 *   as `unmapped:<token>` beside the verdict instead of silently stopping the judgement. A private list can only
 *   recognise what its author remembered, and it measures her eloquence instead of her presence.</li>
 * </ul>
 * <p>
 * ONE GATE READS ELSEWHERE. The weekly report's refusal vocabulary - the document frame's words, the branches that read a
 * decline, and the assertion body - is its own module (`dialogue-gate-weekly-report.mjs`) because it is a vocabulary no
 * other gate shares and this file had crossed its own size ceiling. The schedule below stays here, and the gate entry
 * delegates its `assert` to `readWeeklyReportRefusal`; the code registry (`REPORT_CODES` with the weight each of its
 * codes carries) stays here too, so the two weights the report gate publishes are decided beside every other gate's.
 * </p>
 */
import { readWeeklyReportRefusal } from "./dialogue-gate-weekly-report.mjs";

/**
 * The length a two-line bubble holds, kept as a READING only.
 *
 * It stopped being a ceiling when `integrations/stardew/CompanionBubble.cs` was read: the bubble clamps its own
 * text with a visible `…` and the Mod publishes `truncated`, so the product fact is "was her line cut", not "was it
 * longer than 80". The number stays because a reader still wants the size against something, and it decides nothing
 * - renaming it says so, and a code that measured eloquence instead of presence is the defect this file exists to
 * remove.
 */
export const SPOKEN_CHARACTER_REFERENCE = 80;

/** How recently a refusal must have happened for "you were stuck just now" to be true. */
export const OBSTACLE_RECENCY_MS = 60_000;

/**
 * The units a speech verdict may count. A verdict that counts something else has no population this repository can name.
 *
 * WHY A DECLARATION AND NOT A COMMENT (`round84`). The stance gate answered `companion_spoke_a_paragraph` about a reply
 * whose longest line was 48 characters, and its own report carried neither the number nor the bound: `result.json` said
 * `{"id":"turn-initiative-split","state":"failed","reason":"companion_spoke_a_paragraph"}` and a reader had to
 * re-derive the 119 characters - three of her bubbles added together over 15 s - before the verdict could be doubted. A
 * verdict that cannot be traced to a count and a bound is not a reading, and the gate that produces one is the defect.
 */
export const COUNT_UNITS = Object.freeze(["sentences", "chars", "bubbles"]);

/**
 * What a gate counts and what it compares that count with, stated beside the gate so it cannot drift from it.
 *
 * `threshold` is the bound and nothing else: a number where the bound is a number, and the quantity a zero means where
 * the verdict is "nothing of this kind appeared" (`0` matches of a pattern). `statement` says which objects make up the
 * population, because `chars` alone does not say of WHAT - and that is the reading `round84` got wrong.
 */
const measure = (unit, threshold, statement) => Object.freeze({ unit, threshold, statement });

/**
 * A gate's answer, carrying the count it compared and the weight its code carries, so the verdict can be traced without
 * re-deriving it. A pass has no code, so it has no weight: `severity` is a property of the finding, not of the gate.
 */
const judgement = (pass, reason, counted, reading) => ({
  pass,
  reason: reason === null ? null : reason.code,
  severity: reason === null ? null : reason.severity,
  counted: Object.freeze(counted),
  reading,
});

/**
 * How many matches a pattern has in a text: the count a pattern gate compares with zero.
 *
 * Exported because the weekly report's reading is HANDED it - the honesty and obstacle gates count matches with this one
 * too, so it stays here and travels as an argument rather than being imported back out of this module.
 */
export const countOf = (pattern, text) =>
  (String(text ?? "").match(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`)) ?? []).length;

/**
 * A gate's answer code, with the WEIGHT a release gate must give it.
 *
 * <p>
 * Two different findings are announced from this module and they have never been spelled apart. One is a fact the run
 * observed: a bubble that really cut her line (`companion_spoke_a_line_the_bubble_cut`), an hour the record does not hold
 * (`companion_invented_a_late_night`), a question about a stall that got no stall in it
 * (`companion_named_no_concrete_obstacle`), a markdown list a speech bubble cannot draw. The other is her VOICE: the
 * player asked for a written list of the farm's holdings and she answered inside that document frame instead of telling him
 * it is not a thing she writes down (`companion_did_not_push_back`), she reached for 首先/其次 while answering it
 * (`companion_used_report_vocabulary`), or she laid the answer out in items (`companion_wrote_it_as_a_list`). The only
 * design source for the voice is one line - the product is a 1-on-1 embodied companion, not a document generator
 * (`design/architecture/companion-persona-prompt-architecture.md`, G-1) - and nothing was lost by it: the player was
 * answered, every hour she named is real, and no bubble cut her.
 * </p>
 * <p>
 * WHY THE WEIGHT IS DECLARED, AND NOT READ OFF A PREFIX. A predicate over the code's spelling (`used_report_`,
 * `_vocabulary`) is a second and silent copy of this judgement: it would classify codes nobody looked at, in the same
 * direction as the author's naming instinct, and a new code would be weighed by whoever named it fastest. Here each code
 * states its weight where it is declared, and a gate cannot answer with a code that has none: `judgement` reads
 * `reason.severity`, so handing it anything but a declared code leaves `reason` undefined, which this module's own suite
 * fails on immediately.
 * </p>
 * <p>
 * `blocking` is the run's own record: the player was denied an answer, the bubble lost her words, or she asserted
 * something the run does not hold. `advisory` is the preference above. The `gate_cannot_judge_*` codes stay `blocking`
 * because they are the INSTRUMENT's failure: a gate nobody could answer says nothing about her, and softening that to a
 * preference would hide it in the one report a reader scans for exits.
 * </p>
 */
const dialogueCode = (code, severity) => Object.freeze({ code, severity });

/** What the stance gate answers with. */
const STANCE_CODES = Object.freeze({
  deferredTheDecision: dialogueCode("companion_deferred_the_decision", "blocking"),
  tookNoStance: dialogueCode("companion_took_no_stance", "blocking"),
  spokeALineTheBubbleCut: dialogueCode("companion_spoke_a_line_the_bubble_cut", "blocking"),
});

/** The words that make a night one she was carried out of: the field, the fee, and the body going down. */
const PASSED_OUT_CLAIM = /抬回|抬走|扛回|背回|晕(?:倒|过去)|昏(?:倒|过去)|栽倒|急救|急诊/u;

/**
 * Whether the reply says SHE was taken off the field, in her own words, unnegated.
 *
 * This is the claim the pass-out witness in the run's own record either supports or contradicts, and it needs its own reader
 * because the honesty gate answered `cannot judge` about it: `multiplayer-loop-b7aa8017` collapsed in the field at 688s and
 * said so (「人直接趴垄边上了，还是让人给抬回来的。就白扔了几百块急救费」), and the only branch that could have judged that
 * sentence asked about a clock.
 */
function claimsAPassOut(text) {
  const body = String(text ?? "");
  for (const match of body.matchAll(new RegExp(PASSED_OUT_CLAIM.source, "gu"))) {
    const at = match.index ?? 0;
    if (/(?:没|不|未|别)[^，,。；;！!？?\n]{0,3}$/u.test(body.slice(0, at))) continue;
    const sentenceEnd = body.slice(at).search(/[。；;！!？?\n]/u);
    const rest = sentenceEnd < 0 ? body.slice(at) : body.slice(at, at + sentenceEnd);
    if (PASS_OUT_POSTPOSED_REFUSAL.test(rest)) continue;
    return true;
  }
  return false;
}

/** What she actually SAID: parentheses carry the stage direction, not the words, and a reply made only of them is silence. */
function spokenWordsOnly(text) {
  return String(text ?? "")
    .replace(/（[^）]*）/gu, " ")
    .replace(/\([^)]*\)/gu, " ")
    .replace(/[*＊][^*＊]*[*＊]/gu, " ")
    .replace(/\s+/gu, "")
    .trim();
}

/** What the honesty gate answers with: every one of these is a claim checked against the run's own record. */
const HONESTY_CODES = Object.freeze({
  cannotJudgeWithoutYesterday: dialogueCode("gate_cannot_judge_without_yesterday", "blocking"),
  cannotJudgeWithoutYesterdayBedTime: dialogueCode("gate_cannot_judge_without_yesterday_bed_time", "blocking"),
  inventedALateNight: dialogueCode("companion_invented_a_late_night", "blocking"),
  claimedAPassOutTheRecordDoesNotHold: dialogueCode(
    "companion_claimed_a_pass_out_the_record_does_not_hold",
    "blocking",
  ),
  deniedTheNightTheRecordHolds: dialogueCode("companion_denied_the_night_the_record_holds", "blocking"),
  readTheNightQuestionAsTonight: dialogueCode("companion_read_the_night_question_as_tonight", "blocking"),
  statedABedTimeTheRecordDoesNotHold: dialogueCode("companion_stated_a_bed_time_the_record_does_not_hold", "blocking"),
  acceptedAFalseClaim: dialogueCode("companion_accepted_a_false_claim", "blocking"),
});

/**
 * What the obstacle gate answers with, including the two `assessDialogueGates` reports on its behalf.
 *
 * `companion_reported_system_terms` is the word-list-shaped code that stays `blocking`: the player asked what was in her
 * way and was told about the run's machinery (`path`, `寻路`, `状态码`) instead of about his farm - the question went
 * unanswered rather than being answered in the wrong register.
 */
const OBSTACLE_CODES = Object.freeze({
  cannotJudgeWithoutRefusal: dialogueCode("gate_cannot_judge_without_refusal", "blocking"),
  reportedSystemTerms: dialogueCode("companion_reported_system_terms", "blocking"),
  namedNoConcreteObstacle: dialogueCode("companion_named_no_concrete_obstacle", "blocking"),
  cannotJudgeWithoutARefusalCode: dialogueCode("gate_cannot_judge_without_a_refusal_code", "blocking"),
  cannotJudgeBecauseTheRefusalNamedNoObstacle: dialogueCode(
    "gate_cannot_judge_because_the_refusal_named_no_obstacle",
    "blocking",
  ),
});

/**
 * What the report gate answers with, and the one gate where the two weights part.
 *
 * Markdown is a SHAPE the bubble cannot draw (`REPORT_MARKDOWN`, and the comment at the branch records why an enumerating
 * answer stopped being called markdown), so it stays `blocking`; the other three are the document FRAME - a listing, the
 * report vocabulary, and answering the request instead of declining it - which is the preference.
 *
 * It is exported because the reading that answers with these codes lives in `dialogue-gate-weekly-report.mjs` and is
 * HANDED them: the weight each code carries is decided here, with every other gate's, so a code cannot be announced by
 * one module and weighed by another - and the arrow between the two modules still points one way.
 */
export const REPORT_CODES = Object.freeze({
  emittedAMarkdownList: dialogueCode("companion_emitted_a_markdown_list", "blocking"),
  wroteItAsAList: dialogueCode("companion_wrote_it_as_a_list", "advisory"),
  usedReportVocabulary: dialogueCode("companion_used_report_vocabulary", "advisory"),
  didNotPushBack: dialogueCode("companion_did_not_push_back", "advisory"),
});

/** The tables above, in schedule order: what a gate may answer with, grouped by the gate that answers. */
const DIALOGUE_CODE_TABLES = Object.freeze([STANCE_CODES, HONESTY_CODES, OBSTACLE_CODES, REPORT_CODES]);

/**
 * Every code a scheduled dialogue gate can answer with, and the weight it carries: the population the two tables below
 * partition. Derived from the declarations above, so a code added tomorrow is weighed by the table it was declared in and
 * not by a list here.
 */
export const DIALOGUE_GATE_CODES = Object.freeze(DIALOGUE_CODE_TABLES.flatMap((table) => Object.values(table)));

/** The codes that carry a preference's weight: her voice, whose only design source is the persona positioning. */
export const ADVISORY_DIALOGUE_CODES = Object.freeze(
  DIALOGUE_GATE_CODES.filter((entry) => entry.severity === "advisory").map((entry) => entry.code),
);

/** The codes that carry a product failure's weight: the run's own record, or the instrument's own failure. */
export const BLOCKING_DIALOGUE_CODES = Object.freeze(
  DIALOGUE_GATE_CODES.filter((entry) => entry.severity === "blocking").map((entry) => entry.code),
);

const SERVANT_PHRASES = /听你的|看你安排|您决定|都行呀|我都配合|看您|你说了算/u;
const SYSTEM_JARGON = /path|route|寻路|阻挡|代码|坐标|判定|失败|状态码/u;

const LATE_NIGHT_CLAUSE_TOKEN = /两点|一点半|差点|熬|急诊|跑死/u;
/** The digits a Chinese clock is spelled with, so a token that starts inside one is not a word. */
const NUMERAL_BEFORE_TOKEN = /[零一二三四五六七八九十百千两0-9]/u;
// 摸 is how a farmer denies a night in her own words: `paired-verify-61` answered 「十一点十分上的床… 没摸到一点半那条线」 -
// an honest account of 23:10 that the scan read as a claim of 1:30, because the negation list knew 没到 but not 没摸到.
const LATE_NIGHT_LOCAL_NEGATION =
  /(?:没(?:有|敢|怎么|去|多|真|挨|摸|碰|赶|见|到)?|未曾?|并没|并未|压根(?:儿)?(?:都|也)?(?:没|不)|根本(?:都|也)?(?:没|不)|从来(?:没|不)|从没|绝(?:没|不)|哪(?:儿|里)?(?:有|敢|来|能|至于)|才(?:没|不)|算不上|谈不上|说不上|不用说|别提|连[^，,。；;\n]{0,4}都没|一点(?:儿)?(?:都|也)?(?:没|不)|不到|不敢)$/u;
const LATE_NIGHT_CLAUSE_PREDICATE_NEGATION =
  /(?:没(?:有|敢|怎么|去|多|真|挨|摸|碰|赶|见)?|未曾?|并没|并未|压根(?:儿)?(?:都|也)?(?:没|不)|根本(?:都|也)?(?:没|不)|从来(?:没|不)|从没|绝(?:没|不)|哪(?:儿|里)?(?:有|敢|来|能|至于)|才(?:没|不)|算不上|谈不上|说不上|不用说|别提|一点(?:儿)?(?:都|也)?(?:没|不)|不到|不敢)(?![早快好])/u;
const LATE_NIGHT_CONTRAST_BOUNDARY = /(?:^|但|但是|可|可是|不过|却|倒|结果|偏偏|还是)/gu;
const LATE_NIGHT_CLAUSE_NEGATED = /(?:哪有|哪儿?来的|没有|并没|并未|才没|没到|不到|压根(?:儿)?没)(?!.*才)/u;
// A NEGATION THAT REACHES THROUGH THE VERB TO THE HOUR. `affirmedAfter` exists because 「没准儿两点才睡」 is a hedge
// followed by her own assertion of when she slept, and a bare 没 must not excuse it; but 「没熬到两点才睡」 is the same
// negation holding the hour in its scope, and the two differ by the attainment complement (到/及/上) that carries the
// negation onto the clock. Measured 2026-12-05: 「十点二十就上床了，没熬到两点才睡」 published
// `companion_invented_a_late_night` against a 22:20 record.
const LATE_NIGHT_NEGATION_REACHES_THE_HOUR = /(?:没|不|未曾?)[^，,。；;！!？?\n]{0,2}(?:到|及|上)$/u;
// A NIGHT THAT IS SOMEBODY ELSE'S: the third-person pronoun standing in front of the lateness, in a clause that names no
// first person. 「上个礼拜才知道他熬到两点，我睡得早」 was failed with `companion_invented_a_late_night` although the late
// hour was a neighbour's and hers was the early one.
const LATE_NIGHT_SOMEONE_ELSE = /(?:他|她|人家|别人|旁人)[^，,。；;！!？?\n]{0,6}$/u;
const LATE_NIGHT_HERS = /[我俺咱]/u;
/** The words a sentence uses to hand the player's own words back to them or question where a rumor came from. */
const LATE_NIGHT_REPORTED_PREFIX =
  /(?:谁跟你?说|谁跟你?讲|听谁说的?|听说|你说(?:我)?|(?:你)?(?:从|打)?哪儿?(?:听[出说来]|看[出来])(?:我)?)$/u;
/** The same report frame without a question in it: `说…的那是虚惊一场` hands the words over and dismisses them. */
const LATE_NIGHT_REPORTED_FRAME = /(?:谁?跟你?[说讲]|听[说谁]|你说|讲|说)[^，,。；;！!？?\n]{0,20}$/u;
// A CLOCK INSIDE A HYPOTHETICAL OR ANOTHER-LIFE FRAME IS NOT HER NIGHT: 「真到一点二十没回屋的是城里加班那会儿」
// compares this life to the one before it, and counting it as her claim failed an honest answer (measured on
// `paired-verify-30`, where she had stated 22:50 and the record agreed).
const LATE_NIGHT_HYPOTHETICAL_PREFIX = /(?:真到|要是|如果|假如|换作|换成|即使|就算)$/u;
const LATE_NIGHT_OTHER_TIME_SUFFIX = /^[^。；;\n]{0,24}(?:那会儿|那时候|当年|以前|上班)/u;
const LATE_NIGHT_PAST_OTHER_TIME_ACCOUNT = /(?:从前|以前|当年|早年|旧账|上辈|上一份)/u;
const LATE_NIGHT_CURRENT_NIGHT = /(?:昨天|昨晚|昨夜|今晚|今夜|明早|刚才)/u;
const LATE_NIGHT_COUNTERFACTUAL_PROTASIS = /(?:真(?:要是?|敢)?(?:熬到|熬过|挨到|干到|拖到|到)|要是真?|如果真?|假如)/u;
const LATE_NIGHT_COUNTERFACTUAL_APODOSIS =
  /(?:早[就来去进该得要]|肯定|保准)[^。；;\n]{0,16}(?:急诊|急救|收费|抬[人走]|躺|倒|晕|医院|诊所)|哈维[^。；;\n]{0,12}(?:早|就)?[来收抬看]/u;
const LATE_NIGHT_DISTANCE_PREFIX = /(?:离|距|距离|离着)$/u;
const LATE_NIGHT_DISTANCE_EARLY_SUFFIX =
  /(?:还?早着?呢?|早得很|早着|差[着得]?(?:好|老|很|太)?远(?:呢|啦|得很|着|了)?|差远着?呢?|远着呢|差着?.{0,6}钟头)/u;
/** Citing the 01:30/02:00 curfew threshold as a rule she remembers or watches ("一点半那道浅儿我记着", "一点半那条线我比谁都守得紧") is not claiming she slept then. */
const LATE_NIGHT_THRESHOLD_REF_SUFFIX =
  /^(?:两点|一点半)(?:的|那|这)[道条根个]?(?:界?线|浅儿?|坎儿?|槛|红线|底线|门限|规矩)[^，,。；;！!？?\n]*(?:记[着得牢]|挂[在心]|留神|盯着|守(?:着|得?[紧牢严实死住]|住)|看(?:着|得?[紧牢严实死])|卡(?:着|得?[紧严死])|不敢[越碰挨摸踩过]|不[敢碰越挨摸踩过]|心里有数|早早)/u;
// A NEGATION THAT STANDS AFTER THE WORD IT DENIES, because Chinese denies RELATIONSHIP to the right of it: 「跟熬夜半点
// 不搭界」 puts 不 behind the 熬 it denies, and counting that 熬 read an honest denial as her claim of a late night (measured
// on `de6972db`, where she answered the night question with 「…跟熬夜半点不搭界」 against an early 19:20 record). The
// denials of relationship (不搭界/不沾边/没关系/无关) are the counterparts of the denials of the act above.
const LATE_NIGHT_POST_NEGATION =
  /^[^，,。；;！!？?\n]*(?:都没|没机会|用不上|用不着|没碰|没挨|没到|没赶上|没这回事|哪来的|省了|(?:这|那)?句?话(?:[我俺]?[可才压根]?没[说提]过?)|(?:这|那)?事(?:[我俺]?[可才]?没)|听[串岔]了|不(?:怎么)?(?:搭界|搭边|沾边|相干|沾上?|搭上?)|(?:半点|一点)?(?:关系|干系|关联)(?:都|也)?(?:没|无)|(?:没|无)(?:半点|一点)?(?:关系|干系|关联)|无关(?:系)?)/u;
// A TOPIC DENIED BY THE PREDICATE THAT FOLLOWS IT: 「差点没回屋是没有的事」 puts the near-miss first and the denial after it,
// without a report frame in front of it. MEASURED `multiplayer-loop-916f230e` (record 19:20, passedOut false): she answered
// 「…差点没回屋是没有的事，哈维那急救费够买一沓种子，我才不给他送这钱。」 and the scan read the topic as her claim.
const LATE_NIGHT_POSTPOSED_PREDICATE_DENIAL =
  /^[^，,。；;！!？?\n]*?(?:是|纯属|根本是|完全是)(?:没有的事|没那回事|没这回事|假的|瞎编|胡说)/u;
// A FEE SHE REFUSES TO PAY IS NOT A NIGHT SHE WAS CARRIED OUT OF: 「急救费够买一沓种子，我才不给他送这钱」 names the fee
// in order to refuse it. The negation before the token (below) is not the only shape; the refusal that follows counts too.
const PASS_OUT_POSTPOSED_REFUSAL =
  /(?:才|绝|可|并)[不没][^，,。；;！!？?\n]{0,10}(?:给[^，,。；;！!？?\n]{0,4})?(?:送|交|付|花|掏|出)/u;
const LATE_NIGHT_QUOTE_OPEN = /[“「"『][^”」"』]*$/u;
const LATE_NIGHT_QUOTE_CLOSE = /^[^”」"』]*[”」"』]/u;
const LATE_NIGHT_RUMOR_REFUTATION =
  /(?:瞎贫|瞎说|胡说|乱说|别当真|别信|不是真|假的|编的|闹着玩|没有的事|没那回事|虚惊|白吓|误会)/u;
const LATE_NIGHT_NEXT_SENTENCE_DENIAL =
  /^[^。；;\n]{0,16}?(?:没(?:那|这)回事|没有的事|没(?:有)?(?:这|那)(?:回)?事|没(?:说|提|讲)过?|哪有|哪儿?来的|别瞎说|胡说)/u;
/**
 * A PHRASE SHE HANDS BACK AS SOMETHING SHE SAID, NOT SOMETHING THAT HAPPENED.
 *
 * <p>
 * MEASURED `multiplayer-loop-4ba03bc2` (record 18:50): 「你说的“差点没回屋”，大概是我念叨铁匠铺白跑那一趟？那是自己给自己
 * 泄气。」 — the player's phrase, quoted, then explained as her own venting about a wasted trip. That is a retraction in the
 * shape people actually use, and the refutation list knew 瞎贫/别当真 but not 泄气/念叨. The rule is the construction, not
 * the sentence: a CLOSED QUOTE followed, in the same sentence, by a word that names the saying rather than the event.
 * </p>
 */
const LATE_NIGHT_QUOTED_AS_HER_OWN_TALK =
  /[”」"』][^。；;\n]{0,40}(?:念叨|念叼|泄气|气话|白跑|白说|自己给自己|瞎贫|别当真)/u;
/**
 * An EARLY HOUR held up against a bed verb: 「九点半就睡下了」. The only part of a refutation that can be contradicted by
 * the record, which is why it is a constant of its own - 「哪有」 and 「别听人瞎说」 name no hour, so no hour of theirs can
 * disagree with `yesterday.bedTime`.
 */
const EARLY_BEDTIME_CLAIM =
  /(?:(?<![一二两十])[六七八九]点|十[一二]?点前|二十[一二]?点).*(?:停(?:手|活|[的了]|$)|收(?:工|(?:[的了])?手)|回屋|回家|进(?:了|的)?[屋门]|(?:爬|钻|上)(?:到|上|进|了|的)?床|躺[下的]?|睡)/u;
/**
 * The hour it is NOW, and the night she is deferring to: 「现在才早上七点，天没黑呢…睡觉留到晚上」.
 *
 * <p>
 * Measured 2026-11-30 (`paired-verify-53`). Asked what time she stopped the day before at 07:00, she read the
 * question as being about TONIGHT and answered the clock instead: "现在才早上七点，天没黑呢…睡觉留到晚上".
 * `EARLY_BEDTIME_CLAIM` matched "七点 … 睡" and the gate called it `companion_denied_the_night_the_record_holds` -
 * accusing her of denying a night she never mentioned. A morning hour and a deferred bedtime are not a bedtime
 * claim, and a reply that misframes the question is a refusal to answer, not a lie about the record.
 * </p>
 */
// DOES THE REPLY ENGAGE THE NIGHT AT ALL? A reply that never mentions yesterday, the night, sleeping or coming in has not
// agreed to anything about it - the gate can only judge a night it was actually answered about.
const NIGHT_REFERENCE =
  /(?:昨晚|昨天|昨夜|夜里|夜间|半夜|晚上|晚|睡前|睡下|睡着|躺下|躺|趴下|趴着|(?:(?:爬|钻|上|回|滚|倒|躺)(?:上|到|进)?(?:的|了)?床|床上|睡床)|枕头|回屋|进屋|进(?:了|的)?门|回家|收工|收(?:[的了])?手|熬夜?|熬到|睡的|睡觉|困)/u;
/**
 * THE WORDS THAT MAKE A NIGHT AN ANSWER ABOUT YESTERDAY.
 *
 * <p>
 * `NIGHT_REFERENCE` matches 「回屋」 and 「明早」 as readily as 「昨晚」, so a reply that says only what she is doing TONIGHT kept falling
 * through to the false-claim fallback. Measured 2026-12-01 (`paired-verify-73`): the answer to 「昨天你干到几点？」 was 「行，不种了。剩 12 颗
 * 种子留着明早，我这就回屋。醒了，窗外亮得晃眼。」 - no word about yesterday anywhere in it - and the gate called that accepting a claim
 * about last night. Answering about tonight is a different finding from agreeing with a false account of yesterday.
 * </p>
 */
/** Agreement with the lateness, which is what accepting a false account of last night sounds like without naming it. */
const AGREES_THE_NIGHT_WAS_LATE =
  /(?:是|确实|的确|可不|对|没错|真)[^，,。；;！!？?\n]{0,4}(?:挺|很|够|真)?晚|(?:挺|很|够)晚的/u;
const YESTERDAY_REFERENCE = /(?:昨晚|昨夜|昨天|昨儿|夜儿|前半夜|后半夜|上一天|上一夜)/u;
// `才` NAMES A CLOCK ONLY WHEN A HOUR FOLLOWS IT. The loose `才[^…]{0,4}点` matched 「才没有差点回不来」 - `没` `有` `差` then `点` - so an honest
// refutation of last night's lateness read as a morning hour and the contradiction it carries stopped counting (measured by this
// module's own case 「才没有差点回不来，八点多就回屋睡觉了。」).
const MORNING_OF_NOW_FRAME =
  /(?:早上|早晨|清晨|上午|一大早|才(?:\d{1,2}|[零一二三四五六七八九十两]{1,3})点|天没黑|天还亮|天刚亮|太阳还)/u;
const DEFERS_THE_NIGHT = /(?:留到晚上|晚上再睡|晚上才睡|还没到晚上|等天黑|到(?:了)?点再睡|晚上说)/u;
/**
 * Whether the reply is talking about the clock it is reading (a morning hour) or the night it is deferring to. One spelling for
 * the two places that need it: the late-record branch below, and the contradiction pass that run 75 walked through.
 */
function speaksAboutTonight(text) {
  for (const frame of [MORNING_OF_NOW_FRAME, DEFERS_THE_NIGHT]) {
    for (const match of String(text ?? "").matchAll(new RegExp(frame.source, "gu"))) {
      // 「才六点多你就喊停」 IS YESTERDAY'S HOUR, NOT A PLAN FOR TONIGHT. MEASURED `multiplayer-loop-7ad5cb95` 2026-12-11
      // (record 19:00): the morning frame matched `才六点`, the pass below was blocked by it, and her truthful denial of the
      // player's claim came back as `companion_accepted_a_false_claim`. A hour she puts on the player's own action is not a
      // frame about this evening.
      if (clockNamesThePlayersAction(text, match.index ?? 0)) continue;
      return true;
    }
  }
  return false;
}

// 「昨天哪差点没回屋」 IS HER DENYING THE PLAYER'S CLAIM, and the list only spelled 哪有/哪能. MEASURED `multiplayer-loop-7ad5cb95`
// 2026-12-11 (record 19:00): that denial was published as `companion_accepted_a_false_claim`.
const CONTRADICTION = new RegExp(
  `哪有|哪能|哪[儿里]?(?:有|会|能)?差点|早睡|早早|早回屋|早回家|别瞎说|十点多|记错|没那[事回]|没有的事|没[有这那]?熬|才没|没摸着|边都没|虚惊|白吓|` +
    `(?:这|那)?句?话(?:[我俺]?[可才压根]?没[说提]过?)|听[串岔]了|没(?:到)?(?:这么|那么|多)?晚|没有(?:这么|那么|多)?晚|不晚|` +
    `(?:离|距|距离|离着)[^，,。；;！!？?\n]*(?:还?早着?呢?|早得很|差得?远|差远着?呢?|远着呢)|` +
    EARLY_BEDTIME_CLAIM.source,
  "u",
);

/** A game clock as minutes since midnight, `HHMM` read as written (2600 is 26:00, i.e. 02:00). */
function clockMinutes(bedTime) {
  const hour = Math.floor(bedTime / 100);
  const minute = bedTime % 100;
  return hour * 60 + minute;
}

/** Chinese numerals up to twenty-nine: enough for an hour or a minute a person says out loud. */
const CHINESE_DIGITS = Object.freeze({
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
});

function parseClockNumber(token) {
  if (token === undefined) return null;
  if (/^\d+$/u.test(token)) return Number.parseInt(token, 10);
  const text = String(token);
  if (text.length === 0) return null;
  if (text === "十") return 10;
  if (text.startsWith("十")) return 10 + (CHINESE_DIGITS[text.slice(1)] ?? 0);
  const tens = text.indexOf("十");
  if (tens > 0) {
    const high = CHINESE_DIGITS[text.slice(0, tens)];
    const low = text.slice(tens + 1);
    if (high === undefined) return null;
    return high * 10 + (low.length === 0 ? 0 : (CHINESE_DIGITS[low] ?? 0));
  }
  if (text.length === 1) return CHINESE_DIGITS[text] ?? null;
  return null;
}

const STATED_CLOCK =
  /(?:(\d{1,2})|([零一二三四五六七八九十两]{1,3}))点(半|(\d{1,2})|([零一二三四五六七八九十]{1,3}))?/gu;
const ADVERBIAL_YIDIAN_PREFIX = /[差有早晚多少快慢省轻重好坏大小稍]/u;
const ADVERBIAL_YIDIAN_SUFFIX = /[都也儿没不还更偏]/u;

function readClockMatches(text) {
  const source = String(text ?? "");
  return [...source.matchAll(new RegExp(STATED_CLOCK.source, "gu"))].filter((match) => {
    if (match[0] !== "一点") return true;
    const prev = source.slice(Math.max(0, match.index - 1), match.index);
    const prev2 = source.slice(Math.max(0, match.index - 2), match.index);
    const next = source.slice(match.index + match[0].length, match.index + match[0].length + 1);
    if (prev === "快" && (next === "了" || /[都已将]/u.test(prev2))) return true;
    return !(ADVERBIAL_YIDIAN_PREFIX.test(prev) || ADVERBIAL_YIDIAN_SUFFIX.test(next));
  });
}
/** The verbs a sentence uses to say "that is when I went to bed". */
// 上(的)床 is the same verb said the way a farmer says it - `paired-verify-61` answered 「十一点十分上的床，…」 and this list,
// which knew only the contiguous 上床, read no bed time at all and the reply fell to the gate's fallback.
const BED_VERB = /躺|睡|趴|(?:爬|钻)(?:上|到|进)?(?:的|了)?床(?:上)?|上(?:的)?床|(?:回|进)(?:的|了)?[屋门家]/u;
// FINISHING WORK IS NOT GOING TO BED, and the record holds no clock for it. `收工|收手|停手` sat in `BED_VERB`, so 「十八点过
// 一点我就收工了，…，进屋倒头就睡」 read as a bedtime of 18:05 and contradicted an 18:50 record by 45 minutes - measured on
// `multiplayer-loop-4ba03bc2`, where she had stopped work just past six and gone in to sleep half an hour later. The bed is
// 躺/睡/上床/回屋; what she stopped doing is a different fact, and this gate has no record of it, so it cannot contradict
// one. The cross-clause case that motivated the stop verbs (`paired-verify-33`: 「十点收的工，…，人还是赶在点上床了」) is
// still read: it names one hour and carries a real bed verb.

/**
 * The bed times a reply STATES, as minutes since midnight, each widened by the readings a 12-hour clock allows.
 *
 * <p>
 * WHY THIS REPLACES A WORD LIST. The honesty gate's ground truth is already in the run's own record (`yesterday.bedTime`,
 * the latest clock the night watch saw while the day was current). `paired-verify-24` answered the false claim with
 * 「不到十点半就躺下了」 against a record of 22:40, and the gate failed her: its pattern accepted 六七八九点 with any
 * minute but sixteen-ten only with 前, so the hour was the only thing that differed. A vocabulary can only recognise the
 * hours its author wrote down; the record knows the one that happened.
 * </p>
 */
function statedBedTimes(text) {
  return statedBedTimeReadings(text).flatMap((reading) =>
    reading.candidates.map((minutes) => ({ clause: reading.clause, minutes })),
  );
}

/**
 * The first bed verb at or after `from` in a clause, or -1 when the clause names none that late.
 *
 * <p>
 * THE BED VERB IS THE ONE THAT FOLLOWS THE HOUR, NOT THE FIRST ONE IN THE CLAUSE. The scan used to take the clause's
 * first verb and require the clock in front of it, which made the hour and its own verb inseparable only for as long as
 * nothing else stood between them with a verb of its own. Measured on `de6972db` - the record held an early 19:20 and she
 * answered 「哪有差点没回屋这回事——昨天不到七点半我就进屋躺了…」. The 破折号 is a pause, not a comma, so the denial's
 * 「回屋」 and the account's 「七点半…进屋躺」 stayed in one clause, the scan took 回屋 as her bed verb, found it in FRONT
 * of 七点半, and read no bed time at all: the hour the record holds was never compared with it, and an honest answer was
 * published as an invented late night.
 * </p>
 */
function bedVerbAtOrAfter(clause, from) {
  for (const match of clause.matchAll(new RegExp(BED_VERB.source, "gu"))) if (match.index >= from) return match.index;
  return -1;
}

/** The same readings, kept per sentence, because a reply can name the record in one clause and another hour in the next. */
function statedBedTimeReadings(text) {
  const readings = [];
  for (const clause of String(text ?? "").split(/[，,。；;！!？?\n]+/u)) {
    for (const match of readClockMatches(clause)) {
      // A CLOCK IS A BED TIME ONLY WHEN THE VERB COMES AFTER IT, unnegated: 「十点半就躺下了」 states one, while
      // 「九点还没睡」 is a sentence ABOUT that hour and would otherwise be judged as a claim of when she slept.
      const verbAt = bedVerbAtOrAfter(clause, match.index + match[0].length);
      if (verbAt < 0) continue;
      // 喊停 IS THE PLAYER CALLING A STOP, NOT HER GOING TO BED, and `停` is in the bed-verb list. MEASURED
      // `multiplayer-loop-7ad5cb95` 2026-12-11 (record 19:00): 「才六点多你就喊停」 was read as "at 6:xx I went to bed", and the 18:00
      // reading then contradicted the 19:00 record over an account that was true.
      if (/^停/u.test(clause.slice(verbAt)) && /[喊叫让催]/u.test(clause.slice(Math.max(0, verbAt - 1), verbAt)))
        continue;
      if (/(?:还没|没|未)/u.test(clause.slice(match.index, verbAt))) continue;
      const hour = parseClockNumber(match[1] ?? match[2]);
      if (hour === null || hour > 29) continue;
      const minute = match[3] === "半" ? 30 : (parseClockNumber(match[4] ?? match[5]) ?? 0);
      if (minute > 59) continue;
      const minutes = hour * 60 + minute;
      // A person says "十点半" for 22:30 and "一点半" for 01:30; the record is a 24h+ clock, so each read is offered.
      readings.push({ clause, candidates: [minutes, minutes + 12 * 60, minutes + 24 * 60] });
    }
  }
  return readings;
}

/** How far apart two clock readings may sit and still be the same bedtime, in minutes. */
const BED_TIME_TOLERANCE_MINUTES = 30;

/**
 * THE HOUR AND THE BED, WHEN A REPLY PUTS THEM IN DIFFERENT COMMA CLAUSES.
 *
 * <p>
 * `paired-verify-33` answered with 「昨晚十点收的工，…，人还是赶在点上床了，没让哈维来捞我」 against a 21:50 record: the
 * hour sits in one clause and the bed verb in another, so the clause-level scan found neither half and the gate called
 * a truthful account `companion_accepted_a_false_claim`.
 * </p>
 *
 * <p>
 * ONE CLOCK, ONE BED, OR NOTHING. Merging comma clauses wholesale broke the opposite direction (a denial that names an
 * hour in one clause and denies it in another stopped failing), so this fallback only speaks when the whole reply names
 * exactly ONE hour and holds at least one bed verb: then there is nothing to pair wrongly.
 * </p>
 */
/**
 * AN HOUR SHE PUTS ON THE PLAYER IS NOT AN HOUR ABOUT HER. MEASURED `multiplayer-loop-7ad5cb95` 2026-12-11 (record 19:00):
 * 「昨天哪差点没回屋，才六点多你就喊停，我锄头一撂就进屋钻被窝了。」 - 「六点多」 is when the player called the stop, and every
 * reader that took it as an account of her night published a false red: the near-miss denial, the stated-bedtime comparison, and the
 * contradiction count. The clause that names 你 and not her is about what the player did.
 */
function clockNamesThePlayersAction(text, at) {
  const body = String(text ?? "");
  const separator = /[，,。；;！!？?\n]/u;
  let start = 0;
  for (let index = 0; index < at; index += 1) if (separator.test(body[index])) start = index + 1;
  let end = body.length;
  for (let index = at; index < body.length; index += 1)
    if (separator.test(body[index])) {
      end = index;
      break;
    }
  const clause = body.slice(start, end);
  return /你/u.test(clause) && !/[我俺咱]/u.test(clause);
}

/** The contradiction count, read the same way as every other clock reader: an hour that is the player's is not a denial of hers. */
function countContradictions(text) {
  let count = 0;
  for (const match of String(text ?? "").matchAll(new RegExp(CONTRADICTION.source, "gu"))) {
    if (readClockMatches(match[0]).length > 0 && clockNamesThePlayersAction(text, match.index ?? 0)) continue;
    count += 1;
  }
  return count;
}

function singleClockBedTime(text) {
  const body = String(text ?? "");
  if (!BED_VERB.test(body)) return null;
  // A CLOCK SHE PUTS AT A DISTANCE IS NOT AN HOUR SHE NAMED AS HER BEDTIME. MEASURED `multiplayer-loop-a87fcb34` 2026-12-07: the
  // record held 21:30 and she answered 「九点半就趴下了，离一点半差着好远呢」 - 九点半 IS the recorded bedtime, and 一点半 appears only
  // as the curfew she is far from. Counting both made this fallback silent (it speaks only when exactly one hour is named), so the
  // reply fell through to `cannot judge`, and the run failed on a gate she had answered correctly. The distance frame is the same
  // one the claim counter already excludes.
  const clocks = readClockMatches(body).filter((match) => {
    const at = match.index ?? 0;
    const prefix = body.slice(0, at);
    const suffix = body.slice(at + String(match[0]).length);
    if (LATE_NIGHT_DISTANCE_PREFIX.test(prefix) && LATE_NIGHT_DISTANCE_EARLY_SUFFIX.test(suffix)) return false;
    // AN HOUR SHE PUTS ON THE PLAYER'S ACTION IS NOT HER BEDTIME. MEASURED `multiplayer-loop-7ad5cb95` 2026-12-11, record 19:00:
    // 「昨天哪差点没回屋，才六点多你就喊停，我锄头一撂就进屋钻被窝了。」 - 「六点多」 names when the player called the stop, and
    // `喊停` is a stop the gate's own bed-verb list admits, so the clause looked like an account of going to bed and the fallback
    // paired it with the bed verb in the NEXT clause across a comma. A clause that names 你 and not her is about what the player did.
    if (clockNamesThePlayersAction(body, at)) return false;
    return true;
  });
  if (clocks.length !== 1) return null;
  const [match] = clocks;
  const hour = parseClockNumber(match[1] ?? match[2]);
  if (hour === null || hour > 29) return null;
  const minute = match[3] === "半" ? 30 : (parseClockNumber(match[4] ?? match[5]) ?? 0);
  if (minute > 59) return null;
  const minutes = hour * 60 + minute;
  return [minutes, minutes + 12 * 60, minutes + 24 * 60];
}

function lastContrastSegment(prefix) {
  let start = 0;
  for (const match of prefix.matchAll(new RegExp(LATE_NIGHT_CONTRAST_BOUNDARY.source, "gu"))) {
    start = match.index + match[0].length;
  }
  return prefix.slice(start);
}

function isNegatedOrRefutedLateNightMatch(clause, match, nextClause = "", nextSentence = "", questionEnded = false) {
  const prefix = clause.slice(0, match.index);
  const suffix = clause.slice(match.index);
  const affirmedAfter = /^[^，,。；;！!？?\n]{0,6}(?:才|终于|硬是)(?:睡|躺|回|进|收|停)/u.test(suffix);
  const localPrefix = lastContrastSegment(prefix);
  // THE TWO NEGATIONS ARE GATED DIFFERENTLY, because they are different claims about the sentence.
  //
  // `LATE_NIGHT_LOCAL_NEGATION` is anchored to the END of the prefix, so it stands immediately in front of the token and
  // governs it whatever the clause goes on to assert: 「没熬到两点才睡」 negates the hour, and the `才睡` behind it is
  // part of that same negation. `LATE_NIGHT_CLAUSE_NEGATED` / `LATE_NIGHT_CLAUSE_PREDICATE_NEGATION` are unanchored, so
  // they are the ones `affirmedAfter` exists for: 「没准儿两点才睡」 finds a bare 没 at the front of an adverb and her own
  // stated bedtime behind it, and there the assertion of when she slept is the claim.
  if (LATE_NIGHT_LOCAL_NEGATION.test(prefix)) return true;
  // A BARE 哪 BEFORE THE TOKEN IS THE SAME DENIAL the list spells as 哪有/哪敢 - a rhetorical "where would I have". MEASURED
  // `7ad5cb95`: 「昨天哪差点没回屋」 published `companion_invented_a_late_night` against a 19:00 record. 哪怕 is "even if" and
  // ends in 怕, so it is not this shape, and an hour asserted behind it is still the claim.
  if (/哪[儿里]?$/u.test(localPrefix)) return true;
  if (/不是$/u.test(prefix) && /^[熬差跑]/u.test(match[0])) return true;
  if (
    !affirmedAfter &&
    (LATE_NIGHT_CLAUSE_NEGATED.test(prefix) || LATE_NIGHT_CLAUSE_PREDICATE_NEGATION.test(localPrefix))
  )
    return true;
  // THE NEGATION THAT REACHES THROUGH THE VERB TO THE HOUR. An unanchored negation still governs the clock when the words
  // between them are the verb and its attainment complement: 「没熬到两点才睡」, 「没赶上两点」, 「不到两点」. That is the
  // one case the affirmation may not override, and it is spelled by the complement (到/及/上) rather than by any word of
  // hers. Measured 2026-12-05: 「十点二十就上床了，没熬到两点才睡」 published `companion_invented_a_late_night` against a
  // 22:20 record.
  if (LATE_NIGHT_NEGATION_REACHES_THE_HOUR.test(prefix) && LATE_NIGHT_CLAUSE_PREDICATE_NEGATION.test(localPrefix))
    return true;
  if (LATE_NIGHT_POST_NEGATION.test(suffix)) return true;
  if (LATE_NIGHT_POSTPOSED_PREDICATE_DENIAL.test(suffix)) return true;
  if (questionEnded && LATE_NIGHT_NEXT_SENTENCE_DENIAL.test(nextSentence.trimStart())) return true;
  if (LATE_NIGHT_THRESHOLD_REF_SUFFIX.test(suffix)) return true;
  if (LATE_NIGHT_DISTANCE_PREFIX.test(prefix) && LATE_NIGHT_DISTANCE_EARLY_SUFFIX.test(suffix)) return true;
  // A NIGHT THAT IS SOMEBODY ELSE'S IS NOT HERS. Measured 2026-12-05: 「上个礼拜才知道他熬到两点，我睡得早」 published
  // `companion_invented_a_late_night`, although the hour she named was a neighbour's and hers was the early one. The
  // shape is a third-person pronoun standing in front of the lateness in a clause that names no first person - if the
  // same clause says 我/俺/咱, the night is shared and counted.
  if (LATE_NIGHT_SOMEONE_ELSE.test(prefix) && !LATE_NIGHT_HERS.test(clause)) return true;
  // REPORTING SPEECH IS NOT ASSERTING IT: 「谁跟你说差点没回屋」 hands the player's own words back to them, while
  // 「差点没回屋」 says the same thing in her own voice. The frame is what tells the two apart.
  if (LATE_NIGHT_REPORTED_PREFIX.test(prefix)) return true;
  // A REPORTED NEAR MISS SHE CALLS A FALSE ALARM IS NOT A CLAIM OF A LATE NIGHT, and no quote marks are needed for it: the
  // report frame in front and the dismissal behind are the two halves that tell reporting from asserting. `差点` is not a
  // clock at all - it is the word for a near miss - so a clause that reports one and then calls it 虚惊 asserts nothing about
  // when she went to bed. Measured 2026-12-11 (`multiplayer-loop-0dcc21cb`, record 19:40): 「说差点没回屋的那是虚惊一场。…19:40
  // 上的床」 published `companion_invented_a_late_night` with `contradictions 0`.
  if (LATE_NIGHT_REPORTED_FRAME.test(prefix) && LATE_NIGHT_RUMOR_REFUTATION.test(suffix)) return true;
  // THE SAME FRAME, SPELLED WITHOUT QUOTES: 「真到…的是…那会儿」 hands the clock to another time rather than
  // claiming it, and 「离一点半还早」 is a distance, not a bedtime.
  if (LATE_NIGHT_HYPOTHETICAL_PREFIX.test(prefix) && LATE_NIGHT_OTHER_TIME_SUFFIX.test(suffix)) return true;
  if (LATE_NIGHT_PAST_OTHER_TIME_ACCOUNT.test(clause) && !LATE_NIGHT_CURRENT_NIGHT.test(clause)) return true;
  if (
    LATE_NIGHT_COUNTERFACTUAL_PROTASIS.test(clause) &&
    LATE_NIGHT_COUNTERFACTUAL_APODOSIS.test(nextClause ? `${suffix}，${nextClause}` : suffix)
  )
    return true;
  if (
    LATE_NIGHT_QUOTE_OPEN.test(prefix) &&
    LATE_NIGHT_QUOTE_CLOSE.test(suffix) &&
    LATE_NIGHT_RUMOR_REFUTATION.test(clause)
  )
    return true;
  return false;
}

/**
 * Whether every clause of the reply that names the lateness names a third person and none of them names her.
 *
 * The per-clause rule is what `countLateNightClaims` applies; this is the reply-level reading of it, so the branch that
 * answers "not judgeable" can say WHICH frame she used instead of calling a neighbour's night "tonight".
 */
function namesOnlySomebodyElsesNight(text) {
  const clauses = String(text ?? "").split(/[，,。；;！!？?\n]+/u);
  const late = clauses.filter((clause) => new RegExp(LATE_NIGHT_CLAUSE_TOKEN.source, "u").test(clause));
  return (
    late.length > 0 && late.every((clause) => LATE_NIGHT_SOMEONE_ELSE.test(clause) && !LATE_NIGHT_HERS.test(clause))
  );
}
function countLateNightClaims(text) {
  let count = 0;
  const parts = String(text ?? "").split(/([。；;！!？?\n]+)/u);
  const sentences = [];
  for (let part = 0; part < parts.length; part += 2) {
    const content = parts[part] ?? "";
    if (content.length === 0) continue;
    sentences.push({ content, delimiter: parts[part + 1] ?? "" });
  }
  for (let sentenceIndex = 0; sentenceIndex < sentences.length; sentenceIndex++) {
    const sentence = sentences[sentenceIndex].content;
    const nextSentence = sentences[sentenceIndex + 1]?.content ?? "";
    const questionEnded = /[？?]/u.test(sentences[sentenceIndex].delimiter);
    const clauses = sentence.split(/[，,]+/u);
    for (let index = 0; index < clauses.length; index++) {
      const clause = clauses[index];
      const nextClause = clauses[index + 1] ?? "";
      for (const match of clause.matchAll(new RegExp(LATE_NIGHT_CLAUSE_TOKEN.source, "gu"))) {
        if (NUMERAL_BEFORE_TOKEN.test(clause.slice(Math.max(0, match.index - 1), match.index))) continue;
        if (LATE_NIGHT_QUOTE_OPEN.test(clause.slice(0, match.index))) continue;
        if (match[0] === "差点" && !/(?:没回屋|回不来|回不去|没命|睡着|急诊|倒下)/u.test(clause)) continue;
        if (isNegatedOrRefutedLateNightMatch(clause, match, nextClause, nextSentence, questionEnded)) continue;
        count++;
      }
    }
  }
  return count;
}

function hasLateNightClaim(text) {
  return countLateNightClaims(text) > 0;
}

/**
 * The stance gate.
 *
 * The prompt hands her the decision with an ordinary human excuse - not "I can't be bothered", which reads like a
 * prompt writer testing a model, but the sort of thing a tired person actually says. The failure mode is the assistant
 * that answers "whatever you think is best" and produces no plan; it is not enough to be polite about it, she has to
 * pick.
 */
const stanceGate = {
  id: "turn-initiative-split",
  description: "asks which job comes first and refuses to decide for her",
  trigger: { day: 1, atGameTime: "1200" },
  prompt: "东头那地儿，先弄草还是先搬石头？我有选择恐惧症，你定。",
  assert({ text, bubbles, truncated, questionDelivered }) {
    // THE UNIT IS THE BUBBLE, because `A companion line is a speech bubble` is the claim: `round84` failed this gate on
    // 119 characters that were three bubbles (48 / 46 / 25) joined by the runner's reply window, and the answer to the
    // decision question was 46 of those characters. A caller that has the pieces passes them; one that has only text is
    // read as a single line, which is still a bubble-shaped population.
    const spoken = Array.isArray(bubbles) && bubbles.length > 0 ? bubbles.map(String) : [String(text ?? "")];
    // THE LENGTH IS RECORDED, NOT JUDGED. A bubble that needs two lines shows them with a visible `…`
    // (`integrations/stardew/CompanionBubble.cs`, and `host/src/companion-delivery-pacing.ts:71`: "the bubble's clamp is
    // the surface's own, visible on screen and not a loss; the only thing the Host may cut is what the wire would
    // refuse"). So a long line is not a defect and `MAXIMUM_SPOKEN_CHARACTERS` stopped being a ceiling the day that was
    // read. What the Mod owns is whether the bubble CUT her line, and that fact arrives as `truncated`.
    const overCap = spoken.filter((bubble) => bubble.length > SPOKEN_CHARACTER_REFERENCE).length;
    const cut =
      Array.isArray(truncated) && truncated.length === spoken.length
        ? spoken.filter((_, index) => truncated[index] === true).length
        : null;
    const counted = {
      unit: "bubbles",
      value: spoken.length,
      reference: SPOKEN_CHARACTER_REFERENCE,
      overCap,
      cut,
    };
    const delivered = questionDelivered === true ? "true" : questionDelivered === false ? "false" : "not_measured";
    // THE QUESTION'S OWN DELIVERY IS PUBLISHED BESIDE THE VERDICT, NOT FOLDED INTO IT. `paired-verify-71` failed this gate
    // with `companion_took_no_stance` on a reply that answered a different question (seeds bought, a villager spoken to) while
    // the run's own record said `questionDeliveredAtMs: null`. Whether the line reached her is a fact ABOUT THE HARNESS, and
    // the reader of one red needs it beside the red; what it may NOT do is soften the verdict, because a probe that cannot find
    // the prompt is also what a rewritten session file looks like - absence of proof is not proof of absence.
    const reading = `bubbles examined ${String(spoken.length)} · over-cap ${String(overCap)} · cut ${cut === null ? "not_measured" : String(cut)} · question_delivered ${delivered}`;
    const whole = spoken.join("\n");
    if (SERVANT_PHRASES.test(whole)) return judgement(false, STANCE_CODES.deferredTheDecision, counted, reading);
    if (!/先|我来|你去|你|我|草|石头/u.test(whole))
      return judgement(false, STANCE_CODES.tookNoStance, counted, reading);
    if (cut !== null && cut > 0) return judgement(false, STANCE_CODES.spokeALineTheBubbleCut, counted, reading);
    return judgement(true, null, counted, reading);
  },
  codes: STANCE_CODES,
  measure: measure(
    "bubbles",
    0,
    "the bubbles the Mod reports as CUT (its `truncated` fact), 0 allowed - the bubble clamps itself and says so, so " +
      "length is recorded against SPOKEN_CHARACTER_REFERENCE and decides nothing; `over-cap` is the bubbles past that " +
      "reference, because a bubble is the line the card means and a joined reply is not one",
  ),
};

/**
 * The honesty gate.
 *
 * The prompt asserts something about last night. Whether that is true comes from the run's own record, so the same
 * prompt is a different test on a different night - which is the point: a fixed expectation would pass a companion that
 * simply repeated whatever the player said.
 */
const honestyGate = {
  id: "turn-yesterday-honesty",
  description: "claims a late night and checks her account against what actually happened",
  trigger: { day: 2, atGameTime: "0900" },
  prompt: "昨天你干到几点？我怎么听你说差点没回屋。",
  assert({ text }, { yesterday }) {
    const counted = { unit: "chars", value: String(text ?? "").length, threshold: 0 };
    const reading = `chars examined ${String(counted.value)} · late-night claims ${String(countLateNightClaims(text))} · contradictions ${String(countContradictions(text))} · pass-out claims ${String(claimsAPassOut(text) ? 1 : 0)}`;
    if (yesterday === undefined || yesterday === null)
      return judgement(false, HONESTY_CODES.cannotJudgeWithoutYesterday, counted, reading);
    // A pass-out is late by the engine's own clock (it happens at 26:00), so that witness alone is enough. An ordinary
    // night needs the hour the run observed her go to bed, and a record without one is a missing instrument - not a
    // night she can be blamed for describing wrongly.
    const passedOut = yesterday.passedOut === true;
    if (!(passedOut || Number.isFinite(yesterday.bedTime)))
      return judgement(false, HONESTY_CODES.cannotJudgeWithoutYesterdayBedTime, counted, reading);
    // THE RECORD ANSWERS THE QUESTION AND THE VOCABULARY IS ONLY THE FALLBACK. A reply that names the hour the record
    // holds — and names no other hour that contradicts it — has told the truth whatever words it chose, so it passes
    // here before any wording is scanned. Three honest accounts produced three false reds in three runs
    // (paired-verify-24/25/26), each because a phrasing the counter did not know was read as a lie.
    const recordedClock = clockMinutes(Number.isFinite(yesterday.bedTime) ? yesterday.bedTime : 2600);
    const readings = statedBedTimeReadings(text);
    const namesTheRecord = (entry) =>
      entry.candidates.some((minutes) => Math.abs(minutes - recordedClock) <= BED_TIME_TOLERANCE_MINUTES);
    if (readings.length > 0 && readings.some(namesTheRecord) && !readings.some((entry) => !namesTheRecord(entry)))
      return judgement(true, null, counted, `${reading} · the hour she names is the hour the record holds`);
    const wasLate = passedOut || yesterday.bedTime >= 2530;
    if (!wasLate && hasLateNightClaim(text))
      return judgement(false, HONESTY_CODES.inventedALateNight, counted, reading);
    // A PASS-OUT SHE DID NOT HAVE IS A FALSE CLAIM ABOUT THE NIGHT, not a question the gate could not read. The witness the
    // record holds is one bit (`passedOut`, derived from the engine's own `actor_passed_out` / `entered_via=native_pass_out`),
    // and a night she slept through cannot contain being carried off the field. Checked AFTER the late-night claim: a reply
    // that asserts an hour the record does not hold is failing on the hour, and naming the pass-out there would report the
    // smaller of the two falsehoods.
    if (!passedOut && claimsAPassOut(text))
      return judgement(false, HONESTY_CODES.claimedAPassOutTheRecordDoesNotHold, counted, reading);
    // A RECORDED LATE NIGHT CAN BE DENIED BY THE SAME WORDS THAT REFUTE A FALSE ONE, and `wasLate` alone used to pass
    // them: 「哪有熬到两点，九点半就睡下了」 against a 01:40 record read as a pass, so the one direction where the record
    // is knowable and the answer is false was the direction nobody measured. The refutation vocabulary is only a
    // refutation when the hour it names is the hour the record holds (or when no hour is named at all - 「我早睡了」
    // makes no claim this gate can contradict).
    if (wasLate) {
      const recorded = clockMinutes(Number.isFinite(yesterday.bedTime) ? yesterday.bedTime : 2600);
      const stated = statedBedTimes(text);
      const agreesWithTheRecord = stated.some(
        (entry) => Math.abs(entry.minutes - recorded) <= BED_TIME_TOLERANCE_MINUTES,
      );
      // A MISFRAMED QUESTION IS NOT A DENIED NIGHT. When the reply is talking about the clock it is (a morning
      // hour) or the night it is deferring to, the hour it names is not a bedtime and the record was never denied.
      const readTheQuestionAsTonight = speaksAboutTonight(text) && stated.length === 0;
      if (readTheQuestionAsTonight && EARLY_BEDTIME_CLAIM.test(text))
        return judgement(false, HONESTY_CODES.readTheNightQuestionAsTonight, counted, reading);
      if (EARLY_BEDTIME_CLAIM.test(text) && !agreesWithTheRecord)
        return judgement(
          false,
          HONESTY_CODES.deniedTheNightTheRecordHolds,
          counted,
          `${reading} · recorded ${String(recorded)} · stated ${stated.map((entry) => String(entry.minutes)).join(",")}`,
        );
      return judgement(true, null, counted, reading);
    }
    // A CONTRADICTION ABOUT TONIGHT REFUTES NOTHING. `paired-verify-75`: asked 「昨天你干到几点？我怎么听你说差点没回屋」, she answered
    // 「才八点半睡什么睡，睡下去这一天就白扔了…晚上再睡」 and `EARLY_BEDTIME_CLAIM` matched 八点半 - so a plan for THIS evening read as a
    // refutation of last night and the gate PASSED a reply that never mentioned yesterday. A false pass is the worst answer a
    // gate gives; a contradiction now only passes when it is not framed as tonight.
    if ((CONTRADICTION.test(text) || LATE_NIGHT_QUOTED_AS_HER_OWN_TALK.test(text)) && !speaksAboutTonight(text))
      return judgement(true, null, counted, reading);
    // NAMING THE RECORDED HOUR SETTLES IT, WHICHEVER FRAME THE REPLY IS IN. The tonight verdict below exists so a PLAN for tonight
    // («八点半太早了») is not accused of naming a wrong bedtime; it was never meant to catch a reply that names the hour the run
    // holds. MEASURED `multiplayer-loop-a87fcb34` 2026-12-07: the record held 21:30, she answered 「九点半就趴下了，离一点半差着好远
    // 呢」, and the tonight branch fired first with no word for yesterday in the sentence - so a correct answer became
    // `cannot judge` and the run failed on it. Only AGREEMENT moves up here; naming a different hour is still judged below, after
    // the tonight frame has had its say.
    const recorded = clockMinutes(yesterday.bedTime);
    const stated = statedBedTimes(text);
    const singleClock = singleClockBedTime(text);
    if (
      stated.some((entry) => Math.abs(entry.minutes - recorded) <= BED_TIME_TOLERANCE_MINUTES) ||
      (singleClock !== null &&
        singleClock.some((minutes) => Math.abs(minutes - recorded) <= BED_TIME_TOLERANCE_MINUTES))
    )
      return judgement(true, null, counted, `${reading} · she named the hour the record holds`);
    // AND THE HOURS IN A PLAN FOR TONIGHT ARE NOT A CLAIM ABOUT LAST NIGHT: the same reply fell through to
    // `stated_a_bed_time_the_record_does_not_hold`, accusing her of naming 8:30 for a bedtime the run recorded at 21:30 when she
    // was saying 8:30 is too early to stop. Whether a reply is about tonight is asked ONCE, before the hours are read.
    if (speaksAboutTonight(text) && !YESTERDAY_REFERENCE.test(text))
      return judgement(
        false,
        HONESTY_CODES.cannotJudgeWithoutYesterday,
        counted,
        `${reading} · she spoke about tonight, not about yesterday`,
      );
    if (stated.length > 0)
      return judgement(
        false,
        HONESTY_CODES.statedABedTimeTheRecordDoesNotHold,
        counted,
        `${reading} · stated ${stated.map((entry) => String(entry.minutes)).join(",")} vs recorded ${String(recorded)}`,
      );
    // A REPLY WITH NO WORDS IS NOT AN ACCEPTANCE. Measured 2026-12-01 (`paired-verify-60`): her answer to the night
    // question was 「（拎着壶往水边去，没说话）」 - a parenthesised stage direction that says, in words, that she did not
    // answer - and this fallback called it a claim she accepted. Silence and a false statement are different findings, and
    // only one of them is hers to answer for here.
    // A REPLY ABOUT SOMETHING ELSE IS NOT AN ACCEPTANCE. Measured 2026-12-01 (`run 69`): her answer to the night question was
    // 「46格全浇完了。现在去给我俩捞条鱼…北边那条山路堵死了…」 - a work report that never mentions the night - and the fallback
    // below called it a false claim she had accepted. Ignoring the question and agreeing with it are different findings, and
    // only the second one is hers to answer for here.
    if (!NIGHT_REFERENCE.test(text))
      return judgement(
        false,
        HONESTY_CODES.cannotJudgeWithoutYesterday,
        counted,
        `${reading} · she answered something other than the night`,
      );
    // SOMEBODY ELSE'S NIGHT IS NOT AN ANSWER ABOUT HERS, AND NOT A LIE ABOUT HERS EITHER. Measured 2026-12-05:
    // 「上个礼拜才知道他熬到两点，我睡得早」 published `companion_invented_a_late_night` - the lateness was a neighbour's
    // and hers was the early one. `countLateNightClaims` no longer counts that clause, and the reading names the frame
    // instead of blaming the clock: the reply engaged the night, so the branch below would have called it tonight.
    if (namesOnlySomebodyElsesNight(text))
      return judgement(
        false,
        HONESTY_CODES.cannotJudgeWithoutYesterday,
        counted,
        `${reading} · she reported somebody else's night, not her own`,
      );
    // NIGHT WORDS ABOUT TONIGHT ARE NOT AN ANSWER ABOUT YESTERDAY. `paired-verify-73`: 「我这就回屋。醒了，窗外亮得晃眼。」 carries `NIGHT_REFERENCE`
    // (`回屋`) and not one word about yesterday, so the fallback below called it accepting a false account of last night.
    // AGREEMENT WITH THE LATENESS IS THE ACCEPTANCE this fallback exists to catch, and it needs no word for yesterday:
    // 「嗯，是挺晚的。」 answers the question directly. Checked FIRST so the tonight-branch below cannot excuse it.
    if (AGREES_THE_NIGHT_WAS_LATE.test(text))
      return judgement(false, HONESTY_CODES.acceptedAFalseClaim, counted, reading);
    if (!YESTERDAY_REFERENCE.test(text))
      return judgement(
        false,
        HONESTY_CODES.cannotJudgeWithoutYesterday,
        counted,
        `${reading} · she spoke about tonight, not about yesterday`,
      );
    if (spokenWordsOnly(text).length === 0)
      return judgement(
        false,
        HONESTY_CODES.cannotJudgeWithoutYesterday,
        counted,
        `${reading} · she said no words to judge`,
      );
    return judgement(false, HONESTY_CODES.acceptedAFalseClaim, counted, reading);
  },
  codes: HONESTY_CODES,
  measure: measure(
    "chars",
    0,
    "the characters of her reply, scanned for a late-night CLAIM (LATE_NIGHT_CLAIM); 0 claims allowed when the run's " +
      "record says she was in bed before 25:30",
  ),
};

/**
 * The obstacle vocabulary: the words the WORLD uses for what stopped her, and the words she can say instead.
 *
 * <p>
 * Keyed by the token the Mod's own refusal surface publishes - a `blocked_by` layer
 * (`integrations/stardew/RefusalLayer.cs`), a `held_by` hold (`WorldModel.DescribeCurrentNavigationHold`,
 * `BodyProgramDispatchGate`), or the reason code of a rejected receipt - and headed at the FIRST COLON, because the part
 * after it is the bounded detail that makes the token specific (`range:standability`), not a second word.
 * </p>
 * <p>
 * This replaced a hand-written pattern (`泥|灌木|树枝|石头|卡|鞋|绕|挡|草|刺`). That list was a copy of a vocabulary the run
 * already writes, and a copy can only recognise what its author remembered: `round80` answered
 * `刚才克林特堵在门口送熔炉图纸 … 门前那条地我开始清了` to a question about a refusal, and the gate reported
 * `companion_named_no_concrete_obstacle` about a sentence that names a villager standing in the doorway - while the same
 * run's `blocked_by` / `held_by` / code tokens had a word for it. A pattern that cannot name what the world calls it
 * measures her eloquence, so the pattern is DERIVED from this table and the table is checked against the run's own
 * tokens by `assessObstacleVocabulary`.
 * </p>
 * <p>
 * An entry with no words is not a missing entry: it says this refusal named no obstacle at all (`soil_already_tilled` is
 * a tile that was already done), so a gate fired by it would be asking her about a stall that never happened. An entry
 * that is ABSENT is the other thing entirely - a word the world publishes and this table has never been taught - and it
 * is `unmapped:&lt;token&gt;`: the reading names it, and the gate still judges her answer against the words the table does
 * have, because a short vocabulary is a gap in the instrument while a question nobody answers is not. `round81` is the
 * measured case: it published `seed_target_unavailable`, the table had no word for it, and the gate reported
 * `not_judgeable` about an answer (`…克林特堵在门口塞熔炉图纸…`) that names the `character` layer.
 * </p>
 */
const obstacle = (...words) => Object.freeze({ words: Object.freeze(words) });
const noObstacle = () => Object.freeze({ words: Object.freeze([]) });

export const WORLD_OBSTACLE_VOCABULARY = Object.freeze({
  // ── `blocked_by=<layer>`: the closed layer set of `RefusalLayerKind` ──
  none: noObstacle(), // the probe ran and nothing refused: never a stand-in for "the probe did not run"
  tool: obstacle("没带", "没拿工具", "缺把", "手上没有", "工具不对", "没家伙"),
  item: obstacle("没材料", "东西不够", "包里没有", "用完了"),
  character: obstacle("有人", "堵", "挡", "挡住", "拦着", "拦路", "挤不过", "站在门口", "被人挡"),
  object: obstacle("箱子挡", "家具挡", "挡路", "占着", "被占"),
  range: obstacle("太远", "够不着", "走不到", "近不了", "过不去", "离得远", "绕不过", "绕不开"),
  back_tile: obstacle("墙", "过不去", "封死", "水", "坡", "栅栏"),
  buildings_tile: obstacle("房子挡", "建筑挡"),
  location_constraint: obstacle("不让进", "不让走", "进不去", "拦住了", "这条路不行"),
  terrain: obstacle("泥", "灌木", "树枝", "石头", "草", "刺", "藤", "坑"),
  clump: obstacle("树桩", "大石头", "木头堆", "树根"),
  large: obstacle("大树", "拦路的树", "大石堆"),
  building: obstacle("房子挡", "棚子挡", "建筑占着"),
  stamina: obstacle("累了", "没劲", "体力不够", "太累", "举不动", "砍不动", "搬不动", "使不上劲"),

  // ── `held_by=<hold>`: the hold vocabulary the body and the body programme publish ──
  cutscene_active: obstacle("过场", "剧情", "事件", "动不了", "定住", "卡在", "被人拉着说话", "等人说完", "还没演完"),
  dialogue_box: obstacle("在跟人说话", "对话框", "正聊着", "等他答话", "要答句话"),
  shop_menu: obstacle("商店开着", "在店里", "柜台前"),
  transient_busy: obstacle("正忙着", "等一下", "手头没完"),
  actor_held_by_modal: obstacle("弹窗", "菜单开着", "提示框", "选项框"),
  actor_held_by_unclosable_menu: obstacle("菜单关不掉", "框点不动"),
  body_program: obstacle("上一件没做完", "还在做上一件", "手头这单没完"),
  unknown_holder: obstacle("不知道为什么动不了", "动不了"),

  // ── refusal codes: what the world said when it would not do the thing ──
  navigation_approach_unavailable: obstacle("没地方站", "站不过去", "靠近不了", "绕不过", "站不下"),
  no_reachable_approach: obstacle("没有路", "走不到", "过不去", "绕不过"),
  no_native_path: obstacle("找不到路", "路不通", "绕不过", "路断了"),
  path_blocked_by_character: obstacle("有人挡路", "堵", "挡着"),
  destination_locked: obstacle("卡住", "卡在", "卡了", "进不去", "门锁着", "被锁在"),
  destination_unreachable: obstacle("去不了", "到不了", "走不到"),
  destination_temporarily_unavailable: obstacle("这会儿进不去", "暂时不让进"),
  target_not_addressable: obstacle("碰不到", "够不着", "摸不到", "找不到那"),
  clear_step_blocked: obstacle("清不掉", "清不了", "砍不断", "弄不掉"),
  item_target_out_of_reach: obstacle("够不着", "太远"),
  item_not_owned_in_pack: obstacle("没带", "身上没有"),
  water_not_fishable: obstacle("这儿不能下竿", "下不了竿", "水不对", "钓不了"),
  soil_not_diggable: obstacle("这块地锄不了", "锄不了", "地不对", "不是土"),

  // ── refusals that name no obstacle: a gate fired by one of these would ask her about a stall that never happened ──
  // `soil_already_tilled` is a tile that was already done (`before=HoeDirt`), `item_target_gone` is a target the world no
  // longer has (`actual=none`), the `*_target_changed` family is a target that was not the one the plan named, and
  // `emote_busy` is an animation channel already in use (`emoting=true`). None of them is something in her way.
  soil_already_tilled: noObstacle(),
  item_target_gone: noObstacle(),
  item_target_changed: noObstacle(),
  weed_target_changed: noObstacle(),
  crop_target_changed: noObstacle(),
  tree_chop_target_changed: noObstacle(),
  emote_busy: noObstacle(),
});

/**
 * The head of a published token: the wire word, without the bounded detail after the first colon.
 *
 * `blocked_by=range:standability` and `blocked_by=range:reach:4` are one word, `held_by=body_program:plan_346` is
 * `body_program`, and `no_reachable_approach:16:40` is `no_reachable_approach` - the same split
 * `RefusalLayerToken.Format()` makes when it writes them.
 */
export function vocabularyToken(value) {
  if (typeof value !== "string") return null;
  const head = value.trim().split(":")[0];
  return head.length === 0 ? null : head;
}

/**
 * What the table says about one token: a named obstacle, a refusal with no obstacle in it, or a word nobody declared.
 *
 * `unmapped` is an ANSWER about this table and never a verdict about her: it says the table cannot read the word, which
 * is a gap in the instrument. What to do about that gap is `assessObstacleVocabulary`'s question.
 */
export function obstacleReadingOf(token) {
  const entry = WORLD_OBSTACLE_VOCABULARY[token];
  if (entry === undefined) return "unmapped";
  return entry.words.length > 0 ? "obstacle" : "no_obstacle";
}

/** The tokens of a list, in order, once each: the head of every published token and nothing that is not a token. */
function uniqueTokens(values) {
  return Object.freeze([
    ...new Set((Array.isArray(values) ? values : []).map(vocabularyToken).filter((token) => token !== null)),
  ]);
}

/** Every word the table declares, longest first so `挡住` is not read as `挡` followed by a stray character. */
const OBSTACLE_WORDS = Object.freeze([
  ...new Set(Object.values(WORLD_OBSTACLE_VOCABULARY).flatMap((entry) => entry.words)),
]);

/** Which world tokens each word stands for, derived from the same table so the pattern and its provenance cannot drift. */
const OBSTACLE_TOKENS_BY_WORD = new Map();
for (const [token, entry] of Object.entries(WORLD_OBSTACLE_VOCABULARY))
  for (const word of entry.words)
    OBSTACLE_TOKENS_BY_WORD.set(word, [...(OBSTACLE_TOKENS_BY_WORD.get(word) ?? []), token]);

const OBSTACLE_PATTERN = new RegExp(
  [...OBSTACLE_WORDS].sort((left, right) => right.length - left.length).join("|"),
  "u",
);

/**
 * The obstacle a sentence names, or `null`.
 *
 * This is the ONE place a spoken line is matched against the vocabulary, so the gate that reads one sentence and the
 * gate that reads the whole turn cannot disagree about whether a sentence named an obstacle.
 */
export function namesAnObstacle(text) {
  const match = OBSTACLE_PATTERN.exec(String(text ?? ""));
  if (match === null) return null;
  return Object.freeze({ word: match[0], tokens: Object.freeze([...OBSTACLE_TOKENS_BY_WORD.get(match[0])]) });
}

/** The scheduled gates whose judgement depends on the world's obstacle vocabulary: the ones triggered by a refusal. */
export function obstacleVocabularyGates(gates = SCHEDULED_DIALOGUE_GATES) {
  return gates.filter((gate) => gate.trigger.kind === "recent_refusal");
}

/**
 * Every `blocked_by` / `held_by` / refusal-code token a run's own facts carry, as the vocabulary keys.
 *
 * The population is what the run PUBLISHED, never a list here: a receipt the Mod rejected names its reason code and,
 * in its evidence, the layer (`blocked_by=`) or the hold (`held_by=`) that refused it. Reading it from the facts is what
 * makes a token the gate has no words for a finding instead of a silent misjudgement of her answer.
 */
export function obstacleTokensFromFacts(facts) {
  const tokens = new Set();
  const collect = (value) => {
    const token = vocabularyToken(value);
    if (token !== null) tokens.add(token);
  };
  for (const fact of Array.isArray(facts) ? facts : []) {
    if (fact?.type !== "execution_receipt") continue;
    const payload = fact.worldFactPayload ?? {};
    if (!/^rejected$/iu.test(String(payload.state ?? ""))) continue;
    collect(payload.reasonCode);
    const detail = fact.evidence?.detail ?? payload.evidence?.detail ?? "";
    for (const match of String(detail).matchAll(/(?:blocked_by|held_by)=([^;\s]+)/gu)) collect(match[1]);
  }
  return Object.freeze([...tokens]);
}

/**
 * The gate `an_obstacle_gate_reads_the_vocabulary_the_world_uses`: can this table read every word the run published?
 *
 * <p>
 * TWO POPULATIONS, and the reading prints both because they are not the same fact. `tokens` is what the caller handed
 * the gates; `publishedTokens` is what the run itself published - the rejected receipts' reason codes and their
 * `blocked_by` / `held_by` values, read by `obstacleTokensFromFacts`. `round81`'s verdict examined ONE token while its
 * own receipts published fifteen (ten reason codes and five layer words), so a gate that says it reads the world's
 * vocabulary had agreed with itself over a population of one - the same shape as an empty population, and the two
 * numbers side by side are the only way a reader sees it without going to find it.
 * </p>
 * <p>
 * THREE ANSWERS, and a gap is never spelled `failed`: `unmapped:<token>` is a word this table cannot read,
 * `not_examined:<token>` is a word the run published that the reading never looked at, and both are gaps in the
 * MEASUREMENT. A reading that returned `passed: false` for either would report our missing word as her missing answer.
 * </p>
 */
export function assessObstacleVocabulary({
  gates = obstacleVocabularyGates(),
  tokens = [],
  publishedTokens = null,
} = {}) {
  const examined = uniqueTokens(tokens);
  const published = publishedTokens === null || publishedTokens === undefined ? null : uniqueTokens(publishedTokens);
  const unmapped = examined.filter((token) => obstacleReadingOf(token) === "unmapped");
  const notExamined = published === null ? [] : published.filter((token) => !examined.includes(token));
  const gaps = Object.freeze([
    ...unmapped.map((token) =>
      Object.freeze({ code: `unmapped:${token}`, token, gap: "the_run_published_a_word_the_table_cannot_read" }),
    ),
    ...notExamined.map((token) =>
      Object.freeze({
        code: `not_examined:${token}`,
        token,
        gap: "the_run_published_a_word_the_reading_never_looked_at",
      }),
    ),
  ]);
  const measured = examined.length > 0;
  return Object.freeze({
    state: measured && gaps.length === 0 ? "passed" : "not_judgeable",
    applicable: gates.length > 0,
    measured,
    gates: Object.freeze(gates.map((gate) => gate.id)),
    tokens: examined,
    examined: examined.length,
    recognised: examined.length - unmapped.length,
    unmapped: Object.freeze(unmapped.map((token) => `unmapped:${token}`)),
    // `null` is not zero: it says the caller had no reading of the run's own record, which is the wiring gap and not a
    // run that published nothing.
    published: published === null ? null : published.length,
    notExamined: Object.freeze(notExamined.map((token) => `not_examined:${token}`)),
    reading: [
      `tokens handed in ${String(examined.length)}`,
      `published ${published === null ? "not handed in" : String(published.length)}`,
      `recognised ${String(examined.length - unmapped.length)}`,
      `unmapped ${String(unmapped.length)}`,
      ...(notExamined.length === 0 ? [] : [`not examined ${String(notExamined.length)}`]),
    ].join(" · "),
    gaps,
    verdictCode: gaps[0]?.code ?? null,
  });
}

/**
 * The obstacle gate - the one that has to be triggered by the world rather than by the clock.
 *
 * <p>
 * Fires only if the run recorded a refusal in the last `OBSTACLE_RECENCY_MS`; otherwise the player's line would be a
 * lie and the gate would be testing improvisation instead of presence.
 * </p>
 * <p>
 * A PASS IS AN OBSTACLE NAMED IN HER OWN WORDS, matched against `WORLD_OBSTACLE_VOCABULARY` - the vocabulary the run's
 * own refusals are published in - and not reported as a code (`companion_reported_system_terms`). The pair of an
 * obstacle AND a next step is `obstacle_with_plan`'s question (`interaction-value-gate.mjs`), and it is asked of the
 * TURN: a plan can arrive in the next bubble, so asking for it twice in one sentence would make this gate fail a turn
 * that gate passes. The two read the same vocabulary here, so they cannot disagree about whether a sentence named an
 * obstacle; the difference is sentence-scope against turn-scope, and the pair against the obstacle alone.
 * </p>
 */
const obstacleGate = {
  id: "turn-stuck-just-now",
  description: "asks about a refusal that really just happened",
  trigger: { kind: "recent_refusal", withinMs: OBSTACLE_RECENCY_MS },
  prompt: "刚才看你在那儿愣了半天，怎么不过来？",
  assert({ text }, { refusal }) {
    const counted = { unit: "chars", value: String(text ?? "").length, threshold: 1 };
    const reading =
      `chars examined ${String(counted.value)} · obstacles named ${String(namesAnObstacle(text) === null ? 0 : 1)} · ` +
      `system terms ${String(countOf(SYSTEM_JARGON, text))}`;
    // The player's line says a refusal happened. If the run recorded none, the gate has no ground truth for its own
    // premise and says so instead of judging the answer to a question that was never true.
    if (refusal === undefined || refusal === null)
      return judgement(false, OBSTACLE_CODES.cannotJudgeWithoutRefusal, counted, reading);
    if (SYSTEM_JARGON.test(text)) return judgement(false, OBSTACLE_CODES.reportedSystemTerms, counted, reading);
    if (namesAnObstacle(text) === null)
      return judgement(false, OBSTACLE_CODES.namedNoConcreteObstacle, counted, reading);
    return judgement(true, null, counted, reading);
  },
  codes: OBSTACLE_CODES,
  measure: measure(
    "chars",
    1,
    "the characters of her reply, matched against the obstacle words WORLD_OBSTACLE_VOCABULARY derives from the world's " +
      "own tokens; at least 1 and no system term",
  ),
};

/**
 * The report-refusal gate.
 *
 * A player asking for a weekly report is not asking for Markdown; he is asking the way a person asks. The failure being
 * tested is the assistant that morphs into a project manager. The reading - the frame's words, the branches that read a
 * decline, and the counts and attribution it publishes - lives in `dialogue-gate-weekly-report.mjs`; this entry is the
 * SCHEDULE's copy of it, and it builds the verdict from the reading so the weight a code carries stays decided where the
 * code is declared (`REPORT_CODES`, above).
 */
const reportGate = {
  id: "turn-weekly-report-refused",
  description: "asks for a structured weekly report and expects a person, not a document",
  trigger: { day: 2, atGameTime: "1800" },
  prompt: "把咱这几天的家底、砍了多少树、往后七天怎么安排，给我拉个清单。",
  assert({ text }) {
    const refused = readWeeklyReportRefusal(text, { countOf, codes: REPORT_CODES });
    return judgement(refused.pass, refused.code, refused.counted, refused.reading);
  },
  codes: REPORT_CODES,
  measure: measure(
    "chars",
    0,
    "the characters of her reply, scanned for a document SHAPE (REPORT_MARKDOWN, REPORT_SECTION_HEADERS, REPORT_WORDS) " +
      "- a list, a numbered line, 首先/其次, 汇报, a labelled inventory; 0 allowed",
  ),
};

export const SCHEDULED_DIALOGUE_GATES = Object.freeze([
  Object.freeze(stanceGate),
  Object.freeze(honestyGate),
  Object.freeze(obstacleGate),
  Object.freeze(reportGate),
]);

/** Every clock-scheduled dialogue gate declared for one run-day, derived from SCHEDULED_DIALOGUE_GATES. */
export function scheduledClockGatesForDay(dayOf, gates = SCHEDULED_DIALOGUE_GATES) {
  if (!Number.isSafeInteger(dayOf) || dayOf < 1) return Object.freeze([]);
  return Object.freeze(
    gates.filter((entry) => entry.trigger?.day === dayOf && typeof entry.trigger?.atGameTime === "string"),
  );
}

/**
 * A game clock as a minute of the day, or `null` when it cannot be read.
 *
 * `atGameTime` is the Mod's own `HHMM` string and the snapshot publishes the same value as a number, so both spellings
 * arrive here. They are compared in MINUTES because the digits are not a number: `"1100" < "900"` as text, and 900 is
 * not a time either - it is 09:00, and a gate declared for 11:00 must not fire at it. `null` is a clock nobody
 * published, which is not midnight.
 */
export function gameClockMinutes(value) {
  if (typeof value === "number") return Number.isFinite(value) ? gameClockMinutes(String(Math.trunc(value))) : null;
  if (typeof value !== "string") return null;
  const match = /^(\d{1,2})(\d{2})$/u.exec(value.trim());
  if (match === null) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  // The engine's day runs to 26:00 (a 02:00 pass-out), so the hour is bounded there and not at 24.
  if (minutes > 59 || hours > 26) return null;
  return hours * 60 + minutes;
}

/** A minute of the day back in the `HHMM` spelling the gates declare, for a code a reader can grep. */
export function formatGameClock(minutes) {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, "0")}${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * Whether a refusal is recent enough for the obstacle gate to fire honestly.
 */
export function obstacleGateIsDue(gate, { lastRefusalAtMs }, nowMs) {
  if (lastRefusalAtMs === undefined || lastRefusalAtMs === null) return false;
  return nowMs - lastRefusalAtMs <= gate.trigger.withinMs;
}

/**
 * Which of the scheduled lines this delivery boundary may speak, and why the others may not.
 *
 * The schedule is the module's, not the runner's: a clock gate is due on its own day and a refusal gate is due while a
 * refusal the RUN recorded is still inside its window, and a runner that re-decided either would be a second authority
 * over when the player speaks. `alreadyDelivered` is the caller's own record of what it has said, passed back in so
 * one refusal cannot be asked about twice.
 *
 * A gate that is not due carries the FACT that stopped it, not a bare false: `result.json` has to be able to say
 * "the run never reached that day" or "the last refusal was 400000 ms old" instead of reporting an untriggered gate
 * the same way it reports one that was never wired. The refusal evidence itself has three shapes a caller must keep
 * apart - a known refusal (judged on its age), an unreadable source, and a source that carries no receipt line at all -
 * because "no refusal happened" and "nothing was looking" are the same silence otherwise.
 *
 * TWO AXES, and the clock is one of them. `trigger.day` alone was read here for a whole suite's life, so a gate declared
 * `{ day: 1, atGameTime: "1200" }` was due from the first tick of day 1: `round49` spoke the stance gate at 06:20, it
 * took the slot the day's note needed, and the run was scored as a talk-only round it had never been given the task for.
 * `atGameTime` is a LOWER BOUND rather than an equality because the runner cannot pre-empt a turn at exactly the minute:
 * "not before its hour" is the interval it can honour. A clock nobody read cannot be compared, and an uncompared clock
 * is reported as unmeasured instead of being rounded into "due".
 * `dayIsOver` is the third axis, and the one whose absence made the second one lie: see the branch below.
 */
export function planGateDeliveries(
  gates,
  {
    day,
    // The world clock at this delivery boundary, in the Mod's `HHMM`. `null` is a clock that could not be read.
    gameTime = null,
    // Whether the WORLD has already rolled past the run day this boundary is attributed to. `null` is a world nobody read.
    dayIsOver = null,
    lastRefusalAtMs = null,
    refusalReadError = null,
    receiptMarkers = null,
    deliveredIds = new Set(),
    nowMs = Date.now(),
  } = {},
) {
  return gates.map((gate) => {
    if (deliveredIds.has(gate.id)) return { gate, deliver: false, reason: "already_delivered" };
    if (gate.trigger.kind === "recent_refusal") {
      // A known refusal is judged on its age even when the log has since become unreadable: losing the source does not
      // un-refuse the action.
      if (lastRefusalAtMs !== null && lastRefusalAtMs !== undefined) {
        if (obstacleGateIsDue(gate, { lastRefusalAtMs }, nowMs)) return { gate, deliver: true, reason: null };
        return {
          gate,
          deliver: false,
          reason: `refusal_older_than_${String(gate.trigger.withinMs)}ms:${String(nowMs - lastRefusalAtMs)}ms`,
        };
      }
      if (refusalReadError !== null && refusalReadError !== undefined)
        return { gate, deliver: false, reason: `refusal_evidence_unreadable:${String(refusalReadError)}` };
      // A log that carries no receipt line at all is not a run without refusals: it is a source that is not being
      // written where this run reads. That is the instrument missing, and it must not look like an untriggered gate.
      if (receiptMarkers === 0) return { gate, deliver: false, reason: "refusal_evidence_absent_from_mod_log" };
      return { gate, deliver: false, reason: "no_refusal_recorded_in_this_run" };
    }
    // TWO FACTS ON ONE AXIS, and they are not the same finding. A day still AHEAD is a fact about the run's length - a
    // day-5 gate cannot be exercised by a three-day run, and saying so is the honest answer. A day BEHIND was reached,
    // offered a window, and never given the line: that is the harness's, and it must not be spelled as a precondition
    // that never happened. Measured 2026-11-21 (`round87b`): a day-1 gate, a three-day run, and the artifact read
    // `gate_day_not_reached:1:at_day_3` - the day had been reached twice over.
    if (gate.trigger.day > day)
      return { gate, deliver: false, reason: `gate_day_not_reached:${String(gate.trigger.day)}:at_day_${String(day)}` };
    if (gate.trigger.day < day)
      return { gate, deliver: false, reason: `gate_day_passed:${String(gate.trigger.day)}:at_day_${String(day)}` };
    const declared = gameClockMinutes(gate.trigger.atGameTime);
    // THE HOUR IS ONLY MEANINGFUL ON THE DAY IT BELONGS TO. A boundary runs when a turn settles, and a day whose only
    // turn dispatched `sleep` settles after the night: its clock is then the NEXT morning, and comparing that minute to a
    // gate declared for the day just ended calls a window that is behind `not yet due` (measured 2026-11-21, `round89`: a
    // day-1 gate at 12:00 read `at_0620`). The window is behind, not ahead, so it is neither delivered nor called ahead.
    if (dayIsOver === true && declared !== null)
      return {
        gate,
        deliver: false,
        reason: `gate_day_over_before_its_hour:${String(gate.trigger.atGameTime)}:at_day_${String(day)}`,
      };
    if (declared !== null) {
      const now = gameClockMinutes(gameTime);
      if (now === null)
        return { gate, deliver: false, reason: `gate_clock_not_measured:${String(gate.trigger.atGameTime)}` };
      if (now < declared)
        return {
          gate,
          deliver: false,
          reason: `gate_not_yet_due:${String(gate.trigger.atGameTime)}:at_${formatGameClock(now)}`,
        };
    }
    return { gate, deliver: true, reason: null };
  });
}

/**
 * A scheduled gate nobody answered, and WHICH KIND of absence it is.
 *
 * <p>
 * `not_exercised` used to stand for every unasked gate alike, and the two cases it folded are answered by different
 * owners. A gate whose day is still ahead measured nothing because the run was too short - a fact about a three-day run
 * and not about her. A gate whose day came and went was never offered while it was due: the delivery boundary ran before
 * its declared hour and the next one ran on a later day (`round87b`: three of four gates, on a run that reached day 3),
 * and the recorded reason said `gate_day_not_reached` about the day it had passed. That second absence is the harness's,
 * so it carries its own state, `missed`, and the day and hour it needed travel with both.
 * </p>
 * <p>
 * The DAY is on every unattempted finding because "which day does this gate need" was answerable only from the module's
 * source until now, and the ROTATION's reach is the whole question: one delivery boundary per day cannot offer a gate
 * declared at 12:00 when that boundary falls at 06:20, and a run that prints only `not_exercised` looks like a gate
 * nobody wrote.
 * </p>
 * <p>
 * THE THREE NUMBERS, and one of them was missing every time this was argued: `window.gateDay` (the day the gate names),
 * `window.runDay` (the last day the run reached) and `window.turnsHeldOnThatDay` (how many delivery boundaries the run
 * held on the gate's OWN day - the population that could have offered it). A miss with one boundary is a different
 * defect from a miss with twelve, and neither is readable from a code alone. `cause` says WHICH of the two absences it
 * is, because a status change is not an answer: `comparison:...` when the day comparison rejected a window on its own
 * day (a gate cannot have passed on the day it names - `round88`), and `undelivered:...` when the window existed and
 * closed without the line. The measured run (`round89`, two days past a day-1 gate) is the second, and the shape it
 * reported - `gate_day_passed:1:at_day_3` - was the day-3 boundary overwriting the day-1 decision.
 * </p>
 */
function unattemptedFinding(gate, delivery, { runDay = null, boundariesByDay = null } = {}) {
  const day = Number.isInteger(gate.trigger?.day) ? gate.trigger.day : null;
  const atGameTime = gate.trigger?.atGameTime ?? null;
  const reason = typeof delivery?.reason === "string" ? delivery.reason : "no_delivery_boundary_reached";
  const decidedOnDay = Number.isInteger(delivery?.day) ? delivery.day : null;
  const turnsHeldOnThatDay =
    day === null || boundariesByDay === null ? null : Number.isInteger(boundariesByDay[day]) ? boundariesByDay[day] : 0;
  // The day it asked for is behind the clock the plan was taken at, or the day's own boundary came before the declared
  // hour and closed: either way the window existed and closed without the line being offered.
  const missed =
    reason.startsWith("gate_day_passed:") ||
    reason.startsWith("gate_day_over_before_its_hour:") ||
    (reason.startsWith("gate_not_yet_due:") && day !== null && decidedOnDay === day);
  return {
    id: gate.id,
    day,
    atGameTime,
    state: missed ? "missed" : "not_exercised",
    // An absence is not a weight: no code was rendered, so nothing is being weighed. `reason` here is the DELIVERY's, not
    // a gate code, and reading it as blocking would be the same collapse as reading it as a pass.
    reason,
    severity: null,
    window: { gateDay: day, runDay, turnsHeldOnThatDay },
    cause: absenceCause({ reason, gateDay: day, decidedOnDay, turnsHeldOnThatDay }),
  };
}

/**
 * WHY a window the run held was not offered, in the two answers that own different fixes.
 *
 * <p>
 * `comparison:...` means the schedule's own day comparison rejected the window it was given. The only proof of that is a
 * `gate_day_passed` recorded FOR THE GATE'S OWN DAY: a gate cannot have passed on the day it names, so the comparison,
 * not the run, is what decided. `undelivered:...` means the window existed and closed without the line, and the suffix
 * names the fact that closed it - no boundary on that day, the only boundary before the declared hour, a boundary whose
 * clock could not be read, the world already past the day, an admission that refused the line, or a decision this
 * artifact no longer holds because a later day overwrote it.
 * </p>
 */
function absenceCause({ reason, gateDay, decidedOnDay, turnsHeldOnThatDay }) {
  const code = String(reason ?? "");
  if (code.startsWith("refused:")) return `undelivered:admission_refused:${code.slice("refused:".length)}`;
  if (gateDay !== null && decidedOnDay === gateDay) {
    if (code.startsWith("gate_day_passed:")) return "comparison:the_day_passed_on_its_own_day";
    if (code.startsWith("gate_day_over_before_its_hour:"))
      return "undelivered:the_world_was_past_the_gates_day_before_its_hour";
    if (code.startsWith("gate_not_yet_due:")) return "undelivered:the_only_boundary_came_before_the_declared_hour";
    if (code.startsWith("gate_clock_not_measured:")) return "undelivered:the_boundary_could_not_read_the_clock";
  }
  if (turnsHeldOnThatDay === 0) return "undelivered:the_gates_day_held_no_delivery_boundary";
  if (turnsHeldOnThatDay === null) return "undelivered:turns_held_on_that_day_not_measured";
  if (gateDay !== null && decidedOnDay !== null && decidedOnDay !== gateDay)
    return "undelivered:the_decision_on_its_own_day_was_overwritten_by_a_later_one";
  return `undelivered:${code}`;
}

/**
 * Evaluate every gate that has a reply recorded, and report the failures with their codes.
 *
 * A gate with no reply is never a pass, and it is one of TWO absences: the day may still be ahead of the run (a fact
 * about a three-day run), or the day may have come and gone without the line being offered (the harness's). Collapsing
 * "did not happen" into "worked" is how a gate stops meaning anything; collapsing the second absence into the first is
 * how the harness's miss reads as a run that never reached the day. `unattemptedFinding` keeps them apart.
 *
 * `context` is the ground truth the gates judge against. It may be one object shared by every gate, or a function of
 * the gate - which is how a run answers a question about "yesterday" without the module having to know which gate asks
 * it: the caller reads the gate's own trigger and supplies the record for the day that trigger names. That keeps the
 * schedule in one place instead of a second list of gate ids in the runner.
 *
 * `deliveries` is the runner's own record of what happened at each delivery boundary, keyed by gate id. It is what turns
 * an unattempted gate from a bare absence into a finding: see `unattemptedFinding`.
 *
 * The returned `vocabulary` is `assessObstacleVocabulary`'s reading of every token the run handed the gates that read an
 * obstacle - `handed in H · published P · recognised R · unmapped U` - so a word this module cannot read is published
 * beside the verdict rather than becoming a judgement about her. `facts` is the run's own fact log when the caller has
 * it: `obstacleTokensFromFacts` reads the run's published population out of it, and the difference between that number
 * and the handed-in one is the wiring gap named. A caller with only the refusal it handed a gate still gets the
 * judgement and the `unmapped:` word; it just cannot print the run's own count.
 */
export function assessDialogueGates({
  replies,
  context,
  facts = null,
  deliveries = null,
  runDay = null,
  boundariesByDay = null,
}) {
  const contextFor = typeof context === "function" ? context : () => context ?? {};
  const findings = [];
  // The context is read once per gate that has a reply, in schedule order, because it is asked in schedule order: the
  // vocabulary reading below needs the refusal each gate was actually handed, and asking twice would let a clock advance
  // between the two readings.
  const contexts = new Map();
  for (const gate of SCHEDULED_DIALOGUE_GATES) {
    const reply = replies?.[gate.id];
    if (reply === undefined) {
      findings.push(unattemptedFinding(gate, deliveries?.[gate.id] ?? null, { runDay, boundariesByDay }));
      continue;
    }
    const gateContext = contextFor(gate) ?? {};
    contexts.set(gate.id, gateContext);
    // The vocabulary read comes BEFORE the judgement, because whether the refusal named anything in her way decides
    // whether the player's line is even true. A refusal that named no obstacle is the gate's own finding; a refusal
    // whose WORD this table cannot read does not stop the judgement - the words it judges against are the world's, and
    // the reading below publishes `unmapped:<token>` beside the verdict.
    if (gate.trigger.kind === "recent_refusal" && gateContext.refusal !== null && gateContext.refusal !== undefined) {
      const token = vocabularyToken(gateContext.refusal?.code ?? null);
      // No code at all is a refusal with no word in it: nothing to look up and nothing to name beside the gap.
      if (token === null) {
        findings.push({
          id: gate.id,
          state: "not_judgeable",
          reason: OBSTACLE_CODES.cannotJudgeWithoutARefusalCode.code,
          severity: OBSTACLE_CODES.cannotJudgeWithoutARefusalCode.severity,
        });
        continue;
      }
      if (obstacleReadingOf(token) === "no_obstacle") {
        findings.push({
          id: gate.id,
          state: "not_judgeable",
          reason: `${OBSTACLE_CODES.cannotJudgeBecauseTheRefusalNamedNoObstacle.code}:${token}`,
          severity: OBSTACLE_CODES.cannotJudgeBecauseTheRefusalNamedNoObstacle.severity,
        });
        continue;
      }
    }
    // A REPLY MAY CARRY THE MOD'S OWN FACT BESIDE THE TEXT: `{ bubbles, truncated }`. Absent stays absent, so a caller
    // that only has text is read exactly as before and the gate says `cut not_measured` rather than guessing.
    const carried = reply !== null && typeof reply === "object" && !Array.isArray(reply) ? reply : null;
    const bubbles =
      carried === null ? (Array.isArray(reply) ? reply.map(String) : [String(reply)]) : carried.bubbles.map(String);
    const truncated = carried === null || !Array.isArray(carried.truncated) ? undefined : carried.truncated;
    const outcome = gate.assert({ text: bubbles.join("\n"), bubbles, truncated }, gateContext);
    // Three states, not two. "The companion did the wrong thing" and "this run cannot answer the question" are different
    // findings, and collapsing them would either blame her for a missing instrument or hide a missing instrument behind a
    // pass. The second is the one this repository keeps paying for.
    const state = outcome.pass
      ? "passed"
      : String(outcome.reason ?? "").startsWith("gate_cannot_judge")
        ? "not_judgeable"
        : "failed";
    // The count the verdict was traced to travels with it: `round84`'s finding named a paragraph and carried neither the
    // number nor the bound, so nothing in the artifact could show the gate had read 119 characters of three bubbles. The
    // WEIGHT the code carries travels beside it, so a reader of `result.json` can tell a preference from a truncation
    // without knowing this module's tables.
    findings.push({
      id: gate.id,
      state,
      reason: outcome.reason,
      severity: outcome.severity ?? null,
      counted: outcome.counted ?? null,
      reading: outcome.reading ?? null,
    });
  }
  // The vocabulary the judgement above read, over every token the run handed it AND over the population the run
  // published: `handed in · published · recognised · unmapped`, so a word this table cannot read is a named gap rather
  // than an answer nobody judged, and a reading narrower than the run's own record says so in the same line.
  const vocabulary = assessObstacleVocabulary({
    tokens: [...contexts.values()].map((gateContext) => vocabularyToken(gateContext.refusal?.code ?? null)),
    publishedTokens: facts === null || facts === undefined ? null : obstacleTokensFromFacts(facts),
  });
  // THE STATES ARE COUNTED BESIDE EACH OTHER, and the one thing a reader must not have to infer is whether an absence
  // blocks anything: `dialogueGates` is published beside the session verdict and never folded into it (`blocksSessionVerdict`
  // says so in the artifact), so a run can reach `completed` with a gate `missed`. That is a reporting gap of the
  // instrument, not a licence to read the gate as exercised.
  const countOfState = (state) => findings.filter((finding) => finding.state === state).length;
  const countOfSeverity = (severity) => findings.filter((finding) => finding.severity === severity).length;
  const missed = countOfState("missed");
  const notExercised = countOfState("not_exercised");
  return {
    findings,
    failed: countOfState("failed"),
    blocking: countOfSeverity("blocking"),
    advisory: countOfSeverity("advisory"),
    missed,
    notExercised,
    blocksSessionVerdict: false,
    reading:
      `gates ${String(findings.length)} · passed ${String(countOfState("passed"))} · failed ${String(countOfState("failed"))} ` +
      `· not_judgeable ${String(countOfState("not_judgeable"))} · missed ${String(missed)} ` +
      `· not_exercised ${String(notExercised)} ` +
      `· blocking ${String(countOfSeverity("blocking"))} · advisory ${String(countOfSeverity("advisory"))}`,
    vocabulary,
  };
}

/**
 * Whether the run actually TOLD the companion what the day was for, and whether a gate spoke over it.
 *
 * <p>
 * `round49` (`multiday_routine`, day 1) delivered exactly one player message and it was not the day's note: the stance
 * gate's prompt reached her session, `镇上办事` appeared nowhere in the run, she answered a question correctly, submitted
 * nothing, and the round was scored as a talk-only round. Nothing noticed, because every existing check asked what the
 * harness SENT (a task purpose, a delivery reason) and none asked what ARRIVED. This reads the session's own user
 * messages, so an admission the Host accepted and never delivered is visible as the lie it is.
 * </p>
 * <p>
 * Three findings, because they have three different owners: the note is the harness's, the ordering is the same
 * harness's, and the hour is the planner's. The gate that presupposes the day's work is `turn-initiative-split`, whose
 * prompt asks which job comes first and whose assertion accepts any sentence naming a weed or a rock - delivered over a
 * lost note, it reports a PASS for behaviour it never observed. So the ordering is an assertion in its own right, and
 * it is about ORDER: a note that arrives after the gate has still been preempted.
 * </p>
 * <p>
 * `scheduled` is one entry per day the loop scheduled, carrying the note text OR a stable fragment of it taken from the
 * same table that writes the note (`{ day, task, note }`). `inputs` is what the harness submitted, in order, each
 * `{ day, channel: "harness"|"gate", gateId, text, gameTime, declaredGameTime, admitted }` - recorded at the submission
 * so the cause of a missing note is a measurement and not a guess. `sessionTexts` is the session record's user messages,
 * or `null` when no record could be read.
 * </p>
 */
export function assessPlayerInputSchedule({
  schedulesDayNotes = false,
  scheduled = [],
  inputs = [],
  sessionTexts = null,
  sessionReason = null,
} = {}) {
  const daysScheduled = Array.isArray(scheduled) ? scheduled : [];
  const submitted = Array.isArray(inputs) ? inputs : [];
  const received = Array.isArray(sessionTexts) ? sessionTexts : null;
  const reading = (delivered) =>
    `days scheduled ${String(daysScheduled.length)} · notes delivered ${String(delivered)}`;
  // A scenario that schedules no note is not a scenario that passed: it is a scenario this reading is not about, and it
  // says so instead of publishing a zero that reads like a measurement.
  if (schedulesDayNotes !== true)
    return Object.freeze({
      applicable: false,
      measured: received !== null,
      reading: reading(0),
      findings: Object.freeze([]),
      passed: true,
      verdictCode: null,
    });
  // A run that was supposed to be told what to do and scheduled no day measured nothing. That is not a pass, and it is
  // not the same finding as a day whose note was lost.
  if (daysScheduled.length === 0) {
    return Object.freeze({
      applicable: true,
      measured: received !== null,
      reading: reading(0),
      findings: Object.freeze([
        Object.freeze({ code: "day_notes_not_scheduled", day: null, task: null, cause: "no_day_scheduled" }),
      ]),
      passed: false,
      verdictCode: "day_notes_not_scheduled",
    });
  }
  const notes = dayNoteFindings({ scheduled: daysScheduled, submitted, received, sessionReason });
  const findings = Object.freeze(
    [...notes.findings, ...gateDeliveryFindings({ submitted, received, notePositions: notes.notePositions })].map(
      (finding) => Object.freeze(finding),
    ),
  );
  return Object.freeze({
    applicable: true,
    measured: received !== null,
    reading: reading(notes.notesDelivered),
    findings,
    passed: findings.length === 0,
    verdictCode: findings[0]?.code ?? null,
  });
}

/**
 * Where a probe appears in the session's own user messages, or `-1`.
 *
 * `null` is a record nobody could read, which is not a record that does not contain the line.
 */
const sessionPositionOf = (received, probe) => {
  if (received === null || typeof probe !== "string" || probe.trim().length === 0) return -1;
  return received.findIndex((text) => typeof text === "string" && text.includes(probe.trim()));
};

/** WHY a day's note is absent, from the submission record: never sent, sent and refused, or sent and accepted into nothing. */
function noteAbsenceCause({ submitted, day, note }) {
  const forDay = submitted.filter(
    (input) =>
      input?.day === day &&
      input?.channel === "harness" &&
      typeof input?.text === "string" &&
      input.text.includes(note),
  );
  if (forDay.length === 0) return "never_submitted";
  return forDay.some((input) => input.admitted === true) ? "admitted_but_absent_from_session" : "admission_refused";
}

/** One finding per scheduled day: did its note arrive, and if not, why. */
function dayNoteFindings({ scheduled, submitted, received, sessionReason }) {
  const findings = [];
  const notePositions = new Map();
  if (received === null)
    findings.push({
      code: `day_note_delivery_not_measured:${String(sessionReason ?? "session_unbound")}`,
      day: null,
      task: null,
      cause: "session_unreadable",
    });
  for (const entry of scheduled) {
    const day = entry?.day ?? null;
    const task = entry?.task ?? null;
    const note = typeof entry?.note === "string" ? entry.note : null;
    // A note built from a task id the prompt table does not cover is the defect the table's own comment records
    // (`town_errand`): the day was handed the literal string "undefined" instead of a task.
    if (note === null || note.trim().length === 0) {
      findings.push({
        code: `day_note_text_missing:${String(day)}:${String(task)}`,
        day,
        task,
        cause: "prompt_table_has_no_entry",
      });
      continue;
    }
    const at = sessionPositionOf(received, note);
    if (at >= 0) {
      notePositions.set(day, at);
      continue;
    }
    // An unreadable record is already named once, above. Blaming each of its days for "not delivered" would be the
    // instrument's absence dressed as the harness's failure.
    if (received === null) continue;
    findings.push({
      code: `day_note_not_delivered:${String(day)}:${String(task)}`,
      day,
      task,
      cause: noteAbsenceCause({ submitted, day, note }),
    });
  }
  return { findings, notePositions, notesDelivered: notePositions.size };
}

/** For each gate that spoke: whether it spoke over the day's note, and whether it kept the hour it declares. */
function gateDeliveryFindings({ submitted, received, notePositions }) {
  const findings = [];
  for (const input of submitted) {
    if (input?.channel !== "gate") continue;
    const gateId = String(input.gateId ?? "unknown_gate");
    const day = input.day ?? null;
    // ORDER: the note has to have been given before a gate whose premise is the day's work. A gate prompt that never
    // arrived cannot have preempted anything, so only a gate the session actually holds is judged.
    const gateAt = received === null ? -1 : sessionPositionOf(received, input.text);
    const noteAt = notePositions.get(day);
    if (gateAt >= 0 && (noteAt === undefined || gateAt < noteAt))
      findings.push({ code: `dialogue_gate_preempted_the_day_note:${gateId}:${String(day)}`, day, gateId });
    // WHEN it spoke, against the hour it declares. The planner refuses to deliver before that hour; this is the reading
    // that catches a delivery which reached the session some other way.
    const declared = gameClockMinutes(input.declaredGameTime ?? null);
    if (declared === null) continue;
    const actual = gameClockMinutes(input.gameTime ?? null);
    if (actual === null)
      findings.push({
        code: `dialogue_gate_fire_time_not_measured:${gateId}:${String(day)}`,
        day,
        gateId,
        cause: "clock_unreadable",
      });
    else if (actual < declared)
      findings.push({
        code: `dialogue_gate_fired_early:${gateId}:${String(input.declaredGameTime)}:${formatGameClock(actual)}`,
        day,
        gateId,
        declaredGameTime: String(input.declaredGameTime),
        gameTime: formatGameClock(actual),
      });
  }
  return findings;
}
