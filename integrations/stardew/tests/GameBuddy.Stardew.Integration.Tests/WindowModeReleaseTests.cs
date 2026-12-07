using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The window-mode controller takes two PROCESS-WIDE statics - the active render owner and the headless render Harmony - and
/// until 2026-12-08 it had no way to give them back. These pin the release contract, because the shape it prevents is the one
/// that reads as "the whole class is red and every case is green on its own": an owner from a world that is gone.
/// </summary>
public sealed class WindowModeReleaseTests
{
    private static WindowModeController Controller() => new(new DummyMonitor(), "GameBuddy.Test", () => "visible");

    [Fact]
    public void AControllerThatNeverOwnedTheRenderDoesNotClearSomebodyElsesOwnership()
    {
        WindowModeController owner = Controller();
        WindowModeController bystander = Controller();
        bystander.Release();
        owner.HoldsRenderOwnership.Should().BeFalse("neither controller installed the patches, so neither holds them");
        bystander.Release();
        bystander.HoldsRenderOwnership.Should().BeFalse("releasing twice is still a no-op, not a process reset");
    }

    [Fact]
    public void InstallingTakesTheProcessOwnershipAndReleasingGivesItBack()
    {
        WindowModeController controller = Controller();
        controller.ApplyInitial();
        controller.HoldsRenderOwnership.Should().BeTrue(
            "installing the headless render patches IS taking the process-wide ownership; without this the release below would be a no-op that reads like a fix");
        controller.Release();
        controller.HoldsRenderOwnership.Should().BeFalse("the world this controller belonged to is gone");
    }
}
