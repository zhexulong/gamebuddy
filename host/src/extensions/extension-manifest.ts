import {
  GAME_ADAPTER_CAPABILITIES,
  GAME_ADAPTER_PROTOCOL_VERSION,
  type GameAdapterCapability,
} from "../game-adapter-contract/contract.js";

export const EXTENSION_MANIFEST_SCHEMA = "gamebuddy-extension-manifest/v1" as const;
export const EXTENSION_MANIFEST_MAX_BYTES = 32 * 1024;
export const EXTENSION_ADAPTER_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;

const EXTENSION_MANIFEST_KEYS = Object.freeze([
  "schema",
  "adapterId",
  "displayName",
  "version",
  "adapterProtocolVersion",
  "entrypoint",
  "capabilities",
  "minHostVersion",
  "description",
  "homepage",
  "author",
  "license",
  "icon",
] as const);
const EXTENSION_MANIFEST_REQUIRED_KEYS = Object.freeze([
  "schema",
  "adapterId",
  "displayName",
  "version",
  "adapterProtocolVersion",
  "entrypoint",
  "capabilities",
  "minHostVersion",
] as const);
const EXTENSION_MANIFEST_KEY_SET: ReadonlySet<string> = new Set(EXTENSION_MANIFEST_KEYS);
const EXTENSION_CAPABILITY_SET: ReadonlySet<string> = new Set(GAME_ADAPTER_CAPABILITIES);

export type ExtensionManifestErrorCode =
  | "extension_manifest_invalid"
  | "extension_manifest_too_large"
  | "extension_id_mismatch"
  | "extension_path_unsafe"
  | "extension_capability_unknown"
  | "extension_protocol_version_unsupported";

export type ExtensionManifest = Readonly<{
  schema: typeof EXTENSION_MANIFEST_SCHEMA;
  adapterId: string;
  displayName: string;
  version: string;
  adapterProtocolVersion: typeof GAME_ADAPTER_PROTOCOL_VERSION;
  entrypoint: string;
  capabilities: readonly GameAdapterCapability[];
  minHostVersion: string;
  description?: string;
  homepage?: string;
  author?: string;
  license?: string;
  icon?: string;
}>;

export type ExtensionPermissionSummary = Readonly<Record<GameAdapterCapability, boolean>>;

export type ExtensionManifestValidationResult =
  | Readonly<{ ok: true; manifest: ExtensionManifest }>
  | Readonly<{ ok: false; code: ExtensionManifestErrorCode; field?: string }>;

export function deriveExtensionPermissionSummary(
  capabilities: readonly GameAdapterCapability[],
): ExtensionPermissionSummary {
  const declared = new Set(capabilities);
  const entries = GAME_ADAPTER_CAPABILITIES.map((capability) => [capability, declared.has(capability)] as const);
  return Object.freeze(Object.fromEntries(entries) as Record<GameAdapterCapability, boolean>);
}

export function validateExtensionManifestShape(value: unknown): ExtensionManifestValidationResult {
  if (!isPlainRecord(value)) return invalid();
  if (!hasExactAllowedKeys(value)) return invalid();
  if (value.schema !== EXTENSION_MANIFEST_SCHEMA) return invalid("schema");

  const adapterId = value.adapterId;
  if (typeof adapterId !== "string" || !EXTENSION_ADAPTER_ID_PATTERN.test(adapterId)) return invalid("adapterId");

  const displayName = boundedString(value.displayName, 200, true);
  if (displayName === null) return invalid("displayName");
  const version = boundedString(value.version, 128, true);
  if (version === null) return invalid("version");
  const minHostVersion = boundedString(value.minHostVersion, 128);
  if (minHostVersion === null) return invalid("minHostVersion");

  if (value.adapterProtocolVersion !== GAME_ADAPTER_PROTOCOL_VERSION) {
    return typeof value.adapterProtocolVersion === "number"
      ? rejected("extension_protocol_version_unsupported", "adapterProtocolVersion")
      : invalid("adapterProtocolVersion");
  }

  const entrypoint = safeRelativePath(value.entrypoint);
  if (entrypoint === null) return rejected("extension_path_unsafe", "entrypoint");

  const capabilities = validatedCapabilities(value.capabilities);
  if (!capabilities.ok) return capabilities;

  const description = optionalBoundedString(value, "description", 2000);
  if (description === null) return invalid("description");

  const homepage = validatedHomepage(value);
  if (homepage === null) return invalid("homepage");

  const author = optionalBoundedString(value, "author", 128, true);
  if (author === null) return invalid("author");
  const license = optionalBoundedString(value, "license", 64, true);
  if (license === null) return invalid("license");
  const icon = optionalSafePath(value, "icon");
  if (icon === null) return rejected("extension_path_unsafe", "icon");

  const manifest: ExtensionManifest = Object.freeze({
    schema: EXTENSION_MANIFEST_SCHEMA,
    adapterId,
    displayName,
    version,
    adapterProtocolVersion: GAME_ADAPTER_PROTOCOL_VERSION,
    entrypoint,
    capabilities: Object.freeze(capabilities.value),
    minHostVersion,
    ...(description === undefined ? {} : { description }),
    ...(homepage === undefined ? {} : { homepage }),
    ...(author === undefined ? {} : { author }),
    ...(license === undefined ? {} : { license }),
    ...(icon === undefined ? {} : { icon }),
  });
  return Object.freeze({ ok: true as const, manifest });
}

export function validateExtensionManifest(value: unknown, directoryName: string): ExtensionManifestValidationResult {
  const shape = validateExtensionManifestShape(value);
  if (!shape.ok) return shape;
  if (shape.manifest.adapterId !== directoryName) return rejected("extension_id_mismatch", "adapterId");
  return shape;
}

type ValidatedCapabilities =
  | Readonly<{ ok: true; value: readonly GameAdapterCapability[] }>
  | Readonly<{
      ok: false;
      code: ExtensionManifestErrorCode;
      field?: string;
    }>;

function validatedCapabilities(value: unknown): ValidatedCapabilities {
  if (!Array.isArray(value) || value.length === 0 || value.length > GAME_ADAPTER_CAPABILITIES.length)
    return rejected("extension_manifest_invalid", "capabilities");
  const seen = new Set<string>();
  const capabilities: GameAdapterCapability[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string") return rejected("extension_manifest_invalid", "capabilities");
    if (!EXTENSION_CAPABILITY_SET.has(candidate)) return rejected("extension_capability_unknown", "capabilities");
    if (seen.has(candidate)) return rejected("extension_manifest_invalid", "capabilities");
    seen.add(candidate);
    capabilities.push(candidate as GameAdapterCapability);
  }
  return { ok: true, value: capabilities };
}

function validatedHomepage(value: Record<string, unknown>): string | null | undefined {
  if (!Object.hasOwn(value, "homepage")) return undefined;
  const homepage = boundedString(value.homepage, 2048, true);
  if (homepage === null || /\s/u.test(homepage)) return null;
  try {
    const parsed = new URL(homepage);
    if (parsed.protocol !== "https:" || parsed.hostname.length === 0) return null;
  } catch {
    return null;
  }
  return homepage;
}

function optionalSafePath(value: Record<string, unknown>, key: string): string | null | undefined {
  if (!Object.hasOwn(value, key)) return undefined;
  return safeRelativePath(value[key]);
}

function safeRelativePath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value))
    return null;
  const normalized = value.replaceAll("\\", "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/u.test(normalized) ||
    normalized.includes(":") ||
    normalized.includes("//")
  )
    return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) return null;
  return normalized;
}

function hasExactAllowedKeys(value: Record<string, unknown>): boolean {
  if (Object.getOwnPropertySymbols(value).length !== 0) return false;
  const keys = Object.keys(value);
  if (keys.some((key) => !EXTENSION_MANIFEST_KEY_SET.has(key))) return false;
  return EXTENSION_MANIFEST_REQUIRED_KEYS.every((key) => Object.hasOwn(value, key));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function boundedString(value: unknown, maximumLength: number, rejectFormatControls = false): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > maximumLength) return null;
  if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
  if (rejectFormatControls && /\p{Cf}/u.test(value)) return null;
  return value;
}

function optionalBoundedString(
  value: Record<string, unknown>,
  key: string,
  maximumLength: number,
  rejectFormatControls = false,
): string | null | undefined {
  if (!Object.hasOwn(value, key)) return undefined;
  return boundedString(value[key], maximumLength, rejectFormatControls);
}

function rejected(
  code: ExtensionManifestErrorCode,
  field?: string,
): Readonly<{ ok: false; code: ExtensionManifestErrorCode; field?: string }> {
  return Object.freeze(field === undefined ? { ok: false as const, code } : { ok: false as const, code, field });
}

function invalid(field?: string): Readonly<{ ok: false; code: ExtensionManifestErrorCode; field?: string }> {
  return rejected("extension_manifest_invalid", field);
}
