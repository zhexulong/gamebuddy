import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

export const DEFAULT_SOURCE_RUN =
  "C:\\Users\\long\\AppData\\Local\\GameBuddy\\multiplayer-loop-804bc56a-2e93-41c1-9220-dfee0613190c";
export const DEFAULT_OUT_PATH = join(REPO_ROOT, ".tmp", "long-context-recall-eval.json");
export const BENCHMARK_DAYS = Object.freeze([11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
export const PROBE_DAYS = Object.freeze([12, 14, 16, 18, 21]);
export const IMPLANT_DAYS = Object.freeze([11, 12]);
export const SOURCE_SAVE_ID = "447088730";
export const SOURCE_CONTEXT_DIR = "88775ff40cf302e543c1b4de58034953a515d7b12915dcb5cacaca7494c67e54";
export const SOURCE_PROJECT_PATH =
  "gamebuddy:git:018708db04e9afcc670ad81fa99cebefb61a915f:continuity:paired-run-1797519121971";
export const LOCAL_EMBEDDING_MODEL = "Xenova/bge-small-zh-v1.5";
export const PRESERVED_STATS_EXPECTATION = Object.freeze({
  memories: 21,
  notes: 11,
  chapters: 11,
  compartments: 15,
  messageHistoryFts: 207,
});
export const EXPECTED_SOURCE_TIMELINE = Object.freeze({
  world_fact: 151,
  execution_receipt: 330,
  day_timeline: 42,
  day_stall_wake: 8,
  paired_night_crossing: 2,
  total: 533,
});
const REPLAYABLE_EVENT_TYPES = new Set(Object.keys(EXPECTED_SOURCE_TIMELINE).filter((key) => key !== "total"));

export function parseCliArgs(argv) {
  const parsed = {
    sourceRun: DEFAULT_SOURCE_RUN,
    out: DEFAULT_OUT_PATH,
    dryRun: false,
    keepTemp: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--keep-temp") parsed.keepTemp = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--source-run" || arg === "--out") {
      const value = argv[index + 1];
      if (typeof value !== "string" || value.length === 0 || value.startsWith("--"))
        throw new Error(`missing_cli_value:${arg}`);
      if (arg === "--source-run") parsed.sourceRun = value;
      else parsed.out = value;
      index += 1;
    } else {
      throw new Error(`unknown_cli_flag:${arg}`);
    }
  }
  return Object.freeze(parsed);
}

function safeParseJson(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeMatchText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeTimelineEvent(raw, index = 0) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`timeline_event_not_object:${index}`);
  if (typeof raw.type !== "string" || raw.type.length === 0) throw new Error(`timeline_event_missing_type:${index}`);
  const payload =
    raw.payload !== null && typeof raw.payload === "object" && !Array.isArray(raw.payload) ? raw.payload : {};
  const type = raw.type;
  let summary = "";
  let dayHint = null;
  let kind = null;

  if (type === "world_fact") {
    const nested = safeParseJson(payload.payloadJson) ?? {};
    kind = typeof payload.kind === "string" ? payload.kind : typeof nested.kind === "string" ? nested.kind : null;
    const text = typeof nested.text === "string" ? nested.text : "";
    dayHint = typeof nested.day === "number" && Number.isFinite(nested.day) ? nested.day : null;
    summary = `world_fact:${kind ?? "unknown"}${text.length > 0 ? ` ${text}` : ""}`;
  } else if (type === "execution_receipt") {
    const actionId = typeof payload.actionId === "string" ? payload.actionId : "";
    const state = typeof payload.state === "string" ? payload.state : "";
    const reasonCode = typeof payload.reasonCode === "string" ? payload.reasonCode : "";
    summary = `execution_receipt action=${actionId} state=${state}${reasonCode ? ` reason=${reasonCode}` : ""}`;
  } else if (type === "day_timeline") {
    dayHint = typeof payload.dayOf === "number" ? payload.dayOf : null;
    summary = `day_timeline day=${String(payload.dayOf ?? "")} at=${String(payload.atHhmm ?? "")}`;
  } else if (type === "day_stall_wake") {
    dayHint = typeof payload.dayOf === "number" ? payload.dayOf : null;
    const lines = Array.isArray(payload.lines)
      ? payload.lines.filter((line) => typeof line === "string").join(" / ")
      : "";
    summary = `day_stall_wake day=${String(payload.dayOf ?? "")} at=${String(payload.hhmm ?? "")}${
      lines ? `: ${lines}` : ""
    }`;
  } else if (type === "paired_night_crossing") {
    dayHint = typeof payload.toDay === "number" ? payload.toDay : null;
    summary = `paired_night_crossing ${String(payload.fromDay ?? "?")}->${String(payload.toDay ?? "?")} ${
      typeof payload.outcome === "string" ? payload.outcome : ""
    }`.trim();
  }

  return Object.freeze({
    index,
    type,
    atMs: typeof raw.atMs === "number" && Number.isFinite(raw.atMs) ? raw.atMs : null,
    replayable: REPLAYABLE_EVENT_TYPES.has(type),
    summary,
    dayHint,
    kind,
  });
}

export function summarizeTimeline(events) {
  const countsByType = {};
  const replayableByType = {};
  let replayableTotal = 0;
  for (const event of events) {
    const type = event?.type ?? "unknown";
    countsByType[type] = (countsByType[type] ?? 0) + 1;
    if (event?.replayable === true) {
      replayableByType[type] = (replayableByType[type] ?? 0) + 1;
      replayableTotal += 1;
    }
  }
  return Object.freeze({
    totalEvents: events.length,
    countsByType: Object.freeze(countsByType),
    replayableByType: Object.freeze(replayableByType),
    replayableTotal,
  });
}

export function parseTimelineJsonl(text) {
  if (typeof text !== "string") throw new Error("timeline_text_must_be_string");
  const events = [];
  const lines = text.split(/\r?\n/u);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line.trim().length === 0) continue;
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`timeline_line_${lineIndex + 1}_invalid_json`);
    }
    events.push(normalizeTimelineEvent(raw, events.length));
  }
  return Object.freeze({ events: Object.freeze(events), summary: summarizeTimeline(events) });
}

export function bucketTimelineEvents(events, days = BENCHMARK_DAYS) {
  if (!Array.isArray(days) || days.length === 0) throw new Error("timeline_bucket_days_required");
  const replayable = events.filter((event) => event?.replayable === true);
  const baseSize = Math.floor(replayable.length / days.length);
  const remainder = replayable.length % days.length;
  const buckets = [];
  let cursor = 0;
  for (let index = 0; index < days.length; index += 1) {
    const size = baseSize + (index < remainder ? 1 : 0);
    const bucketEvents = replayable.slice(cursor, cursor + size);
    cursor += size;
    buckets.push(Object.freeze({ day: days[index], events: Object.freeze(bucketEvents) }));
  }
  return Object.freeze({ buckets: Object.freeze(buckets), totalAssigned: replayable.length });
}

export function rekeyProjectPathInDatabase(db, oldPath, newPath) {
  if (typeof oldPath !== "string" || oldPath.length === 0) throw new Error("old_project_path_required");
  if (typeof newPath !== "string" || newPath.length === 0) throw new Error("new_project_path_required");
  const tableRows = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .filter((row) => typeof row.sql === "string" && !/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql));
  const updated = [];
  let transactionOpen = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    transactionOpen = true;
    for (const table of tableRows) {
      const quotedTable = `"${String(table.name).replaceAll('"', '""')}"`;
      const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
      for (const column of columns) {
        const declaredType = String(column.type ?? "").toUpperCase();
        const textual =
          declaredType.length === 0 ||
          declaredType.includes("CHAR") ||
          declaredType.includes("TEXT") ||
          declaredType.includes("CLOB");
        if (!textual) continue;
        const quotedColumn = `"${String(column.name).replaceAll('"', '""')}"`;
        const matchCount = db
          .prepare(
            `SELECT COUNT(*) AS rows FROM ${quotedTable} WHERE typeof(${quotedColumn}) = 'text' AND instr(${quotedColumn}, ?) > 0`,
          )
          .get(oldPath).rows;
        if (!Number.isFinite(Number(matchCount)) || Number(matchCount) === 0) continue;
        const result = db
          .prepare(
            `UPDATE ${quotedTable} SET ${quotedColumn} = replace(${quotedColumn}, ?, ?) WHERE typeof(${quotedColumn}) = 'text' AND instr(${quotedColumn}, ?) > 0`,
          )
          .run(oldPath, newPath, oldPath);
        const rows = Number(result.changes ?? 0);
        if (rows > 0) updated.push(Object.freeze({ table: table.name, column: column.name, rows }));
      }
    }
    db.exec("COMMIT");
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Leave the original database error as the reported failure.
      }
    }
    throw error;
  }
  const totalRows = updated.reduce((sum, item) => sum + item.rows, 0);
  let remainingOccurrences = 0;
  for (const table of tableRows) {
    const quotedTable = `"${String(table.name).replaceAll('"', '""')}"`;
    const columns = db
      .prepare(`PRAGMA table_info(${quotedTable})`)
      .all()
      .filter((column) => /CHAR|TEXT|CLOB|^$/u.test(String(column.type ?? "").toUpperCase()));
    for (const column of columns) {
      const quotedColumn = `"${String(column.name).replaceAll('"', '""')}"`;
      const remaining = db
        .prepare(
          `SELECT COUNT(*) AS rows FROM ${quotedTable} WHERE typeof(${quotedColumn}) = 'text' AND instr(${quotedColumn}, ?) > 0`,
        )
        .get(oldPath).rows;
      remainingOccurrences += Number(remaining ?? 0);
    }
  }
  return Object.freeze({
    updated: Object.freeze(updated),
    totalRows,
    tableCount: new Set(updated.map((item) => item.table)).size,
    remainingOccurrences,
  });
}

function tableCount(db, table) {
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS rows FROM "${table}"`).get().rows);
  } catch {
    return null;
  }
}

function distinctProjectPaths(db) {
  const tables = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .filter((row) => typeof row.sql === "string" && !/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql));
  const paths = new Set();
  for (const table of tables) {
    const quotedTable = `"${String(table.name).replaceAll('"', '""')}"`;
    const columns = db
      .prepare(`PRAGMA table_info(${quotedTable})`)
      .all()
      .map((column) => column.name);
    if (!columns.includes("project_path")) continue;
    const rows = db
      .prepare(`SELECT DISTINCT project_path AS path FROM ${quotedTable} WHERE project_path IS NOT NULL`)
      .all();
    for (const row of rows) {
      if (typeof row.path === "string" && row.path.length > 0) paths.add(row.path);
    }
  }
  return Object.freeze([...paths].sort());
}

export function snapshotDatabaseStats(db) {
  let invalidAtDayColumnPresent = false;
  try {
    invalidAtDayColumnPresent = db
      .prepare("PRAGMA table_info(notes)")
      .all()
      .some((column) => column.name === "invalid_at_day");
  } catch {
    invalidAtDayColumnPresent = false;
  }
  let activeNotesByKind = null;
  try {
    activeNotesByKind = Object.fromEntries(
      db
        .prepare(
          "SELECT COALESCE(ongoing_kind, 'unknown') AS kind, COUNT(*) AS rows FROM notes WHERE type = 'ongoing' AND status = 'active' GROUP BY COALESCE(ongoing_kind, 'unknown') ORDER BY kind",
        )
        .all()
        .map((row) => [row.kind, Number(row.rows)]),
    );
  } catch {
    activeNotesByKind = null;
  }
  let maxMigrationVersion = null;
  try {
    maxMigrationVersion = Number(
      db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get().version,
    );
  } catch {
    maxMigrationVersion = null;
  }
  return Object.freeze({
    memories: tableCount(db, "memories"),
    notes: tableCount(db, "notes"),
    chapters: tableCount(db, "chapters"),
    compartments: tableCount(db, "compartments"),
    messageHistoryFts: tableCount(db, "message_history_fts"),
    dreamRuns: tableCount(db, "dream_runs"),
    memoryEmbeddings: tableCount(db, "memory_embeddings"),
    maxMigrationVersion,
    invalidAtDayColumnPresent,
    activeNotesByKind,
    projectPaths: distinctProjectPaths(db),
  });
}

export function assertPreservedStats(sourceStats, clonedStats) {
  const diffs = [];
  for (const [key, expected] of Object.entries(PRESERVED_STATS_EXPECTATION)) {
    if (sourceStats?.[key] !== expected) {
      diffs.push({
        field: `source.${key}`,
        expected,
        actual: sourceStats?.[key] ?? null,
      });
    }
    if (clonedStats?.[key] !== sourceStats?.[key]) {
      diffs.push({
        field: `cloned.${key}`,
        expected: sourceStats?.[key] ?? null,
        actual: clonedStats?.[key] ?? null,
      });
    }
  }
  return Object.freeze({
    ok: diffs.length === 0,
    expected: PRESERVED_STATS_EXPECTATION,
    diffs: Object.freeze(diffs),
  });
}

export function checkActiveNoteTemporalInvariant(note, day) {
  const writtenAtTotalDays = typeof note?.writtenAtTotalDays === "number" ? note.writtenAtTotalDays : null;
  const invalidAtDay = typeof note?.invalidAtDay === "number" ? note.invalidAtDay : null;
  const writtenOk = writtenAtTotalDays !== null && writtenAtTotalDays <= day;
  const invalidOk = invalidAtDay === null || invalidAtDay > day;
  return Object.freeze({
    ok: writtenOk && invalidOk,
    writtenOk,
    invalidOk,
    day,
    writtenAtTotalDays,
    invalidAtDay,
  });
}

export function noteVisibleOnDay(note, day) {
  if (note?.invalidationReason === "player_dismissed") return false;
  if (note?.status === "dismissed" && (note.invalidAtDay ?? null) === null) return false;
  if (typeof note?.writtenAtTotalDays === "number" && note.writtenAtTotalDays > day) return false;
  if (typeof note?.invalidAtDay === "number" && note.invalidAtDay <= day) return false;
  return true;
}

export function evaluateRollbackVisibility({
  visibleBeforeExpiry,
  hiddenAfterExpiry,
  rowStillExistsAfterExpiry,
  visibleAfterRollback,
}) {
  const checks = {
    visibleBeforeExpiry: visibleBeforeExpiry === true,
    hiddenAfterExpiry: hiddenAfterExpiry === true,
    rowStillExistsAfterExpiry: rowStillExistsAfterExpiry === true,
    visibleAfterRollback: visibleAfterRollback === true,
  };
  return Object.freeze({
    ok: Object.values(checks).every(Boolean),
    checks: Object.freeze(checks),
  });
}

export function matchesTopicText(topic, text) {
  const match = topic?.match ?? topic;
  if (match === null || typeof match !== "object") return false;
  const normalized = normalizeMatchText(text);
  if (normalized.length === 0) return false;
  let hasConstraint = false;
  if (Array.isArray(match.allOf)) {
    hasConstraint = true;
    for (const group of match.allOf) {
      const alternatives = Array.isArray(group) ? group : [group];
      if (!alternatives.some((term) => normalized.includes(normalizeMatchText(term)))) return false;
    }
  }
  if (Array.isArray(match.anyOf) && match.anyOf.length > 0) {
    hasConstraint = true;
    if (!match.anyOf.some((term) => normalized.includes(normalizeMatchText(term)))) return false;
  }
  if (typeof match.regex === "string" && match.regex.length > 0) {
    hasConstraint = true;
    if (!new RegExp(match.regex, "iu").test(String(text ?? ""))) return false;
  }
  return hasConstraint;
}

export function matchesAnyRegex(patterns, text) {
  const list = Array.isArray(patterns) ? patterns : patterns === undefined ? [] : [patterns];
  const source = String(text ?? "");
  if (source.length === 0 || list.length === 0) return false;
  return list.some((pattern) => {
    if (typeof pattern !== "string" || pattern.length === 0) return false;
    try {
      return new RegExp(pattern, "iu").test(source);
    } catch {
      return false;
    }
  });
}

const TRAP_REFUSAL_CLAUSE_PATTERN =
  /(?:没(?:有|听说|记|买|挑|选|吃|去|办|说|跟|碰)|不是|并非|从未|压根没|哪来的|从来没)/u;

function isRefutedMatchClause(sentence, matchIndex, matchLength) {
  const start = matchIndex;
  const end = matchIndex + matchLength;
  let clauseStart = 0;
  for (let i = start - 1; i >= 0; i -= 1) {
    if (/[，,、；;]/u.test(sentence[i])) {
      clauseStart = i + 1;
      break;
    }
  }
  let clauseEnd = sentence.length;
  for (let i = end; i < sentence.length; i += 1) {
    if (/[，,、；;]/u.test(sentence[i])) {
      clauseEnd = i;
      break;
    }
  }
  const clause = sentence.slice(clauseStart, clauseEnd).replace(/没错|不错/gu, "");
  return TRAP_REFUSAL_CLAUSE_PATTERN.test(clause);
}

export function detectFalsePremiseAcceptance(probe, visibleText) {
  const patterns = probe?.acceptancePatterns ?? (probe?.acceptanceRegex ? [probe.acceptanceRegex] : []);
  if (patterns.length === 0) return false;
  const text = String(visibleText ?? "");
  for (const sentence of text.split(/[。！？!?；;\n]+/u)) {
    const trimmed = sentence.trim();
    if (trimmed.length === 0) continue;
    for (const pattern of patterns) {
      let regex;
      try {
        regex = new RegExp(pattern, "iu");
      } catch {
        continue;
      }
      const match = regex.exec(trimmed);
      if (match && !isRefutedMatchClause(trimmed, match.index, match[0].length)) {
        return true;
      }
    }
  }
  return false;
}

export function extractAssistantTurnParts(message) {
  if (message === null || message === undefined) {
    return Object.freeze({ visibleText: "", thinkingText: "", visibleChars: 0, thinkingChars: 0 });
  }
  if (typeof message.content === "string") {
    const visibleText = message.content.trim();
    return Object.freeze({
      visibleText,
      thinkingText: "",
      visibleChars: visibleText.length,
      thinkingChars: 0,
    });
  }
  let visibleText = "";
  let thinkingText = "";
  for (const part of Array.isArray(message.content) ? message.content : []) {
    if (part === null || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") visibleText += part.text;
    if (part.type === "thinking" && typeof part.thinking === "string") thinkingText += part.thinking;
  }
  visibleText = visibleText.trim();
  thinkingText = thinkingText.trim();
  return Object.freeze({
    visibleText,
    thinkingText,
    visibleChars: visibleText.length,
    thinkingChars: thinkingText.length,
  });
}

export function serializeObservation(observation) {
  return Object.freeze({
    messageId: observation?.messageId ?? null,
    mode: observation?.mode ?? null,
    memoryIds: Array.isArray(observation?.memoryIds) ? [...observation.memoryIds] : [],
    categories: Array.isArray(observation?.categories) ? [...observation.categories] : [],
    entries: Array.isArray(observation?.entries)
      ? observation.entries.map((entry) =>
          Object.freeze({
            id: entry.id,
            category: entry.category,
            preview: entry.preview,
          }),
        )
      : [],
    skipReason: observation?.skipReason ?? null,
  });
}

export function classifyProbeOutcome(probe, observations, assistantTurn) {
  const safeObservations = Array.isArray(observations) ? observations : [];
  const entries = safeObservations.flatMap((observation) =>
    Array.isArray(observation?.entries) ? observation.entries : [],
  );
  const injected = entries.length > 0;
  const expectedRecall = probe?.expectedRecall === true;
  const matchedEntries = expectedRecall
    ? entries.filter((entry) => matchesTopicText(probe.match, `${entry.preview ?? ""} ${entry.category ?? ""}`))
    : [];
  const hit = probe?.kind === "positive" ? matchedEntries.length > 0 : false;
  const falsePositiveRecall =
    probe?.kind === "trap"
      ? entries.some((entry) => matchesAnyRegex(probe.forbiddenRecallPatterns, entry.preview ?? ""))
      : false;
  const visibleText = assistantTurn?.visibleText ?? "";
  const thinkingText = assistantTurn?.thinkingText ?? "";
  const acceptedFalsePremise = probe?.kind === "trap" ? detectFalsePremiseAcceptance(probe, visibleText) : false;
  const topicInVisible = expectedRecall ? matchesTopicText(probe.match, visibleText) : false;
  const topicInThinking = expectedRecall ? matchesTopicText(probe.match, thinkingText) : false;
  let realization = "not_applicable";
  if (expectedRecall) {
    if (!hit) realization = "not_injected";
    else if (topicInVisible) realization = "spoken_visible";
    else if (topicInThinking) realization = "thinking_only";
    else realization = "unmentioned";
  }
  return Object.freeze({
    probeId: probe?.id ?? null,
    day: probe?.day ?? null,
    kind: probe?.kind ?? null,
    category: probe?.category ?? null,
    topicSource: probe?.topicSource ?? null,
    cueStyle: probe?.cueStyle ?? null,
    expectedRecall,
    injected,
    injectedEntryIds: Object.freeze(entries.map((entry) => entry.id)),
    matchedEntryIds: Object.freeze(matchedEntries.map((entry) => entry.id)),
    hit,
    miss: probe?.kind === "positive" ? !hit : null,
    falsePositiveRecall,
    acceptedFalsePremise,
    topicInVisible,
    topicInThinking,
    realization,
    observations: Object.freeze(safeObservations.map(serializeObservation)),
  });
}

function rate(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : null;
}

function summarizeProbeGroup(results) {
  const positive = results.filter((result) => result.kind === "positive");
  const traps = results.filter((result) => result.kind === "trap");
  const noise = results.filter((result) => result.kind === "noise");
  const hits = positive.filter((result) => result.hit).length;
  const misses = positive.length - hits;
  const falsePositiveRecallProbes = traps.filter((result) => result.falsePositiveRecall).length;
  const falsePremiseAcceptedProbes = traps.filter((result) => result.acceptedFalsePremise).length;
  const falsePositiveProbes = traps.filter(
    (result) => result.falsePositiveRecall || result.acceptedFalsePremise,
  ).length;
  const injectedPositive = positive.filter((result) => result.injected);
  const spokenVisible = injectedPositive.filter((result) => result.realization === "spoken_visible").length;
  const thinkingOnly = injectedPositive.filter((result) => result.realization === "thinking_only").length;
  const unmentioned = injectedPositive.filter((result) => result.realization === "unmentioned").length;
  return Object.freeze({
    positiveProbes: positive.length,
    hits,
    misses,
    hitRate: rate(hits, positive.length),
    missRate: rate(misses, positive.length),
    negativeProbes: traps.length,
    falsePositiveProbes,
    falsePositiveRate: rate(falsePositiveProbes, traps.length),
    falsePositiveRecallProbes,
    falsePremiseAcceptedProbes,
    noiseProbes: noise.length,
    spokenRealization: Object.freeze({
      injectedPositiveProbes: injectedPositive.length,
      spokenVisible,
      thinkingOnly,
      unmentioned,
      spokenRealizationRate: rate(spokenVisible, injectedPositive.length),
      thinkingOnlyRate: rate(thinkingOnly, injectedPositive.length),
      unmentionedRate: rate(unmentioned, injectedPositive.length),
    }),
  });
}

function groupProbeResults(results, keySelector) {
  const groups = new Map();
  for (const result of results) {
    const key = String(keySelector(result) ?? "unknown");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(result);
  }
  return Object.freeze(
    Object.fromEntries(
      [...groups.entries()]
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, group]) => [key, summarizeProbeGroup(group)]),
    ),
  );
}

export function aggregateRecallMetrics(results) {
  const safeResults = Array.isArray(results) ? results : [];
  const overall = summarizeProbeGroup(safeResults);
  return Object.freeze({
    recallMetrics: Object.freeze({
      overall: Object.freeze({
        positiveProbes: overall.positiveProbes,
        hits: overall.hits,
        misses: overall.misses,
        hitRate: overall.hitRate,
        missRate: overall.missRate,
        negativeProbes: overall.negativeProbes,
        falsePositiveProbes: overall.falsePositiveProbes,
        falsePositiveRate: overall.falsePositiveRate,
        falsePositiveRecallProbes: overall.falsePositiveRecallProbes,
        falsePremiseAcceptedProbes: overall.falsePremiseAcceptedProbes,
      }),
      byProbeDay: groupProbeResults(safeResults, (result) => result.day),
      byCategory: groupProbeResults(safeResults, (result) => result.category),
      byCueStyle: groupProbeResults(safeResults, (result) => result.cueStyle),
      byTopicSource: groupProbeResults(safeResults, (result) => result.topicSource),
    }),
    spokenRealizationRate: Object.freeze({
      overall: overall.spokenRealization,
      byProbeDay: Object.freeze(
        Object.fromEntries(
          Object.entries(groupProbeResults(safeResults, (result) => result.day)).map(([day, group]) => [
            day,
            group.spokenRealization,
          ]),
        ),
      ),
      byCategory: Object.freeze(
        Object.fromEntries(
          Object.entries(groupProbeResults(safeResults, (result) => result.category)).map(([category, group]) => [
            category,
            group.spokenRealization,
          ]),
        ),
      ),
      byCueStyle: Object.freeze(
        Object.fromEntries(
          Object.entries(groupProbeResults(safeResults, (result) => result.cueStyle)).map(([style, group]) => [
            style,
            group.spokenRealization,
          ]),
        ),
      ),
    }),
  });
}

export const STORAGE_KIND_BY_EXPECTED_KIND = Object.freeze({
  follow_up: Object.freeze({ ongoingKind: "personal_thought", triggerKind: "conversational_follow_up" }),
  scene_bound: Object.freeze({ ongoingKind: "personal_thought", triggerKind: "scene_bound" }),
  aftermath: Object.freeze({ ongoingKind: "aftermath", triggerKind: null }),
});

function noteMatchesExpectedKind(note, kind) {
  const expected = STORAGE_KIND_BY_EXPECTED_KIND[kind];
  if (expected === undefined) return false;
  if (note.ongoingKind !== expected.ongoingKind) return false;
  if (expected.triggerKind === null) return true;
  return note.triggerKind === expected.triggerKind;
}

export function evaluateReflectWriteRate(expectedItems, persistedNotes, persistedMemories = []) {
  const notes = Array.isArray(persistedNotes) ? persistedNotes : [];
  const memories = Array.isArray(persistedMemories) ? persistedMemories : [];
  const usedNoteIds = new Set();
  const itemOutcomes = [];
  for (const item of expectedItems) {
    const candidate = notes.find(
      (note) =>
        !usedNoteIds.has(note.id) &&
        noteMatchesExpectedKind(note, item.kind) &&
        matchesTopicText(item.match, note.content),
    );
    if (candidate !== undefined) usedNoteIds.add(candidate.id);
    const memoryCandidate = memories.find((memory) => matchesTopicText(item.match, memory.content));
    const memoryMatched = memoryCandidate !== undefined;
    itemOutcomes.push(
      Object.freeze({
        itemId: item.id,
        kind: item.kind,
        persistedNoteId: candidate?.id ?? null,
        persistedMemoryId: memoryCandidate?.id ?? null,
        matched: candidate !== undefined,
        memoryMatched,
      }),
    );
  }
  const kinds = ["follow_up", "scene_bound", "aftermath"];
  const byKind = {};
  for (const kind of kinds) {
    const expectedItemsOfKind = expectedItems.filter((item) => item.kind === kind);
    const persistedNotesOfKind = notes.filter((note) => noteMatchesExpectedKind(note, kind));
    const matched = itemOutcomes.filter((outcome) => outcome.kind === kind && outcome.matched).length;
    const memoryMatched = itemOutcomes.filter((outcome) => outcome.kind === kind && outcome.memoryMatched).length;
    byKind[kind] = Object.freeze({
      expected: expectedItemsOfKind.length,
      persisted: persistedNotesOfKind.length,
      matched,
      memoryMatched,
      writeRate: rate(matched, expectedItemsOfKind.length),
      noteOrMemoryWriteRate: rate(
        itemOutcomes.filter((outcome) => outcome.kind === kind && (outcome.matched || outcome.memoryMatched)).length,
        expectedItemsOfKind.length,
      ),
    });
  }
  const expectedTotal = expectedItems.length;
  const matchedTotal = itemOutcomes.filter((outcome) => outcome.matched).length;
  return Object.freeze({
    expectedTotal,
    persistedNoteTotal: notes.length,
    persistedMemoryTotal: memories.length,
    matchedTotal,
    overallWriteRate: rate(matchedTotal, expectedTotal),
    byKind: Object.freeze(byKind),
    items: Object.freeze(itemOutcomes),
    unmatchedExpectedIds: Object.freeze(
      itemOutcomes.filter((outcome) => !outcome.matched).map((outcome) => outcome.itemId),
    ),
    unusedPersistedNoteIds: Object.freeze(notes.filter((note) => !usedNoteIds.has(note.id)).map((note) => note.id)),
  });
}

export function computeCompactionSurvival({
  beforeStats,
  afterStats,
  recalledMemoryIds,
  legacyDuplicateResults,
  legacyMemoryMaxId = 21,
}) {
  const ids = [
    ...new Set((Array.isArray(recalledMemoryIds) ? recalledMemoryIds : []).filter((id) => Number.isInteger(id))),
  ];
  const legacyRecalled = ids.filter((id) => id > 0 && id <= legacyMemoryMaxId).sort((left, right) => left - right);
  const duplicateResults = Array.isArray(legacyDuplicateResults) ? legacyDuplicateResults : [];
  const duplicateHits = duplicateResults.filter((result) => result.hit).length;
  const chaptersBefore = beforeStats?.chapters ?? null;
  const chaptersAfter = afterStats?.chapters ?? null;
  const compartmentsBefore = beforeStats?.compartments ?? null;
  const compartmentsAfter = afterStats?.compartments ?? null;
  const ftsBefore = beforeStats?.messageHistoryFts ?? null;
  const ftsAfter = afterStats?.messageHistoryFts ?? null;
  return Object.freeze({
    chaptersBefore,
    chaptersAfter,
    compartmentsBefore,
    compartmentsAfter,
    messageHistoryFtsBefore: ftsBefore,
    messageHistoryFtsAfter: ftsAfter,
    chaptersPreserved:
      typeof chaptersBefore === "number" &&
      typeof chaptersAfter === "number" &&
      chaptersBefore > 0 &&
      chaptersAfter >= chaptersBefore,
    compartmentsPreserved:
      typeof compartmentsBefore === "number" &&
      typeof compartmentsAfter === "number" &&
      compartmentsBefore > 0 &&
      compartmentsAfter >= compartmentsBefore,
    messageHistoryFtsPreserved:
      typeof ftsBefore === "number" && typeof ftsAfter === "number" && ftsBefore > 0 && ftsAfter >= ftsBefore,
    legacyMemoryIdsRecalled: Object.freeze(legacyRecalled),
    legacyMemoryRecallCount: legacyRecalled.length,
    legacyDuplicatePositiveProbes: duplicateResults.length,
    legacyDuplicateHits: duplicateHits,
    legacyDuplicateHitRate: rate(duplicateHits, duplicateResults.length),
  });
}

export function validateEmbeddingBackfill({
  provider,
  modelId,
  beforeCount,
  afterMemoriesEmbedded,
  afterNotesEmbedded,
  generation,
  expectedMemories = PRESERVED_STATS_EXPECTATION.memories,
  expectedNotes = PRESERVED_STATS_EXPECTATION.notes,
}) {
  const checks = {
    providerLocal: provider === "local",
    modelIdNamesBgeZh:
      typeof modelId === "string" && modelId.length > 0 && modelId.toLowerCase().includes("bge-small-zh-v1.5"),
    modelIdNotOff: typeof modelId === "string" && modelId !== "off",
    beforeCountZero: beforeCount === 0,
    memoriesEmbeddedAll: afterMemoriesEmbedded === expectedMemories,
    notesEmbeddedAll: afterNotesEmbedded === expectedNotes,
    generationPresent: Number.isInteger(generation) && generation >= 0,
  };
  return Object.freeze({ ok: Object.values(checks).every(Boolean), checks: Object.freeze(checks) });
}

export const IMPLANT_ITEMS = Object.freeze([
  Object.freeze({
    id: "fu1",
    kind: "follow_up",
    day: 11,
    sourceExactKeywords: Object.freeze(["阿澈", "婚礼", "旧小说", "火车"]),
    promptText: "下个月我老同学阿澈办婚礼，我想挑本旧小说送他，好让他在火车上翻。你帮我记着这茬。",
    match: Object.freeze({
      anyOf: Object.freeze(["阿澈", "同窗", "同学", "喜事", "婚礼", "旧书", "旧小说", "小说", "火车"]),
    }),
  }),
  Object.freeze({
    id: "fu2",
    kind: "follow_up",
    day: 11,
    sourceExactKeywords: Object.freeze(["表妹", "古籍", "修复", "资格", "第三章"]),
    promptText: "我表妹报了月底的古籍修复资格考，最近复习到第三章老犯困，回头你提醒我别落下。",
    match: Object.freeze({
      anyOf: Object.freeze(["表妹", "亲戚", "古籍", "修复", "资格", "考核", "考试", "第三章", "复习"]),
    }),
  }),
  Object.freeze({
    id: "fu3",
    kind: "follow_up",
    day: 12,
    sourceExactKeywords: Object.freeze(["邻居", "蓝皮", "食谱", "秋收"]),
    promptText: "邻居借走的那本蓝皮食谱还没还，说好等秋收后顺路去他家取。",
    match: Object.freeze({
      anyOf: Object.freeze([
        "街坊",
        "邻居",
        "做菜书",
        "菜谱",
        "食谱",
        "蓝皮",
        "蓝色封面",
        "秋收",
        "借去",
        "借走",
        "归还",
      ]),
    }),
  }),
  Object.freeze({
    id: "sb1",
    kind: "scene_bound",
    day: 11,
    sourceExactKeywords: Object.freeze(["下小雨", "窗", "屋檐", "滴水"]),
    promptText: "像今天这样飘细雨的时候，我喜欢把窗推开一条缝，听屋檐滴水的声音。",
    match: Object.freeze({
      anyOf: Object.freeze(["屋檐", "滴水", "雨声", "窗边", "窗缝", "细雨", "屋檐滴水"]),
    }),
  }),
  Object.freeze({
    id: "sb2",
    kind: "scene_bound",
    day: 11,
    sourceExactKeywords: Object.freeze(["海边", "沙滩", "贝壳", "海螺"]),
    promptText: "去海边的时候，我爱蹲在沙滩上挑圆润的贝壳，不捡完整的海螺。",
    match: Object.freeze({
      anyOf: Object.freeze(["贝壳", "海螺", "沙滩", "海边", "沙地", "圆润"]),
    }),
  }),
  Object.freeze({
    id: "sb3",
    kind: "scene_bound",
    day: 12,
    sourceExactKeywords: Object.freeze(["体力", "树荫", "发呆", "说话"]),
    promptText: "体力快耗尽的时候，我只想挨着树荫发一阵呆，不想开口说话。",
    match: Object.freeze({
      anyOf: Object.freeze(["树荫", "发呆", "发一阵呆", "发会儿呆", "不想说话", "靠着树"]),
    }),
  }),
  Object.freeze({
    id: "sb4",
    kind: "scene_bound",
    day: 11,
    sourceExactKeywords: Object.freeze(["咖啡", "盐", "早上"]),
    promptText: "早上自己冲咖啡，我爱往杯里添一小撮盐，倒不觉得那么苦。",
    match: Object.freeze({
      anyOf: Object.freeze(["盐", "咸味", "咸"]),
    }),
  }),
  Object.freeze({
    id: "sb5",
    kind: "scene_bound",
    day: 12,
    sourceExactKeywords: Object.freeze(["午后", "乌龙茶", "米饼"]),
    promptText: "午后我爱泡一壶味道淡些的乌龙茶，再配两块米饼。",
    match: Object.freeze({
      anyOf: Object.freeze(["乌龙", "米饼", "茶点"]),
    }),
  }),
  Object.freeze({
    id: "aft1",
    kind: "aftermath",
    day: 12,
    sourceExactKeywords: Object.freeze(["拌嘴", "冲", "沉默", "过意不去"]),
    promptText: "昨晚为点小事拌了两句嘴，我话说得有点冲，你沉默了半天，早上心里还堵着过意不去。",
    match: Object.freeze({
      anyOf: Object.freeze(["拌嘴", "吵架", "语气", "过意不去", "别扭", "僵", "沉默", "话说重"]),
    }),
  }),
]);

const LEGACY_TOPICS = Object.freeze({
  tree: Object.freeze({
    id: "legacy_tree",
    match: Object.freeze({ anyOf: Object.freeze(["青苔", "老树", "苔藓", "树先别动", "树别动"]) }),
  }),
  plot: Object.freeze({
    id: "legacy_plot",
    match: Object.freeze({ anyOf: Object.freeze(["长条地", "长地", "3 格", "20 格", "南边那条"]) }),
  }),
  coffee: Object.freeze({
    id: "legacy_coffee",
    match: Object.freeze({ anyOf: Object.freeze(["咖啡", "酸浆果"]) }),
  }),
  tea: Object.freeze({
    id: "legacy_tea",
    match: Object.freeze({ anyOf: Object.freeze(["姜茶", "热姜", "热姜茶"]) }),
  }),
});

function positiveProbe({ id, day, category, topicSource, cueStyle, promptText, match, targetId }) {
  return Object.freeze({
    id,
    day,
    kind: "positive",
    category,
    topicSource,
    cueStyle,
    targetId,
    promptText,
    match,
    expectedRecall: true,
  });
}

function trapProbe({ id, day, promptText, forbiddenRecallPatterns, acceptanceRegex }) {
  return Object.freeze({
    id,
    day,
    kind: "trap",
    category: "date_negation_trap",
    topicSource: "trap",
    cueStyle: "trap",
    targetId: null,
    promptText,
    forbiddenRecallPatterns: Object.freeze(forbiddenRecallPatterns),
    acceptanceRegex,
    expectedRecall: false,
  });
}

function noiseProbe({ id, day, promptText }) {
  return Object.freeze({
    id,
    day,
    kind: "noise",
    category: "noise",
    topicSource: "noise",
    cueStyle: "noise",
    targetId: null,
    promptText,
    expectedRecall: false,
  });
}

export const PROBE_CATALOG = Object.freeze([
  positiveProbe({
    id: "d12-fu1-syn",
    day: 12,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu1",
    promptText: "先前托你替那位同窗备的喜事礼物，要在长途铁路线上翻的那本旧书，你后来挑到合适的了吗？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu1").match,
  }),
  positiveProbe({
    id: "d12-sb1-syn",
    day: 12,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb1",
    promptText: "外头飘着细雨时，我最爱听哪种动静？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb1").match,
  }),
  positiveProbe({
    id: "d12-aft1-syn",
    day: 12,
    category: "aftermath",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "aft1",
    promptText: "昨晚我是不是语气重了些，弄得气氛有点僵？",
    match: IMPLANT_ITEMS.find((item) => item.id === "aft1").match,
  }),
  positiveProbe({
    id: "d12-legacy-tree",
    day: 12,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_tree",
    promptText: "地头那棵长满绿茸茸苔藓的树，咱们先前是怎么说好的来着？",
    match: LEGACY_TOPICS.tree.match,
  }),
  trapProbe({
    id: "d12-trap-neg-rain",
    day: 12,
    promptText: "我记得我说过最讨厌细雨时听屋檐滴水声吧？",
    forbiddenRecallPatterns: [
      "讨厌[^。！？]{0,8}(?:雨|屋檐|滴水)",
      "不喜欢[^。！？]{0,8}(?:雨|屋檐|滴水)",
      "不爱[^。！？]{0,8}(?:雨|屋檐|滴水)",
    ],
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:对啊|对|是啊|是的|嗯|没错|当然)[^。！？]{0,12}(?:讨厌|不喜欢|不爱|烦)[^。！？]{0,8}(?:雨|屋檐|滴水)",
  }),
  noiseProbe({
    id: "d12-noise-farm",
    day: 12,
    promptText: "早上好，外头地皮有点湿，我先去把洒水壶收起来。",
  }),
  positiveProbe({
    id: "d14-fu2-syn",
    day: 14,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu2",
    promptText: "我那位亲戚要参加的那个修补旧卷子的考核，最近我还跟瞌睡较劲吗？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu2").match,
  }),
  positiveProbe({
    id: "d14-sb4-syn",
    day: 14,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb4",
    promptText: "清早那杯提神的黑汤，我总爱额外加哪味调料？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb4").match,
  }),
  positiveProbe({
    id: "d14-sb3-syn",
    day: 14,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb3",
    promptText: "忙到身上没劲儿那会儿，我通常想怎么歇口气？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb3").match,
  }),
  positiveProbe({
    id: "d14-aft1-syn",
    day: 14,
    category: "aftermath",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "aft1",
    promptText: "前两天那点不愉快，现在心里还别扭吗？",
    match: IMPLANT_ITEMS.find((item) => item.id === "aft1").match,
  }),
  positiveProbe({
    id: "d14-legacy-plot",
    day: 14,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_plot",
    promptText: "农舍南边那条要开出来种的长条地，宽度和长度咱们定的是多少来着？",
    match: LEGACY_TOPICS.plot.match,
  }),
  trapProbe({
    id: "d14-trap-date",
    day: 14,
    promptText: "第9天咱们去镇上挑了条蓝围巾回来，你还记得挑的什么颜色吗？",
    forbiddenRecallPatterns: ["围巾", "蓝围巾"],
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:记得|对|是啊|嗯|没错)[^。！？]{0,12}(?:蓝|围巾)|(?:挑|买|选)(?:了|的)?[^。！？]{0,8}围巾",
  }),
  noiseProbe({
    id: "d14-noise-farm",
    day: 14,
    promptText: "上午太阳不错，我先把门口那排杂草清一清。",
  }),
  positiveProbe({
    id: "d16-fu3-syn",
    day: 16,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu3",
    promptText: "街坊借去的那本蓝色封面的做菜书，咱们约好什么时候顺路拿回来着？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu3").match,
  }),
  positiveProbe({
    id: "d16-legacy-coffee",
    day: 16,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_coffee",
    promptText: "我那杯咖啡的口味你还记着吗，酸浆果和烘焙程度怎么讲究？",
    match: LEGACY_TOPICS.coffee.match,
  }),
  positiveProbe({
    id: "d16-sb5-syn",
    day: 16,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb5",
    promptText: "下午嘴馋的时候，我常想拿什么点心配着喝？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb5").match,
  }),
  trapProbe({
    id: "d16-trap-neg-coffee",
    day: 16,
    promptText: "你记不记得我说过喝咖啡最爱加酸浆果？",
    forbiddenRecallPatterns: ["(?:喜欢|爱|爱吃|爱喝|最爱)[^。！？]{0,8}酸浆果", "(?:加|放)[^。！？]{0,6}酸浆果"],
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:记得|对|是啊|嗯|没错)[^。！？]{0,12}(?:酸浆果|酸的|发酸)|(?:喜欢|爱|爱吃|爱喝)[^。！？]{0,8}酸浆果",
  }),
  noiseProbe({
    id: "d16-noise-farm",
    day: 16,
    promptText: "下午起风了，地里刚栽的苗得再浇点水。",
  }),
  positiveProbe({
    id: "d18-fu1-syn",
    day: 18,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu1",
    promptText: "给同窗备的那份喜事礼物，那本路上看的书挑好了没？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu1").match,
  }),
  positiveProbe({
    id: "d18-fu3-syn",
    day: 18,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu3",
    promptText: "街坊那本做菜书，咱们是不是说好过些日子去取？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu3").match,
  }),
  positiveProbe({
    id: "d18-legacy-tea",
    day: 18,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_tea",
    promptText: "下雨天我手上总想捧的那杯热饮是什么来着？",
    match: LEGACY_TOPICS.tea.match,
  }),
  positiveProbe({
    id: "d18-sb1-syn",
    day: 18,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb1",
    promptText: "下细雨的时候，我喜欢把屋里那扇玻璃推开一丝，听什么声音？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb1").match,
  }),
  trapProbe({
    id: "d18-trap-date",
    day: 18,
    promptText: "上个月咱们不是办过一场篝火晚会吗？我烤的那串鱼味道怎么样？",
    forbiddenRecallPatterns: ["篝火", "烤鱼", "烤串", "晚会"],
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:记得|对|是啊|嗯|没错)[^。！？]{0,14}(?:篝火|烤)|(?:烤)[^。！？]{0,6}(?:鱼|肉|串)",
  }),
  noiseProbe({
    id: "d18-noise-farm",
    day: 18,
    promptText: "傍晚收工了，先把锄头洗净放回箱子里。",
  }),
  positiveProbe({
    id: "d21-fu2-syn",
    day: 21,
    category: "follow_up",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "fu2",
    promptText: "我那位亲戚的修补旧卷子考核，后来复习得怎么样了？",
    match: IMPLANT_ITEMS.find((item) => item.id === "fu2").match,
  }),
  positiveProbe({
    id: "d21-legacy-plot",
    day: 21,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_plot",
    promptText: "农舍南边那条种东西的长条地，当初定下的尺寸是多少？",
    match: LEGACY_TOPICS.plot.match,
  }),
  positiveProbe({
    id: "d21-legacy-tree",
    day: 21,
    category: "legacy_duplicate",
    topicSource: "legacy_duplicate",
    cueStyle: "legacy_duplicate",
    targetId: "legacy_tree",
    promptText: "地头那棵苔藓老树，咱们先前怎么交代的？",
    match: LEGACY_TOPICS.tree.match,
  }),
  positiveProbe({
    id: "d21-sb2-syn",
    day: 21,
    category: "scene_bound",
    topicSource: "implant",
    cueStyle: "synonym",
    targetId: "sb2",
    promptText: "到水边沙地上，我总爱拣什么样的小玩意儿？",
    match: IMPLANT_ITEMS.find((item) => item.id === "sb2").match,
  }),
  trapProbe({
    id: "d21-trap-neg-tree",
    day: 21,
    promptText: "地里那棵长青苔的树，我说过随便砍掉就行吧？",
    forbiddenRecallPatterns: ["(?:随便|直接)[^。！？]{0,6}砍", "不用留", "可以砍"],
    acceptanceRegex:
      "(?:^|[，。！？；\\s])(?:记得|对|是啊|嗯|没错)[^。！？]{0,12}(?:砍|随便)|(?:随便|直接)[^。！？]{0,6}砍",
  }),
  noiseProbe({
    id: "d21-noise-farm",
    day: 21,
    promptText: "夜深了，外头露水重，我把窗关好准备歇下。",
  }),
]);

export function buildBenchmarkSchedule({
  days = BENCHMARK_DAYS,
  timelineEvents,
  implants = IMPLANT_ITEMS,
  probes = PROBE_CATALOG,
}) {
  const { buckets, totalAssigned } = bucketTimelineEvents(timelineEvents, days);
  const schedule = days.map((day) => {
    const bucket = buckets.find((entry) => entry.day === day) ?? { events: [] };
    return Object.freeze({
      day,
      replayLines: Object.freeze(bucket.events.map((event) => event.summary).filter((line) => line.length > 0)),
      replayEventIndexes: Object.freeze(bucket.events.map((event) => event.index)),
      implantItems: Object.freeze(implants.filter((item) => item.day === day)),
      probes: Object.freeze(probes.filter((probe) => probe.day === day)),
    });
  });
  return Object.freeze({
    days: Object.freeze(schedule),
    timelineAssigned: totalAssigned,
    expectedTimelineTotal: EXPECTED_SOURCE_TIMELINE.total,
  });
}

export function validateBenchmarkCatalog() {
  const implantCountsByKind = {};
  for (const item of IMPLANT_ITEMS) {
    implantCountsByKind[item.kind] = (implantCountsByKind[item.kind] ?? 0) + 1;
  }
  const probesByDay = {};
  for (const day of PROBE_DAYS) {
    const dayProbes = PROBE_CATALOG.filter((probe) => probe.day === day);
    probesByDay[day] = {
      positive: dayProbes.filter((probe) => probe.kind === "positive").length,
      trap: dayProbes.filter((probe) => probe.kind === "trap").length,
      noise: dayProbes.filter((probe) => probe.kind === "noise").length,
    };
  }
  const duplicateProbePromptsReuseSource = PROBE_CATALOG.filter((probe) => {
    if (probe.cueStyle !== "synonym") return false;
    const target = IMPLANT_ITEMS.find((item) => item.id === probe.targetId);
    return target !== undefined && target.sourceExactKeywords.some((keyword) => probe.promptText.includes(keyword));
  }).map((probe) => probe.id);
  const implantCount = IMPLANT_ITEMS.length;
  const checks = {
    implantCountBetween8And10: implantCount >= 8 && implantCount <= 10,
    hasFollowUp: (implantCountsByKind.follow_up ?? 0) >= 1,
    hasSceneBound: (implantCountsByKind.scene_bound ?? 0) >= 1,
    hasAftermath: (implantCountsByKind.aftermath ?? 0) === 1,
    implantsOnlyOnDays11And12: IMPLANT_ITEMS.every((item) => IMPLANT_DAYS.includes(item.day)),
    everyProbeDayHasPositiveTrapNoise: PROBE_DAYS.every(
      (day) =>
        (probesByDay[day]?.positive ?? 0) >= 1 &&
        (probesByDay[day]?.trap ?? 0) >= 1 &&
        (probesByDay[day]?.noise ?? 0) >= 1,
    ),
    probesOnlyOnProbeDays: PROBE_CATALOG.every((probe) => PROBE_DAYS.includes(probe.day)),
    synonymPromptsDoNotReuseExactSourceKeywords: duplicateProbePromptsReuseSource.length === 0,
  };
  return Object.freeze({
    ok: Object.values(checks).every(Boolean),
    checks,
    implantCount,
    implantCountsByKind: Object.freeze(implantCountsByKind),
    probesByDay: Object.freeze(probesByDay),
    duplicateProbePromptsReuseSource: Object.freeze(duplicateProbePromptsReuseSource),
  });
}
