import { realpath as nodeRealpath } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { readStrictJsonFile } from "./strict-json-reader.js";
import {
  deriveExtensionPermissionSummary,
  EXTENSION_MANIFEST_MAX_BYTES,
  type ExtensionManifest,
  type ExtensionManifestErrorCode,
  type ExtensionPermissionSummary,
  validateExtensionManifestShape,
} from "./extension-manifest.js";

export type ExtensionRejectionCode =
  | ExtensionManifestErrorCode
  | "extension_id_conflict"
  | "extension_manifest_missing"
  | "extension_entrypoint_missing"
  | "extension_entrypoint_not_regular_file"
  | "extension_read_failed";

export type DiscoveredExtension = ExtensionManifest &
  Readonly<{
    permissionSummary: ExtensionPermissionSummary;
    enabled: false;
  }>;

export type RejectedExtension = Readonly<{
  directoryName: string;
  code: ExtensionRejectionCode;
  field?: string;
}>;

export type ExtensionDiscoveryResult = Readonly<{
  discovered: readonly DiscoveredExtension[];
  rejected: readonly RejectedExtension[];
}>;

type ManifestCandidate = Readonly<{
  directoryName: string;
  extensionDir: string;
  manifest: ExtensionManifest;
}>;

type CandidateOutcome =
  | Readonly<{ kind: "candidate"; candidate: ManifestCandidate }>
  | Readonly<{ kind: "rejected"; rejected: RejectedExtension }>
  | Readonly<{ kind: "ignored" }>;

type RootOutcome =
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "entries"; names: readonly string[] }>
  | Readonly<{ kind: "rejected"; rejected: RejectedExtension }>;

export const MAX_EXTENSION_SCAN_ENTRIES = 128;
export const MAX_REJECTED_EXTENSIONS = 64;

export async function discoverInstalledExtensions(extensionsRoot: string): Promise<ExtensionDiscoveryResult> {
  if (typeof extensionsRoot !== "string" || extensionsRoot.length === 0 || extensionsRoot.includes("\0"))
    throw new TypeError("extension_root_invalid");
  const root = resolve(extensionsRoot);
  const rootOutcome = await readExtensionRoot(root);
  if (rootOutcome.kind === "missing") return resultOf([], []);
  if (rootOutcome.kind === "rejected") return resultOf([], [rootOutcome.rejected]);

  const candidates: ManifestCandidate[] = [];
  const rejected: RejectedExtension[] = [];
  const sortedNames = [...rootOutcome.names].sort();
  if (sortedNames.length > MAX_EXTENSION_SCAN_ENTRIES) {
    const rootName = basename(root);
    rejected.push({
      directoryName: (rootName.length === 0 ? "." : rootName).slice(0, 255),
      code: "extension_read_failed",
    });
  }
  const directories = sortedNames.slice(0, MAX_EXTENSION_SCAN_ENTRIES);
  for (const directoryName of directories) {
    let outcome: CandidateOutcome;
    try {
      outcome = await readCandidate(root, directoryName);
    } catch {
      outcome = rejectedOutcome(directoryName, "extension_read_failed");
    }
    if (outcome.kind === "candidate") candidates.push(outcome.candidate);
    else if (outcome.kind === "rejected") pushRejected(rejected, outcome.rejected, MAX_REJECTED_EXTENSIONS);
  }
  const discovered =
    candidates.length === 0 ? [] : await resolveCandidates(candidates, rejected, MAX_REJECTED_EXTENSIONS);
  return resultOf(discovered, rejected);
}

export type ExtensionHostRegistrationResult = Readonly<{
  loaded: readonly string[];
  rejected: readonly RejectedExtension[];
}>;

function realpath(path: string): Promise<string> {
  return new Promise((resolvePath, rejectPath) => {
    nodeRealpath(path, (error, resolvedPath) => {
      if (error !== null) rejectPath(error);
      else resolvePath(resolvedPath);
    });
  });
}

/**
 * Discovers, verifies, and registers optional extension host bindings from a single
 * verified extensions root without static coupling from Core to any extension module.
 */
async function loadExtensionRoot(extensionsRoot: string, seen: Set<string>): Promise<ExtensionHostRegistrationResult> {
  const discovery = await discoverInstalledExtensions(extensionsRoot);
  const root = resolve(extensionsRoot);
  const loaded: string[] = [];
  const rejected = [...discovery.rejected];
  for (const extension of discovery.discovered) {
    const key = normalizedId(extension.adapterId);
    if (seen.has(key)) continue;
    seen.add(key);
    const extensionDir = resolve(root, extension.adapterId);
    const entryPath = resolve(extensionDir, ...extension.entrypoint.split("/"));
    if (!isContained(extensionDir, entryPath)) {
      pushRejected(
        rejected,
        { directoryName: extension.adapterId, code: "extension_path_unsafe" },
        MAX_REJECTED_EXTENSIONS,
      );
      continue;
    }
    try {
      const [canonicalDir, canonicalEntry] = await Promise.all([realpath(extensionDir), realpath(entryPath)]);
      if (!isContained(canonicalDir, canonicalEntry) || canonicalEntry !== entryPath) {
        pushRejected(
          rejected,
          { directoryName: extension.adapterId, code: "extension_path_unsafe" },
          MAX_REJECTED_EXTENSIONS,
        );
        continue;
      }
      const entrypointUrl = pathToFileURL(canonicalEntry);
      const imported = (await import(entrypointUrl.href)) as Readonly<{ installExtensionHostBinding?: unknown }>;
      if (typeof imported.installExtensionHostBinding !== "function") {
        pushRejected(
          rejected,
          { directoryName: extension.adapterId, code: "extension_entrypoint_missing", field: "entrypoint" },
          MAX_REJECTED_EXTENSIONS,
        );
        continue;
      }
      (imported.installExtensionHostBinding as () => void)();
      loaded.push(extension.adapterId);
    } catch {
      pushRejected(
        rejected,
        { directoryName: extension.adapterId, code: "extension_read_failed" },
        MAX_REJECTED_EXTENSIONS,
      );
    }
  }
  return Object.freeze({
    loaded: Object.freeze(loaded),
    rejected: Object.freeze(rejected),
  });
}

export async function loadInstalledExtensionBindings(extensionsRoot: string): Promise<ExtensionHostRegistrationResult> {
  return loadExtensionRoot(extensionsRoot, new Set());
}

export async function loadInstalledExtensionBindingsFromRoots(
  extensionsRoots: readonly string[],
): Promise<ExtensionHostRegistrationResult> {
  const loaded: string[] = [];
  const seen = new Set<string>();
  const rejected: RejectedExtension[] = [];
  for (const extensionsRoot of extensionsRoots) {
    const result = await loadExtensionRoot(extensionsRoot, seen);
    loaded.push(...result.loaded);
    for (const entry of result.rejected) pushRejected(rejected, entry, MAX_REJECTED_EXTENSIONS);
  }
  return Object.freeze({
    loaded: Object.freeze(loaded),
    rejected: Object.freeze(rejected),
  });
}

async function resolveCandidates(
  candidates: readonly ManifestCandidate[],
  rejected: RejectedExtension[],
  rejectedLimit: number,
): Promise<DiscoveredExtension[]> {
  const claimed = new Map<string, string>();
  const owners: ManifestCandidate[] = [];
  const mismatched: ManifestCandidate[] = [];
  for (const candidate of candidates) {
    const key = normalizedId(candidate.manifest.adapterId);
    if (candidate.manifest.adapterId === candidate.directoryName) {
      if (claimed.has(key))
        pushRejected(
          rejected,
          { directoryName: candidate.directoryName, code: "extension_id_conflict", field: "adapterId" },
          rejectedLimit,
        );
      else {
        claimed.set(key, candidate.directoryName);
        owners.push(candidate);
      }
    } else {
      mismatched.push(candidate);
    }
  }
  for (const candidate of mismatched) {
    const key = normalizedId(candidate.manifest.adapterId);
    const code: ExtensionRejectionCode = claimed.has(key) ? "extension_id_conflict" : "extension_id_mismatch";
    if (!claimed.has(key)) claimed.set(key, candidate.directoryName);
    pushRejected(rejected, { directoryName: candidate.directoryName, code, field: "adapterId" }, rejectedLimit);
  }

  const discovered: DiscoveredExtension[] = [];
  for (const candidate of owners) {
    const rejection = await verifyEntrypoint(candidate.extensionDir, candidate.manifest.entrypoint);
    if (rejection === null) discovered.push(discoveredExtension(candidate.manifest));
    else
      pushRejected(
        rejected,
        { directoryName: candidate.directoryName, code: rejection, field: "entrypoint" },
        rejectedLimit,
      );
  }
  return discovered.sort((left, right) => compareText(left.adapterId, right.adapterId));
}

function pushRejected(rejected: RejectedExtension[], entry: RejectedExtension, limit: number): void {
  if (rejected.length < limit) rejected.push(entry);
}

function discoveredExtension(manifest: ExtensionManifest): DiscoveredExtension {
  const permissionSummary = deriveExtensionPermissionSummary(manifest.capabilities);
  return Object.freeze({ ...manifest, permissionSummary, enabled: false as const });
}

async function readExtensionRoot(root: string): Promise<RootOutcome> {
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (error) {
    if (isMissing(error)) return { kind: "missing" };
    return { kind: "rejected", rejected: rootRejection(root, "extension_read_failed") };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
    return { kind: "rejected", rejected: rootRejection(root, "extension_path_unsafe") };
  try {
    return { kind: "entries", names: await readdir(root) };
  } catch (error) {
    if (isMissing(error)) return { kind: "missing" };
    return { kind: "rejected", rejected: rootRejection(root, "extension_read_failed") };
  }
}

async function readCandidate(root: string, directoryName: string): Promise<CandidateOutcome> {
  const extensionDir = resolve(root, directoryName);
  if (!isContained(root, extensionDir) || directoryName.includes("/") || directoryName.includes("\\"))
    return rejectedOutcome(directoryName, "extension_path_unsafe");
  let directoryStat;
  try {
    directoryStat = await lstat(extensionDir);
  } catch {
    return rejectedOutcome(directoryName, "extension_read_failed");
  }
  if (directoryStat.isSymbolicLink()) return rejectedOutcome(directoryName, "extension_path_unsafe");
  if (!directoryStat.isDirectory()) return { kind: "ignored" };
  return readCandidateManifest(extensionDir, directoryName);
}

async function readCandidateManifest(extensionDir: string, directoryName: string): Promise<CandidateOutcome> {
  const manifestPath = resolve(extensionDir, "manifest.json");
  if (!isContained(extensionDir, manifestPath)) return rejectedOutcome(directoryName, "extension_path_unsafe");
  let manifestStat;
  try {
    manifestStat = await lstat(manifestPath);
  } catch (error) {
    return rejectedOutcome(directoryName, isMissing(error) ? "extension_manifest_missing" : "extension_read_failed");
  }
  if (manifestStat.isSymbolicLink()) return rejectedOutcome(directoryName, "extension_path_unsafe");
  if (!manifestStat.isFile()) return rejectedOutcome(directoryName, "extension_manifest_invalid");
  if (manifestStat.size > EXTENSION_MANIFEST_MAX_BYTES)
    return rejectedOutcome(directoryName, "extension_manifest_too_large");

  let parsed: unknown;
  try {
    parsed = await readStrictJsonFile(manifestPath, EXTENSION_MANIFEST_MAX_BYTES);
  } catch (error) {
    return rejectedOutcome(
      directoryName,
      isMissing(error) ? "extension_manifest_missing" : "extension_manifest_invalid",
    );
  }
  const validated = validateExtensionManifestShape(parsed);
  if (!validated.ok) return rejectedOutcome(directoryName, validated.code, validated.field);
  return { kind: "candidate", candidate: { directoryName, extensionDir, manifest: validated.manifest } };
}

async function verifyEntrypoint(extensionDir: string, entrypoint: string): Promise<ExtensionRejectionCode | null> {
  const segments = entrypoint.split("/");
  let current = extensionDir;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === undefined) return "extension_path_unsafe";
    current = resolve(current, segment);
    if (!isContained(extensionDir, current)) return "extension_path_unsafe";
    let stat;
    try {
      stat = await lstat(current);
    } catch (error) {
      return isMissing(error) ? "extension_entrypoint_missing" : "extension_read_failed";
    }
    if (stat.isSymbolicLink()) return "extension_path_unsafe";
    if (index === segments.length - 1) return stat.isFile() ? null : "extension_entrypoint_not_regular_file";
    if (!stat.isDirectory()) return "extension_entrypoint_missing";
  }
  return "extension_entrypoint_missing";
}

function resultOf(
  discovered: readonly DiscoveredExtension[],
  rejected: readonly RejectedExtension[],
): ExtensionDiscoveryResult {
  const sortedRejected = [...rejected].sort(
    (left, right) => compareText(left.directoryName, right.directoryName) || compareText(left.code, right.code),
  );
  return Object.freeze({
    discovered: Object.freeze([...discovered]),
    rejected: Object.freeze(sortedRejected.map((entry) => Object.freeze(entry))),
  });
}

function rejectedOutcome(directoryName: string, code: ExtensionRejectionCode, field?: string): CandidateOutcome {
  const rejected: RejectedExtension = Object.freeze(
    field === undefined ? { directoryName, code } : { directoryName, code, field },
  );
  return Object.freeze({ kind: "rejected" as const, rejected });
}

function rootRejection(root: string, code: ExtensionRejectionCode): RejectedExtension {
  const name = basename(root);
  return Object.freeze({ directoryName: (name.length === 0 ? "." : name).slice(0, 255), code });
}

function normalizedId(adapterId: string): string {
  return adapterId.toLowerCase();
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isContained(root: string, path: string): boolean {
  const relation = relative(root, path);
  return relation !== "" && relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}
