[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$JobAssemblyPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'windows_required' }
if ([string]::IsNullOrWhiteSpace($JobAssemblyPath) -or -not (Test-Path -LiteralPath $JobAssemblyPath -PathType Leaf)) { throw 'job_assembly_missing' }

[void][System.Reflection.Assembly]::LoadFrom($JobAssemblyPath)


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
