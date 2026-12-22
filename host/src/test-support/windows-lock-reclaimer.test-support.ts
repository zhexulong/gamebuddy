import { lstat, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { bindWindowsStaleLockReclaimer, withPathLock } from "../path-lock.js";
import { createSimulatedHelperChild } from "../test-fixtures/simulated-helper-child.js";
import {
  createBuildWindowsStaleLockReclaimer,
  type WindowsStaleLockReclaimerCapability,
  type WindowsStaleLockReclaimerRequest,
} from "../windows-stale-lock-reclaimer/index.js";
import { createTestWindowsStaleLockReclaimer } from "../windows-stale-lock-reclaimer/index.test-support.js";
import { canonicalTestRoot } from "./canonical-test-root.test-support.js";

const IN_PROCESS_STALE_LOCK_MS = 5 * 60_000;
/** Mirrors the native helper's `MaximumOwnerBytes`; a larger owner file classifies as malformed. */
const MAXIMUM_OWNER_BYTES = 65_536;

const delay = (ms: number) => new Promise<void>((resolvePromise) => setTimeout(resolvePromise, ms));

type InProcessLockOwner = Readonly<{ token: string; pid: number; createdAtMs: number }>;
type InProcessOwnerClassification =
  | Readonly<{ kind: "valid"; owner: InProcessLockOwner; bytes: Buffer }>
  | Readonly<{ kind: "malformed" | "zero"; bytes: Buffer }>;
type InProcessLockObservation = Readonly<{
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  isRegularFile: boolean;
}>;

export type InProcessWindowsStaleLockReclaimerOptions = Readonly<{
  /**
   * Bounded retained-handle observation interval before a reclaim disposition. Suites that
   * exercise the window pass the interval they rely on; suites that only release their own
   * lock pay nothing for a window they never observe.
   */
  observationMs?: number;
  /** Deterministic hook between the first observation and the re-check, for leaf replacement cases. */
  beforeRecheck?: (request: WindowsStaleLockReclaimerRequest) => Promise<void> | void;
}>;

/**
 * Deterministic in-process reclaimer for tests whose subject is not the native helper itself.
 *
 * Binding the build capability spawns the 73 MB self-contained helper and re-hashes it
 * synchronously for every lock release; under the full compiled suite that cost can exceed the
 * helper timeout and a release fails closed with `windows_reclaimer_unavailable`. Tests that
 * only need the lock contract bind this capability instead, while the real helper remains
 * covered by path-lock.test.ts, the published-adapter cases in
 * windows-stale-lock-reclaimer/index.test.ts, and bindVerifiedWindowsLockReclaimerForTest.
 *
 * It mirrors the frozen helper protocol closely enough to exercise the Host lock policy end to
 * end: current-bytes classification, the selector's own evidence rule, a configurable
 * observation window, a final identity and owner re-check, and a delete only when everything
 * still proves the opened object. Real handle-bound evidence comes exclusively from the
 * emitted Windows live gate.
 */
export function createInProcessWindowsStaleLockReclaimerForTest(
  options: InProcessWindowsStaleLockReclaimerOptions = {},
): WindowsStaleLockReclaimerCapability {
  return createTestWindowsStaleLockReclaimer(() =>
    createSimulatedHelperChild(async (chunk) => {
      const request = JSON.parse(chunk.toString("utf8")) as WindowsStaleLockReclaimerRequest;
      const absolute = resolve(request.root, ...request.segments);
      return request.operation === "release_owned_lock"
        ? await releaseInProcessLock(absolute, request.token)
        : await reclaimInProcessLock(absolute, request, options);
    }),
  );
}

async function releaseInProcessLock(path: string, token: string): Promise<string> {
  let opened: InProcessLockObservation;
  try {
    opened = await observeInProcessLock(path);
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT" ? "missing" : "indeterminate";
  }
  if (!opened.isRegularFile) return "kept_not_regular";
  const bytes = await readInProcessOwnerBytes(path);
  if (bytes === "missing") return "missing";
  if (bytes === "unreadable") return "indeterminate";
  const classified = classifyInProcessOwner(bytes);
  if (classified.kind !== "valid" || classified.owner.token !== token) return "kept_token_mismatch";
  try {
    await rm(path, { force: true });
  } catch {
    return "indeterminate";
  }
  return "released";
}

async function reclaimInProcessLock(
  path: string,
  request: WindowsStaleLockReclaimerRequest,
  options: InProcessWindowsStaleLockReclaimerOptions,
): Promise<string> {
  let opened: InProcessLockObservation;
  try {
    opened = await observeInProcessLock(path);
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT" ? "missing" : "indeterminate";
  }
  if (!opened.isRegularFile) return "kept_not_regular";
  const bytes = await readInProcessOwnerBytes(path);
  if (bytes === "missing") return "missing";
  if (bytes === "unreadable") return "indeterminate";
  const classified = classifyInProcessOwner(bytes);
  const policy = request.operation === "reclaim_stale_lock" ? request.policy : undefined;
  if (policy === "stale_malformed") {
    if (classified.kind !== "malformed" && classified.kind !== "zero") return "kept_policy_mismatch";
    if (Date.now() - Number(opened.mtimeNs / 1_000_000n) < IN_PROCESS_STALE_LOCK_MS) return "kept_malformed_fresh";
  } else {
    if (classified.kind !== "valid") return "kept_policy_mismatch";
    if (inProcessPidAlive(classified.owner.pid)) return "kept_policy_mismatch";
  }
  if ((options.observationMs ?? 0) > 0) await delay(options.observationMs!);
  await options.beforeRecheck?.(request);
  let current: InProcessLockObservation;
  try {
    current = await observeInProcessLock(path);
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT" ? "kept_path_replaced" : "indeterminate";
  }
  if (!current.isRegularFile) return "kept_not_regular";
  if (!sameInProcessFacts(opened, current)) return "kept_identity_changed";
  const currentBytes = await readInProcessOwnerBytes(path);
  if (currentBytes === "missing") return "kept_path_replaced";
  if (currentBytes === "unreadable") return "indeterminate";
  if (!currentBytes.equals(classified.bytes)) return "kept_identity_changed";
  const currentOwner = classifyInProcessOwner(currentBytes);
  if (policy === "stale_valid_dead" && currentOwner.kind === "valid" && inProcessPidAlive(currentOwner.owner.pid)) {
    return "kept_policy_mismatch";
  }
  try {
    await rm(path, { force: true });
  } catch {
    return "indeterminate";
  }
  return "reclaimed";
}

async function observeInProcessLock(path: string): Promise<InProcessLockObservation> {
  const stat = await lstat(path, { bigint: true });
  return Object.freeze({
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
    isRegularFile: stat.isFile() && !stat.isSymbolicLink(),
  });
}

function sameInProcessFacts(left: InProcessLockObservation, right: InProcessLockObservation): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

async function readInProcessOwnerBytes(path: string): Promise<Buffer | "missing" | "unreadable"> {
  try {
    return await readFile(path);
  } catch (error) {
    return isNodeError(error) && error.code === "ENOENT" ? "missing" : "unreadable";
  }
}

function classifyInProcessOwner(bytes: Buffer): InProcessOwnerClassification {
  if (bytes.length === 0) return { kind: "zero", bytes };
  if (bytes.length > MAXIMUM_OWNER_BYTES) return { kind: "malformed", bytes };
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { kind: "malformed", bytes };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { kind: "malformed", bytes };
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const valid =
    keys.length === 3 &&
    keys.every((key) => key === "token" || key === "pid" || key === "createdAtMs") &&
    typeof record.token === "string" &&
    /^[0-9a-f-]{36}$/i.test(record.token) &&
    typeof record.pid === "number" &&
    Number.isSafeInteger(record.pid) &&
    typeof record.createdAtMs === "number" &&
    Number.isSafeInteger(record.createdAtMs);
  return valid
    ? {
        kind: "valid",
        bytes,
        owner: Object.freeze({
          token: record.token as string,
          pid: record.pid as number,
          createdAtMs: record.createdAtMs as number,
        }),
      }
    : { kind: "malformed", bytes };
}

function inProcessPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error) && error.code === "EPERM";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

/**
 * Binds the Windows stale-lock reclaimer every durable release in THIS process goes through, and proves the release
 * path works before anything else in the process depends on it.
 *
 * The defect it closes is one lie in two costumes: a suite's correctness depending on something outside it. A suite
 * that binds nothing leans on `host/scripts/compiled-test-bootstrap.mjs` having been handed to this process as
 * `--import`, so `node --test dist-test/<file>` on its own answers `windows_reclaimer_unavailable` from a release deep
 * inside a fixture instead of at the top; and a forked fixture worker leans on inheriting its parent's
 * `process.execArgv` the same way. Binding alone is not enough to catch either, because a bind whose capability
 * was minted but never exercised looks exactly like one that took effect until the first release happens - so a lock
 * is taken and released here through the same {@link withPathLock} the product's stores use.
 *
 * `setup` names the caller, so the failure reads as "this suite binds the Windows lock reclaimer it releases through,
 * and the release failed" rather than as a bare capability code from a helper.
 */
export async function bindVerifiedWindowsLockReclaimerForTest(setup: string): Promise<void> {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const root = await canonicalTestRoot("windows-lock-reclaimer-probe-");
  try {
    await withPathLock(join(root, "probe.json"), async () => undefined, { containmentRoot: root });
  } catch (error) {
    throw new Error(
      `${setup}: this suite binds the Windows lock reclaimer it releases through, and the release failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
