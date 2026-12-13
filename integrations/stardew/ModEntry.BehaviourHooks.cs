using System;
using System.Collections.Generic;
using System.Linq;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Monsters;

namespace GameBuddy.Stardew;

/// <summary>
/// The 4-6 Hz half of the behaviour hooks: what the world looks like, whether any rule may act on it, and the one
/// candidate fact that leaves this scan.
///
/// <para>
/// WHY THE SCAN LIVES IN THE MOD. Three of the four boundaries the plan names - a running body slot, a disposition that is
/// not idle, a hostile monster within the safe radius - are readable only on the game thread, and the clock is the game's
/// own. The Host judges the VOCABULARY (which point, which body action, which edge, which debounce); this scan judges the
/// WORLD, at the cadence the plan fixes, and publishes at most one candidate per debounce window.
/// </para>
/// <para>
/// IT NEVER EXECUTES. The candidate is a world fact (`hook_candidate`), and the Host issues the action through the
/// ordinary request path so its ledger and its receipt are the ones a conversation can see. A scan that dispatched
/// natively would be a second execution authority with no receipt, which is exactly the defect this split prevents.
/// </para>
/// </summary>
public sealed partial class ModEntry
{
    /// <summary>The scan period: Stardew's fixed update runs 60 times a second, so every 12th tick is 5 Hz.</summary>
    private const int BehaviourHookScanIntervalTicks = 12;

    /// <summary>How close another creature must be for its hostility to stop the scan.</summary>
    private const float BehaviourHookMonsterRadiusTiles = 6f;

    /// <summary>How close the human must be for `on_player_nearby` to hold.</summary>
    private const float BehaviourHookPlayerRadiusTiles = 3f;

    /// <summary>
    /// One scan, on the world's own tick.
    ///
    /// <para>
    /// EVERY EARLY RETURN IS A STATED REASON rather than a silent skip: no rules, not the beat, no world, no session. The
    /// envelope's own refusals are logged at Trace with their evidence, so a card that never acts can be read back as
    /// "curfew", "body busy" or "debounced" instead of as nothing at all.
    /// </para>
    /// </summary>
    private void AdvanceBehaviourHooks(ScreenEmbodimentState state)
    {
        if (!this.behaviourHookScan.HasRules) return;
        if (this.tickCounter % BehaviourHookScanIntervalTicks != 0) return;
        if (!this.IsConfiguredAiScreen(out Farmer? actor, out string screenReason) || actor is null)
        {
            this.Monitor.Log($"GameBuddy behaviour hook scan skipped: {screenReason}.", LogLevel.Trace);
            return;
        }

        BridgeSession? session = state.BridgeSession;
        if (session is null) return;

        HookEnvelopeFacts facts = this.ReadBehaviourHookFacts(actor, state);
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        HookLaunchDecision decision = this.behaviourHookScan.Advance(facts, nowMs);
        if (!decision.Launches || decision.ActionId is null || decision.Point is null)
        {
            this.Monitor.Log(
                $"GameBuddy behaviour hook scan held: {decision.ReasonCode} ({decision.Evidence}).",
                LogLevel.Trace
);
            return;
        }

        // THE CANDIDATE NAMES THE RULE THAT WON, so the Host can issue exactly that action and the conversation can say
        // which condition it answered. The event id carries the tick, so two identical candidates in one window cannot
        // dedupe into one fact.
        string eventId = $"hook_candidate_{Game1.player.UniqueMultiplayerID}_{Game1.ticks}_{decision.ActionId}";
        string payloadJson = $"{{\"actionId\":\"{decision.ActionId}\",\"point\":\"{decision.Point}\",\"evidence\":\"{decision.Evidence}\"}}";
        // NAMED ARGUMENTS, because `semanticKind` is the word the Host's wake-classification census reads out of this
        // source (`event-pump-wake-classification.test.ts` scans the Mod for `kind: "..."`): a positional call publishes
        // the fact to the wire and says nothing the census can find.
        var fact = new BridgeWorldFact(
            EventId: eventId,
            SourceEventId: eventId,
            Kind: "hook_candidate",
            ObservedTick: Game1.ticks,
            GameTime: (Game1.timeOfDay >= 0 ? Game1.timeOfDay : 600).ToString("D4"),
            Revision: session.CurrentRevision,
            PayloadJson: payloadJson,
            DeduplicationKey: eventId
        );
        if (!session.TryCreateWorldFactEvent(fact))
            this.Monitor.Log($"GameBuddy behaviour hook candidate not delivered: eventId={eventId}.", LogLevel.Trace);
    }

    /// <summary>
    /// The world as the envelope may see it.
    ///
    /// <para>
    /// THE SLOT COUNT IS A PRESENCE, NOT A NUMBER. `IsSettled` is the same set the admission path refuses on, so the
    /// envelope's "is any slot busy" question is answered by one boolean rather than by a count it would have to keep in
    /// step with a table it does not own.
    /// </para>
    /// <para>
    /// `nearFacility` IS ALWAYS FALSE TODAY, and that is stated rather than hidden: no facility-proximity reader exists in
    /// this Mod, so a rule on that point never holds. The alternative - reporting every machine as "near" - would fire
    /// rules whose condition was never measured.
    /// </para>
    /// </summary>
    private HookEnvelopeFacts ReadBehaviourHookFacts(Farmer actor, ScreenEmbodimentState state)
    {
        bool settled = state.Executions?.IsBodySettled ?? true;
        string disposition = ExecutionManager
            .ProjectDispositionKind(WorldModel.Classify(WorldModel.ReadFacts(actor)).Kind)
            .ToString()
            .ToLowerInvariant();
        Farmer? human = Game1.MasterPlayer is { } master && master.UniqueMultiplayerID != actor.UniqueMultiplayerID
            ? master
            : null;
        bool monsterNearby =
            actor.currentLocation?.characters?.OfType<Monster>().Any(
                (monster) => Vector2.Distance(monster.Tile, actor.Tile) <= BehaviourHookMonsterRadiusTiles
            ) == true;
        bool playerNearby = human is not null
            && human.currentLocation == actor.currentLocation
            && Vector2.Distance(human.Tile, actor.Tile) <= BehaviourHookPlayerRadiusTiles;

        return new HookEnvelopeFacts(
            ActiveBodySlotCount: settled ? 0 : 1,
            ActorCanMove: actor.CanMove,
            DispositionKind: disposition,
            HostileMonsterNearby: monsterNearby,
            TimeOfDay: Game1.timeOfDay,
            PlayerNearby: playerNearby,
            IdleTick: this.behaviourHookScan.StabilizeIdleTick(HookSafetyEnvelope.IsIdleTick(settled, disposition), actor.currentLocation?.NameOrUniqueName),
            WeatherRain: Game1.isRaining,
            NearFacility: false);
    }

    /// <summary>
    /// One pushed hook table. The Host judged the vocabulary before sending it (`host/src/behaviour-hooks.ts`), so this
    /// handler applies it verbatim and answers nothing: an empty list is a statement that the card has no hooks, not an
    /// absent frame, and the scan stops with it.
    /// </summary>
    private string? HandleFarmhandBehaviourHooks(ScreenEmbodimentState state, string json, string? correlationId)
    {
        if (!BridgeProtocol.TryDeserializeFarmhandBehaviourHooks(json, out BridgeEnvelope<FarmhandBehaviourHooks>? envelope, out string parseReason)
            || envelope?.Payload is null)
        {
            this.Monitor.Log($"GameBuddy rejected a malformed Farmhand behaviour-hooks push: {parseReason}.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, parseReason);
        }

        if (!BridgeProtocol.TryBuildBehaviourHookRules(envelope.Payload, out List<HookRule> rules, out string? refusalCode))
        {
            this.Monitor.Log($"GameBuddy refused Farmhand behaviour-hooks push: {refusalCode}.", LogLevel.Warn);
            return this.SerializeError(state, correlationId, refusalCode ?? "invalid_farmhand_behaviour_hooks");
        }

        this.behaviourHookScan.Apply(rules);
        this.Monitor.Log($"GameBuddy applied {rules.Count} behaviour hook(s) from the Host.", LogLevel.Info);
        return null;
    }
}
