using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// The always-on companion capsule: one dot and one short line in the top-left title-safe corner of the HUD.
///
/// <para>
/// WHY THE HUD PASS AND NOT THE WORLD PASS. The world pass is where the companion's speech bubble is drawn, and it is
/// also drawn under weather and inside the lightmap. A status a player must be able to trust is not decoration on the
/// scene: it belongs above everything, in the pass the game draws its own HUD in (<c>Game1.cs:13805</c>,
/// <c>RenderSteps.Hud</c>), which is also the only pass whose coordinate space is the raw viewport - the same space
/// <c>drawHUD</c> itself uses when it asks for <c>GetTitleSafeArea()</c> (<c>Game1.cs:14502</c>).
/// </para>
/// <para>
/// WHY IT CANNOT STEAL A CLICK. Nothing here is a menu and nothing here reads input: the capsule is drawn from
/// <c>Display.RenderedHud</c> and has no hit-testing surface at all, so a player reaching for a chest under it is not
/// reaching into a second UI.
/// </para>
/// <para>
/// WHY THERE IS NO PER-FRAME WORK. Everything expensive happens on a state CHANGE, against
/// <see cref="CompanionStatusBoard.Version"/>: the sentence, its measurement and the box it needs are decided once and
/// reused, and a frame that changed nothing allocates nothing and measures nothing. A 60 Hz overlay that formats a string
/// every frame is a garbage collector pause in a game loop that is already the slowest thing the player is running.
/// </para>
/// </summary>
internal sealed class CompanionStatusCapsule
{
    /// <summary>The gap between the title-safe edge and the capsule, in HUD pixels.</summary>
    internal const int Inset = 16;

    /// <summary>How far the capsule drops where the engine draws its own top-left counter (the mine's depth).</summary>
    internal const int MineHudClearance = 56;

    private const int PaddingX = 12;

    private const int PaddingY = 8;

    private const int DotSize = 10;

    private const int DotGap = 8;


    /// <summary>The engine's own 9-slice box, cut from <c>Game1.menuTexture</c> exactly as menus cut it.</summary>
    private static readonly Rectangle BoxSource = new(0, 256, 60, 60);

    private int cachedVersion = -1;
    private bool cachedDotOnly;
    private string cachedText = string.Empty;
    private Vector2 cachedMeasure;
    private int cachedBoxWidth;
    private int cachedBoxHeight;

    /// <summary>
    /// Where the capsule sits: the top-left of the title-safe rectangle, inset once more.
    ///
    /// <para>
    /// The title-safe rectangle is the engine's own answer to `may anything be drawn here`
    /// (<c>Viewport.GetTitleSafeArea</c>), and its top-left is the one region vanilla and the mainstream UI mods leave
    /// empty: <c>DayTimeMoneyBox</c> owns the top-right and <c>BuffsDisplay</c> grows left from it, the <c>ChatBox</c> and
    /// <c>HUDMessage</c> stack sit at the bottom-left, and the toolbar spans the bottom.
    /// </para>
    /// </summary>
    internal static Rectangle Anchor(Viewport viewport, bool avoidTopLeftHud = false)
    {
        // `TitleSafeArea` is MonoGame's own 90%-centred rectangle, the same one `drawHUD` reads through its
        // `GetTitleSafeArea()` extension (`Game1.cs:14502`). The property is used rather than that extension because the
        // extension lives in the game's own assembly.
        Rectangle safe = viewport.TitleSafeArea;
        // THE MINE DRAWS ITS OWN DEPTH COUNTER IN THE SAME CORNER, from the top-left of the HUD with no title-safe inset. The
        // capsule yields to it there (measured by review 2026-12-06): two numbers stacked on each other is worse than a status
        // one line lower, and the mine's counter is the one the player is reading while they descend.
        int top = safe.Top + Inset + (avoidTopLeftHud ? MineHudClearance : 0);
        return new Rectangle(safe.Left + Inset, top, 0, 0);
    }

    /// <summary>
    /// Draws this frame's capsule, or nothing.
    ///
    /// <para>
    /// `sceneTransition` (<c>Game1.eventUp || Game1.farmEvent != null</c>) is the engine saying it has taken the screen: a
    /// cutscene or a festival is playing and <c>drawHUD</c> itself returns without drawing anything (<c>Game1.cs:14497</c>).
    /// A healthy status has nothing to say during one, so it is not drawn; an attention state is, but only as its dot -
    /// a player whose companion dropped mid-cutscene still gets to see that something needs them, without a box landing
    /// on top of the performance.
    /// </para>
    /// <para>
    /// `menuOpen` (<c>Game1.activeClickableMenu != null</c>) means the player is in a chest, a shop or a dialogue. A HEALTHY
    /// capsule folds to the dot alone there: menu buttons own that screen, and a label beside them is a label the player will
    /// read as part of the menu. AN ATTENTION STATE IS THE EXCEPTION (measured by review 2026-12-06): a 10-pixel red dot over a
    /// chest cannot say whether she disconnected or the model refused, and the player is looking at the screen precisely when
    /// the menu is open. It keeps one short line, still read-only and still outside the menu's own controls.
    /// </para>
    /// </summary>
    internal void Draw(
        SpriteBatch batch,
        CompanionStatusBoard board,
        string companionName,
        string? locale,
        bool sceneTransition,
        bool menuOpen,
        bool avoidTopLeftHud = false)
    {
        bool attention = board.IsAttention;
        if (sceneTransition && !attention) return;
        // Under a menu, only an ATTENTION state keeps its sentence; during a cutscene even that stays a dot, because the
        // festival owns the screen and a box over it is worse than a dot that at least names a colour.
        bool dotOnly = sceneTransition || (menuOpen && !attention);
        string text = dotOnly
            ? string.Empty
            : CompanionStatusCopy.Resolve(board.Displayed, board.DisplayedReason, companionName, locale);
        this.RefreshCache(board.Version, dotOnly, text);

        Rectangle anchor = Anchor(Game1.graphics.GraphicsDevice.Viewport, avoidTopLeftHud);
        float opacity = dotOnly ? 0.85f : 1f;
        // NOTHING MOVES. A pulsing status is one that keeps asking to be looked at; a player farming for an hour should not
        // be interrupted by a companion who is merely working. This is the ONLY difference from the first design.

        if (!dotOnly)
        {
            IClickableMenu.drawTextureBox(
                batch,
                Game1.menuTexture,
                BoxSource,
                anchor.X,
                anchor.Y,
                this.cachedBoxWidth,
                this.cachedBoxHeight,
                Color.White * opacity,
                1f,
                false);
        }

        int dotY = dotOnly ? anchor.Y : anchor.Y + (this.cachedBoxHeight - DotSize) / 2;
        int dotX = dotOnly ? anchor.X : anchor.X + PaddingX;
        batch.Draw(
            Game1.staminaRect,
            new Rectangle(dotX, dotY, DotSize, DotSize),
            CompanionStatusCopy.DotColor(board.Displayed));
        if (dotOnly) return;

        int textX = dotX + DotSize + DotGap;
        int textY = anchor.Y + (this.cachedBoxHeight - (int)this.cachedMeasure.Y) / 2;
        Utility.drawTextWithShadow(
            batch,
            this.cachedText,
            Game1.smallFont,
            new Vector2(textX, textY),
            Game1.textColor * opacity,
            1f,
            -1f,
            shadowIntensity: 0.5f);
    }

    private void RefreshCache(int version, bool dotOnly, string text)
    {
        if (version == this.cachedVersion
            && dotOnly == this.cachedDotOnly
            && string.Equals(text, this.cachedText, StringComparison.Ordinal))
            return;
        this.cachedVersion = version;
        this.cachedDotOnly = dotOnly;
        this.cachedText = text;
        this.cachedMeasure = text.Length == 0 ? Vector2.Zero : Game1.smallFont.MeasureString(text);
        this.cachedBoxWidth = (int)this.cachedMeasure.X + PaddingX * 2 + DotSize + DotGap;
        this.cachedBoxHeight = System.Math.Max(
            DotSize + PaddingY * 2,
            (int)this.cachedMeasure.Y + PaddingY * 2);
    }
}
