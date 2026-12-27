import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import type { ShellAction, ShellControlPort } from "./shell-control-routes.js";
import { assertNever } from "./assert-never.js";

const UPDATE_CHECK_URL = "https://api.github.com/repos/zhexulong/gamebuddy/releases/latest";
const UPDATE_CHECK_TIMEOUT_MS = 8_000;
const UPDATE_CHECK_MAX_BODY_BYTES = 128 * 1024;
const DIAGNOSTICS_OPENED_MESSAGE = "已打开诊断目录";

export type ShellFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type ShellControlPortOptions = Readonly<{
  owner?: "spawned" | "attached";
  currentVersion?: string;
  fetchImpl?: ShellFetch;
  diagnosticsDir?: string;
  openDirectory?: (directory: string) => void | Promise<void>;
  onQuit?: () => void | Promise<void>;
}>;

type ParsedVersion = Readonly<{
  core: readonly [number, number, number];
  prerelease: string | null;
  display: string;
}>;

function parseVersion(value: unknown): ParsedVersion | null {
  if (typeof value !== "string") return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u.exec(
    value.trim(),
  );
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = match[4] ?? null;
  return Object.freeze({
    core: Object.freeze([major, minor, patch] as const),
    prerelease,
    display: `v${major}.${minor}.${patch}${prerelease === null ? "" : `-${prerelease}`}`,
  });
}

function comparePrerelease(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = /^\d+$/u.test(leftPart);
    const rightNumeric = /^\d+$/u.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const difference = Number(leftPart) - Number(rightPart);
      if (difference !== 0) return difference < 0 ? -1 : 1;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}

function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

function readPackageVersion(): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const version = (parsed as Record<string, unknown>).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGitHubReleaseUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("https://github.com/zhexulong/gamebuddy/")) return false;
  if (value.length > 2048 || value.includes("?") || value.includes("#")) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "github.com" &&
      parsed.port === "" &&
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.pathname.startsWith("/zhexulong/gamebuddy/") &&
      parsed.pathname.length > "/zhexulong/gamebuddy/".length
    );
  } catch {
    return false;
  }
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error("update_check_response_too_large");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("update_check_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function checkUpdate(
  options: ShellControlPortOptions,
  fetchImpl: ShellFetch,
): Promise<Readonly<{ status: "completed"; message: string }>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS);
  timeout.unref();
  let bytes: Uint8Array;
  try {
    const response = await fetchImpl(UPDATE_CHECK_URL, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "GameBuddy",
      },
      credentials: "omit",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("update_check_request_failed");
    bytes = await readBoundedBody(response, UPDATE_CHECK_MAX_BODY_BYTES);
  } finally {
    clearTimeout(timeout);
  }
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const payload: unknown = JSON.parse(decoded);
  if (!isRecord(payload)) throw new Error("update_check_response_invalid");
  const release = parseVersion(payload.tag_name);
  if (release === null) throw new Error("update_check_version_invalid");
  if (!isGitHubReleaseUrl(payload.html_url)) throw new Error("update_check_url_invalid");
  const releaseUrl = payload.html_url;
  const local =
    parseVersion(options.currentVersion === undefined ? readPackageVersion() : options.currentVersion) ?? null;
  if (local === null) {
    return Object.freeze({ status: "completed", message: `最新发布：${release.display} ${releaseUrl}` });
  }
  if (compareVersions(release, local) > 0) {
    return Object.freeze({ status: "completed", message: `${release.display} 可用：${releaseUrl}` });
  }
  return Object.freeze({ status: "completed", message: `当前已是最新版本 (${local.display})` });
}

async function openDiagnostics(
  options: ShellControlPortOptions,
): Promise<Readonly<{ status: "completed"; message: string }>> {
  const directory = options.diagnosticsDir;
  if (typeof directory !== "string" || directory.length === 0 || !isAbsolute(directory)) {
    throw new Error("diagnostics_directory_unavailable");
  }
  let stats;
  try {
    stats = await lstat(directory);
  } catch {
    throw new Error("diagnostics_directory_unavailable");
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error("diagnostics_directory_unavailable");
  if (options.openDirectory !== undefined) {
    await options.openDirectory(directory);
  } else if (process.platform === "win32") {
    const child = spawn("explorer.exe", [directory], {
      shell: false,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
  } else {
    throw new Error("diagnostics_directory_unavailable");
  }
  return Object.freeze({ status: "completed", message: DIAGNOSTICS_OPENED_MESSAGE });
}

export function createShellControlPort(options: ShellControlPortOptions = {}): ShellControlPort {
  const owner = options.owner ?? "spawned";
  if (owner !== "spawned" && owner !== "attached") throw new Error("shell_control_owner_invalid");
  const fetchImpl = options.fetchImpl ?? fetch;
  const dispatch = async (
    action: ShellAction,
  ): Promise<Readonly<{ status: "accepted" | "completed"; message?: string }>> => {
    switch (action) {
      case "check-update":
        return await checkUpdate(options, fetchImpl);
      case "open-diagnostics":
        return await openDiagnostics(options);
      case "quit":
        if (options.onQuit !== undefined) await options.onQuit();
        return Object.freeze({ status: "accepted" as const });
      default:
        return assertNever(action);
    }
  };
  return Object.freeze({ owner, dispatch });
}
