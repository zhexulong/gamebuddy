/**
 * B2 multiplayer-observable method verdicts merged into METHOD_VERDICTS.
 *
 * Units that emit Net* writes or call STARDEW_MULTIPLAYER_BROADCAST_MEMBERS
 * enter B2_multiplayer_observable_embodiment so multiplayer-visible interactions
 * receive explicit source-anchored adjudication instead of vanishing into noise.
 */

export const B2_METHOD_VERDICTS = Object.freeze({
  // A B2 unit: the ONLY multiplayer-observable state it writes is `Chest.frameCounter` (a `NetInt` declared at Chest.cs:46
  // and listed in `NetFields` at :197) - the lid animation every player in the session sees. The interaction itself (open a
  // placed chest, move items) is what `chest_store`/`chest_retrieve` already do through the native container path without a
  // menu, and the branch also writes `Game1.player.freezePause` because the native menu holds the actor.
  "Chest.checkForAction@758": {
    group: "already_implemented",
    reason:
      "open and move a placed chest's items: chest_store and chest_retrieve drive the same native container transaction without a menu. The multiplayer-observable write here is Chest.frameCounter (NetInt, Chest.cs:46/:197) - the lid animation - not a separate capability, and freezePause is the native menu holding the actor",
    anchor: "Chest.cs:758-796 (frameCounter.Value = 5 at :787), Chest.cs:46/:197 (NetInt in NetFields)",
  },
  "AnimalQueryMenu.receiveLeftClick@234": {
    group: "needs_adjudication",
    question:
      "Product scope decision needed: AnimalQueryMenu relocates farm animals between buildings (`AnimalHouse.adoptAnimal`, AnimalQueryMenu.cs:268-274), sells animals for `Game1.player.Money` while broadcasting removal sprites (:284-306), and toggles reproduction flags; companion authority to relocate/sell player livestock is undecided",
    anchor: "Menus/AnimalQueryMenu.cs:234-306",
  },
  "Bush.performToolAction@538": {
    group: "needs_adjudication",
    question:
      "Product scope decision needed: chopping a destroyable bush with an upgraded Axe decrements `Bush.health` to permanent removal (`isDestroyable()`, Bush.cs:538-595) and broadcasts Sunroom NPC reactions (`broadcastSprites`/emote); `harvest_bush` only harvests berries/tea leaves",
    anchor: "TerrainFeatures/Bush.cs:538-595",
  },
  "Chest.performToolAction@379": {
    group: "merge_into_existing",
    actionIds: ["remove_placed_item"],
    reason:
      "heavy-tool swing removes an empty player chest via `base.performToolAction` (`Chest.cs:395`) or nudges an occupied chest via `ChestHitArgs` (`Chest.cs:424`); empty placed object removal is covered by `remove_placed_item` while contents use `chest_store`/`chest_retrieve`",
    anchor: "Objects/Chest.cs:379-445",
  },
  "Farmer.checkAction@7443": {
    group: "merge_into_existing",
    actionIds: ["offer_gift_to_player"],
    reason:
      "`ProposalType.Gift` (`Farmer.cs:7499`) is covered by `offer_gift_to_player`; sibling multiplayer partner interactions in the same method handle Flower Dance invitations (`ProposalType.Dance`, :7464), wedding-ring proposals (`ProposalType.Marriage`, :7481), and spouse `kissFarmerEvent` + `broadcastSprites` (:7511-7512)",
    anchor: "Farmer.cs:7443-7520",
  },
  "Fence.performToolAction@436": {
    group: "merge_into_existing",
    actionIds: ["remove_fence"],
    reason:
      "drops any held attachment and breaks placed fences or gates with `broadcastSprites` (`Fence.cs:436-474`), the exact native method `remove_fence` drives",
    anchor: "Fence.cs:436-474",
  },
  "GiantCrop.performToolAction@87": {
    group: "new_primitive_needed",
    actionId: "chop_giant_crop",
    reason:
      "chops a giant crop with an Axe (`health.Value -= num`, dropping `HarvestItems` debris at `GiantCrop.cs:124-156`); `chop_tree` targets `Tree` instances only",
    anchor: "TerrainFeatures/GiantCrop.cs:87 -> health.Value -= num",
  },
});
