using System.Security.Cryptography;
using System.Text.Json;

namespace GameBuddy.Desktop;

/// <summary>
/// Steps back one generation, using the pointer the installer left beside <c>current.json</c>.
///
/// The installer keeps the generation that was current before an upgrade and writes <c>rollback.json</c> holding that
/// generation's pointer. This is the other half of that: it validates the stored pointer exactly as a launch would -
/// schema, shape, generation directory, admission digest - and only then swaps the two files, so a rollback is a
/// selection the next launch will accept rather than a claim this code makes about one.
///
/// The swap, not a copy: after stepping back the pointer being replaced becomes the rollback target, so a player whose
/// new release turns out to be fine can step forward again. Both directions are bounded by the installer keeping exactly
/// two generations.
/// </summary>
internal static class InstalledGenerationRollback
{
    internal enum Result
    {
        /// <summary>The previous generation is now the selected one.</summary>
        Restored,
        /// <summary>Nothing was installed before this one, so there is nothing to step back to.</summary>
        NothingToRollBack,
        /// <summary>The stored pointer names a generation that is no longer present, or is not an ordinary pointer file.</summary>
        TargetUnavailable,
        /// <summary>A pointer file exists but could not be read; nothing was swapped.</summary>
        Unreadable,
        /// <summary>The selected pointer is held by a running instance; the swap is refused rather than raced.</summary>
        PointerBusy,
    }

    internal const string RollbackPointerFileName = "rollback.json";

    internal static Result Restore(string programRoot)
    {
        try
        {
            var canonicalRoot = InstalledGenerationPaths.CanonicalDirectory(programRoot);

            var rollbackCandidate = Path.Combine(canonicalRoot, RollbackPointerFileName);
            FileAttributes rollbackAttributes;
            try
            {
                rollbackAttributes = File.GetAttributes(rollbackCandidate);
            }
            catch (FileNotFoundException) { return Result.NothingToRollBack; }
            catch (DirectoryNotFoundException) { return Result.NothingToRollBack; }
            catch (IOException) { return Result.Unreadable; }
            catch (UnauthorizedAccessException) { return Result.Unreadable; }

            if ((rollbackAttributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                return Result.TargetUnavailable;

            var rollbackPath = InstalledGenerationPaths.ChildFile(canonicalRoot, RollbackPointerFileName);

            byte[] rollbackBytes;
            try
            {
                rollbackBytes = File.ReadAllBytes(rollbackPath);
            }
            catch (FileNotFoundException) { return Result.NothingToRollBack; }
            catch (DirectoryNotFoundException) { return Result.NothingToRollBack; }
            catch (IOException) { return Result.Unreadable; }
            catch (UnauthorizedAccessException) { return Result.Unreadable; }

            if (!SelectsAnInstalledGeneration(canonicalRoot, rollbackBytes)) return Result.TargetUnavailable;

            var currentPath = InstalledGenerationPaths.ChildFile(canonicalRoot, "current.json");

            byte[] currentBytes;
            try
            {
                currentBytes = File.ReadAllBytes(currentPath);
            }
            catch (FileNotFoundException) { return Result.TargetUnavailable; }
            catch (DirectoryNotFoundException) { return Result.TargetUnavailable; }
            catch (IOException) { return Result.Unreadable; }
            catch (UnauthorizedAccessException) { return Result.Unreadable; }

            if (!CanReplace(currentPath) || !CanReplace(rollbackPath)) return Result.PointerBusy;

            try
            {
                WriteThroughTemporary(currentPath, rollbackBytes);
                WriteThroughTemporary(rollbackPath, currentBytes);
                return Result.Restored;
            }
            catch (IOException) { return Result.PointerBusy; }
            catch (UnauthorizedAccessException) { return Result.PointerBusy; }
        }
        catch (HostLaunchUnavailableException) { return Result.TargetUnavailable; }
        catch (IOException) { return Result.Unreadable; }
        catch (UnauthorizedAccessException) { return Result.Unreadable; }
    }

    /// <summary>
    /// Whether this pointer would actually start: the same facts a launch checks, checked here so a rollback cannot
    /// select a generation the next launch refuses.
    /// </summary>
    private static bool SelectsAnInstalledGeneration(string programRoot, byte[] pointer)
    {
        try
        {
            using var document = JsonDocument.Parse(pointer);
            var root = document.RootElement;
            // As in `InstalledGenerationSelection`: the declaration is host/scripts/host-generation-pointer.keys.json, and
            // this copy is compared with it by tools/desktop-composition-launch.test.mjs because the launcher reads a
            // generation on the player's machine and cannot read a repository declaration at runtime.
            if (!InstalledGenerationPaths.ExactProperties(root, "schema", "generation", "inventoryDigest", "runtimeAdmissionSha256"))
                return false;
            if (root.GetProperty("schema").GetString() != "gamebuddy-host-production-current/v2") return false;
            var generation = root.GetProperty("generation").GetString();
            if (!InstalledGenerationPaths.ValidGeneration(generation)) return false;
            if (!InstalledGenerationPaths.ValidDigest(root.GetProperty("inventoryDigest").GetString())) return false;
            var expectedAdmission = root.GetProperty("runtimeAdmissionSha256").GetString();
            if (!InstalledGenerationPaths.ValidDigest(expectedAdmission)) return false;

            var generationRoot = InstalledGenerationPaths.ChildDirectory(
                InstalledGenerationPaths.ChildDirectory(programRoot, "generations"), generation!);
            var admissionPath = InstalledGenerationPaths.ChildFile(generationRoot, "host-runtime-admission.json");
            var digest = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(admissionPath))).ToLowerInvariant();
            return string.Equals(digest, expectedAdmission, StringComparison.Ordinal);
        }
        catch (JsonException) { return false; }
        catch (KeyNotFoundException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (HostLaunchUnavailableException) { return false; }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    private static bool CanReplace(string path)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            return true;
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    /// <summary>
    /// Writes beside the target and renames over it, so a pointer is never observed half-written.
    ///
    /// `File.Move(..., overwrite: true)` is the rename; a temporary in the same directory keeps it on one volume, which
    /// is what makes the rename atomic.
    /// </summary>
    private static void WriteThroughTemporary(string destination, byte[] content)
    {
        var temporary = Path.Combine(
            Path.GetDirectoryName(destination)!,
            $".{Path.GetFileName(destination)}.{Guid.NewGuid():n}.tmp");
        try
        {
            File.WriteAllBytes(temporary, content);
            File.Move(temporary, destination, overwrite: true);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }
}
