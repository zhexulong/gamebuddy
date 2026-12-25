import { ChevronRight } from "lucide-react";
import { type ReactElement, useEffect, useState } from "react";
import { type AppearanceChoice, isAppearanceChoice } from "../appearance";
import { assertNever } from "../assert-never";
import type { ChatModelRoute } from "../chat-model-route";
import { problemTextWithCode } from "../composed-problem-view";
import { type Locale, type messages, recordLabel, thinkingLevelDisplayLabel } from "../i18n";
import {
  CONNECTION_API_SHAPES,
  type MemoryChapterV1,
  type MemoryItemV1,
  type MemorySharedPremiseV1,
  type MemoryNoteV1,
  type TavernConnectionApiShapeV1,
  type TavernConnectionStateV1,
  type TavernConnectionThinkingLevelV1,
  type TavernConnectionV1,
  type TavernModelProfilesV1,
  type TavernModelProfileV1,
  TavernProblemError,
  type TavernVoiceDevicesV1,
  type TavernVoicePreferenceV1,
} from "../management-pipeline-api";
import { CONNECTION_THINKING_LEVELS as MODEL_PROFILE_THINKING_LEVEL_SUGGESTIONS } from "../model-thinking-levels.generated";
import { useArmedConfirmation } from "./armed-confirmation";
import { CONNECTION_API_SHAPE_LABELS } from "./connection-api-shape-labels";
import { connectionModelOptions } from "./connection-model-options";
import { fieldError } from "./field-error";
import { isImeProcessingKey, preventImeFormSubmit } from "./ime-composition";
import { type MemoryNotebookLabels, memoryNotebookLabels } from "./memory-notebook-labels";
import {
  MEMORY_CREATE_REFUSAL_ID,
  memoryChapterFieldId,
  memoryCreateFieldId,
  memoryRowFieldId,
} from "./memory-field-ids";
import { type MemoryMutationOutcome, SharedPremisesSection } from "./memory-shared-premises";
import { type DraftField, useChoiceDraft, useDraft, useDraftOverAuthority, useOpenDraft } from "./surface-drafts";

export type { MemoryMutationOutcome } from "./memory-shared-premises";

/**
 * One required field's press, and the sentence it says when the press cannot go out.
 *
 * Memory's three authoring editors hold one field each, so the question the world book's two forms
 * answer with `firstFieldAtFault` - which field does the press land on? - has exactly one answer
 * here, and this is that answer: the field the press is about is marked (`aria-invalid` from
 * `fieldError`, so the sentence is announced as well as painted) and takes the keyboard. The rule
 * behind it is the world book's, not a second one: a save the Host would refuse is not a reason to
 * take the control away, because a greyed button states a refusal and names nothing.
 *
 * `marked` gates the sentence only: the problem is recomputed from the draft on every render, so a
 * field the player fills loses its sentence as she types it rather than on the next press.
 */
function useRequiredField() {
  const [showProblem, setShowProblem] = useState(false);
  // Focus is requested through state because the sentence is rendered in the same press, so the
  // layout settles first.
  const [focusRequest, setFocusRequest] = useState<string | null>(null);

  useEffect(() => {
    if (focusRequest === null) return;
    document.getElementById(focusRequest)?.focus();
    setFocusRequest(null);
  }, [focusRequest]);

  return {
    marked: (message: string | null) => (showProblem ? message : null),
    /** Whether the press may go out; when it may not, it has just said what to fill in. */
    press: (message: string | null, fieldId: string): boolean => {
      if (message === null) {
        setShowProblem(false);
        return true;
      }
      setShowProblem(true);
      setFocusRequest(fieldId);
      return false;
    },
    /** A different record was opened in the same editor: the last press's sentence is not about it. */
    reset: () => setShowProblem(false),
  };
}

/**
 * The management panels (design/26 §4.2, design/28 §2), moved out of
 * ManagementApp so the composed player shell composes the same components
 * instead of re-implementing them. Nothing here decides capability: every panel
 * takes the validated Host read-back it must show and calls back for each
 * mutation, so an unpublished route renders as unavailable instead of a control the Host cannot serve.
 */
export type VoiceView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{
      kind: "ready";
      preference: TavernVoicePreferenceV1;
      devices: TavernVoiceDevicesV1 | null;
      pending: boolean;
    }>;

/**
 * The MIMO voice personas the picker offers, in the extension's own ids.
 *
 * The set is the vendored Voice extension's `MIMO_TTS_PERSONAS`
 * (vendor/pi-koe/src/mimo.ts:50): dialogue-web cannot import across that
 * submodule boundary at runtime, so this is the display-time mirror of it and
 * `tests/persona-catalogue-gate.test.mjs` pins the two identical - the list
 * can never drift silently. A persona the extension grows but this UI does not
 * know is still shown as its own id rather than lost (see the panel).
 */
export const MIMO_PERSONA_IDS = ["soft_maid", "gentle_maid", "energetic_youth", "steady_mature"] as const;

/**
 * The persona "System default" resolves to, declared once beside the ids it must
 * be one of.
 *
 * The label promises a default, so the product has to name the one it means: a
 * null persona reaches the Voice child as neither a voice nor a persona, and the
 * extension then has nothing to speak with (vendor/pi-koe/src/main.ts:105), which
 * is silence rather than a default. `soft_maid` is the catalogue's own companion
 * entry - the 深度求索娘 card persona, the character the product ships and the one
 * every vendor live-run script already falls back to (`GAMEBUDDY_MIMO_PERSONA ??
 * "soft_maid"`, e.g. vendor/pi-koe/scripts/run-player-release-gate.mjs:39) - so the
 * player who accepted voice hears the companion instead of nothing.
 *
 * The type pins it to the mirrored set (a non-member is a compile error) and
 * `tests/persona-catalogue-gate.test.mjs` pins that set to the vendored
 * extension's own catalogue, which is the part the type system cannot see.
 */
export const DEFAULT_MIMO_PERSONA_ID: (typeof MIMO_PERSONA_IDS)[number] = "soft_maid";

type MimoPersonaId = (typeof MIMO_PERSONA_IDS)[number];

/**
 * The catalogue's label per persona id. Each branch reads its key through
 * `labels.<key>` so the i18n parity gate can see the read; the union return type
 * makes a persona added without a label a compile error, the same way the `zh`
 * catalogue is pinned to the `en` keys.
 */
function personaLabel(personaId: MimoPersonaId, labels: ReturnType<typeof messages>): string {
  switch (personaId) {
    case "soft_maid":
      return labels.voicePersonaSoftMaid;
    case "gentle_maid":
      return labels.voicePersonaGentleMaid;
    case "energetic_youth":
      return labels.voicePersonaEnergeticYouth;
    case "steady_mature":
      return labels.voicePersonaSteadyMature;
    default:
      return assertNever(personaId);
  }
}

/** True when the id is one this picker knows, used only to keep an unknown id visible. */
function isKnownPersona(id: string): boolean {
  return (MIMO_PERSONA_IDS as readonly string[]).includes(id);
}

/**
 * Companion language state. The Host preference is the authority: the panel
 * adopts whatever it holds (so two browsers agree) and writes through it, never
 * keeping a local selection the durable store did not accept. The revision it
 * writes with is the one record's, held once (see `settingsRevisionRef`).
 */
export type LanguageView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; locale: string | null; pending: boolean }>;

/**
 * Appearance state. The same Host record and the same one revision: the panel adopts what the store
 * holds and writes through it, and the shell paints what the write came back with, so the control and
 * the page can never disagree about which appearance is in force.
 */
export type AppearanceView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; appearance: AppearanceChoice; pending: boolean }>;

/** Local Chinese semantic memory search state, read from the Host's embedding preference. */
export type EmbeddingView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; revision: number; enabled: boolean }>;

/** Long-term memory collection consent state, read from the Host's preference record. */
export type MemoryCollectionView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; revision: number; consent: "accepted" | "revoked"; decidedAtMs: number | null }>;

/**
 * Interface-language state. The same record, the same revision and the same rule as the appearance
 * above: the select shows what the store holds, a write is confirmed by its own read-back, and the
 * shell then repaints the interface in the language that came back.
 *
 * `locale` is null for a player who has never chosen, which is not a missing value to substitute: the
 * page follows the browser's own language in that case, and `uiLocale` beside it is what the page is
 * currently painting.
 */
export type UiLanguageView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; locale: Locale | null; pending: boolean }>;

/**
 * The languages the panel suggests for the companion. Suggestions only: the companion
 * language is the player's own BCP-47 tag, and the Host accepts any bounded tag. These
 * two are the ones this UI is itself localized for, so they are the useful starting
 * points. */
export const COMPANION_LANGUAGE_SUGGESTIONS = ["zh-CN", "en-US"] as const;

/**
 * The companion tag that corresponds to the UI's own language, used only to seed the
 * preference the first time (so the companion speaks what the player already sees).
 * Not a mapping the panel keeps applying: the two languages are separate choices. */
export function companionLocaleForUiLocale(locale: Locale): string {
  return locale === "en" ? "en-US" : "zh-CN";
}

/**
 * Connection panel state. `pending` is the one-management-mutation-at-a-time
 * guard: the durable document revision every mutation carries as its
 * compare-and-swap would otherwise turn a double click into a conflict.
 */
export type ConnectionView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{
      kind: "ready";
      state: TavernConnectionStateV1;
      pending: boolean;
      notice: "activation" | "busy" | "conflict" | null;
    }>;

/**
 * Model profiles state (design/28 §2.3). `pending` names the one surface whose
 * write is in flight: a second click would reuse the same durable revision and
 * manufacture a `settings_revision_conflict`. `notice` carries only closed
 * categories, and the panel always shows the durable read-back, never the local
 * choice.
 */
export type ModelProfilesView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{
      kind: "ready";
      profiles: TavernModelProfilesV1;
      pending: "chat" | "game" | null;
      notice: "conflict" | null;
    }>;

export type MemoryView =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{
      kind: "empty";
      projectionRevision: string;
      /** The continuity's narrative chapters; they exist independently of the Memory rows. */
      chapters: readonly MemoryChapterV1[];
      sharedPremises: readonly MemorySharedPremiseV1[];
      /** The companion's ongoing notes (aftermath / personal_thought), across save partitions. */
      notes: readonly MemoryNoteV1[];
    }>
  | Readonly<{
      kind: "ready";
      rows: readonly MemoryItemV1[];
      projectionRevision: string;
      chapters: readonly MemoryChapterV1[];
      sharedPremises: readonly MemorySharedPremiseV1[];
      notes: readonly MemoryNoteV1[];
    }>;

/**
 * The states a READ of the notebook can be in.
 *
 * `unknown` is the one that had no name: nothing has read the notebook yet, so nothing on this card is
 * known about it - not even that it is empty. It used to fall through the panel's chain into `ready`,
 * and the card then printed the count of a list no read had returned: a zero that means "not
 * measured" shown in the same sentence as the zero that means "measured, and empty".
 */
export const MEMORY_READ_STATES = Object.freeze([
  "unknown",
  "loading",
  "unavailable",
  "error",
  "empty",
  "ready",
] as const);

export type MemoryReadState = (typeof MEMORY_READ_STATES)[number];

/**
 * The two states that describe the player's own filter over rows a read DID return.
 *
 * They are not read states: a notebook can be `ready` and every row hidden behind the search at the
 * same time, and that is one render of one fact plus one narrowing - never two answers about the
 * notebook.
 */
export const MEMORY_ROW_NARROWINGS = Object.freeze(["filtered-empty", "search-empty"] as const);

export type MemoryRowNarrowing = (typeof MEMORY_ROW_NARROWINGS)[number];

/**
 * The one vocabulary `data-memory-state` carries, declared once.
 *
 * The attribute used to hold three: the notebook's count line wrote `empty`/`loading`/`error` and
 * wrote NOTHING when the notebook was ready (absence standing for a state), the row list wrote
 * `ready`, and the empty-filter placeholder wrote `filtered-empty`/`search-empty`. A reader of the
 * attribute - a person or a test - could not tell which of the three facts it had, and one render
 * carried `empty` from one vocabulary beside `ready` from another. Every element that names a state
 * now names one of these, and the two halves say which fact they are.
 */
export const MEMORY_NOTEBOOK_STATES = Object.freeze([...MEMORY_READ_STATES, ...MEMORY_ROW_NARROWINGS]);

export type MemoryNotebookState = MemoryReadState | MemoryRowNarrowing;
export type ConnectionForm = Readonly<{
  providerId: string;
  apiKey: string;
  baseUrl: string;
  /** Player-supplied API shape, used only by the escape hatch. */
  apiShape: TavernConnectionApiShapeV1;
  /**
   * The model id the player chose or typed. One field for every provider the player configures:
   * the curated catalogue is offered as suggestions and the endpoint's own listing is offered
   * beside them, and the probe decides whether the endpoint really serves what was named.
   */
  modelId: string;
  /**
   * Whether this endpoint needs a credential. Only a self-hosted entry lets the player state it; a
   * curated provider always needs one, so its answer here is always true.
   */
  apiKeyRequired: boolean;
}>;

/**
 * The thinking levels the panel suggests. They are suggestions only: the Host
 * forwards whatever the player typed to the embedded runtime, which clamps a
 * level the chosen model does not advertise (design/28 §2.3.5).
 */
export { MODEL_PROFILE_THINKING_LEVEL_SUGGESTIONS };

export function modelProfileProblemText(error: unknown, labels: ReturnType<typeof messages>): string {
  if (error instanceof TavernProblemError) {
    if (error.code === "settings_revision_conflict") return labels.modelProfilesRevisionConflict;
    if (error.code === "invalid_request") return labels.modelProfilesLevelRequired;
  }
  return problemTextWithCode(labels.failure, error, labels);
}

/**
 * One surface's model editor (design/28 §2.3). The player picks the thinking level; the
 * model itself is the active connection's, chosen where the endpoint that serves it is
 * configured, so this editor names no model.
 *
 * A model id used to live here, and it was a second spelling of a choice another record
 * owns: it could name a model no connection served, and nothing but the connection decides
 * whether a model exists. The controls always show the durable read-back, never the local
 * choice.
 */
export function ModelProfileEditor({
  surface,
  surfaceLabel,
  profile,
  labels,
  pending,
  draft,
  onSave,
}: Readonly<{
  surface: "chat" | "game";
  surfaceLabel: string;
  profile: TavernModelProfileV1;
  labels: ReturnType<typeof messages>;
  pending: "chat" | "game" | null;
  /**
   * The field's text, when the mount above owns it.
   *
   * It does on the Settings surface, which unmounts whenever the player looks at another one - so
   * a thinking level typed but not saved would be gone on the way back. The surface that shares
   * this editor between two records already has to hold the text itself; a caller that passes no
   * draft (the Game surface, the composer's drawer, both of which stay mounted) keeps the editor's
   * own state, which is exactly its own behaviour.
   */
  draft?: DraftField<string>;
  onSave: (thinkingLevel: string) => void;
}>): ReactElement {
  const [ownThinkingLevel, setOwnThinkingLevel] = useState(profile.thinkingLevel);
  // Adopt the durable profile whenever it changes: a save's read-back is the
  // only thing the editor ever shows. An owning draft decides that for itself, which is why this
  // effect is the local field's alone.
  useEffect(() => {
    setOwnThinkingLevel(profile.thinkingLevel);
  }, [profile.thinkingLevel]);
  const thinkingLevel = draft === undefined ? ownThinkingLevel : draft.value;
  const setThinkingLevel = draft === undefined ? setOwnThinkingLevel : draft.type;
  const busy = pending !== null;
  /*
   * The press is always offered (except while a request is in flight), and it names the field it cannot
   * honour instead of the control being withdrawn.
   *
   * It used to be `disabled={!busy && dirty && thinkingLevel.trim().length > 0}`, and the reason the
   * field was empty existed all along - `modelProfilesLevelRequired`, "Enter a thinking level." - on the
   * Host's `invalid_request` answer, which this form can never receive: the only press that could send
   * it is the press the empty field withdrew. The reason belongs to the field (the `fieldError` pair and
   * the sentence under it, the shape Memory's authoring forms use), and the keyboard lands on it.
   *
   * A press with nothing changed sends the level the field holds: "save" is what the control says, and
   * a press that silently did nothing would be the same defect wearing a different hat.
   */
  const press = useRequiredField();
  const levelFieldId = `model-profile-level-${surface}`;
  const problem = press.marked(thinkingLevel.trim().length === 0 ? labels.modelProfilesLevelRequired : null);
  const field = fieldError(problem, `model-profile-level-refusal-${surface}`);
  return (
    <form
      className="model-profile-editor"
      data-model-profile-surface={surface}
      onKeyDown={preventImeFormSubmit}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!press.press(thinkingLevel.trim().length === 0 ? labels.modelProfilesLevelRequired : null, levelFieldId))
          return;
        const sent = thinkingLevel.trim();
        draft?.release(sent);
        onSave(sent);
      }}
    >
      <h3>{surfaceLabel}</h3>
      {/* The field's label names the record it writes. `surfaceLabel` is already the card's own
          heading, so the label and the heading that scopes it cannot disagree. */}
      <label htmlFor={levelFieldId}>{recordLabel(labels.thinkingLevelOf, surfaceLabel)}</label>
      <input
        id={levelFieldId}
        className="form-input"
        list={`model-profile-thinking-levels-${surface}`}
        aria-invalid={field.invalid}
        aria-describedby={field.describedBy}
        value={thinkingLevel}
        disabled={busy}
        onChange={(event) => setThinkingLevel(event.target.value)}
      />
      <datalist id={`model-profile-thinking-levels-${surface}`}>
        {MODEL_PROFILE_THINKING_LEVEL_SUGGESTIONS.map((level) => (
          <option key={level} value={level} label={thinkingLevelDisplayLabel(labels, level)} />
        ))}
      </datalist>
      <div
        className="model-profile-presets"
        role="group"
        aria-label={`${recordLabel(labels.thinkingLevelOf, surfaceLabel)}`}
      >
        {MODEL_PROFILE_THINKING_LEVEL_SUGGESTIONS.map((level) => (
          <button
            key={level}
            type="button"
            className="small-button model-profile-preset-btn"
            aria-pressed={thinkingLevel.trim() === level}
            disabled={busy}
            onClick={() => {
              press.reset();
              setThinkingLevel(level);
            }}
          >
            {thinkingLevelDisplayLabel(labels, level)}
          </button>
        ))}
      </div>
      {problem === null ? null : (
        <p role="status" className="error-banner" id={field.id} data-model-profile-level-problem>
          {problem}
        </p>
      )}
      {/*
       * Named after its surface. A bare "Save" here would collide with every other
       * save on the management surface, which is ambiguous for a screen reader and
       * for anything that addresses the control by name.
       */}
      <button
        type="submit"
        className="small-button"
        aria-label={`${labels.modelProfilesApply} ${surfaceLabel}`}
        disabled={busy}
      >
        {labels.modelProfilesApply}
      </button>
    </form>
  );
}

export function ModelProfilesPanel({
  view,
  labels,
  drafts,
  onSave,
}: Readonly<{
  view: Extract<ModelProfilesView, { kind: "ready" }>;
  labels: ReturnType<typeof messages>;
  /** The two editors' text, owned by the surface that outlives them (see `ModelProfileEditor.draft`). */
  drafts: Readonly<{ chat: DraftField<string>; game: DraftField<string> }>;
  onSave: (surface: "chat" | "game", thinkingLevel: string) => void;
}>): ReactElement {
  return (
    <section className="management-settings-section" aria-label={labels.modelProfilesTitle} data-model-profiles>
      <h2>{labels.modelProfilesTitle}</h2>
      <p className="management-settings-hint" data-model-profiles-hint>
        {labels.modelProfilesHint}
      </p>
      {view.notice === "conflict" && (
        <p className="warning-banner" data-model-profiles-conflict>
          {labels.modelProfilesRevisionConflict}
        </p>
      )}
      <ModelProfileEditor
        surface="chat"
        surfaceLabel={labels.modelProfilesChat}
        profile={view.profiles.chat}
        labels={labels}
        pending={view.pending}
        draft={drafts.chat}
        onSave={(thinkingLevel) => onSave("chat", thinkingLevel)}
      />
      <ModelProfileEditor
        surface="game"
        surfaceLabel={labels.modelProfilesGame}
        profile={view.profiles.game}
        labels={labels}
        pending={view.pending}
        draft={drafts.game}
        onSave={(thinkingLevel) => onSave("game", thinkingLevel)}
      />
    </section>
  );
}

export function connectionProblemText(error: unknown, labels: ReturnType<typeof messages>): string {
  if (error instanceof TavernProblemError) {
    if (error.code === "dialogue_busy") return labels.connectionBusy;
    if (error.code === "connection_conflict") return labels.connectionRevisionConflict;
    if (error.code === "connection_not_ready") return labels.connectionActivateRequiresReady;
  }
  return problemTextWithCode(labels.failure, error, labels);
}

export function connectionReadinessText(
  readiness: TavernConnectionV1["readiness"],
  labels: ReturnType<typeof messages>,
): string {
  if (readiness === "ready") return labels.connectionReadinessReady;
  if (readiness === "failed") return labels.connectionReadinessFailed;
  if (readiness === "unconfigured") return labels.connectionReadinessUnconfigured;
  return labels.connectionReadinessConfigured;
}

/**
 * Maps one closed probe category to its player notice. The category is the
 * whole vocabulary a failed probe may produce; raw provider text never reaches
 * the browser in the first place.
 */
export function connectionFailureText(
  failure: TavernConnectionV1["failure"],
  labels: ReturnType<typeof messages>,
): string | null {
  if (failure === null) return null;
  const suffix = failure
    .split("_")
    .map((part) => `${part[0]!.toUpperCase()}${part.slice(1)}`)
    .join("");
  const key = `connectionFailure${suffix}` as
    | "connectionFailureInvalidEndpoint"
    | "connectionFailureNotConfigured"
    | "connectionFailureUnauthorized"
    | "connectionFailureNotFound"
    | "connectionFailureRateLimited"
    | "connectionFailureEndpointError"
    | "connectionFailureUnreachable"
    | "connectionFailureTimeout"
    | "connectionFailureInvalidResponse";
  return labels[key];
}

export function ConnectionSettingsPanel({
  connectionView,
  modelRoute,
  labels,
  onCreate,
  onTest,
  onActivate,
  onSelectModel,
  onRemove,
}: Readonly<{
  connectionView: Extract<ConnectionView, { kind: "ready" }>;
  /**
   * What a message the player sends from the Chat would reach a model through, from
   * `readChatModelRoute` - the ONE function that answers it, read here from the same two settings
   * projections this panel already needs. The section words itself from that answer instead of
   * deriving a second one from its own connection records: two readings of the same question is
   * how this surface once promised a model while the Chat settled a turn.
   *
   * `connection` is a send that works. `none` is "no provider at all" now that the product
   * supplies no gateway, and the section states the next step: bring a connection. It does not
   * distinguish "you configured nothing" from "the Host cannot serve the profile", because the
   * difference is not a difference in what the player must do.
   * `unknown` says nothing, because a read that did not answer is not evidence.
   */
  modelRoute: ChatModelRoute;
  labels: ReturnType<typeof messages>;
  onCreate: (form: ConnectionForm) => Promise<boolean>;
  onTest: (connectionId: string) => void;
  onActivate: (connectionId: string) => void;
  onSelectModel: (connectionId: string, modelId: string, thinkingLevel: TavernConnectionThinkingLevelV1) => void;
  onRemove: (connectionId: string) => void;
}>): ReactElement {
  const providerId = useChoiceDraft<string>("settings.connection-provider", "");
  const [apiKey, setApiKey] = useState("");
  // A self-hosted endpoint's own credential requirement, stated by the player. It starts at "needs
  // one" so a compatible gateway keeps working, and a local server is one click away from keyless.
  const apiKeyRequired = useOpenDraft("settings.connection-key-required", true);
  const baseUrl = useDraft("settings.connection-base-url", "");
  // The escape hatch is the one entry whose API shape the player chooses. The
  // OpenAI-compatible default is preselected because that is the entry's own
  // name; the value is always sent, never inferred by the Host.
  const apiShape = useChoiceDraft("settings.connection-api-shape", "openai-completions" as TavernConnectionApiShapeV1);
  const modelId = useDraft("settings.connection-model-id", "");

  const providers = connectionView.state.providers;
  // Nothing is preselected. This product ships no model endpoint, so a player who has configured
  // nothing must CHOOSE a provider they can actually fill in rather than be handed one: the form
  // opens on the empty choice, renders no field, and its save control stays disabled until a
  // provider is named. A default here is a claim that the product already has a channel, and it
  // does not.
  const selected = providers.find((entry) => entry.providerId === providerId.value);
  /**
   * What this provider's model field offers: what its endpoints served, what this Host states, and what
   * it documents as a starting point. One function answers it for both the field and the select's
   * pre-fill, so the two can never disagree about which ids exist (see `connectionModelOptions`).
   */
  const modelOptions = connectionModelOptions(selected, connectionView.state.connections);
  /**
   * Who supplies the selected entry's credential, as two facts that must never be
   * merged into one sentence.
   *
   * The environment connection is this product's own local gateway: an operator
   * runs it on this machine and its key lives in the operator's environment. No
   * amount of typing in this form can conjure one, so the sentence that must stand
   * here is "the operator provides it", not "enter your key". Every other entry
   * that needs a credential is the player's own account with that provider, and
   * `null` is the third honest case: a keyless local server needs none, and the
   * keyless line below already says so.
   */
  const credentialSource: "operator" | "player" | null =
    selected === undefined
      ? null
      : selected.environmentManaged
        ? "operator"
        : selected.setupFields.includes("apiKey") && apiKeyRequired
          ? "player"
          : null;

  return (
    <section className="management-settings-section" aria-label={labels.connectionSettings} data-connection-settings>
      <h2>{labels.connectionSettings}</h2>
      <>
        {/*
         * Only a connection there IS is read back here. With none, this row said
         * "Active connection: No connection selected" one line above the sentence
         * that says the same thing at length - the same fact twice, and the row
         * was 21 px plus a 12 px gap of the space between a new player and the
         * save control. The sentence below is the one that also says what to do
         * about it, so it is the one that stays.
         */}
        {connectionView.state.active !== null && (
          <dl className="management-settings-details" data-connection-active>
            <div>
              <dt>{labels.connectionActiveLabel}</dt>
              <dd data-connection-active-value>{connectionView.state.active.label}</dd>
            </div>
          </dl>
        )}
        {/*
         * The ordinary first hour, and it is not a fault: a player who has just installed the
         * product has no connection because they have not made one yet. It is stated as the
         * panel's own hint prose - secondary ink on the section's own canvas, the same treatment
         * `.management-settings-hint` gives every other "this is the state, here is what to do"
         * sentence in these sections - not as a `.warning-banner` plate of `--warning` gold over a
         * wash of the same gold.
         *
         * Which sentence it is comes from `readChatModelRoute`, the one function that answers
         * "would a send reach a model". This section does not derive a second answer from its own
         * records: `active === null` is true both when nothing is configured and when the Host
         * cannot serve the profile, and reading the records is exactly how this surface once
         * promised a model on a build whose Chat had no opinion at all. With `connection` a send
         * works and the section says only what it configures; otherwise it states the one fact the
         * player needs - she cannot answer until they bring a connection - and points at the form
         * directly below, which is where that happens. `unknown` says nothing, because a read that
         * did not answer is not evidence.
         */}
        {connectionView.state.active === null && modelRoute.kind !== "unknown" && (
          <p
            className="management-settings-hint"
            data-connection-no-selection
            data-connection-model-route={modelRoute.kind}
          >
            {modelRoute.kind === "connection" ? labels.connectionSetupNotice : labels.connectionNeedsYourKey}
          </p>
        )}
        {connectionView.notice === "activation" && (
          <p className="success-banner" data-connection-activated>
            {labels.connectionActivationNotice}
          </p>
        )}
        {connectionView.notice === "busy" && (
          <p className="warning-banner" data-connection-busy>
            {labels.connectionBusy}
          </p>
        )}
        {connectionView.notice === "conflict" && (
          <p className="warning-banner" data-connection-conflict>
            {labels.connectionRevisionConflict}
          </p>
        )}
        {/*
         * A mutation can be more than one Host call - a test that passes is enabled by the panel
         * itself - so the busy state is stated rather than implied by three disabled controls. The
         * player pressed once and is owed a sentence for the wait that press started.
         */}
        {connectionView.pending && (
          <p className="field-hint" role="status" data-connection-pending>
            {labels.connectionPending}
          </p>
        )}

        <form
          className="connection-form"
          data-connection-form
          onKeyDown={preventImeFormSubmit}
          onSubmit={(event) => {
            event.preventDefault();
            if (selected === undefined) return;
            void onCreate({
              providerId: selected.providerId,
              apiKey,
              baseUrl: baseUrl.value,
              apiShape: apiShape.value,
              modelId: modelId.value,
              // Only an entry that declares the answer may carry a `false`; every other provider
              // needs a credential, and a stale local answer must never relax that.
              apiKeyRequired: selected.setupFields.includes("apiKeyRequired") ? apiKeyRequired.value : true,
            }).then((saved) => {
              // The credential is write-only: a saved connection is never
              // readable back, so once it is stored the field must not keep
              // the secret in the document (the test's outerHTML scan finds
              // it there). Only a durable save clears it; a rejected save
              // keeps the typed value so the player can retry.
              if (saved) {
                // The credential is the one thing a save consumes: it is write-only, and leaving it in
                // the document is what the outerHTML scan finds. Every other field stays exactly as the
                // player left it - an entry they chose is still theirs to test, activate or correct, and
                // emptying the form would throw away the choice a save was answering.
                setApiKey("");
              }
            });
          }}
        >
          <label htmlFor="connection-provider">{labels.connectionProvider}</label>
          <select
            id="connection-provider"
            className="form-select"
            disabled={connectionView.pending}
            value={providerId.value}
            onChange={(event) => {
              const nextProviderId = event.target.value;
              providerId.type(nextProviderId);
              apiKeyRequired.type(true);
              // The only default worth pre-filling is one the endpoint itself served. Our curated
              // ids are suggestions: naming one silently would be claiming it exists.
              modelId.type(
                connectionModelOptions(
                  providers.find((entry) => entry.providerId === nextProviderId),
                  connectionView.state.connections,
                ).served[0] ?? "",
              );
            }}
          >
            {/*
             * The empty choice is a real option, not a label: the form has not been answered yet,
             * and a player who has configured nothing is told which providers they can fill in
             * instead of being pointed at a channel this product does not supply.
             */}
            <option value="" disabled>
              {labels.connectionProviderNone}
            </option>
            {providers.map((provider) => (
              <option key={provider.providerId} value={provider.providerId}>
                {provider.escapeHatch ? labels.connectionEscapeHatch : provider.label}
                {provider.environmentManaged ? ` — ${labels.connectionEnvironmentManaged}` : ""}
              </option>
            ))}
          </select>
          {selected?.escapeHatch === true && <p className="field-hint">{labels.connectionEscapeHatchHint}</p>}

          {credentialSource !== null && (
            // The credential story of the entry the player has selected, in the place
            // where they would look for a key to enter. Which of the two it is decides
            // the subject of the sentence: the operator's environment, or the player's
            // own account.
            <p className="field-hint" data-connection-credential-help={credentialSource}>
              {credentialSource === "operator"
                ? labels.connectionCredentialOperatorProvided
                : labels.connectionCredentialBringYourOwn}
            </p>
          )}

          {selected?.setupFields.includes("baseUrl") === true && (
            <>
              <label htmlFor="connection-base-url">{labels.connectionBaseUrl}</label>
              <input
                id="connection-base-url"
                className="form-input"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                disabled={connectionView.pending}
                placeholder={labels.connectionBaseUrlHint}
                value={baseUrl.value}
                onChange={(event) => baseUrl.type(event.target.value)}
              />
            </>
          )}

          {selected?.setupFields.includes("apiShape") === true && (
            <>
              <label htmlFor="connection-api-shape">{labels.connectionApiShape}</label>
              <select
                id="connection-api-shape"
                className="form-select"
                disabled={connectionView.pending}
                value={apiShape.value}
                onChange={(event) => apiShape.type(event.target.value as TavernConnectionApiShapeV1)}
              >
                {CONNECTION_API_SHAPES.map((shape) => (
                  <option key={shape} value={shape}>
                    {/*
                     * The wire value is the option's value and never its name: the protocol is a
                     * detail of the endpoint, and `bedrock-converse-stream` is not something a
                     * player should have to recognise. The map is typed over the closed list, so a
                     * protocol cannot reach the player as a slug.
                     */}
                    {labels[CONNECTION_API_SHAPE_LABELS[shape]]}
                  </option>
                ))}
              </select>
              <p className="field-hint">{labels.connectionApiShapeHint}</p>
            </>
          )}

          {/*
           * The endpoint's own credential requirement: only a self-hosted entry declares it,
           * because only the player knows whether the server they pointed at needs a key.
           */}
          {selected?.setupFields.includes("apiKeyRequired") === true && (
            <>
              <label htmlFor="connection-api-key-required">{labels.connectionApiKeyRequirement}</label>
              <select
                id="connection-api-key-required"
                className="form-select"
                disabled={connectionView.pending}
                value={apiKeyRequired.value ? "required" : "none"}
                onChange={(event) => apiKeyRequired.type(event.target.value === "required")}
              >
                <option value="required">{labels.connectionApiKeyRequirementYes}</option>
                <option value="none">{labels.connectionApiKeyRequirementNone}</option>
              </select>
              <p className="field-hint">{labels.connectionApiKeyRequirementHint}</p>
            </>
          )}

          {selected?.setupFields.includes("apiKey") === true && apiKeyRequired.value && (
            <>
              <label htmlFor="connection-api-key">{labels.connectionApiKey}</label>
              <input
                id="connection-api-key"
                className="form-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                disabled={connectionView.pending}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <p className="field-hint">{labels.connectionApiKeyWriteOnly}</p>
            </>
          )}

          {selected?.setupFields.includes("apiKey") === true && !apiKeyRequired.value && (
            <p className="field-hint" data-connection-keyless>
              {labels.connectionApiKeyNotRequired}
            </p>
          )}

          {selected?.setupFields.includes("modelId") === true && (
            <>
              <label htmlFor="connection-model-id">{labels.connectionModelId}</label>
              <input
                id="connection-model-id"
                className="form-input"
                type="text"
                // Everything this provider's endpoints have told us they serve. A picker and a text
                // field at once: choose one, or type any id the endpoint serves that no earlier probe
                // happened to list.
                list="connection-model-options"
                autoComplete="off"
                spellCheck={false}
                // The player names the model. It is never defaulted: the endpoint - not this panel -
                // decides which ids exist.
                required
                disabled={connectionView.pending}
                placeholder={labels.connectionModelIdHint}
                value={modelId.value}
                onChange={(event) => modelId.type(event.target.value)}
              />
              <datalist id="connection-model-options">
                {/*
                 * What one provider's endpoints told us they serve, at their last probe, and nothing
                 * else. GameBuddy ships no model endpoint, so it publishes no model id for one it does
                 * not run: an id guessed for `api.deepseek.com` only made the endpoint's honest
                 * `not_found` look like a broken key. A player types any id the endpoint serves.
                 */}
                {modelOptions.served.map((id) => (
                  <option key={`served-${id}`} value={id} label={labels.connectionModelServed} />
                ))}
                {/*
                 * The catalog's stated models, labelled as suggestions. An id appears in exactly one
                 * of these lists (see `connectionModelOptions`), so a served id is never shown here.
                 */}
                {modelOptions.catalog.map((id) => (
                  <option key={`catalog-${id}`} value={id} label={labels.connectionModelCatalog} />
                ))}
                {/*
                 * The endpoint's documented ids: the only list a first run has, because a probe needs
                 * a saved connection and saving needs a model id.
                 */}
                {modelOptions.suggested.map((id) => (
                  <option key={`suggested-${id}`} value={id} label={labels.connectionModelCatalog} />
                ))}
              </datalist>
              {/*
               * Both halves of the list state their own count, so the field never looks empty without
               * saying why. The served count is printed at zero too: 0 is a fact about this endpoint,
               * and the sentence below it names the only ordinary reason for it.
               */}
              <p className="field-hint" data-connection-served-count data-served={modelOptions.served.length}>
                {`${modelOptions.served.length} ${labels.connectionModelsServed}`}
              </p>
              {!modelOptions.probed && (
                <p className="field-hint" data-connection-not-probed>
                  {/*
                   * Which sentence is the truth here depends on whether there is a list to start
                   * from. With one, saving is possible and testing is the next step. With none - the
                   * ordinary state for an entry whose ids this product does not state - the field
                   * above is the only thing that can be answered first, so the sentence names the
                   * typed id and what the probe does with it. The previous wording told the player to
                   * save a form the field's own `required` attribute would not let them submit.
                   */}
                  {modelOptions.served.length + modelOptions.catalog.length + modelOptions.suggested.length === 0
                    ? labels.connectionModelNothingToOffer
                    : labels.connectionModelNotProbed}
                </p>
              )}
              {modelOptions.suggested.length > 0 && (
                <p className="field-hint" data-connection-suggested-count>
                  {`${modelOptions.suggested.length} ${labels.connectionModelsSuggested}`}
                </p>
              )}
              {modelOptions.catalog.length > 0 && (
                <p className="field-hint" data-connection-catalog-count>
                  {`${modelOptions.catalog.length} ${labels.connectionModelsCatalog}`}
                </p>
              )}
              <p className="field-hint">{labels.connectionModelSuggestionsHint}</p>
            </>
          )}

          {/*
           * An entry whose endpoint and credential both live in this machine's environment asks the
           * player for nothing, so there is nothing for this form to write. The submit is replaced by
           * the state rather than disabled: a disabled save standing where an action belongs reads as
           * "saving is unavailable right now", which is a different and untrue fact. Every entry the
           * player can fill in keeps the submit exactly as it was.
           */}
          {selected?.environmentManaged === true ? (
            <p className="field-hint" data-connection-no-save>
              {labels.connectionEnvironmentManagedNoSave}
            </p>
          ) : (
            <div className="composer-actions">
              <button
                type="submit"
                className="small-button"
                disabled={connectionView.pending || selected === undefined}
              >
                {labels.connectionSave}
              </button>
            </div>
          )}
        </form>

        {connectionView.state.connections.length > 0 && (
          <div data-connection-list>
            <h3>{labels.connectionListTitle}</h3>
            <ul className="connection-rows">
              {connectionView.state.connections.map((connection) => (
                <ConnectionRow
                  key={connection.connectionId}
                  connection={connection}
                  nothingActive={connectionView.state.active === null}
                  pending={connectionView.pending}
                  labels={labels}
                  onTest={onTest}
                  onActivate={onActivate}
                  onSelectModel={onSelectModel}
                  onRemove={onRemove}
                />
              ))}
            </ul>
          </div>
        )}
      </>
    </section>
  );
}

/**
 * One saved connection. `connectionId` is never rendered: every control keys
 * off it, but the player reads the provider label, the model and their own
 * base URL (design/28 §1, §5.1).
 */
export function ConnectionRow({
  connection,
  nothingActive,
  pending,
  labels,
  onTest,
  onActivate,
  onSelectModel,
  onRemove,
}: Readonly<{
  connection: TavernConnectionV1;
  /**
   * Whether this settings document has no active connection at all. It decides what the row's
   * sentence promises: with nothing active, a probe that passes is enabled by the panel, because
   * that is the one state where the player's next press has no channel to disturb.
   */
  nothingActive: boolean;
  pending: boolean;
  labels: ReturnType<typeof messages>;
  onTest: (connectionId: string) => void;
  onActivate: (connectionId: string) => void;
  onSelectModel: (connectionId: string, modelId: string, thinkingLevel: TavernConnectionThinkingLevelV1) => void;
  onRemove: (connectionId: string) => void;
}>): ReactElement {
  const failure = connectionFailureText(connection.failure, labels);
  // The row's removal is the product's armed pair (`armed-confirmation.ts`), not a bare button:
  // one press asks, the second answers, and a cancel or Escape leaves the record where it is.
  // It has to be armed because the record IS the credential - the key the player typed is
  // write-only from here on, so a removal that happened on the first press would destroy the one
  // value this screen can never read back to restore.
  const [removalArmed, setRemovalArmed] = useState(false);
  const removal = useArmedConfirmation(removalArmed, () => setRemovalArmed(false));
  const remove = (): void => {
    setRemovalArmed(false);
    onRemove(connection.connectionId);
  };
  // Offer exactly what the chosen model accepts. The Host refuses a level the model
  // does not advertise, so listing every level would hand the player options that
  // cannot be saved. The record's own `allowedThinkingLevels` is the authority.
  const levels: readonly TavernConnectionThinkingLevelV1[] =
    connection.allowedThinkingLevels.length > 0 ? connection.allowedThinkingLevels : ["high"];
  /**
   * The control this row asks the player to press, from the readiness the Host reported: an
   * untested record can only be tested, a tested one activated, an active one asks for nothing.
   * Derived from the same `readiness` that gates the activate control below, so the highlight
   * cannot disagree with what is pressable.
   */
  const nextAction: "test" | "activate" | null =
    connection.readiness !== "ready" ? "test" : connection.active ? null : "activate";
  const nextActionClass = (action: "test" | "activate"): string =>
    nextAction === action ? "small-button primary" : "small-button";
  return (
    <li className="connection-row" data-connection-row data-readiness={connection.readiness}>
      <dl className="management-settings-details">
        <div>
          <dt>{labels.connectionProvider}</dt>
          <dd>{connection.providerLabel}</dd>
        </div>
        <div>
          <dt>{labels.connectionModel}</dt>
          <dd>{connection.modelLabel}</dd>
        </div>
        {connection.baseUrl !== null && (
          <div>
            <dt>{labels.connectionBaseUrl}</dt>
            <dd data-connection-base-url>{connection.baseUrl}</dd>
          </div>
        )}
        <div>
          <dt>{labels.connectionReadiness}</dt>
          <dd>{connectionReadinessText(connection.readiness, labels)}</dd>
        </div>
        {/*
         * The test result, named where the endpoint and model fields it is about are. The
         * sentence is one closed probe category (`unauthorized`, `not_found`, `rate_limited`,
         * `endpoint_error`, `invalid_response`, `not_configured`, `unreachable`, `timeout`,
         * `invalid_endpoint`) and never provider text, because provider text never leaves the Host
         * in the first place.
         */}
        {failure !== null && (
          <div>
            <dt>{labels.connectionTestResult}</dt>
            <dd data-connection-failure>{failure}</dd>
          </div>
        )}
        {/*
         * How many models the endpoint said it serves, and whether the one this record names is
         * among them - read from the listing itself, not from the readiness flag, so it stays true
         * on the `not_found` this fact is most useful for.
         */}
        {connection.modelIds !== null && (
          <div>
            <dt>{labels.connectionModelOffered}</dt>
            <dd data-connection-model-count>
              {`${connection.modelIds.length} ${
                connection.modelIds.includes(connection.modelId)
                  ? labels.connectionModelsOfferedAmong
                  : labels.connectionModelsOfferedNotAmong
              }`}
            </dd>
          </div>
        )}
      </dl>
      {/* Why the control below is not the whole journey, and what it is. The sentence is the state's
          own fact: with nothing active a passing probe IS the enabling, so the row states that
          outcome before the press instead of leaving it as a reward for pressing; with another
          connection active the probe leaves that channel alone and activation stays the second
          act the player chooses. Rendered as text, because a tooltip is invisible to a touch player
          and unreachable for a keyboard player. */}
      {connection.readiness !== "ready" && (
        <p className="field-hint" data-connection-untested>
          {nothingActive ? labels.connectionTestEnablesNotice : labels.connectionActivateRequiresReady}
        </p>
      )}
      {/* The row's strip, and while its removal is armed the strip steps aside: the confirmation is
          the row's only action until it is answered, and it never shares a line with the controls it
          replaces (`armed-confirmation.ts`). */}
      {removalArmed ? (
        <div data-connection-remove-confirm onKeyDown={removal.onConfirmKeyDown} role="group">
          <p role="status" data-connection-remove-confirm-prompt>
            {labels.connectionRemoveConfirm.replace("{{provider}}", connection.providerLabel)}
          </p>
          <div className="composer-actions">
            <button
              type="button"
              className="small-button danger"
              data-connection-remove-confirm-yes
              disabled={pending}
              onClick={remove}
            >
              {labels.connectionRemoveConfirmYes}
            </button>
            {/* The safe answer holds the focus the pair opens with, so a stray Enter keeps the
                record and its key. */}
            <button
              ref={removal.cancelRef}
              type="button"
              className="small-button"
              data-connection-remove-confirm-no
              onClick={removal.cancel}
            >
              {labels.connectionRemoveConfirmNo}
            </button>
          </div>
        </div>
      ) : (
        <div className="composer-actions">
          {/*
           * What this endpoint actually served, once a probe has read it. The model a record names
           * is always an option, so the control never misrepresents the state it is showing, and
           * the list is offered rather than enforced: the probe still decides, on the next test.
           */}
          {connection.modelIds !== null && (
            <>
              <label className="visually-hidden" htmlFor={`connection-model-${connection.connectionId}`}>
                {labels.connectionModel}
              </label>
              <select
                id={`connection-model-${connection.connectionId}`}
                className="form-select"
                disabled={pending}
                value={connection.modelId}
                onChange={(event) =>
                  onSelectModel(connection.connectionId, event.target.value, connection.thinkingLevel)
                }
              >
                {[connection.modelId, ...connection.modelIds.filter((id) => id !== connection.modelId)].map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </>
          )}
          <label className="visually-hidden" htmlFor={`connection-level-${connection.connectionId}`}>
            {/* This select writes one saved connection's own level, so its label names that
              connection rather than restating the bare field word the two profile editors and
              this row were all announcing. */}
            {recordLabel(labels.thinkingLevelOf, connection.label)}
          </label>
          <select
            id={`connection-level-${connection.connectionId}`}
            className="form-select"
            disabled={pending}
            value={connection.thinkingLevel}
            onChange={(event) =>
              onSelectModel(
                connection.connectionId,
                connection.modelId,
                event.target.value as TavernConnectionThinkingLevelV1,
              )
            }
          >
            {levels.map((level) => (
              <option key={level} value={level}>
                {
                  {
                    off: labels.connectionLevelOff,
                    minimal: labels.connectionLevelMinimal,
                    low: labels.connectionLevelLow,
                    medium: labels.connectionLevelMedium,
                    high: labels.connectionLevelHigh,
                    xhigh: labels.connectionLevelXHigh,
                    max: labels.connectionLevelMax,
                  }[level]
                }
              </option>
            ))}
          </select>
          <button
            type="button"
            className={nextActionClass("test")}
            disabled={pending}
            onClick={() => onTest(connection.connectionId)}
          >
            {labels.connectionTest}
          </button>
          <button
            type="button"
            className={nextActionClass("activate")}
            disabled={pending || connection.readiness !== "ready" || connection.active}
            onClick={() => onActivate(connection.connectionId)}
          >
            {labels.connectionActivate}
          </button>
          <button
            ref={removal.triggerRef}
            type="button"
            className="small-button"
            data-connection-remove-arm
            disabled={pending || connection.active}
            title={connection.active ? labels.connectionRemoveActiveRefused : undefined}
            onClick={() => setRemovalArmed(true)}
          >
            {labels.connectionRemove}
          </button>
        </div>
      )}
    </li>
  );
}

/**
 * Human-readable name for a companion language tag. Tags this UI has a name for get it;
 * any other bounded tag is shown as the tag itself, because the panel must not claim a
 * language is one of two when the player chose something else.
 */
export function companionLanguageLabel(tag: string, labels: ReturnType<typeof messages>): string {
  const normalized = tag.toLowerCase();
  if (normalized === "zh-cn" || normalized === "zh") return labels.languageChinese;
  if (normalized === "en-us" || normalized === "en") return labels.languageEnglish;
  return tag;
}

export function LanguageSettingsPanel({
  languageView,
  uiLanguageView,
  uiLocale,
  labels,
  onSelectLanguage,
  onSelectUiLanguage,
}: Readonly<{
  languageView: LanguageView;
  uiLanguageView: UiLanguageView;
  uiLocale: Locale;
  labels: ReturnType<typeof messages>;
  onSelectLanguage: (locale: string) => void;
  onSelectUiLanguage: (locale: Locale) => void;
}>): ReactElement {
  const companionTag = languageView.kind === "ready" ? languageView.locale : null;
  /*
   * The field's text is a draft held by the shell, on top of the value the Host holds.
   *
   * Two things have to be true at once, and before this they fought: the projection still re-seeds
   * the field (it is what the Host holds, and a saved tag must show up), and it must never replace
   * what the player has typed but not saved. So the authority's tag is the seed on every render and
   * the store answers with the player's text whenever there is any - a typed `ja-JP` is not
   * overwritten by the stored `zh-CN`, which used to look like the save had been accepted.
   */
  const companionLanguage = useDraftOverAuthority("settings.companion-language", companionTag ?? "");
  const submit = (): void => {
    const next = companionLanguage.value.trim();
    if (next.length > 0 && next !== companionTag) onSelectLanguage(next);
  };
  return (
    <section className="management-settings-section" aria-label={labels.languageSettings} data-language-settings>
      <h2>{labels.languageSettings}</h2>
      <p>{labels.languageHint}</p>
      {languageView.kind === "loading" && <p>{labels.loading}</p>}
      {languageView.kind === "unavailable" && <p>{labels.languageUnavailable}</p>}
      {languageView.kind === "error" && <p>{labels.failure}</p>}
      {languageView.kind === "ready" && (
        <div className="voice-device-selector">
          <label htmlFor="companion-language">{labels.languageCompanionField}</label>
          {/*
           * A tag the player can type, not a two-option list. The suggestions name the
           * two languages this UI is itself localized for; any other bounded BCP-47 tag
           * saves just as well, and the committed value is shown as the tag itself.
           */}
          <input
            id="companion-language"
            className="form-input"
            list="companion-language-suggestions"
            disabled={languageView.pending}
            value={companionLanguage.value}
            placeholder={labels.languageCompanionPlaceholder}
            data-companion-language-value={companionTag ?? ""}
            onChange={(event) => companionLanguage.type(event.target.value)}
            onBlur={submit}
            onKeyDown={(event) => {
              if (isImeProcessingKey(event.nativeEvent)) return;
              if (event.key !== "Enter") return;
              event.preventDefault();
              submit();
            }}
          />
          <datalist id="companion-language-suggestions">
            {COMPANION_LANGUAGE_SUGGESTIONS.map((tag) => (
              <option key={tag} value={tag}>
                {tag === "zh-CN" ? labels.languageChinese : labels.languageEnglish}
              </option>
            ))}
          </datalist>
          {companionTag !== null && (
            <p className="management-settings-hint" data-companion-language-current>
              {companionLanguageLabel(companionTag, labels)}
            </p>
          )}
        </div>
      )}
      {/* The interface's own display language: a separate choice from the companion's, stored in
          the same Host record. The select is bound to what that record holds, and a write is only
          adopted once the store answered with it - the page repaints in the language the Host
          confirmed, never in the one the player just pressed. */}
      <div className="voice-device-selector">
        <label htmlFor="ui-language">{labels.languageUiField}</label>
        {uiLanguageView.kind === "loading" && <p className="management-settings-hint">{labels.loading}</p>}
        {uiLanguageView.kind === "unavailable" && (
          <p className="management-settings-hint">{labels.languageUiUnavailable}</p>
        )}
        {uiLanguageView.kind === "error" && <p className="management-settings-hint">{labels.failure}</p>}
        {uiLanguageView.kind === "ready" && (
          <>
            <select
              id="ui-language"
              className="form-select"
              value={uiLanguageView.locale ?? uiLocale}
              disabled={uiLanguageView.pending}
              data-ui-language-value={uiLanguageView.locale ?? "unset"}
              onChange={(event) => onSelectUiLanguage(event.target.value === "en" ? "en" : "zh-CN")}
            >
              <option value="zh-CN">{labels.languageChinese}</option>
              <option value="en">{labels.languageEnglish}</option>
            </select>
            <p className="management-settings-hint">{labels.languageUiHint}</p>
          </>
        )}
      </div>
    </section>
  );
}

export function AppearanceSettingsPanel({
  appearanceView,
  labels,
  onSelectAppearance,
}: Readonly<{
  appearanceView: AppearanceView;
  labels: ReturnType<typeof messages>;
  onSelectAppearance: (appearance: AppearanceChoice) => void;
}>): ReactElement {
  return (
    <section className="management-settings-section" aria-label={labels.appearanceSettings} data-appearance-settings>
      <h2>{labels.appearanceSettings}</h2>
      <p>{labels.appearanceHint}</p>
      {appearanceView.kind === "loading" && <p>{labels.loading}</p>}
      {appearanceView.kind === "unavailable" && <p>{labels.appearanceUnavailable}</p>}
      {appearanceView.kind === "error" && <p>{labels.failure}</p>}
      {appearanceView.kind === "ready" && (
        <div className="voice-device-selector">
          <label htmlFor="ui-appearance">{labels.appearanceField}</label>
          <select
            id="ui-appearance"
            className="form-select"
            value={appearanceView.appearance}
            disabled={appearanceView.pending}
            data-appearance-value={appearanceView.appearance}
            onChange={(event) => {
              const next = event.target.value;
              if (isAppearanceChoice(next)) onSelectAppearance(next);
            }}
          >
            <option value="system">{labels.appearanceSystem}</option>
            <option value="light">{labels.appearanceLight}</option>
            <option value="dark">{labels.appearanceDark}</option>
          </select>
        </div>
      )}
    </section>
  );
}

export function EmbeddingSettingsPanel({
  embeddingView,
  labels,
  onToggle,
  saving = false,
  notice = null,
}: Readonly<{
  embeddingView: EmbeddingView;
  labels: ReturnType<typeof messages>;
  onToggle: (enabled: boolean) => void;
  saving?: boolean;
  notice?: string | null;
}>): ReactElement {
  const refusal = fieldError(notice, "embedding-switch-refusal");
  return (
    <section className="management-settings-section" aria-label={labels.embeddingSettings} data-embedding-settings>
      <h2>{labels.embeddingSettings}</h2>
      <p className="management-settings-hint">{labels.embeddingHint}</p>
      {embeddingView.kind === "loading" && <p>{labels.loading}</p>}
      {embeddingView.kind === "unavailable" && <p>{labels.embeddingUnavailable}</p>}
      {embeddingView.kind === "error" && <p>{labels.failure}</p>}
      {embeddingView.kind === "ready" && (
        <div className="voice-device-selector">
          <label className="embedding-switch-field" htmlFor="embedding-enabled">
            <input
              id="embedding-enabled"
              type="checkbox"
              className="embedding-switch"
              {...({ switch: "" } as Record<string, string>)}
              role="switch"
              aria-checked={embeddingView.enabled}
              checked={embeddingView.enabled}
              disabled={saving}
              aria-invalid={refusal.invalid}
              aria-describedby={refusal.describedBy}
              data-embedding-value={embeddingView.enabled ? "on" : "off"}
              onChange={(event) => onToggle(event.currentTarget.checked)}
            />
            <span>{labels.embeddingSwitchLabel}</span>
          </label>
          <p className="management-settings-hint" data-embedding-status>
            {embeddingView.enabled ? labels.embeddingEnabledStatus : labels.embeddingDisabledStatus}
          </p>
          <p className="management-settings-hint">{labels.embeddingHintDetail}</p>
          {notice !== null && (
            <p role="status" className="error-banner" id={refusal.id} data-embedding-refusal>
              {notice}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function MemoryCollectionSettingsPanel({
  memoryCollectionView,
  labels,
  onToggle,
  saving = false,
  notice = null,
}: Readonly<{
  memoryCollectionView: MemoryCollectionView;
  labels: ReturnType<typeof messages>;
  onToggle: (consent: "accepted" | "revoked") => void;
  saving?: boolean;
  notice?: string | null;
}>): ReactElement {
  const refusal = fieldError(notice, "memory-collection-switch-refusal");
  const accepted = memoryCollectionView.kind === "ready" && memoryCollectionView.consent === "accepted";
  return (
    <section
      className="management-settings-section"
      aria-label={labels.memoryCollectionSettings}
      data-memory-collection-settings
    >
      <h2>{labels.memoryCollectionSettings}</h2>
      <p className="management-settings-hint">{labels.memoryCollectionHint}</p>
      {memoryCollectionView.kind === "loading" && <p>{labels.loading}</p>}
      {memoryCollectionView.kind === "unavailable" && <p>{labels.memoryCollectionUnavailable}</p>}
      {memoryCollectionView.kind === "error" && <p>{labels.failure}</p>}
      {memoryCollectionView.kind === "ready" && (
        <div className="voice-device-selector">
          <label className="embedding-switch-field" htmlFor="memory-collection-enabled">
            <input
              id="memory-collection-enabled"
              type="checkbox"
              className="embedding-switch"
              {...({ switch: "" } as Record<string, string>)}
              role="switch"
              aria-checked={accepted}
              checked={accepted}
              disabled={saving}
              aria-invalid={refusal.invalid}
              aria-describedby={refusal.describedBy}
              data-memory-collection-value={memoryCollectionView.consent}
              onChange={(event) => onToggle(event.currentTarget.checked ? "accepted" : "revoked")}
            />
            <span>{labels.memoryCollectionSwitchLabel}</span>
          </label>
          <p className="management-settings-hint" data-memory-collection-status>
            {accepted ? labels.memoryCollectionAcceptedStatus : labels.memoryCollectionRevokedStatus}
          </p>
          {memoryCollectionView.decidedAtMs !== null && (
            <p className="management-settings-hint" data-memory-collection-decided-at>
              {`${labels.memoryCollectionDecidedAt} ${new Date(memoryCollectionView.decidedAtMs).toLocaleString()}`}
            </p>
          )}
          {notice !== null && (
            <p role="status" className="error-banner" id={refusal.id} data-memory-collection-refusal>
              {notice}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export function VoiceSettingsPanel({
  voiceView,
  labels,
  onAccept,
  onRevoke,
  onSelectDevice,
  onSelectPersona,
}: Readonly<{
  voiceView: VoiceView;
  labels: ReturnType<typeof messages>;
  onAccept: () => void;
  onRevoke: () => void;
  onSelectDevice: (deviceId: string | null) => void;
  onSelectPersona: (persona: string | null) => void;
}>): ReactElement {
  return (
    <details className="management-settings-section" data-voice-settings>
      <summary>
        <ChevronRight className="settings-region-chevron" size={16} aria-hidden="true" />
        <h2>{labels.voiceSettings}</h2>
      </summary>
      <p>{labels.voiceDisclosure}</p>
      {voiceView.kind === "loading" && <p>{labels.loading}</p>}
      {voiceView.kind === "unavailable" && <p>{labels.voiceSettingsUnavailable}</p>}
      {voiceView.kind === "error" && <p>{labels.failure}</p>}
      {voiceView.kind === "ready" && (
        <>
          <dl className="management-settings-details">
            <div>
              <dt>{labels.voiceConsent}</dt>
              <dd>
                {
                  labels[
                    `voiceConsent${voiceView.preference.consent[0].toUpperCase()}${voiceView.preference.consent.slice(1)}` as
                      | "voiceConsentUndecided"
                      | "voiceConsentAccepted"
                      | "voiceConsentRevoked"
                  ]
                }
              </dd>
            </div>
            <div>
              <dt>{labels.voiceDisclosureVersion}</dt>
              <dd>{voiceView.preference.disclosureVersion ?? labels.voiceDisclosureUndisclosed}</dd>
            </div>
          </dl>
          <div className="composer-actions">
            <button
              type="button"
              className="small-button"
              onClick={onAccept}
              disabled={voiceView.pending || voiceView.preference.consent === "accepted"}
            >
              {labels.voiceAccept}
            </button>
            <button
              type="button"
              className="small-button"
              onClick={onRevoke}
              disabled={voiceView.pending || voiceView.preference.consent === "revoked"}
            >
              {labels.voiceRevoke}
            </button>
          </div>
          <div className="voice-device-selector">
            <label htmlFor="voice-output-device">{labels.voiceOutputDevice}</label>
            <select
              id="voice-output-device"
              className="form-select"
              disabled={voiceView.pending}
              value={voiceView.preference.outputDevice ?? ""}
              onChange={(event) => onSelectDevice(event.target.value === "" ? null : event.target.value)}
            >
              {/* The Windows default endpoint is always selectable and maps
                  to `outputDevice: null` (resolve at each open), so a pinned
                  endpoint can always be released — even when enumeration
                  currently returns nothing. */}
              <option value="">{labels.voiceDefaultOutput}</option>
              {(voiceView.devices?.devices ?? []).map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
              {voiceView.preference.outputDevice !== null &&
                !(voiceView.devices?.devices ?? []).some(
                  (device) => device.id === voiceView.preference.outputDevice,
                ) && (
                  // The persisted pin outlives one enumeration (endpoint
                  // unplugged or the gateway is temporarily unavailable). The
                  // effective selection must stay visible instead of silently
                  // rendering an empty select; it is shown, not re-offered.
                  <option key={voiceView.preference.outputDevice} value={voiceView.preference.outputDevice} disabled>
                    {labels.voicePinnedOutputUnlisted}
                  </option>
                )}
            </select>
          </div>
          <div className="voice-device-selector">
            <label htmlFor="voice-persona">{labels.voicePersona}</label>
            <select
              id="voice-persona"
              className="form-select"
              disabled={voiceView.pending}
              value={voiceView.preference.persona ?? ""}
              onChange={(event) => onSelectPersona(event.target.value === "" ? null : event.target.value)}
            >
              {/* No persona is "System default", and the option names the
                  persona that default resolves to: the launcher sends the
                  product's own default persona for an unset choice, so the
                  label says whose voice the player will hear instead of
                  promising a default it does not name. */}
              <option value="">
                {labels.voicePersonaDefault.replace("{{persona}}", personaLabel(DEFAULT_MIMO_PERSONA_ID, labels))}
              </option>
              {MIMO_PERSONA_IDS.map((personaId) => (
                <option key={personaId} value={personaId}>
                  {personaLabel(personaId, labels)}
                </option>
              ))}
              {voiceView.preference.persona !== null && !isKnownPersona(voiceView.preference.persona) && (
                // The extension can grow a persona this UI does not know: the
                // persisted selection stays visible as its own id instead of
                // rendering an empty select. Shown, not re-offered.
                <option key={voiceView.preference.persona} value={voiceView.preference.persona}>
                  {voiceView.preference.persona}
                </option>
              )}
            </select>
            <p className="management-settings-hint">{labels.voicePersonaHint}</p>
          </div>
        </>
      )}
    </details>
  );
}

export const MEMORY_STATUS_LABELS: Readonly<Record<string, { en: string; zh: string }>> = {
  active: { en: "Active", zh: "活跃" },
  permanent: { en: "Permanent", zh: "长期" },
  archived: { en: "Archived", zh: "已归档" },
};

/**
 * The one dimension the Memory audit filters on. The Host has separated
 * `origin: "player" | "companion"` all along, so the panel offers exactly that
 * split and nothing else: a player asking "what did she remember on her own"
 * reads one list instead of scanning a mixed one. No other dimension is
 * invented here, because the Host publishes no other one.
 */
type MemoryOriginFilter = "all" | "player" | "companion" | "archived";

/** The panel heading, which also names the filter group below it. */
const MEMORY_TITLE_ID = "tavern-memory-title";

/**
 * What one `memory.mutate` attempt did, as the control that sent it needs to know.
 *
 * `void` was the old answer, and it made "did it land?" unknowable at the control: every field that
 * cleared itself did so before the request settled, so an offline write or a refusal destroyed what
 * the player typed. `refused` carries the same sentence the panel reports, so a control with a
 * field can say it beside the text it kept.
 */

/**
 * Which of the read's states a view is.
 *
 * A `switch` rather than a chain of ternaries, because the chain's last arm was `ready`: every member
 * nobody had thought about was silently reported as a read that found a notebook, and `idle` - the one
 * state in which nothing has been read at all - was the member that fell through it. An exhaustive
 * switch makes a forgotten member a compile error instead.
 */
export function memoryNotebookState(memoryView: MemoryView): MemoryReadState {
  switch (memoryView.kind) {
    case "idle":
      return "unknown";
    case "loading":
      return "loading";
    case "unavailable":
      return "unavailable";
    case "error":
      return "error";
    case "empty":
      return "empty";
    case "ready":
      return "ready";
    default:
      return assertNever(memoryView);
  }
}

/**
 * The notebook card's sentence, and the count it may print, for one state.
 *
 * `count` is `null` for every state no read produced the rows in - `unknown`, `loading`,
 * `unavailable`, `error` - so the card cannot print a number nobody measured. The empty and ready
 * sentences both carry their figure as text, because a count that exists only as an element attribute
 * is not something a player can read.
 */
export function memoryNotebookReading(
  state: MemoryReadState,
  rows: number,
  notebook: MemoryNotebookLabels,
  loadingText: string,
): Readonly<{ text: string; count: number | null }> {
  switch (state) {
    case "unknown":
      return { text: notebook.unknown, count: null };
    case "loading":
      return { text: loadingText, count: null };
    case "unavailable":
      return { text: notebook.unavailable, count: null };
    case "error":
      return { text: notebook.failed, count: null };
    case "empty":
      return { text: notebook.empty.replace("{{count}}", String(rows)), count: rows };
    case "ready":
      return { text: notebook.count.replace("{{count}}", String(rows)), count: rows };
    default:
      return assertNever(state);
  }
}

export function MemoryPanel({
  memoryView,
  labels,
  locale,
  onRefresh,
  mutationAvailable,
  onMutate,
}: Readonly<{
  memoryView: MemoryView;
  labels: ReturnType<typeof messages>;
  locale: Locale;
  onRefresh: () => void;
  mutationAvailable: boolean;
  onMutate: (
    input:
      | { operation: "create"; content: string }
      | { operation: "update"; handle: string; content: string }
      | { operation: "archive"; handle: string }
      | { operation: "restore"; handle: string }
      | { operation: "delete"; handle: string }
      | { operation: "pin"; handle: string }
      | { operation: "unpin"; handle: string }
      | { operation: "dismiss_note"; handle: string }
      | { operation: "lock_note"; handle: string }
      | { operation: "unlock_note"; handle: string }
      | { operation: "update_chapter"; handle: string; content: string }
      | { operation: "delete_chapter"; handle: string }
      | { operation: "shared_premises_edit"; saveId: string; content: string }
      | { operation: "shared_premises_pause"; saveId: string; paused: boolean }
      | { operation: "shared_premises_lock"; saveId: string; locked: boolean },
  ) => Promise<MemoryMutationOutcome>;
}>): ReactElement {
  const statusText = (status: string, pinned: boolean, origin: string): string => {
    const base = MEMORY_STATUS_LABELS[status]?.[locale === "zh-CN" ? "zh" : "en"] ?? status;
    const pinnedLabels = [labels.memoryPinnedLocked, labels.memoryPinned];
    return pinned ? `${base} · ${pinnedLabels[origin === "player" ? 0 : 1]}` : base;
  };
  // The filter is presentation state, not a projection: switching it re-reads
  // nothing, and the mounted rows are what it narrows.
  const [originFilter, setOriginFilter] = useState<MemoryOriginFilter>("all");
  // The search is the same kind of state: the rows are read once, and typing asks
  // the Host for nothing. It composes with the origin chips - both narrow the one
  // list in hand - so a player can look for a word inside one slice.
  const [search, setSearch] = useState("");
  // Manual authoring is real (`memory.mutate`) but secondary: it is the one
  // control a player has to open, so the surface reads as the companion's own
  // notebook rather than as a form the player fills. The open state belongs to the shell: this
  // panel unmounts whenever the player looks at another surface, and a form that re-opens collapsed
  // puts the words the player typed out of reach even when they still exist.
  const authoringOpen = useOpenDraft("memory.authoring-open", false);
  // Which chapter is being corrected, and the player's own words for it. Both are the SHELL's, for
  // the reason the world book's editor is: this panel unmounts whenever the player looks at another
  // surface (`shownSurface === …` in `ComposedReferenceGameApp`), so a `useState` here took a
  // half-typed correction with it and brought the row back CLOSED - which does not lose the words so
  // much as make them unreachable. The open row is keyed by the chapter's own handle and its words by
  // that same handle, so a correction belongs to the chapter it was typed on and reopening finds it
  // where it was left. `""` is no row, because a chapter handle is never empty.
  const chapterEditOpen = useChoiceDraft<string>("memory.chapter-open", "");
  const rows = memoryView.kind === "ready" ? memoryView.rows : [];
  const chapters = memoryView.kind === "ready" || memoryView.kind === "empty" ? memoryView.chapters : [];
  const sharedPremises = memoryView.kind === "ready" || memoryView.kind === "empty" ? memoryView.sharedPremises : [];
  const notes = memoryView.kind === "ready" || memoryView.kind === "empty" ? memoryView.notes : [];
  /** The chapter whose correction is open, or `null` when no row is (or its row is gone). */
  const openChapter = chapters.find((chapter) => chapter.handle === chapterEditOpen.value) ?? null;
  const correctingHandle = openChapter === null ? null : openChapter.handle;
  // Seeded from the open chapter's own body, so an untouched editor shows what the Host holds and a
  // correction the player typed WINS over it until the save that carries it lands.
  const chapterDraft = useDraft(`memory.chapter.${correctingHandle ?? "closed"}`, openChapter?.content ?? "");
  // Why the last chapter save was refused, shown beside the draft that is still in the field. The
  // refusal is a fact about one request rather than the player's words, so it stays with the mount.
  const [chapterRefusal, setChapterRefusal] = useState<string | null>(null);
  const [chapterSaving, setChapterSaving] = useState(false);
  /*
   * What the correction's press says when the field it is about is empty. Only one chapter is being
   * corrected at a time, so this press state belongs to the panel rather than to the row; the field
   * the sentence is about is named by the open chapter's own id.
   */
  const chapterPress = useRequiredField();
  const chapterProblem = chapterPress.marked(
    chapterDraft.value.trim().length === 0 ? labels.memoryChapterRequired : null,
  );
  const needle = search.trim().toLowerCase();
  const hasArchived = rows.some((item) => item.status === "archived");
  const effectiveFilter = originFilter === "archived" && !hasArchived ? "all" : originFilter;
  const visibleRows = rows.filter(
    (item) =>
      (effectiveFilter === "archived"
        ? item.status === "archived"
        : effectiveFilter === "all" || item.origin === effectiveFilter) &&
      (needle.length === 0 || item.title.toLowerCase().includes(needle) || item.content.toLowerCase().includes(needle)),
  );
  // The notebook's own words, selected by this mount's locale.
  const notebook = memoryNotebookLabels(locale);

  // The notebook card is the surface's first line, and its number is the
  // projection the Host just returned - never an optimistic local count. With
  // nothing written yet the card still says what the notebook is and how it
  // fills - the player asking her to keep something - so an empty projection
  // reads as "not yet" rather than as a blank form or as a promise of a writer
  // production does not run. Both sentences carry that number as text, because
  // a count that exists only as an element attribute is not something a player
  // can read.
  const readState = memoryNotebookState(memoryView);
  const notebookReading = memoryNotebookReading(readState, rows.length, notebook, labels.loading);
  // The rows this render was given are a read the notebook has already reported as ready, so the
  // placeholder that hides all of them describes the player's filter and nothing else.
  const filterPlaceholder: MemoryRowNarrowing = needle.length === 0 ? "filtered-empty" : "search-empty";
  return (
    <section className="tavern-memory-section" aria-label={notebook.title} data-memory-panel>
      <div className="tavern-memory-header">
        <h2 className="tavern-memory-title" id={MEMORY_TITLE_ID}>
          {notebook.title}
        </h2>
        <button type="button" className="small-button" onClick={onRefresh} title={labels.refreshMemory}>
          {labels.refreshMemory}
        </button>
      </div>
      {/*
        The notebook card: the notebook, its promise, and the real accumulated
        count. The same card whether the notebook has entries or not, so a player
        who has just started still learns how it fills - the feature says it
        exists by behaving, not by explaining itself.
      */}
      <aside className="memory-notebook" data-memory-notebook>
        <p className="memory-notebook-promise">{notebook.promise}</p>
        <p
          className="memory-notebook-count"
          data-memory-state={readState}
          data-memory-count={notebookReading.count ?? undefined}
        >
          {notebookReading.text}
        </p>
      </aside>
      <SharedPremisesSection
        entries={sharedPremises}
        locale={locale}
        mutationAvailable={mutationAvailable}
        onMutate={onMutate}
      />
      {notes.length > 0 && (
        <section className="memory-notes" aria-label={labels.memoryNotes} data-memory-notes>
          <h3 className="memory-chapters-title">{labels.memoryNotes}</h3>
          <ul className="memory-note-list">
            {notes.map((note) => (
              <li
                key={note.handle}
                className="memory-note"
                data-memory-note={note.kind}
                data-memory-note-locked={note.locked}
              >
                <div className="memory-note-head">
                  <span className="memory-note-kind" data-memory-note-kind={note.kind}>
                    {note.kind === "aftermath"
                      ? labels.memoryNoteAftermath
                      : note.kind === "personal_thought"
                        ? labels.memoryNotePersonalThought
                        : labels.memoryNoteUnclassified}
                  </span>
                  <span
                    className="memory-note-scope"
                    data-memory-note-scope={note.saveId === null ? "continuity" : "save"}
                  >
                    {note.saveId === null
                      ? labels.memoryNoteContinuityScope
                      : `${labels.memoryNoteSaveScope}: ${note.saveId}`}
                  </span>
                  {note.locked && <span className="memory-note-badge">{labels.memoryNoteLocked}</span>}
                </div>
                <p>{note.content}</p>
                {mutationAvailable && (
                  <div className="composer-actions">
                    <button
                      type="button"
                      className="small-button"
                      data-memory-note-lock={note.locked ? "release" : "lock"}
                      onClick={() => {
                        void onMutate({ operation: note.locked ? "unlock_note" : "lock_note", handle: note.handle });
                      }}
                    >
                      {note.locked ? labels.memoryUnpin : labels.memoryPin}
                    </button>
                    <button
                      type="button"
                      className="small-button danger"
                      data-memory-note-dismiss
                      onClick={() => {
                        void onMutate({ operation: "dismiss_note", handle: note.handle });
                      }}
                    >
                      {labels.memoryNoteDismiss}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {chapters.length > 0 && (
        <section className="memory-chapters" aria-label={labels.memoryChapters} data-memory-chapters>
          <h3 className="memory-chapters-title">{labels.memoryChapters}</h3>
          <p className="memory-chapters-hint">{labels.memoryChaptersHint}</p>
          <ul className="memory-chapter-list">
            {chapters.map((chapter) => {
              // Two facts, two badges. The lifecycle says what the row IS in her long story - a chapter the
              // fold sealed while it stands, a kept tombstone once removed - and the provenance says whose
              // words the body holds once the player has corrected it. They used to share one label over one
              // union, so a corrected chapter could only render as "corrected" and no longer showed that it
              // was a chapter she had written at all: the correction had overwritten the lifecycle.
              const lifecycle = chapter.status === "deleted" ? labels.memoryChapterDeleted : labels.memoryChapterSealed;
              // One correction per row: the message id names the row's own handle, so two chapters refused
              // together do not both describe the first one. It is the field's one sentence either way -
              // what the press found missing, or what the Host answered.
              const correctionError = fieldError(
                chapterProblem ?? chapterRefusal,
                `memory-chapter-refusal-${chapter.handle}`,
              );
              return (
                <li key={chapter.handle} className="memory-chapter" data-memory-chapter={chapter.status}>
                  <div className="memory-chapter-head">
                    <h4 className="memory-chapter-name">{chapter.title}</h4>
                    <span className="memory-chapter-span">{chapter.span}</span>
                    <span className="memory-chapter-badge" data-memory-chapter-badge={chapter.status}>
                      {lifecycle}
                    </span>
                    {/*
                      The correction sits BESIDE the lifecycle rather than in its place, because both are
                      true of the same row. A removed chapter does not carry it: the removal already says
                      whose act took the chapter out, and stacking "you corrected this" on a tombstone would
                      claim an edit where the player made a removal.
                    */}
                    {chapter.editedByPlayer && chapter.status !== "deleted" && (
                      <span className="memory-chapter-badge" data-memory-chapter-provenance="player">
                        {labels.memoryChapterEdited}
                      </span>
                    )}
                  </div>
                  {correctingHandle === chapter.handle ? (
                    <div className="memory-chapter-correct">
                      <div>
                        <textarea
                          id={memoryChapterFieldId(chapter.handle)}
                          className="form-textarea"
                          aria-label={labels.memoryChapterEdit}
                          aria-invalid={correctionError.invalid}
                          aria-describedby={correctionError.describedBy}
                          value={chapterDraft.value}
                          onChange={(event) => chapterDraft.type(event.target.value)}
                          rows={3}
                        />
                        {/* What the press says when it cannot be honoured, under the field it is
                              about: the words stay where they were typed, and a chapter with no words
                              is named rather than the control being withdrawn. */}
                        {chapterProblem === null ? null : (
                          <p role="status" className="error-banner" id={correctionError.id} data-memory-chapter-problem>
                            {chapterProblem}
                          </p>
                        )}
                      </div>
                      {/* The refusal sits under the draft it is about: the words stay in the
                            field, and the correction closes only once the Host kept it. */}
                      {chapterRefusal !== null && (
                        <p role="status" className="error-banner" id={correctionError.id} data-memory-chapter-refusal>
                          {chapterRefusal}
                        </p>
                      )}
                      <div className="memory-chapter-actions">
                        <button
                          type="button"
                          className="small-button"
                          data-memory-chapter-save
                          disabled={chapterSaving}
                          onClick={() => {
                            // This press is a new attempt, so the last answer's sentence is not about
                            // it - and a field has one sentence on screen at a time.
                            setChapterRefusal(null);
                            if (
                              !chapterPress.press(
                                chapterDraft.value.trim().length === 0 ? labels.memoryChapterRequired : null,
                                memoryChapterFieldId(chapter.handle),
                              )
                            )
                              return;
                            const sent = chapterDraft.value;
                            setChapterSaving(true);
                            void (async () => {
                              try {
                                const outcome = await onMutate({
                                  operation: "update_chapter",
                                  handle: chapter.handle,
                                  content: sent,
                                });
                                if (outcome.kind === "saved") {
                                  setChapterRefusal(null);
                                  // Released only if the field still holds what this save sent: text typed
                                  // during the request is the player's, and the editor keeps it for the
                                  // retry rather than closing over it.
                                  chapterDraft.release(sent);
                                  chapterEditOpen.clear();
                                } else setChapterRefusal(outcome.text);
                              } catch {
                                // A rejection is an answer that never arrived, and the write is not known to
                                // have landed: the words stay in the field and the line says the attempt failed.
                                setChapterRefusal(labels.failure);
                              } finally {
                                // The one terminal path. It sat after the await, so a rejection left the
                                // button saying "saving" with no sentence beside it - disabled for good.
                                setChapterSaving(false);
                              }
                            })();
                          }}
                        >
                          {labels.memoryChapterSave}
                        </button>
                        <button
                          type="button"
                          className="small-button"
                          onClick={() => {
                            setChapterRefusal(null);
                            chapterDraft.clear();
                            chapterPress.reset();
                            chapterEditOpen.clear();
                          }}
                        >
                          {labels.memoryChapterCancel}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="memory-chapter-body">{chapter.content}</p>
                  )}
                  {/*
                    A removed chapter keeps its place and its body, so the removal is a fact the player can
                    see rather than a row that quietly disappeared - and it offers no action, because bringing
                    it back would be a new act, not an undo.
                  */}
                  {mutationAvailable && chapter.status !== "deleted" && correctingHandle !== chapter.handle && (
                    <div className="memory-chapter-actions">
                      <button
                        type="button"
                        className="small-button"
                        onClick={() => {
                          setChapterRefusal(null);
                          chapterPress.reset();
                          chapterEditOpen.type(chapter.handle);
                        }}
                      >
                        {labels.memoryChapterEdit}
                      </button>
                      <button
                        type="button"
                        className="small-button"
                        onClick={() => {
                          void onMutate({ operation: "delete_chapter", handle: chapter.handle });
                        }}
                      >
                        {labels.memoryChapterRemove}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {memoryView.kind === "ready" && (
        // The search sits above the chips because it is the wider question: the
        // chips pick whose memory to read, the field finds one entry among what
        // that slice holds. It narrows the rows already on screen.
        <input
          type="text"
          className="form-input"
          aria-label={labels.memorySearch}
          placeholder={labels.memorySearch}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          data-memory-search
        />
      )}
      {memoryView.kind === "ready" && (
        // The group is named by the panel's own heading, so no string exists only
        // for the filter and the two origin chips keep the labels the rows
        // themselves already use.
        <div className="memory-filter" role="group" aria-labelledby={MEMORY_TITLE_ID} data-memory-filter-group>
          {(
            [
              ["all", labels.memoryFilterAll],
              ["player", labels.originPlayer],
              ["companion", labels.originCompanion],
              ...(hasArchived ? ([["archived", labels.memoryFilterArchived]] as const) : []),
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="memory-filter-chip"
              data-memory-filter={value}
              aria-pressed={effectiveFilter === value}
              // A pressed chip is its own release: pressing it again clears the
              // filter back to All, so the player is never stuck inside a slice.
              onClick={() => setOriginFilter(effectiveFilter === value ? "all" : value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {memoryView.kind === "ready" && visibleRows.length === 0 && (
        // Two different empty answers, because they mean different things: an
        // active search says nothing matched IT, and the "nothing recorded yet"
        // line would be a lie about a notebook that has rows. Under an origin
        // chip alone the old line stays, and the pressed chip names the slice.
        <div className="state-placeholder" data-memory-state={filterPlaceholder}>
          <p className="loading-text">{needle.length === 0 ? labels.noMemories : labels.memorySearchEmpty}</p>
        </div>
      )}
      {memoryView.kind === "ready" && visibleRows.length > 0 && (
        <div className="memory-list" role="list" data-memory-state={readState} data-memory-filter={effectiveFilter}>
          {visibleRows.map((item) => (
            <MemoryRow
              key={item.handle}
              item={item}
              statusText={statusText(item.status, item.pinned, item.origin)}
              originText={item.origin === "player" ? labels.originPlayer : labels.originCompanion}
              categoryText={item.category === "semantic" ? notebook.categorySemantic : notebook.categoryInteraction}
              labels={labels}
              mutationAvailable={mutationAvailable}
              onUpdate={(content) => onMutate({ operation: "update", handle: item.handle, content })}
              onArchive={() => {
                void onMutate({ operation: "archive", handle: item.handle });
              }}
              onRestore={() => {
                void onMutate({ operation: "restore", handle: item.handle });
              }}
              onDelete={() => {
                void onMutate({ operation: "delete", handle: item.handle });
              }}
              onToggleLock={() => {
                void onMutate({ operation: item.pinned ? "unpin" : "pin", handle: item.handle });
              }}
            />
          ))}
        </div>
      )}
      {mutationAvailable && (
        <div className="memory-authoring" data-memory-authoring>
          {/* The surface's own action, painted as the product's primary while the form is closed -
              it was a bare 12 px text link under the card while 刷新记忆 was a bordered button. Once
              the form is open the primary moves to the verb that commits it, so this button becomes
              the way out and drops back to the secondary treatment rather than two primaries
              sharing the panel. */}
          <button
            type="button"
            className={
              authoringOpen.value
                ? "small-button memory-authoring-toggle"
                : "small-button primary memory-authoring-toggle"
            }
            data-memory-authoring-toggle
            aria-expanded={authoringOpen.value}
            onClick={() => authoringOpen.type(!authoringOpen.value)}
          >
            {authoringOpen.value ? notebook.authoringClose : notebook.authoringOpen}
          </button>
          {authoringOpen.value && (
            <MemoryCreateForm
              label={labels.create}
              contentLabel={labels.memoryContent}
              requiredLabel={labels.memoryCreateRequired}
              failureLabel={labels.failure}
              onCreate={(content) => onMutate({ operation: "create", content })}
            />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The player's own new memory: one field and the verb that writes it.
 *
 * Two things about the field. It is released only when the write succeeded: `onCreate` answers with
 * what happened, so a refusal leaves the text exactly where it was written and says beside it what
 * the Host answered - clearing first, as this form did, spent the player's words on an attempt that
 * never landed. And it is a draft held by the shell for the same reason the surface's other fields
 * are: this form unmounts whenever the player looks at another surface, so its own state took the
 * typed memory with it (the panel's open/closed state above is held the same way).
 */
export function MemoryCreateForm({
  label,
  contentLabel,
  requiredLabel,
  failureLabel,
  onCreate,
}: Readonly<{
  label: string;
  contentLabel: string;
  /** What the press says when there is nothing to keep yet. */
  requiredLabel: string;
  /** What the form says when the write's own answer never arrived (a rejection, not a refusal). */
  failureLabel: string;
  onCreate: (content: string) => Promise<MemoryMutationOutcome>;
}>): ReactElement {
  const content = useDraft("memory.new-content", "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /*
   * The press is always offered, and it names the field it cannot honour instead of the control
   * being withdrawn: a greyed button states a refusal and names nothing, which is what this form
   * did while the field it was about sat empty with no sentence. One field, one sentence on screen
   * at a time - what the press found missing, or what the Host answered.
   */
  const press = useRequiredField();
  const problem = press.marked(content.value.trim().length === 0 ? requiredLabel : null);
  const field = fieldError(problem ?? refusal, MEMORY_CREATE_REFUSAL_ID);
  return (
    <div className="composer-actions">
      <textarea
        id={memoryCreateFieldId()}
        aria-label={contentLabel}
        className="form-textarea"
        aria-invalid={field.invalid}
        aria-describedby={field.describedBy}
        value={content.value}
        onChange={(event) => content.type(event.target.value)}
        rows={2}
      />
      {problem === null ? null : (
        <p role="status" className="error-banner" id={field.id} data-memory-create-problem>
          {problem}
        </p>
      )}
      {refusal !== null && (
        <p role="status" className="error-banner" id={field.id} data-memory-create-refusal>
          {refusal}
        </p>
      )}
      <button
        type="button"
        className="small-button primary"
        disabled={saving}
        onClick={() => {
          // This press is a new attempt, so the last answer's sentence is not about it.
          setRefusal(null);
          if (!press.press(content.value.trim().length === 0 ? requiredLabel : null, memoryCreateFieldId())) return;
          const sent = content.value.trim();
          setSaving(true);
          void (async () => {
            try {
              const outcome = await onCreate(sent);
              if (outcome.kind === "saved") {
                setRefusal(null);
                // Released only if the field still holds what this save sent: text typed during the
                // request is the player's and stays.
                content.release(sent);
              } else setRefusal(outcome.text);
            } catch {
              setRefusal(failureLabel);
            } finally {
              // The one terminal path: the flag used to be cleared after the await, so a rejection
              // left the form disabled for good with nothing said.
              setSaving(false);
            }
          })();
        }}
      >
        {label}
      </button>
    </div>
  );
}

export function MemoryRow({
  item,
  statusText,
  originText,
  categoryText,
  labels,
  mutationAvailable,
  onUpdate,
  onArchive,
  onRestore,
  onDelete,
  onToggleLock,
}: Readonly<{
  item: MemoryItemV1;
  statusText: string;
  originText: string;
  categoryText: string;
  labels: ReturnType<typeof messages>;
  mutationAvailable: boolean;
  onUpdate: (content: string) => Promise<MemoryMutationOutcome>;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onToggleLock: () => void;
}>): ReactElement {
  /*
   * The row's editor and the player's correction, both held by the shell.
   *
   * `MemoryPanel` is rendered only while Memory is the selected surface (`shownSurface === …` in
   * `ComposedReferenceGameApp`), so the row's own `useState` went with it: a correction the player
   * was part-way through came back CLOSED, which is not losing the words so much as making them
   * unreachable. Both facts are keyed by the row's own handle, so a correction belongs to the memory
   * it was typed on, and `false` is no editor, because a handle is never empty.
   */
  const editing = useOpenDraft(`memory.item-open.${item.handle}`, false);
  const content = useDraft(`memory.item-content.${item.handle}`, item.content);
  // Why the last save of this row was refused, shown beside the text it is about. A refusal is a
  // fact about one request, not the player's words, so it stays with the mount.
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [archiveArmed, setArchiveArmed] = useState(false);
  const archivePair = useArmedConfirmation(archiveArmed, () => setArchiveArmed(false));
  const [deleteArmed, setDeleteArmed] = useState(false);
  const deletePair = useArmedConfirmation(deleteArmed, () => setDeleteArmed(false));
  // The same rule the form above reads: the press is offered, and it names the field it cannot honour
  // rather than the control being withdrawn. One field, one sentence on screen at a time.
  const press = useRequiredField();
  const problem = press.marked(content.value.trim().length === 0 ? labels.memoryItemRequired : null);
  const field = fieldError(problem ?? refusal, `memory-item-refusal-${item.handle}`);
  const beginEditing = (): void => {
    setRefusal(null);
    press.reset();
    editing.type(true);
  };
  const deleteControl = deleteArmed ? (
    <div
      className="memory-archive-confirm"
      role="group"
      data-memory-delete-confirm
      onKeyDown={deletePair.onConfirmKeyDown}
    >
      <span className="memory-archive-confirm-prompt">{labels.memoryDeleteConfirmPrompt}</span>
      <button ref={deletePair.cancelRef} type="button" className="small-button" onClick={deletePair.cancel}>
        {labels.memoryDeleteConfirmNo}
      </button>
      <button
        type="button"
        className="small-button danger"
        data-memory-delete-confirm-yes
        onClick={() => {
          setDeleteArmed(false);
          onDelete();
        }}
      >
        {labels.memoryDeleteConfirmYes}
      </button>
    </div>
  ) : (
    <button
      ref={deletePair.triggerRef}
      type="button"
      className="small-button danger"
      data-memory-delete
      onClick={() => setDeleteArmed(true)}
    >
      {labels.deleteMemoryPermanently}
    </button>
  );
  return (
    <div className="memory-item-card" role="listitem" data-memory-handle={item.handle}>
      <div className="memory-header">
        <span className="memory-item-badge" data-memory-category={item.category}>
          {categoryText}
        </span>
        <span className="memory-item-origin" data-memory-origin={item.origin}>
          {originText}
        </span>
        <span className="memory-item-meta">{statusText}</span>
      </div>
      {editing.value ? (
        <textarea
          id={memoryRowFieldId(item.handle)}
          aria-label={`${labels.memoryContent}: ${item.title}`}
          className="form-textarea"
          aria-invalid={field.invalid}
          aria-describedby={field.describedBy}
          value={content.value}
          onChange={(event) => content.type(event.target.value)}
          rows={2}
        />
      ) : (
        <p>{item.content}</p>
      )}
      {editing.value && problem !== null && (
        <p role="status" className="error-banner" id={field.id} data-memory-item-problem>
          {problem}
        </p>
      )}
      {editing.value && refusal !== null && (
        <p role="status" className="error-banner" id={field.id} data-memory-item-refusal>
          {refusal}
        </p>
      )}
      {mutationAvailable && item.status !== "archived" && (
        <div className="composer-actions">
          {editing.value ? (
            <button
              type="button"
              className="small-button"
              disabled={saving}
              onClick={() => {
                // This press is a new attempt, so the last answer's sentence is not about it.
                setRefusal(null);
                if (
                  !press.press(
                    content.value.trim().length === 0 ? labels.memoryItemRequired : null,
                    memoryRowFieldId(item.handle),
                  )
                )
                  return;
                const sent = content.value;
                setSaving(true);
                void (async () => {
                  try {
                    const outcome = await onUpdate(sent.trim());
                    if (outcome.kind === "saved") {
                      setRefusal(null);
                      // Back to the projection - unless the player typed while this save was in
                      // flight, in which case those words are theirs and the editor keeps them.
                      content.release(sent);
                      editing.clear();
                    } else setRefusal(outcome.text);
                  } catch {
                    setRefusal(labels.failure);
                  } finally {
                    setSaving(false);
                  }
                })();
              }}
            >
              {labels.save}
            </button>
          ) : (
            <button type="button" className="small-button" data-draft-revealer onClick={beginEditing}>
              {labels.editMemory}
            </button>
          )}
          {/* The player's own lock: a pinned row is permanent, which the companion's lifecycle may not rewrite.
              Only an active row can be locked and only a locked row unlocked - an archived row is already out. */}
          {item.status === "permanent" && (
            <button type="button" className="small-button" data-memory-lock-release onClick={onToggleLock}>
              {labels.memoryUnpin}
            </button>
          )}
          {item.status === "active" && (
            <button type="button" className="small-button" data-memory-lock onClick={onToggleLock}>
              {labels.memoryPin}
            </button>
          )}
          {archiveArmed ? (
            <div className="memory-archive-confirm" role="group" onKeyDown={archivePair.onConfirmKeyDown}>
              <span className="memory-archive-confirm-prompt">{labels.memoryArchiveConfirmPrompt}</span>
              <button ref={archivePair.cancelRef} type="button" className="small-button" onClick={archivePair.cancel}>
                {labels.memoryArchiveConfirmNo}
              </button>
              <button
                type="button"
                className="small-button danger"
                onClick={() => {
                  setArchiveArmed(false);
                  onArchive();
                }}
              >
                {labels.memoryArchiveConfirmYes}
              </button>
            </div>
          ) : (
            <button
              ref={archivePair.triggerRef}
              type="button"
              className="small-button"
              onClick={() => setArchiveArmed(true)}
            >
              {labels.archiveMemory}
            </button>
          )}
          {deleteControl}
        </div>
      )}
      {mutationAvailable && item.status === "archived" && (
        <div className="composer-actions">
          <button type="button" className="small-button" data-memory-restore onClick={onRestore}>
            {labels.restoreMemory}
          </button>
          {deleteControl}
        </div>
      )}
    </div>
  );
}
