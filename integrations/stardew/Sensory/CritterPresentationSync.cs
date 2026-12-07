using System;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;

namespace GameBuddy.Stardew.Sensory;

/// <summary>
/// The frog the OTHER side saw, put into this world so both players see the same critter.
///
/// <para>
/// WHY THIS IS NOT THE FACT CHANNEL. `noticed_critter` is a STATEMENT about her world and travels on the authenticated
/// bridge (`BridgeSession.TryCreateWorldFactEvent`); a frog is a game ENTITY, which is what the Mod-to-Mod game-world
/// message channel exists for. Two channels, two kinds of thing - the fact is not respelled here, and the frog is not a
/// fact. The player's own client only ever sent the fact before this, so a frog that jumped out of the player's weeds
/// existed in one world and nowhere else, while the companion's own frogs likewise never reached the player.
/// </para>
///
/// <para>
/// A REMOTE COPY IS NEVER RE-BROADCAST. Applying an arrival calls the very engine method whose Harmony postfix starts this
/// path (`GameLocation.addJumperFrog`), so without the guard two clients would keep answering each other. `IsApplyingRemote`
/// is that guard, set for the whole of the engine call and cleared in a finally.
/// </para>
/// </summary>
internal static class CritterPresentationSync
{
    /// <summary>The mod-message type. A message type, not a world fact kind: it carries an entity.</summary>
    internal const string MessageType = "GameBuddy.CritterJumped";

    /// <summary>True while this client is placing a frog it was told about, so the arrival is not sent back.</summary>
    internal static bool IsApplyingRemote { get; private set; }

    /// <summary>What travels: which map, which tile, and which species word the fact channel also uses.</summary>
    internal sealed record Payload(string Location, int X, int Y, string Species);

    /// <summary>
    /// Tell the other side about one arrival. Silent when this session is a single player's, because a broadcast nobody
    /// can receive is not a fact about anything.
    /// </summary>
    internal static void Broadcast(IMultiplayerHelper multiplayer, IManifest manifest, GameLocation? location, int tileX, int tileY, string species)
    {
        if (!Context.IsMultiplayer || IsApplyingRemote || location is null) return;
        try
        {
            multiplayer.SendMessage(
                new Payload(location.NameOrUniqueName, tileX, tileY, species),
                MessageType,
                new[] { manifest.UniqueID });
        }
        catch (Exception)
        {
            // A peer that went away mid-send is not an arrival that failed: the local frog already jumped, and the fact it
            // may have earned travels on the bridge. Said nothing here on purpose - the caller's own log is the place for a
            // refused broadcast, and there is nothing to undo.
        }
    }

    /// <summary>
    /// Put the arrival into this world. The map is looked up by the name the sender published, and a map this client does
    /// not hold answers nothing rather than inventing one.
    /// </summary>
    internal static void Apply(Payload? payload, Action<string>? log = null)
    {
        if (payload is null || string.IsNullOrEmpty(payload.Location)) return;
        GameLocation? location = Game1.getLocationFromName(payload.Location);
        if (location is null)
        {
            log?.Invoke($"critter_presentation_map_not_held:{payload.Location}");
            return;
        }
        IsApplyingRemote = true;
        try
        {
            location.addJumperFrog(new Vector2(payload.X, payload.Y));
        }
        finally
        {
            IsApplyingRemote = false;
        }
    }
}
