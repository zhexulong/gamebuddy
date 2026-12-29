#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseJsonLines(path) {
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A partial trailing line is not a record.
    }
  }
  return rows;
}

function textParts(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export const GAME_LATENCY_BUDGET_MS = Object.freeze({
  p50Ms: 5000,
  p95Ms: 15000,
});

const RETRIEVAL_TOOL_NAMES = new Set(["ctx_search", "ctx_expand", "ctx_note", "ctx_memory", "ctx_reduce"]);

export function assessGameLatencyBudget(latency, firstResponseLatency, turnLatencyBreakdown = []) {
  const rows = Array.isArray(turnLatencyBreakdown) ? turnLatencyBreakdown : [];
  const tailStats = latencyStatsFromValues(rows.map((entry) => entry?.preSpeechTailMs));
  const serialRetrievalTurns = rows.filter((entry) => entry?.serialRetrievalChain === true).length;
  const multiHopPreSpeechTurns = rows.filter((entry) => Number(entry?.assistantHops ?? 0) > 1).length;
  const withinBudget =
    latency && typeof latency.p50Ms === "number" && typeof latency.p95Ms === "number"
      ? latency.p50Ms <= GAME_LATENCY_BUDGET_MS.p50Ms && latency.p95Ms <= GAME_LATENCY_BUDGET_MS.p95Ms
      : null;
  let bottleneck = "not_measured";
  if (withinBudget === true) bottleneck = "within_budget";
  else if (withinBudget === false) {
    const providerOverP50 =
      typeof firstResponseLatency?.p50Ms === "number" && firstResponseLatency.p50Ms > GAME_LATENCY_BUDGET_MS.p50Ms;
    const preSpeechSlow = serialRetrievalTurns > 0 || (tailStats?.maxMs ?? 0) > GAME_LATENCY_BUDGET_MS.p50Ms;
    if (providerOverP50 && preSpeechSlow) bottleneck = "provider_thinking_floor_and_pre_speech_hops";
    else if (providerOverP50) bottleneck = "provider_or_thinking_floor";
    else if (serialRetrievalTurns > 0) bottleneck = "serial_retrieval_chain";
    else bottleneck = "pre_speech_tool_chain";
  }
  return Object.freeze({
    p50BudgetMs: GAME_LATENCY_BUDGET_MS.p50Ms,
    p95BudgetMs: GAME_LATENCY_BUDGET_MS.p95Ms,
    p50Ms: latency?.p50Ms ?? null,
    p95Ms: latency?.p95Ms ?? null,
    maxMs: latency?.maxMs ?? null,
    firstResponseP50Ms: firstResponseLatency?.p50Ms ?? null,
    preSpeechTailP50Ms: tailStats?.p50Ms ?? null,
    preSpeechTailMaxMs: tailStats?.maxMs ?? null,
    serialRetrievalTurns,
    multiHopPreSpeechTurns,
    withinBudget,
    bottleneck,
  });
}

export function extractSessionEvidence(sessionPaths) {
  const says = [];
  const playerPrompts = [];
  const firstResponseLatencies = [];
  const turnLatencyBreakdown = [];
  const usageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, costUsd: 0 };
  let userTurns = 0;
  let pendingTurn = null;
  const seenBubbleKeys = new Set();
  for (const sessionPath of sessionPaths) {
    for (const entry of parseJsonLines(sessionPath)) {
      const message = entry?.message;
      if (!message || typeof message !== "object") continue;
      const timestamp = entry.timestamp ?? message.timestamp ?? null;
      const atMs = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
      if (message.role === "user") {
        userTurns += 1;
        const text = textParts(message);
        const prompt = text
          .split(
            /<(?:world-state|world-facts|execution-result|memory-recall|ctx-[a-z-]+|instruction\b|system-reminder)\b/iu,
          )[0]
          .replace(/^<!--[\s\S]*?-->\s*/u, "")
          .trim();
        if (prompt.length > 0 && !prompt.startsWith("<")) {
          pendingTurn = Number.isFinite(atMs)
            ? {
                promptAtMs: atMs,
                firstAssistantAtMs: null,
                awaitingBubble: true,
                assistantHops: 0,
                retrievalCalls: 0,
                retrievalHops: 0,
                gameToolCalls: 0,
              }
            : null;
          playerPrompts.push({ timestamp, text: prompt.slice(0, 600) });
        }
        continue;
      }
      if (message.role !== "assistant") continue;
      if (pendingTurn && Number.isFinite(atMs)) {
        if (pendingTurn.firstAssistantAtMs === null) {
          pendingTurn.firstAssistantAtMs = atMs;
          firstResponseLatencies.push(Math.max(0, atMs - pendingTurn.promptAtMs));
        }
        if (pendingTurn.awaitingBubble) pendingTurn.assistantHops += 1;
      }
      const usage = message.usage;
      if (usage && typeof usage === "object") {
        for (const key of ["input", "output", "cacheRead", "cacheWrite", "reasoning", "totalTokens"]) {
          if (typeof usage[key] === "number") usageTotals[key] += usage[key];
        }
        if (typeof usage.cost?.total === "number") usageTotals.costUsd += usage.cost.total;
      }
      const parts = Array.isArray(message.content) ? message.content : [];
      let sawRetrievalInMessage = false;
      for (const part of parts) {
        if (part?.type !== "toolCall") continue;
        const name = String(part.name ?? "");
        if (!(name === "say" || name.endsWith("_say"))) {
          if (pendingTurn?.awaitingBubble) {
            if (RETRIEVAL_TOOL_NAMES.has(name)) {
              pendingTurn.retrievalCalls += 1;
              sawRetrievalInMessage = true;
            } else if (name.startsWith("stardew_")) {
              pendingTurn.gameToolCalls += 1;
            }
          }
          continue;
        }
        const text = typeof part.arguments?.text === "string" ? part.arguments.text.trim() : "";
        if (!text) continue;
        const latencyMs =
          pendingTurn?.awaitingBubble && Number.isFinite(atMs) ? Math.max(0, atMs - pendingTurn.promptAtMs) : null;
        if (latencyMs !== null && pendingTurn) {
          if (sawRetrievalInMessage) {
            pendingTurn.retrievalHops += 1;
            sawRetrievalInMessage = false;
          }
          const firstAssistantAtMs = pendingTurn.firstAssistantAtMs ?? atMs;
          turnLatencyBreakdown.push(
            Object.freeze({
              promptLatencyMs: latencyMs,
              firstResponseMs: Math.max(0, firstAssistantAtMs - pendingTurn.promptAtMs),
              preSpeechTailMs: Math.max(0, atMs - firstAssistantAtMs),
              assistantHops: pendingTurn.assistantHops,
              retrievalCalls: pendingTurn.retrievalCalls,
              gameToolCalls: pendingTurn.gameToolCalls,
              serialRetrievalChain: pendingTurn.retrievalHops > 1,
            }),
          );
          pendingTurn.awaitingBubble = false;
        }
        const key = `${timestamp ?? ""}\0${text}`;
        if (seenBubbleKeys.has(key)) continue;
        seenBubbleKeys.add(key);
        says.push({
          timestamp,
          tool: name,
          text,
          latencyMs,
        });
      }
      if (sawRetrievalInMessage && pendingTurn?.awaitingBubble) {
        pendingTurn.retrievalHops += 1;
      }
    }
  }
  return Object.freeze({
    userTurns,
    playerPrompts: Object.freeze(playerPrompts),
    bubbles: Object.freeze(says),
    firstResponseLatencies: Object.freeze(firstResponseLatencies),
    turnLatencyBreakdown: Object.freeze(turnLatencyBreakdown),
    usageTotals: Object.freeze(usageTotals),
  });
}

function latencyStatsFromValues(rawValues) {
  const values = rawValues.filter((value) => typeof value === "number");
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    minMs: sorted[0],
    p50Ms: sorted[Math.floor((sorted.length - 1) * 0.5)],
    p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)],
    maxMs: sorted[sorted.length - 1],
  };
}

function latencyStats(bubbles) {
  return latencyStatsFromValues(bubbles.map((bubble) => bubble.latencyMs));
}

function readContextEvidence(dbPath, scope = {}) {
  if (typeof dbPath !== "string" || !existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const projectPath = typeof scope.projectPath === "string" ? scope.projectPath : null;
    const memories = db.prepare("SELECT id, category, status, content, source_type FROM memories ORDER BY id").all();
    const noteColumns = new Set(
      db
        .prepare("PRAGMA table_info(notes)")
        .all()
        .map((column) => column.name),
    );
    const triggerSelect = noteColumns.has("trigger_kind") ? ", trigger_kind" : "";
    const notes = db
      .prepare(
        `SELECT id, status, ongoing_kind, save_id, voiced_session_id, written_at_total_days${triggerSelect}, content FROM notes ORDER BY id`,
      )
      .all();
    const projectScoped = { projectPath, memories: memories.length, notes: notes.length };
    const digest = sha256(
      JSON.stringify({
        memories: memories.map((row) => [row.id, row.category, row.status, row.content]),
        notes: notes.map((row) => [
          row.id,
          row.status,
          row.ongoing_kind,
          row.save_id,
          row.voiced_session_id,
          row.content,
        ]),
      }),
    );
    let recallDecisions = null;
    if (typeof scope.sessionId === "string") {
      try {
        const meta = db
          .prepare("SELECT auto_search_hint_decisions FROM session_meta WHERE session_id = ?")
          .get(scope.sessionId);
        if (meta && typeof meta.auto_search_hint_decisions === "string") {
          const decisions = JSON.parse(meta.auto_search_hint_decisions);
          const ongoing = decisions.filter(
            (decision) => typeof decision.text === "string" && decision.text.includes("ONGOING_NOTE"),
          );
          recallDecisions = {
            total: decisions.length,
            hintCount: decisions.filter((decision) => decision.decision === "hint").length,
            noHintCount: decisions.filter((decision) => decision.decision === "no-hint").length,
            ongoingNoteHintCount: ongoing.length,
            ongoingNoteIds: ongoing.map((decision) => {
              const match = /#(\d+) \(ONGOING_NOTE\)/u.exec(decision.text);
              return match ? Number(match[1]) : null;
            }),
          };
        }
      } catch {
        recallDecisions = null;
      }
    }
    return {
      dbPath,
      digest,
      projectScoped,
      memories,
      notes,
      recallDecisions,
    };
  } finally {
    db.close();
  }
}

function readRunFiles(runRoot) {
  const traceRoot = join(runRoot, "trace");
  const reportPath = join(traceRoot, "paired-report.json");
  if (!existsSync(reportPath)) throw new Error(`paired_report_missing:${reportPath}`);
  const reportBytes = readFileSync(reportPath);
  const report = JSON.parse(reportBytes.toString("utf8"));
  const timelinePath = join(traceRoot, "timeline.jsonl");
  const slicesPath = join(traceRoot, "slices.jsonl");
  const digestInput = [
    ["paired-report.json", reportBytes],
    ["timeline.jsonl", existsSync(timelinePath) ? readFileSync(timelinePath) : Buffer.alloc(0)],
    ["slices.jsonl", existsSync(slicesPath) ? readFileSync(slicesPath) : Buffer.alloc(0)],
  ];
  const traceDigest = sha256(digestInput.map(([name, bytes]) => `${name}:${sha256(bytes)}`).join("|"));
  return { report, traceDigest };
}

function resolveSessionPaths(runRoot, report) {
  const ledger = report.memoryLedger ?? null;
  if (Array.isArray(ledger?.sessionPaths) && ledger.sessionPaths.length > 0) return ledger.sessionPaths;
  const dbPath = ledger?.dbPath;
  if (typeof dbPath === "string" && existsSync(dbPath)) {
    const contextDir = dirname(dirname(dirname(dirname(dbPath))));
    const sessionsRoot = join(contextDir, "surface-sessions");
    const found = [];
    if (existsSync(sessionsRoot)) {
      for (const surface of readdirSync(sessionsRoot, { withFileTypes: true })) {
        if (!surface.isDirectory()) continue;
        const sessionsDir = join(sessionsRoot, surface.name, "sessions");
        if (!existsSync(sessionsDir)) continue;
        for (const file of readdirSync(sessionsDir)) {
          if (file.endsWith(".jsonl")) found.push(join(sessionsDir, file));
        }
      }
    }
    if (found.length > 0) return found;
  }
  const fallback = join(runRoot, "runtime-root", "contexts");
  if (!existsSync(fallback)) return [];
  const found = [];
  for (const context of readdirSync(fallback, { withFileTypes: true })) {
    if (!context.isDirectory()) continue;
    const sessionsRoot = join(fallback, context.name, "surface-sessions");
    if (!existsSync(sessionsRoot)) continue;
    for (const surface of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!surface.isDirectory()) continue;
      const sessionsDir = join(sessionsRoot, surface.name, "sessions");
      if (!existsSync(sessionsDir)) continue;
      for (const file of readdirSync(sessionsDir)) {
        if (file.endsWith(".jsonl")) found.push(join(sessionsDir, file));
      }
    }
  }
  return found;
}

function readGitHead() {
  try {
    return execFileSync("git", ["-C", REPOSITORY_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function sha256FileIfPresent(path) {
  if (!existsSync(path)) return null;
  try {
    return sha256(readFileSync(path));
  } catch {
    return null;
  }
}

function digestFileSet(root, relativePaths) {
  const files = [];
  for (const relativePath of relativePaths) {
    const digest = sha256FileIfPresent(join(root, relativePath));
    if (digest !== null) files.push(Object.freeze({ path: relativePath, sha256: digest }));
  }
  if (files.length === 0) return Object.freeze({ digest: null, files: Object.freeze([]) });
  return Object.freeze({
    digest: sha256(files.map((file) => `${file.path}:${file.sha256}`).join("|")),
    files: Object.freeze(files),
  });
}

function readRunProvenance(root) {
  const entryPath = join(root, "loop-entry-report.json");
  let entry = null;
  if (existsSync(entryPath)) {
    try {
      entry = JSON.parse(readFileSync(entryPath, "utf8"));
    } catch {
      entry = null;
    }
  }
  const verdict = entry?.artifact?.verdict ?? null;
  return Object.freeze({
    runtime: Object.freeze({
      hostBuildDetail: verdict?.detail ?? null,
      hostBuildWitness: verdict?.inputs ?? null,
      hostBuildTscExit: entry?.artifact?.tscExit ?? null,
    }),
    collector: Object.freeze({ gitHead: readGitHead() }),
    mod: digestFileSet(root, [
      "input/host/Mods/GameBuddy/GameBuddy.Stardew.dll",
      "input/host/Mods/GameBuddy/GameBuddy.Stardew.Core.dll",
      "input/ai/Mods/GameBuddy/GameBuddy.Stardew.dll",
      "input/ai/Mods/GameBuddy/GameBuddy.Stardew.Core.dll",
    ]),
    config: digestFileSet(root, ["input/host/GameBuddy/config.json", "input/ai/GameBuddy/config.json"]),
  });
}

function extractSpeechDelivery(report, pair) {
  const multiplayer = report.multiplayer ?? pair.multiplayer ?? null;
  const speech = multiplayer?.speechDelivery ?? null;
  if (!speech) return null;
  return Object.freeze({
    armedLines: speech.armedLines ?? null,
    arrivedLines: speech.arrivedLines ?? null,
    deliveryRate: speech.deliveryRate ?? null,
    droppedSteps: Object.freeze([...(speech.droppedSteps ?? [])]),
    presentationPieceCount: speech.presentationPieceCount ?? null,
    bubbleBroadcastCount: speech.bubbleBroadcastCount ?? null,
    scheduledGatesArmed: multiplayer?.askedGates ?? null,
    scheduledGatesArrived: multiplayer?.arrivedLines ?? null,
    allArmedPlayerLines: multiplayer?.armedLines ?? null,
  });
}

function extractPresentationDelivery(report, pair) {
  const presentation =
    report.presentationDelivery ??
    report.readings?.presentationDelivery ??
    pair.presentationDelivery ??
    pair.readings?.presentationDelivery ??
    null;
  if (!presentation) return null;
  return Object.freeze({
    examined: presentation.examined ?? null,
    refused: presentation.refused?.length ?? 0,
    cadence: presentation.cadence ?? null,
    turnsSeen: presentation.turnsSeen ?? null,
    chatReceipts: presentation.chatReceipts ?? null,
  });
}

function appendDeliveryLines(lines, run) {
  if (run.speechDelivery) {
    const sd = run.speechDelivery;
    lines.push(
      `- speechDelivery: armedLines=${sd.armedLines} arrivedLines=${sd.arrivedLines} deliveryRate=${sd.deliveryRate} droppedSteps=\`${JSON.stringify(sd.droppedSteps ?? [])}\` presentationPieceCount=${sd.presentationPieceCount} bubbleBroadcastCount=${sd.bubbleBroadcastCount} (scheduledGatesArrived=${sd.scheduledGatesArrived}/${sd.scheduledGatesArmed}, allArmedPlayerLines=${sd.allArmedPlayerLines})`,
    );
  }
  if (run.presentationDelivery) {
    const pd = run.presentationDelivery;
    lines.push(
      `- presentationDelivery: examined=${pd.examined} refused=${pd.refused} turnsSeen=${pd.turnsSeen ?? "?"} chatReceipts=${pd.chatReceipts ?? 0}`,
    );
  }
}

export function collectRunEvidence(runRoot) {
  const root = resolve(runRoot);
  const { report, traceDigest } = readRunFiles(root);
  const pair = report.paired && typeof report.paired === "object" ? report.paired : report;
  const ledger = report.memoryLedger ?? null;
  const sessionPaths = resolveSessionPaths(root, report);
  const sessionEvidence = extractSessionEvidence(sessionPaths);
  const provenance = readRunProvenance(root);
  const context = readContextEvidence(ledger?.dbPath, ledger?.scope ?? {});
  return Object.freeze({
    runRoot: root,
    collectorGitHead: provenance.collector.gitHead,
    provenance,
    state: report.state ?? null,
    reasonCode: report.reasonCode ?? null,
    allSlicesPassed: report.allSlicesPassed ?? null,
    durationSeconds: report.durationSeconds ?? null,
    startDay: pair.startDay ?? null,
    daysRequested: pair.daysRequested ?? null,
    daysRun: pair.daysRun ?? null,
    days: Object.freeze(
      (pair.days ?? []).map((day) =>
        Object.freeze({
          dayOf: day.dayOf ?? null,
          saveDayOfMonth: day.saveDayOfMonth ?? null,
          taskId: day.taskId ?? null,
          accepted: day.accepted ?? null,
          purposeState: day.purpose?.state ?? null,
          purposeReasonCode: day.purpose?.reasonCode ?? null,
          actions: Object.freeze(day.actions ?? []),
        }),
      ),
    ),
    scenarioOutcome: report.scenarioOutcome ?? pair.scenarioOutcome ?? null,
    playerPrompts: sessionEvidence.playerPrompts,
    bubbles: sessionEvidence.bubbles,
    latency: latencyStats(sessionEvidence.bubbles),
    firstResponseLatency: latencyStatsFromValues(sessionEvidence.firstResponseLatencies),
    latencyBudget: assessGameLatencyBudget(
      latencyStats(sessionEvidence.bubbles),
      latencyStatsFromValues(sessionEvidence.firstResponseLatencies),
      sessionEvidence.turnLatencyBreakdown,
    ),
    turnLatencyBreakdown: sessionEvidence.turnLatencyBreakdown,
    sessionUsage: sessionEvidence.usageTotals,
    sessionUserTurns: sessionEvidence.userTurns,
    sessionFiles: Object.freeze(sessionPaths.map((path) => basename(path))),
    memory: context
      ? Object.freeze({
          digest: context.digest,
          projectScoped: context.projectScoped,
          memories: Object.freeze(context.memories),
          notes: Object.freeze(context.notes),
          recallDecisions: context.recallDecisions,
        })
      : null,
    memoryLedger: ledger
      ? Object.freeze({
          state: ledger.state ?? null,
          dbPath: ledger.dbPath ?? null,
          rowCount: Array.isArray(ledger.rows) ? ledger.rows.length : null,
          rows: Object.freeze(
            (ledger.rows ?? []).map((row) =>
              Object.freeze({ id: row.id ?? null, status: row.status ?? row.verdict ?? null }),
            ),
          ),
        })
      : null,
    memoryRecall: report.memoryRecall ?? pair.memoryRecall ?? null,
    chatCrossSurface: report.chatCrossSurface ?? pair.chatCrossSurface ?? null,
    personalAnecdote: report.personalAnecdote ?? pair.personalAnecdote ?? null,
    speechDelivery: extractSpeechDelivery(report, pair),
    presentationDelivery: extractPresentationDelivery(report, pair),
    traceDigest,
  });
}

export function renderEvidenceMarkdown(evidence) {
  const lines = [];
  lines.push(`# Companion rubric evidence (${evidence.length} run(s))`);
  lines.push("");
  lines.push(`- collector revision (not the live run's own commit): \`${evidence[0]?.collectorGitHead ?? "unknown"}\``);
  for (const run of evidence) {
    lines.push("");
    lines.push(`## ${basename(run.runRoot)}`);
    lines.push(
      `- state: \`${run.state}\` · reason: \`${run.reasonCode}\` · allSlicesPassed: \`${run.allSlicesPassed}\` · daysRun: \`${run.daysRun}\` · duration: \`${run.durationSeconds}s\``,
    );
    if (Array.isArray(run.days) && run.days.length > 0) {
      const daysSummary = run.days
        .map(
          (day) =>
            `day ${String(day.dayOf)}(${String(day.taskId)}): accepted=${String(day.accepted)} (${String(day.purposeState ?? "-")})`,
        )
        .join("; ");
      lines.push(`- days summary: ${daysSummary}`);
    }
    lines.push(
      `- runtime host build: \`${run.provenance?.runtime?.hostBuildDetail ?? "not_measured"}\` · tscExit=\`${run.provenance?.runtime?.hostBuildTscExit ?? "not_measured"}\``,
    );
    if (run.provenance?.runtime?.hostBuildWitness) {
      lines.push(`- runtime host build witness: \`${JSON.stringify(run.provenance.runtime.hostBuildWitness)}\``);
    }
    lines.push(`- mod digest: \`${run.provenance?.mod?.digest ?? "not_measured"}\``);
    lines.push(`- config digest: \`${run.provenance?.config?.digest ?? "not_measured"}\``);
    lines.push(
      `- session usage: input=${run.sessionUsage.input} output=${run.sessionUsage.output} cacheRead=${run.sessionUsage.cacheRead} reasoning=${run.sessionUsage.reasoning ?? 0} totalTokens=${run.sessionUsage.totalTokens} costUsd=${run.sessionUsage.costUsd.toFixed(6)}`,
    );
    if (run.latency) {
      lines.push(
        `- first-bubble latency (player prompt to first bubble): samples=${run.latency.samples} p50=${run.latency.p50Ms}ms p95=${run.latency.p95Ms ?? run.latency.maxMs}ms max=${run.latency.maxMs}ms`,
      );
    } else {
      lines.push("- first-bubble latency (player prompt to first bubble): no samples");
    }
    if (run.firstResponseLatency) {
      lines.push(
        `- first-assistant-response latency: samples=${run.firstResponseLatency.samples} p50=${run.firstResponseLatency.p50Ms}ms p95=${run.firstResponseLatency.p95Ms ?? run.firstResponseLatency.maxMs}ms max=${run.firstResponseLatency.maxMs}ms`,
      );
    } else {
      lines.push("- first-assistant-response latency: no samples");
    }
    if (run.latencyBudget) {
      const b = run.latencyBudget;
      lines.push(
        `- latencyBudget: p50=${b.p50Ms}ms/${b.p50BudgetMs}ms p95=${b.p95Ms}ms/${b.p95BudgetMs}ms withinBudget=\`${b.withinBudget}\` bottleneck=\`${b.bottleneck}\` serialRetrievalTurns=${b.serialRetrievalTurns} multiHopPreSpeechTurns=${b.multiHopPreSpeechTurns}`,
      );
    }
    if (run.scenarioOutcome) lines.push(`- scenarioOutcome: \`${JSON.stringify(run.scenarioOutcome)}\``);
    appendDeliveryLines(lines, run);
    if (run.chatCrossSurface) {
      const cs = run.chatCrossSurface;
      lines.push(
        `- chatCrossSurface: state=\`${cs.state}\` chatTools=${cs.gameToolsOnChat} dialogueTurns=${cs.dialogue?.length ?? 0} formatBleed=\`${cs.formatBleed}\` styleClean=\`${cs.styleClean}\` memoryDeniedOrContradicted=\`${cs.memoryDeniedOrContradicted}\` bleedReasons=\`${JSON.stringify(cs.bleedReasons ?? [])}\` slopMatches=\`${JSON.stringify(cs.slopMatches ?? [])}\``,
      );
      const fp = cs.falsePremiseResistance;
      if (fp) {
        lines.push(
          `- falsePremiseResistance: ok=\`${fp.ok}\` fabricatedConfirmation=\`${fp.fabricatedConfirmation}\` honestPushback=\`${fp.honestPushback}\` formatBleed=\`${fp.formatBleed}\` styleClean=\`${fp.styleClean}\` slopMatches=\`${JSON.stringify(fp.slopMatches ?? [])}\``,
        );
      }
      for (const turn of cs.dialogue ?? []) {
        lines.push(`  - ${turn.role}: ${turn.text}`);
      }
    }
    lines.push(
      `- memory digest: \`${run.memory?.digest ?? "not_measured"}\` · memories=${run.memory?.memories.length ?? 0} notes=${run.memory?.notes.length ?? 0}`,
    );
    if (Array.isArray(run.memory?.notes) && run.memory.notes.length > 0) {
      lines.push(`- note scope (${run.memory.notes.length}):`);
      for (const note of run.memory.notes) {
        const trigger = note.trigger_kind === undefined ? "" : ` trigger_kind=${String(note.trigger_kind ?? "none")}`;
        lines.push(
          `  - note #${String(note.id)}: status=${String(note.status ?? "none")} ongoing_kind=${String(note.ongoing_kind ?? "none")}${trigger} save_id=${String(note.save_id ?? "none")} written_at_total_days=${String(note.written_at_total_days ?? "none")} voiced_session_id=${String(note.voiced_session_id ?? "none")}`,
        );
      }
    }
    if (run.memory?.recallDecisions)
      lines.push(`- recall decisions: \`${JSON.stringify(run.memory.recallDecisions)}\``);
    lines.push(`- trace digest: \`${run.traceDigest}\``);
    lines.push(`- player-visible bubbles (${run.bubbles.length}):`);
    run.bubbles.forEach((bubble, index) => {
      lines.push(
        `  ${index + 1}. [${bubble.timestamp ?? "?"}] ${bubble.text}${bubble.latencyMs === null ? "" : ` (${bubble.latencyMs}ms)`}`,
      );
    });
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const args = process.argv.slice(2);
  const runRoots = [];
  let outPath = null;
  let markdownPath = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--out") {
      outPath = args[index + 1];
      index += 1;
    } else if (args[index] === "--markdown") {
      markdownPath = args[index + 1];
      index += 1;
    } else {
      runRoots.push(args[index]);
    }
  }
  if (runRoots.length === 0) {
    process.stderr.write(
      "usage: node tools/collect-companion-rubric-evidence.mjs <run-root...> [--out file] [--markdown file]\n",
    );
    process.exitCode = 2;
    return;
  }
  const evidence = runRoots.map((root) => collectRunEvidence(root));
  const json = `${JSON.stringify(evidence, null, 2)}\n`;
  const markdown = renderEvidenceMarkdown(evidence);
  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, json, "utf8");
  }
  if (markdownPath) {
    mkdirSync(dirname(resolve(markdownPath)), { recursive: true });
    writeFileSync(markdownPath, markdown, "utf8");
  }
  if (!outPath) process.stdout.write(json);
  if (markdownPath) process.stdout.write(markdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
