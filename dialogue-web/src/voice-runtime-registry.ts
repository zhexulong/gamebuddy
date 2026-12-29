export type VoiceMediaStreamTrackLike = Readonly<{
  stop(): void;
  readyState?: string;
}>;

export type VoiceMediaStreamLike = Readonly<{
  getTracks(): readonly VoiceMediaStreamTrackLike[];
}>;

export type VoiceAudioContextLike = Readonly<{
  close(): unknown;
  state?: string;
}>;

export type VoiceAudioContextKind = "capture" | "playback";

export type StopMicrophoneHost = {
  __GAMEBUDDY_STOP_MICROPHONE__?: () => Readonly<{ stoppedTracks: number; ok: true }>;
};

const activeTracks = new Set<VoiceMediaStreamTrackLike>();
const captureContexts = new Set<VoiceAudioContextLike>();
const playbackContexts = new Set<VoiceAudioContextLike>();
const openMicDisarmHandlers = new Set<() => void>();
let revocationEpoch = 0;

export function voiceRuntimeRevocationEpoch(): number {
  return revocationEpoch;
}

function windowHost(): StopMicrophoneHost | undefined {
  if (typeof window === "undefined") return undefined;
  return window as unknown as StopMicrophoneHost;
}

export function installStopMicrophoneHook(
  target?: StopMicrophoneHost,
): () => Readonly<{ stoppedTracks: number; ok: true }> {
  const hook = () => stopAllVoiceRuntime();
  const host = target ?? windowHost();
  if (host !== undefined) host.__GAMEBUDDY_STOP_MICROPHONE__ = hook;
  return hook;
}

export function registerVoiceMediaStreamTrack(track: VoiceMediaStreamTrackLike): () => void {
  installStopMicrophoneHook();
  activeTracks.add(track);
  return () => {
    activeTracks.delete(track);
  };
}

export function registerVoiceMediaStream(stream: VoiceMediaStreamLike): () => void {
  const unregisters: (() => void)[] = [];
  for (const track of stream.getTracks()) unregisters.push(registerVoiceMediaStreamTrack(track));
  return () => {
    for (const unregister of unregisters) unregister();
  };
}

export function unregisterVoiceMediaStreamTrack(track: VoiceMediaStreamTrackLike): void {
  activeTracks.delete(track);
}

export function registerVoiceAudioContext(kind: VoiceAudioContextKind, context: VoiceAudioContextLike): () => void {
  installStopMicrophoneHook();
  const set = kind === "capture" ? captureContexts : playbackContexts;
  set.add(context);
  return () => {
    set.delete(context);
  };
}

export function unregisterVoiceAudioContext(kind: VoiceAudioContextKind, context: VoiceAudioContextLike): void {
  const set = kind === "capture" ? captureContexts : playbackContexts;
  set.delete(context);
}

export function registerOpenMicDisarm(handler: () => void): () => void {
  openMicDisarmHandlers.add(handler);
  return () => {
    openMicDisarmHandlers.delete(handler);
  };
}

export function stopMicrophoneTracks(): Readonly<{ stoppedTracks: number }> {
  let stoppedTracks = 0;
  const tracks = [...activeTracks];
  activeTracks.clear();
  for (const track of tracks) {
    if (track.readyState === "ended") continue;
    try {
      track.stop();
      stoppedTracks += 1;
    } catch {
      // A track that refuses stop still leaves the registry; the acknowledgement reports what stopped.
    }
  }
  return Object.freeze({ stoppedTracks });
}

export function closeVoiceAudioContextSafe(context: VoiceAudioContextLike | undefined): void {
  if (context === undefined) return;
  try {
    const closing = context.close();
    if (closing !== null && typeof closing === "object" && "catch" in closing) {
      void (closing as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Closing an already-closed context is a no-op.
  }
}

export function stopAllVoiceRuntime(): Readonly<{ stoppedTracks: number; ok: true }> {
  revocationEpoch += 1;
  const { stoppedTracks } = stopMicrophoneTracks();
  const contexts = [...captureContexts, ...playbackContexts];
  captureContexts.clear();
  playbackContexts.clear();
  for (const context of contexts) {
    closeVoiceAudioContextSafe(context);
  }
  const handlers = [...openMicDisarmHandlers];
  openMicDisarmHandlers.clear();
  for (const handler of handlers) {
    try {
      handler();
    } catch {
      // One controller's disarm failure must not leave the remaining state armed.
    }
  }
  return Object.freeze({ stoppedTracks, ok: true as const });
}

export function applyVoicePreferenceRevocation(
  preference: Readonly<{ micConsent?: string; consent?: string }> | null | undefined,
): boolean {
  if (preference === null || preference === undefined) return false;
  if (preference.micConsent !== "accepted" || preference.consent === "revoked") {
    stopAllVoiceRuntime();
    return true;
  }
  return false;
}

export function voiceRuntimeRegistryCounts(): Readonly<{
  tracks: number;
  captureContexts: number;
  playbackContexts: number;
  disarmHandlers: number;
}> {
  return Object.freeze({
    tracks: activeTracks.size,
    captureContexts: captureContexts.size,
    playbackContexts: playbackContexts.size,
    disarmHandlers: openMicDisarmHandlers.size,
  });
}
