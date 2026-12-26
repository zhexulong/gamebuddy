/**
 * The management domain's panels, mounted by BOTH of this product's shells.
 *
 * The standalone management shell (`ManagementApp`) and the composed product
 * shell (`ComposedReferenceGameApp`) are two views of one durable state
 * (design/28 §2, design/104 §2): the composed root serves the same management
 * dispatcher on the same origin, session and CSRF chain, so the Chats, Memory,
 * World Info and Settings surfaces are the management surface's own panels
 * rather than a second, thinner implementation. The read and mutation state
 * machines live here once; each panel takes the management wire client, the
 * broker session's CSRF token and the validated read-back it must show, and
 * calls back for every mutation, exactly like `CharactersPanel`.
 *
 * Capability honesty - one flag, from the one snapshot the mount serves:
 *
 * - Every shell's snapshot carries the Memory capability its reader answered
 *   (`memory-state-projection.ts` on the Host: `readAvailable` from the durable
 *   Memory read, `mutationAvailable` from the mounted `memory.mutate` route). A
 *   panel therefore takes the flag and hides the authoring control when the Host
 *   said it does not serve the write - it never infers the capability from a
 *   route that merely answered.
 * - `chat.worldInfo` and the operation list stay the mount's own: the management
 *   surface's snapshot projects this profile's World Info and operations, while
 *   the composed root's Chat half projects the bound World Info read beside it.
 *   Both are passed in the same way: what a mount does not publish, it does not
 *   hand a panel.
 *
 * A notice is the one owner decision left to the mount: when `onNotice` is given
 * the panel routes every outcome to it (the management shell's one
 * `role="status"` banner); when it is absent the panel renders the outcome
 * itself, so the composed shell's surface reports it in place.
 */
import { Archive, ChevronRight, Download, Pencil, ScrollText, Sparkles, Trash2 } from "lucide-react";
import {
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { AppearanceChoice } from "../appearance";
import type { ChatLifecycleStatus } from "../chat-lifecycle-statuses.generated";
import { type ChatModelRoute, readChatModelRoute } from "../chat-model-route";
import { problemTextWithCode } from "../composed-problem-view";
import type { Locale, Messages } from "../i18n";
import { memoryViewOf, useMemoryCurate } from "./memory-curate-controller";
import {
  type ChatExportV1,
  type ChatTitleV1,
  createManagementPipelineApi,
  MAX_GAME_PROMPT_ADDITION_CHARS,
  type ManagementPipelineApi,
  SAMPLING_TEMPERATURE_MAX,
  SAMPLING_TEMPERATURE_MIN,
  type TavernAppearancePreferenceV1,
  type TavernConnectionProviderV1,
  type TavernConnectionStateV1,
  type TavernConnectionThinkingLevelV1,
  type TavernEmbeddingPreferenceV1,
  type TavernGamePromptAdditionV1,
  type TavernMemoryCollectionConsentV1,
  type TavernMemoryCollectionPreferenceV1,
  type TavernModelProfilesV1,
  TavernProblemError,
  TavernProtocolError,
  type TavernSamplerPreferenceV1,
  type TavernUiLanguagePreferenceV1,
  type TavernVoiceDevicesV1,
} from "../management-pipeline-api";
import { useArmedConfirmation } from "./armed-confirmation";
import { ContextDrawer } from "./ContextDrawer";
import { isImeProcessingKey } from "./ime-composition";
import { MarkdownMessage } from "./MarkdownMessage";
import {
  AppearanceSettingsPanel,
  type AppearanceView,
  type ConnectionForm,
  ConnectionSettingsPanel,
  type ConnectionView,
  companionLocaleForUiLocale,
  connectionProblemText,
  EmbeddingSettingsPanel,
  type EmbeddingView,
  LanguageSettingsPanel,
  type LanguageView,
  MemoryCollectionSettingsPanel,
  type MemoryCollectionView,
  type MemoryMutationOutcome,
  MemoryPanel,
  type MemoryView,
  ModelProfilesPanel,
  type ModelProfilesView,
  modelProfileProblemText,
  type UiLanguageView,
  VoiceSettingsPanel,
  type VoiceView,
} from "./management-panels";
import { openingVariantName } from "./opening-variant-labels";
import { useChoiceDraft, useDraft, useDraftOverAuthority } from "./surface-drafts";

/**
 * The management wire client, re-exported so a shell has one entry point for the
 * management domain (its panels and the client those panels run on) instead of
 * reaching into the management surface's own modules.
 */
export { createManagementPipelineApi };

/**
 * The one closed notice vocabulary both shells already render: `labels.success`
 * on an accepted mutation, `labels.failure` (or the operation's own closed
 * text) on a rejected one. Never a raw problem body.
 */
export type ManagementSurfaceNotice = Readonly<{ kind: "success" | "failure"; text: string }>;

/**
 * `report` sends the outcome to the mount when it owns the banner, and keeps it
 * locally when it does not.
 */
function useSurfaceNotice(
  onNotice: ((notice: ManagementSurfaceNotice) => void) | undefined,
): Readonly<{ inline: ManagementSurfaceNotice | null; report: (notice: ManagementSurfaceNotice) => void }> {
  const [inline, setInline] = useState<ManagementSurfaceNotice | null>(null);
  const report = (notice: ManagementSurfaceNotice): void => {
    if (onNotice !== undefined) {
      onNotice(notice);
      return;
    }
    setInline(notice);
  };
  return { inline, report };
}

function SurfaceNotice({ notice }: Readonly<{ notice: ManagementSurfaceNotice | null }>): ReactElement | null {
  if (notice === null) return null;
  return (
    <p role="status" className={notice.kind === "success" ? "success-banner" : "error-banner"}>
      {notice.text}
    </p>
  );
}

/** The metadata-only Chat list row the `chat.list` route projects (design/26 §4.3). */
type ChatListEntry = Readonly<{
  handle: string;
  title: string | null;
  status: ChatLifecycleStatus;
  managementRevision: number;
  isSelected: boolean;
  /** The Host's durable last-activity time for the thread. */
  updatedAtMs: number;
  /** Plain-text last-message preview the Host already stripped and bounded. */
  preview: string | null;
}>;

type ChatListView = readonly ChatListEntry[] | "loading" | "error";

/** One choice in the opening picker: her authored opening, and the id this read minted for it. */
type OpeningOption = Readonly<{ label: string | null; text: string; optionId: string }>;

function chatListRows(view: ChatListView): readonly ChatListEntry[] {
  return view === "loading" || view === "error" ? [] : view;
}

/**
 * The download's own file name: a bounded, filesystem-safe spelling of the Chat's display name, so
 * a title that is empty, very long or full of separators still yields a name the browser will save.
 */
function transcriptFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : "chat";
}

/**
 * How many facts of the conversation the Host's own export left out. The number is what the player
 * is told: the export's `field` values are the interchange's own identifiers (`message_ids`,
 * `swipes`), and printing those would put the artifact's vocabulary in the product's face.
 */
function exportDroppedFacts(exported: ChatExportV1): number {
  return exported.dispositions.filter((disposition) => disposition.classification !== "accepted_typed").length;
}

/**
 * What the chooser shows for one opening: the line the player chooses on, and the
 * stage direction that precedes it when the opening opens on a beat.
 *
 * A real card's opening opens on `*…*` - a rainy roof, a hand on the kettle -
 * before the companion says anything, and a chooser between openings reads the
 * line SHE says: showing the leading beat shows the player the scenery instead of
 * the character, and printing it raw showed her the asterisks. So the first
 * non-beat line is the option's text, and a leading beat is kept beside it as the
 * option's own action line. Both are rendered through `MarkdownMessage`, the same
 * renderer the transcript uses, so `*…*` is the transcript's own
 * `<em class="message-action">` and never literal stars.
 */
function openingPreview(text: string): Readonly<{ action: string | null; spoken: string }> {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const isBeat = (line: string): boolean => {
    const normalized = line.replace(/＊/gu, "*");
    return normalized.length > 2 && normalized.startsWith("*") && normalized.endsWith("*");
  };
  const first = lines[0] ?? "";
  if (!isBeat(first)) return { action: null, spoken: first };
  return { action: first, spoken: lines.find((line) => !isBeat(line)) ?? first };
}

/**
 * The row's own last-activity stamp: the catalogue's two relative words for today
 * and yesterday, and the platform's own short numeric date beyond them. The
 * granularity is a calendar day, which is the truth the Host records but cannot
 * separate two Chats opened the same day; the row's own name is what tells those
 * two apart, and this line and the preview are the row's facts about itself.
 */
function chatRowStamp(updatedAtMs: number, labels: Messages, nowMs: number): string {
  const updated = new Date(updatedAtMs);
  const now = new Date(nowMs);
  const startedAt = (value: Date): Date => new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const updatedDay = startedAt(updated).getTime();
  const today = startedAt(now).getTime();
  if (updatedDay === today) return labels.chatRowToday;
  if (updatedDay === startedAt(new Date(today - 86_400_000)).getTime()) return labels.chatRowYesterday;
  return updated.toLocaleDateString();
}

/**
 * The Chats panel: the metadata-only list, the exact rename and the retention
 * transitions, over the mounted profile's own routes.
 *
 * Rename ordering (frozen): the entry's managementRevision from the last
 * validated list -> PUT /chat/title with the target's own handle and that
 * revision -> the validated durable read-back replaces the entry, so the list
 * never shows a guessed revision or title; any rejection re-reads the
 * authoritative list before the failure is reported.
 *
 * `renameAvailable`/`retentionAvailable` are the mount's capability flags: a
 * management profile that publishes no `chat.rename` passes `false` and the
 * control is absent; `undefined` means this mount cannot see that projection and
 * the served list is the capability (see the file header).
 *
 * Every row's rename, archive and trash name that row's own Chat, not the mounted
 * one: the command carries the row's handle and CASes its own management revision, so
 * cleaning up history never means switching into each Chat first, and a target that is
 * not the mounted row leaves the mounted conversation - and its live stream - exactly as
 * it is. Only a transition of the MOUNTED row moves the shell, through
 * `onCurrentChatRemoved` (see the row's own note) - or, when the removal emptied the
 * active list, through the New Chat creation `applyChatRemoval` performs (see its note).
 */
export function ChatsSurfacePanel({
  api,
  csrfToken,
  labels,
  selectionGeneration,
  currentChatHandle,
  renameAvailable,
  retentionAvailable,
  createAvailable,
  selectAvailable,
  onRenamedTitle,
  onChatSwitched,
  onMountedChatChosen,
  onCurrentChatRemoved,
  onNotice,
}: Readonly<{
  api: ManagementPipelineApi;
  csrfToken: string;
  labels: Messages;
  /** The mounted selection's generation: the mounted operations (`chat.create`, `chat.select`, `chat.opening`) carry it. */
  selectionGeneration: number;
  currentChatHandle: string;
  renameAvailable?: boolean;
  retentionAvailable?: boolean;
  /**
   * New Chat (design/26 §4.4). `false` means the mount knows the Host published no
   * `chat.create` route and the control is absent; `undefined` means this mount cannot see that
   * projection and the served route is the capability, exactly like `renameAvailable`.
   */
  createAvailable?: boolean;
  /**
   * Chat selection (ADR 0009). `false` means the mount knows the Host published no `chat.select`
   * route and the rows are not selectable; `undefined` means the served route is the capability.
   */
  selectAvailable?: boolean;
  /** Lets the mount fold the validated rename read-back into its own mounted session. */
  onRenamedTitle?: (handle: string, result: ChatTitleV1) => void;
  /**
   * Fires after the Host committed an in-process switch to another Chat. The opening index is the
   * opening a creation asked for, if any - the shell holds the successor mount's generation, so it
   * is where that opening is committed (see `createChat`).
   *
   * The answer is whether this window followed the selection: `false` means the Host committed the
   * switch and the shell could not adopt the successor mount, which the row's own report states
   * (`chatSwitchFailed`) rather than answering "switched".
   */
  onChatSwitched?: (openingTargetIndex?: number) => Promise<boolean>;
  /**
   * Fires when the player chose the Chat that is already mounted. That is not a
   * selection - there is nothing to switch to and no `chat/select` is issued - but
   * it is the player asking for that conversation, so the mount shows the surface
   * the conversation lives on.
   */
  onMountedChatChosen?: () => void;
  /**
   * Fires after a retention transition removed the mounted Chat from the active
   * list. The shell owns the selection, so the panel reports the removal instead
   * of only refreshing its own list: the mounted conversation no longer exists in
   * the active list and the shell must move its selection and its live cursor off
   * the dead thread.
   */
  onCurrentChatRemoved?: (handle: string) => void;
  onNotice?: (notice: ManagementSurfaceNotice) => void;
}>): ReactElement {
  const [list, setList] = useState<ChatListView>("loading");
  const [chatFilter, setChatFilter] = useState<ChatLifecycleStatus>("active");
  const [busy, setBusy] = useState(false);
  /**
   * The rename editor's two facts, in the shelf's own store rather than in this panel.
   *
   * The shell renders this surface conditionally like every other (`shownSurface === …` in
   * `ComposedReferenceGameApp`), so a `useState` here came back CLOSED after a trip away - which does
   * not lose the typed title so much as make it unreachable, and that costs the player the same work.
   *
   * Which row is open and what was typed in it are two facts, and the second is keyed by the Chat's
   * own handle: a title half-typed on one row belongs to that row, so pressing another row's pencil
   * and later coming back finds the first one's words where they were left. The words are seeded from
   * the row's own durable title, so an untouched editor shows the truth the list just read rather than
   * a copy this panel made, and a landed rename clears the draft instead of racing the re-read.
   */
  const renameOpen = useChoiceDraft<string>("chats.rename-open", "");
  /** The row whose editor is open, or `null`: `""` is no row, because a Chat handle is never empty. */
  const renameHandle = renameOpen.value === "" ? null : renameOpen.value;
  const renameTitle = useDraft(
    `chats.rename.${renameHandle ?? "closed"}`,
    renameHandle === null ? "" : (chatListRows(list).find((chat) => chat.handle === renameHandle)?.title ?? ""),
  );
  // The exact durable opening of the Chat this panel just created: design/26 §4.4 renders the
  // greeting message 0 before it claims success, and the created Chat is NOT the mounted one.
  const [created, setCreated] = useState<Readonly<{ opening: string }> | null>(null);
  const [creating, setCreating] = useState(false);
  // The companion's own greeting set, from the route that already serves it: the same record a new
  // Chat opens on and the same set `chat.opening` pages through, so the picker can never name an
  // opening the Host would not commit. A set with one entry is not a choice, and an unreadable one is
  // not inventable: `null` is either of those, and the New Chat control then stays the single button
  // it has always been.
  const [openings, setOpenings] = useState<readonly OpeningOption[] | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // One opening at a time: the chooser is a list of choices, and a player who asks to read one
  // is deciding about that one - collapsing the previous keeps the list scannable and the
  // state trivial (a single id rather than a set that grows as the player explores).
  const [expandedOpening, setExpandedOpening] = useState<string | null>(null);
  /** The control that opens the picker; focus returns here when it closes. */
  const newChatRef = useRef<HTMLButtonElement>(null);
  // The Chat whose switch is in flight. Switching another Chat is a focus transfer, so this is
  // never a refusal: the row stays selectable and this only marks the request that is out, so a
  // click during a generating turn does not look ignored while the Host aborts and switches.
  const [selecting, setSelecting] = useState<string | null>(null);
  // The row's destructive action is a deliberate one: the first click only arms
  // this, and the request waits for the confirm button. Same shape as the Game
  // surface's endgame block, so the product has one vocabulary for it.
  const [confirmation, setConfirmation] = useState<Readonly<{
    handle: string;
    operation: "archive" | "trash";
    selectedAtArm: string;
  }> | null>(null);
  // The Chat whose transcript export is in flight. Export is a read and a
  // download, not a mutation, so it never moves the mounted selection and the
  // list is untouched; this only marks the row so a slow read is not silent.
  const [exporting, setExporting] = useState<string | null>(null);
  const { inline, report } = useSurfaceNotice(onNotice);
  // The row's rename editor is the same arm-and-close pair the destructive rows use
  // (`armed-confirmation.ts`): opening it REPLACES the pencil that was pressed with a field,
  // so without this the page drops focus onto `<body>` the moment the pencil is clicked, and
  // again when the editor closes under the player. The trigger is whichever pencil opened the
  // editor - the pencils share the ref, and the editor's own mount is what re-attaches it, so
  // it can only ever hold the one row that is being renamed.
  const renamePair = useArmedConfirmation(renameHandle !== null, () => {
    // Closing is the player discarding the words: the row goes, and so does what was typed in it.
    renameOpen.clear();
    renameTitle.clear();
  });
  // The row's archive/trash pair takes the same shape (`armed-confirmation.ts`): arming REPLACES
  // the row's control strip with the confirmation, so without it the page drops focus onto
  // `<body>` at both ends, and Escape reaches the shell's window handler - which leaves the whole
  // surface instead of answering the confirmation. One pair per operation, because each one has
  // to answer back to the control that was actually pressed.
  const closeRetention = (): void => setConfirmation(null);
  const archivePair = useArmedConfirmation(confirmation?.operation === "archive", closeRetention);
  const trashPair = useArmedConfirmation(confirmation?.operation === "trash", closeRetention);
  const armedPair = confirmation?.operation === "trash" ? trashPair : archivePair;

  useEffect(() => {
    let active = true;
    setList("loading");
    void (async () => {
      try {
        const read =
          chatFilter === "active" ? await api.listChats() : await api.listChats({ apiVersion: 1, state: chatFilter });
        if (active) setList(read.chats);
      } catch {
        if (active) setList("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [api, chatFilter]);

  // The companion's own greeting set is read when the drawer OPENS, not once per mount: it is her
  // authored opening, the player edits it on the Characters surface, and a set read at mount answered
  // the press with the opening they had already corrected away from. Nothing else in this panel needs
  // the set beforehand - the control is one button either way - so there is one read and it is the
  // drawer's own (see `pressNewChat`).
  const readOpenings = async (): Promise<readonly OpeningOption[] | null> => {
    try {
      const greeting = await api.readGreeting();
      const current =
        greeting.present && greeting.variants.length > 1
          ? greeting.variants.map((variant, position) => ({ ...variant, optionId: `opening-${position}` }))
          : null;
      setOpenings(current);
      return current;
    } catch {
      setOpenings(null);
      return null;
    }
  };

  // An armed confirmation is armed against one exact row: the same discipline the
  // endgame block uses, so a stale arm cannot fire an action on a row the player
  // is no longer looking at (the list re-reads on every mutation and rejection).
  // The arm names the mounted selection it was taken under as well as the row, so
  // moving to another Chat drops it instead of leaving a destructive action primed
  // behind the player's back.
  useEffect(() => {
    if (confirmation === null) return;
    if (
      confirmation.selectedAtArm !== currentChatHandle ||
      !chatListRows(list).some((chat) => chat.handle === confirmation.handle)
    )
      setConfirmation(null);
  }, [confirmation, list, currentChatHandle]);

  /**
   * Re-reads the authoritative active list and hands it back to the caller that asked.
   * `null` is the read that failed: the projection is then the error state, and no
   * caller may treat an unreadable list as an empty one - the empty list is the fact
   * `applyChatRemoval` acts on.
   */
  const reread = async (stateFilter: ChatLifecycleStatus = chatFilter): Promise<readonly ChatListEntry[] | null> => {
    try {
      const read =
        stateFilter === "active" ? await api.listChats() : await api.listChats({ apiVersion: 1, state: stateFilter });
      setList(read.chats);
      return read.chats;
    } catch {
      setList("error");
      return null;
    }
  };

  const rename = (handle: string, title: string): void => {
    const entry = chatListRows(list).find((chat) => chat.handle === handle);
    if (entry === undefined) {
      closeRename();
      report({ kind: "failure", text: labels.failure });
      return;
    }
    void (async () => {
      try {
        const result = await api.renameChatTitle(
          {
            apiVersion: 1,
            chatHandle: handle,
            expectedManagementRevision: entry.managementRevision,
            title,
          },
          csrfToken,
        );
        // The editor closes on the fact that says the rename LANDED, never before it. Closing first
        // spent the typed title on every refusal - an offline request, a stale revision, a refusal
        // the Host named - so the player had to type it again to retry a rename that had not
        // happened (AGENTS.md, "Draft preservation").
        closeRename();
        onRenamedTitle?.(handle, result);
        setList((current) =>
          chatListRows(current).map((chat) =>
            chat.handle === handle
              ? { ...chat, title: result.title, managementRevision: result.managementRevision }
              : chat,
          ),
        );
        report({ kind: "success", text: labels.success });
      } catch (error) {
        // Every rejection re-reads the durable list so the panel never shows a
        // stale revision; the problem is then player-visible. The editor stays open with the
        // player's own words in it, and the row's fresh title is the value the next save CASes on.
        await reread();
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Closes the rename editor and gives the pencil back its focus.
   *
   * The module names the step `cancel` because its first user was a destructive confirmation;
   * here it is only the close half - Escape stops there and writes nothing, and Enter closes
   * through it and then commits the title it was asked to save.
   */
  const closeRename = renamePair.cancel;

  /**
   * The editor's own keyboard path: Enter saves, Escape dismisses, and both give the pencil
   * back. `stopPropagation` on the Escape is the module's, so a dismissal is not also a
   * dismissal of the surface the row sits on.
   */
  const renameKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // The input method's own Enter confirms a candidate; it must not also save the title.
    if (isImeProcessingKey(event.nativeEvent)) return;
    if (event.key === "Escape") {
      renamePair.onConfirmKeyDown(event);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (renameHandle === null) return;
    const next = renameTitle.value.trim();
    if (next.length > 0) rename(renameHandle, next);
    else closeRename();
  };

  /**
   * New Chat (design/26 §4.4): one creation at a time, then the durable list is re-read, so the
   * panel only ever shows Chats the store actually holds. Creation is followed by the **same**
   * selection a row click makes: a conversation the player has just created and then has to find in
   * the list and click again is a conversation they have not started, and the surface already knows
   * how to land in one (`onChatSwitched` adopts the mount and moves the region). The creation itself
   * claims only that the Chat exists - the switch is what moves the player, and it is reported only
   * when the mounted identity really changed.
   *
   * `openingTargetIndex` is the opening the player picked in the catalogue. It is carried to the
   * shell rather than committed here: `chat.opening` addresses the MOUNTED Chat under the selection
   * generation of that mount, and a settled switch is what mounts this Chat and mints its
   * generation - so the shell, holding the fresh read, is the only caller that can name it.
   */
  const createChat = async (openingTargetIndex?: number): Promise<boolean> => {
    if (creating) return false;
    setCreating(true);
    try {
      const result = await api.createChat({ apiVersion: 1, selectionGeneration }, csrfToken);
      setCreated(result.opening === null ? null : { opening: result.opening });
      await reread();
      // The created Chat's own handle, from the Host's own read-back - never an
      // identity composed here.
      const selected = await requestSelection(result.chat.handle, openingTargetIndex);
      // The Chat is durable in every outcome; what a chosen opening adds is a second thing that
      // can fail, and it fails alone: the Chat exists on the default opening, and that is what
      // the player is told instead of a generic failure. A switch this window could not follow is
      // its own sentence too: the Host selected the Chat, the window stayed where it was, and the
      // list the player is standing on is where it can be opened again (`chatSwitchFailed`).
      report(
        selected === "not_landed"
          ? { kind: "failure", text: labels.chatSwitchFailed }
          : selected === "in_flight" && openingTargetIndex !== undefined
            ? { kind: "failure", text: labels.chatCreatedWithDefaultOpening }
            : { kind: "success", text: selected === "in_flight" ? labels.chatSelectTurnNotAbortable : labels.success },
      );
      return true;
    } catch (error) {
      // A rejection may still hide a committed creation, so the authoritative
      // list is re-read BEFORE the failure is reported.
      await reread();
      report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      return false;
    } finally {
      setCreating(false);
    }
  };

  /**
   * The New Chat press: read her current opening set, then either offer it or create.
   *
   * `null` from the read means there is nothing to choose - she has no record, the read failed, or
   * she has exactly one opening - and the press is the single-button creation it has always been.
   * The read belongs here rather than to a mount effect because the set is her authored opening and
   * the player edits it on another surface: a set read once per mount answered this press with the
   * opening they had already corrected away from.
   */
  const pressNewChat = (): void => {
    void (async () => {
      const current = await readOpenings();
      if (current === null) void createChat();
      else setPickerOpen(true);
    })();
  };

  /**
   * Chat selection (ADR 0009 / ADR-0010). Selecting another Chat is a focus transfer, so the
   * request is never refused for a generating turn: the Host aborts the mounted turn through the
   * same cancel path an explicit Stop uses - a turn whose attempt had not started included - lets
   * that abort settle, releases the runtime and mounts the target, then answers `switched` - the
   * surface re-reads the authoritative list and the shell reloads the target's transcript.
   * `turn_in_flight` is only the fail-closed answer for a mounted turn that path could not abort:
   * the runtime deliberately stayed where it was, and the recorded selection is durable. A bounded
   * refusal (`selection_conflict`) re-reads the durable list before it is reported.
   */
  /**
   * One selection request, shared by the row click and by creation.
   *
   * It returns what actually happened rather than reporting it, because the two callers may claim
   * different things: a click may say it switched, while creation must still say the Chat was made
   * when the mounted turn refused to move. `turn_in_flight` is the one refusal that leaves the
   * mount exactly where it was - the recorded selection is durable either way.
   *
   * A committed switch hands the opening the player picked to the shell's own follow-through, which
   * is the only place that holds the successor mount's selection generation (see `createChat`).
   */
  const requestSelection = async (
    handle: string,
    openingTargetIndex?: number,
  ): Promise<"switched" | "in_flight" | "mounted" | "not_landed"> => {
    // The mounted Chat is not a switch: the Host has nothing to switch to and no selection may be
    // admitted. The click is still the player choosing that conversation, so the mount is told to
    // show it - a silent no-op would leave the one gesture the row's title offers unanswered.
    if (handle === currentChatHandle) {
      onMountedChatChosen?.();
      return "mounted";
    }
    const result = await api.selectChat({ apiVersion: 1, selectionGeneration, chatHandle: handle }, csrfToken);
    await reread();
    if (result.status === "turn_in_flight") return "in_flight";
    // The mounted identity itself changed, so the shell must replace its session from the new
    // snapshot and restart its live cursor on the target conversation. Whether it could is the
    // shell's answer, and it is reported: a switch the Host committed and this window did not
    // follow is not a switch (`chatSwitchFailed`).
    const landed = await onChatSwitched?.(openingTargetIndex);
    return landed === false ? "not_landed" : "switched";
  };

  const selectChat = (handle: string): void => {
    if (selectAvailable === false || selecting !== null) return;
    setSelecting(handle);
    void (async () => {
      try {
        const outcome = await requestSelection(handle);
        if (outcome === "in_flight") {
          report({ kind: "success", text: labels.chatSelectTurnNotAbortable });
          return;
        }
        if (outcome === "not_landed") {
          report({ kind: "failure", text: labels.chatSwitchFailed });
          return;
        }
        report({ kind: "success", text: labels.chatSelectSwitchedNotice });
      } catch (error) {
        await reread();
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      } finally {
        setSelecting(null);
      }
    })();
  };

  /**
   * THE REMOVAL SEAM: the one place a Chat removal is applied, and the one place the
   * owner's rule about an emptied active list lives.
   *
   * Today two removals funnel through this function - `archive` and `trash` - and they
   * differ only in the operation it sends. A physical delete, when the product grows one,
   * belongs to this same function: it inherits the rule below by being a removal here,
   * not by adding a second branch beside the archive's.
   *
   * The owner's rule: a removal that leaves the companion with ZERO active Chats creates
   * one, because `chat === null` may never reach the client - with nothing mounted there
   * is no conversation to write to and no surface to stand on. The Chat it creates is the
   * New Chat control's own creation (`createChat`: the same `chat.create` command, the
   * Host's own greeting as the opening) and the switch that lands the player in it is that
   * control's own (`requestSelection` -> `onChatSwitched`), so a removal never gains a
   * second writer and never names an opening itself. A removal that leaves another active
   * Chat is unchanged: the shell moves its selection to a survivor (`onCurrentChatRemoved`).
   *
   * The decision is taken from the active list the Host serves after the removal, never
   * from which operation produced it.
   */
  const applyChatRemoval = (handle: string, operation: "archive" | "trash"): void => {
    const entry = chatListRows(list).find((chat) => chat.handle === handle);
    if (entry === undefined) {
      report({ kind: "failure", text: labels.chatRetentionFailed });
      return;
    }
    void (async () => {
      try {
        // Owner's rule (2026-10-21): the active list never reaches zero. When this removal would
        // empty it, the successor is created and mounted **first** - the store refuses a lifecycle
        // transition on the mounted selection, and a crash between the two steps must not leave a
        // root with no active Chat (which the store then calls corrupt on the next start).
        const emptiesTheList = entry.status === "active" && chatListRows(list).length === 1;
        const successorMounted = emptiesTheList ? await createChat() : false;
        if (emptiesTheList && !successorMounted) {
          // The successor could not be created or mounted, so removing now would empty the list:
          // the removal is refused instead, and the player keeps the Chat they have.
          report({ kind: "failure", text: labels.chatRetentionFailed });
          return;
        }
        await api.transitionChatLifecycle(handle, operation, entry.managementRevision, csrfToken);
        // The transition removed the chat from the active list (metadata-only
        // mutation), so reconcile against the durable list it left behind.
        const remaining = await reread();
        if (entry.status === "active" && remaining !== null && remaining.length === 0) {
          // The successor was created and mounted before this removal, so an empty list here means the
          // read disagrees with what the Host just committed. Creating a second Chat would hide that;
          // the player is told, and the shell's own re-read decides what to show.
          report({ kind: "failure", text: labels.chatRetentionFailed });
          return;
        }
        // When the removed chat WAS the mounted one, the shell's selection no longer
        // names a chat the list holds: the mount owns the selection and the live cursor,
        // so it is told to move to a survivor. An unreadable list is that same report -
        // the shell re-reads the list itself and decides on what it sees. A removal that
        // first created and mounted a successor has already moved the player, so the shell
        // must not be asked to move again.
        if (entry.status === "active" && !successorMounted && handle === currentChatHandle)
          onCurrentChatRemoved?.(handle);
        report({ kind: "success", text: labels.success });
      } catch (error) {
        await reread();
        report({ kind: "failure", text: problemTextWithCode(labels.chatRetentionFailed, error, labels) });
      }
    })();
  };

  const restoreChat = (handle: string, expectedManagementRevision: number): void => {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        await api.transitionChatLifecycle(handle, "restore", expectedManagementRevision, csrfToken);
        await reread(chatFilter);
        report({ kind: "success", text: labels.chatsRestored });
      } catch (error) {
        await reread(chatFilter);
        report({ kind: "failure", text: problemTextWithCode(labels.chatRetentionFailed, error, labels) });
      } finally {
        setBusy(false);
      }
    })();
  };

  /**
   * Saves one Chat's transcript as the SillyTavern chat file the Host's own interchange produced.
   *
   * Export is a read and a download: it names any row by its own handle, never the mounted one, so
   * saving a conversation does not mean switching into it. The file is the Host's own bytes - the
   * browser never re-serializes the transcript - and the Host's dispositions are reported beside it,
   * because the file is a subset (the selected variant of each turn, no durable message ids) and a
   * silent subset reads as a lost conversation. A refusal is a sentence, not a lost click.
   */
  const exportTranscript = (handle: string, name: string): void => {
    if (exporting !== null) return;
    setExporting(handle);
    void (async () => {
      let notice: ManagementSurfaceNotice;
      try {
        const exported = await api.exportChat({ chatHandle: handle });
        const fileName = `${transcriptFileName(name)}.jsonl`;
        const url = URL.createObjectURL(new Blob([exported.jsonl], { type: "application/jsonl" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        notice = { kind: "success", text: labels.chatExportSaved.replace("{{file}}", fileName) };
        const dropped = exportDroppedFacts(exported);
        if (dropped > 0)
          notice = {
            kind: "success",
            text: `${notice.text} ${labels.chatExportDropped.replace("{{count}}", String(dropped))}`,
          };
      } catch (error) {
        notice = { kind: "failure", text: problemTextWithCode(labels.chatExportFailed, error, labels) };
      } finally {
        setExporting(null);
      }
      report(notice);
    })();
  };

  const filterBar = (
    <div className="chats-filter-bar" role="group" aria-label={labels.chatsPanel}>
      <button
        type="button"
        className={`small-button ${chatFilter === "active" ? "primary" : ""}`}
        data-testid="chats-filter-active"
        aria-pressed={chatFilter === "active"}
        onClick={() => setChatFilter("active")}
      >
        {labels.chatsFilterActive}
      </button>
      <button
        type="button"
        className={`small-button ${chatFilter === "archived" ? "primary" : ""}`}
        data-testid="chats-filter-archived"
        aria-pressed={chatFilter === "archived"}
        onClick={() => setChatFilter("archived")}
      >
        {labels.chatsFilterArchived}
      </button>
      <button
        type="button"
        className={`small-button ${chatFilter === "trashed" ? "primary" : ""}`}
        data-testid="chats-filter-trashed"
        aria-pressed={chatFilter === "trashed"}
        onClick={() => setChatFilter("trashed")}
      >
        {labels.chatsFilterTrashed}
      </button>
    </div>
  );

  if (list === "loading" || list === "error") {
    return (
      <>
        <SurfaceNotice notice={inline} />
        <div className="chats-toolbar">{filterBar}</div>
        {list === "error" ? (
          <div data-chat-list-unavailable>
            <p className="empty-subtle">{labels.failure}</p>
            {/* The read is the whole retry: a failed `chat.list` left one sentence and no way back
                but reloading the page, which also discarded the surface's other read. */}
            <button
              type="button"
              className="small-button"
              data-chat-list-retry
              onClick={() => {
                setList("loading");
                void reread(chatFilter);
              }}
            >
              {labels.problemRetryRead}
            </button>
          </div>
        ) : (
          <p className="empty-subtle">{labels.loading}</p>
        )}
      </>
    );
  }

  /**
   * The rows as displayed, each with the name it shows.
   *
   * A Chat the player never renamed has no title of its own to read: its preview
   * is the card's own opening line and its stamp is a calendar day, so two Chats
   * opened the same day rendered as the same row twice. The catalogue's fallback
   * word therefore carries a number - 1-based, in the order this list displays its
   * unnamed rows - which distinguishes them without a wire field, a contract
   * change or a clock: the number is counted here, from the list, and a row that
   * has a title shows its title and is never numbered. Renaming a row, or a
   * removal from the list, renumbers the ones below it, because the number is a
   * reading of the list rather than a fact about the Chat.
   */
  let unnamedRows = 0;
  const rows = chatListRows(list).map((chat) => {
    if (chat.title !== null) return { chat, name: chat.title };
    unnamedRows += 1;
    return { chat, name: labels.untitledChat.replace("{{index}}", String(unnamedRows)) };
  });

  return (
    <>
      <SurfaceNotice notice={inline} />
      <div className="chats-toolbar">
        {filterBar}
        {createAvailable !== false && (
          <div className="button-group">
            {/* One control, two jobs, decided by the catalogue: a companion with openings to choose
                from gets the picker, and one without gets the same immediate New Chat as before. */}
            <button
              ref={newChatRef}
              type="button"
              className="small-button"
              data-testid="new-chat"
              onClick={pressNewChat}
              disabled={creating}
            >
              {labels.newChat}
            </button>
          </div>
        )}
      </div>
      {pickerOpen && openings !== null && (
        <ContextDrawer
          title={labels.openingPickerTitle}
          closeLabel={labels.close}
          onClose={() => setPickerOpen(false)}
          testId="opening-picker"
          icon={Sparkles}
          restoreFocusTo={newChatRef}
        >
          <p className="management-settings-hint">{labels.openingPickerHint}</p>
          <div className="opening-options" role="list" data-testid="opening-picker-list">
            {openings.map((variant, index) => {
              // An opening pins to its position in the set: it has no durable id on this wire, the
              // Host commits it by that very position, and two openings can share a label. The id is
              // minted once, when the set is read (`openingOptions`), so React keys by that identity
              // rather than by a loop index - the same discipline the editor rows follow.
              const preview = openingPreview(variant.text);
              // The option names the opening it commits and nothing more: the position in the set
              // belongs to the strip under the opening bubble, and composing the two here put the
              // index into the name twice (`备用 1 2/3`).
              const name = openingVariantName({ label: variant.label, index, count: openings.length }, labels);
              const expanded = expandedOpening === variant.optionId;
              const revealName = (expanded ? labels.openingCollapseName : labels.openingExpandName).replace(
                "{{name}}",
                name,
              );
              return (
                <div key={variant.optionId} role="listitem">
                  {/* One card per opening, and the card itself is a container rather than a control: it
                      reads, and the two things a player can do with it sit in its own footer row. Clicking
                      the prose used to commit the opening, which meant a reader who only wanted to see the
                      rest of it started a conversation instead - and on a phone, selecting text did the same.
                      The prose is now inert text, and both verbs are buttons. */}
                  <div className="opening-option-card" data-testid="opening-option-card">
                    <div className="opening-option" data-testid="opening-option">
                      <span className="opening-option-name" data-testid="opening-option-name">
                        {name}
                      </span>
                      {/* Her first spoken line, with the beat that precedes it kept as the
                          option's own action line: the two are read in the order the
                          transcript reads them. */}
                      {preview.action !== null && (
                        <MarkdownMessage className="opening-option-action" text={preview.action} />
                      )}
                      <MarkdownMessage
                        className="opening-option-line"
                        testId="opening-option-line"
                        text={preview.spoken}
                      />
                    </div>
                    {/* The card's text is exactly what the choice turns on:
                        one line of beat and two of speech. A real opening runs past that - the
                        companion's own third opening is a paragraph - and a player choosing a
                        scene they will live in should be able to read it first. */}
                    {expanded && (
                      <div
                        className="opening-option-full"
                        id={`${variant.optionId}-full`}
                        data-testid="opening-option-full"
                      >
                        <MarkdownMessage text={variant.text} />
                      </div>
                    )}
                    {/* The reveal names the opening it belongs to: three cards in one drawer mean
                        three controls whose visible word alone cannot say which one they open. */}
                    <div className="opening-option-footer">
                      <button
                        type="button"
                        className="opening-option-commit small-button"
                        data-testid="opening-option-commit"
                        onClick={() => {
                          setPickerOpen(false);
                          void createChat(index);
                        }}
                      >
                        {labels.openingUse}
                      </button>
                      <button
                        type="button"
                        className="opening-option-expand small-button"
                        data-testid="opening-option-expand"
                        aria-expanded={expanded}
                        {...(expanded ? { "aria-controls": `${variant.optionId}-full` } : {})}
                        aria-label={revealName}
                        title={revealName}
                        onClick={() => setExpandedOpening(expanded ? null : variant.optionId)}
                      >
                        {expanded ? labels.openingCollapse : labels.openingExpand}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </ContextDrawer>
      )}
      {created !== null && (
        <div className="chat-item-card">
          <div className="chat-item-title">{labels.newChat}</div>
          {/* The opening is companion prose, so it renders through the same
              sanitised Markdown renderer the transcript uses: a `*beat*` is a
              stage direction here exactly as it is in a bubble, and printing
              the raw string showed the player its asterisks. */}
          <MarkdownMessage className="chat-item-main" text={created.opening} />
        </div>
      )}
      <div className="chat-list" role="list">
        {list.length === 0 ? (
          <p className="empty-subtle">{chatFilter === "active" ? labels.noChats : labels.chatsEmptyFiltered}</p>
        ) : (
          rows.map(({ chat, name }) => {
            const isActiveRow = chat.status === "active";
            const isSelected = isActiveRow && chat.handle === currentChatHandle;
            const isSelecting = isActiveRow && chat.handle === selecting;
            const renameHere = renameAvailable !== false;
            const armedHere = confirmation !== null && confirmation.handle === chat.handle;
            const editingHere = renameHere && renameHandle === chat.handle;
            const rowSelects = isActiveRow && !armedHere && !editingHere && selectAvailable !== false;
            return (
              <div
                key={chat.handle}
                role="listitem"
                data-testid="chat-item"
                data-selected={isSelected ? "true" : "false"}
                data-selectable={rowSelects ? "true" : undefined}
                className={`chat-item-card ${isSelected ? "selected" : ""}`}
              >
                {editingHere ? (
                  <div data-testid="chat-rename" onKeyDown={renameKeyDown} role="group">
                    <input
                      type="text"
                      className="form-input"
                      data-testid="chat-rename-field"
                      aria-label={labels.renameChatTitleField}
                      value={renameTitle.value}
                      onChange={(event) => renameTitle.type(event.target.value)}
                      autoFocus
                    />
                    <div className="button-group">
                      <button
                        type="button"
                        className="small-button primary"
                        onClick={() => {
                          const next = renameTitle.value.trim();
                          if (next.length > 0) rename(chat.handle, next);
                          else closeRename();
                        }}
                      >
                        {labels.save}
                      </button>
                      <button type="button" className="small-button" onClick={closeRename}>
                        {labels.close}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="chat-item-main">
                      {isActiveRow ? (
                        <button
                          type="button"
                          className="chat-item-title chat-select-btn"
                          data-testid="chat-select"
                          aria-current={isSelected ? "true" : undefined}
                          disabled={selectAvailable === false}
                          onClick={() => selectChat(chat.handle)}
                        >
                          {name}
                        </button>
                      ) : (
                        <span className="chat-item-title" data-testid="chat-title-readonly">
                          {name}
                        </span>
                      )}
                      {/* The transient acknowledgement: the switch request is out, so the click is
                          not ignored. Never a refusal - the row stays enabled while a turn runs. */}
                      {isSelecting && (
                        <span className="chat-item-badge" data-testid="chat-select-pending">
                          {labels.chatSelectSwitching}
                        </span>
                      )}
                      {armedHere ? null : (
                        <div className="chat-item-actions">
                          {renameHere && (
                            <button
                              ref={renamePair.triggerRef}
                              type="button"
                              className="icon-button-small"
                              title={labels.renameChat}
                              aria-label={labels.renameChat}
                              data-draft-revealer
                              onClick={(event) => {
                                event.stopPropagation();
                                renameOpen.type(chat.handle);
                              }}
                            >
                              <Pencil size={14} aria-hidden="true" />
                            </button>
                          )}
                          {/* The transcript export is a read of this exact row, so a conversation
                              is saved without switching into it. It is not a destructive action, so
                              it needs no arm/confirm - only its own in-flight mark. */}
                          <button
                            type="button"
                            className="icon-button-small"
                            data-testid="chat-export"
                            title={labels.exportChat}
                            aria-label={labels.exportChat}
                            disabled={exporting !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              exportTranscript(chat.handle, name);
                            }}
                          >
                            <Download size={14} aria-hidden="true" />
                          </button>
                          {!isActiveRow && retentionAvailable !== false && (
                            <button
                              type="button"
                              className="small-button"
                              data-testid="chat-restore"
                              disabled={busy}
                              onClick={(event) => {
                                event.stopPropagation();
                                restoreChat(chat.handle, chat.managementRevision);
                              }}
                            >
                              {labels.chatsRestore}
                            </button>
                          )}
                          {/* Every row carries its own archive/trash arm+confirm, so cleaning up history
                              no longer means switching into each Chat first. */}
                          {retentionAvailable !== false && (
                            <>
                              {chat.status === "active" && (
                                <button
                                  ref={archivePair.triggerRef}
                                  type="button"
                                  className="icon-button-small"
                                  title={labels.chatRetentionArchive}
                                  aria-label={labels.chatRetentionArchive}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setConfirmation({
                                      handle: chat.handle,
                                      operation: "archive",
                                      selectedAtArm: currentChatHandle,
                                    });
                                  }}
                                >
                                  <Archive size={14} aria-hidden="true" />
                                </button>
                              )}
                              {chat.status !== "trashed" && (
                                <button
                                  ref={trashPair.triggerRef}
                                  type="button"
                                  className="icon-button-small"
                                  title={labels.chatRetentionTrash}
                                  aria-label={labels.chatRetentionTrash}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setConfirmation({
                                      handle: chat.handle,
                                      operation: "trash",
                                      selectedAtArm: currentChatHandle,
                                    });
                                  }}
                                >
                                  <Trash2 size={14} aria-hidden="true" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    {/* The row's own last-activity facts, below its title line: the durable time
                        the Host recorded and the plain-text opening of the last message. */}
                    <div className="chat-item-meta" data-testid="chat-item-meta">
                      <span data-testid="chat-item-when">{chatRowStamp(chat.updatedAtMs, labels, Date.now())}</span>
                      {" · "}
                      {chat.preview === null ? null : <span data-testid="chat-item-preview">{chat.preview}</span>}
                    </div>
                    {/* The confirmation is its own row of the card, below the title row: it never
                        shares a line with the title or with the row's controls. */}
                    {armedHere && (
                      <div
                        className="chat-item-confirm"
                        data-testid="chat-retention-confirm"
                        onKeyDown={armedPair.onConfirmKeyDown}
                        role="group"
                      >
                        <p className="chat-item-confirm-prompt" role="status">
                          {confirmation.operation === "archive"
                            ? labels.chatRetentionArchiveConfirm
                            : labels.chatRetentionTrashConfirm}
                        </p>
                        <div className="chat-item-confirm-actions">
                          <button
                            type="button"
                            className="small-button danger"
                            data-testid="chat-retention-confirm-yes"
                            onClick={() => {
                              const { handle, operation } = confirmation;
                              setConfirmation(null);
                              applyChatRemoval(handle, operation);
                            }}
                          >
                            {confirmation.operation === "archive"
                              ? labels.chatRetentionArchiveConfirmYes
                              : labels.chatRetentionTrashConfirmYes}
                          </button>
                          <button
                            ref={armedPair.cancelRef}
                            type="button"
                            className="small-button"
                            data-testid="chat-retention-confirm-no"
                            onClick={armedPair.cancel}
                          >
                            {labels.chatRetentionConfirmNo}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </>
  );
}

/**
 * The Memory panel: the player's authoring surface over `memory.mutate`.
 *
 * Every mutation carries the projection revision of the last validated read as
 * its compare-and-swap, and the validated response IS the durable read-back the
 * panel then shows (create/update/archive), so a rejected mutation can never be
 * shown as saved: a rejection re-reads the authoritative projection first and
 * only then reports the failure.
 *
 * `mutationAvailable` is the snapshot's own `memory.mutationAvailable`, passed in by the mount: the
 * Host answered it from the durable Memory read and the `memory.mutate` route it mounts, so this
 * panel never decides the capability from a route it merely managed to reach.
 */
export function MemorySurfacePanel({
  api,
  csrfToken,
  labels,
  locale,
  conversationTurn,
  mutationAvailable,
  onNotice,
}: Readonly<{
  api: ManagementPipelineApi;
  csrfToken: string;
  labels: Messages;
  /** The player's UI language, which is the language the Memory rows are labelled in. */
  locale: Locale;
  /**
   * The mounted conversation's turn, as this shell has committed it. The notebook's rows are
   * not on the composed root - they come from this panel's own `memory.read` route - so the
   * shell cannot hand the panel the rows themselves. What it can say is when the ground under
   * them moved: a turn settling is the moment the companion writes, and a panel that read only
   * on mount kept showing the pre-turn notebook until the player pressed Refresh.
   *
   * It is the whole of what the panel is told: which turn, and where it is. Any change to that
   * pair is a read, so a settlement (same turn, new state) and a fresh turn both count, and
   * nothing but a read of the route ever produces a row.
   */
  conversationTurn: Readonly<{ handle: string; state: string }> | null;
  /** The snapshot's `memory.mutationAvailable`: whether this Host serves `memory.mutate`. */
  mutationAvailable: boolean;
  onNotice?: (notice: ManagementSurfaceNotice) => void;
}>): ReactElement {
  const [view, setView] = useState<MemoryView>({ kind: "loading" });
  const { inline, report } = useSurfaceNotice(onNotice);
  // The identity of the turn the rows below were read beside. It is a value, not an effect
  // dependency list of its own, so the one effect below stays the single read path: mounting
  // reads, and so does every settlement the shell commits afterwards.
  const turnIdentity = conversationTurn === null ? "" : `${conversationTurn.handle}@${conversationTurn.state}`;

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await api.readMemory();
        if (active) setView(memoryViewOf(result));
      } catch {
        if (active) setView({ kind: "error" });
      }
    })();
    return () => {
      active = false;
    };
  }, [api, turnIdentity]);
  const curate = useMemoryCurate({
    api,
    csrfToken,
    labels,
    onRefreshAfterCurate: async () => setView(memoryViewOf(await api.readMemory())),
    onNotice: report,
    formatError: (error) => problemTextWithCode(labels.failure, error, labels),
  });

  const refresh = (): void => {
    setView((current) => (current.kind === "ready" || current.kind === "empty" ? current : { kind: "loading" }));
    void (async () => {
      try {
        setView(memoryViewOf(await api.readMemory()));
      } catch {
        setView({ kind: "error" });
      }
    })();
  };

  const mutate = (
    input:
      | Readonly<{ operation: "create"; content: string }>
      | Readonly<{ operation: "update"; handle: string; content: string }>
      | Readonly<{ operation: "archive"; handle: string }>
      | Readonly<{ operation: "restore"; handle: string }>
      | Readonly<{ operation: "delete"; handle: string }>
      | Readonly<{ operation: "pin"; handle: string }>
      | Readonly<{ operation: "unpin"; handle: string }>
      | Readonly<{ operation: "dismiss_note"; handle: string }>
      | Readonly<{ operation: "lock_note"; handle: string }>
      | Readonly<{ operation: "unlock_note"; handle: string }>
      | Readonly<{ operation: "update_chapter"; handle: string; content: string }>
      | Readonly<{ operation: "delete_chapter"; handle: string }>
      | Readonly<{ operation: "shared_premises_edit"; saveId: string; content: string }>
      | Readonly<{ operation: "shared_premises_pause"; saveId: string; paused: boolean }>
      | Readonly<{ operation: "shared_premises_lock"; saveId: string; locked: boolean }>,
  ): Promise<MemoryMutationOutcome> => {
    const projectionRevision = view.kind === "ready" || view.kind === "empty" ? view.projectionRevision : null;
    // Nothing to CAS on means the write was never sent: the caller's field must keep the text for
    // the retry that can actually land.
    if (projectionRevision === null) return Promise.resolve({ kind: "refused", text: labels.failure });
    return (async () => {
      try {
        const result = await api.mutateMemory(
          { apiVersion: 1, expectedProjectionRevision: projectionRevision, ...input },
          csrfToken,
        );
        setView(memoryViewOf(result));
        report({ kind: "success", text: labels.success });
        return { kind: "saved" } as const;
      } catch (error) {
        // The rejection may still hide a committed change (a same-cookie stale
        // tab hits the projection conflict), so the authoritative projection is
        // re-read BEFORE the failure is reported: a rejected write never appears
        // as saved. A re-read that itself fails leaves the projection this panel
        // already holds on screen - rendering `error` in its place would unmount the
        // authoring form, and the player's unsent words with it.
        try {
          setView(memoryViewOf(await api.readMemory()));
        } catch {
          // The refusal stands on its own; the rows stay as they were read.
        }
        const text = problemTextWithCode(labels.failure, error, labels);
        report({ kind: "failure", text });
        return { kind: "refused", text } as const;
      }
    })();
  };

  return (
    <>
      <SurfaceNotice notice={inline} />
      <MemoryPanel
        memoryView={view}
        labels={labels}
        locale={locale}
        onRefresh={refresh}
        mutationAvailable={mutationAvailable}
        onMutate={mutate}
        onCurate={curate.handleCurate}
        curating={curate.curating}
        autoCurateEnabled={curate.autoCurateEnabled}
        autoCurateSaving={curate.autoCurateSaving}
        onToggleAutoCurate={curate.handleToggleAutoCurate}
      />
    </>
  );
}

/**
 * The player's own addition to the Game companion's instructions.
 *
 * `record` is what the Host has stored (and its revision is the CAS every write carries);
 * `draft` is what the field currently shows. The two follow different owners: an accepted save
 * adopts the Host's read-back into both, and a refused one adopts only the record, so the next
 * save CASes on the revision the Host holds while the field keeps exactly what the player typed.
 */
type GamePromptAdditionView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; record: TavernGamePromptAdditionV1; pending: boolean }>;

/**
 * The sampler temperature's own four states.
 *
 * `unavailable` is a Host that does not advertise the route: the group then says the read is not served rather than
 * showing a field whose save would always fail.
 */
type SamplerTemperatureView =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "unavailable" }>
  | Readonly<{ kind: "error" }>
  | Readonly<{ kind: "ready"; record: TavernSamplerPreferenceV1; pending: boolean }>;

/**
 * The way back from a settings read that did not answer.
 *
 * A read that failed used to end the group: the connection section and the model editors were not
 * rendered at all, and the two panels that did keep their section answered with one sentence and no
 * control, so the only way to try again was to reload the page - which threw away every other group's
 * read with it. A failed read is a transient fact about one request, not a fact about this build, and
 * the press below is the read taken again (`problemRetryRead`, the same words the Chat's own failed
 * read uses in this file).
 */
function ReadAgain({
  labels,
  marker,
  onRetry,
}: Readonly<{ labels: Messages; marker: string; onRetry: () => void }>): ReactElement {
  return (
    <button type="button" className="small-button" data-settings-read-retry={marker} onClick={onRetry}>
      {labels.problemRetryRead}
    </button>
  );
}

/**
 * The player's own addition to the Game companion's instructions: one field, one bound, and
 * the sentence saying when it lands.
 *
 * That last sentence is not decoration. The runtime composes a game's instructions when the
 * game starts, so a saved addition reaches the NEXT game - unlike the action policy beside the
 * Game surface, which the Mod re-reads on its own tick. A control that saved silently would
 * leave a player watching a running game for a change it cannot make.
 *
 * The counter and the `maxLength` both read `MAX_GAME_PROMPT_ADDITION_CHARS`, and `onChange`
 * clamps to it as well: a paste or a programmatic fill is not stopped by `maxLength` (the
 * browser enforces that attribute on typing only), so the ceiling is applied to the value
 * itself rather than to one way of entering it.
 */
function GamePromptAdditionPanel({
  view,
  draft,
  labels,
  onChange,
  onSave,
  onRetry,
}: Readonly<{
  view: GamePromptAdditionView;
  draft: string;
  labels: Messages;
  onChange: (next: string) => void;
  onSave: () => void;
  /** The read this group's own state came from, taken again. */
  onRetry: () => void;
}>): ReactElement {
  return (
    <details className="management-settings-section" data-game-prompt-addition>
      <summary>
        <ChevronRight className="settings-region-chevron" size={16} aria-hidden="true" />
        <h2>{labels.gamePromptAdditionTitle}</h2>
      </summary>
      <p>{labels.gamePromptAdditionHint}</p>
      {view.kind === "loading" && <p>{labels.loading}</p>}
      {view.kind === "unavailable" && (
        <>
          <p>{labels.gamePromptAdditionUnavailable}</p>
          <ReadAgain labels={labels} marker="game-prompt-addition" onRetry={onRetry} />
        </>
      )}
      {view.kind === "error" && (
        <>
          <p>{labels.failure}</p>
          <ReadAgain labels={labels} marker="game-prompt-addition" onRetry={onRetry} />
        </>
      )}
      {view.kind === "ready" && (
        <>
          <label className="management-settings-label" htmlFor="game-prompt-addition">
            {labels.gamePromptAdditionField}
          </label>
          <textarea
            id="game-prompt-addition"
            className="form-textarea"
            rows={6}
            maxLength={MAX_GAME_PROMPT_ADDITION_CHARS}
            disabled={view.pending}
            value={draft}
            onChange={(event) => onChange(event.target.value.slice(0, MAX_GAME_PROMPT_ADDITION_CHARS))}
          />
          <p className="management-settings-hint" data-game-prompt-addition-count>
            {labels.gamePromptAdditionCount
              .replace("{{count}}", String(draft.length))
              .replace("{{max}}", String(MAX_GAME_PROMPT_ADDITION_CHARS))}
          </p>
          {/* WHEN it takes effect, always rendered beside the field: this is the one fact a
              save here cannot demonstrate for itself. */}
          <p className="management-settings-hint" data-game-prompt-addition-effective>
            {labels.gamePromptAdditionEffective}
          </p>
          <div className="composer-actions">
            <button type="button" className="small-button" disabled={view.pending} onClick={onSave}>
              {labels.gamePromptAdditionSave}
            </button>
          </div>
        </>
      )}
    </details>
  );
}

/**
 * The one sampler value a player owns rather than a preset: the temperature every request is sent at.
 *
 * The field is a TEXT field saying `""` means "follow the preset", because that is a real third state and a
 * number input can only hold two. An out-of-range value is refused here, by the same rule the Host applies, rather
 * than clamped: a clamp would save a number the player never typed and then show it back to her as though she had.
 *
 * The sentence about WHEN it lands is not decoration: the value is spliced into `models.json` when a runtime is
 * constructed (design tavern-preset-compatibility §5), so a running Chat or Game keeps the temperature it started
 * with. A control that saved silently would leave a player watching a looping reply for a change it cannot make.
 */
function SamplerTemperaturePanel({
  view,
  draft,
  labels,
  onChange,
  onSave,
  onRetry,
}: Readonly<{
  view: SamplerTemperatureView;
  draft: string;
  labels: Messages;
  onChange: (next: string) => void;
  onSave: () => void;
  /** The read this group's own state came from, taken again. */
  onRetry: () => void;
}>): ReactElement {
  const parsed = parseSamplingTemperature(draft);
  return (
    <details className="management-settings-section" data-sampler-temperature>
      <summary>
        <ChevronRight className="settings-region-chevron" size={16} aria-hidden="true" />
        <h2>{labels.samplingTemperatureTitle}</h2>
      </summary>
      <p>{labels.samplingTemperatureHint}</p>
      {view.kind === "loading" && <p>{labels.loading}</p>}
      {view.kind === "unavailable" && (
        <>
          <p>{labels.samplingTemperatureUnavailable}</p>
          <ReadAgain labels={labels} marker="sampler-temperature" onRetry={onRetry} />
        </>
      )}
      {view.kind === "error" && (
        <>
          <p>{labels.failure}</p>
          <ReadAgain labels={labels} marker="sampler-temperature" onRetry={onRetry} />
        </>
      )}
      {view.kind === "ready" && (
        <>
          <label className="management-settings-label" htmlFor="sampler-temperature">
            {labels.samplingTemperatureField}
          </label>
          <input
            id="sampler-temperature"
            className="form-input"
            inputMode="decimal"
            placeholder={labels.samplingTemperatureFromPreset}
            disabled={view.pending}
            value={draft}
            onChange={(event) => onChange(event.target.value)}
          />
          <p className="management-settings-hint" data-sampler-temperature-range>
            {labels.samplingTemperatureRange
              .replace("{{min}}", String(SAMPLING_TEMPERATURE_MIN))
              .replace("{{max}}", String(SAMPLING_TEMPERATURE_MAX))}
          </p>
          {!parsed.ok && (
            <p className="warning-banner" data-sampler-temperature-invalid>
              {labels.samplingTemperatureOutOfRange
                .replace("{{min}}", String(SAMPLING_TEMPERATURE_MIN))
                .replace("{{max}}", String(SAMPLING_TEMPERATURE_MAX))}
            </p>
          )}
          {/* WHEN it takes effect, always rendered beside the field: this is the one fact a save here
              cannot demonstrate for itself. */}
          <p className="management-settings-hint" data-sampler-temperature-effective>
            {labels.samplingTemperatureEffective}
          </p>
          <div className="composer-actions">
            <button type="button" className="small-button" disabled={view.pending || !parsed.ok} onClick={onSave}>
              {labels.samplingTemperatureSave}
            </button>
          </div>
        </>
      )}
    </details>
  );
}

/**
 * The temperature field's text as the value a save would send.
 *
 * `""` is `null` - follow the preset - and everything else must be a finite number inside the stated range. A
 * refusal carries no message of its own: the panel already names the range beside the field, and the Host refuses the
 * same input with `sampling_temperature_out_of_range`.
 */
function parseSamplingTemperature(
  text: string,
): Readonly<{ ok: true; temperature: number | null }> | Readonly<{ ok: false }> {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, temperature: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < SAMPLING_TEMPERATURE_MIN || value > SAMPLING_TEMPERATURE_MAX)
    return { ok: false };
  return { ok: true, temperature: value };
}

/**
 * The whole-profile backup: one button that saves every durable authority the Host declares.
 *
 * The file is the Host's own archive - the browser never re-serialises it - and the notice names
 * the file it saved. A refusal names the authority the Host could not read, because "the backup
 * failed" leaves a player with a button that does not work and no way to tell whether their chats,
 * their companions or their Memory is the unreadable one. The id is the Host's own declaration
 * (`PROFILE_BACKUP_AUTHORITIES`); a translated table here would be a second list that omits the
 * next authority the Host adds.
 */
function profileBackupRestoreReasonText(labels: Messages, reason: string): string {
  switch (reason) {
    case "document_unreadable":
      return labels.profileBackupImportReasonDocumentUnreadable;
    case "format_unrecognized":
      return labels.profileBackupImportReasonFormatUnrecognized;
    case "manifest_invalid":
      return labels.profileBackupImportReasonManifestInvalid;
    case "deployment_mismatch":
      return labels.profileBackupImportReasonDeploymentMismatch;
    case "authority_set_mismatch":
      return labels.profileBackupImportReasonAuthoritySetMismatch;
    case "entry_invalid":
      return labels.profileBackupImportReasonEntryInvalid;
    case "entry_digest_mismatch":
      return labels.profileBackupImportReasonEntryDigestMismatch;
    case "entry_size_mismatch":
      return labels.profileBackupImportReasonEntrySizeMismatch;
    case "restore_unwritable":
      return labels.profileBackupImportReasonRestoreUnwritable;
    case "apply_failed":
      return labels.profileBackupImportReasonApplyFailed;
    default:
      return labels.profileBackupImportReasonUnknown;
  }
}

function ProfileBackupPanel({
  api,
  labels,
  csrfToken,
}: Readonly<{ api: ManagementPipelineApi; labels: Messages; csrfToken: string }>): ReactElement {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Readonly<{ ok: boolean; text: string }> | null>(null);
  const importInput = useRef<HTMLInputElement | null>(null);
  const importBackup = (file: File | undefined): void => {
    if (busy || file === undefined) return;
    setBusy(true);
    setNotice(null);
    void (async () => {
      try {
        const documentText = await file.text();
        const result = await api.importProfileBackup({ apiVersion: 1, document: documentText }, csrfToken);
        if (result.status === "staged") {
          setNotice({
            ok: true,
            text: labels.profileBackupImportStaged
              .replace("{{authorities}}", String(result.authorities))
              .replace("{{entries}}", String(result.entries)),
          });
          return;
        }
        let text = labels.profileBackupImportRefused.replace(
          "{{reason}}",
          profileBackupRestoreReasonText(labels, result.reason),
        );
        if (result.authority !== null)
          text += labels.profileBackupImportRefusedAuthority.replace("{{authority}}", result.authority);
        setNotice({ ok: false, text });
      } catch {
        setNotice({ ok: false, text: labels.profileBackupImportFailed });
      } finally {
        setBusy(false);
        if (importInput.current !== null) importInput.current.value = "";
      }
    })();
  };
  const exportBackup = (): void => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    void (async () => {
      try {
        const exported = await api.exportProfileBackup();
        if (exported.status === "refused") {
          setNotice({
            ok: false,
            text: labels.profileBackupUnreadable.replace("{{authority}}", exported.unreadable.join(", ")),
          });
          return;
        }
        // The Host's own bytes, exactly as the card and transcript exports save them: one object
        // URL, one click on an anchor carrying the Host's filename.
        const url = URL.createObjectURL(new Blob([exported.document], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = exported.fileName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        setNotice({ ok: true, text: labels.profileBackupSaved.replace("{{file}}", exported.fileName) });
      } catch {
        // A transport failure, or a body this build does not recognise: either way no file was
        // saved, and the player is told that rather than left with a silent button.
        setNotice({ ok: false, text: labels.profileBackupFailed });
      } finally {
        setBusy(false);
      }
    })();
  };
  return (
    <details className="management-settings-section" data-profile-backup-section>
      <summary>
        <ChevronRight className="settings-region-chevron" size={16} aria-hidden="true" />
        <h3>{labels.profileBackupTitle}</h3>
      </summary>
      <p className="management-settings-hint">{labels.profileBackupHint}</p>
      <div className="composer-actions">
        <button
          type="button"
          className="small-button"
          data-profile-backup-export
          disabled={busy}
          onClick={exportBackup}
        >
          {busy ? labels.profileBackupBusy : labels.profileBackupExport}
        </button>
        <input
          ref={importInput}
          type="file"
          accept=".json,application/json"
          className="card-import-file-input"
          aria-label={labels.profileBackupImport}
          tabIndex={-1}
          disabled={busy}
          data-profile-backup-import-input
          onChange={(event) => importBackup(event.currentTarget.files?.[0])}
        />
        <button
          type="button"
          className="small-button"
          data-profile-backup-import
          disabled={busy}
          onClick={() => importInput.current?.click()}
        >
          {busy ? labels.profileBackupImportBusy : labels.profileBackupImport}
        </button>
      </div>
      {notice !== null && (
        <p role="status" data-profile-backup-notice className={notice.ok ? "success-banner" : "error-banner"}>
          {notice.text}
        </p>
      )}
    </details>
  );
}

/** The three tabs the Settings surface is split into. */
type SettingsTab = "connection" | "preferences" | "advanced";

const tabId = (tab: SettingsTab): string => `settings-tab-${tab}`;
const panelId = (tab: SettingsTab): string => `settings-panel-${tab}`;

/**
 * One tab's panel: mounted from the first frame, hidden while another tab holds the region.
 *
 * `hidden` and not a conditional render, because a tab is a VIEW of the surface and not a mount of it. A
 * player who types half a key into the connection field and looks at their language preference has to
 * come back to the key they typed; unmounting the other two panels on every switch would empty every
 * `useState` inside them, which is the draft defect this product has fixed one field at a time before.
 */
function SettingsTabPanel({
  id,
  selected,
  children,
}: Readonly<{ id: SettingsTab; selected: boolean; children: ReactNode }>): ReactElement {
  return (
    <div className="settings-tabpanel" role="tabpanel" id={panelId(id)} aria-labelledby={tabId(id)} hidden={!selected}>
      {children}
    </div>
  );
}

/**
 * The Settings panel: the blocks the settings surface is made of, in THREE TABS of two tracks each.
 *
 * THE TABS are the surface's information architecture: the surface held every block a player can change
 * on one 3122 px page at 400x800, and the last of them sat 2306 px below the fold. The split follows the
 * blocks rather than dividing them: `[\u8fde\u63a5\u4e0e\u6a21\u578b]` is the channel and the profiles it runs,
 * `[\u5e38\u89c4\u504f\u597d]` is how the companion reads to this player, and `[\u9ad8\u7ea7\u4e0e\u8c03\u4f18]` is everything tuned
 * around that. No block was left without a tab, and none was forced into one it does not belong to.
 *
 * THE TRACKS are why this panel still owns each tab's arrangement rather than only rendering its blocks: a
 * wide window is spent on height here, not on canvas. Which block sits in which column is a decision of this
 * file's, so it is written here beside the blocks; the width at which one column becomes two is not
 * (`style.css`, `[data-settings-tracks]`: the tracks repeat the form measure as often as the region holds it,
 * with no breakpoint).
 *
 * The connection group is first because it is the one fact that decides whether a reply can happen at all:
 * without it every other setting describes a product that cannot answer. A player who arrived here from the
 * conversation's own "no model connection" sentence lands on the controls that fix it, and the strip opens
 * on that tab for the same reason - a tab that moved the surface's primary action behind a click would say
 * the opposite of what this surface is for. The language and appearance preferences beside it only shape a
 * conversation once one exists, which is why they are a tab a player goes to rather than the one they land on.
 *
 * Voice is the last region of the last tab, which is where it was before the tabs existed: the cloud-TTS
 * consent is a disclosure the player reads once, when they reach for voice, and it is not the third thing a
 * player reads on a screen about models. Its controls stay exactly where they were, with the disclosure
 * sentence they consent to and the device and persona selections they apply to; nothing was deleted and no
 * rule changed, so voice is gated by the same durable consent the moment it is used. It is closed until it is
 * asked for, like the backup and the preset readout beside it: those three are the tab's low-frequency half.
 *
 * The companion language and the voice preference live in ONE Host-owned record,
 * so they share one revision here (`settingsRevisionRef`): a panel-local counter
 * would let one group's write silently discard the other's. Every mutation is
 * admitted one at a time, shows only the validated read-back, and re-reads the
 * authority on rejection before the failure is reported.
 *
 * The interface's own language is the mount's, not this panel's: the mount owns
 * `uiLocale` and persists it, because that is the shell's display language
 * rather than a Host setting (see `onSelectUiLocale`).
 *
 * The preset assembly readout is not a peer surface's entry in the bar: it is the disclosure at the end of
 * the last tab's machine column, and `presets.open` is the control that opens the read-only page. A player
 * who wants to know how a preset assembles a request comes through Settings, which is where the product's
 * other read-only inspection surfaces are reached from, and the bar keeps one control per place a player goes
 * on purpose.
 */
export function SettingsSurfacePanel({
  api,
  csrfToken,
  connectionAvailable,
  labels,
  uiLocale,
  onSelectUiLocale,
  onSelectAppearance,
  presets,
  onNotice,
}: Readonly<{
  api: ManagementPipelineApi;
  csrfToken: string;
  /** Whether this Host composed a connection/model directory at all: `false` means the route was never mounted. */
  connectionAvailable?: boolean;
  labels: Messages;
  uiLocale: Locale;
  onSelectUiLocale: (locale: Locale) => void;
  onSelectAppearance: (appearance: AppearanceChoice) => void;
  /** Opens the preset readout, and the button focus returns to when it is left. */
  presets: Readonly<{ open: () => void; ref: RefObject<HTMLButtonElement | null> }>;
  onNotice?: (notice: ManagementSurfaceNotice) => void;
}>): ReactElement {
  const [languageView, setLanguageView] = useState<LanguageView>({ kind: "loading" });
  const [uiLanguageView, setUiLanguageView] = useState<UiLanguageView>({ kind: "loading" });
  const [appearanceView, setAppearanceView] = useState<AppearanceView>({ kind: "loading" });
  const [embeddingView, setEmbeddingView] = useState<EmbeddingView>({ kind: "loading" });
  const [embeddingSaving, setEmbeddingSaving] = useState(false);
  const [embeddingNotice, setEmbeddingNotice] = useState<string | null>(null);
  const [memoryCollectionView, setMemoryCollectionView] = useState<MemoryCollectionView>({ kind: "loading" });
  const [memoryCollectionSaving, setMemoryCollectionSaving] = useState(false);
  const [memoryCollectionNotice, setMemoryCollectionNotice] = useState<string | null>(null);
  const [voiceView, setVoiceView] = useState<VoiceView>({ kind: "loading" });
  const [connectionView, setConnectionView] = useState<ConnectionView>({ kind: "loading" });
  /**
   * The send path's own answer, read here from the two projections this surface already loads so
   * the connection section can word itself from it (see `ConnectionSettingsPanel.modelRoute`).
   * `unknown` until the read lands, and `unknown` is the honest first value: a sentence derived
   * before there is an answer would be a guess.
   */
  const [modelRoute, setModelRoute] = useState<ChatModelRoute>({ kind: "unknown" });
  const [modelProfilesView, setModelProfilesView] = useState<ModelProfilesView>({ kind: "loading" });
  const [promptAdditionView, setPromptAdditionView] = useState<GamePromptAdditionView>({ kind: "loading" });
  const [samplerView, setSamplerView] = useState<SamplerTemperatureView>({ kind: "loading" });
  /**
   * How many times the player has asked the four settings reads to be taken again.
   *
   * The reads live in one effect (`[api, csrfToken]`), and a failure used to have no way back: the
   * connection section and the model editors were simply not rendered, so a transient failure read as
   * "this build does not offer it" and the only escape was reloading the page. This is that way back -
   * one counter for the four groups, because they are one surface's reads and one press re-takes all of
   * them.
   */
  const [settingsReads, setSettingsReads] = useState(0);
  /**
   * The temperature field's own text, with `""` standing for "follow the preset".
   *
   * A string and not a number: the player types through states no number can hold (`""`, `"0."`), and a
   * field that parsed on every keystroke would fight her for the decimal point. It is parsed exactly once, on
   * save.
   */
  const [samplerDraft, setSamplerDraft] = useState("");
  /**
   * Which tab holds the region, and the strip's own buttons for the keyboard path.
   *
   * The connection tab is the one a fresh open lands on, for the reason the surface's header states: the
   * channel is the one fact that decides whether a reply can happen, so the control that fixes a missing
   * one is on the screen the player arrives at rather than one press away.
   */
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("connection");
  const tabButtons = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  /*
   * The two fields the player types into, held by the shell rather than by this panel.
   *
   * Both were `useState` here, and this surface unmounts whenever the player looks at another one,
   * so a trip to the conversation emptied them: the prompt addition lost its text and the two
   * thinking levels fell back to the stored value. The store answers with the player's text
   * whenever there is any, so a read-back still seeds a field they have not touched.
   */
  const chatThinkingLevel = useDraftOverAuthority(
    "settings.model-profile-chat",
    modelProfilesView.kind === "ready" ? modelProfilesView.profiles.chat.thinkingLevel : "",
  );
  const gameThinkingLevel = useDraftOverAuthority(
    "settings.model-profile-game",
    modelProfilesView.kind === "ready" ? modelProfilesView.profiles.game.thinkingLevel : "",
  );
  const promptAddition = useDraft(
    "settings.game-prompt-addition",
    promptAdditionView.kind === "ready" ? promptAdditionView.record.addition : "",
  );
  // The one Host-owned preference record's revision, shared by every settings
  // field group (see the header).
  const settingsRevisionRef = useRef(0);
  /**
   * Adopts the shared record's revision from a read or a write of it.
   *
   * Every group answers the same revision, and this panel issues its reads one after another while
   * the player can already use the groups that have answered - so a read that was computed BEFORE a
   * write this panel has already committed can land after it. Assigning that answer would move the
   * panel's copy backwards and CAS the next write on a revision the record has passed. The revision
   * only ever advances, so the newest value this panel has seen is the largest one.
   */
  const adoptRevision = (revision: number): void => {
    settingsRevisionRef.current = Math.max(settingsRevisionRef.current, revision);
  };
  // The display language the surface was mounted with, used once to seed a
  // never-configured companion language. Later display-language changes are the
  // mount's own concern and never re-run this load.
  const mountUiLocaleRef = useRef(uiLocale);
  const { inline, report } = useSurfaceNotice(onNotice);

  /**
   * Takes the four settings reads again, in place.
   *
   * The groups go back to their reading state rather than to nothing, so each region stays where it is
   * and says it is reading again instead of vanishing while the read runs - the shape every other
   * settings group already has (`languageView`, `appearanceView` and `voiceView` each render their own
   * loading line inside a section that is always there).
   */
  const retrySettingsReads = (): void => {
    setConnectionView({ kind: "loading" });
    setModelProfilesView({ kind: "loading" });
    setPromptAdditionView({ kind: "loading" });
    setSamplerView({ kind: "loading" });
    setSettingsReads((reads) => reads + 1);
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const preference = await api.readVoicePreference();
        // Device enumeration is an optional additive read: when the gateway is
        // absent or has no Windows endpoints the panel still offers the Windows
        // default selection through the preference alone.
        let devices: TavernVoiceDevicesV1 | null = null;
        try {
          devices = await api.readVoiceDevices();
        } catch {
          devices = null;
        }
        if (!active) return;
        adoptRevision(preference.revision);
        setVoiceView({ kind: "ready", preference, devices, pending: false });
      } catch {
        // A mounted profile without the voice extension group does not publish
        // these routes at all.
        if (active) setVoiceView({ kind: "unavailable" });
      }
      try {
        const preference = await api.readLanguagePreference();
        if (!active) return;
        // The durable preference is the authority for what the companion speaks.
        // When the player has never chosen, the panel records the language it is
        // already showing, so the companion speaks what the player sees from the
        // first reply on. Once a choice exists it is taken as-is: the companion
        // language and the UI's own language are separate choices, so reading one
        // never rewrites the other.
        if (preference.locale === null) {
          adoptRevision(preference.revision);
          try {
            const written = await api.updateLanguagePreference(
              {
                expectedRevision: settingsRevisionRef.current,
                locale: companionLocaleForUiLocale(mountUiLocaleRef.current),
              },
              csrfToken,
            );
            if (!active) return;
            adoptRevision(written.revision);
            setLanguageView({ kind: "ready", locale: written.locale, pending: false });
          } catch {
            // A lost race (another tab chose first) is not a panel failure: the
            // read-back on the next load carries the winner.
            if (active) setLanguageView({ kind: "ready", locale: preference.locale, pending: false });
          }
        } else {
          adoptRevision(preference.revision);
          setLanguageView({ kind: "ready", locale: preference.locale, pending: false });
        }
      } catch {
        // A mounted profile without the language extension group does not
        // publish these routes at all.
        if (active) setLanguageView({ kind: "unavailable" });
      }
      // Both settings projections, read ONCE each. They are the panel's own reads (the connection
      // section and the model editors need them), and they are also the two inputs `readChatModelRoute`
      // turns into "would a send reach a model". Reading them through that function instead of re-reading
      // them here is what keeps one authority: the same call the Chat makes, over the same values this
      // panel already holds.
      let connectionRead: Readonly<{ ok: true; state: TavernConnectionStateV1 }> | Readonly<{ ok: false }> = {
        ok: false,
      };
      let profilesRead:
        | Readonly<{ ok: true; profiles: TavernModelProfilesV1 }>
        | Readonly<{ ok: false; error: unknown }> = { ok: false, error: undefined };
      if (connectionAvailable === false) {
        // The mount's platform member said this Host composed no connection directory at all, so the group says
        // that rather than asking a route that was never mounted - and rather than reading as a failed read.
        if (active) setConnectionView({ kind: "unavailable" });
      } else {
        try {
          const state = await api.readConnection();
          connectionRead = { ok: true, state };
          // The projected readiness IS the durable record's readiness; the panel
          // never derives a ready state from local intent.
          if (active) setConnectionView({ kind: "ready", state, pending: false, notice: null });
        } catch {
          if (active) setConnectionView({ kind: "unavailable" });
        }
      }
      try {
        // The read-probe is how the panel learns whether the mounted profile
        // published the model-profile routes: an absent route must not render an
        // editor the Host cannot serve.
        const profiles = await api.readModelProfiles();
        profilesRead = { ok: true, profiles };
        if (active) setModelProfilesView({ kind: "ready", profiles, pending: null, notice: null });
      } catch (error) {
        profilesRead = { ok: false, error };
        if (active) setModelProfilesView({ kind: "unavailable" });
      }
      // The route, from the two reads above and no others: replaying their outcomes is what lets the
      // one authority classify them (including the profile-store refusals that mean "no model").
      const route = await readChatModelRoute({
        readConnection: async () => {
          if (!connectionRead.ok) throw new TavernProtocolError();
          return connectionRead.state;
        },
        readModelProfiles: async () => {
          if (!profilesRead.ok) throw profilesRead.error;
          return profilesRead.profiles;
        },
      });
      if (active) setModelRoute(route);
      // The player's prompt addition, read once. A route this build's Host does not serve leaves
      // the group saying so rather than showing a field whose save would always fail.
      try {
        const record = await api.readGamePromptAddition();
        if (active) setPromptAdditionView({ kind: "ready", record, pending: false });
      } catch {
        if (active) setPromptAdditionView({ kind: "unavailable" });
      }
      // The appearance's own read: the shell already applied it at mount, and this read is what the
      // select shows and what its write CASes on.
      try {
        const record: TavernAppearancePreferenceV1 = await api.readAppearancePreference();
        if (!active) return;
        adoptRevision(record.revision);
        setAppearanceView({ kind: "ready", appearance: record.appearance, pending: false });
      } catch {
        if (active) setAppearanceView({ kind: "unavailable" });
      }
      // Local Chinese semantic memory search, from the same settings record. A Host that does not
      // advertise the route leaves the group saying so rather than showing a switch that cannot save.
      try {
        const record: TavernEmbeddingPreferenceV1 = await api.readEmbeddingPreference();
        if (!active) return;
        adoptRevision(record.revision);
        setEmbeddingView({ kind: "ready", revision: record.revision, enabled: record.enabled });
      } catch {
        if (active) setEmbeddingView({ kind: "unavailable" });
      }
      try {
        const record: TavernMemoryCollectionPreferenceV1 = await api.readMemoryCollectionPreference();
        if (!active) return;
        adoptRevision(record.revision);
        setMemoryCollectionView({
          kind: "ready",
          revision: record.revision,
          consent: record.consent,
          decidedAtMs: record.decidedAtMs,
        });
      } catch {
        if (active) setMemoryCollectionView({ kind: "unavailable" });
      }
      // The interface language's read, beside it and from the same record: the shell applied whatever
      // this holds at mount (so the page is already in that language), and this read is what the select
      // shows and the revision its write CASes on.
      try {
        const record: TavernUiLanguagePreferenceV1 = await api.readUiLanguagePreference();
        if (!active) return;
        adoptRevision(record.revision);
        setUiLanguageView({ kind: "ready", locale: record.locale, pending: false });
      } catch {
        if (active) setUiLanguageView({ kind: "unavailable" });
      }
      // The sampler temperature, from the same record as everything above. A route this Host does not
      // serve leaves the group saying so rather than showing a field whose save would always fail.
      try {
        const record: TavernSamplerPreferenceV1 = await api.readSamplerPreference();
        if (!active) return;
        setSamplerView({ kind: "ready", record, pending: false });
        setSamplerDraft(record.temperature === null ? "" : String(record.temperature));
      } catch {
        if (active) setSamplerView({ kind: "unavailable" });
      }
    })();
    return () => {
      active = false;
    };
  }, [api, csrfToken, connectionAvailable, settingsReads]);

  /**
   * Writes the companion language. It is the player's own BCP-47 tag, so nothing
   * here maps it onto the UI's language: the panel shows the tag, confirms it
   * against the durable record, and the UI keeps whatever display language the
   * player chose.
   */
  const mutateCompanionLanguage = (tag: string): void => {
    if (languageView.kind !== "ready" || languageView.pending) return;
    setLanguageView({ ...languageView, pending: true });
    void (async () => {
      try {
        // The validated response IS the durable read-back, so the control always
        // shows what the store holds.
        const written = await api.updateLanguagePreference(
          { expectedRevision: settingsRevisionRef.current, locale: tag },
          csrfToken,
        );
        adoptRevision(written.revision);
        setLanguageView({ kind: "ready", locale: written.locale, pending: false });
        report({ kind: "success", text: labels.success });
      } catch (error) {
        // A rejection can still hide a committed change (a same-cookie stale tab
        // hits the revision conflict), so re-read the authority before reverting.
        try {
          const preference = await api.readLanguagePreference();
          adoptRevision(preference.revision);
          setLanguageView({ kind: "ready", locale: preference.locale, pending: false });
        } catch {
          setLanguageView({ kind: "error" });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Writes the interface language to the one Host record, then hands the confirmed value to the shell.
   *
   * The order is the appearance's for the same reason: the page repaints in the language the store
   * ANSWERED with, never in the one the select just showed, so a refused or lost write leaves the
   * interface in the language the Host still holds. The first-paint cache in the shell is rewritten
   * from that same confirmed value.
   */
  const mutateUiLocale = (locale: Locale): void => {
    if (uiLanguageView.kind !== "ready" || uiLanguageView.pending) return;
    if (locale === uiLanguageView.locale) return;
    setUiLanguageView({ ...uiLanguageView, pending: true });
    void (async () => {
      try {
        const written = await api.updateUiLanguagePreference(
          { expectedRevision: settingsRevisionRef.current, locale },
          csrfToken,
        );
        adoptRevision(written.revision);
        setUiLanguageView({ kind: "ready", locale: written.locale, pending: false });
        onSelectUiLocale(written.locale ?? locale);
        // The companion language is a separate choice and is never rewritten by this one; the seed
        // below only covers a companion language nobody has chosen yet, as the local-only path did.
        if (languageView.kind === "ready" && languageView.locale === null) {
          mutateCompanionLanguage(companionLocaleForUiLocale(written.locale ?? locale));
        }
        report({ kind: "success", text: labels.success });
      } catch (error) {
        // A rejection can still hide a committed change, so re-read the authority before reporting.
        try {
          const record = await api.readUiLanguagePreference();
          adoptRevision(record.revision);
          setUiLanguageView({ kind: "ready", locale: record.locale, pending: false });
        } catch {
          setUiLanguageView({ kind: "error" });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Writes the appearance. The validated reply is the Host's read-back, and the shell paints what it
   * came back with: the page never adopts a choice the durable record did not accept.
   */
  const mutateAppearance = (appearance: AppearanceChoice): void => {
    if (appearanceView.kind !== "ready" || appearanceView.pending) return;
    if (appearance === appearanceView.appearance) return;
    setAppearanceView({ ...appearanceView, pending: true });
    void (async () => {
      try {
        const written = await api.updateAppearancePreference(
          { expectedRevision: settingsRevisionRef.current, appearance },
          csrfToken,
        );
        adoptRevision(written.revision);
        setAppearanceView({ kind: "ready", appearance: written.appearance, pending: false });
        onSelectAppearance(written.appearance);
      } catch (error) {
        // A rejection can still hide a committed change, so re-read the authority before reporting.
        try {
          const record = await api.readAppearancePreference();
          adoptRevision(record.revision);
          setAppearanceView({ kind: "ready", appearance: record.appearance, pending: false });
          onSelectAppearance(record.appearance);
        } catch {
          setAppearanceView({ kind: "error" });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Writes the local semantic-search preference. The validated reply is the Host's read-back; a
   * refusal re-reads the authority when it can, and never discards the switch's last confirmed state
   * when even that read fails. The error stays visible beside the switch.
   */
  const mutateEmbedding = (enabled: boolean): void => {
    if (embeddingView.kind !== "ready" || embeddingSaving) return;
    if (enabled === embeddingView.enabled) return;
    const previous = embeddingView;
    setEmbeddingSaving(true);
    setEmbeddingNotice(null);
    void (async () => {
      try {
        const written = await api.updateEmbeddingPreference(
          { expectedRevision: settingsRevisionRef.current, enabled },
          csrfToken,
        );
        adoptRevision(written.revision);
        setEmbeddingView({ kind: "ready", revision: written.revision, enabled: written.enabled });
        setEmbeddingSaving(false);
      } catch (error) {
        // A rejection can still hide a committed change, so re-read the authority without losing
        // the state the switch already showed if that read cannot answer either.
        try {
          const record = await api.readEmbeddingPreference();
          adoptRevision(record.revision);
          setEmbeddingView({ kind: "ready", revision: record.revision, enabled: record.enabled });
        } catch {
          setEmbeddingView(previous);
        }
        setEmbeddingSaving(false);
        const text = problemTextWithCode(labels.failure, error, labels);
        setEmbeddingNotice(text);
        report({ kind: "failure", text });
      }
    })();
  };

  const mutateMemoryCollection = (consent: TavernMemoryCollectionConsentV1): void => {
    if (memoryCollectionView.kind !== "ready" || memoryCollectionSaving) return;
    if (consent === memoryCollectionView.consent) return;
    const previous = memoryCollectionView;
    setMemoryCollectionSaving(true);
    setMemoryCollectionNotice(null);
    void (async () => {
      try {
        const written = await api.updateMemoryCollectionPreference(
          { expectedRevision: settingsRevisionRef.current, consent },
          csrfToken,
        );
        adoptRevision(written.revision);
        setMemoryCollectionView({
          kind: "ready",
          revision: written.revision,
          consent: written.consent,
          decidedAtMs: written.decidedAtMs,
        });
        setMemoryCollectionSaving(false);
      } catch (error) {
        try {
          const record = await api.readMemoryCollectionPreference();
          adoptRevision(record.revision);
          setMemoryCollectionView({
            kind: "ready",
            revision: record.revision,
            consent: record.consent,
            decidedAtMs: record.decidedAtMs,
          });
        } catch {
          setMemoryCollectionView(previous);
        }
        setMemoryCollectionSaving(false);
        const text = problemTextWithCode(labels.failure, error, labels);
        setMemoryCollectionNotice(text);
        report({ kind: "failure", text });
      }
    })();
  };

  const mutateVoice = (
    action: "accept" | "revoke" | "setOutputDevice" | "setPersona",
    value: string | null = null,
  ): void => {
    if (voiceView.kind !== "ready" || voiceView.pending) return;
    const voice = voiceView;
    // The record's one revision, shared with the language group: a stale value
    // here is a real conflict, never a second counter that lets this write
    // silently discard the other group's.
    const expectedRevision = settingsRevisionRef.current;
    const command =
      action === "accept"
        ? { action, expectedRevision, disclosureVersion: "mimo-cloud-tts-v1" as const }
        : action === "setOutputDevice"
          ? { action, expectedRevision, outputDevice: value }
          : action === "setPersona"
            ? { action, expectedRevision, persona: value }
            : { action, expectedRevision };
    // One in-flight mutation at a time: a second identical action would reuse the
    // same expectedRevision and turn an ordinary double click into a durable
    // revision conflict.
    setVoiceView({ ...voice, pending: true });
    void (async () => {
      try {
        // The validated mutation response IS the durable read-back (the store
        // re-reads the written file and compares it before projecting), so the
        // selector always shows the persisted selection, never the local choice.
        const preference = await api.updateVoicePreference(command, csrfToken);
        adoptRevision(preference.revision);
        setVoiceView({ kind: "ready", preference, devices: voice.devices, pending: false });
        report({ kind: "success", text: labels.success });
      } catch (error) {
        // A rejection can still hide a committed change (e.g. a same-cookie stale
        // tab hitting settings_revision_conflict), so re-read the authoritative
        // preference before the failure is shown and never keep a local selection
        // the durable store did not accept.
        try {
          const preference = await api.readVoicePreference();
          adoptRevision(preference.revision);
          setVoiceView({ kind: "ready", preference, devices: voice.devices, pending: false });
        } catch {
          setVoiceView({ kind: "error" });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Writes the player's prompt addition.
   *
   * An accepted write is the Host's read-back, so both the record and the field become what the
   * store holds. A refusal must not: the addition in the field is the player's own text, and a
   * failed save that replaced it with the stored copy would answer her by deleting what she was
   * writing. So a refusal re-reads only the record - its revision is what the retry CASes on,
   * which is what makes the retry possible instead of looping on the revision that already lost.
   */
  const savePromptAddition = (): void => {
    if (promptAdditionView.kind !== "ready" || promptAdditionView.pending) return;
    const view = promptAdditionView;
    const sent = promptAddition.value;
    setPromptAdditionView({ ...view, pending: true });
    void (async () => {
      try {
        const written = await api.updateGamePromptAddition(
          { expectedRevision: view.record.revision, addition: sent },
          csrfToken,
        );
        setPromptAdditionView({ kind: "ready", record: written, pending: false });
        // Released only if the field still holds what this save sent: text typed during the request
        // is the player's and stays.
        promptAddition.release(sent);
        report({ kind: "success", text: labels.success });
      } catch (error) {
        try {
          const restated = await api.readGamePromptAddition();
          // The record's identity is re-read so the retry CASes on the revision the Host holds; the
          // field keeps the player's own text, because it is not the record that failed.
          setPromptAdditionView({ kind: "ready", record: restated, pending: false });
        } catch {
          // The refusal stands on its own: the field keeps her text and the next save CASes on
          // the revision this panel still holds.
          setPromptAdditionView({ ...view, pending: false });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * Writes the sampler temperature.
   *
   * Same shape as the prompt addition's save and for the same reasons: an accepted write is the Host's read-back (so
   * the field and the record become what the store holds), a refusal re-reads only the record so the retry CASes on the
   * revision the Host actually holds, and a value the field itself rejects is never sent at all.
   */
  const saveSamplerTemperature = (): void => {
    if (samplerView.kind !== "ready" || samplerView.pending) return;
    const parsed = parseSamplingTemperature(samplerDraft);
    if (!parsed.ok) return;
    const view = samplerView;
    const sent = parsed.temperature;
    setSamplerView({ ...view, pending: true });
    void (async () => {
      try {
        const written = await api.updateSamplerPreference(
          { expectedRevision: view.record.revision, temperature: sent },
          csrfToken,
        );
        setSamplerView({ kind: "ready", record: written, pending: false });
        setSamplerDraft(written.temperature === null ? "" : String(written.temperature));
        report({ kind: "success", text: labels.success });
      } catch (error) {
        try {
          const restated = await api.readSamplerPreference();
          setSamplerView({ kind: "ready", record: restated, pending: false });
        } catch {
          setSamplerView({ ...view, pending: false });
        }
        report({ kind: "failure", text: problemTextWithCode(labels.failure, error, labels) });
      }
    })();
  };

  /**
   * One connection mutation at a time; the durable read-back is what the panel
   * then shows. The successful activation notice makes exactly one claim: the
   * selection is durable and takes effect on the next runtime start. It never
   * claims a running conversation was switched.
   *
   * A step is a SEQUENCE of Host calls under one press, and each call receives the state the
   * previous call's answer produced - a chained write cannot carry a revision an earlier write
   * already moved. `activated` is what the sequence achieved, so the notice is worded from the
   * Host's own answer rather than from what the press was expected to do.
   */
  const mutateConnection = async (
    step: (
      api: ManagementPipelineApi,
      csrfToken: string,
      state: TavernConnectionStateV1,
    ) => Promise<Readonly<{ state: TavernConnectionStateV1; activated: boolean }>>,
  ): Promise<boolean> => {
    if (connectionView.kind !== "ready" || connectionView.pending) return false;
    const connection = connectionView;
    setConnectionView({ ...connection, pending: true, notice: null });
    try {
      const { state, activated } = await step(api, csrfToken, connection.state);
      setConnectionView({ kind: "ready", state, pending: false, notice: activated ? "activation" : null });
      report({
        kind: "success",
        text: activated ? labels.connectionActivationNotice : labels.success,
      });
      return true;
    } catch (error) {
      // A rejection can still hide a committed change or a busy turn, so re-read
      // the authoritative projection before showing the failure and never keep a
      // local selection the durable store did not accept.
      let notice: "busy" | "conflict" | null = null;
      if (error instanceof TavernProblemError && error.code === "dialogue_busy") notice = "busy";
      else if (error instanceof TavernProblemError && error.code === "connection_conflict") notice = "conflict";
      try {
        const state = await api.readConnection();
        setConnectionView({ kind: "ready", state, pending: false, notice });
      } catch {
        setConnectionView({ kind: "unavailable" });
      }
      report({ kind: "failure", text: connectionProblemText(error, labels) });
      return false;
    }
  };

  /**
   * Creates the draft record for one catalog entry. The credential is handed
   * straight to the request and is never retained in component state, so a
   * write-only field stays write-only. Creation deliberately does not activate:
   * activation needs a ready record, which requires the player's own test step.
   */
  const createConnection = async (form: ConnectionForm): Promise<boolean> => {
    return await mutateConnection(async (client, token, state) => {
      const provider: TavernConnectionProviderV1 | undefined = state.providers.find(
        (entry) => entry.providerId === form.providerId,
      );
      if (provider === undefined) throw new TavernProtocolError();
      return {
        state: await client.createConnection(
          {
            apiVersion: 1,
            providerId: provider.providerId,
            // A keyless self-hosted endpoint sends no credential at all, and the fact that none is
            // needed travels with the command (never inferred from an absent field).
            ...(provider.setupFields.includes("apiKey") && form.apiKeyRequired ? { apiKey: form.apiKey } : {}),
            ...(provider.setupFields.includes("apiKeyRequired") ? { apiKeyRequired: form.apiKeyRequired } : {}),
            ...(provider.setupFields.includes("baseUrl") ? { baseUrl: form.baseUrl } : {}),
            ...(provider.setupFields.includes("apiShape") ? { apiShape: form.apiShape } : {}),
            // One model field for every provider the player configures: the id they chose or typed,
            // and nothing when they named none (the Host then keeps the entry's first suggestion).
            ...(provider.setupFields.includes("modelId") && form.modelId !== "" ? { modelId: form.modelId } : {}),
          },
          token,
        ),
        activated: false,
      };
    });
  };

  /**
   * Tests one saved record, and enables it when the probe passes and nothing is active.
   *
   * This is the one place the two facts are joined, and the join is deliberately narrow: the
   * activation is asked for ONLY on the Host's own `ready`, never on a local guess, so the gate the
   * Host enforces (`connection_not_ready`) is the same fact that opened it. And it is asked for only
   * when `active` is null: a probe reads an endpoint, it does not choose the product's channel, so
   * testing a second record while one is active stays a test - the row says `Test connection` there
   * and `Test and enable` here, from that same fact.
   *
   * Both calls travel under one press through `mutateConnection`, so the player sees one busy state
   * and one durable read-back, and the panel's revision for the second call is the one the probe
   * returned rather than the one the press started with.
   */
  const testConnection = (connectionId: string): void => {
    void mutateConnection(async (client, token, state) => {
      const probe = await client.testConnection(connectionId, state.revision, token);
      if (probe.outcome !== "ready" || state.active !== null) return { state: probe.state, activated: false };
      return {
        state: await client.activateConnection(connectionId, probe.state.revision, token),
        activated: true,
      };
    });
  };

  /**
   * One model-profile mutation at a time. The Host owns both the durable record
   * and the validation, so the panel sends exactly the level the player chose and
   * adopts the validated read-back as the only thing it shows; a rejected write
   * re-reads the authority before the failure notice appears.
   */
  const mutateModelProfile = (surface: "chat" | "game", thinkingLevel: string): void => {
    if (modelProfilesView.kind !== "ready" || modelProfilesView.pending !== null) return;
    const profiles = modelProfilesView;
    setModelProfilesView({ ...profiles, pending: surface, notice: null });
    void (async () => {
      try {
        const written = await api.updateModelProfile(
          {
            apiVersion: 1,
            surface,
            expectedRevision: profiles.profiles[surface].revision,
            thinkingLevel,
          },
          csrfToken,
        );
        setModelProfilesView({ kind: "ready", profiles: written, pending: null, notice: null });
        report({ kind: "success", text: labels.modelProfilesApplied });
      } catch (error) {
        // A rejection can still hide a committed change (a same-cookie stale tab
        // hits settings_revision_conflict), so re-read the authority before the
        // failure is shown and never keep a local value the store did not accept.
        const notice =
          error instanceof TavernProblemError && error.code === "settings_revision_conflict"
            ? ("conflict" as const)
            : null;
        try {
          const restated = await api.readModelProfiles();
          setModelProfilesView({ kind: "ready", profiles: restated, pending: null, notice });
        } catch {
          setModelProfilesView({ kind: "error" });
        }
        report({ kind: "failure", text: modelProfileProblemText(error, labels) });
      }
    })();
  };

  /**
   * The strip's three tabs, in the order it offers them, each with the words the catalogue holds for it.
   *
   * The middle tab is named by `connectionSettings`, which is what this surface has called the connection
   * and the two model profiles all along; the two this split introduces are the only new words.
   */
  const tabs = [
    { id: "connection" as const, label: labels.connectionSettings },
    { id: "preferences" as const, label: labels.settingsTabPreferences },
    { id: "advanced" as const, label: labels.settingsTabAdvanced },
  ];

  const selectTab = (next: SettingsTab): void => {
    setSettingsTab(next);
    tabButtons.current[next]?.focus();
  };

  /** Arrow/Home/End across the strip, which is the keyboard path a tablist owes beside Tab. */
  const moveBetweenTabs = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const index = tabs.findIndex((entry) => entry.id === settingsTab);
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? tabs[(index + 1) % tabs.length]
        : event.key === "ArrowLeft"
          ? tabs[(index + last) % tabs.length]
          : event.key === "Home"
            ? tabs[0]
            : event.key === "End"
              ? tabs[last]
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    selectTab(next.id);
  };

  const selectedTab = tabs.find((entry) => entry.id === settingsTab) ?? tabs[0];

  /*
   * The two regions whose read can fail, each one expression because the tab that holds it is not the
   * order the reads resolve in: the connection and the two model profiles share a tab, and the language
   * and appearance regions share another.
   *
   * A group the read did not answer keeps its place. It used to render nothing at all, so a transient
   * failure and a build that does not serve the route looked exactly alike: "my connection is gone". The
   * state already distinguishes the two (`unavailable` is the route, `error` is a failed re-read), and the
   * fact a player can act on is the same in both: the read taken again, offered here rather than only in
   * the Chat list's own retry.
   */
  const connectionRegion =
    connectionView.kind === "ready" ? (
      <ConnectionSettingsPanel
        connectionView={connectionView}
        modelRoute={modelRoute}
        labels={labels}
        onCreate={createConnection}
        onTest={testConnection}
        onActivate={(connectionId) =>
          void mutateConnection(async (client, token, state) => ({
            state: await client.activateConnection(connectionId, state.revision, token),
            activated: true,
          }))
        }
        onSelectModel={(connectionId, modelId, thinkingLevel: TavernConnectionThinkingLevelV1) =>
          void mutateConnection(async (client, token, state) => ({
            state: await client.selectConnectionModel(
              connectionId,
              { expectedRevision: state.revision, modelId, thinkingLevel },
              token,
            ),
            activated: false,
          }))
        }
        onRemove={(connectionId) =>
          void mutateConnection(async (client, token, state) => ({
            state: await client.removeConnection(connectionId, state.revision, token),
            activated: false,
          }))
        }
      />
    ) : (
      <section
        className="management-settings-section"
        aria-label={labels.connectionSettings}
        data-settings-unread="connection"
      >
        <h2>{labels.connectionSettings}</h2>
        <p>{connectionView.kind === "loading" ? labels.loading : labels.failure}</p>
        {connectionView.kind === "loading" ? null : (
          <ReadAgain labels={labels} marker="connection" onRetry={retrySettingsReads} />
        )}
      </section>
    );

  const modelProfilesRegion =
    modelProfilesView.kind === "ready" ? (
      <ModelProfilesPanel
        view={modelProfilesView}
        labels={labels}
        drafts={{ chat: chatThinkingLevel, game: gameThinkingLevel }}
        onSave={(surface, thinkingLevel) => mutateModelProfile(surface, thinkingLevel)}
      />
    ) : (
      // The editors a read did not answer are not an absence of the feature: the heading stays, the group
      // says what happened, and the read is offered again.
      <section
        className="management-settings-section"
        aria-label={labels.modelProfilesTitle}
        data-settings-unread="model-profiles"
      >
        <h2>{labels.modelProfilesTitle}</h2>
        <p>{modelProfilesView.kind === "loading" ? labels.loading : labels.failure}</p>
        {modelProfilesView.kind === "loading" ? null : (
          <ReadAgain labels={labels} marker="model-profiles" onRetry={retrySettingsReads} />
        )}
      </section>
    );

  return (
    <>
      <SurfaceNotice notice={inline} />
      <div
        className="settings-tablist"
        role="tablist"
        tabIndex={0}
        aria-label={labels.settingsPanel}
        onKeyDown={moveBetweenTabs}
      >
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            className="settings-tab"
            id={tabId(entry.id)}
            aria-selected={settingsTab === entry.id}
            aria-controls={panelId(entry.id)}
            tabIndex={settingsTab === entry.id ? 0 : -1}
            ref={(node) => {
              tabButtons.current[entry.id] = node;
            }}
            onClick={() => selectTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {/* Stated in words as well as in `aria-selected`: that attribute is announced while focus is on the
          tab, and a pointer arrival, or a keyboard one whose focus is already inside a panel, still has to
          hear which section is now on screen. */}
      <p className="visually-hidden" aria-live="polite" data-settings-tab-status>
        {selectedTab.label}
      </p>
      <SettingsTabPanel id="connection" selected={settingsTab === "connection"}>
        <div data-settings-tracks>
          {/* The channel, and the models it runs: one fact decides whether a reply can happen at all, and
              the two profiles beside it say what that reply is asked with. */}
          <div data-settings-track="channel">{connectionRegion}</div>
          <div data-settings-track="models">{modelProfilesRegion}</div>
        </div>
      </SettingsTabPanel>
      <SettingsTabPanel id="preferences" selected={settingsTab === "preferences"}>
        <div data-settings-tracks>
          {/* How the companion reads to this player, and how the product is drawn around her. */}
          <div data-settings-track="language">
            <LanguageSettingsPanel
              languageView={languageView}
              uiLanguageView={uiLanguageView}
              uiLocale={uiLocale}
              labels={labels}
              onSelectLanguage={mutateCompanionLanguage}
              onSelectUiLanguage={mutateUiLocale}
            />
          </div>
          <div data-settings-track="appearance">
            <AppearanceSettingsPanel
              appearanceView={appearanceView}
              labels={labels}
              onSelectAppearance={mutateAppearance}
            />
          </div>
          <div data-settings-track="embedding">
            <EmbeddingSettingsPanel
              embeddingView={embeddingView}
              labels={labels}
              saving={embeddingSaving}
              notice={embeddingNotice}
              onToggle={mutateEmbedding}
            />
          </div>
          <div data-settings-track="memory-collection">
            <MemoryCollectionSettingsPanel
              memoryCollectionView={memoryCollectionView}
              labels={labels}
              saving={memoryCollectionSaving}
              notice={memoryCollectionNotice}
              onToggle={mutateMemoryCollection}
            />
          </div>
        </div>
      </SettingsTabPanel>
      <SettingsTabPanel id="advanced" selected={settingsTab === "advanced"}>
        <div data-settings-tracks>
          {/* What a player changes about how the model is asked: the game's supplementary instruction and the
              sampler temperature, both open because both are read whenever a request is composed. */}
          <div data-settings-track="instructions">
            <GamePromptAdditionPanel
              view={promptAdditionView}
              draft={promptAddition.value}
              labels={labels}
              onChange={(next) => promptAddition.type(next)}
              onSave={savePromptAddition}
              onRetry={retrySettingsReads}
            />
            <SamplerTemperaturePanel
              view={samplerView}
              draft={samplerDraft}
              labels={labels}
              onChange={setSamplerDraft}
              onSave={saveSamplerTemperature}
              onRetry={retrySettingsReads}
            />
          </div>
          {/*
            The surface's own blocks about this machine, each one a collapsed row until it is asked for: a
            voice consent read once, a backup pressed occasionally, a read-only preset readout. They are the
            low-frequency half of this tab, and closing them is what puts what a player tunes often in front
            of the rest instead of a thousand pixels below it. A closed row keeps its fields mounted, so a
            half-typed instruction or a chosen device is still there when it is opened again.
          */}
          <div data-settings-track="machine">
            <VoiceSettingsPanel
              voiceView={voiceView}
              labels={labels}
              onAccept={() => mutateVoice("accept")}
              onRevoke={() => mutateVoice("revoke")}
              onSelectDevice={(deviceId) => mutateVoice("setOutputDevice", deviceId)}
              onSelectPersona={(persona) => mutateVoice("setPersona", persona)}
            />
            <ProfileBackupPanel api={api} labels={labels} csrfToken={csrfToken} />
            {/* The one disclosure this surface already had, and the last block of its column: a `<details>`
                grows its own column and cannot move the other one (`[data-settings-tracks]` aligns its
                tracks at their start). */}
            <details className="custom-disclosure" data-settings-presets-disclosure>
              <summary>
                <ScrollText size={16} aria-hidden="true" />
                {labels.presetsPanel}
              </summary>
              <p className="management-settings-hint">{labels.presetReadOnlyHint}</p>
              <div className="composer-actions">
                <button type="button" className="small-button" ref={presets.ref} onClick={presets.open}>
                  {labels.presetsOpen}
                </button>
              </div>
            </details>
          </div>
        </div>
      </SettingsTabPanel>
    </>
  );
}
