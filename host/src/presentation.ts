import type { VoiceAudioEpochAdmission, VoiceSpeechPort } from "./voice.js";

export type PresentationProfile = Readonly<{
  locale: string;
  text: boolean;
  speech: Readonly<{ voiceProfile: string }> | null;
}>;

type ChatCompanionTextExpression = Readonly<{
  surface: "chat";
  expressionId: string;
  sessionId: string;
  text: string;
  locale: string;
}>;

export type GameCompanionTextExpression = Readonly<{
  surface: "game";
  expressionId: string;
  sessionId: string;
  /** Game/native text is always bound to a source-owned event. */
  sourceEventId: string;
  text: string;
  locale: string;
}>;

export type CompanionTextExpression = ChatCompanionTextExpression | GameCompanionTextExpression;

/** Opaque, immutable binding to the Host companion-interruption admission epoch. */
type HostPresentationBinding = object;

export type PresentationCommitAdmission = Readonly<{
  hostBinding: HostPresentationBinding;
  assertHostCurrent(binding: HostPresentationBinding): void;
}>;

type ChatPresentationAdmissionCapture = Readonly<{
  surface: "chat";
  sourceEventId?: never;
  admission: PresentationCommitAdmission;
}>;

type GamePresentationAdmissionCapture = Readonly<{
  surface: "game";
  // THE TURN'S OWN KEY, ALONGSIDE THE EVENT THAT OPENED IT. The lineage is keyed on each turn's `batchId` (Unit 7), and a
  // capture that named only the source event could not be checked against it; a player batch carries the source event id AS
  // its batch, so the two agree exactly where a caller was reading the old field.
  batchId: string;
  admission: PresentationCommitAdmission;
}>;

/**
 * Host-owned per-invocation authority. It derives the originating event and
 * opaque interruption binding at tool execution time, never at construction or
 * from model/browser input. The discriminant prevents a Chat capture from
 * entering a Game presentation port.
 */
export interface HostPresentationAdmissionProvider {
  capture(
    expectedSourceEventId: string,
    /** The exact text about to be presented, when this is a text commit. */
    text?: string,
  ): ChatPresentationAdmissionCapture | GamePresentationAdmissionCapture;
  /**
   * Ends this provider's current turn after a native commit failed with an
   * uncertain outcome. The failed piece may have landed, so the turn is over and
   * no later piece may be attempted. Presenters call this on commit failure;
   * providers without a multi-piece turn simply implement it as a no-op.
   */
  closeForUncertainCommit?(): void;
}

export interface CompanionTextPort {
  /** Must reassert admission immediately before its actual surface commit. */
  present(expression: CompanionTextExpression, admission: PresentationCommitAdmission): Promise<void> | void;
}

export type PresentationRuntime = Readonly<{
  profile: PresentationProfile;
  surface: "chat" | "game";
  sessionId: string;
  /** Absent Host-owned per-invocation authority disables presentation tools. */
  admissionProvider?: HostPresentationAdmissionProvider;
  textPort?: CompanionTextPort;
  speechPort?: VoiceSpeechPort;
  voiceAudioAdmission?: VoiceAudioEpochAdmission;
}>;
