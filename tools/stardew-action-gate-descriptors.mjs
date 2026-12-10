/**
 * Published-action gate metadata used only for consistency checks and
 * verification planning. It does not generate Mod execution logic, grant
 * capabilities, or stand in for a live native receipt/postcondition gate.
 *
 * Coverage is "every action with native live evidence", which since
 * design/10 section 3.1.1 means both `published` and `live_verified`. The table
 * is NOT lifecycle authority: an action's lifecycle lives in the Mod catalog
 * (FarmhandActionDefinition), and promotion to `published` requires an
 * independent review the live run alone cannot supply.
 *
 * A row names where its live gate LIVES - a runner file or a smoke contract - and
 * `tools/lib/stardew-action-gate-route.mjs` is the only place that resolves it. Before
 * that split, "this action is gated" and "this runner exists" were the same statement,
 * so no runner could ever be retired.
 */
export const STARDEW_PUBLISHED_ACTION_GATES = Object.freeze([
  gate("move_to_tile", 1, "run-stardew-native-local-player-move-smoke.mjs", "target_reached"),

  // THE FOUR POSTURE PRIMITIVES, recorded as `live_verified` because each one's gate PASSED on the target version
  // (2026-12-08): `sit_seat` and `stand_up` in one farmhouse run (`seated_before=false;seated_after=true` then
  // `stood_up`), `hold_up_item` with a fixture-held hand (`held_item_after=(O)24`), and `accompany_player` in a real
  // two-body LAN world (`player_tile=48,10;actor_tile=48,9;distance_after=1.00`). The gate requires a descriptor row for
  // any lifecycle above `experimental`, and the terminal named here is the reason code the LIVE receipt carried.
  gate("sit_seat", 1, "run-stardew-native-local-player-sit-seat-smoke.mjs", "seated"),
  // `stand_up` has its own runner because `live-action` judges the run by the terminal it reports: the seat run's
  // verdict is `seated`, and reusing it here reported a green seat as a blocked stand.
  gate("stand_up", 1, "run-stardew-native-local-player-stand-up-smoke.mjs", "stood_up"),
  gate("hold_up_item", 1, "run-stardew-native-local-player-hold-up-item-smoke.mjs", "item_held_up"),
  gate("accompany_player", 1, "run-stardew-native-local-player-accompany-player-smoke.mjs", "beside_player"),
  gate("equip_tool", 1, "run-stardew-native-local-player-equip-tool-smoke.mjs", "tool_equipped"),
  gate("enter_exit", 1, "run-stardew-native-local-player-enter-exit-smoke.mjs", "enter_exit_completed"),
  gate("till_soil", 1, "run-stardew-native-local-player-till-soil-smoke.mjs", "soil_tilled", "native_till_soil_v1"),
  gate(
    "pickup_item",
    1,
    "run-stardew-native-local-player-pickup-item-smoke.mjs",
    "item_picked_up",
    "native_pickup_item_v1",
  ),
  gate("water_crop", 1, "run-stardew-native-local-player-water-crop-smoke.mjs", "crop_watered", "native_water_crop_v1"),
  gate("plant_seed", 1, "run-stardew-native-local-player-plant-seed-smoke.mjs", "seed_planted", "native_plant_seed_v1"),
  gate(
    "fertilize_tile",
    1,
    "run-stardew-native-local-player-fertilize-tile-smoke.mjs",
    "fertilizer_applied",
    "native_fertilize_tile_v1",
  ),
  gate(
    "machine_inspect",
    1,
    "run-stardew-native-local-player-machine-inspect-smoke.mjs",
    "machine_inspected",
    "native_machine_inspect_v1",
  ),
  gate(
    "machine_load",
    1,
    "run-stardew-native-local-player-machine-load-smoke.mjs",
    "machine_coffee_loaded",
    "native_machine_coffee_load_v1",
  ),
  gate(
    "machine_collect_output",
    1,
    "run-stardew-native-local-player-machine-collect-output-smoke.mjs",
    "machine_coffee_collected",
    "native_machine_coffee_load_v1",
  ),
  gate(
    "collect_animal_product",
    1,
    "run-stardew-native-local-player-collect-animal-product-smoke.mjs",
    "animal_product_collected",
    "native_collect_animal_product_v1",
  ),
  gate(
    "feed_animal",
    1,
    "run-stardew-native-local-player-feed-animal-smoke.mjs",
    "hay_placed_in_trough",
    "native_feed_animal_v1",
  ),
  gate("use_item", 1, "run-stardew-native-local-player-use-item-smoke.mjs", "item_used", "native_use_item_v1"),
  // Promoted 2026-10-12 after its native-local live gate passed on all five checks: the pond emptied
  // (occupants 1 -> 0, fish type -> none), the receipt agreed with the world, the published target DISAPPEARED
  // from discovery, the ejected fish were OBSERVED as ground itemTargets, and a stale target was refused by name.
  gate("clear_fish_pond", 1, null, "fish_pond_cleared", "native_clear_fish_pond_v1", "contract"),
  gate(
    "harvest_crop",
    1,
    "run-stardew-native-local-player-harvest-crop-smoke.mjs",
    "crop_harvested",
    "native_harvest_crop_v1",
  ),
  gate(
    "refill_watering_can",
    1,
    "run-stardew-native-local-player-refill-watering-can-smoke.mjs",
    "watering_can_refilled",
    "native_refill_watering_can_v1",
  ),
  gate(
    "break_rock",
    1,
    "run-stardew-native-local-player-break-rock-source-smoke.mjs",
    "rock_source_broken",
    "native_break_rock_source_v1",
  ),
  gate(
    "clear_hoedirt",
    1,
    "run-stardew-native-local-player-clear-hoedirt-smoke.mjs",
    "hoedirt_cleared",
    "native_clear_hoedirt_v1",
  ),
  gate(
    "dig_artifact_spot",
    1,
    "run-stardew-native-local-player-dig-artifact-spot-smoke.mjs",
    "artifact_spot_dug",
    "native_dig_artifact_spot_v1",
  ),
  gate(
    "chop_tree",
    1,
    "run-stardew-native-local-player-chop-tree-source-smoke.mjs",
    "tree_source_chopped",
    "native_chop_tree_source_v1",
  ),
  gate(
    "place_wood_fence",
    1,
    "run-stardew-native-local-player-place-wood-fence-smoke.mjs",
    "wood_fence_placed",
    "native_place_wood_fence_v1",
  ),
  gate(
    "place_crab_pot",
    1,
    "run-stardew-native-local-player-place-crab-pot-smoke.mjs",
    "crab_pot_placed",
    "native_place_crab_pot_v1",
  ),
  gate(
    "bait_crab_pot",
    1,
    "run-stardew-native-local-player-bait-crab-pot-smoke.mjs",
    "crab_pot_baited",
    "native_bait_crab_pot_v1",
  ),
  // Pure embodied-actor mutations with no world precondition: Farmer.doEmote and
  // Farmer.faceDirection need no object, inventory slot or prior navigation, so
  // both share one runner and one fixture scenario. They are live_verified rather
  // than published (see design/10 section 3.1.1): the live run exists, the
  // independent publication review does not yet.
  gate(
    "express_emote",
    1,
    "run-stardew-native-local-player-expression-smoke.mjs",
    "emote_started",
    "native_express_emote_v1",
  ),
  gate(
    "face_direction",
    1,
    "run-stardew-native-local-player-expression-smoke.mjs",
    "actor_facing_matches",
    "native_express_emote_v1",
  ),
  // Promoted to live_verified: a real target-version live run produced a native
  // receipt and action-specific postcondition, but no independent publication
  // review has happened yet (design/10 3.1.1).
  //
  // `pet_animal` earns the shared-world rung: the +12 friendship is gated on the
  // single per-pet `grantedFriendshipForPet` flag, so a second farmer's pet in the
  // same day grants 0. Verified in the real Host-LAN + AI-Farmhand topology
  // (pet_completed, friendship 0->12, day_recorded, friendship_callback).
  gate(
    "pet_animal",
    1,
    "run-stardew-native-local-player-pet-animal-smoke.mjs",
    "pet_completed",
    "native_pet_animal_v1",
  ),
  // Two native branches, so the descriptor names the one the live run proved:
  // the quest-delivery branch is checked first and short-circuits the gift path.
  gate(
    "interact_npc_with_item",
    1,
    "run-stardew-native-local-player-interact-npc-with-item-smoke.mjs",
    "quest_item_delivered",
    "native_interact_npc_with_item_v1",
  ),
  // The cross-day lifecycle. Its fixture scenario is the ordinary move-only
  // world: the action owns its own route to the actor's bed and its own native
  // sleep-answer/observation, so there is no precondition to provision. It earns
  // the shared-world rung: startSleep forks on Game1.IsMultiplayer, so a
  // single-player pass cannot stand in for the co-op ready barrier.
  gate("sleep", 1, "run-stardew-native-local-player-advance-day-smoke.mjs", "day_advanced"),
  gate(
    "npc_relationship",
    1,
    "run-stardew-native-local-player-npc-relationship-smoke.mjs",
    "npc_relationship_inspected",
    "native_npc_relationship_v1",
  ),
  gate(
    "water_pet_bowl",
    1,
    "run-stardew-native-local-player-water-pet-bowl-smoke.mjs",
    "pet_bowl_watered",
    "native_water_pet_bowl_v1",
  ),
  gate(
    "water_slime_hutch_trough",
    1,
    "run-stardew-native-local-player-water-slime-hutch-trough-smoke.mjs",
    "slime_hutch_trough_watered",
    "native_water_slime_hutch_trough_v1",
  ),
  gate(
    "chest_store",
    1,
    "run-stardew-native-local-player-chest-store-smoke.mjs",
    "chest_stored",
    "native_chest_store_v1",
  ),
  gate(
    "chest_retrieve",
    1,
    "run-stardew-native-local-player-chest-retrieve-smoke.mjs",
    "chest_retrieved",
    "native_chest_retrieve_v1",
  ),
  gate(
    "harvest_tree_moss",
    1,
    "run-stardew-native-local-player-harvest-tree-moss-smoke.mjs",
    "tree_moss_harvested",
    "native_harvest_tree_moss_v1",
  ),
  gate(
    "plant_sapling",
    1,
    "run-stardew-native-local-player-plant-sapling-smoke.mjs",
    "sapling_planted",
    "native_plant_sapling_v1",
  ),
  gate("cut_weeds", 1, "run-stardew-native-local-player-cut-weeds-smoke.mjs", "weeds_cut", "native_cut_weeds_v1"),
  gate(
    "craft_item",
    1,
    "run-stardew-native-local-player-craft-item-smoke.mjs",
    "crafted_item_created",
    "native_craft_item_v1",
  ),
  gate(
    "cook_recipe",
    1,
    "run-stardew-native-local-player-cook-recipe-smoke.mjs",
    "dish_cooked",
    "native_cook_recipe_v1",
  ),
  gate(
    "collect_crab_pot_output",
    1,
    "run-stardew-native-local-player-crab-pot-collect-smoke.mjs",
    "crab_pot_output_collected",
    "native_crab_pot_collect_v1",
  ),
  gate("ship_item", 1, "run-stardew-native-local-player-ship-item-smoke.mjs", "item_shipped", "native_ship_item_v1"),
  // Promoted to live_verified: a real target-version native-local run produced
  // `succeeded/minecart_ride_completed` on the recorded fixture scenario
  // (station Farm (2,9), network Default, destination Town). The run settles
  // the 700ms freezePause window rather than sampling once; publication review
  // is still owed (design/10 3.1.1).
  gate(
    "ride_minecart",
    1,
    "run-stardew-native-local-player-ride-minecart-smoke.mjs",
    "minecart_ride_completed",
    "native_ride_minecart_v1",
  ),
  // The bus is a typed transport action over the game's own ticket interaction,
  // not a fixture-authored warp: the runner proves the native terminal
  // (bus_arrived), the fare actually deducted, and the world moving the actor to
  // the desert. Live evidence: fixtures/stardew/RUNBOOK.md §35.
  gate("ride_bus", 1, "run-stardew-native-local-player-ride-bus-smoke.mjs", "bus_arrived", "native_ride_bus_v1"),
  // Promoted 2026-10-06 after their native-local live gates passed on a rebuilt fixture environment.
  gate(
    "withdraw_silo_hay",
    1,
    "run-stardew-native-local-player-withdraw-silo-hay-smoke.mjs",
    "silo_hay_taken",
    "native_withdraw_silo_hay_v1",
  ),
  gate(
    "use_obelisk",
    1,
    "run-stardew-native-local-player-use-obelisk-smoke.mjs",
    "obelisk_arrived",
    "native_use_obelisk_v1",
  ),

  // Buying is the transaction only; the action refuses if the owner is out of reach so a
  // walk failure can never be reported as a trade failure. The runner also proves the two
  // world facts a receipt cannot: the purse really paid, and the goods really arrived.
  // Live evidence: fixtures/stardew/RUNBOOK.md 37.
  gate(
    "shop_purchase",
    1,
    "run-stardew-native-local-player-shop-purchase-smoke.mjs",
    "item_purchased",
    "native_shop_purchase_v1",
  ),

  // The elevator's floor selection only exists inside MineElevatorMenu's click
  // handler, so it is its own action rather than an `enter_mine` argument (Lane L3
  // card 3.7: a level-taking enter_mine would bypass lowestLevelReached). The
  // contract proves the terminal, the world arriving on the requested LEVEL, the
  // floor-set projection following, and the door the refusal left open. Promoted
  // 2026-11-14 after a live slice passed every check, `afterStale` included.
  gate("toggle_animal_door", 1, null, "animal_door_toggled", "native_toggle_animal_door_v1", "contract"),
  gate(
    "select_mine_elevator_floor",
    1,
    "run-stardew-native-local-player-mine-elevator-smoke.mjs",
    "mine_elevator_floor_selected",
    "native_mine_elevator_v1",
  ),
  // Promoted to live_verified (2026-10-04): each of these produced a real
  // target-version native-local run with its own receipt and fresh postcondition
  // in the loop-closure wave. Publication review is a separate, optional marker
  // (architecture/game-action-model.md 'lifecycle 与发布终点'), so live_verified is
  // the release endpoint and these are now part of the published set.
  gate("cut_grass", 1, "run-stardew-native-local-player-cut-grass-smoke.mjs", "grass_cut", "native_cut_grass_v1"),
  gate("harvest_bush", 1, null, "bush_harvested", "native_harvest_bush_v1", "contract"),
  gate("harvest_fruit_tree", 1, null, "fruit_tree_harvested", "native_harvest_fruit_tree_v1", "contract"),
  gate("shake_tree", 1, null, "tree_shaken", "native_shake_tree_v1", "contract"),
  gate("take_pedestal_item", 1, null, "pedestal_item_taken", "native_take_pedestal_item_v1", "contract"),
  gate("toggle_fence_gate", 1, null, "fence_gate_toggled", "native_toggle_fence_gate_v1", "contract"),

  // World-object lane (2026-10-08): three actions on objects occupying world tiles.
  gate("clear_cask", 1, "run-stardew-native-local-player-clear-cask-smoke.mjs", "cask_cleared", "native_clear_cask_v1"),
  gate(
    "dress_mannequin",
    1,
    "run-stardew-native-local-player-dress-mannequin-smoke.mjs",
    "mannequin_dressed",
    "native_dress_mannequin_v1",
  ),
  gate(
    "set_sign_display",
    1,
    "run-stardew-native-local-player-set-sign-display-smoke.mjs",
    "sign_display_set",
    "native_set_sign_display_v1",
  ),
  gate(
    "deposit_silo_hay",
    1,
    "run-stardew-native-local-player-deposit-silo-hay-smoke.mjs",
    "silo_hay_deposited",
    "native_deposit_silo_hay_v1",
  ),
  gate(
    "toggle_tool_light",
    1,
    "run-stardew-native-local-player-toggle-tool-light-smoke.mjs",
    "tool_light_toggled",
    "native_toggle_tool_light_v1",
  ),
  gate("use_raft", 1, "run-stardew-native-local-player-use-raft-smoke.mjs", "raft_launched", "native_use_raft_v1"),
  gate("mount_transport", 1, null, "horse_mounted", "native_mount_transport_v1", "contract"),
  gate("enter_mine", 1, "run-stardew-native-local-player-enter-mine-smoke.mjs", "mine_entered", "native_enter_mine_v1"),
  // WIA §4.2: the two modal-handling primitives. Promoted to live_verified on owner ruling
  // (2026-10-06) after both crossed the live gate: a real native-local run each, with its own
  // receipt (RUNBOOK 32 dismiss-chain, 33 answer-question). They stay Experimental in name
  // nowhere — the reason the promotion matters is that WIA's whole design is interrupt ->
  // breakpoint -> self-healing continuation, and an Agent that cannot answer or dismiss a
  // modal is DEADLOCKED by any NPC conversation that interrupts its work. Each runner drives a
  // three-phase chain (interrupt, handle, resume), and the terminal below is the ACTION's
  // receipt, which is what the harness joins to the dispatch; the chain's own completion code
  // is the runner's verdict, not the action's terminal.
  gate(
    "dismiss_modal",
    1,
    "run-stardew-native-local-player-wia-modal-dismiss-chain-smoke.mjs",
    "modal_dismissed",
    "native_wia_modal_dismiss_chain_v1",
  ),
  gate(
    "answer_dialogue",
    1,
    "run-stardew-native-local-player-wia-answer-question-smoke.mjs",
    "answer_dialogue_answered",
    "native_wia_answer_question_v1",
  ),
  // The PLAIN multi-day world, not the composed play-session one: this gate dispatches `advance_day` itself, and
  // that action only works indoors - the plain world starts the actor at home in bed, while the play-session world
  // warps it to the farm crossroads. The name has to be one the Mod accepts, and it has to be the world the fixture
  // library arms for this action; two records for one fact is what the conformance check now refuses to reconcile.
  gate(
    "respond_level_up",
    1,
    "run-stardew-native-local-player-respond-level-up-smoke.mjs",
    "level_up_resolved",
    "native_multi_day_v1",
  ),
  // Promoted to live-verified on 2026-10-08 after their native-local gates passed.
  gate(
    "place_owned_object",
    1,
    "run-stardew-native-local-player-place-owned-object-smoke.mjs",
    "owned_object_placed",
    "native_world_object_v1",
  ),
  gate(
    "remove_placed_item",
    1,
    "run-stardew-native-local-player-remove-placed-item-smoke.mjs",
    "placed_item_removed",
    "native_world_object_v1",
  ),
  gate(
    "break_container",
    1,
    "run-stardew-native-local-player-break-container-source-smoke.mjs",
    "container_source_broken",
    "native_world_object_v1",
  ),
  gate("use_bomb", 1, "run-stardew-native-local-player-use-bomb-smoke.mjs", "bomb_detonated", "native_use_bomb_v1"),
  gate(
    "equip_wearable",
    1,
    "run-stardew-native-local-player-equip-wearable-smoke.mjs",
    "wearable_equipped",
    "native_equip_wearable_v1",
  ),
  gate(
    "unequip_wearable",
    1,
    "run-stardew-native-local-player-unequip-wearable-smoke.mjs",
    "wearable_unequipped",
    "native_unequip_wearable_v1",
  ),
  gate(
    "dismount_transport",
    1,
    "run-stardew-native-local-player-dismount-transport-smoke.mjs",
    "transport_dismounted",
    "native_dismount_transport_v1",
  ),
  gate(
    "use_warp_item",
    1,
    "run-stardew-native-local-player-use-warp-item-smoke.mjs",
    "warp_item_arrived",
    "native_use_warp_item_v1",
  ),
  gate("pan_ore", 1, "run-stardew-native-local-player-pan-ore-smoke.mjs", "ore_panned", "native_pan_ore_v1"),
  gate(
    "claim_mail_attachment",
    1,
    "run-stardew-native-local-player-claim-mail-attachment-smoke.mjs",
    "mail_claimed",
    "native_claim_mail_attachment_v1",
  ),
  // Promoted to live-verified after their native-local gates passed.
  gate(
    "build_farm_building",
    1,
    "run-stardew-native-local-player-build-farm-building-smoke.mjs",
    "farm_building_built",
    "native_build_farm_building_v1",
  ),
  gate(
    "name_entity",
    1,
    "run-stardew-native-local-player-name-entity-smoke.mjs",
    "entity_named",
    "native_name_entity_v1",
  ),
  gate("accept_daily_quest", 1, null, "daily_quest_accepted", "native_accept_daily_quest_v1", "contract"),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "accept_special_order",
    1,
    "run-stardew-native-local-player-accept-special-order-smoke.mjs",
    "special_order_accepted",
    "native_accept_special_order_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "claim_museum_reward",
    1,
    "run-stardew-native-local-player-claim-museum-reward-smoke.mjs",
    "museum_rewards_collected",
    "native_claim_museum_reward_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "redeem_prize_ticket",
    1,
    "run-stardew-native-local-player-prize-ticket-smoke.mjs",
    "prize_ticket_redeemed",
    "native_prize_ticket_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "tailor_clothing",
    1,
    "run-stardew-native-local-player-tailor-clothing-smoke.mjs",
    "clothing_tailored",
    "native_tailoring_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "dye_clothing_with_item",
    1,
    "run-stardew-native-local-player-dye-clothing-with-item-smoke.mjs",
    "clothing_dyed",
    "native_tailoring_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "color_placed_object",
    1,
    "run-stardew-native-local-player-color-placed-object-smoke.mjs",
    "placed_object_recolored",
    "native_color_placed_object_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "load_building_chest",
    1,
    "run-stardew-native-local-player-load-building-chest-smoke.mjs",
    "building_chest_loaded",
    "native_building_chest_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "collect_building_chest_output",
    1,
    "run-stardew-native-local-player-collect-building-chest-output-smoke.mjs",
    "building_chest_output_collected",
    "native_building_chest_v1",
  ),
  // Promoted to live-verified: its native-local gate passed and its receipt is a real world change.
  gate(
    "send_multiplayer_chat",
    1,
    "run-stardew-native-local-player-send-multiplayer-chat-smoke.mjs",
    "chat_message_sent",
    "native_farmhand_chat_v1",
  ),
  gate(
    "talk_to_npc",
    1,
    "run-stardew-native-local-player-talk-to-npc-smoke.mjs",
    "talk_to_npc_talked",
    "native_talk_to_npc_v1",
  ),
  gate(
    "use_mine_ladder",
    1,
    "run-stardew-native-local-player-use-mine-ladder-smoke.mjs",
    "mine_left",
    "native_mine_use_ladder_exit_v1",
  ),
  gate(
    "move_placed_furniture",
    1,
    "run-stardew-native-local-player-move-placed-furniture-smoke.mjs",
    "placed_furniture_picked_up",
  ),
  // PUBLISHED, and the live run is still owed (`published` on this ladder is the rung an action
  // sits on when it is on the agent surface but no run has proven it; `live_verified` is the run
  // that passed). Its runner is the gate that will prove three facts from the ENGINE's own objects
  // rather than from the receipt's word:
  //
  //   1. the cast tile came from `waterTargets`, the engine's `canFishHere` + `isTileFishable`
  //      answer, addressed by the id the handler recomputes for that tile before it casts;
  //   2. the catch was CREDITED by the engine's win path - `pullFishFromWater` ->
  //      `playerCaughtFishEndFunction` -> `farmer.fishCaught`, then `doneHoldingFish` handing the
  //      fish to the pack - so a receipt that narrates a catch cannot pass on its own;
  //   3. the cast COST what a cast costs, from the engine's own mutations: bait out of the rod,
  //      stamina off the bar, and the rod's own durability answer.
  //
  // Its fixture world (`native_fish_here_v1`) arms exactly that Given and casts nothing: a rod
  // that takes bait with bait in it, the morning's stamina, and the actor beside castable water.
  gate("fish_here", 1, "run-stardew-native-local-player-fish-here-smoke.mjs", "fish_caught", "native_fish_here_v1"),
  gate(
    "break_resource_clump",
    1,
    "run-stardew-native-local-player-break-resource-clump-smoke.mjs",
    "clump_broken",
    "native_clear_debris_resource_clump_v1",
  ),
  gate(
    "rotate_furniture",
    1,
    "run-stardew-native-local-player-rotate-furniture-smoke.mjs",
    "furniture_rotated",
    "native_rotate_furniture_v1",
  ),
  gate(
    "remove_fence",
    1,
    "run-stardew-native-local-player-remove-fence-smoke.mjs",
    "fence_removed",
    "native_remove_fence_v1",
  ),
  gate("open_geode", 1, "run-stardew-native-local-player-open-geode-smoke.mjs", "geode_opened", "native_open_geode_v1"),
  gate(
    "sweep_scythe",
    1,
    "run-stardew-native-local-player-sweep-scythe-smoke.mjs",
    "scythe_sweep_cut",
    "native_cut_weeds_v1",
  ),
  gate(
    "offer_gift_to_player",
    1,
    "run-stardew-native-local-player-gift-smoke.mjs",
    "gift_accepted_by_recipient_record",
    "native_paired_companion_v1",
  ),
]);

/**
 * Experimental-action native-local runner map. These actions are registered in
 * the Mod catalog as `FarmhandActionLifecycle.Experimental` and are therefore
 * deliberately absent from `STARDEW_PUBLISHED_ACTION_GATES`, which by contract
 * is exactly the published action set. This map exists only so the disposable
 * native-local launcher can resolve an experimental action's shared-harness
 * runner; it grants no capability, changes no lifecycle, and is not a
 * publication or success claim. Only experimental actions that actually have a
 * native-local smoke runner appear here.
 */
export const STARDEW_EXPERIMENTAL_ACTION_RUNNERS = Object.freeze({
  // Experimental until their live gates pass (moved out of the published table,
  // which the promotion gate correctly refuses for a non-published action).
  // The loop-closure pilot: cut grass tufts (TerrainFeature Grass) through the
  // native scythe seam. Registered as Experimental in the Mod catalog until its
  // live gate passes; the runner is the scythe-family contract shape.
  // Promoted actions (clear_debris, npc_relationship, water_pet_bowl,
  // water_slime_hutch_trough, chest_store, chest_retrieve, chop_tree,
  // plant_sapling, cut_weeds, craft_item, cook_recipe,
  // collect_crab_pot_output, ship_item) are live_verified and now appear in
  // STARDEW_PUBLISHED_ACTION_GATES with their runner and terminal.
  // Same container store/take capability over the built-in kitchen fridge. The
  // fridge IS a Chest and advertises through the same chest targets, so the
  // runner is identical; only the fixture scenario (kitchen instead of a placed
  // chest) and the resulting evidence identity differ.
  // The posture pair's live gate, in the only world that has a seat: her own farmhouse. Registered as Experimental in the
  // Mod catalog, so the runner lives here rather than in the published table (the promotion gate refuses a live-gate row
  // for a non-published action). One run covers both: a seat she sits in, then the stand that gives the body back.
  // The gesture that lifts a held object: same ordinary world, one action, no argument, and a fixture-held hand.

  // THE FOURTH POSTURE PRIMITIVE, and the only one whose world has two players: `accompany_player` asks her to walk to
  // ANOTHER farmer's tile, so `--fixture-topology paired` is what makes its gate mean anything (in a one-player world the
  // Mod answers `accompany_player_no_farmer_at_tile`, correctly, and proves nothing about following anyone). Registered
  // here rather than in the published table because the action is still Experimental.

  // THE FOURTH POSTURE PRIMITIVE, and the only one whose world has two players: `accompany_player` asks her to walk to
  // ANOTHER farmer's tile, so `--fixture-topology paired` is what makes its gate mean anything (in a one-player world the
  // Mod answers `accompany_player_no_farmer_at_tile`, correctly, and proves nothing about following anyone). Registered
  // here rather than in the published table because the action is still Experimental.

  fridge_store: "run-stardew-native-local-player-chest-store-smoke.mjs",

  // THE OFFER IS THE SENDER'S HALF OF A TWO-SIDED ACT. `offer_gift_to_player` asks a teammate to accept an item, and
  // only the recipient's answer in `PendingProposalDialog` moves the team's proposal to accepted or declined, so this
  // runner asserts the shapes the sender can be held to: the offer reached the team carrying the item the request
  // named, and an unanswered offer settles as `gift_unanswered` with `result=pending` rather than as a gift delivered.
  // ITS ACCEPTANCE TERMINAL IS DECLARED IN `STARDEW_RECIPIENT_AUTHORITY_TERMINALS` below, because the sender cannot spell
  // it: the engine deletes the proposal the moment the recipient decides, so the run reads the recipient's own record.

  fridge_retrieve: "run-stardew-native-local-player-chest-retrieve-smoke.mjs",
  // Same ship_item capability over IslandWest's island bin. The runner is
  // identical because the action advertises through the same shippingBinTargets
  // channel; only the fixture scenario (island house upgraded) differs.
  ship_item_island: "run-stardew-native-local-player-ship-item-smoke.mjs",
  // Lane G recovery-chain harness: drives breakpoint rejected -> equip recovery
  // -> retry succeeded within one native-local session over the till_soil
  // fixture. Not a new action; it grants no capability.
  tool_recovery_chain: "run-stardew-native-local-player-tool-recovery-chain-smoke.mjs",
  // Body-ownership live gate: observes the in-flight owner facts on a real snapshot and proves the supersede
  // the remedy guidance promises. Not a new action; it grants no capability.
  body_owner_hold: "run-stardew-native-local-player-body-owner-hold-smoke.mjs",

  // Lane G resource-depletion recovery-chain harness: drives breakpoint
  // rejected/watering_can_empty -> refill_watering_can recovery -> water_crop
  // retry succeeded on the same target within one native-local session over the
  // empty-can fixture. Not a new action; it grants no capability.
  water_crop_resource_recovery_chain: "run-stardew-native-local-player-water-crop-resource-recovery-chain-smoke.mjs",
  // Lane G container-full recovery-chain harness: drives breakpoint
  // rejected/inventory_full -> chest_store recovery -> harvest_crop retry
  // succeeded on the same target within one native-local session over the
  // full-backpack fixture. Not a new action; it grants no capability.
  harvest_inventory_full_recovery_chain:
    "run-stardew-native-local-player-harvest-inventory-full-recovery-chain-smoke.mjs",
  // Lane G low-stamina recovery-chain harness: the fixture sets stamina low and the
  // chain reads the drop from the first till receipt, eats, then tills again. Low
  // stamina is a fact, not a reasonCode, so this chain is fact-triggered. Not a new
  // action; it grants no capability.
  stamina_recovery_chain: "run-stardew-native-local-player-stamina-recovery-chain-smoke.mjs",
  // Lane G partial-completion recovery-chain harness: the fixture fills the
  // backpack with 998 Bait beside two Bug Meat, so the native Bait recipe (one Bug
  // Meat -> five Bait, max stack 999) can only retain one and must drop four. The
  // chain reads the honest `partially_succeeded/crafted_item_created` receipt,
  // stores the retained stack so the native debris homing can deliver the dropped
  // remainder, then re-crafts the SAME recipe to a full success. Not a new action;
  // it grants no capability.
  craft_partial_recovery_chain: "run-stardew-native-local-player-craft-partial-recovery-chain-smoke.mjs",
  // Tool-family approach harness (design 5.2). `chop_tree_source` is a published
  // action whose gate runner proves the in-range chop; this harness proves the
  // OTHER half of the same contract -- that a request from outside the native
  // interaction radius is admitted with an approach leg, announces
  // `tool_approach_completed`, and still reaches the same terminal. The action and
  // the fixture scenario are both unchanged; the runner drives the published
  // action from farther away. Not a new action; it grants no capability.
  chop_tree_approach: "run-stardew-native-local-player-chop-tree-approach-smoke.mjs",
  // The widening contract: a Warp Action present in the LIVE map layer but absent from the
  // cached doors table. Experimental until its live gate passes.
  enter_exit_warp_action: "run-stardew-native-local-player-enter-exit-warp-action-smoke.mjs",
  // Picking an already-placed piece of furniture up, through the game's own
  // `GameLocation.removeQueuedFurniture`. EXPERIMENTAL because the Mod catalog registers it on that
  // rung: the descriptor table is the published set, and this runner is what its live gate will
  // resolve. The fixture world is the ordinary one - the piece is the game's own starter furniture,
  // not something the fixture placed.
  // The turn is the piece's own `Furniture.rotate`, and a piece whose data allows fewer than two
  // rotations is refused by name rather than turned into a silent no-op.
  // The fence's own `performToolAction` returns false on every branch, so success can only be the
  // fence GONE from the location's objects plus the drops it produced.
  // `talk_to_npc` owes a SHARED-WORLD live run, not another native-local one: the multiplayer
  // sensitivity register derives its native seam (`NPC.checkAction`) as mp-semantic, because the
  // conversation branch is gated on `who.IsLocalPlayer` and the same method's pause differs under
  // `Game1.IsMultiplayer`. `STARDEW_SHARED_WORLD_ACTION_SCENARIOS` below names the HostAutomation
  // Given that run is armed from; this map stays the native-local runner resolution.

  // Reads what the Mod REPORTS about the conversation (the enquiry-and-hold chain stays with talk_to_npc).
  dialogue_stream: "run-stardew-native-local-player-dialogue-stream-smoke.mjs",

  // Move-stall probe: drives the SAME published move_to_tile action over a fixture
  // that stands a native blocker (Pet or parked Horse) on the route, measuring
  // whether the native pushing/pass-through mechanisms resolve the block before
  // the 5000ms path-cancel (design 5.3 observation). Not a new action; it grants
  // no capability. Two harness labels select the blocker kind.
  move_stall_probe_pet: "run-stardew-native-local-player-move-stall-probe-smoke.mjs",
  move_stall_probe_npc: "run-stardew-native-local-player-move-stall-probe-smoke.mjs",
  // Move-ladder probe: drives the SAME published move_to_tile action over a
  // fixture that warps the actor to a plainly-open Farm tile, sends a short
  // ladder of same-map Farm->Farm targets, and records each receipt WITH the
  // Mod's own target_walkable/target_standable/blocked_by/approaches facts, so
  // the Farm's walkability/reachability boundary is measured rather than
  // assumed. Not a new action; it grants no capability.
  move_ladder: "run-stardew-native-local-player-move-ladder-smoke.mjs",
  // The multi-day crossing harness: drives the published advance_day N times over a Given
  // whose FIRST rollover raises the morning-after ShippingMenu, and clears it with the
  // product's own dismiss_modal while the night is still in flight (the menu is pushed
  // before DayStarted, so it can never be handled after the terminal). Not a new action;
  // it grants no capability.
  multi_day: "run-stardew-native-local-player-multi-day-smoke.mjs",
  // `respond_level_up`'s MILESTONE half: the same action over the branch world (the milestone skill left below 10 with
  // its level-5 profession unchosen), which is the only world where `branch_a`/`branch_b` are live choices. An action
  // key of its own because the fixture selects its world by action - and EXPERIMENTAL because the branch is a proof of
  // the published action, not a second published action.
  respond_level_up_branch: "run-stardew-native-local-player-respond-level-up-branch-smoke.mjs",
  // The transient body hold, live: it starts the till-soil contract and sends a follow-up while that action is in
  // flight - the shape that used to be refused to the agent instead of being absorbed and recorded as `held_ms`.
  hold_absorption: "run-stardew-native-local-player-hold-absorption-smoke.mjs",
  // The two "put one carried item INTO a placed thing" actions. Each is registered `Experimental` in the Mod catalog -
  // the container was the missing Given until the fixture could stand an EMPTY fish tank and an EMPTY pedestal - so
  // their gates resolve here and not from `STARDEW_PUBLISHED_ACTION_GATES`, which by contract is the published set. A
  // runner is neither a capability grant nor a success claim: both actions stay `experimental` until a live run returns
  // `fish_tank_item_deposited` / `pedestal_item_placed`. Until this entry existed the coverage gate reported both as
  // `action_without_a_live_gate`, and the route resolver refused them with `stardew_action_gate_route_absent`.
  put_item_in_fish_tank: "run-stardew-native-local-player-put-item-in-fish-tank-smoke.mjs",
  place_item_on_pedestal: "run-stardew-native-local-player-place-item-on-pedestal-smoke.mjs",
  // `use_bomb` is registered `Experimental` in the Mod catalog (`FarmhandActionDefinitions.cs:1025`), so its gate
  // resolves here rather than from the published table: a `gate()` row requires an action the catalog already calls
  // live_verified or published, and `check-stardew-action-promotion` refuses the descriptor by name
  // (`gate_descriptor_not_published`) until the live run detonates one. The runner lights a real fuse and asserts
  // `bomb_detonated` with all nine `BombBlastPolicy.Settle` keys; the descriptor row lands with the promotion commit.
  // WIA world-interruption live proofs (world-interruption-arbitration.md
  // §4.1 ② / §4.3): drive the SAME published move_to_tile action over fixtures
  // that stage a world-change mid-move, measuring that the running body loop
  // classifies it as invalidated/pass_out (body facts) or
  // invalidated/modal_interrupted (intent breakpoint) instead of an opaque
  // action fault. Not a new action; they grant no capability.
  wia_pass_out: "run-stardew-native-local-player-wia-passout-smoke.mjs",
  wia_modal_interrupt: "run-stardew-native-local-player-wia-modal-interrupt-smoke.mjs",
  // WIA §4.2 full modal-handling chain: interrupt -> dismiss (Modal admission
  // half-loop) -> same-intent resume, the 全链路闭环 evidence.
  wia_modal_dismiss_chain: "run-stardew-native-local-player-wia-modal-dismiss-chain-smoke.mjs",
  // WIA §4.2 answer_dialogue live proof: move interrupted by a native question
  // modal, answered with the native answerDialogue seam.
  wia_answer_question: "run-stardew-native-local-player-wia-answer-question-smoke.mjs",
  wia_eat_interrupt: "run-stardew-native-local-player-wia-eat-interrupt-smoke.mjs",
  // The other three WIA slots: each holds a body-holding execution whose
  // interruption is measured while that slot is live (the tool-approach leg,
  // the asynchronous animal-product animation, and the magnetic pickup window).
  wia_tool_approach_interrupt: "run-stardew-native-local-player-wia-tool-approach-smoke.mjs",
  wia_animal_product_interrupt: "run-stardew-native-local-player-wia-animal-product-smoke.mjs",
  wia_item_pickup_interrupt: "run-stardew-native-local-player-wia-item-pickup-smoke.mjs",
  // Item/tile lane (2026-10-07): three Experimental registrations, each shipping with its own
  // shared-harness runner and its own fixture scenario. A runner is neither a capability grant
  // nor a success claim: each still owes its own native-local live gate, and promotion moves it
  // into STARDEW_PUBLISHED_ACTION_GATES and out of this map.
  // ride_bus was listed here as well until it was promoted; the entry is removed because a key
  // present in BOTH this map and STARDEW_PUBLISHED_ACTION_GATES makes
  // resolve-stardew-action-gate-runner.test.mjs fail ('ride_bus must not enter the published
  // gate list') while check-stardew-action-promotion.mjs stays green. Promotion is therefore
  // three edits, not one: the gate list, this map, and the descriptor test's two frozen lists.
  // The fixture already puts the actor beside the shop owner inside trading hours, so
  // the runner's contract is the purchase itself.
  // Loop-closure wave (2026-10-04): the 14 lane actions are Experimental until
  // each earns its live gate; every runner is the dedicated smoke runner in tools/.
  // probe: directly reads the scene observation (observe_scene) and prints every affordance's reachability.
  scene_reachable_probe: "run-stardew-native-local-player-scene-reachable-probe-smoke.mjs",
  // `pet_farm_animal` is registered Experimental in the Mod catalog and has a native-local slice: one coop animal petted
  // through `FarmAnimal.pet`, the +15 friendship and the `wasPet` marker read straight from the engine, and a second
  // attempt on the same animal refused by name. The fixture supplies one coop and one animal; the pet is production's.
  // `break_resource_clump` is registered Experimental in the Mod catalog and has a native-local
  // slice: one ResourceClump cleared through `ResourceClump.performToolAction`, with the tool
  // selected from the CLUMP's own switch and restored afterwards. Its Given is the clump world
  // the `clear_debris` fixture already owns, so this entry adds a route, not a capability.
  // `open_geode` is registered Experimental in the Mod catalog and has a native-local slice: one
  // geode cracked at Clint's own counter through `GeodeMenu`'s own click, animation and delivery,
  // with the menu closed before the receipt is written. The fixture supplies the geode and the
  // exit that leads to the shop; reaching the counter and the crack are production actions.
  // The SAME published shop_purchase action over the fixture's blacksmith counter: the tool-upgrade entry, whose goods
  // never enter the pack - the engine records the upgrade in `Farmer.toolBeingUpgraded` and discards the entry it
  // charged for (`Tool.cs:875-895`, `ShopMenu.cs:1369-1378`). One runner, two worlds, because no single world stands in
  // two shops; the published gate above keeps its own terminal and its own scenario.
  shop_purchase_tool_upgrade: "run-stardew-native-local-player-shop-purchase-smoke.mjs",

  // FIVE LANES THAT HAD A RUNNER AND NO ROW, each keeping its own WORLD.
  //
  // A published table row is one per ACTION, so an action that grew a second native branch - `chop_tree`'s felled stump
  // (`396ae7ad9`) and its growing sapling (`56efa7f38`), `harvest_crop`'s scythe path (`a26ba0ccc`), `enter_mine`'s
  // in-shaft ladder (`3952c0bc4`) - or a second engine seam (`pet_animal`'s `kind`, `d91651416`) cannot name a second
  // runner there. Each of those lanes already had its runner; what none of them had was anything a path from an action
  // could be resolved THROUGH, and the ladder's first L3 run (2026-12-10, `ca54b6931`) reported these five by name as
  // `b:unreachable_runner`. The KEYS below are the lane keys the fixture library itself declares (`fixtureActions` /
  // `fixtureScenario` select `native_chop_stump_v1`, `native_clear_tree_sapling_v1`, `native_scythe_crop_v1`,
  // `native_pet_farm_animal_v1` and `native_mine_enter_ladder_v1` for exactly these names), which is why they belong here
  // rather than in the published table: a key neither map carries arms a world no run can enter - the runner exists, the
  // Mod builds the Given, and nothing binds the two. `scythe_crop`'s lane is named for the RUN (the Scythe-method crop
  // world it stages) and drives the merged `harvest_crop` id, exactly as `ship_item_island` drives `ship_item`; no entry
  // below is a catalog registration and none grants a capability.
  chop_tree_stump: "run-stardew-native-local-player-chop-stump-smoke.mjs",
  chop_tree_sapling: "run-stardew-native-local-player-clear-tree-sapling-smoke.mjs",
  scythe_crop: "run-stardew-native-local-player-scythe-crop-smoke.mjs",
  pet_farm_animal: "run-stardew-native-local-player-pet-farm-animal-smoke.mjs",
  enter_mine_descent: "run-stardew-native-local-player-enter-mine-descent-smoke.mjs",
});

/**
 * The DECLARED acceptance terminal of an action whose success is minted by the OTHER party.
 *
 * `promote-stardew-action.mjs` resolves a terminal from the recorded receipt corpus or, failing that, from the single
 * `reasonCode:` literal in the runner source. Neither can answer for `offer_gift_to_player`: the engine removes the
 * team's proposal the moment the RECIPIENT decides, so the sender only ever observes `present/None` or `absent`, and its
 * runner necessarily names several words. The owner ruled (this run) that the recipient's own record is the authority for
 * acceptance, so the terminal is a DECLARED fact - the same kind every published gate row already declares - rather than
 * something inferred from a sender's evidence it cannot have.
 */
export const STARDEW_RECIPIENT_AUTHORITY_TERMINALS = Object.freeze({
  // The Host player's own channel answered (`answered_yes`) while the offer was in flight; the gate reads that record
  // from `--host-player-script-records` and reports this word only when it is there.
  offer_gift_to_player: Object.freeze({
    reasonCode: "gift_accepted_by_recipient_record",
    authority: "recipient_record",
  }),
});

/**
 * The HostAutomation fixture scenario each SHARED-WORLD gate must arm, keyed by action.
 *
 * `STARDEW_EXPERIMENTAL_ACTION_RUNNERS` maps an experimental action to its native-local
 * shared-harness runner; it cannot carry this second fact, because a runner is
 * topology-neutral while the Host fixture scenario is not. This map is the one authored
 * record the multiplayer gate entry resolves its plan from, so the scenario is never
 * spelled twice inside `tools/run-stardew-multiplayer-gate.mjs`.
 *
 * `send_multiplayer_chat` is PUBLISHED and its descriptor in
 * `STARDEW_PUBLISHED_ACTION_GATES` already names the same scenario; that gate list is frozen
 * by `stardew-action-gate-descriptors.test.mjs`, so this map is the resolution input for the
 * multiplayer entry rather than a second authority over the published descriptor.
 *
 * It grants no capability, changes no lifecycle, and publishes no decision.
 */
export const STARDEW_SHARED_WORLD_ACTION_SCENARIOS = Object.freeze({
  send_multiplayer_chat: "native_farmhand_chat_v1",
  talk_to_npc: "native_farmhand_talk_to_npc_v1",
  // The paired world puts the Host player and the companion on one farm: exactly the two bodies `accompany_player`
  // needs, and the reason its gate cannot run on a native-local fixture.
  accompany_player: "native_paired_companion_v1",
});

/**
 * One gate row.
 *
 * `gateRoute` is where the action's live gate LIVES, and it is the fact that lets a runner be retired:
 *
 *   "runner"    (the default) `tools/<runner>` is the gate. The row names the file, so the file is the gate.
 *   "contract"  `contracts/smoke/<actionId>.json` is the gate, run by `tools/run-native-action-slice.mjs`. A contract
 *               row names NO runner: it states in JSON what the action must do, which is a fact that survives the
 *               runner that first proved it.
 *
 * A row that names neither is refused here, at import, rather than by a reader that could not tell "no gate" from
 * "gate not found". Resolution lives in `tools/lib/stardew-action-gate-route.mjs` and nowhere else.
 */
function gate(actionId, identityVersion, runner, terminalReasonCode, fixtureScenario = null, gateRoute = "runner") {
  const declared = gateRoute === "contract" ? null : runner;
  if (gateRoute !== "runner" && gateRoute !== "contract")
    throw new Error(`stardew_gate_row_route_unknown:${actionId}:${String(gateRoute)}`);
  if (gateRoute === "contract" && runner !== null)
    throw new Error(`stardew_gate_row_contract_row_names_a_runner:${actionId}:${runner}`);
  if (declared !== null && typeof declared !== "string") throw new Error(`stardew_gate_row_runner_missing:${actionId}`);
  return Object.freeze({ actionId, identityVersion, runner: declared, terminalReasonCode, fixtureScenario, gateRoute });
}
