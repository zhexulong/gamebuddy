import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { TSchema } from "typebox";
import { Compile } from "typebox/compile";
import type { StCardAdmissionTier } from "./st-card-admission-tiers.generated.js";
import type { StCardFieldClassification } from "./st-card-field-classifications.generated.js";
import { ModelProfileRevisionConflict } from "./settings/model-profile-store.js";
import type { ChatRetentionOperationId } from "./tavern/tavern-management-state.js";
import {
  DEFAULT_BARGE_IN_ENABLED,
  DEFAULT_BARGE_IN_SENSITIVITY,
  DEFAULT_BRAND_ICON_VARIANT,
  DEFAULT_GAME_SURFACE_TTS_ENABLED,
  DEFAULT_OUTPUT_VOLUME,
  DEFAULT_SPEECH_PITCH,
  DEFAULT_SPEECH_SPEED,
  DEFAULT_STRIP_ACTION_BEATS,
  DEFAULT_TRANSCRIPT_DELIVERY_MODE,
  DEFAULT_VAD_HANGOVER_MS,
  DEFAULT_VAD_MODE,
  DEFAULT_VAD_SENSITIVITY,
  PlayerPreferenceRevisionConflict,
  type PlayerPreference,
  type PlayerPreferenceUpdate,
  type PlayerPreferenceVoiceInputUpdate,
} from "./settings/player-preference-store.js";
import { VoiceProviderRevisionConflict, type VoiceProviderService } from "./settings/voice-provider-store.js";
import { hostDiagnosticErrorFields, recordHostDiagnostic } from "./bootstrap/wire/desktop-diagnostic-log.internal.js";
import {
  CHAT_EXPORT_JSONL_MAX_LENGTH,
  type ChatListQueryV1,
  type ChatOpeningCommandV1,
  type ChatCreateResultV1,
  type ChatRetentionCommandV1,
  type CompanionDetailV1,
  type CompanionWorldBookV1,
  type CompanionCardExportV1,
  type CompanionAvatarV1,
  type CompanionAvatarUploadCommandV1,
  type CompanionListV1,
  type CompanionProfileV1,
  type CompanionCharacterVoiceV1,
  type CompanionExamplesV1,
  type CompanionVoiceV1,
  type UpdateCompanionWorldBookCommandV1,
  type ComposedTavernProfile,
  type CreateCompanionCommandV1,
  type DeleteCompanionCommandV1,
  type CompanionDeletionV1,
  type CompanionActivationV1,
  type CreateChatCommandV1,
  type SelectChatCommandV1,
  type ChatSelectResultV1,
  type DiscardDraftCommandV1,
  type GreetingUpdateCommandV1,
  type GreetingV1,
  isComposedTavernProfile,
  MAX_COMPANION_AVATAR_UPLOAD_BODY_BYTES,
  MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES,
  MAX_ST_CARD_IMPORT_BODY_BYTES,
  MAX_WORLD_INFO_IMPORT_BODY_BYTES,
  type MemoryMutationCommandV1,
  type MemoryReadV1,
  type PersonaUpdateCommandV1,
  type PersonaV1,
  type PresetAssemblyReadV1,
  type PresetBindCommandV1,
  type PresetDeleteCommandV1,
  type PresetEntrySetEnabledCommandV1,
  type PresetExportQueryV1,
  type PresetExportV1,
  type PresetImportCommandV1,
  type ProfileBackupImportCommandV1,
  type RenameChatTitleCommandV1,
  type ReviewStCardImportCommandV1,
  type SaveDraftCommandV1,
  type ScenarioUpdateCommandV1,
  type ScenarioV1,
  type SetWorldInfoBindingCommandV1,
  type StageStCardImportCommandV1,
  type StCardImportHistoryV1,
  type StCardImportReadResultV1,
  type StCardImportReviewResultV1,
  type StCardImportStageResultV1,
  TAVERN_BROWSER_API_V1,
  TAVERN_BROWSER_API_VERSION,
  TAVERN_NAVIGATION_ITEM_IDS_V1,
  TavernBrowserContractV1,
  type TavernBrowserNavigationItemIdV1,
  TavernBrowserValidatorsV1,
  type TavernAppearancePreferenceCommandV1,
  type TavernAppearancePreferenceV1,
  type TavernEmbeddingPreferenceCommandV1,
  type TavernEmbeddingPreferenceV1,
  type TavernMemoryCollectionPreferenceCommandV1,
  type TavernMemoryCollectionPreferenceV1,
  type TavernMemoryCuratePreferenceCommandV1,
  type TavernMemoryCuratePreferenceV1,
  type TavernMemoryCurateResultV1,
  type TavernUiLanguagePreferenceCommandV1,
  type TavernUiLanguagePreferenceV1,
  type TavernConnectionCreateCommandV1,
  type TavernConnectionModelCommandV1,
  type TavernConnectionRevisionCommandV1,
  type TavernDeliveryPreferenceCommandV1,
  type TavernDeliveryPreferenceV1,
  type TavernSamplerPreferenceCommandV1,
  type TavernSamplerPreferenceV1,
  type ForkChatCommandV1,
  type TavernGamePromptAdditionCommandV1,
  type TavernGamePromptAdditionV1,
  type TavernLanguagePreferenceCommandV1,
  type TavernLanguagePreferenceV1,
  type TavernModelProfilesV1,
  type TavernModelProfileUpdateCommandV1,
  type TavernProblemV1,
  type TavernStateSnapshotV1,
  type UpdateCompanionVoiceCommandV1,
  type UpdateCompanionExamplesCommandV1,
  type CompanionHabitsV1,
  type UpdateCompanionHabitsCommandV1,
  type TavernVoicePreferenceConsentCommandV1,
  type TavernVoicePreferenceV1,
  type TavernVoiceDevicesV1,
  type TavernVoiceProviderStateV1,
  type TavernVoiceProviderTestCommandV1,
  type TavernVoiceProviderUpdateCommandV1,
  type TavernVoiceInputDeviceV1,
  type WorldInfoCreateCommandV1,
  type WorldInfoImportCommandV1,
  type WorldInfoItemCommandV1,
  type WorldInfoStateV1,
  type WorldInfoUpdateCommandV1,
  projectSnapshotDraftV1,
  sameOrderedValues,
} from "./tavern/browser-contract/index.js";
import type {
  TavernBrandIconPreferenceCommandV1,
  TavernBrandIconPreferenceV1,
} from "./tavern/browser-contract/brand-icon-preference.js";
import type { CompanionCardFormat } from "./tavern/companion-card-export.js";
import type { CompanionCardExportResult } from "./tavern/companion-card-export-service.js";
import type { CompanionAvatarService } from "./tavern/companion-avatar/index.js";
import type { CompanionDeletionService } from "./tavern/companion-deletion-service.js";
import type { ChatForkService } from "./tavern/chat-fork-service.js";
import { type ChatImportService, isChatImportRequestV1, isChatImportResultV1 } from "./tavern/chat-import.js";
import type { CompanionActivationService } from "./tavern/companion-activation-service.js";
import type { ProfileBackupExport } from "./profile-backup/profile-backup-export.js";
import type { ProfileBackupRestoreResult } from "./profile-backup/profile-backup-restore.js";
import type { PresetAssemblyRead } from "./tavern/preset-assembly-read.js";
import type { GameBrowserStateV1 } from "./game-browser-contract/index.js";
import { TavernConnectionRevisionConflict } from "./tavern/connection-store.js";
import { playerOfferedProviders } from "./tavern/provider-catalog.js";
import {
  ChatExportTooLargeError,
  type ChatManagementService,
} from "./tavern/chat-management/chat-management-service.js";
import type { MemoryManagementService } from "./tavern/memory-management/memory-management.js";
import { memoryMutationServed, projectMemoryStateV1 } from "./tavern/memory-management/memory-state-projection.js";
import type { TavernConnectionService } from "./tavern/connection-service.js";
import type { TavernManagementStateFacade } from "./tavern/tavern-management-state.js";
import type {
  WorldInfoStateV1 as ManagedWorldInfoStateV1,
  WorldInfoBindingManagementService,
} from "./tavern/world-info-binding/world-info-binding-management-service.js";
import {
  composedReferenceGameBrowserAuthProjection,
  isComposedReferenceGameBrowserDelegatedAuthCapability,
  verifyComposedReferenceGameBrowserAuth,
  type ComposedReferenceGameBrowserDelegatedAuthCapability,
} from "./composed-reference-game-browser.js";
// The bind address and `Host`-header authority, owned by the shared dialogue-web engine: this surface serves
// the same loopback-only listener contract, so it reads the one definition rather than spelling it again.
import {
  closeListenerAfterDrain,
  isBrowserSameOriginRead,
  isExactLoopbackHost,
  isSameOrigin,
  LOOPBACK_HOST,
} from "./reference-pipeline-dialogue-web.core.js";
import {
  createRenewalBootstrapToken,
  DEFAULT_PREVIOUS_SESSION_GRACE_MS,
  type RenewalBootstrapToken,
} from "./session-broker-auth.js";
import {
  createVoicePlaybackCapabilityRegistry,
  createVoicePlaybackRoutes,
  sendVoicePlaybackStream,
  type VoicePlaybackCapabilityRegistry,
  type VoicePlaybackRoutes,
} from "./voice-playback-bridge.js";

const BROWSER_TTL_MS = 2 * 60 * 60_000;
// Draft and message text may carry up to 16 KiB of UTF-8 content plus their
// JSON envelope and opaque handles. Bound the complete request while still
// admitting every contract-valid management command.
export const MAX_BODY_BYTES = 24 * 1024;
const MANAGEMENT_PROFILE_ID = "gamebuddy.tavern-management.chat-list-title";
const MANAGEMENT_RELEASE_TIER = "tavern_management";
const MANAGEMENT_ROUTE_IDS = [
  "bootstrap",
  "state.read",
  "draft.read",
  "draft.save",
  "draft.discard",
  "chat.list",
  "chat.rename",
  "memory.read",
  "memory.mutate",
  "world-info.read",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;
const MANAGEMENT_ROUTE_IDS_WITHOUT_MEMORY = [
  "bootstrap",
  "state.read",
  "draft.read",
  "draft.save",
  "draft.discard",
  "chat.list",
  "chat.rename",
  "world-info.read",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;
/** Optional language-preference extension: only profiles that declare these
 * routes mount the Tavern language read/update API; other profiles keep the
 * exact legacy surface. A profile advertising them without the Host store
 * fails closed at composition. */
const MANAGEMENT_LANGUAGE_ROUTES = ["settings.language.read", "settings.language.update"] as const;
/**
 * Optional delivery-preference extension: only a profile that declares these
 * routes mounts the read/write of the player's paced-reply choice. It is its
 * own group directly after the language group, so a profile that advertises it
 * without the one Host-owned preference record fails closed at composition.
 */
const MANAGEMENT_DELIVERY_ROUTES = ["settings.delivery.read", "settings.delivery.update"] as const;
/**
 * Optional Game-prompt-addition extension: only a profile that declares these routes mounts
 * the read/write of the player's own addition to the Game companion's instructions. It is its
 * own group directly after the delivery group, so a profile that advertises it without the one
 * Host-owned preference record fails closed at composition.
 *
 * Unlike every other group here it is a GAME-side setting: the addition has meaning only
 * against the Game surface's floor, and it reaches a game at its next start.
 */
const MANAGEMENT_GAME_PROMPT_ROUTES = ["settings.game-prompt.read", "settings.game-prompt.update"] as const;
/**
 * Optional appearance-preference extension: only a profile that declares these routes mounts the
 * read/write of the appearance this browser paints itself in. It is its own group directly after
 * the Game-prompt group, so a profile that advertises it without the one Host-owned preference
 * record fails closed at composition.
 */
const MANAGEMENT_APPEARANCE_ROUTES = ["settings.appearance.read", "settings.appearance.update"] as const;
const MANAGEMENT_BRAND_ICON_ROUTES = ["settings.brand-icon.read", "settings.brand-icon.update"] as const;
const MANAGEMENT_EMBEDDING_ROUTES = ["settings.embedding.read", "settings.embedding.update"] as const;
const MANAGEMENT_MEMORY_COLLECTION_ROUTES = [
  "settings.memory-collection.read",
  "settings.memory-collection.update",
] as const;
const MANAGEMENT_MEMORY_CURATE_ROUTES = [
  "memory.curate",
  "settings.memory-curate.read",
  "settings.memory-curate.update",
] as const;
/**
 * Optional interface-language extension: only a profile that declares these routes mounts the
 * read/write of the language this browser paints its own interface in. It is its own group directly
 * after the appearance group, so a profile that advertises it without the one Host-owned preference
 * record fails closed at composition.
 *
 * It is NOT the companion-language group (`settings.language.*`): that one stores what she speaks and
 * accepts any bounded BCP-47 tag, while this one stores the player's own display language and accepts
 * only a catalogue the product ships.
 */
const MANAGEMENT_UI_LANGUAGE_ROUTES = ["settings.ui-language.read", "settings.ui-language.update"] as const;
const MANAGEMENT_OPERATION_IDS_WITH_MEMORY = [
  "draft.save",
  "draft.discard",
  "chat.rename",
  "memory.mutate",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;
const MANAGEMENT_OPERATION_IDS_WITHOUT_MEMORY = [
  "draft.save",
  "draft.discard",
  "chat.rename",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;
/** Optional read-only output-device enumeration route/operation (paired with voice read/consent). */
const MANAGEMENT_VOICE_DEVICES = ["settings.voice.devices"] as const;
/** Optional BYOK TTS/STT provider route group: read, update, and connection probe. */
const MANAGEMENT_VOICE_PROVIDER_ROUTES = [
  "settings.voice.providers.read",
  "settings.voice.providers.update",
  "settings.voice.providers.test",
] as const;
/** WebView2 same-origin playback bridge routes: open, binary stream, and observed terminal report. */
const MANAGEMENT_VOICE_PLAYBACK_ROUTES = [
  "voice.playback.open",
  "voice.playback.stream",
  "voice.playback.observe",
] as const;
/**
 * Optional companion performance-directive extension: only a profile that
 * declares these routes mounts the mounted companion's voice read/edit/clear
 * API; other profiles keep the exact prior surface. A profile that advertises
 * them without the bound service fails closed at composition, so the browser is
 * never shown a voice editor the Host cannot serve.
 */
const MANAGEMENT_CHARACTER_VOICE_ROUTES = ["character.voice.read", "character.voice.update"] as const;
/**
 * Optional example-dialogue extension: the same shape as the directive's pair, one durable member
 * over - only a profile that declares both mounts her few-shot rows, and a profile that advertises
 * them without the bound service fails closed at composition (see the pairs below), so the browser
 * is never shown an editor the Host cannot save.
 */
const MANAGEMENT_CHARACTER_EXAMPLES_ROUTES = ["character.examples.read", "character.examples.update"] as const;
/** Her habits: the moments a card says she acts on by herself, and the player's own switches on them. */
const MANAGEMENT_CHARACTER_HABITS_ROUTES = ["character.habits.read", "character.habits.update"] as const;
// Legal navigation projections paired with the route sets above: a profile
// that declares `memory.read` must also declare the `memory` navigation item,
// and a profile without the Memory route must not. Both derive from the same
// production profile (`gamebuddy.tavern-management.chat-list-title`).
/** Optional connection-management extension: only profiles declaring these
 * routes mount the read/create/test/activate/model/remove API. A profile that
 * advertises a route without the exact service fails closed at composition. */
const MANAGEMENT_CONNECTION_ROUTES = [
  "settings.connection.read",
  "settings.connection.create",
  "settings.connection.test",
  "settings.connection.activate",
  "settings.connection.model",
  "settings.connection.remove",
] as const;
/** Optional model-profile extension: the Chat and Game model profiles a player
 * reads and rewrites (design/28 §2.3). Mounted only when the exact Host store is
 * injected; a profile that advertises a route without the store fails closed. */
const MANAGEMENT_MODEL_PROFILE_ROUTES = ["settings.profiles.read", "settings.profiles.update"] as const;
/**
 * Optional sampler-temperature extension: the one sampler value the player owns rather than a preset.
 *
 * Its own group rather than a member of any neighbour above, because the settings surface mounts it
 * only when the one Host-owned preference record is bound. Where this group is listed is not a fact
 * about the capability - see `isCanonicalGroupSelection`.
 */
const MANAGEMENT_SAMPLER_ROUTES = ["settings.sampler.read", "settings.sampler.update"] as const;
const MANAGEMENT_NAVIGATION_ITEM_IDS_WITHOUT_MEMORY = ["chat", "characters"] as const;
// The contract's own union is the authority for which items exist; this is the full set it mounts.
const MANAGEMENT_NAVIGATION_ITEM_IDS_WITH_MEMORY = TAVERN_NAVIGATION_ITEM_IDS_V1;
/** Legacy navigation variants before the Characters surface (no characters item). */
const MANAGEMENT_NAVIGATION_ITEM_IDS_LEGACY_WITHOUT_MEMORY = ["chat"] as const;
const MANAGEMENT_NAVIGATION_ITEM_IDS_LEGACY_WITH_MEMORY = ["chat", "memory"] as const;
/** Optional Character / Persona / Scenario / Greeting / retention extension. */
const MANAGEMENT_P9_ROUTES = [
  "companion.list",
  "companion.worldbook.read",
  "companion.worldbook.update",
  "companion.create",
  "persona.read",
  "persona.update",
  "scenario.read",
  "scenario.update",
  "greeting.read",
  "greeting.update",
  "chat.archive",
  "chat.restore",
  "chat.trash",
] as const;
/** Optional reviewed ST-card import extension (design/28 Import/export row). */
const MANAGEMENT_IMPORT_ROUTES = [
  "character.import.stage",
  "character.import.read",
  "character.import.review",
  "character.import.confirm",
  "character.import.history",
] as const;
/** Optional new-chat opening-variant extension: only a profile that declares this
 * route mounts `PUT /api/tavern/v1/chat/opening`; every other profile keeps the
 * exact legacy surface. Like the other options it is declared after the core and
 * in the frozen group order, so a profile that advertises it without the bound
 * Chat service fails closed at composition. */
const MANAGEMENT_CHAT_OPENING_ROUTES = ["chat.opening"] as const;
/** Optional New Chat extension: only a profile that declares this route mounts
 * `POST /api/tavern/v1/chats`; every other profile keeps the exact prior surface. Like the
 * opening choice it is declared after the core and in the frozen group order, so a profile that
 * advertises it without the bound Chat creator fails closed at composition. */
const MANAGEMENT_CHAT_CREATE_ROUTES = ["chat.create"] as const;
/** Optional Chat selection extension (ADR 0009 / ADR-0010): only a profile that declares this route
 * mounts `PUT /api/tavern/v1/chat/select`; the runtime switches the mounted conversation in
 * process, aborting a still-generating turn through the same cancel path an explicit Stop uses
 * (ADR-0010). A profile that advertises it without the bound selection provisioner fails closed
 * at composition. */
const MANAGEMENT_CHAT_SELECT_ROUTES = ["chat.select"] as const;
/**
 * Optional branch-from-a-message extension: one route, `POST /api/tavern/v1/chats/fork`, which mints a
 * SECOND Chat from the prefix of the one being read and leaves the source untouched.
 *
 * A route and not an operation, like the other message mutations: the browser gates the control on the
 * message's own projection, so the Host projects no `state.operations` row for it. A profile that
 * advertises it without the bound fork seam fails closed at composition.
 */
const MANAGEMENT_CHAT_FORK_ROUTES = ["chat.fork"] as const;
/**
 * Optional World Info authoring extension: only a profile that declares these routes mounts the
 * managed library's own surface on `/api/tavern/v1/world-info/item` (read one item's content, and
 * create, rewrite or remove an item). Like every other option it follows the core in the frozen
 * group order, so a profile that advertises it without the bound World Info service fails closed
 * at composition rather than showing an editor the Host cannot serve.
 */
const MANAGEMENT_WORLD_INFO_AUTHORING_ROUTES = [
  "world-info.detail",
  "world-info.create",
  "world-info.update",
  "world-info.delete",
] as const;
/**
 * Optional companion-profile extension: only a profile that declares this route mounts the
 * read-only character inspector on `/api/tavern/v1/companions/:companionHandle/profile` - one
 * roster companion's own authored facts (her name, persona, scenario, openings and her own world
 * book), addressed by the same opaque handle `companion.list` handed out. It appends after the
 * World Info authoring group in the frozen canonical order, and like every other option a profile
 * that advertises it without the bound service fails closed at composition rather than showing an
 * inspector the Host cannot serve.
 */
const MANAGEMENT_COMPANION_PROFILE_ROUTES = ["companion.profile.read"] as const;
/**
 * Optional character-card export extension: only a profile that declares this
 * route mounts the read that turns a roster companion's own records into a
 * standard Tavern V3 card. It appends after the inspector in the same frozen
 * canonical order, and like every other option a profile that advertises it
 * without the bound service fails closed at composition rather than offering a
 * control the Host cannot serve.
 */
const MANAGEMENT_COMPANION_CARD_EXPORT_ROUTES = ["companion.card.export"] as const;
/**
 * Optional avatar extension: only a profile that declares this route mounts
 * `PUT /api/tavern/v1/companions/:companionHandle/avatar`, the player's own picture
 * for ANY companion the roster listed. It appends after the card export in the same
 * frozen canonical order, and like every other option a profile that advertises it
 * without the bound service fails closed at composition rather than showing a control
 * the Host cannot serve.
 */
const MANAGEMENT_COMPANION_AVATAR_ROUTES = ["companion.avatar.update"] as const;
/**
 * Optional companion-removal extension: only a profile that declares this route mounts
 * `DELETE /api/tavern/v1/companions/:companionHandle`, the one irreversible companion
 * operation. It appends after the avatar group in the same frozen canonical order, and
 * like every other option a profile that advertises it without the bound service fails
 * closed at composition rather than showing a control the Host cannot serve.
 */
const MANAGEMENT_COMPANION_DELETE_ROUTES = ["companion.delete"] as const;
/**
 * Choosing which companion this installation plays. It follows the avatar group in the frozen
 * canonical order, and like every other optional group a profile that advertises it without
 * the bound service fails closed at composition.
 */
const MANAGEMENT_COMPANION_ACTIVATE_ROUTES = ["companion.activate"] as const;
/**
 * Optional lorebook-import extension: only a profile that declares this route mounts
 * `POST /api/tavern/v1/world-info/import`, the one route that serves the managed library's existing
 * SillyTavern/Chub lorebook importer to the player. It appends after the avatar group in the same
 * frozen canonical order, and like every other option a profile that advertises it without the
 * bound World Info service fails closed at composition.
 */
const MANAGEMENT_WORLD_INFO_IMPORT_ROUTES = ["world-info.import"] as const;
/**
 * Optional lorebook-export extension: only a profile that declares this route mounts
 * `GET /api/tavern/v1/world-info/export`, the read that writes one managed library item as the
 * external lorebook file the import above reads back. It appends directly after the import in the
 * same frozen canonical order, and like every other option a profile that advertises it without
 * the bound export member fails closed at composition.
 */
const MANAGEMENT_WORLD_INFO_EXPORT_ROUTES = ["world-info.export"] as const;
/**
 * Optional Chat-export extension: only a profile that declares this route mounts
 * `GET /api/tavern/v1/chat/export`, one Chat's transcript as the interchange's own SillyTavern
 * chat file. It appends last in the same frozen canonical order, and like every other option a
 * profile that advertises it without the bound export member fails closed at composition.
 */
const MANAGEMENT_CHAT_EXPORT_ROUTES = ["chat.export"] as const;
/**
 * Optional whole-profile backup extension: only a profile that declares this route mounts
 * `GET /api/tavern/v1/profile/backup/export`, the one route that hands the player their own data.
 * It appends last in the same frozen canonical order, and like every other option a profile that
 * advertises it without the bound export member fails closed at composition.
 */
const MANAGEMENT_PROFILE_BACKUP_ROUTES = ["profile.backup.export", "profile.backup.import"] as const;
/**
 * Optional preset readout: only a profile that declares this route mounts `GET /api/tavern/v1/presets`,
 * the assembly's own reading of every preset the durable store holds. It appends last in the same
 * frozen canonical order, and like every other option a profile that advertises it without the bound
 * read fails closed at composition - otherwise the panel would read a route nothing serves.
 */
const MANAGEMENT_PRESET_ROUTES = ["presets.read"] as const;
const MANAGEMENT_PRESET_MANAGEMENT_ROUTES = [
  "presets.import",
  "presets.export",
  "presets.delete",
  "presets.bind",
  "presets.entry.set-enabled",
] as const;
const bootstrapRequestValidator = Compile(
  (TavernBrowserContractV1.routes.find((route) => route.routeId === "bootstrap")! as { request: TSchema }).request,
);
const listQueryValidator = Compile(TavernBrowserContractV1.schemas.ChatListQueryV1Schema);
const draftSaveValidator = Compile(TavernBrowserContractV1.schemas.SaveDraftCommandV1Schema);
const draftDiscardValidator = Compile(TavernBrowserContractV1.schemas.DiscardDraftCommandV1Schema);
const renameRequestValidator = Compile(TavernBrowserContractV1.schemas.RenameChatTitleCommandV1Schema);
const chatOpeningValidator = Compile(TavernBrowserContractV1.schemas.ChatOpeningCommandV1Schema);
const createChatValidator = Compile(TavernBrowserContractV1.schemas.CreateChatCommandV1Schema);
const selectChatValidator = Compile(TavernBrowserContractV1.schemas.SelectChatCommandV1Schema);
const worldInfoBindValidator = Compile(TavernBrowserContractV1.schemas.SetWorldInfoBindingCommandV1Schema);
const worldInfoItemValidator = Compile(TavernBrowserContractV1.schemas.WorldInfoItemCommandV1Schema);
const worldInfoCreateValidator = Compile(TavernBrowserContractV1.schemas.WorldInfoCreateCommandV1Schema);
const worldInfoUpdateValidator = Compile(TavernBrowserContractV1.schemas.WorldInfoUpdateCommandV1Schema);
const worldInfoImportValidator = Compile(TavernBrowserContractV1.schemas.WorldInfoImportCommandV1Schema);
const profileBackupImportValidator = Compile(TavernBrowserContractV1.schemas.ProfileBackupImportCommandV1Schema);
const presetImportValidator = Compile(TavernBrowserContractV1.schemas.PresetImportCommandV1Schema);
const presetDeleteValidator = Compile(TavernBrowserContractV1.schemas.PresetDeleteCommandV1Schema);
const presetBindValidator = Compile(TavernBrowserContractV1.schemas.PresetBindCommandV1Schema);
const presetEntrySetEnabledValidator = Compile(TavernBrowserContractV1.schemas.PresetEntrySetEnabledCommandV1Schema);
const presetExportQueryValidator = Compile(TavernBrowserContractV1.schemas.PresetExportQueryV1Schema);
const chatExportQueryValidator = Compile(TavernBrowserContractV1.schemas.ChatExportQueryV1Schema);
const memoryMutationValidator = Compile(TavernBrowserContractV1.schemas.MemoryMutationCommandV1Schema);
const connectionCreateValidator = Compile(TavernBrowserContractV1.schemas.TavernConnectionCreateCommandV1Schema);
const connectionRevisionValidator = Compile(TavernBrowserContractV1.schemas.TavernConnectionRevisionCommandV1Schema);
const connectionModelValidator = Compile(TavernBrowserContractV1.schemas.TavernConnectionModelCommandV1Schema);
const voicePreferenceConsentValidator = Compile(
  TavernBrowserContractV1.schemas.TavernVoicePreferenceConsentCommandV1Schema,
);
const voiceProviderUpdateValidator = Compile(TavernBrowserContractV1.schemas.TavernVoiceProviderUpdateCommandV1Schema);
const voiceProviderTestValidator = Compile(TavernBrowserContractV1.schemas.TavernVoiceProviderTestCommandV1Schema);
const languagePreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernLanguagePreferenceCommandV1Schema,
);
const deliveryPreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernDeliveryPreferenceCommandV1Schema,
);
const samplerPreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernSamplerPreferenceCommandV1Schema,
);
const forkChatValidator = Compile(TavernBrowserContractV1.schemas.ForkChatCommandV1Schema);
const gamePromptAdditionUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernGamePromptAdditionCommandV1Schema,
);
const appearancePreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernAppearancePreferenceCommandV1Schema,
);
const brandIconPreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernBrandIconPreferenceCommandV1Schema,
);
const embeddingPreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernEmbeddingPreferenceCommandV1Schema,
);
const memoryCollectionPreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernMemoryCollectionPreferenceCommandV1Schema,
);
const memoryCurateCommandValidator = Compile(TavernBrowserContractV1.schemas.TavernMemoryCurateCommandV1Schema);
const memoryCuratePreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernMemoryCuratePreferenceCommandV1Schema,
);
const uiLanguagePreferenceUpdateValidator = Compile(
  TavernBrowserContractV1.schemas.TavernUiLanguagePreferenceCommandV1Schema,
);
const createCompanionValidator = Compile(TavernBrowserContractV1.schemas.CreateCompanionCommandV1Schema);
const updateCompanionHabitsValidator = Compile(TavernBrowserContractV1.schemas.UpdateCompanionHabitsCommandV1Schema);
const updateCompanionExamplesValidator = Compile(
  TavernBrowserContractV1.schemas.UpdateCompanionExamplesCommandV1Schema,
);
const personaUpdateValidator = Compile(TavernBrowserContractV1.schemas.PersonaUpdateCommandV1Schema);
const scenarioUpdateValidator = Compile(TavernBrowserContractV1.schemas.ScenarioUpdateCommandV1Schema);
const greetingUpdateValidator = Compile(TavernBrowserContractV1.schemas.GreetingUpdateCommandV1Schema);
const chatRetentionValidator = Compile(TavernBrowserContractV1.schemas.ChatRetentionCommandV1Schema);
const stageStCardImportValidator = Compile(TavernBrowserContractV1.schemas.StageStCardImportCommandV1Schema);
const reviewStCardImportValidator = Compile(TavernBrowserContractV1.schemas.ReviewStCardImportCommandV1Schema);
const confirmStCardImportValidator = Compile(TavernBrowserContractV1.schemas.ConfirmStCardImportCommandV1Schema);
const modelProfileUpdateValidator = Compile(TavernBrowserContractV1.schemas.TavernModelProfileUpdateCommandV1Schema);
const updateCompanionVoiceValidator = Compile(TavernBrowserContractV1.schemas.UpdateCompanionVoiceCommandV1Schema);
const updateCompanionWorldBookValidator = Compile(
  TavernBrowserContractV1.schemas.UpdateCompanionWorldBookCommandV1Schema,
);
const companionAvatarUploadValidator = Compile(TavernBrowserContractV1.schemas.CompanionAvatarUploadCommandV1Schema);
const companionDeleteValidator = Compile(TavernBrowserContractV1.schemas.DeleteCompanionCommandV1Schema);
const companionActivateValidator = Compile(TavernBrowserContractV1.schemas.ActivateCompanionCommandV1Schema);

/**
 * The one item-addressing command a library GET carries, read from the query string a GET has
 * instead of a body.
 *
 * Only the contract's own four members are accepted, each at most once: an unknown or repeated
 * parameter is a request this surface does not serve, rather than one to be quietly ignored.
 * Query parameters arrive as strings while the contract keeps `apiVersion` and the selection
 * generation as integers, so exactly those two are parsed - and the compiled contract schema, not
 * a second shape test here, decides whether what remains is the command.
 */
function worldInfoItemQuery(url: URL): WorldInfoItemCommandV1 | null {
  const queryValue: Record<string, string | number> = {};
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (
      seen.has(key) ||
      (key !== "apiVersion" && key !== "selectionGeneration" && key !== "expectedRevision" && key !== "itemHandle")
    )
      return null;
    seen.add(key);
    queryValue[key] = key === "apiVersion" || key === "selectionGeneration" ? Number(value) : value;
  }
  return worldInfoItemValidator.Check(queryValue) ? (queryValue as WorldInfoItemCommandV1) : null;
}

/**
 * The one Host-owned Chat/Game model profile store this dispatcher accepts. It
 * is structurally the durable `ModelProfileStore`; the dispatcher never reads
 * the file itself and never decides what a valid model id is.
 */
export type TavernModelProfileStorePort = Readonly<{
  read(surface: "chat" | "game"): Promise<TavernModelProfileProjection>;
  update(
    surface: "chat" | "game",
    expectedRevision: number,
    update: Readonly<{ thinkingLevel: string }>,
  ): Promise<TavernModelProfileProjection>;
}>;
export type TavernModelProfileProjection = Readonly<{
  surface: "chat" | "game";
  revision: number;
  thinkingLevel: string;
}>;

export type TavernPresetManagementService = Readonly<{
  importPreset(command: PresetImportCommandV1): Promise<PresetAssemblyReadV1>;
  exportPreset(command: PresetExportQueryV1): Promise<PresetExportV1>;
  deletePreset(command: PresetDeleteCommandV1): Promise<PresetAssemblyReadV1>;
  bindPreset(command: PresetBindCommandV1): Promise<PresetAssemblyReadV1>;
  setEntryEnabled(command: PresetEntrySetEnabledCommandV1): Promise<PresetAssemblyReadV1>;
}>;

export type TavernManagementDialogueWebOptions = Readonly<{
  managementStateFacade?: TavernManagementStateFacade;
  managementService?: ChatManagementService;
  memoryService?: MemoryManagementService;
  curateMemories?: () => Promise<TavernMemoryCurateResultV1>;
  worldInfoService?: WorldInfoBindingManagementService;
  /**
   * The one Host-owned player preference record: the companion language and the
   * cloud TTS consent/output live in a single revision. Both settings surfaces
   * read and write this same record, so a write from either surface advances the
   * same revision and each must send the revision it read.
   */
  playerPreferenceStore?: Readonly<{
    read(): Promise<PlayerPreference>;
    update(
      expectedRevision: number,
      update: PlayerPreferenceUpdate | PlayerPreferenceVoiceInputUpdate,
    ): Promise<PlayerPreference>;
  }>;
  /**
   * Optional read-only output endpoint enumeration forwarded to the Voice
   * Gateway. Absent (or an empty list) means no enumerable endpoint is
   * available; the browser still offers the Windows default selection.
   */
  listVoiceOutputDevices?: () => Promise<readonly Readonly<{ id: string; name: string }>[]>;
  /**
   * Optional read-only capture input endpoint enumeration forwarded to the Voice
   * Gateway. Absent omits `inputDevices` from the devices answer.
   */
  listVoiceInputDevices?: () => Promise<readonly TavernVoiceInputDeviceV1[]>;
  /** Host-owned WebView2 playback bridge capability registry; absent creates one for this handler. */
  voicePlaybackRegistry?: VoicePlaybackCapabilityRegistry;
  /**
   * Host-owned connection/model management (design/28 §5.3). Present only when
   * the mounted profile declares the connection routes; the routes themselves
   * stay unavailable otherwise.
   */
  connectionService?: TavernConnectionService;
  /**
   * Host-owned BYOK voice provider configuration and write-only secret store.
   * Present only when the mounted profile declares the voice-provider routes;
   * those routes fail closed at composition without it.
   */
  voiceProviderService?: VoiceProviderService;
  /**
   * Host-owned Chat/Game model profiles (design/28 §2.3). Both fields are the
   * player's own input: the store bounds them (non-empty, length, shape) and
   * never checks them against the recommended catalog, which is guidance only.
   */
  modelProfileStore?: TavernModelProfileStorePort;
  /**
   * Host-owned companion library / persona / scenario / greeting management
   * (design/28 §2 Character + Persona rows). Each service is bound exactly
   * like the others: the profile must declare the route, the production
   * composition must inject the exact service, and a missing service with an
   * advertised route fails closed before any dispatch.
   */
  libraryService?: Readonly<{
    /**
     * Projects the exact companion library: opaque handles, display names and
     * the current marker. The Host composition mints handles through the
     * mounted lease projection so the browser can never decode a durable
     * companion identifier.
     */
    listCompanions(): Promise<readonly Readonly<{ handle: string; name: string; isCurrent: boolean }>[]>;
  }>;
  /**
   * The one branch entry over the mounted conversation: the transcript up to a message the player is
   * reading, copied into a SECOND Chat. It is lease-bound like `managementService` - the handle it receives
   * is this mount's projection of a durable row, and the branch is cut at that row - and it never selects
   * what it created, because a failed switch must leave a branch the player can still see and open.
   */
  chatForkService?: ChatForkService;
  /**
   * The Chat-import seam: persists one SillyTavern JSONL file as a new Chat under the
   * paired `chat.export` route capability. Absent leaves the import route unavailable.
   */
  chatImportService?: ChatImportService;
  /**
   * The mounted companion's own performance directive (the reviewed card's
   * `system_prompt`). `read` projects the durable identity profile; `update`
   * re-authors the text as the player's or clears it, CASed on the exact profile
   * revision the browser read. Only the mounted companion's handle resolves; any
   * other handle is reported 404 rather than projected as a different identity.
   */
  companionVoiceService?: Readonly<{
    read(
      handle: string,
    ): Promise<Readonly<{ profileRevision: number; characterVoice: CompanionCharacterVoiceV1 | null }> | null>;
    update(
      handle: string,
      command: Readonly<{ expectedProfileRevision: number; text?: string; clear?: true }>,
    ): Promise<Readonly<{ profileRevision: number; characterVoice: CompanionCharacterVoiceV1 | null }> | null>;
  }>;
  /**
   * The mounted companion's example dialogues (the reviewed card's `mes_example`): the few-shot
   * rows that decide her register. `read` projects the durable identity profile's set, rendered
   * through the run's macros; `update` replaces the whole set, CASed on the exact profile revision
   * the browser read. Only the mounted companion's handle resolves - the same addressing as the
   * directive, because they are members of the same mounted record - and any other handle is
   * reported 404 rather than written as a different identity.
   */
  /**
   * The habits her card gave her, and the player's switches on them: the same mounted record as her directive and her
   * examples, so the same handle resolves and the same revision is CASed. Only the mounted companion's handle resolves;
   * any other handle is reported 404 rather than projected as a different identity.
   */
  companionHabitsService?: Readonly<{
    read(handle: string): Promise<Readonly<{
      profileRevision: number;
      items: readonly Readonly<{ id: string; text: string; disabled: boolean }>[];
      staleDisabledIds: readonly string[];
    }> | null>;
    update(
      handle: string,
      command: UpdateCompanionHabitsCommandV1,
    ): Promise<Readonly<{
      profileRevision: number;
      items: readonly Readonly<{ id: string; text: string; disabled: boolean }>[];
      staleDisabledIds: readonly string[];
    }> | null>;
  }>;
  companionExamplesService?: Readonly<{
    read(handle: string): Promise<Readonly<{
      profileRevision: number;
      examples: readonly Readonly<{ user: string; companion: string }>[];
    }> | null>;
    update(
      handle: string,
      command: UpdateCompanionExamplesCommandV1,
    ): Promise<Readonly<{
      profileRevision: number;
      examples: readonly Readonly<{ user: string; companion: string }>[];
    }> | null>;
  }>;
  /**
   * The companion's own world book: the reviewed card's `character_book`, as the
   * import persisted it under the companion's runtime root. A different thing from
   * the World Info items one conversation can attach (`worldInfoService`), and
   * editable in place: `update` replaces the whole entry list, CASed on the revision
   * `read` projected. Only the mounted companion's handle resolves; any other handle
   * is reported 404 rather than projected as a different identity.
   */
  companionWorldBookService?: Readonly<{
    read(handle: string): Promise<CompanionWorldBookV1 | null>;
    /**
     * Replaces the whole entry list, CASed on the revision `read` projected. Only the
     * mounted companion's handle resolves; any other handle is answered as null (404).
     */
    update(handle: string, command: UpdateCompanionWorldBookCommandV1): Promise<CompanionWorldBookV1 | null>;
  }>;
  /**
   * The read-only character inspector: the authored facts of ANY companion in the
   * roster, addressed by the same opaque handle `companion.list` projected. A
   * handle the current mount never handed out is answered as null (404) rather
   * than resolved to another companion, so the browser can never name a durable
   * companion identity. Read-only by construction: there is no update member.
   */
  companionProfileService?: Readonly<{
    read(handle: string): Promise<CompanionProfileV1 | null>;
  }>;
  /**
   * The character-card export: one roster companion's own records projected into a
   * standard Tavern V3 card, addressed by the same opaque handle `companion.list`
   * projected (it resolves any listed companion, like the inspector). Read-only by
   * construction: there is no write member, so taking a companion out cannot change
   * her.
   */
  companionCardExportService?: Readonly<{
    read(handle: string, format: CompanionCardFormat): Promise<CompanionCardExportResult | null>;
  }>;
  /**
   * The whole-profile backup (`profile.backup.export`): every declared durable authority as one
   * archive. Read-only by construction - there is no write member, and the export opens nothing in
   * the installation for writing - so taking the player's data out cannot change it.
   */
  profileBackupService?: Readonly<{
    export(): Promise<ProfileBackupExport>;
    /** Accepts one archive for restoration at the next Host start; validated and staged, nothing mounted is replaced. */
    import(document: string): Promise<ProfileBackupRestoreResult>;
  }>;
  /**
   * The preset readout (`presets.read`): what the assembly does with each preset the store holds.
   *
   * The read resolves the durable store, reads every stored document and projects it through
   * `presetAssemblySurface` (`preset-assembly-read.ts`), so this dispatcher never re-derives a fact the
   * producer owns. Present only when the mounted profile declares the route; the route stays unavailable
   * otherwise.
   */
  presetAssemblyRead?: PresetAssemblyRead;
  presetManagementService?: TavernPresetManagementService;
  /**
   * The companion's own picture, written by the player who is looking at her
   * (`companion.avatar.update`). It is the SAME service the runtime asset face reads:
   * one reverse map from the roster's per-mount handle, so the picture an upload
   * stores for a handle is exactly the picture that handle's URL later serves - and
   * the digest this route answers with is the `ETag` the face publishes for it.
   *
   * Unlike the inspector's read this is a write, and unlike the world book's edit it
   * is not restricted to the mounted companion: the roster and the inspector show
   * every companion, and a JSON-imported or hand-made one stops being a monogram by
   * the player's own choice. Present only when the mounted profile declares the
   * route; the route stays unavailable otherwise.
   */
  companionAvatarService?: CompanionAvatarService;
  /**
   * Removing a roster companion for good. Her record, her artifact root and her authored
   * files are the deletion unit; her conversations and Memory stay where they are, so a
   * Chat she owned is no longer listed but is not destroyed. Present only when the mounted
   * profile declares the route; the route stays unavailable otherwise.
   */
  companionDeletionService?: CompanionDeletionService;
  /**
   * Choosing which companion this installation plays. Present only when the mounted profile
   * declares the route; the route stays unavailable otherwise, exactly like the deletion.
   */
  companionActivationService?: CompanionActivationService;
  /**
   * The Game surface's own state projection, when this mount serves one.
   *
   * The activation route must refuse while a game session is running, and the Mod authorizes
   * exactly one companion per durable owner record with the cabin bound to her. The reader is
   * supplied by the composition that owns the Game projection, and the dispatcher calls it with
   * the authenticated session of the request being served - a reader captured earlier would read
   * with a session that did not exist yet.
   */
  readGameState?: (
    context: Readonly<{ csrfToken: string; browserSessionExpiresAtMs: number }>,
  ) => Promise<GameBrowserStateV1>;
  /**
   * Host-owned new-companion provisioner. The browser sends a display name
   * only; the Host mints every durable identity and returns the safe name.
   */
  newCompanionProvisioner?: Readonly<{
    create(name: string): Promise<Readonly<{ name: string }>>;
  }>;
  /**
   * Host-owned New Chat creator (design/26 §4.4). The browser names nothing durable: the Host
   * mints the thread identity, resolves the mounted companion's own greeting as the opening, and
   * returns the created Chat's metadata-only entry plus the durable opening text. Present only
   * when the mounted profile declares `chat.create`; the route stays unavailable otherwise.
   */
  newChatProvisioner?: Readonly<{
    create(command: CreateChatCommandV1): Promise<ChatCreateResultV1>;
  }>;
  /**
   * Host-owned Chat selection (ADR 0009 / ADR-0010). The browser names the exact Chat it read from
   * `chat.list` and the generation it read; switching is turn-level, so the provisioner answers
   * `switched` after the runtime hot-swapped the mounted conversation - aborting a still-generating
   * turn through the same cancel path an explicit Stop uses. `turn_in_flight` survives only as the
   * bounded residual answer for a durable turn with no started attempt yet. Present only when the
   * mounted profile declares `chat.select`; the route stays unavailable otherwise.
   */
  chatSelectProvisioner?: Readonly<{
    select(command: SelectChatCommandV1): Promise<ChatSelectResultV1>;
  }>;
  personaService?: Readonly<{
    read(): Promise<Readonly<{ revision: number; name: string; description?: string }> | null>;
    update(
      request: Readonly<{ expectedRevision: number; name: string; description?: string }>,
    ): Promise<Readonly<{ revision: number; name: string; description?: string }>>;
  }>;
  scenarioService?: Readonly<{
    read(): Promise<Readonly<{ revision: number; name: string; description: string; preview: string }> | null>;
    update(
      request: Readonly<{ expectedRevision: number; name: string; description: string }>,
    ): Promise<Readonly<{ revision: number; name: string; description: string; preview: string }>>;
  }>;
  greetingService?: Readonly<{
    read(): Promise<Readonly<{
      revision: number;
      label?: string;
      variants: readonly Readonly<{ label?: string; text: string }>[];
    }> | null>;
    update(
      request: Readonly<{
        expectedRevision: number;
        label?: string;
        variants: readonly Readonly<{ label?: string; text: string }>[];
      }>,
    ): Promise<
      Readonly<{ revision: number; label?: string; variants: readonly Readonly<{ label?: string; text: string }>[] }>
    >;
  }>;
  /**
   * Reviewed ST-card import pipeline (design/28 Import/export row). The card
   * body is the only input the browser sends; everything read back is a
   * derived projection. Present only when the composition injects it and the
   * profile declares the import routes.
   */
  stCardImportService?: Readonly<{
    import(
      importId: string,
      input: string | Uint8Array,
    ): Promise<
      Readonly<{
        candidate: Readonly<{
          artifact: Readonly<{
            name: string;
            revision: number;
            fields: readonly Readonly<{
              field: string;
              text: string;
              eligibility: StCardAdmissionTier;
            }>[];
          }>;
        }>;
        report: Readonly<{
          artifact: Readonly<{
            dispositions: readonly Readonly<{
              field: string;
              classification: StCardFieldClassification;
              reason: string;
            }>[];
            losses?: readonly Readonly<{
              field: string;
              reason: string;
              count: number;
              omitted?: readonly Readonly<{
                title: string;
                macros: readonly Readonly<{ token: string; standard: boolean }>[];
              }>[];
              macros?: readonly Readonly<{ token: string; standard: boolean }>[];
            }>[];
          }>;
        }>;
      }>
    >;
    read(importId: string): Promise<
      Readonly<{
        candidate: Readonly<{
          artifact: Readonly<{
            name: string;
            revision: number;
            fields: readonly Readonly<{
              field: string;
              text: string;
              eligibility: StCardAdmissionTier;
            }>[];
          }>;
        }>;
        report: Readonly<{
          artifact: Readonly<{
            dispositions: readonly Readonly<{
              field: string;
              classification: StCardFieldClassification;
              reason: string;
            }>[];
            losses?: readonly Readonly<{
              field: string;
              reason: string;
              count: number;
              omitted?: readonly Readonly<{
                title: string;
                macros: readonly Readonly<{ token: string; standard: boolean }>[];
              }>[];
              macros?: readonly Readonly<{ token: string; standard: boolean }>[];
            }>[];
          }>;
        }>;
      }>
    >;
    recordReview(
      importId: string,
      input: Readonly<{ reviewedFields: readonly string[]; approvedAtMs: number }>,
    ): Promise<Readonly<{ artifact: Readonly<{ reviewedFields: readonly string[]; approvedAtMs: number }> }>>;
    readReview(importId: string): Promise<Readonly<{
      artifact: Readonly<{ reviewedFields: readonly string[]; approvedAtMs: number }>;
    }> | null>;
  }>;
  /**
   * Provisions the reviewed candidate as a new companion. Only the composition
   * owns the runtime root/threads and the exact artifacts, so the confirm
   * route delegates here; the browser receives the safe confirmed name.
   */
  confirmStCardImport?: (importId: string) => Promise<Readonly<{ name: string }>>;
  /**
   * Durable evidence history for confirmed imports. Read-only from the browser's
   * side: it is the projection of what each confirmed import kept or dropped,
   * never an input to what an import does.
   */
  stCardImportHistoryService?: Readonly<{
    list(): Promise<
      readonly Readonly<{
        importId: string;
        occurredAtMs: number;
        cardName: string;
        counts: Readonly<{
          accepted_typed: number;
          preserved_opaque: number;
          dropped_unsupported: number;
          rejected_invalid: number;
        }>;
      }>[]
    >;
  }>;
  profile?: ComposedTavernProfile;
  bootstrapToken?: string;
  /** Deterministic clock seam for the rotation grace window and bounded renewal TTLs. */
  now?: () => number;
  /**
   * Present only on the composed reference-game shell's delegated mount. The
   * composed broker owns bootstrap/session/CSRF on the one loopback listener
   * this dispatcher shares, so the dispatcher runs with no bootstrap, session
   * or cookie of its own: every admission and its CSRF fact are brokered
   * through the opaque branded capability. The route table is the same one the
   * standalone management mount serves, so the composed shell cannot drift
   * into a hand-copied subset of the management domains.
   */
  delegatedAdmission?: Readonly<{ capability: ComposedReferenceGameBrowserDelegatedAuthCapability }>;
  readonly [key: string]: unknown;
}>;
export type TavernManagementDialogueWebServer = Readonly<{
  origin: string;
  closeAllConnections(): void;
  close(): Promise<void>;
}>;
export type TavernManagementDialogueWebRequestHandler = Readonly<{
  handle(request: IncomingMessage, response: ServerResponse, origin: string): void;
  /**
   * Mints a short-TTL, single-use renewal bootstrap token for the internal Host control seam. It is
   * never published over HTTP; the launcher redeems it through the ordinary bootstrap route.
   */
  issueRenewalBootstrapToken(options?: Readonly<{ ttlMs?: number }>): string;
  /** Rejects future API work and drains facade reads already admitted. */
  close(): Promise<void>;
}>;
type BrowserSession = Readonly<{
  bearer: string;
  csrf: string;
  expiresAtMs: number;
}>;
/**
 * The exact session facts a projected management snapshot reports. The
 * standalone mount reads them from its own browser session; the delegated mount
 * reads them from the composed broker's verified admission context, and neither
 * can forge the other's.
 */
type AdmissionSession = Readonly<{ csrf: string; expiresAtMs: number }>;
type ProblemCode = TavernProblemV1["code"] | "payload_too_large" | "settings_revision_conflict";

/** The one member a compiled command schema and a frozen contract schema both answer. */
type ManagementSchemaCheck = Readonly<{ Check(value: unknown): boolean }>;

/**
 * One write route, told as the facts that differ between them: the wire it answers, the profile
 * ids it must be declared and operated as, what has to be composed for it to be served at all,
 * the ceiling and the schema its command must satisfy, the call it makes with the accepted
 * command, and the contract its answer must satisfy.
 *
 * Everything these routes share is the dispatcher's, in the order every one of them had it as its
 * own arm: a same-origin request with no query, the browser session, the CSRF token bound to it,
 * the profile gate, the command read and its schema, the answer check, and the 200.
 *
 * `operationId` is `null` for the routes whose profile gate names no operation, and `contract` is
 * `null` for the one whose answer IS its service's own wire type. A route that needs a step these
 * ten facts do not name stays an arm in the dispatcher rather than being forced into a row.
 */
type ManagementWriteRoute = Readonly<{
  method: string;
  path: string;
  routeId: string;
  operationId: string | null;
  available: boolean;
  maxBytes: number;
  validator: ManagementSchemaCheck;
  answer: (body: unknown) => Promise<unknown>;
  contract: readonly [ManagementSchemaCheck, string] | null;
}>;

/**
 * The decoder's named losses, copied into the exact mutable shape the wire schema declares.
 *
 * The ledger records these readonly (they are frozen artifacts), while the wire type is a plain
 * array produced by the schema - so the projection states the copy instead of relying on a
 * variance that `exactOptionalPropertyTypes` does not grant.
 */
function omittedLossRows(
  omitted: readonly Readonly<{
    title: string;
    macros: readonly Readonly<{ token: string; standard: boolean }>[];
  }>[],
): { title: string; macros: { token: string; standard: boolean }[] }[] {
  return omitted.map((entry) => ({ title: entry.title, macros: macroLossRows(entry.macros) }));
}

/** The macros a FIELD-level loss names, copied the same way: the ledger is frozen, the wire is not. */
function macroLossRows(
  macros: readonly Readonly<{ token: string; standard: boolean }>[],
): { token: string; standard: boolean }[] {
  return macros.map((macro) => ({ token: macro.token, standard: macro.standard }));
}

/**
 * Closed dispatcher for the independent tavern_management profile. It mounts
 * only `bootstrap`, `state.read`, draft read/save/discard, `chat.list` and `chat.rename`; the frozen
 * five-route reference profile and dispatcher are untouched, and no route
 * outside the exact management profile can ever be admitted here.
 */
export function createTavernManagementDialogueWebRequestHandler(
  options: TavernManagementDialogueWebOptions,
): TavernManagementDialogueWebRequestHandler {
  const delegatedAdmission = options.delegatedAdmission;
  if (
    delegatedAdmission !== undefined &&
    !isComposedReferenceGameBrowserDelegatedAuthCapability(delegatedAdmission.capability)
  )
    throw new Error("tavern_management_delegated_capability_invalid");
  if (options.profile === undefined) throw new Error("tavern_management_composition_unavailable");
  // The standalone mount owns the one bootstrap the browser exchanges for its
  // session; the delegated mount never mints a second one, so it needs none.
  if (delegatedAdmission === undefined && options.bootstrapToken === undefined)
    throw new Error("tavern_management_composition_unavailable");
  const managementStateFacade = options.managementStateFacade;
  const managementService = options.managementService;
  const memoryService = options.memoryService;
  const curateMemories = options.curateMemories;
  const worldInfoService = options.worldInfoService;
  const playerPreferenceStore = options.playerPreferenceStore;
  const listVoiceOutputDevices = options.listVoiceOutputDevices;
  const listVoiceInputDevices = options.listVoiceInputDevices;
  const voicePlaybackRegistry = resolveVoicePlaybackRegistry(options);
  const connectionService = options.connectionService;
  const voiceProviderService = options.voiceProviderService;
  const modelProfileStore = options.modelProfileStore;
  const libraryService = options.libraryService;
  const companionVoiceService = options.companionVoiceService;
  const companionExamplesService = options.companionExamplesService;
  const companionHabitsService = options.companionHabitsService;
  const chatForkService = options.chatForkService;
  const chatImportService = options.chatImportService;
  const companionWorldBookService = options.companionWorldBookService;
  const companionProfileService = options.companionProfileService;
  const companionCardExportService = options.companionCardExportService;
  const profileBackupService = options.profileBackupService;
  const presetAssemblyRead = options.presetAssemblyRead;
  const presetManagementService = options.presetManagementService;
  const companionAvatarService = options.companionAvatarService;
  const companionDeletionService = options.companionDeletionService;
  const companionActivationService = options.companionActivationService;
  const readGameState = options.readGameState;
  const newCompanionProvisioner = options.newCompanionProvisioner;
  const newChatProvisioner = options.newChatProvisioner;
  const chatSelectProvisioner = options.chatSelectProvisioner;
  const personaService = options.personaService;
  const scenarioService = options.scenarioService;
  const greetingService = options.greetingService;
  const stCardImportService = options.stCardImportService;
  const confirmStCardImport = options.confirmStCardImport;
  const stCardImportHistoryService = options.stCardImportHistoryService;
  const profile = options.profile;
  const bootstrapToken = options.bootstrapToken;
  // The standalone mount owns the one bootstrap token the browser exchanges for
  // its session; the delegated mount owns none and answers no bootstrap route.
  if (delegatedAdmission === undefined) {
    if (bootstrapToken === undefined) throw new Error("tavern_management_composition_unavailable");
    if (!isOpaqueHandle(bootstrapToken)) throw new Error("tavern_management_bootstrap_token_invalid");
  }
  if (managementService === undefined) throw new Error("tavern_management_composition_unavailable");
  // Only the standalone mount serves `bootstrap` and `state.read` from this
  // facade; the delegated mount leaves both to the composed broker that already
  // owns the one root snapshot, so it needs no facade of its own.
  if (delegatedAdmission === undefined && managementStateFacade === undefined)
    throw new Error("tavern_management_composition_unavailable");
  assertManagementProfile(profile);
  // Branching the conversation MINTS a durable Chat, so the route is mounted only when the
  // lease-bound fork seam is injected: a profile that advertises it without one fails closed
  // before any route, as every other optional group here does.
  if (profile.routeIds.includes("chat.fork") && chatForkService === undefined)
    throw new Error("tavern_management_composition_unavailable");
  // The production profile declares `memory.read`; it is reachable only when a
  // Host-owned MemoryManagementService is injected. A profile that advertises
  // the capability without the bound service fails closed before any route.
  if (
    (profile.routeIds.includes("memory.read") || profile.routeIds.includes("memory.mutate")) &&
    memoryService === undefined
  )
    throw new Error("tavern_management_composition_unavailable");
  // The World Info routes are mounted only when the exact binding service is
  // injected; a profile that advertises either route without the bound
  // service fails closed before any dispatch.
  if (
    (profile.routeIds.includes("world-info.read") ||
      profile.routeIds.includes("world-info.bind") ||
      profile.routeIds.includes("world-info.import") ||
      profile.routeIds.includes("world-info.export")) &&
    worldInfoService === undefined
  )
    throw new Error("tavern_management_composition_unavailable");
  // Both settings field groups read and write the one Host-owned player
  // preference record; a profile that advertises either group without the bound
  // record fails closed before any route.
  if (
    (profile.routeIds.includes("settings.voice.read") ||
      profile.routeIds.includes("settings.voice.consent") ||
      profile.routeIds.includes("settings.language.read") ||
      profile.routeIds.includes("settings.language.update") ||
      profile.routeIds.includes("settings.delivery.read") ||
      profile.routeIds.includes("settings.delivery.update") ||
      profile.routeIds.includes("settings.appearance.read") ||
      profile.routeIds.includes("settings.appearance.update") ||
      profile.routeIds.includes("settings.brand-icon.read") ||
      profile.routeIds.includes("settings.brand-icon.update") ||
      profile.routeIds.includes("settings.embedding.read") ||
      profile.routeIds.includes("settings.embedding.update") ||
      profile.routeIds.includes("settings.memory-collection.read") ||
      profile.routeIds.includes("settings.memory-collection.update") ||
      profile.routeIds.includes("settings.memory-curate.read") ||
      profile.routeIds.includes("settings.memory-curate.update") ||
      profile.routeIds.includes("settings.ui-language.read") ||
      profile.routeIds.includes("settings.ui-language.update") ||
      profile.routeIds.includes("settings.sampler.read") ||
      profile.routeIds.includes("settings.sampler.update")) &&
    playerPreferenceStore === undefined
  )
    throw new Error("tavern_management_composition_unavailable");
  // The connection routes are mounted only when the exact service is injected;
  // a profile that advertises any of them without it fails closed before any
  // dispatch, so no route can claim a management capability it cannot serve.
  if (profile.routeIds.some((routeId) => (MANAGEMENT_CONNECTION_ROUTES as readonly string[]).includes(routeId))) {
    if (connectionService === undefined) throw new Error("tavern_management_composition_unavailable");
    for (const routeId of MANAGEMENT_CONNECTION_ROUTES) {
      if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
        throw new Error("tavern_management_composition_unavailable");
    }
  }
  assertVoiceProviderRoutesConfigured(profile, voiceProviderService);
  // The model-profile routes are mounted only when the exact Host store is
  // injected; a profile that advertises either route without it fails closed
  // before any dispatch, so the browser is never shown a profile editor the
  // Host cannot serve.
  if (profile.routeIds.some((routeId) => (MANAGEMENT_MODEL_PROFILE_ROUTES as readonly string[]).includes(routeId))) {
    if (modelProfileStore === undefined) throw new Error("tavern_management_composition_unavailable");
    for (const routeId of MANAGEMENT_MODEL_PROFILE_ROUTES) {
      if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
        throw new Error("tavern_management_composition_unavailable");
    }
  }
  // The Character / Persona / Scenario / Greeting routes are mounted only when
  // the exact service is injected; a profile that advertises any of them
  // without the bound service fails closed before any dispatch, so no route
  // can claim a management capability it cannot serve. Reads stay optional
  // (read-only projections are additive), but every advertised mutation must
  // also be declared in operationIds.
  const P9_ROUTE_SERVICES = [
    ["companion.list", libraryService],
    ["companion.create", libraryService],
    ["persona.read", personaService],
    ["persona.update", personaService],
    ["scenario.read", scenarioService],
    ["scenario.update", scenarioService],
    ["greeting.read", greetingService],
    ["greeting.update", greetingService],
  ] as const;
  for (const [routeId, bound] of P9_ROUTE_SERVICES) {
    if (profile.routeIds.includes(routeId) && bound === undefined)
      throw new Error("tavern_management_composition_unavailable");
  }
  for (const routeId of ["companion.create", "persona.update", "scenario.update", "greeting.update"] as const) {
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
  // The companion performance-directive routes are mounted only when the exact
  // service is injected; a profile that advertises either without it fails
  // closed before any dispatch, so the browser is never shown a voice editor
  // the Host cannot serve.
  for (const routeId of MANAGEMENT_CHARACTER_VOICE_ROUTES) {
    if (profile.routeIds.includes(routeId) && companionVoiceService === undefined)
      throw new Error("tavern_management_composition_unavailable");
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
  for (const routeId of MANAGEMENT_CHARACTER_EXAMPLES_ROUTES) {
    if (profile.routeIds.includes(routeId) && companionExamplesService === undefined)
      throw new Error("tavern_management_composition_unavailable");
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
  // The habits pair: the read is the same profile member the Mod's scan reads, and the write is the player's
  // override on it. A profile advertising either without the service fails closed here, before dispatch.
  for (const routeId of MANAGEMENT_CHARACTER_HABITS_ROUTES) {
    if (profile.routeIds.includes(routeId) && companionHabitsService === undefined)
      throw new Error("tavern_management_composition_unavailable");
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
  // The companion's own world book is mounted only when the exact read is injected;
  // a profile that advertises the route without it fails closed before dispatch, so
  // the surface is never shown a book the Host cannot read. The edit is part of the
  // same capability: a profile that advertises it must bind the write and declare it
  // as an operation, or the panel would offer a save the dispatcher cannot serve.
  for (const routeId of ["companion.worldbook.read", "companion.worldbook.update"] as const) {
    if (profile.routeIds.includes(routeId) && companionWorldBookService === undefined)
      throw new Error("tavern_management_composition_unavailable");
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
  // The character inspector is mounted only when the exact read is injected; a
  // profile that advertises the route without it fails closed before dispatch, so
  // the surface is never shown an inspector the Host cannot serve.
  if (profile.routeIds.includes("companion.profile.read")) {
    if (companionProfileService === undefined) throw new Error("tavern_management_composition_unavailable");
    if (!profile.operationIds.includes("companion.profile.read"))
      throw new Error("tavern_management_composition_unavailable");
  }
  // The card export is the same kind of optional, read-only capability: a profile
  // that advertises it without the bound read fails closed before dispatch.
  for (const routeId of MANAGEMENT_COMPANION_CARD_EXPORT_ROUTES) {
    if (profile.routeIds.includes(routeId)) {
      if (companionCardExportService === undefined) throw new Error("tavern_management_composition_unavailable");
      if (!profile.operationIds.includes(routeId)) throw new Error("tavern_management_composition_unavailable");
    }
  }
  // And the avatar is the same shape one step further: a profile that advertises the
  // player's own picture for a roster companion must bind the exact service (the one
  // the asset face reads) and declare the route as an operation, or the surface would
  // offer an upload the dispatcher cannot serve.
  for (const routeId of MANAGEMENT_COMPANION_AVATAR_ROUTES) {
    if (profile.routeIds.includes(routeId)) {
      if (companionAvatarService === undefined) throw new Error("tavern_management_composition_unavailable");
      if (!profile.operationIds.includes(routeId)) throw new Error("tavern_management_composition_unavailable");
    }
  }
  // And the removal is the same shape one step further: a profile that advertises it must
  // bind the exact service and declare the route as an operation, or the surface would offer
  // a button that deletes nothing.
  for (const routeId of MANAGEMENT_COMPANION_DELETE_ROUTES) {
    if (profile.routeIds.includes(routeId)) {
      if (companionDeletionService === undefined) throw new Error("tavern_management_composition_unavailable");
      if (!profile.operationIds.includes(routeId)) throw new Error("tavern_management_composition_unavailable");
    }
  }
  for (const routeId of MANAGEMENT_COMPANION_ACTIVATE_ROUTES) {
    if (profile.routeIds.includes(routeId)) {
      if (companionActivationService === undefined) throw new Error("tavern_management_composition_unavailable");
      if (!profile.operationIds.includes(routeId)) throw new Error("tavern_management_composition_unavailable");
    }
  }
  // The reviewed ST-card import routes are mounted only when the exact
  // service, the composition-owned confirm provisioner and the durable history
  // read are all injected; a profile that advertises them without any of them
  // fails closed before dispatch.
  for (const routeId of MANAGEMENT_IMPORT_ROUTES) {
    if (
      profile.routeIds.includes(routeId) &&
      (stCardImportService === undefined ||
        confirmStCardImport === undefined ||
        stCardImportHistoryService === undefined)
    )
      throw new Error("tavern_management_composition_unavailable");
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }

  // The New Chat route is mounted only when the exact creator is injected; a
  // profile that advertises `chat.create` without it fails closed before any
  // dispatch, so the browser is never shown a control the Host cannot serve.
  if (profile.routeIds.includes("chat.create")) {
    if (newChatProvisioner === undefined) throw new Error("tavern_management_composition_unavailable");
    if (!profile.operationIds.includes("chat.create")) throw new Error("tavern_management_composition_unavailable");
  }
  // The Chat selection route is mounted only when the exact provisioner is
  // injected; a profile that advertises `chat.select` without it fails closed
  // before any dispatch.
  if (profile.routeIds.includes("chat.select")) {
    if (chatSelectProvisioner === undefined) throw new Error("tavern_management_composition_unavailable");
    if (!profile.operationIds.includes("chat.select")) throw new Error("tavern_management_composition_unavailable");
  }
  // The preset readout is mounted only when the exact read over the durable store is injected; a
  // profile that advertises `presets.read` without it fails closed before dispatch, so the panel is
  // never shown a readout the Host cannot read. It is a read, not an operation, and the profile
  // declares it as such (`MANAGEMENT_PRESET_ROUTES`), so no operation id is required of it.
  assertPresetComposition(profile, presetAssemblyRead, presetManagementService);

  let browser: BrowserSession | undefined;
  let previousBrowser: BrowserSession | undefined;
  let previousBrowserGraceExpiresAtMs = 0;
  let bootstrapUsed = false;
  let bootstrapPending = false;
  let renewalBootstrapToken: RenewalBootstrapToken | undefined;
  let consumedRenewalBootstrapToken: string | undefined;
  const readNow = (): number => (options.now === undefined ? Date.now() : options.now());
  const currentPreviousBrowser = (): BrowserSession | undefined => {
    if (previousBrowser === undefined) {
      return undefined;
    }
    const nowMs = readNow();
    if (previousBrowserGraceExpiresAtMs <= nowMs || previousBrowser.expiresAtMs <= nowMs) {
      previousBrowser = undefined;
      previousBrowserGraceExpiresAtMs = 0;
      return undefined;
    }
    return previousBrowser;
  };
  const authenticate = (request: IncomingMessage, origin: string): BrowserSession | null => {
    if (!isBrowserSameOriginRead(request, origin)) {
      return null;
    }
    const bearer = cookie(request.headers.cookie, "gb_tavern_session");
    if (bearer === undefined) {
      return null;
    }
    const nowMs = readNow();
    if (browser !== undefined && browser.expiresAtMs > nowMs && tokensEqual(bearer, browser.bearer)) {
      return browser;
    }
    if (request.method === "GET") {
      const previous = currentPreviousBrowser();
      if (previous !== undefined && tokensEqual(bearer, previous.bearer)) {
        return previous;
      }
    }
    return null;
  };
  /**
   * One admission authority for both mounts. The standalone mount verifies its
   * own browser-session cookie; the delegated mount verifies the composed
   * broker's session through the capability the broker minted, and projects the
   * broker's own CSRF token for the exact admitted session. Either way every
   * route below checks the one CSRF fact of whichever root admitted it.
   */
  const admitRequest = (request: IncomingMessage, origin: string): AdmissionSession | null => {
    if (delegatedAdmission === undefined) return authenticate(request, origin);
    const context = verifyComposedReferenceGameBrowserAuth(delegatedAdmission.capability, request, origin);
    if (context === null) return null;
    const projection = composedReferenceGameBrowserAuthProjection(context);
    return Object.freeze({
      csrf: projection.csrfToken,
      expiresAtMs: projection.browserSessionExpiresAtMs,
    });
  };
  const createVoicePlaybackRoutesFor = (origin: string) =>
    createVoicePlaybackRoutes<AdmissionSession>({
      origin,
      authenticate: (request) => admitRequest(request, origin),
      csrfOf: (session) => session.csrf,
      sessionIdOf: (session) => session.csrf,
      registry: voicePlaybackRegistry,
    });
  /**
   * The write gate every mutation on this mount shares, in the order all of them had it as their
   * own first four lines: a same-origin request with no query, the one browser session, and the
   * CSRF token bound to that session. `false` is a request this helper has ALREADY answered - 401
   * for a query, a foreign origin or no session, 403 for a missing or stale token - so the caller
   * returns. What each route does after the gate stays in the route.
   */
  const admitWrite = (request: IncomingMessage, url: URL, response: ServerResponse, origin: string): boolean => {
    if (url.search !== "" || !isSameOrigin(request, origin)) {
      sendProblem(response, 401, "unauthorized");
      return false;
    }
    const session = admitRequest(request, origin);
    if (session === null) {
      sendProblem(response, 401, "unauthorized");
      return false;
    }
    if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf)) {
      sendProblem(response, 403, "csrf_failed");
      return false;
    }
    return true;
  };
  /**
   * The read half of a companion sub-resource mount - the world book, the directive, the example dialogues, the
   * read-only inspector: a same-origin GET with no body, admitted to the session this mount serves, advertised by
   * the profile as the exact route the service answers, and read through that service by the opaque handle the
   * roster projected. `null` is a request this helper has ALREADY answered - 400 for a query or a body, 401 for no
   * session, 404 for a route the profile does not declare and for a handle that resolves to no record - so the
   * route returns. What each route does with the record - its own schema, its own projection - stays in the route.
   */
  const readCompanionSubResource = async <T>(
    request: IncomingMessage,
    url: URL,
    response: ServerResponse,
    origin: string,
    routeId: string,
    service: Readonly<{ read(handle: string): Promise<T | null> }> | undefined,
    handle: string,
  ): Promise<T | null> => {
    if (url.search !== "" || (await hasRequestBody(request))) {
      sendProblem(response, 400, "invalid_request");
      return null;
    }
    if (admitRequest(request, origin) === null) {
      sendProblem(response, 401, "unauthorized");
      return null;
    }
    if (!profile.routeIds.includes(routeId) || service === undefined) {
      sendProblem(response, 404, "profile_operation_unavailable");
      return null;
    }
    const record = await service.read(handle);
    if (record === null) sendProblem(response, 404, "companion_not_found");
    return record;
  };
  /**
   * Every write this mount serves whose whole shape is the facts `ManagementWriteRoute` names, in
   * the order the dispatcher answers them. Each row is that route's own difference; the dispatcher
   * below walks this table instead of spelling the gate out again per route.
   */
  const managementWriteRoutes: readonly ManagementWriteRoute[] = [
    {
      method: "POST",
      path: "/api/tavern/v1/profile/backup/import",
      routeId: "profile.backup.import",
      operationId: null,
      available: profileBackupService?.import !== undefined,
      // The command wraps the archive in JSON, so its envelope can double the archive's own ceiling before the
      // body bound is reached; a body above it is refused as payload_too_large rather than truncated.
      maxBytes: MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES,
      validator: profileBackupImportValidator,
      answer: (body) => profileBackupService!.import((body as ProfileBackupImportCommandV1).document),
      contract: [TavernBrowserValidatorsV1.ProfileBackupImportResultV1Schema, "profile_backup_restore_unavailable"],
    },
    // The settings field groups: one Host-owned player preference record, one revision CAS, and an
    // answer that is the record's own projection of the field this route wrote.
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/voice-preference",
      routeId: "settings.voice.consent",
      operationId: "settings.voice.consent",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: voicePreferenceConsentValidator,
      answer: async (body) => {
        const { expectedRevision, ...update } = body as TavernVoicePreferenceConsentCommandV1;
        return voicePreference(await playerPreferenceStore!.update(expectedRevision, update));
      },
      contract: [TavernBrowserValidatorsV1.TavernVoicePreferenceV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/language",
      routeId: "settings.language.update",
      operationId: "settings.language.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: languagePreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernLanguagePreferenceCommandV1;
        return languagePreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setLocale",
            locale: command.locale,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernLanguagePreferenceV1Schema, "player_preference_store_unavailable"],
    },
    // The write half of that addition: the same record, revision and CAS as language and delivery,
    // with the WHEN it lands left where it belongs - the runtime reads it once, at Game-session start.
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/game-prompt",
      routeId: "settings.game-prompt.update",
      operationId: "settings.game-prompt.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: gamePromptAdditionUpdateValidator,
      answer: async (body) => {
        const command = body as TavernGamePromptAdditionCommandV1;
        return gamePromptAddition(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setGamePromptAddition",
            addition: command.addition,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernGamePromptAdditionV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/appearance",
      routeId: "settings.appearance.update",
      operationId: "settings.appearance.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: appearancePreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernAppearancePreferenceCommandV1;
        return appearancePreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setAppearance",
            appearance: command.appearance,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernAppearancePreferenceV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/brand-icon",
      routeId: "settings.brand-icon.update",
      operationId: "settings.brand-icon.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: brandIconPreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernBrandIconPreferenceCommandV1;
        return brandIconPreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setBrandIconVariant",
            brandIconVariant: command.brandIconVariant,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernBrandIconPreferenceV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/embedding",
      routeId: "settings.embedding.update",
      operationId: "settings.embedding.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: embeddingPreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernEmbeddingPreferenceCommandV1;
        return embeddingPreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setLocalEmbedding",
            enabled: command.enabled,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernEmbeddingPreferenceV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/memory-collection",
      routeId: "settings.memory-collection.update",
      operationId: "settings.memory-collection.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: memoryCollectionPreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernMemoryCollectionPreferenceCommandV1;
        return memoryCollectionPreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setMemoryCollectionConsent",
            consent: command.consent,
          }),
        );
      },
      contract: [
        TavernBrowserValidatorsV1.TavernMemoryCollectionPreferenceV1Schema,
        "player_preference_store_unavailable",
      ],
    },
    {
      method: "POST",
      path: "/api/tavern/v1/memory/curate",
      routeId: "memory.curate",
      operationId: "memory.curate",
      available: curateMemories !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: memoryCurateCommandValidator,
      answer: async () => curateMemories!(),
      contract: [TavernBrowserValidatorsV1.TavernMemoryCurateResultV1Schema, "memory_read_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/memory-curate",
      routeId: "settings.memory-curate.update",
      operationId: "settings.memory-curate.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: memoryCuratePreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernMemoryCuratePreferenceCommandV1;
        return memoryCuratePreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setAutoCurateMemories",
            enabled: command.autoEnabled,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernMemoryCuratePreferenceV1Schema, "player_preference_store_unavailable"],
    },
    // The write half of the display language above: a separate field from the companion language,
    // accepting only a catalogue the browser ships.
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/ui-language",
      routeId: "settings.ui-language.update",
      operationId: "settings.ui-language.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: uiLanguagePreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernUiLanguagePreferenceCommandV1;
        return uiLanguagePreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setUiLocale",
            uiLocale: command.locale,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernUiLanguagePreferenceV1Schema, "player_preference_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/delivery",
      routeId: "settings.delivery.update",
      operationId: "settings.delivery.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: deliveryPreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernDeliveryPreferenceCommandV1;
        return deliveryPreference(
          await playerPreferenceStore!.update(command.expectedRevision, { action: "setPaced", paced: command.paced }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernDeliveryPreferenceV1Schema, "player_preference_store_unavailable"],
    },
    // The write half of the one sampler value above: the same record and revision CAS, landing in
    // that surface's NEXT mount.
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/sampler",
      routeId: "settings.sampler.update",
      operationId: "settings.sampler.update",
      available: playerPreferenceStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: samplerPreferenceUpdateValidator,
      answer: async (body) => {
        const command = body as TavernSamplerPreferenceCommandV1;
        return samplerPreference(
          await playerPreferenceStore!.update(command.expectedRevision, {
            action: "setSamplingTemperature",
            temperature: command.temperature,
          }),
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernSamplerPreferenceV1Schema, "player_preference_store_unavailable"],
    },
    // The three World Info item mutations: each answers with the re-projected library state, so the
    // caller re-renders from the Host's own answer rather than from a local guess.
    {
      method: "PUT",
      path: "/api/tavern/v1/world-info",
      routeId: "world-info.bind",
      operationId: "world-info.bind",
      available: worldInfoService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: worldInfoBindValidator,
      answer: (body) => worldInfoService!.setBinding(body as SetWorldInfoBindingCommandV1),
      contract: [TavernBrowserValidatorsV1.WorldInfoStateV1Schema, "world_info_binding_service_unavailable"],
    },
    {
      method: "POST",
      path: "/api/tavern/v1/world-info/item",
      routeId: "world-info.create",
      operationId: "world-info.create",
      available: worldInfoService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: worldInfoCreateValidator,
      answer: (body) => worldInfoService!.create(body as WorldInfoCreateCommandV1),
      contract: [TavernBrowserValidatorsV1.WorldInfoStateV1Schema, "world_info_binding_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/world-info/item",
      routeId: "world-info.update",
      operationId: "world-info.update",
      available: worldInfoService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: worldInfoUpdateValidator,
      answer: (body) => worldInfoService!.update(body as WorldInfoUpdateCommandV1),
      contract: [TavernBrowserValidatorsV1.WorldInfoStateV1Schema, "world_info_binding_service_unavailable"],
    },
    // The import declares no operation id of its own, and the exact lorebook seam is what it needs
    // composed rather than the binding service as a whole.
    {
      method: "POST",
      path: "/api/tavern/v1/world-info/import",
      routeId: "world-info.import",
      operationId: null,
      available: worldInfoService?.importLorebook !== undefined,
      maxBytes: MAX_WORLD_INFO_IMPORT_BODY_BYTES,
      validator: worldInfoImportValidator,
      answer: (body) => worldInfoService!.importLorebook!(body as WorldInfoImportCommandV1),
      contract: [TavernBrowserValidatorsV1.WorldInfoStateV1Schema, "world_info_binding_service_unavailable"],
    },
    {
      method: "DELETE",
      path: "/api/tavern/v1/world-info/item",
      routeId: "world-info.delete",
      operationId: "world-info.delete",
      available: worldInfoService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: worldInfoItemValidator,
      answer: (body) => worldInfoService!.delete(body as WorldInfoItemCommandV1),
      contract: [TavernBrowserValidatorsV1.WorldInfoStateV1Schema, "world_info_binding_service_unavailable"],
    },
    // chat.create (design/26 §4.4): creates a second conversation in the mounted
    // companion/continuity. The browser names nothing durable; the creator mints the thread
    // identity and resolves the opening.
    {
      method: "POST",
      path: "/api/tavern/v1/chats",
      routeId: "chat.create",
      operationId: "chat.create",
      available: newChatProvisioner !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: createChatValidator,
      answer: (body) => newChatProvisioner!.create(body as CreateChatCommandV1),
      contract: [TavernBrowserValidatorsV1.ChatCreateResultV1Schema, "chat_management_service_unavailable"],
    },
    // chat.select (ADR 0009 / ADR-0010): the browser names the exact Chat it read and the
    // generation it read. Switching is turn-level: the runtime hot-swaps the mounted conversation
    // in process and answers `switched`, aborting a still-generating turn through the same cancel
    // path an explicit Stop uses. Refusals are bounded: a stale generation or an unknown/non-active
    // Chat is `selection_conflict`, and `turn_in_flight` is only the residual answer for a durable
    // turn with no started attempt yet.
    {
      method: "PUT",
      path: "/api/tavern/v1/chat/select",
      routeId: "chat.select",
      operationId: "chat.select",
      available: chatSelectProvisioner !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: selectChatValidator,
      answer: (body) => chatSelectProvisioner!.select(body as SelectChatCommandV1),
      contract: [TavernBrowserValidatorsV1.ChatSelectResultV1Schema, "chat_management_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/chat/opening",
      routeId: "chat.opening",
      operationId: "chat.opening",
      available: true,
      maxBytes: MAX_BODY_BYTES,
      validator: chatOpeningValidator,
      answer: (body) => managementService.commitOpeningVariant(body as ChatOpeningCommandV1),
      contract: [TavernBrowserValidatorsV1.ChatOpeningResultV1Schema, "chat_management_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/memory",
      routeId: "memory.mutate",
      operationId: "memory.mutate",
      available: memoryMutationServed(profile, memoryService),
      maxBytes: MAX_BODY_BYTES,
      validator: memoryMutationValidator,
      answer: (body) => memoryService!.mutate!(body as MemoryMutationCommandV1),
      contract: [TavernBrowserValidatorsV1.MemoryReadV1Schema, "memory_read_service_unavailable"],
    },
    // The connection this route creates is answered by the connection service's own wire type, so
    // this is the one write whose row names no answer contract.
    {
      method: "POST",
      path: "/api/tavern/v1/settings/connections",
      routeId: "settings.connection.create",
      operationId: "settings.connection.create",
      available: connectionService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: connectionCreateValidator,
      answer: (body) => connectionService!.create(body as TavernConnectionCreateCommandV1),
      contract: null,
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/voice-providers",
      routeId: "settings.voice.providers.update",
      operationId: "settings.voice.providers.update",
      available: voiceProviderService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: voiceProviderUpdateValidator,
      answer: (body) => voiceProviderService!.update(body as TavernVoiceProviderUpdateCommandV1),
      contract: [TavernBrowserValidatorsV1.TavernVoiceProviderStateV1Schema, "voice_provider_service_unavailable"],
    },
    {
      method: "POST",
      path: "/api/tavern/v1/settings/voice-providers/test",
      routeId: "settings.voice.providers.test",
      operationId: "settings.voice.providers.test",
      available: voiceProviderService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: voiceProviderTestValidator,
      answer: (body) => voiceProviderService!.test(body as TavernVoiceProviderTestCommandV1),
      contract: [TavernBrowserValidatorsV1.TavernVoiceProviderProbeV1Schema, "voice_provider_service_unavailable"],
    },
    // One thinking level per surface, written under the revision CAS the browser read, answered with
    // both surfaces so the panel redraws from one snapshot rather than a guess about the other.
    {
      method: "PUT",
      path: "/api/tavern/v1/settings/profiles",
      routeId: "settings.profiles.update",
      operationId: "settings.profiles.update",
      available: modelProfileStore !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: modelProfileUpdateValidator,
      answer: async (body) => {
        const command = body as TavernModelProfileUpdateCommandV1;
        const updated = await modelProfileStore!.update(command.surface, command.expectedRevision, {
          thinkingLevel: command.thinkingLevel,
        });
        const other = await modelProfileStore!.read(command.surface === "chat" ? "game" : "chat");
        return projectModelProfiles(
          command.surface === "chat" ? updated : other,
          command.surface === "chat" ? other : updated,
        );
      },
      contract: [TavernBrowserValidatorsV1.TavernModelProfilesV1Schema, "model_profile_store_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/persona",
      routeId: "persona.update",
      operationId: "persona.update",
      available: personaService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: personaUpdateValidator,
      answer: async (body) => {
        const command = body as PersonaUpdateCommandV1;
        const persona = await personaService!.update({
          expectedRevision: command.expectedRevision,
          name: command.name,
          ...(command.description === undefined ? {} : { description: command.description }),
        });
        const result: PersonaV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: true,
          revision: persona.revision,
          name: persona.name,
          description: persona.description ?? null,
        });
        return result;
      },
      contract: [TavernBrowserValidatorsV1.PersonaV1Schema, "persona_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/scenario",
      routeId: "scenario.update",
      operationId: "scenario.update",
      available: scenarioService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: scenarioUpdateValidator,
      answer: async (body) => {
        const command = body as ScenarioUpdateCommandV1;
        const scenario = await scenarioService!.update({
          expectedRevision: command.expectedRevision,
          name: command.name,
          description: command.description,
        });
        const result: ScenarioV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: true,
          revision: scenario.revision,
          name: scenario.name,
          description: scenario.description,
          preview: scenario.preview,
        });
        return result;
      },
      contract: [TavernBrowserValidatorsV1.ScenarioV1Schema, "scenario_service_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/greeting",
      routeId: "greeting.update",
      operationId: "greeting.update",
      available: greetingService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: greetingUpdateValidator,
      answer: async (body) => {
        const command = body as GreetingUpdateCommandV1;
        const greeting = await greetingService!.update({
          expectedRevision: command.expectedRevision,
          ...(command.label === undefined ? {} : { label: command.label }),
          variants: command.variants.map((variant) =>
            Object.freeze({ ...(variant.label === undefined ? {} : { label: variant.label }), text: variant.text }),
          ),
        });
        const result: GreetingV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: true,
          revision: greeting.revision,
          label: greeting.label ?? null,
          variants: greeting.variants.map((variant) =>
            Object.freeze({ label: variant.label ?? null, text: variant.text }),
          ),
        });
        return result;
      },
      contract: [TavernBrowserValidatorsV1.GreetingV1Schema, "greeting_service_unavailable"],
    },
    {
      method: "POST",
      path: "/api/tavern/v1/presets/import",
      routeId: "presets.import",
      operationId: null,
      available: presetManagementService !== undefined,
      maxBytes: MAX_WORLD_INFO_IMPORT_BODY_BYTES,
      validator: presetImportValidator,
      answer: (body) => presetManagementService!.importPreset(body as PresetImportCommandV1),
      contract: [TavernBrowserValidatorsV1.PresetAssemblyReadV1Schema, "preset_assembly_read_unavailable"],
    },
    {
      method: "DELETE",
      path: "/api/tavern/v1/presets",
      routeId: "presets.delete",
      operationId: null,
      available: presetManagementService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: presetDeleteValidator,
      answer: (body) => presetManagementService!.deletePreset(body as PresetDeleteCommandV1),
      contract: [TavernBrowserValidatorsV1.PresetAssemblyReadV1Schema, "preset_assembly_read_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/presets/binding",
      routeId: "presets.bind",
      operationId: null,
      available: presetManagementService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: presetBindValidator,
      answer: (body) => presetManagementService!.bindPreset(body as PresetBindCommandV1),
      contract: [TavernBrowserValidatorsV1.PresetAssemblyReadV1Schema, "preset_assembly_read_unavailable"],
    },
    {
      method: "PUT",
      path: "/api/tavern/v1/presets/entry",
      routeId: "presets.entry.set-enabled",
      operationId: null,
      available: presetManagementService !== undefined,
      maxBytes: MAX_BODY_BYTES,
      validator: presetEntrySetEnabledValidator,
      answer: (body) => presetManagementService!.setEntryEnabled(body as PresetEntrySetEnabledCommandV1),
      contract: [TavernBrowserValidatorsV1.PresetAssemblyReadV1Schema, "preset_assembly_read_unavailable"],
    },
  ];
  let closed = false;
  let closePromise: Promise<void> | undefined;
  const issueRenewalBootstrapToken = (renewalOptions?: Readonly<{ ttlMs?: number }>): string => {
    if (closed) throw new Error("tavern_management_closed");
    if (delegatedAdmission !== undefined) throw new Error("tavern_management_renewal_unavailable");
    const minted = createRenewalBootstrapToken(readNow(), renewalOptions?.ttlMs);
    renewalBootstrapToken = minted;
    return minted.token;
  };
  const presentsPreviousSessionCookie = (request: IncomingMessage): boolean => {
    const bearer = cookie(request.headers.cookie, "gb_tavern_session");
    if (bearer === undefined) return false;
    const previous = currentPreviousBrowser();
    return previous !== undefined && tokensEqual(bearer, previous.bearer);
  };
  const activeDispatches = new Set<Promise<void>>();
  const dispatch = async (request: IncomingMessage, response: ServerResponse, origin: string): Promise<void> => {
    setSecurityHeaders(response);
    const port = new URL(origin).port;
    if (new URL(origin).protocol !== "http:" || !/^\d+$/.test(port) || !isExactLoopbackHost(request, Number(port)))
      return sendProblem(response, 421, "invalid_request");
    if (closed) return sendProblem(response, 503, "runtime_unavailable");
    const url = new URL(request.url ?? "/", origin);
    responseOperationPaths.set(response, url.pathname);
    if (
      request.method !== "GET" &&
      url.pathname !== "/api/tavern/v1/bootstrap" &&
      presentsPreviousSessionCookie(request)
    ) {
      return sendProblem(response, 401, "unauthorized");
    }
    try {
      // The composed broker owns bootstrap and the root `state.read` snapshot on
      // this shared prefix; the delegated management mount never answers with a
      // second session, cookie, or root projection.
      if (
        delegatedAdmission !== undefined &&
        ((request.method === "POST" && url.pathname === "/api/tavern/v1/bootstrap") ||
          (request.method === "GET" && url.pathname === "/api/tavern/v1/state"))
      )
        return sendProblem(response, 404, "profile_operation_unavailable");
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/bootstrap") {
        // The one-time token exchange belongs to whichever root owns the
        // browser session, so a dispatcher mounted without one refuses here.
        if (bootstrapToken === undefined) return sendProblem(response, 404, "profile_operation_unavailable");
        if (url.search !== "") return sendProblem(response, 400, "invalid_request");
        if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!bootstrapRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const bootstrap = body as Readonly<{ bootstrapToken: string }>;
        const nowMs = readNow();
        const renewal = renewalBootstrapToken;
        let exchangeKind: "renewal" | "initial";
        if (renewal !== undefined && tokensEqual(bootstrap.bootstrapToken, renewal.token)) {
          if (renewal.expiresAtMs <= nowMs) return sendProblem(response, 401, "unauthorized");
          exchangeKind = "renewal";
        } else if (
          consumedRenewalBootstrapToken !== undefined &&
          tokensEqual(bootstrap.bootstrapToken, consumedRenewalBootstrapToken)
        ) {
          return sendProblem(response, 401, "unauthorized");
        } else if (bootstrapUsed || !tokensEqual(bootstrap.bootstrapToken, bootstrapToken)) {
          return sendProblem(response, 401, "unauthorized");
        } else {
          exchangeKind = "initial";
        }
        if (bootstrapPending) return sendProblem(response, 401, "unauthorized");
        bootstrapPending = true;
        try {
          const session = Object.freeze({
            bearer: randomToken(),
            csrf: randomToken(),
            expiresAtMs: nowMs + BROWSER_TTL_MS,
          });
          const snapshot = await readProjectedSnapshot(
            managementStateFacade!,
            profile,
            session,
            memoryService,
            worldInfoService,
          );
          if (snapshot === null) return sendProblem(response, 409, "state_reconciliation_required");
          const commitNowMs = readNow();
          if (exchangeKind === "renewal") {
            renewalBootstrapToken = undefined;
            consumedRenewalBootstrapToken = bootstrap.bootstrapToken;
          } else {
            bootstrapUsed = true;
          }
          const rotatedOut = browser;
          browser = session;
          if (rotatedOut !== undefined && rotatedOut.expiresAtMs > commitNowMs) {
            previousBrowser = rotatedOut;
            previousBrowserGraceExpiresAtMs = commitNowMs + DEFAULT_PREVIOUS_SESSION_GRACE_MS;
          }
          response.setHeader("Set-Cookie", `gb_tavern_session=${session.bearer}; HttpOnly; SameSite=Strict; Path=/`);
          return sendJson(response, 200, snapshot);
        } finally {
          bootstrapPending = false;
        }
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/state") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        const session = admitRequest(request, origin);
        if (session === null) return sendProblem(response, 401, "unauthorized");
        return await sendProjectedSnapshot(
          response,
          managementStateFacade!,
          profile,
          session,
          memoryService,
          worldInfoService,
        );
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/voice-preference") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.voice.read") ||
          !profile.operationIds.includes("settings.voice.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernVoicePreferenceV1 = voicePreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernVoicePreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      // Every write the rows above describe, answered by one loop: the shared admission, the
      // profile gate, the command read and its schema, the route's own call, and the answer's
      // contract - the order all of these routes had as their own arms. The rows are disjoint
      // wires, so their order cannot decide which one answers a request.
      const routeIds: readonly string[] = profile.routeIds;
      const operationIds: readonly string[] = profile.operationIds;
      for (const route of managementWriteRoutes) {
        if (request.method !== route.method || url.pathname !== route.path) continue;
        if (!admitWrite(request, url, response, origin)) return;
        if (
          !route.available ||
          !routeIds.includes(route.routeId) ||
          (route.operationId !== null && !operationIds.includes(route.operationId))
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const body = await readJsonBody(request, route.maxBytes);
        if (!route.validator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const answer = await route.answer(body);
        if (route.contract !== null && !route.contract[0].Check(answer)) throw new Error(route.contract[1]);
        return sendJson(response, 200, answer);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/voice-providers")
        return handleVoiceProviderRead(request, response, url, origin, profile, voiceProviderService, admitRequest);
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/voice-devices") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.voice.devices") ||
          !profile.operationIds.includes("settings.voice.devices")
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        // Reads are strictly non-mutating and never touch the preference file.
        // Absent enumerator or non-Windows resolves to an empty list; the
        // Windows default endpoint is always selectable through the preference.
        const devices = listVoiceOutputDevices === undefined ? [] : await listVoiceOutputDevices();
        const bounded = devices
          .filter(
            (device): device is { id: string; name: string } =>
              typeof device.id === "string" &&
              /^waveout:[0-9]{1,4}$/.test(device.id) &&
              typeof device.name === "string" &&
              device.name.length >= 1 &&
              device.name.length <= 128,
          )
          .slice(0, 32);
        const inputDevices =
          listVoiceInputDevices === undefined
            ? undefined
            : (await listVoiceInputDevices())
                .filter(
                  (device): device is TavernVoiceInputDeviceV1 =>
                    typeof device.id === "string" &&
                    /^(?:wavein:[0-9]{1,4}|wasapi:[A-Za-z0-9_.{}:-]{1,128})$/.test(device.id) &&
                    typeof device.name === "string" &&
                    device.name.length >= 1 &&
                    device.name.length <= 128 &&
                    (device.isLoopback === undefined || typeof device.isLoopback === "boolean"),
                )
                .slice(0, 32)
                .map((device) =>
                  Object.freeze({
                    id: device.id,
                    name: device.name,
                    ...(device.isLoopback === undefined ? {} : { isLoopback: device.isLoopback }),
                  }),
                );
        const result: TavernVoiceDevicesV1 = Object.freeze({
          devices: bounded.map((device) => Object.freeze({ id: device.id, name: device.name })),
          ...(inputDevices === undefined ? {} : { inputDevices }),
          defaultSelectable: true,
        });
        if (!TavernBrowserValidatorsV1.TavernVoiceDevicesV1Schema.Check(result))
          throw new Error("voice_devices_unavailable");
        return sendJson(response, 200, result);
      }
      if (
        await handleVoicePlaybackRoutes({
          profile,
          request,
          url,
          response,
          origin,
          admitRequest,
          readBody: readJsonBody,
          routesFor: createVoicePlaybackRoutesFor,
          releaseStream: (streamId) => {
            voicePlaybackRegistry.release(streamId);
          },
        })
      )
        return;
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/language") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.language.read") ||
          !profile.operationIds.includes("settings.language.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernLanguagePreferenceV1 = languagePreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernLanguagePreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/delivery") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.delivery.read") ||
          !profile.operationIds.includes("settings.delivery.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernDeliveryPreferenceV1 = deliveryPreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernDeliveryPreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      // The player's own addition to the Game companion's instructions. Same record, same
      // revision, same CAS as language and delivery; what differs is WHEN it lands, and that
      // difference lives in the runtime (it reads once at Game-session start), not here - this
      // route only stores what the player wrote.
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/game-prompt") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.game-prompt.read") ||
          !profile.operationIds.includes("settings.game-prompt.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernGamePromptAdditionV1 = gamePromptAddition(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernGamePromptAdditionV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/appearance") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.appearance.read") ||
          !profile.operationIds.includes("settings.appearance.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernAppearancePreferenceV1 = appearancePreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernAppearancePreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/brand-icon") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.brand-icon.read") ||
          !profile.operationIds.includes("settings.brand-icon.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernBrandIconPreferenceV1 = brandIconPreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernBrandIconPreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/embedding") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.embedding.read") ||
          !profile.operationIds.includes("settings.embedding.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernEmbeddingPreferenceV1 = embeddingPreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernEmbeddingPreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/memory-collection") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.memory-collection.read") ||
          !profile.operationIds.includes("settings.memory-collection.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernMemoryCollectionPreferenceV1 = memoryCollectionPreference(
          await playerPreferenceStore.read(),
        );
        if (!TavernBrowserValidatorsV1.TavernMemoryCollectionPreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/memory-curate") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.memory-curate.read") ||
          !profile.operationIds.includes("settings.memory-curate.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernMemoryCuratePreferenceV1 = memoryCuratePreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernMemoryCuratePreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      // The interface's own display language, stored in the same record and CASed on the same revision as
      // the companion language beside it. The two are separate fields and separate routes on purpose: this
      // route accepts only a catalogue the browser ships, while `settings.language` accepts any bounded tag.
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/ui-language") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.ui-language.read") ||
          !profile.operationIds.includes("settings.ui-language.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernUiLanguagePreferenceV1 = uiLanguagePreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernUiLanguagePreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      // One sampler value the player owns rather than a preset. Same record, same revision CAS: the field is a
      // settings write like every other group here, and what it changes reaches that surface's NEXT mount (the value
      // is spliced into `models.json` at construction, design tavern-preset-compatibility §5).
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/sampler") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.sampler.read") ||
          !profile.operationIds.includes("settings.sampler.read") ||
          playerPreferenceStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const preference: TavernSamplerPreferenceV1 = samplerPreference(await playerPreferenceStore.read());
        if (!TavernBrowserValidatorsV1.TavernSamplerPreferenceV1Schema.Check(preference))
          throw new Error("player_preference_store_unavailable");
        return sendJson(response, 200, preference);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/world-info") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        const session = admitRequest(request, origin);
        if (session === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("world-info.read") || worldInfoService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const worldInfo = await worldInfoService.read();
        if (!TavernBrowserValidatorsV1.WorldInfoStateV1Schema.Check(worldInfo))
          throw new Error("world_info_binding_service_unavailable");
        return sendJson(response, 200, worldInfo);
      }
      // World Info authoring: one managed library item addressed by an opaque handle
      // from the exact projection the browser read. The read carries its command in the
      // query (a GET has no body); the three mutations carry it as a body and answer with
      // the re-projected library state, so the caller re-renders from the Host's own
      // answer rather than from a local guess.
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/world-info/item") {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("world-info.detail") ||
          !profile.operationIds.includes("world-info.detail") ||
          worldInfoService === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const queryCommand = worldInfoItemQuery(url);
        if (queryCommand === null) return sendProblem(response, 400, "invalid_request");
        const item = await worldInfoService.detail(queryCommand);
        // The projection Handle was current, so a missing item is a genuine library fact:
        // the item was removed by another writer since the browser read the list.
        if (item === null) return sendProblem(response, 404, "world_info_not_found");
        if (!TavernBrowserValidatorsV1.WorldInfoItemV1Schema.Check(item))
          throw new Error("world_info_binding_service_unavailable");
        return sendJson(response, 200, item);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/world-info/export") {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("world-info.export") || worldInfoService?.exportLorebook === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const queryCommand = worldInfoItemQuery(url);
        if (queryCommand === null) return sendProblem(response, 400, "invalid_request");
        const exported = await worldInfoService.exportLorebook(queryCommand);
        if (!TavernBrowserValidatorsV1.WorldInfoExportV1Schema.Check(exported))
          throw new Error("world_info_binding_service_unavailable");
        return sendJson(response, 200, exported);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/draft") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        const session = admitRequest(request, origin);
        if (session === null) return sendProblem(response, 401, "unauthorized");
        const draft = await managementService.readDraft();
        if (!TavernBrowserValidatorsV1.BrowserDraftV1Schema.Check(draft))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, draft);
      }
      if (request.method === "PUT" && url.pathname === "/api/tavern/v1/draft") {
        if (!admitWrite(request, url, response, origin)) return;
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!draftSaveValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const draft = await managementService.saveDraft(body as SaveDraftCommandV1);
        if (!TavernBrowserValidatorsV1.BrowserDraftV1Schema.Check(draft))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, draft);
      }
      if (request.method === "DELETE" && url.pathname === "/api/tavern/v1/draft") {
        if (!admitWrite(request, url, response, origin)) return;
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!draftDiscardValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const draft = await managementService.discardDraft(body as DiscardDraftCommandV1);
        if (!TavernBrowserValidatorsV1.BrowserDraftV1Schema.Check(draft))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, draft);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/chat/export") {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("chat.export") || managementService?.exportChat === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const queryValue: Record<string, string> = {};
        const seen = new Set<string>();
        for (const [key, value] of url.searchParams) {
          if (seen.has(key) || key !== "chatHandle") return sendProblem(response, 400, "invalid_request");
          seen.add(key);
          queryValue[key] = value;
        }
        if (!chatExportQueryValidator.Check(queryValue)) return sendProblem(response, 400, "invalid_request");
        const exported = await managementService.exportChat({ chatHandle: queryValue.chatHandle! });
        if (!TavernBrowserValidatorsV1.ChatExportV1Schema.Check(exported))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, exported);
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/chat/import") {
        if (!admitWrite(request, url, response, origin)) return;
        if (!profile.routeIds.includes("chat.export") || chatImportService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const idempotencyKey = singleHeader(request.headers["idempotency-key"]);
        if (idempotencyKey === null || idempotencyKey === "") return sendProblem(response, 400, "invalid_request");
        const body = await readJsonBody(request, CHAT_EXPORT_JSONL_MAX_LENGTH * 3 + 65536);
        if (!isChatImportRequestV1(body)) return sendProblem(response, 400, "invalid_request");
        const result = await chatImportService.importChat(body, idempotencyKey);
        if (!isChatImportResultV1(result)) throw new Error("chat_import_service_unavailable");
        return sendJson(response, 201, result);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/profile/backup/export") {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("profile.backup.export") || profileBackupService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        if (url.search !== "") return sendProblem(response, 400, "invalid_request");
        const exported = await profileBackupService.export();
        if (!TavernBrowserValidatorsV1.ProfileBackupExportV1Schema.Check(exported))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, exported);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/presets") {
        // presets.read: the assembly's own reading of every preset the durable store holds. A pure
        // read, so no CSRF fact and no body; the store's state IS the answer, including an empty one.
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("presets.read") || presetAssemblyRead === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        if (url.search !== "") return sendProblem(response, 400, "invalid_request");
        const read = await presetAssemblyRead.read();
        // The contract's own schema, not a second check here: a readout the browser would refuse is a
        // failure of this Host, and it fails loudly rather than shipping a body the panel cannot draw.
        if (!TavernBrowserValidatorsV1.PresetAssemblyReadV1Schema.Check(read))
          throw new Error("preset_assembly_read_unavailable");
        return sendJson(response, 200, read);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/presets/export") {
        await servePresetExportRoute(request, url, response, origin, profile, admitRequest, presetManagementService);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/chats") {
        if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        const queryValue: Record<string, string | number> = {};
        const seen = new Set<string>();
        for (const [key, value] of url.searchParams) {
          if (seen.has(key) || (key !== "apiVersion" && key !== "state"))
            return sendProblem(response, 400, "invalid_request");
          seen.add(key);
          // Query parameters are strings on the wire; the contract keeps the
          // integer apiVersion literal, so the dispatcher parses it exactly.
          queryValue[key] = key === "apiVersion" ? Number(value) : value;
        }
        if (!listQueryValidator.Check(queryValue)) return sendProblem(response, 400, "invalid_request");
        const list = await managementService.listChats(queryValue as ChatListQueryV1);
        if (!TavernBrowserValidatorsV1.ChatListV1Schema.Check(list))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, list);
      }
      if (request.method === "PUT" && url.pathname === "/api/tavern/v1/chat/title") {
        if (!admitWrite(request, url, response, origin)) return;
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!renameRequestValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const result = await managementService.renameChatTitle(body as RenameChatTitleCommandV1);
        if (!TavernBrowserValidatorsV1.ChatTitleV1Schema.Check(result))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/memory") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("memory.read") || memoryService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const memory: MemoryReadV1 = await memoryService.read();
        if (!TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(memory))
          throw new Error("memory_read_service_unavailable");
        return sendJson(response, 200, memory);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/connection") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!connectionRouteAvailable(profile, "settings.connection.read", connectionService))
          return sendProblem(response, 404, "profile_operation_unavailable");
        return sendJson(response, 200, await connectionService!.read());
      }
      const connectionRoute = matchConnectionRoute(request.method, url.pathname);
      if (connectionRoute !== null) {
        if (!admitWrite(request, url, response, origin)) return;
        if (!connectionRouteAvailable(profile, connectionRoute.operationId, connectionService))
          return sendProblem(response, 404, "profile_operation_unavailable");
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        const connection = connectionService!;
        if (connectionRoute.operationId === "settings.connection.test") {
          if (!connectionRevisionValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const command = body as TavernConnectionRevisionCommandV1;
          return sendJson(response, 200, await connection.test(connectionRoute.connectionId, command.expectedRevision));
        }
        if (connectionRoute.operationId === "settings.connection.activate") {
          if (!connectionRevisionValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const command = body as TavernConnectionRevisionCommandV1;
          return sendJson(
            response,
            200,
            await connection.activate(connectionRoute.connectionId, command.expectedRevision),
          );
        }
        if (connectionRoute.operationId === "settings.connection.model") {
          if (!connectionModelValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          return sendJson(
            response,
            200,
            await connection.selectModel(connectionRoute.connectionId, body as TavernConnectionModelCommandV1),
          );
        }
        if (!connectionRevisionValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const command = body as TavernConnectionRevisionCommandV1;
        return sendJson(response, 200, await connection.remove(connectionRoute.connectionId, command.expectedRevision));
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/settings/profiles") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (
          !profile.routeIds.includes("settings.profiles.read") ||
          !profile.operationIds.includes("settings.profiles.read") ||
          modelProfileStore === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const [chat, game] = await Promise.all([modelProfileStore.read("chat"), modelProfileStore.read("game")]);
        const profiles = projectModelProfiles(chat, game);
        if (!TavernBrowserValidatorsV1.TavernModelProfilesV1Schema.Check(profiles))
          throw new Error("model_profile_store_unavailable");
        return sendJson(response, 200, profiles);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/companions") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("companion.list") || libraryService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const companions = await libraryService.listCompanions();
        const list: CompanionListV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          companions: companions.map((companion) =>
            Object.freeze({
              handle: companion.handle,
              name: companion.name,
              isCurrent: companion.isCurrent,
            }),
          ),
        });
        if (!TavernBrowserValidatorsV1.CompanionListV1Schema.Check(list))
          throw new Error("companion_list_service_unavailable");
        return sendJson(response, 200, list);
      }
      {
        const worldBookHandle = matchCompanionWorldBookRoute(request.method, url.pathname);
        if (worldBookHandle !== null) {
          // companion.worldbook.read / companion.worldbook.update: the companion's OWN
          // book, which is a different thing from the World Info library a conversation
          // attaches. The exact opaque handle the list projected resolves; any other
          // handle is answered by the bound service as null (404), so browser input can
          // never name another durable companion identity. A read is a same-origin
          // browser fetch; a rewrite is a CSRF-bound, revision-CASed write.
          if (request.method === "GET") {
            const worldBook = await readCompanionSubResource(
              request,
              url,
              response,
              origin,
              "companion.worldbook.read",
              companionWorldBookService,
              worldBookHandle,
            );
            if (worldBook === null) return;
            if (!TavernBrowserValidatorsV1.CompanionWorldBookV1Schema.Check(worldBook))
              throw new Error("companion_world_book_service_unavailable");
            return sendJson(response, 200, worldBook);
          }
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("companion.worldbook.update") ||
            !profile.operationIds.includes("companion.worldbook.update") ||
            companionWorldBookService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!updateCompanionWorldBookValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const worldBook = await companionWorldBookService.update(
            worldBookHandle,
            body as UpdateCompanionWorldBookCommandV1,
          );
          if (worldBook === null) return sendProblem(response, 404, "companion_not_found");
          if (!TavernBrowserValidatorsV1.CompanionWorldBookV1Schema.Check(worldBook))
            throw new Error("companion_world_book_service_unavailable");
          return sendJson(response, 200, worldBook);
        }
      }
      {
        const profileHandle = matchCompanionProfileRoute(request.method, url.pathname);
        if (profileHandle !== null) {
          // companion.profile.read: the read-only character inspector. The exact opaque
          // handle the roster projected resolves to THAT companion's own authored facts,
          // whoever she is; a handle this mount never handed out is answered by the bound
          // service as null (404), so browser input can never name a durable companion
          // identity. Nothing is written and no thread binding is consulted - this reads a
          // companion, not a Chat.
          const companionProfile = await readCompanionSubResource(
            request,
            url,
            response,
            origin,
            "companion.profile.read",
            companionProfileService,
            profileHandle,
          );
          if (companionProfile === null) return;
          if (!TavernBrowserValidatorsV1.CompanionProfileV1Schema.Check(companionProfile))
            throw new Error("companion_profile_service_unavailable");
          return sendJson(response, 200, companionProfile);
        }
      }
      {
        const cardHandle = matchCompanionCardExportRoute(request.method, url.pathname);
        if (cardHandle !== null) {
          // companion.card.export: one roster companion's own records projected into a
          // standard Tavern V3 card she can save and re-import, in the form the request
          // NAMES. The exact opaque handle the roster projected resolves to THAT companion,
          // whoever she is (an archived companion's work is extractable, or the export would
          // only ever reach the one in play); a handle this mount never handed out is answered
          // by the bound service as null (404). A read: a same-origin fetch with no CSRF
          // header, and nothing is written, so taking her work out can never change her.
          if (await hasRequestBody(request)) return sendProblem(response, 400, "invalid_request");
          const formats = url.searchParams.getAll("format");
          const cardFormat = formats[0];
          // The form is named, never inferred: exactly one `format` entry, and one of the two
          // the contract declares. Anything else - no format, an unknown value, a repeated
          // parameter, an extra one - is refused before dispatch, so the Host never guesses a
          // file's kind and never has to choose between two forms the caller asked for.
          if (url.searchParams.size !== 1 || formats.length !== 1 || (cardFormat !== "json" && cardFormat !== "png"))
            return sendProblem(response, 400, "invalid_request");
          if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
          if (!profile.routeIds.includes("companion.card.export") || companionCardExportService === undefined)
            return sendProblem(response, 404, "profile_operation_unavailable");
          const exported = await companionCardExportService.read(cardHandle, cardFormat);
          if (exported === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionCardExportV1 =
            exported.format === "png"
              ? Object.freeze({
                  apiVersion: TAVERN_BROWSER_API_VERSION,
                  format: "png",
                  spec: exported.spec,
                  fileName: exported.fileName,
                  cardFileBase64: Buffer.from(exported.cardFile).toString("base64"),
                })
              : Object.freeze({
                  apiVersion: TAVERN_BROWSER_API_VERSION,
                  format: "json",
                  spec: exported.spec,
                  fileName: exported.fileName,
                  card: exported.card,
                });
          if (!TavernBrowserValidatorsV1.CompanionCardExportV1Schema.Check(result))
            throw new Error("companion_card_export_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const avatarHandle = matchCompanionAvatarRoute(request.method, url.pathname);
        if (avatarHandle !== null) {
          // companion.avatar.update: the player's own picture for a roster companion.
          // The exact opaque handle the roster projected resolves to THAT companion,
          // whoever she is - the same addressing the inspector and the card export use -
          // because the roster and the inspector show every companion and an upload must
          // not require her to be the mounted one. A CSRF-bound write: it replaces the
          // file the runtime asset face serves at that handle's own URL, and answers the
          // digest of the bytes now on disk - the same value the face publishes as that
          // URL's ETag.
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("companion.avatar.update") ||
            !profile.operationIds.includes("companion.avatar.update") ||
            companionAvatarService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          // The reader caps the request at the avatar ceiling's own base64 envelope, so a
          // picture that could never be kept is refused while the body is being read
          // rather than after a whole one has been buffered and then measured.
          const body = await readJsonBody(request, MAX_COMPANION_AVATAR_UPLOAD_BODY_BYTES);
          if (!companionAvatarUploadValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const picture = decodeCanonicalBase64((body as CompanionAvatarUploadCommandV1).avatarBase64);
          // Base64 that is not canonical does not decode to the picture the player picked,
          // so it is refused rather than silently shortened - the same rule the card
          // import applies to the same spelling.
          if (picture === undefined) return sendProblem(response, 400, "invalid_request");
          const updated = await companionAvatarService.update(avatarHandle, picture);
          if (updated === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionAvatarV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            handle: avatarHandle,
            digest: updated.digest,
          });
          if (!TavernBrowserValidatorsV1.CompanionAvatarV1Schema.Check(result))
            throw new Error("companion_avatar_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const deleteHandle = matchCompanionDeleteRoute(request.method, url.pathname);
        if (deleteHandle !== null) {
          // companion.delete: one roster companion removed for good. The exact opaque handle
          // the roster projected resolves to THAT companion, and the command's
          // `expectedRevision` is the revision her own record had when the inspector read her
          // - so a stale screen is refused instead of deleting whoever is there now. The
          // companion in play is refused by name: her Chats ARE the mounted conversation.
          // Her conversations and Memory are deliberately not part of the deletion unit; see
          // `companion-deletion-service.ts` for what goes and what stays.
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("companion.delete") ||
            !profile.operationIds.includes("companion.delete") ||
            companionDeletionService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!companionDeleteValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const deleted = await companionDeletionService.delete(deleteHandle, body as DeleteCompanionCommandV1);
          if (deleted === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionDeletionV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            handle: deleted.handle,
          });
          if (!TavernBrowserValidatorsV1.CompanionDeletionV1Schema.Check(result))
            throw new Error("companion_deletion_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const activateHandle = matchCompanionActivateRoute(request.method, url.pathname);
        if (activateHandle !== null) {
          // companion.activate: record which companion this installation plays.
          //
          // The Host only RECORDS the choice. The companion in play is the deployment
          // identity's `companionId`, the semantic authority binds its database to that one
          // principal, and `desktop-tauri/src/companion_switch.rs` is that identity's
          // one authority - so the launcher parks the authority root that is in play, brings
          // the chosen companion's back, and replaces the record. Writing the identity here
          // would be a second authority over the same fact.
          //
          // A restart is genuinely required, and it is a real step rather than a wish: the
          // manifest is read at Host boot, so the surface can say "chosen for next launch" and
          // mean it.
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("companion.activate") ||
            !profile.operationIds.includes("companion.activate") ||
            companionActivationService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!companionActivateValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const recorded = await companionActivationService.activate(activateHandle, {
            // The Game read needs THIS request's authenticated session, which is why it is built
            // here rather than captured when the service was composed: the values are the ones
            // `admitRequest` just verified.
            ...(readGameState === undefined
              ? {}
              : {
                  readGameState: () =>
                    readGameState({ csrfToken: session.csrf, browserSessionExpiresAtMs: session.expiresAtMs }),
                }),
          });
          // Null is a handle this mount's roster never projected: nothing was recorded, so the
          // answer is not found rather than a success the player would read as a switch.
          if (recorded === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionActivationV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            handle: recorded.handle,
            status: recorded.status,
          });
          if (!TavernBrowserValidatorsV1.CompanionActivationV1Schema.Check(result))
            throw new Error("companion_activation_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const voiceHandle = matchCompanionVoiceRoute(request.method, url.pathname);
        if (voiceHandle !== null) {
          // The mounted companion's own performance directive. The exact opaque
          // handle the list projected resolves; any other handle is answered by
          // the bound service as null (404), so browser input can never name
          // another durable companion identity. A read is a same-origin browser
          // fetch; an edit or clear is a CSRF-bound, revision-CASed write.
          if (request.method === "GET") {
            const voice = await readCompanionSubResource(
              request,
              url,
              response,
              origin,
              "character.voice.read",
              companionVoiceService,
              voiceHandle,
            );
            if (voice === null) return;
            const result: CompanionVoiceV1 = Object.freeze({
              apiVersion: TAVERN_BROWSER_API_VERSION,
              profileRevision: voice.profileRevision,
              characterVoice: voice.characterVoice === null ? null : Object.freeze({ ...voice.characterVoice }),
            });
            if (!TavernBrowserValidatorsV1.CompanionVoiceV1Schema.Check(result))
              throw new Error("character_voice_service_unavailable");
            return sendJson(response, 200, result);
          }
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("character.voice.update") ||
            !profile.operationIds.includes("character.voice.update") ||
            companionVoiceService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!updateCompanionVoiceValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const command = body as UpdateCompanionVoiceCommandV1;
          const voice = await companionVoiceService.update(
            voiceHandle,
            "clear" in command
              ? { expectedProfileRevision: command.expectedProfileRevision, clear: true }
              : { expectedProfileRevision: command.expectedProfileRevision, text: command.text },
          );
          if (voice === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionVoiceV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            profileRevision: voice.profileRevision,
            characterVoice: voice.characterVoice === null ? null : Object.freeze({ ...voice.characterVoice }),
          });
          if (!TavernBrowserValidatorsV1.CompanionVoiceV1Schema.Check(result))
            throw new Error("character_voice_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const examplesHandle = matchCompanionExamplesRoute(request.method, url.pathname);
        if (examplesHandle !== null) {
          // The mounted companion's example dialogues - the few-shot rows that teach her register.
          // Same addressing and same CAS as the directive beside them: the exact opaque handle the
          // list projected resolves, any other handle is answered by the bound service as null
          // (404), a read is a same-origin browser fetch, and a save is a CSRF-bound write against
          // the profile revision the browser read.
          if (request.method === "GET") {
            const examples = await readCompanionSubResource(
              request,
              url,
              response,
              origin,
              "character.examples.read",
              companionExamplesService,
              examplesHandle,
            );
            if (examples === null) return;
            const result: CompanionExamplesV1 = Object.freeze({
              apiVersion: TAVERN_BROWSER_API_VERSION,
              profileRevision: examples.profileRevision,
              examples: examples.examples.map((example) => ({ user: example.user, companion: example.companion })),
            });
            if (!TavernBrowserValidatorsV1.CompanionExamplesV1Schema.Check(result))
              throw new Error("character_examples_service_unavailable");
            return sendJson(response, 200, result);
          }
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("character.examples.update") ||
            !profile.operationIds.includes("character.examples.update") ||
            companionExamplesService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!updateCompanionExamplesValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const saved = await companionExamplesService.update(examplesHandle, body as UpdateCompanionExamplesCommandV1);
          if (saved === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionExamplesV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            profileRevision: saved.profileRevision,
            examples: saved.examples.map((example) => ({ user: example.user, companion: example.companion })),
          });
          if (!TavernBrowserValidatorsV1.CompanionExamplesV1Schema.Check(result))
            throw new Error("character_examples_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const habitsHandle = matchCompanionHabitsRoute(request.method, url.pathname);
        if (habitsHandle !== null) {
          // The habits her card gave her - the rules the Mod's own scan honours - and the player's switches on them.
          // Addressing and CAS are the examples pair's: the exact opaque handle the list projected resolves, any other
          // handle is answered by the bound service as null (404), a read is a same-origin fetch, and a save is a
          // CSRF-bound write against the profile revision the browser read.
          if (request.method === "GET") {
            const habits = await readCompanionSubResource(
              request,
              url,
              response,
              origin,
              "character.habits.read",
              companionHabitsService,
              habitsHandle,
            );
            if (habits === null) return;
            const result: CompanionHabitsV1 = Object.freeze({
              apiVersion: TAVERN_BROWSER_API_VERSION,
              profileRevision: habits.profileRevision,
              items: habits.items.map((habit) => ({ id: habit.id, text: habit.text, disabled: habit.disabled })),
              staleDisabledIds: [...habits.staleDisabledIds],
            });
            if (!TavernBrowserValidatorsV1.CompanionHabitsV1Schema.Check(result))
              throw new Error("companion_habits_service_unavailable");
            return sendJson(response, 200, result);
          }
          if (url.search !== "") return sendProblem(response, 400, "invalid_request");
          if (!isSameOrigin(request, origin)) return sendProblem(response, 401, "unauthorized");
          const session = admitRequest(request, origin);
          if (session === null) return sendProblem(response, 401, "unauthorized");
          if (!tokensEqual(singleHeader(request.headers["x-csrf-token"]) ?? "", session.csrf))
            return sendProblem(response, 403, "csrf_failed");
          if (
            !profile.routeIds.includes("character.habits.update") ||
            !profile.operationIds.includes("character.habits.update") ||
            companionHabitsService === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!updateCompanionHabitsValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const saved = await companionHabitsService.update(habitsHandle, body as UpdateCompanionHabitsCommandV1);
          if (saved === null) return sendProblem(response, 404, "companion_not_found");
          const result: CompanionHabitsV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            profileRevision: saved.profileRevision,
            items: saved.items.map((habit) => ({ id: habit.id, text: habit.text, disabled: habit.disabled })),
            staleDisabledIds: [...saved.staleDisabledIds],
          });
          if (!TavernBrowserValidatorsV1.CompanionHabitsV1Schema.Check(result))
            throw new Error("companion_habits_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/companions") {
        if (!admitWrite(request, url, response, origin)) return;
        if (!profile.routeIds.includes("companion.create") || libraryService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!createCompanionValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const { name } = body as CreateCompanionCommandV1;
        if (newCompanionProvisioner === undefined) return sendProblem(response, 503, "runtime_unavailable");
        const provisioned = await newCompanionProvisioner.create(name);
        const result: CompanionDetailV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          name: provisioned.name,
        });
        if (!TavernBrowserValidatorsV1.CompanionDetailV1Schema.Check(result))
          throw new Error("companion_create_service_unavailable");
        return sendJson(response, 200, result);
      }
      {
        const importId = matchImportIdRoute(request.method, url.pathname);
        if (importId !== null) {
          // character.import.read: safe review data for the exact staged card.
          if (url.search !== "" || (await hasRequestBody(request)))
            return sendProblem(response, 400, "invalid_request");
          if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
          if (!profile.routeIds.includes("character.import.read"))
            return sendProblem(response, 404, "profile_operation_unavailable");
          const imported = await stCardImportService?.read(importId);
          if (imported === undefined) return sendProblem(response, 404, "profile_operation_unavailable");
          // `null` is an ordinary state - this import has not been reviewed yet. A
          // review record that exists and will not read back is not that state: it
          // reaches the boundary as the Host's own failure instead of reading as
          // "not reviewed".
          let review: Readonly<{
            artifact: Readonly<{ reviewedFields: readonly string[]; approvedAtMs: number }>;
          }> | null = null;
          try {
            review = (await stCardImportService?.readReview(importId)) ?? null;
          } catch (error) {
            if (!(error instanceof Error) || error.message !== "st_card_import_review_missing") throw error;
          }
          const result: StCardImportReadResultV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            importId,
            name: imported.candidate.artifact.name,
            candidateRevision: imported.candidate.artifact.revision,
            reviewed: review !== null,
            reviewedFields: review === null ? [] : [...review.artifact.reviewedFields],
            fields: imported.candidate.artifact.fields.map((field) =>
              Object.freeze({
                field: field.field,
                eligibility: field.eligibility,
                chars: field.text.length,
              }),
            ),
            dispositions: imported.report.artifact.dispositions.map((disposition) =>
              Object.freeze({
                field: disposition.field,
                classification: disposition.classification,
                reason: disposition.reason,
              }),
            ),
            ...(imported.report.artifact.losses === undefined
              ? {}
              : {
                  losses: imported.report.artifact.losses.map((loss) =>
                    Object.freeze({
                      field: loss.field,
                      reason: loss.reason,
                      count: loss.count,
                      ...(loss.omitted === undefined ? {} : { omitted: omittedLossRows(loss.omitted) }),
                      ...(loss.macros === undefined ? {} : { macros: macroLossRows(loss.macros) }),
                    }),
                  ),
                }),
          });
          if (!TavernBrowserValidatorsV1.StCardImportReadResultV1Schema.Check(result))
            throw new Error("character_import_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/imports") {
        // character.import.stage: the card body is the ONLY input the browser
        // sends. Host mints the opaque importId; the player never names it.
        if (!admitWrite(request, url, response, origin)) return;
        if (
          !profile.routeIds.includes("character.import.stage") ||
          stCardImportService === undefined ||
          confirmStCardImport === undefined
        )
          return sendProblem(response, 404, "profile_operation_unavailable");
        const body = await readJsonBody(request, MAX_ST_CARD_IMPORT_BODY_BYTES);
        if (!stageStCardImportValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const card = stageStCardImportInput(body as StageStCardImportCommandV1);
        // A base64 payload that is not canonical does not decode to the file the
        // player picked, so it is refused rather than silently shortened.
        if (card === undefined) return sendProblem(response, 400, "invalid_request");
        // The opaque handle the contract projects is a canonical base64url
        // token (`OpaqueHandle`, shared with every other Host handle); a
        // prefixed or UUID-shaped id fails the response schema's own check.
        const importId = randomBytes(24).toString("base64url");
        let staged;
        try {
          staged = await stCardImportService.import(importId, card);
        } catch (error) {
          // Invalid / rejected cards never persist and never get an importId beyond
          // this request; the player sees the decode problem directly. Only the
          // decoder's own refusal is about the file that was picked - a stage whose
          // write failed behind it keeps its own error and is not blamed on the card.
          if (error instanceof Error && error.message === "st_card_import_rejected")
            return sendProblem(response, 422, "st_card_import_rejected");
          throw error;
        }
        const result: StCardImportStageResultV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          importId,
          name: staged.candidate.artifact.name,
          candidateRevision: staged.candidate.artifact.revision,
          fields: staged.candidate.artifact.fields.map((field) =>
            Object.freeze({
              field: field.field,
              eligibility: field.eligibility,
              chars: field.text.length,
            }),
          ),
          dispositions: staged.report.artifact.dispositions.map((disposition) =>
            Object.freeze({
              field: disposition.field,
              classification: disposition.classification,
              reason: disposition.reason,
            }),
          ),
          ...(staged.report.artifact.losses === undefined
            ? {}
            : {
                losses: staged.report.artifact.losses.map((loss) =>
                  Object.freeze({
                    field: loss.field,
                    reason: loss.reason,
                    count: loss.count,
                    ...(loss.omitted === undefined ? {} : { omitted: omittedLossRows(loss.omitted) }),
                    ...(loss.macros === undefined ? {} : { macros: macroLossRows(loss.macros) }),
                  }),
                ),
              }),
        });
        if (!TavernBrowserValidatorsV1.StCardImportStageResultV1Schema.Check(result))
          throw new Error("character_import_service_unavailable");
        return sendJson(response, 200, result);
      }
      {
        const importReviewRoute = matchImportReviewRoute(request.method, url.pathname);
        if (importReviewRoute !== null) {
          // character.import.review: an explicit eligible-field review record.
          if (!admitWrite(request, url, response, origin)) return;
          if (
            !profile.routeIds.includes("character.import.review") ||
            stCardImportService === undefined ||
            confirmStCardImport === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!reviewStCardImportValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const command = body as ReviewStCardImportCommandV1;
          const review = await stCardImportService.recordReview(importReviewRoute, {
            reviewedFields: command.reviewedFields,
            approvedAtMs: command.approvedAtMs,
          });
          const result: StCardImportReviewResultV1 = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            importId: importReviewRoute,
            reviewedFields: [...review.artifact.reviewedFields],
            approvedAtMs: review.artifact.approvedAtMs,
          });
          if (!TavernBrowserValidatorsV1.StCardImportReviewResultV1Schema.Check(result))
            throw new Error("character_import_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      {
        const importConfirmRoute = matchImportConfirmRoute(request.method, url.pathname);
        if (importConfirmRoute !== null) {
          // character.import.confirm: provision the reviewed candidate. The
          // composition owns the runtime root/threads; the browser receives
          // only the safe confirmed name.
          if (!admitWrite(request, url, response, origin)) return;
          if (
            !profile.routeIds.includes("character.import.confirm") ||
            stCardImportService === undefined ||
            confirmStCardImport === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!confirmStCardImportValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const confirmed = await confirmStCardImport(importConfirmRoute);
          const result = Object.freeze({
            apiVersion: TAVERN_BROWSER_API_VERSION,
            name: confirmed.name,
          });
          if (!TavernBrowserValidatorsV1.StCardImportConfirmResultV1Schema.Check(result))
            throw new Error("character_import_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/import-history") {
        // character.import.history: the durable loss-report evidence for every
        // confirmed import. A read projection only; it can never change what an
        // import kept or dropped, and it never carries card body text.
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("character.import.history") || stCardImportHistoryService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const entries = await stCardImportHistoryService.list();
        const result: StCardImportHistoryV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          entries: entries.map((entry) =>
            Object.freeze({
              importId: entry.importId,
              occurredAtMs: entry.occurredAtMs,
              cardName: entry.cardName,
              counts: Object.freeze({
                accepted_typed: entry.counts.accepted_typed,
                preserved_opaque: entry.counts.preserved_opaque,
                dropped_unsupported: entry.counts.dropped_unsupported,
                rejected_invalid: entry.counts.rejected_invalid,
              }),
            }),
          ),
        });
        if (!TavernBrowserValidatorsV1.StCardImportHistoryV1Schema.Check(result))
          throw new Error("character_import_history_service_unavailable");
        return sendJson(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/persona") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("persona.read") || personaService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const persona = await personaService.read();
        const result: PersonaV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: persona !== null,
          revision: persona?.revision ?? null,
          name: persona?.name ?? null,
          description: persona?.description ?? null,
        });
        if (!TavernBrowserValidatorsV1.PersonaV1Schema.Check(result)) throw new Error("persona_service_unavailable");
        return sendJson(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/scenario") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("scenario.read") || scenarioService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const scenario = await scenarioService.read();
        const result: ScenarioV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: scenario !== null,
          revision: scenario?.revision ?? null,
          name: scenario?.name ?? null,
          description: scenario?.description ?? null,
          preview: scenario?.preview ?? null,
        });
        if (!TavernBrowserValidatorsV1.ScenarioV1Schema.Check(result)) throw new Error("scenario_service_unavailable");
        return sendJson(response, 200, result);
      }
      if (request.method === "GET" && url.pathname === "/api/tavern/v1/greeting") {
        if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
        if (admitRequest(request, origin) === null) return sendProblem(response, 401, "unauthorized");
        if (!profile.routeIds.includes("greeting.read") || greetingService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const greeting = await greetingService.read();
        const result: GreetingV1 = Object.freeze({
          apiVersion: TAVERN_BROWSER_API_VERSION,
          present: greeting !== null,
          revision: greeting?.revision ?? null,
          label: greeting?.label ?? null,
          variants: (greeting?.variants ?? []).map((variant) =>
            Object.freeze({ label: variant.label ?? null, text: variant.text }),
          ),
        });
        if (!TavernBrowserValidatorsV1.GreetingV1Schema.Check(result)) throw new Error("greeting_service_unavailable");
        return sendJson(response, 200, result);
      }
      // Branching the conversation from one message. The ONE route here that mints a durable Chat, which
      // is why the key is required rather than optional (`chat.create` tolerates a duplicate; a duplicated
      // half-conversation cannot be told apart from the one the player meant). The seam derives the new
      // Chat's identity from the key, so a replay lands on the Chat the first attempt created.
      if (request.method === "POST" && url.pathname === "/api/tavern/v1/chats/fork") {
        if (!admitWrite(request, url, response, origin)) return;
        if (!profile.routeIds.includes("chat.fork") || chatForkService === undefined)
          return sendProblem(response, 404, "profile_operation_unavailable");
        const idempotencyKey = singleHeader(request.headers["idempotency-key"]);
        if (idempotencyKey === null || idempotencyKey === "") return sendProblem(response, 400, "invalid_request");
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!forkChatValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
        const result = await chatForkService.fork(body as ForkChatCommandV1, idempotencyKey);
        if (!TavernBrowserValidatorsV1.ForkChatResultV1Schema.Check(result))
          throw new Error("chat_management_service_unavailable");
        return sendJson(response, 200, result);
      }
      {
        const retentionRoute = matchRetentionRoute(request.method, url.pathname);
        if (retentionRoute !== null) {
          if (!admitWrite(request, url, response, origin)) return;
          if (
            !profile.routeIds.includes(retentionRoute.operationId) ||
            !profile.operationIds.includes(retentionRoute.operationId) ||
            managementService?.transitionLifecycle === undefined
          )
            return sendProblem(response, 404, "profile_operation_unavailable");
          const body = await readJsonBody(request, MAX_BODY_BYTES);
          if (!chatRetentionValidator.Check(body)) return sendProblem(response, 400, "invalid_request");
          const wire = body as ChatRetentionCommandV1;
          const result = await managementService.transitionLifecycle(
            Object.freeze({
              apiVersion: wire.apiVersion,
              chatHandle: retentionRoute.chatHandle,
              expectedManagementRevision: wire.expectedManagementRevision,
              operation: retentionRoute.operation,
            }),
          );
          if (!TavernBrowserValidatorsV1.ChatRetentionResultV1Schema.Check(result))
            throw new Error("chat_management_service_unavailable");
          return sendJson(response, 200, result);
        }
      }
      return sendProblem(response, 404, "profile_operation_unavailable");
    } catch (error) {
      const { status, code } = problemFor(error);
      if (!response.writableEnded && !response.destroyed) {
        if (status === 413) {
          response.setHeader("Connection", "close");
          sendProblem(response, status, code, error);
          // The connection is closed only once the refusal is on the wire, and it is closed rather than reset.
          // `destroy()` here was both: it could run before the response was flushed, and a reset takes back
          // bytes the client has not read yet - an oversized body then looked like a server that died instead
          // of a request that was refused. `end()` flushes the queued response and half-closes; the rest of the
          // upload is drained by `readJsonBody`, so the peer is never answered with a reset.
          const closeConnection = () => {
            request.socket?.end();
          };
          if (response.writableFinished) {
            closeConnection();
          } else {
            response.once("finish", closeConnection);
            response.once("close", closeConnection);
          }
          return;
        }
        return sendProblem(response, status, code, error);
      }
    }
  };
  return Object.freeze({
    handle(request, response, origin) {
      const active = dispatch(request, response, origin);
      activeDispatches.add(active);
      void active.finally(() => activeDispatches.delete(active));
    },
    issueRenewalBootstrapToken,
    async close() {
      closePromise ??= (async () => {
        closed = true;
        await voicePlaybackRegistry.close();
        await Promise.allSettled([...activeDispatches]);
        browser = undefined;
        previousBrowser = undefined;
        previousBrowserGraceExpiresAtMs = 0;
        renewalBootstrapToken = undefined;
        consumedRenewalBootstrapToken = undefined;
        // The standalone mount is the owner of these services, so it drains
        // them last. The delegated mount does not own them: the presentation
        // admission that built them drains them itself, in reverse creation
        // order, once this handler has drained.
        if (delegatedAdmission === undefined) {
          await managementService.close();
          await memoryService?.close();
          // The connection service drains after the handler has drained, so no
          // admitted probe or mutation is still holding the credential path.
          await connectionService?.close();
          await voiceProviderService?.close();
          // The binding service's close is idempotent; the handler drain above
          // guarantees it runs only after admitted dispatches have settled.
          await worldInfoService?.close();
        }
      })();
      await closePromise;
    },
  });
}

/** Standalone management API listener, retained for API-level tests and diagnostics. */
export async function startTavernManagementDialogueWebServer(
  options: TavernManagementDialogueWebOptions,
): Promise<TavernManagementDialogueWebServer> {
  const handler = createTavernManagementDialogueWebRequestHandler(options);
  let closed = false;
  const server = createServer((request, response) => {
    const port = (server.address() as { port: number }).port;
    handler.handle(request, response, `http://${LOOPBACK_HOST}:${port}`);
  });
  const port = await listenLoopback(server);
  return Object.freeze({
    origin: `http://${LOOPBACK_HOST}:${port}`,
    closeAllConnections: () => server.closeAllConnections(),
    async close() {
      if (closed) return;
      closed = true;
      await closeListenerAfterDrain(server, [handler.close()]);
    },
  });
}

async function readProjectedSnapshot(
  facade: TavernManagementStateFacade,
  profile: ComposedTavernProfile,
  browser: AdmissionSession,
  memoryService?: MemoryManagementService,
  worldInfoService?: WorldInfoBindingManagementService,
): Promise<TavernStateSnapshotV1 | null> {
  const [state, memory] = await Promise.all([facade.read(), projectMemoryStateV1(profile, memoryService)]);
  // A World Info-capable profile always projects a validated World Info
  // state: the facade supplies it in production; handler-level stubs obtain
  // it from the bound service and it is re-validated before projection.
  let worldInfo: WorldInfoStateV1 | null = state.worldInfo;
  if (profile.routeIds.includes("world-info.read") && worldInfo === null && worldInfoService !== undefined) {
    worldInfo = toWorldInfoStateV1(await worldInfoService.read());
  }
  if (
    profile.routeIds.includes("world-info.read") &&
    (worldInfo === null || !TavernBrowserValidatorsV1.WorldInfoStateV1Schema.Check(worldInfo))
  )
    throw new Error("world_info_binding_service_unavailable");
  if (!profile.routeIds.includes("world-info.read") && worldInfo !== null)
    throw new Error("world_info_binding_service_unavailable");
  const snapshot = {
    apiVersion: 1,
    build: {
      browserContract: TAVERN_BROWSER_API_V1,
      profileId: profile.profileId,
    },
    csrfToken: browser.csrf,
    browserSession: { expiresAtMs: browser.expiresAtMs },
    operations: [...state.operations],
    navigation: profile.navigationItemIds.map((itemId) => navigationItem(itemId, memory.state.readAvailable)),
    selection: state.selection,
    chat: {
      companion: { name: state.companionDisplayName, handle: state.companionHandle },
      title: state.title,
      transcript: [...state.transcript],
      draft: projectSnapshotDraftV1(state.draft),
      turn: state.turn,
      worldInfo,
    },
    memory: memory.state,
    eventStream: null,
  } satisfies TavernStateSnapshotV1;
  if (!TavernBrowserValidatorsV1.TavernStateSnapshotV1Schema.Check(snapshot)) return null;
  return snapshot;
}

async function sendProjectedSnapshot(
  response: ServerResponse,
  facade: TavernManagementStateFacade,
  profile: ComposedTavernProfile,
  browser: AdmissionSession,
  memoryService?: MemoryManagementService,
  worldInfoService?: WorldInfoBindingManagementService,
): Promise<void> {
  const snapshot = await readProjectedSnapshot(facade, profile, browser, memoryService, worldInfoService);
  if (snapshot === null) return sendProblem(response, 409, "state_reconciliation_required");
  return sendJson(response, 200, snapshot);
}

function navigationItem(itemId: TavernBrowserNavigationItemIdV1, memoryReadAvailable: boolean) {
  if (itemId === "chat")
    return {
      itemId,
      labelKey: "tavern.nav.chat" as const,
      availability: "available" as const,
    };
  if (itemId === "characters")
    return {
      itemId,
      labelKey: "tavern.nav.characters" as const,
      availability: "available" as const,
    };
  // The Memory navigation item is projected only when the mounted profile
  // declares it AND the exact-bound read actually succeeded; it never claims
  // capability on false read availability.
  return {
    itemId,
    labelKey: "tavern.nav.memory" as const,
    availability: memoryReadAvailable ? ("available" as const) : ("unavailable" as const),
  };
}

/**
 * The canonical-group verdict for one management profile declaration: the exact
 * brand and identity, the navigation projection, and the route/operation slices
 * this dispatcher can serve. It is exported so a gate can hold the production
 * declaration against the canonical groups without mounting them; the mount is
 * its only production caller.
 */
export function managementProfileFitsCanonicalGroups(profile: ComposedTavernProfile): boolean {
  // Canonical WeakSet identity gate (same authority as the binding service
  // and state facade): an Object.freeze structural clone of a composed
  // profile has the exact management shape but is never branded by
  // composeTavernProfile, so this HTTP ingress rejects it before any dispatch
  // or injected-service use. The exact shape checks below still apply.
  if (!isComposedTavernProfile(profile)) return false;
  if (profile.profileId !== MANAGEMENT_PROFILE_ID || profile.releaseTier !== MANAGEMENT_RELEASE_TIER) return false;
  // A memory-capable profile must declare the Memory navigation item and the
  // inverse (Memory route but no Memory navigation) fails closed. The
  // Characters item is present on the current-facing profile; legacy profiles
  // that predate the Characters surface keep the old navigation shape.
  const withMemory = profile.routeIds.includes("memory.read");
  const navigationMatches =
    sameOrderedValues(
      profile.navigationItemIds,
      withMemory ? MANAGEMENT_NAVIGATION_ITEM_IDS_WITH_MEMORY : MANAGEMENT_NAVIGATION_ITEM_IDS_WITHOUT_MEMORY,
    ) ||
    sameOrderedValues(
      profile.navigationItemIds,
      withMemory
        ? MANAGEMENT_NAVIGATION_ITEM_IDS_LEGACY_WITH_MEMORY
        : MANAGEMENT_NAVIGATION_ITEM_IDS_LEGACY_WITHOUT_MEMORY,
    );
  if (!navigationMatches) return false;
  // The core surface and the extension groups are declared per profile revision. A
  // profile may declare any subset of the optional groups and only them: a partially
  // declared group is a capability it claims and the mounted dispatcher cannot serve,
  // and a route in no group is a route this surface never mounts. MEMBERSHIP is the
  // check - the ORDER of the declaration is not part of the capability, and requiring a
  // position is exactly what made `settings.sampler.*` unreachable: the group was
  // appended last BELOW while the production declaration named it beside the other
  // settings groups, so provisioning refused a profile that declared exactly the groups
  // this dispatcher serves and the whole management surface failed to mount. A slot in
  // an array is not a fact about a capability; see `isCanonicalGroupSelection`.
  const coreRoutes = withMemory
    ? profile.operationIds.includes("memory.mutate")
      ? MANAGEMENT_ROUTE_IDS
      : MANAGEMENT_ROUTE_IDS.filter((routeId) => routeId !== "memory.mutate")
    : MANAGEMENT_ROUTE_IDS_WITHOUT_MEMORY;
  const coreOperations = profile.operationIds.includes("memory.mutate")
    ? MANAGEMENT_OPERATION_IDS_WITH_MEMORY
    : MANAGEMENT_OPERATION_IDS_WITHOUT_MEMORY;
  const routeGroups = [
    coreRoutes,
    MANAGEMENT_VOICE_DEVICES,
    MANAGEMENT_VOICE_PROVIDER_ROUTES,
    MANAGEMENT_VOICE_PLAYBACK_ROUTES,
    MANAGEMENT_LANGUAGE_ROUTES,
    MANAGEMENT_DELIVERY_ROUTES,
    MANAGEMENT_GAME_PROMPT_ROUTES,
    MANAGEMENT_APPEARANCE_ROUTES,
    MANAGEMENT_BRAND_ICON_ROUTES,
    MANAGEMENT_EMBEDDING_ROUTES,
    MANAGEMENT_MEMORY_COLLECTION_ROUTES,
    MANAGEMENT_MEMORY_CURATE_ROUTES,
    MANAGEMENT_UI_LANGUAGE_ROUTES,
    MANAGEMENT_CONNECTION_ROUTES,
    MANAGEMENT_MODEL_PROFILE_ROUTES,
    MANAGEMENT_P9_ROUTES,
    MANAGEMENT_CHARACTER_VOICE_ROUTES,
    MANAGEMENT_CHARACTER_EXAMPLES_ROUTES,
    MANAGEMENT_CHARACTER_HABITS_ROUTES,
    MANAGEMENT_IMPORT_ROUTES,
    MANAGEMENT_CHAT_OPENING_ROUTES,
    MANAGEMENT_CHAT_CREATE_ROUTES,
    MANAGEMENT_CHAT_SELECT_ROUTES,
    MANAGEMENT_CHAT_FORK_ROUTES,
    MANAGEMENT_WORLD_INFO_AUTHORING_ROUTES,
    MANAGEMENT_COMPANION_PROFILE_ROUTES,
    MANAGEMENT_COMPANION_CARD_EXPORT_ROUTES,
    MANAGEMENT_COMPANION_AVATAR_ROUTES,
    MANAGEMENT_COMPANION_DELETE_ROUTES,
    MANAGEMENT_COMPANION_ACTIVATE_ROUTES,
    MANAGEMENT_WORLD_INFO_IMPORT_ROUTES,
    MANAGEMENT_WORLD_INFO_EXPORT_ROUTES,
    MANAGEMENT_CHAT_EXPORT_ROUTES,
    MANAGEMENT_PROFILE_BACKUP_ROUTES,
    MANAGEMENT_PRESET_ROUTES,
    MANAGEMENT_PRESET_MANAGEMENT_ROUTES,
    MANAGEMENT_SAMPLER_ROUTES,
  ] as const;
  const operationGroups = [
    coreOperations,
    MANAGEMENT_VOICE_DEVICES,
    MANAGEMENT_VOICE_PROVIDER_ROUTES,
    MANAGEMENT_VOICE_PLAYBACK_ROUTES,
    MANAGEMENT_LANGUAGE_ROUTES,
    MANAGEMENT_DELIVERY_ROUTES,
    MANAGEMENT_GAME_PROMPT_ROUTES,
    MANAGEMENT_APPEARANCE_ROUTES,
    MANAGEMENT_BRAND_ICON_ROUTES,
    MANAGEMENT_EMBEDDING_ROUTES,
    MANAGEMENT_MEMORY_COLLECTION_ROUTES,
    MANAGEMENT_MEMORY_CURATE_ROUTES,
    MANAGEMENT_UI_LANGUAGE_ROUTES,
    MANAGEMENT_CONNECTION_ROUTES,
    MANAGEMENT_MODEL_PROFILE_ROUTES,
    MANAGEMENT_P9_ROUTES,
    MANAGEMENT_CHARACTER_VOICE_ROUTES,
    MANAGEMENT_CHARACTER_EXAMPLES_ROUTES,
    MANAGEMENT_CHARACTER_HABITS_ROUTES,
    MANAGEMENT_IMPORT_ROUTES,
    MANAGEMENT_CHAT_OPENING_ROUTES,
    MANAGEMENT_CHAT_CREATE_ROUTES,
    MANAGEMENT_CHAT_SELECT_ROUTES,
    MANAGEMENT_WORLD_INFO_AUTHORING_ROUTES,
    MANAGEMENT_COMPANION_PROFILE_ROUTES,
    MANAGEMENT_COMPANION_CARD_EXPORT_ROUTES,
    MANAGEMENT_COMPANION_AVATAR_ROUTES,
    MANAGEMENT_COMPANION_DELETE_ROUTES,
    MANAGEMENT_COMPANION_ACTIVATE_ROUTES,
    MANAGEMENT_SAMPLER_ROUTES,
  ] as const;
  if (!isCanonicalGroupSelection(profile.routeIds, routeGroups, coreRoutes)) return false;
  if (!isCanonicalGroupSelection(profile.operationIds, operationGroups, coreOperations)) return false;
  // Every operation must be backed by its own route: a profile cannot advertise
  // an operation the mounted dispatcher would refuse to serve.
  return profile.operationIds.every((operationId) => profile.routeIds.includes(operationId));
}

function assertManagementProfile(profile: ComposedTavernProfile): void {
  if (!managementProfileFitsCanonicalGroups(profile))
    throw new Error("tavern_management_profile_operation_unavailable");
}

/**
 * True when `values` is the required core group plus any subset of the optional groups,
 * every declared group whole, and no member outside a group.
 *
 * MEMBERSHIP, not order, and the distinction is the fix for a real outage. Two hand-ordered
 * lists had to agree for a profile to mount - the group array in this module and the
 * production declaration in `desktop-presentation-admission-owner.ts` - and they stopped
 * agreeing the moment a group was appended to one and named in the middle of the other: the
 * mount threw `tavern_management_profile_operation_unavailable` at provisioning, so the
 * management surface was unreachable while every focused suite stayed green. Sorting the
 * groups by some authority would only relocate the agreement every future addendum has to
 * make, and the contract's own route table is not that authority either (it groups routes by
 * feature island, not by this surface's slices). What a profile declares here is a SET of
 * groups this dispatcher serves, so a set is what this compares - and a route that belongs to
 * two groups is refused, because then "this group is declared" would be ambiguous.
 */
function isCanonicalGroupSelection(
  values: readonly string[],
  groups: readonly (readonly string[])[],
  required: readonly string[],
): boolean {
  const declared = new Set(values);
  if (declared.size !== values.length) return false;
  const covered = new Set<string>();
  for (const group of groups) {
    const present = group === required || group.some((entry) => declared.has(entry));
    if (!present) continue;
    if (!group.every((entry) => declared.has(entry))) return false;
    for (const entry of group) {
      if (covered.has(entry)) return false;
      covered.add(entry);
    }
  }
  return covered.size === declared.size && [...declared].every((entry) => covered.has(entry));
}

/**
 * One connection sub-route: `/settings/connections/:connectionId/<operation>`.
 * The handle is matched as exactly one opaque path segment in the shape the
 * contract declares for it (`ConnectionPath`), so a handle the contract calls
 * legal reaches the handler, which fails closed on any record the player's
 * session never received.
 */
const CONNECTION_SUBROUTES = Object.freeze([
  Object.freeze({ operationId: "settings.connection.test", suffix: "test" as const, method: "POST" as const }),
  Object.freeze({ operationId: "settings.connection.activate", suffix: "activate" as const, method: "POST" as const }),
  Object.freeze({ operationId: "settings.connection.model", suffix: "model" as const, method: "POST" as const }),
  Object.freeze({ operationId: "settings.connection.remove", suffix: "" as const, method: "DELETE" as const }),
]);

function matchConnectionRoute(
  method: string | undefined,
  pathname: string,
): Readonly<{ operationId: string; connectionId: string }> | null {
  const match = /^\/api\/tavern\/v1\/settings\/connections\/([A-Za-z0-9_-]{22,128})(?:\/([a-z]+))?$/.exec(pathname);
  if (match === null) return null;
  const connectionId = match[1]!;
  const suffix = match[2] ?? "";
  const route = CONNECTION_SUBROUTES.find((entry) => entry.suffix === suffix && entry.method === method);
  return route === null || route === undefined ? null : Object.freeze({ operationId: route.operationId, connectionId });
}

/** Chat lifecycle retention subroutes: archive / restore / trash on an exact handle. */
const RETENTION_SUBROUTES = [
  Object.freeze({ operationId: "chat.archive" as const, suffix: "archive", method: "POST" as const }),
  Object.freeze({ operationId: "chat.restore" as const, suffix: "restore", method: "POST" as const }),
  Object.freeze({ operationId: "chat.trash" as const, suffix: "trash", method: "POST" as const }),
];

function matchRetentionRoute(
  method: string | undefined,
  pathname: string,
): Readonly<{
  operationId: ChatRetentionOperationId;
  chatHandle: string;
  operation: "archive" | "restore" | "trash";
}> | null {
  const match = /^\/api\/tavern\/v1\/chats\/([A-Za-z0-9_-]{22,128})\/(archive|restore|trash)$/.exec(pathname);
  if (match === null) return null;
  const route = RETENTION_SUBROUTES.find((entry) => entry.suffix === match[2] && entry.method === method);
  return route === undefined
    ? null
    : Object.freeze({
        operationId: route.operationId,
        chatHandle: match[1]!,
        operation: match[2] as "archive" | "restore" | "trash",
      });
}

/** character.voice.read / character.voice.update: the mounted companion's directive. */
function matchCompanionVoiceRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET" && method !== "PUT") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/voice$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** character.examples.read / character.examples.update: the mounted companion's few-shot rows. */
function matchCompanionExamplesRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET" && method !== "PUT") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/examples$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** character.habits.read / character.habits.update: the habits her card gave her, and the player's switches. */
function matchCompanionHabitsRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET" && method !== "PUT") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/habits$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.worldbook.read / update: the mounted companion's OWN world book (not the World Info library). */
function matchCompanionWorldBookRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET" && method !== "PUT") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/worldbook$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.profile.read: one roster companion's own authored facts, read-only. */
function matchCompanionProfileRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/profile$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.card.export: one roster companion's own records as a standard Tavern V3 card. */
function matchCompanionCardExportRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/card$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.avatar.update: one roster companion's picture, replaced by the player. */
function matchCompanionAvatarRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "PUT") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/avatar$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.delete: one roster companion removed for good, by her own recorded handle. */
function matchCompanionDeleteRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "DELETE") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** companion.activate: record which companion this installation plays, by her recorded handle. */
function matchCompanionActivateRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "POST") return null;
  const match = /^\/api\/tavern\/v1\/companions\/([A-Za-z0-9_-]{22,128})\/activate$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** character.import.read: GET the staged candidate's safe review data. */
function matchImportIdRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "GET") return null;
  const match = /^\/api\/tavern\/v1\/imports\/([A-Za-z0-9_-]{22,128})$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** character.import.review: POST an explicit eligible-field review record. */
function matchImportReviewRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "POST") return null;
  const match = /^\/api\/tavern\/v1\/imports\/([A-Za-z0-9_-]{22,128})\/review$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/** character.import.confirm: POST the reviewed candidate for provisioning. */
function matchImportConfirmRoute(method: string | undefined, pathname: string): string | null {
  if (method !== "POST") return null;
  const match = /^\/api\/tavern\/v1\/imports\/([A-Za-z0-9_-]{22,128})\/confirm$/.exec(pathname);
  return match === null ? null : match[1]!;
}

/**
 * A connection route is mounted only when the mounted profile declares both the
 * route and its operation and the exact Host service backs it. The inverse
 * (profile advertises, service absent) already fails closed at composition.
 */
function connectionRouteAvailable(
  profile: ComposedTavernProfile,
  operationId: string,
  service: TavernConnectionService | undefined,
): boolean {
  const routeIds: readonly string[] = profile.routeIds;
  const operationIds: readonly string[] = profile.operationIds;
  return service !== undefined && routeIds.includes(operationId) && operationIds.includes(operationId);
}

/**
 * The Voice field group of the one player preference record. The record itself
 * also carries the language field group, so every response is an exact
 * projection of the frozen v1 shape rather than the whole record.
 */
function voicePreference(preference: PlayerPreference): TavernVoicePreferenceV1 {
  return {
    revision: preference.revision,
    disclosureVersion: preference.disclosureVersion,
    consent: preference.consent,
    decidedAtMs: preference.decidedAtMs,
    outputDevice: preference.outputDevice,
    inputDevice: preference.inputDevice ?? null,
    micDisclosureVersion: preference.micDisclosureVersion ?? null,
    micConsent: preference.micConsent ?? "undecided",
    micDecidedAtMs: preference.micDecidedAtMs ?? null,
    persona: preference.persona,
    pttHotkey: preference.pttHotkey ?? null,
    transcriptDeliveryMode: preference.transcriptDeliveryMode ?? DEFAULT_TRANSCRIPT_DELIVERY_MODE,
    vadMode: preference.vadMode ?? DEFAULT_VAD_MODE,
    vadSensitivity: preference.vadSensitivity ?? DEFAULT_VAD_SENSITIVITY,
    vadHangoverMs: preference.vadHangoverMs ?? DEFAULT_VAD_HANGOVER_MS,
    bargeInEnabled: preference.bargeInEnabled ?? DEFAULT_BARGE_IN_ENABLED,
    bargeInSensitivity: preference.bargeInSensitivity ?? DEFAULT_BARGE_IN_SENSITIVITY,
    asrLocale: preference.asrLocale ?? null,
    outputVolume: preference.outputVolume ?? DEFAULT_OUTPUT_VOLUME,
    speechSpeed: preference.speechSpeed ?? DEFAULT_SPEECH_SPEED,
    speechPitch: preference.speechPitch ?? DEFAULT_SPEECH_PITCH,
    stripActionBeats: preference.stripActionBeats ?? DEFAULT_STRIP_ACTION_BEATS,
    gameSurfaceTtsEnabled: preference.gameSurfaceTtsEnabled ?? DEFAULT_GAME_SURFACE_TTS_ENABLED,
  };
}

/** The language field group of the one player preference record. */
function languagePreference(preference: PlayerPreference): TavernLanguagePreferenceV1 {
  return { revision: preference.revision, locale: preference.locale };
}

/** The delivery field group of the one player preference record. */
function deliveryPreference(preference: PlayerPreference): TavernDeliveryPreferenceV1 {
  return { revision: preference.revision, paced: preference.paced };
}

/** The sampler-temperature field group of the one player preference record. */
function samplerPreference(preference: PlayerPreference): TavernSamplerPreferenceV1 {
  // `?? null` for the same reason the addition reads `?? ""`: the store always sets it, and a fixture that does not
  // care about this setting must not have to learn it.
  return { revision: preference.revision, temperature: preference.samplingTemperature ?? null };
}

/** The Game-prompt-addition field group of the one player preference record. */
function gamePromptAddition(preference: PlayerPreference): TavernGamePromptAdditionV1 {
  // `?? ""` here rather than a required field on `PlayerPreference`: the store always sets it, and a fixture that
  // does not care about this setting must not have to learn it (eleven did, when the field was required).
  return { revision: preference.revision, addition: preference.gamePromptAddition ?? "" };
}

/** The appearance field group of the one player preference record. */
function appearancePreference(preference: PlayerPreference): TavernAppearancePreferenceV1 {
  // `?? "system"` for the same reason the addition reads `?? ""`: the store always sets it, and a fixture that does
  // not care about the appearance must not have to learn it.
  return { revision: preference.revision, appearance: preference.appearance ?? "system" };
}

/** The GameBuddy brand icon field group of the one player preference record. */
function brandIconPreference(preference: PlayerPreference): TavernBrandIconPreferenceV1 {
  return {
    revision: preference.revision,
    brandIconVariant: preference.brandIconVariant ?? DEFAULT_BRAND_ICON_VARIANT,
  };
}

function embeddingPreference(preference: PlayerPreference): TavernEmbeddingPreferenceV1 {
  return { revision: preference.revision, enabled: preference.localEmbeddingEnabled ?? true };
}

function memoryCollectionPreference(preference: PlayerPreference): TavernMemoryCollectionPreferenceV1 {
  return {
    revision: preference.revision,
    consent: preference.memoryCollectionConsent ?? "accepted",
    decidedAtMs: preference.memoryCollectionDecidedAtMs ?? null,
  };
}

function memoryCuratePreference(preference: PlayerPreference): TavernMemoryCuratePreferenceV1 {
  return { revision: preference.revision, autoEnabled: preference.autoCurateMemories ?? false };
}

/** The interface-language field group of the one player preference record. */
function uiLanguagePreference(preference: PlayerPreference): TavernUiLanguagePreferenceV1 {
  // `?? null` for the same reason the sibling projections above default: the store always sets it, and a fixture that
  // does not care about this setting must not have to learn it. `null` is the record's own "never chosen".
  return { revision: preference.revision, locale: preference.uiLocale ?? null };
}

/**
 * The player-readable model-profile projection (design/28 §2.3): the exact
 * values the player saved for each surface, plus the shipped catalog offered as
 * guidance. The guidance list is derived from the one provider catalog and
 * never limits what a profile may hold — the store accepts any bounded model id.
 */
function projectModelProfiles(
  chat: TavernModelProfileProjection,
  game: TavernModelProfileProjection,
): TavernModelProfilesV1 {
  return {
    apiVersion: TAVERN_BROWSER_API_VERSION,
    chat: { revision: chat.revision, thinkingLevel: chat.thinkingLevel },
    game: { revision: game.revision, thinkingLevel: game.thinkingLevel },
    recommendedModels: playerOfferedProviders().flatMap((provider) =>
      provider.allowedPlayerModels.map((model) => ({
        providerId: provider.providerId,
        providerLabel: provider.label,
        modelId: model.modelId,
        modelLabel: model.modelLabel,
        allowedThinkingLevels: [...model.allowedThinkingLevels],
        defaultThinkingLevel: model.defaultThinkingLevel,
      })),
    ),
  };
}

function assertPresetComposition(
  profile: ComposedTavernProfile,
  presetAssemblyRead: PresetAssemblyRead | undefined,
  presetManagementService: TavernPresetManagementService | undefined,
): void {
  if (profile.routeIds.includes("presets.read") && presetAssemblyRead === undefined)
    throw new Error("tavern_management_composition_unavailable");
  for (const routeId of MANAGEMENT_PRESET_MANAGEMENT_ROUTES) {
    if (profile.routeIds.includes(routeId) && presetManagementService === undefined)
      throw new Error("tavern_management_composition_unavailable");
  }
}

async function servePresetExportRoute(
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
  origin: string,
  profile: ComposedTavernProfile,
  admitRequest: (request: IncomingMessage, origin: string) => unknown,
  presetManagementService: TavernPresetManagementService | undefined,
): Promise<void> {
  if (await hasRequestBody(request)) {
    sendProblem(response, 400, "invalid_request");
    return;
  }
  if (admitRequest(request, origin) === null) {
    sendProblem(response, 401, "unauthorized");
    return;
  }
  if (!profile.routeIds.includes("presets.export") || presetManagementService === undefined) {
    sendProblem(response, 404, "profile_operation_unavailable");
    return;
  }
  const queryValue: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || key !== "presetId") {
      sendProblem(response, 400, "invalid_request");
      return;
    }
    seen.add(key);
    queryValue[key] = value;
  }
  if (!presetExportQueryValidator.Check(queryValue)) {
    sendProblem(response, 400, "invalid_request");
    return;
  }
  const exported = await presetManagementService.exportPreset({ presetId: queryValue.presetId! });
  if (!TavernBrowserValidatorsV1.PresetExportV1Schema.Check(exported))
    throw new Error("preset_assembly_read_unavailable");
  sendJson(response, 200, exported);
}

const EXACT_PROBLEM_MAP: ReadonlyMap<string, Readonly<{ status: number; code: ProblemCode }>> = new Map([
  ["payload_too_large", { status: 413, code: "payload_too_large" }],
  ["invalid_request", { status: 400, code: "invalid_request" }],
  ["invalid_interchange_jsonl", { status: 400, code: "invalid_request" }],
  ["chat_import_empty", { status: 400, code: "invalid_request" }],
  ["chat_import_too_large", { status: 413, code: "payload_too_large" }],
  ["chat_import_unavailable", { status: 503, code: "runtime_unavailable" }],
  ["chat_import_service_unavailable", { status: 503, code: "runtime_unavailable" }],
  ["invalid_preset_id", { status: 400, code: "invalid_request" }],
  ["invalid_preset_request", { status: 400, code: "invalid_request" }],
  ["invalid_preset_binding", { status: 400, code: "invalid_request" }],
  ["preset_assembly_read_unavailable", { status: 503, code: "runtime_unavailable" }],
]);

const PREFIX_PROBLEM_TABLE: readonly Readonly<[string, number, ProblemCode]>[] = [
  ["preset_document_not_an_object:", 400, "authored_content_invalid"],
  ["preset_prompts_not_an_array:", 400, "authored_content_invalid"],
  ["preset_name_over_ceiling:", 400, "authored_content_invalid"],
  ["preset_prompt_entry_not_an_object:", 400, "authored_content_invalid"],
  ["preset_prompt_entry_missing_identifier:", 400, "authored_content_invalid"],
  ["preset_already_imported:", 409, "draft_conflict"],
  ["preset_not_found:", 404, "state_reconciliation_required"],
  ["preset_prompt_not_found:", 404, "state_reconciliation_required"],
];

function lookupMappedProblem(message: string): Readonly<{ status: number; code: ProblemCode }> | undefined {
  const exact = EXACT_PROBLEM_MAP.get(message);
  if (exact !== undefined) return exact;
  for (const [prefix, status, code] of PREFIX_PROBLEM_TABLE) {
    if (message.startsWith(prefix)) return { status, code };
  }
  return undefined;
}

function assertVoiceProviderRoutesConfigured(
  profile: ComposedTavernProfile,
  voiceProviderService: VoiceProviderService | undefined,
): void {
  if (!profile.routeIds.some((routeId) => (MANAGEMENT_VOICE_PROVIDER_ROUTES as readonly string[]).includes(routeId)))
    return;
  if (voiceProviderService === undefined) throw new Error("tavern_management_composition_unavailable");
  for (const routeId of MANAGEMENT_VOICE_PROVIDER_ROUTES) {
    if (profile.routeIds.includes(routeId) && !profile.operationIds.includes(routeId))
      throw new Error("tavern_management_composition_unavailable");
  }
}

async function handleVoiceProviderRead(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  origin: string,
  profile: ComposedTavernProfile,
  voiceProviderService: VoiceProviderService | undefined,
  admit: (request: IncomingMessage, origin: string) => unknown,
): Promise<void> {
  if (url.search !== "" || (await hasRequestBody(request))) return sendProblem(response, 400, "invalid_request");
  if (admit(request, origin) === null) return sendProblem(response, 401, "unauthorized");
  if (
    !profile.routeIds.includes("settings.voice.providers.read") ||
    !profile.operationIds.includes("settings.voice.providers.read") ||
    voiceProviderService === undefined
  )
    return sendProblem(response, 404, "profile_operation_unavailable");
  const state: TavernVoiceProviderStateV1 = await voiceProviderService.read();
  if (!TavernBrowserValidatorsV1.TavernVoiceProviderStateV1Schema.Check(state))
    throw new Error("voice_provider_service_unavailable");
  sendJson(response, 200, state);
}

function settingsProblemFor(
  error: unknown,
  message: string,
): Readonly<{ status: number; code: ProblemCode }> | undefined {
  if (error instanceof ModelProfileRevisionConflict) return { status: 409, code: "settings_revision_conflict" };
  if (message === "invalid_model_profile_update") return { status: 400, code: "invalid_request" };
  if (message === "invalid_model_profile_store" || message === "model_profile_readback_mismatch")
    return { status: 503, code: "storage_unavailable" };
  if (message === "model_profile_store_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (error instanceof PlayerPreferenceRevisionConflict) return { status: 409, code: "settings_revision_conflict" };
  if (message === "invalid_player_preference_update") return { status: 400, code: "invalid_request" };
  if (message === "player_preference_store_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (message === "dialogue_busy") return { status: 409, code: "dialogue_busy" };
  if (message === "connection_limit_reached") return { status: 409, code: "connection_limit_reached" };
  if (error instanceof TavernConnectionRevisionConflict) return { status: 409, code: "connection_conflict" };
  if (error instanceof VoiceProviderRevisionConflict) return { status: 409, code: "settings_revision_conflict" };
  if (message === "invalid_endpoint" || message === "invalid_api_key" || message === "invalid_voice_provider_update")
    return { status: 400, code: "invalid_request" };
  if (message === "voice_provider_service_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (
    message === "invalid_voice_provider_store" ||
    message === "invalid_voice_provider_keys" ||
    message === "voice_provider_readback_mismatch"
  )
    return { status: 503, code: "storage_unavailable" };
  return undefined;
}

function problemFor(error: unknown): Readonly<{ status: number; code: ProblemCode }> {
  const message = error instanceof Error ? error.message : "";
  const mapped = lookupMappedProblem(message);
  if (mapped !== undefined) return mapped;
  if (message === "chat_management_selection_conflict") return { status: 409, code: "selection_conflict" };
  // Chat management (rename/archive/restore/trash) names a target by its own handle now, so a
  // handle that names no Chat of this partition is the bounded, player-actionable 404 a missing
  // target deserves - not a 409 selection conflict about a selection the request never made.
  if (message === "chat_not_found") return { status: 404, code: "chat_not_found" };
  if (message === "chat_management_revision_conflict") return { status: 409, code: "draft_conflict" };
  // Branching a conversation: each refusal is the point the player asked about. The row is gone from this
  // Chat, the Chat is mid-answer, or the point IS the retained opening (a branch of it would be a second
  // Chat with one message and no turn). A key that already minted a different branch is a conflict rather
  // than a second Chat.
  if (message === "chat_fork_target_not_found") return { status: 404, code: "chat_fork_target_not_found" };
  if (message === "chat_fork_turn_active") return { status: 409, code: "chat_fork_turn_active" };
  if (message === "chat_fork_opening_retained") return { status: 409, code: "chat_fork_opening_retained" };
  if (message === "idempotency_conflict") return { status: 409, code: "idempotency_conflict" };
  if (message === "chat_fork_unavailable") return { status: 503, code: "storage_unavailable" };
  // The companion directive is CASed on the exact profile revision the browser read;
  // a stale edit is a bounded, player-actionable refusal rather than a lost write.
  if (message === "character_voice_conflict") return { status: 409, code: "character_voice_conflict" };
  // Her example dialogues are the same durable profile field over: the set is CASed on the
  // revision the browser read, and a stale save reads as the ordinary stale edit.
  if (message === "character_examples_conflict") return { status: 409, code: "character_examples_conflict" };
  // Her habit switches are the same durable profile field over: CASed on the revision the browser read, so a stale
  // save reads as the ordinary stale edit rather than a lost write.
  if (message === "companion_habits_conflict") return { status: 409, code: "companion_habits_conflict" };
  if (message === "companion_habits_binding_unavailable") return { status: 503, code: "storage_unavailable" };
  if (message === "character_examples_binding_unavailable") return { status: 503, code: "storage_unavailable" };
  // The save carries the profile revision to the Chats that pin it, and a Chat of this companion is
  // answering right now. The accepted turn's plan pins the same triple and is write-once, so the
  // refusal says to save again once the reply finishes rather than rewriting the turn's evidence.
  if (message === "chat_profile_binding_turn_active") return { status: 409, code: "character_voice_turn_active" };
  // The profile was put back and the save refused, so nothing was stranded - but the durable thread
  // store could not follow the change at all, which is a storage fact rather than the player's.
  if (message === "character_voice_binding_unavailable") return { status: 503, code: "storage_unavailable" };
  // Her own world book is one durable file replaced whole, so an edit CASes on the
  // revision the browser read. Each way the save can be refused says what happened
  // instead of collapsing into "failed": the book moved on, she has no book to edit,
  // the entries are not a book the persistent validator accepts, or the durable thread
  // store could not follow the change (nothing was kept then - the refusal is honest).
  if (message === "companion_world_book_conflict") return { status: 409, code: "companion_world_book_conflict" };
  if (message === "companion_world_book_absent") return { status: 404, code: "companion_world_book_absent" };
  if (message === "companion_world_book_invalid") return { status: 400, code: "authored_content_invalid" };
  // A companion's own records that will not fit a Tavern card our import accepts is
  // a bounded, non-retryable fact about her data, with its own code so the surface
  // says the export was refused rather than that something failed.
  if (message === "companion_card_too_large") return { status: 409, code: "companion_card_too_large" };
  // A Chat whose own file is over the export's ceiling is the same kind of bounded fact: the same
  // Chat exports to the same size however many times it is asked, so it is refused by name rather
  // than reported as `runtime_unavailable` - the one answer that tells the player to retry a request
  // that can never succeed.
  if (error instanceof ChatExportTooLargeError) return { status: 409, code: "chat_export_too_large" };
  // The PNG form needs an image, and this Host will not invent one. A companion
  // with no picture gets her own bounded, non-retryable refusal rather than a
  // fabricated placeholder; the JSON card carries her records without a picture.
  if (message === "companion_card_image_absent") return { status: 409, code: "companion_card_image_absent" };
  // The book was written and the restoring write then failed too, so the threads that
  // still pin the previous revision are the one state a retry cannot fix. It is named
  // rather than reported as a clean storage failure.
  // A picture the player picked is either one this Host will keep or a bounded,
  // non-retryable fact about that file: it is over the avatar module's own ceiling, or
  // its bytes are not a structurally complete PNG. Neither can be retried into validity,
  // and "her picture could not be saved" would point at nothing the player can act on.
  if (message === "companion_avatar_too_large") return { status: 413, code: "companion_avatar_too_large" };
  if (message === "companion_avatar_malformed") return { status: 422, code: "companion_avatar_malformed" };
  // A stored picture that is present and unusable is the same kind of durable fact as any
  // other unreadable companion record: retrying cannot make it valid.
  if (message === "companion_avatar_unreadable") return { status: 503, code: "companion_record_unreadable" };
  if (message === "companion_world_book_binding_partial")
    return { status: 503, code: "companion_world_book_binding_partial" };
  // Removing a companion is refused by name in the one state that would take a
  // conversation out from under the player: she is the companion in play, so the
  // mounted Chat is hers. A record that moved on since the screen read it is the same
  // bounded compare-and-set refusal every other companion write reports.
  if (message === "companion_delete_in_play") return { status: 409, code: "companion_delete_in_play" };
  // Choosing a companion this installation already plays is not a switch. It is refused rather
  // than recorded, because a recorded request would park and restore her for nothing and the
  // player was told the thing that is already true.
  if (message === "companion_switch_already_in_play") return { status: 409, code: "companion_switch_already_in_play" };
  // A running Game session owns the companion: the Mod authorizes exactly one companion per
  // durable owner record, the cabin is bound to her, and re-binding a live session is a
  // different operation this product does not have. Stopping the game first is a step the
  // player can take, so the code names the session rather than the refusal.
  if (message === "companion_switch_requires_no_session")
    return { status: 409, code: "companion_switch_requires_no_session" };
  if (message === "invalid_companion_switch_request") return { status: 400, code: "invalid_request" };
  if (message === "companion_conflict") return { status: 409, code: "companion_conflict" };
  if (message === "companion_world_book_binding_unavailable") return { status: 503, code: "storage_unavailable" };
  // The player's persona, scenario and opening are each one revisioned artifact edited through a
  // compare-and-set, so a save that lost the race is the same bounded fact as every other stale
  // write - and each record names itself. Falling through to the catch-all told the player the CHAT
  // state could not be reconciled, which is a false statement about which record moved; these three
  // codes are already declared, mirrored and worded, and nothing produced them until now.
  if (message === "persona_revision_conflict") return { status: 409, code: "persona_conflict" };
  if (message === "scenario_revision_conflict") return { status: 409, code: "scenario_conflict" };
  if (message === "greeting_revision_conflict") return { status: 409, code: "greeting_conflict" };
  // The new-chat opening choice: a sealed opening, a Chat whose opening is not a greeting, and a
  // variant that no longer resolves are each a distinct, bounded, player-actionable refusal.
  if (message === "chat_opening_locked" || message === "chat_thread_opening_locked")
    return { status: 409, code: "chat_opening_locked" };
  if (message === "chat_opening_not_greeting") return { status: 409, code: "chat_opening_not_greeting" };
  if (message === "chat_opening_variant_not_found") return { status: 404, code: "chat_opening_variant_not_found" };
  if (message === "chat_management_lifecycle_invalid") return { status: 409, code: "state_reconciliation_required" };
  // The only removal the Chat library refuses: the companion's last active Chat. The player's answer
  // is the one the panel already performs - create the successor first - so it is a bounded 409 the
  // surface can act on rather than a service outage that invites a blind retry.
  if (message === "chat_active_list_empty") return { status: 409, code: "state_reconciliation_required" };
  if (message === "world_info_binding_conflict" || message === "world_info_binding_locked")
    return { status: 409, code: "state_reconciliation_required" };
  // World Info authoring: each library refusal is its own bounded, player-actionable
  // fact. Flattening any of them into the reconciliation code would tell the player to
  // re-read the surface when the fact is that the item is gone, its title is taken, its
  // content moved on, or the mounted Chat is still reading it.
  if (message === "world_info_not_found") return { status: 404, code: "world_info_not_found" };
  if (message === "world_info_already_exists") return { status: 409, code: "world_info_already_exists" };
  if (message === "world_info_revision_conflict") return { status: 409, code: "world_info_revision_conflict" };
  if (message === "world_info_in_use") return { status: 409, code: "world_info_in_use" };
  if (message === "context_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (message === "world_info_binding_service_unavailable" || message === "world_info_binding_service_closed")
    return { status: 503, code: "runtime_unavailable" };
  if (message === "world_info_binding_storage_unavailable") return { status: 503, code: "storage_unavailable" };
  if (message === "chat_management_service_unavailable" || message === "chat_management_service_closed")
    return { status: 503, code: "runtime_unavailable" };
  // An absent/incomplete/unreadable companion record is a durable data-integrity fact, not a
  // runtime outage. It gets its own bounded code and is never retryable, so the surface cannot
  // answer a retryable 503 for something retrying cannot fix. The raw library vocabulary is
  // recognised here too, so no intermediate layer can re-collapse it on the way out.
  if (
    message === "companion_record_unreadable" ||
    message === "chat_management_companion_unreadable" ||
    message === "tavern_artifact_unreadable" ||
    message === "invalid_tavern_artifact" ||
    message === "invalid_tavern_companion" ||
    // A companion's own records that are present and unreadable (her identity profile
    // among them) are the same kind of durable fact: they cannot be retried into validity.
    message === "invalid_identity_profile" ||
    // A world book that is present and unreadable is the same kind of fact: the
    // backdrop is durable and cannot be retried into validity.
    message === "companion_world_book_unreadable"
  )
    return { status: 503, code: "companion_record_unreadable" };
  if (message === "memory_read_service_unavailable" || message === "memory_read_unavailable")
    return { status: 503, code: "runtime_unavailable" };
  if (message === "memory_read_storage_unavailable") return { status: 503, code: "storage_unavailable" };
  const settingsProblem = settingsProblemFor(error, message);
  if (settingsProblem !== undefined) return settingsProblem;
  if (
    message === "provider_unknown" ||
    message === "api_key_required" ||
    message === "api_key_not_accepted" ||
    message === "base_url_required" ||
    message === "base_url_not_accepted" ||
    message === "invalid_base_url" ||
    message === "api_shape_required" ||
    message === "api_shape_not_accepted" ||
    message === "invalid_api_shape" ||
    message === "model_not_allowed" ||
    message === "invalid_model_id" ||
    message === "thinking_level_not_allowed"
  )
    return { status: 400, code: "invalid_request" };
  if (message === "not_found") return { status: 404, code: "connection_not_found" };
  if (message === "not_ready") return { status: 409, code: "connection_not_ready" };
  if (message === "active_connection_cannot_be_removed") return { status: 409, code: "connection_conflict" };
  if (message === "tavern_connection_storage_unavailable") return { status: 503, code: "storage_unavailable" };
  if (message === "tavern_connection_service_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (message === "invalid_player_preference_store" || message === "player_preference_readback_mismatch")
    return { status: 503, code: "storage_unavailable" };
  if (message === "memory_mutation_conflict" || message === "memory_projection_conflict")
    return { status: 409, code: "state_reconciliation_required" };
  // The reviewed-card import, in both directions. An id that stages nothing, a review the
  // candidate's own fields refuse, and a confirm whose review was never recorded (or does not
  // match the candidate) are facts about the request itself, and the three codes below say
  // which one. Everything else the import path can throw - a store that failed, a record that
  // is present and will not read back, a provision that failed behind a valid review - is the
  // Host's own failure and is answered by the service/storage codes below, never by these.
  if (message === "st_card_import_not_found") return { status: 404, code: "character_import_not_found" };
  if (message === "invalid_new_companion_review") return { status: 409, code: "character_import_review_invalid" };
  if (message === "st_card_import_review_missing" || message === "new_companion_review_required")
    return { status: 409, code: "character_import_confirm_invalid" };
  // A staged import or a review that is present and does not read back is a durable
  // data-integrity fact of the same kind as every other unreadable tavern record.
  if (message === "invalid_st_card_import" || message === "invalid_st_card_review")
    return { status: 503, code: "companion_record_unreadable" };
  if (message === "character_import_service_unavailable") return { status: 503, code: "runtime_unavailable" };
  if (message === "invalid_request") return { status: 400, code: "invalid_request" };
  if (/storage|sqlite|eio|enoent/i.test(message)) return { status: 503, code: "storage_unavailable" };
  if (/runtime|lease|mount/i.test(message)) return { status: 503, code: "runtime_unavailable" };
  return { status: 409, code: "state_reconciliation_required" };
}

/**
 * Contract-shaped copy of the binding service's readonly World Info
 * projection; the exact snapshot facts are revalidated by the frozen schema
 * before any response is written.
 */
function toWorldInfoStateV1(value: ManagedWorldInfoStateV1): WorldInfoStateV1 {
  return {
    state: value.state,
    revision: value.revision,
    items: value.items.map((item) => ({
      handle: item.handle,
      title: item.title,
      summary: item.summary,
      selected: item.selected,
      pending: item.pending,
    })),
  };
}

async function listenLoopback(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen({ host: LOOPBACK_HOST, port: 0 }, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== LOOPBACK_HOST)
    throw new Error("dialogue_loopback_bind_failed");
  return address.port;
}
/**
 * The request body, or `payload_too_large` once it exceeds `maxBytes`.
 *
 * This function never closes the connection. It used to destroy the socket from a `setImmediate` scheduled here,
 * beside the throw, and that destroy raced the refusal it was meant to accompany: the 413 is written after the
 * throw unwinds, so on any run where the response write was still queued in the socket the `setImmediate` fired
 * first and the client saw a bare connection reset instead of `payload_too_large`. A refusal has to reach the
 * caller with its status and body, so the close belongs to the one place that writes the refusal - the dispatcher's
 * 413 branch, which closes the connection only after the response has finished.
 */
async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] ?? "")) throw new Error("invalid_request");
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined && !/^\d+$/u.test(contentLength)) throw new Error("invalid_request");
  if (contentLength !== undefined && Number(contentLength) > maxBytes) {
    request.resume();
    throw new Error("payload_too_large");
  }
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((bytes += part.length) > maxBytes) {
      request.resume();
      throw new Error("payload_too_large");
    }
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new Error("invalid_request");
  }
}

async function hasRequestBody(request: IncomingMessage): Promise<boolean> {
  const contentLength = request.headers["content-length"];
  let hasBody = contentLength !== undefined && contentLength !== "0";
  for await (const chunk of request) {
    if ((Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)) > 0) hasBody = true;
  }
  return hasBody;
}

/**
 * The bytes one base64 payload names, or `undefined` when it is not the canonical
 * spelling of a file.
 *
 * `Buffer.from(value, "base64")` silently DROPS whatever it does not recognize, so a
 * payload that is not exactly what the browser sent would be read as a different,
 * shorter file - a card or a picture whose bytes are not the ones the player picked.
 * Re-encoding and comparing is what makes "the file the Host decoded" equal "the file
 * the player chose". One spelling, shared by the card import and the avatar upload.
 */
function decodeCanonicalBase64(encoded: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) || encoded.length % 4 !== 0) return undefined;
  const bytes = Buffer.from(encoded, "base64");
  return bytes.toString("base64") === encoded ? bytes : undefined;
}

function resolveVoicePlaybackRegistry(options: TavernManagementDialogueWebOptions): VoicePlaybackCapabilityRegistry {
  return options.voicePlaybackRegistry ?? createVoicePlaybackCapabilityRegistry();
}

/**
 * The stage command's two arms as the one input the import service takes.
 */
function stageStCardImportInput(command: StageStCardImportCommandV1): string | Uint8Array | undefined {
  if (command.cardSource === "json") return command.card;
  return decodeCanonicalBase64(command.cardFileBase64);
}

type VoicePlaybackRouteId = "voice.playback.open" | "voice.playback.stream" | "voice.playback.observe";

type VoicePlaybackRouteContext<TSession> = Readonly<{
  profile: ComposedTavernProfile;
  request: IncomingMessage;
  url: URL;
  response: ServerResponse;
  origin: string;
  admitRequest: (request: IncomingMessage, origin: string) => TSession | null;
  readBody: (request: IncomingMessage, maxBytes: number) => Promise<unknown>;
  routesFor: (origin: string) => VoicePlaybackRoutes;
  releaseStream: (streamId: string) => void;
}>;

function requireVoicePlaybackRoute(
  profile: ComposedTavernProfile,
  routeId: VoicePlaybackRouteId,
  response: ServerResponse,
): boolean {
  if (!profile.routeIds.includes(routeId) || !profile.operationIds.includes(routeId)) {
    sendProblem(response, 404, "profile_operation_unavailable");
    return false;
  }
  return true;
}

async function serveVoicePlaybackOpenRoute<TSession>(context: VoicePlaybackRouteContext<TSession>): Promise<void> {
  const { profile, request, url, response, origin } = context;
  if (!requireVoicePlaybackRoute(profile, "voice.playback.open", response)) return;
  if (context.admitRequest(request, origin) === null) {
    sendProblem(response, 401, "unauthorized");
    return;
  }
  const body = await context.readBody(request, MAX_BODY_BYTES);
  const result = context.routesFor(origin).open(request, url, body);
  if (!result.ok) {
    sendVoicePlaybackRefusal(response, result);
    return;
  }
  const wire = Object.freeze({
    operation: result.operation,
    streamId: result.streamId,
    speechJobId: result.speechJobId,
    playbackEpoch: result.playbackEpoch,
    frameFormat: result.frameFormat,
  });
  if (!TavernBrowserValidatorsV1.TavernVoicePlaybackOpenV1Schema.Check(wire))
    throw new Error("voice_playback_response_invalid");
  sendJson(response, 200, wire);
}

async function serveVoicePlaybackStreamRoute<TSession>(context: VoicePlaybackRouteContext<TSession>): Promise<void> {
  const { profile, request, url, response, origin } = context;
  if (!requireVoicePlaybackRoute(profile, "voice.playback.stream", response)) return;
  const result = context.routesFor(origin).stream(request, url);
  if (!result.ok) {
    sendVoicePlaybackRefusal(response, result);
    return;
  }
  await sendVoicePlaybackStream(result.stream, request, response, () => {
    context.releaseStream(result.stream.streamId);
  });
}

async function serveVoicePlaybackObserveRoute<TSession>(context: VoicePlaybackRouteContext<TSession>): Promise<void> {
  const { profile, request, url, response, origin } = context;
  if (!requireVoicePlaybackRoute(profile, "voice.playback.observe", response)) return;
  if (context.admitRequest(request, origin) === null) {
    sendProblem(response, 401, "unauthorized");
    return;
  }
  const body = await context.readBody(request, MAX_BODY_BYTES);
  const result = context.routesFor(origin).observe(request, url, body);
  if (!result.ok) {
    sendVoicePlaybackRefusal(response, result);
    return;
  }
  const wire = Object.freeze({ operation: result.operation, observation: result.observation });
  if (!TavernBrowserValidatorsV1.TavernVoicePlaybackObserveV1Schema.Check(wire))
    throw new Error("voice_playback_response_invalid");
  sendJson(response, 200, wire);
}

async function handleVoicePlaybackRoutes<TSession>(context: VoicePlaybackRouteContext<TSession>): Promise<boolean> {
  const { request, url } = context;
  if (request.method === "POST" && url.pathname === "/api/tavern/v1/voice/playback/open") {
    await serveVoicePlaybackOpenRoute(context);
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/tavern/v1/voice/playback/stream") {
    await serveVoicePlaybackStreamRoute(context);
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/tavern/v1/voice/playback/observe") {
    await serveVoicePlaybackObserveRoute(context);
    return true;
  }
  return false;
}

function sendVoicePlaybackRefusal(response: ServerResponse, refusal: Readonly<{ status: number; code: string }>): void {
  const code =
    refusal.code === "stream_not_found" || refusal.code === "stream_binding_conflict"
      ? "state_reconciliation_required"
      : refusal.code;
  sendProblem(response, refusal.status, code as ProblemCode);
}
const responseOperationPaths = new WeakMap<ServerResponse, string>();
function reportHttpProblem(
  response: ServerResponse,
  status: number,
  code: ProblemCode,
  requestId: string,
  failure?: unknown,
): void {
  const op = responseOperationPaths.get(response);
  recordHostDiagnostic({
    level: status >= 500 ? "error" : "warn",
    component: "management_http",
    event: "request_failed",
    code,
    requestId,
    ...(op === undefined ? {} : { op }),
    httpStatus: status,
    ...hostDiagnosticErrorFields(failure),
  });
}
function sendProblem(response: ServerResponse, status: number, code: ProblemCode, failure?: unknown): void {
  const requestId = randomToken();
  reportHttpProblem(response, status, code, requestId, failure);
  const problem = {
    type: `urn:gamebuddy:tavern:${code}`,
    title: code.replaceAll("_", " "),
    status,
    code,
    requestId,
    retryable: code === "storage_unavailable" || code === "runtime_unavailable",
  };
  if (code !== "payload_too_large" && !TavernBrowserValidatorsV1.TavernProblemV1Schema.Check(problem))
    throw new Error("invalid_problem");
  response.writeHead(status, {
    "Content-Type": "application/problem+json; charset=utf-8",
    "Cache-Control": "no-store",
    "x-request-id": requestId,
    ...(status === 413 ? { Connection: "close" } : {}),
  });
  response.end(JSON.stringify(problem));
}
export function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; connect-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cache-Control", "no-store");
}
function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}
function singleHeader(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}
function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
function isOpaqueHandle(value: string): boolean {
  return /^[A-Za-z0-9_-]{22,128}$/.test(value);
}
function tokensEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function cookie(header: string | undefined, name: string): string | undefined {
  return header
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
