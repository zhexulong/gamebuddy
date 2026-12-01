namespace GameBuddy.Stardew.Core.Models;

public sealed record BridgeWildTreeSaplingTarget(string TargetId, string Location, int X, int Y, string TreeType, int GrowthStage, float Health);
public sealed record BridgeMossyTreeTarget(string TargetId, string Location, int X, int Y, string TreeType, int GrowthStage, bool HasMoss, bool Tapped);
public sealed record BridgeTreeSaplingTarget(string TargetId, int Slot, int X, int Y, string QualifiedItemId, string DisplayName);
