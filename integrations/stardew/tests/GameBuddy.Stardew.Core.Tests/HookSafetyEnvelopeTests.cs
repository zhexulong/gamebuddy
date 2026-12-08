using System;
using System.Collections.Generic;
using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// Gate A's runtime half: the boundary classes that must produce strictly zero launches, the fixed-priority arbitration,
/// the per-rule debounce, and the one-frame yield.
///
/// <para>
/// Every case here is one of the plan's required red proofs, written so the failure names the boundary that moved:
/// "a rule may not fire at the curfew" is asserted as a specific reason code, not as "no action happened".
/// </para>
/// </summary>
public sealed class HookSafetyEnvelopeTests
{
    private static readonly HookRule Seat = new("on_idle_tick", "sit_seat", 5_000);
    private static readonly HookRule Emote = new("on_player_nearby", "express_emote", 5_000);

    private static HookEnvelopeFacts Safe(int timeOfDay = 900) =>
        new(
            ActiveBodySlotCount: 0,
            ActorCanMove: true,
            DispositionKind: "idle",
            HostileMonsterNearby: false,
            TimeOfDay: timeOfDay,
            PlayerNearby: false,
            IdleTick: true,
            WeatherRain: false,
            NearFacility: false);

    private static readonly IReadOnlyDictionary<string, long> NeverFired = new Dictionary<string, long>(StringComparer.Ordinal);

    [Fact]
    public void A_busy_body_slot_refuses_every_rule_whatever_the_card_says()
    {
        HookEnvelopeFacts facts = Safe() with { ActiveBodySlotCount = 1 };
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(facts, new[] { Seat }, NeverFired, 10_000);

        decision.Launches.Should().BeFalse();
        decision.ReasonCode.Should().Be("hook_envelope_body_busy");
        decision.ActionId.Should().BeNull();
    }

    [Fact]
    public void The_three_other_danger_boundaries_each_refuse_by_name()
    {
        // A dialogue box, a cutscene, a shop: any non-idle disposition is the same refusal with its kind in the code.
        HookLaunchDecision modal = HookSafetyEnvelope.Decide(Safe() with { DispositionKind = "modal" }, new[] { Seat }, NeverFired, 1);
        modal.ReasonCode.Should().Be("hook_envelope_disposition_modal");

        HookLaunchDecision monster = HookSafetyEnvelope.Decide(Safe() with { HostileMonsterNearby = true }, new[] { Seat }, NeverFired, 1);
        monster.ReasonCode.Should().Be("hook_envelope_monster_nearby");

        HookLaunchDecision curfew = HookSafetyEnvelope.Decide(Safe(timeOfDay: HookSafetyEnvelope.CurfewMinute), new[] { Seat }, NeverFired, 1);
        curfew.ReasonCode.Should().Be("hook_envelope_curfew");

        HookLaunchDecision frozen = HookSafetyEnvelope.Decide(Safe() with { ActorCanMove = false }, new[] { Seat }, NeverFired, 1);
        frozen.ReasonCode.Should().Be("hook_envelope_cannot_move");
    }

    [Fact]
    public void The_boundary_order_names_the_one_that_decided()
    {
        // A plan running at 22:30 with a monster nearby: the FIRST boundary is the reason, so the reader knows which one
        // to open rather than which three were true.
        HookEnvelopeFacts facts = Safe(timeOfDay: 2_230) with
        {
            ActiveBodySlotCount = 2,
            HostileMonsterNearby = true,
            DispositionKind = "modal",
        };

        HookSafetyEnvelope.BoundaryRefusal(facts).Should().Be("hook_envelope_body_busy");
    }

    [Fact]
    public void The_envelope_launches_the_only_rule_whose_condition_holds()
    {
        HookLaunchDecision decision = HookSafetyEnvelope.Decide(Safe(), new[] { Seat, Emote }, NeverFired, 10_000);

        decision.Launches.Should().BeTrue();
        decision.ActionId.Should().Be("sit_seat");
        decision.ReasonCode.Should().Be("hook_launched");
        decision.Evidence.Should().Contain($"scan_hz={HookSafetyEnvelope.ScanHz}");
    }

    [Fact]
    public void Two_rules_whose_conditions_hold_resolve_to_one_winner_by_fixed_point_priority()
    {
        HookEnvelopeFacts facts = Safe() with { PlayerNearby = true, IdleTick = true, WeatherRain = true, NearFacility = true };
        HookRule[] rules =
        {
            new("on_idle_tick", "sit_seat", 1_000),
            new("on_weather_rain", "face_direction", 1_000),
            new("on_near_facility", "stand_up", 1_000),
            new("on_player_nearby", "express_emote", 1_000),
        };

        HookLaunchDecision decision = HookSafetyEnvelope.Decide(facts, rules, NeverFired, 10_000);

        decision.ActionId.Should().Be("express_emote", "the player standing there outranks every ambient condition");
        decision.Evidence.Should().Contain("candidates=4");
    }

    [Fact]
    public void Equal_priority_rules_resolve_by_action_id_so_two_rules_cannot_alternate()
    {
        HookEnvelopeFacts facts = Safe() with { IdleTick = true };
        HookRule[] rules = { new("on_idle_tick", "stand_up", 1_000), new("on_idle_tick", "sit_seat", 1_000) };

        // Same facts, same table, twice: the winner must not move between scans.
        string first = HookSafetyEnvelope.Decide(facts, rules, NeverFired, 1_000).ActionId!;
        string second = HookSafetyEnvelope.Decide(facts, rules, NeverFired, 1_000).ActionId!;

        first.Should().Be(second);
        first.Should().Be("sit_seat", "ordinal order, not the array's order");
    }

    [Fact]
    public void A_rule_inside_its_debounce_window_is_refused_rather_than_repeated()
    {
        HookEnvelopeFacts facts = Safe();
        IReadOnlyDictionary<string, long> fired = new Dictionary<string, long>(StringComparer.Ordinal)
        {
            [HookSafetyEnvelope.RuleKey(Seat)] = 10_000,
        };

        HookLaunchDecision tooSoon = HookSafetyEnvelope.Decide(facts, new[] { Seat }, fired, 12_000);
        tooSoon.Launches.Should().BeFalse();
        tooSoon.ReasonCode.Should().Be("hook_envelope_debounced");

        HookLaunchDecision afterWindow = HookSafetyEnvelope.Decide(facts, new[] { Seat }, fired, 15_000);
        afterWindow.Launches.Should().BeTrue("the same rule is allowed again once its own window has passed");
    }

    [Fact]
    public void A_cooling_rule_does_not_block_the_next_candidate_the_same_scan()
    {
        // The defect this covers: the debounce table of the WINNER holding back every other rule would freeze the body
        // for as long as the top-priority rule kept firing.
        HookEnvelopeFacts facts = Safe() with { PlayerNearby = true, IdleTick = true };
        IReadOnlyDictionary<string, long> fired = new Dictionary<string, long>(StringComparer.Ordinal)
        {
            [HookSafetyEnvelope.RuleKey(Emote)] = 9_500,
        };
        HookRule[] rules = { Emote, Seat };

        HookLaunchDecision decision = HookSafetyEnvelope.Decide(facts, rules, fired, 10_000);

        decision.Launches.Should().BeTrue();
        decision.ActionId.Should().Be("sit_seat");
        decision.Evidence.Should().Contain("cooling=");
    }

    [Fact]
    public void No_condition_and_no_rules_are_both_named_refusals()
    {
        HookLaunchDecision quiet = HookSafetyEnvelope.Decide(Safe() with { IdleTick = false }, new[] { Seat }, NeverFired, 1);
        quiet.ReasonCode.Should().Be("hook_envelope_no_condition");

        HookLaunchDecision empty = HookSafetyEnvelope.Decide(Safe(), Array.Empty<HookRule>(), NeverFired, 1);
        empty.ReasonCode.Should().Be("hook_envelope_no_rules");
    }

    [Fact]
    public void A_seated_body_yields_its_posture_when_work_arrives_or_a_boundary_closes()
    {
        // "Seated" is a body state, not a busy slot: the slot count is zero here, which is exactly why this case needs the
        // yield rule rather than the launch rule.
        HookEnvelopeFacts seated = Safe() with { IdleTick = true };

        HookSafetyEnvelope.MustYield(seated, workWaiting: true).Should().BeTrue("a work command always wins the body");
        HookSafetyEnvelope.MustYield(seated, workWaiting: false).Should().BeFalse("nothing is waiting, so the posture stays");
        HookSafetyEnvelope.MustYield(seated with { HostileMonsterNearby = true }, false).Should().BeTrue();
        HookSafetyEnvelope.MustYield(seated with { DispositionKind = "event" }, false).Should().BeTrue();
        HookSafetyEnvelope.MustYield(seated with { ActorCanMove = false }, false).Should().BeTrue();
        HookSafetyEnvelope.MustYield(seated with { TimeOfDay = HookSafetyEnvelope.CurfewMinute }, false).Should().BeTrue();
    }

    [Fact]
    public void Every_boundary_holds_the_launch_count_at_zero_across_the_whole_curfew_night()
    {
        // The plan's phrase is "严格为 0", so this walks the night rather than checking one minute: 22:00 through 02:00.
        for (int timeOfDay = HookSafetyEnvelope.CurfewMinute; timeOfDay <= 2_600; timeOfDay += 10)
        {
            HookLaunchDecision decision = HookSafetyEnvelope.Decide(Safe(timeOfDay) with { IdleTick = true }, new[] { Seat }, NeverFired, 1);
            decision.Launches.Should().BeFalse($"no card rule may act at {timeOfDay}");
            decision.ReasonCode.Should().Be("hook_envelope_curfew");
        }
    }
}
