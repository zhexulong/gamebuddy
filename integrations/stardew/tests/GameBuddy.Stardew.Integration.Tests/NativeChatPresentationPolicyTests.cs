using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew;
using StardewValley;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The native-chat egress gate's own answers. Every one of them decides whether the Companion's line reaches the
/// engine's chat surface on a Farmhand whose Host is reading a different locale: an egress field found by a wider
/// reflection query, a locale that is the native enum label rather than BCP-47, or a Preview fixture admitted on a
/// locale the release did not verify would all put text in front of a player who cannot be named with it.
/// </summary>
public sealed class NativeChatPresentationPolicyTests
{
    [Fact]
    public void OnlyTheExactGame1MultiplayerFieldIsTheEgressField()
    {
        FieldInfo? multiplayer = typeof(Game1).GetField("multiplayer", BindingFlags.Static | BindingFlags.NonPublic);
        NativeChatPresentationPolicy.IsExactMultiplayerField(multiplayer)
            .Should().BeTrue("egress needs the Game1 private static Multiplayer field itself, not a member that looks like it");
        NativeChatPresentationPolicy.IsExactMultiplayerField(
                typeof(Game1).GetField("version", BindingFlags.Static | BindingFlags.Public))
            .Should().BeFalse("any other reflected member must fail closed");
    }

    [Fact]
    public void TheHostLocaleIsBcp47RatherThanTheNativeLanguageCode()
    {
        NativeChatPresentationPolicy.CanonicalBcp47Locale("en", "")
            .Should().Be("en-US", "English is the one built-in whose localized-asset suffix is empty, so its enum label is not a locale");
        NativeChatPresentationPolicy.CanonicalBcp47Locale("zh", "zh-CN")
            .Should().Be("zh-CN", "Chinese must keep the exact native BCP-47 locale");
        NativeChatPresentationPolicy.CanonicalBcp47Locale("pt", "pt-BR")
            .Should().Be("pt-BR", "Portuguese must keep the exact native BCP-47 locale");
        NativeChatPresentationPolicy.CanonicalBcp47Locale("mod", "not a locale")
            .Should().BeEmpty("a custom locale that is not BCP-47 fails closed rather than reaching the Host");
    }

    [Fact]
    public void ThePreviewFixtureGateChecksTheLiveLocaleOnlyWhenTheMarkerRequiresOne()
    {
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("", "en-US")
            .Should().BeTrue("an ordinary fixture carries no marker, so it stays outside the Preview locale gate");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("zh-CN", "zh-CN")
            .Should().BeTrue("the Preview marker is satisfied by the exact live locale it names");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("en-US", "en-US")
            .Should().BeTrue("the same holds for the other release-verified locale");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("zh-CN", "")
            .Should().BeFalse("a live locale that is not readable yet must block Preview readiness");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("zh-CN", "zh")
            .Should().BeFalse("a native preference-style label is not the required live BCP-47 locale");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("en-US", "zh-CN")
            .Should().BeFalse("a different release-verified locale must not satisfy the exact fixture gate");
        NativeChatPresentationPolicy.IsFixtureLiveLocaleAvailable("ja-JP", "ja-JP")
            .Should().BeFalse("a locale the release never verified must fail closed even when it is live");
    }
}
