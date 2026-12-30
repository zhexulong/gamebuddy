using System;
using System.Collections.Generic;
using System.Reflection;
using GameBuddy.Stardew.Core;
using StardewValley;
using StardewValley.GameData.FloorsAndPaths;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// A one-row corridor with real game content available, so a path-clear test can drive the native removal of a
/// one-hit stone, twig or grass tuft rather than stubbing the engine write.
/// </summary>
internal sealed class PathClearanceContentCorridor : IDisposable
{
    private readonly ActionRunnerHarness harness;
    private readonly IDictionary<string, FloorPathData>? floorPathDataBefore;
    private readonly object? floorPathLookupBefore;

    private PathClearanceContentCorridor(ActionRunnerHarness harness)
    {
        this.harness = harness;
        this.floorPathDataBefore = Game1.floorPathData;
        this.floorPathLookupBefore = FlooringLookupField().GetValue(null);
        Game1.floorPathData = new Dictionary<string, FloorPathData>(StringComparer.Ordinal);
        FlooringLookupField().SetValue(null, null);
    }

    internal TargetFamilyWorld World => this.harness.World;

    internal static PathClearanceContentCorridor Create(int row)
    {
        ActionRunnerHarness harness = ActionRunnerHarness.Create(withContent: true);
        var corridor = new PathClearanceContentCorridor(harness);
        for (int x = 0; x < 16; x++)
            for (int y = 0; y < 16; y++)
                if (y != row)
                    harness.World.MakeWall(x, y);
        harness.World.PutToolInPackSlot(0, typeof(StardewValley.Tools.MeleeWeapon), "(W)47", upgradeLevel: 0);
        return corridor;
    }

    internal ExecutionManager Manager(params string[] actionIds) => this.harness.Manager(actionIds);

    internal long Deadline() => this.harness.Deadline();

    public void Dispose()
    {
        FlooringLookupField().SetValue(null, this.floorPathLookupBefore);
        Game1.floorPathData = this.floorPathDataBefore!;
        this.harness.Dispose();
    }

    private static FieldInfo FlooringLookupField() => typeof(StardewValley.TerrainFeatures.Flooring)
        .GetField("_FloorPathItemLookup", BindingFlags.NonPublic | BindingFlags.Static)!;
}
