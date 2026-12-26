/**
 * Lightweight Co-Player Agent ("葡萄") for paired live runs.
 *
 * Reuses the companion's configured gateway, credential, and model profile (`model-profiles.json`)
 * without mounting the heavy companion preset, worldbook, tool schemas, or memory store.
 * Falls back cleanly to the polished canned line on cooldown, error, timeout, or guard rejection
 * so showcase runs stay lively without ever stalling or emitting robotic test jargon.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPERATOR_GATEWAY_BASE_URL_VARIABLE } from "./operator-gateway.mjs";

export const COPLAYER_NAME = "葡萄";
export const COPLAYER_MODES = Object.freeze(["script", "agent"]);
export const COPLAYER_MIN_COOLDOWN_MS = 60_000;
export const COPLAYER_MAX_CHARS = 38;
export const COPLAYER_DEFAULT_TIMEOUT_MS = 8_000;
export const COPLAYER_DEFAULT_MODEL = "deepseek-v4.1-flash";

const META_JARGON_RE = /(?:任务|验收|完成度|测试|清单|系统|工具调用|进度条|指标|评分|回合|脚本|提示词|上下文)/u;
const STAGE_DIRECTION_RE = /[（(*＊][^）)*＊]{1,40}[）)*＊]/u;
const LIST_FORMAT_RE = /(?:^|\s)(?:1[.、]|[-•]\s)/u;

export const COPLAYER_SYSTEM_PROMPT = [
  `你是「${COPLAYER_NAME}」，正在和朋友一起联机玩星露谷物语的老搭子。`,
  "你只负责在干活间隙随口搭句话、接她的茬，不是监工，也不是派活机器人。",
  "说话规则：",
  "1. 简体中文口语，像真朋友坐旁边打游戏一样松弛、自然、简短。",
  "2. 每次只说一句话，控制在 12～28 个字，不解释、不列清单、不分点。",
  "3. 禁止用括号或星号写动作旁白（如「（笑）」「*挥手*」）。",
  "4. 禁止说「任务/测试/验收/完成度/清单/进度/工具/系统」之类出戏词。",
  "5. 如果要顺口提一件事（如意图里给的请求），用商量的口气轻描淡写带出。",
  "对比示例：",
  "× 差：「请汇报当前农活进度，并在完成后告知我。」",
  "✓ 好：「你那边忙得咋样？累了就歇口气。」",
  "× 差：「门口杂物任务需要你优先处理，完成后反馈。」",
  "✓ 好：「门口那块有点挡道，你有空顺手清下呗？」",
  "× 差：「太棒了！你已经成功完成钓鱼目标，加油！」",
  "✓ 好：「哇真钓上来了，晚上加餐。」",
].join("\n");

/** Parse `--coplayer-mode` / `GAMEBUDDY_PAIRED_COPLAYER_MODE`; defaults to deterministic `script`. */
export function parseCoPlayerMode(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return "script";
  const value = String(raw).trim().toLowerCase();
  if (!COPLAYER_MODES.includes(value)) {
    throw new Error(`invalid_paired_coplayer_mode:${value}:expected=${COPLAYER_MODES.join("|")}`);
  }
  return value;
}

/** Read the companion's configured modelId from `runtimeRoot/settings/model-profiles.json`. */
export function readConfiguredCoPlayerModel(runtimeRoot, { readFile = readFileSync } = {}) {
  if (typeof runtimeRoot !== "string" || runtimeRoot.length === 0) return COPLAYER_DEFAULT_MODEL;
  try {
    const raw = JSON.parse(readFile(join(runtimeRoot, "settings", "model-profiles.json"), "utf8"));
    const modelId = raw?.game?.modelId ?? raw?.chat?.modelId;
    return typeof modelId === "string" && modelId.trim().length > 0 ? modelId.trim() : COPLAYER_DEFAULT_MODEL;
  } catch {
    return COPLAYER_DEFAULT_MODEL;
  }
}

/** Enforce conversational hygiene on a Co-Player model reply; returns `{ ok, text, reason }`. */
export function sanitizeCoPlayerLine(rawText, { maxChars = COPLAYER_MAX_CHARS } = {}) {
  if (typeof rawText !== "string") return Object.freeze({ ok: false, text: null, reason: "empty_reply" });
  const collapsed = rawText
    .replaceAll(/[\r\n]+/gu, " ")
    .trim()
    .replace(/^[「“"'『]+|[」”"'』]+$/gu, "")
    .trim();
  if (collapsed.length === 0) return Object.freeze({ ok: false, text: null, reason: "empty_reply" });
  if (STAGE_DIRECTION_RE.test(collapsed)) return Object.freeze({ ok: false, text: null, reason: "stage_direction" });
  if (LIST_FORMAT_RE.test(collapsed)) return Object.freeze({ ok: false, text: null, reason: "list_format" });
  if (META_JARGON_RE.test(collapsed)) return Object.freeze({ ok: false, text: null, reason: "meta_jargon" });
  if (collapsed.length > maxChars)
    return Object.freeze({ ok: false, text: null, reason: `too_long:${collapsed.length}` });
  return Object.freeze({ ok: true, text: collapsed, reason: null });
}

function buildCoPlayerUserContext({
  intent,
  fallbackLine,
  hhmm = null,
  location = null,
  weather = null,
  companionRecentLines = [],
  playerRecentLines = [],
}) {
  const parts = [];
  const scene = [
    Number.isFinite(hhmm)
      ? `时间 ${String(Math.trunc(hhmm / 100)).padStart(2, "0")}:${String(Math.trunc(hhmm % 100)).padStart(2, "0")}`
      : null,
    typeof location === "string" && location.length > 0 ? `地点 ${location}` : null,
    typeof weather === "string" && weather.length > 0 ? `天气 ${weather}` : null,
  ].filter(Boolean);
  if (scene.length > 0) parts.push(`当前游戏画面：${scene.join("，")}`);
  const recentCompanion = (Array.isArray(companionRecentLines) ? companionRecentLines : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .slice(-4);
  if (recentCompanion.length > 0) {
    parts.push(`她最近说的：\n${recentCompanion.map((line) => `- ${line}`).join("\n")}`);
  }
  const recentPlayer = (Array.isArray(playerRecentLines) ? playerRecentLines : [])
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .slice(-2);
  if (recentPlayer.length > 0) {
    parts.push(`你刚说过（别重复）：\n${recentPlayer.map((line) => `- ${line}`).join("\n")}`);
  }
  parts.push(`这句想表达的意思（别照抄，用你自己的话随便说一句）：${intent || fallbackLine}`);
  if (typeof fallbackLine === "string" && fallbackLine.trim().length > 0 && intent) {
    parts.push(`参考意思：${fallbackLine}`);
  }
  parts.push("只输出你要在聊天框发的那一句话。");
  return parts.join("\n");
}

/**
 * Create a rate-limited Co-Player Agent bound to the same configured OpenAI-compatible gateway.
 */
export function createPairedCoPlayerAgent({
  mode = "script",
  runtimeRoot = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  minCooldownMs = COPLAYER_MIN_COOLDOWN_MS,
  timeoutMs = COPLAYER_DEFAULT_TIMEOUT_MS,
  maxChars = COPLAYER_MAX_CHARS,
} = {}) {
  const resolvedMode = parseCoPlayerMode(mode);
  const model = readConfiguredCoPlayerModel(runtimeRoot);
  const baseUrl = String(env?.[OPERATOR_GATEWAY_BASE_URL_VARIABLE] ?? "")
    .trim()
    .replace(/\/+$/u, "");
  const apiKey = String(env?.CPA_OAI_API_KEY ?? "").trim();
  let lastAgentCallAtMs = -Infinity;

  const fallback = (fallbackLine, reason) =>
    Object.freeze({
      text: String(fallbackLine ?? ""),
      source: resolvedMode === "script" ? "script" : "fallback",
      reason,
      model: resolvedMode === "agent" ? model : null,
    });

  return Object.freeze({
    name: COPLAYER_NAME,
    mode: resolvedMode,
    model,
    async rewriteLine({
      intent = "",
      fallbackLine = "",
      hhmm = null,
      location = null,
      weather = null,
      companionRecentLines = [],
      playerRecentLines = [],
    } = {}) {
      if (resolvedMode !== "agent") return fallback(fallbackLine, null);
      if (baseUrl.length === 0) return fallback(fallbackLine, "gateway_base_url_unset");
      if (apiKey.length === 0) return fallback(fallbackLine, "api_key_unset");
      if (typeof fetchImpl !== "function") return fallback(fallbackLine, "fetch_unavailable");
      const currentMs = now();
      if (currentMs - lastAgentCallAtMs < minCooldownMs) {
        return fallback(fallbackLine, "cooldown_active");
      }
      lastAgentCallAtMs = currentMs;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.7,
            max_tokens: 512,
            messages: [
              { role: "system", content: COPLAYER_SYSTEM_PROMPT },
              {
                role: "user",
                content: buildCoPlayerUserContext({
                  intent,
                  fallbackLine,
                  hhmm,
                  location,
                  weather,
                  companionRecentLines,
                  playerRecentLines,
                }),
              },
            ],
          }),
          signal: controller.signal,
        });
        if (!response?.ok) {
          return fallback(fallbackLine, `http_${response?.status ?? "unknown"}`);
        }
        const payload = await response.json();
        const choice = payload?.choices?.[0];
        if (choice?.finish_reason === "length") return fallback(fallbackLine, "truncated_length");
        const candidate = choice?.message?.content;
        const checked = sanitizeCoPlayerLine(candidate, { maxChars });
        if (!checked.ok) return fallback(fallbackLine, `guard_rejected:${checked.reason}`);
        return Object.freeze({ text: checked.text, source: "agent", reason: null, model });
      } catch (error) {
        const reason =
          error?.name === "AbortError" ? "timeout" : `error:${String(error?.message ?? error).slice(0, 60)}`;
        return fallback(fallbackLine, reason);
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
