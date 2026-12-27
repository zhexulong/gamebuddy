import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrictJson } from "./strict-json-reader.js";

export const WINDOWS_NATIVE_HELPER_SCHEMA = "gamebuddy-win-helper/v1";
export const WINDOWS_NATIVE_HELPER_DEFAULT_TIMEOUT_MS = 10_000;

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_U32 = 0xffff_ffff;
const MAX_U16 = 0xffff;
const MAX_U64 = 18_446_744_073_709_551_615n;

const HELPER_ERROR_CODES = [
  "access_denied",
  "com_init_failed",
  "creation_time_mismatch",
  "dialog_create_failed",
  "dialog_failed",
  "dialog_initial_failed",
  "dialog_options_failed",
  "dialog_title_failed",
  "image_mismatch",
  "invalid_arguments",
  "invalid_selection",
  "job_assign_failed",
  "job_create_failed",
  "job_limit_failed",
  "lock_probe_failed",
  "not_directory",
  "open_process_failed",
  "owner_mismatch",
  "path_error",
  "path_not_found",
  "pid_not_found",
  "process_error",
  "process_exit_code_failed",
  "process_start_failed",
  "process_wait_failed",
  "reparse_point",
  "reparse_query_failed",
  "resume_failed",
  "security_error",
  "selection_failed",
  "sid_mismatch",
  "stdio_handle_missing",
  "stdio_inherit_failed",
  "tcp_table_failed",
  "unknown_command",
] as const;

const CLIENT_ERROR_CODES = [
  "invalid_helper_path",
  "helper_not_found",
  "helper_spawn_failed",
  "helper_timeout",
  "helper_empty_stdout",
  "helper_malformed_json",
  "helper_output_too_large",
  "helper_invalid_response",
  "helper_exit_mismatch",
  "helper_error",
] as const;

export type HelperErrorCode = (typeof HELPER_ERROR_CODES)[number];
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];
export type WindowsNativeHelperErrorCode = HelperErrorCode | ClientErrorCode;

const helperErrorCodeSet: ReadonlySet<string> = new Set(HELPER_ERROR_CODES);

const reparseClassifications = ["not_reparse", "symlink", "junction", "af_unix", "other_reparse"] as const;
export type ReparseClassification = (typeof reparseClassifications)[number];

const reparseTagsByClassification = {
  symlink: "0xA000000C",
  junction: "0xA0000003",
  af_unix: "0x80000023",
} as const;
const knownReparseTags: ReadonlySet<string> = new Set(Object.values(reparseTagsByClassification));

const NATIVE_HELPER_EXECUTABLE = "gamebuddy-win-helper.exe";

function devHelperOverrideAllowed(environment: NodeJS.ProcessEnv): boolean {
  return environment.NODE_ENV === "test" || environment.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE === "1";
}

export function resolveWindowsNativeHelperExecutable(
  environment: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string | undefined {
  const configured = environment.GAMEBUDDY_WIN_HELPER_PATH;
  if (configured !== undefined && devHelperOverrideAllowed(environment)) {
    if (!isAbsolute(configured)) {
      throw new WindowsNativeHelperError("invalid_helper_path", "GAMEBUDDY_WIN_HELPER_PATH must be an absolute path");
    }
    let stats;
    try {
      stats = lstatSync(configured);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code === "ENOENT" ? "helper_not_found" : "invalid_helper_path";
      throw new WindowsNativeHelperError(code, "GAMEBUDDY_WIN_HELPER_PATH does not exist");
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new WindowsNativeHelperError("invalid_helper_path", "GAMEBUDDY_WIN_HELPER_PATH must be a regular file");
    }
    return configured;
  }
  const candidates = [
    fileURLToPath(new URL(`./${NATIVE_HELPER_EXECUTABLE}`, moduleUrl)),
    fileURLToPath(new URL(`./native/windows-native-helper/win-x64/${NATIVE_HELPER_EXECUTABLE}`, moduleUrl)),
  ];
  for (const candidate of candidates) {
    try {
      const stats = lstatSync(candidate);
      if (stats.isFile() && !stats.isSymbolicLink()) return candidate;
    } catch {}
  }
  return undefined;
}

export class WindowsNativeHelperError extends Error {
  readonly code: WindowsNativeHelperErrorCode;
  readonly detail?: string;

  constructor(code: WindowsNativeHelperErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "WindowsNativeHelperError";
    this.code = code;
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}

export interface WindowsNativeHelperClientOptions {
  timeoutMs?: number;
}

export interface WindowsNativeHelperVersion {
  ok: true;
  schema: typeof WINDOWS_NATIVE_HELPER_SCHEMA;
  version: string;
  target: string;
  crtStatic: true;
  commands: string[];
}

export type WindowsNativeHelperReparseInspection =
  | { ok: true; path: string; classification: "not_reparse"; reparseTag: null }
  | { ok: true; path: string; classification: Exclude<ReparseClassification, "not_reparse">; reparseTag: string };

export interface VerifyPidOptions {
  pid: number;
  expectedCreationFileTime?: number | bigint;
  expectedImage?: string;
}

export interface WindowsNativeHelperPidVerification {
  ok: true;
  pid: number;
  sameUser: true;
  creationFileTime: bigint;
  imagePath: string;
}

export interface WindowsNativeHelperPortOwner {
  ok: true;
  port: number;
  pid: number | null;
  bindAddr: "127.0.0.1";
}

export type WindowsNativeHelperLockProbe =
  | { ok: true; acquired: true }
  | { ok: true; acquired: false; reason: "sharing_violation" };

export interface EnsureOwnerOptions {
  repair?: boolean;
}

export interface WindowsNativeHelperOwnerResult {
  ok: true;
  path: string;
  status: "already_owned" | "repaired";
}

export interface WindowsNativeHelperPickFolderDryRun {
  ok: true;
  dryRunInit: true;
  comInitialized: true;
  dialogCreated: true;
  released: true;
}

interface InvocationOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(detail: string): WindowsNativeHelperError {
  return new WindowsNativeHelperError("helper_invalid_response", detail);
}

function assertExactKeys(record: Record<string, unknown>, keys: readonly string[], context: string): void {
  const actual = Object.keys(record);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) {
    throw invalidResponse(`${context}: expected keys [${keys.join(", ")}]`);
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalidResponse(`${field} must be a string`);
  }
  return value;
}

function requireNonEmptyString(value: unknown, field: string): string {
  const text = requireString(value, field);
  if (text.length === 0) {
    throw invalidResponse(`${field} must not be empty`);
  }
  return text;
}

function requireInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw invalidResponse(`${field} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

function isReparseClassification(value: unknown): value is ReparseClassification {
  return reparseClassifications.some((classification) => classification === value);
}

function isHelperErrorCode(value: string): value is HelperErrorCode {
  return helperErrorCodeSet.has(value);
}

function parseVersion(record: Record<string, unknown>): WindowsNativeHelperVersion {
  assertExactKeys(record, ["ok", "schema", "version", "target", "crtStatic", "commands"], "version");
  if (record.ok !== true) {
    throw invalidResponse("version.ok must be true");
  }
  if (record.schema !== WINDOWS_NATIVE_HELPER_SCHEMA) {
    throw invalidResponse(`version.schema must be ${WINDOWS_NATIVE_HELPER_SCHEMA}`);
  }
  const version = requireNonEmptyString(record.version, "version.version");
  const target = requireNonEmptyString(record.target, "version.target");
  if (record.crtStatic !== true) {
    throw invalidResponse("version.crtStatic must be true");
  }
  if (!Array.isArray(record.commands) || record.commands.length === 0) {
    throw invalidResponse("version.commands must be a non-empty array");
  }
  const commands: string[] = [];
  const seen = new Set<string>();
  for (const entry of record.commands) {
    if (typeof entry !== "string" || entry.length === 0) {
      throw invalidResponse("version.commands entries must be non-empty strings");
    }
    if (seen.has(entry)) {
      throw invalidResponse(`version.commands contains duplicate entry ${entry}`);
    }
    seen.add(entry);
    commands.push(entry);
  }
  return {
    ok: true,
    schema: WINDOWS_NATIVE_HELPER_SCHEMA,
    version,
    target,
    crtStatic: true,
    commands,
  };
}

function parseReparseInspection(record: Record<string, unknown>): WindowsNativeHelperReparseInspection {
  assertExactKeys(record, ["ok", "path", "classification", "reparseTag"], "inspect-reparse");
  if (record.ok !== true) {
    throw invalidResponse("inspect-reparse.ok must be true");
  }
  const path = requireNonEmptyString(record.path, "inspect-reparse.path");
  const classification = record.classification;
  if (!isReparseClassification(classification)) {
    throw invalidResponse("inspect-reparse.classification is invalid");
  }
  const reparseTag = record.reparseTag;
  if (classification === "not_reparse") {
    if (reparseTag !== null) {
      throw invalidResponse("inspect-reparse.reparseTag must be null for not_reparse");
    }
    return { ok: true, path, classification, reparseTag: null };
  }
  if (typeof reparseTag !== "string" || !/^0x[0-9A-F]{8}$/u.test(reparseTag)) {
    throw invalidResponse("inspect-reparse.reparseTag must be exact uppercase 8-digit hex");
  }
  if (classification === "other_reparse") {
    if (knownReparseTags.has(reparseTag)) {
      throw invalidResponse(`inspect-reparse.classification other_reparse contradicts tag ${reparseTag}`);
    }
  } else if (reparseTag !== reparseTagsByClassification[classification]) {
    throw invalidResponse(
      `inspect-reparse.classification ${classification} requires tag ${reparseTagsByClassification[classification]}`,
    );
  }
  return { ok: true, path, classification, reparseTag };
}

function parsePidVerification(record: Record<string, unknown>, source: string): WindowsNativeHelperPidVerification {
  assertExactKeys(record, ["ok", "pid", "sameUser", "creationFileTime", "imagePath"], "verify-pid");
  if (record.ok !== true) {
    throw invalidResponse("verify-pid.ok must be true");
  }
  const pid = requireInteger(record.pid, "verify-pid.pid", 0, MAX_U32);
  if (record.sameUser !== true) {
    throw invalidResponse("verify-pid.sameUser must be true");
  }
  const rawCreationFileTime = parseRawCreationFileTime(source);
  if (rawCreationFileTime === null || !/^\d+$/u.test(rawCreationFileTime)) {
    throw invalidResponse("verify-pid.creationFileTime must be a lossless u64 integer");
  }
  const creationFileTime = BigInt(rawCreationFileTime);
  if (creationFileTime < 0n || creationFileTime > MAX_U64) {
    throw invalidResponse("verify-pid.creationFileTime must be within u64 bounds");
  }
  const imagePath = requireNonEmptyString(record.imagePath, "verify-pid.imagePath");
  return { ok: true, pid, sameUser: true, creationFileTime, imagePath };
}

function parseRawCreationFileTime(source: string): string | null {
  try {
    parseStrictJson(source);
  } catch {
    return null;
  }
  let raw: string | null = null;
  let seen = 0;
  const reviver = (key: string, value: unknown, context?: { source?: string }): unknown => {
    if (key === "creationFileTime" && typeof context?.source === "string") {
      seen += 1;
      raw = context.source;
    }
    return value;
  };
  JSON.parse(source, reviver as Parameters<typeof JSON.parse>[1]);
  return seen === 1 ? raw : null;
}

function parsePortOwner(record: Record<string, unknown>, requestedPort: number): WindowsNativeHelperPortOwner {
  assertExactKeys(record, ["ok", "port", "pid", "bindAddr"], "find-port-owner");
  if (record.ok !== true) {
    throw invalidResponse("find-port-owner.ok must be true");
  }
  const port = requireInteger(record.port, "find-port-owner.port", 0, MAX_U16);
  if (port !== requestedPort) {
    throw invalidResponse(`find-port-owner.port ${port} does not match requested port ${requestedPort}`);
  }
  const pid = record.pid === null ? null : requireInteger(record.pid, "find-port-owner.pid", 0, MAX_U32);
  if (record.bindAddr !== "127.0.0.1") {
    throw invalidResponse("find-port-owner.bindAddr must be 127.0.0.1");
  }
  return { ok: true, port, pid, bindAddr: "127.0.0.1" };
}

function parseLockProbe(record: Record<string, unknown>): WindowsNativeHelperLockProbe {
  if (record.ok !== true) {
    throw invalidResponse("lock-probe.ok must be true");
  }
  if (record.acquired === true) {
    assertExactKeys(record, ["ok", "acquired"], "lock-probe");
    return { ok: true, acquired: true };
  }
  if (record.acquired === false) {
    assertExactKeys(record, ["ok", "acquired", "reason"], "lock-probe");
    if (record.reason !== "sharing_violation") {
      throw invalidResponse("lock-probe.reason must be sharing_violation");
    }
    return { ok: true, acquired: false, reason: "sharing_violation" };
  }
  throw invalidResponse("lock-probe.acquired must be a boolean");
}

function parseOwnerResult(record: Record<string, unknown>): WindowsNativeHelperOwnerResult {
  assertExactKeys(record, ["ok", "path", "status"], "ensure-owner");
  if (record.ok !== true) {
    throw invalidResponse("ensure-owner.ok must be true");
  }
  const path = requireNonEmptyString(record.path, "ensure-owner.path");
  if (record.status !== "already_owned" && record.status !== "repaired") {
    throw invalidResponse("ensure-owner.status must be already_owned or repaired");
  }
  return { ok: true, path, status: record.status };
}

function parsePickFolderDryRun(record: Record<string, unknown>): WindowsNativeHelperPickFolderDryRun {
  assertExactKeys(record, ["ok", "dryRunInit", "comInitialized", "dialogCreated", "released"], "pick-folder");
  if (
    record.ok !== true ||
    record.dryRunInit !== true ||
    record.comInitialized !== true ||
    record.dialogCreated !== true ||
    record.released !== true
  ) {
    throw invalidResponse("pick-folder dry-run-init response flags must all be true");
  }
  return { ok: true, dryRunInit: true, comInitialized: true, dialogCreated: true, released: true };
}

function parseHelperError(record: Record<string, unknown>): WindowsNativeHelperError {
  assertExactKeys(record, ["ok", "error", "detail"], "error response");
  if (record.ok !== false) {
    throw invalidResponse("error response.ok must be false");
  }
  const errorCode = requireNonEmptyString(record.error, "error response.error");
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(errorCode)) {
    throw invalidResponse("error response.error must be a bounded lowercase code");
  }
  const detail = requireString(record.detail, "error response.detail");
  if (!isHelperErrorCode(errorCode)) {
    return new WindowsNativeHelperError("helper_error", `unrecognized helper error code ${errorCode}: ${detail}`);
  }
  return new WindowsNativeHelperError(errorCode, detail);
}

const ansiEscapePattern = /\u001B\[[0-?]*[ -/]*[@-~]/gu;
const controlNoisePattern = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;

function cleanStdout(raw: string): string {
  return raw
    .replace(/^\uFEFF/u, "")
    .replace(ansiEscapePattern, "")
    .replace(controlNoisePattern, "")
    .replace(/\r/gu, "")
    .trim();
}

function boundedSnippet(value: string): string {
  const trimmed = value.trim();
  return trimmed.length <= 240 ? trimmed : `${trimmed.slice(0, 240)}...`;
}

function requireArgumentPath(value: string, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\u0000")) {
    throw new WindowsNativeHelperError("invalid_arguments", `${field} must be a non-empty path without NUL`);
  }
  return value;
}

function requireArgumentPid(value: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new WindowsNativeHelperError("invalid_arguments", "pid must be a u32 integer");
  }
  return value;
}

function requireArgumentPort(value: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_U16) {
    throw new WindowsNativeHelperError("invalid_arguments", "port must be a u16 integer");
  }
  return value;
}

function formatExpectedCreationFileTime(value: number | bigint): string {
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_U64) {
      throw new WindowsNativeHelperError("invalid_arguments", "expectedCreationFileTime must be a u64");
    }
    return value.toString();
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new WindowsNativeHelperError(
      "invalid_arguments",
      "expectedCreationFileTime must be a safe integer or bigint",
    );
  }
  return String(value);
}

export class WindowsNativeHelperClient {
  readonly helperPath: string;
  readonly timeoutMs: number;

  constructor(helperPath: string, options: WindowsNativeHelperClientOptions = {}) {
    if (typeof helperPath !== "string" || helperPath.length === 0 || !isAbsolute(helperPath)) {
      throw new WindowsNativeHelperError("invalid_helper_path", "helperPath must be a non-empty absolute path");
    }
    let stats;
    try {
      stats = lstatSync(helperPath);
    } catch {
      throw new WindowsNativeHelperError("invalid_helper_path", "helperPath does not exist");
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new WindowsNativeHelperError("invalid_helper_path", "helperPath must be a regular file");
    }
    const timeoutMs = options.timeoutMs ?? WINDOWS_NATIVE_HELPER_DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new WindowsNativeHelperError("invalid_arguments", "timeoutMs must be a positive integer");
    }
    this.helperPath = helperPath;
    this.timeoutMs = timeoutMs;
  }

  async version(): Promise<WindowsNativeHelperVersion> {
    return parseVersion(await this.invoke(["version"]));
  }

  async inspectReparse(path: string): Promise<WindowsNativeHelperReparseInspection> {
    const validated = requireArgumentPath(path, "path");
    return parseReparseInspection(await this.invoke(["inspect-reparse", "--path", validated]));
  }

  async verifyPid(options: VerifyPidOptions): Promise<WindowsNativeHelperPidVerification> {
    if (!isRecord(options)) {
      throw new WindowsNativeHelperError("invalid_arguments", "verifyPid options must be an object");
    }
    const pid = requireArgumentPid(options.pid);
    const args = ["verify-pid", "--pid", String(pid)];
    if (options.expectedCreationFileTime !== undefined) {
      args.push("--expected-creation-filetime", formatExpectedCreationFileTime(options.expectedCreationFileTime));
    }
    if (options.expectedImage !== undefined) {
      if (
        typeof options.expectedImage !== "string" ||
        options.expectedImage.length === 0 ||
        options.expectedImage.includes("\u0000")
      ) {
        throw new WindowsNativeHelperError("invalid_arguments", "expectedImage must be a non-empty path without NUL");
      }
      args.push("--expected-image", options.expectedImage);
    }
    const { record, source } = await this.invokeRaw(args);
    return parsePidVerification(record, source);
  }

  async findPortOwner(port: number): Promise<WindowsNativeHelperPortOwner> {
    const validated = requireArgumentPort(port);
    return parsePortOwner(await this.invoke(["find-port-owner", "--port", String(validated)]), validated);
  }

  async lockProbe(path: string): Promise<WindowsNativeHelperLockProbe> {
    const validated = requireArgumentPath(path, "path");
    return parseLockProbe(await this.invoke(["lock-probe", "--path", validated]));
  }

  /**
   * A `helper_timeout` is non-retryable: with `repair: true` the helper may already
   * have changed directory ownership before the killed child returned.
   */
  async ensureOwner(path: string, options: EnsureOwnerOptions = {}): Promise<WindowsNativeHelperOwnerResult> {
    const validated = requireArgumentPath(path, "path");
    if (options.repair !== undefined && typeof options.repair !== "boolean") {
      throw new WindowsNativeHelperError("invalid_arguments", "options.repair must be a boolean");
    }
    const args = ["ensure-owner", "--path", validated];
    if (options.repair === true) {
      args.push("--repair");
    }
    return parseOwnerResult(await this.invoke(args));
  }

  async dryRunPickFolderInit(): Promise<WindowsNativeHelperPickFolderDryRun> {
    return parsePickFolderDryRun(await this.invoke(["pick-folder", "--dry-run-init"]));
  }

  private async invoke(args: readonly string[]): Promise<Record<string, unknown>> {
    return (await this.invokeRaw(args)).record;
  }

  private async invokeRaw(args: readonly string[]): Promise<{ record: Record<string, unknown>; source: string }> {
    const outcome = await this.runHelper(args);
    const cleaned = cleanStdout(outcome.stdout);
    if (cleaned.length === 0) {
      const detail = boundedSnippet(outcome.stderr) || `exit code ${outcome.exitCode ?? "null"} with empty stdout`;
      throw new WindowsNativeHelperError("helper_empty_stdout", detail);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      throw new WindowsNativeHelperError("helper_malformed_json", boundedSnippet(cleaned));
    }
    if (!isRecord(parsed)) {
      throw new WindowsNativeHelperError("helper_invalid_response", "helper stdout must be a JSON object");
    }
    if (parsed.ok === false) {
      throw parseHelperError(parsed);
    }
    if (parsed.ok !== true) {
      throw new WindowsNativeHelperError("helper_invalid_response", "helper response ok must be boolean");
    }
    if (outcome.exitCode !== 0) {
      throw new WindowsNativeHelperError(
        "helper_exit_mismatch",
        `helper reported ok true with exit code ${outcome.exitCode ?? "null"}`,
      );
    }
    return { record: parsed, source: cleaned };
  }

  private runHelper(args: readonly string[]): Promise<InvocationOutcome> {
    return new Promise((resolve, reject) => {
      execFile(
        this.helperPath,
        [...args],
        {
          encoding: "utf8",
          timeout: this.timeoutMs,
          maxBuffer: MAX_STDOUT_BYTES,
          windowsHide: true,
          shell: false,
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve({ stdout, stderr, exitCode: 0 });
            return;
          }
          const err = error as NodeJS.ErrnoException & { killed?: boolean };
          if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            reject(new WindowsNativeHelperError("helper_output_too_large", "helper stdout exceeded buffer bound"));
            return;
          }
          if (err.killed === true || err.code === "ETIMEDOUT") {
            reject(new WindowsNativeHelperError("helper_timeout", `helper exceeded ${this.timeoutMs}ms timeout`));
            return;
          }
          if (typeof err.code === "string") {
            const code = err.code === "ENOENT" ? "helper_not_found" : "helper_spawn_failed";
            reject(new WindowsNativeHelperError(code, err.code));
            return;
          }
          resolve({ stdout, stderr, exitCode: typeof err.code === "number" ? err.code : null });
        },
      );
    });
  }
}
