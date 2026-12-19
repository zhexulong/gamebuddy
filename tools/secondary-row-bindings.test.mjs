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

test("targetless contracts may bind secondary rows without a bindRow and share one source", () => {
  for (const program of [true, false]) {
    const contract = validateSmokeContract({
      schema: SMOKE_CONTRACT_SCHEMA,
      action: "use_bomb",
      program,
      discovery: {
        none: "the use_bomb declaration names no targetFamily and the fixture arms one Cherry Bomb in the pack",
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
    });
    assert.equal(contract.bindRow, null);
    assert.equal(contract.discovery, null);
    assert.equal(contract.derived.targetFamily, null);
    assert.deepEqual(contract.args, {
      x: 41,
      y: 3,
      slot: "$secondary.slot",
      expectedQualifiedItemId: "$secondary.expectedQualifiedItemId",
    });
    const built = buildProgramScript(contract, {
      inventoryItemFacts: [{ slot: 5, qualifiedItemId: "(O)286", stack: 1 }],
    });
    assert.equal(built.target, null);
    assert.deepEqual(built.args, {
      x: 41,
      y: 3,
      slot: 5,
      expectedQualifiedItemId: "(O)286",
    });
  }
});

test("a target-family contract still requires bindRow before secondary rows can be bound", () => {
  assert.throws(
    () =>
      validateSmokeContract({
        schema: SMOKE_CONTRACT_SCHEMA,
        action: "deposit_silo_hay",
        program: true,
        secondaryBindings: {
          slot: { source: "inventoryItemFacts", field: "slot", where: { qualifiedItemId: "(O)178" } },
        },
        discovery: { cardinality: "exactly_one", requiredFields: ["targetId", "x", "y"] },
      }),
    /smoke_contract_secondary_bindings_without_bind_row:deposit_silo_hay/u,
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
