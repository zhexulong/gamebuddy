param(
    [Parameter(Mandatory = $true)][string]$Share,
    [Parameter(Mandatory = $true)][string]$SetupPath,
    [Parameter(Mandatory = $true)][string]$Session2Probe,
    [string]$Version,
    [string]$ExpectedLauncherSha256,
    [int]$ExpectedLauncherSize = 0,
    [string]$LegacyVersion = '0.0.99-legacy.1'
)

$ErrorActionPreference = 'Stop'
$script:CheckLines = New-Object System.Collections.ArrayList
$script:Failing = New-Object System.Collections.ArrayList

function Write-UpgradeLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Message
    try { Add-Content -LiteralPath (Join-Path $Share 'tauri-upgrade.log') -Value $line -Encoding ASCII } catch { }
}

function Add-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Category,
        [Parameter(Mandatory = $true)][string]$Check,
        [Parameter(Mandatory = $true)][bool]$Ok,
        [string]$Detail = ''
    )
    $value = if ($Ok) { if ([string]::IsNullOrWhiteSpace($Detail)) { 'ok' } else { 'ok:' + $Detail } } else { if ([string]::IsNullOrWhiteSpace($Detail)) { 'FAIL' } else { 'FAIL:' + $Detail } }
    $line = '[' + $Category + '] ' + $Check + ' | ' + $value
    [void]$script:CheckLines.Add($line)
    if (-not $Ok) { [void]$script:Failing.Add($line) }
    Write-UpgradeLog $line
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

function Invoke-Session2ProbeTask {
    param(
        [Parameter(Mandatory = $true)][string]$ProbePath,
        [Parameter(Mandatory = $true)][string]$ResultPath,
        [Parameter(Mandatory = $true)][string]$ProgramRoot,
        [string]$Mode = 'boot'
    )
    $taskName = 'GameBuddy-Tauri-Upgrade-Session2-' + [Guid]::NewGuid().ToString('N')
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
                Write-UpgradeLog ('session2_task_ready_without_result lastResult=' + $(if ($null -ne $info) { $info.LastTaskResult } else { 'unknown' }))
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
        Add-Check 'session2' ([string]$check.id) ($check.status -eq 'passed') ([string]$check.detail)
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
$launcherPath = Join-Path $programRoot 'GameBuddy.Desktop.exe'
$contextDbPath = Join-Path $dataRoot 'context.db'
$draftPath = Join-Path $dataRoot 'drafts\unsent-chat.txt'
$identityPath = Join-Path $dataRoot 'deployment-identity.json'
$manifestPath = Join-Path $operationalRoot 'deployment-manifest.json'
$profilePath = Join-Path $dataRoot 'profile.json'
$memoryPath = Join-Path $dataRoot 'memory\durable-entry.json'

try {
    Write-UpgradeLog ('upgrade_verify_start user=' + (whoami) + ' session=' + (Get-Process -Id $PID).SessionId + ' setup=' + $SetupPath)

    # Legacy .NET baseline state before the in-place upgrade.
    $legacyPresent = Test-Path -LiteralPath $launcherPath -PathType Leaf
    $legacySize = if ($legacyPresent) { (Get-Item -LiteralPath $launcherPath).Length } else { 0 }
    Add-Check 'legacy_baseline' 'program_root_and_dotnet_launcher_present' ($legacyPresent -and $legacySize -gt 10000000) ('programRoot=' + (Test-Path -LiteralPath $programRoot) + ' launcherBytes=' + $legacySize)
    $pointerPath = Join-Path $programRoot 'current.json'
    $pointer = $null
    if (Test-Path -LiteralPath $pointerPath -PathType Leaf) {
        try { $pointer = Get-Content -Raw -LiteralPath $pointerPath | ConvertFrom-Json } catch { $pointer = $null }
    }
    $generation = if ($null -ne $pointer) { [string]$pointer.generation } else { '' }
    Add-Check 'legacy_baseline' 'current_pointer_schema' ($null -ne $pointer -and $pointer.schema -eq 'gamebuddy-host-production-current/v2' -and $generation -ne '') $(if ($null -ne $pointer) { 'schema=' + $pointer.schema + ' generation=' + $generation } else { 'unreadable' })
    $legacyLnk = Join-Path $desktop $legacyShortcut
    $legacyLnkTarget = Get-ShortcutTarget -Path $legacyLnk
    Add-Check 'legacy_baseline' 'legacy_dotnet_lnk_present' ($legacyLnkTarget -ieq $launcherPath) ('target=' + $legacyLnkTarget)
    $baselineArpVersion = Get-RegValue -KeyPath $arpKey -Name 'DisplayVersion'
    $baselineArpEntries = @(Get-GameBuddyArpEntries)
    Add-Check 'legacy_baseline' 'legacy_hkcu_arp_and_duplicate_fixture' ($baselineArpVersion -eq $LegacyVersion -and (Test-RegKey $legacyArpKey) -and $baselineArpEntries.Contains('GameBuddy') -and $baselineArpEntries.Contains('GameBuddy.Setup')) ('version=' + $baselineArpVersion + ' entries=' + ($baselineArpEntries -join ','))

    $seedPaths = @($contextDbPath, $draftPath, $identityPath, $manifestPath, $profilePath, $memoryPath)
    $seedHashesBefore = @{}
    $missingSeedBefore = New-Object System.Collections.ArrayList
    foreach ($path in $seedPaths) {
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $seedHashesBefore[$path] = Get-Sha256Hex -Path $path
        } else {
            [void]$missingSeedBefore.Add($path)
        }
    }
    $seedDetailBefore = @($seedPaths | ForEach-Object { (Split-Path -Leaf $_) + '=' + $(if ($seedHashesBefore.ContainsKey($_)) { $seedHashesBefore[$_] } else { 'missing' }) })
    Add-Check 'legacy_baseline' 'seeded_context_draft_identity_present' ($missingSeedBefore.Count -eq 0) ('examined=' + $seedPaths.Count + ' missing=' + ($missingSeedBefore -join ',') + ' ' + ($seedDetailBefore -join ' '))
    $identityBefore = if (Test-Path -LiteralPath $identityPath) { Get-Content -Raw -LiteralPath $identityPath | ConvertFrom-Json } else { $null }
    Add-Check 'legacy_baseline' 'deployment_identity_schema' ($null -ne $identityBefore -and $identityBefore.schemaVersion -eq 'gamebuddy-deployment-identity/v1' -and $identityBefore.continuityId -match '^continuity-' -and $identityBefore.companionId -match '^companion-' -and $identityBefore.playerId -match '^player-' -and [int]$identityBefore.authorityGeneration -eq 1) $(if ($null -ne $identityBefore) { 'schemaVersion=' + $identityBefore.schemaVersion + ' continuityId=' + $identityBefore.continuityId + ' companionId=' + $identityBefore.companionId + ' playerId=' + $identityBefore.playerId + ' authorityGeneration=' + $identityBefore.authorityGeneration } else { 'unreadable' })

    # In-place Tauri setup-rs install over the legacy installation.
    $localSetup = 'C:\GameBuddy.Setup.exe'
    Copy-Item -LiteralPath $SetupPath -Destination $localSetup -Force -ErrorAction Stop
    $installArgs = @('install')
    if (-not [string]::IsNullOrWhiteSpace($Version)) { $installArgs += @('--version', $Version) }
    $install = Invoke-SetupProcess -FilePath $localSetup -Arguments $installArgs
    Add-Check 'upgrade_install' 'exit_code_zero' ($install.exit -eq 0) ('exit=' + $install.exit + ' stderr=' + $install.stderr)
    Add-Check 'upgrade_install' 'reported_installer_ok' ($install.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $install.stdout)

    # New Tauri launcher replaces old .NET binary; no legacy .NET runtime sidecars remain.
    $newLauncherPresent = Test-Path -LiteralPath $launcherPath -PathType Leaf
    $newLauncherSize = if ($newLauncherPresent) { (Get-Item -LiteralPath $launcherPath).Length } else { 0 }
    $newLauncherHash = if ($newLauncherPresent) { Get-Sha256Hex -Path $launcherPath } else { '' }
    $launcherExpected = $true
    if (-not [string]::IsNullOrWhiteSpace($ExpectedLauncherSha256)) {
        $launcherExpected = ($newLauncherHash -eq $ExpectedLauncherSha256.ToLowerInvariant() -and ($ExpectedLauncherSize -le 0 -or $newLauncherSize -eq $ExpectedLauncherSize))
    } else {
        $launcherExpected = ($newLauncherSize -gt 1000000 -and $newLauncherSize -lt 10000000)
    }
    $replaced = ($newLauncherPresent -and $newLauncherSize -ne $legacySize -and $launcherExpected)
    Add-Check 'upgrade_layout' 'dotnet_launcher_replaced_by_tauri_shell' $replaced ('legacyBytes=' + $legacySize + ' bytes=' + $newLauncherSize + ' sha256=' + $newLauncherHash + ' expectedBytes=' + $ExpectedLauncherSize + ' expectedSha256=' + $ExpectedLauncherSha256)
    $dotnetSidecars = @(Get-ChildItem -LiteralPath $programRoot -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -match '^GameBuddy\.Desktop\.(dll|deps\.json|runtimeconfig\.json)$' -or $_.Extension -ieq '.dll'
        })
    $uninstallSidecars = @(Get-ChildItem -LiteralPath (Join-Path $programRoot 'uninstall') -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -match '^GameBuddy\.Setup\.(dll|deps\.json|runtimeconfig\.json)$' -or $_.Extension -ieq '.dll'
        })
    Add-Check 'upgrade_layout' 'old_dotnet_dlls_and_sidecars_cleaned' ($dotnetSidecars.Count -eq 0 -and $uninstallSidecars.Count -eq 0) ('root=' + (($dotnetSidecars | ForEach-Object { $_.Name }) -join ',') + ' uninstall=' + (($uninstallSidecars | ForEach-Object { $_.Name }) -join ','))
    $pointerAfter = $null
    if (Test-Path -LiteralPath $pointerPath -PathType Leaf) {
        try { $pointerAfter = Get-Content -Raw -LiteralPath $pointerPath | ConvertFrom-Json } catch { $pointerAfter = $null }
    }
    $generationAfter = if ($null -ne $pointerAfter) { [string]$pointerAfter.generation } else { '' }
    $generationRootAfter = Join-Path $programRoot ('generations\' + $generationAfter)
    $requiredGeneration = @('runtime\node.exe', 'main.js', 'bootstrap\entry\desktop-host-entry.internal.js', 'host-runtime-admission.json', 'browser\tavern\v1\index.html', 'native\windows-native-helper\win-x64\gamebuddy-win-helper.exe')
    $missingGeneration = @($requiredGeneration | Where-Object { -not (Test-Path -LiteralPath (Join-Path $generationRootAfter $_) -PathType Leaf) })
    Add-Check 'upgrade_layout' 'current_pointer_and_generation_intact' ($null -ne $pointerAfter -and $pointerAfter.schema -eq 'gamebuddy-host-production-current/v2' -and $generationAfter -ne '' -and $missingGeneration.Count -eq 0) ('before=' + $generation + ' generation=' + $generationAfter + ' missing=' + ($missingGeneration -join ','))
    $uninstallerPath = Join-Path $programRoot 'uninstall\GameBuddy.Setup.exe'
    $uninstallerOk = $false
    $uninstallerDetail = 'missing'
    if (Test-Path -LiteralPath $uninstallerPath -PathType Leaf) {
        $setupInfo = Get-Item -LiteralPath $localSetup
        $copyInfo = Get-Item -LiteralPath $uninstallerPath
        $uninstallerOk = ($copyInfo.Length -eq $setupInfo.Length)
        $uninstallerDetail = 'bytes=' + $copyInfo.Length + ' tauriInstallerBytes=' + $setupInfo.Length
    }
    Add-Check 'upgrade_layout' 'uninstaller_updated_to_tauri_installer' $uninstallerOk $uninstallerDetail
    $releasePath = Join-Path $programRoot 'release.json'
    $release = $null
    if (Test-Path -LiteralPath $releasePath -PathType Leaf) {
        try { $release = Get-Content -Raw -LiteralPath $releasePath | ConvertFrom-Json } catch { $release = $null }
    }
    $releaseOk = ($null -ne $release -and [string]$release.schema -eq 'gamebuddy-release-record/v1')
    Add-Check 'upgrade_layout' 'release_record_present' $releaseOk $(if ($null -ne $release) { 'version=' + $release.version } else { 'missing' })

    # Registration, ARP cleanup, and shortcut migration.
    $markerSchema = Get-RegValue -KeyPath $registrationKey -Name 'schema'
    $markerRoot = Get-RegValue -KeyPath $registrationKey -Name 'programRoot'
    Add-Check 'upgrade_registration' 'current_user_marker_matches_program_root' ($markerSchema -eq 'gamebuddy-windows-root-registration/v1' -and $markerRoot -ieq $programRoot) ('schema=' + $markerSchema + ' programRoot=' + $markerRoot)
    $arpDisplayName = Get-RegValue -KeyPath $arpKey -Name 'DisplayName'
    $arpPublisher = Get-RegValue -KeyPath $arpKey -Name 'Publisher'
    $arpVersion = Get-RegValue -KeyPath $arpKey -Name 'DisplayVersion'
    $arpLocation = Get-RegValue -KeyPath $arpKey -Name 'InstallLocation'
    $arpUninstall = Get-RegValue -KeyPath $arpKey -Name 'UninstallString'
    $expectedVersion = if (-not [string]::IsNullOrWhiteSpace($Version)) { $Version } elseif ($null -ne $release) { [string]$release.version } else { '' }
    $expectedUninstall = '"' + $uninstallerPath + '" --uninstall'
    $arpOk = ($arpDisplayName -eq 'GameBuddy' -and $arpPublisher -eq 'GameBuddy' -and $arpLocation -ieq $programRoot -and $arpUninstall -eq $expectedUninstall -and $arpVersion -ne $LegacyVersion -and ($expectedVersion -eq '' -or $arpVersion -eq $expectedVersion))
    Add-Check 'upgrade_registration' 'add_remove_entry_values_updated' $arpOk ('name=' + $arpDisplayName + ' publisher=' + $arpPublisher + ' version=' + $arpVersion + ' legacyVersion=' + $LegacyVersion + ' location=' + $arpLocation + ' uninstall=' + $arpUninstall)
    $arpEntriesAfter = @(Get-GameBuddyArpEntries)
    Add-Check 'upgrade_registration' 'duplicate_legacy_arp_and_stale_entries_cleaned' ($arpEntriesAfter.Count -eq 1 -and $arpEntriesAfter[0] -eq 'GameBuddy' -and -not (Test-RegKey $legacyArpKey)) ('entries=' + ($arpEntriesAfter -join ',') + ' legacyKeyPresent=' + (Test-RegKey $legacyArpKey))
    $umStart = Join-Path $startMenu 'GameBuddy.lnk'
    $umDesktop = Join-Path $desktop 'GameBuddy.lnk'
    $desktopTarget = Get-ShortcutTarget -Path $umDesktop
    $startTarget = Get-ShortcutTarget -Path $umStart
    $legacyDesktop = Join-Path $desktop $legacyShortcut
    $legacyStart = Join-Path $startMenu $legacyShortcut
    Add-Check 'upgrade_shortcut' 'gamebuddy_lnk_targets_tauri_launcher' ($desktopTarget -ieq $launcherPath -and $startTarget -ieq $launcherPath) ('desktopTarget=' + $desktopTarget + ' startmenuTarget=' + $startTarget)
    Add-Check 'upgrade_shortcut' 'legacy_dotnet_lnk_cleaned' (-not (Test-Path -LiteralPath $legacyDesktop) -and -not (Test-Path -LiteralPath $legacyStart)) ('desktop=' + (Test-Path -LiteralPath $legacyDesktop) + ' startmenu=' + (Test-Path -LiteralPath $legacyStart))

    # Durable user data preserved byte-for-byte across the in-place upgrade.
    $changedAfterInstall = @()
    foreach ($path in $seedPaths) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or (Get-Sha256Hex -Path $path) -ne $seedHashesBefore[$path]) { $changedAfterInstall += $path }
    }
    Add-Check 'upgrade_data' 'context_draft_identity_and_seed_files_preserved' ($changedAfterInstall.Count -eq 0) ('examined=' + $seedPaths.Count + ' changed=' + ($changedAfterInstall -join ','))
    Add-Check 'upgrade_data' 'context_db_preserved' ((Test-Path -LiteralPath $contextDbPath) -and (Get-Sha256Hex -Path $contextDbPath) -eq $seedHashesBefore[$contextDbPath]) ('sha256=' + $(if (Test-Path -LiteralPath $contextDbPath) { Get-Sha256Hex -Path $contextDbPath } else { 'missing' }))
    Add-Check 'upgrade_data' 'unsent_draft_preserved' ((Test-Path -LiteralPath $draftPath) -and (Get-Sha256Hex -Path $draftPath) -eq $seedHashesBefore[$draftPath]) ('sha256=' + $(if (Test-Path -LiteralPath $draftPath) { Get-Sha256Hex -Path $draftPath } else { 'missing' }))
    Add-Check 'upgrade_data' 'deployment_identity_preserved' ((Test-Path -LiteralPath $identityPath) -and (Get-Sha256Hex -Path $identityPath) -eq $seedHashesBefore[$identityPath]) ('sha256=' + $(if (Test-Path -LiteralPath $identityPath) { Get-Sha256Hex -Path $identityPath } else { 'missing' }))
    Add-Check 'upgrade_data' 'deployment_manifest_preserved' ((Test-Path -LiteralPath $manifestPath) -and (Get-Sha256Hex -Path $manifestPath) -eq $seedHashesBefore[$manifestPath]) ('sha256=' + $(if (Test-Path -LiteralPath $manifestPath) { Get-Sha256Hex -Path $manifestPath } else { 'missing' }))

    # New Tauri GUI boot in Session 2 with fresh Host discovery HTTP 200 and zero crash records.
    $session2ResultPath = Join-Path $Share 'session2-result.json'
    Invoke-Session2ProbeTask -ProbePath $Session2Probe -ResultPath $session2ResultPath -ProgramRoot $programRoot -Mode 'boot'
    Merge-Session2Result -ResultPath $session2ResultPath

    $changedAfterBoot = @()
    foreach ($path in $seedPaths) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or (Get-Sha256Hex -Path $path) -ne $seedHashesBefore[$path]) { $changedAfterBoot += $path }
    }
    Add-Check 'upgrade_after_boot' 'seeded_context_draft_identity_preserved_after_host_boot' ($changedAfterBoot.Count -eq 0) ('examined=' + $seedPaths.Count + ' changed=' + ($changedAfterBoot -join ','))
    $hostExitDir = Join-Path $operationalRoot 'host-exit'
    $hostExitCount = if (Test-Path -LiteralPath $hostExitDir) { @(Get-ChildItem -LiteralPath $hostExitDir -Filter 'host-exit-*.json' -File -ErrorAction SilentlyContinue).Count } else { 0 }
    Add-Check 'upgrade_after_boot' 'zero_host_exit_crash_records' ($hostExitCount -eq 0) ('count=' + $hostExitCount)
    Add-Check 'upgrade_after_boot' 'ebwebview_under_data_root_created' (Test-Path -LiteralPath $ebwebview -PathType Container) $ebwebview
    Add-Check 'upgrade_after_boot' 'tauri_identifier_orphan_absent' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan
    $postProbeInstalled = @(Get-CimInstance Win32_Process | Where-Object {
            $_.Name -ne 'powershell.exe' -and (
                ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($programRoot, [System.StringComparison]::OrdinalIgnoreCase)) -or
                ($_.CommandLine -and $_.CommandLine.IndexOf($programRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                ($_.CommandLine -and $_.CommandLine.IndexOf($ebwebview, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            )
        })
    Add-Check 'upgrade_after_boot' 'no_orphan_installed_processes' ($postProbeInstalled.Count -eq 0) ('count=' + $postProbeInstalled.Count + ' names=' + (($postProbeInstalled | ForEach-Object { $_.Name + ':' + $_.ProcessId }) -join ','))
} catch {
    Add-Check 'upgrade_verify' 'completed_without_exception' $false $_.Exception.Message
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
Write-Host ('TAURI UPGRADE VERDICT: ' + ($(if ($summary.ok) { 'PASS' } else { 'FAIL' })) + ' (' + $checks.Count + ' checks, ' + $failing.Count + ' failing)')
if ($summary.ok) { exit 0 } else { exit 1 }
