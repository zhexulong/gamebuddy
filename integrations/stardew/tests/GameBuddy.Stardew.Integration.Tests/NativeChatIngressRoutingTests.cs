using System.Text;
using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

// MIXED SHAPE AND BEHAVIOUR: the routing test drives the real session and wire objects with a real submitted line, while
// the two pins read the Mod's own source. The pins are the only form available for what they ask - the game thread that
// carries a keystroke cannot be started in a test, and "this Mod adds no input surface of its own" is a fact about what
// the source contains rather than about a return value.
public sealed class NativeChatIngressRoutingTests
{
    /// <summary>
    /// The player's way in is the engine's own chat box, opened by the engine's own key: <c>Game1.UpdateChatBox</c> at
    /// <c>Game1.cs:12484</c> compares <c>options.chatButton</c> (T by default) and calls <c>chatBox.activate()</c> in a
    /// block with no multiplayer gate (verified against the decompiled 1.6.15 tree, lines 12454-12492). Everything this
    /// Mod owns is downstream of that: a Harmony postfix on the submit seam, the fact, the pipe frame.
    /// </summary>
    private static readonly string[] ForbiddenInputSurfaceTokens =
    {
        // the removed feature, by every spelling it had
        "CompanionChat",
        "companionChat",
        "companion_chat",
        "OpenKey",
        // a key SUBSCRIPTION: the engine already answers the chat box's own key
        "Events.Input",
        "ButtonPressed",
        // the Mod opening the box, rather than the player
        "Game1.chatBox.activate()",
        // the words the removed feature drew over the engine's own box
        "(typeof(ChatBox), \"draw\"",
    };

    [Fact]
    public void ASubmittedLineReachesTheHostAsPlayerInputWithTheSameBytes()
    {
        // The exact string the engine hands its submit seam for a line the player typed: unicode, punctuation, and
        // deliberate leading/trailing spaces, because a pipeline that trimmed or re-formatted it would still "work".
        const string Submitted = "  琥珀, head to the mine — 记得带镐。 ";

        NativeChatIngressPolicy.ClassifySubmittedText(Submitted)
            .Should().Be(NativeChatIngressTextClassification.Ordinary,
                "an ordinary line the player submitted is the one thing this ingress exists to carry");

        FarmhandCapabilityPublication publication = FarmhandCapabilityPublication.Initial(new HashSet<string>(StringComparer.Ordinal));
        BridgeScope scope = new("stardew", "save_01", "world_01", "player_01", "companion_01");
        const string token = "player_input_routing_0123456789abcdef";
        BridgeSession session = new(
            new ExecutionManager(new DummyMonitor(), () => publication),
            new FarmhandActionRouter(),
            scope,
            token,
            () => publication,
            () => "en-US");
        BridgeEnvelope<BridgeHello> hello = new(
            BridgeProtocol.Version,
            "hello_player_input_01",
            "hello_player_input_01",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            scope,
            "hello",
            new BridgeHello(token));
        session.TryAuthenticate(1, hello, out _, out string helloReason).Should().BeTrue(helloReason);

        // The fact the AI client mints from the received ModMessage: name for name the constructor call in
        // ModEntry.OnModMessageReceived, with the received text in its one text position.
        BridgePlayerControlFact fact = new(PlayerControlProtocol.PlayerInput, "control_01", "source_01", Submitted, "en-US", "player_01");
        session.TryCreatePlayerControlEvent(1, fact, "player_control_01", out string json)
            .Should().BeTrue("an authenticated generation must be able to publish the player's own line");

        using JsonDocument document = JsonDocument.Parse(json);
        document.RootElement.GetProperty("type").GetString().Should().Be("semantic_event");
        JsonElement payload = document.RootElement.GetProperty("payload");
        payload.GetProperty("kind").GetString().Should().Be(PlayerControlProtocol.PlayerInput,
            "the opener is `player_input`: the person spoke");
        payload.GetProperty("reasonCode").GetString().Should().Be("player_control");
        payload.GetProperty("playerControl").GetProperty("text").GetString().Should().Be(Submitted,
            "the same characters the engine submitted have to arrive: no trim, no locale rewriting, no truncation");
    }

    [Fact]
    public void TheEngineSubmittedTextTravelsToTheFactWithoutBeingRewritten()
    {
        string modEntry = Code(ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.cs")));

        string postfix = MethodBody(modEntry, "private static void NativeChatTextBoxEnterPostfix(");
        postfix.Should().Contain("ObserveNativeChatText(text_to_send)",
            "the engine's submitted argument is forwarded as-is; a hop that renamed or copied it could also rewrite it");

        string observer = MethodBody(modEntry, "private void ObserveNativeChatText(");
        observer.Should().Contain("PublishNativeChat(PlayerControlProtocol.PlayerInput, text)",
            "the same text variable is published with the player_input kind");
        observer.Should().Contain("this.ShowInteractionNotice(refusal)",
            "and a refusal is SAID: the line that used to leave the chat box with no answer is the whole defect");

        string publish = MethodBody(modEntry, "private string? PublishNativeChat(");
        publish.Should().Contain("PlayerControlModMessage message = new(")
            .And.Contain(", text, locale)", "the message carries the same text variable in its one text position");

        string receive = MethodBody(modEntry, "private void OnModMessageReceived(");
        receive.Should().Contain("BridgePlayerControlFact fact = new(message.Kind, message.ControlId, message.SourceEventId, message.Text,",
            "the received text is carried into the fact in its own position, not through a derived value");

        foreach (string body in new[] { postfix, observer, publish, receive })
        {
            foreach (string rewrite in new[] { ".Trim(", ".TrimEnd(", ".TrimStart(", ".ToLower(", ".ToUpper(", ".Replace(" })
            {
                body.Should().NotContain(rewrite,
                    "nothing on the path from the submit seam to the fact may rewrite what the player typed");
            }
        }
    }

    /// <summary>
    /// A refused line goes back into the box the player is looking at, AFTER the engine has finished clearing it.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06, twice over: the first restore wrote `ChatBox.chatBox.Text`, which `ChatTextBox.Draw`
    /// does not read (it draws `finalText`), and it wrote from the STRING overload's postfix, which runs two lines before
    /// `chatTextBox.reset()` and `sender.Text = ""` erase the box. So the draft was lost twice in one line of code, and the
    /// mock player could not see it because it called the string overload directly and skipped the clearing half.
    /// </p>
    /// <p>
    // source-invariant: the refused draft is restored from `ChatBox.activate()`'s postfix, through `setText`, and the submit
    // seam only remembers it - a Harmony ordering fact no runtime test can observe without a game.
    // source-expiry: delete when a production seam exposes the box's own text after a refusal.
    /// </p>
    /// </summary>
    [Fact]
    public void ARefusedDraftIsRestoredWhenThePlayerOpensTheBoxAgain()
    {
        string modEntry = Code(ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.cs")));

        string observer = MethodBody(modEntry, "private void ObserveNativeChatText(");
        observer.Should().Contain("this.refusedNativeChatDrafts.Enqueue(text)",
            "a refusal REMEMBERS the line: anything written while the submit seam runs is erased by the engine a line later");

        string restore = MethodBody(modEntry, "private void RestoreRefusedNativeChatDraft(");
        restore.Should().Contain("this.refusedNativeChatDrafts.Dequeue()",
            "one press hands back one sentence, oldest first, and the rest wait for the next press");
        restore.Should().Contain("setText(draft)",
            "`setText` fills `finalText`, which is what `ChatTextBox.Draw` renders");
        restore.Should().NotContain(".Text = draft",
            "and `TextBox.Text` is a field the chat box does not draw");
        restore.Should().Contain("if (!Game1.chatBox.chatBox.Selected) return;",
            "a closed box draws nothing, so the draft must survive to the press that opens it");
        restore.Should().NotContain("Clear()",
            "and restoring one sentence never wipes the others waiting for their own press");

        modEntry.Should().Contain(
            "harmony.Patch(chatActivateTarget, postfix: new HarmonyMethod(chatActivatePostfix));",
            "the restore hangs on `ChatBox.activate()`, whose own `setText(\\\"\\\")` blanks the box first");
        modEntry.Should().NotContain("Game1.chatBox.activate()",
            "the Mod still never OPENS the box: the player's own key does that, and a Mod that opened it would steal WASD");

        // THE STALE DRAFT. A line refused through `textBoxEnter(string)` (the mock player's arm) never passes the box
        // again, so nothing else would consume it and the next refusal would surface beside an older sentence.
        observer.Should().NotContain("refusedNativeChatDraft = null",
            "a new submission does NOT retire the older refusals: those are sentences the player has not been given back");

        // AND A DRAFT NEVER CROSSES A WORLD: the sentence was typed for one farm, so leaving that world retires it - the
        // player who never pressed the key would otherwise meet the older save's words under their next press.
        string returned = MethodBody(modEntry, "private void OnReturnedToTitle(");
        returned.Should().Contain("this.refusedNativeChatDrafts.Clear();",
            "the world the drafts belonged to is gone, so the drafts go with it");
        returned.Should().Contain("this.pendingPlayerInputs.Clear();",
            "and so do the lines still waiting for an answer");
        restore.Should().NotContain("pendingPlayerInputs.Clear()",
            "a restore must never wipe the lines waiting for their own rejection");
    }

    /// <summary>
    /// The ONE place \`Game1.chatBox.activate()\` may be written, and it is not the Mod: the Host-player fixture arm impersonates
    /// the player, so pressing the chat key IS the action under test (it is how a kept draft becomes visible, and how the
    /// engine's own \`setText("")\` before it gets exercised). The arm runs only when \`HostAutomation.HostPlayerScript\` names a
    /// file, which no player configuration sets.
    ///
    /// <para>
    /// THE EXEMPTION HAS TO BE USED. If the fixture stops pressing the key, the entry stops matching and the gate fails, so
    /// this cannot quietly become a standing permission for the Mod to open the box itself.
    /// </para>
    /// </summary>
    private static readonly Dictionary<string, string> FixtureArmImpersonations = new(StringComparer.Ordinal)
    {
        ["HostPlayerScript.cs"] = "the Host-player fixture arm presses the key a player presses; it never runs in a player's session",
    };

    /// <summary>
    /// A LINE THE COMPANION'S CLIENT CANNOT DELIVER COMES BACK NAMED, with the player's sentence restored.
    ///
    /// <p>
    /// MEASURED BY REVIEW 2026-12-06: while the capsule was amber ("已连上，等待模型…") the Player Host saw a peer with SMAPI
    /// and returned "sent", then the AI client found no authenticated bridge and dropped the message with a log line. The
    /// player's first sentence of the session vanished silently, which is the same loss this lane started with, one hop
    /// further along the chain. A rejection names the control id; the sender still holds the only copy of the words.
    /// </p>
    /// <p>
    // source-invariant: both refusal branches of the AI client's receive path publish a rejection, the send path remembers
    // the control id and text, and the master's handler restores the draft plus the notice - three production wirings that no
    // unit test can observe without two game processes.
    // source-expiry: delete when a harness drives two Mods and asserts the round trip end to end.
    /// </p>
    /// </summary>
    /// <summary>
    /// The rejection frame itself: it carries identities and a closed reason, never the player's words.
    /// </summary>
    [Fact]
    public void ARejectionNamesTheLineAndAReasonAndNothingElse()
    {
        PlayerControlRejectionModMessage valid = new(
            "message_01",
            "rejecter_09",
            "issuer_07",
            "control_05",
            "source_03",
            PlayerControlProtocol.RejectBridgeUnavailable);
        PlayerControlProtocol.IsValidRejection(valid, out string reasonCode).Should().BeTrue(reasonCode);
        reasonCode.Should().Be("accepted");

        // A CLOSED VOCABULARY: a reason the sender's copy does not have is a sentence nobody can say, so it never travels.
        PlayerControlProtocol
            .IsValidRejection(valid with { ReasonCode = "something_else" }, out string unknown)
            .Should().BeFalse();
        unknown.Should().Be("player_control_rejection_invalid");

        // And every identity is opaque and present: a rejection that cannot name the line cannot restore it.
        foreach (PlayerControlRejectionModMessage broken in new[]
                 {
                     valid with { MessageId = string.Empty },
                     valid with { RejecterPlayerId = "not an id" },
                     valid with { IssuerPlayerId = string.Empty },
                     valid with { ControlId = string.Empty },
                     valid with { SourceEventId = string.Empty },
                 })
        {
            PlayerControlProtocol.IsValidRejection(broken, out _).Should().BeFalse();
        }

        // The record has no text field at all, which is the property: the player's words never travel back over the wire.
        typeof(PlayerControlRejectionModMessage).GetProperties()
            .Select(property => property.Name)
            .Should().BeEquivalentTo(new[] { "MessageId", "RejecterPlayerId", "IssuerPlayerId", "ControlId", "SourceEventId", "ReasonCode" });
    }

    [Fact]
    public void ALineTheCompanionsClientCannotDeliverIsNamedBackToThePlayer()
    {
        string modEntry = Code(ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.cs")));

        string receive = MethodBody(modEntry, "private void OnModMessageReceived(");
        receive.Should().Contain("PlayerControlProtocol.RejectionMessageType",
            "the rejection is dispatched by its own type, before the one-way control message is read");

        int refusals = modEntry.Split("PublishPlayerControlRejection(").Length - 1;
        refusals.Should().BeGreaterThanOrEqualTo(4,
            "every way the AI client can fail to hand a line on answers the player: no authenticated bridge, no room on the pipe,"
            + " a failed pipe write, an unconfirmed flush, and a client with no world yet");
        modEntry.Should().Contain("PlayerControlProtocol.RejectNotReady", "a reload window is named as one");

        string safely = MethodBody(modEntry, "private void PublishPlayerControlRejectionSafely(");
        safely.Should().NotContain(
            "IsConfiguredAiScreen",
            "this helper is only called after `!IsConfiguredAiScreen`, so requiring IsConfiguredAiScreen inside it makes RejectNotReady unreachable");
        safely.Should().Contain(
            "message.Scope.PlayerId != Game1.player.UniqueMultiplayerID.ToString()",
            "the addressed companion screen confirms identity without waiting for formal attachment readiness");

        string send = MethodBody(modEntry, "private string? PublishNativeChat(");
        send.Should().Contain("this.pendingPlayerInputs.Enqueue(", "the sender keeps the only copy of what the player wrote");
        send.Should().Contain("PendingPlayerInputLimit",
            "and a bounded ring, so two quick lines are two sentences and not one that replaced the other");
        send.Should().Contain("message.ControlId", "and keys it on the identity the rejection will name");

        string handler = MethodBody(modEntry, "private void HandlePlayerControlRejection(");
        handler.Should().Contain("PlayerControlProtocol.IsValidRejection(rejection", "the frame is validated before it is believed");
        handler.Should().Contain("candidate.ControlId", "a rejection for another line must not restore this one");
        handler.Should().Contain("this.pendingPlayerInputs.Dequeue()", "and the matched line is retired by identity");
        handler.Should().Contain(
            "this.refusedNativeChatDrafts.Enqueue(pending.Text)",
            "the sentence goes back into the queue the next key press reads");
        handler.Should().Contain("PlayerInteractionNotice.DeliveryUnavailable", "and the notice says it did not arrive");
    }

    /// <summary>
    /// ARRIVAL AND DISPATCH ARE TWO FACTS, and the Mod watches both.
    ///
    /// <p>
    /// `Multiplayer.receiveChatMessage` is where a lobby line is handled; `Multiplayer.processIncomingMessage` is where a
    /// type-10 packet is dispatched to it. Seventeen runs once could not tell "the prefix never ran" from "the message never
    /// arrived" because only the first was patched - so both are, and this names the pair. A Harmony target that stops
    /// existing fails inside an init path wrapped in `try`, which is why it has to be named by a test at all.
    /// </p>
    /// <p>
    // source-invariant: the two engine methods are the ones `ModEntry` resolves with `AccessTools.Method(typeof(Multiplayer),`
    // before patching; nothing else can observe a Harmony prefix without a game.
    // source-expiry: delete when a harness drives two game processes and reads both prefixes.
    /// </p>
    /// </summary>
    [Fact]
    public void BothTheArrivalAndTheDispatchOfALobbyLineArePatched()
    {
        // THE MEMBERS LIVE IN THE CATALOGUE, and their proof is the real-assembly contract test beside this one: a string search
        // over test text could be satisfied by a comment (measured 2026-12-06). What this asserts is the PAIR, because arrival
        // and dispatch are different facts and a run that watches only one of them cannot tell "never arrived" from "not taken".
        string[] members = HarmonyEngineTargetCatalog.All.Select(target => target.Member).ToArray();
        members.Should().Contain("receiveChatMessage", "the handler says whether the line was taken");
        members.Should().Contain("processIncomingMessage", "and the dispatcher says whether a type-10 packet was seen at all");
    }

    [Fact]
    public void TheModBindsNoKeyOfItsOwn()
    {
        // Game1.cs:12484 is the whole reason this can hold: the engine opens its own chat box on options.chatButton with
        // no multiplayer gate, so a key of our own would be a second owner of one door and a hint teaching a key that
        // already works. If an input surface is ever genuinely needed, it has to be declared here with the vanilla key it
        // duplicates - not added quietly beside an engine that already answers the question.
        IReadOnlyList<string> sources = ProductionSources();
        sources.Should().HaveCountGreaterThan(200,
            "the population is every production .cs file found by walking the tree; a walk that finds nothing agrees with itself");

        List<string> findings = new();
        HashSet<string> usedImpersonations = new(StringComparer.Ordinal);
        foreach (string path in sources)
        {
            string code = Code(File.ReadAllText(path));
            foreach (string token in ForbiddenInputSurfaceTokens)
            {
                if (!code.Contains(token, StringComparison.Ordinal)) continue;
                string name = Path.GetFileName(path);
                if (token == "Game1.chatBox.activate()" && FixtureArmImpersonations.ContainsKey(name))
                {
                    usedImpersonations.Add(name);
                    continue;
                }
                findings.Add($"{RelativeToRepository(path)} still contains '{token}'");
            }
        }

        // AN EXEMPTION NOBODY USES IS A PERMISSION NOBODY NEEDS: it fails here rather than sitting in the table forever.
        usedImpersonations.Should().BeEquivalentTo(FixtureArmImpersonations.Keys,
            "every declared fixture-arm impersonation must still be exercised, or the entry should be deleted");

        findings.Should().BeEmpty(
            "the Mod observes the text the engine submits and binds nothing: {0}", string.Join("; ", findings));

        // THE ONE HUD MESSAGE, AND WHY IT IS NOT THE REMOVED HINT. The old feature drew a line teaching a key and a title
        // over the engine's own box, so `addHUDMessage(` was refused outright. The companion drawer's refusals need a
        // channel that exists when the chat box does not, and this is that channel - so the rule is narrowed from "never"
        // to "exactly once, and only with registered copy": a second site would be a second kind of message, and a site
        // that built its own words would be the hint this token was charged for.
        string modEntry = Code(ReadRepositoryFile(Path.Combine("integrations", "stardew", "ModEntry.cs")));
        string notice = MethodBody(modEntry, "private void ShowInteractionNotice(");
        notice.Should().Contain("Game1.addHUDMessage(new HUDMessage(text, 3));",
            "the refusal's fallback channel is the engine's own HUD message, in its own error style");
        notice.Should().Contain("PlayerInteractionNotice.Resolve(reason",
            "and its words are registered copy chosen by a closed reason, never built at the call site");
        foreach (string path in sources)
        {
            string code = Code(File.ReadAllText(path));
            int sites = CountOccurrences(code, "addHUDMessage(");
            if (sites == 0) continue;
            RelativeToRepository(path).Should().EndWith("ModEntry.cs",
                "no other Mod source may open a second HUD-message surface");
            sites.Should().Be(1, "and the one file that has it has exactly one site");
        }
    }

    private static int CountOccurrences(string source, string token)
    {
        int count = 0;
        int index = source.IndexOf(token, StringComparison.Ordinal);
        while (index >= 0)
        {
            count++;
            index = source.IndexOf(token, index + token.Length, StringComparison.Ordinal);
        }
        return count;
    }

    // ── helpers ──────────────────────────────────────────────────────────────────────────

    private static IReadOnlyList<string> ProductionSources()
    {
        string mod = Path.Combine(RepositoryRoot(), "integrations", "stardew");
        return Directory.EnumerateFiles(mod, "*.cs", SearchOption.AllDirectories)
            .Where(path => !IsTestOrBuildArtifact(Path.GetRelativePath(mod, path)))
            .OrderBy(path => path, StringComparer.Ordinal)
            .ToArray();
    }

    private static bool IsTestOrBuildArtifact(string relativePath)
    {
        string[] segments = relativePath.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return segments[0].Equals("tests", StringComparison.OrdinalIgnoreCase)
            || segments.Any(segment => segment.Equals("bin", StringComparison.OrdinalIgnoreCase)
                || segment.Equals("obj", StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// The repository root, found by CONTENT rather than by a fixed number of <c>..</c> hops: the test binary's output
    /// depth changes with the configuration, and a count that silently resolved to the wrong directory would leave every
    /// pin below reading no file at all.
    /// </summary>
    private static string RepositoryRoot()
    {
        for (DirectoryInfo? directory = new(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "integrations", "stardew", "ModEntry.cs")))
                return directory.FullName;
        }

        throw new DirectoryNotFoundException($"no repository root above {AppContext.BaseDirectory}");
    }

    private static string RelativeToRepository(string path) =>
        Path.GetRelativePath(RepositoryRoot(), path);

    private static string ReadRepositoryFile(string relativePath) =>
        File.ReadAllText(Path.Combine(RepositoryRoot(), relativePath));

    /// <summary>
    /// The source with every <c>//</c> comment (and the URL inside a string, which this Mod never contains) removed, so a
    /// sentence ABOUT the removed feature is not read as the feature. Without this the gate would stay red on prose that
    /// explains why the surface is gone.
    /// </summary>
    private static string Code(string source)
    {
        StringBuilder builder = new(source.Length);
        foreach (string line in source.Split('\n'))
        {
            int comment = line.IndexOf("//", StringComparison.Ordinal);
            builder.AppendLine(comment >= 0 ? line[..comment] : line);
        }

        return builder.ToString();
    }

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

        return source[start..];
    }
}
