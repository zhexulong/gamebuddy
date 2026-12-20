import type { GameBrowserStateV1 } from "./composed-reference-game-browser-api";
import type { Messages } from "./i18n";

/**
 * The read-only session states the player-launched Game surface can be in.
 *
 * The Host mounts no browser lifecycle mutation: the player starts and quits their own game, and this
 * surface only reads the projection (`game.state.read`) plus its settings and installation discovery
 * routes. Every non-terminal phase therefore offers the authoritative reread and nothing else.
 */
export type GameSessionPhase =
  | "no_projection"
  | "game_not_read"
  | "attached_connected"
  | "attached_actions_paused"
  | "attached_stopping"
  | "attached_stopped"
  | "attached_syncing"
  | "attached_reconnecting"
  | "attached_unconnected";

export type InSystemAction = "terminal" | "reread_game";

export type GameSessionForwardAction = InSystemAction;

export type GameSessionControls = Readonly<{
  phase: GameSessionPhase;
  companionInFarm: boolean;
  forwardActions: readonly GameSessionForwardAction[];
  rereadAvailable: boolean;
}>;

export function deriveGameSessionControls(
  view: Readonly<{
    ready: boolean;
    game: GameBrowserStateV1 | null;
  }>,
): GameSessionControls {
  const build = (
    phase: GameSessionPhase,
    _flags: Readonly<Record<string, never>>,
    forwardActions: readonly GameSessionForwardAction[],
    companionInFarm = false,
  ): GameSessionControls =>
    Object.freeze({
      phase,
      companionInFarm,
      forwardActions: Object.freeze([...forwardActions]),
      rereadAvailable: forwardActions.includes("reread_game"),
    });

  if (!view.ready || view.game === null) return build("no_projection", {}, ["terminal"]);

  const { attachment, connectionStatus, actionAuthority } = view.game.game;
  if (attachment.status === "attached" && attachment.generation > 0) {
    if (connectionStatus === "connected_idle" || connectionStatus === "active") {
      return build(
        actionAuthority === "paused" ? "attached_actions_paused" : "attached_connected",
        {},
        ["reread_game"],
        true,
      );
    }
    const phase: GameSessionPhase =
      connectionStatus === "stopping"
        ? "attached_stopping"
        : connectionStatus === "stopped"
          ? "attached_stopped"
          : connectionStatus === "syncing"
            ? "attached_syncing"
            : connectionStatus === "reconnecting"
              ? "attached_reconnecting"
              : "attached_unconnected";
    return build(phase, {}, ["reread_game"], true);
  }

  return build("game_not_read", {}, ["reread_game"]);
}

export const GAME_SESSION_PHASES: readonly GameSessionPhase[] = Object.freeze([
  "no_projection",
  "game_not_read",
  "attached_connected",
  "attached_actions_paused",
  "attached_stopping",
  "attached_stopped",
  "attached_syncing",
  "attached_reconnecting",
  "attached_unconnected",
]);

export const GAME_SESSION_INPUTS: Readonly<Record<GameSessionPhase, Parameters<typeof deriveGameSessionControls>[0]>> =
  (() => {
    const PROJECTION = Object.freeze({
      prerequisites: Object.freeze({ status: "met" as const, detectedGame: "Stardew Valley" }),
      instance: Object.freeze({ status: "running" as const, gameTitle: "Stardew Valley", generation: 1 }),
      compatibility: Object.freeze({ status: "compatible" as const, message: null }),
      attachment: Object.freeze({ status: "none" as const, generation: 0 }),
      connectionStatus: "none" as const,
      actionAuthority: "active" as const,
      role: null,
      companionName: null,
      selectedWorld: null,
      selectedSave: null,
      capabilitySummary: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
      latestOutcome: "none" as const,
    });
    const game = (overrides: Partial<GameBrowserStateV1["game"]>): GameBrowserStateV1 =>
      Object.freeze({
        apiVersion: 1 as const,
        build: Object.freeze({ browserContract: "game_browser_api/v1" as const, profileId: "gamebuddy.game.preview" }),
        csrfToken: "CSRF",
        browserSession: Object.freeze({ expiresAtMs: 0 }),
        game: Object.freeze({ ...PROJECTION, ...overrides }),
      });
    const attached = (
      connectionStatus: GameBrowserStateV1["game"]["connectionStatus"],
      overrides: Partial<GameBrowserStateV1["game"]> = {},
    ) => game({ attachment: { status: "attached", generation: 1 }, connectionStatus, ...overrides });
    const input = (projection: GameBrowserStateV1 | null) =>
      Object.freeze({
        ready: true,
        game: projection,
      });
    return Object.freeze({
      no_projection: input(null),
      game_not_read: input(
        game({
          instance: { status: "unread", gameTitle: null, generation: 0 },
          actionAuthority: "unavailable",
        }),
      ),
      attached_connected: input(attached("connected_idle")),
      attached_actions_paused: input(attached("connected_idle", { actionAuthority: "paused" })),
      attached_stopping: input(attached("stopping")),
      attached_stopped: input(attached("stopped")),
      attached_syncing: input(attached("syncing")),
      attached_reconnecting: input(attached("reconnecting")),
      attached_unconnected: input(attached("none")),
    });
  })();

export type GamePhaseSentenceKey = "gameActionsPaused" | "gameNotRead";

export type GamePhaseSentence = Readonly<{
  key: GamePhaseSentenceKey;
  tone: "danger" | "progress" | "info";
  testId: string;
}>;

export const GAME_PHASE_SENTENCE: Readonly<Record<GameSessionPhase, GamePhaseSentence | null>> = Object.freeze({
  no_projection: null,
  game_not_read: Object.freeze({ key: "gameNotRead", tone: "progress", testId: "game-not-read" }),
  attached_connected: null,
  attached_actions_paused: Object.freeze({
    key: "gameActionsPaused",
    tone: "info",
    testId: "game-actions-paused",
  }),
  attached_stopping: null,
  attached_stopped: null,
  attached_syncing: null,
  attached_reconnecting: null,
  attached_unconnected: null,
});

export type StepName = InSystemAction;

export type StepLabel = Readonly<{ labelKey: keyof Messages }> | Readonly<{ phrase: string }>;

export const STEP_LABELS: Readonly<Record<StepName, StepLabel | null>> = Object.freeze({
  terminal: null,
  reread_game: Object.freeze({ labelKey: "gameReadAgain" }),
});
