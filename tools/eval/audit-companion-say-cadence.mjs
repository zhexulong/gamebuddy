#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_LATEST = 40;
export const SELF_CENSOR_THINKING_PATTERN = /不汇报|像汇报|不报进度|汇报刚干完|不必报|别报进度|不预报/u;

const SPONTANEOUS_BLOCK_TAGS = new Set(
  "world-state,world-facts,in-flight,companion-event,event-push,event,tool-result,toolResult".split(","),
);
const SPONTANEOUS_TAG_ALTERNATION = [...SPONTANEOUS_BLOCK_TAGS].join("|");

export function defaultRoot() {
  const localAppData = process.env.LOCALAPPDATA;
  if (typeof localAppData === "string" && localAppData.length > 0) return join(localAppData, "GameBuddy");
  return join(homedir(), "AppData", "Local", "GameBuddy");
}

function messageText(message) {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .filter((part) => part && typeof part === "object" && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export function stripSpontaneousBlocks(text) {
  let out = String(text ?? "");
  out = out.replace(/<([A-Za-z][A-Za-z0-9_-]*)\b[^>]*>([\s\S]*?)<\/\1>/gu, (match, tag) =>
    SPONTANEOUS_BLOCK_TAGS.has(tag) ? "" : match,
  );
  out = out.replace(new RegExp(`</?(?:${SPONTANEOUS_TAG_ALTERNATION})\\b[^>]*>`, "gu"), "");
  return out.trim();
}

export function isPlayerUserMessage(text) {
  const remainder = stripSpontaneousBlocks(text);
  if (remainder.length === 0) return false;
  return !/^(?:<[^>]+>\s*)+$/u.test(remainder);
}

export function extractWorldStateText(text) {
  const match = /<world-state>[\s\S]*?<\/world-state>/u.exec(String(text ?? ""));
  return match ? match[0] : null;
}

export function isSelfCensorThinking(text) {
  return SELF_CENSOR_THINKING_PATTERN.test(String(text ?? ""));
}

export function extractRuleMentionsFromThinking(text) {
  const source = String(text ?? "");
  const counts = new Map();
  const record = (raw) => {
    const rule = String(raw ?? "")
      .replace(/[，。；！？…\s]+$/u, "")
      .trim();
    if (rule.length < 2) return;
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  };

  const quoted =
    /(?:规则说|规矩说|规则提|规则提醒|按规矩|按要求|规则)[：:，,、\s]*(?:「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"]+)")/gu;
  for (const match of source.matchAll(quoted)) {
    record(match[1] ?? match[2] ?? match[3] ?? match[4]);
  }

  const unquoted = /(?:按规矩|按要求)[：:，,、\s]*([^，。；！？\n「『“"]{2,40})/gu;
  for (const match of source.matchAll(unquoted)) {
    record(match[1]);
  }

  return [...counts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
}

function extractRuleCountsFromThinking(text, intoObject) {
  for (const entry of extractRuleMentionsFromThinking(text)) {
    intoObject[entry.rule] = (intoObject[entry.rule] ?? 0) + entry.count;
  }
}

function sortedQuotedRules(quotedRuleCounts) {
  return Object.entries(quotedRuleCounts)
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
}

function rate(numerator, denominator) {
  return denominator === 0 ? 0 : Number((numerator / denominator).toFixed(4));
}

export function parseSessionJsonl(text) {
  const messages = [];
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.type !== "message" || !entry.message || typeof entry.message.role !== "string") continue;
    messages.push(entry.message);
  }
  return messages;
}

function inspectAssistant(message) {
  const parts = Array.isArray(message.content) ? message.content : [];
  const thinkingParts = [];
  const toolCalls = [];
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "thinking" && typeof part.thinking === "string") thinkingParts.push(part.thinking);
    if (part.type === "toolCall") {
      toolCalls.push({
        name: typeof part.name === "string" ? part.name : "",
        arguments: part.arguments && typeof part.arguments === "object" ? part.arguments : {},
      });
    }
  }
  const thinking = thinkingParts.join("\n");
  const sayCalls = toolCalls.filter((call) => call.name === "stardew_say");
  const sayTexts = sayCalls
    .map((call) => (typeof call.arguments?.text === "string" ? call.arguments.text : ""))
    .filter((text) => text.length > 0);
  return { thinking, toolCalls, sayCalls, sayTexts };
}

export function analyzeSessionMessages(messages) {
  let pendingTrigger = null;
  let lastWorldState = "";
  let assistantTurnIndex = 0;
  let lastSpontaneousSayTurnIndex = null;
  let totalTurns = 0;
  let totalSays = 0;
  let spontaneousTurns = 0;
  let spontaneousSays = 0;
  let spontaneousBurstGapLe2 = 0;
  let runningSays = 0;
  let selfCensorThinkingTurns = 0;
  const quotedRuleCounts = {};
  const turns = [];
  const partnerInjectMarks = [];
  const playerMessageMarks = [];

  for (const message of messages) {
    const role = message?.role;
    if (role === "user") {
      const text = messageText(message);
      const worldState = extractWorldStateText(text);
      if (worldState !== null) lastWorldState = worldState;
      if (isPlayerUserMessage(text)) {
        pendingTrigger = "player";
        playerMessageMarks.push({ afterTurn: assistantTurnIndex });
      } else {
        pendingTrigger = "spontaneous";
        if (/同伴动态/u.test(text)) partnerInjectMarks.push({ afterTurn: assistantTurnIndex });
      }
      continue;
    }
    if (role === "toolResult") {
      const text = messageText(message);
      const worldState = extractWorldStateText(text);
      if (worldState !== null) lastWorldState = worldState;
      pendingTrigger = "spontaneous";
      continue;
    }
    if (role !== "assistant") continue;

    assistantTurnIndex += 1;
    totalTurns += 1;
    const trigger = pendingTrigger ?? "spontaneous";
    pendingTrigger = null;
    const info = inspectAssistant(message);
    const sayCount = info.sayCalls.length;
    totalSays += sayCount;

    if (isSelfCensorThinking(info.thinking)) {
      selfCensorThinkingTurns += 1;
      extractRuleCountsFromThinking(info.thinking, quotedRuleCounts);
    }

    if (trigger === "spontaneous") {
      spontaneousTurns += 1;
      spontaneousSays += sayCount;
      if (sayCount > 0) {
        if (lastSpontaneousSayTurnIndex !== null && assistantTurnIndex - lastSpontaneousSayTurnIndex <= 2) {
          spontaneousBurstGapLe2 += 1;
        }
        lastSpontaneousSayTurnIndex = assistantTurnIndex;
      }
    } else if (trigger === "player") {
      lastSpontaneousSayTurnIndex = null;
    }

    if (sayCount > 0 && lastWorldState.length > 0 && /\brunning\b/iu.test(lastWorldState)) runningSays += sayCount;

    turns.push({
      index: assistantTurnIndex,
      trigger,
      sayCount,
      selfCensored: isSelfCensorThinking(info.thinking),
      toolCalls: info.toolCalls.map((call) => call.name),
      sayTexts: info.sayTexts,
      thinking: info.thinking,
    });
  }

  let spontaneousPartnerAckWithin3Turns = 0;
  for (const mark of partnerInjectMarks) {
    if (
      turns.some(
        (turn) =>
          turn.index > mark.afterTurn &&
          turn.index <= mark.afterTurn + 3 &&
          turn.trigger === "spontaneous" &&
          turn.sayCount > 0,
      )
    ) {
      spontaneousPartnerAckWithin3Turns += 1;
    }
  }

  let playerReplyWithin3Turns = 0;
  for (const mark of playerMessageMarks) {
    if (turns.some((turn) => turn.index > mark.afterTurn && turn.index <= mark.afterTurn + 3 && turn.sayCount > 0)) {
      playerReplyWithin3Turns += 1;
    }
  }

  return {
    totalTurns,
    totalSays,
    sayPerTurn: rate(totalSays, totalTurns),
    spontaneousTurns,
    spontaneousSays,
    spontaneousSayRate: rate(spontaneousSays, spontaneousTurns),
    spontaneousBurstGapLe2,
    runningSays,
    partnerInjects: partnerInjectMarks.length,
    spontaneousPartnerAckWithin3Turns,
    playerReplyWithin3Turns,
    selfCensorThinkingTurns,
    quotedRulesInSelfCensor: sortedQuotedRules(quotedRuleCounts),
  };
}

export function analyzeSessionJsonl(text) {
  return analyzeSessionMessages(parseSessionJsonl(text));
}

export function mergeMetrics(metricsList) {
  const totals = {
    totalTurns: 0,
    totalSays: 0,
    spontaneousTurns: 0,
    spontaneousSays: 0,
    spontaneousBurstGapLe2: 0,
    runningSays: 0,
    partnerInjects: 0,
    spontaneousPartnerAckWithin3Turns: 0,
    playerReplyWithin3Turns: 0,
    selfCensorThinkingTurns: 0,
  };
  const quotedRuleCounts = {};
  for (const metrics of metricsList) {
    for (const key of Object.keys(totals)) totals[key] += Number(metrics?.[key] ?? 0);
    for (const entry of metrics?.quotedRulesInSelfCensor ?? []) {
      quotedRuleCounts[entry.rule] = (quotedRuleCounts[entry.rule] ?? 0) + Number(entry.count ?? 0);
    }
  }
  return {
    ...totals,
    sayPerTurn: rate(totals.totalSays, totals.totalTurns),
    spontaneousSayRate: rate(totals.spontaneousSays, totals.spontaneousTurns),
    quotedRulesInSelfCensor: sortedQuotedRules(quotedRuleCounts),
  };
}

function readDirEntries(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function findSessionFiles(runDir) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readDirEntries(directory)) {
      if (!entry.isDirectory()) continue;
      const full = join(directory, entry.name);
      if (entry.name !== "surface-sessions") {
        walk(full);
        continue;
      }
      for (const game of readDirEntries(full)) {
        if (!game.isDirectory() || !game.name.startsWith("game-")) continue;
        const sessionsDir = join(full, game.name, "sessions");
        for (const file of readDirEntries(sessionsDir)) {
          if (file.isFile() && file.name.endsWith(".jsonl")) found.push(join(sessionsDir, file.name));
        }
      }
    }
  };
  walk(runDir);
  return found.sort();
}

export function listRunDirs(root, latest) {
  if (!existsSync(root)) return [];
  const entries = readdirSync(root, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && entry.name.startsWith("multiplayer-loop-"),
  );
  const withMtime = entries.map((entry) => {
    const runDir = join(root, entry.name);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(runDir).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    return { runId: entry.name, runDir, mtimeMs };
  });
  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs || a.runId.localeCompare(b.runId));
  return withMtime.slice(0, latest);
}

export function auditRoot({ root, latest = DEFAULT_LATEST }) {
  const runDirs = listRunDirs(root, latest);
  const runs = [];
  let runsWithGameSessions = 0;
  let totalSessions = 0;
  const runMetrics = [];
  for (const run of runDirs) {
    const files = findSessionFiles(run.runDir);
    totalSessions += files.length;
    if (files.length > 0) runsWithGameSessions += 1;
    const sessionMetrics = [];
    for (const file of files) {
      try {
        sessionMetrics.push(analyzeSessionJsonl(readFileSync(file, "utf8")));
      } catch {
        sessionMetrics.push(analyzeSessionMessages([]));
      }
    }
    const metrics = mergeMetrics(sessionMetrics);
    runs.push({ runId: run.runId, sessions: files.length, ...metrics });
    runMetrics.push(metrics);
  }
  const aggregate = mergeMetrics(runMetrics);
  return {
    root,
    latest,
    runsScanned: runDirs.length,
    runsWithGameSessions,
    totalSessions,
    ...aggregate,
    runs,
  };
}

export function parseArgs(argv) {
  const opts = { root: defaultRoot(), latest: DEFAULT_LATEST, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`missing_value:${arg}`);
      index += 1;
      return value;
    };
    if (arg === "--root") opts.root = resolve(next());
    else if (arg === "--latest") {
      const parsed = Number(next());
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`invalid_latest:${argv[index]}`);
      opts.latest = parsed;
    } else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  return opts;
}

const USAGE = `Usage: node tools/eval/audit-companion-say-cadence.mjs [options]
  --root <dir>       Runtime root containing multiplayer-loop-* directories
                     (default: %LOCALAPPDATA%\\GameBuddy on Windows)
  --latest <n>       Scan the latest n run directories (default 40)
  --help`;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const report = auditRoot(opts);
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
