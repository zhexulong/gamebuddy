export type GameSurfaceCompatibilityStatus =
  | "verified"
  | "compatible_unverified"
  | "below_minimum_warning"
  | "hard_incompatible";

export type GameSurfaceAiClientLastStopOutcome = "none" | "identity_unverified" | "termination_failed";

export type GameSurfacePlayerHostSlot =
  | Readonly<{ state: "not_started"; ownership: "none" }>
  | Readonly<{ state: "pending"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "awaiting_attestation"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "attested"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "stopped"; ownership: "gamebuddy_direct_spawn" }>
  | Readonly<{ state: "unknown"; ownership: "player_external" }>
  | Readonly<{ state: "unavailable"; ownership: "player_external" }>
  | Readonly<{
      state: "authenticated";
      ownership: "player_external";
      compatibility: GameSurfaceCompatibilityStatus;
      attachmentAllowed: boolean;
    }>;

export type GameSurfaceAiClientSlot =
  | Readonly<{ state: "not_started"; ownership: "none" }>
  | Readonly<{
      state: "awaiting_attestation";
      ownership: "gamebuddy_direct_spawn";
      lastStopOutcome: GameSurfaceAiClientLastStopOutcome;
    }>
  | Readonly<{ state: "stopped"; ownership: "gamebuddy_direct_spawn" }>;

export type GameSurfaceRoleLifecycleView = Readonly<{
  schemaVersion: 1;
  playerHost: GameSurfacePlayerHostSlot;
  aiClient: GameSurfaceAiClientSlot;
}>;

export type GameSurfaceRoleLifecycleReader = Readonly<{
  readRoleLifecycleView(): Promise<GameSurfaceRoleLifecycleView>;
}>;

export type GameSurfaceAttachmentView = Readonly<{
  status: "none" | "attached";
  generation: number;
  /**
   * Coordinator-owned resume phase vocabulary. The fresh resume activation
   * projects `reconnecting` while the attempt is accepted/pending, `syncing`
   * while the fresh bridge/session construction, observation and Game-owned
   * conversation runtime are being established, and `connected_idle` exactly
   * when the resumed world is attached with actions paused
   * (ready-actions-paused; see the action authority view). The browser-facing
   * layer maps this vocabulary onto its schema in the projection slice.
   */
  connectionStatus:
    | "none"
    | "connected_idle"
    | "reconnecting"
    | "syncing"
    | "stopping"
    | "stopped"
    | "failed"
    | "disconnected";
}>;

/**
 * The attachment slot this binding bound: the game's own identity for it, and the word the offer list rendered for
 * that identity at the moment the press named it.
 */
export type GameSurfaceAttachmentSlotView = Readonly<{ slotId: string; label: string }>;

export type GameSurfaceAttachmentReader = Readonly<{
  readAttachmentView(): GameSurfaceAttachmentView;
  /**
   * The slot the attachment bound, or `null` for an attachment this lifecycle did not establish through a slot
   * confirmation (a created world, the headless operational lease) and while nothing is attached.
   */
  readAttachmentSlotView?(): GameSurfaceAttachmentSlotView | null;
}>;

export type GameSurfaceLaunchReadinessView = Readonly<{
  generation: number;
  status: "none" | "ready" | "failed" | "ended";
  playerHostExitCode: number | null;
}>;

export type GameSurfaceLaunchReadinessReader = Readonly<{
  readLaunchReadinessView(): GameSurfaceLaunchReadinessView;
}>;

export type GameSurfaceInstallationReader = Readonly<{
  readInstallationView(): Promise<"registered" | "absent">;
}>;

export type GameSurfaceActionAuthorityView = Readonly<{
  status: "unavailable" | "active" | "paused";
}>;

export type GameSurfaceActionAuthorityReader = Readonly<{
  readActionAuthorityView(): GameSurfaceActionAuthorityView;
}>;

export type GameSurfaceCapabilityView = Readonly<
  { status: "published"; count: number } | { status: "not_measured"; reason: string }
>;

export type GameSurfaceCapabilityReader = Readonly<{
  readCapabilityView(): GameSurfaceCapabilityView;
}>;

export type GameSurfaceWorldBindingView = Readonly<
  { status: "none" } | { status: "unavailable" } | { status: "bound"; worldRef: string }
>;

export type GameSurfaceWorldBindingReader = Readonly<{
  readWorldBindingView(): Promise<GameSurfaceWorldBindingView>;
}>;
