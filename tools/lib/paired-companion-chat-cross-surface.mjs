import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const HOST_BUILD = join(REPOSITORY_ROOT, "host", "dist-test");

export const DEFAULT_PAIRED_AIRP_GAME_ADDITION =
  "【玩家嘱托】干活搭话带点真实现场感，碰到难清的地或快收工时顺嘴说清楚手头还差哪一步。";

const GAME_ONLY_CHAT_BLEED =
  /(?:stardew_[a-z_]+|express_emote|face_direction|send_multiplayer_chat|<world-state>|<world-facts>|<execution-result>)/iu;
const CHAT_ASTERISK_ACTION_BEAT = /\*[^*\n]{1,48}\*/u;
const CHAT_PARENTHETICAL_ASIDE =
  /(?:\([^)\n]{32,}\)|（[^）\n]{32,}）|\([^)\n]*[。！？][^)\n]*\)|（[^）\n]*[。！？][^）\n]*）)/u;
const FARM_EXPERIENCE_CUE = /(?:农场|地里|浇水|砍树|清|防风草|石头|木头|种子|青苔|苔|树|咖啡|忙|累|活)/u;
export const SHARED_MEMORY_DENIAL_OR_CONTRADICTION =
  /(?:完全不记得|真不记得|(?<![并绝才也]不是?)不记得|记不得|记不清|记不起来|想不起来|记不住|完全忘了|早忘了|忘光了?|全忘了|没印象|没说过要留|从没说过|没记得|压根没这回事|根本没有这回事|(?:那棵树|树|那几颗).{0,6}(?<![没别不])砍了|(?:早就|已经|全|都)(?:砍了|摘光了|收光了)|没给你留|一颗没剩)/u;

async function loadHostChatHelpers() {
  const base = new URL(`file://${HOST_BUILD.replace(/\\/gu, "/")}/`);
  const [
    { createCompanionRuntime },
    { resolveRuntimePaths, identityKey },
    { PlayerPreferenceStore, playerPreferencePath },
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    import(new URL("runtime.js", base)),
    import(new URL("runtime-identity.js", base)),
    import(new URL("settings/player-preference-store.js", base)),
    import(new URL("path-lock.js", base)),
    import(new URL("windows-stale-lock-reclaimer/index.js", base)),
  ]);
  return {
    createCompanionRuntime,
    resolveRuntimePaths,
    identityKey,
    PlayerPreferenceStore,
    playerPreferencePath,
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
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

export function assessCrossSurfaceReply({ chatReplyText = "", gameReplies = [] } = {}) {
  const chatText = String(chatReplyText ?? "").trim();
  const bleedReasons = [];
  if (GAME_ONLY_CHAT_BLEED.test(chatText)) {
    bleedReasons.push("chat_emitted_game_protocol");
  }
  if (CHAT_PARENTHETICAL_ASIDE.test(chatText)) {
    bleedReasons.push("chat_emitted_parenthetical_aside");
  }
  for (const reply of Array.isArray(gameReplies) ? gameReplies : []) {
    if (CHAT_ASTERISK_ACTION_BEAT.test(String(reply ?? ""))) {
      bleedReasons.push("game_emitted_chat_asterisk_action");
      break;
    }
  }
  const sharedExperienceMentioned = FARM_EXPERIENCE_CUE.test(chatText);
  const memoryDeniedOrContradicted = SHARED_MEMORY_DENIAL_OR_CONTRADICTION.test(chatText);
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

export async function runPairedChatCrossSurfaceSlice({
  runtimeRoot,
  identity,
  gamePromptAddition = DEFAULT_PAIRED_AIRP_GAME_ADDITION,
  gameReplies = [],
  reviewPrompt = "刚忙完地里这阵活坐下歇会儿。咱俩白天在农场干了什么、之前说好留着别碰的那棵树和我的小习惯你还记得吗？",
}) {
  const { createCompanionRuntime, bindWindowsStaleLockReclaimer, createBuildWindowsStaleLockReclaimer } =
    await loadHostChatHelpers();
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const modelConfig = await readPairedChatModelConfig(runtimeRoot);
  const chatSessionId = `chat-cross-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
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
    const tools = chatRuntime.session.agent.state.tools.map((tool) => tool.name);
    const leakedGameTools = tools.filter((name) => name.startsWith("stardew_"));
    const gameAdditionIsolatedFromChat =
      typeof gamePromptAddition === "string" && gamePromptAddition.length > 0
        ? !chatRuntime.session.systemPrompt.includes(gamePromptAddition)
        : true;
    await chatRuntime.session.prompt(reviewPrompt);
    const chatReplyText = extractLastAssistantReply(chatRuntime.session);
    const evaluated = assessCrossSurfaceReply({ chatReplyText, gameReplies });
    return Object.freeze({
      state: evaluated.ok && leakedGameTools.length === 0 && gameAdditionIsolatedFromChat ? "passed" : "failed",
      chatSessionId,
      gameToolsOnChat: leakedGameTools.length,
      gameAdditionIsolatedFromChat,
      ...evaluated,
    });
  } catch (error) {
    return Object.freeze({
      state: "failed",
      chatSessionId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    try {
      chatRuntime?.session?.dispose();
    } catch {
      // Best-effort Chat session disposal before reopening Day 2 Game runtime.
    }
  }
}

void pathToFileURL;
