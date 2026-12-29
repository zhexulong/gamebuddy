/*
 * WHY THIS IS ITS OWN FILE. A criterion is a DECLARATION - what a day is for, and which published facts can state
 * it - and two other readers need it without the verdict that grades against it: `task-purpose.mjs` (the judge) and
 * `day-shortfall-facts.mjs` (the day's own shortfall, the facts a companion may be handed). Keeping the table beside
 * the judge forced a cycle the moment the facts needed a criterion, and a cycle is how one fact ends up with two
 * readers that disagree. So the table, its constructors and the closed vocabularies they are built from live here;
 * the verdict and the facts import them.
 */

/**
 * A task's PURPOSE, and the difference between it and an action's success.
 *
 * Three levels are decided in this product, and they are not interchangeable:
 *
 *   1. ACTION POSTCONDITION - did this one action do what it promised? Decided by the Mod's receipt and, on the
 *      Host side, by `judgeStardewCompletionEvidence`: the per-action evidence parser in
 *      `host/src/extensions/stardew/stardew-completion-contracts.ts`, gated one rule per action by
 *      `host/src/stardew-completion-evidence-coverage.test.ts`. A receipt whose state is `succeeded` but whose
 *      detail does not parse as THAT action's own postcondition is evidence of nothing, and this module refuses it.
 *
 *   2. TASK CRITERION - was the PURPOSE achieved? A purpose is a statement about the world, and it is never the
 *      same fact as "an action succeeded". `break_rock`'s postcondition is true when a rock left the layer; the
 *      purpose "a mine was entered and something was broken inside it" is false when the rock was on the surface.
 *      The table below is the only place a daily task is declared accomplished.
 *
 *   3. REPORT - what the run publishes and tells the player. It is projected FROM (2). It never decides (2).
 *
 * Measured: a `go_mining`-shaped day declared `[travel, enter_mine, break_rock]`, broke rocks on the surface, and
 * was counted as having accomplished the task because `break_rock` came back `succeeded`. The postcondition was
 * real; the purpose was never touched. So a criterion is composed from postconditions that TOGETHER state the
 * purpose, and "some declared action succeeded" satisfies none of them.
 *
 * ORDER IS PART OF A CRITERION ONLY WHERE THE PURPOSE IS A CAUSE. An ordered criterion (`ordered`, the default) matches
 * its steps forward through the receipt log, so it asserts that each earlier fact is a PRECONDITION of the next - and
 * the row must name that link in `because`. A row that cannot name it is unordered. Measured 2026-11-18 (`round76`): a
 * day that cleared, sowed, watered and tilled was reported `not_achieved`, because the criterion it was judged on
 * demanded the chain clearing-then-tilling-then-sowing. The chain is ONE way to prepare ground; she had sown into
 * ground that was already tilled, which is what a farmhand does, so the criterion graded the drawing instead of the day.
 *
 * GROUND IS GRADED BY ITS STATE AT THE END OF THE DAY, NEVER BY THE SWINGS THAT OPENED IT. That is the rule above applied
 * to a purpose about a PLOT rather than about a sequence: the day owes tiles that are tilled, sown and watered when it
 * ends, and it does not owe a Hoe swung once per tile. So a tile a SOWING named is tilled ground - `plant_seed` puts a
 * seed into that tile's soil, which is the one place a seed can go - and a day that sows into ground turned earlier has
 * laid the plot exactly as much as one that turned every tile itself. Measured 2026-11-23 (the round96 run published as
 * `tools/_multiday_routine-round96.result.json`): day 3 bought fifty parsnip seeds at Pierre's, sowed and watered twenty
 * tiles, turned FIVE of them with its own Hoe, and answered `till_soil 5/20`, because the criterion it was judged on
 * counted swings. The twenty tiles were the plot. What the reading keeps is how much of it was ground the day had to
 * open itself (`already_tilled`), so "expand" stays a measured word rather than an assertion.
 *
 * AND IT MAY NOT DEMAND WHAT THE DAY'S OWN ACTIONS CANNOT PRODUCE. Measured 2026-11-23 (`round96`, day 3,
 * `clear_and_plant_long_patch`): she tilled, sowed and watered fifty-eight tiles of the 20x3 strip at `(44,21)..(63,23)`
 * and was filed `not_achieved` for the two she did not - `(60,22)` and `(62,23)`, where two standing trees answered
 * `soil_not_diggable:occupied:tree` twice. Her own words that turn: 「就差两棵树占着的那两格。」 `chop_tree` is not among
 * the actions that day declares (`DAILY_TASK_ACTION_HINTS`), and the strip's own declaration says why - "a tile a tree
 * stands on is not a tile you till" - so the criterion asked for a shape the day's action set could not produce, and a
 * model that did everything right was filed as failed. A patch's denominator is therefore the tiles INSIDE its rectangle
 * that the day could make ready (`PATCH_OCCUPANT_REFUSAL` below), and the ones it could not are named in the verdict
 * rather than silently missed.
 *
 * WHAT A CRITERION MAY NOT DO. It may not read a fact the receipts do not publish, and it may not substitute a
 * readable neighbour for the purpose (clearing twenty pieces of clutter somewhere is not clearing the twenty the day
 * was given). Where the purpose needs a fact nothing publishes, the entry carries `missingFact` instead of `steps`: the
 * day is then `unjudged` with that sentence attached, and `judgeTaskPurpose` still cannot return `achieved` for it.
 *
 * UNJUDGED IS A THIRD ANSWER, NOT A QUIETER UNPROVEN. Measured 2026-11-20 (`round81`): day 3 was `sweep_yard_and_work`,
 * whose purpose is a fact nothing publishes, and its `unproven` verdict read as a failed day - the run was blocked for a
 * task no run could have passed. A purpose the receipts cannot decide by construction is our own reporting gap, so a gap
 * day never blocks. The other half is what keeps the state worth reading: a NON-gap day nobody proved still blocks every
 * time (`task_unproven`), and a run whose every day was a gap day is `task_purposes_nothing_judged` - judged by nothing is
 * not a pass. The gate over both halves is `a_day_task_whose_criterion_decides_nothing_is_not_reported_either_way` in
 * `task-purpose.test.mjs`.
 *
 * AND THE GAP NAMES THE FACT AND THE PRODUCER THAT DOES NOT PUBLISH IT. `missingFact` is the sentence a reader gets;
 * `unpublishedFact` is the same fact as data - its NAME, and the producer that would have to publish it
 * (`producerAt(path, anchor)`) or `null` when nothing in this tree is even the right place. The gate
 * `a_criterion_asks_for_a_fact_the_product_does_not_publish` in `task-purpose.test.mjs` walks every criterion in this
 * table - never a list of the gaps - resolves each required fact's producer, and fails naming the criterion and the
 * fact when one asks for a fact nobody publishes and does not say so. Measured 2026-11-19 (`round77`): two of the three
 * days answered `task_purpose_needs_an_unpublished_fact` while the gameplay was healthy (500 actions, 2 nights), and
 * the sentence was the only place the fact and the missing producer were written down.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { SWEEP_DAILY_TASKS } from "./multiday-daily-tasks.mjs";

/** This file's own URL, which every compiled Host artifact below is resolved against. */
const requireFromHere = createRequire(import.meta.url);

/** The one answer this tree gives for an artifact `pnpm --dir host build:test` was never run for. */
const HOST_ARTIFACT_ABSENT = "host_dist_test_artifact_absent: run pnpm --dir host build:test";

export const COMPLETION_CONTRACT_ARTIFACT = "../../host/dist-test/extensions/stardew/stardew-completion-contracts.js";
const GAME_WORLD_VOCABULARY_ARTIFACT = "../../host/dist-test/game-world-vocabulary.js";

/** Every compiled Host module this process has already loaded, so one artifact is read once however many facts cite it. */
const hostArtifacts = new Map();

const hostArtifactUrl = (relative) => new URL(relative, import.meta.url);

/** Whether the compiled artifact exists at all - the probe for a caller whose fact it can state without one. */
const hostArtifactBuilt = (relative) => existsSync(hostArtifactUrl(relative));

/**
 * One compiled Host module, loaded from `host/dist-test` WHEN A FACT NEEDS IT, and never at import time.
 *
 * <p>
 * WHY NOT A TOP-LEVEL IMPORT. This module is loaded by the live runners, by `seed-shortage.mjs` and by four suites. A
 * static `import ... from "host/dist-test/..."` makes the WHOLE file unloadable when the artifact was never built
 * (`ERR_MODULE_NOT_FOUND`, which reads as a missing file rather than a missing fact) and silently follows an artifact
 * older than the `host/src` it claims to be. Loading it where the fact is asked for keeps the file loadable and puts the
 * absence where the caller can act on it.
 * </p>
 * <p>
 * `fact` IS PART OF THE FAILURE, because the caller is usually a run: `purposeReceipts` asks the Host whether a receipt
 * is its own action's postcondition, and a run that cannot get that answer has to say WHICH action it could not judge
 * rather than `judgeStardewCompletionEvidence is not a function`.
 * </p>
 */
export function hostArtifact(relative, fact) {
  const loaded = hostArtifacts.get(relative);
  if (loaded !== undefined) return loaded;
  if (!hostArtifactBuilt(relative)) throw new Error(`${HOST_ARTIFACT_ABSENT} (asked for ${fact})`);
  const module = requireFromHere(relative);
  hostArtifacts.set(relative, module);
  return module;
}

/** A step of a criterion: one admitted postcondition, or `count` distinct receipts of it. */
const step = (actionId, { count = 1 } = {}) => Object.freeze(count === 1 ? { actionId } : { actionId, count });

/** A step satisfied by any one of several actions - the same purpose reached by different native seams. */
const anyOf = (...actionIds) => Object.freeze({ anyOf: Object.freeze(actionIds) });

/**
 * A criterion, and the causal link that makes its order unavoidable.
 *
 * `ordered` says the steps are read forward through the receipt log, so the earlier fact has to be a precondition of the
 * later one; `because` is where the row names that link. An ORDERED row without a link is an order the table invented,
 * and one the day cannot fail to violate when the farm offers the same work in another sequence - which is why the gate
 * over this table (`a_criterion_requires_an_order_the_world_does_not` in `task-purpose.test.mjs`) refuses it. An
 * unordered criterion takes its steps in whatever order the farm allowed, still from distinct receipts, and carries no
 * `because`: a row that declares both has not decided which it is.
 */
const criterion = (purpose, steps, { ordered = true, because, snapshot } = {}) =>
  Object.freeze({
    purpose,
    steps: Object.freeze(steps),
    ordered,
    because,
    ...(snapshot === undefined ? {} : { snapshot }),
  });

/**
 * What a task's reason rests on, one fact at a time.
 *
 * A `missingFact` sentence is a claim about TODAY's catalog, and until these declarations existed nothing re-read it:
 * `mine_ladder_to_depth` named `exit_mine` as `Experimental` long after the action was promoted to
 * `LiveVerified` with a live gate, and the tree went on answering "this task cannot be decided" for a criterion that
 * was writable. So the reason's load-bearing facts are declared in the closed vocabulary
 * `tools/check-stardew-task-gap-reasons.mjs` checks - a lifecycle, a postcondition, an action's presence, an evidence
 * field a receipt carries or cannot carry - and each is read back from the Mod's generated surface or the Host's
 * completion contract. The claim and the sentence are one fact with two spellings, which is why the gate also refuses
 * a claim whose action the sentence never names.
 */
const actionLifecycle = (actionId, lifecycle) => Object.freeze({ kind: "action_lifecycle", actionId, lifecycle });
const actionPostcondition = (actionId, name) => Object.freeze({ kind: "action_postcondition", actionId, name });
const presentEvidenceField = (actionId, field) => Object.freeze({ kind: "present_evidence_field", actionId, field });

/**
 * The half of a reason no artifact can decide, with the artifact that would refute it.
 *
 * Declared rather than implied, because an absence nobody enumerates - "no published family says which tile the piece of
 * furniture came to rest on" - is a debt: the reader has to be able to check it without a run, and the next lane has to
 * know which file to change to retire it.
 */
const proseReason = (refutableBy) => Object.freeze({ kind: "prose", refutableBy });

/**
 * The producer that does not publish a fact, named by its FILE and an ANCHOR that file must still contain.
 *
 * An anchor rather than a line, for the reason `mine_ladder_to_depth` paid for: `FarmhandActionDefinitions.cs:270` was
 * true when it was written and held another declaration a month later, so a line is a claim about a layout. The anchor
 * is a token the producer writes (`shop_purchase: (claim) =>`, `place_owned_object_postcondition_unavailable`), the
 * gate finds the line it sits on today, and the reading it prints carries that line - derived, never typed here.
 */
const producerAt = (path, anchor) => Object.freeze({ path, anchor });

/**
 * The fact a purpose needs and no producer publishes: what it is, and who would have to publish it.
 *
 * `producer: null` is a reading of this tree rather than a shrug: for `home_upgrade` no action's postcondition is the
 * carpenter's answer, and the branch that offers the upgrade is the game's own dialogue script, so there is no row to
 * amend and no key to add - only an action that does not exist yet. Where a row DOES exist and stops one field short,
 * the producer names it, and the gate prints the line the row is on today.
 */
const unpublishedFact = (name, producer = null) => Object.freeze({ name, producer });

/**
 * A purpose that cannot be decided from published facts, with the fact that would be needed.
 *
 * This is not an exclusion from the gate: the gate requires every rotation task to have an entry, and this entry
 * still answers `unjudged` rather than `achieved` for any receipt set, however complete.
 *
 * `reason` says whether the blocker itself is machine-checkable (`mechanical`) or rests on an absence no artifact
 * enumerates (`prose`), and `tools/check-stardew-task-gap-reasons.mjs` holds the declaration and the claims to each
 * other in both directions. A reason may not cite a source LINE - `file.cs:270` is a claim about a layout no gate can
 * re-check, and it is how this table's stale entry looked true. `fact` is the same missing fact as DATA
 * (`unpublishedFact`), so the gate can name it and resolve the producer that would have to publish it without parsing
 * the sentence.
 */
const gap = (purpose, missingFact, { reason, claims, fact }) =>
  Object.freeze({ purpose, missingFact, reason, claims: Object.freeze(claims), unpublishedFact: fact });

/**
 * A purpose that is a SHAPE in the world, declared as the rectangle it asks for.
 *
 * `steps` cannot state this one: a patch is not "these actions happened", it is "the tiles those actions changed
 * form one 3x20 strip". So the entry declares the rectangle, and beside it the actions whose own postcondition names
 * the tile it changed and the evidence field that name is in - the only tile coordinates any receipt publishes.
 * Whether a set of coordinates contains the declared rectangle is decided in `tile-patch.mjs`.
 */
const patch = (purpose, { width, height, tilledBy, croppedBy }) =>
  Object.freeze({
    purpose,
    patch: Object.freeze({ width, height }),
    tilledBy: Object.freeze(tilledBy),
    croppedBy: Object.freeze(croppedBy),
  });

/** One action that proves a tile is tilled or carries a crop, and the evidence field that names the tile. */
const tileProof = (actionId, tileField) => Object.freeze({ actionId, tileField });

/**
 * A purpose that is a COUNT OF SEPARATE THINGS TAKEN OFF THE GROUND, and no place anywhere in it.
 *
 * <p>
 * THIS IS WHAT A CLEARING DAY CAN PROVE. It used to be a gap: `clear_east_patch` asked for "the east patch" left
 * without weeds and rocks, and no published fact says which part of the farm is east - the farm arrives as one `Farm`
 * map with one tile grid, and `cut_weeds`, `cut_grass`, `break_rock` and `chop_tree` publish no `location` at all. So
 * the day was `unjudged` by construction, and what she was asked to hold was a region the world never states (the
 * owner's rule: the perception layer publishes anchors, never a hard-coded east area).
 * </p>
 * <p>
 * WHAT THE FOUR RECEIPTS DO STATE is the opaque `target` id of the thing each one removed - `target=weed_01` on
 * `weeds_cut`, the same `target` on the `*_gone` settlements those actions answer with - so the honest purpose is a
 * COUNT: twenty separate pieces cleared, wherever they stood. No shape and no place, because neither is published.
 * </p>
 * <p>
 * THE JUDGE COUNTS DISTINCT TARGETS, NEVER RECEIPTS, and that is the rounds-96 rule applied to loot rather than to
 * ground: twenty receipts can name fifteen things (`weed_target_gone` answers the tile an earlier node already cut, and
 * `rock_source_gone` the stone an earlier swing removed), exactly as twenty hoe swings are not a plot. `clearedBy` states,
 * per action, the field that names the thing - beside the id, so a clearing action that names its target differently is a
 * declaration and not an assumption.
 * </p>
 */
const clearedPieces = (purpose, { atLeast, clearedBy }) => {
  if (!Number.isInteger(atLeast) || atLeast < 1) throw new Error("stardew_cleared_pieces_needs_its_count");
  if (!Array.isArray(clearedBy) || clearedBy.length === 0) throw new Error("stardew_cleared_pieces_needs_its_actions");
  return Object.freeze({
    purpose,
    pieces: Object.freeze({ atLeast }),
    clearedBy: Object.freeze(clearedBy),
  });
};

/** One action that removed something, and the evidence field that names the thing it removed. */
const targetProof = (actionId, targetField) => Object.freeze({ actionId, targetField });

/**
 * A purpose that is a COUNT OF TILES on one map, with no shape declared.
 *
 * <p>
 * `patch` asks for a rectangle; a farm's own plot need not be one, and `round96`'s was not - twenty tiles in a 7x3 block
 * missing a corner. So this declares the count and, beside it, the actions whose own postcondition names the tile it
 * changed and the evidence field that name is in, exactly as `patch` does and for the same reason. The judge counts
 * TILES and never receipts: twenty swings of the Hoe on ONE tile is not a plot, which is the difference between this and
 * a step list.
 * </p>
 * <p>
 * `boughtBy` is the half its name carries - seeds were BOUGHT - and it is an action list without a tile because a
 * purchase names a counter and a stack, not ground. `tilledBy` is NOT a demand here: it is the evidence that tells the
 * ground the day opened from the ground it inherited (`already_tilled`), and a plot whose sowing never needed the Hoe
 * passes without it.
 * </p>
 */
const plot = (purpose, { tiles, boughtBy, tilledBy, sownBy, wateredBy }) =>
  Object.freeze({
    purpose,
    plot: Object.freeze({ tiles }),
    boughtBy: Object.freeze(boughtBy),
    tilledBy: Object.freeze(tilledBy),
    sownBy: Object.freeze(sownBy),
    wateredBy: Object.freeze(wateredBy),
  });

/**
 * A purpose about WHERE the day's own facts happened: two receipt shapes that state a map, and a declared map set.
 *
 * <p>
 * `steps` cannot state this one. A step list matches ACTION IDS, and the purpose here is not "a receipt of `talk_to_npc`
 * came back" but "the words happened on a map the declaration answers as town" - a different question about the same
 * receipt, so the entry names the FIELD that carries the map beside the actions that carry it. The two shapes are not the
 * same field: a conversation publishes `location`, a door transition publishes `actual=<map>:x,y`, and a criterion that
 * read one field for both would read nothing.
 * </p>
 */
const townVisit = (purpose, { arrival, conversation }) =>
  Object.freeze({
    purpose,
    town: Object.freeze({
      arrival: Object.freeze({ actionIds: Object.freeze(arrival.actionIds), field: arrival.field }),
      conversation: Object.freeze({ actionIds: Object.freeze(conversation.actionIds), field: conversation.field }),
    }),
  });

/**
 * EVERY OCCUPANT THE MOD DECLARES A CLEARING ACTION FOR, and which action clears it.
 *
 * <p>
 * Read from the Mod's own `Clears(...)` declarations through the reader the clearing-vocabulary gate publishes
 * (`gates/stardew/audit-stardew-clearing-vocabulary.mjs`), the same one `tools/live-run/slices/patch-3x20.mjs` measures
 * the farm with - so a kind that gains or loses a clearer changes this criterion in the same edit, and no kind list is
 * written here to drift. A kind in the Mod's vocabulary with NO clearer appears in no row: nothing published removes it,
 * which is a fact about the tile and not a missing reading.
 * </p>
 */

/**
 * THE ACTIONS WHOSE OWN POSTCONDITION IS ABOUT WHAT SHE IS CARRYING, and the direction each one proves.
 *
 * <p>
 * A purpose about her pack cannot be read FROM the pack. `inventoryItemFacts` publishes it - 36 rows of slot, item and
 * stack - but on the OBSERVATION (`integrations/stardew/farmhandexecutioncontroller.targetdiscovery.cs`,
 * `DiscoverInventoryItemFacts`), and this judge reads RECEIPTS. Measured `round85`: `sweep_carried_things` answered
 * `unjudged` for a day that had already shipped an item and put a seed in the ground, because its criterion asked for a
 * backpack before/after that no receipt carries - undecidable BY CONSTRUCTION rather than unproduced. What a receipt does
 * prove is that a carried stack was spent to do something, and that is the act the day's own prompt asks for.
 * </p>
 * <p>
 * ONE DECLARATION, NOT A LIST INSIDE THE CRITERION. `spends` is the direction the action's own completion rule proves:
 * `true` when its receipt requires the count of the item it names to FALL (the seed that went into the ground, the post
 * that left the pack, the geode that was opened), `false` when it requires that count to RISE (a forage picked up, a crop
 * harvested). The gate `a_new_action_that_proves_a_pack_count_is_declared` derives its population from the published
 * action surface crossed with the Host's completion contract - every action whose receipt can carry a pack count - and
 * fails naming any such action with no row here.
 * </p>
 * <p>
 * FIVE ROWS PUBLISH NO COUNT AT ALL, and no artifact could derive them: `use_item` eats a carried food, `open_geode`
 * spends a carried geode, `use_warp_item` spends the warp item, and the two tailoring actions spend the material and the
 * dye they name by slot. Their evidence names a slot and not a before/after pair, so they are declared with the reason -
 * and the gate refuses a row outside its derived population that claims the pack went UP, because nothing would prove it.
 * </p>
 */
export const CARRIED_ITEM_ACTIONS = Object.freeze({
  // A pack count falls: the stack named by the receipt is spent to do the thing.
  bait_crab_pot: Object.freeze({ spends: true, because: "the bait leaves the pack into the pot" }),
  dye_clothing_with_item: Object.freeze({
    spends: true,
    because: "the dye items the receipt names are spent on the garment",
  }),
  fertilize_tile: Object.freeze({ spends: true, because: "the fertilizer stack leaves the pack onto the soil" }),
  open_geode: Object.freeze({
    spends: true,
    because: "the geode leaves the pack and the counter hands back what was inside",
  }),
  place_crab_pot: Object.freeze({ spends: true, because: "the pot leaves the pack onto the water's edge" }),
  place_owned_object: Object.freeze({ spends: true, because: "the stack leaves the pack onto the ground" }),
  place_wood_fence: Object.freeze({ spends: true, because: "the fence leaves the pack onto the field" }),
  plant_sapling: Object.freeze({ spends: true, because: "the sapling leaves the pack into the ground" }),
  plant_seed: Object.freeze({ spends: true, because: "the seed stack leaves the pack into the soil" }),
  redeem_prize_ticket: Object.freeze({ spends: true, because: "the prize ticket leaves the pack into the machine" }),
  ship_item: Object.freeze({
    spends: true,
    because: "the stack leaves the pack into the shipping bin, which is how a farmhand sells",
  }),
  tailor_clothing: Object.freeze({ spends: true, because: "the cloth the receipt names is spent on the garment" }),
  use_item: Object.freeze({ spends: true, because: "the food the actor was carrying is eaten" }),
  use_warp_item: Object.freeze({ spends: true, because: "the warp item is spent by arriving" }),
  // A pack count rises: the receipt proves something entered the pack.
  chest_retrieve: Object.freeze({ spends: false, because: "the chest hands the stack back into the pack" }),
  claim_mail_attachment: Object.freeze({ spends: false, because: "the letter's contents arrive in the pack" }),
  claim_museum_reward: Object.freeze({ spends: false, because: "the museum's reward arrives in the pack" }),
  collect_animal_product: Object.freeze({ spends: false, because: "the product arrives in the pack" }),
  collect_crab_pot_output: Object.freeze({ spends: false, because: "the pot's catch arrives in the pack" }),
  cook_recipe: Object.freeze({
    spends: false,
    because:
      "the dish arrives in the pack; what its ingredients cost is published beside it as the materials' own rule",
  }),
  fish_here: Object.freeze({ spends: false, because: "the catch arrives in the pack" }),
  harvest_crop: Object.freeze({ spends: false, because: "the harvest arrives in the pack" }),
  move_placed_furniture: Object.freeze({
    spends: false,
    because: "the piece is picked UP off the floor into the pack",
  }),
  pan_ore: Object.freeze({ spends: false, because: "the ore arrives in the pack" }),
  pickup_item: Object.freeze({ spends: false, because: "the pickup arrives in the pack" }),
  take_pedestal_item: Object.freeze({ spends: false, because: "the pedestal hands its piece into the pack" }),
});

/** The declared actions a receipt can prove spent what she was carrying, in one spelling derived from the table above. */
export const CARRIED_ITEM_SPEND_ACTIONS = Object.freeze(
  Object.entries(CARRIED_ITEM_ACTIONS)
    .filter(([, row]) => row.spends === true)
    .map(([actionId]) => actionId),
);

/**
 * The USING half of the day, which is the same population one act short.
 *
 * `ship_item` is the sale the prompt names second, and it is a spend too - so it is its own step, and it cannot also
 * answer the using step: two shipments are two sales, not "used something and sold something". Derived by subtraction
 * rather than written again, so a sale that stops spending cannot drift from the criterion that names it twice.
 */
export const CARRIED_ITEM_USE_ACTIONS = Object.freeze(
  CARRIED_ITEM_SPEND_ACTIONS.filter((actionId) => actionId !== "ship_item"),
);

/**
 * The population of movement actions, read from the group the Mod's own registrations declare.
 *
 * <p>
 * Measured 2026-11-21 (`round88`, day 1, `a_fish_from_the_water`): three smallmouth bass came back - three `fish_here`
 * receipts, `fish_caught`, `location=Forest`, `tile=46,25` - and the criterion answered `not_achieved`, because its
 * waypoint half named `navigate_to_destination` and `travel` as the only ways to reach the water. That day's two
 * `navigate_to_destination` dispatches were both abandoned on a large bush (`navigation_approach_unavailable`,
 * `approach_blocked_by=large:Bush@49,10`); she walked there herself instead - `move_to_tile` to `40,64` and
 * `enter_exit` at `Farm:41,65 -> Forest:68,0` - and the row graded the route rather than the day.
 * </p>
 * <p>
 * SO THE POPULATION IS THE SURFACE'S, NOT A LIST HERE. `action-handler-groups.v1.json` is the generated statement of
 * which handler group each registration belongs to (`FarmhandActionHandlerGroup.Movement` in
 * `integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`), written by
 * `integrations/stardew/action-development/src/action-source-projection-producer.mjs` and held to that source by the
 * surface's own drift gates; `handlerGroup: "movement"` is the Mod saying "this action moves her". A movement action
 * added tomorrow answers the waypoint half with no edit here, which is the point: the criterion is about being at
 * fishable water, never about which seam carried her.
 * </p>
 */
const ACTION_HANDLER_GROUPS = new URL(
  "../../integrations/stardew/action-development/contracts/generated/action-handler-groups.v1.json",
  import.meta.url,
);

/**
 * THE TWO MOVEMENTS WHOSE OWN RECEIPT NAMES NO PLACE SHE CAME TO REST, and what it carries instead.
 *
 * Declared rather than dropped quietly, for the reason every exemption in this tree is declared: an exclusion nobody
 * enumerates is a debt. `face_direction`'s `actor_facing_matches` evidence is `direction` and `moving`, and
 * `mount_transport`'s `horse_mounted` is `target`, `horse_id`, `mounted` and `mounting`
 * (`host/src/extensions/stardew/stardew-completion-contracts.ts`) - each proves an act of movement and no arrival, so neither can answer
 * "she went to the water".
 *
 * WHAT THE GATE CAN AND CANNOT READ: whether a receipt says where she ended is a sentence about one action's evidence,
 * so the gate does not re-derive it from a key name - `mount_transport`'s `target` names the horse rather than a tile, and
 * `ride_bus` names its stations `origin`/`destination`, so any key-name rule lands on the wrong side of both. The two
 * things it does hold are
 * the two it can: the criterion reads exactly the derived group minus these rows, and every row here is still an action
 * the surface groups as movement with a reason attached, so the exemption expires instead of outliving its subject.
 */
export const MOVEMENT_ACTIONS_WITHOUT_ARRIVAL = Object.freeze({
  face_direction: "turns her where she stands: `direction` and `moving`, no tile she arrived on",
  mount_transport: "puts her on the transport: `target`, `horse_id`, `mounted` and `mounting`, no tile she arrived on",
});

/**
 * Every action the Mod publishes as movement, the two above excepted.
 *
 * Fails closed on an artifact that declares no movement action, for the reason `readExecutionPopulation` in
 * `multiday-daily-tasks.mjs` does: an empty population would answer every fishing day with "no movement happened"
 * while looking like a reading.
 */
function readMovementActions() {
  const artifact = JSON.parse(readFileSync(ACTION_HANDLER_GROUPS, "utf8"));
  const movement = (artifact.actions ?? []).filter((row) => row.handlerGroup === "movement");
  if (movement.length === 0) throw new Error("stardew_action_handler_groups_have_no_movement_actions");
  return movement.map((row) => row.actionId).filter((actionId) => !(actionId in MOVEMENT_ACTIONS_WITHOUT_ARRIVAL));
}

const MOVEMENT_ACTIONS = Object.freeze(readMovementActions());

/**
 * WHICH MAPS ARE THE TOWN, which is a declaration THIS TREE HAS TO MAKE.
 *
 * <p>
 * THE ENGINE HAS NO SUCH GROUPING, and that is a reading of the engine rather than a shortcut: `StardewValley.Locations`
 * declares one class per map (`Town.cs`, `SeedShop.cs`, `ManorHouse.cs`, `LibraryMuseum.cs`, `JojaMart.cs`,
 * `CommunityCenter.cs`, `FishShop.cs`, `AnimalShop.cs`, `AdventureGuild.cs`, ...) and no membership set anywhere - `Town`
 * is the name of ONE map, not of a family. The only word the engine uses for a group of them is
 * `LocationData.MusicIsTownTheme` (`GameLocation.cs:3186`, read by `Game1.cs:4564`), and that is a music flag in the
 * location CONTENT data: it says whose music is the town theme, not which maps are the town, and content data is not in
 * this tree at all. So the set below is OURS, `TOWN_MAP_ANSWERS`, and every answer carries its own reason.
 * </p>
 * <p>
 * THE NAMES ARE THE ENGINE'S OWN, and they have to be: `talk_to_npc` publishes `location=<NameOrUniqueName>` and a door
 * transition publishes `actual=<NameOrUniqueName>:x,y`, so a receipt names a map the way the engine spells it and a set
 * written in any other spelling would decide nothing. THE POPULATION is the maps this product can say out loud
 * (`LOCATION_NAMES_ZH`, the table `位置:` renders from), which is the one place this tree writes map names down: every
 * one of them is answered here, in both directions, and a map added to that table tomorrow fails at import until it is
 * answered. Measured 2026-11-23 (`round98`, day 2 `town_visit`): she walked Farm -> BusStop -> Town, the receipt named
 * `Town`, and the day still answered `task_purpose_needs_an_unpublished_fact` - the only thing missing was this table.
 * </p>
 * <p>
 * A MAP OUTSIDE THE POPULATION IS ANSWERED BY NOTHING, and that is a fact the verdict prints rather than hides
 * (`townMapsUndeclared`): a conversation in a map no answer covers is not town here, and a reader is told which map it
 * was instead of being handed a quiet `not_achieved`. A town interior the spoken table gains tomorrow is answered in the
 * same edit that adds it, by construction.
 * </p>
 */
const inTown = (because) => Object.freeze({ inTown: true, because });
const outsideTown = (because) => Object.freeze({ inTown: false, because });

export const TOWN_MAP_ANSWERS = Object.freeze({
  // IN THE TOWN: Pelican Town's own map and the buildings that open off it.
  Town: inTown("the town map itself - its square, its streets and the doors every errand in it opens"),
  Saloon: inTown("the Stardrop Saloon stands on the town square, and its door is on that map"),
  SeedShop: inTown("Pierre's general store stands on the town square, with the family's rooms above it"),
  ManorHouse: inTown("Mayor Lewis's house is one of the town map's own doors"),
  ArchaeologyHouse: inTown("the museum and library stand on the town map's north side"),
  Blacksmith: inTown("Clint's smithy opens off the town square's east side"),
  Hospital: inTown("Harvey's clinic is the building on the town square's east side"),
  CommunityCenter: inTown("the community centre is the building north of the square"),
  JojaMart: inTown("Joja Mart stands on the town map's east side"),
  JoshHouse: inTown("Alex's house is on the town map, beside its river"),
  // NOT THE TOWN: the farm and its buildings, the roads out, and the places the roads lead to.
  Farm: outsideTown("the farm, which is the map the round wakes up on"),
  FarmHouse: outsideTown("the farmhouse, on the farm"),
  Greenhouse: outsideTown("the greenhouse, on the farm"),
  Cellar: outsideTown("the cellar, under the farmhouse"),
  Barn: outsideTown("a barn, on the farm"),
  BigBarn: outsideTown("a barn, on the farm"),
  DeluxeBarn: outsideTown("a barn, on the farm"),
  Coop: outsideTown("a coop, on the farm"),
  BigCoop: outsideTown("a coop, on the farm"),
  DeluxeCoop: outsideTown("a coop, on the farm"),
  Shed: outsideTown("a shed, on the farm"),
  Cabins: outsideTown("the cabins, on the farm"),
  BusStop: outsideTown("the stop at the end of the farm road: a stop on the way to town is not the town"),
  Backwoods: outsideTown("the backwoods between the farm and the mountain"),
  Mountain: outsideTown("the mountain, where the carpenter, the guild and the mine entrance are"),
  Forest: outsideTown("the forest south of the farm, whatever houses and shops open onto it"),
  Beach: outsideTown("the beach, where the fish shop stands"),
  Railroad: outsideTown("the railroad north of the mountain"),
  Desert: outsideTown("the desert, reached by bus"),
  Mine: outsideTown("the mine"),
  UndergroundMine: outsideTown("a mine level"),
  AnimalShop: outsideTown("Marnie's ranch in the forest"),
  FishShop: outsideTown("Willy's shop on the beach"),
  IslandWest: outsideTown("the island"),
  IslandEast: outsideTown("the island"),
  IslandSouth: outsideTown("the island"),
  IslandNorth: outsideTown("the island"),
  IslandFarmHouse: outsideTown("the island's farmhouse"),
});

/**
 * What crossing these answers with the map names the product can say finds: both directions, and a reason on every answer.
 *
 * Pure over its two inputs so the falsifier can hand it a vocabulary this repository does not have. An answer set that
 * declares no town at all is a finding too - a table that makes every map outside the town would agree with a criterion
 * that can never fire, which is the failure this table exists to remove.
 */
export function townMapFindings(answers, names) {
  const findings = [];
  const answered = answers ?? {};
  const named = new Set(names ?? []);
  for (const [map, answer] of Object.entries(answered)) {
    if (!named.has(map)) findings.push(`town_answer_for_a_map_the_product_does_not_name:${map}`);
    if (typeof answer?.because !== "string" || answer.because.trim().length === 0)
      findings.push(`town_answer_without_its_reason:${map}`);
  }
  for (const map of named) if (!Object.hasOwn(answered, map)) findings.push(`map_with_no_town_answer:${map}`);
  if (Object.values(answered).every((answer) => answer?.inTown !== true)) findings.push("town_answers_declare_no_town");
  return findings;
}

// THE DECLARATION ABOVE IS CHECKED AGAINST THE MAP NAMES THE PRODUCT CAN SAY when that table is built: `位置:` renders
// from it, so it is the population this table has to answer. Without the artifact the population cannot be read, and the
// gate that owns this rule - `task-purpose.test.mjs#every_map_the_product_can_say_is_answered_as_town_or_not` - is the
// reading that reports the absence by name (`host_dist_test_artifact_absent`) instead of agreeing with a table it never
// checked.
if (hostArtifactBuilt(GAME_WORLD_VOCABULARY_ARTIFACT)) {
  const { LOCATION_NAMES_ZH } = hostArtifact(GAME_WORLD_VOCABULARY_ARTIFACT, "the map names the `位置:` line renders");
  const TOWN_FINDINGS = townMapFindings(TOWN_MAP_ANSWERS, Object.keys(LOCATION_NAMES_ZH));
  if (TOWN_FINDINGS.length > 0) throw new Error(`stardew_town_map_declaration_invalid:${TOWN_FINDINGS.join("|")}`);
}

/** The declared town, derived from the answers above: one spelling of the set, so a member cannot drift from its answer. */
export const TOWN_MAPS = Object.freeze(
  Object.entries(TOWN_MAP_ANSWERS)
    .filter(([, answer]) => answer.inTown)
    .map(([map]) => map),
);

const TOWN_MAP_SET = new Set(TOWN_MAPS);

/** Whether a receipt's map is one the declaration answers as town - the only membership test the criterion performs. */
export const inTownMap = (map) => typeof map === "string" && TOWN_MAP_SET.has(map);

/**
 * What each rotation task's purpose requires, keyed by the task ids in `multiday-daily-tasks.mjs`.
 *
 * Each criterion reads only postconditions the Mod already publishes and the Host already validates, and each one
 * requires at least two of them, so no single action's success can satisfy a task.
 */
export const TASK_PURPOSE_CRITERIA = Object.freeze({
  clear_ground_clutter: clearedPieces("twenty separate pieces of clutter were cleared off the ground", {
    atLeast: 20,
    // ALL FOUR ARE THE DAY'S OWN DECLARED ACTIONS (`DAILY_TASK_ACTION_HINTS.clear_ground_clutter`), and each names what it
    // removed in `target`. `break_resource_clump` is deliberately NOT among them: its receipt names the clump it cleared, and the
    // day's own declaration does not offer it, so adding it here would widen a criterion past the work it asks for.
    clearedBy: [
      targetProof("cut_weeds", "target"),
      targetProof("cut_grass", "target"),
      targetProof("break_rock", "target"),
      targetProof("chop_tree", "target"),
    ],
  }),
  // THE DAY AFTER A HARVEST DAY OWES THE GROUND, NOT THE HARVEST.
  //
  // Measured (`round89`, `.live-runs/game-ladder/2026-11-21T20-38-52-354Z-multiday_routine`, day 2): she bought fifteen
  // parsnip seeds at the SeedShop, sowed all fifteen into the plot the cauliflowers had left, watered all fifteen - and
  // the day answered `not_achieved`, because this row read `[harvest_crop, plant_seed]` and nothing was ripe. She had
  // brought in all three cauliflowers on DAY 1, to pay for copper, so the harvest half had already happened one day early
  // and the row graded a step the day could not have owed.
  //
  // THE WINDOW IS THE DAY, and that is what makes this a criterion fix rather than a run-window fix. `judgeTaskPurpose` is
  // handed the receipts ONE DAY's dispatches minted (`receiptsSince(factsBefore)` in the runner, for the day's verdict and
  // for its wake alike), so a harvest that happened yesterday is not a fact this verdict can see - and widening it to the
  // run would make `decideDayWake`'s `objectiveMet` true at her first watering, because the harvest was already banked.
  // Ending a day early is a wake defect, and this row is not allowed to buy one. So the harvest leaves the step list and
  // the purpose says what the day still owed: the ground a crop came off was replanted and watered.
  //
  // `plant_seed` STAYS A STEP, and not because the day is graded on the sowing alone: `taskSowsSeed`
  // (`tools/lib/seed-shortage.mjs`) reads this row to decide whether a planting day is handed its seed supply at all, so a
  // criterion that dropped the sowing would silently stop handing a `water_and_harvest` day its seeds. `harvest_crop`
  // stays in `DAILY_TASK_ACTION_HINTS`, where the day's own reach is declared: the harvest is still work such a day does,
  // it is just not the work that decides it. What that costs is written in the row's own `because`.
  water_and_harvest: criterion(
    "the ground a crop came off was replanted and watered",
    [step("plant_seed"), step("water_crop")],
    {
      because:
        "`plant_seed` refills the ground `harvest_crop` emptied and `water_crop` proves the tile it turned wet, so the " +
        "sowing has to come first - and NOTHING IS BROUGHT IN BY THIS ROW: a day that plants and waters and harvests " +
        "nothing passes, because the harvest such a day follows already happened in a day of its own. The cost of that, " +
        "written here so it is not discovered later: with the harvest gone the watering is the only half that can fail a " +
        "day which does its sowing, so an idle day is caught by the sowing and a dry one by the water. If that ever reads " +
        "as too weak, the answer is another step the day can actually owe in its own receipts - never the run window, " +
        "which would end the day at her first watering.",
    },
  ),
  forage_and_trees: criterion(
    "something was picked up and a tree was shaken",
    [step("pickup_item"), step("shake_tree")],
    { ordered: false },
  ),
  craft_and_place_machine: criterion(
    "a machine was crafted, then put down, then put to work",
    [step("craft_item"), step("place_owned_object"), step("machine_load")],
    {
      because:
        "`place_owned_object` sets down the object `craft_item` produced, and `machine_load` fills that very machine - each later fact names an object the earlier one made",
    },
  ),
  // WAS A GAP, AND THE GAP EXPIRED THE WAY THE RULE SAYS A GAP SHOULD: BY PUBLISHING THE FACT, NOT BY WEAKENING THE
  // CRITERION. The entry asked for "the map the purchase happened on" and named the producer that would have to publish
  // it (`shop_purchase: (claim) =>`); measured `round92`
  // (`.live-runs/game-ladder/2026-11-22T09-12-45-412Z-multiday_routine`, day 3), two purchases succeeded at Pierre's
  // counter and the day answered `unjudged · task_purpose_needs_an_unpublished_fact` because `shop=SeedShop;owner_tile=4,17`
  // named a shop and a coordinate and never a map - `4,17` is a tile in that shop and a tile on the Farm.
  //
  // The receipt now carries `location` (the producer writes the map the body stood on, the same key `till_soil` and
  // `remove_placed_item` write) and the Host's `shop_purchase` row REQUIRES it, so an admitted purchase is a purchase
  // that names where it happened - which is what makes this purpose decidable from receipts. No step here reads the
  // observation, and no key was added to accommodate the criterion.
  //
  // UNORDERED, because the post is collected whenever she is home and buying has no need to come first: the two receipts
  // are one purchase and one collection, and either order is a day that did its errand. IT STILL DOES NOT TEST
  // TOWN-NESS: the declaration below answers which maps are the town, and this row is decided by the two receipts alone -
  // a purchase at a counter outside the valley floor is a purchase, and tightening this row is a separate decision.
  town_market: criterion(
    "something was bought in town and the post was brought in",
    [step("shop_purchase"), step("claim_mail_attachment")],
    { ordered: false },
  ),
  // WAS THE LAST GAP IN THE TABLE, AND THE GAP EXPIRED BY DECLARING THE FACT, NOT BY REMOVING THE SENTENCE. `talk_to_npc`
  // has published the map since it existed (`talk_to_npc_talked`'s evidence carries `location=<NameOrUniqueName>`), and a
  // door transition has published the map it arrived on (`actual=<NameOrUniqueName>:x,y`), so the receipts were never the
  // missing half; the missing half was a DECLARATION of which maps count as the town, which is now `TOWN_MAP_ANSWERS`
  // above. Measured 2026-11-23 (`round98`, day 2): she walked Farm -> BusStop -> Town, the `enter_exit` into `Town` was
  // published, and the day answered `task_purpose_needs_an_unpublished_fact` for want of a table - a whole day measured
  // nothing. What the criterion reads now is those two receipts and nothing else: not her own account of the trip, and not
  // the snapshot's `location`, which is where she stands and not where the words happened.
  //
  // TWO RECEIPTS, NOT ONE, because the day's own prompt asks for both halves (「去一趟镇上，找个人说说话」): a day that
  // stays on the farm and a day that walks to town and speaks to nobody are different days, and both miss the purpose.
  // ORDERED, and the order is a cause: the arrival is how she got there, so a conversation that precedes every arrival in
  // town is a conversation somewhere else in a run that happened to visit town afterwards. Each shape is declared with the
  // field it reads, and the population of shapes is the one below - the door (and the plain warp tile under the same id),
  // which is how every run so far has got there. FOUR OTHER TRANSITIONS ALSO PUBLISH AN ARRIVAL AND ARE NOT READ: `ride_minecart`, `use_obelisk` and
  // `use_warp_item` write the same `actual=<map>:x,y` this row parses, and `ride_bus` names its stations
  // `origin`/`destination`. WHAT THIS ROW CANNOT SAY is that none of them lands in a declared town map - the minecart
  // stations come from content data (`DiscoverMinecartTargets` reads `Data/Minecarts`), which is not in this tree - so an
  // arrival by station is the shape to add here, and the receipt that would ask for it is
  // `ride_minecart ... actual=<a declared town map>:x,y`.
  town_visit: townVisit("a conversation happened in town, after she went there", {
    arrival: { actionIds: ["enter_exit"], field: "actual" },
    conversation: { actionIds: ["talk_to_npc"], field: "location" },
  }),
  mine_delve: criterion(
    "a mine level was entered and something was broken after it",
    [step("enter_mine"), anyOf("break_rock", "break_container")],
    {
      because:
        "the purpose is something broken INSIDE a mine, so `enter_mine` has to come first - a `break_rock` on the surface is the run this table exists for",
    },
  ),
  store_and_sort: criterion(
    "something was put into a chest and taken back out",
    [step("chest_store"), step("chest_retrieve")],
    {
      because:
        "`chest_retrieve` can only take out of a chest what `chest_store` put in it: the two receipts are one chest's contents before and after",
    },
  ),
  tidy_and_repair: criterion(
    "debris was cleared and something placed was put away",
    [step("break_resource_clump"), anyOf("clear_twig", "remove_placed_item")],
    { ordered: false },
  ),
  tend_the_animals: criterion(
    "an animal was petted, fed, and its product collected",
    [step("pet_animal"), step("feed_animal"), step("collect_animal_product")],
    { ordered: false },
  ),
  dress_and_display: criterion(
    "something else was put on and the house was given a display",
    [step("equip_wearable"), anyOf("dress_mannequin", "set_sign_display")],
    {
      because:
        "`dress_mannequin` and `set_sign_display` both display what she is wearing or holding, so `equip_wearable` has to come first for the display to be of THAT thing",
    },
  ),
  // THE ONE CRITERION THAT COUNTS TILES IN A SHAPE, and the only one that asks for a SHAPE rather than naming actions: a
  // purpose made of steps is satisfied by one receipt per step, and "tilled, then planted, then watered" is three
  // steps a single tile answers in three dispatches. The clearing day cannot prove a shape at all - its receipts name an
  // opaque target and no tile (`clear_ground_clutter` above) - so it asks for a COUNT, and this entry asks for the shape
  // nothing else measures: sixty tiles, all tilled, all carrying a crop, inside a 3x20 strip - a plot longer than the
  // 13x13 window one snapshot sees, so the boundary has to survive her walking out of view.
  //
  // "SIXTY" IS THE RECTANGLE, NOT A COUNT OF GROUND: a tile a tree stands on is a tile this strip is not made of
  // (`PATCH_OCCUPANT_REFUSAL` above, measured `round96`), so the denominator is the tiles of that rectangle the day's
  // own declared actions could make ready - sixty on open ground, fifty-eight when two trees are in the way.
  clear_and_plant_long_patch: patch(
    "one long strip, three tiles wide and twenty long, was tilled and sown the whole way",
    {
      width: 3,
      height: 20,
      // `till_soil` proves the HoeDirt at the tile it turned (`before=none;after=HoeDirt`) and names that tile as its
      // `target`; `plant_seed` and `water_crop` each name the `tile` the crop is on. No other action a real patch day
      // uses - `cut_weeds`, `break_rock`, `break_resource_clump` - publishes a tile, which is why clearing cannot prove a
      // shape and only the tilling and sowing can.
      tilledBy: [tileProof("till_soil", "target")],
      croppedBy: [tileProof("plant_seed", "tile"), tileProof("water_crop", "tile")],
    },
  ),
  // TWENTY TILES AND NO SHAPE, WHICH IS WHAT A PLOT IS. It used to be a step list - `shop_purchase`, then twenty
  // `till_soil`, twenty `plant_seed`, twenty `water_crop` - and a step list counts RECEIPTS on whatever tile each one
  // landed on, which is a count of swings and not of ground. `round96` is the measurement: twenty tiles sowed and
  // watered, five of them turned by the day's own Hoe, and the criterion answered `till_soil 5/20` about a plot that
  // was laid. The twenty tiles were there; the twenty TILLINGS were not owed, because the ground she sowed into was
  // already tilled (the Hoe proves it, `plant_seed` only succeeds on soil). So the plot is the tiles that carry a sowing
  // AND a watering at the end of the day, the purchase is what bought the seed, and how much of the ground she had to
  // open herself travels in the reading as `already_tilled` rather than as a passing grade.
  //
  // THE NAME SURVIVES THE READING: "expand" is the PLOT's arrival - twenty tiles that were not under crop now are -
  // and it cannot mean "ground the Hoe had never touched", because that is a verb, and a criterion that graded it
  // would file a farmhand who sows into yesterday's tilth as idle (the same defect `round76` fixed for
  // `clear_and_plant_long_patch`).
  buy_seeds_and_expand_plot: plot(
    "seeds were bought from a shop and a twenty-tile plot was tilled, planted, and watered",
    {
      tiles: 20,
      boughtBy: ["shop_purchase"],
      tilledBy: [tileProof("till_soil", "target")],
      sownBy: [tileProof("plant_seed", "tile")],
      wateredBy: [tileProof("water_crop", "tile")],
    },
  ),
  // Two steps, because the purpose is not "an action succeeded": it is that she went to water and came back with a
  // fish. The waypoint half is EVERY movement the surface publishes (`MOVEMENT_ACTIONS`), not the one seam a particular
  // day happens to use - `round88` is the measurement: she caught three fish after walking there, and a criterion that
  // named `navigate_to_destination`/`travel` alone reported the two abandoned navigations instead of the day.
  a_fish_from_the_water: criterion(
    "she went to the water and came back with a fish",
    [anyOf(...MOVEMENT_ACTIONS), step("fish_here")],
    {
      because:
        "`fish_here` casts where she stands, so the movement receipt has to come first - whether she walked there with `move_to_tile`, stepped through a door with `enter_exit`, rode or warped; a movement after the cast is another trip",
    },
  ),
  home_and_hearth: gap(
    "the house was tidied and a few things put out so it feels lived in",
    "what is absent is an ACTION with a postcondition for tidying, not a published fact: `place_owned_object`'s receipt carries `location` and the object it set down, and the snapshot publishes the room's own furniture as `kind: \"placed_furniture\"` rows carrying `location`, `displayName`, the tile and the footprint (`integrations/stardew/farmhandexecutioncontroller.worldobjectactions.cs`, measured round57: the bed and the oak table reached her as rows), so what the room holds IS readable. 'Tidy it up' still names no action whose postcondition is the room tidied or the clutter gone.",
    {
      reason: "prose",
      fact: unpublishedFact("an action whose postcondition is the room tidied"),
      claims: [
        presentEvidenceField("place_owned_object", "location"),
        proseReason(
          "an action whose declared postcondition names the room being tidied would refute this: the population is the catalog rows of `integrations/stardew/action-development/contracts/generated/action-surface.v1.json`, and no row's postcondition names a room or its contents",
        ),
      ],
    },
  ),
  home_upgrade: gap(
    "the carpenter was asked about extending the house",
    "the gap is an ACTION, not a receipt: the only carpenter-class action the catalog publishes is `build_farm_building`, which its own definition registers `Synthetic: true` and describes as the BUILD branch alone - 'demolish, move and paint are separate world changes and are deferred' (`integrations/stardew/src/Core/Policy/FarmhandActionDefinitions.cs`) - and its postcondition is `farm_building_built`, a new structure on the farm rather than a bigger house. The house upgrade is an answer inside the carpenter's own dialogue, and that branch (`GameLocation.answerDialogueAction`) mints no world fact an action could report.",
    {
      reason: "prose",
      fact: unpublishedFact("the carpenter's answer that offered the house upgrade"),
      claims: [
        actionPostcondition("build_farm_building", "farm_building_built"),
        proseReason(
          "an action whose declared postcondition names the farmhouse upgrade would refute this: the population is the catalog rows of `integrations/stardew/action-development/contracts/generated/action-surface.v1.json`, and no row's postcondition names a house or an upgrade",
        ),
      ],
    },
  ),
  // WAS A GAP, AND THE GAP EXPIRED. It said the exit half `exit_mine` was registered
  // `FarmhandActionLifecycle.Experimental` at a named line of `FarmhandActionDefinitions.cs`, so "the action is not
  // published, so no run can dispatch it and no receipt can prove a ladder was taken". The action is `LiveVerified` and
  // has been since it gained `run-stardew-native-local-player-use-mine-ladder-smoke.mjs`, a gate row in
  // `stardew-action-gate-descriptors.mjs`, a fixture scenario, and `check-stardew-promotion-parity` in
  // `harness-conformance.mjs` - and the line the reason cited now holds a different declaration, which is why the entry
  // went on reading as true. Both halves are published facts today: `enter_mine`'s `mine_entered` terminal names the
  // level it entered, and `exit_mine`'s `mine_left` terminal names the ladder and the level it left
  // (`from`, `question=ExitMine`, `response=Leave`, `ladder`), so the purpose is decided by two receipts in the order the
  // world saw them.
  mine_ladder_to_depth: criterion(
    "a mine level was worked deeper - down to the mine's second floor at least - something was broken there, and it was then left by its own exit ladder",
    [step("enter_mine"), step("break_rock"), step("exit_mine")],
    {
      snapshot: { deepestMineAtLeast: 2 },
      because:
        "`break_rock` between the two proves she worked a floor, and the snapshot's `mineLevel` proves it was below the " +
        "entrance: `exit_mine` alone is `mine_left`, the way UP (`UseMineLadderExitTests` pins that postcondition), " +
        "so a ladder taken after entering proves a round trip and nothing more",
    },
  ),
  furnish_and_arrange: gap(
    "placed furniture was moved and something was recoloured",
    "`move_placed_furniture` is live and its receipt proves the piece LEFT a tile (`location`, `tile`, `carried_tile`, `removed_from_furniture`, `carried`, `inventory_before`/`inventory_after`), but its own postcondition is `placed_furniture_picked_up` and nothing in it - nor in `place_owned_object`, whose receipt names only the tile a stack landed on - says which tile the SAME piece came to rest on (`integrations/stardew/farmhandexecutioncontroller.worldobjectactions.cs`). So 'the furniture was moved' (one piece, two places) is not a fact any receipt states, and `color_placed_object` alone is one action rather than the arrangement.",
    {
      reason: "prose",
      fact: unpublishedFact(
        "the tile the same furniture piece came to rest on",
        producerAt(
          "integrations/stardew/farmhandexecutioncontroller.worldobjectactions.cs",
          "place_owned_object_postcondition_unavailable",
        ),
      ),
      claims: [
        actionLifecycle("move_placed_furniture", "live_verified"),
        actionPostcondition("move_placed_furniture", "placed_furniture_picked_up"),
        proseReason(
          "a receipt that names both the tile a piece left and the tile the same piece landed on would refute this: `move_placed_furniture` reports only where it took the piece from, and `place_owned_object` only where a stack went down",
        ),
      ],
    },
  ),
  run_the_machines: criterion(
    "a machine was loaded and its output collected",
    [step("machine_load"), step("machine_collect_output")],
    {
      because:
        "`machine_collect_output` collects what `machine_load` put in it, and a machine loaded after the collect had nothing to give",
    },
  ),
  // The sweep tasks, each of whose purpose is "this group of the farm was worked". No receipt names a group - one
  // receipt names one action and one target - so a sweep day is a GAP unless its purpose can be restated as facts the
  // receipts do publish. `sweep_carried_things` is that case, and its criterion is declared below this spread: an
  // explicit entry placed after it wins, which is why the two halves stay one declaration and the group's own sentence
  // in `multiday-daily-tasks.mjs` is gone rather than kept as a second, false spelling.
  ...Object.fromEntries(
    SWEEP_DAILY_TASKS.filter((task) => typeof task.missingFact === "string").map((task) => [
      task.id,
      gap(task.purpose, task.missingFact, {
        reason: "prose",
        // The fact is the GROUP, and no producer names one: the grouping is this repository's own declaration
        // (`SWEEP_GROUPS`), while every receipt names one action and one target. `null` is that reading, not a shrug.
        fact: unpublishedFact("a fact naming the group of work rather than one action and one target"),
        claims: [
          proseReason(
            "a published fact that names a GROUP of actions rather than one action and one target would refute this: every receipt names one action and one target (`host/src/extensions/stardew/stardew-completion-contracts.ts`), and the grouping is this repository's own declaration (`SWEEP_GROUPS` in `tools/lib/multiday-daily-tasks.mjs`)",
          ),
        ],
      }),
    ]),
  ),
  // THE SWEEP DAY THAT IS NOT A GAP, and it is not a gap because its purpose was never about a GROUP: it is about what
  // she was carrying, and the two acts its prompt names - "能用的用掉、该卖的卖掉" - are each one receipt. It used to be a
  // gap for asking the pack's before and after, a fact `inventoryItemFacts` publishes on the OBSERVATION while this judge
  // reads receipts, so the day was undecidable by construction rather than unproduced (`round85` answered `unjudged` for a
  // day that had already shipped an item and sown a seed). Unordered: using something and selling something have no order
  // the world imposes, and the two steps still have to be two receipts.
  sweep_carried_things: criterion(
    "something she was carrying was used up, and something she was carrying was sold",
    [anyOf(...CARRIED_ITEM_USE_ACTIONS), step("ship_item")],
    { ordered: false },
  ),
});
