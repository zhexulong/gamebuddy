using System.Collections.Generic;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// THE EDGE IS THE EVENT; THE LEVEL IS THE WEATHER.
///
/// <para>
/// The defect these tests exist for was measured against the shipped envelope: `HookRule(Point, ActionId, DebounceMs)` carried
/// no edge, and `ConditionHolds` asked a pure level question. With a 1.5 s debounce floor, a card whose rule said
/// `on_weather_rain` or `on_player_nearby` therefore opened a model turn every 1.5 s for as long as the rain fell or the
/// player stood there - the condition never stopped being true, so it never stopped being a candidate.
/// </para>
///
/// <para>
/// The rule now names WHICH CROSSING it answers, the caller passes the crossings it observed this scan, and a rule whose edge
/// was not crossed is not a candidate. A rule that names no edge keeps answering the level, because that is what every card
/// shipped so far means and silently changing it would trade one defect for another.
/// </para>
/// </summary>
public class HookEdgeTests
{
    private static HookEnvelopeFacts Facts(bool rain = false, bool playerNearby = false, bool idle = false) =>
        new(
            ActiveBodySlotCount: 0,
            ActorCanMove: true,
            DispositionKind: "idle",
            HostileMonsterNearby: false,
            TimeOfDay: 900,
            PlayerNearby: playerNearby,
            IdleTick: idle,
            WeatherRain: rain,
            NearFacility: false);

    private static IReadOnlyDictionary<string, long> NothingFired() => new Dictionary<string, long>();

    [Fact]
    public void An_enter_rule_fires_when_the_condition_was_crossed()
    {
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(
            Facts(rain: true),
            new[] { new HookRule("on_weather_rain", "hold_up_item", 1500, HookEdge.Enter) },
            NothingFired(),
            10_000,
            new Dictionary<string, HookEdge> { ["on_weather_rain"] = HookEdge.Enter });

        Assert.True(decision.Launches);
        Assert.Equal("hold_up_item", decision.ActionId);
    }

    [Fact]
    public void The_same_rule_does_not_fire_while_the_condition_only_stays_true()
    {
        // Rain is still falling, but this scan crossed nothing: the turn that already happened is the whole answer.
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(
            Facts(rain: true),
            new[] { new HookRule("on_weather_rain", "hold_up_item", 1500, HookEdge.Enter) },
            NothingFired(),
            10_000,
            new Dictionary<string, HookEdge>());

        Assert.False(decision.Launches);
        Assert.Equal("hook_envelope_no_condition", decision.ReasonCode);
    }

    [Fact]
    public void A_leave_rule_fires_on_the_other_crossing_and_not_on_enter()
    {
        HookRule leave = new("on_player_nearby", "accompany_player", 1500, HookEdge.Leave);

        Assert.False(
            HookSafetyEnvelope.Decide(
                Facts(playerNearby: true),
                new[] { leave },
                NothingFired(),
                10_000,
                new Dictionary<string, HookEdge> { ["on_player_nearby"] = HookEdge.Enter }).Launches);
    }

    [Fact]
    public void A_rule_that_names_no_edge_still_answers_the_level()
    {
        // Every card written before edges existed means this, so it must keep working exactly as it shipped.
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(
            Facts(idle: true),
            new[] { new HookRule("on_idle_tick", "sit_seat", 1500) },
            NothingFired(),
            10_000,
            new Dictionary<string, HookEdge>());

        Assert.True(decision.Launches);
        Assert.Equal("sit_seat", decision.ActionId);
    }

    [Fact]
    public void A_caller_with_no_edge_state_keeps_the_old_behaviour()
    {
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(
            Facts(rain: true),
            new[] { new HookRule("on_weather_rain", "hold_up_item", 1500, HookEdge.Enter) },
            NothingFired(),
            10_000);

        Assert.True(decision.Launches);
    }

    [Fact]
    public void The_first_reading_of_a_point_is_not_a_crossing()
    {
        // A body that starts the session in the rain did not just see the rain start.
        HookSafetyEnvelope.HookEdgeTracker tracker = new();

        Assert.Empty(tracker.Observe(new Dictionary<string, bool> { ["on_weather_rain"] = true }));
        Assert.Empty(tracker.Observe(new Dictionary<string, bool> { ["on_weather_rain"] = true }));
        Assert.Equal(
            HookEdge.Leave,
            tracker.Observe(new Dictionary<string, bool> { ["on_weather_rain"] = false })["on_weather_rain"]);
    }

    [Fact]
    public void The_tracker_reports_both_directions_and_a_reset_forgets_them()
    {
        HookSafetyEnvelope.HookEdgeTracker tracker = new();
        tracker.Observe(new Dictionary<string, bool> { ["on_player_nearby"] = false });

        Assert.Equal(
            HookEdge.Enter,
            tracker.Observe(new Dictionary<string, bool> { ["on_player_nearby"] = true })["on_player_nearby"]);
        Assert.Equal(
            HookEdge.Leave,
            tracker.Observe(new Dictionary<string, bool> { ["on_player_nearby"] = false })["on_player_nearby"]);

        tracker.Reset();
        Assert.Empty(tracker.Observe(new Dictionary<string, bool> { ["on_player_nearby"] = true }));
    }

    [Fact]
    public void Two_rules_on_one_point_see_the_same_crossing()
    {
        // Keyed per point, not per rule: the first reader must not consume the edge the second one needs.
        HookSafetyEnvelope.HookEdgeTracker tracker = new();
        tracker.Observe(new Dictionary<string, bool> { ["on_weather_rain"] = false });
        IReadOnlyDictionary<string, HookEdge> crossed =
            tracker.Observe(new Dictionary<string, bool> { ["on_weather_rain"] = true });

        HookRule first = new("on_weather_rain", "hold_up_item", 1500, HookEdge.Enter);
        HookRule second = new("on_weather_rain", "sit_seat", 1500, HookEdge.Enter);

        Assert.True(HookSafetyEnvelope.Decide(Facts(rain: true), new[] { first, second }, NothingFired(), 10_000, crossed).Launches);
    }

    [Fact]
    public void Idle_tick_crosses_enter_when_work_settles_into_idle()
    {
        HookSafetyEnvelope.HookEdgeTracker tracker = new();
        Assert.Empty(tracker.Observe(new Dictionary<string, bool>
        {
            ["on_idle_tick"] = HookSafetyEnvelope.IsIdleTick(settled: false, disposition: "walking"),
        }));

        IReadOnlyDictionary<string, HookEdge> crossed = tracker.Observe(new Dictionary<string, bool>
        {
            ["on_idle_tick"] = HookSafetyEnvelope.IsIdleTick(settled: true, disposition: "idle"),
        });

        Assert.Equal(HookEdge.Enter, crossed["on_idle_tick"]);
        Assert.False(HookSafetyEnvelope.IsIdleTick(settled: true, disposition: "cutscene"));
    }
}
