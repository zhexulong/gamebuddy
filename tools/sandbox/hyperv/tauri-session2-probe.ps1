param(
    [Parameter(Mandatory = $true)][string]$Share,
    [Parameter(Mandatory = $true)][string]$ProgramRoot,
    [Parameter(Mandatory = $true)][string]$ResultPath,
    [ValidateSet('clean', 'boot')][string]$Mode = 'clean'
)

$ErrorActionPreference = 'Stop'
$script:Checks = New-Object System.Collections.ArrayList
$script:Diagnostics = @{}
$script:CleanupPids = @()
$script:LauncherPid = 0
$script:HostPid = 0
$script:ProbeSessionId = [int](Get-Process -Id $PID).SessionId
$script:LogLines = New-Object System.Collections.ArrayList

function Write-ProbeLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Message
    [void]$script:LogLines.Add($line)
    try { Add-Content -LiteralPath (Join-Path $Share 'session2-probe.log') -Value $line -Encoding ASCII } catch { }
}

function Add-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [Parameter(Mandatory = $true)][bool]$Ok,
        [Parameter(Mandatory = $true)][string]$Detail
    )
    $status = if ($Ok) { 'passed' } else { 'failed' }
    $entry = [ordered]@{ id = $Id; status = $status; detail = $Detail }
    [void]$script:Checks.Add($entry)
    Write-ProbeLog ($Id + ' | ' + $status + ' | ' + $Detail)
}

function Get-AllProcesses {
    return @(Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' })
}

function Get-InstalledProcesses {
    param([string]$Root)
    $normalized = $Root.TrimEnd('\')
    return @(Get-AllProcesses | Where-Object {
            ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($normalized, [System.StringComparison]::OrdinalIgnoreCase)) -or
            ($_.CommandLine -and $_.CommandLine.IndexOf($normalized, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
        })
}

function Get-HostExitCount {
    $directory = Join-Path $env:LOCALAPPDATA 'GameBuddy\operational\host-exit'
    if (-not (Test-Path -LiteralPath $directory)) { return 0 }
    return @(Get-ChildItem -LiteralPath $directory -Filter 'host-exit-*.json' -File -ErrorAction SilentlyContinue).Count
}

function Get-DiscoveryPath {
    return Join-Path $env:LOCALAPPDATA 'GameBuddy\operational\host-discovery.json'
}

function Test-Http200 {
    param([int]$Port)
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri ('http://127.0.0.1:{0}/' -f $Port) -TimeoutSec 30
        $length = 0
        if ($null -ne $response.Content) { $length = [string]$response.Content.Length }
        return @{ ok = ($response.StatusCode -eq 200 -and $length -gt 200); status = [int]$response.StatusCode; length = $length; error = '' }
    } catch {
        return @{ ok = $false; status = 0; length = 0; error = $_.Exception.Message }
    }
}

function Stop-VerifiedProcess {
    param([int]$ProcessId, [string]$ExpectedPathPrefix, [string]$ExpectedCommandLineMarker = '', [string]$ExpectedName = '')
    if ($ProcessId -le 0) { return }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $ProcessId) -ErrorAction SilentlyContinue
    if ($null -eq $process) { return }
    if ($ExpectedName -and $process.Name -ne $ExpectedName) {
        Write-ProbeLog ('refused_cleanup_pid=' + $ProcessId + ' unexpected_name=' + $process.Name)
        return
    }
    if ($ExpectedCommandLineMarker) {
        if (-not $process.CommandLine -or $process.CommandLine.IndexOf($ExpectedCommandLineMarker, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
            Write-ProbeLog ('refused_cleanup_pid=' + $ProcessId + ' missing_command_line_marker=' + $ExpectedCommandLineMarker)
            return
        }
    } elseif ($ExpectedPathPrefix -and $process.ExecutablePath -and -not $process.ExecutablePath.StartsWith($ExpectedPathPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        Write-ProbeLog ('refused_cleanup_pid=' + $ProcessId + ' unexpected_path=' + $process.ExecutablePath)
        return
    }
    Write-ProbeLog ('cleanup_pid=' + $ProcessId + ' name=' + $process.Name + ' path=' + $process.ExecutablePath)
    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
    [void]$script:CleanupPids.Add($ProcessId)
}

function Cleanup-InstalledProcesses {
    param([string]$Root)
    $remaining = Get-InstalledProcesses -Root $Root
    foreach ($process in $remaining) {
        if ($process.Name -eq 'GameBuddy.Desktop.exe' -or $process.Name -eq 'node.exe' -or $process.Name -eq 'gamebuddy-win-helper.exe' -or $process.Name -eq 'msedgewebview2.exe') {
            $prefix = $Root
            if ($process.Name -eq 'msedgewebview2.exe') {
                $prefix = $env:LOCALAPPDATA
            }
            Stop-VerifiedProcess -ProcessId ([int]$process.ProcessId) -ExpectedPathPrefix $prefix
        }
    }
    # WebView2 child processes may be reparented; only touch exact PIDs whose command line carries our EBWebView path.
    $ebwebview = Join-Path $env:LOCALAPPDATA 'GameBuddy\data\EBWebView'
    $webviews = @(Get-AllProcesses | Where-Object {
            $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf($ebwebview, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        })
    foreach ($webview in $webviews) {
        Stop-VerifiedProcess -ProcessId ([int]$webview.ProcessId) -ExpectedCommandLineMarker $ebwebview -ExpectedName 'msedgewebview2.exe'
    }
    foreach ($process in ($script:CandidateLauncherTargets | Where-Object { $_ -gt 0 })) {
        $still = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $process) -ErrorAction SilentlyContinue
        if ($null -ne $still) { Stop-Process -Id ([int]$process) -Force -ErrorAction SilentlyContinue }
    }
}

if (-not ('GBWin32Probe' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class GBWin32Probe
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam);

    public sealed class WindowInfo
    {
        public long Handle;
        public uint ProcessId;
        public bool Visible;
        public string Title;
        public string ClassName;
    }

    public static WindowInfo[] WindowsForProcess(uint processId)
    {
        var found = new List<WindowInfo>();
        EnumWindows((hwnd, lParam) => {
            uint ownerPid = 0;
            GetWindowThreadProcessId(hwnd, out ownerPid);
            if (ownerPid == processId)
            {
                var title = new StringBuilder(1024);
                var cls = new StringBuilder(1024);
                GetWindowText(hwnd, title, title.Capacity);
                GetClassName(hwnd, cls, cls.Capacity);
                found.Add(new WindowInfo {
                    Handle = hwnd.ToInt64(),
                    ProcessId = ownerPid,
                    Visible = IsWindowVisible(hwnd),
                    Title = title.ToString(),
                    ClassName = cls.ToString()
                });
            }
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    public static bool PostClose(IntPtr hwnd)
    {
        return PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
    }
}
"@
}

function Get-LauncherWindows {
    param([int]$LauncherPid)
    return @([GBWin32Probe]::WindowsForProcess([uint32]$LauncherPid) | ForEach-Object {
            [ordered]@{ handle = $_.Handle; visible = $_.Visible; title = $_.Title; className = $_.ClassName }
        })
}

function Find-MainWindow {
    param([int]$LauncherPid)
    $windows = Get-LauncherWindows -LauncherPid $LauncherPid
    $named = @($windows | Where-Object { $_.title -eq 'GameBuddy' })
    if ($named.Count -gt 0) { return $named[0] }
    $visible = @($windows | Where-Object { $_.visible -and $_.title -ne '' })
    if ($visible.Count -gt 0) { return $visible[0] }
    $visibleAny = @($windows | Where-Object { $_.visible })
    if ($visibleAny.Count -gt 0) { return $visibleAny[0] }
    if ($windows.Count -gt 0) { return $windows[0] }
    return $null
}

$launcherPath = Join-Path $ProgramRoot 'GameBuddy.Desktop.exe'
$script:CandidateLauncherTargets = @()
$launcherProcess = $null
$mainWindow = $null

try {
    Write-ProbeLog ('probe_start mode=' + $Mode + ' session=' + $script:ProbeSessionId + ' user=' + (whoami))

    if (-not (Test-Path -LiteralPath $launcherPath -PathType Leaf)) {
        Add-Check 'gui.launcher_present' $false ('missing:' + $launcherPath)
        throw 'launcher_missing'
    }
    $launchStartedAt = Get-Date
    $launcherProcess = Start-Process -FilePath $launcherPath -WorkingDirectory $ProgramRoot -PassThru
    $script:LauncherPid = [int]$launcherProcess.Id
    $script:CandidateLauncherTargets = @($script:LauncherPid)
    Write-ProbeLog ('launched pid=' + $script:LauncherPid + ' session=' + (Get-Process -Id $script:LauncherPid -ErrorAction SilentlyContinue).SessionId)

    $mainWindow = $null
    for ($attempt = 0; $attempt -lt 240; $attempt += 1) {
        if ($launcherProcess.HasExited) { break }
        $candidate = Find-MainWindow -LauncherPid $script:LauncherPid
        if ($null -ne $candidate -and $candidate.visible) { $mainWindow = $candidate; break }
        Start-Sleep -Milliseconds 500
    }
    $windowsInitial = Get-LauncherWindows -LauncherPid $script:LauncherPid
    $script:Diagnostics['windows_initial'] = $windowsInitial
    if ($null -eq $mainWindow) {
        Add-Check 'session2.interactive_window_visible' $false ('windows=' + (ConvertTo-Json -Compress -InputObject $windowsInitial) + ' exited=' + $launcherProcess.HasExited)
    } else {
        $launcherProc = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:LauncherPid) -ErrorAction SilentlyContinue
        $sessionId = -1
        if ($null -ne $launcherProc) { $sessionId = [int]$launcherProc.SessionId }
        $ok = ($sessionId -eq $script:ProbeSessionId -and $sessionId -gt 0 -and $mainWindow.visible -and $mainWindow.title -eq 'GameBuddy')
        Add-Check 'session2.interactive_window_visible' $ok ('pid=' + $script:LauncherPid + ' session=' + $sessionId + ' expectedSession=' + $script:ProbeSessionId + ' handle=' + $mainWindow.handle + ' title=' + $mainWindow.title + ' class=' + $mainWindow.className + ' visible=' + $mainWindow.visible)
    }

    $discovery = $null
    for ($attempt = 0; $attempt -lt 480; $attempt += 1) {
        $discoveryPath = Get-DiscoveryPath
        if (Test-Path -LiteralPath $discoveryPath -PathType Leaf) {
            try {
                $raw = Get-Content -Raw -LiteralPath $discoveryPath
                $parsed = $raw | ConvertFrom-Json
                if ($parsed.schema -eq 'gamebuddy-desktop-host-discovery/v1' -and $parsed.port -ge 1 -and $parsed.port -le 65535) {
                    $discovery = $parsed
                    break
                }
            } catch { }
        }
        Start-Sleep -Milliseconds 500
    }
    $discoveryPath = Get-DiscoveryPath
    $script:Diagnostics['discovery_path'] = $discoveryPath
    if ($null -eq $discovery) {
        Add-Check 'host.discovery_record_fresh_and_valid' $false ('missing_or_invalid:' + $discoveryPath)
        throw 'discovery_missing'
    }
    $script:HostPid = [int]$discovery.pid
    $keys = @($discovery.PSObject.Properties.Name)
    $expectedKeys = @('schema', 'owner', 'root', 'pid', 'creationTime', 'executablePath', 'port', 'launchGeneration', 'protocolVersion', 'handoffControlPipe', 'recordedAtUnixMs')
    $missingKeys = @($expectedKeys | Where-Object { $keys -notcontains $_ })
    $extraKeys = @($keys | Where-Object { $expectedKeys -notcontains $_ })
    $dataRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\data'
    $currentGeneration = ''
    $pointerPath = Join-Path $ProgramRoot 'current.json'
    if (Test-Path -LiteralPath $pointerPath) {
        try { $currentGeneration = [string]((Get-Content -Raw -LiteralPath $pointerPath | ConvertFrom-Json).generation) } catch { }
    }
    $expectedExecutable = Join-Path $ProgramRoot ('generations\' + $currentGeneration + '\runtime\node.exe')
    $fresh = ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [int64]$discovery.recordedAtUnixMs) -le 30000
    $recordOk = ($missingKeys.Count -eq 0 -and $extraKeys.Count -eq 0 -and $discovery.owner -eq 'spawned' -and $discovery.protocolVersion -eq 1 -and
        ($discovery.root -ieq $dataRoot) -and ($discovery.executablePath -ieq $expectedExecutable) -and
        ($discovery.launchGeneration -eq $currentGeneration) -and $fresh -and ($discovery.handoffControlPipe -like '\\.\pipe\*'))
    Add-Check 'host.discovery_record_fresh_and_valid' $recordOk ('keys=' + $keys.Count + ' missing=' + ($missingKeys -join ',') + ' extra=' + ($extraKeys -join ',') + ' owner=' + $discovery.owner + ' pid=' + $discovery.pid + ' port=' + $discovery.port + ' launchGeneration=' + $discovery.launchGeneration + ' executablePath=' + $discovery.executablePath + ' fresh=' + $fresh + ' recordedAtUnixMs=' + $discovery.recordedAtUnixMs)

    $http = Test-Http200 -Port ([int]$discovery.port)
    $script:Diagnostics['http'] = $http
    Add-Check 'host.discovery_http_200' $http.ok ('status=' + $http.status + ' length=' + $http.length + ' error=' + $http.error)

    # Wait briefly for WebView2 and helper to settle after Host acknowledgement.
    $hostNode = $null
    $helperProcesses = @()
    $webviewProcesses = @()
    for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
        $all = Get-AllProcesses
        $hostNode = @($all | Where-Object {
                $_.Name -eq 'node.exe' -and $_.ExecutablePath -and ($_.ExecutablePath -ieq $expectedExecutable) -and ([int]$_.ParentProcessId -eq $script:LauncherPid)
            }) | Select-Object -First 1
        $helperProcesses = @($all | Where-Object {
                $_.Name -eq 'gamebuddy-win-helper.exe' -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($ProgramRoot, [System.StringComparison]::OrdinalIgnoreCase)
            })
        $webviewProcesses = @($all | Where-Object {
                $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf((Join-Path $dataRoot 'EBWebView'), [System.StringComparison]::OrdinalIgnoreCase) -ge 0
            })
        if ($null -ne $hostNode -and $helperProcesses.Count -gt 0 -and $webviewProcesses.Count -gt 0) { break }
        Start-Sleep -Milliseconds 500
    }
    $script:Diagnostics['host_node'] = if ($null -ne $hostNode) { [ordered]@{ pid = [int]$hostNode.ProcessId; parent = [int]$hostNode.ParentProcessId; session = [int]$hostNode.SessionId; executable = $hostNode.ExecutablePath; commandLine = $hostNode.CommandLine } } else { $null }
    $script:Diagnostics['helper_processes'] = @($helperProcesses | ForEach-Object { [ordered]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; session = [int]$_.SessionId; executable = $_.ExecutablePath; commandLine = $_.CommandLine } })
    $script:Diagnostics['webview_processes'] = @($webviewProcesses | ForEach-Object { [ordered]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; session = [int]$_.SessionId; commandLine = $_.CommandLine } })

    if ($null -eq $hostNode) {
        Add-Check 'session2.host_node_process' $false ('expected=' + $expectedExecutable + ' launcherPid=' + $script:LauncherPid)
    } else {
        $ok = ([int]$hostNode.ParentProcessId -eq $script:LauncherPid -and [int]$hostNode.SessionId -eq $script:ProbeSessionId -and [int]$hostNode.ProcessId -eq $script:HostPid)
        Add-Check 'session2.host_node_process' $ok ('pid=' + $hostNode.ProcessId + ' parent=' + $hostNode.ParentProcessId + ' session=' + $hostNode.SessionId + ' expectedSession=' + $script:ProbeSessionId + ' pidMatchesDiscovery=' + ([int]$hostNode.ProcessId -eq $script:HostPid))
    }

    $helperOk = $false
    $helperDetail = 'none'
    if ($helperProcesses.Count -gt 0) {
        foreach ($helper in $helperProcesses) {
            if ([int]$helper.SessionId -eq $script:ProbeSessionId -and [int]$helper.ParentProcessId -eq $script:HostPid) { $helperOk = $true }
        }
        $helperDetail = (@($helperProcesses | ForEach-Object { 'pid=' + $_.ProcessId + ':session=' + $_.SessionId + ':parent=' + $_.ParentProcessId + ':cmd=' + $_.CommandLine }) -join ' | ')
    }
    Add-Check 'session2.helper_process' $helperOk ('count=' + $helperProcesses.Count + ' ' + $helperDetail)

    $webviewUnderEb = $false
    $webviewOrphan = $false
    foreach ($webview in $webviewProcesses) {
        if ([int]$webview.SessionId -eq $script:ProbeSessionId) { $webviewUnderEb = $true }
    }
    $allForOrphan = Get-AllProcesses
    foreach ($process in $allForOrphan) {
        if ($process.Name -eq 'msedgewebview2.exe' -and $process.CommandLine -and $process.CommandLine -match 'com\.gamebuddy\.tauri-spike') { $webviewOrphan = $true }
    }
    $orphanDir = Join-Path $env:LOCALAPPDATA 'com.gamebuddy.tauri-spike'
    $orphanExists = Test-Path -LiteralPath $orphanDir
    $ebExists = Test-Path -LiteralPath (Join-Path $dataRoot 'EBWebView')
    $webviewOk = ($webviewUnderEb -and -not $webviewOrphan -and -not $orphanExists -and $ebExists)
    Add-Check 'session2.webview_under_data_ebwebview' $webviewOk ('count=' + $webviewProcesses.Count + ' session=' + $script:ProbeSessionId + ' sessionMatches=' + $webviewUnderEb + ' orphanProcess=' + $webviewOrphan + ' orphanDir=' + $orphanExists + ' ebWebViewDir=' + $ebExists + ' sample=' + $(if ($webviewProcesses.Count -gt 0) { $webviewProcesses[0].CommandLine } else { '' }))

    $exitCount = Get-HostExitCount
    Add-Check 'host.zero_exit_crash_records_running' ($exitCount -eq 0) ('count=' + $exitCount)

    # Close-X maps to HideToTray; process and Host must survive.
    if ($null -ne $mainWindow) {
        $closeHandle = [IntPtr]$mainWindow.handle
        $posted = [GBWin32Probe]::PostClose($closeHandle)
        $hidden = $false
        for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
            if (-not [GBWin32Probe]::IsWindowVisible($closeHandle)) { $hidden = $true; break }
            Start-Sleep -Milliseconds 250
        }
        $launcherAlive = ($null -ne (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:LauncherPid) -ErrorAction SilentlyContinue))
        $hostAlive = ($null -ne (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:HostPid) -ErrorAction SilentlyContinue))
        $windowsHidden = @(Get-LauncherWindows -LauncherPid $script:LauncherPid)
        $script:Diagnostics['windows_after_close_x'] = $windowsHidden
        $exitAfterClose = Get-HostExitCount
        $closeOk = ($posted -and $hidden -and $launcherAlive -and $hostAlive -and $exitAfterClose -eq 0)
        Add-Check 'gui.close_x_hides_to_tray_and_host_stays_alive' $closeOk ('postClose=' + $posted + ' hidden=' + $hidden + ' launcherAlive=' + $launcherAlive + ' hostAlive=' + $hostAlive + ' hostExitCount=' + $exitAfterClose)
        Start-Sleep -Milliseconds 750
    } else {
        Add-Check 'gui.close_x_hides_to_tray_and_host_stays_alive' $false 'main_window_missing'
    }

    # Secondary invocation: bounded Open intent reaches primary, secondary exits, window becomes visible again.
    $secondaryExitOk = $false
    $secondaryDetail = ''
    if ($null -ne $mainWindow) {
        $secondary = Start-Process -FilePath $launcherPath -WorkingDirectory $ProgramRoot -PassThru
        $secondaryPid = [int]$secondary.Id
        $script:Diagnostics['secondary_pid'] = $secondaryPid
        $secondaryExited = $false
        for ($attempt = 0; $attempt -lt 80; $attempt += 1) {
            $secondary.Refresh()
            if ($secondary.HasExited) { $secondaryExited = $true; break }
            Start-Sleep -Milliseconds 250
        }
        $secondaryWindows = @(Get-LauncherWindows -LauncherPid $secondaryPid)
        $secondaryPrimaryAliveDuring = ($null -ne (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:LauncherPid) -ErrorAction SilentlyContinue))
        $script:Diagnostics['secondary_windows_before_cleanup'] = $secondaryWindows
        $script:Diagnostics['primary_alive_before_secondary_cleanup'] = $secondaryPrimaryAliveDuring
        if (-not $secondaryExited) {
            Stop-Process -Id $secondaryPid -Force -ErrorAction SilentlyContinue
        }
        $showVisible = $false
        for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
            if ([GBWin32Probe]::IsWindowVisible([IntPtr]$mainWindow.handle)) { $showVisible = $true; break }
            Start-Sleep -Milliseconds 250
        }
        $primaryAlive = ($null -ne (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:LauncherPid) -ErrorAction SilentlyContinue))
        $hostAlive = ($null -ne (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $script:HostPid) -ErrorAction SilentlyContinue))
        $launcherPids = @()
        for ($attempt = 0; $attempt -lt 20; $attempt += 1) {
            $launcherPids = @(Get-AllProcesses | Where-Object { $_.Name -eq 'GameBuddy.Desktop.exe' -and $_.ExecutablePath -and ($_.ExecutablePath -ieq $launcherPath) } | ForEach-Object { [int]$_.ProcessId })
            if ($launcherPids.Count -eq 1) { break }
            Start-Sleep -Milliseconds 250
        }
        $launcherCount = $launcherPids.Count
        $httpAfter = Test-Http200 -Port ([int]$discovery.port)
        $secondaryOk = ($secondaryExited -and $showVisible -and $primaryAlive -and $hostAlive -and $launcherCount -eq 1 -and $httpAfter.ok)
        $secondaryDetail = 'secondaryPid=' + $secondaryPid + ' secondaryExited=' + $secondaryExited + ' windowVisibleAgain=' + $showVisible + ' primaryAlive=' + $primaryAlive + ' hostAlive=' + $hostAlive + ' launcherCount=' + $launcherCount + ' launcherPids=' + ($launcherPids -join ',') + ' httpStatus=' + $httpAfter.status + ' httpLength=' + $httpAfter.length
        $secondaryExitOk = $secondaryOk
    }
    Add-Check 'gui.secondary_intent_open' $secondaryExitOk $secondaryDetail

    $finalExitCount = Get-HostExitCount
    Add-Check 'host.zero_exit_crash_records_after_probe' ($finalExitCount -eq 0) ('count=' + $finalExitCount)
} catch {
    Write-ProbeLog ('probe_exception=' + $_.Exception.Message)
    Add-Check 'session2.probe_completed_without_exception' $false $_.Exception.Message
} finally {
    try {
        if ($null -ne $launcherProcess -and -not $launcherProcess.HasExited) {
            Stop-VerifiedProcess -ProcessId $script:LauncherPid -ExpectedPathPrefix $ProgramRoot
        }
    } catch { }
    try {
        Start-Sleep -Milliseconds 500
        Cleanup-InstalledProcesses -Root $ProgramRoot
        Start-Sleep -Seconds 2
        $remaining = Get-InstalledProcesses -Root $ProgramRoot
        $remainingWebview = @(Get-AllProcesses | Where-Object {
                $_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf((Join-Path $env:LOCALAPPDATA 'GameBuddy\data\EBWebView'), [System.StringComparison]::OrdinalIgnoreCase) -ge 0
            })
        $remainingCount = $remaining.Count + $remainingWebview.Count
        Add-Check 'session2.cleanup_zero_orphans' ($remainingCount -eq 0) ('remainingInstalled=' + $remaining.Count + ' remainingEbWebView=' + $remainingWebview.Count + ' pids=' + ((@($remaining + $remainingWebview) | ForEach-Object { $_.ProcessId }) -join ','))
    } catch {
        Add-Check 'session2.cleanup_zero_orphans' $false ('cleanup_exception:' + $_.Exception.Message)
    }
    $failed = @($script:Checks | Where-Object { $_.status -ne 'passed' }).Count
    $result = [ordered]@{
        schema = 'gamebuddy-tauri-session2-probe/v1'
        mode = $Mode
        ok = ($script:Checks.Count -gt 0 -and $failed -eq 0)
        checks = @($script:Checks)
        diagnostics = $script:Diagnostics
    }
    try {
        $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ResultPath -Encoding UTF8
    } catch {
        Write-ProbeLog ('write_result_failed=' + $_.Exception.Message)
    }
    if ($failed -gt 0) { exit 1 } else { exit 0 }
}
