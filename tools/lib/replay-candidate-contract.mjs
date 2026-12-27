import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseReceiptEvidence } from "./multiday-baseline.mjs";

export const REPLAY_CANDIDATE_SCHEMA = "gamebuddy-replay-candidate/v1";
export const REPLAY_CANDIDATE_KINDS = Object.freeze([
  "receipt_failure",
  "plan_refusal",
  "observation_refusal",
  "dialogue_gate_failure",
  "event_body_hold",
  "mine_ladder_direction",
  "multi_swing_rock",
]);
export const REPLAY_CANDIDATE_ROUTES = Object.freeze([
  "csharp_execution",
  "frame_replay",
  "dialogue_rejudge",
  "completion_contract",
]);

const ROUTE_BY_KIND = Object.freeze({
  receipt_failure: "csharp_execution",
  plan_refusal: "frame_replay",
  observation_refusal: "frame_replay",
  dialogue_gate_failure: "dialogue_rejudge",
  event_body_hold: "frame_replay",
  mine_ladder_direction: "csharp_execution",
  multi_swing_rock: "completion_contract",
});
const RECEIPT_CONTEXT_FIELDS = Object.freeze(["tile", "slot", "itemId", "location"]);
const CONTEXT_FIELDS_BY_KIND = Object.freeze({
  receipt_failure: RECEIPT_CONTEXT_FIELDS,
  mine_ladder_direction: RECEIPT_CONTEXT_FIELDS,
  multi_swing_rock: RECEIPT_CONTEXT_FIELDS,
  plan_refusal: Object.freeze(["tile"]),
  observation_refusal: Object.freeze([]),
  dialogue_gate_failure: Object.freeze([]),
  event_body_hold: Object.freeze([]),
});
const DETAIL_LIMIT = 512;
const MAX_SESSION_FILES = 64;
const MAX_SESSION_LINES_PER_FILE = 20_000;
const MAX_SESSION_BYTES_PER_FILE = 8 * 1024 * 1024;
const MAX_WALK_DEPTH = 10;
const MAX_WALK_DIRS = 2_000;
const SKIP_WALK_DIRS = new Set(["save", "input", "probe", ".git", "node_modules"]);
const EVENT_HOLD = /身体:\s*忙\s*·\s*持有:\s*event/gu;
const EVENT_UNPUBLISHED = /过场:\s*内容未发布/gu;

function textOrNull(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.length === 0 ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function safeSliceEnd(text, end) {
  if (end <= 0) return 0;
  if (end >= text.length) return text.length;
  const last = text.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

function boundText(value, limit = DETAIL_LIMIT) {
  const text = textOrNull(value);
  if (text === null) return null;
  return text.length <= limit ? text : `${text.slice(0, safeSliceEnd(text, limit - 1))}…`;
}

function countMatches(text, pattern) {
  let count = 0;
  for (const _ of text.matchAll(pattern)) count += 1;
  return count;
}

function coordinateInText(text) {
  if (typeof text !== "string") return null;
  const match = /(?:^|[:=,;(@])(\d+,\d+)(?=$|[;:,。)\s])/u.exec(text);
  return match ? match[1] : null;
}

function inside(root, file) {
  const rel = relative(resolve(root), resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function stableCounts(map) {
  return Object.fromEntries(
    [...map.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])),
  );
}

function candidateId(candidate, identity) {
  const material = JSON.stringify([
    candidate.schema,
    candidate.runId,
    candidate.kind,
    candidate.actionId,
    candidate.reasonCode,
    candidate.state,
    candidate.gameTime,
    candidate.location,
    candidate.tile,
    candidate.itemId,
    candidate.slot,
    candidate.evidence?.detail ?? null,
    candidate.evidence?.source ?? null,
    candidate.missingContext,
    candidate.replayRoute,
    identity?.atMs ?? null,
    identity?.executionId ?? null,
    identity?.requestId ?? null,
    identity?.programId ?? null,
    identity?.nodeId ?? null,
    identity?.nodeAttempt ?? null,
    identity?.key ?? null,
    identity?.toolCallId ?? null,
  ]);
  return createHash("sha256").update(material).digest("hex").slice(0, 32);
}

function missingContextFor(kind, fields) {
  const required = CONTEXT_FIELDS_BY_KIND[kind] ?? [];
  return required.filter((field) => {
    const value = fields[field];
    return value === null || value === undefined || value === "";
  });
}

function replayCandidate(input) {
  if (!Object.hasOwn(ROUTE_BY_KIND, input.kind)) throw new Error(`replay_candidate_kind_unknown:${input.kind}`);
  const fields = {
    location: textOrNull(input.location),
    tile: textOrNull(input.tile),
    itemId: textOrNull(input.itemId),
    slot: textOrNull(input.slot),
  };
  const candidate = {
    schema: REPLAY_CANDIDATE_SCHEMA,
    id: "",
    runId: textOrNull(input.runId) ?? "",
    kind: input.kind,
    actionId: textOrNull(input.actionId),
    reasonCode: textOrNull(input.reasonCode),
    state: textOrNull(input.state),
    gameTime: textOrNull(input.gameTime),
    location: fields.location,
    tile: fields.tile,
    itemId: fields.itemId,
    slot: fields.slot,
    evidence: input.evidence ?? null,
    missingContext: Array.isArray(input.missingContext) ? input.missingContext : missingContextFor(input.kind, fields),
    replayRoute: input.replayRoute ?? ROUTE_BY_KIND[input.kind],
  };
  candidate.id = candidateId(candidate, input.identity);
  return candidate;
}

/**
 * Canonical parser for a timeline row. Returns null for non-receipt rows, otherwise the normalized receipt with
 * its payload format recorded so a drift between `worldFactPayload` and `payload` stays visible.
 */
export function normalizeTimelineReceipt(row) {
  if (!row || typeof row !== "object" || row.type !== "execution_receipt") return null;
  let payloadFormat = "unknown";
  let payloadValue = null;
  if (row.worldFactPayload !== undefined && row.worldFactPayload !== null) {
    payloadFormat = "worldFactPayload";
    payloadValue = row.worldFactPayload;
  } else if (row.payload !== undefined && row.payload !== null) {
    payloadFormat = "payload";
    payloadValue = row.payload;
  }
  const payload =
    payloadValue !== null && typeof payloadValue === "object" && !Array.isArray(payloadValue) ? payloadValue : null;
  const evidence = payload?.evidence ?? row.evidence ?? null;
  const detail = typeof evidence?.detail === "string" ? evidence.detail : null;
  const tokens = parseReceiptEvidence(detail);
  return {
    atMs: typeof row.atMs === "number" ? row.atMs : null,
    source: textOrNull(row.source),
    payloadFormat,
    payload,
    evidence,
    actionId: textOrNull(payload?.actionId) ?? textOrNull(row.actionId),
    reasonCode: textOrNull(payload?.reasonCode) ?? textOrNull(row.reasonCode),
    state: textOrNull(payload?.state),
    detail,
    gameTime:
      textOrNull(payload?.gameTime) ??
      textOrNull(payload?.game_time) ??
      textOrNull(tokens.game_time) ??
      textOrNull(row.tGameMs),
    location: textOrNull(payload?.location) ?? textOrNull(tokens.location),
    tile: textOrNull(payload?.tile) ?? textOrNull(tokens.tile) ?? textOrNull(tokens.named_tile),
    itemId:
      textOrNull(payload?.itemId) ??
      textOrNull(payload?.item_id) ??
      textOrNull(tokens.item) ??
      textOrNull(tokens.expected_item),
    slot: textOrNull(payload?.slot) ?? textOrNull(tokens.slot),
    slotItem: textOrNull(payload?.slotItem) ?? textOrNull(payload?.slot_item) ?? textOrNull(tokens.slot_item),
    executionId: textOrNull(payload?.executionId) ?? textOrNull(row.executionId),
    requestId: textOrNull(payload?.requestId) ?? textOrNull(row.requestId),
    programId: textOrNull(payload?.programId),
    nodeId: textOrNull(payload?.nodeId),
    nodeAttempt: textOrNull(payload?.nodeAttempt),
    key: textOrNull(payload?.key),
  };
}

function receiptEvidence(receipt) {
  const evidence = {
    detail: boundText(receipt.detail),
    source: receipt.source === null ? "execution_receipt" : `execution_receipt:${receipt.source}`,
    payloadFormat: receipt.payloadFormat,
  };
  for (const key of ["slotItem", "executionId", "requestId", "programId", "nodeId", "key"]) {
    if (receipt[key] !== null) evidence[key] = receipt[key];
  }
  return evidence;
}

function candidateFromReceipt(receipt, runId) {
  let kind;
  if (receipt.reasonCode === "mine_ladder_descends") kind = "mine_ladder_direction";
  else if (receipt.actionId === "break_rock" && receipt.reasonCode === "rock_source_damaged") kind = "multi_swing_rock";
  else if (receipt.state === "rejected" || receipt.state === "failed") kind = "receipt_failure";
  else return null;
  return replayCandidate({
    runId,
    kind,
    actionId: receipt.actionId,
    reasonCode: receipt.reasonCode,
    state: receipt.state,
    gameTime: receipt.gameTime,
    location: receipt.location,
    tile: receipt.tile,
    itemId: receipt.itemId,
    slot: receipt.slot,
    evidence: receiptEvidence(receipt),
    identity: {
      atMs: receipt.atMs,
      executionId: receipt.executionId,
      requestId: receipt.requestId,
      programId: receipt.programId,
      nodeId: receipt.nodeId,
      nodeAttempt: receipt.nodeAttempt,
      key: receipt.key,
    },
  });
}

function toolResultText(row) {
  const message = row?.message;
  if (!message || message.role !== "toolResult" || !Array.isArray(message.content)) return null;
  const parts = [];
  for (const part of message.content) {
    if (part?.type === "text" && typeof part.text === "string") parts.push(part.text);
  }
  return parts.length === 0 ? null : parts.join("\n");
}

function sessionRowCandidates(row, runId) {
  const message = row?.message;
  if (!message || message.role !== "toolResult") return [];
  const text = toolResultText(row);
  if (text === null) return [];
  const candidates = [];
  const trimmed = text.trimStart();
  const observation = /^(observation_selection_[a-z0-9_]+(?::[^\s。;]+)?)/u.exec(trimmed);
  if (observation !== null) {
    const reasonCode = observation[1];
    candidates.push(
      replayCandidate({
        runId,
        kind: "observation_refusal",
        actionId: textOrNull(message.toolName) ?? "stardew_observe",
        reasonCode,
        state: "refused",
        evidence: {
          detail: boundText(trimmed, 320),
          source: "session:stardew_observe",
        },
        identity: { toolCallId: textOrNull(message.toolCallId) },
      }),
    );
  }
  if (message.toolName === "stardew_plan_work") {
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const refusal = parsed?.refusal && typeof parsed.refusal === "object" ? parsed.refusal : null;
    const reasonCode = textOrNull(parsed?.reasonCode) ?? textOrNull(refusal?.code);
    if (reasonCode !== null && reasonCode.startsWith("plan_script_")) {
      const rejected = Array.isArray(parsed?.rejected) ? parsed.rejected : [];
      const tile =
        textOrNull(rejected[0]?.tile) ?? coordinateInText(refusal?.subject ?? "") ?? coordinateInText(reasonCode);
      const detailParts = [];
      if (refusal?.code) detailParts.push(`code=${refusal.code}`);
      if (refusal?.subject) detailParts.push(`subject=${refusal.subject}`);
      if (refusal?.remedy?.token) detailParts.push(`remedy=${refusal.remedy.token}`);
      if (detailParts.length === 0 && typeof parsed?.hint === "string")
        detailParts.push(`hint=${boundText(parsed.hint, 240)}`);
      candidates.push(
        replayCandidate({
          runId,
          kind: "plan_refusal",
          actionId: textOrNull(parsed?.actionId),
          reasonCode,
          state: "refused",
          tile,
          evidence: {
            detail: boundText(detailParts.join(";") || "plan_script_refusal"),
            source: "session:stardew_plan_work",
          },
          identity: { toolCallId: textOrNull(message.toolCallId) },
        }),
      );
    }
  }
  return candidates;
}

function dialogueGateCandidate(row, runId) {
  if (!row || typeof row !== "object" || row.type !== "dialogue_gate") return null;
  const payload = row.payload ?? {};
  if (payload.judged?.pass !== false) return null;
  const gateId = textOrNull(payload.gateId) ?? "unrecognized";
  const reasonCode =
    textOrNull(payload.judged?.reason) ?? textOrNull(payload.reply?.reasonCode) ?? "dialogue_gate_failed";
  return replayCandidate({
    runId,
    kind: "dialogue_gate_failure",
    actionId: gateId,
    reasonCode,
    state: "failed",
    evidence: {
      detail: `gateId=${gateId};recorded_pass=false;reason=${reasonCode}`,
      source: "dialogue_gate",
    },
    identity: { atMs: typeof row.atMs === "number" ? row.atMs : null },
  });
}

/**
 * Normalized candidates for failed `dialogue_gate` rows. Shared by the rejudge tool and the timeline harvest.
 */
export function replayCandidatesFromDialogueGateRows(rows, { runId = "" } = {}) {
  const byId = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const candidate = dialogueGateCandidate(row, runId);
    if (candidate !== null && !byId.has(candidate.id)) byId.set(candidate.id, candidate);
  }
  return [...byId.values()].sort(
    (left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id),
  );
}

function eventHoldCandidate({ runId, relativePath, holds, unpublished }) {
  const reasonCode =
    holds > 0 && unpublished > 0
      ? "event_body_hold_and_content_unpublished"
      : unpublished > 0
        ? "content_unpublished"
        : "event_body_hold";
  return replayCandidate({
    runId,
    kind: "event_body_hold",
    actionId: "event",
    reasonCode,
    state: "held",
    evidence: {
      detail: `holds=${holds};unpublished=${unpublished}`,
      source: `session:${relativePath}`,
    },
  });
}

function scanTimeline(runRoot, runId, state) {
  const timelinePath = join(runRoot, "trace", "timeline.jsonl");
  if (!existsSync(timelinePath)) {
    state.errors.push("timeline_absent");
    return;
  }
  let raw;
  try {
    raw = readFileSync(timelinePath, "utf8");
  } catch {
    state.errors.push("timeline_unreadable");
    return;
  }
  for (const line of raw.split(/\r?\n/u)) {
    if (line.trim().length === 0) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      state.unreadableLines += 1;
      continue;
    }
    if (row?.type === "execution_receipt") {
      const receipt = normalizeTimelineReceipt(row);
      if (receipt === null) continue;
      state.receipts += 1;
      state.payloadFormats[receipt.payloadFormat] += 1;
      const candidate = candidateFromReceipt(receipt, runId);
      if (candidate !== null) state.candidates.push(candidate);
    } else if (row?.type === "dialogue_gate") {
      const candidate = dialogueGateCandidate(row, runId);
      if (candidate !== null) state.candidates.push(candidate);
    }
  }
}

function collectSessionFiles(runRoot, report, errors) {
  const files = new Set();
  const add = (rawPath) => {
    if (typeof rawPath !== "string" || rawPath.length === 0) return;
    const absolute = resolve(rawPath);
    if (!inside(runRoot, absolute)) {
      errors.push(`session_path_outside_run_root:${basename(absolute)}`);
      return;
    }
    if (!existsSync(absolute)) {
      errors.push(`session_path_missing:${basename(absolute)}`);
      return;
    }
    files.add(absolute);
  };
  const direct = join(runRoot, "sessions");
  if (existsSync(direct)) {
    let entries = [];
    try {
      entries = readdirSync(direct, { withFileTypes: true });
    } catch {
      errors.push("sessions_directory_unreadable");
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) add(join(direct, entry.name));
    }
  }
  const recorded = report?.memoryLedger?.sessionPaths;
  if (Array.isArray(recorded)) for (const recordedPath of recorded) add(recordedPath);

  let visited = 0;
  const walk = (directory, depth) => {
    if (depth > MAX_WALK_DEPTH) return;
    if (visited >= MAX_WALK_DIRS) {
      if (!errors.includes("session_walk_bounded")) errors.push("session_walk_bounded");
      return;
    }
    visited += 1;
    let entries = [];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_WALK_DIRS.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.name === "sessions") {
        let sessionEntries = [];
        try {
          sessionEntries = readdirSync(path, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sessionEntry of sessionEntries) {
          if (sessionEntry.isFile() && sessionEntry.name.endsWith(".jsonl")) add(join(path, sessionEntry.name));
        }
      }
      walk(path, depth + 1);
    }
  };
  walk(runRoot, 0);
  return [...files].sort();
}

function scanSessionFile(sessionPath, runRoot, runId, state) {
  if (state.sessionFiles >= MAX_SESSION_FILES) {
    if (!state.errors.includes("session_files_bounded")) state.errors.push("session_files_bounded");
    return;
  }
  state.sessionFiles += 1;
  const relativePath = relative(runRoot, sessionPath).split(sep).join("/");
  let size;
  try {
    size = statSync(sessionPath).size;
  } catch {
    state.errors.push(`session_file_unreadable:${relativePath}`);
    return;
  }
  if (size > MAX_SESSION_BYTES_PER_FILE) {
    state.errors.push(`session_file_bounded:${relativePath}`);
    return;
  }
  let raw;
  try {
    raw = readFileSync(sessionPath, "utf8");
  } catch {
    state.errors.push(`session_file_unreadable:${relativePath}`);
    return;
  }
  const holds = countMatches(raw, EVENT_HOLD);
  const unpublished = countMatches(raw, EVENT_UNPUBLISHED);
  if (holds > 0 || unpublished > 0)
    state.candidates.push(eventHoldCandidate({ runId, relativePath, holds, unpublished }));

  let lines = raw.split(/\r?\n/u);
  if (lines.length > MAX_SESSION_LINES_PER_FILE) {
    lines = lines.slice(0, MAX_SESSION_LINES_PER_FILE);
    state.errors.push(`session_lines_bounded:${relativePath}`);
  }
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      state.unreadableLines += 1;
      continue;
    }
    for (const candidate of sessionRowCandidates(row, runId)) state.candidates.push(candidate);
  }
}

function readPairedReport(runRoot, errors) {
  const reportPath = join(runRoot, "trace", "paired-report.json");
  if (!existsSync(reportPath)) return null;
  try {
    return JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {
    errors.push("paired_report_invalid_json");
    return null;
  }
}

/**
 * Harvest every normalized replay candidate from one live run root.
 * Bounded scan of `trace/timeline.jsonl`, `trace/paired-report.json` and session JSONL files; unreadable partial lines are
 * skipped and counted instead of aborting the scan.
 */
export function harvestReplayCandidatesFromRun(runRoot) {
  const root = resolve(runRoot);
  const runId = basename(root);
  const state = {
    receipts: 0,
    payloadFormats: { worldFactPayload: 0, payload: 0, unknown: 0 },
    candidates: [],
    unreadableLines: 0,
    sessionFiles: 0,
    errors: [],
  };
  const report = readPairedReport(root, state.errors);
  scanTimeline(root, runId, state);
  for (const sessionPath of collectSessionFiles(root, report, state.errors))
    scanSessionFile(sessionPath, root, runId, state);

  const byId = new Map();
  for (const candidate of state.candidates) {
    if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
  }
  const candidates = [...byId.values()].sort(
    (left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id),
  );
  const failureCodes = new Map();
  const missingContextPatterns = new Map();
  for (const candidate of candidates) {
    if (candidate.reasonCode !== null)
      failureCodes.set(candidate.reasonCode, (failureCodes.get(candidate.reasonCode) ?? 0) + 1);
    const pattern = candidate.missingContext.length === 0 ? "none" : candidate.missingContext.join("+");
    missingContextPatterns.set(pattern, (missingContextPatterns.get(pattern) ?? 0) + 1);
  }
  return {
    runId,
    receipts: state.receipts,
    payloadFormats: state.payloadFormats,
    candidates,
    candidateCount: candidates.length,
    failureCodes: stableCounts(failureCodes),
    missingContextPatterns: stableCounts(missingContextPatterns),
    unreadableLines: state.unreadableLines,
    sessionFiles: state.sessionFiles,
    report:
      report === null
        ? null
        : {
            state: textOrNull(report.state),
            reasonCode: textOrNull(report.reasonCode),
          },
    errors: state.errors,
  };
}

export function formatCandidateSummary(candidate) {
  return `${candidate.kind} · ${candidate.actionId ?? "-"} · ${candidate.reasonCode ?? "-"} · ${candidate.replayRoute} · run=${candidate.runId}`;
}

export function defaultLocalRunRoots({
  base = join(process.env.LOCALAPPDATA ?? process.env.APPDATA ?? "", "GameBuddy"),
  limit = 1,
} = {}) {
  if (!existsSync(base)) return [];
  const candidates = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("multiplayer-loop-")) continue;
    const path = join(base, entry.name);
    let mtimeMs;
    try {
      mtimeMs = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    candidates.push({ path, name: entry.name, mtimeMs });
  }
  candidates.sort((left, right) => right.mtimeMs - left.mtimeMs || right.name.localeCompare(left.name));
  return candidates.slice(0, Math.max(0, limit)).map((entry) => entry.path);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const explicit = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const roots = explicit.length > 0 ? explicit : defaultLocalRunRoots();
  if (roots.length === 0) {
    console.log(JSON.stringify({ examinedRuns: 0, reason: "no_live_run_found" }));
    process.exitCode = 2;
  } else {
    const runs = roots.map((root) => harvestReplayCandidatesFromRun(root));
    console.log(JSON.stringify({ examinedRuns: runs.length, runs }, null, 2));
  }
}
