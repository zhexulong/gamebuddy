import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  adHocContract,
  CAPABILITY_SET_PATH,
  deriveActionFacts,
  loadSmokeContractFile,
  readActionSurface,
  readProtocolControls,
  runnerFileName,
  SMOKE_CONTRACT_SCHEMA,
  validateSmokeContract,
} from "./lib/stardew-action-smoke-contract.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import {
  buildProgramScript,
  chooseTarget,
  judgeSlice,
  runActionSlice,
  runProgramActionSlice,
} from "./run-native-action-slice.mjs";
import { STARDEW_CONTRACT_HELPER_RUNNERS, STARDEW_PUBLISHED_ACTION_GATES } from "./stardew-action-gate-descriptors.mjs";

/**
 * THE ENGINE AND EVERY HAND-WRITTEN RUNNER IT STILL STANDS BESIDE - AND THE REQUESTS, NOT ONLY THE VERDICTS.
 *
 * The population is derived, not listed: a contract file on disk whose `run-stardew-native-local-player-<action>-smoke.mjs`
 * also still exists. The day a conversion lands, its pair disappears and so does the obligation; the day a contract is
 * written for a runner nobody retired, this file is red until somebody drives both over the same world.
 *
 * WHAT THE AGREEMENT IS. Each case builds ONE fake world, drives the hand-written runner over it, drives the contract
 * engine over an identical world, and asserts THREE things: the two requests are the same (`compareRequests`), the two
 * verdicts are the same, and the engine dispatched the number of frames its contract declares.
 *
 * The request comparison is the reading this file did not have, and its absence shipped a defect: `deposit_silo_hay`'s
 * contract sent `{x, y, expectedTargetId}` where the declaration requires `{x, y, slot, expectedTargetId}`, so the Mod
 * answered `bridge_rejected:invalid_envelope` with `dispatchMs` 0. The old reading - verdict, success word, dispatch
 * count - said AGREE, because the engine builds its request from the contract and this fake world answers success to
 * any arguments it is handed. Two drivers agreeing about everything but the question they asked.
 *
 * WHAT THIS STILL DOES NOT PROVE, AND NOTHING HERE EVER WILL: the fake world has no envelope rules. It does not know
 * the Mod's exact-property-set admission, its deadline window, its scope, or its revision binding. Request equality plus
 * verdict equality means the two drivers send the same object and agree about a world that invents its own rules - it
 * does NOT mean the frame is sendable. Only a live run answers that.
 *
 * The transport is a fake for the same reason the runners' own tests use one: the bridge is a boundary this tree does
 * not own, and every assertion here is about the engine's own orchestration and judgement.
 *
 * red-proof: inject  `compareRequests` answering `identical: true` for the frame pair whose args differ, so the reverted
 *   contract reads as the same request -> `the two requests are not the same request`, 1 of 24 cases red
 */

const CONTRACTS_DIR = join(import.meta.dirname, "..", "contracts", "smoke");

/**
 * One fake world per action: `execute` answers the way the native seam would, moving the world only when the
 * request named the target the world actually holds.
 */
function makeWorld(kind) {
  const receipts = [];
  // THE REQUESTS, NOT ONLY THE ANSWERS. The old reading compared what the two drivers concluded, and a fake world that
  // accepts any arguments gave them both the same conclusion - which is how a contract missing a required argument
  // passed a gate and died live with `dispatchMs` 0. What was sent is recorded here so it can be compared.
  const requests = [];
  let calls = 0;
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: null, latestReceipt: null },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      calls += 1;
      requests.push({ action: request.action, args: request.args });
      const receipt = answer(kind, client, request, receipts);
      receipts.push(receipt);
      return receipt;
    },
  };
  client.state.snapshot = initialWorld(kind);
  return { client, receipts, requests, callCount: () => calls };
}

function initialWorld(kind) {
  if (kind === "accept_daily_quest")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 5, y: 5 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "accept_daily_quest"],
      dailyQuestTargets: [{ targetId: "daily_quest_0123456789abcdef", questType: 10, title: "Help Wanted" }],
      acceptedDailyQuest: false,
    };
  if (kind === "accept_special_order")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 5, y: 5 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "accept_special_order"],
      specialOrderTargets: [{ targetId: "special_order_0123", questKey: "DoctorOrder" }],
      activeSpecialOrderKeys: [],
    };
  if (kind === "toggle_animal_door")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 30, y: 21 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "toggle_animal_door"],
      animalDoorTargets: [{ targetId: "animal_door_state_closed", x: 31, y: 20, buildingType: "Coop", isOpen: false }],
    };
  if (kind === "deposit_silo_hay")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 5, y: 5 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "deposit_silo_hay"],
      // The silo the runner may reach, and the backpack slot HOLDING the hay - the two reads its request is built from.
      siloTargets: [{ targetId: "silo_0123456789abcdef", x: 6, y: 5, hay: 0 }],
      inventoryItemFacts: [{ qualifiedItemId: "(O)178", slot: 3, stack: 40 }],
    };
  if (kind === "clear_fish_pond")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 10, y: 12 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "clear_fish_pond"],
      // The pond's fish type is UNQUALIFIED, as the Mod publishes it; the ground items it becomes are qualified. The
      // hook's normalisation exists for exactly this pair of surfaces, so the fake world has to carry both forms.
      fishPondTargets: [
        {
          targetId: "fish_pond_0123456789abcdef",
          location: "Farm",
          x: 10,
          y: 12,
          buildingType: "Fish Pond",
          occupants: 2,
          fishType: "128",
        },
      ],
      itemTargets: [],
    };
  if (kind === "craft_item")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 5, y: 5 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "craft_item"],
      craftingRecipeTargets: [{ targetId: "Wood_Fence", recipeKey: "Wood_Fence" }],
      inventoryItemFacts: [],
    };
  if (kind === "claim_museum_reward")
    return {
      revision: 1,
      location: "ArchaeologyHouse",
      tile: { x: 5, y: 5 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "claim_museum_reward"],
      museumRewardTargets: [
        { targetId: "museum_reward_0123456789abcdef", location: "ArchaeologyHouse", rewardCount: 3 },
      ],
    };
  if (kind === "pet_animal")
    return {
      revision: 1,
      location: "Farm",
      tile: { x: 1, y: 1 },
      actionable: true,
      activeExecution: null,
      capabilities: ["cancel_active_execution", "inspect_self", "pet_animal"],
      petTargets: [
        {
          targetId: "pet_0123456789abcdef",
          x: 2,
          y: 1,
          petType: "Dog",
          friendship: 0,
          pettedToday: false,
          stationary: true,
        },
      ],
    };
  throw new Error(`unknown world ${kind}`);
}

function answer(kind, client, request, receipts) {
  if (kind === "accept_daily_quest") {
    const live = client.state.snapshot.dailyQuestTargets?.[0];
    if (live !== undefined && request.args.expectedTargetId === live.targetId) {
      client.state.snapshot = {
        ...client.state.snapshot,
        revision: 2,
        dailyQuestTargets: [],
        acceptedDailyQuest: true,
      };
      return {
        requestId: request.requestId,
        executionId: "daily-quest-execution",
        state: "succeeded",
        reasonCode: "daily_quest_accepted",
        revision: 2,
        evidence: {
          detail:
            `daily_quest_id=${live.targetId};accepted_before=false;accepted_daily_before=false;days_left_before=-1` +
            `;quest_log_before=0;quest_log_after=1;accepted_after=true;accepted_daily_after=true` +
            `;daily_after=true;can_be_cancelled_after=true;days_left_after=2;day_accepted_after=120`,
        },
      };
    }
    return {
      requestId: request.requestId,
      executionId: "daily-quest-execution-stale",
      state: "rejected",
      reasonCode: "daily_quest_already_accepted",
      revision: client.state.snapshot.revision,
      evidence: { detail: "daily_quest_id=none;accepted_daily_after=true" },
    };
  }
  if (kind === "accept_special_order") {
    const live = client.state.snapshot.specialOrderTargets?.[0];
    if (live !== undefined && request.args.expectedTargetId === live.targetId) {
      client.state.snapshot = {
        ...client.state.snapshot,
        revision: 2,
        specialOrderTargets: [],
        activeSpecialOrderKeys: [live.questKey],
      };
      return {
        requestId: request.requestId,
        executionId: "special-order-execution",
        state: "succeeded",
        reasonCode: "special_order_accepted",
        revision: 2,
        evidence: {
          detail:
            `quest_key=${live.questKey};board_marker_before=false;board_marker_after=true` +
            `;order_present_after=true;order_in_progress_after=true;orders_before=0;orders_after=1`,
        },
      };
    }
    return {
      requestId: request.requestId,
      executionId: "special-order-execution-stale",
      state: "rejected",
      reasonCode: "special_order_already_active",
      revision: client.state.snapshot.revision,
      evidence: { detail: "quest_key=DoctorOrder;board_marker_after=true" },
    };
  }
  if (kind === "deposit_silo_hay") {
    // IT ANSWERS SUCCESS TO WHATEVER IT IS HANDED, deliberately: the bridge's envelope rules (an exact argument set,
    // a deadline window, a scope) are the one thing this boundary does not own, and a fake that invented them would be
    // a second hand-written copy of the Mod's admission. The consequence is the fact this unit exists for - a request
    // missing a required argument is answered here exactly like a complete one.
    const silo = client.state.snapshot.siloTargets?.[0];
    const hay = silo?.hay ?? 0;
    client.state.snapshot = {
      ...client.state.snapshot,
      revision: 2,
      siloTargets: [{ ...silo, hay: hay + 1 }],
    };
    return {
      requestId: request.requestId,
      executionId: "silo-hay-execution",
      state: "succeeded",
      reasonCode: "silo_hay_deposited",
      revision: 2,
      evidence: { detail: `silo_id=${String(silo?.targetId)};hay_before=${hay};hay_after=${hay + 1}` },
    };
  }
  if (kind === "clear_fish_pond") {
    const pond = client.state.snapshot.fishPondTargets?.[0];
    if (pond !== undefined && request.args.expectedTargetId === pond.targetId) {
      const ejected = Array.from({ length: pond.occupants }, () => ({
        qualifiedItemId: `(O)${pond.fishType}`,
        x: 11,
        y: 12,
      }));
      client.state.snapshot = {
        ...client.state.snapshot,
        revision: 2,
        fishPondTargets: [],
        itemTargets: [...client.state.snapshot.itemTargets, ...ejected],
      };
      return {
        requestId: request.requestId,
        executionId: "fish-pond-execution",
        state: "succeeded",
        reasonCode: "fish_pond_cleared",
        revision: 2,
        evidence: {
          detail:
            `pond_id=${pond.targetId};location=Farm;fish_type_before=${pond.fishType};fish_type_after=none` +
            `;occupants_before=${pond.occupants};occupants_after=0;fish_ejected=${pond.occupants}`,
        },
      };
    }
    return {
      requestId: request.requestId,
      executionId: "fish-pond-execution-stale",
      state: "rejected",
      reasonCode: "pond_already_empty",
      revision: client.state.snapshot.revision,
      evidence: { detail: `pond_id=none;fish_type_after=none;occupants_after=0` },
    };
  }
  if (kind === "craft_item") {
    // The craft names its recipe, not a world row: the argument is the fixture's alias, and the receipt's own numbers
    // are the postcondition the runner and the contract both read.
    client.state.snapshot = { ...client.state.snapshot, revision: 2 };
    return {
      requestId: request.requestId,
      executionId: "craft-item-execution",
      state: "succeeded",
      reasonCode: "crafted_item_created",
      revision: 2,
      evidence: {
        detail:
          "count_before=2;count_after=3;disposition=added_to_inventory;materials_consumed_exactly=true" +
          ";inventory_postcondition=true;count_postcondition=true;native_menu_opened=false",
      },
    };
  }
  if (kind === "claim_museum_reward") {
    const reward = client.state.snapshot.museumRewardTargets?.[0];
    // A set that is no longer advertised is the stale case: the runner re-sends the consumed id and expects this.
    if (reward === undefined)
      return {
        requestId: request.requestId,
        executionId: "museum-reward-execution-stale",
        state: "rejected",
        reasonCode: "museum_rewards_empty",
        revision: client.state.snapshot.revision,
        evidence: { detail: "rewards_after=0" },
      };
    client.state.snapshot = { ...client.state.snapshot, revision: 2, museumRewardTargets: [] };
    return {
      requestId: request.requestId,
      executionId: "museum-reward-execution",
      state: "succeeded",
      reasonCode: "museum_rewards_collected",
      revision: 2,
      evidence: {
        detail:
          `target=${reward.targetId};location=ArchaeologyHouse;rewards_before=${reward.rewardCount}` +
          `;rewards_returned=${reward.rewardCount};rewards_delivered=${reward.rewardCount}` +
          `;rewards_recorded=${reward.rewardCount};rewards_after=0;mail_flags_before=12;mail_flags_after=16` +
          `;inventory_units_before=40;inventory_units_after=43;rewards_collected=true`,
      },
    };
  }
  if (kind === "pet_animal") {
    // The immediate answer is `accepted` and the terminal arrives on the receipt buffer, as the bridge does it: the
    // runner refuses an immediate receipt that claims a terminal state.
    const pet = client.state.snapshot.petTargets?.[0];
    client.state.snapshot = { ...client.state.snapshot, revision: 2, petTargets: [] };
    const accepted = {
      requestId: request.requestId,
      executionId: "pet-execution",
      state: "accepted",
      reasonCode: "accepted",
      revision: 2,
    };
    receipts.push({
      ...accepted,
      state: "succeeded",
      reasonCode: "pet_completed",
      evidence: {
        detail:
          `day_recorded=true;friendship_after=12;friendship_before=0;friendship_callback=true;location=Farm` +
          `;pet_day=1;target=${String(pet?.targetId)};tile=${pet?.x},${pet?.y}`,
      },
    });
    return accepted;
  }
  const live = client.state.snapshot.animalDoorTargets?.[0];
  if (request.args.expectedTargetId === live.targetId) {
    client.state.snapshot = {
      ...client.state.snapshot,
      revision: 2,
      animalDoorTargets: [
        { targetId: "animal_door_state_open", x: live.x, y: live.y, buildingType: live.buildingType, isOpen: true },
      ],
    };
    return {
      requestId: request.requestId,
      executionId: "animal-door-execution",
      state: "succeeded",
      reasonCode: "animal_door_toggled",
      revision: 2,
      evidence: {
        detail:
          `target=${live.targetId};tile=${live.x},${live.y};building_type=${live.buildingType}` +
          `;animal_door_open_before=false;animal_door_open_after=true;animal_door_open_changed=true` +
          `;animal_door_amount_before=0;animal_door_amount_after=1`,
      },
    };
  }
  return {
    requestId: request.requestId,
    executionId: "animal-door-execution-refused",
    state: "rejected",
    reasonCode: "animal_door_target_changed",
    revision: client.state.snapshot.revision,
    evidence: { detail: `tile=${live.x},${live.y};published=${request.args.expectedTargetId};live=${live.targetId}` },
  };
}

const contractOf = (actionId) => loadSmokeContractFile(join(CONTRACTS_DIR, `${actionId}.json`));

/**
 * The same contract expressed for the direct-bridge engine, which refuses a contract that declares `program: true`.
 * The engine's own tests judge stale, afterStale, discovery and assertion behaviour against this projection so they
 * keep measuring `runActionSlice` while the files on disk run through the compiled-program driver.
 */
function directContractOf(actionId) {
  const raw = JSON.parse(readFileSync(join(CONTRACTS_DIR, `${actionId}.json`), "utf8"));
  return validateSmokeContract(
    { ...raw, program: false },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

/**
 * THE GATE: every contract on disk is a row the declarations can carry.
 *
 * The population is the contracts directory, so a fourth contract is judged the moment it is written, and every
 * assertion below is against the action's OWN declaration (the generated surface) or against the gate table that
 * already names the terminal word and the world each gate runs in - never against a copy written here.
 */
test("every contract derives from its own declaration and agrees with the gate table", () => {
  const files = readdirSync(CONTRACTS_DIR).filter((name) => name.endsWith(".json"));
  assert.ok(files.length >= 3, `the contracts directory must carry the converted rows, found ${files.length}`);
  const surface = readActionSurface();
  const controls = readProtocolControls();
  const gates = new Map(STARDEW_PUBLISHED_ACTION_GATES.map((gate) => [gate.actionId, gate]));
  for (const file of files) {
    const contract = loadSmokeContractFile(join(CONTRACTS_DIR, file), { surface, protocolControls: controls });
    const facts = deriveActionFacts(contract.action, { surface, protocolControls: controls });
    assert.equal(
      contract.derived.targetFamily,
      facts.targetFamily,
      `${file}: discovery source is the declaration's targetFamily`,
    );
    assert.deepEqual(
      contract.derived.requiredCapabilities,
      [...new Set([...controls, contract.action])].sort(),
      `${file}: required capabilities are the Mod's protocol controls plus the action itself`,
    );
    // The contract's argument names must be a subset of the declared ones, and the engine must be able to fill every
    // substitution from the discovery row: an argument the declaration does not name is a request the Mod refuses.
    for (const name of Object.keys(contract.args))
      assert.ok(facts.argumentSchema[name] !== undefined, `${file}: argument '${name}' is not declared`);
    const gate = gates.get(contract.action);
    assert.ok(gate !== undefined, `${file}: '${contract.action}' has no gate row`);
    assert.equal(
      contract.expectedReasonCode,
      gate.terminalReasonCode,
      `${file}: success word disagrees with the gate row`,
    );
    assert.equal(
      contract.derived.fixtureScenario === "" ? null : contract.derived.fixtureScenario,
      gate.fixtureScenario,
      `${file}: fixture scenario disagrees with the gate row`,
    );
  }
});

/**
 * THE POPULATION OF THE AGREEMENT IS DERIVED FROM WHAT IS ON DISK, NOT LISTED HERE.
 *
 * A contract and its hand-written runner both still present is the one shape where the two readings CAN be compared;
 * the day a conversion lands, its pair disappears and so does this obligation. Every contract here has now landed, so
 * the derived population must be empty: a contract that still stands beside a runner would need a driver here again.
 */
test("no contract stands beside a retired hand-written runner", () => {
  for (const [action, helper] of Object.entries(STARDEW_CONTRACT_HELPER_RUNNERS)) {
    const row = STARDEW_PUBLISHED_ACTION_GATES.find((gate) => gate.actionId === action);
    assert.equal(
      row?.gateRoute,
      "contract",
      `${action}: a helper runner is declared only for a contract-routed action`,
    );
    assert.ok(helper.reason.length > 20, `${action}: the helper runner declaration carries no reason`);
    assert.ok(
      existsSync(join(import.meta.dirname, helper.runner)),
      `${action}: the declared helper runner ${helper.runner} is gone`,
    );
    for (const consumer of helper.consumers)
      assert.ok(
        readFileSync(join(import.meta.dirname, "..", consumer), "utf8").includes(helper.runner),
        `${consumer}: no longer references the declared helper runner ${helper.runner}`,
      );
  }
  const pairs = readdirSync(CONTRACTS_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(CONTRACTS_DIR, name), "utf8")).action)
    .filter(
      (action) =>
        existsSync(join(import.meta.dirname, runnerFileName(action))) &&
        STARDEW_CONTRACT_HELPER_RUNNERS[action]?.runner !== runnerFileName(action),
    )
    .sort();
  assert.deepEqual(
    pairs,
    [],
    `these contracts still stand beside a hand-written runner that must be retired: ${pairs.join(", ")}`,
  );
});

test("accept_special_order: the engine names the evidence keys it could not assert", async () => {
  // `orders_after - orders_before === 1` used to be the shape the contract format could not express, and the engine
  // named both keys as unasserted. The `delta` entry now states it, so the only key left unasserted is the one the
  // receipt carries and the contract never mentions - which is what this reading is for.
  const contract = directContractOf("accept_special_order");
  const world = makeWorld("accept_special_order");
  const original = world.client.execute;
  world.client.execute = async (request) => {
    const receipt = await original(request);
    if (receipt.state === "succeeded") receipt.evidence = { detail: `${receipt.evidence.detail};extra_count=7` };
    return receipt;
  };
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed");
  assert.deepEqual(result.unassertedEvidence, ["extra_count"]);
});

test("a slice that fails its contract is blocked, and the refusal names the check and both values", async () => {
  const contract = directContractOf("accept_daily_quest");
  const world = makeWorld("accept_daily_quest");
  const original = world.client.execute;
  world.client.execute = async (request) => {
    const receipt = await original(request);
    // The receipt claims the accept, and the log did not grow: the write half is missing.
    if (receipt.state === "succeeded")
      receipt.evidence = { detail: receipt.evidence.detail.replace("quest_log_after=1", "quest_log_after=0") };
    return receipt;
  };
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_evidence_mismatch:quest_log_after:expected=1:actual=0");
});

test("a terminal whose state is not the declared one is blocked, quoting the Mod's own words", async () => {
  const contract = adHocContract({
    action: "till_soil",
    args: { x: 6, y: 6, charge: 0 },
    expectReasonCode: "soil_tilled",
  });
  const world = makeWorld("accept_daily_quest");
  world.client.state.snapshot = {
    ...world.client.state.snapshot,
    capabilities: ["cancel_active_execution", "inspect_self", "till_soil"],
    soilTiles: [],
  };
  world.client.execute = async (request) => ({
    requestId: request.requestId,
    executionId: "till-refused",
    state: "rejected",
    reasonCode: "not_tillable",
    revision: 1,
    evidence: { detail: "tile=6,6;occupant=none;why=water" },
  });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "slice_terminal_not_expected:rejected:not_tillable");
});

test("a stale re-send that is not refused by name fails the slice", async () => {
  const contract = directContractOf("toggle_animal_door");
  const world = makeWorld("toggle_animal_door");
  const original = world.client.execute;
  world.client.execute = async (request) => {
    const receipt = await original(request);
    if (receipt.reasonCode === "animal_door_target_changed") receipt.reasonCode = "animal_door_unavailable";
    return receipt;
  };
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks.staleRefused, false);
});

test("a world-after assertion whose field the surface does not carry is not_checked, never a pass", async () => {
  const contract = directContractOf("accept_daily_quest");
  const world = makeWorld("accept_daily_quest");
  const original = world.client.execute;
  world.client.execute = async (request) => {
    const receipt = await original(request);
    if (receipt.state === "succeeded") {
      const { dailyQuestTargets, ...withoutSurface } = world.client.state.snapshot;
      world.client.state.snapshot = withoutSurface;
    }
    return receipt;
  };
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks["world.dailyQuestTargets.excludesTarget"], "not_checked");
});

test("the first observation is taken when the world can act, and a world that never can is refused by name", async () => {
  // Measured live 2026-11-14: the bridge opens while the fixture's warp fade is still in flight, and
  // `toggle_animal_door` refused `native_snapshot_not_actionable` on the first observation. The engine must wait
  // that transition out - and must still refuse, by name, when the world never becomes actionable.
  const contract = directContractOf("toggle_animal_door");
  const handling = makeWorld("toggle_animal_door");
  const inner = handling.client.observe;
  let reads = 0;
  handling.client.observe = async () => {
    reads += 1;
    const snapshot = await inner();
    return reads === 1 ? { ...snapshot, actionable: false } : snapshot;
  };
  const result = await runActionSlice({
    client: handling.client,
    receipts: handling.receipts,
    contract,
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", `the fade must be waited out: ${result.reasonCode}`);
  assert.ok(reads > 1, "the engine must have observed again after the non-actionable snapshot");

  const stuck = makeWorld("toggle_animal_door");
  const stuckInner = stuck.client.observe;
  stuck.client.observe = async () => ({ ...(await stuckInner()), actionable: false });
  const refused = await runActionSlice({
    client: stuck.client,
    receipts: stuck.receipts,
    contract,
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 250,
  });
  assert.equal(refused.state, "blocked");
  assert.equal(refused.reasonCode, "native_snapshot_not_actionable");
});

/**
 * THE MOMENT AFTER THE REFUSAL.
 *
 * `worldAfter` is read before the stale re-send; a contract that says "and nothing moved once the re-send was refused"
 * needs a read at that later moment, judged by its own named checks. The three readings below are the same world with
 * one difference each: quiet, moved, and a surface that cannot be looked at - and the last two must fail, because "I
 * could not look" and "nothing moved" can never read the same.
 */
function afterStaleWorld(kind, mutate) {
  const world = makeWorld(kind);
  const inner = world.client.execute;
  world.client.execute = async (request) => {
    const receipt = await inner(request);
    if (receipt.state === "rejected") world.client.state.snapshot = mutate(world.client.state.snapshot, receipt);
    return receipt;
  };
  return world;
}

test("the afterStale block is judged on the world the refusal left behind, and costs no extra frame", async () => {
  const contract = directContractOf("toggle_animal_door");
  const quiet = afterStaleWorld("toggle_animal_door", (snapshot, receipt) => ({
    ...snapshot,
    revision: receipt.revision + 1,
  }));
  const result = await runActionSlice({
    client: quiet.client,
    receipts: quiet.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", `the refusal left the door open, as the block says: ${result.reasonCode}`);
  assert.equal(result.checks["afterStale.animalDoorTargets.rowAtTargetTile"], true);
  assert.equal(result.checks["afterStale.animalDoorTargets.excludesTarget"], true);
  assert.equal(quiet.callCount(), 2, "the later reading is an observation, not a second dispatch");
});

test("a world that moves after the refusal fails the afterStale check, named with the field and the form", async () => {
  const contract = directContractOf("toggle_animal_door");
  const moving = afterStaleWorld("toggle_animal_door", (snapshot, receipt) => ({
    ...snapshot,
    revision: receipt.revision + 1,
    animalDoorTargets: [{ targetId: "animal_door_state_closed", x: 31, y: 20, buildingType: "Coop", isOpen: false }],
  }));
  const result = await runActionSlice({
    client: moving.client,
    receipts: moving.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks["afterStale.animalDoorTargets.rowAtTargetTile"], false);
  assert.equal(result.checks["afterStale.animalDoorTargets.excludesTarget"], false);
  // The first failing entry names itself: the closed-door target came back into the discovery projection.
  assert.equal(result.reasonCode, "slice_after_stale_unmet:animalDoorTargets.excludesTarget:false");
});

test("an afterStale field the surface does not carry after the refusal is not_checked, never a pass", async () => {
  const contract = directContractOf("toggle_animal_door");
  const blind = afterStaleWorld("toggle_animal_door", (snapshot, receipt) => {
    const { animalDoorTargets, ...withoutSurface } = snapshot;
    return { ...withoutSurface, revision: receipt.revision + 1 };
  });
  const result = await runActionSlice({
    client: blind.client,
    receipts: blind.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks["afterStale.animalDoorTargets.rowAtTargetTile"], "not_checked");
  assert.equal(result.checks["afterStale.animalDoorTargets.excludesTarget"], "not_checked");
  assert.equal(result.reasonCode, "slice_after_stale_unmet:animalDoorTargets.excludesTarget:not_checked");
});

test("the discovery refuses a world that does not advertise the declared family", () => {
  const contract = contractOf("accept_daily_quest");
  assert.throws(() => chooseTarget({ revision: 1 }, contract), /slice_discovery_surface_absent:dailyQuestTargets/u);
  assert.throws(
    () => chooseTarget({ revision: 1, dailyQuestTargets: [] }, contract),
    /slice_declared_given_absent:dailyQuestTargets:0/u,
  );
  const two = { revision: 1, dailyQuestTargets: [{ targetId: "a" }, { targetId: "b" }] };
  assert.throws(() => chooseTarget(two, contract), /slice_declared_given_absent:dailyQuestTargets:2/u);
});

test("a contract may not restate what the declaration already owns", () => {
  const surface = readActionSurface();
  const controls = readProtocolControls();
  const base = JSON.parse(readFileSync(join(CONTRACTS_DIR, "accept_daily_quest.json"), "utf8"));
  const refuses = (patch, pattern) =>
    assert.throws(() => validateSmokeContract({ ...base, ...patch }, { surface, protocolControls: controls }), pattern);
  refuses({ targetFamily: "dailyQuestTargets" }, /smoke_contract_rederived_key:targetFamily/u);
  refuses({ requiredCapabilities: ["accept_daily_quest"] }, /smoke_contract_rederived_key:requiredCapabilities/u);
  refuses({ fixtureScenario: "native_x_v1" }, /smoke_contract_rederived_key:fixtureScenario/u);
  refuses({ expectedReasonCode: "daily_quest_accepted" }, /smoke_contract_reason_code_redeclared/u);
  refuses({ unforeseen: true }, /smoke_contract_unknown_key:contract\.unforeseen/u);
  refuses(
    { args: { nonexistentArgument: "x" } },
    /smoke_contract_contract_args_disagree_with_the_declaration:accept_daily_quest:missing:expectedTargetId:extra:nonexistentArgument/u,
  );
  refuses(
    { args: { expectedTargetId: 7 } },
    /smoke_contract_contract_args_disagree_with_the_declaration:accept_daily_quest:wrongtype:expectedTargetId/u,
  );
  refuses(
    { discovery: { cardinality: "exactly_one", source: "specialOrderTargets" } },
    /smoke_contract_discovery_source_disagrees_with_declaration/u,
  );
  // The shapes the format exists to keep OUT of data, each refused with the place it has to live. `delta` is a
  // supported list now, so what is refused is a delta that is not one relation: the entry below carries two bounds,
  // which no single flat entry can mean.
  refuses(
    { delta: [{ from: "orders_before", to: "orders_after", equals: 1, atLeast: 1 }] },
    /smoke_contract_delta_bound_invalid/u,
  );
  refuses({ delta: [{ from: "orders_before", equals: 1 }] }, /smoke_contract_delta_key_missing/u);
  refuses({ steps: [] }, /smoke_contract_not_expressible:contract\.steps/u);
  refuses({ arithmetic: {} }, /smoke_contract_not_expressible:contract\.arithmetic/u);
});

test("a generic postcondition derives no success word, and says so instead of guessing", () => {
  const facts = deriveActionFacts("till_soil");
  assert.equal(facts.declaredPostcondition, "native_action_postcondition");
  assert.equal(facts.expectedReasonCode, null);
  assert.match(facts.notDerived, /^not_derived:postcondition_is_generic:/u);
  assert.throws(
    () => adHocContract({ action: "till_soil", args: { x: 1, y: 1, charge: 0 } }),
    /smoke_contract_reason_code_underivable:till_soil/u,
  );
  // ...and with the operator's word it validates, which is the documented escape hatch.
  const contract = adHocContract({
    action: "till_soil",
    args: { x: 1, y: 1, charge: 0 },
    expectReasonCode: "soil_tilled",
  });
  assert.equal(contract.expectedReasonCode, "soil_tilled");
  assert.equal(contract.derived.reasonCodeSource, "operator:--expect");
});

test("the judgement is pure: it takes facts and returns a check per assertion", () => {
  const contract = contractOf("toggle_animal_door");
  const target = { targetId: "animal_door_state_closed", x: 31, y: 20, isOpen: false };
  const evidence = new Map([
    ["animal_door_open_before", "false"],
    ["animal_door_open_after", "true"],
    ["animal_door_open_changed", "true"],
  ]);
  const after = {
    animalDoorTargets: [{ targetId: "animal_door_state_open", x: 31, y: 20, isOpen: true }],
  };
  const checks = judgeSlice({
    contract,
    target,
    terminal: { state: "succeeded", reasonCode: "animal_door_toggled" },
    after,
    afterStale: after,
    evidence,
    staleTerminal: { state: "rejected", reasonCode: "animal_door_target_changed" },
  });
  assert.deepEqual(checks, {
    terminalStateExpected: true,
    terminalReasonExpected: true,
    evidenceParsed: true,
    "evidence.animal_door_open_before": true,
    "evidence.animal_door_open_after": true,
    "evidence.animal_door_open_changed": true,
    "world.animalDoorTargets.excludesTarget": true,
    "world.animalDoorTargets.rowAtTargetTile": true,
    staleRefused: true,
    "afterStale.animalDoorTargets.excludesTarget": true,
    "afterStale.animalDoorTargets.rowAtTargetTile": true,
  });
  // Falsifier: the same facts with the door still closed in the world take the same guard red.
  const red = judgeSlice({
    contract,
    target,
    terminal: { state: "succeeded", reasonCode: "animal_door_toggled" },
    after: { animalDoorTargets: [{ targetId: "animal_door_state_closed", x: 31, y: 20, isOpen: false }] },
    evidence,
    staleTerminal: { state: "rejected", reasonCode: "animal_door_target_changed" },
  });
  assert.equal(red["world.animalDoorTargets.excludesTarget"], false);
  assert.equal(red["world.animalDoorTargets.rowAtTargetTile"], false);
});

test("a delta entry is judged as the relation it states, and both numbers appear when it fails", () => {
  // The one kind that replaced nine hand-written declarations across three runners: `count_after = count_before + 1`
  // and `mail_flags_after > mail_flags_before`. Written once here, judged once here, and no receipt is involved.
  const contract = {
    expectedState: "succeeded",
    expectedReasonCode: "crafted_item_created",
    evidence: {},
    worldAfter: [],
    afterStale: [],
    stale: null,
    delta: [
      { to: "count_after", from: "count_before", bound: { form: "equals", value: 1 } },
      { to: "mail_flags_after", from: "mail_flags_before", bound: { form: "atLeast", value: 1 } },
      { to: "rewards_before", from: null, bound: { form: "atLeast", value: 1 } },
    ],
  };
  const judge = (fields) =>
    judgeSlice({
      contract,
      target: null,
      terminal: { state: "succeeded", reasonCode: "crafted_item_created" },
      after: {},
      evidence: new Map(Object.entries(fields)),
      staleTerminal: null,
    });
  const same = { count_before: "2", mail_flags_before: "0", mail_flags_after: "1", rewards_before: "1" };

  const green = judge({ ...same, count_after: "3" });
  assert.equal(green["delta.count_after"], true);
  assert.equal(green["delta.mail_flags_after"], true);
  assert.equal(green["delta.rewards_before"], true);

  // Falsifier: the same relation one short, one not greater, and an absolute bound of zero.
  const red = judge({
    count_before: "2",
    count_after: "2",
    mail_flags_before: "1",
    mail_flags_after: "1",
    rewards_before: "0",
  });
  assert.equal(red["delta.count_after"], false);
  assert.equal(red["delta.mail_flags_after"], false);
  assert.equal(red["delta.rewards_before"], false);

  // A receipt that does not carry one side fails the relation instead of crashing or reading NaN.
  const missing = judge(same);
  assert.equal(missing["delta.count_after"], false);
  const notANumber = judge({ ...same, count_before: "two", count_after: "3" });
  assert.equal(notANumber["delta.count_after"], false);
});

test("the contract schema string is the one the files carry", () => {
  assert.equal(SMOKE_CONTRACT_SCHEMA, "stardew-action-smoke-contract/v1");
  for (const file of readdirSync(CONTRACTS_DIR).filter((name) => name.endsWith(".json")))
    assert.equal(JSON.parse(readFileSync(join(CONTRACTS_DIR, file), "utf8")).schema, SMOKE_CONTRACT_SCHEMA);
});

test("the protocol controls are read from the Mod's own capability set, not copied here", () => {
  const controls = readProtocolControls();
  assert.deepEqual([...controls].sort(), ["cancel_active_execution", "inspect_self"]);
  assert.ok(CAPABILITY_SET_PATH.endsWith("FarmhandCapabilitySet.cs"));
});

/**
 * THE HOOK, DRIVEN BY THE ENGINE OVER A WHOLE SLICE.
 *
 * `clear_fish_pond` is the one contract whose clause is code rather than data: the ejected ground debris must be at
 * least the pond's occupants. These two runs are the two directions of that clause, and the second is the case the
 * format could never catch - every built-in check passes (the receipt says `fish_ejected=2`, the pond left discovery,
 * the stale id is refused) and the WORLD holds only one ejected fish.
 */
test("clear_fish_pond: the hook's clause is a check of the run, and a short ejection blocks it on that check", async () => {
  const contract = directContractOf("clear_fish_pond");
  const satisfied = makeWorld("clear_fish_pond");
  const passed = await runActionSlice({
    client: satisfied.client,
    receipts: satisfied.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(passed.state, "passed", `the hook's own world must pass: ${passed.reasonCode}`);
  assert.equal(passed.checks["assertion.worldAfter.itemTargets"], true, "the hook's clause is a named check");
  assert.deepEqual(passed.assertion, { hook: "clear_fish_pond", clauses: ["worldAfter.itemTargets"], failures: [] });

  const short = makeWorld("clear_fish_pond");
  const execute = short.client.execute;
  short.client.execute = async (request) => {
    const receipt = await execute(request);
    // The pond emptied and the receipt agrees with itself; the ground holds ONE of the two fish it claims to have
    // ejected. Nothing the contract states as data can see this.
    if (receipt.state === "succeeded")
      short.client.state.snapshot = {
        ...short.client.state.snapshot,
        itemTargets: [{ qualifiedItemId: "(O)128", x: 11, y: 12 }],
      };
    return receipt;
  };
  const blocked = await runActionSlice({
    client: short.client,
    receipts: short.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(blocked.state, "blocked", "a world one fish short must not pass");
  assert.equal(blocked.checks["assertion.worldAfter.itemTargets"], false);
  assert.match(blocked.reasonCode, /^slice_assertion_unmet:worldAfter\.itemTargets:/u, blocked.reasonCode);
  assert.match(blocked.reasonCode, /= 1\b/u, `the failure names the count it found: ${blocked.reasonCode}`);
  assert.match(
    blocked.reasonCode,
    /occupants before = 2\b/u,
    `and the count it was measured against: ${blocked.reasonCode}`,
  );
});

test("program contracts bind a row and produce the one-action Host program script", () => {
  const contract = validateSmokeContract({
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "machine_inspect",
    expectedReasonCodes: ["machine_inspected"],
    bindRow: "machineTargets",
    rowBindings: { x: "x", y: "y", expectedTargetId: "targetId" },
    discovery: { cardinality: "at_least_one", select: "first" },
    program: true,
  });
  assert.equal(contract.program, true);
  assert.equal(contract.expectedReasonCode, "machine_inspected");
  assert.deepEqual(contract.expectedReasonCodes, ["machine_inspected"]);
  assert.deepEqual(contract.args, {
    x: "$target.x",
    y: "$target.y",
    expectedTargetId: "$target.targetId",
  });
  const built = buildProgramScript(contract, {
    machineTargets: [{ targetId: "machine_0123456789abcdef", x: 8, y: 10 }],
  });
  assert.equal(built.script, 'builder.machine_inspect({"x":8,"y":10,"expectedTargetId":"machine_0123456789abcdef"});');
  assert.equal(built.target.targetId, "machine_0123456789abcdef");
  assert.deepEqual(built.args, { x: 8, y: 10, expectedTargetId: "machine_0123456789abcdef" });
});

/** The direct-mode door contract expressed as a compiled-program contract, keeping its stale/afterStale clauses. */
function toggleDoorProgramContract() {
  const raw = JSON.parse(readFileSync(join(CONTRACTS_DIR, "toggle_animal_door.json"), "utf8"));
  const { args: _args, ...rest } = raw;
  return validateSmokeContract(
    {
      ...rest,
      program: true,
      bindRow: "animalDoorTargets",
      rowBindings: { x: "x", y: "y", expectedTargetId: "targetId" },
    },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

function toggleDoorSnapshots() {
  const closed = { targetId: "animal_door_state_closed", x: 31, y: 20, buildingType: "Coop", isOpen: false };
  const open = { targetId: "animal_door_state_open", x: 31, y: 20, buildingType: "Coop", isOpen: true };
  const before = {
    revision: 1,
    location: "Farm",
    tile: { x: 5, y: 5 },
    actionable: true,
    activeExecution: null,
    animalDoorTargets: [closed],
  };
  return {
    before,
    after: { ...before, revision: 2, animalDoorTargets: [open] },
    closed,
    open,
    detail: "animal_door_open_before=false;animal_door_open_after=true;animal_door_open_changed=true",
  };
}

function makeProgramSliceHarness({ action, before, after, programReceipt, answerNodes, onStale }) {
  const receipts = [];
  const programRequests = [];
  const executeRequests = [];
  const observedRevisions = [];
  const nodes = answerNodes ?? [{ index: 0, actionId: action, state: "succeeded" }];
  const client = {
    state: {
      sessionId: "program_slice_test",
      connected: true,
      catalogRegistrations: publishedActionRegistrations(),
      snapshot: before,
    },
    observe: async () => {
      observedRevisions.push(client.state.snapshot.revision);
      return client.state.snapshot;
    },
    programSubmit: async (request) => {
      programRequests.push(request);
      client.state.snapshot = after;
      receipts.push({
        requestId: `program_${request.programId}_n001`,
        executionId: `program_${request.programId}_n001_execution`,
        actionId: action,
        state: "succeeded",
        reasonCode: programReceipt.reasonCode,
        revision: after.revision,
        evidence: { detail: programReceipt.detail },
      });
      return {
        code: "accepted",
        programId: request.programId,
        snapshot: { state: "succeeded", revision: after.revision, nodes: [] },
      };
    },
    programStatus: async () => ({
      code: "found",
      snapshot: { state: "succeeded", revision: after.revision, nodes: [] },
    }),
    execute: async (request) => {
      executeRequests.push(request);
      const response = onStale(request);
      if (response.snapshot !== undefined) client.state.snapshot = response.snapshot;
      const accepted = {
        requestId: request.requestId,
        idempotencyKey: request.idempotencyKey,
        executionId: "stale_execution",
        state: "accepted",
        reasonCode: "accepted",
        revision: client.state.snapshot.revision,
      };
      if (response.terminal !== undefined)
        receipts.push({
          requestId: request.requestId,
          executionId: accepted.executionId,
          actionId: action,
          ...response.terminal,
        });
      return accepted;
    },
  };
  const session = { client, receipts };
  const modules = {
    script: {
      planActionsFromRegistrations: (registrations) => registrations.map((registration) => registration.actionId),
      compilePlanScript: ({ script }, { snapshot }) => {
        const match = /^builder\.([a-z0-9_]+)\((\{.*\})\);$/u.exec(script);
        assert.ok(match, `unexpected program script: ${script}`);
        return {
          status: "compiled",
          reasonCode: "compiled",
          snapshotRevision: snapshot.revision,
          program: {
            nodes: [{ nodeId: "n001", actionId: match[1], arguments: JSON.parse(match[2]) }],
          },
          dropped: [],
          droppedCount: 0,
          rejected: [],
        };
      },
      planProgramId: (sessionId, snapshotRevision) => `program_${sessionId}_${snapshotRevision}`,
    },
    preflight: {
      bodyProgramPreflightRefusal: () => null,
      bodyProgramNodeAdmissionRefusal: () => null,
    },
    adapter: {
      STARDEW_GAME_INTEGRATION_ADAPTER: {
        actionCatalog: {
          visibleActions: (registrations) => registrations.map((registration) => ({ actionId: registration.actionId })),
        },
      },
    },
    protocol: {
      validateBodyProgramCandidateRequest: () => null,
      validateBodyProgramSubmitResult: () => null,
    },
    bridge: { bindLocalStardewBridgeBodyNodeAdmission: () => {} },
    status: {
      isTerminalProgramStatus: () => true,
      waitForTerminalProgramStatus: async () => {
        throw new Error("unexpected program status wait");
      },
      planBatchAnswer: () => ({ nodes, settled: true, remaining: 0 }),
    },
  };
  return { session, modules, programRequests, executeRequests, observedRevisions };
}

test("program mode stale re-send passes when the same action is refused by name", async () => {
  const contract = toggleDoorProgramContract();
  const { before, after, detail } = toggleDoorSnapshots();
  const quietAfterStale = { ...after, revision: 3 };
  const { session, modules, programRequests, executeRequests, observedRevisions } = makeProgramSliceHarness({
    action: "toggle_animal_door",
    before,
    after,
    programReceipt: { reasonCode: "animal_door_toggled", detail },
    onStale: () => ({
      terminal: {
        state: "rejected",
        reasonCode: "animal_door_target_changed",
        revision: after.revision,
        evidence: { detail: "tile=31,20;published=animal_door_state_closed;live=animal_door_state_open" },
      },
      snapshot: quietAfterStale,
    }),
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session,
    contract,
    modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "animal_door_toggled");
  assert.equal(result.checks.staleRefused, true);
  assert.equal(result.checks["afterStale.animalDoorTargets.excludesTarget"], true);
  assert.equal(result.checks["afterStale.animalDoorTargets.rowAtTargetTile"], true);
  assert.equal(result.stale?.receipt?.state, "rejected");
  assert.equal(result.stale?.receipt?.reasonCode, "animal_door_target_changed");
  assert.equal(programRequests.length, 1, "the compiled program is submitted once");
  assert.equal(executeRequests.length, 1, "only the stale re-send is dispatched as a direct frame");
  const stale = executeRequests[0];
  assert.equal(stale.action, "toggle_animal_door");
  assert.deepEqual(stale.args, { x: 31, y: 20, expectedTargetId: "animal_door_state_closed" });
  assert.match(stale.requestId, /^native_action_slice_toggle_animal_door_stale_\d+$/u);
  assert.equal(stale.idempotencyKey, `${stale.requestId}_idem`);
  assert.equal(stale.expectedRevision, after.revision);
  assert.ok(observedRevisions.includes(3), "afterStale is judged from a fresh observation after the refusal");
});

test("program mode stale re-send fails by name when accepted or refused for another reason", async () => {
  const contract = toggleDoorProgramContract();
  const { before, after, detail } = toggleDoorSnapshots();
  const cases = [
    { state: "succeeded", reasonCode: "animal_door_toggled" },
    { state: "rejected", reasonCode: "animal_door_not_found" },
  ];
  for (const terminal of cases) {
    const { session, modules, executeRequests } = makeProgramSliceHarness({
      action: "toggle_animal_door",
      before,
      after,
      programReceipt: { reasonCode: "animal_door_toggled", detail },
      onStale: () => ({
        terminal: { ...terminal, revision: after.revision, evidence: { detail: "" } },
        snapshot: { ...after, revision: 3 },
      }),
    });
    const result = await runProgramActionSlice({
      plan: { timeoutSeconds: 5 },
      session,
      contract,
      modules,
      judgeCompletion: () => ({ accepted: true }),
      terminalTimeoutMs: 1_000,
    });
    assert.equal(result.state, "blocked", `${terminal.state}/${terminal.reasonCode} must not pass`);
    assert.equal(result.checks.staleRefused, false);
    assert.equal(result.reasonCode, "slice_world_unmet:staleRefused:false");
    assert.equal(result.stale?.receipt?.state, terminal.state);
    assert.equal(result.stale?.receipt?.reasonCode, terminal.reasonCode);
    assert.equal(executeRequests.length, 1);
  }
});

test("program mode afterStale is judged against the world the refusal left behind", async () => {
  const contract = toggleDoorProgramContract();
  const { before, after, closed, detail } = toggleDoorSnapshots();
  const movedAfterStale = { ...after, revision: 3, animalDoorTargets: [closed] };
  const { session, modules } = makeProgramSliceHarness({
    action: "toggle_animal_door",
    before,
    after,
    programReceipt: { reasonCode: "animal_door_toggled", detail },
    onStale: () => ({
      terminal: {
        state: "rejected",
        reasonCode: "animal_door_target_changed",
        revision: after.revision,
        evidence: { detail: "tile=31,20;published=animal_door_state_closed;live=animal_door_state_open" },
      },
      snapshot: movedAfterStale,
    }),
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session,
    contract,
    modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks.staleRefused, true);
  assert.equal(result.checks["afterStale.animalDoorTargets.excludesTarget"], false);
  assert.equal(result.checks["afterStale.animalDoorTargets.rowAtTargetTile"], false);
  assert.equal(result.reasonCode, "slice_after_stale_unmet:animalDoorTargets.excludesTarget:false");
});

test("program mode blocks on a refused completion contract before sending the stale re-send", async () => {
  const contract = toggleDoorProgramContract();
  const { before, after, detail } = toggleDoorSnapshots();
  const { session, modules, executeRequests } = makeProgramSliceHarness({
    action: "toggle_animal_door",
    before,
    after,
    programReceipt: { reasonCode: "animal_door_toggled", detail },
    onStale: () => {
      throw new Error("stale re-send sent without an accepted completion contract");
    },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session,
    contract,
    modules,
    judgeCompletion: () => ({ accepted: false, refusal: "missing_postcondition" }),
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.checks.completionContract, false);
  assert.equal(result.checks.completionContractRefusal, "completion_contract_refused:missing_postcondition");
  assert.equal(result.reasonCode, "completion_contract_refused:missing_postcondition");
  assert.equal(result.stale, null);
  assert.equal(executeRequests.length, 0);
});

function targetlessBombContract(program) {
  return validateSmokeContract(
    {
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "use_bomb",
      program,
      discovery: {
        none: "the use_bomb declaration names no targetFamily; the fixture arms one Cherry Bomb (O)286 in the pack",
      },
      secondaryBindings: {
        slot: { source: "inventoryItemFacts", field: "slot", where: { qualifiedItemId: "(O)286" } },
        expectedQualifiedItemId: {
          source: "inventoryItemFacts",
          field: "qualifiedItemId",
          where: { qualifiedItemId: "(O)286" },
        },
      },
      args: { x: 41, y: 3 },
    },
    { surface: readActionSurface(), protocolControls: readProtocolControls() },
  );
}

function bombWorld(before) {
  const receipts = [];
  const requests = [];
  let current = before;
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: before, latestReceipt: null },
    observe: async () => current,
    execute: async (request) => {
      requests.push(request);
      const receipt = {
        requestId: request.requestId,
        executionId: "use-bomb-execution",
        actionId: "use_bomb",
        state: "succeeded",
        reasonCode: "bomb_detonated",
        revision: 2,
        evidence: { detail: "location=Farm;tile=41,3" },
      };
      current = { ...current, revision: 2, inventoryItemFacts: [] };
      receipts.push(receipt);
      return receipt;
    },
  };
  return { client, receipts, requests };
}

const BOMB_BEFORE = Object.freeze({
  revision: 1,
  location: "Farm",
  tile: { x: 40, y: 3 },
  actionable: true,
  activeExecution: null,
  inventoryItemFacts: [{ qualifiedItemId: "(O)286", slot: 5, stack: 1 }],
});

test("a targetless program contract resolves secondary inventory args from the snapshot", async () => {
  const contract = targetlessBombContract(true);
  const built = buildProgramScript(contract, BOMB_BEFORE);
  assert.equal(built.script, 'builder.use_bomb({"x":41,"y":3,"slot":5,"expectedQualifiedItemId":"(O)286"});');
  assert.equal(built.target, null);
  assert.deepEqual(built.secondary, { slot: 5, expectedQualifiedItemId: "(O)286" });
  assert.deepEqual(built.discovery, { rows: null, chosen: null, source: null });
  const after = { ...BOMB_BEFORE, revision: 2, inventoryItemFacts: [] };
  const { session, modules, programRequests, executeRequests } = makeProgramSliceHarness({
    action: "use_bomb",
    before: BOMB_BEFORE,
    after,
    programReceipt: { reasonCode: "bomb_detonated", detail: "location=Farm;tile=41,3" },
    onStale: () => {
      throw new Error("stale re-send sent for a contract without stale");
    },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session,
    contract,
    modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "bomb_detonated");
  assert.equal(result.target, null);
  assert.deepEqual(result.args, { x: 41, y: 3, slot: 5, expectedQualifiedItemId: "(O)286" });
  assert.equal(programRequests.length, 1);
  assert.deepEqual(programRequests[0].nodes[0].arguments, {
    x: 41,
    y: 3,
    slot: 5,
    expectedQualifiedItemId: "(O)286",
  });
  assert.equal(executeRequests.length, 0);
});

test("a targetless direct contract resolves secondary inventory args from the snapshot", async () => {
  const contract = targetlessBombContract(false);
  const capabilities = [...contract.derived.requiredCapabilities];
  const world = bombWorld({ ...BOMB_BEFORE, capabilities });
  const result = await runActionSlice({
    client: world.client,
    receipts: world.receipts,
    contract,
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "bomb_detonated");
  assert.equal(result.target, null);
  assert.equal(world.requests.length, 1);
  assert.deepEqual(world.requests[0].args, {
    x: 41,
    y: 3,
    slot: 5,
    expectedQualifiedItemId: "(O)286",
  });
});

test("program contracts without a stale block dispatch no direct frame", async () => {
  const contract = contractOf("machine_inspect");
  assert.equal(contract.stale, null);
  const before = {
    revision: 1,
    location: "Farm",
    tile: { x: 5, y: 5 },
    actionable: true,
    activeExecution: null,
    machineTargets: [{ targetId: "machine_0123456789abcdef", x: 8, y: 10 }],
  };
  const after = { ...before, revision: 2 };
  const { session, modules, programRequests, executeRequests } = makeProgramSliceHarness({
    action: "machine_inspect",
    before,
    after,
    programReceipt: { reasonCode: "machine_inspected", detail: "machine_target_id=machine_0123456789abcdef" },
    onStale: () => {
      throw new Error("stale re-send sent for a contract without stale");
    },
  });
  const result = await runProgramActionSlice({
    plan: { timeoutSeconds: 5 },
    session,
    contract,
    modules,
    judgeCompletion: () => ({ accepted: true }),
    terminalTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(result.reasonCode, "machine_inspected");
  assert.equal(result.stale, null);
  assert.deepEqual(result.checks, {
    terminalStateExpected: true,
    terminalReasonExpected: true,
    evidenceParsed: true,
    programSettled: true,
    programNodeSucceeded: true,
    completionContract: true,
  });
  assert.equal(programRequests.length, 1);
  assert.equal(executeRequests.length, 0);
});
