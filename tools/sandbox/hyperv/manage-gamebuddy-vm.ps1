<#
.SYNOPSIS
    Manage the Hyper-V Windows 11 Pro clean-machine acceptance VM for the GameBuddy matrix.

.DESCRIPTION
    Actions:
      Status            Show VM configuration, attached disks, firmware state and checkpoints.
      Create            Fail-closed creation of the Generation 2 VM (4 GB RAM, 4 vCPU, 64 GB dynamic VHDX, TPM + Secure Boot).
      CheckpointClean   Create the clean-sac-off checkpoint.
      CheckpointLegacy  Create the legacy-dotnet-with-draft checkpoint.
      RestoreClean      Restore clean-sac-off and start the VM.
      RestoreLegacy     Restore legacy-dotnet-with-draft and start the VM.
      RunDirect         Stage and run the clean-machine verifier inside the running VM via PowerShell Direct.
                        -Shell dotnet runs the legacy 34-check sandbox-verify.cmd; -Shell tauri runs the
                        setup-rs + Tauri clean matrix (-Scenario clean) or legacy->Tauri upgrade matrix
                        (-Scenario upgrade).
      PrepareLegacyCheckpoint  Install the legacy .NET baseline in a clean VM, seed user data, shut the guest
                        down and create or replace the legacy-dotnet-with-draft checkpoint.

    Smart App Control is never modified by this script. Configure SAC normally once inside the VM
    through Windows Security settings before taking the clean-sac-off and legacy-dotnet-with-draft
    checkpoints. This script writes no CI/SAC registry values or policy overrides.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Status', 'Create', 'CheckpointClean', 'CheckpointLegacy', 'RestoreClean', 'RestoreLegacy', 'RunDirect', 'PrepareLegacyCheckpoint')]
    [string]$Action,

    [string]$VmRoot = 'F:\HyperV\GameBuddyTest',
    [string]$VmName = 'GameBuddy-Win11-Acceptance',
    [string]$IsoPath,
    [string]$SetupPath,
    [ValidateSet('dotnet', 'tauri')]
    [string]$Shell = 'dotnet',
    [ValidateSet('clean', 'upgrade')]
    [string]$Scenario = 'clean',
    [string]$Version,
    [System.Management.Automation.PSCredential]$GuestCredential
)

$ErrorActionPreference = 'Stop'
$CleanCheckpoint = 'clean-sac-off'
$LegacyCheckpoint = 'legacy-dotnet-with-draft'
$VhdSizeBytes = 64GB
$MemoryStartupBytes = 4GB
$ProcessorCount = 4

function Fail {
    param(
        [Parameter(Mandatory = $true)][string]$Code,
        [Parameter(Mandatory = $true)][string]$Zh,
        [Parameter(Mandatory = $true)][string]$En
    )
    Write-Host ("FAILED [" + $Code + "]") -ForegroundColor Red
    Write-Host ("  ZH: " + $Zh)
    Write-Host ("  EN: " + $En)
    exit 1
}

function Test-IsElevatedAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-IsHyperVAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    foreach ($group in $identity.Groups) {
        if ($group.Value -eq 'S-1-5-32-578') { return $true }
        try {
            if ($group.Translate([Security.Principal.NTAccount]).Value -ieq 'BUILTIN\Hyper-V Administrators') { return $true }
        } catch {
            continue
        }
    }
    return $false
}

function Assert-Prerequisites {
    $isElevated = Test-IsElevatedAdministrator
    $isHyperVAdmin = Test-IsHyperVAdministrator
    if (-not $isElevated -and -not $isHyperVAdmin) {
        Fail 'not_elevated' '需要管理员权限或 BUILTIN\Hyper-V Administrators 组成员身份：请以管理员身份打开 PowerShell，或将当前用户加入 Hyper-V Administrators 组后重试。' 'Elevation or BUILTIN\Hyper-V Administrators membership required: open PowerShell as Administrator, or add the current user to Hyper-V Administrators and retry.'
    }

    Import-Module Hyper-V -ErrorAction SilentlyContinue
    if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
        Fail 'hyperv_module_missing' '未检测到 Hyper-V PowerShell 模块（Get-VM）。请先启用 Microsoft-Hyper-V-All 并重启。' 'Hyper-V PowerShell module (Get-VM) is not installed. Enable Microsoft-Hyper-V-All and reboot.'
    }

    $featureState = 'unknown'
    try {
        $feature = Get-WindowsOptionalFeature -Online -FeatureName 'Microsoft-Hyper-V-All' -ErrorAction Stop
        $featureState = [string]$feature.State
    } catch {
        if ($isElevated) {
            Fail 'hyperv_feature_unavailable' ('无法查询 Windows 功能 Microsoft-Hyper-V-All：' + $_.Exception.Message) ('Cannot query Windows feature Microsoft-Hyper-V-All: ' + $_.Exception.Message)
        }
        Write-Host ('note:non_elevated_feature_query_skipped:' + $_.Exception.Message) -ForegroundColor Yellow
    }
    if ($featureState -ne 'unknown' -and $featureState -ne 'Enabled') {
        Fail 'hyperv_feature_disabled' 'Windows 功能 Microsoft-Hyper-V-All 未启用。' 'Windows feature Microsoft-Hyper-V-All is not enabled.'
    }

    foreach ($required in @('New-VM', 'New-VHD', 'Set-VMFirmware', 'Enable-VMTPM', 'Set-VMKeyProtector', 'Checkpoint-VM', 'Restore-VMSnapshot')) {
        if (-not (Get-Command $required -ErrorAction SilentlyContinue)) {
            Fail 'hyperv_cmdlet_missing' ('缺少 Hyper-V 命令：' + $required) ('Missing Hyper-V cmdlet: ' + $required)
        }
    }
}

function Get-ManagedVm {
    $vm = Get-VM -Name $VmName -ErrorAction SilentlyContinue
    if ($null -eq $vm) {
        Fail 'vm_not_found' ('未找到虚拟机：' + $VmName + '（VM 根目录：' + $VmRoot + '）') ('VM not found: ' + $VmName + ' (VM root: ' + $VmRoot + ')')
    }
    return $vm
}

function Show-Status {
    $vm = Get-ManagedVm
    Write-Host ("VM name: " + $vm.Name)
    Write-Host ("State: " + $vm.State + " | Generation: " + $vm.Generation + " | Processors: " + $vm.ProcessorCount)
    Write-Host ("Memory (GB): " + [math]::Round($vm.MemoryStartupBytes / 1GB, 2))
    Write-Host ("VM path: " + $vm.Path + " | Automatic checkpoints: " + $vm.AutomaticCheckpointsEnabled)

    $firmware = Get-VMFirmware -VMName $VmName
    Write-Host ("Secure Boot: " + $firmware.SecureBoot + " | Template: " + $firmware.SecureBootTemplate)
    $tpmState = 'unknown'
    try {
        $security = Get-VMSecurity -VMName $VmName -ErrorAction Stop
        if ($security.PSObject.Properties.Name -contains 'TpmEnabled') {
            $tpmState = [string]$security.TpmEnabled
        }
    } catch {
        $tpmState = 'unknown'
    }
    Write-Host ("TPM enabled: " + $tpmState)

    foreach ($disk in @(Get-VMHardDiskDrive -VMName $VmName -ErrorAction SilentlyContinue)) {
        $detail = 'metadata unavailable'
        try {
            $vhd = Get-VHD -Path $disk.Path -ErrorAction Stop
            $detail = 'type=' + $vhd.VhdType + ' sizeGB=' + [math]::Round($vhd.Size / 1GB, 2) + ' fileMB=' + [math]::Round($vhd.FileSize / 1MB, 2)
        } catch {
            $detail = 'vhd unreadable: ' + $_.Exception.Message
        }
        Write-Host ("Hard disk: " + $disk.Path + " (" + $detail + ")")
    }
    foreach ($dvd in @(Get-VMDvdDrive -VMName $VmName -ErrorAction SilentlyContinue)) {
        if ($dvd.Path) { Write-Host ("DVD: " + $dvd.Path) } else { Write-Host 'DVD: no media' }
    }

    $snapshots = @(Get-VMSnapshot -VMName $VmName -ErrorAction SilentlyContinue)
    Write-Host ("Checkpoints: " + $snapshots.Count)
    foreach ($snapshot in $snapshots) {
        Write-Host ("  - " + $snapshot.Name + " | " + $snapshot.CreationTime + " | " + $snapshot.SnapshotType)
    }
}

function New-ManagedVm {
    if ([string]::IsNullOrWhiteSpace($IsoPath)) {
        Fail 'iso_required' '使用 -Action Create 时必须提供 -IsoPath <Windows 11 Pro ISO 文件路径>。' 'Create requires -IsoPath pointing to a Windows 11 Pro ISO file.'
    }
    $isoFull = $null
    try {
        $isoFull = (Resolve-Path -LiteralPath $IsoPath -ErrorAction Stop).Path
    } catch {
        $isoFull = $null
    }
    if ($null -eq $isoFull -or -not (Test-Path -LiteralPath $isoFull -PathType Leaf)) {
        Fail 'iso_missing_or_invalid' ('ISO 文件不存在或无效：' + $IsoPath) ('ISO path is missing or invalid: ' + $IsoPath)
    }
    if ([System.IO.Path]::GetExtension($isoFull) -ne '.iso') {
        Fail 'iso_extension_invalid' ('ISO 路径必须以 .iso 结尾：' + $isoFull) ('ISO path must end with .iso: ' + $isoFull)
    }
    if ((Get-Item -LiteralPath $isoFull).Length -le 0) {
        Fail 'iso_empty' ('ISO 文件大小为 0：' + $isoFull) ('ISO file is empty: ' + $isoFull)
    }

    $existing = Get-VM -Name $VmName -ErrorAction SilentlyContinue
    if ($null -ne $existing) {
        Fail 'vm_already_exists' ('虚拟机已存在：' + $VmName + '。请使用 -Action Status 或 Restore*。') ('VM already exists: ' + $VmName + '. Use -Action Status or Restore* instead.')
    }

    if (-not (Test-Path -LiteralPath $VmRoot)) {
        try {
            New-Item -ItemType Directory -Force -Path $VmRoot -ErrorAction Stop | Out-Null
        } catch {
            Fail 'vm_root_unavailable' ('无法创建 VM 根目录：' + $VmRoot + ' :: ' + $_.Exception.Message) ('Cannot create VM root: ' + $VmRoot + ' :: ' + $_.Exception.Message)
        }
    }
    $vhdxPath = Join-Path $VmRoot ($VmName + '.vhdx')
    if (Test-Path -LiteralPath $vhdxPath) {
        Fail 'vhdx_already_exists' ('VHDX 文件已存在：' + $vhdxPath) ('VHDX already exists: ' + $vhdxPath)
    }

    New-VHD -Path $vhdxPath -SizeBytes $VhdSizeBytes -Dynamic -ErrorAction Stop | Out-Null
    New-VM -Name $VmName -Path $VmRoot -VHDPath $vhdxPath -MemoryStartupBytes $MemoryStartupBytes -Generation 2 -ErrorAction Stop | Out-Null
    Set-VM -Name $VmName -ProcessorCount $ProcessorCount -MemoryStartupBytes $MemoryStartupBytes -DynamicMemory:$false -AutomaticCheckpointsEnabled $false -CheckpointType Standard -ErrorAction Stop
    Add-VMDvdDrive -VMName $VmName -Path $isoFull -ErrorAction Stop | Out-Null
    Set-VMFirmware -VMName $VmName -EnableSecureBoot On -SecureBootTemplate 'MicrosoftWindows' -ErrorAction Stop
    Set-VMKeyProtector -VMName $VmName -NewLocalKeyProtector -ErrorAction Stop | Out-Null
    Enable-VMTPM -VMName $VmName -ErrorAction Stop
    $dvd = Get-VMDvdDrive -VMName $VmName -ErrorAction Stop | Select-Object -First 1
    Set-VMFirmware -VMName $VmName -FirstBootDevice $dvd -ErrorAction Stop

    Write-Host ("vm_created:" + $VmName)
    Write-Host ("vm_root:" + $VmRoot)
    Write-Host ("vhdx:" + $vhdxPath + " (dynamic, 64 GB)")
    Write-Host ("iso:" + $isoFull)
    Write-Host 'memory:4GB processors:4 generation:2 secure_boot:On tpm:Enabled'
    Write-Host ('next: Start-VM -Name ' + $VmName + '; connect to the console and install Windows 11 Pro.')
}

function New-ManagedCheckpoint {
    param([Parameter(Mandatory = $true)][string]$SnapshotName)
    $vm = Get-ManagedVm
    $existing = @(Get-VMSnapshot -VMName $VmName -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $SnapshotName })
    if ($existing.Count -gt 0) {
        Fail 'checkpoint_exists' ('检查点已存在：' + $SnapshotName) ('Checkpoint already exists: ' + $SnapshotName)
    }
    Checkpoint-VM -Name $VmName -SnapshotName $SnapshotName -ErrorAction Stop
    Write-Host ("checkpoint_created:" + $SnapshotName)
}

function Restore-ManagedCheckpoint {
    param([Parameter(Mandatory = $true)][string]$SnapshotName)
    $vm = Get-ManagedVm
    $snapshot = @(Get-VMSnapshot -VMName $VmName -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $SnapshotName })
    if ($snapshot.Count -eq 0) {
        Fail 'checkpoint_missing' ('未找到检查点：' + $SnapshotName) ('Checkpoint not found: ' + $SnapshotName)
    }
    Restore-VMSnapshot -VMName $VmName -Name $SnapshotName -Confirm:$false -ErrorAction Stop
    $restored = Get-VM -Name $VmName -ErrorAction Stop
    if ($restored.State -ne 'Running') {
        Start-VM -Name $VmName -ErrorAction Stop
    }
    Write-Host ("checkpoint_restored:" + $SnapshotName)
}

function Get-RepositoryRoot {
    try {
        return (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..') -ErrorAction Stop).Path
    } catch {
        return $null
    }
}

function Resolve-SetupExecutable {
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [Parameter(Mandatory = $true)][string]$DefaultRelativePath
    )
    $candidate = $SetupPath
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $candidate = Join-Path $RepoRoot $DefaultRelativePath
    }
    $setupFull = $null
    try {
        $setupFull = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
    } catch {
        $setupFull = $null
    }
    if ($null -eq $setupFull -or -not (Test-Path -LiteralPath $setupFull -PathType Leaf)) {
        Fail 'setup_missing' ('未找到安装包：' + $candidate + '。请通过 -SetupPath 指定 GameBuddy.Setup.exe。') ('Installer not found: ' + $candidate + '. Pass -SetupPath <GameBuddy.Setup.exe>.')
    }
    return $setupFull
}

function Get-FileSha256 {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($Path)
        try {
            $bytes = $sha.ComputeHash($stream)
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Prepare-GuestShare {
    param(
        [Parameter(Mandatory = $true)]$Session,
        [Parameter(Mandatory = $true)][string]$Share,
        [Parameter(Mandatory = $true)][string[]]$StaleNames
    )
    Invoke-Command -Session $Session -ScriptBlock {
        param($SharePath, $Stale)
        New-Item -ItemType Directory -Force -Path $SharePath | Out-Null
        foreach ($name in $Stale) {
            $path = Join-Path $SharePath $name
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
        }
    } -ArgumentList $Share, $StaleNames -ErrorAction Stop
}

function Copy-GuestArtifacts {
    param(
        [Parameter(Mandatory = $true)]$Session,
        [Parameter(Mandatory = $true)][string]$RunDir,
        [Parameter(Mandatory = $true)][string[]]$Names
    )
    foreach ($name in $Names) {
        $guestPath = 'C:\gamebuddy-share\' + $name
        $hostPath = Join-Path $RunDir $name
        $guestExists = Invoke-Command -Session $Session -ScriptBlock {
            param($Path)
            Test-Path -LiteralPath $Path
        } -ArgumentList $guestPath -ErrorAction Stop
        if ($guestExists) {
            Copy-Item -FromSession $Session -LiteralPath $guestPath -Destination $hostPath -Force -ErrorAction Stop
        }
    }
}

function Assert-DirectResult {
    param(
        [Parameter(Mandatory = $true)][string]$RunDir,
        [Parameter(Mandatory = $true)][int]$ExitCode
    )
    $resultJson = Join-Path $RunDir 'sandbox-result.json'
    $consoleLog = Join-Path $RunDir 'verify-console.log'
    Write-Host ('direct_run_dir:' + $RunDir)
    Write-Host ('direct_exit_code:' + $ExitCode)
    if (-not (Test-Path -LiteralPath $resultJson -PathType Leaf)) {
        Fail 'direct_result_missing' ('验收未生成 sandbox-result.json。日志：' + $consoleLog) ('Acceptance did not produce sandbox-result.json. Console log: ' + $consoleLog)
    }
    $summary = Get-Content -Raw -LiteralPath $resultJson | ConvertFrom-Json
    Write-Host ('productChecks=' + $summary.productChecks + ' failingCount=' + $summary.failingCount + ' ok=' + $summary.ok)
    if ($summary.ok -ne $true) {
        $failing = @($summary.failing)
        Write-Host ('failing: ' + ($failing -join '; '))
        exit 1
    }
    Write-Host 'direct_acceptance_passed'
}

function Invoke-LegacyDirectAcceptance {
    $repoRoot = Get-RepositoryRoot
    if ($null -eq $repoRoot) {
        Fail 'repo_root_unresolved' '无法定位仓库根目录（tools/sandbox）。' 'Cannot resolve the repository root (tools/sandbox).'
    }
    $setupFull = Resolve-SetupExecutable -RepoRoot $repoRoot -DefaultRelativePath 'desktop\dist\setup\GameBuddy.Setup.exe'
    $gateSource = Join-Path $repoRoot 'tools\sandbox\sandbox-verify.cmd'
    $captureSource = Join-Path $repoRoot 'tools\sandbox\url-capture.cs'
    foreach ($requiredSource in @($gateSource, $captureSource)) {
        if (-not (Test-Path -LiteralPath $requiredSource -PathType Leaf)) {
            Fail 'staging_source_missing' ('缺少验收脚本或捕获源码：' + $requiredSource) ('Acceptance script or capture source missing: ' + $requiredSource)
        }
    }

    $runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $runDir = Join-Path $VmRoot ('runs\direct-' + $runStamp)
    New-Item -ItemType Directory -Force -Path $runDir -ErrorAction Stop | Out-Null
    $stagedGate = Join-Path $runDir 'sandbox-verify.cmd'
    $stagedSetup = Join-Path $runDir 'GameBuddy.Setup.exe'
    $captureExe = Join-Path $runDir 'url-capture.exe'
    Copy-Item -LiteralPath $gateSource -Destination $stagedGate -Force -ErrorAction Stop
    Copy-Item -LiteralPath $setupFull -Destination $stagedSetup -Force -ErrorAction Stop

    $compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
        Fail 'url_capture_compiler_missing' ('缺少 csc.exe，无法编译 url-capture.cs：' + $compiler) ('csc.exe is missing; cannot compile url-capture.cs: ' + $compiler)
    }
    & $compiler -nologo ("-out:" + $captureExe) $captureSource | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $captureExe -PathType Leaf)) {
        Fail 'url_capture_compile_failed' '编译 url-capture.cs 失败。' 'Compiling url-capture.cs failed.'
    }

    $session = $null
    try {
        $session = New-PSSession -VMName $VmName -Credential $GuestCredential -ErrorAction Stop
        $guestShare = 'C:\gamebuddy-share'
        Prepare-GuestShare -Session $session -Share $guestShare -StaleNames @('sandbox-result.txt', 'sandbox-result.json', 'verify-console.log', 'session2-result.json')
        Copy-Item -LiteralPath $stagedGate -Destination ($guestShare + '\sandbox-verify.cmd') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $stagedSetup -Destination ($guestShare + '\GameBuddy.Setup.exe') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $captureExe -Destination ($guestShare + '\url-capture.exe') -ToSession $session -Force -ErrorAction Stop

        $exitCode = Invoke-Command -Session $session -ScriptBlock {
            & cmd.exe /c 'C:\gamebuddy-share\sandbox-verify.cmd' *> 'C:\gamebuddy-share\verify-console.log'
            $code = $LASTEXITCODE
            if ($null -eq $code) { return 0 }
            return $code
        } -ErrorAction Stop

        Copy-GuestArtifacts -Session $session -RunDir $runDir -Names @('sandbox-result.json', 'sandbox-result.txt', 'verify-console.log')
        Assert-DirectResult -RunDir $runDir -ExitCode $exitCode
    } finally {
        if ($null -ne $session) {
            Remove-PSSession -Session $session -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-TauriDirectAcceptance {
    $repoRoot = Get-RepositoryRoot
    if ($null -eq $repoRoot) {
        Fail 'repo_root_unresolved' '无法定位仓库根目录（tools/sandbox）。' 'Cannot resolve the repository root (tools/sandbox).'
    }
    $setupFull = Resolve-SetupExecutable -RepoRoot $repoRoot -DefaultRelativePath 'desktop\dist\release-tauri\GameBuddy.Setup.exe'
    $verifierName = if ($Scenario -eq 'upgrade') { 'verify-gamebuddy-upgrade.ps1' } else { 'verify-gamebuddy-tauri.ps1' }
    $verifierSource = Join-Path $repoRoot ('tools\sandbox\hyperv\' + $verifierName)
    $probeSource = Join-Path $repoRoot 'tools\sandbox\hyperv\tauri-session2-probe.ps1'
    foreach ($requiredSource in @($verifierSource, $probeSource)) {
        if (-not (Test-Path -LiteralPath $requiredSource -PathType Leaf)) {
            Fail 'staging_source_missing' ('缺少 Tauri 验收脚本：' + $requiredSource) ('Tauri acceptance script missing: ' + $requiredSource)
        }
    }

    $expectedLauncherSha256 = ''
    $expectedLauncherSize = 0
    foreach ($candidate in @((Join-Path $repoRoot 'desktop\dist\launcher\GameBuddy.Desktop.exe'), (Join-Path $repoRoot 'desktop-tauri\target\x86_64-pc-windows-msvc\release\gamebuddy-tauri-spike.exe'))) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $expectedLauncherSha256 = Get-FileSha256 -Path $candidate
            $expectedLauncherSize = (Get-Item -LiteralPath $candidate).Length
            break
        }
    }

    $runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $runDir = Join-Path $VmRoot ('runs\direct-' + $runStamp)
    New-Item -ItemType Directory -Force -Path $runDir -ErrorAction Stop | Out-Null
    $stagedSetup = Join-Path $runDir 'GameBuddy.Setup.exe'
    $stagedVerifier = Join-Path $runDir $verifierName
    $stagedProbe = Join-Path $runDir 'tauri-session2-probe.ps1'
    Copy-Item -LiteralPath $setupFull -Destination $stagedSetup -Force -ErrorAction Stop
    Copy-Item -LiteralPath $verifierSource -Destination $stagedVerifier -Force -ErrorAction Stop
    Copy-Item -LiteralPath $probeSource -Destination $stagedProbe -Force -ErrorAction Stop

    $session = $null
    try {
        $session = New-PSSession -VMName $VmName -Credential $GuestCredential -ErrorAction Stop
        $guestShare = 'C:\gamebuddy-share'
        Prepare-GuestShare -Session $session -Share $guestShare -StaleNames @('sandbox-result.txt', 'sandbox-result.json', 'verify-console.log', 'session2-result.json', $verifierName, 'tauri-session2-probe.ps1')
        Copy-Item -LiteralPath $stagedSetup -Destination ($guestShare + '\GameBuddy.Setup.exe') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $stagedVerifier -Destination ($guestShare + '\' + $verifierName) -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $stagedProbe -Destination ($guestShare + '\tauri-session2-probe.ps1') -ToSession $session -Force -ErrorAction Stop

        $exitCode = Invoke-Command -Session $session -ScriptBlock {
            param($VerifierName, $DisplayVersion, $LauncherSha256, $LauncherSize)
            $scriptPath = 'C:\gamebuddy-share\' + $VerifierName
            $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath, '-Share', 'C:\gamebuddy-share', '-SetupPath', 'C:\gamebuddy-share\GameBuddy.Setup.exe', '-Session2Probe', 'C:\gamebuddy-share\tauri-session2-probe.ps1')
            if (-not [string]::IsNullOrWhiteSpace($DisplayVersion)) { $arguments += @('-Version', $DisplayVersion) }
            if (-not [string]::IsNullOrWhiteSpace($LauncherSha256)) { $arguments += @('-ExpectedLauncherSha256', $LauncherSha256, '-ExpectedLauncherSize', [string]$LauncherSize) }
            & powershell.exe @arguments *> 'C:\gamebuddy-share\verify-console.log'
            $code = $LASTEXITCODE
            if ($null -eq $code) { return 0 }
            return $code
        } -ArgumentList $verifierName, $Version, $expectedLauncherSha256, $expectedLauncherSize -ErrorAction Stop

        Copy-GuestArtifacts -Session $session -RunDir $runDir -Names @('sandbox-result.json', 'sandbox-result.txt', 'verify-console.log', 'session2-result.json')
        Assert-DirectResult -RunDir $runDir -ExitCode $exitCode
    } finally {
        if ($null -ne $session) {
            Remove-PSSession -Session $session -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-DirectAcceptance {
    $vm = Get-ManagedVm
    if ($vm.State -ne 'Running') {
        Fail 'vm_not_running' '虚拟机未运行。请先执行 -Action RestoreClean（或 Start-VM），再运行 RunDirect。' 'The VM is not running. Run -Action RestoreClean (or Start-VM) before RunDirect.'
    }
    if ($null -eq $GuestCredential) {
        Fail 'guest_credential_required' 'RunDirect 需要 -GuestCredential：VM 内本地管理员账号凭据，例如 -GuestCredential (Get-Credential GameBuddy)。' 'RunDirect requires -GuestCredential for a local administrator inside the VM, for example -GuestCredential (Get-Credential GameBuddy).'
    }
    if ($Shell -eq 'tauri') {
        Invoke-TauriDirectAcceptance
    } else {
        Invoke-LegacyDirectAcceptance
    }
}

function Invoke-PrepareLegacyCheckpoint {
    $vm = Get-ManagedVm
    if ($vm.State -ne 'Running') {
        Fail 'vm_not_running' '虚拟机未运行。请先执行 -Action RestoreClean（或 Start-VM），再运行 PrepareLegacyCheckpoint。' 'The VM is not running. Run -Action RestoreClean (or Start-VM) before PrepareLegacyCheckpoint.'
    }
    if ($null -eq $GuestCredential) {
        Fail 'guest_credential_required' 'PrepareLegacyCheckpoint 需要 -GuestCredential（VM 内本地账号凭据）。' 'PrepareLegacyCheckpoint requires -GuestCredential for the local guest account.'
    }
    $repoRoot = Get-RepositoryRoot
    if ($null -eq $repoRoot) {
        Fail 'repo_root_unresolved' '无法定位仓库根目录（tools/sandbox）。' 'Cannot resolve the repository root (tools/sandbox).'
    }
    $setupFull = Resolve-SetupExecutable -RepoRoot $repoRoot -DefaultRelativePath 'desktop\dist\release-dotnet\GameBuddy.Setup.exe'
    $prepareSource = Join-Path $repoRoot 'tools\sandbox\hyperv\prepare-gamebuddy-legacy.ps1'
    if (-not (Test-Path -LiteralPath $prepareSource -PathType Leaf)) {
        Fail 'staging_source_missing' ('缺少 legacy 验收脚本：' + $prepareSource) ('Legacy preparation script missing: ' + $prepareSource)
    }
    $legacyVersion = $Version
    if ([string]::IsNullOrWhiteSpace($legacyVersion)) { $legacyVersion = '0.0.99-legacy.1' }
    $runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $runDir = Join-Path $VmRoot ('runs\legacy-' + $runStamp)
    New-Item -ItemType Directory -Force -Path $runDir -ErrorAction Stop | Out-Null
    $stagedSetup = Join-Path $runDir 'GameBuddy.Setup.exe'
    $stagedPrepare = Join-Path $runDir 'prepare-gamebuddy-legacy.ps1'
    Copy-Item -LiteralPath $setupFull -Destination $stagedSetup -Force -ErrorAction Stop
    Copy-Item -LiteralPath $prepareSource -Destination $stagedPrepare -Force -ErrorAction Stop

    $session = $null
    try {
        $session = New-PSSession -VMName $VmName -Credential $GuestCredential -ErrorAction Stop
        $guestShare = 'C:\gamebuddy-share'
        Prepare-GuestShare -Session $session -Share $guestShare -StaleNames @('sandbox-result.txt', 'sandbox-result.json', 'verify-console.log', 'session2-result.json', 'prepare-gamebuddy-legacy.ps1')
        Copy-Item -LiteralPath $stagedSetup -Destination ($guestShare + '\GameBuddy.Setup.exe') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $stagedPrepare -Destination ($guestShare + '\prepare-gamebuddy-legacy.ps1') -ToSession $session -Force -ErrorAction Stop
        $exitCode = Invoke-Command -Session $session -ScriptBlock {
            param($DisplayVersion)
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'C:\gamebuddy-share\prepare-gamebuddy-legacy.ps1' -Share 'C:\gamebuddy-share' -SetupPath 'C:\gamebuddy-share\GameBuddy.Setup.exe' -Version $DisplayVersion *> 'C:\gamebuddy-share\verify-console.log'
            $code = $LASTEXITCODE
            if ($null -eq $code) { return 0 }
            return $code
        } -ArgumentList $legacyVersion -ErrorAction Stop
        Copy-GuestArtifacts -Session $session -RunDir $runDir -Names @('sandbox-result.json', 'sandbox-result.txt', 'verify-console.log')
    } finally {
        if ($null -ne $session) {
            Remove-PSSession -Session $session -ErrorAction SilentlyContinue
        }
    }
    Assert-DirectResult -RunDir $runDir -ExitCode $exitCode

    try {
        $shutdownSession = New-PSSession -VMName $VmName -Credential $GuestCredential -ErrorAction Stop
        try {
            Invoke-Command -Session $shutdownSession -ScriptBlock { shutdown.exe /s /t 0 /f } -ErrorAction Stop | Out-Null
        } finally {
            Remove-PSSession -Session $shutdownSession -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Host ('guest_shutdown_request_ended_session:' + $_.Exception.Message)
    }
    $vmOff = $false
    for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
        $current = Get-VM -Name $VmName -ErrorAction Stop
        if ($current.State -eq 'Off') { $vmOff = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $vmOff) {
        Fail 'guest_shutdown_timeout' 'VM 未在 120 秒内关机，无法创建检查点。' 'The VM did not reach Off within 120 seconds; cannot create the checkpoint.'
    }
    $existing = @(Get-VMSnapshot -VMName $VmName -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $LegacyCheckpoint })
    if ($existing.Count -gt 0) {
        Remove-VMSnapshot -VMName $VmName -Name $LegacyCheckpoint -Confirm:$false -ErrorAction Stop
        Write-Host ('checkpoint_replaced:' + $LegacyCheckpoint)
    }
    Checkpoint-VM -Name $VmName -SnapshotName $LegacyCheckpoint -ErrorAction Stop
    Write-Host ('checkpoint_created:' + $LegacyCheckpoint)
    Write-Host 'legacy_checkpoint_prepared'
}

try {
    Assert-Prerequisites
    switch ($Action) {
        'Status' { Show-Status }
        'Create' { New-ManagedVm }
        'CheckpointClean' { New-ManagedCheckpoint -SnapshotName $CleanCheckpoint }
        'CheckpointLegacy' { New-ManagedCheckpoint -SnapshotName $LegacyCheckpoint }
        'RestoreClean' { Restore-ManagedCheckpoint -SnapshotName $CleanCheckpoint }
        'RestoreLegacy' { Restore-ManagedCheckpoint -SnapshotName $LegacyCheckpoint }
        'RunDirect' { Invoke-DirectAcceptance }
        'PrepareLegacyCheckpoint' { Invoke-PrepareLegacyCheckpoint }
    }
} catch {
    Fail 'unexpected_error' ('执行失败：' + $_.Exception.Message) ('Operation failed: ' + $_.Exception.Message)
}
