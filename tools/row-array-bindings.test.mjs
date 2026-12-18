import assert from "node:assert/strict";
import test from "node:test";
import { SMOKE_CONTRACT_SCHEMA, validateSmokeContract } from "./lib/stardew-action-smoke-contract.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { buildProgramScript, buildRequestArgs, runActionSlice } from "./run-native-action-slice.mjs";

const STOCK_ITEM_IDS = ["(O)472", "(O)473", "(O)474", "(O)475", "(O)476", "(O)477"];
const PAGER_SALE_INDEX = 4;
const PAGER_SALE_ITEM = STOCK_ITEM_IDS[PAGER_SALE_INDEX];

const SEED_SHOP_ROW = Object.freeze({
  targetId: "shop_1a2b3c4d5e6f7a8b",
  shopId: "SeedShop",
  ownerName: "Pierre",
  location: "SeedShop",
  ownerTileX: 5,
  ownerTileY: 16,
  ownerInReach: true,
  stockCount: STOCK_ITEM_IDS.length,
  stockItemIds: Object.freeze([...STOCK_ITEM_IDS]),
});

function shopContract({
  program = true,
  rowBindings = { expectedTargetId: "targetId", expectedQualifiedItemId: "stockItemIds[4]" },
  evidence = undefined,
} = {}) {
  return validateSmokeContract({
    schema: SMOKE_CONTRACT_SCHEMA,
    action: "shop_purchase",
    ...(program ? { program: true } : {}),
    bindRow: "shopTargets",
    rowBindings,
    discovery: {
      cardinality: "exactly_one",
      requiredFields: ["targetId", "shopId", "stockItemIds"],
      require: { shopId: "SeedShop" },
    },
    args: { quantity: 1 },
    ...(evidence === undefined ? {} : { evidence }),
  });
}

test("rowBindings resolves a direct field and one indexed element of the selected row", () => {
  const contract = shopContract();
  assert.equal(contract.bindRow, "shopTargets");
  assert.deepEqual(contract.args, {
    quantity: 1,
    expectedTargetId: "$target.targetId",
    expectedQualifiedItemId: "$target.stockItemIds[4]",
  });
  assert.deepEqual(buildRequestArgs(contract, SEED_SHOP_ROW), {
    quantity: 1,
    expectedTargetId: SEED_SHOP_ROW.targetId,
    expectedQualifiedItemId: PAGER_SALE_ITEM,
  });
  const built = buildProgramScript(contract, { shopTargets: [SEED_SHOP_ROW] });
  assert.deepEqual(built.args, {
    quantity: 1,
    expectedTargetId: SEED_SHOP_ROW.targetId,
    expectedQualifiedItemId: PAGER_SALE_ITEM,
  });
  assert.match(built.script, /^builder\.shop_purchase\(/u);
  assert.deepEqual(
    JSON.parse(built.script.slice("builder.shop_purchase(".length, -2)),
    built.args,
    "the compiled script carries the resolved array element, not the binding expression",
  );
});

test("rowBindings refuses invalid array indices, malformed paths and non-string values by name", () => {
  const invalidIndexes = [
    "stockItemIds[-1]",
    "stockItemIds[01]",
    "stockItemIds[1.5]",
    "stockItemIds[+1]",
    "stockItemIds[x]",
    "stockItemIds[]",
  ];
  for (const path of invalidIndexes) {
    assert.throws(
      () => shopContract({ rowBindings: { expectedQualifiedItemId: path } }),
      (error) =>
        error.code === "smoke_contract_row_binding_field_invalid" &&
        error.message.includes(path) &&
        error.message.includes("index_must_be_non_negative_integer"),
      `expected ${path} to be refused as an invalid index`,
    );
  }
  const malformedPaths = ["stockItemIds[4]x", "stockItemIds[4][0]", "bad field", "stockItemIds[", ""];
  for (const path of malformedPaths) {
    assert.throws(
      () => shopContract({ rowBindings: { expectedQualifiedItemId: path } }),
      (error) =>
        error.code === "smoke_contract_row_binding_field_invalid" &&
        error.message.includes("field_must_be_identifier_or_indexed_path"),
      `expected ${JSON.stringify(path)} to be refused as a malformed path`,
    );
  }
  for (const value of [4, null, [], { index: 4 }]) {
    assert.throws(
      () => shopContract({ rowBindings: { expectedQualifiedItemId: value } }),
      (error) =>
        error.code === "smoke_contract_row_binding_field_invalid" &&
        error.message.includes("field_must_be_identifier_or_indexed_path"),
      `expected ${JSON.stringify(value)} to be refused as a non-path value`,
    );
  }
});

test("the slice refuses an unreadable indexed element with a named refusal", () => {
  const contract = shopContract();
  const refusal = (target) => {
    try {
      buildRequestArgs(contract, target);
      assert.fail("expected the indexed binding to be refused");
    } catch (error) {
      return error.message;
    }
  };
  assert.match(refusal({ targetId: "shop_1" }), /slice_target_field_missing:stockItemIds/u);
  assert.match(
    refusal({ targetId: "shop_1", stockItemIds: "not-an-array" }),
    /slice_target_field_not_array:stockItemIds:string/u,
  );
  assert.match(
    refusal({ targetId: "shop_1", stockItemIds: STOCK_ITEM_IDS.slice(0, 4) }),
    /slice_target_index_out_of_range:stockItemIds\[4\]:4/u,
  );
  assert.match(
    refusal({ targetId: "shop_1", stockItemIds: [...STOCK_ITEM_IDS.slice(0, 4), null] }),
    /slice_target_array_value_missing:stockItemIds\[4\]/u,
  );
  assert.match(
    refusal({ targetId: "shop_1", stockItemIds: [...STOCK_ITEM_IDS.slice(0, 4), ""] }),
    /slice_target_array_value_missing:stockItemIds\[4\]/u,
  );
  assert.match(
    refusal({ targetId: "shop_1", stockItemIds: [...STOCK_ITEM_IDS.slice(0, 4), 42] }),
    /slice_target_array_value_not_string:stockItemIds\[4\]:number/u,
  );
  assert.throws(
    () => buildRequestArgs({ args: { expectedQualifiedItemId: "$target.stockItemIds[-1]" } }, SEED_SHOP_ROW),
    /slice_target_index_invalid:expectedQualifiedItemId:stockItemIds\[-1\]/u,
  );
  assert.throws(
    () => buildRequestArgs({ args: { expectedQualifiedItemId: "$target." } }, SEED_SHOP_ROW),
    /slice_target_path_invalid:expectedQualifiedItemId:/u,
  );
});

test("a direct slice dispatches the indexed element of the row it discovered", async () => {
  const requests = [];
  let revision = 1;
  const initial = {
    revision,
    location: "SeedShop",
    tile: { x: 6, y: 16 },
    actionable: true,
    activeExecution: null,
    capabilities: ["cancel_active_execution", "inspect_self", "shop_purchase"],
    shopTargets: [SEED_SHOP_ROW],
  };
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: initial, latestReceipt: null },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      requests.push(request);
      revision += 1;
      client.state.snapshot = { ...initial, revision };
      return {
        requestId: request.requestId,
        executionId: "exec_shop_purchase",
        state: "succeeded",
        reasonCode: "item_purchased",
        revision,
        evidence: { detail: "menu_closed=true" },
      };
    },
  };
  const result = await runActionSlice({
    client,
    receipts: [],
    contract: shopContract({ program: false, evidence: { menu_closed: "true" } }),
    terminalTimeoutMs: 1_000,
    actionableTimeoutMs: 1_000,
  });
  assert.equal(result.state, "passed", result.reasonCode);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].args, {
    quantity: 1,
    expectedTargetId: SEED_SHOP_ROW.targetId,
    expectedQualifiedItemId: PAGER_SALE_ITEM,
  });
});
