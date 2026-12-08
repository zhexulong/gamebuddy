using System.Collections.Generic;

namespace GameBuddy.Stardew.Core.Policy;

/// <summary>
/// One card rule on the wire: the closed point, the cancel-safe action, its edge and its debounce.
///
/// <para>
/// THE HOST HAS ALREADY JUDGED IT. `host/src/behaviour-hooks.ts` refuses an unknown point, a destructive action, a
/// missing edge, a debounce under the ping-pong floor and a duplicate rule before this record is ever built, and it does
/// so against the Mod's own published surface. The Mod therefore does NOT re-litigate the vocabulary here - it enforces
/// the half that needs the world (the four boundaries and the single winner) and refuses a rule it cannot act on by name
/// at the point of use.
/// </para>
/// </summary>
public sealed record FarmhandBehaviourHook
{
    public string Point { get; init; } = string.Empty;

    public string ActionId { get; init; } = string.Empty;

    /// <summary>`enter` or `leave`: both are edges, and neither means "every scan".</summary>
    public string Edge { get; init; } = string.Empty;

    public int DebounceMs { get; init; }
}

/// <summary>
/// The pushed hook table for one world.
///
/// <para>
/// AN EMPTY LIST IS A STATEMENT, not an absent one: it says the card carries no hooks, so a world that had some and now
/// has none stops scanning rather than keeping the old rules alive. The frame is one-way like the action policy it sits
/// beside, and the answer is the `catalog_update`-shaped publication the Host already validates - a second correlated
/// receipt for the same fact would be two spellings of one answer.
/// </para>
/// </summary>
public sealed record FarmhandBehaviourHooks
{
    public List<FarmhandBehaviourHook> Hooks { get; init; } = new();
}
