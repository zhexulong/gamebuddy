using System;
using System.Linq;
using System.Text.Json;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Network;
using StardewValley.Objects;

namespace GameBuddy.Stardew;

internal static class HostPlayerScriptCoopActions
{
    internal static bool TryParseStep(
        string action,
        JsonElement entry,
        int seq,
        string stepId,
        bool optional,
        Func<JsonElement, string, string?> stringOf,
        out HostPlayerScriptStep step,
        out string reason)
    {
        step = null!;
        if (action == "chest_put")
        {
            step = new HostPlayerScriptStep(
                seq,
                stepId,
                HostPlayerScriptStepKind.ChestPut,
                string.Empty,
                0,
                0,
                false,
                $"{stringOf(entry, "targetRef") ?? string.Empty}|{stringOf(entry, "expectedQualifiedItemId") ?? string.Empty}",
                optional);
            reason = string.Empty;
            return true;
        }
        if (action == "clear_tile")
        {
            if (!TryReadWholeTile(entry, "x", out int x))
            {
                reason = $"step={stepId};field=x";
                return false;
            }
            if (!TryReadWholeTile(entry, "y", out int y))
            {
                reason = $"step={stepId};field=y";
                return false;
            }
            step = new HostPlayerScriptStep(
                seq,
                stepId,
                HostPlayerScriptStepKind.ClearTile,
                stringOf(entry, "location") ?? string.Empty,
                x,
                y,
                false,
                string.Empty,
                optional);
            reason = string.Empty;
            return true;
        }
        if (action == "equip_hat")
        {
            step = new HostPlayerScriptStep(
                seq,
                stepId,
                HostPlayerScriptStepKind.EquipHat,
                string.Empty,
                0,
                0,
                false,
                stringOf(entry, "qualifiedItemId") ?? "(H)4",
                optional);
            reason = string.Empty;
            return true;
        }
        if (action == HostScriptStepNames.SetStaminaStep)
        {
            if (!entry.TryGetProperty("stamina", out JsonElement staminaEl) || staminaEl.ValueKind != JsonValueKind.Number || !staminaEl.TryGetInt32(out int stamina) || stamina < 0)
            {
                reason = $"step={stepId};field=stamina";
                return false;
            }
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.SetStamina, string.Empty, stamina, 0, false, string.Empty, optional);
            reason = string.Empty;
            return true;
        }
        if (action == HostScriptStepNames.SetTomorrowRainStep)
        {
            if (!TryNormalizeTomorrowWeather(stringOf(entry, "weather"), out string weather))
            {
                reason = $"step={stepId};field=weather";
                return false;
            }
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.SetTomorrowRain, string.Empty, 0, 0, false, weather, optional);
            reason = string.Empty;
            return true;
        }
        if (action == HostScriptStepNames.ArmCrowNightStep)
        {
            int cropCount = 20;
            if (entry.TryGetProperty("cropCount", out JsonElement countEl))
            {
                if (countEl.ValueKind != JsonValueKind.Number || !countEl.TryGetInt32(out cropCount) || cropCount < 16 || cropCount > 48)
                {
                    reason = $"step={stepId};field=cropCount";
                    return false;
                }
            }
            step = new HostPlayerScriptStep(seq, stepId, HostPlayerScriptStepKind.ArmCrowNight, string.Empty, cropCount, 0, false, string.Empty, optional);
            reason = string.Empty;
            return true;
        }
        reason = string.Empty;
        return false;
    }

    internal static string? TryPerformStep(
        HostPlayerScriptStep step,
        Func<string?> waitForBody,
        Action<string> noteWait,
        Action<HostPlayerScriptStep, string> settle)
    {
        if (waitForBody() is { } waitReason)
        {
            noteWait(waitReason);
            return null;
        }
        (string? refusal, string? settledReason) = step.Kind switch
        {
            HostPlayerScriptStepKind.ClearTile => TryClearTile(step),
            HostPlayerScriptStepKind.EquipHat => TryEquipHat(step),
            HostPlayerScriptStepKind.SetStamina => TrySetStamina(step),
            HostPlayerScriptStepKind.SetTomorrowRain => TrySetTomorrowRain(step),
            HostPlayerScriptStepKind.ArmCrowNight => TryArmCrowNight(step),
            HostPlayerScriptStepKind.ChestPut => TryDepositToChest(step),
            HostPlayerScriptStepKind.WalkToTile
                or HostPlayerScriptStepKind.Emote
                or HostPlayerScriptStepKind.ChestTake
                or HostPlayerScriptStepKind.AnswerQuestionYes
                or HostPlayerScriptStepKind.Say
                or HostPlayerScriptStepKind.ChatEnter
                or HostPlayerScriptStepKind.ChatOpen
                or HostPlayerScriptStepKind.Sleep => ($"unsupported_coop_step:{step.Kind}", null),
            _ => throw new InvalidOperationException($"Unsupported HostPlayerScriptStepKind: {step.Kind}"),
        };
        if (refusal is not null)
            return refusal;
        settle(step, settledReason!);
        return null;
    }

    private static bool TryReadWholeTile(JsonElement entry, string name, out int value)
    {
        value = 0;
        return entry.TryGetProperty(name, out JsonElement el) && el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out value) && value >= 0;
    }

    internal static (string? Refusal, string? SettledReason) TryClearTile(HostPlayerScriptStep step)
    {
        GameLocation? location = Game1.player.currentLocation;
        if (location is null)
            return ("clear_no_location", null);
        if (!string.IsNullOrEmpty(step.Location) && !LocationMatches(location, step.Location))
            return ("clear_wrong_location", null);
        if (ChebyshevDistance((int)Game1.player.Tile.X, (int)Game1.player.Tile.Y, step.X, step.Y) > 2)
            return ($"clear_out_of_reach:{step.X},{step.Y}", null);
        Vector2 tile = new(step.X, step.Y);
        if (!location.objects.TryGetValue(tile, out StardewValley.Object? obj) || obj is null)
            return ("nothing_to_clear", null);
        string? dropId = obj.IsWeeds()
            ? "(O)771"
            : obj.QualifiedItemId is "(O)294" or "(O)295"
                ? "(O)388"
                : obj.QualifiedItemId is "(O)343" or "(O)450"
                    ? "(O)390"
                    : null;
        if (dropId is null)
            return ("tile_not_clearable", null);
        location.removeObject(tile, showDestroyedObject: false);
        Item? drop = ItemRegistry.Create(dropId, 1);
        if (drop is not null)
            Game1.player.addItemToInventory(drop);
        return (null, "tile_cleared");
    }

    internal static (string? Refusal, string? SettledReason) TryDepositToChest(HostPlayerScriptStep step)
    {
        string[] parts = step.Argument.Split('|');
        if (parts.Length != 2 || parts[0].Length == 0 || parts[1].Length == 0)
            return ("chest_step_invalid", null);
        GameLocation? location = Game1.player.currentLocation;
        if (location is null)
            return ("chest_no_location", null);
        ExecutionManager.StorageContainerResolution resolved = ExecutionManager.ResolveStorageContainerById(location, parts[0]);
        if (!resolved.Resolved)
            return (resolved.RefusalReasonCode ?? "chest_target_changed", null);
        if (ChebyshevDistance((int)Game1.player.Tile.X, (int)Game1.player.Tile.Y, resolved.X, resolved.Y) > 1)
            return ($"container_out_of_reach:{resolved.X},{resolved.Y}", null);
        Chest chest = resolved.Chest!;
        if (ExecutionManager.ReadContainerContentionRefusal(chest) is { } contention)
            return (contention, null);
        if (ExecutionManager.TakeContainerLock(chest, location) is { } lockRefusal)
            return (lockRefusal, null);
        try
        {
            string wanted = ItemRegistry.QualifyItemId(parts[1]);
            Item? carried = Game1.player.Items.FirstOrDefault(item =>
                item is not null
                && item.Stack > 0
                && string.Equals(ItemRegistry.QualifyItemId(item.QualifiedItemId), wanted, StringComparison.Ordinal));
            if (carried is null)
                return ("item_not_in_inventory", null);
            Item one = carried.getOne();
            Item? leftover = chest.addItem(one);
            if (leftover is not null && leftover.Stack > 0)
                return ("chest_full", null);
            carried.Stack -= 1;
            if (carried.Stack <= 0)
                Game1.player.removeItemFromInventory(carried);
            return (null, "chest_deposited");
        }
        finally
        {
            chest.GetMutex().ReleaseLock();
        }
    }

    internal static (string? Refusal, string? SettledReason) TrySetStamina(HostPlayerScriptStep step)
    {
        if (Game1.player is null)
            return ("set_stamina_no_player", null);
        if (step.X > (int)Game1.player.MaxStamina)
            return ($"set_stamina_above_max:{step.X}:{(int)Game1.player.MaxStamina}", null);
        Game1.player.Stamina = step.X;
        return (null, $"stamina_set:{step.X}");
    }

    internal static bool TryNormalizeTomorrowWeather(string? rawWeather, out string normalized)
    {
        normalized = Game1.weather_rain;
        if (string.IsNullOrWhiteSpace(rawWeather))
            return true;
        switch (rawWeather.Trim().ToLowerInvariant())
        {
            case "rain":
                normalized = Game1.weather_rain;
                return true;
            case "green_rain":
                normalized = Game1.weather_green_rain;
                return true;
            case "lightning":
            case "storm":
                normalized = Game1.weather_lightning;
                return true;
            case "sunny":
                normalized = Game1.weather_sunny;
                return true;
            default:
                return false;
        }
    }

    internal static (string? Refusal, string? SettledReason) TrySetTomorrowRain(HostPlayerScriptStep step)
    {
        NetWorldState? worldState = Game1.netWorldState?.Value;
        if (worldState is null)
            return ("set_tomorrow_rain_no_world", null);
        string targetWeather = string.IsNullOrWhiteSpace(step.Argument) ? Game1.weather_rain : step.Argument;
        LocationWeather locationWeather = worldState.GetWeatherForLocation(LocationContexts.DefaultId);
        locationWeather.WeatherForTomorrow = targetWeather;
        Game1.weatherForTomorrow = targetWeather;
        return (null, $"tomorrow_weather_set:{targetWeather}");
    }

    internal static (string? Refusal, string? SettledReason) TryArmCrowNight(HostPlayerScriptStep step)
    {
        Farm? farm = Game1.getFarm();
        if (farm is null)
            return ("arm_crow_night_no_farm", null);
        HostCrowNightFixture.EnsureInstalledForFixture();
        RemoveScarecrows(farm);

        int wantedCount = step.X >= 16 ? step.X : 20;
        SeedCrowTargetCrops(farm, wantedCount);
        int eligibleCount = HostCrowNightFixture.CountEligibleCrops(farm);
        if (eligibleCount < 16)
            return ($"arm_crow_night_insufficient_crops:{eligibleCount}", null);
        int targetDay = (Game1.Date?.TotalDays ?? 1) + 1;
        HostCrowNightFixture.ArmForNextDay(targetDay);
        return (null, $"crow_night_armed:crops={eligibleCount}:targetDay={targetDay}");
    }

    private static void RemoveScarecrows(Farm farm)
    {
        foreach (Vector2 tile in farm.objects.Pairs.Where(pair => pair.Value?.IsScarecrow() == true).Select(pair => pair.Key).ToArray())
            farm.objects.Remove(tile);
    }

    private static void SeedCrowTargetCrops(Farm farm, int wantedCount)
    {
        int eligibleCount = HostCrowNightFixture.CountEligibleCrops(farm);
        if (eligibleCount >= wantedCount || farm.map?.Layers.Count is null or 0)
            return;
        Point door = farm.GetMainFarmHouseEntry();
        int width = farm.map.Layers[0].LayerWidth;
        int height = farm.map.Layers[0].LayerHeight;
        for (int y = Math.Max(4, door.Y + 4); y < Math.Min(height - 3, door.Y + 24) && eligibleCount < wantedCount; y += 1)
        {
            for (int x = Math.Max(4, door.X - 18); x < Math.Min(width - 3, door.X + 18) && eligibleCount < wantedCount; x += 1)
            {
                if (!CanPlantCrowTargetTile(farm, door, x, y)) continue;
                Vector2 tile = new(x, y);
                StardewValley.TerrainFeatures.HoeDirt dirt = FixtureGround.RequireOrMakeSoil(farm, tile);
                StardewValley.Crop crop = new("474", x, y, farm);
                dirt.crop = crop;
                crop.currentPhase.Value = crop.phaseDays.Count > 2 ? 2 : Math.Max(2, crop.phaseDays.Count - 1);
                crop.dayOfCurrentPhase.Value = 0;
                farm.objects.Remove(tile);
                eligibleCount += 1;
            }
        }
    }

    private static bool CanPlantCrowTargetTile(Farm farm, Point door, int x, int y)
    {
        if (Math.Abs(x - door.X) <= 4 && Math.Abs(y - door.Y) <= 5) return false;
        Vector2 tile = new(x, y);
        return !farm.objects.ContainsKey(tile)
            && !farm.terrainFeatures.ContainsKey(tile)
            && !farm.warps.Any(warp => warp.X == x && warp.Y == y)
            && FixtureGround.DescribePaving(farm, x, y) is null
            && ExecutionManager.IsTillableTile(farm, x, y)
            && !farm.IsTileOccupiedBy(tile, ~CollisionMask.Farmers, CollisionMask.None, useFarmerTile: false);
    }

    internal static (string? Refusal, string? SettledReason) TryEquipHat(HostPlayerScriptStep step)
    {
        if (Game1.player is null)
            return ("equip_hat_no_player", null);
        string requestedId = ItemRegistry.QualifyItemId(string.IsNullOrWhiteSpace(step.Argument) ? "(H)4" : step.Argument);
        string targetId = string.Equals(Game1.player.hat.Value?.QualifiedItemId, requestedId, StringComparison.Ordinal)
            ? "(H)0"
            : requestedId;
        if (ItemRegistry.Create(targetId, 1) is not Hat hat)
            return ($"equip_hat_invalid:{targetId}", null);
        Hat? previous = Game1.player.Equip(hat, Game1.player.hat);
        if (previous is not null)
            Game1.player.addItemToInventory(previous);
        return (null, $"hat_equipped:{targetId}");
    }

    internal static int ChebyshevDistance(int x, int y, int otherX, int otherY) =>
        Math.Max(Math.Abs(x - otherX), Math.Abs(y - otherY));

    internal static bool LocationMatches(GameLocation location, string expected) =>
        string.Equals(location.NameOrUniqueName, expected, StringComparison.Ordinal)
        || string.Equals(location.Name, expected, StringComparison.Ordinal);
}
