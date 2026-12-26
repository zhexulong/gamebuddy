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

export type StardewGameSurfaceAttachmentView = Readonly<{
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
 * The cabin this attachment bound: the Mod's own identity for it, and the word the offer list rendered for that
 * identity at the moment the press named it.
 *
 * Both halves travel together on purpose. The identity is content - it names a cabin in the world's own document -
 * while the word is only a rendering of that identity's position in that document, so a word published without the
 * identity could be re-attributed to a different cabin by the next reader.
 */
export type StardewGameSurfaceAttachmentCabinView = Readonly<{ cabinId: string; label: string }>;

export type StardewGameSurfaceAttachmentReader = Readonly<{
  readAttachmentView(): StardewGameSurfaceAttachmentView;
  /**
   * The cabin the attachment bound, or `null` for an attachment this lifecycle did not establish through a cabin
   * confirmation (a created world, the headless operational lease) and while nothing is attached.
   *
   * It rides this reader rather than `readAttachmentView` because it is a fact about the cabin, not about the
   * attachment's standing: those two words are read by every consumer, while the cabin is only ever published beside
   * them. The guard is the attachment itself - `null` whenever the generation reached this read as 0 - so a word
   * cannot outlive the binding it was recorded for, and every path that establishes a different binding replaces or
   * clears it.
   *
   * Optional because it is the one read a reader can honestly not offer: a reader that has no cabin to publish (a
   * mock, or a Host from before the fact) answers by omission, and the projection then publishes no word at all.
   */
  readAttachmentCabinView?(): StardewGameSurfaceAttachmentCabinView | null;
}>;

/**
 * Narrow durable consumer surface for `game.create` (boundary card D2/D6): the
 * Slice-0 store facade slice the lifecycle owner needs to persist the binding
 * intent and transition the session state. It is a structural pick of
 * `SemanticGameProductionAuthority`; no second store or authority is created.
 */

export type StardewGameSurfaceLaunchReadinessView = Readonly<{
  generation: number;
  /**
   * `ended` is the ending the player performed, and it is a distinct word from `failed`: a
   * death is a failure of the game, an endgame is the ending the player asked for. A launch or
   * an attestation whose outcome nobody knows stays `failed` with no code (`launch_quarantined`)
   * and never becomes `ended`.
   */
  status: "none" | "ready" | "failed" | "ended";
  playerHostExitCode: number | null;
}>;

export type StardewGameSurfaceLaunchReadinessReader = Readonly<{
  readLaunchReadinessView(): StardewGameSurfaceLaunchReadinessView;
}>;

/**
 * The one authoritative fact about whether the player has BOUND an installation:
 * the Host's own registration record at the deployment runtime root, read by the
 * same function the launch path gates on. Without it the surface derived "is the
 * game installed" from launch readiness alone, so a registered, ready
 * installation still read as "no Stardew Valley installation was found" until a
 * launch happened to be staged.
 */
export type StardewGameSurfaceInstallationReader = Readonly<{
  readInstallationView(): Promise<"registered" | "absent">;
}>;

/**
 * Coordinator-owned redacted action authority projection. `active` means the
 * attached runtime can admit new Game instructions (only a fresh explicit Game
 * instruction reopens admission after a resume); `paused` is projected during
 * and after a resume that created a newer activation and while no new
 * instruction reopened the authority (equivalent to ready-actions-paused);
 * `unavailable` is projected when there is no attached runtime behind the
 * projection.
 */
export type StardewGameSurfaceActionAuthorityView = Readonly<{
  status: "unavailable" | "active" | "paused";
}>;

export type StardewGameSurfaceActionAuthorityReader = Readonly<{
  readActionAuthorityView(): StardewGameSurfaceActionAuthorityView;
}>;

/**
 * What the live capability surface published, or why this lifecycle could not read it.
 *
 * `published` carries a count the runtime itself produced - `0` there is a measured zero, a Mod that answered and
 * advertised nothing. `not_measured` carries NO count: a projection that could not see the surface does not know the
 * number, and a `0` in its place is the browser telling the player a fact nobody measured.
 */
export type StardewGameSurfaceCapabilityView = Readonly<
  { status: "published"; count: number } | { status: "not_measured"; reason: string }
>;

export type StardewGameSurfaceCapabilityReader = Readonly<{
  readCapabilityView(): StardewGameSurfaceCapabilityView;
}>;

/**
 * Integration-private redacted projection of the world this lifecycle currently
 * holds bound.
 *
 * It is the read-side consumer of the integration-private world-binding resolver:
 * the ONE durable `production_game_session_world_binding` row the lifecycle's own
 * active game session resolves to, and nothing else. `bound` carries the opaque
 * bindingRef the store holds (the slot basename the launched Player Host's signed
 * join manifest named) because that is the only world identity the product has;
 * `none` means this lifecycle holds no bound session - the row may still exist and
 * be resumable, which is a different surface; `unavailable` means the durable read
 * itself produced no fact, and it is a distinct word so a store failure is never
 * projected as "no world". It never carries a dataRoot, process id, pipe, token or
 * native frame.
 */
export type StardewGameSurfaceWorldBindingView = Readonly<
  { status: "none" } | { status: "unavailable" } | { status: "bound"; worldRef: string }
>;

export type StardewGameSurfaceWorldBindingReader = Readonly<{
  readWorldBindingView(): Promise<StardewGameSurfaceWorldBindingView>;
}>;
