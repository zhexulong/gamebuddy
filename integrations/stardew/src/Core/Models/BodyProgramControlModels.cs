using System.Text.Json.Serialization;

namespace GameBuddy.Stardew.Core.Models;

/// <summary>Inbound Body Program reprioritize request: demote an unattended program or promote an urgent one safely at node boundaries.</summary>
public sealed record BridgeBodyProgramReprioritizeRequest(string ProgramId, string Priority);

public sealed record BridgeBodyProgramReprioritizeResult(
    string Code,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] BridgeBodyProgramStatusSnapshot? Snapshot
);
