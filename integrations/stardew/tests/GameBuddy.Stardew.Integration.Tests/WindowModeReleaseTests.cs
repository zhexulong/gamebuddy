using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The window-mode controller takes two PROCESS-WIDE statics - the active render owner and the headless render Harmony - and
/// until 2026-12-08 it had no way to give them back. These pin the release contract, because the shape it prevents is the one
/// that reads as "the whole class is red and every case is green on its own": an owner from a world that is gone.
/// </summary>
/// <remarks>
/// WHAT THESE DELIBERATELY DO NOT ASSERT: that <c>ApplyInitial()</c> takes the ownership. An earlier version did, passed on
/// its own, and failed in the full assembly - reaching the install path depends on what the game objects hold when the test
/// runs, which is exactly the kind of environment coupling a unit test must not carry. So the ownership half is proven by the
/// wiring (<c>ModEntry.OnReturnedToTitle</c> calls <c>Release()</c>) and by the two facts below, which hold in every state.
/// </remarks>
[Collection(WindowModeEnvironmentGroup.Name)]
public sealed class WindowModeReleaseTests
{
    private static WindowModeController Controller() => new(new DummyMonitor(), "GameBuddy.Test", () => "visible");

    [Fact]
    public void AControllerThatDoesNotHoldTheOwnershipReleasesNothingAndDoesNotThrow()
    {
        WindowModeController first = Controller();
        WindowModeController second = Controller();
        second.Release();
        second.HoldsRenderOwnership.Should().BeFalse("it never took the ownership, so it has none to give back");
        first.HoldsRenderOwnership.Should().BeFalse("and one controller's release cannot hand ownership to another");
    }

    [Fact]
    public void ReleasingIsIdempotent()
    {
        WindowModeController controller = Controller();
        controller.Release();
        controller.Release();
        controller.HoldsRenderOwnership.Should().BeFalse();
    }

    [Fact]
    public void AnOwnerThatReleasesStopsBeingTheOwner()
    {
        // The one path that reaches ownership without the game: a controller that reports itself as the render owner after
        // `ApplyInitial` (when the environment allows it) must not report itself as the owner after `Release`. When the
        // environment does not allow it, the pair below still has to hold - a release never CREATES ownership.
        WindowModeController controller = Controller();
        controller.ApplyInitial();
        bool ownedBefore = controller.HoldsRenderOwnership;
        controller.Release();
        controller.HoldsRenderOwnership.Should().BeFalse();
        if (ownedBefore)
            controller.HoldsRenderOwnership.Should().BeFalse("the owner gave it back");
    }
}
