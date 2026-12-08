using System;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The posture family, which is what makes the one-frame yield safe.
///
/// <para>
/// The yield in the admission funnel releases a seated body before any request that wants it to work. The exemption is
/// this family: an action whose own postcondition is the posture must not release it first, or <c>stand_up</c> would
/// stand her up and then refuse itself with <c>stand_up_not_sitting</c>.
/// </para>
/// </summary>
public sealed class FarmhandPostureFamilyTests
{
    [Fact]
    public void The_posture_family_is_the_postcondition_family_not_a_hand_list()
    {
        // Derived: every registration whose postcondition names a posture state. A fourth posture joins by declaring its
        // postcondition, and a posture that stops declaring one leaves, without this test changing.
        string[] expected = FarmhandActionCatalog.Registrations
            .Where((registration) =>
                registration.Descriptor is { } descriptor
                && descriptor.Postcondition is "seated" or "stood_up" or "item_held_up")
            .Select((registration) => registration.ActionId)
            .ToArray();

        FarmhandActionCatalog.PostureActionIds.Should().Equal(expected);
        FarmhandActionCatalog.PostureActionIds.Should().Contain("sit_seat");
        FarmhandActionCatalog.PostureActionIds.Should().Contain("stand_up");
        FarmhandActionCatalog.PostureActionIds.Should().Contain("hold_up_item");
        FarmhandActionCatalog.PostureActionIds.Should().NotContain("accompany_player", "walking is not a posture state");
        FarmhandActionCatalog.PostureActionIds.Should().NotContain("express_emote", "a gesture leaves no state to release");
        FarmhandActionCatalog.PostureActionIds.Should().NotContain("move_to_tile");
    }

    [Fact]
    public void A_posture_action_is_recognised_by_id_and_a_work_action_is_not()
    {
        FarmhandActionCatalog.IsPostureAction("sit_seat").Should().BeTrue();
        FarmhandActionCatalog.IsPostureAction("stand_up").Should().BeTrue();
        FarmhandActionCatalog.IsPostureAction("chop_tree").Should().BeFalse();
        FarmhandActionCatalog.IsPostureAction("advance_day").Should().BeFalse();
        FarmhandActionCatalog.IsPostureAction("not_a_registered_action").Should().BeFalse();
    }
}
