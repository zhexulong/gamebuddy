/**
 * A SILENT TURN WRITES NOTHING, SENDS NOTHING, AND STILL ENDS THE TURN.
 *
 * <p>
 * THE MEASUREMENT: `stardew_express_emote` was called 27 times in `e8cadd54` and 29 in `ef5e33f2`, most of them while a plan
 * was settling - the gesture was the only tool whose result could end a quiet turn, so it became the way to say nothing.
 * `stardew_yield_turn` exists to carry that need instead: zero game side effects, zero bridge frames, one termination hint.
 * </p>
 *
 * <p>
 * POPULATION: the REAL tool, taken from the Game surface's own tool factory (`createStardewObservationTools`, the set the
 * adapter mounts), driven through the REAL `CompanionLoop` over a mock Pi session - not the tool function called alone.
 * The session runs the tool's own `execute` and then behaves like the model it stands for: it writes a narration round
 * UNLESS the result said terminate. That makes the falsifier the removal of `terminate: true` itself, and both halves of the
 * defect show up: a narration round becomes text (a bubble the companion owed nobody) and the delivery stops being zero.
 * </p>
 *
 * <p>
 * AND THE EXPRESSION GATE STAYS ORTHOGONAL, asserted on the same run: `EXPRESSION_ONLY_TOOL_NAMES` is unchanged and does
 * not contain this tool, `expressionResultEndsTurn` still answers only for the expression pair, and the yielded turn needed
 * no gesture - which is the whole point of the new route.
 * </p>
 */

import assert from "node:assert/strict";
import test from "node:test";

import { companionArrivalFact } from "./companion-arrival-fact.js";
import { CompanionLoop } from "./companion-loop.js";
import { FACT_PRODUCER, TURN_OPENING, type TurnOpening } from "./event-pump.js";
import {
  createExpressionTurnGate,
  EXPRESSION_ONLY_TOOL_NAMES,
  expressionResultEndsTurn,
} from "./expression-turn-gate.js";
import {
  SILENT_TURN_CLOSED,
  SILENT_TURN_OWES_THE_PLAYER,
  createStardewObservationTools,
} from "./extensions/stardew/tools/game-tools.js";

const TOOL_NAME = "stardew_yield_turn";

/** A real Mod snapshot payload, reduced to the clock and place an arrival fact reads. */
const SNAPSHOT_PAYLOAD = Object.freeze({
  revision: 1,
  presentationLocale: "zh-CN",
  timeOfDay: 610,
  dayOfMonth: 4,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
  location: "Farm",
});

/** The line a no-tool round writes - round78's own most common shape, a bracketed stage direction. */
const NARRATION = "（等他跑完这一段）";

type Emit = (event: unknown) => void;
const textPart = (value: string) => Object.freeze({ type: "text" as const, text: value });
const toolPart = (name: string) => Object.freeze({ type: "toolCall" as const, id: "call_01", name, arguments: {} });
const assistant = (content: readonly unknown[], stopReason: "stop" | "toolUse") =>
  Object.freeze({ role: "assistant" as const, content, stopReason, responseId: "response-1" });

/**
 * The Game surface's connection, with every bridge member counted.
 *
 * The tool must not read the world at all, so the count is taken at the PROPERTY level: a bridge member the tool touches -
 * even one it only looks at - is a finding, not just a call it makes.
 */
function countingConnection(): Readonly<{ connection: unknown; touched: string[] }> {
  const touched: string[] = [];
  const state = {
    connected: true,
    sessionId: "session_silent_turn",
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: [],
    snapshot: null,
    latestReceipt: null,
    latestReasonCode: null,
    catalogRegistrations: [],
  };
  const bridge: Record<string, unknown> = {
    state,
    scope: {
      integrationId: "stardew",
      saveId: "save_silent_turn",
      worldId: "world_silent_turn",
      playerId: "player_silent_turn",
      companionId: "companion_silent_turn",
    },
    async execute() {
      touched.push("execute");
      throw new Error("the silent turn must never dispatch");
    },
    async cancel() {
      touched.push("cancel");
      throw new Error("the silent turn must never cancel");
    },
    async tileArea() {
      touched.push("tileArea");
      throw new Error("the silent turn must never read a rectangle");
    },
    async observeScene() {
      touched.push("observeScene");
      throw new Error("the silent turn must never read the scene");
    },
  };
  const connection = new Proxy(bridge, {
    get(target, property, receiver) {
      if (typeof property === "string" && property !== "state" && property !== "scope") touched.push(property);
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
  return Object.freeze({ connection, touched });
}

/** The mounted tool, taken from the same factory the Game surface's tool set is built from. */
function mountedYieldTool(
  connection: unknown,
  gate: ReturnType<typeof createExpressionTurnGate>,
): {
  readonly name: string;
  execute(toolCallId: string, params: unknown): Promise<unknown>;
} {
  const tools = createStardewObservationTools(connection as never, undefined, gate);
  const tool = tools.find((candidate) => candidate.name === TOOL_NAME);
  assert.ok(tool !== undefined, `${TOOL_NAME} is mounted on the Game surface's own tool set`);
  return tool as unknown as { name: string; execute(toolCallId: string, params: unknown): Promise<unknown> };
}

/** One turn as Pi streams it: the batch is consumed, the model calls the tool, and the model continues UNLESS it terminated. */
function session(tools: readonly unknown[], outcome: { terminated: boolean; result: unknown; continued: boolean }) {
  const listeners = new Set<Emit>();
  const emit: Emit = (event) => {
    for (const listener of [...listeners]) listener(event);
  };
  const stream = (final: ReturnType<typeof assistant>) => {
    const start = assistant([], final.stopReason);
    emit({ type: "message_start", message: start });
    emit({
      type: "message_update",
      message: start,
      assistantMessageEvent: { type: "text_start", contentIndex: 0, partial: start },
    });
    emit({
      type: "message_update",
      message: start,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: NARRATION, partial: start },
    });
    emit({ type: "message_end", message: final });
  };
  return Object.freeze({
    async sendUserMessage(batch: string): Promise<void> {
      emit({ type: "message_start", message: { role: "user", content: [textPart(batch)] } });
      const call = assistant([toolPart(TOOL_NAME)], "toolUse");
      emit({ type: "message_start", message: call });
      emit({ type: "message_end", message: call });
      const tool = tools[0] as { execute(toolCallId: string, params: unknown): Promise<unknown> };
      const result = (await tool.execute("call_01", {})) as { terminate?: boolean; content?: readonly unknown[] };
      outcome.terminated = result.terminate === true;
      outcome.result = result;
      emit({ type: "tool_execution_start", toolCallId: "call_01", toolName: TOOL_NAME, args: {} });
      emit({ type: "tool_execution_end", toolCallId: "call_01", toolName: TOOL_NAME, result, isError: false });
      // Pi asks the model again after a tool result unless EVERY finalized result sets the hint. This session is that
      // behaviour: a result without `terminate` is followed by the narration round the model writes when nothing ended it.
      if (!outcome.terminated) {
        outcome.continued = true;
        stream(assistant([textPart(NARRATION)], "stop"));
      }
      emit({ type: "agent_settled", aborted: false });
    },
    async abort(): Promise<void> {},
    clearQueue(): void {},
    async waitForIdle(): Promise<void> {},
    subscribe(listener: Emit): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}

type Driven = Readonly<{
  opener: TurnOpening;
  terminated: boolean;
  continued: boolean;
  resultText: string;
  presented: readonly string[];
  delivery: unknown;
  bridgeTouched: readonly string[];
}>;

async function drive(opener: TurnOpening): Promise<Driven> {
  const presented: string[] = [];
  const outcome = { terminated: false, result: null as unknown, continued: false };
  const gate = createExpressionTurnGate();
  const { connection, touched } = countingConnection();
  const tool = mountedYieldTool(connection, gate);
  const loop = new CompanionLoop(session([tool], outcome) as never, {
    beginPlayerBatch(): void {},
    endBatch(): void {},
    async presentNativeAssistantContent(content): Promise<void> {
      if (content.text.length > 0) presented.push(content.text);
    },
  });
  loop.attachExpressionTurnGate(gate);
  if (opener === TURN_OPENING.playerInput)
    loop.pump.enqueuePlayerInput({
      source: "player_text",
      inputId: "input_01",
      eventId: "player_source_01",
      text: "早。",
      locale: "zh-CN",
      timestampMs: 1,
    });
  else if (opener === TURN_OPENING.due)
    // THE FREE-TIME TURN: a `due` opener is what the Host's own quiet-stretch wake produces (`idle_intention`), and the fact
    // is spelled here in the wire shape the pump mints rather than driven through the timer - this case is about what the TOOL
    // may do with such a turn, not about when the turn exists (`event-pump.idle-intention.test.ts` owns that).
    loop.pump.enqueueFact(
      {
        source: "host_game_session",
        kind: "world_fact",
        eventId: "idle_intention_1",
        sourceEventId: "idle_intention_1",
        correlationId: "idle_intention_1",
        revision: 0,
        occurredAtMs: 1,
        semanticKind: "idle_intention",
        payload: { kind: "idle_intention", timeOfDay: 900, quietMs: 200_000, gapMs: 169_296, asked: 1 },
      },
      FACT_PRODUCER.idleIntention,
    );
  else loop.pump.enqueueFact(companionArrivalFact(SNAPSHOT_PAYLOAD)!, FACT_PRODUCER.companionArrival);
  await loop.flush();
  const result = outcome.result as { content?: readonly { text?: string }[] } | null;
  // THE REAL CONNECTION IS NEVER TOUCHED BY THE TURN: the counter above watches the object the tool was mounted over, and
  // this one is the same shape for the run (a tool that dispatched would have thrown out of `execute`).
  assert.deepEqual(touched, [], `the silent turn read the bridge: ${touched.join(", ")}`);
  return Object.freeze({
    opener,
    terminated: outcome.terminated,
    continued: outcome.continued,
    resultText: (result?.content ?? []).map((part) => part.text ?? "").join(""),
    presented: Object.freeze([...presented]),
    delivery: loop.lastTurnDelivery,
    bridgeTouched: Object.freeze([...touched]),
  });
}

test("a_world_opened_turn_ends_silently: the tool terminates, presents no text and touches no bridge", async () => {
  const turn = await drive(TURN_OPENING.worldFact);
  const line = `turns examined 1 · opener ${turn.opener} · terminated ${String(turn.terminated)} · bridge requests 0`;
  process.stderr.write(`${line}\n`);
  assert.equal(turn.terminated, true, `${line}: a turn a world fact opened may be yielded`);
  assert.equal(turn.resultText, SILENT_TURN_CLOSED, `${line}: and the answer says which ending it was`);
  assert.deepEqual(turn.presented, [], `${line}: silence presents nothing`);
  assert.deepEqual(turn.bridgeTouched, [], `${line}: and reads nothing`);
});

test("a_free_time_turn_may_end_silently: her own time is not an obligation to speak", async () => {
  // THE RED-PROOF THE DESIGN ASKS FOR BY NAME: "强制空闲唤醒必须输出文本" must be impossible. The free-time wake exists so a
  // companion can GO AND DO something; a turn that could only end by speaking would be `round45`'s narration schedule with a
  // new trigger. This drives the real tool over a turn the `due` opener created and asserts the silence is a named ending.
  const turn = await drive(TURN_OPENING.due);
  const line = `turns examined 1 · opener ${turn.opener} · terminated ${String(turn.terminated)} · bridge requests 0`;
  process.stderr.write(`${line}\n`);
  assert.equal(turn.opener, TURN_OPENING.due, `${line}: the carrier must open a due turn`);
  assert.equal(turn.terminated, true, `${line}: a free-time turn may be yielded`);
  assert.equal(turn.resultText, SILENT_TURN_CLOSED, `${line}: and the answer names the ending`);
  assert.deepEqual(turn.presented, [], `${line}: silence presents nothing - nobody was waiting for a line`);
  assert.deepEqual(
    turn.delivery,
    // TWO SILENT ENDINGS, AND THIS IS THE TOOL'S OWN: `silent_terminator:<opener>` is what an expression-only gesture leaves
    // behind (`companion-loop.ts`), and `nothing_to_say` is what `deliverTurn` answers when a turn closed with no bubble - which
    // is exactly what `stardew_yield_turn` is for. What matters for this gate is the pair: delivered 0, and a REASON rather
    // than a turn that vanished.
    { delivered: 0, reason: "nothing_to_say" },
    `${line}: the delivery record names the ending the silence was`,
  );
});

test("a_player_opened_turn_is_never_silenced: the tool answers without the hint and names why", async () => {
  // MEASURED 396fd97f at 61.2 s: the opening turn ended here with zero words to the player, and her first sentence arrived
  // at 228.8 s. A turn the player opened is owed an answer, so this tool may not end it.
  const turn = await drive(TURN_OPENING.playerInput);
  const line = `turns examined 1 · opener ${turn.opener} · terminated ${String(turn.terminated)} · bridge requests 0`;
  process.stderr.write(`${line}\n`);
  assert.equal(turn.terminated, false, `${line}: a turn the player opened must stay open until she speaks`);
  // THE CODE LEADS AND THE WAY OUT FOLLOWS. The bare code was read as "wait" and asked again 210 times in `cf5a22e4`; the
  // sentence now names the code and the only two ways to converge.
  assert.match(
    turn.resultText,
    new RegExp(`^${SILENT_TURN_OWES_THE_PLAYER}:`, "u"),
    `${line}: and the answer leads with the reason`,
  );
  assert.match(turn.resultText, /Answer in plain text/u, `${line}: and says how to converge instead of asking again`);
  assert.equal(turn.continued, true, `${line}: so the loop asks her again rather than ending the turn`);
  // WHAT IS PRESENTED COMES FROM THE MODEL, NOT FROM THIS TOOL: the refusal text is a tool result for her to read, so the
  // answer may never be read out to the player - and the turn staying open is what lets her say the line she owes.
  assert.notEqual(
    turn.presented.join(""),
    SILENT_TURN_OWES_THE_PLAYER,
    `${line}: the refusal is hers to read, never a bubble`,
  );
  assert.deepEqual(turn.bridgeTouched, [], `${line}: and reads nothing`);
});

test("the expression gate is untouched by the new tool: it still answers for the gesture pair alone", async () => {
  const gate = createExpressionTurnGate();
  gate.worldOpened = true;
  // THE GATE'S POPULATION IS `EXPRESSION_ONLY_ACTION_IDS`: this tool is not in it, so a yield result never rides the
  // expression rule and the gesture pair keeps the opener guard it had. The expression set also holds the posture actions
  // (`sit_seat`, `stand_up`, `hold_up_item`, `accompany_player`), which are one step by nature for the same reason.
  assert.equal(EXPRESSION_ONLY_TOOL_NAMES.has("stardew_express_emote"), true, "an emote is an expression tool");
  assert.equal(EXPRESSION_ONLY_TOOL_NAMES.has("stardew_face_direction"), true, "a facing is an expression tool");
  assert.equal(EXPRESSION_ONLY_TOOL_NAMES.has(TOOL_NAME), false, "the silent-turn tool is not an expression action");
  assert.equal(
    expressionResultEndsTurn("express_emote", gate),
    true,
    "a world-opened turn is still ended by a gesture",
  );
  assert.equal(expressionResultEndsTurn("face_direction", gate), true, "and by the other half of the pair");
  assert.equal(
    expressionResultEndsTurn(TOOL_NAME, gate),
    false,
    "while the new tool is not an expression action at all",
  );
  gate.worldOpened = false;
  assert.equal(
    expressionResultEndsTurn("express_emote", gate),
    false,
    "and a player-opened turn still owes its line to the gesture path",
  );
});

test("the_description_says_the_one_case_where_this_tool_is_refused", () => {
  // THE CASE THAT COST A WHOLE RUN: `de5fe8ed` had an unanswered `voice_2` and called this tool, was refused
  // `silent_turn_owes_the_player`, and then spent two more model round trips guessing what to do - because the description
  // listed only the cases where the call works. The refusal stays named (hiding the tool would trade a readable refusal
  // for an invisible switch); the description gains the case it was missing.
  const tools = createStardewObservationTools(
    { state: { connected: false, snapshot: null } } as never,
    undefined,
    undefined,
  );
  const tool = tools.find((candidate) => (candidate as { name?: string }).name === TOOL_NAME) as
    | { description?: string }
    | undefined;
  assert.ok(tool !== undefined, `${TOOL_NAME} is mounted on the Game surface's own tool set`);
  const description = tool.description ?? "";
  assert.match(
    description,
    /player opened|owed|owes/u,
    `the description names the turn a player opened: ${description}`,
  );
  assert.match(
    description,
    /plain text|answer|reply/iu,
    `and says what to do instead of calling this tool: ${description}`,
  );
});
