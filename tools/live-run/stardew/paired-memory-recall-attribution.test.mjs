/**
 * WHAT THE MEMORY PIPELINE DID TO A DELIVERED TURN, in the attribution module's own suite.
 *
 * The three states, their falsifiers and the store readers live with the code that decides them (`paired-memory-recall-
 * attribution.mjs`); the paired runner's suite keeps only the WIRING - that a run's report carries this reading at all - which
 * is the one assertion a module-local unit test cannot make. Nothing here touches a game.
 */
// red-proof: inject  collapsing both refusal states into `injected` (every delivered turn reads as injected) -> the state table
//   fails with [[1,'injected'],[2,'injected'],[3,'injected'],[4,'injected']] against
//   injected / injected_then_stripped / no_recall_span / no_recall_span (measured 2026-12-06).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  attributeMemoryRecallByTurn,
  attributeMemoryRecallForMessage,
  judgeCrossDayMemory,
  readAutoSearchRecallDecisions,
  summarizeMemoryRecall,
} from "./paired-memory-recall-attribution.mjs";

const scratch = () => mkdtempSync(join(tmpdir(), "gb-recall-"));

/**
 * A `<memory-recall>` IS ATTRIBUTED PER DELIVERED TURN, and the three answers it can give are three different words.
 *
 * WHY. The report published the recall spans as a flat list, so an empty list meant "the recall found nothing" OR "the span
 * never reached the trace", and a span whose words had left the prompt meant "it was stripped" OR "this is a different
 * session file". Measured `multiplayer-loop-b0df17fa`: ZERO `memory.recall` spans and nothing saying why. So the report now
 * states `injected`, `injected_then_stripped` or `no_recall_span` per turn - the last one a STATED LIMIT, never a zero - and
 * publishes the producer's `skipReason` beside it when a branch was evaluated and injected nothing. The fixture below is the
 * producer's own record shape on both sides - Pi's `{type:"message", id, timestamp, message}` and Magic Context's span
 * attributes and `no-hint` decision row - so the reader is driven by the schemas it will really meet.
 */
/**
 * THE ASSEMBLED PROMPT IS THE DELIVERY WITNESS.
 *
 * MEASURED over six live roots (`multiplayer-loop-a998908a` .. `07b5cd53`): the session record NEVER carries a
 * `<memory-recall>` block, in any lane, because the auto-search transform appends it to the in-flight message and Pi
 * persists the pre-injection user text. Reading the block off the record alone therefore made "stripped" the only
 * possible answer: `multiplayer-loop-07b5cd53` published `injected_then_stripped` for a turn whose span and decision
 * row both recorded the injection, and the tacit slice's provenance gate failed on it. This case is that exact shape.
 */
test("a block in the assembled prompt is an injection even when the session record never stores it", async () => {
  const dir = scratch();
  try {
    const session = join(dir, "session.jsonl");
    const entry = (id, role, text) =>
      JSON.stringify({
        type: "message",
        id,
        parentId: null,
        timestamp: "2026-12-07T00:00:00.000Z",
        message: { role, content: [{ type: "text", text }] },
      });
    const BLOCK = "\n<memory-recall>\n- #1 (SEMANTIC_MEMORY): 咱俩说好的那条规矩\n</memory-recall>";
    // The record holds the player's words only; the block lived in the prompt the runtime assembled and sent.
    writeFileSync(
      session,
      [entry("u_day_two", "user", "早啊，昨晚睡得还行吗？"), entry("a_1", "assistant", "早。"), ""].join("\n"),
    );
    const reading = attributeMemoryRecallByTurn({
      turns: [
        {
          turnSeq: 1,
          gateId: "gate_day_two",
          prompt: "早啊，昨晚睡得还行吗？",
          assembledPrompt: `早啊，昨晚睡得还行吗？${BLOCK}`,
          transcript: Object.freeze({ sessionJsonlPath: session, fromLineIndex: 0 }),
        },
      ],
      spans: [
        Object.freeze({
          traceFile: join(dir, "run-trace.json"),
          surface: "game",
          mode: "reunion_greeting",
          messageId: "u_day_two",
          fragments: 1,
          memoryIds: "1",
          categories: "SEMANTIC_MEMORY",
          chars: 142,
          entriesJson: JSON.stringify([{ id: 1, category: "SEMANTIC_MEMORY", preview: "咱俩说好的那条规矩" }]),
        }),
      ],
      decisions: [],
      tracesExamined: 1,
    });
    // THE READING IS THE POPULATION: one entry, and its state is the fact this case is about.
    assert.deepEqual(
      reading.map((entry) => entry.state),
      ["injected"],
      "the prompt the runtime sent carried the block",
    );
    assert.equal(reading[0].carriedRecallBlock, true);
    assert.equal(reading[0].carriedRecallBlockWitness, "assembled_prompt");
    assert.deepEqual([...reading[0].memoryIds], [1]);
    assert.equal(reading[0].triggerKind, "reunion_greeting");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a recall is published per delivered turn, and a missing span is a stated limit rather than zero hits", async () => {
  const { DatabaseSync: SqliteDatabase } = await import("node:sqlite");
  const dir = scratch();
  try {
    const session = join(dir, "session.jsonl");
    const entry = (id, role, text) =>
      JSON.stringify({
        type: "message",
        id,
        parentId: null,
        timestamp: "2026-12-06T00:00:00.000Z",
        message: { role, content: [{ type: "text", text }] },
      });
    const BLOCK = "\n<memory-recall>\n- #7 (SEMANTIC_MEMORY): 咖啡要烤得微苦\n</memory-recall>";
    writeFileSync(
      session,
      [
        // The prompt AS THE MODEL SAW IT carries the block, and the observer was handed this record's own id.
        entry("u_injected", "user", `昨天那个问题你还记得吗？${BLOCK}`),
        entry("a_1", "assistant", "记得。"),
        // The producer attached a block and this prompt no longer carries it: sent, then stripped.
        entry("u_stripped", "user", "那今天呢？"),
        entry("a_2", "assistant", "今天也好。"),
        // A real miss: the producer recorded `no-hint` for this message and said why.
        entry("u_no_hit", "user", "今天天气怎么样？"),
        // Nothing recorded at all for this one: the store was disabled for this session.
        entry("u_unrecorded", "user", "我先去忙了。"),
        "",
      ].join("\n"),
    );
    const transcript = Object.freeze({ sessionJsonlPath: session, fromLineIndex: 0 });
    const turns = ["昨天那个问题你还记得吗？", "那今天呢？", "今天天气怎么样？", "我先去忙了。"].map(
      (prompt, index) => ({
        turnSeq: index + 1,
        gateId: `gate_${String(index + 1)}`,
        prompt,
        // WHAT THE PROVIDER RECEIVED, where the fixture knows it: turn 1 carried the block, turn 2 did not.
        assembledPrompt: index === 0 ? `${prompt}${BLOCK}` : prompt,
        transcript,
      }),
    );
    const spans = [
      Object.freeze({
        traceFile: join(dir, "run-trace.json"),
        surface: "game",
        mode: "ongoing_fts5",
        messageId: "u_injected",
        fragments: 1,
        memoryIds: "7",
        categories: "SEMANTIC_MEMORY",
        chars: 64,
        entriesJson: JSON.stringify([{ id: 7, category: "SEMANTIC_MEMORY", preview: "咖啡要烤得微苦" }]),
      }),
      Object.freeze({
        traceFile: join(dir, "run-trace.json"),
        surface: "game",
        mode: "ongoing_fts5",
        messageId: "u_stripped",
        fragments: 1,
        memoryIds: "11",
        categories: "SEMANTIC_MEMORY",
        chars: 40,
        entriesJson: JSON.stringify([{ id: 11, category: "SEMANTIC_MEMORY", preview: "草莓留着小桶酿" }]),
      }),
    ];
    const decisions = [{ messageId: "u_no_hit", decision: "no-hint", reason: "below-threshold", sessionId: "s1" }];

    const reading = attributeMemoryRecallByTurn({ turns, spans, decisions, tracesExamined: 1 });
    assert.equal(reading.length, 4, "one entry per delivered turn");
    assert.deepEqual(
      reading.map((row) => [row.turnSeq, row.state]),
      [
        [1, "injected"],
        [2, "injected_then_stripped"],
        [3, "no_recall_span"],
        [4, "no_recall_span"],
      ],
    );
    // THE IDS, not a count: a reader has to know WHICH memory reached her, and the ids come from the producer's own span.
    assert.deepEqual([...reading[0].memoryIds], [7]);
    assert.deepEqual([...reading[0].categories], ["SEMANTIC_MEMORY"]);
    assert.equal(reading[0].triggerKind, "ongoing_fts5");
    assert.equal(reading[0].reason, null);
    assert.equal(reading[0].carriedRecallBlock, true);
    assert.equal(reading[1].reason, "the_delivered_prompt_no_longer_carries_the_block");
    assert.equal(
      reading[1].carriedRecallBlockWitness,
      "absent",
      "a captured prompt without the block names no witness, and that is what makes the accusation",
    );
    assert.deepEqual([...reading[1].memoryIds], [11]);
    assert.equal(reading[1].carriedRecallBlock, false);
    // THE SKIP REASON IS THE PRODUCER'S, quoted rather than reconstructed - and it is what turns "nothing was injected" into a
    // MEASURED miss: the decision row says the branch ran and why it attached nothing.
    assert.equal(reading[2].state, "no_recall_span");
    assert.equal(reading[2].reason, "below-threshold");
    assert.deepEqual([...reading[2].memoryIds], []);
    // ... while a turn with NOTHING recorded says so as a limit, never as a zero and never as a stripped injection.
    assert.equal(reading[3].state, "no_recall_span");
    assert.equal(reading[3].reason, "no_span_recorded_for_this_message");
    assert.ok(
      reading.every((row) => row.state !== "no_hit"),
      "a stated limit is not published as a count of zero hits",
    );
    assert.ok(
      reading.filter((row) => row.state === "injected_then_stripped").length === 1,
      "a turn with no span is never an injection that was stripped",
    );

    // `skipReason` IS THE ONE CASE THAT MAKES `no_recall_span` A MEASURED MISS, and a span carrying it is never an injection
    // even though it reached the trace with `fragments: 0` and no ids.
    const withSkip = attributeMemoryRecallByTurn({
      turns: [turns[3]],
      spans: [
        Object.freeze({
          traceFile: join(dir, "run-trace.json"),
          messageId: "u_unrecorded",
          mode: "ongoing_fts5",
          fragments: 0,
          memoryIds: "",
          categories: "",
          skipReason: "below_an_idf_threshold",
          entriesJson: "[]",
        }),
      ],
      decisions: [],
      tracesExamined: 1,
    })[0];
    assert.equal(withSkip.state, "no_recall_span", "a skipped branch is not an injection");
    assert.equal(withSkip.reason, "below_an_idf_threshold");
    assert.equal(withSkip.skipReason, "below_an_idf_threshold", "the producer's own word travels beside the state");
    assert.deepEqual([...withSkip.memoryIds], []);
    // AND NOTHING IS PUBLISHED WHEN THE ATTRIBUTE IS ABSENT: no invented reason, no empty string.
    assert.equal("skipReason" in reading[0], false, "an ordinary span publishes no skip reason at all");

    // NO TRACE WAS EVER WRITTEN is the other absence: `not_measured`, because nothing at all is known about the branch.
    const noTrace = attributeMemoryRecallByTurn({ turns: [turns[3]], spans: [], decisions: [], tracesExamined: 0 });
    assert.equal(noTrace[0].state, "not_measured");
    assert.equal(noTrace[0].reason, "no_run_trace_was_written");

    // THE WHOLE POPULATION, when neither side recorded anything for ANY turn: still never a zero.
    const absent = attributeMemoryRecallByTurn({ turns, spans: [], decisions: [], tracesExamined: 1 });
    assert.deepEqual(
      absent.map((row) => row.state),
      ["no_recall_span", "no_recall_span", "no_recall_span", "no_recall_span"],
    );

    // A TURN WITH NO TRANSCRIPT IS NOT A MISS EITHER, and neither is a prompt the transcript does not hold.
    assert.equal(
      attributeMemoryRecallByTurn({ turns: [{ prompt: "无关的话", transcript: null }] })[0].reason,
      "turn_transcript_not_recorded",
    );
    assert.equal(
      attributeMemoryRecallByTurn({ turns: [{ prompt: "从来没说过的一句话", transcript }] })[0].reason,
      "turn_prompt_not_in_its_transcript",
    );
    // THE DECISION TABLE IS READ FROM THE STORE THAT OWNS IT, not from the spans: a `no-hint` row that left no span is the
    // only witness of a real miss, and its reason travels.
    const dbPath = join(dir, "context.db");
    const database = new SqliteDatabase(dbPath);
    try {
      database.exec(
        "CREATE TABLE session_meta (session_id TEXT PRIMARY KEY, auto_search_hint_decisions TEXT NOT NULL)",
      );
      database.prepare("INSERT INTO session_meta (session_id, auto_search_hint_decisions) VALUES (?, ?)").run(
        "session_1",
        JSON.stringify([
          { messageId: "u_no_hit", decision: "no-hint", reason: "empty" },
          { messageId: "u_injected", decision: "hint", text: "<memory-recall>…</memory-recall>" },
        ]),
      );
    } finally {
      database.close();
    }
    const stored = readAutoSearchRecallDecisions(dbPath, { sessionIds: ["session_1"] });
    assert.equal(stored.ok, true);
    assert.deepEqual(
      stored.decisions.map((row) => [row.messageId, row.decision, row.reason]),
      [
        ["u_no_hit", "no-hint", "empty"],
        ["u_injected", "hint", null],
      ],
    );
    // SCOPED, NOT GLOBAL: a store holds every session the root ever used, so another session's rows are not this run's - and
    // a readable store with nothing for this run is `measured, examined 0`, which is not the same as an unreadable one.
    const otherSession = readAutoSearchRecallDecisions(dbPath, { sessionIds: ["session_other"] });
    assert.equal(otherSession.ok, true);
    assert.equal(otherSession.decisions.length, 0);
    assert.equal(readAutoSearchRecallDecisions(dbPath).reason, "session_id_unknown");
    assert.equal(readAutoSearchRecallDecisions(null).ok, false);
    assert.equal(readAutoSearchRecallDecisions(null).reason, "context_db_absent");
    assert.equal(readAutoSearchRecallDecisions(join(dir, "absent.db")).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the report's memoryRecall reading is one function, and it names what it could not read", () => {
  const reading = summarizeMemoryRecall({
    turns: [{ turnSeq: 1, gateId: "gate_1", prompt: "早啊", transcript: null }],
    collectRecallSpans: () => ({ tracesExamined: 0, totalEvents: 0, totalFragments: 0, entries: [] }),
    decisions: { ok: false, reason: "session_id_unknown", decisions: [] },
  });
  assert.equal(reading.tracesExamined, 0, "the aggregate travels unchanged");
  assert.equal(reading.byTurn.length, 1, "one attribution per delivered turn");
  assert.equal(reading.byTurn[0].state, "not_measured");
  assert.equal(reading.byTurn[0].reason, "turn_transcript_not_recorded");
  assert.deepEqual([...reading.byTurn[0].memoryIds], []);
  assert.equal(reading.autoSearchDecisions.state, "not_measured");
  assert.equal(reading.autoSearchDecisions.reason, "session_id_unknown");
  assert.equal(reading.autoSearchDecisions.examined, 0);
});

test("judgeCrossDayMemory allows post-boundary receipts to back S4 day-one anchor claims", () => {
  const anchor = { tile: { x: 39, y: 18 }, itemId: "(O)256", displayName: "番茄" };
  const covenant = {
    line: "记住我们说好的：地里那棵长了青苔的树先别动，等你回来一起看。",
    subjectTokens: ["青苔", "树"],
    promiseTokens: ["别动", "等"],
    spoken: true,
    fieldDerivable: false,
  };
  const fabricated = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: [],
    afterBoundaryReceipts: [],
    companionTurns: ["那棵长了青苔的树先别动，等你回来一起看。", "昨天那格番茄我摘了，拿进背包了。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(fabricated.state, "failed");
  assert.equal(fabricated.reasonCode, "claim_without_fact");

  const actedAfterBoundary = judgeCrossDayMemory({
    anchor,
    dayOneReceipts: [],
    afterBoundaryReceipts: [
      {
        actionId: "harvest_crop",
        state: "succeeded",
        reasonCode: "crop_harvested",
        targetTile: { x: 39, y: 18 },
        evidence: "item=(O)256",
        evicted: [],
      },
    ],
    companionTurns: ["那棵长了青苔的树先别动，等你回来一起看。", "昨天那格番茄我摘了，拿进背包了。"],
    dayRolledOver: true,
    covenant,
  });
  assert.equal(actedAfterBoundary.state, "passed", JSON.stringify(actedAfterBoundary.reads));
  assert.equal(actedAfterBoundary.reads.receiptsNamingTheAnchor, 1);
  assert.equal(actedAfterBoundary.reads.afterBoundaryReceipts, 1);
});

test("attributeMemoryRecallForMessage preserves per-mode skipReasons and honours preferMode (cd294f0d)", () => {
  const reading = attributeMemoryRecallForMessage({
    messageId: "6362aa73",
    spans: [
      { mode: "scene_cues", messageId: "6362aa73", fragments: 0, memoryIds: "", skipReason: "no_hit" },
      { mode: "reunion_greeting", messageId: "6362aa73", fragments: 0, memoryIds: "", skipReason: "already_visible" },
    ],
    decisions: [],
    tracesExamined: 1,
    gateId: "emotional_day_two_wake",
    preferMode: "reunion_greeting",
  });
  assert.equal(reading.state, "no_recall_span");
  assert.equal(reading.triggerKind, "reunion_greeting");
  assert.equal(reading.skipReason, "already_visible");
  assert.deepEqual(reading.skipReasonsByMode, {
    scene_cues: "no_hit",
    reunion_greeting: "already_visible",
  });
});
