import type { ChatEventStream } from "./tavern/chat-event-stream.js";
import type { VoiceAsrFailure, VoicePartialTranscript } from "./voice-gateway-client.js";
import {
  MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS,
  MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS,
  VOICE_ASR_NO_SPEECH_REASON,
  deliverVoiceTranscriptWithDraftPolicy,
  type FinalVoiceInput,
  type VoiceChatSelectionBinding,
  type VoiceDraftSnapshot,
  type VoiceDraftTarget,
  type VoiceTranscriptDeliveryMode,
} from "./voice.js";
import {
  createVoicePollingSupervisor,
  type VoicePollingSupervisor,
  type VoicePollingSupervisorOptions,
} from "./voice-polling.js";

/** The one Host-owned Voice gateway session bound to the mounted Chat lane. */
export const DESKTOP_VOICE_SESSION_ID = "desktop_ptt";

const VOICE_REASON_CODE_PATTERN = /^[A-Za-z0-9_:-]+$/;
const MAX_DELIVERED_INPUT_IDS = 4_096;

export type DesktopVoiceIngressPort = Readonly<{
  bootstrapSession(sessionId: string): Promise<void>;
  pollEvents(sessionId?: string): Promise<void>;
  onFinalTranscript(listener: (input: FinalVoiceInput) => void): () => void;
  onPartialTranscript(listener: (partial: VoicePartialTranscript) => void): () => void;
  onAsrFailure(listener: (failure: VoiceAsrFailure) => void): () => void;
}>;

/**
 * Narrow Host-owned Voice ingress bridge handed from the bootstrap wire to the
 * presentation admission. It exposes only session bootstrap, polling, and the
 * three validated v1 event subscriptions; transport, token, epoch, and audio
 * facts never cross it.
 */
export type DesktopVoiceIngress = Readonly<{
  bootstrapSession(): Promise<void>;
  pollEvents(): Promise<void>;
  onFinalTranscript(listener: (input: FinalVoiceInput) => void): () => void;
  onPartialTranscript(listener: (partial: VoicePartialTranscript) => void): () => void;
  onAsrFailure(listener: (failure: VoiceAsrFailure) => void): () => void;
}>;

export function createDesktopVoiceIngress(
  port: DesktopVoiceIngressPort,
  sessionId: string = DESKTOP_VOICE_SESSION_ID,
): DesktopVoiceIngress {
  if (typeof sessionId !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(sessionId))
    throw new Error("invalid_voice_ingress_session_id");
  return Object.freeze({
    bootstrapSession: () => port.bootstrapSession(sessionId),
    pollEvents: () => port.pollEvents(sessionId),
    onFinalTranscript: (listener) => port.onFinalTranscript(listener),
    onPartialTranscript: (listener) => port.onPartialTranscript(listener),
    onAsrFailure: (listener) => port.onAsrFailure(listener),
  });
}

export type VoiceIngressLaneOptions = Readonly<{
  ingress: DesktopVoiceIngress;
  binding: VoiceChatSelectionBinding;
  target: VoiceDraftTarget;
  submit(transcript: FinalVoiceInput, draft: VoiceDraftSnapshot): Promise<void> | void;
  eventStream?: ChatEventStream;
  eventsEnabled?: boolean;
  mode?: VoiceTranscriptDeliveryMode | (() => VoiceTranscriptDeliveryMode | Promise<VoiceTranscriptDeliveryMode>);
  polling?: VoicePollingSupervisorOptions;
}>;

export type VoiceIngressLane = Readonly<{
  stop(): Promise<void>;
}>;

/**
 * Binds one mounted Chat lane to the Voice gateway session. Final transcripts
 * go through the one shared draft-aware delivery policy; partial transcripts
 * and ASR failures stay volatile selection-scoped event-stream entries and are
 * never written to ChatThreadStore.
 */
export async function startVoiceIngressLane(options: VoiceIngressLaneOptions): Promise<VoiceIngressLane> {
  const resolveMode = async (): Promise<VoiceTranscriptDeliveryMode> => {
    if (typeof options.mode === "function") {
      try {
        const mode = await options.mode();
        return mode === "manual_confirm" ? "manual_confirm" : "auto_submit";
      } catch {
        return "auto_submit";
      }
    }
    return options.mode ?? "auto_submit";
  };
  const eventsEnabled = options.eventsEnabled === true;
  const deliveredInputIds = new Set<string>();
  const unsubscribers: Array<() => void> = [];
  const pendingDeliveries = new Set<Promise<void>>();
  let supervisor: VoicePollingSupervisor | undefined;
  let stopping = false;
  let stopPromise: Promise<void> | undefined;

  const detach = (): void => {
    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // Detaching one listener never prevents detaching the rest.
      }
    }
  };

  const publishTransient = (
    event:
      | Readonly<{
          eventType: "voice.partial_transcript";
          selectionGeneration: number;
          payload: Readonly<{ text: string }>;
        }>
      | Readonly<{
          eventType: "voice.asr_failure";
          selectionGeneration: number;
          payload: Readonly<{ reasonCode: string; noSpeech: boolean }>;
        }>,
  ): void => {
    if (stopping || !eventsEnabled || options.eventStream === undefined) return;
    try {
      options.eventStream.publish(event);
    } catch {
      // Transient UI projection is best-effort and never stops voice polling.
    }
  };

  const onFinalTranscript = (input: FinalVoiceInput): void => {
    if (stopping) return;
    if (typeof input.inputId !== "string" || input.inputId.length === 0) return;
    if (deliveredInputIds.has(input.inputId)) return;
    deliveredInputIds.add(input.inputId);
    if (deliveredInputIds.size > MAX_DELIVERED_INPUT_IDS) {
      deliveredInputIds.delete(deliveredInputIds.values().next().value!);
    }
    const delivery = Promise.resolve()
      .then(async () => {
        const mode = await resolveMode();
        await deliverVoiceTranscriptWithDraftPolicy(options.target, input, {
          mode,
          binding: options.binding,
          submit: async (transcript, draft) => {
            if (stopping) throw new Error("voice_ingress_lane_closed");
            await options.submit(transcript, draft);
          },
        });
      })
      .catch(() => undefined)
      .finally(() => {
        pendingDeliveries.delete(delivery);
      });
    pendingDeliveries.add(delivery);
  };

  const onPartialTranscript = (partial: VoicePartialTranscript): void => {
    const text = boundVoicePartialTranscriptText(partial?.text);
    if (text === null) return;
    publishTransient({
      eventType: "voice.partial_transcript",
      selectionGeneration: options.binding.selectionGeneration,
      payload: Object.freeze({ text }),
    });
  };

  const onAsrFailure = (failure: VoiceAsrFailure): void => {
    const payload = boundVoiceAsrFailure(failure);
    if (payload === null) return;
    publishTransient({
      eventType: "voice.asr_failure",
      selectionGeneration: options.binding.selectionGeneration,
      payload,
    });
  };

  try {
    unsubscribers.push(
      options.ingress.onFinalTranscript(onFinalTranscript),
      options.ingress.onPartialTranscript(onPartialTranscript),
      options.ingress.onAsrFailure(onAsrFailure),
    );
    await options.ingress.bootstrapSession();
    if (stopping) {
      detach();
    } else {
      supervisor = createVoicePollingSupervisor({ pollEvents: () => options.ingress.pollEvents() }, options.polling);
      supervisor.start();
      void supervisor.pollNow();
    }
  } catch (error) {
    detach();
    throw error;
  }

  const stop = (): Promise<void> => {
    if (stopPromise !== undefined) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      try {
        await supervisor?.close();
      } finally {
        detach();
        await Promise.allSettled([...pendingDeliveries]);
      }
    })();
    return stopPromise;
  };

  return Object.freeze({ stop });
}

/**
 * Safe bounded partial text: normalize to NFC, replace unpaired surrogates, and
 * truncate at code-point boundaries within the browser contract's code-unit
 * ceiling so a JSON/SSE frame can never carry an unbounded or malformed string.
 */
export function boundVoicePartialTranscriptText(text: unknown): string | null {
  if (typeof text !== "string" || text.length === 0) return null;
  const normalized = text.toWellFormed().normalize("NFC");
  let result = "";
  for (const character of normalized) {
    if (result.length + character.length > MAX_VOICE_PARTIAL_TRANSCRIPT_CHARS) break;
    result += character;
  }
  return result.length === 0 ? null : result;
}

export function boundVoiceAsrFailure(
  failure: VoiceAsrFailure,
): Readonly<{ reasonCode: string; noSpeech: boolean }> | null {
  const reasonCode = failure?.reasonCode;
  if (
    typeof reasonCode !== "string" ||
    reasonCode.length > MAX_VOICE_ASR_FAILURE_REASON_CODE_CHARS ||
    !VOICE_REASON_CODE_PATTERN.test(reasonCode)
  )
    return null;
  return Object.freeze({
    reasonCode,
    noSpeech: reasonCode === VOICE_ASR_NO_SPEECH_REASON,
  });
}
