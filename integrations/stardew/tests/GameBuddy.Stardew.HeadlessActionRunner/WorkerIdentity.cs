using System.Reflection;
using System.Security.Cryptography;
using GameBuddy.Stardew.Core.Protocol;
using GameBuddy.Stardew.Core.Policy;

namespace GameBuddy.Stardew.HeadlessActionRunner;

internal sealed record WorkerIdentity(
    int ProtocolVersion,
    string WorkerBuildHash,
    string ModDllIdentity,
    long ActionSurfaceRevision,
    string WorkerAssembly,
    int ProcessId)
{
    internal static WorkerIdentity Compute()
    {
        Assembly workerAssembly = Assembly.GetExecutingAssembly();
        Assembly modAssembly = typeof(ModEntry).Assembly;
        return new WorkerIdentity(
            BridgeProtocol.Version,
            HashFile(workerAssembly.Location),
            HashFile(modAssembly.Location),
            FarmhandActionSurfacePublication.CatalogRevision,
            workerAssembly.GetName().Name ?? "unknown",
            Environment.ProcessId);
    }

    private static string HashFile(string path)
    {
        using FileStream stream = File.OpenRead(path);
        using SHA256 sha = SHA256.Create();
        return Convert.ToHexString(sha.ComputeHash(stream)).ToLowerInvariant();
    }
}
