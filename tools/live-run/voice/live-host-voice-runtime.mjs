import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMPANION_THINKING_LEVELS } from "../../model-thinking-levels.generated.mjs";
import { OPERATOR_GATEWAY_PROVIDER_ID } from "../../lib/operator-gateway.mjs";
import { VOICE_PLAYBACK_TERMINAL_STATUSES } from "../../voice-playback-terminal-statuses.generated.mjs";

export const DEFAULT_LIVE_THINKING_LEVEL = COMPANION_THINKING_LEVELS.includes("off")
  ? "off"
  : COMPANION_THINKING_LEVELS.includes("minimal")
    ? "minimal"
    : COMPANION_THINKING_LEVELS[0];

const HOST_DIST_BASE = new URL("../../../host/dist-test/", import.meta.url);
const VOICE_DIST_BASE = new URL("../../../packages/voice/dist/", import.meta.url);

let pathLockBound = false;

function hostUrl(name) {
  return new URL(name, HOST_DIST_BASE).href;
}

function voiceUrl(name) {
  return new URL(name, VOICE_DIST_BASE).href;
}

function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

async function bindHostPathLock() {
  if (pathLockBound) return;
  const [{ bindWindowsStaleLockReclaimer }, { createBuildWindowsStaleLockReclaimer }] = await Promise.all([
    import(hostUrl("path-lock.js")),
    import(hostUrl("windows-stale-lock-reclaimer/index.js")),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  pathLockBound = true;
}

export function createDelegatingSpeechSink() {
  let current;
  return Object.freeze({
    setCurrent(sink) {
      current = sink;
    },
    async begin(turnId) {
      if (current !== undefined) await current.begin(turnId);
    },
    async append(delta) {
      if (current !== undefined) await current.append(delta);
    },
    async finalize() {
      if (current !== undefined) await current.finalize();
    },
    async cancel() {
      if (current !== undefined) await current.cancel();
    },
  });
}

export async function createLiveHostComposition({ root, modelId, thinkingLevel = DEFAULT_LIVE_THINKING_LEVEL }) {
  if (typeof root !== "string" || root.length === 0) throw new Error("live_host_root_required");
  if (typeof modelId !== "string" || modelId.length === 0) throw new Error("live_host_model_required");
  await mkdir(root, { recursive: true });
  await bindHostPathLock();
  const [runtimeCore, companionLoopModule, hostServiceModule] = await Promise.all([
    import(hostUrl("runtime-core.internal.js")),
    import(hostUrl("companion-loop.js")),
    import(hostUrl("host-service.js")),
  ]);
  const identity = Object.freeze({
    playerId: "voice_live_player",
    companionId: "companion_01",
    continuityId: "voice_live_continuity",
  });
  const modelConfig = Object.freeze({
    provider: OPERATOR_GATEWAY_PROVIDER_ID,
    modelId,
    thinkingLevel,
  });
  const runtime = await runtimeCore.createCompanionRuntime(
    identity,
    root,
    undefined,
    modelConfig,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    "chat",
  );
  let firstVisibleTokenAtMs;
  let replyCharCount = 0;
  const speechSink = createDelegatingSpeechSink();
  const turnObserver = Object.freeze({
    beginPlayerBatch() {},
    endBatch() {},
    async presentNativeAssistantContent(content) {
      replyCharCount = typeof content?.text === "string" ? content.text.trim().length : 0;
    },
  });
  const loop = new companionLoopModule.CompanionLoop(runtime.session, turnObserver, undefined, speechSink);
  const events = Object.freeze({
    onFact() {
      return () => undefined;
    },
    onLifecycle() {
      return () => undefined;
    },
  });
  const service = new hostServiceModule.CompanionHostService(loop, events);
  const unsubscribeSession =
    typeof runtime.session.subscribe === "function"
      ? runtime.session.subscribe((event) => {
          if (firstVisibleTokenAtMs !== undefined) return;
          if (event === null || typeof event !== "object") return;
          if (event.type !== "message_update") return;
          const delta = event.assistantMessageEvent;
          if (delta === null || typeof delta !== "object") return;
          if (delta.type !== "text_delta") return;
          if (typeof delta.delta === "string" && delta.delta.length > 0) firstVisibleTokenAtMs = Date.now();
        })
      : undefined;
  let disposed = false;
  return Object.freeze({
    service,
    runtime,
    loop,
    speechSink,
    resetTurnObservation() {
      firstVisibleTokenAtMs = undefined;
      replyCharCount = 0;
    },
    get firstVisibleTokenAtMs() {
      return firstVisibleTokenAtMs;
    },
    get replyCharCount() {
      return replyCharCount;
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        service.close();
      } catch {
        /* already closed */
      }
      try {
        await loop.abortAndClear();
      } catch {
        /* best effort */
      }
      try {
        unsubscribeSession?.();
      } catch {
        /* best effort */
      }
      try {
        runtime.session.dispose?.();
      } catch {
        /* best effort */
      }
    },
  });
}

export async function createLiveSpeechRuntime(env) {
  const [mimoModule, groqModule, captureModule, audioModule] = await Promise.all([
    import(voiceUrl("mimo.js")),
    import(voiceUrl("groq.js")),
    import(voiceUrl("windows-capture.js")),
    import(voiceUrl("streaming-windows-audio.js")),
  ]);
  const admission = Object.freeze({ assertCurrent() {} });
  const voice =
    typeof env.GAMEBUDDY_MIMO_VOICE === "string" && env.GAMEBUDDY_MIMO_VOICE.trim() !== ""
      ? env.GAMEBUDDY_MIMO_VOICE.trim()
      : "冰糖";
  let tts = new mimoModule.MimoTtsProvider({
    apiKey: env.MIMO_API_KEY.trim(),
    voiceByProfile: { "companion.default": voice },
    admission,
  });
  await tts.probe("companion.default", AbortSignal.timeout(15_000));
  tts = tts.markReadyAfterProbe();
  const asr = new groqModule.GroqWhisperAsrProvider({ apiKey: env.GROQ_API_KEY.trim() });
  return Object.freeze({
    tts,
    asr,
    WindowsPttCapture: captureModule.WindowsPttCapture,
    createStreamingWindowsAudioMixer: audioModule.createStreamingWindowsAudioMixer,
  });
}

export async function startLiveReplyGateway({
  tts,
  outputSelection,
  token,
  voiceProfile = "companion.default",
  onLatencyTelemetry,
}) {
  const [{ startVoiceGateway }, { createStreamingWindowsAudioMixer }, { LocalVoiceGatewayClient }] = await Promise.all([
    import(voiceUrl("server.js")),
    import(voiceUrl("streaming-windows-audio.js")),
    import(hostUrl("voice-gateway-client.js")),
  ]);
  const mixer = await createStreamingWindowsAudioMixer(outputSelection);
  let mixerClosed = false;
  const closeMixer = async () => {
    if (mixerClosed) return;
    mixerClosed = true;
    await mixer.close();
  };
  if (mixer.ready !== true) {
    const reason = mixer.failureReason ?? "audio_output_unavailable";
    await closeMixer().catch(() => undefined);
    throw new Error(reason);
  }
  let gateway;
  try {
    gateway = await startVoiceGateway({
      host: "127.0.0.1",
      port: 0,
      token,
      tts,
      mixer,
      ...(onLatencyTelemetry === undefined ? {} : { onLatencyTelemetry }),
    });
  } catch (error) {
    await closeMixer().catch(() => undefined);
    throw error;
  }
  let client;
  let unsubscribePlayback;
  try {
    client = await LocalVoiceGatewayClient.connect({ host: "127.0.0.1", port: gateway.port, token });
    await client.health();
    const playback = [];
    unsubscribePlayback = client.onPlaybackObservation((event) => {
      playback.push(event);
    });
    const sink = client.createChatVoiceStreamingSink(voiceProfile);
    let closed = false;
    return Object.freeze({
      gateway,
      mixer,
      client,
      sink,
      playback,
      closeMixer,
      async close() {
        if (closed) return;
        closed = true;
        try {
          unsubscribePlayback?.();
        } catch {
          /* best effort */
        }
        try {
          client.close();
        } catch {
          /* best effort */
        }
        try {
          await gateway.close();
        } finally {
          await closeMixer().catch(() => undefined);
        }
      },
    });
  } catch (error) {
    try {
      unsubscribePlayback?.();
    } catch {
      /* best effort */
    }
    try {
      client?.close();
    } catch {
      /* best effort */
    }
    await gateway.close().catch(() => undefined);
    await closeMixer().catch(() => undefined);
    throw error;
  }
}

export async function waitForPlaybackOutcome(events, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const match = events.find(
      (event) =>
        event?.type === "playback_observation" &&
        typeof event.terminalStatus === "string" &&
        VOICE_PLAYBACK_TERMINAL_STATUSES.includes(event.terminalStatus),
    );
    if (match !== undefined) return match;
    if (Date.now() >= deadline) throw new Error("live_playback_timeout");
    await delay(5);
  }
}

export async function createLiveRuntimeRoot(prefix = "gamebuddy-voice-live-host-") {
  return await mkdtemp(join(tmpdir(), prefix));
}

export async function removeLiveRuntimeRoot(root) {
  if (typeof root !== "string" || root.length === 0) return;
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
