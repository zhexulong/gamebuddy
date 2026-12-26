import { Gamepad2 } from "lucide-react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { composedProblemView, observedProblemCode } from "../composed-problem-view";
import type {
  ComposedReferenceGameBrowserApi,
  GameBrowserStateV1,
  GameFactPatchV1,
} from "../composed-reference-game-browser-api";
import { deriveGameSessionControls, type GameSessionPhase } from "../game-lifecycle-controls";
import type { Locale, Messages } from "../i18n";
import type { ManagementPipelineApi } from "../management-pipeline-api";
import { CompanionAvatar } from "./CompanionAvatar";
import type { ViewState } from "./composed-reference-game-view";
import { GameCompanionPreferences } from "./GameCompanionPreferences";
import { GameDiagnosticsDisclosure } from "./GameDiagnosticsDisclosure";
import { GamePlayerSettings } from "./GamePlayerSettings";
import { GameStatePanel } from "./GameStatePanel";
import { InstalledExtensionsSection } from "./InstalledExtensionsSection";
import { StardewInstallationDiscovery } from "./StardewInstallationDiscovery";
import { SurfaceModelSettings } from "./SurfaceModelSettings";
import { SurfaceView } from "./SurfaceView";

const GAME_STREAM_RESYNC_LIMIT = 3;

export function GameSurface({
  selected,
  ready,
  game,
  csrfToken,
  labels,
  locale = "zh-CN",
  companionHandle,
  companionName,
  companionDigest,
  readView,
  commit,
  composedApi,
  managementApi,
  arrivalNotice,
  restoreFocusTo,
}: {
  selected: boolean;
  ready: boolean;
  game: GameBrowserStateV1 | null;
  csrfToken: string;
  labels: Messages;
  locale?: Locale;
  companionHandle: string | null;
  companionName: string;
  companionDigest?: string;
  readView: () => ViewState;
  commit: (next: ViewState) => void;
  isCancelled: () => boolean;
  composedApi: ComposedReferenceGameBrowserApi;
  managementApi: ManagementPipelineApi;
  arrivalNotice: string | null;
  restoreFocusTo: RefObject<HTMLElement | null>;
}) {
  const [gameReadFailure, setGameReadFailure] = useState<Readonly<{
    sentence: string;
    code: string | null;
  }> | null>(null);
  const [installationCandidateDetected, setInstallationCandidateDetected] = useState(false);
  const readViewRef = useRef(readView);
  const commitRef = useRef(commit);
  const rereadGameRef = useRef<() => Promise<void>>(async () => undefined);

  const rereadGame = useCallback(async (): Promise<void> => {
    const nextGame = await composedApi.readGameState();
    const current = readView();
    if (current.kind !== "ready") return;
    commit({ ...current, root: { ...current.root, game: nextGame } });
  }, [composedApi, commit, readView]);

  useEffect(() => {
    readViewRef.current = readView;
    commitRef.current = commit;
    rereadGameRef.current = rereadGame;
  });

  const readGameAgain = async (): Promise<void> => {
    try {
      await rereadGame();
      setGameReadFailure(null);
    } catch (error) {
      setGameReadFailure({ sentence: composedProblemView(error, labels).detail, code: observedProblemCode(error) });
    }
  };

  const applyGameFact = useCallback((patch: GameFactPatchV1): void => {
    const current = readViewRef.current();
    if (current.kind !== "ready" || current.root.game == null) return;
    const projection = current.root.game;
    commitRef.current({
      ...current,
      root: { ...current.root, game: { ...projection, game: { ...projection.game, ...patch.game } } },
    });
  }, []);

  useEffect(() => {
    const checkpoint = game?.eventStream;
    if (!ready || checkpoint === undefined) return;
    let closed = false;
    let lastSequence = 0;
    let resyncs = 0;
    let connection: Readonly<{ close(): void }> | undefined;
    const stop = (): void => {
      closed = true;
      connection?.close();
    };
    const recover = (): void => {
      if (closed) return;
      if (resyncs >= GAME_STREAM_RESYNC_LIMIT) {
        stop();
        return;
      }
      resyncs += 1;
      stop();
      void rereadGameRef.current().catch(() => undefined);
    };
    connection = composedApi.openGameEvents({
      cursor: checkpoint.cursor,
      onEvent(event) {
        if (closed) return;
        if (event.sequence <= lastSequence) return;
        lastSequence = event.sequence;
        if (event.eventType === "game.stream_resync_required") {
          recover();
          return;
        }
        resyncs = 0;
        applyGameFact(event.payload);
      },
      onError() {
        recover();
      },
    });
    return stop;
  }, [ready, composedApi, game?.eventStream?.epoch, game?.eventStream?.cursor, applyGameFact, game?.eventStream]);

  const sessionControls = deriveGameSessionControls({ ready, game });
  const gameSyncing = ready && game !== null && game.game.connectionStatus === "syncing";
  const installationRegistered = game !== null && game.game.prerequisites.status === "met";
  const connectionNone = game !== null && game.game.connectionStatus === "none";
  const gameSurfaceClassName = [
    "surface-game",
    installationRegistered ? "game-installation-registered" : "game-installation-unregistered",
    connectionNone ? "game-connection-none" : "game-connection-active",
  ].join(" ");
  const gameStatePanel = (
    <GameStatePanel
      key="game-state-panel"
      game={game}
      labels={labels}
      syncing={gameSyncing}
      controls={sessionControls}
      installationCandidateDetected={installationCandidateDetected}
      handlers={{
        reread: () => void readGameAgain(),
      }}
    />
  );
  const [opened, setOpened] = useState(selected);
  useEffect(() => {
    if (selected && !opened) setOpened(true);
  }, [selected, opened]);
  const installationDiscovery = (
    <StardewInstallationDiscovery
      key="installation-discovery"
      api={composedApi}
      labels={labels}
      onAdmitted={() => void readGameAgain()}
      onUnconfirmedCandidateChange={setInstallationCandidateDetected}
    />
  );
  const gettingGoing = installationRegistered
    ? [gameStatePanel, installationDiscovery]
    : [installationDiscovery, gameStatePanel];
  const gameSituation = deriveGameSituation(sessionControls.phase, installationCandidateDetected);
  if (!opened) return null;

  return (
    <SurfaceView
      title={labels.gamePanel}
      testId="game-surface"
      icon={Gamepad2}
      selected={selected}
      className={gameSurfaceClassName}
      restoreFocusTo={restoreFocusTo}
    >
      {gameSituation !== null && installationRegistered && (
        <GameSituationCard
          situation={gameSituation}
          labels={labels}
          companion={{ handle: companionHandle, name: companionName, digest: companionDigest }}
        />
      )}
      {arrivalNotice !== null && (
        <p className="game-status" data-tone="danger" role="status" data-testid="game-arrival-notice">
          {arrivalNotice}
        </p>
      )}
      {gameReadFailure !== null && (
        <p
          className="game-status"
          data-tone="danger"
          role="status"
          data-testid="game-read-notice"
          data-problem-code={gameReadFailure.code ?? undefined}
        >
          {gameReadFailure.sentence}
        </p>
      )}
      {gettingGoing}
      <SurfaceModelSettings surface="game" api={managementApi} csrfToken={csrfToken} labels={labels} />
      <GamePlayerSettings api={composedApi} labels={labels} />
      <GameCompanionPreferences
        api={managementApi}
        csrfToken={csrfToken}
        labels={labels}
        locale={locale}
        companionHandle={companionHandle}
      />
      <GameDiagnosticsDisclosure game={game} labels={labels} />
      <InstalledExtensionsSection ready={ready} locale={locale} composedApi={composedApi} />
    </SurfaceView>
  );
}

type GameSituationWhere = "in_farm" | "not_in_farm" | "not_read" | "candidate";
type GameSituationCondition = "paused" | "connecting";

const GAME_SITUATION_FACTS: Readonly<
  Record<
    Exclude<GameSessionPhase, "no_projection">,
    Readonly<{
      where: GameSituationWhere;
      condition: GameSituationCondition | null;
      next: Readonly<{ action: keyof Messages }> | Readonly<{ text: keyof Messages }>;
    }>
  >
> = Object.freeze({
  game_not_read: { where: "not_read", condition: null, next: { action: "gameReadAgain" } },
  attached_connected: { where: "in_farm", condition: null, next: { text: "gameSituationNextReturnToGame" } },
  attached_actions_paused: { where: "in_farm", condition: "paused", next: { text: "gameSituationNextReturnToGame" } },
  attached_stopping: { where: "in_farm", condition: null, next: { text: "gameSituationNextSeeBelow" } },
  attached_stopped: { where: "in_farm", condition: null, next: { text: "gameSituationNextSeeBelow" } },
  attached_syncing: { where: "in_farm", condition: "connecting", next: { text: "gameSituationNextWaitConnection" } },
  attached_reconnecting: {
    where: "in_farm",
    condition: "connecting",
    next: { text: "gameSituationNextWaitConnection" },
  },
  attached_unconnected: { where: "in_farm", condition: null, next: { text: "gameSituationNextWaitConnection" } },
});

export type GameSituation = Readonly<{
  phase: GameSessionPhase;
  where: GameSituationWhere;
  condition: GameSituationCondition | null;
  next: Readonly<{ kind: "action" | "text"; message: keyof Messages }>;
}>;

function deriveGameSituation(phase: GameSessionPhase, candidateDetected: boolean): GameSituation | null {
  if (phase === "no_projection") return null;
  if (phase === "game_not_read" && candidateDetected) {
    return Object.freeze({
      phase,
      where: "candidate",
      condition: null,
      next: Object.freeze({ kind: "action", message: "gameInstallationConfirm" }),
    });
  }
  const facts = GAME_SITUATION_FACTS[phase];
  const next: GameSituation["next"] =
    "action" in facts.next
      ? { kind: "action", message: facts.next.action }
      : { kind: "text", message: facts.next.text };
  return Object.freeze({
    phase,
    where: facts.where,
    condition: facts.condition,
    next,
  });
}

const GAME_SITUATION_WHERE_MESSAGE: Readonly<Record<GameSituationWhere, keyof Messages>> = Object.freeze({
  in_farm: "gameSituationFarm",
  not_in_farm: "gameSituationNotInFarm",
  not_read: "gameSituationNotRead",
  candidate: "gameSituationCandidate",
});

const GAME_SITUATION_CONDITION_MESSAGE: Readonly<Record<GameSituationCondition, keyof Messages>> = Object.freeze({
  paused: "gameSituationPaused",
  connecting: "gameSituationConnecting",
});

function GameSituationCard({
  situation,
  labels,
  companion,
}: {
  situation: GameSituation;
  labels: Messages;
  companion: Readonly<{ handle: string | null; name: string; digest?: string }>;
}) {
  const condition = situation.condition === null ? null : GAME_SITUATION_CONDITION_MESSAGE[situation.condition];
  return (
    <section
      className="game-situation"
      data-testid="game-situation"
      data-situation={situation.where}
      aria-label={labels.gameSituationAria}
    >
      <CompanionAvatar
        handle={companion.handle}
        name={companion.name}
        className="game-situation-avatar"
        digest={companion.digest}
      />
      <div className="game-situation-body">
        <p className="game-situation-line" data-testid="game-situation-line">
          {labels[GAME_SITUATION_WHERE_MESSAGE[situation.where]]}
        </p>
        {condition !== null && <p className="game-situation-line">{labels[condition]}</p>}
        <p className="game-situation-next" data-testid="game-situation-next">
          {situation.next.kind === "action"
            ? labels.gameSituationNextAction.replace("{{action}}", labels[situation.next.message])
            : labels[situation.next.message]}
        </p>
      </div>
    </section>
  );
}
