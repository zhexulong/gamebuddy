import assert from "node:assert/strict";
import test from "node:test";
import { evaluateActionMinimality, runMinimalityGate } from "./check-stardew-action-minimality.mjs";

test("historical revisions fail red on duplicate clear_debris/break_resource_clump and write-labeled npc_relationship", () => {
  for (const revision of ["c8345c615", "139f8006e"]) {
    const verdict = runMinimalityGate({ revision });
    assert.equal(verdict.status, "failed", `${revision} must fail minimality gate`);
    const codes = verdict.violations.map((entry) => entry.code);
    assert.ok(
      codes.includes("duplicate_action_contract:debrisTargets"),
      `${revision}: expected duplicate_action_contract:debrisTargets, got ${JSON.stringify(codes)}`,
    );
    assert.ok(
      codes.includes("duplicate_clearing_contract:debrisTargets"),
      `${revision}: expected duplicate_clearing_contract:debrisTargets, got ${JSON.stringify(codes)}`,
    );
    assert.ok(
      codes.includes("read_inspection_declared_as_write:npc_relationship"),
      `${revision}: expected read_inspection_declared_as_write:npc_relationship, got ${JSON.stringify(codes)}`,
    );
  }
});

test("empty population blocks rather than silently passing", () => {
  const verdict = evaluateActionMinimality({
    actions: [],
    inspectDispatches: new Map(),
    clearingDeclarations: new Map(),
  });
  assert.equal(verdict.status, "blocked");
  assert.equal(verdict.examined, 0);
});

test("duplicate clearing action with different postcondition name still fails via Clears overlap", () => {
  const verdict = evaluateActionMinimality({
    actions: [
      {
        actionId: "cut_weeds",
        targetFamily: "weedTargets",
        effect: "write",
        postcondition: { name: "weeds_cut" },
        nativeBinding: "Object.cutWeed",
        effects: { declared: [], none: "addressed_row_only" },
      },
      {
        actionId: "cut_weeds_manual_slot",
        targetFamily: "weedTargets",
        effect: "write",
        postcondition: { name: "weeds_cut_with_slot" },
        nativeBinding: "Object.cutWeed",
        effects: { declared: [], none: "addressed_row_only" },
      },
    ],
    inspectDispatches: new Map(),
    clearingDeclarations: new Map([
      ["cut_weeds", { occupantsKey: '"weed"', targetFamily: "weedTargets" }],
      ["cut_weeds_manual_slot", { occupantsKey: '"weed"', targetFamily: "weedTargets" }],
    ]),
  });
  assert.equal(verdict.status, "failed");
  assert.ok(verdict.violations.some((v) => v.code === "duplicate_clearing_contract:weedTargets"));
});

test("orthogonal lifecycle actions on the same engine object pass cleanly", () => {
  const verdict = evaluateActionMinimality({
    actions: [
      {
        actionId: "chop_tree",
        targetFamily: "treeChopSourceTargets",
        effect: "write",
        postcondition: { name: "native_action_postcondition" },
        nativeBinding: null,
        effects: { declared: [], none: "resource_unproven_by_the_receipt:tree_drop" },
      },
      {
        actionId: "chop_tree_sapling",
        targetFamily: "wildTreeSaplingTargets",
        effect: "write",
        postcondition: { name: "tree_sapling_cleared" },
        nativeBinding: null,
        effects: { declared: [], none: "addressed_row_only" },
      },
      {
        actionId: "harvest_tree_moss",
        targetFamily: "mossyTreeTargets",
        effect: "write",
        postcondition: { name: "tree_moss_harvested" },
        nativeBinding: null,
        effects: { declared: [], none: "resource_unproven_by_the_receipt:moss_drop" },
      },
      {
        actionId: "npc_relationship",
        targetFamily: "npcRelationshipTargets",
        effect: "read",
        postcondition: { name: "npc_relationship_inspected" },
        nativeBinding: null,
        effects: { declared: [], none: "observation_only" },
      },
    ],
    inspectDispatches: new Map([
      [
        "npc_relationship",
        { handlerFile: "MachinesAndAnimalsActionHandler.cs", method: "RequestLocalInspectNpcRelationship" },
      ],
    ]),
    clearingDeclarations: new Map([
      ["chop_tree", { occupantsKey: '"tree"', targetFamily: "treeChopSourceTargets" }],
      ["chop_tree_sapling", { occupantsKey: '"tree_sapling"', targetFamily: "wildTreeSaplingTargets" }],
    ]),
  });
  assert.equal(verdict.status, "passed", JSON.stringify(verdict.violations));
});

test("U1 refuses a new shared-signature group whose single-row player choices are not ruled", () => {
  const action = (actionId) => ({
    actionId,
    targetFamily: "weedTargets",
    lifecycle: "published",
    effect: "write",
    argumentSchema: { x: {}, y: {} },
    postcondition: { name: `cleared_${actionId}` },
    nativeBinding: "Object.performToolAction",
    effects: { declared: [], none: "addressed_row_only" },
  });
  const verdict = evaluateActionMinimality({
    actions: [action("cut_weed_a"), action("cut_weed_b")],
    inspectDispatches: new Map(),
    clearingDeclarations: new Map(),
  });
  assert.equal(verdict.status, "failed");
  assert.ok(
    verdict.violations.some((finding) => finding.code === "shared_signature_unsplit:weedTargets|write|x,y"),
    JSON.stringify(verdict.violations),
  );
});

test("complete-surface mode refuses a stale multi-intent ruling when its group disappeared", () => {
  const verdict = evaluateActionMinimality({
    actions: [
      {
        actionId: "move_to_tile",
        targetFamily: "tileTargets",
        lifecycle: "published",
        effect: "write",
        argumentSchema: { x: {}, y: {} },
        postcondition: { name: "target_reached" },
        nativeBinding: null,
        effects: { declared: [], none: "observation_only" },
      },
    ],
    inspectDispatches: new Map(),
    clearingDeclarations: new Map(),
    assertCompleteSurface: true,
  });
  assert.equal(verdict.status, "failed");
  assert.ok(
    verdict.violations.some(
      (finding) => finding.code === "stale_multi_intent_ruling:worldObjectTargets|write|expectedTargetId,x,y",
    ),
    JSON.stringify(verdict.violations),
  );
});
