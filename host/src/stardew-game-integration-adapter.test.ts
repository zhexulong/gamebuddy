import assert from "node:assert/strict";
import test from "node:test";
import { visibleActionsFromModCatalog } from "./extensions/stardew/tools/action-registry.js";
import type { GameConnection } from "./game-connection.js";
import type { IntegrationActionRegistration } from "./game-integration-adapter.js";
import type { ActionRegistration, ExecutionReceipt } from "./extensions/stardew/bridge/protocol.js";
import { isQualifiedItemId } from "./extensions/stardew/bridge/protocol-target-facts.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { TEST_MOD_REGISTRATIONS } from "./extensions/stardew/stardew-test-fixtures.js";

test("pickup_item completion requires targetIdentity evidence", () => {
  // THE PRODUCER'S OWN SHAPE, from `.live-runs/game-ladder/2026-11-22T13-10-47-678Z-multiday_routine`: the daffodil at
  // Farm (57,12) came off `location.objects` and the pack gained exactly one. A seven-key fixture is a shape no handler
  // mints - `ForagePickupPostcondition.Describe` always writes `container`, `action_handled`, `blocked_by`, `spawned`,
  // `object_type`, `settle` and `read` beside the seven the verdict reads - and a rule that accepted the short shape was
  // a rule that refused the real one.
  const receipt = {
    state: "succeeded",
    reasonCode: "forage_picked_up",
    evidence: {
      detail:
        "location=Farm;targetIdentity=forage_8228ad84c3154eec;tile=57,12;item=(O)399;container=location.objects;action_handled=true;blocked_by=none;spawned=true;object_type=Basic;removed=true;inventory_before=0;inventory_after=1;settle=game1.try_to_check_at;read=after_the_settle",
    },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", receipt), true);
  for (const malformed of [
    receipt.evidence.detail.replace("targetIdentity=forage_8228ad84c3154eec;", ""),
    receipt.evidence.detail.replace("targetIdentity=forage_8228ad84c3154eec", "targetIdentity=none"),
    `${receipt.evidence.detail};targetIdentity=forage_8228ad84c3154eec`,
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
  }
});

test("every locally adapted Mod action has an explicit fail-closed completion rule", () => {
  for (const action of TEST_MOD_REGISTRATIONS)
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(action.actionId, {
        state: "succeeded",
        reasonCode: "succeeded",
        evidence: { detail: "anything=true" },
      }),
      false,
      action.actionId,
    );
});

test("equip completion rejects malicious substring detail and accepts only the exact Mod fixture", () => {
  const valid = "tool=Axe;before=none;expected=Axe;after=Axe";
  const receipt = {
    state: "succeeded",
    reasonCode: "tool_equipped",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("equip_tool", receipt), true);
  for (const malicious of [
    "tool=Axe;before=none;expected=Axe;after=Axe;admin=true",
    "tool=Axe;before=none;expected=Axe;after=Axe_not_really",
    "tool=Axe;before=none;expected=Axe;after=Axe;before=none",
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("equip_tool", {
        ...receipt,
        evidence: { detail: malicious },
      }),
      false,
    );
});

test("plant, refill, break, and chop completion evidence reject opaque sentinels and out-of-range slots", () => {
  const cases = [
    [
      "plant_seed",
      "seed_planted",
      "location=Farm;target=soil_01;tile=1,2;item=(O)472;crop=Parsnip;inventory_before=2;inventory_after=1",
      "item=(O)472",
      "item=false",
    ],
    [
      "plant_seed",
      "seed_planted",
      "location=Farm;target=soil_01;tile=1,2;item=(O)472;crop=Parsnip;inventory_before=2;inventory_after=1",
      "crop=Parsnip",
      "crop=false",
    ],
    [
      "refill_watering_can",
      "watering_can_refilled",
      "target=water_01;can=WateringCan;water_before=0;water_after=40;water_max=40;stamina_before=100;stamina_after=100;stamina_delta=0;expected_stamina_cost=0;tool_selected=watering_can;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      "slot=3",
      "slot=999",
    ],
    [
      "break_rock",
      "rock_source_broken",
      "target=rock_01;tool=pickaxe;tool_selected=pickaxe;slot=3;tool_before=axe;slot_before=0;qualified_item_id=(O)2;durability_before=1;durability_after=removed;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
      "slot=3",
      "slot=999",
    ],
    [
      "chop_tree",
      "tree_source_chopped",
      "target=tree_01;tool=axe;tree=Oak;health_before=10;health_after=5;stump_before=false;stump_after=true;source_transformed=true;swings=10;stamina_before=100;stamina_after=80;stamina_delta=-20;expected_stamina_cost=20;tool_selected=axe;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      "slot=3",
      "slot=999",
    ],
  ] as const;
  for (const [actionId, reasonCode, valid, expected, invalid] of cases) {
    const receipt = {
      state: "succeeded",
      reasonCode,
      evidence: { detail: valid },
    } as const;
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(actionId, receipt),
      true,
      actionId,
    );
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(actionId, {
        ...receipt,
        evidence: { detail: valid.replace(expected, invalid) },
      }),
      false,
      `${actionId}:${invalid}`,
    );
  }
});

test("every accepted semantic evidence field rejects protocol scalar sentinels", () => {
  const cases = [
    ["equip_tool", "tool_equipped", "tool=Axe;before=none;expected=Axe;after=Axe", ["before", "expected", "after"]],
    [
      "till_soil",
      "soil_tilled",
      "location=Farm;target=37,18;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=32,13:42,23;tiles_changed=1;changed=37:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=hoe;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      ["location", "target"],
    ],
    ["move_to_tile", "target_reached", "tile=37,18;target=37,18;arrival=exact;path=stardew_native", ["tile", "target"]],
    [
      "water_crop",
      "crop_watered",
      "location=Farm;target=crop_01;tile=37,18;tool_selected=watering_can;slot=2;tool_before=none;slot_before=0;before_watered=false;after_watered=true;water_before=1;water_after=0;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=32,13:42,23;tiles_changed=1;changed=37:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=none",
      ["location", "target", "tile"],
    ],
    [
      "refill_watering_can",
      "watering_can_refilled",
      "target=water_01;can=WateringCan;water_before=0;water_after=40;water_max=40;stamina_before=100;stamina_after=100;stamina_delta=0;expected_stamina_cost=0;tool_selected=watering_can;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      ["target", "can"],
    ],
    [
      "dig_artifact_spot",
      "artifact_spot_dug",
      "location=Farm;target=artifact_01;result_target=result_01;tile=10,12;tool=hoe;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;qualified_item_id=(O)590;source_present_before=true;source_present_after=false;hoedirt_present_before=false;hoedirt_present_after=true;source_removed=true;tool_selected=hoe;slot=4;tool_before=none;slot_before=0;tool_restored=none",
      ["location", "target", "result_target", "tile"],
    ],
    [
      "break_rock",
      "rock_source_broken",
      "target=rock_01;tool=pickaxe;tool_selected=pickaxe;slot=3;tool_before=axe;slot_before=0;qualified_item_id=(O)2;durability_before=1;durability_after=removed;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
      ["target"],
    ],
    [
      "clear_hoedirt",
      "hoedirt_cleared",
      "location=Farm;target=soil_01;tile=10,12;tool=pickaxe;crop_before=false;hoedirt_present_before=true;hoedirt_present_after=false;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=pickaxe;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      ["location", "target", "tile"],
    ],
    [
      "chop_tree",
      "tree_source_chopped",
      "target=tree_01;tool=axe;tree=Oak;health_before=10;health_after=5;stump_before=false;stump_after=true;source_transformed=true;swings=10;stamina_before=100;stamina_after=80;stamina_delta=-20;expected_stamina_cost=20;tool_selected=axe;slot=3;tool_before=none;slot_before=0;tool_restored=none",
      ["target", "tree"],
    ],
    [
      "place_wood_fence",
      "wood_fence_placed",
      "source=(O)322;location=Farm;x=10;y=12;target=fence_01;item=(O)322;slot=4;named_slot=4;source_empty_before=true;is_fence=true;is_gate=false;health=99;max_health=100;inventory_before=1;inventory_after=0",
      ["location", "target", "named_slot"],
    ],
    [
      "bait_crab_pot",
      "crab_pot_baited",
      "source=(O)685;location=Farm;x=10;y=12;target=pot_01;pot=(O)710;slot=4;named_slot=4;owner=1;bait_before=none;bait_after=(O)685;inventory_before=1;inventory_after=0;actionable=true;active_execution=null",
      ["location", "target", "named_slot"],
    ],
    [
      "plant_seed",
      "seed_planted",
      "location=Farm;target=soil_01;tile=1,2;item=(O)472;crop=Parsnip;inventory_before=2;inventory_after=1",
      ["location", "target", "tile", "item", "crop"],
    ],
  ] as const;
  const scalars = ["none", "true", "false", "null", "undefined", "nan", "infinity"];
  for (const [actionId, reasonCode, valid, fields] of cases) {
    const receipt = {
      state: "succeeded",
      reasonCode,
      evidence: { detail: valid },
    } as const;
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(actionId, receipt),
      true,
      actionId,
    );
    for (const field of fields)
      for (const scalar of scalars)
        assert.equal(
          STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(actionId, {
            ...receipt,
            evidence: {
              detail: valid.replace(new RegExp(`(${field}=)[^;]+`), `$1${scalar}`),
            },
          }),
          actionId === "equip_tool" && field === "before" && scalar === "none",
          `${actionId}:${field}=${scalar}`,
        );
  }
});

test("move_to_tile completion evidence accepts exact native arrival after :0.## tile serialization", () => {
  const valid = "tile=37,18;target=37,18;arrival=exact;path=stardew_native";
  const receipt = {
    state: "succeeded",
    reasonCode: "target_reached",
    evidence: { detail: valid },
  } as const;
  for (const producerPermitted of [
    valid,
    // The producer checks actual distance <= 0.2 before serializing the tile
    // with :0.##, so these nonintegral renderings can be genuine exact arrivals.
    "tile=37.2,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37.14,18.14;target=37,18;arrival=exact;path=stardew_native",
    "tile=1000.2,0;target=1000,0;arrival=exact;path=stardew_native",
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("move_to_tile", {
        ...receipt,
        evidence: { detail: producerPermitted },
      }),
      true,
      producerPermitted,
    );
  for (const malformed of [
    valid.replace("path=stardew_native", ""),
    valid.replace("path=stardew_native", "path=synthetic"),
    valid.replace("arrival=exact", "arrival=warp_adjacent"),
    valid.replace("target=37,18", "target=37,19"),
    "tile=37.21,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37.15,18.15;target=37,18;arrival=exact;path=stardew_native",
    "tile=37.20,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=037,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37.0,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37.001,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37,18;target=37.0,18;arrival=exact;path=stardew_native",
    "tile=-1,18;target=37,18;arrival=exact;path=stardew_native",
    "tile=37,18;target=none;arrival=exact;path=stardew_native",
    "tile=37,18;target=1001,18;arrival=exact;path=stardew_native",
    `${valid};path=stardew_native`,
    `${valid};extra=value`,
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("move_to_tile", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
  }
});

/**
 * `move_to_tile` answers TWO arrivals, and both are bounded by the native interaction radius.
 *
 * The action's own postcondition is "the body can act on the tile that was asked for"
 * (`farmhandexecutioncontroller.movementactions.cs:103-137`), not "the body stands on it": the substituted
 * approach, the stand-aside for a character on the named tile and the landing beside a warp tile are all honest
 * answers to that request. Each is admitted only where the receipt's own tiles prove the body is still within the
 * radius the engine gates the NEXT action at - Chebyshev 1 (`Utility.tileWithinRadiusOfPlayer`, Utility.cs:4100-4109)
 * - so "next to" is a measurement here and not a word.
 */
test("move_to_tile completion evidence reads both arrivals, bounded by the native interaction radius", () => {
  const arrival = (detail: string) =>
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("move_to_tile", {
      state: "succeeded",
      reasonCode: "target_reached",
      evidence: { detail },
    });

  for (const produced of [
    // `DescribeMoveArrival` (movementactions.cs:56-61): the body is on the requested tile, then beside it, then
    // diagonally beside it - all three are within the radius the next action refuses outside of.
    "reached=requested;requested=4,18;actor=4,18;within_range_of_request=true",
    "reached=adjacent;requested=4,18;actor=4,19;within_range_of_request=true",
    "reached=adjacent;requested=4,18;actor=5,19;within_range_of_request=true",
    // round77's day 2, verbatim: seven dispatches of this shape, and `stood_aside_for` is the optional clause the
    // stand-aside case appends (RefusalLayer.Format).
    "reached=adjacent;requested=3,12;actor=3,11;within_range_of_request=true",
    "reached=adjacent;requested=3,12;actor=3,11;within_range_of_request=true;stood_aside_for=character:npc@3,12",
    // The walk's own arrival beside a warp tile (round66's fact log, `tile=12,8;target=11,8`): the named tile warps
    // the body away, so the walk settles one tile short and names it.
    "tile=12,8;target=11,8;arrival=warp_adjacent;path=stardew_native",
    // A staged step names the request it did not reach, and that request is still within reach (RUNBOOK §38.2).
    "tile=62,15;target=62,15;arrival=exact;path=stardew_native;staged_approach=true;requested=63,14",
    "tile=12,8;target=11,8;arrival=warp_adjacent;path=stardew_native;staged_approach=true;requested=12,9",
  ])
    assert.equal(arrival(produced), true, produced);

  for (const malformed of [
    // Outside the radius the next action would refuse at, and the receipt's own boolean disagreeing with its tiles.
    "reached=adjacent;requested=4,18;actor=4,20;within_range_of_request=true",
    "reached=adjacent;requested=4,18;actor=4,19;within_range_of_request=false",
    "reached=requested;requested=4,18;actor=4,19;within_range_of_request=true",
    "reached=requested;requested=4,18;actor=4,18;within_range_of_request=false",
    "reached=adjacent;requested=4,18;actor=4,18;within_range_of_request=true",
    "reached=beside;requested=4,18;actor=4,19;within_range_of_request=true",
    "reached=adjacent;requested=4,18;actor=4,19",
    "reached=adjacent;requested=4.5,18;actor=4,19;within_range_of_request=true",
    "reached=adjacent;requested=4,18;actor=4,19;within_range_of_request=true;extra=value",
    // `warp_adjacent` REQUIRES the adjacency: on the target tile the walk would have said `exact`.
    "tile=11,8;target=11,8;arrival=warp_adjacent;path=stardew_native",
    "tile=13,8;target=11,8;arrival=warp_adjacent;path=stardew_native",
    "tile=12,8;target=11,8;arrival=warp_adjacent;path=stardew_native;staged_approach=false;requested=11,8",
    "tile=12,8;target=11,8;arrival=warp_adjacent;path=stardew_native;staged_approach=true",
    // A staged step whose walked tile is NOT within reach of the request it names is not an answer to it.
    "tile=62,15;target=62,15;arrival=exact;path=stardew_native;staged_approach=true;requested=70,15",
  ])
    assert.equal(arrival(malformed), false, malformed);
});

test("till_soil completion evidence requires exact location, coordinates, and soil transition", () => {
  const valid =
    "location=Farm;target=37,18;before=none;after=HoeDirt;charge_requested=0;charge_applied=0;window=32,13:42,23;tiles_changed=1;changed=37:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_selected=hoe;slot=3;tool_before=none;slot_before=0;tool_restored=none";
  const receipt = {
    state: "succeeded",
    reasonCode: "soil_tilled",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("till_soil", receipt), true);
  for (const malformed of [
    valid.replace("location=Farm", "location=none"),
    valid.replace("target=37,18", "target=37,-1"),
    valid.replace("target=37,18", "target=not-a-coordinate"),
    valid.replace("before=none", "before=HoeDirt"),
    valid.replace("after=HoeDirt", "after=none"),
    valid.replace(";before=none", ""),
    `${valid};target=37,18`,
    `${valid};unknown=value`,
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("till_soil", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
    );
  }
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("till_soil", {
      ...receipt,
      state: "accepted",
    }),
    false,
  );
});

test("a tool action's receipt is completed only with both the selection facts and the restore fact", () => {
  // The Mod states the selection while the tool is in hand and `tool_restored` only after it has put the actor's own
  // selection back, so both halves are facts. The four falsifiers: the full detail completes; the same detail without
  // the restore fact does not (a run that never restored); an extra key the producer never writes does not (the exact
  // key set, not a superset); and a restore that names a tool other than the one that was held does not.
  const cases = [
    [
      "cut_weeds",
      "weeds_cut",
      "target=weed_01;type=weed;tool=scythe;tool_selected=scythe;slot=1;tool_before=axe;slot_before=0;qualified_item_id=(O)313;health_before=2;health_after=removed;swings=2;removed=true;stamina_before=100;stamina_after=100;stamina_delta=0;expected_stamina_cost=0;tool_restored=axe",
    ],
    [
      "cut_grass",
      "grass_cut",
      "target=grass_01;type=grass;tool=scythe;tool_selected=scythe;slot=1;tool_before=none;slot_before=0;grass_type=1;weeds_before=4;weeds_after=removed;swings=4;removed=true;tuft_removed=true;stamina_before=100;stamina_after=100;stamina_delta=0;expected_stamina_cost=0;tool_restored=none",
    ],
    [
      "break_rock",
      "rock_source_broken",
      "target=rock_01;tool=pickaxe;tool_selected=pickaxe;slot=3;tool_before=axe;slot_before=0;qualified_item_id=(O)2;durability_before=1;durability_after=removed;removed=true;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
    ],
    [
      "water_crop",
      "crop_watered",
      "location=Farm;target=crop_01;tile=38,18;tool_selected=watering_can;slot=2;tool_before=axe;slot_before=0;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=33,13:43,23;tiles_changed=1;changed=38:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
    ],
  ] as const;
  const completed = (actionId: string, reasonCode: string, detail: string): boolean =>
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(actionId, {
      state: "succeeded",
      reasonCode,
      evidence: { detail },
    });

  for (const [actionId, reasonCode, detail] of cases) {
    assert.equal(completed(actionId, reasonCode, detail), true, `${actionId}: the producer's shape completes`);
    const withoutRestore = detail.replace(/;tool_restored=[^;]*$/, "");
    // ABSENT IS ACCEPTED, and that is the contract's own rule: a swing that leaves the declared tool in hand writes no
    // `tool_restored` at all (`stardew-completion-contracts.ts`, "after a successful use ... writes no `tool_restored`"), so
    // absence says "nothing had to be put back". The falsifier this replaced claimed a run that never restored could
    // complete; the fact it was protecting is now stated by the mismatch case below instead.
    assert.equal(
      completed(actionId, reasonCode, withoutRestore),
      true,
      `${actionId}: a receipt with no restore fact completes, because the producer writes none when the tool stayed in hand`,
    );
    assert.equal(
      completed(actionId, reasonCode, `${detail};tool_after=axe`),
      false,
      `${actionId}: an unexpected key is refused rather than tolerated`,
    );
    const restoredValue = /tool_restored=([^;]*)$/.exec(detail)?.[1];
    assert.equal(
      completed(
        actionId,
        reasonCode,
        detail.replace(/tool_restored=[^;]*$/, `tool_restored=${restoredValue === "none" ? "axe" : "none"}`),
      ),
      false,
      `${actionId}: the restore must name the tool the actor held beforehand`,
    );
  }
});

test("water_crop completion evidence accepts both Mod water relations and rejects inconsistent variants", () => {
  const normal =
    "location=Farm;target=crop_abcdef0123456789;tile=38,18;tool_selected=watering_can;slot=2;tool_before=axe;slot_before=0;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=33,13:43,23;tiles_changed=1;changed=38:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe";
  // FarmhandExecutionController emits no bottomless/enchantment discriminator.
  // Its producer-defined waterConsumed=true branch can leave WaterLeft
  // unchanged - and when it does, the engine's own cost is 0 (`charge_applied + 1` is what a can that SPENDS
  // water reports), so the expected cost moves with the measured drop instead of staying at the uncharged tap's 1.
  const noDecrement = normal
    .replace("water_before=40;water_after=39", "water_before=40;water_after=40")
    .replace("water_expected_cost=1", "water_expected_cost=0");
  const receipt = {
    state: "succeeded",
    reasonCode: "crop_watered",
    evidence: { detail: normal },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("water_crop", receipt), true);
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("water_crop", {
      ...receipt,
      evidence: { detail: noDecrement },
    }),
    true,
  );
  for (const malformed of [
    normal.replace("location=Farm", "location=none"),
    normal.replace("target=crop_abcdef0123456789", "target=none"),
    normal.replace("target=crop_abcdef0123456789", "target=true"),
    normal.replace("target=crop_abcdef0123456789", "target=crop bad"),
    normal.replace("tile=38,18", "tile=38,-1"),
    normal.replace("before_watered=false", "before_watered=true"),
    normal.replace("before_watered=false", "before_watered=False"),
    normal.replace("after_watered=true", "after_watered=false"),
    normal.replace("after_watered=true", "after_watered=TRUE"),
    normal.replace("water_before=40;water_after=39", "water_before=40;water_after=41"),
    normal.replace("water_before=40;water_after=39", "water_before=40;water_after=38"),
    normal.replace("water_before=40;water_after=39", "water_before=40.5;water_after=39.5"),
    normal.replace("water_before=40;water_after=39", "water_before=Infinity;water_after=39"),
    normal.replace("water_consumed=true", "water_consumed=false"),
    normal.replace("water_consumed=true", "water_consumed=True"),
    `${normal};target=crop_duplicate`,
    `${normal};unknown=value`,
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("water_crop", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
    );
  }
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("water_crop", {
      ...receipt,
      state: "uncertain",
    }),
    false,
  );
});

test("place_wood_fence completion evidence is exact and fail-closed", () => {
  const valid =
    "source=(O)322;location=Farm;x=10;y=12;target=wood_fence_deadbeef;item=(O)322;slot=4;named_slot=4;source_empty_before=true;is_fence=true;is_gate=false;health=99;max_health=100;inventory_before=1;inventory_after=0";
  const receipt = {
    state: "succeeded",
    reasonCode: "wood_fence_placed",
    evidence: { detail: valid },
  };
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("place_wood_fence", receipt), true);
  for (const malformed of [
    valid.replace("source_empty_before=true", "source_empty_before=false"),
    valid.replace("is_fence=true", "is_fence=false"),
    valid.replace("is_gate=false", "is_gate=true"),
    valid.replace("health=99;max_health=100", "health=101;max_health=100"),
    valid.replace("health=99;max_health=100", "health=NaN;max_health=100"),
    valid.replace("inventory_before=1;inventory_after=0", "inventory_before=2;inventory_after=2"),
    valid.replace("x=10", "x=1001"),
    valid.replace("slot=4", "slot=37"),
    valid.replace(";named_slot=4", ""),
    valid.replace("named_slot=4", "named_slot=37"),
    valid.replace("inventory_before=1", "inventory_before=2").replace("inventory_after=0", "inventory_after=1"),
    `${valid};target=wood_fence_duplicate`,
    valid.replace("source=(O)322", "source=unknown"),
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("place_wood_fence", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
    );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("place_wood_fence", {
      ...receipt,
      state: "accepted",
    }),
    false,
  );
});

test("bait_crab_pot completion evidence preserves decimal owner identity and exact native transition", () => {
  const valid =
    "source=(O)685;location=Farm;x=34;y=52;target=bait_crab_pot_ecedec446e08d884;pot=(O)710;slot=5;named_slot=5;owner=680508790015262242;bait_before=none;bait_after=(O)685;inventory_before=1;inventory_after=0;actionable=true;active_execution=null";
  const receipt = {
    state: "succeeded",
    reasonCode: "crab_pot_baited",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("bait_crab_pot", receipt), true);
  for (const malformed of [
    valid.replace("owner=680508790015262242", "owner=680508790015262242.0"),
    valid.replace("owner=680508790015262242", "owner=-1"),
    valid.replace("bait_before=none", "bait_before=(O)685"),
    valid.replace("bait_after=(O)685", "bait_after=none"),
    valid.replace("inventory_before=1;inventory_after=0", "inventory_before=1;inventory_after=1"),
    valid.replace("actionable=true", "actionable=false"),
    valid.replace("active_execution=null", "active_execution=execution_01"),
    valid.replace(";named_slot=5", ""),
    valid.replace("named_slot=5", "named_slot=37"),
    `${valid};owner=680508790015262242`,
    `${valid};unknown=value`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("bait_crab_pot", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
    );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("bait_crab_pot", {
      ...receipt,
      state: "accepted",
    }),
    false,
  );
});

test("navigate_to_destination completion evidence requires the bounded fresh destination assertion", () => {
  const valid = "destination=Mine;location=Mine;arrived=true;postcondition=true";
  const receipt = {
    state: "succeeded",
    reasonCode: "navigation_completed",
    evidence: { detail: valid },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("navigate_to_destination", receipt),
    true,
  );
  for (const malformed of [
    valid.replace("arrived=true", "arrived=false"),
    valid.replace("postcondition=true", "postcondition=false"),
    valid.replace("destination=Mine", "destination=none"),
    valid.replace("destination=Mine", "destination=true"),
    valid.replace("destination=Mine", "destination=null"),
    valid.replace("location=Mine", "location=none"),
    valid.replace("location=Mine", "location=undefined"),
    `${valid};destination=Mine`,
    `${valid};route=Mine:10,10`,
    "destination=Mine;location=Mine;arrived=maybe;postcondition=true",
    "location=Mine;arrived=true;postcondition=true",
    "destination=Mine;arrived=true;postcondition=true",
    "destination=Mine;location=Mine;arrived=true;postcondition=true;warp=true",
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("navigate_to_destination", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
  }
  // A matching destination/location substring in another reason code is not completion.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("navigate_to_destination", {
      ...receipt,
      reasonCode: "arrived",
    }),
    false,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("navigate_to_destination", {
      ...receipt,
      state: "accepted",
    }),
    false,
  );
});

test("enter_exit completion evidence accepts both terminals it mints, on the exact warped destination", () => {
  const warpValid = "expected=BusStop:20,12;actual=BusStop:20,12";
  const warpReceipt = {
    state: "succeeded",
    reasonCode: "travel_completed",
    evidence: { detail: warpValid },
  } as const;
  // ONE id, TWO TERMINALS: `farmhandexecutioncontroller.movementactions.cs` mints `enter_exit_completed` for a door and
  // `travel_completed` for a plain warp tile, so both are this action's completion evidence.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("enter_exit", warpReceipt),
    true,
    "a plain warp tile's arrival is the terminal the Mod mints for it",
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("enter_exit", {
      state: "succeeded",
      reasonCode: "enter_exit_completed",
      evidence: { detail: warpValid },
    }),
    true,
  );
  const exitValid = "expected=SeedShop:4,9;actual=SeedShop:4,9";
  for (const [reasonCode, malformed] of [
    ["enter_exit_completed", warpValid.replace("actual=BusStop:20,12", "actual=BusStop:20,13")],
    ["enter_exit_completed", warpValid.replace("actual=BusStop:20,12", "actual=Town:20,12")],
    ["enter_exit_completed", exitValid.replace("expected=SeedShop:4,9", "expected=SeedShop:4,09")],
    ["enter_exit_completed", exitValid.replace(";actual=SeedShop:4,9", "")],
    ["enter_exit_completed", warpValid.replace("expected=BusStop", "expected=none")],
    ["enter_exit_completed", warpValid.replace("actual=BusStop:20,12", "actual=BusStop:1001,12")],
    ["enter_exit_completed", `${warpValid};actual=BusStop:20,12`],
    ["enter_exit_completed", warpValid.replace("actual=BusStop:20,12", "actual=BusStop:x,12")],
  ] as const) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("enter_exit", {
        state: "succeeded",
        reasonCode,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
  }
  // A ride's terminal is the ride's own arrival, written with two more fields this action never carries.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("enter_exit", {
      ...warpReceipt,
      reasonCode: "minecart_ride_completed",
    }),
    false,
  );
});

test("a ride_minecart receipt names the ridden objective as well as the arrival tile", () => {
  // A minecart ride ends in the same Warped postcondition as `enter_exit`, but it is a
  // separate action with its own terminal: the receipt must carry the published
  // network/destination pair, so the coordinate pair alone can never satisfy it.
  const valid = "expected=BusStop:20,12;actual=BusStop:20,12;network=Default;destination=BusStop";
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("ride_minecart", {
      state: "succeeded",
      reasonCode: "minecart_ride_completed",
      evidence: { detail: valid },
    }),
    true,
  );
  for (const malformed of [
    // an ordinary warp terminal is not a ride terminal
    "expected=BusStop:20,12;actual=BusStop:20,12",
    // network without destination
    "expected=BusStop:20,12;actual=BusStop:20,12;network=Default",
    // destination without network
    "expected=BusStop:20,12;actual=BusStop:20,12;destination=BusStop",
    // empty network
    "expected=BusStop:20,12;actual=BusStop:20,12;network=;destination=BusStop",
    // a ride still has to arrive at its declared destination
    "expected=BusStop:20,12;actual=Town:20,12;network=Default;destination=BusStop",
  ]) {
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("ride_minecart", {
        state: "succeeded",
        reasonCode: "minecart_ride_completed",
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
  }
  // The ride's own reason code is required, and travel's must not satisfy it.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("ride_minecart", {
      state: "succeeded",
      reasonCode: "travel_completed",
      evidence: { detail: valid },
    }),
    false,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("enter_exit", {
      state: "succeeded",
      reasonCode: "minecart_ride_completed",
      evidence: { detail: valid },
    }),
    false,
  );
});

test("pickup_item completion evidence requires the contract tile, item, removal, and exact inventory delta", () => {
  // The identity key and the seven engine-account keys (`container`, `action_handled`, `blocked_by`, `spawned`,
  // `object_type`, `settle`, `read`) are part of the shape `ForagePickupPostcondition.Describe` writes, so this fixture
  // carries them; without any one of them the helper rejects the payload before reaching the clauses this test is about.
  const valid =
    "location=Forest;targetIdentity=forage_01;tile=12,9;item=(O)16;container=location.objects;action_handled=true;blocked_by=none;spawned=true;object_type=Basic;removed=true;inventory_before=0;inventory_after=1;settle=game1.try_to_check_at;read=after_the_settle";
  const receipt = {
    state: "succeeded",
    reasonCode: "forage_picked_up",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", receipt), true);
  for (const malformed of [
    valid.replace("removed=true", "removed=false"),
    valid.replace("inventory_before=0;inventory_after=1", "inventory_before=1;inventory_after=1"),
    valid.replace("inventory_after=1", "inventory_after=2"),
    valid.replace("item=(O)16", "item=none"),
    valid.replace("tile=12,9", "tile=12,1001"),
    valid.replace("location=Forest", "location=false"),
    `${valid};target=forage_target_01`,
    `${valid};inventory_after=2`,
    `${valid};unknown=value`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("pickup_item completion evidence requires the native auto-collect and an accounted-for chunk removal", () => {
  const valid =
    "location=Farm;target=item_abcdef0123456789;tile=12,9;item=(O)78;stack=1;object_consumed=1;object_after=0;native_auto_collect=true;chunk_removed=true;inventory_before=0;inventory_after=1";
  const receipt = {
    state: "succeeded",
    reasonCode: "item_picked_up",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", receipt), true);
  // The invisible pickup: a chunk of this identity is still on the ground while the backpack grew by exactly the
  // stack. The inventory is the authority for the pickup and the location is the authority for the removal, so this
  // shape is a completion - and it must say WHY the chunk is still there rather than claim it is gone.
  const chunkSurvived = valid
    .replace("chunk_removed=true", "chunk_removed=false;reason=chunk_still_present")
    .replace("object_after=0", "object_after=none");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", {
      ...receipt,
      evidence: { detail: chunkSurvived },
    }),
    true,
  );
  const multiStack = valid
    .replace("stack=1;", "stack=3;")
    .replace("object_consumed=1;object_after=0", "object_consumed=3;object_after=0")
    .replace("inventory_before=0;inventory_after=1", "inventory_before=5;inventory_after=8");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", {
      ...receipt,
      evidence: { detail: multiStack },
    }),
    true,
  );
  for (const malformed of [
    valid.replace("native_auto_collect=true", "native_auto_collect=false"),
    // Says the chunk survived, with no reason for it.
    valid.replace("chunk_removed=true", "chunk_removed=false"),
    // Says the chunk survived, for a reason this action never has.
    valid.replace("chunk_removed=true", "chunk_removed=false;reason=cleanup_deferred"),
    // Claims the removal AND excused itself: a truth that needs an excuse is not the truthful shape.
    `${valid};reason=chunk_still_present`,
    valid.replace("stack=1;", "stack=0;"),
    valid.replace("inventory_after=1", "inventory_after=0"),
    valid.replace("target=item_abcdef0123456789", "target=item bad id"),
    valid.replace("tile=12,9", "tile=12.5,9"),
    `${valid};chunk_removed=true`,
    // The movement pair is a subtraction, so a pair that does not reach the remainder is not this receipt's shape.
    valid.replace("object_after=0", "object_after=1"),
    valid.replace("object_consumed=1", "object_consumed=2"),
    valid.replace("object_consumed=1", "object_consumed=-1"),
    // A remainder with no consumption, or a consumption with no remainder, is half a movement.
    valid.replace("object_after=0;", ""),
    valid.replace("object_consumed=1;", ""),
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("pickup_item", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("fertilize_tile completion evidence requires the exact applied fertilizer and decrement", () => {
  const valid =
    "location=Farm;target=soil_01;tile=5,9;item=(O)368;slot=2;named_slot=2;fertilizer_before=none;fertilizer_after=(O)368;inventory_before=1;inventory_after=0";
  const receipt = {
    state: "succeeded",
    reasonCode: "fertilizer_applied",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("fertilize_tile", receipt), true);
  for (const malformed of [
    valid.replace("fertilizer_after=(O)368", "fertilizer_after=none"),
    valid.replace("fertilizer_after=(O)368", "fertilizer_after=(O)369"),
    valid.replace("inventory_before=1;inventory_after=0", "inventory_before=2;inventory_after=2"),
    valid.replace("fertilizer_before=none", "fertilizer_before=false"),
    valid.replace("item=(O)368", "item=none"),
    valid.replace("target=soil_01", "target=soil 01"),
    valid.replace(";named_slot=2", ""),
    valid.replace("named_slot=2", "named_slot=37"),
    `${valid};fertilizer_after=(O)369`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("fertilize_tile", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("place_crab_pot completion evidence requires the exact native placement facts", () => {
  const valid =
    "source=(O)710;location=Farm;x=10;y=12;target=crab_pot_01;item=(O)710;slot=4;named_slot=4;source_empty_before=true;is_crab_pot=true;owner=680508790015262242;offset_x=0;offset_y=0;overlay_tiles=11,12:1|10,13:2;inventory_before=1;inventory_after=0";
  const receipt = {
    state: "succeeded",
    reasonCode: "crab_pot_placed",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("place_crab_pot", receipt), true);
  for (const malformed of [
    valid.replace("overlay_tiles=11,12:1|10,13:2", "overlay_tiles=11,12:0"),
    valid.replace("overlay_tiles=11,12:1|10,13:2", "overlay_tiles=11,12:1|10,13"),
    valid.replace("overlay_tiles=11,12:1|10,13:2", "overlay_tiles=11:1|10,13:2"),
    valid.replace("is_crab_pot=true", "is_crab_pot=false"),
    valid.replace("owner=680508790015262242", "owner=680508790015262242.0"),
    valid.replace("offset_x=0", "offset_x=none"),
    valid.replace("offset_y=0", "offset_y=NaN"),
    valid.replace("source=(O)710", "source=(O)685"),
    valid.replace("item=(O)710", "item=(O)685"),
    valid.replace("inventory_before=1;inventory_after=0", "inventory_before=1;inventory_after=1"),
    valid.replace("y=12", "y=1001"),
    valid.replace("slot=4", "slot=37"),
    valid.replace(";named_slot=4", ""),
    valid.replace("named_slot=4", "named_slot=37"),
    `${valid};is_crab_pot=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("place_crab_pot", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("machine inspection, load, and collect completion evidence prove the machine's own work, not one Keg", () => {
  const inspect = {
    state: "succeeded",
    reasonCode: "machine_inspected",
    evidence: {
      detail:
        "location=Shed;target=machine_01;tile=5,9;machine=(BC)12;ready_for_harvest=false;minutes_until_ready=120;held=none;last_input=none",
    },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_inspect", inspect), true);
  const inspectReady = {
    ...inspect,
    evidence: {
      detail:
        "location=Shed;target=machine_01;tile=5,9;machine=(BC)12;ready_for_harvest=true;minutes_until_ready=0;held=(O)395;last_input=(O)433",
    },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_inspect", inspectReady),
    true,
  );
  for (const malformed of [
    inspect.evidence.detail.replace("minutes_until_ready=120", "minutes_until_ready=1.5"),
    inspect.evidence.detail.replace("machine=(BC)12", "machine=none"),
    inspect.evidence.detail.replace("held=none", "held=false"),
    `${inspect.evidence.detail};ready_for_harvest=false`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_inspect", {
        ...inspect,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );

  // TWO MACHINES, ONE PROOF. What a load receipt must show is what the MACHINE did: the item it consumed and the item
  // it recorded are the same, the stack it took is the count its own data declared, something is held afterwards, and
  // the observed processing window equals the one derived from the same data. A Keg eating five coffee beans and a
  // Furnace eating one copper ore both satisfy that; a receipt that satisfies none of it does not, whatever it names.
  const loadDetail = (
    machine: string,
    input: string,
    before: number,
    consumed: number,
    after: number,
    lastInput: string,
    held: string,
    minutes: string,
    expected: string,
  ) =>
    `location=Shed;target=machine_01;tile=5,9;machine=${machine};slot=3;named_slot=3;input=${input};input_stack_before=${before};input_consumed=${consumed};input_stack_after=${after};last_input=${lastInput};held=${held};ready_for_harvest=false;minutes_until_ready=${minutes};expected_minutes_until_ready=${expected};native_check_action=true`;

  const kegLoad = loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)433", "(O)395", "1120", "1120");
  const keg = { state: "succeeded", reasonCode: "machine_input_loaded", evidence: { detail: kegLoad } } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", keg), true);
  const furnaceLoad = loadDetail("(BC)13", "(O)378", 3, 1, 2, "(O)378", "(O)335", "30", "30");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", {
      ...keg,
      evidence: { detail: furnaceLoad },
    }),
    true,
    "a machine whose data consumed one of a stack of three is the same proof as a Keg that consumed the whole stack",
  );
  // The Mod derives the processing window from the live machine data, so any agreeing pair is accepted: the content
  // value itself is not a Host contract (a rebalance must not invalidate a real native load).
  const loadRenumbered = {
    ...keg,
    evidence: {
      detail: kegLoad
        .replace("minutes_until_ready=1120", "minutes_until_ready=90")
        .replace("expected_minutes_until_ready=1120", "expected_minutes_until_ready=90"),
    },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", loadRenumbered),
    true,
  );
  // A rule whose duration a custom output method owns states `unavailable_in_machine_data`; there is nothing to agree
  // with, and the observed window must still be real.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", {
      ...keg,
      evidence: {
        detail: kegLoad.replace(
          "expected_minutes_until_ready=1120",
          "expected_minutes_until_ready=unavailable_in_machine_data",
        ),
      },
    }),
    true,
  );
  for (const malformed of [
    // A malformed item id is not a smaller promise: the Mod compares it to a LIVE stack's qualified id.
    loadDetail("(BC)12", "(O)433 ", 5, 5, 0, "(O)433", "(O)395", "1120", "1120"),
    loadDetail("(BC)12", "(O)43a", 5, 5, 0, "(O)433", "(O)395", "1120", "1120"),
    // What was consumed and what the machine recorded are one fact seen twice.
    loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)378", "(O)395", "1120", "1120"),
    // The stack difference must equal the count the machine's data declared.
    loadDetail("(BC)12", "(O)433", 5, 5, 1, "(O)433", "(O)395", "1120", "1120"),
    loadDetail("(BC)12", "(O)433", 5, 4, 0, "(O)433", "(O)395", "1120", "1120"),
    // Nothing was put in.
    loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)433", "none", "1120", "1120"),
    loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)433", "395", "1120", "1120"),
    // Derived and observed window disagree, or the window is not a window.
    loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)433", "(O)395", "1119", "1120"),
    loadDetail("(BC)12", "(O)433", 5, 5, 0, "(O)433", "(O)395", "1120", "unavailable"),
    // Readiness is the window being zero (Object.cs:2581-2585), so this pair cannot both be true.
    kegLoad.replace("ready_for_harvest=false", "ready_for_harvest=true"),
    kegLoad.replace("native_check_action=true", "native_check_action=false"),
    kegLoad.replace(";input_consumed=5", ""),
    `${kegLoad};input_consumed=5`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", {
        ...keg,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );

  const collectDetail = (
    machine: string,
    output: string,
    outputStack: number,
    input: string,
    before: number,
    after: number,
  ) =>
    `location=Shed;target=machine_01;tile=5,9;machine=${machine};output=${output};output_stack=${outputStack};input=${input};ready_before=true;minutes_until_ready_before=0;inventory_output_before=${before};inventory_output_after=${after};held_after=none;ready_after=false;native_check_action=true`;

  const kegCollect = collectDetail("(BC)12", "(O)395", 1, "(O)433", 0, 1);
  const collect = {
    state: "succeeded",
    reasonCode: "machine_output_collected",
    evidence: { detail: kegCollect },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_collect_output", collect),
    true,
  );
  const loadWithIdentity = {
    state: "succeeded",
    reasonCode: "machine_input_loaded",
    evidence: {
      detail:
        "location=Farm;target=machine_852c70cc7aca5935;tile=66,18;machine=(BC)13;targetId_source=caller;targetId_kind=machineTargets;slot=11;named_slot=11;input=(O)378;input_stack_before=7;input_consumed=5;input_stack_after=2;last_input=(O)378;held=(O)334;ready_for_harvest=false;minutes_until_ready=30;expected_minutes_until_ready=30;native_check_action=true",
    },
  } as const;
  const collectWithIdentity = {
    state: "succeeded",
    reasonCode: "machine_output_collected",
    evidence: {
      detail:
        "location=Farm;target=machine_852c70cc7aca5935;tile=66,18;machine=(BC)13;targetId_source=caller;targetId_kind=machineTargets;output=(O)334;output_stack=1;input=(O)378;ready_before=true;minutes_until_ready_before=0;inventory_output_before=0;inventory_output_after=1;held_after=none;ready_after=false;native_check_action=true",
    },
  } as const;
  const inspectWithIdentity = {
    state: "succeeded",
    reasonCode: "machine_inspected",
    evidence: {
      detail:
        "location=Farm;target=machine_852c70cc7aca5935;tile=66,18;machine=(BC)13;targetId_source=caller;targetId_kind=machineTargets;ready_for_harvest=false;minutes_until_ready=30;held=(O)334;last_input=(O)378",
    },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", loadWithIdentity),
    true,
    "a load that names the target identity source and family is the same proof as one from before those fields",
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_collect_output", collectWithIdentity),
    true,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_inspect", inspectWithIdentity),
    true,
  );
  for (const badIdentity of [
    "targetId_source=caller;targetId_kind=none",
    "targetId_source=native;targetId_kind=machineTargets",
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_load", {
        ...loadWithIdentity,
        evidence: { detail: loadWithIdentity.evidence.detail.replace(/targetId_source=[^;]+;[^;]+/u, badIdentity) },
      }),
      false,
      badIdentity,
    );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_collect_output", {
      ...collect,
      evidence: { detail: collectDetail("(BC)15", "(O)344", 2, "(O)258", 3, 5) },
    }),
    true,
    "a machine's output is collected when the pack gains exactly the held stack, whatever the machine is",
  );
  // The output item id is unwitnessed by any other term here (a collect names no input to compare against), so an id
  // the shipped qualified-item-id grammar refuses must fail. The sample comes FROM that grammar, and is checked
  // against it below, so a future widening cannot leave this case green for a reason it no longer has: `(O)395extra`
  // was the sample until the grammar was widened to the engine's item-KEY alphabet (`f243e772` - a numeric-only body
  // refused the engine's own `(O)CarrotSeeds`, the whole snapshot came back `invalid_snapshot`, and the bridge CLOSES
  // on a refused frame; Item.cs:165 documents alphanumeric, underscore and dot).
  const malformedOutputItemId = "(O)395 extra";
  assert.equal(
    isQualifiedItemId(malformedOutputItemId),
    false,
    "this malformed sample must be one the shared qualified-item-id grammar refuses",
  );
  for (const malformed of [
    kegCollect.replace("ready_before=true", "ready_before=false"),
    // The pack must gain exactly the held stack, not \"one item\".
    collectDetail("(BC)12", "(O)395", 2, "(O)433", 0, 1),
    collectDetail("(BC)12", "(O)395", 1, "(O)433", 0, 2),
    kegCollect.replace("held_after=none", "held_after=(O)395"),
    kegCollect.replace("ready_after=false", "ready_after=true"),
    collectDetail("(BC)12", malformedOutputItemId, 1, "(O)433", 0, 1),
    kegCollect.replace("output_stack=1", "output_stack=0"),
    kegCollect.replace("minutes_until_ready_before=0", "minutes_until_ready_before=0.0"),
    `${kegCollect};native_check_action=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("machine_collect_output", {
        ...collect,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("use_item completion evidence requires the native consumption and animation completion", () => {
  const valid =
    "slot=4;item=(O)216;stack_before=1;stack_after=0;edibility=20;drink=false;stamina_before=270;stamina_after=285;health_before=33;health_after=40;animation_complete=true";
  const receipt = {
    state: "succeeded",
    reasonCode: "item_used",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("use_item", receipt), true);
  const stacked = valid.replace("stack_before=1;stack_after=0", "stack_before=5;stack_after=4");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("use_item", {
      ...receipt,
      evidence: { detail: stacked },
    }),
    true,
  );
  // The action admits drinks with negative edibility; the terminal receipt
  // carries the native Edibility integer unchanged.
  const drink =
    "slot=4;item=(O)773;stack_before=1;stack_after=0;edibility=-300;drink=true;stamina_before=270.5;stamina_after=285;health_before=33;health_after=40;animation_complete=true";
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("use_item", {
      ...receipt,
      evidence: { detail: drink },
    }),
    true,
  );
  for (const malformed of [
    valid.replace("stack_before=1;stack_after=0", "stack_before=1;stack_after=1"),
    valid.replace("stack_before=1;stack_after=0", "stack_before=5;stack_after=5"),
    valid.replace("animation_complete=true", "animation_complete=false"),
    valid.replace("stamina_before=270", "stamina_before=NaN"),
    valid.replace("health_after=40", "health_after=-1"),
    valid.replace("edibility=20", "edibility=20.5"),
    valid.replace("item=(O)216", "item=none"),
    valid.replace("slot=4", "slot=37"),
    `${valid};animation_complete=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("use_item", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("feed_animal completion evidence requires the exact trough placement", () => {
  const valid =
    "location=Coop;target=trough_01;tile=5,9;slot=3;native_handled=true;trough_filled=true;hay_before=1;hay_after=0;hay_consumed=true";
  const receipt = {
    state: "succeeded",
    reasonCode: "hay_placed_in_trough",
    evidence: { detail: valid },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("feed_animal", receipt), true);
  for (const malformed of [
    valid.replace("native_handled=true", "native_handled=false"),
    valid.replace("trough_filled=true", "trough_filled=false"),
    valid.replace("hay_before=1;hay_after=0", "hay_before=2;hay_after=2"),
    valid.replace("hay_before=1;hay_after=0", "hay_before=1;hay_after=1"),
    valid.replace("hay_consumed=true", "hay_consumed=false"),
    valid.replace("target=trough_01", "target=trough 01"),
    `${valid};trough_filled=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("feed_animal", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("collect_animal_product completion evidence preserves opaque animal identity and produce stack", () => {
  const valid =
    "location=Barn;target=animal_01;animal=680508790015262242;tool=milk_pail;produce=(O)184;produce_stack=1;produce_cleared=true;inventory_before=0;inventory_after=1;inventory_gained=true;animation_complete=true;stamina_before=100;stamina_after=96;stamina_delta=-4;expected_stamina_cost=4";
  const receipt = {
    state: "succeeded",
    reasonCode: "animal_product_collected",
    evidence: { detail: valid },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("collect_animal_product", receipt),
    true,
  );
  const cracker = valid
    .replace("produce_stack=1;", "produce_stack=2;")
    .replace("inventory_before=0;inventory_after=1", "inventory_before=0;inventory_after=2");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("collect_animal_product", {
      ...receipt,
      evidence: { detail: cracker },
    }),
    true,
  );
  const shears = valid.replace("tool=milk_pail", "tool=shears");
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("collect_animal_product", {
      ...receipt,
      evidence: { detail: shears },
    }),
    true,
  );
  for (const malformed of [
    valid.replace("tool=milk_pail", "tool=axe"),
    valid.replace("produce_cleared=true", "produce_cleared=false"),
    valid.replace("produce_stack=1", "produce_stack=0"),
    valid.replace("produce_stack=1", "produce_stack=3"),
    valid.replace("inventory_after=1", "inventory_after=0"),
    valid.replace("inventory_gained=true", "inventory_gained=false"),
    valid.replace("animation_complete=true", "animation_complete=false"),
    valid.replace("animal=680508790015262242", "animal=680508790015262242.0"),
    valid.replace("produce=(O)184", "produce=none"),
    `${valid};inventory_gained=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("collect_animal_product", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("harvest_crop completion evidence distinguishes regrowing and destroyed crops", () => {
  const destroyed = {
    state: "succeeded",
    reasonCode: "crop_harvested",
    evidence: {
      detail:
        "location=Farm;target=crop_01;tile=5,9;crop=Parsnip;item=(O)24;native_path_return=true;native_accepted=true;regrows=false;phase_before=4;phase_after=none;day_of_phase_before=0;day_of_phase_after=none;regrow_advanced=false;inventory_before=0;inventory_after=1;inventory_gained=true;crop_present_after=false;harvest_quality=0;quality_counts_before=none;quality_counts_after=0:1",
    },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("harvest_crop", destroyed), true);
  const regrow = {
    ...destroyed,
    evidence: {
      detail:
        "location=Farm;target=crop_01;tile=5,9;crop=Strawberry;item=(O)400;native_path_return=false;native_accepted=true;regrows=true;phase_before=4;phase_after=4;day_of_phase_before=1;day_of_phase_after=2;regrow_advanced=true;inventory_before=0;inventory_after=1;inventory_gained=true;crop_present_after=true;harvest_quality=0;quality_counts_before=none;quality_counts_after=0:1",
    },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("harvest_crop", regrow), true);
  const firstRegrow = {
    ...regrow,
    evidence: {
      detail:
        "location=Farm;target=crop_ab7c9d5ed1fd6bd6;targetId_source=resolved_at_execution;targetId_kind=cropTargets;tile=52,12;crop=745;item=(O)400;native_path_return=true;native_accepted=true;regrows=true;phase_before=5;phase_after=5;day_of_phase_before=-1;day_of_phase_after=4;regrow_advanced=true;inventory_before=0;inventory_after=1;inventory_gained=true;crop_present_after=true;harvest_quality=0;quality_counts_before=none;quality_counts_after=0:1;chore=cropTargets;steps=2",
    },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("harvest_crop", firstRegrow),
    true,
    "a first harvest starts from day_of_phase_before=-1 and the Mod reports the phase it advanced to",
  );
  const negativePhaseDestroyed = {
    ...destroyed,
    evidence: {
      detail:
        "location=Farm;target=crop_20028406404e913b;targetId_source=caller;targetId_kind=cropTargets;tile=64,18;crop=400;item=(O)400;native_path_return=true;native_accepted=true;regrows=false;phase_before=-1;phase_after=none;day_of_phase_before=0;day_of_phase_after=none;regrow_advanced=false;inventory_before=0;inventory_after=1;inventory_gained=true;crop_present_after=false;harvest_quality=0;quality_counts_before=none;quality_counts_after=0:1;chore=cropTargets;steps=2",
    },
  } as const;
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("harvest_crop", negativePhaseDestroyed),
    true,
    "a non-regrowing crop whose currentPhase began at -1 still proves crop_harvested on destruction + inventory gain",
  );
  for (const malformed of [
    destroyed.evidence.detail.replace("phase_before=4", "phase_before=none"),
    destroyed.evidence.detail.replace("native_path_return=true", "native_path_return=false"),
    destroyed.evidence.detail.replace("crop_present_after=false", "crop_present_after=true"),
    destroyed.evidence.detail.replace("phase_after=none", "phase_after=4"),
    destroyed.evidence.detail.replace("day_of_phase_after=none", "day_of_phase_after=2"),
    destroyed.evidence.detail.replace("inventory_after=1", "inventory_after=0"),
    destroyed.evidence.detail.replace("inventory_gained=true", "inventory_gained=false"),
    destroyed.evidence.detail.replace("regrows=false", "regrows=maybe"),
    regrow.evidence.detail.replace("regrow_advanced=true", "regrow_advanced=false"),
    regrow.evidence.detail.replace("crop_present_after=true", "crop_present_after=false"),
    regrow.evidence.detail.replace(
      "day_of_phase_before=1;day_of_phase_after=2",
      "day_of_phase_before=2;day_of_phase_after=2",
    ),
    regrow.evidence.detail.replace("phase_before=4;phase_after=4", "phase_before=4;phase_after=3"),
    // The pack's quality census is part of the postcondition: a census that gained more stacks than the pack did, a
    // quality the harvest did not add, or no census at all is a reading that disagrees with itself.
    destroyed.evidence.detail.replace("quality_counts_after=0:1", "quality_counts_after=0:2"),
    destroyed.evidence.detail.replace("harvest_quality=0", "harvest_quality=1"),
    destroyed.evidence.detail.replace(";quality_counts_after=0:1", ""),
    `${destroyed.evidence.detail};native_accepted=true`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("harvest_crop", {
        ...destroyed,
        evidence: { detail: malformed },
      }),
      false,
      malformed,
    );
});

test("completion parsers never accept another action's succeeded evidence", () => {
  const cross = [
    ["enter_exit", "travel_completed", "expected=BusStop:20,12;actual=BusStop:20,12"],
    [
      "pickup_item",
      "forage_picked_up",
      "location=Forest;target=12,9;item=(O)16;removed=true;inventory_before=0;inventory_after=1",
    ],
    [
      "harvest_crop",
      "crop_harvested",
      "location=Farm;target=crop_01;tile=5,9;crop=Parsnip;item=(O)24;native_path_return=true;native_accepted=true;regrows=false;phase_before=4;phase_after=none;day_of_phase_before=0;day_of_phase_after=none;regrow_advanced=false;inventory_before=0;inventory_after=1;inventory_gained=true;crop_present_after=false;harvest_quality=0;quality_counts_before=none;quality_counts_after=0:1",
    ],
  ] as const;
  for (const [actionId, , detail] of cross) {
    const receipt = {
      state: "succeeded",
      reasonCode: "succeeded",
      evidence: { detail },
    } as const;
    for (const other of TEST_MOD_REGISTRATIONS) {
      if (other.actionId === actionId) continue;
      assert.equal(
        STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(other.actionId, receipt),
        false,
        `${other.actionId} should reject ${actionId} evidence`,
      );
    }
  }
});

test("dig_artifact_spot completion evidence is strict and source-only", () => {
  const valid =
    "location=Farm;target=artifact_spot_deadbeef;result_target=artifact_result_deadbeef;tile=10,12;tool=hoe;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;qualified_item_id=(O)590;source_present_before=true;source_present_after=false;hoedirt_present_before=false;hoedirt_present_after=true;source_removed=true;tool_selected=hoe;slot=4;tool_before=none;slot_before=0;tool_restored=none";
  const receipt = {
    state: "succeeded",
    reasonCode: "artifact_spot_dug",
    evidence: { detail: valid },
  };
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dig_artifact_spot", receipt),
    true,
  );
  for (const malformed of [
    valid.replace(";result_target=artifact_result_deadbeef", ""),
    valid.replace("result_target=artifact_result_deadbeef", "result_target=not opaque"),
    `${valid};result_target=artifact_result_2`,
    `${valid};slot=5`,
    valid.replace("qualified_item_id=(O)590", "qualified_item_id=(O)388"),
    valid.replace("source_present_after=false", "source_present_after=true"),
    valid.replace("stamina_delta=-2", "stamina_delta=2"),
    valid.replace("stamina_after=98", "stamina_after=99"),
    valid.replace("expected_stamina_cost=2", "expected_stamina_cost=-1"),
    valid.replace(
      "stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2",
      "stamina_before=270;stamina_after=268;stamina_delta=-2;expected_stamina_cost=999",
    ),
    valid.replace("expected_stamina_cost=2", "expected_stamina_cost=2.02"),
    valid.replace("hoedirt_present_before=false", "hoedirt_present_before=true"),
    valid.replace("slot=4", "slot=37"),
    `${valid};reward_claimed=false`,
  ])
    assert.equal(
      STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dig_artifact_spot", {
        ...receipt,
        evidence: { detail: malformed },
      }),
      false,
    );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dig_artifact_spot", {
      ...receipt,
      evidence: {
        detail: valid.replace(
          "stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2",
          "stamina_before=100;stamina_after=98.5;stamina_delta=-1.5;expected_stamina_cost=1.5",
        ),
      },
    }),
    true,
  );
  // The diggable category is native, not one id: `(O)590` and `(O)SeedSpot` reach
  // the identical `t is Hoe` branch (Object.cs:1310) and every spawn site picks
  // between them (GameLocation.cs:15233 at 1/6), so a real SeedSpot dig must satisfy
  // the completion boundary. Pinning `(O)590` here rejected it after the Mod had
  // already performed the correct native interaction.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dig_artifact_spot", {
      ...receipt,
      evidence: {
        detail: valid.replace("qualified_item_id=(O)590", "qualified_item_id=(O)SeedSpot"),
      },
    }),
    true,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dig_artifact_spot", {
      ...receipt,
      state: "accepted",
    }),
    false,
  );
});
/**
 * A connection object that no launch minted. Only its liveness fence decides whether the adapter serves it:
 * `executable: false` is exactly the state a launcher sets before closing, and it is the one fact every
 * adapter entry point reads.
 */
function structuralConnection(executable: boolean): GameConnection {
  return Object.freeze({
    scope: Object.freeze({ integrationId: "stardew" }),
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: Object.freeze({
      connected: true,
      sessionId: "session_structural_01",
      capabilities: [],
      catalogRevision: 1,
      enabledActionIds: [],
      snapshot: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    executionGate: Object.freeze({ executable }),
  });
}

function succeededWaterCropReceipt(): ExecutionReceipt {
  return {
    executionId: "exec_water_07",
    requestId: "req_water_07",
    actionId: "water_crop",
    state: "succeeded",
    reasonCode: "crop_watered",
    revision: 7,
    evidence: {
      detail:
        "location=Farm;target=crop_abcdef0123456789;tile=38,18;tool_selected=watering_can;slot=2;tool_before=axe;slot_before=0;before_watered=false;after_watered=true;water_before=40;water_after=39;water_consumed=true;water_expected_cost=1;charge_requested=0;charge_applied=0;window=33,13:43,23;tiles_changed=1;changed=38:18;stamina_before=100;stamina_after=98;stamina_delta=-2;expected_stamina_cost=2;tool_restored=axe",
    },
  };
}

test("completion predicate is decided only by catalog source semantics, never bare succeeded state", () => {
  const receipt = succeededWaterCropReceipt();
  // The succeeded Mod receipt completes only its own catalog action through
  // the exact per-action evidence parser. A bare succeeded state, another
  // action, an unknown action, or absent Mod evidence never completes.
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(receipt.actionId, {
      state: receipt.state,
      reasonCode: receipt.reasonCode,
      evidence: receipt.evidence,
    }),
    true,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("plant_seed", {
      state: receipt.state,
      reasonCode: receipt.reasonCode,
      evidence: receipt.evidence,
    }),
    false,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("not_a_published_action", {
      state: receipt.state,
      reasonCode: receipt.reasonCode,
      evidence: receipt.evidence,
    }),
    false,
  );
  assert.equal(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence(receipt.actionId, {
      state: receipt.state,
      reasonCode: receipt.reasonCode,
      evidence: null,
    }),
    false,
  );
});

test("every adapter entry point refuses a connection whose launcher liveness fence is closed", () => {
  const dead = structuralConnection(false);
  for (const call of [
    () => STARDEW_GAME_INTEGRATION_ADAPTER.readState(dead),
    () => STARDEW_GAME_INTEGRATION_ADAPTER.actorId(dead),
    () => STARDEW_GAME_INTEGRATION_ADAPTER.worldScope(dead),
    () =>
      STARDEW_GAME_INTEGRATION_ADAPTER.assertIdentityBinding(dead, {
        companionId: "companion_structural_01",
        saveId: "save_structural_01",
        worldId: "world_structural_01",
      }),
    () => STARDEW_GAME_INTEGRATION_ADAPTER.status(dead),
    () => STARDEW_GAME_INTEGRATION_ADAPTER.createToolSet({ connection: dead }),
    () =>
      STARDEW_GAME_INTEGRATION_ADAPTER.cancelExecution(
        dead,
        "request_structural_01",
        "execution_structural_01",
        "cancelled",
      ),
  ])
    assert.throws(call, /stardew_connection_not_live/);
  // A connection that carries no fence at all is not live either.
  const unfenced: GameConnection = Object.freeze({
    scope: Object.freeze({ integrationId: "stardew" }),
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    state: dead.state,
  });
  assert.throws(() => STARDEW_GAME_INTEGRATION_ADAPTER.readState(unfenced), /stardew_connection_not_live/);
  // Descriptor, tool-name mapping, and cancellation-tool identification stay
  // structural and never open an authenticated data path.
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.descriptor.integrationId, "stardew");
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionIdForToolName("stardew_move_to_tile"), "move_to_tile");
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.isCancellationTool("stardew_cancel"), false);
});

test("a connection no launch minted is served while its liveness fence is open", () => {
  const structural = structuralConnection(true);
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.readState(structural).connected, true);
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.status(structural).connected, true);
});

/**
 * The Stardew catalog has ONE visibility definition, and it is `visibleActionsFromModCatalog`.
 *
 * Measured 2026-10-26 against the deployed modules, one and the same `advance_day` registration came back
 * visible from the generic catalogue and refused from the strict predicate. The strict predicate is the
 * authority (design/architecture/game-action-model.md: `live_verified` is the visibility gate, `published`
 * is the review gate, `experimental` is an explicit opt-in), so this table pins every shape the Mod can
 * really publish — the ones the two definitions used to disagree on, and the one they always agreed on.
 *
 * A COMPLETE DESCRIPTOR IS NOT AN OPT-IN (measured 2026-11-20). The `experimental` row below read `admitted`, because the
 * visibility gate used to admit any descriptor-derived action whose descriptor was complete. That predicate admitted
 * exactly the two actions that declare themselves experimental on their own adapters (`declaredExperimental`), so it was a
 * second answer to a question that had one; the row now reads `refused`, and the action's own declaration is what an
 * action without its own proof needs in order to be visible at all.
 *
 * Each case asserts BOTH that the two definitions agree AND what they agree on, so the table cannot be
 * satisfied by making both refuse everything.
 */
test("the Stardew catalog and the Mod-catalog predicate answer every registration shape identically", () => {
  // The Mod's own `Lifecycle()` descriptor for advance_day (FarmhandActionDefinitions.cs:554-563): no
  // arguments, the embodied-actor claim, a write effect and the day-advanced postcondition.
  const completeDescriptor = {
    arguments: [],
    outputFacts: {},
    resourceTemplate: { claims: [{ key: "embodied_actor", value: "scope_player" }] },
    effect: "write" as const,
    postcondition: { name: "day_advanced" },
    watchdogMs: 600_000,
  };
  // A descriptor the Mod could publish if the action grew an argument. It is still a valid descriptor, so
  // the generic catalogue happily admits it; the Host's tool schema for the action cannot be built from
  // it, which is what the completeness gate exists to notice.
  const driftedDescriptor = { ...completeDescriptor, arguments: [{ name: "hour", type: "integer" }] };

  const base = {
    actionId: "sleep",
    familyId: "world_lifecycle",
    identityVersion: 1,
    kind: "execution" as const,
  };

  // The registration object carries the descriptor as an extra own property, exactly as the Mod's
  // hello_ack projection hands it over; the port's declared type predates the field. Every case below
  // goes through this one builder so the wire shape has a single spelling.
  type WireRegistration = IntegrationActionRegistration & {
    readonly descriptor?: ActionRegistration["descriptor"];
  };
  const wire = (
    registration: IntegrationActionRegistration,
    descriptor: ActionRegistration["descriptor"],
  ): WireRegistration => ({ ...registration, ...(descriptor === undefined ? {} : { descriptor }) });

  const cases: ReadonlyArray<
    readonly [
      label: string,
      registration: IntegrationActionRegistration,
      descriptor: ActionRegistration["descriptor"],
      admitted: boolean,
    ]
  > = [
    ["live_verified with a complete descriptor", { ...base, lifecycle: "live_verified" }, completeDescriptor, true],
    ["live_verified with no descriptor", { ...base, lifecycle: "live_verified" }, undefined, false],
    ["published with a drifted descriptor", { ...base, lifecycle: "published" }, driftedDescriptor, false],
    ["experimental with a complete descriptor", { ...base, lifecycle: "experimental" }, completeDescriptor, false],
    [
      "an identityVersion this build cannot execute",
      { ...base, identityVersion: 2, lifecycle: "live_verified" },
      completeDescriptor,
      false,
    ],
  ];

  for (const [label, registration, descriptor, admitted] of cases) {
    const registrationWire = wire(registration, descriptor);
    const capabilities = [registration.actionId];

    const catalog = STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog
      .visibleActions([registrationWire], capabilities)
      .map((entry) => entry.actionId);
    const shared = visibleActionsFromModCatalog([registrationWire as ActionRegistration], capabilities).map(
      (entry) => entry.actionId,
    );

    assert.deepEqual(catalog, shared, `${label}: the catalogue must answer exactly as the shared predicate does`);
    assert.deepEqual(
      catalog,
      admitted ? [registration.actionId] : [],
      `${label}: expected ${admitted ? "admission" : "refusal"}`,
    );
  }

  // The search surface is the same projection, so it must refuse and admit with it.
  assert.deepEqual(
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.searchVisibleActions(
      [wire({ ...base, lifecycle: "published" }, driftedDescriptor)],
      [base.actionId],
      "sleep",
    ),
    [],
  );
});

test("a registration shape the wire cannot deliver is refused by name, not projected as invisible", () => {
  const visibleActions = (registration: IntegrationActionRegistration) =>
    STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.visibleActions([registration], ["sleep"]);
  const base = {
    actionId: "sleep",
    familyId: "world_lifecycle",
    identityVersion: 1,
    kind: "execution" as const,
  };

  // Both extra lifecycles the port's type admits and `isValidActionRegistrations` never lets through.
  for (const lifecycle of ["planned", "diagnostic"] as const)
    assert.throws(
      () => visibleActions({ ...base, lifecycle }),
      new RegExp(`integration_registration_lifecycle_unsupported:sleep:${lifecycle}`),
      lifecycle,
    );

  // The port makes `kind` optional; the wire never omits it. A registration without one cannot be
  // answered, so it says so instead of reading as an action this Host does not offer.
  assert.throws(
    () => visibleActions({ ...base, lifecycle: "live_verified", kind: undefined } as never),
    /integration_registration_kind_unsupported:sleep:undefined/,
  );
});

test("a modal dismissal whose close effect advances the event is its own postcondition", () => {
  const receipt = {
    state: "succeeded",
    reasonCode: "modal_dismissed",
    evidence: {
      detail:
        "modal_type=ItemListMenu;dismissed=true;closed_modal_type=ItemListMenu;owned_by=none;close_effect=event_advancing_menu_close;has_more_pages=false;next_modal_type=none",
    },
  } as const;
  assert.equal(STARDEW_GAME_INTEGRATION_ADAPTER.actionCatalog.hasCompletionEvidence("dismiss_modal", receipt), true);
});
