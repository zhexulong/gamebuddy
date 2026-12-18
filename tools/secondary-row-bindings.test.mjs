import assert from "node:assert/strict";
import test from "node:test";
import { buildProgramScript } from "./run-native-action-slice.mjs";
import { SMOKE_CONTRACT_SCHEMA, validateSmokeContract } from "./lib/stardew-action-smoke-contract.mjs";

function depositContract() {
  return validateSmokeContract({
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "deposit_silo_hay",
    program: true,
    bindRow: "siloTargets",
    rowBindings: { x: "x", y: "y", expectedTargetId: "targetId" },
    secondaryBindings: {
      slot: { source: "inventoryItemFacts", field: "slot", where: { qualifiedItemId: "(O)178" } },
    },
    discovery: { cardinality: "exactly_one", requiredFields: ["targetId", "x", "y"] },
  });
}

test("program contracts bind arguments from a second matched snapshot row", () => {
  const built = buildProgramScript(depositContract(), {
    siloTargets: [{ targetId: "silo_0123456789abcdef", x: 15, y: 7 }],
    inventoryItemFacts: [
      { slot: 1, qualifiedItemId: "(O)24", stack: 1 },
      { slot: 5, qualifiedItemId: "(O)178", stack: 4 },
    ],
  });
  assert.deepEqual(built.args, {
    x: 15,
    y: 7,
    expectedTargetId: "silo_0123456789abcdef",
    slot: 5,
  });
  assert.equal(
    built.script,
    'builder.deposit_silo_hay({"x":15,"y":7,"expectedTargetId":"silo_0123456789abcdef","slot":5});',
  );
});

test("program contracts refuse a missing or unmatched secondary row by name", () => {
  assert.throws(
    () =>
      buildProgramScript(depositContract(), {
        siloTargets: [{ targetId: "silo_0123456789abcdef", x: 15, y: 7 }],
        inventoryItemFacts: [{ slot: 1, qualifiedItemId: "(O)24", stack: 1 }],
      }),
    /slice_secondary_binding_absent:slot:inventoryItemFacts/u,
  );
  assert.throws(
    () => buildProgramScript(depositContract(), { siloTargets: [{ targetId: "silo_1", x: 1, y: 1 }] }),
    /slice_secondary_surface_absent:inventoryItemFacts/u,
  );
});
