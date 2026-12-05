using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The Mod is willing to draw exactly the Host lines the language-neutral schema declares, in exactly two locales.
///
/// <para>
/// WHY THE SCHEMA IS THE POPULATION. The key set exists once, as a declaration
/// (<c>protocol/bridge-v1.schema.json</c>, <c>systemNoticeRequest.key.enum</c>); this file is the game thread's copy of the
/// words, and a key the schema declares but the Mod forgot is a line the Host says and the player never sees - the
/// <c>invalid_system_notice</c> refusal is correct and completely silent. Crossing the two is the only way to see that
/// without a live run, and it is a declaration-to-declaration comparison, not a scrape of prose.
/// </para>
/// </summary>
public sealed class SystemNoticeCopyTests
{
    private const string RepositoryRelativeRoot = "../../../../../../../";

    private static readonly string[] Locales = { "zh-CN", "en-US" };

    [Fact]
    public void EveryKeyTheSchemaDeclaresHasWordsInBothLocales()
    {
        IReadOnlyList<string> declared = DeclaredKeys();
        declared.Should().HaveCountGreaterThan(4, "the population is the schema's own enum, and a short one means a bad read");

        List<string> missing = new();
        List<string> unpinned = new();
        foreach (string key in declared)
        {
            if (key == SystemNoticeCopy.ProviderUnavailable)
            {
                // The one key whose tail is the provider's own words: it has a registered PREFIX and no fixed sentence.
                SystemNoticeCopy.TryResolve(key, "en-US", out _).Should().BeFalse(
                    "the fixed-copy table must not claim a sentence for the key whose body is third-party text");
                unpinned.Add(key);
                continue;
            }
            foreach (string locale in Locales)
            {
                if (!SystemNoticeCopy.TryResolve(key, locale, out string text))
                {
                    missing.Add($"{key} / {locale}");
                    continue;
                }
                text.Should().NotBeNullOrWhiteSpace($"{key} / {locale} must say something");
                text.Length.Should().BeLessThanOrEqualTo(256, "the wire's own boundary (`systemNoticeRequest.text.maxLength`)");
                System.Text.RegularExpressions.Regex.IsMatch(text, CompanionBubble.MachineTokenPattern)
                    .Should()
                    .BeFalse($"{key} / {locale} must not read a wire code out loud: {text}");
            }
        }

        missing.Should().BeEmpty(
            "a key the schema declares and the Mod cannot say is a line the player never reads: {0}", string.Join("; ", missing));
        unpinned.Should().ContainSingle(
            "exactly one declared key carries third-party text, so exactly one has no fixed sentence");
    }

    [Fact]
    public void TheProviderLineIsTheRegisteredSentenceAndItsOwnWordsAndNothingElse()
    {
        foreach (string locale in Locales)
        {
            string prefix = SystemNoticeCopy.ProviderUnavailablePrefix(locale);
            prefix.Should().NotBeNullOrWhiteSpace();
            SystemNoticeCopy.IsRegisteredProviderLine(prefix + "429: slow down", prefix).Should().BeTrue();
            SystemNoticeCopy.IsRegisteredProviderLine(prefix, prefix).Should().BeFalse("the sentence alone claims a refusal nobody quoted");
            SystemNoticeCopy.IsRegisteredProviderLine("429: slow down", prefix).Should().BeFalse("an unregistered sentence is refused");
            SystemNoticeCopy.IsRegisteredProviderLine(prefix + "two\nlines", prefix).Should().BeFalse(
                "a control character would turn one line into two in a chat every farmhand reads");
        }
        SystemNoticeCopy.ProviderUnavailablePrefix("zh-CN").Should().NotBe(
            SystemNoticeCopy.ProviderUnavailablePrefix("en-US"),
            "the registered sentence is translated even though the words after it cannot be");
    }

    [Fact]
    public void AKeyNobodyDeclaredIsRefusedRatherThanGuessed()
    {
        SystemNoticeCopy.TryResolve("system.player_input.not_delivered_soon", "en-US", out string text).Should().BeFalse();
        text.Should().BeEmpty("a refusal produces no text at all, so nothing can draw it by accident");
        SystemNoticeCopy.TryResolve(string.Empty, "en-US", out _).Should().BeFalse();
    }

    [Fact]
    public void AThirdLocaleIsNotTreatedAsTheReleaseLocale()
    {
        // `TryResolve` is asked with the locale the game thread already matched, so a third locale must read as English
        // rather than as a blank line - and must never silently claim to be the Chinese copy.
        SystemNoticeCopy.TryResolve("system.provider.waiting", "de-DE", out string germanTag).Should().BeTrue();
        SystemNoticeCopy.TryResolve("system.provider.waiting", "en-US", out string english).Should().BeTrue();
        SystemNoticeCopy.TryResolve("system.provider.waiting", "zh-CN", out string chinese).Should().BeTrue();
        germanTag.Should().Be(english).And.NotBe(chinese);
    }

    private static IReadOnlyList<string> DeclaredKeys()
    {
        string path = Path.GetFullPath(Path.Combine(
            AppContext.BaseDirectory,
            RepositoryRelativeRoot,
            "protocol",
            "bridge-v1.schema.json"));
        using JsonDocument schema = JsonDocument.Parse(File.ReadAllText(path));
        JsonElement keys = schema.RootElement
            .GetProperty("$defs")
            .GetProperty("systemNoticeRequest")
            .GetProperty("properties")
            .GetProperty("key")
            .GetProperty("enum");
        return keys.EnumerateArray().Select(item => item.GetString() ?? string.Empty).ToArray();
    }
}
