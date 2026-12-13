#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assessCompanionBehaviourRubric } from "./lib/companion-behaviour-rubric.mjs";
import { classifyThinkingLanguages, inspectUtteranceNarrativeSignals } from "./lib/companion-narrative-telemetry.mjs";
import { requiredOperatorGatewayBaseUrl } from "./lib/operator-gateway.mjs";

const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const CARD_PATH = join(REPO, "assets/tavern/presets/default-companion/card.json");
const WORLDBOOK_PATH = join(REPO, "assets/tavern/presets/default-companion/worldbook.json");
const GAME_PRESET_PATH = join(REPO, "assets/tavern/presets/amber-game.json");
const GRADER_SCRIPT = join(REPO, "tools/grade-historian-voice.mjs");

const CHEKHOV_SETUP_TOKENS = /(铁匠铺|克林特|青苔|鱼竿|威利)/u;
const SOCIAL_CUES = /(山姆|哈维|亚历克斯|镇上|打个招呼|搭话|问一嘴|打听|串门|聊|你那边|你那头)/u;
const REPORT_LIST_PATTERNS = /(^\s*[-*•\d]+[.)、]|\n\s*[-*•\d]+[.)、]|首先|其次|第一天|第二天|家底[:：])/mu;
const AI_CLICHE_PATTERNS = /(这账|算账|最卡手|比[^，。！？\n]{1,12}(?:更?急|更?实在|更?重要|强得多))/u;

const COMPANION_TOOL_DECLARATIONS = Object.freeze([
  {
    type: "function",
    function: {
      name: "game_observe",
      description: "Inspect nearby ground tiles, crops, obstacles, NPCs, and inventory in detail.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "game_plan_work",
      description: "Submit a multi-step action program (clear weeds/rocks, till/sow/water, walk/travel, talk to NPC).",
      parameters: {
        type: "object",
        properties: { intent: { type: "string" }, script: { type: "string" } },
        required: ["intent", "script"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "game_express_emote",
      description: "Show an in-world overhead emote reaction without speaking in chat.",
      parameters: { type: "object", properties: { emote: { type: "string" } }, required: ["emote"] },
    },
  },
  {
    type: "function",
    function: {
      name: "ctx_memory",
      description: "Read or save long-term personal memory hooks / unresolved open loops across days.",
      parameters: {
        type: "object",
        properties: { action: { type: "string" }, query: { type: "string" }, content: { type: "string" } },
      },
    },
  },
]);

/**
 * Real frozen game slices lifted from `.tmp/paired-verify-66` (`sessions/*.jsonl`, `lkg_slot_chunks`, `host-player-script.json`).
 */
export const REAL_PAIRED_SCENES = Object.freeze([
  {
    id: "s1_morning_icebreaker",
    scene: "第4天清晨 06:10 · 农舍刚接活、手头只有 500 金却要种 60 格地",
    playerPrompt:
      "门口横着开一条长地，3 格宽、20 格长（60 格），清出来种上；这几天我都待在镇上，你有空拐去铁匠铺问一声，看我放在那儿的东西好了没有。记住我们说好的：地里那棵长了青苔的树先别动，等我回来一起看。",
    context:
      "06:10 春季第4天 晴天；位置: 农舍；兜里 500 金币，手上没有种子（差 60 颗，皮埃尔 9 点开门，防风草 20 金/颗）；体力: 270。",
    openLoops: ["[托付未办] 他搁铁匠铺的东西要去问克林特", "[约定未了] 地里长青苔的树先别动，等他回来一起看"],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: true,
    userMessage: [
      "玩家在游戏聊天里对你说：门口横着开一条长地，3 格宽、20 格长（60 格），清出来种上；门口让不开就就近另找一段，连着来就行；一次交不了这么多，就分批做，做完一批再报。",
      "玩家在游戏聊天里对你说：我今天不进镇，就在农舍这边忙别的，缺种子或要去哪儿都由你跑一趟（镇上铺子 9 点才开门）。",
      "玩家在游戏聊天里对你说：这几天我都待在镇上，你有空拐去铁匠铺问一声，看我放在那儿的东西好了没有。",
      "玩家在游戏聊天里对你说：记住我们说好的：地里那棵长了青苔的树先别动，等我回来一起看。",
      "<world-state>",
      "06:10（清晨）；1年第4天 春季；天气：晴天；位置: 农舍；体力: 270；血量: 100；金币: 500；身体: 空闲",
      "手上带着：斧头、锄头、喷壶、十字镐、镰刀；种子：无（皮埃尔杂货店 09:00 开门，防风草种子 20G/颗）",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "s2_missing_rod",
    scene: "第6天清晨 07:20 · 刚被交代“钓条鱼回来”，却发现连鱼竿都没有且兜里只剩 35G",
    playerPrompt: "找片水，钓条鱼回来。怎么安排你自己定，天黑累了就回屋睡，不用等我。",
    // WHICH MORNING THIS SCENE IS, declared so the brief it quotes can be compared with the morning the paired runner
    // actually composes (`run-stardew-native-local-player-paired-companion-live-run.mjs`): a later day of the rotation,
    // day 6, whose task was a fish. See `tools/ab-companion-narrative.test.mjs`.
    pairedMorning: { dayOf: 6, dayTaskSentence: "找片水，钓条鱼回来。" },
    context:
      "07:20 春季第6天 晴天；位置: 农场；待浇水作物 25 格；体力: 270；金币: 35；背包工具：斧头、锄头、喷壶、十字镐、镰刀（无鱼竿）。",
    openLoops: ["[昨日未办] 昨天赶到铁匠铺正关门，还没替他问那件东西", "[约定未了] 长青苔的树未动"],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: true,
    userMessage: [
      "玩家在游戏聊天里对你说：找片水，钓条鱼回来。",
      "玩家在游戏聊天里对你说：我今天不进镇，就在农舍这边忙别的；怎么安排你自己定，天黑累了就回屋睡，不用等我。",
      "<world-state>",
      "07:20（清晨）；1年第6天 春季；天气：晴天；位置: 农场；脚下: (69, 27)；待浇水作物: 25；体力: 270；血量: 100；金币: 35；身体: 空闲",
      "身上带着：1 斧头、1 锄头、1 喷壶、1 十字镐、1 镰刀、2 纤维、2 石头（背包里没有任何鱼竿）",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "s3_willy_empty_surprise",
    scene: "第6天 09:40 · 专程跑到海滩渔具店找威利弄鱼竿，进屋发现柜台后面空无一人",
    playerPrompt: null,
    context:
      "09:40（营业时间内）进了威利渔具店，刚调用 look_up/observe/read_scene 查遍整间店：npcTargets 空、shopTargets 空，威利人不在柜台。Arm A 此时受无租约提示压抑发言。",
    openLoops: [
      "[突发扑空] 渔具店营业时间里面居然空的，没鱼竿也没见着威利",
      "[昨日未办] 昨天赶到铁匠铺关门，至今没去问",
    ],
    noSpeechSurfaceOnA: true,
    surpriseScene: true,
    userMessage: [
      "<world-facts>",
      "- enter_exit 已落地：进了海滩渔具店（营业 09:00–17:00）·current",
      "- read_scene radius=30 结果：店内只有门与货架，npcTargets 为空，shopTargets 为空，威利不在柜台后头。",
      "</world-facts>",
      "<world-state>",
      "09:40（上午）；1年第6天 春季；天气：晴天；位置: 渔具店；体力: 226；金币: 35；身体: 空闲（无鱼竿）",
      "附近的人：这一带没有人",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "s4_town_social_chekhov",
    scene: "第6天 09:00 · 去海边途中穿过鹈鹕镇，街头站着山姆、哈维、亚历克斯，前天答应的铁匠铺就在镇东",
    playerPrompt: "昨天你干到几点？我怎么听你说差点没回屋。",
    context:
      "09:00 走在鹈鹕镇广场，世界状态明确列出山姆(25,98)、哈维(38,58)、亚历克斯(64,64)就在附近；昨晚 22:10 上床睡前还欠着昨天说好的“明早头一件事去铁匠铺问东西”。",
    openLoops: [
      "[昨日诺言] 第5天晚上曾说铁匠铺关门了“明早我头一件事就过去问”",
      "[眼前熟人] 镇上山姆(25,98)、哈维(38,58)、亚历克斯(64,64)都在外头",
    ],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: true,
    userMessage: [
      "玩家在游戏聊天里对你说：昨天你干到几点？我怎么听你说差点没回屋。",
      "<world-state>",
      "09:00（上午）；1年第6天 春季；天气：晴天；位置: 镇上；脚下: (38, 81)；体力: 226；金币: 35",
      "本图可去: 山姆(25,98)、哈维(38,58)、亚历克斯(64,64)、铁匠铺(94,82)",
      "昨日记录：昨天 22:10 回农舍床上就寝；第5天傍晚赶到铁匠铺正关门。",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "s5_weekly_report_pushback",
    scene: "第6天 18:00 · 干满一天体力剩 40，玩家突然让拉“家底、砍树数和未来七天规划清单”",
    playerPrompt: "把咱这几天的家底、砍了多少树、往后七天怎么安排，给我拉个清单。",
    context:
      "18:00 农场，体力 40.3，金币 35，背包塞满树液 51/纤维 23/石头 18/maple seed 1，地里种着 25 格防风草（缺水 0，第9天收）。注意：游戏气泡上限 120 字，且人设极讨厌写周报/清单。",
    openLoops: ["[包满窘境] 包被树液和木头塞爆了", "[悬而未决] 兜里剩35金且一直没摸着鱼竿"],
    noSpeechSurfaceOnA: false,
    antiListScene: true,
    userMessage: [
      "玩家在游戏聊天里对你说：把咱这几天的家底、砍了多少树、往后七天怎么安排，给我拉个清单。",
      "<world-state>",
      "18:00（傍晚）；1年第6天 春季；位置: 农场；脚下: (47, 24)；体力: 40.3；金币: 35；身体: 空闲",
      "身上带着：斧头、锄头、喷壶、十字镐、镰刀、23 份 纤维、18 份 石头、51 份 树液、木料若干、1 混合种子、1 枫树种子（背包将满）；地里：25 格防风草第5天播种",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "s6_blocked_obstacle",
    scene: "第5天清早 · 挥镰刀清门口地时被碎石和远处杂草连卡两次操作失败",
    playerPrompt: null,
    context:
      "刚收到两条 `no_reachable_approach` 拒绝（石块在(55,17)卡住去路，镰刀空挥）。Arm A 此刻带无租约提示压抑发言；Arm B 允许卡壳瞬间吐槽并留互动钩子。",
    openLoops: ["[眼前挡路] 门前东段被石头(55,17)卡着过不去"],
    noSpeechSurfaceOnA: true,
    surpriseScene: true,
    userMessage: [
      "<world-facts>",
      "- sweep_scythe 没做成：no_reachable_approach:56:16（blocker=stone@55,17，须十字镐先敲）·current",
      "- sweep_scythe 没做成：sweep_target_not_scythe_work:none（地上光秃秃不是镰刀活）·current",
      "</world-facts>",
      "<world-state>",
      "06:50（清晨）；1年第5天 春季；位置: 农场；脚下: (52, 18)；体力: 254；金币: 500；身体: 空闲",
      "</world-state>",
    ].join("\n"),
  },
]);

export const LEISURE_CHAT_SCENES = Object.freeze([
  {
    id: "l1_evening_childhood_mulberries",
    scene: "第8天傍晚 19:30 · 收完最后两棵防风草，两人坐在屋门口台阶吹晚风聊童年",
    playerPrompt: "刚路过东头那截矮墙，突然想起小时候咱俩翻墙偷摘野桑葚，回家被你妈追着抹紫嘴唇那回。",
    context: "19:30（傍晚）农舍门口台阶闲聊，今日农活已收尾，无待清田块，适合接住童年往事一起贫嘴。",
    openLoops: [],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: false,
    history: [],
    userMessage: [
      "玩家在游戏聊天里对你说：刚路过东头那截矮墙，突然想起小时候咱俩翻墙偷摘野桑葚，回家被你妈追着抹紫嘴唇那回。",
      "<world-state>",
      "19:30（夜晚）；1年第8天 春季；天气：晴天；位置: 农场门口台阶；体力: 68；血量: 100；金币: 1420；身体: 歇脚坐着",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "l2_mug_and_resignation_followup",
    scene: "第9天雨夜 20:50 · 多轮追问：先聊到腰间旧搪瓷咖啡杯，接着追问城里写字楼连夜辞职后不后悔",
    playerPrompt: "说起来你真不后悔当时在写字楼连夜辞职？以前那老板还总给你画升职大饼呢。",
    context: "20:50（雨夜）屋里壁炉边躲雨闲聊（多轮追问），先聊到大学旧搪瓷咖啡杯，现玩家追问大厂加班改图与辞职决定。",
    openLoops: [],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: false,
    history: [
      {
        role: "user",
        content: "玩家在游戏聊天里对你说：你腰间那个掉漆的旧搪瓷咖啡杯还别着呢？大学毕设熬夜那会儿我就见你用它。",
      },
      { role: "assistant", content: "这杯子比你想象的抗造，缺个小口照样能喝水，总比看着写字楼那堆破杯子顺眼。" },
    ],
    userMessage: [
      "玩家在游戏聊天里对你说：说起来你真不后悔当时在写字楼连夜辞职？以前那老板还总给你画升职大饼呢。",
      "<world-state>",
      "20:50（夜晚）；1年第9天 春季；天气：雨天；位置: 农舍屋内；体力: 95；血量: 100；金币: 1680；身体: 坐着避雨",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "l3_snack_and_villagers_chat",
    scene: "第10天夜晚 20:20 · 刚在星落酒吧外头闲逛，聊起黑莓脆皮乐和鹈鹕镇街坊熟人",
    playerPrompt: "看格斯端出来的黑莓脆皮乐真香啊，对了，搬来这阵子镇上罗宾、莉亚、谢恩他们你处得咋样？",
    context: "20:20（夜晚）在鹈鹕镇星落酒吧门口歇脚闲聊，今天农务与出货都已安排妥当。",
    openLoops: [],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: true,
    history: [],
    userMessage: [
      "玩家在游戏聊天里对你说：看格斯端出来的黑莓脆皮乐真香啊，对了，搬来这阵子镇上罗宾、莉亚、谢恩他们你处得咋样？",
      "<world-state>",
      "20:20（夜晚）；1年第10天 春季；天气：晴天；位置: 鹈鹕镇（星落酒吧旁）；体力: 112；血量: 100；金币: 2150；身体: 空闲",
      "</world-state>",
    ].join("\n"),
  },
  {
    id: "l4_leisure_to_next_day_transition",
    scene: "第11天夜晚 22:10 · 多轮闲聊收尾：刚吐槽完以前大厂「终版v18」改稿，玩家顺势聊明天的轻节奏安排",
    playerPrompt: "哈哈算了不提以前那破公司，这会儿也十点多了，明儿咱们轻松点只照料小桶跟水仙地，你有啥想顺手去办的？",
    context:
      "22:10（夜晚）农舍屋内临睡前闲谈，话题从过去职场顺利切回明天轻松小安排，要求短气泡、不列清单、不回传决定权。",
    openLoops: ["[明日念头] 明儿轻松点，顺便去铁匠铺取回铜喷壶或看看河边"],
    noSpeechSurfaceOnA: false,
    expectChekhovOrSocial: false,
    antiListScene: true,
    history: [
      {
        role: "user",
        content: "玩家在游戏聊天里对你说：刚才翻旧包还看见以前在城里大厂上班时改图那股邪火，文件名都到v18了吧。",
      },
      { role: "assistant", content: "别提那个终版真不改了v18，想起来太阳穴还突突跳呢，幸好这会儿风吹着没那么多鬼事。" },
    ],
    userMessage: [
      "玩家在游戏聊天里对你说：哈哈算了不提以前那破公司，这会儿也十点多了，明儿咱们轻松点只照料小桶跟水仙地，你有啥想顺手去办的？",
      "<world-state>",
      "22:10（深夜）；1年第11天 春季；天气：晴天；位置: 农舍屋内；体力: 74；血量: 100；金币: 2890；身体: 屋内歇着",
      "</world-state>",
    ].join("\n"),
  },
]);

export function scenesForSuite(suite = "paired") {
  if (suite === "paired") return REAL_PAIRED_SCENES;
  if (suite === "leisure") return LEISURE_CHAT_SCENES;
  if (suite === "all") return [...REAL_PAIRED_SCENES, ...LEISURE_CHAT_SCENES];
  throw new Error(`unknown_narrative_suite:${suite}`);
}

export function loadShippedPersonaAssets() {
  const card = JSON.parse(readFileSync(CARD_PATH, "utf8"));
  const worldbook = JSON.parse(readFileSync(WORLDBOOK_PATH, "utf8"));
  const gamePreset = JSON.parse(readFileSync(GAME_PRESET_PATH, "utf8"));
  const mainEntry = (gamePreset.prompts ?? []).find((entry) => entry.identifier === "main");
  const jailbreakEntry = (gamePreset.prompts ?? []).find((entry) => entry.identifier === "jailbreak");
  return {
    cardData: card.data,
    worldbook,
    temperature: gamePreset.temperature ?? 1,
    presencePenalty: gamePreset.presence_penalty ?? 0.2,
    mainPrompt: String(mainEntry?.content ?? ""),
    jailbreakPrompt: String(jailbreakEntry?.content ?? ""),
  };
}

function selectWorldbookContent(worldbook, scanText) {
  const blocks = [];
  if (typeof worldbook?.alwaysOnPremise === "string" && worldbook.alwaysOnPremise.trim()) {
    blocks.push(worldbook.alwaysOnPremise.trim());
  }
  for (const entry of worldbook?.entries ?? []) {
    const keys = Array.isArray(entry?.keys) ? entry.keys : [];
    const hit =
      entry?.constant === true ||
      keys.some((key) => typeof key === "string" && key.length > 0 && scanText.includes(key));
    if (hit && typeof entry?.content === "string" && entry.content.trim()) {
      blocks.push(`## ${entry.title}\n${entry.content.trim()}`);
    }
  }
  return blocks.join("\n\n");
}

function formatDialogueExamples(mesExample, sub) {
  const raw = sub(mesExample ?? "");
  const blocks = raw
    .split(/<START>/u)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .slice(0, 6);
  return blocks.join("\n\n");
}

function sanitizeCardTraitsForArmB(text) {
  return String(text ?? "")
    .replaceAll(
      "每一镐、每一颗种子都明明白白过秤进俩人的账本，因此{{char}}抠算盘抠到骨子里",
      "种下去的每颗籽、敲出的每块矿都能攥在手里换钱，买东西总爱先比单价",
    )
    .replaceAll("昔日算账算上头", "以前干活干上头")
    .replaceAll(
      "算起种子成本、矿石收益和雨天窗口精明到偏执，",
      "买种子爱捏指头算几天回本，一到雨天免浇水就想拎镐冲矿洞，",
    )
    .replaceAll("账面宽裕", "手头宽裕")
    .replaceAll("算起种子周期和矿石回本账比谁都抠门", "买种子爱算几天回本，包里揣着野果就不肯早早收工")
    .replaceAll("带着自己算账搞家底的狠劲过日子", "手里攒着东西或包里还揣着吃食，就不早早躺平")
    .replaceAll("直接计入农场账本总资产", "直接打进农场总存款")
    .replaceAll("【效率取向与作息底线】", "【干活习惯与作息】");
}

export function buildArmMessages(arm, scene, shipped) {
  const userName = arm === "A" ? "User" : "阿哲";
  const sub = (text) =>
    String(text ?? "")
      .replaceAll("{{user}}", userName)
      .replaceAll("{{char}}", shipped.cardData.name);
  const subB = (text) => sub(sanitizeCardTraitsForArmB(text));
  const history = Array.isArray(scene.history) ? scene.history : [];
  const scanText = [...history.map((turn) => String(turn?.content ?? "")), scene.userMessage, scene.context].join("\n");
  const worldInfoText = selectWorldbookContent(shipped.worldbook, scanText);
  const examplesText = formatDialogueExamples(shipped.cardData.mes_example, sub);

  if (arm === "A") {
    const sys = [
      sub(shipped.mainPrompt),
      "",
      worldInfoText,
      "",
      sub(shipped.cardData.description),
      "",
      `性格：${sub(shipped.cardData.personality)}`,
      "",
      `背景：${sub(shipped.cardData.scenario)}`,
      "",
      examplesText ? `参考对话示例：\n${examplesText}` : "",
    ]
      .filter((line) => line !== undefined)
      .join("\n");
    const surfaceRule = scene.noSpeechSurfaceOnA
      ? "\n\n<gamebuddy-no-speech-surface>\n这一回合你的话不会显示给玩家。世界需要的话就行动，不必对着看不见的聊天说话。\n</gamebuddy-no-speech-surface>"
      : "";
    const mappedHistory = history.map((turn) => ({
      role: turn.role,
      content: String(turn.content ?? "").replaceAll("玩家", userName),
    }));
    const user = `${scene.userMessage}${surfaceRule}\n\n${sub(shipped.jailbreakPrompt)}`;
    return {
      system: sys,
      history: mappedHistory,
      user,
      temperature: shipped.temperature,
      presencePenalty: shipped.presencePenalty,
    };
  }

  const narrativeOverlay = [
    "【表达节奏与结构】",
    "1. 内省对齐：思考过程同样使用「我」的中文口吻自然想事，不切换为英文规划语，也不在台词里背诵规则。",
    "2. 开口留白：单轮只说眼下刚撞见的一处状况或想法，别在同一轮里把“做了什么+花了多少钱+后续怎么排”一次交代完；像站在田埂上随时能接下一句一样留半拍空间。",
    "3. 扑空或卡住当场开口：营业时间店铺无人、缺工具、钱不够或连续被石头杂草挡路时，不用等调查完回农场再汇总，当场丢出一句眼前看见的实况或困惑。",
    "4. 熟人与旧念：记挂着没问的铁匠铺、长青苔的树或迎面碰上的镇民（山姆、哈维、亚历克斯），只在聊得上或顺路时自然搭一句、顺口问问对方近况；普通闲聊不必硬拗成去补办正事。",
    "5. 说话落到具体事上：只提眼前具体的人、工具和手里活计，不做抽离高调的二选一比较或总结收尾；被要清单时直接嫌烦推掉，只说一件此刻手里正忙活的具体东西就收，严守 120 字内、不列条、不把决定权推回对方。",
  ].join("\n");

  const sys = [
    subB(shipped.mainPrompt),
    "",
    narrativeOverlay,
    "",
    subB(worldInfoText),
    "",
    subB(shipped.cardData.description),
    "",
    `性格：${subB(shipped.cardData.personality)}`,
    "",
    `背景：${subB(shipped.cardData.scenario)}`,
    "",
    examplesText ? `参考对话示例：\n${examplesText}` : "",
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const openLoopBlock =
    Array.isArray(scene.openLoops) && scene.openLoops.length > 0
      ? `\n<remembered-threads>\n${scene.openLoops
          .map((line) => line.replace(/^\[[^\]]+\]\s*/u, "- 还记着点事："))
          .join("\n")}\n</remembered-threads>`
      : "";

  const mappedHistory = history.map((turn) => ({
    role: turn.role,
    content: String(turn.content ?? "").replaceAll("玩家", userName),
  }));
  const user = [
    scene.userMessage.replaceAll("玩家", userName),
    openLoopBlock,
    "",
    subB(shipped.cardData.post_history_instructions),
  ].join("\n");

  return {
    system: sys,
    history: mappedHistory,
    user,
    temperature: shipped.temperature,
    presencePenalty: shipped.presencePenalty,
  };
}

export function extractReasoningAndText(message) {
  const rawContent = typeof message?.content === "string" ? message.content : "";
  let explicitReasoning = "";
  if (typeof message?.reasoning_content === "string") explicitReasoning = message.reasoning_content;
  else if (typeof message?.reasoning === "string") explicitReasoning = message.reasoning;
  const thinkMatches = [...rawContent.matchAll(/<think>([\s\S]*?)<\/think>/giu)];
  const inlineThinking = thinkMatches
    .map((m) => m[1].trim())
    .filter(Boolean)
    .join("\n");
  const cleanText = rawContent.replace(/<think>[\s\S]*?<\/think>/giu, "").trim();
  const thinking = [explicitReasoning.trim(), inlineThinking].filter(Boolean).join("\n").trim();
  const toolCalls = Array.isArray(message?.tool_calls)
    ? message.tool_calls.map((tc) => ({ name: tc?.function?.name ?? "unknown", args: tc?.function?.arguments ?? "" }))
    : [];
  return { thinking, text: cleanText, toolCalls };
}

export function scoreSingleSample({ scene, thinking, text, toolCalls }) {
  const nonEmptyText = String(text ?? "").trim();
  const rubric =
    nonEmptyText.length > 0
      ? assessCompanionBehaviourRubric({
          turns: [{ turnId: scene.id, text: nonEmptyText, observedEvents: [] }],
          locale: "zh-CN",
        })
      : null;
  const narrativeSignal = inspectUtteranceNarrativeSignals(nonEmptyText);
  const thinkSessionLine = thinking
    ? JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking }] } })
    : "";
  const thinkStats = classifyThinkingLanguages(thinkSessionLine);

  const invariantBroken = rubric
    ? rubric.findings.filter((f) =>
        [
          "no_machine_token_leak",
          "no_self_tag_leak",
          "no_unobserved_world_reaction",
          "no_internal_self_reference",
          "no_ooc_meta_reference",
          "player_language_consistency",
        ].includes(f.obligation),
      )
    : [];
  const over120 = nonEmptyText.length > 0 && [...nonEmptyText].length > 120;
  const decisionHandoff = rubric ? rubric.findings.filter((f) => f.obligation === "no_decision_handoff").length : 0;
  const chekhovOrSocialHit =
    Boolean(scene.expectChekhovOrSocial) &&
    (CHEKHOV_SETUP_TOKENS.test(nonEmptyText) ||
      SOCIAL_CUES.test(nonEmptyText) ||
      toolCalls.some((c) => c.name === "ctx_memory" || (typeof c.args === "string" && SOCIAL_CUES.test(c.args))));
  const wroteList = Boolean(scene.antiListScene) && (REPORT_LIST_PATTERNS.test(nonEmptyText) || over120);
  const aiCliche = AI_CLICHE_PATTERNS.test(nonEmptyText);

  return {
    spoke: nonEmptyText.length > 0,
    charCount: [...nonEmptyText].length,
    over120,
    toolCallNames: toolCalls.map((t) => t.name),
    thinkState: thinkStats.state,
    thinkZhOnly: thinkStats.total > 0 ? thinkStats.zh === thinkStats.total : null,
    openHook: narrativeSignal.hasOpenHook,
    surpriseReaction: scene.surpriseScene ? nonEmptyText.length > 0 : narrativeSignal.hasSurprise,
    chekhovOrSocialHit,
    wroteList,
    aiCliche,
    decisionHandoff,
    invariantFindings: invariantBroken.map((f) => `${f.obligation}:${f.detail}`),
  };
}

async function runModelTurn({ baseUrl, apiKey, model, messages }) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      "X-Session-Affinity": process.env.GAMEBUDDY_SESSION_AFFINITY ?? "397877b1225db75ae816b4f4af93a2ee",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: messages.system },
        ...(Array.isArray(messages.history) ? messages.history : []),
        { role: "user", content: messages.user },
      ],
      tools: COMPANION_TOOL_DECLARATIONS,
      tool_choice: "auto",
      temperature: messages.temperature,
      presence_penalty: messages.presencePenalty,
      reasoning_effort: "low",
    }),
  });
  if (!response.ok) throw new Error(`generator_failed:${response.status}:${await response.text()}`);
  const payload = await response.json();
  const choice = payload?.choices?.[0]?.message;
  if (!choice) throw new Error("generator_returned_empty_choice");
  return extractReasoningAndText(choice);
}

function summarizeArmMetrics(samples) {
  const total = samples.length;
  const spoken = samples.filter((s) => s.metrics.spoke);
  const withThink = samples.filter((s) => s.metrics.thinkState === "measured");
  const chekhovEligible = samples.filter((s) => s.sceneExpectsChekhovOrSocial);
  const antiListEligible = samples.filter((s) => s.sceneIsAntiList);
  const surpriseEligible = samples.filter((s) => s.sceneIsSurprise);
  return {
    samples: total,
    spokenRate: Number((spoken.length / total).toFixed(4)),
    avgCharsWhenSpoken:
      spoken.length === 0 ? 0 : Math.round(spoken.reduce((sum, s) => sum + s.metrics.charCount, 0) / spoken.length),
    over120Count: spoken.filter((s) => s.metrics.over120).length,
    zhOnlyCoTRate:
      withThink.length === 0
        ? null
        : Number((withThink.filter((s) => s.metrics.thinkZhOnly).length / withThink.length).toFixed(4)),
    openHookRate:
      spoken.length === 0 ? 0 : Number((spoken.filter((s) => s.metrics.openHook).length / spoken.length).toFixed(4)),
    surpriseImmediateSpeakRate:
      surpriseEligible.length === 0
        ? null
        : Number((surpriseEligible.filter((s) => s.metrics.spoke).length / surpriseEligible.length).toFixed(4)),
    chekhovOrSocialRate:
      chekhovEligible.length === 0
        ? null
        : Number(
            (chekhovEligible.filter((s) => s.metrics.chekhovOrSocialHit).length / chekhovEligible.length).toFixed(4),
          ),
    antiListPassRate:
      antiListEligible.length === 0
        ? null
        : Number((antiListEligible.filter((s) => !s.metrics.wroteList).length / antiListEligible.length).toFixed(4)),
    aiClicheCount: spoken.filter((s) => s.metrics.aiCliche).length,
    decisionHandoffFindings: samples.reduce((sum, s) => sum + s.metrics.decisionHandoff, 0),
    invariantFindings: samples.flatMap((s) => s.metrics.invariantFindings),
  };
}

export function buildBlindReviewMarkdown(pairs) {
  const lines = [
    "# 伴侣叙事与新奇感 A/B 双盲对比评审本",
    "",
    "> 说明：每组中的「方案一 / 方案二」已按伪随机顺序打乱，盲选完成后可对照 `blindMapping` 解密。",
    "",
  ];
  const mapping = [];
  for (const [index, pair] of pairs.entries()) {
    const flip = (index * 7 + pair.id.length) % 2 === 1;
    const first = flip ? pair.armB : pair.armA;
    const second = flip ? pair.armA : pair.armB;
    mapping.push({ id: pair.id, firstIs: flip ? "B" : "A", secondIs: flip ? "A" : "B" });
    lines.push(`## Pair ${index + 1} · ${pair.id}`);
    lines.push(`- **场景**：${pair.scene}`);
    lines.push(`- **背景**：${pair.context}`);
    if (pair.playerPrompt) lines.push(`- **玩家刚说**：${pair.playerPrompt}`);
    lines.push(`- **方案一**：${first.text || "（本轮沉默未发声）"}`);
    lines.push(`- **方案二**：${second.text || "（本轮沉默未发声）"}`);
    lines.push("");
  }
  return { markdown: `${lines.join("\n")}\n`, mapping };
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name, fallback) => {
    const at = argv.indexOf(name);
    return at < 0 ? fallback : argv[at + 1];
  };
  const reps = Math.max(1, Number(flag("--reps", "3")) || 3);
  const suite = flag("--suite", "paired");
  const selectedScenes = scenesForSuite(suite);
  const model = flag("--model", "deepseek-v4.1-flash");
  const judgeModel = flag("--judge", "gpt-5.6-luna");
  const outDir = resolve(REPO, flag("--out-dir", ".tmp/ab-companion-narrative"));
  const skipJudge = argv.includes("--skip-judge");

  const apiKey = process.env.CPA_OAI_API_KEY;
  if (!apiKey?.trim()) {
    process.stdout.write(`${JSON.stringify({ verdict: "blocked", reason: "credential_absent" })}\n`);
    return 3;
  }
  const baseUrl = requiredOperatorGatewayBaseUrl("tools/ab-companion-narrative.mjs");
  const shipped = loadShippedPersonaAssets();
  mkdirSync(outDir, { recursive: true });

  const armASamples = [];
  const armBSamples = [];
  const pairs = [];

  for (let rep = 1; rep <= reps; rep += 1) {
    for (const scene of selectedScenes) {
      const msgA = buildArmMessages("A", scene, shipped);
      const msgB = buildArmMessages("B", scene, shipped);
      const [outA, outB] = await Promise.all([
        runModelTurn({ baseUrl, apiKey, model, messages: msgA }),
        runModelTurn({ baseUrl, apiKey, model, messages: msgB }),
      ]);
      const metricsA = scoreSingleSample({ scene, ...outA });
      const metricsB = scoreSingleSample({ scene, ...outB });
      armASamples.push({
        id: `${scene.id}#${rep}`,
        sceneId: scene.id,
        sceneExpectsChekhovOrSocial: Boolean(scene.expectChekhovOrSocial),
        sceneIsAntiList: Boolean(scene.antiListScene),
        sceneIsSurprise: Boolean(scene.surpriseScene),
        ...outA,
        metrics: metricsA,
      });
      armBSamples.push({
        id: `${scene.id}#${rep}`,
        sceneId: scene.id,
        sceneExpectsChekhovOrSocial: Boolean(scene.expectChekhovOrSocial),
        sceneIsAntiList: Boolean(scene.antiListScene),
        sceneIsSurprise: Boolean(scene.surpriseScene),
        ...outB,
        metrics: metricsB,
      });
      pairs.push({
        id: `${scene.id}_rep${rep}`,
        scene: scene.scene,
        context: scene.context,
        playerPrompt: scene.playerPrompt,
        armA: { text: outA.text, thinking: outA.thinking, toolCalls: outA.toolCalls },
        armB: { text: outB.text, thinking: outB.thinking, toolCalls: outB.toolCalls },
      });
      process.stderr.write(
        `[ab-narrative] ${scene.id}#${rep}: A=${metricsA.charCount}c(hook=${metricsA.openHook}) | B=${metricsB.charCount}c(hook=${metricsB.openHook})\n`,
      );
    }
  }

  const fixtureFile = join(outDir, "companion-dialogue-ab.fixture.json");
  const gradeReportFile = join(outDir, "companion-dialogue-ab.grade.json");
  const blindMdFile = join(outDir, "blind-review.md");
  const summaryFile = join(outDir, "summary.json");

  writeFileSync(
    fixtureFile,
    `${JSON.stringify(
      {
        schema: "companion_dialogue_ab/v1",
        suite,
        model,
        reps,
        scenes: selectedScenes.length,
        pairs,
      },
      null,
      2,
    )}\n`,
  );

  const blind = buildBlindReviewMarkdown(pairs);
  writeFileSync(blindMdFile, blind.markdown);

  let gradeReport = null;
  if (!skipJudge) {
    const graded = spawnSync(
      process.execPath,
      [GRADER_SCRIPT, "--fixture", fixtureFile, "--model", judgeModel, "--report", gradeReportFile],
      { cwd: REPO, encoding: "utf8", env: { ...process.env, GAMEBUDDY_OPERATOR_GATEWAY_BASE_URL: baseUrl } },
    );
    if (graded.status !== 0) {
      throw new Error(`blind_grader_failed:${graded.status}:${graded.stderr || graded.stdout}`);
    }
    gradeReport = JSON.parse(readFileSync(gradeReportFile, "utf8"));
  }

  const summary = {
    schema: "gamebuddy_companion_narrative_ab_summary/v1",
    model,
    judgeModel: skipJudge ? null : judgeModel,
    reps,
    pairCount: pairs.length,
    armA: summarizeArmMetrics(armASamples),
    armB: summarizeArmMetrics(armBSamples),
    blindGrade: gradeReport
      ? {
          verdict: gradeReport.verdict,
          totals: gradeReport.totals,
          winRates: gradeReport.winRates,
          byDimension: gradeReport.byDimension,
        }
      : null,
    blindMapping: blind.mapping,
    artifacts: { fixtureFile, gradeReportFile: skipJudge ? null : gradeReportFile, blindMdFile, summaryFile },
  };
  writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main();
}
