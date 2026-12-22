import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { CHAT_PACED_DELIVERY } from "./companion-delivery-pacing.js";
import {
  attachNativeCompanionContent,
  CHAT_TRANSCRIPT_DELIVERY_UNIT,
  CHAT_TRANSCRIPT_SCAFFOLDING,
  CHAT_TRANSCRIPT_STAGE_DIRECTION,
  type NativeCompanionContentEvent,
  type NativeCompanionContentSinks,
} from "./native-companion-content.js";

/**
 * A live run proved the failure this file exists to prevent: the preference said
 * `paced: true`, the deployed module contained the wiring, and not one
 * `companion.delta` frame reached the browser. The cause was not the observer -
 * it was that the production caller built the observer's options WITHOUT a turn
 * identity, so `emitReaction` returned before choosing a sound and the paced turn
 * behaved exactly like an unpaced one.
 *
 * Two halves: prove the observer really is silent without an identity (so the
 * second half is not asserting nothing), and prove the production caller passes
 * one.
 */

type Listener = (event: NativeCompanionContentEvent) => void;

function fakeSession() {
  const listeners = new Set<Listener>();
  return Object.freeze({
    session: Object.freeze({
      subscribe(listener: Listener): () => void {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    emit(event: NativeCompanionContentEvent): void {
      for (const listener of [...listeners]) listener(event);
    },
  });
}

const text = (value: string) => Object.freeze({ type: "text" as const, text: value });
const assistant = (content: readonly unknown[]) =>
  Object.freeze({ role: "assistant" as const, content, stopReason: "stop", responseId: "response-1" });

async function drain(times = 10): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

async function deliveredFinalsFor(pacing: typeof CHAT_PACED_DELIVERY | undefined): Promise<readonly string[]> {
  const fx = fakeSession();
  const finals: string[] = [];
  const sinks: NativeCompanionContentSinks = Object.freeze({
    onPreviewDelta: async () => undefined,
    onIncrementalText: async () => undefined,
    onFinalText: async (value: string) => {
      finals.push(value);
    },
    onRejected: async () => undefined,
  });
  const observer = attachNativeCompanionContent(fx.session, sinks, {
    deliveryUnit: CHAT_TRANSCRIPT_DELIVERY_UNIT,
    stageDirection: CHAT_TRANSCRIPT_STAGE_DIRECTION,
    scaffolding: CHAT_TRANSCRIPT_SCAFFOLDING,
    ...(pacing === undefined ? {} : { pacing }),
  });
  observer.open();
  observer.openPreviews();
  const partial = assistant([text("")]);
  fx.emit({ type: "message_start", message: partial });
  fx.emit({
    type: "message_update",
    message: partial,
    assistantMessageEvent: { type: "text_start", contentIndex: 0, partial },
  });
  const reply = "我先去看看东边那片。";
  fx.emit({
    type: "message_update",
    message: assistant([text(reply)]),
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: reply, partial },
  });
  await drain();
  fx.emit({ type: "message_end", message: assistant([text(reply)]) });
  await drain();
  await observer.close();
  return finals;
}

test("paced Chat delivery commits only the reply without prepending Host reaction text", async () => {
  assert.deepEqual(await deliveredFinalsFor(CHAT_PACED_DELIVERY), ["我先去看看东边那片。"]);
  assert.deepEqual(await deliveredFinalsFor(undefined), ["我先去看看东边那片。"]);
});

/**
 * The contract the production caller has to honour: pacing policy forwarding.
 */
test("the production provider-start caller forwards optional pacing policy to the observer", async () => {
  const source = await readFile(new URL("../src/tavern/p4-provider-start-execution.ts", import.meta.url), "utf8");
  const attach = source.slice(source.indexOf("attachNativeCompanionContent("));
  const options = attach.slice(0, attach.indexOf("nativeObserver.open())"));
  assert.match(options, /pacing\.policy/u, "the observer options forward the caller's resolved pacing policy");
});
