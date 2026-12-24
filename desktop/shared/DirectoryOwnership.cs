using System.Runtime.InteropServices;

namespace GameBuddy.Release;

/// <summary>
/// Creates no directory itself: it makes sure a directory the product just created belongs to the
/// current user. On an elevated token the kernel assigns the default owner of a new object from
/// the token's owner SID, which for an administrator is BUILTIN\Administrators rather than the
/// user. The Host's root-layout check rightly refuses a root not owned by the current user, so a
/// fresh install launched from such a token must set its own owner at creation time.
/// </summary>
internal static class CurrentUserDirectoryOwnership
{
    private const int SeFileObject = 1;
    private const uint OwnerSecurityInformation = 0x00000001;
    private const uint TokenQuery = 0x0008;
    private const int TokenInformationClassUser = 1;

    /// <summary>
    /// Ensures <paramref name="directory"/> is owned by the current user's token SID.
    /// Returns false when the platform refuses the assignment; callers own whether that is fatal.
    /// </summary>
    internal static bool EnsureCurrentUserOwner(string directory)
    {
        if (!OperatingSystem.IsWindows() || string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
        {
            return false;
        }

        nint token = nint.Zero;
        nint information = nint.Zero;
        try
        {
            if (!NativeMethods.OpenProcessToken(NativeMethods.GetCurrentProcess(), TokenQuery, out token) || token == nint.Zero)
            {
                return false;
            }
            EnableAssignedOwnerPrivilege(token);
            NativeMethods.GetTokenInformation(token, TokenInformationClassUser, nint.Zero, 0, out var requiredLength);
            if (requiredLength == 0)
            {
                return false;
            }
            information = Marshal.AllocHGlobal(checked((int)requiredLength));
            if (!NativeMethods.GetTokenInformation(token, TokenInformationClassUser, information, requiredLength, out var actualLength) ||
                actualLength != requiredLength)
            {
                return false;
            }
            var tokenUser = Marshal.PtrToStructure<TokenUser>(information);
            if (tokenUser.UserSid == nint.Zero)
            {
                return false;
            }
            return NativeMethods.SetNamedSecurityInfoW(
                directory,
                SeFileObject,
                OwnerSecurityInformation,
                tokenUser.UserSid,
                nint.Zero,
                nint.Zero,
                nint.Zero) == 0;
        }
        catch (Exception exception) when (exception is ArgumentException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
        {
            return false;
        }
        finally
        {
            if (information != nint.Zero)
            {
                Marshal.FreeHGlobal(information);
            }
            if (token != nint.Zero)
            {
                NativeMethods.CloseHandle(token);
            }
        }
    }

    private static void EnableAssignedOwnerPrivilege(nint token)
    {
        foreach (var privilegeName in new[] { "SeRestorePrivilege", "SeTakeOwnershipPrivilege" })
        {
            if (!NativeMethods.LookupPrivilegeValueW(null, privilegeName, out var luid))
            {
                continue;
            }
            var privileges = new TokenPrivileges
            {
                PrivilegeCount = 1,
                Luid = luid,
                Attributes = SePrivilegeEnabled,
            };
            NativeMethods.AdjustTokenPrivileges(token, false, ref privileges, 0, nint.Zero, nint.Zero);
        }
    }

    private const uint SePrivilegeEnabled = 0x00000002;

    [StructLayout(LayoutKind.Sequential)]
    private struct TokenUser
    {
        public nint UserSid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Luid
    {
        public uint LowPart;
        public int HighPart;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TokenPrivileges
    {
        public uint PrivilegeCount;
        public Luid Luid;
        public uint Attributes;
    }

    private static class NativeMethods
    {
        [DllImport("kernel32.dll")]
        internal static extern nint GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool CloseHandle(nint handle);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool OpenProcessToken(nint processHandle, uint desiredAccess, out nint tokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool GetTokenInformation(
            nint tokenHandle,
            int tokenInformationClass,
            nint tokenInformation,
            uint tokenInformationLength,
            out uint returnLength);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool LookupPrivilegeValueW(string? systemName, string name, out Luid luid);

        [DllImport("advapi32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool AdjustTokenPrivileges(
            nint tokenHandle,
            [MarshalAs(UnmanagedType.Bool)] bool disableAllPrivileges,
            ref TokenPrivileges newState,
            uint bufferLength,
            nint previousState,
            nint returnLength);

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern uint SetNamedSecurityInfoW(
            string objectName,
            int objectType,
            uint securityInformation,
            nint owner,
            nint group,
            nint dacl,
            nint sacl);
    }
}
