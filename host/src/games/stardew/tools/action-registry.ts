import {
  type ActionDescriptorArgument,
  type ActionRegistration,
  type ActionRegistrationDescriptor,
  isValidActionDescriptor,
} from "../bridge/protocol.js";

export type ActionLifecycle = ActionRegistration["lifecycle"];

/**
 * Why this action may be OFFERED to the Agent while its own lifecycle carries no proof, and what retires the offer.
 *
 * <p>
 * It is a field on the action's own declaration rather than a row in a Host-wide table, so a reader of the declaration
 * reads the reason there, and no list decides which actions are visible. `visibleActionsFromModCatalog` admits an
 * action with no proof of its own ONLY when its adapter carries this, and `action-registry-consistency.test.ts` holds
 * every visible-but-unproved action to carrying it - a name in a file cannot admit anything.
 * </p>
 */
export type ExperimentalVisibilityDeclaration = Readonly<{
  /** What the descriptor promises and what the live record does not, in the action's own terms. */
  reason: string;
  /** The fact that makes this declaration dead. It is a real expiry: `live_verified` is re-derived from recorded runs. */
  deleteWhen: string;
}>;

/** A local concrete adapter can restrict, but never publish, a Mod action. */
export type StardewActionAdapter = Readonly<{
  actionId: string;
  label: string;
  description: string;
  targetKinds: readonly string[];
  requiredCapability: string;
  /** Identity versions understood by this concrete Host adapter. */
  supportedIdentityVersions: readonly number[];
  /**
   * The Host's declaration that this action is usable before the Mod has proved it, absent on every action that is
   * offered on its own `live_verified`/`published` lifecycle. See `ExperimentalVisibilityDeclaration`.
   */
  declaredExperimental?: ExperimentalVisibilityDeclaration;
}>;

/**
 * Concrete TypeBox adapters available in this Host build. This is deliberately
 * not an action registry: it contains no Mod-owned membership, family,
 * identity-version, or lifecycle facts.
 */
export const STARDEW_ACTION_ADAPTERS = Object.freeze([
  actionAdapter(
    "place_owned_object",
    "Place an owned object",
    "Place one owned placeable object (any bigCraftable, including a tapper, or furniture) on a published world tile. Read the opaque target id, its tile, the backpack slot and the item id from the `worldObjectTargets` entries of the most recent observation. The Mod re-resolves the target on the game thread, calls the game's own Object.placementAction, and proves the object now exists on that tile; an occupied tile is refused by name rather than silently adding nothing.",
    ["placement_candidate"],
  ),
  actionAdapter(
    "use_bomb",
    "Place a bomb and let it go off",
    "Put one crafted explosive from the pack on a tile you name yourself and let the game's own fuse run out. slot, x, y and expectedQualifiedItemId must be copied exactly from the MOST RECENT observe result for the current location: slot is the backpack slot holding the bomb (a `toolSlots` row lists tools only, so an item's slot comes from `inventoryItemFacts`) and expectedQualifiedItemId is that stack's own `(O)` id. There is no target id to copy: a bomb goes on a bare tile the caller names, and discovery publishes no 'a tile a bomb may go on' family. The Mod refuses by name before anything is placed when the pack does not hold the explosive (`bomb_not_held`), the tile is off the map (`bomb_target_out_of_map`), the engine's own placement predicate refuses it (`bomb_target_not_standable`), or the blast would catch another farmer (`bomb_would_catch_a_farmer`) or a building or machine (`bomb_would_catch_a_building`) - those last two are refusals, never warnings. Success is `bomb_detonated`, which needs the engine's own sprite to have run its whole fuse out (`settled_by=engine_flag:bomb_sprite_fuse_completed`), never the placement call that only lights it; a fuse that did not finish is reported as `bomb_fuse_interrupted`.",
    ["bomb", "tile"],
  ),
  actionAdapter(
    "remove_placed_item",
    "Remove a placed object",
    'Remove one placed object or ground twig litter (`twig`, `(O)294`/`(O)295`) occupying a world tile with an axe or pickaxe from the pack (slot optional; the Mod selects the tool and restores the previous selection on exit). Read the opaque target id and its tile (and optionally tool slot) from `worldObjectTargets` of the most recent observation (or iterate `snapshot.observed` where `occupantKind === "twig"`). A tool that cannot remove that exact object is refused by name (`remove_placed_item_tool_cannot_remove_target`), never reported as a silent no-op, and the postcondition is the object being GONE from the tile.',
    ["world_object"],
  ),
  actionAdapter(
    "move_placed_furniture",
    "Pick up placed furniture",
    "Pick up one piece of already-placed furniture - a chair, a table, a rug you put there earlier - into the backpack, so it can be put down somewhere else. Read the `placed_furniture` target id and its tile from the `worldObjectTargets` entry of the most recent observation. Furniture is not an object on the tile: the Mod resolves the piece from the location's own furniture collection and re-validates the tile, the piece's id and the game's furniture reach on the game thread. Success is the piece gone from the room AND one more in the pack; if the pack has no room the piece is put back exactly where it stood and the action is refused by name (`move_placed_furniture_inventory_full`), never reported as a silent loss.",
    ["world_object"],
  ),
  actionAdapter(
    "rotate_furniture",
    "Rotate placed furniture",
    "Turn one already-placed piece of furniture one step through its own rotation cycle, in place. Read the `placed_furniture` target id and its tile from the `worldObjectTargets` entry of the most recent observation; there is no angle argument, because the piece's own `rotations` data decides whether it alternates 0 <-> 2 or steps 0 -> 1 -> 2 -> 3 -> 0. A piece with fewer than two rotations is refused by name (`furniture_rotation_unsupported`), never reported as a turn that did nothing, and the postcondition is the piece's `currentRotation` changed with the piece still standing on the same tile.",
    ["world_object"],
  ),
  actionAdapter(
    "remove_fence",
    "Remove a placed fence",
    "Take one placed fence or fence gate off its tile with the tool the game's own fence data accepts. Read the object target id, its tile and the tool slot from the `worldObjectTargets` entry of the most recent observation. The fence's own `performToolAction` returns false on every branch, including the one that destroyed it, so the postcondition is the fence GONE from the location's objects plus the drops it produced; a tool that cannot remove that exact fence is refused by name (`remove_fence_tool_cannot_remove_target`), never reported as an uncertain result after the swings.",
    ["world_object"],
  ),
  actionAdapter(
    "put_item_in_fish_tank",
    "Put an item in a fish tank",
    "Put one backpack item into a placed fish tank, letting the tank's own `CanBeDeposited` rule decide whether it may hold it. Read the tank's `placed_furniture` target id and tile, the source slot and the item's qualified id from the `worldObjectTargets` entry of the most recent observation. The postcondition is the tank holding exactly one more item, that one, while the pack lost exactly one; an item the tank will not hold is refused by name (`fish_tank_rejects_item`), and a deposit the engine took the item for but never completed is put back and reported as `fish_tank_deposit_not_observed`, never as a success.",
    ["world_object"],
    {
      reason:
        "its descriptor is complete - the tile, the backpack slot, the item's wire identity and the tank's own " +
        "`placed_furniture` target, `effect: write`, postcondition `fish_tank_item_deposited` - so the Host mounts a " +
        "working tool for a live write, while no run on the target version has ever returned " +
        "`fish_tank_item_deposited`: nothing stages a `FishTankFurniture` for a live run, and the action has no live " +
        "gate and no runner",
      deleteWhen:
        "a live run returns `fish_tank_item_deposited` and its Mod registration reaches `live_verified`, which admits " +
        "it on its own proof and makes this declaration dead",
    },
  ),
  actionAdapter(
    "place_item_on_pedestal",
    "Place an item on a pedestal",
    "Place one backpack item on an empty pedestal, whose own drop-in action decides acceptance. Read the `empty_pedestal` target id, its tile, the source slot and the item's qualified id from the `worldObjectTargets` entry of the most recent observation. An occupied pedestal is refused by name (`pedestal_occupied`) before the call, because the pedestal's own branch knocks the standing item off and answers false; the postcondition is the pedestal's `heldObject` being this item while the pack lost exactly one.",
    ["world_object"],
    {
      reason:
        "its descriptor is complete - the tile, the backpack slot, the item's wire identity and the opaque " +
        "`empty_pedestal` target, `effect: write`, postcondition `pedestal_item_placed` - so the Host mounts a " +
        "working tool for a live write, while no run on the target version has ever returned " +
        "`pedestal_item_placed`: nothing stages an `ItemPedestal` for a live run, and the action has no live gate " +
        "and no runner",
      deleteWhen:
        "a live run returns `pedestal_item_placed` and its Mod registration reaches `live_verified`, which admits it " +
        "on its own proof and makes this declaration dead",
    },
  ),
  actionAdapter(
    "break_container",
    "Break a container",
    "Break one breakable container (a mine barrel or crate) using a heavy hitter from the pack (slot optional; the Mod restores the previous selection on exit). Read the opaque target id and its tile from the `worldObjectTargets` entries of the most recent observation. The native call returns false even when it destroys the container, so the receipt's postcondition is the container being GONE plus the drops the game produced.",
    ["world_object"],
  ),
  actionAdapter(
    "open_geode",
    "Open a geode",
    "Crack one carried geode at the blacksmith's own counter, through the game's GeodeMenu, so the machine's own assignment and fee decide what comes out. `slot` and `expectedQualifiedItemId` must be copied exactly from the `inventoryItemFacts` row of the MOST RECENT observe result: the slice the geode occupies is checked against that id before anything is consumed, so a stale pair is refused rather than opening a different item. The fee is charged and the reward is placed in the backpack by the menu itself; a counter the actor cannot reach, a fee it cannot pay and a full backpack are each refused by name, and the postcondition is the geode gone and the reward in the pack.",
    ["inventory_slot", "geode"],
  ),
  actionAdapter("move_to_tile", "Move to a Stardew tile", "Move the Farmhand to a live, structured target tile.", [
    "tile",
  ]),
  actionAdapter("equip_tool", "Equip a tool", "Select a Tool already owned by the Farmhand.", ["inventory_slot"]),
  actionAdapter(
    "navigate_to_destination",
    "Navigate to a Stardew destination",
    "Navigate through the live native multi-hop route to a discovered destination.",
    ["destination"],
  ),
  actionAdapter(
    "ride_minecart",
    "Ride a native minecart",
    "Ride one advertised native minecart objective from a live station tile; the Mod re-resolves the network, destination and price on the game thread.",
    ["minecart_station"],
  ),
  actionAdapter(
    "select_mine_elevator_floor",
    "Use the mine elevator",
    "Select an already-reached floor on the mine elevator. The offered floors are derived by the Mod from the live lowest level reached, so a level the player has not unlocked cannot be requested.",
    ["mine_elevator_floor"],
  ),
  actionAdapter(
    "shop_purchase",
    "Buy from a shop",
    "Buy goods from a shop this room offers. The Mod reads the shop, its owner eligibility and its stock from the game's own content data, and the purchase runs through the game's shop menu. A counter that IS a tile has to be reached first; a counter an eligible owner NPC runs opens from anywhere in that room, and the receipt states which of the two forms it bought through. The action does not walk.",
    ["shop"],
  ),
  actionAdapter(
    "ride_bus",
    "Ride the bus",
    "Ride the native bus from the Bus Stop ticket machine to the desert; the Mod checks the vault, the driver and the fare itself and drives the game's own ticket interaction.",
    ["bus_ticket_machine"],
  ),
  actionAdapter(
    "withdraw_silo_hay",
    "Take hay out of a silo",
    "Withdraw one hay from a discovered silo. The Mod re-resolves the silo from the opaque target id and asserts both halves of the move (the silo store drops and the carried hay rises), so a one-sided change is never reported as success.",
    ["silo"],
  ),
  actionAdapter(
    "toggle_animal_door",
    "Toggle an animal door",
    "Open or close a barn or coop animal door. The Mod re-resolves the building from the opaque target id and asserts the door STATE FLIPPED, reading it from the world after the call rather than trusting the native void return.",
    ["animal_door"],
  ),
  actionAdapter(
    "use_obelisk",
    "Use a warp obelisk",
    "Activate a discovered warp obelisk. The Mod chooses the destination from the target itself (a Data/Buildings obelisk, or the island farm obelisk tile), so the caller names the structure and never a destination.",
    ["obelisk"],
  ),
  actionAdapter(
    "use_raft",
    "Launch a raft",
    "Use a Raft from the pack (slot optional; the Mod restores the previous selection on exit) on an adjacent water tile to begin rafting.",
    ["raft", "water_tile"],
  ),
  actionAdapter("mount_transport", "Mount a named horse", "Mount one advertised named native horse.", ["horse"]),
  actionAdapter(
    "enter_mine",
    "Enter the mine",
    "Enter the live mine entrance. The destination level comes from the entrance tile's own declaration, exactly as it does for a real click, so no client level is accepted.",
    ["mine_entrance"],
  ),
  actionAdapter(
    "use_mine_ladder",
    "Leave the mine by its ladder",
    "Leave the mine level you are standing in through its own exit ladder. Read the ladder tile and its opaque target id from the mineEntranceTargets entries of the most recent observation: the game opens its own Leave question and the warp is the game's, so nothing about the destination is client-supplied. A tile that belongs to the descending ladder is refused by name and points at stardew_enter_mine.",
    ["mine_entrance"],
  ),
  actionAdapter(
    "enter_exit",
    "Enter or exit through a discovered door",
    "Use a live native door transition from the current Stardew location.",
    ["door", "building_entrance"],
  ),
  actionAdapter("till_soil", "Till a soil tile", "Use a native Hoe on a live soil target.", ["soil_tile"]),
  actionAdapter(
    "pickup_item",
    "Pick up a forageable or a dropped item",
    "Pick one loose thing off the world - a forageable plant standing on a tile or a dropped item lying on the ground - through the game's own pickup path for that kind, and verify the item enters the Farmhand inventory.",
    ["forage", "item"],
  ),
  actionAdapter("water_crop", "Water a live crop", "Use the native Watering Can on a live unwatered crop.", ["crop"]),
  actionAdapter(
    "refill_watering_can",
    "Refill a Watering Can",
    "Refill one selected, partially filled Watering Can from a live adjacent native water source.",
    ["watering_can", "water_source", "inventory_slot"],
  ),
  actionAdapter(
    "fish_here",
    "Fish a live water tile",
    "Cast at one water tile the engine itself says a rod may be cast at, wait for the engine's own bite, and let the engine's own win path credit the catch. Every refusal happens before the cast: no rod, no bait the rod needs, water the engine refuses, or too little stamina. The fish, its size, its quality and the bait and tackle consumption are all the engine's own.",
    ["water_source"],
  ),
  actionAdapter(
    "plant_seed",
    "Plant a live seed",
    "Use the native seed placement path on a live empty HoeDirt target.",
    ["soil_tile", "inventory_slot"],
  ),
  actionAdapter(
    "fertilize_tile",
    "Apply fertilizer to a live soil tile",
    "Use the native fertilizer placement path on a live ground HoeDirt target.",
    ["soil_tile", "inventory_slot"],
  ),
  actionAdapter(
    "place_wood_fence",
    "Place a Wood Fence",
    "Place only one qualified (O)322 non-gate Fence on a fresh empty Farm tile through the native placement path.",
    ["farm_tile", "inventory_slot"],
  ),
  actionAdapter(
    "place_crab_pot",
    "Place a Crab Pot",
    "Place only one qualified (O)710 Crab Pot on a fresh valid water tile in the Farm through the native placement path.",
    ["farm_tile", "inventory_slot"],
  ),
  actionAdapter(
    "bait_crab_pot",
    "Bait a Crab Pot",
    "Attach exactly one owned (O)685 Bait to one adjacent, current-player-owned unbaited (O)710 Crab Pot through its normal native interaction.",
    ["crab_pot", "inventory_slot"],
  ),
  actionAdapter(
    "machine_inspect",
    "Inspect a machine",
    "Read a live native machine state without opening a menu or changing the machine.",
    ["machine"],
  ),
  actionAdapter(
    "machine_load",
    "Load Coffee Beans into a Keg",
    "Use the normal native machine interaction to load exactly five Coffee Beans into one idle Keg and begin Coffee processing.",
    ["machine", "inventory_slot"],
  ),
  actionAdapter(
    "machine_collect_output",
    "Collect Coffee from a Keg",
    "Use the normal native machine interaction to collect ready Coffee from the exact Keg after its native processing lifecycle completes.",
    ["machine", "inventory"],
  ),
  actionAdapter(
    "collect_animal_product",
    "Collect a ready animal product",
    "Use native MilkPail or Shears animation on a live adult animal with compatible produce.",
    ["animal", "animal_product", "tool", "inventory"],
  ),
  actionAdapter(
    "feed_animal",
    "Place Hay in a feed trough",
    "Place one owned Hay item in a live empty AnimalHouse trough; placement does not claim an animal has eaten.",
    ["feed_trough", "inventory_slot"],
  ),
  actionAdapter(
    "use_item",
    "Use or consume an owned food item",
    "Use the native Farmer eat path on a live ordinary edible inventory item.",
    ["inventory_slot", "food"],
  ),
  actionAdapter("harvest_crop", "Harvest a ready crop", "Use native Crop.harvest on a live ready ordinary crop.", [
    "crop",
    "inventory",
  ]),
  actionAdapter(
    "break_rock",
    "Break a rock",
    "Use a basic Pickaxe from the pack (slot optional; the Mod restores the previous selection) on a live ordinary breakable stone; a rock that loses durability is progress, and drops/pickup are separate.",
    ["rock_source", "tool"],
  ),
  actionAdapter(
    "clear_hoedirt",
    "Clear empty HoeDirt",
    "Use a Basic Pickaxe from the pack (slot optional; the Mod restores the previous selection) on live adjacent empty ground HoeDirt; crops, pots, drops, and pickup are excluded.",
    ["soil_tile", "tool"],
  ),
  actionAdapter(
    "dig_artifact_spot",
    "Dig an artifact spot",
    "Use a Basic Hoe from the pack (slot optional; the Mod restores the previous selection) on a fresh adjacent diggable artifact spot; source removal and native HoeDirt creation are the completion boundary.",
    ["artifact_spot", "tool"],
  ),
  actionAdapter(
    "chop_tree",
    "Chop a tree",
    "Chop one live ordinary mature tree: the Mod selects an Axe from the pack (slot optional) and swings until the tree is felled, restoring the previous selection. Felling is the completion boundary, and the receipt names the health pair and the swing count.",
    ["tree_source", "tree_stump", "tree_sapling", "tool"],
  ),
  actionAdapter("express_emote", "Express an emote", "Express a character emote in the game world.", [
    "character_emote",
  ]),
  actionAdapter("face_direction", "Face a cardinal direction", "Turn the Farmhand to face a cardinal direction.", [
    "character_facing",
  ]),
  actionAdapter(
    "sit_seat",
    "Sit on a seat",
    "Sit the Farmhand down on one already-placed seat (a chair, bench or stool), through the engine's own Farmer.BeginSitting. x, y and expectedTargetId must be copied exactly from the `worldObjectTargets` entry of the MOST RECENT observe result: the Mod re-resolves the piece from the location's own furniture collection and proves it is the one you saw. A piece that is not a seat is refused by name (`sit_seat_not_a_seat`) and a full bench is refused by name (`sit_seat_occupied`) - both read before the native call, because Farmer.BeginSitting returns void and has five early returns. Success is `seated`, proved by reading the actor's own IsSitting() and its seat back; sitting writes only `[XmlIgnore]` body state, so nothing is saved. Free the body with stardew_stand_up before any action that needs it to move.",
    ["world_object", "character_posture"],
    {
      reason:
        "its descriptor is complete - the tile, the opaque seat target, `effect: write`, postcondition `seated` and the " +
        "engine member `Farmer.BeginSitting` - so the Host mounts a working posture tool. A live run DID return `seated` " +
        "on 2026-12-08 (`seated_before=false;seated_after=true`, after a walk to the tile beside the farmhouse bed), so " +
        "what this declaration still names is the registration: the Mod publishes the action as `experimental` and " +
        "nothing has promoted it on that receipt.",
      deleteWhen:
        "a live run returns `seated` and its Mod registration reaches `live_verified`, which admits it on its own proof and " +
        "makes this declaration dead",
    },
  ),
  actionAdapter(
    "stand_up",
    "Stand up",
    "Stand the Farmhand up off the seat it is on, through the engine's own Farmer.StopSitting(animate: false). It takes no arguments - the subject is the body - and a body that is not sitting is refused by name (`stand_up_not_sitting`) rather than answered with a success that changed nothing. Success is `stood_up`, proved by reading IsSitting() back after the call.",
    ["character_posture"],
    {
      reason:
        "its descriptor is complete - no arguments, `effect: write`, postcondition `stood_up` and the engine member " +
        "`Farmer.StopSitting` - so the Host mounts it. A live run DID return `stood_up` on 2026-12-08, in the same " +
        "session as the seat it stood up from; the registration is still `experimental`, which is the fact left.",
      deleteWhen:
        "a live run returns `stood_up` and its Mod registration reaches `live_verified`, which admits it on its own proof",
    },
  ),
  actionAdapter(
    "hold_up_item",
    "Hold up an item",
    "Raise the item the Farmhand is holding over her head, through the engine's own Farmer.showCarrying. It takes no arguments - the subject is what the body already holds. Every early return showCarrying makes (a cutscene, a horse, sitting, bathing clothes, a bridge, a mid-animation body) is read here first and refused by name, because the call returns void: success is `item_held_up`, proved by reading the sprite's own mostRecentlyGrabbedItem back. Nothing is saved and nothing moves.",
    ["character_posture"],
    {
      reason:
        "its descriptor is complete - no arguments, `effect: write`, postcondition `item_held_up` and the engine member " +
        "`Farmer.showCarrying` - so the Host mounts it. A live run DID return `item_held_up` on 2026-12-08, lifting the " +
        "object a fixture-held hand carried; the registration is still `experimental`, which is the fact left.",
      deleteWhen:
        "a live run returns `item_held_up` and its Mod registration reaches `live_verified`, which admits it on its own proof",
    },
  ),
  actionAdapter(
    "accompany_player",
    "Walk over to them once",
    "Walk to a standable tile beside ANOTHER PLAYER and stand there once. This is NOT a follower: it does not keep tracking them, and calling it again is what following means. x and y must be copied exactly from that player's tile in the MOST RECENT observe result's `otherFarmers` rows - the Mod resolves which farmer is standing on the tile you named, remembers them by identity and re-reads them after the walk, so a player who stepped away reads as 'not adjacent' rather than as a success nobody could see; a tile no other player stands on is refused by name as `accompany_player_no_farmer_at_tile`, which is the honest answer in a one-player world: the Mod picks the nearest standable neighbour itself - through the engine's own placement predicate rather than a distance rule invented in this tool - and walks you there along the same walk leg every other action uses. A player you cannot reach is refused by name, and the arrival is judged against the player's LIVE tile, so a player who stepped away during the walk reads as 'not adjacent' rather than as a success nobody could see.",
    ["character_posture"],
    {
      reason:
        "its descriptor is complete - the player's tile, `effect: write`, postcondition `beside_player` and the walk's own " +
        "`StardewBodyController` - so the Host mounts it, while no run on the target version has ever returned `beside_player`",
      deleteWhen:
        "a live run returns `beside_player` and its Mod registration reaches `live_verified`, which admits it on its own proof",
    },
  ),
  actionAdapter(
    "interact_npc_with_item",
    "Offer an item to an NPC",
    "Offer one carried inventory item to an adjacent villager; a matching quest delivery completes first.",
    ["npc", "inventory_slot"],
  ),
  actionAdapter(
    "pet_animal",
    "Pet an animal",
    "Pet one creature: the household pet (cat or dog), petted through the game's own `Pet.checkAction`, or a farm animal - a cow, chicken, sheep, pig, duck, rabbit or dinosaur - petted through `FarmAnimal.pet`. The row's own `kind` says which, so there is only ever one id for one act: never look for a second petting action. x, y and expectedTargetId must be copied exactly from the `petTargets` entries of the MOST RECENT observe result for the current location (never invent or guess coordinates); x and y are only the tile it was published at, and the creature is named by the opaque id, so the Mod re-resolves it from its live tile and walks into reach when it has wandered, while one that is no longer there is refused by name instead of petting a different animal. A `kind: pet` row reports `pet_completed`, and a second pet of the same pet is refused by name rather than opening the animal menu. A `kind: farm_animal` row reports `farm_animal_petted` with the friendship before and after, and is refused by name when the pet would change nothing: `farm_animal_already_petted_today`, `farm_animal_cracker_would_be_consumed` (a held Golden Animal Cracker would be spent instead of petting), `farm_animal_pet_requires_movement_after_1900` (after 19:00 only an animal that is moving can be petted), `farm_animal_target_gone`, `target_out_of_reach`; an animal whose friendship and `wasPet` marker did not move comes back as `farm_animal_pet_postcondition_not_observed` rather than as a pet that never happened.",
    ["pet", "farm_animal"],
  ),
  actionAdapter(
    "sleep",
    "Sleep and advance the day",
    "Walk the Farmhand to its own bed, let the native sleep path run, declare local sleep-ready through that same native path, and observe the native save/new-day pipeline. In a shared world the night completes only when every required player is ready, so a barrier that never completes is reported honestly rather than forced.",
    ["own_bed", "day_lifecycle"],
  ),
  actionAdapter(
    "break_resource_clump",
    "Break a large stump, log or boulder",
    "Use the Axe or Pickaxe this clump's own native requirement demands on a live large stump, hollow log (`hollow_log`), boulder, quarry boulder (`quarry_boulder`), large mine rock (`mine_rock_1`, `mine_rock_2`, `mine_rock_3`, `mine_rock_4`) or meteorite (large ResourceClump obstacles only, not small ground litter which uses `remove_placed_item` / `worldObjectTargets`). x, y and expectedTargetId must be copied exactly from the debrisTargets entries of the MOST RECENT observe result (never invent or guess coordinates). The handler selects that tool and restores the actor's own selection, so the request names no slot and the actor need not be holding it; a pack that cannot supply the level the clump needs is refused clump_tool_too_weak. One call swings until the clump is gone and returns succeeded/clump_broken, or uncertain/postcondition_not_observed when the clump survived.",
    ["debris", "tool"],
  ),
  actionAdapter(
    "npc_relationship",
    "Inspect an NPC relationship",
    "Read one adjacent villager's live relationship facts without changing them.",
    ["npc"],
  ),
  actionAdapter(
    "talk_to_npc",
    "Talk to a villager",
    "Talk to an adjacent villager through the native NPC.checkAction talk branch, which mounts the game's own dialogue. The actor must be empty-handed: with an item in hand the native entry takes the gift path instead (interact_npc_with_item), and the action refuses with hands_not_empty. A villager who is asleep or out of reach is refused in the native branch's own terms.",
    ["npc", "dialogue"],
  ),

  actionAdapter(
    "equip_wearable",
    "Equip a wearable you own",
    "Put one wearable from a named backpack slot onto the farmer's own body slot, through the native Farmer.Equip<TItem> the inventory UI itself ends in. expectedTargetId must be copied exactly from the wearableTargets entries of the MOST RECENT observe result, and the named body slot must be the one that item type belongs to (a hat cannot go on the boots slot). A repeat of an already-satisfied request answers wearable_already_equipped as a success.",
    ["wearable"],
  ),
  actionAdapter(
    "unequip_wearable",
    "Unequip a wearable",
    "Take the wearable off the farmer's own body slot into a named EMPTY backpack slot. It refuses (wearable_inventory_full) when the backpack has no free slot at all, because the removed item would otherwise be dropped on the ground; it refuses (wearable_destination_slot_occupied) when the named slot is not free.",
    ["wearable"],
  ),
  actionAdapter(
    "dismount_transport",
    "Dismount the horse",
    "End the farmer's own mounted state through the native Horse.dismount terminal. It carries no arguments: the postcondition is !who.isRidingHorse(), re-read from the world after the call.",
    ["horse"],
  ),
  actionAdapter(
    "use_warp_item",
    "Use a warp totem you are holding",
    "Consume a held warp totem through the game's own object-use path and ride the warp the totem itself names. slot and expectedQualifiedItemId must come from the warpItemTargets of the most recent observation; only the arrival postcondition reports success.",
    ["totem", "travel"],
  ),
  actionAdapter(
    "pan_ore",
    "Pan a water spot for ore",
    "Pan an ore-panning spot with the Copper Pan the farmer holds, through the native Pan.DoFunction. The tile is re-checked against the game's own live panning point, so a stale site is refused rather than panned.",
    ["pan", "ore"],
  ),
  actionAdapter(
    "clear_fish_pond",
    "Empty a fish pond",
    "Empty a built fish pond of every occupant through the pond own FishPond.ClearPond settlement. The fish are NOT destroyed: the native body spawns one fish item per occupant as ground debris, and the pond is reset. Read the opaque target id, its tile and the occupant count from the `fishPondTargets` projection, and expect everything in the pond to end up on the ground.",
    ["fish_pond"],
  ),
  actionAdapter(
    "send_multiplayer_chat",
    "Say one line to the lobby",
    "Send one chat line to the whole multiplayer lobby through the game own chat egress (Multiplayer.sendChatMessage), which owns the client/server branch and the receiving side word filter. It takes exactly one string, moves nobody and touches no inventory, and its receipt proves the SEND only - never that anyone read it.",
    ["chat"],
  ),
  actionAdapter(
    "offer_gift_to_player",
    "Offer a gift to a teammate",
    "Offer one carried item to a teammate through the game own team proposal (Farmer.SendProposal with ProposalType.Gift). It is a PROPOSAL, not a transfer: the other player accepts or declines on their own screen, so `accepted` here means the offer was made and the receipt that follows is the answer. Name the teammate with their multiplayer id from the `otherFarmers` projection, and the item by the slot and wire identity the most recent observe result shows.",
    ["gift", "multiplayer"],
  ),
  actionAdapter(
    "build_farm_building",
    "Commission a farm building",
    "Commission a farm building through the game own GameLocation.buildStructure settlement, which charges the Data/Buildings build cost and materials the game itself declares and leaves a freshly placed building with a durable id. Read the opaque site id, its tile and the building type from the `farmBuildingTargets` projection; a site the game no longer accepts is refused by name rather than built.",
    ["buildings"],
  ),
  actionAdapter(
    "accept_daily_quest",
    "Accept the day's posted quest",
    "Accept the help-wanted quest the town has posted for today through the game own Quest.accept settlement, which writes the quest log and the day flag. The board is only where a player reads the offer; the action names the quest by the opaque id the `dailyQuestTargets` projection published and refuses by name when there is nothing acceptable or it was already accepted.",
    ["quests"],
  ),
  actionAdapter(
    "name_entity",
    "Name your horse",
    "Give the farm's own horse its name through the game's own naming settlement (Horse.nameHorse), the very body the naming menu's callback is bound to. The subject is the ACTOR'S OWN horse - it takes no target id - and the name is its only input. A horse that already has a name is refused by name, and the receipt reports the name READ BACK from the entity.",
    ["horse", "name"],
  ),
  actionAdapter(
    "claim_mail_attachment",
    "Claim a mailbox attachment",
    "Claim whatever is waiting in a mailbox, completing a letter whose %item attachment has to be delivered rather than discarding it. The opaque target id binds the location, the tile and the pending letter.",
    ["mail", "mailbox"],
  ),
  actionAdapter(
    "load_building_chest",
    "Load a building chest",
    "Put the held item into a storage chest the BUILDING itself declares, such as a Mill's input chest, through the native Load branch. The requested slot must be the one already held.",
    ["building_chest"],
  ),
  actionAdapter(
    "collect_building_chest_output",
    "Collect building chest output",
    "Take what a building's own output chest holds. A chest holding two or more stacks is refused by name rather than opening a container menu.",
    ["building_chest"],
  ),
  actionAdapter(
    "water_pet_bowl",
    "Water the pet bowl",
    "Use the native Watering Can on the current location's completed, unwatered native Pet Bowl.",
    ["pet_bowl", "watering_can"],
  ),
  actionAdapter(
    "dismiss_modal",
    "Dismiss a dialog",
    "Clear a native menu that is holding the character, through the same close path the menu itself uses. Covers an informational dialogue with no pending question, and the day-end settlement summary (ShippingMenu) that a rollover leaves on screen - the two menus whose close commits nothing to the world. A question dialogue is `answer_dialogue`, and a level-up is `respond_level_up`.",
    ["dialogue", "modal"],
  ),
  actionAdapter(
    "answer_dialogue",
    "Answer a dialogue",
    "Choose one response from the currently displayed native question dialogue.",
    ["dialogue", "modal"],
  ),
  actionAdapter(
    "respond_level_up",
    "Settle a level-up",
    "Confirm an ordinary level-up or choose one of the two profession branches the displayed LevelUpMenu offers.",
    ["modal", "level_up"],
  ),
  actionAdapter(
    "water_slime_hutch_trough",
    "Water a Slime Hutch trough",
    "Use the native Watering Can on an unwatered trough tile inside the current Slime Hutch.",
    ["slime_hutch_trough", "watering_can"],
  ),
  actionAdapter(
    "chest_store",
    "Store an item in a chest",
    "Move one carried inventory stack into a live adjacent chest through the native container path, with no ItemGrabMenu opened.",
    ["chest", "inventory_slot"],
  ),
  actionAdapter(
    "chest_retrieve",
    "Take an item from a chest",
    "Move one observed chest slot's item into the Farmhand inventory through the native container path, bound to the observed qualified item id.",
    ["chest", "inventory"],
  ),
  actionAdapter(
    "harvest_tree_moss",
    "Harvest moss from a tree",
    "Select a Scythe from the pack (slot optional; the Mod restores the previous selection) on a mature mossy tree through Tree.performToolAction to strip moss while leaving the tree standing.",
    ["tree", "moss", "tool"],
  ),
  actionAdapter(
    "plant_sapling",
    "Plant a tree sapling",
    "Use the native wild-tree-seed placement path to plant one observed tree sapling on a live lawful tile.",
    ["farm_tile", "inventory_slot"],
  ),
  actionAdapter(
    "cut_weeds",
    "Cut a weed",
    "Select a Scythe from the pack (slot optional; the Mod restores the previous selection) on a live adjacent Weed through its native tool action until the weed is removed.",
    ["weed", "tool"],
  ),
  actionAdapter(
    "cut_grass",
    "Cut grass",
    "Select a Scythe from the pack (slot optional; the Mod restores the previous selection) on a live adjacent Grass tuft (a TerrainFeature, distinct from weeds) until removed; grassType 1/7 feeds Hay into a silo, grassType 6 drops rare items.",
    ["grass", "tool"],
  ),
  actionAdapter(
    "clear_cask",
    "Clear a cask",
    "Select an Axe, Pickaxe, or Hoe from the pack (slot optional; the Mod restores the previous selection) on a live adjacent Cask, removing its held output or the empty Cask through the native tool path.",
    ["cask", "tool"],
  ),
  actionAdapter(
    "dress_mannequin",
    "Dress a mannequin",
    "Put a held hat, clothing item, or boots onto a live adjacent mannequin through its native drop-in path.",
    ["mannequin", "inventory_slot"],
  ),
  actionAdapter(
    "set_sign_display",
    "Set a sign display",
    "Display the held item on a live adjacent sign through its native action.",
    ["sign", "inventory_slot"],
  ),
  actionAdapter(
    "deposit_silo_hay",
    "Deposit silo hay",
    "Store held Hay in a live adjacent Farm Silo using the native hay-capacity path.",
    ["silo", "inventory_slot"],
  ),
  actionAdapter(
    "toggle_tool_light",
    "Toggle tool light",
    "Select a Lantern from the pack (slot optional; the Mod restores the previous selection) and toggle its light through its native DoFunction path.",
    ["tool"],
  ),
  actionAdapter(
    "harvest_bush",
    "Harvest a berry bush",
    "Use the native berry-bush interaction on a live, ready bush and verify its fruit debris appears.",
    ["bush", "forage"],
  ),
  actionAdapter(
    "harvest_fruit_tree",
    "Harvest a fruit tree",
    "Use the native fruit-tree interaction and verify fruit debris appears.",
    ["fruit_tree", "forage"],
  ),
  actionAdapter(
    "shake_tree",
    "Shake a tree",
    "Shake one live tree that has not been shaken today and verify its seed state changes.",
    ["tree", "forage"],
  ),
  actionAdapter(
    "take_pedestal_item",
    "Take a pedestal item",
    "Take the displayed item through the native pedestal inventory transaction.",
    ["pedestal", "inventory"],
  ),
  actionAdapter(
    "toggle_fence_gate",
    "Toggle a fence gate",
    "Toggle one live fence gate through its native gate state transition.",
    ["fence_gate"],
  ),
  actionAdapter(
    "sweep_scythe",
    "Sweep the scythe arc",
    "Swing the scythe ONCE along the arc the held weapon's own level reaches. x and y name the tile the actor must FACE, and no target id, because one swing covers a SET of tiles engine-side: the receipt reports the arc's own counts (arc_tiles, arc_sweepable, arc_clear) and the tiles that changed, and completion is the NAMED tile moving - a swing that left it alone is scythe_sweep_partial, never a completed sweep.",
    ["tool", "weed", "grass"],
  ),
  actionAdapter(
    "craft_item",
    "Craft an item",
    "Craft one learned recipe from the Farmhand's own inventory through the native recipe path, with honest item conservation evidence.",
    ["recipe", "crafting"],
  ),
  actionAdapter(
    "cook_recipe",
    "Cook a recipe",
    "Cook one learned cooking recipe at a live adjacent cooking station through the native recipe path, with honest item conservation evidence.",
    ["recipe", "cooking"],
  ),
  actionAdapter(
    "collect_crab_pot_output",
    "Collect crab pot output",
    "Collect the ready output of one live adjacent baited Crab Pot through its native interaction.",
    ["crab_pot"],
  ),
  actionAdapter(
    "ship_item",
    "Ship an item",
    "Move one shippable carried inventory stack into the current player's live shipping bin through the native shipping settlement.",
    ["shipping_bin", "inventory_slot"],
  ),
  actionAdapter(
    "accept_special_order",
    "Accept an offered special order",
    "Accept one of the special orders a board is offering through the game own FarmerTeam.AddSpecialOrder settlement, and record the board as used exactly as the board own Accept button does. Read the opaque target id, the `questKey` and the `orderType` from the `specialOrderTargets` projection; the Mod re-resolves the offer against the live pool and refuses by name when it is gone, already active, or its board has already been used.",
    ["quests"],
  ),
  actionAdapter(
    "claim_museum_reward",
    "Collect the museum rewards you are owed",
    "Collect every museum donation reward this player is entitled to, through the two native members the reward menu own flow uses (`LibraryMuseum.getRewardsForPlayer`, which both lists the items and grants the non-item rewards, and `LibraryMuseum.OnRewardCollected`, the menu own grab callback). Read the opaque target id and the `rewardCount` from the `museumRewardTargets` projection; a museum with nothing to collect is refused by name.",
    ["museum", "rewards"],
  ),
  actionAdapter(
    "redeem_prize_ticket",
    "Redeem a prize ticket",
    "Redeem one prize ticket at the machine through the same public call sequence the machine own reward branch performs: the prize the game own track derives, the native delivery, the ticket reduction and the ticketPrizesClaimed stat. It takes NO arguments - the subject is your own ticket stack and the machine own track position, both native state - and the receipt proves BOTH halves: the ticket stack fell by exactly one AND the prize entered your pack. It refuses by name when you hold no ticket (prize_ticket_unavailable) or your pack cannot take the prize (prize_inventory_full).",
    ["prize_ticket"],
  ),
  actionAdapter(
    "tailor_clothing",
    "Tailor clothing from a recipe pair",
    "Consume the cloth and the reagent a live sewing-machine recipe pairs and produce that recipe's garment into your backpack through the game own `TailoringMenu.CraftItem` settlement. Read the opaque target id, the two backpack slots (`leftSlot`/`rightSlot`) and the produced item id from the `tailoringTargets` entries of the most recent observation; the Mod re-reads both named slots on the game thread and refuses by name when the pair no longer mints the published id. When the garment only partly fits, the receipt says so (`clothing_tailoring_output_dropped`) rather than claiming a full success.",
    ["tailoring", "inventory_slot"],
  ),
  actionAdapter(
    "color_placed_object",
    "Repaint a placed chest",
    "Repaint one placed chest with one of the game's own 21 palette colours. Read the opaque target id, its tile and the `color` it already carries from the `colorTargets` entries of the most recent observation, then name the palette index (`colorSelection`) the chest should carry. Only the palette colours are writable, so no RGB value is accepted; a repaint to the colour it already has is refused by name rather than reported as a change.",
    ["world_object", "container"],
  ),
  actionAdapter(
    "dye_clothing_with_item",
    "Dye clothing with one item",
    "Recolour one existing garment from one dye item through the game own `TailoringMenu.DyeItems` route. Read the opaque target id, the garment slot (`leftSlot`), the dye slot (`rightSlot`) and the garment's CURRENT `garmentColour` from the `tailoringTargets` entries of the most recent observation. The receipt proves the dye was spent AND the colour moved (or stayed where it was when the dye carries the same colour), and reports before/expected/after; a colour that did not settle is never reported as success.",
    ["tailoring", "inventory_slot"],
  ),
]) satisfies readonly StardewActionAdapter[];

export type StardewActionId = (typeof STARDEW_ACTION_ADAPTERS)[number]["actionId"];

/**
 * The actions that are EXPRESSION rather than work - and therefore the one exception to a plan surface's mount rule.
 *
 * <p>
 * A surface that carries the plan builder drops every per-action tool this Host publishes as an action, because a
 * one-step tool beside the builder only invites one-step runs of work. That reason says nothing about an emote or a turn
 * of the head: expression is ONE STEP BY NATURE, so forcing it into the plan makes a gesture queue behind the work
 * steps in front of it and settle with them. Measured `round47` (2026-11-12, 64 assistant turns, 188 planned nodes,
 * zero emotes): the only route the surface mounted for body language was a plan step, beside a builder whose own
 * examples never showed one.
 * </p>
 *
 * <p>
 * So this is a DECLARATION, not a second list: it is typed against `StardewActionId`, the mount reads it through
 * `isExpressionOnlyAction`, and the plan vocabulary excludes exactly it in the generator. One declaration, one route per
 * action - `action-route-gate.test.ts` fails by name when an action has two or none.
 * </p>
 */
export const EXPRESSION_ONLY_ACTION_IDS = Object.freeze([
  "express_emote",
  "face_direction",
  "sit_seat",
  "stand_up",
  "hold_up_item",
  "accompany_player",
] as const satisfies readonly StardewActionId[]);

const EXPRESSION_ONLY_ACTION_ID_SET: ReadonlySet<string> = new Set<string>(EXPRESSION_ONLY_ACTION_IDS);

/** The one way either side of the mount asks whether an action is expression rather than a unit of work. */
export function isExpressionOnlyAction(actionId: string | null | undefined): boolean {
  return actionId !== null && actionId !== undefined && EXPRESSION_ONLY_ACTION_ID_SET.has(actionId);
}

/**
 * Whether an adapter action tool survives a plan-builder surface, which keeps one tool per action the PLAN cannot carry.
 *
 * <p>
 * A surface that carries the builder replaces the flat per-action tools for EXACTLY the actions its vocabulary carries -
 * one builder method per plannable action, so a second spelling of the same act is a one-step tool beside it. An action
 * the plan really cannot carry therefore keeps its own tool, because the plan is not a route it has.
 * </p>
 *
 * <p>
 * Two declarations decide "cannot carry", and this function reads both rather than restating either:
 * `EXPRESSION_ONLY_ACTION_IDS` (one step by nature) and the plan vocabulary itself
 * (`body-program-script.ts` `planActionsFromRegistrations`), which drops a lifecycle the Mod's own Body Program catalog
 * refuses as a node (`FarmhandBodyProgramCatalogProjection.cs` `lifecycle_not_allowed:<action>:<lifecycle>`). So a
 * lifecycle the Mod refuses keeps the tool, and the day the Mod admits one the tool stops being mounted - by
 * construction, with no list to edit here.
 * </p>
 *
 * <p>
 * MEASURED 2026-11-14, WHY THIS IS NOT JUST THE EXPRESSION EXCEPTION. The mount filter read `isExpressionOnlyAction`
 * alone, while the Host's admission (`visibleActionsFromModCatalog`) publishes the seven `experimental` actions that have
 * a complete Mod descriptor. Those left the plan vocabulary on their lifecycle and lost their tool one layer below, so
 * they had no route at all and nothing in the companion's context said they existed (`round54`: `sweep_scythe` appeared
 * zero times). `action-route-gate.test.ts` names them now; its population was the same lifecycle rule, which is why it
 * could not before.
 * </p>
 */
export function keepsOwnToolOnPlanSurface(actionId: string | null, planActionIds: ReadonlySet<string>): boolean {
  if (actionId === null) return true;
  return isExpressionOnlyAction(actionId) || !planActionIds.has(actionId);
}

/** A current restrictive projection: registration facts remain Mod-owned. */
export type VisibleStardewAction = StardewActionAdapter & ActionRegistration;

/**
 * Tool construction remains action-specific, but this closed projection forces
 * every Mod-published identity for which this build has an adapter to have one Host tool adapter name.
 */
export const STARDEW_ACTION_TOOL_NAMES = {
  move_to_tile: "stardew_move_to_tile",
  equip_tool: "stardew_equip_tool",
  navigate_to_destination: "stardew_navigate_to_destination",
  shop_purchase: "stardew_shop_purchase",
  ride_minecart: "stardew_ride_minecart",
  select_mine_elevator_floor: "stardew_select_mine_elevator_floor",
  ride_bus: "stardew_ride_bus",
  use_raft: "stardew_use_raft",
  mount_transport: "stardew_mount_transport",
  enter_mine: "stardew_enter_mine",
  use_mine_ladder: "stardew_use_mine_ladder",
  enter_exit: "stardew_enter_exit",
  till_soil: "stardew_till_soil",
  pickup_item: "stardew_pickup_item",
  water_crop: "stardew_water_crop",
  refill_watering_can: "stardew_refill_watering_can",
  fish_here: "stardew_fish_here",
  plant_seed: "stardew_plant_seed",
  fertilize_tile: "stardew_fertilize_tile",
  place_wood_fence: "stardew_place_wood_fence",
  place_crab_pot: "stardew_place_crab_pot",
  bait_crab_pot: "stardew_bait_crab_pot",
  machine_inspect: "stardew_machine_inspect",
  machine_load: "stardew_machine_load",
  machine_collect_output: "stardew_machine_collect_output",
  collect_animal_product: "stardew_collect_animal_product",
  feed_animal: "stardew_feed_animal",
  use_item: "stardew_use_item",
  harvest_crop: "stardew_harvest_crop",
  break_rock: "stardew_break_rock",
  clear_hoedirt: "stardew_clear_hoedirt",
  dig_artifact_spot: "stardew_dig_artifact_spot",
  chop_tree: "stardew_chop_tree",
  express_emote: "stardew_express_emote",
  face_direction: "stardew_face_direction",
  sit_seat: "stardew_sit_seat",
  stand_up: "stardew_stand_up",
  hold_up_item: "stardew_hold_up_item",
  accompany_player: "stardew_accompany_player",
  interact_npc_with_item: "stardew_interact_npc_with_item",
  talk_to_npc: "stardew_talk_to_npc",
  equip_wearable: "stardew_equip_wearable",
  unequip_wearable: "stardew_unequip_wearable",
  dismount_transport: "stardew_dismount_transport",
  use_warp_item: "stardew_use_warp_item",
  pan_ore: "stardew_pan_ore",
  claim_mail_attachment: "stardew_claim_mail_attachment",
  load_building_chest: "stardew_load_building_chest",
  collect_building_chest_output: "stardew_collect_building_chest_output",
  pet_animal: "stardew_pet_animal",
  sleep: "stardew_sleep",
  break_resource_clump: "stardew_break_resource_clump",
  open_geode: "stardew_open_geode",
  npc_relationship: "stardew_npc_relationship",
  water_pet_bowl: "stardew_water_pet_bowl",
  dismiss_modal: "stardew_dismiss_modal",
  answer_dialogue: "stardew_answer_dialogue",
  respond_level_up: "stardew_respond_level_up",
  water_slime_hutch_trough: "stardew_water_slime_hutch_trough",
  chest_store: "stardew_chest_store",
  chest_retrieve: "stardew_chest_retrieve",
  harvest_tree_moss: "stardew_harvest_tree_moss",
  plant_sapling: "stardew_plant_sapling",
  cut_weeds: "stardew_cut_weeds",
  cut_grass: "stardew_cut_grass",
  clear_cask: "stardew_clear_cask",
  dress_mannequin: "stardew_dress_mannequin",
  set_sign_display: "stardew_set_sign_display",
  deposit_silo_hay: "stardew_deposit_silo_hay",
  toggle_tool_light: "stardew_toggle_tool_light",
  sweep_scythe: "stardew_sweep_scythe",
  craft_item: "stardew_craft_item",
  cook_recipe: "stardew_cook_recipe",
  collect_crab_pot_output: "stardew_collect_crab_pot_output",
  ship_item: "stardew_ship_item",
  harvest_bush: "stardew_harvest_bush",
  harvest_fruit_tree: "stardew_harvest_fruit_tree",
  shake_tree: "stardew_shake_tree",
  take_pedestal_item: "stardew_take_pedestal_item",
  toggle_fence_gate: "stardew_toggle_fence_gate",
  withdraw_silo_hay: "stardew_withdraw_silo_hay",
  toggle_animal_door: "stardew_toggle_animal_door",
  clear_fish_pond: "stardew_clear_fish_pond",
  send_multiplayer_chat: "stardew_send_multiplayer_chat",
  offer_gift_to_player: "stardew_offer_gift_to_player",
  name_entity: "stardew_name_entity",
  build_farm_building: "stardew_build_farm_building",
  accept_daily_quest: "stardew_accept_daily_quest",

  place_owned_object: "stardew_place_owned_object",
  use_bomb: "stardew_use_bomb",
  remove_placed_item: "stardew_remove_placed_item",
  move_placed_furniture: "stardew_move_placed_furniture",
  rotate_furniture: "stardew_rotate_furniture",
  remove_fence: "stardew_remove_fence",
  put_item_in_fish_tank: "stardew_put_item_in_fish_tank",
  place_item_on_pedestal: "stardew_place_item_on_pedestal",
  break_container: "stardew_break_container",
  use_obelisk: "stardew_use_obelisk",
  accept_special_order: "stardew_accept_special_order",
  claim_museum_reward: "stardew_claim_museum_reward",
  redeem_prize_ticket: "stardew_redeem_prize_ticket",
  tailor_clothing: "stardew_tailor_clothing",
  dye_clothing_with_item: "stardew_dye_clothing_with_item",
  color_placed_object: "stardew_color_placed_object",
} as const satisfies Record<StardewActionId, `stardew_${string}`>;

/**
 * Removed roadmap labels are not registry/policy identifiers. They intentionally
 * have no automatic successor: several map to different finite capabilities
 * whose implementation and live gates do not yet exist. Config migration must
 * therefore be explicit and fail closed instead of silently broadening a deny.
 */
export const RETIRED_ACTION_POLICY_MIGRATIONS = Object.freeze({
  collect_resource: Object.freeze(["chop_tree", "break_rock", "pickup_item"]),
  use_tool: Object.freeze(["tool_transform_object", "chop_tree", "break_rock", "clear_hoedirt"]),
  combat_attack: Object.freeze(["melee_attack", "ranged_attack", "weapon_special"]),
  place_item: Object.freeze([
    "place_decor_or_furniture",
    "place_fence_or_gate",
    "place_tapper",
    "place_crab_pot",
    "place_explosive",
  ]),
  transfer_item: Object.freeze(["transfer_to_container", "transfer_from_container"]),
  manage_animal: Object.freeze(["toggle_animal_door", "clear_fish_pond", "purchase_animal", "sell_or_relocate_animal"]),
  world_interact: Object.freeze(["execute_world_operation"]),
  // The one SOCIAL act that is not about an NPC in front of the actor: a line to the whole lobby.
  send_multiplayer_chat: Object.freeze(["send_multiplayer_chat"]),
  // The teammate gift: a proposal the other player answers, not an effect this side settles.
  offer_gift_to_player: Object.freeze(["offer_gift_to_player"]),
  // Naming the farm's own horse: a synchronous write with no target id.
  name_entity: Object.freeze(["name_entity"]),
  special_interact: Object.freeze(["execute_world_operation"]),
  festival_interact: Object.freeze([
    "submit_festival_entry",
    "start_minigame_phase",
    "control_minigame_phase",
    "claim_minigame_or_festival_reward",
  ]),
  minigame_play: Object.freeze(["start_minigame_phase", "control_minigame_phase", "claim_minigame_or_festival_reward"]),
  // The two coordination steps of `end_day_multiplayer_v1`. The day-progression term keeps its own name
  // after the `advance_day -> sleep` action rename (b4c44ea8): these values name capabilities, and the
  // capability is `advance_day_after_ready` even though the action a player issues is `sleep`.
  end_day: Object.freeze(["sleep_ready", "advance_day_after_ready"]),
  milk_animal: Object.freeze(["collect_animal_product"]),
  shear_animal: Object.freeze(["collect_animal_product"]),
  tool_upgrade: Object.freeze(["request_tool_upgrade", "claim_tool_upgrade"]),
  npc_talk: Object.freeze(["talk_to_npc"]),
  npc_gift: Object.freeze(["give_npc_gift"]),
  npc_event: Object.freeze(["select_event_choice"]),
});

export type ActionPolicy = Readonly<{
  policyVersion: 1;
  deniedActions: readonly string[];
  deniedFamilies: readonly string[];
}>;

export const DEFAULT_ACTION_POLICY: ActionPolicy = Object.freeze({
  policyVersion: 1,
  deniedActions: Object.freeze([]),
  deniedFamilies: Object.freeze([]),
});

export function parseActionPolicy(value: unknown): ActionPolicy {
  if (
    !isRecord(value) ||
    value.policyVersion !== 1 ||
    !boundedIdentifierArray(value.deniedActions) ||
    !boundedIdentifierArray(value.deniedFamilies)
  ) {
    throw new Error("invalid_action_policy");
  }
  const deniedActions = [...(value.deniedActions as string[])];
  const deniedFamilies = [...(value.deniedFamilies as string[])];
  if (deniedActions.some((id) => id in RETIRED_ACTION_POLICY_MIGRATIONS)) {
    throw new Error("retired_action_policy_identifier_requires_explicit_migration");
  }
  // Policy is restrictive: IDs are checked against the authenticated Mod
  // catalog only when tools are materialized. A Host-local registry must not
  // decide whether a future or currently unavailable Mod action is valid.
  return Object.freeze({
    policyVersion: 1 as const,
    deniedActions: Object.freeze([...new Set(deniedActions)]),
    deniedFamilies: Object.freeze([...new Set(deniedFamilies)]),
  });
}

function boundedIdentifierArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    value.every((item) => typeof item === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(item))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * WHICH actions' tool schemas are projected from the Mod's own declaration instead of a hand-written Host mount.
 *
 * Membership is a statement about HOW the arguments are built - `game-tools.ts` mounts one projection block for every id
 * here, and `MOD_DESCRIPTOR_REQUIREMENTS` holds the facts each of those tools needs - and NOT a lifecycle statement. Read
 * as a lifecycle list it says nearly the opposite of the truth: measured 2026-11-20 on the artifact the Mod publishes,
 * 46 of these 48 are `live_verified` or `published`, and only `place_item_on_pedestal` and `put_item_in_fish_tank` are
 * `experimental`. The set that answers "which actions carry no proof of their own" is derived from the registration
 * lifecycle by `unprovenVisibilityActionIds`; a reader took this list for that set once and reported forty-eight unproven
 * actions where the measured answer was two.
 */
export const STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS = Object.freeze([
  "place_owned_object",
  "use_bomb",
  "remove_placed_item",
  "move_placed_furniture",
  "rotate_furniture",
  "remove_fence",
  "put_item_in_fish_tank",
  "place_item_on_pedestal",
  "break_container",
  "break_resource_clump",
  "open_geode",
  "equip_wearable",
  "unequip_wearable",
  "dismount_transport",
  "express_emote",
  "face_direction",
  "sit_seat",
  "stand_up",
  "hold_up_item",
  "accompany_player",
  "interact_npc_with_item",
  "talk_to_npc",
  "pet_animal",
  "sleep",
  "ride_minecart",
  "dismiss_modal",
  "answer_dialogue",
  "respond_level_up",
  "shop_purchase",
  "ride_bus",
  "select_mine_elevator_floor",
  "use_mine_ladder",
  "withdraw_silo_hay",
  "use_obelisk",
  "toggle_animal_door",
  "clear_fish_pond",
  "send_multiplayer_chat",
  "offer_gift_to_player",
  "name_entity",
  "load_building_chest",
  "collect_building_chest_output",
  "use_warp_item",
  "pan_ore",
  "claim_mail_attachment",
  "build_farm_building",
  "accept_daily_quest",
  "accept_special_order",
  "claim_museum_reward",
  "redeem_prize_ticket",
  "tailor_clothing",
  "dye_clothing_with_item",
  "color_placed_object",
  "sweep_scythe",
  "use_raft",
  "mount_transport",
  "enter_mine",
  "enter_exit",
  "pickup_item",
  "refill_watering_can",
  "plant_seed",
  "harvest_bush",
  "fish_here",
  "fertilize_tile",
  "machine_inspect",
  "machine_collect_output",
  "collect_animal_product",
  "feed_animal",
  "use_item",
  "chop_tree",
  "dig_artifact_spot",
  "clear_hoedirt",
  "break_rock",
  "npc_relationship",
  "water_pet_bowl",
  "water_slime_hutch_trough",
  "chest_store",
  "chest_retrieve",
  "harvest_tree_moss",
  "plant_sapling",
  "cut_weeds",
  "cut_grass",
  "clear_cask",
  "dress_mannequin",
  "set_sign_display",
  "deposit_silo_hay",
  "toggle_tool_light",
  "harvest_fruit_tree",
  "shake_tree",
  "take_pedestal_item",
  "toggle_fence_gate",
  "craft_item",
  "cook_recipe",
  "collect_crab_pot_output",
  "ship_item",
] as const);

export type StardewDescriptorDerivedActionId = (typeof STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS)[number];

export function isDescriptorDerivedActionId(actionId: string): actionId is StardewDescriptorDerivedActionId {
  return (STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS as readonly string[]).includes(actionId);
}

/**
 * The published arguments of either legal shape, read once for every question the Host asks about them.
 *
 * Two shapes reach this gate and both must be read: the hello_ack wire form — `arguments`, an array of
 * {name,type} — and the action-surface form — `argumentSchema`, keyed by name (BridgeProtocolModels.cs:150-158).
 * A reader per question is how a completeness gate came to accept one shape while the mount could only use the
 * other, so every reader below goes through this one and nothing restates the shapes.
 */
function publishedArguments(descriptor: ActionRegistrationDescriptor): readonly ActionDescriptorArgument[] {
  if (descriptor.arguments !== undefined) return descriptor.arguments;
  const schema = descriptor.argumentSchema;
  if (schema === undefined) return [];
  return Object.entries(schema).map(([name, argument]) => ({
    name,
    type: argument.type,
    ...(argument.enum === undefined ? {} : { enum: argument.enum }),
    ...(argument.description === undefined ? {} : { description: argument.description }),
    // The Mod's own declaration of what the argument accepts, carried by BOTH shapes so a reader of either one
    // describes the same domain. It is what the tool schema the model is handed is built from; deriving it here
    // instead (`largestAcceptedWholeNumber` probed the wire's predicates) was a second authority for a number the
    // Mod already decides.
    ...(argument.minimum === undefined ? {} : { minimum: argument.minimum }),
    ...(argument.maximum === undefined ? {} : { maximum: argument.maximum }),
    ...(argument.minLength === undefined ? {} : { minLength: argument.minLength }),
    ...(argument.maxLength === undefined ? {} : { maxLength: argument.maxLength }),
  }));
}

export function getDescriptorArgument(
  descriptor: ActionRegistration["descriptor"],
  argumentName: string,
): ActionDescriptorArgument | undefined {
  if (!descriptor) return undefined;
  return publishedArguments(descriptor).find((argument) => argument.name === argumentName);
}

/** The published argument names in wire order, or `undefined` when the descriptor states no argument shape. */
function publishedArgumentNames(descriptor: ActionRegistration["descriptor"]): readonly string[] | undefined {
  if (!descriptor) return undefined;
  if (descriptor.arguments === undefined && descriptor.argumentSchema === undefined) return undefined;
  return publishedArguments(descriptor).map((argument) => argument.name);
}

function hasExactPublishedArgumentNames(
  descriptor: ActionRegistration["descriptor"],
  expected: readonly string[],
): boolean {
  const names = publishedArgumentNames(descriptor);
  return names !== undefined && JSON.stringify(names) === JSON.stringify(expected);
}

/** The postcondition is published as a record with a `name`; older shapes carry a bare string. */
function publishedPostconditionName(descriptor: ActionRegistration["descriptor"]): string | undefined {
  const postcondition: unknown = descriptor?.postcondition;
  if (typeof postcondition === "string") return postcondition;
  if (isRecord(postcondition) && typeof postcondition.name === "string") return postcondition.name;
  return undefined;
}

export function getArgumentEnum(
  argument: { enum?: readonly string[]; boundedEnumValues?: readonly string[] } | undefined,
): readonly string[] | undefined {
  if (!argument) return undefined;
  if (Array.isArray(argument.enum) && argument.enum.length > 0) return argument.enum;
  if (Array.isArray(argument.boundedEnumValues) && argument.boundedEnumValues.length > 0)
    return argument.boundedEnumValues;
  return undefined;
}

/**
 * One fact a mounted tool requires of the descriptor its Mod owner published.
 *
 * `field` and `shape` are what a refusal points at, and `refusal` is the sentence it prints: a reader told "the
 * published descriptor's `nativeBinding` must be the non-empty name of the engine member the action drives" knows
 * which member of the Mod's record to look at, which is the whole value of the gate. `violated` is the same
 * descriptor with that one fact removed, so a test can walk the table instead of trusting it.
 */
export type DescriptorRequirement = Readonly<{
  field: string;
  shape: string;
  refusal: string;
  isMet: (descriptor: ActionRegistrationDescriptor) => boolean;
  violated: (descriptor: ActionRegistrationDescriptor) => ActionRegistrationDescriptor;
}>;

function requirement(
  field: string,
  shape: string,
  because: string,
  isMet: DescriptorRequirement["isMet"],
  violated: DescriptorRequirement["violated"],
): DescriptorRequirement {
  return Object.freeze({
    field,
    shape,
    refusal: `the published descriptor's \`${field}\` must be ${shape}, because ${because}`,
    isMet,
    violated,
  });
}

/** `arguments`: the exact published names, in wire order — the shape the mount forwards. */
function publishesArguments(...names: readonly string[]): DescriptorRequirement {
  return requirement(
    "arguments",
    names.length === 0 ? "no arguments at all" : `exactly [${names.join(", ")}], in that order`,
    "the mount forwards those names in that order and the Mod validates the request against them",
    (descriptor) => hasExactPublishedArgumentNames(descriptor, names),
    // Dropping one name is the smallest faithful violation: an extra name is refused too, but it would prove the
    // other half of the rule.
    (descriptor) => {
      const { argumentSchema: _schema, ...wire } = descriptor;
      return {
        ...wire,
        arguments:
          names.length === 0
            ? [{ name: "unexpected", type: "string" }]
            : names.slice(1).map((name) => ({ name, type: "string" })),
      };
    },
  );
}

/** One published argument declared as the type the Mod validates the request against. */
function publishesArgumentType(name: string, type: string): DescriptorRequirement {
  return requirement(
    name,
    `published as the argument \`${name}\` of type "${type}"`,
    "the Mod validates the request against the type its descriptor declares",
    (descriptor) => getDescriptorArgument(descriptor, name)?.type === type,
    (descriptor) =>
      withPublishedArgument(descriptor, name, (argument) => ({
        ...argument,
        type: type === "string" ? "integer" : "string",
      })),
  );
}

/** One argument's closed vocabulary: the values the Mod's own acceptance admits, and refuses everything outside of. */
function publishesArgumentEnum(name: string): DescriptorRequirement {
  return requirement(
    name,
    `an argument \`${name}\` carrying a non-empty enum`,
    "the Mod's registry acceptance refuses every value outside the published vocabulary, so a descriptor that publishes none describes an argument nothing can satisfy",
    (descriptor) => getArgumentEnum(getDescriptorArgument(descriptor, name)) !== undefined,
    (descriptor) =>
      withPublishedArgument(descriptor, name, ({ enum: _enum, boundedEnumValues: _bounded, ...argument }) => argument),
  );
}

/**
 * The descriptor rewritten into the wire shape with exactly one published argument changed.
 *
 * The rewrite lands in `arguments` because that is the shape both readers consult first: a violated copy that kept
 * its `argumentSchema` could go on satisfying the requirement through a shape the requirement never looked at.
 */
function withPublishedArgument(
  descriptor: ActionRegistrationDescriptor,
  name: string,
  rewrite: (argument: ActionDescriptorArgument) => ActionDescriptorArgument,
): ActionRegistrationDescriptor {
  const { argumentSchema: _schema, ...wire } = descriptor;
  return {
    ...wire,
    arguments: publishedArguments(descriptor).map((argument) =>
      argument.name === name ? rewrite(argument) : argument,
    ),
  };
}

/** `effect`: every mounted action performs a native write. */
const WRITES_EFFECT = requirement(
  "effect",
  'the string "write"',
  "a mounted action performs a native write, and the Host does not advertise an effect it cannot see",
  (descriptor) => descriptor.effect === "write",
  (descriptor) => ({ ...descriptor, effect: "read" }),
);

/** `effect`: a mounted action that reads the world and changes nothing, so no write receipt is owed. */
const READS_EFFECT = requirement(
  "effect",
  'the string "read"',
  "the mount offers a read-only action, and the Host does not advertise a write the action never performs",
  (descriptor) => descriptor.effect === "read",
  (descriptor) => ({ ...descriptor, effect: "write" }),
);

/** `postcondition`: the receipt the Mod mints for this action, by name. */
function mintsPostcondition(name: string): DescriptorRequirement {
  return requirement(
    "postcondition",
    `the name "${name}"`,
    "that is the receipt this action's Mod owner mints when the write landed",
    (descriptor) => publishedPostconditionName(descriptor) === name,
    (descriptor) => ({
      ...descriptor,
      postcondition: {
        name: name === "native_action_postcondition" ? "unspecified_postcondition" : "native_action_postcondition",
      },
    }),
  );
}

/** `postcondition`: only its presence, on the actions whose receipt name the Host does not pin. */
const PUBLISHES_POSTCONDITION = requirement(
  "postcondition",
  "some published postcondition name",
  "the mount offers an action only where the Mod can prove the write it performed",
  (descriptor) => publishedPostconditionName(descriptor) !== undefined,
  (descriptor) => {
    const { postcondition: _postcondition, ...rest } = descriptor;
    return rest;
  },
);

/** `nativeBinding`: the engine member the action drives, which is what the mount hands the request to. */
const PUBLISHES_NATIVE_BINDING = requirement(
  "nativeBinding",
  "the non-empty name of the engine member the action drives",
  "the mount can only offer an action whose engine member the Mod names",
  (descriptor) => typeof descriptor.nativeBinding === "string" && descriptor.nativeBinding.length > 0,
  (descriptor) => {
    const { nativeBinding: _nativeBinding, ...rest } = descriptor;
    return rest;
  },
);

// The argument shapes the Mod publishes, each named once: a row that repeated a shape by hand would be a second
// spelling of it, and the refusal printed beside it would drift from the one next door.

/**
 * The tile-target shape: the tile a target was published at and the opaque id that names it. Exported because a mounted
 * tool has to FORWARD this shape as well as require it, and a projection that spelled the three names again would be the
 * same second spelling - the one that ships unusable when it drifts from the schema beside it.
 */
export const TILE_TARGET_ARGUMENTS = Object.freeze(["x", "y", "expectedTargetId"] as const);
const NO_ARGUMENTS = publishesArguments();
const TILE_AND_TARGET = publishesArguments(...TILE_TARGET_ARGUMENTS);
const TILE_SLOT_AND_TARGET = publishesArguments("x", "y", "slot", "expectedTargetId");
const TILE_ITEM_AND_TARGET = publishesArguments("x", "y", "slot", "expectedQualifiedItemId", "expectedTargetId");

/**
 * What the Host requires of a descriptor before it mounts that capability, per action id.
 *
 * This is the admission rule as a DECLARATION rather than a ladder of comparisons: each row lists the facts its
 * mounted tool needs, and every fact carries the sentence a refusal prints. `satisfies` holds the table to
 * `STARDEW_DESCRIPTOR_DERIVED_ACTION_IDS` in BOTH directions - an enrolled id without a row, or a row for an id the
 * list does not enrol, is a compile error rather than a silent shortfall in a chain - which is strictly stronger
 * than the per-action `if (actionId === …)` arms this replaces, and the reason those arms must not be restored. The
 * rows are read, not restated, by `action-registry-consistency.test.ts`, which walks each one against the Mod's own
 * published artifact.
 */
export const MOD_DESCRIPTOR_REQUIREMENTS = Object.freeze({
  // The lane's placement shape: the tile, the backpack slot holding the item, the item's own wire identity and the
  // opaque placement target, all mandatory.
  place_owned_object: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("owned_object_placed")],
  // The placement shape WITHOUT the target: `use_bomb` publishes no target family, so the tile the caller names is the
  // whole address and an `expectedTargetId` here would be a value nothing could fill.
  use_bomb: [
    publishesArguments("x", "y", "slot", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("bomb_detonated"),
  ],
  remove_placed_item: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("placed_item_removed")],
  // Furniture is picked up by its own opaque target only: which backpack slot receives the piece is the game's own
  // decision, so there is no slot argument to admit.
  move_placed_furniture: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("placed_furniture_picked_up")],
  // The rotation the call lands on is the piece's own cycle, so there is no angle argument either.
  rotate_furniture: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("furniture_rotated")],
  remove_fence: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("fence_removed")],
  place_item_on_pedestal: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("pedestal_item_placed")],
  put_item_in_fish_tank: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("fish_tank_item_deposited")],
  break_container: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("container_source_broken")],
  // A clump is cleared with a tool its own native switch picks, so the request names no slot: the identity-locked
  // target plus the tile it was published at is the whole input.
  break_resource_clump: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  // A backpack transaction with no tile: the slot the geode occupies and that geode's own wire identity.
  open_geode: [
    publishesArguments("slot", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("geode_opened"),
  ],
  equip_wearable: [
    publishesArguments("slot", "expectedQualifiedItemId", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("wearable_equipped"),
  ],
  unequip_wearable: [
    publishesArguments("slot", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("wearable_unequipped"),
  ],
  dismount_transport: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("transport_dismounted")],
  // The two body-language actions the Game prompt names: a closed vocabulary of one argument each, a receipt the
  // Host only requires to be published, and the engine member the mount hands them to.
  express_emote: [
    publishesArgumentType("emote", "string"),
    publishesArgumentEnum("emote"),
    WRITES_EFFECT,
    PUBLISHES_POSTCONDITION,
    PUBLISHES_NATIVE_BINDING,
  ],
  face_direction: [
    publishesArgumentType("direction", "string"),
    publishesArgumentEnum("direction"),
    WRITES_EFFECT,
    PUBLISHES_POSTCONDITION,
    PUBLISHES_NATIVE_BINDING,
  ],
  // The posture pair: `sit_seat` names a piece the same way every furniture action does (tile + opaque id), and `stand_up`
  // names nothing at all because the subject is the body.
  sit_seat: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("seated"), PUBLISHES_NATIVE_BINDING],
  stand_up: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("stood_up"), PUBLISHES_NATIVE_BINDING],
  hold_up_item: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("item_held_up"), PUBLISHES_NATIVE_BINDING],
  // The player is not a world object the discovery publishes, so the argument pair is the tile and nothing else.
  accompany_player: [
    publishesArguments("x", "y"),
    WRITES_EFFECT,
    mintsPostcondition("beside_player"),
    PUBLISHES_NATIVE_BINDING,
  ],
  // The offer routes through the native GameLocation.checkAction ingress (not a single method binding), so the row
  // covers the exact five-argument shape and the write receipt instead.
  interact_npc_with_item: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, PUBLISHES_POSTCONDITION],
  // x/y is only the tile the villager was published at; the person is named by the opaque family target id and
  // re-resolved on the Mod's game thread.
  talk_to_npc: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("npc_talked")],
  // The creature moves between observation and dispatch, so the target is bound by identity and x/y is only the tile it
  // was published at. ONE row for both kinds the family publishes (a household pet and barn/coop stock).
  pet_animal: [TILE_AND_TARGET, WRITES_EFFECT, PUBLISHES_POSTCONDITION],
  // The night carries no arguments at all: the bed and the ready state are native facts.
  sleep: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("day_advanced")],
  // `ride_minecart` has no plain-warp form, unlike `travel`: the station tile plus one advertised ride selector.
  ride_minecart: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("minecart_ride_completed")],
  dismiss_modal: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("modal_dismissed")],
  answer_dialogue: [
    publishesArguments("responseKey"),
    publishesArgumentType("responseKey", "string"),
    WRITES_EFFECT,
    mintsPostcondition("answer_dialogue_answered"),
  ],
  // The choice (a closed set, so its enum is part of the contract) plus the pair the Mod validates against the menu
  // it is holding.
  respond_level_up: [
    publishesArguments("choice", "expectedSkill", "expectedLevel"),
    publishesArgumentType("choice", "string"),
    publishesArgumentEnum("choice"),
    publishesArgumentType("expectedSkill", "integer"),
    publishesArgumentType("expectedLevel", "integer"),
    WRITES_EFFECT,
    mintsPostcondition("level_up_resolved"),
  ],
  // Deliberately no coordinate: walking is move_to_tile's job, and a walk failure must never be reported as a trade
  // failure.
  shop_purchase: [
    publishesArguments("expectedTargetId", "expectedQualifiedItemId", "quantity"),
    WRITES_EFFECT,
    mintsPostcondition("item_purchased"),
  ],
  // The ticket machine of the current location is the whole target, so the exact wire shape is the EMPTY set.
  ride_bus: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("bus_arrived")],
  // One opaque already-reached floor and nothing else: a coordinate would be a second source of truth for the one
  // fact the selector already carries.
  select_mine_elevator_floor: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("mine_elevator_floor_selected"),
  ],
  // The ladder KIND is re-derived on the game thread from the level's own Buildings layer, so a wrong id can never
  // select the other ladder.
  use_mine_ladder: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("mine_left")],
  // The silo tile plus the opaque silo selector: the Mod re-resolves the silo from the target id and refuses on its
  // own hay and capacity preconditions.
  withdraw_silo_hay: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("silo_hay_taken")],
  use_obelisk: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("obelisk_arrived")],
  toggle_animal_door: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("animal_door_toggled")],
  // The facility family's building shape: the Agent names the structure and never its internal state.
  clear_fish_pond: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("fish_pond_cleared")],
  send_multiplayer_chat: [publishesArguments("text"), WRITES_EFFECT, mintsPostcondition("chat_message_sent")],
  // The item leaves her pack only when the other player accepts, so the effect is declared and the postcondition is the OFFER.
  offer_gift_to_player: [
    publishesArguments("slot", "expectedPlayerId", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("gift_offered"),
  ],
  // The subject is the actor's own horse, so one string and nothing else.
  name_entity: [publishesArguments("text"), WRITES_EFFECT, mintsPostcondition("entity_named")],
  load_building_chest: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("building_chest_loaded")],
  collect_building_chest_output: [
    TILE_AND_TARGET,
    WRITES_EFFECT,
    mintsPostcondition("building_chest_output_collected"),
  ],
  use_warp_item: [
    publishesArguments("slot", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("warp_item_arrived"),
  ],
  pan_ore: [publishesArguments("slot", "x", "y"), WRITES_EFFECT, mintsPostcondition("ore_panned")],
  claim_mail_attachment: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("mail_claimed")],
  // The exterior tile the building is raised from and the opaque tile target: the cost and the placement legality
  // are re-derived on the game thread.
  build_farm_building: [
    publishesArguments("buildingType", "x", "y", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("farm_building_built"),
  ],
  // The day's posted help-wanted quest, named by the opaque target id alone: the offer is native world state.
  accept_daily_quest: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("daily_quest_accepted"),
  ],
  // The player team's own offered order, likewise named by the opaque target id alone.
  accept_special_order: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("special_order_accepted"),
  ],
  // The museum's whole reward set is computed state, not a tile.
  claim_museum_reward: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("museum_rewards_collected"),
  ],
  // The prize track head is the game's own state and the subject is the actor's own ticket stack, so there is no
  // published target a caller could name.
  redeem_prize_ticket: [NO_ARGUMENTS, WRITES_EFFECT, mintsPostcondition("prize_ticket_redeemed")],
  // The sewing machine's two-slot recipe pair, named by BOTH backpack slots plus the opaque pair identity.
  tailor_clothing: [
    publishesArguments("leftSlot", "rightSlot", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("clothing_tailored"),
  ],
  color_placed_object: [
    publishesArguments("x", "y", "expectedTargetId", "colorSelection"),
    WRITES_EFFECT,
    mintsPostcondition("placed_object_recolored"),
  ],
  // The same two-slot shape over the dye route: the garment slot, the dye slot and the opaque pair identity.
  dye_clothing_with_item: [
    publishesArguments("leftSlot", "rightSlot", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("clothing_dyed"),
  ],
  // One swing at one FACED tile: the scythe comes from the action's own `tool:scythe` claim, so the request names no slot,
  // and the arc is the engine's own - a target id would name one occupant of a set the swing covers.
  sweep_scythe: [publishesArguments("x", "y"), WRITES_EFFECT, mintsPostcondition("scythe_arc_occupancy_changed")],
  // The same three facts the mount blocks below spelled: the exact published argument names, the write it performs,
  // and the receipt the Mod mints. Read here so the projection loop can mount the action without a Host copy of any
  // of them.
  use_raft: [publishesArguments("slot", "x", "y"), WRITES_EFFECT, mintsPostcondition("raft_launched")],
  mount_transport: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("horse_mounted")],
  enter_mine: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("mine_entered")],
  enter_exit: [publishesArguments("x", "y"), WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  pickup_item: [
    publishesArguments("x", "y", "expectedQualifiedItemId", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("item_picked_up"),
  ],
  refill_watering_can: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  plant_seed: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  harvest_bush: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  fish_here: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("fish_caught")],
  fertilize_tile: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  machine_inspect: [TILE_AND_TARGET, READS_EFFECT, mintsPostcondition("native_action_postcondition")],
  machine_collect_output: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  collect_animal_product: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  feed_animal: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  use_item: [
    publishesArguments("slot", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
  chop_tree: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  dig_artifact_spot: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  clear_hoedirt: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  break_rock: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  npc_relationship: [TILE_AND_TARGET, READS_EFFECT, mintsPostcondition("native_action_postcondition")],
  water_pet_bowl: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  water_slime_hutch_trough: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  chest_store: [
    publishesArguments("chestId", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
  chest_retrieve: [
    publishesArguments("chestId", "expectedQualifiedItemId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
  harvest_tree_moss: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("tree_moss_harvested")],
  plant_sapling: [TILE_ITEM_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  cut_weeds: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  cut_grass: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  clear_cask: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("cask_cleared")],
  dress_mannequin: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("mannequin_dressed")],
  set_sign_display: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("sign_display_set")],
  deposit_silo_hay: [TILE_SLOT_AND_TARGET, WRITES_EFFECT, mintsPostcondition("silo_hay_deposited")],
  toggle_tool_light: [publishesArguments("slot", "x", "y"), WRITES_EFFECT, mintsPostcondition("tool_light_toggled")],
  harvest_fruit_tree: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  shake_tree: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  take_pedestal_item: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  toggle_fence_gate: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  craft_item: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
  cook_recipe: [
    publishesArguments("expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
  collect_crab_pot_output: [TILE_AND_TARGET, WRITES_EFFECT, mintsPostcondition("native_action_postcondition")],
  ship_item: [
    publishesArguments("x", "y", "expectedQualifiedItemId", "expectedTargetId"),
    WRITES_EFFECT,
    mintsPostcondition("native_action_postcondition"),
  ],
} satisfies Record<StardewDescriptorDerivedActionId, readonly DescriptorRequirement[]>);

/**
 * Whether the Mod's published descriptor carries everything the Host mounts for this action.
 *
 * A lookup and a fold over `MOD_DESCRIPTOR_REQUIREMENTS`, so the rule lives in one declaration. `false` covers both
 * "no such capability" and "its descriptor is short of a requirement": to every caller those are the same fact,
 * that the action is not offered, and which fact was missing is the row's own refusal rather than a sentence made
 * here.
 */
export function isModDescriptorComplete(actionId: string, descriptor: ActionRegistration["descriptor"]): boolean {
  if (!(descriptor && isValidActionDescriptor(descriptor))) return false;
  if (!isDescriptorDerivedActionId(actionId)) return false;
  return MOD_DESCRIPTOR_REQUIREMENTS[actionId].every((required) => required.isMet(descriptor));
}

/** Whether the Mod's lifecycle admits the action on its own: a live run, or the full publication process behind it. */
function carriesItsOwnProof(lifecycle: ActionLifecycle): boolean {
  return lifecycle === "live_verified" || lifecycle === "published";
}

/**
 * Every registered action whose own lifecycle carries no proof.
 *
 * The SET is derived because the Mod owns it: `lifecycle` is a field its registration publishes, and "has no live proof"
 * is exactly the two values it is not. A hand-written list of the same ids was a second spelling of that field, and one
 * that could only ever be right about the registrations its author happened to remember - an action that earns or loses
 * its proof moves between the two sides here with no edit. Every member that its own adapter does not declare is refused
 * by `visibleActionsFromModCatalog`, and `action-registry-consistency.test.ts` holds this set and those declarations to
 * each other.
 */
export function unprovenVisibilityActionIds(registrations: readonly ActionRegistration[]): readonly string[] {
  return Object.freeze(
    [...new Set(registrations.filter((r) => !carriesItsOwnProof(r.lifecycle)).map((r) => r.actionId))].sort(),
  );
}

/**
 * Intersect local typed-adapter availability with the authenticated Mod
 * registration catalog, fresh capabilities, and a restrictive policy. The
 * Mod owns registration identity, family, version, and lifecycle; the Host
 * contributes presentation plus the concrete TypeBox adapter only.
 */
export function visibleActionsFromModCatalog(
  registrations: readonly ActionRegistration[],
  liveCapabilities: readonly string[],
  policy: ActionPolicy = DEFAULT_ACTION_POLICY,
): readonly VisibleStardewAction[] {
  if (registrations.length === 0 || liveCapabilities.length === 0) return Object.freeze([]);

  const adapters = new Map<string, StardewActionAdapter>(
    STARDEW_ACTION_ADAPTERS.map((entry) => [entry.actionId, entry]),
  );
  const live = new Set(liveCapabilities);
  const deniedActions = new Set(policy.deniedActions);
  const deniedFamilies = new Set(policy.deniedFamilies);
  const visible: VisibleStardewAction[] = [];

  for (const registration of registrations) {
    const adapter = adapters.get(registration.actionId);
    // Two doors, and both are declared on the action itself.
    //
    // The ordinary one is lifecycle: `published` or `live_verified` means the action already proved itself, either
    // with a live run (live_verified) or with the full publication process behind it.
    //
    // The other is `adapter.declaredExperimental`: the action's OWN declaration says why it may be offered while its
    // lifecycle carries no proof, and states what retires that offer. It read a Host-wide table of ids until
    // 2026-11-24; the table knew two names and nothing about either action, so it was the same hand-list the repo
    // retired for the unproven set one commit earlier - a name in a file rather than a fact on the declaration.
    //
    // No predicate opens this door. A complete descriptor does NOT admit an action, which is why the completeness test
    // below only ever CLOSES it: measured 2026-11-20, a descriptor predicate beside the door admitted exactly the two
    // actions that carry a declaration anyway, a second answer to a question that already had one.
    const hasAnAdmissionPath =
      carriesItsOwnProof(registration.lifecycle) || adapter?.declaredExperimental !== undefined;
    if (
      adapter === undefined ||
      !adapter.supportedIdentityVersions.includes(registration.identityVersion) ||
      !hasAnAdmissionPath ||
      registration.kind !== "execution" ||
      !live.has(adapter.requiredCapability) ||
      deniedActions.has(registration.actionId) ||
      deniedFamilies.has(registration.familyId)
    ) {
      continue;
    }
    // A descriptor-derived action is always subject to the completeness gate,
    // whichever path admitted it: live_verified records that a run succeeded, it
    // does not guarantee the Mod still sends a usable argument shape.
    if (
      isDescriptorDerivedActionId(registration.actionId) &&
      !isModDescriptorComplete(registration.actionId, registration.descriptor)
    ) {
      continue;
    }
    visible.push(
      Object.freeze({
        ...adapter,
        familyId: registration.familyId,
        identityVersion: registration.identityVersion,
        lifecycle: registration.lifecycle,
        kind: registration.kind,
        ...(registration.descriptor !== undefined ? { descriptor: registration.descriptor } : {}),
      }),
    );
  }
  return Object.freeze(visible);
}

export function searchActionsFromModCatalog(
  registrations: readonly ActionRegistration[],
  capabilities: readonly string[],
  query: string,
  policy: ActionPolicy = DEFAULT_ACTION_POLICY,
): readonly VisibleStardewAction[] {
  return searchActionsWithMatch(registrations, capabilities, query, policy).actions;
}

/**
 * The search, WITH THE WAY IT MATCHED — because "no action exists" and "no action carries all three of your words" are
 * different answers and only the first one means the surface cannot do the job.
 *
 * <p>
 * MEASURED `multiplayer-loop-4a659d64` (2026-12-05, morning of day 1): the companion asked for `clear weed stone chop` in
 * one query, got `{"count":0,"omitted":0,"actions":[]}`, and answered her next turn with prose and no tool call. The
 * surface had `cut_weeds`, `break_rock` and `chop_tree` the whole time; the AND-matched words live on three different
 * actions, so a conjunctive search could only ever return nothing for a request naming three jobs. She stopped believing
 * the capability existed because the answer said it did not.
 * </p>
 * <p>
 * SO AN EMPTY CONJUNCTION FALLS BACK TO THE UNION, and the answer says which one it used. The fallback is not a loosening
 * of the words' meaning: it is the difference between "matches all of these" (`all_words`) and "matches any of these"
 * (`any_word`), reported rather than guessed.
 * </p>
 */
export function searchActionsWithMatch(
  registrations: readonly ActionRegistration[],
  capabilities: readonly string[],
  query: string,
  policy: ActionPolicy = DEFAULT_ACTION_POLICY,
): Readonly<{ match: "all_words" | "any_word"; actions: readonly VisibleStardewAction[] }> {
  const normalized = query.trim().toLocaleLowerCase();
  const visible = visibleActionsFromModCatalog(registrations, capabilities, policy);
  if (normalized.length === 0) return Object.freeze({ match: "all_words", actions: visible });
  // Match the words, not the whole phrase. A caller searching the surface asks
  // in words - a live trace shows "Jodi npc gift" and "npc gift" - and a single
  // substring test matched none of those whole strings, so the search reported
  // an empty surface and the caller stopped believing the capability existed.
  // Every word must appear (AND); matching is against the action's own identity,
  // label, description and the target kinds the adapter itself declares.
  const words = normalized.split(/\s+/u).filter((word) => word.length > 0);
  const haystackOf = (entry: VisibleStardewAction) =>
    [entry.actionId, entry.familyId, entry.label, entry.description, ...(entry.targetKinds ?? [])]
      .filter((field): field is string => typeof field === "string")
      .join(" ")
      .toLocaleLowerCase();
  const matching = (entry: VisibleStardewAction, mode: "all_words" | "any_word") => {
    const haystack = haystackOf(entry);
    return mode === "all_words"
      ? words.every((word) => haystack.includes(word))
      : words.some((word) => haystack.includes(word));
  };
  const conjunction = visible.filter((entry) => matching(entry, "all_words"));
  if (conjunction.length > 0 || words.length < 2)
    return Object.freeze({ match: "all_words", actions: Object.freeze(conjunction) });
  const union = visible.filter((entry) => matching(entry, "any_word"));
  return Object.freeze({ match: "any_word", actions: Object.freeze(union) });
}

function actionAdapter<const TActionId extends string>(
  actionId: TActionId,
  label: string,
  description: string,
  targetKinds: readonly string[],
  declaredExperimental?: ExperimentalVisibilityDeclaration,
): StardewActionAdapter & Readonly<{ actionId: TActionId }> {
  return Object.freeze({
    actionId,
    label,
    description,
    targetKinds: Object.freeze([...targetKinds]),
    requiredCapability: actionId,
    supportedIdentityVersions: Object.freeze([1]),
    ...(declaredExperimental === undefined ? {} : { declaredExperimental }),
  });
}
