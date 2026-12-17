using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Globalization;
using System.IO.Pipes;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Netcode;
using GameBuddy.Stardew.Core.BodyPrograms;
using GameBuddy.Stardew.Core.Models;
using GameBuddy.Stardew.Core.Policy;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Routing;
using GameBuddy.Stardew.Integration.Tests;
using Microsoft.Xna.Framework;
using StardewValley;
using static GameBuddy.Stardew.Integration.Tests.TargetFamilyCompletenessTests;

namespace GameBuddy.Stardew.HeadlessActionRunner;

internal sealed class HeadlessWorkerSession : IDisposable
{
    private static readonly GameTime Frame = new(TimeSpan.Zero, TimeSpan.FromMilliseconds(HeadlessScenario.DeterministicFrameMilliseconds));

    private readonly Action<string> writeEvent;
    private readonly List<LocalExecutionReceipt> pendingReceipts = new();
    private readonly ConcurrentQueue<string> pipeOutboundFrames = new();
    private ActionRunnerHarness? harness;
    private LocalPipeBridge? pipeBridge;
    private NamedPipeClientStream? pipeClient;
    private StreamWriter? pipeWriter;
    private CancellationTokenSource? pipeCancellation;
    private BridgeSession? session;
    private ExecutionManager? manager;
    private OpenBodyProgramJournalAuthority? authority;
    private FarmhandBodyProgramController? controller;
    private BridgeScope? scope;
    private FarmhandCapabilityPublication? publication;
    private long generation;
    private int frameCount;
    private string scenarioId = string.Empty;

    internal HeadlessWorkerSession(Action<string> writeEvent)
    {
        this.writeEvent = writeEvent;
    }

    internal int FrameCount => this.frameCount;

    internal int Revision => (int)(this.manager?.Revision ?? 0);

    internal object ProcessMetrics()
    {
        using System.Diagnostics.Process process = System.Diagnostics.Process.GetCurrentProcess();
        return new
        {
            managedBytes = GC.GetTotalMemory(forceFullCollection: false),
            workingSetBytes = process.WorkingSet64,
            privateBytes = process.PrivateMemorySize64,
            handleCount = process.HandleCount,
            frameCount = this.frameCount,
            revision = this.Revision,
        };
    }

    internal bool Initialize(JsonElement payload, out string reasonCode, out object data)
    {
        reasonCode = "invalid_initialize";
        data = new { };
        if (payload.ValueKind != JsonValueKind.Object
            || !payload.TryGetProperty("scenario", out JsonElement scenarioElement)
            || !HeadlessScenario.TryParse(scenarioElement, out HeadlessScenario? scenario, out reasonCode)
            || scenario is null)
        {
            return false;
        }

        this.scenarioId = scenario.ScenarioId;
        this.harness = ActionRunnerHarness.Create(withContent: scenario.FixtureTemplate == "farm_content");
        ActionRunnerHarness.EnsureHeadlessPresentationGlobals();
        if (!HeadlessScenarioApplier.Apply(this.harness, scenario, out IReadOnlyList<ArrangeRecord> applied, out reasonCode))
        {
            this.harness.Dispose();
            this.harness = null;
            return false;
        }

        TargetFamilyWorld world = this.harness.World;
        EnsureFarmLocation();
        string actorId = world.Actor.UniqueMultiplayerID.ToString(CultureInfo.InvariantCulture);
        var convertedScope = new BridgeScope("stardew", "save_headless", "world_headless", actorId, "companion_headless");
        if (!convertedScope.IsValid)
        {
            reasonCode = "invalid_scope";
            return false;
        }
        this.scope = convertedScope;

        IReadOnlySet<string> enabled = new HashSet<string>(scenario.EnabledActionIds, StringComparer.Ordinal);
        this.publication = FarmhandCapabilityPublication.Initial(enabled);
        var executionJournal = new FarmhandExecutionJournal(new InMemoryExecutionPersistence());
        this.manager = new ExecutionManager(
            new DummyMonitor(),
            () => this.publication!,
            receiptPublished: this.CaptureReceipt,
            executionJournal: executionJournal,
            executionScope: this.scope);
        FarmhandActionRouter router = ModEntry.CreateFarmhandActionRouter(this.manager);

        this.StartPipeLoopback();

        FarmhandBodyProgramCatalogProjectionResult catalogProjection = FarmhandBodyProgramCatalogProjection.Create();
        if (!catalogProjection.IsPublished || catalogProjection.Catalog is null)
        {
            reasonCode = "body_program_catalog_blocked";
            return false;
        }
        this.authority = OpenBodyProgramJournalAuthority.Open(
            new InMemoryBodyProgramJournalStore(),
            catalogProjection.Catalog,
            this.scope,
            () => new BodyProgramPolicyIdentity(this.publication!.PolicyIdentity.Value, this.publication.CapabilityRevision),
            () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        if (this.authority.OpenStatus is BodyProgramJournalOpenStatus.Corrupt
            or BodyProgramJournalOpenStatus.PersistenceReadFailed
            or BodyProgramJournalOpenStatus.PersistenceWriteFailed)
        {
            reasonCode = "body_program_journal_unavailable";
            return false;
        }

        this.session = new BridgeSession(
            this.manager,
            router,
            this.scope,
            "headless_worker_bridge_token_0123456789",
            () => this.publication!,
            presentationLocale: () => "en-US",
            pipeBridge: this.pipeBridge,
            bodyProgramAuthority: this.authority);
        var executor = new RouteReenteringBodyProgramExecutor(router, this.manager);
        this.controller = new FarmhandBodyProgramController(this.authority, this.session, executor)
        {
            HoldOf = static actionId => BodyProgramDispatchGate.HoldOf(
                actionId,
                cutsceneUp: Game1.eventUp,
                modal: WorldModel.MountedModal(Game1.activeClickableMenu, Game1.dialogueUp),
                actorCanMove: Game1.player is { CanMove: true }),
            MaxCadenceDeferrals = WorldModel.TransientRetryWindowTicks,
        };

        reasonCode = "accepted";
        data = new
        {
            scenarioId = this.scenarioId,
            scope = this.scope,
            arrange = applied,
            catalogRevision = this.publication!.CapabilityRevision,
            token = "headless_worker_bridge_token_0123456789",
            generation = this.generation,
            policyIdentity = this.publication.PolicyIdentity.Value,
        };
        return true;
    }

    internal bool HandleHello(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeInbound(frameJson, "hello", out BridgeEnvelope<BridgeHello>? envelope, out reasonCode, "token")
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryAuthenticate(this.generation, envelope, out BridgeEnvelope<BridgeHelloAck>? ack, out reasonCode)
            || ack is null)
        {
            return false;
        }
        return TrySerialize(ack, out frameReply, out reasonCode);
    }

    internal bool HandleObserve(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeInboundOptional(frameJson, "observe_request", out BridgeEnvelope<BridgeObserveRequest>? envelope, out reasonCode, "light", "asker", "knownSpatialRevision")
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryObserve(this.generation, envelope, out BridgeEnvelope<BridgeSnapshot>? snapshot, out BridgeEnvelope<BridgeSnapshotDelta>? delta, out reasonCode))
            return false;
        if (snapshot is not null)
            return TrySerialize(snapshot, out frameReply, out reasonCode);
        if (delta is not null)
            return TrySerialize(delta, out frameReply, out reasonCode);
        reasonCode = "unexpected_observe_reply";
        return false;
    }

    internal bool HandleExecute(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeExecutionRequest(frameJson, out BridgeEnvelope<BridgeExecutionRequest>? envelope, out reasonCode)
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryExecute(this.generation, envelope, out BridgeEnvelope<BridgeReceipt>? receipt, out reasonCode)
            || receipt is null)
        {
            return false;
        }
        return TrySerialize(receipt, out frameReply, out reasonCode);
    }

    internal bool HandleProgramSubmit(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeBodyProgramSubmitRequest(frameJson, out BridgeEnvelope<ActionProgramCandidate>? envelope, out reasonCode)
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryProgramSubmit(this.generation, envelope, out BridgeEnvelope<BridgeBodyProgramSubmitResult>? response, out reasonCode)
            || response is null)
        {
            return false;
        }
        return TrySerialize(response, out frameReply, out reasonCode);
    }

    internal bool HandleProgramStatus(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeBodyProgramStatusRequest(frameJson, out BridgeEnvelope<BridgeBodyProgramStatusRequest>? envelope, out reasonCode)
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryProgramStatus(this.generation, envelope, out BridgeEnvelope<BridgeBodyProgramStatusResult>? response, out reasonCode)
            || response is null)
        {
            return false;
        }
        return TrySerialize(response, out frameReply, out reasonCode);
    }

    internal bool HandleProgramEvents(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeBodyProgramEventsRequest(frameJson, out BridgeEnvelope<BridgeBodyProgramEventsRequest>? envelope, out reasonCode)
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryProgramEvents(this.generation, envelope, out BridgeEnvelope<BridgeBodyProgramEventsResult>? response, out reasonCode)
            || response is null)
        {
            return false;
        }
        return TrySerialize(response, out frameReply, out reasonCode);
    }

    internal bool HandleReceiptQuery(string frameJson, out string reasonCode, out string? frameReply)
    {
        frameReply = null;
        reasonCode = "session_not_initialized";
        if (this.session is null)
            return false;
        if (!BridgeProtocol.TryDeserializeExecutionReceiptQuery(frameJson, out BridgeEnvelope<BridgeExecutionReceiptQuery>? envelope, out reasonCode)
            || envelope is null)
        {
            return false;
        }
        if (!this.session.TryQueryExecutionReceipt(this.generation, envelope, out BridgeEnvelope<BridgeReceipt>? response, out reasonCode)
            || response is null)
        {
            return false;
        }
        return TrySerialize(response, out frameReply, out reasonCode);
    }

    internal bool HandleAdmissionResult(string frameJson, long deadlineMs, out string reasonCode)
    {
        reasonCode = "session_not_initialized";
        if (this.session is null || this.pipeWriter is null || this.pipeBridge is null)
            return false;
        try
        {
            this.WritePipeFrame(frameJson);
        }
        catch (IOException)
        {
            reasonCode = "bridge_pipe_write_failed";
            return false;
        }

        long waitDeadline = Math.Min(deadlineMs, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 2_000);
        while (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() <= waitDeadline)
        {
            if (this.DrainOnePipeInbound(out string? depositReason, out bool handled))
            {
                reasonCode = depositReason ?? "accepted";
                return handled;
            }
            Thread.Sleep(1);
        }
        reasonCode = "bridge_inbound_timeout";
        return false;
    }

    internal bool Tick(int count, out string reasonCode, out object data)
    {
        reasonCode = "session_not_initialized";
        data = new { };
        if (this.controller is null || this.manager is null)
            return false;
        for (int index = 0; index < count; index++)
            this.TickOnce();
        this.FlushEvents();
        reasonCode = "accepted";
        data = new
        {
            frames = count,
            totalFrames = this.frameCount,
            revision = this.Revision,
            activeMenuType = Game1.activeClickableMenu?.GetType().Name ?? "none",
            dialogueUp = Game1.dialogueUp,
            eventUp = Game1.eventUp,
            lastFrameOrder = this.harness?.LastEngineFrameOrder ?? Array.Empty<string>(),
        };
        return true;
    }

    internal void FlushEvents()
    {
        this.FlushPipeOutboundEvents();
        this.FlushReceiptEvents();
        this.FlushHeldExecutionResponses();
    }

    private void TickOnce()
    {
        this.harness!.TickEngineFrame(this.manager!, () =>
        {
            this.DrainPipeInbound();
            this.controller!.Update();
            this.DrainPipeInbound();
        });
        this.frameCount++;
        this.FlushHeldExecutionResponses();
    }

    private void FlushHeldExecutionResponses()
    {
        if (this.session is null) return;
        while (this.session.TryDequeueHeldExecutionResponse(out long outboundGeneration, out string json))
        {
            this.writeEvent(WorkerFrames.SerializeEvent("bridge_frame", json, new { generation = outboundGeneration, kind = "held_execution_response" }));
        }
    }

    private void FlushPipeOutboundEvents()
    {
        while (this.pipeOutboundFrames.TryDequeue(out string? frame))
        {
            string kind = FrameTypeOf(frame);
            this.writeEvent(WorkerFrames.SerializeEvent("bridge_frame", frame, new { generation = this.generation, kind }));
        }
    }

    private void FlushReceiptEvents()
    {
        if (this.session is null) return;
        foreach (LocalExecutionReceipt receipt in this.pendingReceipts)
        {
            if (this.session.TryCreateReceiptEvent(this.generation, receipt, out string json))
                this.writeEvent(WorkerFrames.SerializeEvent("execution_receipt", json));
            else
                this.writeEvent(WorkerFrames.SerializeEvent("execution_receipt_unavailable", data: new { requestId = receipt.RequestId, reasonCode = receipt.ReasonCode }));
        }
        this.pendingReceipts.Clear();
    }

    private void CaptureReceipt(LocalExecutionReceipt receipt)
    {
        this.pendingReceipts.Add(receipt);
    }

    private static void EnsureFarmLocation()
    {
        if (Game1.getLocationFromName("Farm") is Farm) return;
        var farm = new Farm();
        typeof(GameLocation)
            .GetField("name", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!
            .SetValue(farm, new NetString("Farm"));
        Game1.game1!._locations.Add(farm);
    }

    private void StartPipeLoopback()
    {
        string pipeName = "gamebuddy_headless_" + Guid.NewGuid().ToString("N");
        this.pipeBridge = new LocalPipeBridge(pipeName);
        this.pipeClient = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
        this.pipeClient.Connect(5_000);
        long deadline = Environment.TickCount64 + 5_000;
        while (this.pipeBridge.CurrentGeneration == 0 && Environment.TickCount64 < deadline)
            Thread.Sleep(5);
        this.generation = this.pipeBridge.CurrentGeneration;
        if (this.generation == 0)
            throw new InvalidOperationException("headless_bridge_generation_unavailable");
        this.pipeWriter = new StreamWriter(this.pipeClient, new UTF8Encoding(false), 8_192, leaveOpen: true) { AutoFlush = true };
        this.pipeCancellation = new CancellationTokenSource();
        _ = Task.Run(() => this.ReadPipeLoopbackAsync(this.pipeClient, this.pipeCancellation.Token));
    }

    private async Task ReadPipeLoopbackAsync(Stream stream, CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                string? frame = await ReadPipeFrameAsync(stream, cancellationToken).ConfigureAwait(false);
                if (frame is null) return;
                this.pipeOutboundFrames.Enqueue(frame);
            }
        }
        catch (Exception exception) when (exception is IOException or OperationCanceledException or EndOfStreamException)
        {
        }
    }

    private void WritePipeFrame(string json)
    {
        byte[] payload = Encoding.UTF8.GetBytes(json);
        byte[] prefix = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(prefix, payload.Length);
        this.pipeClient!.Write(prefix, 0, prefix.Length);
        this.pipeClient.Write(payload, 0, payload.Length);
        this.pipeClient.Flush();
    }

    private void DrainPipeInbound()
    {
        while (this.DrainOnePipeInbound(out _, out _))
        {
        }
    }

    private bool DrainOnePipeInbound(out string? reasonCode, out bool handled)
    {
        reasonCode = null;
        handled = false;
        if (this.pipeBridge is null || this.session is null) return false;
        if (!this.pipeBridge.TryDequeueInbound(out PipeInbound inbound))
            return false;
        string kind = FrameTypeOf(inbound.Json);
        if (kind == "body_node_admission_result")
        {
            if (!BridgeProtocol.TryDeserializeBodyNodeAdmissionResult(inbound.Json, out BridgeEnvelope<BodyNodeAdmissionResult>? envelope, out string parseReason)
                || envelope is null)
            {
                reasonCode = parseReason;
                return true;
            }
            handled = this.session.TryDepositBodyNodeAdmissionResult(inbound.Generation, envelope, out string depositReason);
            reasonCode = depositReason;
            return true;
        }
        reasonCode = "unexpected_bridge_inbound:" + kind;
        return true;
    }

    private static string FrameTypeOf(string json)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("type", out JsonElement type) && type.ValueKind == JsonValueKind.String
                ? type.GetString() ?? "unknown"
                : "unknown";
        }
        catch (JsonException)
        {
            return "invalid_json";
        }
    }

    private static bool TrySerialize<T>(T value, out string? json, out string reasonCode)
    {
        json = null;
        if (!BridgeProtocol.TrySerialize(value, out string serialized, out reasonCode))
            return false;
        json = serialized;
        return true;
    }

    private static async Task<string?> ReadPipeFrameAsync(Stream stream, CancellationToken cancellationToken)
    {
        byte[] lengthBuffer = new byte[4];
        if (!await ReadExactlyAsync(stream, lengthBuffer, cancellationToken).ConfigureAwait(false))
            return null;
        int length = BinaryPrimitives.ReadInt32LittleEndian(lengthBuffer);
        if (length is <= 0 or > BridgeProtocol.MaximumMessageBytes)
            throw new IOException("bridge_frame_length_invalid");
        byte[] payload = new byte[length];
        if (!await ReadExactlyAsync(stream, payload, cancellationToken).ConfigureAwait(false))
            return null;
        return Encoding.UTF8.GetString(payload);
    }

    private static async Task<bool> ReadExactlyAsync(Stream stream, byte[] buffer, CancellationToken cancellationToken)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int read = await stream.ReadAsync(buffer.AsMemory(offset, buffer.Length - offset), cancellationToken).ConfigureAwait(false);
            if (read == 0) return false;
            offset += read;
        }
        return true;
    }

    public void Dispose()
    {
        try { this.pipeCancellation?.Cancel(); } catch (ObjectDisposedException) { }
        this.pipeCancellation?.Dispose();
        try { this.pipeWriter?.Dispose(); } catch (IOException) { }
        try { this.pipeClient?.Dispose(); } catch (IOException) { }
        this.pipeBridge?.Dispose();
        this.authority?.Close();
        this.harness?.Dispose();
    }

    private sealed class InMemoryExecutionPersistence : IModGlobalDataPersistence
    {
        private FarmhandExecutionJournalState? state;

        public FarmhandExecutionJournalState? Read(string key) => this.state;

        public bool TryWrite(string key, FarmhandExecutionJournalState state)
        {
            this.state = state;
            return true;
        }
    }

    private sealed class InMemoryBodyProgramJournalStore : IBodyProgramJournalStore
    {
        private string? encoded;

        public BodyProgramJournalReadResult Read() => this.encoded is null
            ? new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Empty, null)
            : new BodyProgramJournalReadResult(BodyProgramJournalReadStatus.Present, this.encoded);

        public bool TryWrite(string encodedState, string? replacedSiblingFileName = null)
        {
            this.encoded = encodedState;
            return true;
        }
    }
}
