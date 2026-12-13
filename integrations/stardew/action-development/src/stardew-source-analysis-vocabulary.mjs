/**
 * Stardew source-analysis vocabulary.
 *
 * This file is the single home for every Stardew-specific name the source-analysis
 * tools rely on: native interaction shapes, the player-input roots, menu signals,
 * gameplay field classifiers, and the curated semantic-equivalence table.
 *
 * Why it lives here rather than in `tools/`: these are **game facts**, not devkit
 * facts. `95_CROSS_GAME_ACTION_DEVELOPMENT_PLATFORM_IMPLEMENTATION_PLAN.md` states the
 * devkit must not make "Stardew world facts, tiles, locations, tools, warps, or
 * fixtures portable to another game" and must not become "a cross-game action
 * taxonomy". A second game adapter supplies its own equivalent module; nothing here
 * should be generalised into the shared devkit.
 *
 * Every value is derived from the target-version decompiled tree
 * (`ref/external/StardewValleyDecompiled/Stardew Valley`) and was verified by running
 * the tools against it. Changing a value here changes what the tools can find, so each
 * block records how it was validated.
 */

// ---------------------------------------------------------------------------
// Native interaction shapes
// ---------------------------------------------------------------------------

/**
 * Method names that can carry a player-visible native mutation.
 *
 * The test every entry passes: the engine calls the method BECAUSE THE PLAYER DID SOMETHING -
 * opened a menu, swung a tool, answered a dialogue, took an object out of the world. It is not
 * "any method that writes a saved field": `update(GameTime)` writes position and animation state
 * on nearly every object and is called because TIME PASSED, not because anyone acted, and it is
 * not an exit a companion can ever be asked to drive. That distinction is the whole rule, and it
 * is why this list is not derived from the register's seam names any more: a seam name is an
 * identity, not a shape. `open_geode` names `GeodeMenu.update(GameTime)` as the settlement of the
 * geode animation, and one seam was enough to admit 245 `update` declarations - every menu,
 * critter, monster, projectile and location tick in the assembly - as candidate units. A
 * registered seam is therefore admitted by its own declaration identity (member plus declaring
 * file) in `stardew-action-candidates.mjs`, so it still cannot be missed while a same-named method
 * in an unrelated class is not dragged in with it.
 *
 * `leftClick`/`leftClicked`/`clicked` were added after tracing
 * `Game1.pressUseToolButton → GameLocation.leftClick → Building.leftClicked`:
 * `ShippingBin.leftClicked()` is the **menu-free** shipping entry point, and the
 * earlier hand-written list missed the whole family.
 * `receiveLeftClick` belongs to that family and is listed on its own evidence: the 2026-10-11
 * tier-B sweep read all 32 units it admitted and four of them became registered primitives
 * (`build_farm_building` from `CarpenterMenu`, `donate_bundle_item` from `JunimoNoteMenu`,
 * `dye_item` from `DyeMenu`, `claim` from the reward menus). A menu's click handler is where a
 * player expresses an intent that has no keyboard-free public seam of its own, which is why those
 * verdicts exist; admitting it only as a side effect of one registered seam would have deleted
 * them.
 * `shake` and `performRemoveAction` are the two halves of the same statement - the player acted on
 * an object - and both carry registered seams (`harvest_bush`, `shake_tree`, `harvest_fruit_tree`;
 * `move_placed_furniture`), so they were already in the swept population. `answerDialogue` is the
 * player's answer to a dialogue, which `answer_dialogue`, `ride_bus` and `use_mine_ladder` all
 * settle on.
 */
export const STARDEW_INTERACTION_SHAPES = Object.freeze([
  "checkAction",
  "performAction",
  "performToolAction",
  "performUseAction",
  "performObjectDropInAction",
  "placementAction",
  "DoFunction",
  "checkForAction",
  "rotate",
  "animateSpecialMove",
  "receiveGift",
  "addItem",
  "collect",
  "eatObject",
  "shipItem",
  "createItem",
  "warpFarmer",
  "tryToCheckAt",
  "GetItemsForPlayer",
  "getShippingBin",
  "pet",
  "canBePlacedHere",
  "CheckPetAnimal",
  "CheckInspectAnimal",
  "leftClick",
  "leftClicked",
  "clicked",
  "receiveLeftClick",
  "shake",
  "performRemoveAction",
  "answerDialogue",
]);

/**
 * The method name a native-seam signature refers to.
 *
 * Seam signatures are quoted the way the target tree declares them, which includes
 * generic methods: `public TItem Equip<TItem>(TItem newItem, NetRef<TItem> slot) where
 * TItem : Item` names `Equip`. Reading the last `name(` occurrence of that string found
 * none and fell back to the last word, `Item` — so `equip_wearable` and
 * `unequip_wearable` resolved to a method that does not exist and were reported as
 * unresolvable seams. The name is the identifier before the parameter list, skipping a
 * generic parameter list. A signature with no parameter list (`GameLocation.checkAction`)
 * keeps the older last-word reading.
 */
export function memberNameOfSignature(signature) {
  const text = String(signature ?? "");
  const open = text.indexOf("(");
  const lastWord = () => text.trim().split(/\s+/).pop() ?? "";
  if (open < 0) return lastWord();
  let index = open - 1;
  const skipSpace = () => {
    while (index >= 0 && /\s/.test(text[index])) index -= 1;
  };
  skipSpace();
  if (text[index] === ">") {
    let depth = 0;
    for (; index >= 0; index -= 1) {
      if (text[index] === ">") depth += 1;
      else if (text[index] === "<") {
        depth -= 1;
        if (depth === 0) {
          index -= 1;
          break;
        }
      }
    }
    skipSpace();
  }
  const end = index + 1;
  while (index >= 0 && /[A-Za-z0-9_]/.test(text[index])) index -= 1;
  const name = text.slice(index + 1, end);
  return /^[A-Za-z_]/.test(name) ? name : lastWord();
}

/** Gameplay-shaped method names, matched against a reachable exit. */
export const STARDEW_GAMEPLAY_SHAPES =
  /^(checkAction|performUseAction|performToolAction|performObjectDropInAction|placementAction|DoFunction|checkForAction|rotate|animateSpecialMove|performAction|pet|receiveGift|addItem|collect|eatObject|canBePlacedHere|shipItem|createItem|warpFarmer|tryToCheckAt|GetItemsForPlayer|getShippingBin|receiveActionPress|receiveRightClick|exitThisMenu|answerDialogueAction)$/;

// ---------------------------------------------------------------------------
// Player input roots
// ---------------------------------------------------------------------------

/**
 * The nine normal-player ingress roots recorded by
 * `17_WHOLE_GAME_SOURCE_FIRST_SEMANTIC_KERNEL_ATLAS.md`, mapped to the native methods
 * each one dispatches through.
 *
 * Indexing the whole tree once is the only expensive step (~7.5s); adding a root costs
 * milliseconds. Covering all nine therefore costs almost nothing and changes results:
 * with only the first two, `CraftingRecipe.createItem` looks unreachable, while
 * `menu_semantic_selection` reaches it in one hop.
 */
export const STARDEW_INGRESS_ROOT_GROUPS = Object.freeze({
  world_action_interaction: ["pressActionButton", "tryToCheckAt"],
  world_tool_use: ["pressUseToolButton", "BeginUsingTool", "FireTool"],
  world_tool_release: ["EndUsingTool"],
  inventory_toolbar_selection: ["shiftToolbar"],
  world_movement: ["setMoving", "UpdateControlInput"],
  menu_semantic_selection: ["receiveLeftClick", "receiveKeyPress", "tryToPurchaseItem", "clickCraftingRecipe"],
  event_dialogue_or_choice: ["answerDialogue"],
  text_chat_submission: ["showTextEntry", "updateTextEntry"],
  minigame_continuous_control: ["updateMinigame"],
});

/** `Check*` shapes are only accepted at the input routing layer (depth 1). */
export const STARDEW_ROUTING_LAYER_SHAPE = /^Check[A-Z]\w*$/;
export const STARDEW_ROUTING_LAYER_DEPTH = 1;

/**
 * The key/shortcut roots inside `Game1`'s REAL input dispatch, each with the branch that was read.
 *
 * <p>
 * WHY METHOD NAMES ARE NOT ENOUGH FOR THESE. `STARDEW_INGRESS_ROOT_GROUPS` names methods, and the reachability pass
 * follows INVOCATIONS by name - so a branch of `UpdateControlInput` that only ASSIGNS a field
 * (`player.CurrentToolIndex = 5`), or only CONSTRUCTS a menu (`new QuestLog()`), produces no call edge and its whole
 * capability disappears from the population. These are not hypothetical gaps: they are the keyboard and shortcut entries a
 * real player uses - the emote menu, the quest log, the map, the pause menu, the twelve toolbar slots, sprint.
 * </p>
 *
 * <p>
 * SO EACH ENTRY NAMES WHAT THE BRANCH ACTUALLY DOES, in the three forms the engine expresses it: the members it calls
 * (`entryMembers`, unioned into the reachability roots), the menus it opens (`opensMenus`), and the fields it writes
 * directly (`directWrites`, the forms with no call edge at all). Every member and menu named here must resolve in the
 * target tree - `stardew-player-reachable-exits.mjs` refuses a root it cannot resolve, so a stale entry fails loudly
 * instead of silently shrinking the population.
 * </p>
 *
 * <p>
 * EVIDENCE: each `verifiedAt` is a line range of the target-version decompiled `Game1.cs` that was read to write the row.
 * The decompiler build is `STARDEW_DECOMPILER_VERSION`.
 * </p>
 */
export const STARDEW_INPUT_DISPATCH_ROOTS = Object.freeze([
  {
    id: "chat_box",
    dispatcher: "UpdateChatBox",
    input: "options.chatButton",
    verifiedAt: "StardewValley/Game1.cs:12454-12491",
    entryMembers: ["showTextEntry"],
    opensMenus: [],
    directWrites: [],
  },
  {
    id: "emote_menu",
    dispatcher: "UpdateControlInput",
    input: "options.emoteButton",
    verifiedAt: "StardewValley/Game1.cs:13345-13354",
    entryMembers: ["CanEmote", "Halt"],
    opensMenus: ["EmoteMenu"],
    directWrites: [],
  },
  {
    id: "inventory_slot_selection",
    dispatcher: "UpdateControlInput",
    input: "options.inventorySlot1..12",
    verifiedAt: "StardewValley/Game1.cs:13300-13343",
    entryMembers: [],
    opensMenus: [],
    directWrites: ["Farmer.CurrentToolIndex"],
  },
  {
    id: "pause_menu",
    dispatcher: "UpdateControlInput",
    input: "options.menuButton",
    verifiedAt: "StardewValley/Game1.cs:13379-13405",
    entryMembers: ["CanShowPauseMenu", "exitActiveMenu"],
    opensMenus: ["GameMenu"],
    directWrites: [],
  },
  {
    id: "quest_log",
    dispatcher: "UpdateControlInput",
    input: "options.journalButton",
    verifiedAt: "StardewValley/Game1.cs:13407-13419",
    entryMembers: ["skipEvent"],
    opensMenus: ["QuestLog"],
    directWrites: [],
  },
  {
    id: "map_menu",
    dispatcher: "UpdateControlInput",
    input: "options.mapButton",
    verifiedAt: "StardewValley/Game1.cs:13420-13434",
    entryMembers: [],
    opensMenus: ["GameMenu"],
    directWrites: [],
  },
  {
    id: "run_toggle",
    dispatcher: "UpdateControlInput",
    input: "run key",
    verifiedAt: "StardewValley/Game1.cs:13435",
    entryMembers: ["checkForRunButton"],
    opensMenus: [],
    directWrites: [],
  },
]);

/**
 * The engine's multiplayer-synchronised field family, by DECLARED TYPE.
 *
 * <p>
 * THIS IS THE OBJECTIVE CRITERION for "a write a player could see", and the reason a name deny-list is not enough. A write
 * to a `Net*` member is the engine's own broadcast of state - `Farmer.isSitting` (`NetBool`), `Grass.numberOfWeeds`
 * (`NetInt`), a `NetRef<Item>` - so it is observable by every player in the session by construction, whatever the field is
 * called. The deny-list in `STARDEW_NON_GAMEPLAY_FIELDS` names visual/timer fields, and a `Net*` member can share one of
 * those names (`facing`, `CanMove`, `freezePause`): classifying it as noise would erase an embodiment state the engine
 * broadcasts, which is the defect this criterion exists to catch.
 * </p>
 */
export const STARDEW_NET_OBSERVABLE_TYPE = /^Net[A-Z]\w*$/;

/**
 * Members whose call IS a multiplayer broadcast (the engine's other sync path, beside `Net*` fields).
 *
 * <p>
 * A unit whose branch reaches one of these sends state to the session directly, so it is observable for the same reason a
 * `Net*` write is - and it must be adjudicated as such rather than filed as local noise.
 * </p>
 */
export const STARDEW_MULTIPLAYER_BROADCAST_MEMBERS = Object.freeze([
  "sendMessage",
  "sendChatMessage",
  "sendMessageAsync",
  "netDoEmote",
  "doEmoteEvent",
  "SendProposal",
  "broadcastSprites",
]);

// ---------------------------------------------------------------------------
// Menu binding signals
// ---------------------------------------------------------------------------

/**
 * Menu signals. `Utility.TryOpenShopMenu` is listed explicitly because its name has no
 * `Menu` suffix, so a `new *Menu(` scan alone silently misses every shop.
 */
export const STARDEW_MENU_FIELDS = /Game1\.(activeClickableMenu|currentMinigame|currentMenu)/;
export const STARDEW_MENU_CONSTRUCTOR = /new ([A-Z]\w*Menu)\s*\(/g;
export const STARDEW_MENU_OPENERS = Object.freeze([
  "Utility.TryOpenShopMenu",
  "TryOpenShopMenu",
  "OpenDonationMenu",
  "OpenRewardMenu",
  "OpenShopMenu",
  "ActivateKitchen",
  "createQuestionDialogue",
  "CreateQuestionDialogue",
  "createYesNoResponses",
]);

// ---------------------------------------------------------------------------
// Semantics domains
// ---------------------------------------------------------------------------

/**
 * Native methods that carry a gameplay mutation.
 *
 * `17_` records that the nine ingress roots are source evidence, not a promise that
 * every root reaches the AI Farmhand, and that UI/window injection stays forbidden.
 * Exits outside this set are classified separately so scope decisions stay auditable.
 */
export const STARDEW_GAMEPLAY_MUTATIONS = Object.freeze([
  "checkAction",
  "performAction",
  "performToolAction",
  "performUseAction",
  "performObjectDropInAction",
  "placementAction",
  "DoFunction",
  "checkForAction",
  "rotate",
  "animateSpecialMove",
  "receiveGift",
  "addItem",
  "collect",
  "eatObject",
  "shipItem",
  "createItem",
  "warpFarmer",
  "tryToCheckAt",
  "GetItemsForPlayer",
  "getShippingBin",
  "pet",
  "canBePlacedHere",
  "CheckPetAnimal",
  "CheckInspectAnimal",
]);

export const STARDEW_MENU_UI_EXITS = Object.freeze([
  "exitThisMenu",
  "receiveRightClick",
  "receiveLeftClick",
  "receiveKeyPress",
]);

export const STARDEW_EVENT_DIALOGUE_EXITS = Object.freeze([
  "answerDialogue",
  "answerDialogueAction",
  "receiveActionPress",
]);

/** Query helpers pulled into the call graph by filename, not player exits. */
export const STARDEW_QUERY_HELPER_FILES = /GameStateQuery(Extensions)?\.cs/;

// ---------------------------------------------------------------------------
// Curated semantic equivalence
// ---------------------------------------------------------------------------

/**
 * Exit → already-published action, where the Mod reaches the same player-visible
 * capability through a different entry point.
 *
 * Each entry needs a reason that stands on its own, because the whole point is that
 * the register does not already record this mapping. Entries are added only after
 * reading both the exit and the action's handler.
 */
export const STARDEW_SEMANTIC_EQUIVALENT_EXITS = Object.freeze({
  pet: {
    actions: ["pet_animal"],
    why: "FarmAnimal.pet and Pet.checkAction are the same petting intent; the Mod registers only the latter",
  },
  CheckPetAnimal: {
    actions: ["pet_animal"],
    why: "Game1.pressActionButton's pet routing reaches FarmAnimal.pet, same intent as pet_animal",
  },
  CheckInspectAnimal: {
    actions: ["pet_animal"],
    why: "the already-petted branch of the same routing; still calls FarmAnimal.pet, so not a separate intent",
  },
});

// ---------------------------------------------------------------------------
// Field classification
// ---------------------------------------------------------------------------

/**
 * Visual/timer/input-lock fields. Writing them does not constitute a gameplay
 * terminal state.
 *
 * Deliberately excludes bare `Location` / `TileLocation` / `Position`: for
 * `placementAction` those writes **are** the placement terminal. The earlier deny-list
 * included them and wrongly pushed four placement units into the "not gameplay" tier.
 */
export const STARDEW_NON_GAMEPLAY_FIELDS =
  /^(NeedsUpdate|invincTimer|HitTimerInstance|HitTimer|lidFlapTimer|lidFlapping|jawPosition|xVelocity|yVelocity|layerDepth|scaleChange|rotationChange|facing|Sprite|frame|loop|flicker|lightRadius|lightcolor|startSound|MusicDuckTimer|haltAfterCheck|freezePause|canReleaseTool|CanMove|pingPong|displayType|statueTimer|showWantBubbleTimer|_alreadyAttempingRemoval|kickProgress|localKickStartTile|lastTentTouchedByPlayer|boulderKnockTimer|boulderKnocksLeft|doneHittingBoulderWithToolTimer|frameCounter)$/i;

/**
 * Property-accessor suffixes that a field write may carry (`HitTimerInstance.Milliseconds`
 * is the hit-timer, not a gameplay terminal). Stripping them lets the deny list match the
 * base field while leaving genuine `minutesUntilReady.Value`-style writes classified.
 */
export const STARDEW_FIELD_ACCESSOR_SUFFIX =
  /\.(Value|Milliseconds|Seconds|X|Y|Count|Length|Stack)$/i;
