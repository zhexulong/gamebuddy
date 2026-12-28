using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

public sealed class BridgeSnapshotMaximaTests
{
    [Fact]
    public void Snapshot_MaxStaminaAndMaxHealthRoundTripAndOmitWhenUnmeasured()
    {
        var snapshot = new BridgeSnapshot(
            Revision: 4,
            Location: "Farm",
            Tile: new BridgeTile(10f, 11f),
            Stamina: 254f,
            Exhausted: false,
            Health: 45,
            CurrentTool: null,
            InventorySlots: 12,
            Actionable: true,
            Capabilities: Array.Empty<string>(),
            CatalogRevision: 1,
            EnabledActionIds: Array.Empty<string>(),
            ActiveExecution: null,
            Warps: null,
            DoorTargets: null,
            SoilTiles: null,
            ToolSlots: null,
            WateringCanFacts: null,
            RefillWateringCanTargets: null,
            ItemTargets: null,
            CropTargets: null,
            PetBowlTargets: null,
            SlimeHutchTroughTargets: null,
            SeedTargets: null,
            FertilizerTargets: null,
            WoodFenceTargets: null,
            WoodFenceResultTargets: null,
            CrabPotPlacementTargets: null,
            CrabPotResultTargets: null,
            CrabPotTargets: null,
            BaitCrabPotResultTargets: null,
            DebrisTargets: null,
            RockSourceTargets: null,
            HoeDirtTargets: null,
            ArtifactSpotTargets: null,
            ArtifactSpotResultTargets: null,
            ArtifactSpotFarmSourceCount: null,
            MachineTargets: null,
            TreeChopSourceTargets: null,
            TreeChopResultTargets: null,
            TreeSaplingTargets: null,
            WeedTargets: null,
            GrassTargets: null,
            CaskTargets: null,
            MannequinTargets: null,
            SignTargets: null,
            SiloTargets: null,
            LanternSlots: null,
            NpcRelationshipTargets: null,
            VillagerWhereabouts: null,
            HarvestWhereabouts: null,
            WateringWhereabouts: null,
            PetTargets: null,
            AnimalProductTargets: null,
            FeedTroughTargets: null,
            Chests: null,
            ChestsSummary: null,
            InventoryItemFacts: null,
            FoodTargets: null,
            ShippingBinTargets: null,
            CraftingRecipeTargets: null,
            CookingRecipeTargets: null,
            CookingStationTargets: null,
            MinecartTargets: null,
            MineElevatorFloorTargets: null,
            ShopTargets: null,
            BushTargets: null,
            FruitTreeTargets: null,
            PedestalTargets: null,
            FenceGateTargets: null,
            TimeOfDay: 600,
            DayOfMonth: 1,
            SeasonIndex: 0,
            Year: 1,
            MineLevel: null,
            DeepestMineLevel: null,
            Weather: "sunny",
            PresentationLocale: "en-US",
            DiscoveryRadius: 6,
            MaxStamina: 270,
            MaxHealth: 120);

        BridgeProtocol.TrySerialize(snapshot, out string json, out string reason).Should().BeTrue(reason);
        using (JsonDocument document = JsonDocument.Parse(json))
        {
            document.RootElement.GetProperty("maxStamina").GetInt32().Should().Be(270);
            document.RootElement.GetProperty("maxHealth").GetInt32().Should().Be(120);
        }

        BridgeSnapshot withoutMaxima = snapshot with { MaxStamina = null, MaxHealth = null };
        BridgeProtocol.TrySerialize(withoutMaxima, out string withoutMaximaJson, out string withoutMaximaReason).Should().BeTrue(withoutMaximaReason);
        using (JsonDocument document = JsonDocument.Parse(withoutMaximaJson))
        {
            document.RootElement.TryGetProperty("maxStamina", out _).Should().BeFalse("maxStamina is omitted when unmeasured");
            document.RootElement.TryGetProperty("maxHealth", out _).Should().BeFalse("maxHealth is omitted when unmeasured");
        }

        BridgeSnapshotDelta delta = BridgeSnapshotDelta.FromSnapshot(snapshot, spatialRevision: 7);
        delta.MaxStamina.Should().Be(270);
        delta.MaxHealth.Should().Be(120);
        BridgeProtocol.TrySerialize(delta, out string deltaJson, out string deltaReason).Should().BeTrue(deltaReason);
        using (JsonDocument document = JsonDocument.Parse(deltaJson))
        {
            document.RootElement.GetProperty("maxStamina").GetInt32().Should().Be(270);
            document.RootElement.GetProperty("maxHealth").GetInt32().Should().Be(120);
        }
    }
}
