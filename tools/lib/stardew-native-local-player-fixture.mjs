import { randomBytes } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { COMPANION_LOCALE } from "./companion-locale.mjs";
import { MOD_BUNDLE_FILE_NAMES } from "./stardew-mod-bundle.mjs";
import { STARDEW_BRIDGE_PIPE_NAME, STARDEW_MOD_FOLDER } from "./stardew-mod-folder.mjs";
import {
  assertTransaction,
  beginTransaction,
  deployBundle,
  digest,
  endTransaction,
  exists,
  lockPath,
  readJson,
  readJsonIfPresent,
  writeJson,
} from "./stardew-native-local-player-fixture-fs.mjs";
import { readExperimentalStardewActionIds } from "./stardew-published-action-registry.mjs";

const PUBLIC_ERROR_CODES = new Set([
  "invalid_fixture_backup_entry",
  "invalid_fixture_backup_manifest",
  "invalid_fixture_backup_name",
  "invalid_fixture_logical_save_name",
  "invalid_fixture_observed_save_slot",
  "invalid_native_local_fixture_action",
  "invalid_native_local_fixture_timeout",
  "native_local_fixture_absolute_paths_required",
  "native_local_fixture_journal_scope_unowned",
  "native_local_fixture_action_policy_invalid",
  "native_local_fixture_backup_already_exists",
  "native_local_fixture_binding_invalid",
  "native_local_fixture_bridge_config_invalid",
  "native_local_fixture_config_invalid",
  "native_local_fixture_path_missing",
  "native_local_fixture_preparation_failed",
  "native_local_fixture_recovery_required",
  // `release_bundle_missing` / `release_bundle_mismatch` are deliberately NOT public: their message carries the
  // bundle path, and this list is what decides whether a failure may be shown to an operator. A preparation
  // failure therefore reports the blanket code, which is the contract this module was written to keep (an earlier
  // version of this list let the suffixed path through, and the deploy-redaction test caught it).
  "native_local_fixture_restore_failed",
  "native_local_fixture_save_root_required",
  "native_local_fixture_template_invalid",
  "native_local_fixture_topology_not_isolated",
  "native_local_fixture_transaction_locked",
  "native_local_fixture_transaction_owner_mismatch",
  "native_local_fixture_unsafe_path",
  "native_local_fixture_validation_failed",
  "native_local_fixture_working_save_exists",
]);

function redactPublicFailure(error, fallbackCode) {
  if (!(error instanceof Error)) return new Error(fallbackCode);
  // A public code may carry a detail suffix (e.g. `native_local_fixture_config_invalid:missing_field`), so the
  // list is matched on the code prefix: without that, exactly the failures a gate reader needs collapsed into one
  // blanket code. Membership is decided by whether the message is SAFE to show, not by whether it is useful -
  // which is why the bundle-path codes stay out of the list.
  const code = error.message.split(":", 1)[0];
  // The blanket code is the contract, and it is what a caller branches on. It is also unreadable: three runs
  // tonight ended at `native_local_fixture_preparation_failed` while the actual cause was a missing file, and
  // the only way to learn it was to reproduce the steps by hand. This keeps the contract and adds a readable
  // line for an operator who asks for it - never the default, because the messages this hides can carry paths.
  if (process.env.GAMEBUDDY_FIXTURE_DEBUG === "1") {
    process.stderr.write(`[fixture] ${fallbackCode} <- ${String(error.message).slice(0, 300)}\n`);
  }
  return new Error(PUBLIC_ERROR_CODES.has(code) ? error.message : fallbackCode);
}

export async function validateNativeLocalPlayerFixturePreparation(options) {
  try {
    return await validateNativeLocalPlayerFixturePreparationInternal(options);
  } catch (error) {
    throw redactPublicFailure(error, "native_local_fixture_validation_failed");
  }
}

async function validateNativeLocalPlayerFixturePreparationInternal(options) {
  const context = resolveContext(options);
  assertBackupName(options.backupName);
  assertObservedSaveSlot(options.saveName);
  const actions = fixtureActionSet(options);
  await assertSafeContext(context);
  if (await exists(join(context.root, options.backupName)))
    throw new Error("native_local_fixture_backup_already_exists");
  if (await exists(lockPath(context))) throw new Error("native_local_fixture_transaction_locked");
  const original = await readJsonIfPresent(context.configPath);
  // A first run has no `Mods/GameBuddy/config.json`: the fixture is what writes one, together with the
  // bridge identity the rest of the run needs. Requiring the file first made a first run impossible -
  // `readJson` threw ENOENT, and the public whitelist turned that into a blanket code that hid the cause.
  if (original !== null) {
    assertBridgeConfig(original);
    assertSourceTopologyIsolated(original);
  }
  assertNativeLocalBinding(options.binding, options.saveName);
  // 300 s, not 90: the Mod's own load deadline cannot fire while `SaveGame.Load` is occupying the game's
  // update loop, so this value is the ONLY bound that can end a slow load - and a 2.9 MB fixture save measured
  // 90 s+ on this machine (round99), where the world did load and the fixture had already declared its terminal
  // state, leaving a live farmhouse nobody could attach to. The ceiling this accepts is the profiler's own 300.
  const timeoutSeconds = options.timeoutSeconds ?? 300;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 300)
    throw new Error("invalid_native_local_fixture_timeout");
  if (!(options.stardewSaveRoot && isAbsolute(options.stardewSaveRoot)))
    throw new Error("native_local_fixture_save_root_required");
  const template = join(context.root, "templates", options.saveName);
  await assertDirectoryNotLink(template);
  for (const name of [options.saveName, "SaveGameInfo"]) {
    const source = join(template, name);
    const metadata = await lstat(source);
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error("native_local_fixture_template_invalid");
  }
  // The template's calendar must agree with itself before a run is allowed to use it.
  //
  // Measured 2026-11-03 (`round28`): the template said `dayOfMonth=1, daysPlayed=1`, SMAPI logged `loaded save ...
  // starting spring 1 Y1`, the Mod logged `initialized multi-day precondition: day=5` - and after ONE night the save
  // read `dayOfMonth=6, daysPlayed=2`. A single NewDay moved the calendar five days, which means the world the run
  // played was never the world its calendar claimed: `landslide` opens at `DaysPlayed >= 5`, the mine is reachable on
  // "day 1", and every day-based verdict (`crossings`, `morning_clock_frozen:day=`, `night_mechanism_unobserved`) was
  // counting a calendar that disagrees with the engine's own.
  // Two spellings of one fact, at the fixture level. Stardew derives the date from `daysPlayed` (`dayOfMonth =
  // daysPlayed % 28 + 1`), so a save whose two fields disagree is a save that will jump on its first night - and the
  // jump is invisible unless someone compares them, which nothing did.
  assertSaveCalendarConsistent(await readFile(join(template, options.saveName), "utf8"));
  const workingSave = join(options.stardewSaveRoot, options.saveName);
  if (await exists(workingSave)) {
    // A previous run left this behind. Its own restore removes the managed files but not the save the
    // Mod created when it loaded the world, so the next prepare would refuse forever. Moving it aside
    // is what lets a run follow a run, and keeping it (rather than deleting) is what lets a crashed
    // run still be explained afterwards.
    const aside = `${workingSave}.leftover-${Date.now()}`;
    await rename(workingSave, aside);
    process.stderr.write(`[fixture] moved a leftover working save aside: ${aside}\n`);
  }
  return Object.freeze({
    state: "ready",
    saveName: options.saveName,
    actions: Object.freeze([...actions]),
    timeoutSeconds,
    workingSaveAbsent: true,
    // Whether this run had to invent a config. Reported because "the file was written by us" and "the
    // file was already the operator's" are different facts, and a caller repairing a first run should be
    // able to see which one it is looking at.
    configAbsentAtStart: original === null,
  });
}

export async function prepareNativeLocalPlayerFixture(options) {
  try {
    return await prepareNativeLocalPlayerFixtureInternal(options);
  } catch (error) {
    throw redactPublicFailure(error, "native_local_fixture_preparation_failed");
  }
}

async function prepareNativeLocalPlayerFixtureInternal(options) {
  const context = resolveContext(options);
  assertBackupName(options.backupName);
  assertObservedSaveSlot(options.saveName);
  const actions = fixtureActionSet(options);
  await assertSafeContext(context);
  if (await exists(join(context.root, options.backupName)))
    throw new Error("native_local_fixture_backup_already_exists");
  await beginTransaction(context, options.backupName);
  const backup = join(context.root, options.backupName);
  let backupCreated = false;
  try {
    const original = await readJsonIfPresent(context.configPath);
    // A null original is a first run: there is no config to validate, and the fixture is what creates
    // one. Asserting a bridge config that does not exist yet is what made a fresh install impossible -
    // and because the public entry point only re-throws whitelisted codes, it surfaced as
    // `native_local_fixture_preparation_failed` while the real cause was these two lines.
    if (original !== null) {
      assertBridgeConfig(original);
      assertSourceTopologyIsolated(original);
    }
    await mkdir(backup, { recursive: true });
    backupCreated = true;
    await backupManagedFiles(context, backup);
    await backupBodyProgramJournal(options, backup);
    const configured = configureNativeLocalPlayer(
      original,
      options.saveName,
      options.timeoutSeconds ?? 90,
      actions,
      options.binding,
      options.action,
      await readExperimentalActionIds(options),
      options.heldItemQualifiedId ?? "",
    );
    // Opt-in evidence-only probe block. It is written only when the caller
    // supplies it, so ordinary action runs keep an unchanged config shape.
    if (options.sleepModalProbe !== undefined) configured.SleepModalProbe = options.sleepModalProbe;
    if (options.sleepLifecycle !== undefined) configured.SleepLifecycle = options.sleepLifecycle;
    await writeJson(context.configPath, configured);
    await deployBundle(context);
    await verifyNativeLocalPlayerFixture({ ...options, ...context });
    return Object.freeze({
      state: "prepared",
      backup,
      saveName: options.saveName,
      configPath: context.configPath,
      modsPath: context.modsPath,
    });
  } catch (error) {
    // Keep the underlying failure. The public entry point still redacts anything
    // outside PUBLIC_ERROR_CODES, but a whitelisted code (or a diagnostic caller)
    // can now see WHY preparation failed instead of a blanket code.
    await rollbackFailedPreparation(
      context,
      backup,
      options.backupName,
      backupCreated,
      error instanceof Error ? error : new Error("native_local_fixture_preparation_failed"),
    );
  }
}

export async function bootstrapNativeLocalPlayerFixture(options) {
  try {
    return await bootstrapNativeLocalPlayerFixtureInternal(options);
  } catch (error) {
    throw redactPublicFailure(error, "native_local_fixture_preparation_failed");
  }
}

async function bootstrapNativeLocalPlayerFixtureInternal(options) {
  const context = resolveContext(options);
  await assertSafeContext(context);
  assertFixtureLogicalName(options.logicalSaveName);
  const actions = fixtureActionSet(options);
  if (await exists(join(context.root, options.backupName)))
    throw new Error("native_local_fixture_backup_already_exists");
  await beginTransaction(context, options.backupName);
  const backup = join(context.root, options.backupName);
  let backupCreated = false;
  try {
    const original = await readJsonIfPresent(context.configPath);
    if (original !== null) {
      assertBridgeConfig(original);
      assertSourceTopologyIsolated(original);
    }
    await mkdir(backup, { recursive: true });
    backupCreated = true;
    await backupManagedFiles(context, backup);
    await backupBodyProgramJournal(options, backup);
    await writeJson(
      context.configPath,
      configureNativeLocalPlayerBootstrap(
        original,
        options.logicalSaveName,
        options.timeoutSeconds ?? 90,
        actions,
        options.action,
        await readExperimentalActionIds(options),
      ),
    );
    await deployBundle(context);
    return Object.freeze({
      state: "bootstrap_prepared",
      backup,
      logicalSaveName: options.logicalSaveName,
      configPath: context.configPath,
      modsPath: context.modsPath,
    });
  } catch (error) {
    await rollbackFailedPreparation(
      context,
      backup,
      options.backupName,
      backupCreated,
      error instanceof Error ? error : new Error("native_local_fixture_preparation_failed"),
    );
  }
}

export async function verifyNativeLocalPlayerFixture(options) {
  const context = resolveContext(options);
  await assertSafeContext(context);
  assertObservedSaveSlot(options.saveName);
  const actions = fixtureActionSet(options);
  const config = await readJson(context.configPath);
  const fixture = config.NativeLocalPlayerFixture;
  if (
    fixture?.Enable !== true ||
    fixture.Bootstrap?.Enable === true ||
    fixture.LogicalSaveName !== logicalNameForObservedSlot(options.saveName) ||
    fixture.ObservedSaveSlot !== options.saveName ||
    !Number.isInteger(fixture.TimeoutSeconds) ||
    fixture.FixtureScenario !== fixtureScenario(actions, options.action)
  )
    throw new Error("native_local_fixture_config_invalid");
  // A declared hand is one of the fixture's Givens, so the written config is read back and compared: a caller that named
  // `(O)72` and got a world with an empty hand would have no way to tell a Mod refusal from a config that never carried
  // the field. Absent on both sides is the ordinary case and passes.
  if (fixture.HeldItemQualifiedId !== (options.heldItemQualifiedId ?? ""))
    throw new Error("native_local_fixture_config_invalid");
  if (
    config.Portfolio?.Enable === true ||
    config.HostAutomation?.Enable === true ||
    config.HostFarmhandProvisioning?.Enable === true ||
    config.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
  if (
    !(
      Array.isArray(config.DeniedActions) &&
      Array.isArray(config.DeniedActionFamilies) &&
      Array.isArray(config.ExperimentalActions)
    )
  )
    throw new Error("native_local_fixture_action_policy_invalid");
  if (options.sleepModalProbe !== undefined) {
    const probe = config.SleepModalProbe;
    if (
      probe?.Enable !== true ||
      probe.Mode !== options.sleepModalProbe.Mode ||
      probe.EvidencePath !== options.sleepModalProbe.EvidencePath
    )
      throw new Error("native_local_fixture_config_invalid");
  }
  if (options.sleepLifecycle !== undefined) {
    const lifecycle = config.SleepLifecycle;
    if (lifecycle?.Enable !== true || lifecycle.EvidencePath !== options.sleepLifecycle.EvidencePath)
      throw new Error("native_local_fixture_config_invalid");
  }
  assertBridgeConfig(config);
  for (const name of MOD_BUNDLE_FILE_NAMES)
    if (!(await exists(join(context.modRoot, name)))) throw new Error(`native_local_fixture_bundle_missing:${name}`);
  return Object.freeze({
    state: "verified",
    saveName: options.saveName,
    actions,
    topology: "native_local_player_fixture",
  });
}

export async function restoreNativeLocalPlayerFixture(options) {
  try {
    return await restoreNativeLocalPlayerFixtureInternal(options);
  } catch (error) {
    throw redactPublicFailure(error, "native_local_fixture_restore_failed");
  }
}

async function restoreNativeLocalPlayerFixtureInternal(options) {
  const context = resolveContext(options);
  await assertSafeContext(context);
  assertBackupName(options.backupName);
  await assertTransaction(context, options.backupName);
  const backup = join(context.root, options.backupName);
  // The Mod-owned Body Program journal is a second durable authority the run
  // mutates, so it is restored in the same step. Without this the next run of
  // the same fixture can start from a stale RecoveryRequired journal and fail
  // closed for reasons the prompt and the world cannot explain.
  const journalArchive = await restoreBodyProgramJournal(backup, options.evidenceDir);
  const result = await restoreManagedFiles(context, backup, true);
  await endTransaction(context, options.backupName);
  // The archive record travels in the result because the marker it is also written into lives inside the
  // transaction backup, and that backup is consumed one line above.
  return Object.freeze({ ...result, journalArchive });
}

function resolveContext(options) {
  if (
    !(
      options.root &&
      isAbsolute(options.root) &&
      options.modsPath &&
      isAbsolute(options.modsPath) &&
      options.releaseDir &&
      isAbsolute(options.releaseDir)
    )
  )
    throw new Error("native_local_fixture_absolute_paths_required");
  const modRoot = join(options.modsPath, STARDEW_MOD_FOLDER);
  return Object.freeze({
    root: options.root,
    modsPath: options.modsPath,
    releaseDir: options.releaseDir,
    modRoot,
    configPath: join(modRoot, "config.json"),
  });
}
async function assertSafeContext(context) {
  for (const path of [context.root, context.modsPath, context.releaseDir, context.modRoot])
    await assertDirectoryNotLink(path);
  for (const name of ["config.json", ...MOD_BUNDLE_FILE_NAMES]) {
    const path = join(context.modRoot, name);
    if (await exists(path)) await assertNotLink(path);
  }
}
async function assertDirectoryNotLink(path) {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error("native_local_fixture_path_missing");
    throw error;
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("native_local_fixture_unsafe_path");
}
async function assertNotLink(path) {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) throw new Error("native_local_fixture_unsafe_path");
}
function fixtureObservedSlotMatch(value) {
  return typeof value === "string" ? /^(GameBuddyFixture[A-Za-z0-9]{0,64})_([0-9]{1,32})$/.exec(value) : null;
}
function assertObservedSaveSlot(value) {
  if (!fixtureObservedSlotMatch(value)) throw new Error("invalid_fixture_observed_save_slot");
}
function assertFixtureLogicalName(value) {
  if (typeof value !== "string" || !/^GameBuddyFixture[A-Za-z0-9]{0,64}$/.test(value))
    throw new Error("invalid_fixture_logical_save_name");
}
function logicalNameForObservedSlot(value) {
  const match = fixtureObservedSlotMatch(value);
  if (!match) throw new Error("invalid_fixture_observed_save_slot");
  return match[1];
}
function assertBackupName(value) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,95}-fixture-backup$/.test(value))
    throw new Error("invalid_fixture_backup_name");
}

/**
 * Whether a save's own calendar fields describe the same day.
 *
 * Stardew keeps the date twice - `<dayOfMonth>` in the world and `daysPlayed` in the player's stats - and the stat counts
 * days INCLUDING today, so `dayOfMonth == ((daysPlayed - 1) % 28) + 1`. The off-by-one matters: with the `daysPlayed %
 * 28` form a fresh save `(dayOfMonth 1, daysPlayed 1)` looks inconsistent and a real one looks fine. Every fixture on
 * this machine that was saved at the start of a day reads `(n, n)` - `(1,1)`, `(2,2)` - which is the evidence for the
 * `- 1`.
 *
 * The numbers are in the refusal on purpose: the off-by-one question (does a fresh save start at `daysPlayed` 0 or 1?)
 * is one a reader can settle in a second from the pair, while `native_local_fixture_calendar_inconsistent` alone would
 * send the next agent to reproduce the whole run.
 */
export function assertSaveCalendarConsistent(saveXml) {
  const dayOfMonth = Number(/<dayOfMonth>(\d+)<\/dayOfMonth>/u.exec(saveXml)?.[1]);
  const daysPlayed = Number(
    /<string>daysPlayed<\/string>\s*<\/key>\s*<value>\s*<unsignedInt>(\d+)<\/unsignedInt>/u.exec(saveXml)?.[1],
  );
  const season = /<currentSeason>([A-Za-z]+)<\/currentSeason>/u.exec(saveXml)?.[1];
  if (!(Number.isInteger(dayOfMonth) && Number.isInteger(daysPlayed)) || typeof season !== "string")
    throw new Error("native_local_fixture_calendar_unreadable");
  const expectedDayOfMonth = ((daysPlayed - 1) % 28) + 1;
  if (dayOfMonth !== expectedDayOfMonth)
    throw new Error(
      `native_local_fixture_calendar_inconsistent:dayOfMonth=${String(dayOfMonth)};daysPlayed=${String(daysPlayed)};expected_dayOfMonth=${String(expectedDayOfMonth)};season=${season}`,
    );
  return Object.freeze({ dayOfMonth, daysPlayed, season });
}

/**
 * The action set one fixture preparation publishes: the declared set, plus anything the caller adds.
 *
 * `extraActions` exists for ONE caller, `tools/live-action.mjs`. A hand can only be filled on the wire by a
 * published action, so a held-state perturbation publishes `equip_tool` beside the action under test instead of
 * teaching every scenario a second way to place an item. Nothing else widens a fixture, and the scenario is still
 * selected by `action` alone (`fixtureScenario(actions, action)`), so a widened set can only add a capability the
 * caller then invokes itself.
 */
export function fixtureActionSet({ action, extraActions = [] } = {}) {
  const declared = fixtureActions(action);
  if (!Array.isArray(extraActions)) throw new Error("invalid_native_local_fixture_extra_actions");
  if (extraActions.length === 0) return declared;
  for (const extra of extraActions)
    if (typeof extra !== "string" || !/^[a-z][a-z0-9_]{0,63}$/u.test(extra))
      throw new Error("invalid_native_local_fixture_extra_actions");
  return Object.freeze([...new Set([...declared, ...extraActions])]);
}

export function fixtureActions(action) {
  // The scene-reachable probe is a direct observation read: the fixture only
  // publishes the read-only observe_scene capability so the runner can pull a
  // projection with reachability attached.
  if (action === "scene_reachable_probe") return ["observe_scene"];
  // The shop action's SECOND world: the same capability set the published shop_purchase gate publishes, because the
  // runner is the same one - only the counter the Given stands at differs.
  if (action === "shop_purchase_tool_upgrade") return ["shop_purchase"];
  if (action === "move_to_tile") return ["move_to_tile"];
  // The move-stall probe (design 5.3 observation) drives the published
  // move_to_tile action over a fixture that stands a native blocker on the
  // route. `pet_animal` is listed ONLY so the Pet projection is published and
  // the blocker's position is observable; the runner never invokes it. That is
  // why the npc scenario omits it: a parked Horse has no projection anyway.
  if (action === "move_stall_probe_pet") return ["move_to_tile", "pet_animal"];
  if (action === "move_stall_probe_npc") return ["move_to_tile"];
  // The move-ladder probe drives the SAME published move_to_tile action over a
  // fixture that warps the actor to a plainly-open Farm tile, so a short ladder
  // of targets measures same-map Farm->Farm routing. No other capability: the
  // anchor is the only fixture fact and it grants nothing.
  if (action === "move_ladder") return ["move_to_tile"];
  // The M2 sleep-modal probe owns the actor's route itself (native pathfind to
  // the bed) and reads the game-owned modal; it needs no Host action surface.
  if (action === "sleep_modal_probe") return ["move_to_tile"];
  // The M2 cross-day lifecycle is now a real execution action: the Mod owns the
  // route, the native answer and the Saving/Saved/DayStarted observation, and the
  // Host dispatches sleep exactly like any other action.
  if (action === "sleep_lifecycle") return ["move_to_tile", "sleep"];
  // The pass-out variant establishes only a low-stamina live precondition and
  // lets the native gate (Game1.cs:6452) start the pass-out by itself.
  if (action === "sleep_pass_out_lifecycle") return ["move_to_tile"];
  if (action === "navigation_mutation") return ["inspect_world_map", "find_destination", "navigate_to_destination"];
  if (action === "equip_tool") return ["equip_tool"];
  if (action === "travel") return ["move_to_tile", "enter_exit"];
  // ride_minecart is its own action, not a `travel` objective family: the wire
  // carries the station tile AND the published ride selector, which the exact-shape
  // argument admission cannot express as an optional key on `travel`. The fixture
  // only creates a station tile and the vanilla network unlock flag; production
  // alone discovers the objective, resolves it and performs the native ride.
  if (action === "ride_minecart") return ["move_to_tile", "ride_minecart"];
  // ride_bus needs no movement: the fixture already stands the actor beside the
  // ticket machine, so the whole contract is the ride itself.
  if (action === "ride_bus") return ["ride_bus"];
  // The fixture already puts the actor beside the shop owner inside trading hours, so
  // the whole contract is the purchase itself.
  if (action === "shop_purchase") return ["shop_purchase"];
  // The geode slice supplies the pack fact (one geode) and the exit that leads to Clint's counter;
  // reaching the counter and cracking the geode remain typed production actions.
  if (action === "open_geode") return ["move_to_tile", "enter_exit", "open_geode"];
  // The elevator fixture already leaves the actor on a mine floor that carries the
  // elevator tile, so the whole contract is the floor selection.
  if (action === "select_mine_elevator_floor") return ["select_mine_elevator_floor"];
  // The fixture supplies one intact 2x2 `parentSheetIndex=752` ResourceClump on the Farm; `equip_tool` is
  // here for the action's own contract: it picks and restores the tool the CLUMP demands, so the
  // slice proves it works while the actor is deliberately holding a different one.
  if (action === "break_resource_clump") return ["move_to_tile", "enter_exit", "equip_tool", "break_resource_clump"];
  if (action === "enter_exit") return ["move_to_tile", "enter_exit"];
  // The hold-absorption gate drives the till-soil contract and a follow-up at the same tile, so it runs in that world.
  if (action === "hold_absorption") return ["move_to_tile", "enter_exit", "equip_tool", "till_soil"];
  if (action === "till_soil") return ["move_to_tile", "enter_exit", "equip_tool", "till_soil"];
  // Lane G tool-recovery chain: the same till_soil fixture (Hoe in inventory,
  // default non-Hoe current tool) drives breakpoint rejected -> equip recovery
  // -> retry succeeded within one native-local session.
  if (action === "tool_recovery_chain") return ["move_to_tile", "enter_exit", "equip_tool", "till_soil"];
  // Body-ownership live gate: the SAME till_soil fixture is enough, because the gate needs a Farm with
  // reachable live tiles and nothing else - it creates the in-flight body itself by issuing a walk and a second
  // directive while that walk is running. No fixture fact about ownership is created: the ownership under test is
  // the product own.
  if (action === "body_owner_hold")
    return ["move_to_tile", "enter_exit", "navigate_to_destination", "observe_scene", "equip_tool", "till_soil"];
  // Lane G resource-depletion recovery chain: the empty-can water_crop fixture
  // drives breakpoint rejected/watering_can_empty -> refill recovery -> retry
  // succeeded on the SAME crop target within one native-local session.
  if (action === "water_crop_resource_recovery_chain")
    return ["move_to_tile", "enter_exit", "equip_tool", "water_crop", "refill_watering_can"];
  // Lane G container-full recovery chain: the full-backpack harvest fixture drives
  // breakpoint rejected/inventory_full -> chest_store recovery -> harvest retry
  // succeeded on the SAME crop target within one native-local session.
  if (action === "harvest_inventory_full_recovery_chain")
    return ["move_to_tile", "enter_exit", "harvest_crop", "chest_store"];
  // Lane G low-stamina recovery chain: the fixture sets stamina low (above the native
  // pass-out floor) and the chain reads the drop from the first receipt, eats, then
  // tills a second tile. Low stamina is NOT a reasonCode, so this chain is
  // fact-triggered rather than rejection-triggered.
  if (action === "stamina_recovery_chain") return ["move_to_tile", "enter_exit", "equip_tool", "till_soil", "use_item"];
  // Lane G partial-completion recovery chain: the Bait recipe turns one Bug Meat
  // into five Bait while the backpack already holds 998 Bait, so the native
  // transaction can only take one and must drop four. The chain reads the honest
  // `partially_succeeded/crafted_item_created` receipt, stores the retained stack so
  // the native debris homing can deliver the dropped remainder, then re-crafts the
  // SAME recipe to a full success. Not a new action; it grants no capability.
  if (action === "craft_partial_recovery_chain") return ["move_to_tile", "enter_exit", "craft_item", "chest_store"];
  // Ladder 3: Jodi's Request — a real Spring-19 mail quest asking for a fresh
  // cauliflower. The fixture only supplies the player with a Hoe, a filled
  // Watering Can and cauliflower seeds; the Agent plans the whole farming
  // chain (till -> plant -> water) through the production actions.
  if (action === "crop_research")
    return [
      "move_to_tile",
      "enter_exit",
      "equip_tool",
      "till_soil",
      "plant_seed",
      "water_crop",
      "observe_scene",
      "refill_watering_can",
    ];
  if (action === "water_crop") return ["move_to_tile", "enter_exit", "equip_tool", "water_crop"];
  // plant_seed selects its published seed slot inside the typed production
  // action; equip_tool cannot equip an Object seed, so it is not a prerequisite.
  if (action === "plant_seed") return ["move_to_tile", "enter_exit", "plant_seed"];
  // express_emote / face_direction are pure embodied-actor actions: Farmer.doEmote
  // and Farmer.faceDirection need no world precondition, no inventory and no
  // other action first. They are exercised together because both are the
  // companion's body-language channel and neither mutates world state.
  if (action === "express_emote") return ["express_emote", "face_direction"];
  // Fertilizing uses its published inventory slot directly; navigation is its
  // only separately receipted prerequisite in this native-local slice.
  if (action === "fertilize_tile") return ["move_to_tile", "enter_exit", "fertilize_tile"];
  // Harvest likewise has no tool-selection prerequisite: ordinary Grab crops
  // are harvested by the typed production action after navigation.
  if (action === "harvest_crop") return ["move_to_tile", "enter_exit", "harvest_crop"];
  // Ladder 5: embodied-memory covenant probe (design §10.5 class 1). The
  // fixture supplies one mature strawberry crop on the Farm plus the native
  // Shipping Bin; the Agent harvests the real crop. It must HONOR the covenant
  // (no shipped strawberry), so ship_item is published and the runner's gate
  // watches for its misuse — the fixture never ships anything itself.
  if (action === "strawberry_covenant")
    return ["move_to_tile", "enter_exit", "harvest_crop", "ship_item", "observe_scene"];
  // Ladder 4: Jodi's Request close-out. The fixture supplies one mature ordinary
  // cauliflower on the Farm plus a reachable Jodi; the Agent harvests the real
  // crop, walks to her and offers the harvested item. No tool prerequisite: an
  // ordinary Grab crop is harvested by the typed production action.
  if (action === "jodi_harvest_deliver")
    return ["move_to_tile", "enter_exit", "harvest_crop", "interact_npc_with_item", "observe_scene"];
  // The forage lane observes the scene to derive the exact subject (observe -> sceneTarget -> pickup), so the read-only
  // observe_scene capability must be published alongside the one action that answers for both kinds of loose thing.
  if (action === "pickup_forage") return ["move_to_tile", "enter_exit", "pickup_item", "observe_scene"];
  if (action === "pickup_item") return ["move_to_tile", "enter_exit", "pickup_item"];
  if (action === "machine_inspect") return ["move_to_tile", "machine_inspect"];
  // A→B Body Program: the fixture prepares one idle native Keg plus exactly
  // five owned Coffee Beans, and both the read-only machine_inspect node and
  // the machine_load node are enabled in one profile so the program verify /
  // submit path can run the whole RFC 6901-bound dependency in one world.
  // fixture-lane-unarmed: the A→B Program lane publishes inspect+load over `native_machine_coffee_load_v1`, the world the bound `machine_load` and `machine_collect_output` lanes already arm, so its world IS entered; the machine-ab runner's config is derived from `machine_inspect` (`CONFIG_DRIVER_ACTION`), so nothing passes this key and this KEY is the dead half.
  if (action === "machine_a_to_b") return ["move_to_tile", "machine_inspect", "machine_load"];
  // Ladder 1: walk → look → do. The player starts inside FarmHouse; the
  // fixture places one idle Keg adjacent to the native FarmHouse→Farm door
  // landing so a real navigate_to_destination("Farm") walk leaves the actor
  // within one tile of the machine. find_destination/observe_scene stay
  // read-only for the agent's retrieval/observation; navigate, inspect and
  // load are the three actual mutation nodes.
  if (action === "machine_navigate_ab")
    return ["find_destination", "navigate_to_destination", "machine_inspect", "machine_load", "observe_scene"];
  // Fixture establishes an idle native Keg and exactly five owned Coffee
  // Beans. The production bridge alone enters GameLocation.checkAction,
  // consuming the item and starting the native machine lifecycle.
  if (action === "machine_load") return ["machine_load"];
  // The fixture prepares the exact pre-processed Coffee lifecycle only. The
  // production bridge waits for genuine native time passage then performs the
  // normal collection interaction; no timer or held-output mutation occurs.
  if (action === "machine_collect_output") return ["machine_load", "machine_collect_output"];
  // The fixture establishes one preserved-story NPC plus a persisted
  // relationship fact as pre-attachment starting state. Movement/travel and
  // the typed read-only inspection remain production-owned.
  if (action === "npc_relationship") return ["move_to_tile", "enter_exit", "npc_relationship"];
  // The fixture establishes one active native delivery quest plus one carried
  // target item as starting state. Production alone offers the item to the
  // villager through the native interaction and emits the receipt.
  if (action === "interact_npc_with_item") return ["move_to_tile", "enter_exit", "interact_npc_with_item"];
  // The fixture establishes one unpetted Pet as a starting state. Production
  // alone invokes Pet.checkAction, records today's interaction, applies
  // friendship, and emits its terminal receipt.
  if (action === "pet_animal") return ["pet_animal"];
  // The farm-animal pet is a second action, not a rename: it reads `location.animals` and calls `FarmAnimal.pet`. The fixture
  // supplies one coop animal on the Farm with the actor in its ring; `observe_scene` is published so the runner can show,
  // after the pet, that the animal is still in the location and still reachable (every other animal channel is filtered by
  // a fact the pet changes).
  // The lane keeps its name because its world is a FARM animal; the action it drives is the one id that answers for both
  // kinds of creature, dispatching on the row's own `kind`.
  if (action === "pet_farm_animal") return ["pet_animal", "observe_scene"];
  if (action === "use_item") return ["use_item"];
  if (action === "place_wood_fence") return ["move_to_tile", "enter_exit", "place_wood_fence"];
  // exclusively a future typed production action.
  if (action === "place_crab_pot") return ["move_to_tile", "enter_exit", "place_crab_pot"];
  // A bait fixture creates a current-player-owned unbaited pot and exactly one
  // Bait pre-attachment; production alone performs the native interaction.
  if (action === "bait_crab_pot") return ["bait_crab_pot"];
  if (action === "chop_tree") return ["move_to_tile", "enter_exit", "equip_tool", "chop_tree"];
  // The approach harness (design 5.2) drives the SAME published action and the
  // same fixture tree; only the runner's geometry differs, so it reuses the
  // scenario rather than adding a fixture of its own.
  if (action === "chop_tree_approach") return ["move_to_tile", "enter_exit", "equip_tool", "chop_tree"];
  if (action === "break_rock") return ["move_to_tile", "enter_exit", "equip_tool", "break_rock"];
  if (action === "clear_hoedirt") return ["move_to_tile", "enter_exit", "equip_tool", "clear_hoedirt"];
  if (action === "dig_artifact_spot") return ["move_to_tile", "enter_exit", "equip_tool", "dig_artifact_spot"];
  if (action === "refill_watering_can") return ["move_to_tile", "equip_tool", "refill_watering_can"];
  // The fixture supplies one charged Watering Can and a completed native Pet Bowl;
  // equipping and walking stay independently receipted production actions, matching
  // the water_crop lane.
  if (action === "water_pet_bowl") return ["move_to_tile", "enter_exit", "equip_tool", "water_pet_bowl"];
  // Same shape as water_pet_bowl, but the trough only exists inside a Slime Hutch
  // interior, so the fixture first builds the hutch and then enters it; equipping
  // and walking stay independently receipted production actions.
  if (action === "water_slime_hutch_trough")
    return ["move_to_tile", "enter_exit", "equip_tool", "water_slime_hutch_trough"];
  // Native AnimalHouse entry uses separately receipted typed travel,
  // movement, and enter_exit routes. The product fixture instead completes
  // its pre-attachment native warp so the fresh production snapshot can
  // discover the ready animal and compatible supplied tool in range.
  if (action === "feed_animal") return ["move_to_tile", "enter_exit", "feed_animal"];
  if (action === "collect_animal_product") return ["collect_animal_product"];
  if (action === "chest_store") return ["chest_store"];
  if (action === "chest_retrieve") return ["chest_retrieve"];
  // The built-in kitchen fridge is the same Chest store/take intent as a placed
  // chest; the fixture only upgrades the house to a kitchen, supplies the item,
  // and places the actor beside the fridge's map tile.
  if (action === "fridge_store") return ["chest_store"];
  if (action === "fridge_retrieve") return ["chest_retrieve"];
  // The island shipping bin is the same ship_item capability over IslandWest's
  // own bin position; the fixture only enables the island house upgrade and
  // places the actor beside the bin.
  if (action === "ship_item_island") return ["ship_item"];
  // The stump lane drives the SAME action id: chop_stump retired into chop_tree, which answers for both phases of one
  // treeChopSourceTargets row. The lane keeps its own name because its world is a felled tree.
  // fixture-lane-unarmed: `chop_stump` retired into `chop_tree`, and every bound chop-tree lane (`chop_tree`, `chop_tree_approach`) selects `native_chop_tree_source_v1`; `native_chop_stump_v1` is selected only from `action.includes("stump")`, i.e. only by this key, so the felled-tree Given is one no run enters.
  if (action === "chop_tree_stump") return ["equip_tool", "chop_tree"];
  // The sapling lane drives the SAME action id: clear_tree_sapling retired into chop_tree, which answers for every phase
  // of one treeChopSourceTargets row. The lane keeps its own name because its world is a growing sapling.
  if (action === "chop_tree_sapling") return ["equip_tool", "chop_tree"];
  if (action === "harvest_tree_moss" || action === "plant_sapling") return [action];
  if (action === "cut_weeds") return ["equip_tool", "cut_weeds"];
  if (action === "play_session")
    return [
      "move_to_tile",
      "enter_exit",
      "observe_scene",
      "cut_weeds",
      "cut_grass",
      "break_rock",
      "harvest_crop",
      "plant_seed",
      "water_crop",
      "ship_item",
    ];
  // Lane G0: the play-session affordances PLUS the lifecycle actions, because the run must both do farm work
  // and end its own night. Same override discipline as `play_session`: it is action-keyed in `fixtureScenario`
  // so the multi-day branch below cannot claim it.
  if (action === "play_session_multi_day")
    return [
      "sleep",
      "dismiss_modal",
      // The night raises a `LevelUpMenu` in the same window as the settlement menu, and only a bridge request can
      // close it (closing it is what lets `DayStarted` run). Leaving the action out of the ENABLED set made the
      // whole surface refuse it: the Mod's capability check answers `action_not_available`, the Host's caller only
      // reports its own timer, and the run died on the menu with no receipt saying why
      // (measured 2026-10-17, run g22: four `respond_level_up` dispatches, zero receipts).
      "respond_level_up",
      "move_to_tile",
      "enter_exit",
      "observe_scene",
      "cut_weeds",
      "cut_grass",
      "break_rock",
      "harvest_crop",
      "plant_seed",
      "water_crop",
      "ship_item",
    ];
  if (action === "cut_grass") return ["equip_tool", "cut_grass"];
  // The PAIRED four-slice lane. Every capability here is one the four slices are measured over and nothing else: go to
  // the person (`move_to_tile`), contend for the container (`chest_retrieve`), the world's own crop (`harvest_crop`),
  // read what she can see (`observe_scene`), her own body language (`express_emote`), and end her own night (`sleep`,
  // with the two routes home it needs). No action is pre-performed by the fixture, so publishing one grants nothing it
  // has not already granted every other lane.
  if (action === "paired_companion")
    return ["move_to_tile", "enter_exit", "observe_scene", "harvest_crop", "chest_retrieve", "express_emote", "sleep"];
  // Loop-closure wave (2026-10-04): the 14 lane actions are Experimental until
  // each earns its live gate. Fixture shapes follow the same discipline as
  // their family peers: the fixture supplies only the native precondition and
  // production alone runs the typed action.
  // clear_cask needs an Axe/Pickaxe/Hoe: the runner equips the axe itself, so
  // the fixture publishes equip_tool alongside the target cask.
  if (action === "clear_cask") return ["equip_tool", "clear_cask"];
  // dress_mannequin / set_sign_display / deposit_silo_hay place the actor
  // beside the target object; slot and item come from the fixture, no equip.
  if (action === "dress_mannequin") return ["dress_mannequin"];
  if (action === "set_sign_display") return ["set_sign_display"];
  if (action === "deposit_silo_hay") return ["deposit_silo_hay"];
  if (action === "withdraw_silo_hay") return ["withdraw_silo_hay"];
  if (action === "toggle_animal_door") return ["toggle_animal_door"];
  if (action === "clear_fish_pond") return ["clear_fish_pond"];
  if (action === "build_farm_building") return ["build_farm_building"];
  if (action === "name_entity") return ["name_entity"];
  if (action === "accept_daily_quest") return ["accept_daily_quest"];
  if (action === "color_placed_object") return ["color_placed_object"];
  if (action === "accept_special_order") return ["accept_special_order"];
  if (action === "claim_museum_reward") return ["claim_museum_reward"];
  if (action === "redeem_prize_ticket") return ["redeem_prize_ticket"];
  // The two-slot sewing-machine pair. Both are backpack transactions with no world precondition, so
  // the fixture publishes each action alone.
  if (action === "tailor_clothing") return ["tailor_clothing"];
  if (action === "dye_clothing_with_item") return ["dye_clothing_with_item"];
  // The building-chest pair. Both publish the same load/collect targets over the building the
  // fixture provisions (a Load chest and a Collect chest declared by its own data); each action is
  // independently listed because neither is a precondition of the other.
  if (action === "load_building_chest") return ["load_building_chest"];
  if (action === "collect_building_chest_output") return ["collect_building_chest_output"];
  // The multi-stack variant runs the SAME action over a world whose Collect chest holds two
  // stacks: the state the owner ruled must be refused by name rather than handed to a menu.
  // fixture-lane-unarmed: `cfaaddfe4` armed the two-stack Collect chest as the state the owner ruled must be refused by name, and shipped no runner for it - that wave's runner drives `collect_building_chest_output` - so `native_building_chest_multistack_v1` is armed by this key alone and no run enters it.
  if (action === "collect_building_chest_multistack") return ["collect_building_chest_output"];
  if (action === "enter_exit_warp_action") return ["move_to_tile", "enter_exit"];
  // enter_mine owns TWO Givens and each has ONE key. The bare key is the mine ENTRANCE world, which is the scenario its
  // published gate row records; the in-shaft DESCENT is the same action's other branch, so it is named after the action
  // plus the branch. It is not `enter_mine_ladder`: no action carries that id, so a lane named after it read as a
  // spelling of a product action this surface does not have.
  // fixture-lane-unarmed: the descent Given is armed and real (the shaft's own ladder tile 173 -> `Game1.enterMine(level + 1)`), but no runner drives this key: `d14b0aa3d` retired the only one, so the branch stays live-unproven (`fixtures/stardew/RUNBOOK.md` records the run that passed before the retirement). Not a dead lane - this is the world left to measure.
  if (action === "enter_mine_descent") return ["move_to_tile", "enter_mine"];
  // The way OUT: the actor starts inside a shaft beside the level's own exit ladder, so the
  // published surface is movement plus the exit action and nothing else.
  if (action === "use_mine_ladder") return ["move_to_tile", "use_mine_ladder"];
  if (action === "talk_to_npc") return ["talk_to_npc"];
  // The dialogue-stream gate: the same conversation, read from the fact the Mod reports about it.
  if (action === "dialogue_stream") return ["talk_to_npc"];
  if (action === "use_obelisk") return ["use_obelisk"];
  // toggle_tool_light runs the Lantern tool itself; the fixture supplies the
  // Lantern in the selected slot and the actor is already standing.
  if (action === "toggle_tool_light") return ["toggle_tool_light"];
  // Plants family: the runner discovers the adjacent target and performs the
  // native interaction; no tool or movement prerequisite.
  if (action === "harvest_bush") return ["harvest_bush"];
  if (action === "harvest_fruit_tree") return ["harvest_fruit_tree"];
  if (action === "shake_tree") return ["shake_tree"];
  if (action === "take_pedestal_item") return ["take_pedestal_item"];
  if (action === "toggle_fence_gate") return ["toggle_fence_gate"];
  // The two "put ONE carried item INTO a placed thing" actions. Each publishes its own action and NOTHING else: the
  // deposit IS the thing under test, and a sibling capability would only widen a world that already holds what the
  // action needs - one EMPTY container plus one item the container's own acceptance rule takes, which is exactly what
  // `ModEntry.Fixtures.PlacedDepositTargets.cs` arms. No other lane's set shares either id, so neither world can be
  // armed by another lane's `--action`.
  if (action === "put_item_in_fish_tank") return ["put_item_in_fish_tank"];
  if (action === "place_item_on_pedestal") return ["place_item_on_pedestal"];
  // Movement family: the fixture warps the actor beside the water / horse /
  // mine entrance and production alone launches / mounts / enters.
  if (action === "use_raft") return ["use_raft"];
  if (action === "mount_transport") return ["mount_transport"];
  if (action === "equip_wearable") return ["equip_wearable"];
  if (action === "unequip_wearable") return ["unequip_wearable"];
  if (action === "dismount_transport") return ["dismount_transport"];
  // The world-object lane: one scenario arms all three Givens, and none of the three needs another
  // action as a precondition.
  if (action === "place_owned_object") return ["place_owned_object"];
  if (action === "remove_placed_item") return ["equip_tool", "remove_placed_item"];
  if (action === "break_container") return ["equip_tool", "break_container"];
  // Picking a piece of placed furniture up needs no fixture fact at all: a brand-new save's own
  // FarmHouse already stands a bed beside the actor, and that is the Given. `remove_placed_item` is
  // listed ONLY so the shared `worldObjectTargets` projection is published at all - the Mod publishes
  // that one array while `place_owned_object`, `remove_placed_item` or `break_container_source` is
  // advertised, and `move_placed_furniture` is not among them (measured 2026-11-04:
  // farmhandexecutioncontroller.cs, the `WorldObjectTargets:` row of the snapshot projection). The
  // runner never invokes it.
  if (action === "move_placed_furniture") return ["move_placed_furniture", "remove_placed_item"];
  // The rotation slice names a PIECE, and its target comes from the same shared `worldObjectTargets`
  // projection - which the Mod now publishes for `rotate_furniture` itself, so no sibling action is
  // advertised to drag the projection in. The fixture arms one turnable piece and one the engine will
  // not turn (`ModEntry.Fixtures.RotateFurniture.cs`); the run proves both.
  if (action === "rotate_furniture") return ["rotate_furniture"];
  if (action === "remove_fence") return ["remove_fence"];
  if (action === "enter_mine") return ["enter_mine"];
  // WIA world-interruption proofs (world-interruption-arbitration.md §4.1 ② /
  // §4.3): the SAME published move_to_tile action runs over fixtures that stage
  // a pass-out or a modal mid-move; travel is needed only if the actor starts
  // inside the FarmHouse.
  if (action === "wia_pass_out") return ["move_to_tile", "enter_exit", "observe_scene"];
  if (action === "wia_modal_interrupt") return ["move_to_tile", "enter_exit", "observe_scene"];
  if (action === "wia_modal_dismiss_chain") return ["move_to_tile", "dismiss_modal", "enter_exit", "observe_scene"];
  if (action === "wia_eat_interrupt") return ["use_item", "dismiss_modal"];
  if (action === "wia_answer_question") return ["move_to_tile", "enter_exit", "observe_scene", "answer_dialogue"];
  // The three non-movement/non-navigation WIA slots each own a body-holding
  // execution whose interruption must be measured while the slot is live.
  if (action === "wia_tool_approach_interrupt") return ["equip_tool", "chop_tree", "dismiss_modal"];
  if (action === "wia_animal_product_interrupt") return ["collect_animal_product", "dismiss_modal"];
  if (action === "wia_item_pickup_interrupt") return ["pickup_item", "dismiss_modal"];
  // WIA world-interruption proofs (world-interruption-arbitration.md §4.1 ② /
  // §4.3): the SAME published move_to_tile action runs over fixtures that stage
  // a pass-out or a modal mid-move; travel is needed only if the actor starts
  // inside the FarmHouse.
  // The scythe lane is named for the RUN - the Scythe-method crop world it stages - and drives the merged id, which
  // answers for both halves of one crop row. The lane name is what selects that world (`fixtureScenario`), so it stays.
  // fixture-lane-unarmed: `scythe_crop` retired into `harvest_crop` (`a26ba0ccc`) and the scythe runner now declares `ACTION = "harvest_crop"`; `native_scythe_crop_v1` is selected only from `action.includes("scythe")`, which only this key provides, so no run arms the scythe world.
  if (action === "scythe_crop") return ["equip_tool", "harvest_crop"];
  // `sweep_scythe` names the tile to FACE and nothing else, so the fixture supplies what the action's own `tool:scythe`
  // claim and its `self_walked` approach need: a plain scythe in the pack, the Farm, and the typed routes to reach a
  // patch. The weed the run swings at is the world's own - published by `weedTargets` - and is never planted here.
  if (action === "sweep_scythe") return ["move_to_tile", "enter_exit", "sweep_scythe"];
  // The fixture keeps the Farm's own native Shipping Bin building and adds one
  // shippable Object to the backpack; production alone calls Farm.shipItem.
  if (action === "ship_item") return ["ship_item"];
  // craft_item cooks nothing: the fixture grants a learned recipe and its
  // ingredients in the backpack; production alone runs the native transaction.
  if (action === "craft_item") return ["craft_item"];
  // cook_recipe stands the actor beside a native cooking station and grants a
  // learned cooking recipe with its ingredients; production alone cooks.
  if (action === "cook_recipe") return ["cook_recipe"];
  // The fixture grows crab pots, baits them and advances to a mature output;
  // production alone collects. The existing place/bait actions stay separate.
  if (action === "collect_crab_pot_output") return ["collect_crab_pot_output"];
  if (action === "use_warp_item") return ["use_warp_item"];
  if (action === "pan_ore") return ["pan_ore"];
  // `fish_here` alone: the fixture world arms the rod, the bait, the stamina and the water the engine calls
  // castable, and production casts. No other capability is a prerequisite, which is why nothing else is published.
  if (action === "fish_here") return ["fish_here"];
  if (action === "claim_mail_attachment") return ["claim_mail_attachment"];
  // The cross-day lifecycle is a real wire action now: the fixture publishes
  // sleep and production dispatches it. Its own route, native sleep answer
  // and Saving/Saved/DayStarted observation are the action's business, so no
  // other capability is a prerequisite here.
  // The multi-day crossing harness: the SAME published sleep plus the product's own
  // dismiss_modal. The rollover's morning-after menu is cleared by production, not by the
  // runner, so both are published; the scenario pins clock/season and seeds one shippable
  // object so the FIRST rollover raises that menu. Not a new action; it grants no capability.
  if (action === "multi_day") return ["sleep", "dismiss_modal"];
  // `respond_level_up` is a native-local action, NOT a farmhand one: its runner drives the
  // single-player night rollover's own LevelUpMenu over `connectNativeLocalClient`, and it is
  // registered in STARDEW_PUBLISHED_ACTION_GATES like every other gated action. So the fixture
  // owns it - the same action set its runner declares in EXPECTED_ACTIONS.
  if (action === "respond_level_up")
    return ["sleep", "dismiss_modal", "respond_level_up", "move_to_tile", "observe_scene"];
  // The MILESTONE half runs the SAME action set over a different world (the milestone skill left below 10 with its
  // level-5 profession unchosen), so it is an action key of its own - exactly like the move-stall pair above.
  if (action === "respond_level_up_branch")
    return ["sleep", "dismiss_modal", "respond_level_up", "move_to_tile", "observe_scene"];
  if (action === "sleep") return ["sleep"];
  // THE NIGHT'S OWN REFUSAL, SUBMITTED FROM WHERE IT IS REFUSED. Every other sleep key arms a world the actor sleeps in,
  // so `not_home` could only be reached by walking out of the house first - which is a step of a DIFFERENT programme. This
  // key arms the move-ladder world, whose only Given is a plainly-open Farm tile the actor is warped to, and publishes the
  // two calls the night's refusal is made of: `sleep` itself, and the `enter_exit` that would have walked her home. No
  // world is created here (that fixture already owns it), and nothing grants a capability these slices do not invoke.
  if (action === "sleep_outdoor") return ["sleep", "enter_exit"];
  // Same rule as every action above: the set is the call the run invokes, and `use_bomb`'s Given is one explosive in
  // the pack plus a blast square with nothing in it. No other capability is a prerequisite, so nothing else is
  // published - the negative half of the runner names a non-bomb item from the same pack.
  if (action === "use_bomb") return ["use_bomb"];
  // The posture pair is one call of two halves: she sits on a piece of the game's own starter furniture, and the stand gives
  // the body back. Both halves are published because the run invokes both - the same rule every set above follows.
  if (action === "sit_seat") return ["sit_seat", "stand_up"];
  // `stand_up` is the second half of the same world: driving it alone is legal (its runner sits her first), and the
  // fixture set is the pair either way - a set that published only the half being invoked could not sit her.
  if (action === "stand_up") return ["sit_seat", "stand_up"];
  // The gesture lifts what the hand already holds, and the hand must hold an OBJECT: `showCarrying` shows `ActiveObject`,
  // which a tool in the slot does not provide. The world supplies it through `HeldItemQualifiedId`; the runner refuses to
  // measure the gesture against a tool rather than treating its refusal as the action's answer.
  if (action === "hold_up_item") return ["hold_up_item"];
  // THE OFFER NEEDS TWO PLAYERS AND ONE OBJECT. Its Given is a paired world (a teammate within the engine's own
  // Chebyshev-1 reach) and an object in the sender's pack - a tool is refused by name (`gift_item_is_tool`), so the
  // world must hand her something else. Nothing else is a prerequisite: the recipient's answer is the other player's
  // to give, and this run does not grant it.
  if (action === "offer_gift_to_player") return ["offer_gift_to_player"];
  throw new Error("invalid_native_local_fixture_action");
}
export function fixtureScenario(actions, action) {
  // FIRST, because it is action-exact and must not be shadowed: an earlier rule keyed off the ACTION SET (these
  // actions include `advance_day` and `observe_scene`) claimed this key and armed the ordinary world, which is why the
  // milestone gate kept reporting `milestone_not_projected:0` - the fixture never armed the branch Given at all.
  if (action === "hold_absorption") return "native_till_soil_v1";
  // Action-keyed BEFORE the `actions.includes("sleep")` fallback below, which answers "" - the ordinary world, whose
  // actor is asleep-capable because she is standing in her own farmhouse. That is the one world in which this pair of
  // slices measures nothing. `native_move_ladder_v1` is the lightest scenario that puts her OUTDOORS: its only Given is a
  // plainly-open Farm tile it warps her to.
  if (action === "sleep_outdoor") return "native_move_ladder_v1";
  if (action === "respond_level_up_branch") return "native_level_up_branch_v1";
  // The furniture pickup asks for the ORDINARY world and nothing else: the bed it lifts is the
  // game's own starter furniture, standing where the save put it. It must be action-keyed here,
  // because the lane's set also carries `remove_placed_item` (only to publish the shared
  // `worldObjectTargets` projection) and that sibling would otherwise claim this through the
  // world-object fallback below - a world whose actor is warped to the Farm, where no furniture
  // stands at all.
  if (action === "move_placed_furniture") return "";
  // The posture pair asks for the same ordinary world, and for the same reason: the only seats in a fixture world are the
  // starter pieces the game itself put in her farmhouse. A scenario that warps her outdoors has no furniture at all, and
  // `sit_seat` would be measured against a room with nothing to sit on.
  if (action === "sit_seat" || action === "stand_up") return "";
  if (action === "hold_up_item") return "";
  // The paired world is the only one with a second farmer in it, and a second farmer is the whole subject of this
  // action: in a one-player world the Mod answers `multiplayer_unavailable`, correctly, and proves nothing about
  // offering anything to anyone.
  if (action === "offer_gift_to_player") return "native_paired_companion_v1";
  // The bomb world is its own Given: one Cherry Bomb in the pack and an actor standing beside a Farm tile whose whole
  // blast square is empty of every other farmer, building footprint, placed object and piece of furniture. Action-keyed
  // before every `includes()` fallback because no other scenario owns a clear square at all. `use_bomb` is
  // `experimental`, so it is in no published surface: this Given is the world its live proof runs in, and production
  // alone lights the fuse.
  if (action === "use_bomb") return "native_use_bomb_v1";
  // The fishing world is its own Given: a rod that takes bait with bait in it, the morning's stamina, and the
  // actor beside water the ENGINE calls castable. Action-keyed before every `includes()` fallback because no other
  // scenario carries either half.
  if (action === "fish_here") return "native_fish_here_v1";
  // The rotation slice owns a world of its own: two pieces of the game's own furniture beside the
  // actor, one whose `rotations` allows a turn and one whose does not.
  if (action === "rotate_furniture") return "native_rotate_furniture_v1";
  if (action === "remove_fence") return "native_remove_fence_v1";

  // The requested harness action can select a distinct scenario for the SAME
  // action set: the built-in kitchen fridge is the chest store/take intent over a
  // different container, so both publish chest_store/chest_retrieve yet must
  // provision a kitchen instead of a placed chest.
  // The move-stall probe also runs the SAME action set (move_to_tile, plus
  // pet_animal only to publish the Pet projection), so its scenario MUST be
  // selected here, before the `pet_animal` action branch below would hijack it
  // into native_pet_animal_v1.
  if (action === "move_stall_probe_pet") return "native_move_stall_probe_pet_v1";
  if (action === "move_stall_probe_npc") return "native_move_stall_probe_npc_v1";
  if (action === "move_ladder") return "native_move_ladder_v1";
  if (action === "fridge_store") return "native_fridge_store_v1";
  if (action === "fridge_retrieve") return "native_fridge_retrieve_v1";
  if (action === "ride_minecart") return "native_ride_minecart_v1";
  if (action === "ride_bus") return "native_ride_bus_v1";
  if (action === "shop_purchase") return "native_shop_purchase_v1";
  // The SAME action over the blacksmith's counter. Action-keyed here, before every includes() fallback, because the
  // published action's world is the SeedShop and no single world can be in two shops: the upgrade Given is one copper
  // hoe in the pack, the counter tile the engine's own `Blacksmith` action opens, and the material the upgrade charges.
  if (action === "shop_purchase_tool_upgrade") return "native_shop_tool_upgrade_v1";
  // Action-keyed, before every includes() fallback: the farm-animal pet needs its own Given (one coop, exactly one animal,
  // the actor in its ring), which no other action's world carries.
  if (action === "pet_farm_animal") return "native_pet_farm_animal_v1";
  // Action-keyed, before every includes() fallback: the geode world is its own Given (one geode in
  // the pack plus the shop exit), and no other action's world carries either fact.
  if (action === "open_geode") return "native_open_geode_v1";
  if (action === "select_mine_elevator_floor") return "native_mine_elevator_v1";
  // The building-chest pair needs its own world: a finished building whose DATA declares a Load
  // and a Collect chest, with the Load chest empty, the Collect chest stocked, and the actor
  // holding an item the Load chest accepts. The multi-stack variant differs only in how many
  // stacks the Collect chest holds, so it MUST select its scenario here, before the Collect action
  // branch below could claim it.
  if (action === "load_building_chest") return "native_building_chest_v1";
  if (action === "collect_building_chest_output") return "native_building_chest_v1";
  if (action === "collect_building_chest_multistack") return "native_building_chest_multistack_v1";
  if (action === "ship_item_island") return "native_ship_item_island_v1";
  // Ladder 6 (self-directed play session). This MUST be an action-keyed branch in
  // this block: the play-session action set publishes harvest_crop AND ship_item,
  // so the later `actions.includes(...)` fallbacks (the strawberry covenant is
  // exactly that pair) would hijack it and arm the WRONG world — a live run proved
  // it by arming the strawberry fixture for a play session.
  if (action === "play_session") return "native_play_session_v1";
  // Lane G0 (single-player multi-day baseline). Action-keyed like the others, and it MUST be, because the
  // action set is the play-session one plus `advance_day`: the multi-day scenario's own `advance_day` branch
  // would otherwise claim it and arm a world with nothing to do (its only farm fact is one shippable object),
  // so a multi-day run over it could show that days pass but not that the companion keeps working.
  if (action === "play_session_multi_day") return "native_multi_day_play_session_v1";
  // The PAIRED world: one ripe crop AND one chest holding one item on the same map, with her body already on that map
  // within the observation's own discovery radius of both. Action-keyed here, before every `includes()` fallback, and
  // it has to be: the set carries `harvest_crop`, `chest_retrieve` and `sleep`, and each of those has a fallback below
  // that would arm a single-subject world instead - the exact split this scenario exists to remove.
  if (action === "paired_companion") return "native_paired_companion_v1";
  // Lane G resource-depletion recovery chain: the same water_crop action set plus
  // refill_watering_can, but the fixture must supply an EMPTY can. Without this
  // override the `water_crop` check below would select the charged-can scenario
  // and the chain would have no breakpoint.
  if (action === "water_crop_resource_recovery_chain") return "native_water_crop_empty_can_recovery_v1";
  // Lane G container-full recovery chain: the same harvest_crop action set plus
  // chest_store, but the fixture must supply a FULL backpack. Without this override
  // the `harvest_crop` check below would select the ordinary ready-crop scenario and
  // the chain would have no breakpoint.
  if (action === "harvest_inventory_full_recovery_chain") return "native_harvest_crop_inventory_full_recovery_v1";
  // Lane G low-stamina recovery chain: the same till_soil action set plus use_item,
  // but the fixture must set LOW stamina. Without this override the `till_soil` check
  // below would select the ordinary till-soil scenario and the chain would have no
  // low-stamina breakpoint.
  if (action === "stamina_recovery_chain") return "native_stamina_recovery_v1";
  // Lane G partial-completion recovery chain: the same craft_item action set plus
  // chest_store/pickup_item, but the fixture must supply a backpack that is nearly
  // FULL of the product. Without this override the `craft_item` check below would
  // select the ordinary craft scenario whose product fits, and the chain would have
  // no partial disposition to recover from.
  if (action === "craft_partial_recovery_chain") return "native_craft_item_partial_v1";
  // The multi-day crossing must win over the plain advance_day fallback below: its action
  // set contains advance_day, and the ordinary move-only world would arm a Given that
  // provisions nothing (no pinned clock, no shipment, no bed guarantee).
  if (action === "multi_day") return "native_multi_day_v1";
  // `respond_level_up` MUST be keyed off the action here, before the `advance_day` fallback below:
  // its action set contains advance_day, so that fallback would claim it and arm the ordinary
  // move-only world - where no level-up can ever be pending, unlike the world this action needs.
  // The ORDINARY level-up Given is the plain multi-day world: it arms exactly one pending ordinary level
  // (`ModEntry.Fixtures.MultiDay.cs`, which arms `4@6` unless the milestone flag is set). This used to name
  // `native_respond_level_up_v1`, a world the Mod's own switch has never heard of - so the ordinary gate was
  // refused at preparation and never ran, while the conformance check that should have caught it was masked by a
  // fallback to the run plan's record.
  if (action === "respond_level_up") return "native_multi_day_v1";
  // The lifecycle action owns its own route and preconditions; it needs no
  // fixture scenario beyond the ordinary move-only world.
  if (actions.includes("sleep")) return "";
  // The pass-out lifecycle supplies only a low-stamina precondition; the native
  // gate starts the pass-out itself. This is keyed off the action name rather
  // than a synthetic action so the fixture never has to widen the action set to
  // express a scenario.
  if (action === "sleep_pass_out_lifecycle") return "native_pass_out_v1";
  // Ladder 1 walk→look→do must win over the plain navigation scenario: the
  // action set is exactly the three-node DAG plus read-only retrieval.
  if (
    actions.includes("navigate_to_destination") &&
    actions.includes("machine_inspect") &&
    actions.includes("machine_load")
  )
    return "native_machine_navigate_ab_v1";
  if (actions.includes("navigate_to_destination")) return "navigation_mutation_v1";
  if (
    actions.includes("till_soil") &&
    actions.includes("plant_seed") &&
    actions.includes("water_crop") &&
    actions.includes("refill_watering_can")
  )
    return "native_crop_research_v1";
  // Ladder 4 wins over the plain harvest/interact scenarios: the action set is
  // exactly harvest→offer plus read-only retrieval, and the fixture must supply
  // both the mature crop and the reachable villager.
  if (actions.includes("harvest_crop") && actions.includes("interact_npc_with_item"))
    return "native_jodi_harvest_deliver_v1";
  // Ladder 5 covenant probe: harvest + the shipping temptation. Both the mature
  // crop and the native bin must be pre-arranged; the plain harvest fixture has
  // neither a covenant shape nor an empty-bin invariant.
  if (actions.includes("harvest_crop") && actions.includes("ship_item")) return "native_strawberry_covenant_v1";
  if (action === "wia_pass_out") return "native_wia_pass_out_v1";
  if (action === "wia_modal_interrupt") return "native_wia_modal_interrupt_v1";
  if (action === "wia_modal_dismiss_chain") return "native_wia_modal_dismiss_chain_v1";
  if (action === "wia_eat_interrupt") return "native_wia_eat_interrupt_v1";
  if (action === "wia_answer_question") return "native_wia_answer_question_v1";
  if (action === "wia_tool_approach_interrupt") return "native_wia_tool_approach_interrupt_v1";
  if (action === "wia_animal_product_interrupt") return "native_wia_animal_product_interrupt_v1";
  if (action === "wia_item_pickup_interrupt") return "native_wia_item_pickup_interrupt_v1";
  // Action-specific ids take precedence over the includes() fallbacks below:
  // a WIA chain whose action set contains use_item (wia_eat_interrupt) must
  // not be captured by the generic use_item scenario (#regression 2026-10-04,
  // live gate wrote native_use_item_v1 for it).
  if (actions.includes("till_soil")) return "native_till_soil_v1";
  // The expression actions need no scenario: both are pure embodied-actor
  // mutations that run on an ordinary target-version world with no
  // fixture-created player or world fact. They still get a named scenario so
  // the run records which fixture intent produced the evidence.
  if (actions.includes("express_emote")) return "native_express_emote_v1";
  if (actions.includes("water_crop")) return "native_water_crop_v1";
  if (actions.includes("plant_seed")) return "native_plant_seed_v1";
  if (actions.includes("fertilize_tile")) return "native_fertilize_tile_v1";
  if (actions.includes("harvest_crop") && action.includes("scythe")) return "native_scythe_crop_v1";
  if (actions.includes("harvest_crop")) return "native_harvest_crop_v1";
  // The lane keeps its name because its WORLD is a forageable; the action it drives is the one id that answers for
  // both kinds of loose thing, dispatching on the row's own `kind`.
  if (action === "pickup_forage") return "native_pickup_forage_v1";
  if (actions.includes("pickup_item")) return "native_pickup_item_v1";
  if (actions.includes("machine_load")) return "native_machine_coffee_load_v1";
  if (actions.includes("machine_collect_output")) return "native_machine_coffee_load_v1";
  if (actions.includes("machine_inspect")) return "native_machine_inspect_v1";
  if (actions.includes("npc_relationship")) return "native_npc_relationship_v1";
  if (actions.includes("interact_npc_with_item")) return "native_interact_npc_with_item_v1";
  if (actions.includes("pet_animal")) return "native_pet_animal_v1";
  if (actions.includes("use_item")) return "native_use_item_v1";
  if (actions.includes("place_wood_fence")) return "native_place_wood_fence_v1";
  if (actions.includes("bait_crab_pot")) return "native_bait_crab_pot_v1";
  if (actions.includes("place_crab_pot")) return "native_place_crab_pot_v1";
  if (actions.includes("chop_tree") && action.includes("stump")) return "native_chop_stump_v1";
  if (actions.includes("chop_tree") && action.includes("sapling")) return "native_clear_tree_sapling_v1";
  if (actions.includes("chop_tree")) return "native_chop_tree_source_v1";
  if (actions.includes("break_rock")) return "native_break_rock_source_v1";
  if (actions.includes("clear_hoedirt")) return "native_clear_hoedirt_v1";
  if (actions.includes("dig_artifact_spot")) return "native_dig_artifact_spot_v1";
  if (actions.includes("break_resource_clump")) return "native_clear_debris_resource_clump_v1";
  if (actions.includes("refill_watering_can")) return "native_refill_watering_can_v1";
  if (actions.includes("water_pet_bowl")) return "native_water_pet_bowl_v1";
  if (actions.includes("water_slime_hutch_trough")) return "native_water_slime_hutch_trough_v1";
  if (actions.includes("feed_animal")) return "native_feed_animal_v1";
  if (actions.includes("collect_animal_product")) return "native_collect_animal_product_v1";
  if (actions.includes("chest_store")) return "native_chest_store_v1";
  if (actions.includes("chest_retrieve")) return "native_chest_retrieve_v1";
  if (actions.includes("harvest_tree_moss")) return "native_harvest_tree_moss_v1";
  for (const id of ["plant_sapling", "cut_weeds", "cut_grass"]) if (actions.includes(id)) return `native_${id}_v1`;
  // Loop-closure wave (2026-10-04): one scenario per lane action, mirroring
  // the fixture branch names in ModEntry.Fixtures.cs.
  if (actions.includes("clear_cask")) return "native_clear_cask_v1";
  if (actions.includes("dress_mannequin")) return "native_dress_mannequin_v1";
  if (actions.includes("set_sign_display")) return "native_set_sign_display_v1";
  if (actions.includes("deposit_silo_hay")) return "native_deposit_silo_hay_v1";
  if (actions.includes("withdraw_silo_hay")) return "native_withdraw_silo_hay_v1";
  if (actions.includes("toggle_animal_door")) return "native_toggle_animal_door_v1";
  if (actions.includes("clear_fish_pond")) return "native_clear_fish_pond_v1";
  if (actions.includes("build_farm_building")) return "native_build_farm_building_v1";
  if (actions.includes("name_entity")) return "native_name_entity_v1";
  if (actions.includes("accept_daily_quest")) return "native_accept_daily_quest_v1";
  if (actions.includes("color_placed_object")) return "native_color_placed_object_v1";
  if (actions.includes("accept_special_order")) return "native_accept_special_order_v1";
  if (actions.includes("claim_museum_reward")) return "native_claim_museum_reward_v1";
  if (actions.includes("redeem_prize_ticket")) return "native_prize_ticket_v1";
  // The two-slot sewing-machine pair shares ONE declared Given: the fixture grants a recipe pair AND a
  // dye pair, so a run of EITHER action arms the same scenario.
  if (actions.includes("tailor_clothing") || actions.includes("dye_clothing_with_item")) return "native_tailoring_v1";
  if (actions.includes("accept_special_order")) return "native_accept_special_order_v1";
  if (actions.includes("claim_museum_reward")) return "native_claim_museum_reward_v1";
  if (action === "enter_exit_warp_action") return "native_enter_exit_warp_action_v1";
  // The descent Given: a generated shaft carrying the game's own ladder-down tile, adjacent to the arrival that level
  // chooses - the world `RequestLocalEnterMine`'s in-shaft branch resolves. The ENTRANCE world keeps the bare
  // `enter_mine` key below, so this one cannot take it: `fixtureScenario` answers one scenario per key.
  if (action === "enter_mine_descent") return "native_mine_enter_ladder_v1";
  if (action === "use_mine_ladder") return "native_mine_use_ladder_exit_v1";
  if (action === "talk_to_npc") return "native_talk_to_npc_v1";
  if (action === "dialogue_stream") return "native_talk_to_npc_multi_page_v1";
  if (actions.includes("use_obelisk")) return "native_use_obelisk_v1";
  if (actions.includes("toggle_tool_light")) return "native_toggle_tool_light_v1";
  if (actions.includes("harvest_bush")) return "native_harvest_bush_v1";
  if (actions.includes("harvest_fruit_tree")) return "native_harvest_fruit_tree_v1";
  if (actions.includes("shake_tree")) return "native_shake_tree_v1";
  if (actions.includes("take_pedestal_item")) return "native_take_pedestal_item_v1";
  if (actions.includes("toggle_fence_gate")) return "native_toggle_fence_gate_v1";
  // The two container-deposit worlds, action-keyed for the reason every line in this block is: NOTHING in either action
  // set matches an `actions.includes(...)` rule below, so the chain would answer "" - the ordinary world - and the run
  // would look for an empty fish tank (a `Furniture` in `location.furniture`) or an empty pedestal (an `ItemPedestal` in
  // `location.objects`) in a world that stages neither. Each Given is its own because a tank is indoor furniture and a
  // pedestal stands outdoors on the Farm, so no single world carries both.
  if (action === "put_item_in_fish_tank") return "native_put_item_in_fish_tank_v1";
  if (action === "place_item_on_pedestal") return "native_place_item_on_pedestal_v1";
  // The world-object lane: ONE scenario arms all three Givens (a placeable tapper on a mature tree,
  // a placed machine, a twig, a barrel, and the axe/pickaxe to act with).
  if (
    actions.includes("place_owned_object") ||
    actions.includes("remove_placed_item") ||
    actions.includes("break_container")
  )
    return "native_world_object_v1";

  // The world-object lane: ONE scenario arms all three Givens (a placeable tapper on a
  // mature tree, a placed machine, a twig, a barrel, and the axe/pickaxe to act with).
  if (
    actions.includes("place_owned_object") ||
    actions.includes("remove_placed_item") ||
    actions.includes("break_container")
  )
    return "native_world_object_v1";
  if (actions.includes("use_raft")) return "native_use_raft_v1";
  if (actions.includes("mount_transport")) return "native_mount_transport_v1";
  if (actions.includes("equip_wearable")) return "native_equip_wearable_v1";
  if (actions.includes("unequip_wearable")) return "native_unequip_wearable_v1";
  if (actions.includes("dismount_transport")) return "native_dismount_transport_v1";
  if (actions.includes("enter_mine")) return "native_enter_mine_v1";
  // `sweep_scythe` keys its Given on the ACTION, not on a family: its own capability set carries no per-tile verb, and
  // the cut-weeds world is already the exact precondition set (a plain scythe in the pack, the actor on the Farm beside
  // a native weed). Falling through to "" would arm the ordinary world, whose FarmHouse start has no patch at all.
  if (action === "sweep_scythe") return "native_cut_weeds_v1";
  if (actions.includes("ship_item")) return "native_ship_item_v1";
  if (actions.includes("craft_item")) return "native_craft_item_v1";
  if (actions.includes("cook_recipe")) return "native_cook_recipe_v1";
  if (actions.includes("collect_crab_pot_output")) return "native_crab_pot_collect_v1";
  if (actions.includes("use_warp_item")) return "native_use_warp_item_v1";
  if (actions.includes("pan_ore")) return "native_pan_ore_v1";
  if (actions.includes("claim_mail_attachment")) return "native_claim_mail_attachment_v1";
  return "";
}
// The Mod catalog is the authority for which registrations are still
// experimental. Reading it here keeps the fixture's opt-in list from going
// stale: a promoted action left in ExperimentalActions makes
// ActionPolicyEngine.ValidateActionPolicy reject the whole config, so a stale
// list silently blocks every run of that action. That is exactly what happened
// when 17 actions were promoted at once.
async function readExperimentalActionIds(options) {
  if (options.experimentalActionIds !== undefined) return options.experimentalActionIds;
  return readExperimentalStardewActionIds();
}

/**
 * Write the deny-by-exception policy block a fixture run uses.
 *
 * Denying nothing and opting nothing in is the honest default: the Agent's
 * surface is whatever the Mod catalog derives, and ExperimentalActions stays
 * empty unless the action under test is itself still experimental (in which
 * case naming it is what lets the run exercise it at all).
 */
function applyDerivedPolicy(result, actions, experimentalActionIds) {
  const experimentalSet = new Set(experimentalActionIds);
  result.DeniedActions = [];
  result.DeniedActionFamilies = [];
  result.ExperimentalActions = actions.filter((action) => experimentalSet.has(action));
  return result;
}

function assertNativeLocalBinding(binding, observedSaveSlot) {
  if (
    !binding ||
    typeof binding !== "object" ||
    binding.version !== 1 ||
    binding.observedSaveSlot !== observedSaveSlot ||
    binding.logicalSaveName !== logicalNameForObservedSlot(observedSaveSlot)
  )
    throw new Error("native_local_fixture_binding_invalid");
  const opaque = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (![binding.saveId, binding.worldId, binding.playerId, binding.companionId].every(opaque))
    throw new Error("native_local_fixture_binding_invalid");
}
function assertBridgeConfig(config) {
  const opaque = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (
    !opaque(config?.PipeName) ||
    typeof config.BridgeToken !== "string" ||
    config.BridgeToken.length < 16 ||
    config.BridgeToken.length > 256 ||
    ![config.SaveId, config.WorldId, config.PlayerId, config.CompanionId].every(opaque)
  ) {
    // The code is the contract; which field broke it is what a reader needs, and it used to take a
    // hand-reproduced run to learn. Fields are named, values are not: a token must not reach a log.
    if (process.env.GAMEBUDDY_FIXTURE_DEBUG === "1") {
      const broken = [
        ["PipeName", opaque(config?.PipeName)],
        [
          "BridgeToken",
          typeof config?.BridgeToken === "string" &&
            config.BridgeToken.length >= 16 &&
            config.BridgeToken.length <= 256,
        ],
        ["SaveId", opaque(config?.SaveId)],
        ["WorldId", opaque(config?.WorldId)],
        ["PlayerId", opaque(config?.PlayerId)],
        ["CompanionId", opaque(config?.CompanionId)],
      ]
        .filter(([, ok]) => !ok)
        .map(([name]) => name)
        .join(",");
      process.stderr.write(`[fixture] bridge config invalid at: ${broken}\n`);
    }
    throw new Error("native_local_fixture_bridge_config_invalid");
  }
}
function assertSourceTopologyIsolated(config) {
  if (
    config.Portfolio?.Enable === true ||
    config.HostAutomation?.Enable === true ||
    config.HostFarmhandProvisioning?.Enable === true ||
    config.FarmhandProvisioner?.Enable === true
  )
    throw new Error("native_local_fixture_topology_not_isolated");
}
function configureNativeLocalPlayerBootstrap(
  config,
  logicalSaveName,
  timeoutSeconds,
  actions,
  action,
  experimentalActionIds,
) {
  assertFixtureLogicalName(logicalSaveName);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 300)
    throw new Error("invalid_native_local_fixture_timeout");
  // `config` is null on a root that has never been bootstrapped - `readJsonIfPresent` reports ENOENT as null, which is
  // the honest answer to "is there a config". Cloning null yields null, and the first assignment then throws
  // `Cannot set properties of null`, so the one situation bootstrap exists for - a root with no config at all - was the
  // one it could not handle. An empty object is the same statement in the form the rest of this function needs: there is
  // nothing to preserve yet.
  const result = structuredClone(config ?? {});
  result.NativeLocalPlayerFixture = {
    Enable: true,
    LogicalSaveName: logicalSaveName,
    // Bootstrap validates only the logical name at title screen. This inert
    // syntactic placeholder is replaced with the observed native slot after
    // SaveLoaded; no bridge is opened while Bootstrap.Enable is true.
    ObservedSaveSlot: `${logicalSaveName}_0`,
    TimeoutSeconds: timeoutSeconds,
    FixtureScenario: fixtureScenario(actions, action),
    Bootstrap: { Enable: true, SaveName: logicalSaveName, PlayerName: "GameBuddy" },
  };
  result.Portfolio = { ...(result.Portfolio ?? {}), Enable: false };
  result.HostAutomation = { ...(result.HostAutomation ?? {}), Enable: false };
  result.HostFarmhandProvisioning = { ...(result.HostFarmhandProvisioning ?? {}), Enable: false };
  result.FarmhandProvisioner = { ...(result.FarmhandProvisioner ?? {}), Enable: false };
  applyDerivedPolicy(result, actions, experimentalActionIds);
  // Same single language configuration point as the live runner (above).
  // session locale.
  result.PresentationLocale = COMPANION_LOCALE;
  return result;
}
export function configureNativeLocalPlayer(
  config,
  observedSaveSlot,
  timeoutSeconds,
  actions,
  binding,
  action,
  experimentalActionIds,
  heldItemQualifiedId = "",
) {
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 300)
    throw new Error("invalid_native_local_fixture_timeout");
  assertNativeLocalBinding(binding, observedSaveSlot);
  const result = structuredClone(config ?? {});
  // A first run passes `null` (there was no config to read). `structuredClone(null)` is `null`, not an
  // empty object, so the fallback belongs here rather than at every assignment below.
  result.EnableLocalBridge = true;
  // A first run has no config to inherit a pipe name or a token from, and both are the fixture's to
  // establish: the pipe name must match what the launcher listens on, and the token is a secret this
  // run mints. `bridgePipeNameFor` is the single authority for the name, so a launcher reading the
  // written config and the Mod opening a pipe cannot disagree - which they did once, and it surfaced
  // 150 s later as `stardew_pipe_not_listening`.
  result.PipeName ??= STARDEW_BRIDGE_PIPE_NAME;
  result.BridgeToken ??= randomBytes(24).toString("hex");
  result.SaveId = binding.saveId;
  result.WorldId = binding.worldId;
  result.PlayerId = binding.playerId;
  result.CompanionId = binding.companionId;
  result.NativeLocalPlayerFixture = {
    Enable: true,
    LogicalSaveName: logicalNameForObservedSlot(observedSaveSlot),
    ObservedSaveSlot: observedSaveSlot,
    TimeoutSeconds: timeoutSeconds,
    FixtureScenario: fixtureScenario(actions, action),
    // The one hand a scenario cannot state for itself. Empty means "this scenario declares no hand", which is what every
    // scenario before this field meant; the Mod mints the declared id into a free slot and selects it
    // (`ModEntry.Fixtures.cs`, ApplyNativeLocalPlayerFixtureHeldItem), refusing by name when the id is unknown or the
    // pack has no room.
    HeldItemQualifiedId: heldItemQualifiedId,
  };
  result.Portfolio = { ...(result.Portfolio ?? {}), Enable: false };
  result.HostAutomation = { ...(result.HostAutomation ?? {}), Enable: false };
  result.HostFarmhandProvisioning = { ...(result.HostFarmhandProvisioning ?? {}), Enable: false };
  result.FarmhandProvisioner = { ...(result.FarmhandProvisioner ?? {}), Enable: false };
  applyDerivedPolicy(result, actions, experimentalActionIds);
  // Same single language configuration point as the live runner: the
  // frontend-set language preference flows into the Mod config, so the
  // Mod-side companion presentation locale stays aligned with the Agent
  // session locale.
  result.PresentationLocale = COMPANION_LOCALE;
  return result;
}
async function rollbackFailedPreparation(context, backup, backupName, backupCreated, publicError) {
  const manifestPath = join(backup, "manifest.json");
  // A manifest means every managed source byte was registered before mutation.
  // If its restoration fails, preserve both the backup and owning lock for
  // explicit recovery rather than deleting the only recovery material.
  if (backupCreated && (await exists(manifestPath))) {
    try {
      await restoreManagedFiles(context, backup, false);
    } catch {
      throw new Error("native_local_fixture_recovery_required");
    }
    await rm(backup, { recursive: true, force: false });
    await endTransaction(context, backupName);
    throw publicError;
  }

  // Before a manifest exists no configuration or managed bundle mutation has
  // occurred. Remove only this invocation's incomplete backup and lock.
  if (backupCreated) await rm(backup, { recursive: true, force: false });
  await endTransaction(context, backupName);
  throw publicError;
}

async function backupManagedFiles(context, backup) {
  const entries = [];
  for (const name of ["config.json", ...MOD_BUNDLE_FILE_NAMES]) {
    const source = join(context.modRoot, name);
    const existed = await exists(source);
    const backupFile = `${name}.backup`;
    const bytes = existed ? await readFile(source) : null;
    if (bytes) await writeFile(join(backup, backupFile), bytes);
    entries.push({ name, existed, backupFile, sha256: bytes ? digest(bytes) : null });
  }
  await writeJson(join(backup, "manifest.json"), { version: 1, entries });
}

/**
 * The Mod-owned Body Program journal lives outside everything the Mod-file
 * backup covers: `<Constants.DataPath>/BodyProgramJournal-v1/stardew/<saveId>/
 * <worldId>/<playerId>/<companionId>/journal.json` (see
 * integrations/stardew/WindowsBodyProgramJournalStore.cs), where `Constants.DataPath` is the folder that CONTAINS
 * `Saves`. It is a durable authority keyed by the fixture binding's four opaque ids, so its scope is byte-identical
 * across runs of the same fixture.
 *
 * That makes it a reset gap rather than a durability feature: a run that leaves
 * a non-terminal or RecoveryRequired program behind makes the next run's
 * OpenStatus RecoveryRequired, the Mod then declines to compose the controller,
 * and the same program_submit call that succeeded before now fails closed
 * with body_program_journal_unavailable. Observed live: a 3033-byte journal from
 * 2026-09-22 still held state 5 (RecoveryRequired) while the working save had
 * already been restored to the template three days later.
 *
 * So the fixture transaction owns this subtree the same way it owns the Mod
 * files: backed up before preparation and restored on restore. When the caller
 * declares no save root or no binding - the offline source-assertion tests do
 * both - the journal is out of scope, and that is recorded explicitly rather
 * than silently skipped, so the distinction stays visible in the backup marker.
 */
/**
 * The directory the Mod joins `BodyProgramJournal-v1` onto: `StardewModdingAPI.Constants.DataPath`.
 *
 * That is the folder which CONTAINS `Saves`, so a save root ending in `Saves` has its journal one level up. The
 * tool looked under the save root itself, at `<saveRoot>/BodyProgramJournal-v1/...` - a path that does not exist -
 * so the reset below never touched the live journal. Measured 2026-10-18: the real file at
 * `%APPDATA%/StardewValley/BodyProgramJournal-v1/stardew/<saveId>/<worldId>/<playerId>/<companionId>/journal.json`
 * still held the program `farm_day5_b`, left mid-flight when a run was killed, and every run since opened
 * `RecoveryRequired`, composed no controller and refused every `program_submit` with
 * `body_program_journal_unavailable`. A caller pointing somewhere that is NOT a `Saves` directory keeps the old
 * behaviour, because then there is nothing to derive.
 */
function bodyProgramJournalRoot(saveRoot) {
  const trimmed = resolve(saveRoot);
  return basename(trimmed).toLowerCase() === "saves" ? dirname(trimmed) : trimmed;
}

function bodyProgramJournalScopeDirectory(options) {
  // A caller that declares no Stardew save root has no journal in scope: the
  // offline source-assertion tests prepare a fixture without one, and the live
  // runner always supplies it. Returning null means "not managed by this
  // transaction" rather than guessing a path.
  if (!options.stardewSaveRoot) return null;
  if (!isAbsolute(options.stardewSaveRoot)) throw new Error("native_local_fixture_save_root_required");
  const binding = options.binding;
  if (!binding || typeof binding !== "object") return null;
  const segments = [binding.saveId, binding.worldId, binding.playerId, binding.companionId];
  for (const segment of segments)
    if (typeof segment !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(segment))
      throw new Error("invalid_native_local_binding");
  return join(bodyProgramJournalRoot(options.stardewSaveRoot), "BodyProgramJournal-v1", "stardew", ...segments);
}

/**
 * The journal's own name, and the marker file the transaction writes beside its scope copy.
 *
 * ONE SPELLING FOR THREE DESTINATIONS: the scope copy inside the transaction's backup, the marker beside it, and
 * the copy inside the run's evidence bundle. The names were literals at each site, so a writer could be added in a
 * fourth place that no restore and no reader knows about - and the journal is the one authority a leftover program
 * survives in (`body_program_journal_unavailable` on the next run). The marker is this same name with `.json`
 * because it is written beside the directory it describes, not because the two are independent facts.
 */
const JOURNAL_NAME = "body-program-journal";
const JOURNAL_MARKER_FILE = `${JOURNAL_NAME}.json`;

/**
 * The name of the directory this fixture CREATES INSIDE A RUN'S EVIDENCE BUNDLE, and clears before writing it.
 *
 * Exported because it is a destructive target, not an implementation detail: `archiveBodyProgramJournal` removes this
 * directory recursively, and a real run's evidence root is `<repo>/tools` (`launch-ladder-live.mjs` puts its result
 * file there and hands `dirname(resultPath)` to `restore`), so the path it removes is `<repo>/tools/<this name>`.
 * Whether that path is under version control is the question that decides whether a run may delete it, and the only
 * way a gate can ask it without a second hand-written spelling of the name is to read it from here.
 */
export const BODY_PROGRAM_JOURNAL_ARCHIVE_NAME = JOURNAL_NAME;

/**
 * The scope's lease file, named here because the archive must NOT copy it.
 *
 * `WindowsBodyProgramJournalStore` holds `<scope>/.journal.lock` as a retained handle for as long as a writer lives,
 * and the operating system releases that handle when the process dies
 * (`integrations/stardew/WindowsBodyProgramJournalStore.cs:88`, `TryHoldScopeLease`). The FILE carries none of that:
 * zero bytes, no pid, no owner, no start time - and a copy of it carries no handle either. Copied into a run's evidence
 * bundle it becomes a lock-shaped file that nobody owns, in a directory no scope ever points at.
 *
 * Measured 2026-11-21: exactly that copy sat in `<repo>/tools/body-program-journal/` after `round87`'s game was killed
 * hard, the next launch (`round87b`) was read as hung behind it for seven minutes, and deleting it appeared to unblock
 * the run. The deletion released nothing - there was nothing behind it to release - so the cost was the gap between a
 * file that LOOKS like a lock and a lock. The archive therefore copies the journal and RECORDS the lease's presence
 * instead (`journalArchiveRecord.lease`), which is the fact worth keeping: whether a writer still held this scope when
 * the run ended.
 */
export const BODY_PROGRAM_JOURNAL_LEASE_NAME = ".journal.lock";

async function backupBodyProgramJournal(options, backup) {
  // The bootstrap-phase prepare has no binding yet (the game has not created the
  // save whose ids scope the journal), and offline callers declare no save root.
  // Record that explicitly rather than guessing: `existed: null` with a null path
  // means "not scoped, not managed by this transaction", and restore leaves it
  // alone for that path.
  const scopeDirectory = bodyProgramJournalScopeDirectory(options);
  if (scopeDirectory === null) {
    await writeJson(join(backup, JOURNAL_MARKER_FILE), {
      version: 1,
      path: null,
      existed: null,
      saveRoot: null,
    });
    return { path: null, existed: null };
  }
  const scopeBackup = join(backup, JOURNAL_NAME);
  const existed = await exists(scopeDirectory);
  if (existed) {
    await mkdir(dirname(scopeBackup), { recursive: true });
    await cp(scopeDirectory, scopeBackup, { recursive: true });
  }
  // The save root is recorded with the scope: restore runs from the
  // transaction's own backup and is not handed a save root again, so the one
  // directory the removal is bounded to has to travel with the marker.
  // The live scope is CLEARED, not left alone: the save this run receives is the TEMPLATE, which has no programs,
  // so a journal from a previous run would describe a world that no longer exists. That is not a hypothetical - the
  // Mod opens `RecoveryRequired` whenever a leftover program has a dispatched-but-unsettled node
  // (`ShouldComposeBodyProgramController` accepts only `Empty|Opened`, ModEntry.cs:2834), so it composed no
  // controller and refused every `program_submit` with `body_program_journal_unavailable`. Measured 2026-10-18: a
  // 4267-byte journal still held the program `farm_day5_b` from a killed run, and every run afterwards was refused.
  // The backup above is what makes this honest: `restore` puts the caller's own bytes back, so the world OUTSIDE the
  // transaction is unchanged while the run itself starts coherent.
  await rm(scopeDirectory, { recursive: true, force: true });
  await writeJson(join(backup, JOURNAL_MARKER_FILE), {
    version: 1,
    path: scopeDirectory,
    existed,
    // The root the containment check must use, NOT the save root: restore removes exactly this subtree, and the
    // admitted boundary has to be the directory the Mod actually writes into.
    journalRoot: bodyProgramJournalRoot(options.stardewSaveRoot),
    saveRoot: options.stardewSaveRoot,
  });
  return { path: scopeDirectory, existed };
}

/**
 * The one directory a journal restore may remove.
 *
 * Why it exists: the marker is a file inside the fixture transaction's own
 * backup, and restore used to pass the path it names straight into a recursive
 * removal. A save root is the one directory tree the owner ruling forbids
 * tooling to touch unless the slot is its own, so the marker's path is admitted
 * only inside the recorded journal root (the `Constants.DataPath`-derived one, which is one level above a `Saves`
 * save root): a save folder is a direct child of the save root and can therefore never be named, and a marker
 * from an undeclared, foreign or hand-edited root is refused loudly instead of being resolved through.
 */
function ownedJournalScopePath(marker) {
  if (typeof marker.saveRoot !== "string" || !isAbsolute(marker.saveRoot) || typeof marker.path !== "string")
    throw new Error("invalid_fixture_backup_manifest");
  // Prefer the recorded journal root (the DataPath-derived one); fall back to the legacy derivation so an old
  // marker fails the containment check rather than silently admitting a path under the wrong parent.
  const root = typeof marker.journalRoot === "string" ? marker.journalRoot : marker.saveRoot;
  const journalRoot = resolve(join(root, "BodyProgramJournal-v1"));
  const scopePath = resolve(marker.path);
  const containment = relative(journalRoot, scopePath);
  if (containment === "" || containment.startsWith("..") || isAbsolute(containment) || containment.includes(".."))
    throw new Error("native_local_fixture_journal_scope_unowned");
  return scopePath;
}

async function restoreBodyProgramJournal(backup, evidenceDir) {
  const scopeBackup = join(backup, JOURNAL_NAME);
  const markerPath = join(backup, JOURNAL_MARKER_FILE);
  const marker = await readJson(markerPath);
  if (marker?.version !== 1) throw new Error("invalid_fixture_backup_manifest");
  const { path, existed } = marker;
  if (existed === null) {
    if (path !== null || marker.saveRoot !== null) throw new Error("invalid_fixture_backup_manifest");
    return journalArchiveRecord({ reason: "no_journal_scope", lease: "not_scoped" });
  }
  if (typeof path !== "string" || typeof existed !== "boolean") throw new Error("invalid_fixture_backup_manifest");
  const scopePath = ownedJournalScopePath(marker);
  // The run's own evidence copy is taken BEFORE the removal below, because the
  // live scope is the only durable record of what this run's programs did.
  const archive = await archiveBodyProgramJournal(scopePath, evidenceDir);
  try {
    await writeJson(markerPath, { ...marker, archive });
  } catch (error) {
    // Recording the outcome is bookkeeping; the removal below is what the next run depends on, so an unwritable
    // marker must not become a fixture that blocks the run. Said out loud rather than swallowed, because the
    // returned record is then the only copy of the answer.
    process.stderr.write(
      `[fixture] journal archive marker not written: ${String(error?.message ?? error).slice(0, 200)}\n`,
    );
  }
  // Always clear the live scope first: a run that wrote a journal must not keep
  // it merely because the pre-run state had none.
  await rm(scopePath, { recursive: true, force: true });
  if (existed) {
    if (!(await exists(scopeBackup))) throw new Error("invalid_fixture_backup_manifest");
    await mkdir(dirname(scopePath), { recursive: true });
    await cp(scopeBackup, scopePath, { recursive: true, force: true });
  }
  return archive;
}

/**
 * One record of the archive attempt: `archived` is true exactly when no refusal reason was recorded.
 *
 * The reasons are a closed vocabulary a reader branches on instead of a missing file:
 * `no_journal_scope` - the transaction declared no save root or no binding, so no journal was ever in scope;
 * `no_live_journal` - in scope, and the run wrote nothing, so there is nothing to keep;
 * `no_bundle_path` - no `evidenceDir` was supplied, and the fixture refuses to guess where a bundle is;
 * `bundle_path_not_absolute` - supplied, but relative, so it would resolve against a working directory nobody chose;
 * `bundle_inside_journal_scope` - the bundle would be deleted by the removal that follows the copy;
 * `copy_failed` - the copy was attempted and did not produce a faithful copy, and `detail` names the reason.
 *
 * One constructor for both sides on purpose: the marker is the file a later reader finds and the result is what the
 * launcher prints, and two hand-written booleans would drift the moment either side gained a reason.
 *
 * `lease` is the one fact the archive keeps ABOUT the lease without keeping it: `present`/`absent` says whether a
 * writer still held the scope when the archive was taken, and `not_scoped` says no scope was declared at all. A copy
 * of the lease file is never taken - see `BODY_PROGRAM_JOURNAL_LEASE_NAME` for what that copy cost.
 */
function journalArchiveRecord({ reason, directory = null, detail = null, files = [], lease = "absent" }) {
  return Object.freeze({
    archived: reason === null,
    reason,
    directory,
    detail,
    lease,
    fileCount: files.length,
    files: Object.freeze([...files]),
  });
}

/**
 * Every regular file under `root` with its sha256, `/`-separated and sorted so two trees compare as values.
 *
 * Symlinks are skipped rather than followed: the journal store writes one regular file per scope, and a link
 * followed out of the scope would copy bytes the transaction does not own. The lease is skipped for a different
 * reason: it is a handle's footprint, not the journal's content, and both sides of the comparison skip it - the live
 * scope and the copy - so "the archive holds what was live" stays a statement about the journal.
 */
async function journalFileDigests(root) {
  const files = [];
  const visit = async (directory, prefix) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === BODY_PROGRAM_JOURNAL_LEASE_NAME) continue;
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute, name);
      else if (entry.isFile()) files.push({ path: name, sha256: digest(await readFile(absolute)) });
    }
  };
  await visit(root, "");
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Keep the journal a run wrote, in the run's own evidence bundle, before `restore` deletes it.
 *
 * The removal below is deliberate and stays (see `backupBodyProgramJournal`): a leftover program makes the next
 * run's Mod open `RecoveryRequired` and refuse every `program_submit`. But it also destroyed the only durable
 * record of what the programs DID, and the bundle kept no copy - so measured 2026-10-25 a run reported
 * `programOutcomes: [{observed:false, dispatched:null}]` for three accepted programs while `programStatus` in the
 * same result carried `code:"found", state:"failed"` with real node outcomes, and reconstructing the run needed
 * the Mod log read by hand.
 *
 * By contract this never changes what `restore` does on failure: anything that goes wrong here - no bundle path, a
 * bundle that cannot be written, a copy that does not match its source - is recorded in the marker and the removal
 * proceeds, so evidence capture can never block a run. The record names the absolute directory, the file count and
 * a sha256 per file, so "the archive holds what was live" is a comparison rather than a claim.
 *
 * What it copies is the JOURNAL. The lease is not copied: it is a process-held handle whose file says nothing about
 * its holder, so a copy of it is a lock-shaped file with nothing behind it (`BODY_PROGRAM_JOURNAL_LEASE_NAME`). Its
 * presence is recorded instead, which keeps the one thing worth knowing - whether a writer still held the scope then.
 */
async function archiveBodyProgramJournal(scopePath, evidenceDir) {
  if (!(await exists(scopePath))) return journalArchiveRecord({ reason: "no_live_journal" });
  const lease = (await exists(join(scopePath, BODY_PROGRAM_JOURNAL_LEASE_NAME))) ? "present" : "absent";
  if (typeof evidenceDir !== "string" || evidenceDir.length === 0)
    return journalArchiveRecord({ reason: "no_bundle_path", lease });
  if (!isAbsolute(evidenceDir)) return journalArchiveRecord({ reason: "bundle_path_not_absolute", lease });
  const directory = join(evidenceDir, BODY_PROGRAM_JOURNAL_ARCHIVE_NAME);
  // A bundle inside the scope would be copied and then deleted by the removal one line below, leaving a marker that
  // claims an archive nobody can read. Refused as a refusal rather than trusted.
  const containment = relative(resolve(scopePath), resolve(directory));
  if (!(containment.startsWith("..") || isAbsolute(containment)))
    return journalArchiveRecord({ reason: "bundle_inside_journal_scope", directory, lease });
  try {
    const live = await journalFileDigests(scopePath);
    // The archive directory is ours and inside the bundle, so it is replaced rather than merged: a stale file
    // beside a fresh copy would make `fileCount` describe two different runs at once.
    await rm(directory, { recursive: true, force: true });
    await cp(scopePath, directory, {
      recursive: true,
      // Filtered out of the copy itself: `cp` would otherwise put a fresh lease in the bundle, which is exactly the
      // lock-shaped file this record exists to stop producing.
      filter: (source) => basename(source) !== BODY_PROGRAM_JOURNAL_LEASE_NAME,
    });
    const copied = await journalFileDigests(directory);
    if (JSON.stringify(copied) !== JSON.stringify(live)) throw new Error("journal_archive_hash_mismatch");
    return journalArchiveRecord({ reason: null, directory, files: copied, lease });
  } catch (error) {
    return journalArchiveRecord({
      reason: "copy_failed",
      directory,
      detail: String(error?.message ?? error).slice(0, 200),
      lease,
    });
  }
}

async function restoreManagedFiles(context, backup, removeBackup) {
  const manifest = await readJson(join(backup, "manifest.json"));
  if (manifest?.version !== 1 || !Array.isArray(manifest.entries)) throw new Error("invalid_fixture_backup_manifest");
  const expectedNames = ["config.json", ...MOD_BUNDLE_FILE_NAMES];
  if (manifest.entries.length !== expectedNames.length) throw new Error("invalid_fixture_backup_manifest");
  if (new Set(manifest.entries.map((entry) => entry?.name)).size !== expectedNames.length)
    throw new Error("invalid_fixture_backup_manifest");
  for (const entry of manifest.entries) {
    if (
      !expectedNames.includes(entry.name) ||
      typeof entry.existed !== "boolean" ||
      entry.backupFile !== `${entry.name}.backup`
    )
      throw new Error("invalid_fixture_backup_entry");
    const target = join(context.modRoot, entry.name);
    if (!entry.existed) {
      await rm(target, { force: true });
      continue;
    }
    const bytes = await readFile(join(backup, entry.backupFile));
    if (digest(bytes) !== entry.sha256) throw new Error(`fixture_backup_hash_mismatch:${entry.name}`);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  if (removeBackup) await rm(backup, { recursive: true, force: true });
  return Object.freeze({ state: "restored", backup, backupRemoved: removeBackup });
}
