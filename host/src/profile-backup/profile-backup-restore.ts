import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import type { HostDeploymentManifest } from "../deployment-manifest.js";
import { identityKey } from "../runtime-identity.js";
import { MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES } from "../tavern/browser-contract/index.js";
import {
  PROFILE_BACKUP_AUTHORITIES,
  type ProfileBackupAuthority,
  type ProfileBackupAuthorityId,
} from "./profile-backup-authorities.js";

const PROFILE_BACKUP_FORMAT = "gamebuddy.profile-backup/v1";
const DEPLOYMENT_TOPOLOGY = "independent_chat_and_game_surfaces";
const DEPLOYMENT_SCHEMA_VERSION = 2;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

/** Staging directory under the runtime root: the one place a pending restore lives until the next start. */
export const PROFILE_RESTORE_DIRECTORY = ".profile-restore";
const PENDING_FILE = "pending.json";

/**
 * The request-body ceiling for `profile.backup.import` lives in the browser contract
 * (`MAX_PROFILE_BACKUP_IMPORT_BODY_BYTES`), which is the one bound both the validator and the dispatcher read.
 */

export type ProfileBackupRestoreRefusalReason =
  | "document_unreadable"
  | "format_unrecognized"
  | "manifest_invalid"
  | "deployment_mismatch"
  | "authority_set_mismatch"
  | "entry_invalid"
  | "entry_digest_mismatch"
  | "entry_size_mismatch"
  | "restore_unwritable"
  | "apply_failed";

export type ProfileBackupRestoreResult =
  | Readonly<{ status: "staged"; authorities: number; entries: number; restartRequired: true }>
  | Readonly<{
      status: "refused";
      reason: ProfileBackupRestoreRefusalReason;
      authority: ProfileBackupAuthorityId | null;
    }>;

export type ProfileBackupRestoreApplyOutcome =
  | Readonly<{ status: "nothing" }>
  | Readonly<{ status: "applied"; authorities: number; entries: number }>
  | Readonly<{
      status: "refused";
      reason: ProfileBackupRestoreRefusalReason;
      authority: ProfileBackupAuthorityId | null;
    }>;

type RestoreEntry = Readonly<{ path: string; bytes: number; sha256: string; content: Buffer }>;
type RestoreAuthority = Readonly<{ id: ProfileBackupAuthorityId; bytes: number; entries: readonly RestoreEntry[] }>;
type ValidatedProfileBackup = Readonly<{ authorities: readonly RestoreAuthority[]; contextKey: string }>;

type Validation =
  | Readonly<{ ok: true; value: ValidatedProfileBackup }>
  | Readonly<{ ok: false; reason: ProfileBackupRestoreRefusalReason; authority: ProfileBackupAuthorityId | null }>;

function refuse(
  reason: ProfileBackupRestoreRefusalReason,
  authority: ProfileBackupAuthorityId | null = null,
): Validation {
  return { ok: false, reason, authority };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const names = Object.keys(value);
  return names.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function positiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** A validated `/`-separated relative path: no empty, `.` or `..` segment, no backslash or control character. */
function relativeSegments(path: unknown): readonly string[] | null {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) return null;
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\") || path.includes("\0")) return null;
  if (/[\u0000-\u001f]/u.test(path)) return null;
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") return null;
  }
  return segments;
}

/** Whether `segments` names a member of the authority's declared roots or per-identity paths. */
function pathWithinAuthority(
  authority: ProfileBackupAuthority,
  segments: readonly string[],
  contextKey: string,
): boolean {
  for (const root of authority.roots) {
    const rootSegments = root.split("/");
    if (segments.length <= rootSegments.length) continue;
    if (rootSegments.every((segment, index) => segments[index] === segment)) return true;
  }
  for (const member of authority.perIdentity) {
    const memberSegments = member.split("/");
    if (segments[0] !== "contexts" || segments[1] !== contextKey) continue;
    const prefixLength = 2 + memberSegments.length;
    if (segments.length < prefixLength) continue;
    if (memberSegments.every((segment, index) => segments[2 + index] === segment)) return true;
  }
  return false;
}

/**
 * Parses and validates one whole-profile backup document before a single byte is written.
 *
 * The checks are the archive's own claims, in the archive's own vocabulary:
 *  - the format and manifest are exact, and the deployment principal names this installation (an archive taken
 *    under another identity's contexts cannot be restored here: its `contexts/<identityKey>` paths and the
 *    identity-bound stores inside them belong to a principal this deployment would refuse at mount);
 *  - the authority list is the Host's own declaration, in order, with each record's counts agreeing;
 *  - every entry's path is a relative path inside its declared authority and, for a per-identity entry, under this
 *    deployment's identity key;
 *  - every entry's bytes are its base64 content's exact length and SHA-256.
 */
export function validateProfileBackupDocument(documentText: unknown, deployment: HostDeploymentManifest): Validation {
  if (typeof documentText !== "string" || documentText.length === 0) return refuse("document_unreadable");
  if (documentText.length > MAX_PROFILE_BACKUP_IMPORT_DOCUMENT_BYTES) return refuse("document_unreadable");
  let parsed: unknown;
  try {
    parsed = JSON.parse(documentText);
  } catch {
    return refuse("document_unreadable");
  }
  if (!isRecord(parsed) || !exactKeys(parsed, ["manifest", "authorities"])) return refuse("format_unrecognized");
  if (
    !isRecord(parsed.manifest) ||
    !exactKeys(parsed.manifest, ["format", "createdAtMs", "authorityRoot", "deployment"])
  )
    return refuse("manifest_invalid");
  const manifest = parsed.manifest;
  if (manifest.format !== PROFILE_BACKUP_FORMAT) return refuse("format_unrecognized");
  if (!positiveSafeInteger(manifest.createdAtMs)) return refuse("manifest_invalid");
  if (
    typeof manifest.authorityRoot !== "string" ||
    manifest.authorityRoot.length === 0 ||
    manifest.authorityRoot.length > 4096
  )
    return refuse("manifest_invalid");
  if (
    !isRecord(manifest.deployment) ||
    !exactKeys(manifest.deployment, ["schemaVersion", "topology", "authorityGeneration", "principal"])
  )
    return refuse("manifest_invalid");
  const archiveDeployment = manifest.deployment;
  if (
    archiveDeployment.schemaVersion !== DEPLOYMENT_SCHEMA_VERSION ||
    archiveDeployment.topology !== DEPLOYMENT_TOPOLOGY ||
    !positiveSafeInteger(archiveDeployment.authorityGeneration)
  )
    return refuse("manifest_invalid");
  const principal = archiveDeployment.principal;
  if (!isRecord(principal) || !exactKeys(principal, ["playerId", "companionId", "continuityId"]))
    return refuse("manifest_invalid");
  const principalValues = [principal.playerId, principal.companionId, principal.continuityId];
  if (!principalValues.every((value) => typeof value === "string" && IDENTIFIER.test(value)))
    return refuse("manifest_invalid");
  if (
    principal.playerId !== deployment.principal.playerId ||
    principal.companionId !== deployment.principal.companionId ||
    principal.continuityId !== deployment.principal.continuityId
  )
    return refuse("deployment_mismatch");

  const contextKey = identityKey(deployment.principal);
  if (!Array.isArray(parsed.authorities) || parsed.authorities.length !== PROFILE_BACKUP_AUTHORITIES.length)
    return refuse("authority_set_mismatch");
  const authorities: RestoreAuthority[] = [];
  for (let index = 0; index < PROFILE_BACKUP_AUTHORITIES.length; index += 1) {
    const declaration = PROFILE_BACKUP_AUTHORITIES[index]!;
    const record = parsed.authorities[index];
    if (!isRecord(record) || !exactKeys(record, ["id", "count", "bytes", "entries"]))
      return refuse("authority_set_mismatch");
    if (record.id !== declaration.id) return refuse("authority_set_mismatch", declaration.id);
    if (!Array.isArray(record.entries) || !positiveOrZero(record.count) || record.count !== record.entries.length)
      return refuse("authority_set_mismatch", declaration.id);
    if (!positiveOrZero(record.bytes)) return refuse("authority_set_mismatch", declaration.id);
    const entries: RestoreEntry[] = [];
    let totalBytes = 0;
    for (const raw of record.entries) {
      const entry = validateEntry(raw, declaration, contextKey);
      if (!entry.ok) return refuse(entry.reason, declaration.id);
      entries.push(entry.value);
      totalBytes += entry.value.bytes;
    }
    if (totalBytes !== record.bytes) return refuse("entry_size_mismatch", declaration.id);
    authorities.push(Object.freeze({ id: declaration.id, bytes: totalBytes, entries: Object.freeze(entries) }));
  }
  return { ok: true, value: { authorities: Object.freeze(authorities), contextKey } };
}

function positiveOrZero(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validateEntry(
  raw: unknown,
  authority: ProfileBackupAuthority,
  contextKey: string,
): Readonly<{ ok: true; value: RestoreEntry }> | Readonly<{ ok: false; reason: ProfileBackupRestoreRefusalReason }> {
  if (!isRecord(raw)) return { ok: false, reason: "entry_invalid" };
  const keys = Object.keys(raw);
  const hasSchemaVersion = Object.hasOwn(raw, "schemaVersion");
  if (keys.length !== (hasSchemaVersion ? 5 : 4)) return { ok: false, reason: "entry_invalid" };
  if (!["path", "bytes", "sha256", "content"].every((key) => Object.hasOwn(raw, key)))
    return { ok: false, reason: "entry_invalid" };
  if (hasSchemaVersion && !positiveSafeInteger(raw.schemaVersion)) return { ok: false, reason: "entry_invalid" };
  const segments = relativeSegments(raw.path);
  if (segments === null) return { ok: false, reason: "entry_invalid" };
  if (!pathWithinAuthority(authority, segments, contextKey)) return { ok: false, reason: "entry_invalid" };
  if (!positiveOrZero(raw.bytes) || typeof raw.sha256 !== "string" || !SHA256_HEX.test(raw.sha256))
    return { ok: false, reason: "entry_invalid" };
  if (typeof raw.content !== "string" || raw.content.length === 0) return { ok: false, reason: "entry_invalid" };
  let content: Buffer;
  try {
    content = Buffer.from(raw.content, "base64");
  } catch {
    return { ok: false, reason: "entry_invalid" };
  }
  if (content.toString("base64") !== raw.content) return { ok: false, reason: "entry_invalid" };
  if (content.length !== raw.bytes) return { ok: false, reason: "entry_size_mismatch" };
  if (createHash("sha256").update(content).digest("hex") !== raw.sha256)
    return { ok: false, reason: "entry_digest_mismatch" };
  return {
    ok: true,
    value: Object.freeze({
      path: segments.join("/"),
      bytes: raw.bytes,
      sha256: raw.sha256,
      content,
    }),
  };
}

/**
 * Accepts one whole-profile backup for restoration at the next Host start.
 *
 * The import is validated completely here and then written to a staging file under the runtime root. Nothing an
 * already-mounted store owns is overwritten while this Host is running: `applyPendingProfileBackupRestore` swaps the
 * staged bytes in before the next start mounts any authority. The document is written under a fresh name and renamed
 * into place, so an interrupted write leaves either the previous staging or none, never a torn archive.
 */
export async function stageProfileBackupRestore(
  options: Readonly<{
    deployment: HostDeploymentManifest;
    document: string;
  }>,
): Promise<ProfileBackupRestoreResult> {
  const validated = validateProfileBackupDocument(options.document, options.deployment);
  if (!validated.ok)
    return Object.freeze({ status: "refused", reason: validated.reason, authority: validated.authority });
  const directory = join(resolve(options.deployment.runtimeRoot), PROFILE_RESTORE_DIRECTORY);
  const temporary = join(directory, `pending.${process.pid}.${Date.now()}.tmp`);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(temporary, options.document, "utf8");
    await rename(temporary, join(directory, PENDING_FILE));
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    return Object.freeze({ status: "refused", reason: "restore_unwritable", authority: null });
  }
  const entries = validated.value.authorities.reduce((total, authority) => total + authority.entries.length, 0);
  return Object.freeze({
    status: "staged",
    authorities: validated.value.authorities.length,
    entries,
    restartRequired: true,
  });
}

async function pathState(path: string): Promise<"file" | "directory" | "missing"> {
  try {
    const state = await lstat(path);
    if (state.isFile()) return "file";
    if (state.isDirectory()) return "directory";
    return "missing";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

async function writeStagedTree(
  target: string,
  entries: readonly Readonly<{ relative: string; content: Buffer }>[],
): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of entries) {
    const destination = resolve(target, ...entry.relative.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, entry.content);
  }
}

/**
 * Swaps one directory in place: the existing target (if any) is parked beside it, the staged tree takes its name,
 * and the parked tree is undone only once the swap succeeded. A failed rename restores the old target.
 */
async function replaceDirectory(target: string, staged: string): Promise<void> {
  const parked = `${target}.profile-restore-old`;
  await rm(parked, { recursive: true, force: true });
  const existing = await pathState(target);
  if (existing === "file") throw new Error("profile_restore_target_not_directory");
  if (existing === "directory") await rename(target, parked);
  try {
    await mkdir(dirname(target), { recursive: true });
    await rename(staged, target);
  } catch (error) {
    if (existing === "directory") await rename(parked, target).catch(() => undefined);
    throw error;
  }
  if (existing === "directory") await rm(parked, { recursive: true, force: true });
}

async function replaceFile(target: string, content: Buffer): Promise<void> {
  const temporary = `${target}.profile-restore-tmp`;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(temporary, content);
  await rename(temporary, target);
}

/**
 * Restores a whole authority member (or one per-identity directory member): the member's declared path (root or
 * `contexts/<key>/<member>`) is replaced wholesale, and a member with no restored files is removed.
 */
async function restoreDirectoryMember(
  target: string,
  entries: readonly Readonly<{ relative: string; content: Buffer }>[],
  stageDirectory: string,
  stageName: string,
): Promise<void> {
  if (entries.length === 0) {
    if ((await pathState(target)) !== "missing") await rm(target, { recursive: true, force: true });
    return;
  }
  const staged = join(stageDirectory, stageName);
  await rm(staged, { recursive: true, force: true });
  await writeStagedTree(staged, entries);
  await mkdir(dirname(target), { recursive: true });
  await replaceDirectory(target, staged);
}

/**
 * Applies the staged archive before this Host starts serving, and removes the staging once every declared authority
 * has been replaced. Mounted stores are never involved: this runs before authority provisioning/mounting.
 *
 * A staged document that no longer validates is rejected (renamed aside) rather than retried forever, because it can
 * only have been altered after it was accepted. An I/O failure mid-swap leaves the pending file so the next launch
 * retries; the caller fails closed so a half-restored root never serves a turn.
 */
export async function applyPendingProfileBackupRestore(
  options: Readonly<{
    deployment: HostDeploymentManifest;
  }>,
): Promise<ProfileBackupRestoreApplyOutcome> {
  const root = resolve(options.deployment.runtimeRoot);
  const directory = join(root, PROFILE_RESTORE_DIRECTORY);
  const pending = join(directory, PENDING_FILE);
  let text: string;
  try {
    text = await readFile(pending, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({ status: "nothing" });
    return Object.freeze({ status: "refused", reason: "document_unreadable", authority: null });
  }
  const validated = validateProfileBackupDocument(text, options.deployment);
  if (!validated.ok) {
    await rename(pending, join(directory, `rejected.${Date.now()}.json`)).catch(() => undefined);
    return Object.freeze({ status: "refused", reason: validated.reason, authority: validated.authority });
  }
  const stageRoot = join(directory, "stage");
  let entriesWritten = 0;
  try {
    await rm(stageRoot, { recursive: true, force: true });
    await mkdir(stageRoot, { recursive: true });
    const contextBase = join(root, "contexts", validated.value.contextKey);
    for (let index = 0; index < validated.value.authorities.length; index += 1) {
      const authority = validated.value.authorities[index]!;
      const declaration = PROFILE_BACKUP_AUTHORITIES[index]!;
      for (const member of declaration.roots) {
        const prefix = `${member}/`;
        const matched = authority.entries.filter((entry) => entry.path.startsWith(prefix));
        await restoreDirectoryMember(
          resolve(root, ...member.split("/")),
          matched.map((entry) => ({ relative: entry.path.slice(prefix.length), content: entry.content })),
          stageRoot,
          `root-${index}-${member.replaceAll("/", "_")}`,
        );
        entriesWritten += matched.length;
      }
      for (const member of declaration.perIdentity) {
        const fullPrefix = `contexts/${validated.value.contextKey}/${member}`;
        const matched = authority.entries.filter(
          (entry) => entry.path === fullPrefix || entry.path.startsWith(`${fullPrefix}/`),
        );
        const target = resolve(contextBase, ...member.split("/"));
        if (matched.length === 1 && matched[0]!.path === fullPrefix) {
          await replaceFile(target, matched[0]!.content);
        } else {
          await restoreDirectoryMember(
            target,
            matched.map((entry) => ({
              relative: entry.path.slice(fullPrefix.length + 1),
              content: entry.content,
            })),
            stageRoot,
            `identity-${index}-${member.replaceAll("/", "_")}`,
          );
        }
        entriesWritten += matched.length;
      }
    }
  } catch {
    return Object.freeze({ status: "refused", reason: "apply_failed", authority: null });
  }
  await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  return Object.freeze({
    status: "applied",
    authorities: validated.value.authorities.length,
    entries: entriesWritten,
  });
}

/** True when the path is inside the root; kept for the containment check the restore path must pass. */
export function restoreTargetInside(root: string, target: string): boolean {
  const value = relative(resolve(root), resolve(target));
  return value === "" || (!value.startsWith(`..${sep}`) && value !== ".." && !value.includes(`..${sep}`));
}
