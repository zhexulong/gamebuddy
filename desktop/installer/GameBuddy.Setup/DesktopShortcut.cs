using System.Runtime.InteropServices;
using System.Text;

namespace GameBuddy.Setup;

/// <summary>
/// The player's desktop entry: one <c>.lnk</c> pointing at the installed launcher.
///
/// The installer is the only party that knows where the program root is and that it has
/// just finished installing, so it is the only party that can create this. It writes a
/// standard Windows shortcut through the platform's own shell link object (the same COM object
/// Explorer uses) rather than reimplementing a shell link: the format is undocumented and
/// a hand-built one shows up as a broken icon. It reaches that object by its class id, not
/// through Windows Script Host's <c>WScript.Shell</c> wrapper, because a headless or hardened
/// Windows runner may not have the optional scripting host installed.
///
/// It is a convenience, never a precondition: a desktop folder that cannot be written (a
/// redirected profile, a policy-locked desktop) leaves the product installed and startable
/// from the Start menu entry the uninstaller registration already provides, so a failure
/// here is reported as one bounded code and does not fail the install.
/// </summary>
internal static class DesktopShortcut
{
    internal const string FileName = "星露谷AI伴侣.lnk";

    private static readonly Guid ShellLinkClassId = new("00021401-0000-0000-C000-000000000046");

    /// <summary>
    /// Creates (or replaces) the desktop shortcut for <paramref name="targetExecutable"/>.
    /// Returns false when the platform has no desktop shell to write to; a refusal here is
    /// never an install failure.
    /// </summary>
    internal static bool TryCreate(string desktopDirectory, string targetExecutable, string workingDirectory)
    {
        object? instance = null;
        try
        {
            if (string.IsNullOrWhiteSpace(desktopDirectory) || !Directory.Exists(desktopDirectory)) return false;
            if (!File.Exists(targetExecutable)) return false;
            instance = CreateShellLink();
            if (instance is not IShellLinkW link || instance is not IPersistFile file) return false;
            var shortcutPath = Path.Combine(desktopDirectory, FileName);
            link.SetPath(targetExecutable);
            link.SetWorkingDirectory(workingDirectory);
            link.SetDescription("星露谷AI伴侣");
            link.SetIconLocation(targetExecutable, 0);
            file.Save(shortcutPath, true);
            return File.Exists(shortcutPath);
        }
        catch (Exception exception) when (
            exception is COMException
                or InvalidCastException
                or IOException
                or UnauthorizedAccessException
                or System.ComponentModel.Win32Exception)
        {
            return false;
        }
        finally
        {
            Release(instance);
        }
    }

    /// <summary>
    /// Reads back the target path of a shortcut this installer wrote. It exists for the test
    /// that proves the link points where it should: the shell object writes an undocumented
    /// format, so the only honest way to check it is to ask the same object to read it.
    /// </summary>
    internal static string? ReadTargetForTesting(string shortcutPath)
    {
        object? instance = null;
        try
        {
            if (!File.Exists(shortcutPath)) return null;
            instance = CreateShellLink();
            if (instance is not IShellLinkW link || instance is not IPersistFile file) return null;
            file.Load(shortcutPath, 0);
            var target = new StringBuilder(32_768);
            link.GetPath(target, target.Capacity, IntPtr.Zero, 0);
            return target.ToString();
        }
        catch (Exception exception) when (
            exception is COMException
                or InvalidCastException
                or IOException
                or UnauthorizedAccessException
                or System.ComponentModel.Win32Exception)
        {
            return null;
        }
        finally
        {
            Release(instance);
        }
    }

    /// <summary>
    /// Removes the shortcut this installer created. Only the exact file name is touched, and
    /// a shortcut the player deleted themselves is not an error.
    /// </summary>
    internal static void Remove(string desktopDirectory)
    {
        if (string.IsNullOrWhiteSpace(desktopDirectory)) return;
        try
        {
            var path = Path.Combine(desktopDirectory, FileName);
            if (File.Exists(path)) File.Delete(path);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // The uninstaller reports one bounded code for the roots it owns; a shortcut left
            // behind in a locked desktop folder is not a reason to fail that whole operation.
        }
    }

    private static object? CreateShellLink()
    {
        var type = Type.GetTypeFromCLSID(ShellLinkClassId);
        return type is null ? null : Activator.CreateInstance(type);
    }

    private static void Release(object? instance)
    {
        if (instance is not null && Marshal.IsComObject(instance)) Marshal.FinalReleaseComObject(instance);
    }

    [ComImport]
    [Guid("000214F9-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out ushort pwHotkey);
        void SetHotkey(ushort wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport]
    [Guid("0000010B-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig]
        int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }
}
