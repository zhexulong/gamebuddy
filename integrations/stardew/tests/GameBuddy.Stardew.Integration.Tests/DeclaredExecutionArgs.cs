using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Tests;

/// <summary>
/// THE ARGUMENTS ONE CATALOGUE ROW DECLARES, each carrying a value that row's own declaration accepts.
///
/// <para>
/// WHY A FIXTURE RATHER THAN A LIST PER CASE. Several gates here drive a POPULATION - the modal family, the durability
/// funnel, the admission census - and each one used to spell a shape of its own: the modal family passed no arguments at
/// all, and the durability probe passed only the family arguments it happened to think of. Both were requests the Mod's
/// own parser refuses (`answer_dialogue` declares `responseKey`, `respond_level_up` declares `choice`/`expectedSkill`/
/// `expectedLevel`, `till_soil` declares `x`/`y`/`charge`), so the gate answered a question about its own literal rather
/// than about the row. Reading the row's descriptor here is what makes the request one the wire can carry, for every row,
/// without a second list of argument names to keep true.
/// </para>
/// </summary>
internal static class DeclaredExecutionArgs
{
    /// <summary>
    /// The arguments <paramref name="actionId"/>'s descriptor declares, or none for a row this catalogue does not own.
    /// <paramref name="exactExpectedQualifiedItemId"/> is for the actions whose acceptance facts pin one item id: the
    /// row states it, the caller passes it through, and no caller restates this builder to add it.
    /// </summary>
    internal static BridgeExecutionArgs For(string actionId, string? exactExpectedQualifiedItemId = null)
    {
        IReadOnlyList<FarmhandActionArgument> declared = FarmhandActionCatalog.DescriptorOf(actionId)?.Arguments
            ?? Array.Empty<FarmhandActionArgument>();
        bool declares(string name) => declared.Any(argument => string.Equals(argument.Name, name, StringComparison.Ordinal));
        string? firstEnum(string name) => declared
            .FirstOrDefault(argument => string.Equals(argument.Name, name, StringComparison.Ordinal))?.Enum is { Count: > 0 } members
                ? members[0]
                : null;
        return new BridgeExecutionArgs
        {
            X = declares("x") ? 0f : null,
            Y = declares("y") ? 0f : null,
            Slot = declares("slot") ? 0 : null,
            ChestId = declares("chestId") ? "probe_chest" : null,
            ExpectedQualifiedItemId = declares("expectedQualifiedItemId") ? exactExpectedQualifiedItemId ?? "probe_item" : null,
            ExpectedTargetId = declares("expectedTargetId") ? "probe_target" : null,
            ExpectedPlayerId = declares("expectedPlayerId") ? "probe_player" : null,
            Destination = declares("destination") ? new BridgeNavigationDestinationSelector("label", "Farm", null) : null,
            Emote = declares("emote") ? firstEnum("emote") ?? FarmhandActionCatalog.EmoteEnum[0] : null,
            Direction = declares("direction") ? firstEnum("direction") ?? FarmhandActionCatalog.DirectionEnum[0] : null,
            Tool = declares("tool") ? firstEnum("tool") ?? FarmhandActionCatalog.ToolEnum[0] : null,
            ResponseKey = declares("responseKey") ? "probe_response" : null,
            Quantity = declares("quantity") ? 1 : null,
            Text = declares("text") ? "probe" : null,
            BuildingType = declares("buildingType") ? "probe_building" : null,
            LeftSlot = declares("leftSlot") ? 0 : null,
            RightSlot = declares("rightSlot") ? 0 : null,
            ColorSelection = declares("colorSelection") ? 0 : null,
            Choice = declares("choice") ? FarmhandActionCatalog.LevelUpChoiceEnum[0] : null,
            ExpectedSkill = declares("expectedSkill") ? 0 : null,
            ExpectedLevel = declares("expectedLevel") ? 1 : null,
            Charge = declares("charge") ? ToolCharge.Minimum : null,
        };
    }
}
