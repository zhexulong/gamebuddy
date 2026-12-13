using System.Collections.Generic;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.Core.Protocol;

public static partial class BridgeProtocol
{
    /// <summary>Decode one pushed <c>farmhand_behaviour_hooks_request</c> frame, requiring the single <c>hooks</c> payload key.</summary>
    public static bool TryDeserializeFarmhandBehaviourHooks(
        string json,
        out BridgeEnvelope<FarmhandBehaviourHooks>? envelope,
        out string reasonCode) =>
        TryDeserializeInbound(json, "farmhand_behaviour_hooks_request", out envelope, out reasonCode, "hooks");

    /// <summary>Parse the wire edge word, refusing unknown strings rather than defaulting to level semantics.</summary>
    public static bool TryParseHookEdge(string? word, out HookEdge edge)
    {
        switch (word)
        {
            case "enter":
                edge = HookEdge.Enter;
                return true;
            case "leave":
                edge = HookEdge.Leave;
                return true;
            default:
                edge = HookEdge.Enter;
                return false;
        }
    }

    /// <summary>
    /// Convert a decoded <see cref="FarmhandBehaviourHooks"/> payload into validated <see cref="HookRule"/> entries,
    /// admitting only closed points, <see cref="FarmhandActionCatalog.IsCancelSafeHookAction"/> expressions, and known edges.
    /// </summary>
    public static bool TryBuildBehaviourHookRules(
        FarmhandBehaviourHooks payload,
        out List<HookRule> rules,
        out string? refusalCode)
    {
        rules = new List<HookRule>();
        foreach (FarmhandBehaviourHook hook in payload.Hooks)
        {
            if (!HookSafetyEnvelope.IsKnownPoint(hook.Point))
            {
                refusalCode = "invalid_farmhand_behaviour_hook_point";
                return false;
            }
            if (!FarmhandActionCatalog.IsCancelSafeHookAction(hook.ActionId))
            {
                refusalCode = "invalid_farmhand_behaviour_hook_action";
                return false;
            }
            if (!TryParseHookEdge(hook.Edge, out HookEdge edge))
            {
                refusalCode = "invalid_farmhand_behaviour_hook_edge";
                return false;
            }
            rules.Add(new HookRule(hook.Point, hook.ActionId, hook.DebounceMs, edge));
        }
        refusalCode = null;
        return true;
    }
}
