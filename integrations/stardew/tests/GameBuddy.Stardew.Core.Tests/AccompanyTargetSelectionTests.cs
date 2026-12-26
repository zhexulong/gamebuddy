using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// WHICH FARMER `accompany_player` MEANS.
///
/// <para>
/// The defect these tests exist for was measured in a live run: the handler compared the body against `Game1.player`, which
/// in the topology this Mod runs in IS the body, so a request naming any tile at all came back `beside_player`. The
/// selection is now "the farmer standing on the observed tile, other than the body", and these are its properties.
/// </para>
/// </summary>
public class AccompanyTargetSelectionTests
{
    private static readonly AccompanyCandidate Body = new(9001L, 10, 10);

    [Fact]
    public void The_farmer_standing_on_the_observed_tile_is_the_one_the_request_means()
    {
        AccompanyCandidate player = new(4242L, 12, 10);

        Assert.Equal(4242L, AccompanyTargetSelection.At(new[] { Body, player }, Body.Id, 12, 10));
    }

    [Fact]
    public void A_tile_only_the_body_stands_on_is_nobody()
    {
        Assert.Null(AccompanyTargetSelection.At(new[] { Body }, Body.Id, Body.X, Body.Y));
    }

    [Fact]
    public void A_farmer_on_a_different_tile_is_not_this_request_s_target()
    {
        AccompanyCandidate player = new(4242L, 12, 10);

        Assert.Null(AccompanyTargetSelection.At(new[] { Body, player }, Body.Id, 12, 11));
    }

    [Fact]
    public void The_body_is_excluded_by_identity_rather_than_by_being_first()
    {
        // The body SECOND in the list: a rule that skipped index 0 would answer that player here, and a rule that skipped
        // only the first entry would answer the body for its own tile.
        AccompanyCandidate player = new(4242L, 3, 4);
        AccompanyCandidate[] farmers = { player, Body };

        Assert.Equal(player.Id, AccompanyTargetSelection.At(farmers, Body.Id, player.X, player.Y));
        Assert.Null(AccompanyTargetSelection.At(farmers, Body.Id, Body.X, Body.Y));
    }

    [Fact]
    public void Two_players_on_one_tile_still_never_answers_with_the_body()
    {
        AccompanyCandidate first = new(11L, 7, 7);
        AccompanyCandidate second = new(12L, 7, 7);

        long? resolved = AccompanyTargetSelection.At(new[] { Body, first, second }, Body.Id, 7, 7);

        Assert.NotNull(resolved);
        Assert.NotEqual(Body.Id, resolved);
    }

    [Fact]
    public void ById_resolves_a_moved_player_and_refuses_self_or_missing_or_malformed()
    {
        AccompanyCandidate movedPlayer = new(4242L, 99, 88);
        Assert.Equal(4242L, AccompanyTargetSelection.ById(new[] { Body, movedPlayer }, Body.Id, 4242L));
        Assert.Null(AccompanyTargetSelection.ById(new[] { Body, movedPlayer }, Body.Id, Body.Id));
        Assert.Null(AccompanyTargetSelection.ById(new[] { Body, movedPlayer }, Body.Id, 7777L));
        Assert.Equal(4242L, AccompanyTargetSelection.ParsePlayerId(" 4242 "));
        Assert.Null(AccompanyTargetSelection.ParsePlayerId("not-an-id"));
        Assert.Equal((4242L, (string?)null, true), AccompanyTargetSelection.Resolve(new[] { Body, movedPlayer }, Body.Id, "4242", 1, 1));
        Assert.Equal(((long?)null, "accompany_player_target_left", true), AccompanyTargetSelection.Resolve(new[] { Body }, Body.Id, "4242", 1, 1));
        Assert.Equal(((long?)null, "invalid_args", true), AccompanyTargetSelection.Resolve(new[] { Body }, Body.Id, "bad", 1, 1));
        Assert.Equal(((long?)null, "accompany_player_no_farmer_at_tile", false), AccompanyTargetSelection.Resolve(new[] { Body, movedPlayer }, Body.Id, null, 1, 1));
    }
}
