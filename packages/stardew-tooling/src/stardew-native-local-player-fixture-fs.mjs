import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MOD_BUNDLE_FILE_NAMES } from "./stardew-mod-bundle.mjs";

const LOCK_DIRECTORY = ".stardew-native-local-player-fixture.lock";

export async function deployBundle(context) {
  await mkdir(context.modRoot, { recursive: true });
  for (const name of MOD_BUNDLE_FILE_NAMES) {
    const source = join(context.releaseDir, name);
    if (!(await exists(source))) throw new Error(`release_bundle_missing:${source}`);
    const sourceBytes = await readFile(source);
    await cp(source, join(context.modRoot, name));
    const deployedBytes = await readFile(join(context.modRoot, name));
    if (digest(sourceBytes) !== digest(deployedBytes))
      throw new Error(`native_local_fixture_bundle_deploy_hash_mismatch:${name}`);
  }
}

export function lockPath(context) {
  return join(context.root, LOCK_DIRECTORY);
}

export async function beginTransaction(context, backupName) {
  const path = lockPath(context);
  await mkdir(context.root, { recursive: true });
  try {
    await mkdir(path);
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error("native_local_fixture_transaction_locked");
    throw error;
  }
  await writeJson(join(path, "transaction.json"), {
    version: 1,
    backupName,
    ownerId: randomUUID(),
    startedAtUnixMs: Date.now(),
  });
}

export async function assertTransaction(context, backupName) {
  const owner = await readJson(join(lockPath(context), "transaction.json"));
  if (owner?.version !== 1 || owner.backupName !== backupName || typeof owner.ownerId !== "string")
    throw new Error("native_local_fixture_transaction_owner_mismatch");
}

export async function endTransaction(context, backupName) {
  await assertTransaction(context, backupName);
  await rm(lockPath(context), { recursive: true, force: false });
}

export async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

/**
 * The file's value, or null when it does not exist. Absence is an answer here - a first run has no Config
 * yet - and it is not the same fact as "the file is there and unreadable", which still throws.
 */
export async function readJsonIfPresent(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
