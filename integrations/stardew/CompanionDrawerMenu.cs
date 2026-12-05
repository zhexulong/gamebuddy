using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using Microsoft.Xna.Framework.Input;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// The companion drawer: her recent conversation, her connection state, a stop button, and one input line - in the game's
/// own menu layer, with the original chat box left exactly as it is.
///
/// <para>
/// WHY A MENU AND NOT AN OVERLAY. The native chat box fades, blends the lobby's joins and broadcasts into the
/// conversation, and loses a draft when a send cannot be delivered. The last of those is the one that costs a player
/// real work, and the engine's own answer to "a UI that owns the keyboard" is an <see cref="IClickableMenu"/>: while one
/// is active, <c>Game1.Update</c> takes the <c>updateActiveMenu</c> branch (<c>Game1.cs:4274</c>) and never runs
/// <c>updateControlInput</c> (<c>:4286</c>), so no movement, tool or action key can reach the world while the player is
/// typing here. An overlay that merely draws on top would still let W walk the farmer away mid-sentence.
/// </para>
/// <para>
/// WHY THE ORIGINAL CHAT BOX IS UNTOUCHED. `T` still opens it, `/stop` still works, and every automation that reads or
/// drives the native box keeps working. This is an additional surface, not a replacement.
/// </para>
/// <para>
/// WHAT IT DOES NOT DO. It sends nothing on its own, stores nothing on disk, and shows no wire code: the status line is
/// the same registered copy the capsule draws, and a refusal is one of
/// <see cref="PlayerInteractionNotice"/>'s sentences.
/// </para>
/// </summary>
internal sealed class CompanionDrawerMenu : IClickableMenu
{
    internal const int PanelWidth = 620;

    internal const int PanelHeight = 400;

    private const int HeaderHeight = 44;

    private const int FooterHeight = 104;

    private const int Padding = 24;

    private const int LineGap = 4;

    private const int MaximumWrappedLines = 40;

    private readonly CompanionConversationLog log;
    private readonly CompanionDrawerState state;
    private readonly CompanionStatusBoard board;
    private readonly Func<string, string?> deliver;
    private readonly Func<string?> stop;
    private readonly Func<string> companionName;
    private readonly Func<long> nowMs;
    private readonly Action<string> trace;
    private readonly string? locale;
    private readonly TextBox input;
    private readonly List<string> wrapped = new(MaximumWrappedLines);
    private int wrappedLogVersion = -1;
    private int statusVersion = -1;
    private string statusRefusal = string.Empty;
    private string statusLine = string.Empty;
    private KeyboardState previousKeys;
    private Rectangle stopButtonBounds;
    private Rectangle inputBounds;

    /// <summary>
    /// Builds the drawer around the three things it may call: delivering one line, issuing STOP, and reading the
    /// companion's own name. <paramref name="nowMs"/> is the caller's clock, so this class reads no engine time.
    /// </summary>
    internal CompanionDrawerMenu(
        CompanionConversationLog log,
        CompanionDrawerState state,
        CompanionStatusBoard board,
        Func<string, string?> deliver,
        Func<string?> stop,
        Func<string> companionName,
        Func<long> nowMs,
        Action<string> trace,
        string? locale)
        : base(
            (Game1.uiViewport.Width - PanelWidth) / 2,
            (Game1.uiViewport.Height - PanelHeight) / 2,
            PanelWidth,
            PanelHeight,
            showUpperRightCloseButton: true)
    {
        this.trace = trace;
        this.log = log;
        this.state = state;
        this.board = board;
        this.deliver = deliver;
        this.stop = stop;
        this.companionName = companionName;
        this.nowMs = nowMs;
        this.locale = locale;
        this.input = new TextBox(null, null, Game1.smallFont, Game1.textColor)
        {
            X = this.xPositionOnScreen + Padding,
            Y = this.yPositionOnScreen + PanelHeight - FooterHeight + 48,
            Width = PanelWidth - Padding * 2,
            Height = 48,
            textLimit = PlayerControlProtocol.MaximumTextLength,
            Text = state.Draft,
        };
        this.input.OnEnterPressed += _ => this.SubmitDraft();
        // The engine's keyboard dispatcher routes typed characters here and nowhere else, which is what keeps `T` from
        // opening the native chat box underneath this menu.
        this.input.Selected = true;
        this.previousKeys = Game1.input.GetKeyboardState();
        this.Layout();
    }

    /// <summary>
    /// Sends the current draft once, through the modifier, and leaves it in place when the line could not go out.
    ///
    /// This is the whole draft-preservation promise in one place: the only path that clears the box is one where the
    /// delivery returned no refusal.
    /// </summary>
    internal bool SubmitDraft()
    {
        string drafted = this.input.Text;
        bool delivered = this.state.Submit(drafted, this.deliver);
        // THE ONE FACT A RUN CAN SEE about this overlay: whether the line went out, and if not, which of the registered
        // reasons stopped it. No text, no draft and no player identity - the sentence is the player's, not the artifact's.
        this.trace(
            $"[companion-drawer] submit;delivered={delivered};reason={this.state.Refusal.Length}"
            + $";draftChars={drafted.Length}");
        if (!delivered) return false;
        this.input.Text = string.Empty;
        this.statusRefusal = string.Empty;
        this.statusVersion = -1;
        this.log.Append(CompanionSpeaker.Player, drafted, this.nowMs());
        return true;
    }

    /// <inheritdoc />
    public override void gameWindowSizeChanged(Rectangle oldBounds, Rectangle newBounds)
    {
        this.xPositionOnScreen = (Game1.uiViewport.Width - PanelWidth) / 2;
        this.yPositionOnScreen = (Game1.uiViewport.Height - PanelHeight) / 2;
        this.Layout();
    }

    /// <inheritdoc />
    public override void update(GameTime time)
    {
        KeyboardState keys = Game1.input.GetKeyboardState();
        if (keys.IsKeyDown(Keys.Escape) && !this.previousKeys.IsKeyDown(Keys.Escape)) this.exitThisMenu();
        this.previousKeys = keys;
        // Assigning the value it already has is the no-op branch of TextBox.Selected, so this holds the dispatcher without
        // re-registering it every tick.
        this.input.Selected = true;
        this.state.SetDraft(this.input.Text);
    }

    /// <inheritdoc />
    public override void receiveLeftClick(int x, int y, bool playSound = true)
    {
        base.receiveLeftClick(x, y, playSound);
        if (this.stopButtonBounds.Contains(x, y))
        {
            this.statusRefusal = this.stop() ?? string.Empty;
            this.statusVersion = -1;
            return;
        }
        if (this.inputBounds.Contains(x, y)) this.input.Selected = true;
    }

    /// <inheritdoc />
    public override void draw(SpriteBatch b)
    {
        IClickableMenu.drawTextureBox(
            b,
            Game1.menuTexture,
            new Rectangle(0, 256, 60, 60),
            this.xPositionOnScreen,
            this.yPositionOnScreen,
            PanelWidth,
            PanelHeight,
            Color.White,
            1f,
            false);
        this.DrawLines(b);
        this.DrawStatus(b);
        this.DrawStop(b);
        this.input.Draw(b);
        base.draw(b);
    }

    /// <inheritdoc />
    public override void emergencyShutDown()
    {
        this.Release();
        base.emergencyShutDown();
    }

    /// <inheritdoc />
    protected override void cleanupBeforeExit()
    {
        this.Release();
        base.cleanupBeforeExit();
    }

    private void Release()
    {
        // The draft belongs to the player and outlives this overlay; the keyboard does not.
        this.state.SetDraft(this.input.Text);
        this.state.Close();
        this.input.Selected = false;
        this.trace($"[companion-drawer] closed;draftChars={this.state.Draft.Length}");
    }

    private void Layout()
    {
        this.input.X = this.xPositionOnScreen + Padding;
        this.input.Y = this.yPositionOnScreen + PanelHeight - FooterHeight + 48;
        this.input.Width = PanelWidth - Padding * 2;
        this.input.Height = 48;
        this.inputBounds = new Rectangle(this.input.X, this.input.Y, this.input.Width, this.input.Height);
        this.stopButtonBounds = new Rectangle(
            this.xPositionOnScreen + PanelWidth - Padding - 132,
            this.yPositionOnScreen + PanelHeight - FooterHeight + 4,
            132,
            36);
    }

    private void DrawLines(SpriteBatch b)
    {
        if (this.log.Count == 0) return;
        if (this.wrappedLogVersion != this.log.Version)
        {
            this.wrappedLogVersion = this.log.Version;
            this.wrapped.Clear();
            IReadOnlyList<CompanionConversationLine> recent = this.log.Recent(MaximumWrappedLines);
            bool zh = string.Equals(this.locale, "zh-CN", StringComparison.Ordinal);
            int textWidth = PanelWidth - Padding * 2;
            for (int index = 0; index < recent.Count; index++)
            {
                CompanionConversationLine line = recent[index];
                string speaker = line.Speaker == CompanionSpeaker.Player
                    ? (zh ? "你：" : "You: ")
                    : (zh ? "她：" : "Her: ");
                foreach (string wrappedLine in Game1.parseText(speaker + line.Text, Game1.smallFont, textWidth).Split('\n'))
                    this.wrapped.Add(wrappedLine);
            }
        }
        int lineHeight = Game1.smallFont.LineSpacing + LineGap;
        int bottom = this.yPositionOnScreen + PanelHeight - FooterHeight - 8;
        int top = this.yPositionOnScreen + HeaderHeight;
        int drawable = System.Math.Max(1, (bottom - top) / lineHeight);
        int first = System.Math.Max(0, this.wrapped.Count - drawable);
        for (int index = first; index < this.wrapped.Count; index++)
        {
            int y = top + (index - first) * lineHeight;
            Utility.drawTextWithShadow(
                b,
                this.wrapped[index],
                Game1.smallFont,
                new Vector2(this.xPositionOnScreen + Padding, y),
                Game1.textColor,
                1f,
                -1f,
                shadowIntensity: 0.5f);
        }
    }

    private void DrawStatus(SpriteBatch b)
    {
        string pendingRefusal = this.statusRefusal.Length == 0 ? this.state.Refusal : this.statusRefusal;
        if (this.statusVersion != this.board.Version
            || !string.Equals(this.statusRefusal, pendingRefusal, StringComparison.Ordinal))
        {
            this.statusVersion = this.board.Version;
            this.statusRefusal = pendingRefusal;
            string refusal = this.statusRefusal.Length == 0
                ? string.Empty
                : PlayerInteractionNotice.Resolve(this.statusRefusal, this.locale);
            string connection = CompanionStatusCopy.Resolve(
                this.board.Displayed,
                this.board.DisplayedReason,
                collapsed: false,
                this.companionName(),
                this.locale);
            this.statusLine = refusal.Length == 0 ? connection : $"{connection} · {refusal}";
        }
        if (this.statusLine.Length == 0) return;
        Utility.drawTextWithShadow(
            b,
            this.statusLine,
            Game1.smallFont,
            new Vector2(this.xPositionOnScreen + Padding, this.yPositionOnScreen + PanelHeight - FooterHeight - 6),
            Game1.textColor * 0.85f,
            1f,
            -1f,
            shadowIntensity: 0.5f);
    }

    private void DrawStop(SpriteBatch b)
    {
        IClickableMenu.drawTextureBox(
            b,
            Game1.menuTexture,
            new Rectangle(0, 256, 60, 60),
            this.stopButtonBounds.X,
            this.stopButtonBounds.Y,
            this.stopButtonBounds.Width,
            this.stopButtonBounds.Height,
            Color.White * 0.9f,
            1f,
            false);
        bool zh = string.Equals(this.locale, "zh-CN", StringComparison.Ordinal);
        string label = zh ? "停下" : "Stop";
        Vector2 measured = Game1.smallFont.MeasureString(label);
        Utility.drawTextWithShadow(
            b,
            label,
            Game1.smallFont,
            new Vector2(
                this.stopButtonBounds.X + (this.stopButtonBounds.Width - measured.X) / 2f,
                this.stopButtonBounds.Y + (this.stopButtonBounds.Height - measured.Y) / 2f),
            Game1.textColor,
            1f,
            -1f,
            shadowIntensity: 0.5f);
    }
}
