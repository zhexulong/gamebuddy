using System.Globalization;
using System.Reflection;
using System.Runtime.Serialization;
using System.Text.Json;
using GameBuddy.Stardew.Integration.Tests;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Network;
using Microsoft.Xna.Framework;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.HeadlessActionRunner;

internal sealed record HeadlessScenario(
    int Version,
    string ScenarioId,
    string FixtureTemplate,
    int Seed,
    int FrameMilliseconds,
    JsonElement? ArrangeOverrides,
    IReadOnlyList<string> EnabledActionIds)
{
    internal const int SupportedVersion = 1;
    internal const int DeterministicFrameMilliseconds = 16;

    internal static bool TryParse(JsonElement value, out HeadlessScenario? scenario, out string reasonCode)
    {
        scenario = null;
        reasonCode = "invalid_scenario";
        if (value.ValueKind != JsonValueKind.Object)
            return false;
        if (!TryString(value, "scenarioId", out string scenarioId)
            || !TryString(value, "fixtureTemplate", out string fixtureTemplate))
        {
            return false;
        }

        if (!value.TryGetProperty("version", out JsonElement versionElement)
            || versionElement.ValueKind != JsonValueKind.Number
            || !versionElement.TryGetInt32(out int version))
        {
            return false;
        }
        if (version != SupportedVersion)
        {
            reasonCode = $"scenario_version_unsupported:{version.ToString(CultureInfo.InvariantCulture)}";
            return false;
        }

        if (!value.TryGetProperty("seed", out JsonElement seedElement)
            || seedElement.ValueKind != JsonValueKind.Number
            || !seedElement.TryGetInt32(out int seed))
        {
            return false;
        }

        if (fixtureTemplate is not "farm_bare" and not "farm_content")
        {
            reasonCode = $"scenario_fixture_template_unknown:{fixtureTemplate}";
            return false;
        }

        int frameMilliseconds = DeterministicFrameMilliseconds;
        if (value.TryGetProperty("tickClock", out JsonElement clock))
        {
            if (clock.ValueKind != JsonValueKind.Object
                || !clock.TryGetProperty("frameMs", out JsonElement frameElement)
                || frameElement.ValueKind != JsonValueKind.Number
                || !frameElement.TryGetInt32(out frameMilliseconds))
            {
                reasonCode = "invalid_scenario_tickClock";
                return false;
            }
        }
        if (frameMilliseconds != DeterministicFrameMilliseconds)
        {
            reasonCode = "scenario_tickClock_not_deterministic:" + frameMilliseconds.ToString(CultureInfo.InvariantCulture);
            return false;
        }

        JsonElement? overrides = value.TryGetProperty("arrangeOverrides", out JsonElement overridesElement)
            ? overridesElement
            : null;
        if (overrides is not null && overrides.Value.ValueKind != JsonValueKind.Object)
        {
            reasonCode = "invalid_scenario_arrangeOverrides";
            return false;
        }

        var enabled = new List<string>();
        if (value.TryGetProperty("actionSteps", out JsonElement stepsElement))
        {
            if (stepsElement.ValueKind == JsonValueKind.Array)
            {
                foreach (JsonElement step in stepsElement.EnumerateArray())
                {
                    if (step.ValueKind == JsonValueKind.Object
                        && step.TryGetProperty("actionId", out JsonElement actionIdElement)
                        && actionIdElement.ValueKind == JsonValueKind.String
                        && actionIdElement.GetString() is { Length: > 0 } actionId
                        && !enabled.Contains(actionId, StringComparer.Ordinal))
                    {
                        enabled.Add(actionId);
                    }
                }
            }
        }

        scenario = new HeadlessScenario(
            version,
            scenarioId,
            fixtureTemplate,
            seed,
            frameMilliseconds,
            overrides,
            Array.AsReadOnly(enabled.ToArray()));
        reasonCode = "accepted";
        return true;
    }

    private static bool TryString(JsonElement value, string name, out string result)
    {
        result = string.Empty;
        if (!value.TryGetProperty(name, out JsonElement element) || element.ValueKind != JsonValueKind.String)
            return false;
        result = element.GetString()!;
        return result.Length > 0;
    }
}

internal sealed record ArrangeRecord(string Override, string Method);

internal static class HeadlessScenarioApplier
{
    private static readonly Dictionary<string, string> OverrideMethods = new(StringComparer.Ordinal)
    {
        ["actor"] = "fixture-arrange",
        ["clock"] = "fixture-arrange",
        ["packItems"] = "engine-initialization",
        ["packTools"] = "engine-initialization",
        ["diggableTiles"] = "fixture-arrange",
        ["waterTiles"] = "fixture-arrange",
        ["walls"] = "fixture-arrange",
        ["objects"] = "fixture-arrange",
        ["menu"] = "fixture-arrange",
        ["overnightMenus"] = "fixture-arrange",
        ["interruptions"] = "fixture-arrange",
    };

    internal static bool Apply(
        ActionRunnerHarness harness,
        HeadlessScenario scenario,
        out IReadOnlyList<ArrangeRecord> applied,
        out string reasonCode)
    {
        var records = new List<ArrangeRecord>();
        applied = records;
        reasonCode = "accepted";
        TargetFamilyWorld world = harness.World;
        harness.SetRandomSeed(scenario.Seed);
        SeedClock(1, 1, 0, 600);
        EnsureDefaultWeather();

        if (scenario.ArrangeOverrides is null)
            return true;
        JsonElement overrides = scenario.ArrangeOverrides.Value;
        foreach (JsonProperty property in overrides.EnumerateObject())
        {
            if (!OverrideMethods.TryGetValue(property.Name, out string? method))
            {
                reasonCode = $"arrange_override_unknown:{property.Name}";
                return false;
            }
            string error;
            bool ok = property.Name switch
            {
                "actor" => ApplyActor(world, property.Value, out error),
                "clock" => ApplyClock(property.Value, out error),
                "packItems" => ApplyPackItems(world, property.Value, out error),
                "packTools" => ApplyPackTools(world, property.Value, out error),
                "diggableTiles" => ApplyTiles(world, property.Value, world.MakeDiggable, out error),
                "waterTiles" => ApplyTiles(world, property.Value, world.MakeWater, out error),
                "walls" => ApplyTiles(world, property.Value, world.MakeWall, out error),
                "objects" => ApplyObjects(harness, property.Value, out error),
                "menu" => ApplyMenu(harness, property.Value, out error),
                "overnightMenus" => ApplyOvernightMenus(harness, property.Value, out error),
                "interruptions" => ApplyInterruptions(harness, property.Value, out error),
                _ => Fail("unknown_override", out error),
            };
            if (!ok)
            {
                reasonCode = $"{property.Name}:{error}";
                return false;
            }
            records.Add(new ArrangeRecord(property.Name, method));
        }
        return true;
    }

    private static bool Fail(string error, out string reason)
    {
        reason = error;
        return false;
    }

    private static bool ApplyActor(TargetFamilyWorld world, JsonElement value, out string error)
    {
        if (!TryTile(value, out int x, out int y, out error)) return false;
        world.StandAt(x, y);
        return true;
    }

    private static bool ApplyClock(JsonElement value, out string error)
    {
        error = "invalid_clock_override";
        if (value.ValueKind != JsonValueKind.Object) return false;
        if (!TryOptionalInt(value, "timeOfDay", out int timeOfDay)
            || !TryOptionalInt(value, "dayOfMonth", out int dayOfMonth)
            || !TryOptionalInt(value, "seasonIndex", out int seasonIndex)
            || !TryOptionalInt(value, "year", out int year))
        {
            return false;
        }
        if (seasonIndex is < 0 or > 3) return false;
        SeedClock(
            year == 0 ? Game1.year : year,
            dayOfMonth == 0 ? Game1.dayOfMonth : dayOfMonth,
            seasonIndex,
            timeOfDay == 0 ? Game1.timeOfDay : timeOfDay);
        error = string.Empty;
        return true;
    }

    private static bool ApplyPackItems(TargetFamilyWorld world, JsonElement value, out string error)
    {
        error = "invalid_packItems";
        if (value.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (!TrySlot(entry, out int slot, out error)
                || !TryString(entry, "qualifiedItemId", out string itemId, out error)
                || !TryStack(entry, out int stack, out error))
            {
                return false;
            }
            world.PutInPackSlot(slot, itemId, stack);
        }
        error = string.Empty;
        return true;
    }

    private static bool ApplyPackTools(TargetFamilyWorld world, JsonElement value, out string error)
    {
        error = "invalid_packTools";
        if (value.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (!TrySlot(entry, out int slot, out error)
                || !TryString(entry, "kind", out string kind, out error)
                || !TryString(entry, "qualifiedItemId", out string itemId, out error)
                || !TryOptionalInt(entry, "upgradeLevel", out int upgradeLevel))
            {
                return false;
            }
            Type? toolType = kind switch
            {
                "Hoe" => typeof(StardewValley.Tools.Hoe),
                "Axe" => typeof(StardewValley.Tools.Axe),
                "Pickaxe" => typeof(StardewValley.Tools.Pickaxe),
                "WateringCan" => typeof(StardewValley.Tools.WateringCan),
                "MeleeWeapon" => typeof(StardewValley.Tools.MeleeWeapon),
                "FishingRod" => typeof(StardewValley.Tools.FishingRod),
                "MilkPail" => typeof(StardewValley.Tools.MilkPail),
                "Shears" => typeof(StardewValley.Tools.Shears),
                "Pan" => typeof(StardewValley.Tools.Pan),
                _ => null,
            };
            if (toolType is null)
            {
                return Fail($"unknown_tool_kind:{kind}", out error);
            }
            world.PutToolInPackSlot(slot, toolType, itemId, upgradeLevel);
        }
        error = string.Empty;
        return true;
    }

    private static bool ApplyTiles(TargetFamilyWorld world, JsonElement value, Action<int, int> apply, out string error)
    {
        error = "invalid_tiles";
        if (value.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (!TryTile(entry, out int x, out int y, out error)) return false;
            apply(x, y);
        }
        error = string.Empty;
        return true;
    }

    private static bool ApplyObjects(ActionRunnerHarness harness, JsonElement value, out string error)
    {
        error = "invalid_objects";
        if (value.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (!TryString(entry, "kind", out string kind, out error)
                || !TryTile(entry, out int x, out int y, out error))
            {
                return false;
            }
            switch (kind)
            {
                case "furnace":
                    harness.PlaceFurnace(x, y);
                    break;
                default:
                    return Fail($"unknown_object_kind:{kind}", out error);
            }
        }
        error = string.Empty;
        return true;
    }

    internal static void SeedClock(int year, int dayOfMonth, int seasonIndex, int timeOfDay)
    {
        Game1.year = year;
        Game1.dayOfMonth = dayOfMonth;
        Game1.season = (Season)seasonIndex;
        Game1.timeOfDay = timeOfDay;
    }

    private static void EnsureDefaultWeather()
    {
        NetWorldState? state = Game1.netWorldState?.Value;
        if (state is null) return;
        if (!state.LocationWeather.ContainsKey("Default"))
            state.LocationWeather["Default"] = new LocationWeather();
    }

    private static bool TryTile(JsonElement value, out int x, out int y, out string error)
    {
        x = y = 0;
        error = "invalid_tile";
        if (value.ValueKind != JsonValueKind.Object
            || !value.TryGetProperty("x", out JsonElement xe) || !xe.TryGetInt32(out x)
            || !value.TryGetProperty("y", out JsonElement ye) || !ye.TryGetInt32(out y))
        {
            return false;
        }
        error = string.Empty;
        return true;
    }

    private static bool TrySlot(JsonElement value, out int slot, out string error)
    {
        slot = 0;
        error = "invalid_slot";
        if (value.ValueKind != JsonValueKind.Object
            || !value.TryGetProperty("slot", out JsonElement element)
            || !element.TryGetInt32(out slot)
            || slot < 0 || slot >= 36)
        {
            return false;
        }
        error = string.Empty;
        return true;
    }

    private static bool TryStack(JsonElement value, out int stack, out string error)
    {
        stack = 0;
        error = "invalid_stack";
        if (value.ValueKind != JsonValueKind.Object
            || !value.TryGetProperty("stack", out JsonElement element)
            || !element.TryGetInt32(out stack)
            || stack < 1)
        {
            return false;
        }
        error = string.Empty;
        return true;
    }

    private static bool ApplyMenu(ActionRunnerHarness harness, JsonElement value, out string error)
    {
        error = "invalid_menu";
        if (!TryBuildMenu(harness, value, out IClickableMenu? menu, out error) || menu is null)
            return false;
        Mount(harness, menu);
        error = string.Empty;
        return true;
    }

    private static void Mount(ActionRunnerHarness harness, IClickableMenu menu)
    {
        harness.MountMenu(menu);
        Game1.dialogueUp = menu is DialogueBox;
        if (menu is ItemListMenu)
        {
            var runningEvent = new Event("none/follow/farmer 2 2/pause 1000/end");
            runningEvent.currentCommand = 3;
            Game1.currentLocation.currentEvent = runningEvent;
            Game1.eventUp = true;
        }
        else
            Game1.eventUp = false;
    }

    private static bool ApplyOvernightMenus(ActionRunnerHarness harness, JsonElement value, out string error)
    {
        error = "invalid_overnightMenus";
        if (value.ValueKind != JsonValueKind.Array) return false;
        Game1.endOfNightMenus ??= new Stack<IClickableMenu>();
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (!TryBuildMenu(harness, entry, out IClickableMenu? menu, out error) || menu is null)
                return false;
            Game1.endOfNightMenus.Push(menu);
        }
        error = string.Empty;
        return true;
    }

    private static bool ApplyInterruptions(ActionRunnerHarness harness, JsonElement value, out string error)
    {
        error = "invalid_interruptions";
        if (value.ValueKind != JsonValueKind.Array) return false;
        foreach (JsonElement entry in value.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object
                || !TryOptionalInt(entry, "seed", out int seed)
                || !TryOptionalInt(entry, "minFrame", out int minFrame)
                || !TryOptionalInt(entry, "maxFrame", out int maxFrame)
                || minFrame <= 0
                || maxFrame < minFrame
                || !entry.TryGetProperty("menu", out JsonElement menuSpec))
            {
                return false;
            }
            int span = maxFrame - minFrame + 1;
            int frame = minFrame + ((seed == 0 ? 1 : seed) % span + span) % span;
            if (!TryBuildMenu(harness, menuSpec, out IClickableMenu? menu, out error) || menu is null)
                return false;
            harness.ScheduleInterruption(frame, () => Mount(harness, menu));
        }
        error = string.Empty;
        return true;
    }

    private static bool TryBuildMenu(ActionRunnerHarness harness, JsonElement value, out IClickableMenu? menu, out string error)
    {
        menu = null;
        error = "invalid_menu";
        if (value.ValueKind != JsonValueKind.Object || !TryString(value, "kind", out string kind, out error))
            return false;
        switch (kind)
        {
            case "item_list_event":
                menu = (ItemListMenu)FormatterServices.GetUninitializedObject(typeof(ItemListMenu));
                error = string.Empty;
                return true;
            case "dialogue":
            {
                var dialogue = (DialogueBox)FormatterServices.GetUninitializedObject(typeof(DialogueBox));
                string text = value.TryGetProperty("text", out JsonElement textElement) && textElement.ValueKind == JsonValueKind.String
                    ? textElement.GetString()!
                    : "Headless dialogue.";
                dialogue.dialogues = new List<string> { text };
                dialogue.characterIndexInDialogue = 0;
                dialogue.transitioning = false;
                dialogue.transitioningBigger = false;
                if (value.TryGetProperty("question", out JsonElement questionElement))
                {
                    if (questionElement.ValueKind != JsonValueKind.Array) return false;
                    dialogue.isQuestion = true;
                    var responses = new List<Response>();
                    foreach (JsonElement response in questionElement.EnumerateArray())
                    {
                        if (response.ValueKind != JsonValueKind.String) return false;
                        string key = response.GetString()!;
                        responses.Add(new Response(key, key));
                    }
                    dialogue.responses = responses.ToArray();
                    typeof(GameLocation).GetField("afterQuestion", BindingFlags.Public | BindingFlags.Instance)!
                        .SetValue(harness.Farm, (GameLocation.afterQuestionBehavior)((_, _) => { }));
                }
                menu = dialogue;
                error = string.Empty;
                return true;
            }
            case "level_up":
            {
                if (!TryInt(value, "skill", out int skill) || !TryInt(value, "level", out int level))
                    return false;
                var levelUp = (LevelUpMenu)FormatterServices.GetUninitializedObject(typeof(LevelUpMenu));
                typeof(LevelUpMenu).GetField("currentSkill", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(levelUp, skill);
                typeof(LevelUpMenu).GetField("currentLevel", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(levelUp, level);
                typeof(LevelUpMenu).GetField("littleStars", BindingFlags.NonPublic | BindingFlags.Instance)!
                    .SetValue(levelUp, new TemporaryAnimatedSpriteList());
                levelUp.isProfessionChooser = value.TryGetProperty("professionChooser", out JsonElement chooser) && chooser.ValueKind == JsonValueKind.True;
                levelUp.isActive = true;
                if (!value.TryGetProperty("pending", out JsonElement pending) || pending.ValueKind != JsonValueKind.False)
                {
                    var point = new Point(skill, level);
                    if (!harness.Actor.newLevels.Contains(point)) harness.Actor.newLevels.Add(point);
                }
                menu = levelUp;
                error = string.Empty;
                return true;
            }
            case "shop":
            {
                var shop = (ShopMenu)FormatterServices.GetUninitializedObject(typeof(ShopMenu));
                typeof(ShopMenu).GetField("animations", BindingFlags.NonPublic | BindingFlags.Instance)!
                    .SetValue(shop, new TemporaryAnimatedSpriteList());
                menu = shop;
                error = string.Empty;
                return true;
            }
            default:
                error = "unknown_menu_kind:" + kind;
                return false;
        }
    }

    private static bool TryString(JsonElement value, string name, out string result, out string error)
    {
        result = string.Empty;
        error = "missing_" + name;
        if (value.ValueKind != JsonValueKind.Object
            || !value.TryGetProperty(name, out JsonElement element)
            || element.ValueKind != JsonValueKind.String)
        {
            return false;
        }
        result = element.GetString()!;
        if (result.Length == 0) return false;
        error = string.Empty;
        return true;
    }

    private static bool TryOptionalInt(JsonElement value, string name, out int result)
    {
        result = 0;
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty(name, out JsonElement element))
            return true;
        return element.ValueKind == JsonValueKind.Number && element.TryGetInt32(out result);
    }

    private static bool TryInt(JsonElement value, string name, out int result)
    {
        result = 0;
        return value.ValueKind == JsonValueKind.Object
            && value.TryGetProperty(name, out JsonElement element)
            && element.ValueKind == JsonValueKind.Number
            && element.TryGetInt32(out result);
    }
}
