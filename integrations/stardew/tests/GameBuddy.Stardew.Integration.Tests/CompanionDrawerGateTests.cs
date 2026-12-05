using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The drawer owns the keyboard while it is open, and gives it back when it closes.
///
/// <para>
/// WHY THIS IS A SOURCE PIN. The isolation a player actually needs - "typing here must not walk my farmer into the pond" -
/// is the engine's, not this Mod's: while <c>Game1.activeClickableMenu</c> is set, <c>Game1.Update</c> takes the
/// <c>updateActiveMenu</c> branch (<c>Game1.cs:4274</c>) and never runs <c>updateControlInput</c> (<c>:4286</c>), so no
/// movement, tool or action key reaches the world. A drawer that drew on top of the world instead would look identical
/// and let every one of those keys through. So the pin is the mechanism: the overlay IS an <see cref="StardewValley.Menus.IClickableMenu"/>,
/// it is installed as the active menu, and it holds and releases the engine's keyboard dispatcher.
/// </para>
/// </summary>
public sealed class CompanionDrawerGateTests
{
    private const string RepositoryRelativeRoot = "../../../../../../../";

    [Fact]
    public void TheDrawerIsAnEngineMenuSoTheWorldNeverSeesATypedKey()
    {
        string drawer = StripLineComments(ReadRepositoryFile("integrations/stardew/CompanionDrawerMenu.cs"));

        drawer.Should().Contain("internal sealed class CompanionDrawerMenu : IClickableMenu",
            "only an active clickable menu suppresses the world's control input");
        AssertPresent(drawer, "this.input.Selected = true;", "the engine's keyboard dispatcher routes typing here and nowhere else");
        AssertPresent(drawer, "this.input.Selected = false;", "and it is released when the drawer closes");
        AssertPresent(drawer, "this.state.SetDraft(this.input.Text);", "the draft outlives the overlay");
        AssertPresent(drawer, "protected override void cleanupBeforeExit()", "the release runs on every close path");
        AssertPresent(drawer, "public override void emergencyShutDown()", "... including the engine's own shutdown");
    }

    [Fact]
    public void TheHotkeyOpensTheDrawerOnlyWhenNothingElseOwnsTheScreenAndClosesItFromAnywhere()
    {
        string mod = StripLineComments(ReadRepositoryFile("integrations/stardew/ModEntry.cs"));
        string updater = MethodBody(mod, "private void UpdateCompanionInteraction(");

        AssertPresent(updater, "this.Helper.Input.GetState(SButton.F9) == SButtonState.Pressed",
            "the toggle is read from input state, not from ButtonPressed, which stops being raised once a menu owns input");
        AssertPresent(updater, "if (this.companionDrawerMenu is not null) this.companionDrawerMenu.exitThisMenu();",
            "the same key closes what it opened, so an open drawer can never trap a player");
        AssertPresent(updater, "Game1.activeClickableMenu is null",
            "opening on top of a chest or a shop would be a second UI over the first");
        AssertPresent(updater, "!Game1.eventUp", "and never inside a cutscene");

        string opene = MethodBody(mod, "private void OpenCompanionDrawer(");
        AssertPresent(opene, "Game1.activeClickableMenu = this.companionDrawerMenu;", "the drawer becomes the engine's active menu");
        AssertPresent(opene, "this.companionDrawer.Open();", "the draft state is opened with it");
    }

    [Fact]
    public void TheDrawerSpeaksThroughTheSameRegisteredCopyAsTheCapsule()
    {
        string drawer = StripLineComments(ReadRepositoryFile("integrations/stardew/CompanionDrawerMenu.cs"));

        AssertPresent(drawer, "CompanionStatusCopy.Resolve(", "one status vocabulary for the capsule and the drawer");
        AssertPresent(drawer, "PlayerInteractionNotice.Resolve(", "and one refusal vocabulary for every surface");
        AssertAbsent(drawer, "\"_", "a snapshot of the draw path must not be able to invent a wire token");
    }

    /// <summary>
    /// FALSIFIER. The same assertion handed a drawer that is a plain overlay: it draws, it looks the same, and every key a
    /// player types reaches the world. If this stops failing, the pin above has stopped being able to see the defect.
    /// </summary>
    [Fact]
    public void TheIsolationPinFiresOnADrawerThatIsNotAMenu()
    {
        const string overlay = """
            internal sealed class CompanionDrawerMenu
            {
                internal void Draw(SpriteBatch b) { }
            }
            """;
        Exception thrown = Assert.ThrowsAny<Exception>(
            () => StripLineComments(overlay).Should()
                .Contain("internal sealed class CompanionDrawerMenu : IClickableMenu"));
        thrown.Message.Should().Contain("IClickableMenu");
        overlay.Should().NotContain("this.input.Selected = false;", "the fixture has no dispatcher to release - which is the defect");
    }

    // ---------------------------------------------------------------------------------------

    private static string ReadRepositoryFile(string relativePath) =>
        File.ReadAllText(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, RepositoryRelativeRoot, relativePath)));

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
}
