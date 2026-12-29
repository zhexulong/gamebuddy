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
      RunDirect         Stage and run tools/sandbox/sandbox-verify.cmd inside the running VM via PowerShell Direct.

    Smart App Control is never modified by this script. Configure SAC normally once inside the VM
    through Windows Security settings before taking the clean-sac-off and legacy-dotnet-with-draft
    checkpoints. This script writes no CI/SAC registry values or policy overrides.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Status', 'Create', 'CheckpointClean', 'CheckpointLegacy', 'RestoreClean', 'RestoreLegacy', 'RunDirect')]
    [string]$Action,

    [string]$VmRoot = 'F:\HyperV\GameBuddyTest',
    [string]$VmName = 'GameBuddy-Win11-Acceptance',
    [string]$IsoPath,
    [string]$SetupPath,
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

function Assert-Prerequisites {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Fail 'not_elevated' '需要管理员权限：请以管理员身份打开 PowerShell 后重试。' 'Elevation required: open PowerShell as Administrator and retry.'
    }

    Import-Module Hyper-V -ErrorAction SilentlyContinue
    if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
        Fail 'hyperv_module_missing' '未检测到 Hyper-V PowerShell 模块（Get-VM）。请先启用 Microsoft-Hyper-V-All 并重启。' 'Hyper-V PowerShell module (Get-VM) is not installed. Enable Microsoft-Hyper-V-All and reboot.'
    }

    try {
        $feature = Get-WindowsOptionalFeature -Online -FeatureName 'Microsoft-Hyper-V-All' -ErrorAction Stop
    } catch {
        Fail 'hyperv_feature_unavailable' ('无法查询 Windows 功能 Microsoft-Hyper-V-All：' + $_.Exception.Message) ('Cannot query Windows feature Microsoft-Hyper-V-All: ' + $_.Exception.Message)
    }
    if ([string]$feature.State -ne 'Enabled') {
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

function Invoke-DirectAcceptance {
    $vm = Get-ManagedVm
    if ($vm.State -ne 'Running') {
        Fail 'vm_not_running' '虚拟机未运行。请先执行 -Action RestoreClean（或 Start-VM），再运行 RunDirect。' 'The VM is not running. Run -Action RestoreClean (or Start-VM) before RunDirect.'
    }
    if ($null -eq $GuestCredential) {
        Fail 'guest_credential_required' 'RunDirect 需要 -GuestCredential：VM 内本地管理员账号凭据，例如 -GuestCredential (Get-Credential GameBuddy)。' 'RunDirect requires -GuestCredential for a local administrator inside the VM, for example -GuestCredential (Get-Credential GameBuddy).'
    }

    $repoRoot = $null
    try {
        $repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..') -ErrorAction Stop).Path
    } catch {
        $repoRoot = $null
    }
    if ([string]::IsNullOrWhiteSpace($SetupPath)) {
        if ($null -eq $repoRoot) {
            Fail 'repo_root_unresolved' '无法定位仓库根目录，且未提供 -SetupPath。' 'Cannot resolve the repository root and -SetupPath was not provided.'
        }
        $SetupPath = Join-Path $repoRoot 'desktop\dist\release\GameBuddy.Setup.exe'
    }
    $setupFull = $null
    try {
        $setupFull = (Resolve-Path -LiteralPath $SetupPath -ErrorAction Stop).Path
    } catch {
        $setupFull = $null
    }
    if ($null -eq $setupFull -or -not (Test-Path -LiteralPath $setupFull -PathType Leaf)) {
        Fail 'setup_missing' ('未找到安装包：' + $SetupPath + '。请通过 -SetupPath 指定 GameBuddy.Setup.exe。') ('Installer not found: ' + $SetupPath + '. Pass -SetupPath <GameBuddy.Setup.exe>.')
    }
    if ($null -eq $repoRoot) {
        Fail 'repo_root_unresolved' '无法定位仓库根目录（tools/sandbox）。' 'Cannot resolve the repository root (tools/sandbox).'
    }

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
        Invoke-Command -Session $session -ScriptBlock {
            param($Share)
            New-Item -ItemType Directory -Force -Path $Share | Out-Null
            foreach ($stale in @('sandbox-result.txt', 'sandbox-result.json', 'verify-console.log')) {
                $path = Join-Path $Share $stale
                if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
            }
        } -ArgumentList $guestShare -ErrorAction Stop

        Copy-Item -LiteralPath $stagedGate -Destination ($guestShare + '\sandbox-verify.cmd') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $stagedSetup -Destination ($guestShare + '\GameBuddy.Setup.exe') -ToSession $session -Force -ErrorAction Stop
        Copy-Item -LiteralPath $captureExe -Destination ($guestShare + '\url-capture.exe') -ToSession $session -Force -ErrorAction Stop

        $exitCode = Invoke-Command -Session $session -ScriptBlock {
            & cmd.exe /c 'C:\gamebuddy-share\sandbox-verify.cmd' *> 'C:\gamebuddy-share\verify-console.log'
            $code = $LASTEXITCODE
            if ($null -eq $code) { return 0 }
            return $code
        } -ErrorAction Stop

        $resultJson = Join-Path $runDir 'sandbox-result.json'
        $resultTxt = Join-Path $runDir 'sandbox-result.txt'
        $consoleLog = Join-Path $runDir 'verify-console.log'
        foreach ($artifact in @(
            @{ Guest = 'C:\gamebuddy-share\sandbox-result.json'; HostPath = $resultJson },
            @{ Guest = 'C:\gamebuddy-share\sandbox-result.txt'; HostPath = $resultTxt },
            @{ Guest = 'C:\gamebuddy-share\verify-console.log'; HostPath = $consoleLog }
        )) {
            $guestExists = Invoke-Command -Session $session -ScriptBlock {
                param($Path)
                Test-Path -LiteralPath $Path
            } -ArgumentList $artifact.Guest -ErrorAction Stop
            if ($guestExists) {
                Copy-Item -FromSession $session -LiteralPath $artifact.Guest -Destination $artifact.HostPath -Force -ErrorAction Stop
            }
        }

        Write-Host ("direct_run_dir:" + $runDir)
        Write-Host ("direct_exit_code:" + $exitCode)
        if (-not (Test-Path -LiteralPath $resultJson -PathType Leaf)) {
            Fail 'direct_result_missing' ('验收未生成 sandbox-result.json。日志：' + $consoleLog) ('Acceptance did not produce sandbox-result.json. Console log: ' + $consoleLog)
        }
        $summary = Get-Content -Raw -LiteralPath $resultJson | ConvertFrom-Json
        Write-Host ("productChecks=" + $summary.productChecks + " failingCount=" + $summary.failingCount + " ok=" + $summary.ok)
        if ($summary.ok -ne $true) {
            $failing = @($summary.failing)
            Write-Host ("failing: " + ($failing -join '; '))
            exit 1
        }
        Write-Host 'direct_acceptance_passed'
    } finally {
        if ($null -ne $session) {
            Remove-PSSession -Session $session -ErrorAction SilentlyContinue
        }
    }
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
    }
} catch {
    Fail 'unexpected_error' ('执行失败：' + $_.Exception.Message) ('Operation failed: ' + $_.Exception.Message)
}
