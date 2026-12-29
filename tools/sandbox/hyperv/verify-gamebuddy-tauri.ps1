param(
    [Parameter(Mandatory = $true)][string]$Share,
    [Parameter(Mandatory = $true)][string]$SetupPath,
    [Parameter(Mandatory = $true)][string]$Session2Probe,
    [string]$Version,
    [string]$ExpectedLauncherSha256,
    [int]$ExpectedLauncherSize = 0
)

$ErrorActionPreference = 'Stop'
$script:CheckLines = New-Object System.Collections.ArrayList
$script:Failing = New-Object System.Collections.ArrayList
$script:Log = New-Object System.Collections.ArrayList

function Write-VerifyLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Message
    [void]$script:Log.Add($line)
    try { Add-Content -LiteralPath (Join-Path $Share 'tauri-verify.log') -Value $line -Encoding ASCII } catch { }
}

function Add-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Category,
        [Parameter(Mandatory = $true)][string]$Check,
        [Parameter(Mandatory = $true)][bool]$Ok,
        [string]$Detail = ''
    )
    $value = if ($Ok) { 'ok' } else { if ([string]::IsNullOrWhiteSpace($Detail)) { 'FAIL' } else { 'FAIL:' + $Detail } }
    if ($Ok -and -not [string]::IsNullOrWhiteSpace($Detail)) { $value = 'ok:' + $Detail }
    $line = '[' + $Category + '] ' + $Check + ' | ' + $value
    [void]$script:CheckLines.Add($line)
    if (-not $Ok) { [void]$script:Failing.Add($line) }
    Write-VerifyLog $line
}

function Get-LegacyShortcutName {
    return ([string][char]0x661F) + [string][char]0x9732 + [string][char]0x8C37 + 'AI' + [string][char]0x4F34 + [string][char]0x4FA3 + '.lnk'
}

function Get-Sha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($Path)
        try { $bytes = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Get-ShortcutTarget {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try {
        $shell = New-Object -ComObject WScript.Shell
        try { return [string]($shell.CreateShortcut($Path)).TargetPath } finally {
            [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
        }
    } catch {
        return $null
    }
}

function Get-RegValue {
    param([Parameter(Mandatory = $true)][string]$KeyPath, [Parameter(Mandatory = $true)][string]$Name)
    if (-not (Test-Path -LiteralPath $KeyPath)) { return $null }
    try {
        $item = Get-ItemProperty -LiteralPath $KeyPath -ErrorAction Stop
        $property = $item.PSObject.Properties[$Name]
        if ($null -eq $property) { return $null }
        return [string]$property.Value
    } catch {
        return $null
    }
}

function Test-RegKey {
    param([Parameter(Mandatory = $true)][string]$KeyPath)
    return Test-Path -LiteralPath $KeyPath
}

function Get-GameBuddyArpEntries {
    $root = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    if (-not (Test-Path -LiteralPath $root)) { return @() }
    return @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match 'GameBuddy' } | ForEach-Object { $_.PSChildName })
}

function Invoke-SetupProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (($Arguments | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $env:TEMP
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    [void]$process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    $stdout = $stdoutTask.Result.Trim()
    $stderr = $stderrTask.Result.Trim()
    $exit = $process.ExitCode
    $process.Dispose()
    return @{ exit = $exit; stdout = $stdout; stderr = $stderr }
}

function Test-InstallerOk {
    param([hashtable]$Result)
    return ($Result.exit -eq 0 -and ($Result.stdout -match '(?m)^installer_ok\r?$'))
}

function Get-DataManifest {
    param([string]$DataRoot, [string]$EbWebView)
    if (-not (Test-Path -LiteralPath $DataRoot)) { return '' }
    $records = New-Object System.Collections.ArrayList
    $files = Get-ChildItem -LiteralPath $DataRoot -Recurse -File -ErrorAction SilentlyContinue
    foreach ($file in $files) {
        if ($file.FullName.StartsWith($EbWebView, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
        $relative = $file.FullName.Substring($DataRoot.Length).TrimStart('\')
        [void]$records.Add($relative + '|' + $file.Length + '|' + (Get-Sha256Hex -Path $file.FullName))
    }
    return (($records | Sort-Object) -join "`n")
}

function Get-DirectoryFileCount {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return -1 }
    return @(Get-ChildItem -LiteralPath $Path -Recurse -File -ErrorAction SilentlyContinue).Count
}

function Invoke-Session2ProbeTask {
    param(
        [Parameter(Mandatory = $true)][string]$ProbePath,
        [Parameter(Mandatory = $true)][string]$ResultPath,
        [Parameter(Mandatory = $true)][string]$ProgramRoot,
        [string]$Mode = 'clean'
    )
    $taskName = 'GameBuddy-Tauri-Session2-' + [Guid]::NewGuid().ToString('N')
    $argument = '-NoProfile -ExecutionPolicy Bypass -File "' + $ProbePath + '" -Share "' + $Share + '" -ProgramRoot "' + $ProgramRoot + '" -ResultPath "' + $ResultPath + '" -Mode ' + $Mode
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
    $principal = New-ScheduledTaskPrincipal -UserId ($env:USERDOMAIN + '\' + $env:USERNAME) -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 12) -MultipleInstances IgnoreNew
    if (Test-Path -LiteralPath $ResultPath) { Remove-Item -LiteralPath $ResultPath -Force -ErrorAction SilentlyContinue }
    try {
        Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
        Start-ScheduledTask -TaskName $taskName
        for ($attempt = 0; $attempt -lt 1000; $attempt += 1) {
            if (Test-Path -LiteralPath $ResultPath -PathType Leaf) { break }
            $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            if ($attempt -gt 12 -and $null -ne $task -and $task.State -eq 'Ready') {
                Start-Sleep -Milliseconds 600
                if (Test-Path -LiteralPath $ResultPath -PathType Leaf) { break }
                $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
                Write-VerifyLog ('session2_task_ready_without_result lastResult=' + $(if ($null -ne $info) { $info.LastTaskResult } else { 'unknown' }))
                break
            }
            Start-Sleep -Milliseconds 500
        }
    } finally {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    }
}

function Merge-Session2Result {
    param([Parameter(Mandatory = $true)][string]$ResultPath)
    if (-not (Test-Path -LiteralPath $ResultPath -PathType Leaf)) {
        Add-Check 'session2' 'probe_result_written' $false ('missing:' + $ResultPath)
        return
    }
    try {
        $result = Get-Content -Raw -LiteralPath $ResultPath | ConvertFrom-Json
    } catch {
        Add-Check 'session2' 'probe_result_parsed' $false $_.Exception.Message
        return
    }
    Add-Check 'session2' 'probe_schema_and_ok' ([bool]$result.ok -and $result.schema -eq 'gamebuddy-tauri-session2-probe/v1') ('schema=' + $result.schema + ' ok=' + $result.ok + ' checks=' + @($result.checks).Count)
    foreach ($check in @($result.checks)) {
        $ok = ($check.status -eq 'passed')
        Add-Check 'session2' ([string]$check.id) $ok ([string]$check.detail)
    }
}

$programRoot = Join-Path $env:LOCALAPPDATA 'Programs\GameBuddy'
$dataRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\data'
$operationalRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\operational'
$ebwebview = Join-Path $dataRoot 'EBWebView'
$tauriOrphan = Join-Path $env:LOCALAPPDATA 'com.gamebuddy.tauri-spike'
$registrationKey = 'HKCU:\Software\GameBuddy\Registration\v1'
$arpKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy'
$legacyArpKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy.Setup'
$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$legacyShortcut = Get-LegacyShortcutName
$removalMarker = Join-Path $env:LOCALAPPDATA 'GameBuddy\uninstall-removal-complete.txt'

try {
    Write-VerifyLog ('verify_start user=' + (whoami) + ' session=' + (Get-Process -Id $PID).SessionId + ' setup=' + $SetupPath)

    # Clean-machine premise.
    $dotnetCommand = Get-Command dotnet -ErrorAction SilentlyContinue
    Add-Check 'premise' 'dotnet_absent_from_path' ($null -eq $dotnetCommand) $(if ($null -eq $dotnetCommand) { 'absent' } else { $dotnetCommand.Source })
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    Add-Check 'premise' 'node_absent_from_path' ($null -eq $nodeCommand) $(if ($null -eq $nodeCommand) { 'absent' } else { $nodeCommand.Source })
    $sacState = 'unavailable'
    try { $sacState = [string](Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop).VerifiedAndReputablePolicyState } catch { $sacState = 'unavailable' }
    Add-Check 'premise' 'sac_policy_state_read_only' ([bool]$sacState) ('sac=' + $sacState)

    Add-Check 'premise' 'program_root_absent' (-not (Test-Path -LiteralPath $programRoot)) $programRoot
    Add-Check 'premise' 'registration_absent' (-not (Test-RegKey $registrationKey)) $registrationKey
    Add-Check 'premise' 'arp_absent' (-not (Test-RegKey $arpKey) -and -not (Test-RegKey $legacyArpKey)) ('arpEntries=' + ((Get-GameBuddyArpEntries) -join ','))
    Add-Check 'premise' 'shortcuts_absent' (-not (Test-Path -LiteralPath (Join-Path $desktop 'GameBuddy.lnk')) -and -not (Test-Path -LiteralPath (Join-Path $desktop $legacyShortcut)) -and -not (Test-Path -LiteralPath (Join-Path $startMenu 'GameBuddy.lnk'))) 'desktop+startmenu'
    Add-Check 'premise' 'data_and_operational_absent' (-not (Test-Path -LiteralPath $dataRoot) -and -not (Test-Path -LiteralPath $operationalRoot)) ('data=' + (Test-Path -LiteralPath $dataRoot) + ' operational=' + (Test-Path -LiteralPath $operationalRoot))
    Add-Check 'premise' 'tauri_identifier_orphan_absent' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan

    # Copy installer to guest local disk and run setup-rs install CLI.
    $localSetup = 'C:\GameBuddy.Setup.exe'
    Copy-Item -LiteralPath $SetupPath -Destination $localSetup -Force -ErrorAction Stop
    $installArgs = @('install')
    if (-not [string]::IsNullOrWhiteSpace($Version)) { $installArgs += @('--version', $Version) }
    $install = Invoke-SetupProcess -FilePath $localSetup -Arguments $installArgs
    Add-Check 'install' 'exit_code_zero' ($install.exit -eq 0) ('exit=' + $install.exit + ' stderr=' + $install.stderr)
    Add-Check 'install' 'reported_installer_ok' ($install.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $install.stdout)

    # Layout.
    Add-Check 'layout' 'program_root_created' (Test-Path -LiteralPath $programRoot -PathType Container) $programRoot
    $launcherPath = Join-Path $programRoot 'GameBuddy.Desktop.exe'
    $launcherPresent = Test-Path -LiteralPath $launcherPath -PathType Leaf
    Add-Check 'layout' 'launcher_present' $launcherPresent $launcherPath
    if ($launcherPresent) {
        $launcherSize = (Get-Item -LiteralPath $launcherPath).Length
        $launcherHash = Get-Sha256Hex -Path $launcherPath
        $expectedOk = $true
        $detail = 'bytes=' + $launcherSize + ' sha256=' + $launcherHash
        if (-not [string]::IsNullOrWhiteSpace($ExpectedLauncherSha256)) {
            $expectedOk = ($launcherHash -eq $ExpectedLauncherSha256.ToLowerInvariant())
            if ($ExpectedLauncherSize -gt 0) { $expectedOk = ($expectedOk -and ($launcherSize -eq $ExpectedLauncherSize)) }
            $detail += ' expectedBytes=' + $ExpectedLauncherSize + ' expectedSha256=' + $ExpectedLauncherSha256
        } else {
            $expectedOk = ($launcherSize -gt 1000000 -and $launcherSize -lt 10000000)
            $detail += ' tauri_size_window=1..10MB'
        }
        Add-Check 'layout' 'launcher_matches_tauri_expected' $expectedOk $detail
    } else {
        Add-Check 'layout' 'launcher_matches_tauri_expected' $false 'launcher_missing'
    }
    $pointerPath = Join-Path $programRoot 'current.json'
    $pointer = $null
    if (Test-Path -LiteralPath $pointerPath -PathType Leaf) {
        try { $pointer = Get-Content -Raw -LiteralPath $pointerPath | ConvertFrom-Json } catch { $pointer = $null }
    }
    $pointerOk = ($null -ne $pointer -and $pointer.schema -eq 'gamebuddy-host-production-current/v2' -and -not [string]::IsNullOrWhiteSpace([string]$pointer.generation))
    Add-Check 'layout' 'current_pointer_schema' $pointerOk $(if ($null -ne $pointer) { 'schema=' + $pointer.schema + ' generation=' + $pointer.generation } else { 'unreadable' })
    $generation = if ($null -ne $pointer) { [string]$pointer.generation } else { '' }
    $generationRoot = Join-Path $programRoot ('generations\' + $generation)
    Add-Check 'layout' 'generation_root_present' ($generation -ne '' -and (Test-Path -LiteralPath $generationRoot -PathType Container)) $generationRoot
    $requiredGeneration = @(
        'runtime\node.exe',
        'main.js',
        'bootstrap\entry\desktop-host-entry.internal.js',
        'host-runtime-admission.json',
        'browser\tavern\v1\index.html',
        'browser\tavern\v1\tavern-browser-artifact-manifest.json',
        'integrations\stardew\action-development\contracts\generated\action-surface.v1.json',
        'native\windows-native-helper\win-x64\gamebuddy-win-helper.exe'
    )
    $missingGeneration = @($requiredGeneration | Where-Object { -not (Test-Path -LiteralPath (Join-Path $generationRoot $_) -PathType Leaf) })
    Add-Check 'layout' 'generation_files_present' ($missingGeneration.Count -eq 0) ('examined=' + $requiredGeneration.Count + ' missing=' + ($missingGeneration -join ','))
    $uninstallerPath = Join-Path $programRoot 'uninstall\GameBuddy.Setup.exe'
    $uninstallerPresent = Test-Path -LiteralPath $uninstallerPath -PathType Leaf
    $uninstallerDetail = 'missing'
    if ($uninstallerPresent) {
        $setupInfo = Get-Item -LiteralPath $localSetup
        $copyInfo = Get-Item -LiteralPath $uninstallerPath
        $uninstallerPresent = ($copyInfo.Length -eq $setupInfo.Length)
        $uninstallerDetail = 'bytes=' + $copyInfo.Length + ' installerBytes=' + $setupInfo.Length
    }
    Add-Check 'layout' 'uninstaller_copy_present' $uninstallerPresent $uninstallerDetail
    $releasePath = Join-Path $programRoot 'release.json'
    $release = $null
    if (Test-Path -LiteralPath $releasePath -PathType Leaf) {
        try { $release = Get-Content -Raw -LiteralPath $releasePath | ConvertFrom-Json } catch { $release = $null }
    }
    $releaseOk = ($null -ne $release -and [string]$release.schema -eq 'gamebuddy-release-record/v1' -and -not [string]::IsNullOrWhiteSpace([string]$release.version))
    Add-Check 'layout' 'release_record_present' $releaseOk $(if ($null -ne $release) { 'schema=' + $release.schema + ' version=' + $release.version } else { 'missing_or_unreadable' })
    $dotnetSidecars = @(Get-ChildItem -LiteralPath $programRoot -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -match '^GameBuddy\.Desktop\.(dll|deps\.json|runtimeconfig\.json)$' -or $_.Extension -ieq '.dll'
        })
    $uninstallSidecars = @(Get-ChildItem -LiteralPath (Join-Path $programRoot 'uninstall') -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -match '^GameBuddy\.Setup\.(dll|deps\.json|runtimeconfig\.json)$' -or $_.Extension -ieq '.dll'
        })
    Add-Check 'layout' 'no_dotnet_runtime_sidecars' ($dotnetSidecars.Count -eq 0 -and $uninstallSidecars.Count -eq 0) ('root=' + (($dotnetSidecars | ForEach-Object { $_.Name }) -join ',') + ' uninstall=' + (($uninstallSidecars | ForEach-Object { $_.Name }) -join ','))

    # Registration and ARP.
    $markerSchema = Get-RegValue -KeyPath $registrationKey -Name 'schema'
    $markerRoot = Get-RegValue -KeyPath $registrationKey -Name 'programRoot'
    Add-Check 'registration' 'current_user_marker_matches_program_root' ($markerSchema -eq 'gamebuddy-windows-root-registration/v1' -and $markerRoot -ieq $programRoot) ('schema=' + $markerSchema + ' programRoot=' + $markerRoot)
    $arpDisplayName = Get-RegValue -KeyPath $arpKey -Name 'DisplayName'
    $arpPublisher = Get-RegValue -KeyPath $arpKey -Name 'Publisher'
    $arpVersion = Get-RegValue -KeyPath $arpKey -Name 'DisplayVersion'
    $arpLocation = Get-RegValue -KeyPath $arpKey -Name 'InstallLocation'
    $arpUninstall = Get-RegValue -KeyPath $arpKey -Name 'UninstallString'
    $expectedUninstall = '"' + $uninstallerPath + '" --uninstall'
    $expectedVersion = if (-not [string]::IsNullOrWhiteSpace($Version)) { $Version } elseif ($null -ne $release) { [string]$release.version } else { '' }
    $arpOk = ($arpDisplayName -eq 'GameBuddy' -and $arpPublisher -eq 'GameBuddy' -and $arpLocation -ieq $programRoot -and $arpUninstall -eq $expectedUninstall -and ($expectedVersion -eq '' -or $arpVersion -eq $expectedVersion))
    Add-Check 'registration' 'add_remove_entry_values' $arpOk ('name=' + $arpDisplayName + ' publisher=' + $arpPublisher + ' version=' + $arpVersion + ' location=' + $arpLocation + ' uninstall=' + $arpUninstall + ' expectedVersion=' + $expectedVersion)
    $arpEntries = @(Get-GameBuddyArpEntries)
    Add-Check 'registration' 'single_gamebuddy_arp_entry' ($arpEntries.Count -eq 1 -and $arpEntries[0] -eq 'GameBuddy') ('entries=' + ($arpEntries -join ','))
    Add-Check 'registration' 'legacy_arp_key_absent' (-not (Test-RegKey $legacyArpKey)) $legacyArpKey

    # Shortcuts.
    $desktopLnk = Join-Path $desktop 'GameBuddy.lnk'
    $startMenuLnk = Join-Path $startMenu 'GameBuddy.lnk'
    $desktopTarget = Get-ShortcutTarget -Path $desktopLnk
    $startMenuTarget = Get-ShortcutTarget -Path $startMenuLnk
    $expectedTarget = $launcherPath
    Add-Check 'shortcut' 'desktop_gamebuddy_lnk_target' ($desktopTarget -ieq $expectedTarget) ('target=' + $desktopTarget + ' expected=' + $expectedTarget)
    Add-Check 'shortcut' 'start_menu_gamebuddy_lnk_target' ($startMenuTarget -ieq $expectedTarget) ('target=' + $startMenuTarget + ' expected=' + $expectedTarget)
    $legacyDesktop = Join-Path $desktop $legacyShortcut
    $legacyStartMenu = Join-Path $startMenu $legacyShortcut
    Add-Check 'shortcut' 'legacy_dotnet_lnk_absent' (-not (Test-Path -LiteralPath $legacyDesktop) -and -not (Test-Path -LiteralPath $legacyStartMenu)) ('desktop=' + (Test-Path -LiteralPath $legacyDesktop) + ' startmenu=' + (Test-Path -LiteralPath $legacyStartMenu))

    # Interactive Session 2 Tauri GUI + Host checks.
    $session2ResultPath = Join-Path $Share 'session2-result.json'
    Invoke-Session2ProbeTask -ProbePath $Session2Probe -ResultPath $session2ResultPath -ProgramRoot $programRoot -Mode 'clean'
    Merge-Session2Result -ResultPath $session2ResultPath

    $postProbeInstalled = @(Get-CimInstance Win32_Process | Where-Object {
            $_.Name -ne 'powershell.exe' -and (
                ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($programRoot, [System.StringComparison]::OrdinalIgnoreCase)) -or
                ($_.CommandLine -and $_.CommandLine.IndexOf($programRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                ($_.CommandLine -and $_.CommandLine.IndexOf($ebwebview, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            )
        })
    Add-Check 'post' 'no_installed_processes_orphaned' ($postProbeInstalled.Count -eq 0) ('count=' + $postProbeInstalled.Count + ' names=' + (($postProbeInstalled | ForEach-Object { $_.Name + ':' + $_.ProcessId }) -join ','))
    $hostExitDir = Join-Path $operationalRoot 'host-exit'
    $hostExitCount = if (Test-Path -LiteralPath $hostExitDir) { @(Get-ChildItem -LiteralPath $hostExitDir -Filter 'host-exit-*.json' -File -ErrorAction SilentlyContinue).Count } else { 0 }
    Add-Check 'post' 'zero_host_exit_crash_records' ($hostExitCount -eq 0) ('count=' + $hostExitCount)
    Add-Check 'post' 'ebwebview_under_data_exists' (Test-Path -LiteralPath $ebwebview -PathType Container) $ebwebview
    Add-Check 'post' 'tauri_identifier_orphan_absent_after_gui' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan

    # Standard --uninstall keeps data/ and EBWebView.
    $dataManifestBefore = Get-DataManifest -DataRoot $dataRoot -EbWebView $ebwebview
    $ebFileCountBefore = Get-DirectoryFileCount -Path $ebwebview
    $dataExistsBefore = Test-Path -LiteralPath $dataRoot -PathType Container
    Add-Check 'pre_uninstall' 'data_root_and_ebwebview_present' ($dataExistsBefore -and $ebFileCountBefore -gt 0) ('data=' + $dataExistsBefore + ' ebwebviewFiles=' + $ebFileCountBefore + ' manifestLength=' + $dataManifestBefore.Length)
    $uninstall = Invoke-SetupProcess -FilePath $uninstallerPath -Arguments @('--uninstall')
    Add-Check 'uninstall' 'exit_code_zero' ($uninstall.exit -eq 0) ('exit=' + $uninstall.exit + ' stderr=' + $uninstall.stderr)
    Add-Check 'uninstall' 'reported_installer_ok' ($uninstall.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $uninstall.stdout)
    Add-Check 'uninstall' 'scheduled_strategy_reported' ($uninstall.stdout -match 'uninstall_strategy:scheduled') ('stdout=' + $uninstall.stdout)
    for ($attempt = 0; $attempt -lt 120; $attempt += 1) {
        if (-not (Test-Path -LiteralPath $programRoot)) {
            if ((Test-Path -LiteralPath $removalMarker) -and ((Get-Content -LiteralPath $removalMarker -TotalCount 1 -ErrorAction SilentlyContinue) -eq 'removed')) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    Add-Check 'uninstall' 'program_root_removed' (-not (Test-Path -LiteralPath $programRoot)) $programRoot
    $markerFirst = if (Test-Path -LiteralPath $removalMarker) { [string](Get-Content -LiteralPath $removalMarker -TotalCount 1 -ErrorAction SilentlyContinue) } else { '' }
    Add-Check 'uninstall' 'removal_marker_removed' ($markerFirst -eq 'removed') ('marker=' + $markerFirst)
    Add-Check 'uninstall' 'registration_and_arp_removed' (-not (Test-RegKey $registrationKey) -and -not (Test-RegKey $arpKey) -and -not (Test-RegKey $legacyArpKey) -and @(Get-GameBuddyArpEntries).Count -eq 0) ('marker=' + (Test-RegKey $registrationKey) + ' arp=' + ((Get-GameBuddyArpEntries) -join ','))
    Add-Check 'uninstall' 'shortcuts_removed' (-not (Test-Path -LiteralPath $desktopLnk) -and -not (Test-Path -LiteralPath $startMenuLnk)) ('desktop=' + (Test-Path -LiteralPath $desktopLnk) + ' startmenu=' + (Test-Path -LiteralPath $startMenuLnk))
    $dataManifestAfter = Get-DataManifest -DataRoot $dataRoot -EbWebView $ebwebview
    $ebFileCountAfter = Get-DirectoryFileCount -Path $ebwebview
    $uninstallKeeps = ((Test-Path -LiteralPath $dataRoot -PathType Container) -and (Test-Path -LiteralPath $ebwebview -PathType Container) -and $ebFileCountAfter -gt 0 -and $dataManifestAfter -eq $dataManifestBefore)
    Add-Check 'uninstall' 'data_and_ebwebview_preserved' $uninstallKeeps ('data=' + (Test-Path -LiteralPath $dataRoot) + ' ebwebview=' + (Test-Path -LiteralPath $ebwebview) + ' ebFiles=' + $ebFileCountAfter + ' manifestUnchanged=' + ($dataManifestAfter -eq $dataManifestBefore))
    Add-Check 'uninstall' 'tauri_identifier_orphan_absent' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan

    # Reinstall over preserved data, then --uninstall --purge removes data + EBWebView and leaves no identifier orphan.
    $reinstall = Invoke-SetupProcess -FilePath $localSetup -Arguments $installArgs
    Add-Check 'reinstall' 'exit_code_zero' ($reinstall.exit -eq 0) ('exit=' + $reinstall.exit + ' stderr=' + $reinstall.stderr)
    Add-Check 'reinstall' 'reported_installer_ok' ($reinstall.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $reinstall.stdout)
    Add-Check 'reinstall' 'program_root_restored' (Test-Path -LiteralPath $programRoot -PathType Container) $programRoot
    $ebFileCountReinstall = Get-DirectoryFileCount -Path $ebwebview
    $dataManifestReinstall = Get-DataManifest -DataRoot $dataRoot -EbWebView $ebwebview
    Add-Check 'reinstall' 'preserved_data_and_ebwebview_intact' ((Test-Path -LiteralPath $ebwebview -PathType Container) -and $ebFileCountReinstall -gt 0 -and $dataManifestReinstall -eq $dataManifestBefore) ('ebFiles=' + $ebFileCountReinstall + ' manifestUnchanged=' + ($dataManifestReinstall -eq $dataManifestBefore))

    $uninstallerPath = Join-Path $programRoot 'uninstall\GameBuddy.Setup.exe'
    $purge = Invoke-SetupProcess -FilePath $uninstallerPath -Arguments @('--uninstall', '--purge')
    Add-Check 'purge' 'exit_code_zero' ($purge.exit -eq 0) ('exit=' + $purge.exit + ' stderr=' + $purge.stderr)
    Add-Check 'purge' 'reported_installer_ok' ($purge.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $purge.stdout)
    Add-Check 'purge' 'scheduled_strategy_reported' ($purge.stdout -match 'uninstall_strategy:scheduled') ('stdout=' + $purge.stdout)
    for ($attempt = 0; $attempt -lt 120; $attempt += 1) {
        if (-not (Test-Path -LiteralPath $programRoot) -and -not (Test-Path -LiteralPath $dataRoot)) {
            if ((Test-Path -LiteralPath $removalMarker) -and ((Get-Content -LiteralPath $removalMarker -TotalCount 1 -ErrorAction SilentlyContinue) -eq 'removed')) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    Add-Check 'purge' 'program_root_removed' (-not (Test-Path -LiteralPath $programRoot)) $programRoot
    $purgeMarkerFirst = if (Test-Path -LiteralPath $removalMarker) { [string](Get-Content -LiteralPath $removalMarker -TotalCount 1 -ErrorAction SilentlyContinue) } else { '' }
    Add-Check 'purge' 'removal_marker_removed' ($purgeMarkerFirst -eq 'removed') ('marker=' + $purgeMarkerFirst)
    Add-Check 'purge' 'registration_and_arp_removed' (-not (Test-RegKey $registrationKey) -and -not (Test-RegKey $arpKey) -and -not (Test-RegKey $legacyArpKey) -and @(Get-GameBuddyArpEntries).Count -eq 0) ('marker=' + (Test-RegKey $registrationKey) + ' arp=' + ((Get-GameBuddyArpEntries) -join ','))
    Add-Check 'purge' 'shortcuts_removed' (-not (Test-Path -LiteralPath $desktopLnk) -and -not (Test-Path -LiteralPath $startMenuLnk) -and -not (Test-Path -LiteralPath (Join-Path $desktop $legacyShortcut)) -and -not (Test-Path -LiteralPath (Join-Path $startMenu $legacyShortcut))) 'desktop+startmenu'
    Add-Check 'purge' 'data_root_removed' (-not (Test-Path -LiteralPath $dataRoot)) $dataRoot
    Add-Check 'purge' 'ebwebview_removed' (-not (Test-Path -LiteralPath $ebwebview)) $ebwebview
    Add-Check 'purge' 'tauri_identifier_orphan_absent' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan
    $postPurgeProcesses = @(Get-CimInstance Win32_Process | Where-Object {
            $_.Name -ne 'powershell.exe' -and (
                ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($programRoot, [System.StringComparison]::OrdinalIgnoreCase)) -or
                ($_.CommandLine -and $_.CommandLine.IndexOf($ebwebview, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            )
        })
    Add-Check 'purge' 'no_orphan_processes' ($postPurgeProcesses.Count -eq 0) ('count=' + $postPurgeProcesses.Count + ' names=' + (($postPurgeProcesses | ForEach-Object { $_.Name + ':' + $_.ProcessId }) -join ','))
} catch {
    Add-Check 'verify' 'completed_without_exception' $false $_.Exception.Message
}

$failing = @($script:Failing | ForEach-Object { [string]$_ })
$checks = @($script:CheckLines | ForEach-Object { [string]$_ })
$summary = [ordered]@{
    schema = 'gamebuddy-sandbox-result/v1'
    productChecks = $checks.Count
    failingCount = $failing.Count
    failing = $failing
    checks = $checks
    ok = ($checks.Count -gt 0 -and $failing.Count -eq 0)
}
try {
    $summary | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Share 'sandbox-result.json') -Encoding UTF8
    $checks | Set-Content -LiteralPath (Join-Path $Share 'sandbox-result.txt') -Encoding UTF8
} catch {
    Write-Host ('result_write_failed:' + $_.Exception.Message)
}
Write-Host ('TAURI CLEAN VERDICT: ' + ($(if ($summary.ok) { 'PASS' } else { 'FAIL' })) + ' (' + $checks.Count + ' checks, ' + $failing.Count + ' failing)')
if ($summary.ok) { exit 0 } else { exit 1 }
