import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  matchesWindowsNativeHelperManifest,
  WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME,
  WINDOWS_NATIVE_HELPER_MANIFEST_FILE_NAME,
  WINDOWS_NATIVE_HELPER_PAIR_DESTINATION,
} from "../windows-native-helper-manifest.js";
import {
  createInspectorCapability,
  inspectorState,
  LEGACY_INSPECT_VERDICTS,
  type InspectorState,
  type LegacyInspectVerdict,
  type WindowsReparseInspectorCapability,
} from "./internal.js";

const modulePath = fileURLToPath(import.meta.url);
const hostRoot = resolve(dirname(modulePath), "..", "..");
const helperFileName = WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME;
const manifestFileName = WINDOWS_NATIVE_HELPER_MANIFEST_FILE_NAME;
const pairDestination = WINDOWS_NATIVE_HELPER_PAIR_DESTINATION;
const spawnArguments = ["reparse-inspector"] as const;
const legacyProtocolVersion = 1;
const strictIdentityProtocolVersion = 2;
const strictSecurityProtocolVersion = 3;
const rid = "win-x64";
const timeoutMs = 3_000;
const cleanupDrainTimeoutMs = 1_000;
const outputLimitBytes = 64 * 1024;
const maximumChainComponents = 513;
const strictWindowsDriveRoot = /^[A-Za-z]:\\$/;
const hex64 = /^[a-f0-9]{16}$/;
const hex128 = /^[a-f0-9]{32}$/;

export type { WindowsReparseInspectorCapability } from "./internal.js";

export type WindowsPathObjectIdentity = Readonly<{
  objectKind: "directory" | "regular_file";
  isReparsePoint: boolean;
  volumeIdentity: string;
  fileId: string;
}>;

export type WindowsPathSecurity = Readonly<
  WindowsPathObjectIdentity & {
    currentUserOwner: boolean;
  }
>;

/** Mints the build-only capability from the sole repository-relative helper pair. */
async function createBuildWindowsReparseInspector(): Promise<WindowsReparseInspectorCapability> {
  return await createFixedInspector(resolve(hostRoot, "native-rs", "gamebuddy-win-helper", ".dist", rid));
}

/**
 * The emitted browser-artifact policy may only request the repository-owned
 * build inspector through this narrow object; no capability or helper path is
 * exposed to its caller.
 */
export const BUILD_ARTIFACT_REPARSE_INSPECTION = Object.freeze({
  create: createBuildWindowsReparseInspector,
  assertNoReparse: assertNoWindowsReparse,
});

/** Mints the published-artifact capability from its sole fixed internal helper pair. */
export async function createPublishedWindowsReparseInspector(
  hostArtifactRoot: string,
): Promise<WindowsReparseInspectorCapability> {
  if (!isAbsolute(hostArtifactRoot)) throw unavailable();
  if (process.platform !== "win32") return createInspectorCapability({ executable: "", spawnHelper: unavailableSpawn });
  return await createFixedInspector(resolve(hostArtifactRoot, pairDestination));
}

/**
 * Preserves the shipped v1 reparse classification operation exactly, and refuses
 * with the verdict it measured: a path the helper reports as `missing` is a
 * statement about the path, not an inability to inspect it.
 */
export async function inspectWindowsReparse(
  capability: WindowsReparseInspectorCapability | undefined,
  absolutePath: string,
): Promise<"regular" | "reparse"> {
  if (!isAbsolute(absolutePath)) throw unavailable();
  const state = usableState(capability);
  const response = await invokeHelper(state, {
    schemaVersion: legacyProtocolVersion,
    operation: "inspect",
    path: absolutePath,
  });
  const verdict = LEGACY_INSPECT_VERDICTS.find((candidate) => response.equals(legacyVerdictResponse(candidate)));
  if (verdict === "regular" || verdict === "reparse") return verdict;
  if (verdict === "missing") throw new Error(`windows_reparse_inspection_path_missing: ${absolutePath}`);
  if (verdict === "indeterminate") throw unavailable();
  throw new Error(`windows_reparse_inspection_verdict_unrecognized: ${answeredText(response)}`);
}

/** Rejects paths the fixed inspector helper reports as reparse points. */
export async function assertNoWindowsReparse(
  capability: WindowsReparseInspectorCapability | undefined,
  absolutePath: string,
): Promise<void> {
  if ((await inspectWindowsReparse(capability, absolutePath)) === "reparse") {
    throw new Error(`windows_reparse_point_detected: ${absolutePath}`);
  }
}

/** Returns the strict handle-derived identity of one exact local-drive path object. */
export async function inspectWindowsPathIdentity(
  capability: WindowsReparseInspectorCapability | undefined,
  absolutePath: string,
): Promise<WindowsPathObjectIdentity> {
  assertStrictWindowsDrivePath(absolutePath);
  const state = usableState(capability);
  const response = await invokeHelper(state, {
    schemaVersion: strictIdentityProtocolVersion,
    operation: "inspect_identity_v2",
    path: absolutePath,
  });
  return parseIdentityResponse(response, "inspect_identity_v2");
}

/** Returns the exact no-follow object identity plus its current-process-user ownership verdict. */
export async function inspectWindowsPathSecurity(
  capability: WindowsReparseInspectorCapability | undefined,
  absolutePath: string,
): Promise<WindowsPathSecurity> {
  assertStrictWindowsDrivePath(absolutePath);
  const state = usableState(capability);
  const response = await invokeHelper(state, {
    schemaVersion: strictSecurityProtocolVersion,
    operation: "inspect_path_security_v3",
    path: absolutePath,
  });
  const parsed = parseStrictJson(response);
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== strictSecurityProtocolVersion ||
    parsed.operation !== "inspect_path_security_v3" ||
    parsed.status !== "ok"
  )
    throw unavailable();
  if (
    !exactKeys(parsed, [
      "schemaVersion",
      "operation",
      "status",
      "objectKind",
      "isReparsePoint",
      "currentUserOwner",
      "volumeIdentity",
      "fileId",
    ])
  )
    throw unavailable();
  if (typeof parsed.currentUserOwner !== "boolean") throw unavailable();
  return Object.freeze({
    ...parseIdentityObject({
      objectKind: parsed.objectKind,
      isReparsePoint: parsed.isReparsePoint,
      volumeIdentity: parsed.volumeIdentity,
      fileId: parsed.fileId,
    }),
    currentUserOwner: parsed.currentUserOwner,
  });
}

/** Returns root-to-leaf identities so a later authority can require every object non-reparse. */
export async function inspectWindowsPathIdentityChain(
  capability: WindowsReparseInspectorCapability | undefined,
  absolutePath: string,
): Promise<readonly WindowsPathObjectIdentity[]> {
  assertStrictWindowsDrivePath(absolutePath);
  const expectedCount = expectedChainComponentCount(absolutePath);
  if (expectedCount > maximumChainComponents) throw unavailable();
  const state = usableState(capability);
  const response = await invokeHelper(state, {
    schemaVersion: strictIdentityProtocolVersion,
    operation: "inspect_path_chain_v2",
    path: absolutePath,
  });
  const value = parseStrictJson(response);
  if (!isRecord(value) || !exactKeys(value, ["schemaVersion", "operation", "status", "components"]))
    throw unavailable();
  if (
    value.schemaVersion !== strictIdentityProtocolVersion ||
    value.operation !== "inspect_path_chain_v2" ||
    value.status !== "ok" ||
    !Array.isArray(value.components)
  )
    throw unavailable();
  if (
    value.components.length !== expectedCount ||
    value.components.length === 0 ||
    value.components.length > maximumChainComponents
  )
    throw unavailable();
  const components = value.components.map(parseIdentityObject);
  const leafVolumeIdentity = components.at(-1)?.volumeIdentity;
  if (
    leafVolumeIdentity === undefined ||
    components.some((component) => component.volumeIdentity !== leafVolumeIdentity)
  )
    throw unavailable();
  for (let index = 0; index < components.length - 1; index++) {
    if (components[index]?.objectKind !== "directory") throw unavailable();
  }
  return Object.freeze(components);
}

async function createFixedInspector(pairRoot: string): Promise<WindowsReparseInspectorCapability> {
  if (process.platform !== "win32") return createInspectorCapability({ executable: "", spawnHelper: unavailableSpawn });
  if (process.arch !== "x64") throw unavailable();
  const executable = resolve(pairRoot, helperFileName);
  const manifest = resolve(pairRoot, manifestFileName);
  if (!contained(pairRoot, executable) || !contained(pairRoot, manifest)) throw unavailable();
  const [binaryState, manifestState] = await Promise.all([
    lstat(executable).catch(() => undefined),
    lstat(manifest).catch(() => undefined),
  ]);
  if (
    !binaryState?.isFile() ||
    binaryState.isSymbolicLink() ||
    !manifestState?.isFile() ||
    manifestState.isSymbolicLink()
  )
    throw unavailable();
  let rawManifest: Buffer;
  let binary: Buffer;
  try {
    [rawManifest, binary] = await Promise.all([readFile(manifest), readFile(executable)]);
  } catch {
    throw unavailable();
  }
  const digest = createHash("sha256").update(binary).digest("hex");
  if (
    !matchesWindowsNativeHelperManifest(rawManifest, {
      sha256: digest,
      sizeBytes: binary.length,
      requiredCommand: spawnArguments[0],
    })
  )
    throw unavailable();
  return createInspectorCapability({ executable, spawnHelper: productionSpawn });
}

function usableState(capability: WindowsReparseInspectorCapability | undefined): InspectorState {
  const state = inspectorState(capability);
  if (state === undefined || (process.platform !== "win32" && state.inspectOnNonWindows !== true)) throw unavailable();
  return state;
}

async function invokeHelper(state: InspectorState, requestValue: object): Promise<Buffer> {
  const request = Buffer.from(JSON.stringify(requestValue), "utf8");
  if (request.length > outputLimitBytes) throw unavailable();
  return await new Promise<Buffer>((resolveInspection, rejectInspection) => {
    let child: ChildProcess;
    try {
      child = state.spawnHelper(state.executable, [...spawnArguments]);
    } catch {
      rejectInspection(unavailable());
      return;
    }

    const childStdout = child.stdout;
    const childStderr = child.stderr;
    const childStdin = child.stdin;
    let settled = false;
    let acceptingOutput = true;
    let outputBytes = 0;
    let terminalFailure: Error | undefined;
    let killAttempted = false;
    let killFailed = false;
    let killReturned = false;
    let closeDuringKill: Readonly<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let operationTimer: ReturnType<typeof setTimeout> | undefined;
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    const clearOperationTimer = () => {
      if (operationTimer === undefined) return;
      clearTimeout(operationTimer);
      operationTimer = undefined;
    };
    const clearCleanupTimer = () => {
      if (cleanupTimer === undefined) return;
      clearTimeout(cleanupTimer);
      cleanupTimer = undefined;
    };
    const stopAcceptingOutput = () => {
      if (!acceptingOutput) return;
      acceptingOutput = false;
      childStdout?.off("data", onStdoutData);
      childStdout?.off("error", onStdoutError);
      childStderr?.off("data", onStderrData);
      childStderr?.off("error", onStderrError);
    };
    const removeListeners = () => {
      stopAcceptingOutput();
      child.off("error", onChildError);
      child.off("close", onClose);
      childStdin?.off("error", onStdinError);
    };
    const finish = (value: Buffer | undefined, error: Error | undefined) => {
      if (settled) return;
      settled = true;
      clearOperationTimer();
      clearCleanupTimer();
      removeListeners();
      if (error !== undefined) rejectInspection(error);
      else resolveInspection(value!);
    };
    const finishClose = (code: number | null, signal: NodeJS.Signals | null) => {
      if (terminalFailure !== undefined) {
        finish(undefined, killFailed ? cleanupFailed() : terminalFailure);
        return;
      }
      if (code !== 0 || signal !== null || Buffer.concat(stderr).length !== 0) {
        finish(undefined, unavailable());
        return;
      }
      finish(Buffer.concat(stdout), undefined);
    };
    const beginTerminalFailure = (error: Error) => {
      if (settled || terminalFailure !== undefined) return;
      terminalFailure = error;
      clearOperationTimer();
      stopAcceptingOutput();
      cleanupTimer = setTimeout(() => finish(undefined, cleanupFailed()), cleanupDrainTimeoutMs);

      if (killAttempted) return;
      killAttempted = true;
      try {
        killFailed = !child.kill();
      } catch {
        killFailed = true;
      } finally {
        killReturned = true;
      }
      if (closeDuringKill !== undefined) {
        const close = closeDuringKill;
        closeDuringKill = undefined;
        finishClose(close.code, close.signal);
      }
    };
    function collect(target: Buffer[], chunk: Buffer): void {
      if (!acceptingOutput) return;
      outputBytes += chunk.length;
      if (outputBytes > outputLimitBytes) {
        beginTerminalFailure(unavailable());
        return;
      }
      target.push(Buffer.from(chunk));
    }
    function onStdoutData(chunk: Buffer): void {
      collect(stdout, chunk);
    }
    function onStderrData(chunk: Buffer): void {
      collect(stderr, chunk);
    }
    function onStdoutError(): void {
      beginTerminalFailure(unavailable());
    }
    function onStderrError(): void {
      beginTerminalFailure(unavailable());
    }
    function onChildError(): void {
      beginTerminalFailure(unavailable());
    }
    function onStdinError(): void {
      beginTerminalFailure(unavailable());
    }
    function onClose(code: number | null, signal: NodeJS.Signals | null): void {
      if (settled) return;
      if (killAttempted && !killReturned) {
        closeDuringKill = { code, signal };
        return;
      }
      finishClose(code, signal);
    }

    childStdout?.on("data", onStdoutData);
    childStdout?.once("error", onStdoutError);
    childStderr?.on("data", onStderrData);
    childStderr?.once("error", onStderrError);
    child.once("error", onChildError);
    child.once("close", onClose);
    childStdin?.once("error", onStdinError);
    operationTimer = setTimeout(() => beginTerminalFailure(unavailable()), timeoutMs);
    try {
      childStdin?.end(request);
    } catch {
      beginTerminalFailure(unavailable());
    }
  });
}

function parseIdentityResponse(value: Buffer, operation: "inspect_identity_v2"): WindowsPathObjectIdentity {
  const parsed = parseStrictJson(value);
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== strictIdentityProtocolVersion ||
    parsed.operation !== operation ||
    parsed.status !== "ok"
  )
    throw unavailable();
  if (
    !exactKeys(parsed, [
      "schemaVersion",
      "operation",
      "status",
      "objectKind",
      "isReparsePoint",
      "volumeIdentity",
      "fileId",
    ])
  )
    throw unavailable();
  return parseIdentityObject({
    objectKind: parsed.objectKind,
    isReparsePoint: parsed.isReparsePoint,
    volumeIdentity: parsed.volumeIdentity,
    fileId: parsed.fileId,
  });
}

function parseIdentityObject(value: unknown): WindowsPathObjectIdentity {
  if (!isRecord(value) || !exactKeys(value, ["objectKind", "isReparsePoint", "volumeIdentity", "fileId"]))
    throw unavailable();
  if (
    (value.objectKind !== "directory" && value.objectKind !== "regular_file") ||
    typeof value.isReparsePoint !== "boolean"
  )
    throw unavailable();
  if (
    typeof value.volumeIdentity !== "string" ||
    !hex64.test(value.volumeIdentity) ||
    typeof value.fileId !== "string" ||
    !hex128.test(value.fileId)
  )
    throw unavailable();
  return Object.freeze({
    objectKind: value.objectKind,
    isReparsePoint: value.isReparsePoint,
    volumeIdentity: value.volumeIdentity,
    fileId: value.fileId,
  });
}

function parseStrictJson(value: Buffer): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
  } catch {
    throw unavailable();
  }
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n") || text.includes("\r") || text.charCodeAt(0) === 0xfeff)
    throw unavailable();
  const json = text.slice(0, -1);
  try {
    const parsed = JSON.parse(json) as unknown;
    if (JSON.stringify(parsed) !== json) throw unavailable();
    return parsed;
  } catch {
    throw unavailable();
  }
}

/** The exact bytes the helper answers for one verdict of its legacy protocol. */
function legacyVerdictResponse(verdict: LegacyInspectVerdict): Buffer {
  return Buffer.from(`{"schemaVersion":1,"result":"${verdict}"}\n`, "utf8");
}

/** Keeps an answer the vocabulary does not name readable and one line long. */
function answeredText(response: Buffer): string {
  return JSON.stringify(response.toString("utf8").slice(0, 200));
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertStrictWindowsDrivePath(value: string): void {
  if (process.platform !== "win32") throw unavailable();
  if (value.length === 0 || value.length > 32 * 1024 || !/^[A-Za-z]:\\/.test(value) || value.startsWith("\\\\"))
    throw unavailable();
  if (strictWindowsDriveRoot.test(value)) return;
  const components = value.slice(3).split("\\");
  if (components.length === 0 || components.length > maximumChainComponents - 1) throw unavailable();
  for (const component of components) {
    if (component.length === 0 || component === "." || component === ".." || /[\\/:*?<>"\u0000]/.test(component))
      throw unavailable();
  }
}

function expectedChainComponentCount(path: string): number {
  if (strictWindowsDriveRoot.test(path)) return 1;
  return path.slice(3).split("\\").length + 1;
}

function productionSpawn(command: string, args: readonly string[]): ChildProcess {
  // Absolute Windows child paths can exceed MAX_PATH in deep fixtures;
  // CreateProcessW rejects them with ENOENT. Prefix with the extended-length
  // marker so Node can spawn the helper.
  const marker = String.fromCharCode(92, 92, 63, 92);
  const extended =
    process.platform === "win32" && isAbsolute(command) && command.length >= 240 && !command.startsWith(marker)
      ? marker + command
      : command;
  return spawn(extended, [...args], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}

function unavailableSpawn(): ChildProcess {
  throw unavailable();
}

function contained(root: string, value: string): boolean {
  const remainder = relative(root, value);
  return remainder !== "" && remainder !== ".." && !remainder.startsWith(`..${sep}`);
}

function unavailable(): Error {
  return new Error("windows_reparse_inspection_unavailable");
}

function cleanupFailed(): Error {
  return new Error("windows_reparse_inspection_cleanup_failed");
}
