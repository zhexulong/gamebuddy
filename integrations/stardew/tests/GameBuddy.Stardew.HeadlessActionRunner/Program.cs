using System.Globalization;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;

namespace GameBuddy.Stardew.HeadlessActionRunner;

internal static class Program
{
    private const string FramePropertyRequired = "invalid_command_envelope";

    private static int Main()
    {
        InstallGameAssemblyProbe();
        CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
        CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.InvariantCulture;
        Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
        Thread.CurrentThread.CurrentUICulture = CultureInfo.InvariantCulture;

        WorkerIdentity identity = WorkerIdentity.Compute();
        WorkerFrames.WriteLine(WorkerFrames.SerializeReady(identity));
        using var session = new HeadlessWorkerSession(line => WorkerFrames.WriteLine(line));
        return RunSession(identity, session);
    }

    private static int RunSession(WorkerIdentity identity, HeadlessWorkerSession session)
    {
        bool initialized = false;
        int exitCode = 0;
        while (true)
        {
            string? line = Console.In.ReadLine();
            if (line is null)
                break;
            if (line.Length == 0)
                continue;
            if (!TryParseLine(line, out WorkerCommand? command))
                continue;

            string mismatch = WorkerFrames.IdentityMismatch(identity, command!);
            if (mismatch.Length > 0)
            {
                WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command!.CommandId, false, mismatch));
                exitCode = 43;
                break;
            }
            if (IsCancelled(command!))
                continue;
            if (IsExpired(command!))
                continue;
            if (command!.Kind == "shutdown")
            {
                WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, true, "accepted", data: new { frames = session.FrameCount }));
                break;
            }
            if (command.Kind == "initialize")
            {
                initialized = HandleInitialize(session, command, initialized);
                continue;
            }
            if (!initialized)
            {
                WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "session_not_initialized"));
                continue;
            }
            string frameJson = FrameJsonOf(command);
            if (frameJson.Length == 0 && RequiresFrame(command.Kind))
            {
                WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "missing_field:payload.frame"));
                continue;
            }
            Dispatch(session, command, frameJson);
        }
        return exitCode;
    }

    private static bool TryParseLine(string line, out WorkerCommand? command)
    {
        if (WorkerFrames.TryParseCommand(line, out command, out string parseReason, out string? echoCommandId) && command is not null)
            return true;
        WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(
            echoCommandId,
            false,
            parseReason == FramePropertyRequired ? "invalid_command_envelope" : parseReason));
        return false;
    }

    private static bool IsCancelled(WorkerCommand command)
    {
        if (!command.Cancel && command.Kind != "cancel")
            return false;
        WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "command_cancelled"));
        return true;
    }

    private static bool IsExpired(WorkerCommand command)
    {
        if (command.Kind == "shutdown" || DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() <= command.DeadlineMs)
            return false;
        WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "command_deadline_expired"));
        return true;
    }

    private static bool HandleInitialize(HeadlessWorkerSession session, WorkerCommand command, bool initialized)
    {
        if (initialized)
        {
            WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "scenario_already_initialized"));
            return true;
        }
        if (command.Payload is null)
        {
            WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, false, "missing_field:payload"));
            return false;
        }
        bool ok = session.Initialize(command.Payload.Value, out string reasonCode, out object data);
        WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, ok, reasonCode, data: data));
        return ok;
    }

    private static void Dispatch(HeadlessWorkerSession session, WorkerCommand command, string frameJson)
    {
        bool handled;
        string resultReason;
        string? replyFrame = null;
        object? resultData = null;
        switch (command.Kind)
        {
            case "hello":
                handled = session.HandleHello(frameJson, out resultReason, out replyFrame);
                break;
            case "observe":
                handled = session.HandleObserve(frameJson, out resultReason, out replyFrame);
                break;
            case "execute":
                handled = session.HandleExecute(frameJson, out resultReason, out replyFrame);
                break;
            case "program_submit":
                handled = session.HandleProgramSubmit(frameJson, out resultReason, out replyFrame);
                break;
            case "program_status":
                handled = session.HandleProgramStatus(frameJson, out resultReason, out replyFrame);
                break;
            case "program_events":
                handled = session.HandleProgramEvents(frameJson, out resultReason, out replyFrame);
                break;
            case "execution_receipt_query":
                handled = session.HandleReceiptQuery(frameJson, out resultReason, out replyFrame);
                break;
            case "admit_result":
                handled = session.HandleAdmissionResult(frameJson, command.DeadlineMs, out resultReason);
                break;
            case "tick":
                handled = session.Tick(TickCountOf(command), out resultReason, out object tickData);
                resultData = tickData;
                break;
            case "metrics":
                handled = true;
                resultReason = "accepted";
                resultData = session.ProcessMetrics();
                break;
            default:
                handled = false;
                resultReason = "unknown_command_kind:" + command.Kind;
                break;
        }
        session.FlushEvents();
        WorkerFrames.WriteLine(WorkerFrames.SerializeResponse(command.CommandId, handled, resultReason, replyFrame, resultData));
    }

    private static void InstallGameAssemblyProbe()
    {
        AssemblyLoadContext.Default.Resolving += ResolveFromBaseDirectory;
        AppDomain.CurrentDomain.AssemblyResolve += (_, args) =>
        {
            string simpleName = new AssemblyName(args.Name).Name ?? string.Empty;
            return LoadFromBaseDirectory(simpleName);
        };
    }

    private static Assembly? ResolveFromBaseDirectory(AssemblyLoadContext context, AssemblyName name) =>
        LoadFromBaseDirectory(name.Name ?? string.Empty);

    private static Assembly? LoadFromBaseDirectory(string simpleName)
    {
        if (string.IsNullOrEmpty(simpleName)) return null;
        string directory = AppContext.BaseDirectory;
        string candidate = Path.Combine(directory, simpleName + ".dll");
        if (!File.Exists(candidate) && string.Equals(simpleName, "StardewValley", StringComparison.Ordinal))
            candidate = Path.Combine(directory, "Stardew Valley.dll");
        return File.Exists(candidate) ? Assembly.LoadFrom(candidate) : null;
    }

    private static bool RequiresFrame(string kind) => kind is
        "hello" or "observe" or "execute" or "program_submit" or "program_status" or "program_events" or "execution_receipt_query" or "admit_result";

    private static string FrameJsonOf(WorkerCommand command)
    {
        if (command.Payload is null || command.Payload.Value.ValueKind != JsonValueKind.Object)
            return string.Empty;
        if (!command.Payload.Value.TryGetProperty("frame", out JsonElement frame))
            return string.Empty;
        if (frame.ValueKind != JsonValueKind.Object)
            return string.Empty;
        return frame.GetRawText();
    }

    private static int TickCountOf(WorkerCommand command)
    {
        if (command.Payload is null || command.Payload.Value.ValueKind != JsonValueKind.Object)
            return 1;
        if (!command.Payload.Value.TryGetProperty("count", out JsonElement count)
            || count.ValueKind != JsonValueKind.Number
            || !count.TryGetInt32(out int parsed)
            || parsed < 1)
        {
            return 1;
        }
        return Math.Min(parsed, 10_000);
    }
}
