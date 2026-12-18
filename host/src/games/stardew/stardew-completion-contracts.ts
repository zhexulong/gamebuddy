import type { IntegrationReceiptEvidence } from "../../game-integration-adapter.js";
import type { ExecutionRequest } from "./bridge/protocol.js";
import { isQualifiedItemId } from "./bridge/protocol-target-facts.js";
import {
  type CompletionClaim,
  type CompletionContract,
  finiteEvidenceValue,
  hasBoundedNonemptyEvidenceValue,
  hasFootprintEvidenceValue,
  hasModalOwnerEvidenceValue,
  hasOpaqueEvidenceValue,
  hasOpaqueIdEvidenceValue,
  hasTileEvidenceValue,
  integerEvidenceValue,
  isNoneOrOpaqueEvidenceValue,
  isToolSelectionBeforeValue,
  positiveIntegerEvidence,
  signedIntegerEvidenceValue,
} from "./stardew-completion-evidence-primitives.js";
import { hasDayAdvancedCompletionEvidence as hasDayAdvancedSleepEvidence } from "./stardew-completion-sleep-contract.js";
import { GONE_SOURCE_SETTLEMENT_KEYS } from "./stardew-completion-evidence-primitives.js";
import { isHarvestTreeMossClaim, isTreeSaplingSettledClaim } from "./stardew-completion-tree-contracts.js";

/**
 * THE COMPLETION CONTRACTS: what a `succeeded` receipt must prove before the Host records a typed transition.
 *
 * THE POPULATION IS THE WIRE UNION. The table is typed
 * `satisfies Record<ExecutionRequest["action"], CompletionContract>`, so an action that reaches the wire without a row
 * is a COMPILE error instead of a receipt that quietly falls through to `return false`. It used to be a `switch` over
 * the same ids with `default: return false`: fail-closed at run time and silent at authoring time, which is how seven
 * registered, dispatchable actions (furniture pickup, furniture rotation, fence removal, fish-tank deposit, pedestal
 * deposit, geode opening, fishing) stayed unread for as long as nobody ran the coverage gate.
 *
 * EVERY ROW IS THE MOD'S OWN EVIDENCE VOCABULARY, not a second opinion about the game. The keys are the fields the
 * handler PRINTS and the predicate restates the handler's own success condition from them - `removed === "true"`, the
 * pack losing exactly one, the geode count falling, `Farmer.fishCaught` rising. A row may not invent a field to reach a
 * verdict: if a receipt cannot be read, the producer is what has to change.
 *
 * A ROW MAY NOT BE UNIFORM, AND THE ONES THAT ARE NOT SAY SO. Most rows are one shape (`reasonCode` plus one declared key
 * set): 68 of the 102. The rest keep the predicate they need rather than being flattened - 7 rows accept MORE THAN ONE
 * terminal, each with its own evidence shape (`equip_tool`'s `tool_equipped`/`already_equipped`, `harvest_crop`'s hand
 * pick and its scythe harvest and its dead-crop clear, `dismiss_modal`'s dismissal, its settlement commit already under way and its
 * already-absent settlement), and 34 delegate to
 * a named predicate because their evidence grammar is not one key list (`sleep`'s detail carries a duplicate key the
 * key/value parser must refuse, so its row reads field membership; `cook_recipe` passes `dropped_output` because one
 * action has two delivery branches). `cook_recipe` and `interact_npc_with_item` are in both groups at once, which is why
 * a table that claimed one uniform shape would be lying.
 *
 * THE FOLD AT THE END IS THE ONLY ENTRY POINT. It holds the two facts common to every action - the receipt says
 * `succeeded` and carries a bounded non-empty `detail` - and hands the rest to the row.
 */

/** One row's answer, and the claim shape it reads - both declared with the evidence primitives. */
export type { CompletionClaim, CompletionContract } from "./stardew-completion-evidence-primitives.js";

/**
 * The four lowercase boolean spellings the Mod writes with `bool.ToString().ToLowerInvariant()`.
 *
 * A SPELLING READER IS ONLY AS GOOD AS ITS PRODUCER, and this one cannot tell a value from the name of the thing that
 * computed it: `bite_observed=isNibbling` (round80, every real catch) is a string this function refuses, and the receipt
 * that carried it proved nothing for a day. The producer's own test pins the spelling it writes
 * (`FishingActionTests.CatchIsNotInstantViolations`), and
 * `a_success_evidence_field_carries_a_value_the_contract_can_read` reads the Mod's own literals against this reader, so a
 * field that starts carrying an expression's source text fails on the producer's side rather than here.
 */
function booleanEvidenceValue(value: string | undefined): boolean {
  return value === "true" || value === "false";
}

/** The six actor body slots the wearable family publishes
 * (farmhandexecutioncontroller.actorstateactions.cs:146). */
function isWearableBodySlot(value: string | undefined): boolean {
  return (
    value === "hat" ||
    value === "boots" ||
    value === "shirt" ||
    value === "pants" ||
    value === "left_ring" ||
    value === "right_ring"
  );
}

/** The two storage kinds the container family can resolve (a player chest or the fridge). */
function isStorageContainerKind(value: string | undefined): boolean {
  return value === "chest" || value === "fridge";
}

/**
 * movementactions.cs:CompleteTravelAfterWarp for select_mine_elevator_floor.
 * Floor 0 targets the mine-entrance MAP and emits only the expected/actual pair; a
 * generated floor lands in a MineShaft and appends `level`. In both shapes only the
 * destination LOCATION is a postcondition - the native layout picks the landing tile.
 */
function hasMineElevatorFloorCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const keys = Object.keys(evidence);
  const generatedFloor = keys.length === 3 && "level" in evidence;
  if (keys.length !== 2 && !generatedFloor) return false;
  if (!("expected" in evidence && "actual" in evidence)) return false;
  if (generatedFloor && positiveIntegerEvidence(evidence.level) === null) return false;
  return (
    hasOpaqueEvidenceValue(evidence.expected) &&
    hasOpaqueEvidenceValue(evidence.actual) &&
    evidence.expected.split(":")[0] === evidence.actual.split(":")[0]
  );
}

/**
 * The three producer shapes of enter_mine's `mine_entered` terminal:
 *   transportactions.cs:194  level;tile;from_level — ladder descent, synchronous;
 *   transportactions.cs:232  level;tile            — mine entrance, synchronous;
 *   movementactions.cs:CompleteTravelAfterWarp expected;actual;level — the asynchronous Warped arrival,
 *     where the native MineShaft layout owns the landing tile.
 * All three prove the same declared/reached level; none is admitted with a foreign shape.
 */
/**
 * `use_mine_ladder`'s two real completions, and BOTH of them name the decision that drove the ladder.
 *
 * <para>
 * THE SYNCHRONOUS ONE is the answer itself: the game's `ExitMine_Leave` response performs the warp inside
 * `GameLocation.answerDialogueAction`, so `transportactions.cs:ExecuteUseMineLadder` states which question was asked, which
 * response settled it, the ladder it was asked at and where the actor ended up.
 * </para>
 * <para>
 * THE ASYNCHRONOUS ONE is the same answer settled by the engine's warp later: `transportactions.cs:431` answers
 * `mine_exit_pending` and arms the travel slot, and when the warp completes `movementactions.cs:1321-1326` publishes
 * the travel pair WITH the decision that drove it -
 * `expected=<loc>:<x>,<y>;actual=<loc>:<x>,<y>;question=ExitMine;response=Leave`. The destination LOCATION is the
 * postcondition and its tile is not: `movementactions.cs:1275` grades this action on `locationMatches` alone, because
 * the engine's own warp picks where the actor lands.
 * </para>
 * <para>
 * THERE IS NO THIRD SHAPE, and this rule used to admit one. A bare `expected;actual` pair was read as well, and no
 * producer mints that for this action - each arm above appends the decision, so the permissive branch could only ever
 * have admitted a receipt nothing writes. Measured `round90` (2026-11-22, a mine delve): the asynchronous receipt below
 * was refused as `succeeded_receipt_without_its_own_postcondition` while the shape that cannot arrive was admitted.
 * </para>
 */
function hasMineExitCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  // The union of the two shapes' fields plus the identity pair, whose ABSENCE is legal and whose presence is judged
  // (`hasTargetIdentitySourceEvidence`): a receipt recorded before the executor could resolve this action's ladder still
  // decides its own success, exactly as the tile-addressed terminals keep theirs. A receipt carrying anything outside
  // that union is refused BY NAME rather than by a count.
  if (!hasOnlyDeclaredEvidenceFields(evidence, MINE_EXIT_EVIDENCE_KEYS)) return false;
  if (!hasTargetIdentitySourceEvidence(evidence)) return false;
  // WHICH SHAPE IS WHICH IS ITS OWN ANCHORS, NEVER A KEY COUNT. The arms used to compare `keys.length` against 5 and 4,
  // which is the same defect the retired `length === 7` was: declaring one more field on this rule left both arms
  // rejecting a receipt the declared set allows. A shape is the set of fields it cannot be missing.
  if (carriesEvidenceFields(evidence, MINE_EXIT_SYNCHRONOUS_KEYS))
    return (
      hasOpaqueEvidenceValue(evidence.from) &&
      evidence.question === "ExitMine" &&
      evidence.response === "Leave" &&
      hasTileEvidenceValue(evidence.ladder) &&
      hasOpaqueEvidenceValue(evidence.actual)
    );
  if (carriesEvidenceFields(evidence, MINE_EXIT_ARRIVAL_KEYS))
    return (
      evidence.question === "ExitMine" &&
      evidence.response === "Leave" &&
      hasOpaqueEvidenceValue(evidence.expected) &&
      hasOpaqueEvidenceValue(evidence.actual) &&
      evidence.expected.split(":")[0] === evidence.actual.split(":")[0]
    );
  return false;
}

function hasMineEntryCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  // The union of the three arrivals' fields, so a field no arrival knows is named instead of counted.
  if (!hasOnlyDeclaredEvidenceFields(evidence, ["level", "tile", "from_level", "expected", "actual"])) return false;
  const keys = Object.keys(evidence);
  if (keys.length === 3 && "level" in evidence && "tile" in evidence && "from_level" in evidence)
    return (
      positiveIntegerEvidence(evidence.level) !== null &&
      positiveIntegerEvidence(evidence.from_level) !== null &&
      hasTileEvidenceValue(evidence.tile)
    );
  if (keys.length === 2 && "level" in evidence && "tile" in evidence)
    return positiveIntegerEvidence(evidence.level) !== null && hasTileEvidenceValue(evidence.tile);
  if (keys.length === 3 && "expected" in evidence && "actual" in evidence && "level" in evidence)
    return (
      hasOpaqueEvidenceValue(evidence.expected) &&
      hasOpaqueEvidenceValue(evidence.actual) &&
      evidence.expected.split(":")[0] === evidence.actual.split(":")[0] &&
      positiveIntegerEvidence(evidence.level) !== null
    );
  return false;
}

/**
 * The gift branch of interact_npc_with_item
 * (farmhandexecutioncontroller.machinesanimalsitemsactions.cs:ExecuteInteractNpcWithItem). Succeeded is exactly
 * `giftGiven && consumedExactlyOne && (giftRecorded || pointsChanged)`, and the native answer
 * is asked with `showResponse: false`, so no dialogue may have been mounted.
 */
function hasGiftGivenCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "location",
      "target",
      "tile",
      "npc",
      "item",
      "slot",
      "named_slot",
      "stack_before",
      "points_before",
      "gifts_today_before",
      "gifts_this_week_before",
      "quest_25_completed_before",
      "stack_after",
      "points_after",
      "gifts_today_after",
      "gifts_this_week_after",
      "quest_25_completed_after",
      "update_gift_limit",
      "showed_response",
      "gift_recorded",
      "points_changed",
      "spouse_jealousy",
      "spouse_points_before",
      "spouse_points_after",
      "menu_open_after",
      "dialogue_open_after",
    ],
    (e) =>
      hasBoundedNonemptyEvidenceValue(e.location) &&
      hasOpaqueIdEvidenceValue(e.target) &&
      hasTileEvidenceValue(e.tile) &&
      hasOpaqueEvidenceValue(e.npc) &&
      hasOpaqueEvidenceValue(e.item) &&
      validSlot(e.slot) &&
      validSlot(e.named_slot) &&
      positiveIntegerEvidence(e.stack_before) !== null &&
      signedIntegerEvidenceValue(e.points_before) !== null &&
      integerEvidenceValue(e.gifts_today_before) !== null &&
      integerEvidenceValue(e.gifts_this_week_before) !== null &&
      booleanEvidenceValue(e.quest_25_completed_before) &&
      integerEvidenceValue(e.stack_after) !== null &&
      Number(e.stack_after) === Number(e.stack_before) - 1 &&
      signedIntegerEvidenceValue(e.points_after) !== null &&
      integerEvidenceValue(e.gifts_today_after) !== null &&
      integerEvidenceValue(e.gifts_this_week_after) !== null &&
      booleanEvidenceValue(e.quest_25_completed_after) &&
      booleanEvidenceValue(e.update_gift_limit) &&
      e.showed_response === "false" &&
      booleanEvidenceValue(e.gift_recorded) &&
      booleanEvidenceValue(e.points_changed) &&
      (e.gift_recorded === "true" || e.points_changed === "true") &&
      booleanEvidenceValue(e.spouse_jealousy) &&
      signedIntegerEvidenceValue(e.spouse_points_before) !== null &&
      signedIntegerEvidenceValue(e.spouse_points_after) !== null &&
      booleanEvidenceValue(e.menu_open_after) &&
      booleanEvidenceValue(e.dialogue_open_after),
  );
}

/**
 * The delivery-quest branch of interact_npc_with_item
 * (farmhandexecutioncontroller.machinesanimalsitemsactions.cs:ExecuteInspectNpcRelationship). Succeeded is exactly
 * `deliveryCompleted && consumedRequiredNumber && noModalMounted`, where `noModalMounted` is the
 * receipt's own `dialogue_open_after=false && menu_open_after=false` pair.
 */
function hasQuestItemDeliveredCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "location",
      "target",
      "tile",
      "npc",
      "item",
      "slot",
      "named_slot",
      "stack_before",
      "points_before",
      "gifts_today_before",
      "gifts_this_week_before",
      "quest_25_completed_before",
      "quest_id",
      "quest_target",
      "quest_item",
      "quest_number",
      "quest_daily",
      "quest_completed_before",
      "quest_completed_after",
      "quest_stays_in_log",
      "completed_quests_before",
      "completed_quests_after",
      "stack_after",
      "points_after",
      "friendship_amount",
      "quest_25_completed_after",
      "showed_response",
      "dialogue_open_after",
      "menu_open_after",
    ],
    (e) => {
      const stackBefore = positiveIntegerEvidence(e.stack_before);
      const requiredNumber = positiveIntegerEvidence(e.quest_number);
      const stackAfter = integerEvidenceValue(e.stack_after);
      return (
        hasBoundedNonemptyEvidenceValue(e.location) &&
        hasOpaqueIdEvidenceValue(e.target) &&
        hasTileEvidenceValue(e.tile) &&
        hasOpaqueEvidenceValue(e.npc) &&
        hasOpaqueEvidenceValue(e.item) &&
        validSlot(e.slot) &&
        validSlot(e.named_slot) &&
        stackBefore !== null &&
        signedIntegerEvidenceValue(e.points_before) !== null &&
        integerEvidenceValue(e.gifts_today_before) !== null &&
        integerEvidenceValue(e.gifts_this_week_before) !== null &&
        booleanEvidenceValue(e.quest_25_completed_before) &&
        hasBoundedNonemptyEvidenceValue(e.quest_id) &&
        hasOpaqueEvidenceValue(e.quest_target) &&
        hasOpaqueEvidenceValue(e.quest_item) &&
        requiredNumber !== null &&
        booleanEvidenceValue(e.quest_daily) &&
        e.quest_completed_before === "false" &&
        e.quest_completed_after === "true" &&
        booleanEvidenceValue(e.quest_stays_in_log) &&
        integerEvidenceValue(e.completed_quests_before) !== null &&
        integerEvidenceValue(e.completed_quests_after) !== null &&
        Number(e.completed_quests_after) >= Number(e.completed_quests_before) &&
        stackAfter !== null &&
        stackAfter === stackBefore - requiredNumber &&
        signedIntegerEvidenceValue(e.points_after) !== null &&
        positiveIntegerEvidence(e.friendship_amount) !== null &&
        booleanEvidenceValue(e.quest_25_completed_after) &&
        e.showed_response === "false" &&
        e.dialogue_open_after === "false" &&
        e.menu_open_after === "false"
      );
    },
  );
}

/**
 * advance_day's `day_advanced` terminal, read by exact field membership because
 * SleepAndAdvanceDayLifecycle.BuildReceiptEvidence (:863-894) appends its settlement block to a
 * base list that already carries `topology`, so the duplicate-rejecting key/value parser cannot
 * read the detail at all. `day_started_observed=true` is the marker the lifecycle gates the
 * `passed` terminal on (DecideDayStart => Confirmed, :811-813).
 */
/**
 * advance_day's `day_advanced` terminal, delegated to `stardew-completion-sleep-contract.ts`.
 */
function hasDayAdvancedCompletionEvidence(detail: string): boolean {
  return hasDayAdvancedSleepEvidence(detail);
}

/**
 * The shared body of water_pet_bowl and water_slime_hutch_trough
 * (farmhandexecutioncontroller.petbowlactions.cs:ExecuteWaterPetBowl,
 * farmhandexecutioncontroller.slimehutchtroughactions.cs:ExecuteWaterSlimeHutchTrough). Both run the same native
 * watering-tool path, so both owe the same relation water_crop already asserts: the watered
 * flag flipped from false to true, at most one unit left the can (a bottomless can or an
 * enchantment legitimately consumes none), and the embodied stamina half closes.
 */
function hasWateringToolCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "before_watered",
    "after_watered",
    "water_before",
    "water_after",
    "water_consumed",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "native_menu_opened",
    "tool_selected",
    "slot",
    "tool_before",
    "slot_before",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const before = integerEvidenceValue(evidence.water_before);
  const after = integerEvidenceValue(evidence.water_after);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    hasToolSelectionEvidence(evidence, "watering_can") &&
    evidence.before_watered === "false" &&
    evidence.after_watered === "true" &&
    before !== null &&
    after !== null &&
    after <= before &&
    before - after <= 1 &&
    evidence.water_consumed === "true" &&
    evidence.native_menu_opened === "false" &&
    hasStaminaConservationEvidence(evidence)
  );
}

/**
 * `water_crop`'s settlement terminals: the tile ALREADY held the outcome, so the request is answered `succeeded`.
 *
 * <p>
 * MEASURED (round 11, `multiplayer-loop-4b46f215`): twenty-three `crop_target_unavailable` refusals in a row, and every one
 * of the twenty-four in that run came 45-50 seconds after her OWN success on the same tile - the row published
 * `watered: true` and she re-watered the field anyway. Watering an already-watered crop leaves the postcondition true, so
 * the second pass is work that is already done, not a failure (`soil_already_tilled` is the hoe's spelling of the same
 * settlement). The refusal vocabulary already names the two clauses, so the receipt carries which one proved it and
 * `settled_by` is the engine read the claim is graded on.
 * </p>
 */
function hasWaterAlreadySatisfiedEvidence(detail: string, settledBy: string): boolean {
  return declaredCompletionEvidence(
    detail,
    ["location", "target", "before_watered", "settled_by"],
    (evidence) =>
      hasBoundedNonemptyEvidenceValue(evidence.location) &&
      evidence.location !== "none" &&
      // The TILE, not an opaque id: this family addresses a crop tile, and the seam prints its own `x,y`.
      hasTileEvidenceValue(evidence.target) &&
      evidence.before_watered === "true" &&
      evidence.settled_by === settledBy,
    // THE TWO FIELDS THE PRODUCER WRITES BESIDE THE ONES IT IS GRADED ON. Measured `b0d2d714` day 1: fourteen
    // `crop_already_watered` successes were refused as `succeeded_receipt_without_its_own_postcondition` although every
    // graded field was right, because the settlement also prints the engine read (`engine_flag:hoedirt=iswatered`) and the
    // family (`chore=cropTargets`) and an undeclared field makes `declaredCompletionEvidence` refuse the receipt. They are
    // evidence a reader can see, not the warrant, so they are declared optional rather than required.
    ["engine_read", "chore"],
  );
}

/**
 * cook_recipe's two Succeeded terminals (farmhandexecutioncontroller.cookingactions.cs:244-253).
 * `droppedOutput` selects the branch: false is `dish_cooked` (the whole dish entered the
 * backpack), true is `dish_cooked_dropped_on_ground` (a full backpack, whole dish dropped).
 * The partially-dropped terminal is PartiallySucceeded and never reaches this rule.
 */
function hasCookRecipeCompletionEvidence(detail: string, droppedOutput: boolean): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "location",
      "recipe",
      "station",
      "crafted",
      "crafted_stack",
      "quality",
      "seasoning_used",
      "space_prechecked",
      "inventory_before",
      "inventory_after",
      "delivered",
      "dropped",
      "disposition",
      "recipes_cooked_before",
      "recipes_cooked_after",
      "count_incremented",
      "native_menu_opened",
      "native_entry",
    ],
    (e) => {
      const craftedStack = positiveIntegerEvidence(e.crafted_stack);
      const delivered = integerEvidenceValue(e.delivered);
      const dropped = integerEvidenceValue(e.dropped);
      const cookedBefore = integerEvidenceValue(e.recipes_cooked_before);
      const cookedAfter = integerEvidenceValue(e.recipes_cooked_after);
      return (
        hasBoundedNonemptyEvidenceValue(e.location) &&
        hasOpaqueEvidenceValue(e.recipe) &&
        hasBoundedNonemptyEvidenceValue(e.station) &&
        e.station.includes("@") &&
        hasOpaqueEvidenceValue(e.crafted) &&
        craftedStack !== null &&
        integerEvidenceValue(e.quality) !== null &&
        // `seasoning_used={seasoning is not null}` is the one boolean the cooking
        // producer interpolates without ToLowerInvariant, so it is spelled Title-case.
        (e.seasoning_used === "True" || e.seasoning_used === "False") &&
        booleanEvidenceValue(e.space_prechecked) &&
        integerEvidenceValue(e.inventory_before) !== null &&
        integerEvidenceValue(e.inventory_after) !== null &&
        delivered !== null &&
        dropped !== null &&
        delivered === craftedStack - dropped &&
        Number(e.inventory_after) === Number(e.inventory_before) + delivered &&
        (droppedOutput
          ? dropped > 0 && delivered === 0 && e.disposition === "dropped_on_ground"
          : dropped === 0 && delivered > 0 && e.disposition === "inventory") &&
        cookedBefore !== null &&
        cookedAfter !== null &&
        cookedAfter === cookedBefore + 1 &&
        e.count_incremented === "true" &&
        hasBoundedNonemptyEvidenceValue(e.native_entry) &&
        e.native_menu_opened === "false"
      );
    },
  );
}

/**
 * THE SETTLEMENT ENVELOPE: the fields the Mod appends to a receipt's evidence AFTER the handler has composed it.
 *
 * WHY THIS IS ONE DECLARATION AND NOT A KEY IN EVERY RULE. These clauses are not statements about the action's
 * postcondition, and they are not minted by any handler: three seams in `ExecutionManager` write them onto whatever
 * detail the handler already produced, on the way out. So they belong to every row at once, and a row that had to
 * list them would be saying the same thing 102 times - and would say it wrongly the first time a seam learned a new
 * field.
 *
 * THE THREE SEAMS (the Mod side of this declaration, checked against the C# by
 * `stardew-live-receipt-parity.test.ts`):
 *   - `RememberTerminal` appends `chore=<family>` to every TERMINAL of an action whose descriptor declares a chore
 *     (`FarmhandActionCatalog.ChoreEntry`).
 *   - `CarryTraceSteps` appends the fold `steps=N[;folded=...][;steps_omitted=N]` to the receipt that settles an
 *     execution that walked there (`FoldedTraceSteps.Render`).
 *   - `AddTrace` appends `held_ms=<n>` to a receipt whose dispatch was parked on the body slot.
 *
 * THE FAILURE THIS FIXES, MEASURED. `chore` was minted on 2026-11-18 by the commit that gave a settlement its chore
 * clause; `steps`/`folded` by the fold commit before it; `held_ms` long before either. Nothing failed. The Host's
 * rules refuse a field they were not told about (`declaredCompletionEvidence`), so on `round73` every one of the 65
 * `succeeded` receipts of the ten world-changing actions was refused - not one admitted at all, the day's purpose
 * `task_unproven` - while she cut 93 weeds. A contract that has no reader for "the producer wrote a field I do not
 * know" does not fail on drift; it fails on the WORK.
 *
 * THE KEYS SAY WHAT EACH FIELD IS, and `ignored` is a decision stated by name rather than a gap: the completion
 * contract reads none of these to decide whether a postcondition held.
 */
export const STARDEW_SETTLEMENT_ENVELOPE_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  /** `chore=<family>`: which chore the finished work consumed. Read by the settlement reader (`fact-brief.ts`), not here. */
  chore: "chore family the settlement's work consumed (FarmhandActionCatalog.ChoreEntry)",
  /** `steps=<n>`: how many body-trace transitions led to the settlement. */
  steps: "body-trace transitions that led to the settlement",
  /** `folded=<reason@evidence|…>`: the walk itself, bounded and folded by the producer. */
  folded: "the folded body-trace walk, `reason@evidence` joined by `|`",
  /** `steps_omitted=<n>`: how much of the walk did not fit the fold's bound. */
  steps_omitted: "folded steps the producer's bound could not carry",
  /** `held_ms=<n>`: how long the dispatch was parked before the body ran it. */
  held_ms: "how long the dispatch was parked on the body slot",
});

/**
 * The receipt's own evidence, with the settlement envelope removed.
 *
 * The row is handed what its handler composed and nothing else: `chore`/`steps`/`folded`/`held_ms` are statements
 * about the settlement, and a row that had to ignore them would be re-deriving the envelope decision 102 times.
 * Byte-exact otherwise - a field the producer wrote is neither re-spelled nor re-ordered, so every rule's own
 * evidence grammar (including the predicates that refuse a duplicate key) still reads the wire's own text.
 */
function withoutSettlementEnvelope(detail: string): string {
  const clauses = detail.split(";");
  const kept = clauses.filter((clause) => {
    const separator = clause.indexOf("=");
    return separator <= 0 || !Object.hasOwn(STARDEW_SETTLEMENT_ENVELOPE_FIELDS, clause.slice(0, separator));
  });
  return kept.length === clauses.length ? detail : kept.join(";");
}

/**
 * THE IDENTITY A FURNITURE WRITE LEAVES STANDING, declared once for the four rows that publish it.
 *
 * ONE PRODUCER COMPOSES IT: `NamePlacedPieceAfterWrite` (`farmhandexecutioncontroller.worldobjectactions.cs`) is
 * interpolated into `place_owned_object` and `remove_placed_item`, and into `rotate_furniture` and
 * `put_item_in_fish_tank` (`farmhandexecutioncontroller.furnituredecorationactions.cs`). A row that listed the field
 * itself was a second copy of that helper's declaration, so teaching one copy did not teach the others: `round92`
 * added it to `remove_placed_item` and the three siblings went on refusing their own real successes (`round93`: one
 * placement and two rotations, `succeeded_receipt_without_its_own_postcondition`). The name is checked against the
 * producer in both directions by `stardew-live-receipt-parity.test.ts`, so a field the helper stops writing fails there
 * instead of being required of nothing.
 */
export const STARDEW_PLACED_PIECE_IDENTITY_FIELDS: readonly string[] = Object.freeze(["placed_target"]);

/**
 * THE IDENTITY A FURNITURE PICKUP LEAVES IN THE PACK, declared once for the row that publishes it.
 *
 * `NameCarriedPieceAfterWrite` writes the two halves as one statement because they are one fact for the next request:
 * `carried_slot` is where the game put the piece, `carried_target` is the placement identity that now exists for it.
 * Measured 2026-11-19 (Turn 130-138): a pickup that named neither left the caller holding the pre-pickup id, and
 * `place_owned_object` refused `place_owned_object_target_changed` four times over 66 seconds.
 */
export const STARDEW_CARRIED_PIECE_IDENTITY_FIELDS: readonly string[] = Object.freeze([
  "carried_slot",
  "carried_target",
]);

/**
 * The fields the row being judged was not told about, for the judgement currently running.
 *
 * A row's `false` folds three facts together: a required field is absent, a field the row never declared is present, or
 * the fields were read and the postcondition does not hold. Only the middle one is PRODUCER drift and only it has
 * something to name, so `declaredCompletionEvidence` records it here and `judgeStardewCompletionEvidence` (the one
 * caller, synchronous, never re-entered by a row) publishes it as `evidence_field_undeclared:<a,b,c>`. Acceptance never
 * reads this: an accepting row leaves it empty and the judge clears it before every row.
 */
let undeclaredEvidenceInJudgement: readonly string[] = [];

/**
 * One completion rule's evidence contract, declared as a SET rather than a key count.
 *
 * `required` ⊆ emitted ⊆ `required ∪ optional`. The count form this replaced
 * (`Object.keys(evidence).length === expectedKeys.length`) made every extra producer field a contract break rather
 * than a producer bug to look at, and it shipped that way twice: `dismiss_modal` appends `text=` whenever the box has
 * text, and the shipping commit's `close_effect=engine_shipping_commit` was not among the accepted values, so both of
 * that action's real successes were unreadable to the Host. A field a producer may publish and a field the rule
 * requires are different statements; only the second belongs in `required`.
 *
 * THE NAME CARRIES A CONSTRAINT, so do not shorten it back to `declaredEvidence`:
 * `tools/check-stardew-postcondition-delta` derives the Host contract population from the rows whose text mentions
 * `CompletionEvidence`, and the short name drops most rows out of that gate while every one of them still reads
 * exactly as before (measured when the population was a switch: 34 contracts under `declaredEvidence`, 95 under
 * this name, key sets identical).
 *
 * AN UNDECLARED FIELD IS RECORDED, NEVER TOLERATED, because a row's `false` cannot say which of its facts refused the
 * receipt. The count form a sibling rule used (`Object.keys(evidence).length === 7`) reported `7 != 14` for
 * `round93`'s real forage pickup, which names no field at all. Here the fields nobody declared are kept for
 * `judgeStardewCompletionEvidence` to publish as `evidence_field_undeclared:<a,b,c>`; acceptance never reads them.
 */
/**
 * The fields `sit_seat`'s full success writes (`postureactions.cs` `ExecuteSitSeat`), and the ones its already-satisfied
 * answer writes. Two shapes because they are two different proofs: a seat was TAKEN (the `seated_before`/`seated_after`
 * pair read around `BeginSitting`, plus direction, tile and location), and a repeat found the body already on that exact
 * piece.
 */
const SEATED_EVIDENCE_KEYS = Object.freeze([
  "target",
  "tile",
  "location",
  "seated_before",
  "seated_after",
  "sitting_direction",
]);
const ALREADY_SEATED_EVIDENCE_KEYS = Object.freeze(["target", "already_seated"]);

/**
 * The accompaniment's two shapes: the walk's own arrival (`player_tile`/`actor_tile`/`requested_tile`/`distance`) and the
 * already-adjacent repeat, which took no step and therefore has no requested tile.
 */
const BESIDE_PLAYER_EVIDENCE_KEYS = Object.freeze([
  "player_tile",
  "actor_tile",
  "requested_tile",
  "requested_player_tile",
  "beside_player_after",
  "distance_now",
  "distance_after",
]);
const ALREADY_BESIDE_EVIDENCE_KEYS = Object.freeze(["player_tile", "actor_tile", "distance_now", "already_beside"]);

/**
 * Everything the accompaniment's producer appends beside those keys, or the controller adds to every walked receipt.
 *
 * <p>
 * READ OFF THE PRODUCER (`farmhandexecutioncontroller.postureactions.cs:437` for the already-beside arm, `:603-616` for the
 * walk): `player_name`, `beside_player_before`, `already_beside`, `stale_reading_accepted_by`, and the approach folding
 * (`steps`, `folded`) that every walked action carries. Naming them here is not a tolerance — each one is a word the
 * producer really writes.
 * </p>
 */
const BESIDE_PLAYER_EXTRA_KEYS = Object.freeze([
  "player_name",
  "beside_player_before",
  "already_beside",
  "stale_reading_accepted_by",
  "steps",
  "folded",
]);

/** A measurement the producer writes as `0.00`, read as the number it is; null when it is not one. */
function distanceEvidenceValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function hasBesidePlayerEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  if (!hasOnlyDeclaredEvidenceFields(evidence, [...BESIDE_PLAYER_EVIDENCE_KEYS, ...BESIDE_PLAYER_EXTRA_KEYS]))
    return false;
  return (
    BESIDE_PLAYER_EVIDENCE_KEYS.every((key) => key in evidence) &&
    hasTileEvidenceValue(evidence.player_tile) &&
    hasTileEvidenceValue(evidence.actor_tile) &&
    hasTileEvidenceValue(evidence.requested_tile) &&
    hasTileEvidenceValue(evidence.requested_player_tile) &&
    // THE POSTCONDITION IS THE LIVE PAIR THE PRODUCER MEASURED: `beside_player_after=true` and both distances are the
    // adjacent one. `distance` was this reader's own older spelling and the producer has written `distance_now`/
    // `distance_after` since the walk started carrying both sides - which is why `multiplayer-loop-8cdbf1bc` refused a
    // receipt whose evidence said `beside_player_after=true;distance_now=1.00;distance_after=1.00`.
    evidence.beside_player_after === "true" &&
    distanceEvidenceValue(evidence.distance_now) === 1 &&
    distanceEvidenceValue(evidence.distance_after) === 1
  );
}

function hasAlreadyBesideEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  if (!hasOnlyDeclaredEvidenceFields(evidence, [...ALREADY_BESIDE_EVIDENCE_KEYS, "stale_reading_accepted_by"]))
    return false;
  return (
    ALREADY_BESIDE_EVIDENCE_KEYS.every((key) => key in evidence) &&
    hasTileEvidenceValue(evidence.player_tile) &&
    hasTileEvidenceValue(evidence.actor_tile) &&
    distanceEvidenceValue(evidence.distance_now) === 1 &&
    evidence.already_beside === "true"
  );
}

function hasSeatedCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  if (!hasOnlyDeclaredEvidenceFields(evidence, [...SEATED_EVIDENCE_KEYS, "stale_reading_accepted_by"])) return false;
  if (!SEATED_EVIDENCE_KEYS.every((key) => key in evidence)) return false;
  const direction = evidence.sitting_direction;
  return (
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    booleanEvidenceValue(evidence.seated_before) &&
    evidence.seated_after === "true" &&
    (direction === "0" || direction === "1" || direction === "2" || direction === "3")
  );
}

function hasAlreadySeatedCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  if (!hasOnlyDeclaredEvidenceFields(evidence, [...ALREADY_SEATED_EVIDENCE_KEYS, "stale_reading_accepted_by"]))
    return false;
  return (
    ALREADY_SEATED_EVIDENCE_KEYS.every((key) => key in evidence) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    evidence.already_seated === "true"
  );
}

function declaredCompletionEvidence(
  detail: string,
  required: readonly string[],
  validate: (evidence: Readonly<Record<string, string>>) => boolean,
  optional: readonly string[] = [],
): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  if (!required.every((key) => key in evidence)) return false;
  const declared = new Set([...required, ...optional]);
  const undeclared = Object.keys(evidence).filter((key) => !declared.has(key));
  if (undeclared.length > 0) {
    undeclaredEvidenceInJudgement = undeclared;
    return false;
  }
  return validate(evidence);
}
/**
 * One rule's key set, checked WITHOUT a count, and an unexpected field recorded by name.
 *
 * Twenty rules carried `Object.keys(evidence).length !== expectedKeys.length || !expectedKeys.every((key) => key in
 * evidence)` inline. The length half says only THAT the receipt carries a field the rule never heard of - never WHICH
 * one - so `round93`'s forage refusal read `7 != 14`, and repairing the producer meant diffing the Mod's handler against
 * the rule's list by hand. The set half is the whole decision; the count is what turned a producer's extra field into an
 * unreadable receipt, and dropping it changes no verdict: `expected ⊆ emitted ⊆ expected` is the same acceptance, minus
 * the length comparison that could never name anything.
 */
function declaresEvidenceKeys(
  evidence: Readonly<Record<string, string>>,
  expected: readonly string[],
  extraDeclared: readonly string[] = [],
): boolean {
  return (
    expected.every((key) => key in evidence) &&
    hasOnlyDeclaredEvidenceFields(evidence, [...expected, ...extraDeclared]) &&
    (!extraDeclared.includes("targetId_source") || hasTargetIdentitySourceEvidence(evidence))
  );
}

/**
 * Whether every field the receipt carries is one this rule declares, and an unexpected field recorded by name.
 *
 * For the rules whose evidence grammar is several SHAPES rather than one key list (`enter_mine`'s three arrivals,
 * `use_mine_ladder`'s two exits): each shape is checked as before, and this states the union those shapes may cover, so
 * a field no shape knows is still refused BY NAME instead of by a key count.
 */
function hasOnlyDeclaredEvidenceFields(
  evidence: Readonly<Record<string, string>>,
  declared: readonly string[],
): boolean {
  const undeclared = Object.keys(evidence).filter((key) => !declared.includes(key));
  if (undeclared.length === 0) return true;
  undeclaredEvidenceInJudgement = undeclared;
  return false;
}

function validSlot(value: string | undefined): boolean {
  const slot = integerEvidenceValue(value);
  return slot !== null && slot <= 36;
}
function decremented(before: string | undefined, after: string | undefined): boolean {
  const left = integerEvidenceValue(before);
  const right = integerEvidenceValue(after);
  return left !== null && right !== null && right === left - 1;
}

/** The exact +1 counterpart of `decremented`, for a transfer's receiving side. */
function incremented(before: string | undefined, after: string | undefined): boolean {
  const left = integerEvidenceValue(before);
  const right = integerEvidenceValue(after);
  return left !== null && right !== null && right === left + 1;
}

function hasNavigationCompletionEvidence(detail: string): boolean {
  // The Mod emits exactly this navigation_completed evidence only from a fresh
  // post-warp coordinator re-read at the destination. It contains only the
  // canonical opaque destination identity and a fresh actual location assertion
  // together with the two Mod postcondition markers; never a route/tile/warp.
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = ["destination", "location", "arrived", "postcondition"];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  return (
    hasOpaqueEvidenceValue(evidence.destination) &&
    hasOpaqueEvidenceValue(evidence.location) &&
    evidence.arrived === "true" &&
    evidence.postcondition === "true"
  );
}

/**
 * The radius a move's postcondition is written in: the engine's own native interaction radius.
 *
 * <para>
 * `NativeInteractionRadius` is 1 (`farmhandexecutioncontroller.movementactions.cs:22`) because that is where the
 * engine gates the ordinary action path (`Game1.checkAction`, `Game1.cs:11509`, `tileWithinRadiusOfPlayer`), so a
 * body one tile away CAN act on the named tile and a body two tiles away cannot - which is the difference this
 * action's postcondition is about.
 * </para>
 */
const NATIVE_INTERACTION_RADIUS = 1;

/** The engine's own reach test (`Utility.tileWithinRadiusOfPlayer`, Utility.cs:4100-4109): Chebyshev over int tiles. */
function tileWithinNativeReach(left: readonly [number, number], right: readonly [number, number]): boolean {
  return (
    Math.abs(left[0] - right[0]) <= NATIVE_INTERACTION_RADIUS &&
    Math.abs(left[1] - right[1]) <= NATIVE_INTERACTION_RADIUS
  );
}

/** The walk's own adjacency (`StardewBodyController.IsArrivalDelta`): exactly one tile on the larger axis. */
function isChebyshevAdjacentTile(left: readonly [number, number], right: readonly [number, number]): boolean {
  return Math.max(Math.abs(left[0] - right[0]), Math.abs(left[1] - right[1])) === NATIVE_INTERACTION_RADIUS;
}

/**
 * `move_to_tile`'s completion: the body can ACT on the tile the caller named.
 *
 * <para>
 * THAT IS THE ACTION'S OWN DECLARED POSTCONDITION, and it is not "the actor stands on that exact tile".
 * `farmhandexecutioncontroller.movementactions.cs:103-137` substitutes a walkable neighbour for a tile the caller
 * meant to touch (a tree, a rock, a chest) and states the postcondition in its own words - "The postcondition of a
 * move is to be able to act on that tile, so the honest walk is the tile beside them" - refusing the substitution
 * with `approach_out_of_reach` the moment the neighbour it chose is outside the native interaction radius. The
 * descriptor names `native_action_postcondition` and the agent-facing contract says the same thing
 * (`game-tools.ts`: "A tile that holds an object ... is approached from a standable neighbouring tile: the receipt
 * then reports target_reached ... and names the requested tile").
 * </para>
 * <para>
 * SO THE RULE READS BOTH ARRIVALS THE MOD MINTS, because the action answers both: the walk's own arrival
 * (`hasWalkArrivalCompletionEvidence`) and the answer a request that was ALREADY satisfied or substituted gets at
 * once (`hasRequestArrivalCompletionEvidence`). Measured round77
 * (`.live-runs/game-ladder/2026-11-19T04-46-54-502Z-multiday_routine`): seven of that run's thirteen
 * `reached=adjacent` successes fell in its second day, and a rule that required `arrival=exact` plus the walk's key
 * set read none of them, so a day of walking that worked proved nothing.
 * </para>
 */
function hasMoveToTileCompletionEvidence(detail: string): boolean {
  return hasWalkArrivalCompletionEvidence(detail) || hasRequestArrivalCompletionEvidence(detail);
}

/**
 * The WALK's own arrival (`StardewBodyController.cs:1097,1134`, which composes `FormatTile` and
 * `FormatStagedMarker`):
 *   tile=<reached>;target=<walked>;arrival=exact|warp_adjacent;path=stardew_native[;staged_approach=true;requested=<asked>]
 *
 * `arrival=exact` is the walk's own `Vector2.DistanceSquared(currentTile, target) <= 0.04`. `arrival=warp_adjacent`
 * is the one other arrival it accepts, and it is ADJACENT by construction: `AllowAdjacentArrival` is set for a
 * target tile that carries a native warp (`movementactions.cs:100-101`) and the walk then settles on a
 * Chebyshev-neighbour of it, so a receipt that printed the value while standing anywhere else would be claiming an
 * arrival no producer makes.
 *
 * A STAGED STEP IS NOT THE REQUESTED TILE, and the receipt says so itself (`fixtures/stardew/RUNBOOK.md` §38.2):
 * whenever the walk heads for a goal it will not reach in one step it appends `staged_approach=true;requested=<asked>`,
 * and that requested tile is kept inside the same native reach the action's postcondition is written in - the same
 * bound the handler refuses `target_out_of_reach` at.
 */
function hasWalkArrivalCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    ["tile", "target", "arrival", "path"],
    (e) => {
      if (e.path !== "stardew_native") return false;
      if (e.staged_approach === "true") {
        const requested = parseCanonicalIntegralTile(e.requested);
        const reached = parseCanonicalIntegralTile(e.tile);
        if (requested === null || reached === null || !tileWithinNativeReach(reached, requested)) return false;
      } else if (e.staged_approach !== undefined) return false;
      if (e.arrival === "exact") {
        const target = parseFormatTile(e.target);
        const tile = parseFormatTile(e.tile);
        return target !== null && tile !== null && canBeSerializedExactArrival(tile, target);
      }
      if (e.arrival !== "warp_adjacent") return false;
      const target = parseCanonicalIntegralTile(e.target);
      const tile = parseCanonicalIntegralTile(e.tile);
      return target !== null && tile !== null && isChebyshevAdjacentTile(tile, target);
    },
    ["staged_approach", "requested"],
  );
}

/**
 * The arrival the request ALREADY HAD when it was admitted (`DescribeMoveArrival`,
 * `farmhandexecutioncontroller.movementactions.cs:56-61,:167-173`):
 *   reached=requested|adjacent;requested=<asked>;actor=<where the body stands>;within_range_of_request=<bool>
 *     [;stood_aside_for=<layer>:<detail>]
 *
 * `reached=requested` is the only spelling that claims the requested tile, so it must BE that tile.
 * `reached=adjacent` is the substituted approach - or the body that stood aside for a character standing on the
 * named tile - and it is admitted only inside the native interaction radius. The receipt publishes the two tiles AND
 * the engine's own answer, and those are ONE fact: `IsWithinRangeOfRequest` asks
 * `Utility.tileWithinRadiusOfPlayer(requested, 1, actor)`, which is Chebyshev over integer tiles. The rule therefore
 * reads the published tile pair and requires the boolean to agree with it, so a receipt whose two spellings disagree
 * is refused instead of believed.
 */
function hasRequestArrivalCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    ["reached", "requested", "actor", "within_range_of_request"],
    (e) => {
      const requested = parseCanonicalIntegralTile(e.requested);
      const actor = parseCanonicalIntegralTile(e.actor);
      if (requested === null || actor === null) return false;
      if (e.within_range_of_request !== "true") return false;
      if (!tileWithinNativeReach(actor, requested)) return false;
      const onTheRequestedTile = actor[0] === requested[0] && actor[1] === requested[1];
      if (e.reached === "requested") return onTheRequestedTile;
      return e.reached === "adjacent" && !onTheRequestedTile;
    },
    ["stood_aside_for"],
  );
}

/**
 * The request producer admits integral [0, 1000] target tiles and serializes
 * them with `:0.##`; preserve that canonical integer spelling in the receipt.
 */
function parseCanonicalIntegralTile(value: string | undefined): readonly [number, number] | null {
  if (value === undefined) return null;
  const match = /^(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/.exec(value);
  if (match === null) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  return x <= 1000 && y <= 1000 ? [x, y] : null;
}

/** Parses exactly the nonnegative canonical output grammar of C# `:0.##`. */
function parseFormatTile(value: string | undefined): readonly [number, number] | null {
  if (value === undefined) return null;
  // `:0.##` omits a zero fractional part and never retains a trailing zero.
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{0,1}[1-9]))?,(0|[1-9][0-9]*)(?:\.([0-9]{0,1}[1-9]))?$/.exec(value);
  if (match === null) return null;
  const x = Number(match[1]) + Number(`0.${match[2] ?? "0"}`);
  const y = Number(match[3]) + Number(`0.${match[4] ?? "0"}`);
  // A successful requested edge tile may round to 1000.2; the exact-arrival
  // relation below imposes the tighter target-relative bound.
  return x <= 1000.2 && y <= 1000.2 ? [x, y] : null;
}

function canBeSerializedExactArrival(tile: readonly [number, number], target: readonly [number, number]): boolean {
  // The producer succeeds when |actual - target|² <= 0.04 (radius 0.2).
  // `:0.##` quantizes each displayed coordinate by at most 0.005, so an
  // emitted coordinate q is possible iff max(|q-target|-0.005, 0) per axis
  // can still lie within that radius. This rejects tiles definitely outside
  // every successful producer value without inventing a looser tolerance.
  const x = Math.max(Math.abs(tile[0] - target[0]) - 0.005, 0);
  const y = Math.max(Math.abs(tile[1] - target[1]) - 0.005, 0);
  return x * x + y * y <= 0.04;
}

/**
 * The receipt-detail keys a `till_soil` success publishes, declared ONCE.
 *
 * The Mod states its own copy in `ToolActionEvidence.TillSoil` and
 * `DeclaredToolSelectionTests.EveryToolActionStillPublishesExactlyTheEvidenceKeysTheHostPins` compares the two, so a
 * key added on one side and not the other fails there rather than in a live run. `charge_requested` and
 * `charge_applied` are separate keys because a charge above the held tool's ceiling is REFUSED rather than clamped:
 * the two being equal is the receipt's own proof that the swing was performed at the charge the caller named.
 * `window`, `tiles_changed` and `changed` describe what the ONE native use actually touched - a measured consequence
 * of the engine's own footprint, never the completion condition.
 */
const TILL_SOIL_EVIDENCE_KEYS = Object.freeze([
  "location",
  "target",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "before",
  "after",
  "charge_requested",
  "charge_applied",
  "window",
  "tiles_changed",
  "changed",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
]);

/**
 * THE FIELD THE PRODUCER WRITES ONLY WHEN IT PUT THE TOOL BACK, declared optional where it is a by-product.
 *
 * <p>
 * `tool_restored` says the selection was put back after the swing. A successful swing leaves the declared tool in hand -
 * the hand is hers, and selecting, swinging and restoring inside one frame is a body the player never sees change tools
 * (`b0d2d714`: `currentTool` was `(T)Axe@0` in all 736 snapshots while 72 receipts named axe, pickaxe and scythe). It is
 * evidence a reader can see, never the rule that made the tile count, so a receipt from a run that restored it and one
 * from a run that kept it are both complete.
 * </p>
 */
const TOOL_RESTORED_EVIDENCE_KEY = Object.freeze(["tool_restored"]);

/**
 * WHICH HALF ANSWERED FOR THE IDENTITY A RECEIPT ACTED ON, when the producer says so.
 *
 * <p>
 * `targetId_source=caller` is a request that named the object and had the live tile compared against it;
 * `targetId_source=resolved_at_execution` is one that named only the tile and had the executor mint the identity. The pair
 * is OPTIONAL for the same reason `reason` is on a pickup: receipts harvested before the field existed still decide their
 * own success, and the value the rule can read is `targetId_kind` - the family the identity belongs to, so a resolved
 * identity is a fact about a tile rather than a hash nobody can check.
 * </p>
 */
function hasTargetIdentitySourceEvidence(evidence: Readonly<Record<string, string>>): boolean {
  const source = evidence.targetId_source;
  if (source === undefined) return true;
  return (
    (source === "caller" || source === "resolved_at_execution") &&
    hasBoundedNonemptyEvidenceValue(evidence.targetId_kind) &&
    evidence.targetId_kind !== "none"
  );
}

/** The two fields that pair with it, declared once for the four tile-addressed terminals. */
const TARGET_IDENTITY_EVIDENCE_KEYS = Object.freeze(["targetId_source", "targetId_kind"]);

/** The fields a synchronous mine exit cannot be missing: the question it answered, the ladder it used, where it landed. */
const MINE_EXIT_SYNCHRONOUS_KEYS = Object.freeze(["from", "question", "response", "ladder", "actual"]);

/** The fields an asynchronous mine exit cannot be missing: the destination the engine's warp chose, and where it landed. */
const MINE_EXIT_ARRIVAL_KEYS = Object.freeze(["expected", "actual", "question", "response"]);

/**
 * The union `use_mine_ladder`'s two exits may name, plus the identity pair.
 *
 * <p>
 * THE PAIR IS DECLARED AND NOT REQUIRED, which is the answer to "would an older receipt still settle?": one produced
 * before the Mod could resolve this action's ladder carries five fields, and `hasTargetIdentitySourceEvidence` accepts an
 * absent pair while judging a present one. There is no migration because there is nothing to migrate - the receipt is a
 * record of a run, and the run it recorded is still a run that left the mine.
 * </p>
 */
const MINE_EXIT_EVIDENCE_KEYS = Object.freeze([
  ...MINE_EXIT_SYNCHRONOUS_KEYS,
  ...MINE_EXIT_ARRIVAL_KEYS,
  ...TARGET_IDENTITY_EVIDENCE_KEYS,
]);

/** Whether every field a shape cannot be missing is present, whatever else the receipt carries. */
function carriesEvidenceFields(evidence: Readonly<Record<string, string>>, required: readonly string[]): boolean {
  return required.every((key) => key in evidence);
}

/** The same declaration for `water_crop`, plus `water_expected_cost` (the engine spends `power + 1` water, not one). */
const WATER_CROP_EVIDENCE_KEYS = Object.freeze([
  "location",
  "target",
  "tile",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "before_watered",
  "after_watered",
  "water_before",
  "water_after",
  "water_consumed",
  "water_expected_cost",
  "charge_requested",
  "charge_applied",
  "window",
  "tiles_changed",
  "changed",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
]);

/**
 * The receipt-detail keys a `sweep_scythe` success publishes, declared ONCE on each end (the Mod's copy is
 * `ToolActionEvidence.SweepScythe`) and compared by
 * `DeclaredToolSelectionTests.EveryToolActionStillPublishesExactlyTheEvidenceKeysTheHostPins`.
 *
 * `arc_tiles`/`arc_sweepable`/`arc_clear` describe the arc the engine's own six rectangles sampled: how many tiles it
 * held, how many carried something a scythe cuts, and how many carried nothing at all. Unlike the charged tools'
 * `window`, that set is not a superset - it is the exact tiles the engine samples - so "already clear" is a measurement
 * here rather than a class the Mod cannot tell apart. `changed` names the tiles that MOVED, each with what stood there
 * before the swing, because after a successful cut the tile is empty and the kind would be unrecoverable. No key claims
 * a hit, a kill or a projectile: six `DoDamage` evaluations are not vanilla's seven.
 */
const SWEEP_SCYTHE_EVIDENCE_KEYS = Object.freeze([
  "location",
  "target",
  "before_occupant",
  "after_occupant",
  "named_moved",
  "arc_tiles",
  "arc_sweepable",
  "arc_clear",
  "changed",
  "tiles_changed",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
]);

/** The tool-charge facts both generated-tool rows publish, read as one shape. */
function hasToolChargeEvidence(evidence: Readonly<Record<string, string>>): boolean {
  const requested = integerEvidenceValue(evidence.charge_requested);
  const applied = integerEvidenceValue(evidence.charge_applied);
  return (
    requested !== null &&
    applied !== null &&
    // `0` is the uncharged tap and covers exactly the named tile; 5 is the top of the engine's ladder
    // (`Tool.tilesAffected`'s last case is `power >= 6`, Tool.cs:1062).
    requested <= 5 &&
    // Refused rather than clamped, so a receipt that says otherwise is reporting a swing the caller did not ask for.
    applied === requested
  );
}

/**
 * The box a charged swing scanned and the tiles it moved, as `x:y|x:y` (or `none`).
 *
 * `tiles_changed` is the count of `changed` and nothing else - the Mod never publishes a number it did not read, so a
 * mismatch here means the receipt was assembled from two different reads.
 */
function hasAreaFootprintEvidence(evidence: Readonly<Record<string, string>>): boolean {
  const box = /^(-?(?:0|[1-9][0-9]*)),(-?(?:0|[1-9][0-9]*)):(-?(?:0|[1-9][0-9]*)),(-?(?:0|[1-9][0-9]*))$/.exec(
    evidence.window ?? "",
  );
  const changed = evidence.changed;
  const tilesChanged = integerEvidenceValue(evidence.tiles_changed);
  if (box === null || changed === undefined || tilesChanged === null) return false;
  const left = Number(box[1]);
  const top = Number(box[2]);
  const right = Number(box[3]);
  const bottom = Number(box[4]);
  // The scanned box is a real box, which is what makes it a superset of the footprint rather than a decorative field.
  if (!(left < right && top < bottom)) return false;
  if (changed === "none") return tilesChanged === 0;
  const tiles = changed.split("|");
  if (tiles.length !== tilesChanged) return false;
  return tiles.every((tile) => {
    const match = /^(-?(?:0|[1-9][0-9]*)):(-?(?:0|[1-9][0-9]*))$/.exec(tile);
    if (match === null) return false;
    const x = Number(match[1]);
    const y = Number(match[2]);
    return x >= left && x <= right && y >= top && y <= bottom;
  });
}

function hasTillSoilCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    TILL_SOIL_EVIDENCE_KEYS,
    (evidence) => {
      return (
        hasBoundedNonemptyEvidenceValue(evidence.location) &&
        evidence.location !== "none" &&
        hasTileEvidenceValue(evidence.target) &&
        hasToolSelectionEvidence(evidence, "hoe") &&
        evidence.before === "none" &&
        evidence.after === "HoeDirt" &&
        hasToolChargeEvidence(evidence) &&
        hasAreaFootprintEvidence(evidence) &&
        hasStaminaConservationEvidence(evidence)
      );
    },
    TOOL_RESTORED_EVIDENCE_KEY,
  );
}

function hasTilledSoilSettlementCompletionEvidence(detail: string, settledBy: string): boolean {
  return declaredCompletionEvidence(
    detail,
    ["location", "target", "before", "settled_by"],
    (evidence) =>
      // A TILE WITHOUT A MAP IS NOT A TILE: `62,18` exists on the Farm and on the Mountain, so the coordinate this
      // family addresses means nothing until the receipt says which map it is on. Every other tile-bearing receipt of
      // `till_soil` writes `location` (`evidence["location"] = specification.Location`); the settlement was the one
      // shape that did not, and `round87b`'s thirty settled tiles were counted as none.
      hasBoundedNonemptyEvidenceValue(evidence.location) &&
      evidence.location !== "none" &&
      // `target` is the TILE, not an opaque id: the seam prints the request's own `x,y` for this family
      // (`$"target={targetX},{targetY};before={DescribeSoilFeature(dirt)}"`, resourcetoolactions.cs:631).
      hasTileEvidenceValue(evidence.target) &&
      // The same engine read twice: `before` is the tile's soil feature and the warrant is the engine field the
      // action's postcondition is graded on, so the two agreeing is the receipt's own proof it read the tile.
      evidence.before === "HoeDirt" &&
      // THE WARRANT IS THE WHOLE CONTENT OF THE CLAIM. Without it the receipt says "there is no swing to make" and
      // nothing says why that is the state the request asked for.
      evidence.settled_by === settledBy,
  );
}

function hasWaterCropCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    WATER_CROP_EVIDENCE_KEYS,
    (evidence) => {
      const before = integerEvidenceValue(evidence.water_before);
      const after = integerEvidenceValue(evidence.water_after);
      const expected = integerEvidenceValue(evidence.water_expected_cost);
      return (
        hasBoundedNonemptyEvidenceValue(evidence.location) &&
        evidence.location !== "none" &&
        hasOpaqueIdEvidenceValue(evidence.target) &&
        hasTileEvidenceValue(evidence.tile) &&
        hasToolSelectionEvidence(evidence, "watering_can") &&
        evidence.before_watered === "false" &&
        evidence.after_watered === "true" &&
        before !== null &&
        after !== null &&
        expected !== null &&
        // THE ENGINE SPENDS WATER BY THE CHARGE, NOT BY THE TILE: `WaterLeft -= power + 1` (WateringCan.cs:189-191), so a
        // charge-4 watering of eighteen tiles spends 5 units, and a bottomless can spends none. The Mod publishes the
        // engine's own cost as `water_expected_cost` (`charge_applied + 1`, or 0 for a bottomless can) and this checks the
        // measured drop against it exactly, rather than accepting a fixed one-unit window that was only ever right for an
        // uncharged tap.
        before - after === expected &&
        evidence.water_consumed === "true" &&
        hasToolChargeEvidence(evidence) &&
        hasAreaFootprintEvidence(evidence) &&
        hasStaminaConservationEvidence(evidence)
      );
    },
    // THE CAN STAYS IN HER HAND WHEN THE TILE TOOK THE WATER (see ExecuteWaterCrop's `finally`): the restore fact is
    // written only on the refused path, so it is accepted as evidence rather than required.
    [...TARGET_IDENTITY_EVIDENCE_KEYS, ...TOOL_RESTORED_EVIDENCE_KEY],
  );
}

/**
 * The arc one scythe swing sampled and the tiles it moved, as `x:y:kind|x:y:kind` (or `none`).
 *
 * The three counts partition the arc, and the changed set is a subset of the tiles that carried something cuttable - so a
 * receipt assembled from two different reads fails here instead of reaching a caller as an area nobody swung at.
 */
function hasScytheSweepArcEvidence(evidence: Readonly<Record<string, string>>): boolean {
  const arcTiles = integerEvidenceValue(evidence.arc_tiles);
  const arcSweepable = integerEvidenceValue(evidence.arc_sweepable);
  const arcClear = integerEvidenceValue(evidence.arc_clear);
  const tilesChanged = integerEvidenceValue(evidence.tiles_changed);
  if (arcTiles === null || arcSweepable === null || arcClear === null || tilesChanged === null) return false;
  // A swing that happened sampled a real arc, and the Mod refuses a request whose NAMED tile carries nothing the scythe
  // clears BEFORE swinging (`sweep_target_not_scythe_work`), so a success reporting either is describing a different swing.
  if (!(arcTiles > 0 && arcSweepable > 0)) return false;
  // The arc's counts partition it: a tile is sweepable, clear, or holding something a scythe does not cut.
  if (arcSweepable + arcClear > arcTiles) return false;
  // `changed` measures tiles the arc sampled and nothing else, and every one of them was sweepable before the swing.
  if (!(tilesChanged > 0) || tilesChanged > arcSweepable) return false;
  const changed = evidence.changed ?? "";
  if (changed === "none") return false;
  const entries = changed.split("|");
  if (entries.length !== tilesChanged) return false;
  return entries.every((entry) => /^-?(?:0|[1-9][0-9]*):-?(?:0|[1-9][0-9]*):[a-z][a-z_]*$/.test(entry));
}

/**
 * `sweep_scythe`'s completion: the tile the caller NAMED moved, and the receipt says how far the swing's arc reached.
 *
 * `hasStardewCompletionEvidence` only reaches a contract for a `succeeded` receipt, so a partial sweep
 * (`scythe_sweep_partial`, `PartiallySucceeded`) never claims completion through this rule.
 */
function hasSweepScytheCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    SWEEP_SCYTHE_EVIDENCE_KEYS,
    (evidence) => {
      return (
        hasBoundedNonemptyEvidenceValue(evidence.location) &&
        evidence.location !== "none" &&
        hasTileEvidenceValue(evidence.target) &&
        hasOpaqueEvidenceValue(evidence.before_occupant) &&
        // THE TILE IS EMPTY AFTER A CUT, and the producer spells empty `none` (`FarmhandForEachHealing.NoOccupant`, the
        // word the classifier itself writes): the opaque reader REFUSES that word, because elsewhere it is the protocol's
        // absent sentinel, so this rule refused every real success by exactly the field its own paragraph above says is
        // empty afterwards - round80's `scythe_sweep_cut` carried `after_occupant=none` and was read as nothing. The two
        // sides are not symmetric: before the swing the named tile must hold something the scythe cuts
        // (`sweep_target_not_scythe_work`), so the before side stays strict.
        isNoneOrOpaqueEvidenceValue(evidence.after_occupant) &&
        // The named tile's own transition is the completion condition, stated as the fact it is: a weed that lost one point
        // of health still reads `weed` on both sides, so the two occupancy words alone cannot carry this claim.
        evidence.named_moved === "true" &&
        hasToolSelectionEvidence(evidence, "scythe") &&
        hasScytheSweepArcEvidence(evidence) &&
        hasStaminaConservationEvidence(evidence)
      );
    },
    TOOL_RESTORED_EVIDENCE_KEY,
  );
}

/**
 * What one evidence detail came to: the fields it names, or the name of the reason it was not read.
 *
 * A REFUSAL IS ALWAYS NAMED, and that is the point of the tag. This reader used to answer a bare `null` for every one
 * of its reasons at once, so a caller could not tell "the producer printed a clause this grammar cannot read" from
 * "the value is longer than the number in this function" - and the second one refused real work. `round84` measured it:
 * ten parsnip seeds were bought in two purchases, `money_before=500` moved to 400 and then to 300, `gained=5` both
 * times, and BOTH receipts were refused as `succeeded_receipt_without_its_own_postcondition` because `clicks` - the
 * click loop's own diagnostic trace, one entry per unit bought - is 731 characters at five units and every value over
 * 512 was dropped on the floor with the whole detail.
 */
export type StardewEvidenceParse =
  | Readonly<{ fields: Readonly<Record<string, string>>; refusal: null }>
  | Readonly<{ fields: null; refusal: string }>;

/** The fields one evidence detail names, or `null` when it names none this grammar can read. */
function evidenceFields(detail: string): Readonly<Record<string, string>> | null {
  return parseStardewEvidenceDetail(detail).fields;
}

/**
 * Parses key/value evidence without accepting a duplicate field, and says which field it refused.
 *
 * NO VALUE HAS A LENGTH BOUND HERE. A receipt's evidence is bounded once, by
 * `MAX_ACTION_RECEIPT_EVIDENCE_LENGTH` - the producer's own number - and a field a rule READS is bounded by the
 * predicate that reads it (`hasOpaqueIdEvidenceValue`'s 128, `hasOpaqueEvidenceValue`'s 256, a tile's 0..1000). A
 * blanket number here was a second and much tighter copy of the first that said nothing about any field: at 512 it held
 * `shop_purchase` to four units, and at any other value it would hold the next list-valued diagnostic to whatever its
 * next length is.
 *
 * Camel-case keys are legal: the frozen pickup_forage contract names its key `targetIdentity`, and a lower-case-only
 * grammar made that evidence unparseable, so the action could never complete. The point of the key check is to reject
 * protocol scalar sentinels and junk, not to forbid capitals.
 */
export function parseStardewEvidenceDetail(detail: string): StardewEvidenceParse {
  const fields: Record<string, string> = {};
  const clauses = detail.split(";");
  for (let position = 0; position < clauses.length; position += 1) {
    const clause = clauses[position] as string;
    const separator = clause.indexOf("=");
    // A clause with no `=`, and one that starts with it, have the same defect and no name to report: the clause's own
    // position is the only identity it has.
    if (separator <= 0) return { fields: null, refusal: `evidence_field_unnamed:${String(position + 1)}` };
    const key = clause.slice(0, separator);
    const value = clause.slice(separator + 1);
    if (value.length === 0) return { fields: null, refusal: `evidence_field_valueless:${key}` };
    if (key in fields) return { fields: null, refusal: `evidence_field_duplicate:${key}` };
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key))
      return { fields: null, refusal: `evidence_field_name_invalid:${key.slice(0, 64)}` };
    fields[key] = value;
  }
  return { fields, refusal: null };
}

// Evidence values are serialized with up to four decimal places; allow rounding plus binary floating-point noise.
const STAMINA_EVIDENCE_EPSILON = 0.011;

/**
 * Family-level embodied conservation: every tool action mutation has two halves
 * (world + agent stamina). A succeeded receipt must prove the stamina half
 * closes the loop: before/after/delta/expected all present, delta consistent
 * with before→after, and the actual spend equals the native formula so a
 * power/formula drift (e.g. power=0 feeding stamina back) is caught here.
 */
function hasStaminaConservationEvidence(evidence: Readonly<Record<string, string>>): boolean {
  const staminaBefore = finiteEvidenceValue(evidence.stamina_before);
  const staminaAfter = finiteEvidenceValue(evidence.stamina_after);
  const staminaDelta = finiteEvidenceValue(evidence.stamina_delta);
  const expectedStaminaCost = finiteEvidenceValue(evidence.expected_stamina_cost);
  return (
    staminaBefore !== null &&
    staminaAfter !== null &&
    staminaDelta !== null &&
    expectedStaminaCost !== null &&
    Math.abs(staminaAfter - staminaBefore - staminaDelta) <= 0.001 &&
    Math.abs(-staminaDelta - expectedStaminaCost) <= STAMINA_EVIDENCE_EPSILON &&
    staminaDelta <= 0 &&
    expectedStaminaCost >= 0
  );
}

function hasDigArtifactSpotCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "result_target",
    "tile",
    "tool",
    "slot",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "qualified_item_id",
    "source_present_before",
    "source_present_after",
    "hoedirt_present_before",
    "hoedirt_present_after",
    "source_removed",
    "tool_selected",
    "tool_before",
    "slot_before",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const slot = integerEvidenceValue(evidence.slot);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasOpaqueIdEvidenceValue(evidence.result_target) &&
    hasTileEvidenceValue(evidence.tile) &&
    evidence.tool === "hoe" &&
    hasToolSelectionEvidence(evidence, "hoe") &&
    slot !== null &&
    slot >= 0 &&
    slot <= 36 &&
    hasStaminaConservationEvidence(evidence) &&
    // Mirror the Mod's native predicate exactly: the diggable category is the two
    // ids `Object.cs:1310` routes through the single `t is Hoe` branch, not any id.
    // Accepting every id here would also admit a non-diggable item such as
    // `(O)388` (Wood).
    (evidence.qualified_item_id === "(O)590" || evidence.qualified_item_id === "(O)SeedSpot") &&
    evidence.source_present_before === "true" &&
    evidence.source_present_after === "false" &&
    evidence.hoedirt_present_before === "false" &&
    evidence.hoedirt_present_after === "true" &&
    evidence.source_removed === "true"
  );
}

function hasRefillWateringCanCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "target",
    "slot",
    "can",
    "water_before",
    "water_after",
    "water_max",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "tool_selected",
    "tool_before",
    "slot_before",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const before = integerEvidenceValue(evidence.water_before);
  const after = integerEvidenceValue(evidence.water_after);
  const max = integerEvidenceValue(evidence.water_max);
  return (
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasOpaqueEvidenceValue(evidence.can) &&
    validSlot(evidence.slot) &&
    hasToolSelectionEvidence(evidence, "watering_can") &&
    before !== null &&
    after !== null &&
    max !== null &&
    before < max &&
    after === max &&
    hasStaminaConservationEvidence(evidence)
  );
}

/**
 * The receipt-detail keys `break_rock`'s ONE swing publishes, declared once for both of its succeeded terminals.
 *
 * The Mod states its own copy in `ToolActionEvidence.BreakRockSource`, and
 * `DeclaredToolSelectionTests.EveryToolActionStillPublishesExactlyTheEvidenceKeysTheHostPins` compares the two.
 */
const BREAK_ROCK_SOURCE_EVIDENCE_KEYS = Object.freeze([
  "target",
  "tool",
  "tool_selected",
  "slot",
  "tool_before",
  "slot_before",
  "qualified_item_id",
  "durability_before",
  "durability_after",
  "removed",
  "stamina_before",
  "stamina_after",
  "stamina_delta",
  "expected_stamina_cost",
]);

/**
 * The one swing `break_rock` performs, read once for both of its succeeded terminals - and the durability it started
 * from, because that number is what decides whether the rock left the layer.
 *
 * `null` when the detail is not this action's swing at all, so neither reading below can mistake another action's
 * receipt for one of these.
 */
function readBreakRockSourceSwing(
  detail: string,
): Readonly<{ evidence: Readonly<Record<string, string>>; durabilityBefore: number }> | null {
  const evidence = evidenceFields(detail);
  if (evidence === null) return null;
  // THE PICKAXE STAYS IN HER HAND WHEN THE ROCK WENT (see ExecuteBreakRock's `finally`): the restore fact is written
  // only on the refused path, so it is declared extra evidence rather than required.
  if (!declaresEvidenceKeys(evidence, BREAK_ROCK_SOURCE_EVIDENCE_KEYS, TOOL_RESTORED_EVIDENCE_KEY)) return null;
  const durabilityBefore = integerEvidenceValue(evidence.durability_before);
  if (
    !hasOpaqueIdEvidenceValue(evidence.target) ||
    evidence.tool !== "pickaxe" ||
    !hasToolSelectionEvidence(evidence, "pickaxe") ||
    // The rock the swing landed on is the NATIVE breakable-stone category
    // (`Category == -999 && Name == "Stone"`, Object.cs:6082), not `(O)2`: the mine's ore
    // nodes are 751/290/764/765/95 and the mountain's are 668/670/75/76/77, and all of
    // them are that category. Pinning one id refused every real rock that was not the
    // plain farm stone.
    !hasBoundedNonemptyEvidenceValue(evidence.qualified_item_id) ||
    durabilityBefore === null ||
    durabilityBefore < 1 ||
    !hasStaminaConservationEvidence(evidence)
  )
    return null;
  return { evidence, durabilityBefore };
}

function hasBreakRockSourceCompletionEvidence(detail: string): boolean {
  const swing = readBreakRockSourceSwing(detail);
  // SOURCE TRANSFORMATION, not "the swing landed": the rock must have LEFT the layer. A swing that only lowers
  // durability is a real, succeeded dispatch - the Mod reports it as `rock_source_damaged` - but this rule is the
  // completion boundary, so it asks the same question the tree rule asks (`stump_after === "true"`). What
  // durability_before may be is the rock's whole population (1-25), no longer just the one-swing value 1.
  return swing !== null && swing.evidence.durability_after === "removed" && swing.evidence.removed === "true";
}

/**
 * `rock_source_damaged`: the swing LANDED and the stone is still standing.
 *
 * <para>
 * This is the producer's own second arm, not a contract opinion: `resourcetoolactions.cs:AnswerRockSource` grades one dispatch
 * with `RockSourceSwing.MadeProgress(before, after)` and then names it
 * `removed ? "rock_source_broken" : "rock_source_damaged"`, because one `Pickaxe.DoFunction` only subtracts
 * `upgradeLevel + 1 + additionalPower` from `MinutesUntilReady` and returns early while the remainder is positive
 * (Pickaxe.cs:139-146). A mine node that takes two hits is therefore two dispatches and one stone.
 * </para>
 * <para>
 * WHAT IT READS IS THE WARRANT THAT REFUSES IT: `removed=false` beside a durability that went DOWN. That pair says
 * the swing happened (so the receipt is evidence) AND that `break_rock`'s declared postcondition - `Finishes` over
 * `rockSourceTargets` - is not reached. It is deliberately NOT a completion: reading it as one would let "something
 * was broken" be satisfied by a stone nobody broke, which is the fact `world-state-target-freshness.test.ts` pins
 * ("a stone that was only DAMAGED is still standing").
 * </para>
 * <para>
 * It is a reading rather than a silence because the two are different facts. Measured `round90` (a mine delve): four
 * of these came back `state: succeeded` and `tools/lib/task-purpose.mjs` filed all four as
 * `succeeded_receipt_without_its_own_postcondition` - a false accusation of the contract, for receipts that named
 * exactly why they were not the end of the work.
 * </para>
 */
function hasBreakRockSourceDamageEvidence(detail: string): boolean {
  const swing = readBreakRockSourceSwing(detail);
  if (swing === null || swing.evidence.removed !== "false") return false;
  const durabilityAfter = integerEvidenceValue(swing.evidence.durability_after);
  return durabilityAfter !== null && durabilityAfter < swing.durabilityBefore;
}

/**
 * The shape the `consumes` settlements mint when the target's row has left the world:
 * `target;named_tile;tile=none;settled_by`.
 *
 * ONE SHAPE, TWO FAMILIES. `AnswerRockSource` and `AnswerWeed` (`resourcetoolactions.cs:AnswerRockSource`, `resourcetoolactions.cs:AnswerWeed`) print
 * the same four clauses and differ only in the family their own declaration names, which is why the family is the
 * argument rather than a second predicate. `target` is the OPAQUE ID the request carried and not a tile: these families
 * are addressed by identity, so the settlement has to name the identity it found gone, and `named_tile` is the tile that
 * identity stood on.
 *
 * THE KEY LIST IS THE PRIMITIVES' (`GONE_SOURCE_SETTLEMENT_KEYS`), because the tree rows' gone limb reads exactly the same
 * four clauses - one declaration, two families, no second copy for a seam gate to find.
 */
function hasGoneSourceSettlementCompletionEvidence(detail: string, settledBy: string): boolean {
  return declaredCompletionEvidence(
    detail,
    GONE_SOURCE_SETTLEMENT_KEYS,
    (evidence) =>
      hasOpaqueIdEvidenceValue(evidence.target) &&
      hasTileEvidenceValue(evidence.named_tile) &&
      // The tile holds NOTHING. A different occupant under the same address is `*_target_changed` and never reaches
      // this row, so `none` here is the absence the warrant is about.
      evidence.tile === "none" &&
      // THE WARRANT IS THE WHOLE CONTENT OF THE CLAIM. Without it the receipt says nothing stands there and nothing says
      // the request's own success is what took it away.
      evidence.settled_by === settledBy,
  );
}

function hasBreakResourceClumpCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "parent",
    "required_upgrade",
    "tool",
    "tool_selected",
    "slot",
    "tool_before",
    "slot_before",
    "health_before",
    "health_after",
    "swings",
    "clump_removed",
    "drop_observed",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const tool = evidence.tool;
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    integerEvidenceValue(evidence.parent) !== null &&
    integerEvidenceValue(evidence.required_upgrade) !== null &&
    // The family is the CLUMP's own answer (ResourceClump.performToolAction branches per parentSheetIndex), so the
    // selection must be the tool the target demanded - not one the caller named.
    (tool === "axe" || tool === "pickaxe") &&
    hasToolSelectionEvidence(evidence, tool) &&
    integerEvidenceValue(evidence.swings) !== null &&
    (integerEvidenceValue(evidence.swings) ?? 0) >= 1 &&
    finiteEvidenceValue(evidence.health_before) !== null &&
    finiteEvidenceValue(evidence.health_after) !== null &&
    evidence.clump_removed === "true" &&
    evidence.drop_observed === "true" &&
    hasStaminaConservationEvidence(evidence)
  );
}

function hasClearHoeDirtCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "tool",
    "slot",
    "crop_before",
    "hoedirt_present_before",
    "hoedirt_present_after",
    "removed",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "tool_selected",
    "tool_before",
    "slot_before",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const slot = integerEvidenceValue(evidence.slot);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    evidence.tool === "pickaxe" &&
    hasToolSelectionEvidence(evidence, "pickaxe") &&
    slot !== null &&
    slot >= 0 &&
    slot <= 36 &&
    evidence.crop_before === "false" &&
    evidence.hoedirt_present_before === "true" &&
    evidence.hoedirt_present_after === "false" &&
    evidence.removed === "true" &&
    hasStaminaConservationEvidence(evidence)
  );
}

function hasWoodFenceCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "source",
    "location",
    "x",
    "y",
    "target",
    "item",
    "slot",
    "named_slot",
    "source_empty_before",
    "is_fence",
    "is_gate",
    "health",
    "max_health",
    "inventory_before",
    "inventory_after",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const x = integerEvidenceValue(evidence.x);
  const y = integerEvidenceValue(evidence.y);
  const slot = integerEvidenceValue(evidence.slot);
  const health = finiteEvidenceValue(evidence.health);
  const maxHealth = finiteEvidenceValue(evidence.max_health);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    evidence.source === "(O)322" &&
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    x !== null &&
    x <= 1000 &&
    y !== null &&
    y <= 1000 &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    evidence.item === "(O)322" &&
    slot !== null &&
    slot <= 36 &&
    validSlot(evidence.named_slot) &&
    evidence.source_empty_before === "true" &&
    evidence.is_fence === "true" &&
    evidence.is_gate === "false" &&
    health !== null &&
    health > 0 &&
    maxHealth !== null &&
    maxHealth >= health &&
    before === 1 &&
    after === 0
  );
}

function hasBaitCrabPotCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "source",
    "location",
    "x",
    "y",
    "target",
    "pot",
    "slot",
    "named_slot",
    "owner",
    "bait_before",
    "bait_after",
    "inventory_before",
    "inventory_after",
    "actionable",
    "active_execution",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const x = integerEvidenceValue(evidence.x);
  const y = integerEvidenceValue(evidence.y);
  const slot = integerEvidenceValue(evidence.slot);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    evidence.source === "(O)685" &&
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    evidence.location !== "none" &&
    x !== null &&
    x <= 1000 &&
    y !== null &&
    y <= 1000 &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    evidence.pot === "(O)710" &&
    slot !== null &&
    slot <= 36 &&
    validSlot(evidence.named_slot) &&
    hasDecimalOwnerIdEvidenceValue(evidence.owner) &&
    evidence.bait_before === "none" &&
    evidence.bait_after === "(O)685" &&
    before === 1 &&
    after === 0 &&
    evidence.actionable === "true" &&
    evidence.active_execution === "null"
  );
}

/**
 * `stump_cleared`: the felled phase of the tree row, cleared by the axe.
 *
 * The evidence is the shape `ClearFelledTreeStump` mints (`farmhandexecutioncontroller.resourcetoolactions.cs`): the
 * durability pair, how many native hits the stump took, whether it left the terrain layer, and the stamina the same
 * swings spent, plus the selection suffix that says which axe was chosen and restored.
 */
function hasClearFelledStumpCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "target",
      "type",
      "tree",
      "tool",
      "tool_level",
      "health_before",
      "health_after",
      "swings",
      "stump_removed",
      "stamina_before",
      "stamina_after",
      "stamina_delta",
      "expected_stamina_cost",
      "tool_selected",
      "slot",
      "tool_before",
      "slot_before",
      "tool_restored",
    ],
    (e) =>
      hasOpaqueIdEvidenceValue(e.target) &&
      e.type === "tree_stump" &&
      hasOpaqueEvidenceValue(e.tree) &&
      e.tool === "axe" &&
      hasToolSelectionEvidence(e, "axe") &&
      integerEvidenceValue(e.tool_level) !== null &&
      finiteEvidenceValue(e.health_before) !== null &&
      hasBoundedNonemptyEvidenceValue(e.health_after) &&
      positiveIntegerEvidence(e.swings) !== null &&
      e.stump_removed === "true" &&
      hasStaminaConservationEvidence(e),
  );
}

function hasChopTreeSourceCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "target",
    "tool",
    "slot",
    "tree",
    "health_before",
    "health_after",
    "stump_before",
    "stump_after",
    "source_transformed",
    "swings",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
    "tool_selected",
    "tool_before",
    "slot_before",
    "tool_restored",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  // The action fells the tree inside ONE request now, so `health_before` is whatever durability the live tree carried
  // (ten for a mature tree, not the fixture's one) and `swings` is the number of native hits that took it to the
  // engine's felled state (`stump = true; health = 5f`, Tree.cs:1489-1497). The completion boundary is still the world:
  // the tree LEFT its standing state, and the receipt names the health pair and the swing count that did it.
  const healthBefore = finiteEvidenceValue(evidence.health_before);
  const swings = integerEvidenceValue(evidence.swings);
  return (
    hasOpaqueIdEvidenceValue(evidence.target) &&
    evidence.tool === "axe" &&
    validSlot(evidence.slot) &&
    hasToolSelectionEvidence(evidence, "axe") &&
    hasBoundedNonemptyEvidenceValue(evidence.tree) &&
    healthBefore !== null &&
    healthBefore > 0 &&
    evidence.health_after === "5" &&
    evidence.stump_before === "false" &&
    evidence.stump_after === "true" &&
    evidence.source_transformed === "true" &&
    swings !== null &&
    swings >= 1 &&
    hasStaminaConservationEvidence(evidence)
  );
}

function hasDoorTransitionCompletionEvidence(detail: string): boolean {
  // An ordinary warp/enter_exit emits exactly {expected, actual}: the ride's own
  // objective identity belongs to `ride_minecart`, whose terminal is separate.
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = ["expected", "actual"];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  return warpPostconditionHolds(evidence);
}

function hasMinecartRideCompletionEvidence(detail: string): boolean {
  // A minecart ride ends in the same Warped postcondition, but the ride has to
  // name which published objective it actually rode: the coordinate pair alone
  // cannot distinguish two destinations on one station tile.
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = ["expected", "actual", "network", "destination"];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  if (!hasBoundedNonemptyEvidenceValue(evidence.network)) return false;
  if (!hasBoundedNonemptyEvidenceValue(evidence.destination)) return false;
  return warpPostconditionHolds(evidence);
}

/** The Warped postcondition `enter_exit` and `ride_minecart` share. */
function warpPostconditionHolds(evidence: Readonly<Record<string, string>>): boolean {
  const expected = parseWarpDestination(evidence.expected);
  const actual = parseWarpDestination(evidence.actual);
  return (
    expected !== null &&
    actual !== null &&
    actual.location === expected.location &&
    actual.x === expected.x &&
    actual.y === expected.y
  );
}

/**
 * Parses the producer's `location:x,y` destination grammar. The location is
 * greedy up to the final colon so native names that themselves contain a
 * colon still round-trip; the trailing coordinates are canonical integers.
 */
function parseWarpDestination(value: string | undefined): { location: string; x: number; y: number } | null {
  if (value === undefined) return null;
  const match = /^(.*):(0|[1-9][0-9]*),(0|[1-9][0-9]*)$/.exec(value);
  if (match === null) return null;
  const location = match[1];
  const x = Number(match[2]);
  const y = Number(match[3]);
  if (!hasBoundedNonemptyEvidenceValue(location) || x > 1000 || y > 1000) return null;
  return { location, x, y };
}

/**
 * `pickup_forage`'s ONE succeeded shape, key for key (`farmhandexecutioncontroller.gatheringactions.cs`,
 * `ForagePickupPostcondition.Describe`).
 *
 * EVERY KEY IS DECLARED, AND THAT IS NOT THE SAME AS EVERY KEY BEING REQUIRED TO DECIDE. `container`,
 * `action_handled`, `blocked_by`, `spawned`, `object_type`, `settle` and `read` are the producer's own account of the
 * click: which collection the object came from, whether the engine handled it, which gate refused it, and WHEN the
 * before/after pair was read (`read=after_the_settle;settle=game1.try_to_check_at` is the answer to "was this a race").
 * They are declared so a real success is READABLE; the verdict is the four world facts below.
 *
 * THE COUNT FORM THAT REFUSED THIS ACTION'S OWN SUCCESS IS GONE. It compared `Object.keys(evidence).length` to a
 * seven-key list, so `round93`'s real pickup - seven keys this rule reads plus those seven diagnostics - came back
 * `7 != 14` with no field named, and the day's `forageTargets` chore proved nothing. The set lives in
 * `declaredCompletionEvidence` now, which names the fields it was not told about instead of counting them.
 */
function hasPickupForageCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "location",
      "targetIdentity",
      "tile",
      "item",
      "container",
      "action_handled",
      "blocked_by",
      "spawned",
      "object_type",
      "removed",
      "inventory_before",
      "inventory_after",
      "settle",
      "read",
    ],
    (evidence) => {
      const before = integerEvidenceValue(evidence.inventory_before);
      const after = integerEvidenceValue(evidence.inventory_after);
      return (
        hasBoundedNonemptyEvidenceValue(evidence.location) &&
        hasOpaqueIdEvidenceValue(evidence.targetIdentity) &&
        hasTileEvidenceValue(evidence.tile) &&
        hasOpaqueEvidenceValue(evidence.item) &&
        evidence.removed === "true" &&
        before !== null &&
        after !== null &&
        after === before + 1 &&
        hasTargetIdentitySourceEvidence(evidence)
      );
    },
    TARGET_IDENTITY_EVIDENCE_KEYS,
  );
}
function hasPickupItemCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "item",
    "stack",
    "native_auto_collect",
    "chunk_removed",
    "inventory_before",
    "inventory_after",
  ];
  // `reason` is the ONE optional key, and it exists only to explain `chunk_removed=false`.
  if (!expectedKeys.every((key) => key in evidence)) return false;
  // `object_consumed`/`object_after` are the movement the drop itself went through: the published stack is `stack`, so
  // the pair states how much of THAT stack left and how much of it is left, and neither number is the pack's delta (the
  // magnet also collects chunks of the same item this request never named). They are declared here so a receipt that
  // carries them is readable, and checked when they are present - a pair that disagrees with `stack` is refused rather
  // than ignored. A receipt recorded before they existed still decides its own success, which is the same footing
  // `reason` has: the verdict is the world facts below.
  if (
    !hasOnlyDeclaredEvidenceFields(evidence, [
      ...expectedKeys,
      "reason",
      "object_consumed",
      "object_after",
      ...TARGET_IDENTITY_EVIDENCE_KEYS,
    ])
  )
    return false;
  const stack = integerEvidenceValue(evidence.stack);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    hasOpaqueEvidenceValue(evidence.item) &&
    stack !== null &&
    stack >= 1 &&
    evidence.native_auto_collect === "true" &&
    chunkRemovalAccountedFor(evidence) &&
    pickupMovementAccountedFor(evidence, stack) &&
    before !== null &&
    after !== null &&
    after >= before + stack
  );
}

/**
 * Whether the receipt's movement pair agrees with the stack the request published, or says nothing.
 *
 * `object_consumed` is how much of the PUBLISHED stack left the ground and `object_after` is what is left of that
 * identity (`0` when the location no longer holds one, `none` when this pass cannot say). The identity
 * `stack - object_consumed = object_after` is therefore checkable exactly where `object_after` is a number, and a pair
 * that claims a consumption larger than the stack, a negative count, or a remainder the subtraction does not reach is a
 * statement the receipt cannot be trusted to make.
 */
function pickupMovementAccountedFor(evidence: Readonly<Record<string, string>>, stack: number): boolean {
  const consumedText = evidence.object_consumed;
  const remainderText = evidence.object_after;
  if (consumedText === undefined && remainderText === undefined) return true;
  if (consumedText === undefined || remainderText === undefined) return false;
  const consumed = integerEvidenceValue(consumedText);
  if (consumed === null || consumed < 0 || consumed > stack) return false;
  if (remainderText === "none") return true;
  const remainder = integerEvidenceValue(remainderText);
  return remainder !== null && stack - consumed === remainder;
}

/**
 * Whether the receipt's `chunk_removed` says what the Mod OBSERVED about the whole location.
 *
 * The ground and the backpack are two different authorities: the inventory delta proves the pickup, and the location
 * proves the removal. This validator used to require `chunk_removed=true` outright, which forced the Mod to state a
 * removal it had just disproved whenever the engine's cleanup left a chunk of the same identity on the ground
 * (measured 2026-10-25: `inventory_before=8;inventory_after=9` with the debris still present). A removal therefore
 * needs no excuse, and a surviving chunk must name itself with `reason=chunk_still_present`.
 */
function chunkRemovalAccountedFor(evidence: Readonly<Record<string, string>>): boolean {
  if (evidence.chunk_removed === "true") return !("reason" in evidence);
  return evidence.chunk_removed === "false" && evidence.reason === "chunk_still_present";
}

/**
 * The pack's quality census as the harvest handler spells it (`{quality}:{stacks}`, joined by `,`), or `none` for a
 * pack that holds none of the item. A census that cannot be read is `null` - the same refusal `evidenceFields`
 * gives a field, because a measurement nobody can parse is not a measurement.
 */
function parseQualityCensus(value: string | undefined): ReadonlyMap<number, number> | null {
  if (value === undefined) return null;
  if (value === "none") return new Map();
  const census = new Map<number, number>();
  for (const pair of value.split(",")) {
    const [qualityText, countText, ...rest] = pair.split(":");
    const quality = integerEvidenceValue(qualityText);
    const count = integerEvidenceValue(countText);
    if (rest.length > 0 || quality === null || count === null || quality < 0 || count < 0) return null;
    if (census.has(quality)) return null;
    census.set(quality, count);
  }
  return census;
}

/**
 * What the census gained between the two readings: the stacks added and the qualities that rose, sorted the way the
 * handler sorts them. `null` when the after-census is smaller anywhere, which no harvest of this item can cause.
 */
function qualityCensusGain(
  before: ReadonlyMap<number, number>,
  after: ReadonlyMap<number, number>,
): Readonly<{ total: number; qualities: readonly number[] }> | null {
  let total = 0;
  const qualities: number[] = [];
  for (const [quality, count] of after) {
    const held = before.get(quality) ?? 0;
    if (count < held) return null;
    total += count - held;
    if (count > held) qualities.push(quality);
  }
  for (const quality of before.keys()) if (!after.has(quality)) return null;
  return { total, qualities: qualities.sort((left, right) => left - right) };
}

function hasHarvestCropCompletionEvidence(detail: string): boolean {
  // THE PACK'S QUALITY CENSUS IS PART OF THE POSTCONDITION, not a diagnostic. `CountQualities`
  // (`farmhandexecutioncontroller.farmingconstructionactions.cs:257`) counts the stacks of THIS item id in the pack by
  // quality, before and after the native harvest, so the pair is the same measurement `inventory_before`/`after`
  // takes - and `harvest_quality` names which qualities the harvest actually added. Declared here because the handler
  // has written all three since the harvest path was measured, while this rule still demanded exactly seventeen keys:
  // on `round73` every real `crop_harvested` was refused as "twenty fields, not seventeen", which is the same drift the
  // settlement envelope caused, one action down.
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "crop",
    "item",
    "native_path_return",
    "native_accepted",
    "regrows",
    "phase_before",
    "phase_after",
    "day_of_phase_before",
    "day_of_phase_after",
    "regrow_advanced",
    "inventory_before",
    "inventory_after",
    "inventory_gained",
    "crop_present_after",
    "harvest_quality",
    "quality_counts_before",
    "quality_counts_after",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys, TARGET_IDENTITY_EVIDENCE_KEYS)) return false;
  const phaseBefore = integerEvidenceValue(evidence.phase_before);
  const dayOfPhaseBefore = signedIntegerEvidenceValue(evidence.day_of_phase_before);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  const censusBefore = parseQualityCensus(evidence.quality_counts_before);
  const censusAfter = parseQualityCensus(evidence.quality_counts_after);
  if (censusBefore === null || censusAfter === null) return false;
  if (
    !(
      hasBoundedNonemptyEvidenceValue(evidence.location) &&
      hasOpaqueIdEvidenceValue(evidence.target) &&
      hasTileEvidenceValue(evidence.tile) &&
      hasOpaqueEvidenceValue(evidence.crop) &&
      hasOpaqueEvidenceValue(evidence.item)
    ) ||
    evidence.native_accepted !== "true" ||
    evidence.inventory_gained !== "true" ||
    !hasTargetIdentitySourceEvidence(evidence) ||
    before === null ||
    after === null ||
    after <= before ||
    phaseBefore === null ||
    dayOfPhaseBefore === null
  )
    return false;
  // THE CENSUS AND THE PACK ARE THE SAME MEASUREMENT. Both count the stacks of this item id the player holds, so the
  // census delta must equal the inventory delta, and `harvest_quality` must name exactly the qualities that rose -
  // a harvest that reported a quality it did not add, or added stacks it did not count, is a reading that disagrees
  // with itself.
  const gain = qualityCensusGain(censusBefore, censusAfter);
  if (gain === null || gain.total !== after - before || gain.qualities.join(",") !== evidence.harvest_quality)
    return false;
  if (evidence.regrows === "true") {
    // A regrowing harvest keeps the crop and advances its phase/day; the
    // native path return is deliberately unconstrained because the producer
    // documents that a successful regrow harvest normally falls through.
    const phaseAfter = integerEvidenceValue(evidence.phase_after);
    const dayOfPhaseAfter = signedIntegerEvidenceValue(evidence.day_of_phase_after);
    return (
      evidence.crop_present_after === "true" &&
      evidence.regrow_advanced === "true" &&
      phaseAfter !== null &&
      phaseAfter >= phaseBefore &&
      dayOfPhaseAfter !== null &&
      dayOfPhaseAfter > dayOfPhaseBefore
    );
  }
  if (evidence.regrows === "false") {
    // A non-regrowing harvest destroys the crop through the native path.
    return (
      evidence.crop_present_after === "false" &&
      evidence.phase_after === "none" &&
      evidence.day_of_phase_after === "none" &&
      evidence.native_path_return === "true"
    );
  }
  return false;
}

function hasFertilizeTileCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "item",
    "slot",
    "named_slot",
    "fertilizer_before",
    "fertilizer_after",
    "inventory_before",
    "inventory_after",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    hasOpaqueEvidenceValue(evidence.item) &&
    validSlot(evidence.slot) &&
    validSlot(evidence.named_slot) &&
    isNoneOrOpaqueEvidenceValue(evidence.fertilizer_before) &&
    evidence.fertilizer_after === evidence.item &&
    before !== null &&
    after !== null &&
    after === before - 1
  );
}

function hasPlaceCrabPotCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "source",
    "location",
    "x",
    "y",
    "target",
    "item",
    "slot",
    "named_slot",
    "source_empty_before",
    "is_crab_pot",
    "owner",
    "offset_x",
    "offset_y",
    "overlay_tiles",
    "inventory_before",
    "inventory_after",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const x = integerEvidenceValue(evidence.x);
  const y = integerEvidenceValue(evidence.y);
  const slot = integerEvidenceValue(evidence.slot);
  const offsetX = finiteEvidenceValue(evidence.offset_x);
  const offsetY = finiteEvidenceValue(evidence.offset_y);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    evidence.source === "(O)710" &&
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    x !== null &&
    x <= 1000 &&
    y !== null &&
    y <= 1000 &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    evidence.item === "(O)710" &&
    slot !== null &&
    slot <= 36 &&
    validSlot(evidence.named_slot) &&
    evidence.source_empty_before === "true" &&
    evidence.is_crab_pot === "true" &&
    hasDecimalOwnerIdEvidenceValue(evidence.owner) &&
    offsetX !== null &&
    offsetY !== null &&
    hasCrabPotOverlayEvidence(evidence.overlay_tiles) &&
    before !== null &&
    after !== null &&
    after === before - 1
  );
}

/**
 * The producer joins only count>0 overlay tiles as `x,y:count|...`; the
 * shared evidence grammar rejects empty values, so a completed receipt must
 * carry at least one overlay tile.
 */
function hasCrabPotOverlayEvidence(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value === "none") return true;
  return /^(?:0|[1-9][0-9]*),(?:0|[1-9][0-9]*):[1-9][0-9]*(?:\|(?:0|[1-9][0-9]*),(?:0|[1-9][0-9]*):[1-9][0-9]*)*$/.test(
    value,
  );
}

function hasMachineInspectCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "machine",
    "ready_for_harvest",
    "minutes_until_ready",
    "held",
    "last_input",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys, TARGET_IDENTITY_EVIDENCE_KEYS)) return false;
  const minutes = signedIntegerEvidenceValue(evidence.minutes_until_ready);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    hasOpaqueEvidenceValue(evidence.machine) &&
    (evidence.ready_for_harvest === "true" || evidence.ready_for_harvest === "false") &&
    minutes !== null &&
    isNoneOrOpaqueEvidenceValue(evidence.held) &&
    isNoneOrOpaqueEvidenceValue(evidence.last_input)
  );
}

/**
 * A machine load is proved by what the MACHINE did with the input, not by which machine it was: the game's own
 * `Data/Machines` rows decide both the accepted input and the consumption count, so pinning a Keg and five coffee beans
 * here would only re-state one row of that table and refuse every other machine the Mod loaded.
 *
 * The equalities the pin used to encode are kept as INVARIANTS: the item consumed and the item the machine recorded are
 * the same item, the stack difference is exactly the count the machine's data declared, something is held afterwards,
 * the observed processing window equals the window the Mod derived from the same data, and readiness agrees with that
 * window (Object.OutputMachine sets `readyForHarvest` exactly when the window is zero, Object.cs:2581-2585).
 */
function hasMachineLoadCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "machine",
    "slot",
    "named_slot",
    "input",
    "input_stack_before",
    "input_consumed",
    "input_stack_after",
    "last_input",
    "held",
    "ready_for_harvest",
    "minutes_until_ready",
    "expected_minutes_until_ready",
    "native_check_action",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys, TARGET_IDENTITY_EVIDENCE_KEYS)) return false;
  const slot = integerEvidenceValue(evidence.slot);
  const namedSlot = integerEvidenceValue(evidence.named_slot);
  const stackBefore = integerEvidenceValue(evidence.input_stack_before);
  const stackAfter = integerEvidenceValue(evidence.input_stack_after);
  const consumed = positiveIntegerEvidence(evidence.input_consumed);
  const observedMinutes = integerEvidenceValue(evidence.minutes_until_ready);
  // The window is NOT a content constant: the Mod derives it from the matched machine rule plus the machine's
  // ReadyTimeModifiers and reports the derived expectation next to the observed value, so a rebalance cannot turn a
  // legitimate native load into either a false success or a false failure. A rule whose duration a custom output method
  // owns states `unavailable_in_machine_data`; there is then nothing to compare, and the observed window must still be
  // a real one.
  const windowDerived = evidence.expected_minutes_until_ready !== MACHINE_WINDOW_UNAVAILABLE;
  const expectedMinutes = windowDerived ? integerEvidenceValue(evidence.expected_minutes_until_ready) : null;
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    isQualifiedItemId(evidence.machine) &&
    slot !== null &&
    slot <= 36 &&
    namedSlot !== null &&
    namedSlot <= 36 &&
    isQualifiedItemId(evidence.input) &&
    stackBefore !== null &&
    stackBefore >= 1 &&
    consumed !== null &&
    stackAfter !== null &&
    stackBefore - stackAfter === consumed &&
    evidence.last_input === evidence.input &&
    isQualifiedItemId(evidence.held) &&
    observedMinutes !== null &&
    evidence.ready_for_harvest === (observedMinutes === 0 ? "true" : "false") &&
    (!windowDerived || (expectedMinutes !== null && expectedMinutes === observedMinutes)) &&
    evidence.native_check_action === "true"
  );
}

function hasMachineCollectOutputCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "machine",
    "output",
    "output_stack",
    "input",
    "ready_before",
    "minutes_until_ready_before",
    "inventory_output_before",
    "inventory_output_after",
    "held_after",
    "ready_after",
    "native_check_action",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys, TARGET_IDENTITY_EVIDENCE_KEYS)) return false;
  const before = integerEvidenceValue(evidence.inventory_output_before);
  const after = integerEvidenceValue(evidence.inventory_output_after);
  const outputStack = positiveIntegerEvidence(evidence.output_stack);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    isQualifiedItemId(evidence.machine) &&
    isQualifiedItemId(evidence.output) &&
    (evidence.input === "none" || isQualifiedItemId(evidence.input)) &&
    outputStack !== null &&
    evidence.ready_before === "true" &&
    evidence.minutes_until_ready_before === "0" &&
    before !== null &&
    after !== null &&
    // The pack gained exactly the stack the machine was holding - not "one item", which is what a Keg happens to
    // produce and what a machine producing a stack would have been misreported as.
    after === before + outputStack &&
    evidence.held_after === "none" &&
    evidence.ready_after === "false" &&
    evidence.native_check_action === "true"
  );
}

function hasUseItemCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "slot",
    "item",
    "stack_before",
    "stack_after",
    "edibility",
    "drink",
    "stamina_before",
    "stamina_after",
    "health_before",
    "health_after",
    "animation_complete",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const slot = integerEvidenceValue(evidence.slot);
  const stackBefore = integerEvidenceValue(evidence.stack_before);
  const stackAfter = integerEvidenceValue(evidence.stack_after);
  const edibility = signedIntegerEvidenceValue(evidence.edibility);
  const staminaBefore = finiteEvidenceValue(evidence.stamina_before);
  const staminaAfter = finiteEvidenceValue(evidence.stamina_after);
  const healthBefore = integerEvidenceValue(evidence.health_before);
  const healthAfter = integerEvidenceValue(evidence.health_after);
  return (
    slot !== null &&
    slot <= 36 &&
    hasOpaqueEvidenceValue(evidence.item) &&
    stackBefore !== null &&
    stackBefore >= 1 &&
    stackAfter !== null &&
    stackAfter === stackBefore - 1 &&
    edibility !== null &&
    (evidence.drink === "true" || evidence.drink === "false") &&
    staminaBefore !== null &&
    staminaAfter !== null &&
    healthBefore !== null &&
    healthBefore >= 0 &&
    healthAfter !== null &&
    healthAfter >= 0 &&
    evidence.animation_complete === "true"
  );
}

function hasFeedAnimalCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "tile",
    "slot",
    "native_handled",
    "trough_filled",
    "hay_before",
    "hay_after",
    "hay_consumed",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const slot = integerEvidenceValue(evidence.slot);
  const before = integerEvidenceValue(evidence.hay_before);
  const after = integerEvidenceValue(evidence.hay_after);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasTileEvidenceValue(evidence.tile) &&
    slot !== null &&
    slot <= 36 &&
    evidence.native_handled === "true" &&
    evidence.trough_filled === "true" &&
    before !== null &&
    before >= 1 &&
    after !== null &&
    after === before - 1 &&
    evidence.hay_consumed === "true"
  );
}

function hasCollectAnimalProductCompletionEvidence(detail: string): boolean {
  const evidence = evidenceFields(detail);
  if (evidence === null) return false;
  const expectedKeys = [
    "location",
    "target",
    "animal",
    "tool",
    "produce",
    "produce_stack",
    "produce_cleared",
    "inventory_before",
    "inventory_after",
    "inventory_gained",
    "animation_complete",
    "stamina_before",
    "stamina_after",
    "stamina_delta",
    "expected_stamina_cost",
  ];
  if (!declaresEvidenceKeys(evidence, expectedKeys)) return false;
  const produceStack = integerEvidenceValue(evidence.produce_stack);
  const before = integerEvidenceValue(evidence.inventory_before);
  const after = integerEvidenceValue(evidence.inventory_after);
  return (
    hasBoundedNonemptyEvidenceValue(evidence.location) &&
    hasOpaqueIdEvidenceValue(evidence.target) &&
    hasDecimalOwnerIdEvidenceValue(evidence.animal) &&
    (evidence.tool === "milk_pail" || evidence.tool === "shears") &&
    hasOpaqueEvidenceValue(evidence.produce) &&
    produceStack !== null &&
    produceStack >= 1 &&
    produceStack <= 2 &&
    evidence.produce_cleared === "true" &&
    before !== null &&
    after !== null &&
    after >= before + produceStack &&
    evidence.inventory_gained === "true" &&
    evidence.animation_complete === "true" &&
    hasStaminaConservationEvidence(evidence) &&
    // MilkPail/Shears deduct a flat 4f; the agent must observe exactly that
    // embodied cost so an animation counting the wrong number of tool uses is
    // caught at the approval boundary, not silently accepted.
    Math.abs(Number(evidence.expected_stamina_cost) - 4) <= STAMINA_EVIDENCE_EPSILON
  );
}

function hasToolSelectionEvidence(evidence: Readonly<Record<string, string>>, selectedCategory: string): boolean {
  return (
    evidence.tool_selected === selectedCategory &&
    validSlot(evidence.slot) &&
    isToolSelectionBeforeValue(evidence.tool_before) &&
    validSlot(evidence.slot_before) &&
    // THE RESTORE FACT IS OPTIONAL, AND WHEN IT IS THERE IT MUST AGREE. A tool action that KEEPS the tool in her hand
    // after a successful use (`till_soil`, `cut_weeds`, `cut_grass`, `sweep_scythe`) writes no `tool_restored` at all,
    // because it did not restore anything - `multiplayer-loop-40154cce` measured the refusal this caused: two
    // `cut_weeds` settlements that carried every completion key came back
    // `succeeded_receipt_without_its_own_postcondition`, and a run's own `day_report` counted them as refusals.
    // Requiring it here made the optional key list a lie: the list said "may", this said "must".
    (evidence.tool_restored === undefined ||
      (isToolSelectionBeforeValue(evidence.tool_restored) && evidence.tool_restored === evidence.tool_before))
  );
}

/**
 * The producer's `expected_minutes_until_ready` when the machine's own rule cannot state a duration because a custom
 * output method owns it. Nothing is compared in that case; the observed window must still be real.
 */
const MACHINE_WINDOW_UNAVAILABLE = "unavailable_in_machine_data";

/** Stardew multiplayer IDs can exceed JavaScript's safe integer range. */
function hasDecimalOwnerIdEvidenceValue(value: string | undefined): value is string {
  return typeof value === "string" && /^(?:0|[1-9][0-9]{0,19})$/.test(value);
}

/**
 * The shop the engine's own tool-upgrade branch answers to (`Tool.cs:875`), opened by
 * `Utility.TryOpenShopMenu("ClintUpgrade", "Clint")` from the blacksmith's Upgrade answer (`GameLocation.cs:12342`).
 */
const TOOL_UPGRADE_SHOP_ID = "ClintUpgrade";

/**
 * The distance gate the counter FORM a purchase went through actually has, read off the receipt when it states one.
 *
 * <p>
 * `entry` already names the form, and the two forms do not share a gate. `npc_owner` means an eligible owner entry ran
 * the counter: `Utility.TryOpenShopMenu(shopId, location, ownerArea, maxOwnerY, forceOpen, …)` searches the room's
 * characters for an NPC one of those entries names (`Utility.cs:4243-4268`) and opens the menu once it finds one
 * (`:4318-4321`); no line of that path measures the player, so from the far end of the room the counter opens. Its two
 * positional parameters gate the OWNER's tile and not the actor's, and the purchase path passes `null` for both. A
 * `tile_action` counter is the other kind: it IS a tile, which `Game1` gates with
 * `Utility.tileWithinRadiusOfPlayer(tile, 1, player)` before `GameLocation.checkAction` (`Game1.cs:11509`, `:11637`),
 * so the receipt states that radius beside the gap it measured - and a gap outside it would describe a purchase the
 * engine refuses.
 * </p>
 * <p>
 * WHY IT IS OPTIONAL AND NOT REQUIRED. `round92` is the first receipt that states it, and every purchase recorded
 * before that in `host/src/test-fixtures/stardew-live-receipts.json` is a real run's real receipt; a rule that required
 * this field would file those as unproven to prefer a newer one, which is the defect
 * `stardew-live-receipt-parity.test.ts` exists to catch. Present-and-contradictory IS refused, and that is where the
 * fact has teeth: an NPC counter claiming a required distance, a tile counter claiming none, a gated form stating no
 * gap, an ungated form stating one, and a radius that is not the engine's are each refused.
 * </p>
 */
function hasShopPurchaseDistanceEvidence(e: Readonly<Record<string, string>>): boolean {
  const required = e.distance_required;
  if (required === undefined) return true;
  if (required === "none")
    return e.entry === "npc_owner" && e.why === ENGINE_HAS_NO_GATE_FOR_NPC_COUNTERS && e.distance === undefined;
  if (required !== String(NATIVE_INTERACTION_RADIUS)) return false;
  const distance = integerEvidenceValue(e.distance);
  return (
    e.entry === "tile_action" &&
    e.why === undefined &&
    distance !== null &&
    distance >= 0 &&
    distance <= NATIVE_INTERACTION_RADIUS
  );
}

/**
 * The one spelling of "this counter kind has no distance gate", stated by the producer as `why=`. A single constant
 * because the Mod's token and this rule's reading of it are the same fact: a second copy of the string is a copy that
 * can drift.
 */
const ENGINE_HAS_NO_GATE_FOR_NPC_COUNTERS = "engine_has_no_gate_for_npc_counters";

/**
 * `shop_purchase`'s SECOND terminal: the same action, the same route through `ShopMenu`, and the opposite shape.
 *
 * <para>
 * A tool upgrade's goods never arrive. The engine charges the purse, `Tool.actionWhenPurchased` puts the upgraded tool
 * into `Farmer.toolBeingUpgraded` with `daysLeftForToolUpgrade = 2` and removes the pack item the upgrade consumes
 * (`Tool.cs:875-895`), and the entry it charged for is discarded rather than carried (`ShopMenu.cs:1369-1378`). So this
 * rule must NOT restate `gained > 0` - that is the clause which made a finished upgrade unreadable - and it must refuse
 * this terminal for any shop that is not the upgrade counter, because the terminal names a fact only that shop's branch
 * produces.
 * </para>
 * <para>
 * Evidence literal: farmhandexecutioncontroller.shoppurchasereceipt.cs `ShopToolUpgradeEvidence` - the ordinary detail
 * plus tool_upgraded;days_left;required_tool;required_before;required_after;purchase_dialogue, and the same
 * distance_required/distance/why triple and `location` the ordinary terminal carries.
 * </para>
 */
function hasShopToolUpgradeCompletionEvidence(detail: string): boolean {
  return declaredCompletionEvidence(
    detail,
    [
      "shop",
      "location",
      "owner",
      "entry",
      "item",
      "requested",
      "purchased",
      "unit_price",
      "money_before",
      "money_after",
      "owned_before",
      "owned_after",
      "gained",
      "stock_before",
      "stock_after",
      "owner_tile",
      "menu_closed",
      "clicks",
      "drops",
      "tool_upgraded",
      "days_left",
      "required_tool",
      "required_before",
      "required_after",
      "purchase_dialogue",
    ],
    (e) =>
      e.shop === TOOL_UPGRADE_SHOP_ID &&
      hasBoundedNonemptyEvidenceValue(e.location) &&
      (e.entry === "tile_action" || e.entry === "npc_owner") &&
      hasOpaqueEvidenceValue(e.owner) &&
      hasOpaqueEvidenceValue(e.item) &&
      // The engine recorded THIS entry, not some other tool already at the blacksmith's (`Tool.cs:875`).
      e.tool_upgraded === e.item &&
      (integerEvidenceValue(e.days_left) ?? 0) >= 1 &&
      hasOpaqueEvidenceValue(e.required_tool) &&
      e.required_tool !== e.item &&
      // The half a discarded entry hides: the tool the upgrade consumes LEFT the pack.
      (integerEvidenceValue(e.required_before) ?? 0) - (integerEvidenceValue(e.required_after) ?? 0) === 1 &&
      integerEvidenceValue(e.money_after) !== null &&
      integerEvidenceValue(e.money_before) !== null &&
      (integerEvidenceValue(e.money_after) ?? 0) < (integerEvidenceValue(e.money_before) ?? 0) &&
      // Three spellings of one count: the pack did not gain the entry, and the rule states that agreement rather than
      // pinning `gained = 0` as a fourth number.
      integerEvidenceValue(e.owned_before) !== null &&
      integerEvidenceValue(e.owned_after) !== null &&
      integerEvidenceValue(e.gained) !== null &&
      (integerEvidenceValue(e.owned_after) ?? 0) - (integerEvidenceValue(e.owned_before) ?? 0) ===
        (integerEvidenceValue(e.gained) ?? 1) &&
      e.menu_closed === "true" &&
      (e.purchase_dialogue === "closed" || e.purchase_dialogue === "none") &&
      hasTileEvidenceValue(e.owner_tile) &&
      hasShopPurchaseDistanceEvidence(e),
    ["distance_required", "distance", "why"],
  );
}

/**
 * ONE ROW PER WIRE ACTION, and every row carries the producer evidence literal it reads.
 *
 * The comments are load-bearing: they name the handler that prints the keys, and the reason the row cannot decide from
 * a native return value (a fence's `performToolAction` answers false on every branch; furniture rotation answers
 * nothing at all). A reader who trusts a bool the engine never promised is the defect these rows exist to refuse.
 *
 * `satisfies` is the completeness gate at authoring time; `tools/check-stardew-postcondition-delta.mjs` is the same
 * population at run time, read as the receipt schema for each action. Neither is a list maintained by hand.
 */
export const USE_BOMB_EVIDENCE_KEYS: readonly string[] = Object.freeze([
  "location",
  "tile",
  "qualified_item_id",
  "fuse_ms",
  "blast_radius_tiles",
  "destroyed_objects",
  "stamina_before",
  "stamina_after",
  "health_before",
  "health_after",
  "escape_blocked",
  "stop_requested_during_fuse",
  "other_farmer_entered_during_fuse",
  "settled_by",
]);

export const STARDEW_COMPLETION_CONTRACTS = Object.freeze({
  place_owned_object: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.worldobjectactions.cs ExecutePlaceOwnedObject —
    // target;location;tile;slot;item;terrain_feature;terrain_feature_tapped;native_placement;
    // object_present;placed_qualified_item_id;placed_type;inventory_before;inventory_after.
    // The native branch adds a COPY, so nothing may be decided from a reference; the proof is the
    // object being present on the tile afterwards plus the inventory count dropping by one.
    return (
      claim.reasonCode === "owned_object_placed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "slot",
          "item",
          ...STARDEW_PLACED_PIECE_IDENTITY_FIELDS,
          "terrain_feature",
          "terrain_feature_tapped",
          "native_placement",
          "object_present",
          "placed_qualified_item_id",
          "placed_type",
          "inventory_before",
          "inventory_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.native_placement === "true" &&
          e.object_present === "true" &&
          e.placed_qualified_item_id === e.item &&
          e.inventory_after !== e.inventory_before &&
          Number.isSafeInteger(Number(e.inventory_before)) &&
          Number.isSafeInteger(Number(e.inventory_after)) &&
          Number(e.inventory_after) === Number(e.inventory_before) - 1,
      )
    );
  },
  use_bomb: (claim) => {
    // THE KEYS ARE BombBlastPolicy.Settle's own (`integrations/stardew/src/Core/BombBlastPolicy.cs`): one list in
    // USE_BOMB_EVIDENCE_KEYS, read by the Mod's smoke runner as well, so no extra key can drift in on the way past.
    //
    // A BOMB IS NOT `place_owned_object` WITH BOMB IN THE PACK (FarmhandActionDefinitions.cs says so at the row itself).
    // A placed object is proved by reading the object back out of the collection it landed in; a bomb lands in NO
    // collection - the engine's `Object.placementAction` branch lights a sprite and detonates about 2.4 s later
    // (`TemporaryAnimatedSprite.update` -> `GameLocation.explode`) - so the proof here is the FUSE, and `settled_by`
    // states which fuse: `engine_flag:bomb_sprite_fuse_completed` is the one engine branch that ran the sprite's whole
    // loop out, which is the branch that explodes. A sprite that left the list early carries the same keys and a
    // different flag, which is why "the sprite is gone" is not the condition read here.
    //
    // THE SURVIVAL FACTS ARE PART OF THE COMPLETION. A fuse that detonated while its escape was blocked is still the
    // action's postcondition, but the receipt must say so (`escape_blocked=true`) and report the body's real health
    // before/after; a STOP that arrived while the body was still moving out of the square is the same terminal with
    // `stop_requested_during_fuse=true`; and another farmer who walked into the square is reported rather than silently
    // rounded away. None of these is a second verdict about whether the bomb exploded.
    return (
      claim.reasonCode === "bomb_detonated" &&
      declaredCompletionEvidence(
        claim.detail,
        USE_BOMB_EVIDENCE_KEYS,
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasTileEvidenceValue(e.tile) &&
          isQualifiedItemId(e.qualified_item_id) &&
          positiveIntegerEvidence(e.fuse_ms) !== null &&
          positiveIntegerEvidence(e.blast_radius_tiles) !== null &&
          // A bomb that went off over bare ground destroys nothing, so zero is a real count rather than a missing one.
          integerEvidenceValue(e.destroyed_objects) !== null &&
          integerEvidenceValue(e.stamina_before) !== null &&
          integerEvidenceValue(e.stamina_after) !== null &&
          integerEvidenceValue(e.health_before) !== null &&
          integerEvidenceValue(e.health_after) !== null &&
          booleanEvidenceValue(e.escape_blocked) &&
          booleanEvidenceValue(e.stop_requested_during_fuse) &&
          booleanEvidenceValue(e.other_farmer_entered_during_fuse) &&
          e.settled_by === "engine_flag:bomb_sprite_fuse_completed",
      )
    );
  },
  remove_placed_item: (claim) => {
    // Evidence literal: ExecuteRemovePlacedItem — target;location;tile;item;type;tool;tool_kind;
    // slot;swings;removed;tile_object_after;placed_target;drops;drop_count;stamina_before;stamina_after.
    // The removal is proved by the tile being empty afterwards, never by a native return value.
    //
    // `placed_target` IS DECLARED AND NOT READ, and it is the identity statement rather than a second proof of the
    // removal: `NamePlacedPieceAfterWrite` (`farmhandexecutioncontroller.worldobjectactions.cs`) writes the id the NEXT
    // furniture action and every observation will use for whatever stands on that tile, and after a removal it is
    // `none`. Measured `round92`: two real removals (`removed=true;tile_object_after=none`) were refused
    // `succeeded_receipt_without_its_own_postcondition` because this list omitted the field, so a success was refused
    // for an extra key it was right to publish. Reading it as a second emptiness clause would be one fact with two
    // spellings - `tile_object_after=none` already states it. It comes from the helper's own declaration rather than
    // a list here: the same helper composes `place_owned_object`, `rotate_furniture` and `put_item_in_fish_tank`.
    return (
      claim.reasonCode === "placed_item_removed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "item",
          "type",
          "tool",
          "tool_kind",
          "slot",
          "swings",
          "removed",
          "tile_object_after",
          ...STARDEW_PLACED_PIECE_IDENTITY_FIELDS,
          "drops",
          "drop_count",
          "stamina_before",
          "stamina_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.removed === "true" &&
          e.tile_object_after === "none" &&
          (e.tool_kind === "axe" || e.tool_kind === "pickaxe") &&
          Number.isSafeInteger(Number(e.swings)) &&
          Number(e.swings) >= 1 &&
          Number(e.drop_count) === (e.drops === undefined || e.drops.length === 0 ? 0 : e.drops.split("|").length),
      )
    );
  },
  break_container: (claim) => {
    // Evidence literal: ExecuteBreakContainerSource — target;location;tile;item;type;tool;slot;
    // swings;container_gone;tile_object_after;drops;drop_count;stamina_before;stamina_after.
    // The seam returns false even when it destroys the container, so the ONLY proof is the
    // container being gone plus the drops the game added during the swing window.
    return (
      claim.reasonCode === "container_source_broken" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "item",
          "type",
          "tool",
          "slot",
          "swings",
          "container_gone",
          "tile_object_after",
          "drops",
          "drop_count",
          "stamina_before",
          "stamina_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.container_gone === "true" &&
          e.tile_object_after === "none" &&
          Number.isSafeInteger(Number(e.swings)) &&
          Number(e.swings) >= 1 &&
          Number(e.drop_count) === (e.drops === undefined || e.drops.length === 0 ? 0 : e.drops.split("|").length),
      )
    );
  },
  equip_tool: (claim) => {
    // The frozen contract is ["tool_equipped","already_equipped"]
    // (farmhandactiondevelopmentcontract.cs:74) and the Mod emits exactly those
    // (farmhandexecutioncontroller.resourcetoolactions.cs:434/444). This branch
    // previously required "tool_selected" and a "slot" evidence key, neither of
    // which exists on the production path, so equip_tool could never be judged
    // complete — and the fixtures were built from the same stale literals, which is
    // why every test stayed green. equip_tool/v2 deliberately made slot Mod-private
    // and reports the resolved tool instead.
    //
    // "already_equipped" is the code for the no-change case, and "tool_equipped" is the code for a real switch -
    // so the terminal code and the observed change must AGREE. Accepting `tool_equipped` with `before == expected`
    // (which the first version of this rule did, via the shared clauses) turned "nothing happened" into a
    // completion, which is the worse half of the trade the coverage work was fixing: a permissive rule is worse
    // than a missing one, because a silent drop becomes a wrong success.
    return (
      (claim.reasonCode === "tool_equipped" || claim.reasonCode === "already_equipped") &&
      declaredCompletionEvidence(
        claim.detail,
        ["tool", "before", "expected", "after"],
        (e) =>
          hasOpaqueEvidenceValue(e.tool) &&
          isToolSelectionBeforeValue(e.before) &&
          hasOpaqueEvidenceValue(e.expected) &&
          e.after === e.expected &&
          (claim.reasonCode === "tool_equipped" ? e.before !== e.expected : e.before === e.expected),
      )
    );
  },
  send_multiplayer_chat: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.chatactions.cs — recipient;length;role;sent. The
    // receipt proves the SEND and nothing more, so the rule asks for exactly that: the terminal code, the
    // four keys, `sent=true`, a real role, and a positive length. It deliberately requires NO receiving-side
    // fact, because the Mod cannot observe one (the chat box may not exist on a client at all).
    return (
      claim.reasonCode === "chat_message_sent" &&
      declaredCompletionEvidence(
        claim.detail,
        ["recipient", "length", "role", "sent"],
        (e) => {
          const length = integerEvidenceValue(e.length);
          return (
            e.sent === "true" &&
            e.recipient === "all_players" &&
            (e.role === "client" || e.role === "server") &&
            length !== null &&
            length > 0
          );
        },
        ["text"],
      )
    );
  },
  offer_gift_to_player: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.giftactions.cs - the proposal, the recipient, the item and the answer.
    // THE SENDER CANNOT CLAIM DELIVERY: only `gift_accepted` is a completion, and it requires the recipient's answer to have
    // arrived (`answered_at`) with the same proposal and item. `gift_unanswered` and `gift_declined` are NOT completions, so a
    // pending proposal can never be read as a gift that arrived.
    return (
      claim.reasonCode === "gift_accepted" &&
      declaredCompletionEvidence(
        claim.detail,
        ["proposal_id", "recipient_player_id", "qualified_item_id", "sent_at", "answered_at", "result"],
        (e) =>
          e.result === "accepted" &&
          hasOpaqueEvidenceValue(e.proposal_id) &&
          hasOpaqueEvidenceValue(e.recipient_player_id) &&
          hasOpaqueEvidenceValue(e.qualified_item_id) &&
          integerEvidenceValue(e.sent_at) !== null &&
          integerEvidenceValue(e.answered_at) !== null,
        [],
      )
    );
  },
  clear_fish_pond: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.pondactions.cs — the identity, the fish type before and
    // after, the occupant counts, the population gate, the spawn day, the golden-cracker flag and the
    // ejected count. The native seam returns void, so the proof is the OBSERVED reset: BOTH halves of the
    // card's postcondition (occupants 0 AND fish type none), an ejected count equal to what the pond held,
    // and a pond that held something to begin with. The fish are dropped rather than destroyed, so nothing
    // here claims a loss.
    return (
      claim.reasonCode === "fish_pond_cleared" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "pond_id",
          "location",
          "tile_x",
          "tile_y",
          "building_origin",
          "fish_type_before",
          "fish_type_after",
          "occupants_before",
          "occupants_after",
          "population_gate_before",
          "population_gate_after",
          "days_since_spawn_before",
          "days_since_spawn_after",
          "golden_cracker_before",
          "golden_cracker_after",
          "fish_ejected",
        ],
        (e) => {
          const occupantsBefore = integerEvidenceValue(e.occupants_before);
          return (
            occupantsBefore !== null &&
            occupantsBefore > 0 &&
            e.occupants_after === "0" &&
            e.fish_type_after === "none" &&
            integerEvidenceValue(e.fish_ejected) === occupantsBefore &&
            integerEvidenceValue(e.population_gate_after) === 0
          );
        },
      )
    );
  },
  build_farm_building: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.buildfarmbuildingactions.cs - the site identity, the
    // building type, the new building id, the money and materials before/after, and the tile's building
    // afterwards. The commission is the observable change, so the rule demands all three halves: money fell
    // by exactly the declared cost, the declared materials were consumed, and the tile now holds the type
    // that was commissioned. A receipt that merely says it called the settlement cannot satisfy those.
    return (
      claim.reasonCode === "farm_building_built" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "building_type",
          "building_id",
          "money_before",
          "money_after",
          "money_delta",
          "build_cost",
          "materials_before",
          "materials_after",
          "materials_delta",
          "materials_required",
          "build_days",
          "days_of_construction_left",
          "magical",
          "tile_building_after",
          "native_placement",
        ],
        (e) => {
          const before = integerEvidenceValue(e.money_before);
          const after = integerEvidenceValue(e.money_after);
          const cost = integerEvidenceValue(e.build_cost);
          const moneyDelta = signedIntegerEvidenceValue(e.money_delta);
          const materialsBefore = integerEvidenceValue(e.materials_before);
          const materialsAfter = integerEvidenceValue(e.materials_after);
          const materialsDelta = signedIntegerEvidenceValue(e.materials_delta);
          const materialsRequired = integerEvidenceValue(e.materials_required);
          return (
            before !== null &&
            after !== null &&
            moneyDelta !== null &&
            cost !== null &&
            cost > 0 &&
            before - after === cost &&
            after - before === moneyDelta &&
            materialsBefore !== null &&
            materialsAfter !== null &&
            materialsDelta !== null &&
            materialsRequired !== null &&
            materialsRequired > 0 &&
            materialsBefore - materialsAfter === materialsRequired &&
            materialsAfter - materialsBefore === materialsDelta &&
            typeof e.building_id === "string" &&
            e.building_id.length > 0 &&
            typeof e.building_type === "string" &&
            e.building_type.length > 0 &&
            e.tile_building_after === e.building_type
          );
        },
      )
    );
  },
  accept_daily_quest: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.questactions.cs - the quest id and type, the day, and the
    // quest-log and day-flag counts before and after. The accept writes the quest log AND the day flag, so the
    // rule requires both: the log grew by exactly one entry and both flags now read true. The target id is
    // required non-empty because the receipt must name WHICH quest was accepted.
    return (
      claim.reasonCode === "daily_quest_accepted" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "daily_quest_id",
          "day_of_month",
          "quest_type",
          "accepted_before",
          "accepted_daily_before",
          "days_left_before",
          "quest_log_before",
          "quest_log_after",
          "days_left_after",
          "accepted_after",
          "accepted_daily_after",
          "daily_after",
          "can_be_cancelled_after",
          "day_accepted_after",
        ],
        (e) => {
          const logBefore = integerEvidenceValue(e.quest_log_before);
          const logAfter = integerEvidenceValue(e.quest_log_after);
          return (
            typeof e.daily_quest_id === "string" &&
            e.daily_quest_id.length > 0 &&
            logBefore !== null &&
            logAfter !== null &&
            logAfter - logBefore === 1 &&
            e.accepted_after === "true" &&
            e.accepted_daily_after === "true" &&
            e.accepted_before === "false"
          );
        },
      )
    );
  },
  tailor_clothing: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.tailoringactions.cs - the opaque pair identity, both
    // backpack slots, the two item ids, the produced item id, both item counts before/after, whether the
    // right spot was spent, the output count before/after, and the delivered/dropped disposition. The
    // native `CraftItem` settlement builds the garment AND the menu's own completion consumes the
    // reagents, so the rule requires both halves: the left reagent fell by exactly one (and the right one
    // when the recipe spends it) and the produced stack reached the world (backpack plus ground drop).
    return (
      claim.reasonCode === "clothing_tailored" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "left_slot",
          "right_slot",
          "location",
          "left",
          "right",
          "output",
          "left_before",
          "left_after",
          "right_before",
          "right_after",
          "right_spent",
          "output_before",
          "output_after",
          "delivered",
          "dropped",
          "disposition",
          "dropped_debris",
        ],
        (e) => {
          const leftBefore = integerEvidenceValue(e.left_before);
          const leftAfter = integerEvidenceValue(e.left_after);
          const rightBefore = integerEvidenceValue(e.right_before);
          const rightAfter = integerEvidenceValue(e.right_after);
          const outputBefore = integerEvidenceValue(e.output_before);
          const outputAfter = integerEvidenceValue(e.output_after);
          const delivered = integerEvidenceValue(e.delivered);
          const dropped = integerEvidenceValue(e.dropped);
          const rightSpent = e.right_spent === "true";
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasOpaqueEvidenceValue(e.left) &&
            hasOpaqueEvidenceValue(e.right) &&
            hasOpaqueEvidenceValue(e.output) &&
            leftBefore !== null &&
            leftAfter !== null &&
            leftAfter === leftBefore - 1 &&
            rightBefore !== null &&
            rightAfter !== null &&
            rightAfter === (rightSpent ? rightBefore - 1 : rightBefore) &&
            outputBefore !== null &&
            outputAfter !== null &&
            delivered !== null &&
            dropped !== null &&
            dropped >= 0 &&
            // The garment must exist SOMEWHERE (backpack or ground), and the backpack must have grown by
            // exactly what the receipt says it delivered.
            delivered + dropped >= 1 &&
            outputAfter === outputBefore + delivered &&
            // ...and the receipt's own disposition must agree with its split. This is what makes a fully
            // dropped garment acceptable (an honest outcome `delivered >= 1` used to refuse) while still
            // failing a receipt that contradicts itself.
            integerEvidenceValue(e.dropped_debris) === dropped &&
            ((e.disposition === "inventory" && dropped === 0 && delivered >= 1) ||
              (e.disposition === "dropped_on_ground" && delivered === 0 && dropped >= 1) ||
              (e.disposition === "partially_dropped" && delivered >= 1 && dropped >= 1))
          );
        },
      )
    );
  },
  color_placed_object: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.colorobjectactions.cs - the opaque target id, the
    // tile, the location, the palette index and the colour before/after read off the chest instance.
    // The game has no callable settlement for this write, so the proof is the OBSERVED change: the
    // colour must equal the palette colour for the named index AND differ from the recorded before
    // value. A repaint to the colour it already carried is `color_already_set`, never a success.
    return (
      claim.reasonCode === "placed_object_recolored" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "tile", "location", "color_selection", "color_before", "color_after", "color_changed"],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasBoundedNonemptyEvidenceValue(e.tile) &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          integerEvidenceValue(e.color_selection) !== null &&
          hasBoundedNonemptyEvidenceValue(e.color_before) &&
          hasBoundedNonemptyEvidenceValue(e.color_after) &&
          e.color_changed === "true" &&
          e.color_after !== e.color_before,
      )
    );
  },
  dye_clothing_with_item: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.tailoringactions.cs - the opaque pair identity, the
    // garment and dye slots, the two item ids, the colour before/expected/after, the strength and its
    // source, whether the colour moved, the prismatic flag after, the dye counts before/after and which
    // spot was spent. `DyeItems` is a no-op on a garment it cannot recolour, so the rule requires the
    // colour to have SETTLED (moved when the dye carries a different colour, stayed when it carries the
    // same one) and the dye to have been consumed as the native spend rule says.
    return (
      claim.reasonCode === "clothing_dyed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "garment_slot",
          "dye_slot",
          "location",
          "garment",
          "dye",
          "colour_before",
          "colour_expected",
          "colour_after",
          "strength",
          "strength_source",
          "colour_changed",
          "prismatic_after",
          "dye_before",
          "dye_after",
          "dye_spent",
          "colour_route",
        ],
        (e) => {
          const dyeBefore = integerEvidenceValue(e.dye_before);
          const dyeAfter = integerEvidenceValue(e.dye_after);
          const dyeSpent = e.dye_spent === "true";
          const changed = e.colour_before !== e.colour_after;
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasOpaqueEvidenceValue(e.garment) &&
            hasOpaqueEvidenceValue(e.dye) &&
            (e.colour_before?.length ?? 0) > 0 &&
            (e.colour_expected?.length ?? 0) > 0 &&
            (e.colour_after?.length ?? 0) > 0 &&
            e.colour_changed === String(changed) &&
            (e.prismatic_after === "true" || e.prismatic_after === "false") &&
            dyeBefore !== null &&
            dyeAfter !== null &&
            dyeAfter === (dyeSpent ? dyeBefore - 1 : dyeBefore) &&
            e.colour_route === "TailoringMenu.GetDyeColor"
          );
        },
      )
    );
  },
  accept_special_order: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.specialorders.cs - the opaque target, the board type,
    // the order key and seed, the board marker before and after, the team order-list length before and
    // after, and the two facts read back off the added order. The accept is the board's own two writes, so
    // the rule requires both halves: the list grew by exactly one, the order is present and InProgress, and
    // the board marker flipped from unset to set.
    return (
      claim.reasonCode === "special_order_accepted" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "special_order_id",
          "board_type",
          "quest_key",
          "generation_seed",
          "board_marker_before",
          "board_marker_after",
          "orders_before",
          "orders_after",
          "order_present_after",
          "order_in_progress_after",
        ],
        (e) => {
          const before = integerEvidenceValue(e.orders_before);
          const after = integerEvidenceValue(e.orders_after);
          const seed = integerEvidenceValue(e.generation_seed);
          return (
            hasOpaqueIdEvidenceValue(e.special_order_id) &&
            (e.board_type === "none" || e.board_type === "" ? true : hasBoundedNonemptyEvidenceValue(e.board_type)) &&
            hasBoundedNonemptyEvidenceValue(e.quest_key) &&
            seed !== null &&
            e.board_marker_before === "false" &&
            e.board_marker_after === "true" &&
            before !== null &&
            after !== null &&
            after - before === 1 &&
            e.order_present_after === "true" &&
            e.order_in_progress_after === "true"
          );
        },
      )
    );
  },
  claim_museum_reward: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.museumrewards.cs - the opaque target, the museum
    // location, the reward counts before/returned/delivered/recorded/after, the mail-flag counts, and the
    // inventory units. `rewards_collected` is the body's own verdict, so the rule re-derives it: the
    // published set was non-empty, the enumeration returned exactly that many, every one was delivered AND
    // recorded, and a fresh read found nothing left.
    return (
      claim.reasonCode === "museum_rewards_collected" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "rewards_before",
          "rewards_returned",
          "rewards_delivered",
          "rewards_recorded",
          "rewards_after",
          "mail_flags_before",
          "mail_flags_after",
          "inventory_units_before",
          "inventory_units_after",
          "rewards_collected",
        ],
        (e) => {
          const before = integerEvidenceValue(e.rewards_before);
          const returned = integerEvidenceValue(e.rewards_returned);
          const delivered = integerEvidenceValue(e.rewards_delivered);
          const recorded = integerEvidenceValue(e.rewards_recorded);
          const after = integerEvidenceValue(e.rewards_after);
          const mailBefore = integerEvidenceValue(e.mail_flags_before);
          const mailAfter = integerEvidenceValue(e.mail_flags_after);
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            before !== null &&
            before >= 1 &&
            returned !== null &&
            returned === before &&
            delivered !== null &&
            delivered === returned &&
            recorded !== null &&
            recorded === returned &&
            after === 0 &&
            mailBefore !== null &&
            mailAfter !== null &&
            mailAfter > mailBefore &&
            integerEvidenceValue(e.inventory_units_before) !== null &&
            integerEvidenceValue(e.inventory_units_after) !== null &&
            e.rewards_collected === "true"
          );
        },
      )
    );
  },
  redeem_prize_ticket: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.prizeticketactions.cs ExecuteRedeemPrizeTicket -
    // prize_level;prize_item_id;prize_stack;prize_held_before;prize_held_after;ticket_item_id;
    // tickets_before;tickets_after;prizes_claimed_before;prizes_claimed_after;prize_delivered.
    // The exchange is BOTH halves, so the rule demands both: the ticket stack fell by exactly one from
    // a stack that held one, the pack holds exactly the delivered prize stack more than it did, and the
    // machine's own stat advanced by one. The level the receipt names must be the stat it read, so a
    // receipt cannot report a prize its own level does not produce.
    return (
      claim.reasonCode === "prize_ticket_redeemed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "prize_level",
          "prize_item_id",
          "prize_stack",
          "prize_held_before",
          "prize_held_after",
          "ticket_item_id",
          "tickets_before",
          "tickets_after",
          "prizes_claimed_before",
          "prizes_claimed_after",
          "prize_delivered",
        ],
        (e) => {
          const ticketsBefore = integerEvidenceValue(e.tickets_before);
          const ticketsAfter = integerEvidenceValue(e.tickets_after);
          const heldBefore = integerEvidenceValue(e.prize_held_before);
          const heldAfter = integerEvidenceValue(e.prize_held_after);
          const claimedBefore = integerEvidenceValue(e.prizes_claimed_before);
          const claimedAfter = integerEvidenceValue(e.prizes_claimed_after);
          const stack = integerEvidenceValue(e.prize_stack);
          return (
            ticketsBefore !== null &&
            ticketsBefore >= 1 &&
            ticketsAfter !== null &&
            ticketsAfter === ticketsBefore - 1 &&
            claimedBefore !== null &&
            claimedAfter !== null &&
            claimedAfter === claimedBefore + 1 &&
            stack !== null &&
            stack >= 1 &&
            heldBefore === 0 &&
            heldAfter !== null &&
            heldAfter === heldBefore + stack &&
            e.prize_delivered === "true" &&
            typeof e.prize_item_id === "string" &&
            e.prize_item_id.length > 0 &&
            typeof e.ticket_item_id === "string" &&
            e.ticket_item_id.length > 0 &&
            integerEvidenceValue(e.prize_level) === claimedBefore
          );
        },
      )
    );
  },
  name_entity: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.nameentityactions.cs - the subject, the horse
    // id, the requested name, the name read back and the Mod's own read-back verdict. The
    // entity's stored name IS the terminal, so the rule asks for exactly that: the terminal code,
    // the twelve keys, an entity that was unnamed before the call, and a read-back that matched.
    return (
      claim.reasonCode === "entity_named" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "owner_id",
          "location",
          "actor_tile",
          "horse_tile",
          "horse_owner_id",
          "horse_name",
          "horse_id",
          "name_before",
          "requested",
          "name_after",
          "name_matches_requested",
          "player_horse_name_updated",
        ],
        (e) =>
          typeof e.name_before === "string" &&
          e.name_before === "none" &&
          typeof e.name_matches_requested === "string" &&
          e.name_matches_requested === "true" &&
          typeof e.name_after === "string" &&
          e.name_after.length > 0 &&
          typeof e.requested === "string" &&
          e.name_after === e.requested,
      )
    );
  },
  toggle_animal_door: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.animaldooractions.cs:194-197 —
    // target;tile;building_type;animal_door_open_before;animal_door_open_after;
    // animal_door_open_changed;animal_door_amount_before;animal_door_amount_after.
    // The native seam returns void, so the ONLY proof the door moved is the observed flip; the
    // rule therefore requires the before/after pair AND the derived flag to agree.
    return (
      claim.reasonCode === "animal_door_toggled" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "building_type",
          "animal_door_open_before",
          "animal_door_open_after",
          "animal_door_open_changed",
          "animal_door_amount_before",
          "animal_door_amount_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          (e.animal_door_open_before === "true" || e.animal_door_open_before === "false") &&
          (e.animal_door_open_after === "true" || e.animal_door_open_after === "false") &&
          e.animal_door_open_before !== e.animal_door_open_after &&
          e.animal_door_open_changed === "true",
      )
    );
  },
  withdraw_silo_hay: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.silohaywithdrawactions.cs:96 —
    // target;item;silo_hay_before;silo_hay_after;silo_hay_decreased;carried_before;
    // carried_after;carried_hay_increased;inventory_inserted.
    // The transfer is two-sided, so the rule requires BOTH halves to be visible in the receipt and
    // not merely implied by the terminal code.
    return (
      claim.reasonCode === "silo_hay_taken" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "item",
          "silo_hay_before",
          "silo_hay_after",
          "silo_hay_decreased",
          "carried_before",
          "carried_after",
          "carried_hay_increased",
          "inventory_inserted",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.item === "(O)178" &&
          decremented(e.silo_hay_before, e.silo_hay_after) &&
          e.silo_hay_decreased === "true" &&
          incremented(e.carried_before, e.carried_after) &&
          e.carried_hay_increased === "true" &&
          e.inventory_inserted === "true",
      )
    );
  },
  use_obelisk: (claim) => {
    // The arrival is minted by the shared travel path (movementactions.cs), whose evidence is the
    // expected/actual destination pair. The tile is deliberately absent: the native layout chooses
    // the landing tile, so only the location can be asserted — the same rule the sibling
    // enter_mine / select_mine_elevator_floor terminals use.
    return (
      claim.reasonCode === "obelisk_arrived" &&
      declaredCompletionEvidence(
        claim.detail,
        ["expected", "actual"],
        (e) =>
          hasOpaqueEvidenceValue(e.expected) &&
          hasOpaqueEvidenceValue(e.actual) &&
          e.expected.split(":")[0] === e.actual.split(":")[0],
      )
    );
  },
  load_building_chest: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.buildingchestactions.cs — the chest identity
    // prefix (tile;location;target;building_type;building_origin;chest_id;branch) plus item;
    // held_stack_before;held_stack_after;chest_item_before;chest_item_after;chest_slots_before;
    // chest_slots_after;moved_count;released_count;required_count;chest_capacity_before;
    // item_accepted;native_accepted;native_refusal;native_menu_opened.
    //
    // The native branch returns a bool, so the bool is NOT the proof: the rule requires BOTH
    // observed halves of the quantised transfer (the chest gained exactly as many of the named
    // item as the held stack lost) and that the amount is a whole number of the conversion's
    // `required_count` quanta. `native_refusal` names which native data field's gate the
    // refusal belonged to; on a success it must be `none`.
    return (
      claim.reasonCode === "building_chest_loaded" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "tile",
          "location",
          "target",
          "building_type",
          "building_origin",
          "chest_id",
          "branch",
          "item",
          "held_stack_before",
          "held_stack_after",
          "chest_item_before",
          "chest_item_after",
          "chest_slots_before",
          "chest_slots_after",
          "moved_count",
          "released_count",
          "required_count",
          "chest_capacity_before",
          "item_accepted",
          "native_accepted",
          "native_refusal",
          "native_menu_opened",
        ],
        (e) => {
          const heldBefore = integerEvidenceValue(e.held_stack_before);
          const heldAfter = integerEvidenceValue(e.held_stack_after);
          const chestBefore = integerEvidenceValue(e.chest_item_before);
          const chestAfter = integerEvidenceValue(e.chest_item_after);
          const moved = integerEvidenceValue(e.moved_count);
          const released = integerEvidenceValue(e.released_count);
          const required = positiveIntegerEvidence(e.required_count);
          return (
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            e.branch === "load" &&
            hasOpaqueEvidenceValue(e.item) &&
            heldBefore !== null &&
            heldAfter !== null &&
            chestBefore !== null &&
            chestAfter !== null &&
            moved !== null &&
            moved > 0 &&
            released === moved &&
            heldBefore - heldAfter === moved &&
            chestAfter - chestBefore === moved &&
            required !== null &&
            moved % required === 0 &&
            integerEvidenceValue(e.chest_capacity_before) !== null &&
            e.item_accepted === "true" &&
            e.native_accepted === "true" &&
            e.native_refusal === "none" &&
            e.native_menu_opened === "false"
          );
        },
      )
    );
  },
  collect_building_chest_output: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.buildingchestactions.cs — the same chest
    // identity prefix plus item;chest_slots_before;chest_slots_after;chest_item_before;
    // chest_item_after;moved_count;carried_before;carried_after;native_accepted;
    // native_menu_opened.
    //
    // Collect auto-collects only a SINGLE stack, so a success must show the named stack leaving
    // the chest (its count and the chest's slot count both fell) AND the actor's inventory
    // gaining exactly that many of the same item; `native_menu_opened` must be false because the
    // >= 2-stack case is refused by name rather than handed to a container menu.
    return (
      claim.reasonCode === "building_chest_output_collected" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "tile",
          "location",
          "target",
          "building_type",
          "building_origin",
          "chest_id",
          "branch",
          "item",
          "chest_slots_before",
          "chest_slots_after",
          "chest_item_before",
          "chest_item_after",
          "moved_count",
          "carried_before",
          "carried_after",
          "native_accepted",
          "native_menu_opened",
        ],
        (e) => {
          const slotsBefore = integerEvidenceValue(e.chest_slots_before);
          const slotsAfter = integerEvidenceValue(e.chest_slots_after);
          const chestBefore = integerEvidenceValue(e.chest_item_before);
          const chestAfter = integerEvidenceValue(e.chest_item_after);
          const moved = integerEvidenceValue(e.moved_count);
          const carriedBefore = integerEvidenceValue(e.carried_before);
          const carriedAfter = integerEvidenceValue(e.carried_after);
          return (
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            e.branch === "collect" &&
            hasOpaqueEvidenceValue(e.item) &&
            slotsBefore !== null &&
            slotsAfter !== null &&
            chestBefore !== null &&
            chestAfter !== null &&
            moved !== null &&
            carriedBefore !== null &&
            carriedAfter !== null &&
            moved > 0 &&
            chestBefore - chestAfter === moved &&
            slotsAfter < slotsBefore &&
            carriedAfter - carriedBefore === moved &&
            e.native_accepted === "true" &&
            e.native_menu_opened === "false"
          );
        },
      )
    );
  },
  till_soil: (claim) => {
    // TWO TERMINALS, ONE POSTCONDITION. `soil_tilled` is the swing this request made; `soil_already_tilled` is the tile
    // that already carried HoeDirt, which the Mod answers from the same read its success is graded on
    // (`GameLocation.GetHoeDirtAtTile` non-null, farmhandexecutioncontroller.resourcetoolactions.cs:626-633). Measured
    // `round81`: thirty-one of them, every one a `succeeded` receipt the old row refused for carrying no `soil_tilled`.
    return (
      (claim.reasonCode === "soil_tilled" && hasTillSoilCompletionEvidence(claim.detail)) ||
      (claim.reasonCode === "soil_already_tilled" &&
        hasTilledSoilSettlementCompletionEvidence(claim.detail, "engine_flag:hoedirt=present"))
    );
  },
  water_crop: (claim) => {
    // THREE TERMINALS, ONE POSTCONDITION: the swing that watered it, and the two settlements where the tile already held
    // the outcome (already watered by an earlier pass, or a crop that needs no water today).
    return (
      (claim.reasonCode === "crop_watered" && hasWaterCropCompletionEvidence(claim.detail)) ||
      (claim.reasonCode === "crop_already_watered" &&
        hasWaterAlreadySatisfiedEvidence(claim.detail, "consumes:cropTargets")) ||
      (claim.reasonCode === "crop_needs_no_water" &&
        hasWaterAlreadySatisfiedEvidence(claim.detail, "consumes:cropTargets"))
    );
  },
  refill_watering_can: (claim) => {
    return claim.reasonCode === "watering_can_refilled" && hasRefillWateringCanCompletionEvidence(claim.detail);
  },
  dig_artifact_spot: (claim) => {
    return claim.reasonCode === "artifact_spot_dug" && hasDigArtifactSpotCompletionEvidence(claim.detail);
  },
  break_rock: (claim) => {
    // `rock_source_broken` is the source TRANSFORMED, and that is this action's completion boundary - the same
    // line the tree path draws: one swing that only damages is a completed swing (the Mod reports
    // `rock_source_damaged` with `state: succeeded`), but it has not yet removed the source, so it is not the
    // transition a completed task is recorded from. A multi-hit rock therefore needs as many dispatches as its
    // durability, and the last one is the one that counts.
    //
    // AND THE ROCK AN EARLIER NODE ALREADY BROKE. `rock_source_gone` is that same boundary answered from the tile the
    // request named, and the Mod prints WHAT makes the absence the outcome - `break_rock` is declared `Finishes` over
    // `rockSourceTargets`, so the empty tile is the row's own success rather than a target that moved
    // (`farmhandexecutioncontroller.resourcetoolactions.cs:308-324`). Measured `round81`: four of them, all refused.
    return (
      (claim.reasonCode === "rock_source_broken" && hasBreakRockSourceCompletionEvidence(claim.detail)) ||
      (claim.reasonCode === "rock_source_gone" &&
        hasGoneSourceSettlementCompletionEvidence(claim.detail, "consumes:rockSourceTargets"))
    );
  },
  clear_hoedirt: (claim) => {
    return claim.reasonCode === "hoedirt_cleared" && hasClearHoeDirtCompletionEvidence(claim.detail);
  },
  chop_tree: (claim) => {
    // THREE PHASES, ONE ROW, ONE ID. `tree_source_chopped` is the felling, `stump_cleared` is the felled phase the same
    // `treeChopSourceTargets` row carries (`stump`), and `isTreeSaplingSettledClaim` is the growing phase below
    // `Tree.treeStage` - each cleared by a request to this same action. `tree_chop_source_gone` is the bare-tile
    // settlement: the tree is gone AND so is its stump, which is the state every phase was asking for
    // (`farmhandexecutioncontroller.resourcetoolactions.cs`, `AnswerTreeChopSource`).
    return (
      (claim.reasonCode === "tree_source_chopped" && hasChopTreeSourceCompletionEvidence(claim.detail)) ||
      (claim.reasonCode === "stump_cleared" && hasClearFelledStumpCompletionEvidence(claim.detail)) ||
      isTreeSaplingSettledClaim(claim, {
        declaredCompletionEvidence,
        hasToolSelectionEvidence,
        hasStaminaConservationEvidence,
      }) ||
      (claim.reasonCode === "tree_chop_source_gone" &&
        hasGoneSourceSettlementCompletionEvidence(claim.detail, "consumes:treeChopSourceTargets"))
    );
  },
  place_wood_fence: (claim) => {
    return claim.reasonCode === "wood_fence_placed" && hasWoodFenceCompletionEvidence(claim.detail);
  },
  bait_crab_pot: (claim) => {
    return claim.reasonCode === "crab_pot_baited" && hasBaitCrabPotCompletionEvidence(claim.detail);
  },
  plant_seed: (claim) => {
    // farmhandexecutioncontroller.farmingconstructionactions.cs ExecutePlantSeed: the seed's own `placementAction`
    // planted the crop and the pack lost exactly one of it. These seven keys ARE the handler's success detail. It also
    // printed `slot`/`named_slot` - the slot the live pack answered and the index the plan named - which no reader
    // takes: not this row, not `factBrief.provedPackCounts` (it reads `item`/`inventory_after`), and not the handler's
    // own `PlantSeedStaleSlotTests`, which reads the pair off the two REFUSALS where the stale index is the story.
    // `declaredCompletionEvidence` refuses a field it was not told about, so those two keys made every real
    // `seed_planted` unreadable - round80's two successes were minted, the day counted `succeeded/seed_planted`, and
    // `plant_seed` never appeared in the admitted set. The pair was deleted from the producer, not declared here.
    return (
      claim.reasonCode === "seed_planted" &&
      declaredCompletionEvidence(
        claim.detail,
        ["location", "target", "tile", "item", "crop", "inventory_before", "inventory_after"],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasOpaqueEvidenceValue(e.item) &&
          hasOpaqueEvidenceValue(e.crop) &&
          decremented(e.inventory_before, e.inventory_after),
      )
    );
  },
  move_to_tile: (claim) => {
    // One terminal, two arrivals: see `hasMoveToTileCompletionEvidence` for the two shapes the Mod mints and the
    // radius both of them are bounded by.
    return claim.reasonCode === "target_reached" && hasMoveToTileCompletionEvidence(claim.detail);
  },
  enter_exit: (claim) =>
    // ONE id, TWO TERMINALS: the tile a caller names is the map's own DOOR or a plain warp, and the Mod mints
    // `enter_exit_completed` for the first and `travel_completed` for the second. Both are the same Warped
    // postcondition, so one shape reads both - and a receipt carrying the other half's terminal is still this action's.
    (claim.reasonCode === "enter_exit_completed" || claim.reasonCode === "travel_completed") &&
    hasDoorTransitionCompletionEvidence(claim.detail),
  ride_minecart: (claim) => {
    return claim.reasonCode === "minecart_ride_completed" && hasMinecartRideCompletionEvidence(claim.detail);
  },
  navigate_to_destination: (claim) => {
    return claim.reasonCode === "navigation_completed" && hasNavigationCompletionEvidence(claim.detail);
  },
  pickup_item: (claim) => {
    // ONE id, TWO TERMINALS: the row's own `kind` decided which engine seam answered, and each half keeps the shape it
    // always published - the object-layer click and the ground-chunk magnet are read from different facts.
    if (claim.reasonCode === "item_picked_up") return hasPickupItemCompletionEvidence(claim.detail);
    return claim.reasonCode === "forage_picked_up" && hasPickupForageCompletionEvidence(claim.detail);
  },
  fertilize_tile: (claim) => {
    return claim.reasonCode === "fertilizer_applied" && hasFertilizeTileCompletionEvidence(claim.detail);
  },
  place_crab_pot: (claim) => {
    return claim.reasonCode === "crab_pot_placed" && hasPlaceCrabPotCompletionEvidence(claim.detail);
  },
  machine_inspect: (claim) => {
    return claim.reasonCode === "machine_inspected" && hasMachineInspectCompletionEvidence(claim.detail);
  },
  machine_load: (claim) => {
    return claim.reasonCode === "machine_input_loaded" && hasMachineLoadCompletionEvidence(claim.detail);
  },
  machine_collect_output: (claim) => {
    return claim.reasonCode === "machine_output_collected" && hasMachineCollectOutputCompletionEvidence(claim.detail);
  },
  collect_animal_product: (claim) => {
    return claim.reasonCode === "animal_product_collected" && hasCollectAnimalProductCompletionEvidence(claim.detail);
  },
  feed_animal: (claim) => {
    return claim.reasonCode === "hay_placed_in_trough" && hasFeedAnimalCompletionEvidence(claim.detail);
  },
  talk_to_npc: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.npcactions.cs - location;target;npc;tile;
    // native_handled;dialogue_up_before;dialogue_up_after;dialogue_box_after;menu_open_after;
    // talked_to_today_before;talked_to_today_after;points_before;points_after;player_can_move_after.
    // The seam returns bool, so the raw handled flag proves nothing on its own: the rule also
    // requires the dialogue to have come UP - that is the world change - and it reports that the
    // actor is left NOT movable, which is the native end state rather than a hidden failure.
    return (
      claim.reasonCode === "talk_to_npc_talked" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "npc",
          "tile",
          "native_handled",
          "dialogue_up_before",
          "dialogue_up_after",
          "dialogue_box_after",
          "menu_open_after",
          "talked_to_today_before",
          "talked_to_today_after",
          "points_before",
          "points_after",
          "player_can_move_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.native_handled === "true" &&
          e.dialogue_up_before === "false" &&
          e.dialogue_up_after === "true" &&
          e.dialogue_box_after === "true",
      )
    );
  },
  use_item: (claim) => {
    return claim.reasonCode === "item_used" && hasUseItemCompletionEvidence(claim.detail);
  },
  harvest_crop: (claim) => {
    // farmhandexecutioncontroller.farmingconstructionactions.cs: ONE id, three terminals - the crop's own
    // `harvestMethod` decides which native path answered, and a dead crop is the scythe's whatever its method says.

    // THE HAND PICK: `crop_harvested`, read by the shared helper this row has always used.
    if (claim.reasonCode === "crop_harvested") return hasHarvestCropCompletionEvidence(claim.detail);
    // THE SCYTHE BRANCH: the crop left the HoeDirt AND the matching produce debris appeared - the native scythe
    // HARVEST branch never puts anything in the backpack, so inventory growth is not a postcondition here.
    //
    // `dead_crop_cleared` is the engine's OTHER scythe branch (HoeDirt.cs:732-735), which fires for a dead crop
    // alone: `Crop.harvest` refuses a dead crop outright (Crop.cs:484-491), so that branch destroys the crop and
    // drops nothing. Its one guarantee is `crop_removed`, and `crop_dead=true` says which branch ran - without
    // this rule the only action that can free a season-killed tile would record zero typed transitions.
    return (
      (claim.reasonCode === "scythe_crops_harvested" || claim.reasonCode === "dead_crop_cleared") &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "crop",
          "harvested_item",
          "crop_dead",
          "debris_before",
          "debris_after",
          "crop_removed",
          "stamina_before",
          "stamina_after",
          "stamina_delta",
          "expected_stamina_cost",
          "native_scythe",
          "tool_selected",
          "slot",
          "tool_before",
          "slot_before",
          "tool_restored",
        ],
        (e) => {
          const before = integerEvidenceValue(e.debris_before);
          const after = integerEvidenceValue(e.debris_after);
          const cleared = claim.reasonCode === "dead_crop_cleared";
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasBoundedNonemptyEvidenceValue(e.crop) &&
            hasToolSelectionEvidence(e, "scythe") &&
            // A harvest must name the produce it dropped; a clear must name that there is none, because a dead
            // crop yields nothing and "none" is the receipt's own word for that absence.
            (cleared ? e.harvested_item === "none" : hasOpaqueEvidenceValue(e.harvested_item)) &&
            before !== null &&
            after !== null &&
            // The two branches have different debris terminals: the harvest branch must have produced its drop,
            // the dead branch produces none at all.
            (cleared ? after === before : after > before) &&
            e.crop_removed === "true" &&
            e.crop_dead === (cleared ? "true" : "false") &&
            e.native_scythe === (cleared ? "false" : "true") &&
            hasStaminaConservationEvidence(e)
          );
        },
      )
    );
  },
  // ── The rest of the registered action surface (card CARD-P4-9-COMPLETION-EVIDENCE).
  // Every rule below is transcribed from the Mod site named in its comment: the terminal
  // reasonCode that handler mints and the evidence fields it writes on that exact terminal.
  // Where a handler mints the same completion in more than one place, the sites are listed
  // here and the rule admits exactly those shapes. No key, code or relation is invented.
  select_mine_elevator_floor: (claim) => {
    // farmhandexecutioncontroller.movementactions.cs:CompleteTravelAfterWarp:
    //   expected=<location>:<x>,<y>;actual=<location>:<x>,<y>[;level=<mineLevel>]
    // Floor 0 targets the mine-entrance MAP, so `level` is absent there; a generated
    // floor lands in a MineShaft and appends it. The landing TILE is native-chosen.
    return claim.reasonCode === "mine_elevator_floor_selected" && hasMineElevatorFloorCompletionEvidence(claim.detail);
  },
  ride_bus: (claim) => {
    // farmhandexecutioncontroller.busactions.cs:UpdateBusRide. The world owns the
    // departure; this terminal is the arrival it produced, so the two location facts and
    // the fare are the whole contract. `money_after` is read from the actor afterwards and
    // is reported, never asserted (a fare refund/reward may move it either way).
    return (
      claim.reasonCode === "bus_arrived" &&
      declaredCompletionEvidence(
        claim.detail,
        ["origin", "destination", "fare", "money_before", "money_after"],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.origin) &&
          hasBoundedNonemptyEvidenceValue(e.destination) &&
          e.origin !== e.destination &&
          integerEvidenceValue(e.fare) !== null &&
          integerEvidenceValue(e.money_before) !== null &&
          integerEvidenceValue(e.money_after) !== null,
      )
    );
  },
  use_raft: (claim) => {
    // farmhandexecutioncontroller.transportactions.cs:267-269: the native Raft.DoFunction
    // returns void, so the only proof the launch started is the rafting flag flipping.
    return (
      claim.reasonCode === "raft_launched" &&
      declaredCompletionEvidence(
        claim.detail,
        ["tile", "is_rafting", "stamina_before", "stamina_after"],
        (e) =>
          hasTileEvidenceValue(e.tile) &&
          e.is_rafting === "true" &&
          finiteEvidenceValue(e.stamina_before) !== null &&
          finiteEvidenceValue(e.stamina_after) !== null,
      )
    );
  },
  mount_transport: (claim) => {
    // farmhandexecutioncontroller.cs:1498-1502 UpdateActiveMountTransport. The settle reads
    // the rider's own mount (the native mount removes the horse from the location's
    // characters), so `mounted=true;mounting=false` is the producer's own success state.
    return (
      claim.reasonCode === "horse_mounted" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "horse_id", "mounted", "mounting"],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasOpaqueIdEvidenceValue(e.horse_id) &&
          e.mounted === "true" &&
          e.mounting === "false",
      )
    );
  },
  enter_mine: (claim) => {
    // Three producers, one meaning (`mine_entered`, the declared/reached level):
    //   farmhandexecutioncontroller.transportactions.cs:194 — ladder descent, synchronous:
    //     level=<level>;tile=<x>,<y>;from_level=<level>
    //   farmhandexecutioncontroller.transportactions.cs:232 — entrance, synchronous:
    //     level=<level>;tile=<x>,<y>
    //   farmhandexecutioncontroller.movementactions.cs:611-617 — the asynchronous Warped
    //     arrival, where the native layout owns the tile: expected=<loc>:<x>,<y>;
    //     actual=<loc>:<x>,<y>;level=<level>
    return claim.reasonCode === "mine_entered" && hasMineEntryCompletionEvidence(claim.detail);
  },
  use_mine_ladder: (claim) => {
    // Two producers, one meaning (`mine_left`, the actor is out of the mine):
    //   farmhandexecutioncontroller.transportactions.cs — the answer performed the warp in the same call:
    //     from=<loc>:<level>;question=ExitMine;response=Leave;ladder=<x>,<y>;actual=<loc>:<x>,<y>
    //   farmhandexecutioncontroller.movementactions.cs — the asynchronous Warped arrival, where the
    //     destination map is the assertion: expected=<loc>:<x>,<y>;actual=<loc>:<x>,<y>
    return claim.reasonCode === "mine_left" && hasMineExitCompletionEvidence(claim.detail);
  },
  express_emote: (claim) => {
    // farmhandexecutioncontroller.expressionactions.cs:82-90: Farmer.doEmote arms the
    // animation synchronously, so `native_dispatched=true` under this terminal is the
    // departure proof. The animation's own completion is not a terminal fact.
    //
    // `stale_reading_accepted_by` is OPTIONAL because it is written only when the caller's reading was behind
    // (`staleReadingBy > 0`, expressionactions.cs:45) - an expression changes nothing, so a stale reading is accepted
    // there and the receipt says how far behind it was. It was undeclared, and a field the row does not know refuses
    // the whole receipt: a delivered emote on a stale reading would have proved nothing
    // (`StaleReadingIsNotAStaleIntentGate` drives exactly that shape).
    return (
      claim.reasonCode === "emote_started" &&
      declaredCompletionEvidence(
        claim.detail,
        ["emote", "native_dispatched"],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.emote) &&
          e.native_dispatched === "true" &&
          (e.stale_reading_accepted_by === undefined || positiveIntegerEvidence(e.stale_reading_accepted_by) !== null),
        ["stale_reading_accepted_by"],
      )
    );
  },
  face_direction: (claim) => {
    // farmhandexecutioncontroller.movementactions.cs:800-808: the actor re-reads its own
    // FacingDirection, so the emitted direction is the frozen enum spelling.
    //
    // `moving` IS PART OF THE CLAIM, not decoration: `Character.MovePosition` faces the direction it steps on every
    // movement tick (`Character.cs:851-935`), so a facing applied mid-walk is the walk's own on the next step and the
    // receipt says so (`movementactions.cs:1357-1360`). It was missing from this list, and a field the row does not
    // declare refuses the whole receipt - so no real `actor_facing_matches` could complete
    // (`a_success_evidence_field_carries_a_value_the_contract_can_read`).
    return (
      claim.reasonCode === "actor_facing_matches" &&
      declaredCompletionEvidence(
        claim.detail,
        ["direction", "moving"],
        (e) =>
          (e.direction === "up" || e.direction === "right" || e.direction === "down" || e.direction === "left") &&
          booleanEvidenceValue(e.moving),
      )
    );
  },
  sit_seat: (claim) => {
    // farmhandexecutioncontroller.postureactions.cs `ExecuteSitSeat`: the terminal is minted only when the actor re-reads
    // `IsSitting()` AND its own `sittingFurniture` is the piece the request named, with `seated_before`/`seated_after`
    // read around `BeginSitting` and `sitting_direction` read off the seat. `tile` and `location` are declared because
    // the receipt writes them beside it, and a field this row does not know refuses the whole receipt.
    //
    // TWO SHAPES ARE COMPLETIONS, and the second is not a shortcut: a repeat of an already-satisfied request answers
    // `seated` with `already_seated=true` and nothing else (the shape `equip_wearable` uses), because a retried request
    // must not read as a new act.
    return (
      claim.reasonCode === "seated" &&
      (hasSeatedCompletionEvidence(claim.detail) || hasAlreadySeatedCompletionEvidence(claim.detail))
    );
  },
  stand_up: (claim) => {
    // farmhandexecutioncontroller.postureactions.cs `RequestLocalStandUp`: `stood_up` is minted only when `IsSitting()`
    // reads false after `StopSitting(animate: false)`, and `native_dispatched=true` says the native call was reached.
    // The `stood_up_before`/`stood_up_after` pair is the same member read on both sides of the native call.
    return (
      claim.reasonCode === "stood_up" &&
      declaredCompletionEvidence(
        claim.detail,
        ["stood_up_before", "stood_up_after", "native_dispatched"],
        (e) =>
          booleanEvidenceValue(e.stood_up_before) &&
          booleanEvidenceValue(e.stood_up_after) &&
          e.stood_up_before === "false" &&
          e.stood_up_after === "true" &&
          e.native_dispatched === "true",
        ["stale_reading_accepted_by"],
      )
    );
  },
  hold_up_item: (claim) => {
    // farmhandexecutioncontroller.postureactions.cs `RequestLocalHoldUpItem`: `showCarrying` returns void, so the proof is
    // the sprite's own `mostRecentlyGrabbedItem` read before and after - `held_item_after` is that id and it must be the
    // item the body holds, while `held_item_before` is `none` or the previously raised id.
    return (
      claim.reasonCode === "item_held_up" &&
      declaredCompletionEvidence(
        claim.detail,
        ["item", "sitting", "moving", "held_item_before", "held_item_after"],
        (e) =>
          hasOpaqueEvidenceValue(e.item) &&
          e.sitting === "false" &&
          e.moving === "false" &&
          isNoneOrOpaqueEvidenceValue(e.held_item_before) &&
          e.held_item_after === e.item,
        ["stale_reading_accepted_by"],
      )
    );
  },
  accompany_player: (claim) => {
    // TWO SHAPES, and the second is the already-satisfied repeat the posture pair also has: `RequestLocalAccompanyPlayer`
    // answers `beside_player` with `already_beside=true` without walking anywhere, which is a completion and not a no-op.
    return (
      claim.reasonCode === "beside_player" &&
      (hasBesidePlayerEvidence(claim.detail) || hasAlreadyBesideEvidence(claim.detail))
    );
  },
  interact_npc_with_item: (claim) => {
    // Two terminals, both real completions of "offer an item to an NPC"
    // (farmhandexecutioncontroller.machinesanimalsitemsactions.cs):
    //   :768-769 — a matching unsatisfied delivery quest was completed: quest_item_delivered;
    //   :888-889 — otherwise the gift path: gift_given.
    return (
      (claim.reasonCode === "gift_given" && hasGiftGivenCompletionEvidence(claim.detail)) ||
      (claim.reasonCode === "quest_item_delivered" && hasQuestItemDeliveredCompletionEvidence(claim.detail))
    );
  },
  pet_animal: (claim) => {
    // TWO TERMINALS, ONE ACTION, and the row's own `kind` decides which one it settles with.
    //
    // farmhandexecutioncontroller.cs:1524-1529 UpdateActivePet: the native petting callback records the day AND grants
    // friendship, and both are re-read before `pet_completed`.
    if (claim.reasonCode === "pet_completed") {
      return declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "pet_day",
          "friendship_before",
          "friendship_after",
          "day_recorded",
          "friendship_callback",
        ],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          integerEvidenceValue(e.pet_day) !== null &&
          integerEvidenceValue(e.friendship_before) !== null &&
          integerEvidenceValue(e.friendship_after) !== null &&
          e.day_recorded === "true" &&
          e.friendship_callback === "true",
      );
    }
    // RequestLocalFarmAnimalPet/ExecutePetFarmAnimal: `animal.pet(Game1.player)` mutates synchronously, and the terminal
    // reads the engine's own `wasPet` marker plus the friendship delta and the happiness pair before it answers
    // `farm_animal_petted`.
    return (
      claim.reasonCode === "farm_animal_petted" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "animal",
          "type",
          "tile",
          "friendship_before",
          "friendship_after",
          "friendship_floor",
          "happiness_before",
          "happiness_after",
          "was_auto_pet_before",
          "was_pet",
          "time_of_day",
        ],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueIdEvidenceValue(e.target) &&
          integerEvidenceValue(e.animal) !== null &&
          hasBoundedNonemptyEvidenceValue(e.type) &&
          hasTileEvidenceValue(e.tile) &&
          integerEvidenceValue(e.friendship_before) !== null &&
          integerEvidenceValue(e.friendship_after) !== null &&
          integerEvidenceValue(e.friendship_floor) !== null &&
          integerEvidenceValue(e.happiness_before) !== null &&
          integerEvidenceValue(e.happiness_after) !== null &&
          (e.was_auto_pet_before === "true" || e.was_auto_pet_before === "false") &&
          e.was_pet === "true" &&
          integerEvidenceValue(e.time_of_day) !== null,
      )
    );
  },
  sleep: (claim) => {
    // SleepAndAdvanceDayLifecycle.cs:835-853 Finish("passed", "day_advanced", settlement).
    // This terminal is read by field membership, not by the shared key/value parser: the
    // lifecycle's BuildReceiptEvidence (:863-894) appends its settlement block to a base
    // list that already carries `topology`, so the emitted detail has a DUPLICATE key and
    // the duplicate-rejecting parser cannot read it. The rule therefore matches the
    // producer's own terminal markers exactly; `day_started_observed=true` is the one the
    // lifecycle gates the `passed` terminal on (DecideDayStart => Confirmed).
    return claim.reasonCode === "day_advanced" && hasDayAdvancedCompletionEvidence(claim.detail);
  },
  break_resource_clump: (claim) => {
    // farmhandexecutioncontroller.farmingconstructionactions.cs ExecuteBreakResourceClump: the clump is re-resolved by
    // its own opaque identity after the swings and `clump_removed` is exactly "it left location.resourceClumps";
    // `drop_observed` is the item-carrying debris the destroying swing left behind. Both are read from the location
    // after the native call, and both are required - a clump that survived the swing cap settles `Uncertain`.
    return claim.reasonCode === "clump_broken" && hasBreakResourceClumpCompletionEvidence(claim.detail);
  },
  npc_relationship: (claim) => {
    // farmhandexecutioncontroller.machinesanimalsitemsactions.cs:574-578: a read-only
    // inspection that mints Succeeded from the live Friendship it just read.
    return (
      claim.reasonCode === "npc_relationship_inspected" &&
      declaredCompletionEvidence(
        claim.detail,
        ["location", "target", "tile", "npc", "points", "status", "talked_to_today", "gifts_today", "gifts_this_week"],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasOpaqueEvidenceValue(e.npc) &&
          signedIntegerEvidenceValue(e.points) !== null &&
          hasOpaqueEvidenceValue(e.status) &&
          (e.talked_to_today === "true" || e.talked_to_today === "false") &&
          integerEvidenceValue(e.gifts_today) !== null &&
          integerEvidenceValue(e.gifts_this_week) !== null,
      )
    );
  },
  equip_wearable: (claim) => {
    // farmhandexecutioncontroller.actorstateactions.cs, RequestLocalEquipWearable: `wearable_already_equipped` is the
    // repeat of a satisfied request (answered BEFORE the staleness check, because a repeat describes the pre-state) and
    // `wearable_equipped` is the swap that landed. Both are deterministic successes. The bag slot travels as TWO facts
    // because it is two: `named_slot` is the index the plan observed and `slot` is the one the live pack answered, since
    // a sibling node of the same plan may have re-packed the pack in between. `body_slot` is the equipment ADDRESS - it
    // comes from the request's target id and is never re-resolved.
    return (
      (claim.reasonCode === "wearable_already_equipped" &&
        declaredCompletionEvidence(
          claim.detail,
          ["body_slot", "named_slot", "requested", "occupant", "moved"],
          (e) =>
            isWearableBodySlot(e.body_slot) &&
            validSlot(e.named_slot) &&
            hasOpaqueEvidenceValue(e.requested) &&
            e.occupant === e.requested &&
            e.moved === "false",
        )) ||
      (claim.reasonCode === "wearable_equipped" &&
        declaredCompletionEvidence(
          claim.detail,
          [
            "body_slot",
            "slot",
            "named_slot",
            "requested",
            "occupant_before",
            "occupant_after",
            "displaced",
            "pack_slot_after",
          ],
          (e) =>
            isWearableBodySlot(e.body_slot) &&
            validSlot(e.slot) &&
            validSlot(e.named_slot) &&
            hasOpaqueEvidenceValue(e.requested) &&
            isNoneOrOpaqueEvidenceValue(e.occupant_before) &&
            e.occupant_after === e.requested &&
            isNoneOrOpaqueEvidenceValue(e.displaced) &&
            isNoneOrOpaqueEvidenceValue(e.pack_slot_after),
        ))
    );
  },
  unequip_wearable: (claim) => {
    // farmhandexecutioncontroller.actorstateactions.cs:297-303 (the slot is already
    // empty) and :374-379 (the wearable landed in the named destination slot).
    return (
      (claim.reasonCode === "wearable_already_unequipped" &&
        declaredCompletionEvidence(
          claim.detail,
          ["body_slot", "destination_slot", "occupant", "moved"],
          (e) =>
            isWearableBodySlot(e.body_slot) &&
            validSlot(e.destination_slot) &&
            e.occupant === "none" &&
            e.moved === "false",
        )) ||
      (claim.reasonCode === "wearable_unequipped" &&
        declaredCompletionEvidence(
          claim.detail,
          [
            "body_slot",
            "destination_slot",
            "occupant_before",
            "occupant_after",
            "removed",
            "destination_before",
            "destination_after",
            "landed",
          ],
          (e) =>
            isWearableBodySlot(e.body_slot) &&
            validSlot(e.destination_slot) &&
            isNoneOrOpaqueEvidenceValue(e.occupant_before) &&
            e.occupant_after === "none" &&
            hasOpaqueEvidenceValue(e.removed) &&
            e.destination_before === "none" &&
            e.destination_after === e.removed &&
            e.landed === "true",
        ))
    );
  },
  dismount_transport: (claim) => {
    // farmhandexecutioncontroller.actorstateactions.cs:439-446: the frozen postcondition
    // is `!who.isRidingHorse()` re-read after the native Horse.dismount call.
    return (
      claim.reasonCode === "transport_dismounted" &&
      declaredCompletionEvidence(
        claim.detail,
        ["horse_id", "location", "tile", "riding_before", "mounting_before", "riding_after", "mount_after"],
        (e) =>
          hasOpaqueIdEvidenceValue(e.horse_id) &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasTileEvidenceValue(e.tile) &&
          (e.riding_before === "true" || e.riding_before === "false") &&
          (e.mounting_before === "true" || e.mounting_before === "false") &&
          e.riding_after === "false" &&
          e.mount_after === "false",
      )
    );
  },
  use_warp_item: (claim) => {
    // farmhandexecutioncontroller.movementactions.cs:574/589-590: the totem's landing tile
    // is chosen inside the game's own delayed callback, so the reached destination
    // LOCATION is the postcondition — the same rule use_obelisk already follows.
    return (
      claim.reasonCode === "warp_item_arrived" &&
      declaredCompletionEvidence(
        claim.detail,
        ["expected", "actual"],
        (e) =>
          hasOpaqueEvidenceValue(e.expected) &&
          hasOpaqueEvidenceValue(e.actual) &&
          e.expected.split(":")[0] === e.actual.split(":")[0],
      )
    );
  },
  pan_ore: (claim) => {
    // farmhandexecutioncontroller.itemtileactions.cs:531-554: success is the panning site
    // advancing plus the native TimesPanned stat incrementing in the same call.
    return (
      claim.reasonCode === "ore_panned" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "slot",
          "tool",
          "tile",
          "location",
          "site_before",
          "site_after",
          "site_moved",
          "times_panned_before",
          "times_panned_after",
          "pan_output_overflow",
          "inventory_slots_before",
          "inventory_slots_after",
          "inventory_units_before",
          "inventory_units_after",
          "tool_selected",
          "tool_before",
          "slot_before",
          "tool_restored",
        ],
        (e) => {
          const before = integerEvidenceValue(e.times_panned_before);
          const after = integerEvidenceValue(e.times_panned_after);
          return (
            validSlot(e.slot) &&
            hasOpaqueEvidenceValue(e.tool) &&
            hasToolSelectionEvidence(e, "pan") &&
            hasTileEvidenceValue(e.tile) &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            // The panning site is a live, non-zero tile before the pan (the admission refuses
            // Point.Zero) and the native call clears it afterwards.
            hasTileEvidenceValue(e.site_before) &&
            hasTileEvidenceValue(e.site_after) &&
            e.site_moved === "true" &&
            before !== null &&
            after !== null &&
            after === before + 1 &&
            (e.pan_output_overflow === "true" || e.pan_output_overflow === "false") &&
            integerEvidenceValue(e.inventory_slots_before) !== null &&
            integerEvidenceValue(e.inventory_slots_after) !== null &&
            integerEvidenceValue(e.inventory_units_before) !== null &&
            integerEvidenceValue(e.inventory_units_after) !== null
          );
        },
      )
    );
  },
  claim_mail_attachment: (claim) => {
    // farmhandexecutioncontroller.itemtileactions.cs:785-805: `claimed` is exactly
    // `mail_removed && mail_recorded` (the queue lost this letter and the mail registry
    // holds it). The letter-menu and inventory facts are reported, never asserted.
    return (
      claim.reasonCode === "mail_claimed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "location",
          "mail_id",
          "mail_content_known",
          "mail_has_attachment",
          "mail_attachment_commands",
          "mail_recorded_natively",
          "pending_before",
          "pending_after",
          "mail_removed",
          "mail_recorded",
          "letter_opened",
          "letter_closed",
          "collection_overflow_pending",
          "mail_salvage_inventory_units",
          "mail_salvage_debris_units",
          "inventory_slots_before",
          "inventory_slots_after",
          "inventory_units_before",
          "inventory_units_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasBoundedNonemptyEvidenceValue(e.mail_id) &&
          booleanEvidenceValue(e.mail_content_known) &&
          booleanEvidenceValue(e.mail_has_attachment) &&
          integerEvidenceValue(e.mail_attachment_commands) !== null &&
          booleanEvidenceValue(e.mail_recorded_natively) &&
          integerEvidenceValue(e.pending_before) !== null &&
          integerEvidenceValue(e.pending_after) !== null &&
          e.mail_removed === "true" &&
          e.mail_recorded === "true" &&
          booleanEvidenceValue(e.letter_opened) &&
          booleanEvidenceValue(e.letter_closed) &&
          booleanEvidenceValue(e.collection_overflow_pending) &&
          integerEvidenceValue(e.inventory_slots_before) !== null &&
          integerEvidenceValue(e.inventory_slots_after) !== null &&
          integerEvidenceValue(e.inventory_units_before) !== null &&
          integerEvidenceValue(e.inventory_units_after) !== null,
      )
    );
  },
  water_pet_bowl: (claim) => {
    // farmhandexecutioncontroller.petbowlactions.cs:112-115: the native watering path ran
    // and the bowl's own watered flag flipped. Same embodied-conservation clause as
    // water_crop, because it runs the same native tool path.
    return claim.reasonCode === "pet_bowl_watered" && hasWateringToolCompletionEvidence(claim.detail);
  },
  water_slime_hutch_trough: (claim) => {
    // farmhandexecutioncontroller.slimehutchtroughactions.cs:135-138: same native tool
    // path and same evidence shape as water_pet_bowl.
    return claim.reasonCode === "slime_hutch_trough_watered" && hasWateringToolCompletionEvidence(claim.detail);
  },
  dismiss_modal: (claim) => {
    // farmhandexecutioncontroller.modalactions.cs DescribeDismissalOutcome: the native close ran, and the receipt
    // names what it left behind. `has_more_pages`/`next_modal_type` are OPTIONAL because a dismissal that the
    // engine's own continuation follows (`closeDialogue` invokes `Game1.afterDialogues`, DialogueBox.cs:243-248) is
    // still a success with a different shape, and `text` is optional because only a DialogueBox has anything to
    // quote. `clearing` is the shipping commit's own state: its close is driven inside the menu's outro
    // (ShippingMenu.cs:380-428), so the menu is still mounted when the receipt is minted.
    //
    // AND WHAT IT CLOSED, IN THE TERMS THE HOLD USES. `closed_modal_type` is the menu this close settled and
    // `owned_by` is WHO held it (`none`, or the execution whose modal lease made it that action's own) - the same
    // lease the body hold publishes as `action_owned=`, stated once on the other side of the same request. Measured
    // `round95`: `cut_weeds` was refused `actor_held_by_modal` for a `DialogueBox` with `action_owned=false`, and no
    // receipt in the vocabulary could ever say the dismissal it asked for was of a modal nobody owned.
    //
    // `advance_skipped` is the DialogueBox close's own honest half, and it is why the field is optional: a close does
    // not PRESENT the pages the box still held (`closeDialogue` exits the menu, DialogueBox.cs:192-249), so the
    // remaining pages and the `DialogueLine.SideEffects` they own are lost where the pager's advance would have run
    // them. Only the dialogue path can state it; an operation menu has no presentation to skip.
    //
    // AND THE LATCH'S OWN TERMINAL. farmhandexecutioncontroller.modalactions.cs:353-359 answers a SECOND dismiss of a
    // shipping commit already under way with `settlement_commit_in_progress` instead of re-entering `okClicked`,
    // because re-entry re-arms the outro fade. That reason code means "the commit is ALREADY being driven", never
    // "you dismissed something" - which is why `dismissed=false` is REQUIRED there and not merely tolerated: a caller
    // that reads `dismissed` as the answer to its request must see the false. Without this arm the latch's two
    // terminals were readable on only one side, so a receipt-backed re-ask (the recovery path for a dismiss whose
    // response timed out) landed as a succeeded receipt with zero typed transitions.
    //
    // AND THE SUCCESS THAT IS A SETTLEMENT, NOT A DISMISSAL. A dismiss that finds no modal answers
    // `nothing_to_dismiss` (`farmhandexecutioncontroller.modalactions.cs:84`). No close ran, nothing was cleared, and
    // half of this action's own declared postcondition is absent - the descriptor declares
    // `mintsPostcondition("modal_dismissed")` beside `WRITES_EFFECT` (`action-registry.ts`,
    // MOD_DESCRIPTOR_REQUIREMENTS), and a no-op writes no effect. So the outcome keeps its own name and is never read as
    // the dismissal.
    //
    // IT IS STILL THE REQUEST'S END STATE, and the receipt says WHICH FACT MAKES IT ONE rather than leaving a bracket of
    // zeroes: the Mod writes the same `settled_by=` warrant the tile-target seam prints
    // (`TileTargetSettledBy.EngineFlag("activeClickableMenu", "none")`), naming the engine's own field and its value.
    // Measured `round80`: three real dismissals of a box the engine had already closed were counted as succeeded
    // receipts that proved nothing (`succeeded_receipt_without_its_own_postcondition`), so the day's purpose was
    // unproven over work that had genuinely been asked for and was genuinely done.
    //
    // A RECEIPT THAT SAYS ONLY `modal=none` IS STILL REFUSED, and that is the difference the warrant draws: an absence
    // on its own is the evidence for itself, which is what `round77` published. `a_completion_contract_names_what_the
    // _action_answers` (host/src/stardew-completion-contract-mintability.test.ts) holds both readings.
    return (
      (claim.reasonCode === "modal_dismissed" &&
        declaredCompletionEvidence(
          claim.detail,
          ["modal_type", "dismissed", "closed_modal_type", "owned_by", "close_effect"],
          (e) =>
            hasOpaqueEvidenceValue(e.modal_type) &&
            e.dismissed === "true" &&
            e.closed_modal_type === e.modal_type &&
            hasModalOwnerEvidenceValue(e.owned_by) &&
            (e.close_effect === "native_dialogue_close" ||
              e.close_effect === "pure_cancel" ||
              e.close_effect === "engine_shipping_commit" ||
              e.close_effect === "event_advancing_menu_close") &&
            (e.has_more_pages === undefined || booleanEvidenceValue(e.has_more_pages)) &&
            (e.next_modal_type === undefined || isNoneOrOpaqueEvidenceValue(e.next_modal_type)) &&
            (e.advance_skipped === undefined || booleanEvidenceValue(e.advance_skipped)),
          ["text", "has_more_pages", "next_modal_type", "clearing", "advance_skipped"],
        )) ||
      (claim.reasonCode === "settlement_commit_in_progress" &&
        declaredCompletionEvidence(
          claim.detail,
          ["modal_type", "dismissed", "closed_modal_type", "owned_by", "close_effect", "commit_already_driven"],
          (e) =>
            hasOpaqueEvidenceValue(e.modal_type) &&
            e.dismissed === "false" &&
            e.closed_modal_type === e.modal_type &&
            hasModalOwnerEvidenceValue(e.owned_by) &&
            e.close_effect === "engine_shipping_commit" &&
            e.commit_already_driven === "true" &&
            (e.clearing === undefined || booleanEvidenceValue(e.clearing)),
          ["text", "clearing"],
        )) ||
      (claim.reasonCode === "nothing_to_dismiss" &&
        declaredCompletionEvidence(
          claim.detail,
          ["modal", "settled_by"],
          (e) => e.modal === "none" && e.settled_by === "engine_flag:activeClickableMenu=none",
        ))
    );
  },
  answer_dialogue: (claim) => {
    // farmhandexecutioncontroller.modalactions.cs:255-260: the native answer was accepted
    // and the dialogue's own outro started.
    return (
      claim.reasonCode === "answer_dialogue_answered" &&
      declaredCompletionEvidence(
        claim.detail,
        ["modal_type", "question", "response_key", "native_answered", "outro_started", "postcondition"],
        (e) =>
          e.modal_type === "DialogueBox" &&
          e.question === "true" &&
          hasBoundedNonemptyEvidenceValue(e.response_key) &&
          e.native_answered === "true" &&
          e.outro_started === "true" &&
          e.postcondition === "dialogue_outro_started",
      )
    );
  },
  respond_level_up: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.modalactions.cs:RequestLocalRespondLevelUp —
    // modal_type;skill;level;is_profession;chosen_profession;remaining_new_levels;pair_settled;
    // profession_settled;menu_closed. The Mod mints `level_up_resolved` only when
    // `pairSettled && professionSettled && !menu.isActive`, and it writes the SAME evidence under
    // `level_up_postcondition_unavailable` when those do not hold — so the terminal code is what
    // separates a resolved menu from an unresolved one, not the shape.
    //
    // All three conjuncts are now readable, which is the point of a completion rule: `menu_closed` is
    // the menu's own active flag re-read after the settlement, and `pair_settled`/`profession_settled`
    // are the engine's own re-reads of the two things the settlement claims to have done
    // (`!actor.newLevels.Contains(pair)`, `!actor.professions.Contains(chosen) || !isProfession`).
    // Before those two were published the rule agreed with the receipt on everything EXCEPT the two
    // facts the success condition turns on — it had to trust the producer for exactly those.
    //
    // What the rule still restates from the shape: the modal was the LevelUpMenu, the settled pair is
    // integral, and the branch the receipt names agrees with the kind of menu it settled
    // (`is_profession=true` names a profession and an ordinary level names `none` — the one reading that
    // would otherwise claim a profession write that never happened).
    //
    // A LevelUpMenu has no pure-cancel path (`cleanupBeforeExit -> okButtonClicked` grants the perk), so
    // `menu_closed` is not decoration: it is the only statement in the receipt that the thing which grants
    // levels stopped showing.
    //
    // THE PAIR THE CALLER MUST NAME IS A PROJECTION, AND THAT IS A DIFFERENT OWNER: the Mod publishes pending pairs
    // (`pendingLevelUps` / `pendingLevelUpChoices`), while a STANDING menu's pair lives in `LevelUpMenu`'s private
    // `currentSkill`/`currentLevel` and is projected nowhere; `RemoveLevelFromLevelList` drops the `newLevels` entry the
    // moment the engine settles it, before `activeClickableMenu` stops being that menu - a projection fact, not this rule.
    return (
      (claim.reasonCode === "level_up_resolved" &&
        declaredCompletionEvidence(
          claim.detail,
          [
            "modal_type",
            "skill",
            "level",
            "is_profession",
            "chosen_profession",
            "remaining_new_levels",
            "pair_settled",
            "profession_settled",
            "menu_closed",
          ],
          (e) =>
            e.modal_type === "LevelUpMenu" &&
            integerEvidenceValue(e.skill) !== null &&
            positiveIntegerEvidence(e.level) !== null &&
            booleanEvidenceValue(e.is_profession) &&
            (e.is_profession === "true"
              ? integerEvidenceValue(e.chosen_profession) !== null
              : e.chosen_profession === "none") &&
            integerEvidenceValue(e.remaining_new_levels) !== null &&
            e.pair_settled === "true" &&
            e.profession_settled === "true" &&
            e.menu_closed === "true",
        )) ||
      (claim.reasonCode === "nothing_to_answer" &&
        declaredCompletionEvidence(
          claim.detail,
          ["modal", "settled_by"],
          (e) => e.modal === "none" && e.settled_by === "engine_flag:activeClickableMenu=none",
        ))
    );
  },
  chest_store: (claim) => {
    // farmhandexecutioncontroller.containeractions.cs:107-113: the chest took the whole stack,
    // the player slot released that same item, and the chest gained exactly the held stack.
    //
    // `source_slot` IS DECLARED BECAUSE THE PRODUCER WRITES IT AND THE ACTION'S OWN ARGUMENT MEANING NAMES IT
    // (`FarmhandActionDefinitions.ChestStoreItemMeaning`: "the receipt's `source_slot` names which one moved"). It was
    // missing from this list, and `declaredCompletionEvidence` refuses a field it was not told about - so every real
    // `chest_store` success was unreadable for carrying a fact this row had never been taught
    // (`a_success_evidence_field_carries_a_value_the_contract_can_read`).
    return (
      claim.reasonCode === "chest_stored" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "container",
          "item",
          "source_slot",
          "player_stack_before",
          "player_stack_after",
          "source_consumed",
          "chest_stack_before",
          "chest_stack_after",
          "native_menu_opened",
        ],
        (e) => {
          const playerBefore = integerEvidenceValue(e.player_stack_before);
          const chestBefore = integerEvidenceValue(e.chest_stack_before);
          const chestAfter = integerEvidenceValue(e.chest_stack_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            isStorageContainerKind(e.container) &&
            hasOpaqueEvidenceValue(e.item) &&
            validSlot(e.source_slot) &&
            playerBefore !== null &&
            integerEvidenceValue(e.player_stack_after) !== null &&
            e.source_consumed === "true" &&
            chestBefore !== null &&
            chestAfter !== null &&
            chestAfter === chestBefore + playerBefore &&
            e.native_menu_opened === "false"
          );
        },
      )
    );
  },
  chest_retrieve: (claim) => {
    // farmhandexecutioncontroller.containeractions.cs:192-196: the whole stack left the chest
    // (`leftover is null`) and the same amount entered the backpack. The stack size itself is
    // not in the receipt, so both observed deltas are required and must agree.
    return (
      claim.reasonCode === "chest_retrieved" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "container",
          "item",
          "chest_stack_before",
          "chest_stack_after",
          "inventory_before",
          "inventory_after",
          "native_menu_opened",
          "leftover_returned",
        ],
        (e) => {
          const chestBefore = integerEvidenceValue(e.chest_stack_before);
          const chestAfter = integerEvidenceValue(e.chest_stack_after);
          const inventoryBefore = integerEvidenceValue(e.inventory_before);
          const inventoryAfter = integerEvidenceValue(e.inventory_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            isStorageContainerKind(e.container) &&
            hasOpaqueEvidenceValue(e.item) &&
            chestBefore !== null &&
            chestAfter !== null &&
            inventoryBefore !== null &&
            inventoryAfter !== null &&
            chestAfter < chestBefore &&
            inventoryAfter > inventoryBefore &&
            chestBefore - chestAfter === inventoryAfter - inventoryBefore &&
            e.native_menu_opened === "false" &&
            e.leftover_returned === "false"
          );
        },
      )
    );
  },
  harvest_tree_moss: (claim) =>
    isHarvestTreeMossClaim(claim, {
      declaredCompletionEvidence,
      hasToolSelectionEvidence,
      hasStaminaConservationEvidence,
    }),
  plant_sapling: (claim) => {
    // farmhandexecutioncontroller.farmingconstructionactions.cs:386-394: the native placement
    // ran, a Tree now stands on the tile, and the backpack lost exactly one sapling.
    return (
      claim.reasonCode === "sapling_planted" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "item",
          "slot",
          "named_slot",
          "tree_type",
          "inventory_before",
          "inventory_after",
          "native_placement",
        ],
        (e) =>
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasOpaqueEvidenceValue(e.item) &&
          validSlot(e.slot) &&
          validSlot(e.named_slot) &&
          e.tree_type !== "none" &&
          hasOpaqueEvidenceValue(e.tree_type) &&
          decremented(e.inventory_before, e.inventory_after) &&
          e.native_placement === "true",
      )
    );
  },
  sweep_scythe: (claim) => {
    // farmhandexecutioncontroller.resourcetoolactions.cs ExecuteSweepScythe: ONE native swing drove the engine's own arc
    // (MeleeWeapon.DoDamage once per animation index) and the named tile moved. The arc counts are a MEASUREMENT of the
    // tiles the six rectangles sampled, never a promise about what the swing would reach, and nothing here claims a
    // monster hit: six evaluations are not vanilla's seven.
    return claim.reasonCode === "scythe_sweep_cut" && hasSweepScytheCompletionEvidence(claim.detail);
  },
  cut_weeds: (claim) => {
    // farmhandexecutioncontroller.resourcetoolactions.cs ExecuteCutWeeds: the native weed branch reported the cut
    // AND the map entry left the world; the handler selected the scythe its own registration claims and put the
    // actor's selection back, which is the only place `tool_restored` is written.
    //
    // AND THE WEED AN EARLIER NODE ALREADY CUT. `weed_target_gone` is a tile that holds nothing, answered under the
    // catalogue's own claim that `cut_weeds` finishes over `weedTargets` (`SettledIfConsumed`, :1262-1280). Measured
    // `round81`: two of them, both a `succeeded` receipt the old row refused for carrying no `weeds_cut`.
    return (
      (claim.reasonCode === "weeds_cut" &&
        declaredCompletionEvidence(
          claim.detail,
          [
            "target",
            "type",
            "tool",
            "tool_selected",
            "slot",
            "tool_before",
            "slot_before",
            "qualified_item_id",
            "health_before",
            "health_after",
            "swings",
            "removed",
            "stamina_before",
            "stamina_after",
            "stamina_delta",
            "expected_stamina_cost",
          ],
          (e) =>
            hasOpaqueIdEvidenceValue(e.target) &&
            e.type === "weed" &&
            e.tool === "scythe" &&
            hasToolSelectionEvidence(e, "scythe") &&
            hasOpaqueEvidenceValue(e.qualified_item_id) &&
            integerEvidenceValue(e.health_before) !== null &&
            hasBoundedNonemptyEvidenceValue(e.health_after) &&
            positiveIntegerEvidence(e.swings) !== null &&
            e.removed === "true" &&
            hasStaminaConservationEvidence(e),
          TOOL_RESTORED_EVIDENCE_KEY,
        )) ||
      (claim.reasonCode === "weed_target_gone" &&
        hasGoneSourceSettlementCompletionEvidence(claim.detail, "consumes:weedTargets"))
    );
  },
  cut_grass: (claim) => {
    // farmhandexecutioncontroller.resourcetoolactions.cs ExecuteCutGrass: the tuft is gone from the terrain layer,
    // with the same select-then-restore facts as cut_weeds. The hay roll inside Grass.TryDropItemsOnCut is
    // deliberately not re-derived (the producer records only what actually changed).
    return (
      claim.reasonCode === "grass_cut" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "type",
          "tool",
          "tool_selected",
          "slot",
          "tool_before",
          "slot_before",
          "grass_type",
          "weeds_before",
          "weeds_after",
          "swings",
          "removed",
          "tuft_removed",
          "stamina_before",
          "stamina_after",
          "stamina_delta",
          "expected_stamina_cost",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          e.type === "grass" &&
          e.tool === "scythe" &&
          hasToolSelectionEvidence(e, "scythe") &&
          integerEvidenceValue(e.grass_type) !== null &&
          integerEvidenceValue(e.weeds_before) !== null &&
          hasBoundedNonemptyEvidenceValue(e.weeds_after) &&
          positiveIntegerEvidence(e.swings) !== null &&
          e.removed === "true" &&
          e.tuft_removed === "true" &&
          hasStaminaConservationEvidence(e),
        // GRASS_CUT_KEEPS_THE_SCYTHE: the restore fact is written only on the refused path (see ExecuteCutGrass), so it is
        // declared optional here rather than required.
        TOOL_RESTORED_EVIDENCE_KEY,
      )
    );
  },
  clear_cask: (claim) => {
    // farmhandexecutioncontroller.facilityactions.cs:46-52: `postcondition` is the
    // producer's own re-read of the cask tile (gone, or present and emptied).
    return (
      claim.reasonCode === "cask_cleared" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "tool", "had_held_object", "held_qualified_item_id", "removed", "postcondition"],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasOpaqueEvidenceValue(e.tool) &&
          booleanEvidenceValue(e.had_held_object) &&
          isNoneOrOpaqueEvidenceValue(e.held_qualified_item_id) &&
          booleanEvidenceValue(e.removed) &&
          e.postcondition === "true",
      )
    );
  },
  dress_mannequin: (claim) => {
    // farmhandexecutioncontroller.facilityactions.cs:88-98: the named body field of the
    // mannequin now holds exactly the offered item. Slot/item stay in the identity clause.
    return (
      claim.reasonCode === "mannequin_dressed" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "slot", "item", "stored"],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          validSlot(e.slot) &&
          hasOpaqueEvidenceValue(e.item) &&
          e.stored === "true",
      )
    );
  },
  set_sign_display: (claim) => {
    // farmhandexecutioncontroller.facilityactions.cs:129-133: Sign.checkForAction handled the
    // request and the sign's own display slot holds exactly the offered item.
    return (
      claim.reasonCode === "sign_display_set" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "slot", "item"],
        (e) => hasOpaqueIdEvidenceValue(e.target) && validSlot(e.slot) && hasOpaqueEvidenceValue(e.item),
      )
    );
  },
  deposit_silo_hay: (claim) => {
    // farmhandexecutioncontroller.facilityactions.cs:169-171: the silo's own hay counter gained
    // exactly what the held stack lost, and the source slot released that much.
    return (
      claim.reasonCode === "silo_hay_deposited" &&
      declaredCompletionEvidence(claim.detail, ["target", "slot", "stored", "hay_before", "hay_after"], (e) => {
        const stored = positiveIntegerEvidence(e.stored);
        const before = integerEvidenceValue(e.hay_before);
        const after = integerEvidenceValue(e.hay_after);
        return (
          hasOpaqueIdEvidenceValue(e.target) &&
          validSlot(e.slot) &&
          stored !== null &&
          before !== null &&
          after !== null &&
          after === before + stored
        );
      })
    );
  },
  toggle_tool_light: (claim) => {
    // farmhandexecutioncontroller.facilityactions.cs:184-189: the native LightSource.DoFunction
    // returns void, so only the lantern's own flag moving proves the toggle.
    return (
      claim.reasonCode === "tool_light_toggled" &&
      declaredCompletionEvidence(
        claim.detail,
        ["slot", "was_on", "is_on"],
        (e) =>
          validSlot(e.slot) && booleanEvidenceValue(e.was_on) && booleanEvidenceValue(e.is_on) && e.was_on !== e.is_on,
      )
    );
  },
  harvest_bush: (claim) => {
    // farmhandexecutioncontroller.treebushactions.cs:67-72: the bush's own harvest state flip
    // is the postcondition across every size. A size-4 bush queues its drop inside the native
    // mutex, so the in-frame debris delta is OBSERVED and deliberately not asserted.
    return (
      claim.reasonCode === "bush_harvested" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "ready_for_harvest_before",
          "ready_for_harvest_after",
          "debris_before",
          "debris_after",
          "item_dropped_in_frame",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          e.ready_for_harvest_before === "true" &&
          e.ready_for_harvest_after === "false" &&
          integerEvidenceValue(e.debris_before) !== null &&
          integerEvidenceValue(e.debris_after) !== null &&
          booleanEvidenceValue(e.item_dropped_in_frame),
      )
    );
  },
  harvest_fruit_tree: (claim) => {
    // farmhandexecutioncontroller.treebushactions.cs:114-117: Tree.shake produced fruit debris
    // in the same frame, and that debris delta is the whole postcondition.
    return (
      claim.reasonCode === "fruit_tree_harvested" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "tile", "debris_before", "debris_after", "fruit_dropped"],
        (e) => {
          const before = integerEvidenceValue(e.debris_before);
          const after = integerEvidenceValue(e.debris_after);
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            before !== null &&
            after !== null &&
            after > before &&
            e.fruit_dropped === "true"
          );
        },
      )
    );
  },
  shake_tree: (claim) => {
    // farmhandexecutioncontroller.treebushactions.cs:185-188: the seed left the tree AND the
    // native shaken-today lock was recorded, which is exactly the producer's own condition.
    return (
      claim.reasonCode === "tree_shaken" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "has_seed_before",
          "has_seed_after",
          "seed_dropped",
          "shaken_today_before",
          "shaken_today",
          "settle",
          "read",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          booleanEvidenceValue(e.has_seed_before) &&
          booleanEvidenceValue(e.has_seed_after) &&
          booleanEvidenceValue(e.seed_dropped) &&
          e.seed_dropped === (e.has_seed_before === "true" && e.has_seed_after === "false" ? "true" : "false") &&
          e.shaken_today_before === "false" &&
          e.shaken_today === "true" &&
          e.settle === "tree.shake" &&
          e.read === "after_the_settle",
      )
    );
  },
  take_pedestal_item: (claim) => {
    // farmhandexecutioncontroller.cs:1326-1331 UpdateActivePedestalTaking: the pedestal's own
    // held object is empty and the backpack gained at least the stack that was on it.
    return (
      claim.reasonCode === "pedestal_item_taken" &&
      declaredCompletionEvidence(
        claim.detail,
        ["location", "target", "item", "stack", "inventory_before", "inventory_after", "held_object_empty"],
        (e) => {
          const stack = positiveIntegerEvidence(e.stack);
          const before = integerEvidenceValue(e.inventory_before);
          const after = integerEvidenceValue(e.inventory_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasOpaqueEvidenceValue(e.item) &&
            stack !== null &&
            before !== null &&
            after !== null &&
            after >= before + stack &&
            e.held_object_empty === "true"
          );
        },
      )
    );
  },
  toggle_fence_gate: (claim) => {
    // farmhandexecutioncontroller.pedestalfenceactions.cs:131-135: the gate's own position moved
    // between its two native values (0 closed / 88 open), and `is_open` is derived from it.
    return (
      claim.reasonCode === "fence_gate_toggled" &&
      declaredCompletionEvidence(
        claim.detail,
        ["target", "tile", "gate_position_before", "gate_position_after", "is_open"],
        (e) => {
          const before = integerEvidenceValue(e.gate_position_before);
          const after = integerEvidenceValue(e.gate_position_after);
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            before !== null &&
            after !== null &&
            ((before === 0 && after === 88) || (before === 88 && after === 0)) &&
            e.is_open === (after === 88 ? "true" : "false")
          );
        },
      )
    );
  },
  craft_item: (claim) => {
    // farmhandexecutioncontroller.craftingactions.cs:151-154: the Succeeded terminal is the
    // `remainingStack == 0` branch, i.e. the whole product entered the backpack; the same
    // call also requires exact ingredient consumption, the native craft counter, and no menu.
    return (
      claim.reasonCode === "crafted_item_created" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "recipe",
          "output",
          "produced_stack",
          "produced_per_craft",
          "disposition",
          "inventory_gained_stack",
          "dropped_stack",
          "inventory_accepting_before",
          "materials_consumed_exactly",
          "inventory_postcondition",
          "count_before",
          "count_after",
          "count_postcondition",
          "ingredients",
          "dropped_debris",
          "native_menu_opened",
        ],
        (e) => {
          const produced = positiveIntegerEvidence(e.produced_stack);
          const perCraft = positiveIntegerEvidence(e.produced_per_craft);
          const gained = integerEvidenceValue(e.inventory_gained_stack);
          const countBefore = integerEvidenceValue(e.count_before);
          const countAfter = integerEvidenceValue(e.count_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueEvidenceValue(e.recipe) &&
            hasOpaqueEvidenceValue(e.output) &&
            produced !== null &&
            perCraft !== null &&
            (e.disposition === "added_to_inventory" || e.disposition === "granted_without_inventory_space") &&
            gained !== null &&
            gained === produced &&
            e.dropped_stack === "0" &&
            booleanEvidenceValue(e.inventory_accepting_before) &&
            e.materials_consumed_exactly === "true" &&
            e.inventory_postcondition === "true" &&
            countBefore !== null &&
            countAfter !== null &&
            countAfter === countBefore + perCraft &&
            e.count_postcondition === "true" &&
            hasBoundedNonemptyEvidenceValue(e.ingredients) &&
            integerEvidenceValue(e.dropped_debris) !== null &&
            e.native_menu_opened === "false"
          );
        },
      )
    );
  },
  cook_recipe: (claim) => {
    // farmhandexecutioncontroller.cookingactions.cs:244-253 mints two Succeeded terminals:
    //   dish_cooked                    — the whole dish entered the backpack (dropped 0);
    //   dish_cooked_dropped_on_ground  — a full backpack, so the whole dish was dropped.
    // `dish_cooked_output_dropped` is PartiallySucceeded and is refused by the state gate.
    return (
      (claim.reasonCode === "dish_cooked" && hasCookRecipeCompletionEvidence(claim.detail, false)) ||
      (claim.reasonCode === "dish_cooked_dropped_on_ground" && hasCookRecipeCompletionEvidence(claim.detail, true))
    );
  },
  collect_crab_pot_output: (claim) => {
    // farmhandexecutioncontroller.crabpotactions.cs:177-185: the native 714 branch ran and the
    // pot is back to its empty, unbaited 710 state, with the 1..2 native delivery window in the
    // backpack. `numToCatch` is content/state derived (Crabbing book), so the window is the rule.
    return (
      claim.reasonCode === "crab_pot_output_collected" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "pot",
          "owner",
          "output",
          "stack_delivered",
          "inventory_before",
          "inventory_after",
          "held_after",
          "ready_after",
          "tile_index_after",
          "bait_after",
          "pot_retained",
          "native_handled",
          "native_entry",
          "fishing_experience_before",
          "fishing_experience_after",
        ],
        (e) => {
          const delivered = integerEvidenceValue(e.stack_delivered);
          const before = integerEvidenceValue(e.inventory_before);
          const after = integerEvidenceValue(e.inventory_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            e.pot === "(O)710" &&
            hasDecimalOwnerIdEvidenceValue(e.owner) &&
            hasOpaqueEvidenceValue(e.output) &&
            delivered !== null &&
            delivered >= 1 &&
            delivered <= 2 &&
            before !== null &&
            after !== null &&
            after === before + delivered &&
            e.held_after === "none" &&
            e.ready_after === "false" &&
            e.tile_index_after === "710" &&
            e.bait_after === "none" &&
            e.pot_retained === "true" &&
            e.native_handled === "true" &&
            e.native_entry === "GameLocation.checkAction,CrabPot.checkForAction" &&
            integerEvidenceValue(e.fishing_experience_before) !== null &&
            integerEvidenceValue(e.fishing_experience_after) !== null
          );
        },
      )
    );
  },
  ship_item: (claim) => {
    // farmhandexecutioncontroller.shippingactions.cs:106-111: the source slot released the
    // stack, the bin gained exactly it, and the native Farm.lastItemShipped is that item.
    return (
      claim.reasonCode === "item_shipped" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "bin",
          "tile",
          "item",
          "slot",
          "stack",
          "inventory_before",
          "inventory_after",
          "bin_before",
          "bin_after",
          "last_item_shipped_matched",
          "native_menu_opened",
        ],
        (e) => {
          const stack = positiveIntegerEvidence(e.stack);
          const inventoryBefore = integerEvidenceValue(e.inventory_before);
          const inventoryAfter = integerEvidenceValue(e.inventory_after);
          const binBefore = integerEvidenceValue(e.bin_before);
          const binAfter = integerEvidenceValue(e.bin_after);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.bin) &&
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueEvidenceValue(e.item) &&
            validSlot(e.slot) &&
            stack !== null &&
            inventoryBefore !== null &&
            inventoryAfter !== null &&
            inventoryAfter === inventoryBefore - stack &&
            binBefore !== null &&
            binAfter !== null &&
            binAfter === binBefore + stack &&
            e.last_item_shipped_matched === "true" &&
            e.native_menu_opened === "false"
          );
        },
      )
    );
  },
  shop_purchase: (claim) => {
    // The action's SECOND terminal. A tool upgrade is bought through this same route and never enters the pack, so it
    // is judged by the engine's own upgrade fields and refused for any shop that is not the upgrade counter.
    if (claim.reasonCode === "tool_upgrade_purchased") return hasShopToolUpgradeCompletionEvidence(claim.detail);

    // Evidence literal: farmhandexecutioncontroller.shoppurchasereceipt.cs - the terminal is minted only when the trade
    // moved BOTH sides (`moneyAfter < moneyBefore && gained > 0`), and the receipt carries:
    // shop;location;owner;entry;distance_required;item;requested;purchased;unit_price;money_before;money_after;
    // owned_before;owned_after;gained;stock_before;stock_after;owner_tile;menu_closed;clicks;drops, plus `distance=` for
    // a counter that is a tile and `why=` for one an NPC runs.
    //
    // `location` IS THE MAP THE PURCHASE HAPPENED ON, and `owner_tile` without it is a coordinate with no map - the
    // shape `till_soil`'s settlement paid for (`62,18` exists on the Farm and on the Mountain), which is why this row
    // requires both. Measured `round92`: day 3's market day was `unjudged` (`task_purpose_needs_an_unpublished_fact`)
    // over two purchases that had succeeded, because nothing in the receipt said WHERE the trade happened - `shop=SeedShop`
    // names the shop and `owner_tile=4,17` a coordinate on a map the receipt never named. The producer now publishes the
    // map it stood on, and this clause reads it.
    //
    // The rule restates the Mod's OWN success condition from the evidence instead of trusting the code: money
    // went down, goods went up, and the menu really closed. `owner` is `none` when the shop is entered through
    // its counter TILE (no NPC owns it), and the two diagnostics are lists whose entries separate their parts
    // with `|`.
    //
    // Both of those shapes are recent: the tile-opened case used to write an EMPTY `owner=`, and the diagnostics
    // used to embed `;` inside their values - either one splits into fields this module cannot read, which is why
    // the action previously had no rule at all (a rule that cannot match the producer's real detail would look
    // like completion coverage while never accepting a success).
    //
    // `clicks` AND `drops` ARE THE CLICK LOOP'S OWN TRACE, and NO CLAUSE BELOW READS THEM. The Mod prints one entry per
    // unit bought (`clicks=5[click0:row=0|cursor=0|at=1380,531|addressed=True|safety_before=0|held_null=True|
    // currency=500->480|stock=2147483647->2147483647|held_after=(O)472||click1:...]`, shopactions.cs:1526-1530), and
    // `drops` the same shape for the cursor-to-inventory placement that follows each one. They are what tells a reader
    // WHY a click charged nothing - `native_click_refused` with an empty cursor, `held_item_occupied` with one - and
    // the Host's world-fact projection does not even show them to the Agent (`model-field-budget.ts` drops both by
    // name). The count they carry is already stated by `purchased`/`gained`, which the rule does read, so this is a
    // per-item trace where a count belongs: its length grows with the quantity bought, and at ~146 characters an entry
    // a purchase of thirty units prints ~4,400 characters of it.
    //
    // THE PRODUCER'S HALF IS STILL OWED, and it is another unit's file: either fold the trace the way the settlement
    // envelope already folds a walk (`folded` + `steps_omitted`, `STARDEW_SETTLEMENT_ENVELOPE_FIELDS`) or publish the
    // count. What is fixed HERE is the reader: a value's length is not a fact about the field, so it is no longer
    // weighed, and the receipt bound is stated once for the whole detail (`MAX_ACTION_RECEIPT_EVIDENCE_LENGTH`).
    return (
      claim.reasonCode === "item_purchased" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "shop",
          "location",
          "owner",
          "entry",
          "item",
          "requested",
          "purchased",
          "unit_price",
          "money_before",
          "money_after",
          "owned_before",
          "owned_after",
          "gained",
          "stock_before",
          "stock_after",
          "owner_tile",
          "menu_closed",
          "clicks",
          "drops",
        ],
        (e) =>
          (e.shop?.length ?? 0) > 0 &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          (e.owner?.length ?? 0) > 0 &&
          (e.entry === "tile_action" || e.entry === "npc_owner") &&
          hasOpaqueEvidenceValue(e.item) &&
          integerEvidenceValue(e.requested) !== null &&
          integerEvidenceValue(e.purchased) !== null &&
          integerEvidenceValue(e.unit_price) !== null &&
          // NOT `decremented`/`incremented`: those are the exact +/-1 helpers for a single-unit transfer, and a
          // purchase of several units moves money and goods by the price and the quantity. The Mod's own success
          // condition is the inequality (`moneyAfter < moneyBefore && gained > 0`), so the rule states it.
          integerEvidenceValue(e.money_before) !== null &&
          integerEvidenceValue(e.money_after) !== null &&
          (integerEvidenceValue(e.money_after) ?? 0) < (integerEvidenceValue(e.money_before) ?? 0) &&
          integerEvidenceValue(e.owned_before) !== null &&
          integerEvidenceValue(e.owned_after) !== null &&
          (integerEvidenceValue(e.owned_after) ?? 0) > (integerEvidenceValue(e.owned_before) ?? 0) &&
          (integerEvidenceValue(e.gained) ?? 0) > 0 &&
          e.menu_closed === "true" &&
          hasTileEvidenceValue(e.owner_tile) &&
          // WHICH DISTANCE GATE THE COUNTER FORM HAS. `round92`'s receipt named an NPC-run counter and could not say
          // whether reaching it was required, so a watcher read a legal purchase as one that skipped a walk. The
          // producer states it, and this clause refuses a receipt that states a gate the form does not have.
          hasShopPurchaseDistanceEvidence(e),
        ["distance_required", "distance", "why"],
      )
    );
  },
  move_placed_furniture: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.worldobjectactions.cs RequestLocalMovePlacedFurniture —
    // target;location;tile;item;native_stored;removed_from_furniture;carried;carried_slot;carried_target;
    // inventory_before;inventory_after;carried_tile;carried_rotation;carried_flipped;furniture_in_location.
    //
    // The pickup is three native steps (`piece.performRemoveAction`, `location.furniture.Remove`,
    // `addItemToInventoryBool`) and the only answer any of them gives is the LAST one's bool, so the bool is not
    // the proof: the Mod mints `placed_furniture_picked_up` only when `gone && carried`, and this rule restates
    // both halves from the reading. Furniture is not an object on a tile — it lives in `location.furniture`
    // (GameLocation.cs:452) — so the collection is the authority for the row leaving and the pack for it arriving,
    // and the piece must have left the tile the caller named.
    //
    // `carried_slot`/`carried_target` come from `NameCarriedPieceAfterWrite`, which the handler interpolates into its
    // success detail; the row takes them from that helper's own declaration rather than listing them again. Measured
    // `round93`: a real pickup carrying both was refused `succeeded_receipt_without_its_own_postcondition` while the
    // identity it published is exactly what the next `place_owned_object` needs.
    return (
      claim.reasonCode === "placed_furniture_picked_up" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "item",
          "native_stored",
          "removed_from_furniture",
          "carried",
          ...STARDEW_CARRIED_PIECE_IDENTITY_FIELDS,
          "inventory_before",
          "inventory_after",
          "carried_tile",
          "carried_rotation",
          "carried_flipped",
          "furniture_in_location",
        ],
        (e) => {
          const rotation = integerEvidenceValue(e.carried_rotation);
          const stillInLocation = integerEvidenceValue(e.furniture_in_location);
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueEvidenceValue(e.item) &&
            e.native_stored === "true" &&
            e.removed_from_furniture === "true" &&
            e.carried === "true" &&
            incremented(e.inventory_before, e.inventory_after) &&
            e.carried_tile === e.tile &&
            rotation !== null &&
            rotation >= 0 &&
            rotation <= 3 &&
            booleanEvidenceValue(e.carried_flipped) &&
            stillInLocation !== null &&
            stillInLocation >= 0
          );
        },
      )
    );
  },
  rotate_furniture: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.furnituredecorationactions.cs RequestLocalRotateFurniture —
    // target;tile;location;item;rotation_before;rotation_after;rotation_expected;rotations;flipped_before;
    // flipped_after;footprint_before;footprint_after;placeable;turned;standing;furniture_in_location;placed_target.
    //
    // `Furniture.rotate()` returns void, and below two `rotations` it does nothing at all (Furniture.cs:1155), so
    // there is no native answer to read: the Mod's success is `turned && standing && holdsTheTurn`, all three read
    // AFTER the write and after the occupancy probe. The rule restates them: the piece's own `currentRotation`
    // moved, it still carries the value the native call produced (the probe re-reads `tileLocation` and cannot have
    // turned it back), and the piece is still in `location.furniture` on the tile it was named on.
    //
    // `placed_target` is the identity the turn leaves for whatever stands there (the same piece), so the next
    // furniture request has an id to name; it is declared once (`STARDEW_PLACED_PIECE_IDENTITY_FIELDS`) because one
    // helper composes it for four rows. Measured `round93`: both real rotations were refused
    // `succeeded_receipt_without_its_own_postcondition` for it.
    return (
      claim.reasonCode === "furniture_rotated" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "location",
          "item",
          "rotation_before",
          "rotation_after",
          "rotation_expected",
          "rotations",
          "flipped_before",
          "flipped_after",
          "footprint_before",
          "footprint_after",
          "placeable",
          "turned",
          "standing",
          "furniture_in_location",
          ...STARDEW_PLACED_PIECE_IDENTITY_FIELDS,
        ],
        (e) => {
          const before = integerEvidenceValue(e.rotation_before);
          const after = integerEvidenceValue(e.rotation_after);
          const produced = integerEvidenceValue(e.rotation_expected);
          const rotations = integerEvidenceValue(e.rotations);
          const inLocation = integerEvidenceValue(e.furniture_in_location);
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueEvidenceValue(e.item) &&
            before !== null &&
            after !== null &&
            produced !== null &&
            before >= 0 &&
            before <= 3 &&
            after >= 0 &&
            after <= 3 &&
            produced >= 0 &&
            produced <= 3 &&
            after !== before &&
            after === produced &&
            rotations !== null &&
            rotations >= 2 &&
            rotations <= 4 &&
            booleanEvidenceValue(e.flipped_before) &&
            booleanEvidenceValue(e.flipped_after) &&
            hasFootprintEvidenceValue(e.footprint_before) &&
            hasFootprintEvidenceValue(e.footprint_after) &&
            e.placeable === "true" &&
            e.turned === "true" &&
            e.standing === "true" &&
            inLocation !== null &&
            inLocation >= 1
          );
        },
      )
    );
  },
  remove_fence: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.furnituredecorationactions.cs ExecuteRemoveFence —
    // target;location;tile;item;is_gate;tool;slot;swings;held_object_before;health_before;max_health;removed;
    // tile_object_after;drops;drop_count;stamina_before;stamina_after.
    //
    // `Fence.performToolAction` returns FALSE on every branch, including the one that destroyed the fence
    // (Fence.cs:473), so a return value here proves nothing at all. Success is the fence GONE from the object
    // collection it stood in, with the drops the swings produced named beside it. A gate is its own native branch
    // (:447-454) that only an Axe or a Pickaxe reaches, so a receipt claiming a gate removed by another tool is
    // not a fence this engine took down.
    //
    // `drops` is `none` when nothing dropped: an EMPTY value splits into a field the key/value reader must
    // refuse, which would make the first real zero-drop removal unreadable — the same producer bug `shop_purchase`
    // carried with an empty `owner=`.
    return (
      claim.reasonCode === "fence_removed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "location",
          "tile",
          "item",
          "is_gate",
          "tool",
          "slot",
          "swings",
          "held_object_before",
          "health_before",
          "max_health",
          "removed",
          "tile_object_after",
          "drops",
          "drop_count",
          "stamina_before",
          "stamina_after",
        ],
        (e) => {
          const swings = integerEvidenceValue(e.swings);
          const health = finiteEvidenceValue(e.health_before);
          const maxHealth = finiteEvidenceValue(e.max_health);
          const dropped = integerEvidenceValue(e.drop_count);
          const named = e.drops === "none" ? 0 : (e.drops ?? "").split("|").length;
          return (
            hasOpaqueIdEvidenceValue(e.target) &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueEvidenceValue(e.item) &&
            booleanEvidenceValue(e.is_gate) &&
            hasBoundedNonemptyEvidenceValue(e.tool) &&
            validSlot(e.slot) &&
            swings !== null &&
            swings >= 1 &&
            swings <= 2 &&
            booleanEvidenceValue(e.held_object_before) &&
            health !== null &&
            maxHealth !== null &&
            maxHealth > 0 &&
            health >= 0 &&
            health <= maxHealth &&
            e.removed === "true" &&
            e.tile_object_after === "none" &&
            dropped !== null &&
            dropped === named &&
            finiteEvidenceValue(e.stamina_before) !== null &&
            finiteEvidenceValue(e.stamina_after) !== null &&
            (e.is_gate === "true" ? e.tool === "axe" || e.tool === "pickaxe" : true)
          );
        },
      )
    );
  },
  put_item_in_fish_tank: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.furnituredecorationactions.cs RequestLocalPutItemInFishTank —
    // target;tile;location;item;slot;named_slot;native_answered;held_items_before;held_items_after;last_held;
    // carried_before;carried_after;mutex_locked_after;placed_target.
    //
    // The tank's own `checkForAction` answers TRUE without depositing in two branches (a held mutex, :231-234, and
    // a full category, :237-241), so its bool is not completion. The Mod's success is read after the engine's own
    // `NetMutex.Update` settled the hand-off: the tank's `heldItems` grew by exactly one and the item at the end is
    // this one, and the pack lost exactly one. A deposit the engine took the item for without completing it is put
    // back and reported as `fish_tank_postcondition_not_observed`, never as this terminal.
    //
    // `placed_target` is the tank's identity for the NEXT request, composed by the same helper as the other three
    // furniture rows (`STARDEW_PLACED_PIECE_IDENTITY_FIELDS`), so no action in this family can invalidate an identity
    // in silence. `slot` is the live pack slot the deposit consumed and `named_slot` the index the request named; both
    // are printed on every terminal of this handler, so both are declared here - the producer's own set, key for key.
    return (
      claim.reasonCode === "fish_tank_item_deposited" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "location",
          "item",
          "slot",
          "named_slot",
          "native_answered",
          "held_items_before",
          "held_items_after",
          "last_held",
          "carried_before",
          "carried_after",
          "mutex_locked_after",
          ...STARDEW_PLACED_PIECE_IDENTITY_FIELDS,
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueEvidenceValue(e.item) &&
          validSlot(e.slot) &&
          validSlot(e.named_slot) &&
          e.native_answered === "true" &&
          incremented(e.held_items_before, e.held_items_after) &&
          e.last_held === e.item &&
          decremented(e.carried_before, e.carried_after) &&
          booleanEvidenceValue(e.mutex_locked_after),
      )
    );
  },
  place_item_on_pedestal: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.furnituredecorationactions.cs ExecutePlaceItemOnPedestal —
    // target;tile;location;item;slot;named_slot;native_answered;held;match;locked;lock_on_success;carried_before;
    // carried_after.
    //
    // `performObjectDropInAction` answers a bool whose occupied branch KNOCKS the existing item off and then says
    // false (ItemPedestal.cs:97-101), so the bool alone cannot be completion. The Mod's success needs the read
    // after the engine's own `NetMutex.Update` settled the drop: the pedestal's `heldObject` IS the item the
    // request named, and the pack lost exactly one. `match`/`locked` are the pedestal's own flags, written by
    // `UpdateItemMatch` when the item it wanted lands, and they are reported rather than required — a shrine
    // satisfied is a fact about the pedestal, not a condition of placing the item.
    return (
      claim.reasonCode === "pedestal_item_placed" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "target",
          "tile",
          "location",
          "item",
          "slot",
          "named_slot",
          "native_answered",
          "held",
          "match",
          "locked",
          "lock_on_success",
          "carried_before",
          "carried_after",
        ],
        (e) =>
          hasOpaqueIdEvidenceValue(e.target) &&
          hasTileEvidenceValue(e.tile) &&
          hasBoundedNonemptyEvidenceValue(e.location) &&
          hasOpaqueEvidenceValue(e.item) &&
          validSlot(e.slot) &&
          validSlot(e.named_slot) &&
          e.native_answered === "true" &&
          e.held === e.item &&
          booleanEvidenceValue(e.match) &&
          booleanEvidenceValue(e.locked) &&
          booleanEvidenceValue(e.lock_on_success) &&
          decremented(e.carried_before, e.carried_after),
      )
    );
  },
  fish_here: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.fishingactions.cs UpdateFishingCast / SettleFishingCast —
    // location;target;tile;caught_qualified_item_id;display_name;fish_size;quality;pull_outcome;
    // pull_unobserved_field;bite_observed;cast_to_credit_ms;rod_durability_left;bait_before;bait_left;
    // bait_consumed;stamina_before;stamina_after;stamina_delta;inventory_before;inventory_after;
    // fish_caught_before;fish_caught_after;fish_caught_delta;credit.
    //
    // THE CATCH IS THE CREDIT, and the rod cannot answer it: `FishingRod.fishCaught` is set by the win path
    // (:1092) and cleared by the very next settle (:2352). The engine's own saved record is `Farmer.fishCaught`,
    // which `caughtFish` writes inside the win path (:1104) and never clears, so the rule requires that count to
    // have RISEN for the qualified id the receipt names - the pair the Mod reads before the win path runs and
    // after the engine's settle. `credit` restates the pair, so a receipt whose two readings and its own summary
    // disagree is refused. The bar was not played, and the receipt says so (`pull_outcome=not_verified` with the
    // field it could not observe named) - that openness is the Mod's honesty, not a gap this rule may fill.
    //
    // WHAT THE MODEL-FACING CUT KEEPS, measured on this literal at `MODEL_FIELD_CEILINGS.evidence` (160 characters,
    // whole `k=v` fields kept from the front): 24 fields, and `caught_qualified_item_id` - the only field that says
    // WHICH fish was landed - is field 4, inside a 86-byte prefix (`location=Farm` 13,
    // `target=water_0123456789abcdef` 29, `tile=41,12` 10, `caught_qualified_item_id=(O)136` 31, plus the 3
    // separators). So a fact only an APPENDED field could carry is a fact she does not read, and a field appended after
    // `credit` is the first thing a cut drops. Re-measure this arithmetic if a field moves in front of the species, or
    // a long location name pushes the prefix past the ceiling.
    return (
      claim.reasonCode === "fish_caught" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "location",
          "target",
          "tile",
          "caught_qualified_item_id",
          "display_name",
          "fish_size",
          "quality",
          "pull_outcome",
          "pull_unobserved_field",
          "bite_observed",
          "cast_to_credit_ms",
          "rod_durability_left",
          "bait_before",
          "bait_left",
          "bait_consumed",
          "stamina_before",
          "stamina_after",
          "stamina_delta",
          "inventory_before",
          "inventory_after",
          "fish_caught_before",
          "fish_caught_after",
          "fish_caught_delta",
          "credit",
        ],
        (e) => {
          const caughtBefore = integerEvidenceValue(e.fish_caught_before);
          const caughtAfter = integerEvidenceValue(e.fish_caught_after);
          const caughtDelta = integerEvidenceValue(e.fish_caught_delta);
          const baitBefore = integerEvidenceValue(e.bait_before);
          const baitLeft = integerEvidenceValue(e.bait_left);
          const staminaBefore = finiteEvidenceValue(e.stamina_before);
          const staminaAfter = finiteEvidenceValue(e.stamina_after);
          const staminaDelta = finiteEvidenceValue(e.stamina_delta);
          const quality = integerEvidenceValue(e.quality);
          return (
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueIdEvidenceValue(e.target) &&
            hasTileEvidenceValue(e.tile) &&
            hasOpaqueEvidenceValue(e.caught_qualified_item_id) &&
            hasBoundedNonemptyEvidenceValue(e.display_name) &&
            integerEvidenceValue(e.fish_size) !== null &&
            quality !== null &&
            quality >= 0 &&
            quality <= 4 &&
            e.pull_outcome === "not_verified" &&
            e.pull_unobserved_field === "BobberBar.distanceFromCatching" &&
            // THE BITE IS THE PULL'S OWN PRECONDITION, not a spelling to be checked: the catch window opens only from
            // the Mod's `rod.isNibbling && !rod.hit` read (`farmhandexecutioncontroller.fishingactions.cs:384`), so a
            // `fish_caught` receipt claiming `false` contradicts the path that minted it. It used to read
            // `booleanEvidenceValue`, which accepts both spellings and so accepted exactly that contradiction.
            e.bite_observed === "true" &&
            integerEvidenceValue(e.cast_to_credit_ms) !== null &&
            signedIntegerEvidenceValue(e.rod_durability_left) !== null &&
            baitBefore !== null &&
            baitLeft !== null &&
            integerEvidenceValue(e.bait_consumed) === baitBefore - baitLeft &&
            staminaBefore !== null &&
            staminaAfter !== null &&
            staminaDelta !== null &&
            Math.abs(staminaAfter - staminaBefore - staminaDelta) <= 0.001 &&
            integerEvidenceValue(e.inventory_before) !== null &&
            integerEvidenceValue(e.inventory_after) !== null &&
            caughtBefore !== null &&
            caughtAfter !== null &&
            caughtDelta !== null &&
            caughtDelta >= 1 &&
            caughtAfter === caughtBefore + caughtDelta &&
            e.credit === `fishCaught:${caughtBefore}->${caughtAfter}`
          );
        },
      )
    );
  },
  open_geode: (claim) => {
    // Evidence literal: farmhandexecutioncontroller.geodeactions.cs CrackGeode — slot;named_slot;inventory_slots;
    // location;item;geode_stack;geode_owned_before;geode_owned_after;geode_consumed;money_before;money_after;fee;
    // fee_taken;pumped_ms;crack_settled;treasure;treasure_stack;treasure_before;treasure_after;delivered;
    // menu_closed.
    //
    // Four engine facts, none of them a return value: `GeodeMenu.receiveLeftClick` takes a COPY onto the spot and
    // the treasure does not exist until the menu's own `update` mints it (GeodeMenu.cs:373-385) and delivers it
    // (:222-236). So the rule restates the Mod's own success condition: the geode left the pack by exactly one, the
    // fee the menu actually charged is the fee it reports and the purse moved by it, a treasure was minted and the
    // pack gained the whole stack, and the menu this execution opened is closed. `fee` is compared against the FEE
    // TAKEN rather than pinned to a number here, so a change to the game's price is one fact in one place.
    return (
      claim.reasonCode === "geode_opened" &&
      declaredCompletionEvidence(
        claim.detail,
        [
          "slot",
          "named_slot",
          "inventory_slots",
          "location",
          "item",
          "geode_stack",
          "geode_owned_before",
          "geode_owned_after",
          "geode_consumed",
          "money_before",
          "money_after",
          "fee",
          "fee_taken",
          "pumped_ms",
          "crack_settled",
          "treasure",
          "treasure_stack",
          "treasure_before",
          "treasure_after",
          "delivered",
          "menu_closed",
        ],
        (e) => {
          const moneyBefore = integerEvidenceValue(e.money_before);
          const moneyAfter = integerEvidenceValue(e.money_after);
          const fee = integerEvidenceValue(e.fee);
          const feeTaken = integerEvidenceValue(e.fee_taken);
          const geodeBefore = integerEvidenceValue(e.geode_owned_before);
          const geodeAfter = integerEvidenceValue(e.geode_owned_after);
          const treasureBefore = integerEvidenceValue(e.treasure_before);
          const treasureAfter = integerEvidenceValue(e.treasure_after);
          const delivered = integerEvidenceValue(e.delivered);
          const treasureStack = positiveIntegerEvidence(e.treasure_stack);
          return (
            validSlot(e.slot) &&
            validSlot(e.named_slot) &&
            integerEvidenceValue(e.inventory_slots) !== null &&
            hasBoundedNonemptyEvidenceValue(e.location) &&
            hasOpaqueEvidenceValue(e.item) &&
            positiveIntegerEvidence(e.geode_stack) !== null &&
            geodeBefore !== null &&
            geodeAfter !== null &&
            integerEvidenceValue(e.geode_consumed) === 1 &&
            geodeBefore - geodeAfter === 1 &&
            moneyBefore !== null &&
            moneyAfter !== null &&
            fee !== null &&
            feeTaken !== null &&
            feeTaken === fee &&
            moneyBefore - moneyAfter === feeTaken &&
            integerEvidenceValue(e.pumped_ms) !== null &&
            e.crack_settled === "true" &&
            hasOpaqueEvidenceValue(e.treasure) &&
            treasureStack !== null &&
            treasureBefore !== null &&
            treasureAfter !== null &&
            delivered !== null &&
            delivered === treasureAfter - treasureBefore &&
            delivered >= treasureStack &&
            e.menu_closed === "true"
          );
        },
      )
    );
  },
} satisfies Record<ExecutionRequest["action"], CompletionContract>);

/**
 * THE SUCCESS THAT SAYS "NOT YET", declared per action and asked BEFORE the unreadable verdict.
 *
 * <para>
 * `hasStardewCompletionEvidence` answers one question - did this action's declared postcondition hold - and its single
 * `false` covers three different facts: a receipt carrying NO warrant at all, a receipt whose warrant says the world is
 * in another state than the request asked for, and a receipt whose warrant says the action did what one dispatch does
 * and the postcondition is further along. The third is an honest outcome rather than a hole in the contract, and
 * `round90` measured what one label for three facts costs: four `break_rock` receipts
 * (`removed=false;durability_after=1` - one hit of two) came back `succeeded`, the Host read them exactly, and
 * `tools/lib/task-purpose.mjs` filed all four as `succeeded_receipt_without_its_own_postcondition` - an accusation that
 * the contract cannot read a receipt it reads in full.
 * </para>
 * <para>
 * SO THIS IS A SECOND DECLARATION, KEYED BY THE CODE THE PRODUCER MINTS, and each reading is that code's own warrant.
 * `judgeStardewCompletionEvidence` answers `before_its_postcondition:<reasonCode>` for a receipt this table accepts, so
 * a caller can say `succeeded_before_its_postcondition:<actionId>:<reasonCode>` instead. NOTHING HERE IS A COMPLETION:
 * no entry changes what `hasStardewCompletionEvidence` admits.
 * </para>
 * <para>
 * THE POPULATION IS THE PRODUCER'S, and it is kept that way by
 * `stardew-completion-unfinished-success-gate.test.ts`: every succeeded reason code `PostconditionVerdict` can mint is
 * either named by its action's row or declared here, and an entry no producer site still mints expires. A sixth code in
 * this family fails there instead of being found by a live run.
 * </para>
 */
export const STARDEW_UNFINISHED_SUCCESSES: Readonly<
  Partial<Record<ExecutionRequest["action"], Readonly<Record<string, CompletionContract>>>>
> = Object.freeze({
  break_rock: Object.freeze({
    /** `resourcetoolactions.cs:392-393`; see `hasBreakRockSourceDamageEvidence` for the two halves it reads. */
    rock_source_damaged: (claim: CompletionClaim) => hasBreakRockSourceDamageEvidence(claim.detail),
  }),
});

/**
 * The reading this action declares for one of its succeeded-but-not-yet codes, or `undefined` when it declares none.
 *
 * The action id is the wire union, so a declaration filed under an id no action has is a compile error at its own call
 * sites; `judgeStardewCompletionEvidence` narrows to it only after finding the id in `STARDEW_COMPLETION_CONTRACTS`.
 */
function unfinishedReading(actionId: ExecutionRequest["action"], reasonCode: string): CompletionContract | undefined {
  const declared = STARDEW_UNFINISHED_SUCCESSES[actionId];
  return declared === undefined ? undefined : declared[reasonCode];
}

/**
 * THE ONE BOUND ON ONE ACTION RECEIPT'S EVIDENCE, and it is the producer's own number.
 *
 * `FarmHandExecutionJournal` refuses to journal a receipt whose `Evidence` is longer than 4096 characters
 * (`FarmHandExecutionJournal.cs:560`), so 4096 is as long as a receipt the Mod will actually mint can be - this fold
 * used the number inline before this declaration existed and nothing changed by naming it.
 *
 * It is a RECEIPT bound, not a field bound, and that distinction is the fix a live run paid for. The key/value reader
 * carried a second ceiling - every value at most 512 characters - which is not a property of any field: `shop_purchase`
 * prints one `clicks` entry per unit bought (~146 characters each), so 512 refused the first purchase of four or more
 * units, and it refused it by parsing the whole detail to `null`, which reads as "this receipt proves nothing".
 * `round84` bought ten parsnip seeds in two purchases (`money_before` 500 -> 400 -> 300, `gained=5` both times) and
 * both receipts were refused that way. Nothing replaced it: `parseStardewEvidenceDetail` bounds no field, and the
 * fields a rule reads are bounded by the predicates that read them.
 */
export const MAX_ACTION_RECEIPT_EVIDENCE_LENGTH = 4_096;

/** What one receipt's evidence came to: accepted, or refused with the name of the reason. */
export type CompletionEvidenceVerdict = Readonly<{ accepted: boolean; refusal: string | null }>;

/**
 * This receipt's completion verdict, and when it is not a completion, which of the fold's facts refused it.
 *
 * THE NAME IS THE POINT. The boolean below is this function's `accepted`, and every caller that only needs the answer
 * keeps using it - but a caller holding a real receipt the Host refused has to be able to say WHY, and "not a
 * completion" cannot tell "the receipt does not claim success" from "its evidence is over the producer's own bound"
 * from "this action has no row". `a_receipt_that_parsed_to_nothing_says_why` is the gate over the same reading.
 *
 * THE ROW IS ASKED FIRST, then the reader: `advance_day`'s real detail carries a duplicate key (its producer appends
 * its settlement block to a base list that already names `topology`, `SleepAndAdvanceDayLifecycle.cs:863-894`) and its
 * row reads field membership because of it, so a fold that parsed first would refuse a receipt that row accepts.
 *
 * AND WHEN THE ROW REFUSES, ONE MORE QUESTION IS ASKED: `STARDEW_UNFINISHED_SUCCESSES`. A receipt that names its own
 * unfinishedness is not a receipt nobody can read, and the refusal says which it is - `before_its_postcondition:<code>`
 * rather than a parse failure. This is the single place the two are told apart, so no caller re-decides it.
 *
 * AND A ROW THAT REFUSED A FIELD IT DOES NOT KNOW SAYS SO BY NAME: `declaredCompletionEvidence` leaves those fields in
 * `undeclaredEvidenceInJudgement`, and they come back as `evidence_field_undeclared:<a,b,c>` - every one of them on one
 * line, because a lane repairing a producer needs the whole list, not the first difference.
 */
export function judgeStardewCompletionEvidence(
  actionId: string,
  receipt: IntegrationReceiptEvidence,
): CompletionEvidenceVerdict {
  if (receipt.state !== "succeeded") return { accepted: false, refusal: `receipt_not_succeeded:${receipt.state}` };
  const detail = receipt.evidence?.detail;
  if (typeof detail !== "string" || detail.length === 0) return { accepted: false, refusal: "evidence_detail_absent" };
  if (detail.length > MAX_ACTION_RECEIPT_EVIDENCE_LENGTH)
    return {
      accepted: false,
      refusal: `evidence_too_long:${String(detail.length)}:${String(MAX_ACTION_RECEIPT_EVIDENCE_LENGTH)}`,
    };
  const contract = (STARDEW_COMPLETION_CONTRACTS as Readonly<Record<string, CompletionContract | undefined>>)[actionId];
  if (contract === undefined || !Object.hasOwn(STARDEW_COMPLETION_CONTRACTS, actionId))
    return { accepted: false, refusal: `no_completion_contract:${actionId}` };
  const stripped = withoutSettlementEnvelope(detail);
  undeclaredEvidenceInJudgement = [];
  if (contract({ reasonCode: receipt.reasonCode, detail: stripped })) return { accepted: true, refusal: null };
  const undeclared = undeclaredEvidenceInJudgement;
  const declared = unfinishedReading(actionId as ExecutionRequest["action"], receipt.reasonCode);
  if (declared !== undefined && declared({ reasonCode: receipt.reasonCode, detail: stripped }))
    return { accepted: false, refusal: `before_its_postcondition:${receipt.reasonCode}` };
  if (undeclared.length > 0) return { accepted: false, refusal: `evidence_field_undeclared:${undeclared.join(",")}` };
  const parse = parseStardewEvidenceDetail(stripped);
  return { accepted: false, refusal: parse.refusal ?? `evidence_does_not_hold:${receipt.reasonCode}` };
}

/**
 * Whether this receipt proves the action completed.
 *
 * A FOLD over `STARDEW_COMPLETION_CONTRACTS`. An id that is not in the table is refused, and the `hasOwn` check is what
 * makes that a refusal rather than a prototype read: `STARDEW_COMPLETION_CONTRACTS["constructor"]` would otherwise hand
 * back a function and call it with the claim, which is a completion verdict nobody declared.
 *
 * THE SETTLEMENT ENVELOPE IS REMOVED HERE, ONCE, for every row - see `STARDEW_SETTLEMENT_ENVELOPE_FIELDS`.
 */
export function hasStardewCompletionEvidence(actionId: string, receipt: IntegrationReceiptEvidence): boolean {
  return judgeStardewCompletionEvidence(actionId, receipt).accepted;
}
