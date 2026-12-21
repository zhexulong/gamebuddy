import assert from "node:assert/strict";
import test from "node:test";
import { createCompanionInterruption } from "./companion-interruption.js";
import { CompanionLoop } from "./companion-loop.js";
import { MAX_PENDING_RECEIPTS, MAX_PENDING_SEMANTIC_EVENTS, type WorldFact } from "./event-pump.js";
import {
  CompanionHostService,
  createGamePresentationAdmissionProvider,
  GameTurnLineageTracker,
  MAX_NATIVE_PRESENTATION_TURN_BYTES,
} from "./host-service.js";

function reducedSession(sendUserMessage: (text: string) => Promise<void> | void) {
  return { sendUserMessage, async abort() {}, clearQueue() {}, async waitForIdle() {} };
}

function eventHarness() {
  let factListener: ((fact: WorldFact) => void) | undefined;
  let lifecycleListener: ((event: { state: "disconnected"; reasonCode: string }) => void) | undefined;
  return {
    events: {
      onFact(next: (fact: WorldFact) => void) {
        factListener = next;
        return () => {
          factListener = undefined;
        };
      },
      onLifecycle(next: (event: { state: "disconnected"; reasonCode: string }) => void) {
        lifecycleListener = next;
        return () => {
          lifecycleListener = undefined;
        };
      },
    },
    emit(fact: WorldFact) {
      factListener?.(fact);
    },
    disconnect(reasonCode = "adapter_closed") {
      lifecycleListener?.({ state: "disconnected", reasonCode });
    },
  };
}

function fakeLoop() {
  const facts: unknown[] = [];
  const inputs: unknown[] = [];
  let flushes = 0;
  return {
    loop: {
      pump: {
        pendingCount: 0,
        enqueueFact(fact: unknown) {
          facts.push(fact);
        },
        enqueuePlayerInput(input: unknown) {
          inputs.push(input);
        },
      },
      async flush() {
        flushes++;
      },
    },
    facts,
    inputs,
    get flushes() {
      return flushes;
    },
  };
}

const snapshot = (revision: number): WorldFact => ({
  source: "arcade_adapter",
  kind: "snapshot",
  eventId: `snapshot_${revision}`,
  occurredAtMs: Date.now(),
  correlationId: `snapshot_${revision}`,
  revision,
  payload: { revision, zone: "alpha" },
});

/** The provider's own words for a saturated cell, in the shape pi's `formatProviderError` produces. */
const SATURATED_CELL =
  '429: {"type":"server_error","message":"Upstream request failed: [prefill_cap_refused] the cell is at capacity; retry shortly (after 30 s)"}';

/**
 * A Host whose provider answers however `next` says.
 *
 * `flushes` is counted SEPARATELY from the notices a player sees, because the whole defect was that the first number
 * could be non-zero while the second was zero for twelve minutes.
 */
function providerLoop(next: () => "ok" | "rate_limited" | "credential_rejected", order: string[]) {
  let flushes = 0;
  return {
    pump: { pendingCount: 0, enqueueFact() {}, enqueuePlayerInput() {} },
    async flush() {
      flushes += 1;
      order.push("provider.request");
      const mode = next();
      if (mode === "rate_limited") throw new Error(SATURATED_CELL);
      if (mode === "credential_rejected") throw new Error("401: Incorrect API key provided.");
    },
    get flushes() {
      return flushes;
    },
  };
}

test("Stardew authenticated typed player input and stop facts map to Host ingress", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const loop = { ...harness.loop, async abortAndClear() {} };
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(
    loop as never,
    adapter.events,
    undefined,
    interruption,
    async () => undefined,
    async () => undefined,
  );
  service.attachVoiceStopper(async () => undefined);
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: "input_fact",
    revision: 1,
    payload: {
      kind: "player_input",
      playerControl: {
        kind: "player_input",
        controlId: "input_1",
        sourceEventId: "source_1",
        text: "Go mine.",
        locale: "en-US",
        issuerPlayerId: "host",
      },
    },
  });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(harness.inputs.length, 1);
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: "stop_fact",
    revision: 2,
    payload: {
      kind: "stop_all",
      playerControl: {
        kind: "stop_all",
        controlId: "stop_1",
        sourceEventId: "source_2",
        locale: "en-US",
        issuerPlayerId: "host",
      },
    },
  });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(harness.inputs.length, 1);
  service.close();
});

test("authenticated Stardew STOP presents fixed locale-aware system copy after cancellation settles", async () => {
  const adapter = eventHarness();
  const loop = { ...fakeLoop().loop, async abortAndClear() {} };
  const service = new CompanionHostService(
    loop as never,
    adapter.events,
    undefined,
    createCompanionInterruption(),
    async () => undefined,
    async () => undefined,
  );
  const notices: unknown[] = [];
  service.attachVoiceStopper(async () => undefined);
  service.attachSystemNoticePresenter(async (notice, noticeId) => {
    notices.push({ notice, noticeId });
  }, "zh-CN");
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: "stop_notice_active",
    revision: 1,
    payload: {
      kind: "stop_all",
      playerControl: {
        kind: "stop_all",
        controlId: "stop_notice_active",
        sourceEventId: "source_notice_active",
        locale: "en-US",
        issuerPlayerId: "host",
      },
    },
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(notices, [
    {
      noticeId: "stop_notice_active",
      notice: {
        key: "system.stop.no_active_turn",
        locale: "zh-CN",
        text: "当前没有正在生成的回复。",
      },
    },
  ]);
  service.close();
});

test("STOP presents the active outcome and isolates a failed native notice presenter", async () => {
  const createService = () => {
    const adapter = eventHarness();
    const service = new CompanionHostService(
      { ...fakeLoop().loop, async abortAndClear() {} } as never,
      adapter.events,
      undefined,
      createCompanionInterruption(),
      async () => undefined,
      async () => undefined,
    );
    service.attachVoiceStopper(async () => undefined);
    return service;
  };

  const active = createService();
  const activeNotices: unknown[] = [];
  active.attachSystemNoticePresenter(async (notice, noticeId) => {
    activeNotices.push({ notice, noticeId });
  }, "en-US");
  active.beginPlayerBatch("batch_active_notice");
  const activeStop = active.stopAll({
    stopId: "stop_active_notice",
    sourceEventId: "source_active_notice",
    reasonCode: "player_stop_all",
  });
  assert.equal(activeStop.outcome, "active_turn_cancelled");
  await activeStop.settled;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(activeNotices, [
    {
      noticeId: "stop_active_notice",
      notice: {
        key: "system.stop.active_turn_cancelled",
        locale: "en-US",
        text: "Generation stopped.",
      },
    },
  ]);
  active.close();

  const idle = createService();
  idle.attachSystemNoticePresenter(async () => {
    throw new Error("native_notice_unavailable");
  }, "en-US");
  const idleStop = idle.stopAll({
    stopId: "stop_idle_notice",
    sourceEventId: "source_idle_notice",
    reasonCode: "player_stop_all",
  });
  assert.equal(idleStop.outcome, "no_active_turn");
  await idleStop.settled;
  await new Promise<void>((resolve) => setImmediate(resolve));
  idle.close();
});

test("Stardew native player input admits Chinese text without changing its typed ingress", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: "input_fact_zh",
    revision: 1,
    payload: {
      kind: "player_input",
      playerControl: {
        kind: "player_input",
        controlId: "input_zh_1",
        sourceEventId: "source_zh_1",
        text: "你好",
        locale: "zh-CN",
        issuerPlayerId: "host",
      },
    },
  });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.deepEqual(harness.inputs, [
    {
      source: "player_text",
      inputId: "source_zh_1",
      eventId: "source_zh_1",
      text: "你好",
      locale: "zh-CN",
      timestampMs:
        harness.inputs[0] && typeof harness.inputs[0] === "object"
          ? (harness.inputs[0] as { timestampMs: unknown }).timestampMs
          : undefined,
    },
  ]);
  service.close();
});

test("Stardew control facts cannot throw from an adapter callback before STOP authority mounts", () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  new CompanionHostService(harness.loop as never, adapter.events);
  assert.doesNotThrow(() =>
    adapter.emit({
      source: "stardew_mod",
      kind: "semantic_event",
      correlationId: "stop_before_mount",
      revision: 1,
      payload: {
        kind: "player_control",
        playerControl: { kind: "stop", controlId: "stop_1", sourceEventId: "source_1", locale: "en-US" },
      },
    }),
  );
});

test("Host service forwards adapter-labelled facts as ordinary coalesced Agent turns", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  adapter.emit(snapshot(7));
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  // The adapter's observation, then the same snapshot re-stated for the turn about to be composed: state is
  // not a delta, so every turn is handed the world as it stands (`#restateWorldSnapshot`).
  assert.deepEqual(
    harness.facts.map((fact) => (fact as { kind?: string }).kind),
    ["snapshot", "snapshot"],
  );
  assert.equal(harness.flushes, 1);
  service.close();
  adapter.emit(snapshot(8));
  assert.equal(harness.facts.length, 2);
});

test("Host service does not microtask-spin on a held snapshot after its initial coalescing flush", async () => {
  const adapter = eventHarness();
  let flushes = 0;
  const loop = new CompanionLoop(reducedSession(async () => undefined) as never);
  const originalFlush = loop.flush.bind(loop);
  loop.flush = async () => {
    flushes++;
    return await originalFlush();
  };
  const service = new CompanionHostService(loop, adapter.events);
  adapter.emit(snapshot(7));
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(flushes, 1);
  assert.equal(loop.pump.hasPendingDelivery, false);
  service.close();
});

test("Host service schedules a second turn for a triggering fact received during an in-flight turn", async () => {
  const adapter = eventHarness();
  let releaseFirst: (() => void) | undefined;
  let flushes = 0;
  let pending = 0;
  const facts: unknown[] = [];
  const loop = {
    pump: {
      get pendingCount() {
        return pending;
      },
      get hasPendingDelivery() {
        return pending > 0;
      },
      enqueueFact(fact: unknown) {
        facts.push(fact);
        pending++;
      },
      enqueuePlayerInput() {},
    },
    async flush() {
      flushes++;
      pending--;
      if (flushes === 1)
        await new Promise<void>((resolvePromise) => {
          releaseFirst = resolvePromise;
        });
    },
  };
  const service = new CompanionHostService(loop as never, adapter.events);
  adapter.emit({ ...snapshot(7), kind: "semantic_event", correlationId: "trigger_7" });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  adapter.emit({ ...snapshot(8), kind: "semantic_event", correlationId: "trigger_8" });
  releaseFirst?.();
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
  assert.equal(facts.length, 2);
  assert.equal(flushes, 2);
  service.close();
});

test("a stopped-plan receipt steers the turn that is already running, instead of waiting it out", async () => {
  const adapter = eventHarness();
  const texts: string[] = [];
  const loop = new CompanionLoop(
    reducedSession(async (text: string) => {
      texts.push(text);
    }) as never,
  );
  // A turn is genuinely in flight: the loop's own flush does not return until released.
  let releaseFirst: () => void = () => undefined;
  let flushes = 0;
  const originalFlush = loop.flush.bind(loop);
  loop.flush = async () => {
    flushes++;
    await new Promise<void>((resolvePromise) => {
      releaseFirst = resolvePromise;
    });
    return await originalFlush();
  };
  const service = new CompanionHostService(loop, adapter.events);
  adapter.emit(snapshot(7));
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(flushes, 1, "a turn is running");
  assert.deepEqual(texts, [], "and it has not spoken yet");

  // The step the turn is thinking about is refused by the Mod. Nothing else is waiting.
  adapter.emit({
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: "receipt_refused",
    correlationId: "receipt_refused",
    revision: 2,
    executionId: "exec_refused",
    payload: {
      state: "rejected",
      actionId: "navigate_to_destination",
      reasonCode: "destination_unreachable",
      evidence: { detail: "topology=unreachable" },
    },
  } as WorldFact);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));

  // THE DEFECT THIS REPLACES: `hasExpiringFact` recognises only the world's clock, so this steer never happened and the
  // refusal waited for the rest of the turn (26 s measured in `round66`).
  assert.equal(texts.length, 1, "she is told while the turn is still running");
  assert.match(texts[0] ?? "", /destination_unreachable/u, "and the Mod's own reason reaches her");

  releaseFirst();
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));
  service.close();
});

test("with no turn running a stopped-plan receipt is delivered as that turn's own content", async () => {
  const adapter = eventHarness();
  const texts: string[] = [];
  const loop = new CompanionLoop(
    reducedSession(async (text: string) => {
      texts.push(text);
    }) as never,
  );
  let steers = 0;
  const originalSteer = loop.steer.bind(loop);
  loop.steer = async () => {
    steers++;
    return await originalSteer();
  };
  const service = new CompanionHostService(loop, adapter.events);
  // THE RECEIPT CARRIES NO EVENT IDENTITY, so a turn opened on it alone attaches no projection (`round66`: twelve
  // such turns, not one of the words visible). It waits - `not_owed: no_surface_for` - and the next fact the surface
  // CAN show states it, which is the pump's own recorded rule (`event-pump.test.ts`, "a blocked terminal receipt is
  // carried, and the next turn that can present states it"). The day-start below is that fact.
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    eventId: "day_started_7",
    sourceEventId: "day_started_7",
    correlationId: "day_started_7",
    occurredAtMs: Date.now(),
    semanticKind: "day_started",
    revision: 1,
    payload: { day: 7 },
  } as never);
  adapter.emit({
    source: "stardew_mod",
    kind: "execution_receipt",
    eventId: "receipt_failed",
    correlationId: "receipt_failed",
    revision: 2,
    executionId: "exec_failed",
    payload: { state: "failed", actionId: "navigate_to_destination", reasonCode: "native_path_ended" },
  } as WorldFact);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 10));

  // A preempting fact must never be a way to OPEN a turn: the day-start opens it, and the receipt is delivered into
  // the turn that is already running - one steer, not a second turn.
  assert.equal(steers, 1, "the receipt steers the turn the surface opened");
  assert.equal(texts.length, 1, "one turn, opened by the fact the surface can show");
  assert.match(texts[0] ?? "", /native_path_ended/u, "and it states the receipt, as that turn's own content");
  service.close();
});

/**
 * THE INTERLACING MATRIX the status channel has to survive. Each case is an order a live run actually produced, not a
 * hypothetical: a second failure of one class (green dot over a refusing provider), STOP arriving while a turn is in
 * flight (the cancelled turn must not repaint over the new epoch), and a second turn starting before the first settles.
 *
 * <p>
 * These are asserted as SEQUENCES of published states, because the defect is never a single publish - it is which publish is
 * last. `gates/product/check-status-publication-integrity.mjs` forbids the shape that made the first case possible (a
 * status published from a `finally`); this covers the orders that shape produced.
 * </p>
 */
/**
 * ATTACHING SAYS SOMETHING. Before this, the first status the Host ever published was `waiting_model` immediately before the
 * model's first request - so a session that attached and then sat still left the capsule on the Mod's own inference, which is
 * the same amber it shows while a model is being waited for.
 */
/**
 * AN UNCLASSIFIED FAILURE IS STILL A WAIT: the capsule may not keep claiming work while the Host backs off.
 *
 * <p>
 * MEASURED BY REVIEW 2026-12-06: `#flushTurn` publishes `thinking` on entry and only its success/terminated paths publish
 * anything else, so a transport hiccup pi did not classify left the capsule on `thinking` for the whole retry ladder - with
 * the heartbeat renewing it. The state has to say what the player is actually waiting for.
 * </p>
 */
test("a transport failure the classifier does not name settles the capsule into waiting, not busy", async () => {
  const adapter = eventHarness();
  const states: string[] = [];
  let fail = true;
  const loop = {
    pump: { pendingCount: 0, enqueueFact() {}, enqueuePlayerInput() {} },
    async flush() {
      // AN EMPTY MESSAGE IS THE ONE THE CLASSIFIER CANNOT NAME: `classifyProviderFailure` returns undefined for it and the Host
      // falls into its bounded retry ladder instead of the provider-failure path. (A named transport message would classify as
      // `endpoint_unreachable`, which publishes its own red line and is covered elsewhere.)
      if (fail) throw new Error("");
    },
    async abortAndClear() {},
  };
  const service = new CompanionHostService(loop as never, adapter.events);
  service.attachCompanionStatusPresenter((status) => {
    states.push(status.state);
    return true;
  });

  adapter.emit(snapshot(11));
  await new Promise<void>((resolve) => setTimeout(resolve, 30));

  assert.ok(states.includes("thinking"), `the turn announced itself first: ${JSON.stringify(states)}`);
  assert.equal(
    states.at(-1),
    "waiting_model",
    `an unclassified failure is a wait for the provider, not ongoing work: ${JSON.stringify(states)}`,
  );

  fail = false;
  service.close();
});

/**
 * A PUSH THE TRANSPORT REFUSED DID NOT HAPPEN.
 *
 * <p>
 * MEASURED BY REVIEW 2026-12-06: the presenter returns `bridge.pushCompanionStatus(...)` and `#sendCompanionStatus` ignored the
 * result while still recording the state for dedupe - so one refused push of `provider_error` (no pipe yet) suppressed that
 * red line for the rest of the session, and the player kept the previous colour.
 * </p>
 */
test("a refused push is retried instead of being deduplicated away", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  const accepted: string[] = [];
  const refused: string[] = [];
  let accepting = false;
  service.attachCompanionStatusPresenter((status) => {
    if (accepting) accepted.push(status.state);
    else refused.push(status.state);
    return accepting;
  });

  // THE ATTACH BOUNDARY PUBLISHES ONCE (the between-turns state), and the transport refuses it.
  service.acceptInitialFacts([snapshot(1)]);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  assert.ok(refused.includes("idle"), `the attach state was refused by the transport: ${JSON.stringify(refused)}`);
  assert.deepEqual(accepted, [], "and nothing was recorded as delivered");

  // THE SAME STATE, WITH NO OTHER STATE IN BETWEEN. A recorded refusal would make this a no-op; a delivery that never
  // happened leaves the recorded state older, so the retry is allowed. This is the whole property: the dedupe compares
  // against what the PLAYER saw, not against what this class tried to say.
  accepting = true;
  service.acceptInitialFacts([]);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(accepted, ["idle"], `the retry reaches the player: ${JSON.stringify(accepted)}`);
  service.close();
});

test("a presenter installed after a steady state re-sends it, because a steady state has no heartbeat", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);

  service.acceptInitialFacts([snapshot(1)]);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));

  const late: string[] = [];
  service.attachCompanionStatusPresenter((status) => {
    late.push(status.state);
    return true;
  });
  assert.deepEqual(late, ["idle"], "the state the run already wanted is delivered to the surface that just arrived");
  service.close();
});

test("attaching publishes the between-turns state before any turn runs", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  const states: string[] = [];
  service.attachCompanionStatusPresenter((status) => {
    states.push(status.state);
    return true;
  });

  service.acceptInitialFacts([snapshot(1)]);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));

  assert.equal(states[0], "idle", `attach is the starting point, before any turn: ${JSON.stringify(states)}`);
  service.close();
});

test("a STOP that lands mid-turn cannot be repainted by the turn it cancelled", async () => {
  const adapter = eventHarness();
  let release: (() => void) | undefined;
  const loop = {
    pump: { pendingCount: 0, enqueueFact() {}, enqueuePlayerInput() {} },
    async flush() {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    async abortAndClear() {},
  };
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(
    loop as never,
    adapter.events,
    undefined,
    interruption,
    async () => undefined,
    async () => undefined,
  );
  const states: string[] = [];
  service.attachCompanionStatusPresenter((status) => {
    states.push(status.state);
    return true;
  });
  service.attachVoiceStopper(async () => undefined);

  const turn = service.acceptPlayerInput({ sourceEventId: "source_preempt", text: "去农场看看。", locale: "zh-CN" });
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  assert.ok(states.includes("thinking"), "the turn announced itself before the STOP");

  const stopped = service.stopAll({
    stopId: "stop_preempt",
    sourceEventId: "source_preempt_stop",
    reasonCode: "player_stop_all",
  });
  assert.equal(stopped.admission.accepted, true);
  release?.();
  await stopped.settled.catch(() => undefined);
  await turn.catch(() => undefined);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));

  // WHAT PREEMPTION OWES: the cancelled turn must not paint itself BUSY again on the way out (a late callback over the
  // new epoch), and it must end on a settled state. Settling to `idle` is the truthful ending - STOP cancelled the work, so
  // she is not doing anything now - which is why the invariant is about `busy`, not about `idle`.
  const afterStop = states.slice(states.lastIndexOf("thinking") + 1);
  assert.ok(
    !afterStop.includes("thinking") && !afterStop.includes("acting"),
    `a cancelled turn may not repaint itself as busy after its STOP: ${JSON.stringify(states)}`,
  );
  assert.ok(
    ["idle", "terminated", "provider_error"].includes(states.at(-1) ?? ""),
    `the session ends a preempted turn on a settled state: ${JSON.stringify(states)}`,
  );
  service.close();
});

test("two turns do not interleave their brackets: the second is not painted as the first's idle", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  const states: string[] = [];
  service.attachCompanionStatusPresenter((status) => {
    states.push(status.state);
    return true;
  });

  await service.acceptPlayerInput({ sourceEventId: "source_a", text: "第一句。", locale: "zh-CN" });
  const afterFirst = [...states];
  await service.acceptPlayerInput({ sourceEventId: "source_b", text: "第二句。", locale: "zh-CN" });

  assert.equal(afterFirst.at(-1), "idle", "the first turn settles to idle before the second begins");
  assert.ok(states.slice(afterFirst.length).includes("thinking"), "the second turn announces itself as busy again");
  assert.equal(states.at(-1), "idle");
  service.close();
});

test("a provider wait is legible: the run says it is waiting before its first request, then the provider's own words", async () => {
  const adapter = eventHarness();
  const order: string[] = [];
  const harness = providerLoop(() => "rate_limited", order);
  const service = new CompanionHostService(harness as never, adapter.events);
  const notices: { key: string; locale: string; text: string }[] = [];
  service.attachSystemNoticePresenter(async (notice) => {
    notices.push({ key: notice.key, locale: notice.locale, text: notice.text });
    order.push(`notice:${notice.key}`);
  }, "zh-CN");
  adapter.emit(snapshot(7));
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));

  // The ORDER is the claim: the player is told the run is waiting BEFORE the request that may hang, and told the
  // provider's own words when it refuses. Reversed, the line would arrive after a wait it never described.
  assert.deepEqual(order, ["notice:system.provider.waiting", "provider.request", "notice:system.provider.unavailable"]);
  assert.deepEqual(notices, [
    { key: "system.provider.waiting", locale: "zh-CN", text: "已连上游戏，正在等待模型服务…" },
    {
      key: "system.provider.unavailable",
      locale: "zh-CN",
      text: `模型服务暂时用不了：${SATURATED_CELL}`,
    },
  ]);
  // Unchanged: the class is still the machine-readable fact a verdict reads.
  assert.equal(service.lastProviderFailure, "rate_limited");
  service.close();
});

/**
 * THE LIGHT IS NOT THE MESSAGE, and a repeated outage must not turn green.
 *
 * <p>
 * Measured by review 2026-12-06: `#presentProviderFailure` returned early when the class was already announced, and it did
 * so BEFORE publishing `provider_error` - while `#flushTurn`'s finally had just published `idle`. So from the second
 * failure of the same class onward the capsule showed a green idle companion over a provider that was still refusing.
 * The notice is deduplicated because pi retries one refusal three times; the STATUS describes the present and cannot be.
 * </p>
 */
test("a provider that keeps failing keeps the capsule red, even though the line is said once", async () => {
  const adapter = eventHarness();
  const order: string[] = [];
  const harness = providerLoop(() => "rate_limited", order);
  const service = new CompanionHostService(harness as never, adapter.events);
  const states: string[] = [];
  service.attachCompanionStatusPresenter((status) => {
    states.push(status.state);
    return true;
  });
  service.attachSystemNoticePresenter(async () => undefined, "en-US");
  const attempt = async () => {
    adapter.emit(snapshot(7));
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  };

  await attempt();
  assert.equal(states.at(-1), "provider_error", "the first refusal is drawn as a refusal");
  await attempt();
  assert.equal(
    states.at(-1),
    "provider_error",
    `a second refusal of the same class is still a refusal, not idle: ${JSON.stringify(states)}`,
  );
  await attempt();
  assert.equal(states.at(-1), "provider_error", "and a third one too, for as long as it keeps refusing");

  service.close();
});

test("a repeated provider failure is said once, a different class is its own line, and a later outage is news again", async () => {
  const adapter = eventHarness();
  const order: string[] = [];
  let next: "ok" | "rate_limited" | "credential_rejected" = "rate_limited";
  const harness = providerLoop(() => next, order);
  const service = new CompanionHostService(harness as never, adapter.events);
  const texts: string[] = [];
  service.attachSystemNoticePresenter(async (notice) => {
    texts.push(notice.text);
  }, "en-US");
  const attempt = async (mode: "ok" | "rate_limited" | "credential_rejected") => {
    next = mode;
    adapter.emit(snapshot(7));
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  };

  await attempt("rate_limited");
  assert.equal(service.lastProviderFailure, "rate_limited");
  // pi retries a refusal three times beneath this layer; every retry is the same fact, so the same class is said once.
  await attempt("rate_limited");
  await attempt("rate_limited");
  assert.deepEqual(texts, ["Connected. Waiting for the provider…", `The provider can't answer: ${SATURATED_CELL}`]);

  // A DIFFERENT cause is different news: the player's next move depends on which one it was.
  await attempt("credential_rejected");
  assert.equal(service.lastProviderFailure, "credential_rejected");
  assert.equal(texts.at(-1), "The provider can't answer: 401: Incorrect API key provided.");

  // A turn that succeeded retires the announcement, so a later, separate outage is reported rather than suppressed.
  await attempt("ok");
  assert.equal(service.lastProviderFailure, undefined);
  await attempt("rate_limited");
  assert.deepEqual(
    texts.slice(-1),
    [`The provider can't answer: ${SATURATED_CELL}`],
    "an outage after a good turn is news",
  );
  assert.equal(harness.flushes, 6, "the bound is on what is SAID, never on how often the provider is asked");
  service.close();
});

test("Host service backs off failed adapter delivery instead of recursively retrying", async () => {
  const adapter = eventHarness();
  let flushes = 0;
  let pending = 0;
  const loop = {
    pump: {
      get pendingCount() {
        return pending;
      },
      enqueueFact() {
        pending++;
      },
      enqueuePlayerInput() {},
    },
    async flush() {
      flushes++;
      throw new Error("provider_down");
    },
  };
  const service = new CompanionHostService(loop as never, adapter.events);
  adapter.emit(snapshot(7));
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  assert.equal(flushes, 1);
  service.close();
});

test("a provider rate limit is recorded and NOT retried here, because pi already retried it three times", async () => {
  const adapter = eventHarness();
  let flushes = 0;
  let pending = 0;
  const loop = {
    pump: {
      get pendingCount() {
        return pending;
      },
      enqueueFact() {
        pending++;
      },
      enqueuePlayerInput() {},
    },
    async flush() {
      flushes++;
      // The provider's own words for a saturated cell, which is what round35 hit: the status decides the class, and
      // the body is the operator's hint.
      throw new Error(
        '429: {"type":"server_error","message":"Upstream request failed: [prefill_cap_refused] the cell is at capacity; retry shortly (after 30 s)"}',
      );
    },
  };
  const service = new CompanionHostService(loop as never, adapter.events);
  adapter.emit(snapshot(7));
  // Longer than the whole 50 ms -> 5 s ladder would take for its first three steps: a retry here would show up.
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 200));
  assert.equal(flushes, 1, "pi owns provider retries; a second flush from this layer would be a retry we cannot bound");
  assert.ok(pending > 0, "the fact stays in the pump for the next real trigger rather than being dropped");
  assert.equal(
    service.lastProviderFailure,
    "rate_limited",
    "the class is named so a verdict can say why the run stalled",
  );
  service.close();
});

test("Host service fail-closes every event-pump overflow class before any further admission", () => {
  for (const overflow of ["event_pump_terminal_overflow", "event_pump_event_overflow"]) {
    const adapter = eventHarness();
    const calls: string[] = [];
    const loop = {
      pump: {
        pendingCount: 0,
        enqueueFact() {
          throw new Error(overflow);
        },
        enqueuePlayerInput() {},
        clear() {
          calls.push("clear");
        },
      },
      async flush() {},
    };
    const service = new CompanionHostService(loop as never, adapter.events, (reasonCode) =>
      calls.push(`revoke:${reasonCode}`),
    );
    adapter.emit({
      source: "arcade_adapter",
      kind: "semantic_event",
      correlationId: overflow,
      revision: 1,
      payload: { kind: "overflow_test" },
    });
    assert.deepEqual(calls, ["revoke:event_overflow", "clear"], overflow);
    adapter.emit(snapshot(2));
    assert.deepEqual(calls, ["revoke:event_overflow", "clear"], `${overflow} remains sealed`);
    service.close();
  }
});

test("Host service preserves an ordinary event overflow revoke error after clearing exactly once", () => {
  const adapter = eventHarness();
  const calls: string[] = [];
  const loop = {
    pump: {
      pendingCount: 0,
      enqueueFact() {
        throw new Error("event_pump_event_overflow");
      },
      enqueuePlayerInput() {},
      clear() {
        calls.push("clear");
      },
    },
    async flush() {},
  };
  const service = new CompanionHostService(loop as never, adapter.events, () => {
    calls.push("revoke:event_overflow");
    throw new Error("disconnect_failed");
  });
  assert.throws(
    () =>
      adapter.emit({
        source: "arcade_adapter",
        kind: "semantic_event",
        correlationId: "ordinary_event",
        revision: 1,
        payload: { kind: "warped" },
      }),
    /disconnect_failed/,
  );
  assert.deepEqual(calls, ["revoke:event_overflow", "clear"]);
  adapter.emit(snapshot(2));
  assert.deepEqual(calls, ["revoke:event_overflow", "clear"]);
  service.close();
});

test("Host service overflow during an in-flight rejected delivery cannot retry or resurrect the pump", async () => {
  const adapter = eventHarness();
  let pending = 0;
  let admitted = 0;
  let flushes = 0;
  let beginDelivery: (() => void) | undefined;
  let rejectDelivery: ((reason?: unknown) => void) | undefined;
  let deliveryFinished: (() => void) | undefined;
  const deliveryStarted = new Promise<void>((resolve) => {
    beginDelivery = resolve;
  });
  const deliverySettled = new Promise<void>((resolve) => {
    deliveryFinished = resolve;
  });
  const loop = {
    pump: {
      get pendingCount() {
        return pending;
      },
      enqueueFact(fact: WorldFact) {
        admitted++;
        if (fact.correlationId === "overflow") throw new Error("event_pump_event_overflow");
        pending++;
      },
      enqueuePlayerInput() {},
      clear() {
        pending = 0;
      },
    },
    async flush() {
      flushes++;
      beginDelivery?.();
      try {
        await new Promise<void>((_resolve, reject) => {
          rejectDelivery = reject;
        });
      } finally {
        deliveryFinished?.();
      }
    },
  };
  const service = new CompanionHostService(loop as never, adapter.events);
  adapter.emit({
    source: "arcade_adapter",
    kind: "semantic_event",
    correlationId: "in_flight",
    revision: 1,
    payload: { kind: "warped" },
  });
  await deliveryStarted;
  adapter.emit({
    source: "arcade_adapter",
    kind: "semantic_event",
    correlationId: "overflow",
    revision: 1,
    payload: { kind: "warped" },
  });
  adapter.emit(snapshot(2));
  rejectDelivery?.(new Error("provider_down"));
  await deliverySettled;
  await Promise.resolve();
  assert.equal(flushes, 1);
  assert.equal(pending, 0);
  assert.equal(admitted, 2);
  adapter.emit(snapshot(3));
  assert.equal(admitted, 2);
  assert.equal(flushes, 1);
  service.close();
});

test("Host service overflow cancels a scheduled delivery and seals subsequent adapter facts", async () => {
  const adapter = eventHarness();
  const delivered: string[] = [];
  const loop = new CompanionLoop(
    reducedSession(async (text: string) => {
      delivered.push(text);
    }) as never,
  );
  const service = new CompanionHostService(loop, adapter.events);
  for (let index = 0; index < MAX_PENDING_SEMANTIC_EVENTS; index++) {
    adapter.emit({
      source: "arcade_adapter",
      kind: "semantic_event",
      correlationId: `event_${index}`,
      revision: 1,
      payload: {},
    });
  }
  adapter.emit({
    source: "arcade_adapter",
    kind: "semantic_event",
    correlationId: "overflow",
    revision: 1,
    payload: {},
  });
  adapter.emit({
    source: "arcade_adapter",
    kind: "semantic_event",
    correlationId: "after_overflow",
    revision: 1,
    payload: {},
  });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.deepEqual(delivered, []);
  assert.equal(loop.pump.pendingCount, 0);
  service.close();
});

test("Host service seals real terminal-receipt overflow before disconnect callback reentry", async () => {
  const adapter = eventHarness();
  const delivered: string[] = [];
  const loop = new CompanionLoop(
    reducedSession(async (text: string) => {
      delivered.push(text);
    }) as never,
  );
  let service: CompanionHostService;
  let callbackSawPending = -1;
  const reentered = { fact: false, player: false };
  service = new CompanionHostService(loop, adapter.events, () => {
    callbackSawPending = loop.pump.pendingCount;
    adapter.emit({
      source: "arcade_adapter",
      kind: "semantic_event",
      correlationId: "reentrant_fact",
      revision: 2,
      payload: {},
    });
    void service
      .acceptPlayerInput({ sourceEventId: "reentrant_player", text: "after overflow", locale: "en-US" })
      .then(() => {
        reentered.player = true;
      });
    reentered.fact = loop.pump.pendingCount === callbackSawPending;
  });

  // The window is filled with TERMINAL receipts, which are the authority for their executions and may never be
  // dropped: a progress-filled window is the one the drop rule evicts from (its own journey lives in
  // event-pump.test.ts), so this journey is about the overflow that really does seal - one terminal too many
  // with nothing replaceable in the window.
  //
  // `succeeded` rather than `failed`/`rejected`, and the premise changed for a reason rather than to keep this green: a
  // stopped-plan receipt is now handed to the running turn the moment it arrives (`hasPreemptingFact`), which CONSUMES
  // it - so a window filled with refused steps is no longer reachable while a flush is in flight, and the 513th would
  // find room. What this journey pins is the overflow that seals because nothing in the window may be dropped, and a
  // terminal receipt that proved its effect is exactly that: terminal, undroppable, and carried rather than steered.
  for (let index = 0; index < MAX_PENDING_RECEIPTS; index++) {
    adapter.emit({
      source: "arcade_adapter",
      kind: "execution_receipt",
      correlationId: `terminal_${index}`,
      revision: 1,
      payload: { state: "succeeded" },
    });
  }
  adapter.emit({
    source: "arcade_adapter",
    kind: "execution_receipt",
    correlationId: "terminal_overflow",
    revision: 2,
    payload: { state: "succeeded" },
  });

  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(callbackSawPending, MAX_PENDING_RECEIPTS);
  assert.equal(reentered.fact, true);
  assert.equal(reentered.player, true);
  assert.equal(loop.pump.pendingCount, 0);
  assert.deepEqual(delivered, []);
  adapter.emit({
    source: "arcade_adapter",
    kind: "semantic_event",
    correlationId: "after_overflow",
    revision: 3,
    payload: {},
  });
  await service.acceptPlayerInput({ sourceEventId: "after_overflow", text: "still sealed", locale: "en-US" });
  assert.equal(loop.pump.pendingCount, 0);
  assert.deepEqual(delivered, []);
  service.close();
});

test("presentation lineage exists only during the real Pi-consumed authenticated batch", async () => {
  const adapter = eventHarness();
  let release: (() => void) | undefined;
  const delivered = new Promise<void>((resolve) => {
    release = resolve;
  });
  let service: CompanionHostService;
  const loop = new CompanionLoop(
    reducedSession(async () => {
      await delivered;
    }) as never,
  );
  service = new CompanionHostService(loop, adapter.events);
  loop.attachTurnObserver(service);
  const input = service.acceptPlayerInput({ sourceEventId: "source_01", text: "hello", locale: "en-US" });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const captured = service.capturePresentationAdmission();
  // THE LINEAGE IS KEYED ON THIS TURN'S BATCH, so that is what the capture names - the player's `source_01` is the input
  // that opened the turn, not the identity the presentation binds to (measured: the field said `sourceEventId` and carried
  // `lineage.batchId`).
  assert.equal(typeof captured.batchId, "string");
  assert.notEqual(captured.batchId, "source_01", "the capture names the turn's batch, not the input that opened it");
  assert.match(captured.batchId, /^[0-9a-f-]{36}$/u, `the batch id is an opaque identity: ${captured.batchId}`);
  captured.admission.assertHostCurrent(captured.admission.hostBinding);
  release?.();
  await input;
  assert.throws(() => service.capturePresentationAdmission(), /presentation_lineage_unavailable/);
  service.close();
});

test("native assistant content presenter projects exact Game lineage and original text", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const presented: unknown[] = [];
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_01",
    locale: "zh-CN",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, interruption),
    textPort: {
      present(expression, admission) {
        admission.assertHostCurrent(admission.hostBinding);
        presented.push(expression);
      },
    },
  });

  tracker.beginPlayerBatch("source_native_01");
  await presenter({ sourceEventId: "source_native_01", text: "  原样回复  " });
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0], {
    surface: "game",
    expressionId: (presented[0] as { expressionId: string }).expressionId,
    sessionId: "game_session_01",
    sourceEventId: "source_native_01",
    text: "  原样回复  ",
    locale: "zh-CN",
  });
  assert.match((presented[0] as { expressionId: string }).expressionId, /^[0-9a-f-]{36}$/);
  tracker.endBatch();
  service.close();
});

test("native assistant content presenter no-ops for blank, closed, and sealed Host admission", async () => {
  const createPresenter = (service: CompanionHostService, calls: string[]) =>
    service.createNativeAssistantContentPresenter({
      sessionId: "game_session_noop",
      locale: "en-US",
      admissionProvider: {
        capture(_expectedSourceEventId: string) {
          calls.push("capture");
          throw new Error("unbound_presentation_admission");
        },
      },
      textPort: {
        present() {
          calls.push("present");
        },
      },
    });

  const blankAdapter = eventHarness();
  const blank = new CompanionHostService(fakeLoop().loop as never, blankAdapter.events);
  const blankCalls: string[] = [];
  await createPresenter(blank, blankCalls)({ sourceEventId: "source_blank", text: " \n\t " });
  assert.deepEqual(blankCalls, []);
  blank.close();

  const closedAdapter = eventHarness();
  const closed = new CompanionHostService(fakeLoop().loop as never, closedAdapter.events);
  const closedCalls: string[] = [];
  const closedPresenter = createPresenter(closed, closedCalls);
  closed.close();
  await closedPresenter({ sourceEventId: "source_closed", text: "must not present" });
  assert.deepEqual(closedCalls, []);

  const sealedAdapter = eventHarness();
  const sealedLoop = {
    pump: {
      pendingCount: 0,
      enqueueFact() {
        throw new Error("event_pump_event_overflow");
      },
      enqueuePlayerInput() {},
      clear() {},
    },
    async flush() {},
  };
  const sealed = new CompanionHostService(sealedLoop as never, sealedAdapter.events);
  const sealedCalls: string[] = [];
  const sealedPresenter = createPresenter(sealed, sealedCalls);
  sealedAdapter.emit(snapshot(1));
  await sealedPresenter({ sourceEventId: "source_sealed", text: "must not present" });
  assert.deepEqual(sealedCalls, []);
  sealed.close();
});

test("native assistant content presenter rejects mismatch without consuming lineage", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  let presentations = 0;
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_mismatch",
    locale: "en-US",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present() {
        presentations++;
      },
    },
  });

  tracker.beginPlayerBatch("source_expected");
  await assert.rejects(
    presenter({ sourceEventId: "source_other", text: "do not project" }),
    /native_game_presentation_lineage_mismatch/,
  );
  assert.equal(presentations, 0);
  await presenter({ sourceEventId: "source_expected", text: "project exactly once" });
  assert.equal(presentations, 1);
  tracker.endBatch();
  service.close();
});

test("a repeated line inside one turn is legal, but the turn's budget is finite", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const presented: unknown[] = [];
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_repeat",
    locale: "zh-CN",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present(expression) {
        presented.push(expression);
      },
    },
  });

  // A reply may legitimately repeat a line ("好的。好的。"), so repeating text is
  // NOT an admission failure. Replay is refused by the Game port's per-piece
  // expressionId idempotency and by closing a turn whose commit failed.
  tracker.beginPlayerBatch("source_repeat");
  await presenter({ sourceEventId: "source_repeat", text: "好的。" });
  await presenter({ sourceEventId: "source_repeat", text: "好的。" });
  assert.equal(presented.length, 2);
  tracker.endBatch();
  service.close();
});

test("one consumed turn admits an ordered sequence of distinct pieces", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const presented: { text: string }[] = [];
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_sequence",
    locale: "zh-CN",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present(expression, admission) {
        admission.assertHostCurrent(admission.hostBinding);
        presented.push(expression as { text: string });
      },
    },
  });

  // Incremental presentation legitimately commits several short pieces for one
  // reply; each must cross the same admission and land in arrival order.
  const pieces = ["piece-one", "piece-two", "piece-three"];
  tracker.beginPlayerBatch("source_sequence");
  for (const piece of pieces) {
    await presenter({ sourceEventId: "source_sequence", text: piece });
  }
  tracker.endBatch();
  assert.deepEqual(
    presented.map((expression) => expression.text),
    pieces,
  );
  service.close();
});

test("an early piece stays committable while later pieces are still arriving", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const provider = createGamePresentationAdmissionProvider(tracker, createCompanionInterruption());
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_concurrent",
    locale: "zh-CN",
    admissionProvider: provider,
    textPort: { present: () => undefined },
  });

  // The slow-commit case that motivated the sequence contract: a piece captured
  // before a later piece is admitted must still pass its pre-commit reassert.
  tracker.beginPlayerBatch("source_concurrent");
  const first = provider.capture("source_concurrent", "first piece");
  await presenter({ sourceEventId: "source_concurrent", text: "second piece" });
  first.admission.assertHostCurrent(first.admission.hostBinding);
  tracker.endBatch();
  service.close();
});

test("a turn refuses an over-budget byte stream and a terminal turn refuses late pieces", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  let presentations = 0;
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_budget",
    locale: "en-US",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present() {
        presentations++;
      },
    },
  });

  // A looping delta stream must fail closed instead of being drawn into
  // unbounded native chat: the turn's cumulative bytes cannot exceed one
  // reply's own budget, however many pieces arrive.
  const chunk = "x".repeat(1024);
  tracker.beginPlayerBatch("source_budget");
  let rejected = false;
  let accepted = 0;
  for (let i = 0; i < 64; i += 1) {
    try {
      await presenter({ sourceEventId: "source_budget", text: chunk });
      accepted += 1;
    } catch (error) {
      // The budget's own refusal, named exactly: a bare `catch` here counted a TypeError or a lineage mismatch as the
      // budget doing its job, and the `<=` below passes trivially when the loop stops on either.
      assert.equal((error as Error).message, "player_turn_presentation_budget_exceeded");
      rejected = true;
      break;
    }
  }
  assert.equal(rejected, true);
  // Sixteen 1 KiB pieces fill the 16 384-byte budget exactly and the seventeenth is the one refused, so the ceiling is
  // read as the exact count it allows rather than as an inequality a zero-length budget would also satisfy.
  assert.equal(accepted, MAX_NATIVE_PRESENTATION_TURN_BYTES / chunk.length);
  assert.equal(presentations, accepted);

  // A turn that never spoke is legitimate and must not fail its close.
  tracker.beginPlayerBatch("source_silent");
  tracker.endBatch();

  // A piece from the closed turn can no longer be committed.
  await assert.rejects(presenter({ sourceEventId: "source_silent", text: "late" }), /presentation_lineage_unavailable/);
  service.close();
});

test("a legal reply made of many tiny sentences is not refused by a piece count", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const presented: unknown[] = [];
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_many",
    locale: "zh-CN",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present(expression) {
        presented.push(expression);
      },
    },
  });

  // "好。" repeated is legal, accepted by the text layer, and each unit is far
  // below one piece's byte allowance — 600 pieces must not be refused merely
  // because the count looks large. A count cap below the byte budget would
  // refuse text the text layer already accepted.
  tracker.beginPlayerBatch("source_many");
  for (let i = 0; i < 600; i += 1) {
    await presenter({ sourceEventId: "source_many", text: "好。" });
  }
  tracker.endBatch();
  assert.equal(presented.length, 600);
  service.close();
});

test("native assistant content presenter consumes lineage when text port fails", async () => {
  const adapter = eventHarness();
  const tracker = new GameTurnLineageTracker();
  const service = new CompanionHostService(fakeLoop().loop as never, adapter.events);
  const presenter = service.createNativeAssistantContentPresenter({
    sessionId: "game_session_failure",
    locale: "en-US",
    admissionProvider: createGamePresentationAdmissionProvider(tracker, createCompanionInterruption()),
    textPort: {
      present() {
        throw new Error("native_text_port_failed");
      },
    },
  });

  tracker.beginPlayerBatch("source_failure");
  await assert.rejects(
    presenter({ sourceEventId: "source_failure", text: "cannot deliver" }),
    /native_text_port_failed/,
  );
  // The failed piece may have landed, so the turn is over: a later piece — even
  // a different one — must not be attempted.
  await assert.rejects(
    presenter({ sourceEventId: "source_failure", text: "do not retry uncertain delivery" }),
    /presentation_lineage_unavailable/,
  );
  tracker.endBatch();
  service.close();
});

test("presentation admission is also revoked by a direct interruption epoch closure", () => {
  const interruption = createCompanionInterruption();
  const tracker = new GameTurnLineageTracker();
  const provider = createGamePresentationAdmissionProvider(tracker, interruption);
  tracker.beginPlayerBatch("source_epoch_01");
  const captured = provider.capture("source_epoch_01");
  captured.admission.assertHostCurrent(captured.admission.hostBinding);
  interruption.close("runtime_closed");
  assert.throws(
    () => captured.admission.assertHostCurrent(captured.admission.hostBinding),
    /stale_interruption_admission/,
  );
  tracker.endBatch();
});

test("STOP rejects before any cancellation when voice STOP authority is absent", () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    interruption,
    async () => undefined,
    async () => undefined,
  );
  assert.throws(
    () => service.stopAll({ stopId: "stop_00", sourceEventId: "source_00", reasonCode: "player_stop_all" }),
    /product_stop_unavailable/,
  );
  assert.equal(interruption.capture().open, true);
  service.close();
});

test("native STOP remains live and reopens admission when source attestation delivery throws", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  const calls: string[] = [];
  const evidence = {
    nativePlayerInputObserved() {},
    nativeStopAllObserved() {
      throw new Error("attestation_delivery_failed");
    },
    piTurnAccepted() {},
    piTurnSettled() {},
    stopSealed() {
      throw new Error("attestation_delivery_failed");
    },
    stopSettled() {
      throw new Error("attestation_delivery_failed");
    },
    stopUncertain() {},
    oldEpochQuiet() {},
    bodySettled() {},
  };
  const service = new CompanionHostService(
    {
      ...harness.loop,
      async abortAndClear() {
        calls.push("pi_clear");
      },
    } as never,
    adapter.events,
    undefined,
    interruption,
    async () => {
      calls.push("ledger");
    },
    async () => {
      calls.push("worker");
    },
    new GameTurnLineageTracker(),
    undefined,
    evidence,
  );
  service.attachVoiceStopper(async () => {
    calls.push("voice");
  });
  adapter.emit({
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: "stop_attestation_failure",
    revision: 1,
    payload: {
      kind: "stop_all",
      playerControl: { kind: "stop_all", controlId: "stop_1", sourceEventId: "source_1", locale: "en-US" },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["ledger", "worker", "voice", "pi_clear"]);
  assert.equal(interruption.capture().open, true);
  service.close();
});

test("STOP keeps ingress and old epoch sealed when ledger cancellation fails", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    interruption,
    async () => {
      throw new Error("ledger_cancel_failed");
    },
    async () => undefined,
  );
  service.attachVoiceStopper(async () => undefined);
  const stopped = service.stopAll({ stopId: "stop_01", sourceEventId: "source_01", reasonCode: "player_stop_all" });
  await assert.rejects(stopped.settled, /ledger_cancel_failed/);
  assert.equal(interruption.capture().open, false);
  await service.acceptPlayerInput({ sourceEventId: "source_02", text: "must remain sealed", locale: "en-US" });
  assert.deepEqual(harness.inputs, []);
  service.close();
});

test("late integration receipt remains bound after STOP and triggers exact cancellation", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  const calls: string[] = [];
  let releaseCancel!: () => void;
  const cancel = new Promise<void>((resolve) => {
    releaseCancel = resolve;
  });
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    interruption,
    async () => {
      await cancel;
    },
    async () => undefined,
    new GameTurnLineageTracker(),
    (receipt) => {
      calls.push(`receipt:${receipt.executionId}`);
    },
  );
  service.attachVoiceStopper(async () => undefined);
  const stopped = service.stopAll({ stopId: "stop_late", sourceEventId: "source_late", reasonCode: "player_stop_all" });
  adapter.emit({
    source: "stardew_mod",
    kind: "execution_receipt",
    correlationId: "execution_late",
    revision: 1,
    payload: {
      requestId: "request_late",
      executionId: "execution_late",
      state: "running",
      reasonCode: "accepted",
      revision: 1,
      evidence: null,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["receipt:execution_late"]);
  let completed = false;
  void stopped.settled.then(() => {
    completed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false);
  releaseCancel();
  await stopped.settled;
  service.close();
});

test("STOP revokes an active presentation lineage before external cancellation settles", async () => {
  const adapter = eventHarness();
  let release: (() => void) | undefined;
  const entered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loop = new CompanionLoop(
    reducedSession(async () => {
      await entered;
    }) as never,
  );
  const interruption = createCompanionInterruption();
  const service = new CompanionHostService(
    loop,
    adapter.events,
    undefined,
    interruption,
    async () => undefined,
    async () => undefined,
  );
  loop.attachTurnObserver(service);
  service.attachVoiceStopper(async () => undefined);
  const input = service.acceptPlayerInput({ sourceEventId: "source_04", text: "hello", locale: "en-US" });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const captured = service.capturePresentationAdmission();
  const stopped = service.stopAll({ stopId: "stop_03", sourceEventId: "source_04", reasonCode: "player_stop_all" });
  assert.throws(
    () => captured.admission.assertHostCurrent(captured.admission.hostBinding),
    /stale_presentation_lineage/,
  );
  release?.();
  await input;
  await stopped.settled;
  service.close();
});

test("STOP distinguishes an active Pi batch from a queued authenticated player turn", async () => {
  const createService = () => {
    const adapter = eventHarness();
    const interruption = createCompanionInterruption();
    const service = new CompanionHostService(
      { ...fakeLoop().loop, async abortAndClear() {} } as never,
      adapter.events,
      undefined,
      interruption,
      async () => undefined,
      async () => undefined,
    );
    service.attachVoiceStopper(async () => undefined);
    return service;
  };

  const active = createService();
  active.beginPlayerBatch("batch_active");
  const activeStop = active.stopAll({
    stopId: "stop_active",
    sourceEventId: "source_stop_active",
    reasonCode: "player_stop_all",
  });
  assert.equal(activeStop.outcome, "active_turn_cancelled");
  await activeStop.settled;
  active.close();

  const queuedAdapter = eventHarness();
  const queuedLoop = {
    ...fakeLoop().loop,
    get hasQueuedPlayerDelivery() {
      return true;
    },
    async abortAndClear() {},
  };
  const queued = new CompanionHostService(
    queuedLoop as never,
    queuedAdapter.events,
    undefined,
    createCompanionInterruption(),
    async () => undefined,
    async () => undefined,
  );
  queued.attachVoiceStopper(async () => undefined);
  const queuedStop = queued.stopAll({
    stopId: "stop_queued",
    sourceEventId: "source_stop_queued",
    reasonCode: "player_stop_all",
  });
  assert.equal(queuedStop.outcome, "queued_turn_cancelled");
  await queuedStop.settled;
  queued.close();

  const idle = createService();
  const idleStop = idle.stopAll({
    stopId: "stop_idle",
    sourceEventId: "source_stop_idle",
    reasonCode: "player_stop_all",
  });
  assert.equal(idleStop.outcome, "no_active_turn");
  await idleStop.settled;
  idle.close();
});

test("queued STOP cannot mint an active Pi batch for STOP proof", async () => {
  const adapter = eventHarness();
  const seen: Array<{ batchId: string | null }> = [];
  const service = new CompanionHostService(
    {
      ...fakeLoop().loop,
      get hasQueuedPlayerDelivery() {
        return true;
      },
      async abortAndClear() {},
    } as never,
    adapter.events,
    undefined,
    createCompanionInterruption(),
    async () => undefined,
    async () => undefined,
    undefined,
    undefined,
    {
      stopSealed: (event: { batchId: string | null }) => seen.push({ batchId: event.batchId }),
    } as never,
  );
  service.attachVoiceStopper(async () => undefined);
  const stopped = service.stopAll({
    stopId: "stop_queued_proof",
    sourceEventId: "source_queued_proof",
    reasonCode: "player_stop_all",
  });
  assert.equal(stopped.outcome, "queued_turn_cancelled");
  await stopped.settled;
  assert.deepEqual(seen, [{ batchId: null }]);
  service.close();
});

test("STOP awaits ledger, worker, voice, and Pi clear before reopening ingress", async () => {
  const adapter = eventHarness();
  const calls: string[] = [];
  const interruption = createCompanionInterruption();
  const loop = {
    pump: { pendingCount: 0, enqueueFact() {}, enqueuePlayerInput() {} },
    async flush() {},
    async abortAndClear() {
      calls.push("pi_clear");
    },
  };
  const service = new CompanionHostService(
    loop as never,
    adapter.events,
    undefined,
    interruption,
    async () => {
      calls.push("ledger");
    },
    async () => {
      calls.push("worker");
    },
  );
  service.attachVoiceStopper(async () => {
    calls.push("voice");
  });
  const stopped = service.stopAll({ stopId: "stop_02", sourceEventId: "source_03", reasonCode: "player_stop_all" });
  assert.equal(interruption.capture().open, false);
  await stopped.settled;
  assert.deepEqual(calls, ["ledger", "worker", "voice", "pi_clear"]);
  assert.equal(interruption.capture().open, true);
  service.close();
});

test("successful STOP reopens only after its old epoch settles so the next player input is admitted", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  let releaseCancellation!: () => void;
  const cancellation = new Promise<void>((resolve) => {
    releaseCancellation = resolve;
  });
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    interruption,
    async () => cancellation,
    async () => undefined,
  );
  service.attachVoiceStopper(async () => undefined);
  const stopped = service.stopAll({
    stopId: "stop_reopen",
    sourceEventId: "source_stop",
    reasonCode: "player_stop_all",
  });
  await service.acceptPlayerInput({ sourceEventId: "during_stop", text: "must remain sealed", locale: "en-US" });
  assert.deepEqual(harness.inputs, []);
  assert.equal(interruption.capture().open, false);

  releaseCancellation();
  await stopped.settled;
  assert.equal(interruption.capture().open, true);
  await service.acceptPlayerInput({
    sourceEventId: "after_stop",
    text: "must be admitted",
    locale: "en-US",
    timestampMs: 1,
  });
  assert.deepEqual(harness.inputs, [
    {
      source: "player_text",
      inputId: "after_stop",
      eventId: "after_stop",
      text: "must be admitted",
      locale: "en-US",
      timestampMs: 1,
    },
  ]);
  service.close();
});

test("an older STOP cannot reopen admission after a newer STOP takes over", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const interruption = createCompanionInterruption();
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstCancellation = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const secondCancellation = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    interruption,
    async (epoch) => (epoch === 0 ? firstCancellation : secondCancellation),
    async () => undefined,
  );
  service.attachVoiceStopper(async () => undefined);
  const first = service.stopAll({ stopId: "stop_first", sourceEventId: "source_first", reasonCode: "player_stop_all" });
  const second = service.stopAll({
    stopId: "stop_second",
    sourceEventId: "source_second",
    reasonCode: "player_stop_all",
  });

  releaseFirst();
  await first.settled;
  assert.equal(interruption.capture().open, false);
  // A refusal while the epoch is sealed must be REPORTED, not silent: the caller
  // has to be able to tell "the player's message was admitted" from "it was
  // dropped", which is exactly what a void signature could not express.
  assert.deepEqual(
    await service.acceptPlayerInput({ sourceEventId: "between_stops", text: "must remain sealed", locale: "en-US" }),
    { accepted: false, reasonCode: "player_input_integration_unavailable" },
  );
  assert.deepEqual(harness.inputs, []);

  releaseSecond();
  await second.settled;
  assert.equal(interruption.capture().open, true);
  assert.deepEqual(
    await service.acceptPlayerInput({ sourceEventId: "after_latest_stop", text: "must be admitted", locale: "en-US" }),
    { accepted: true, turnOutcome: "unobserved" },
  );
  assert.equal(harness.inputs.length, 1);
  service.close();
});

test("Host service rejects player text after overflow or close without delivering it", async () => {
  const overflowAdapter = eventHarness();
  const overflowHarness = fakeLoop();
  const overflowLoop = {
    pump: {
      ...overflowHarness.loop.pump,
      enqueueFact() {
        throw new Error("event_pump_event_overflow");
      },
      clear() {},
    },
    flush: overflowHarness.loop.flush,
  };
  const overflowService = new CompanionHostService(overflowLoop as never, overflowAdapter.events);
  overflowAdapter.emit(snapshot(1));
  // A revoked integration admission refuses, and says which refusal it was.
  assert.deepEqual(await overflowService.acceptPlayerText("after overflow", "en-US", 1), {
    accepted: false,
    reasonCode: "player_input_integration_unavailable",
  });
  assert.deepEqual(overflowHarness.inputs, []);
  assert.equal(overflowHarness.flushes, 0);
  overflowService.close();

  const closedAdapter = eventHarness();
  const closedHarness = fakeLoop();
  const closedService = new CompanionHostService(closedHarness.loop as never, closedAdapter.events);
  closedService.close();
  assert.deepEqual(await closedService.acceptPlayerText("after close", "en-US", 2), {
    accepted: false,
    reasonCode: "player_input_session_closed",
  });
  assert.deepEqual(closedHarness.inputs, []);
  assert.equal(closedHarness.flushes, 0);
});

test("Host service seals lifecycle overflow before an external callback can reenter", async () => {
  const adapter = eventHarness();
  const calls: string[] = [];
  const facts: unknown[] = [];
  const inputs: unknown[] = [];
  const loop = {
    pump: {
      pendingCount: 0,
      enqueueFact(fact: WorldFact) {
        calls.push(`fact:${fact.kind}`);
        if (fact.kind === "lifecycle") throw new Error("event_pump_terminal_overflow");
        facts.push(fact);
      },
      enqueuePlayerInput(input: unknown) {
        inputs.push(input);
      },
      clear() {
        calls.push("clear");
      },
    },
    async flush() {
      calls.push("flush");
    },
  };
  let service: CompanionHostService;
  service = new CompanionHostService(loop as never, adapter.events, () => {
    calls.push("callback");
    adapter.emit(snapshot(2));
    void service.acceptPlayerText("reentrant", "en-US", 3);
  });
  adapter.disconnect("transport_lost");
  await Promise.resolve();
  assert.deepEqual(calls, ["fact:lifecycle", "callback", "clear"]);
  assert.deepEqual(facts, []);
  assert.deepEqual(inputs, []);
  service.close();
});

test("Host service invokes the normal lifecycle callback once and flushes its lifecycle fact", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const callbacks: string[] = [];
  const service = new CompanionHostService(harness.loop as never, adapter.events, (reasonCode) =>
    callbacks.push(reasonCode),
  );
  adapter.disconnect("adapter_closed");
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.deepEqual(callbacks, ["adapter_closed"]);
  assert.equal(harness.facts.length, 1);
  assert.equal(harness.flushes, 1);
  service.close();
});

test("Host service rejects an adapter attempt to impersonate local transport", () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  assert.throws(
    () => adapter.emit({ ...snapshot(1), source: "host_local_transport" }),
    /adapter_transport_source_reserved/,
  );
  service.close();
});

test("Host service reports adapter disconnect without inventing a game-world event", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  adapter.disconnect();
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.deepEqual(harness.facts, [
    {
      source: "host_local_transport",
      kind: "lifecycle",
      correlationId: "transport_disconnected",
      revision: 0,
      payload: { state: "disconnected", reasonCode: "adapter_closed" },
    },
  ]);
  service.close();
});

test("Host service admits only final voice text and does not project ordinary output", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  await service.acceptFinalVoice({
    sessionId: "session_01",
    sourceEventId: "voice_source_01",
    inputId: "input_01",
    text: "看看农场",
    locale: "zh-CN",
    providerId: "fake",
    modelRevision: "v1",
    timestampMs: 1,
    actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
  });
  assert.deepEqual(harness.inputs, [
    {
      source: "voice_final",
      inputId: "input_01",
      eventId: "voice_source_01",
      text: "看看农场",
      locale: "zh-CN",
      timestampMs: 1,
    },
  ]);
  service.close();
});

test("Host service receives only final transcripts from an attached Voice Gateway source", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  let listener:
    | ((input: {
        sessionId: string;
        sourceEventId: string;
        inputId: string;
        text: string;
        locale: string;
        providerId: string;
        modelRevision: string;
        timestampMs: number;
        actualFormat: { sampleRate: number; channels: number; encoding: "pcm_s16le" };
      }) => void)
    | undefined;
  const service = new CompanionHostService(harness.loop as never, adapter.events);
  const detach = service.attachFinalVoiceSource({
    onFinalTranscript(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  listener?.({
    sessionId: "session_01",
    sourceEventId: "voice_source_gateway_01",
    inputId: "input_gateway_01",
    text: "走到门口",
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    timestampMs: 2,
    actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
  });
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.deepEqual(harness.inputs, [
    {
      source: "voice_final",
      inputId: "input_gateway_01",
      eventId: "voice_source_gateway_01",
      text: "走到门口",
      locale: "zh-CN",
      timestampMs: 2,
    },
  ]);
  await detach();
  service.close();
  assert.equal(listener, undefined);
});

function eventHarnessWithPlayback(
  service: CompanionHostService,
): (observation: Readonly<{ terminalStatus: string; speechJobId: string | undefined }>) => void {
  let listener:
    | ((observation: Readonly<{ terminalStatus: string; speechJobId: string | undefined }>) => void)
    | undefined;
  service.attachVoicePlaybackObservationSource({
    onPlaybackObservation(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  return (observation) => listener?.(observation);
}

test("cancelled playback observation injects a one-shot interruption note into the next prompt batch and never touches Chat/Game", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const loop = { ...harness.loop, async abortAndClear() {} };
  const service = new CompanionHostService(loop as never, adapter.events);
  const observe = eventHarnessWithPlayback(service);
  // A cancelled playback observation must not cancel or mutate anything.
  observe({ terminalStatus: "cancelled", speechJobId: "speech_job_07" });
  await service.acceptPlayerText("继续", "zh-CN", 30);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  const voiceFacts = harness.facts.filter((fact) => (fact as { source?: string }).source === "voice");
  assert.equal(voiceFacts.length, 1);
  const fact = voiceFacts[0] as {
    payload?: { kind?: string; speechJobId?: string | null };
    contextProjection?: { kind?: string; text?: string };
  };
  assert.equal(fact.payload?.kind, "speech_interrupted");
  assert.equal(fact.payload?.speechJobId, "speech_job_07");
  assert.equal(fact.contextProjection?.kind, "speech_interrupted");
  assert.ok((fact.contextProjection?.text ?? "").includes("打断"));
  // One-shot: the next player input does not re-inject the note.
  const before = harness.facts.length;
  await service.acceptPlayerText("再说一句", "zh-CN", 40);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(harness.facts.length, before);
  service.close();
});

test("completed playback observation sets no interruption note", async () => {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const loop = { ...harness.loop, async abortAndClear() {} };
  const service = new CompanionHostService(loop as never, adapter.events);
  const observe = eventHarnessWithPlayback(service);
  observe({ terminalStatus: "completed", speechJobId: "speech_job_08" });
  await service.acceptPlayerText("继续", "zh-CN", 30);
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
  assert.equal(harness.facts.filter((fact) => (fact as { source?: string }).source === "voice").length, 0);
  service.close();
});

function stopSettlementFact(
  input: Readonly<{
    stopId: string;
    sourceEventId: string;
    epoch: number;
    revision: number;
  }>,
): WorldFact {
  return {
    source: "stardew_mod",
    kind: "semantic_event",
    correlationId: `body_settled_${input.stopId}_${input.revision}`,
    revision: input.revision,
    payload: {
      kind: "body_settled",
      revision: input.revision,
      activeExecution: null,
      reasonCode: "stop_body_settled",
      stopObservation: {
        kind: "body_settled",
        stopId: input.stopId,
        sourceEventId: input.sourceEventId,
        epoch: input.epoch,
      },
    },
  };
}

function stopSettlementObserverHarness() {
  const adapter = eventHarness();
  const harness = fakeLoop();
  const service = new CompanionHostService(
    { ...harness.loop, async abortAndClear() {} } as never,
    adapter.events,
    undefined,
    createCompanionInterruption(),
    async () => undefined,
    async () => undefined,
  );
  service.attachVoiceStopper(async () => undefined);
  return { adapter, service };
}

test("Host STOP settlement observer emits once for an exact body_settled match and consumes duplicates", async () => {
  const { adapter, service } = stopSettlementObserverHarness();
  const observed: unknown[] = [];
  service.onStopSettled((payload) => observed.push(payload));
  const stopped = service.stopAll({
    stopId: "stop_observer_exact",
    sourceEventId: "source_observer_exact",
    reasonCode: "player_stop_all",
  });
  await stopped.settled;

  const fact = stopSettlementFact({
    stopId: stopped.admission.stopId,
    sourceEventId: stopped.admission.sourceEventId,
    epoch: stopped.admission.epoch,
    revision: 7,
  });
  adapter.emit(fact);
  adapter.emit(fact);

  assert.deepEqual(observed, [
    {
      stopId: "stop_observer_exact",
      sourceEventId: "source_observer_exact",
      batchId: null,
      epoch: 1,
      observationRevision: 7,
    },
  ]);
  service.close();
});

test("Host STOP settlement observer rejects mismatched stopId, sourceEventId, and epoch", async () => {
  const mismatches = [
    { label: "stopId", stopId: "stop_observer_other", sourceEventId: "source_observer_mismatch", epoch: 1 },
    { label: "sourceEventId", stopId: "stop_observer_mismatch", sourceEventId: "source_observer_other", epoch: 1 },
    { label: "epoch", stopId: "stop_observer_mismatch", sourceEventId: "source_observer_mismatch", epoch: 2 },
  ] as const;

  for (const mismatch of mismatches) {
    const { adapter, service } = stopSettlementObserverHarness();
    const observed: unknown[] = [];
    service.onStopSettled((payload) => observed.push(payload));
    const stopped = service.stopAll({
      stopId: "stop_observer_mismatch",
      sourceEventId: "source_observer_mismatch",
      reasonCode: "player_stop_all",
    });
    await stopped.settled;

    adapter.emit(
      stopSettlementFact({
        stopId: mismatch.stopId,
        sourceEventId: mismatch.sourceEventId,
        epoch: mismatch.epoch,
        revision: 8,
      }),
    );

    assert.deepEqual(observed, [], `${mismatch.label} mismatch must not notify observers`);
    service.close();
  }
});

test("Host STOP settlement observer snapshots listeners before delivery", async () => {
  const { adapter, service } = stopSettlementObserverHarness();
  const observed: string[] = [];
  service.onStopSettled(() => {
    observed.push("first");
    service.onStopSettled(() => observed.push("late"));
  });
  const stopped = service.stopAll({
    stopId: "stop_observer_snapshot",
    sourceEventId: "source_observer_snapshot",
    reasonCode: "player_stop_all",
  });
  await stopped.settled;
  adapter.emit(
    stopSettlementFact({
      stopId: stopped.admission.stopId,
      sourceEventId: stopped.admission.sourceEventId,
      epoch: stopped.admission.epoch,
      revision: 9,
    }),
  );
  assert.deepEqual(observed, ["first"]);
  service.close();
});

test("Host STOP settlement observer unsubscribe and close make subscription and delivery inert", async () => {
  const { adapter, service } = stopSettlementObserverHarness();
  const observed: unknown[] = [];
  const unsubscribe = service.onStopSettled((payload) => observed.push(payload));
  unsubscribe();
  const stopped = service.stopAll({
    stopId: "stop_observer_unsubscribed",
    sourceEventId: "source_observer_unsubscribed",
    reasonCode: "player_stop_all",
  });
  await stopped.settled;
  adapter.emit(
    stopSettlementFact({
      stopId: stopped.admission.stopId,
      sourceEventId: stopped.admission.sourceEventId,
      epoch: stopped.admission.epoch,
      revision: 9,
    }),
  );
  assert.deepEqual(observed, []);

  const closedObserved: unknown[] = [];
  service.onStopSettled((payload) => closedObserved.push(payload));
  service.close();
  const closedUnsubscribe = service.onStopSettled((payload) => closedObserved.push(payload));
  closedUnsubscribe();
  service.acceptInitialFacts([
    stopSettlementFact({
      stopId: stopped.admission.stopId,
      sourceEventId: stopped.admission.sourceEventId,
      epoch: stopped.admission.epoch,
      revision: 10,
    }),
  ]);
  assert.deepEqual(closedObserved, []);
});

test("accepted player input reports the turn's own outcome when the session fails", async () => {
  // The service returns AFTER the turn settled, so it knows how it ended. Reporting only `accepted: true`
  // told a caller that a turn whose provider stream failed had answered normally.
  const adapter = eventHarness();
  const loop = new CompanionLoop(reducedSession(async () => undefined) as never);
  loop.flush = async () => "error";
  const service = new CompanionHostService(loop, adapter.events);
  try {
    adapter.emit(snapshot(11));
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 0));
    assert.deepEqual(
      await service.acceptPlayerInput({ sourceEventId: "source_failed_turn", text: "still there?", locale: "en-US" }),
      { accepted: true, turnOutcome: "error" },
    );
  } finally {
    await service.close();
  }
});

test("a flush that delivered nothing reports unobserved rather than a completed turn", async () => {
  const adapter = eventHarness();
  const loop = new CompanionLoop(reducedSession(async () => undefined) as never);
  loop.flush = async () => undefined;
  const service = new CompanionHostService(loop, adapter.events);
  try {
    assert.deepEqual(
      await service.acceptPlayerInput({ sourceEventId: "source_unknown_turn", text: "hello", locale: "en-US" }),
      { accepted: true, turnOutcome: "unobserved" },
    );
  } finally {
    await service.close();
  }
});

test("world_transition hold with pending delivery never microtask-spins flushSoon and resumes on release", async () => {
  const adapter = eventHarness();
  const delivered: string[] = [];
  const loop = new CompanionLoop(
    reducedSession(async (text) => {
      delivered.push(text);
    }) as never,
  );
  let flushes = 0;
  const originalFlush = loop.flush.bind(loop);
  let service: CompanionHostService | undefined;
  loop.flush = async () => {
    flushes += 1;
    if (flushes > 10) {
      service?.close();
      throw new Error(`flush_spun_during_world_transition:${String(flushes)}`);
    }
    return await originalFlush();
  };
  service = new CompanionHostService(loop, adapter.events);
  try {
    adapter.emit(snapshot(10));
    adapter.emit({
      source: "stardew_mod",
      kind: "execution_receipt",
      eventId: "exec_move_rejected_hold",
      sourceEventId: "exec_move_rejected_hold",
      correlationId: "req_face",
      occurredAtMs: Date.now(),
      executionId: "exec_face",
      actionId: "face_direction",
      state: "rejected",
      reasonCode: "body_owned_by_movement",
      revision: 10,
      observedTick: 10,
      evidence: { detail: "owner_execution_id=exec_mv_1;owner_action=move_to_tile;interruptible=true" },
      payload: {
        actionId: "face_direction",
        state: "rejected",
        reasonCode: "body_owned_by_movement",
        evidence: { detail: "owner_execution_id=exec_mv_1;owner_action=move_to_tile;interruptible=true" },
      },
    } as never);
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "wf_chat_during_hold",
      sourceEventId: "wf_chat_during_hold",
      correlationId: "wf_chat_during_hold",
      occurredAtMs: Date.now(),
      semanticKind: "multiplayer_chat",
      revision: 10,
      observedTick: 11,
      payload: { speaker: "Host", text: "hi" },
    } as never);
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
    assert.equal(loop.pump.isWorldTransition, true);
    assert.equal(service.wakeReason, undefined, "wakeReason stays undefined while a world transition holds the body");
    assert.ok(flushes <= 2, `expected held flush to park instead of spinning, saw ${String(flushes)}`);
    assert.equal(delivered.length, 0);

    adapter.emit({
      source: "stardew_mod",
      kind: "execution_receipt",
      eventId: "exec_mv_1",
      sourceEventId: "exec_mv_1",
      correlationId: "req_mv_1",
      occurredAtMs: Date.now(),
      executionId: "exec_mv_1",
      actionId: "move_to_tile",
      state: "succeeded",
      reasonCode: "target_reached",
      revision: 11,
      observedTick: 12,
      evidence: { detail: "tile=10,10;target=10,10" },
      payload: { actionId: "move_to_tile", state: "succeeded", reasonCode: "target_reached" },
    } as never);
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
    assert.equal(loop.pump.isWorldTransition, false);
    assert.equal(delivered.length, 1, "held pending work delivers once the owning execution settles");
  } finally {
    await service.close();
  }
});

test("pending multiplayer_chat suppresses concurrent world-fact steering so the active turn yields cleanly", async () => {
  const adapter = eventHarness();
  const deliveries: Array<{ text: string; deliverAs?: string }> = [];
  const steeringQueue: string[] = [];
  let releaseTool!: () => void;
  const toolDone = new Promise<void>((resolve) => {
    releaseTool = resolve;
  });
  let turn1StartedResolve!: () => void;
  const turn1Started = new Promise<void>((resolve) => {
    turn1StartedResolve = resolve;
  });
  let turn2StartedResolve!: () => void;
  const turn2Started = new Promise<void>((resolve) => {
    turn2StartedResolve = resolve;
  });

  const listeners = new Set<(event: unknown) => void>();
  const emitPi = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };
  let turn1FinishDecision: { action?: string } | undefined;
  let extraPostEndContinuationTriggered = false;

  const session = {
    isStreaming: false,
    agent: {
      finishTurn: async (_turn: unknown, _signal?: AbortSignal) => undefined as { action?: string } | undefined,
    },
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async abort() {},
    clearQueue() {
      steeringQueue.length = 0;
    },
    async waitForIdle() {},
    async sendUserMessage(text: string, options?: { deliverAs?: "steer" | "followUp" }) {
      deliveries.push({ text, ...(options?.deliverAs === undefined ? {} : { deliverAs: options.deliverAs }) });
      if (this.isStreaming) {
        if (options?.deliverAs === "steer") steeringQueue.push(text);
        return;
      }
      this.isStreaming = true;
      emitPi({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
      if (deliveries.length === 1) {
        turn1StartedResolve();
        await toolDone;
        turn1FinishDecision = await this.agent.finishTurn({}, undefined);
        // Model Pi AgentSession._handlePostAgentRun: even after finishTurn returns { action: "end" },
        // any concurrent steer left in steeringQueue forces Agent.continue() instead of settling.
        if (steeringQueue.length > 0) {
          extraPostEndContinuationTriggered = true;
          steeringQueue.length = 0;
        }
        emitPi({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
        });
        this.isStreaming = false;
        emitPi({ type: "agent_settled", aborted: false });
        return;
      }
      turn2StartedResolve();
      emitPi({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "replied" }], stopReason: "stop" },
      });
      this.isStreaming = false;
      emitPi({ type: "agent_settled", aborted: false });
    },
  };

  let detachCount = 0;
  const loop = new CompanionLoop(session as never);
  const service = new CompanionHostService(
    loop,
    adapter.events,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => {
      detachCount += 1;
    },
  );
  try {
    adapter.emit(snapshot(1));
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "milestone_1800",
      sourceEventId: "milestone_1800",
      correlationId: "milestone_1800",
      occurredAtMs: Date.now(),
      semanticKind: "time_milestone",
      revision: 1,
      payload: { kind: "time_milestone", milestone: 1800 },
    } as never);
    await turn1Started;
    const deliveriesBeforePlayer = deliveries.length;

    // A teammate speaks in multiplayer_chat while Turn 1's tool call is running, followed immediately
    // by a failed execution_receipt and a time_milestone before Turn 1's finishTurn settles.
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "multiplayer_chat_preempt_1",
      sourceEventId: "multiplayer_chat_preempt_1",
      correlationId: "multiplayer_chat_preempt_1",
      occurredAtMs: Date.now(),
      semanticKind: "multiplayer_chat",
      revision: 1,
      payload: { speaker: "MockPlayer", text: "先停一下，昨天怎么回事？", tick: 1238 },
    } as never);
    adapter.emit({
      source: "stardew_mod",
      kind: "execution_receipt",
      eventId: "receipt_preempt_failed",
      correlationId: "receipt_preempt_failed",
      revision: 2,
      executionId: "exec_preempt_failed",
      payload: { state: "failed", actionId: "harvest_crop", reasonCode: "no_reachable_approach:52:12" },
    } as WorldFact);
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "milestone_1900",
      correlationId: "milestone_1900",
      revision: 2,
      semanticKind: "time_milestone",
      payload: { kind: "time_milestone", milestone: 1900 },
    } as WorldFact);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    assert.equal(detachCount >= 1, true, "multiplayer_chat must detach blocking plan waits");
    assert.equal(
      deliveries.slice(deliveriesBeforePlayer).filter((entry) => entry.deliverAs === "steer").length,
      0,
      "pending player input must suppress world-fact steering into the ending autonomous turn",
    );

    releaseTool();
    await turn2Started;

    assert.deepEqual(turn1FinishDecision, { action: "end" });
    assert.equal(
      extraPostEndContinuationTriggered,
      false,
      "ending turn must settle cleanly without steeringQueue triggering Agent.continue()",
    );
    assert.equal(deliveries.length, 2, "only Turn 1 and the preempting player Turn 2 must deliver");
    assert.match(deliveries[1]?.text ?? "", /先停一下，昨天怎么回事？/u);
    assert.match(deliveries[1]?.text ?? "", /harvest_crop/u);
  } finally {
    await service.close();
  }
});

test("time_milestone arriving before Pi starts streaming does not steer into an untracked prompt or trap flush in followUpQueue", async () => {
  const adapter = eventHarness();
  const openedTurns: Array<{ text: string; deliverAs?: string; activeBatchId: string | undefined }> = [];
  const followUpQueue: string[] = [];
  let activeBatchId: string | undefined;
  let turn2StartedResolve!: () => void;
  const turn2Started = new Promise<void>((resolve) => {
    turn2StartedResolve = resolve;
  });

  const listeners = new Set<(event: unknown) => void>();
  const emitPi = (event: unknown) => {
    for (const listener of [...listeners]) listener(event);
  };

  const session = {
    isStreaming: false,
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async abort() {},
    clearQueue() {
      followUpQueue.length = 0;
    },
    async waitForIdle() {},
    async sendUserMessage(text: string, options?: { deliverAs?: "steer" | "followUp" }) {
      // Faithfully models Pi AgentSession: when `!this.isStreaming`, even `deliverAs: "steer"` starts
      // a fresh prompt() run; when `this.isStreaming`, `deliverAs: "followUp"` queues behind it.
      if (this.isStreaming) {
        if (options?.deliverAs === "followUp") followUpQueue.push(text);
        return;
      }
      this.isStreaming = true;
      emitPi({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
      openedTurns.push({
        text,
        ...(options?.deliverAs === undefined ? {} : { deliverAs: options.deliverAs }),
        activeBatchId,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      emitPi({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" },
      });
      this.isStreaming = false;
      emitPi({ type: "agent_settled", aborted: false });
      if (openedTurns.length >= 2) turn2StartedResolve();
    },
  };

  const loop = new CompanionLoop(session as never, {
    beginPlayerBatch(batchId) {
      activeBatchId = batchId;
    },
    endBatch() {
      activeBatchId = undefined;
    },
  });
  let milestoneInjected = false;
  loop.attachDayStartedHook(async () => {
    if (milestoneInjected) return;
    milestoneInjected = true;
    // Arrives while #flushScheduled is true (inside deliver -> onDayStartedBeforeTurn)
    // and BEFORE session.sendUserMessage starts streaming (`session.isStreaming === false`).
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "milestone_1800_race",
      sourceEventId: "milestone_1800_race",
      correlationId: "milestone_1800_race",
      occurredAtMs: Date.now(),
      semanticKind: "time_milestone",
      revision: 1,
      payload: { kind: "time_milestone", milestone: 1800 },
    } as never);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  });

  const service = new CompanionHostService(loop, adapter.events);
  try {
    adapter.emit(snapshot(1));
    adapter.emit({
      source: "stardew_mod",
      kind: "world_fact",
      eventId: "day_started_startup_race",
      sourceEventId: "day_started_startup_race",
      correlationId: "day_started_startup_race",
      occurredAtMs: Date.now(),
      semanticKind: "day_started",
      revision: 1,
      payload: { totalDays: 5 },
    } as never);

    await Promise.race([
      turn2Started,
      new Promise<never>((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                `startup_steer_race_deadlock: followUpQueue=${followUpQueue.length} opened=${JSON.stringify(
                  openedTurns.map((t) => ({ batch: t.activeBatchId, deliverAs: t.deliverAs })),
                )}`,
              ),
            ),
          300,
        ),
      ),
    ]);
    assert.equal(followUpQueue.length, 0, "tracked flush must never be pushed behind an untracked steer turn");
    assert.equal(
      openedTurns.every((turn) => turn.activeBatchId !== undefined),
      true,
      `every Pi turn must open under an active tracked batchId: ${JSON.stringify(openedTurns)}`,
    );
    assert.match(openedTurns[0]?.text ?? "", /第 5 天|18:00|day_started|snapshot|<world-state>/u);
    assert.match(openedTurns[1]?.text ?? "", /1800/u);
  } finally {
    await service.close();
  }
});

test("onHostMintedFact forwards companion_arrival (with daysAbsent) and acceptHostMintedFact facts", async () => {
  const adapter = eventHarness();
  const loop = new CompanionLoop(reducedSession(async () => undefined) as never);
  const minted: Array<{ semanticKind: string | undefined; daysAbsent: unknown }> = [];
  const service = new CompanionHostService(
    loop,
    adapter.events,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (fact) => {
      minted.push({ semanticKind: fact.semanticKind, daysAbsent: fact.payload.daysAbsent });
    },
  );
  service.setSaveVisitTimeline(1, () => undefined);
  service.acceptInitialFacts([]);
  adapter.emit({
    source: "stardew_mod",
    kind: "snapshot",
    eventId: "snapshot_reunion_check",
    occurredAtMs: Date.now(),
    correlationId: "snapshot_reunion_check",
    revision: 1,
    payload: {
      revision: 1,
      presentationLocale: "zh-CN",
      timeOfDay: 900,
      dayOfMonth: 4,
      seasonIndex: 0,
      year: 1,
      weather: "sunny",
      location: "Farm",
      actorDispositionKind: "idle",
    },
  });
  service.acceptHostMintedFact(
    {
      source: "host_game_session",
      kind: "world_fact",
      eventId: "partner_presence_edge_test",
      sourceEventId: "partner_presence_edge_test",
      correlationId: "partner_presence_edge_test",
      revision: 1,
      occurredAtMs: Date.now(),
      semanticKind: "partner_presence_edge",
      payload: { kind: "partner_presence_edge", timeOfDay: 1810 },
    },
    "partner_presence_edge" as never,
  );
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  service.close();
  assert.deepEqual(minted, [
    { semanticKind: "companion_arrival", daysAbsent: 3 },
    { semanticKind: "partner_presence_edge", daysAbsent: undefined },
  ]);
});
