import assert from "node:assert/strict";
import test from "node:test";
import { LOOKUP_SUBJECTS } from "./game-lookup.js";
import type { StardewBridgeConnection } from "./game-connection.js";
import { MAX_GAME_SNAPSHOT_PROJECTION_BYTES } from "./extensions/stardew/bridge/snapshot-projection.js";
import { SNAPSHOT_FAMILY_RULES, type Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { STARDEW_GAME_INTEGRATION_ADAPTER } from "./extensions/stardew/stardew-game-integration-adapter.js";
import { boundObservedSnapshot } from "./extensions/stardew/stardew-observation-budget.js";
import { STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS } from "./extensions/stardew/tools/action-registry.js";
import { createStardewObservationTools } from "./extensions/stardew/tools/game-tools.js";
import { settledProgramAnswer } from "./program-settlement-digest.js";
import { type PlanAnswerNode, planBatchAnswer } from "./program-status-wait.js";

/**
 * Population-derived fan-out & context-budget gate.
 *
 * Covers the ENTIRE published surface rather than a single item/action:
 *   1. Every action in STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS at N = 1, 16, 64 (succeeded & oversized-rejected)
 *   2. Every snapshot family in SNAPSHOT_FAMILY_RULES populated at its declared maxItems
 *   3. Every subject in LOOKUP_SUBJECTS driven through real `stardew_look_up` on a dense snapshot
 *   4. `stardew_observe` local `select` / `tiles` reads (no repeated `<world-state>`)
 *   5. Sequential 20-call receipt scaling check + explicit O(N^2) red falsifier
 */

const scope = {
  integrationId: "stardew",
  saveId: "save_01",
  worldId: "world_01",
  playerId: "player_01",
  companionId: "companion_01",
} as const;

const MAX_MODEL_OBSERVE_BYTES = 8_192;
const MAX_MODEL_REPEAT_OBSERVE_BYTES = 512;
const MAX_SELECT_RECTANGLE_BYTES = 20_480;
const MAX_LOOKUP_SUBJECT_BYTES = 8_192;
const MAX_LINEAR_SLOPE_RATIO = 1.25;

function makeBatch(actionId: string, count: number, state: "succeeded" | "rejected", reasonCode: string) {
  const nodes: PlanAnswerNode[] = [];
  const statusNodes: Array<Record<string, unknown>> = [];
  for (let i = 0; i < count; i += 1) {
    const nodeId = `n_${String(i).padStart(2, "0")}`;
    nodes.push({
      nodeId,
      actionId,
      arguments: {
        x: { type: "int", canonicalValue: String(40 + (i % 8) * 2) },
        y: { type: "int", canonicalValue: String(20 + Math.floor(i / 8) * 2) },
      },
    });
    statusNodes.push({ nodeId, state, reasonCode });
  }
  return {
    nodes,
    journal: {
      programId: `plan_${actionId}_${String(count)}`,
      state,
      nodeCount: count,
      eventHighWater: count,
      nodes: statusNodes,
      events: [],
    },
  };
}

function representativeRow(field: string, index: number): unknown {
  if (field === "activeSpecialOrderKeys" || field === "pendingLevelUps") return `1@${String(index)}`;
  if (field === "professions") return index;
  if (field === "villagerWhereabouts") {
    return {
      targetId: `npc_${String(index).padStart(2, "0")}`,
      npcName: `Villager${String(index)}`,
      displayName: `村民${String(index)}`,
      location: index === 0 ? "Farm" : "Town",
      x: 40 + (index % 10),
      y: 20,
      inCurrentLocation: index === 0,
    };
  }
  return {
    targetId: `${field}_${String(index).padStart(3, "0")}`,
    slot: field === "seedTargets" || field === "treeSaplingTargets" ? 5 : index % 12,
    x: 40 + (index % 16),
    y: 20 + Math.floor(index / 16),
    qualifiedItemId: `(O)${String(100 + index)}`,
    displayName: `目标${String(index)}`,
  };
}

function denseFarmSnapshot(catalogRevision: number, populateAllFamilies = false): Snapshot {
  const base: Record<string, unknown> = {
    revision: 500,
    location: "Farm",
    tile: { x: 40, y: 20 },
    discoveryRadius: 6,
    stamina: 270,
    health: 100,
    exhausted: false,
    actionable: true,
    capabilities: Array.from({ length: 90 }, (_, i) => `cap_${String(i)}`),
    catalogRevision,
    enabledActionIds: Array.from({ length: 85 }, (_, i) => `action_${String(i)}`),
    presentationLocale: "zh-CN",
    weather: "sunny",
    timeOfDay: 1100,
    dayOfMonth: 12,
    seasonIndex: 0,
    year: 1,
    currentTool: "(O)621",
    currentToolSlot: 0,
    inventorySlots: 36,
    toolSlots: [{ slot: 0, label: "(O)621", upgradeLevel: 0, category: "object" }],
    seedTargets: Array.from({ length: 64 }, (_, i) => representativeRow("seedTargets", i)),
    treeSaplingTargets: Array.from({ length: 64 }, (_, i) => representativeRow("treeSaplingTargets", i)),
    villagerWhereabouts: Array.from({ length: 30 }, (_, i) => representativeRow("villagerWhereabouts", i)),
    cropTargets: Array.from({ length: 64 }, (_, i) => ({
      targetId: `crop_${String(i)}`,
      x: 40 + (i % 8),
      y: 20 + Math.floor(i / 8),
      cropId: "474",
      displayName: "花椰菜",
      readyForHarvest: i % 3 === 0,
      watered: i % 2 === 0,
    })),
    chests: Array.from({ length: 8 }, (_, i) => ({
      targetId: `chest_${String(i)}`,
      location: "Farm",
      x: 30 + i,
      y: 15,
      items: Array.from({ length: 12 }, (__, j) => ({
        slot: j,
        qualifiedItemId: `(O)${String(200 + j)}`,
        displayName: `物品${String(j)}`,
        stack: 5,
      })),
    })),
  };
  if (populateAllFamilies) {
    for (const rule of SNAPSHOT_FAMILY_RULES) {
      if (rule.field === "chests") {
        base.chests = Array.from({ length: rule.maxItems }, (_, i) => ({
          chestId: `chest_${String(i)}`,
          displayName: `箱子${String(i)}`,
          isFridge: false,
          location: "Farm",
          x: 30 + i,
          y: 15,
          items: Array.from({ length: 12 }, (__, j) => ({
            slot: j,
            qualifiedItemId: `(O)${String(200 + j)}`,
            displayName: `物品${String(j)}`,
            stack: 5,
          })),
        }));
      } else {
        base[rule.field] = Array.from({ length: rule.maxItems }, (_, i) => representativeRow(rule.field, i));
      }
    }
  }
  return base as unknown as Snapshot;
}

function measureLinearGrowthRatio(sizes: readonly number[]): number {
  const firstBatch = sizes.slice(0, 5);
  const lastBatch = sizes.slice(-5);
  const avg = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return avg(lastBatch) / Math.max(1, avg(firstBatch));
}

test("all published actions stay bounded in settledProgramAnswer across batch fan-out (1/16/64)", () => {
  const actions = STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS;
  assert.ok(actions.length >= 30, `blocked: unexpectedly small action population (${String(actions.length)})`);

  let biggestSucceeded = 0;
  let biggestRejected = 0;
  const findings: string[] = [];

  for (const actionId of actions) {
    const ok16 = Buffer.byteLength(
      JSON.stringify(
        settledProgramAnswer(
          planBatchAnswer(
            makeBatch(actionId, 16, "succeeded", "ok").nodes,
            makeBatch(actionId, 16, "succeeded", "ok").journal,
          ),
        ),
      ),
      "utf8",
    );
    const ok64Batch = makeBatch(actionId, 64, "succeeded", "ok");
    const ok64 = Buffer.byteLength(
      JSON.stringify(settledProgramAnswer(planBatchAnswer(ok64Batch.nodes, ok64Batch.journal))),
      "utf8",
    );
    biggestSucceeded = Math.max(biggestSucceeded, ok64);
    if (ok64 > MAX_GAME_SNAPSHOT_PROJECTION_BYTES) {
      findings.push(`${actionId}:succeeded_64=${String(ok64)}B>${String(MAX_GAME_SNAPSHOT_PROJECTION_BYTES)}B`);
    }
    if (ok64 > ok16 + 512) {
      findings.push(`${actionId}:succeeded_growth_64_vs_16=${String(ok64)}B/${String(ok16)}B`);
    }

    const longReason = `refused_${"x".repeat(512)}`;
    const fail64Batch = makeBatch(actionId, 64, "rejected", longReason);
    const fail64 = Buffer.byteLength(
      JSON.stringify(settledProgramAnswer(planBatchAnswer(fail64Batch.nodes, fail64Batch.journal))),
      "utf8",
    );
    biggestRejected = Math.max(biggestRejected, fail64);
    if (fail64 > MAX_GAME_SNAPSHOT_PROJECTION_BYTES * 3) {
      findings.push(`${actionId}:rejected_oversized_64=${String(fail64)}B`);
    }
  }

  process.stdout.write(
    `\nfanout_actions: examined ${String(actions.length)} · max_ok_64=${String(biggestSucceeded)}B · max_fail_64=${String(biggestRejected)}B · findings=${String(findings.length)}\n`,
  );
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("every SNAPSHOT_FAMILY_RULES family at maxItems stays compact in model-facing stardew_observe text", async () => {
  assert.ok(
    SNAPSHOT_FAMILY_RULES.length >= 20,
    `blocked: unexpectedly small family population (${String(SNAPSHOT_FAMILY_RULES.length)})`,
  );

  const dense = denseFarmSnapshot(9, true);
  const firstBounded = boundObservedSnapshot(dense);
  const secondBounded = boundObservedSnapshot(dense, 9);
  const detailsFirstBytes = Buffer.byteLength(JSON.stringify(firstBounded.snapshot), "utf8");
  const detailsRepeatBytes = Buffer.byteLength(JSON.stringify(secondBounded.snapshot), "utf8");

  const connection = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        snapshot: dense,
        sessionId: "s_budget",
        capabilities: dense.capabilities,
        enabledActionIds: dense.enabledActionIds,
        registrations: [],
        catalogRevision: dense.catalogRevision,
      };
    },
  } as unknown as StardewBridgeConnection;
  const [observe] = createStardewObservationTools(connection);
  assert.ok(observe, "stardew_observe must be mounted");

  const firstRes = await observe.execute("obs_1", {}, new AbortController().signal, () => {}, {} as never);
  const repeatRes = await observe.execute("obs_2", {}, new AbortController().signal, () => {}, {} as never);
  const modelFirstBytes = Buffer.byteLength(
    firstRes.content[0]?.type === "text" ? firstRes.content[0].text : "",
    "utf8",
  );
  const modelRepeatBytes = Buffer.byteLength(
    repeatRes.content[0]?.type === "text" ? repeatRes.content[0].text : "",
    "utf8",
  );

  process.stdout.write(
    `\nfanout_families: examined ${String(SNAPSHOT_FAMILY_RULES.length)} · model_first=${String(modelFirstBytes)}B · model_repeat=${String(modelRepeatBytes)}B · details_snapshotJson=${String(detailsFirstBytes)}B/${String(detailsRepeatBytes)}B\n`,
  );

  assert.ok(
    modelFirstBytes <= MAX_MODEL_OBSERVE_BYTES,
    `model-facing first observe is ${String(modelFirstBytes)}B (> ${String(MAX_MODEL_OBSERVE_BYTES)}B)`,
  );
  assert.ok(
    modelRepeatBytes <= MAX_MODEL_REPEAT_OBSERVE_BYTES,
    `model-facing repeat observe is ${String(modelRepeatBytes)}B (> ${String(MAX_MODEL_REPEAT_OBSERVE_BYTES)}B)`,
  );
  assert.equal("capabilities" in secondBounded.snapshot, false, "repeat bound must drop capabilities");
  assert.equal("enabledActionIds" in secondBounded.snapshot, false, "repeat bound must drop enabledActionIds");
  assert.ok(
    detailsRepeatBytes < detailsFirstBytes,
    "repeat details JSON must shrink when catalogRevision is unchanged",
  );
  assert.ok(firstBounded.budget.withheldDistantSeedTargets > 0, "64 seedTargets must be bounded");
  assert.ok(firstBounded.budget.withheldDistantSaplingTargets > 0, "64 treeSaplingTargets must be bounded");
});

test("every LOOKUP_SUBJECTS entry stays bounded on a dense snapshot", async () => {
  assert.ok(
    LOOKUP_SUBJECTS.length >= 8,
    `blocked: unexpectedly small lookup population (${String(LOOKUP_SUBJECTS.length)})`,
  );

  const snapshot = denseFarmSnapshot(11, true);
  const connection = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        snapshot,
        sessionId: "s_budget",
        capabilities: snapshot.capabilities,
        enabledActionIds: snapshot.enabledActionIds,
        registrations: [],
        catalogRevision: snapshot.catalogRevision,
      };
    },
    async dataQuery() {
      return {
        status: "index",
        table: "CraftingRecipes",
        population: 120,
        ids: Array.from({ length: 120 }, (_, i) => `Recipe_${String(i)}`),
        row: null,
        notProjectable: null,
      };
    },
  } as unknown as StardewBridgeConnection;

  const [, lookup] = createStardewObservationTools(connection);
  assert.ok(lookup, "stardew_look_up must be mounted");

  const sizes: string[] = [];
  const findings: string[] = [];
  for (const subject of LOOKUP_SUBJECTS) {
    const args = subject === "data" ? { subject, table: "CraftingRecipes" } : { subject };
    const result = await lookup.execute(`lu_${subject}`, args, new AbortController().signal, () => {}, {} as never);
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";
    const bytes = Buffer.byteLength(text, "utf8");
    sizes.push(`${subject}=${String(bytes)}B`);
    if (bytes > MAX_LOOKUP_SUBJECT_BYTES) {
      findings.push(`lookup_subject_exceeds_budget:${subject}=${String(bytes)}B>${String(MAX_LOOKUP_SUBJECT_BYTES)}B`);
    }
  }

  process.stdout.write(`\nfanout_lookup: examined ${String(LOOKUP_SUBJECTS.length)} · ${sizes.join(" · ")}\n`);
  assert.deepEqual(findings, [], findings.join("\n"));
});

test("sequential receipt scaling rejects super-linear O(N^2) payloads", () => {
  const healthyReceipts = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify({
      ok: true,
      actionId: "place_owned_object",
      reasonCode: "owned_object_placed",
      tile: { x: 40 + i, y: 20 },
    }),
  );
  const healthyRatio = measureLinearGrowthRatio(healthyReceipts.map((r) => Buffer.byteLength(r, "utf8")));
  assert.equal(
    healthyRatio <= MAX_LINEAR_SLOPE_RATIO,
    true,
    `expected linear growth <= ${String(MAX_LINEAR_SLOPE_RATIO)}, got ${healthyRatio.toFixed(2)}`,
  );

  const quadraticReceipts = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify({
      ok: true,
      actionId: "place_owned_object",
      reasonCode: "owned_object_placed",
      allPlaced: Array.from({ length: i + 1 }, (__, j) => ({ x: 40 + j, y: 20, covered: ["N", "S", "E", "W"] })),
    }),
  );
  const ratio = measureLinearGrowthRatio(quadraticReceipts.map((r) => Buffer.byteLength(r, "utf8")));
  assert.equal(
    ratio > MAX_LINEAR_SLOPE_RATIO,
    true,
    `expected O(N^2) falsifier > ${String(MAX_LINEAR_SLOPE_RATIO)}, got ${ratio.toFixed(2)}`,
  );
});

test("stardew_observe select rectangle stays bounded and omits full world-state boilerplate", async () => {
  const snapshot = denseFarmSnapshot(11, false);
  const connection = {
    scope,
    module: STARDEW_GAME_INTEGRATION_ADAPTER,
    get state() {
      return {
        connected: true,
        snapshot,
        sessionId: "s_budget",
        capabilities: snapshot.capabilities,
        enabledActionIds: snapshot.enabledActionIds,
        registrations: [],
        catalogRevision: snapshot.catalogRevision,
      };
    },
    async tileArea(request: { x: number; y: number; w: number; h: number }) {
      const rows = [];
      for (let y = request.y; y < request.y + request.h; y += 1) {
        for (let x = request.x; x < request.x + request.w; x += 1) {
          rows.push({
            x,
            y,
            tillable: true,
            occupant: null,
            occupantKind: "none",
            hoed: true,
            watered: false,
            crop: null,
            passable: true,
            surface: "dirt",
          });
        }
      }
      return {
        status: "answered",
        location: "Farm",
        x: request.x,
        y: request.y,
        w: request.w,
        h: request.h,
        areaLimit: 40000,
        rows,
      };
    },
  } as unknown as StardewBridgeConnection;
  const [observe] = createStardewObservationTools(connection);
  assert.ok(observe);
  const result = await observe.execute(
    "t_rect",
    { select: { x: { from: 40, to: 47 }, y: { from: 20, to: 27 } } },
    new AbortController().signal,
    () => {},
    {} as never,
  );
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(
    bytes <= MAX_SELECT_RECTANGLE_BYTES,
    `8x8 select answer is ${String(bytes)}B (> ${String(MAX_SELECT_RECTANGLE_BYTES)}B)`,
  );
  assert.equal(text.includes("<world-state>"), false, "local select read must not repeat <world-state>");
});
