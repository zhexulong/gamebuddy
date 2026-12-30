import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const HELPER_EXECUTABLE_NAME = "gamebuddy-win-helper.exe";
const HELPER_OVERRIDE_ENV = "GAMEBUDDY_WIN_HELPER_PATH";
const HELPER_CANDIDATE_URLS = Object.freeze([
  `../../native/windows-native-helper/win-x64/${HELPER_EXECUTABLE_NAME}`,
  `../../../host/native-rs/gamebuddy-win-helper/target/x86_64-pc-windows-msvc/release/${HELPER_EXECUTABLE_NAME}`,
  `../../../../host/native-rs/gamebuddy-win-helper/target/x86_64-pc-windows-msvc/release/${HELPER_EXECUTABLE_NAME}`,
  `../../../host/native-rs/gamebuddy-win-helper/.dist/win-x64/${HELPER_EXECUTABLE_NAME}`,
  `../../../../host/native-rs/gamebuddy-win-helper/.dist/win-x64/${HELPER_EXECUTABLE_NAME}`,
]);

function devHelperOverrideAllowed(environment: NodeJS.ProcessEnv): boolean {
  return environment.NODE_ENV === "test" || environment.GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE === "1";
}

function helperFileState(path: string): "file" | "missing" | "invalid" {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    return code === "ENOENT" ? "missing" : "invalid";
  }
  return !stats.isSymbolicLink() && stats.isFile() ? "file" : "invalid";
}

/** Resolves the WinMM helper executable without a shell; the packaged
 * generation copies it under native/windows-native-helper/win-x64. */
export function discoverWindowsNativeHelperExecutable(
  environment: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string | undefined {
  const configured = environment[HELPER_OVERRIDE_ENV];
  if (configured !== undefined && devHelperOverrideAllowed(environment)) {
    if (!isAbsolute(configured)) throw new Error("windows_capture_helper_path_invalid");
    const state = helperFileState(configured);
    if (state === "missing") throw new Error("windows_capture_helper_not_found");
    if (state !== "file") throw new Error("windows_capture_helper_path_invalid");
    return configured;
  }
  for (const candidateUrl of HELPER_CANDIDATE_URLS) {
    const candidate = fileURLToPath(new URL(candidateUrl, moduleUrl));
    if (helperFileState(candidate) === "file") return candidate;
  }
  return undefined;
}

export function resolveWindowsNativeHelperExecutable(
  environment: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string {
  const resolved = discoverWindowsNativeHelperExecutable(environment, moduleUrl);
  if (resolved === undefined) throw new Error("windows_capture_helper_not_found");
  return resolved;
}

export function parseWindowsPlaybackFailureReason(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!.trim();
    if (!line.startsWith("{")) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).state === "failed" &&
      typeof (value as Record<string, unknown>).reason === "string" &&
      /^[a-z][a-z0-9_:-]{1,80}$/i.test((value as Record<string, unknown>).reason as string)
    ) {
      return ((value as Record<string, unknown>).reason as string).toLowerCase();
    }
  }
  const match = stderr.match(/(?:Exception|Error)[^\r\n]*?([a-z][a-z0-9_:-]{2,80})/i);
  return match?.[1]?.toLowerCase() ?? (stderr.trim().length > 0 ? "windows_audio_failed" : undefined);
}
