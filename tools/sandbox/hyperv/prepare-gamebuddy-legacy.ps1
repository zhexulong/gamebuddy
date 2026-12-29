param(
    [Parameter(Mandatory = $true)][string]$Share,
    [Parameter(Mandatory = $true)][string]$SetupPath,
    [string]$Version = '0.0.99-legacy.1'
)

$ErrorActionPreference = 'Stop'
$script:CheckLines = New-Object System.Collections.ArrayList
$script:Failing = New-Object System.Collections.ArrayList

function Write-PrepareLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Message
    try { Add-Content -LiteralPath (Join-Path $Share 'legacy-prepare.log') -Value $line -Encoding ASCII } catch { }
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
    Write-PrepareLog $line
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

function Write-Utf8NoBomLine {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$Text)
    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Text + "`n", $encoding)
}

function Set-CurrentUserOwner {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Owner
    )
    $acl = Get-Acl -LiteralPath $Path
    if ($acl.Owner -ieq $Owner) { return }
    $output = & icacls $Path /setowner $Owner 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw ('icacls_setowner_failed:' + $Path + ':' + $output.Trim())
    }
}

$programRoot = Join-Path $env:LOCALAPPDATA 'Programs\GameBuddy'
$dataRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\data'
$operationalRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\operational'
$presentationRoot = Join-Path $env:LOCALAPPDATA 'GameBuddy\presentation'
$tauriOrphan = Join-Path $env:LOCALAPPDATA 'com.gamebuddy.tauri-spike'
$registrationKey = 'HKCU:\Software\GameBuddy\Registration\v1'
$arpKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy'
$legacyArpKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy.Setup'
$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$legacyShortcut = Get-LegacyShortcutName

try {
    Write-PrepareLog ('legacy_prepare_start user=' + (whoami) + ' setup=' + $SetupPath + ' version=' + $Version)

    Add-Check 'premise' 'program_root_absent' (-not (Test-Path -LiteralPath $programRoot)) $programRoot
    Add-Check 'premise' 'registration_absent' (-not (Test-Path -LiteralPath $registrationKey) -and @(Get-GameBuddyArpEntries).Count -eq 0) ('arp=' + ((Get-GameBuddyArpEntries) -join ','))
    Add-Check 'premise' 'shortcuts_absent' (-not (Test-Path -LiteralPath (Join-Path $desktop 'GameBuddy.lnk')) -and -not (Test-Path -LiteralPath (Join-Path $desktop $legacyShortcut)) -and -not (Test-Path -LiteralPath (Join-Path $startMenu 'GameBuddy.lnk'))) 'desktop+startmenu'
    Add-Check 'premise' 'data_and_operational_absent' (-not (Test-Path -LiteralPath $dataRoot) -and -not (Test-Path -LiteralPath $operationalRoot)) ('data=' + (Test-Path -LiteralPath $dataRoot))
    Add-Check 'premise' 'tauri_identifier_orphan_absent' (-not (Test-Path -LiteralPath $tauriOrphan)) $tauriOrphan

    $localSetup = 'C:\GameBuddy.Setup.exe'
    Copy-Item -LiteralPath $SetupPath -Destination $localSetup -Force -ErrorAction Stop
    $install = Invoke-SetupProcess -FilePath $localSetup -Arguments @('install', '--version', $Version)
    Add-Check 'legacy_install' 'exit_code_zero' ($install.exit -eq 0) ('exit=' + $install.exit + ' stderr=' + $install.stderr)
    Add-Check 'legacy_install' 'reported_installer_ok' ($install.stdout -match '(?m)^installer_ok\r?$') ('stdout=' + $install.stdout)

    $launcherPath = Join-Path $programRoot 'GameBuddy.Desktop.exe'
    $launcherPresent = Test-Path -LiteralPath $launcherPath -PathType Leaf
    $launcherSize = if ($launcherPresent) { (Get-Item -LiteralPath $launcherPath).Length } else { 0 }
    Add-Check 'legacy_layout' 'program_root_and_launcher_present' ($launcherPresent -and $launcherSize -gt 10000000) ('bytes=' + $launcherSize)
    $pointerPath = Join-Path $programRoot 'current.json'
    $pointer = $null
    if (Test-Path -LiteralPath $pointerPath -PathType Leaf) {
        try { $pointer = Get-Content -Raw -LiteralPath $pointerPath | ConvertFrom-Json } catch { $pointer = $null }
    }
    $generation = if ($null -ne $pointer) { [string]$pointer.generation } else { '' }
    $pointerOk = ($null -ne $pointer -and $pointer.schema -eq 'gamebuddy-host-production-current/v2' -and $generation -ne '')
    Add-Check 'legacy_layout' 'current_pointer_schema' $pointerOk $(if ($null -ne $pointer) { 'schema=' + $pointer.schema + ' generation=' + $generation } else { 'unreadable' })
    $generationRoot = Join-Path $programRoot ('generations\' + $generation)
    $requiredGeneration = @('runtime\node.exe', 'main.js', 'bootstrap\entry\desktop-host-entry.internal.js', 'host-runtime-admission.json', 'browser\tavern\v1\index.html')
    $missingGeneration = @($requiredGeneration | Where-Object { -not (Test-Path -LiteralPath (Join-Path $generationRoot $_) -PathType Leaf) })
    Add-Check 'legacy_layout' 'generation_files_present' ($missingGeneration.Count -eq 0) ('examined=' + $requiredGeneration.Count + ' missing=' + ($missingGeneration -join ','))
    $uninstallerPath = Join-Path $programRoot 'uninstall\GameBuddy.Setup.exe'
    Add-Check 'legacy_layout' 'uninstaller_copy_present' (Test-Path -LiteralPath $uninstallerPath -PathType Leaf) $uninstallerPath

    $legacyDesktopLnk = Join-Path $desktop $legacyShortcut
    $legacyTarget = Get-ShortcutTarget -Path $legacyDesktopLnk
    Add-Check 'legacy_shortcut' 'legacy_desktop_lnk_target' ($legacyTarget -ieq $launcherPath) ('target=' + $legacyTarget + ' expected=' + $launcherPath)
    Add-Check 'legacy_shortcut' 'canonical_lnk_absent_before_upgrade' (-not (Test-Path -LiteralPath (Join-Path $desktop 'GameBuddy.lnk')) -and -not (Test-Path -LiteralPath (Join-Path $startMenu 'GameBuddy.lnk'))) 'desktop+startmenu'

    $markerSchema = Get-RegValue -KeyPath $registrationKey -Name 'schema'
    $markerRoot = Get-RegValue -KeyPath $registrationKey -Name 'programRoot'
    Add-Check 'legacy_registry' 'current_user_marker_matches_program_root' ($markerSchema -eq 'gamebuddy-windows-root-registration/v1' -and $markerRoot -ieq $programRoot) ('schema=' + $markerSchema + ' programRoot=' + $markerRoot)
    $arpDisplayName = Get-RegValue -KeyPath $arpKey -Name 'DisplayName'
    $arpVersion = Get-RegValue -KeyPath $arpKey -Name 'DisplayVersion'
    $arpUninstall = Get-RegValue -KeyPath $arpKey -Name 'UninstallString'
    $arpOk = ($arpDisplayName -eq 'GameBuddy' -and $arpVersion -eq $Version -and $arpUninstall -eq ('"' + $uninstallerPath + '" --uninstall'))
    Add-Check 'legacy_registry' 'add_remove_entry_values' $arpOk ('name=' + $arpDisplayName + ' version=' + $arpVersion + ' uninstall=' + $arpUninstall)
    Add-Check 'legacy_registry' 'single_gamebuddy_arp_entry' (@(Get-GameBuddyArpEntries).Count -eq 1) ('entries=' + ((Get-GameBuddyArpEntries) -join ','))

    # Seed the legacy .NET user state and an older legacy ARP duplicate fixture that the Tauri installer must clean.
    $currentUser = $env:USERDOMAIN + '\' + $env:USERNAME
    $ownershipTargets = @((Join-Path $env:LOCALAPPDATA 'GameBuddy'), $dataRoot, $operationalRoot, $presentationRoot, (Join-Path $dataRoot 'drafts'), (Join-Path $dataRoot 'memory'))
    foreach ($directory in @($dataRoot, $operationalRoot, $presentationRoot, (Join-Path $dataRoot 'drafts'), (Join-Path $dataRoot 'memory'))) {
        if (-not (Test-Path -LiteralPath $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
    }
    foreach ($directory in $ownershipTargets) { Set-CurrentUserOwner -Path $directory -Owner $currentUser }
    $ownerMismatches = @($ownershipTargets | Where-Object { (Get-Acl -LiteralPath $_).Owner -ine $currentUser })
    Add-Check 'legacy_seed' 'mutable_roots_owned_by_current_user' ($ownerMismatches.Count -eq 0) ('expected=' + $currentUser + ' examined=' + $ownershipTargets.Count + ' mismatches=' + ($ownerMismatches -join ','))
    $contextId = 'continuity-' + [Guid]::NewGuid().ToString('D')
    $companionId = 'companion-' + [Guid]::NewGuid().ToString('D')
    $playerId = 'player-' + [Guid]::NewGuid().ToString('D')
    $bootstrapId = 'bootstrap-' + [Guid]::NewGuid().ToString('D')
    $identityPath = Join-Path $dataRoot 'deployment-identity.json'
    $identityJson = '{"schemaVersion":"gamebuddy-deployment-identity/v1","continuityId":"' + $contextId + '","companionId":"' + $companionId + '","playerId":"' + $playerId + '","bootstrapOperationId":"' + $bootstrapId + '","authorityGeneration":1}'
    Write-Utf8NoBomLine -Path $identityPath -Text $identityJson
    $manifestPath = Join-Path $operationalRoot 'deployment-manifest.json'
    $manifestJson = '{"schemaVersion":2,"topology":"independent_chat_and_game_surfaces","runtimeRoot":"' + $dataRoot.Replace('\', '\\') + '","principal":{"continuityId":"' + $contextId + '","companionId":"' + $companionId + '","playerId":"' + $playerId + '"},"bootstrapOperationId":"' + $bootstrapId + '","authorityGeneration":1}'
    Write-Utf8NoBomLine -Path $manifestPath -Text $manifestJson
    Write-Utf8NoBomLine -Path (Join-Path $dataRoot 'profile.json') -Text '{"profile":"legacy-dotnet-acceptance"}'
    Write-Utf8NoBomLine -Path (Join-Path $dataRoot 'memory\durable-entry.json') -Text '{"memory":"legacy-acceptance-keep"}'
    Write-Utf8NoBomLine -Path (Join-Path $dataRoot 'drafts\unsent-chat.txt') -Text 'legacy-dotnet unsent draft for in-place upgrade acceptance'

    $seedScriptPath = Join-Path $Share 'seed-legacy-context-db.mjs'
    $seedScript = @'
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[2]);
db.exec("CREATE TABLE IF NOT EXISTS acceptance_legacy_context (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
db.prepare("INSERT OR REPLACE INTO acceptance_legacy_context (id, value) VALUES (?, ?)").run("context", "legacy-dotnet-v1");
db.exec("PRAGMA user_version = 7");
db.close();
'@
    Set-Content -LiteralPath $seedScriptPath -Value $seedScript -Encoding ASCII
    $runtimeNode = Join-Path $generationRoot 'runtime\node.exe'
    $contextDbPath = Join-Path $dataRoot 'context.db'
    $seedOutput = & $runtimeNode $seedScriptPath $contextDbPath 2>&1 | Out-String
    Add-Check 'legacy_seed' 'context_db_sqlite_created' ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $contextDbPath -PathType Leaf) -and (Get-Item -LiteralPath $contextDbPath).Length -gt 1024) ('exit=' + $LASTEXITCODE + ' bytes=' + $(if (Test-Path -LiteralPath $contextDbPath) { (Get-Item -LiteralPath $contextDbPath).Length } else { 0 }) + ' output=' + $seedOutput.Trim())

    $seedFiles = @($contextDbPath, $identityPath, $manifestPath, (Join-Path $dataRoot 'drafts\unsent-chat.txt'), (Join-Path $dataRoot 'profile.json'), (Join-Path $dataRoot 'memory\durable-entry.json'))
    $missingSeedFiles = @($seedFiles | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
    $hashes = @($seedFiles | ForEach-Object { if (Test-Path -LiteralPath $_) { (Split-Path -Leaf $_) + '=' + (Get-Sha256Hex -Path $_) } else { (Split-Path -Leaf $_) + '=missing' } })
    Add-Check 'legacy_seed' 'durable_seed_files_created' ($missingSeedFiles.Count -eq 0) ('examined=' + $seedFiles.Count + ' missing=' + ($missingSeedFiles -join ',') + ' ' + ($hashes -join ' '))

    if (-not (Test-Path -LiteralPath $legacyArpKey)) { New-Item -Path $legacyArpKey -Force | Out-Null }
    New-ItemProperty -Path $legacyArpKey -Name 'DisplayName' -Value 'GameBuddy .NET' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $legacyArpKey -Name 'DisplayVersion' -Value '0.0.98-legacy.0' -PropertyType String -Force | Out-Null
    $arpAfterSeed = @(Get-GameBuddyArpEntries)
    Add-Check 'legacy_seed' 'legacy_duplicate_arp_fixture_seeded' ($arpAfterSeed -contains 'GameBuddy' -and $arpAfterSeed -contains 'GameBuddy.Setup') ('entries=' + ($arpAfterSeed -join ','))
} catch {
    Add-Check 'legacy_prepare' 'completed_without_exception' $false $_.Exception.Message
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
Write-Host ('LEGACY PREPARE VERDICT: ' + ($(if ($summary.ok) { 'PASS' } else { 'FAIL' })) + ' (' + $checks.Count + ' checks, ' + $failing.Count + ' failing)')
if ($summary.ok) { exit 0 } else { exit 1 }
