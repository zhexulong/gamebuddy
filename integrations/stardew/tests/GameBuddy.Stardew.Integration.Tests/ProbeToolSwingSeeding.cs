using System;
using System.Reflection;
using HarmonyLib;
using StardewValley;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The farmer-and-sprite state the ENGINE installs for a tool use, which an uninitialized probe instance never carries.
///
/// <para>
/// A tool swing is a multi-tick engine lifecycle, not a call: <c>Farmer.BeginUsingTool</c> fires a <c>NetEvent0</c>
/// whose handler arms <c>Tool.beginUsing</c>, the release starts a four-frame sprite animation
/// (<c>Tool.endUsing</c> -> <c>animateOnce(160/168/176/184)</c>, Tool.cs:605-622), the frame at index 2 carries
/// <c>Farmer.useTool</c> - which is where <c>Tool.DoFunction</c> runs - and the last frame's <c>Farmer.canMoveNow</c>
/// clears <c>Farmer.UsingTool</c>. Three pieces of that are state the engine's own constructors and
/// <c>initNetFields</c> would have supplied on a save, and <see cref="TargetFamilyCompletenessTests.TargetFamilyWorld"/>
/// builds its farmer and sprite with <c>FormatterServices.GetUninitializedObject</c>:
/// </para>
/// <list type="number">
/// <item>the two <c>NetEvent0</c>s and their subscriptions (Farmer.cs:871-873, :2226-2227). <c>SeedMissingNetFields</c>
/// cannot supply them: <c>NetEvent0</c> declares only <c>NetEvent0(bool interpolate = false)</c>, so it has no
/// parameterless constructor to instantiate. Without the subscription <c>BeginUsingTool</c> throws
/// <c>NullReferenceException</c> instead of arming the swing.</item>
/// <item>the sprite's owner (<c>FarmerSprite.SetOwner</c>). A probe farmer attaches its sprite through the
/// <c>sprite</c> NetRef field rather than the property, so nothing sets it, and the animation table dereferences it
/// (<c>requester.owner.ActiveObject</c>, FarmerSprite.cs:1160).</item>
/// <item><c>Game1.wasMouseVisibleThisFrame</c>. A headless process has no cursor, so the engine's own reading is
/// false: <c>Character.GetToolLocation</c> reads this flag to choose between the click and the facing tile
/// (Character.cs:1245), and <c>Farmer.useTool</c> swings wherever that answers. Leaving it true sends every headless
/// swing down the mouse path into state this process has not got.</item>
/// </list>
/// </summary>
internal static class ProbeToolSwingSeeding
{
    /// <summary>
    /// Gives <paramref name="sprite"/> its owner and <paramref name="actor"/> its tool-use events, and states the
    /// cursor fact a headless process has. Called from the fixture's own <c>Create</c>, so every world gets it.
    /// </summary>
    internal static void Install(Farmer actor, FarmerSprite sprite)
    {
        sprite.SetOwner(actor);
        WireToolUseEvent(actor, "beginUsingToolEvent", "performBeginUsingTool");
        WireToolUseEvent(actor, "endUsingToolEvent", "performEndUsingTool");
        Game1.wasMouseVisibleThisFrame = false;
        // THE FIXTURE INSTALLS THE SAME OVERRIDE THE MOD INSTALLS. Without it this process has nothing that answers
        // `GetToolLocation` for a managed swing, and a test could only pass by turning the cursor fact off - which is the
        // 躲 the plan names: the suite would then never exercise the path the live game runs (`wasMouseVisibleThisFrame = true`).
        if (ManagedToolSwingProbe.Installed is null)
        {
            string? failure = ManagedToolSwingProbe.TryInstall(
                new Harmony("gamebuddy.fixture.managed-swing"),
                _ => { });
            if (failure is not null) throw new InvalidOperationException($"fixture could not install the managed swing: {failure}");
        }
    }

    /// <summary>
    /// One of the two <c>NetEvent0</c>s a tool use travels through, constructed and subscribed the way
    /// <c>Farmer.initNetFields</c> does it (Farmer.cs:871-873, :2226-2227).
    ///
    /// <para>
    /// This is the narrow half of <c>initNetFields</c> on purpose. The full method also registers dozens of fields this
    /// world has already seeded by hand, and calling it a second time re-adds them to a <c>NetFields</c> book the
    /// constructor never built (<c>NetFields.AddField</c> throws on the first field whose book is missing) - so the pair
    /// a swing actually needs is supplied, through the engine's own event and the engine's own handler, and nothing else
    /// is re-derived.
    /// </para>
    /// </summary>
    private static void WireToolUseEvent(Farmer actor, string eventField, string handler)
    {
        var netEvent = (Netcode.NetEvent0)Activator.CreateInstance(
            typeof(Farmer).GetField(eventField, BindingFlags.Instance | BindingFlags.NonPublic)!.FieldType,
            new object[] { true })!;
        typeof(Farmer)
            .GetField(eventField, BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(actor, netEvent);
        EventInfo onEvent = typeof(Netcode.NetEvent0).GetEvent("onEvent", BindingFlags.Instance | BindingFlags.Public)!;
        MethodInfo target = typeof(Farmer).GetMethod(handler, BindingFlags.Instance | BindingFlags.NonPublic)!;
        onEvent.AddEventHandler(netEvent, Delegate.CreateDelegate(onEvent.EventHandlerType!, actor, target));
    }
}
