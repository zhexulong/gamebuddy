import { readFileSync } from "node:fs";
import { executionsFromJournalEvents } from "./stardew-body-program-journal.mjs";

export function safeParseJson(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Queries Body Program journal rows and node snapshots from the open bridge client + Pi session transcript(s). */
export async function collectPairedProgramOutcomes(client, sessionJsonlPaths) {
  if (client === null || client === undefined) return [];
  if (typeof client.programStatus !== "function" || typeof client.programEvents !== "function") return [];
  const programIds = new Set();
  const pathList = Array.isArray(sessionJsonlPaths) ? sessionJsonlPaths : [sessionJsonlPaths];
  for (const sessionJsonlPath of pathList) {
    if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0) continue;
    try {
      const raw = readFileSync(sessionJsonlPath, "utf8");
      for (const match of raw.matchAll(/"programId"\s*:\s*"([^"]+)"/gu)) {
        if (match[1]) programIds.add(match[1]);
      }
    } catch {
      // Session file unreadable; rely on other transcripts or bridge unaddressed query below.
    }
  }
  try {
    const recent = await client.programStatus({});
    const snapshotId = recent?.snapshot?.programId;
    if (typeof snapshotId === "string" && snapshotId.length > 0) programIds.add(snapshotId);
    for (const row of Array.isArray(recent?.programs) ? recent.programs : []) {
      if (typeof row?.programId === "string" && row.programId.length > 0) programIds.add(row.programId);
    }
  } catch {
    // Ignore unaddressed query error and read known IDs.
  }
  const outcomes = [];
  for (const programId of programIds) {
    try {
      const status = await client.programStatus({ programId });
      if (status?.code !== "found" || status.snapshot === null) continue;
      const events = [];
      let cursor = 0;
      for (let page = 0; page < 128; page += 1) {
        const result = await client.programEvents({ programId, cursor, pageSize: 32 });
        if (result?.code !== "found") break;
        const batch = Array.isArray(result.events) ? result.events : [];
        events.push(...batch);
        if (batch.length === 0 || result.nextCursor <= cursor) break;
        cursor = result.nextCursor;
      }
      const executions = executionsFromJournalEvents(events);
      outcomes.push({
        programId,
        observed: true,
        dispatched: executions.length,
        executions,
        nodes: status.snapshot.nodes ?? [],
      });
    } catch {
      // Skip unreadable program outcome without failing teardown.
    }
  }
  return outcomes;
}

function withTileDetailPrefix(rawDetail, x, y) {
  const tileDetail = Number.isInteger(x) && Number.isInteger(y) ? `tile=${x},${y}` : null;
  if (rawDetail !== null && tileDetail !== null && !/(?:tile|target)=/u.test(rawDetail)) {
    return `${tileDetail};${rawDetail}`;
  }
  return rawDetail ?? tileDetail;
}

/** Projects settled Body Program node snapshots from bridge programStatus into scenario receipt rows. */
export function nodeReceiptsFromProgramOutcomes(programOutcomes = []) {
  const rows = [];
  for (const outcome of Array.isArray(programOutcomes) ? programOutcomes : []) {
    const programId = typeof outcome?.programId === "string" ? outcome.programId : null;
    if (programId === null) continue;
    for (const node of Array.isArray(outcome?.nodes) ? outcome.nodes : []) {
      const actionId = typeof node?.actionId === "string" ? node.actionId : null;
      const state = typeof node?.state === "string" ? node.state : null;
      if (actionId === null || state === null) continue;
      const nodeId = typeof node?.nodeId === "string" ? node.nodeId : null;
      const nodeAttempt = Number.isInteger(node?.nodeAttempt) ? node.nodeAttempt : 1;
      const rawEvidence = typeof node?.evidence === "string" && node.evidence.length > 0 ? node.evidence : null;
      const postMatch =
        typeof node?.postconditionVerification === "string"
          ? /\brequest=([A-Za-z0-9_-]+)/u.exec(node.postconditionVerification)
          : null;
      const requestId = postMatch?.[1] ?? null;
      if (actionId === "for_each" && rawEvidence !== null) {
        const parsed = safeParseJson(rawEvidence);
        if (Array.isArray(parsed?.rows)) {
          for (let rowIndex = 0; rowIndex < parsed.rows.length; rowIndex += 1) {
            const entry = parsed.rows[rowIndex];
            const rowAction = typeof entry?.action === "string" ? entry.action : null;
            const rawRowState = typeof entry?.state === "string" ? entry.state : null;
            if (rowAction === null || rawRowState === null) continue;
            const rowState = rawRowState === "refused" ? "rejected" : rawRowState;
            const rowRawDetail = typeof entry?.detail === "string" && entry.detail.length > 0 ? entry.detail : null;
            const detail = withTileDetailPrefix(rowRawDetail, entry?.x, entry?.y);
            rows.push(
              Object.freeze({
                programId,
                nodeId,
                nodeAttempt,
                key: `${programId}:${nodeId ?? ""}:${String(nodeAttempt)}:row:${String(rowIndex)}`,
                actionId: rowAction,
                state: rowState,
                reasonCode: typeof entry?.reasonCode === "string" ? entry.reasonCode : null,
                evidence: detail === null ? null : Object.freeze({ detail }),
                evicted: [],
              }),
            );
          }
          continue;
        }
      }
      const detail = withTileDetailPrefix(rawEvidence, node?.x, node?.y);
      const evicted = Array.isArray(node?.evicted) ? node.evicted : [];
      rows.push(
        Object.freeze({
          programId,
          nodeId,
          nodeAttempt,
          key: `${programId}:${nodeId ?? ""}:${String(nodeAttempt)}`,
          actionId,
          state,
          ...(requestId ? { requestId } : {}),
          reasonCode: node?.receiptReasonCode ?? node?.rejectionCode ?? node?.failureCode ?? null,
          evidence:
            detail === null
              ? null
              : Object.freeze({
                  detail,
                  ...(typeof node?.chore === "string" ? { chore: node.chore } : {}),
                }),
          evicted,
        }),
      );
    }
  }
  return Object.freeze(rows);
}
