import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join, resolve, sep, win32 } from "node:path";

import { readPublishedStardewModPackageContract, verifyPublishedStardewModPackage } from "../mod-package-contract.js";
import { readStrictJsonFile } from "../strict-json-reader.js";
import { createPublishedWindowsReparseInspector } from "../windows-reparse-inspector/index.js";
import { probeStardewGameRoot } from "./discovery.js";
import { hostDiagnosticErrorFields, recordHostDiagnostic } from "../bootstrap/wire/desktop-diagnostic-log.internal.js";

const STARDEW_MODS_DIRECTORY = "Mods";
const STARDEW_COMPANION_MOD_DIRECTORY = "GameBuddy";

const MOD_MANIFEST_FILE = "manifest.json";
const MOD_MANIFEST_MAX_BYTES = 64 * 1024;
const SAFE_PACKAGE_ENTRY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const DRIVE_ROOT = /^[A-Za-z]:\\$/;

/**
 * The verified Mod package the Host publishes into a generation.
 *
 * `digests` is the shipped bytes' sha256 per entry, computed from the package this
 * process read. It is what makes a re-launch compare content rather than presence:
 * an installed `Mods/GameBuddy` that carries the same version but not the same bytes
 * is not the shipped Mod.
 */
export type StardewCompanionModPackage = Readonly<{
  root: string;
  entries: readonly string[];
  digests: Readonly<Record<string, string>>;
  uniqueId: string;
  version: string;
}>;

export type StardewCompanionModTargetState =
  | Readonly<{ kind: "absent" }>
  | Readonly<{ kind: "installed"; uniqueId: string; version: string; contentMatches: boolean }>
  | Readonly<{ kind: "unreadable" }>;

export type StardewCompanionModDeploymentDecision =
  | Readonly<{ kind: "install" }>
  | Readonly<{ kind: "current" }>
  | Readonly<{ kind: "update" }>
  | Readonly<{ kind: "replace_requires_consent"; installedVersion: string }>
  | Readonly<{ kind: "foreign_mod_present"; uniqueId: string }>
  | Readonly<{ kind: "target_unreadable" }>;

export type StardewCompanionModDeploymentFailure =
  | "game_installation_not_found"
  | "smapi_not_installed"
  | "mods_directory_missing"
  | "mods_directory_not_writable"
  | "existing_mod_version_requires_consent"
  | "foreign_mod_present"
  | "installed_mod_manifest_unreadable"
  | "mod_package_invalid"
  | "mod_deployment_incomplete";

export type StardewCompanionModDeploymentResult =
  | Readonly<{ kind: "installed"; version: string }>
  | Readonly<{ kind: "current"; version: string }>
  /**
   * The installed directory was rewritten from the package. `installedVersion` is
   * the version found there: it equals `version` when the same version was repaired
   * from different bytes, and differs when an installed version was replaced.
   */
  | Readonly<{ kind: "updated"; installedVersion: string; version: string }>
  | Readonly<{ kind: "failed"; failure: StardewCompanionModDeploymentFailure }>;

export type StardewCompanionModDeploymentInput = Readonly<{
  installRoot: string;
  package: StardewCompanionModPackage;
  /** Explicit consent to replace an installed version this launcher did not publish in this generation. */
  allowReplaceDifferentVersion?: boolean;
}>;

/**
 * The first-install versus update rule, stated once. Identity and version are read
 * from the installed manifest, and "already correct" additionally requires the
 * installed entry bytes to be the shipped bytes:
 *
 *   absent                                      -> `install`
 *   our UniqueID, same version, same bytes      -> `current` (nothing is written)
 *   our UniqueID, same version, other bytes     -> `update`
 *   our UniqueID, different version             -> `replace_requires_consent`
 *   a different UniqueID                        -> `foreign_mod_present`
 *   present but not readable as our manifest    -> `target_unreadable`
 *
 * A version this launcher did not publish is never overwritten without the
 * caller's explicit consent, and another author's Mod directory is never
 * touched at all. Version equality alone is deliberately not `current`: a
 * directory that reads as our version but does not carry our bytes is a Mod the
 * game would load instead of the shipped one, so it is rewritten.
 */
export function decideStardewCompanionModDeployment(
  target: StardewCompanionModTargetState,
  mod: Readonly<{ uniqueId: string; version: string }>,
): StardewCompanionModDeploymentDecision {
  if (target.kind === "absent") return Object.freeze({ kind: "install" as const });
  if (target.kind === "unreadable") return Object.freeze({ kind: "target_unreadable" as const });
  if (target.uniqueId !== mod.uniqueId)
    return Object.freeze({ kind: "foreign_mod_present" as const, uniqueId: target.uniqueId });
  if (target.version !== mod.version)
    return Object.freeze({ kind: "replace_requires_consent" as const, installedVersion: target.version });
  return target.contentMatches
    ? Object.freeze({ kind: "current" as const })
    : Object.freeze({ kind: "update" as const });
}

function failed(failure: StardewCompanionModDeploymentFailure): StardewCompanionModDeploymentResult {
  return Object.freeze({ kind: "failed" as const, failure });
}

function isNodeErrorWithCode(error: unknown, codes: readonly string[]): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Accepts exactly the canonical drive-rooted directory form the installation admission already requires. */
export function isCanonicalWindowsDirectory(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 32 * 1024 ||
    value.includes("/") ||
    !/^[A-Za-z]:\\/.test(value)
  )
    return false;
  if (DRIVE_ROOT.test(value)) return true;
  const components = value.slice(3).split("\\");
  if (components.length === 0 || components.length > 511) return false;
  return components.every(
    (component) =>
      component.length > 0 &&
      component !== "." &&
      component !== ".." &&
      !/[\\/:*?<>"|\u0000-\u001f]/.test(component) &&
      !component.endsWith(".") &&
      !component.endsWith(" "),
  );
}

function isValidPackage(value: unknown): value is StardewCompanionModPackage {
  if (!isRecord(value)) return false;
  const digests = value.digests;
  if (
    typeof value.root !== "string" ||
    value.root.length === 0 ||
    typeof value.uniqueId !== "string" ||
    value.uniqueId.length === 0 ||
    typeof value.version !== "string" ||
    value.version.length === 0 ||
    !Array.isArray(value.entries) ||
    value.entries.length === 0 ||
    !value.entries.every((entry) => typeof entry === "string" && SAFE_PACKAGE_ENTRY.test(entry)) ||
    !isRecord(digests)
  )
    return false;
  // Every entry carries the shipped bytes' digest and nothing else does, so a
  // package can never be compared against less content than it installs.
  const entries = value.entries as readonly string[];
  return (
    Object.keys(digests).length === entries.length &&
    entries.every((entry) => typeof digests[entry] === "string" && SHA256.test(digests[entry]))
  );
}

/** The installed Mod's own identity, or undefined when it is not readable as our manifest. */
async function readInstalledIdentity(
  modDirectory: string,
): Promise<Readonly<{ uniqueId: string; version: string }> | undefined> {
  try {
    const value = await readStrictJsonFile(win32.join(modDirectory, MOD_MANIFEST_FILE), MOD_MANIFEST_MAX_BYTES);
    if (!isRecord(value)) {
      recordModDeploymentDiagnostic("manifest_parse_failed", "installed_mod_manifest_unreadable", "manifest_parse");
      return undefined;
    }
    const uniqueId = value.UniqueID;
    const version = value.Version;
    if (typeof uniqueId !== "string" || uniqueId.length === 0 || typeof version !== "string" || version.length === 0) {
      recordModDeploymentDiagnostic("manifest_parse_failed", "installed_mod_manifest_unreadable", "manifest_parse");
      return undefined;
    }
    return Object.freeze({ uniqueId, version });
  } catch (error) {
    if (!isNodeErrorWithCode(error, ["ENOENT"])) {
      recordModDeploymentDiagnostic(
        "manifest_parse_failed",
        "installed_mod_manifest_unreadable",
        "manifest_parse",
        error,
      );
    }
    return undefined;
  }
}

/** True only when every package entry is present as a regular file with the shipped bytes. */
async function installedContentMatches(modDirectory: string, mod: StardewCompanionModPackage): Promise<boolean> {
  for (const entry of mod.entries) {
    const expected = mod.digests[entry];
    if (expected === undefined) return false;
    try {
      const path = join(modDirectory, entry);
      const state = await lstat(path);
      if (!state.isFile() || state.isSymbolicLink()) return false;
      if (
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex") !== expected
      )
        return false;
    } catch (error) {
      if (!isNodeErrorWithCode(error, ["ENOENT"])) {
        recordModDeploymentDiagnostic("lstat_failed", "mod_deployment_incomplete", "lstat_mod_entry", error);
      }
      return false;
    }
  }
  return true;
}

async function readTargetState(
  modDirectory: string,
  mod: StardewCompanionModPackage,
): Promise<StardewCompanionModTargetState> {
  try {
    const state = await lstat(modDirectory);
    if (!state.isDirectory() || state.isSymbolicLink()) return Object.freeze({ kind: "unreadable" as const });
  } catch (error) {
    if (isNodeErrorWithCode(error, ["ENOENT"])) return Object.freeze({ kind: "absent" as const });
    recordModDeploymentDiagnostic("lstat_failed", "installed_mod_manifest_unreadable", "lstat_mod_directory", error);
    return Object.freeze({ kind: "unreadable" as const });
  }
  const identity = await readInstalledIdentity(modDirectory);
  if (identity === undefined) return Object.freeze({ kind: "unreadable" as const });
  return Object.freeze({
    kind: "installed" as const,
    uniqueId: identity.uniqueId,
    version: identity.version,
    contentMatches: await installedContentMatches(modDirectory, mod),
  });
}

function recordModDeploymentDiagnostic(event: string, code: string, step: string, error?: unknown): void {
  recordHostDiagnostic({
    level: "error",
    component: "stardew_mod_deployment",
    event,
    code,
    ...hostDiagnosticErrorFields(error),
    detail: `step=${step}`,
  });
}

function writeFailureFor(error: unknown, step: string): StardewCompanionModDeploymentFailure {
  const failure: StardewCompanionModDeploymentFailure = isNodeErrorWithCode(error, [
    "EACCES",
    "EPERM",
    "EROFS",
    "EBUSY",
  ])
    ? "mods_directory_not_writable"
    : isNodeErrorWithCode(error, ["ENOENT", "ENOTDIR"])
      ? "mods_directory_missing"
      : "mod_deployment_incomplete";
  recordModDeploymentDiagnostic("deployment_step_failed", failure, step, error);
  return failure;
}

/**
 * Writes every package entry into `directory` through a sibling temporary and
 * re-verifies the shipped digest before the rename. `manifest.json` is written
 * last even when a caller lists it earlier, so an interrupted write is never a
 * loadable Mod directory; the completed directory is verified once more before
 * this helper reports success.
 */
export async function writeStardewCompanionModPackage(
  mod: StardewCompanionModPackage,
  directory: string,
): Promise<StardewCompanionModDeploymentFailure | undefined> {
  if (!isValidPackage(mod as unknown)) return "mod_package_invalid";
  try {
    await mkdir(directory, { recursive: true });
  } catch (error) {
    return writeFailureFor(error, "mkdir_package_directory");
  }
  const orderedEntries = mod.entries.filter((entry) => entry !== MOD_MANIFEST_FILE);
  if (mod.entries.includes(MOD_MANIFEST_FILE)) orderedEntries.push(MOD_MANIFEST_FILE);
  for (const entry of orderedEntries) {
    const expected = mod.digests[entry];
    if (expected === undefined) return "mod_package_invalid";
    const temporary = join(directory, `${entry}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await copyFile(join(mod.root, entry), temporary);
      const actual = createHash("sha256")
        .update(await readFile(temporary))
        .digest("hex");
      if (actual !== expected) {
        await rm(temporary, { force: true }).catch(() => undefined);
        return "mod_deployment_incomplete";
      }
      await rename(temporary, join(directory, entry));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      return writeFailureFor(error, "write_package_entry");
    }
  }
  return (await installedContentMatches(directory, mod)) ? undefined : "mod_deployment_incomplete";
}

/**
 * Brings the game's own `Mods/GameBuddy` directory to the shipped package.
 *
 * An installed directory that already carries this exact version and these exact
 * bytes is reported as `current` and nothing is written at all.
 *
 * Copy, not link: a Windows symlink or junction needs Developer Mode or
 * elevation and is not guaranteed on a player machine, so a link that cannot be
 * created would leave the game without its Mod. The package is written and
 * verified in a sibling staging directory first, then swapped into place:
 * installs rename the staged directory into the absent target, while updates
 * and consented replacements move the old directory aside and roll it back if
 * the swap fails. A write or swap failure therefore leaves the installed
 * directory on one complete version rather than a mix of old and new files.
 */
export async function deployStardewCompanionMod(
  input: StardewCompanionModDeploymentInput,
): Promise<StardewCompanionModDeploymentResult> {
  const mod = input.package as unknown;
  if (!isValidPackage(mod)) return failed("mod_package_invalid");
  const { installRoot } = input;
  if (!isCanonicalWindowsDirectory(installRoot)) return failed("game_installation_not_found");

  const probe = await probeStardewGameRoot(installRoot);
  if (!probe.gameExecutable) return failed("game_installation_not_found");
  if (!probe.smapi) return failed("smapi_not_installed");

  const modsDirectory = win32.join(installRoot, STARDEW_MODS_DIRECTORY);
  let modsState: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    modsState = await lstat(modsDirectory);
  } catch (error) {
    if (!isNodeErrorWithCode(error, ["ENOENT"])) {
      recordModDeploymentDiagnostic("lstat_failed", "lstat_failed", "lstat_mods_directory", error);
    }
    // Not there, or not readable. Absence is the ordinary case this branch creates; an unreadable path fails the
    // `mkdir` below and is refused there.
    modsState = undefined;
  }
  if (modsState === undefined) {
    // A loader without a `Mods` folder is a loader that has not run yet: SMAPI creates this directory on first
    // launch. The player has nothing to fix here, so the folder is created rather than the install refused.
    try {
      await mkdir(modsDirectory, { recursive: true });
    } catch (error) {
      recordModDeploymentDiagnostic("mkdir_mods_failed", "mods_directory_missing", "mkdir_mods_directory", error);
      return failed("mods_directory_missing");
    }
  } else if (!modsState.isDirectory() || modsState.isSymbolicLink()) {
    // A file owns the name, or the directory is a link: writing here would put the Mod somewhere the game does not
    // read, or outside the game folder entirely.
    return failed("mods_directory_missing");
  }

  const modDirectory = win32.join(modsDirectory, STARDEW_COMPANION_MOD_DIRECTORY);
  const target = await readTargetState(modDirectory, mod);
  const decision = decideStardewCompanionModDeployment(target, mod);
  // Nothing is written for an installed directory that already carries this exact
  // version and these exact bytes: a launch must not touch a Mod the game may have
  // loaded, and a locked file would otherwise turn a correct installation into a
  // named failure every start.
  if (decision.kind === "current") return Object.freeze({ kind: "current" as const, version: mod.version });
  if (decision.kind === "foreign_mod_present") return failed("foreign_mod_present");
  if (decision.kind === "target_unreadable") return failed("installed_mod_manifest_unreadable");
  if (decision.kind === "replace_requires_consent" && input.allowReplaceDifferentVersion !== true) {
    return failed("existing_mod_version_requires_consent");
  }

  const stagingDirectory = win32.join(
    modsDirectory,
    `.${STARDEW_COMPANION_MOD_DIRECTORY}.${process.pid}.${randomUUID()}.staging`,
  );
  const writeFailure = await writeStardewCompanionModPackage(mod, stagingDirectory);
  if (writeFailure !== undefined) {
    await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    return failed(writeFailure);
  }

  if (decision.kind === "install") {
    try {
      await rename(stagingDirectory, modDirectory);
    } catch (error) {
      await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
      return failed(writeFailureFor(error, "install_rename"));
    }
    return Object.freeze({ kind: "installed" as const, version: mod.version });
  }

  const backupDirectory = win32.join(
    modsDirectory,
    `.${STARDEW_COMPANION_MOD_DIRECTORY}.${process.pid}.${randomUUID()}.backup`,
  );
  try {
    await rename(modDirectory, backupDirectory);
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    return failed(writeFailureFor(error, "backup_rename"));
  }
  try {
    await rename(stagingDirectory, modDirectory);
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined);
    try {
      await rename(backupDirectory, modDirectory);
    } catch (rollbackError) {
      recordModDeploymentDiagnostic("mod_rollback_failed", "mod_rollback_failed", "rollback_rename", rollbackError);
      return failed("mod_deployment_incomplete");
    }
    return failed(writeFailureFor(error, "update_rename"));
  }
  await rm(backupDirectory, { recursive: true, force: true }).catch(() => undefined);
  return Object.freeze({
    kind: "updated" as const,
    // A same-version repair rewrote the version that was already installed.
    installedVersion: decision.kind === "update" ? mod.version : decision.installedVersion,
    version: mod.version,
  });
}

/**
 * Reads the verified Mod package from an immutable published generation. The
 * package root, entries, identity and per-entry digests all come from the published
 * contract, the package verifier and the package's own bytes; no caller supplies a
 * path or a descriptor.
 */
export async function readStardewCompanionModPackage(artifactRoot: string): Promise<StardewCompanionModPackage> {
  const inspector = await createPublishedWindowsReparseInspector(artifactRoot);
  const contract = await readPublishedStardewModPackageContract(artifactRoot);
  await verifyPublishedStardewModPackage(artifactRoot, contract, inspector);
  const uniqueId = contract.manifestIdentity.UniqueID;
  const version = contract.manifestIdentity.Version;
  if (typeof uniqueId !== "string" || uniqueId.length === 0 || typeof version !== "string" || version.length === 0) {
    throw new Error("stardew_companion_mod_package_manifest_identity_missing");
  }
  const root = resolve(artifactRoot, contract.descriptor.destination.replaceAll("/", sep));
  const entries = Object.freeze([...contract.entries]);
  const digests: Record<string, string> = {};
  for (const entry of entries) {
    digests[entry] = createHash("sha256")
      .update(await readFile(resolve(root, entry)))
      .digest("hex");
  }
  return Object.freeze({
    root,
    entries,
    digests: Object.freeze(digests),
    uniqueId,
    version,
  });
}
