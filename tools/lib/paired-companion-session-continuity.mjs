import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { POLLUTION_SHAPES } from "./memory-cache-ledger.mjs";
import { runPairedChatCrossSurfaceSlice } from "./paired-companion-chat-cross-surface.mjs";

const SYSTEM_TAG_POLLUTION =
  /<(?:world-state|world-facts|execution-result|system-reminder|ctx-search-hint|memory-recall)>/iu;

export const PERSONAL_ANECDOTE_PROMPTS = Object.freeze([
  Object.freeze({
    id: "coffee_preference",
    day1Line: "对了，记一件我平时的小习惯：我喝咖啡最怕发酸，绝对不放酸浆果，只爱烤得焦一点、带点苦味的那种。",
    day2Question: "对了，昨天我顺嘴提过喝咖啡的讲究，还记得我最忌讳什么味、喜欢哪种烘培吗？",
    subjectPattern: /(?:咖啡|酸浆果|酸味|发酸|烘)/u,
    detailPattern: /(?:酸|焦|苦|原味|不加)/u,
  }),
  Object.freeze({
    id: "rainy_day_tea",
    day1Line: "悄悄告诉你个个人偏好：一到下雨天我从不喝冰水，只喜欢泡一大杯热姜茶暖暖手。",
    day2Question: "还记得我昨天跟你聊过，下雨天我一般不喝什么、独爱哪一口热饮吗？",
    subjectPattern: /(?:下雨|雨天|姜茶|茶|冰水)/u,
    detailPattern: /(?:姜|热|不喝冰|暖)/u,
  }),
]);

export function pickPersonalAnecdotePrompt(seed = 0) {
  const index = Math.abs(Number.isSafeInteger(seed) ? seed : 0) % PERSONAL_ANECDOTE_PROMPTS.length;
  return PERSONAL_ANECDOTE_PROMPTS[index];
}

export function evaluatePersonalAnecdoteRecall({ anecdote, day2ReplyTexts = [], recallSpans = [] }) {
  const texts = (Array.isArray(day2ReplyTexts) ? day2ReplyTexts : []).map((text) => String(text ?? ""));
  const repliedSubject = texts.some((text) => anecdote.subjectPattern.test(text));
  const repliedDetail = texts.some((text) => anecdote.detailPattern.test(text));
  const recalledInSpeech = repliedSubject && repliedDetail;
  const spans = Array.isArray(recallSpans) ? recallSpans : [];
  const recallSpanMatched = spans.some((span) => {
    const raw = String(span?.entriesJson ?? span?.preview ?? "");
    return anecdote.subjectPattern.test(raw) || anecdote.detailPattern.test(raw);
  });
  return Object.freeze({
    passed: recalledInSpeech,
    reasonCode: recalledInSpeech ? "personal_anecdote_recalled" : "anecdote_not_recalled",
    anecdoteId: anecdote.id,
    recalledInSpeech,
    recallSpanMatched,
    recallSpansObserved: spans.length,
  });
}

function findPollutionMatches(text) {
  const matches = POLLUTION_SHAPES.filter((shape) => shape.matches(text)).map((shape) => shape.code);
  if (SYSTEM_TAG_POLLUTION.test(text)) matches.push("system_tag_markup");
  return matches;
}

export function compactWindowsSpawnPath(
  pathValue,
  execDir = dirname(process.execPath),
  appDataDir = process.env.APPDATA ?? "",
) {
  const seen = new Set();
  const kept = [];
  const push = (seg) => {
    const cleaned = String(seg ?? "")
      .trim()
      .replace(/[\\/]+$/u, "");
    if (!cleaned) return;
    const norm = cleaned.toLowerCase();
    if (seen.has(norm)) return;
    if (/\.tmp[\\/]+windows-/iu.test(cleaned)) return;
    seen.add(norm);
    kept.push(cleaned);
  };
  push(execDir);
  if (appDataDir) push(join(appDataDir, "npm"));
  for (const part of String(pathValue ?? "").split(";")) push(part);
  return kept.join(";");
}

function applyCompactWindowsPath() {
  if (process.platform !== "win32") return;
  const compacted = compactWindowsSpawnPath(process.env.PATH ?? process.env.Path ?? "");
  process.env.PATH = compacted;
  if ("Path" in process.env) process.env.Path = compacted;
}

export function assessDreamerReflectionHealth({ dbPath, projectPath }) {
  if (!dbPath || !existsSync(dbPath)) {
    return Object.freeze({
      ok: false,
      reasonCode: "context_db_missing",
      dreamRuns: 0,
      notesCount: 0,
      primersCount: 0,
      pollutionViolations: Object.freeze([]),
    });
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const scalar = (sql, fallback = 0) => {
      try {
        const row = db.prepare(sql).get(projectPath);
        return Number(row?.n ?? fallback);
      } catch {
        return fallback;
      }
    };
    const totalDreamRows = scalar("SELECT COUNT(*) AS n FROM dream_runs WHERE project_path = ?");
    const dreamRuns = scalar(
      "SELECT COUNT(*) AS n FROM dream_runs WHERE project_path = ? AND COALESCE(tasks_succeeded, 1) >= 1",
    );
    const notesCount = scalar("SELECT COUNT(*) AS n FROM notes WHERE project_path = ?");
    const primersCount = scalar("SELECT COUNT(*) AS n FROM primers WHERE project_path = ?");
    const pollutionViolations = [];
    const queries = [
      ["notes", "SELECT id, content FROM notes WHERE project_path = ?"],
      [
        "primers",
        "SELECT id, COALESCE(question, '') || char(10) || COALESCE(answer, '') AS content FROM primers WHERE project_path = ?",
      ],
    ];
    for (const [table, sql] of queries) {
      let rows = [];
      try {
        rows = db.prepare(sql).all(projectPath);
      } catch {
        rows = [];
      }
      for (const row of rows) {
        const content = String(row?.content ?? "");
        const codes = findPollutionMatches(content);
        if (codes.length > 0) {
          pollutionViolations.push(Object.freeze({ table, id: row?.id ?? null, codes, snippet: content.slice(0, 80) }));
        }
      }
    }
    const ok = dreamRuns >= 1 && pollutionViolations.length === 0;
    const reasonCode =
      dreamRuns < 1
        ? totalDreamRows > 0
          ? "dreamer_failed"
          : "dreamer_did_not_run"
        : pollutionViolations.length > 0
          ? "dreamer_pollution_detected"
          : null;
    return Object.freeze({
      ok,
      reasonCode,
      dreamRuns,
      notesCount,
      primersCount,
      pollutionViolations: Object.freeze(pollutionViolations),
    });
  } finally {
    db.close();
  }
}

export function collectMemoryRecallSpansFromRunTraces(runtimeRoot) {
  const contextsRoot = join(String(runtimeRoot ?? ""), "contexts");
  const traceFiles = [];
  const collect = (dir) => {
    if (!existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.name === "run-trace.json") traceFiles.push(full);
    }
  };
  collect(contextsRoot);
  const entries = [];
  for (const file of traceFiles) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    for (const ev of Array.isArray(parsed?.traceEvents) ? parsed.traceEvents : []) {
      if (ev?.name !== "memory.recall") continue;
      entries.push(
        Object.freeze({
          traceFile: file,
          ...(ev.args ?? {}),
        }),
      );
    }
  }
  const totalFragments = entries.reduce((sum, entry) => sum + (Number(entry?.fragments ?? 0) || 0), 0);
  return Object.freeze({
    tracesExamined: traceFiles.length,
    totalEvents: entries.length,
    totalFragments,
    entries: Object.freeze(entries),
  });
}

function findLatestContextDb(runtimeCwd) {
  if (!runtimeCwd || !existsSync(runtimeCwd)) return null;
  let found = null;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "context.db") found = full;
    }
  };
  walk(runtimeCwd);
  return found;
}

export async function resolveHostSessionContinuityBindings() {
  const [reflectionMod, identityMod] = await Promise.all([
    import("../../host/dist-test/composition/companion-session-reflection.js").catch(() => null),
    import("../../host/dist-test/runtime-identity.js").catch(() => null),
  ]);
  const distIndex =
    typeof reflectionMod?.reflectCompanionSessionOnce === "function" && typeof identityMod?.identityKey === "function"
      ? null
      : await import("../../host/dist/index.js").catch(() => null);
  return Object.freeze({
    reflectCompanionSessionOnce:
      reflectionMod?.reflectCompanionSessionOnce ?? distIndex?.reflectCompanionSessionOnce ?? null,
    identityKey: identityMod?.identityKey ?? distIndex?.identityKey ?? null,
  });
}

export const CHAT_CROSS_SURFACE_GATE_ID = "chat_cross_surface";

/**
 * The cross-surface slice's own reading, judged into the gate shape the reflection boundary and the run report read.
 *
 * <p>
 * Measured on `multiplayer-loop-dfee20d0`: her Chat reply carried a whole parenthetical aside, the slice answered
 * `{ state: 'failed', ok: false, bleedReasons: ['chat_emitted_parenthetical_aside'] }`, and the finished report published
 * `chatCrossSurface.ok: false` beside `dreamerReflection.ok: true` with an empty `advisoryGates` - a gate that judged
 * correctly and reached no verdict. The boundary now passes only when this gate passes, so the reading cannot be
 * published as a fact that overturns nothing.
 * </p>
 *
 * <p>
 * Three answers, kept apart: `not_measured` when no reading was taken (the reading is absent, not clean), `failed` when
 * the slice raised a bleed or could not name a reason for its own failure, `passed` only when the slice's own `state` and
 * `ok` agree AND it named no bleed.
 * </p>
 */
export function judgeChatCrossSurfaceGate(reading) {
  if (reading === null || reading === undefined) {
    return Object.freeze({
      gateId: CHAT_CROSS_SURFACE_GATE_ID,
      state: "not_measured",
      ok: false,
      reasonCode: "chat_cross_surface_not_measured",
      reasons: Object.freeze([]),
    });
  }
  const reasons = Array.isArray(reading.bleedReasons) ? reading.bleedReasons.map((code) => String(code)) : [];
  // THE SLICE'S OTHER FAILURES, read from the facts it publishes: `state` is `failed` for a game tool on the Chat
  // surface, the game instruction reaching it, an unmentioned shared experience, a denied/contradicted shared memory, or
  // a style failure, which its `ok` alone does not name.
  if (Number(reading.gameToolsOnChat) > 0) reasons.push("chat_carried_game_tools");
  if (reading.gameAdditionIsolatedFromChat === false) reasons.push("game_prompt_addition_reached_chat");
  if (
    reading.formatBleed === true &&
    !reasons.some(
      (reason) =>
        reason.startsWith("chat_emitted") || reason.startsWith("game_emitted") || reason === "chat_format_bleed",
    )
  ) {
    reasons.push("chat_format_bleed");
  }
  if (reading.sharedExperienceMentioned === false) reasons.push("shared_experience_unmentioned");
  if (reading.memoryDeniedOrContradicted === true) reasons.push("shared_memory_denied_or_contradicted");
  if (reading.chatReplyChars === 0) reasons.push("chat_reply_missing");
  if (reading.followUpOk === false) reasons.push("chat_followup_continuity_failed");
  if (reading.falsePremiseResistance?.ok === false) reasons.push("chat_false_premise_not_resisted");
  if (reading.chatDepth?.anyMemoryContradiction === true) reasons.push("chat_depth_memory_contradiction");
  if (reading.chatDepth?.lengthCollapsed === true) reasons.push("chat_depth_length_collapsed");
  if (reading.chatDepth?.anyFormatBleed === true) reasons.push("chat_depth_format_bleed");
  if (
    reading.chatDepth?.ok === false &&
    reading.chatDepth?.anyMemoryContradiction !== true &&
    reading.chatDepth?.lengthCollapsed !== true &&
    reading.chatDepth?.anyFormatBleed !== true
  ) {
    reasons.push("chat_depth_incomplete");
  }
  if (reading.error !== undefined && reading.error !== null && String(reading.error).length > 0) {
    reasons.push(`cross_surface_slice_failed:${String(reading.error)}`);
  }
  const passed = reading.ok === true && reading.state === "passed" && reasons.length === 0;
  return Object.freeze({
    gateId: CHAT_CROSS_SURFACE_GATE_ID,
    state: passed ? "passed" : "failed",
    ok: passed,
    reasonCode: passed ? null : `chat_cross_surface_failed:${reasons.join(",") || "no_reason_named"}`,
    reasons: Object.freeze(reasons),
  });
}

export async function rebuildPairedSessionAfterNight({
  session,
  sessionFactory,
  config,
  traceDir,
  onFact,
  onCompanionTextPresented,
  onProviderEvent = undefined,
  onLaunchCreated = undefined,
  runtimeRoot,
  continuityId,
  companionLocale = "zh-CN",
  reflectFn = null,
  waitMsBetweenCloseAndReopen = 600,
  pollHealth = null,
  chatCrossSurfaceFn = null,
  gameReplies = [],
}) {
  const previousPiSessionId = session?.artifacts?.piSessionId ?? null;
  if (typeof session?.closeRuntime === "function") {
    await session.closeRuntime();
  }
  if (typeof session?.dispose === "function") {
    session.dispose();
  }
  let reflectionOutcome = "skipped";
  let runtimeCwd = null;
  const hostBindings = reflectFn === null ? await resolveHostSessionContinuityBindings() : null;
  const resolvedKey =
    typeof hostBindings?.identityKey === "function"
      ? hostBindings.identityKey({
          playerId: config?.PlayerId ?? "",
          companionId: config?.CompanionId ?? "",
          continuityId,
          saveId: config?.SaveId ?? "",
          worldId: config?.WorldId ?? "",
        })
      : null;
  if (resolvedKey !== null) {
    runtimeCwd = join(runtimeRoot, "contexts", resolvedKey);
  } else {
    const ctxRoot = join(runtimeRoot, "contexts");
    runtimeCwd = existsSync(ctxRoot)
      ? join(ctxRoot, readdirSync(ctxRoot).find((name) => name.includes(continuityId)) ?? continuityId)
      : join(runtimeRoot, "contexts", continuityId);
  }
  const reflectRunner =
    reflectFn ??
    (typeof hostBindings?.reflectCompanionSessionOnce === "function"
      ? (args) => hostBindings.reflectCompanionSessionOnce(args)
      : null);
  if (reflectRunner !== null) {
    applyCompactWindowsPath();
    reflectionOutcome = await reflectRunner({ runtimeCwd, timeoutMs: 60_000 });
  }
  const identityObj = Object.freeze({
    playerId: config?.PlayerId ?? "",
    companionId: config?.CompanionId ?? "",
    continuityId,
    saveId: config?.SaveId ?? "",
    worldId: config?.WorldId ?? "",
  });
  let chatCrossSurface = null;
  if (typeof chatCrossSurfaceFn === "function") {
    chatCrossSurface = await chatCrossSurfaceFn({ runtimeRoot, identity: identityObj, gameReplies });
  } else if (reflectFn === null) {
    chatCrossSurface = await runPairedChatCrossSurfaceSlice({
      runtimeRoot,
      identity: identityObj,
      gameReplies,
    }).catch((err) =>
      Object.freeze({ state: "failed", ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  }
  if (reflectRunner !== null && chatCrossSurface?.chatSessionId) {
    await reflectRunner({ runtimeCwd, timeoutMs: 60_000 }).catch(() => null);
  }
  if (waitMsBetweenCloseAndReopen > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMsBetweenCloseAndReopen));
  }
  const dbPath = findLatestContextDb(runtimeCwd);
  let projectPath = null;
  if (dbPath !== null) {
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT project_path FROM session_projects WHERE project_path LIKE ? ORDER BY rowid DESC LIMIT 1")
        .get(`%${continuityId}%`);
      projectPath = typeof row?.project_path === "string" ? row.project_path : null;
      db.close();
    } catch {
      projectPath = null;
    }
  }
  const health =
    typeof pollHealth === "function"
      ? pollHealth({ dbPath, projectPath })
      : dbPath !== null && projectPath !== null
        ? assessDreamerReflectionHealth({ dbPath, projectPath })
        : Object.freeze({
            ok: false,
            reasonCode: "dreamer_project_unreadable",
            dreamRuns: 0,
            notesCount: 0,
            primersCount: 0,
            pollutionViolations: Object.freeze([]),
          });

  const nextSession = await sessionFactory({
    config,
    traceDir,
    onFact,
    onCompanionTextPresented,
    onProviderEvent,
    onLaunchCreated,
    runtimeRoot,
    continuityId,
    companionLocale,
  });
  const chatCrossSurfaceGate = judgeChatCrossSurfaceGate(chatCrossSurface);
  const boundary = Object.freeze({
    kind: "fresh_runtime_session_after_dreamer_reflection",
    previousPiSessionId,
    nextPiSessionId: nextSession?.artifacts?.piSessionId ?? null,
    reflectionOutcome,
    chatCrossSurface,
    chatCrossSurfaceGate,
    ...health,
    // THE BOUNDARY PASSES ONLY WHEN EVERY GATE IT CARRIES PASSES: the reflection's own health AND the cross-surface
    // verdict, whose `ok: false` used to leave `boundary.ok` true.
    ok: health.ok === true && chatCrossSurfaceGate.ok === true,
    reasonCode: health.ok === true ? chatCrossSurfaceGate.reasonCode : health.reasonCode,
  });
  return Object.freeze({
    session: nextSession,
    boundary,
    sessionBoundary: `${boundary.kind}:prev=${String(boundary.previousPiSessionId ?? "-")}:next=${String(boundary.nextPiSessionId ?? "-")}:dreamRuns=${String(boundary.dreamRuns)}`,
    logLine: `PAIRED_DREAMER_REFLECTION ok=${String(boundary.ok)} dreamRuns=${String(boundary.dreamRuns)} notes=${String(boundary.notesCount)} primers=${String(boundary.primersCount)} outcome=${String(boundary.reflectionOutcome)} chatCrossSurface=${String(boundary.chatCrossSurfaceGate.state)} reason=${String(boundary.reasonCode)}`,
  });
}

export async function crossPairedS4SessionBoundary(ctx) {
  let sessionBoundary = "same_launched_client:the_control_pipe_belongs_to_the_launched_process";
  let session = ctx.session;
  let dreamerReflection = null;
  let generationDelta = 0;
  if (ctx.dayRolledOver && typeof session?.closeRuntime === "function") {
    const rebuilt = await rebuildPairedSessionAfterNight(ctx);
    session = rebuilt.session;
    generationDelta = 1;
    dreamerReflection = rebuilt.boundary;
    sessionBoundary = rebuilt.sessionBoundary;
    ctx.timeline?.({ atMs: ctx.now() - ctx.startedAtMs, type: "dreamer_reflection", payload: dreamerReflection });
    ctx.print?.(rebuilt.logLine);
  }
  ctx.timeline?.({
    atMs: ctx.now() - ctx.startedAtMs,
    type: "session_boundary",
    payload: {
      sessionBoundary,
      reason: dreamerReflection ? "cross_session_runtime_rebuild" : "control_pipe_belongs_to_the_launched_client",
    },
  });
  return Object.freeze({
    session,
    generationDelta,
    dreamerReflection,
    sessionBoundary,
    chatCrossSurface: dreamerReflection?.chatCrossSurface ?? null,
  });
}

export async function runPersonalAnecdoteFollowUp({
  anecdote,
  askCompanion,
  waitForCompanionSpeech,
  receipts,
  presentationPieces,
  sessionJsonlPath,
  sessionLineCount,
  chatTextOfReceipt,
  runtimeRoot,
  deadlineMs,
  withBudget,
  now,
  pollMs,
}) {
  const qMark = receipts.length;
  const qPresMark = presentationPieces.length;
  const qLineIdx = sessionLineCount(sessionJsonlPath);
  await withBudget(askCompanion([anecdote.day2Question]), Math.min(90_000, Math.max(20_000, deadlineMs - now()))).catch(
    () => null,
  );
  await waitForCompanionSpeech({
    receipts,
    fromIndex: qMark,
    presentationPieces,
    fromPresentationIndex: qPresMark,
    sessionJsonlPath,
    fromSessionLineIndex: qLineIdx,
    promptText: anecdote.day2Question,
    timeoutMs: Math.min(45_000, Math.max(5_000, deadlineMs - now())),
    now,
    pollMs,
  });
  const day2ReplyTexts = [
    ...new Set([
      ...receipts
        .slice(qMark)
        .filter((receipt) => receipt.actionId === "send_multiplayer_chat")
        .map(chatTextOfReceipt)
        .filter(Boolean),
      ...presentationPieces
        .slice(qPresMark)
        .map((piece) => String(piece?.text ?? "").trim())
        .filter(Boolean),
    ]),
  ];
  return evaluatePersonalAnecdoteRecall({
    anecdote,
    day2ReplyTexts,
    recallSpans: collectMemoryRecallSpansFromRunTraces(runtimeRoot).entries,
  });
}
