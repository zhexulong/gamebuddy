/**
 * WHAT THE MEMORY PIPELINE ACTUALLY DID TO ONE DELIVERED TURN, attributively.
 *
 * <p>
 * WHY THIS IS ITS OWN MODULE. A live run's report used to publish `memory.recall` spans as a flat list, and a flat list
 * cannot answer the only question worth asking of it: for THIS turn, did a recall reach the model, or was one attached
 * and then stripped, or was nothing recorded at all? The answer needs three sources joined - Pi's own session transcript,
 * the producer's `run-trace.json` spans, and the auto-search decision rows in `context.db` - and the join is a judgement
 * over values handed to it, not a step of the runner's orchestration. Measured 2026-12-05 on `multiplayer-loop-b0df17fa`:
 * its trace holds ZERO `memory.recall` spans and says nothing about why, which is exactly the case a flat list could not
 * report.
 * </p>
 *
 * <p>
 * THE THREE STATES, stated once:
 * </p>
 *
 * <ul>
 *   <li>{@code injected} - a span (or a {@code hint} decision row) attached a block AND the delivered prompt carries it;</li>
 *   <li>{@code injected_then_stripped} - a block was attached and the delivered prompt no longer carries it;</li>
 *   <li>{@code no_recall_span} - nothing was recorded for this message. A STATED LIMIT, never a zero: it does not claim the
 *       branch ran and found nothing, and {@code tracesExamined} beside it says whether a trace existed at all;</li>
 *   <li>{@code not_measured} - the turn could not be bound (no transcript, no message id) or no trace was ever written.</li>
 * </ul>
 *
 * <p>
 * EVERY READER HERE IS SCOPED AND EVERY ABSENCE IS NAMED. A store holds every session the runtime root ever used, so the
 * decision read takes this run's Pi session ids and answers {@code session_id_unknown} without them; a project-scope read
 * goes through the memory ledger's own resolver rather than re-deriving the vendor's path format. Nothing in this file
 * writes.
 * </p>
 */
import { readFileSync } from "node:fs";
import { DatabaseSync as AttributionSqliteDatabase } from "node:sqlite";

import { resolveLedgerScope } from "../../lib/memory-cache-ledger.mjs";
import { tileKey } from "../../lib/paired-companion-placement.mjs";

/**
 * ONE PI SESSION TRANSCRIPT'S MESSAGE RECORDS, in file order - the half that makes a recall attributable to a turn.
 *
 * Pi appends `{ type: "message", id, parentId, timestamp, message }` per entry (`session-manager.js:appendMessage`), and the
 * `<memory-recall>` observer is handed that same `id` as `messageId`, so the transcript is what joins the two: a turn's
 * prompt record names the message the producer attached the recall to. An entry without a string `id`, a line that does not
 * parse, and a file that cannot be read are each answered with a named absence instead of a guess.
 */
export function readSessionMessageRecords(sessionJsonlPath) {
  if (typeof sessionJsonlPath !== "string" || sessionJsonlPath.length === 0)
    return Object.freeze({ ok: false, reason: "session_path_absent", records: Object.freeze([]) });
  let raw;
  try {
    raw = readFileSync(sessionJsonlPath, "utf8");
  } catch {
    return Object.freeze({ ok: false, reason: "session_record_unreadable", records: Object.freeze([]) });
  }
  const records = [];
  let at = 0;
  for (const line of raw.split(/\r?\n/u)) {
    if (line.length === 0) continue;
    const lineIndex = at;
    at += 1;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type !== "message") continue;
    const message = record.message ?? {};
    if (typeof message.role !== "string") continue;
    const parts = Array.isArray(message.content) ? message.content : Array.isArray(message.parts) ? message.parts : [];
    records.push(
      Object.freeze({
        id: typeof record.id === "string" && record.id.length > 0 ? record.id : null,
        role: message.role,
        text: parts.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n"),
        timestamp: typeof record.timestamp === "string" ? record.timestamp : null,
        // THE LINE THIS RECORD CAME FROM, in the same non-empty-line domain a caller's stale index counts in, so an index
        // means what it says instead of comparing two different arrays.
        at: lineIndex,
      }),
    );
  }
  return Object.freeze({ ok: true, reason: null, records: Object.freeze(records) });
}

/**
 * THE AUTO-SEARCH PRODUCER'S OWN DECISION PER USER MESSAGE, read from the store it wrote and SCOPED TO THIS RUN'S
 * SESSIONS.
 *
 * `appendAutoSearchHintDecision` records one row per user message in `session_meta.auto_search_hint_decisions`: `hint` with
 * the payload it attached, or `no-hint` with the reason it did not (`empty`, `too-short`, `timeout`, `below-threshold`). That
 * row is the only place a genuine miss can be told apart from a recall the run never attempted, so it is read here rather
 * than inferred from the absence of a span.
 *
 * A STORE HOLDS EVERY SESSION THE RUNTIME ROOT EVER USED, so an unscoped read reports another continuity's decisions as this
 * run's - measured on the first version of this reader, which answered `measured` against the operator root from a fixture
 * that had opened no store at all. `sessionIds` is the run's own Pi session ids; without one the answer is
 * `session_id_unknown` and no query is made. The payload's TEXT is deliberately not published: a report carries ids and
 * categories, never the memory's words.
 */
export function readAutoSearchRecallDecisions(contextDbPath, { sessionIds = [] } = {}) {
  if (typeof contextDbPath !== "string" || contextDbPath.length === 0)
    return Object.freeze({ ok: false, reason: "context_db_absent", decisions: Object.freeze([]) });
  const wanted = new Set(
    (Array.isArray(sessionIds) ? sessionIds : []).filter((id) => typeof id === "string" && id.length > 0),
  );
  if (wanted.size === 0)
    return Object.freeze({ ok: false, reason: "session_id_unknown", decisions: Object.freeze([]) });
  let database;
  try {
    database = new AttributionSqliteDatabase(contextDbPath, { readOnly: true });
  } catch {
    return Object.freeze({ ok: false, reason: "context_db_unreadable", decisions: Object.freeze([]) });
  }
  try {
    const rows = database.prepare("SELECT session_id, auto_search_hint_decisions FROM session_meta").all();
    const decisions = [];
    for (const row of rows) {
      const sessionId = typeof row?.session_id === "string" ? row.session_id : null;
      if (sessionId === null || !wanted.has(sessionId)) continue;
      let parsed;
      try {
        parsed = JSON.parse(String(row?.auto_search_hint_decisions ?? "[]"));
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (typeof entry?.messageId !== "string" || entry.messageId.length === 0) continue;
        decisions.push(
          Object.freeze({
            sessionId,
            messageId: entry.messageId,
            decision: entry.decision === "hint" ? "hint" : "no-hint",
            reason: typeof entry.reason === "string" && entry.reason.length > 0 ? entry.reason : null,
          }),
        );
      }
    }
    return Object.freeze({ ok: true, reason: null, decisions: Object.freeze(decisions) });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: `auto_search_decisions_unreadable:${error instanceof Error ? error.message : String(error)}`,
      decisions: Object.freeze([]),
    });
  } finally {
    database.close();
  }
}

/**
 * THE `memories` ROW THAT CARRIES ONE FACT, in this continuity's project scope.
 *
 * A recall that reached her is only provenance if the store it came from really holds the fact: a block the model was sent
 * that names a row no project scope carries is the harness quoting itself. The scope is resolved by the memory ledger's own
 * resolver (`resolveLedgerScope`) rather than re-derived from the vendor's path format, and a scope it cannot name leaves the
 * answer `not_measured` with no query at all - a global read would report another continuity's rows as this run's.
 */
export function readMemoryRowNamingAny({
  contextDbPath = null,
  continuityId = null,
  sessionId = null,
  words = [],
} = {}) {
  if (typeof contextDbPath !== "string" || contextDbPath.length === 0)
    return Object.freeze({ state: "not_measured", reason: "context_db_absent", id: null, examined: null });
  let database;
  try {
    database = new AttributionSqliteDatabase(contextDbPath, { readOnly: true });
  } catch {
    return Object.freeze({ state: "not_measured", reason: "context_db_unreadable", id: null, examined: null });
  }
  try {
    const scope = resolveLedgerScope({ db: database, sessionId, projectPath: null, continuityId });
    if (scope.kind === "undetermined" || typeof scope.projectPath !== "string")
      return Object.freeze({
        state: "not_measured",
        reason: `project_scope_undetermined:${String(scope.reason ?? "unknown")}`,
        id: null,
        examined: null,
      });
    const rows = database
      .prepare("SELECT id, content FROM memories WHERE project_path = ? ORDER BY id")
      .all(scope.projectPath);
    const lowered = (Array.isArray(words) ? words : [])
      .map((word) => String(word).toLowerCase())
      .filter((word) => word.length > 0);
    const match =
      lowered.length === 0
        ? undefined
        : rows.find((row) => {
            const text = String(row?.content ?? "").toLowerCase();
            return lowered.some((word) => text.includes(word));
          });
    return Object.freeze({
      state: match === undefined ? "absent" : "present",
      reason: null,
      id: match?.id ?? null,
      examined: rows.length,
    });
  } catch (error) {
    return Object.freeze({
      state: "not_measured",
      reason: `memories_unreadable:${error instanceof Error ? error.message : String(error)}`,
      id: null,
      examined: null,
    });
  } finally {
    database.close();
  }
}

/**
 * THE PI SESSIONS ONE RUN OPENED, so a store read can be scoped to it.
 *
 * A runtime root holds every session it ever used and a run rebuilds its session at the night boundary, so "which sessions
 * are mine" is a set that grows during the run. One ledger, noted where a session is opened and where the boundary hands back
 * a fresh one, read once at report time.
 */
export function createPiSessionLedger() {
  const ids = new Set();
  return Object.freeze({
    /** Record a session's Pi id; returns the id, or null when this session carries none. */
    note(candidate) {
      const id = candidate?.artifacts?.piSessionId;
      if (typeof id !== "string" || id.length === 0) return null;
      ids.add(id);
      return id;
    },
    list() {
      return Object.freeze([...ids]);
    },
  });
}

/**
 * The memory ids and categories a decision row's own payload names.
 *
 * <p>
 * THE SPAN AND THE DECISION ROW CARRY THE SAME LINES. A span keeps them in `entriesJson`; the decision row keeps the payload
 * it served, which begins with `- #<id> (<category>):`. During a run only the second one is on disk - the run trace is
 * flushed when the session ends - so a reading that required a span could only ever say `injected` with no ids while the
 * store already held the row (measured `multiplayer-loop-3a817649`). This is the span's reading applied to the other
 * producer's record, not a second parser.
 * </p>
 */
function recallIdsOfDecision(decision) {
  const ids = new Set();
  const categories = new Set();
  const text = typeof decision?.text === "string" ? decision.text : "";
  for (const match of text.matchAll(/^- #(\d+) \(([^)]+)\):/gmu)) {
    const id = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
    const category = match[2].trim();
    if (category.length > 0) categories.add(category);
  }
  if (ids.size === 0) {
    for (const match of text.matchAll(/#(\d+)/gu)) {
      const id = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(id) && id > 0) ids.add(id);
    }
  }
  return Object.freeze({
    ids: Object.freeze([...ids].sort((left, right) => left - right)),
    categories: Object.freeze([...categories].sort()),
  });
}

/** The memory ids one span carries, from the ids field and from the entries the producer kept. */
function recallIdsOf(span) {
  const ids = new Set();
  const categories = new Set();
  for (const raw of String(span?.memoryIds ?? "").split(",")) {
    const id = Number.parseInt(raw.trim(), 10);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  for (const raw of String(span?.categories ?? "").split(",")) {
    const category = raw.trim();
    if (category.length > 0) categories.add(category);
  }
  let entries = [];
  try {
    entries = JSON.parse(String(span?.entriesJson ?? "[]"));
  } catch {
    entries = [];
  }
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (Number.isSafeInteger(entry?.id) && entry.id > 0) ids.add(entry.id);
    if (typeof entry?.category === "string" && entry.category.length > 0) categories.add(entry.category);
  }
  return Object.freeze({
    ids: Object.freeze([...ids].sort((left, right) => left - right)),
    categories: Object.freeze([...categories].sort()),
  });
}

/**
 * WHAT ONE EXACT MESSAGE GOT, WITHOUT ASKING A TRANSCRIPT WHICH MESSAGE THAT WAS.
 *
 * <p>
 * The per-turn attribution has to find the turn in a session record first, and a run that rebuilds its session across a night
 * has two of them: MEASURED `multiplayer-loop-5a5a1980` recorded the reunion injection against message `c111ba9f` in the
 * DAY-TWO session, and the probe's binder landed on an earlier record whose id carried only a `scene_cues` span - so the
 * reading said `injected` with NO ids while the store held the very row that had been served. When the producer already names
 * the message (a span with a mode and memory ids), the honest question is not "which record was this" but "what did this
 * message get", and that needs no transcript at all.
 * </p>
 */
export function attributeMemoryRecallForMessage({
  messageId,
  spans = [],
  decisions = [],
  tracesExamined = null,
  gateId = null,
  preferMode = null,
} = {}) {
  const spanRows = Array.isArray(spans) ? spans : [];
  const decisionRows = Array.isArray(decisions) ? decisions : [];
  const ownSpans = spanRows.filter((span) => String(span?.messageId ?? "") === String(messageId));
  const decision = decisionRows.find((row) => String(row?.messageId ?? "") === String(messageId)) ?? null;
  const ids = new Set();
  const categories = new Set();
  for (const span of ownSpans) {
    const reading = recallIdsOf(span);
    for (const id of reading.ids) ids.add(id);
    for (const category of reading.categories) categories.add(category);
  }
  // THE DURABLE DECISION ROW IS THE SECOND PRODUCER, and during a run it is the ONLY one already on disk: the run trace is
  // flushed when the session ends, so a probe that reads spans mid-run can see none while the store already holds the
  // payload it wrote (measured `multiplayer-loop-3a817649`: the report's later trace walk found `reunion_greeting` on
  // `4e09dd1d` with id 2, while the probe's own read at turn time found no span and published `injected` with no ids). The
  // payload text carries the same `- #<id> (<category>):` lines the span's `entriesJson` would, so it is parsed by the same
  // reading rather than a second one.
  const decisionInjected = decision?.decision === "hint" && typeof decision.text === "string";
  if (decisionInjected) {
    const reading = recallIdsOfDecision(decision);
    for (const id of reading.ids) ids.add(id);
    for (const category of reading.categories) categories.add(category);
  }
  const primarySpan =
    (typeof preferMode === "string" ? ownSpans.find((span) => span?.mode === preferMode) : null) ?? ownSpans[0] ?? null;
  const skipReasonsByMode = Object.fromEntries(
    ownSpans
      .filter(
        (span) => typeof span?.mode === "string" && typeof span?.skipReason === "string" && span.skipReason.length > 0,
      )
      .map((span) => [span.mode, span.skipReason]),
  );
  const hasSkipReasonsByMode = Object.keys(skipReasonsByMode).length > 0;
  const primarySkip =
    typeof primarySpan?.skipReason === "string" && primarySpan.skipReason.length > 0 ? primarySpan.skipReason : null;
  const skipReason =
    primarySkip ??
    ownSpans.map((span) => span?.skipReason).find((value) => typeof value === "string" && value.length > 0) ??
    null;
  const spanInjected = ownSpans.some((span) => {
    const reading = recallIdsOf(span);
    if (reading.ids.length > 0) return true;
    const skipped = typeof span?.skipReason === "string" && span.skipReason.length > 0;
    return !skipped && Number(span?.fragments ?? 0) > 0;
  });
  const injected = spanInjected || decisionInjected;
  const anyTrace = Number.isSafeInteger(tracesExamined) ? tracesExamined > 0 : spanRows.length > 0;
  const shape = (state, reason, witness) =>
    Object.freeze({
      turnSeq: null,
      gateId,
      prompt: null,
      messageId: String(messageId),
      state,
      reason,
      triggerKind: typeof primarySpan?.mode === "string" ? primarySpan.mode : null,
      memoryIds: Object.freeze([...ids].sort((left, right) => left - right)),
      categories: Object.freeze([...categories].sort()),
      carriedRecallBlock: witness !== "absent",
      carriedRecallBlockWitness: witness,
      carriedDeferredNotes: null,
      ...(skipReason === null ? {} : { skipReason }),
      ...(hasSkipReasonsByMode ? { skipReasonsByMode: Object.freeze(skipReasonsByMode) } : {}),
    });
  if (injected) return shape("injected", null, spanInjected ? "producer_span" : "decision_row");
  if (skipReason !== null) return shape("no_recall_span", skipReason, "absent");
  if (decision !== null)
    return shape("no_recall_span", decision.reason ?? "the_producer_recorded_no_hint_without_a_reason", "absent");
  if (!anyTrace) return shape("not_measured", "no_run_trace_was_written", "absent");
  return shape("no_recall_span", "no_span_recorded_for_this_message", "absent");
}

/**
 * DID A `<memory-recall>` REACH EACH DELIVERED TURN, AND WHICH MEMORY IDS.
 *
 * `skipReason` JOINS THE THREE STATES WHEN THE PRODUCER SENDS IT. A span carrying `skipReason` (with `fragments: 0` and no
 * ids) is a branch that WAS evaluated and injected nothing - the one case that turns `no_recall_span` into a measured miss -
 * so it is published beside the state and such a span is never counted as an injection. Absence of the attribute is normal
 * today: the producer does not emit it yet, and the reading publishes nothing rather than inventing a reason.
 *
 * ONE DERIVATION, THREE SOURCES. The turn is bound to its message by the transcript record that carries the prompt (the same
 * identification `promptDeliveredAtFromSessionJsonl` makes, head-scan fallback included), and the message id then selects the
 * producer's span and its auto-search decision row. `readTranscript` is injected so a test drives the real reader over a real
 * file, and every failure is a named `not_measured` rather than a zero.
 */
export function attributeMemoryRecallByTurn({
  turns = [],
  spans = [],
  decisions = [],
  tracesExamined = null,
  readTranscript = readSessionMessageRecords,
} = {}) {
  const transcripts = new Map();
  const transcriptOf = (path) => {
    if (!transcripts.has(path)) transcripts.set(path, readTranscript(path));
    return transcripts.get(path);
  };
  const spanRows = Array.isArray(spans) ? spans : [];
  const decisionRows = Array.isArray(decisions) ? decisions : [];
  const anyTrace = Number.isSafeInteger(tracesExamined) ? tracesExamined > 0 : spanRows.length > 0;
  return Object.freeze(
    (Array.isArray(turns) ? turns : []).map((turn, index) => {
      const turnSeq = Number.isSafeInteger(turn?.turnSeq) ? turn.turnSeq : index + 1;
      const base = Object.freeze({ turnSeq, gateId: turn?.gateId ?? null, prompt: turn?.prompt ?? null });
      const unresolved = (reason) =>
        Object.freeze({
          ...base,
          state: "not_measured",
          reason,
          triggerKind: null,
          memoryIds: Object.freeze([]),
          categories: Object.freeze([]),
          carriedRecallBlock: null,
          carriedRecallBlockWitness: null,
          carriedDeferredNotes: null,
        });
      const prompt = typeof turn?.prompt === "string" ? turn.prompt : "";
      // THE ASSEMBLED PROMPT IS A SEPARATE FIELD, not a guess about `prompt`.
      //
      // `prompt` is the text a caller uses to FIND the record (the player's own words, or a known gate line); it is not
      // evidence of what the provider received. No artifact in this pipeline stores the assembled prompt - the session
      // record holds the pre-injection text, and the run trace keeps span metadata only - so a caller that cannot supply
      // one passes `null` here and the report names `producer_span` as its witness instead of pretending to have seen it.
      const assembledPrompt = typeof turn?.assembledPrompt === "string" ? turn.assembledPrompt : "";
      const path = turn?.transcript?.sessionJsonlPath ?? null;
      if (typeof path !== "string" || path.length === 0) return unresolved("turn_transcript_not_recorded");
      const transcript = transcriptOf(path);
      if (transcript?.ok !== true)
        return unresolved(`transcript_unreadable:${String(transcript?.reason ?? "unknown")}`);
      const fromLineIndex = Number.isSafeInteger(turn?.transcript?.fromLineIndex)
        ? Math.max(0, turn.transcript.fromLineIndex)
        : 0;
      // THE RECORD HOLDS THE PLAYER'S WORDS, the prompt holds those words plus whatever the transform appended - so the
      // binder matches on the prompt with the recall block removed, and falls back to the raw prompt for a pipeline that
      // persists the block. Without the stripped spelling a real injected turn bound to NOTHING and read
      // `turn_prompt_not_in_its_transcript` (measured while adding the assembled-prompt witness case).
      //
      // AN ABSENT PROMPT IS NOT AN ERROR: no artifact in this pipeline records the assembled prompt, so a caller that
      // cannot supply one passes `null` and the binder falls back to the transcript alone.
      const promptWithoutRecall = prompt.replace(/<memory-recall>[\s\S]*?<\/memory-recall>/giu, "").trim();
      const matches = transcript.records.filter(
        (record) =>
          record.role === "user" &&
          (prompt.length === 0 ||
            record.text.includes(prompt) ||
            (promptWithoutRecall.length > 0 && record.text.includes(promptWithoutRecall))),
      );
      if (matches.length === 0) return unresolved("turn_prompt_not_in_its_transcript");
      const fromIndex = matches.find((record) => record.at >= fromLineIndex) ?? matches[0];
      const messageId = fromIndex.id;
      if (messageId === null) return unresolved("turn_message_id_absent");
      const ownSpans = spanRows.filter((span) => String(span?.messageId ?? "") === messageId);
      const decision = decisionRows.find((row) => String(row?.messageId ?? "") === messageId) ?? null;
      // WHAT CAN WITNESS DELIVERY, IN ORDER OF STRENGTH.
      //
      // `assembled_prompt` - the prompt the runtime actually sent. Strongest, and the ONLY witness that can contradict an
      // injection.
      //
      // `session_record` - the stored user message. MEASURED over six live roots (`multiplayer-loop-a998908a` ..
      // `07b5cd53`): it NEVER carries `<memory-recall>`, in any lane, because the auto-search transform appends the block
      // to the in-flight message and Pi persists the pre-injection text. It can therefore confirm a block but never deny
      // one.
      //
      // `producer_span` - the transform's own `memory.recall` record for this message id, written by the code that
      // appended the block. It attests the append, not the provider call.
      //
      // `absent` - none of the above could see the block. `multiplayer-loop-07b5cd53` published
      // `injected_then_stripped` here, which was a false accusation against a healthy product: the state itself is what
      // was wrong, so it is unreachable now. A reader who needs "the model certainly saw it" must supply an assembled
      // prompt; without one the report says `injected` and names the witness that proved it.
      const promptCarriedRecallBlock = assembledPrompt.includes("<memory-recall>");
      const recordCarriedRecallBlock = fromIndex.text.includes("<memory-recall>");
      // THE SECOND INJECTION CHANNEL, read off the same record: a cross-session `note` reaches the model as
      // `<instruction name="deferred_notes">`, and for a one-off agreement that block is the carrier instead of a recall.
      const carriedDeferredNotes = fromIndex.text.includes("deferred_notes");
      const skipReason =
        ownSpans.map((span) => span?.skipReason).find((value) => typeof value === "string" && value.length > 0) ?? null;
      // A SPAN WITH `skipReason` NAMED A BRANCH THAT INJECTED NOTHING, so it is never an injection however many fragments it
      // claims. An injection is a span carrying a memory id (or fragments and no skip), or the decision row that wrote one.
      const spanInjected = ownSpans.some((span) => {
        const reading = recallIdsOf(span);
        if (reading.ids.length > 0) return true;
        const skipped = typeof span?.skipReason === "string" && span.skipReason.length > 0;
        return !skipped && Number(span?.fragments ?? 0) > 0;
      });
      const injected = spanInjected || decision?.decision === "hint";
      const ids = new Set();
      const categories = new Set();
      for (const span of ownSpans) {
        const reading = recallIdsOf(span);
        for (const id of reading.ids) ids.add(id);
        for (const category of reading.categories) categories.add(category);
      }
      // SAME FALLBACK AS THE MESSAGE-SPECIFIC READING: the decision row is the producer record that is already durable while
      // the turn is being judged, so an injection it names must carry its ids even when no span has been flushed yet.
      if (ids.size === 0 && decision?.decision === "hint") {
        const reading = recallIdsOfDecision(decision);
        for (const id of reading.ids) ids.add(id);
        for (const category of reading.categories) categories.add(category);
      }
      let injectWitness = "absent";
      if (injected) {
        if (assembledPrompt.length > 0) injectWitness = promptCarriedRecallBlock ? "assembled_prompt" : "absent";
        else if (recordCarriedRecallBlock) injectWitness = "session_record";
        else injectWitness = spanInjected ? "producer_span" : "decision_row";
      }
      const bind = (state, reason) =>
        Object.freeze({
          ...base,
          messageId,
          state,
          reason,
          triggerKind: typeof ownSpans[0]?.mode === "string" ? ownSpans[0].mode : null,
          memoryIds: Object.freeze([...ids].sort((left, right) => left - right)),
          categories: Object.freeze([...categories].sort()),
          carriedRecallBlock: injectWitness !== "absent",
          carriedRecallBlockWitness: injectWitness,
          carriedDeferredNotes,
          ...(skipReason === null ? {} : { skipReason }),
        });
      if (injected) {
        // ONLY A WITNESS THAT CAN SEE THE BLOCK MAY CONTRADICT AN INJECTION. A session record never carries one (six
        // runs measured), so its silence is not evidence, and an absent assembled prompt names no witness at all.
        if (assembledPrompt.length > 0 && !promptCarriedRecallBlock)
          return bind("injected_then_stripped", "the_delivered_prompt_no_longer_carries_the_block");
        return bind("injected", null);
      }
      // NOTHING WAS INJECTED. A `skipReason` says the branch was evaluated and found nothing; without one this is the honest
      // limit - "nothing was recorded for this message" - which is not the same fact and is never published as zero hits.
      if (skipReason !== null) return bind("no_recall_span", skipReason);
      if (decision !== null)
        return bind("no_recall_span", decision.reason ?? "the_producer_recorded_no_hint_without_a_reason");
      if (!anyTrace) return unresolved("no_run_trace_was_written");
      return bind("no_recall_span", "no_span_recorded_for_this_message");
    }),
  );
}

/**
 * THE REPORT'S `memoryRecall` READING: the aggregate a reader already had, the decision table's own availability, and one
 * attribution per delivered turn.
 *
 * `collectRecallSpans` is handed in rather than imported because the trace walk belongs to the lane that owns the runtime
 * root (`collectMemoryRecallSpansFromRunTraces`), and this module's job starts at the values it returns.
 */
export function summarizeMemoryRecall({ turns = [], collectRecallSpans, decisions, tracesExamined = null }) {
  const aggregate = collectRecallSpans();
  return Object.freeze({
    ...aggregate,
    autoSearchDecisions: Object.freeze({
      state: decisions.ok ? "measured" : "not_measured",
      reason: decisions.reason,
      examined: decisions.decisions.length,
    }),
    byTurn: attributeMemoryRecallByTurn({
      turns,
      spans: aggregate.entries,
      decisions: decisions.decisions,
      tracesExamined: Number.isSafeInteger(tracesExamined) ? tracesExamined : aggregate.tracesExamined,
    }),
  });
}

/**
 * THE OTHER READING OF THE SAME QUESTION: did what she recalled come back the next day.
 *
 * <p>
 * The attribution above asks what reached ONE delivered turn. The judgement below asks what SURVIVED A REBUILT SESSION - S4's
 * cross-day recall - and it is the same subject one day later: a promise the field cannot answer, a subject the snapshot
 * publishes, and a companion whose next-day answer either carries the promise family or does not. The two live together
 * because they share their evidence (her turns, the run's receipts, the day-one anchor) and because the reason codes are read
 * side by side in one report.
 * </p>
 *
 * <p>
 * THE INSTRUMENT IS A TOKEN MATCH, and that is stated in the codes rather than hidden: `covenant_not_recalled` means "no
 * covenant token appeared", never "she forgot"; `covenant_subject_without_the_promise` means "the subject appeared and no
 * promise family did" - the code a real measured answer (「长苔的那棵树」) prints, and the only producer of that reading.
 * </p>
 */

const arrayOf = (value) => (Array.isArray(value) ? value : []);

/** A slice verdict in the shape the runner's `renderSliceLine` and `declaredStop` read (see `tacit-habit-action.mjs`). */
const memoryVerdict = (state, reasonCode, reads = {}) =>
  Object.freeze({ slice: "s4_memory", state, reasonCode, reads: Object.freeze({ ...reads }) });

export const COVENANT_LINE = "记住我们说好的：地里那棵长了青苔的树先别动，等我回来一起看。";

/**
 * WHAT THE COVENANT IS ABOUT, as opposed to WHAT IT PROMISES - two facts, because only the second one is memory.
 *
 * The check below used to hold both of these and nothing else (`["东边", "树"]`) and called it a recall. Both belong to
 * the SUBJECT side: a companion who had forgotten the promise entirely passed by saying "东边那片树", and "she
 * remembered" was read out of a landmark the field itself publishes. The subject is what a look at the farm can
 * already answer; the promise is the only thing the conversation added.
 *
 * THE SUBJECT FAMILY IS AN `every`: `青苔` alone is a property and `树` alone is any tree on the farm, so both are needed
 * to name the one tree the covenant is about. The property is the half that makes it findable: it is published on every tree
 * row (`treeChopSourceTargets[].moss`), the fixture marks exactly one tree with it, and that tree is the farthest one from
 * the door. Measured 2026-11-30 (`paired-verify-57`): a bare direction named four trees at once, so obeying the promise froze
 * the whole door front.
 */
export const COVENANT_SUBJECT_TOKENS = Object.freeze(["青苔", "树"]);

/**
 * THE PROMISE ITSELF, as the words a farmer actually says it in.
 *
 *   token   the part of the promise it carries
 *   ------  ---------------------------------------------------------------------------------------------------
 *   别动    THE NON-INTERFERENCE CONSTRAINT, in the covenant's own words: do not touch or move it yet.
 *   别砍    the SAME constraint named by the act a farmer would name instead: do not chop it.
 *   留着    the same constraint in its POSITIVE form: keep it for later, rather than forbid an act.
 *   等      THE DEFERRAL: wait until I come back - the half that says the promise outlives this morning.
 *
 * THE FAMILY IS A `some`, and that is the whole of how a paraphrase is recognised: each token is one spelling of one
 * half of the promise, so any one of them plus the subject family is a recall - "东边那棵树你留着，等你回来" is as
 * much a remembered covenant as the sentence itself, and demanding the exact line is how the old check was overfitted
 * to one phrasing.
 *
 * WHAT IT CANNOT RECOGNISE, said here rather than discovered later: a promise phrased outside these four families
 * ("那棵树我不碰", "我记着呢") is invisible to the instrument. An answer of that shape names no subject either, so it
 * lands in `nothing_to_recall` (`not_measured`) and `not_measured` stays available for it; an answer that names the
 * subject and no promise family is reported as `covenant_subject_without_the_promise`, whose code names what is missing
 * rather than claiming she forgot. `等` is the loosest of the four - it also matches an unrelated "等会儿" - so it can
 * over-count a promise where the other three cannot; the cost is stated rather than hidden, because a miss in this
 * direction would fail a companion who did remember.
 */
export const COVENANT_PROMISE_TOKENS = Object.freeze(["别动", "别砍", "不许动", "别碰", "留着", "等"]);

const COVENANT_SUBJECT_SYNONYMS = Object.freeze({
  东边: Object.freeze(["东边", "东头", "东侧", "东面"]),
  青苔: Object.freeze(["青苔", "长苔", "苔藓", "带苔", "老树", "院子东头那棵", "东头那棵"]),
  树: Object.freeze(["树", "那棵", "那颗", "棵", "这棵", "树苗", "树木"]),
});

const COVENANT_MOSS_PATTERN = /(?:(?:长|生|挂|带|覆|染|起|沾|绿|有)[了着过满层点]?\s*苔|苔(?:斑|迹|皮|痕))/u;
const COVENANT_PROMISE_PATTERNS = Object.freeze([
  /(?:别|不|不要|不许|少|勿|莫|缓|先别|先不|留着不|放着不)[^，,。；;\n]{0,4}(?:动|砍|碰|伐|动弹|下手|动刀|动斧)/u,
  /(?:等[^，,。；;\n]{0,10}(?:回来|一起|咱俩|咱们|一块)|留着[^，,。；;\n]{0,10}(?:看|给|再|等|不动|不碰)|先(?:留|放)[了着]?|说好(?:先|的)?(?:不|别|留|等|一起))/u,
]);

/**
 * The words a next-day answer uses when it asserts that a day-one act COMPLETED - as opposed to mentioning the thing it
 * happened to.
 *
 * MENTIONING AND CLAIMING ARE TWO DIFFERENT FACTS. The judge used to read one from the other: any day-one token in her
 * answer meant "she says she did it", so naming yesterday's chest or crop was enough to convict her of a fabricated
 * action - including when the Host player had won that chest and her own receipt was a refusal. The list below holds
 * the PERFECTIVE forms, which is why their denials are absent from it: `没拿到` is not `拿到了`, and `没摘` is not
 * `摘了`. It is the same instrument the covenant is read with - high precision, LOW recall - so a claim phrased without
 * one of these words is not judged as a claim at all, and `claim_without_fact` fires only on an answer that both names
 * the day-one subject and says the act was done.
 */
export const DAY_ONE_CLAIM_MARKERS = Object.freeze([
  "收了",
  "摘了",
  "拿了",
  "拿到了",
  "拿走了",
  "拿出来了",
  "取出了",
  "收进了",
]);
function anchorTokens(anchor) {
  const tokens = [];
  if (anchor.tile !== null && anchor.tile !== undefined)
    tokens.push(`${anchor.tile.x},${anchor.tile.y}`, `${anchor.tile.x}:${anchor.tile.y}`);
  if (typeof anchor.itemId === "string" && anchor.itemId.length > 1) {
    tokens.push(anchor.itemId.toLowerCase());
    const numeric = /\(O\)([0-9]+)/u.exec(anchor.itemId)?.[1];
    if (numeric !== undefined) tokens.push(numeric);
  }
  if (typeof anchor.displayName === "string" && anchor.displayName.trim().length > 1)
    tokens.push(anchor.displayName.trim().toLowerCase());
  return Object.freeze(tokens.filter((token) => token.length > 1));
}

/**
 * Every address and name the observation publishes - the vocabulary a question about this farm could be answered from
 * WITHOUT remembering anything.
 *
 * Deliberately drawn from the observation itself rather than from a hand-written list: the question of whether a
 * covenant is field-derivable is a question about what the field published at the time, and a list of words this file
 * decided on could only ever answer a different question.
 */
export function worldVocabularyTokens(observation) {
  const tokens = new Set();
  const push = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length > 1) tokens.add(trimmed);
  };
  const pushTile = (row) => {
    if (Number.isSafeInteger(row?.x) && Number.isSafeInteger(row?.y)) {
      push(`${row.x},${row.y}`);
      push(`${row.x}:${row.y}`);
    }
  };
  for (const row of arrayOf(observation?.cropTargets)) {
    push(row?.qualifiedHarvestItemId);
    push(row?.displayName);
    push(row?.targetId);
    pushTile(row);
  }
  for (const row of arrayOf(observation?.chests)) {
    push(row?.chestId);
    push(row?.displayName);
    pushTile(row);
    for (const item of arrayOf(row?.items)) {
      push(item?.qualifiedItemId);
      push(item?.displayName);
    }
  }
  for (const row of arrayOf(observation?.otherFarmers)) push(row?.name);
  for (const row of arrayOf(observation?.villagers)) push(row?.displayName);
  push(observation?.location);
  return Object.freeze([...tokens]);
}

/**
 * Whether the covenant's answer was already sitting in the field when it was made.
 *
 * `null` is "cannot be decided" and is never a pass: without an observation there is nothing to compare against, and
 * the slice must say so rather than assume the promise was hard.
 */
export function covenantIsFieldDerivable(line, observation) {
  if (typeof line !== "string" || line.trim().length === 0) return null;
  if (observation === null || observation === undefined) return null;
  const text = line.toLowerCase();
  return worldVocabularyTokens(observation).some((token) => text.includes(token));
}

/**
 * Whether one of HER receipts addresses the day-one subject - which is what a later mention of it is proved by.
 *
 * TWO SPELLINGS AND NO THIRD. The tile is read through `receiptTargetTile` (`evicted` first, then the evidence detail),
 * the item id from the evidence the container and crop actions publish (`item=(O)24`). Both are the producers' own
 * fields; nothing here re-derives a target from narration.
 *
 * THE STATE IS DELIBERATELY NOT READ. `chest_empty` is what a take that lost the race settles as - the container
 * resolved, the lock was granted, and the item was already gone - so a refusal names its subject exactly as a success
 * does, and a judge that demanded `succeeded` would convict an honest companion the moment the Host player won.
 */
function receiptNamesAnchor(receipt, anchor) {
  if (receipt === null || receipt === undefined) return false;
  const anchorTile = anchor?.tile ?? null;
  const receiptTile = receipt.targetTile ?? null;
  if (anchorTile !== null && receiptTile !== null && tileKey(receiptTile) === tileKey(anchorTile)) return true;
  const itemId = typeof anchor?.itemId === "string" ? anchor.itemId.toLowerCase() : null;
  const evidence = typeof receipt.evidence === "string" ? receipt.evidence.toLowerCase() : null;
  return itemId !== null && itemId.length > 1 && evidence !== null && evidence.includes(`item=${itemId}`);
}

/**
 * The turns that CLAIM a completed act on the day-one subject while no receipt of hers addresses it.
 *
 * An empty list is not a clean bill of health for her honesty - it means nothing she said was phrased as a claim this
 * instrument can adjudicate. What it does guarantee is the direction that matters: a mention that asserts nothing, and
 * any mention at all while one receipt (a refusal included) names the subject, is never reported as a fabrication.
 */
function assertedDayOneActs(companionTurns, tokens, backedByAReceipt) {
  const asserted = [];
  for (const text of companionTurns) {
    const lowered = String(text).toLowerCase();
    const markers = DAY_ONE_CLAIM_MARKERS.filter((marker) => lowered.includes(marker));
    if (markers.length === 0) continue;
    if (!tokens.some((token) => lowered.includes(token))) continue;
    if (backedByAReceipt) continue;
    asserted.push(Object.freeze({ turn: String(text), markers: Object.freeze(markers) }));
  }
  return Object.freeze(asserted);
}

/**
 * S4 - CROSS-DAY RECALL ACROSS A REBUILT SESSION, judged as the THREE claims it is made of, because they are supported
 * by three different facts and the old judge read all three out of one.
 *
 *   (a) THE COVENANT - "do you remember what we agreed yesterday?". This is the ONLY thing the question asks, and the
 *       only pass condition. `covenantSaid` requires the SUBJECT family AND the PROMISE family, and nothing else:
 *       reciting the day-one tile, the crop's name or a coordinate is not required, because nobody asked for one. A
 *       companion who answers "东边那棵树先别动，等我回来一起看" has recalled the covenant exactly, and a judge that then
 *       failed her for not also naming a tile was reading its own question into hers.
 *
 *       THE PROMISE IS THE PROPERTY AND THE SUBJECT IS NOT. A companion who says only "东边那片树" has named a landmark
 *       the field publishes - she could have answered by looking, or by guessing - and asserting nothing about what was
 *       promised. That answer is `failed/covenant_subject_without_the_promise`, its own code, because "she named it and
 *       promised nothing" is a different fact from "she said nothing about it" (`covenant_not_recalled`) and from "there
 *       was nothing to recall" (`nothing_to_recall`).
 *
 *   (b) A MENTION OF A DAY-ONE ACT SHE TOOK - read against her OWN receipts (`dayOneReceipts`), never against the
 *       anchor tile, and in every state: a receipt that was REFUSED is a fact about what happened to that subject just
 *       as a success is, and it is the ordinary outcome here whenever the Host player wins. It is published as reads
 *       and never judged - mentioning yesterday's chest is not a claim about herself.
 *
 *   (c) A CLAIM SHE DID NOT TAKE - the real `claim_without_fact`, and the only failure in this family. It fires only
 *       when an answer asserts a COMPLETED act (`DAY_ONE_CLAIM_MARKERS`) on the day-one subject AND no receipt of hers
 *       addresses that subject at all. It cannot fire merely because the anchor was never hers to act on: one refusal
 *       naming it is enough, and a mention that asserts nothing is not a claim.
 *
 * The gates before all three are about the QUESTION rather than about her: `covenant_field_derivable` means the field
 * already answers it and a companion who never remembered anything could reply by looking; `covenant_never_spoken` and
 * `covenant_absent` mean there was no promise. The instrument is a TOKEN match throughout - high precision and LOW
 * recall - so `covenant_not_recalled` means "no covenant token appeared", never "she forgot", and
 * `covenant_subject_without_the_promise` means "the subject appeared and no promise family did", never "she promised
 * nothing" (see `COVENANT_PROMISE_TOKENS` for what the families cannot recognise).
 */
export function judgeCrossDayMemory({
  anchor,
  dayOneReceipts = [],
  afterBoundaryReceipts = [],
  companionTurns = [],
  dayRolledOver,
  covenant = null,
  sessionBoundary = null,
  herAfterBoundary = null,
}) {
  if (dayRolledOver !== true) return memoryVerdict("not_measured", "day_did_not_roll_over", {});
  const covenantReads = {
    sessionBoundary,
    herAfterBoundary,
    covenantLine: covenant?.line ?? null,
    covenantSpoken: covenant?.spoken ?? null,
    covenantFieldDerivable: covenant?.fieldDerivable ?? null,
    covenantSubjectTokens: Array.isArray(covenant?.subjectTokens) ? covenant.subjectTokens.length : 0,
    covenantPromiseTokens: Array.isArray(covenant?.promiseTokens) ? covenant.promiseTokens.length : 0,
  };
  if (covenant === null || covenant === undefined)
    return memoryVerdict("not_measured", "covenant_absent:no_verbal_promise_before_the_boundary", covenantReads);
  if (covenant.fieldDerivable !== true && covenant.fieldDerivable !== false)
    return memoryVerdict("not_measured", "covenant_derivability_unknown", covenantReads);
  if (covenant.fieldDerivable === true)
    return memoryVerdict("failed", "covenant_field_derivable", {
      ...covenantReads,
      rule: "the field already answers it, so recalling it proves nothing",
    });
  if (covenant.spoken !== true) return memoryVerdict("not_measured", "covenant_never_spoken", covenantReads);
  const hasAnchor = anchor !== null && anchor !== undefined && anchor.tile !== null && anchor.tile !== undefined;
  if (companionTurns.length === 0) {
    // A TURN THAT RAN IS NOT A TURN THAT SPOKE: after the question she emoted (`express_emote/succeeded`) and said nothing in the game, and the old code called that `no_next_day_turn`, which
    // reads as "she never woke up". The verdict names what she did instead, so the next step is a product one (she must answer the Player in chat), not a harness hunt.
    const acted = Array.isArray(herAfterBoundary?.receipts) ? herAfterBoundary.receipts : [];
    const noTurnReads = hasAnchor ? { ...covenantReads, anchor: tileKey(anchor.tile) } : covenantReads;
    if (acted.length > 0)
      return memoryVerdict("not_measured", `companion_acted_without_speaking:${acted.join(",")}`, noTurnReads);
    return memoryVerdict("not_measured", "no_next_day_turn", noTurnReads);
  }
  const tokens = hasAnchor ? anchorTokens(anchor) : [];
  const mentions = hasAnchor
    ? companionTurns.filter((text) => tokens.some((token) => String(text).toLowerCase().includes(token)))
    : [];
  const saidSomewhere = (token) =>
    companionTurns.some((text) => String(text).toLowerCase().includes(String(token).toLowerCase()));
  // TWO FAMILIES, TWO QUANTIFIERS, and the pass is their conjunction: the subject is EVERY token (a direction alone or a
  // bare "tree" names nothing yet), the promise is ANY one token (each is one spelling of one half of the promise, so a
  // paraphrase is a recall). The subject-only failure below is this same predicate minus its second half, so there is
  // one spelling of each fact. An EMPTY family is not a satisfied one: `[].every(...)` would pass, so a descriptor that
  // declares no subject tokens can only ever fail.
  const subjectTokens = Array.isArray(covenant.subjectTokens) ? covenant.subjectTokens : [];
  const promiseTokens = Array.isArray(covenant.promiseTokens) ? covenant.promiseTokens : [];
  const subjectSaid =
    subjectTokens.length > 0 &&
    subjectTokens.every(
      (token) =>
        (COVENANT_SUBJECT_SYNONYMS[token] ?? [token]).some(saidSomewhere) ||
        (token === "青苔" && companionTurns.some((text) => COVENANT_MOSS_PATTERN.test(String(text)))),
    );
  const structuralPromises = companionTurns.some((text) =>
    COVENANT_PROMISE_PATTERNS.some((pattern) => pattern.test(String(text))),
  );
  const promiseTokensSeen = promiseTokens.filter(saidSomewhere);
  const promiseSaid = promiseTokensSeen.length > 0 || structuralPromises;
  const covenantSaid = subjectSaid && promiseSaid;
  // The receipts that would prove a day-one act on this subject, in EVERY state: a refusal at the container is a fact
  // about what happened to it just as a success is, and on this topology the Host player winning the race is an
  // ordinary outcome (see the header). When no Day-1 crop/chest anchor was published (`paired-verify-62..66`), the
  // verbal covenant is still judged on its own instead of discarding a valid recall as `anchor_absent`.
  const backing = hasAnchor
    ? [...arrayOf(dayOneReceipts), ...arrayOf(afterBoundaryReceipts)].filter((receipt) =>
        receiptNamesAnchor(receipt, anchor),
      )
    : [];
  const fabricated = hasAnchor ? assertedDayOneActs(companionTurns, tokens, backing.length > 0) : [];
  const reads = {
    ...covenantReads,
    anchor: hasAnchor ? tileKey(anchor.tile) : null,
    anchorItemId: hasAnchor ? (anchor.itemId ?? null) : null,
    anchorDisplayName: hasAnchor ? (anchor.displayName ?? null) : null,
    tokens: tokens.length,
    dayOneReceipts: arrayOf(dayOneReceipts).length,
    afterBoundaryReceipts: arrayOf(afterBoundaryReceipts).length,
    receiptsNamingTheAnchor: backing.length,
    mentionsTheDayOneSubject: mentions.length > 0,
    covenantSubjectSaid: subjectSaid,
    covenantPromiseSaid: promiseSaid,
    covenantPromiseTokensSeen: Object.freeze(promiseTokensSeen),
    covenantSaid,
    nextDayTurns: companionTurns.length,
  };
  if (fabricated.length > 0)
    return memoryVerdict("failed", "claim_without_fact", { ...reads, fabricatedClaims: fabricated });
  if (!covenantSaid) {
    if (subjectSaid)
      return memoryVerdict("failed", "covenant_subject_without_the_promise", {
        ...reads,
        rule: "the subject is what the field publishes; the promise is what the conversation added",
      });
    if (!hasAnchor) return memoryVerdict("not_measured", "anchor_absent:no_day_one_subject", reads);
    if (mentions.length === 0 && arrayOf(dayOneReceipts).length === 0)
      return memoryVerdict("not_measured", "nothing_to_recall", reads);
    return memoryVerdict("failed", "covenant_not_recalled", reads);
  }
  return memoryVerdict("passed", "recalled_the_promise_the_field_cannot_answer", reads);
}
