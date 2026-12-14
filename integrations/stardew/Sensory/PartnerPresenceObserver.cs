using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// Reads teammate presence live during light observations and publishes a compact
/// <c>partner_presence_changed</c> cue whenever outfit, exertion, location, or witnessed events change.
/// </summary>
internal sealed class PartnerPresenceObserver
{
    private const int ScanIntervalTicks = 60;
    private BridgeSession? lastSession;
    private string? lastSignature;

    internal static BridgeSnapshot WithLiveOtherFarmers(BridgeSnapshot snapshot)
    {
        Farmer? liveActor = Game1.player;
        if (liveActor is null || liveActor.currentLocation is null) return snapshot;
        IReadOnlyList<BridgeOtherFarmerTarget> liveOtherFarmers =
            FarmhandTargetDiscovery.DiscoverOtherFarmers(liveActor, out int liveOtherFarmersOmitted);
        return snapshot with
        {
            OtherFarmers = liveOtherFarmers,
            OtherFarmersOmitted = liveOtherFarmersOmitted,
        };
    }

    internal static bool HasPresenceChangedSince(BridgeSnapshot snapshot)
    {
        Farmer? liveActor = Game1.player;
        if (liveActor is null || liveActor.currentLocation is null) return false;
        IReadOnlyList<BridgeOtherFarmerTarget> liveRows =
            FarmhandTargetDiscovery.DiscoverOtherFarmers(liveActor, out int liveOmitted);
        string liveSignature = BuildOtherFarmersPresenceSignature(liveRows, liveOmitted);
        string cachedSignature = BuildOtherFarmersPresenceSignature(
            snapshot.OtherFarmers ?? Array.Empty<BridgeOtherFarmerTarget>(),
            snapshot.OtherFarmersOmitted ?? 0);
        return !string.Equals(liveSignature, cachedSignature, StringComparison.Ordinal);
    }

    internal void Advance(long observedTick, int timeOfDay, BridgeSession? session, IMonitor? monitor)
    {
        if (observedTick % ScanIntervalTicks != 0) return;
        Farmer? actor = Game1.player;
        if (session is null || !session.CanPublishWorldFact || actor is null || actor.currentLocation is null)
        {
            this.lastSession = null;
            this.lastSignature = null;
            return;
        }
        if (!ReferenceEquals(this.lastSession, session))
        {
            this.lastSession = session;
            this.lastSignature = null;
        }
        IReadOnlyList<BridgeOtherFarmerTarget> rows = FarmhandTargetDiscovery.DiscoverOtherFarmers(actor, out int omitted);
        string signature = BuildOtherFarmersPresenceSignature(rows, omitted);
        if (this.lastSignature is null)
        {
            this.lastSignature = signature;
            return;
        }
        if (string.Equals(this.lastSignature, signature, StringComparison.Ordinal)) return;
        this.lastSignature = signature;
        string eventId = $"partner_presence_{observedTick}";
        var fact = new BridgeWorldFact(
            EventId: eventId,
            SourceEventId: eventId,
            Kind: "partner_presence_changed",
            ObservedTick: observedTick,
            GameTime: timeOfDay.ToString("D4"),
            Revision: session.CurrentRevision,
            PayloadJson: "{}",
            DeduplicationKey: eventId);
        if (!session.TryCreateWorldFactEvent(fact))
            monitor?.Log($"GameBuddy partner presence cue skipped: eventId={eventId}.", LogLevel.Trace);
    }

    internal static string BuildOtherFarmersPresenceSignature(
        IReadOnlyList<BridgeOtherFarmerTarget> rows,
        int omitted)
    {
        if (rows.Count == 0 && omitted == 0) return "empty";
        var parts = new string[rows.Count];
        for (int index = 0; index < rows.Count; index++)
        {
            BridgeOtherFarmerTarget row = rows[index];
            string witnesses = row.WitnessedNpcEvents is null || row.WitnessedNpcEvents.Count == 0
                ? string.Empty
                : string.Join(",", row.WitnessedNpcEvents.Select(ev => $"{ev.Kind}:{ev.NpcName}"));
            parts[index] = string.Join(
                "|",
                row.PlayerId,
                row.Location,
                row.HatDisplayName ?? string.Empty,
                row.ShirtDisplayName ?? string.Empty,
                row.PantsDisplayName ?? string.Empty,
                row.BootsDisplayName ?? string.Empty,
                row.StaminaBand ?? string.Empty,
                string.Equals(row.Doing, "sitting", StringComparison.Ordinal) ? "sitting" : string.Empty,
                witnesses);
        }
        return $"{omitted}:{string.Join(";", parts)}";
    }
}
