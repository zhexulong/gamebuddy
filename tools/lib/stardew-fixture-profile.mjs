import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { announceStardewFixtureRoots, resolveStardewFixtureRoots } from "./stardew-fixture-roots.mjs";
import { STARDEW_MOD_FOLDER } from "./stardew-mod-folder.mjs";
import { MOD_BUNDLE_FILE_NAMES } from "./stardew-mod-bundle.mjs";

// The same bounded BCP-47 shape the Host stores for the companion language
// (settings/player-preference-store.ts): the shape is bounded, the language set is the
// player's choice, so a fixture may require any tag the store would accept.
const COMPANION_LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,16}){0,3}$/;

const PROFILE_NAMES = Object.freeze(["A-host", "A-ai-client", "A-ai-probe"]);
const ALLOWED_FIXTURE_SCENARIOS = Object.freeze([
  // HostAutomation is a separate Farmhand fixture topology. Native-local
  // scenarios are owned by stardew-native-local-player-fixture.mjs and must
  // not be inferred from this legacy profile transaction.
  "native_animal_product_v2",
  "native_feed_animal_v1",
  "native_water_crop_v1",
  "native_fertilize_tile_v1",
  "native_plant_seed_v1",
  "native_till_soil_v1",
  "native_machine_inspect_v1",
  "native_npc_relationship_v1",
  "native_pickup_forage_v1",
  "native_pickup_item_v1",
  "native_use_item_v1",
  "native_harvest_crop_v1",
  // The paired world: a ripe crop AND a one-item chest on one Farm, so the four paired slices can
  // run from one start. It is a HostAutomation Given because the shared-world arm is the one that
  // can host the LAN server the companion joins - a native-local scenario cannot be inferred from
  // this transaction, and this one is declared here for that reason rather than by copying the
  // native-local table.
  "native_paired_companion_v1",
  // The tacit-habit world: the covenant's one ripe strawberry, plus the empty keg that accepts it, the control crop the
  // habit does not name, and the mossy tree nobody agreed to cut. It is a HostAutomation Given for the same reason the
  // paired row is - it is the arm that hosts the LAN server the companion joins.
  "native_tacit_habit_v1",
  "native_farmhand_chat_v1",
  // The shared-world talk gate's Given: the bound Farmhand is placed in the Saloon,
  // one Chebyshev step from Gus. The location is CONTENT-constrained - the native
  // talk branch's own dialogue lookup builds its keys from
  // `Game1.currentLocation.name.Value`, and no shipped villager dialogue table has a
  // key reachable from the Farm, the Cabin or the FarmHouse.
  "native_farmhand_talk_to_npc_v1",
]);
const DEFAULT_PROCESS_NAMES = Object.freeze(["StardewModdingAPI.exe", "Stardew Valley.exe", "StardewValley.exe"]);
const CONFIG_TARGETS = Object.freeze([
  { name: "host-sidecar", profile: "A-host", relativePath: ["GameBuddy", "config.json"] },
  { name: "ai-sidecar", profile: "A-ai-client", relativePath: ["GameBuddy", "config.json"] },
  { name: "host-mod", profile: "A-host", relativePath: ["Mods", STARDEW_MOD_FOLDER, "config.json"] },
  { name: "ai-mod", profile: "A-ai-client", relativePath: ["Mods", STARDEW_MOD_FOLDER, "config.json"] },
]);
// SMAPI scans the complete custom --mods-path tree. A profile sidecar may be
// useful configuration input, but it must never retain a second manifest/DLL
// beside the deployed Mods/GameBuddy bundle during a fixture run. Which files
// make up that bundle is `bundle.manifest.json`'s fact (see `stardew-mod-bundle.mjs`),
// not this module's: `BUNDLE_TARGETS` below is the profile's own list of copies.
/**
 * Backup identity for one bundle file.
 *
 * It previously hand-mapped each file to a token ("dll" / "manifest" / "deps"),
 * which is NOT injective: two different files in one profile collapse to the same
 * name, so they shared one backup file and the second write overwrote the first.
 * Restore then verified the first entry's recorded digest against the overwritten
 * bytes and failed with `fixture_backup_hash_mismatch` on EVERY run — measured on
 * 2026-10-05, where `A-host-mod-deps` appeared twice in one manifest, one entry
 * matching and one not. Deriving the identity from the real file name keeps it
 * injective by construction and removes the token map entirely.
 */
function bundleTargetName(profile, kind, fileName) {
  return `${profile}-${kind}-${fileName.replace(/\.json$/u, "")}`;
}

const SIDECAR_BUNDLE_TARGETS = Object.freeze(
  PROFILE_NAMES.flatMap((profile) =>
    MOD_BUNDLE_FILE_NAMES.map((fileName) => ({
      name: bundleTargetName(profile, "sidecar", fileName),
      profile,
      relativePath: ["GameBuddy", fileName],
    })),
  ),
);
const MOD_BUNDLE_TARGETS = Object.freeze(
  PROFILE_NAMES.flatMap((profile) =>
    MOD_BUNDLE_FILE_NAMES.map((fileName) => ({
      name: bundleTargetName(profile, "mod", fileName),
      profile,
      relativePath: ["Mods", STARDEW_MOD_FOLDER, fileName],
    })),
  ),
);
const MANAGED_PROFILE_TARGETS = Object.freeze([...CONFIG_TARGETS, ...SIDECAR_BUNDLE_TARGETS, ...MOD_BUNDLE_TARGETS]);

/**
 * The managed target list, exported so its identity invariant can be asserted:
 * every target needs a DISTINCT name (it becomes the backup file name), or two
 * targets share one backup file and restore fails on the overwritten digest.
 * Read-only: the list is frozen.
 */
export const FIXTURE_MANAGED_TARGETS = MANAGED_PROFILE_TARGETS;
const TRANSACTION_LOCK_DIRECTORY = ".stardew-fixture-profile.lock";
const TRANSACTION_LOCK_FILE = "transaction.json";
const TRANSACTION_LOCK_VERSION = 1;

const DEFAULT_FIXTURE_SAVE = "GameBuddyFixture_AnimalProductNative_1_6_15";
export const FIXTURE_SCENARIOS = ALLOWED_FIXTURE_SCENARIOS;

/**
 * Atomically prepares only local Stardew test profiles for a formal fixture
 * run. It records every real config source SMAPI may consume, including files
 * which did not exist before the run, so restore is byte-for-byte reversible.
 */
export async function prepareFixtureProfile(options) {
  await assertNoStardewProcesses(options.processNames ?? DEFAULT_PROCESS_NAMES);
  const context = resolveContext(options);
  const backupName = assertBackupName(options.backupName);
  const targetSave = options.targetSave ?? DEFAULT_FIXTURE_SAVE;
  assertFixtureInputs(options.scenario, targetSave);
  const experimentalActions = normalizeActionIds(options.experimentalActions ?? []);
  const backupDir = join(context.root, backupName);
  let backupCreated = false;
  await beginFixtureTransaction(context, backupName);
  try {
    if (await exists(backupDir)) throw new Error(`fixture_backup_already_exists:${backupDir}`);
    const sidecar = await readProfileConfigs(context);
    assertFormalAttachmentShape(sidecar.host, sidecar.ai);
    const host = configureHost(sidecar.host, options.scenario, targetSave, options.requireFixtureLiveLocale);
    const ai = configureAi(sidecar.ai, experimentalActions, options.bridgeOverride);

    await mkdir(backupDir, { recursive: true });
    backupCreated = true;
    await backupConfigs(context, backupDir);
    await writeJson(context.hostSidecar, host);
    await writeJson(context.aiSidecar, ai);
    await deployModBundle(context, host, ai);
    const preflight = await verifyFixtureProfileUnlocked({
      ...context,
      scenario: options.scenario,
      targetSave,
      experimentalActions,
      requireFixtureLiveLocale: options.requireFixtureLiveLocale,
      backupDir,
    });
    return Object.freeze({
      state: "prepared",
      backup: backupDir,
      backupManifest: join(backupDir, "manifest.json"),
      transactionLock: transactionLockPath(context),
      targetSave,
      fixtureScenario: options.scenario,
      aiExperimentalActions: experimentalActions,
      deployedProfiles: PROFILE_NAMES,
      ...preflight,
    });
  } catch (error) {
    if (backupCreated && (await exists(join(backupDir, "manifest.json")))) {
      await restoreFixtureProfileUnlocked(context, backupDir, { removeBackup: false }).catch(() => {});
    }
    if (backupCreated) await rm(backupDir, { recursive: true, force: true });
    await endFixtureTransaction(context, backupName).catch(() => {});
    throw error;
  }
}

/** Reads real sidecar and SMAPI Mod config sources and checks their contract. */
export async function verifyFixtureProfile(options) {
  return verifyFixtureProfileUnlocked({ ...resolveContext(options), ...options });
}

/** Apply one run's authenticated bridge binding after a fresh Host attachment
 * manifest exists. The surrounding launcher owns the already-running Host and
 * must call this before it starts the AI client. The backup/lock remain
 * untouched so restore is still byte-for-byte. */
export async function applyFixtureBridgeOverride(options) {
  const context = resolveContext(options);
  const backupName = assertBackupName(options.backupName);
  await assertFixtureTransaction(context, backupName);
  const ai = await readJson(context.aiSidecar);
  assertFormalAttachmentShape(await readJson(context.hostSidecar), ai);
  const configured = configureAi(ai, normalizeActionIds(options.experimentalActions ?? []), options.bridgeOverride);
  await writeJson(context.aiSidecar, configured);
  await writeJson(context.aiMod, configured);
  return Object.freeze({
    state: "fixture_bridge_override_applied",
    effectiveConfigSources: Object.freeze([context.aiSidecar, context.aiMod]),
  });
}

async function verifyFixtureProfileUnlocked(options) {
  const context = resolveContext(options);
  const expectedScenario = options.scenario;
  const expectedSave = options.targetSave ?? DEFAULT_FIXTURE_SAVE;
  const expectedExperimentalActions = normalizeActionIds(options.experimentalActions ?? []);
  const requiredFixtureLiveLocale = normalizeFixtureLiveLocaleRequirement(options.requireFixtureLiveLocale);
  const hostSidecar = await readJson(context.hostSidecar);
  const aiSidecar = await readJson(context.aiSidecar);
  const hostMod = await readJson(context.hostMod);
  const aiMod = await readJson(context.aiMod);

  assertHostFixtureConfig(hostSidecar, expectedScenario, expectedSave, requiredFixtureLiveLocale);
  assertHostFixtureConfig(hostMod, expectedScenario, expectedSave, requiredFixtureLiveLocale);
  assertAiFixtureConfig(aiSidecar, expectedExperimentalActions);
  assertAiFixtureConfig(aiMod, expectedExperimentalActions);
  await assertSidecarBundlesAbsent(context);

  const releaseDll = join(context.releaseDir, "GameBuddy.Stardew.dll");
  const deployedDlls = [
    releaseDll,
    ...PROFILE_NAMES.map((profile) =>
      join(context.profiles, profile, "Mods", STARDEW_MOD_FOLDER, "GameBuddy.Stardew.dll"),
    ),
  ];
  const hashes = await Promise.all(deployedDlls.map(hashFile));
  if (new Set(hashes).size !== 1) throw new Error("deployed_dll_hash_mismatch");
  return Object.freeze({
    state: "profile_preflight_passed",
    fixtureScenario: expectedScenario,
    targetSave: expectedSave,
    effectiveConfigSources: Object.freeze([context.hostMod, context.aiMod]),
    dllSha256: hashes[0],
  });
}

/**
 * Reads the local fixture transaction state without changing profiles, backups,
 * locks, saves, processes, or session files. Its output is recovery advice,
 * never an authorization to delete a lock or restore a profile automatically.
 */
export async function inspectFixtureTransaction(options = {}) {
  const context = resolveContext(options);
  const requestedBackupName = options.backupName === undefined ? null : assertBackupName(options.backupName);
  const lock = await inspectTransactionLock(context);
  const discoveredBackups = await findFixtureBackups(context);
  const backupName =
    requestedBackupName ?? lock.owner?.backupName ?? (discoveredBackups.length === 1 ? discoveredBackups[0] : null);
  const backup = await inspectFixtureBackup(context, backupName);
  const configs = await Promise.all(CONFIG_TARGETS.map((target) => inspectConfigTarget(context, target)));
  const profileState = summarizeProfileState(configs);
  const processes = await inspectStardewProcesses(options.processNames ?? DEFAULT_PROCESS_NAMES);
  const hasSelectedBackup = backup.state !== "absent" && backup.state !== "not_selected";
  const transactionState =
    lock.state === "valid"
      ? "locked"
      : lock.state === "invalid"
        ? "lock_invalid"
        : hasSelectedBackup
          ? "orphaned_backup"
          : discoveredBackups.length > 1
            ? "ambiguous_backups"
            : "idle";
  const recommendation =
    transactionState === "idle"
      ? "A new fixture prepare may proceed only after its normal process/profile preflight."
      : transactionState === "orphaned_backup"
        ? `Inspect the orphaned backup '${backupName}' and explicitly restore it only when it is known to own the modified profiles.`
        : transactionState === "ambiguous_backups"
          ? "Multiple fixture backups exist without a transaction lock. Do not prepare or delete files; inspect each named backup and explicitly restore only the confirmed owner."
          : `Do not start another fixture prepare or delete the lock. Stop only known fixture processes, inspect backup '${backupName ?? "unknown"}', then use the matching restore command if its ownership is confirmed.`;
  return Object.freeze({
    state: "inspection",
    mutationPerformed: false,
    root: context.root,
    transactionState,
    transactionLock: lock,
    backup,
    discoveredBackups: Object.freeze(discoveredBackups),
    effectiveConfigSources: configs,
    profileState,
    observedProcesses: processes,
    recommendation,
  });
}

/** Restores every config exactly as it existed before prepare. */
export async function restoreFixtureProfile(options) {
  await assertNoStardewProcesses(options.processNames ?? DEFAULT_PROCESS_NAMES);
  const context = resolveContext(options);
  const backupName = assertBackupName(options.backupName);
  await assertFixtureTransaction(context, backupName);
  const backupDir = join(context.root, backupName);
  const restored = await restoreFixtureProfileUnlocked(context, backupDir, { removeBackup: options.removeBackup });
  if (options.removeBackup !== false) await endFixtureTransaction(context, backupName);
  return restored;
}

async function restoreFixtureProfileUnlocked(context, backupDir, { removeBackup = true } = {}) {
  const manifestPath = join(backupDir, "manifest.json");
  const manifest = await readJson(manifestPath);
  if (manifest.version !== 1 || !Array.isArray(manifest.entries)) throw new Error("invalid_fixture_backup_manifest");

  for (const entry of manifest.entries) {
    if (!isBackupEntry(entry)) throw new Error("invalid_fixture_backup_entry");
    const target = configPath(context, entry.profile, entry.relativePath);
    if (entry.existed) {
      const source = join(backupDir, entry.backupFile);
      const bytes = await readFile(source);
      if (sha256(bytes) !== entry.sha256) throw new Error(`fixture_backup_hash_mismatch:${entry.name}`);
      await mkdir(join(context.profiles, entry.profile, ...entry.relativePath.slice(0, -1)), { recursive: true });
      await writeFile(target, bytes);
    } else {
      await rm(target, { force: true });
    }
  }

  for (const entry of manifest.entries) {
    const target = configPath(context, entry.profile, entry.relativePath);
    if (entry.existed) {
      const bytes = await readFile(target);
      if (sha256(bytes) !== entry.sha256) throw new Error(`fixture_restore_hash_mismatch:${entry.name}`);
    } else if (await exists(target)) {
      throw new Error(`fixture_restore_absence_mismatch:${entry.name}`);
    }
  }
  if (removeBackup) await rm(backupDir, { recursive: true, force: true });
  return Object.freeze({ state: "restored", backup: backupDir, backupRemoved: removeBackup });
}

function resolveContext(options = {}) {
  // The root is resolved in exactly one shared place so a concurrent lane can
  // point its profiles and backups at private paths (see stardew-fixture-roots).
  const roots = resolveStardewFixtureRoots({ profileRoot: options.root });
  announceStardewFixtureRoots(roots);
  const profiles = options.profiles ?? roots.profilesDir;
  assertProfilesOutsideStardewSaves(profiles);
  const releaseDir = options.releaseDir ?? "E:/projects/ai-game-companion/integrations/stardew/bin/Release/net6.0";
  return Object.freeze({
    root: roots.profileRoot,
    profiles,
    releaseDir,
    hostSidecar: configPath({ profiles }, "A-host", ["GameBuddy", "config.json"]),
    aiSidecar: configPath({ profiles }, "A-ai-client", ["GameBuddy", "config.json"]),
    hostMod: configPath({ profiles }, "A-host", ["Mods", STARDEW_MOD_FOLDER, "config.json"]),
    aiMod: configPath({ profiles }, "A-ai-client", ["Mods", STARDEW_MOD_FOLDER, "config.json"]),
  });
}

/**
 * The owner ruling: no fixture transaction may touch a save the player owns, and
 * a `GameBuddyFarm_*` slot is the player's progress across bootstrap attempts.
 *
 * This transaction writes and removes config files under the resolved profile
 * root, and `restoreFixtureProfileUnlocked` removes a target for every managed
 * entry that did not exist before the run. A profile root that is, or sits
 * inside, the Stardew saves folder would therefore let a mis-pointed `--root`
 * resolve a managed target into the saves tree, so the root is refused loudly
 * here -- before any backup, write or removal -- instead of being written
 * through. Comparison is case-insensitive because Windows paths are.
 */
function assertProfilesOutsideStardewSaves(profiles) {
  const appData = process.env.APPDATA;
  if (typeof appData !== "string" || appData.length === 0) return;
  const savesRoot = resolve(join(appData, "StardewValley", "Saves")).toLowerCase();
  const containment = relative(savesRoot, resolve(profiles).toLowerCase());
  if (containment === "" || (!containment.startsWith("..") && !isAbsolute(containment)))
    throw new Error("fixture_profile_root_inside_stardew_saves");
}

function transactionLockPath(context) {
  return join(context.root, TRANSACTION_LOCK_DIRECTORY);
}

/**
 * Atomically claims exclusive ownership of the shared fixture profiles. There
 * is intentionally no automatic stale-lock deletion: an interrupted run may
 * still have a recoverable backup whose config must not be overwritten. An
 * operator must inspect/restore that backup before manually resolving it.
 */
async function beginFixtureTransaction(context, backupName) {
  await mkdir(context.root, { recursive: true });
  const lockDir = transactionLockPath(context);
  try {
    await mkdir(lockDir);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const owner = await readFixtureTransaction(lockDir);
    const suffix = owner?.backupName ? `:${owner.backupName}` : "";
    throw new Error(`fixture_transaction_locked${suffix}`);
  }
  const owner = Object.freeze({
    version: TRANSACTION_LOCK_VERSION,
    backupName,
    ownerId: randomUUID(),
    startedAtUnixMs: Date.now(),
  });
  try {
    await writeJson(join(lockDir, TRANSACTION_LOCK_FILE), owner);
  } catch (error) {
    await rm(lockDir, { recursive: true, force: true });
    throw error;
  }
  return owner;
}

async function assertFixtureTransaction(context, backupName) {
  const lockDir = transactionLockPath(context);
  const owner = await readFixtureTransaction(lockDir);
  if (owner === null) throw new Error("fixture_transaction_lock_missing");
  if (
    owner.version !== TRANSACTION_LOCK_VERSION ||
    typeof owner.ownerId !== "string" ||
    !Number.isSafeInteger(owner.startedAtUnixMs)
  ) {
    throw new Error("fixture_transaction_lock_invalid");
  }
  if (owner.backupName !== backupName) throw new Error(`fixture_transaction_lock_owner_mismatch:${owner.backupName}`);
  return owner;
}

async function endFixtureTransaction(context, backupName) {
  await assertFixtureTransaction(context, backupName);
  await rm(transactionLockPath(context), { recursive: true, force: false });
}

async function readFixtureTransaction(lockDir) {
  try {
    return await readJson(join(lockDir, TRANSACTION_LOCK_FILE));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function inspectTransactionLock(context) {
  const lockDir = transactionLockPath(context);
  if (!(await exists(lockDir))) return Object.freeze({ state: "absent", path: lockDir });
  try {
    const owner = await readFixtureTransaction(lockDir);
    if (
      owner === null ||
      owner.version !== TRANSACTION_LOCK_VERSION ||
      typeof owner.backupName !== "string" ||
      typeof owner.ownerId !== "string" ||
      !Number.isSafeInteger(owner.startedAtUnixMs)
    ) {
      return Object.freeze({ state: "invalid", path: lockDir });
    }
    return Object.freeze({
      state: "valid",
      path: lockDir,
      owner: Object.freeze({ backupName: owner.backupName, startedAtUnixMs: owner.startedAtUnixMs }),
    });
  } catch {
    return Object.freeze({ state: "invalid", path: lockDir });
  }
}

async function findFixtureBackups(context) {
  try {
    const entries = await readdir(context.root, { withFileTypes: true });
    return Object.freeze(
      entries
        .filter((entry) => entry.isDirectory() && /^[a-z0-9][a-z0-9-]{0,95}-fixture-backup$/.test(entry.name))
        .map((entry) => entry.name)
        .sort(),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return Object.freeze([]);
    throw error;
  }
}

async function inspectFixtureBackup(context, backupName) {
  if (backupName === null) return Object.freeze({ state: "not_selected", backupName: null, entries: [] });
  const backupDir = join(context.root, backupName);
  if (!(await exists(backupDir))) return Object.freeze({ state: "absent", backupName, path: backupDir, entries: [] });
  const manifestPath = join(backupDir, "manifest.json");
  let manifest;
  try {
    manifest = await readJson(manifestPath);
  } catch {
    return Object.freeze({
      state: "invalid",
      backupName,
      path: backupDir,
      reasonCode: "fixture_backup_manifest_unreadable",
      entries: [],
    });
  }
  if (manifest?.version !== 1 || !Array.isArray(manifest.entries) || !manifest.entries.every(isBackupEntry)) {
    return Object.freeze({
      state: "invalid",
      backupName,
      path: backupDir,
      reasonCode: "fixture_backup_manifest_invalid",
      entries: [],
    });
  }
  const entries = [];
  for (const entry of manifest.entries) {
    let integrity = entry.existed ? "valid" : "not_applicable";
    if (entry.existed) {
      try {
        integrity =
          sha256(await readFile(join(backupDir, entry.backupFile))) === entry.sha256 ? "valid" : "hash_mismatch";
      } catch {
        integrity = "missing";
      }
    }
    entries.push(Object.freeze({ name: entry.name, profile: entry.profile, existed: entry.existed, integrity }));
  }
  const invalid = entries.some((entry) => entry.integrity === "hash_mismatch" || entry.integrity === "missing");
  return Object.freeze({
    state: invalid ? "invalid" : "valid",
    backupName,
    path: backupDir,
    reasonCode: invalid ? "fixture_backup_file_invalid" : null,
    entries: Object.freeze(entries),
  });
}

function summarizeProfileState(configs) {
  const byName = new Map(configs.map((entry) => [entry.name, entry]));
  const pairs = [
    ["host", byName.get("host-sidecar"), byName.get("host-mod")],
    ["ai", byName.get("ai-sidecar"), byName.get("ai-mod")],
  ];
  return Object.freeze(
    pairs.map(([profile, sidecar, mod]) =>
      Object.freeze({
        profile,
        state:
          sidecar?.exists === null || mod?.exists === null
            ? "unreadable"
            : sidecar?.exists !== mod?.exists
              ? "diverged"
              : sidecar.exists && sidecar.sha256 !== mod.sha256
                ? "diverged"
                : "consistent",
      }),
    ),
  );
}

async function inspectConfigTarget(context, target) {
  const path = configPath(context, target.profile, target.relativePath);
  try {
    return Object.freeze({
      name: target.name,
      profile: target.profile,
      exists: true,
      sha256: sha256(await readFile(path)),
    });
  } catch (error) {
    if (error?.code === "ENOENT")
      return Object.freeze({ name: target.name, profile: target.profile, exists: false, sha256: null });
    return Object.freeze({
      name: target.name,
      profile: target.profile,
      exists: null,
      sha256: null,
      reasonCode: "fixture_config_unreadable",
    });
  }
}

async function readProfileConfigs(context) {
  return Object.freeze({ host: await readJson(context.hostSidecar), ai: await readJson(context.aiSidecar) });
}

function assertFormalAttachmentShape(host, ai) {
  if (
    host?.HostAutomation?.Enable !== true ||
    host?.HostFarmhandProvisioning?.Enable !== true ||
    ai?.FarmhandProvisioner?.Enable !== true
  ) {
    throw new Error("profiles_not_in_expected_formal_attachment_shape");
  }
  // The sidecar is only the transaction input. SMAPI loads the Mod-local copy,
  // which may be absent or stale before preparation; do not silently regard it
  // as a valid live attachment profile. `deployModBundle` writes the controlled
  // effective copy and `verifyFixtureProfile` proves equality before launch.
  if (
    !host.HostFarmhandProvisioning.SessionDirectory ||
    !host.HostFarmhandProvisioning.SessionToken ||
    !ai.FarmhandProvisioner.ManifestPath ||
    !ai.FarmhandProvisioner.SessionToken
  ) {
    throw new Error("profiles_missing_formal_attachment_binding");
  }
}

function assertFixtureInputs(scenario, targetSave) {
  if (!ALLOWED_FIXTURE_SCENARIOS.includes(scenario)) throw new Error("fixture_scenario_not_allowlisted");
  if (typeof targetSave !== "string" || !/^GameBuddyFixture_[A-Za-z0-9_-]{1,96}$/.test(targetSave))
    throw new Error("invalid_fixture_save");
}

function configureHost(value, scenario, targetSave, requireFixtureLiveLocale = undefined) {
  assertFixtureInputs(scenario, targetSave);
  const requiredFixtureLiveLocale = normalizeFixtureLiveLocaleRequirement(requireFixtureLiveLocale);
  const host = structuredClone(value);
  host.HostAutomation.SaveName = targetSave;
  host.HostAutomation.FixtureScenario = scenario;
  host.HostAutomation.TimeoutSeconds = 300;
  host.HostAutomation.RequireFixtureLiveLocale = requiredFixtureLiveLocale;
  host.DeniedActions = [];
  host.DeniedActionFamilies = [];
  host.ExperimentalActions = [];
  return host;
}

function configureAi(value, experimentalActions, bridgeOverride = undefined) {
  const ai = structuredClone(value);
  ai.DeniedActions = [];
  ai.DeniedActionFamilies = [];
  ai.ExperimentalActions = experimentalActions;
  if (bridgeOverride !== undefined) {
    const bridge = assertFixtureBridgeOverride(bridgeOverride);
    ai.EnableLocalBridge = true;
    ai.PipeName = bridge.pipeName;
    ai.BridgeToken = bridge.bridgeToken;
    ai.SaveId = bridge.saveId;
    ai.WorldId = bridge.worldId;
    ai.PlayerId = bridge.playerId;
    ai.CompanionId = bridge.companionId;
  }
  return ai;
}

/**
 * Trusted launcher-only override for a transaction-owned AI config. It is
 * deliberately narrow: a fresh formal manifest supplies scope and the launcher
 * supplies the pipe credentials. Nothing here accepts policy, capability,
 * model, or external credentials.
 */
function assertFixtureBridgeOverride(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "bridgeToken,companionId,pipeName,playerId,saveId,worldId" ||
    !isOpaque(value.pipeName) ||
    !isToken(value.bridgeToken) ||
    !isOpaque(value.saveId) ||
    !isOpaque(value.worldId) ||
    !isOpaque(value.playerId) ||
    !isOpaque(value.companionId)
  )
    throw new Error("invalid_fixture_bridge_override");
  return Object.freeze({ ...value });
}

function normalizeFixtureLiveLocaleRequirement(value) {
  if (value === undefined || value === "") return "";
  // Bounded BCP-47 tag: the companion language is the player's choice, so a fixture
  // requirement is any tag the Host's preference store would accept.
  if (!COMPANION_LOCALE_PATTERN.test(value)) throw new Error("invalid_fixture_live_locale_requirement");
  return value;
}

function isOpaque(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function isToken(value) {
  return typeof value === "string" && value.length >= 16 && value.length <= 256 && /^[A-Za-z0-9_-]+$/.test(value);
}

async function backupConfigs(context, backupDir) {
  const entries = [];
  for (const target of MANAGED_PROFILE_TARGETS) {
    const source = configPath(context, target.profile, target.relativePath);
    const backupFile = `${target.name}.json`;
    const existed = await exists(source);
    let digest = null;
    if (existed) {
      const bytes = await readFile(source);
      digest = sha256(bytes);
      await writeFile(join(backupDir, backupFile), bytes);
    }
    entries.push({
      name: target.name,
      profile: target.profile,
      relativePath: target.relativePath,
      backupFile,
      existed,
      sha256: digest,
    });
  }
  const manifest = Object.freeze({ version: 1, entries });
  await writeJson(join(backupDir, "manifest.json"), manifest);
  return manifest;
}

async function assertSidecarBundlesAbsent(context) {
  for (const target of SIDECAR_BUNDLE_TARGETS) {
    if (await exists(configPath(context, target.profile, target.relativePath))) {
      throw new Error(`fixture_duplicate_mod_bundle:${target.profile}`);
    }
  }
}

async function deployModBundle(context, host, ai) {
  for (const fileName of MOD_BUNDLE_FILE_NAMES) {
    const file = join(context.releaseDir, fileName);
    if (!(await exists(file))) throw new Error(`release_bundle_missing:${file}`);
  }
  for (const profile of PROFILE_NAMES) {
    const sidecarRoot = join(context.profiles, profile, "GameBuddy");
    const modRoot = join(context.profiles, profile, "Mods", STARDEW_MOD_FOLDER);
    await mkdir(sidecarRoot, { recursive: true });
    await mkdir(modRoot, { recursive: true });
    // The custom SMAPI mods root contains both paths. Remove only the managed
    // bundle files from the sidecar for this transaction; config.json
    // remains available as the transaction input and is restored separately.
    await Promise.all(MOD_BUNDLE_FILE_NAMES.map((fileName) => rm(join(sidecarRoot, fileName), { force: true })));
    for (const fileName of MOD_BUNDLE_FILE_NAMES) await cp(join(context.releaseDir, fileName), join(modRoot, fileName));
  }
  await writeJson(context.hostMod, host);
  await writeJson(context.aiMod, ai);
}

function assertHostFixtureConfig(value, scenario, targetSave, requiredFixtureLiveLocale = "") {
  if (
    value?.HostAutomation?.Enable !== true ||
    value.HostAutomation.SaveName !== targetSave ||
    value.HostAutomation.FixtureScenario !== scenario ||
    value.HostAutomation.TimeoutSeconds !== 300 ||
    value.HostAutomation.RequireFixtureLiveLocale !== requiredFixtureLiveLocale ||
    !sameStrings(value.DeniedActions, []) ||
    !sameStrings(value.DeniedActionFamilies, []) ||
    !sameStrings(value.ExperimentalActions, [])
  ) {
    throw new Error("host_fixture_config_mismatch");
  }
}

function assertAiFixtureConfig(value, experimentalActions) {
  if (
    value?.FarmhandProvisioner?.Enable !== true ||
    !sameStrings(value.DeniedActions, []) ||
    !sameStrings(value.DeniedActionFamilies, []) ||
    !sameStrings(value.ExperimentalActions, experimentalActions)
  ) {
    throw new Error("ai_fixture_config_mismatch");
  }
}

async function assertNoStardewProcesses(processNames) {
  const matches = await inspectStardewProcesses(processNames);
  if (matches.length > 0) throw new Error(`fixture_game_processes_running:${matches.join(",")}`);
}

async function inspectStardewProcesses(processNames) {
  if (!Array.isArray(processNames) || processNames.some((name) => typeof name !== "string" || name.length === 0))
    throw new Error("invalid_fixture_process_names");
  if (process.platform !== "win32") return Object.freeze([]);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const tasklist = promisify(execFile);
  const matches = [];
  for (const imageName of processNames) {
    try {
      const { stdout } = await tasklist("tasklist.exe", ["/FI", `IMAGENAME eq ${imageName}`, "/NH", "/FO", "CSV"], {
        windowsHide: true,
      });
      if (stdout.split(/\r?\n/).some((line) => line.includes(`"${imageName}"`))) matches.push(imageName);
    } catch (error) {
      // tasklist uses exit code 1 when a filter has no matching process.
      if (error?.code !== 1) throw new Error(`fixture_process_guard_failed:${imageName}:${error?.code ?? "unknown"}`);
    }
  }
  return Object.freeze(matches);
}

function assertBackupName(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,95}$/.test(value) || !value.endsWith("-fixture-backup"))
    throw new Error("invalid_fixture_backup_name");
  return value;
}

function normalizeActionIds(value) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !/^[a-z0-9_]{1,128}$/.test(item)))
    throw new Error("invalid_experimental_actions");
  return [...new Set(value)].sort();
}

function sameStrings(value, expected) {
  return (
    Array.isArray(value) && value.length === expected.length && value.every((item, index) => item === expected[index])
  );
}

function configPath(context, profile, relativePath) {
  return join(context.profiles, profile, ...relativePath);
}

function isBackupEntry(entry) {
  if (
    !entry ||
    typeof entry.name !== "string" ||
    typeof entry.profile !== "string" ||
    !Array.isArray(entry.relativePath) ||
    !entry.relativePath.every((part) => typeof part === "string" && /^[A-Za-z0-9_.-]+$/.test(part)) ||
    typeof entry.backupFile !== "string" ||
    !/^[A-Za-z0-9_.-]+\.json$/.test(entry.backupFile) ||
    typeof entry.existed !== "boolean" ||
    !(entry.sha256 === null || /^[a-f0-9]{64}$/.test(entry.sha256))
  )
    return false;
  return MANAGED_PROFILE_TARGETS.some(
    (target) =>
      target.name === entry.name &&
      target.profile === entry.profile &&
      target.relativePath.length === entry.relativePath.length &&
      target.relativePath.every((part, index) => part === entry.relativePath[index]),
  );
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function hashFile(path) {
  return sha256(await readFile(path));
}
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
