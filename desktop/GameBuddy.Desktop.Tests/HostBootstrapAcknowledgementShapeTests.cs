using System.Text.Json;
using GameBuddy.Desktop.Tests.Fixtures;
using Xunit.Sdk;

namespace GameBuddy.Desktop.Tests;

/// <summary>
/// Pins BOTH directions of the bootstrap acknowledgement's shape against a real child on the real
/// pipes: the field the launcher needs must be there and must say what it must, and a field beside
/// them must never be a reason to refuse a child that became ready.
///
/// The two sides of this handshake ship as separate generations. The child is the bundled Host of
/// the installed generation; the reader is this launcher, built and shipped on its own schedule. A
/// reader that demanded its own exact key set therefore failed the moment the Host published one
/// more field - an otherwise healthy child, refused by its own parent, with nothing on its standard
/// error to explain it. Everything below exists so that direction of skew is answered by the tests
/// instead of by a dead launch.
/// </summary>
public sealed class HostBootstrapAcknowledgementShapeTests
{
    private static readonly TimeSpan Silence = TimeSpan.FromSeconds(30);

    /// <summary>
    /// The skew that stopped every launch: the field a newer child adds beside the acknowledged
    /// facts - the surface's own session entry, plus one field no version of this launcher has ever
    /// heard of - is ignored, and the acknowledgement decides.
    /// </summary>
    [Fact]
    public async Task An_acknowledgement_carrying_a_field_the_launcher_does_not_know_is_accepted()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        await using var harness = await BootstrapHandshakeHarness.CreateAsync(
            acknowledgementPlan: """{ "extra": { "sessionEntry": { "kind": "browser", "launchPath": "/", "bootFragmentKey": "boot" }, "fieldFromAFutureGeneration": 1 } }""",
            silenceTimeout: Silence);

        // The lease is the proof: it is only handed out for an accepted acknowledgement, so a
        // refused extra field ends this call with the launch failure instead.
        await using var lease = await harness.Supervisor.StartHostAsync(harness.Selection, harness.Runtime, harness.Layout, CancellationToken.None);

        // And the child really did write that field: this is the difference between a reader that
        // ignores an added field and a test whose child quietly dropped it.
        var applied = await AppliedAcknowledgementAsync(harness);
        Assert.Contains("\"sessionEntry\"", applied, StringComparison.Ordinal);
        Assert.Contains("\"fieldFromAFutureGeneration\"", applied, StringComparison.Ordinal);

        harness.RequestHostExit();
        Assert.True(await lease.WaitForExitAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(10)));
    }

    /// <summary>The other direction, unchanged by the fix: additive is not lenient.</summary>
    [Theory]
    [InlineData("schema")]
    [InlineData("protocolVersion")]
    [InlineData("status")]
    [InlineData("bootstrapId")]
    [InlineData("generation")]
    [InlineData("inventoryDigest")]
    [InlineData("runtimeAdmissionSha256")]
    [InlineData("rootLayoutSchema")]
    [InlineData("drainDeadlineMs")]
    [InlineData("stepHangDeadlineMs")]
    public async Task An_acknowledgement_missing_a_required_field_is_refused(string missing)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        await using var harness = await BootstrapHandshakeHarness.CreateAsync(
            acknowledgementPlan: $$"""{ "omit": [ "{{missing}}" ] }""",
            silenceTimeout: Silence);

        var failure = await Assert.ThrowsAsync<HostLaunchUnavailableException>(
            () => harness.Supervisor.StartHostAsync(harness.Selection, harness.Runtime, harness.Layout, CancellationToken.None));

        Assert.Equal("host_runtime_unavailable", failure.Category);
        // The frame that was refused really was missing that field, so what failed the launch is
        // the shape this test planted and not something else on the way in.
        using var applied = JsonDocument.Parse(await AppliedAcknowledgementAsync(harness));
        Assert.False(applied.RootElement.TryGetProperty(missing, out _), $"the planted acknowledgement still carried {missing}");
    }

    /// <summary>And nor is it untyped: a required field that is not the value it must be is refused.</summary>
    [Fact]
    public async Task An_acknowledgement_whose_required_field_has_the_wrong_type_is_refused()
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        await using var harness = await BootstrapHandshakeHarness.CreateAsync(
            acknowledgementPlan: """{ "rewrite": { "protocolVersion": "1" } }""",
            silenceTimeout: Silence);

        var failure = await Assert.ThrowsAsync<HostLaunchUnavailableException>(
            () => harness.Supervisor.StartHostAsync(harness.Selection, harness.Runtime, harness.Layout, CancellationToken.None));

        Assert.Equal("host_runtime_unavailable", failure.Category);
        Assert.Contains("\"protocolVersion\":\"1\"", await AppliedAcknowledgementAsync(harness), StringComparison.Ordinal);
    }

    /// <summary>
    /// A well-shaped acknowledgement that names another launch, generation, inventory or
    /// admission is not this launch's child: the launcher refuses it instead of leasing a
    /// child that answered for a different fact.
    /// </summary>
    [Theory]
    [InlineData("schema", "\"gamebuddy-desktop-host-bootstrap/v2\"")]
    [InlineData("status", "\"refused\"")]
    [InlineData("bootstrapId", "\"not-this-launch-bootstrap-id\"")]
    [InlineData("generation", "\"g-not-this-launch-0000000000000000000000000000000000000000\"")]
    [InlineData("inventoryDigest", "\"not-this-launch-inventory-digest\"")]
    [InlineData("runtimeAdmissionSha256", "\"not-this-launch-runtime-admission\"")]
    [InlineData("rootLayoutSchema", "\"gamebuddy-windows-root-layout/v0\"")]
    public async Task An_acknowledgement_bound_to_another_fact_is_refused(string field, string poisoned)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        await using var harness = await BootstrapHandshakeHarness.CreateAsync(
            acknowledgementPlan: $$"""{ "rewrite": { "{{field}}": {{poisoned}} } }""",
            silenceTimeout: Silence);

        var failure = await Assert.ThrowsAsync<HostLaunchUnavailableException>(
            () => harness.Supervisor.StartHostAsync(harness.Selection, harness.Runtime, harness.Layout, CancellationToken.None));

        Assert.Equal("host_runtime_unavailable", failure.Category);
        using var applied = JsonDocument.Parse(await AppliedAcknowledgementAsync(harness));
        Assert.Equal(poisoned, applied.RootElement.GetProperty(field).GetRawText());
    }

    /// <summary>
    /// The acknowledgement publishes the child's own exit deadline and the launcher's wait is
    /// bounded by it: a zero, negative or unbounded number is refused rather than turned into a
    /// tray that never comes back or a quit that never ends.
    /// </summary>
    [Theory]
    [InlineData("drainDeadlineMs", "0")]
    [InlineData("drainDeadlineMs", "-1")]
    [InlineData("drainDeadlineMs", "3600001")]
    [InlineData("stepHangDeadlineMs", "0")]
    [InlineData("stepHangDeadlineMs", "3600001")]
    public async Task An_acknowledgement_with_an_out_of_range_deadline_is_refused(string field, string poisoned)
    {
        if (!OperatingSystem.IsWindows()) throw SkipException.ForSkip("Requires Windows.");
        await using var harness = await BootstrapHandshakeHarness.CreateAsync(
            acknowledgementPlan: $$"""{ "rewrite": { "{{field}}": {{poisoned}} } }""",
            silenceTimeout: Silence);

        var failure = await Assert.ThrowsAsync<HostLaunchUnavailableException>(
            () => harness.Supervisor.StartHostAsync(harness.Selection, harness.Runtime, harness.Layout, CancellationToken.None));

        Assert.Equal("host_runtime_unavailable", failure.Category);
        using var applied = JsonDocument.Parse(await AppliedAcknowledgementAsync(harness));
        Assert.Equal(poisoned, applied.RootElement.GetProperty(field).GetRawText());
    }

    /// <summary>
    /// The acknowledgement the child itself says it wrote. It is written before the frame, so it is
    /// there whether the launcher accepted or refused it.
    /// </summary>
    private static async Task<string> AppliedAcknowledgementAsync(BootstrapHandshakeHarness harness) =>
        await File.ReadAllTextAsync(Path.Combine(harness.Layout.DataRoot, "desktop-host-runtime-fixture.ack.applied"));
}
