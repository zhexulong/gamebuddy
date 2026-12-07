using System.Text.Json;
using FluentAssertions;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Protocol;
using Xunit;

namespace GameBuddy.Stardew.Core.Tests;

/// <summary>
/// The wire half of the on-demand social query: two exclusive request shapes, and an answer whose members are all present.
///
/// <para>
/// THE ANSWER'S `detail` IS THE REASON THIS FILE EXISTS. The serialiser's default is `WhenWritingNull`
/// (<c>BridgeProtocol.JsonOptions</c>), so a nullable member is OMITTED unless the record opts out - and the Host's validator
/// compares the exact key set. A result that dropped `detail` on every answered query would be refused by the Host as
/// malformed, which is a bridge failure on the first real call and nothing here would have caught it. The round-trip case
/// below reads the serialised keys back instead of trusting the attribute.
/// </para>
/// </summary>
public sealed class PlayerSocialQueryProtocolTests
{
    private static string Envelope(string type, string payload) =>
        "{\"protocolVersion\":1,\"messageId\":\"msg_1\",\"correlationId\":\"corr_1\",\"timestampMs\":1000,\"scope\":{\"integrationId\":\"stardew\",\"saveId\":\"save_1\",\"worldId\":\"world_1\",\"playerId\":\"player_1\",\"companionId\":\"companion_1\"},\"type\":\""
        + type
        + "\",\"payload\":"
        + payload
        + "}";

    [Fact]
    public void TheOverviewShapeIsAnEmptyPayload()
    {
        BridgeProtocol
            .TryDeserializePlayerSocialQueryRequest(Envelope("player_social_query_request", "{}"), out BridgeEnvelope<BridgePlayerSocialQueryRequest>? envelope, out string reason)
            .Should()
            .BeTrue(reason);
        envelope!.Payload.NpcName.Should().BeNull("an empty frame asks for the bounded overview");
    }

    [Theory]
    [InlineData("Penny")]
    [InlineData("Abigail")]
    public void ThenamedShapeAsksAboutOneVillager(string npcName)
    {
        string payload = JsonSerializer.Serialize(new { npcName }, BridgeProtocol.JsonOptions);
        BridgeProtocol
            .TryDeserializePlayerSocialQueryRequest(Envelope("player_social_query_request", payload), out BridgeEnvelope<BridgePlayerSocialQueryRequest>? envelope, out string reason)
            .Should()
            .BeTrue(reason);
        envelope!.Payload.NpcName.Should().Be(npcName);
    }

    [Theory]
    // Both questions at once, a blank name, a non-string name and an unknown key are each refused by the parser rather than
    // answered by a guess - the exclusivity rule the tile-area frame states for its own two shapes.
    [InlineData("{\"npcName\":\"\"}")]
    [InlineData("{\"npcName\":null}")]
    [InlineData("{\"npcName\":7}")]
    [InlineData("{\"npcName\":\"Penny\",\"playerName\":\"Mika\"}")]
    [InlineData("{\"playerName\":\"Mika\"}")]
    [InlineData("[]")]
    public void AMalformedQuestionIsRefusedByName(string payload)
    {
        BridgeProtocol
            .TryDeserializePlayerSocialQueryRequest(Envelope("player_social_query_request", payload), out _, out string reason)
            .Should()
            .BeFalse();
        reason.Should().Be("invalid_player_social_query_request");
    }

    [Fact]
    public void AnAnsweredResultWritesEveryMemberTheHostValidates()
    {
        BridgePlayerSocialQueryResult answer = new(
            "answered",
            null,
            7,
            new[]
            {
                new BridgePlayerSocialAnswer(
                    "Mika",
                    "Farm",
                    "none",
                    new[] { new BridgePlayerNpcRelationship("Penny", false, "not_recorded", 0, false, 0, 0) },
                    0),
            });
        string json = JsonSerializer.Serialize(answer, BridgeProtocol.JsonOptions);
        using JsonDocument parsed = JsonDocument.Parse(json);
        string[] keys = parsed.RootElement.EnumerateObject().Select(property => property.Name).ToArray();
        keys.Should().BeEquivalentTo("status", "detail", "revision", "players");
        parsed.RootElement.GetProperty("detail").ValueKind.Should().Be(JsonValueKind.Null, "`detail: null` is a written member, not an omission");
        // And one nested row, so a member dropped one level down is caught here rather than on the first live call.
        parsed.RootElement.GetProperty("players")[0]
            .EnumerateObject()
            .Select(property => property.Name)
            .Should()
            .BeEquivalentTo("playerName", "location", "spouse", "relationships", "omitted");
        parsed.RootElement.GetProperty("players")[0].GetProperty("relationships")[0]
            .EnumerateObject()
            .Select(property => property.Name)
            .Should()
            .BeEquivalentTo(
                "npcName",
                "hasRecord",
                "friendshipStatus",
                "friendshipPoints",
                "talkedToToday",
                "giftsToday",
                "giftsThisWeek");
    }
}
