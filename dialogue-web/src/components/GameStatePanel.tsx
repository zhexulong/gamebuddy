import { ChevronDown, Hand, RefreshCw, Sparkles, Users } from "lucide-react";
import type { ReactNode } from "react";
import type { GameBrowserStateV1 } from "../composed-reference-game-browser-api";
import { type GameSessionControls, GAME_PHASE_SENTENCE } from "../game-lifecycle-controls";
import {
  type CapabilityBoard,
  type CapabilityBoardCard,
  compatibilityLabel,
  connectionLabel,
  deriveCapabilityBoard,
  instanceLabel,
  outcomeLabel,
} from "../game-presentation";
import type { Messages } from "../i18n";

type StatusDotTone = "progress" | "warning" | "danger" | "neutral";

export type GameStatePanelProps = Readonly<{
  game: GameBrowserStateV1 | null;
  labels: Messages;
  syncing: boolean;
  controls: GameSessionControls;
  installationCandidateDetected: boolean;
  handlers: Readonly<{
    reread(): void;
  }>;
}>;

function connectionDotTone(status: string): StatusDotTone | undefined {
  if (status === "connected_idle" || status === "active") return undefined;
  if (status === "syncing" || status === "reconnecting") return "warning";
  if (status === "failed") return "danger";
  return "neutral";
}

function PanelGroup({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const headingId = `${id}-heading`;
  return (
    <section
      className={className === undefined ? "game-group" : `game-group ${className}`}
      id={id}
      aria-labelledby={headingId}
    >
      <h3 className="game-group-title" id={headingId}>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function GameStatePanel({
  game,
  labels,
  syncing,
  controls,
  installationCandidateDetected,
  handlers,
}: GameStatePanelProps) {
  const candidateDetected = controls.phase === "game_not_read" && installationCandidateDetected;
  const phaseSentence = GAME_PHASE_SENTENCE[controls.phase];
  const board = game === null ? null : deriveCapabilityBoard(labels, game.game);
  const capabilitiesUnpublished = board !== null && board.waiting !== null;
  const hideUnpublishedBoard = capabilitiesUnpublished && game !== null && game.game.connectionStatus === "none";
  const capabilityBoard = board === null || hideUnpublishedBoard ? null : <CapabilityBoardView board={board} />;

  return (
    <section
      className="composed-game-drawer"
      aria-label={labels.gameState}
      data-testid="game-state-panel"
      data-game-state={game === null ? "null" : "available"}
    >
      {game === null ? (
        <p className="game-panel-empty">{labels.gameStateUnavailable}</p>
      ) : (
        <>
          {capabilitiesUnpublished ? null : capabilityBoard}
          <PanelGroup id="game-group-next-step" title={labels.gameGroupNextStep}>
            {phaseSentence !== null && !candidateDetected && (
              <p
                className="game-status"
                data-tone={phaseSentence.tone}
                role="status"
                data-testid={phaseSentence.testId}
              >
                {labels[phaseSentence.key]}
              </p>
            )}
            {candidateDetected && (
              <p className="game-status" data-tone="info" role="status" data-testid="game-candidate-detected">
                {labels.gameCandidateDetectedShort}
              </p>
            )}
            {controls.rereadAvailable && !candidateDetected && (
              <div className="game-actions">
                <button type="button" className="game-action" data-testid="game-reread" onClick={handlers.reread}>
                  <RefreshCw size={16} aria-hidden="true" />
                  {labels.gameReadAgain}
                </button>
              </div>
            )}
            {syncing && (
              <p className="game-status" data-tone="progress" role="status">
                {labels.gameSyncing}
              </p>
            )}
          </PanelGroup>
          {capabilitiesUnpublished ? capabilityBoard : null}
          <PanelGroup id="game-group-session" title={labels.gameGroupSession}>
            <dl className="game-facts">
              <GameFact label={labels.gameFactOutcome}>{outcomeLabel(labels, game.game.latestOutcome)}</GameFact>
              <GameFact label={labels.gameFactWorld}>{game.game.selectedWorld ?? labels.gameValueNone}</GameFact>
              <GameFact label={labels.gameFactSave}>{game.game.selectedSave ?? labels.gameValueNone}</GameFact>
            </dl>
          </PanelGroup>
          <PanelGroup id="game-group-connection" title={labels.gameGroupConnection} className="game-group-secondary">
            <ConnectionFacts game={game} labels={labels} />
          </PanelGroup>
        </>
      )}
    </section>
  );
}

function ConnectionFacts({ game, labels }: { game: GameBrowserStateV1; labels: Messages }) {
  const projection = game.game;
  return (
    <dl className="game-facts">
      <GameFact label={labels.gameFactConnection} dotTone={connectionDotTone(projection.connectionStatus)}>
        {connectionLabel(labels, projection.connectionStatus)}
      </GameFact>
      <GameFact label={labels.gameFactInstance}>{instanceLabel(labels, projection.instance)}</GameFact>
      <GameFact label={labels.gameFactCompatibility}>{compatibilityLabel(labels, projection.compatibility)}</GameFact>
    </dl>
  );
}

function GameFact({ label, dotTone, children }: { label: string; dotTone?: StatusDotTone; children: ReactNode }) {
  return (
    <div className="game-fact">
      <dt>{label}</dt>
      <dd>
        {dotTone !== undefined && <span className="status-dot" data-tone={dotTone} aria-hidden="true" />}
        {children}
      </dd>
    </div>
  );
}

function capabilityCardIcon(icon: CapabilityBoardCard["icon"]) {
  if (icon === "companion") return <Users size={16} aria-hidden="true" />;
  if (icon === "abilities") return <Sparkles size={16} aria-hidden="true" />;
  return <Hand size={16} aria-hidden="true" />;
}

function CapabilityBoardView({ board }: { board: CapabilityBoard }) {
  const unpublished = board.waiting !== null;
  return (
    <section
      className="game-capability-board"
      aria-labelledby="game-capability-board-heading"
      data-testid="game-capability-board"
      data-capability-state={unpublished ? "unpublished" : "published"}
    >
      <h3 className="game-group-title" id="game-capability-board-heading">
        {board.title}
      </h3>
      <details className="custom-disclosure game-capability-detail">
        <summary>
          <ChevronDown size={16} aria-hidden="true" />
          <span className="game-capability-line">{board.line}</span>
        </summary>
        {unpublished ? (
          <p className="game-capability-waiting">{board.waiting}</p>
        ) : (
          <ul className="game-capability-cards">
            {board.cards.map((card) => (
              <li className="game-capability-card" data-capability-card={card.key} key={card.key}>
                <span className="game-capability-card-icon" aria-hidden="true">
                  {capabilityCardIcon(card.icon)}
                </span>
                <h4 className="game-capability-card-title">{card.title}</h4>
                <p className="game-capability-card-detail">{card.detail}</p>
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
