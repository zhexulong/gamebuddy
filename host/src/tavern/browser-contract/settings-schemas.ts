import { Type } from "typebox";
import { PROFILE_BACKUP_RESTORE_REFUSAL_REASONS } from "../../profile-backup-restore-refusal-reasons.generated.js";
import {
  MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES,
  MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES,
} from "../../profile-backup/profile-backup-limits.js";
import { TavernAppearanceChoiceV1Schema } from "./tavern-appearance-choices.generated.js";
import { TavernVoicePlaybackTerminalStatusV1Schema } from "./voice-playback-terminal-statuses.generated.js";
import { ApiVersion, MAX_GAME_PROMPT_ADDITION_CHARS, Revision, strictObject } from "./schema-primitives.js";
export { TavernVoicePlaybackTerminalStatusV1Schema };

/**
 * `profile.backup.export`: the whole profile as one archive, or a refusal that names what it could
 * not read.
 *
 * `document` is the archive itself - the Host's own bytes - so the browser saves exactly what the
 * Host produced and never re-serialises it. It carries no ceiling on purpose: a profile's size is
 * the player's data, and a contract bound below the largest legitimate profile would refuse a
 * backup exactly when the player needed one most (the defect the Chat list already paid for with
 * its own removed count cap).
 *
 * A refusal is a bounded list of authority ids rather than a sentence: the ids are members of the
 * Host's own `PROFILE_BACKUP_AUTHORITIES` declaration, and the surface turns each into the player's
 * language. "The backup failed" tells a player nothing about which of their chats, companions or
 * Memory is unreadable, so the id is the fact this wire has to carry.
 */
export const ProfileBackupExportV1Schema = Type.Union([
  strictObject({
    status: Type.Literal("saved"),
    fileName: Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._-]+$" }),
    document: Type.String({ minLength: 1 }),
  }),
  strictObject({
    status: Type.Literal("refused"),
    unreadable: Type.Array(Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9-]*$" }), {
      minItems: 1,
      maxItems: 16,
    }),
  }),
]);

export { MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES, MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES };

/**
 * `profile.backup.import`: one whole-profile backup document, carried whole, to be restored by the next Host start.
 *
 * `document` is the archive's own JSON text, exactly as `profile.backup.export` saved it; the Host validates and
 * stages it, and the next start swaps the declared authorities in before mounting any store.
 */
export const ProfileBackupImportCommandV1Schema = strictObject({
  apiVersion: ApiVersion,
  document: Type.String({ minLength: 1, maxLength: MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES }),
});

/**
 * The refusal vocabulary of an import: which validation step the archive failed, and the authority it names where
 * the step addresses one. The surface turns each reason into the player's language.
 */
export const ProfileBackupImportResultV1Schema = Type.Union([
  strictObject({
    status: Type.Literal("staged"),
    authorities: Type.Integer({ minimum: 0, maximum: 16 }),
    entries: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    restartRequired: Type.Literal(true),
  }),
  strictObject({
    status: Type.Literal("refused"),
    reason: Type.Union(PROFILE_BACKUP_RESTORE_REFUSAL_REASONS.map((reason) => Type.Literal(reason))),
    authority: Type.Union([Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9-]*$" }), Type.Null()]),
  }),
]);

/**
 * The bounded MIMO voice persona id (`null` = no persona selected). The set of
 * ids is the extension's (`MIMO_TTS_PERSONAS`); this contract binds only the
 * shape, so the catalogue can grow without a Host edit.
 */
export const TavernVoicePersonaV1Schema = Type.Union([
  Type.Null(),
  Type.String({ pattern: "^[a-z][a-z0-9_]{0,31}$", maxLength: 32 }),
]);
const VOICE_INPUT_DEVICE_ID_PATTERN = "^(?:wavein:[0-9]{1,4}|wasapi:[A-Za-z0-9_.{}:-]{1,128})$";
const PTT_HOTKEY_PATTERN = "^(?:Ctrl\\+|Alt\\+|Shift\\+|Win\\+){0,4}(?:F(?:1[0-9]|2[0-4]|[1-9])|Space|[A-Z0-9])$";
const PTT_HOTKEY_MAX_LENGTH = 48;
const ASR_LOCALE_PATTERN = "^(?:auto|[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3})$";
const VOICE_PROVIDER_LOCALE_PATTERN = ASR_LOCALE_PATTERN;
const VOICE_PROVIDER_ENDPOINT_MAX_LENGTH = 512;
const VOICE_PROVIDER_MODEL_MAX_LENGTH = 128;
const VOICE_PROVIDER_VOICE_MAX_LENGTH = 128;
/** Capture input endpoint, matching `VoiceInputDeviceInfo` in `packages/voice-protocol`. */
export const TavernVoiceInputDeviceV1Schema = strictObject({
  id: Type.String({ pattern: VOICE_INPUT_DEVICE_ID_PATTERN }),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  isLoopback: Type.Optional(Type.Boolean()),
});
/** Host-owned cloud TTS disclosure/consent and independent microphone consent projection. No credentials or provider facts are expressible. */
export const TavernVoicePreferenceV1Schema = strictObject({
  revision: Revision,
  disclosureVersion: Type.Union([Type.Literal("mimo-cloud-tts-v1"), Type.Null()]),
  consent: Type.Union([Type.Literal("undecided"), Type.Literal("accepted"), Type.Literal("revoked")]),
  decidedAtMs: Type.Union([Revision, Type.Null()]),
  /** `null` = Windows default output; `waveout:N` pins one enumerated endpoint. */
  outputDevice: Type.Union([Type.Null(), Type.String({ pattern: "^waveout:[0-9]{1,4}$", maxLength: 16 })]),
  inputDevice: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: VOICE_INPUT_DEVICE_ID_PATTERN })])),
  micDisclosureVersion: Type.Optional(Type.Union([Type.Literal("mic-open-v1"), Type.Null()])),
  micConsent: Type.Optional(Type.Union([Type.Literal("undecided"), Type.Literal("accepted"), Type.Literal("revoked")])),
  micDecidedAtMs: Type.Optional(Type.Union([Revision, Type.Null()])),
  // The selected MIMO voice persona (`GAMEBUDDY_MIMO_PERSONA`): null means no
  // persona chosen; the desktop entry then resolves the product's default persona
  // (and clamps an unlisted id) so a consented player hears the companion by
  // default. Same bounded lowercase-snake shape the store enforces.
  persona: TavernVoicePersonaV1Schema,
  pttHotkey: Type.Optional(
    Type.Union([Type.Null(), Type.String({ pattern: PTT_HOTKEY_PATTERN, maxLength: PTT_HOTKEY_MAX_LENGTH })]),
  ),
  transcriptDeliveryMode: Type.Optional(Type.Union([Type.Literal("auto_submit"), Type.Literal("manual_confirm")])),
  vadMode: Type.Optional(Type.Union([Type.Literal("silero"), Type.Literal("rms")])),
  vadSensitivity: Type.Optional(Type.Number({ minimum: 0.05, maximum: 0.95 })),
  vadHangoverMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 2000 })),
  bargeInEnabled: Type.Optional(Type.Boolean()),
  bargeInSensitivity: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  asrLocale: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: ASR_LOCALE_PATTERN, maxLength: 64 })])),
  outputVolume: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  speechSpeed: Type.Optional(Type.Number({ minimum: 0.5, maximum: 2.0 })),
  speechPitch: Type.Optional(Type.Number({ minimum: 0.5, maximum: 2.0 })),
  stripActionBeats: Type.Optional(Type.Boolean()),
  gameSurfaceTtsEnabled: Type.Optional(Type.Boolean()),
});
export const TavernVoicePreferenceConsentCommandV1Schema = Type.Union([
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("accept"),
    disclosureVersion: Type.Literal("mimo-cloud-tts-v1"),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("revoke"),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("setOutputDevice"),
    outputDevice: Type.Union([Type.Null(), Type.String({ pattern: "^waveout:[0-9]{1,4}$", maxLength: 16 })]),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("setPersona"),
    persona: TavernVoicePersonaV1Schema,
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("setInputDevice"),
    inputDevice: Type.Union([Type.Null(), Type.String({ pattern: VOICE_INPUT_DEVICE_ID_PATTERN })]),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("acceptMicConsent"),
    disclosureVersion: Type.Literal("mic-open-v1"),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("revokeMicConsent"),
  }),
  strictObject({
    expectedRevision: Revision,
    action: Type.Literal("setVoiceSettings"),
    pttHotkey: Type.Optional(
      Type.Union([Type.Null(), Type.String({ pattern: PTT_HOTKEY_PATTERN, maxLength: PTT_HOTKEY_MAX_LENGTH })]),
    ),
    transcriptDeliveryMode: Type.Optional(Type.Union([Type.Literal("auto_submit"), Type.Literal("manual_confirm")])),
    vadMode: Type.Optional(Type.Union([Type.Literal("silero"), Type.Literal("rms")])),
    vadSensitivity: Type.Optional(Type.Number({ minimum: 0.05, maximum: 0.95 })),
    vadHangoverMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 2000 })),
    bargeInEnabled: Type.Optional(Type.Boolean()),
    bargeInSensitivity: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    asrLocale: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: ASR_LOCALE_PATTERN, maxLength: 64 })])),
    outputVolume: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    speechSpeed: Type.Optional(Type.Number({ minimum: 0.5, maximum: 2.0 })),
    speechPitch: Type.Optional(Type.Number({ minimum: 0.5, maximum: 2.0 })),
    stripActionBeats: Type.Optional(Type.Boolean()),
    gameSurfaceTtsEnabled: Type.Optional(Type.Boolean()),
  }),
]);

export const TavernVoiceProviderTtsModeV1Schema = Type.Union([
  Type.Literal("builtin_mimo"),
  Type.Literal("openai_compatible"),
  Type.Literal("local"),
]);
export const TavernVoiceProviderSttModeV1Schema = Type.Union([
  Type.Literal("builtin_groq"),
  Type.Literal("local_sensevoice"),
  Type.Literal("openai_compatible"),
  Type.Literal("local"),
]);
export const TavernVoiceProviderTtsV1Schema = strictObject({
  mode: TavernVoiceProviderTtsModeV1Schema,
  baseUrl: Type.String({ maxLength: VOICE_PROVIDER_ENDPOINT_MAX_LENGTH }),
  model: Type.String({ maxLength: VOICE_PROVIDER_MODEL_MAX_LENGTH }),
  voice: Type.String({ maxLength: VOICE_PROVIDER_VOICE_MAX_LENGTH }),
  locale: Type.String({ maxLength: 64, pattern: VOICE_PROVIDER_LOCALE_PATTERN }),
  allowLoopbackHttp: Type.Boolean(),
  hasApiKey: Type.Boolean(),
  apiKeyMask: Type.Union([Type.Null(), Type.String({ maxLength: 32 })]),
});
export const TavernVoiceProviderSttV1Schema = strictObject({
  mode: TavernVoiceProviderSttModeV1Schema,
  baseUrl: Type.String({ maxLength: VOICE_PROVIDER_ENDPOINT_MAX_LENGTH }),
  model: Type.String({ maxLength: VOICE_PROVIDER_MODEL_MAX_LENGTH }),
  locale: Type.String({ maxLength: 64, pattern: VOICE_PROVIDER_LOCALE_PATTERN }),
  allowLoopbackHttp: Type.Boolean(),
  hasApiKey: Type.Boolean(),
  apiKeyMask: Type.Union([Type.Null(), Type.String({ maxLength: 32 })]),
});
export const TavernVoiceProviderStateV1Schema = strictObject({
  revision: Revision,
  tts: TavernVoiceProviderTtsV1Schema,
  stt: TavernVoiceProviderSttV1Schema,
});
export const TavernVoiceProviderTtsUpdateV1Schema = strictObject({
  mode: Type.Optional(TavernVoiceProviderTtsModeV1Schema),
  baseUrl: Type.Optional(Type.String({ maxLength: VOICE_PROVIDER_ENDPOINT_MAX_LENGTH })),
  model: Type.Optional(Type.String({ maxLength: VOICE_PROVIDER_MODEL_MAX_LENGTH })),
  voice: Type.Optional(Type.String({ maxLength: VOICE_PROVIDER_VOICE_MAX_LENGTH })),
  locale: Type.Optional(Type.String({ maxLength: 64, pattern: VOICE_PROVIDER_LOCALE_PATTERN })),
  allowLoopbackHttp: Type.Optional(Type.Boolean()),
  apiKey: Type.Optional(Type.String({ maxLength: 4096 })),
  clearApiKey: Type.Optional(Type.Boolean()),
});
export const TavernVoiceProviderSttUpdateV1Schema = strictObject({
  mode: Type.Optional(TavernVoiceProviderSttModeV1Schema),
  baseUrl: Type.Optional(Type.String({ maxLength: VOICE_PROVIDER_ENDPOINT_MAX_LENGTH })),
  model: Type.Optional(Type.String({ maxLength: VOICE_PROVIDER_MODEL_MAX_LENGTH })),
  locale: Type.Optional(Type.String({ maxLength: 64, pattern: VOICE_PROVIDER_LOCALE_PATTERN })),
  allowLoopbackHttp: Type.Optional(Type.Boolean()),
  apiKey: Type.Optional(Type.String({ maxLength: 4096 })),
  clearApiKey: Type.Optional(Type.Boolean()),
});
export const TavernVoiceProviderUpdateCommandV1Schema = strictObject({
  expectedRevision: Revision,
  tts: Type.Optional(TavernVoiceProviderTtsUpdateV1Schema),
  stt: Type.Optional(TavernVoiceProviderSttUpdateV1Schema),
});
export const TavernVoiceProviderTestCommandV1Schema = strictObject({
  expectedRevision: Revision,
  target: Type.Union([Type.Literal("tts"), Type.Literal("stt")]),
});
export const TavernVoiceProviderProbeV1Schema = strictObject({
  outcome: Type.Union([
    Type.Literal("connected"),
    Type.Literal("unauthorized"),
    Type.Literal("not_found"),
    Type.Literal("rate_limited"),
    Type.Literal("invalid_endpoint"),
    Type.Literal("endpoint_error"),
    Type.Literal("unreachable"),
    Type.Literal("timeout"),
    Type.Literal("invalid_response"),
  ]),
  target: Type.Union([Type.Literal("tts"), Type.Literal("stt")]),
});

/**
 * Read-only enumeration of the output endpoints the Voice Gateway can render
 * to. `id` is the frozen `waveout:N` selection stored by the preference; `name`
 * is the driver's bounded display label. An empty list means no enumerable
 * endpoint is available (gateway absent, non-Windows, or headless).
 */
export const TavernVoiceDevicesV1Schema = strictObject({
  devices: Type.Array(
    strictObject({
      id: Type.String({ pattern: "^waveout:[0-9]{1,4}$", maxLength: 16 }),
      name: Type.String({ minLength: 1, maxLength: 128 }),
    }),
    { maxItems: 32 },
  ),
  /** Capture input endpoints, matching `VoiceInputDeviceInfo` in `packages/voice-protocol`. */
  inputDevices: Type.Optional(Type.Array(TavernVoiceInputDeviceV1Schema, { maxItems: 32 })),
  /** The Windows default endpoint is always selectable and is not enumerated. */
  defaultSelectable: Type.Literal(true),
});

/**
 * Host-owned companion language preference. The Tavern (frontend) is the
 * single configuration point for the companion language: Agent session
 * language, companion presentation locale and fixture required-live-locale all
 * derive from it instead of each side hard-coding its own.
 */
export const TavernCompanionLocaleV1Schema = Type.String({
  minLength: 2,
  maxLength: 64,
  pattern: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$",
});

export const TavernLanguagePreferenceV1Schema = strictObject({
  revision: Revision,
  locale: Type.Union([TavernCompanionLocaleV1Schema, Type.Null()]),
});
export const TavernLanguagePreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  locale: TavernCompanionLocaleV1Schema,
});

/**
 * Host-owned delivery preference: whether Chat replies arrive as short paced
 * pieces instead of one whole message.
 *
 * It reads exactly what the player chose; which surfaces honour it, and how an
 * un-chosen record falls for each of them, belongs to the delivery path rather
 * than to this wire.
 */
export const TavernDeliveryPreferenceV1Schema = strictObject({
  revision: Revision,
  paced: Type.Boolean(),
});
export const TavernDeliveryPreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  paced: Type.Boolean(),
});

/**
 * The sampler temperature this installation sends instead of the bound preset's.
 *
 * ONE field, because one field is what the product carries (`preset-sampling.ts` `withPlayerSamplingTemperature`): the
 * other seven sampler keys stay the preset's, and a wire that offered them would be offering control that does not
 * reach the request. `null` is "follow the preset" - a real choice, not an absence - and a number is the player's own,
 * bounded by the range the store and this schema state once.
 */
export const TavernSamplerPreferenceV1Schema = strictObject({
  revision: Revision,
  temperature: Type.Union([Type.Number({ minimum: 0, maximum: 2 }), Type.Null()]),
});
export const TavernSamplerPreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  temperature: Type.Union([Type.Number({ minimum: 0, maximum: 2 }), Type.Null()]),
});

/**
 * The player's own addition to the Game companion's starting instructions.
 *
 * The addition is an ADDITION, and the wire says so by carrying only the addition: it is
 * rendered AFTER the Host floor (observation honesty, the emote channel, the player's
 * language), which is what makes those rules un-editable from a settings field. `revision`
 * is the shared record's, so a write here cannot silently discard a concurrent language or
 * voice write.
 *
 * An empty `addition` is the player having added nothing, which is a different fact from a
 * never-written record at `revision: 0`.
 */
export const TavernGamePromptAdditionV1Schema = strictObject({
  revision: Revision,
  addition: Type.String({
    maxLength: MAX_GAME_PROMPT_ADDITION_CHARS,
    format: "tavern-browser-game-prompt-addition-v1",
  }),
});

export const TavernGamePromptAdditionCommandV1Schema = strictObject({
  expectedRevision: Revision,
  addition: Type.String({
    maxLength: MAX_GAME_PROMPT_ADDITION_CHARS,
    format: "tavern-browser-game-prompt-addition-v1",
  }),
});

export const TavernAppearancePreferenceV1Schema = strictObject({
  revision: Revision,
  appearance: TavernAppearanceChoiceV1Schema,
});
export const TavernAppearancePreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  appearance: TavernAppearanceChoiceV1Schema,
});

export const TavernEmbeddingPreferenceV1Schema = strictObject({
  revision: Revision,
  enabled: Type.Boolean(),
});
export const TavernEmbeddingPreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  enabled: Type.Boolean(),
});

/**
 * The interface's own display language: one of the catalogues this product ships.
 *
 * Not the companion language (`TavernCompanionLocaleV1Schema`, an open bounded BCP-47 tag): the two
 * are separate choices and one never rewrites the other. This one is CLOSED, because a UI language
 * the browser has no catalogue for cannot be painted at all - the wire refuses a third value rather
 * than storing one. `locale` is null when the player has never chosen, and the page then follows the
 * browser's own language.
 */
export const TavernUiLocaleV1Schema = Type.Union([Type.Literal("en"), Type.Literal("zh-CN")]);

export const TavernUiLanguagePreferenceV1Schema = strictObject({
  revision: Revision,
  locale: Type.Union([TavernUiLocaleV1Schema, Type.Null()]),
});
export const TavernUiLanguagePreferenceCommandV1Schema = strictObject({
  expectedRevision: Revision,
  locale: TavernUiLocaleV1Schema,
});

export const TavernVoicePlaybackFrameFormatV1Schema = strictObject({
  sampleRate: Type.Literal(16_000),
  channels: Type.Literal(1),
  encoding: Type.Literal("pcm_s16le"),
});
export const TavernVoicePlaybackSpeechJobIdV1Schema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[A-Za-z0-9_.-]+$",
});
export const TavernVoicePlaybackTextFrameSliceV1Schema = strictObject({
  text: Type.String({ maxLength: 16_384 }),
  startFrame: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  endFrame: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
});
export const TavernVoicePlaybackOpenCommandV1Schema = strictObject({
  speechJobId: TavernVoicePlaybackSpeechJobIdV1Schema,
  playbackEpoch: Revision,
  textFrameSlices: Type.Optional(Type.Array(TavernVoicePlaybackTextFrameSliceV1Schema, { maxItems: 4096 })),
});
export const TavernVoicePlaybackOpenV1Schema = strictObject({
  operation: Type.Literal("voice.playback.open"),
  streamId: Type.String({ pattern: "^[A-Za-z0-9_-]{22,128}$" }),
  speechJobId: TavernVoicePlaybackSpeechJobIdV1Schema,
  playbackEpoch: Revision,
  frameFormat: TavernVoicePlaybackFrameFormatV1Schema,
});
export const TavernVoicePlaybackObserveCommandV1Schema = strictObject({
  speechJobId: TavernVoicePlaybackSpeechJobIdV1Schema,
  playbackEpoch: Revision,
  framesRendered: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  terminalStatus: TavernVoicePlaybackTerminalStatusV1Schema,
});
export const TavernVoicePlaybackObservationV1Schema = strictObject({
  speechJobId: TavernVoicePlaybackSpeechJobIdV1Schema,
  audioEndMs: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  truncatedText: Type.Optional(Type.String({ maxLength: 4000 })),
  terminalStatus: TavernVoicePlaybackTerminalStatusV1Schema,
});
export const TavernVoicePlaybackObserveV1Schema = strictObject({
  operation: Type.Literal("voice.playback.observe"),
  observation: TavernVoicePlaybackObservationV1Schema,
});
export const TavernVoicePlaybackStreamV1Schema = Type.Unsafe<Uint8Array>({
  type: "string",
  contentEncoding: "binary",
});
