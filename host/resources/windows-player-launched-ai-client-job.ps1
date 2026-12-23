[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'windows_required' }

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public sealed class GameBuddySuspendedProcess
{
    public IntPtr ProcessHandle;
    public IntPtr ThreadHandle;
    public int ProcessId;
}

public static class GameBuddyPlayerLaunchedJob
{
    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int infoClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info,
        uint infoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref STARTUPINFO startupInfo,
        out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr threadHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr processHandle, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr processHandle, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint HANDLE_FLAG_INHERIT = 0x00000001;

    public static IntPtr CreateKillOnCloseJob()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new InvalidOperationException("job_create_failed");
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x2000;
        if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
        {
            CloseHandle(job);
            throw new InvalidOperationException("job_limit_failed");
        }
        return job;
    }

    public static GameBuddySuspendedProcess StartSuspended(
        string application,
        string commandLine,
        string cwd,
        string[] environmentEntries)
    {
        return StartSuspendedCore(application, commandLine, cwd, environmentEntries, false);
    }

    public static GameBuddySuspendedProcess StartSuspendedWithStdio(
        string application,
        string commandLine,
        string cwd,
        string[] environmentEntries)
    {
        return StartSuspendedCore(application, commandLine, cwd, environmentEntries, true);
    }

    private static GameBuddySuspendedProcess StartSuspendedCore(
        string application,
        string commandLine,
        string cwd,
        string[] environmentEntries,
        bool inheritStdio)
    {
        var entries = new List<string>(environmentEntries ?? new string[0]);
        entries.Sort(StringComparer.OrdinalIgnoreCase);
        var environment = new StringBuilder();
        foreach (var entry in entries)
        {
            int separator = entry.IndexOf('=');
            if (separator <= 0) throw new InvalidOperationException("launch_env_invalid");
            environment.Append(entry).Append('\0');
        }
        environment.Append('\0');
        byte[] bytes = Encoding.Unicode.GetBytes(environment.ToString());
        IntPtr environmentPointer = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, environmentPointer, bytes.Length);
            var startup = new STARTUPINFO();
            startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            bool inheritHandles = false;
            if (inheritStdio)
            {
                IntPtr input = GetStdHandle(-10);
                IntPtr output = GetStdHandle(-11);
                IntPtr error = GetStdHandle(-12);
                if (input == IntPtr.Zero || output == IntPtr.Zero || error == IntPtr.Zero)
                    throw new InvalidOperationException("stdio_handle_missing");
                if (!SetHandleInformation(input, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) ||
                    !SetHandleInformation(output, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) ||
                    !SetHandleInformation(error, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT))
                    throw new InvalidOperationException("stdio_inherit_failed");
                startup.dwFlags = STARTF_USESTDHANDLES;
                startup.hStdInput = input;
                startup.hStdOutput = output;
                startup.hStdError = error;
                inheritHandles = true;
            }
            var command = new StringBuilder(commandLine);
            PROCESS_INFORMATION information;
            bool created = CreateProcessW(
                application,
                command,
                IntPtr.Zero,
                IntPtr.Zero,
                inheritHandles,
                CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                environmentPointer,
                cwd,
                ref startup,
                out information);
            if (!created) throw new InvalidOperationException("process_start_failed");
            return new GameBuddySuspendedProcess
            {
                ProcessHandle = information.hProcess,
                ThreadHandle = information.hThread,
                ProcessId = (int)information.dwProcessId
            };
        }
        finally
        {
            Marshal.FreeHGlobal(environmentPointer);
        }
    }

    public static void AssignAndResume(IntPtr job, GameBuddySuspendedProcess process)
    {
        if (process == null || process.ProcessHandle == IntPtr.Zero) throw new InvalidOperationException("process_start_failed");
        if (!AssignProcessToJobObject(job, process.ProcessHandle))
        {
            TerminateAndClose(process);
            throw new InvalidOperationException("job_assign_failed");
        }
        uint resumed = ResumeThread(process.ThreadHandle);
        if (resumed == 0xFFFFFFFF)
        {
            TerminateAndClose(process);
            throw new InvalidOperationException("resume_failed");
        }
        CloseHandle(process.ThreadHandle);
        process.ThreadHandle = IntPtr.Zero;
    }

    public static int WaitForExit(GameBuddySuspendedProcess process)
    {
        if (process == null || process.ProcessHandle == IntPtr.Zero) throw new InvalidOperationException("process_start_failed");
        uint wait = WaitForSingleObject(process.ProcessHandle, 0xFFFFFFFF);
        if (wait != 0) throw new InvalidOperationException("process_wait_failed");
        uint exitCode;
        if (!GetExitCodeProcess(process.ProcessHandle, out exitCode)) throw new InvalidOperationException("process_exit_code_failed");
        return unchecked((int)exitCode);
    }

    public static void CloseHandleForProcess(GameBuddySuspendedProcess process)
    {
        if (process == null) return;
        if (process.ThreadHandle != IntPtr.Zero)
        {
            CloseHandle(process.ThreadHandle);
            process.ThreadHandle = IntPtr.Zero;
        }
        if (process.ProcessHandle != IntPtr.Zero)
        {
            CloseHandle(process.ProcessHandle);
            process.ProcessHandle = IntPtr.Zero;
        }
    }

    public static void TerminateAndClose(GameBuddySuspendedProcess process)
    {
        if (process == null) return;
        if (process.ProcessHandle != IntPtr.Zero) TerminateProcess(process.ProcessHandle, 1);
        CloseHandleForProcess(process);
    }

    public static void Close(IntPtr job)
    {
        if (job != IntPtr.Zero) CloseHandle(job);
    }
}
'@

function Quote-Argument([string]$value) {
  return '"' + ($value -replace '"', '\"') + '"'
}

$line = [Console]::In.ReadLine()
if ($null -eq $line) { throw 'launch_spec_missing' }
$spec = $line | ConvertFrom-Json
if ($null -eq $spec -or $spec.executable -isnot [string] -or $spec.cwd -isnot [string]) { throw 'launch_spec_invalid' }
$envEntries = @()
foreach ($property in $spec.environment.PSObject.Properties) {
  $name = [string]$property.Name
  $value = [string]$property.Value
  if ([string]::IsNullOrEmpty($name) -or $name.Contains('=') -or $name.Contains("`0") -or $value.Contains("`0")) { throw 'launch_env_invalid' }
  $envEntries += "$name=$value"
}
$commandParts = @((Quote-Argument ([string]$spec.executable)))
foreach ($arg in @($spec.args)) { $commandParts += (Quote-Argument ([string]$arg)) }
$commandLine = $commandParts -join ' '

$stdioMode = $false
if ($null -ne $spec.PSObject.Properties['stdio']) { $stdioMode = $spec.stdio -eq $true }
if ($stdioMode) {
  $job = [IntPtr]::Zero
  $suspended = $null
  $exitCode = 1
  try {
    $job = [GameBuddyPlayerLaunchedJob]::CreateKillOnCloseJob()
    $suspended = [GameBuddyPlayerLaunchedJob]::StartSuspendedWithStdio(
      [string]$spec.executable,
      $commandLine,
      [string]$spec.cwd,
      [string[]]$envEntries)
    [GameBuddyPlayerLaunchedJob]::AssignAndResume($job, $suspended)
    $exitCode = [GameBuddyPlayerLaunchedJob]::WaitForExit($suspended)
    [GameBuddyPlayerLaunchedJob]::CloseHandleForProcess($suspended)
    $suspended = $null
  } catch {
    if ($null -ne $suspended) {
      try { [GameBuddyPlayerLaunchedJob]::TerminateAndClose($suspended) } catch {}
    }
    $code = if ($_.Exception.Message -match '^[a-z0-9_]+$') { $_.Exception.Message } else { 'launch_failed' }
    [Console]::Error.WriteLine("stdio_helper_failed:$code")
    $exitCode = 1
  } finally {
    [GameBuddyPlayerLaunchedJob]::Close($job)
  }
  exit $exitCode
}

$job = [IntPtr]::Zero
$suspended = $null
try {
  $job = [GameBuddyPlayerLaunchedJob]::CreateKillOnCloseJob()
  $suspended = [GameBuddyPlayerLaunchedJob]::StartSuspended(
    [string]$spec.executable,
    $commandLine,
    [string]$spec.cwd,
    [string[]]$envEntries)
  $process = [System.Diagnostics.Process]::GetProcessById($suspended.ProcessId)
  $pidValue = $suspended.ProcessId
  $creationDate = $process.StartTime.ToUniversalTime().ToString('o')
  $process.Dispose()
  [GameBuddyPlayerLaunchedJob]::AssignAndResume($job, $suspended)
  [GameBuddyPlayerLaunchedJob]::CloseHandleForProcess($suspended)
  $suspended = $null
  [Console]::Out.WriteLine((@{ ok = $true; pid = $pidValue; creationDate = $creationDate } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  [void][Console]::In.ReadLine()
} catch {
  if ($null -ne $suspended) {
    try { [GameBuddyPlayerLaunchedJob]::TerminateAndClose($suspended) } catch {}
  }
  $code = if ($_.Exception.Message -match '^[a-z0-9_]+$') { $_.Exception.Message } else { 'launch_failed' }
  [Console]::Out.WriteLine((@{ ok = $false; code = $code } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  exit 1
} finally {
  [GameBuddyPlayerLaunchedJob]::Close($job)
}
