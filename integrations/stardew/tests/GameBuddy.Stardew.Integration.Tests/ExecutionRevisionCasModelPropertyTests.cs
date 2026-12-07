using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using FluentAssertions;
using FsCheck;
using FsCheck.Xunit;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using Netcode;
using StardewValley;

namespace GameBuddy.Stardew.Integration.Tests;

/// <summary>
/// THE REVISION IS A COMPARE-AND-SET: A STALE WRITE IS REFUSED AND THE RECORD DOES NOT MOVE.
///
/// <para>
/// <c>ExpectedRevision</c> is the caller's reading of the ledger (<c>ExecutionManager.Revision</c>), and
/// <see cref="BridgeSession.TryExecute"/> refuses any world-changing request whose reading is not the current one
/// (<c>stale_snapshot</c>) because a mutation dispatched against a reading that has moved can write the WRONG THING — a
/// tile another action planted, a machine another execution filled.
/// </para>
///
/// <para>
/// THE PROPERTY IS THE CAS ITSELF, over generated offsets in both directions and against the real session, the real
/// router and the real ledger: a mismatched reading never reaches a handler, never stores a receipt, never binds an
/// execution and never advances the revision; the same request carrying the CURRENT reading is not refused for its
/// reading; and once an accepted dispatch moves the revision, the reading that was current a moment ago is refused —
/// which is the whole point of a compare-and-set rather than a version echo.
/// </para>
/// </summary>
public sealed class ExecutionRevisionCasModelPropertyTests
{
    private const long ActorId = 4001L;

    /// <summary>The one top-level gate this test pins: the refusal a moved reading earns.</summary>
    private const string StaleSnapshot = "stale_snapshot";

    /// <summary>The side-effect-free execution whose request a headless process can dispatch for real.</summary>
    private const string Gesture = "express_emote";

    [Property(MaxTest = 30)]
    public Property StaleReadings_AreRefused_AndLeaveTheLedgerUntouched(int[] offsets)
    {
        SessionProbe probe = new();
        long baseline = probe.Revision;
        IReadOnlyList<string> worldChanging = WorldChangingActionsWithoutArguments();
        if (worldChanging.Count == 0)
        {
            return false.ToProperty().Label("the catalogue declares no argument-free world-changing execution to drive");
        }

        for (int step = 0; step < 6; step++)
        {
            // A reading that is NOT the current one, in either direction: the comparison is equality, not ordering.
            int offset = At(offsets, step, step + 1);
            if (offset == 0) offset = 1;
            string actionId = worldChanging[Math.Abs(offset) % worldChanging.Count];
            long staleReading = baseline + offset;
            string requestId = $"cas_stale_{step.ToString(CultureInfo.InvariantCulture)}";

            bool sent = probe.Session.TryExecute(
                1,
                probe.Envelope(probe.Request(requestId, actionId, staleReading)),
                out BridgeEnvelope<BridgeReceipt>? response,
                out string reasonCode);
            string answered = sent ? $"{response?.Payload.State}/{response?.Payload.ReasonCode}" : reasonCode;

            if (sent || response is not null || !string.Equals(reasonCode, StaleSnapshot, StringComparison.Ordinal))
            {
                return false.ToProperty().Label(
                    $"{requestId} (`{actionId}` at reading {staleReading} against {baseline}) answered "
                    + $"`{answered}` where a stale write is refused `{StaleSnapshot}`");
            }

            if (probe.Revision != baseline)
            {
                return false.ToProperty().Label(
                    $"the stale write `{requestId}` moved the ledger from {baseline} to {probe.Revision}");
            }

            if (probe.Executions.TryGetReceipt(requestId, out _))
            {
                return false.ToProperty().Label($"the refused request `{requestId}` still entered the ledger");
            }
        }

        // THE CONTROL, AND THE SET THAT MOVES: the same ledger accepts the request that carries its CURRENT reading, and
        // the revision it then advances is exactly what makes the previous reading stale.
        BridgeReceipt accepted = probe.Dispatch(Gesture, baseline);
        accepted.State.Should().NotBe(StaleSnapshot);
        long advanced = probe.Revision;
        if (advanced == baseline)
        {
            return false.ToProperty().Label(
                $"an accepted `{Gesture}` at reading {baseline} left the ledger there, so no reading could ever become stale");
        }

        string afterTheMove = "cas_after_the_move";
        string movedAction = worldChanging[0];
        bool stillSent = probe.Session.TryExecute(
            1,
            probe.Envelope(probe.Request(afterTheMove, movedAction, baseline)),
            out BridgeEnvelope<BridgeReceipt>? movedResponse,
            out string movedReason);

        string movedAnswered = stillSent ? $"{movedResponse?.Payload.State}/{movedResponse?.Payload.ReasonCode}" : movedReason;
        return (!stillSent && movedResponse is null && string.Equals(movedReason, StaleSnapshot, StringComparison.Ordinal)
                && probe.Revision == advanced)
            .ToProperty()
            .Label(
                $"`{movedAction}` at the reading {baseline} that was current before an accepted dispatch answered "
                + $"`{movedAnswered}` with the ledger at {probe.Revision} where the CAS refuses `{StaleSnapshot}` and leaves it at {advanced}");
    }

    /// <summary>One generated offset, or the step's own when the generator produced no values at all.</summary>
    private static int At(int[] values, int index, int fallback) => values.Length == 0 ? fallback : values[index % values.Length];

    /// <summary>
    /// The world-changing executions a probe can shape without a world: no declared argument, so the request is
    /// structurally valid before the revision gate reads it.
    /// </summary>
    private static IReadOnlyList<string> WorldChangingActionsWithoutArguments() =>
        FarmhandActionCatalog.Registrations
            .Where(row => row.Kind == FarmhandOperationKind.Execution)
            .Where(row => FarmhandActionCatalog.ChangesTheWorld(row.ActionId))
            .Where(row => row.Descriptor is { Arguments.Count: 0 })
            .Select(row => row.ActionId)
            .OrderBy(actionId => actionId, StringComparer.Ordinal)
            .ToArray();

    /// <summary>
    /// A session over the REAL bridge: one authenticated generation, the real journal, and a body whose identity is the
    /// scope's player. Everything the receipt reports is produced by the product; the probe stands in for the engine's
    /// actor only, because a headless process has no game loop to hold one.
    /// </summary>
    private sealed class SessionProbe
    {
        private const string Token = "execution_revision_cas_token_0123456789";

        private readonly Farmer actor;

        internal SessionProbe()
        {
            this.Scope = new BridgeScope("stardew", "save-cas", "world-cas", ActorId.ToString(CultureInfo.InvariantCulture), "companion-cas");
            // THE PUBLISHED SET IS THE POPULATION UNDER TEST, not a convenience: a capability the session does not publish
            // is refused `action_not_available` before the revision gate ever reads the reading.
            var published = new HashSet<string>(WorldChangingActionsWithoutArguments(), StringComparer.Ordinal) { Gesture };
            this.Publication = FarmhandCapabilityPublication.Initial(published);
            this.Executions = new ExecutionManager(new DummyMonitor(), () => this.Publication);
            this.actor = ProbeActor();
            this.Executions.SetTestActorResolver(() => this.actor);
            this.Session = new BridgeSession(this.Executions, ModEntry.CreateFarmhandActionRouter(this.Executions), this.Scope, Token, () => this.Publication);
            this.Session.TryAuthenticate(1, this.Hello(), out _, out string authReason).Should().BeTrue(authReason);
        }

        internal BridgeSession Session { get; }

        internal BridgeScope Scope { get; }

        internal FarmhandCapabilityPublication Publication { get; }

        internal ExecutionManager Executions { get; }

        internal long Revision => this.Executions.Revision;

        internal BridgeExecutionRequest Request(string requestId, string actionId, long expectedRevision) =>
            new(
                requestId,
                "idem_" + requestId,
                actionId,
                ArgsFor(actionId),
                expectedRevision,
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

        internal BridgeEnvelope<BridgeExecutionRequest> Envelope(BridgeExecutionRequest request) => new(
            BridgeProtocol.Version,
            "msg_" + request.RequestId,
            "corr_" + request.RequestId,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            this.Scope,
            "execution_request",
            request);

        /// <summary>One dispatch whose reading is current, answered with the receipt the product minted.</summary>
        internal BridgeReceipt Dispatch(string actionId, long expectedRevision)
        {
            BridgeExecutionRequest request = this.Request($"cas_current_{actionId}_{expectedRevision.ToString(CultureInfo.InvariantCulture)}", actionId, expectedRevision);
            bool dispatched = this.Session.TryExecute(1, this.Envelope(request), out BridgeEnvelope<BridgeReceipt>? response, out string reasonCode);
            dispatched.Should().BeTrue($"`{actionId}` at its own current reading is refused `{reasonCode}`");
            response.Should().NotBeNull();
            return response!.Payload;
        }

        private BridgeEnvelope<BridgeHello> Hello() => new(
            BridgeProtocol.Version,
            "cas_hello",
            "cas_hello",
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            this.Scope,
            "hello",
            new BridgeHello(Token));

        /// <summary>The arguments the action's own descriptor declares, with a legal value per declared name.</summary>
        private static BridgeExecutionArgs ArgsFor(string actionId)
        {
            IReadOnlyList<FarmhandActionArgument> declared = FarmhandActionCatalog.Registrations
                .Single(row => string.Equals(row.ActionId, actionId, StringComparison.Ordinal))
                .Descriptor?.Arguments ?? Array.Empty<FarmhandActionArgument>();
            bool declares(string name) => declared.Any(argument => string.Equals(argument.Name, name, StringComparison.Ordinal));
            return new BridgeExecutionArgs
            {
                Emote = declares("emote") ? FarmhandActionCatalog.EmoteEnum[0] : null,
                Direction = declares("direction") ? FarmhandActionCatalog.DirectionEnum[0] : null,
            };
        }

        /// <summary>
        /// A body complete enough for the shared admission to read: the NetFields <c>WorldModel.ReadFacts</c> and
        /// <c>AdmitExecution</c> dereference, and the sprite an emote is drawn on.
        /// </summary>
        private static Farmer ProbeActor()
        {
            var actor = (ProbeBody)FormatterServices.GetUninitializedObject(typeof(ProbeBody));
            Set(actor, "uniqueMultiplayerID", new NetLong(ActorId));
            Set(actor, "netStamina", new NetFloat(270f));
            Set(actor, "usingTool", new NetBool(value: false));
            Set(actor, "canMove", true);
            ProbeFarmerSprite.Attach(actor);
            return actor;
        }

        private static void Set(Farmer watched, string field, object value)
        {
            FieldInfo declared = typeof(Farmer).GetField(field, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
                ?? throw new InvalidOperationException($"the probe body has no `{field}`, which the admission reads");
            declared.SetValue(watched, value);
        }

        /// <summary>
        /// <c>Farmer.isMoving</c> and <c>Character.faceDirection</c> reach the movement NetFields and the sprite's texture,
        /// which an uninitialised probe leaves null — the same boundary every probe body in this suite stands in for.
        /// </summary>
        private sealed class ProbeBody : Farmer
        {
            private int facing = 2;

            public override bool isMoving() => false;

            public override int FacingDirection { get => this.facing; set => this.facing = value; }

            public override void faceDirection(int direction) => this.facing = direction;
        }
    }
}
