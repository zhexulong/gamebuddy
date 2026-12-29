import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  type ProductionPrincipal as AuthenticatedContinuityPrincipal,
  migrateProductionContinuityStoreSchema,
  openProductionContinuityStore,
  productionStoreSchemaAdmission,
  productionStoreSchemaDrops,
  PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS,
  PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
  type ProductionBootstrapInput,
  type ProductionContinuityStore,
  type ProductionGameSessionWorldBindingSlotAuthority,
  type ProductionSagaStore,
} from "./continuity-semantic-production-store.js";

const AUTHORITY_DIRECTORY_NAME = ".gamebuddy-semantic-continuity-v1";
const DATABASE_NAME = "gamebuddy-continuity-v1.sqlite";
const AUTHORITY_MARKER_NAME = "production-authority-marker.json";
/**
 * Where the marker lands while the upgrade rewrites it, and where the upgrade says what it did.
 *
 * The marker is renamed into place rather than truncated in place, because a half-written identity record
 * is a root nobody can open. The temporary name is allowed by the known-root shape check, so a crash
 * between the write and the rename leaves a root that still opens and is finished by the next launch.
 * The upgrade record sits beside the deployment identity record, outside the authority directory, which is
 * the place an operator already looks at a root without entering it.
 */
const AUTHORITY_MARKER_UPGRADE_NAME = `${AUTHORITY_MARKER_NAME}.upgrade`;
const AUTHORITY_UPGRADE_RECORD_NAME = "production-authority-upgrade.json";
/**
 * The launcher's two records beside the authority, in the same runtime root it names as
 * `runtimeRoot`. The Host reads them; the desktop launcher and Host provisioning own them
 * (`desktop-tauri/src/companion_switch.rs` and this file), and a gate keeps the two spellings
 * equal rather than letting a rename land on one side only.
 */
const DEPLOYMENT_IDENTITY_RECORD_NAME = "deployment-identity.json";
const FIRST_RUN_STAGING_MARKER_NAME = "deployment-first-run-staging.json";
const LEGACY_ROOT_ARTIFACTS = new Set([
  "companion-continuity.json",
  "game-runtime-owner.json",
  "continuity-transition.json",
  "continuity-transition-lock.json",
]);

const canonicalAdmissions = new WeakSet<object>();
/** The immutable identity recorded at admission construction is the validation authority. */
const canonicalAdmissionIdentities = new WeakMap<object, string>();

export type FreshContinuityProvisionOptions = Readonly<{
  runtimeCwd: string;
  principal: AuthenticatedContinuityPrincipal;
  bootstrapOperationId: string;
  authorityGeneration: number;
}>;

/**
 * Root admission constructed before mutex acquisition. Its canonical path and
 * identity are inseparable: locked provisioning never resolves caller paths.
 * @internal
 */
export type CanonicalProductionAuthorityAdmission = Readonly<{
  runtimeCwd: string;
  authorityRootIdentity: string;
}>;

/**
 * Production callers receive only typed authority commands, never lifecycle or
 * adoption internals. The world-slot read and release are part of this
 * projection because the Game authority reaches the store only through this
 * wrapper: `bindBootstrapContext` already returns that surface, so forwarding it
 * here is the same hand-written projection every other member uses and not a
 * second mechanism. Nothing about the release depends on where it is declared.
 */
type ProductionContinuitySemanticStore = ProductionSagaStore & ProductionGameSessionWorldBindingSlotAuthority;

export type FreshContinuityProvision = Readonly<{
  store: ProductionContinuitySemanticStore;
  runtimeCwd: string;
  storePath: string;
  storeId: string;
  schemaVersion: number;
  principal: AuthenticatedContinuityPrincipal;
  authority: "SEMANTIC";
  /** Exact validated bootstrap facts; coordinator-only holder construction consumes these. */
  bootstrapOperationId: string;
  authorityGeneration: number;
  /** @internal coordinator-only root identity. */
  authorityRootIdentity: string;
  close(): void;
}>;

class FreshContinuityProvisionError extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = "FreshContinuityProvisionError";
  }
}

/**
 * Creates a fresh production authority in a new, exclusively-created child
 * directory. This is a supported-process concurrency boundary, not a hostile
 * same-identity filesystem security boundary: Node/Windows exposes no durable
 * directory handle capability that can prove a path was never replaced after
 * creation. A failure inside one attempt therefore retains its partial state for
 * inspection and never cleans it up, and no directory whose admission invariants are
 * not currently exact is ever opened. The one directory this does discard is a
 * leftover from a first run that provably never finished it; see
 * `discardProvablyIncompleteAuthorityRoot`, which states what that proof is and what
 * it cannot distinguish.
 */
export function provisionFreshProductionContinuity(options: FreshContinuityProvisionOptions): FreshContinuityProvision {
  validateOptions(options);
  return provisionFreshProductionContinuityFromCanonicalAdmission(
    options,
    createCanonicalProductionAuthorityAdmission(options.runtimeCwd),
  );
}

/** @internal Locked callers must supply the pre-mutex canonical admission. */
export function provisionFreshProductionContinuityFromCanonicalAdmission(
  options: FreshContinuityProvisionOptions,
  admission: CanonicalProductionAuthorityAdmission,
): FreshContinuityProvision {
  validateOptions(options);
  const { runtimeCwd, authorityRootIdentity } = validateCanonicalAdmission(admission);
  inspectRuntimeAdmission(runtimeCwd);
  const authorityRoot = createFreshAuthorityRoot(runtimeCwd);

  // No cleanup: after atomic creation, any partial state is retained for inspection.
  inspectFreshAuthorityRoot(authorityRoot);
  let control: ProductionContinuityStore | undefined;
  try {
    control = openProductionStore(authorityRoot);
    const configuration = control.configuration();
    if (
      configuration.journalMode !== "wal" ||
      configuration.synchronous !== 2 ||
      configuration.busyTimeoutMs !== PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS
    )
      throw failure("production_store_not_admitted");
    const metadata = control.bootstrapFresh(bootstrapInput(options, authorityRootIdentity));
    const databaseFingerprint = fingerprintDatabase(authorityRoot);
    // The database's own sidecars are part of what the fresh path creates: WAL writes `-wal`/`-shm`
    // beside it, and they exist on a LIVE connection from the first write. The allowed set is
    // therefore derived from `DATABASE_NAME` rather than listed, so a mode that names its artifacts
    // differently does not have to be taught to this check.
    assertAuthorityRootContainsOnly(authorityRoot, databaseFamilyEntry);
    inspectRuntimeAdmission(runtimeCwd);
    writeFreshAuthorityMarker(authorityRoot, options, authorityRootIdentity, metadata.storeId);
    if (fingerprintDatabase(authorityRoot) !== databaseFingerprint)
      throw failure("production_store_changed_during_open");
    inspectRuntimeAdmission(runtimeCwd);
    assertKnownAuthorityRoot(authorityRoot, options, authorityRootIdentity);
    const reread = control.validateBootstrap(bootstrapInput(options, authorityRootIdentity));
    if (reread.storeId !== metadata.storeId) throw failure("production_store_changed_during_open");
    validateAuthorityMarker(authorityRoot, options, authorityRootIdentity, reread.storeId);
    return provision(
      control,
      runtimeCwd,
      authorityRoot,
      options.principal,
      authorityRootIdentity,
      reread,
      bootstrapInput(options, authorityRootIdentity),
    );
  } catch (error) {
    control?.close();
    throw provisionFailure(error);
  }
}

/** Opens only an exact, already-bootstrapped production authority directory. */
export function openKnownProductionContinuity(options: FreshContinuityProvisionOptions): FreshContinuityProvision {
  validateOptions(options);
  return openKnownProductionContinuityFromCanonicalAdmission(
    options,
    createCanonicalProductionAuthorityAdmission(options.runtimeCwd),
  );
}

/** @internal Locked callers must supply the pre-mutex canonical admission. */
export function openKnownProductionContinuityFromCanonicalAdmission(
  options: FreshContinuityProvisionOptions,
  admission: CanonicalProductionAuthorityAdmission,
): FreshContinuityProvision {
  validateOptions(options);
  const { runtimeCwd, authorityRootIdentity } = validateCanonicalAdmission(admission);
  inspectRuntimeAdmission(runtimeCwd);
  const authorityRoot = knownAuthorityRoot(runtimeCwd);
  assertKnownAuthorityRoot(authorityRoot, options, authorityRootIdentity);
  upgradeKnownAuthoritySchema(authorityRoot, runtimeCwd);
  let control: ProductionContinuityStore | undefined;
  try {
    control = openProductionStore(authorityRoot);
    const configuration = control.configuration();
    if (
      configuration.journalMode !== "wal" ||
      configuration.synchronous !== 2 ||
      configuration.busyTimeoutMs !== PRODUCTION_CONTINUITY_BUSY_TIMEOUT_MS
    )
      throw failure("production_store_not_admitted");
    const metadata = control.validateBootstrap(bootstrapInput(options, authorityRootIdentity));
    validateAuthorityMarker(authorityRoot, options, authorityRootIdentity, metadata.storeId);
    inspectRuntimeAdmission(runtimeCwd);
    assertKnownAuthorityRoot(authorityRoot, options, authorityRootIdentity);
    const reread = control.validateBootstrap(bootstrapInput(options, authorityRootIdentity));
    if (reread.storeId !== metadata.storeId) throw failure("production_store_changed_during_open");
    validateAuthorityMarker(authorityRoot, options, authorityRootIdentity, reread.storeId);
    return provision(
      control,
      runtimeCwd,
      authorityRoot,
      options.principal,
      authorityRootIdentity,
      reread,
      bootstrapInput(options, authorityRootIdentity),
    );
  } catch (error) {
    control?.close();
    throw provisionFailure(error);
  }
}

/** Which mount this Host performs: it provisions a new root, or opens the one already there. */
export type ProductionAuthorityMountMode = "provision" | "open";

/**
 * The record names the Host and the Desktop must spell identically: the Host reads all four, and
 * the Desktop writes the last two and reads the second. `@internal` so a gate can hold the two
 * sides together - a rename on one side is invisible to the compiler and fatal at launch.
 */
export const PRODUCTION_AUTHORITY_RECORD_NAMES = Object.freeze({
  authorityDirectory: AUTHORITY_DIRECTORY_NAME,
  authorityMarker: AUTHORITY_MARKER_NAME,
  deploymentIdentityRecord: DEPLOYMENT_IDENTITY_RECORD_NAME,
  firstRunStagingMarker: FIRST_RUN_STAGING_MARKER_NAME,
});

/**
 * The one decision between the two mounts above, taken from the durable records in the runtime
 * root and from nothing a caller says. Provisioning is the only mount that may DISCARD a leftover
 * root (`createFreshAuthorityRoot` -> `discardProvablyIncompleteAuthorityRoot`), so the criterion
 * is the physical completeness of the authority, never a claim about it:
 *
 * <list type="bullet">
 * <item>no authority position at all - provision. There is nothing to discard, and this is the
 * state a companion who has never played here leaves behind;</item>
 * <item>the completion marker is there - open. That marker is what publishes the authority: the
 * provision path writes it LAST, after the database it bootstrapped has been read back, so it is
 * the authority's own durability rather than a record of intent. Any leftover first-run staging
 * marker beside it is a spent intent, and the open path deletes nothing;</item>
 * <item>a root is there and unfinished - provision only when this installation's own records
 * attribute the leftover to a mint it staged. `deployment-first-run-staging.json` is that
 * attribution, and it is not enough alone: it is written BEFORE the identity record and the
 * identity record before the manifest (`FirstRunStaging`'s own write order), so a marker with no
 * identity record beside it records a mint that did not happen and cannot license a discard. The
 * launch that completes such a mint provisions the leftover itself. Without both records the root
 * is opened: the open path validates it strictly, refuses a broken one by name
 * (`production_authority_artifact_present`), and deletes nothing. That is also the state a
 * companion switch can leave by putting a parked root in the mount position, and refusing to
 * discard it is what keeps the park reversible.</item>
 * </list>
 *
 * It deliberately runs inside the caller's root-mutex lease, not before it: the root this answers
 * about is the root the very next statement mounts.
 */
export function decideProductionAuthorityMountMode(
  runtimeCwd: string,
  lstat: PathStatProbe = lstatSync,
): ProductionAuthorityMountMode {
  const root = authorityRoot(runtimeCwd);
  if (!isDirectory(root, lstat)) return "provision";
  if (isRegularFile(join(root, AUTHORITY_MARKER_NAME), lstat)) return "open";
  return isRegularFile(join(runtimeCwd, DEPLOYMENT_IDENTITY_RECORD_NAME), lstat) &&
    isRegularFile(join(runtimeCwd, FIRST_RUN_STAGING_MARKER_NAME), lstat)
    ? "provision"
    : "open";
}

function openProductionStore(authorityRoot: string): ProductionContinuityStore {
  try {
    return openProductionContinuityStore({ runtimeRoot: authorityRoot });
  } catch (error) {
    if (error instanceof Error && error.message === "unsupported_production_store_schema")
      throw failure("production_store_schema_invalid");
    // A schema refusal carries the version it is about, and the version is the one thing an operator has to
    // know: it says whether the root can be upgraded at all. Passing the name through is what keeps a
    // refused root readable instead of flattening it into `production_store_not_admitted`.
    if (error instanceof Error && error.message.startsWith("production_store_schema_")) throw failure(error.message);
    throw failure("production_store_not_admitted");
  }
}
function bootstrapInput(
  options: FreshContinuityProvisionOptions,
  authorityRootIdentity: string,
): ProductionBootstrapInput {
  return Object.freeze({
    principal: options.principal,
    bootstrapOperationId: options.bootstrapOperationId,
    authorityGeneration: options.authorityGeneration,
    authorityRootIdentity,
  });
}
function provisionFailure(error: unknown): FreshContinuityProvisionError {
  return error instanceof FreshContinuityProvisionError ? error : failure("production_store_schema_invalid");
}

function provision(
  control: ProductionContinuityStore,
  runtimeCwd: string,
  authorityRoot: string,
  principal: AuthenticatedContinuityPrincipal,
  authorityRootIdentity: string,
  metadata: Metadata,
  bootstrap: ProductionBootstrapInput,
): FreshContinuityProvision {
  const rawStore = control.bindBootstrapContext(
    Object.freeze({
      bootstrap,
      metadata: Object.freeze({ storeId: metadata.storeId, schemaVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION }),
    }),
  );
  let closing = false;
  let closed = false;
  const requireOpen = (): void => {
    if (closing || closed) throw failure("production_store_already_closed");
  };
  const store: ProductionContinuitySemanticStore = Object.freeze({
    claim(input) {
      requireOpen();
      return rawStore.claim(input);
    },
    register(input) {
      requireOpen();
      return rawStore.register(input);
    },
    verify(input, receipt) {
      requireOpen();
      return rawStore.verify(input, receipt);
    },
    select(input) {
      requireOpen();
      return rawStore.select(input);
    },
    readGameAdmission() {
      requireOpen();
      return rawStore.readGameAdmission();
    },
    readChatCatalog() {
      requireOpen();
      return rawStore.readChatCatalog();
    },
    registerChat(input) {
      requireOpen();
      return rawStore.registerChat(input);
    },
    verifyChatContent(input, receipt) {
      requireOpen();
      return rawStore.verifyChatContent(input, receipt);
    },
    selectChat(input) {
      requireOpen();
      return rawStore.selectChat(input);
    },
    recordChatSelectionIntent(input) {
      requireOpen();
      return rawStore.recordChatSelectionIntent(input);
    },
    clearChatSelectionIntent(input) {
      requireOpen();
      return rawStore.clearChatSelectionIntent(input);
    },
    prepareChatRuntime(input) {
      requireOpen();
      return rawStore.prepareChatRuntime(input);
    },
    commitChatRuntime(input) {
      requireOpen();
      return rawStore.commitChatRuntime(input);
    },
    prepareChatRuntimeTeardown(input) {
      requireOpen();
      return rawStore.prepareChatRuntimeTeardown(input);
    },
    commitChatRuntimeTeardown(input) {
      requireOpen();
      return rawStore.commitChatRuntimeTeardown(input);
    },
    failChatRuntimeTeardown(input) {
      requireOpen();
      return rawStore.failChatRuntimeTeardown(input);
    },
    recoverChatRuntimeTeardown(input) {
      requireOpen();
      return rawStore.recoverChatRuntimeTeardown(input);
    },
    failChatRuntime(input) {
      requireOpen();
      return rawStore.failChatRuntime(input);
    },
    recoverChatRuntime(input) {
      requireOpen();
      return rawStore.recoverChatRuntime(input);
    },
    readPendingChatRuntimeRecoveryTarget() {
      requireOpen();
      return rawStore.readPendingChatRuntimeRecoveryTarget();
    },
    resume(holderBindingDigest) {
      requireOpen();
      return rawStore.resume(holderBindingDigest);
    },
    quarantineAfterAbandonedMutex() {
      requireOpen();
      rawStore.quarantineAfterAbandonedMutex();
    },
    readQuarantine() {
      requireOpen();
      return rawStore.readQuarantine();
    },
    prepareGame(input) {
      requireOpen();
      return rawStore.prepareGame(input);
    },
    commitGameTerminal(input) {
      requireOpen();
      return rawStore.commitGameTerminal(input);
    },
    failGame(input) {
      requireOpen();
      return rawStore.failGame(input);
    },
    recoverGame(input) {
      requireOpen();
      return rawStore.recoverGame(input);
    },
    readGameRecoveryTarget(input) {
      requireOpen();
      return rawStore.readGameRecoveryTarget(input);
    },
    readPendingGameRecoveryTarget() {
      requireOpen();
      return rawStore.readPendingGameRecoveryTarget();
    },
    readGameOperation(input) {
      requireOpen();
      return rawStore.readGameOperation(input);
    },
    createGameSessionMetadata(input) {
      requireOpen();
      return rawStore.createGameSessionMetadata(input);
    },
    completeGameSessionBinding(input) {
      requireOpen();
      return rawStore.completeGameSessionBinding(input);
    },
    failGameSessionCreation(input) {
      requireOpen();
      return rawStore.failGameSessionCreation(input);
    },
    readGameSessionMetadata(input) {
      requireOpen();
      return rawStore.readGameSessionMetadata(input);
    },
    listResumableGameSessions() {
      requireOpen();
      return rawStore.listResumableGameSessions();
    },
    registerGameSessionWorldBinding(input) {
      requireOpen();
      return rawStore.registerGameSessionWorldBinding(input);
    },
    readGameSessionWorldBinding(input) {
      requireOpen();
      return rawStore.readGameSessionWorldBinding(input);
    },
    markGameSessionWorldBindingTerminal(input) {
      requireOpen();
      return rawStore.markGameSessionWorldBindingTerminal(input);
    },
    readGameSessionWorldBindingSlotHolder(input) {
      requireOpen();
      return rawStore.readGameSessionWorldBindingSlotHolder(input);
    },
    releaseGameSessionWorldBindingSlot(input) {
      requireOpen();
      return rawStore.releaseGameSessionWorldBindingSlot(input);
    },
  });
  return Object.freeze({
    store,
    runtimeCwd,
    storePath: join(authorityRoot, DATABASE_NAME),
    storeId: metadata.storeId,
    schemaVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
    principal: Object.freeze({ ...principal }),
    authority: "SEMANTIC" as const,
    bootstrapOperationId: bootstrap.bootstrapOperationId,
    authorityGeneration: bootstrap.authorityGeneration,
    authorityRootIdentity,
    close() {
      if (closed) throw failure("production_store_already_closed");
      // Synchronous control closure has no concurrent in-flight window. A
      // failed attempt remains close-only and is retried at this same stage.
      closing = true;
      control.close();
      closed = true;
    },
  });
}

type Metadata = Readonly<{ storeId: string }>;

function ensureRuntimeRoot(root: string): void {
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    throw failure("production_root_unreadable");
  }
}
function authorityRoot(root: string): string {
  return join(root, AUTHORITY_DIRECTORY_NAME);
}
function databasePath(root: string): string {
  return join(root, DATABASE_NAME);
}
/**
 * A digest of the authority's durable database state, which under WAL is the main file PLUS its
 * `-wal`. The main file alone is not enough and the difference is silent: MEASURED 2026-11-01, a
 * COMMITTED write under `journal_mode=WAL` leaves the main file byte-identical (12 392 bytes sitting
 * in `-wal`) while the same write under DELETE changes it. A fingerprint over the main file alone
 * would therefore report "unchanged" for exactly the case this check exists to catch.
 *
 * `-shm` is excluded on purpose: it is shared memory holding the reader/lock marks, not durable
 * state, and it changes on ordinary reads - hashing it would make an untouched store look modified.
 * The entry set is derived from the same predicate the authority-root checks use, so an artifact
 * SQLite adds for a future journal mode is covered without teaching this function its name.
 *
 * @internal Exported so a gate can drive this function against a real committed WAL write instead of
 * re-implementing the predicate it is asserting about.
 */
export function fingerprintDatabase(root: string): string {
  try {
    const hash = createHash("sha256");
    const durable = readdirSync(root)
      .filter((entry) => databaseFamilyEntry(entry) && !entry.endsWith("-shm"))
      .sort();
    for (const entry of durable) {
      const bytes = readFileSync(join(root, entry));
      hash.update(`${entry}:${String(bytes.length)}\n`);
      hash.update(bytes);
    }
    return hash.digest("hex");
  } catch {
    throw failure("production_store_not_admitted");
  }
}
function knownAuthorityRoot(runtimeCwd: string): string {
  const root = authorityRoot(runtimeCwd);
  if (!isDirectory(root)) throw failure("production_store_not_admitted");
  return root;
}
function createFreshAuthorityRoot(runtimeCwd: string): string {
  const root = authorityRoot(runtimeCwd);
  // A first run that died after the launcher minted the deployment identity leaves
  // behind the authority directory this same fresh path created and never finished.
  // The create below is non-recursive, so without this a leftover would refuse every
  // later launch with `production_authority_artifact_present` forever - one of the two
  // ways an interrupted first launch is unrecoverable.
  if (isDirectory(root)) discardProvablyIncompleteAuthorityRoot(root);
  try {
    mkdirSync(root);
  } catch {
    throw failure("production_authority_artifact_present");
  }
  if (!isDirectory(root)) throw failure("production_authority_artifact_present");
  return root;
}

/**
 * Discards a leftover authority directory, but only when the authority side can
 * substantiate that the first run never finished it: the completion marker the fresh
 * path writes LAST (`production-authority-marker.json`) is absent, and the directory
 * holds nothing the fresh path does not itself create before that marker - the
 * database and SQLite's own sidecars of it. An empty directory is the crash between
 * the directory's creation and the database's; the database alone is the crash before
 * the marker.
 *
 * Deleting the sidecars is lossless, and under WAL that is a different statement than it
 * was under the rollback journal, so it is spelled out. A `-journal` can never hold a
 * COMMITTED transaction - a commit removes it - so a leftover one is always an uncommitted
 * rollback. A `-wal` CAN hold committed transactions: MEASURED 2026-11-01, a fresh authority
 * mid-provision is a 4 KB main file beside a 239 KB `-wal` that holds the committed bootstrap
 * row, and closing the last connection is what moves it into the main file. So on a directory
 * with a `-wal`, what makes the discard lossless is the ABSENT MARKER and not the sidecar: the
 * marker is what publishes the authority, the fresh path writes it last, and a directory that
 * never reached it was never an authority anyone could open. This function does not checkpoint
 * to check that: the store is not open here (this runs before `openProductionContinuityStore`),
 * and a connection opened just to look would itself create `-wal`/`-shm` in the directory whose
 * contents it is deciding about.
 *
 * The proof is one-sided and cannot be made stronger, which is worth stating plainly:
 * an absent marker is exactly what "never finished" leaves, and an absent marker is
 * also what "the marker was removed afterwards" leaves, and nothing on disk tells the
 * two apart. What makes discarding safe is the caller's context rather than the proof:
 * this runs only for a `provision` mount, and `decideProductionAuthorityMountMode`
 * answers `provision` over a leftover only when this installation's own staging record
 * and identity record attribute it to a mint it staged. An `open` mount never reaches
 * this function and never deletes anything.
 */
function discardProvablyIncompleteAuthorityRoot(root: string): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    throw failure("production_authority_artifact_present");
  }
  if (entries.includes(AUTHORITY_MARKER_NAME) || entries.some((entry) => !databaseFamilyEntry(entry)))
    throw failure("production_authority_artifact_present");
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    throw failure("production_authority_artifact_present");
  }
  // The directory has to be gone: a non-recursive create over a directory that is
  // still there would silently be the old one.
  if (isDirectory(root)) throw failure("production_authority_artifact_present");
}
/** The database the fresh path creates before its completion marker, and SQLite's sidecars of it. */
function databaseFamilyEntry(entry: string): boolean {
  return entry === DATABASE_NAME || entry.startsWith(`${DATABASE_NAME}-`);
}

/** Checks shared runtime root on every fresh/open admission before SQLite opens. */
function inspectRuntimeAdmission(root: string): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    throw failure("production_root_unreadable");
  }
  for (const entry of entries) {
    if (entry === AUTHORITY_DIRECTORY_NAME) continue;
    // Unrelated profile/world/transcript data may coexist in the runtime root.
    // Only authority-named root artifacts and legacy authority artifacts block it.
    if (entry.toLowerCase() === DATABASE_NAME || entry.toLowerCase().startsWith(`${DATABASE_NAME}-`))
      throw failure("production_authority_artifact_present");
    if (LEGACY_ROOT_ARTIFACTS.has(entry) || entry === "surface-sessions")
      throw failure("legacy_authority_artifact_present");
  }
}
/** Before SQLite opens, a fresh authority directory must have no contents at all. */
function inspectFreshAuthorityRoot(root: string): void {
  if (!isDirectory(root)) throw failure("production_authority_root_changed");
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    throw failure("production_authority_root_unreadable");
  }
  if (entries.length !== 0) throw failure("production_authority_artifact_present");
}
/** Known roots allow only the SQLite files and reject all injected legacy/unknown artifacts. */
/** Validates authority-root shape before opening SQLite; store ID is bound after DB readback. */
function assertKnownAuthorityRoot(
  root: string,
  options: FreshContinuityProvisionOptions,
  authorityRootIdentity: string,
): void {
  if (!isDirectory(root)) throw failure("production_authority_root_changed");
  assertAuthorityRootContainsOnly(
    root,
    (entry) => databaseFamilyEntry(entry) || entry === AUTHORITY_MARKER_NAME || entry === AUTHORITY_MARKER_UPGRADE_NAME,
  );
  if (!isRegularFile(databasePath(root))) throw failure("production_store_not_admitted");
  validateAuthorityMarker(root, options, authorityRootIdentity);
}
function writeFreshAuthorityMarker(
  root: string,
  options: FreshContinuityProvisionOptions,
  authorityRootIdentity: string,
  storeId: string,
): void {
  const marker = JSON.stringify({
    version: 21,
    schemaVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
    bootstrapOperationId: options.bootstrapOperationId,
    authorityGeneration: options.authorityGeneration,
    authorityRootIdentity,
    continuityId: options.principal.continuityId,
    companionId: options.principal.companionId,
    playerId: options.principal.playerId,
    storeId,
  });
  try {
    writeFileSync(join(root, AUTHORITY_MARKER_NAME), marker, { encoding: "utf8", flag: "wx" });
  } catch {
    throw failure("production_authority_marker_write_failed");
  }
}
/**
 * The one write the Host performs on a root it did not mint: a store written by an older version of this
 * build is taken to this build's schema before any reader opens it.
 *
 * The order is the crash-safety argument. The store migration commits first, so the data is this build's
 * even if nothing else happens. The upgrade record is written next, so a launch that cannot publish the
 * fact about an upgrade does not leave the root claiming a version it no longer holds. The marker moves
 * last, and it is the authority transition: from then on the root reads as an ordinary current root.
 *
 * Every step is idempotent, so a crash between any two is finished by the next launch: a store already at
 * this build's version migrates nothing, and a marker still behind it is rewritten from the migration table.
 */
function upgradeKnownAuthoritySchema(root: string, runtimeCwd: string): void {
  const markerVersion = authorityMarkerSchemaVersion(root);
  const upgrade = migrateProductionContinuityStoreSchema({ runtimeRoot: root });
  if (upgrade === null && markerVersion === PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION) return;
  if (markerVersion !== PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION) {
    recordAuthorityUpgrade(runtimeCwd, markerVersion);
    writeAuthorityMarkerSchemaVersion(root);
  }
}
/**
 * Publishes the upgrade by name, where an operator looking at the root can read it: which version the root
 * came from, which one it holds now, and everything the step deleted. `drops` comes from the migration
 * table rather than from the call, so the record states the step's own contract even for the launch that
 * finds the store already migrated and only has to finish the marker.
 */
function recordAuthorityUpgrade(runtimeCwd: string, fromVersion: number): void {
  try {
    writeFileSync(
      join(runtimeCwd, AUTHORITY_UPGRADE_RECORD_NAME),
      JSON.stringify(
        Object.freeze({
          authority: "SEMANTIC",
          fromVersion,
          toVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
          drops: productionStoreSchemaDrops(fromVersion),
        }),
      ),
      { encoding: "utf8" },
    );
  } catch {
    throw failure("production_authority_upgrade_record_failed");
  }
}
function authorityMarkerSchemaVersion(root: string): number {
  const version = readAuthorityMarker(root).schemaVersion;
  if (typeof version !== "number" || !Number.isSafeInteger(version))
    throw failure("production_authority_artifact_present");
  return version;
}
/** Rewrites the one field the upgrade moved, and keeps every other field byte-identical. */
function writeAuthorityMarkerSchemaVersion(root: string): void {
  const marker = {
    ...readAuthorityMarker(root),
    schemaVersion: PRODUCTION_CONTINUITY_STORE_SCHEMA_VERSION,
  };
  const temporary = join(root, AUTHORITY_MARKER_UPGRADE_NAME);
  try {
    writeFileSync(temporary, JSON.stringify(marker), { encoding: "utf8" });
    renameSync(temporary, join(root, AUTHORITY_MARKER_NAME));
  } catch {
    throw failure("production_authority_marker_write_failed");
  }
}
function readAuthorityMarker(root: string): Record<string, unknown> {
  let value: unknown;
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(
      readBoundedRegularFile(join(root, AUTHORITY_MARKER_NAME), 4096),
    );
    rejectDuplicateJsonObjectKeys(source);
    value = JSON.parse(source);
  } catch {
    throw failure("production_authority_artifact_present");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw failure("production_authority_artifact_present");
  return value as Record<string, unknown>;
}
/**
 * Marker identity is valid only when it exactly matches the store ID verified
 * from both `store_meta` and the production bootstrap row in this opening flow.
 *
 * `schemaVersion` is the one field that is not exact: it records the version the root was MINTED at, and a
 * root minted by an older build is openable exactly when the migration table has a path from that version.
 * The population therefore comes from `productionStoreSchemaAdmission` - the same answer the store's own
 * open path and its coverage gate use - and never from a number written here.
 */
function validateAuthorityMarker(
  root: string,
  options: FreshContinuityProvisionOptions,
  authorityRootIdentity: string,
  expectedStoreId?: string,
): void {
  const marker = readAuthorityMarker(root),
    fields = [
      "version",
      "schemaVersion",
      "bootstrapOperationId",
      "authorityGeneration",
      "authorityRootIdentity",
      "continuityId",
      "companionId",
      "playerId",
      "storeId",
    ];
  // The version is answered first, and by name. A root minted at a version this build has no migration from
  // cannot be upgraded at all, so the one useful thing to say about it is which version it is - folding that
  // into `production_authority_artifact_present` would be a refusal an operator cannot act on.
  if (typeof marker.schemaVersion !== "number" || !Number.isSafeInteger(marker.schemaVersion))
    throw failure("production_authority_artifact_present");
  if (productionStoreSchemaAdmission(marker.schemaVersion).status === "unopenable")
    throw failure(`production_authority_schema_unopenable:${marker.schemaVersion}`);
  if (
    Object.keys(marker).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(marker, field)) ||
    marker.version !== 21 ||
    marker.bootstrapOperationId !== options.bootstrapOperationId ||
    marker.authorityGeneration !== options.authorityGeneration ||
    marker.authorityRootIdentity !== authorityRootIdentity ||
    marker.continuityId !== options.principal.continuityId ||
    marker.companionId !== options.principal.companionId ||
    marker.playerId !== options.principal.playerId ||
    typeof marker.storeId !== "string" ||
    !/^[0-9a-f-]{36}$/.test(marker.storeId) ||
    (expectedStoreId !== undefined && marker.storeId !== expectedStoreId)
  )
    throw failure("production_authority_artifact_present");
}
function assertAuthorityRootContainsOnly(root: string, allowed: (entry: string) => boolean): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    throw failure("production_authority_root_unreadable");
  }
  if (entries.some((entry) => !allowed(entry))) throw failure("production_authority_artifact_present");
}
function isDirectory(path: string, lstat: PathStatProbe = lstatSync): boolean {
  return classifyPath(path, lstat) === "directory";
}
function isRegularFile(path: string, lstat: PathStatProbe = lstatSync): boolean {
  return classifyPath(path, lstat) === "file";
}
type PathStat = Readonly<{ isDirectory(): boolean; isFile(): boolean }>;
type PathStatProbe = (path: string) => PathStat;
/**
 * Only ENOENT/ENOTDIR are absence. A permission or IO failure while inspecting the authority position
 * must fail closed by name, never read as "no authority here" (which would discard it as provision) or
 * "root present" (which would open a root whose completeness could not be checked).
 */
function classifyPath(path: string, lstat: PathStatProbe): "directory" | "file" | "other" | "absent" {
  let entry: PathStat;
  try {
    entry = lstat(path);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return "absent";
    throw failure("production_authority_root_unreadable");
  }
  if (entry.isDirectory()) return "directory";
  return entry.isFile() ? "file" : "other";
}

function validateOptions(options: FreshContinuityProvisionOptions): void {
  if (
    !options ||
    typeof options !== "object" ||
    typeof options.runtimeCwd !== "string" ||
    options.runtimeCwd.length === 0 ||
    !id(options.bootstrapOperationId) ||
    !principal(options.principal) ||
    !Number.isSafeInteger(options.authorityGeneration) ||
    options.authorityGeneration <= 0
  )
    throw failure("invalid_production_provision_options");
}
/** @internal The sole root canonicalization and identity derivation, before lock acquisition. */
export function createCanonicalProductionAuthorityAdmission(runtimeCwd: string): CanonicalProductionAuthorityAdmission {
  const lexicalRoot = resolve(runtimeCwd);
  ensureRuntimeRoot(lexicalRoot);
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(lexicalRoot);
  } catch {
    throw failure("production_root_unreadable");
  }
  const admission = Object.freeze({
    runtimeCwd: canonicalRoot,
    authorityRootIdentity: deriveAuthorityRootIdentityFromCanonicalRoot(canonicalRoot),
  });
  canonicalAdmissions.add(admission);
  canonicalAdmissionIdentities.set(admission, admission.authorityRootIdentity);
  return admission;
}
function validateCanonicalAdmission(value: unknown): CanonicalProductionAuthorityAdmission {
  if (
    !value ||
    typeof value !== "object" ||
    !canonicalAdmissions.has(value) ||
    !Object.isFrozen(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw failure("invalid_production_canonical_admission");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Object.getOwnPropertyNames(descriptors).length !== 2 ||
    !Object.hasOwn(descriptors, "runtimeCwd") ||
    !Object.hasOwn(descriptors, "authorityRootIdentity")
  )
    throw failure("invalid_production_canonical_admission");
  const root = descriptors.runtimeCwd,
    identity = descriptors.authorityRootIdentity;
  const expectedIdentity = canonicalAdmissionIdentities.get(value);
  if (
    !root ||
    !("value" in root) ||
    typeof root.value !== "string" ||
    resolve(root.value) !== root.value ||
    !identity ||
    !("value" in identity) ||
    typeof identity.value !== "string" ||
    !/^[a-f0-9]{64}$/.test(identity.value) ||
    expectedIdentity === undefined ||
    identity.value !== expectedIdentity
  )
    throw failure("invalid_production_canonical_admission");
  try {
    if (realpathSync(root.value) !== root.value) throw failure("invalid_production_canonical_admission");
  } catch (error) {
    if (error instanceof FreshContinuityProvisionError) throw error;
    throw failure("invalid_production_canonical_admission");
  }
  return Object.freeze({ runtimeCwd: root.value, authorityRootIdentity: expectedIdentity });
}
function deriveAuthorityRootIdentityFromCanonicalRoot(canonicalRoot: string): string {
  return createHash("sha256")
    .update(`GameBuddy semantic authority root v1\0${canonicalRoot}\0${AUTHORITY_DIRECTORY_NAME}`, "utf8")
    .digest("hex");
}
function sameNode(
  left: NonNullable<ReturnType<typeof lstatSync>>,
  right: NonNullable<ReturnType<typeof lstatSync>>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}
function readBoundedRegularFile(path: string, maximumBytes: number): Buffer {
  let descriptor: number | undefined;
  try {
    const before = lstatSync(path);
    // lstat, rather than fstat after following open, rejects symbolic links
    // and Windows reparse-point links even where their targets are valid files.
    if (!before.isFile() || before.isSymbolicLink()) throw new Error("marker_not_regular_directory_entry");
    descriptor = openSync(path, "r");
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || !sameNode(before, opened) || opened.size < 0 || opened.size > maximumBytes)
      throw new Error("marker_not_bounded_regular_file");
    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count <= 0) throw new Error("marker_short_read");
      offset += count;
    }
    const after = lstatSync(path);
    if (!after.isFile() || after.isSymbolicLink() || !sameNode(before, after) || !sameNode(opened, after))
      throw new Error("marker_directory_entry_changed");
    return bytes;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
/** Reject duplicate decoded JSON object keys before JSON.parse discards them. */
function rejectDuplicateJsonObjectKeys(source: string): void {
  let offset = 0;
  const whitespace = (): void => {
    while (offset < source.length && /\s/.test(source[offset]!)) offset++;
  };
  const string = (): string => {
    if (source[offset++] !== '"') throw new Error("invalid_json");
    let decoded = "";
    while (offset < source.length) {
      const character = source[offset++]!;
      if (character === '"') return decoded;
      if (character < " ") throw new Error("invalid_json");
      if (character !== "\\") {
        decoded += character;
        continue;
      }
      const escape = source[offset++];
      if (escape === '"' || escape === "\\" || escape === "/") decoded += escape;
      else if (escape === "b") decoded += "\b";
      else if (escape === "f") decoded += "\f";
      else if (escape === "n") decoded += "\n";
      else if (escape === "r") decoded += "\r";
      else if (escape === "t") decoded += "\t";
      else if (escape === "u") {
        const hex = source.slice(offset, offset + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("invalid_json");
        decoded += String.fromCharCode(Number.parseInt(hex, 16));
        offset += 4;
      } else throw new Error("invalid_json");
    }
    throw new Error("invalid_json");
  };
  const value = (): void => {
    whitespace();
    if (source[offset] === "{") {
      offset++;
      whitespace();
      const keys = new Set<string>();
      if (source[offset] === "}") {
        offset++;
        return;
      }
      for (;;) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new Error("duplicate_json_key");
        keys.add(key);
        whitespace();
        if (source[offset++] !== ":") throw new Error("invalid_json");
        value();
        whitespace();
        if (source[offset] === "}") {
          offset++;
          return;
        }
        if (source[offset++] !== ",") throw new Error("invalid_json");
      }
    }
    if (source[offset] === "[") {
      offset++;
      whitespace();
      if (source[offset] === "]") {
        offset++;
        return;
      }
      for (;;) {
        value();
        whitespace();
        if (source[offset] === "]") {
          offset++;
          return;
        }
        if (source[offset++] !== ",") throw new Error("invalid_json");
      }
    }
    if (source[offset] === '"') {
      string();
      return;
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(
      source.slice(offset),
    );
    if (!token) throw new Error("invalid_json");
    offset += token[0].length;
  };
  whitespace();
  value();
  whitespace();
  if (offset !== source.length) throw new Error("invalid_json");
}
function principal(value: unknown): value is AuthenticatedContinuityPrincipal {
  return (
    !!value &&
    typeof value === "object" &&
    id((value as AuthenticatedContinuityPrincipal).continuityId) &&
    id((value as AuthenticatedContinuityPrincipal).companionId) &&
    id((value as AuthenticatedContinuityPrincipal).playerId)
  );
}
function id(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function failure(code: string): FreshContinuityProvisionError {
  return new FreshContinuityProvisionError(code);
}
