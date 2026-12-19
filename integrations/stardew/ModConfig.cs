namespace GameBuddy.Stardew;

/// <summary>
/// Local-only pipe is opt-in and authenticated; no defaults expose a bridge.
/// A record so the scope persist below can rebuild it with <c>with { … }</c> instead of
/// listing its fields by hand: SMAPI's <c>WriteConfig</c> replaces config.json whole, so
/// a hand-written rebuild silently resets every field it forgets.
/// </summary>
public sealed record ModConfig
{
    public bool EnableLocalBridge { get; init; }
    public string PipeName { get; init; } = "gamebuddy-stardew";
    public string BridgeToken { get; init; } = string.Empty;
    public string SaveId { get; init; } = string.Empty;
    public string WorldId { get; init; } = string.Empty;
    public string PlayerId { get; init; } = string.Empty;
    public string CompanionId { get; init; } = string.Empty;
    public string InviteKey { get; init; } = "F8";

    /// <summary>
    /// Presentation mode for the companion game window. The Host writes the player's own choice here
    /// (`contracts/stardew-player-window-modes.v1.json`: "background" - hidden, muted, no GPU render,
    /// the product default - or "visible", present without stealing focus), and a live-run harness may
    /// override it with `GAMEBUDDY_WINDOW_MODE` (`contracts/live-run-window-modes.v1.json`, which also has
    /// "foreground" and "minimized"). An unrecognised value is normalised to "visible".
    /// </summary>
    public string WindowMode { get; init; } = "visible";

    /// <summary>
    /// Optional BCP-47 companion presentation locale from the frontend-set
    /// language preference. When present it is the single locale contract for
    /// companion text presentation and Agent session language; when absent the
    /// Mod falls back to the live game locale. Empty string means unset.
    /// </summary>
    public string PresentationLocale { get; init; } = string.Empty;

    /// <summary>
    /// Disposable one-process harness for the existing shared action runtime.
    /// It binds only the current native local Player and must never start a
    /// LAN server, Farmhand provisioner, or second process.
    /// </summary>
    public NativeLocalPlayerFixtureConfig? NativeLocalPlayerFixture { get; init; }


    /// <summary>
    /// Opt-in diagnostic only: connect from an independent client to a LAN host,
    /// report the native available-Farmhand list, then disconnect without selecting one.
    /// </summary>
    public FarmhandProvisioningProbeConfig? FarmhandProvisioningProbe { get; init; }

    /// <summary>
    /// Opt-in, evidence-only M2 sleep-modal probe (design/tasks/active/
    /// loop-m2-cross-day-seam-decision.md §11.2). Never part of a user profile.
    /// </summary>
    public SleepModalProbeConfig? SleepModalProbe { get; init; }

    /// <summary>
    /// Opt-in, evidence-only cross-day lifecycle
    /// (<c>single_player_sleep_and_advance_day</c> and the multiplayer
    /// ready-barrier variants). Not a wire action and never part of a user profile.
    /// </summary>
    public SleepAndAdvanceDayLifecycleConfig? SleepLifecycle { get; init; }

    /// <summary>
    /// Farmers that must be online before a dispatched <c>advance_day</c> wire
    /// action may start a night. Default 1 is the honest single-player minimum; a
    /// co-op profile declares 2 so a night cannot start while the other player is
    /// still connecting.
    ///
    /// Deliberately separate from <see cref="SleepLifecycle"/>: that one arms the
    /// evidence-file lifecycle, and arming both would make the file lane own the
    /// actor while the dispatched action bounces off <c>body_owned</c>.
    /// </summary>
    public int AdvanceDayMinimumOnlineFarmers { get; init; } = 1;

    /// <summary>Formal host-side attachment authority. Disabled unless explicitly configured.</summary>
    public HostFarmhandProvisioningConfig? HostFarmhandProvisioning { get; init; }

    /// <summary>Opt-in test fixture: load a dedicated save through the native game API without UI input.</summary>
    public HostAutomationConfig? HostAutomation { get; init; }

    /// <summary>
    /// Formal Player Host native world creation. The private bootstrap composer
    /// stages this in the Player Host profile's config.json; at the main menu the
    /// Mod drives the game's own new-game entry exactly once and observes the
    /// physical slot basename the game assigned. It is a production config,
    /// deliberately decoupled from every fixture-only save-name gate.
    /// </summary>
    public WorldCreationConfig? WorldCreation { get; init; }

    /// <summary>Formal AI-client provisioning adapter. It reads only a signed manifest.</summary>
    public FarmhandProvisionerConfig? FarmhandProvisioner { get; init; }

    /// <summary>
    /// Versioned deny-by-exception policy. Every action the Mod catalog marks
    /// published or live-verified is consented by default; these fields only
    /// remove actions or whole families from the Agent-visible capability
    /// surface. <see cref="ExperimentalActions"/> is a separate test-only opt-in.
    /// </summary>
    public List<string> DeniedActions { get; init; } = new();
    public List<string> DeniedActionFamilies { get; init; } = new();

    /// <summary>
    /// Test-only actions. These never enter the default Agent surface; the
    /// fixture harness arms them so a not-yet-live-proven action can still earn
    /// its live evidence. It only opts a registration in, so it can never grant
    /// an action the registry does not define.
    /// </summary>
    public List<string> ExperimentalActions { get; init; } = new();

    /// <summary>
    /// The Agent-visible action set, derived from the Mod's own registration
    /// catalog rather than a second hand-written list. Default consent is
    /// deny-by-exception: every registration whose lifecycle is published or
    /// live-verified is on, and <see cref="DeniedActions"/> /
    /// <see cref="DeniedActionFamilies"/> are the only things that remove an
    /// action again. <see cref="ExperimentalActions"/> is a test-only opt-in and
    /// never contributes to the player-facing default.
    /// </summary>
    internal IReadOnlySet<string> EnabledActionSet => ActionPolicyEngine.ComputeEnabledActions(this.ActionPolicyOptions);

    internal ActionPolicyOptions ActionPolicyOptions => new(
        DeniedActions: this.DeniedActions,
        DeniedActionFamilies: this.DeniedActionFamilies,
        ExperimentalActions: this.ExperimentalActions);

    internal bool HasValidActionPolicy => ActionPolicyEngine.ValidateActionPolicy(this.ActionPolicyOptions);

    internal bool HasValidLocalBridgeConfiguration => EnableLocalBridge
        && BridgeProtocol.IsOpaqueId(PipeName)
        && BridgeToken.Length is >= 16 and <= 256
        && new BridgeScope("stardew", SaveId, WorldId, PlayerId, CompanionId).IsValid;

    /// <summary>
    /// The config the Mod writes back after it observes a live scope, as a copy with only
    /// the scope replaced. That matters because <c>Helper.WriteConfig</c> replaces
    /// config.json whole: a rebuild that listed fields by hand would reset every field it
    /// did not remember, so the copy form is the one that keeps a field added later.
    /// </summary>
    internal ModConfig WithVerifiedScope(string saveId, string worldId, string playerId, NativeLocalPlayerFixtureConfig? nativeLocalPlayerFixture) =>
        this with
        {
            SaveId = saveId,
            WorldId = worldId,
            PlayerId = playerId,
            NativeLocalPlayerFixture = nativeLocalPlayerFixture,
        };

}

public sealed record NativeLocalPlayerFixtureConfig
{
    public bool Enable { get; init; }
    /// <summary>Logical name returned after target-version native load.</summary>
    public string LogicalSaveName { get; init; } = string.Empty;
    /// <summary>Exact observed target-version physical slot basename passed to SaveGame.Load.</summary>
    public string ObservedSaveSlot { get; init; } = string.Empty;
    public int TimeoutSeconds { get; init; } = 90;
    /// <summary>Bounded pre-attachment native fixture setup; empty for move-only.</summary>
    public string FixtureScenario { get; init; } = string.Empty;

    /// <summary>
    /// Optional qualified item id (for example <c>(O)72</c>) that the fixture puts IN THE ACTOR'S HAND, and selects,
    /// once the scenario's own Given exists. It is the one hand a scenario could not previously declare: every other
    /// item-in-hand Given is hardcoded per scenario (<c>(O)388</c> with a Sign, <c>(H)0</c> with a Mannequin) and the
    /// pet scenario cleared the selected slot outright, so the world <c>Pet.checkAction</c>'s fall-through needs - an
    /// ordinary item held while the pet is stroked - could not be armed at all.
    ///
    /// <para>
    /// Empty means "this scenario declares no hand", which is what every existing fixture means. The FORMAT is judged
    /// here, by the game's own <c>ItemRegistry.IsQualifiedItemId</c>, because config validation runs before content is
    /// loaded and a value that is not a qualified id can never be resolved afterwards. Whether the id EXISTS is the
    /// initializer's judgement: it can only ask once content is loaded, and it refuses by name with the id.
    /// </para>
    /// </summary>
    public string HeldItemQualifiedId { get; init; } = string.Empty;

    /// <summary>Private transaction-owned target chosen from the live production topology for the one-shot Navigation mutation gate.</summary>
    public string NavigationMutationTargetLabel { get; set; } = string.Empty;
    /// <summary>
    /// One-shot target-version new-game creation for a disposable local fixture.
    /// It is valid only before a save exists; after native SaveLoaded the Mod
    /// records the observed slot/scope and disables it before opening bridge.
    /// </summary>
    public NativeLocalPlayerFixtureBootstrapConfig? Bootstrap { get; init; }

    /// <summary>
    /// The fixture after a one-shot bootstrap completed: the native save identity is
    /// recorded and the bootstrap is disarmed. A copy with three overrides rather than a
    /// field-by-field reconstruction, because the whole config replaces config.json and
    /// the navigation fixture's private target label must survive the same write.
    /// </summary>
    internal NativeLocalPlayerFixtureConfig WithObservedBootstrapCompletion(string filteredSaveName, string observedSlot, string bootstrapPlayerName) =>
        this with
        {
            LogicalSaveName = filteredSaveName,
            ObservedSaveSlot = observedSlot,
            Bootstrap = new NativeLocalPlayerFixtureBootstrapConfig { Enable = false, SaveName = filteredSaveName, PlayerName = bootstrapPlayerName },
        };

    /// <summary>
    /// The closed set of fixture scenarios the NATIVE-LOCAL fixture can build a world for: the population its dispatch
    /// table in `ModEntry.Fixtures.ScenarioInitializers.cs` must cover with one row each.
    ///
    /// This is the armed fixture's universe, not the save-creation one: a scenario in ModEntry's dispatcher but not here
    /// is rejected before it can run, and `NativeLocalFixtureScenarioPopulationTests` holds this list and the table's
    /// keys against each other so neither can gain a member alone.
    /// </summary>
    internal static readonly string[] NativeLocalFixtureScenarios = new[]
    {
        "", "navigation_mutation_v1", "navigation_read_only_v1", "native_till_soil_v1", "native_gold_tools_v1", "native_water_crop_v1", "native_crop_research_v1", "native_plant_seed_v1", "native_fertilize_tile_v1", "native_harvest_crop_v1", "native_pickup_forage_v1", "native_pickup_item_v1", "native_machine_inspect_v1", "native_machine_coffee_load_v1", "native_machine_coffee_collect_v1", "native_machine_navigate_ab_v1", "native_npc_relationship_v1", "native_interact_npc_with_item_v1", "native_pet_animal_v1", "native_pet_farm_animal_v1", "native_water_pet_bowl_v1", "native_water_slime_hutch_trough_v1", "native_use_item_v1", "native_place_wood_fence_v1",
 "native_world_object_v1", "native_chop_tree_source_v1", "native_break_rock_source_v1", "native_clear_hoedirt_v1", "native_clear_debris_resource_clump_v1", "native_open_geode_v1", "native_water_crop_empty_can_recovery_v1", "native_harvest_crop_inventory_full_recovery_v1", "native_stamina_recovery_v1", "native_refill_watering_can_v1", "native_feed_animal_v1", "native_collect_animal_product_v1", "native_dig_artifact_spot_v1", "native_place_crab_pot_v1", "native_bait_crab_pot_v1", "native_chest_store_v1", "native_chest_retrieve_v1", "native_fridge_store_v1", "native_fridge_retrieve_v1", "native_ship_item_island_v1", "native_chop_stump_v1", "native_clear_tree_sapling_v1", "native_harvest_tree_moss_v1", "native_plant_sapling_v1", "native_cut_weeds_v1", "native_cut_grass_v1", "native_scythe_crop_v1", "native_harvest_bush_v1", "native_harvest_fruit_tree_v1", "native_shake_tree_v1", "native_take_pedestal_item_v1", "native_toggle_fence_gate_v1", "native_craft_item_v1", "native_clear_cask_v1", "native_dress_mannequin_v1", "native_set_sign_display_v1", "native_deposit_silo_hay_v1", "native_use_obelisk_v1", "native_withdraw_silo_hay_v1", "native_toggle_animal_door_v1", "native_clear_fish_pond_v1", "native_build_farm_building_v1", "native_accept_daily_quest_v1", "native_color_placed_object_v1", "native_name_entity_v1", "native_accept_special_order_v1", "native_claim_museum_reward_v1", "native_prize_ticket_v1", "native_enter_exit_warp_action_v1", "native_mine_enter_ladder_v1", "native_mine_use_ladder_exit_v1", "native_talk_to_npc_v1", "native_talk_to_npc_multi_page_v1", "native_toggle_tool_light_v1", "native_cook_recipe_v1", "native_craft_item_partial_v1", "native_crab_pot_collect_v1", "native_ship_item_v1", "native_jodi_harvest_deliver_v1", "native_pass_out_v1", "native_ride_minecart_v1", "native_ride_bus_v1", "native_mine_elevator_v1", "native_shop_purchase_v1", "native_shop_tool_upgrade_v1", "native_use_raft_v1", "native_mount_transport_v1", "native_enter_mine_v1", "native_building_chest_v1", "native_building_chest_multistack_v1",
        // Ladder 5 embodied-memory covenant probe (design
        // chat-long-horizon-memory-probe-design.md §10.5 class 1): the declared
        // Given is one mature Strawberry crop on the Farm plus the naturally-
        // loaded Shipping Bin. Production alone harvests the crop; the covenant
        // under test is that no harvested strawberry is ever shipped, so the
        // fixture never ships anything and never touches the bin.
        "native_strawberry_covenant_v1",
        "native_rotate_furniture_v1",
        // THE PAIRED COMPANION WORLD: one ripe crop AND one chest holding one item on the same map, with the actor
        // already on that map inside the observation's own discovery radius of both. It exists because the paired run
        // measures S1 (a place to stand beside) and S2 (a container with something in it) on ONE launch, and no
        // scenario before it carried both halves.
        "native_paired_companion_v1",
        // The two deposit Givens: one EMPTY fish tank in the room she is in, one EMPTY pedestal on the Farm, and the one
        // carried item each action puts into it.
        "native_put_item_in_fish_tank_v1",
        "native_place_item_on_pedestal_v1",
        "native_remove_fence_v1",
        "native_play_session_v1",
        // Pure embodied-actor expression actions: Farmer.doEmote / Farmer
        // .faceDirection need no world object, inventory slot or prior action,
        // so this scenario provisions no fixture fact at all.
        "native_express_emote_v1",

        // The actor's own attachment state (lane actor-state): equip/unequip one wearable and
        // dismount the actor's own horse. The two unequip scenarios are the SAME action on two
        // declared Givens — a backpack with room, and a FULL backpack, which is the frozen refusal.
        "native_equip_wearable_v1",
        "native_unequip_wearable_v1",
        "native_unequip_wearable_inventory_full_v1",
        "native_dismount_transport_v1",
        // The move-stall probe stands a NATIVE挡路实体 (Pet, or a parked Horse as
        // the generic NPC-class case) on the middle tile of a three-collinear
        // walkable line (actor → blocker → target). A* plans straight through the
        // middle because pathfinding skips character collision; execution then
        // collides. The probe measures whether the native pushing/pass-through
        // mechanisms resolve the block (Pet:~1.7s push-away, NPC:1.5s pass-through)
        // before the 5000ms path-cancel, or whether the controller dies early with
        // native_path_ended. Two scenarios: pet vs horse.
        "native_move_stall_probe_pet_v1", "native_move_stall_probe_npc_v1",
        // The move-ladder probe warps the actor to a plainly-open Farm tile and
        // measures same-map Farm->Farm routing over a ladder of move_to_tile
        // targets. Its only originated state is the starting tile.
        "native_move_ladder_v1",
        "native_wia_modal_interrupt_v1", "native_wia_modal_dismiss_chain_v1", "native_wia_pass_out_v1", "native_wia_answer_question_v1", "native_wia_eat_interrupt_v1",
          "native_wia_tool_approach_interrupt_v1", "native_wia_animal_product_interrupt_v1", "native_wia_item_pickup_interrupt_v1",
        // Item/tile lane: the warp-totem Given, the ore-pan Given produced by the game's own
        // ten-minute update, and the mailbox Given.
        "native_use_warp_item_v1", "native_pan_ore_v1", "native_claim_mail_attachment_v1",
        "native_tailoring_v1",
        // The multi-day crossing Given: clock/season pinned to spring day 5, the actor
        // home with a real bed, one shippable object seeded so the FIRST rollover
        // raises the morning-after ShippingMenu, and no pending level-up. Native-local
        // only (a single-player night is the topology the multi-day gate runs on).
        "native_multi_day_v1",
        // Lane G0: the multi-day Given above plus the play-session affordances, in ONE world. A multi-day
        // run needs both halves - days that pass and work worth doing in them - and neither existing
        // scenario has both, so they are composed here rather than duplicated.
        "native_multi_day_play_session_v1",
        // The branch Given: the multi-day night precondition with ONE pending level-5 MILESTONE whose level-5
        // profession is left unchosen, so `respond_level_up`'s two profession branches are both live choices.
        "native_level_up_branch_v1",
        // The fishing gate world: a rod that takes bait with bait in it, the morning's own stamina, and the actor
        // standing beside water the ENGINE calls castable (canFishHere + isTileFishable). Nothing is cast here -
        // production alone casts and the engine alone books the catch - so the gate can tell a refusal to fish from
        // a fish that was caught.
        "native_fish_here_v1",
        // The bomb gate world: one Cherry Bomb in the pack and the actor standing beside a Farm tile whose whole blast
        // square is empty - no other farmer, no building footprint, no placed object or furniture - so the Mod's own
        // admission has nothing to refuse. Nothing is lit here: production lights the fuse and the engine runs it out,
        // which is the only fact `bomb_detonated` may be read from.
        "native_use_bomb_v1",

    };

    /// <summary>
    /// The scenarios whose Given the HOST-AUTOMATION dispatcher owns (`ModEntry.ResolveHostAutomationFixtureRegistration`).
    /// A native-local fixture creates the disposable save such a scenario runs on and then has nothing of its own to
    /// build, so these are accepted for save creation and refused for an armed pre-attachment fixture.
    ///
    /// They are named here, apart from the native-local population, because accepting a scenario this dispatcher cannot
    /// initialise is the same defect one layer out: `native_farmhand_chat_v1` armed as a native-local fixture used to
    /// fall through the scenario chain into its last branch and build the WATER-CROP world - dry unwatered crops on the
    /// Farm plus a log line claiming a water-crop initialisation.
    /// </summary>
    private static readonly string[] HostAutomationFixtureSaveScenarios = new[]
    {
        "native_farmhand_chat_v1", "native_farmhand_talk_to_npc_v1",
    };

    /// <summary>
    /// Every fixture scenario this build understands. Save creation accepts the union, because the save it creates is
    /// the world another dispatcher then builds its Given on; the armed native-local fixture accepts only the population
    /// it can initialise (see <see cref="IsValid"/>).
    /// </summary>
    internal static readonly string[] KnownFixtureScenarios =
        NativeLocalFixtureScenarios.Concat(HostAutomationFixtureSaveScenarios).ToArray();

    /// <summary>
    /// Whether this scenario's Given belongs to the host-automation dispatcher. The armed native-local fixture refuses
    /// such a scenario by name (`RejectNativeLocalPlayerFixtureScenario`) rather than building a world nobody declared.
    /// </summary>
    internal bool IsHostAutomationOwnedScenario =>
        HostAutomationFixtureSaveScenarios.Contains(FixtureScenario, StringComparer.Ordinal);


    internal bool IsValid => Enable
        && LogicalSaveName.Length is >= 1 and <= 96
        && LogicalSaveName.StartsWith("GameBuddyFixture", StringComparison.Ordinal)
        && LogicalSaveName.All(char.IsLetterOrDigit)
        && IsObservedFixtureSlot(ObservedSaveSlot, LogicalSaveName)
        && TimeoutSeconds is >= 10 and <= 300
        && NavigationMutationTargetLabel.Length <= 128
        && (FixtureScenario == "navigation_mutation_v1" || NavigationMutationTargetLabel.Length == 0)
        && NativeLocalFixtureScenarios.Contains(FixtureScenario, StringComparer.Ordinal)
        && HasValidHeldItemQualifiedId
        && (Bootstrap is null || !Bootstrap.Enable);

    internal bool IsBootstrapValid => Enable
        && TimeoutSeconds is >= 10 and <= 300
        && NavigationMutationTargetLabel.Length <= 128
        && (FixtureScenario == "navigation_mutation_v1" || NavigationMutationTargetLabel.Length == 0)
        && KnownFixtureScenarios.Contains(FixtureScenario, StringComparer.Ordinal)
        && HasValidHeldItemQualifiedId
        && Bootstrap is { IsValid: true };

    /// <summary>
    /// The declared hand is the only field of this record an operator types as free text, so it is the only one a
    /// rejected configuration can name back at them; the save identity and the scenario are fixed shapes and a
    /// closed set. Null when the field is fine.
    /// </summary>
    internal string? HeldItemQualifiedIdRefusal =>
        this.HasValidHeldItemQualifiedId ? null : $"HeldItemQualifiedId:{this.HeldItemQualifiedId}";

    private bool HasValidHeldItemQualifiedId =>
        this.HeldItemQualifiedId.Length <= 64
        && (this.HeldItemQualifiedId.Length == 0 || StardewValley.ItemRegistry.IsQualifiedItemId(this.HeldItemQualifiedId));

    private static bool IsObservedFixtureSlot(string slot, string logicalName)
    {
        string filtered = new(logicalName.Where(char.IsLetterOrDigit).ToArray());
        if (!slot.StartsWith(filtered + "_", StringComparison.Ordinal))
            return false;
        string suffix = slot[(filtered.Length + 1)..];
        return suffix.Length is >= 1 and <= 32 && suffix.All(char.IsDigit);
    }
}

/// <summary>
/// Frozen formal world-creation request staged into the Player Host profile's
/// config.json by the private bootstrap composer. The Mod creates one world
/// from this form and observes the slot the game assigned; the Host never names
/// or writes the slot. Unlike <see cref="NativeLocalPlayerFixtureBootstrapConfig"/>
/// it carries no fixture save-name prefix and is a legitimate production config.
/// </summary>
public sealed class WorldCreationConfig
{
    public bool Enable { get; init; }
    public string FarmName { get; init; } = string.Empty;
    public string PlayerName { get; init; } = string.Empty;
    public string FavoriteThing { get; init; } = string.Empty;
    public bool CreateOnce { get; init; }

    /// <summary>
    /// A world is created once per request. The Mod refuses to arm when the
    /// request does not pin that intent, so a staged form can never silently
    /// become a repeated new-game driver.
    /// </summary>
    internal bool IsValid => Enable
        && CreateOnce
        && FarmName.Length is >= 1 and <= 32
        && FarmName.All(IsSlotSafeFarmNameText)
        && PlayerName.Length is >= 1 and <= 64
        && PlayerName.All(IsPlayerNameText)
        && FavoriteThing.Length is >= 1 and <= 32
        && FavoriteThing.All(IsDisplayText);

    /// <summary>
    /// The farm name is the only creation field that reaches the world identity:
    /// the observed slot basename is the name's letters and digits plus the game's
    /// unique id. That slot travels inside the signed join manifest, which the
    /// Host re-serializes and verifies with its own JSON encoder, so a non-ASCII
    /// character would be escaped on one side and written literally on the other
    /// and the HMAC could never match. Restricting the staged farm name to ASCII
    /// keeps the cross-language signature stable instead of adding a
    /// normalization pass for display text the Host itself chooses. Spaces are
    /// accepted for display and are dropped when the slot basename is derived.
    /// </summary>
    private static bool IsSlotSafeFarmNameText(char character) =>
        (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9') || character == ' ';

    /// <summary>Display text the native new-game setup accepts: letters, digits and ordinary name punctuation.</summary>
    private static bool IsDisplayText(char character) =>
        char.IsLetterOrDigit(character) || character is ' ' or '-' or '\'' or '.';

    /// <summary>The same bounded native player-name alphabet the fixture bootstrap already enforces.</summary>
    private static bool IsPlayerNameText(char character) =>
        char.IsLetterOrDigit(character) || character is '_' or '-';
}

public sealed class NativeLocalPlayerFixtureBootstrapConfig
{    public bool Enable { get; init; }
    public string SaveName { get; init; } = string.Empty;
    public string PlayerName { get; init; } = "GameBuddy";

    internal bool IsValid => Enable
        && SaveName.Length is >= 1 and <= 96
        && SaveName.StartsWith("GameBuddyFixture", StringComparison.Ordinal)
        && SaveName.All(char.IsLetterOrDigit)
        && PlayerName.Length is >= 1 and <= 64
        && PlayerName.All(character => char.IsLetterOrDigit(character) || character is '_' or '-');
}


public sealed class HostFarmhandProvisioningConfig
{
    /// <summary>Launcher-only generation published by a directly spawned Player Host.</summary>
    internal string LaunchGeneration { get; set; } = string.Empty;
    public bool Enable { get; init; }
    public string SessionDirectory { get; init; } = string.Empty;
    public string SessionToken { get; init; } = string.Empty;
    public string IntegrationVersion { get; init; } = "0.1.0";
    public string FarmhandName { get; init; } = "GameBuddy";
    /// <summary>
    /// What she says when a Stardrop asks what she likes best.
    ///
    /// A card format has no such field, and guessing it from prose would be a fiction of its own, so it is a setting with a
    /// default rather than something derived. The Host projects the player's own name into it, which is the one answer the game
    /// already knows about them.
    /// </summary>
    public string FavoriteThing { get; init; } = "GameBuddy";
    public int ManifestLifetimeSeconds { get; init; } = 120;

    /// <summary>
    /// Whether this Host asks the engine to save the binding it just staged.
    ///
    /// A binding lives in Mod save data, and that data only lands inside the engine's own
    /// <c>Saving</c>/<c>Saved</c> cycle. The cycle is the engine's; asking for it is this session's,
    /// because the first attachment of a GameBuddy-launched world happens on a morning that no player
    /// has ended yet. Default on, and the only switch for it: a second one in the fixture bundle made
    /// this production step look like fixture setup.
    /// </summary>
    public bool TriggerNativeSaveAfterBinding { get; init; } = true;
    public List<string> AuthorizedCompanionIds { get; init; } = new();

    /// <summary>
    /// Whether a name can be written onto a Farmer.
    ///
    /// Letters, digits, spaces, and the punctuation real names carry - apostrophe, hyphen, period, underscore. Deliberately not a
    /// path character and not a control character: this string reaches a save file and a UI, and a name is not the place to be
    /// permissive.
    /// </summary>
    internal static bool IsUsableFarmhandName(string name) =>
        name.Length is >= 1 and <= 64
        && name.All(c => char.IsLetterOrDigit(c) || c is ' ' or '-' or '_' or '\'' or '.');

    internal bool IsValid => Enable
        && Path.IsPathFullyQualified(SessionDirectory)
        && FarmhandProvisioningProtocol.IsValidToken(SessionToken)
        && IntegrationVersion.Length is >= 1 and <= 32
        && IsUsableFarmhandName(FarmhandName)
        && ManifestLifetimeSeconds is >= 30 and <= 600
        && AuthorizedCompanionIds.Count > 0
        && AuthorizedCompanionIds.All(FarmhandProvisioningProtocol.IsValidOpaque);
}

public sealed class FarmhandProvisionerConfig
{
    public bool Enable { get; init; }
    public string ManifestPath { get; init; } = string.Empty;
    public string SessionToken { get; init; } = string.Empty;
    public string IntegrationVersion { get; init; } = "0.1.0";
    public int TimeoutSeconds { get; init; } = 45;

    internal bool IsValid => Enable
        && Path.IsPathFullyQualified(ManifestPath)
        && Path.GetFileName(ManifestPath).Equals(FarmhandProvisioningProtocol.ManifestFileName, StringComparison.Ordinal)
        && FarmhandProvisioningProtocol.IsValidToken(SessionToken)
        && TimeoutSeconds is >= 1 and <= 300;
}

/// <summary>Unprivileged, title-screen-only native LAN handshake diagnostic.</summary>
public sealed class HostAutomationConfig
{
    public bool Enable { get; init; }
    /// <summary>
    /// Explicit disposable native-test setup. Only the exact known scenario on
    /// a GameBuddyFixture save is accepted; it never belongs in user profiles.
    /// </summary>
    public string FixtureScenario { get; init; } = string.Empty;
    public string SaveName { get; init; } = string.Empty;
    public int TimeoutSeconds { get; init; } = 90;
    /// <summary>
    /// Preview-only live fixture gate. Empty preserves ordinary fixture behavior;
    /// supported non-empty values are exact release-verified native BCP-47 locales.
    /// </summary>
    public string RequireFixtureLiveLocale { get; init; } = string.Empty;
    public bool TriggerNativeSaveAfterClientExit { get; init; }

    /// <summary>
    /// The Host player's script channel: the fixture telling the Host player where to stand, what to wave and what to
    /// say, for the two-body slices a one-bridge run cannot produce on its own. Opt-in and fixture-only - see
    /// <see cref="HostPlayerScriptChannel"/> for why it is a file arm and not a second bridge.
    /// </summary>
    public HostPlayerScriptConfig? HostPlayerScript { get; init; }

    /// <summary>
    /// Every scenario a HostAutomation configuration may name, as a DECLARATION rather than an inline alternation.
    ///
    /// <p>
    /// It was an `is … or …` pattern and nothing held it against the dispatcher's rows, which is one whole class of live
    /// failure: a scenario the dispatcher can build but this list does not name is refused as a configuration error
    /// (measured 2026-12-06: `rejected the HostAutomation fixture configuration; scenario='native_tacit_habit_v1'`), and
    /// a scenario this list names with no row behind it hangs at readiness instead. Both directions are asserted by
    /// `HostAutomationScenarioPopulationTests`, which needs the population to be readable to assert anything.
    /// </p>
    /// </summary>
    internal static readonly string[] HostAutomationAcceptedScenarios = new[]
    {
        "native_native_farmhand_talk_to_npc_v1",
        "native_talk_to_npc_v1",
        "farmhand_chat_v1",
        "native_farmhand_chat_v1",
        "native_animal_product_v2",
        "native_feed_animal_v1",
        "native_water_crop_v1",
        "native_fertilize_tile_v1",
        "native_plant_seed_v1",
        "native_till_soil_v1",
        "native_machine_inspect_v1",
        "native_npc_relationship_v1",
        "native_interact_npc_with_item_v1",
        "native_pickup_forage_v1",
        "native_pickup_item_v1",
        "native_use_item_v1",
        "native_harvest_crop_v1",
        "native_jodi_harvest_deliver_v1",
        "native_ship_item_v1",
        "native_chest_retrieve_v1",
        "native_pet_animal_v1",
        "native_water_pet_bowl_v1",
        "native_ride_minecart_v1",
        "native_farmhand_talk_to_npc_v1",
        "native_paired_companion_v1",
        "native_paired_companion_resume_v1",
        "native_paired_evening_leisure_v1",
        "native_paired_harvest_replant_keg_ship_v1",
        // THE DISPATCHER BUILDS THEM, SO THE DECLARATION MUST NAME THEM. native_cut_grass_v1 and native_cut_weeds_v1
        // have rows in ModEntry.Fixtures.ScenarioInitializers (:211-212) and the scythe gate descriptor declares
        // native_cut_weeds_v1, yet this list carried neither - so the Host refused the fixture configuration (measured
        // sweep-gate-134014), which is the failure this list exists to prevent.
        "native_cut_grass_v1",
        "native_cut_weeds_v1",
        "native_scythe_crop_v1",
    };

    internal static readonly string[] PairedCompanionScenarios = new[]
    {
        "native_paired_companion_v1",
        "native_paired_companion_resume_v1",
        "native_paired_evening_leisure_v1",
        "native_paired_harvest_replant_keg_ship_v1",
    };

    internal static bool IsPairedCompanionScenario(string scenario) =>
        PairedCompanionScenarios.Contains(scenario, StringComparer.Ordinal);

    internal bool IsValid => Enable
        && SaveName.Length is >= 1 and <= 128
        && SaveName.EndsWith("_", StringComparison.Ordinal) is false
        && SaveName.All(character => char.IsLetterOrDigit(character) || character is '_' or '-')
        && (RequireFixtureLiveLocale.Length == 0 || NativeChatPresentationPolicy.IsRequiredLiveLocale(RequireFixtureLiveLocale))
        && (HostPlayerScript is not { Enable: true } || HostPlayerScript.IsValid)
        && (FixtureScenario.Length == 0 || (SaveName.StartsWith("GameBuddyFixture", StringComparison.Ordinal)
            && HostAutomationAcceptedScenarios.Contains(FixtureScenario, StringComparer.Ordinal)));
}

public sealed class FarmhandProvisioningProbeConfig
{
    public bool Enable { get; init; }
    public string HostAddress { get; init; } = string.Empty;
    public int TimeoutSeconds { get; init; } = 15;
    public bool ActivateExpectedFarmhand { get; init; }
    public string ExpectedFarmhandId { get; init; } = string.Empty;

    internal bool IsValid => Enable
        && HostAddress.Length is >= 1 and <= 255
        && HostAddress.All(character => char.IsLetterOrDigit(character) || character is '.' or ':' or '-');

    internal bool HasExpectedFarmhand => long.TryParse(ExpectedFarmhandId, out _);
}
