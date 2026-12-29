/**
 * Which native fields the model is never shown, and why that is allowed.
 *
 * The defect this exists for is not one missing field - it is the SHAPE of how fields go missing.
 * `SNAPSHOT_KEYS` (`host/src/extensions/stardew/bridge/protocol.ts:1599`) declares what the Mod publishes. The projections decide what
 * reaches the model: `snapshot-projection.ts` (the user-turn fact block), `fact-brief.ts` (the per-turn paragraph),
 * `game-world-vocabulary.ts` (the world-sense line both of those render), `runtime-core.internal.ts` (the
 * `<runtime-environment>` header), `stardew-observation-budget.ts` (the `stardew_observe` payload),
 * `body-program-script.ts` (the plan builder's action set). When the native layer grows a field, nothing forces any of
 * them to notice.
 *
 * Measured 2026-10-28: `actorDispositionDetail` had been on the wire since the disposition work
 * (`farmhandexecutioncontroller.cs:2401`, `protocol.ts:272-276`), and a `ShippingMenu` owned the screen while the
 * projection said `Actionable: true`. The model read that as "nothing is in the way", announced it was going to
 * pick cauliflowers, and the game clock stayed frozen at 06:00 for 31 minutes.
 *
 * Measured 2026-11-02: the population checked here was a hand-written seventeen-key list, so the six sense-shaped
 * fields that were published and read by no projection (`weather`, `cropTargets`, `npcRelationshipTargets`,
 * `animalProductTargets`, `scytheCropTargets`, `animalDoorTargets`) were invisible to it - the list would have
 * stayed at seventeen forever. The population is now the WIRE SCHEMA's own property set
 * (`protocol/bridge-v1.schema.json` `$defs.snapshot.properties`), so a field added to the Mod is a decision
 * someone has to make here, by name, rather than a fact nobody noticed.
 *
 * This is a static check over source and types, not a render. It answers "does any projection look at this key",
 * which is the question that went unanswered. Whether a read field is RENDERED WELL is each projection's own
 * tests' job - this gate would not have caught a wrong label, and must not pretend to.
 */

/** Keys the projections are expected to read. The gate fails when one of these stops being read. */
export const REQUIRED_PROJECTED_KEYS = Object.freeze([
  "revision",
  "location",
  "tile",
  "stamina",
  "exhausted",
  "health",
  "currentTool",
  "actorDispositionKind",
  "actorDispositionDetail",
  "actorDispositionActionOwned",
  "dayOfMonth",
  "seasonIndex",
  "year",
  "timeOfDay",
  "weather",
  "pendingLevelUpRecipes",
  "catalogRevision",
  "capabilities",
  // The night's own location verdict: the `Sleep:` line states where the day can end from it, because the condition is
  // the executor's FarmHouse TYPE test and `location` is a map name that cannot answer it. Measured 2026-11-23: the line
  // said "from wherever you are" while `SleepAndAdvanceDayLifecycle` refused `not_home`.
  // The current map's live kitchen: the per-turn line answers "is there a stove here" from it, which is what
  // the farmhouse's own form is (it gains its kitchen with its upgrade). Measured 2026-11-05.
  "cookingStationTargets",
  // The water a rod may be cast at on this map, read by the per-turn paragraph's water line.
  //
  // `DiscoverWaterTargets` is a whole-map scan of the engine's own `canFishHere` + `isTileFishable` pair, so the family
  // is a property of the MAP: only its order and its cap depend on where the actor stands. And `fish_here` refuses
  // unless `expectedTargetId` names this exact tile (`water_not_fishable:target_changed`,
  // `farmhandexecutioncontroller.fishingactions.cs:123`), so an id this family does not publish cannot be derived from
  // the tile - which is why this cannot be withheld with "ask the observation instead" as its reason. Measured 2026-11-10.
  "waterTargets",
  // The standing buildings on this map, read by the nearby-target line in `game-world-vocabulary.ts`:
  // `nearbyTargetFamilies` iterates `TARGET_FAMILY_LABELS` (which names `farmBuildingTargets` 农场建筑) and prints a row
  // per building through `FAMILY_LOCAL_BOUNDS`/`ROW_KIND_WORDS`, which key the same family by name. It was listed here as
  // neither projected nor withheld while the line printed it, so the consumer inventory reported a decision gap for a
  // decision that had been made - measured `round98`, where the line printed the greenhouse's footprint and door while
  // the gate said nobody had decided whether she sees the family at all.
  "farmBuildingTargets",
  // The people beside her. This family reaches the model through `nearbyTargetFamilies` and its label
  // (`旁边的人（只能看见，不是目标）`), printed on the same per-turn line as the buildings above - which is the whole point:
  // the observation covered eight kinds of thing and none of them was the human standing three tiles away.
  "otherFarmers",
]);

/**
 * The reason every world target/entity family is allowed to stay out of the always-on fact block.
 *
 * `snapshot-projection.ts` is bounded to `MAX_GAME_SNAPSHOT_PROJECTION_BYTES` (4 KB) and is attached to EVERY
 * turn, so it carries only the highest-value senses; a single family can be 64 per-tile rows (measured
 * 2026-11-02: `cropTargets` alone is ~5.7 KB, over the whole projection cap, so projecting it would make the
 * projection `invalid` and blind the model entirely). Every one of these families is delivered verbatim, on
 * demand, by a solicited `stardew_observe` - the observation budget spreads the snapshot and shortens only the
 * families it names - and the action that addresses a row reads it from there.
 */
const OBSERVED_FAMILY_REASON =
  "Delivered verbatim, on demand, by a solicited `stardew_observe` (the observation budget copies the field through); not carried by the byte-bounded per-turn fact block.";

/**
 * The array families read by no projection and delivered by a solicited observation.
 *
 * Derived from the wire schema's array properties (`type: "array"`) minus the families a projection reads - see
 * `snapshot-projection-coverage.private.test.ts`, which fails by naming any schema field missing from this list and this
 * map. Actor-state lists (`professions`, `pendingLevelUps`, `pendingLevelUpChoices`, `activeSpecialOrderKeys`,
 * `inventoryItemFacts`, `chests`) are here for the same reason: they arrive with the observation and change on
 * the game's own schedule, not every turn.
 */
const UNPROJECTED_OBSERVED_FAMILIES = Object.freeze([
  "itemTargets",
  "fertilizerTargets",
  "woodFenceTargets",
  "woodFenceResultTargets",
  "crabPotPlacementTargets",
  "crabPotResultTargets",
  "crabPotTargets",
  "baitCrabPotResultTargets",
  "debrisTargets",
  "rockSourceTargets",
  "hoeDirtTargets",
  "artifactSpotTargets",
  "artifactSpotResultTargets",
  "treeChopSourceTargets",
  "treeChopResultTargets",
  "machineTargets",
  "wateringCanFacts",
  "refillWateringCanTargets",
  "harvestWhereabouts",
  "npcRelationshipTargets",
  "animalProductTargets",
  "feedTroughTargets",
  "inventoryItemFacts",
  "foodTargets",
  "weedTargets",
  "grassTargets",
  "caskTargets",
  "mannequinTargets",
  "signTargets",
  "siloTargets",
  "lanternSlots",
  "chests",
  "shippingBinTargets",
  "minecartTargets",
  "bushTargets",
  "fruitTreeTargets",
  "pedestalTargets",
  "fenceGateTargets",
  "raftTargets",
  "horseTargets",
  "mineEntranceTargets",
  "fixedInteractionPoints",
  "mineElevatorFloorTargets",
  "obeliskTargets",
  "animalDoorTargets",
  "buildingChestTargets",
  "worldObjectTargets",
  "wearableTargets",
  "warpItemTargets",
  "panSites",
  "mailboxTargets",
  "shopTargets",
  "fishPondTargets",
  "dailyQuestTargets",
  "specialOrderTargets",
  "activeSpecialOrderKeys",
  "pendingLevelUpChoices",
  "professions",
  "museumRewardTargets",
  "tailoringTargets",
  "colorTargets",
  // The recipe rows, measured 2026-11-21 (`round87b`): a `Furnace` row was absent from her view while `craft_item(Furnace)` was dispatched and refused
  // `craft_ingredients_missing`. **The row is delivered by an observe, and its cost is askable from `look_up(table="CraftingRecipes")`** - the table the
  // recipe lane added - so the per-turn block carries neither. A recipe list is a lookup answer, not a per-turn fact.
  "craftingRecipeTargets",
  "cookingRecipeTargets",
]);

/**
 * Keys deliberately withheld from the always-on fact block, each with the reason it is withheld.
 *
 * A reason here is not decoration: it is the record that someone looked. An entry that no longer has a reason is
 * the same as an unread field - the gate cannot tell the difference, and neither can the next reader. Every
 * non-family entry below was measured 2026-11-02 against `farmhandexecutioncontroller.cs`.
 */
const WITHHELD_SCALAR_KEYS: Readonly<Record<string, string>> = Object.freeze({
  acceptedDailyQuest:
    "A planning flag the daily-quest actions read from the latest observation; a boolean that changes once a day is not a per-turn fact. Delivered by `stardew_observe`.",
  activeExecution:
    "The Mod's own execution state, which the Host already owns from action receipts; publishing it into the fact block would restate execution state the Host tracks. Delivered by `stardew_observe` and program status.",
  presentationLocale:
    "The locale the Mod renders names in, not a fact about the world. Localized names reach the companion inside the rows that carry them, so printing a locale code would be a second spelling of what those rows already are. Delivered by `stardew_observe`.",
  artifactSpotFarmSourceCount:
    "A count used only while planning artifact-spot digs, paired with the family it counts. Delivered by `stardew_observe`.",
  fixedInteractionPointsOmitted:
    "A count used only while reading the map's fixed interaction points, paired with the family it counts: it says the list was truncated, and it would be a second spelling of `fixedInteractionPoints.length` in a per-turn fact block that already has to stay under 4 KB. Delivered by `stardew_observe`.",
  soilTilesOmitted:
    "The number of soil tiles the Mod's bound left out of `soilTiles`, paired with the family it counts. The per-turn fact block reports the published count (`soilTilesCount`), and without the omission beside it a 64-row neighbourhood would read as a complete patch that happens to be 64 tiles - which is how a truncated list became a defect once already. Delivered by `stardew_observe`.",
  worldObjectTargetsOmitted:
    "The number of world-object rows the Mod's per-kind budgets (16 each) and the family's whole-row bound (48) left out of `worldObjectTargets`, paired with the family it counts. Nothing renders it today and `worldObjectTargets` is withheld from the fact block above, so it reaches the model through `stardew_observe` beside the rows it counts - but the count has to travel with them: the object half publishes every object standing in `location.objects`, so a farmhouse routinely offers more than the rows one budget admits, and a list of sixteen with no count beside it is a room that reads as complete.",
  discoveryExclusions:
    "What discovery withheld and why, one row per (family, reason). Delivered by `stardew_observe` beside the family lists it explains: a row only means something next to the list it emptied, and the per-turn fact block carries no family rows at all. Without it a family's `[]` answers 'there is a tree here but you cannot chop it' and 'there is no tree here' with the same value.",
  discoveryExclusionsOmitted:
    "The number of distinct (family, reason) rows the Mod's cap left out of `discoveryExclusions`, paired with the register it counts. Without it a bounded register reads as a complete one - the same defect `soilTilesOmitted` exists for, one layer out. Delivered by `stardew_observe`.",
  currentToolSlotItem:
    "The qualified item id in the current tool slot; `currentTool` and `toolSlots[].label` already publish the tool identity, which the environment line renders as a tool word, so this would be a second spelling of a fact already in the prompt.",
  seedSupplyTargetsOmitted:
    "The number of `seedSupplyTargets` rows the Mod's cap (8) left out, paired with the family it counts. The family's seed half now prints as `种子: …` in `<world-state>` (`formatHeldSeeds`), and this count still reaches no product text: a seed dropped by that cap is printed by the pack list instead (it is only left out of the seed sentence when a row names it), so the understatement is bounded rather than silent. The live harness (`tools/lib/seed-shortage.mjs`) computes the shortage from the rows alone and never consults this count, so a supply truncated at eight rows still reads as a complete one to that layer. That file is where it has to be read if the fact is ever to state the truncation.",
  locationId:
    "The canonical map identity (`GameLocation.NameOrUniqueName`) the observation compressor uses to match `otherFarmers[].location` for relative traces; player-facing prose uses `locationDisplayName`, so printing the machine identity would duplicate that label and could expose an instanced interior's GUID.",
});

/**
 * Keys no projection reads, each with the reason that is acceptable.
 *
 * A reason here is not decoration: it is the record that someone looked. An entry that no longer has a reason is
 * the same as an unread field - the gate cannot tell the difference, and neither can the next reader.
 */
export const WITHHELD_SNAPSHOT_KEYS: Readonly<Record<string, string>> = Object.freeze({
  ...WITHHELD_SCALAR_KEYS,
  ...Object.fromEntries(UNPROJECTED_OBSERVED_FAMILIES.map((key) => [key, OBSERVED_FAMILY_REASON])),
});

/**
 * The modules that decide what reaches the model, each read as source text.
 *
 * Sources, not objects, because the question is "does this layer reference the key at all" - and importing the
 * projections would only answer it for the paths this test happens to construct.
 *
 * The list follows the code. `formatGameEnvironmentFacts`, the line that renders the world's senses from a snapshot,
 * lived in `runtime-core.internal.ts` until it moved to `game-world-vocabulary.ts` (`b825068c`); the list did not
 * move with it, so the environment line's own reads - `chestsSummary` among them - counted for nothing and this gate
 * reported two fields no projection reads while `source.cookingStationTargets` sat in the formatter. `fact-brief.ts`
 * is here for the same reason one layer out: it composes the per-turn paragraph and calls that same formatter.
 */
export const PROJECTION_SOURCES = Object.freeze([
  "host/src/extensions/stardew/bridge/snapshot-projection.ts",
  "host/src/fact-brief.ts",
  "host/src/game-world-vocabulary.ts",
  "host/src/runtime-core.internal.ts",
  "host/src/extensions/stardew/stardew-observation-budget.ts",
  "host/src/extensions/stardew/tools/body-program-script.ts",
]);

/** Whether a projection source mentions a snapshot key in a field-position read. */
export function projectionReads(source: string, key: string): boolean {
  // A key is READ when it appears as `.key`, as `"key"` in a destructure, or as `snapshot.key`. A bare mention in
  // a comment is not a read, and the pattern requires a preceding dot or quote to say so.
  const patterns = [
    new RegExp(`\\.${key}\\b`),
    new RegExp(`["']${key}["']`),
    // A destructure binding is a read too: `const { actorDispositionDetail } = snapshot` names the key with no
    // dot and no quotes, and that is how the projections actually take most fields.
    new RegExp(`\\{[^}]*\\b${key}\\b[^}]*\\}\\s*=`),
    // A LABEL-TABLE ENTRY is a read. `TARGET_FAMILY_LABELS` maps a family key to the words she reads
    // (`waterTargets: "可下竿的水面"`), and the renderer iterates that table - so the key reaches her without its
    // name ever appearing in field position. Without this, retiring a module that read the key literally would make
    // a still-rendered fact look unprojected, and the gate would push a second reader into the tree.
    new RegExp(`^\\s*["']?${key}["']?:\\s*["']`, "m"),
  ];
  // Strip comments first: this file's own prose names keys it does not read, and a gate that counts its own
  // documentation as a read is the "check that reads the wrong thing" failure this repo keeps paying for.
  const code = withoutComments(source);
  return patterns.some((pattern) => pattern.test(code)) || nearbyTargetFamiliesOf(code).includes(key);
}

/**
 * The families the nearby-target line prints, read out of the line's own label table.
 *
 * `nearbyTargetFamilies` (`game-world-vocabulary.ts`) iterates `TARGET_FAMILY_LABELS` and prints six tiles per family
 * into `<world-state>`, so a family named there reaches the model without any module spelling `snapshot.<family>` - the
 * TABLE is the read. Derived from the source, so a family added to the table needs no edit here, and a family removed
 * from it stops counting.
 */
function nearbyTargetFamiliesOf(code: string): readonly string[] {
  const declaration = code.indexOf("export const TARGET_FAMILY_LABELS");
  if (declaration < 0) return [];
  const open = code.indexOf("{", declaration);
  if (open < 0) return [];
  // The table's own close, so the next object literal in the same file is not read as part of it.
  const close = code.indexOf("\n});", open);
  if (close < 0) return [];
  return [...code.slice(open, close).matchAll(/^\s+([A-Za-z][A-Za-z0-9]*):/gmu)].map((match) => match[1] ?? "");
}

/** Source text with comments removed: prose about a field is not a read of it. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\/\/.*$/, ""))
    .join("\n");
}
