import { lstatSync } from "node:fs";
import { lstat } from "node:fs/promises";

import {
  type TemporaryDataClearPort,
  type TemporaryDataClearProbe,
  type TemporaryDataRootId,
  type TemporaryDataRootLayout,
  clearTemporaryData,
  declaredTemporaryDataRoots,
  hostLiveMarkerPath,
  inspectTemporaryData,
  temporaryDataPathContains,
} from "./temporary-data-clear.js";

/**
 * The Host's own temporary-data maintenance handle: the one object the browser
 * surface can ask, over the management wire, without ever naming a path.
 *
 * `presentationServing` is the writer fact the clear needs and cannot read for
 * itself. The presentation admission is the component that owns the
 * presentation root, and it serves the browser for the whole Host lifetime, so
 * while it is serving, that root has an open writer and a clear of it is
 * refused by name. That makes the refusal reachable - a player who clears from
 * a live surface is told which root is busy - instead of a gate that can never
 * fire.
 *
 * `host_exit_records` has a second writer the presentation flag does not cover:
 * the Desktop Host/launcher that writes under `operationalRoot/host-exit`. The
 * running Host publishes the live marker beside that directory; while the
 * marker exists the root is reported writer-open and the clear leaves it alone.
 */
export type TemporaryDataMaintenance = TemporaryDataClearPort &
  Readonly<{
    presentationServing(serving: boolean): void;
  }>;

/**
 * One identity reading per root, taken when the launch admitted them.
 *
 * The re-verification is a re-read of the same objects, not a second spelling
 * of the layout: a root that is now a different object - swapped, recreated, or
 * turned into a reparse point between admission and the clear - fails
 * `rootIdentityVerified`, and the clear refuses.
 */
export type TemporaryDataRootIdentity = Readonly<{ volumeIdentity: string; fileId: string; isReparsePoint: boolean }>;

export type TemporaryDataRootIdentityReader = (directory: string) => Promise<TemporaryDataRootIdentity>;

type AdmittedTemporaryRoot = Readonly<{
  id: TemporaryDataRootId;
  directory: string;
  identity: TemporaryDataRootIdentity | null;
}>;

export async function createDesktopTemporaryDataMaintenance(
  layout: TemporaryDataRootLayout,
  readIdentity: TemporaryDataRootIdentityReader,
): Promise<TemporaryDataMaintenance> {
  const admittedAnchors = new Map<string, TemporaryDataRootIdentity>();
  // The two roots a clear can reach under its mutable parents, plus the program
  // root it only ever reads to decide whether the updater is in flight. The
  // durable root is deliberately not read here: nothing in this operation may
  // name it.
  for (const directory of [layout.operationalRoot, layout.presentationRoot]) {
    admittedAnchors.set(directory, await readIdentity(directory));
  }
  const admittedRoots: AdmittedTemporaryRoot[] = [];
  for (const root of declaredTemporaryDataRoots(layout)) {
    const identity = (await pathPresent(root.directory))
      ? (admittedAnchors.get(root.directory) ?? (await readIdentity(root.directory)))
      : null;
    admittedRoots.push(Object.freeze({ id: root.id, directory: root.directory, identity }));
  }
  let serving = false;
  const probe: TemporaryDataClearProbe = Object.freeze({
    openWriterRootIds: (): readonly TemporaryDataRootId[] => {
      const rootIds: TemporaryDataRootId[] = [];
      if (serving) rootIds.push("presentation");
      if (hostExitWriterLive(layout)) rootIds.push("host_exit_records");
      return rootIds;
    },
    rootIdentityVerified: async (): Promise<boolean> =>
      await verifyAdmittedRoots(readIdentity, layout, admittedAnchors, admittedRoots),
  });
  return Object.freeze({
    inspect: async (requestedRootIds?: readonly string[]) =>
      await inspectTemporaryData(layout, probe, requestedRootIds),
    clear: async (requestedRootIds?: readonly string[]) => await clearTemporaryData(layout, probe, requestedRootIds),
    presentationServing: (next: boolean): void => {
      serving = next;
    },
  });
}

async function verifyAdmittedRoots(
  readIdentity: TemporaryDataRootIdentityReader,
  layout: TemporaryDataRootLayout,
  admittedAnchors: ReadonlyMap<string, TemporaryDataRootIdentity>,
  admittedRoots: readonly AdmittedTemporaryRoot[],
): Promise<boolean> {
  for (const [directory, admitted] of admittedAnchors) {
    if (!(await anchorIdentityVerified(readIdentity, directory, admitted))) return false;
  }
  for (const root of admittedRoots) {
    if (!(await declaredRootIdentityVerified(readIdentity, layout, admittedAnchors, root))) return false;
  }
  return true;
}

async function anchorIdentityVerified(
  readIdentity: TemporaryDataRootIdentityReader,
  directory: string,
  admitted: TemporaryDataRootIdentity,
): Promise<boolean> {
  const current = await readRootIdentity(readIdentity, directory);
  return current !== null && sameIdentity(admitted, current);
}

async function declaredRootIdentityVerified(
  readIdentity: TemporaryDataRootIdentityReader,
  layout: TemporaryDataRootLayout,
  admittedAnchors: ReadonlyMap<string, TemporaryDataRootIdentity>,
  root: AdmittedTemporaryRoot,
): Promise<boolean> {
  const anchor = root.id === "presentation" ? layout.presentationRoot : layout.operationalRoot;
  if (!temporaryDataPathContains(anchor, root.directory)) return false;
  const stats = await lstatOrMissing(root.directory);
  if (root.identity === null) {
    if (stats === null) return true;
    if (!stats.isDirectory() || stats.isSymbolicLink()) return false;
    const current = await readRootIdentity(readIdentity, root.directory);
    if (current === null || current.isReparsePoint) return false;
    const anchorIdentity = admittedAnchors.get(anchor);
    return anchorIdentity === undefined || current.volumeIdentity === anchorIdentity.volumeIdentity;
  }
  if (stats === null || !stats.isDirectory() || stats.isSymbolicLink()) return false;
  const current = await readRootIdentity(readIdentity, root.directory);
  return current !== null && sameIdentity(root.identity, current);
}

function hostExitWriterLive(layout: TemporaryDataRootLayout): boolean {
  try {
    lstatSync(hostLiveMarkerPath(layout));
    return true;
  } catch (error) {
    // An unreadable marker is not proof the writer is gone; only ENOENT is absent.
    return !isMissingError(error);
  }
}

async function pathPresent(path: string): Promise<boolean> {
  return (await lstatOrMissing(path)) !== null;
}

async function lstatOrMissing(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissingError(error)) return null;
    throw error;
  }
}

async function readRootIdentity(
  readIdentity: TemporaryDataRootIdentityReader,
  directory: string,
): Promise<TemporaryDataRootIdentity | null> {
  try {
    return await readIdentity(directory);
  } catch {
    return null;
  }
}

function sameIdentity(admitted: TemporaryDataRootIdentity, current: TemporaryDataRootIdentity): boolean {
  return (
    !admitted.isReparsePoint &&
    !current.isReparsePoint &&
    admitted.volumeIdentity === current.volumeIdentity &&
    admitted.fileId === current.fileId
  );
}

function isMissingError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}
