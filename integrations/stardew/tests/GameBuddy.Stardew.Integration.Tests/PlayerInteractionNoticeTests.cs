using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The sentences this Mod says when it refuses a player's line, and the one it says when the companion's connection drops.
///
/// <para>
/// WHY THE COPY NEEDS ITS OWN TEST. Everything else in this Mod that talks to the player is checked by the layer that draws
/// it; these lines are drawn by <c>ChatBox.addErrorMessage</c> and by a HUD message, neither of which knows anything about
/// them. What can still be checked is what a player must never read: a wire code, a field name, a snake_case identifier -
/// and what must always exist: a sentence for every registered reason, in both shipped locales, and a named failure for a
/// reason nobody registered.
/// </para>
/// </summary>
// MIXED SHAPE AND BEHAVIOUR: the copy itself resolves as a real object in both locales, while the last fact - that every
// registered reason has a branch which returns it - can only be read from the Mod's own source, because the branch is the
// producer and no test process can type into a live chat box.
public sealed class PlayerInteractionNoticeTests
{
    private static readonly string[] RegisteredReasons =
    {
        PlayerInteractionNotice.WorldNotReady,
        PlayerInteractionNotice.HostRoleUnavailable,
        PlayerInteractionNotice.BindingUnavailable,
        PlayerInteractionNotice.FarmhandNotConnected,
        PlayerInteractionNotice.DeliveryUnavailable,
        PlayerInteractionNotice.PeerDisconnected,
    };

    private static readonly string[] Locales = { "zh-CN", "en-US" };

    [Fact]
    public void EveryRegisteredReasonSaysASentenceInBothLocales()
    {
        foreach (string reason in RegisteredReasons)
        {
            foreach (string locale in Locales)
            {
                string text = PlayerInteractionNotice.Resolve(reason, locale);
                text.Should().NotBeNullOrWhiteSpace($"{reason} / {locale} must say something");
                text.Length.Should().BeLessThan(256, "a chat line is a line");
            }
            PlayerInteractionNotice.Resolve(reason, "zh-CN").Should().NotBe(
                PlayerInteractionNotice.Resolve(reason, "en-US"),
                "the two shipped locales are two sentences, not one copied twice");
        }
    }

    /// <summary>
    /// NO WIRE CODE REACHES THE PLAYER. The same shape <c>CompanionBubble.MachineTokenPattern</c> refuses on a spoken line:
    /// an ASCII word, an underscore and another ASCII word. Every reason in this file is written in that spelling, so a
    /// resolved sentence that carried one would be the leak - the reason is matched in code and never printed.
    /// </summary>
    [Fact]
    public void NoSentenceReadsAWireCodeOutLoud()
    {
        foreach (string reason in RegisteredReasons)
        {
            foreach (string locale in Locales)
            {
                string text = PlayerInteractionNotice.Resolve(reason, locale);
                System.Text.RegularExpressions.Regex.IsMatch(text, CompanionBubble.MachineTokenPattern)
                    .Should()
                    .BeFalse($"{reason} / {locale} must not print a machine token: {text}");
                text.Should().NotContain(reason, "the reason is matched in code, not spoken");
            }
        }
    }

    [Fact]
    public void AnUnregisteredReasonFailsByItsOwnName()
    {
        Assert.Throws<System.ArgumentOutOfRangeException>(
            () => PlayerInteractionNotice.Resolve("not_a_registered_reason", "zh-CN"));
    }

    [Fact]
    public void AThirdLocaleReadsAsEnglishRatherThanAsBlank()
    {
        foreach (string reason in RegisteredReasons)
        {
            PlayerInteractionNotice.Resolve(reason, "de-DE").Should().Be(
                PlayerInteractionNotice.Resolve(reason, "en-US"),
                "a refusal with no words is the silent drop this class exists to remove");
        }
    }

    /// <summary>
    /// EVERY REGISTERED REASON IS ACTUALLY PRODUCED. The population comes from this class's own constants, so a sentence
    /// nobody can reach - the exact shape of the defect this file was written for, where the refusal existed and the player
    /// never saw it - fails here instead of waiting for a run.
    /// </summary>
    [Fact]
    public void EveryRegisteredReasonHasABranchThatSaysIt()
    {
        string modEntry = StripLineComments(Read("integrations/stardew/ModEntry.cs"));
        string deliver = MethodBody(modEntry, "private string? PublishNativeChat(");
        string disconnect = MethodBody(modEntry, "private void OnPeerDisconnected(");
        string observe = MethodBody(modEntry, "private void ObserveNativeChatText(");

        List<string> unreachable = new();
        foreach (System.Reflection.FieldInfo field in typeof(PlayerInteractionNotice)
                     .GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)
                     .Where(candidate => candidate.IsLiteral && candidate.FieldType == typeof(string)))
        {
            // The dropped-connection sentence is produced by the peer event; every other refusal is produced by the one
            // delivery function that can refuse a line.
            bool fromPeerEvent = field.Name == nameof(PlayerInteractionNotice.PeerDisconnected);
            string body = fromPeerEvent ? disconnect : deliver;
            if (!body.Contains($"PlayerInteractionNotice.{field.Name}", StringComparison.Ordinal))
                unreachable.Add($"{field.Name} ({(fromPeerEvent ? "OnPeerDisconnected" : "PublishNativeChat")})");
        }
        unreachable.Should().BeEmpty(
            "a registered sentence no branch returns is a sentence a player never reads: {0}", string.Join("; ", unreachable));

        // And the refusal is SAID, on both paths that can produce one.
        observe.Should().Contain("this.ShowInteractionNotice(refusal)", "a refused line typed into the chat box is answered");
        disconnect.Should().Contain("this.ShowInteractionNotice(PlayerInteractionNotice.PeerDisconnected)",
            "and a dropped connection is answered without any Host process needing to be alive");
    }

    private static string Read(string relativePath) =>
        File.ReadAllText(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../../../", relativePath)));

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
}
