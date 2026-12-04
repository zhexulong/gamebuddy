using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

/// <summary>
/// One companion line as the WORLD shows it: the engine's own speech bubble - rounded box, corners and pointer - over
/// her head, drawn by whichever client is rendering her.
///
/// <para>
/// WHY IT IS NOT A SPRITE ANY MORE. The previous shape broadcast two <c>TemporaryAnimatedSprite</c>s: the glyphs, and a
/// panel assembled here out of the bubble's CENTRE tile stretched to the text's size. The glyph half arrived intact; the
/// panel half could not, because a sprite's panel is a rectangle with no corners, no edges and no tail - a right-angled
/// box where the game draws a rounded bubble with a pointer. The engine's own 9-slice box is public on the target
/// version (<c>SpriteText.cs:456</c>, the same one <c>PetBowl.cs:137</c>, <c>Object.cs:5494</c> and
/// <c>DayTimeMoneyBox.cs:539</c> call), so the panel is not something to reconstruct: it is something to stop
/// reconstructing - and its geometry is copied from that one call rather than invented here.
/// </para>
/// <para>
/// WHY THE FONT IS NOT THE ENGINE'S. <c>drawSmallTextBubble</c> is <c>Game1.smallFont</c> end to end: it parses at
/// <c>:452</c>, measures at <c>:455</c> and draws at <c>:465</c> - the face the game uses for pet names and gold
/// strings, which is why a spoken line came out too small to read. A player reads an NPC's line in
/// <c>Game1.dialogueFont</c>, so this unit keeps the engine's box and pointer and draws the glyphs in the dialogue face.
/// The panel is sized from the SAME font that fills it: a box measured with one face and filled with another is text
/// hanging out of the box.
/// </para>
/// <para>
/// WHAT CROSSES THE WIRE INSTEAD. A line is now a small ModMessage: the speaker's player id and the text. Each client
/// keeps the live lines for its own screen and draws them in the engine's above-always-front layer, from the speaker's
/// own standing pixel - so the bubble is re-anchored where she is, exactly as the engine anchors a vanilla NPC's
/// overhead text. A drawn sprite could not do that: <c>TemporaryAnimatedSprite.draw</c> renders a text sprite at the
/// position it was created with and never reads <c>attachedCharacter</c> (<c>:1586</c>), which is why the old shape
/// needed a per-frame pass over the location's sprite list to move it.
/// </para>
/// <para>
/// WHAT THE ENGINE DOES NOT DO. The bubble takes no alpha: it paints the box and the glyph run at full opacity, as every
/// vanilla caller does. The line therefore holds for its whole lifetime and ends, instead of fading; a fade would have
/// to be drawn here, and drawing the panel here is the defect this replaces.
/// </para>
/// </summary>
internal static class CompanionBubble
{
    /// <summary>The ModMessage type carrying one line to the other clients.</summary>
    internal const string MessageType = "gamebuddy.companion_bubble.v1";

    /// <summary>
    /// The line's whole life: <c>NPC.showTextAboveHead</c>'s own duration default (<c>NPC.cs:1372</c>), so a companion
    /// line is on screen exactly as long as a villager's.
    /// </summary>
    internal const int DurationMs = 3000;

    /// <summary>
    /// Minimum time an active bubble stays readable before a queued follow-up bubble replaces it.
    /// </summary>
    internal const int MinDisplayMs = 1500;

    /// <summary>
    /// Bounded FIFO queue depth per speaker when multiple bubbles arrive faster than <see cref="MinDisplayMs"/>.
    /// Excess backlog drops the oldest pending entry so overhead text stays aligned with live dialogue.
    /// </summary>
    internal const int MaxQueuedLinesPerSpeaker = 3;

    /// <summary>
    /// The width one line of dialogue may occupy before it wraps, in dialogue-font pixels. 448 is ~17 CJK glyphs at the
    /// 25 px the dialogue face measures per glyph: wide enough that a spoken sentence reads as one or two lines, and a
    /// third of a 1280-wide viewport so the box never spans the scene. The engine's own inset (16 px, the padding its
    /// 9-slice adds around the run) is taken off before wrapping, exactly as <c>drawSmallTextBubble</c> does at
    /// <c>:452</c>.
    /// </summary>
    internal const int MaxWidth = 448;

    /// <summary>
    /// What a line says when it is cut: the characters kept are the wrapped run's own, and the chat write has already
    /// carried the whole sentence, so nothing is lost - only the world surface stops growing.
    /// </summary>
    internal const string Ellipsis = "…";

    /// <summary>
    /// The wire bound on a line. A bubble is a sentence, not a transcript: the line arrives already trimmed to the one
    /// the Host presented, and this refuses a frame that could not be a line at all.
    /// </summary>
    internal const int MaxTextLength = 4_000;

    /// <summary>
    /// The token shape the rubric's own detector refuses (<c>tools/lib/companion-interaction-gate.mjs</c>,
    /// <c>machine_token_leak</c>): an ASCII word, an underscore, and another ASCII word - lower snake_case
    /// (<c>gift_given</c>, <c>quest_25_completed</c>) and the constant spelling of the same leak
    /// (<c>GIFT_RECORDED</c>).
    ///
    /// <para>
    /// THE SHAPE IS THE RUBRIC'S, COPIED RATHER THAN RESTATED. A second spelling of one shape is a token the gate charges
    /// the player-visible line for while the bubble says it anyway, so a test reads both halves out of that file: changing
    /// them there fails here.
    /// </para>
    /// <para>
    /// THE BOUNDARY IS AN ASCII WORD, SPELLED OUT. The rubric writes it as <c>\b</c>, which is ASCII in JavaScript and is
    /// not in .NET - a Chinese glyph is a word character there too, so the same pattern would miss
    /// 送礼gift_given, a token glued to the sentence it leaked into. The lookarounds below are that same ASCII boundary,
    /// so both layers refuse the same tokens. ONE UNDERSCORE IS NOT A TOKEN: 下划线 _ 做记号 and done_ have no ASCII word on
    /// one side of it, and Chinese prose carries no underscore at all, so a spoken line passes unless it reads a field name
    /// out loud.
    /// </para>
    /// </summary>
    internal const string MachineTokenPattern =
        "(?<![A-Za-z0-9_])(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?![A-Za-z0-9_])";

    /// <summary>
    /// How many dialogue lines fit in the height the bubble hangs in. The box grows UPWARD from <see cref="BottomCenter"/>,
    /// so its height is the height above her head it may occupy: the engine lifts overhead text by
    /// <c>Sprite.SpriteHeight * 4</c> (<c>NPC.cs:5209</c>), which for a Farmer's 32-px frame (<c>FarmerSprite.cs:564</c>)
    /// is 128 px - two dialogue lines of 42 px plus the box's 12 px of padding, and not three (138 px).
    /// </summary>
    internal static int LinesThatFit(int lineSpacing, int spriteHeight) =>
        Math.Max(1, (spriteHeight * SpriteScale - BubbleLayout.BoxPaddingY) / lineSpacing);

    /// <summary>
    /// The engine's pointer (<c>drawSmallTextBubble</c> draws its 5x5 tile at scale 4 starting 4 px below the anchor)
    /// hangs this far below the bottom-centre it is given, so the anchor sits one pointer above the head's top edge and
    /// the tail's tip lands on her head instead of inside it.
    /// </summary>
    private const int PointerHeight = 24;

    /// <summary>The engine's own pixel scale for this bubble: every piece of it is drawn at 4x.</summary>
    internal const int SpriteScale = 4;

    /// <summary>The layer the line's box is drawn at inside the above-always-front batch, as the small bubble was.</summary>
    private const float LayerDepth = 1f;

    /// <summary>The engine's own ordering: the tail sits one step above the box, the glyphs one step above the tail.</summary>
    private const float PointerLayerOffset = 1E-05f;

    private const float TextLayerOffset = 2E-05f;

    /// <summary>
    /// The bottom-centre the bubble hangs from: over her head, which is one sprite height times four above the
    /// standing pixel (the engine's own overhead-text geometry, <c>NPC.cs:5209</c>).
    /// </summary>
    internal static Vector2 BottomCenter(Point standingPixel, int spriteHeight) =>
        new(standingPixel.X, standingPixel.Y - spriteHeight * SpriteScale - PointerHeight);

    /// <summary>
    /// Whether an incoming line is one this client may show.
    ///
    /// THE SPEAKER ID IS NON-ZERO, NOT POSITIVE. `Farmer.UniqueMultiplayerID` is negative for a FARMLAND LANE: the host
    /// holds a positive id and every farmhand holds a negative one (measured 2026-12-04: the paired companion ran as
    /// `-6502229439982516927`). Requiring `> 0` therefore refused every line the companion said - the host log showed
    /// `rejected companion-bubble ModMessage: companion_bubble_invalid` for each one - and zero is the only id that names no
    /// player at all.
    /// </summary>
    internal static bool IsValid(CompanionBubbleMessage? message, out string reasonCode)
    {
        if (message is null
            || message.SpeakerPlayerId == 0
            || string.IsNullOrWhiteSpace(message.Text)
            || message.Text.Length > MaxTextLength)
        {
            reasonCode = "companion_bubble_invalid";
            return false;
        }
        // A STAGE DIRECTION IS NOT A LINE. Measured 2026-12-04 (`multiplayer-loop-dd3a784b`): a turn that meant to stay
        // quiet emitted 「（这轮先不开口）」 - a parenthetical about not speaking - and the bubble presented it to the player.
        // The rule is the whole line, not a parenthetical anywhere in it: 「（笑）今天真热」 opens with one and goes on to say
        // something, so it is a line and stays one.
        string trimmed = message.Text.Trim();
        // A BUBBLE CANNOT DRAW MARKUP, AND A LINE THAT CAME WITH IT CAME FROM THE WRONG FRAME. Measured 2026-12-04
        // (`multiplayer-loop-13221e7b`, bubble 17): she emitted
        // `<p style="color:#8b8b8b">(路上还在往河滩挪，别催。)</p>` - a stage direction wrapped in HTML - and the parenthesis
        // rule below did not fire, because the line was not a whole-line parenthetical any more. The tag is refused by
        // name so the defect is countable in a run, and the wrapped direction is refused with it.
        if (LooksLikeMarkup(trimmed))
        {
            reasonCode = "companion_bubble_markup";
            return false;
        }
        // A BUBBLE SPEAKS; IT DOES NOT READ THE WIRE OUT LOUD. Measured 2026-12-04 (`multiplayer-loop-e8cadd54`): her
        // player-facing lines carried `gift_given` and `quest_25_completed` - the receipt's own field names - and the
        // rubric layer could only report it afterwards (`interactionValue examined 17 flagged 2 passed=false
        // reasons=[machine_token_leak]`). The token is refused by name here, at the moment the line would be drawn, and
        // the line that carried it is refused with it: the field name is not a thing she says, it is the frame it leaked
        // out of. The parenthesis rule below does not see this one - the token sits mid-sentence, not around the whole
        // line.
        if (System.Text.RegularExpressions.Regex.IsMatch(trimmed, MachineTokenPattern))
        {
            reasonCode = "companion_bubble_machine_token";
            return false;
        }
        bool wholeLineIsParenthetical =
            trimmed.Length >= 2
            && (trimmed[0] == '（' || trimmed[0] == '(')
            && (trimmed[trimmed.Length - 1] == '）' || trimmed[trimmed.Length - 1] == ')')
            && trimmed.IndexOf('（', 1) < 0
            && trimmed.IndexOf('(', 1) < 0;
        if (wholeLineIsParenthetical)
        {
            reasonCode = "companion_bubble_stage_direction";
            return false;
        }
        reasonCode = "accepted";
        return true;
    }

    /// <summary>
    /// Whether a line carries an HTML tag or an entity rather than words the bubble can draw.
    ///
    /// <para>
    /// The test is the tag's own shape - an opening angle, a letter, and a closing angle - and the entity's
    /// (`&amp;`-style), because a bubble that showed either would show it literally. A comparison like "5 < 6" has no
    /// closing angle after a letter and is not markup.
    /// </para>
    /// </summary>
    private static bool LooksLikeMarkup(string text)
    {
        if (text.IndexOf('<') < 0 && text.IndexOf('&') < 0) return false;
        for (int index = 0; index + 2 < text.Length; index++)
        {
            if (text[index] != '<') continue;
            int close = text.IndexOf('>', index + 1);
            if (close < 0) continue;
            char first = text[index + 1];
            if (first == '/' || char.IsLetter(first)) return true;
        }
        return text.Contains("&nbsp;", StringComparison.OrdinalIgnoreCase)
            || text.Contains("&amp;", StringComparison.OrdinalIgnoreCase)
            || text.Contains("&lt;", StringComparison.OrdinalIgnoreCase)
            || text.Contains("&gt;", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// The lines a bubble can actually show: the engine wraps the text, and anything past the height budget is cut with
    /// <see cref="Ellipsis"/> rather than allowed to grow a box taller than the space she stands in.
    /// </summary>
    /// <summary>
    /// Whether the bubble this bubble box would draw shows ALL of the text, or has to cut it with <see cref="Ellipsis"/>.
    ///
    /// <p>
    /// THE PRODUCT'S OWN ANSWER TO "DID IT FIT", published rather than guessed: the live-run gate that decides whether a
    /// line was too long has been counting characters against 80, a number no product rule named (measured 2026-11-30:
    /// an 86-character line failed while the bubble it was drawn in holds <see cref="MaxWidth"/> pixels of dialogue face
    /// across the lines the speaker's own sprite height allows). The measured fact is here, next to the code that does the
    /// clamping, so a reader compares against this instead of inventing a threshold.
    /// </p>
    /// </summary>
    internal static bool Truncates(string text, int spriteHeight)
    {
        string wrapped = Game1.parseText(text, Game1.dialogueFont, MaxWidth - BubbleLayout.BoxPaddingX);
        return ClampToLines(wrapped, LinesThatFit(Game1.dialogueFont.LineSpacing, spriteHeight)) != wrapped.Trim();
    }

    /// <summary>
    /// How many CJK glyphs the bubble's two lines hold at the current font, which is the number a sender needs before it
    /// hands over a line that will be clamped.
    ///
    /// <p>
    /// THE HOST CANNOT COMPUTE THIS. It has no glyph metrics; the Mod does, because it draws the bubble. Measured
    /// 2026-11-30 (`paired-verify-34`): a 108-character line was clamped and the gate could only report that it happened,
    /// after the player had already read a `…`. Published once per session, so splitting is decided from the font in use
    /// rather than from a character count somebody guessed.
    /// </p>
    /// </summary>
    internal static int CapacityChars()
    {
        float glyphWidth = Game1.dialogueFont.MeasureString("\u4e2d").X;
        if (glyphWidth <= 0f) return 0;
        int perLine = (int)Math.Floor((MaxWidth - BubbleLayout.BoxPaddingX) / glyphWidth);
        return Math.Max(0, perLine * 2);
    }

    /// <summary>
    /// THE LINES THE BUBBLE WOULD HAVE CLIPPED, TURNED INTO BUBBLES OF THEIR OWN.
    ///
    /// <p>
    /// A long answer was drawn as two lines and a `…`, so the player read a sentence that stopped mid-way
    /// (`paired-verify-34`: a 108-character line, `truncated=True`). The Mod is the only side that knows the geometry, and
    /// it already wraps the text; splitting at the line boundaries it computed turns one clipped bubble into several whole
    /// ones, in the order she said them. Nothing is dropped and nothing is guessed from a character count.
    /// </p>
    /// </summary>
    internal static IReadOnlyList<string> SplitForBubbles(string text, int spriteHeight)
    {
        string wrapped = Game1.parseText(text, Game1.dialogueFont, MaxWidth - BubbleLayout.BoxPaddingX);
        int maxLines = LinesThatFit(Game1.dialogueFont.LineSpacing, spriteHeight);
        string[] lines = wrapped.Split('\n');
        if (maxLines <= 0 || lines.Length <= maxLines) return Fitted(text, spriteHeight);
        List<string> seeds = new();
        for (int start = 0; start < lines.Length; start += maxLines)
        {
            string piece = string.Join(" ", lines, start, System.Math.Min(maxLines, lines.Length - start)).Trim();
            if (piece.Length > 0) seeds.Add(piece);
        }
        if (seeds.Count == 0) return Fitted(text, spriteHeight);
        List<string> pieces = new();
        foreach (string seed in seeds) Fitted(seed, spriteHeight, pieces);
        return pieces;
    }

    /// <summary>
    /// A PIECE IS KEPT ONLY IF THE BUBBLE WOULD NOT CLIP IT, and measured 2026-11-30 (`paired-verify-36`) showed why that
    /// has to be checked rather than assumed: the line-budget split produced `piece=1/2;chars=65;truncated=True`, so the
    /// geometry the split used and the geometry the draw clamps with were not the same answer. Bisecting the piece until
    /// the bubble itself agrees it fits cannot disagree with the draw, because it asks the draw's own question.
    /// </summary>
    private static IReadOnlyList<string> Fitted(string piece, int spriteHeight, List<string>? pieces = null)
    {
        bool own = pieces is null;
        pieces ??= new List<string>();
        if (piece.Length <= 1 || !Truncates(piece, spriteHeight))
        {
            if (piece.Length > 0) pieces.Add(piece);
            return own ? pieces : pieces;
        }
        int middle = piece.Length / 2;
        Fitted(piece[..middle].Trim(), spriteHeight, pieces);
        Fitted(piece[middle..].Trim(), spriteHeight, pieces);
        return pieces;
    }

    internal static string ClampToLines(string wrapped, int maxLines)
    {
        string[] lines = wrapped.Replace("\r\n", "\n").Split('\n');
        if (lines.Length <= maxLines)
            return wrapped.Trim();
        return string.Join(Environment.NewLine, lines, 0, maxLines).TrimEnd() + Ellipsis;
    }

    /// <summary>
    /// Draws one line in the engine's own bubble box, in the dialogue face. <paramref name="bottomCenter"/> is a SCREEN
    /// position: the caller converts the speaker's world pixel with <c>Game1.GlobalToLocal</c>, which is what the batch
    /// the engine has already begun for the above-always-front layer expects. <paramref name="spriteHeight"/> is the
    /// speaker's own frame height, which bounds how tall the box may become.
    /// </summary>
    internal static void Draw(SpriteBatch batch, string text, Vector2 bottomCenter, int spriteHeight)
    {
        string wrapped = Game1.parseText(text, Game1.dialogueFont, MaxWidth - BubbleLayout.BoxPaddingX);
        string line = ClampToLines(
            wrapped,
            LinesThatFit(Game1.dialogueFont.LineSpacing, spriteHeight));
        BubbleLayout layout = BubbleLayout.For(bottomCenter, Game1.dialogueFont.MeasureString(line));

        IClickableMenu.drawTextureBox(
            batch,
            Game1.mouseCursors_1_6,
            new Rectangle(241, 503, 9, 9),
            layout.Box.X,
            layout.Box.Y,
            layout.Box.Width,
            layout.Box.Height,
            Color.White,
            SpriteScale,
            drawShadow: false,
            LayerDepth);
        batch.Draw(
            Game1.mouseCursors_1_6,
            layout.Pointer,
            new Rectangle(251, 506, 5, 5),
            Color.White,
            0f,
            Vector2.Zero,
            SpriteScale,
            SpriteEffects.None,
            LayerDepth + PointerLayerOffset);
        Utility.drawTextWithShadow(batch, line, Game1.dialogueFont, layout.Text, Game1.textColor, 1f, LayerDepth + TextLayerOffset, shadowIntensity: 0.5f);
    }
}

/// <summary>
/// The three pieces of one bubble over one anchor, in the engine's own geometry - copied from
/// <c>SpriteText.drawSmallTextBubble</c> line for line (<c>:456</c> the box, <c>:465</c> the run, <c>:463</c> the tail),
/// so any departure from the engine can be checked against those lines instead of argued about. The run is measured
/// elsewhere and handed in, which is what keeps the box the size of the text it holds.
/// </summary>
internal readonly record struct BubbleLayout(Rectangle Box, Vector2 Text, Vector2 Pointer)
{
    /// <summary>The padding the engine's 9-slice adds around the measured run: 16 wide, 12 tall.</summary>
    internal const int BoxPaddingX = 16;

    internal const int BoxPaddingY = 12;

    internal static BubbleLayout For(Vector2 bottomCenter, Vector2 measured) =>
        new(
            new Rectangle(
                (int)(bottomCenter.X - measured.X / 2f - 4f),
                (int)(bottomCenter.Y - measured.Y),
                (int)measured.X + BoxPaddingX,
                (int)measured.Y + BoxPaddingY),
            bottomCenter - measured + new Vector2(4f + measured.X / 2f, 8f),
            bottomCenter + new Vector2(-2.5f, 1f) * 4f);
}

/// <summary>One companion line on the wire: whose head it belongs over, and what it says.</summary>
internal sealed record CompanionBubbleMessage(long SpeakerPlayerId, string Text, bool Truncated = false);

/// <summary>One line as this client is showing it: the text, and the game-time millisecond it is over at.</summary>
internal readonly record struct CompanionBubbleLine(long SpeakerPlayerId, string Text, long ExpiresAtMs, long ShownAtMs = 0);

/// <summary>
/// The lines THIS client is showing, one per speaker, with optional bounded FIFO queueing and minimum-dwell throttling.
///
/// <para>
/// The lifetime is kept here rather than in a sprite or a coroutine because a line must end at a moment, not on a loop
/// count: the previous shape inherited the sprite's tick counter and a fade that shared it. A board entry is replaced
/// by the next line the same speaker says when immediate mode is asked (`enqueueWhenActive: false`), or queued when
/// `enqueueWhenActive: true` so rapid consecutive bubbles each stay readable for at least <see cref="CompanionBubble.MinDisplayMs"/>.
/// </para>
/// </summary>
internal sealed class CompanionBubbleBoard
{
    private readonly Dictionary<long, CompanionBubbleLine> lines = new();
    private readonly Dictionary<long, Queue<string>> queues = new();

    /// <summary>The number of live lines. One per speaker at most.</summary>
    internal int Count => this.lines.Count;

    /// <summary>The live lines, in no particular order.</summary>
    internal IReadOnlyCollection<CompanionBubbleLine> Lines => this.lines.Values;

    /// <summary>Number of queued lines currently waiting behind a speaker's active bubble.</summary>
    internal int QueuedCount(long speakerPlayerId) =>
        this.queues.TryGetValue(speakerPlayerId, out Queue<string>? queue) ? queue.Count : 0;

    /// <summary>
    /// Shows one line from now until <see cref="CompanionBubble.DurationMs"/> later. When <paramref name="enqueueWhenActive"/>
    /// is false, immediately replaces whatever the same speaker was saying; when true, queues behind an active bubble so
    /// the current bubble gets at least <see cref="CompanionBubble.MinDisplayMs"/> before advancing.
    /// </summary>
    internal void Show(long speakerPlayerId, string text, long nowMs, bool enqueueWhenActive = false)
    {
        if (!enqueueWhenActive)
        {
            this.queues.Remove(speakerPlayerId);
            this.lines[speakerPlayerId] = new CompanionBubbleLine(speakerPlayerId, text, nowMs + CompanionBubble.DurationMs, nowMs);
            return;
        }

        this.Expire(nowMs);
        if (!this.lines.TryGetValue(speakerPlayerId, out CompanionBubbleLine active))
        {
            this.lines[speakerPlayerId] = new CompanionBubbleLine(speakerPlayerId, text, nowMs + CompanionBubble.DurationMs, nowMs);
            return;
        }

        if (string.Equals(active.Text, text, StringComparison.Ordinal))
            return;

        if (!this.queues.TryGetValue(speakerPlayerId, out Queue<string>? queue))
        {
            queue = new Queue<string>();
            this.queues[speakerPlayerId] = queue;
        }
        else if (queue.Count > 0)
        {
            string last = string.Empty;
            foreach (string queued in queue)
                last = queued;
            if (string.Equals(last, text, StringComparison.Ordinal))
                return;
        }

        while (queue.Count >= CompanionBubble.MaxQueuedLinesPerSpeaker)
            queue.Dequeue();
        queue.Enqueue(text);
    }

    /// <summary>
    /// Advances queued lines whose active line has met <see cref="CompanionBubble.MinDisplayMs"/>, and drops every idle
    /// line whose lifetime has been reached.
    /// </summary>
    internal void Expire(long nowMs)
    {
        // The draw calls this every frame, and almost every frame has nothing to look at.
        if (this.lines.Count == 0)
            return;
        List<long>? expired = null;
        List<(long SpeakerPlayerId, string NextText)>? promoted = null;
        foreach ((long speakerPlayerId, CompanionBubbleLine line) in this.lines)
        {
            if (this.queues.TryGetValue(speakerPlayerId, out Queue<string>? queue) && queue.Count > 0)
            {
                if (nowMs >= line.ExpiresAtMs || nowMs >= line.ShownAtMs + CompanionBubble.MinDisplayMs)
                {
                    string nextText = queue.Dequeue();
                    if (queue.Count == 0)
                        this.queues.Remove(speakerPlayerId);
                    (promoted ??= new List<(long, string)>()).Add((speakerPlayerId, nextText));
                }
                continue;
            }
            if (line.ExpiresAtMs <= nowMs)
                (expired ??= new List<long>()).Add(speakerPlayerId);
        }
        if (promoted is not null)
        {
            foreach ((long speakerPlayerId, string nextText) in promoted)
                this.lines[speakerPlayerId] = new CompanionBubbleLine(speakerPlayerId, nextText, nowMs + CompanionBubble.DurationMs, nowMs);
        }
        if (expired is not null)
        {
            foreach (long speakerPlayerId in expired)
                this.lines.Remove(speakerPlayerId);
        }
    }
}
