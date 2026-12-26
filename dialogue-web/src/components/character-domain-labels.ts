import type { Locale } from "../i18n";

/**
 * The character domain's one vocabulary.
 *
 * The names here are the functional side's own names, not invented synonyms:
 * a character card contributes a `persona`, a `scenario`, `dialogue_examples`,
 * `lorebook` entries and an `opening`; the Host publishes exactly the stable
 * kinds `persona | scenario | dialogue_examples | lorebook_constant` plus
 * volatile `lorebook_entry`. There is deliberately no "greeting" kind on the
 * functional side - the first message a chat opens with is the opening
 * (`first_mes` / `alternate_greetings`), so the surface says "Opening".
 *
 * The strings live in this file (not `i18n.ts`, which a visual lane owns) and
 * are selected by the mount's own locale.
 */
export type CharacterLabels = Readonly<{
  loading: string;
  saving: string;
  saved: string;
  saveFailed: string;
  discard: string;

  importTitle: string;
  importHint: string;
  importFileLabel: string;
  importChooseFile: string;
  importPasteLabel: string;
  importPasteHint: string;
  /** What the paste box's press says when there is nothing in it, and what to put there. */
  importPasteRequired: string;
  importSubmit: string;
  importBusy: string;
  importCreated: string;
  importCreatedDetail: string;
  importKept: string;
  importLorebookCount: string;
  importPreserved: string;
  importNotUsed: string;
  importAllUsed: string;
  importLongField: string;
  importVoiceCarried: string;
  importVoiceDropped: string;
  /** A macro in an omitted field that SillyTavern defines but this importer cannot fill. */
  importWorldBookOmittedStandardMacro: string;
  /** A macro in an omitted field this importer does not recognise at all. */
  importWorldBookOmittedUnknownMacro: string;
  /** Her closing direction will be omitted as a whole, naming the macros that cost it. */
  importClosingDirectionOmitted: string;
  /** At-depth entries now carried as her standing background: delivered, not at the card's depth. */
  importDepthRemappedToPrefix: string;
  /** At-depth entries now surfacing on the turns whose words they answer: delivered, not at the card's depth. */
  importDepthRemappedToPerTurn: string;
  importFailed: string;
  importFailedText: string;
  importFailedTooLarge: string;
  /**
   * The staged-card review (design/26 §4.6): the Host's own field report is what
   * the player approves, so the words here name the decision, not the mechanics.
   */
  importReviewTitle: string;
  importReviewHint: string;
  importReviewName: string;
  importReviewWillKeep: string;
  importReviewConfirm: string;
  importReviewCancel: string;
  /**
   * The player-facing name of one card field. The review prints these words and
   * never the identifier it was handed: the Host's own field names
   * (`persona_core`, `example_1`, `system_prompt`) and the card keys the decoder
   * refuses (`regex_scripts`, `html`) are the artifact's vocabulary, not the
   * player's.
   */
  fieldName: string;
  fieldScenario: string;
  fieldVoiceDirective: string;
  fieldPersona: string;
  fieldPersonaInteractionStyle: string;
  fieldPersonaExpressionStyle: string;
  fieldExampleDialogue: string;
  fieldOpening: string;
  fieldAlternateOpening: string;
  fieldScript: string;
  fieldRegularExpressions: string;
  fieldMacros: string;
  fieldQuickReplies: string;
  fieldHtml: string;
  fieldPromptOrder: string;
  /** Between two field names in one sentence: a comma, or the CJK `、`. */
  fieldSeparator: string;
  historyTitle: string;
  historyHint: string;
  historyEmpty: string;
  historyFailed: string;

  companionsTitle: string;
  companionsEmpty: string;
  /**
   * Said when `companion.list` itself could not be read. Not `unavailable`: that sentence claims the
   * PROFILE does not serve character management, which is a different fact from a read that failed
   * - and the read is the one the retry beside this sentence performs again.
   */
  companionsUnreadable: string;
  /**
   * Said after a card import whose roster re-read failed: the card IS imported and the list on
   * screen is one revision behind it, so the player's new companion is missing for a reason that
   * has nothing to do with the import being refused.
   */
  companionsRefreshFailed: string;
  companionCurrent: string;
  /**
   * What choosing a companion does, and when. The Host RECORDS the choice
   * (`companion.activate` answers `recorded`, never `switched`): the companion in play
   * is the deployment identity's, and the launcher is what applies a recorded choice at
   * the next start. The words therefore promise the restart, not a switch.
   */
  companionInPlay: string;
  /**
   * The roster row's own control, whose accessible name says what it does: it
   * VIEWS the companion's authored facts. It is not the activation control - that
   * is its own button beside the row - so the words never promise a switch.
   */
  companionInspect: string;
  /**
   * The roster row's activation control, in the two forms a labelled button needs. The visible
   * text names the choice, never a switch - the Host records it and the launcher applies it at
   * the next launch, so "设为在玩" is what actually happens and "切换" is not.
   */
  companionActivate: string;
  /** The control's accessible name: the visible text plus which companion it is for. */
  companionActivateFor: string;
  /** In flight. A second press while the first is unanswered would be a second request. */
  companionActivateBusy: string;
  /**
   * What the choice does to her data, read BEFORE the press. Her conversations and Memory
   * are parked with her rather than deleted or merged, and come back when she is chosen
   * again - and the companion arriving brings her own partition, so her chat starts empty.
   * Unsaid, a correct switch reads as data loss.
   */
  companionActivationHint: string;
  /** The answer to a recorded choice: chosen for the next start, and what makes her play. */
  companionActivationRecorded: string;
  /** How a recorded choice takes effect: the product's own tray, which has no browser route. */
  companionActivationRestart: string;
  /** The roster mark on the companion whose choice is recorded and waiting for a restart. */
  companionChosen: string;
  /**
   * The short mark on an unmarked row whose choice a running game session blocks. The full
   * refusal sentence is the notice under the roster; this is the row's own two-word reason, so the
   * row never grows a paragraph that pushes the control off the row.
   */
  companionStopGameBadge: string;
  /** A refusal this table cannot name keeps the base sentence rather than swallowing it. */
  companionActivateFailed: string;
  /** This build serves no way to choose at all, so the control is withdrawn rather than failing. */
  companionActivateUnsupported: string;
  /**
   * The five ways the recorded choice can fail, one sentence each. Two reach this surface
   * directly (`companion_switch_already_in_play`, `companion_switch_requires_no_session`);
   * the other three are the launcher's verdicts on the same record at the next start
   * (`CompanionSwitch.cs`), which no browser route carries today. They are worded in the
   * same table because they are one fact - what happened to my choice - and because the
   * player who meets them at a restart needs the same next step the others name.
   */
  companionSwitchAlreadyInPlay: string;
  companionSwitchRequiresNoSession: string;
  companionSwitchRequestStale: string;
  companionSwitchRecordUnreadable: string;
  companionSwitchUnavailable: string;
  /** The inspector drawer's own vocabulary; every field is labelled, and an
   * absent one says she was made without it rather than showing an empty box. */
  companionInspectorClose: string;
  /** The in-play statement the inspector carries in its own words: a state, never a
   * control, because choosing is the roster's own control now. */
  companionInspectorInPlay: string;
  companionInspectorNotInPlay: string;
  companionInspectorReadOnly: string;
  companionInspectorUnavailable: string;
  companionInspectorPersonaTitle: string;
  companionInspectorPersonaCore: string;
  companionInspectorScenarioAbsent: string;
  companionInspectorOpeningsTitle: string;
  companionInspectorGreetingsAbsent: string;
  companionInspectorWorldBookTitle: string;
  companionInspectorWorldBookAbsent: string;
  companionInspectorHabitsTitle: string;
  companionInspectorHabitsAbsent: string;
  /** What a switch that no longer names any habit says: the card changed, the switch did not. */
  companionInspectorHabitsStaleSwitch: string;
  /** The button that clears the player's switches: her card decides again. */
  companionInspectorHabitsRestore: string;
  companionInspectorHabitsNotLoaded: string;
  habitsSaveFailed: string;
  /** "She was made without one" for a group whose heading already names the group. */
  companionInspectorAbsent: string;
  newCompanionTitle: string;
  newCompanionHint: string;
  newCompanionCreate: string;
  /**
   * What a field says when the player presses a save that cannot be honoured and that field is the
   * one still empty. The rule is the durable validator's own required fields, and the sentences
   * exist so the press NAMES the field instead of greying the control out, which stated the
   * refusal and named nothing.
   */
  newCompanionNameRequired: string;
  newCompanionPlaceholder: string;

  voiceTitle: string;
  voiceHint: string;
  voiceEmptyHint: string;
  voiceFromCard: string;
  voiceEditedByYou: string;
  voiceText: string;
  voiceSave: string;
  voiceTextRequired: string;
  voiceClear: string;
  voiceAdd: string;
  voiceCancel: string;
  voiceSaveFailed: string;
  voiceCleared: string;
  /**
   * The directive's clear, as the pair asks it. The sentence names the consequence - the words leave her
   * profile and every reply stops using them - and the one thing this screen cannot do about it, which is
   * why the press is a pair rather than one button.
   */
  voiceClearConfirm: string;
  voiceClearConfirmYes: string;
  voiceClearConfirmNo: string;

  examplesTitle: string;
  examplesHint: string;
  examplesAbsent: string;
  examplesUserTurn: string;
  examplesCompanionTurn: string;
  examplesAdd: string;
  examplesSave: string;
  examplesSaveFailed: string;
  examplesUnavailable: string;

  personaTitle: string;
  personaHint: string;
  personaName: string;
  personaDescription: string;
  personaAbsent: string;
  personaPresent: string;
  personaSave: string;
  personaNameRequired: string;

  scenarioTitle: string;
  scenarioHint: string;
  scenarioName: string;
  scenarioDescription: string;
  scenarioAbsent: string;
  scenarioSave: string;
  scenarioNameRequired: string;
  scenarioDescriptionRequired: string;
  defaultScenarioName: string;

  openingTitle: string;
  openingHint: string;
  openingLabel: string;
  openingVariantText: string;
  openingVariants: string;
  openingAdd: string;
  openingAbsent: string;
  openingSave: string;
  defaultOpeningLabel: string;

  worldBookTitle: string;
  worldBookHint: string;
  worldBookAttach: string;
  worldBookDetach: string;
  worldBookPending: string;
  worldBookUnavailable: string;
  worldBookFailed: string;
  /** Said when the library read failed, as opposed to `worldBookUnavailable`: nothing was read. */
  worldBookReadFailed: string;
  /**
   * The selected Chat moved between the panel's read and its command, so the two facts a World Info command
   * CASes on (the selection generation and the revision) no longer name one Chat. Nothing was sent.
   */
  worldBookSelectionConflict: string;

  /**
   * The managed library's authoring surface: a fresh product's library is
   * always empty, so the empty state is the entry point to the whole feature.
   */
  worldBookEmpty: string;
  worldBookCreate: string;
  worldBookCreateTitle: string;
  worldBookEditTitle: string;
  worldBookDraftHint: string;
  worldBookItemTitle: string;
  worldBookItemSummary: string;
  /**
   * What a field says when the player presses save and it is still empty. The rule is the durable
   * validator's own four required fields - the item's title and summary, and every entry's title
   * and words - and the sentences exist so the press NAMES the field instead of greying the
   * control out, which stated the refusal and named nothing.
   */
  worldBookItemTitleRequired: string;
  worldBookItemSummaryRequired: string;
  worldBookEntryTitleRequired: string;
  worldBookEntrySummaryRequired: string;
  worldBookEntriesLabel: string;
  worldBookEntriesEmpty: string;
  worldBookShowEntries: string;
  worldBookHideEntries: string;
  worldBookEdit: string;
  worldBookDelete: string;
  worldBookDeleteConfirm: string;
  worldBookSave: string;
  worldBookCreateSubmit: string;
  worldBookCancel: string;
  worldBookEntryScope: string;
  worldBookEntryScopeCompanion: string;
  worldBookEntryScopeSetting: string;
  worldBookEntryTitle: string;
  worldBookEntrySummary: string;
  worldBookEntryKeys: string;
  worldBookEntryKeysHint: string;
  /**
   * The switch that decides whether an entry takes part at all. Switched off, the entry stays in
   * the book and in this list - it reaches no context - so this is how a player parks an entry
   * without losing it.
   */
  worldBookEntryEnabled: string;
  /** The entry's second trigger list, and the rule that applies it once a trigger word matched. */
  worldBookEntrySecondaryKeys: string;
  worldBookEntrySecondaryKeysHint: string;
  worldBookEntrySelectiveLogic: string;
  /** The one choice that states no gate at all, so an entry without one gains no mode. */
  worldBookEntrySelectiveLogicNone: string;
  worldBookEntrySelectiveLogicAndAny: string;
  worldBookEntrySelectiveLogicNotAll: string;
  worldBookEntrySelectiveLogicNotAny: string;
  worldBookEntrySelectiveLogicAndAll: string;
  worldBookEntrySelectiveLogicHint: string;
  worldBookEntryAdd: string;
  worldBookEntryRemove: string;
  /**
   * The removal of ONE entry from the form being authored, armed before it acts.
   *
   * An entry is the player's own writing - a summary of up to 4000 characters - and removing it from
   * the form drops it from the draft with nothing to put back, so the press that removes it is the
   * second press of a pair. The sentence names the entry when it has a title, and says so when it has
   * none, because the row the player is looking at may be the blank one they just added.
   */
  worldBookEntryRemoveConfirm: string;
  worldBookEntryRemoveConfirmUntitled: string;
  worldBookEntryRemoveConfirmYes: string;
  worldBookEntryRemoveConfirmNo: string;
  worldBookDeleted: string;
  worldBookCreateFailed: string;
  worldBookSaveFailed: string;
  worldBookDeleteFailed: string;
  worldBookDetailFailed: string;

  /**
   * The lorebook file import: a raw SillyTavern/Chub world book the player picked, carried whole to
   * the library's own importer. Each way the file can refuse is its own sentence - it is not JSON, it
   * is too large, or the Host would not keep what it held - so the player looks at the right fault.
   */
  worldBookImport: string;
  worldBookImportFileLabel: string;
  worldBookImportBusy: string;
  worldBookImportImported: string;
  worldBookImportInvalid: string;
  worldBookImportTooLarge: string;
  worldBookImportFailed: string;

  /**
   * The lorebook file export: one library item written back as the same file kind the import
   * above reads. The saved sentence names the file the Host chose.
   */
  worldBookExport: string;
  worldBookExportBusy: string;
  worldBookExportSaved: string;
  worldBookExportFailed: string;

  /**
   * The companion's OWN world book, which is a different thing from the list
   * above: it is what her card carried and what she always has with her.
   */
  companionWorldBookTitle: string;
  companionWorldBookHint: string;
  /**
   * Said when the READ of her own book failed. Its own sentence rather than `companionWorldBookAbsent`
   * ("she has none"): the two facts are different, and the read is the one the retry performs again,
   * so the sentence says reading again is worth a press.
   */
  companionWorldBookReadFailed: string;
  /**
   * Said when the Host's answer about her own book is one this app cannot read. Its own sentence
   * because it is its own fact: `companionWorldBookReadFailed` is a read the Host refused or never
   * served, answered by the same retry, and this one is this build not understanding the reply - the
   * one condition on this section that pressing the retry does not clear.
   */
  companionWorldBookReplyUnreadable: string;
  companionWorldBookCount: string;
  companionWorldBookFilterLabel: string;
  companionWorldBookFilterPlaceholder: string;
  companionWorldBookFilterEmpty: string;
  companionWorldBookTriggerWords: string;
  /**
   * The entry's second condition, in the read-only row: the words that only narrow it once a trigger
   * word matched ({{keys}}), and the mode that combines them ({{logic}}, in the editor's own four
   * sentences - `worldBookEntrySelectiveLogicNone` when the entry declares no mode). One sentence with
   * both slots, because the brackets around the mode are punctuation the locale owns, not the
   * component.
   */
  companionWorldBookSecondCondition: string;
  companionWorldBookKeySeparator: string;
  companionWorldBookAlwaysOn: string;
  /** Said of an entry the player switched off: it is still in her book and reaches nothing. */
  companionWorldBookDisabled: string;
  companionWorldBookNoEntries: string;
  /** The disclosure that reveals one entry's own text. */
  companionWorldBookEntryText: string;
  /**
   * Her own book is editable, so this is the editor's own vocabulary. It is separate
   * from the attachable library's because the two are different artifacts: an entry's
   * keys are what reaches it in her conversation, not the library's always-on rule.
   */
  companionWorldBookEdit: string;
  companionWorldBookEditTitle: string;
  companionWorldBookEditHint: string;
  companionWorldBookEntryBody: string;
  companionWorldBookEntryKeysHint: string;
  companionWorldBookAddEntry: string;
  companionWorldBookRemove: string;
  companionWorldBookRemoveConfirm: string;
  companionWorldBookSave: string;
  /**
   * What a field says when the player presses save and it is still empty. The rule is the durable
   * validator's own two required fields; the sentences exist so the press can NAME the field instead
   * of greying the control out, which stated the refusal and named nothing.
   */
  companionWorldBookEntryTitleRequired: string;
  companionWorldBookEntryBodyRequired: string;
  /** The summary line of a row she has not named yet, and of one that carries no trigger words. */
  companionWorldBookUntitledEntry: string;
  companionWorldBookNoTriggerWords: string;
  /**
   * One sentence per refused save. The Host refuses each in its own way - the book
   * moved on, she has none, an entry is not one it will keep, the durable thread
   * store could not follow - and "could not save" would point at the wrong fault.
   */
  companionWorldBookConflict: string;
  /**
   * The rows a conflict re-read no longer finds, appended to that sentence: the player's version
   * of them stays in the editor, but the book it is about to be saved onto does not have them.
   */
  companionWorldBookConflictEntryGone: string;
  companionWorldBookAbsent: string;
  companionWorldBookInvalid: string;
  companionWorldBookUnreadable: string;
  companionWorldBookBindingPartial: string;
  companionWorldBookNotSaved: string;

  /**
   * The character-card export: two controls on the Characters surface that save
   * the companion in play as a standard Tavern V3 card, in the form each one
   * names. Each way the Host can refuse is its own sentence - there is no
   * companion, her records could not be read, her records will not fit a card our
   * import accepts, or she has no picture to put in a PNG card.
   */
  exportTitle: string;
  exportHint: string;
  exportJsonCard: string;
  exportPngCard: string;
  exportBusy: string;
  exportSaved: string;
  exportNothing: string;
  exportUnreadable: string;
  exportTooLarge: string;
  exportImageAbsent: string;
  exportFailed: string;

  /** The decoder's own disposition classes, in player words. */
  dispositionAccepted: string;
  dispositionPreserved: string;
  dispositionDropped: string;
  dispositionRejected: string;

  /**
   * Her picture: the one thing on the inspector drawer that is a WRITE. It is not one of
   * the records `companion.profile.read` projects - it is a file the asset face serves at
   * her own URL - so the section states no fact it cannot see and offers the one control
   * that can change it. Every way a picture can be refused is its own sentence: the picture
   * is bigger than the Host keeps, the Host will not keep the bytes it was handed, this
   * browser could not read the file as a picture at all, the companion is gone, or her
   * stored picture could not be read.
   */
  avatarTitle: string;
  avatarHint: string;
  avatarChoose: string;
  avatarSaved: string;
  avatarTooLarge: string;
  avatarInvalid: string;
  avatarUndecodable: string;
  avatarNotFound: string;
  avatarUnreadable: string;
  avatarFailed: string;

  /**
   * Removing a companion for good - the one irreversible control on this surface.
   *
   * The sentences name exactly what goes and exactly what does not. What goes is every
   * record the player edits on this panel: her persona and how she speaks (the three
   * persona dimensions plus her performance directive), her picture, her scenario, her
   * opening lines, her own world book, her examples and the card additions kept beside
   * them. The hint and the confirmation carry the whole list, because the confirmation is
   * the moment of the act and may not say less than the sentence it replaces.
   *
   * What does not go is the conversations the player had with her, which stay on disk but
   * stop being listed once she is gone, because the Chat list is the mounted companion's
   * own partition. Neither catalogue may claim her conversations are destroyed, and
   * neither may promise a restore that does not exist.
   */
  companionDeleteTitle: string;
  companionDeleteHint: string;
  companionDelete: string;
  companionDeleteConfirm: string;
  companionDeleteConfirmYes: string;
  companionDeleteCancel: string;
  /** Why the control is absent for the companion in play, said in words rather than hidden. */
  companionDeleteInPlay: string;
  companionDeleted: string;
  companionDeleteConflict: string;
  companionDeleteNotFound: string;
  companionDeleteUnreadable: string;
  companionDeleteFailed: string;
}>;

const en: CharacterLabels = Object.freeze({
  loading: "Loading…",
  saving: "Saving…",
  saved: "Saved.",
  saveFailed: "Could not save. The content changed elsewhere; reload and retry.",
  discard: "Remove",

  importTitle: "Import a character card",
  importHint:
    "Choose a character card file (.json or .png). You can also paste the card text below. The file is read in your browser and stays on this machine.",
  importFileLabel: "Character card file",
  importChooseFile: "Choose card file",
  importPasteLabel: "Paste card text",
  importPasteHint: "SillyTavern V2/V3 JSON.",
  importPasteRequired: "There is nothing to import yet: paste the card's JSON here, or choose a file above.",
  importSubmit: "Import card",
  importBusy: "Importing…",
  importCreated: "Imported {{name}}.",
  importCreatedDetail:
    "She is archived safely in your local companion library. Choose her in the companions list above and she becomes the companion in play from the next start of GameBuddy.",
  importKept: "Kept {{count}} card field entries.",
  importLorebookCount: "Carries {{count}} lorebook entries.",
  importPreserved: "Kept {{count}} fields unchanged.",
  importNotUsed: "Could not use: {{fields}}.",
  importAllUsed: "Every card field was usable.",
  importLongField: "This description is long ({{chars}} chars); it may raise per-turn token use.",
  importVoiceCarried: "Keeps the card's own performance directive.",
  importVoiceDropped: "The card's own performance directive was too long and was not kept.",
  importWorldBookOmittedStandardMacro:
    "{{macro}} (a standard SillyTavern macro this companion cannot fill in at import)",
  importWorldBookOmittedUnknownMacro: "{{macro}} (not recognised - possibly a typo)",
  importClosingDirectionOmitted: "Her closing direction could not be used: it contains {{macros}}.",
  importDepthRemappedToPrefix:
    "{{count}} of her background entries asked to sit at an exact depth. To keep replies fast they now ride her standing context - they are still delivered, just not at the depth the card asked for.",
  importDepthRemappedToPerTurn:
    "{{count}} of her background entries asked to sit at an exact depth. To keep replies fast they now appear when their words come up - they are still delivered, just not at the depth the card asked for.",
  importFailed: "The card could not be imported. Check that it is a character card, then try again.",
  importFailedText: "That file is not readable character card text.",
  importFailedTooLarge: "That file is too large to import (limit 2 MB).",
  importReviewTitle: "Review before importing",
  importReviewHint:
    "Nothing has been imported yet. This is what the card says about her - what GameBuddy will keep and what it could not use - and she is created only when you confirm.",
  importReviewName: "The card names it {{name}}.",
  importReviewWillKeep: "Will keep {{count}} card field entries: {{fields}}.",
  importReviewConfirm: "Import this card",
  importReviewCancel: "Cancel",
  fieldName: "Name",
  fieldScenario: "Scenario",
  fieldVoiceDirective: "Performance directive",
  fieldPersona: "Persona",
  fieldPersonaInteractionStyle: "Interaction style",
  fieldPersonaExpressionStyle: "Expression style",
  fieldExampleDialogue: "Example dialogue",
  fieldOpening: "Opening",
  fieldAlternateOpening: "Alternate opening",
  fieldScript: "Script",
  fieldRegularExpressions: "Regular expressions",
  fieldMacros: "Macros",
  fieldQuickReplies: "Quick replies",
  fieldHtml: "HTML",
  fieldPromptOrder: "Prompt order",
  fieldSeparator: ", ",
  historyTitle: "Imported cards",
  historyHint: "Every imported card and what it kept or dropped.",
  historyEmpty: "No cards imported yet.",
  historyFailed: "The import history could not be read.",

  companionsTitle: "Companions",
  companionsEmpty: "No companions yet.",
  companionsUnreadable: "The companion list could not be read.",
  companionsRefreshFailed:
    "The companion was imported, but the list could not be refreshed. Reload the page to see them.",
  companionCurrent: "current",
  companionInPlay: "Your current companion plays until you choose another and restart GameBuddy.",
  companionInspect: "View {{name}}'s character",
  companionActivate: "Play as her",
  companionActivateFor: "Choose {{name}} as the companion in play",
  companionActivateBusy: "Recording…",
  companionActivationHint: "Saves for your next restart; each companion keeps her own chats and memory.",
  companionActivationRecorded: "Chosen for the next start: {{name}}.",
  companionActivationRestart:
    "Restart GameBuddy from its tray icon for her to take over - a restart is what applies the choice.",
  companionChosen: "chosen",
  companionStopGameBadge: "stop the game first",
  companionActivateFailed: "Her choice was not recorded, so she is still the one in play. Try it again.",
  companionActivateUnsupported: "This build does not serve choosing a companion. Update GameBuddy or reload the page.",
  companionSwitchAlreadyInPlay: "She is already the companion in play, so there is nothing to choose.",
  companionSwitchRequiresNoSession:
    "Stop the game first. She stays with the game that is already running, so another companion can join only once it stops.",
  companionSwitchRequestStale:
    "This installation started a different companion since you chose her, so the choice was dropped. Choose again here.",
  companionSwitchRecordUnreadable:
    "The recorded choice could not be read at the last start, so it was dropped and nothing changed. Choose her again.",
  companionSwitchUnavailable:
    "Her records could not be set aside, so the companion in play was left as she was. Nothing was lost - try choosing her again.",
  companionInspectorClose: "Close",
  companionInspectorInPlay: "This is the companion in play.",
  companionInspectorNotInPlay:
    "{{name}} is saved in your companion library. She is not the companion in play — this installation started with someone else. Close this and choose her in the roster if you want her to play from the next start.",
  companionInspectorReadOnly:
    "The description, scenario, openings, examples and speaking style shown here are edited for the companion in play — so her records can only be changed once she is the one playing.",
  companionInspectorUnavailable: "Her character details couldn't be loaded. Try again or reload the page.",
  companionInspectorPersonaTitle: "Description and personality",
  companionInspectorPersonaCore: "Who she is",
  companionInspectorScenarioAbsent: "She was made without a scenario.",
  companionInspectorOpeningsTitle: "Openings",
  companionInspectorGreetingsAbsent: "She was made without an opening; a chat with her starts empty.",
  companionInspectorWorldBookTitle: "Her own world book",
  companionInspectorWorldBookAbsent: "She was made without a world book.",
  companionInspectorHabitsTitle: "Her own habits",
  companionInspectorHabitsAbsent: "Her card gave her none she acts on by herself.",
  companionInspectorHabitsStaleSwitch: "A switched-off habit is no longer in her card.",
  companionInspectorHabitsRestore: "Restore the habits her card gave her",
  companionInspectorHabitsNotLoaded: "Her habits cannot be changed until her record is loaded.",
  habitsSaveFailed: "Could not save her habits. Try again.",
  companionInspectorAbsent: "She was made without one.",
  newCompanionTitle: "New companion",
  newCompanionHint: "You choose her name and nothing else: GameBuddy creates the rest of her.",
  newCompanionCreate: "Create companion",
  newCompanionNameRequired: "Give her a display name before creating her.",
  newCompanionPlaceholder: "e.g., Sunny",

  voiceTitle: "Performance directive",
  voiceHint:
    "The card's own guidance for how she behaves and sounds, applied after GameBuddy's general rules. Rewrite it or clear it however you like: this is where you make her yours.",
  voiceEmptyHint:
    "This companion has no performance directive yet. You can write one here; it is stored with her and used when she performs.",
  voiceFromCard: "From the card",
  voiceEditedByYou: "Edited by you",
  voiceText: "Behaviour and tone",
  voiceSave: "Save directive",
  voiceTextRequired: "Write the direction before saving it.",
  voiceClear: "Clear directive",
  voiceAdd: "Add a performance directive",
  voiceCancel: "Cancel",
  voiceSaveFailed: "Could not save the directive. It changed elsewhere; reload and retry.",
  voiceCleared: "Cleared.",
  voiceClearConfirm:
    "Clear her performance directive? The words are removed from her profile and every reply stops using them, " +
    "and nothing on this screen brings them back - keep a copy if you want them again.",
  voiceClearConfirmYes: "Clear the directive",
  voiceClearConfirmNo: "Keep the directive",

  examplesTitle: "Dialogue examples",
  examplesHint:
    "Short exchanges that show how she answers - one turn from you, one from her. They are sent to the model with her description, and they teach her register better than any adjective, so write them the way you want her to sound. Saving with every row blank removes them all.",
  examplesAbsent: "She has no examples yet, so nothing teaches the model how she talks.",
  examplesUserTurn: "You say",
  examplesCompanionTurn: "She answers",
  examplesAdd: "Add an example",
  examplesSave: "Save examples",
  examplesSaveFailed: "Could not save her examples. Try saving again.",
  examplesUnavailable: "Her examples could not be read, so there is nothing to edit here.",

  personaTitle: "Persona",
  personaHint: "How your companion sees you.",
  personaName: "Your display name",
  personaDescription: "Persona description",
  personaAbsent: "No persona saved yet.",
  personaPresent: "Saved",
  personaSave: "Save persona",
  personaNameRequired: "Your persona needs a display name before it can be kept.",

  scenarioTitle: "Scenario",
  scenarioHint: "The setting your companion assumes.",
  scenarioName: "Scenario name",
  scenarioDescription: "Scenario",
  scenarioAbsent: "No scenario saved yet.",
  scenarioSave: "Save scenario",
  scenarioNameRequired: "This scenario needs a name before it can be kept.",
  scenarioDescriptionRequired: "This scenario needs its setting before it can be kept.",
  defaultScenarioName: "Default Scenario",

  openingTitle: "Opening",
  openingHint: "The first message this character can open a chat with. You choose one when a chat starts.",
  openingLabel: "Opening label",
  openingVariantText: "Opening text",
  openingVariants: "Opening variants",
  openingAdd: "Add opening",
  openingAbsent: "No opening saved yet.",
  openingSave: "Save opening",
  defaultOpeningLabel: "Initial Greeting",

  worldBookTitle: "World books you can attach",
  worldBookHint:
    "World books from the library that this conversation can attach. Your companion's own world book is a different list, and it is always with her.",
  worldBookAttach: "Attach",
  worldBookDetach: "Detach",
  worldBookPending: "Saved. It fully applies on the next turn.",
  worldBookUnavailable: "The world book is unavailable for a moment. Try it again.",
  worldBookFailed: "The world book could not be updated. Try saving it again.",
  worldBookReadFailed: "The world book could not be read.",
  worldBookSelectionConflict:
    "The chat this panel was reading is no longer the selected one, so nothing was sent. Read it again to work on the chat that is selected now.",

  worldBookEmpty: "Your world book library is empty.",
  worldBookCreate: "Create a world book",
  worldBookCreateTitle: "New world book",
  worldBookEditTitle: "Editing {{title}}",
  worldBookDraftHint:
    "A world book is a title, a summary and at least one entry. An entry is used when your own words match one of its trigger words.",
  worldBookItemTitle: "Title",
  worldBookItemSummary: "Summary",
  worldBookItemTitleRequired: "This item needs a title before the library can keep it.",
  worldBookItemSummaryRequired: "This item needs a summary before the library can keep it.",
  worldBookEntriesLabel: "Entries",
  worldBookEntriesEmpty: "This world book carries no entries yet.",
  worldBookShowEntries: "Read it",
  worldBookHideEntries: "Close",
  worldBookEdit: "Edit",
  worldBookDelete: "Delete",
  worldBookDeleteConfirm: "Remove {{title}} from the library?",
  worldBookSave: "Save",
  worldBookCreateSubmit: "Create",
  worldBookCancel: "Cancel",
  worldBookEntryScope: "Whose fact is it",
  worldBookEntryScopeCompanion: "About her",
  worldBookEntryScopeSetting: "About the world",
  worldBookEntryTitle: "Entry title",
  worldBookEntrySummary: "What it says",
  worldBookEntryTitleRequired: "This entry needs a title before the library can keep it.",
  worldBookEntrySummaryRequired: "This entry needs its words before the library can keep it.",
  worldBookEntryKeys: "Trigger words",
  worldBookEntryKeysHint: "Separated by commas. Leave empty for an entry that is always on.",
  worldBookEntryEnabled: "In use",
  worldBookEntrySecondaryKeys: "Second condition words",
  worldBookEntrySecondaryKeysHint:
    "Separated by commas. These words never bring the entry in on their own: once a trigger word has matched, they decide whether it is used.",
  worldBookEntrySelectiveLogic: "The second condition needs",
  worldBookEntrySelectiveLogicNone: "Not set",
  worldBookEntrySelectiveLogicAndAny: "Any one of these words",
  worldBookEntrySelectiveLogicNotAll: "Not all of these words",
  worldBookEntrySelectiveLogicNotAny: "None of these words",
  worldBookEntrySelectiveLogicAndAll: "All of these words",
  worldBookEntrySelectiveLogicHint:
    "With no second condition words this does nothing. If you add them and leave this not set, any one of them is enough.",
  worldBookEntryAdd: "Add entry",
  worldBookEntryRemove: "Remove entry",
  worldBookEntryRemoveConfirm:
    'Remove the entry "{{title}}" from this world book? Its words leave this draft, and this screen cannot bring them back - saving is what deletes them for good, and cancelling keeps the saved copy.',
  worldBookEntryRemoveConfirmUntitled:
    "Remove this entry? It has no title yet, and its words leave this draft - this screen cannot bring them back, saving is what deletes them for good, and cancelling keeps the saved copy.",
  worldBookEntryRemoveConfirmYes: "Remove the entry",
  worldBookEntryRemoveConfirmNo: "Keep the entry",
  worldBookDeleted: "Removed from the library.",
  worldBookCreateFailed: "The world book could not be created. Try it again.",
  worldBookSaveFailed: "The world book could not be saved. Check the entries and save again.",
  worldBookDeleteFailed: "The world book could not be deleted. Try it again.",
  worldBookDetailFailed: "Its own text could not be read.",

  worldBookImport: "Import a lorebook file",
  worldBookImportFileLabel: "Lorebook file",
  worldBookImportBusy: "Importing…",
  worldBookImportImported: "Imported this world book into your library. Its entries are now in the list above.",
  worldBookImportInvalid: "That file is not a readable world book (JSON).",
  worldBookImportTooLarge: "That file is too large to import (limit 2 MB).",
  worldBookImportFailed: "The world book could not be imported. Check the file, then try it again.",

  worldBookExport: "Save this world book as a file",
  worldBookExportBusy: "Saving…",
  worldBookExportSaved: "Saved {{file}}. It can be imported again here or opened in another app.",
  worldBookExportFailed: "This world book could not be saved as a file. Try exporting it again.",

  companionWorldBookTitle: "Your companion's own world book",
  companionWorldBookHint:
    "The world book her card carried, kept here with her. An entry is used when your own words match one of its trigger words, unless it is marked as always on.",
  companionWorldBookReadFailed: "Her own world book could not be read. Reading it again may work.",
  companionWorldBookReplyUnreadable:
    "GameBuddy could not make sense of the answer about her own world book. Reading it again is unlikely to help: this version of GameBuddy does not understand that answer.",
  companionWorldBookCount: "Entries in her own book: {{count}}",
  companionWorldBookFilterLabel: "Filter entries",
  companionWorldBookFilterPlaceholder: "Search title or trigger words…",
  companionWorldBookFilterEmpty: 'No entries match "{{query}}".',
  companionWorldBookTriggerWords: "Trigger words: {{keys}}",
  companionWorldBookSecondCondition: "Also needs: {{keys}} ({{logic}})",
  companionWorldBookKeySeparator: ", ",
  companionWorldBookAlwaysOn: "Always with her",
  companionWorldBookDisabled: "Switched off",
  companionWorldBookNoEntries: "Her own book is here, but it carries no entries yet.",
  companionWorldBookEntryText: "What it says",

  companionWorldBookEdit: "Edit her own book",
  companionWorldBookEditTitle: "Editing her own world book",
  companionWorldBookEditHint:
    "Change an entry's text or its trigger words, or add and remove entries. Her own book is loaded when a chat starts, so a conversation that is already running keeps the background it loaded and picks this up when it starts again.",
  companionWorldBookEntryBody: "What it says",
  companionWorldBookEntryKeysHint:
    "Comma-separated. Used when your words match one of them; entries marked Always with her stay active.",
  companionWorldBookAddEntry: "Add entry",
  companionWorldBookRemove: "Remove entry",
  companionWorldBookRemoveConfirm: 'Remove the entry "{{title}}"?',
  companionWorldBookSave: "Save her own book",
  companionWorldBookEntryTitleRequired: "This entry needs a title before her book can keep it.",
  companionWorldBookEntryBodyRequired: "This entry needs its text before her book can keep it.",
  companionWorldBookUntitledEntry: "Untitled entry",
  companionWorldBookNoTriggerWords: "No trigger words yet",
  companionWorldBookConflict:
    "Her own book changed after you read it, so nothing was saved. Your entries are still here and saving again will apply them to the book that is there now.",
  companionWorldBookConflictEntryGone:
    "Her book no longer has these entries, so they are not the ones you opened: {{titles}}. Your version of their text is still in this editor, and saving again will put it back.",
  companionWorldBookAbsent: "She has no own world book to edit.",
  companionWorldBookInvalid:
    "GameBuddy cannot keep this as it stands: every entry needs a title and text, and a field may be over its limit. Nothing was saved. Give every entry a title and text, shorten what is over its limit, then save again.",
  companionWorldBookUnreadable: "Her own world book could not be read, so nothing was saved.",
  companionWorldBookBindingPartial:
    "Her own book was saved, but the conversations that were reading it could not be switched over to the new copy. Start GameBuddy again before you continue them.",
  companionWorldBookNotSaved:
    "Nothing was saved: her own book or her conversations' storage is unavailable. Try again.",

  exportTitle: "Save her as a character card",
  exportHint:
    "Saves the companion in play as a standard character card (V3), in either form: a JSON card (.json - her world book, scenario, openings and performance directive as text) or a PNG card (.png - her picture with that same card inside it). Either can be imported again here or in any app that reads character cards. A PNG card needs her own picture, so a companion without one can only save the JSON card.",
  exportJsonCard: "Export JSON card",
  exportPngCard: "Export PNG card",
  exportBusy: "Exporting…",
  exportSaved: "Saved {{file}}.",
  exportNothing: "There is no companion to export yet.",
  exportUnreadable: "Her records could not be read, so no card was made.",
  exportTooLarge:
    "Her records are too large to fit in a character card, so nothing was saved. Remove a few entries and export again.",
  exportImageAbsent:
    "She has no picture yet, so a PNG card has no image to carry. Open her row, use Give her a picture, then export again — or save the JSON card, which carries her records without a picture.",
  exportFailed: "The character card could not be exported. Try it again.",

  dispositionAccepted: "used",
  dispositionPreserved: "kept unchanged",
  dispositionDropped: "not used",
  dispositionRejected: "rejected",

  avatarTitle: "Her picture",
  avatarHint:
    "A PNG image GameBuddy keeps for her and draws wherever it draws her — the roster, the chat and the app bar. A PNG, JPEG or WebP picture is accepted: it is turned into a PNG here, before it is sent. Without one she is shown by her initial.",
  avatarChoose: "Give her a picture",
  avatarSaved: "She has this picture now.",
  avatarTooLarge: "That picture is too large to keep (limit 32 MB).",
  avatarInvalid: "That file is not a picture GameBuddy can keep. Choose a PNG, JPEG or WebP image.",
  avatarUndecodable:
    "GameBuddy could not read that file as a picture, so nothing was sent. Choose a PNG, JPEG or WebP image.",
  avatarNotFound: "That companion is no longer in your library, so nothing was saved.",
  avatarUnreadable: "Her picture could not be read, so nothing was saved.",
  avatarFailed: "Her picture could not be saved. Choose it again, or pick a smaller one.",

  companionDeleteTitle: "Remove this companion",
  companionDeleteHint:
    "This removes her for good: her persona and how she speaks, her picture, her scenario, her opening lines, her own world book, and her examples and card additions are all deleted. It cannot be undone. The conversations you had with her are not deleted - that text stays on this machine - but this Chat list only ever shows the companion in play, so her Chats are not opened or cleaned up from here, either before or after her removal.",
  companionDelete: "Delete her for good",
  companionDeleteConfirm:
    "Delete {{name}} for good? Her persona and how she speaks, her picture, her scenario, her opening lines, her own world book, and her examples and card additions are gone permanently. It cannot be undone. The conversations you had with her are not deleted - that text stays on this machine.",
  companionDeleteConfirmYes: "Delete her for good",
  companionDeleteCancel: "Keep her",
  companionDeleteInPlay:
    "She is the companion in play, so she cannot be deleted: the conversation you are having is hers.",
  companionDeleted: "{{name}} was removed.",
  companionDeleteConflict:
    "Her record changed after you opened this, so nothing was deleted. Close this, open her again, and delete her from there.",
  companionDeleteNotFound: "That companion is no longer in your library, so nothing was deleted.",
  companionDeleteUnreadable:
    "Her saved record could not be read, so nothing was deleted. Reopening her may tell you more.",
  companionDeleteFailed: "She could not be deleted, so she is still here. Try deleting her again.",
});

const zh: CharacterLabels = Object.freeze({
  loading: "加载中…",
  saving: "保存中…",
  saved: "已保存。",
  saveFailed: "无法保存。内容已在其他位置更改；请重新加载后再试。",
  discard: "移除",

  importTitle: "导入角色卡",
  importHint: "选择角色卡文件（.json 或 .png）。也可以在下方粘贴角色卡文本。文件在你的浏览器中读取，不会离开本机。",
  importFileLabel: "角色卡文件",
  importChooseFile: "选择角色卡文件",
  importPasteLabel: "粘贴角色卡文本",
  importPasteHint: "SillyTavern V2/V3 JSON。",
  importPasteRequired: "这里还没有可导入的内容：把角色卡的 JSON 粘贴进来，或在上方选择文件。",
  importSubmit: "导入角色卡",
  importBusy: "正在导入…",
  importCreated: "已导入 {{name}}。",
  importCreatedDetail:
    "她已安全归档到本地伙伴库。在上面那个伙伴列表里选她，她就会从 GameBuddy 下次启动开始成为在玩的伙伴。",
  importKept: "已保留 {{count}} 个卡片字段条目。",
  importLorebookCount: "包含 {{count}} 条世界书词条。",
  importPreserved: "有 {{count}} 个字段原样保留。",
  importNotUsed: "无法使用：{{fields}}。",
  importAllUsed: "卡片的所有字段均可使用。",
  importLongField: "该描述较长（{{chars}} 字符），可能会增加每轮 Token 消耗。",
  importVoiceCarried: "保留卡片自带的演出指导。",
  importVoiceDropped: "卡片自带的演出指导过长，未能保留。",
  importWorldBookOmittedStandardMacro: "{{macro}}（SillyTavern 标准宏，本伙伴在导入时无法取值）",
  importWorldBookOmittedUnknownMacro: "{{macro}}（无法识别，可能是拼写错误）",
  importClosingDirectionOmitted: "她的收尾指令未能使用：其中包含 {{macros}}。",
  importDepthRemappedToPrefix:
    "有 {{count}} 条背景设定要求放在对话的某个固定深度。为了保持回复速度，它们改为随她的常驻背景一起送达——内容仍在，只是不在卡片要求的深度。",
  importDepthRemappedToPerTurn:
    "有 {{count}} 条背景设定要求放在对话的某个固定深度。为了保持回复速度，它们改为在这些词被提到时出现——内容仍在，只是不在卡片要求的深度。",
  importFailed: "无法导入这张角色卡。请确认它是角色卡，然后再试一次。",
  importFailedText: "该文件不是可读取的角色卡文本。",
  importFailedTooLarge: "该文件过大，无法导入（上限 2 MB）。",
  importReviewTitle: "导入前确认",
  importReviewHint: "尚未导入任何内容。下面是卡片里关于她的内容——会保留什么、哪些用不上；只有你确认后才会创建她。",
  importReviewName: "卡片中的名称为 {{name}}。",
  importReviewWillKeep: "将保留 {{count}} 个卡片字段条目：{{fields}}。",
  importReviewConfirm: "导入此角色卡",
  importReviewCancel: "取消",
  fieldName: "名称",
  fieldScenario: "场景",
  fieldVoiceDirective: "演出指导",
  fieldPersona: "用户设定",
  fieldPersonaInteractionStyle: "互动风格",
  fieldPersonaExpressionStyle: "表达风格",
  fieldExampleDialogue: "对话示例",
  fieldOpening: "开场白",
  fieldAlternateOpening: "备用开场白",
  fieldScript: "脚本",
  fieldRegularExpressions: "正则表达式",
  fieldMacros: "宏",
  fieldQuickReplies: "快捷回复",
  fieldHtml: "HTML",
  fieldPromptOrder: "提示词顺序",
  fieldSeparator: "、",
  historyTitle: "已导入的角色卡",
  historyHint: "每次导入的角色卡，以及保留或丢弃的内容。",
  historyEmpty: "暂无已导入的角色卡。",
  historyFailed: "无法读取导入历史。",

  companionsTitle: "伙伴",
  companionsEmpty: "还没有伙伴。",
  companionsUnreadable: "无法读取伙伴列表。",
  companionsRefreshFailed: "伙伴已导入，但列表没能刷新；重新加载页面就能看到。",
  companionCurrent: "当前",
  companionInPlay: "当前在玩的伙伴会一直陪你，直到你选好另一位并重启 GameBuddy。",
  companionInspect: "查看 {{name}} 的角色",
  companionActivate: "设为在玩",
  companionActivateFor: "选 {{name}} 成为在玩的伙伴",
  companionActivateBusy: "正在记录…",
  companionActivationHint: "选择会在下次启动时生效；每位伙伴的对话与记忆各自独立保存。",
  companionActivationRecorded: "已为下次启动选好：{{name}}。",
  companionActivationRestart: "想让她上场，请从托盘图标重新启动 GameBuddy——重新启动才会兑现这个选择。",
  companionChosen: "已选好",
  companionStopGameBadge: "请先停掉游戏",
  companionActivateFailed: "没能记下这个选择，所以还是一位之前的伙伴。请再试一次。",
  companionActivateUnsupported: "当前版本不支持选择伙伴。请更新 GameBuddy 或重新加载页面。",
  companionSwitchAlreadyInPlay: "她已经就是在玩的伙伴，不用再选。",
  companionSwitchRequiresNoSession:
    "先停掉游戏再换。她跟着已经在运行的那个游戏，所以只有等它停下来，另一位伙伴才能加入。",
  companionSwitchRequestStale: "这次启动换了一位伙伴，所以那个选择被作废了。请在这里重新选一次。",
  companionSwitchRecordUnreadable: "上次启动读不出记下的选择，已经作废，什么都没有变。请重新选她。",
  companionSwitchUnavailable: "没能把她的资料收好，所以在玩的伙伴保持原样。什么都没丢——再选一次就好。",
  companionInspectorClose: "关闭",
  companionInspectorInPlay: "这就是在玩的伙伴。",
  companionInspectorNotInPlay:
    "{{name}} 已保存在你的伙伴库中。她不是在玩的伙伴——这次启动的是另一位。关掉这里，到伙伴列表里选她，她就会从下次启动开始陪你。",
  companionInspectorReadOnly:
    "这里显示的描述、场景、开场白、对话示例和说话方式，都是为「正在上场的同伴」编辑的——所以她的这些记录，要等她真正上场之后才能改。",
  companionInspectorUnavailable: "暂时无法读取她的角色资料，请稍后重试或重新加载页面。",
  companionInspectorPersonaTitle: "描述与性格",
  companionInspectorPersonaCore: "她是谁",
  companionInspectorScenarioAbsent: "创建她时没有场景。",
  companionInspectorOpeningsTitle: "开场白",
  companionInspectorGreetingsAbsent: "创建她时没有开场白；与她的对话会以空白开始。",
  companionInspectorWorldBookTitle: "她自己的世界书",
  companionInspectorWorldBookAbsent: "创建她时没有世界书。",
  companionInspectorHabitsTitle: "她自己的习性",
  companionInspectorHabitsAbsent: "这张卡没有给她能自己动起来的习性。",
  companionInspectorHabitsStaleSwitch: "有一个关掉的习性已经不在她的卡里了。",
  companionInspectorHabitsRestore: "还原她卡片自带的习性",
  companionInspectorHabitsNotLoaded: "她的记录还没读到，现在还不能改她的习性。",
  habitsSaveFailed: "无法保存她的习性，请再试一次。",
  companionInspectorAbsent: "创建她时没有这项设定。",
  newCompanionTitle: "新建伙伴",
  newCompanionHint: "你只需要给她起个名字，她其余的身份由 GameBuddy 生成。",
  newCompanionCreate: "创建伙伴",
  newCompanionNameRequired: "先给她一个显示名称，才能创建。",
  newCompanionPlaceholder: "例如：阿晴",

  voiceTitle: "演出指导",
  voiceHint:
    "卡片自带的行为与性格引导，排在 GameBuddy 的通用规则之后生效。你可以随意改写或清空，把她调成你喜欢的语气。",
  voiceEmptyHint: "这位伙伴还没有演出指导。你可以在这里写一条；它会随她保存，并在她演出时用于提示词。",
  voiceFromCard: "来自卡片",
  voiceEditedByYou: "你已修改",
  voiceText: "行为与性格引导",
  voiceSave: "保存指令",
  voiceTextRequired: "写点什么，再保存这段演出指导。",
  voiceClear: "清除指令",
  voiceAdd: "添加演出指导",
  voiceCancel: "取消",
  voiceSaveFailed: "无法保存指令。内容已在其他位置更改；请重新加载后再试。",
  voiceCleared: "已清除。",
  voiceClearConfirm:
    "清除她的演出指导？这些文字会从她的档案里移除，之后的回复都不再使用它们；这个界面无法把它们恢复，想再要请先自己留一份。",
  voiceClearConfirmYes: "确认清除指令",
  voiceClearConfirmNo: "保留指令",

  examplesTitle: "对话示例",
  examplesHint:
    "用几段短短的对话示范她怎么答——你说一句，她答一句。这些会连同她的描述一起送给模型，比任何形容词都更能教出她的语感，所以请照你希望她说话的样子写。所有行都留空保存，就会清掉全部示例。",
  examplesAbsent: "她还没有对话示例，所以模型没有任何样本可以学她怎么说话。",
  examplesUserTurn: "你说",
  examplesCompanionTurn: "她答",
  examplesAdd: "添加一段示例",
  examplesSave: "保存示例",
  examplesSaveFailed: "无法保存她的对话示例，请再试一次。",
  examplesUnavailable: "读不到她的对话示例，所以这里没有可编辑的内容。",

  personaTitle: "用户设定",
  personaHint: "你希望伙伴如何认识你。",
  personaName: "你的显示名称",
  personaDescription: "用户设定描述",
  personaAbsent: "还没有保存用户设定。",
  personaPresent: "已设置",
  personaSave: "保存用户设定",
  personaNameRequired: "用户设定还没有显示名称，存不下来。",

  scenarioTitle: "场景",
  scenarioHint: "伙伴所假设的情境。",
  scenarioName: "场景名称",
  scenarioDescription: "场景文本",
  scenarioAbsent: "还没有保存场景。",
  scenarioSave: "保存场景",
  scenarioNameRequired: "这个场景还没有名称，存不下来。",
  scenarioDescriptionRequired: "这个场景还没有情境内容，存不下来。",
  defaultScenarioName: "默认场景",

  openingTitle: "开场白",
  openingHint: "该角色用于开始对话的第一句话；开始新对话时你可以选择其中一个。",
  openingLabel: "开场白标签",
  openingVariantText: "开场白文本",
  openingVariants: "开场白变体",
  openingAdd: "添加开场白",
  openingAbsent: "还没有保存开场白。",
  openingSave: "保存开场白",
  defaultOpeningLabel: "默认开场白",

  worldBookTitle: "可关联的世界书",
  worldBookHint: "可以从库里关联到这次对话的世界书。伙伴自己的世界书是另一份清单，始终跟她在一起。",
  worldBookAttach: "关联",
  worldBookDetach: "解除关联",
  worldBookPending: "已保存，将在下一回合完全生效。",
  worldBookUnavailable: "世界书暂时用不了。请再试一次。",
  worldBookFailed: "无法更新世界书。请再保存一次。",
  worldBookReadFailed: "无法读取世界书。",
  worldBookSelectionConflict:
    "这个面板读的那条对话已经不是当前选中的那条了，所以什么都没提交。重新读取一下，再改现在选中的对话。",

  worldBookEmpty: "你的世界书库还是空的。",
  worldBookCreate: "新建世界书",
  worldBookCreateTitle: "新建世界书",
  worldBookEditTitle: "正在编辑 {{title}}",
  worldBookDraftHint: "一本世界书由标题、简介和至少一条词条组成。当你的话命中词条的触发词时，这条词条才会被用到。",
  worldBookItemTitle: "标题",
  worldBookItemSummary: "简介",
  worldBookItemTitleRequired: "这本世界书还没有标题，书库收不下它。",
  worldBookItemSummaryRequired: "这本世界书还没有简介，书库收不下它。",
  worldBookEntriesLabel: "词条",
  worldBookEntriesEmpty: "这本世界书里还没有词条。",
  worldBookShowEntries: "查看内容",
  worldBookHideEntries: "收起",
  worldBookEdit: "编辑",
  worldBookDelete: "删除",
  worldBookDeleteConfirm: "要把 {{title}} 从书库中删除吗？",
  worldBookSave: "保存",
  worldBookCreateSubmit: "创建",
  worldBookCancel: "取消",
  worldBookEntryScope: "属于谁的设定",
  worldBookEntryScopeCompanion: "关于她",
  worldBookEntryScopeSetting: "关于世界",
  worldBookEntryTitle: "词条标题",
  worldBookEntrySummary: "词条内容",
  worldBookEntryTitleRequired: "这条词条还没有标题，书库收不下它。",
  worldBookEntrySummaryRequired: "这条词条还没有内容，书库收不下它。",
  worldBookEntryKeys: "触发词",
  worldBookEntryKeysHint: "用逗号分隔。留空表示这条词条始终生效。",
  worldBookEntryEnabled: "启用",
  worldBookEntrySecondaryKeys: "附加条件词",
  worldBookEntrySecondaryKeysHint:
    "用逗号分隔。这些词不会单独带出词条：等某个触发词命中之后，由它们决定这条词条是否被用到。",
  worldBookEntrySelectiveLogic: "附加条件需要",
  worldBookEntrySelectiveLogicNone: "未设置",
  worldBookEntrySelectiveLogicAndAny: "其中任意一个词出现",
  worldBookEntrySelectiveLogicNotAll: "并非每个词都出现",
  worldBookEntrySelectiveLogicNotAny: "这些词一个都没出现",
  worldBookEntrySelectiveLogicAndAll: "每个词都出现",
  worldBookEntrySelectiveLogicHint: "没有填附加条件词时，这一项不起作用；填了词却没有选择时，其中任意一个出现就够。",
  worldBookEntryAdd: "添加词条",
  worldBookEntryRemove: "移除词条",
  worldBookEntryRemoveConfirm:
    "要把「{{title}}」这条词条从这本世界书里移除吗？它的文字会离开这份草稿，而这个界面无法把它找回来——保存才会真正删掉，取消则保留已保存的那份。",
  worldBookEntryRemoveConfirmUntitled:
    "要移除这条词条吗？它还没有标题，文字会离开这份草稿——这个界面无法把它找回来，保存才会真正删掉，取消则保留已保存的那份。",
  worldBookEntryRemoveConfirmYes: "移除这条词条",
  worldBookEntryRemoveConfirmNo: "保留这条词条",
  worldBookDeleted: "已从书库中删除。",
  worldBookCreateFailed: "无法创建这本世界书。请再试一次。",
  worldBookSaveFailed: "无法保存这本世界书。请检查词条后再保存一次。",
  worldBookDeleteFailed: "无法删除这本世界书。请再试一次。",
  worldBookDetailFailed: "无法读取它的内容。",

  worldBookImport: "导入世界书文件",
  worldBookImportFileLabel: "世界书文件",
  worldBookImportBusy: "正在导入…",
  worldBookImportImported: "已把这本世界书导入到你的书库，它的词条已在上面列表中。",
  worldBookImportInvalid: "该文件不是可读取的世界书（JSON）。",
  worldBookImportTooLarge: "该文件过大，无法导入（上限 2 MB）。",
  worldBookImportFailed: "无法导入这本世界书。请检查文件后再试一次。",

  worldBookExport: "把这本世界书保存为文件",
  worldBookExportBusy: "正在保存…",
  worldBookExportSaved: "已保存 {{file}}。可以在这里重新导入，也可以用其他应用打开。",
  worldBookExportFailed: "无法把这本世界书保存为文件。请再导一次。",

  companionWorldBookTitle: "伙伴自己的世界书",
  companionWorldBookHint:
    "她卡片自带的世界书，一直保存在她这里。当你自己的话命中某条词条的触发词时，这条词条才会被用到；标为常驻的除外。",
  companionWorldBookReadFailed: "无法读取她自己的世界书，可以再读一次。",
  companionWorldBookReplyUnreadable:
    "GameBuddy 读不懂关于她自己的世界书的那份回复。再读一次大概也没用，因为这一版 GameBuddy 认不出这种回复。",
  companionWorldBookCount: "她自己的世界书里有 {{count}} 条词条",
  companionWorldBookFilterLabel: "筛选词条",
  companionWorldBookFilterPlaceholder: "按标题或触发词筛选…",
  companionWorldBookFilterEmpty: "没有找到包含「{{query}}」的词条。",
  companionWorldBookTriggerWords: "触发词：{{keys}}",
  companionWorldBookSecondCondition: "附加条件：{{keys}}（{{logic}}）",
  companionWorldBookKeySeparator: "、",
  companionWorldBookAlwaysOn: "始终随行",
  companionWorldBookDisabled: "已停用",
  companionWorldBookNoEntries: "她的世界书已在这里，但里面还没有词条。",
  companionWorldBookEntryText: "看看正文",

  companionWorldBookEdit: "编辑她自己的世界书",
  companionWorldBookEditTitle: "正在编辑她自己的世界书",
  companionWorldBookEditHint:
    "可以修改词条的正文或触发词，也可以添加、移除词条。她自己的世界书在对话开始时载入，所以正在进行的对话仍使用已经载入的背景，改动会在对话重新开始时生效。",
  companionWorldBookEntryBody: "词条正文",
  companionWorldBookEntryKeysHint: "用逗号分隔；对话命中任一词即触发。勾选“始终随行”后每轮都会生效。",
  companionWorldBookAddEntry: "添加词条",
  companionWorldBookRemove: "移除词条",
  companionWorldBookRemoveConfirm: "要移除「{{title}}」这条词条吗？",
  companionWorldBookSave: "保存她自己的世界书",
  companionWorldBookEntryTitleRequired: "这条词条还没有标题，她的世界书收不下。",
  companionWorldBookEntryBodyRequired: "这条词条还没有正文，她的世界书收不下。",
  companionWorldBookUntitledEntry: "未命名词条",
  companionWorldBookNoTriggerWords: "还没有触发词",
  companionWorldBookConflict:
    "她的世界书在你读取之后已被改动，所以这次没有保存。你写的词条都还在，再保存一次就会写进她现在的世界书。",
  companionWorldBookConflictEntryGone:
    "这些词条已经不在她的世界书里了，已经不是你打开时的那几条：{{titles}}。它们的内容仍在这个编辑器里，再保存一次就会把它们写回去。",
  companionWorldBookAbsent: "她还没有自己的世界书可编辑。",
  companionWorldBookInvalid:
    "GameBuddy 无法保留这次改动：每条词条都需要标题和正文，也可能有字段超出上限。这次没有保存。给每条词条补上标题和正文，把过长的内容缩短，再保存一次。",
  companionWorldBookUnreadable: "无法读取她自己的世界书，这次没有保存。",
  companionWorldBookBindingPartial:
    "她的世界书已经保存，但正在读它的那些对话没能换到新的这一份。请重新启动 GameBuddy 后再继续这些对话。",
  companionWorldBookNotSaved: "没有保存：她的世界书或她对话的存储暂时不可用。请重试。",

  exportTitle: "把她另存为角色卡",
  exportHint:
    "把在玩的伙伴另存为标准的角色卡（V3），有两种形式：JSON 卡（.json——她的世界书、场景、开场白和演出指导，以文本保存）或 PNG 卡（.png——她的画像，卡片就装在画像里）。两种都可以在这里或任何读取角色卡的应用中重新导入。PNG 卡需要她自己的画像，因此没有画像的伙伴只能另存为 JSON 卡。",
  exportJsonCard: "导出 JSON 角色卡",
  exportPngCard: "导出 PNG 角色卡",
  exportBusy: "导出中…",
  exportSaved: "已保存 {{file}}。",
  exportNothing: "还没有可以导出的伙伴。",
  exportUnreadable: "无法读取她的档案，未能生成角色卡。",
  exportTooLarge: "她的档案太大，放不进一张角色卡，所以这次没有导出。请删掉几条再导出。",
  exportImageAbsent:
    "她还没有画像，PNG 角色卡里没有图片可放。打开她的资料，用「给她一张图片」，再导出；或者改存 JSON 角色卡——它同样携带她的设定，只是没有画像。",
  exportFailed: "无法导出这张角色卡。请再试一次。",

  dispositionAccepted: "已使用",
  dispositionPreserved: "原样保留",
  dispositionDropped: "未使用",
  dispositionRejected: "已拒绝",

  avatarTitle: "她的画像",
  avatarHint:
    "GameBuddy 为她保存的 PNG 图片，会用在所有画她的地方——伙伴列表、对话和顶栏。可以选择 PNG、JPEG 或 WebP 图片：它会在送出之前在这里转成 PNG。没有图片时显示她名字的首字母。",
  avatarChoose: "给她一张图片",
  avatarSaved: "现在她已用上这张图片。",
  avatarTooLarge: "这张图片太大，无法保存（上限 32 MB）。",
  avatarInvalid: "该文件不是 GameBuddy 能保存的图片，请选择 PNG、JPEG 或 WebP 图片。",
  avatarUndecodable: "GameBuddy 无法把这个文件读成图片，因此没有送出。请选择 PNG、JPEG 或 WebP 图片。",
  avatarNotFound: "这位伙伴已不在你的伙伴库中，因此没有保存。",
  avatarUnreadable: "无法读取她的画像，这次没有保存。",
  avatarFailed: "无法保存她的画像。请重新选一张，或者换一张更小的。",

  companionDeleteTitle: "移除这位伙伴",
  companionDeleteHint:
    "这会把她永久移除：她的设定与说话方式、她的画像、她的场景、她的开场白、她自己的世界书，以及她的对话示例和随卡片带来的附加内容，都会被删除。此操作无法撤销。你和她有过的对话不会被删除——那些文字仍在这台电脑上——但这里的对话列表只显示在玩的伙伴，因此无论她是否已被移除，她的对话都不从这里打开或清理。",
  companionDelete: "永久删除她",
  companionDeleteConfirm:
    "要永久删除{{name}}吗？她的设定与说话方式、她的画像、她的场景、她的开场白、她自己的世界书，以及她的对话示例和随卡片带来的附加内容都会永久消失。此操作无法撤销。你和她有过的对话不会被删除——那些文字仍在这台电脑上。",
  companionDeleteConfirmYes: "永久删除",
  companionDeleteCancel: "留下她",
  companionDeleteInPlay: "她正是在玩的伙伴，所以不能被删除：你正在进行的对话就是她的。",
  companionDeleted: "已移除{{name}}。",
  companionDeleteConflict: "在你打开这里之后她的记录已被改动，因此没有删除任何内容。请关闭这里，重新打开她，再删除。",
  companionDeleteNotFound: "这位伙伴已不在你的伙伴库中，因此没有删除任何内容。",
  companionDeleteUnreadable: "无法读取她保存的记录，因此没有删除任何内容。重新打开她可能会得到更多信息。",
  companionDeleteFailed: "没能删除她，所以她还在。请再试一次。",
});

export function characterLabels(locale: Locale): CharacterLabels {
  return locale === "zh-CN" ? zh : en;
}

/**
 * The player-facing name of one field the Host reported.
 *
 * The caller hands over the Host's own identifier and gets back a word the
 * player reads. The vocabulary is the Host's candidate fields
 * (`st-card-import-service.ts`) plus the card keys its decoder refuses
 * (`st-card-import.ts`, the executable-control family); an identifier from
 * outside it is spelled out from its own key rather than printed raw, so no
 * identifier reaches the DOM even when a card carries a field this list has
 * never seen.
 */
export function characterFieldLabel(field: string, labels: CharacterLabels): string {
  const key = field.toLowerCase();
  switch (key) {
    case "name":
      return labels.fieldName;
    case "scenario":
      return labels.fieldScenario;
    case "system_prompt":
      return labels.fieldVoiceDirective;
    case "persona_core":
      return labels.fieldPersona;
    case "persona_interaction_style":
      return labels.fieldPersonaInteractionStyle;
    case "persona_expression_style":
      return labels.fieldPersonaExpressionStyle;
    case "first_greeting":
      return labels.fieldOpening;
    case "alternate_greetings":
      return labels.fieldAlternateOpening;
    default:
      break;
  }
  if (/^example_\d+$/u.test(key)) return labels.fieldExampleDialogue;
  if (/^alternate_greeting_\d+$/u.test(key)) return labels.fieldAlternateOpening;
  if (/^(?:script|stscript)$/u.test(key)) return labels.fieldScript;
  if (/^regex(?:es)?(?:_scripts?)?$/u.test(key) || key === "scripts") return labels.fieldRegularExpressions;
  if (/^macros?$/u.test(key)) return labels.fieldMacros;
  if (/^quick_?repl(?:ies)?$/u.test(key)) return labels.fieldQuickReplies;
  if (key === "html") return labels.fieldHtml;
  if (/^prompt_?order$/u.test(key)) return labels.fieldPromptOrder;
  return humanizeFieldKey(field);
}

/**
 * An identifier the vocabulary does not know, spelled out from its own key. The
 * underscores are what makes a key read as an identifier; the sentence is the
 * fallback, and it is deliberately not the raw key.
 */
function humanizeFieldKey(field: string): string {
  const words = field.split(/[\s_]+/u).filter((word) => word.length > 0);
  const [first, ...rest] = words;
  if (first === undefined) return field;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(" ");
}

const DEFAULT_STORED_LABELS = {
  scenario: "Default Scenario",
  opening: "Initial Greeting",
} as const;

export function localizeDefaultLabel(
  value: string,
  kind: keyof typeof DEFAULT_STORED_LABELS,
  labels: CharacterLabels,
): string {
  if (value !== DEFAULT_STORED_LABELS[kind]) return value;
  return kind === "scenario" ? labels.defaultScenarioName : labels.defaultOpeningLabel;
}

export function restoreDefaultLabel(
  displayValue: string,
  rawStoredValue: string | null | undefined,
  kind: keyof typeof DEFAULT_STORED_LABELS,
  labels: CharacterLabels,
): string {
  const canonical = DEFAULT_STORED_LABELS[kind];
  const localized = kind === "scenario" ? labels.defaultScenarioName : labels.defaultOpeningLabel;
  if (rawStoredValue === canonical && displayValue === localized) return canonical;
  return displayValue;
}
