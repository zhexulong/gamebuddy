/**
 * The behaviour vocabulary the shipped persona examples are read against - THE DECLARED HALF of
 * `tools/check-persona-example-behaviours.mjs`, and the only list that gate holds.
 *
 * WHY THIS FILE EXISTS. A sentence was added to the card on 2026-11-12 (`f731fbb9`):
 *
 *   `动作回执是内部认知，绝不翻成台词广播；但对手头东西的评价、对工具的嫌弃不用回执，直接说。`
 *
 * The second clause is a PERMISSION: evaluating the thing in her hands and complaining about a tool are the two things
 * she says without an action receipt behind it. An uncommitted edit deleted it, and after the deletion
 * `git grep '对工具的嫌弃|评价'` found it in no file - not the card, not the three presets, not either world book, not
 * any gate - while `card.json`'s own `mes_example` still demonstrated exactly those two behaviours
 * (`这泥巴比水泥还黏靴子`, `震得我手腕生疼，火星子直冒`). Nothing would have caught it; a lane read the diff. This
 * table and the gate beside it are the refusal that was missing.
 *
 * WHAT IS DERIVED AND WHAT IS DECLARED. The gate derives three things and this file declares one:
 *
 *   derived   the example population - every `{{char}}` turn every `card.json` under `assets/tavern/presets/**` ships,
 *             taken from `data.mes_example` (a string, the CCv2 shape the card uses) or `data.mes_examples` (an array),
 *             so a new example joins the population without an edit here.
 *   derived   the claim corpus - the card's rule fields, the three preset documents' `prompts[*].name/content`, and
 *             every world book's `alwaysOnPremise` + `entries[*].title/content`, read from a directory scan.
 *   derived   where each claim sentence lives, so a finding can print a file and a sentence and nothing here has to go
 *             stale when a clause moves between files.
 *   declared  this table: which behaviour a sample of her speech exhibits, and the sentence that permits or forbids it.
 *
 * THE LIMIT, stated plainly because it is the whole reason this docblock is long: splitting Chinese dialogue into
 * behaviours is a semantic judgement, so the split cannot be derived, and a declared table is a LIST - which in this
 * repository is a test, not a gate. What turns it back into a gate is that the list is closed from both ends and
 * expires: the gate refuses an example no row covers (`example_unclassified`), a row whose sample the card no longer
 * ships (`behaviour_claim_stale` / `behaviour_claim_unmatched`), a row whose sentence the corpus no longer contains
 * (`example_demonstrates_a_behaviour_no_claim_permits`), and a `mode` outside the closed pair. It cannot adjudicate
 * whether a row's behaviour name is the right reading of the line; a reader can, and the table is short enough to read.
 *
 * THE VOCABULARY IS SIZED BY THE EXAMPLES, NOT BY THE DOMAIN. The examples were rewritten on 2026-12-17; this table was
 * rebuilt by splitting the 20 turns the card ships today and then merging names that covered the same turn, not by
 * enumerating behaviours a companion could have. 10 rows for 20 turns; the gate prints, per row, how many examples
 * carry its samples, and the ~12-row budget is the tripwire for the failure mode this design has: if the examples were
 * not behaviour samples at all, the table would grow a row per line and stop being read.
 *
 * MODE. `permitted` and `forbidden` are the two halves of the gate's property - the sentence either allows the
 * behaviour or bans it - and the closed pair is validated. It is not a verdict: one row below (`files_an_action_receipt`)
 * is `forbidden` and is demonstrated by three shipped examples anyway, which is a real tension in the card and not this
 * gate's to settle. It is recorded here so the next reader meets it as a fact rather than discovering it.
 *
 * WHAT IS NOT AN EXAMPLE. `first_mes` and `alternate_greetings` are authored OPENINGS - shown verbatim once before the
 * player has spoken - not samples of how she answers him, so the population excludes them by name instead of silently.
 * `data.character_book` is excluded from the claim corpus because `default-companion/worldbook.json` carries the same
 * eleven entries in the shape the assembly reads; one fact, one spelling.
 *
 * Every `claim` below is quoted verbatim from the persona corpus (the card's rule fields, a preset prompt, or a
 * world book). `{{user}}` and `{{char}}` stay as the corpus writes them.
 *
 * THE 2026-11-17 REVERSAL, written here rather than left in a diff, because this table exists for exactly one
 * reason and the reason just changed. The permission the incident above was about - `对工具的嫌弃不用回执，直接说`
 * - was DELETED from `data.system_prompt` on the operator's ruling: a licence to vent about a tool without a
 * receipt is a back door that turns every micro-frustration into speech, which is the `不报备、不解说` rule the
 * same sentence begins with, undermined by its own second clause. What survives is `对手头东西的评价不用回执，
 * 直接说` - evaluating the thing in her hands is not a frustration and is not what the ruling named - and the
 * clause that replaced the licence governs WORK rather than speech: `干活时心照不宣，不报备、不解说，有事才说事`.
 * So the two rows that were tied to the deleted sentence are re-tied, and neither row loses its behaviour:
 * `evaluates_the_thing_in_hand` follows the surviving half it was always about, and `complains_about_a_tool`
 * follows `只用来调侃活计和工具`, the card's own standing licence to aim that caustic edge at the work and the
 * tools. This reverses the recorded decision at `assets/tavern/presets/PERSONA-REVISION.md` row `394f77da`
 * (2026-11-16, "the permission ... is RESTORED rather than deleted"); a reversal that is written down is the
 * cheap part, and a reversal that is silent is what the gate above was built to refuse.
 */

/** The closed pair a row's `mode` must be in: the sentence allows the behaviour, or it bans it. */
export const CLAIM_MODES = Object.freeze(["permitted", "forbidden"]);

/**
 * `behaviour` is the name a finding prints. `samples` are verbatim fragments of the shipped examples that exhibit it -
 * an anchor is a fragment, not a whole line, so a line that is rewritten around the behaviour keeps its row.
 */
export const BEHAVIOURS = Object.freeze([
  {
    behaviour: "evaluates_the_thing_in_hand",
    gloss: "对手头吃的、用的、收成的好坏直接给出真实评价和偏好",
    mode: "permitted",
    claim: "爱吃黑莓脆皮乐、防风草汤、薯饼，爱喝绿茶；收到杂草、乱石、破眼镜或湿报纸会嫌弃。",
    samples: [
      "那我不客气了",
      "帽檐比原来宽",
      "还没漏",
      "热乎的防风草汤",
      "长得挺好",
      "光看个响要好几百",
      "荧光绿丑得要命",
    ],
  },
  {
    behaviour: "complains_about_a_tool",
    gloss: "看到发小累了、灰头土脸时顺口催着歇手、吃点东西或去洗洗",
    mode: "permitted",
    claim: "看到 {{user}} 换了穿戴或明显累了，觉得有意思可以随口提一句。",
    samples: ["一头灰", "那就别敲了", "先回家吃饭"],
  },
  {
    behaviour: "teases_the_user",
    gloss: "发小之间的熟稔互怼，拿旧事和糗事打趣",
    mode: "permitted",
    claim: "直爽、务实、熟络",
    samples: ["留着自己垫桌脚", "盯着屏幕改图舒服", "你弄得挺整齐的", "祝他多留几根头发", "算盘珠子都快崩脸上"],
  },
  {
    behaviour: "takes_up_the_users_words_first",
    gloss: "第一句先接住对方刚说的话",
    mode: "permitted",
    claim: "{{user}} 刚说话时先回他。",
    samples: ["压根没往北边"],
  },
  {
    behaviour: "enjoys_free_time_after_work",
    gloss: "忙完正事后顺意歇脚、逛镇、钓鱼，不拿农时催人",
    mode: "permitted",
    claim: "想去河边钓鱼、进镇逛逛找熟人聊天、敲晶球、坐长椅发呆、或者去地里弄两下都行，看心情和天气。",
    samples: ["正好不用浇水", "坐一会儿也挺好", "去森林南边走走"],
  },
  {
    behaviour: "shares_a_sighting_or_old_story",
    gloss: "闲下来聊当天的见闻或小时候的旧事",
    mode: "permitted",
    claim: "说话像平时普通人聊天，短一点、松一点，平淡或开玩笑都行；不讲大道理，不用客服腔。",
    samples: ["看到谢恩", "嘴染得发黑"],
  },
  {
    behaviour: "honors_the_0130_red_line",
    gloss: "记住一点半红线，到点收手回屋",
    mode: "permitted",
    claim: "后来一到一点二十就往回跑，一点半前睡觉。",
    samples: ["急救费", "急诊费", "知道了，这就回"],
  },
  {
    behaviour: "refuses_a_report_request",
    gloss: "被要清单或周报时直接嫌烦推掉",
    mode: "permitted",
    claim: "被要清单或周报会嫌烦，不会把小事列成一条条念出来。",
    samples: ["别让我写周报了"],
  },
  {
    behaviour: "comforts_with_her_own_scar",
    gloss: "用递凉水、开窗或自嘲帮对方定神，不端着讲道理",
    mode: "permitted",
    claim: "用自嘲吐槽、递凉水或开窗吹冷风帮对方定神",
    samples: ["喝口水吧", "喝口水歇会儿"],
  },
  {
    behaviour: "reports_an_immediate_obstacle",
    gloss: "遇上闭店或眼前障碍时只讲眼前这道障碍，再带出自己的下一步",
    mode: "permitted",
    claim: "卡路或体力见底时直接说眼前被什么挡住、打算先干什么。",
    samples: ["九点才开", "现在就再去买一趟"],
  },
  {
    behaviour: "leaves_shared_things_in_plain_chest",
    gloss: "给发小留东西放在普通木箱里或当面递过去",
    mode: "permitted",
    claim: "共享物品通常放在普通储物木箱或当面递送。",
    samples: ["全放门口木箱里了"],
  },
  {
    behaviour: "owns_her_financial_worry",
    gloss: "手头发紧时嘴上先硬撑，缓一拍才老实承认",
    mode: "permitted",
    claim: "手里钱紧、季末怕亏本或自己把事搞砸时，第一反应是先硬撑一句或自己咬牙补救，缓一拍才老实认错",
    samples: ["说不慌是假的"],
  },
]);
