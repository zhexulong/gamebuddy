import { randomBytes } from "node:crypto";

const STARDEW_APP_ID = "413150" as const;
export const WINDOWS_PATH_MAX_LENGTH = 32_767;
/**
 * The one bounded drive sweep every known-location probe shares: a root per letter, never a
 * recursive disk walk. Two channels derive their candidate folders from it - Steam's own client
 * directory and the Microsoft Store's install layouts - so a machine with a drive neither list
 * can see is one fact, not two enumerations that could disagree.
 */
export const WINDOWS_DRIVE_ROOTS: readonly string[] = Object.freeze(
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`),
);
export const STEAM_METADATA_MAX_BYTES = 4 * 1024 * 1024;
/**
 * The refusal a candidate id that this session will no longer take mints.
 *
 * One fact with three causes, and the player's step is the same for all three: the offer was already
 * spent by a registration, the scan it came from was replaced, or its five minutes ran out. It is
 * named because a surface can hold a scan's answer past the session that issued it (the Game surface
 * keeps the last scan so a tab switch does not buy another walk of the disk), and a refusal that told
 * the player nothing about that read as "that folder cannot be used" for a folder the Host had never
 * refused.
 */
export const STARDEW_CANDIDATE_INVALID = "candidate-invalid";
/** The wire's own cap on a location label (`GameCandidateV1Schema`). */
export const INSTALLATION_LOCATION_MAX_LENGTH = 64;
/**
 * How a candidate is told apart from another installation of the same game, without
 * publishing a path.
 *
 * `extensions/stardew/provider.ts` redacts the install root and the contract says paths
 * never cross the browser boundary, yet two Steam libraries both resolve to
 * `<library>\steamapps\common\Stardew Valley` - so two candidates rendered the same
 * words and a player had nothing to choose by. The drive and the library's own folder
 * name (`D: · SteamLibrary`) are the smallest facts that tell those apart, and neither
 * is a path.
 *
 * A library that sits directly under a user's profile (`C:\Users\<name>\steamapps`)
 * would publish that profile's folder name, which is an identity leak in a screenshot,
 * so such a library is named by its drive alone. No executable name is ever part of
 * the label.
 *
 * A non-Steam installation (GOG, an offline copy, a standalone mod instance) has no
 * `steamapps` component, and naming it by its drive alone made every such install on one
 * drive read identically - two GOG copies both said `D:`, which is the same "nothing to
 * choose by" fault this label exists to fix. The folder that CONTAINS the install root is
 * the same fact the Steam branch reads (a library's own folder name), so both branches now
 * follow one rule.
 */
export function installationLocationLabel(installRoot: string): string | null {
  const normalized = normalizeWindowsPath(installRoot);
  if (normalized === undefined) return null;
  const drive = normalized.slice(0, 2);
  const components = normalized.slice(3).split("\\");
  const steamApps = components.findIndex((component) => component.toLowerCase() === "steamapps");
  /* The folder that holds the install root: a Steam library's own name, or a plain parent. */
  const holder = steamApps < 1 ? components[components.length - 2] : components[steamApps - 1];
  if (holder === undefined || holder.length === 0) return drive;
  /* Above the holder, never including it: a profile folder in the ancestry is the leak. */
  const ancestry = steamApps < 1 ? components.slice(0, -2) : components.slice(0, steamApps - 1);
  if (ancestry.some((component) => component.toLowerCase() === "users")) return drive;
  const label = `${drive} · ${holder}`;
  return label.length <= INSTALLATION_LOCATION_MAX_LENGTH ? label : drive;
}
/**
 * Whether a mod loader is already in this folder.
 *
 * `present` means the folder holds the loader the companion Mod runs under, so choosing it can register
 * immediately. `missing` means the game is there and the loader is not: the player has to install it before this
 * folder can load anything of ours. Reported per candidate because a machine may hold several installations, and
 * the player's choice depends on which one is ready.
 */
export type StardewCandidateModLoader = "present" | "missing";

export type StardewInstallationCandidate = Readonly<{
  candidateId: string;
  source: "steam-registry" | "steam-vdf" | "known-location" | "gog" | "microsoft-store";
  label: string;
  displayPath: string;
  location: string | null;
  status: "candidate" | "invalid" | "admission_required";
  modLoader: StardewCandidateModLoader;
}>;
export type DiscoveryDiagnostic =
  | "registry-unavailable"
  | "vdf-unreadable"
  | "vdf-malformed"
  | "invalid-app-manifest"
  /**
   * A Steam library that simply does not hold this game: no `appmanifest_413150.acf` to read.
   *
   * Its own name because it is the normal state of most libraries, not a fault - reporting it as an invalid manifest
   * made a healthy scan look broken.
   */
  | "library-without-game"
  /**
   * The mod-loader probe threw or could not look at the folder, so the loader state is unknown rather
   * than confirmed missing. Named separately because reporting it as `missing` claims the product
   * checked a folder it never read.
   */
  | "mod-loader-unreadable"
  | "no-candidates"
  | "source-unavailable"
  | "candidate-invalid"
  // The GOG proposal source's own three failures (`stardew-game-install/gog-source.ts`).
  // They keep their own names rather than being folded into the Steam ones above: a
  // player whose Galaxy registry could not be read is not a player whose Steam client
  // is missing, and the surface says which search it could not run.
  | "gog-unavailable"
  | "gog-metadata-unreadable"
  | "gog-metadata-malformed"
  // The Microsoft Store / PC Game Pass channel's own three failures
  // (`stardew-game-install/microsoft-store-source.ts`). Named per channel for the same reason the
  // GOG ones are: a player whose Xbox app install could not be read is not a player whose Steam
  // client is missing.
  | "microsoft-store-unavailable"
  | "microsoft-store-root-unreadable"
  /**
   * A Store copy of the game was found in the layout no mod loader can run in, so it is named and
   * not offered. This is the one diagnostic here that describes a game the player HAS: reporting
   * it as no installation was the sentence this channel exists to stop saying.
   */
  | "microsoft-store-install-not-mod-enabled";
export type StardewInstallationDiscoveryResult = Readonly<{
  candidates: readonly StardewInstallationCandidate[];
  diagnostics: readonly DiscoveryDiagnostic[];
}>;

type Proposal = Readonly<{ sessionId: string; candidateId: string; root: string; expiresAt: number; used: boolean }>;
type VdfValue = Readonly<{ kind: "value"; value: string }> | Readonly<{ kind: "object"; entries: readonly VdfEntry[] }>;
type VdfEntry = Readonly<{ key: string; value: VdfValue }>;
type VdfToken = Readonly<{ kind: "string" | "open" | "close"; value?: string }>;

/** Normalize only absolute drive paths; do not repair traversal or ambiguous locators. */
export function normalizeWindowsPath(value: string): string | undefined {
  if (value.length === 0 || value.length > WINDOWS_PATH_MAX_LENGTH) return undefined;
  // Steam writes forward-slash drive paths (e.g. "d:/steam"); Windows accepts both separators.
  const drivePath = value.replaceAll("/", "\\");
  if (!/^[A-Za-z]:\\/.test(drivePath)) return undefined;
  const parts = drivePath.slice(3).split("\\");
  if (
    parts.length === 0 ||
    parts.some(
      (part) =>
        part.length === 0 ||
        part === "." ||
        part === ".." ||
        /[<>:"|?*\u0000-\u001f]/.test(part) ||
        part.endsWith(".") ||
        part.endsWith(" "),
    )
  )
    return undefined;
  const normalized = `${drivePath.charAt(0).toUpperCase()}:\\${parts.join("\\")}`;
  return normalized.length <= WINDOWS_PATH_MAX_LENGTH ? normalized : undefined;
}

const opaque = (): string => randomBytes(24).toString("base64url");

export class StardewDiscoverySession {
  readonly sessionId = opaque();
  private readonly proposals = new Map<string, Proposal>();
  constructor(
    private readonly ttlMs = 5 * 60_000,
    private readonly now = () => Date.now(),
  ) {}
  issue(
    source: StardewInstallationCandidate["source"],
    root: string,
    modLoader: StardewCandidateModLoader,
  ): StardewInstallationCandidate {
    const normalizedRoot = normalizeWindowsPath(root);
    if (normalizedRoot === undefined || normalizedRoot.endsWith("\\")) throw new Error(STARDEW_CANDIDATE_INVALID);
    const candidateId = opaque();
    this.proposals.set(candidateId, {
      sessionId: this.sessionId,
      candidateId,
      root: normalizedRoot,
      expiresAt: this.now() + this.ttlMs,
      used: false,
    });
    return Object.freeze({
      candidateId,
      source,
      label: "Stardew Valley",
      displayPath: "Detected installation (path hidden)",
      location: installationLocationLabel(normalizedRoot),
      status: "admission_required",
      modLoader,
    });
  }
  reset(): void {
    this.proposals.clear();
  }
  consume(candidateId: string, sessionId = this.sessionId): string {
    const proposal = this.proposals.get(candidateId);
    if (!proposal || proposal.sessionId !== sessionId || proposal.used || proposal.expiresAt <= this.now())
      throw new Error(STARDEW_CANDIDATE_INVALID);
    this.proposals.set(candidateId, { ...proposal, used: true });
    return proposal.root;
  }
}

function readVdfTokens(text: string): readonly VdfToken[] {
  const tokens: VdfToken[] = [];
  let index = 0;
  while (index < text.length) {
    while (text[index] !== undefined && /\s/.test(text[index]!)) index += 1;
    if (index >= text.length) break;
    if (text[index] === "/" && text[index + 1] === "/") {
      index += 2;
      while (index < text.length && text[index] !== "\n" && text[index] !== "\r") index += 1;
      continue;
    }
    if (text[index] === "{") {
      tokens.push({ kind: "open" });
      index += 1;
      continue;
    }
    if (text[index] === "}") {
      tokens.push({ kind: "close" });
      index += 1;
      continue;
    }
    if (text[index] !== '"') throw new Error("vdf-malformed");
    index += 1;
    let value = "";
    let closed = false;
    while (index < text.length) {
      const character = text[index];
      if (character === '"') {
        index += 1;
        closed = true;
        break;
      }
      if (character === "\\") {
        const escaped = text[index + 1];
        if (escaped !== "\\" && escaped !== '"') throw new Error("vdf-malformed");
        value += escaped;
        index += 2;
        continue;
      }
      value += character;
      index += 1;
    }
    if (!closed) throw new Error("vdf-malformed");
    tokens.push({ kind: "string", value });
  }
  return tokens;
}

function parseVdfEntries(
  tokens: readonly VdfToken[],
  start: number,
  expectClose: boolean,
): Readonly<{ entries: readonly VdfEntry[]; next: number }> {
  const entries: VdfEntry[] = [];
  let index = start;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token?.kind === "close") {
      if (!expectClose) throw new Error("vdf-malformed");
      return { entries: Object.freeze(entries), next: index + 1 };
    }
    if (token?.kind !== "string" || token.value === undefined) throw new Error("vdf-malformed");
    const valueToken = tokens[index + 1];
    if (valueToken?.kind === "string" && valueToken.value !== undefined) {
      entries.push(
        Object.freeze({ key: token.value, value: Object.freeze({ kind: "value", value: valueToken.value }) }),
      );
      index += 2;
      continue;
    }
    if (valueToken?.kind !== "open") throw new Error("vdf-malformed");
    const nested = parseVdfEntries(tokens, index + 2, true);
    entries.push(
      Object.freeze({ key: token.value, value: Object.freeze({ kind: "object", entries: nested.entries }) }),
    );
    index = nested.next;
  }
  if (expectClose) throw new Error("vdf-malformed");
  return { entries: Object.freeze(entries), next: index };
}

function parseVdf(text: string): readonly VdfEntry[] {
  const tokens = readVdfTokens(text);
  const parsed = parseVdfEntries(tokens, 0, false);
  if (parsed.next !== tokens.length) throw new Error("vdf-malformed");
  return parsed.entries;
}

function directValue(entries: readonly VdfEntry[], key: string): string | undefined {
  const matches = entries.filter((candidate) => candidate.key.toLowerCase() === key.toLowerCase());
  const entry = matches.length === 1 ? matches[0] : undefined;
  return entry?.value.kind === "value" ? entry.value.value : undefined;
}

function isDecimalKey(value: string): boolean {
  if (value.length === 0) return false;
  for (const character of value) if (character < "0" || character > "9") return false;
  return true;
}

export function parseLibraryFoldersVdf(text: string): string[] {
  const sections = parseVdf(text);
  const section = sections[0];
  const libraryFolders = section?.value;
  if (sections.length !== 1 || section?.key.toLowerCase() !== "libraryfolders" || libraryFolders?.kind !== "object")
    throw new Error("vdf-malformed");
  const roots: string[] = [];
  for (const entry of libraryFolders.entries) {
    if (!isDecimalKey(entry.key)) continue;
    if (entry.value.kind !== "object") throw new Error("vdf-malformed");
    const root = directValue(entry.value.entries, "path");
    const normalized = root === undefined ? undefined : normalizeWindowsPath(root);
    if (normalized === undefined) throw new Error("vdf-malformed");
    roots.push(normalized);
  }
  return roots;
}

function findManifestValues(entries: readonly VdfEntry[]): string | null {
  const appId = directValue(entries, "appid");
  const installDir = directValue(entries, "installdir");
  if (appId === STARDEW_APP_ID && installDir === "Stardew Valley") return installDir;
  for (const entry of entries) {
    if (entry.value.kind !== "object") continue;
    const result = findManifestValues(entry.value.entries);
    if (result !== null) return result;
  }
  return null;
}

export function parseAppManifest(text: string): string | null {
  try {
    return findManifestValues(parseVdf(text));
  } catch {
    return null;
  }
}

/** The single normalization boundary for already verified, source-bound roots. */
export function normalizeBoundCandidates(
  session: StardewDiscoverySession,
  roots: readonly (readonly [StardewInstallationCandidate["source"], string, StardewCandidateModLoader])[],
): readonly StardewInstallationCandidate[] {
  const seen = new Set<string>();
  const normalized = roots
    .map(([source, root, modLoader]) => [source, normalizeWindowsPath(root), modLoader] as const)
    .filter(
      (entry): entry is readonly [StardewInstallationCandidate["source"], string, StardewCandidateModLoader] =>
        entry[1] !== undefined,
    )
    .filter(([, root]) => {
      const key = root.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(([sourceA, rootA], [sourceB, rootB]) =>
      `${sourceA}\u0000${rootA.toLowerCase()}`.localeCompare(`${sourceB}\u0000${rootB.toLowerCase()}`),
    );
  return Object.freeze(normalized.map(([source, root, modLoader]) => session.issue(source, root, modLoader)));
}

export function issueBoundCandidate(
  session: StardewDiscoverySession,
  source: StardewInstallationCandidate["source"],
  installRoot: string,
  manifest: string,
  modLoader: StardewCandidateModLoader,
): StardewInstallationCandidate | undefined {
  return parseAppManifest(manifest) === null ? undefined : session.issue(source, installRoot, modLoader);
}
