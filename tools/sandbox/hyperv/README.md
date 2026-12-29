# Hyper-V Windows 11 Pro acceptance VM

`manage-gamebuddy-vm.ps1` creates and checkpoints a clean Windows 11 Pro Hyper-V VM so the 34-item clean-machine
acceptance matrix can run in an isolated full Windows desktop without Windows Sandbox's short session limit.
It never modifies Smart App Control or any CI/registry policy.

## Defaults

| Setting | Value |
|---|---|
| VM name | `GameBuddy-Win11-Acceptance` |
| VM root | `F:\HyperV\GameBuddyTest` |
| Memory | 4 GB |
| Processors | 4 vCPU |
| Disk | 64 GB dynamic VHDX |
| Generation | Generation 2, Secure Boot + TPM enabled |
| Clean checkpoint | `clean-sac-off` |
| Legacy checkpoint | `legacy-dotnet-with-draft` |

The helper fails closed with bilingual (Chinese/English) diagnostics when the shell is neither elevated nor a
member of `BUILTIN\Hyper-V Administrators`, when `Microsoft-Hyper-V-All` / `Get-VM` is unavailable, or when
`-Action Create` has a missing/invalid `-IsoPath`. Members of `BUILTIN\Hyper-V Administrators` can run `Status`,
the checkpoint/restore actions and `RunDirect` without UAC elevation; a non-elevated shell skips the
`Get-WindowsOptionalFeature` query gracefully because that cmdlet itself requires elevation, and still verifies the
Hyper-V PowerShell cmdlets are present. Smart App Control is never modified.

## 1. Enable Hyper-V (Administrator PowerShell, then reboot)

```powershell
Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All -NoRestart
Restart-Computer
```

## 2. Download Windows 11 Pro ISO

Download a Windows 11 Pro x64 ISO and place it on the `F:` drive, for example:

```text
F:\HyperV\ISO\Win11_24H2_English_x64.iso
```

## 3. Create the VM

From the repository root in an elevated PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 `
  -Action Create -IsoPath "F:\HyperV\ISO\Win11_24H2_English_x64.iso"
```

Start it and connect to the console:

```powershell
Start-VM -Name GameBuddy-Win11-Acceptance
vmconnect.exe localhost GameBuddy-Win11-Acceptance
```

Install Windows 11 Pro in the VM with a local administrator account (for example `GameBuddy`). Install
Hyper-V integration services if your ISO prompts for them.

## 4. Configure Smart App Control normally, once

Inside the VM, open **Windows Security → App & browser control → Smart App Control** and configure it through
the normal Windows settings UI. Do this once before taking either checkpoint. Never alter security policy by
registry edits or command-line overrides; the helper contains no SAC/registry bypass code and only reads or
prints VM status.

Shut down the VM from inside Windows (`shutdown /s`), then take the clean checkpoint:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action CheckpointClean
```

This creates `clean-sac-off`: clean Windows 11 Pro, SAC configured normally through Windows Security, no
GameBuddy installation.

## 5. Prepare the legacy checkpoint

Restore the clean checkpoint (starts the VM):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action RestoreClean
```

Inside the VM, install the legacy `.NET` baseline `GameBuddy.Setup.exe`, launch it once, and create a persisted
unsent chat draft. Shut down the VM from inside Windows, then take the second checkpoint:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action CheckpointLegacy
```

This creates `legacy-dotnet-with-draft`.

## 6. Run acceptance directly in the VM

Restore the required baseline and start the VM:

```powershell
# clean install/uninstall matrix
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action RestoreClean

# or: legacy .NET -> Rust upgrade matrix
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action RestoreLegacy
```

Stage and run the clean-machine verifier inside the running VM via PowerShell Direct (the guest credential is the
local administrator account created in step 3):

```powershell
# legacy .NET 34-check sandbox-verify.cmd parity
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 `
  -Action RunDirect -Shell dotnet `
  -SetupPath "desktop\dist\release-dotnet\GameBuddy.Setup.exe" `
  -GuestCredential (Get-Credential GameBuddy)

# clean Tauri + setup-rs matrix (install, shortcuts, Session 2 GUI, HTTP 200, close-X hide to tray,
# secondary intent open, --uninstall keeps data/EBWebView, reinstall + --uninstall --purge)
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 `
  -Action RunDirect -Shell tauri -Scenario clean `
  -SetupPath "desktop\dist\release-tauri\GameBuddy.Setup.exe" `
  -GuestCredential (Get-Credential GameBuddy)

# legacy .NET -> Tauri in-place upgrade over the legacy-dotnet-with-draft checkpoint
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 `
  -Action RunDirect -Shell tauri -Scenario upgrade `
  -SetupPath "desktop\dist\release-tauri\GameBuddy.Setup.exe" `
  -GuestCredential (Get-Credential GameBuddy)
```

RunDirect compiles `url-capture.cs` for the legacy path, stages the verifier, installer (and session-2 probe for
Tauri) into `C:\gamebuddy-share` in the VM, executes the gate, and copies `sandbox-result.json`, `sandbox-result.txt`,
`verify-console.log` and `session2-result.json` back under `F:\HyperV\GameBuddyTest\runs\direct-<timestamp>\`. It
fails closed on a missing installer, a stopped VM, missing guest credentials, or a non-passing verdict. The Tauri
matrix additionally asserts `GameBuddy.lnk` on Desktop and Start Menu, `%LOCALAPPDATA%\GameBuddy\data\EBWebView`
preservation on `--uninstall` versus removal on `--uninstall --purge`, zero `com.gamebuddy.tauri-spike` orphan, a
Session 2 interactive Tauri GUI with Host `node.exe`, `gamebuddy-win-helper.exe`, WebView2 using the durable
EBWebView profile, `host-discovery.json` HTTP 200, zero `host-exit` crash records, Close-X -> HideToTray with Host
alive, and Secondary Intent Open.

## 7. Prepare the legacy checkpoint

With the clean checkpoint restored and the VM running, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 `
  -Action PrepareLegacyCheckpoint -Shell dotnet `
  -SetupPath "desktop\dist\release-dotnet\GameBuddy.Setup.exe" `
  -GuestCredential (Get-Credential GameBuddy)
```

This installs the legacy .NET baseline with `--version 0.0.99-legacy.1`, verifies the legacy layout, desktop
`星露谷AI伴侣.lnk` and HKCU ARP, seeds durable user state (`context.db`, unsent draft, profile/memory,
`deployment-identity.json`, `deployment-manifest.json`) plus the legacy ARP duplicate fixture, shuts the guest down,
and creates or replaces the `legacy-dotnet-with-draft` checkpoint. `RestoreLegacy` then restores that checkpoint for
the `-Shell tauri -Scenario upgrade` run, which verifies preservation of the seeded state and cleanup of the old
.NET launcher, legacy shortcut and duplicate ARP entry while the new Tauri Host serves HTTP 200 with zero crash
records. The `clean-win11-base` snapshot is the parent clean baseline; `clean-sac-off` is the matching documented
alias and can be restored with `-Action RestoreClean`.

Always restore the appropriate checkpoint before each run.

## Status

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sandbox/hyperv/manage-gamebuddy-vm.ps1 -Action Status
```
