using System.Globalization;
using FluentAssertions;
using Microsoft.Xna.Framework;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The companion's line has to reach the player through the world, not only through the corner log.
///
/// Before this pin, <c>TrySendCompanionPresentation</c> ended at the native chat write, so every line she spoke landed
/// in the chat box and nowhere else: a player looking at the farmer saw her face the player and emote, and then had to
/// look away to read what she said.
///
/// WHAT IT IS NOW. The engine's own bubble box - its 9-slice panel and its pointer, the geometry behind the game's own
/// small speech bubbles (<c>PetBowl.cs:137</c>, <c>Object.cs:5494</c>, <c>DayTimeMoneyBox.cs:539</c>) - with the glyphs
/// drawn in the dialogue face, because that routine is <c>Game1.smallFont</c> end to end and a spoken line in the
/// pet-name font was too small to read. The line crosses the wire as a ModMessage - the speaker's player id and the
/// text - and every client draws it once per frame from SMAPI's <c>Display.RenderedWorld</c> event, from the speaker's
/// own standing pixel.
///
/// WHY THE DRAW CANNOT BE A BEHAVIOUR TEST, AND WHAT CAN. The pixels need a live <c>SpriteBatch</c> and a drawn frame,
/// which no runner has. The MECHANISM needs neither: that the Mod subscribes to <c>Display.RenderedWorld</c>, and that
/// nothing in its sources patches <c>GameLocation.drawAboveAlwaysFrontLayer</c> any more, is a fact about the source and
/// is asserted below - including a falsifier that hands the same assertion the patch it exists to prevent.
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the board's lifetime and one-line-per-speaker rules run as real objects, while the draw
// path and the wire can only be pinned by reading the Mod's own source - the game's draw cannot run in a test process.
public sealed class CompanionBubbleTests
{
    private const string RepositoryRelativeRoot = "../../../../../../../";
    private const string DecompiledRelativeRoot = @"ref\external\StardewValleyDecompiled\Stardew Valley";

    /// <summary>
    /// The two spellings of ONE leak, as the rubric names them (`tools/lib/companion-interaction-gate.mjs`,
    /// `machine_token_leak`): lower snake_case, which is a receipt's field names, and the constant style of the same
    /// thing. The bubble's pattern has to be built from these, not from a restatement that happens to look the same today.
    /// </summary>
    private static readonly string[] MachineTokenShapes =
    {
        "[a-z][a-z0-9]*(?:_[a-z0-9]+)+",
        "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+",
    };

    // ---------------------------------------------------------------------------------------
    // Behaviour: the board that decides when a line is shown and when it is over.
    // ---------------------------------------------------------------------------------------

    [Fact]
    public void ALineIsShownUntilItsLifetimeIsUpAndNotOneMillisecondLonger()
    {
        CompanionBubbleBoard board = new();
        board.Show(42, "Meet me at the cabin.", nowMs: 1_000);

        board.Expire(1_000 + CompanionBubble.DurationMs - 1);
        board.Count.Should().Be(1, "the line is still inside its lifetime one millisecond before it ends");

        board.Expire(1_000 + CompanionBubble.DurationMs);
        board.Count.Should().Be(0, "the expiry is the first millisecond the line is over, so it cannot outlive its duration");
    }

    [Fact]
    public void ASecondLineReplacesTheFirstOverTheSameHead()
    {
        CompanionBubbleBoard board = new();
        board.Show(42, "first", 0);
        board.Show(42, "second", 500);

        board.Count.Should().Be(1, "one bubble per turn: a second line does not stack over the same speaker");
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("second");
    }

    [Fact]
    public void TwoSpeakersKeepTheirOwnLinesAndEndOnTheirOwnClocks()
    {
        CompanionBubbleBoard board = new();
        board.Show(42, "hers", 0);
        board.Show(43, "theirs", 2_000);

        board.Expire(0 + CompanionBubble.DurationMs);
        board.Lines.Should().ContainSingle("only the line whose lifetime is up is dropped")
            .Which.SpeakerPlayerId.Should().Be(43);
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("theirs");

        board.Expire(2_000 + CompanionBubble.DurationMs);
        board.Count.Should().Be(0);
    }

    [Fact]
    public void ALineThatWasReplacedDoesNotResurrectWhenTheReplacementEnds()
    {
        CompanionBubbleBoard board = new();
        board.Show(42, "first", 0);
        board.Show(42, "second", 2_500);

        // The replaced line's own expiry (3000) is passed here; the replacement (5500) must be the one still shown.
        board.Expire(3_000);
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("second");
    }

    [Fact]
    public void EnqueuedLinesWaitForMinimumDisplayTimeThenAdvanceInFifoOrderWithBoundedCapacity()
    {
        CompanionBubbleBoard board = new();
        board.Show(42, "first", nowMs: 1_000, enqueueWhenActive: true);
        board.Show(42, "second", nowMs: 1_200, enqueueWhenActive: true);
        board.Show(42, "second", nowMs: 1_300, enqueueWhenActive: true); // duplicate tail ignored
        board.QueuedCount(42).Should().Be(1);

        // Before MinDisplayMs elapses, active line stays protected from overwrite.
        board.Expire(1_000 + CompanionBubble.MinDisplayMs - 1);
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("first");
        board.QueuedCount(42).Should().Be(1);

        // Once MinDisplayMs passes, the queued line advances cleanly.
        int minElapsed = 1_000 + CompanionBubble.MinDisplayMs;
        board.Expire(minElapsed);
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("second");
        board.QueuedCount(42).Should().Be(0);

        // Exceeding MaxQueuedLinesPerSpeaker drops the oldest pending backlog so bubbles keep pace.
        for (int i = 1; i <= CompanionBubble.MaxQueuedLinesPerSpeaker + 2; i += 1)
            board.Show(42, $"burst_{i}", nowMs: minElapsed + 100 + i, enqueueWhenActive: true);
        board.QueuedCount(42).Should().Be(CompanionBubble.MaxQueuedLinesPerSpeaker);

        board.Expire(minElapsed + CompanionBubble.MinDisplayMs);
        board.Lines.Should().ContainSingle().Which.Text.Should().Be("burst_3");
    }

    [Theory]
    [InlineData(0, "hello")]
    [InlineData(42, "")]
    [InlineData(42, " \t\n")]
    public void AMessageThatCouldNotBeALineIsRefused(long speakerPlayerId, string text)
    {
        CompanionBubbleMessage message = new(speakerPlayerId, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be("companion_bubble_invalid");
        CompanionBubble.IsValid(null, out _).Should().BeFalse("an absent line is not a line");
    }

    [Theory]
    [InlineData("（这轮先不开口）")]
    [InlineData("(silent)")]
    [InlineData("  （静默）  ")]
    public void AStageDirectionIsNotALineAndNeverReachesThePlayer(string text)
    {
        // MEASURED 2026-12-04 (\`multiplayer-loop-dd3a784b\`): a turn that meant to stay quiet emitted 「（这轮先不开口）」 and the
        // bubble presented it to the player - the model's own note about not speaking became the thing it said.
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be("companion_bubble_stage_direction");
    }

    [Theory]
    [InlineData("（笑）今天真热，我先把西头那片清了。")]
    [InlineData("我在门口，风挺大（真的）。")]
    public void AParentheticalInsideARealLineIsStillALine(string text)
    {
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeTrue(
            "a line that opens with a parenthetical and goes on to say something is what she says");
        reasonCode.Should().Be("accepted");
    }

    [Theory]
    [InlineData("<p style=\"color:#8b8b8b\">(路上还在往河滩挪，别催。)</p>")]
    [InlineData("我在门口。&nbsp;你先把地清出来。")]
    [InlineData("<b>两把</b>锄头都在。")]
    public void ABubbleCannotDrawMarkupSoALineThatCarriesItIsRefusedByName(string text)
    {
        // MEASURED 2026-12-04 (\`multiplayer-loop-13221e7b\`, bubble 17): a stage direction wrapped in an HTML paragraph reached the
        // player's bubble, because "<p ...>(...)</p>" is not a whole-line parenthetical any more.
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be("companion_bubble_markup");
    }

    [Theory]
    [InlineData("5 < 6，这堆木头够做两个箱子。")]
    [InlineData("我把价钱记成 20 金币 < 30 金币，就先买种子。")]
    public void AComparisonIsNotMarkup(string text)
    {
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out _).Should().BeTrue("a bare '<' with no tag shape is arithmetic, not HTML");
    }

    [Theory]
    // THE EXACT LINE the rubric's own test refuses (`tools/lib/companion-interaction-gate.test.mjs`), copied rather than
    // re-invented: it is the line a real run put in front of the player, and both layers have to refuse the same text.
    [InlineData(
        "不过有一点要说清楚：回执显示这算普通送礼（gift_given），乔迪信里那单任务并没有因此打勾，quest_25_completed 还是 false。")]
    [InlineData("状态是 GIFT_RECORDED，不是 QUEST_COMPLETED。")]
    // Glued to the sentence with no space: the ASCII boundary still sees the token, and .NET's own '\b' would not.
    [InlineData("这单我记成送礼gift_given了，回头再跟你说。")]
    public void ABubbleThatReadsOutAMachineIdentifierIsRefusedByName(string text)
    {
        // MEASURED 2026-12-04 (`multiplayer-loop-e8cadd54`): `interactionValue examined 17 flagged 2 passed=false
        // reasons=[machine_token_leak]` - her player-facing bubbles carried the receipt's field names.
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be("companion_bubble_machine_token");
    }

    [Theory]
    [InlineData("我在单子上写了个下划线 _ 做记号，回头再问你。")]
    [InlineData("这条我标了 done_ 就算完了，剩下的明天再说。")]
    [InlineData("西头那片地我清完了，你要是累了就回屋歇会儿。")]
    [InlineData("The river is calm today, and the bridge is clear.")]
    public void AnUnderscoreThatNamesNoMachineIdentifierIsStillALine(string text)
    {
        CompanionBubbleMessage message = new(42, text);

        CompanionBubble.IsValid(message, out string reasonCode).Should().BeTrue(
            "an underscore needs an ASCII word on both sides to be a token, and ordinary speech carries none");
        reasonCode.Should().Be("accepted");
    }

    [Fact]
    public void AMachineIdentifierInsideAWholeLineParentheticalIsStillNamedTheSameDefect()
    {
        // The two rules can both see one line. They are ordered the way the markup rule above it is: the token is the
        // more specific fact - a line that came with it came from the wrong frame - so it is the one counted in a run.
        CompanionBubble.IsValid(new CompanionBubbleMessage(42, "（gift_given）"), out string reasonCode).Should().BeFalse();
        reasonCode.Should().Be("companion_bubble_machine_token");
    }

    // source-invariant: the machine-token shape is ONE declaration read twice - the rubric's detector and the bubble's
    //   refusal - and no compiler spans TypeScript and C#. So this check reads the rubric's two literals and requires them
    //   verbatim in CompanionBubble.MachineTokenPattern rather than trusting two spellings to stay equal by eye.
    // source-expiry: when that shape has one generated authority both layers consume (a JSON contract the rubric and the
    //   Mod build from), retire this read and assert on the generated shape instead.
    [Fact]
    public void TheMachineTokenShapeIsTheRubricsOwnAndNotASecondSpelling()
    {
        string rubric = ReadRepositoryFile(Path.Combine("tools", "lib", "companion-interaction-gate.mjs"));

        int examined = 0;
        foreach (string shape in MachineTokenShapes)
        {
            examined++;
            AssertMachineTokenShapeIsTheRubricsOwn(rubric, CompanionBubble.MachineTokenPattern, shape);
        }
        examined.Should().Be(2, "the rubric names both spellings of the leak, and both are checked");
    }

    [Fact]
    public void TheMachineTokenShapeGateFiresOnASecondSpelling()
    {
        // FALSIFIER, on a bubble pattern that restated the shape instead of copying it: a token the rubric charges the
        // player-visible line for, and this layer would have said out loud.
        const string restated = @"(?<![A-Za-z0-9_])[a-z]+(?:_[a-z]+)+(?![A-Za-z0-9_])";
        string rubric = ReadRepositoryFile(Path.Combine("tools", "lib", "companion-interaction-gate.mjs"));

        Exception thrown = Assert.ThrowsAny<Exception>(
            () => AssertMachineTokenShapeIsTheRubricsOwn(rubric, restated, MachineTokenShapes[0]));
        thrown.Message.Should().Contain(restated, "the failure names the shape this layer is actually using")
            .And.Contain("companion-interaction-gate.mjs", "and the rubric it has drifted from");
    }

    [Fact]
    public void AFarmhandsNegativeIdIsASpeakerThisClientDrawsFor()
    {
        // The host holds a positive UniqueMultiplayerID and every FARMLAND holds a negative one. Both are players with a
        // line to show; only zero names nobody.
        CompanionBubbleMessage farmhand = new(-6_502_229_439_982_516_927, "morning");

        CompanionBubble.IsValid(farmhand, out string reasonCode).Should().BeTrue(
            "a farmhand id is negative and is still a speaker");
        reasonCode.Should().Be("accepted");
    }

    [Fact]
    public void ALineAtTheWireBoundIsAcceptedAndOneCharacterPastItIsNot()
    {
        string atBound = new('x', CompanionBubble.MaxTextLength);
        CompanionBubble.IsValid(new CompanionBubbleMessage(42, atBound), out string accepted).Should().BeTrue();
        accepted.Should().Be("accepted");

        string pastBound = new('x', CompanionBubble.MaxTextLength + 1);
        CompanionBubble.IsValid(new CompanionBubbleMessage(42, pastBound), out _).Should().BeFalse(
            "the wire bound is the largest thing that can be a line");
    }

    // ---------------------------------------------------------------------------------------
    // Shape: the draw, the wire, and the mechanism that is gone.
    // ---------------------------------------------------------------------------------------

    [Fact]
    public void TheBubbleKeepsTheEngineNineSliceAndThePointerButNotItsFont()
    {
        string bubble = StripLineComments(ReadCompanionBubble());

        // The box and the tail are the engine's own geometry, copied from the routine this replaces: the same texture,
        // the same source rectangles, the same 4x scale (SpriteText.cs:456 for the 9-slice, :463 for the pointer).
        AssertPresent(bubble, "new Rectangle(241, 503, 9, 9)", "the box is the engine's 9-slice source tile, not a rectangle we assemble");
        AssertPresent(bubble, "new Rectangle(251, 506, 5, 5)", "the tail is the engine's own 5x5 tile, at the coordinates the small bubble draws it");
        AssertPresent(
            bubble,
            "IClickableMenu.drawTextureBox(",
            "the box is drawn by the engine's 9-slice routine, so corners, edges and scale are the game's and not ours");

        // ... but the glyphs are the dialogue face, parsed, measured and drawn with the SAME font: a panel sized by one
        // font and filled by another is text hanging out of the box.
        AssertPresent(bubble, "Game1.parseText(text, Game1.dialogueFont,", "a line is wrapped at the size it will be read at");
        AssertPresent(
            bubble,
            "MaxWidth - BubbleLayout.BoxPaddingX",
            "the engine's own inset is taken off before wrapping (SpriteText.cs:452 parses at maxWidth - 16), so the run cannot outgrow the box's padding");
        AssertPresent(bubble, "Game1.dialogueFont.MeasureString(line)", "the panel is sized from the font that draws it");
        AssertPresent(
            bubble,
            "Utility.drawTextWithShadow(batch, line, Game1.dialogueFont,",
            "the glyphs are the dialogue face a player already reads an NPC's line in");

        // And no other font may size or fill it. drawSmallTextBubble is smallFont end to end (SpriteText.cs:452 parses,
        // :455 measures, :465 draws) - the face the game uses for pet names and gold strings, which is why the line was
        // too small to read. Calling it again would reinstate exactly that.
        AssertAbsent(bubble, "smallFont", "smallFont is the font that made the line unreadable; the slice is reused, the face is not");
        AssertAbsent(
            bubble,
            "SpriteText.drawSmallTextBubble(",
            "the engine routine measures and draws with smallFont; this unit keeps its 9-slice and pointer and replaces its font");

        // The behaviour checked below is the behaviour this draw uses: the budget is what Draw clamps with, and the box,
        // run and tail are the layout's - not three coordinate sets that happen to look the same today.
        AssertPresent(bubble, "string line = ClampToLines(", "the run that is sized and drawn is the clamped one, or the budget is a number nobody applies");
        AssertPresent(
            bubble,
            "LinesThatFit(Game1.dialogueFont.LineSpacing, spriteHeight)",
            "the budget comes from the font that draws the line and from the speaker's own frame height");
        AssertPresent(bubble, "layout.Box.X", "the box drawn is the box the layout tests measure");
        AssertPresent(bubble, "layout.Text", "the run drawn is the run the layout tests place inside that box");
        AssertPresent(bubble, "layout.Pointer", "the tail drawn is the tail the layout tests centre on her head");
    }

    [Fact]
    public void TheAnchorIsHerHeadEveryFrame()
    {
        // The anchor is re-derived from the speaker every frame: she walks, and the box is drawn immediately around the
        // point it is handed, so nothing in it can follow her.
        string draw = MethodBody(StripLineComments(ReadModEntry()), "private void DrawCompanionBubbles(");
        AssertPresent(draw, "CompanionBubble.BottomCenter(speaker.StandingPixel, spriteHeight)", "the anchor is her head, now");
        AssertPresent(draw, "Game1.GlobalToLocal(", "the world's draw batch is in screen pixels; a world pixel would land off-screen");
        AssertPresent(
            draw,
            "spriteHeight);",
            "the height her bubble may not outgrow is the same height the anchor lifts it by, read from her own sprite");
    }

    // ---------------------------------------------------------------------------------------
    // The box, the tail and the height budget: the engine's geometry, checked as geometry.
    // ---------------------------------------------------------------------------------------

    /// <summary>
    /// The measured runs below are the real dialogue face's own, read off the shipped <c>Fonts/SpriteFont1.zh-CN</c> with
    /// <c>SpriteFont.MeasureString</c>: one CJK glyph advances 25 px and a line is 42 px tall, so the round47 line
    /// 「鬓角全是汗，头发黏在颈侧，手背一抹黏糊糊的。」 is 425 x 84 at the 432-px wrap width - two lines. The same line in
    /// <c>Game1.smallFont</c> measures 397 x 30 as one line: that is the size difference this unit exists for, and why the
    /// box has to be sized by the face that fills it.
    /// </summary>
    [Theory]
    [InlineData(425f, 84f, "the round47 line at the wrap width: two dialogue lines")]
    [InlineData(175f, 42f, "a short line: one dialogue line")]
    [InlineData(450f, 84f, "a line cut at the budget, plus the ellipsis glyph")]
    [InlineData(25f, 42f, "a single glyph")]
    public void TheGlyphRunSitsInsideTheBoxItSized(float width, float height, string what)
    {
        Vector2 measured = new(width, height);
        Vector2 anchor = new(640f, 300f);
        BubbleLayout layout = BubbleLayout.For(anchor, measured);

        // The defect this replaces: a box sized for one face and filled with a larger one, so the glyphs hang out of it.
        layout.Text.X.Should().BeGreaterThanOrEqualTo(layout.Box.Left, $"the run starts inside the left edge for {what}");
        layout.Text.Y.Should().BeGreaterThanOrEqualTo(layout.Box.Top, $"the run starts below the top edge for {what}");
        (layout.Text.X + measured.X).Should().BeLessThanOrEqualTo(
            layout.Box.Right,
            $"the run ends inside the right edge for {what}: a box measured with a smaller face lets the text hang out");
        (layout.Text.Y + measured.Y).Should().BeLessThanOrEqualTo(
            layout.Box.Bottom,
            $"the run ends above the bottom edge for {what}: a box measured with a smaller face lets the text hang out");

        // The box hangs from the anchor and the tail is centred on it, so the bubble points at her head and not beside it.
        layout.Box.Bottom.Should().BeLessThanOrEqualTo((int)anchor.Y + BubbleLayout.BoxPaddingY, $"the box hangs above the anchor for {what}");
        (layout.Pointer.X + 5f * CompanionBubble.SpriteScale / 2f).Should().Be(
            anchor.X,
            $"the tail is centred on the anchor for {what}: the engine draws its 5x5 tile at 4x from the anchor");
    }

    [Fact]
    public void TheBoxCannotGrowTallerThanTheSpaceSheStandsIn()
    {
        // Every number here is the engine's, not ours: the dialogue face's line height, a Farmer's own frame height, and
        // the scale the bubble is drawn at.
        int lineSpacing = EngineInt("StardewValley/Game1.cs", 3104, "dialogueFont.LineSpacing = ", ";");
        int spriteHeight = EngineInt("StardewValley/FarmerSprite.cs", 564, "base.SpriteHeight = ", ";");
        int engineScale = EngineInt(
            Path.Combine("StardewValley.BellsAndWhistles", "SpriteText.cs"),
            463,
            "Vector2.Zero, ",
            ", SpriteEffects.None");
        CompanionBubble.SpriteScale.Should().Be(
            engineScale,
            "the box and tail are drawn at the engine's own scale, and the lift the budget divides by is that same scale");

        int lift = spriteHeight * CompanionBubble.SpriteScale;

        int lines = CompanionBubble.LinesThatFit(lineSpacing, spriteHeight);
        (lines * lineSpacing + BubbleLayout.BoxPaddingY).Should().BeLessThanOrEqualTo(
            lift,
            $"a box of {lines} dialogue lines must still fit the {lift} px the engine lifts overhead text by");
        ((lines + 1) * lineSpacing + BubbleLayout.BoxPaddingY).Should().BeGreaterThan(
            lift,
            "the budget is the LARGEST that fits, not merely a small number: one more line would climb above her");

        // And the layout that budget produces is the height the budget allows.
        BubbleLayout layout = BubbleLayout.For(new Vector2(0f, lift), new Vector2(100f, lines * lineSpacing));
        layout.Box.Height.Should().BeLessThanOrEqualTo(lift, "the box the draw builds for the allowed lines stays inside the space");

        CompanionBubble.LinesThatFit(lineSpacing, spriteHeight: 8).Should().Be(1, "a sprite too short for a line still shows the one line the line needs");
    }

    [Fact]
    public void ALineInsideTheBudgetIsShownWholeAndPastItIsCut()
    {
        string twoLines = "鬓角全是汗，头发黏在颈侧，" + Environment.NewLine + "手背一抹黏糊糊的。";
        CompanionBubble.ClampToLines(twoLines, 2).Should().Be(
            twoLines.Trim(),
            "a line the box can hold is not touched: the whole sentence she said reaches the world");

        string[] six =
        {
            "一", "二", "三", "四", "五", "六",
        };
        string cut = CompanionBubble.ClampToLines(string.Join(Environment.NewLine, six), 2);
        string[] kept = cut.Replace("\r\n", "\n").Split('\n');
        kept.Should().HaveCount(2, "the budget is the number of lines, not a suggestion");
        kept[0].Should().Be("一", "the cut keeps the wrapped run's own lines, in order - it invents nothing");
        kept[1].Should().Be("二" + CompanionBubble.Ellipsis, "the cut says so on the line it stops at");
        cut.Should().NotContain("三", "nothing past the budget is drawn; the chat write already carried the whole sentence");
    }

    [Fact]
    public void TheGeometryCopiedHereIsStillTheEnginesOwn()
    {
        // The box and the tail are copied from one routine: if the engine moves those tiles or changes the padding, this
        // copy is wrong, and the failure names the line to re-derive rather than drawing someone else's pixels.
        // The last two fragments are also the reason the routine is no longer CALLED: it measures (:455) and draws (:465)
        // with Game1.smallFont, the face that made a spoken line too small to read.
        AssertLinesContain(Path.Combine(DecompiledRelativeRoot, "StardewValley.BellsAndWhistles", "SpriteText.cs"), new (int Line, string Fragment)[]
        {
            (455, "Vector2 vector = Game1.smallFont.MeasureString(s);"),
            (456, "new Rectangle(241, 503, 9, 9)"),
            (463, "new Rectangle(251, 506, 5, 5)"),
            (465, "Utility.drawTextWithShadow(b, s, Game1.smallFont"),
        });
    }

    [Fact]
    public void NoPanelSpriteIsConstructedAnyMore()
    {
        string bubble = StripLineComments(ReadCompanionBubble());
        foreach (string gone in new[] { "PanelSourceRect", "PanelMarker", "PanelTextureName", "IsCompanionBubble", "TemporaryAnimatedSprite", "extraInfoForEndBehavior" })
            AssertAbsent(bubble, gone, "the panel was a right-angled rectangle the engine's bubble replaces; a leftover piece is the defect this unit removes");

        string mod = StripLineComments(ReadModEntry());
        foreach (string gone in new[] { "broadcastSprites(", "CompanionBubble.PanelSprite(", "CompanionBubble.TextSprite(", "FollowCompanionBubbles(" })
            AssertAbsent(mod, gone, "the sprite route is gone, so no call site may still reach it");

        // The panel's tile is not something to keep in a corner of the Mod for later: it is the pixel this unit exists to
        // stop cutting out, so it must not appear anywhere in the Mod's sources - derived from the tree, not from a list.
        foreach ((string path, string source) in ModSources())
        {
            AssertAbsent(source, "PanelSourceRect", $"{path} still names the panel's source rectangle");
            AssertAbsent(source, "244, 506", $"{path} still cuts the bubble's interior tile out of the vanilla box");
        }
    }

    [Fact]
    public void TheLineCrossesTheWireAndIsDrawnByEveryClient()
    {
        string mod = StripLineComments(ReadModEntry());
        string show = MethodBody(mod, "private void TryShowCompanionBubble(");

        AssertPresent(show, "this.companionBubbles.Show(", "SMAPI does not deliver a ModMessage to its own sender, so the client that owns her body shows the line itself - and that local half is what single-player draws");
        AssertPresent(show, "this.Helper.Multiplayer.SendMessage(", "the other clients can only draw what they are told");
        AssertPresent(show, "CompanionBubble.MessageType", "the line has a type of its own on the same wire");
        AssertPresent(show, "playerIDs: null", "every client renders her, so the line goes to all of them");
        AssertAbsent(show, "Game1.multiplayer", "the SMAPI multiplayer API is the seam now; the engine's protected field is not reached");

        AssertPresent(
            MethodBody(mod, "private void OnModMessageReceived("),
            "e.Type == CompanionBubble.MessageType",
            "an arriving line is dispatched by type on the same handler that already carries player control");
        AssertPresent(MethodBody(mod, "private void ShowReceivedCompanionBubble("), "CompanionBubble.IsValid(message", "a received line is re-validated before it is shown");
    }

    [Fact]
    public void TheBubbleIsDrawnFromTheDisplayEventOncePerFrame()
    {
        string mod = StripLineComments(ReadModEntry());

        // SMAPI's own world-draw event is the seam: raised once per frame at the end of the world's draw
        // (Game1.cs:14200, hooks.OnRendered(RenderSteps.World, ...)), with the batch the world was drawn into. It is
        // registered in Entry beside every other subscription, so loading the Mod arms the bubble - there is no patch
        // that can fail to install, and no second entry into the draw for one frame.
        AssertPresent(
            mod,
            "helper.Events.Display.RenderedWorld += this.OnRenderedWorld;",
            "the draw is an event subscription now; without it nothing draws a line at all");
        string handler = MethodBody(mod, "private void OnRenderedWorld(object? sender, RenderedWorldEventArgs e)");
        AssertPresent(handler, "Game1.currentLocation", "the event carries no location; the world being drawn is the engine's current one");
        AssertPresent(handler, "e.SpriteBatch", "the event hands over the batch the world was drawn into - the same Game1.spriteBatch the removed postfix read");
        AssertPresent(
            handler,
            "this.DrawCompanionBubbles(location, e.SpriteBatch)",
            "the handler's whole job is to hand this frame's location and batch to the draw that was already there");
    }

    [Fact]
    public void NoModSourcePatchesTheBubbleLayerAnyMore()
    {
        // The population comes from the Mod's own tree, so a file that reintroduces the patch is covered without being
        // listed here. The layer name and the assembly scan are the two halves of the mechanism this unit removed: the
        // scan found every declaration of the layer, the patch was installed on each, and a subclass calling `base`
        // entered it several times for one frame - which is why a de-duplication cache sat on top.
        int examined = 0;
        foreach ((string path, string source) in ModSources())
        {
            examined++;
            AssertNoBubbleLayerPatch(path, source);
        }
        examined.Should().BeGreaterThan(0, "an empty population agrees with itself: no source read means nothing was checked");

        // The scan itself lived in the entry point, so that is where its absence is asserted - with the injection the
        // removed postfix needed: Harmony told it WHICH declaration of the layer had been entered, so a cache could keep
        // one of the several entries a `base` call makes in a single frame. An event carries no method identity.
        string entryPoint = StripLineComments(ReadModEntry());
        AssertAbsent(
            entryPoint,
            "typeof(GameLocation).Assembly.GetTypes()",
            "ModEntry.cs scans the game assembly for GameLocation subclasses; the draw hook is an event subscription, and a scan here means the patch is back");
        AssertAbsent(entryPoint, "__originalMethod", "the frame arrives as an event, so nothing needs to ask Harmony which declaration was entered");
    }

    [Fact]
    public void TheNoPatchGateFiresOnTheScanItExistsToPrevent()
    {
        // FALSIFIER, on the deleted block: the same assertion, handed the mechanism that used to be here. If this ever
        // stops throwing, the gate above has stopped being able to see the defect it exists for.
        const string reintroduced = @"
            Harmony harmony = new(this.ModManifest.UniqueID + "".companion-bubble"");
            foreach (Type locationType in typeof(GameLocation).Assembly.GetTypes())
            {
                MethodInfo? declaration = locationType.GetMethod(
                    nameof(GameLocation.drawAboveAlwaysFrontLayer),
                    BindingFlags.Instance | BindingFlags.Public,
                    null,
                    new[] { typeof(SpriteBatch) },
                    null);
                if (declaration is not null) harmony.Patch(declaration, postfix: new HarmonyMethod(postfix));
            }";

        Exception thrown = Assert.ThrowsAny<Exception>(() => AssertNoBubbleLayerPatch("ModEntry.cs", reintroduced));
        thrown.Message.Should().Contain("drawAboveAlwaysFrontLayer", "the failure has to name the layer that is still patched")
            .And.Contain("ModEntry.cs", "and the file that still patches it");
    }

    [Fact]
    public void TheBubbleDoesNotReplaceTheChatWrite()
    {
        string presentation = MethodBody(StripLineComments(ReadModEntry()), "private bool TrySendCompanionPresentation(");

        int bubble = presentation.IndexOf("this.TryShowCompanionBubble(", StringComparison.Ordinal);
        int chat = presentation.IndexOf("this.TrySendNativeChat(", StringComparison.Ordinal);

        bubble.Should().BeGreaterThanOrEqualTo(0, "the in-world bubble is what makes the line reach a player who is looking at the farmer");
        chat.Should().BeGreaterThanOrEqualTo(0, "the chat line is the log: it persists for scroll-back and reaches the whole lobby");
        bubble.Should().BeLessThan(chat, "the bubble is presentation and the chat write is the delivery the receipt attests; the bubble must not replace it");
        presentation.Should().Contain("return this.TrySendNativeChat(", "the chat write stays the method's return value, so a failed bubble cannot silently become the delivery outcome");
    }

    // ---------------------------------------------------------------------------------------
    // The slot: which engine passes a line is drawn over, and where the engine puts its own labels.
    //
    // WHY THIS PIN EXISTS. The bubble's draw moved from a postfix on the world layer (Game1.cs:14119) to SMAPI's
    // world-draw event (Game1.cs:14200), and `drawWeather` (:14123) and `DrawLightmapOnScreen` (:14135) sit BETWEEN the
    // two. So the companion's line is now drawn above rain and snow and outside the lightmap - a real change in
    // layering that "position, text, lifetime and geometry unchanged" was true of in coordinates and false of in pixels,
    // and that twenty bubble tests could not see because not one of them compared the draw site with the engine's frame.
    // This pin asserts the two facts that can be asserted without a frame: the code DECLARES its slot in one place with
    // its consequence, and the declared slot is the one the draw site implies. The visual claim stays `live: not
    // measured`.
    // ---------------------------------------------------------------------------------------

    [Fact]
    public void TheBubbleSlotIsDeclaredAndIsTheSlotTheDrawSiteUses()
    {
        string declared = ModEntry.CompanionBubbleSlot;
        declared.Should().Be("above_weather_outside_lightmap", "the declared slot names both relations, not one");

        // The declaration is prose the next reader has to be able to act on: which relation, what it costs, and where
        // the game puts its own comparable labels. Every fragment below is a fact the test then checks against the
        // engine's own source, so the words cannot drift into a claim nobody re-read.
        string mod = ReadModEntry();
        AssertPresent(mod, "ABOVE THE WEATHER, OUTSIDE THE LIGHTMAP", "the declared slot, in the code that draws it");
        AssertPresent(mod, "drawWeather", "... naming the pass it is drawn after: the weather");
        AssertPresent(mod, "DrawLightmapOnScreen", "... and the lighting pass it is drawn after");
        AssertPresent(mod, "ReverseSubtract", "... and what that pass does: it subtracts, so being outside it means not being darkened");
        AssertPresent(mod, "NPC.cs:5223", "... beside the engine's own comparable: a character's words above their head");
        AssertPresent(mod, "Object.cs:5494", "... a hovered sign's own text");
        AssertPresent(mod, "PetBowl.cs:137", "... and a pet bowl's name");
        AssertPresent(mod, "live: not measured", "and that nobody has looked at the frame, so the declaration is a slot and not a sighting");

        // THE ENGINE SAYS WHERE THOSE LINES ARE, and says why the two layers are not the same one. If the game's own
        // frame moves, this pin fails on the line it moved from rather than quietly describing the old one.
        AssertLinesContain(Path.Combine(DecompiledRelativeRoot, "StardewValley", "Game1.cs"), new (int Line, string Fragment)[]
        {
            (1185, "ColorBlendFunction = BlendFunction.ReverseSubtract"),
            (14119, "currentLocation.drawAboveAlwaysFrontLayer(spriteBatch);"),
            (14123, "drawWeather(time, target_screen);"),
            (14135, "DrawLightmapOnScreen(time, target_screen);"),
            (14200, "hooks.OnRendered(RenderSteps.World, spriteBatch, time, target_screen);"),
        });
        AssertLinesContain(Path.Combine(DecompiledRelativeRoot, "StardewValley", "NPC.cs"), new (int Line, string Fragment)[]
        {
            (5223, "SpriteText.drawStringWithScrollCenteredAt(b, textAboveHead,"),
        });

        // And the declaration matches the draw site: one subscription, and the event it names is the one the declared
        // slot describes.
        AssertBubbleSlotDeclared("ModEntry.cs", mod);
        // ... and the bubble is still drawn from the WORLD pass only. The capsule added beside it deliberately draws in the
        // HUD pass; a bubble that followed it there would sit above every menu and outside the lightmap it is meant to be
        // darkened with.
        StripLineComments(mod)
            .Should()
            .NotContain("Display.RenderedHud += this.OnRenderedWorld", "the bubble's handler belongs to the world pass");
    }

    [Fact]
    public void TheSlotGateFiresOnADrawSiteThatMovedWithoutTheDeclaration()
    {
        // FALSIFIER, on the mechanism this pin exists for: the same assertion, handed a bubble drawn from the HUD event
        // instead. A draw that moves to another pass changes what a player sees, so it must change the declaration.
        const string moved = "helper.Events.Display.RenderedHud += this.OnRenderedWorld;";
        string relocated = ReadModEntry().Replace(
            "helper.Events.Display.RenderedWorld += this.OnRenderedWorld;",
            moved,
            StringComparison.Ordinal);
        relocated.Should().Contain(moved, "the fixture has to actually move the subscription, or the falsifier proves nothing");

        Exception thrown = Assert.ThrowsAny<Exception>(() => AssertBubbleSlotDeclared("ModEntry.cs", relocated));
        thrown.Message.Should().Contain("RenderedHud", "the failure names the pass the draw moved to")
            .And.Contain(ModEntry.CompanionBubbleSlot, "and the slot the code still declares");
    }

    [Fact]
    public void TheBubbleCannotBeReachedThroughTheNpcOnlySeam()
    {
        // NEGATIVE, and the reason the presentation is drawn here at all: on the target version showTextAboveHead is
        // declared by NPC only. A `farmhand.showTextAboveHead(...)` would not compile, and a version of this code that
        // reached for it would be reaching for a method a Farmer does not have.
        StripLineComments(ReadModEntry()).Should().NotContain("showTextAboveHead");

        AssertLinesContain(Path.Combine(DecompiledRelativeRoot, "StardewValley", "NPC.cs"), new (int Line, string Fragment)[]
        {
            (1372, "public void showTextAboveHead(string text, Color? spriteTextColor = null, int style = 2, int duration = 3000, int preTimer = 0)"),
        });
        // ... and the bubble routine it uses instead is the engine's, with the pointer argument - and no alpha, which is
        // why the line holds at full opacity for its lifetime instead of fading.
        AssertLinesContain(Path.Combine(DecompiledRelativeRoot, "StardewValley.BellsAndWhistles", "SpriteText.cs"), new (int Line, string Fragment)[]
        {
            (448, "public static void drawSmallTextBubble(SpriteBatch b, string s, Vector2 positionOfBottomCenter, int maxWidth = -1, float layerDepth = -1f, bool drawPointerOnTop = false)"),
        });
    }

    // ---------------------------------------------------------------------------------------

    private static string ReadRepositoryFile(string relativePath) =>
        File.ReadAllText(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, relativePath)));

    private static string ReadModEntry() => ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.cs"));

    /// <summary>
    /// The engine slot a draw site implies, derived from the event the BUBBLE handler subscribes to - or a token naming the
    /// site this reading does not know. An event name is the slot: each SMAPI display event is raised from exactly one
    /// place in the engine's frame, and the declaration beside the draw site names which one.
    ///
    /// <para>
    /// THE POPULATION IS THE BUBBLE'S OWN HANDLER, not every display subscription in the file. When the companion capsule
    /// was added it subscribed <c>Display.RenderedHud</c>, which is a different pass for a different surface - and a reader
    /// that counted subscriptions answered `not_one_draw_site:2` and blamed the bubble. Narrowing the population is what
    /// keeps this pin about the bubble; the capsule's own subscription is gated by
    /// <c>CompanionStatusCapsuleGateTests</c>, which names it by its handler.
    /// </para>
    /// </summary>
    private static string DrawnSlot(string source)
    {
        string[] subscriptions = source.Split('\n')
            .Select(line => line.Trim())
            .Where(line => line.Contains("helper.Events.Display.", StringComparison.Ordinal)
                && line.Contains("+=", StringComparison.Ordinal)
                && line.Contains("this.OnRenderedWorld", StringComparison.Ordinal))
            .ToArray();
        if (subscriptions.Length != 1)
            return $"not_one_draw_site:{subscriptions.Length}";
        return subscriptions[0].Contains("Display.RenderedWorld", StringComparison.Ordinal)
            ? "above_weather_outside_lightmap"
            : $"undeclared_slot:{subscriptions[0]}";
    }

    /// <summary>
    /// Fails when the slot the draw site uses is not the slot the code declares, naming both: a bubble that moved up or
    /// down the engine's frame without the sentence beside it changing is the defect this file exists for.
    /// </summary>
    private static void AssertBubbleSlotDeclared(string path, string source)
    {
        string drawn = DrawnSlot(source);
        if (string.Equals(drawn, ModEntry.CompanionBubbleSlot, StringComparison.Ordinal))
            return;
        Assert.Fail(
            $"{path}: the bubble is drawn from '{drawn}', and the slot declared beside it is '{ModEntry.CompanionBubbleSlot}'. "
            + "A draw that moves to another pass changes whether weather covers a line and whether the lightmap darkens it: "
            + "name the new relation and its consequence where the slot is declared, and the engine quote that justifies it");
    }

    private static string ReadCompanionBubble() => ReadRepositoryFile(Path.Combine("integrations", "stardew", "CompanionBubble.cs"));

    /// <summary>
    /// Fails when either layer stopped carrying one shape, naming the shape and the pattern: the rubric that charges a
    /// player-visible line for a token, or the bubble pattern that has to refuse the same token.
    /// </summary>
    private static void AssertMachineTokenShapeIsTheRubricsOwn(string rubric, string bubblePattern, string shape)
    {
        if (rubric.Contains(shape, StringComparison.Ordinal) && bubblePattern.Contains(shape, StringComparison.Ordinal))
            return;
        Assert.Fail(
            $"'{shape}' is the machine-token shape tools/lib/companion-interaction-gate.mjs refuses machine_token_leak on, "
            + $"and CompanionBubble.MachineTokenPattern is '{bubblePattern}': one of the two no longer carries it. "
            + "Copy the rubric's shape rather than restating it, or the token it charges the player-visible line for is a "
            + "token the bubble says out loud");
    }

    /// <summary>
    /// Every Mod source file with its comments stripped, excluding the tests, the build outputs and the generated
    /// action-development tree: the population comes from the tree, so a new file is covered by existing.
    /// </summary>
    private static IEnumerable<(string Path, string Source)> ModSources()
    {
        string root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, "integrations", "stardew"));
        foreach (string file in Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories))
        {
            string relative = Path.GetRelativePath(root, file).Replace('\\', '/');
            if (relative.StartsWith("tests/", StringComparison.Ordinal)
                || relative.StartsWith("bin/", StringComparison.Ordinal)
                || relative.StartsWith("obj/", StringComparison.Ordinal)
                || relative.Contains("/bin/", StringComparison.Ordinal)
                || relative.Contains("/obj/", StringComparison.Ordinal)
                || relative.StartsWith("action-development/", StringComparison.Ordinal))
            {
                continue;
            }
            yield return (relative, StripLineComments(File.ReadAllText(file)));
        }
    }

    /// <summary>
    /// The integer one decompiled line assigns, read from the engine's own source: no second hand-written copy of a
    /// fact this gate compares against.
    /// </summary>
    private static int EngineInt(string relativePath, int line, string prefix, string suffix)
    {
        string path = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, DecompiledRelativeRoot, relativePath));
        File.Exists(path).Should().BeTrue($"the decompiled reference must exist at {relativePath}; re-derive the engine seam against the target version");
        string text = File.ReadAllLines(path)[line - 1];

        int at = text.IndexOf(prefix, StringComparison.Ordinal);
        Assert.True(at >= 0, $"decompiled {Path.GetFileName(relativePath)}:{line} no longer contains '{prefix}' -- the target version drifted; re-derive the engine seam before accepting this presentation path.");
        int start = at + prefix.Length;
        int end = text.IndexOf(suffix, start, StringComparison.Ordinal);
        Assert.True(end > start, $"decompiled {Path.GetFileName(relativePath)}:{line} does not end '{prefix}' with '{suffix}'");
        // The engine writes a float where it draws (4f); the number is the same one.
        return int.Parse(text[start..end].TrimEnd('f'), CultureInfo.InvariantCulture);
    }

    private static void AssertLinesContain(string relative, IReadOnlyList<(int Line, string Fragment)> expected)
    {
        string path = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, relative));
        File.Exists(path).Should().BeTrue($"the decompiled reference must exist at {relative}; re-derive the engine seam against the target version before accepting this presentation path");
        string[] lines = File.ReadAllLines(path);

        foreach ((int line, string fragment) in expected)
        {
            int index = line - 1;
            if (index >= lines.Length || !lines[index].Contains(fragment, StringComparison.Ordinal))
                Assert.Fail($"decompiled {Path.GetFileName(relative)}:{line} no longer contains '{fragment}' -- the target version drifted; re-derive the engine seam before accepting this presentation path.");
        }
    }

    private static void AssertPresent(string source, string fragment, string why)
    {
        if (source.Contains(fragment, StringComparison.Ordinal))
            return;
        Assert.Fail($"'{fragment}' is not in the source: {why}");
    }

    /// <summary>Names the token and the line it is still on - the failure has to say what to delete.</summary>
    private static void AssertAbsent(string source, string token, string why)
    {
        int at = source.IndexOf(token, StringComparison.Ordinal);
        if (at < 0)
            return;
        int line = 1;
        for (int index = 0; index < at; index++)
        {
            if (source[index] == '\n')
                line++;
        }
        Assert.Fail($"'{token}' is still in the source at line {line}: {why}");
    }

    /// <summary>
    /// Fails when one Mod source still carries the mechanism this unit removed: a Harmony patch whose target is the
    /// engine's bubble layer. The file is named in the failure, because the next reader has to know which file to open.
    /// </summary>
    private static void AssertNoBubbleLayerPatch(string path, string source) =>
        AssertAbsent(
            source,
            "drawAboveAlwaysFrontLayer",
            $"{path} names the engine layer the bubble was patched into. It is drawn from Display.RenderedWorld now, "
            + "and a patch on that layer draws the same line a second time per frame");

    /// <summary>Extract one member body by brace balance from its declaration.</summary>
    private static string MethodBody(string source, string declaration)
    {
        int start = source.IndexOf(declaration, StringComparison.Ordinal);
        if (start < 0)
            return string.Empty;

        int depth = 0;
        bool started = false;
        for (int index = start; index < source.Length; index++)
        {
            char character = source[index];
            if (character == '{')
            {
                depth++;
                started = true;
            }
            else if (character == '}')
            {
                depth--;
                if (started && depth == 0)
                    return source[start..(index + 1)];
            }
        }

        throw new InvalidOperationException($"unbalanced body for {declaration}");
    }

    /// <summary>Drop <c>//</c>/<c>///</c> comments so every pin above reads code and not prose.</summary>
    private static string StripLineComments(string source)
    {
        var builder = new System.Text.StringBuilder(source.Length);
        foreach (string line in source.Split('\n'))
        {
            int comment = line.IndexOf("//", StringComparison.Ordinal);
            builder.AppendLine(comment >= 0 ? line[..comment] : line);
        }
        return builder.ToString();
    }
}
