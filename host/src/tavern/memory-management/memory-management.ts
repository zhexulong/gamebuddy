import { createHash } from "node:crypto";
import { TextEncoder } from "node:util";
import {
  isCurrentMountedChatRuntimeLease,
  type MountedChatRuntimeLease,
} from "../../continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { resolveRuntimePaths } from "../../runtime.js";
import { SharedPremisesStore, sharedPremisesStorePath } from "../../shared-premises-store.js";
import {
  type ComposedTavernProfile,
  isComposedTavernProfile,
  type MemoryItemV1,
  type MemoryChapterV1,
  type MemorySharedPremiseV1,
  type MemoryNoteV1,
  type MemoryMutationCommandV1,
  type MemoryReadV1,
  TAVERN_BROWSER_API_VERSION,
  TavernBrowserValidatorsV1,
} from "../browser-contract/index.js";

import type {
  GameBuddyMemoryView as MemoryRowView,
  GameBuddyOngoingNoteView as MemoryNoteRowView,
  GameBuddyPlayerMemoryCrudFacade as MemoryCrudFacade,
  GameBuddyPlayerMemoryReadProjection as MemoryReadProjection,
  GameBuddyPlayerChapterView as MemoryChapterRowView,
} from "@cortexkit/pi-magic-context/memory";

export type MemoryManagementService = Readonly<{
  /** Reads the complete browser-safe Memory projection for the mounted continuity. */
  read(): Promise<MemoryReadV1>;
  /** Performs one ordinary management CRUD operation then returns a fresh safe reread. */
  mutate?(command: MemoryMutationCommandV1): Promise<MemoryReadV1>;
  /** Rejects future reads and mutations. */
  close(): Promise<void>;
}>;

export type MemoryManagementServiceOptions = Readonly<{
  manifest: HostDeploymentManifest;
  lease: MountedChatRuntimeLease;
  profile: ComposedTavernProfile;
}>;

/**
 * Management HTTP Memory service for the exact mounted continuity. It never
 * exposes vendor state tokens: browser opaque handles are resolved only after
 * rereading the current vendor projection, and each vendor write receives the
 * exact current state token before a fresh safe reread is returned.
 */
export function createMemoryManagementService(
  options: MemoryManagementServiceOptions,
  injectedFacade?: MemoryCrudFacade,
): MemoryManagementService {
  if (!isCurrentMountedChatRuntimeLease(options.lease)) throw unavailable();
  if (!isComposedTavernProfile(options.profile) || !options.profile.routeIds.includes("memory.read"))
    throw unavailable();
  if (!identifier(options.manifest.principal.continuityId)) throw unavailable();

  const continuityId = options.manifest.principal.continuityId;
  // Magic Context's SQLite and process-scoped data root belong to the exact
  // mounted identity runtime, not the host's wider semantic authority root.
  // The surface session only partitions Pi sessions; Memory remains continuity
  // scoped at this shared runtime root.
  const runtimeCwd = resolveRuntimePaths(
    options.manifest.principal,
    options.manifest.runtimeRoot,
    options.lease.chatSurfaceSessionId,
  ).runtimeCwd;
  const sharedPremisesStore = new SharedPremisesStore(sharedPremisesStorePath(runtimeCwd));
  const mutationEnabled =
    options.profile.routeIds.includes("memory.mutate") && options.profile.operationIds.includes("memory.mutate");
  const lease = options.lease;
  const identityProfile = options.lease.runtimeSession?.profile;
  if (!identityProfile) throw unavailable();
  const profileBinding = Object.freeze({
    profileId: identityProfile.profileId,
    profileRevision: identityProfile.revision,
  });
  /**
   * One browser-safe opaque reference to one durable subject of this continuity.
   *
   * The subject of a handle is a Memory row or a chapter - both survive the process that served them - so
   * the handle must be a function of that row and of the continuity, and of nothing about the process that
   * happened to answer. It used to be an HMAC keyed on a secret drawn here (`randomBytes(32)` at
   * construction), which made every handle and the projection revision built from it die with the service:
   * a panel holding the projection it read was answered `memory_mutation_conflict` for a row that had not
   * changed - after a mount rotation, a chat teardown/remount or a Host restart, because the browser keeps
   * that projection (`ManagementSurfacePanel` CASes on `view.projectionRevision` and addresses rows by
   * `row.handle`).
   *
   * The secret protected nothing this derivation does not: a handle is only ever resolved by equality
   * against a row this continuity has just read (`projectHandle(candidate.stateToken) === command.handle`),
   * never trusted as authority, so a forged one addresses a row its holder could already read, while
   * stability is the property the client actually depends on. Opacity and continuity isolation are carried
   * by the preimage instead: one domain, the continuity id, one opaque subject, nothing readable.
   */
  const project = (domain: "memory" | "chapter" | "note" | "projection", subject: string): string =>
    createHash("sha256").update(`${domain}\0${continuityId}\0${subject}`, "utf8").digest("base64url");
  const projectHandle = (stateToken: string): string => project("memory", stateToken);
  let facadePromise: Promise<MemoryCrudFacade> | undefined;
  let closed = false;
  let inFlight = 0;
  let drainResolve: (() => void) | undefined;
  let mutationQueue: Promise<unknown> = Promise.resolve();

  const assertOpen = (): void => {
    if (closed || !isCurrentMountedChatRuntimeLease(lease)) throw unavailable();
  };

  async function facade(): Promise<MemoryCrudFacade> {
    if (injectedFacade !== undefined) return injectedFacade;
    facadePromise ??= (async () => {
      const { createGameBuddyPlayerMemoryCrudFacade } = await import("@cortexkit/pi-magic-context/memory");
      const value = createGameBuddyPlayerMemoryCrudFacade({ continuityId, runtimeCwd, ...profileBinding });
      if (
        value === null ||
        typeof value !== "object" ||
        typeof (value as Partial<MemoryReadProjection>).listMemories !== "function"
      )
        throw unavailable();
      return value as MemoryCrudFacade;
    })();
    return facadePromise;
  }

  const assertMutationFacade = (value: MemoryCrudFacade): void => {
    if (
      typeof value.create !== "function" ||
      typeof value.update !== "function" ||
      typeof value.archive !== "function" ||
      typeof value.restore !== "function" ||
      typeof value.delete !== "function" ||
      typeof value.updateChapter !== "function" ||
      typeof value.deleteChapter !== "function" ||
      typeof value.pin !== "function" ||
      typeof value.unpin !== "function"
    )
      throw unavailable();
  };

  /**
   * A chapter's opaque handle. The same derivation as a memory handle, in its own domain, so a chapter id
   * never reaches the browser and two continuities cannot address each other's chapters.
   */
  const projectChapterHandle = (chapterId: number): string => project("chapter", String(chapterId));

  /**
   * One chapter, projected as TWO facts that the store keeps in one status column.
   *
   * The store's `status` answers "whose text is this row's body" (`sealed` is the fold's, `edited` is the
   * player's, `deleted` is the player's removal) and it replaces `sealed` rather than sitting beside it - so
   * carrying it verbatim made a correction into a lifecycle state and dropped the sealed fact on the floor.
   * The wire carries the two questions apart:
   *  - lifecycle: the chapter still stands in her long story (`sealed`) or is a tombstone (`deleted`);
   *  - provenance: the player's own text or removal is what stands (`editedByPlayer`).
   * A corrected chapter is therefore `sealed` AND `editedByPlayer: true` - the span the fold sealed is still
   * there, and the words in it are now hers to correct, which is exactly what the panel shows.
   */
  const projectChapters = (rows: readonly MemoryChapterRowView[]): MemoryChapterV1[] =>
    rows.map((row) => {
      if (
        typeof row.chapterId !== "number" ||
        !isMemoryContent(row.content) ||
        (row.status !== "sealed" && row.status !== "edited" && row.status !== "deleted")
      )
        throw unavailable();
      const span = row.startDate === row.endDate ? row.startDate : `${row.startDate}\u2192${row.endDate}`;
      return Object.freeze({
        handle: projectChapterHandle(row.chapterId),
        title: typeof row.title === "string" && row.title.length > 0 ? row.title : "Chapter",
        span: span.length > 0 ? span : "unrecorded",
        content: row.content,
        // The lifecycle: only a removal takes the chapter out of her long story. A correction does not -
        // it replaces the body, not the chapter.
        status: row.status === "deleted" ? ("deleted" as const) : ("sealed" as const),
        // The provenance: the panel says whose words these are, so a player can tell what they changed from
        // what the companion wrote. It is read from the store's content-authority answer (`status`), because
        // that is the column that says which text the body holds.
        editedByPlayer: row.status !== "sealed",
      });
    });

  const projectSharedPremises = async (): Promise<readonly MemorySharedPremiseV1[]> =>
    (await sharedPremisesStore.list()).map(({ saveId, record }) =>
      Object.freeze({
        saveId,
        premisesText: record.premisesText,
        origin: record.origin,
        playerLocked: record.playerLocked,
        autoUpdatePaused: record.autoUpdatePaused,
        revision: record.revision,
      }),
    );

  const projectRows = (
    rows: readonly MemoryRowView[],
    chapters: readonly MemoryChapterV1[],
    sharedPremises: readonly MemorySharedPremiseV1[],
    notes: readonly MemoryNoteV1[],
  ): MemoryReadV1 => {
    const memories: MemoryItemV1[] = rows.map((row) => {
      if (
        typeof row.stateToken !== "string" ||
        !isMemoryContent(row.content) ||
        (row.category !== "semantic" && row.category !== "interaction") ||
        (row.status !== "active" && row.status !== "permanent" && row.status !== "archived") ||
        typeof row.playerAuthored !== "boolean"
      )
        throw unavailable();
      return Object.freeze({
        handle: projectHandle(row.stateToken),
        title: row.category === "semantic" ? "Semantic memory" : "Interaction memory",
        content: row.content,
        category: row.category,
        status: row.status,
        // The product's own vocabulary, mapped once here: the store answers whether the player's own
        // writing stands in this row, and the player only needs to know whose memory it is.
        //
        // That answer is the store's player-authority stamp, not `sourceType`: a player typing in the
        // panel is stored as `sourceType: "agent"` because the write arrives through the command
        // facade, and the store reserves `"user"` for a dashboard entry that does not exist. Reading
        // the write path is what made every player-written row read as the companion's.
        origin: row.playerAuthored ? ("player" as const) : ("companion" as const),
        pinned: row.status === "permanent",
      });
    });
    memories.sort((left, right) => left.handle.localeCompare(right.handle));
    // The contract's own words for this value are "an opaque content fingerprint of the projected rows so a
    // client can detect a changed set" (browser-contract `MemoryReadV1Schema`). A fingerprint has to be a
    // function of the content - keyed on the process, one unchanged projection produced a different revision
    // after every remount, so the CAS refused writes for rows nobody had touched. Continuity scoping comes in
    // through the handles it hashes and through the derivation itself.
    const projectionRevision = project("projection", JSON.stringify({ memories, chapters, sharedPremises, notes }));
    const result: MemoryReadV1 = Object.freeze({
      apiVersion: TAVERN_BROWSER_API_VERSION,
      projectionRevision,
      memories: Object.freeze(memories),
      chapters: Object.freeze(chapters),
      sharedPremises: Object.freeze([...sharedPremises]),
      notes: Object.freeze(notes),
    });
    if (!TavernBrowserValidatorsV1.MemoryReadV1Schema.Check(result)) throw unavailable();
    return result;
  };

  const readChapters = async (): Promise<readonly MemoryChapterRowView[]> => {
    const chapters = await (await facade()).listChapters({ continuityId, ...profileBinding });
    assertOpen();
    return chapters;
  };

  const readRows = async (): Promise<readonly MemoryRowView[]> => {
    const rows = await (await facade()).listMemories({ continuityId, ...profileBinding });
    assertOpen();
    return rows;
  };

  /** One opaque handle for an ongoing note id; the raw row id never leaves the Host. */
  const projectNoteHandle = (noteId: number): string => project("note", String(noteId));

  const projectNotes = (rows: readonly MemoryNoteRowView[]): MemoryNoteV1[] => {
    const notes: MemoryNoteV1[] = rows.map((row) => {
      if (typeof row.id !== "number" || !isMemoryContent(row.content)) throw unavailable();
      return Object.freeze({
        handle: projectNoteHandle(row.id),
        content: row.content,
        kind:
          row.ongoingKind === "aftermath" || row.ongoingKind === "personal_thought"
            ? row.ongoingKind
            : ("unclassified" as const),
        saveId: typeof row.saveId === "string" && row.saveId.length > 0 && row.saveId.length <= 128 ? row.saveId : null,
        locked: row.playerLocked === true,
      });
    });
    notes.sort((left, right) => left.handle.localeCompare(right.handle));
    return notes;
  };

  const noteBinding = Object.freeze({ continuityId, runtimeCwd });

  const readNotes = async (): Promise<readonly MemoryNoteRowView[]> => {
    const { listGameBuddyOngoingNotesForManagement } = await import("@cortexkit/pi-magic-context/memory");
    const notes = await listGameBuddyOngoingNotesForManagement(noteBinding);
    assertOpen();
    return notes;
  };

  return Object.freeze({
    async read(): Promise<MemoryReadV1> {
      assertOpen();
      inFlight += 1;
      try {
        return projectRows(
          await readRows(),
          projectChapters(await readChapters()),
          await projectSharedPremises(),
          projectNotes(await readNotes()),
        );
      } catch (error) {
        throw mapReadError(error);
      } finally {
        inFlight -= 1;
        if (inFlight === 0 && drainResolve) {
          drainResolve();
        }
      }
    },
    ...(mutationEnabled
      ? {
          async mutate(command: MemoryMutationCommandV1): Promise<MemoryReadV1> {
            assertOpen();
            inFlight += 1;
            try {
              const operation = async () => {
                assertOpen();
                const rows = await readRows();
                // Both forms are needed: the projected chapters build the read model a client compares,
                // and the vendor rows carry the chapter id a mutation addresses. The id never leaves the
                // Host - the browser only ever sees the projected handle.
                const chapterRows = await readChapters();
                const chapters = projectChapters(chapterRows);
                const sharedPremises = await projectSharedPremises();
                const noteRows = await readNotes();
                const before = projectRows(rows, chapters, sharedPremises, projectNotes(noteRows));
                if (before.projectionRevision !== command.expectedProjectionRevision) throw conflict();
                if (!commandHasValidContent(command)) throw unavailable();
                if (
                  command.operation === "shared_premises_edit" ||
                  command.operation === "shared_premises_pause" ||
                  command.operation === "shared_premises_lock"
                ) {
                  if (!sharedPremises.some((entry) => entry.saveId === command.saveId)) throw conflict();
                  if (command.operation === "shared_premises_edit") {
                    await sharedPremisesStore.applyPlayerEdit(command.saveId, command.content);
                  } else if (command.operation === "shared_premises_pause") {
                    await sharedPremisesStore.setAutoUpdatePaused(command.saveId, command.paused);
                  } else {
                    await sharedPremisesStore.setPlayerLocked(command.saveId, command.locked);
                  }
                  assertOpen();
                  return projectRows(
                    await readRows(),
                    projectChapters(await readChapters()),
                    await projectSharedPremises(),
                    projectNotes(await readNotes()),
                  );
                }
                const vendor = await facade();
                assertMutationFacade(vendor);
                // Chapter commands address a chapter, not a memory row, so they resolve their own
                // handle and never touch the Memory store.
                if (command.operation === "update_chapter" || command.operation === "delete_chapter") {
                  const chapter = chapterRows.find(
                    (candidate) => projectChapterHandle(candidate.chapterId) === command.handle,
                  );
                  if (chapter === undefined) throw conflict();
                  if (command.operation === "update_chapter")
                    await vendor.updateChapter({
                      continuityId,
                      ...profileBinding,
                      chapterId: chapter.chapterId,
                      content: command.content,
                    });
                  else
                    await vendor.deleteChapter({
                      continuityId,
                      ...profileBinding,
                      chapterId: chapter.chapterId,
                    });
                  assertOpen();
                  return projectRows(
                    await readRows(),
                    projectChapters(await readChapters()),
                    await projectSharedPremises(),
                    projectNotes(await readNotes()),
                  );
                }

                if (await tryApplyNoteCommand(command, noteRows, projectNoteHandle, noteBinding)) {
                  assertOpen();
                  return projectRows(
                    await readRows(),
                    projectChapters(await readChapters()),
                    await projectSharedPremises(),
                    projectNotes(await readNotes()),
                  );
                }

                if (command.operation === "create") {
                  await vendor.create({ continuityId, ...profileBinding, content: command.content });
                } else {
                  const row = rows.find((candidate) => projectHandle(candidate.stateToken) === command.handle);
                  if (row === undefined) throw conflict();
                  await applyMemoryRowCommand(vendor, { continuityId, ...profileBinding }, row, command);
                }
                assertOpen();
                return projectRows(
                  await readRows(),
                  projectChapters(await readChapters()),
                  await projectSharedPremises(),
                  projectNotes(await readNotes()),
                );
              };
              const queued = mutationQueue.then(operation, operation);
              mutationQueue = queued.catch(() => {});
              return (await queued) as MemoryReadV1;
            } catch (error) {
              throw mapMutationError(error);
            } finally {
              inFlight -= 1;
              if (inFlight === 0 && drainResolve) {
                drainResolve();
              }
            }
          },
        }
      : {}),
    async close(): Promise<void> {
      closed = true;
      if (inFlight > 0) {
        await new Promise<void>((resolve) => {
          drainResolve = resolve;
        });
      }
    },
  });
}

/**
 * The note operations (dismiss / lock / unlock) addressed by the projected handle. Separate from the Memory
 * row facade because the ongoing notes live in the notes store, not the Memory command facade.
 */
type MemoryNoteCommand = Extract<MemoryMutationCommandV1, { operation: "dismiss_note" | "lock_note" | "unlock_note" }>;

function isNoteCommand(command: MemoryMutationCommandV1): command is MemoryNoteCommand {
  return (
    command.operation === "dismiss_note" || command.operation === "lock_note" || command.operation === "unlock_note"
  );
}

async function applyNoteCommand(
  command: MemoryNoteCommand,
  noteId: number,
  binding: Readonly<{ continuityId: string; runtimeCwd: string }>,
): Promise<void> {
  const api = await import("@cortexkit/pi-magic-context/memory");
  if (command.operation === "dismiss_note") {
    const removed = await api.dismissGameBuddyOngoingNote({ ...binding, noteId });
    if (!removed) throw conflict();
    return;
  }
  const changed = await api.setGameBuddyOngoingNoteLocked({
    ...binding,
    noteId,
    locked: command.operation === "lock_note",
  });
  if (!changed) throw conflict();
}

/**
 * Applies a note command when the command names one; answers whether it was a note command. Resolving the
 * projected handle and refusing a missing note stay here so the mutate flow keeps its one shape.
 */
async function tryApplyNoteCommand(
  command: MemoryMutationCommandV1,
  noteRows: readonly MemoryNoteRowView[],
  handleOf: (noteId: number) => string,
  binding: Readonly<{ continuityId: string; runtimeCwd: string }>,
): Promise<boolean> {
  if (!isNoteCommand(command)) return false;
  const note = noteRows.find((candidate) => handleOf(candidate.id) === command.handle);
  if (note === undefined) throw conflict();
  await applyNoteCommand(command, note.id, binding);
  return true;
}

/**
 * The row commands that carry a body the player authored: every other operation is addressed by handle alone.
 * One declaration, so a new handle-only operation cannot fall into the content check and be refused.
 */
function commandHasValidContent(command: MemoryMutationCommandV1): boolean {
  switch (command.operation) {
    case "create":
    case "update":
    case "update_chapter":
    case "shared_premises_edit":
      return isMemoryContent(command.content);
    case "shared_premises_pause":
    case "shared_premises_lock":
      return true;
    case "archive":
    case "restore":
    case "delete":
    case "delete_chapter":
    case "pin":
    case "unpin":
    case "dismiss_note":
    case "lock_note":
    case "unlock_note":
      return true;
    default:
      return assertNeverCommandOperation(command);
  }
}

function assertNeverCommandOperation(_operation: never): never {
  throw new Error("memory_mutation_operation_unhandled");
}

/**
 * One row command against the vendor store, addressed by the state token the read model already holds.
 * Kept beside the service rather than inline so the CAS/mutation sequence stays readable as one flow.
 */
async function applyMemoryRowCommand(
  vendor: MemoryCrudFacade,
  binding: Readonly<{ continuityId: string; profileId: string; profileRevision: number }>,
  row: MemoryRowView,
  command: MemoryMutationCommandV1,
): Promise<void> {
  if (command.operation === "update")
    await vendor.update({ ...binding, stateToken: row.stateToken, content: command.content });
  else if (command.operation === "pin") await vendor.pin({ ...binding, stateToken: row.stateToken });
  else if (command.operation === "unpin") await vendor.unpin({ ...binding, stateToken: row.stateToken });
  else if (command.operation === "restore") await vendor.restore({ ...binding, stateToken: row.stateToken });
  else if (command.operation === "delete") await vendor.delete({ ...binding, stateToken: row.stateToken });
  else await vendor.archive({ ...binding, stateToken: row.stateToken });
}

function isMemoryContent(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value === value.normalize("NFC") &&
    !hasUnpairedUtf16Surrogate(value) &&
    new TextEncoder().encode(value).byteLength <= 4096
  );
}

function hasUnpairedUtf16Surrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return true;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
}

function unavailable(): Error {
  return new Error("memory_read_service_unavailable");
}

/** One bounded line naming what actually went wrong: never content, never a stack. */
function boundedReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n]+/gu, " ").slice(0, 300);
}

function conflict(): Error {
  return new Error("memory_mutation_conflict");
}

function mapReadError(error: unknown): Error {
  process.stderr.write(`[memory] read failed: ${boundedReason(error)}\n`);
  if (error instanceof Error && error.message === "memory_read_service_unavailable") return error;
  const message = error instanceof Error ? error.message : "";
  if (/storage|sqlite|eio|enoent/i.test(message)) return new Error("memory_read_storage_unavailable");
  return new Error("memory_read_unavailable");
}

function mapMutationError(error: unknown): Error {
  process.stderr.write(`[memory] mutation failed: ${boundedReason(error)}\n`);
  if (error instanceof Error && /memory_(?:read_service_unavailable|mutation_conflict)/.test(error.message))
    return error;
  const message = error instanceof Error ? error.message : "";
  if (/storage|sqlite|eio|enoent/i.test(message)) return new Error("memory_read_storage_unavailable");
  if (/conflict|stale|not.?found|missing/i.test(message)) return conflict();
  return new Error("memory_read_unavailable");
}
