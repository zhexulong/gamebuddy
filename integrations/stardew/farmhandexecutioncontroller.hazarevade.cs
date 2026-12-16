using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Monsters;
using StardewValley.Pathfinding;

namespace GameBuddy.Stardew;

internal sealed partial class ExecutionManager
{
    private const int HazardThreatTiles = HazardEvadePolicy.DangerRadiusTiles;
    private const int HazardEvadeReplanStallTicks = 6;
    private const int HazardTelemetryStrideTicks = 1;
    private int lastCombatObservedHealth = -1;

    private void UpdateHazardEvade()
    {
        Farmer? actor = Game1.player;
        GameLocation? location = actor?.currentLocation;
        if (actor is null || location is null)
            return;

        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        List<Monster> hostiles = HostileMonstersNear(location, actor, threatTiles: 6);
        this.EmitCombatTelemetry(actor, hostiles, nowMs, hazard: null, candidate: null, preempted: null, eventName: null);

        LocalHazardEvadeSpec? existing = this.slots.HazardEvade.Peek();
        if (existing is not null)
        {
            LocalHazardEvadeSpec active = existing;
            if (!string.Equals(active.Location, location.NameOrUniqueName, StringComparison.Ordinal)
                || !HostileMonstersNear(location, actor, HazardThreatTiles).Any())
            {
                StopHazardEvadeMovement(active);
                this.slots.HazardEvade.Clear();
                this.revision++;
                this.EmitCombatTelemetry(actor, hostiles, nowMs, active, active.Chosen, null, "hazard_evade_settled");
                return;
            }

            int tileX = actor.TilePoint.X;
            int tileY = actor.TilePoint.Y;
            int stalled = tileX == active.LastTileX && tileY == active.LastTileY ? active.StallTicks + 1 : 0;
            bool replan = active.Controller is null || stalled >= HazardEvadeReplanStallTicks;
            if (replan)
            {
                HazardEvadeVerdict verdict = PlanHazardEvade(actor, location, hostiles);
                if (!verdict.Evaded || verdict.Chosen is not { } chosen || verdict.Path.Count == 0)
                {
                    StopHazardEvadeMovement(active);
                    this.slots.HazardEvade.Clear();
                    this.revision++;
                    this.EmitCombatTelemetry(actor, hostiles, nowMs, active, null, null, "hazard_evade_no_safe_cell");
                    return;
                }

                PathFindController? controller = InstallHazardEvadePath(location, actor, verdict.Path);
                this.slots.HazardEvade.Assign(active with
                {
                    Chosen = chosen,
                    MonsterTiles = hostiles.Select(MonsterTile).ToArray(),
                    Path = verdict.Path,
                    Controller = controller,
                    StallTicks = 0,
                    LastTileX = tileX,
                    LastTileY = tileY,
                });
                this.EmitCombatTelemetry(actor, hostiles, nowMs, this.slots.HazardEvade.Peek(), chosen, null, "hazard_evade_replan");
                return;
            }

            this.slots.HazardEvade.Assign(active with { StallTicks = stalled, LastTileX = tileX, LastTileY = tileY });
            return;
        }

        if (!this.IsPlayerActionableNow())
            return;
        if (this.disposition.Kind is ActorDispositionKind.Event or ActorDispositionKind.PassOut)
            return;
        if (this.slots.BombFuse.Peek() is not null)
            return;
        if (!HostileMonstersNear(location, actor, HazardThreatTiles).Any())
            return;

        CombatBodyClaim requester = CombatBodyArbitration.ClaimFor(CombatBodySlotKind.HazardEvade);
        CombatBodyClaim? holder = this.HazardEvadeHolderClaim(out string? holderName);
        if (CombatBodyArbitration.ArbitrateOwnership(requester, holder) != CombatBodyArbitrationDecision.Preempt)
            return;

        HazardEvadeVerdict plan = PlanHazardEvade(actor, location, hostiles);
        if (!plan.Evaded || plan.Chosen is not { } safeTile || plan.Path.Count == 0)
        {
            this.EmitCombatTelemetry(actor, hostiles, nowMs, null, plan.Chosen, null, "hazard_evade_no_safe_cell");
            return;
        }

        string? preempted = null;
        if (this.HasBodyWork())
        {
            LocalExecutionReceipt cancelled = this.CancelActiveExecution("combat_interrupted");
            preempted = string.IsNullOrEmpty(cancelled.ExecutionId) ? "body_work" : cancelled.ExecutionId;
            if (!this.slots.IsSettled)
                return;
        }

        PathFindController? hazardController = InstallHazardEvadePath(location, actor, plan.Path);
        var spec = new LocalHazardEvadeSpec(
            ExecutionId: $"hazard_evade_{this.tick}",
            Location: location.NameOrUniqueName,
            StartedTick: this.tick,
            Chosen: safeTile,
            MonsterTiles: hostiles.Select(MonsterTile).ToArray())
        {
            Path = plan.Path,
            Controller = hazardController,
            LastTileX = actor.TilePoint.X,
            LastTileY = actor.TilePoint.Y,
            HolderName = holderName,
        };
        this.slots.HazardEvade.Assign(spec);
        this.revision++;
        this.EmitCombatTelemetry(actor, hostiles, nowMs, spec, safeTile, preempted, "hazard_evade_start");
    }

    private bool HasBodyWork() =>
        this.slots.Navigate.Peek() is not null
        || this.slots.Travel.Peek() is not null
        || this.slots.Active.Peek() is not null
        || this.slots.ToolApproach.Peek() is not null
        || this.controller.HasActiveExecution;

    private CombatBodyClaim? HazardEvadeHolderClaim(out string? holderName)
    {
        holderName = null;
        if (this.slots.BombFuse.Peek() is not null) { holderName = "BombFuse"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.BombFuse, cancelSafe: false); }
        if (this.slots.DayAdvance.Peek() is not null) { holderName = "DayAdvance"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.DayAdvance, cancelSafe: false); }
        if (this.slots.MountTransport.Peek() is not null) { holderName = "MountTransport"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.MountTransport, cancelSafe: false); }
        if (this.slots.BusRide.Peek() is not null) { holderName = "BusRide"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.BusRide, cancelSafe: false); }
        if (this.slots.ToolSwing.Peek() is not null) { holderName = "ToolSwing"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ToolSwing, cancelSafe: false); }
        if (this.slots.ItemUse.Peek() is not null) { holderName = "ItemUse"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ItemUse, cancelSafe: false); }
        if (this.slots.Fishing.Peek() is not null) { holderName = "Fishing"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Fishing, cancelSafe: false); }
        if (this.slots.ItemPickup.Peek() is not null) { holderName = "ItemPickup"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ItemPickup, cancelSafe: false); }
        if (this.slots.PedestalTaking.Peek() is not null) { holderName = "PedestalTaking"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.PedestalTaking, cancelSafe: false); }
        if (this.slots.ContainerLock.Peek() is not null) { holderName = "ContainerLock"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ContainerLock, cancelSafe: false); }
        if (this.slots.Pet.Peek() is not null) { holderName = "Pet"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Pet, cancelSafe: false); }
        if (this.slots.AnimalProduct.Peek() is not null) { holderName = "AnimalProduct"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.AnimalProduct, cancelSafe: false); }
        if (this.slots.Navigate.Peek() is not null) { holderName = "Navigate"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Navigate); }
        if (this.slots.Travel.Peek() is not null) { holderName = "Travel"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Travel); }
        if (this.slots.Active.Peek() is not null) { holderName = "Active"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Active); }
        if (this.slots.ToolApproach.Peek() is not null) { holderName = "ToolApproach"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.ToolApproach); }
        if (this.controller.HasActiveExecution) { holderName = "Controller"; return CombatBodyArbitration.ClaimFor(CombatBodySlotKind.Active); }
        return null;
    }

    private HazardEvadeVerdict PlanHazardEvade(Farmer actor, GameLocation location, IReadOnlyCollection<Monster> hostiles)
    {
        var monsterTiles = new HashSet<TilePoint>(hostiles.Select(MonsterTile));
        return HazardEvadePolicy.Decide(
            new TilePoint(actor.TilePoint.X, actor.TilePoint.Y),
            monsterTiles,
            tile => StardewBodyController.IsStandableTile(location, actor, new Vector2(tile.X, tile.Y)));
    }

    private static List<Monster> HostileMonstersNear(GameLocation location, Farmer actor, int threatTiles)
    {
        var result = new List<Monster>();
        int actorX = actor.TilePoint.X;
        int actorY = actor.TilePoint.Y;
        foreach (Monster monster in location.characters.OfType<Monster>())
        {
            if (monster.Health <= 0 || monster.DamageToFarmer <= 0) continue;
            if (Math.Max(Math.Abs(monster.TilePoint.X - actorX), Math.Abs(monster.TilePoint.Y - actorY)) <= threatTiles)
                result.Add(monster);
        }
        return result;
    }

    private static TilePoint MonsterTile(Monster monster) => new(monster.TilePoint.X, monster.TilePoint.Y);

    private static PathFindController? InstallHazardEvadePath(GameLocation location, Farmer actor, IReadOnlyList<TilePoint> path)
    {
        if (path.Count == 0) return null;
        var steps = new Stack<Point>();
        for (int index = path.Count - 1; index >= 0; index--)
            steps.Push(new Point(path[index].X, path[index].Y));
        TilePoint goal = path[^1];
        var controller = new PathFindController(steps, location, actor, new Point(goal.X, goal.Y));
        actor.controller = controller;
        return controller;
    }

    private static void StopHazardEvadeMovement(LocalHazardEvadeSpec evade)
    {
        if (evade.Controller is not null && ReferenceEquals(Game1.player.controller, evade.Controller))
            Game1.player.controller = null;
        Game1.player.Halt();
    }

    private void EmitCombatTelemetry(
        Farmer actor,
        IReadOnlyList<Monster> monsters,
        long nowMs,
        LocalHazardEvadeSpec? hazard,
        TilePoint? candidate,
        string? preempted,
        string? eventName)
    {
        bool healthChanged = this.lastCombatObservedHealth >= 0 && this.lastCombatObservedHealth != actor.health;
        int healthBefore = this.lastCombatObservedHealth;
        this.lastCombatObservedHealth = actor.health;
        if (monsters.Count == 0 && hazard is null && !healthChanged && eventName is null)
            return;
        if (eventName is null && !healthChanged && this.tick % HazardTelemetryStrideTicks != 0)
            return;
        string summary = string.Join("|", monsters.Select(monster =>
            $"{monster.GetType().Name}@{monster.TilePoint.X},{monster.TilePoint.Y}:hp={monster.Health}:dmg={monster.DamageToFarmer}"));
        string safe = candidate is { } tile ? $"{tile.X},{tile.Y}" : "none";
        string chosen = hazard?.Chosen is { } chosenTile ? $"{chosenTile.X},{chosenTile.Y}" : "none";
        string kind = healthChanged && eventName is null ? "damage_event" : eventName ?? "monster_summary";
        this.monitor.Log(
            $"[combat-telemetry] event={kind};tick={this.tick};at={nowMs};location={actor.currentLocation?.NameOrUniqueName ?? "none"};tile={actor.TilePoint.X},{actor.TilePoint.Y};health={healthBefore}->{actor.health};monsters={summary};candidate={safe};chosen={chosen};preempted={preempted ?? "none"};holder={hazard?.HolderName ?? "none"}",
            StardewModdingAPI.LogLevel.Info);
    }
}

internal sealed record LocalHazardEvadeSpec(
    string ExecutionId,
    string Location,
    int StartedTick,
    TilePoint Chosen,
    TilePoint[] MonsterTiles)
{
    internal IReadOnlyList<TilePoint> Path { get; init; } = Array.Empty<TilePoint>();
    internal PathFindController? Controller { get; init; }
    internal int LastTileX { get; init; } = int.MinValue;
    internal int LastTileY { get; init; } = int.MinValue;
    internal int StallTicks { get; init; }
    internal string? HolderName { get; init; }
}
