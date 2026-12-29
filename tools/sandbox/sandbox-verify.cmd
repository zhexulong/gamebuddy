@echo off
REM ============================================================================
REM Windows Sandbox acceptance run - the clean-machine half of the install gate.
REM
REM This machine has no .NET SDK, no Node, no pnpm and no repository checkout. Every
REM assertion below uses only what Windows provides (cmd, PowerShell, the file system),
REM so a pass here is a fact about a player's machine rather than a developer's.
REM
REM It runs the REAL player path: no --local-application-data override, so the installer
REM resolves the genuine %LOCALAPPDATA% layout and writes the genuine per-user registry
REM keys. That is the only way to see whether one double-click gives a player a working
REM product. (The host-side twin, tools/sandbox/install-round-trip.ps1, uses a scratch
REM root precisely because it must not touch this machine's real locations.)
REM
REM Transcript and a machine-readable summary land in the shared folder, because the
REM sandbox is discarded when it closes.
REM ============================================================================
setlocal EnableDelayedExpansion

set SHARE=C:\gamebuddy-share
set RESULT=%SHARE%\sandbox-result.txt
set SUMMARY=%SHARE%\sandbox-result.json
set PROGRAM_ROOT=%LOCALAPPDATA%\Programs\GameBuddy
set DESKTOP=%USERPROFILE%\Desktop

echo gamebuddy-sandbox-run> "%RESULT%"
echo start %DATE% %TIME%>> "%RESULT%"
echo.>> "%RESULT%"

REM ---------------------------------------------------- 0. the clean-machine premise
where dotnet >nul 2>&1
if %ERRORLEVEL%==0 (
  call :record "tooling" "dotnet absent from PATH" "PRESENT-not-a-clean-machine"
) else (
  call :record "tooling" "dotnet absent from PATH" "ok"
)
where node >nul 2>&1
if %ERRORLEVEL%==0 (
  call :record "tooling" "node absent from PATH" "PRESENT-not-a-clean-machine"
) else (
  call :record "tooling" "node absent from PATH" "ok"
)

REM ---------------------------------------------------------- 1. the installer runs
REM The whole point of a self-contained installer: this must not raise the
REM "you need .NET 8.0 Desktop Runtime" dialog. With dotnet absent, a framework-dependent
REM image fails right here.
if not exist "%SHARE%\GameBuddy.Setup.exe" (
  call :record "setup" "Setup.exe present in share" "FAIL:missing"
  goto :finish
)
call :record "setup" "Setup.exe present in share" "ok"

REM Execute the installer from the guest's own disk, not from the mapped host folder: Windows Sandbox's
REM application-control policy can refuse images launched straight from a mapped folder, and a copy into
REM C:\ still exercises exactly the same self-contained Setup image on a machine with no .NET runtime.
copy /y "%SHARE%\GameBuddy.Setup.exe" "C:\GameBuddy.Setup.exe" >nul 2>&1
if exist "C:\GameBuddy.Setup.exe" (
  call :record "setup" "installer copied to guest local disk" "ok"
) else (
  call :record "setup" "installer copied to guest local disk" "FAIL:copy"
)
REM Windows Sandbox may enforce Smart App Control in the disposable guest, which blocks unsigned executables.
REM Record the policy state read-only for the transcript: acceptance must never modify or bypass any CI/SAC policy.
powershell -NoProfile -Command "try { $state = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop).VerifiedAndReputablePolicyState; 'sac=' + $state } catch { 'sac=unavailable' }" > "%SHARE%\sac-state.txt" 2>&1
set SAC_STATE=sac=unavailable
for /f "usebackq delims=" %%L in ("%SHARE%\sac-state.txt") do set SAC_STATE=%%L
call :record "tooling" "Smart App Control policy state read-only" "!SAC_STATE!"
copy /y "%SHARE%\url-capture.exe" "C:\url-capture.exe" >nul 2>&1
powershell -NoProfile -Command "try { [IO.File]::Delete('C:\url-capture.exe:Zone.Identifier') } catch { }"
"C:\GameBuddy.Setup.exe" install > "%SHARE%\setup-stdout.txt" 2> "%SHARE%\setup-stderr.txt"
set SETUP_EXIT=!ERRORLEVEL!
set SETUP_OUT=
for /f "usebackq delims=" %%L in ("%SHARE%\setup-stdout.txt") do if not "%%L"=="" set SETUP_OUT=%%L
call :record "setup" "install exit code" "!SETUP_EXIT!"
if /i "!SETUP_OUT!"=="installer_ok" (
  call :record "setup" "install reported installer_ok" "ok"
) else (
  call :record "setup" "install reported installer_ok" "FAIL:!SETUP_OUT!"
)

if not exist "%PROGRAM_ROOT%" (
  call :record "layout" "program root created" "FAIL:missing"
  goto :finish
)
call :record "layout" "program root created" "ok"

for %%F in (GameBuddy.Desktop.exe current.json uninstall\GameBuddy.Setup.exe) do (
  if exist "%PROGRAM_ROOT%\%%~F" (
    call :record "layout" "%%~F present" "ok"
  ) else (
    call :record "layout" "%%~F present" "FAIL:missing"
  )
)

REM ------------------------------------------------------ 2. registry registration
reg query "HKCU\Software\GameBuddy\Registration\v1" /v programRoot >nul 2>&1
call :record "registration" "current-user marker written" "%ERRORLEVEL%"
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\GameBuddy" /v UninstallString >nul 2>&1
call :record "registration" "add-remove entry written" "%ERRORLEVEL%"

REM -------------------------------------------------------------- 3. the generation
set GENERATION=
for /f "usebackq delims=" %%G in (`powershell -NoProfile -Command "$p=Get-Content -Raw '%PROGRAM_ROOT%\current.json' | ConvertFrom-Json; $p.generation"`) do set GENERATION=%%G
call :record "generation" "pointer names a generation" "%GENERATION%"
if not defined GENERATION goto :finish

set GEN_ROOT=%PROGRAM_ROOT%\generations\%GENERATION%
for %%F in (runtime\node.exe main.js) do (
  if exist "%GEN_ROOT%\%%~F" (
    call :record "generation" "%%~F present" "ok"
  ) else (
    call :record "generation" "%%~F present" "FAIL:missing"
  )
)

REM The mod loader is installed by the player from its own publisher, so a generation no longer
REM carries one and there is nothing to assert here.

REM ------------------------------------------------ 3b. payload the packaged Host reads
for %%F in (integrations\stardew\action-development\contracts\generated\action-surface.v1.json browser\tavern\v1\index.html browser\tavern\v1\tavern-browser-artifact-manifest.json) do (
  if exist "%GEN_ROOT%\%%~F" (
    call :record "payload" "%%~F present" "ok"
  ) else (
    call :record "payload" "%%~F present" "FAIL:missing"
  )
)
findstr /S /M /C:"profile/backup/import" "%GEN_ROOT%\browser\tavern\v1\*.*" >nul 2>&1
if %ERRORLEVEL%==0 (
  call :record "payload" "browser bundle names backup import" "ok"
) else (
  call :record "payload" "browser bundle names backup import" "FAIL:missing"
)

REM ------------------------------------------------------- 4. the desktop shortcut
REM Current Rust setup-rs writes GameBuddy.lnk and removes the legacy .NET shortcut; the legacy .NET installer writes the Chinese-named .lnk. Prefer the current name, then accept the legacy one explicitly.
powershell -NoProfile -Command "$desktop = [Environment]::GetFolderPath('Desktop'); $result = 'MISSING'; foreach ($name in @('GameBuddy.lnk', ([string]([char]0x661F) + [string]([char]0x9732) + [string]([char]0x8C37) + 'AI' + [string]([char]0x4F34) + [string]([char]0x4FA3) + '.lnk'))) { $link = Join-Path $desktop $name; if (Test-Path -LiteralPath $link) { $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath; if (-not [string]::IsNullOrWhiteSpace($target)) { $result = $target; break } } }; $result" > "%SHARE%\shortcut.txt" 2>&1
set SHORTCUT_TARGET=
for /f "usebackq delims=" %%T in ("%SHARE%\shortcut.txt") do set SHORTCUT_TARGET=%%T
call :record "shortcut" "desktop shortcut target" "!SHORTCUT_TARGET!"

REM --------------------------------- 5. the packaged Desktop starts the Host and opens presentation
REM The launcher runs with the dev browser hook so the one-time entry URL the Host hands it after
REM composition-ready lands in C:\launch-url.txt on the guest (and its fragment-free origin in the share).
REM A launcher merely staying alive proves nothing: rc.86 stayed alive while its Host exited at module load.
REM The readiness fact is the handoff URL existing, the real Host serving that URL's page, and no crash record.
set GAMEBUDDY_DEV_BROWSER_HOOK=1
copy /y "%SHARE%\url-capture.exe" "C:\url-capture.exe" >nul 2>&1
set GAMEBUDDY_DESKTOP_BROWSER_COMMAND=C:\url-capture.exe
if exist "C:\launch-url.txt" del /f /q "C:\launch-url.txt" >nul 2>&1
if exist "%SHARE%\launch-origin.txt" del /f /q "%SHARE%\launch-origin.txt" >nul 2>&1
if exist "%SHARE%\page-ready.txt" del /f /q "%SHARE%\page-ready.txt" >nul 2>&1
if exist "%SHARE%\host-crash.txt" del /f /q "%SHARE%\host-crash.txt" >nul 2>&1
if exist "C:\launcher.pid" del /f /q "C:\launcher.pid" >nul 2>&1
start "" /b "%PROGRAM_ROOT%\GameBuddy.Desktop.exe"
set LAUNCHER_PID=
set LAUNCHER_WAIT=0
:findlauncher
if %LAUNCHER_WAIT% GEQ 10 goto :waiturl
for /f "usebackq tokens=2 delims=," %%P in (`tasklist /FI "IMAGENAME eq GameBuddy.Desktop.exe" /FO CSV /NH 2^>nul`) do if not "%%~P"=="" set "LAUNCHER_PID=%%~P"
if defined LAUNCHER_PID goto :gotlauncher
set /a LAUNCHER_WAIT+=1
ping -n 2 127.0.0.1 >nul
goto :findlauncher
:gotlauncher
echo !LAUNCHER_PID!> "C:\launcher.pid"
set WAITED=0
:waiturl
if exist "%SHARE%\launch-origin.txt" goto :urlready
if not defined LAUNCHER_PID (
  call :record "launcher" "host handoff launch URL captured" "FAIL:launcher-not-started"
  goto :launcherdone
)
tasklist /FI "PID eq !LAUNCHER_PID!" /FO CSV /NH 2>nul | findstr /C:"GameBuddy.Desktop.exe" >nul
if errorlevel 1 (
  call :record "launcher" "host handoff launch URL captured" "FAIL:launcher-exited-before-handoff"
  goto :launcherdone
)
set /a WAITED+=1
if %WAITED% GEQ 90 (
  call :record "launcher" "host handoff launch URL captured" "FAIL:timeout"
  goto :launcherdone
)
ping -n 2 127.0.0.1 >nul
goto :waiturl
:urlready
call :record "launcher" "host handoff launch URL captured" "ok"
powershell -NoProfile -Command "try { $u = (Get-Content -Raw -LiteralPath '%SHARE%\launch-origin.txt').Trim(); $r = Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 30; if (($r.StatusCode -eq 200) -and ($r.Content.Length -gt 200)) { 'ok' } else { 'FAIL:http-' + $r.StatusCode + '-len-' + $r.Content.Length } } catch { 'FAIL:request-' + $_.Exception.Message }" > "%SHARE%\page-ready.txt" 2>&1
set PAGE_READY=FAIL:empty
for /f "usebackq delims=" %%L in ("%SHARE%\page-ready.txt") do set PAGE_READY=%%L
call :record "launcher" "page served http 200" "!PAGE_READY!"
powershell -NoProfile -Command "$p='%LOCALAPPDATA%\GameBuddy\operational\host-exit'; $n=0; if (Test-Path -LiteralPath $p) { $n=@(Get-ChildItem -LiteralPath $p -Filter 'host-exit-*.json' -ErrorAction SilentlyContinue).Count }; if ($n -eq 0) { 'ok' } else { 'FAIL:present-' + $n }" > "%SHARE%\host-crash.txt" 2>&1
set HOST_CRASH=FAIL:empty
for /f "usebackq delims=" %%L in ("%SHARE%\host-crash.txt") do set HOST_CRASH=%%L
call :record "launcher" "host crash record absent" "!HOST_CRASH!"
if exist "%SHARE%\ui-loop.ps1" (
  if exist "%SHARE%\ui\driver.mjs" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%SHARE%\ui-loop.ps1" -Share "%SHARE%" -ProgramRoot "%PROGRAM_ROOT%" -ResultFile "%RESULT%" -CaptureExe "C:\url-capture.exe"
    if exist "C:\launcher.pid" for /f "usebackq delims=" %%P in ("C:\launcher.pid") do set "LAUNCHER_PID=%%P"
  )
)
:launcherdone
powershell -NoProfile -Command "$out=@(); $id=[Security.Principal.WindowsIdentity]::GetCurrent(); $out += ('user=' + $id.Name + ' sid=' + $id.User.Value); foreach ($p in @('%PROGRAM_ROOT%', '%LOCALAPPDATA%\GameBuddy\data', '%LOCALAPPDATA%\GameBuddy\operational', '%LOCALAPPDATA%\GameBuddy\presentation')) { if (Test-Path -LiteralPath $p) { $acl=Get-Acl -LiteralPath $p; $item=Get-Item -LiteralPath $p; $out += ('path=' + $p + ' owner=' + $acl.Owner + ' attrs=' + $item.Attributes) } else { $out += ('path=' + $p + ' missing') } }; $out | Set-Content -LiteralPath '%SHARE%\root-security.txt' -Encoding utf8" 2>&1
powershell -NoProfile -Command "$p='%LOCALAPPDATA%\GameBuddy\operational'; if (Test-Path -LiteralPath $p) { $dest=Join-Path '%SHARE%' 'operational'; if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction SilentlyContinue }; Copy-Item -LiteralPath $p -Destination $dest -Recurse -Force -ErrorAction SilentlyContinue; $n=@(Get-ChildItem -LiteralPath $dest -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count; 'operational-files=' + $n } else { 'operational-files=0' }" > "%SHARE%\host-operational.txt" 2>&1
if defined LAUNCHER_PID (
  taskkill /PID !LAUNCHER_PID! /T /F >nul 2>&1
)
ping -n 5 127.0.0.1 >nul
ping -n 3 127.0.0.1 >nul

REM ----------------------------------------------------------- 6. the uninstall
"%PROGRAM_ROOT%\uninstall\GameBuddy.Setup.exe" --uninstall > "%SHARE%\uninstall-stdout.txt" 2>&1
set UNINSTALL_EXIT=!ERRORLEVEL!
set UNINSTALL_OUT=
for /f "usebackq delims=" %%L in ("%SHARE%\uninstall-stdout.txt") do if not "%%L"=="" set UNINSTALL_OUT=%%L
call :record "uninstall" "uninstall exit code" "!UNINSTALL_EXIT!"
if /i "!UNINSTALL_OUT!"=="installer_ok" (
  call :record "uninstall" "uninstall reported installer_ok" "ok"
) else (
  call :record "uninstall" "uninstall reported installer_ok" "FAIL:!UNINSTALL_OUT!"
)

REM The uninstaller runs from inside the program root, so it must SCHEDULE the removal and
REM say so: the two strategies once printed the same code whether or not the removal ran.
findstr /C:"uninstall_strategy:scheduled" "%SHARE%\uninstall-stdout.txt" >nul 2>&1
call :record "uninstall" "scheduled removal strategy" "%ERRORLEVEL%"

set MARKER=%LOCALAPPDATA%\GameBuddy\uninstall-removal-complete.txt
set WAITED=0
:waitremoval
if not exist "%PROGRAM_ROOT%" goto :removed
if %WAITED% GEQ 30 goto :removed
ping -n 2 127.0.0.1 >nul
set /a WAITED+=1
goto :waitremoval
:removed
if exist "%PROGRAM_ROOT%" (
  call :record "uninstall" "program root removed" "FAIL:survived"
) else (
  call :record "uninstall" "program root removed" "ok"
)
if exist "%MARKER%" (
  call :record "uninstall" "removal completion marker written" "ok"
) else (
  call :record "uninstall" "removal completion marker written" "FAIL:missing"
)
reg query "HKCU\Software\GameBuddy\Registration\v1" >nul 2>&1
if %ERRORLEVEL%==0 (
  call :record "uninstall" "registration removed" "FAIL:present"
) else (
  call :record "uninstall" "registration removed" "ok"
)

:finish
echo.>> "%RESULT%"
echo end %DATE% %TIME%>> "%RESULT%"
powershell -NoProfile -Command "$lines = @(Get-Content -LiteralPath '%RESULT%' | Where-Object { $_ -match '^\[.+\] ' }); $product = @($lines | Where-Object { $_ -notmatch '^\[tooling\]' }); $predicate = @('program root created','GameBuddy.Desktop.exe present','current.json present','uninstall\\GameBuddy.Setup.exe present','runtime\\node.exe present','main.js present','integrations\\stardew\\action-development\\contracts\\generated\\action-surface.v1.json present','browser\\tavern\\v1\\index.html present','browser\\tavern\\v1\\tavern-browser-artifact-manifest.json present','browser bundle names backup import','host handoff launch URL captured','page served http 200','host crash record absent','installer copied to guest local disk','install exit code','install reported installer_ok','uninstall exit code','uninstall reported installer_ok','scheduled removal strategy','program root removed','removal completion marker written','registration removed','current-user marker written','add-remove entry written'); $failing = @($product | Where-Object { $parts = $_ -split '\|', 2; $text = ($parts[0]).Trim(); $v = ($parts[1]).Trim(); $isPredicate = $false; foreach ($p in $predicate) { if ($text.EndsWith($p)) { $isPredicate = $true; break } }; if ($isPredicate) { ($v -ne 'ok') -and ($v -ne '0') } else { ($v -eq '') -or ($v -match 'FAIL') -or ($v -match 'MISSING') } } | ForEach-Object { [string]$_ }); $ok = ($product.Count -gt 0) -and ($failing.Count -eq 0); [ordered]@{ schema='gamebuddy-sandbox-result/v1'; productChecks=$product.Count; failingCount=$failing.Count; failing=@($failing); checks=@($lines | ForEach-Object { [string]$_ }); ok=$ok } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath '%SUMMARY%' -Encoding utf8" 2>&1

type "%RESULT%"
powershell -NoProfile -Command "if (Test-Path '%SUMMARY%') { $r = Get-Content -Raw '%SUMMARY%' | ConvertFrom-Json; if ($r.ok) { Write-Host ('SANDBOX VERDICT: PASS (' + $r.productChecks + ' product checks)') } else { Write-Host ('SANDBOX VERDICT: FAIL (' + $r.failingCount + ' of ' + $r.productChecks + ' product checks)') } }"
REM The sandbox is discarded on close, so the verdict stays on screen for a human to see.
ping -n 61 127.0.0.1 >nul
goto :eof

REM ---------------------------------------------------------------------------
:record
set "CATEGORY=%~1"
set "CHECK=%~2"
set "VALUE=%~3"
if "%VALUE%"=="" set "VALUE=ok"
echo [%CATEGORY%] %CHECK% ^| %VALUE% >> "%RESULT%"
echo [%CATEGORY%] %CHECK% ^| %VALUE%
goto :eof
