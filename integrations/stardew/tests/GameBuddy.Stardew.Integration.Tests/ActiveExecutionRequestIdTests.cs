using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The Mod's opaque-id predicate must be no WEAKER than the Host's, because the Host refuses the whole snapshot when it disagrees -
/// measured round <c>aeb6f921</c>: <c>invalid_snapshot:activeExecution:requestId</c> on every reading, a day that reported 0 tiled and
/// 0 sown, and a verdict published for a world nobody could observe. The table is the wire's own rule (1..128 of <c>[A-Za-z0-9_-]</c>)
/// written out, so a value the Host would accept is never dropped here and a value it would refuse is never published.
/// </summary>
public sealed class ActiveExecutionRequestIdTests
{
    [Theory]
    [InlineData("a")]
    [InlineData("exec_01")]
    [InlineData("9f8e7d6c-5b4a-3210-9f8e-7d6c5b4a3210")]
    [InlineData("plan_0_b1b79f05b1501705")]
    public void ARequestIdTheWireAcceptsIsKept(string value) => Assert.True(ExecutionManager.IsWireOpaqueId(value));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("exec:01")]
    [InlineData("plan.0.1")]
    [InlineData("req|7")]
    [InlineData("exec 01")]
    public void ARequestIdTheWireWouldRefuseIsNotPublished(string? value) =>
        Assert.False(ExecutionManager.IsWireOpaqueId(value));

    [Fact]
    public void TheBoundIsTheWiresBound()
    {
        Assert.True(ExecutionManager.IsWireOpaqueId(new string('a', 128)));
        Assert.False(ExecutionManager.IsWireOpaqueId(new string('a', 129)));
    }
}
