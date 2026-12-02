import assert from "node:assert/strict";
import test from "node:test";
import { runRemovePlacedItemSmoke } from "./run-stardew-native-local-player-remove-placed-item-smoke.mjs";
import { publishedActionRegistrations } from "./lib/stardew-native-smoke-harness-v1.mjs";

const ACTION = "remove_placed_item";
const PLACED_ITEM = "(BC)12";
const TWIG_ITEM = "(O)294";
const KEG_TILE = { x: 20, y: 22 };
const TWIG_TILE = { x: 19, y: 21 };
const AXE_SLOT = 8;
const PICKAXE_SLOT = 9;

/** The Mod's own identity rule: the object's own facts, never the tool slot. */
const kegTargetId = "placed_item_keg";
const twigTargetId = "placed_item_twig";

/** A snapshot the runner can act on: the fixture's placed machine and twig, plus tools. */
function snapshotWith({ revision, kegPresent = true, twigPresent = true }) {
  return {
    revision,
    location: "Farm",
    tile: { x: 20, y: 21 },
    actionable: true,
    activeExecution: null,
    inventorySlots: 12,
    capabilities: ["cancel_active_execution", "inspect_self", "equip_tool", ACTION],
    worldObjectTargets: [
      ...(kegPresent
        ? [
            {
              targetId: kegTargetId,
              kind: "removable_object",
              location: "Farm",
              x: KEG_TILE.x,
              y: KEG_TILE.y,
              slot: AXE_SLOT,
              qualifiedItemId: PLACED_ITEM,
              displayName: "Keg",
            },
          ]
        : []),
      ...(twigPresent
        ? [
            {
              targetId: twigTargetId,
              kind: "removable_object",
              location: "Farm",
              x: TWIG_TILE.x,
              y: TWIG_TILE.y,
              slot: AXE_SLOT,
              qualifiedItemId: TWIG_ITEM,
              displayName: "Twig",
            },
          ]
        : []),
    ],
    toolSlots: [
      { slot: AXE_SLOT, label: "(T)Axe" },
      { slot: PICKAXE_SLOT, label: "(T)Pickaxe" },
    ],
  };
}

/**
 * The runner is the thing under test, so the client answers the same calls the harness
 * makes and applies the rules the Mod applies: unnamed `expectedTargetId` is minted from
 * the live tile, the owned Axe removes both keg and twig (`ResolvesToolSlotAtExecution`),
 * and mismatched or missing targets are refused by name.
 */
function makeClient() {
  const receipts = [];
  const client = {
    state: { catalogRegistrations: publishedActionRegistrations(), snapshot: snapshotWith({ revision: 1 }) },
    observe: async () => client.state.snapshot,
    execute: async (request) => {
      const state = client.state.snapshot;
      let receipt;
      if (request.action === "equip_tool") {
        receipt = {
          requestId: request.requestId,
          executionId: `equip_${request.args.tool}`,
          state: "succeeded",
          reasonCode: "tool_equipped",
          revision: state.revision + 1,
          evidence: { detail: `tool=${request.args.tool}` },
        };
      } else {
        const atTile = state.worldObjectTargets.find(
          (entry) => entry.x === request.args.x && entry.y === request.args.y,
        );
        const expected = request.args.expectedTargetId;
        const resolvedAtExecution = expected == null || expected === "";
        if (atTile == null) {
          receipt = {
            requestId: request.requestId,
            executionId: "remove-placed-item-refused",
            state: "rejected",
            reasonCode: "remove_placed_item_target_not_found",
            revision: state.revision + 1,
            evidence: { detail: `target=${request.args.x},${request.args.y};published=${expected ?? ""}` },
          };
        } else if (!resolvedAtExecution && atTile.targetId !== expected) {
          receipt = {
            requestId: request.requestId,
            executionId: "remove-placed-item-refused",
            state: "rejected",
            reasonCode: "remove_placed_item_target_changed",
            revision: state.revision + 1,
            evidence: {
              detail: `target=${request.args.x},${request.args.y};published=${expected};live=${atTile.targetId}`,
            },
          };
        } else {
          const target = atTile;
          receipt = {
            requestId: request.requestId,
            executionId: "remove-placed-item-execution",
            state: "succeeded",
            reasonCode: "placed_item_removed",
            revision: state.revision + 1,
            evidence: {
              detail:
                `target=${target.targetId};location=Farm;tile=${target.x},${target.y};item=${target.qualifiedItemId};type=Crafting` +
                `;tool=(T)Axe;tool_kind=axe;slot=${AXE_SLOT};swings=1;removed=true;tile_object_after=none` +
                `;drops=${target.qualifiedItemId};drop_count=1;stamina_before=100;stamina_after=98`,
            },
          };
          client.state.snapshot = snapshotWith({
            revision: receipt.revision,
            kegPresent:
              target.qualifiedItemId === PLACED_ITEM
                ? false
                : state.worldObjectTargets.some((e) => e.qualifiedItemId === PLACED_ITEM),
            twigPresent:
              target.qualifiedItemId === TWIG_ITEM
                ? false
                : state.worldObjectTargets.some((e) => e.qualifiedItemId === TWIG_ITEM),
          });
        }
      }
      receipts.push(receipt);
      return receipt;
    },
  };
  return { client, receipts };
}

const run = () => {
  const session = makeClient();
  return {
    ...session,
    result: () => runRemovePlacedItemSmoke(session.client, session.receipts, {}, { terminalTimeoutMs: 1_000 }),
  };
};

function mutate(session, rewrite) {
  const original = session.client.execute;
  session.client.execute = async (request) => rewrite(await original(request), request, session);
}

test("remove_placed_item: the removal is asserted from the world, with the removed object's own drop", async () => {
  const session = run();
  const result = await session.result();
  assert.equal(result.state, "passed");
  assert.equal(result.reasonCode, "placed_item_removed");
  assert.equal(result.item, PLACED_ITEM);
  assert.equal(result.tool.kind, "axe");
  assert.deepEqual(result.drops, [PLACED_ITEM]);
});

test("remove_placed_item: an object that is still there fails the run", async () => {
  // The receipt claims success, but the world still publishes the object on that tile.
  const session = run();
  mutate(session, (receipt) => {
    if (receipt.state === "succeeded" && receipt.reasonCode === "placed_item_removed")
      session.client.state.snapshot = snapshotWith({ revision: receipt.revision });
    return receipt;
  });
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_world_unchanged/);
});

test("remove_placed_item: a removal whose drop was not observed fails the run", async () => {
  const session = run();
  mutate(session, (receipt) => {
    if (receipt.reasonCode === "placed_item_removed")
      receipt.evidence = {
        detail: `${receipt.evidence.detail.replace(`drops=${PLACED_ITEM};drop_count=1`, "drops=;drop_count=0")}`,
      };
    return receipt;
  });
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_drop_unobserved/);
});

test("remove_placed_item: the wrong-target negative is asserted, and claiming success on it fails the run", async () => {
  const honest = run();
  const result = await honest.result();
  assert.equal(result.state, "passed");
  assert.equal(result.negative.wrongTarget, "remove_placed_item_target_changed");
  assert.equal(result.twigAutoResolved.target, twigTargetId);

  const forged = run();
  mutate(forged, (receipt, request) => {
    if (receipt.reasonCode === "remove_placed_item_target_changed") {
      receipt.state = "succeeded";
      receipt.reasonCode = "placed_item_removed";
      void request;
    }
    return receipt;
  });
  const forgedResult = await forged.result();
  assert.equal(forgedResult.state, "blocked", "a mismatched target id must never be reported as a removal");
});

test("remove_placed_item: a wrong-target refusal that removed the object anyway fails the run", async () => {
  const session = run();
  mutate(session, (receipt) => {
    if (receipt.reasonCode === "remove_placed_item_target_changed")
      session.client.state.snapshot = snapshotWith({ revision: receipt.revision, twigPresent: false });
    return receipt;
  });
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_wrong_target_moved_world/);
});

test("remove_placed_item: the stale-target negative is asserted, and claiming success on it fails the run", async () => {
  const honest = run();
  const result = await honest.result();
  assert.equal(result.state, "passed");
  assert.equal(result.negative.staleTarget, "remove_placed_item_target_not_found");

  const forged = run();
  mutate(forged, (receipt) => {
    if (receipt.reasonCode === "remove_placed_item_target_not_found") {
      receipt.state = "succeeded";
      receipt.reasonCode = "placed_item_removed";
    }
    return receipt;
  });
  const forgedResult = await forged.result();
  assert.equal(forgedResult.state, "blocked", "a target that no longer exists must not be reported as removed");
});

test("remove_placed_item: an unnamed twig whose world state stayed unchanged fails the run", async () => {
  const session = run();
  mutate(session, (receipt) => {
    if (receipt.reasonCode === "placed_item_removed" && receipt.evidence.detail.includes(TWIG_ITEM))
      session.client.state.snapshot = snapshotWith({
        revision: receipt.revision,
        kegPresent: false,
        twigPresent: true,
      });
    return receipt;
  });
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_twig_world_unchanged/);
});

test("remove_placed_item: a swing count that was never observed fails the run", async () => {
  const session = run();
  mutate(session, (receipt) => {
    if (receipt.reasonCode === "placed_item_removed" && receipt.evidence.detail.includes(PLACED_ITEM))
      receipt.evidence = { detail: receipt.evidence.detail.replace("swings=1", "swings=0") };
    return receipt;
  });
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_swings_unobserved/);
});

test("remove_placed_item: a declared Given that is absent blocks the run", async () => {
  const session = run();
  session.client.state.snapshot = { ...session.client.state.snapshot, worldObjectTargets: [] };
  const result = await session.result();
  assert.equal(result.state, "blocked");
  assert.match(result.reasonCode, /remove_placed_item_declared_given_absent/);
});
