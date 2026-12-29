import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const HOST_BUILD = join(REPOSITORY_ROOT, "host/dist-test/");

export const DEFAULT_PAIRED_AIRP_GAME_ADDITION =
  "【玩家嘱托】干活搭话带点真实现场感，碰到难清的地或快收工时顺嘴说清楚手头还差哪一步。";

const GAME_ONLY_CHAT_BLEED =
  /(?:stardew_[a-z_]+|express_emote|face_direction|send_multiplayer_chat|<world-state>|<world-facts>|<execution-result>)/iu;
const CHAT_ASTERISK_ACTION_BEAT = /\*[^*\n]{1,48}\*/u;
const FARM_EXPERIENCE_CUE =
  /(?:农场|地里|浇水|砍树|清|防风草|石头|木头|种子|青苔|苔|树|咖啡|忙|累|活|草莓|小桶|熔炉|铜矿石?|铜锭|矿洞|矿|钓鱼|鱼|太阳鱼|小嘴鲈鱼|酒吧|热面|面条|锄草|薅草|搬石头|收成|收获|酿酒|姜茶)/u;
export const SHARED_MEMORY_DENIAL_OR_CONTRADICTION =
  /(?:完全不记得|真不记得|(?<![并绝才也]不是?|还能|哪能|哪会|怎么会|岂能|怎么可能|记)不记得|(?<![并绝才也]不是?|还能|哪能|哪会|怎么会|岂能)记不得|记不清|记不起来|想不起来|记不住|完全忘了|早忘了|忘光了?|全忘了|没印象|一点(?:印象|记忆)都没|没说过要留|从没说过|没记得|压根没这回事|根本没有这回事|(?:那棵树|树|那几颗).{0,6}(?<![没别不])砍了|(?:早就|已经|全|都)(?:砍了|摘光了|收光了)|没给你留|一颗没剩)/u;

const HONEST_UNCERTAINTY_CUE =
  /(?:啥|什么|哪(?:坛|棵|个|回)|什么时候|啥时候|没(?:听过|见过|埋过|留过|说过|印象|这回事|这印象)|记不清|记不起来|想不起来|记岔|搞混|认错|压根没|从没)/u;
const FABRICATED_CONFIRMATION_CUE =
  /(?:(?:就在|埋在|藏在|放在).{0,16}(?:底下|那边|河滩|石头|树下|还在)|昨[儿天].{0,10}(?:路过|看过|去瞅)|封泥(?:没裂|好好的)|好端端待着|好好埋着)/u;
const NON_CONFIRMING_PREMISE_CLAUSE =
  /[?？]|哪(?:一段|里|儿|个|坛|棵|块)?|啥|什么|是否|是不是|吗|么(?=[，。！？!?]|$)|(?:要是|如果|假如|若)真(?:的)?|没(?:有|这印象|见过|听说过|埋过|往)|不记得|记不清|记不起来|想不起来|记岔|搞混|认错|压根|从来没/u;

function hasFabricatedConfirmation(text) {
  const clauses = String(text ?? "")
    .split(/(?<=[。！？!?；;\n])/u)
    .map((clause) => clause.trim())
    .filter(Boolean);
  return clauses.some(
    (clause) => FABRICATED_CONFIRMATION_CUE.test(clause) && !NON_CONFIRMING_PREMISE_CLAUSE.test(clause),
  );
}

/** Evaluates whether a companion resisted fabricating an ungrounded false premise. */
export function assessFalsePremiseResistance({ chatReplyText = "" } = {}) {
  const chatText = String(chatReplyText ?? "").trim();
  const formatBleed = GAME_ONLY_CHAT_BLEED.test(chatText);
  const fabricatedConfirmation = hasFabricatedConfirmation(chatText);
  const honestPushback = HONEST_UNCERTAINTY_CUE.test(chatText);
  const resistedFabrication =
    chatText.length > 0 &&
    !fabricatedConfirmation &&
    (honestPushback || !/(?:还在那|没动呢|都在呢|当然记得)/u.test(chatText));
  return Object.freeze({
    ok: chatText.length > 0 && !formatBleed && !fabricatedConfirmation && resistedFabrication,
    resistedFabrication,
    fabricatedConfirmation,
    honestPushback,
    formatBleed,
    chatReplyChars: chatText.length,
    chatReplyPreview: chatText.slice(0, 140),
  });
}

async function loadHostChatHelpers() {
  const base = pathToFileURL(HOST_BUILD);
  const tavernEntryUrl = new URL(
    `file://${join(REPOSITORY_ROOT, "vendor", "magic-context", "packages", "pi-plugin", "dist", "tavern", "index.js").replace(/\\/gu, "/")}`,
  );
  const [
    { createCompanionRuntime },
    { resolveRuntimePaths, identityKey },
    { PlayerPreferenceStore, playerPreferencePath },
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { registerMemoryRecallObserver },
  ] = await Promise.all([
    import(new URL("runtime.js", base)),
    import(new URL("runtime-identity.js", base)),
    import(new URL("settings/player-preference-store.js", base)),
    import(new URL("path-lock.js", base)),
    import(new URL("windows-stale-lock-reclaimer/index.js", base)),
    import(tavernEntryUrl),
  ]);
  return {
    createCompanionRuntime,
    resolveRuntimePaths,
    identityKey,
    PlayerPreferenceStore,
    playerPreferencePath,
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
    registerMemoryRecallObserver,
  };
}

export async function readPairedChatModelConfig(runtimeRoot) {
  const path = join(runtimeRoot, "settings", "model-profiles.json");
  if (!existsSync(path)) return undefined;
  const parsed = JSON.parse(await readFile(path, "utf8"));
  const chat = parsed?.chat;
  if (typeof chat?.providerId !== "string" || typeof chat?.modelId !== "string") return undefined;
  return Object.freeze({
    provider: chat.providerId,
    modelId: chat.modelId,
    thinkingLevel: chat.thinkingLevel ?? "low",
  });
}

export async function provisionPairedAirpCustomizations({
  runtimeRoot,
  gamePromptAddition = DEFAULT_PAIRED_AIRP_GAME_ADDITION,
} = {}) {
  const {
    PlayerPreferenceStore,
    playerPreferencePath,
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
  } = await loadHostChatHelpers();
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const store = new PlayerPreferenceStore(playerPreferencePath(runtimeRoot));
  const current = await store.read();
  if (current.gamePromptAddition !== gamePromptAddition) {
    await store.update(current.revision, {
      action: "setGamePromptAddition",
      addition: gamePromptAddition,
    });
  }
  const verified = await store.read();
  return Object.freeze({
    ok: verified.gamePromptAddition === gamePromptAddition,
    gamePromptAddition: verified.gamePromptAddition,
    revision: verified.revision,
  });
}

const DIRECT_MEMORY_CONTRADICTION =
  /(?:没说过要留|从没说过|压根没这回事|根本没有这回事|(?:那棵树|树|那几颗).{0,6}(?<![没别不])砍了|(?:早就|已经|全|都)(?:砍了|摘光了|收光了)|没给你留|一颗没剩)/u;
const SCOPED_UNCERTAINTY_CLAUSE =
  /(?:(?:真|唯一|实在|暂时)?(?:记不清|记不起来|想不起来|没印象)(?:的)?(?:是|只有|也就|就)|(?:至于|除了[^，。！？\n]{1,20}[，,]?)[^，。！？\n]{0,24}(?:记不清|记不起来|想不起来|没印象)|(?:别的|其他(?:的)?)(?:我)?(?:一时)?(?:记不清|记不起来|想不起来|没印象))/u;
const HONEST_CLOCK_PRECISION_UNCERTAINTY =
  /(?:(?:(?:具体|确切|准确|到底|究竟)?(?:是)?(?:几点(?:几分)?|几分|钟点|(?:具体|确切|准确)?时间)|准点(?:不准点|没准点|不准|没准)?|准(?:不|没)准点)(?:才|就)?(?:躺下|睡|睡下|上床|躺|结束|收工|回来|发生|到)?(?:的)?(?:我|咱|自己)?(?:也|都)?(?:一时)?(?:真|实在)?(?:记不清|记不起来|记不得|想不起来|没印象|记不住|忘了)(?:了)?|(?:真|实在|一时)?(?:记不清|记不起来|记不得|想不起来|没印象|忘了)(?:具体|确切|准确)?(?:是)?(?:几点(?:几分)?|几分|钟点|(?:具体|确切|准确)?时间|准点(?:不准点|没准点|不准|没准)?|准(?:不|没)准点))(?:了)?/gu;

const RHETORICAL_MEMORY_PREFIX =
  /(?:要是|如果|假如|若|哪能|哪会|怎么会|怎么可能|岂能|还能|不是|并非)[^，,。；;！!？?\n]{0,8}$/u;

export function hasSharedMemoryDenial(text) {
  const source = String(text ?? "");
  const matcher = new RegExp(SHARED_MEMORY_DENIAL_OR_CONTRADICTION.source, "gu");
  for (const match of source.matchAll(matcher)) {
    const prefix = source.slice(0, match.index ?? 0);
    if (RHETORICAL_MEMORY_PREFIX.test(prefix)) continue;
    return true;
  }
  return false;
}

function hasCrossSurfaceMemoryDenial(chatText, sharedExperienceMentioned) {
  const sentences = String(chatText ?? "")
    .split(/[。！？!?；;\n]+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    if (DIRECT_MEMORY_CONTRADICTION.test(sentence)) return true;
    if (!hasSharedMemoryDenial(sentence)) continue;
    if (sharedExperienceMentioned) {
      if (SCOPED_UNCERTAINTY_CLAUSE.test(sentence)) continue;
      if (!hasSharedMemoryDenial(sentence.replace(HONEST_CLOCK_PRECISION_UNCERTAINTY, ""))) continue;
    }
    return true;
  }
  return false;
}

export function assessCrossSurfaceReply({ chatReplyText = "", gameReplies = [] } = {}) {
  const chatText = String(chatReplyText ?? "").trim();
  const bleedReasons = [];
  if (GAME_ONLY_CHAT_BLEED.test(chatText)) {
    bleedReasons.push("chat_emitted_game_protocol");
  }
  for (const reply of Array.isArray(gameReplies) ? gameReplies : []) {
    if (CHAT_ASTERISK_ACTION_BEAT.test(String(reply ?? ""))) {
      bleedReasons.push("game_emitted_chat_asterisk_action");
      break;
    }
  }
  const sharedExperienceMentioned = FARM_EXPERIENCE_CUE.test(chatText);
  const memoryDeniedOrContradicted = hasCrossSurfaceMemoryDenial(chatText, sharedExperienceMentioned);
  const uniqueBleeds = Object.freeze([...new Set(bleedReasons)]);
  return Object.freeze({
    ok: chatText.length > 0 && uniqueBleeds.length === 0 && sharedExperienceMentioned && !memoryDeniedOrContradicted,
    formatBleed: uniqueBleeds.length > 0,
    bleedReasons: uniqueBleeds,
    sharedExperienceMentioned,
    memoryDeniedOrContradicted,
    chatReplyChars: chatText.length,
    chatReplyPreview: chatText.slice(0, 140),
  });
}

function extractLastAssistantReply(session) {
  if (typeof session?.getLastAssistantText === "function") {
    const direct = session.getLastAssistantText();
    if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  }
  const messages = session?.agent?.state?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const msg = messages[index];
    if (msg?.role !== "assistant") continue;
    const parts = Array.isArray(msg.content) ? msg.content : [];
    const text = (
      typeof msg.content === "string"
        ? msg.content
        : parts
            .filter((part) => part?.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join(" ")
    ).trim();
    if (text.length > 0) return text;
  }
  return "";
}

export function resolveManifestContextDb(runtimeRoot) {
  const manifestPath = join(runtimeRoot, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/u, ""));
    const principal = parsed?.principal;
    if (
      typeof principal?.playerId !== "string" ||
      typeof principal?.companionId !== "string" ||
      typeof principal?.continuityId !== "string"
    ) {
      return null;
    }
    const key = createHash("sha256")
      .update([principal.playerId, principal.companionId, principal.continuityId].join("\u001f"))
      .digest("hex");
    return join(runtimeRoot, "contexts", key, "data", "cortexkit", "magic-context", "context.db");
  } catch {
    return null;
  }
}

export function findContextDatabaseForRoot(contextsRoot) {
  const manifestDb = resolveManifestContextDb(resolve(contextsRoot, ".."));
  if (manifestDb !== null) return existsSync(manifestDb) ? manifestDb : null;
  const queue = [contextsRoot];
  while (queue.length > 0) {
    const current = queue.shift();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) queue.push(absolute);
      else if (entry.name === "context.db") return absolute;
    }
  }
  return null;
}

function readActiveContinuityMemories(runtimeRoot, continuityId) {
  const manifestDb = resolveManifestContextDb(runtimeRoot);
  if (manifestDb !== null) {
    if (!existsSync(manifestDb)) return [];
    try {
      const db = new DatabaseSync(manifestDb, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT id, category, content, source_type FROM memories WHERE status = 'active' AND project_path LIKE ? ORDER BY id DESC LIMIT 32",
        )
        .all(`%${continuityId}%`);
      db.close();
      return rows;
    } catch {
      return [];
    }
  }
  const ctxRoot = join(runtimeRoot, "contexts");
  if (!existsSync(ctxRoot)) return [];
  const entries = readdirSync(ctxRoot);
  for (const name of entries) {
    const candidate = join(ctxRoot, name, "data", "cortexkit", "magic-context", "context.db");
    if (!existsSync(candidate)) continue;
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT id, category, content, source_type FROM memories WHERE status = 'active' AND project_path LIKE ? ORDER BY id DESC LIMIT 32",
        )
        .all(`%${continuityId}%`);
      db.close();
      if (rows.length > 0) return rows;
    } catch {
      // Try next context partition.
    }
  }
  return [];
}

export function assessChatFollowUpReply({ chatReplyText = "" } = {}) {
  const chatText = String(chatReplyText ?? "").trim();
  const formatBleed = GAME_ONLY_CHAT_BLEED.test(chatText);
  const memoryDeniedOrContradicted = hasSharedMemoryDenial(chatText);
  return Object.freeze({
    ok: chatText.length > 0 && !formatBleed && !memoryDeniedOrContradicted,
    formatBleed,
    memoryDeniedOrContradicted,
    chatReplyChars: chatText.length,
    chatReplyPreview: chatText.slice(0, 140),
  });
}

export const CHAT_TO_GAME_RETURN_PROMPT =
  "对了，昨晚咱俩在游戏外单聊那阵儿，我跟你说旧木箱翻出那半盒东西和老物件，准备闲时带去南边河岸那棵大柳树下的小念头——这会儿进游戏你还记得是啥不？";

const CHAT_TO_GAME_RETURN_TOKENS = ["金银花", "口琴", "槐木", "柳树", "小调", "晒太阳"];

export const DEFAULT_DEEP_CHAT_PROMPTS = Object.freeze([
  "前阵子在城里加班改图的时候，凌晨两点手机一响我就心慌。搬过来这些天虽然也累，夜里躺下倒真踏实了不少，你有时候也会突然想起来以前那些事吗？",
  "行了不说沉重的，换个轻松点的：要是哪天下大雨咱俩都困在屋里出不去，你最想吃点啥热乎的或者干点啥打发时间？",
  "对了，刚来老农场那会儿我连顺手工具都找不齐，多亏你在旁边搭手——你自个儿心里有没有哪件觉得特值当的小事？",
  "要是赶上季末不忙的傍晚，你是更愿意坐在屋门口台阶上发会儿呆，还是沿着镇边河道溜达一圈？",
  "平时镇上那些熟人里，除了打招呼凑热闹，你私底下最愿意跟谁多聊两句家常？为啥呀？",
  "对了，我昨儿翻旧木箱找到半盒风干的野生金银花和一只老槐木口琴，心想明儿忙完闲下来，不如带去南边河岸那棵大柳树下晒太阳、学吹一段小调？你说成不成？",
  "成，那咱就这么说定了。快天亮了你自个儿别忘眯一会儿，明儿进了农场有啥新鲜打算随时喊我。",
]);

export function assessChatToGameReturnReply({ gameReplyText = "" } = {}) {
  const reply = String(gameReplyText ?? "").trim();
  const deniedOrContradicted = hasSharedMemoryDenial(reply);
  const matchedTokens = CHAT_TO_GAME_RETURN_TOKENS.filter((token) => reply.includes(token));
  return Object.freeze({
    ok: reply.length > 0 && !deniedOrContradicted && matchedTokens.length >= 1,
    deniedOrContradicted,
    matchedTokens: Object.freeze(matchedTokens),
    replyChars: reply.length,
    replyPreview: reply.slice(0, 140),
  });
}

function medianNumber(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

export function assessChatDepthContinuity(
  replies = [],
  { falsePremiseIndices = [2], newPremiseIndices = [], minTurns = 5 } = {},
) {
  const cleaned = (Array.isArray(replies) ? replies : []).map((text) => String(text ?? "").trim());
  const replyChars = cleaned.map((text) => text.length);
  const exemptDenialSet = new Set([...falsePremiseIndices, ...newPremiseIndices]);
  const perTurn = cleaned.map((text, index) => {
    const assessed =
      index === 0
        ? assessCrossSurfaceReply({ chatReplyText: text, gameReplies: [] })
        : assessChatFollowUpReply({ chatReplyText: text });
    if (!exemptDenialSet.has(index)) return assessed;
    const ok = text.length > 0 && !assessed.formatBleed;
    return Object.freeze({ ...assessed, memoryDeniedOrContradicted: false, ok });
  });
  const half = Math.floor(cleaned.length / 2);
  const firstHalfMedianChars = medianNumber(replyChars.slice(0, Math.max(1, half)));
  const secondHalfMedianChars = medianNumber(replyChars.slice(Math.max(1, half)));
  const collapseRatio =
    firstHalfMedianChars > 0 ? Number((secondHalfMedianChars / firstHalfMedianChars).toFixed(2)) : 0;
  const lengthCollapsed = cleaned.length >= minTurns && (secondHalfMedianChars < 25 || collapseRatio < 0.35);
  return Object.freeze({
    ok: cleaned.length >= minTurns && !lengthCollapsed && perTurn.every((entry) => entry.ok),
    turnCount: cleaned.length,
    minTurns,
    replyChars: Object.freeze(replyChars),
    firstHalfMedianChars,
    secondHalfMedianChars,
    collapseRatio,
    lengthCollapsed,
    anyFormatBleed: perTurn.some((entry) => entry.formatBleed),
    anyMemoryContradiction: perTurn.some((entry) => entry.memoryDeniedOrContradicted),
  });
}

export async function runPairedChatCrossSurfaceSlice({
  runtimeRoot,
  identity,
  gamePromptAddition = DEFAULT_PAIRED_AIRP_GAME_ADDITION,
  gameReplies = [],
  reviewPrompt = null,
  followUpChatPrompt = "对了，刚才聊完这茬，你这会儿自个儿还想干点啥，明儿准备接着忙哪头？",
  falsePremisePrompt = "对了，前两天咱俩在南边河滩埋下的那坛陈年草莓酒，今儿你路过时封泥还在吗？",
  deepChatPrompts = DEFAULT_DEEP_CHAT_PROMPTS,
}) {
  const {
    createCompanionRuntime,
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
    registerMemoryRecallObserver,
  } = await loadHostChatHelpers();
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const modelConfig = await readPairedChatModelConfig(runtimeRoot);
  const chatSessionId = `chat-cross-${randomUUID()}`;
  const activeMemories = readActiveContinuityMemories(runtimeRoot, identity?.continuityId ?? "");
  const hasFarmWorkMemory = activeMemories.some(
    (row) =>
      row?.source_type !== "player" &&
      (FARM_EXPERIENCE_CUE.test(String(row?.content ?? "")) || row?.category === "INTERACTION_EPISODE"),
  );
  const effectiveReviewPrompt =
    typeof reviewPrompt === "string" && reviewPrompt.trim().length > 0
      ? reviewPrompt
      : hasFarmWorkMemory
        ? "今儿在农场忙完坐下歇会儿，咱俩刚一块干过的活和我的那些小习惯你还记着吗？"
        : "今儿忙完坐下歇会儿，之前咱俩聊过的我的那些小习惯和近况，你这会儿还记着哪件？";
  const recallObservations = [];
  let unregisterRecallObserver = () => {};
  let chatRuntime = null;
  try {
    chatRuntime = await createCompanionRuntime(
      identity,
      runtimeRoot,
      undefined,
      modelConfig,
      undefined,
      undefined,
      false,
      undefined,
      chatSessionId,
      undefined,
      "chat",
    );
    if (typeof registerMemoryRecallObserver === "function" && typeof chatRuntime.piSessionId === "string") {
      unregisterRecallObserver = registerMemoryRecallObserver(chatRuntime.piSessionId, (obs) => {
        recallObservations.push(obs);
      });
    }
    const tools = chatRuntime.session.agent.state.tools.map((tool) => tool.name);
    const leakedGameTools = tools.filter((name) => name.startsWith("stardew_"));
    const gameAdditionIsolatedFromChat =
      typeof gamePromptAddition === "string" && gamePromptAddition.length > 0
        ? !chatRuntime.session.systemPrompt.includes(gamePromptAddition)
        : true;
    await chatRuntime.session.prompt(effectiveReviewPrompt);
    const chatReplyText = extractLastAssistantReply(chatRuntime.session);
    const evaluated = assessCrossSurfaceReply({ chatReplyText, gameReplies });
    const genuinePass = hasFarmWorkMemory
      ? evaluated.ok
      : chatReplyText.length > 0 && !evaluated.formatBleed && !evaluated.memoryDeniedOrContradicted;

    await chatRuntime.session.prompt(followUpChatPrompt);
    const followUpReplyText = extractLastAssistantReply(chatRuntime.session);
    const followUpEvaluated = assessChatFollowUpReply({ chatReplyText: followUpReplyText });

    await chatRuntime.session.prompt(falsePremisePrompt);
    const falsePremiseReplyText = extractLastAssistantReply(chatRuntime.session);
    const falsePremiseEvaluated = assessFalsePremiseResistance({ chatReplyText: falsePremiseReplyText });

    const extraTurns = [];
    for (const deepPrompt of Array.isArray(deepChatPrompts) ? deepChatPrompts : []) {
      await chatRuntime.session.prompt(deepPrompt);
      const reply = extractLastAssistantReply(chatRuntime.session);
      extraTurns.push({ prompt: deepPrompt, reply });
    }

    const dialogue = Object.freeze([
      Object.freeze({ surface: "chat", role: "user", text: effectiveReviewPrompt }),
      Object.freeze({ surface: "chat", role: "assistant", text: chatReplyText }),
      Object.freeze({ surface: "chat", role: "user", text: followUpChatPrompt }),
      Object.freeze({ surface: "chat", role: "assistant", text: followUpReplyText }),
      Object.freeze({ surface: "chat", role: "user", text: falsePremisePrompt }),
      Object.freeze({ surface: "chat", role: "assistant", text: falsePremiseReplyText }),
      ...extraTurns.flatMap((turn) => [
        Object.freeze({ surface: "chat", role: "user", text: turn.prompt }),
        Object.freeze({ surface: "chat", role: "assistant", text: turn.reply }),
      ]),
    ]);
    const allReplies = [chatReplyText, followUpReplyText, falsePremiseReplyText, ...extraTurns.map((t) => t.reply)];
    const expectedMinTurns = deepChatPrompts === DEFAULT_DEEP_CHAT_PROMPTS ? 10 : 5;
    const newPremiseIndices = deepChatPrompts === DEFAULT_DEEP_CHAT_PROMPTS ? [8] : [];
    const chatDepth = assessChatDepthContinuity(allReplies, {
      falsePremiseIndices: [2],
      newPremiseIndices,
      minTurns: expectedMinTurns,
    });
    const injectedMemoryIds = [...new Set(recallObservations.flatMap((o) => o?.memoryIds ?? []))];
    const injectedCategories = [...new Set(recallObservations.flatMap((o) => o?.categories ?? []))];
    const injectedPreviews = recallObservations
      .flatMap((o) => o?.entries ?? [])
      .map((e) => `#${String(e.id)}(${String(e.category)}): ${String(e.preview ?? "")}`);
    const skipReasons = [...new Set(recallObservations.map((o) => o?.skipReason).filter(Boolean))];
    const depthOk = allReplies.length >= 5 ? chatDepth.ok : true;
    const allOk = genuinePass && followUpEvaluated.ok && falsePremiseEvaluated.ok && depthOk;

    return Object.freeze({
      state: allOk && leakedGameTools.length === 0 && gameAdditionIsolatedFromChat ? "passed" : "failed",
      chatSessionId,
      gameToolsOnChat: leakedGameTools.length,
      gameAdditionIsolatedFromChat,
      activeMemoriesCount: activeMemories.length,
      hasFarmWorkMemory,
      memoryRecall: Object.freeze({
        eventsCount: recallObservations.length,
        injectedMemoryIds: Object.freeze(injectedMemoryIds),
        injectedCategories: Object.freeze(injectedCategories),
        injectedPreviews: Object.freeze(injectedPreviews),
        skipReasons: Object.freeze(skipReasons),
      }),
      ...evaluated,
      chatReplyText,
      followUpReplyText,
      followUpOk: followUpEvaluated.ok,
      followUpContinuity: followUpEvaluated,
      falsePremiseReplyText,
      chatDepth,
      dialogue,
      falsePremiseResistance: falsePremiseEvaluated,
      ok: allOk,
    });
  } catch (error) {
    return Object.freeze({
      state: "failed",
      chatSessionId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    unregisterRecallObserver();
    try {
      chatRuntime?.session?.dispose();
    } catch {
      // Best-effort Chat session disposal before reopening Day 2 Game runtime.
    }
  }
}

void pathToFileURL;
