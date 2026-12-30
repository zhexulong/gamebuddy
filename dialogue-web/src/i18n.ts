export type Locale = "en" | "zh-CN";

import { assertNever } from "./assert-never.js";
import type { TavernConnectionThinkingLevelV1 } from "./model-thinking-levels.generated.js";

/**
 * The first-paint cache of the interface language, and NOT its authority.
 *
 * The choice itself lives in the Host's one player-preference record (`uiLocale`, read and written
 * through `/api/tavern/v1/settings/ui-language`), because this browser's storage cannot survive the
 * Desktop: every launch serves the shell from an ephemeral `127.0.0.1` origin, so `localStorage` is
 * a fresh, empty store at the next start. It was the ONLY home this choice had, which is why the
 * interface language used to reset on every launch.
 *
 * What the key is still for is the first frame: the page is painted before any Host read can answer,
 * and a player who chose Chinese should not watch one English render before it flips. The shell
 * writes it when the Host confirms a choice and reads it here at mount; the Host's answer, when it
 * arrives, wins and rewrites this cache. An unreadable or missing cache costs one frame, never the
 * setting.
 */
const STORAGE_KEY = "gamebuddy.tavern.ui-locale";

const en = {
  skipToChat: "Skip to chat",
  readOnlyChat: "Read-only chat",
  online: "Online",
  generating: "Thinking…",
  // The bar's other two words, and the reason there are three states instead of two. `online` used
  // to be the whole of "not generating", so a conversation with no model behind it - the fresh
  // install - claimed to be online. The subject of both new words is THIS conversation, never the
  // cause: a player with a configured connection whose model id is wrong must not be sent to the
  // connection panel by a word that blames their configuration. `statusUnknown` exists because the
  // badge cannot be omitted (`AppBar.statusLabel` is required and the accessible name is read from
  // it), and an unanswered route read is not evidence that a reply can reach a model.
  statusNotReady: "Not ready to send",
  statusUnknown: "Status unknown",
  /**
   * The app bar's SECOND fact: the game behind the companion, beside the model behind the conversation.
   *
   * The bar carried one badge for both, and the only thing it knew was the conversation's model route,
   * so a game that had disconnected or crashed left the bar reading "Online" - the one claim a player
   * checks when the companion stops answering in game. Three words, because the game has three states
   * a player acts differently on: it is there, it is on its way, and it is gone. `gameStatusNoSession`
   * is the fourth, and it is not a failure: it is the fresh install.
   */
  gameStatusConnected: "Game connected",
  gameStatusConnecting: "Game connecting",
  gameStatusDisconnected: "Game disconnected",
  gameStatusNoSession: "No game yet",
  voiceUnavailable: "Voice unavailable",
  voiceReady: "Companion voice ready",
  voiceListening: "Voice listening…",
  voiceCapturing: "Voice capturing…",
  voiceSpeaking: "Companion speaking…",
  voiceFailureNoSpeech: "No speech was detected. Your draft is unchanged.",
  voiceFailure: "Voice input failed. Your draft is unchanged.",
  you: "You",
  companion: "Companion",
  chatTranscript: "Chat transcript",
  emptyChatOpening: "A new journey with {{name}} begins here…",
  // The row's own name for a Chat the player never renamed. The Chats list numbers
  // those rows in the order it displays them, because a new Chat's preview is the
  // card's own opening and its stamp is a calendar day: without the number, two
  // Chats opened the same day render as one row twice. `{{index}}` is the row's
  // 1-based position among the list's unnamed rows - a fact of the list alone,
  // counted for display, never stored and never sent on the wire.
  untitledChat: "New chat {{index}}",
  // The Chat row's own last-activity stamp: two relative words and, beyond them,
  // the locale's own numeric date. Nothing invented, and nothing that reads as a
  // duration the Host never measured.
  chatRowToday: "Today",
  chatRowYesterday: "Yesterday",
  savedDraft: "Saved draft",
  unsavedDraft: "Unsaved draft",
  openingChat: "Opening chat…",
  gameState: "Game state",
  gameActionsPaused: "Game actions are paused.",
  gameResumeCancel: "Cancel",
  gameSyncing: "Syncing the game connection…",
  // The same pair's other half: the ending GameBuddy really reported (`instance.status: stopped`,
  // `playerHostExitCode`), which the attempt after it does NOT need a fresh GameBuddy for. The one
  // fact that tells the two shapes apart is the exit the Host published, and it changes every part of
  // the sentence: a reported exit is a game that is gone, so "if it is still running, close it" would
  // send the player to look for a process that does not exist, and the hold has already been handed
  // back by the settle, so the step is the activation control's own words rather than the tray.
  gameEndedQuarantined:
    "Stardew Valley ended before your companion moved in. GameBuddy watched it end, so that start is over and nothing of it is kept: the game starts again without quitting GameBuddy. Enable companion play again, and the next game begins the way the first one did.",
  // The state whose step is the read itself. The subject is the Host's read of the player's
  // game - not the game's configuration and not a fault of the player's - and the sentence
  // names the step that answers it.
  gameNotRead:
    "GameBuddy has not read your game yet, so it cannot say what your companion could do here. Read it again.",
  gameReadAgain: "Read my game again",
  // --- The Game surface's situation card ------------------------------------------------
  // One sentence in her voice, from facts the projection already publishes, and one next step.
  // Every clause below is a fact the surface holds: `attachment.status` (she is in the farm),
  // `cabinView` (this surface's own cabin confirmation), `instance.status` (launching / running /
  // crashed / stopped / unread), `connectionStatus` and `actionAuthority`. A fact the projection
  // does not publish has no sentence here, so the card says less instead of guessing a place or
  // a mood. New keys only: the copy above this block belongs to the copy lane.
  gameSituationAria: "How your companion is doing",
  gameSituationFarm: "I'm on your farm.",
  gameSituationNotInFarm: "I'm not on your farm yet.",
  gameSituationNotRead: "I haven't seen your game yet.",
  gameSituationCandidate: "Found your Stardew Valley folder — pick one below to connect.",
  gameCandidateDetectedShort: "Select a detected installation above to continue.",
  gameSituationPaused: "My hands are still - say the word and I'll carry on.",
  gameSituationConnecting: "I'm getting back in step with the game.",
  gameSituationNextAction: "Next: {{action}}",
  gameSituationNextReturnToGame: "Come back to the game and you'll see me.",
  gameSituationNextWaitConnection: "Once this reconnects, I'll carry on.",
  gameSituationNextSeeBelow: "What's left is stated just below.",

  // Navigation & Drawers
  chats: "Chats",
  characters: "Characters",
  worldInfo: "World Info",
  persona: "Persona",
  memory: "Memory",
  settings: "Settings",

  // Chat Actions
  newChat: "New Chat",
  // The openings chooser a New Chat opens when the companion has more than one
  // opening to start from. The options are named with the same vocabulary the
  // opening bubble's own switcher uses (`opening-variant-labels.ts`).
  openingPickerTitle: "Choose an opening",
  openingExpand: "Read it all",
  openingUse: "Use this opening",
  openingCollapse: "Show less",
  // The reveal is one of three on the same drawer, so the visible word alone cannot say which
  // opening it opens; the name carries the card's own name. The visible word is a prefix of the
  // name, so the spoken label still contains what the button says.
  openingExpandName: "Read it all: {{name}}",
  openingCollapseName: "Show less: {{name}}",
  // A created Chat whose chosen opening could not be committed: the Chat exists and
  // is durable, so the one fact to state is which opening it does start on.
  chatCreatedWithDefaultOpening: "The Chat was created with the default opening instead of the one you picked.",
  exportChat: "Export chat",
  renameChat: "Rename Chat",
  // The rename button's own affordance is `renameChat`; this names the FIELD that button opens,
  // so the affordance and the field it edits are two controls with two accessible names.
  renameChatTitleField: "Chat title",
  deleteChat: "Delete Chat",
  chatHistory: "Chat History",

  // Character Actions
  activeCharacter: "Active Character",
  allCharacters: "All Characters",
  newCharacter: "New Character",
  characterName: "Character Name",
  importCharacterCard: "Import Character Card",
  pasteCardJson: "Paste Card JSON",
  reviewDetails: "Review Details",
  confirmCharacter: "Confirm Character",
  create: "Create",
  import: "Import",

  // World Info
  worldInfoEntries: "World Info Entries",
  addEntry: "Add Entry",
  entryKey: "Key / Keyword",
  entryTitle: "Title",
  entryContent: "Content",
  attachToChat: "Attach to Chat",
  worldInfoLocked: "World Info binding is locked after this chat has messages.",

  // Persona
  userPersona: "You",
  personaName: "Your Display Name",
  personaDescription: "Persona Description",
  save: "Save",
  discard: "Discard",

  // Memory
  semanticMemory: "Long-term memory",
  noMemories: "No recorded memories yet.",
  refreshMemory: "Refresh Memory",
  memoryContent: "Memory content",
  editMemory: "Edit memory",
  archiveMemory: "Archive memory",
  restoreMemory: "Restore",
  deleteMemoryPermanently: "Delete permanently",
  memoryDeleteConfirmPrompt: "Permanently delete this memory and its vector embedding? This cannot be undone.",
  memoryDeleteConfirmYes: "Delete permanently",
  memoryDeleteConfirmNo: "Cancel",
  // Whose memory a row is. Shown as a badge so a player can tell their own writing from what the
  // companion remembers, and can audit or correct either.
  originPlayer: "I told her this",
  originCompanion: "She remembers this",
  memoryChapters: "Her long story",
  memoryChaptersHint: "Stretches of your time together that she has already taken in. Hers to keep, yours to correct.",
  memoryChapterSealed: "She wrote this",
  memoryChapterEdited: "You corrected this",
  memoryChapterDeleted: "Removed",
  memoryChapterEdit: "Correct",
  memoryChapterRemove: "Remove",
  memoryChapterSave: "Save",
  memoryChapterCancel: "Cancel",
  memorySharedPremisesTitle: "Shared promises",
  memorySharedPremisesHint:
    "Each save carries its own shared promise. Your edit becomes the wording she follows (locked); automatic rewrites can be paused separately.",
  memorySharedPremisesEmpty: "No shared promise exists for this save yet.",
  memorySharedPremisesSaveFailed: "Save failed",
  memorySharedPremisesSaveLabel: "Save",
  memorySharedPremisesOriginPlayer: "Player word",
  memorySharedPremisesOriginHistorian: "Auto-organized",
  memorySharedPremisesLocked: "Locked",
  memorySharedPremisesUnlocked: "Unlocked",
  memorySharedPremisesAutoPaused: "Auto-update paused",
  memorySharedPremisesAutoOn: "Auto-update on",
  memorySharedPremisesFieldLabel: "Shared promise text",
  memorySharedPremisesEditingUnavailable: "Editing is unavailable",
  memorySharedPremisesSaveAndLock: "Save promise & lock",
  memorySharedPremisesUnlock: "Unlock",
  memorySharedPremisesLock: "Lock",
  memorySharedPremisesResumeAuto: "Resume auto-update",
  memorySharedPremisesPauseAuto: "Pause auto-update",
  /** What the correction's own press says when the field it cannot honour is empty. */
  memoryChapterRequired: "A chapter needs its words before it can be kept.",
  /** …and what the two entry editors say, the player's own new memory and a row's correction. */
  memoryCreateRequired: "Write what she should remember before keeping it.",
  memoryItemRequired: "A memory needs its words before it can be kept.",
  memoryPinnedLocked: "Pinned · Locked",
  memoryPinned: "Pinned",
  // The player's own lock: a locked row is permanent, so the companion's own lifecycle cannot archive or
  // supersede it. Without these two the label existed but no press could set or release it.
  memoryPin: "Lock",
  memoryUnpin: "Unlock",
  // The companion's ongoing notes (aftermath and personal_thought): what she carried over from a day, and
  // what outlives one. The scope names the save a note belongs to; the lock keeps it out of the day count.
  memoryNotes: "Her passing thoughts",
  memoryNoteAftermath: "After today",
  memoryNotePersonalThought: "A thought",
  memoryNoteUnclassified: "An unwritten note",
  memoryNoteSaveScope: "Save",
  memoryNoteContinuityScope: "All saves",
  memoryNoteLocked: "Kept",
  memoryNoteDismiss: "Remove",
  // The Memory panel's origin filter. One chip, one dimension, and the two
  // origin chips reuse the row labels above: the filter never needs its own
  // vocabulary for the same split.
  memoryFilterAll: "All",
  // The search beside that filter, and its own empty answer. It is not the
  // notebook's "nothing recorded yet" line: under an active search the rows exist
  // and none of them matched, which is a different fact about a different list.
  memorySearch: "Find a memory",
  memorySearchEmpty: "Nothing here matches that.",
  memoryFilterArchived: "Archived",
  memoryArchiveConfirmPrompt: "Archive this memory? She will keep it out of future chats. You can restore it later.",
  memoryArchiveConfirmYes: "Confirm archive",
  memoryArchiveConfirmNo: "Cancel",

  // Composer
  typeMessagePlaceholder: "Type a message to your companion… (Enter to send, Shift+Enter for newline)",
  // The compact band's own hint: the composer's field is 212px wide at a 400px
  // viewport, where the sentence above needs three lines and names a key no phone
  // has. The compact wording keeps the invitation and drops the keystroke.
  typeMessagePlaceholderCompact: "Message your companion…",
  send: "Send",
  stop: "Stop",
  chatStopped: "Reply stopped. You can send another message.",
  chatFailed: "The reply failed. You can try again.",
  /**
   * The fallback poll spent its budget without finding out what became of the request it was holding
   * (`use-composed-bootstrap`). That is neither a failure nor a success, and saying either would be
   * prose the Host never said: the request may have arrived and still be running. The second half is
   * the action the player actually has - the conversation above is the evidence, so look at it before
   * sending the same thing a second time.
   */
  chatRequestUnconfirmed:
    "GameBuddy could not confirm that your last request arrived. It may still be running - check the conversation before trying again.",
  /**
   * The Chat arrival read that could not finish. It says what the screen is (the last conversation
   * the Host confirmed), never asks the player to retry: every arrival is another read.
   */
  chatArrivalNotice:
    "GameBuddy could not finish syncing this conversation just now. The messages and the draft on this screen are the last ones it confirmed.",
  // The four ways a turn can fail, in the player's own words. The Host publishes
  // one of these codes on the failed turn (`BrowserTurnV1Schema.problemCode`,
  // `tavern_browser_api/v1`), and they mean four different things to the player:
  // the connection dropped mid-reply, the model answered but nothing was shown,
  // the endpoint refused the request, or the write did not land. `chatFailed` is the
  // fallback for a code a later Host version adds, so an unknown code renders a
  // sentence rather than its own enum member.
  chatFailedInterrupted: "The connection dropped before the reply arrived. You can try again.",
  chatFailedNoVisiblePresentation: "She finished, but nothing came through. You can try again.",
  // The refusal category: the turn failed before any model replied. The key keeps the exact name
  // of the code that carries it - `runtime_unavailable`, the one member the Host settles a
  // provider rejection as - so the catalogue and the wire spell this concept once. It names the
  // three things the player can fix on the settings side - a missing, wrong or revoked key; a
  // model the endpoint does not serve; an endpoint that cannot be reached - because naming the
  // product's own "runtime" pointed at nothing.
  chatFailedRuntimeUnavailable:
    "The model endpoint refused this request. Check your API key, model, and URL in Settings (Connection and model) before resending — sending it unchanged will be turned down the same way.",
  // One sentence per classified cause. The Host reads the cause from the provider's own status line
  // and publishes it as a closed class beside `problemCode` (`providerFailure`), because the
  // paragraph above covers five causes and therefore prescribes nothing: a player holding a
  // revoked key and a player being throttled were being told the same thing.
  //
  // Each sentence names something the player can DO. `chatFailedProviderContextOverflow` is the
  // one that must not over-promise: a new chat only helps when the conversation is what is long,
  // and the fixed floor (system prompt, tools, memory, authored context) is not the player's to
  // shorten - so it says what happened and offers the one true action, without claiming a fresh
  // chat is a cure.
  chatFailedProviderCredentialRejected:
    "The endpoint refused your API key: it is missing, wrong, or has been revoked. Fix the key for this connection in Settings (Connection and model), then send this message again.",
  chatFailedProviderModelNotServed:
    "The endpoint does not serve the model this connection is set to. Pick a model that endpoint offers in Settings (Connection and model), then send this message again.",
  chatFailedProviderRateLimited:
    "The endpoint is rate-limiting this connection right now, so the reply was refused. Wait a moment and send this message again, or switch to a different connection in Settings.",
  chatFailedProviderContextOverflow:
    "This conversation is longer than this model's context window, so the endpoint refused it. Shortening it is what frees the room: start a new chat, or remove older messages. A model with a larger context window also works, if your connection offers one.",
  chatFailedProviderEndpointUnreachable:
    "The endpoint could not be reached at all — the base URL is wrong, or the network is not letting GameBuddy through. Check the base URL in Settings (Connection and model) and your connection, then send this message again.",
  chatFailedStorageUnavailable: "The reply could not be saved. You can try again.",
  // The surface's own no-model state, worded from `chat-model-route.ts`'s `none`: nothing is
  // configured, so this reply has nowhere to go. It follows SillyTavern's restraint - the product
  // opens, the transcript is readable, and the one missing thing is named where the player is
  // already looking rather than in a wizard - so it is one sentence plus the existing way to
  // Settings. It also says the part the player would otherwise have to guess: reading still works.
  // The button goes to the one surface where a model is chosen; neither the sentence nor the button
  // touches the composer, because writing and choosing a model are not the same act.
  chatNoModelTitle:
    "No model yet, so she cannot reply. Bring your own connection in Settings, and keep reading meanwhile.",
  chatNoModelAction: "Open settings",

  // Settings & System
  language: "Language",
  english: "English",
  chinese: "Simplified Chinese",
  modelProfile: "Model Profile",
  chatModelProfile: "Chat Model Profile",
  gameModelProfile: "Game Companion Profile",
  surface: "Surface",
  model: "Model",
  thinkingLevel: "Thinking Level",
  high: "High",
  active: "Active",
  independent: "Independent",
  noWorldInfo: "No World Info entries yet.",
  noChats: "No saved chats yet.",
  chatsFilterActive: "Active",
  chatsFilterArchived: "Archived",
  chatsFilterTrashed: "Deleted",
  chatsRestore: "Restore",
  chatsRestored: "Chat restored.",
  chatsEmptyFiltered: "No chats in this view.",
  theme: "Theme",
  close: "Close",
  back: "Back",
  success: "Saved successfully.",
  failure: "Operation failed.",
  voiceSettings: "Voice",
  voiceDisclosure: "Assistant text may be sent to Xiaomi MiMo cloud TTS.",
  voiceConsent: "Cloud TTS consent",
  voiceConsentUndecided: "Not decided",
  voiceConsentAccepted: "Accepted",
  voiceConsentRevoked: "Revoked",
  voiceDisclosureVersion: "Disclosure version",
  // The disclosure version is null until a consent decision is made, and a bare
  // dash there reads as a value the surface failed to load. The row says the
  // honest state instead: nothing has been disclosed, because nobody decided yet.
  voiceDisclosureUndisclosed: "Not disclosed — no consent decision yet",
  voiceAccept: "Accept",
  voiceRevoke: "Revoke",
  voiceOutputDevice: "Output device",
  voiceDefaultOutput: "System default",
  voicePinnedOutputUnlisted: "Selected endpoint (not currently listed)",
  voiceMicSettings: "Microphone and input",
  voiceMicDisclosure:
    "Microphone audio is used only with your separate microphone permission. Allowing cloud speech does not grant microphone access.",
  voiceMicConsent: "Microphone permission",
  voiceMicConsentUndecided: "Not yet allowed",
  voiceMicConsentAccepted: "Microphone allowed",
  voiceMicConsentRevoked: "Microphone access revoked",
  voiceMicDisclosureVersion: "Microphone notice version",
  voiceMicDisclosureUndisclosed: "Not shown yet — no microphone decision",
  voiceMicAccept: "Allow microphone",
  voiceMicRevoke: "Revoke microphone access",
  voiceMicInputDevice: "Microphone input device",
  voiceDefaultInput: "Default system microphone",
  voiceMicPinnedInputUnlisted: "Selected microphone (not currently listed)",
  voiceMicLoopbackUnsupported: " (loopback — not supported)",
  voiceOpenMic: "Open microphone",
  voiceOpenMicEnable: "Enable open microphone",
  voiceOpenMicDisable: "Disable open microphone",
  voiceOpenMicConsentRequired: "Microphone permission is required first",
  voicePersona: "Voice persona",
  voicePersonaDefault: "System default — {{persona}}",
  voicePersonaHint:
    "The voice style your companion speaks with. The system default uses the product's default voice. It applies from the next time your companion starts.",
  voicePersonaSoftMaid: "Soft-spoken girl",
  voicePersonaGentleMaid: "Gentle maid",
  voicePersonaEnergeticYouth: "Energetic youth",
  voicePersonaSteadyMature: "Steady and mature",
  voiceGroupCapture: "Capture mode and hotkeys",
  voiceCaptureMode: "Capture mode",
  voiceCaptureModePtt: "Push-to-Talk (PTT)",
  voiceCaptureModeOpen: "Open microphone (WebView2)",
  voiceCaptureWinmmHint: "WinMM fallback supports Push-to-Talk only; open microphone requires WebView2 playback.",
  voicePttHotkey: "Global PTT shortcut",
  voiceHotkeyRecord: "Record shortcut",
  voiceHotkeyRecording: "Press shortcut (Esc to cancel)...",
  voiceHotkeyReset: "Reset to Ctrl+Shift+Space",
  voiceHotkeyErrorInvalid: "Unsupported shortcut format.",
  voiceHotkeyErrorModifierRequired: "Use Ctrl, Alt, or Win with a printable key, or a function key (F1-F12).",
  voiceHotkeyErrorReserved: "That shortcut conflicts with a reserved system or game key.",
  voiceDeliveryMode: "Transcript delivery",
  voiceDeliveryAutoSubmit: "Auto-submit when empty draft",
  voiceDeliveryManualConfirm: "Save to draft for manual confirmation",
  voiceTypingProtectionHint: "Typing protection active (400 ms cooldown after keypress).",
  voiceMicTestStart: "Test mic & live meter",
  voiceMicTestStop: "Stop mic test",
  voiceMicLoopbackPlay: "Play 3s loopback sample",
  voiceMicLevelLabel: "Input level",
  voiceMicVadActive: "Speech detected",
  voiceMicVadIdle: "Listening for speech",
  voiceVadMode: "VAD engine",
  voiceVadModeSilero: "Silero VAD",
  voiceVadModeRms: "Volume RMS fallback",
  voiceVadSensitivity: "VAD sensitivity",
  voiceVadHangoverMs: "Speech hangover (ms)",
  voiceBargeInEnabled: "Allow barge-in interruption",
  voiceBargeInSensitivity: "Barge-in sensitivity",
  voiceAsrLocale: "Speech recognition locale",
  voiceAsrLocaleAuto: "Auto / follow companion",
  voiceGroupPlayout: "Speech and playout",
  voiceOutputVolume: "Output volume",
  voiceSpeechSpeed: "Speech rate",
  voiceSpeechPitch: "Speech pitch",
  voiceTestOutput: "Test voice",
  voiceStripActionBeats: "Strip *action narration* before TTS",
  voiceGameSurfaceTts: "Speak in-game events aloud",
  voiceGroupProviders: "BYOK voice providers",
  voiceProvidersUnavailable: "Custom voice provider settings are not available in this build.",
  voiceProviderKeyNotConsent:
    "Saving an API key never grants Cloud TTS or Microphone consent; consent remains separate above.",
  voiceProviderTabTts: "Speech (TTS)",
  voiceProviderTabStt: "Transcription (STT)",
  voiceProviderMode: "Provider mode",
  voiceProviderModeBuiltinMimo: "Built-in Xiaomi MiMo",
  voiceProviderModeBuiltinGroq: "Built-in Groq Whisper",
  voiceProviderModeSenseVoice: "Local SenseVoice",
  voiceProviderModeOpenAi: "OpenAI-compatible",
  voiceProviderModeLocal: "Local endpoint",
  voiceProviderBaseUrl: "Base URL",
  voiceProviderAllowLoopback: "Allow plain HTTP for localhost / 127.0.0.1",
  voiceProviderModel: "Model ID",
  voiceProviderVoiceId: "Voice ID",
  voiceProviderApiKey: "API key (write-only)",
  voiceProviderKeySaved: "Saved key",
  voiceProviderSave: "Save provider",
  voiceProviderClearKey: "Clear key",
  voiceProviderTest: "Test connection",
  voiceProviderTestConnected: "Connected",
  voiceProviderTestUnauthorized: "Unauthorized (check API key)",
  voiceProviderTestInvalidEndpoint: "Invalid endpoint URL",
  voiceProviderTestUnreachable: "Endpoint unreachable or timed out",
  voiceProviderErrorHttpsRequired: "Public endpoints must use HTTPS.",
  voiceProviderErrorLoopbackOptIn: "Enable loopback HTTP opt-in to use http://localhost or 127.0.0.1.",
  voiceProviderTestRateLimited: "Temporary rate limit (HTTP 429).",
  voiceFailureHintRateLimited:
    "The voice service is temporarily rate-limited or cooling down. Wait a moment and retry, or switch to another speech or transcription provider in Voice settings.",
  voiceFailureHintCaptureStartFailed:
    "The microphone could not start. It may be busy, unplugged, or a Bluetooth headset negotiating its 16 kilohertz HFP input. Select a specific microphone in Voice settings, reconnect it, then try again.",
  voiceFailureHintLoopbackRejected:
    "A playback or Stereo Mix loopback device cannot be used as the microphone. Choose the microphone you speak into in Voice settings, then try again.",
  languageSettings: "Language",
  languageHint: "The language your companion speaks. It applies from the next time your companion starts.",
  languageChinese: "Chinese (Simplified)",
  languageEnglish: "English",
  languageCompanionField: "Language tag",
  languageCompanionPlaceholder: "For example zh-CN, en-US, ja-JP",
  languageUiField: "Interface language",
  languageUiHint: "The language of this management interface. It does not change what your companion speaks.",
  languageUnavailable: "The companion language preference is unavailable.",
  // The interface language's own two absences. The route is the same Host record, so "unavailable"
  // means this build's Host does not serve the interface-language group at all - and saying so is
  // better than a select whose every change would be forgotten at the next launch.
  languageUiUnavailable: "The interface language preference is unavailable.",
  appearanceSettings: "Appearance",
  appearanceHint: "How this window is drawn.",
  appearanceField: "Appearance",
  appearanceSystem: "Follow the system",
  appearanceLight: "Light",
  appearanceDark: "Dark",
  appearanceUnavailable: "The appearance preference is unavailable.",
  brandIconTitle: "Icon Style",
  brandIconCore: "Core (D-0)",
  brandIconDots: "Pulse Dots (D-2)",
  brandIconBars: "Thinking Bars (D-3)",
  embeddingSettings: "Semantic memory search",
  embeddingHint: "Local Chinese semantic search for Memory.",
  embeddingSwitchLabel: "Enable local Chinese semantic search",
  embeddingEnabledStatus: "On — enabled by default.",
  embeddingDisabledStatus: "Off — Memory search uses keyword/FTS only.",
  embeddingHintDetail:
    "Uses the local Xenova/bge-small-zh-v1.5 (q8, ~24 MB) model. On first use it downloads once to the shared cache (%LOCALAPPDATA%\GameBuddy\data\models). If offline, download fails, or switched off, search falls back to keyword/FTS without blocking play.",
  embeddingUnavailable: "Semantic memory search settings are unavailable.",
  memoryCollectionSettings: "Long-term memory collection",
  memoryCollectionHint: "Controls whether reflection saves new memories and notes to local context.db.",
  memoryCollectionSwitchLabel: "Allow saving new long-term memories",
  memoryCollectionAcceptedStatus: "Consented — reflection may save new memories locally.",
  memoryCollectionRevokedStatus:
    "Withdrawn — reflection pauses new writes. Existing memories remain readable and exportable.",
  memoryCollectionUnavailable: "Memory collection consent settings are unavailable.",
  memoryCollectionDecidedAt: "Last updated:",
  memoryCurateButton: "Tidy duplicates",
  memoryCurateRunning: "Tidying...",
  memoryCurateAutoLabel: "Auto-tidy duplicate memories",
  memoryCurateAutoHint: "Runs semantic merge in the background after 6 or more new memories accumulate.",
  memoryCurateDone: "Tidy complete — merged {{merged}}, archived {{archived}}, deleted {{deleted}}.",
  memoryCurateNoWork: "No duplicate memories needed merging.",
  memoryCurateBusy: "Another memory task is running. Try again shortly.",
  memoryCurateUnavailable: "Smart memory tidy is unavailable right now.",
  voiceSettingsUnavailable: "Voice settings are unavailable.",

  connectionSettings: "Connection and model",
  connectionAdd: "Add connection",
  connectionLocalPresetsLabel: "Local OpenAI-compatible presets",
  connectionLocalPresetCustom: "Custom endpoint",
  connectionActiveLabel: "Active connection",
  // What this section configures, and where the rest of the work happens. It deliberately says
  // nothing about whether a reply can reach a model: that answer is derived in `chat-model-route.ts`
  // from the settings projections the Host's own send path resolves, and its one surface is the
  // Chat. Measured on the build this replaced (80a69c86, capture shots-final43): this sentence
  // promised that no reply could reach a model while in the same run a turn settled through the
  // shipped Chat profile, and the Chat — which had read the answer — said nothing.
  connectionSetupNotice:
    "A saved connection is a provider, the model it serves, and that provider's credential. Choose a provider and the model it serves, then save the connection here. Its row appears below: test it there, and enable it once the test passes.",
  // The first-run truth, worded from `readChatModelRoute` rather than from this section's own
  // records. The product ships no model endpoint: there is nothing to send to until the player
  // brings a connection, and saying so plainly - with the form right below as the next step - is
  // the honest sentence. It deliberately does not read as a fault (see the panel: this is hint
  // prose, not a warning plate): configuring a connection is what a new player is here to do.
  connectionNeedsYourKey:
    "No connection yet, so she has no model to answer with. Bring your own: choose a provider and the model it serves below, add that provider's API key, then save and test it. GameBuddy supplies no endpoint of its own.",
  // The picker's unanswered state. The form opens on nothing chosen because the product has no
  // channel of its own, and a preselected entry would be a claim that it does.
  connectionProviderNone: "Choose a provider…",
  connectionActivationNotice:
    "Connection activated. The next message you send uses it, including in this conversation while it is idle.",
  connectionProvider: "Provider",
  connectionRecommended: "recommended",
  connectionEscapeHatch: "OpenAI-compatible endpoint",
  connectionEscapeHatchHint: "Runs against a compatible server you supply, such as Ollama, LM Studio or vLLM.",
  // Who provides a credential is not one fact. The operator's gateway is this machine's own
  // environment - no key the player can type - and every third-party entry is the player's own
  // account. The two are stated as two sentences so neither can be read as the other.
  connectionEnvironmentManaged: "Provided by the operator",
  // What stands where the save control would stand, for the entry whose endpoint and credential are
  // both in this machine's environment. A control that writes must correspond to something the
  // player configured; here there is no player input to persist, so the state is stated instead.
  connectionEnvironmentManagedNoSave: "Provided by the operator — nothing to save.",
  connectionCredentialOperatorProvided:
    "This connection is provided by the operator of this machine through environment variables. There is no key to enter here.",
  connectionCredentialBringYourOwn:
    "Bring your own key: it comes from your own account with this provider, and GameBuddy does not supply one.",
  connectionBaseUrl: "Base URL",
  connectionBaseUrlHint: "For example http://127.0.0.1:11434/v1",
  connectionApiShape: "Protocol",
  connectionApiShapeHint:
    "The protocol your own server speaks. It has to offer this one: anything else is refused. A provider GameBuddy already knows comes with its own, which is why this is only asked for an endpoint you supply.",
  // The ten protocols, in the player's words rather than in the slug the Host writes into the
  // runtime's provider entry (`components/connection-api-shape-labels.ts` is the closed map).
  connectionShapeAnthropicMessages: "Anthropic Messages",
  connectionShapeAzureOpenAiResponses: "Azure OpenAI (responses)",
  connectionShapeOpenAiChatCompletions: "OpenAI (chat completions)",
  connectionShapeOpenAiResponses: "OpenAI (responses)",
  connectionShapeOpenAiCodexResponses: "OpenAI Codex (responses)",
  connectionShapeGoogleGemini: "Google Gemini",
  connectionShapeGoogleVertex: "Google Vertex AI",
  connectionShapeBedrockConverse: "Amazon Bedrock (converse)",
  connectionShapeMistral: "Mistral",
  connectionShapePiMessages: "Pi messages",
  connectionApiKey: "API key",
  connectionApiKeyWriteOnly: "Saved once and never shown again: it is kept for your companion to use.",
  connectionApiKeyRequirement: "API key needed",
  connectionApiKeyRequirementYes: "Yes, this endpoint needs one",
  connectionApiKeyRequirementNone: "No, this endpoint needs no credential",
  connectionApiKeyRequirementHint:
    "A local server such as Ollama, LM Studio or vLLM needs no key at all; an OpenAI-compatible gateway does.",
  connectionApiKeyNotRequired: "This connection is probed without a credential.",
  connectionModel: "Model",
  connectionModelId: "Model ID",
  connectionModelIdHint: "The model name the endpoint serves",
  connectionModelServed: "served by this endpoint",
  // One sentence, true in both states: an entry whose endpoint this product does not run publishes no
  // model ids at all, so what is shown here can never be more than what the endpoint itself answered.
  connectionModelSuggestionsHint:
    "Type the model id your endpoint serves. Testing the connection is what proves it does.",
  connectionModelsServed: "models served by this endpoint",
  // The count above is 0 for one reason only, and it is the ordinary first-run reason: no probe has
  // been run for this entry yet. Saying which reason it is, is the difference between an empty field
  // the player can act on and one that looks broken.
  connectionModelNotProbed:
    "This endpoint has not been asked which models it serves yet. Save the connection, then test it: the list comes from the endpoint's own answer.",
  // The state where the two lists above are BOTH empty, which is every entry whose ids this product
  // does not state: the sentence above promises a save-then-test path, and this field's own
  // `required` attribute is what forbids the save. The move that exists is the typed id, so the
  // sentence names it and names what the probe does with it - the endpoint's listing replaces the
  // guess, which is the round trip this panel already implements.
  connectionModelNothingToOffer:
    "This entry publishes no model ids, so this field is yours: type any id your provider's model list shows. Testing the connection is what proves it, and the endpoint's own list of what it serves appears here afterwards so you can pick from it.",
  // Ids documented for this endpoint by its own provider, offered so a first run has a starting
  // point. Not availability: nothing here was read from the endpoint, and its own answer wins.
  connectionModelsSuggested: "suggested ids for this endpoint; not yet confirmed by it",
  // The catalog's own suggestions. They are a starting point, not a claim about the endpoint: a
  // model id the catalog knows may not be served by the endpoint the player configured, and the
  // probe is what settles that.
  connectionModelCatalog: "suggested by GameBuddy; the endpoint decides",
  connectionModelsCatalog: "suggestions from GameBuddy's catalog",
  connectionModelOffered: "Models offered",
  connectionModelsOfferedNotAmong: "offered — selected model not listed.",
  connectionTestResult: "Test result",
  connectionReadiness: "Readiness",
  connectionReadinessUnconfigured: "Not configured",
  connectionReadinessConfigured: "Configured, not tested",
  connectionReadinessReady: "Ready",
  connectionReadinessFailed: "Test failed",
  connectionSave: "Save connection",
  connectionTest: "Test connection",
  // What that press achieves in the one state where it finishes the journey: nothing is active, so a
  // probe that passes is enabled by the panel itself. The control keeps one word - it IS a test - and
  // the sentence states its consequence, so the second effect is announced before it happens.
  connectionTestEnablesNotice:
    "Test the connection. If it passes, it becomes the active connection and the next message you send uses it.",
  connectionActivate: "Save and activate",
  connectionActivateRequiresReady: "Test the connection before activating it.",
  connectionRemove: "Remove",
  // The removal is the product's armed pair (`armed-confirmation.ts`), so this sentence is the moment of
  // the act: it names what goes and that this screen cannot put it back. The credential is the reason -
  // the key the player typed is write-only from here on, and the Host deletes it with the record.
  connectionRemoveConfirm:
    "Remove the {{provider}} connection? Its endpoint, model and the API key you entered are deleted from this machine, and this screen cannot bring them back - you would have to type them again.",
  connectionRemoveConfirmYes: "Remove the connection",
  connectionRemoveConfirmNo: "Keep the connection",
  connectionRemoveActiveRefused: "An active connection cannot be removed. Activate another connection first.",
  connectionPending: "Working…",
  connectionFailureInvalidEndpoint: "This endpoint cannot be used.",
  connectionFailureNotConfigured: "No credential is available for this endpoint.",
  connectionFailureUnauthorized: "The endpoint rejected the credential.",
  connectionFailureNotFound: "The endpoint did not offer the selected model.",
  // The two refusals whose remedy is outside the request, and the reason they are not
  // `connectionFailureInvalidResponse`: a throttle is a wait and a 5xx is the endpoint's own
  // failure, so neither implicates the key or the model the player typed.
  connectionFailureRateLimited:
    "The endpoint is throttling requests right now. Your key and model are not the problem — wait a moment, then test again.",
  connectionFailureEndpointError:
    "The endpoint itself failed, so this test never reached your key or your model. Nothing here needs changing; test again later.",
  connectionFailureUnreachable: "The endpoint could not be reached.",
  connectionFailureTimeout: "The endpoint did not answer in time.",
  connectionFailureInvalidResponse: "The endpoint answered in an unexpected way.",
  connectionListTitle: "Saved connections",
  connectionBusy: "A reply is being generated. Activation is available once the turn finishes.",
  connectionRevisionConflict: "This connection changed elsewhere. Reopen the panel and try again.",
  connectionLevelLow: "Low",
  connectionLevelOff: "Off",
  connectionLevelMinimal: "Minimal",
  connectionLevelMedium: "Medium",
  connectionLevelHigh: "High",
  connectionLevelXHigh: "Extra high",
  connectionLevelMax: "Max",

  modelProfilesTitle: "Model profiles",
  modelProfilesChat: "Chat",
  modelProfilesGame: "Game companion",
  modelProfilesThinkingLevel: "Thinking level",
  connectionDefaultThinkingLevel: "Default thinking",
  // One phrasing for the thinking-level field of every record that has one, so the three
  // controls on Settings cannot read as three indistinguishable fields: the record's own name
  // goes into the sentence. A surface editor passes its heading (`modelProfilesChat` /
  // `modelProfilesGame`); a saved connection passes its own `label`, so a second connection row
  // does not reintroduce the collision the first one had.
  thinkingLevelOf: "{{record}} thinking level",
  modelProfilesApply: "Save",
  modelProfilesApplied: "Saved. It applies the next time that chat or game starts.",
  modelProfilesRevisionConflict: "This profile changed elsewhere. Reopen the panel and try again.",
  modelProfilesLevelRequired: "Enter a thinking level.",
  chatModelSettings: "Chat model settings",
  chatContextSummary: "Current context",
  chatContextCompanion: "Companion",
  chatContextConnection: "Active connection",
  chatContextPreset: "Active preset",
  chatContextPresetNone: "None",
  chatContextWorldBooks: "World books",
  chatContextWorldBooksAttached: "{{count}} attached",
  chatContextWorldBooksNone: "None attached",
  chatContextPersona: "Persona",
  chatContextMemory: "Memory",
  chatContextMemoryCount: "{{count}} notes",
  chatContextMemoryEmpty: "No notes yet",
  chatContextLastTurnLatency: "Last turn",
  chatContextLatencyValue: "{{total}}s",
  chatContextLatencyWithTtft: "TTFT {{ttft}}s · {{total}}s",
  chatContextUnavailable: "Unavailable",
  // The companion's message affordances (design/26 §6.3: one declared icon family,
  // never an emoji standing in for a structural control).
  swipeNavigation: "Message variants",
  swipePrevious: "Previous variant",
  swipeNext: "Next variant",
  // A disabled arrow still says WHY it cannot move - the pager is on the first or the last variant, or
  // this turn is still being generated - because the bare glyph dims to a tone that reads as nothing at
  // all. The enabled pair keeps the short word above, which is why these are keys of their own.
  swipePreviousAtFirst: "Previous variant (this is the first variant)",
  swipeNextAtLast: "Next variant (this is the last variant)",
  swipePreviousBusy: "Previous variant (unavailable while a reply is being generated)",
  swipeNextBusy: "Next variant (unavailable while a reply is being generated)",
  // Discarding one variant of a reply. The two arrows beside it PAGE through the set; this one throws the
  // attempt on screen away, which is why its name states the loss rather than a direction - and why the
  // press arms a confirmation first, exactly as the row's two other destructive controls do. A reply left
  // with no words is not a state the conversation has, so the control is absent on a single variant rather
  // than present and refused. Like the arrows it sits between it has no visible word: the glyph is the
  // whole visible control and the words live in the accessible name, which is the stepper's own rule.
  swipeRemoveName: "Discard this variant: it is removed from this reply for good",
  swipeRemoveConfirmPrompt: "Discard this variant? This cannot be undone.",
  swipeRemoveConfirmYes: "Discard",
  regenerateVariant: "Regenerate",
  // Her reply was cut off, and the player is the one who can do something about it: this line sits
  // on that reply and names the Regenerate control on the same row. It is NOT one of the failure
  // lines above and never reads as one - the reply is real and on screen, it is just a prefix - and
  // the Host publishes the fact from the model's own stop reason, never from the text.
  chatReplyCutOff: "Her reply was cut off by the model's length limit. Regenerate for a complete one.",
  // The ONE sentence a screen reader is told about a reply. The streaming preview is `aria-busy`
  // rather than a live region (a region over the streaming text reads the same paragraph again on
  // every token), so what is left for this sentence is the fact a busy region cannot state: the
  // reply landed. The moment it STARTS is the app bar's own `role="status"` ("Thinking…", from
  // `appBarStatus`), which speaks on admission and holds until the turn is terminal.
  chatReplyReady: "Her reply is ready.",
  jumpToBottom: "Jump to bottom",
  loadingOlderMessages: "Loading earlier messages…",
  loadOlderMessagesFailed: "Could not load earlier messages",
  loadOlderMessagesRetry: "Retry",
  // The rewind control: a message's own strip, one button, and what pressing it will remove. A
  // rewind is destructive and has no undo, so the arm states the consequence and only the confirm
  // sends it - the same shape the Chats row's archive/trash uses. The owner's later ruling
  // (2026-10-20) is what the words now say: a rewind KEEPS the message it names and drops what
  // follows, as Pi and SillyTavern both do, so the count is the rows AFTER this one and a player row
  // is a legal point - their line survives, their reply does not.
  rewindHere: "Rewind to here",
  rewindHereName:
    "Rewind to here: keeps this message and removes everything after it ({{count}} in all) - this screen cannot bring them back",
  rewindConfirmPrompt: "Confirm rewind to here (keeps this message, deletes everything after it)",
  rewindConfirmYes: "Rewind to here",
  rewindConfirmNo: "Cancel",
  // The two entries a message has over what comes after it, one control each (owner ruling 2026-11-16: a
  // fork is its own button, because it takes nothing away and the safe answer must not cost the dangerous
  // one's ceremony). The fork's name states the two facts the player is owed before pressing it - this chat
  // keeps every later message, and both chats are one conversation to her Memory, because a fork copies the
  // continuity - and it is a one-press control, so there is no prompt above it to carry them.
  forkFromHere: "Fork from here",
  forkFromHereName: "Fork from here: this chat keeps every later message, and both chats share her memory",
  // Said when the branch was created and this window could not move to it: two outcomes, one sentence. The
  // branch is durable and in the Chats list, so the player is not told the fork failed.
  chatForkSwitchFailed: "The branch was created, but this window could not switch to it. Open it from Chats.",
  // The edit control is ONE icon on the row, and it is a control rather than the words themselves (owner
  // decision 2026-11-16, superseding "pressing the message is the edit"): a body that swaps its formatted
  // reply for a field on a plain click makes selecting a sentence, copying a paragraph and simply reading
  // one all pass through an editor. The name says what the press DOES - it is a button's name, not a
  // description of the words beside it - and the shortcut it declares is the second half of it.
  editHint: "Edit this message's words.",
  editLaterKept:
    "Only this message changes: later messages keep their words, so a reply that answered the old ones stays as it is and says so. The model reads the new words from the next turn on.",
  // The mark itself, on every row that was written against a wording the chat no longer shows. It is the
  // sentence the editor above promised, on the rows it promised it about: an edit rewrites one row and
  // leaves the rest where they are, so those rows are honest rather than wrong - and the one thing they
  // owe the player is to say which side of the correction they are on.
  answeredEarlierWording: "Replied before edit",
  editMessageField: "Your message",
  editMessageSave: "Save",
  editMessageCancel: "Cancel",
  // Her reply's field label: the same operation on the other side of the exchange, so the same words apart
  // from the one that says whose words the field holds.
  editReplyField: "Her reply",
  // The delete control: a message's own strip, one button, and the one row it removes. A delete is
  // destructive and has no undo, so the arm states exactly what goes - this message, not the
  // conversation after it - and only the confirm sends it, the same shape the Chats row's trash uses.
  deleteMessage: "Delete",
  // The name carried the same promise the contract did, and word for word: "the model stops reading it
  // from the next turn on". It does stop reading the ROW - and it is not the only thing the model reads
  // about these words. The fold summarises the conversation into Magic Context's `compartments`, the
  // cached prefix replays that summary every turn, and this operation reaches neither, so the name says
  // both facts and stops there.
  deleteMessageName:
    "Delete this message: it leaves this chat, and she stops seeing it here - what she already wrote into her memory from it stays",
  deleteConfirmPrompt: "Delete this message? This cannot be undone.",
  deleteConfirmYes: "Delete",
  // What a rewind and a delete owe the player once they land (`message-mutation`). Both take words out
  // of the transcript and out of the model's own session, and neither takes them out of what the fold
  // already wrote: that summary lives in `compartments` and in the cached m[0]/m[1] prefix, which the
  // Host may not write (`design/tasks/active/finding-tavern-cut-leaves-folded-history.md`). So the
  // promise is narrowed to what the operation really reaches, out loud, instead of being claimed
  // silently by the absence of a sentence. `dialogue-web/tests/removal-keeps-folded-memory-gate.test.mjs`
  // holds it to that, in both catalogues.
  removedWordsMayStillBeInMemory:
    "The words are gone from this chat. What she already wrote into her memory from them may still come up until that memory is rebuilt.",
  // The negative answer to every destructive confirmation in this product is the same word -
  // `取消` / `Cancel` (the owner's ruling, 2026-10-20). It is the way OUT of the press, never a
  // second name for the state the row is already in; the affirmative is the one that says what
  // the press does.
  deleteConfirmNo: "Cancel",
  // The copy control, on her rows and the player's. It puts the message's OWN words on the clipboard -
  // the text as it was authored, which is what SillyTavern's `mes` holds and copies: no author prefix,
  // no timestamp, and the Markdown exactly as written. The name says what the press does to the
  // conversation: nothing, which is why this is the one control on the strip with no arm and no confirm.
  copyMessage: "Copy",
  copyMessageName: "Copy this message: its own words only, without the name or the time",
  // The confirmation, for the moment after the press. Two words rather than a sentence about success,
  // because it is read while the player is already looking somewhere else; it is a `role="status"`
  // line that removes itself, never a state the row settles into.
  copyNotice: "Copied to clipboard.",
  // The other outcome, said out loud rather than swallowed: the clipboard API is absent (a page served
  // over plain http has no `navigator.clipboard`) AND the selection fallback was refused, so the words
  // are still on screen and the player is told how to take them.
  copyNoticeFailed: "Could not copy. Select the message text and copy it by hand.",
  // The overflow: the row's low-frequency and destructive entries (rewind, fork, delete) behind one trigger,
  // so a short reply's strip is copy, the pager and Regenerate rather than a second block of buttons. It is
  // a disclosure and not a menu role: the three entries inside it are ordinary buttons in the tab order, and
  // a `role="menu"` would promise arrow-key navigation this control does not implement. Escape closes it and
  // puts the focus back on this trigger.
  moreActions: "More actions for this message",
  // The Host's own name for the greeting variant a new chat opened on: it labels
  // the greeting set's entries `Default` / `Alternate N` (the card's own 1-based
  // order). The catalogue carries that vocabulary so a zh-CN UI never prints the
  // Host's English literal. `{{index}}` is the card's own order, not the set
  // position the indicator already shows beside it.
  openingVariantDefault: "Default",
  openingVariantAlternate: "Alternate {{index}}",
  // The other half of the same fact, for the moment the choice is gone: the Host seals an opening
  // on the first row that is not it (`openingLockedAtEventIdOf`), so the switcher above simply
  // disappears. The row it disappears from is where the player looks, so the sentence stands there
  // and names the one place another opening is still available - a NEW Chat, which is a second
  // conversation rather than a rewrite of this one.
  problemBootstrapUnavailableTitle: "Unable to open chat",
  problemBootstrapUnavailableDetail: "Startup handoff unavailable. Please reopen GameBuddy.",
  // Three faults a player meets while a chat cannot be read, and three headings: the card's `<h1>` is
  // what a player reads first and compares between two failures, so a heading it shares with another
  // fault is the card saying nothing where it must say what. The retryable refusal clears itself, the
  // reconciliation needs the read taken again, and the internal error is this build's own fault with a
  // code in the detail below.
  problemTemporarilyUnavailableTitle: "Chat is not ready yet",
  problemTemporarilyUnavailableDetail: "The chat state is temporarily unavailable.",
  problemReconciliationFailedTitle: "Chat needs to be read again",
  problemReconciliationFailedDetail: "The chat state could not be safely reconciled.",
  problemSessionExpiredTitle: "This page has expired",
  problemSessionExpiredDetail: "The GameBuddy run behind this chat has ended. Restart GameBuddy to continue.",
  problemRouteUnavailableTitle: "Unable to reach chat",
  problemRouteUnavailableDetail: "This GameBuddy build does not serve what was requested. Update GameBuddy or refresh.",
  // The problem screen's one control, whose call the shell owns: it re-reads the composed state the
  // screen came from, so it says what it does rather than naming a mechanism.
  problemRetryRead: "Read it again",
  // The step, in the card's own words, for every failure whose answer is not a control this card
  // can draw. `problemStepElsewhere` is the one that names a control on the surface the refusal came
  // from: the sentence above it already says which one, and this line is what keeps the card from
  // reading as a dead end. The `SelfHeals` three say the condition ends by itself, the
  // `OutsideSurface` three say where the step is instead, and the `NoStep` three say what makes the
  // request impossible - a step the player was promised and cannot take is worse than this.
  problemStepElsewhere: "The step is the control this sentence names. GameBuddy has no second one for it.",
  problemStepSelfHealsHostRetries: "Nothing to press: GameBuddy finishes what it is doing, and this clears on its own.",
  problemStepSelfHealsStreamResumes: "Nothing to press: GameBuddy reconnects on its own and the page catches up.",
  problemStepOpenSettings: "The step is in Settings: open Settings from the bar and change it there.",
  problemStepRetryBootstrap: "The step is a fresh start: open GameBuddy again.",
  problemStepRestartGamebuddy: "The step is a fresh GameBuddy: start it again, then open the page it shows.",
  problemStepNoStepOverACeiling: "Nothing here can change this: what you are saving is over a size GameBuddy keeps.",
  problemStepNoStepAlreadyTrue: "Nothing to do here: this is already the state you asked for.",
  problemStepNoStepNotThisArtifact:
    "Nothing here can change this: what this names is not something GameBuddy can act on.",
  // The card for a fault this build cannot name. Three parts, and no code: what happened, the honest
  // reason (we do not know which check failed - that is what an unnamed fault is), and the two steps
  // left. The code the error really carried is not lost - it stays on the error for the record, and
  // `problemTextWithCode`'s own rule says a code is contract vocabulary and never part of the sentence.
  problemInternalErrorTitle: "Something failed inside GameBuddy",
  problemInternalErrorDetail:
    "Something inside GameBuddy broke, rather than in your chats. Nothing here can say which part, and GameBuddy has recorded it. Read it again, and if it comes back the same way, quit GameBuddy from the tray icon (Quit GameBuddy) and open it again.",
  // The mount's own five causes (`composedBootstrapProblemView`). A failed first read has no session
  // behind it, so these are the only problem sentences that must name what is missing - the chats,
  // never "the app". Four of them are a step the card's own read cannot change: the read asks the
  // same Host the same question and the answer is already settled. The fifth is the one 409 that can
  // go either way - a producer that named the check it failed versus one that named nothing - so it
  // is two sentences, and neither says anything about the game: the mount that reads them holds no
  // `connectionStatus` to know whether it is still running.
  problemBootHostNotAnsweringTitle: "GameBuddy is not answering",
  problemBootHostNotAnsweringDetail:
    "The GameBuddy that serves this page is not running, so there are no chats to read here. Start GameBuddy from its tray icon, then open the page it shows.",
  problemBootChatsUnreadableTitle: "GameBuddy cannot open your chats",
  problemBootChatsUnreadableDetail:
    "GameBuddy is running, but it could not read the conversation it was started on, so this page has nothing to show. Reading it again repeats the same read: quit GameBuddy from its tray icon, start it again, and if this page comes back the same way, send the report its launch window names.",
  problemBootChatsUnreadableForNowTitle: "GameBuddy could not read your chats this time",
  problemBootChatsUnreadableForNowDetail:
    "GameBuddy is running and answered this page, but the read of the conversation it was started on failed, and nothing said what broke. Nothing here says the conversation is gone, so read it again.",
  problemBootNoChatTitle: "There is no chat to open",
  problemBootNoChatDetail:
    "The start that opened this page named no conversation, and this page cannot make one. Reading it again finds the same nothing: start GameBuddy again from its tray icon, and if it stops at the same place, send the report its launch window names.",
  problemBootPageMismatchTitle: "This page and this GameBuddy do not match",
  problemBootPageMismatchDetail:
    "The page that opened and the GameBuddy answering it do not agree on what a chat read is, so no chat can be shown here. Close this page and start GameBuddy again; if the same page comes back the same way, update GameBuddy.",
  // The rewind refusals, one sentence each: which row is gone, which view has moved, which point is
  // the greeting, and whether a reply is still being written.
  problemChatMessageNotFoundTitle: "That message is gone",
  problemChatMessageNotFoundDetail:
    "This conversation no longer has that message. Read it again and pick another point to rewind to.",
  problemChatMessageRevisionConflictTitle: "The conversation moved",
  problemChatMessageRevisionConflictDetail: "This message is no longer where it was. Refresh the chat and try again.",
  // The variant removal's own refusal: the position has one attempt left, and a reply with no words is
  // not a state this conversation has.
  problemChatSwipeLastVariantTitle: "That is her only reply",
  problemChatSwipeLastVariantDetail:
    "This message has no other version to fall back on. To remove the reply itself, delete the message.",
  problemChatRewindOpeningRetainedTitle: "That is the opening",
  problemChatRewindOpeningRetainedDetail: "The greeting this conversation started on cannot be removed.",
  problemChatRewindTurnActiveTitle: "A reply is still being written",
  problemChatRewindTurnActiveDetail: "Stop the reply that is in flight, then rewind.",
  // The edit's own two refusals: the row is neither the player's own words nor her reply, or a reply is
  // being written from the very text the edit would replace.
  problemChatEditTurnActiveTitle: "A reply is still being written",
  problemChatEditTurnActiveDetail: "Wait for the reply to finish, then edit the message.",
  problemCharacterVoiceTurnActiveTitle: "Leave her wording for after this reply",
  problemCharacterVoiceTurnActiveDetail:
    "Her reply is still being written, and saving her character changes now would leave this conversation describing a state it was never written in. Save again once the reply finishes.",
  // The delete's own three refusals. The last one is not about the player's choice at all: a message
  // the Host never recorded a session entry for cannot be removed on its own, and saying so is
  // better than removing a different part of what the model reads.
  problemChatDeleteOpeningRetainedTitle: "That is the opening",
  problemChatDeleteOpeningRetainedDetail: "The greeting this conversation started on cannot be deleted.",
  problemChatDeleteTurnActiveTitle: "A reply is still being written",
  problemChatDeleteTurnActiveDetail: "Wait for the reply to finish, then delete the message.",
  problemChatDeleteBindingUnavailableTitle: "This one cannot be deleted",
  problemChatDeleteBindingUnavailableDetail:
    "GameBuddy never recorded which part of the model's memory this message is, so it cannot remove only this one. Messages sent from now on can be deleted.",
  // Her reply outlived the line it answered. Not a failure of the model or of the connection: the question
  // this reply was the answer to is gone, so there is nothing left to ask again - and the sentence names
  // the two things the player can still do rather than only saying the operation was refused.
  problemChatRegenerateAnchorUnavailableTitle: "This reply cannot be written again",
  problemChatRegenerateAnchorUnavailableDetail:
    "The message it answered is no longer in the conversation, so there is nothing to ask again. Write a new line to carry on, or delete this reply.",
  // The branch's own three refusals. The last one is not a failure at all: the greeting is not an
  // exchange, so there is nothing on its other side to explore.
  problemChatForkTargetNotFoundTitle: "That message is not here any more",
  problemChatForkTargetNotFoundDetail: "Reload the conversation and branch from a message you can see.",
  problemChatForkTurnActiveTitle: "A reply is still being written",
  problemChatForkTurnActiveDetail: "Wait for the reply to finish, then branch from here.",
  problemChatForkOpeningRetainedTitle: "This is the opening",
  problemChatForkOpeningRetainedDetail:
    "The greeting this conversation started on is not an exchange, so there is nothing to branch from here. Branch from one of the messages.",
  // The families the contract's remaining problem codes fall into - see `composed-problem-view.ts`,
  // which maps every member of the union to one of them. A family is one fact and one next step: the
  // ten compare-and-set refusals say what the change was based on moved, the four in-progress ones say
  // to wait, the five "not found" ones say the thing is gone. A refusal whose meaning differs from its
  // neighbours keeps its own pair.
  problemRevisionConflictTitle: "This changed while you were working",
  problemRevisionConflictDetail:
    "The conversation moved on since the page read it, so your change was not applied. Reload the chat to see the current state, then try again.",
  problemStillRunningTitle: "Something is still running",
  problemStillRunningDetail:
    "GameBuddy is still working on the last thing you asked. Wait for it to finish, then try again.",
  problemRepeatNotMatchedTitle: "That was not repeated",
  problemRepeatNotMatchedDetail:
    "GameBuddy could not match this to your earlier attempt, so it did not run it again. Reload the chat and try again.",
  problemNoSuchItemTitle: "That is not there any more",
  problemNoSuchItemDetail:
    "What this names is gone — it was removed or replaced. Refresh and choose again from what is shown.",
  problemServiceUnavailableTitle: "GameBuddy is not available right now",
  problemServiceUnavailableDetail:
    "One of GameBuddy's own services could not be used just now, so the chat could not go on. Try again in a moment.",
  // A closed Chat service is not an outage of one: nothing was unusable, the service this page was talking
  // to has gone away, and asking again reaches the same closed door until GameBuddy is started again. The
  // step is therefore the restart, not the card's own read.
  problemChatServiceClosedTitle: "This chat was closed",
  problemChatServiceClosedDetail:
    "GameBuddy closed the service this chat was running in, so nothing can be sent in it. Start GameBuddy again and open the chat it gives you.",
  problemStreamResyncTitle: "The live updates lost their place",
  problemStreamResyncDetail:
    "GameBuddy stopped receiving this chat's live updates, so the page is out of date. Reload the chat to catch up.",
  problemRequestRejectedTitle: "GameBuddy could not accept that",
  problemRequestRejectedDetail:
    "The request could not be taken as it was sent. Reload the chat and try again; if it carried a file or a long text, send a smaller one.",
  problemAuthoredContentInvalidTitle: "That text cannot be saved",
  problemAuthoredContentInvalidDetail:
    "What you wrote is not something GameBuddy can keep as it stands - it may be too long, or missing a field it needs. Change it and save again.",
  problemImportFormInvalidTitle: "The import could not go on",
  problemImportFormInvalidDetail:
    "The details submitted for this import are not ones GameBuddy can accept. Start the import again from the file.",
  problemCardImportRejectedTitle: "That file is not a character card",
  problemCardImportRejectedDetail:
    "GameBuddy could not read it as a Tavern character card. Check that it is the right file, then choose it again.",
  problemCardTooLargeTitle: "Her records do not fit a card",
  problemCardTooLargeDetail:
    "A Tavern card GameBuddy can import will not hold everything saved for her, and trying again will not make it fit.",
  problemExportTooLargeTitle: "This chat is too large to export",
  problemExportTooLargeDetail: "This chat is too large to export as one file.",
  problemCardImageAbsentTitle: "She has no picture to put in it",
  problemCardImageAbsentDetail:
    "A PNG card has to carry a picture, and she has none. Export the JSON card instead - it carries her records without one.",
  problemAvatarRejectedTitle: "That picture was not kept",
  problemAvatarRejectedDetail:
    "Her picture has to be a complete PNG within GameBuddy's size limit. Choose a smaller, complete PNG.",
  problemRecordUnreadableTitle: "Her saved record could not be read",
  problemRecordUnreadableDetail:
    "What GameBuddy has stored for this companion is incomplete or damaged. Nothing you change here can be saved until it is repaired.",
  problemCompanionInPlayTitle: "She is the companion in play",
  problemCompanionInPlayDetail:
    "The conversation you have open is hers, so she cannot be removed. GameBuddy starts with her; a different companion can only be the one in play from a start-up that names her.",
  problemCompanionAlreadyInPlayTitle: "She is already the companion in play",
  problemCompanionAlreadyInPlayDetail:
    "There is nothing to record: she is the one this installation already plays. Pressing her again changes nothing.",
  problemCompanionSwitchSessionTitle: "A game is using her",
  problemCompanionSwitchSessionDetail:
    "The game you have running is bound to the companion it started with, so the choice was not recorded. Stop the game first, then choose her again.",
  problemOpeningLockedTitle: "The opening is already set",
  problemOpeningLockedDetail:
    "This conversation has already started, so the greeting it opened on can no longer change. Start a new chat to open on a different one.",
  problemOpeningNotReviewableTitle: "This chat has no openings to choose",
  problemOpeningNotReviewableDetail:
    "This conversation did not open on a reviewed greeting set, so there is no other opening to switch to.",
  problemOpeningVariantGoneTitle: "That opening is gone",
  problemOpeningVariantGoneDetail:
    "The greeting you picked is not part of this conversation's greeting set any more. Reload the chat to see the openings it has.",
  problemWorldBookAbsentTitle: "She has no world book yet",
  problemWorldBookAbsentDetail:
    "There is no world book saved for her, so this change had nothing to update. Save a new one to start it.",
  problemWorldBookBindingPartialTitle: "The book saved, but the chats did not follow",
  problemWorldBookBindingPartialDetail:
    "The new version is saved, but the chats that used the previous one could not be moved onto it. Reload to see where those chats stand.",
  problemWorldInfoTitleTakenTitle: "That title is already used",
  problemWorldInfoTitleTakenDetail:
    "A World Info entry already has this title. Give this one a different title and save again.",
  problemWorldInfoInUseTitle: "A chat is still reading this",
  problemWorldInfoInUseDetail:
    "The conversation in use reads this World Info entry, so it cannot be deleted. Untie it from the chat first, then delete it.",
  problemConnectionNotReadyTitle: "That connection is not ready",
  problemConnectionNotReadyDetail:
    "GameBuddy has not confirmed this connection answers yet. Test it, then make it the one in use.",
  problemConnectionConflictTitle: "The connection list moved",
  problemConnectionConflictDetail:
    "The connections changed since the page read them, or this is the connection in use and cannot be removed. Reload and try again.",
  problemConnectionLimitReachedTitle: "There are as many connections as GameBuddy keeps",
  problemConnectionLimitReachedDetail:
    "GameBuddy keeps a limited number of connections. Remove one before adding another.",
  // The game surface's own refusals. The composed shell serves two contracts: the tavern
  // `ProblemCode` above and `game_browser_api/v1`
  // (`host/src/game-browser-contract/index.ts`), whose codes name game facts the chat's
  // sentences cannot state - a connection generation that moved, an unconfirmed cabin handoff,
  // a cabin choice that expired. One pair per fact, and the next step that fact asks for.
  // `problem-code-gate.test.mjs` (`problem-code.8`/`problem-code.9`) drives every member of that
  // union through this catalogue and pins the client's mirror to the Host's declaration, so a
  // code added to the contract fails the gate until it has words here.
  gameProblemUnavailableTitle: "The game did not go ahead",
  gameProblemUnavailableDetail:
    "GameBuddy could not carry out this step of the game. What this page shows is the last state it read from the game; check Game installation, then try again.",
  // The wrapper the Host answers with when a step of the game's own lifecycle failed. The bounded
  // `stardew_*` cause it registers says which step, and that name is for the record and for a report:
  // a player cannot act on it, so what reaches the sentence is the clause `humanizeProblemCause`
  // picks for it - and when we do not know the cause, the clause says exactly that instead of
  // guessing one. The raw name never appears; `player-vocabulary.8` drives every declared cause
  // through this sentence to hold that.
  gameProblemUnavailableCauseDetail:
    "GameBuddy could not carry out this step of the game: {{cause}}. What this page shows is the last state it read from the game; check Game installation, then try again.",
  // The honest fallback: we do not know, we say we do not know, and the sentence it sits in carries
  // the step. A fallback that guessed a cause would be the invention this whole lane exists against.
  gameCauseUnknown: "nothing here says which step it was",
  gameProblemNotRepeatedTitle: "That was not repeated",
  gameProblemNotRepeatedDetail:
    "GameBuddy could not match this to your earlier attempt, so it did not run it again. Reload the game page, then start the action again.",
  gameProblemClosedTitle: "This game page has ended",
  gameProblemClosedDetail:
    "GameBuddy ended this game page, so there is nothing left to act on. Open the game again from GameBuddy.",
  gameProblemRequestRejectedTitle: "GameBuddy could not accept that",
  gameProblemRequestRejectedDetail:
    "The request could not be taken as it was sent. Reload the game page and try again.",
  gameProblemRouteUnavailableTitle: "Unable to reach the game",
  gameProblemRouteUnavailableDetail:
    "This GameBuddy build does not serve that game route. Update GameBuddy or refresh.",
  gameProblemStateUnavailableTitle: "The game is not available right now",
  gameProblemStateUnavailableDetail:
    "GameBuddy could not read or settle the game's own state just now. Reload the game page to see where it stands, then try again.",
  gameInstanceExited: "Ended (exit code {{code}})",

  // Characters (design/28 §2) — companion library + persona/scenario/greeting
  charactersTitle: "Characters",
  charactersUnavailable: "Character management is unavailable in this profile.",
  companionListTitle: "Companions",
  companionListEmpty: "No companions yet.",
  companionCurrent: "current",
  companionCreateTitle: "New companion",
  companionCreateHint: "Give her a name; GameBuddy fills in the rest of who she is.",
  companionCreateSubmit: "Create companion",
  companionDetailTitle: "Companion details",
  companionDetailName: "Name",
  personaEditTitle: "Your Persona",
  personaEditHint: "How you want the companion to see you.",
  personaPresentHint: "Present",
  personaNotPresent: "No persona saved yet.",
  personaSave: "Save Persona",
  scenarioEditTitle: "Scenario",
  scenarioEditHint: "The setting the companion assumes.",
  scenarioNotPresent: "No scenario saved yet.",
  scenarioSave: "Save Scenario",
  greetingEditTitle: "Greeting",
  greetingEditHint: "Opening lines the companion can say.",
  greetingNotPresent: "No greeting saved yet.",
  greetingSave: "Save Greeting",
  greetingVariantLabel: "Variant label",
  greetingVariantText: "Variant text",
  greetingAddVariant: "Add variant",
  authoredContentSaving: "Saving…",
  authoredContentSaved: "Saved.",
  authoredContentError: "Could not save. The content changed elsewhere; reload and retry.",
  chatRetentionArchive: "Archive",
  chatRetentionTrash: "Trash",
  chatRetentionFailed: "The chat lifecycle could not be changed.",
  cardImportTitle: "Import card",
  cardImportHint:
    "Paste a character card here - the card's own JSON text. You see what she comes with before she is created.",
  cardImportStage: "Review card",
  cardImportStaging: "Reviewing…",
  cardImportFieldsTitle: "Included fields",
  cardImportDispositionsTitle: "Not included",
  cardImportReviewSelectionTitle: "Review before creating",
  cardImportReviewSelected: "Confirm & create companion",
  cardImportConfirming: "Creating…",
  cardImportCreated: "Imported companion created.",
  cardImportError: "The card could not be imported. Paste a valid character card and try again.",
  cardImportLongHint:
    "This description is long ({{chars}} characters), so it takes more of her attention on every reply.",
  cardImportHistoryTitle: "Import history",
  cardImportHistoryHint: "Every confirmed import and what it kept or dropped, by class.",
  cardImportHistoryEmpty: "No confirmed imports yet.",
  cardImportHistoryFailed: "The import history could not be read.",

  // Preset surface (design/architecture/tavern-preset-compatibility.md §2.1, §2.5, §4). A preset is
  // read-only, so every line here states a fact about the assembly rather than offering a control.
  presetsPanel: "Presets",
  /**
   * The control that opens the readout, which is no longer a bar entry: it sits in the Settings
   * surface's disclosure. It carries the destination's own name so the button and the page it
   * opens are one fact, with a verb in front because a button that repeats a heading beside that
   * heading names nothing it does.
   */
  presetsOpen: "Presets",
  /**
   * The readout's way back. Settings opened it, so Settings is where it returns: the surface is a
   * full-region page reached from a disclosure, and a player who is done reading has no other exit
   * than the bar. It names the destination rather than the gesture, because "Back" alone says
   * nothing about where the press lands.
   */
  presetBackToSettings: "Back to Settings",
  presetReadOnlyHint:
    "Import SillyTavern JSON presets, choose which preset is active, enable or disable prompt entries, export the original JSON, or remove unused presets.",
  presetImportButton: "Import preset",
  presetImportFileLabel: "Choose preset JSON file",
  presetBind: "Enable",
  presetUnbind: "Disable",
  presetExport: "Export",
  presetDelete: "Delete",
  presetDeleteConfirmPrompt: "Delete preset {{name}}?",
  presetDeleteConfirmYes: "Delete",
  presetDeleteConfirmNo: "Cancel",
  presetEntryEnable: "Enable",
  presetEntryDisable: "Disable",
  presetEntryEnabledNotice: "Enabled prompt entry.",
  presetEntryDisabledNotice: "Disabled prompt entry.",
  presetTreeMasterTitle: "Preset master (shared across Chat and Game)",
  presetTreeChatTitle: "Chat branch",
  presetTreeGameTitle: "Game branch",
  presetTreeBranchEmpty: "No separate entries in this branch; inherits from preset master.",
  presetTreeGameFallbackHint:
    "Third-party SillyTavern preset without Game entries: Chat uses this preset, while Game keeps built-in Stardew embodied guardrails.",
  presetTreeGameActiveHint: "Bound to both Chat and Game (uses dedicated Game branch when playing).",
  presetBoundNotice: "Updated active preset.",
  presetImportedNotice: "Imported preset {{name}}.",
  presetExportedNotice: "Saved {{file}}.",
  presetDeletedNotice: "Deleted preset.",
  presetImportInvalid: "That file is not a valid preset JSON.",
  presetImportDuplicate: "A preset with that name is already imported.",
  presetActionFailed: "The preset could not be updated.",
  presetEntriesLine: "{{enabled}} / {{total}} enabled",
  presetDisabledTitle: "Disabled entries",
  presetDisabledNone: "No entry is switched off.",
  presetUnfilledTitle: "Empty markers",
  presetUnfilledNone: "Every marker has a content source.",
  presetMacrosTitle: "Unsupported macros",
  presetMacrosNone: "Every macro this preset spells is implemented.",
  presetDepthTitle: "Insert depth",
  presetDepthLine: "{{count}} blocks at depths {{depths}}",
  presetDepthNone: "No entry is injected at a depth.",
  presetEmpty: "No preset has been imported yet.",
  presetReadFailed: "The preset could not be read.",
  presetReplyUnreadable: "GameBuddy could not make sense of the preset it was given.",
  presetActiveNone: "No preset is in use: none is chosen, so this chat's requests go out without one.",
  presetActiveBound: "In use: {{preset}} - its switched-on entries are used in this chat's requests.",
  presetActiveMissing: "{{preset}} is bound but is no longer imported: import it again, or bind another preset.",
  presetActiveUnreported:
    "GameBuddy did not report which preset is in use, so this build cannot say whether these requests go through one.",
  presetSamplingTitle: "Active sampling",
  presetSamplingHint:
    "What each sampler key is actually sent as, and which layer decided it: a preset value can be overridden by the model or the thinking level, and a key nobody sets is simply left out.",
  presetSamplingUnavailable:
    "Sampling not measured: no composed model exists for this preset yet, so nothing states what would be sent.",
  presetNotAppliedTitle: "Managed items",
  presetNotAppliedNone: "This preset states no field this product recognises and leaves out.",
  presetNotAppliedReasonModelOwnedSetting:
    "is not sent: the context window and output reserve belong to the selected model.",
  presetNotAppliedReasonHostOwnedTransport:
    "is not sent: this product always streams, so the choice is not the preset's to make.",
  presetNotAppliedReasonNoValueToSend:
    'is not sent: SillyTavern writes -1 for "pick randomly", so there is no seed there to send.',
  presetNotAppliedReasonOneCompletionPerCall: "is not sent: one completion per call is how this product asks.",
  samplingTemperatureTitle: "Sampler temperature",
  samplingTemperatureHint:
    "The temperature every request is sent at. A reply that starts repeating itself is usually too hot; leaving this empty sends whatever the preset in force says.",
  samplingTemperatureField: "Temperature",
  samplingTemperatureFromPreset: "Empty: follow the preset",
  samplingTemperatureRange: "Between {{min}} and {{max}}.",
  samplingTemperatureOutOfRange: "Enter a number between {{min}} and {{max}}, or leave it empty to follow the preset.",
  samplingTemperatureEffective:
    "Takes effect the next time a Chat or Game starts: one already running keeps the temperature it began with.",
  samplingTemperatureSave: "Save temperature",
  samplingTemperatureUnavailable:
    "This version of GameBuddy does not offer the sampler setting, so it cannot show or change it.",

  // Shell (design/104 §2): single contextual drawer, panel groups.
  chatPanel: "Chat",
  gamePanel: "Game",
  chatsPanel: "Sessions",
  chatsSearchPlaceholder: "Search sessions…",
  chatsImport: "Import chat",
  chatsImportFileLabel: "Choose chat file (.jsonl or .json)",
  chatsImportSuccess: "Imported {{count}} message(s).",
  chatsImportSuccessSkipped: "Imported {{count}} message(s) ({{skipped}} skipped).",
  chatsImportFailed: "Could not import this chat file.",
  chatsImportBatchSummary: "Imported {{ok}}/{{total}} chat(s) ({{messages}} messages).",
  chatsImportBatchWithIssues:
    "Imported {{ok}}/{{total}} chat(s) ({{messages}} messages; {{skipped}} skipped, {{failed}} failed).",
  chatsImportFileFailure: "{{file}}: {{reason}}",
  chatsImportBatchFailedFiles: "Failed files: {{failures}}",
  chatsImportRefreshFailed: "The imported chat could not be refreshed in this list. Reload the page to see it.",
  chatSearchOpen: "Search in chat",
  chatSearchPlaceholder: "Search messages…",
  chatSearchNoResults: "No matches",
  chatSearchPrev: "Previous match",
  chatSearchNext: "Next match",
  shellMaintenanceTitle: "Updates & diagnostics",
  shellMaintenanceHint: "Check for a newer GameBuddy release, or open the folder that holds diagnostic logs.",
  shellMaintenanceCheckUpdate: "Check for updates",
  shellMaintenanceCheckingUpdate: "Checking for updates…",
  shellMaintenanceUpdateCompleted: "Update check finished.",
  shellMaintenanceOpenDiagnostics: "Open diagnostics",
  shellMaintenanceOpeningDiagnostics: "Opening diagnostics…",
  shellMaintenanceDiagnosticsRequested: "Asked GameBuddy to open the diagnostics folder.",
  shellMaintenanceDiagnosticsOpened: "Opened the diagnostics folder.",
  shellMaintenanceAttachedExternalHost:
    "Another GameBuddy window is already running this game. Close it from its tray icon or window, then check for updates here.",
  shellMaintenanceUnavailable:
    "Updates and diagnostics are not available right now. Close GameBuddy completely, open it again, and try once more.",
  shellMaintenanceNotFound:
    "This GameBuddy version does not include that action. Update GameBuddy to the newest version and try again.",
  shellMaintenanceNetwork: "Could not reach GameBuddy. Check your connection and try again.",
  shellMaintenanceFailed: "That did not finish. Close GameBuddy completely, open it again, and try once more.",
  charactersPanel: "Characters",
  settingsPanel: "Settings",
  // The Settings surface's three tabs. The middle one is `connectionSettings` (the same two regions the
  // surface has always called by that name), so only the two this split introduces are named here.
  settingsTabPreferences: "Preferences",
  settingsTabAdvanced: "Advanced",
  memoryPanel: "Memory",
  loading: "Loading…",
  chatsEmpty: "No chats yet.",
  untitled: "Untitled",
  memoryEmpty: "No memories yet.",
  selected: "Selected",
  voiceAccepted: "Accepted",
  voiceRevoked: "Revoked",
  voiceUndecided: "Undecided",
  gameStateUnavailable:
    "GameBuddy cannot read your game with this profile. Refresh; if it stays empty, check Game installation.",
  gameGroupConnection: "Connection",
  gameGroupNextStep: "Next step",
  gameGroupSession: "Current game",

  // Game facts. Every value is a localized player outcome; the raw Host enum
  // (`connected_idle`, `state_unavailable`, ...) is never rendered (design/104 §10).
  gameFactConnection: "Connection",
  gameFactInstance: "Game",
  gameFactWorld: "World",
  gameFactSave: "Save",
  gameFactCompatibility: "Compatibility",
  gameFactCapabilities: "Abilities",
  gameFactExecution: "Execution",
  gameFactOutcome: "Last result",
  gameValueNone: "None",
  gameCapabilityCount: "{{count}} available",
  gameCapabilitiesUnavailable: "Waiting for the game",

  gameConnectionNone: "No game connection",
  gameConnectionDiscovering: "Looking for your game…",
  gameConnectionLaunchPending: "Starting your game…",
  gameConnectionAttachPending: "Connecting your companion…",
  gameConnectionCompatibilityWarning: "This game version needs attention",
  gameConnectionAwaitingConfirmation: "Waiting for your confirmation",
  gameConnectionConnecting: "Connecting your companion…",
  gameConnectionConnectedIdle: "Connected",
  gameConnectionActive: "Connected, companion playing",
  gameConnectionStopping: "Stopping…",
  gameConnectionReconnecting: "Reconnecting…",
  gameConnectionSyncing: "Syncing…",
  gameConnectionStopped: "Stopped",
  gameConnectionFailed:
    "Her connection to the game dropped. It comes back by itself; if it does not, start the game again.",
  gameConnectionDisconnected: "Disconnected",

  gameInstanceNone: "Not running",
  gameInstanceLaunching: "Starting…",
  gameInstanceRunning: "Running",
  gameInstanceStopped: "Stopped",
  gameInstanceCrashed: "Stopped unexpectedly",
  gameInstanceUnread: "Not read yet",

  gameCompatibilityUnchecked: "Not checked yet",
  gameCompatibilityCompatible: "Compatible",
  gameCompatibilityIncompatible: "Not compatible",
  gameCompatibilityWarning: "Needs attention",

  gameAuthorityUnavailable: "She is not taking actions right now. Resume actions when you want her to carry on.",
  gameAuthorityActive: "Companion can act",
  gameAuthorityPaused: "Paused",

  gameOutcomeNone: "No activity yet",
  gameOutcomeSucceeded: "Completed successfully",
  gameOutcomeFailed: "She did not finish that. Ask her again if you want her to retry.",
  gameOutcomeCancelled: "Stopped by you",

  // Installation discovery (design/104 §5.1). The panel's `data-state` stays the
  // typed state for the tests; the text a player reads is one of these.
  gameInstallationAria: "Game installation setup",
  gameInstallationTitle: "Game installation",
  gameInstallationNotConfigured: "GameBuddy needs to find your Stardew Valley installation.",
  gameInstallationLoading: "Looking for your Stardew Valley installation…",
  gameInstallationCandidates: "We found possible installations. Choose one to connect.",
  gameInstallationConfirming: "Confirming the installation…",
  gameInstallationRetrying: "Searching again…",
  // The folder picker's own wait. It says what the request is waiting for and where to look, and
  // not "a window is open": the Host publishes nothing while the helper's dialog is alive
  // (`host/src/windows-stardew-folder-picker/index.ts:198-213`), so a claim about the screen would
  // be one the panel cannot support.
  gameInstallationPickerWaiting:
    "Waiting for the folder window to close. If you can't see it, it may have opened behind this window.",
  gameInstallationCancelled: "Search cancelled.",
  gameInstallationSourceUnavailable:
    "GameBuddy cannot look for your game right now. Try again in a moment; if it keeps refusing, quit GameBuddy from the tray and open it again.",
  gameInstallationNoCandidates: "No Stardew Valley installation was found.",
  gameInstallationResultUnavailable: "We couldn't read the installation search result.",
  // A copy the player HAS, found by the Microsoft Store / PC Game Pass channel, in the folder the
  // Xbox app installs without mod support (`stardew-game-install/microsoft-store-source.ts`). The
  // sentence states what is true of that copy and names the route that works - a copy SMAPI can be
  // installed beside, or no companion - rather than borrowing the mod-loader sentence, whose fix
  // cannot be carried out in that folder.
  gameInstallationCannotLoadMods:
    "We found Stardew Valley, but it is the Microsoft Store / PC Game Pass copy, and that folder cannot load mods. To play with the companion, use a copy you can install SMAPI into — the Steam or GOG version, or a folder you choose yourself — or play Stardew Valley without it.",
  gameInstallationModLoaderPresent: "SMAPI ready",
  // The chip above says the loader is missing; this is the player's way to it. It names the loader and the
  // site it opens rather than saying "click here", because the sentence is the only thing that tells a
  // player what a link in a row of chips will do.
  gameInstallationModLoaderAcquire: "Install SMAPI (opens smapi.io)",
  gameInstallationModLoaderMissing:
    "We found Stardew Valley, but there is no mod loader (SMAPI) in that folder. Install SMAPI, then find again — or choose a game folder that already has it.",
  // The one-click mod-loader install. Every string here is an outcome the Host actually
  // reports, and each names the player's own next step rather than a code.
  // The Steam launch option, with the one step a player has to do by hand in Steam itself.
  // Whether the companion Mod is in the player's game folder. A loader without it loads nothing,
  // so these are shown beside the loader outcome rather than being folded into it.
  gameCompanionModReady: "The companion Mod is in your game folder. Stardew Valley can load it now.",
  // The third answer, and the one that keeps silence from reading as success: a registration reply that did
  // not mention the Mod says nothing at all about whether it is there.
  gameCompanionModNotReported:
    "We didn't get an answer about the companion Mod, so we can't say whether it is in your game folder. If the companion does not appear in the game, check the Mods/GameBuddy folder.",
  gameCompanionModLoaderMissing: "The companion Mod needs SMAPI first. Install SMAPI, then try again.",
  gameCompanionModModsDirectoryMissing:
    "That game folder has no Mods directory. Start the game once through SMAPI so it creates one, then try again.",
  gameCompanionModModsDirectoryNotWritable:
    "The game's Mods directory cannot be written to. Close Stardew Valley and any mod manager, then try again.",
  gameCompanionModForeignModPresent:
    "The Mods/GameBuddy folder belongs to another Mod. GameBuddy will not replace someone else's folder.",
  gameCompanionModManifestUnreadable: "The Mods/GameBuddy folder is there but unreadable. Delete it and install again.",
  gameCompanionModConsentRequired:
    "A newer GameBuddy Mod is already installed. GameBuddy will not replace it without being told to.",
  gameCompanionModGameMissing: "The game folder is no longer where it was. Choose it again.",
  gameCompanionModChoiceRequired: "Several Stardew Valley installations were found. Choose the one to use.",
  gameCompanionModUnavailable:
    "This build of GameBuddy does not carry the companion Mod. Reinstall GameBuddy and try again.",
  // The other selection refusal a player can fix. The file name is what they look for in
  // their folder; the sentence says what to do rather than only what is wrong.
  gameInstallationNotStardewInstallation:
    "That folder is not a Stardew Valley installation. Choose the game folder that contains Stardew Valley.exe.",
  // The third selection refusal a player can fix, and the one about the path rather than its
  // content: a shortcut, a junction or a virtual folder names the game without being where it
  // lives, and the Mod is loaded from the real folder. The sentence names the shapes a player
  // actually has - a desktop shortcut, a Mod Organizer 2 instance - and what to pick instead.
  gameInstallationReparsePoint:
    "That folder is a shortcut, a junction or a virtual folder (for example a folder managed by Mod Organizer 2). Choose the game's real installation folder, the one that holds Stardew Valley.exe itself, not a link to it.",
  // A registration that did not finish, for a reason that is not about the folder: GameBuddy is
  // closing, or the write itself failed. It says only that, and asks for the one thing that can
  // work - the sentence used to tell the player to choose another game folder, which named a cause
  // the Host had not found (2026-11-19: the folder was registered and fine).
  gameInstallationSelectionUnavailable:
    "GameBuddy could not finish registering that folder. Try again; the folder itself was not refused.",
  // The registration the player just asked for is done. A scan after a
  // registration finds nothing left to offer, so this sentence is the only place
  // the outcome exists; it says what the panel will not do (nothing here) and what
  // the player does next (the two steps on the game panel above it).
  gameInstallationConfirmed: "Confirmed. Next, enable companion play and set up Stardew Valley, then load your farm.",
  gameInstallationExpired: "These search results expired. Search again.",
  gameInstallationError:
    "The search for your game stopped unexpectedly. Try it again; if it stops in the same place, choose the folder yourself.",
  gameInstallationConfirm: "Confirm",
  gameInstallationChooseFolder: "Choose game folder",
  gameModLoaderInstallRequired:
    "This folder has Stardew Valley but no mod loader. Install SMAPI from smapi.io first: it is the loader the companion Mod runs under, and it belongs to its own project, so this app does not ship it.",
  gameModLoaderInstallThenRetry:
    "Once SMAPI is installed in that folder, choose Find again below and the companion Mod is set up automatically.",
  gameInstallationFindAgain: "Find again",
  // Where the scan found an installation, one sentence per source the discovery
  // session declares (`steam-registry | steam-vdf | known-location`,
  // `host/src/windows-stardew-installation-discovery/internal.ts`). The last entry
  // is the honest stand-in for a source this build has no sentence for: the Host
  // published a candidate, so "it was found" is true whatever produced it, while
  // the wire's own member is never player text (design/104 §10).
  gameInstallationSourceSteamRegistry: "Found via Steam",
  gameInstallationSourceSteamVdf: "Found in a Steam library folder",
  gameInstallationSourceKnownLocation: "Found in a common install folder",
  // The GOG proposal source's own channel (`stardew-game-install/gog-source.ts`). It says GOG
  // rather than "another store" because that is the store the player bought the game in, and
  // it is the fact that tells two rows apart when the same folder is also a Steam library.
  gameInstallationSourceGog: "Found via GOG Galaxy",
  gameInstallationSourceOther: "Found on this computer",
  // The row's own name for the game. The Host's `label` is content but it is one
  // fixed English string for every installation (`StardewDiscoverySession.issue`), so
  // a Chinese row built from it carried English while everything around it was
  // translated; the product already names the game in both catalogues, and the wire's
  // own `label` stays as the row's attribution (`data-label`).
  gameInstallationCandidateName: "Stardew Valley",
  // Where that installation is, when several of the same game are offered: the Host
  // publishes the drive and library folder's own name (`D: · SteamLibrary`), and the
  // parentheses are the player's own punctuation rather than the Host's.
  gameInstallationCandidateLocation: "{{name}} ({{location}})",
  // The Host redacts the installation's path and says so in its own English
  // (`host/src/extensions/stardew/provider.ts`); the panel states that fact itself.
  gameInstallationHintPathHidden: "Folder path hidden.",

  // Game data disclosure. The dump is what the composed state route publishes
  // (`game.state.read`), read-only, and the panel says so rather than showing an
  // empty box.
  gameDiagnostics: "Diagnostics",
  gameCompanionPreferences: "Habits & instructions",
  gameDiagnosticsPublished: "Read-only diagnostics for this run.",
  gameDiagnosticsJson: "The game and this run of it, as published",
  gameDiagnosticsUnavailable: "No game data is published for this profile, so there is nothing to show.",
  clientDiagnosticsTitle: "Technical details",
  clientDiagnosticsLogHint: "Recent client diagnostics for this page. Local log files: {{desktopLog}} and {{hostLog}}.",
  clientDiagnosticsEmpty: "No client diagnostics have been recorded yet.",
  clientDiagnosticsJson: "Recent client diagnostics",
  clientDiagnosticsCopy: "Copy diagnostics",
  clientDiagnosticsCopied: "Copied.",
  clientDiagnosticsCopyFailed: "Could not copy automatically. Select the details above and copy them manually.",
  // The one control that holds the app bar's trailing peers on a 400 px strip.
  appBarMore: "More",
  appBarNav: "Main navigation",

  // The companion capability board and the three-step start guide.
  //
  // The board is derived from the capability surface the composed game
  // projection actually publishes (`capabilitySummary`, `role`/`companionName`,
  // `actionAuthority`); it is never a hand-written list of abilities. Every
  // sentence here is player language for one published fact, so a raw enum, an
  // operation id or an ability id is never rendered (design/104 §10).
  gameBoardTitle: "Available actions",
  // The board's one line. Each states one published fact, and the three are three
  // different answers: how much the game says the companion can do, a game that is
  // here and has published nothing, and a session with no game in it at all.
  gameBoardLinePublished: "{{count}} available activities.",
  gameBoardLineAttachedEmpty: "Game connected; waiting for available actions.",
  gameBoardLineNoGame: "Start a game to see what your companion can do here.",
  gameBoardWaiting:
    "The companion's abilities come from the game itself. They appear here once the game reports them for the farm you are playing.",
  gameBoardCompanionTitle: "Companion",
  gameBoardCompanionPresent: "{{name}} is with you in the farm.",
  gameBoardCompanionAbsent: "No companion has taken a cabin in your farm yet.",
  gameBoardAbilitiesPublished: "{{count}} available",
  gameBoardAbilitiesUnpublished: "Nothing published yet",
  gameBoardAbilitiesPublishedDetail: "These are the abilities the game itself reported.",
  gameBoardAbilitiesUnpublishedDetail: "Waiting for the game to report available actions.",
  gameBoardActingActive: "Your companion may act in your farm.",
  gameBoardActingPaused: "Your companion waits for your word before acting.",
  gameBoardActingUnavailable: "Your companion has no way into your farm yet.",

  // --- chat selection lane: switching the mounted Chat is turn-level ---
  chatSelectSwitchedNotice: "Chat switched.",
  // Said when the Host committed the switch and this window could not follow it. Two outcomes, one
  // sentence: the conversation is where the player asked for it, and the list they are standing on
  // is how they reach it - so the move is not reported as done (`chatForkSwitchFailed` is the fork's
  // own case, where what exists is a branch).
  chatSwitchFailed: "The chat switched, but this window could not follow it. Open it again from Chats.",

  // --- optimistic send lane: the sent text is visible before the Host answers ---
  chatSending: "Sending…",

  // --- class A/B action split lane (appended): a focus transfer aborts, a state change waits ---
  // The transient acknowledgement while a Chat switch is in flight. The row stays enabled, so this
  // says the request is out rather than that the switch was refused.
  chatSelectSwitching: "Switching…",
  // The fail-closed answer: the mounted turn could not be aborted, so the runtime deliberately stays
  // where it is instead of being torn down under that turn. The selection itself is recorded.
  chatSelectTurnNotAbortable:
    "The switch is recorded, but this chat still has a reply that cannot be interrupted, so this page stays in the chat you were in until it finishes.",

  // --- ruling-and-ui-defects lane block (U-05): a row's destructive action is a
  // deliberate one. Same shape as the endgame block below it in the product: the
  // first click arms, only the confirm button sends, and the cancel keeps the
  // current state. The words state the consequence and never promise
  // reversibility the action does not have.
  chatRetentionArchiveConfirm:
    "Archive this chat? It moves to the Archived tab where you can restore it anytime; if it is your only active chat, a new one starts in its place.",
  // The chat transcript export: one Chat's own messages as the SillyTavern chat file the Host's
  // interchange produced. The player saves the Host's own bytes and is told what the file does not
  // carry, so a subset is never mistaken for the whole conversation.
  chatExportSaved: "Saved {{file}}.",
  chatExportFailed: "The chat could not be exported.",
  chatExportDropped: "Not in the file: {{fields}}.",
  // The whole-profile backup: one archive of everything the Host declares durable. The hint names
  // what is NOT in it, because a player who reads "backup" and finds their game saves missing would
  // be right to feel misled. A refusal names the authority by the Host's own id: the set of ids is
  // the Host's declaration, and a table of translated names here would silently omit the next one.
  profileBackupTitle: "Profile backup",
  profileBackupHint:
    "One file with your chats, companions, world info, memory and settings. Your game installation, game saves and model credentials are not in it.",
  profileBackupExport: "Save backup file",
  profileBackupBusy: "Saving…",
  profileBackupSaved: "Saved {{file}}.",
  profileBackupUnreadable: "No backup was saved: {{authority}} could not be read.",
  profileBackupFailed: "The backup could not be produced.",
  // The restore half: a saved backup selected back in, validated and queued for the next Host start.
  profileBackupImport: "Restore backup file",
  profileBackupImportBusy: "Restoring…",
  profileBackupImportStaged:
    "Restore queued ({{authorities}} sections, {{entries}} files). Restart GameBuddy to apply.",
  profileBackupImportRefused: "This backup was not accepted: {{reason}}.",
  profileBackupImportRefusedAuthority: " Section: {{authority}}.",
  profileBackupImportFailed: "The backup file could not be imported.",
  profileBackupImportReasonDocumentUnreadable: "the file is not valid backup JSON",
  profileBackupImportReasonFormatUnrecognized: "the file is not a GameBuddy profile backup",
  profileBackupImportReasonManifestInvalid: "the backup file is incomplete or damaged",
  profileBackupImportReasonDeploymentMismatch:
    "the backup belongs to a different companion or a different set of chats and games",
  profileBackupImportReasonAuthoritySetMismatch: "the backup does not list the expected data sections",
  profileBackupImportReasonEntryInvalid: "the backup names a file outside its data section, or has a malformed entry",
  profileBackupImportReasonEntryDigestMismatch: "a file in the backup does not match its recorded checksum",
  profileBackupImportReasonEntrySizeMismatch: "a file in the backup does not match its recorded size",
  profileBackupImportReasonRestoreUnwritable: "the backup could not be written for the next start",
  profileBackupImportReasonApplyFailed: "the queued restore could not be applied at startup",
  profileBackupImportReasonUnknown: "the backup could not be restored",
  chatRetentionArchiveConfirmYes: "Archive",
  chatRetentionTrashConfirm:
    "Move this chat to Trash? It moves to the Deleted tab where you can restore it anytime; if it is your only active chat, a new one starts in its place.",
  chatRetentionTrashConfirmYes: "Move to trash",
  // The same negative as every other destructive pair in the product: `取消`. The verbs above
  // stay specific to what each press does; the way out is one word.
  chatRetentionConfirmNo: "Cancel",

  // --- The player's own Stardew settings ---------------------------------------
  // Each field carries one sentence saying what it changes and when it takes effect.
  // The two "when" facts are different and the sentences say so rather than rounding
  // them into one promise: the action policy is re-read from config.json on a
  // 120-tick throttle (about two seconds at 60 Hz), so it reaches a RUNNING game; the
  // co-op night floor is read once, at embodiment initialisation, so it waits for the
  // next world load. A field that cannot be changed at all is not offered.
  gameSettingsTitle: "Companion settings",
  gameSettingsActionPolicyTitle: "What the companion may do",
  gameSettingsActionPolicyHint:
    "Switch off anything you would rather she never touched. A change takes effect within a few seconds, even while the game is running.",
  // The region's own count line: one sentence, true in every shape, so a player learns how much
  // of the setting is left without reading (or scrolling) twenty-one rows. The three counts are
  // filled from the draft on screen rather than from the Host's record, so the line and the boxes
  // beside it cannot disagree while an edit is unsaved.
  gameSettingsActionPolicySummary: "{{allowed}} of {{total}} allowed · {{withheld}} withheld",
  gameSettingsActionPolicySummaryAllAllowed: "{{allowed}} of {{total}} allowed",
  gameSettingsActionPolicyNonePublished:
    "This game has published no action families, so there is nothing to switch off yet.",
  gameSettingsActionPolicyAllowAll: "Allow all",
  gameSettingsActionPolicyWithholdAll: "Pause all",
  gameSettingsCoopTitle: "Farmers needed before night falls",
  gameSettingsCoopHint:
    "How many players must be online before the companion may end the day. A change takes effect the next time the world loads.",
  gameSettingsWindowModeTitle: "Window mode",
  gameSettingsWindowModeHint: "How her own game window behaves. A change takes effect the next time the world loads.",
  gameSettingsWindowModeVisible: "Visible (present, no focus steal)",
  gameSettingsWindowModeBackground: "Background (hidden, muted, no render)",
  // The one sentence about the world's own name. It is here instead of a field
  // because the game writes the farm name once, at creation: the Wizard's shrine
  // lets a player change their own name and favourite thing on an existing save,
  // but it hides the farm-name box, so no surface in this product may offer a
  // rename. Bilingual by declaration; see the zh catalogue below.
  gameSettingsWorldNameNote: "Your farm's name is chosen when the world is created, and cannot be changed afterwards.",
  gameSettingsSave: "Save settings",
  gameSettingsSaved: "Saved.",
  gameSettingsConflict:
    "Someone else changed these settings first, so yours were not saved. The list below has been refreshed - check it and try again.",
  gameSettingsUnavailable: "These settings could not be read right now.",
  gameSettingsSaveFailed: "These settings could not be saved.",
  gameFamilyFarmingCrops: "Farming: tilling, watering, planting, harvest",
  gameFamilyResourceGathering: "Gathering: forage, wood, stone, artifacts",
  gameFamilyAnimalsPets: "Animals and pets",
  gameFamilyMachinesProcessing: "Machines and what they make",
  gameFamilyCraftingCooking: "Crafting and cooking",
  gameFamilyBuildingsFarmManagement: "Buildings and farm layout",
  gameFamilyInventoryItems: "Backpack and items",
  gameFamilyBodyTools: "Tools",
  gameFamilyMovementNavigation: "Walking on this farm",
  gameFamilyWorldNavigation: "Travel between areas",
  gameFamilyWorldPerception: "Looking around and finding her way",
  gameFamilyTransportWarps: "Minecarts, buses and warp travel",
  gameFamilyWaterTravel: "Rafts and water travel",
  gameFamilyAnimalTransport: "Riding your horse",
  gameFamilyNpcSocial: "Talking to villagers and giving gifts",
  gameFamilyShopsEconomy: "Shops, buying and selling",
  gameFamilyQuestsJournal: "Quests and the journal",
  gameFamilyWorldLifecycle: "Ending the day and starting the next one",
  gameFamilyFacilityStorageLighting: "Chests, storage and lights",
  gameFamilyModalHandling: "Answering in-game questions and menus",
  gameFamilyExpression: "Emotes and expressions",

  // --- the player's own addition to the Game companion's instructions ----------
  // The one settings group whose change does NOT reach a running game: the game runtime
  // composes its instructions when it starts, so the sentence says "next start" instead of
  // borrowing the action policy's "within seconds". A save that quietly did nothing visible
  // until the next launch, with no sentence saying so, would read as a broken control.
  gamePromptAdditionTitle: "Companion instructions",
  gamePromptAdditionHint:
    "Written into the instructions she plays with. Say what you want her to do, or to leave alone.",
  gamePromptAdditionField: "Your extra instructions",
  gamePromptAdditionEffective:
    "Saved instructions take effect the next time you start the game. A game already running keeps the ones it started with.",
  gamePromptAdditionCount: "{{count}} / {{max}} characters",
  gamePromptAdditionSave: "Save instructions",
  gamePromptAdditionUnavailable: "These instructions could not be read right now.",
} as const;

type MessageKey = keyof typeof en;
export type Messages = Readonly<Record<MessageKey, string>>;

const zh: Messages = {
  skipToChat: "跳至聊天内容",
  readOnlyChat: "只读会话",
  online: "在线",
  generating: "思考中…",
  statusNotReady: "还不能发送",
  statusUnknown: "状态未知",
  // 应用栏的**第二个**事实：伙伴背后的游戏，与对话背后的模型并列。栏上只有一个徽章同时承担两件事，而它唯一知道的
  // 是对话的模型路由，所以游戏断开或崩溃时栏上仍然写着“在线”——这恰恰是玩家发现伙伴在游戏里不再回应时会去看的那句话。
  // 三个词，因为游戏有三种玩家会分别对待的状态：在、正在连、不在了。第四个 `gameStatusNoSession` 不是失败，是全新安装。
  gameStatusConnected: "游戏已连接",
  gameStatusConnecting: "游戏连接中",
  gameStatusDisconnected: "游戏未连接",
  gameStatusNoSession: "还没有游戏",
  voiceUnavailable: "语音不可用",
  voiceReady: "伙伴语音已就绪",
  voiceListening: "语音正在聆听…",
  voiceCapturing: "语音正在采集…",
  voiceSpeaking: "伙伴正在说话…",
  voiceFailureNoSpeech: "未检测到语音，你的草稿已保留。",
  voiceFailure: "语音输入失败，你的草稿已保留。",
  you: "你",
  companion: "角色",
  chatTranscript: "聊天记录",
  emptyChatOpening: "与 {{name}} 开启一段新的旅程…",
  untitledChat: "新对话 {{index}}",
  chatRowToday: "今天",
  chatRowYesterday: "昨天",
  savedDraft: "已保存草稿",
  unsavedDraft: "未保存草稿",
  openingChat: "正在读取聊天…",
  gameState: "游戏状态",
  gameActionsPaused: "游戏行动已暂停。",
  gameResumeCancel: "取消",
  gameSyncing: "正在同步游戏连接…",
  gameEndedQuarantined:
    "《星露谷物语》在伙伴住进农场前就退出了。GameBuddy 看着它结束，所以那次启动已经过去了，什么都没被留住：不用退出 GameBuddy，游戏就能再开下一局。再按一次「启用伙伴陪玩」，下一局会像第一局那样开始。",
  gameNotRead: "GameBuddy 还没读到你的游戏，所以现在还不能说你的伙伴能做什么。请再读一次。",
  gameReadAgain: "再读一次我的游戏",
  // 游戏页顶端那张“她现在怎么样”的卡片。每一句都对应投影里已经发布的事实：`attachment.status`
  // （她在农场里）、这张页面自己的小屋确认、`instance.status`、`connectionStatus` 与
  // `actionAuthority`。投影没有发布的事实就不说，所以卡片宁可说得少，也不猜地点或心情。
  gameSituationAria: "伙伴现在的情况",
  gameSituationFarm: "我在你的农场上。",
  gameSituationNotInFarm: "我还没进到你的农场。",
  gameSituationNotRead: "我还没看到你的游戏。",
  gameSituationCandidate: "已发现《星露谷物语》目录，请在下方确认连接。",
  gameCandidateDetectedShort: "请在上方选定安装目录后继续。",
  gameSituationPaused: "行动先停着，等你说一声继续。",
  gameSituationConnecting: "正在和游戏对一遍现在的样子。",
  gameSituationNextAction: "下一步：{{action}}",
  gameSituationNextReturnToGame: "回到游戏里就能看到我。",
  gameSituationNextWaitConnection: "这边接上，我就接着玩。",
  gameSituationNextSeeBelow: "接下来做什么，下面写清了。",

  // Navigation & Drawers
  chats: "会话",
  characters: "角色",
  worldInfo: "世界书",
  persona: "用户设定",
  memory: "记忆",
  settings: "设置",

  // Chat Actions
  newChat: "新建会话",
  openingPickerTitle: "选择开场白",
  openingExpand: "展开全文",
  openingUse: "用这个开场",
  openingCollapse: "收起",
  openingExpandName: "展开全文：{{name}}",
  openingCollapseName: "收起：{{name}}",
  chatCreatedWithDefaultOpening: "会话已创建，没能用上你选的开场白，已改为默认开场白。",
  exportChat: "导出会话",
  renameChat: "重命名会话",
  renameChatTitleField: "会话标题",
  deleteChat: "删除会话",
  chatHistory: "历史会话",

  // Character Actions
  activeCharacter: "当前活动角色",
  allCharacters: "全部角色",
  newCharacter: "新建角色",
  characterName: "角色名称",
  importCharacterCard: "导入角色卡",
  pasteCardJson: "粘贴角色卡 JSON",
  reviewDetails: "确认角色信息",
  confirmCharacter: "确认创建角色",
  create: "创建",
  import: "导入",

  // World Info
  worldInfoEntries: "世界书词条",
  addEntry: "添加词条",
  entryKey: "触发关键字",
  entryTitle: "词条标题",
  entryContent: "词条内容",
  attachToChat: "关联至当前对话",
  worldInfoLocked: "当前对话已有消息，世界书绑定已锁定。",

  // Persona
  userPersona: "你的设定",
  personaName: "你的显示名称",
  personaDescription: "设定描述（外貌、身份、习惯等）",
  save: "保存",
  discard: "丢弃",

  // Memory
  semanticMemory: "长期记忆",
  noMemories: "暂未记录任何长期记忆。",
  refreshMemory: "刷新记忆",
  memoryContent: "记忆内容",
  editMemory: "编辑记忆",
  archiveMemory: "归档记忆",
  restoreMemory: "恢复",
  deleteMemoryPermanently: "永久删除",
  memoryDeleteConfirmPrompt: "彻底删除这条记忆及其向量索引？删除后无法恢复。",
  memoryDeleteConfirmYes: "确认永久删除",
  memoryDeleteConfirmNo: "取消",
  originPlayer: "我告诉她的",
  originCompanion: "她自己记得的",
  memoryChapters: "她记得的长故事",
  memoryChaptersHint: "你们一起经历过的段落，她已经记下了。她留着，你可以改。",
  memoryChapterSealed: "她写的",
  memoryChapterEdited: "你改过的",
  memoryChapterDeleted: "已移除",
  memoryChapterEdit: "修改",
  memoryChapterRemove: "移除",
  memoryChapterSave: "保存",
  memoryChapterCancel: "取消",
  memorySharedPremisesTitle: "共同约定",
  memorySharedPremisesHint:
    "跟随当前存档：每份存档各有一条共同约定；改动后以你的文字为准（已锁定），自动改写可单独暂停。",
  memorySharedPremisesEmpty: "这份存档还没有共同约定。",
  memorySharedPremisesSaveFailed: "保存失败",
  memorySharedPremisesSaveLabel: "存档",
  memorySharedPremisesOriginPlayer: "由你定",
  memorySharedPremisesOriginHistorian: "自动整理",
  memorySharedPremisesLocked: "已锁定",
  memorySharedPremisesUnlocked: "未锁定",
  memorySharedPremisesAutoPaused: "自动改写已暂停",
  memorySharedPremisesAutoOn: "自动改写开启",
  memorySharedPremisesFieldLabel: "共同约定正文",
  memorySharedPremisesEditingUnavailable: "当前不可修改",
  memorySharedPremisesSaveAndLock: "保存约定并锁定",
  memorySharedPremisesUnlock: "解锁",
  memorySharedPremisesLock: "锁定",
  memorySharedPremisesResumeAuto: "恢复自动改写",
  memorySharedPremisesPauseAuto: "暂停自动改写",
  memoryChapterRequired: "这一章还没有内容，存不下来。",
  memoryCreateRequired: "先写下要她记住的内容，再保存。",
  memoryItemRequired: "这条记忆还没有内容，存不下来。",
  memoryPinnedLocked: "固定 · 已锁",
  memoryPinned: "固定",
  memoryPin: "锁定",
  memoryUnpin: "解锁",
  memoryNotes: "她的念想",
  memoryNoteAftermath: "今天之后",
  memoryNotePersonalThought: "一个念头",
  memoryNoteUnclassified: "未分类便签",
  memoryNoteSaveScope: "存档",
  memoryNoteContinuityScope: "全部存档",
  memoryNoteLocked: "已锁定",
  memoryNoteDismiss: "删除",
  memoryFilterAll: "全部",
  memorySearch: "查找一条记忆",
  memorySearchEmpty: "这里没有符合的内容。",
  memoryFilterArchived: "已归档",
  memoryArchiveConfirmPrompt: "归档这条记忆？之后对话不再引用它，但仍可随时恢复。",
  memoryArchiveConfirmYes: "确认归档",
  memoryArchiveConfirmNo: "取消",

  // Composer
  typeMessagePlaceholder: "给伙伴发消息…",
  // 紧凑布局的提示：见英文目录同名字段的说明。
  typeMessagePlaceholderCompact: "给伙伴发送消息…",
  send: "发送",
  stop: "停止生成",
  chatStopped: "回复已停止。你可以发送另一条消息。",
  chatFailed: "回复失败。你可以重试。",
  // 最后一次请求的结果未知（英文目录同名字段的说明）：既不是失败也不是成功，对话本身就是证据。
  chatRequestUnconfirmed: "GameBuddy 没能确认上一次请求是否送到。它可能仍在处理中，再试之前请先看一眼对话。",
  // 聊天页面到达时的读取未能完成。句子只说屏幕上是什么（宿主最后一次确认的对话），不请玩家重试：每次到达就是一次新的读取。
  chatArrivalNotice: "GameBuddy 刚才未能完成这次对话同步。屏幕上显示的消息和草稿是它最后一次确认的内容。",
  // 回合失败的四种情况，见英文目录同名字段的说明。未知代码回退到 chatFailed。
  chatFailedInterrupted: "连接中断了，回复没有送达。你可以重试。",
  chatFailedNoVisiblePresentation: "她没能开口，回复没有显示出来。你可以重试。",
  // 拒绝分类：英文目录同名字段说明了承载它的 wire 代码（runtime_unavailable）和理由。
  chatFailedRuntimeUnavailable:
    "模型服务拒绝了这次请求。请到「设置 → 连接与模型」检查 API Key、模型和地址后再发；原样重发还会以同样的方式被拒绝。",
  // 每种已分类原因一句话，见英文目录同名字段的说明。每句都说明玩家可以做什么；
  // 上下文超长那句不得过度承诺：只有「对话太长」时开新会话才真的有用，
  // 而固定底座（系统提示词、工具、记忆、作者上下文）不是玩家能缩短的东西。
  chatFailedProviderCredentialRejected:
    "端点拒绝了你的 API Key：它缺失、不正确，或者已经被吊销。请在「设置 → 连接与模型」里修好这条连接的 Key，然后重新发送这条消息。",
  chatFailedProviderModelNotServed:
    "这条连接所选的模型，该端点并不提供。请在「设置 → 连接与模型」里换一个该端点提供的模型，然后重新发送这条消息。",
  chatFailedProviderRateLimited:
    "端点正在对这个连接限流，所以这条回复被拒绝了。请稍等片刻再重新发送，或者在设置里换用另一条连接。",
  chatFailedProviderContextOverflow:
    "这段对话比这个模型的上下文窗口更长，端点因此拒绝了它。腾出空间的办法是缩短它：开一个新会话，或者删掉较早的消息。如果你的连接提供上下文更大的模型，换一个也可以。",
  chatFailedProviderEndpointUnreachable:
    "完全连不上这个端点——基础地址（Base URL）不对，或者网络没有放行 GameBuddy。请在「设置 → 连接与模型」里检查基础地址和你的网络，然后重新发送这条消息。",
  chatFailedStorageUnavailable: "回复没能保存下来。你可以重试。",
  // 见英文目录同名字段：按 SillyTavern 的克制方式，一句话说明缺什么、去哪里补，并说明阅读不受影响。
  chatNoModelTitle: "还没有可用的模型，她暂时无法回复。请在设置里接入你自己的连接，在此之前仍然可以阅读。",
  chatNoModelAction: "前往设置",

  // Settings & System
  language: "语言",
  english: "English",
  chinese: "简体中文",
  modelProfile: "模型配置",
  chatModelProfile: "会话模型配置",
  gameModelProfile: "游戏伙伴模型配置",
  surface: "作用域",
  model: "模型",
  thinkingLevel: "思考强度",
  high: "高",
  active: "已生效",
  independent: "独立配置",
  noWorldInfo: "暂无世界书词条。",
  noChats: "暂无历史会话。",
  chatsFilterActive: "进行中",
  chatsFilterArchived: "已归档",
  chatsFilterTrashed: "已删除",
  chatsRestore: "恢复",
  chatsRestored: "已恢复该会话。",
  chatsEmptyFiltered: "当前分类下没有会话。",
  theme: "主题",
  close: "关闭",
  back: "返回",
  success: "保存成功",
  failure: "操作失败。",
  voiceSettings: "语音",
  voiceDisclosure: "助手文本可能会发送到 Xiaomi MiMo 云端 TTS。",
  voiceConsent: "云端 TTS 授权",
  voiceConsentUndecided: "未决定",
  voiceConsentAccepted: "已接受",
  voiceConsentRevoked: "已撤销",
  voiceDisclosureVersion: "披露版本",
  voiceDisclosureUndisclosed: "尚未披露——尚未做出授权决定",
  voiceAccept: "接受",
  voiceRevoke: "撤销",
  voiceOutputDevice: "输出设备",
  voiceDefaultOutput: "系统默认",
  voicePinnedOutputUnlisted: "已选端点（当前未列出）",
  voiceMicSettings: "麦克风与输入",
  voiceMicDisclosure: "麦克风音频只会在你单独允许使用麦克风时使用。允许云端语音服务不会同时授予麦克风权限。",
  voiceMicConsent: "麦克风授权",
  voiceMicConsentUndecided: "尚未允许使用麦克风",
  voiceMicConsentAccepted: "已允许使用麦克风",
  voiceMicConsentRevoked: "已撤销麦克风权限",
  voiceMicDisclosureVersion: "麦克风说明版本",
  voiceMicDisclosureUndisclosed: "尚未展示——尚未决定麦克风授权",
  voiceMicAccept: "允许使用麦克风",
  voiceMicRevoke: "撤销麦克风授权",
  voiceMicInputDevice: "麦克风输入设备",
  voiceDefaultInput: "系统默认麦克风",
  voiceMicPinnedInputUnlisted: "已选麦克风（当前未列出）",
  voiceMicLoopbackUnsupported: "（回环端点，不支持）",
  voiceOpenMic: "开放式麦克风",
  voiceOpenMicEnable: "开启开放式麦克风",
  voiceOpenMicDisable: "关闭开放式麦克风",
  voiceOpenMicConsentRequired: "请先允许使用麦克风",
  voicePersona: "语音人格",
  voicePersonaDefault: "系统默认 — {{persona}}",
  voicePersonaHint: "伙伴说话的音色风格。系统默认会使用产品默认音色。下次伙伴启动时生效。",
  voicePersonaSoftMaid: "软糯少女音",
  voicePersonaGentleMaid: "温婉女仆音",
  voicePersonaEnergeticYouth: "元气少年音",
  voicePersonaSteadyMature: "沉稳磁性音",
  voiceGroupCapture: "采集模式与快捷键",
  voiceCaptureMode: "采集模式",
  voiceCaptureModePtt: "按键说话（PTT）",
  voiceCaptureModeOpen: "开放式麦克风（WebView2）",
  voiceCaptureWinmmHint: "WinMM 回退模式仅支持按键说话（PTT）；开放式麦克风需要 WebView2 同源播放。",
  voicePttHotkey: "全局 PTT 快捷键",
  voiceHotkeyRecord: "录制快捷键",
  voiceHotkeyRecording: "请按下快捷键（Esc 取消）…",
  voiceHotkeyReset: "恢复默认 Ctrl+Shift+Space",
  voiceHotkeyErrorInvalid: "不支持的快捷键格式。",
  voiceHotkeyErrorModifierRequired: "普通按键必须搭配 Ctrl / Alt / Win，或使用功能键 F1-F12。",
  voiceHotkeyErrorReserved: "该快捷键与系统或游戏保留键冲突。",
  voiceDeliveryMode: "转写发送策略",
  voiceDeliveryAutoSubmit: "草稿为空时自动发送",
  voiceDeliveryManualConfirm: "填入草稿箱手动确认",
  voiceTypingProtectionHint: "打字保护已启用（按键后 400 ms 冷却防误触）。",
  voiceMicTestStart: "测试麦克风与实时电平",
  voiceMicTestStop: "停止麦克风测试",
  voiceMicLoopbackPlay: "回放 3 秒本地自检录音",
  voiceMicLevelLabel: "输入电平",
  voiceMicVadActive: "检测到说话",
  voiceMicVadIdle: "等待说话",
  voiceVadMode: "VAD 检测引擎",
  voiceVadModeSilero: "Silero VAD",
  voiceVadModeRms: "音量 RMS 回退",
  voiceVadSensitivity: "VAD 灵敏度",
  voiceVadHangoverMs: "尾音保持（ms）",
  voiceBargeInEnabled: "允许说话打断播报（Barge-in）",
  voiceBargeInSensitivity: "打断灵敏度",
  voiceAsrLocale: "语音识别语种",
  voiceAsrLocaleAuto: "自动 / 跟随伙伴",
  voiceGroupPlayout: "语音与播放",
  voiceOutputVolume: "播放音量",
  voiceSpeechSpeed: "语速",
  voiceSpeechPitch: "音调",
  voiceTestOutput: "试音",
  voiceStripActionBeats: "朗读前剥离 *动作旁白*",
  voiceGameSurfaceTts: "启用游戏内事件语音播报",
  voiceGroupProviders: "自带语音引擎（BYOK）",
  voiceProvidersUnavailable: "当前版本未提供自定义语音引擎设置。",
  voiceProviderKeyNotConsent: "保存 API Key 不会自动授予云端 TTS 或麦克风权限；授权仍需在上方单独确认。",
  voiceProviderTabTts: "语音合成（TTS）",
  voiceProviderTabStt: "语音识别（STT）",
  voiceProviderMode: "引擎模式",
  voiceProviderModeBuiltinMimo: "内置 Xiaomi MiMo",
  voiceProviderModeBuiltinGroq: "内置 Groq Whisper",
  voiceProviderModeSenseVoice: "本地 SenseVoice",
  voiceProviderModeOpenAi: "OpenAI 兼容接口",
  voiceProviderModeLocal: "本地端点",
  voiceProviderBaseUrl: "服务地址（Base URL）",
  voiceProviderAllowLoopback: "允许 localhost / 127.0.0.1 使用明文 HTTP",
  voiceProviderModel: "模型 ID",
  voiceProviderVoiceId: "音色 ID",
  voiceProviderApiKey: "API Key（仅写入，不回显）",
  voiceProviderKeySaved: "已保存密钥",
  voiceProviderSave: "保存配置",
  voiceProviderClearKey: "清除密钥",
  voiceProviderTest: "测试连接",
  voiceProviderTestConnected: "连接成功",
  voiceProviderTestUnauthorized: "鉴权失败（请检查 API Key）",
  voiceProviderTestInvalidEndpoint: "端点地址无效",
  voiceProviderTestUnreachable: "端点不可达或超时",
  voiceProviderErrorHttpsRequired: "公网端点必须使用 HTTPS。",
  voiceProviderErrorLoopbackOptIn: "请先勾选允许回环 HTTP 再使用 http://localhost 或 127.0.0.1。",
  voiceProviderTestRateLimited: "暂时触发限流（HTTP 429）。",
  voiceFailureHintRateLimited:
    "语音服务暂时触发限流或冷却中。请稍等片刻再重试，或在语音设置中切换到其他语音合成或语音识别引擎。",
  voiceFailureHintCaptureStartFailed:
    "麦克风启动失败：可能正被占用、已拔出，或蓝牙耳机正在切换到 16 千赫兹 HFP 输入。请在语音设置中选择一个具体的麦克风，重新连接后再试。",
  voiceFailureHintLoopbackRejected:
    "不能把播放设备或「立体声混音」这类回环设备当作麦克风。请在语音设置中选择你说话用的麦克风，然后再试。",
  languageSettings: "语言",
  languageHint: "伙伴说话使用的语言，下次伙伴启动时生效。",
  languageChinese: "简体中文",
  languageEnglish: "English",
  languageCompanionField: "语言标签",
  languageCompanionPlaceholder: "例如 zh-CN、en-US、ja-JP",
  languageUiField: "界面语言",
  languageUiHint: "本管理界面使用的语言，不会改变伙伴说话的语言。",
  languageUnavailable: "伙伴语言偏好不可用。",
  languageUiUnavailable: "界面语言偏好不可用。",
  appearanceSettings: "外观",
  appearanceHint: "这个窗口的配色。",
  appearanceField: "外观",
  appearanceSystem: "跟随系统",
  appearanceLight: "浅色",
  appearanceDark: "深色",
  appearanceUnavailable: "外观偏好不可用。",
  brandIconTitle: "图标样式",
  brandIconCore: "静默核（默认）",
  brandIconDots: "三方核呼吸波",
  brandIconBars: "三竖条律动",
  embeddingSettings: "语义记忆检索",
  embeddingHint: "本地中文语义检索（embedding）。",
  embeddingSwitchLabel: "启用本地中文语义检索",
  embeddingEnabledStatus: "已开启——默认启用。",
  embeddingDisabledStatus: "已关闭——记忆检索仅使用关键词/FTS。",
  embeddingHintDetail:
    "使用本地 Xenova/bge-small-zh-v1.5（q8，约 24 MB）模型；首次使用时按需下载一次到共享缓存（%LOCALAPPDATA%\GameBuddy\data\models）。离线、下载失败或关闭时自动回退到关键词/FTS 检索，不阻塞游玩。",
  embeddingUnavailable: "语义记忆检索设置不可用。",
  memoryCollectionSettings: "长期记忆提取授权",
  memoryCollectionHint: "控制会话结束反思是否向本地 context.db 写入新的长期记忆与便签。",
  memoryCollectionSwitchLabel: "允许自动提取并保存新的长期记忆",
  memoryCollectionAcceptedStatus: "已同意——会话反思可将新记忆写入本地存储。",
  memoryCollectionRevokedStatus: "已撤回——暂停写入新记忆；已有记忆仍可查看、编辑与导出。",
  memoryCollectionUnavailable: "长期记忆提取授权设置不可用。",
  memoryCollectionDecidedAt: "最近变更：",
  memoryCurateButton: "智能去重",
  memoryCurateRunning: "正在整理…",
  memoryCurateAutoLabel: "自动整理重复记忆",
  memoryCurateAutoHint: "每次累积 6 条以上新记忆后，在后台运行一次去重合并。",
  memoryCurateDone: "整理完成：合并 {{merged}} 条，归档 {{archived}} 条，删除 {{deleted}} 条。",
  memoryCurateNoWork: "当前没有需要合并的重复记忆。",
  memoryCurateBusy: "另一项记忆整理任务正在运行，请稍后再试。",
  memoryCurateUnavailable: "当前无法运行智能去重。",
  voiceSettingsUnavailable: "语音设置不可用。",

  connectionSettings: "连接与模型",
  connectionAdd: "添加连接",
  connectionLocalPresetsLabel: "本地 OpenAI 兼容端点",
  connectionLocalPresetCustom: "自定义端点",
  connectionActiveLabel: "当前连接",
  connectionSetupNotice:
    "一条保存的连接由渠道、它提供的模型和该渠道的凭据组成。选择渠道和它提供的模型，然后在这里保存连接。保存后的记录会出现在下方：在那里测试，测试通过即可启用。",
  connectionNeedsYourKey:
    "还没有连接，所以她暂时没有可用的模型来回答。请自备：在下方选择渠道和它提供的模型，填入你在该渠道的 API Key，保存并测试。GameBuddy 本身不提供任何端点。",
  connectionProviderNone: "请选择渠道…",
  connectionActivationNotice: "连接已启用。你发的下一条消息就走它，包括当前这个会话（只要它处于空闲状态）。",
  connectionProvider: "渠道",
  connectionRecommended: "推荐",
  connectionEscapeHatch: "OpenAI 兼容端点",
  connectionEscapeHatchHint: "连接到你自己提供的兼容服务器，例如 Ollama、LM Studio 或 vLLM。",
  connectionEnvironmentManaged: "由运营方提供",
  connectionEnvironmentManagedNoSave: "由运营方提供，无需保存。",
  connectionCredentialOperatorProvided: "该连接由本机运营方通过环境变量提供，这里没有需要填写的密钥。",
  connectionCredentialBringYourOwn: "自备密钥：密钥来自你在该服务商自己的账号，GameBuddy 不提供密钥。",
  connectionBaseUrl: "Base URL",
  connectionBaseUrlHint: "例如 http://127.0.0.1:11434/v1",
  connectionApiShape: "协议",
  connectionApiShapeHint:
    "你自建服务端使用的接口协议。服务端必须支持所选协议，否则请求会被拒绝。GameBuddy 已知的渠道自带协议，所以这里只在你自建端点时才会问到。",
  // 十个协议名是专有名词，中文界面保留原文：玩家需要用它们对照自己的服务端。
  connectionShapeAnthropicMessages: "Anthropic Messages",
  connectionShapeAzureOpenAiResponses: "Azure OpenAI (responses)",
  connectionShapeOpenAiChatCompletions: "OpenAI (chat completions)",
  connectionShapeOpenAiResponses: "OpenAI (responses)",
  connectionShapeOpenAiCodexResponses: "OpenAI Codex (responses)",
  connectionShapeGoogleGemini: "Google Gemini",
  connectionShapeGoogleVertex: "Google Vertex AI",
  connectionShapeBedrockConverse: "Amazon Bedrock (converse)",
  connectionShapeMistral: "Mistral",
  connectionShapePiMessages: "Pi messages",
  connectionApiKey: "API Key",
  connectionApiKeyWriteOnly: "只保存一次，之后不再显示：它专供你的伙伴使用。",
  connectionApiKeyRequirement: "是否需要 API Key",
  connectionApiKeyRequirementYes: "需要，该端点要使用 API Key",
  connectionApiKeyRequirementNone: "不需要，该端点无需凭据",
  connectionApiKeyRequirementHint: "Ollama、LM Studio 或 vLLM 这类本地服务器完全不需要密钥；兼容 OpenAI 的网关则需要。",
  connectionApiKeyNotRequired: "该连接将在没有凭据的情况下进行测试。",
  connectionModel: "模型",
  connectionModelId: "模型 ID",
  connectionModelIdHint: "该端点提供的模型名",
  connectionModelServed: "该端点提供",
  connectionModelSuggestionsHint: "请输入该端点提供的模型 ID。测试连接即可确认它确实提供。",
  connectionModelsServed: "个模型由该端点提供",
  connectionModelNotProbed: "尚未向该端点询问它提供哪些模型。请保存连接并测试：列表来自端点自己的回答。",
  connectionModelNothingToOffer:
    "该渠道不发布模型 ID，请填写你的服务商模型列表中显示的任意一个。测试连接即可确认它是否可用；测试完成后这里会显示该端点实际提供的模型，可直接从中选择。",
  connectionModelsSuggested: "个建议的模型 ID，该端点尚未确认",
  connectionModelCatalog: "GameBuddy 的建议，最终以端点为准",
  connectionModelsCatalog: "GameBuddy 目录里的建议",
  connectionModelOffered: "可用模型",
  connectionModelsOfferedNotAmong: "个可用模型里没有你选的那个。",
  connectionTestResult: "测试结果",
  connectionReadiness: "状态",
  connectionReadinessUnconfigured: "未配置",
  connectionReadinessConfigured: "已配置，未测试",
  connectionReadinessReady: "可用",
  connectionReadinessFailed: "测试失败",
  connectionSave: "保存连接",
  connectionTest: "测试连接",
  connectionTestEnablesNotice: "测试连接。通过后会自动启用，你下一条消息就会用它发送。",
  connectionActivate: "保存并启用",
  connectionActivateRequiresReady: "请先测试连接，再启用它。",
  connectionRemove: "删除",
  connectionRemoveConfirm:
    "要删除「{{provider}}」这个连接吗？它的端点、模型以及你输入的 API 密钥都会从这台机器上删掉，而这个界面无法把它们找回来——你需要重新输入。",
  connectionRemoveConfirmYes: "删除这个连接",
  connectionRemoveConfirmNo: "保留这个连接",
  connectionRemoveActiveRefused: "当前启用的连接不能删除。请先启用另一个连接。",
  connectionPending: "处理中…",
  connectionFailureInvalidEndpoint: "该端点不可用。",
  connectionFailureNotConfigured: "该端点没有可用的凭据。",
  connectionFailureUnauthorized: "端点拒绝了该凭据。",
  connectionFailureNotFound: "端点没有提供所选模型。",
  connectionFailureRateLimited: "端点正在限流。你的密钥和模型没有问题，请稍等片刻再测试。",
  connectionFailureEndpointError: "端点自身出错，所以本次测试并未校验到你的密钥和模型。这里无需修改，请稍后再测试。",
  connectionFailureUnreachable: "无法连接到该端点。",
  connectionFailureTimeout: "端点未及时响应。",
  connectionFailureInvalidResponse: "端点的响应无法识别。",
  connectionListTitle: "已保存的连接",
  connectionBusy: "正在生成回复。本轮结束后才能启用连接。",
  connectionRevisionConflict: "该连接已在其它地方被修改，请重新打开面板后再试。",
  connectionLevelLow: "低",
  connectionLevelOff: "关闭",
  connectionLevelMinimal: "最低",
  connectionLevelMedium: "中",
  connectionLevelHigh: "高",
  connectionLevelXHigh: "极高",
  connectionLevelMax: "最大",

  modelProfilesTitle: "模型配置",
  modelProfilesChat: "聊天",
  modelProfilesGame: "游戏陪玩",
  modelProfilesThinkingLevel: "思考强度",
  connectionDefaultThinkingLevel: "默认思考强度",
  thinkingLevelOf: "{{record}}思考强度",
  modelProfilesApply: "保存",
  modelProfilesApplied: "已保存。将在该聊天或游戏下次开始时生效。",
  modelProfilesRevisionConflict: "该配置已在其它地方被修改，请重新打开面板后再试。",
  modelProfilesLevelRequired: "请填写思考强度。",
  chatModelSettings: "聊天模型配置",
  chatContextSummary: "当前上下文",
  chatContextCompanion: "当前伙伴",
  chatContextConnection: "当前连接",
  chatContextPreset: "当前预设",
  chatContextPresetNone: "未使用预设",
  chatContextWorldBooks: "世界书",
  chatContextWorldBooksAttached: "已关联 {{count}} 本",
  chatContextWorldBooksNone: "未关联",
  chatContextPersona: "角色摘要",
  chatContextMemory: "记忆手札",
  chatContextMemoryCount: "已记 {{count}} 条",
  chatContextMemoryEmpty: "暂无记忆",
  chatContextLastTurnLatency: "最近回复",
  chatContextLatencyValue: "{{total}}s",
  chatContextLatencyWithTtft: "首字 {{ttft}}s · 总计 {{total}}s",
  chatContextUnavailable: "暂时无法读取",
  // 伙伴消息上的控件(design/26 §6.3:只用一套已声明的图标族,不用 emoji 冒充结构控件)。
  swipeNavigation: "消息变体",
  swipePrevious: "上一个变体",
  swipeNext: "下一个变体",
  // 不可用的箭头也要说出「为什么」：分页已经在这一组的第一条或最后一条，或者这一轮还在生成——裸字形
  // 暗下去之后看起来像什么都没有，无障碍名称是它唯一还说得出口的地方。可用的那一对保持上面那两个短词。
  swipePreviousAtFirst: "上一个变体（这已经是第一个变体）",
  swipeNextAtLast: "下一个变体（这已经是最后一个变体）",
  swipePreviousBusy: "上一个变体（正在生成回复，暂时不可用）",
  swipeNextBusy: "下一个变体（正在生成回复，暂时不可用）",
  // 丢弃一个变体。它两侧的箭头是在同一组里前后翻，而它把眼前这一版丢掉——所以名称说的是失去什么，
  // 而不是方向；也因此按下后先确认一次，与这一行另外两个破坏性控件同一形状。回复若被删到一个字都不剩就
  // 不再是这个对话里的状态，所以只有一个变体时控件不出现，而不是出现后一律被拒绝。与它两侧的箭头一样没有
  // 可见文字：字形就是全部可见控件，词语在无障碍名称里，这正是这个翻页器自己的规则。
  swipeRemoveName: "丢弃这个版本：它会从这条回复里彻底消失",
  swipeRemoveConfirmPrompt: "丢弃这个版本？此操作无法撤销。",
  swipeRemoveConfirmYes: "丢弃",
  regenerateVariant: "重新生成",
  // 她的回复被截断了，而能改变这件事的是玩家：这句话就落在那条回复上，并点名同一行的「重新生成」。
  // 它不属于上面的失败文案，读起来也不像失败——回复是真实存在的、就在屏幕上，只是写了一半。
  // Host 依据模型自己的停止原因发布这个事实，绝不从文字里推测。
  chatReplyCutOff: "她的回复写到长度上限就被截断了。点「重新生成」可以得到完整的一条。",
  // 读屏软件关于一条回复唯一听到的一句话。流式预览是 `aria-busy`，不是 live region（把流式文字放进
  // live region 等于每个 token 都重读同一段），所以留给这句话的只有 busy 说不出的那个事实：回复已经落地。
  // 它**开始**的那一刻由顶栏自己的 `role="status"`（「思考中…」，来自 `appBarStatus`）说出，从受理一直
  // 持续到这一轮终态。
  chatReplyReady: "她的回复已经写好了。",
  jumpToBottom: "回到底部",
  loadingOlderMessages: "正在加载更早消息…",
  loadOlderMessagesFailed: "更早消息加载失败",
  loadOlderMessagesRetry: "重试",
  // 回退控件：消息自己的操作条上一个按钮，并说清按下去会删掉什么。回退不可撤销，所以先确认再发送，与
  // 会话行上的归档/删除同一形状。主人后来的裁定（2026-10-20）就是这里的措辞：回退**保留**它点名的那条
  // 消息、只删掉其后的内容（与 Pi、SillyTavern 一致），所以数目是这条之后的条数，玩家自己那一行也是合法
  // 的回退点——他们的话留着，回答没了，等着被重新回答。
  rewindHere: "回退到此处",
  rewindHereName: "回退到此处：保留这条消息，删除其后的全部内容（共 {{count}} 条），这个界面找不回来",
  rewindConfirmPrompt: "确认回退到此处（保留本条，删除其后全部消息）",
  rewindConfirmYes: "回退到此处",
  rewindConfirmNo: "取消",
  // 一条消息对它之后的内容只有这两个入口，各占一个控件（主人裁定 2026-11-16：分叉是它自己的按钮，
  // 因为它什么也不拿走，安全的那一答不该付危险那一答的仪式代价）。分叉的名称里就说清了按下去之前的两个事实：
  // 本会话保留其后的全部消息，两个会话在「她的记忆」里是同一段对话（分叉会复制 continuity）；
  // 它是一按就发的控件，上面没有提示语可以承载这两件事。
  forkFromHere: "从这里分出新对话",
  forkFromHereName: "从这里分出新对话：本会话保留其后的全部消息，两个会话共享她的记忆",
  // 分支已经建好、但这个窗口没能切过去时说的话：两个结果，一句话。分支是持久的，也在会话列表里，所以不能
  // 告诉玩家分叉失败了。
  chatForkSwitchFailed: "分支已经建好，但这个窗口没能切过去。请到会话列表里打开它。",
  // 编辑的入口是这一行上的**一个图标**，是真控件，而不是消息本身（主人决定 2026-11-16，取代了“按下消息即编辑”
  // 那一条）：正文如果被普通一点就换成输入框，选一句话、复制一段、甚至只是读一遍，就都得先穿过一个编辑器。
  // 名称说的是按下去**做什么**——它是按钮的名字，不是旁边那段文字的说明——它声明的快捷键是这句话的另一半。
  editHint: "改写这条消息的文字。",
  editLaterKept:
    "只改这一条：其后的消息保留原来的文字，所以回应旧文字的回复仍留在原处，并会标明这一点；模型从下一轮开始读到新文字。",
  // 标记本身，落在每一条“写在一版已经不在的字上”的行上。它是上面编辑器答应过的那句话，落在它答应的那些行上：
  // 编辑只改一行，其余各行原地不动，所以那些行并没有错，只是所回应的字已经换了——它们欠玩家的一件事，就是说清
  // 自己站在这次更正的那一边。
  answeredEarlierWording: "修改前回应的内容",
  editMessageField: "你的消息",
  editMessageSave: "保存",
  editMessageCancel: "取消",
  // 她的回复那一行的输入框标签：同一件事在对话的另一侧，除了说明框里是谁的字，其余用同一套词。
  editReplyField: "她的回复",
  // 删除控件：消息自己的操作条上一个按钮，只删这一条。删除不可撤销，所以先确认、并说清删掉的是什么
  // ——是这一条，而不是它之后的整个对话，与会话行上的删除同一形状。
  deleteMessage: "删除",
  // 这个名称原本也承诺了与合同同一句话：「模型从下一轮开始不再读到它」。模型确实不再读到**这一行**，
  // 但关于这些字，模型读到的并不只有这一行：折叠会把这对话写进 Magic Context 的 `compartments`，
  // 缓存前缀每轮把那份摘要重新放进去，而这两个操作都碰不到它。所以名称只说两件事，不多说。
  deleteMessageName: "删除这条消息：它会从这段对话里消失，她在这里也看不到它了——她已经写进记忆的部分会留下",
  deleteConfirmPrompt: "删除这条消息？此操作无法撤销。",
  deleteConfirmYes: "删除",
  // 回退与删除落地之后欠玩家的一句话（见 `message-mutation`）。两者都把字从对话和模型自己的会话里
  // 拿走，但都没有从折叠已经写下的内容里拿走：那份摘要在 `compartments` 与缓存的 m[0]/m[1] 前缀里，
  // 而 Host 不得写它（`design/tasks/active/finding-tavern-cut-leaves-folded-history.md`）。所以承诺被
  // 收窄到操作真正能触及的范围，并且说出来，而不是靠「没有这句话」默默把它当成例外。
  // `dialogue-web/tests/removal-keeps-folded-memory-gate.test.mjs` 在两个语言里看着它。
  removedWordsMayStillBeInMemory: "这些话已从这段对话中删除。但她已经写进记忆的部分，在记忆重建之前，她仍可能读到。",
  deleteConfirmNo: "取消",
  // 复制控件：她的行和玩家自己的行都有。它把这条消息**自己的文字**放到剪贴板——与 SillyTavern 复制 `mes`
  // 一致：不带说话人前缀、不带时间戳，Markdown 照原样复制。名称里说清按下之后对话会发生什么：什么都不变，
  // 所以它是这一行里唯一不需要先确认、也没有第二次点击的控件。
  copyMessage: "复制",
  copyMessageName: "复制这条消息：只有它自己的文字，不带名字也不带时间",
  // 按下之后的那一下确认。用两个词而不是一句话，因为玩家这时眼睛已经移开了；它是一个会自己消失的
  // `role="status"` 行，不是这一行停留的状态。
  copyNotice: "已复制。",
  // 另一种结果也要说出来：剪贴板 API 不可用（普通 http 打开的页面没有 `navigator.clipboard`），而选区降级
  // 也被拒绝。文字还在屏幕上，所以告诉玩家怎么自己拿走。
  copyNoticeFailed: "未能复制。请选中消息文字手动复制。",
  // 更多操作：这一行里低频的和破坏性的入口（回退、分叉、删除）收在一个触发键后面，这样短回复的操作条就是复制、
  // 翻页器和重新生成，而不是第二块按钮。它是展开式控件，不是菜单语义：里面的三个是普通按钮、在 tab 顺序里，
  // 而 `role="menu"` 会承诺这个控件并未实现的方向键导航。Escape 关闭它，并把焦点放回这个触发键。
  moreActions: "这条消息的更多操作",
  openingVariantDefault: "默认",
  openingVariantAlternate: "备用 {{index}}",
  // 同一个事实的另一半，落在选择已经没有了的时刻：第一条不属于开场白的消息就把它封住了
  // （`openingLockedAtEventIdOf`），所以上面那个翻页器直接消失。消失的位置就是玩家会去看的位置，
  // 所以这句话落在那里，并点名另一个开场白唯一还在的地方——新建会话，那是另一场对话，而不是改写这一场。
  problemBootstrapUnavailableTitle: "无法打开聊天",
  problemBootstrapUnavailableDetail: "启动凭证不可用，请重新打开 GameBuddy。",
  problemTemporarilyUnavailableTitle: "聊天还没准备好",
  problemTemporarilyUnavailableDetail: "聊天状态暂时不可用。",
  problemReconciliationFailedTitle: "聊天需要重新读取",
  problemReconciliationFailedDetail: "聊天状态未能安全对齐。",
  problemSessionExpiredTitle: "本次会话已失效",
  problemSessionExpiredDetail: "后台的 GameBuddy 已经退出。重新打开 GameBuddy 后再继续。",
  problemRouteUnavailableTitle: "无法访问聊天",
  problemRouteUnavailableDetail: "当前版本的 GameBuddy 不支持这项操作。请更新 GameBuddy，或刷新重试。",
  problemRetryRead: "重新读取",
  problemStepElsewhere: "下一步就是这句话里点名的那个控件，GameBuddy 没有第二个。",
  problemStepSelfHealsHostRetries: "不用点：GameBuddy 会把手上的事做完，这个状态自己就消失了。",
  problemStepSelfHealsStreamResumes: "不用点：GameBuddy 会自己重连，页面随后跟上。",
  problemStepOpenSettings: "下一步在设置里：从上方进入设置，在那里改。",
  problemStepRetryBootstrap: "下一步是重新开始：再次打开 GameBuddy。",
  problemStepRestartGamebuddy: "下一步是重开 GameBuddy：重新启动，然后打开它给出的页面。",
  problemStepNoStepOverACeiling: "这里改变不了：要保存的东西超过了 GameBuddy 保留的尺寸。",
  problemStepNoStepAlreadyTrue: "这里不用做什么：这已经就是你要的状态。",
  problemStepNoStepNotThisArtifact: "这里改变不了：这个名字指向的东西不是 GameBuddy 能对它做什么的东西。",
  problemInternalErrorTitle: "GameBuddy 内部出错了",
  problemInternalErrorDetail: "GameBuddy 内部出错了。请重试；如果还不行，请彻底退出后重新打开。",
  problemBootHostNotAnsweringTitle: "GameBuddy 没有响应",
  problemBootHostNotAnsweringDetail:
    "提供这个页面的 GameBuddy 没有在运行，所以这里没有聊天可读。请从系统托盘图标启动 GameBuddy，再打开它给出的页面。",
  problemBootChatsUnreadableTitle: "GameBuddy 打不开你的聊天",
  problemBootChatsUnreadableDetail:
    "GameBuddy 在运行，但它读不到启动时用的那段对话，所以这个页面没有内容可显示。再读一次只是把同一个问题再问一遍：请从系统托盘图标退出 GameBuddy 并重新启动；如果这个页面还是这样，请发送它启动窗口给出的报告。",
  problemBootChatsUnreadableForNowTitle: "GameBuddy 这次没能读到你的聊天",
  problemBootChatsUnreadableForNowDetail:
    "GameBuddy 在运行，也回应了这个页面，但读取启动时用的那段对话时失败了，而且没有任何信息说明是哪里出了问题。这里没有任何信息说这段对话已经没了，所以请再读一次。",
  problemBootNoChatTitle: "没有可以打开的聊天",
  problemBootNoChatDetail:
    "打开这个页面的那次启动没有指定任何对话，而这个页面也无法自己创建一段。再读一次同样什么都没有：请从系统托盘图标重新启动 GameBuddy；如果它停在同一处，请发送它启动窗口给出的报告。",
  problemBootPageMismatchTitle: "这个页面和这个 GameBuddy 不匹配",
  problemBootPageMismatchDetail:
    "当前界面和 GameBuddy 对「读取聊天」的版本不一致，暂时显示不了聊天。请重启 GameBuddy；若仍如此，请更新版本。",
  problemChatMessageNotFoundTitle: "这条消息已经不在了",
  problemChatMessageNotFoundDetail: "这个对话里已经没有这条消息了。请重新读取，另选一个回退位置。",
  problemChatMessageRevisionConflictTitle: "对话已经变化",
  problemChatMessageRevisionConflictDetail: "这条消息已经不在原来的位置了。请刷新对话后重试。",
  problemChatSwipeLastVariantTitle: "只剩这一个版本了",
  problemChatSwipeLastVariantDetail: "这条消息没有其他版本可以切换。要删掉这条回复本身，请删除这条消息。",
  problemChatRewindOpeningRetainedTitle: "这是开场问候",
  problemChatRewindOpeningRetainedDetail: "对话开始时的那句问候不能删除。",
  problemChatRewindTurnActiveTitle: "还有一条回复正在生成",
  problemChatRewindTurnActiveDetail: "请先停止正在生成的回复，再回退。",
  problemChatEditTurnActiveTitle: "还有一条回复正在生成",
  problemChatEditTurnActiveDetail: "请等这条回复生成完成后，再编辑这条消息。",
  problemCharacterVoiceTurnActiveTitle: "这条回复结束后再改她的设定",
  problemCharacterVoiceTurnActiveDetail:
    "她还在写这条回复，现在保存角色设定会让这段对话的记录和它实际的设定对不上。请等这条回复生成完成后，再保存一次。",
  problemChatDeleteOpeningRetainedTitle: "这是开场问候",
  problemChatDeleteOpeningRetainedDetail: "对话开始时的那句问候不能删除。",
  problemChatDeleteTurnActiveTitle: "还有一条回复正在生成",
  problemChatDeleteTurnActiveDetail: "请等这条回复生成完成后，再删除这条消息。",
  problemChatDeleteBindingUnavailableTitle: "这一条无法删除",
  problemChatDeleteBindingUnavailableDetail:
    "GameBuddy 没有记录这条消息在模型记忆中对应的是哪一段，因此无法只删掉这一条。从现在起发送的新消息都可以删除。",
  problemChatRegenerateAnchorUnavailableTitle: "这条回复无法重新写一遍",
  problemChatRegenerateAnchorUnavailableDetail:
    "它回答的那条消息已经不在对话里了，所以没有可以再问一次的内容。写一句新的继续，或者删掉这条回复。",
  problemChatForkTargetNotFoundTitle: "这条消息已经不在这里了",
  problemChatForkTargetNotFoundDetail: "请重新加载对话，再从你能看到的消息分出一条新对话。",
  problemChatForkTurnActiveTitle: "还有一条回复正在生成",
  problemChatForkTurnActiveDetail: "请等这条回复生成完成后，再从这里分出新对话。",
  problemChatForkOpeningRetainedTitle: "这是开场问候",
  problemChatForkOpeningRetainedDetail:
    "对话开始时的那句问候不算一次交谈，从这里没有另一条路可以走。请从对话中的某条消息分出新对话。",
  problemRevisionConflictTitle: "你动手的时候它变了",
  problemRevisionConflictDetail:
    "页面读取之后对话已经变化，所以这次改动没有生效。请重新加载聊天，看清当前状态后再试一次。",
  problemStillRunningTitle: "还有事情没有做完",
  problemStillRunningDetail: "GameBuddy 还在处理你刚才的请求。请等它完成后再试。",
  problemRepeatNotMatchedTitle: "这一次没有重复执行",
  problemRepeatNotMatchedDetail:
    "GameBuddy 无法确认这与刚才那次是同一个请求，因此没有再次执行。请重新加载聊天后再试一次。",
  problemNoSuchItemTitle: "那一项已经不在了",
  problemNoSuchItemDetail: "这项内容已经不在了，可能删掉了或换了新的。请刷新后再选。",
  problemServiceUnavailableTitle: "GameBuddy 现在不可用",
  problemServiceUnavailableDetail: "GameBuddy 自己的某个服务现在用不了，聊天无法继续。请稍后再试。",
  problemChatServiceClosedTitle: "这个聊天已经关闭",
  problemChatServiceClosedDetail:
    "GameBuddy 已经关闭了这个聊天所用的服务，因此在这里发不出任何东西。请重新启动 GameBuddy，再打开它给你的聊天。",
  problemStreamResyncTitle: "实时更新断开了",
  problemStreamResyncDetail: "GameBuddy 停止接收这个聊天的实时更新，页面上的内容已经过期。请重新加载聊天以同步。",
  problemRequestRejectedTitle: "GameBuddy 无法接受这次请求",
  problemRequestRejectedDetail:
    "这次请求无法按原样处理。请重新加载聊天后重试；如果它带了文件或很长的文本，请改用更小的内容。",
  problemAuthoredContentInvalidTitle: "这段内容无法保存",
  problemAuthoredContentInvalidDetail:
    "你写的内容里有 GameBuddy 无法保存的部分——可能太长，或者缺少必需的字段。请修改后重新保存。",
  problemImportFormInvalidTitle: "这次导入无法继续",
  problemImportFormInvalidDetail: "为这次导入提交的内容 GameBuddy 无法接受。请从文件重新开始导入。",
  problemCardImportRejectedTitle: "这个文件不是角色卡",
  problemCardImportRejectedDetail: "GameBuddy 无法把它读成 Tavern 角色卡。请确认文件是否正确，然后重新选择。",
  problemCardTooLargeTitle: "她的资料装不进一张卡",
  problemCardTooLargeDetail: "一张 GameBuddy 能导入的 Tavern 角色卡放不下她的全部资料，再试一次也不会让它装得下。",
  problemExportTooLargeTitle: "这段对话太大，无法导出",
  problemExportTooLargeDetail: "这段对话太大，无法导出成一个文件。",
  problemCardImageAbsentTitle: "她没有可以放进去的图片",
  problemCardImageAbsentDetail:
    "PNG 角色卡必须带一张图片，而她没有。请改导出 JSON 角色卡，它不需要图片就能带她的资料。",
  problemAvatarRejectedTitle: "这张图片没有保存",
  problemAvatarRejectedDetail:
    "她的图片必须是一张完整的 PNG，并且在 GameBuddy 的大小限制内。请换一张更小、完整的 PNG。",
  problemRecordUnreadableTitle: "读不出她保存的资料",
  problemRecordUnreadableDetail:
    "GameBuddy 为这个伙伴保存的资料不完整或已损坏。在修好之前，这里做的任何改动都无法保存。",
  problemCompanionInPlayTitle: "她就是在玩的伙伴",
  problemCompanionInPlayDetail:
    "你打开的对话就是她的，所以她不能被移除。GameBuddy 以她启动；要让另一位伙伴成为在玩的伙伴，只能由启动配置指定她。",
  problemCompanionAlreadyInPlayTitle: "她已经是那位在玩的伙伴",
  problemCompanionAlreadyInPlayDetail: "没有什么要记的：这次启动的就是她。再按一次也不会改变什么。",
  problemCompanionSwitchSessionTitle: "正在跑的游玩在用她",
  problemCompanionSwitchSessionDetail:
    "这场游戏已经绑在它启动时的那位伙伴身上，所以选择没有被记下。请先停掉游戏，再重新选她。",
  problemOpeningLockedTitle: "开场已经定下了",
  problemOpeningLockedDetail: "这个对话已经开始，所以开场的那句问候不能再改。想换开场，请新建一个对话。",
  problemOpeningNotReviewableTitle: "这个对话没有可选的开场",
  problemOpeningNotReviewableDetail: "这个对话的开场不是一组可审阅的问候，所以没有别的开场可以切换。",
  problemOpeningVariantGoneTitle: "那个开场已经不在了",
  problemOpeningVariantGoneDetail: "你选的问候已经不在这个对话的开场集合里。请重新加载聊天，看看它现在有哪些开场。",
  problemWorldBookAbsentTitle: "她还没有世界书",
  problemWorldBookAbsentDetail: "她名下没有保存过世界书，所以这次改动没有可更新的内容。请先保存一版来开始。",
  problemWorldBookBindingPartialTitle: "世界书保存了，但聊天没有跟上",
  problemWorldBookBindingPartialDetail:
    "新版本已经保存，但用过旧版本的聊天没能一起换过去。请重新加载，查看那些聊天的当前状态。",
  problemWorldInfoTitleTakenTitle: "这个标题已经被用了",
  problemWorldInfoTitleTakenDetail: "已经有一条同名标题的世界书词条。请换一个标题再保存。",
  problemWorldInfoInUseTitle: "还有聊天在读它",
  problemWorldInfoInUseDetail: "正在使用的那个对话还在读这条世界书词条，所以不能删除。请先在对话里解除引用，再删除。",
  problemConnectionNotReadyTitle: "这个连接还没准备好",
  problemConnectionNotReadyDetail: "GameBuddy 还没有确认这个连接能应答。请先测试它，再把它设为正在使用的连接。",
  problemConnectionConflictTitle: "连接列表已经变化",
  problemConnectionConflictDetail: "页面读取之后连接已经变化，或者这是正在使用、无法删除的连接。请重新加载后再试。",
  problemConnectionLimitReachedTitle: "连接数量已经到上限",
  problemConnectionLimitReachedDetail: "GameBuddy 能保存的连接数量有限。请先删掉一个，再添加新的。",
  gameProblemUnavailableTitle: "游戏没有进行下去",
  gameProblemUnavailableDetail:
    "GameBuddy 无法完成这一步游戏操作。下面是游戏现在报告的状态；请检查「游戏安装」，再试一次。",
  gameProblemUnavailableCauseDetail:
    "GameBuddy 无法完成这一步游戏操作：{{cause}}。下面是游戏现在报告的状态；请检查「游戏安装」，再试一次。",
  gameCauseUnknown: "这一页说不清是哪一步",
  gameProblemNotRepeatedTitle: "这次没有重放",
  gameProblemNotRepeatedDetail:
    "GameBuddy 无法把这次请求和你之前的那一次对应起来，所以没有再次执行。请重新加载游戏页面，再发起这次操作。",
  gameProblemClosedTitle: "这个游戏页面已经关闭",
  gameProblemClosedDetail: "GameBuddy 关闭了这个游戏页面，已经没有可以操作的对象了。请从 GameBuddy 重新打开游戏。",
  gameProblemRequestRejectedTitle: "GameBuddy 无法接受这次请求",
  gameProblemRequestRejectedDetail: "请求不能按发送的样子被接受。请重新加载游戏页面，再试一次。",
  gameProblemRouteUnavailableTitle: "无法访问游戏",
  gameProblemRouteUnavailableDetail: "当前版本的 GameBuddy 不支持这项游戏操作。请更新 GameBuddy，或刷新重试。",
  gameProblemStateUnavailableTitle: "游戏现在不可用",
  gameProblemStateUnavailableDetail:
    "GameBuddy 刚才无法读取或确认游戏自身的状态。请重新加载游戏页面，看清它现在的情况，再试一次。",
  gameInstanceExited: "已退出（退出代码 {{code}}）",

  // Characters (design/28 §2)
  charactersTitle: "角色",
  charactersUnavailable: "当前配置不支持角色管理。",
  companionListTitle: "伙伴列表",
  companionListEmpty: "还没有伙伴。",
  companionCurrent: "当前",
  companionCreateTitle: "新建伙伴",
  companionCreateHint: "你只要给她起个名字，她其余的一切由 GameBuddy 补齐。",
  companionCreateSubmit: "创建伙伴",
  companionDetailTitle: "伙伴详情",
  companionDetailName: "名称",
  personaEditTitle: "你的用户设定",
  personaEditHint: "你希望伙伴如何认识你。",
  personaPresentHint: "已设置",
  personaNotPresent: "还没有保存用户设定。",
  personaSave: "保存用户设定",
  scenarioEditTitle: "场景",
  scenarioEditHint: "伙伴所假设的情境。",
  scenarioNotPresent: "还没有保存场景。",
  scenarioSave: "保存场景",
  greetingEditTitle: "开场白",
  greetingEditHint: "伙伴可以说的开场白。",
  greetingNotPresent: "还没有保存开场白。",
  greetingSave: "保存开场白",
  greetingVariantLabel: "变体标签",
  greetingVariantText: "变体文本",
  greetingAddVariant: "添加变体",
  authoredContentSaving: "保存中…",
  authoredContentSaved: "已保存",
  authoredContentError: "无法保存。内容已在其他位置更改；请重新加载后再试。",
  chatRetentionArchive: "归档",
  chatRetentionTrash: "移入回收站",
  chatRetentionFailed: "无法更改聊天生命周期。",
  cardImportTitle: "导入角色卡",
  cardImportHint: "把角色卡的文本粘贴到这里。创建之前，你可以先看清她带来了哪些内容。",
  cardImportStage: "审查卡片",
  cardImportStaging: "审查中…",
  cardImportFieldsTitle: "将包含的内容",
  cardImportDispositionsTitle: "未包含的内容",
  cardImportReviewSelectionTitle: "创建前确认",
  cardImportReviewSelected: "确认并创建伙伴",
  cardImportConfirming: "创建中…",
  cardImportCreated: "已导入并创建伙伴。",
  cardImportError: "无法导入该卡片。请粘贴有效角色卡后重试。",
  cardImportLongHint: "这段描述比较长（{{chars}} 字），每次回复都会多占用她一些注意力。",
  cardImportHistoryTitle: "导入历史",
  cardImportHistoryHint: "每次已确认的导入，以及按类别保留或丢弃的内容。",
  cardImportHistoryEmpty: "暂无已确认的导入。",
  cardImportHistoryFailed: "无法读取导入历史。",

  // 预设面（design/architecture/tavern-preset-compatibility.md §2.1、§2.5、§4）。预设只读，因此这里的每一行都是关于装配的事实，而不是控件。
  presetsPanel: "预设",
  // 打开只读页面的控件（英文目录同名字段的说明）：它带着目的地的名字，前面加动词，因为紧挨着同名标题的按钮什么也没说。
  presetsOpen: "预设",
  // 只读页面的返回路径：是设置打开了它，所以回到设置。它说的是目的地，不是手势——单说“返回”说不出按下去会到哪里。
  presetBackToSettings: "返回设置",
  presetReadOnlyHint:
    "可导入 SillyTavern JSON 预设、选择当前使用的预设、启用或停用预设条目、导出原始 JSON 或删除不再需要的预设。",
  presetImportButton: "导入预设",
  presetImportFileLabel: "选择预设 JSON 文件",
  presetBind: "启用",
  presetUnbind: "停用",
  presetExport: "导出",
  presetDelete: "删除",
  presetDeleteConfirmPrompt: "确定删除预设「{{name}}」吗？",
  presetDeleteConfirmYes: "删除",
  presetDeleteConfirmNo: "取消",
  presetEntryEnable: "启用",
  presetEntryDisable: "停用",
  presetEntryEnabledNotice: "已开启该预设条目。",
  presetEntryDisabledNotice: "已停用该预设条目。",
  presetTreeMasterTitle: "预设总（Chat 与 Game 共享）",
  presetTreeChatTitle: "Chat 分支",
  presetTreeGameTitle: "Game 分支",
  presetTreeBranchEmpty: "该分支没有单独条目，直接沿用预设总。",
  presetTreeGameFallbackHint:
    "第三方 SillyTavern 预设未声明 Game 条目：Chat 使用此预设，Game 端自动保留内置星露谷具身护栏。",
  presetTreeGameActiveHint: "同时作用于 Chat 与 Game（游玩时自动加载专属 Game 分支）。",
  presetBoundNotice: "已更新当前使用的预设。",
  presetImportedNotice: "已导入预设「{{name}}」。",
  presetExportedNotice: "已保存 {{file}}。",
  presetDeletedNotice: "已删除该预设。",
  presetImportInvalid: "该文件不是有效的预设 JSON。",
  presetImportDuplicate: "已导入过同名预设。",
  presetActionFailed: "无法更新预设。",
  presetEntriesLine: "{{enabled}} / {{total}} 条已启用",
  presetDisabledTitle: "已关闭条目",
  presetDisabledNone: "没有已关闭的条目。",
  presetUnfilledTitle: "空内容标记",
  presetUnfilledNone: "每个标记都有内容来源。",
  presetMacrosTitle: "未支持宏",
  presetMacrosNone: "这个预设用到的宏都已实现。",
  presetDepthTitle: "插入深度",
  presetDepthLine: "{{count}} 个块，深度 {{depths}}",
  presetDepthNone: "没有条目注入到某个深度。",
  presetEmpty: "还没有导入预设。",
  presetReadFailed: "无法读取这个预设。",
  presetReplyUnreadable: "GameBuddy 读不懂收到的预设内容。",
  presetActiveNone: "当前没有使用预设：没有选任何预设，所以这个聊天的请求不经过预设。",
  presetActiveBound: "当前使用：{{preset}}——它启用的条目会用在这次聊天的请求里。",
  presetActiveMissing: "绑定的 {{preset}} 已不在预设库里：请重新导入它，或改绑其他预设。",
  presetActiveUnreported: "GameBuddy 没有说明哪个预设正在使用，因此这里无法说明这些请求是否经过预设。",
  presetSamplingTitle: "生效采样参数",
  presetSamplingHint:
    "每个采样键真正下发的值，以及由哪一层决定：预设里的值可能被模型或思考等级覆盖；没有被设置的键就不会发送。",
  presetSamplingUnavailable: "未测量采样参数：这个预设还没有合成后的模型，因此无法说明会下发什么。",
  presetNotAppliedTitle: "托管项",
  presetNotAppliedNone: "这个预设没有填写本产品会识别但不下发的字段。",
  presetNotAppliedReasonModelOwnedSetting: "不下发：上下文窗口与输出上限属于所选模型。",
  presetNotAppliedReasonHostOwnedTransport: "不下发：这个产品始终使用流式传输，不由预设决定。",
  presetNotAppliedReasonNoValueToSend: "不下发：SillyTavern 用 -1 表示「随机」，因此没有种子可下发。",
  presetNotAppliedReasonOneCompletionPerCall: "不下发：本产品每次只请求一个补全。",
  samplingTemperatureTitle: "采样温度",
  samplingTemperatureHint: "每次请求下发的温度。回复开始重复时通常是温度太高；留空则沿用当前生效预设里的值。",
  samplingTemperatureField: "温度",
  samplingTemperatureFromPreset: "留空：沿用预设",
  samplingTemperatureRange: "范围 {{min}} 到 {{max}}。",
  samplingTemperatureOutOfRange: "请输入 {{min}} 到 {{max}} 之间的数字，留空表示沿用预设。",
  samplingTemperatureEffective: "在下次聊天或游戏开始时生效：已经开着的仍用它开始时的温度。",
  samplingTemperatureSave: "保存温度",
  samplingTemperatureUnavailable: "这个版本的 GameBuddy 没有提供采样设置，因此这里无法显示或修改。",

  // 外壳（design/104 §2）：唯一上下文抽屉、面板分组。
  chatPanel: "聊天",
  gamePanel: "游戏",
  chatsPanel: "会话",
  chatsSearchPlaceholder: "搜索会话…",
  chatsImport: "导入会话",
  chatsImportFileLabel: "选择会话文件（.jsonl 或 .json）",
  chatsImportSuccess: "已导入 {{count}} 条消息。",
  chatsImportSuccessSkipped: "已导入 {{count}} 条消息（跳过 {{skipped}} 条系统行）。",
  chatsImportFailed: "无法导入这个会话文件。",
  chatsImportBatchSummary: "已导入 {{ok}}/{{total}} 个会话（共 {{messages}} 条消息）。",
  chatsImportBatchWithIssues:
    "已导入 {{ok}}/{{total}} 个会话（共 {{messages}} 条消息；跳过 {{skipped}} 条系统行，{{failed}} 个文件失败）。",
  chatsImportFileFailure: "{{file}}：{{reason}}",
  chatsImportBatchFailedFiles: "失败的文件：{{failures}}",
  chatsImportRefreshFailed: "已导入的会话无法刷新到列表中，请刷新页面查看。",
  chatSearchOpen: "搜索聊天记录",
  chatSearchPlaceholder: "搜索消息内容…",
  chatSearchNoResults: "未找到匹配",
  chatSearchPrev: "上一条匹配",
  chatSearchNext: "下一条匹配",
  shellMaintenanceTitle: "版本与诊断",
  shellMaintenanceHint: "检查是否有新版 GameBuddy，或打开存放诊断日志的文件夹。",
  shellMaintenanceCheckUpdate: "检查更新",
  shellMaintenanceCheckingUpdate: "正在检查更新…",
  shellMaintenanceUpdateCompleted: "已检查更新。",
  shellMaintenanceOpenDiagnostics: "打开诊断目录",
  shellMaintenanceOpeningDiagnostics: "正在打开诊断目录…",
  shellMaintenanceDiagnosticsRequested: "已请求 GameBuddy 打开诊断目录。",
  shellMaintenanceDiagnosticsOpened: "已打开诊断目录。",
  shellMaintenanceAttachedExternalHost:
    "另一个 GameBuddy 窗口已经在运行这个游戏。请先从托盘图标或窗口关闭它，然后再在这里检查更新。",
  shellMaintenanceUnavailable: "版本和诊断功能现在不可用。请完全关闭 GameBuddy 再重新打开，然后重试。",
  shellMaintenanceNotFound: "这个版本的 GameBuddy 还没有这项功能。请更新到最新版本后再试。",
  shellMaintenanceNetwork: "连接不上 GameBuddy。请检查网络连接后再试。",
  shellMaintenanceFailed: "这件事没有完成。请完全关闭 GameBuddy 再重新打开，然后重试。",
  charactersPanel: "角色",
  settingsPanel: "设置",
  settingsTabPreferences: "通用",
  settingsTabAdvanced: "高级",
  memoryPanel: "记忆",
  loading: "加载中…",
  chatsEmpty: "还没有聊天。",
  untitled: "未命名",
  memoryEmpty: "还没有记忆。",
  selected: "已选择",
  voiceAccepted: "已接受",
  voiceRevoked: "已撤销",
  voiceUndecided: "未决定",
  gameStateUnavailable: "当前配置下读不到你的游戏。请刷新重试；如果还是显示不出来，到「游戏安装」检查一下。",
  gameGroupConnection: "连接状态",
  gameGroupNextStep: "下一步",
  gameGroupSession: "当前游戏",

  // 游戏事实。每个取值都是本地化的玩家结果，绝不显示 Host 原始枚举
  // （`connected_idle`、`state_unavailable` 等，design/104 §10）。
  gameFactConnection: "连接",
  gameFactInstance: "游戏",
  gameFactWorld: "世界",
  gameFactSave: "存档",
  gameFactCompatibility: "兼容性",
  gameFactCapabilities: "能力",
  gameFactExecution: "执行",
  gameFactOutcome: "最近结果",
  gameValueNone: "无",
  gameCapabilityCount: "{{count}} 项可用",
  gameCapabilitiesUnavailable: "等待进入游戏后同步",

  gameConnectionNone: "尚未连接游戏",
  gameConnectionDiscovering: "正在查找你的游戏…",
  gameConnectionLaunchPending: "正在启动游戏…",
  gameConnectionAttachPending: "正在连接伙伴…",
  gameConnectionCompatibilityWarning: "该游戏版本需要留意",
  gameConnectionAwaitingConfirmation: "等待你的确认",
  gameConnectionConnecting: "正在连接伙伴…",
  gameConnectionConnectedIdle: "已连接",
  gameConnectionActive: "已连接，伙伴正在游戏",
  gameConnectionStopping: "正在停止…",
  gameConnectionReconnecting: "正在重新连接…",
  gameConnectionSyncing: "正在同步…",
  gameConnectionStopped: "已停止",
  gameConnectionFailed: "她和游戏的连接断了。这边会自己重连；如果没重连上，再启动一次游戏。",
  gameConnectionDisconnected: "已断开连接",

  gameInstanceNone: "未运行",
  gameInstanceLaunching: "正在启动…",
  gameInstanceRunning: "运行中",
  gameInstanceStopped: "已停止",
  gameInstanceCrashed: "意外退出",
  gameInstanceUnread: "尚未读取",

  gameCompatibilityUnchecked: "尚未检查",
  gameCompatibilityCompatible: "兼容",
  gameCompatibilityIncompatible: "不兼容",
  gameCompatibilityWarning: "需要留意",

  gameAuthorityUnavailable: "她现在不行动。想让她继续时，点恢复行动。",
  gameAuthorityActive: "伙伴可以行动",
  gameAuthorityPaused: "已暂停",

  gameOutcomeNone: "尚无执行记录",
  gameOutcomeSucceeded: "已成功完成",
  gameOutcomeFailed: "她那件事没做完。想让她再做一次，就跟她说一声。",
  gameOutcomeCancelled: "已由你停止",

  // 游戏安装发现（design/104 §5.1）。面板的 `data-state` 仍保留类型化状态供测试使用，
  // 玩家看到的文字来自这里。
  gameInstallationAria: "游戏安装设置",
  gameInstallationTitle: "游戏安装",
  gameInstallationNotConfigured: "GameBuddy 需要找到你的《星露谷物语》安装位置。",
  gameInstallationLoading: "正在查找《星露谷物语》安装位置…",
  gameInstallationCandidates: "已找到可能的安装位置，请选择一个进行连接。",
  gameInstallationConfirming: "正在确认安装位置…",
  gameInstallationRetrying: "正在重新搜索…",
  gameInstallationPickerWaiting: "正在等待文件夹窗口关闭。如果没有看到它，它可能开在了这个窗口后面。",
  gameInstallationCancelled: "搜索已取消。",
  gameInstallationSourceUnavailable:
    "现在没法搜索你的游戏位置。请稍后再试；如果一直不行，从系统托盘退出 GameBuddy 再重新打开。",
  gameInstallationNoCandidates: "未找到《星露谷物语》安装位置。",
  gameInstallationResultUnavailable: "无法读取游戏安装搜索结果。",
  gameInstallationCannotLoadMods:
    "已找到《星露谷物语》，但它是 Microsoft Store / PC Game Pass 版本，那种目录无法加载模组。想和伙伴一起玩，请使用可以安装游戏模组加载器（SMAPI）的版本（Steam 或 GOG 版本，或者你自行选择的一个文件夹）；也可以不使用伙伴，直接玩《星露谷物语》。",
  gameInstallationModLoaderMissing:
    "已找到《星露谷物语》，但这个目录里没有游戏模组加载器（SMAPI）。请先安装 SMAPI，再重新查找；也可以选择已经装有 SMAPI 的游戏文件夹。",
  gameInstallationModLoaderPresent: "SMAPI 已就绪",
  gameInstallationModLoaderAcquire: "安装 SMAPI（打开 smapi.io）",
  gameCompanionModReady: "伙伴 Mod 已在游戏目录中，星露谷现在可以加载它了。",
  gameCompanionModNotReported:
    "没有收到伙伴 Mod 的安装结果，无法确认它是否已在游戏目录中。如果游戏里没有出现伙伴，请检查 Mods/GameBuddy 文件夹。",
  gameCompanionModLoaderMissing: "伙伴 Mod 需要先安装游戏模组加载器（SMAPI）。安装 SMAPI 后再试。",
  gameCompanionModModsDirectoryMissing: "该游戏目录没有 Mods 文件夹。先用 SMAPI 启动一次游戏，它会自动创建，然后重试。",
  gameCompanionModModsDirectoryNotWritable: "游戏目录的 Mods 文件夹无法写入。请关闭星露谷和所有模组管理器后重试。",
  gameCompanionModForeignModPresent: "Mods/GameBuddy 属于其他模组，伙伴不会覆盖别人的文件夹。",
  gameCompanionModManifestUnreadable: "Mods/GameBuddy 存在但无法读取。删除它后重新安装。",
  gameCompanionModConsentRequired: "已安装更新版本的伙伴 Mod，未经确认不会覆盖。",
  gameCompanionModGameMissing: "游戏目录已不在原位置，请重新选择。",
  gameCompanionModChoiceRequired: "检测到多个星露谷安装，请选择要使用的一个。",
  gameCompanionModUnavailable: "此版本 GameBuddy 未携带伙伴 Mod。请重新安装 GameBuddy 后重试。",
  gameInstallationNotStardewInstallation:
    "这个文件夹不是《星露谷物语》的安装位置。请选择包含 Stardew Valley.exe 的那个游戏文件夹。",
  gameInstallationReparsePoint:
    "这个文件夹是快捷方式、目录联接（junction）或虚拟文件夹（例如由 Mod Organizer 2 管理的文件夹）。请选择游戏真正的安装文件夹，也就是直接包含 Stardew Valley.exe 的那个文件夹，而不是指向它的链接。",
  gameInstallationSelectionUnavailable: "GameBuddy 没能完成这次登记，请再试一次；这个文件夹本身并没有被拒绝。",
  gameInstallationConfirmed: "已确认。接下来启用伙伴陪玩，再设置《星露谷物语》，就可以载入你的农场。",
  gameInstallationExpired: "搜索结果已过期，请重新搜索。",
  gameInstallationError: "搜索游戏位置时中断了。请再搜一次；如果还是停在这里，可以直接自己选文件夹。",
  gameInstallationConfirm: "确认",
  gameInstallationChooseFolder: "选择游戏文件夹",
  gameModLoaderInstallRequired:
    "这个文件夹里有《星露谷物语》，但没有装游戏模组加载器（SMAPI）。请先到 smapi.io 安装 SMAPI：伙伴 Mod 运行在它之上，而它属于它自己的项目，本应用不附带分发。",
  gameModLoaderInstallThenRetry: "SMAPI 装进该文件夹后，点下面的「重新查找」，伙伴 Mod 会自动配置好。",
  gameInstallationFindAgain: "重新查找",
  gameInstallationSourceSteamRegistry: "通过 Steam 找到",
  gameInstallationSourceSteamVdf: "在 Steam 库文件夹中找到",
  gameInstallationSourceKnownLocation: "在常见的安装位置找到",
  gameInstallationSourceGog: "通过 GOG Galaxy 找到",
  gameInstallationSourceOther: "已在这台电脑上找到",
  gameInstallationCandidateName: "《星露谷物语》",
  gameInstallationCandidateLocation: "{{name}}（{{location}}）",
  gameInstallationHintPathHidden: "已识别本地游戏目录（路径已隐藏）",

  gameDiagnostics: "数据与诊断",
  gameCompanionPreferences: "日常习性与约定",
  gameDiagnosticsPublished: "本次运行的只读诊断信息。",
  gameDiagnosticsJson: "按发布内容呈现的游戏与它这次运行",
  gameDiagnosticsUnavailable: "该档案未发布游戏数据，因此没有可显示的内容。",
  clientDiagnosticsTitle: "查看技术详情",
  clientDiagnosticsLogHint: "本页最近的客户端诊断信息。本地日志文件：{{desktopLog}} 和 {{hostLog}}。",
  clientDiagnosticsEmpty: "尚未记录客户端诊断信息。",
  clientDiagnosticsJson: "最近的客户端诊断信息",
  clientDiagnosticsCopy: "复制诊断信息",
  clientDiagnosticsCopied: "已复制。",
  clientDiagnosticsCopyFailed: "无法自动复制。请手动选中上方详情复制。",
  appBarMore: "更多",
  appBarNav: "主导航",

  // 伴玩能力台与三步起步指引。能力台由游戏投影真正发布的能力面推导而来
  // （`capabilitySummary`、`role`/`companionName`、`actionAuthority`），
  // 绝不是手写的能力清单：每句话都是某一个已发布事实的玩家语言，
  // 因此原始枚举、操作 id 或能力 id 永远不会出现在界面上（design/104 §10）。
  gameBoardTitle: "可用能力",
  gameBoardLinePublished: "当前有 {{count}} 项可一起做的事。",
  gameBoardLineAttachedEmpty: "游戏已连接，正在等待游戏上报可用行动。",
  gameBoardLineNoGame: "启动游戏后，这里会显示伙伴能做的事。",
  gameBoardWaiting: "伙伴能做的事由游戏本身决定。游戏为你正在玩的农场报上来之后，它们会出现在这里。",
  gameBoardCompanionTitle: "当前伙伴",
  gameBoardCompanionPresent: "{{name}} 已经在农场里陪你。",
  gameBoardCompanionAbsent: "农场里还没有伙伴住进小屋。",
  gameBoardAbilitiesPublished: "已公布 {{count}} 项",
  gameBoardAbilitiesUnpublished: "等待游戏上报",
  gameBoardAbilitiesPublishedDetail: "这些是游戏自己报上来的能力。",
  gameBoardAbilitiesUnpublishedDetail: "正在等待游戏上报可用行动。",
  gameBoardActingActive: "伙伴可以在你的农场里动手。",
  gameBoardActingPaused: "伙伴会先等你发话再动手。",
  gameBoardActingUnavailable: "伙伴还没有接到你的农场。",

  // --- 会话选择 lane：挂载会话的切换是 turn 级的 ---
  chatSelectSwitchedNotice: "已切换会话。",
  // Host 已经切换、但这个窗口没能跟过去时说的话。两个结果一句话：会话已在玩家选的位置，而玩家
  // 正站着的列表就是再打开它的地方——因此不把这次移动报成已完成（`chatForkSwitchFailed` 是分支
  // 自己的那一种，存在的是一个分支）。
  chatSwitchFailed: "会话已切换，但这个窗口没能跟过去。请到会话列表里再打开它。",

  // --- 乐观发送 lane：在 Host 回应前先显示已发送文本 ---
  chatSending: "发送中…",

  // --- Class A/B 动作分层 lane（追加）：焦点转移会中止，状态变更等待 ---
  // 切换会话进行中的临时提示：该行仍可点击，所以它表示请求已发出，而不是切换被拒绝。
  chatSelectSwitching: "正在切换…",
  // 失败关闭的答复：挂载中的回合无法中止，运行时宁可留在原会话，也不在该回合之下被拆除。
  // 选择本身已记录。
  chatSelectTurnNotAbortable: "切换已记录，但这个聊天还有一条无法打断的回复，所以在它结束前，这里仍停在原来的聊天。",

  // --- ruling-and-ui-defects lane block（U-05）：某一行的破坏性动作属于“刻意动作”。
  // 与产品中的结束游戏分组同一形状：首次点击只是预置，只有确认按钮才会发出请求，
  // 取消则保持当前状态。措辞说明后果，绝不承诺该动作并不具备的可逆性。
  chatRetentionArchiveConfirm:
    "归档此会话？它将移入「已归档」列表（可随时恢复）；若它是唯一的进行中会话，会就地开始一个新会话。",
  chatExportSaved: "已保存 {{file}}。",
  chatExportFailed: "无法导出这个会话。",
  chatExportDropped: "文件中不包含：{{fields}}。",
  profileBackupTitle: "档案备份",
  profileBackupHint: "一个文件，包含会话、角色、世界书、记忆和设置。不包含游戏安装、游戏存档和模型凭据。",
  profileBackupExport: "保存备份文件",
  profileBackupBusy: "正在保存…",
  profileBackupSaved: "已保存 {{file}}。",
  profileBackupUnreadable: "未生成备份：{{authority}} 无法读取。",
  profileBackupFailed: "无法生成备份。",
  profileBackupImport: "导入备份文件",
  profileBackupImportBusy: "正在恢复…",
  profileBackupImportStaged: "已加入恢复队列（{{authorities}} 项、{{entries}} 个文件），重启 GameBuddy 后生效。",
  profileBackupImportRefused: "未接受这份备份：{{reason}}。",
  profileBackupImportRefusedAuthority: "涉及部分：{{authority}}。",
  profileBackupImportFailed: "无法导入备份文件。",
  profileBackupImportReasonDocumentUnreadable: "文件不是有效的备份 JSON",
  profileBackupImportReasonFormatUnrecognized: "文件不是 GameBuddy 档案备份",
  profileBackupImportReasonManifestInvalid: "备份文件不完整或已损坏",
  profileBackupImportReasonDeploymentMismatch: "备份属于另一位伙伴，或属于另一组聊天与游戏",
  profileBackupImportReasonAuthoritySetMismatch: "备份未列出预期的数据部分",
  profileBackupImportReasonEntryInvalid: "备份中的文件路径越过了它的数据部分，或条目格式错误",
  profileBackupImportReasonEntryDigestMismatch: "备份中有文件与记录的校验值不符",
  profileBackupImportReasonEntrySizeMismatch: "备份中有文件与记录的大小不符",
  profileBackupImportReasonRestoreUnwritable: "备份无法写入供下次启动恢复",
  profileBackupImportReasonApplyFailed: "排队的恢复在启动时无法应用",
  profileBackupImportReasonUnknown: "无法恢复这份备份",
  chatRetentionArchiveConfirmYes: "归档",
  chatRetentionTrashConfirm:
    "将此会话移入「已删除」？可在「已删除」列表中随时恢复；若它是唯一的进行中会话，会就地开始一个新会话。",
  chatRetentionTrashConfirmYes: "移入回收站",
  chatRetentionConfirmNo: "取消",

  // --- 玩家自己的星露谷设置 -----------------------------------------------
  // 每个字段配一句说明，讲清它改变什么、什么时候生效。两个"什么时候"不同，句子照实
  // 写明，而不是合并成一句承诺：动作权限每 120 tick（60Hz 下约两秒）从 config.json
  // 重新读取，所以对运行中的游戏生效；联机夜晚人数只在角色初始化时读取一次，因此要等下
  // 一次世界载入。根本改不了的字段不提供。
  gameSettingsTitle: "伙伴设置",
  gameSettingsActionPolicyTitle: "伙伴可以做什么",
  gameSettingsActionPolicyHint: "关掉你不希望她碰的事情。游戏运行中保存后，几秒内就会生效。",
  // 这一行是整块区域的摘要：不管名单是什么样子它都成立，所以不用读完（或滚完）二十一行，就能知道这份设置还剩下多少。
  // 三个数字取自屏幕上正在编辑的草稿，而不是宿主保存的记录，所以改过还没保存时这一行和旁边的勾选框不会互相矛盾。
  gameSettingsActionPolicySummary: "允许 {{allowed}} / {{total}} · 已关掉 {{withheld}} 项",
  gameSettingsActionPolicySummaryAllAllowed: "允许 {{allowed}} / {{total}}",
  gameSettingsActionPolicyNonePublished: "这个游戏还没有公布任何可以做的事项，所以暂时没有可关掉的内容。",
  gameSettingsActionPolicyAllowAll: "全部允许",
  gameSettingsActionPolicyWithholdAll: "全部暂停",
  gameSettingsCoopTitle: "入夜前需要到场的玩家人数",
  gameSettingsCoopHint: "伙伴结束一天之前，需要有几位玩家在线。更改在下次载入世界时生效。",
  gameSettingsWindowModeTitle: "窗口模式",
  gameSettingsWindowModeHint: "她那扇游戏窗口的表现。改动在下次世界加载时生效。",
  gameSettingsWindowModeVisible: "可见（出现但不抢焦点）",
  gameSettingsWindowModeBackground: "后台（隐藏、静音且不渲染）",
  gameSettingsWorldNameNote: "农场的名字在创建世界时确定，之后无法更改。",
  gameSettingsSave: "保存设置",
  gameSettingsSaved: "已保存",
  gameSettingsConflict: "这些设置已被别人先行修改，你的更改没有保存。下方列表已刷新，请确认后重试。",
  gameSettingsUnavailable: "暂时无法读取这些设置。",
  gameSettingsSaveFailed: "无法保存这些设置。",
  gameFamilyFarmingCrops: "耕作：翻土、浇水、播种、收获",
  gameFamilyResourceGathering: "采集：觅食、木材、石头、文物",
  gameFamilyAnimalsPets: "动物与宠物",
  gameFamilyMachinesProcessing: "机器与它们做出来的东西",
  gameFamilyCraftingCooking: "制作与烹饪",
  gameFamilyBuildingsFarmManagement: "建筑与农场布局",
  gameFamilyInventoryItems: "背包与物品",
  gameFamilyBodyTools: "工具",
  gameFamilyMovementNavigation: "在农场上走动",
  gameFamilyWorldNavigation: "在区域之间移动",
  gameFamilyWorldPerception: "四处看看、认路",
  gameFamilyTransportWarps: "矿车、巴士与传送",
  gameFamilyWaterTravel: "木筏与水上通行",
  gameFamilyAnimalTransport: "骑马",
  gameFamilyNpcSocial: "与村民交谈、赠送礼物",
  gameFamilyShopsEconomy: "商店、买卖",
  gameFamilyQuestsJournal: "任务与日志",
  gameFamilyWorldLifecycle: "结束当天并进入下一天",
  gameFamilyFacilityStorageLighting: "箱子、储物与照明",
  gameFamilyModalHandling: "回应游戏内提问与菜单",
  gameFamilyExpression: "表情与动作",

  // Player-editable Game prompt addition. The when-sentence is the requirement behind the
  // whole group: the addition is composed into a game's instructions when that game starts,
  // so it says "next start" rather than claiming a running game changed.
  gamePromptAdditionTitle: "伙伴额外指令",
  gamePromptAdditionHint: "这些内容会写进她进行游戏时收到的指令里。写你希望她做、或不要去碰的事。",
  gamePromptAdditionField: "你的额外指令",
  gamePromptAdditionEffective: "保存的指令会在下次启动游戏时生效；正在运行的游戏仍使用启动时的那一份。",
  gamePromptAdditionCount: "{{count}} / {{max}} 字符",
  gamePromptAdditionSave: "保存指令",
  gamePromptAdditionUnavailable: "暂时无法读取这些指令。",
} satisfies Record<MessageKey, string>;

/**
 * One label template's `{{record}}`, substituted together with the separator the join needs.
 *
 * A record's name ends in the script its author wrote it in (`deepseek-v4.1-flash`, `聊天`) and
 * the label resumes in the catalogue's own, so the join cannot be left to whichever side happens
 * to be written first: `{{record}}思考强度` rendered `…deepseek-v4.1-flash思考强度`, one word in two
 * scripts. A template that already separates its halves (the English `{{record}} thinking level`)
 * keeps that space and gains nothing, and two Chinese characters stay adjacent, which is how the
 * language is written.
 */
const RECORD_PLACEHOLDER = "{{record}}";

/**
 * A character that reads as part of the same word as what follows it: a Latin letter or digit
 * with no space after it runs into the next script (`…flash思考强度`). CJK does not - two Chinese
 * characters, or a Chinese record and a Chinese label, are written adjacent.
 */
const LATIN_TAIL = /[A-Za-z0-9]$/u;

export function recordLabel(template: string, record: string): string {
  const [before, ...after] = template.split(RECORD_PLACEHOLDER);
  if (after.length === 0) return template;
  const rest = after.join(RECORD_PLACEHOLDER);
  const join = LATIN_TAIL.test(record) && !/^\s/u.test(rest) ? " " : "";
  return `${before}${record}${join}${rest}`;
}

export function messages(locale: Locale): Messages {
  return locale === "zh-CN" ? zh : en;
}

export function thinkingLevelShortLabel(labels: Messages, level: TavernConnectionThinkingLevelV1): string {
  switch (level) {
    case "off":
      return labels.connectionLevelOff;
    case "minimal":
      return labels.connectionLevelMinimal;
    case "low":
      return labels.connectionLevelLow;
    case "medium":
      return labels.connectionLevelMedium;
    case "high":
      return labels.connectionLevelHigh;
    case "xhigh":
      return labels.connectionLevelXHigh;
    case "max":
      return labels.connectionLevelMax;
    default:
      return assertNever(level);
  }
}

export function thinkingLevelDisplayLabel(labels: Messages, level: TavernConnectionThinkingLevelV1): string {
  switch (level) {
    case "off":
      return `${level} · ${labels.connectionLevelOff}`;
    case "minimal":
      return `${level} · ${labels.connectionLevelMinimal}`;
    case "low":
      return `${level} · ${labels.connectionLevelLow}`;
    case "medium":
      return `${level} · ${labels.connectionLevelMedium}`;
    case "high":
      return `${level} · ${labels.connectionLevelHigh}`;
    case "xhigh":
      return `${level} · ${labels.connectionLevelXHigh}`;
    case "max":
      return `${level} · ${labels.connectionLevelMax}`;
    default: {
      // EVERY MEMBER IS ABOVE, SO THIS BRANCH IS UNREACHABLE BY CONSTRUCTION: handing the switch's own subject to
      // `assertNever` is what makes a new level a compile error instead of a label that renders `undefined` (the
      // switch-exhaustiveness gate names this file, and its rule is that the DEFAULT calls something typed `never`).
      return assertNever(level);
    }
  }
}

/**
 * The language this page paints itself in at first frame: the cached choice when there is one, else
 * what the browser asks for.
 *
 * It is not the authority (see `STORAGE_KEY`): the shell re-reads the Host's record as soon as the
 * session exists and adopts whatever that answer says, cache or no cache.
 */
export function resolveLocale(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage !== "undefined" ? localStorage : null,
  nav: Pick<Navigator, "languages" | "language"> | null = typeof navigator !== "undefined" ? navigator : null,
): Locale {
  const saved = storage?.getItem(STORAGE_KEY);
  if (saved === "en" || saved === "zh-CN") return saved;

  const languages = nav ? [...(nav.languages ?? []), nav.language] : [];
  return languages.some((value) => value?.toLowerCase().startsWith("zh")) ? "zh-CN" : "en";
}

export function applyDocumentLocale(
  locale: Locale,
  doc: { documentElement: { lang: string } } | null = typeof document !== "undefined" ? document : null,
): void {
  if (doc) {
    doc.documentElement.lang = locale;
  }
}

/**
 * Rewrites the first-paint cache with the language the Host just confirmed.
 *
 * Only a confirmed write lands here: a choice that the store refused is never cached, so the next
 * launch's first frame cannot promise a language the Host does not hold.
 */
export function persistLocale(
  locale: Locale,
  storage: Pick<Storage, "setItem"> | null = typeof localStorage !== "undefined" ? localStorage : null,
): void {
  storage?.setItem(STORAGE_KEY, locale);
}
