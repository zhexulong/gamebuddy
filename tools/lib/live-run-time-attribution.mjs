/**
 * THE TIME BILL A RUN OWES ITS READER.
 *
 * <p>
 * A paired run's report says whether the day was achieved and which dialogue gates passed. It says nothing about where the
 * wall clock went, so a run that spent five minutes in a tool loop and a run that spent five minutes walking look alike -
 * and `multiplayer-loop-cf5a22e4`, which spent ~400 s in refusals and 151.9 s of game-thread time on `observe_request`,
 * read as "day 1: 25/60" and nothing else.
 *
 * <p>
 * FOUR READINGS, each from the artifact that owns it: the day's own stall wakes from the timeline, the gaps between the
 * world's receipts from the timeline, the Host-side refusals from the run's sessions, and the game thread's bill from the
 * Mod's trace. None is derived from another, so a run that is slow in one place cannot hide by being fast in another.
 */

import { percentile } from "../../gates/data/check-live-run-game-thread-cost.mjs";

/** The wall clock between two receipts, in milliseconds, from the timeline's own ordering. */
export function interReceiptGaps(receiptTimesMs) {
  const gaps = [];
  for (let index = 1; index < receiptTimesMs.length; index++)
    gaps.push(receiptTimesMs[index] - receiptTimesMs[index - 1]);
  return gaps;
}

/** Every `day_stall_wake` the run published, and what the day had been idle for when it did. */
export function stallWakes(events) {
  const wakes = events.filter((event) => event?.type === "day_stall_wake");
  const idleMs = wakes.map((event) => (typeof event?.payload?.idleMs === "number" ? event.payload.idleMs : 0));
  return Object.freeze({
    count: wakes.length,
    idleMsTotal: idleMs.reduce((sum, value) => sum + value, 0),
    idleMsMax: idleMs.length === 0 ? 0 : Math.max(...idleMs),
  });
}

const MIN_VISIBLE_IDLE_MS = 1_000;
const LONG_VISIBLE_STALL_MS = 15_000;
const PLAYER_BURST_GAP_MS = 2_500;

function summarizeMs(values) {
  if (values.length === 0) return null;
  const max = Math.max(...values);
  return Object.freeze({
    p50: Math.round(percentile(values, 0.5)),
    p90: Math.round(percentile(values, 0.9)),
    max: Math.round(max),
  });
}

function isBusySnapshot(event) {
  const payload = event?.payload;
  if (!payload || typeof payload !== "object") return false;
  if (payload.activeExecution != null) return true;
  return typeof payload.actorDispositionKind === "string" && payload.actorDispositionKind !== "idle";
}

function snapshotActionLabel(event) {
  const active = event?.payload?.activeExecution;
  if (active && typeof active === "object" && typeof active.action === "string") return `act:${active.action}`;
  const disp = event?.payload?.actorDispositionKind;
  return typeof disp === "string" && disp.length > 0 ? `act:${disp}` : "act:busy";
}

/**
 * Player-visible idle pauses (`>= 1s`) between consecutive visible activities (speech bubbles, receipts, or active body
 * motion/disposition on snapshots) during active play days, excluding overnight sleep transitions and post-run reflection.
 */
export function playerVisibleIdleGaps(events) {
  const timed = events
    .filter((event) => typeof event?.atMs === "number" && Number.isFinite(event.atMs))
    .slice()
    .sort((left, right) => left.atMs - right.atMs);
  if (!timed.some((event) => event.type === "snapshot")) {
    return Object.freeze({
      status: "not_measured",
      reason: "no_snapshots_in_timeline",
      count: 0,
      stallsOver15sCount: 0,
      totalMs: 0,
      p50Ms: null,
      p90Ms: null,
      maxMs: null,
      worst: null,
    });
  }

  let endCutoffMs = null;
  for (const event of timed) {
    if (event.type === "day_report" && (endCutoffMs === null || event.atMs > endCutoffMs)) endCutoffMs = event.atMs;
  }

  let paused = false;
  let idleStartMs = null;
  let seenIdleSnapshot = false;
  let lastLabel = "start";
  const spans = [];

  for (const event of timed) {
    const ms = event.atMs;
    if (endCutoffMs !== null && ms > endCutoffMs) break;
    const type = event.type;
    const payload = event.payload ?? {};

    if (paused) {
      const resumesPlay =
        (type === "world_fact" && payload.kind === "multiplayer_chat") ||
        (type === "execution_receipt" && payload.actionId !== "sleep") ||
        type === "presentation_piece";
      if (resumesPlay) {
        paused = false;
        idleStartMs = ms;
        seenIdleSnapshot = false;
        lastLabel =
          type === "presentation_piece"
            ? "say"
            : type === "world_fact"
              ? "player_chat"
              : `act:${String(payload.actionId ?? "action")}`;
      }
      continue;
    }

    if (type === "execution_receipt" && payload.actionId === "sleep" && payload.state === "succeeded") {
      paused = true;
      idleStartMs = null;
      seenIdleSnapshot = false;
      continue;
    }

    if (type === "snapshot") {
      if (isBusySnapshot(event)) {
        const curLabel = snapshotActionLabel(event);
        if (idleStartMs !== null && seenIdleSnapshot && ms - idleStartMs >= MIN_VISIBLE_IDLE_MS) {
          spans.push({
            durationMs: Math.round(ms - idleStartMs),
            fromMs: idleStartMs,
            toMs: ms,
            after: lastLabel,
            before: curLabel,
          });
        }
        idleStartMs = null;
        seenIdleSnapshot = false;
        lastLabel = curLabel;
      } else {
        if (idleStartMs === null) idleStartMs = ms;
        seenIdleSnapshot = true;
      }
    } else if (type === "execution_receipt" || type === "presentation_piece") {
      const curLabel = type === "presentation_piece" ? "say" : `act:${String(payload.actionId ?? "action")}`;
      if (idleStartMs !== null && seenIdleSnapshot && ms - idleStartMs >= MIN_VISIBLE_IDLE_MS) {
        spans.push({
          durationMs: Math.round(ms - idleStartMs),
          fromMs: idleStartMs,
          toMs: ms,
          after: lastLabel,
          before: curLabel,
        });
      }
      idleStartMs = ms;
      seenIdleSnapshot = false;
      lastLabel = curLabel;
    }
  }

  const values = spans.map((span) => span.durationMs);
  const stats = summarizeMs(values);
  const worst =
    spans.length === 0
      ? null
      : Object.freeze(spans.reduce((best, cur) => (cur.durationMs > best.durationMs ? cur : best), spans[0]));
  return Object.freeze({
    status: "measured",
    reason: null,
    count: spans.length,
    stallsOver15sCount: values.filter((ms) => ms >= LONG_VISIBLE_STALL_MS).length,
    totalMs: values.reduce((sum, ms) => sum + ms, 0),
    p50Ms: stats?.p50 ?? null,
    p90Ms: stats?.p90 ?? null,
    maxMs: stats?.max ?? null,
    worst,
  });
}

/**
 * Delay from the end of each player chat burst (`world_fact` `multiplayer_chat`) until the companion's first speech bubble
 * (`speechReplyMs`) and until her earliest player-visible reaction — either a bubble or starting an action (`firstVisibleResponseMs`).
 */
export function playerLineResponses(events) {
  const timed = events
    .filter((event) => typeof event?.atMs === "number" && Number.isFinite(event.atMs))
    .slice()
    .sort((left, right) => left.atMs - right.atMs);
  const chats = timed.filter((event) => event.type === "world_fact" && event.payload?.kind === "multiplayer_chat");
  if (chats.length === 0) {
    return Object.freeze({
      status: "not_measured",
      reason: "no_player_chat_lines_in_timeline",
      turns: 0,
      speechAnswered: 0,
      speechReplyMs: null,
      visibleAnswered: 0,
      firstVisibleResponseMs: null,
    });
  }

  const bursts = [];
  for (const chat of chats) {
    const prev = bursts.at(-1);
    if (prev && chat.atMs - prev.endAtMs <= PLAYER_BURST_GAP_MS) {
      prev.endAtMs = chat.atMs;
    } else {
      bursts.push({ startAtMs: chat.atMs, endAtMs: chat.atMs });
    }
  }

  const speechReply = [];
  const firstVisible = [];
  for (let index = 0; index < bursts.length; index++) {
    const endAtMs = bursts[index].endAtMs;
    const nextBurstStart = index + 1 < bursts.length ? bursts[index + 1].startAtMs : Number.POSITIVE_INFINITY;
    const firstBubble = timed.find(
      (event) => event.type === "presentation_piece" && event.atMs > endAtMs && event.atMs < nextBurstStart,
    );
    const firstAction = timed.find(
      (event) =>
        event.atMs > endAtMs &&
        event.atMs < nextBurstStart &&
        (event.type === "execution_receipt" || (event.type === "snapshot" && isBusySnapshot(event))),
    );
    if (firstBubble) speechReply.push(Math.round(firstBubble.atMs - endAtMs));
    const earliest = Math.min(
      firstBubble ? firstBubble.atMs : Number.POSITIVE_INFINITY,
      firstAction ? firstAction.atMs : Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(earliest)) firstVisible.push(Math.round(earliest - endAtMs));
  }

  return Object.freeze({
    status: "measured",
    reason: null,
    turns: bursts.length,
    speechAnswered: speechReply.length,
    speechReplyMs: summarizeMs(speechReply),
    visibleAnswered: firstVisible.length,
    firstVisibleResponseMs: summarizeMs(firstVisible),
  });
}

/**
 * The summary, assembled from readings the caller already has so each one keeps its owner.
 *
 * <p>
 * `refusals` is the refusal-audit reading (its `examined` and `loops`), `mainThread` the game-thread audit's families.
 * A caller that measured nothing passes `null` for that part and the line says so rather than printing a zero.
 */
export function timeAttribution({ events = [], receiptTimesMs = [], refusals = null, mainThread = null }) {
  const gaps = interReceiptGaps(receiptTimesMs);
  const wakes = stallWakes(events);
  const playerVisibleIdle = playerVisibleIdleGaps(events);
  const playerLineResponse = playerLineResponses(events);
  return Object.freeze({
    stallWakes: wakes,
    interReceiptGapMs: Object.freeze({
      count: gaps.length,
      p50: percentile(gaps, 0.5),
      p90: percentile(gaps, 0.9),
      max: gaps.length === 0 ? 0 : Math.max(...gaps),
    }),
    playerVisibleIdle,
    playerLineResponse,
    refusals:
      refusals === null
        ? null
        : Object.freeze({
            examined: refusals.examined ?? 0,
            loops: (refusals.loops ?? []).length,
            codes: refusals.reason ?? null,
          }),
    mainThread:
      mainThread === null
        ? null
        : Object.freeze(
            mainThread.families.slice(0, 3).map((family) =>
              Object.freeze({
                family: family.family,
                count: family.count,
                totalMs: Math.round(family.totalMs),
                p90Ms: Number(family.p90Ms.toFixed(1)),
                maxMs: Number(family.maxMs.toFixed(1)),
              }),
            ),
          ),
  });
}

/** The readings a reader opens first, each saying which artifact it came from. */
export function formatTimeAttribution(reading) {
  const lines = [];
  const wakes = reading.stallWakes;
  lines.push(
    `stall wakes ${String(wakes.count)} · idleMs total ${String(Math.round(wakes.idleMsTotal))} · max ${String(Math.round(wakes.idleMsMax))}` +
      " (timeline day_stall_wake)",
  );
  const gaps = reading.interReceiptGapMs;
  lines.push(
    gaps.count === 0
      ? "receipt gaps: not_measured (no two receipts in this run)"
      : `receipt gaps ${String(gaps.count)} · p50 ${String(Math.round(gaps.p50))} ms · p90 ${String(Math.round(gaps.p90))} ms · max ${String(Math.round(gaps.max))} ms (timeline execution_receipt)`,
  );
  const idle = reading.playerVisibleIdle;
  lines.push(
    !idle || idle.status !== "measured"
      ? `visible idle: not_measured (${idle?.reason ?? "no_snapshots_in_timeline"})`
      : idle.count === 0
        ? "visible idle 0 spans (>=1s) · >=15s 0 · total 0 ms (timeline snapshot+receipt+presentation_piece)"
        : `visible idle ${String(idle.count)} · >=15s ${String(idle.stallsOver15sCount)} · p50 ${String(idle.p50Ms)} ms · p90 ${String(idle.p90Ms)} ms · max ${String(idle.maxMs)} ms (${idle.worst ? `${idle.worst.after}->${idle.worst.before}` : ""}) (timeline snapshot+receipt+presentation_piece)`,
  );
  const reply = reading.playerLineResponse;
  lines.push(
    !reply || reply.status !== "measured"
      ? `player reply: not_measured (${reply?.reason ?? "no_player_chat_lines_in_timeline"})`
      : `player reply bursts ${String(reply.turns)} · speech ${String(reply.speechAnswered)}/${String(reply.turns)} ` +
          (reply.speechReplyMs
            ? `p50 ${String(reply.speechReplyMs.p50)} ms p90 ${String(reply.speechReplyMs.p90)} ms max ${String(reply.speechReplyMs.max)} ms`
            : "none") +
          ` · first-visible ${String(reply.visibleAnswered)}/${String(reply.turns)} ` +
          (reply.firstVisibleResponseMs
            ? `p50 ${String(reply.firstVisibleResponseMs.p50)} ms p90 ${String(reply.firstVisibleResponseMs.p90)} ms max ${String(reply.firstVisibleResponseMs.max)} ms`
            : "none") +
          " (timeline world_fact+presentation_piece+snapshot)",
  );
  lines.push(
    reading.refusals === null
      ? "refusals: not_measured (no session file read)"
      : `refusals ${String(reading.refusals.examined)} · loops ${String(reading.refusals.loops)}` +
          (reading.refusals.codes === null || reading.refusals.codes === "" ? "" : ` · ${reading.refusals.codes}`) +
          " (sessions/*.jsonl)",
  );
  lines.push(
    reading.mainThread === null || reading.mainThread.length === 0
      ? "game thread: not_measured (no Mod trace read)"
      : `game thread worst ${reading.mainThread
          .map(
            (family) =>
              `${family.family} x${String(family.count)} ${String(family.totalMs)} ms max ${String(family.maxMs)} ms`,
          )
          .join(" · ")} (Mod trace)`,
  );
  return lines;
}
