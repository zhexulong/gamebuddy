import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createReclaimerCapability,
  type ReclaimerSessionEvent,
  type ReclaimerSessionPhase,
  type ReclaimerState,
  reclaimerState,
  type SpawnHelper,
  transitionReclaimerSession,
  type WindowsStaleLockReclaimerCapability,
} from "./internal.js";
import {
  matchesWindowsNativeHelperManifest,
  WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME,
  WINDOWS_NATIVE_HELPER_MANIFEST_FILE_NAME,
  WINDOWS_NATIVE_HELPER_ORIGIN_KIND,
  WINDOWS_NATIVE_HELPER_PAIR_DESTINATION,
} from "../windows-native-helper-manifest.js";

const modulePath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(modulePath), "..", "..");
const helperFileName = WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME;
const manifestFileName = WINDOWS_NATIVE_HELPER_MANIFEST_FILE_NAME;
const rid = "win-x64";
const timeoutMs = 5_000;
const cleanupTimeoutMs = 1_000; // policy-anchor: contracts/policy-bounds.v1.json cleanupTimeoutMs=1000
const outputLimitBytes = 64 * 1024;
/** Fixed artifact-relative pair destination of the selected Host-TCB production generation. */
const pairDestination = WINDOWS_NATIVE_HELPER_PAIR_DESTINATION;
const inventoryFileName = "production-inventory.json";
const inventorySchema = "gamebuddy-host-production-inventory/v4";
const inventoryOriginKind = WINDOWS_NATIVE_HELPER_ORIGIN_KIND;
const spawnArguments = ["reclaim-stale-lock"] as const;

export type WindowsStaleLockReclaimPolicy = "stale_malformed" | "stale_valid_dead";
export type WindowsStaleLockReclaimCategory =
  | "reclaimed"
  | "missing"
  | "kept_malformed_fresh"
  | "kept_valid_fresh"
  | "kept_policy_mismatch"
  | "kept_identity_changed"
  | "kept_path_replaced"
  | "kept_not_regular"
  | "indeterminate";
export type WindowsStaleLockReleaseCategory =
  | "released"
  | "missing"
  | "kept_token_mismatch"
  | "kept_not_regular"
  | "indeterminate";
export type WindowsStaleLockReclaimerRequest = Readonly<
  | {
      schemaVersion: 1;
      operation: "reclaim_stale_lock";
      policy: WindowsStaleLockReclaimPolicy;
      root: string;
      segments: readonly string[];
    }
  | { schemaVersion: 1; operation: "release_owned_lock"; token: string; root: string; segments: readonly string[] }
>;
export type { WindowsStaleLockReclaimerCapability } from "./internal.js";

const RECLAIM_CATEGORIES: ReadonlySet<string> = new Set([
  "reclaimed",
  "missing",
  "kept_malformed_fresh",
  "kept_valid_fresh",
  "kept_policy_mismatch",
  "kept_identity_changed",
  "kept_path_replaced",
  "kept_not_regular",
  "indeterminate",
]);
const RELEASE_CATEGORIES: ReadonlySet<string> = new Set([
  "released",
  "missing",
  "kept_token_mismatch",
  "kept_not_regular",
  "indeterminate",
]);
const KNOWN_RESULT_CATEGORIES: ReadonlySet<string> = new Set([...RECLAIM_CATEGORIES, ...RELEASE_CATEGORIES]);

/** Mints the build-only capability from the sole repository-relative helper pair. */
export async function createBuildWindowsStaleLockReclaimer(): Promise<WindowsStaleLockReclaimerCapability> {
  const pairRoot = resolve(repositoryRoot, "native-rs", "gamebuddy-win-helper", ".dist", rid);
  return await createFixedReclaimer(pairRoot, pairRoot, undefined);
}

/**
 * Mints the published-artifact capability from the sole fixed internal helper
 * pair of the selected Host-TCB production generation. The generation
 * inventory must declare the exact pair with the verified construction origin;
 * without that deployment binding the published capability is unavailable. The
 * capability captures no unchecked pathname: the complete pair is revalidated
 * immediately before every spawn. This does not claim isolation from a
 * malicious principal able to modify the Host deployment TCB after that check.
 */
export async function createPublishedWindowsStaleLockReclaimer(
  hostArtifactRoot: string,
): Promise<WindowsStaleLockReclaimerCapability> {
  if (!isAbsolute(hostArtifactRoot)) throw unavailable();
  if (process.platform !== "win32") return createReclaimerCapability({ executable: "", spawnHelper: unavailableSpawn });
  return await createFixedReclaimer(
    resolve(hostArtifactRoot, pairDestination),
    hostArtifactRoot,
    resolve(hostArtifactRoot, inventoryFileName),
  );
}

/**
 * Fixed default production policy. It accepts only the strictly verified helper
 * pair co-located with this emitted adapter's artifact root. Repository build
 * pairs are available exclusively through the explicit build/test minting API;
 * a missing or tampered published pair makes the caller fail closed.
 */
export async function requestWindowsStaleLockReclaimer(): Promise<WindowsStaleLockReclaimerCapability | undefined> {
  if (process.platform !== "win32" || process.arch !== "x64") return undefined;
  const published = await createPublishedWindowsStaleLockReclaimer(resolve(dirname(modulePath), "..")).catch(
    () => undefined,
  );
  return published;
}

/**
 * Invokes the fixed `reclaim_stale_lock` operation on one drive-rooted `.lock`
 * leaf through an opaque capability. The capability owns the helper path; this
 * function derives the frozen drive root plus literal safe relative segments
 * from the absolute lock path and sends the exact root/segments request.
 * Unsupported paths (relative, UNC, extended-length, device, wildcard, dot,
 * dot-dot, empty or reserved forms, non-`.lock` leaf) fail closed before any
 * helper spawn.
 */
export async function reclaimStaleLock(
  capability: WindowsStaleLockReclaimerCapability,
  absolutePath: string,
  policy: WindowsStaleLockReclaimPolicy,
): Promise<WindowsStaleLockReclaimCategory> {
  const { root, segments } = deriveRootAndSegments(absolutePath);
  const state = reclaimerState(capability);
  if (state === undefined || (process.platform !== "win32" && state.reclaimOnNonWindows !== true)) throw unavailable();
  const category = await runOperation(state, {
    schemaVersion: 1,
    operation: "reclaim_stale_lock",
    policy,
    root,
    segments,
  });
  if (!RECLAIM_CATEGORIES.has(category)) throw unavailable();
  return category as WindowsStaleLockReclaimCategory;
}

/**
 * Invokes the fixed `release_owned_lock` operation with the exact owning UUID
 * token. The helper deletes only the object whose bytes, read through its own
 * opened HANDLE, still prove that token. The same frozen root/segments
 * derivation and pre-spawn rejection apply.
 */
/**
 * Closes the helper process owned by one capability and waits for its bounded
 * termination. A capability with no process is already closed; a busy
 * capability refuses with `windows_stale_lock_reclaimer_unavailable:illegal_transition:busy:shutdown_requested`
 * rather than aborting an in-flight lock disposition. Tests that delete a
 * helper executable need this; an idle Host process exits without waiting on
 * an unreferenced helper.
 */
export async function closeWindowsStaleLockReclaimer(capability: WindowsStaleLockReclaimerCapability): Promise<void> {
  const state = reclaimerState(capability);
  if (state === undefined) return;
  await sessionFor(state).close();
}

export async function releaseOwnedLock(
  capability: WindowsStaleLockReclaimerCapability,
  absolutePath: string,
  token: string,
): Promise<WindowsStaleLockReleaseCategory> {
  const { root, segments } = deriveRootAndSegments(absolutePath);
  const state = reclaimerState(capability);
  if (state === undefined || (process.platform !== "win32" && state.reclaimOnNonWindows !== true)) throw unavailable();
  const category = await runOperation(state, {
    schemaVersion: 1,
    operation: "release_owned_lock",
    token,
    root,
    segments,
  });
  if (!RELEASE_CATEGORIES.has(category)) throw unavailable();
  return category as WindowsStaleLockReleaseCategory;
}

/** Complete canonical pair facts a minted capability revalidates before every spawn. */
type FixedPairFacts = Readonly<{
  root: string;
  pairRoot: string;
  executable: string;
  manifest: string;
  sha256: string;
  inventoryPath: string | undefined;
}>;

/** Mints one capability over the canonical pair, capturing only facts that are
 * re-verified immediately before each spawn. The digest is derived from the
 * pair bytes at mint time; the same synchronous verification runs at spawn. */
async function createFixedReclaimer(
  pairRoot: string,
  root: string,
  inventoryPath: string | undefined,
): Promise<WindowsStaleLockReclaimerCapability> {
  if (process.platform !== "win32") return createReclaimerCapability({ executable: "", spawnHelper: unavailableSpawn });
  if (process.arch !== "x64") throw unavailable();
  const executable = resolve(pairRoot, helperFileName);
  const manifest = resolve(pairRoot, manifestFileName);
  const facts = verifyFixedPair({ root, pairRoot, executable, manifest, inventoryPath });
  return createReclaimerCapability({ executable, spawnHelper: verifiedSpawn(facts) });
}

/** Returns a spawn helper that fails closed unless the complete canonical pair
 * still holds immediately before the pathname spawn: physical non-reparse
 * ancestor identity, regular pair files, byte-exact canonical manifest, helper
 * digest, and (production) the generation inventory declaration. The Host-TCB
 * deployment boundary owns any residual check-to-spawn same-principal race. */
function verifiedSpawn(facts: FixedPairFacts): SpawnHelper {
  return (command, args) => {
    if (command !== facts.executable) throw unavailable();
    verifyFixedPair(facts);
    return productionSpawn(command, args);
  };
}

/**
 * The one authoritative pair check. With `sha256` absent it derives and
 * returns the canonical facts (mint); with `sha256` present it revalidates
 * the complete pair (spawn). Every existing ancestor from `root` through the
 * pair directory and both pair files must be a regular non-reparse object
 * whose physical identity equals its canonical path; the manifest must
 * byte-exactly match the canonical manifest of the current helper digest; and
 * the production inventory must still declare the exact verified pair. Any
 * missing, changed, linked, reparse, or ambiguous object fails closed. A known
 * regression aside left beside the pair is refused by name rather than as an
 * unexplained absence.
 */
function verifyFixedPair(
  input: Readonly<{
    root: string;
    pairRoot: string;
    executable: string;
    manifest: string;
    sha256?: string;
    inventoryPath: string | undefined;
  }>,
): FixedPairFacts {
  const asides = asidesBesidePair(input.pairRoot);
  if (asides.length > 0) {
    throw new Error(
      `${unavailable().message}: an interrupted regression run left ${asides.join(", ")} beside the helper pair - remove them or run \`node scripts/build-windows-native-helper-rs.mjs\` to rebuild the pair`,
    );
  }
  verifyDirectoryChainSync(input.root, input.pairRoot);
  verifyRegularSync(input.executable);
  verifyRegularSync(input.manifest);
  const manifest = readBytesSync(input.manifest);
  const binary = readBytesSync(input.executable);
  const sha256 = createHash("sha256").update(binary).digest("hex");
  if (input.sha256 !== undefined && sha256 !== input.sha256) throw unavailable();
  if (
    !matchesWindowsNativeHelperManifest(manifest, {
      sha256,
      sizeBytes: binary.length,
      requiredCommand: spawnArguments[0],
    })
  )
    throw unavailable();
  if (input.inventoryPath !== undefined) {
    verifyRegularSync(input.inventoryPath);
    verifyInventorySync(readBytesSync(input.inventoryPath), sha256, manifest);
  }
  return Object.freeze({
    root: input.root,
    pairRoot: input.pairRoot,
    executable: input.executable,
    manifest: input.manifest,
    sha256,
    inventoryPath: input.inventoryPath,
  });
}

/**
 * The repository's regression tests move the fixed output root into a
 * `.build-test-*-aside` directory beside it under `native-rs/gamebuddy-win-helper/.dist`. A
 * killed or failed run leaves one behind with the output root moved away, so every compiled test
 * dies at import with the plain, unexplained refusal; naming the leftover is the whole fix.
 */
const asideDirectoryPattern = /^\.build-test-[a-z-]+-aside$/u;

function asidesBesidePair(pairRoot: string): readonly string[] {
  let entries: string[];
  try {
    entries = readdirSync(dirname(pairRoot));
  } catch {
    return [];
  }
  return entries.filter((entry) => asideDirectoryPattern.test(entry)).sort();
}

/** Walks every existing ancestor from `root` through `target`, requiring each
 * to be a real non-reparse directory whose physical identity equals its
 * canonical path. A lexical `relative()` containment check alone is not
 * sufficient; this physical walk is the provenance proof. */
function verifyDirectoryChainSync(root: string, target: string): void {
  verifyDirectorySync(root);
  const remainder = relative(root, target);
  if (remainder === "") return;
  if (remainder === ".." || remainder.startsWith(`..${sep}`) || isAbsolute(remainder)) throw unavailable();
  let cursor = root;
  for (const item of remainder.split(sep)) {
    cursor = resolve(cursor, item);
    verifyDirectorySync(cursor);
  }
}

function verifyDirectorySync(path: string): void {
  const state = safeLstatSync(path);
  if (state === undefined || !state.isDirectory() || state.isSymbolicLink()) throw unavailable();
  verifyPhysicalIdentitySync(path);
}

function verifyRegularSync(path: string): void {
  const state = safeLstatSync(path);
  if (state === undefined || !state.isFile() || state.isSymbolicLink()) throw unavailable();
  verifyPhysicalIdentitySync(path);
}

function verifyPhysicalIdentitySync(path: string): void {
  let physical: string;
  try {
    physical = realpathSync(path);
  } catch {
    throw unavailable();
  }
  if (!samePhysicalPath(path, physical)) throw unavailable();
}

function safeLstatSync(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function readBytesSync(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    throw unavailable();
  }
}

function samePhysicalPath(left: string, right: string): boolean {
  const a = resolve(left).replaceAll("\\", "/");
  const b = resolve(right).replaceAll("\\", "/");
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The generation inventory binds this pair to the selected Host-TCB
 * deployment generation and its verified construction origin. Missing,
 * replaced, or unproven inventory fails closed; it is not an ACL ownership
 * proof or a handle-bound executable launch primitive. */
function verifyInventorySync(raw: Buffer, helperSha256: string, manifestBytes: Buffer): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw unavailable();
  }
  if (!isRecord(parsed) || parsed.schema !== inventorySchema || !Array.isArray(parsed.entries)) throw unavailable();
  const helperMatches = parsed.entries.filter((entry) =>
    isVerifiedPairEntry(entry, `${pairDestination}/${helperFileName}`, helperSha256),
  );
  const manifestMatches = parsed.entries.filter((entry) =>
    isVerifiedPairEntry(entry, `${pairDestination}/${manifestFileName}`, helperSha256),
  );
  if (helperMatches.length !== 1 || manifestMatches.length !== 1) throw unavailable();
  if (helperMatches[0]!.sha256 !== helperSha256) throw unavailable();
  if (manifestMatches[0]!.sha256 !== createHash("sha256").update(manifestBytes).digest("hex")) throw unavailable();
}

type InventoryEntry = Readonly<Record<string, unknown>>;

function isVerifiedPairEntry(entry: unknown, path: string, helperSha256: string): entry is InventoryEntry {
  return (
    isRecord(entry) &&
    entry.path === path &&
    entry.type === "file" &&
    typeof entry.sha256 === "string" &&
    isVerifiedPairOrigin(entry.origin, helperSha256)
  );
}

function isVerifiedPairOrigin(origin: unknown, helperSha256: string): boolean {
  return (
    isRecord(origin) &&
    origin.kind === inventoryOriginKind &&
    origin.destination === pairDestination &&
    origin.helper === helperFileName &&
    origin.manifest === manifestFileName &&
    origin.helperSha256 === helperSha256
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const operationTails = new WeakMap<ReclaimerState, Promise<void>>();
const sessions = new WeakMap<ReclaimerState, ReclaimerSession>();

type PendingReclaimerOperation = Readonly<{
  resolve: (category: string) => void;
  reject: (error: Error) => void;
}>;

type ReclaimerSessionState =
  | Readonly<{ phase: "absent" }>
  | Readonly<{ phase: "ready"; child: ChildProcess }>
  | Readonly<{
      phase: "busy";
      child: ChildProcess;
      pending: PendingReclaimerOperation;
      timer: ReturnType<typeof setTimeout>;
    }>
  | Readonly<{
      phase: "terminating";
      child: ChildProcess;
      pending: PendingReclaimerOperation | undefined;
      failure: Error;
      timer: ReturnType<typeof setTimeout>;
    }>;

type ChildBinding = Readonly<{
  onStdoutData: (chunk: Buffer | string) => void;
  onStdoutError: () => void;
  onStderrData: (chunk: Buffer | string) => void;
  onStderrError: () => void;
  onError: () => void;
  onClose: (code: number | null, signal: NodeJS.Signals | null) => void;
  onStdinError: () => void;
}>;

function setChildReferenced(child: ChildProcess, referenced: boolean): void {
  const action = referenced ? "ref" : "unref";
  for (const handle of [child, child.stdin, child.stdout, child.stderr]) {
    const method = (handle as unknown as Record<string, unknown> | undefined)?.[action];
    if (typeof method === "function") (method as () => void).call(handle);
  }
}

function sessionUnavailable(detail?: string): Error {
  return new Error(
    detail === undefined
      ? "windows_stale_lock_reclaimer_unavailable"
      : `windows_stale_lock_reclaimer_unavailable:${detail}`,
  );
}

function illegalTransitionError(from: ReclaimerSessionPhase, event: ReclaimerSessionEvent): Error {
  return sessionUnavailable(`illegal_transition:${from}:${event}`);
}

/**
 * One capability owns at most one verified helper process. The process serves
 * sequential newline-delimited requests until it exits or a bounded failure
 * kills it; its explicit phase union (see transitionReclaimerSession) is the
 * single authority for ownership, reference counting, timers and pending work.
 *
 * A ready process is unreferenced so an idle Host can exit without waiting on
 * it; a busy process is referenced so an in-flight operation keeps the process
 * alive. No next request starts until a terminating process is gone.
 */
class ReclaimerSession {
  #state: ReclaimerSessionState = { phase: "absent" };
  readonly #reclaimer: ReclaimerState;
  readonly #bindings = new WeakMap<ChildProcess, ChildBinding>();
  #output: Buffer = Buffer.alloc(0);
  #waiters: Array<() => void> = [];

  constructor(reclaimer: ReclaimerState) {
    this.#reclaimer = reclaimer;
  }

  async execute(request: WindowsStaleLockReclaimerRequest): Promise<string> {
    if (this.#state.phase === "terminating") await this.#whenAbsent();
    return await new Promise<string>((resolve, reject) => {
      this.#begin(request, { resolve, reject });
    });
  }

  async close(): Promise<void> {
    const current = this.#state;
    if (current.phase === "absent") return;
    if (current.phase === "terminating") {
      await this.#whenAbsent();
      return;
    }
    const next = transitionReclaimerSession(current.phase, "shutdown_requested");
    if (next !== "terminating" || current.phase !== "ready") {
      throw illegalTransitionError(current.phase, "shutdown_requested");
    }
    const settled = this.#whenAbsent();
    this.#enterTerminating(current.child, undefined, sessionUnavailable("session_closed"), undefined);
    await settled;
  }

  #whenAbsent(): Promise<void> {
    return new Promise<void>((resolve) => this.#waiters.push(resolve));
  }

  #begin(request: WindowsStaleLockReclaimerRequest, pending: PendingReclaimerOperation): void {
    const current = this.#state;
    let child: ChildProcess;
    if (current.phase === "absent") {
      let spawned: ChildProcess;
      try {
        spawned = this.#reclaimer.spawnHelper(this.#reclaimer.executable, [...spawnArguments]);
      } catch {
        pending.reject(sessionUnavailable());
        return;
      }
      if (spawned === undefined || spawned === null || typeof spawned.once !== "function") {
        pending.reject(sessionUnavailable());
        return;
      }
      child = spawned;
    } else if (current.phase === "ready") {
      child = current.child;
    } else {
      pending.reject(illegalTransitionError(current.phase, "operation_requested"));
      return;
    }
    const next = transitionReclaimerSession(current.phase, "operation_requested");
    if (next !== "busy") {
      if (current.phase === "absent") this.#detach(child);
      pending.reject(illegalTransitionError(current.phase, "operation_requested"));
      return;
    }
    this.#output = Buffer.alloc(0);
    const timer = setTimeout(() => this.#onTimeout(child), timeoutMs);
    this.#state = { phase: "busy", child, pending, timer };
    if (current.phase === "absent") this.#attach(child);
    setChildReferenced(child, true);
    this.#writeRequest(child, request);
  }

  #writeRequest(child: ChildProcess, request: WindowsStaleLockReclaimerRequest): void {
    const serialized = Buffer.from(JSON.stringify(request), "utf8");
    if (serialized.length > outputLimitBytes) {
      this.#onChildFailure(child, "invalid_output", sessionUnavailable("request_too_large"));
      return;
    }
    try {
      if (child.stdin === null || child.stdin === undefined) throw new Error("missing_stdin");
      child.stdin.write(Buffer.concat([serialized, Buffer.from("\n", "utf8")]));
    } catch {
      this.#onChildFailure(child, "stdin_error", sessionUnavailable("request_write_failed"));
    }
  }

  #attach(child: ChildProcess): void {
    const binding: ChildBinding = {
      onStdoutData: (chunk) => this.#onStdoutData(child, chunk),
      onStdoutError: () => this.#onChildFailure(child, "child_error", sessionUnavailable("stdout_error")),
      onStderrData: (chunk) => {
        if ((Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)) > 0) {
          this.#onChildFailure(child, "invalid_output", sessionUnavailable("stderr_output"));
        }
      },
      onStderrError: () => this.#onChildFailure(child, "child_error", sessionUnavailable("stderr_error")),
      onError: () => this.#onChildFailure(child, "child_error", sessionUnavailable("helper_error")),
      onClose: (code, signal) => this.#onClose(child, code, signal),
      onStdinError: () => this.#onChildFailure(child, "stdin_error", sessionUnavailable("stdin_error")),
    };
    this.#bindings.set(child, binding);
    child.stdout?.on("data", binding.onStdoutData);
    child.stdout?.once("error", binding.onStdoutError);
    child.stderr?.on("data", binding.onStderrData);
    child.stderr?.once("error", binding.onStderrError);
    child.once("error", binding.onError);
    child.once("close", binding.onClose);
    child.stdin?.once("error", binding.onStdinError);
  }

  #detach(child: ChildProcess): void {
    const binding = this.#bindings.get(child);
    setChildReferenced(child, false);
    if (binding === undefined) return;
    this.#bindings.delete(child);
    child.stdout?.off("data", binding.onStdoutData);
    child.stdout?.off("error", binding.onStdoutError);
    child.stderr?.off("data", binding.onStderrData);
    child.stderr?.off("error", binding.onStderrError);
    child.off("error", binding.onError);
    child.off("close", binding.onClose);
    child.stdin?.off("error", binding.onStdinError);
  }

  #currentChild(): ChildProcess | undefined {
    const current = this.#state;
    return current.phase === "absent" ? undefined : current.child;
  }

  #onStdoutData(child: ChildProcess, chunk: Buffer | string): void {
    if (this.#currentChild() !== child) return;
    const state = this.#state;
    if (state.phase === "absent" || state.phase === "terminating") return;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (state.phase === "ready") {
      this.#onChildFailure(child, "invalid_output", sessionUnavailable("unsolicited_output"));
      return;
    }
    this.#output = Buffer.concat([this.#output, data]);
    const newline = this.#output.indexOf(0x0a);
    if (newline < 0) {
      if (this.#output.length > outputLimitBytes) {
        this.#onChildFailure(child, "invalid_output", sessionUnavailable("output_overflow"));
      }
      return;
    }
    if (newline > outputLimitBytes || this.#output.length !== newline + 1) {
      this.#onChildFailure(child, "invalid_output", sessionUnavailable("trailing_output"));
      return;
    }
    const category = parseResponseLine(this.#output.subarray(0, newline));
    if (category === undefined || !KNOWN_RESULT_CATEGORIES.has(category)) {
      this.#onChildFailure(child, "invalid_output", sessionUnavailable("malformed_response"));
      return;
    }
    clearTimeout(state.timer);
    this.#output = Buffer.alloc(0);
    this.#state = { phase: "ready", child };
    setChildReferenced(child, false);
    state.pending.resolve(category);
  }

  #onTimeout(child: ChildProcess): void {
    const state = this.#state;
    if (this.#currentChild() !== child || state.phase !== "busy") return;
    const next = transitionReclaimerSession(state.phase, "timeout");
    if (next !== "terminating") {
      this.#onChildFailure(child, "timeout", illegalTransitionError(state.phase, "timeout"));
      return;
    }
    this.#enterTerminating(child, state.pending, sessionUnavailable("operation_timeout"), state.timer);
  }

  #onChildFailure(child: ChildProcess, event: ReclaimerSessionEvent, failure: Error): void {
    if (this.#currentChild() !== child) return;
    const state = this.#state;
    if (state.phase === "absent" || state.phase === "terminating") return;
    const next = transitionReclaimerSession(state.phase, event);
    const pending = state.phase === "busy" ? state.pending : undefined;
    const timer = state.phase === "busy" ? state.timer : undefined;
    if (next === "terminating") {
      this.#enterTerminating(child, pending, failure, timer);
      return;
    }
    if (next === "absent") {
      this.#enterAbsent(child, pending, failure);
      return;
    }
    this.#enterTerminating(child, pending, illegalTransitionError(state.phase, event), timer);
  }

  #onClose(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.#currentChild() !== child) return;
    const state = this.#state;
    if (state.phase === "absent") return;
    const next = transitionReclaimerSession(state.phase, "child_close");
    if (next !== "absent") {
      const failure = illegalTransitionError(state.phase, "child_close");
      this.#enterTerminating(
        child,
        state.phase === "busy" ? state.pending : state.phase === "terminating" ? state.pending : undefined,
        failure,
        state.phase === "busy" ? state.timer : state.phase === "terminating" ? state.timer : undefined,
      );
      return;
    }
    if (state.phase === "terminating") {
      clearTimeout(state.timer);
      this.#enterAbsent(child, state.pending, state.failure);
      return;
    }
    if (state.phase === "busy") {
      clearTimeout(state.timer);
      this.#enterAbsent(
        child,
        state.pending,
        sessionUnavailable(`helper_exited:${code ?? "none"}:${signal ?? "none"}`),
      );
      return;
    }
    this.#enterAbsent(child, undefined, undefined);
  }

  #onCleanupDeadline(child: ChildProcess): void {
    if (this.#currentChild() !== child) return;
    const state = this.#state;
    if (state.phase !== "terminating") return;
    const next = transitionReclaimerSession(state.phase, "cleanup_deadline");
    if (next !== "absent") return;
    try {
      child.stdin?.destroy?.();
    } catch {}
    try {
      child.stdout?.destroy?.();
    } catch {}
    try {
      child.stderr?.destroy?.();
    } catch {}
    this.#enterAbsent(child, state.pending, state.failure);
  }

  #enterTerminating(
    child: ChildProcess,
    pending: PendingReclaimerOperation | undefined,
    failure: Error,
    previousTimer: ReturnType<typeof setTimeout> | undefined,
  ): void {
    if (previousTimer !== undefined) clearTimeout(previousTimer);
    if (this.#state.phase === "terminating") return;
    setChildReferenced(child, false);
    const timer = setTimeout(() => this.#onCleanupDeadline(child), cleanupTimeoutMs);
    this.#state = { phase: "terminating", child, pending, failure, timer };
    try {
      child.kill();
    } catch {
      // The cleanup deadline remains the bounded terminal fallback when the
      // child refuses to report close after a failed kill attempt.
    }
  }

  #enterAbsent(child: ChildProcess, pending: PendingReclaimerOperation | undefined, failure: Error | undefined): void {
    this.#detach(child);
    this.#output = Buffer.alloc(0);
    this.#state = { phase: "absent" };
    const waiters = this.#waiters.splice(0);
    for (const resolve of waiters) resolve();
    pending?.reject(failure ?? sessionUnavailable());
  }
}

async function runOperation(state: ReclaimerState, request: WindowsStaleLockReclaimerRequest): Promise<string> {
  const previous = operationTails.get(state);
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous === undefined ? current : previous.then(() => current);
  operationTails.set(state, tail);
  if (previous !== undefined) await previous;
  try {
    return await sessionFor(state).execute(request);
  } finally {
    release();
    if (operationTails.get(state) === tail) operationTails.delete(state);
  }
}

function sessionFor(state: ReclaimerState): ReclaimerSession {
  let session = sessions.get(state);
  if (session === undefined) {
    session = new ReclaimerSession(state);
    sessions.set(state, session);
  }
  return session;
}

function parseResponseLine(value: Buffer): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(value);
  } catch {
    return undefined;
  }
  const match = /^\{"schemaVersion":1,"result":"([a-z_]+)"\}$/.exec(text);
  return match === null ? undefined : match[1];
}

/**
 * Derives the frozen root/segments request tuple from one absolute lock path
 * and rejects every unsupported form before any helper spawn. On Windows only
 * an exact drive-rooted path (`C:\...` or `C:/...`) is admitted and root is
 * the canonical `X:\`; UNC, extended-length, device, drive-relative and every
 * other root form fail closed. On non-Windows only the test-only admission
 * (POSIX absolute path, root `/`) can reach this helper, with the same literal
 * safe segment rules.
 */
const WIN32_DRIVE_ROOT_PATTERN = /^([A-Za-z]:)[\\/]/;
const UNSAFE_SEGMENT_PATTERN = /[\\/:*?"<>|]/;
const RESERVED_SEGMENT_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
  "CONIN$",
  "CONOUT$",
]);

function deriveRootAndSegments(absolutePath: string): { root: string; segments: readonly string[] } {
  let root: string;
  let remainder: string;
  if (process.platform === "win32") {
    const match = WIN32_DRIVE_ROOT_PATTERN.exec(absolutePath);
    if (match === null) throw unavailable();
    root = `${match[1]}\\`;
    remainder = absolutePath.slice(match[0].length);
  } else {
    if (!absolutePath.startsWith("/")) throw unavailable();
    root = "/";
    remainder = absolutePath.slice(1);
  }
  const rawSegments = remainder.split(/[\\/]+/);
  if (rawSegments.length === 0 || rawSegments.some((segment) => !isSafeSegment(segment))) throw unavailable();
  const segments = Object.freeze(rawSegments);
  if (!segments[segments.length - 1]!.toLowerCase().endsWith(".lock")) throw unavailable();
  return { root, segments };
}

/** One literal safe component: non-empty, no dot/dot-dot, no separator,
 * wildcard, colon or reserved-device alias, and no trailing dot/space that
 * Windows would silently strip. Mirrors the native helper's frozen grammar. */
function isSafeSegment(segment: string): boolean {
  if (segment.length === 0 || segment === "." || segment === "..") return false;
  if (segment.includes("\0") || UNSAFE_SEGMENT_PATTERN.test(segment)) return false;
  if (segment.endsWith(" ") || segment.endsWith(".")) return false;
  const baseName = segment.split(".")[0]!;
  return !(baseName.length > 0 && RESERVED_SEGMENT_NAMES.has(baseName.toUpperCase()));
}

function productionSpawn(command: string, args: readonly string[]): ChildProcess {
  return spawn(command, [...args], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}
function unavailableSpawn(): ChildProcess {
  throw unavailable();
}
function unavailable(): Error {
  return new Error("windows_stale_lock_reclaimer_unavailable");
}
