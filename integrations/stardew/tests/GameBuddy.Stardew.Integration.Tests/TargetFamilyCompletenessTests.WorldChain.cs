using System;
using System.Collections.Generic;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE COLLIDING CHAIN, and the manager that can answer for it, kept beside the world they belong to.
///
/// <para>
/// A partial rather than more lines in `TargetFamilyCompletenessTests.cs`: that file is already at the ceiling the
/// complexity gate records for it, and the fixture below is one idea - a route whose members stand in each other's
/// way - rather than another family of discovery cases.
/// </para>
/// </summary>
public sealed partial class TargetFamilyCompletenessTests
{
    internal sealed partial class TargetFamilyWorld
    {
        /// <summary>
        /// A CHAIN of weeds whose members collide with their own neighbours: each one stands on the tile the NEXT cut has
        /// to be swung from, so the engine's dependency edge - and never a position in a list - decides the order they can
        /// come out in.
        ///
        /// <para>
        /// This is the shape a measured pass hit (`multiplayer-loop-1908e417`): the walk stopped beside the first weed
        /// answering `remaining_clears=2`, and the second weed was reachable only THROUGH the first. One weed is a clear
        /// step; two in a row are a chain, and the difference is what the body has to keep rather than the plan.
        /// </para>
        /// <para>
        /// `PlaceWeed`'s own health (one swing) is kept, so a cut that reaches a tile takes it out of the world in the
        /// engine's own frames - which is what makes the next tile's dependency edge observable at all.
        /// </para>
        /// </summary>
        internal void PlaceCollidingWeedChain(int fromX, int y, int count)
        {
            for (int index = 0; index < count; index++)
                this.PlaceWeed(fromX + index, y);
        }

        /// <summary>
        /// A manager the action's own preflight can be driven through, with the scope bound to this probe actor so the
        /// admission guard passes and the target checks are the ones that decide.
        ///
        /// <para>
        /// MORE THAN ONE ACTION, because a walk that clears its own route dispatches `cut_weeds` while serving
        /// `move_to_tile`: a manager published for one of them alone cannot answer for the pair.
        /// </para>
        /// </summary>
        internal ExecutionManager NewExecutionManager(params string[] actionIds)
        {
            var scope = new BridgeScope("stardew", "save_probe", "world_probe", ActorId.ToString(System.Globalization.CultureInfo.InvariantCulture), "companion_probe");
            var publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(actionIds, StringComparer.Ordinal));
            var executions = new ExecutionManager(
                new DummyMonitor(),
                () => publication,
                executionJournal: new FarmhandExecutionJournal(new RoundTripPersistence()),
                executionScope: scope);
            executions.SetTestActorResolver(() => this.Actor);
            return executions;
        }
    }
}
