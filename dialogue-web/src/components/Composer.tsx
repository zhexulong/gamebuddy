import { FileText, LoaderCircle, Mic, MicOff, SendHorizontal, SlidersHorizontal, Square } from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Messages } from "../i18n";
import { assertKnownPhase, sendRefused, type ChatUIState } from "./chat-ui-state";
import { fieldSizingSupported } from "./field-sizing";
import { isImeProcessingKey } from "./ime-composition";

/** Voice surface narrow state from the additive optional snapshot field. */
export type VoiceSurfaceStateV1 = Readonly<{
  state: "unavailable" | "ready" | "listening" | "capturing" | "speaking";
}>;

/**
 * The durable draft's authoring controls, folded into the composer (design/26
 * §4.2 writes the draft on the conversation, and the composer band is where the
 * conversation's writing happens).
 *
 * The draft is not a second editor: when a durable draft exists the composer's
 * own field is prefilled with it, so the player edits the draft *in the input
 * they would otherwise send* - and a resident block in the reading flow (the
 * failure this replaces) is exactly what an instant-messaging surface must not
 * have between the transcript and the input.
 */
export type ComposerDraftActions = Readonly<{
  onSave: () => void;
  onDiscard: () => void;
  /**
   * True while the Host holds a durable draft for this conversation. It is the
   * one fact the row is rendered from: Discard is only meaningful for a draft
   * that exists, and the row itself only has something to do while there is a
   * draft, fresh text, or an outcome to report.
   */
  durable: boolean;
  /** The closed outcome line the last save/discard reported, if any. */
  notice: Readonly<{ kind: "success" | "failure"; text: string }> | null;
}>;

/**
 * The one control that opens this surface's model settings, as a popout
 * (design/104 §3: the model a surface uses belongs on that surface). It sits in
 * the send-form action row - the same place the vendor's own front ends keep
 * their icon-button rail - so the reading column pays no height for it.
 */
export type ComposerSettingsAction = Readonly<{
  label: string;
  expanded: boolean;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}>;

/**
 * The compact band's own breakpoint (the width the app bar retires its brand
 * word at). The field is 212 px wide at a 400 px viewport, where the wide
 * catalogue's hint needs three lines and advises a keystroke no phone has; the
 * compact wording is one line and drops the keystroke. Nothing else about the
 * composer changes with the width - only which sentence is written on it.
 */
const COMPACT_COMPOSER_QUERY = "(max-width: 640px)";

function useCompactComposer(): boolean {
  const [compact, setCompact] = useState(
    () => typeof window !== "undefined" && window.matchMedia(COMPACT_COMPOSER_QUERY).matches,
  );
  useEffect(() => {
    const query = window.matchMedia(COMPACT_COMPOSER_QUERY);
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return compact;
}

function busySlot(labels: Messages) {
  return (
    <span
      className="composer-button composer-busy"
      role="status"
      aria-label={labels.generating}
      title={labels.generating}
      data-composer-busy
    >
      <LoaderCircle className="message-spinner" size={18} aria-hidden="true" />
    </span>
  );
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  uiState,
  labels,
  voice,
  draftActions,
  settingsAction,
  fieldRef,
}: {
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  /**
   * What this conversation is doing, and the two facts the SEND answers to - whether the Host would
   * take a submission now, and whether a reply has a model to reach. Every control in the band reads
   * its enablement, its disabled state and its label from this one value (see `chat-ui-state`); the
   * field itself reads nothing from it, because none of these facts is about writing.
   */
  uiState: ChatUIState;
  labels: Messages;
  /** Additive optional voice surface; absent null renders no mic icon. */
  voice?: VoiceSurfaceStateV1 | null;
  /**
   * Present whenever this surface can author a durable draft; the row itself is
   * conditional. `durable` is the fact it is rendered from: a player who has
   * typed nothing into a chat without a durable draft has nothing to save yet,
   * and Discard only exists for a draft that does.
   */
  draftActions?: ComposerDraftActions;
  /** Present when this surface has model settings to open. */
  settingsAction?: ComposerSettingsAction;
  /**
   * The field's own ref, when the surface that mounts it also needs the node - the conversation's
   * landing place is this field (`ChatSurface`), and the surface shell moves focus to it when the
   * player returns. It is the same node `Composer` measures for its own height, so it is the same
   * ref rather than a second lookup by class.
   */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const ownFieldRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = fieldRef ?? ownFieldRef;
  const placeholder = useCompactComposer() ? labels.typeMessagePlaceholderCompact : labels.typeMessagePlaceholder;

  // The row exists while there is something for it to do: a durable draft to
  // save or discard, freshly typed text to keep as a first draft, or a *failed*
  // attempt with nothing else left to report it. A success does not need the
  // clause - saving leaves a durable draft behind and discarding takes the row
  // with the draft, which is the contract the row already had.
  const showDraftRow =
    draftActions !== undefined &&
    (draftActions.durable || value.trim().length > 0 || draftActions.notice?.kind === "failure");

  const voiceLabel =
    voice?.state === "listening"
      ? labels.voiceListening
      : voice?.state === "capturing"
        ? labels.voiceCapturing
        : voice?.state === "speaking"
          ? labels.voiceSpeaking
          : voice?.state === "ready"
            ? labels.voiceReady
            : labels.voiceUnavailable;

  // The field is as tall as the drafted text between the band's floor and its ceiling, and that is
  // the sheet's job (`.composer-textarea`'s `field-sizing: content` with the 48 px floor and the
  // 176 px ceiling as `min-height`/`max-height`): the engine sizes the field, so no keystroke reads
  // a layout back out of it.
  //
  // A browser without `field-sizing` has no such path, so it gets the measurement instead - and only
  // it does (`field-sizing`), because a fallback that always runs is not a fallback.
  useLayoutEffect(() => {
    if (fieldSizingSupported) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 48), 176);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // An Enter that confirms an IME candidate is not a send: the composed text
    // is still being edited, so the existing Enter/Shift+Enter paths are skipped.
    if (isImeProcessingKey(e.nativeEvent)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      // Enter sends exactly when the Send control would: nothing in flight and a gate that is open.
      if (uiState.phase === "idle" && value.trim() && !sendRefused(uiState.send)) {
        onSend();
      }
    }
  };

  /**
   * The action slot: what this conversation is doing, in the one control that says it.
   *
   * A phase the band has no control for is a compile error (`assertKnownPhase`), so a state added
   * to the union cannot fall through to the send button and read as a frozen surface.
   */
  const actionSlot = (() => {
    switch (uiState.phase) {
      case "idle":
        return (
          <button
            type="button"
            className="composer-button send-button"
            data-testid="composer-send"
            onClick={onSend}
            disabled={sendRefused(uiState.send) || !value.trim()}
            title={labels.send}
            aria-label={labels.send}
          >
            <SendHorizontal size={18} aria-hidden="true" />
          </button>
        );
      case "submitting":
        // The Host holds the submission but has not mounted a turn for it, so there is nothing to
        // cancel yet: the slot says the surface is busy rather than offering a Stop the Host would
        // have no target for.
        return busySlot(labels);
      case "streaming":
        // A turn the Host has admitted but does not allow cancelling (`accepted_queued`,
        // `attempt_starting`, a claimed cancel, a presented response) is still a turn in flight. The
        // slot says so rather than falling back to the send icon, which is disabled while a turn is
        // in flight and read as a frozen UI for that whole window.
        return uiState.canStop ? (
          <button
            type="button"
            className="composer-button stop-button"
            onClick={onStop}
            title={labels.stop}
            aria-label={labels.stop}
          >
            <Square size={18} aria-hidden="true" />
          </button>
        ) : (
          busySlot(labels)
        );
      default:
        return assertKnownPhase(uiState);
    }
  })();

  return (
    <section className="composer-section" aria-label={labels.typeMessagePlaceholder}>
      {showDraftRow && draftActions !== undefined && (
        // The row is the draft's own verbs, in the composer band the draft is
        // edited in, and it disappears with the draft instead of occupying the
        // reading flow while there is nothing to save or discard. Save is
        // offered as soon as there is text to keep - including the first draft
        // of a chat that has none, which is the same `draft.save` command under
        // the same revision CAS the Host already serves. Discard is only
        // meaningful for a draft that exists, so it is only rendered then.
        <div className="composer-draft" data-draft-actions>
          <span className="composer-draft-label">
            <FileText size={14} aria-hidden="true" />
            {draftActions.durable ? labels.savedDraft : labels.unsavedDraft}
          </span>
          <button
            type="button"
            className="small-button"
            disabled={value.trim().length === 0}
            onClick={draftActions.onSave}
          >
            {labels.save}
          </button>
          {draftActions.durable && (
            // Only a draft that exists can be discarded; with none, the row
            // offers Save alone rather than a Discard that has nothing to clear.
            <button type="button" className="small-button" onClick={draftActions.onDiscard}>
              {labels.discard}
            </button>
          )}
          {draftActions.notice !== null && (
            <span role="status" className={draftActions.notice.kind === "success" ? "success-banner" : "error-banner"}>
              {draftActions.notice.text}
            </span>
          )}
        </div>
      )}
      <div className="composer-container">
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          value={value}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          rows={1}
          // The field is never disabled. A turn in flight is the action slot's fact (below), not a
          // reason to take the box away: the player writes the next line while this one is answered,
          // and a disabled textarea cannot even hold focus - the browser blurs it the moment the turn
          // starts, so the keystrokes go nowhere for the length of the reply. What a running turn (or a
          // transcript rewrite, or a reply with no model) does gate is the SEND, and that is what
          // `uiState.send` is read for (`sendRefused`).
          aria-label={placeholder}
        />
        <div className="composer-actions">
          {settingsAction !== undefined && (
            <button
              ref={settingsAction.ref}
              type="button"
              className="icon-button composer-settings-button"
              aria-haspopup="dialog"
              aria-expanded={settingsAction.expanded}
              data-testid="chat-model-trigger"
              title={settingsAction.label}
              aria-label={settingsAction.label}
              onClick={settingsAction.onClick}
            >
              <SlidersHorizontal size={18} aria-hidden="true" />
            </button>
          )}
          {voice !== undefined && voice !== null && (
            // Host and client agree on the transient UI surface projection
            // (`unavailable`, `ready`, `listening`, `capturing`, `speaking`);
            // richer facts (consent, device) live on the management
            // voice-preference route, not on the chat snapshot, and no state
            // here authorizes capture. The state is projected as a readable
            // label, not only as a dot, so a player who does not hover still
            // learns what the surface reports. The labels describe the voice
            // LANE, never an interaction, and the playback halo stays keyed to
            // companion playback alone (tests/chat-surface-voice.spec.ts).
            <span className="voice-status" data-voice-state={voice.state} role="status" title={voiceLabel}>
              <span
                className={
                  voice.state === "speaking"
                    ? "voice-status-dot voice-status-speaking"
                    : voice.state === "unavailable"
                      ? "voice-status-dot voice-status-unavailable"
                      : "voice-status-dot voice-status-ready"
                }
                aria-hidden="true"
              >
                {voice.state === "unavailable" ? (
                  <MicOff size={16} aria-hidden="true" />
                ) : (
                  <Mic size={16} aria-hidden="true" />
                )}
                {/* The playback halo is keyed to `speaking` alone; `listening`
                    and `capturing` are transient UI surface readings (never
                    microphone/open-mic consent) that keep their labelled Mic
                    without the playback pulse. Decorative: the state's readable
                    label above is the carrier (style.css). */}
                {voice.state === "speaking" && <span className="voice-pulse-ring" data-voice-pulse="" />}
              </span>
              <span className="voice-status-label">{voiceLabel}</span>
            </span>
          )}
          {actionSlot}
        </div>
      </div>
    </section>
  );
}
