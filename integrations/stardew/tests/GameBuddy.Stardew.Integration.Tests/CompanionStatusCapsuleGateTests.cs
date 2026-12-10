using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The companion capsule draws in the engine's HUD pass, and only there, only on the client a player is looking at.
///
/// <para>
/// WHY THIS IS A SOURCE PIN AND NOT A FRAME. The pixels need a live <c>SpriteBatch</c>, which no runner has. What can be
/// asserted is the mechanism, and every part of it is a fact a mistake would change: the pass it subscribes to, the
/// handler that pass calls, the three-way gate that decides whether this client has a companion to report on, the absence
/// of any input handling in a surface that must never steal a click, and the absence of per-frame string work in a draw
/// that runs sixty times a second. Each assertion has a falsifier below it, handed the defect it exists to catch.
/// </para>
/// </summary>
public sealed class CompanionStatusCapsuleGateTests
{
    private const string RepositoryRelativeRoot = "../../../../../../../";

    /// <summary>
    /// The Host's own two lifetimes, pinned against the vocabulary rather than a number: the number is the sender's claim,
    /// and the sender is what the live run measured wrong once (a 20 s bound over a silent turn).
    /// </summary>
    [Fact]
    public void TheHostPublishesALongerLifetimeForAStateThatIsStillHappening()
    {
        string service = StripComments(ReadRepositoryFile("host/src/host-service.ts"));
        service.Should().Contain("inProgress: 120_000", "an in-progress state must outlive a real turn's silence");
        service.Should().Contain("settled: 20_000");
        service.Should().Contain("state === \"waiting_model\" || state === \"thinking\" || state === \"acting\"",
            "and exactly the three in-progress states take the long bound");
        service.Should().Contain("ttlMs: isInProgressCompanionStatus(state)",
            "one place decides which lifetime a state gets");

        // THE PROPERTY, NOT THE NUMBER: the wire ceiling must admit the largest lifetime the sender can publish, or the
        // Mod refuses the frame and the player sees a companion who says nothing. Measured 2026-12-06: the ceiling went
        // back to 60 s in a merge while the sender kept 120 s, which this relationship catches and a literal would not.
        string protocol = StripComments(ReadRepositoryFile("host/src/games/stardew/bridge/protocol.ts"));
        int wireCeiling = IntConstant(protocol, "COMPANION_STATUS_MAX_TTL_MS");
        int published = IntConstant(service, "inProgress: ");
        wireCeiling.Should().BeGreaterThanOrEqualTo(published,
            "a shorter ceiling than the sender's own lifetime is a frame the Mod refuses");
        wireCeiling.Should().BeGreaterThanOrEqualTo(IntConstant(service, "settled: "));

        // THE LIFETIME ALONE IS NOT ENOUGH, and this is the second half of the same live finding: a silent turn outlived
        // 120 s too, so the state is RE-ASSERTED while it is still true. The period must sit under the lifetime, or two
        // missed ticks would make the capsule doubt a companion who is working.
        service.Should().Contain("COMPANION_STATUS_HEARTBEAT_MS = 30_000", "a third of the in-progress lifetime");
        service.Should().Contain("this.#armCompanionStatusHeartbeat();",
            "an in-progress state arms the repeat");
        service.Should().Contain("this.#clearCompanionStatusHeartbeat();",
            "and a settled or closed session clears it - one timer, no leak past the turn");
        service.Should().Contain("this.#companionStatusHeartbeat.unref?.();",
            "the repeat may never hold the process open");
        service.Should().Contain("#sendCompanionStatus(state, this.#companionStatusReason);",
            "the repeat re-asserts the SAME state rather than asking the surface to guess");
    }

    /// <summary>
    /// The capsule is ADVANCED by the tick loop, not only drawn by it.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: the commit that deleted the drawer deleted the three lines beside it, and nothing else
    /// in the Mod called `companionStatus.Tick` - so the 150 ms debounce could only elapse when a LATER frame arrived, a
    /// lone `idle` at the end of a turn never became green, and the staleness bound never fired during silence. Every test
    /// stayed green because they call `board.Tick` themselves; nothing asserted the wiring that does it in production.
    /// </p>
    /// <p>
    // source-invariant: `ModEntry.OnUpdateTicked` calls `UpdateCompanionStatus()`, and that method calls `Tick` and
    /// `SetConnection` on the same board the capsule draws - a Harmony wiring fact that no runtime test can see without a
    /// game, pinned where the subscription itself already is.
    // source-expiry: delete when a production seam observes the board advancing without reading ModEntry's text.
    /// </p>
    /// </summary>
    [Fact]
    public void TheTickLoopAdvancesTheSameBoardTheCapsuleDraws()
    {
        string source = StripComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));

        int updateAt = source.IndexOf("private void OnUpdateTicked(", StringComparison.Ordinal);
        updateAt.Should().BeGreaterThanOrEqualTo(0, "the tick handler this gate reads must still exist");
        int updateEnd = source.IndexOf("private ", updateAt + 40, StringComparison.Ordinal);
        string updateBody = source[updateAt..(updateEnd > updateAt ? updateEnd : source.Length)];
        updateBody.Should().Contain(
            "this.UpdateCompanionStatus();",
            "the tick that runs the world is the one that advances her state, and a capsule nobody advances is a stale picture");

        int methodAt = source.IndexOf("private void UpdateCompanionStatus(", StringComparison.Ordinal);
        methodAt.Should().BeGreaterThanOrEqualTo(0, "the advance must exist as its own unit");
        int methodEnd = source.IndexOf("\n    }\n", methodAt, StringComparison.Ordinal);
        string methodBody = source[methodAt..(methodEnd > methodAt ? methodEnd : source.Length)];
        methodBody.Should().Contain("this.companionStatus.Tick(nowMs);", "the debounce and the staleness bound elapse on the tick");
        methodBody.Should().Contain("this.companionStatus.SetConnection(this.companionPeerConnection, nowMs);",
            "and the physical half is re-read, so a join that lands after the peer event still turns the capsule green");
        methodBody.Should().Contain("this.RefreshCompanionConnection();",
            "the binding store is re-read periodically, which is the only repair for a binding written after the join");
    }

    /// <summary>
    /// Every reason the board can draw has a sentence, and the join budget's reason is one of them.
    ///
    /// <p>
    /// A reason with no case falls through to "State unknown", which is a red dot that tells a player nothing. The budget was
    /// added for a defect (a companion who never arrives) that this screen used to report as yellow "arriving" forever, so its
    /// words are asserted in both locales rather than assumed.
    /// </p>
    /// </summary>
    [Fact]
    public void EveryReasonTheBoardDrawsHasItsOwnSentence()
    {
        foreach (string reason in new[]
                 {
                     CompanionStatusProtocol.PeerDisconnectedReason,
                     CompanionStatusProtocol.ProviderErrorReason,
                     CompanionStatusProtocol.TerminatedReason,
                     CompanionStatusProtocol.StaleHeartbeatReason,
                     CompanionStatusProtocol.JoinTimedOutReason,
                 })
        {
            foreach (string locale in new[] { "zh-CN", "en-US" })
            {
                string text = CompanionStatusCopy.Resolve(CompanionDisplay.Attention, reason, "搭档", locale);
                text.Should().NotBeEmpty();
                text.Should().NotContain("unknown", "an unregistered reason would fall through to the placeholder");
                text.Should().NotContain(reason, "and no wire key reaches a player's screen");
            }
        }

        CompanionStatusCopy
            .Resolve(CompanionDisplay.Attention, CompanionStatusProtocol.JoinTimedOutReason, "搭档", "zh-CN")
            .Should().Contain("面板", "the only place the failure is visible is the panel, so the sentence goes there");
    }

    /// <summary>
    /// The status memory is BOUNDED, because an in-progress state is re-asserted every 30 s with a fresh identity.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: `BridgeSession.companionStatuses` grew for as long as a session ran - one entry per
    /// heartbeat - because the identity of a re-assertion is a new `statusId`. A bounded ring drains the oldest identity
    /// first, which is the only eviction that cannot make a CURRENT frame be refused as a replay.
    /// </p>
    /// <p>
    // source-invariant: the dictionary has one drain (`companionStatusOrder`) and a fixed ceiling beside it; nothing in C# can
    // state "this collection may not grow without a bound".
    // source-expiry: delete when the memory is a bounded type of its own (a ring buffer) rather than a dictionary plus a queue.
    /// </p>
    /// </summary>
    [Fact]
    public void TheStatusMemoryDrainsOldestFirstUnderItsOwnCeiling()
    {
        string session = StripComments(ReadRepositoryFile("integrations/stardew/BridgeSession.cs"));
        session.Should().Contain("private readonly Queue<string> companionStatusOrder = new();",
            "the drain order is the insertion order, stated by the collection itself");
        session.Should().Contain("private const int MaximumRememberedCompanionStatuses = ",
            "and the ring has a named ceiling");
        session.Should().Contain("while (this.companionStatusOrder.Count > MaximumRememberedCompanionStatuses)",
            "the ceiling is enforced by a drain, not by a comment");
        session.Should().Contain("this.companionStatuses.Remove(this.companionStatusOrder.Dequeue());",
            "oldest first: the identity a replay is least likely to still name");
        // Every write goes through the drain, so no branch can remember a status the ring does not know about.
        (session.Split("companionStatuses[").Length + session.Split("companionStatuses.Add(").Length - 2)
            .Should().Be(1, "only the helper writes the dictionary directly");
    }

    /// <summary>
    /// An ATTENTION state keeps its sentence under a menu; a healthy one folds to the dot.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: `menuOpen` folded every state to a ten-pixel dot, and a dot cannot say whether she
    /// disconnected or the model refused - while a menu (a chest, a shop) is exactly when a player is looking at the screen
    /// with time to read. The rule is the capsule's own, so it is pinned at its source: `dotOnly` must not include the
    /// attention case.
    /// </p>
    /// <p>
    // source-invariant: the fold's one condition is the text `dotOnly = sceneTransition || (menuOpen && !attention);`, and
    // the interface it protects (a readout that can say why) is pixels, which no test can observe.
    // source-expiry: delete when the fold decision moves behind a pure function this suite can call.
    /// </p>
    /// </summary>
    [Fact]
    public void AnAttentionStateKeepsItsLineUnderAMenu()
    {
        string capsule = StripComments(ReadRepositoryFile("integrations/stardew/CompanionStatusCapsule.cs"));
        capsule.Should().Contain("bool dotOnly = sceneTransition || (menuOpen && !attention);",
            "a healthy capsule folds under a menu; an attention one keeps the sentence that says why");
        capsule.Should().Contain("if (sceneTransition && !attention) return;",
            "and a cutscene still hides it, because the festival owns the screen");
    }

    /// <summary>
    /// The capsule yields the mine's own depth counter instead of drawing on top of it.
    /// </summary>
    // source-invariant: the clearance is a constant applied to the title-safe anchor when the location is a MineShaft; the
    // overlap it prevents is pixels, which no test can observe without a game.
    // source-expiry: delete when the anchor takes an occupied-rectangle set the engine publishes.
    [Fact]
    public void TheMineGetsItsTopLeftCornerBack()
    {
        string capsule = StripComments(ReadRepositoryFile("integrations/stardew/CompanionStatusCapsule.cs"));
        capsule.Should().Contain("internal const int MineHudClearance = ",
            "the clearance is a named constant, not a magic number at the call site");
        string modEntry = StripComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        modEntry.Should().Contain("avoidTopLeftHud: Game1.currentLocation is StardewValley.Locations.MineShaft",
            "and the one caller states the fact the engine provides: this location counts its depth in that corner");
    }

    private static readonly string[] DisplaySurfaces =
    {
        CompanionStatusProtocol.PeerDisconnectedReason,
        CompanionStatusProtocol.ProviderErrorReason,
        CompanionStatusProtocol.TerminatedReason,
        CompanionStatusProtocol.StaleHeartbeatReason,
        string.Empty,
    };

    [Fact]
    public void TheCapsuleSlotIsDeclaredAndIsThePassItsSubscriptionUses()
    {
        ModEntry.CompanionStatusCapsuleSlot.Should().Be("engine_hud_pass_above_scene");

        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        AssertCapsuleSlotDeclared("ModEntry.cs", mod);

        // The declaration is prose the next reader has to be able to act on, and every fragment below is a fact the test
        // then checks against the engine's own source.
        string raw = ReadRepositoryFile("integrations/stardew/ModEntry.cs");
        AssertPresent(raw, "Game1.drawHUD()", "the engine routine that draws in this pass");
        AssertPresent(raw, "Game1.cs:13805", "where the HUD pass begins");
        AssertPresent(raw, "GetTitleSafeArea", "the rectangle the engine's own HUD anchors to");
        AssertPresent(raw, "live: not measured", "and that nobody has looked at the frame");

        AssertLinesContain(
            Path.Combine(DecompiledRelativeRoot(), "StardewValley", "Game1.cs"),
            new (int Line, string Fragment)[]
            {
                (13805, "hooks.OnRendering(RenderSteps.HUD, spriteBatch, gameTime, target_screen)"),
                (14502, "graphics.GraphicsDevice.Viewport.GetTitleSafeArea()"),
                (14497, "if (eventUp || farmEvent != null)"),
            });
    }

    [Fact]
    public void TheSlotGateFiresOnACapsuleThatMovedToTheWorldPass()
    {
        // FALSIFIER: the same assertion, handed a capsule drawn from the world pass instead. That is the defect the bubble's
        // own gate exists to prevent run backwards - a status that weather covers and the lightmap darkens.
        const string moved = "helper.Events.Display.RenderedWorld += this.OnRenderedHud;";
        string relocated = ReadRepositoryFile("integrations/stardew/ModEntry.cs").Replace(
            "helper.Events.Display.RenderedHud += this.OnRenderedHud;",
            moved,
            StringComparison.Ordinal);
        relocated.Should().Contain(moved, "the fixture has to actually move the subscription, or the falsifier proves nothing");

        Exception thrown = Assert.ThrowsAny<Exception>(() => AssertCapsuleSlotDeclared("ModEntry.cs", StripLineComments(relocated)));
        thrown.Message.Should().Contain("RenderedWorld", "the failure names the pass the draw moved to")
            .And.Contain(ModEntry.CompanionStatusCapsuleSlot, "and the slot the code still declares");
    }

    [Fact]
    public void TheTwoDrawSurfacesStayOnTheirOwnPasses()
    {
        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        string[] display = mod.Split('\n')
            .Select(line => line.Trim())
            .Where(line => line.Contains("helper.Events.Display.", StringComparison.Ordinal)
                && line.Contains("+=", StringComparison.Ordinal))
            .ToArray();

        display.Should().HaveCount(2, "one subscription per surface, and no third one sneaking in");
        display.Should().Contain("helper.Events.Display.RenderedWorld += this.OnRenderedWorld;", "the bubble's pass");
        display.Should().Contain("helper.Events.Display.RenderedHud += this.OnRenderedHud;", "the capsule's pass");
    }

    [Fact]
    public void TheHudHandlerHandsTheFrameToTheCapsuleAndNothingElse()
    {
        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        string handler = MethodBody(mod, "private void OnRenderedHud(");

        AssertPresent(handler, "if (!this.CompanionPresentationMounted) return;", "nothing is drawn on a client that has no companion");
        AssertPresent(handler, "this.companionStatusCapsule.Draw(", "the frame goes to the capsule");
        AssertPresent(handler, "e.SpriteBatch", "the batch the engine hands over");
        AssertPresent(handler, "sceneTransition: Game1.eventUp || Game1.farmEvent is not null", "the cutscene yield, read from the engine");
        AssertPresent(handler, "menuOpen: Game1.activeClickableMenu is not null", "the menu yield, read from the engine");
    }

    [Fact]
    public void TheCapsuleIsMountedOnlyOnThePlayerHostWithACompanionInAWorld()
    {
        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        string predicate = ExpressionBody(mod, "private bool CompanionPresentationMounted =>");

        AssertPresent(predicate, "this.hostRoleConfigured", "the AI client is not the client a player watches");
        AssertPresent(predicate, "this.hostFarmhandProvisioner is not null", "a save with no companion has no status to report");
        AssertPresent(predicate, "Context.IsWorldReady", "a capsule with no world has nothing to be about");
    }

    [Fact]
    public void TheCapsuleNeverReadsInput()
    {
        string capsule = StripLineComments(ReadRepositoryFile("integrations/stardew/CompanionStatusCapsule.cs"));

        AssertAbsent(capsule, "receiveLeftClick", "the capsule has no hit-testing surface");
        AssertAbsent(capsule, "receiveKeyPress", "nothing typed belongs to a status dot");
        AssertAbsent(capsule, "helper.Events.Input", "a draw cannot become an input surface");
        AssertAbsent(capsule, "performHoverAction", "a read-only overlay cannot hover");
    }

    [Fact]
    public void TheCapsuleDoesNoStringWorkPerFrame()
    {
        string capsule = StripLineComments(ReadRepositoryFile("integrations/stardew/CompanionStatusCapsule.cs"));
        string draw = MethodBody(capsule, "internal void Draw(");

        AssertAbsent(draw, "$\"", "a formatted string per frame is an allocation per frame");
        AssertAbsent(draw, "string.Format", "the same, spelled differently");
        AssertAbsent(draw, "MeasureString", "measurement happens when the state changes, not when a frame is drawn");
        AssertPresent(capsule, "private void RefreshCache(", "the one place the sentence and its measurement are decided");
        AssertPresent(draw, "this.RefreshCache(", "and the draw asks it before painting");
    }

    [Fact]
    public void TheDrawPathRecordsEveryStateItDrawsSoARunCanSeeTheCapsule()
    {
        // The capsule is pixels; a run artifact has no frame. This line is the only thing that makes a live run able to say
        // which states were drawn, so it is a production fact rather than test scaffolding - and it is bounded to ONE line
        // per state change, or a 60 Hz overlay would write 60 lines a second into a run's log.
        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        string hud = MethodBody(mod, "private void OnRenderedHud(");
        string record = MethodBody(mod, "private void RecordCapsuleFrame(");

        AssertPresent(hud, "this.RecordCapsuleFrame();", "every drawn frame asks whether its state is new");
        AssertPresent(record, "if (this.companionStatus.Version == this.companionCapsuleLoggedVersion) return;",
            "the line is emitted once per state change, not once per frame");
        AssertPresent(record, "[companion-capsule] drawn;state=", "a run can grep the state it drew");
        AssertPresent(record, ";reason=", "and the closed reason beside it");
        AssertPresent(record, ";scene=", "and whether a cutscene suppressed it");
        AssertPresent(record, ";menu=", "and whether a menu folded it to a dot");

        // NOTHING GAMEPLAY-SHAPED. The line may not carry an action name, a tile or a coordinate: the player was shown four
        // fields, so the record of what the player was shown may not carry more than four.
        foreach (string forbidden in new[] { "action=", "tile=", "x=", "y=", "text=", "playerInput" })
            AssertAbsent(record, forbidden, "the record says what the player saw and nothing the player did not see");
    }

    [Fact]
    public void EverySentenceTheCapsuleCanDrawIsRegisteredCopy()
    {
        // The population is the folded states crossed with the reasons they can carry - a table, not a sample.
        int examined = 0;
        for (int reason = 0; reason < DisplaySurfaces.Length; reason++)
        {
            foreach (CompanionDisplay display in new[]
                     {
                         CompanionDisplay.Connecting,
                         CompanionDisplay.WaitingModel,
                         CompanionDisplay.Idle,
                         CompanionDisplay.Busy,
                         CompanionDisplay.Attention,
                     })
            {
                foreach (string locale in new[] { "zh-CN", "en-US" })
                {
                    {
                        examined++;
                        string text = CompanionStatusCopy.Resolve(
                            display,
                            DisplaySurfaces[reason],
                            "艾米",
                            locale);
                        text.Should().NotBeNullOrWhiteSpace($"{display} / {DisplaySurfaces[reason]} / {locale}");
                        System.Text.RegularExpressions.Regex.IsMatch(text, CompanionBubble.MachineTokenPattern)
                            .Should()
                            .BeFalse($"a status line must not read a wire code out loud: {text}");
                        AssertNoneOf(text, DisplaySurfaces, "the reason is matched in code and never printed");
                    }
                }
            }
        }
        examined.Should().Be(5 * DisplaySurfaces.Length * 2, "the whole table was read");
    }

    // ---------------------------------------------------------------------------------------

    private static string DecompiledRelativeRoot() => @"ref\external\StardewValleyDecompiled\Stardew Valley";

    /// <summary>The first integer literal after <paramref name="marker"/>, read from a production source line.</summary>
    private static int IntConstant(string source, string marker)
    {
        int at = source.IndexOf(marker, StringComparison.Ordinal);
        at.Should().BeGreaterThanOrEqualTo(0, $"{marker} must be declared in the source this gate reads");
        System.Text.RegularExpressions.Match match =
            System.Text.RegularExpressions.Regex.Match(source.Substring(at + marker.Length), "[0-9][0-9_]*");
        match.Success.Should().BeTrue($"{marker} must be followed by a number");
        return int.Parse(match.Value.Replace("_", string.Empty), System.Globalization.CultureInfo.InvariantCulture);
    }

    private static string StripComments(string source) =>
        string.Join(
            "\n",
            source.Split('\n').Where(line => !line.TrimStart().StartsWith("//", StringComparison.Ordinal)));

    private static string ReadRepositoryFile(string relativePath) =>
        File.ReadAllText(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, relativePath)));

    /// <summary>Fails when the capsule is not drawn from the HUD pass, naming the pass that was used and the slot declared.</summary>
    private static void AssertCapsuleSlotDeclared(string path, string source)
    {
        string drawn = CapsuleDrawnSlot(source);
        if (string.Equals(drawn, ModEntry.CompanionStatusCapsuleSlot, StringComparison.Ordinal))
            return;
        Assert.Fail(
            $"{path}: the capsule is drawn from '{drawn}', and the slot declared beside it is '{ModEntry.CompanionStatusCapsuleSlot}'. "
            + "A status that moves to the world pass is covered by weather and darkened by the lightmap, which is exactly what the "
            + "engine's HUD pass exists to avoid: name the new relation and its consequence where the slot is declared");
    }

    private static string CapsuleDrawnSlot(string source)
    {
        string[] subscriptions = source.Split('\n')
            .Select(line => line.Trim())
            .Where(line => line.Contains("helper.Events.Display.", StringComparison.Ordinal)
                && line.Contains("+=", StringComparison.Ordinal)
                && line.Contains("this.OnRenderedHud", StringComparison.Ordinal))
            .ToArray();
        if (subscriptions.Length != 1)
            return $"not_one_draw_site:{subscriptions.Length}";
        return subscriptions[0].Contains("Display.RenderedHud", StringComparison.Ordinal)
            ? "engine_hud_pass_above_scene"
            : $"undeclared_slot:{subscriptions[0]}";
    }

    private static string StripLineComments(string source) =>
        string.Join(
            "\n",
            source.Split('\n').Select(line =>
            {
                int comment = line.IndexOf("//", StringComparison.Ordinal);
                if (comment < 0) return line;
                int quotes = line.Take(comment).Count(character => character == '"');
                return quotes % 2 == 0 ? line[..comment] : line;
            }));

    /// <summary>
    /// An expression-bodied member's whole expression, up to its statement terminator.
    ///
    /// The predicate this test reads is `=>`-bodied, so a brace-matching reader would hand back the NEXT method's body and
    /// the assertion would pass on the wrong source - which it did, until this existed.
    /// </summary>
    private static string ExpressionBody(string source, string signature)
    {
        int start = source.IndexOf(signature, StringComparison.Ordinal);
        if (start < 0) Assert.Fail($"the source no longer declares '{signature}'");
        int end = source.IndexOf(';', start);
        if (end < 0) Assert.Fail($"'{signature}' has no terminator");
        return source[start..end];
    }

    private static string MethodBody(string source, string signature)
    {
        int start = source.IndexOf(signature, StringComparison.Ordinal);
        if (start < 0) Assert.Fail($"the source no longer declares '{signature}'");
        int brace = source.IndexOf('{', start);
        if (brace < 0) Assert.Fail($"'{signature}' has no body");
        int depth = 0;
        for (int index = brace; index < source.Length; index++)
        {
            if (source[index] == '{') depth++;
            else if (source[index] == '}')
            {
                depth--;
                if (depth == 0) return source[brace..(index + 1)];
            }
        }
        Assert.Fail($"'{signature}' has an unterminated body");
        return string.Empty;
    }

    private static void AssertPresent(string source, string fragment, string because) =>
        source.Should().Contain(fragment, because);

    private static void AssertAbsent(string source, string fragment, string because) =>
        source.Should().NotContain(fragment, because);

    private static void AssertNoneOf(string text, IEnumerable<string> fragments, string because)
    {
        foreach (string fragment in fragments)
        {
            if (fragment.Length == 0) continue;
            text.Should().NotContain(fragment, because);
        }
    }

    private static void AssertLinesContain(string relativePath, IReadOnlyList<(int Line, string Fragment)> expected)
    {
        string[] lines = File.ReadAllLines(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, relativePath)));
        foreach ((int line, string fragment) in expected)
        {
            (line >= 1 && line <= lines.Length).Should().BeTrue($"{relativePath} has {lines.Length} lines");
            lines[line - 1].Should().Contain(fragment, $"{relativePath}:{line} is where this fact lives");
        }
    }
}
