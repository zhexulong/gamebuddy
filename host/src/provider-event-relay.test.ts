import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createProviderEventRelay, type ProviderTraceEvent } from "./provider-event-relay.js";

test("createProviderEventRelay emits request, first_token, done, and retry timings", () => {
  let clock = 1_000;
  const seen: ProviderTraceEvent[] = [];
  const relay = createProviderEventRelay(
    () => (event) => {
      seen.push(event);
    },
    () => clock,
  );

  relay({ type: "turn_start" } as AgentSessionEvent);
  clock = 1_250;
  relay({ type: "message_update", message: { role: "assistant" } } as unknown as AgentSessionEvent);
  clock = 1_400;
  relay({ type: "message_update", message: { role: "assistant" } } as unknown as AgentSessionEvent);
  clock = 1_900;
  relay({
    type: "message_end",
    message: { role: "assistant", stopReason: "stop" },
  } as unknown as AgentSessionEvent);
  clock = 2_000;
  relay({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2_000,
    errorMessage: "429 rate limited",
  } as AgentSessionEvent);
  clock = 4_000;
  relay({ type: "auto_retry_end", success: true, attempt: 1 } as AgentSessionEvent);

  assert.deepEqual(seen, [
    { type: "provider.request", atMs: 1_000 },
    { type: "provider.first_token", atMs: 1_250, ttftMs: 250 },
    { type: "provider.done", atMs: 1_900, totalMs: 900, stopReason: "stop", errorMessage: null },
    {
      type: "provider.retry",
      atMs: 2_000,
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2_000,
      errorMessage: "429 rate limited",
    },
    { type: "provider.retry_end", atMs: 4_000, success: true, attempt: 1, finalError: null },
  ]);
});

test("createProviderEventRelay swallows throwing observers and ignores non-assistant updates", () => {
  const relay = createProviderEventRelay(
    () => () => {
      throw new Error("observer_boom");
    },
    () => 500,
  );
  assert.doesNotThrow(() => {
    relay({ type: "turn_start" } as AgentSessionEvent);
    relay({ type: "message_update", message: { role: "user" } } as unknown as AgentSessionEvent);
    relay({ type: "message_end", message: { role: "user" } } as unknown as AgentSessionEvent);
  });
});
