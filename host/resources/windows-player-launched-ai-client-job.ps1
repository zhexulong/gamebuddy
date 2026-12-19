[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'windows_required' }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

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

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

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

    public static bool Assign(IntPtr job, IntPtr process) { return AssignProcessToJobObject(job, process); }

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
$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = [string]$spec.executable
$psi.WorkingDirectory = [string]$spec.cwd
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardInput = $false
$psi.RedirectStandardOutput = $false
$psi.RedirectStandardError = $false
$argsText = @()
foreach ($arg in @($spec.args)) { $argsText += (Quote-Argument ([string]$arg)) }
$psi.Arguments = ($argsText -join ' ')
$psi.EnvironmentVariables.Clear()
foreach ($property in $spec.environment.PSObject.Properties) {
  $name = [string]$property.Name
  $value = [string]$property.Value
  if ([string]::IsNullOrEmpty($name)) { throw 'launch_env_invalid' }
  $psi.EnvironmentVariables[$name] = $value
}

$job = [IntPtr]::Zero
$process = $null
try {
  $job = [GameBuddyPlayerLaunchedJob]::CreateKillOnCloseJob()
  $process = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $process) { throw 'process_start_failed' }
  if ($process.HasExited) { throw 'process_exited_before_containment' }
  if (-not [GameBuddyPlayerLaunchedJob]::Assign($job, $process.Handle)) { throw 'job_assign_failed' }
  $creationDate = $process.StartTime.ToUniversalTime().ToString('o')
  [Console]::Out.WriteLine((@{ ok = $true; pid = $process.Id; creationDate = $creationDate } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  # Hold the Job handle open for the AI client's lifetime. Parent EOF, helper exit,
  # or an explicit stop closes the handle, and KILL_ON_JOB_CLOSE contains the tree.
  [void][Console]::In.ReadLine()
} catch {
  if ($null -ne $process -and -not $process.HasExited) {
    try { $process.Kill() } catch {}
  }
  $code = if ($_.Exception.Message -match '^[a-z0-9_]+$') { $_.Exception.Message } else { 'launch_failed' }
  [Console]::Out.WriteLine((@{ ok = $false; code = $code } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  exit 1
} finally {
  if ($null -ne $process) { $process.Dispose() }
  [GameBuddyPlayerLaunchedJob]::Close($job)
}
