$ErrorActionPreference = 'Stop'

function Quote-Argument([string]$value) {
  return '"' + ($value -replace '"', '\"') + '"'
}

try {
  $luantiExe = $env:GAMEBUDDY_LUANTI_EXE
  $luantiRoot = $env:GAMEBUDDY_LUANTI_ROOT
  $worldDir = $env:GAMEBUDDY_WORLD
  $port = $env:GAMEBUDDY_PORT
  $logPath = $env:GAMEBUDDY_LOG
  $runtimeFile = $env:GAMEBUDDY_RUNTIME_FILE
  if ([string]::IsNullOrEmpty($luantiExe) -or [string]::IsNullOrEmpty($luantiRoot) -or
      [string]::IsNullOrEmpty($worldDir) -or [string]::IsNullOrEmpty($port) -or
      [string]::IsNullOrEmpty($logPath) -or [string]::IsNullOrEmpty($runtimeFile)) {
    throw 'bridge_env_missing'
  }

  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $inbox = Join-Path $worldDir 'gb_channel\inbox.ndjson'
  $inboxStream = $null
  $reader = $null
  $proc = $null
  $exitCode = 1
  try {
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
    $pending = $reader.ReadLineAsync()
    $inboxStream = [System.IO.File]::Open($inbox, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)

    $luantiArgs = @('--server', '--gameid', 'minetest_game', '--world', $worldDir, '--port', $port, '--logfile', $logPath, '--color', 'never', '--quiet')
    $argLine = ($luantiArgs | ForEach-Object { Quote-Argument $_ }) -join ' '
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $luantiExe
    $psi.Arguments = $argLine
    $psi.WorkingDirectory = $luantiRoot
    $psi.UseShellExecute = $false
    $proc = [System.Diagnostics.Process]::Start($psi)

    $runtime = @{
      bridgePid = $PID
      luantiPid = $proc.Id
      worldDir = $worldDir
      startedAt = (Get-Date).ToUniversalTime().ToString('o')
    }
    [System.IO.File]::WriteAllText($runtimeFile, ($runtime | ConvertTo-Json -Compress), $utf8)

    $stdinClosed = $false
    while (-not $proc.HasExited) {
      if (-not $stdinClosed -and $pending.IsCompleted) {
        $line = $pending.Result
        if ($null -eq $line) {
          $stdinClosed = $true
        } else {
          $bytes = $utf8.GetBytes($line + "`n")
          $inboxStream.Write($bytes, 0, $bytes.Length)
          $inboxStream.Flush()
          $pending = $reader.ReadLineAsync()
        }
      }
      [void]$proc.WaitForExit(10)
    }

    $exitCode = $proc.ExitCode
    $runtime['luantiExitCode'] = $exitCode
    $runtime['finishedAt'] = (Get-Date).ToUniversalTime().ToString('o')
    [System.IO.File]::WriteAllText($runtimeFile, ($runtime | ConvertTo-Json -Compress), $utf8)
  } finally {
    if ($null -ne $inboxStream) { try { $inboxStream.Close() } catch {} }
    if ($null -ne $reader) { try { $reader.Close() } catch {} }
    if ($null -ne $proc -and -not $proc.HasExited) {
      try { $proc.Kill() } catch {}
    }
  }
  exit $exitCode
} catch {
  try { [Console]::Error.WriteLine('stdio_file_bridge_failed:' + $_.Exception.Message) } catch {}
  exit 1
}
