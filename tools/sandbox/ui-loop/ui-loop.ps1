param(
    [Parameter(Mandatory = $true)][string]$Share,
    [Parameter(Mandatory = $true)][string]$ProgramRoot,
    [Parameter(Mandatory = $true)][string]$ResultFile,
    [string]$CaptureExe = 'C:\url-capture.exe',
    [string]$LauncherPidFile = 'C:\launcher.pid',
    [string]$LaunchUrlFile = 'C:\launch-url.txt'
)

$ErrorActionPreference = 'Continue'

function Record {
    param([string]$Category, [string]$Check, [string]$Value)
    if ([string]::IsNullOrEmpty($Value)) { $Value = 'FAIL:empty' }
    $line = "[$Category] $Check | $Value"
    Add-Content -LiteralPath $ResultFile -Value $line -Encoding UTF8
    Write-Output $line
}

function Get-UiResult([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return (Get-Content -Raw -LiteralPath $Path -ErrorAction Stop | ConvertFrom-Json) } catch { return $null }
}

function Stop-Launcher {
    if (-not (Test-Path -LiteralPath $LauncherPidFile)) { return }
    $id = 0
    try { $id = [int](Get-Content -LiteralPath $LauncherPidFile -ErrorAction Stop) } catch { $id = 0 }
    $children = @()
    if ($id -gt 0) {
        $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $id) -ErrorAction SilentlyContinue |
            ForEach-Object { [int]$_.ProcessId })
        & "$env:SystemRoot\System32\taskkill.exe" /PID $id /T /F *> $null
    }
    Start-Sleep -Seconds 4
    foreach ($child in $children) {
        if (Get-Process -Id $child -ErrorAction SilentlyContinue) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $child /T /F *> $null
        }
    }
    Start-Sleep -Seconds 2
}

function Start-Launcher([string]$SharePath, [string]$Root, [string]$Capture) {
    $env:GAMEBUDDY_DEV_BROWSER_HOOK = '1'
    $env:GAMEBUDDY_DESKTOP_BROWSER_COMMAND = $Capture
    Remove-Item -LiteralPath $LaunchUrlFile -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $SharePath 'launch-origin.txt') -Force -ErrorAction SilentlyContinue
    $process = Start-Process -FilePath (Join-Path $Root 'GameBuddy.Desktop.exe') -WorkingDirectory $Root -PassThru -RedirectStandardOutput (Join-Path $SharePath 'ui-launch-stdout.txt') -RedirectStandardError (Join-Path $SharePath 'ui-launch-stderr.txt')
    $process.Id | Set-Content -LiteralPath $LauncherPidFile -Encoding ascii
    $waited = 0
    while ($waited -lt 120 -and -not (Test-Path -LiteralPath (Join-Path $SharePath 'launch-origin.txt'))) {
        if ($process.HasExited) { return 'FAIL:launcher-exited-before-handoff' }
        if ($waited -ge 3 -and (($waited - 3) % 2 -eq 0)) {
            # A restarted launcher opens the presentation only on first run; a second invocation carries the
            # same Open intent a tray click does, so the primary presents the restored Host.
            $secondary = Start-Process -FilePath (Join-Path $Root 'GameBuddy.Desktop.exe') -WorkingDirectory $Root -PassThru -WindowStyle Hidden
            if ($null -ne $secondary) {
                $secondary.WaitForExit(4000) | Out-Null
                if (-not $secondary.HasExited) { Stop-Process -Id $secondary.Id -Force -ErrorAction SilentlyContinue }
            }
        }
        Start-Sleep -Seconds 1
        $waited++
    }
    if (Test-Path -LiteralPath (Join-Path $SharePath 'launch-origin.txt')) { return 'ok' }
    return 'FAIL:timeout'
}

function Invoke-Driver([string]$UiCopy, [string]$Phase, [string]$LogPath) {
    $env:GB_UI_PHASE = $Phase
    $env:GB_UI_LAUNCH_URL_FILE = $LaunchUrlFile
    $env:GB_UI_OUT = $Share
    $env:GB_UI_BACKUP = (Join-Path $Share 'sandbox-backup.json')
    $node = Join-Path $UiCopy 'node.exe'
    $driver = Join-Path $UiCopy 'driver.mjs'
    & $node $driver *> $LogPath
    return $LASTEXITCODE
}

$UiCopy = 'C:\GameBuddyUi'
try {
    if (Test-Path -LiteralPath $UiCopy) { Remove-Item -LiteralPath $UiCopy -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $UiCopy | Out-Null
    $copyExit = 0
    & robocopy (Join-Path $Share 'ui') $UiCopy /E /NFL /NDL /NJH /NJS /NP | Out-Null
    $copyExit = $LASTEXITCODE
    if ($copyExit -ge 8) { Record 'ui' 'ui driver staged into guest local disk' ('FAIL:copy-' + $copyExit) }
    else { Record 'ui' 'ui driver staged into guest local disk' 'ok' }

    $exportExit = Invoke-Driver $UiCopy 'export' (Join-Path $Share 'ui-export.log')
    $first = Get-UiResult (Join-Path $Share 'ui-result-1.json')
    if ($null -ne $first -and $first.ok) {
        Record 'ui' 'backup exported from Settings' 'ok'
        Record 'ui' 'memory created, locked, unlocked and archived' 'ok'
        Record 'ui' 'backup import queued for next start' 'ok'
    } else {
        $detail = if ($null -ne $first -and $first.error) { 'FAIL:phase1-' + ($first.error -replace "\s+", ' ') } else { 'FAIL:phase1-exit-' + $exportExit }
        Record 'ui' 'backup exported from Settings' $detail.Substring(0, [Math]::Min(220, $detail.Length))
        Record 'ui' 'memory created, locked, unlocked and archived' $detail.Substring(0, [Math]::Min(220, $detail.Length))
        Record 'ui' 'backup import queued for next start' $detail.Substring(0, [Math]::Min(220, $detail.Length))
    }

    if (Test-Path -LiteralPath (Join-Path $Share 'sandbox-backup.json')) {
        $backupLength = (Get-Item -LiteralPath (Join-Path $Share 'sandbox-backup.json')).Length
        if ($backupLength -gt 100) { Record 'ui' 'sandbox backup file written to share' 'ok' }
        else { Record 'ui' 'sandbox backup file written to share' ('FAIL:bytes-' + $backupLength) }
    } else {
        Record 'ui' 'sandbox backup file written to share' 'FAIL:missing'
    }

    Stop-Launcher
    $handoff = Start-Launcher $Share $ProgramRoot $CaptureExe
    Record 'ui' 'restart handoff launch URL captured' $handoff
    if ($handoff -eq 'ok') {
        $verifyExit = Invoke-Driver $UiCopy 'verify' (Join-Path $Share 'ui-verify.log')
        $second = Get-UiResult (Join-Path $Share 'ui-result-2.json')
        if ($null -ne $second -and $second.ok) {
            Record 'ui' 'memory restored active after restart' 'ok'
        } else {
            $detail = if ($null -ne $second -and $second.error) { 'FAIL:phase2-' + ($second.error -replace "\s+", ' ') } else { 'FAIL:phase2-exit-' + $verifyExit }
            Record 'ui' 'memory restored active after restart' $detail.Substring(0, [Math]::Min(220, $detail.Length))
        }
    } else {
        Record 'ui' 'memory restored active after restart' 'FAIL:no-restart-handoff'
    }
} catch {
    $message = ($_.Exception.Message -replace "\s+", ' ')
    Record 'ui' 'journey completed' ('FAIL:exception-' + $message)
} finally {
    Stop-Launcher
}
exit 0
