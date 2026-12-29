import { assertNever } from "../assert-never.js";
import {
  PLAYER_PREFERENCE_CONSENT_STATES,
  type PlayerPreferenceConsentState,
} from "../player-preference-consent-states.generated.js";
import { APPEARANCE_CHOICES, type AppearanceChoice } from "../tavern-appearance-choices.generated.js";
import { BRAND_ICON_VARIANTS, type BrandIconVariant } from "./brand-icon-variants.generated.js";
import { VOICE_PREFERENCE_TUNING_KEYS } from "./voice-preference-tuning-keys.generated.js";
import { atomicWriteFile, withPathLock } from "../path-lock.js";
import { readStrictJsonFile } from "../strict-json-reader.js";
import { MAX_GAME_PROMPT_ADDITION_CHARS } from "../tavern/browser-contract/index.js";
import { join, resolve } from "node:path";
import { hostDiagnosticErrorFields, recordHostDiagnostic } from "../bootstrap/wire/desktop-diagnostic-log.internal.js";

/**
 * Host-owned player preference record. One path, one revision, seven field
 * groups: the companion language the runtimes read at mount, the Voice surface's
 * cloud TTS consent/output and independent input endpoint/microphone consent,
 * whether Chat replies arrive as short paced pieces, the player's own addition to
 * the Game companion's instructions
 * (read once, at Game-session start), the appearance this browser paints itself
 * in, the interface's own display language, and the sampler temperature this
 * installation sends instead of the preset's. Every player-visible settings
 * write goes through this one record's
 * compare-and-swap, so a write from any settings surface advances the same
 * revision and a stale expectedRevision is rejected for all of them.
 */
export const PLAYER_PREFERENCE_SCHEMA_VERSION = 1 as const;

/**
 * Bounded BCP-47 shape for the companion language.
 *
 * The companion language is the PLAYER's value, so the rule for player input applies:
 * bound the shape, never close the set. A primary subtag plus up to three subtags is all
 * a language tag needs here - `ja-JP`, `pt-BR` and `zh-Hant-TW` are expressible, an
 * unbounded or empty tag is not. This is the same shape the Host already uses for a
 * system-notice locale (system-notices.ts); there is one spelling of it in the Host and
 * the browser contract asserts it mirrors this one.
 */
export const COMPANION_LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$/;

/** The longest tag the pattern admits: 8 + 3 x (1 + 16). */
export const COMPANION_LOCALE_MAX_LENGTH = 64;

/** The companion language. The frontend (Tavern) is the single configuration
 * point; everything that needs a locale (Agent prompt/session language,
 * companion presentation locale, fixture required-live-locale) reads this same
 * preference instead of each side hard-coding its own. */
export type CompanionLocale = string;

/** The companion language when the player has not chosen one. */
export const DEFAULT_COMPANION_LOCALE: CompanionLocale = "zh-CN";

export const VOICE_CLOUD_TTS_DISCLOSURE_VERSION = "mimo-cloud-tts-v1" as const;
export const VOICE_MIC_DISCLOSURE_VERSION = "mic-open-v1" as const;

/**
 * Player-selectable Voice output endpoint. `null` means "use the Windows
 * default multimedia output at each open"; a `waveout:N` value pins one
 * enumerated endpoint (the Voice Gateway never silently falls back from an
 * explicit selection). The value is an endpoint selection, not a credential.
 */
export type VoiceOutputDevice = string | null;

export type VoiceInputDevice = string | null;

export type VoiceMicConsent = PlayerPreferenceConsentState;

/**
 * Bounded shape for a MIMO voice persona id (`GAMEBUDDY_MIMO_PERSONA`).
 *
 * The set of personas is the extension's (`MIMO_TTS_PERSONAS`, vendored and
 * frozen at the Voice layer), never this store's: the store binds the shape a
 * persona id is - lowercase snake - and lets the catalogue grow without a Host
 * edit. `null` means "no persona selected"; the desktop entry then resolves
 * the product's default persona (`VoicePersonaCatalogue.Resolve`, which also
 * clamps an unlisted id) instead of leaving the gateway variable unset - so a
 * consented player hears the companion by default.
 */
export const VOICE_PERSONA_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** The longest persona id the pattern admits: 1 + 31 further lowercase/underscore chars. */
export const VOICE_PERSONA_MAX_LENGTH = 32;

/** A named MIMO voice persona the player selected, or null for none. */
export type VoicePersona = string | null;

export const PTT_HOTKEY_PATTERN = /^(?:Ctrl\+|Alt\+|Shift\+|Win\+){0,4}(?:F(?:1[0-9]|2[0-4]|[1-9])|Space|[A-Z0-9])$/;

export const PTT_HOTKEY_MAX_LENGTH = 48;

export const DEFAULT_PTT_HOTKEY = "Ctrl+Shift+Space";

export type PttHotkey = string | null;

export const TRANSCRIPT_DELIVERY_MODES = ["auto_submit", "manual_confirm"] as const;
export type TranscriptDeliveryMode = (typeof TRANSCRIPT_DELIVERY_MODES)[number];
export const DEFAULT_TRANSCRIPT_DELIVERY_MODE: TranscriptDeliveryMode = "auto_submit";

export const VAD_MODES = ["silero", "rms"] as const;
export type VadMode = (typeof VAD_MODES)[number];
export const DEFAULT_VAD_MODE: VadMode = "silero";

export const VAD_SENSITIVITY_MIN = 0.05;
export const VAD_SENSITIVITY_MAX = 0.95;
export const DEFAULT_VAD_SENSITIVITY = 0.5;

export const VAD_HANGOVER_MS_MIN = 100;
export const VAD_HANGOVER_MS_MAX = 2000;
export const DEFAULT_VAD_HANGOVER_MS = 320;

export const DEFAULT_BARGE_IN_ENABLED = true;
export const BARGE_IN_SENSITIVITY_MIN = 0;
export const BARGE_IN_SENSITIVITY_MAX = 1;
export const DEFAULT_BARGE_IN_SENSITIVITY = 0.5;

export const ASR_LOCALE_PATTERN = /^(?:auto|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3})$/;
export const ASR_LOCALE_MAX_LENGTH = 64;
export type AsrLocale = string | null;

export const OUTPUT_VOLUME_MIN = 0;
export const OUTPUT_VOLUME_MAX = 1;
export const DEFAULT_OUTPUT_VOLUME = 1;

export const SPEECH_SPEED_MIN = 0.5;
export const SPEECH_SPEED_MAX = 2;
export const DEFAULT_SPEECH_SPEED = 1;

export const SPEECH_PITCH_MIN = 0.5;
export const SPEECH_PITCH_MAX = 2;
export const DEFAULT_SPEECH_PITCH = 1;

export const DEFAULT_STRIP_ACTION_BEATS = true;
export const DEFAULT_GAME_SURFACE_TTS_ENABLED = true;

export type VoiceCloudTtsConsent = PlayerPreferenceConsentState;

/**
 * Whether the player chose short paced Chat replies instead of one whole
 * message.
 *
 * It is the player's choice and nothing else: which surfaces honour it, and
 * which way an un-chosen record falls for each surface, is the pacing slice's
 * decision (`native-companion-content.ts` and its per-surface config). This
 * record answers only what the player chose, so it cannot drift into a second
 * place that decides presentation policy.
 */
export type PacedDelivery = boolean;

/**
 * The player's own addition to the Game companion's starting instructions, or
 * the empty string when they have added nothing.
 *
 * It is an ADDITION and only that: the prompt renders it after the Host floor
 * (observation honesty, the emote channel, the player's language), so no value
 * of this field can remove or weaken a Host rule. What the player may say is
 * their own; what the product requires of her is not theirs to edit.
 *
 * The bound is the browser contract's `MAX_GAME_PROMPT_ADDITION_CHARS`, imported
 * rather than restated: the textarea, the counter the player reads, the wire and
 * this record must refuse the same string at the same length, and two spellings
 * of one ceiling drift.
 */
export type GamePromptAddition = string;

/**
 * The appearance the player chose, or `system` when they have not chosen.
 *
 * `system` is a real choice and not the absence of one: it says "follow the
 * operating system", and the two fixed appearances exist for the player whose
 * OS answer is not the one they want for this product. The Host stores the
 * choice; which colours an appearance paints, and what an un-chosen record
 * resolves to, belong to the browser's stylesheet and the code that applies it.
 */
export { APPEARANCE_CHOICES, type AppearanceChoice };
export { BRAND_ICON_VARIANTS, type BrandIconVariant };

/** The GameBuddy brand icon variant painted when the player has never chosen one. */
export const DEFAULT_BRAND_ICON_VARIANT: BrandIconVariant = "core";

/**
 * The interface's own display language: one of the two catalogues this product ships.
 *
 * A separate fact from `locale` above, which is what the COMPANION speaks - the settings surface
 * states the difference in its own words, and one choice never rewrites the other.
 *
 * The set is CLOSED, unlike the companion's bounded BCP-47 tag: a language no catalogue can paint has
 * no meaning here, and the browser's own `Locale` union is exactly these two. `null` means the player
 * has never chosen, and the page then follows the browser's own language the way it did before this
 * was stored at all.
 */
export type UiLocale = "en" | "zh-CN";

/**
 * The sampler temperature the player pinned, or `null` to follow the bound preset.
 *
 * ONE field, and the bounds are stated ONCE here because three places have to agree on them: the Host's validator
 * below, the wire's schema (`browser-contract/index.ts`) and the browser's own number field. `0` is a real value
 * (greedy) and not the same fact as `null` (no opinion), which is why this is a nullable number rather than a number
 * with a sentinel.
 *
 * The range is the OpenAI-compatible family's own: `0..2`. A value outside it is REFUSED by name rather than clamped,
 * because a silent clamp would leave the player looking at a field that no longer holds what they typed.
 */
export const SAMPLING_TEMPERATURE_MIN = 0;
export const SAMPLING_TEMPERATURE_MAX = 2;

/** The refusal a value outside the stated range gets, named so the caller can say which rule it broke. */
export const SAMPLING_TEMPERATURE_OUT_OF_RANGE = "sampling_temperature_out_of_range";

export type SamplingTemperature = number | null;

/**
 * The single root-level path of the record. One path, one authority: the
 * management surface writes it and every runtime reads it, so neither side
 * carries a preference of its own.
 */
export function playerPreferencePath(runtimeRoot: string): string {
  return join(runtimeRoot, "settings", "player-preference.json");
}

export type PlayerPreference = Readonly<{
  revision: number;
  /** Canonical companion language; null means "not configured yet". */
  locale: CompanionLocale | null;
  /** Cloud TTS disclosure the player last acted on; null when never accepted. */
  disclosureVersion: typeof VOICE_CLOUD_TTS_DISCLOSURE_VERSION | null;
  consent: VoiceCloudTtsConsent;
  decidedAtMs: number | null;
  /** Player-chosen output endpoint; null selects the Windows default. */
  outputDevice: VoiceOutputDevice;
  /** Player-chosen input endpoint; null selects the OS default (absent means null). */
  inputDevice?: VoiceInputDevice;
  /** Microphone/open-mic disclosure the player last acted on; absent means null. */
  micDisclosureVersion?: typeof VOICE_MIC_DISCLOSURE_VERSION | null;
  /** Independent microphone/open-mic consent; absent means undecided and never implied by cloud TTS consent. */
  micConsent?: VoiceMicConsent;
  micDecidedAtMs?: number | null;
  /** Named voice persona, or null for the extension's own default resolution. */
  persona: VoicePersona;
  /** True when the player chose short paced Chat replies; never chosen is false. */
  paced: PacedDelivery;
  /** The player's own addition to the Game companion's instructions; empty means none. */
  gamePromptAddition: GamePromptAddition;
  /** The appearance the player chose; never chosen is `system`. */
  appearance: AppearanceChoice;
  /** The GameBuddy brand icon variant the player chose; absent or never chosen is `core`. */
  brandIconVariant?: BrandIconVariant;
  /**
   * The interface language the player chose; null (or absent) means never chosen.
   *
   * Optional on this projection, and always set by the store, for the reason `gamePromptAddition`'s
   * projection gives: a fixture that does not care about this setting must not have to learn it. The
   * read that serves it collapses both spellings of "never chosen" to null, so nothing downstream
   * can see the difference.
   */
  uiLocale?: UiLocale | null;
  /**
   * The sampler temperature this installation sends, or `null` to send whatever the bound preset says.
   *
   * The one sampling value a player owns rather than a preset: a reply that loops gives her nothing to turn down
   * otherwise, and a preset is read-only (`preset-store.ts`). It outranks the preset for `temperature` alone - the
   * other seven sampler keys stay the preset's, and `effectivePresetSampling` names `player` as the layer that won.
   *
   * Optional on this projection, and always set by the store, for the reason `gamePromptAddition`'s projection gives:
   * a fixture that does not care about this setting must not have to learn it. The read that serves it collapses both
   * spellings of "never chosen" to null, so nothing downstream can see the difference.
   */
  samplingTemperature?: SamplingTemperature;
  /** Whether local Magic Context embedding is enabled; absent means the default on. */
  localEmbeddingEnabled?: boolean;
  /** Whether background session reflection may write new long-term memories; absent means accepted. */
  memoryCollectionConsent?: "accepted" | "revoked";
  /** Timestamp of the player's last memory-collection consent choice, or null if never changed. */
  memoryCollectionDecidedAtMs?: number | null;
  /** Whether background reflection periodically runs native Magic Context curate after new memories accumulate; defaults to false. */
  autoCurateMemories?: boolean;
  /** Push-to-talk hotkey binding; null means the product default ("Ctrl+Shift+Space"). */
  pttHotkey?: PttHotkey;
  /** How a final Voice transcript is delivered to Chat; absent means auto_submit. */
  transcriptDeliveryMode?: TranscriptDeliveryMode;
  /** Voice activity detector mode; absent means silero. */
  vadMode?: VadMode;
  /** Voice activity detector sensitivity in 0.05..0.95; absent means 0.5. */
  vadSensitivity?: number;
  /** Voice activity detector hangover in milliseconds (100..2000); absent means 320. */
  vadHangoverMs?: number;
  /** Whether barge-in interruption is enabled; absent means true. */
  bargeInEnabled?: boolean;
  /** Barge-in sensitivity in 0..1; absent means 0.5. */
  bargeInSensitivity?: number;
  /** ASR locale tag ("auto" or bounded BCP-47), or null for the default; absent means null. */
  asrLocale?: AsrLocale;
  /** Speech output volume in 0..1; absent means 1. */
  outputVolume?: number;
  /** Speech speed multiplier in 0.5..2.0; absent means 1.0. */
  speechSpeed?: number;
  /** Speech pitch multiplier in 0.5..2.0; absent means 1.0. */
  speechPitch?: number;
  /** Whether to strip action beats from spoken text; absent means true. */
  stripActionBeats?: boolean;
  /** Whether Game surface TTS playback is enabled; absent means true. */
  gameSurfaceTtsEnabled?: boolean;
}>;

/**
 * Every field-group write the record accepts. The language surface sends
 * `setLocale`; the Voice surface sends the consent and output actions. Each one
 * is a revision-checked mutation of the same record, never a second authority.
 */
export type PlayerPreferenceUpdate =
  | Readonly<{ action: "setLocale"; locale: CompanionLocale }>
  | Readonly<{ action: "accept"; disclosureVersion: typeof VOICE_CLOUD_TTS_DISCLOSURE_VERSION }>
  | Readonly<{ action: "revoke" }>
  | Readonly<{ action: "setOutputDevice"; outputDevice: VoiceOutputDevice }>
  | Readonly<{ action: "setPersona"; persona: VoicePersona }>
  | Readonly<{ action: "setPaced"; paced: PacedDelivery }>
  | Readonly<{ action: "setGamePromptAddition"; addition: GamePromptAddition }>
  | Readonly<{ action: "setAppearance"; appearance: AppearanceChoice }>
  | Readonly<{ action: "setBrandIconVariant"; brandIconVariant: BrandIconVariant }>
  | Readonly<{ action: "setUiLocale"; uiLocale: UiLocale }>
  | Readonly<{ action: "setLocalEmbedding"; enabled: boolean }>
  | Readonly<{ action: "setMemoryCollectionConsent"; consent: "accepted" | "revoked" }>
  | Readonly<{ action: "setAutoCurateMemories"; enabled: boolean }>
  | Readonly<{ action: "setSamplingTemperature"; temperature: SamplingTemperature }>
  | Readonly<{
      action: "setVoiceSettings";
      pttHotkey?: PttHotkey;
      transcriptDeliveryMode?: TranscriptDeliveryMode;
      vadMode?: VadMode;
      vadSensitivity?: number;
      vadHangoverMs?: number;
      bargeInEnabled?: boolean;
      bargeInSensitivity?: number;
      asrLocale?: AsrLocale;
      outputVolume?: number;
      speechSpeed?: number;
      speechPitch?: number;
      stripActionBeats?: boolean;
      gameSurfaceTtsEnabled?: boolean;
    }>;

export type PlayerPreferenceVoiceInputUpdate =
  | Readonly<{ action: "setInputDevice"; inputDevice: VoiceInputDevice }>
  | Readonly<{ action: "acceptMicConsent"; disclosureVersion: typeof VOICE_MIC_DISCLOSURE_VERSION }>
  | Readonly<{ action: "revokeMicConsent" }>;

type PlayerPreferenceAcceptedUpdate = PlayerPreferenceUpdate | PlayerPreferenceVoiceInputUpdate;

type StoredPlayerPreference = Readonly<{
  schemaVersion: typeof PLAYER_PREFERENCE_SCHEMA_VERSION;
  revision: number;
  locale: CompanionLocale | null;
  disclosureVersion: typeof VOICE_CLOUD_TTS_DISCLOSURE_VERSION | null;
  consent: VoiceCloudTtsConsent;
  decidedAtMs: number | null;
  outputDevice: VoiceOutputDevice;
  inputDevice: VoiceInputDevice;
  micDisclosureVersion: typeof VOICE_MIC_DISCLOSURE_VERSION | null;
  micConsent: VoiceMicConsent;
  micDecidedAtMs: number | null;
  persona: VoicePersona;
  paced: PacedDelivery;
  gamePromptAddition: GamePromptAddition;
  appearance: AppearanceChoice;
  brandIconVariant: BrandIconVariant;
  uiLocale: UiLocale | null;
  localEmbeddingEnabled: boolean;
  memoryCollectionConsent: "accepted" | "revoked";
  memoryCollectionDecidedAtMs: number | null;
  autoCurateMemories: boolean;
  samplingTemperature: SamplingTemperature;
  pttHotkey: PttHotkey;
  transcriptDeliveryMode: TranscriptDeliveryMode;
  vadMode: VadMode;
  vadSensitivity: number;
  vadHangoverMs: number;
  bargeInEnabled: boolean;
  bargeInSensitivity: number;
  asrLocale: AsrLocale;
  outputVolume: number;
  speechSpeed: number;
  speechPitch: number;
  stripActionBeats: boolean;
  gameSurfaceTtsEnabled: boolean;
}>;

export class PlayerPreferenceRevisionConflict extends Error {
  constructor() {
    super("player_preference_revision_conflict");
  }
}

/**
 * In-process listener for committed preference writes. The argument is the
 * committed projection and its revision is strictly greater than every earlier
 * notification for the same resolved file path; failed or conflicting writes
 * never notify.
 */
export type PlayerPreferenceRevisionListener = (preference: PlayerPreference) => void;

const preferenceRevisionListeners = new Map<string, Set<PlayerPreferenceRevisionListener>>();

/**
 * Subscribes to committed writes of the preference file at `path`, shared by
 * every store instance that resolves to that same file. The returned function
 * is idempotent.
 */
export function subscribePlayerPreferenceRevisions(
  path: string,
  listener: PlayerPreferenceRevisionListener,
): () => void {
  const key = resolve(path);
  let listeners = preferenceRevisionListeners.get(key);
  if (listeners === undefined) {
    listeners = new Set<PlayerPreferenceRevisionListener>();
    preferenceRevisionListeners.set(key, listeners);
  }
  listeners.add(listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    listeners.delete(listener);
    if (listeners.size === 0) preferenceRevisionListeners.delete(key);
  };
}

function notifyPlayerPreferenceRevisions(path: string, preference: PlayerPreference): void {
  const listeners = preferenceRevisionListeners.get(resolve(path));
  if (listeners === undefined) return;
  for (const listener of [...listeners]) {
    try {
      listener(preference);
    } catch (error) {
      recordHostDiagnostic({
        level: "warn",
        component: "player_preference_store",
        event: "preference_listener_failed",
        code: "preference_listener_failed",
        ...hostDiagnosticErrorFields(error),
      });
      // A subscriber cannot make a committed write look failed.
    }
  }
}

/** Durable Host-owned player preference (one record for every settings surface). */
export class PlayerPreferenceStore {
  constructor(private readonly path: string) {}

  async read(): Promise<PlayerPreference> {
    return project(await this.load());
  }

  subscribeRevision(listener: PlayerPreferenceRevisionListener): () => void {
    return subscribePlayerPreferenceRevisions(this.path, listener);
  }

  async update(expectedRevision: number, update: PlayerPreferenceAcceptedUpdate): Promise<PlayerPreference> {
    if (!isRevision(expectedRevision)) throw new Error("invalid_player_preference_update");
    // A temperature outside the stated range is refused BY NAME, before the generic gate turns it into
    // `invalid_player_preference_update`: the browser prints the range beside the field, so a refusal that does not
    // say which rule broke leaves the player unable to tell a bad value from a stale revision.
    if (record(update) && update.action === "setSamplingTemperature" && !isSamplingTemperature(update.temperature))
      throw new Error(SAMPLING_TEMPERATURE_OUT_OF_RANGE);
    if (!isUpdate(update)) throw new Error("invalid_player_preference_update");
    return await withPathLock(this.path, async () => {
      const current = await this.load();
      if (current.revision !== expectedRevision) throw new PlayerPreferenceRevisionConflict();
      const next = applyPreferenceUpdate(current, update);
      await writeAtomically(this.path, next);
      const readBack = await this.load();
      if (JSON.stringify(readBack) !== JSON.stringify(next)) throw new Error("player_preference_readback_mismatch");
      const committed = project(readBack);
      notifyPlayerPreferenceRevisions(this.path, committed);
      return committed;
    });
  }

  private async load(): Promise<StoredPlayerPreference> {
    try {
      return validateStored(await readStrictJsonFile(this.path));
    } catch (error) {
      if (isNotFound(error)) return DEFAULT_PLAYER_PREFERENCE;
      recordHostDiagnostic({
        level: "error",
        component: "player_preference_store",
        event: "load_failed",
        code: "invalid_player_preference_store",
        ...hostDiagnosticErrorFields(error),
      });
      throw new Error("invalid_player_preference_store");
    }
  }
}

/**
 * The player's chosen companion language, or undefined when never configured.
 *
 * The runtime resolves this at mount, so the prompt's single language authority
 * and the presentation locale are the player's choice instead of a hardcoded
 * default. An unreadable or corrupt record throws rather than silently speaking
 * a language the player did not choose.
 */
export async function readStoredCompanionLocale(runtimeRoot: string): Promise<CompanionLocale | undefined> {
  const preference = await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read();
  return preference.locale ?? undefined;
}

/**
 * The effective companion language: the surface's own admitted locale, else the player's choice, else the default.
 *
 * ONE SPELLING OF THE RULE, because the surfaces had three. A Game run whose desktop presentation was never admitted read
 * `presentation?.profile.locale` and got nothing, while the same runtime's Magic Context config took the fallback below
 * and wrote `language: zh` - one session, two answers to "which language", and the prompt lost:
 * `{{user}}` rendered as `User` and the Game input header arrived in English (measured in `paired-verify-24`). The
 * admitted locale is a parameter rather than a second function so that every caller resolves through this one line.
 */
export async function resolveCompanionLocale(
  runtimeRoot: string,
  admittedLocale?: CompanionLocale,
): Promise<CompanionLocale> {
  if (admittedLocale !== undefined) return admittedLocale;
  return (await readStoredCompanionLocale(runtimeRoot)) ?? DEFAULT_COMPANION_LOCALE;
}

/**
 * Whether the player chose short paced Chat replies, or false when they never
 * chose.
 *
 * The delivery path reads this per surface instead of carrying a preference of
 * its own, so the settings surface that writes it and the surface that shapes a
 * reply from it are the same authority. An unreadable record throws rather than
 * silently presenting replies in a shape the player did not choose, exactly as
 * the companion-language reader above does.
 */
export async function resolvePacedDelivery(runtimeRoot: string): Promise<PacedDelivery> {
  return (await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read()).paced;
}

/**
 * The player's own addition to the Game companion's instructions, read ONCE at the
 * moment a Game session is constructed.
 *
 * Read-once is the product statement, not an optimisation: a Game session
 * composes its instructions when it starts, and a player who edits this while a
 * game runs must keep playing the game that started - the settings panel says so
 * beside the field. The returned string is therefore what one session carries for
 * its whole life, never re-read per turn.
 *
 * An unreadable record throws rather than silently running with no addition, for
 * the same reason the readers above do: the player wrote text that the product
 * promised to use, and quietly dropping it would be the product forgetting a
 * setting it said it had saved.
 */
export async function resolveGamePromptAddition(runtimeRoot: string): Promise<GamePromptAddition> {
  return (await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read()).gamePromptAddition;
}

/**
 * The sampler temperature this installation sends, or `null` when the bound preset decides it.
 *
 * Resolved at mount, like the Game prompt addition and for the same kind of reason: the value is spliced into
 * `models.json` when the runtime is constructed, so a mid-session edit lands on that surface's NEXT mount. The
 * settings surface says so beside the field rather than implying a live change.
 */
export async function resolveSamplingTemperature(runtimeRoot: string): Promise<SamplingTemperature> {
  return (await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read()).samplingTemperature ?? null;
}

export async function resolveLocalEmbeddingEnabled(runtimeRoot: string): Promise<boolean> {
  return (await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read()).localEmbeddingEnabled ?? true;
}

export async function resolveMemoryCollectionEnabled(runtimeRoot: string): Promise<boolean> {
  const pref = await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read();
  return (pref.memoryCollectionConsent ?? "accepted") === "accepted";
}

export async function resolveAutoCurateMemoriesEnabled(runtimeRoot: string): Promise<boolean> {
  return (await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).read()).autoCurateMemories ?? false;
}

const DEFAULT_PLAYER_PREFERENCE: StoredPlayerPreference = Object.freeze({
  schemaVersion: PLAYER_PREFERENCE_SCHEMA_VERSION,
  revision: 0,
  locale: null,
  disclosureVersion: null,
  consent: "undecided",
  decidedAtMs: null,
  outputDevice: null,
  inputDevice: null,
  micDisclosureVersion: null,
  micConsent: "undecided",
  micDecidedAtMs: null,
  persona: null,
  paced: false,
  gamePromptAddition: "",
  appearance: "system",
  brandIconVariant: DEFAULT_BRAND_ICON_VARIANT,
  uiLocale: null,
  localEmbeddingEnabled: true,
  memoryCollectionConsent: "accepted",
  memoryCollectionDecidedAtMs: null,
  autoCurateMemories: false,
  samplingTemperature: null,
  pttHotkey: null,
  transcriptDeliveryMode: DEFAULT_TRANSCRIPT_DELIVERY_MODE,
  vadMode: DEFAULT_VAD_MODE,
  vadSensitivity: DEFAULT_VAD_SENSITIVITY,
  vadHangoverMs: DEFAULT_VAD_HANGOVER_MS,
  bargeInEnabled: DEFAULT_BARGE_IN_ENABLED,
  bargeInSensitivity: DEFAULT_BARGE_IN_SENSITIVITY,
  asrLocale: null,
  outputVolume: DEFAULT_OUTPUT_VOLUME,
  speechSpeed: DEFAULT_SPEECH_SPEED,
  speechPitch: DEFAULT_SPEECH_PITCH,
  stripActionBeats: DEFAULT_STRIP_ACTION_BEATS,
  gameSurfaceTtsEnabled: DEFAULT_GAME_SURFACE_TTS_ENABLED,
});

function applyPreferenceUpdate(
  current: StoredPlayerPreference,
  update: PlayerPreferenceAcceptedUpdate,
): StoredPlayerPreference {
  const revision = current.revision + 1;
  switch (update.action) {
    case "setLocale":
      return Object.freeze({ ...current, revision, locale: update.locale });
    case "accept":
      return Object.freeze({
        ...current,
        revision,
        disclosureVersion: update.disclosureVersion,
        consent: "accepted",
        decidedAtMs: Date.now(),
      });
    case "revoke":
      return Object.freeze({ ...current, revision, consent: "revoked", decidedAtMs: Date.now() });
    case "setOutputDevice":
      return Object.freeze({ ...current, revision, outputDevice: update.outputDevice });
    case "setInputDevice":
      return Object.freeze({ ...current, revision, inputDevice: update.inputDevice });
    case "acceptMicConsent":
      return Object.freeze({
        ...current,
        revision,
        micDisclosureVersion: update.disclosureVersion,
        micConsent: "accepted",
        micDecidedAtMs: Date.now(),
      });
    case "revokeMicConsent":
      return Object.freeze({ ...current, revision, micConsent: "revoked", micDecidedAtMs: Date.now() });
    case "setPersona":
      return Object.freeze({ ...current, revision, persona: update.persona });
    case "setPaced":
      return Object.freeze({ ...current, revision, paced: update.paced });
    case "setGamePromptAddition":
      return Object.freeze({ ...current, revision, gamePromptAddition: update.addition });
    case "setAppearance":
      return Object.freeze({ ...current, revision, appearance: update.appearance });
    case "setBrandIconVariant":
      return Object.freeze({ ...current, revision, brandIconVariant: update.brandIconVariant });
    case "setUiLocale":
      return Object.freeze({ ...current, revision, uiLocale: update.uiLocale });
    case "setLocalEmbedding":
      return Object.freeze({ ...current, revision, localEmbeddingEnabled: update.enabled });
    case "setMemoryCollectionConsent":
      return Object.freeze({
        ...current,
        revision,
        memoryCollectionConsent: update.consent,
        memoryCollectionDecidedAtMs: Date.now(),
      });
    case "setAutoCurateMemories":
      return Object.freeze({ ...current, revision, autoCurateMemories: update.enabled });
    case "setSamplingTemperature":
      return Object.freeze({ ...current, revision, samplingTemperature: update.temperature });
    case "setVoiceSettings":
      return Object.freeze({
        ...current,
        revision,
        ...(update.pttHotkey === undefined ? {} : { pttHotkey: update.pttHotkey }),
        ...(update.transcriptDeliveryMode === undefined
          ? {}
          : { transcriptDeliveryMode: update.transcriptDeliveryMode }),
        ...(update.vadMode === undefined ? {} : { vadMode: update.vadMode }),
        ...(update.vadSensitivity === undefined ? {} : { vadSensitivity: update.vadSensitivity }),
        ...(update.vadHangoverMs === undefined ? {} : { vadHangoverMs: update.vadHangoverMs }),
        ...(update.bargeInEnabled === undefined ? {} : { bargeInEnabled: update.bargeInEnabled }),
        ...(update.bargeInSensitivity === undefined ? {} : { bargeInSensitivity: update.bargeInSensitivity }),
        ...(update.asrLocale === undefined ? {} : { asrLocale: update.asrLocale }),
        ...(update.outputVolume === undefined ? {} : { outputVolume: update.outputVolume }),
        ...(update.speechSpeed === undefined ? {} : { speechSpeed: update.speechSpeed }),
        ...(update.speechPitch === undefined ? {} : { speechPitch: update.speechPitch }),
        ...(update.stripActionBeats === undefined ? {} : { stripActionBeats: update.stripActionBeats }),
        ...(update.gameSurfaceTtsEnabled === undefined ? {} : { gameSurfaceTtsEnabled: update.gameSurfaceTtsEnabled }),
      });
    default:
      return assertNever(update);
  }
}

function project(value: StoredPlayerPreference): PlayerPreference {
  return Object.freeze({
    revision: value.revision,
    locale: value.locale,
    disclosureVersion: value.disclosureVersion,
    consent: value.consent,
    decidedAtMs: value.decidedAtMs,
    outputDevice: value.outputDevice,
    inputDevice: value.inputDevice,
    micDisclosureVersion: value.micDisclosureVersion,
    micConsent: value.micConsent,
    micDecidedAtMs: value.micDecidedAtMs,
    persona: value.persona,
    paced: value.paced,
    gamePromptAddition: value.gamePromptAddition,
    appearance: value.appearance,
    brandIconVariant: value.brandIconVariant,
    uiLocale: value.uiLocale,
    localEmbeddingEnabled: value.localEmbeddingEnabled,
    memoryCollectionConsent: value.memoryCollectionConsent,
    memoryCollectionDecidedAtMs: value.memoryCollectionDecidedAtMs,
    autoCurateMemories: value.autoCurateMemories,
    samplingTemperature: value.samplingTemperature,
    pttHotkey: value.pttHotkey,
    transcriptDeliveryMode: value.transcriptDeliveryMode,
    vadMode: value.vadMode,
    vadSensitivity: value.vadSensitivity,
    vadHangoverMs: value.vadHangoverMs,
    bargeInEnabled: value.bargeInEnabled,
    bargeInSensitivity: value.bargeInSensitivity,
    asrLocale: value.asrLocale,
    outputVolume: value.outputVolume,
    speechSpeed: value.speechSpeed,
    speechPitch: value.speechPitch,
    stripActionBeats: value.stripActionBeats,
    gameSurfaceTtsEnabled: value.gameSurfaceTtsEnabled,
  });
}

const STORED_PLAYER_PREFERENCE_KEYS = [
  "schemaVersion",
  "revision",
  "locale",
  "disclosureVersion",
  "consent",
  "decidedAtMs",
  "outputDevice",
  "inputDevice",
  "micDisclosureVersion",
  "micConsent",
  "micDecidedAtMs",
  "persona",
  "paced",
  "gamePromptAddition",
  "appearance",
  "brandIconVariant",
  "uiLocale",
  "localEmbeddingEnabled",
  "memoryCollectionConsent",
  "memoryCollectionDecidedAtMs",
  "autoCurateMemories",
  "samplingTemperature",
  "pttHotkey",
  "transcriptDeliveryMode",
  "vadMode",
  "vadSensitivity",
  "vadHangoverMs",
  "bargeInEnabled",
  "bargeInSensitivity",
  "asrLocale",
  "outputVolume",
  "speechSpeed",
  "speechPitch",
  "stripActionBeats",
  "gameSurfaceTtsEnabled",
] as const;

function hasValidRequiredStoredFields(value: Record<string, unknown>): boolean {
  return (
    value.schemaVersion === PLAYER_PREFERENCE_SCHEMA_VERSION &&
    isRevision(value.revision) &&
    isLocaleOrNull(value.locale) &&
    isDisclosureVersionOrNull(value.disclosureVersion) &&
    isConsent(value.consent) &&
    isDecisionTimeOrNull(value.decidedAtMs) &&
    isOutputDevice(value.outputDevice) &&
    isVoicePersona(value.persona) &&
    isPaced(value.paced) &&
    isGamePromptAddition(value.gamePromptAddition) &&
    isAppearanceChoice(value.appearance) &&
    isUiLocaleOrNull(value.uiLocale) &&
    isSamplingTemperature(value.samplingTemperature)
  );
}

function hasValidOptionalStoredFields(value: Record<string, unknown>, present: Record<string, boolean>): boolean {
  return (
    (!present.inputDevice || isInputDevice(value.inputDevice)) &&
    (!present.micDisclosureVersion || isMicDisclosureVersionOrNull(value.micDisclosureVersion)) &&
    (!present.micConsent || isConsent(value.micConsent)) &&
    (!present.micDecidedAtMs || isDecisionTimeOrNull(value.micDecidedAtMs)) &&
    (!present.brandIconVariant || isBrandIconVariant(value.brandIconVariant)) &&
    (!present.localEmbeddingEnabled || typeof value.localEmbeddingEnabled === "boolean") &&
    (!present.memoryCollectionConsent ||
      value.memoryCollectionConsent === "accepted" ||
      value.memoryCollectionConsent === "revoked") &&
    (!present.memoryCollectionDecidedAtMs || isDecisionTimeOrNull(value.memoryCollectionDecidedAtMs)) &&
    (!present.autoCurateMemories || typeof value.autoCurateMemories === "boolean") &&
    (!present.pttHotkey || isPttHotkey(value.pttHotkey)) &&
    (!present.transcriptDeliveryMode || isTranscriptDeliveryMode(value.transcriptDeliveryMode)) &&
    (!present.vadMode || isVadMode(value.vadMode)) &&
    (!present.vadSensitivity || isVadSensitivity(value.vadSensitivity)) &&
    (!present.vadHangoverMs || isVadHangoverMs(value.vadHangoverMs)) &&
    (!present.bargeInEnabled || typeof value.bargeInEnabled === "boolean") &&
    (!present.bargeInSensitivity || isBargeInSensitivity(value.bargeInSensitivity)) &&
    (!present.asrLocale || isAsrLocale(value.asrLocale)) &&
    (!present.outputVolume || isUnitInterval(value.outputVolume)) &&
    (!present.speechSpeed || isSpeechSpeed(value.speechSpeed)) &&
    (!present.speechPitch || isSpeechPitch(value.speechPitch)) &&
    (!present.stripActionBeats || typeof value.stripActionBeats === "boolean") &&
    (!present.gameSurfaceTtsEnabled || typeof value.gameSurfaceTtsEnabled === "boolean")
  );
}

function assertCloudTtsConsentEvidence(
  consent: VoiceCloudTtsConsent,
  disclosureVersion: typeof VOICE_CLOUD_TTS_DISCLOSURE_VERSION | null,
  decidedAtMs: number | null,
): void {
  if (consent === "undecided" && (disclosureVersion !== null || decidedAtMs !== null))
    throw new Error("invalid_player_preference_store");
  if (consent === "accepted" && disclosureVersion !== VOICE_CLOUD_TTS_DISCLOSURE_VERSION)
    throw new Error("invalid_player_preference_store");
  if (consent !== "undecided" && decidedAtMs === null) throw new Error("invalid_player_preference_store");
}

function assertMicConsentEvidence(
  micConsent: VoiceMicConsent,
  micDisclosureVersion: typeof VOICE_MIC_DISCLOSURE_VERSION | null,
  micDecidedAtMs: number | null,
): void {
  if (micConsent === "undecided" && (micDisclosureVersion !== null || micDecidedAtMs !== null))
    throw new Error("invalid_player_preference_store");
  if (micConsent === "accepted" && micDisclosureVersion !== VOICE_MIC_DISCLOSURE_VERSION)
    throw new Error("invalid_player_preference_store");
  if (micConsent !== "undecided" && micDecidedAtMs === null) throw new Error("invalid_player_preference_store");
}

function validateStored(value: unknown): StoredPlayerPreference {
  if (!record(value)) throw new Error("invalid_player_preference_store");
  const hasLocalEmbeddingEnabled = Object.hasOwn(value, "localEmbeddingEnabled");
  const hasBrandIconVariant = Object.hasOwn(value, "brandIconVariant");
  const hasMemoryCollectionConsent = Object.hasOwn(value, "memoryCollectionConsent");
  const hasMemoryCollectionDecidedAtMs = Object.hasOwn(value, "memoryCollectionDecidedAtMs");
  const hasAutoCurateMemories = Object.hasOwn(value, "autoCurateMemories");
  const hasInputDevice = Object.hasOwn(value, "inputDevice");
  const hasMicDisclosureVersion = Object.hasOwn(value, "micDisclosureVersion");
  const hasMicConsent = Object.hasOwn(value, "micConsent");
  const hasMicDecidedAtMs = Object.hasOwn(value, "micDecidedAtMs");
  const optionalStoredKeyPresent: Record<string, boolean> = {
    brandIconVariant: hasBrandIconVariant,
    localEmbeddingEnabled: hasLocalEmbeddingEnabled,
    memoryCollectionConsent: hasMemoryCollectionConsent,
    memoryCollectionDecidedAtMs: hasMemoryCollectionDecidedAtMs,
    autoCurateMemories: hasAutoCurateMemories,
    inputDevice: hasInputDevice,
    micDisclosureVersion: hasMicDisclosureVersion,
    micConsent: hasMicConsent,
    micDecidedAtMs: hasMicDecidedAtMs,
  };
  for (const key of VOICE_PREFERENCE_TUNING_KEYS) optionalStoredKeyPresent[key] = Object.hasOwn(value, key);
  if (
    !hasValidRequiredStoredFields(value) ||
    !hasValidOptionalStoredFields(value, optionalStoredKeyPresent) ||
    !hasExactKeys(
      value,
      STORED_PLAYER_PREFERENCE_KEYS.filter((key) => optionalStoredKeyPresent[key] ?? true),
    )
  )
    throw new Error("invalid_player_preference_store");

  const disclosureVersion = value.disclosureVersion as typeof VOICE_CLOUD_TTS_DISCLOSURE_VERSION | null;
  const consent = value.consent as VoiceCloudTtsConsent;
  assertCloudTtsConsentEvidence(consent, disclosureVersion, value.decidedAtMs as number | null);

  const micDisclosureVersion = hasMicDisclosureVersion
    ? (value.micDisclosureVersion as typeof VOICE_MIC_DISCLOSURE_VERSION | null)
    : null;
  const micConsent = hasMicConsent ? (value.micConsent as VoiceMicConsent) : "undecided";
  const micDecidedAtMs = hasMicDecidedAtMs ? (value.micDecidedAtMs as number | null) : null;
  assertMicConsentEvidence(micConsent, micDisclosureVersion, micDecidedAtMs);

  return Object.freeze({
    schemaVersion: PLAYER_PREFERENCE_SCHEMA_VERSION,
    revision: value.revision as number,
    locale: value.locale as CompanionLocale | null,
    disclosureVersion,
    consent,
    decidedAtMs: value.decidedAtMs as number | null,
    outputDevice: value.outputDevice as VoiceOutputDevice,
    inputDevice: hasInputDevice ? (value.inputDevice as VoiceInputDevice) : null,
    micDisclosureVersion,
    micConsent,
    micDecidedAtMs,
    persona: value.persona as VoicePersona,
    paced: value.paced as PacedDelivery,
    gamePromptAddition: value.gamePromptAddition as GamePromptAddition,
    appearance: value.appearance as AppearanceChoice,
    brandIconVariant: hasBrandIconVariant ? (value.brandIconVariant as BrandIconVariant) : DEFAULT_BRAND_ICON_VARIANT,
    uiLocale: value.uiLocale as UiLocale | null,
    localEmbeddingEnabled: hasLocalEmbeddingEnabled ? (value.localEmbeddingEnabled as boolean) : true,
    memoryCollectionConsent: hasMemoryCollectionConsent
      ? (value.memoryCollectionConsent as "accepted" | "revoked")
      : "accepted",
    memoryCollectionDecidedAtMs: hasMemoryCollectionDecidedAtMs
      ? (value.memoryCollectionDecidedAtMs as number | null)
      : null,
    autoCurateMemories: hasAutoCurateMemories ? (value.autoCurateMemories as boolean) : false,
    samplingTemperature: value.samplingTemperature as SamplingTemperature,
    pttHotkey: optionalStoredKeyPresent.pttHotkey ? (value.pttHotkey as PttHotkey) : null,
    transcriptDeliveryMode: optionalStoredKeyPresent.transcriptDeliveryMode
      ? (value.transcriptDeliveryMode as TranscriptDeliveryMode)
      : DEFAULT_TRANSCRIPT_DELIVERY_MODE,
    vadMode: optionalStoredKeyPresent.vadMode ? (value.vadMode as VadMode) : DEFAULT_VAD_MODE,
    vadSensitivity: optionalStoredKeyPresent.vadSensitivity
      ? (value.vadSensitivity as number)
      : DEFAULT_VAD_SENSITIVITY,
    vadHangoverMs: optionalStoredKeyPresent.vadHangoverMs ? (value.vadHangoverMs as number) : DEFAULT_VAD_HANGOVER_MS,
    bargeInEnabled: optionalStoredKeyPresent.bargeInEnabled
      ? (value.bargeInEnabled as boolean)
      : DEFAULT_BARGE_IN_ENABLED,
    bargeInSensitivity: optionalStoredKeyPresent.bargeInSensitivity
      ? (value.bargeInSensitivity as number)
      : DEFAULT_BARGE_IN_SENSITIVITY,
    asrLocale: optionalStoredKeyPresent.asrLocale ? (value.asrLocale as AsrLocale) : null,
    outputVolume: optionalStoredKeyPresent.outputVolume ? (value.outputVolume as number) : DEFAULT_OUTPUT_VOLUME,
    speechSpeed: optionalStoredKeyPresent.speechSpeed ? (value.speechSpeed as number) : DEFAULT_SPEECH_SPEED,
    speechPitch: optionalStoredKeyPresent.speechPitch ? (value.speechPitch as number) : DEFAULT_SPEECH_PITCH,
    stripActionBeats: optionalStoredKeyPresent.stripActionBeats
      ? (value.stripActionBeats as boolean)
      : DEFAULT_STRIP_ACTION_BEATS,
    gameSurfaceTtsEnabled: optionalStoredKeyPresent.gameSurfaceTtsEnabled
      ? (value.gameSurfaceTtsEnabled as boolean)
      : DEFAULT_GAME_SURFACE_TTS_ENABLED,
  });
}

function isIdentityUpdate(value: Record<string, unknown>): boolean {
  if (value.action === "setLocale") {
    return hasExactKeys(value, ["action", "locale"]) && isLocale(value.locale);
  }
  if (value.action === "accept") {
    return (
      hasExactKeys(value, ["action", "disclosureVersion"]) &&
      value.disclosureVersion === VOICE_CLOUD_TTS_DISCLOSURE_VERSION
    );
  }
  if (value.action === "revoke") return hasExactKeys(value, ["action"]);
  if (value.action === "setOutputDevice") {
    return hasExactKeys(value, ["action", "outputDevice"]) && isOutputDevice(value.outputDevice);
  }
  return value.action === "setPersona" && hasExactKeys(value, ["action", "persona"]) && isVoicePersona(value.persona);
}

function isVoiceInputUpdate(value: Record<string, unknown>): boolean {
  if (value.action === "setInputDevice") {
    return hasExactKeys(value, ["action", "inputDevice"]) && isInputDevice(value.inputDevice);
  }
  if (value.action === "acceptMicConsent") {
    return (
      hasExactKeys(value, ["action", "disclosureVersion"]) && value.disclosureVersion === VOICE_MIC_DISCLOSURE_VERSION
    );
  }
  if (value.action === "revokeMicConsent") return hasExactKeys(value, ["action"]);
  if (value.action === "setPaced") return hasExactKeys(value, ["action", "paced"]) && isPaced(value.paced);
  if (value.action === "setGamePromptAddition") {
    return hasExactKeys(value, ["action", "addition"]) && isGamePromptAddition(value.addition);
  }
  return (
    value.action === "setAppearance" &&
    hasExactKeys(value, ["action", "appearance"]) &&
    isAppearanceChoice(value.appearance)
  );
}

function isAppearanceAndSystemUpdate(value: Record<string, unknown>): boolean {
  if (value.action === "setBrandIconVariant") {
    return hasExactKeys(value, ["action", "brandIconVariant"]) && isBrandIconVariant(value.brandIconVariant);
  }
  if (value.action === "setUiLocale") {
    return hasExactKeys(value, ["action", "uiLocale"]) && isUiLocale(value.uiLocale);
  }
  if (value.action === "setLocalEmbedding") {
    return hasExactKeys(value, ["action", "enabled"]) && typeof value.enabled === "boolean";
  }
  if (value.action === "setMemoryCollectionConsent") {
    return hasExactKeys(value, ["action", "consent"]) && (value.consent === "accepted" || value.consent === "revoked");
  }
  if (value.action === "setAutoCurateMemories") {
    return hasExactKeys(value, ["action", "enabled"]) && typeof value.enabled === "boolean";
  }
  return (
    value.action === "setSamplingTemperature" &&
    hasExactKeys(value, ["action", "temperature"]) &&
    isSamplingTemperature(value.temperature)
  );
}

function isUpdate(value: unknown): value is PlayerPreferenceAcceptedUpdate {
  if (!record(value) || typeof value.action !== "string") return false;
  return (
    isIdentityUpdate(value) ||
    isVoiceInputUpdate(value) ||
    isAppearanceAndSystemUpdate(value) ||
    isVoiceSettingsUpdate(value)
  );
}

const isBoolean = (value: unknown): boolean => typeof value === "boolean";

const VOICE_SETTINGS_FIELD_VALIDATORS: Readonly<Record<string, (value: unknown) => boolean>> = {
  pttHotkey: isPttHotkey,
  transcriptDeliveryMode: isTranscriptDeliveryMode,
  vadMode: isVadMode,
  vadSensitivity: isVadSensitivity,
  vadHangoverMs: isVadHangoverMs,
  bargeInEnabled: isBoolean,
  bargeInSensitivity: isBargeInSensitivity,
  asrLocale: isAsrLocale,
  outputVolume: isUnitInterval,
  speechSpeed: isSpeechSpeed,
  speechPitch: isSpeechPitch,
  stripActionBeats: isBoolean,
  gameSurfaceTtsEnabled: isBoolean,
};

function isVoiceSettingsUpdate(value: Record<string, unknown>): boolean {
  if (value.action !== "setVoiceSettings") return false;
  for (const key of Object.keys(value)) {
    if (key === "action") continue;
    const validate = VOICE_SETTINGS_FIELD_VALIDATORS[key];
    if (validate === undefined || !validate(value[key])) return false;
  }
  return true;
}

function isPttHotkey(value: unknown): value is PttHotkey {
  if (value === null) return true;
  if (typeof value !== "string" || value.length === 0 || value.length > PTT_HOTKEY_MAX_LENGTH) return false;
  if (!PTT_HOTKEY_PATTERN.test(value)) return false;
  if (/^(?:Ctrl|Alt|Shift|Win)\+/.test(value)) return true;
  return !/^(?:[A-Z0-9]|Space)$/.test(value);
}

function isTranscriptDeliveryMode(value: unknown): value is TranscriptDeliveryMode {
  return typeof value === "string" && (TRANSCRIPT_DELIVERY_MODES as readonly string[]).includes(value);
}

function isVadMode(value: unknown): value is VadMode {
  return typeof value === "string" && (VAD_MODES as readonly string[]).includes(value);
}

function isFiniteNumberInRange(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function isVadSensitivity(value: unknown): value is number {
  return isFiniteNumberInRange(value, VAD_SENSITIVITY_MIN, VAD_SENSITIVITY_MAX);
}

function isVadHangoverMs(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= VAD_HANGOVER_MS_MIN && value <= VAD_HANGOVER_MS_MAX
  );
}

function isBargeInSensitivity(value: unknown): value is number {
  return isFiniteNumberInRange(value, BARGE_IN_SENSITIVITY_MIN, BARGE_IN_SENSITIVITY_MAX);
}

function isAsrLocale(value: unknown): value is AsrLocale {
  return (
    value === null ||
    (typeof value === "string" && value.length <= ASR_LOCALE_MAX_LENGTH && ASR_LOCALE_PATTERN.test(value))
  );
}

function isUnitInterval(value: unknown): value is number {
  return isFiniteNumberInRange(value, OUTPUT_VOLUME_MIN, OUTPUT_VOLUME_MAX);
}

function isSpeechSpeed(value: unknown): value is number {
  return isFiniteNumberInRange(value, SPEECH_SPEED_MIN, SPEECH_SPEED_MAX);
}

function isSpeechPitch(value: unknown): value is number {
  return isFiniteNumberInRange(value, SPEECH_PITCH_MIN, SPEECH_PITCH_MAX);
}

function isLocale(value: unknown): value is CompanionLocale {
  return (
    typeof value === "string" && value.length <= COMPANION_LOCALE_MAX_LENGTH && COMPANION_LOCALE_PATTERN.test(value)
  );
}

function isLocaleOrNull(value: unknown): value is CompanionLocale | null {
  return value === null || isLocale(value);
}

/**
 * `null` = Windows default output at each open; `waveout:N` pins one endpoint.
 * The shape is bounded and exact: no path, device name, or free text is ever
 * stored, so a stale endpoint cannot be confused with a filesystem target.
 */
function isOutputDevice(value: unknown): value is VoiceOutputDevice {
  return value === null || (typeof value === "string" && /^waveout:\d{1,4}$/.test(value));
}

function isInputDevice(value: unknown): value is VoiceInputDevice {
  return (
    value === null ||
    (typeof value === "string" && /^(?:wavein:[0-9]{1,4}|wasapi:[A-Za-z0-9_.{}:-]{1,128})$/.test(value))
  );
}

function isMicDisclosureVersionOrNull(value: unknown): value is typeof VOICE_MIC_DISCLOSURE_VERSION | null {
  return value === null || value === VOICE_MIC_DISCLOSURE_VERSION;
}

/**
 * `null` = no persona (the gateway variable stays unset); a pinned value is the
 * frozen lowercase-snake persona shape only - never free text or a display name.
 */
function isVoicePersona(value: unknown): value is VoicePersona {
  return (
    value === null ||
    (typeof value === "string" && value.length <= VOICE_PERSONA_MAX_LENGTH && VOICE_PERSONA_PATTERN.test(value))
  );
}

/** The player's own yes/no: a real boolean, never a truthy string or number. */
function isPaced(value: unknown): value is PacedDelivery {
  return typeof value === "boolean";
}

/** One of the three appearances, exactly - never a free string from the wire. */
function isAppearanceChoice(value: unknown): value is AppearanceChoice {
  return typeof value === "string" && (APPEARANCE_CHOICES as readonly string[]).includes(value);
}

/** One of the three brand icon variants, exactly - never a free string from the wire. */
function isBrandIconVariant(value: unknown): value is BrandIconVariant {
  return typeof value === "string" && (BRAND_ICON_VARIANTS as readonly string[]).includes(value);
}

/** One of the two catalogues this product ships, exactly - never a free string from the wire. */
function isUiLocale(value: unknown): value is UiLocale {
  return value === "en" || value === "zh-CN";
}

function isUiLocaleOrNull(value: unknown): value is UiLocale | null {
  return value === null || isUiLocale(value);
}

/**
 * The stated range and nothing else: `null` means "follow the preset", a finite number inside the bounds means the
 * player pinned it, and anything else is refused by name rather than clamped into the range.
 */
function isSamplingTemperature(value: unknown): value is SamplingTemperature {
  if (value === null) return true;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= SAMPLING_TEMPERATURE_MIN &&
    value <= SAMPLING_TEMPERATURE_MAX
  );
}

/**
 * The player's own text, bounded by the one ceiling the browser field enforces.
 *
 * Measured in UTF-16 code units because that is what the textarea and the counter
 * the player reads measure, and a store that counted differently from its own
 * field would save a document the field can never show back to its author.
 */
function isGamePromptAddition(value: unknown): value is GamePromptAddition {
  return typeof value === "string" && value.length <= MAX_GAME_PROMPT_ADDITION_CHARS;
}

function isConsent(value: unknown): value is VoiceCloudTtsConsent {
  return typeof value === "string" && (PLAYER_PREFERENCE_CONSENT_STATES as readonly string[]).includes(value);
}

function isDisclosureVersionOrNull(value: unknown): value is string | null {
  return value === null || value === VOICE_CLOUD_TTS_DISCLOSURE_VERSION;
}

function isDecisionTimeOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function writeAtomically(path: string, value: StoredPlayerPreference): Promise<void> {
  await atomicWriteFile(path, JSON.stringify(value));
}
