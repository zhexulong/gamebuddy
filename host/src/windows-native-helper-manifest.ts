export const WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME = "gamebuddy-win-helper.exe";
export const WINDOWS_NATIVE_HELPER_MANIFEST_FILE_NAME = "windows-native-helper.manifest.json";
export const WINDOWS_NATIVE_HELPER_PAIR_DESTINATION = "native/windows-native-helper/win-x64";
export const WINDOWS_NATIVE_HELPER_ORIGIN_KIND = "verified_windows_native_helper";
export const WINDOWS_NATIVE_HELPER_MANIFEST_SCHEMA = "gamebuddy-win-helper-manifest/v1";
export const WINDOWS_NATIVE_HELPER_SCHEMA = "gamebuddy-win-helper/v1";

const HELPER_TARGET = "x86_64-pc-windows-msvc";
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const MANIFEST_KEYS = [
  "schemaVersion",
  "schema",
  "helperFileName",
  "version",
  "target",
  "crtStatic",
  "sizeBytes",
  "sha256",
  "commands",
] as const;

export type WindowsNativeHelperManifestExpectation = Readonly<{
  sha256: string;
  sizeBytes: number;
  requiredCommand: string;
}>;

export function matchesWindowsNativeHelperManifest(
  raw: Buffer,
  expected: WindowsNativeHelperManifestExpectation,
): boolean {
  if (
    !SHA256_PATTERN.test(expected.sha256) ||
    !Number.isSafeInteger(expected.sizeBytes) ||
    expected.sizeBytes < 0 ||
    expected.requiredCommand.length === 0
  )
    return false;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return false;
  }
  if (text.charCodeAt(0) === 0xfeff) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const value = parsed as Record<string, unknown>;
  const keys = Object.keys(value);
  if (keys.length !== MANIFEST_KEYS.length || !MANIFEST_KEYS.every((key) => Object.hasOwn(value, key))) return false;
  if (
    value.schemaVersion !== WINDOWS_NATIVE_HELPER_MANIFEST_SCHEMA ||
    value.schema !== WINDOWS_NATIVE_HELPER_SCHEMA ||
    value.helperFileName !== WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME ||
    typeof value.version !== "string" ||
    !VERSION_PATTERN.test(value.version) ||
    value.target !== HELPER_TARGET ||
    value.crtStatic !== true ||
    typeof value.sha256 !== "string" ||
    !SHA256_PATTERN.test(value.sha256) ||
    typeof value.sizeBytes !== "number" ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes < 0 ||
    !Array.isArray(value.commands) ||
    value.commands.length === 0 ||
    !value.commands.every((command): command is string => typeof command === "string" && command.length > 0)
  )
    return false;
  if (value.sha256 !== expected.sha256 || value.sizeBytes !== expected.sizeBytes) return false;
  if (!value.commands.includes(expected.requiredCommand)) return false;
  const canonical = `${JSON.stringify({
    schemaVersion: WINDOWS_NATIVE_HELPER_MANIFEST_SCHEMA,
    schema: WINDOWS_NATIVE_HELPER_SCHEMA,
    helperFileName: WINDOWS_NATIVE_HELPER_EXECUTABLE_FILE_NAME,
    version: value.version,
    target: HELPER_TARGET,
    crtStatic: true,
    sizeBytes: value.sizeBytes,
    sha256: value.sha256,
    commands: value.commands,
  })}\n`;
  return raw.equals(Buffer.from(canonical, "utf8"));
}
