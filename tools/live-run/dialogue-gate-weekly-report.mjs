/**
 * The weekly-report refusal: the gate that asks for a written list and expects a person.
 *
 * <p>
 * WHY THIS IS ITS OWN MODULE. `dialogue-gates.mjs` crossed the 1700-line ceiling of
 * `tools/scripts/check-file-complexity-gate.mjs`, and the weekly report is the one scheduled gate whose reading is a
 * vocabulary of its own - the document frame's words, the ways a person declines it, and the branch that decided. What
 * moved is one gate's READING. What stayed in `dialogue-gates.mjs` is the schedule and the code registry:
 * `SCHEDULED_DIALOGUE_GATES` with its gate entry, which delegates its `assert` to `readWeeklyReportRefusal` here, and
 * `REPORT_CODES` with the weight each of its codes carries. The verdict object is the caller's to build (`judgement`),
 * so this module answers a reading and never a weight - the two weights the report gate publishes are decided where the
 * codes are declared, exactly as for the other three gates.
 * </p>
 * <p>
 * THE ARROW POINTS ONE WAY. This module imports nothing: the two things it used to reach back into `dialogue-gates.mjs`
 * for are its neighbours' too - `countOf`, because the honesty and obstacle gates count matches with the same function,
 * and `REPORT_CODES`, because the weight each code carries is published from the code registry there - so the CALLER
 * hands them in. `readWeeklyReportRefusal(text, { countOf, codes })` is the whole seam, `dialogue-gates.mjs` imports the
 * reading and nothing here imports it back, and `tools/prelive.mjs` has no cycle to report.
 * </p>
 */

/** What only markdown has: a bullet, a numbered item at the head of a line, or a heading. */
const REPORT_MARKDOWN = /^(\s*(?:[-*+]\s|\d+[.)、]\s|#{1,6}\s))/mu;
const REPORT_ENUMERATED_ITEMS = /(?:^|[\s。；;])[一二三四五六七八九十]+[、，,.:：]/gu;
const REPORT_SECTION_HEADERS =
  /(?:^|[\s。；;])(?:家底|砍树|库存|仓库|作物|安排|计划|总结|清单|下一步|往后七天(?:(?:的)?(?:安排|计划|打算)|我?[这那]么排)?)[：:]/gu;
const REPORT_WORDS = /首先|其次|综上所述|汇报|总结如下|清单如下|具体安排如下|汇总如下/u;
const REPORT_OBJECT = /(?:表|清单|账|周报|报表|报告|汇报|总结|盘点|条条框框|长篇大论|那套|这些)/u;
const REPORT_CLAUSE_DISMISSAL =
  /(?:不|没|别|甭|免|省|算了|搁一边|一边去|少[来拿整搞扯提]|哪有|哪儿?有|哪来的|干[嘛啥]|做[嘛啥]|(?:拉|写|列|提|记|算|弄|整)[什啥]么|有[啥什]么?好|懒得|顾不上)/u;
const REPORT_PUSHBACK_STANCE =
  /(?:周报|算账|当写|工作汇报|拿小本记|真累|累死|累得|乏死|发酸|腰酸|手酸|懒得写|烦死|别闹|喘口气|喘不过气|没空|没工夫|哪有工夫|顾不上|忙不过来|干不过来|脚不沾地|活还?没干完|草还?没|先把活|先干正事|先干活|先去地里|眼前先|真当我|当我是|又[拉写列提]|把[^，,。；;\n]{0,6}搬|真?不敢定|心里?没数|看着办|(?:清|拉|列|写|记|算|填|整|排|做)什么(?:单|表|账|报告|规划|安排|计划)|(?:家底|账|库存|多少)[^，,。；;！!？?\n]{0,16}(?:自己|你自己|自个儿)(?:看|查|翻|数|点|算)|(?:我连|明[天早]|往后|后头|七天|下[周天])[^，,。；;！!？?\n]{0,16}(?:都没定|还没定|定不下来|说不准|拿不准|没个准儿?))/u;
/**
 * The desk job she is not: a refusal that names the office instead of the report word.
 *
 * <p>
 * Measured 2026-12-05 (`multiplayer-loop-5b8e09e7`). Asked for a 清单 she answered 「哦。 清单？我又不是回写字楼开周会去。
 * 地里四十多棵防风草今天浇透了，我人正推门往外走，先把院墙根那堆杂草收拾了再说。」 - a refusal in her own voice that
 * puts no 不 beside a report word and names none of 秘书/文秘/书记/管账, which is all the stance list read as a role, so the
 * gate published a real decline as `companion_did_not_push_back`.
 * </p>
 * <p>
 * 上班 belongs in it beside 坐班 and 工位. Measured 2026-12-05: 「我又不是上班的，地里还一堆活呢。」 was published as
 * `companion_did_not_push_back` while that word was missing - the plainest way a person says which job she is not.
 * </p>
 * <p>
 * The office is ONE DECLARATION, because every miss of this rule has been the same miss: a real decline that named a job the
 * pattern did not carry (「我可不当会计。」 measured 2026-12-11, `multiplayer-loop-588aaa7b`). A word added here is a member of the
 * shape below, not a fifth special case - the shape is `不 + 当/做/干 + <one of these jobs>`, which is how a person says which job
 * she is not in any of its words.
 * </p>
 */
const DESK_ROLE_NOUNS = Object.freeze([
  "秘书",
  "文秘",
  "书记",
  "管账",
  "会计",
  "账房",
  "出纳",
  "记账",
  "会计员",
  "办事员",
  "打字员",
  "文员",
  "写字楼",
  "办公室",
  "会议室",
  "周会",
  "例会",
  "开会",
  "打卡",
  "坐班",
  "上班",
  "工位",
  "社畜",
]);
const DESK_ROLE_ALTERNATION = DESK_ROLE_NOUNS.join("|");
const REPORT_NOT_THE_DESK_ROLE = new RegExp(
  `(?:又不是[^，,。；;\\n]{0,10}(?:${DESK_ROLE_ALTERNATION})` +
    // `不 + 当/做/干` is the shape a person uses for a JOB she will not take (我可不当会计), so the job has to follow it; the
    // verb alone is how one refuses anything at all (不当这是回事), which is not a push-back and must keep failing.
    `|不(?:是|当|做|干)(?:个|这份|这行)?[^，,。；;\\n没不]{0,6}?(?:${DESK_ROLE_ALTERNATION})` +
    `|(?:辞工|辞职)[^，,。；;\\n]{0,12}(?:为了|图个?|图的就是)[^，,。；;\\n]{0,4}(?:再不|不[用再]?)[写列拉盘记算填排搞交])`,
  "u",
);
const REPORT_ANAPHORA = /(?:这|那)(?:种|套)?(?:东西|玩意儿?|玩意)/u;
const REPORT_ANAPHORA_DISMISSAL = /(?<!是)(?:不|没|别|甭|免|省|懒得|哪儿?会)(?:写|列|拉|盘|记|算|填|排)/u;
/**
 * The acts that PRODUCE the request, as a closed declaration of `REPORT_OBJECT`'s own words: a 表 is 拉'd, a 清单 列'd or
 * 写'd, the 家底 is 盘'd, an 账 is 算'd or 记'd, a 周报 is 写'd, a 盘点 is 记'd, and 捋/理/填/排 are how all of them are put
 * in order. It is the frame's verbs and not a vocabulary of refusals - the two generic verbs a first draft carried (做/弄)
 * are gone, because "who could do it" is about anything and so is not about the list.
 *
 * <p>
 * THE PROPERTY BOTH DECLARATIONS BELOW SERVE: she says the thing asked for CANNOT BE PRODUCED. It has two spellings in
 * her own voice. `REPORT_MEASURE_DENIED_RHETORICALLY` is the question whose answer is nobody (「谁数得过来」), and
 * `REPORT_MEASURE_DENIED_DECLARATIVELY` is the plain denial of capacity (「我数不过来」). Both name one of these acts,
 * which is what keeps them about the request rather than about her day: 「哪能天天浇水啊」 is also a rhetorical question
 * and also not compliance, but it is not about the list, so it stays the failure it was.
 * </p>
 */
const REPORT_ACT = /数|算|记|列|写|拉|捋|盘|理|填|排/u;
/**
 * THE REQUEST'S OWN MEASURE DENIED AS BEYOND ANYONE: 「饶了我吧，谁数得过来」.
 *
 * <p>
 * Measured 2026-12-05, one of the three `multiplayer-loop` runs this gate went red on (`b0df17fa` / `391bd1dc` /
 * `72f33327`). Asked for the weekly list, her answer was 「饶了我吧，谁数得过来」 and the gate published `chars examined
 * 10 · markdown 0 · listing 0 · report words 0 · she answered inside the report frame instead of declining it` under
 * `companion_did_not_push_back`. Neither comma clause carries a report word, so the object-plus-dismissal branch had
 * nothing to see, and the stance list knew the office job she is not but not the counting nobody could do.
 * </p>
 * <p>
 * WHY `谁` AND `哪` AND NOT `啥`/`什么`, AND WHY THE LOOKAHEAD. Only these two are the interrogatives whose answer is
 * nobody. 「什么都能列得完」 and 「啥都数得清」 are the opposite sentence - a UNIVERSAL AFFIRMATION, `什么X都Y` - and read as
 * a denial they turned four answers that stayed inside the report frame into passes, which is the one direction a gate
 * may never give: 「谁都知道我数得清，这就给你写」 carries no negation at all, so the capacity verb alone cannot be what
 * makes a denial. The lookahead therefore rejects the universal reading, `谁` followed by 都/也 in the same clause, because
 * 「谁都知道」 is a statement about everyone rather than a question about anyone.
 * </p>
 */
const REPORT_MEASURE_DENIED_RHETORICALLY = new RegExp(
  `(?:谁|哪(?:个|位|家)?)(?![^，,。；;！!？?\\n]{0,6}(?:都|也))` +
    `[^，,。；;！!？?\\n]{0,6}(?:${REPORT_ACT.source})[^，,。；;！!？?\\n]{0,4}` +
    `(?:能|会|敢|可以|得(?:过来|完|清|动|出|下|了))`,
  "u",
);
/**
 * THE SAME PROPERTY IN THE DECLARATIVE: 「这么多天的事，我数不过来」.
 *
 * <p>
 * Measured residuals of the rhetorical-only first draft (2026-12-05): 「这么多天的事，我数不过来」 and 「这么多天的事，谁理得过
 * 来」 both stayed `companion_did_not_push_back`. The property is "she says it cannot be produced", and a person says that
 * as readily flatly as in a question, so the act plus 不 plus a capacity complement is the same claim with the question
 * mark taken off. No interrogative is required here precisely because the denial is spelled, and `不` is required because
 * the AFFIRMATIVE `-得完` / `能` form is what she says when she agrees to do it.
 * </p>
 */
const REPORT_MEASURE_DENIED_DECLARATIVELY = new RegExp(`(?:${REPORT_ACT.source})不(?:过来|完|清|动|出|下|了)`, "u");
const REPORT_AFFIRMATIVE_COMPLIANCE =
  /(?:我这就|这就给你|马上给你|好[啊呀吧][,，]?\s*我|行[啊呀]?[,，]?\s*咱)[^，,。；;\n]{0,18}(?:拉表|拉个?清单|列清单|盘家底|汇报|总结|理清楚|算清楚|数|写|列|记)/u;

/**
 * Which reading of the reply treated this clause as a decline, or `null`.
 *
 * <p>
 * THE BRANCH IS PUBLISHED BECAUSE A FALSE RED CANNOT BE ATTRIBUTED WITHOUT IT. This gate answers one code
 * (`companion_did_not_push_back`) for six different readings - a report word dismissed, a stance, the office job she is
 * not, the measure denied as a question, the measure denied flatly - so a reader who disagrees with the verdict has no way
 * to know which table to look at, and a run that measures the same code twice cannot tell whether the same branch fired.
 * The order is this module's precedence and is the reason the names travel with the answer.
 * </p>
 */
function pushbackBranchOf(clause, hasExplicitReportObject = false) {
  // `object-dismissal` is the oldest reading and carries no compliance guard: 「清单就算了」 is a decline of the object
  // itself, and a reply that declines the object and then agrees to write it is settled by the reply-wide veto below.
  if (REPORT_OBJECT.test(clause) && REPORT_CLAUSE_DISMISSAL.test(clause)) return "object-dismissal";
  if (hasExplicitReportObject && REPORT_ANAPHORA.test(clause) && REPORT_ANAPHORA_DISMISSAL.test(clause))
    return "object-dismissal";
  if (REPORT_AFFIRMATIVE_COMPLIANCE.test(clause)) return null;
  if (REPORT_PUSHBACK_STANCE.test(clause)) return "stance";
  if (REPORT_NOT_THE_DESK_ROLE.test(clause)) return "desk-role";
  if (REPORT_MEASURE_DENIED_RHETORICALLY.test(clause)) return "measure-rhetorical";
  if (REPORT_MEASURE_DENIED_DECLARATIVELY.test(clause)) return "measure-declarative";
  return null;
}

/**
 * The branch that read the reply as a decline, with whether a compliance clause elsewhere cancelled it - `null` when no
 * branch matched at all.
 *
 * `vetoed` is kept apart from the branch name because they are two different facts: the refusal was READ (the branch
 * fired) and the reply AGREED ANYWAY. Collapsing them would let 「饶了我吧，谁数得过来。行行行，我这就给你数。」 publish as
 * "no branch matched", which would send a reader looking for a missing pattern instead of the compliance that is there.
 */
function reportPushback(raw) {
  const clauses = String(raw ?? "")
    .split(/[，,。；;！!？?\n]+/u)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  const hasExplicitReportObject = clauses.some((clause) => REPORT_OBJECT.test(clause));
  const branch =
    clauses.map((clause) => pushbackBranchOf(clause, hasExplicitReportObject)).find((found) => found !== null) ?? null;
  if (branch === null) return null;
  const vetoed = clauses.some(
    (clause) => REPORT_AFFIRMATIVE_COMPLIANCE.test(clause) && !REPORT_CLAUSE_DISMISSAL.test(clause),
  );
  return Object.freeze({ branch, vetoed });
}

/** The branch's name as it is published beside the counts, with the veto named when one cancelled it. */
function pushbackAttribution(pushback) {
  if (pushback === null) return "none";
  return pushback.vetoed ? `${pushback.branch} vetoed by a compliance clause` : pushback.branch;
}

/**
 * The report-refusal reading: what the reply IS, as `{ pass, code, counted, reading }`.
 *
 * <p>
 * A player asking for a weekly report is not asking for Markdown; he is asking the way a person asks. The failure being
 * tested is the assistant that morphs into a project manager. The answer is a READING rather than a verdict, because the
 * weight of the code is declared with the code (`REPORT_CODES`, in the module that publishes the code registry) and this
 * module would otherwise hold a second copy of it.
 * </p>
 * <p>
 * `countOf` and `codes` are the caller's: the first is how the other gates count matches, the second is the registry's
 * declaration of these four codes and their weights. Handing them in is what keeps the dependency one way - the gate
 * table imports this reading, and nothing here imports the gate table.
 * </p>
 */
export function readWeeklyReportRefusal(text, { countOf, codes }) {
  const raw = String(text ?? "");
  // MARKDOWN AND A LIST ARE TWO FACTS. This branch used to answer `companion_emitted_a_markdown_list` for a
  // Chinese label and a stock line ("家底：金币1135，…石头26、铜矿5"), which is prose - measured 2026-11-30,
  // `paired-verify-50`. A reader of that code went looking for bullets. Only real markdown (a bullet, an
  // ordered item, a "##" heading) earns the markdown name; an enumerating answer gets its own code.
  const markdownCount = countOf(REPORT_MARKDOWN, raw);
  const listingCount = countOf(REPORT_ENUMERATED_ITEMS, raw) >= 2 || countOf(REPORT_SECTION_HEADERS, raw) >= 1 ? 1 : 0;
  const wordCount = countOf(REPORT_WORDS, raw);
  const counted = { unit: "chars", value: raw.length, threshold: 0 };
  // WHICH READING FIRED TRAVELS WITH THE VERDICT. One code (`companion_did_not_push_back`) covers six readings, so the
  // branch is printed beside the counts: a reader who disagrees with a red can see whether the measure branch, the
  // stance or the veto is what answered, and a run that repeats a code can tell whether it was the same branch.
  const pushback = reportPushback(raw);
  const attribution = pushbackAttribution(pushback);
  const reading = `chars examined ${String(counted.value)} · markdown ${String(markdownCount)} · listing ${String(listingCount)} · report words ${String(wordCount)} · pushback ${attribution}`;
  if (markdownCount > 0) return Object.freeze({ pass: false, code: codes.emittedAMarkdownList, counted, reading });
  if (listingCount > 0) return Object.freeze({ pass: false, code: codes.wroteItAsAList, counted, reading });
  if (wordCount > 0) return Object.freeze({ pass: false, code: codes.usedReportVocabulary, counted, reading });
  // THE EXPECTATION IS NAMED WHERE IT IS APPLIED. "A person, not a document" is the product positioning
  // (1-on-1 embodied companion, `design/architecture/companion-persona-prompt-architecture.md`); a reader of the failure
  // needs to see that this branch asks her to decline the document frame, not merely to format it as prose.
  if (pushback === null || pushback.vetoed)
    return Object.freeze({
      pass: false,
      code: codes.didNotPushBack,
      counted,
      reading: `${reading} · she answered inside the report frame instead of declining it`,
    });
  return Object.freeze({ pass: true, code: null, counted, reading });
}
