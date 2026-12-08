using FluentAssertions;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;

namespace GameBuddy.Stardew.Tests;

/// <summary>
/// A `program_submit` CANDIDATE A CASE SUBMITS, READ BY THE DECODER THE MOD'S OWN INBOUND PATH USES: the frame is wire
/// text and <see cref="BridgeProtocol.TryDeserializeBodyProgramSubmitRequest"/> is the producer.
///
/// <para>
/// WHY. <see cref="ActionProgramCandidate"/> is a strict transport record with no validation of its own: a case that
/// spelled it field by field proved its own idea of the candidate, and could name a program id, a node identity, an
/// argument value the frozen Host shape has no spelling for, or a binding map past the wire's bound - and still reach the
/// Authority, so a change to the frame the Host sends could not turn the case red. Measured on this tree: the cases that
/// ask the decoder answer what the wire answers (<c>ModEntry.BodyProgramHandlers</c> parses every submit this way), while
/// the cases that spelled the record asserted a shape no Host produced.
/// </para>
/// </summary>
internal static class WireBodyProgramCandidate
{
    /// <summary>The scope a case uses when it drives an Authority rather than a scope binding.</summary>
    private static readonly BridgeScope SampleScope = new("stardew", "save_01", "world_01", "player_01", "companion_01");

    /// <summary>The candidate <see cref="Envelope"/> carries, for a case that submits it directly.</summary>
    public static ActionProgramCandidate From(string programId, params string[] nodes) =>
        Envelope(SampleScope, programId, nodes).Payload;

    /// <summary>The envelope the Mod's own `program_submit` parser produces for this program and its nodes.</summary>
    public static BridgeEnvelope<ActionProgramCandidate> Envelope(BridgeScope scope, string programId, params string[] nodes)
    {
        BridgeProtocol.TrySerialize(scope, out string scopeJson, out string scopeReason).Should().BeTrue(scopeReason);
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        string frame =
            $"{{\"protocolVersion\":{BridgeProtocol.Version},\"messageId\":\"msg_program_submit\","
            + $"\"correlationId\":\"corr_program_submit\",\"timestampMs\":{now},\"scope\":{scopeJson},"
            + "\"type\":\"program_submit\","
            + $"\"payload\":{{\"programId\":\"{programId}\",\"nodes\":[{string.Join(",", nodes)}]}}}}";
        BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(
                frame, out BridgeEnvelope<ActionProgramCandidate>? envelope, out string reason)
            .Should().BeTrue(reason);
        return envelope!;
    }

    /// <summary>
    /// One node of the payload. Every argument is the typed value the frame carries - a kind and its canonical text -
    /// because that pair, and not the C# record, is what the decoder reads.
    /// </summary>
    public static string Node(
        string nodeId,
        string actionId,
        (string Name, string Kind, string Value)[] arguments,
        string[]? dependsOn = null) =>
        $"{{\"nodeId\":\"{nodeId}\",\"actionId\":\"{actionId}\",\"arguments\":{{{Arguments(arguments)}}},"
        + $"\"dependsOn\":[{Identifiers(dependsOn)}],\"bindings\":{{}}}}";

    private static string Arguments((string Name, string Kind, string Value)[] arguments) =>
        string.Join(
            ",",
            arguments.Select(argument =>
                $"\"{argument.Name}\":{{\"type\":\"{argument.Kind}\",\"canonicalValue\":\"{argument.Value}\"}}"));

    private static string Identifiers(string[]? values) =>
        string.Join(",", (values ?? Array.Empty<string>()).Select(value => $"\"{value}\""));
}
