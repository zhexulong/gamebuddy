import {
  Check,
  ChevronDown,
  Hand,
  Play,
  Plug,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Unplug,
  Users,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { type GameOperationFailure, gameOperationFailureSentence } from "../composed-problem-view";
import type { GameBrowserStateV1, StardewCabinChoiceV1 } from "../composed-reference-game-browser-api";
import type {
  CabinLaunchLine,
  CabinLaunchWaitState,
  CabinSentence,
  CabinSentenceKey,
  CabinViewState,
  GameSessionControls,
} from "../game-lifecycle-controls";
import {
  CABIN_HANDOFF_SENTENCE,
  cabinSentenceShown,
  deriveCabinHandoffActions,
  deriveCabinHandoffView,
  deriveCabinLaunchLine,
  GAME_PHASE_SENTENCE,
} from "../game-lifecycle-controls";
import {
  type CapabilityBoard,
  type CapabilityBoardCard,
  compatibilityLabel,
  connectionLabel,
  deriveCapabilityBoard,
  instanceLabel,
  outcomeLabel,
} from "../game-presentation";
import { type Messages, recordLabel } from "../i18n";
import { deriveLauncherPlan, type GameLauncherStep } from "../game-launcher-plan.js";
import { useArmedConfirmation } from "./armed-confirmation";
import { preventImeFormSubmit } from "./ime-composition";

/**
 * The create form's id, named once: the control that opens it points at this id with
 * `aria-controls`, and the region takes it. A second spelling of the string is how the two
 * would drift apart without either of them looking wrong.
 */
const GAME_CREATE_FORM_ID = "game-create-form";

/**
 * The Game panel: one presentation component for every state the composed Game
 * surface models, so the shell owns behaviour and this owns reading order.
 *
 * Reading order is deliberate. Each group answers one player question, in the
 * order those questions get answered (design/26 §4.2, design/28 §2,
 * design/104 §2):
 *
 *   Board      - what can my companion do with me?
 *   Next step  - how do we get going (or: resume the actions)?
 *   Session    - what is running now, and how do I stop or disconnect it?
 *   Recovery   - the connection could not be restored; what now?
 *   Facts      - the machine facts, compact and last.
 *
 * The first two swap seats, and the state decides which leads. The board leads
 * as soon as the game publishes a capability: then "what can my companion do
 * with me" really is the first question, and it has an answer. While the board
 * has nothing published it holds only the fact that it has nothing, so leading
 * with it spends the whole first viewport answering a question the session
 * cannot answer yet and pushes the one control a fresh session offers below the
 * fold (measured at 400x800 before: 398 px of empty board, and the enable
 * control 417 px below the board's first sentence). In that state the guide
 * leads, because the first thing the surface owes the player is the step they
 * can take.
 *
 * The board is derived from the capability surface the composed game
 * projection publishes - it is never a hand-written ability list - and it is one
 * line: the count the game reports, or which of the two silences this session is
 * in. The facts behind that line are one press away, closed by default, so the
 * published state costs the fold a row rather than a card grid.
 *
 * Each step of the guide carries its controls first and the feedback those
 * controls produce directly below them, so a player reads "what is true, what
 * can I do, what happened when I did it" top to bottom, and the button they
 * just pressed never moves out from under the pointer when its own feedback
 * appears (design/26 §6.4: interaction feedback must not shift surrounding
 * layout). A group with nothing to offer renders nothing at all: design/26 §1
 * fixes a control as absent rather than a disabled lookalike.
 *
 * A step states ONE next action, and a step the phase has already moved past is
 * not drawn at all. Which action that is comes from `forwardActions`, the one
 * derivation in `../game-lifecycle-controls`: the guide never re-derives "what
 * can the player do now" from the raw projection, so the control it leads with
 * and the action the state offers cannot disagree. The staging pair (enable
 * companion play, then set up Stardew Valley) is the case that forced this: the
 * Host accepts them in one order only, so drawing them side by side offered a
 * button whose own refusal taught the order after the player had picked it - and
 * drawing both after the attempt was already staged walked the player through a
 * step that no longer applied.
 *
 * Every typed Host value is rendered through `../game-presentation`, which maps
 * the frozen `game_browser_api/v1` union to localized player outcomes. A raw
 * enum, a code, a revision or a handle is never shown (design/104 §10).
 *
 * Presentation contract (frozen by
 * `tests/composed-profile-bootstrap.spec.ts` and
 * `design/architecture/frontend-slot-and-theme-decoupling.md` §5.3):
 * - the panel is the `role="region"` named by `labels.gameState`, and carries
 *   `data-testid="game-state-panel"` + `data-game-state="available" | "null"`;
 * - the cabin confirm button keeps `aria-label={labels.stardewCabinConfirm}` and
 *   the cabin list keeps `data-testid="cabin-choice-list"`;
 * - the lifecycle controls keep the exact accessible names they had, and the
 *   guide presents those same controls (as `game-activate`, `game-setup`,
 *   `game-launch`, `game-reopen`, `game-stop`, `game-disconnect`,
 *   `game-resume`, `game-resume-cancel`, `game-create`) rather than a second
 *   set of them;
 * - the board keeps `data-testid="game-capability-board"` (on the board region,
 *   so its one line and the facts behind it read with the region they belong to)
 *   with `data-capability-state="published" | "unpublished"`, and the guide keeps
 *   `data-testid="game-start-guide"`;
 * - the guide's step 1 carries `data-guide-action="activate" | "setup"` naming the
 *   one control it leads with (from `forwardActions`), draws that control and no
 *   other as `.primary`, offers the other inside
 *   `data-testid="game-guide-step-one-alternate"`, and is absent entirely when the
 *   phase has no staging action left;
 * - every fact row keeps its `dt`/`dd` text adjacency (a label and its value are
 *   never separated by anything, so the row still reads `ConnectionConnected`);
 * - every status sentence is still the `role="status"` line it was.
 */

export type { CabinViewState };

type StatusDotTone = "progress" | "warning" | "danger" | "neutral";

export type GameStatePanelProps = Readonly<{
  game: GameBrowserStateV1 | null;
  labels: Messages;
  /** The published integration id the create form names, owned by the shell. */
  integrationId: string;
  syncing: boolean;
  lifecycle: Readonly<{
    activation: Readonly<{
      available: boolean;
      active: boolean;
      failure: GameOperationFailure | null;
      notConfigured: boolean;
      unavailable: boolean;
    }>;
    setup: Readonly<{ available: boolean; active: boolean; failure: GameOperationFailure | null; notStaged: boolean }>;
    launch: Readonly<{
      available: boolean;
      active: boolean;
      failure: GameOperationFailure | null;
      notStaged: boolean;
      /** Another attachment operation is in flight, so this control must not be offered. */
      blocked: boolean;
    }>;
  }>;
  session: Readonly<{
    /**
     * What this state offers, from the one derivation the zero-forward-path gate
     * drives (`../game-lifecycle-controls`). The panel renders exactly these and
     * nothing else, so the offer the player sees and the offer the gate checks
     * cannot disagree.
     */
    controls: GameSessionControls;
    stop: Readonly<{ active: boolean; failure: GameOperationFailure | null; blocked: boolean }>;
    disconnect: Readonly<{ active: boolean; failure: GameOperationFailure | null; blocked: boolean }>;
    /**
     * The deliberate terminal operation (`game.endgame`). `confirmArmed` is the
     * UI-level confirm step: the first click arms, only the confirm button sends.
     */
    endgame: Readonly<{ active: boolean; failure: GameOperationFailure | null; confirmArmed: boolean }>;
  }>;
  resume: Readonly<{
    active: boolean;
    failure: GameOperationFailure | null;
    unavailable: boolean;
    cancelActive: boolean;
    cancelFailure: GameOperationFailure | null;
  }>;
  reopen: Readonly<{
    active: boolean;
    failure: GameOperationFailure | null;
    unavailable: boolean;
  }>;
  create: Readonly<{
    active: boolean;
    failure: GameOperationFailure | null;
    unavailable: boolean;
    formOpen: boolean;
    continuityIdentity: string;
  }>;
  cabin: CabinViewState;
  /**
   * What this surface's own post-launch cabin reads are doing (`CabinLaunchWaitState`).
   *
   * The shell owns the asking and its budget; the panel owns what it says, so a player reading
   * `launching` knows whether the cabin is in hand or still being asked for.
   */
  cabinLaunchWait: CabinLaunchWaitState;
  handlers: Readonly<{
    activate(): void;
    setup(): void;
    launch(): void;
    /** One press: the steps the surface offers, in order, stopping at the first that does not take effect. */
    launchAll(steps: readonly GameLauncherStep[]): void;
    stop(): void;
    disconnect(): void;
    endgame(): void;
    armEndgame(): void;
    cancelEndgame(): void;
    resume(): void;
    resumeCancel(): void;
    reopen(): void;
    create(): void;
    toggleCreateForm(): void;
    setContinuityIdentity(value: string): void;
    confirmCabin(choice: StardewCabinChoiceV1): void;
    refreshCabins(): void;
    /** The panel's own re-read of the composed state, which is the step in `game_not_read`. */
    reread(): void;
  }>;
}>;

/**
 * `connected` keeps the shared green `.status-dot`; the tones only ever add
 * information the row's own status word already carries.
 */
function connectionDotTone(status: string): StatusDotTone | undefined {
  if (status === "connected_idle" || status === "active") return undefined;
  if (status === "syncing" || status === "reconnecting") return "warning";
  if (status === "failed") return "danger";
  return "neutral";
}

/** One labelled group of the panel. The heading is the group's accessible name. */
function PanelGroup({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: string;
  /** Extra class for a group that is deliberately not a peer of the others. */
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
  integrationId,
  syncing,
  lifecycle,
  session,
  resume,
  reopen,
  create,
  cabin,
  cabinLaunchWait,
  handlers,
}: GameStatePanelProps) {
  // Whether the companion is in the farm is the phase's own flag, not a second look at the
  // projection: an attachment that outlived its world is still `attached` while the phase is
  // `ended_attempt_ready`, whose step is the activation that releases it - drawn by the getting-going
  // guide this flag chooses. While it is not the companion's farm, the surface's job is "here is how
  // we get going": the same lifecycle controls, inside the three-step guide (never a second set).
  const companionInFarm = session.controls.companionInFarm;
  /**
   * The one staging action this phase names, or `null` when the staging step is
   * behind the player.
   *
   * `forwardActions` is the phase's own ordered step list (`../game-lifecycle-controls`),
   * so this reads the same declaration the zero-forward-path gate drives instead of
   * repeating the projection's predicates here. `activate` leads while the Host has
   * staged nothing; `setup` leads once activation is established (the Host refuses it
   * before that with `gameActivationRequired`); at `activated_not_launched` neither is
   * offered, which is what makes step 1 disappear rather than ask for work already done.
   */
  // The handoff as the Host's own facts leave it: once the attachment says she is in this save, the
  // list, its confirm and both of its reads belong to a handoff that is over, and the block states where
  // she is instead (`CABIN_HANDOFF_FINISHED_BY`). Derived here rather than in the shell because the fact
  // it turns on is the session derivation's own (`companionInFarm`).
  const cabinView = deriveCabinHandoffView({ cabin, controls: session.controls });
  // The one sentence this state states, or none: the declaration the gate reads pairs it with the steps
  // the same state offers.
  const phaseSentence = GAME_PHASE_SENTENCE[session.controls.phase];
  /**
   * What ONE press would run from here, derived from the same `forwardActions` this step is drawn from.
   *
   * Drew the panel one control per phase (`stagingAction`) and the player still had to press again once the Host's
   * projection moved on; the combined press exists exactly when there is more than one step left, so a state with one
   * step left keeps the single control it already had.
   */
  const launcherPlan = deriveLauncherPlan(session.controls);
  /**
   * The key read BY NAME here, one branch per key, so every catalogue entry the launcher can choose is a literal read in
   * this file (`i18n.7` requires exactly that: a declared key no source reads is a key nobody can fix).
   */
  const launcherLabel =
    launcherPlan.labelKey === "gameLaunchAll"
      ? labels.gameLaunchAll
      : launcherPlan.labelKey === "gameActivation"
        ? labels.gameActivation
        : launcherPlan.labelKey === "gameSetup"
          ? labels.gameSetup
          : labels.gameLaunch;
  const stagingAction: "activate" | "setup" | null =
    session.controls.forwardActions[0] === "activate"
      ? "activate"
      : session.controls.forwardActions[0] === "setup"
        ? "setup"
        : null;
  // The terminal operation's confirm step is the same arm-and-close pair the Chats rows take
  // (`./armed-confirmation`): arming replaces the trigger with the confirmation, so without it the
  // page drops focus onto `<body>` at both ends, and Escape reaches the shell's window handler -
  // which leaves the Game surface instead of answering the confirmation.
  const endgamePair = useArmedConfirmation(session.endgame.confirmArmed, handlers.cancelEndgame);
  // The board's own named state, derived by `deriveCapabilityBoard`:
  // `waiting` is present exactly while the session has published no capability
  // at all. That one fact decides both the board's shape and its place in the
  // reading order, so the two can never disagree.
  const board = game === null ? null : deriveCapabilityBoard(labels, game.game);
  const capabilitiesUnpublished = board !== null && board.waiting !== null;
  // One mount site per state, never two: the board leads while it has a published
  // fact to state, and sits below the next step while it has none.
  const capabilityBoard = board === null ? null : <CapabilityBoardView board={board} />;
  // One mount site per state, never two: the cabin handoff is the third step's
  // affordance while the companion is on its way in, and stays the sibling
  // block below the groups once it is in the farm.
  const cabinHandoff = (
    <CabinHandoff
      state={cabinView}
      labels={labels}
      // The Host serves cabin choices only while a Player Host instance it
      // launched is awaiting attestation; with no instance the read fails with
      // `stardew_cabin_handoff_unavailable`. That is the first-run state - the
      // player has not started a game - so the handoff reads it as the step it
      // is waiting for, and reserves the read-failure sentence for a read that
      // really failed.
      awaitsSession={game !== null && game.game.instance.status === "none"}
      // `launching` is the projection's word for the Player Host slot this Host launched and has not
      // attested yet, and for a GameBuddy-launched game it is the durable shape of "a launch is in
      // flight" (`game-browser-state-provider.ts` maps `pending`/`awaiting_attestation` to it; a game
      // the player started themselves is the one that reads `running`).
      launchLine={deriveCabinLaunchLine({
        cabin,
        wait: cabinLaunchWait,
        launchInFlight: game !== null && game.game.instance.status === "launching",
      })}
      onConfirm={handlers.confirmCabin}
      onRefresh={handlers.refreshCabins}
      onReread={handlers.reread}
    />
  );
  return (
    // The panel scrolls once the projection is longer than the space the drawer
    // gives it. A scrollable region that cannot take focus is unreachable for a
    // keyboard-only player (axe: scrollable-region-focusable, serious); the
    // region's own accessible name announces where focus landed.
    <section
      className="composed-game-drawer"
      aria-label={labels.gameState}
      data-testid="game-state-panel"
      data-game-state={game === null ? "null" : "available"}
      tabIndex={0}
    >
      {game === null ? (
        <p className="game-panel-empty">{labels.gameStateUnavailable}</p>
      ) : (
        <>
          {/* What the companion can do with the player, derived from the
              capability surface the composed game projection publishes: the
              published summary, the embodied role and the action authority.
              Nothing here is a hand-written ability list. It comes first whenever
              it has a fact to state; while it has none it follows the next step,
              so a fresh session opens on the step the player can take rather than
              on a board that only has three ways of saying nothing. */}
          {capabilitiesUnpublished ? null : capabilityBoard}

          {/* Getting going. The three steps are the reading order of the first
              run (start Stardew, load the farm, the companion moves in), and
              each step carries the affordance that belongs to it: one staging
              action in step 1, the launch in step 2, the cabin choice in
              step 3. A step whose premise the current phase has already
              established is not drawn at all. Once the companion is in the farm
              the same group holds the actions-resume affordance it held before. */}
          <PanelGroup id="game-group-next-step" title={labels.gameGroupNextStep}>
            {/* The state's own sentence, from the one declaration that pairs it with the steps this
                state offers (`GAME_PHASE_SENTENCE`). It used to be four hand-written guards here, which
                is why no gate could ask whether the words named a step the state really has: the sentence
                and its state were written twice, in two files. A phase with no sentence states nothing. */}
            {phaseSentence !== null && (
              <p
                className="game-status"
                data-tone={phaseSentence.tone}
                role="status"
                data-testid={phaseSentence.testId}
              >
                {labels[phaseSentence.key]}
              </p>
            )}
            {/* The read this page owns, and the one step two states share: a game the Host has not read
                (`game_not_read`) and a world this browser disconnected from while it kept running
                (`disconnected_world_running`). One control, because it is one command; the sentence
                above it is what the two states say differently. */}
            {session.controls.rereadAvailable && (
              <div className="game-actions">
                <button
                  type="button"
                  className="game-action primary"
                  data-testid="game-reread"
                  onClick={handlers.reread}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                  {labels.gameReadAgain}
                </button>
              </div>
            )}
            {session.controls.restartRequired || session.controls.rereadAvailable ? null : companionInFarm ? (
              <div className="game-actions">
                {session.controls.reopenAvailable && (
                  <button
                    type="button"
                    className="game-action primary"
                    data-testid="game-reopen"
                    disabled={reopen.active}
                    onClick={handlers.reopen}
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                    {labels.gameReopen}
                  </button>
                )}
              </div>
            ) : (
              <ol className="game-guide-steps" data-testid="game-start-guide" aria-label={labels.gameStartGuide}>
                {/* Step 1 is drawn only while the phase names a staging action. Once the Host
                    reports the attempt staged and the prerequisites met, the phase is
                    `activated_not_launched` and this step is behind the player: presenting it
                    again would ask for work they have already done. */}
                {stagingAction !== null && (
                  <li className="game-guide-step" data-guide-step="1" data-guide-action={stagingAction}>
                    <h4 className="game-guide-step-title">{labels.gameGuideStepOneTitle}</h4>
                    <p className="game-guide-step-detail">{labels.gameGuideStepOneDetail}</p>
                    {/* One step, one control. `forwardActions[0]` is the action this phase can
                        actually take, so it is the only one drawn at full weight; setup answers
                        `gameActivationRequired` until activation has staged the attempt, which is
                        why it is offered to the player who says companion play is already enabled
                        instead of standing beside the button that precedes it.

                        The press is withheld - not the control - while the Host holds no ready
                        installation registration: activation reserves and stages the owned Player
                        Host against that registration and would answer
                        `stardew_bootstrap_registration_unavailable`, a refusal this surface can
                        prevent instead of reporting. The sentence under it names the missing fact
                        and the panel that supplies it, so the disabled control is a stated reason
                        rather than a grey button. */}
                    <div className="game-actions">
                      {launcherPlan.steps.length > 1 && (
                        <button
                          type="button"
                          className="game-action primary"
                          data-testid="game-launch-all"
                          disabled={lifecycle.activation.active || lifecycle.setup.active}
                          onClick={() => handlers.launchAll(launcherPlan.steps)}
                        >
                          <Power size={16} aria-hidden="true" />
                          {launcherLabel}
                        </button>
                      )}
                      {launcherPlan.steps.length <= 1 && stagingAction === "activate" && (
                        <button
                          type="button"
                          className="game-action primary"
                          data-testid="game-activate"
                          disabled={lifecycle.activation.active || session.controls.installationRequired}
                          aria-label={labels.gameActivation}
                          onClick={handlers.activate}
                        >
                          <Power size={16} aria-hidden="true" />
                          {labels.gameActivation}
                        </button>
                      )}
                      {launcherPlan.steps.length <= 1 && stagingAction === "setup" && (
                        <button
                          type="button"
                          className="game-action primary"
                          data-testid="game-setup"
                          disabled={lifecycle.setup.active}
                          onClick={handlers.setup}
                        >
                          <Settings size={16} aria-hidden="true" />
                          {labels.gameSetup}
                        </button>
                      )}
                    </div>
                    <p className="game-subpanel-note">
                      {stagingAction === "activate" ? labels.gameActivationHint : labels.gameSetupHint}
                    </p>
                    {session.controls.installationRequired && (
                      <p
                        className="game-status"
                        data-tone="info"
                        role="status"
                        data-testid="game-installation-required"
                      >
                        {labels.gameInstallationRequired}
                      </p>
                    )}
                    {/* Setup's own offer follows the same fact, because it has the same premise:
                        the coordinator refuses it until activation has staged the attempt
                        (`stardew_player_host_launch_not_staged`), and activation cannot stage
                        anything without the registration. Offering it here was a press whose only
                        answer was "enable companion play" - a control this very step is holding
                        back. What stands in its place is the installation step above, in words:
                        `gameInstallationRequired` names the panel on this page that registers the
                        folder, and the enable control appears as soon as it does. */}
                    {stagingAction === "activate" &&
                      lifecycle.setup.available &&
                      !session.controls.installationRequired && (
                        <details className="custom-disclosure" data-testid="game-guide-step-one-alternate">
                          <summary>
                            <ChevronDown size={16} aria-hidden="true" />
                            {labels.gameGuideStepOneAlternate}
                          </summary>
                          <button
                            type="button"
                            className="game-action"
                            data-testid="game-setup"
                            disabled={lifecycle.setup.active}
                            onClick={handlers.setup}
                          >
                            <Settings size={16} aria-hidden="true" />
                            {labels.gameSetup}
                          </button>
                          <p className="game-subpanel-note">{labels.gameSetupHint}</p>
                        </details>
                      )}
                    {lifecycle.activation.active && (
                      <p className="game-status" data-tone="progress" role="status">
                        {labels.gameActivationInProgress}
                      </p>
                    )}
                    {lifecycle.activation.failure !== null && (
                      <p className="game-status" data-tone="danger" role="status">
                        {gameOperationFailureSentence(lifecycle.activation.failure, labels.gameActivationFailed)}
                      </p>
                    )}
                    {lifecycle.activation.notConfigured && (
                      <p className="game-status" data-tone="info" role="status">
                        {labels.gameActivationNotConfigured}
                      </p>
                    )}
                    {lifecycle.activation.unavailable && (
                      <p className="game-status" data-tone="info" role="status">
                        {labels.gameActivationUnavailable}
                      </p>
                    )}
                    {lifecycle.setup.notStaged ? (
                      <p className="game-status" data-tone="info" role="status">
                        {labels.gameActivationRequired}
                      </p>
                    ) : (
                      lifecycle.setup.failure !== null && (
                        <p className="game-status" data-tone="danger" role="status">
                          {gameOperationFailureSentence(lifecycle.setup.failure, labels.gameSetupFailed)}
                        </p>
                      )
                    )}
                  </li>
                )}

                <li className="game-guide-step" data-guide-step="2">
                  <h4 className="game-guide-step-title">{labels.gameGuideStepTwoTitle}</h4>
                  <p className="game-guide-step-detail">{labels.gameGuideStepTwoDetail}</p>
                  <div className="game-actions">
                    {lifecycle.launch.available && (
                      <button
                        type="button"
                        className="game-action primary"
                        data-testid="game-launch"
                        disabled={lifecycle.launch.active}
                        aria-label={labels.gameLaunch}
                        onClick={handlers.launch}
                      >
                        <Play size={16} aria-hidden="true" />
                        {labels.gameLaunch}
                      </button>
                    )}
                  </div>
                  {lifecycle.launch.notStaged ? (
                    <p className="game-status" data-tone="info" role="status">
                      {labels.gameActivationRequired}
                    </p>
                  ) : (
                    lifecycle.launch.failure !== null && (
                      <p className="game-status" data-tone="warning" role="status">
                        {gameOperationFailureSentence(lifecycle.launch.failure, labels.gameLaunchFailed)}
                      </p>
                    )
                  )}
                </li>

                <li className="game-guide-step" data-guide-step="3">
                  <h4 className="game-guide-step-title">{labels.gameGuideStepThreeTitle}</h4>
                  <p className="game-guide-step-detail">{labels.gameGuideStepThreeDetail}</p>
                  {cabinHandoff}
                </li>
              </ol>
            )}
            {session.controls.reopenAvailable && (
              <p className="game-status" data-tone="warning" role="status">
                {labels.gameActionsPaused}
              </p>
            )}
            {syncing && (
              <p className="game-status" data-tone="progress" role="status">
                {labels.gameSyncing}
              </p>
            )}
            {reopen.active && (
              <p className="game-status" data-tone="progress" role="status">
                {labels.gameReopenInProgress}
              </p>
            )}
            {reopen.failure !== null && (
              <p className="game-status" data-tone="danger" role="status">
                {gameOperationFailureSentence(reopen.failure, labels.gameReopenFailed)}
              </p>
            )}
            {reopen.unavailable && (
              <p className="game-status" data-tone="warning" role="status">
                {labels.gameReopenUnavailable}
              </p>
            )}
          </PanelGroup>

          {/* The board when it has nothing to publish: it follows the step the
              player can take, and states the whole absence in one sentence rather
              than three cards that each state one third of it. */}
          {capabilitiesUnpublished ? capabilityBoard : null}

          {/* What is running now, and the controls that settle it. Offering zero
              of these on a projection that admits none leaves the group as its
              latest outcome alone: the acting authority is the board's card. */}
          <PanelGroup id="game-group-session" title={labels.gameGroupSession}>
            <dl className="game-facts">
              <GameFact label={labels.gameFactOutcome}>{outcomeLabel(labels, game.game.latestOutcome)}</GameFact>
            </dl>
            <div className="game-actions">
              {session.controls.stopAvailable && (
                <button
                  type="button"
                  className="game-action"
                  data-testid="game-stop"
                  disabled={session.stop.active || session.stop.blocked}
                  onClick={handlers.stop}
                >
                  <Square size={16} aria-hidden="true" />
                  {labels.gameStop}
                </button>
              )}
              {session.controls.disconnectAvailable && (
                <button
                  type="button"
                  className="game-action"
                  data-testid="game-disconnect"
                  disabled={session.disconnect.active || session.disconnect.blocked}
                  onClick={handlers.disconnect}
                >
                  <Unplug size={16} aria-hidden="true" />
                  {labels.gameDisconnect}
                </button>
              )}
            </div>
            {session.stop.failure !== null && (
              <p className="game-status" data-tone="warning" role="status">
                {gameOperationFailureSentence(session.stop.failure, labels.gameStopFailed)}
              </p>
            )}
            {session.disconnect.failure !== null && (
              <p className="game-status" data-tone="danger" role="status">
                {gameOperationFailureSentence(session.disconnect.failure, labels.gameDisconnectFailed)}
              </p>
            )}
            {/* What an admitted stop is doing, and what a settled one did NOT do.

                The Host answers `game/stop` only once its STOP has settled, and that stop ends the
                companion's authority rather than the world (an ordinary stop never terminates the
                player's game; the explicit endgame does). Until these lines existed a press changed
                only a fact row and a control's disabled state, so a stop that was in flight - or one
                that had finished and left the farm standing - read as a control that did nothing. */}
            {session.stop.active && (
              <p className="game-status" data-tone="progress" role="status">
                {labels.gameStopInProgress}
              </p>
            )}
            {session.controls.phase === "attached_stopped" && (
              <p className="game-status" data-tone="info" role="status">
                {labels.gameStopActionsStopped}
              </p>
            )}
            {/* The one terminal operation, deliberately set apart from the
                session's routine stop/disconnect row: it reads as its own block
                with a confirm step (design/28 §5.2; design 102). Unavailable
                means absent, never a disabled lookalike. */}
            {session.controls.endgameAvailable && (
              <div className="game-endgame" data-testid="game-endgame">
                {session.endgame.confirmArmed ? (
                  <div
                    className="game-endgame-confirm"
                    data-testid="game-endgame-confirm"
                    onKeyDown={endgamePair.onConfirmKeyDown}
                    role="group"
                  >
                    <p className="game-status" data-tone="danger" role="status">
                      {labels.gameEndgameConfirm}
                    </p>
                    <div className="game-actions">
                      <button
                        type="button"
                        className="game-action danger"
                        data-testid="game-endgame-confirm-yes"
                        disabled={session.endgame.active}
                        onClick={handlers.endgame}
                      >
                        <Power size={16} aria-hidden="true" />
                        {labels.gameEndgameConfirmYes}
                      </button>
                      <button
                        ref={endgamePair.cancelRef}
                        type="button"
                        className="game-action"
                        data-testid="game-endgame-confirm-no"
                        disabled={session.endgame.active}
                        onClick={endgamePair.cancel}
                      >
                        <X size={16} aria-hidden="true" />
                        {labels.gameEndgameConfirmNo}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    ref={endgamePair.triggerRef}
                    type="button"
                    className="game-action danger"
                    data-testid="game-endgame-open"
                    onClick={handlers.armEndgame}
                  >
                    <Power size={16} aria-hidden="true" />
                    {labels.gameEndgame}
                  </button>
                )}
                {session.endgame.active && (
                  <p className="game-status" data-tone="progress" role="status">
                    {labels.gameEndgameInProgress}
                  </p>
                )}
                {session.endgame.failure !== null && (
                  <p className="game-status" data-tone="danger" role="status">
                    {gameOperationFailureSentence(session.endgame.failure, labels.gameEndgameFailed)}
                  </p>
                )}
              </div>
            )}
          </PanelGroup>

          {/* Recovery. `controls.resumeAvailable` and `controls.retryResumeAvailable`
              are mutually exclusive (the derivation applies that rule), so this group
              offers the connection-restore action exactly once under exactly one
              honest name: `Resume game` before an attempt has failed, and the
              failure rollup `Retry`/`Cancel`/`Start new game` after one has
              (design/26 §4.1, design/104 §7). */}
          {(session.controls.resumeAvailable || session.controls.retryResumeAvailable) && (
            <PanelGroup id="game-group-recovery" title={labels.gameGroupRecovery}>
              <div className="game-actions">
                {session.controls.resumeAvailable && (
                  <button
                    type="button"
                    className="game-action primary"
                    data-testid="game-resume"
                    disabled={resume.active}
                    onClick={handlers.resume}
                  >
                    <Plug size={16} aria-hidden="true" />
                    {labels.gameResume}
                  </button>
                )}
                {session.controls.retryResumeAvailable && (
                  <button
                    type="button"
                    className="game-action primary"
                    data-testid="game-resume"
                    disabled={resume.active}
                    onClick={handlers.resume}
                  >
                    <RefreshCw size={16} aria-hidden="true" />
                    {labels.gameRetry}
                  </button>
                )}
                {/* Cancel and Start new game act on an attempt - its reconnect epoch,
                    its replacement - so they are offered exactly while there is one.
                    On a session the Host already reports as failed with no attempt of
                    this surface's own, both handlers refuse, so drawing them would be
                    two controls that do nothing when pressed. */}
                {session.controls.cancelResumeAvailable && (
                  <button
                    type="button"
                    className="game-action"
                    data-testid="game-resume-cancel"
                    disabled={resume.cancelActive}
                    onClick={handlers.resumeCancel}
                  >
                    <X size={16} aria-hidden="true" />
                    {labels.gameResumeCancel}
                  </button>
                )}
                {session.controls.createAvailable && (
                  <button
                    type="button"
                    className="game-action"
                    data-testid="game-create"
                    disabled={create.active}
                    // The form below is a region this control shows and hides, so the control
                    // carries the disclosure: which region it owns, and whether that region is
                    // open. Both read the state that renders the region, so neither can describe
                    // an openness the form does not have.
                    aria-expanded={create.formOpen}
                    aria-controls={GAME_CREATE_FORM_ID}
                    onClick={handlers.toggleCreateForm}
                  >
                    <Plus size={16} aria-hidden="true" />
                    {labels.gameCreate}
                  </button>
                )}
              </div>
              {resume.active && (
                <p className="game-status" data-tone="progress" role="status">
                  {labels.gameResumeInProgress}
                </p>
              )}
              {resume.failure !== null && (
                <p className="game-status" data-tone="danger" role="status">
                  {gameOperationFailureSentence(resume.failure, labels.gameResumeFailed)}
                </p>
              )}
              {resume.unavailable && (
                <p className="game-status" data-tone="warning" role="status">
                  {labels.gameResumeUnavailable}
                </p>
              )}
              {resume.cancelActive && (
                <p className="game-status" data-tone="progress" role="status">
                  {labels.gameResumeCancelInProgress}
                </p>
              )}
              {resume.cancelFailure !== null && (
                <p className="game-status" data-tone="danger" role="status">
                  {gameOperationFailureSentence(resume.cancelFailure, labels.gameResumeCancelFailed)}
                </p>
              )}
            </PanelGroup>
          )}

          {create.formOpen && (
            <form
              id={GAME_CREATE_FORM_ID}
              className="game-create-form"
              onKeyDown={preventImeFormSubmit}
              onSubmit={(event) => {
                event.preventDefault();
                handlers.create();
              }}
            >
              <h4>{labels.gameCreateFormTitle}</h4>
              <label>
                <span>{labels.gameCreateIntegration}</span>
                <span className="game-create-integration">{integrationId}</span>
              </label>
              <label>
                <span>{labels.gameCreateContinuityBinding}</span>
                <input
                  type="text"
                  value={create.continuityIdentity}
                  onChange={(event) => handlers.setContinuityIdentity(event.target.value)}
                  placeholder={labels.gameCreateContinuityBindingHint}
                />
              </label>
              {/* Stays on screen after a value is typed: the placeholder alone could not say
                  what leaving it empty means, and "she forgot me" is exactly that misreading. */}
              <p className="game-status" data-tone="info">
                {labels.gameCreateContinuityBindingExplain}
              </p>
              <button type="submit" className="game-action primary" disabled={create.active}>
                <Check size={16} aria-hidden="true" />
                {labels.create}
              </button>
              {create.active && (
                <p className="game-status" data-tone="progress" role="status">
                  {labels.gameCreateInProgress}
                </p>
              )}
              {create.failure !== null && (
                <p className="game-status" data-tone="danger" role="status">
                  {gameOperationFailureSentence(create.failure, labels.gameCreateFailed)}
                </p>
              )}
              {create.unavailable && (
                <p className="game-status" data-tone="warning" role="status">
                  {labels.gameCreateUnavailable}
                </p>
              )}
            </form>
          )}

          {companionInFarm && cabinHandoff}

          {/* The machine facts, demoted below the board: true and useful, but
              not what the surface is about. The capability summary is not here
              - the board above is its presentation. */}
          <PanelGroup id="game-group-connection" title={labels.gameGroupConnection} className="game-group-secondary">
            <ConnectionFacts game={game} labels={labels} />
          </PanelGroup>
        </>
      )}
    </section>
  );
}

/**
 * The typed connection and surface facts, demoted below the board: true and
 * useful, but not what the surface is about (design/26 §4.2). Each row is one
 * label plus its value, with the value's own status dot as decoration inside
 * the value. The capability summary is not a row here - the board is its
 * presentation - and the acting authority is the board's own card.
 */
function ConnectionFacts({ game, labels }: { game: GameBrowserStateV1; labels: Messages }) {
  const projection = game.game;
  return (
    <dl className="game-facts">
      <GameFact label={labels.gameFactConnection} dotTone={connectionDotTone(projection.connectionStatus)}>
        {connectionLabel(labels, projection.connectionStatus)}
      </GameFact>
      <GameFact label={labels.gameFactInstance}>{instanceLabel(labels, projection.instance)}</GameFact>
      <GameFact label={labels.gameFactWorld}>{projection.selectedWorld ?? labels.gameValueNone}</GameFact>
      <GameFact label={labels.gameFactSave}>{projection.selectedSave ?? labels.gameValueNone}</GameFact>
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

/**
 * The cabin handoff. Its outcomes are the panel's own status vocabulary, so an
 * admitted handoff reads as a positive result, a stale one as something to
 * retry, and an uncertain one as the one thing a player must not repeat. The
 * outcomes render above the list, exactly where the confirm button does not
 * move when one appears.
 *
 * `awaitsSession` splits the one outcome the Host cannot type for itself: a
 * cabin read that failed because no game session exists yet is the guide's own
 * next step ("here is what has to happen first"), while a read that failed with
 * a session in hand is a real failure and says so.
 *
 * The controls are not decided here: `deriveCabinHandoffActions`
 * (`../game-lifecycle-controls`) names the one step each state offers, and the
 * handoff's totality gate drives every kind through it. The panel renders that
 * step, so a state cannot be reachable with nothing to press and no sentence
 * saying what happens next.
 */
function CabinHandoff({
  state,
  labels,
  awaitsSession,
  launchLine,
  onConfirm,
  onRefresh,
  onReread,
}: {
  state: CabinViewState;
  labels: Messages;
  awaitsSession: boolean;
  /**
   * The panel's own post-launch asking, and the two `launching` shapes the projection's one word
   * cannot tell apart (`deriveCabinLaunchLine`): a cabin in hand, and nothing found yet while this
   * surface is still asking. It renders above the state's own sentence because it is the newer
   * fact, and because it says who is asking - the panel, until the budget is spent, and then the
   * player's own refresh control.
   */
  launchLine: CabinLaunchLine;
  onConfirm(choice: StardewCabinChoiceV1): void;
  /**
   * Re-read the cabin projection.
   *
   * Without this the panel could only ever show what was true at mount. Measured 2026-10-28: `readCabins()`
   * ran from one `useEffect` keyed on `ready`, so a player who started the game and loaded the farm SAW
   * `stardewCabinsUnavailable` forever - there is no poll and no game event stream. The only recovery was
   * reloading the browser, which loses the Game surface's own attachment.
   *
   * It is the SECOND chance, not the only path: an admitted launch now starts the panel's own bounded
   * wait (`GameSurface.tsx`, `CABIN_REREAD_MAX_ATTEMPTS`), and this control is what the budget's end
   * leaves the player - stated by `stardewCabinsLaunchWaitExpired`, which names it.
   */
  onRefresh(): void;
  /**
   * The panel's own authoritative read of the game, which is the step an unconfirmed
   * confirmation leaves: it sends no handoff command, and the attachment the Host
   * publishes once that confirmation landed is what answers the question.
   */
  onReread(): void;
}) {
  const actions = deriveCabinHandoffActions(state);
  // The state's declared copy, filtered by the conditions it carries.
  const sentences = CABIN_HANDOFF_SENTENCE[state.kind].filter((sentence) =>
    cabinSentenceShown(sentence, { state, awaitsSession }),
  );
  // `moved_in` is not a selection at all: she is in the farm, so the heading says whose cabin it is.
  const inHerCabin = state.kind === "moved_in";
  return (
    <section
      className="stardew-cabin-handoff game-subpanel"
      aria-label={inHerCabin ? labels.stardewCabinHers : labels.stardewCabinSelection}
      data-testid={inHerCabin ? "cabin-moved-in" : undefined}
    >
      <h4 className="section-subtitle">{inHerCabin ? labels.stardewCabinHers : labels.stardewCabinSelection}</h4>
      {/* The launch's own two readings. `reading` names the attempt the budget is on, so a panel that
          keeps asking says so instead of looking like a control that did nothing; `wait_expired` is
          the budget spent with no cabin, and it names the step that is left. */}
      {launchLine.kind === "reading" && (
        <p className="game-status" data-tone="progress" role="status" data-testid="cabin-launch-reading">
          {labels.stardewCabinsLaunchReading
            .replace("{{attempt}}", String(launchLine.attempt))
            .replace("{{attempts}}", String(launchLine.attempts))}
        </p>
      )}
      {launchLine.kind === "cabin_ready" && (
        <p className="game-status" data-tone="progress" role="status" data-testid="cabin-launch-found">
          {labels.stardewCabinsLaunchFound}
        </p>
      )}
      {launchLine.kind === "wait_expired" && (
        <p className="game-status" data-tone="action" role="status" data-testid="cabin-launch-wait-expired">
          {labels.stardewCabinsLaunchWaitExpired}
        </p>
      )}
      {/* The state's own copy, from `CABIN_HANDOFF_SENTENCE`: one declared sentence list per kind, filtered
          by the conditions the state carries. The words and the steps below them are two halves of one
          declaration in `../game-lifecycle-controls`, which is what lets a gate hold the words to the
          steps - the `uncertain` sentence that told the player to reload the page named a step no state
          offers, and markup alone could not be read for it. */}
      {sentences.map((sentence) => (
        <p
          key={sentence.key}
          className={sentence.as === "note" ? "game-subpanel-note" : "game-status"}
          data-tone={sentence.as === "note" ? undefined : sentence.tone}
          role="status"
          data-testid={cabinSentenceTestId(sentence)}
        >
          {cabinSentenceLabel(sentence.key, labels, state)}
        </p>
      ))}
      {/*
        Offered for BOTH unavailable shapes, and it is the only thing on this panel that can change the answer.
        The failing state and the not-yet state look identical to a player and have the same cure, so one
        control covers both rather than making the player work out which silence they are reading. It is also
        mounted for `missing`, which is where a farm with no cabin lands: reloading the page instead would drop
        the Host connection and this surface's own session attachment, so the instruction to reload destroyed the
        setup it belonged to.
      */}
      {actions.includes("read_cabins_again") && (
        <button type="button" className="game-secondary-action" onClick={onRefresh}>
          {labels.stardewCabinsRefresh}
        </button>
      )}
      {/* The one honest step out of an unconfirmed confirmation. It is not the cabin read:
          that would re-offer a confirm button the Host refuses for the life of this attempt
          (`stardew_cabin_confirmation_conflict`, because the confirmed choice is consumed).
          This sends no handoff command at all, and the sentence above it says what it can and
          cannot change, so a press that finds the same answer is a stated outcome rather than
          a control that quietly did nothing. */}
      {actions.includes("read_game_again") && (
        <button type="button" className="game-secondary-action" onClick={onReread}>
          <RefreshCw size={16} aria-hidden="true" />
          {labels.stardewCabinCheckGame}
        </button>
      )}
      {(state.kind === "choices" || state.kind === "confirming") && (
        <ul className="game-choice-list" data-testid="cabin-choice-list">
          {state.choices.map((choice) => (
            <li className="game-choice" key={choice.choiceHandle}>
              <span className="game-choice-label">{choice.displayLabel}</span>
              <button
                type="button"
                className="game-action"
                disabled={state.kind === "confirming"}
                aria-label={labels.stardewCabinConfirm}
                onClick={() => onConfirm(choice)}
              >
                <Check size={16} aria-hidden="true" />
                {labels.stardewCabinConfirm}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The marker a declared cabin sentence's line carries: the one a journey already reads, or its key. */
function cabinSentenceTestId(sentence: CabinSentence): string {
  return sentence.testId ?? `cabin-sentence-${sentence.key}`;
}

/**
 * One declared cabin sentence as the player reads it.
 *
 * `moved_in` is the only one carrying a value: the bound cabin's word as the Host published it with the attachment
 * (`GameSessionControls.cabinLabel`), so a page that never confirmed anything still names it. When the Host published
 * none the words fall back to "her cabin", never to a number the offer list happened to show. `recordLabel` is the
 * catalogue's own substitution, so the Chinese sentence and the Latin label do not run together.
 */
function cabinSentenceLabel(key: CabinSentenceKey, labels: Messages, state: CabinViewState): string {
  if (key !== "stardewCabinMovedIn") return labels[key];
  const cabin =
    state.kind === "moved_in" && state.cabinLabel !== null ? state.cabinLabel : labels.stardewCabinMovedInCabinUnknown;
  return recordLabel(labels.stardewCabinMovedIn, cabin);
}

/** The icon that decorates a board card. One declared icon family (lucide). */
function capabilityCardIcon(icon: CapabilityBoardCard["icon"]) {
  if (icon === "companion") return <Users size={16} aria-hidden="true" />;
  if (icon === "abilities") return <Sparkles size={16} aria-hidden="true" />;
  return <Hand size={16} aria-hidden="true" />;
}

/**
 * The companion capability board: what the companion can do with the player,
 * derived from the capability surface the composed game projection publishes.
 *
 * It is one line, and the facts behind it. The line is the whole board until the
 * player opens the disclosure: the published count when the game has answered,
 * and, when it has not, which of the two silences this is - a session with no game
 * in it, or a game that is here and has published nothing yet. The three cards
 * cost their height only to a player who asked for them (`board.cards`), so the
 * panel's first viewport spends itself on the step the player can take.
 *
 * The disclosure is the product's shared one (`.custom-disclosure`): the marker
 * is the chevron the JSX places, the row is the touch target every other
 * disclosure row is, and the open state is the browser's.
 */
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
