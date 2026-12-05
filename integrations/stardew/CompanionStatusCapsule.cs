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

    private const int PaddingX = 12;

    private const int PaddingY = 8;

    private const int DotSize = 10;

    private const int DotGap = 8;

    private const float CollapsedContrast = 0.8f;

    /// <summary>The engine's own 9-slice box, cut from <c>Game1.menuTexture</c> exactly as menus cut it.</summary>
    private static readonly Rectangle BoxSource = new(0, 256, 60, 60);

    private int cachedVersion = -1;
    private bool cachedCollapsed;
    private bool cachedDotOnly;
    private string cachedText = string.Empty;
    private Vector2 cachedMeasure;
    private int cachedBoxWidth;
    private int cachedBoxHeight;

    /// <summary>
    /// Where the capsule sits: the top-left of the title-safe rectangle, inset once more.
    ///
    /// <para>
    /// Title-safe is the 5% margin the engine's own HUD keeps for itself (`GetTitleSafeArea` is that rectangle), and its
    /// top-left is the region vanilla and the mainstream UI mods leave empty: <c>DayTimeMoneyBox</c> owns the top-right and
    /// <c>BuffsDisplay</c> grows left from it, the <c>ChatBox</c> and <c>HUDMessage</c> stack sit at the bottom-left, and the
    /// toolbar spans the bottom.
    /// </para>
    /// <para>
    /// COMPUTED HERE, NOT READ FROM THE ENGINE. `MonoGame`'s <c>Viewport.TitleSafeArea</c> is the whole viewport unless
    /// something sets it, and the game's own <c>GetTitleSafeArea()</c> extension is not reachable from a Mod assembly - so a
    /// capsule that read either landed at the raw corner (measured 2026-12-06 in a real run: the label sat at the window's
    /// inner edge, 16 px in, not in the safe box). The 5% split is written out so the anchor is a rule a reader can check.
    /// </para>
    /// </summary>
    internal static Rectangle Anchor(Viewport viewport)
    {
        int insetX = viewport.Width / 20;
        int insetY = viewport.Height / 20;
        return new Rectangle(viewport.X + insetX + Inset, viewport.Y + insetY + Inset, 0, 0);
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
    /// `menuOpen` (<c>Game1.activeClickableMenu != null</c>) means the player is in a chest, a shop or a dialogue. The
    /// capsule folds to the dot alone there: menu buttons own that screen, and a label beside them is a label the player
    /// will read as part of the menu.
    /// </para>
    /// </summary>
    internal void Draw(
        SpriteBatch batch,
        CompanionStatusBoard board,
        long nowMs,
        string companionName,
        string? locale,
        bool sceneTransition,
        bool menuOpen)
    {
        bool attention = board.IsAttention;
        if (sceneTransition && !attention) return;
        bool dotOnly = menuOpen || sceneTransition;
        bool collapsed = !dotOnly && board.IsCollapsed(nowMs);
        string text = dotOnly
            ? string.Empty
            : CompanionStatusCopy.Resolve(board.Displayed, board.DisplayedReason, collapsed, companionName, locale);
        this.RefreshCache(board.Version, collapsed, dotOnly, text);

        Rectangle anchor = Anchor(Game1.graphics.GraphicsDevice.Viewport);
        // NOTHING HERE MOVES, AND EVERYTHING HERE IS SOLID. A pulsing or blinking status is one that keeps asking to be
        // looked at; semi-transparent text over a bright farm reads as blurry, which was measured on a real screen
        // (2026-12-06) before this was opaque. So: no animation, full opacity, and the engine's own 9-slice panel - the
        // frame is the Stardew look, and the calm comes from it being SMALL and never moving.
        if (!dotOnly && !collapsed)
        {
            IClickableMenu.drawTextureBox(
                batch,
                Game1.menuTexture,
                BoxSource,
                anchor.X,
                anchor.Y,
                this.cachedBoxWidth,
                this.cachedBoxHeight,
                Color.White,
                1f,
                false);
        }

        int dotX = dotOnly || collapsed ? anchor.X : anchor.X + PaddingX;
        int dotY = dotOnly || collapsed
            ? anchor.Y
            : anchor.Y + (this.cachedBoxHeight - DotSize) / 2;
        batch.Draw(
            Game1.staminaRect,
            new Rectangle(dotX, dotY, DotSize, DotSize),
            CompanionStatusCopy.DotColor(board.Displayed));
        if (dotOnly) return;

        // A folded idle capsule is the dot and her name with no panel behind it: present, and nothing to read.
        int textX = collapsed ? dotX + DotSize + DotGap / 2 : dotX + DotSize + DotGap;
        int textY = collapsed
            ? anchor.Y + DotSize / 2 - (int)(this.cachedMeasure.Y / 2f)
            : anchor.Y + (this.cachedBoxHeight - (int)this.cachedMeasure.Y) / 2;
        Utility.drawTextWithShadow(
            batch,
            this.cachedText,
            Game1.smallFont,
            new Vector2(textX, textY),
            Game1.textColor * (collapsed ? CollapsedContrast : 1f),
            1f,
            -1f,
            shadowIntensity: collapsed ? 0.35f : 1f);
    }

    private void RefreshCache(int version, bool collapsed, bool dotOnly, string text)
    {
        if (version == this.cachedVersion
            && collapsed == this.cachedCollapsed
            && dotOnly == this.cachedDotOnly
            && string.Equals(text, this.cachedText, StringComparison.Ordinal))
            return;
        this.cachedVersion = version;
        this.cachedCollapsed = collapsed;
        this.cachedDotOnly = dotOnly;
        this.cachedText = text;
        this.cachedMeasure = text.Length == 0 ? Vector2.Zero : Game1.smallFont.MeasureString(text);
        this.cachedBoxWidth = (int)this.cachedMeasure.X + PaddingX * 2 + DotSize + DotGap;
        this.cachedBoxHeight = System.Math.Max(
            DotSize + PaddingY * 2,
            (int)this.cachedMeasure.Y + PaddingY * 2);
    }
}
