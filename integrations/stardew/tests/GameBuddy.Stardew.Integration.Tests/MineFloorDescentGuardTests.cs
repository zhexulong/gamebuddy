using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using FluentAssertions;
using GameBuddy.Stardew.Core;
using GameBuddy.Stardew.Core.Policy;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// Mine descent must not be blocked when combat is unpublished, while leaving via `use_mine_ladder` remains unguarded
/// across every mine level ("zero forward path" retreat invariant).
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the file pins verify the descent handlers do not call the old monster-floor blocker and
// the exit ladder never guards retreat, while the exit-destination cases call real product code (`ExecutionManager.MineExitDestination`).
public sealed class MineFloorDescentGuardTests
{
    private const string TransportRelativePath = "integrations/stardew/farmhandexecutioncontroller.transportactions.cs";
    private const string ElevatorRelativePath = "integrations/stardew/farmhandexecutioncontroller.mineelevatoractions.cs";

    /// <summary>
    /// Regression guard against `695fa8d9d`: mining floors 2+ and elevator floors must remain reachable without `combat`,
    /// otherwise `mine_ladder_to_depth` (floor >= 2) and normal progression are locked behind an unpublished capability.
    /// </summary>
    [Fact]
    public void DescentsDoNotBlockFloorsWhenCombatIsUnpublished()
    {
        string transport = File.ReadAllText(RepositorySourcePath(TransportRelativePath));
        string elevator = File.ReadAllText(RepositorySourcePath(ElevatorRelativePath));

        foreach (string method in new[]
        {
            "public LocalExecutionReceipt RequestLocalEnterMine(",
            "private LocalExecutionReceipt ExecuteEnterMineLadder(",
            "private LocalExecutionReceipt ExecuteEnterMineEntrance(",
        })
        {
            string body = MethodBody(transport, method);
            body.Should().NotContain("RefuseDescentIntoMonsters", "descending without combat must remain allowed");
            body.Should().NotContain("MineFloorCapability", "the unpublished-combat floor block must stay removed");
        }

        elevator.Should().NotContain("RefuseDescentIntoMonsters", "elevator selection must not block non-10th floors");
        elevator.Should().NotContain("MineFloorCapability", "the unpublished-combat floor block must stay removed");
    }

    /// <summary>
    /// THE retreat proof. The exit ladder is the one way out of every mine level, so it must not be guarded: any
    /// generated mine floor must still publish and allow `use_mine_ladder`.
    /// </summary>
    [Fact]
    public void LeavingIsNotGuarded_SoAMonsterFloorStillHasAWayOut()
    {
        string transport = File.ReadAllText(RepositorySourcePath(TransportRelativePath));

        MethodBody(transport, "public LocalExecutionReceipt RequestLocalUseMineLadder(")
            .Should().NotContain("RefuseDescentIntoMonsters", "leaving is not descending");
        MethodBody(transport, "private LocalExecutionReceipt ExecuteUseMineLadder(")
            .Should().NotContain("RefuseDescentIntoMonsters", "and the arrival path is the same exit");

        // Published, and still carrying the family that supplies its ladder rows: a floor offers the exit tile.
        FarmhandActionRegistration exit = FarmhandActionCatalog.Registrations.Single(registration => registration.ActionId == "use_mine_ladder");
        exit.Lifecycle.Should().Be(FarmhandActionLifecycle.LiveVerified);
        exit.Descriptor!.TargetFamily.Should().Be("mineEntranceTargets");
    }

    /// <summary>
    /// And the retreat has somewhere to GO: the game's own <c>ExitMine_Leave</c> destination resolves for every floor
    /// (GameLocation.cs:12388-12401 - the secret woods shaft, the Skull Cavern past 120, and the mine entrance for the rest).
    /// </summary>
    [Fact]
    public void EveryMineFloorHasSomewhereToLeaveTo()
    {
        for (int floor = 1; floor <= 125; floor++)
        {
            (string location, int x, int y) = ExecutionManager.MineExitDestination(floor);
            location.Should().NotBeNullOrWhiteSpace($"floor {floor} offers no way out");
            x.Should().BeGreaterThanOrEqualTo(0);
            y.Should().BeGreaterThanOrEqualTo(0);
        }
    }

    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        start.Should().BeGreaterThanOrEqualTo(0, $"declaration not found: {declaration}");
        int open = source.IndexOf('{', start);
        int depth = 0;
        for (int index = open; index < source.Length; index++)
        {
            if (source[index] == '{') depth++;
            else if (source[index] == '}' && --depth == 0)
                return source.Substring(start, index - start + 1);
        }

        throw new InvalidOperationException($"unbalanced body: {declaration}");
    }

    private static string RepositorySourcePath(string relative)
    {
        foreach (string start in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
        {
            DirectoryInfo? directory = new(start);
            for (int depth = 0; directory is not null && depth < 12; depth++)
            {
                string candidate = Path.Combine(directory.FullName, relative);
                if (File.Exists(candidate))
                    return candidate;
                directory = directory.Parent;
            }
        }

        throw new FileNotFoundException($"repository source not found: {relative}");
    }
}
