using System;
using System.Collections.Generic;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The `farmhand_behaviour_hooks_request` frame: card behaviour hooks pushed at attach and rebuild.
///
/// <para>
/// Measured 2026-12-09 (`paired-03`): <c>TryDeserializeInbound</c> was called with zero <c>payloadProperties</c>, so
/// <c>HasExactProperties</c> rejected every real push with <c>invalid_envelope</c> before reaching the hook scan.
/// Driving tests through the exact decoder <c>ModEntry</c> calls prevents a green test beside a broken wire call.
/// </para>
/// </summary>
public sealed class FarmhandBehaviourHooksFrameTests
{
    private const string TypeName = "farmhand_behaviour_hooks_request";
    private const string EnvelopePrefix =
        "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,"
        + "\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\","
        + "\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},"
        + "\"type\":\"farmhand_behaviour_hooks_request\",\"payload\":";

    private static readonly BridgeScope SampleScope = new("stardew", "save_1", "world_1", "player_1", "companion_1");

    private static BridgeEnvelope<FarmhandBehaviourHooks> Envelope(FarmhandBehaviourHooks hooks) =>
        new(BridgeProtocol.Version, "msg_1", "corr_1", 1000, SampleScope, TypeName, hooks);

    [Fact]
    public void TheFrameCarriesTheHooksKeyAndDecodesThroughTheProductionParser()
    {
        FarmhandBehaviourHooks pushed = new()
        {
            Hooks =
            {
                new FarmhandBehaviourHook
                {
                    Point = "on_player_nearby",
                    ActionId = "face_direction",
                    Edge = "enter",
                    DebounceMs = 20_000,
                },
                new FarmhandBehaviourHook
                {
                    Point = "on_idle_tick",
                    ActionId = "sit_seat",
                    Edge = "enter",
                    DebounceMs = 120_000,
                },
            },
        };

        BridgeProtocol.TrySerialize(Envelope(pushed), out string json, out string serializeReason).Should().BeTrue(serializeReason);
        json.Should().Contain("\"hooks\":[");

        BridgeProtocol.TryDeserializeFarmhandBehaviourHooks(json, out BridgeEnvelope<FarmhandBehaviourHooks>? decoded, out string reasonCode)
            .Should().BeTrue(reasonCode);
        decoded!.Payload.Hooks.Should().HaveCount(2);
        decoded.Payload.Hooks[0].Point.Should().Be("on_player_nearby");
        decoded.Payload.Hooks[0].ActionId.Should().Be("face_direction");
        decoded.Payload.Hooks[1].Edge.Should().Be("enter");
        decoded.Payload.Hooks[1].DebounceMs.Should().Be(120_000);
    }

    [Fact]
    public void AnEmptyHookListIsAdmittedAndMissingOrExtraKeysAreRefused()
    {
        BridgeProtocol.TryDeserializeFarmhandBehaviourHooks(
            EnvelopePrefix + "{\"hooks\":[]}}",
            out BridgeEnvelope<FarmhandBehaviourHooks>? emptyDecoded,
            out string emptyReason)
            .Should().BeTrue(emptyReason);
        emptyDecoded!.Payload.Hooks.Should().BeEmpty();

        BridgeProtocol.TryDeserializeFarmhandBehaviourHooks(
            EnvelopePrefix + "{}}",
            out BridgeEnvelope<FarmhandBehaviourHooks>? missingKey,
            out string missingReason)
            .Should().BeFalse();
        missingKey.Should().BeNull();
        missingReason.Should().Be("invalid_envelope");

        BridgeProtocol.TryDeserializeFarmhandBehaviourHooks(
            EnvelopePrefix + "{\"hooks\":[],\"unexpected\":true}}",
            out BridgeEnvelope<FarmhandBehaviourHooks>? extraKey,
            out string extraReason)
            .Should().BeFalse();
        extraKey.Should().BeNull();
        extraReason.Should().Be("invalid_envelope");
    }

    [Fact]
    public void CancelSafeHookActionIds_matches_catalog_derivation_and_admits_all_six_body_language_actions()
    {
        string[] expected = FarmhandActionCatalog.Registrations
            .Where((registration) =>
                registration.Kind == FarmhandOperationKind.Execution
                && string.Equals(registration.Descriptor?.Effects?.None, FarmhandActionEffects.ActorBodyOnly, StringComparison.Ordinal)
                && (FarmhandActionPresentationCatalog.For(registration.ActionId)?.TargetKinds.Any((kind) =>
                    kind.StartsWith("character_", StringComparison.Ordinal)) == true))
            .Select((registration) => registration.ActionId)
            .ToArray();

        FarmhandActionCatalog.CancelSafeHookActionIds.Should().Equal(expected);
        FarmhandActionCatalog.CancelSafeHookActionIds.Should().BeEquivalentTo(new[]
        {
            "express_emote",
            "face_direction",
            "sit_seat",
            "stand_up",
            "hold_up_item",
            "accompany_player",
        });

        FarmhandActionCatalog.IsCancelSafeHookAction("equip_tool").Should().BeFalse();
        FarmhandActionCatalog.IsCancelSafeHookAction("use_bomb").Should().BeFalse();
        FarmhandActionCatalog.IsCancelSafeHookAction("advance_day").Should().BeFalse();
    }

    [Fact]
    public void Default_card_hooks_and_all_cancel_safe_actions_build_rules_while_destructive_or_gear_actions_are_refused()
    {
        FarmhandBehaviourHooks shippedCardHooks = new()
        {
            Hooks =
            {
                new FarmhandBehaviourHook { Point = "on_player_nearby", ActionId = "face_direction", Edge = "enter", DebounceMs = 20_000 },
                new FarmhandBehaviourHook { Point = "on_weather_rain", ActionId = "express_emote", Edge = "enter", DebounceMs = 60_000 },
                new FarmhandBehaviourHook { Point = "on_idle_tick", ActionId = "sit_seat", Edge = "enter", DebounceMs = 120_000 },
            },
        };

        BridgeProtocol.TryBuildBehaviourHookRules(shippedCardHooks, out List<HookRule> rules, out string? refusalCode)
            .Should().BeTrue(refusalCode);
        rules.Should().HaveCount(3);
        rules.Select((rule) => rule.ActionId).Should().Equal("face_direction", "express_emote", "sit_seat");

        foreach (string refusedAction in new[] { "use_bomb", "advance_day", "equip_tool", "chop_tree" })
        {
            FarmhandBehaviourHooks badPayload = new()
            {
                Hooks = { new FarmhandBehaviourHook { Point = "on_idle_tick", ActionId = refusedAction, Edge = "enter", DebounceMs = 5_000 } },
            };
            BridgeProtocol.TryBuildBehaviourHookRules(badPayload, out _, out string? badReason).Should().BeFalse();
            badReason.Should().Be("invalid_farmhand_behaviour_hook_action");
        }
    }
}
