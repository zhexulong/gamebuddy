using GameBuddy.Stardew.Core.Models;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Locations;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    internal BridgeSnapshot CreateFullBridgeSnapshot(out BridgeObservationServed served)
    {
        BridgeSnapshot fresh = this.CreateBridgeSnapshot();
        served = new BridgeObservationServed("full_census", null, fresh.Revision, Game1.player?.currentLocation?.NameOrUniqueName);
        return fresh;
    }

    internal BridgeSnapshot CreateLightBridgeSnapshot(out BridgeObservationServed served)
    {
        BridgeSnapshot? full = this.CreateLightBridgeObservation(null, out _, out served);
        return full!;
    }

    internal BridgeSnapshot? CreateLightBridgeObservation(
        long? knownSpatialRevision,
        out BridgeSnapshotDelta? delta,
        out BridgeObservationServed served)
    {
        delta = null;
        SpatialReading? reuse = this.fullObservation;
        string? refusal = reuse is null ? "no_cached_observation" : this.SpatialReuseRefusal(reuse.Value);
        string? locationId = Game1.player?.currentLocation?.NameOrUniqueName;
        if (reuse is null || refusal is not null)
        {
            BridgeSnapshot fresh = this.CreateBridgeSnapshot();
            served = new BridgeObservationServed("full_fallback", refusal, fresh.Revision, locationId);
            return fresh;
        }
        long baseRevision = reuse.Value.Snapshot.Revision;
        served = new BridgeObservationServed("body_reused", null, baseRevision, locationId);
        if (knownSpatialRevision.HasValue && knownSpatialRevision.Value == baseRevision && !Sensory.PartnerPresenceObserver.HasPresenceChangedSince(reuse.Value.Snapshot))
        {
            delta = this.CreateBridgeBodyDelta(baseRevision);
            return null;
        }
        return this.CreateBridgeSnapshot(reuse.Value.Snapshot);
    }

    private BridgeSnapshotDelta CreateBridgeBodyDelta(long spatialRevision)
    {
        Farmer? player = Game1.player;
        FarmhandCapabilityPublication capabilityPublication = this.capabilityPublicationProvider();
        IReadOnlyList<string> advertisedCapabilities = capabilityPublication.CapabilitySet.AdvertisedCapabilityIds;
        if (player is null)
            return BridgeSnapshotDelta.FromSnapshot(CreateWorldNotReadyBridgeSnapshot(capabilityPublication), spatialRevision);
        IReadOnlyList<Point> pendingLevelUpPairs = PendingLevelUpPairs(
            player,
            WorldModel.AskingLevelUpMenu(Game1.activeClickableMenu));
        return new BridgeSnapshotDelta(
            Revision: this.revision,
            SpatialRevision: spatialRevision,
            Location: LocationLabel(player.currentLocation),
            Tile: new BridgeTile(player.Tile.X, player.Tile.Y),
            Stamina: player.Stamina,
            Exhausted: player.exhausted.Value,
            Health: player.health,
            CurrentTool: DescribeTool(player.CurrentTool),
            InventorySlots: player.Items.Count,
            Actionable: player.CanMove && Game1.activeClickableMenu is null && !Game1.eventUp,
            Capabilities: advertisedCapabilities,
            CatalogRevision: FarmhandActionSurfacePublication.CatalogRevision,
            EnabledActionIds: capabilityPublication.EnabledActionIds,
            ActiveExecution: this.DescribeActiveExecution(),
            TimeOfDay: Game1.timeOfDay,
            DayOfMonth: Game1.Date?.DayOfMonth ?? 0,
            SeasonIndex: Game1.Date?.SeasonIndex ?? 0,
            Year: Game1.Date?.Year ?? 0,
            MineLevel: Game1.currentLocation is MineShaft mineShaftHere ? mineShaftHere.mineLevel : (int?)null,
            DeepestMineLevel: MineDepthWire.DeepestFloor(player.deepestMineLevel),
            Weather: ProjectWeather(),
            PresentationLocale: string.Empty,
            DiscoveryRadius: TargetDiscoveryRadius,
            ActorDispositionKind: WorldModel.KindForWire(this.disposition.Kind),
            ActorDispositionDetail: WorldModel.PublishedDetail(this.disposition),
            ActorDispositionActionOwned: this.disposition.ModalActionOwned,
            AcceptedDailyQuest: advertisedCapabilities.Contains("accept_daily_quest", StringComparer.Ordinal) ? Game1.player.acceptedDailyQuest.Value : null,
            PendingLevelUps: DescribePendingLevelUps(pendingLevelUpPairs),
            PendingLevelUpChoices: DescribePendingLevelUpChoices(player, pendingLevelUpPairs),
            PendingLevelUpRecipes: LevelUpRecipeDiscovery.DescribePending(pendingLevelUpPairs),
            Professions: DescribeProfessions(player),
            CurrentToolSlot: player.CurrentToolIndex,
            CurrentToolSlotItem: DescribeSlotItem(player.Items, player.CurrentToolIndex),
            SleepAdmitsHere: SleepAndAdvanceDayLifecycle.HomeOf(player.currentLocation) is not null,
            FishingAdmitsHere: player.currentLocation?.canFishHere(),
            Money: player.Money, LocationDisplayName: DeclaredLocationName(player.currentLocation), LocationId: player.currentLocation?.NameOrUniqueName,
            MaxStamina: player.MaxStamina, MaxHealth: player.maxHealth);
    }
}
