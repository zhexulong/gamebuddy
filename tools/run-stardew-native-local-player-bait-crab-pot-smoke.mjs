// Stardew-local bait_crab_pot smoke.
//
// The lifecycle - the fixture-config refusal, observe-fresh and the capability check, the requestId mint and the
// execute, the terminal wait and its identity, the evidence parse and the stale reread, the stale re-send, the
// bootstrap and the exit code - is `tools/lib/native-local-runner-scaffold.mjs`. What is left here is what is
// actually about baiting one owned pot.
//
// The receipt is not the proof. The pot's own published rows are: after the call the advertised BAITABLE target must
// be gone, and the RESULT projection must name the same opaque target carrying the bait the receipt says it used,
// the pot item, the slot and the owner. A receipt that reports `bait_after` while the result projection is silent is
// a bait nobody can see.

import { defineSmokeScenario, runSmokeScenarioMain } from "./lib/native-local-runner-scaffold.mjs";

const ACTION = "bait_crab_pot";
/** The action's own success word (`ExecuteBaitCrabPot`: the pot took the bait and its row was reprojected). */
const SUCCESS_CODE = "crab_pot_baited";
/** The one `NativeLocalPlayerFixture.FixtureScenario` this gate arms (gate descriptor `native_bait_crab_pot_v1`). */
const FIXTURE_SCENARIO = "native_bait_crab_pot_v1";
const BAIT_QUALIFIED_ITEM_ID = "(O)685";
const POT_QUALIFIED_ITEM_ID = "(O)710";
const REQUIRED_CAPABILITIES = ["cancel_active_execution", ACTION];

const scenario = defineSmokeScenario({
  action: ACTION,
  fixtureScenario: FIXTURE_SCENARIO,
  successCode: SUCCESS_CODE,
  refusesConfig: true,
  requiredCapabilities: REQUIRED_CAPABILITIES,
  requiredActions: [ACTION],
  experimentalActions: [ACTION],
  projection: { collections: ["crabPotTargets", "baitCrabPotResultTargets"] },

  /** The one adjacent pot that needs bait, with exactly one Bait in the pack for it. */
  prepare: ({ snapshot }) => ({ snapshot, plan: chooseAdjacentUnbaitedPot(snapshot) }),

  describePlan: ({ target, bait }) => ({
    target: target.targetId,
    tile: `${target.x},${target.y}`,
    slot: bait.slot,
    bait: bait.qualifiedItemId,
    baitStack: bait.stack,
  }),

  request: ({ target, bait }) => ({
    args: {
      slot: bait.slot,
      x: target.x,
      y: target.y,
      expectedQualifiedItemId: BAIT_QUALIFIED_ITEM_ID,
      expectedTargetId: target.targetId,
    },
  }),

  /**
   * The negative case, declared to the template: the single Bait was spent and the pot now carries it, so the same
   * request names a target the projection no longer offers (`bait_crab_pot_target_unavailable`) or a slot that no
   * longer holds the bait (`bait_not_owned_in_slot`). Both words are the Mod's
   * (`FarmhandExecutionController.FarmingConstructionActions`).
   */
  negative: {
    args: ({ target, bait }) => ({
      slot: bait.slot,
      x: target.x,
      y: target.y,
      expectedQualifiedItemId: BAIT_QUALIFIED_ITEM_ID,
      expectedTargetId: target.targetId,
    }),
    refusedCodes: ["bait_crab_pot_target_unavailable", "bait_not_owned_in_slot"],
    unchanged: ({ before, after }) => {
      // The pot STAYS in the family after a bait - one row per pot, whatever state it is in - so the signature is the
      // state the row reports, not the row's presence: a family that dropped the pot would make "unchanged" true for the
      // wrong reason.
      const pots = (snapshot) =>
        (snapshot.crabPotTargets ?? [])
          .map((entry) => `${entry?.targetId}:${entry?.needsBait}:${entry?.readyToCollect}`)
          .join("|");
      if (pots(before) !== pots(after)) return `crabPotTargets:${pots(before)}->${pots(after)}`;
      const results = (snapshot) =>
        (snapshot.baitCrabPotResultTargets ?? [])
          .map((entry) => `${entry?.targetId}:${entry?.baitQualifiedItemId}:${entry?.baitStack}`)
          .join("|");
      return results(before) === results(after)
        ? null
        : `baitCrabPotResultTargets:${results(before)}->${results(after)}`;
    },
  },

  /**
   * The receipt's fields against the two published rows.
   *
   * The result row is the point: it is what a later `crab_pot_collect_output` and the pot's own menu read, so a bait
   * only the receipt knows about is a bait nobody can use.
   */
  async assertPostcondition({ evidence, plan, after }) {
    const { target, bait } = plan;
    if (!Array.isArray(after.crabPotTargets)) throw new Error("crab_pot_targets_not_published");
    if (!Array.isArray(after.baitCrabPotResultTargets)) throw new Error("bait_crab_pot_result_targets_not_published");
    const result = after.baitCrabPotResultTargets.find((entry) => entry?.targetId === target.targetId);
    const row = after.crabPotTargets.find((entry) => entry?.targetId === target.targetId);

    const failures = [];
    const check = (name, ok) => {
      if (!ok) failures.push(name);
    };
    check("bait_matches_evidence", evidence.source === BAIT_QUALIFIED_ITEM_ID);
    check("pot_matches_evidence", evidence.pot === POT_QUALIFIED_ITEM_ID);
    check("pot_was_unbaited", evidence.bait_before === "none");
    check("pot_now_baited", evidence.bait_after === BAIT_QUALIFIED_ITEM_ID);
    check("tile_matches_request", Number(evidence.x) === target.x && Number(evidence.y) === target.y);
    check("target_matches_request", evidence.target === target.targetId);
    check("slot_matches_request", Number(evidence.slot) === bait.slot);
    check("one_bait_carried_before", Number(evidence.inventory_before) === 1);
    check("bait_consumed", Number(evidence.inventory_after) === 0);
    check("owner_matches_request", evidence.owner === String(target.ownerId));
    check("result_row_published", result !== undefined);
    check("result_names_the_same_tile", result?.x === target.x && result?.y === target.y);
    check("result_names_the_same_slot", result?.slot === bait.slot);
    check("result_names_the_pot", result?.qualifiedItemId === POT_QUALIFIED_ITEM_ID);
    check("result_names_the_bait", result?.baitQualifiedItemId === BAIT_QUALIFIED_ITEM_ID);
    check("result_names_the_owner", result?.ownerId === target.ownerId);
    check("result_names_the_stack", result?.baitStack === 1);
    check("pot_row_published", row !== undefined);
    check("pot_no_longer_needs_bait", row?.needsBait === false);
    check("pot_row_names_the_owner", String(row?.ownerId) === String(target.ownerId));

    if (failures.length > 0)
      throw new Error(`bait_crab_pot live contract failed: ${failures.join(",")};evidence=${JSON.stringify(evidence)}`);

    return { target, evidence, result, after: { crabPotTargets: after.crabPotTargets.length } };
  },
});

export const runBaitCrabPotSmoke = (client, receipts, config, options) =>
  scenario.run(client, receipts, config, options);

if (import.meta.main) await runSmokeScenarioMain(scenario);

/** The one adjacent pot that needs bait, with the pack slot holding exactly one Bait for it. */
function chooseAdjacentUnbaitedPot(snapshot) {
  const target = (snapshot.crabPotTargets ?? []).find(
    (entry) =>
      entry !== undefined &&
      entry.needsBait === true &&
      Math.abs(entry.x - snapshot.tile.x) <= 1 &&
      Math.abs(entry.y - snapshot.tile.y) <= 1 &&
      entry.qualifiedItemId === POT_QUALIFIED_ITEM_ID,
  );
  if (target === undefined) throw new Error("no_adjacent_unbaited_crab_pot_target");
  // The bait's slot is PACK state, which the pot row no longer claims: the row says the pot needs bait, and the pack says
  // where the bait is. A pot's identity stops depending on an inventory slot moving.
  const bait = (snapshot.inventoryItemFacts ?? []).find(
    (entry) => entry?.qualifiedItemId === BAIT_QUALIFIED_ITEM_ID && entry?.stack === 1,
  );
  if (bait === undefined) throw new Error("no_single_bait_in_pack");
  return { target, bait };
}
