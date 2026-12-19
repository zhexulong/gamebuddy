using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Serialization;
using StardewValley;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The engine statics one native tool swing dereferences and a headless process does not have, supplied for the duration
/// of the swing and put back afterwards.
///
/// <para>
/// <c>Hoe.DoFunction</c> ends every tilled tile in <c>Game1.multiplayer.broadcastSprites</c> with a sprite built from
/// `TileSheets\animations`; <c>Multiplayer.broadcastSprites</c> itself only appends to the location's temporary sprite
/// list and returns while <c>Game1.IsMultiplayer</c> is false (Multiplayer.cs:460-466), and the sprite's texture is the
/// one thing a content manager is asked for - neither is read by the tilling path, so the doubles answer only what this
/// process cannot.
/// </para>
///
/// <para>
/// ONE DECLARATION, TWO CALLERS: the charged-footprint coverage case and the engine-swing case both drive
/// <c>Hoe.DoFunction</c> for real, and a second copy of these three statics would be a second authority over what "a
/// swing this process can run" means.
/// </para>
/// </summary>
internal sealed class ToolSwingProcessScope : IDisposable
{
    private static readonly FieldInfo MultiplayerField =
        typeof(Game1).GetField("multiplayer", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static readonly FieldInfo ContentField =
        typeof(Game1).GetField("content", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)!;

    private static readonly FieldInfo LocationDataField =
        typeof(Game1).GetField("locationData", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)!;

    private readonly object? multiplayerBefore;
    private readonly object? contentBefore;
    private readonly object? locationDataBefore;

    private ToolSwingProcessScope()
    {
        this.multiplayerBefore = MultiplayerField.GetValue(null);
        this.contentBefore = ContentField.GetValue(null);
        this.locationDataBefore = LocationDataField.GetValue(null);
    }

    internal static ToolSwingProcessScope Create(bool preserveContent = false)
    {
        var scope = new ToolSwingProcessScope();
        MultiplayerField.SetValue(null, FormatterServices.GetUninitializedObject(typeof(Multiplayer)));
        if (preserveContent) return scope;
        ContentField.SetValue(null, FormatterServices.GetUninitializedObject(typeof(NoContentManager)));
        // The ONE `Data/Locations` lookup a tilled tile makes: `Hoe.DoFunction` ends each tile in
        // `checkForBuriedItem`, whose first line is `GetData()` (GameLocation.cs:15211) - an EMPTY table is the honest
        // value for a process that loaded no locations, and every row the engine would read from it is optional.
        // Created as the concrete table the engine's own `Game1.locationData` is, keyed ordinally like every other
        // engine data table, so a later read by name compares the way the game's does.
        LocationDataField.SetValue(null, new Dictionary<string, StardewValley.GameData.Locations.LocationData>(StringComparer.Ordinal));
        return scope;
    }

    public void Dispose()
    {
        MultiplayerField.SetValue(null, this.multiplayerBefore);
        ContentField.SetValue(null, this.contentBefore);
        LocationDataField.SetValue(null, this.locationDataBefore);
    }
}

/// <summary>
/// The engine's asset lookup, answering nothing: the only thing a swing's cosmetic sprite asks it for is a texture this
/// process has no graphics device to load.
/// </summary>
internal sealed class NoContentManager : LocalizedContentManager
{
    /// <summary>
    /// Declared only so the type can exist: this instance is never constructed, it is an uninitialized object whose one
    /// overridden method is all anyone calls.
    /// </summary>
    private NoContentManager()
        : base(null!, "Content")
    {
    }

    public override T Load<T>(string assetName) => default!;
}
