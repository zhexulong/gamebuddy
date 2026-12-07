using System;
using System.Reflection;
using FluentAssertions;
using GameBuddy.Stardew;
using Xunit;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// The native-chat ingress gate's own answers, asked where the Mod asks them. Each of these decides whether a line the
/// player submitted in the engine's chat box becomes player input, so a drift here publishes words nothing
/// authenticated: a runtime the pinned Harmony targets were not verified on, a profile that is not the Host, a target
/// parameter this seam does not own, or a peer that would silently drop the ModMessage.
/// </summary>
public sealed class NativeChatIngressPolicyTests
{
    [Fact]
    public void TheObserverIsInstalledOnlyForAnAcceptedHostRole()
    {
        NativeChatIngressPolicy.CanInstallForHostRole(hostRoleConfigured: true, hostProvisionerAvailable: true)
            .Should().BeTrue("only an accepted Host provisioning role may install the native chat observer");
        NativeChatIngressPolicy.CanInstallForHostRole(hostRoleConfigured: true, hostProvisionerAvailable: false)
            .Should().BeFalse("the observer waits until Host provisioning is available");
        NativeChatIngressPolicy.CanInstallForHostRole(hostRoleConfigured: false, hostProvisionerAvailable: true)
            .Should().BeFalse("a non-Host profile must never install the native chat observer");
    }

    [Fact]
    public void OnlyOrdinarySubmittedTextIsDuplicatedAsPlayerInput()
    {
        NativeChatIngressPolicy.IsOrdinarySubmittedText("Meet me at the mine.")
            .Should().BeTrue("an ordinary submitted line is the one thing this ingress carries");
        NativeChatIngressPolicy.IsOrdinarySubmittedText("\t ")
            .Should().BeFalse("a blank line stays native-chat-only");
        NativeChatIngressPolicy.IsOrdinarySubmittedText("/stop")
            .Should().BeFalse("a slash command must not duplicate as ordinary player input");
        NativeChatIngressPolicy.IsOrdinarySubmittedText(new string('x', PlayerControlProtocol.MaximumTextLength + 1))
            .Should().BeFalse("text over the protocol's bound must fail closed");
    }

    [Fact]
    public void EverySubmittedLineGetsOneExactRedactedClassification()
    {
        NativeChatIngressPolicy.ClassifySubmittedText("你好")
            .Should().Be(NativeChatIngressTextClassification.Ordinary,
                "a submitted Chinese line is ordinary, and an enum member carries no body for the line to be retained in");
        NativeChatIngressPolicy.ClassifySubmittedText(" \t")
            .Should().Be(NativeChatIngressTextClassification.FilteredBlank);
        NativeChatIngressPolicy.ClassifySubmittedText("/stop")
            .Should().Be(NativeChatIngressTextClassification.FilteredCommand);
        NativeChatIngressPolicy.ClassifySubmittedText(new string('x', PlayerControlProtocol.MaximumTextLength + 1))
            .Should().Be(NativeChatIngressTextClassification.FilteredOversize);
    }

    [Fact]
    public void OnlyTheExactChatBoxStringSubmitPostfixMayPublishText()
    {
        Type[] textParameter = { typeof(string) };
        NativeChatIngressPolicy.IsTextSubmitPostfix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", textParameter, new[] { "text_to_send" }, isPostfix: true)
            .Should().BeTrue("Harmony binds a regular parameter by target name, so the exact name is what proves this seam receives the submitted text");
        NativeChatIngressPolicy.IsTextSubmitPostfix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", textParameter, new[] { "text" }, isPostfix: true)
            .Should().BeFalse("a target parameter-name drift must fail closed");
        NativeChatIngressPolicy.IsTextSubmitPostfix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", Array.Empty<Type>(), Array.Empty<string>(), isPostfix: true)
            .Should().BeFalse("another ChatBox overload must fail closed for text publication");
        NativeChatIngressPolicy.IsTextSubmitPostfix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", textParameter, new[] { "text_to_send" }, isPostfix: false)
            .Should().BeFalse("a prefix must fail closed");
    }

    [Fact]
    public void TheDiagnosticPrefixBindsOnlyTheSenderAndNeverSubmittedText()
    {
        Type[] textBoxParameter = { typeof(StardewValley.Menus.TextBox) };
        NativeChatIngressPolicy.IsTextBoxDelegatePrefix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", textBoxParameter, new[] { "sender" }, isPrefix: true)
            .Should().BeTrue("the Enter delegate's TextBox overload is the only redacted reachability seam");
        NativeChatIngressPolicy.IsTextBoxDelegatePrefix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", textBoxParameter, new[] { "text_to_send" }, isPrefix: true)
            .Should().BeFalse("a delegate target parameter-name drift must fail closed");
        NativeChatIngressPolicy.IsTextBoxDelegatePrefix(
                "StardewValley.Menus.ChatBox", "textBoxEnter", new[] { typeof(string) }, new[] { "text_to_send" }, isPrefix: true)
            .Should().BeFalse("the diagnostic prefix must never become an alternate text ingress");
    }

    [Fact]
    public void TheHarmonyPatchesBindTheTargetParametersThePolicyPins()
    {
        MethodInfo? textSubmit = typeof(ModEntry).GetMethod(
            "NativeChatTextBoxEnterPostfix", BindingFlags.Static | BindingFlags.NonPublic);
        textSubmit.Should().NotBeNull("the text seam is the Harmony postfix this policy pins");
        ParameterInfo[] textParameters = textSubmit!.GetParameters();
        textParameters.Should().HaveCount(1, "the text-publishing postfix takes the submitted text and nothing else");
        textParameters[0].Name.Should().Be("text_to_send");
        textParameters[0].ParameterType.Should().Be<string>();

        MethodInfo? delegatePrefix = typeof(ModEntry).GetMethod(
            "NativeChatTextBoxEnterDelegatePrefix", BindingFlags.Static | BindingFlags.NonPublic);
        delegatePrefix.Should().NotBeNull("the reachability diagnostic is the Harmony prefix this policy pins");
        ParameterInfo[] prefixParameters = delegatePrefix!.GetParameters();
        prefixParameters.Should().HaveCount(1, "the diagnostic prefix takes the sender and must never take the text");
        prefixParameters[0].Name.Should().Be("sender");
        prefixParameters[0].ParameterType.Should().Be<StardewValley.Menus.TextBox>();
    }

    [Fact]
    public void FormalProvisioningExposesOnlyTheFailClosedInitializedClientFactory()
    {
        MethodInfo? factory = typeof(FarmhandProvisioner).GetMethod(
            "TryCreateInitializedNativeClient", BindingFlags.Static | BindingFlags.NonPublic);
        factory.Should().NotBeNull("a native client reaches the bound Farmhand through this one factory");
        factory!.ReturnType.Should().Be<bool>(
            "the factory answers whether it created a client, so a half-built one cannot be mistaken for a live peer");
        ParameterInfo[] parameters = factory.GetParameters();
        parameters.Should().HaveCount(2);
        parameters[0].ParameterType.Should().Be<string>();
        parameters[1].IsOut.Should().BeTrue("the client leaves through an out parameter, written only on success");
        parameters[1].ParameterType.IsByRef.Should().BeTrue();
        parameters[1].ParameterType.GetElementType().Should().Be<StardewValley.Network.LidgrenClient>();
    }

    [Fact]
    public void OnlyABareStopCommandCarriesNoArguments()
    {
        NativeChatIngressPolicy.IsBareStopCommand(new[] { "stop" })
            .Should().BeTrue("Stardew hands a bare command's name as the sole element");
        NativeChatIngressPolicy.IsBareStopCommand(new[] { "stop", "now" })
            .Should().BeFalse("arguments after the command must fail closed, because /stop is never a text shortcut");
    }

    [Fact]
    public void ACommandCollisionDisablesStopOnlyAndNeverOrdinaryIngress()
    {
        const bool observationInstalled = true;
        const bool stopCommandRegistered = false;
        NativeChatIngressPolicy.CanPublishPlayerInput(observationInstalled)
            .Should().BeTrue("a bare /stop that belongs to another command must not disable the installed text observer");
        NativeChatIngressPolicy.CanPublishStopAll(observationInstalled, stopCommandRegistered)
            .Should().BeFalse("a bare /stop conflict must continue to fail closed for STOP publication");
        NativeChatIngressPolicy.CanPublishPlayerInput(false)
            .Should().BeFalse("a missing observer must not publish player input");
        NativeChatIngressPolicy.CanPublishStopAll(observationInstalled, stopCommandRegistered: true)
            .Should().BeTrue("STOP needs both the observer and its exact registered command");
        NativeChatIngressPolicy.CanPublishStopAll(nativeChatObservationInstalled: false, stopCommandRegistered: true)
            .Should().BeFalse("a command registration alone must never publish STOP");
    }

    [Fact]
    public void PlayerControlTravelsOnlyToASmapiFarmhandAdvertisingTheExactMod()
    {
        const string ReceivingModId = "zhexulong.GameBuddy.Stardew";
        NativeChatIngressPolicy.CanRoutePlayerControlToBoundFarmhand(false, false, null, ReceivingModId)
            .Should().BeFalse("a missing peer cannot receive a ModMessage");
        NativeChatIngressPolicy.CanRoutePlayerControlToBoundFarmhand(true, false, Array.Empty<string>(), ReceivingModId)
            .Should().BeFalse("a native connection alone never carries SMAPI ModMessages");
        NativeChatIngressPolicy.CanRoutePlayerControlToBoundFarmhand(true, true, new[] { "other.mod" }, ReceivingModId)
            .Should().BeFalse("SMAPI filters a send to a peer that does not advertise the receiving Mod");
        NativeChatIngressPolicy.CanRoutePlayerControlToBoundFarmhand(true, true, new[] { ReceivingModId }, ReceivingModId)
            .Should().BeTrue("the exact receiving Mod advertised over SMAPI is what makes the send reachable");
    }
}
