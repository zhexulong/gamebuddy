import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  configureNativeLocalPlayer,
  fixtureActions,
} from "../packages/stardew-tooling/src/stardew-native-local-player-fixture.mjs";
import {
  readActionSurface,
  readProtocolControls,
  SMOKE_CONTRACT_SCHEMA,
  validateSmokeContract,
} from "./lib/stardew-action-smoke-contract.mjs";
import { buildSlicePlan, describeSlice, planSlice, sliceFixtureOptions } from "./run-native-action-slice.mjs";

const surface = readActionSurface();
const protocolControls = readProtocolControls();
const SAVE_SLOT = "GameBuddyFixtureContract_1";
const BINDING = Object.freeze({
  version: 1,
  logicalSaveName: "GameBuddyFixtureContract",
  observedSaveSlot: SAVE_SLOT,
  saveId: "123456789",
  worldId: "123456789",
  playerId: "123456789",
  companionId: "companion_native_local",
});

function holdUpContract(fixture) {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "hold_up_item",
      discovery: { none: "the action names no targetFamily and the fixture arms the held hand" },
      args: {},
      ...(fixture === undefined ? {} : { fixture }),
    },
    { surface, protocolControls },
  );
}

function planFor(contract, root) {
  return buildSlicePlan({
    fixtureRoot: resolve(root),
    modsPath: resolve(root, "mods"),
    releaseDir: resolve(root, "release"),
    gamePath: resolve(root, "game"),
    saveName: SAVE_SLOT,
    binding: BINDING,
    bindingPath: resolve(root, "binding.json"),
    stardewSaveRoot: resolve(root, "saves"),
    action: contract.action,
    contract,
    keepLog: false,
  });
}

test("the hold_up_item fixture option reaches the launch plan, fixture options and config writer", () => {
  const root = mkdtempSync(join(tmpdir(), "slice-fixture-option-"));
  try {
    const contract = holdUpContract({ heldItemQualifiedId: "(O)72" });
    const plan = planFor(contract, root);
    assert.equal(plan.scenario, "");
    assert.equal(plan.heldItemQualifiedId, "(O)72");
    assert.deepEqual(sliceFixtureOptions(plan), {
      root: plan.fixtureRoot,
      modsPath: plan.modsPath,
      releaseDir: plan.releaseDir,
      saveName: SAVE_SLOT,
      backupName: plan.backupName,
      timeoutSeconds: plan.timeoutSeconds,
      action: "hold_up_item",
      binding: BINDING,
      stardewSaveRoot: plan.stardewSaveRoot,
      heldItemQualifiedId: "(O)72",
    });
    assert.equal(
      sliceFixtureOptions({ ...plan, heldItemQualifiedId: "" }, contract).heldItemQualifiedId,
      "(O)72",
      "the contract stays the authority when a plan was built without the projection",
    );
    const config = configureNativeLocalPlayer(
      null,
      SAVE_SLOT,
      90,
      fixtureActions("hold_up_item"),
      BINDING,
      "hold_up_item",
      [],
      sliceFixtureOptions(plan).heldItemQualifiedId,
    );
    assert.equal(config.NativeLocalPlayerFixture.HeldItemQualifiedId, "(O)72");
    assert.equal(config.NativeLocalPlayerFixture.FixtureScenario, "");
    assert.deepEqual(describeSlice(contract).asserted.fixture, { heldItemQualifiedId: "(O)72" });

    // The control: no option writes the same empty statement every earlier run wrote.
    const plain = holdUpContract();
    const plainPlan = planFor(plain, root);
    assert.equal(plainPlan.heldItemQualifiedId, "");
    assert.equal(sliceFixtureOptions(plainPlan).heldItemQualifiedId, "");
    assert.equal(
      configureNativeLocalPlayer(
        null,
        SAVE_SLOT,
        90,
        fixtureActions("hold_up_item"),
        BINDING,
        "hold_up_item",
        [],
        sliceFixtureOptions(plainPlan).heldItemQualifiedId,
      ).NativeLocalPlayerFixture.HeldItemQualifiedId,
      "",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planSlice carries the contract fixture option on the resolved plan", async () => {
  const root = mkdtempSync(join(tmpdir(), "slice-plan-fixture-option-"));
  try {
    const bindingPath = join(root, "GameBuddyFixtureContract.native-local-binding.json");
    writeFileSync(bindingPath, JSON.stringify(BINDING), "utf8");
    mkdirSync(join(root, "templates", SAVE_SLOT), { recursive: true });
    const contract = holdUpContract({ heldItemQualifiedId: "(O)72" });
    const plan = await planSlice({
      env: { APPDATA: root, GAMEBUDDY_STARDEW_GAME_DIR: resolve(root, "game") },
      roots: { fixturesRoot: root },
      contract,
    });
    assert.equal(plan.action, "hold_up_item");
    assert.equal(plan.saveName, SAVE_SLOT);
    assert.equal(plan.heldItemQualifiedId, "(O)72");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
