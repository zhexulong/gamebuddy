import { execFile, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function execFileAsync(command, args, options) {
  return new Promise((resolveExec, rejectExec) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        rejectExec(error);
        return;
      }
      resolveExec({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

export function buildWindowProbeScript() {
  return `param([string]$Action,[long]$Value)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GbAudioProbeWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static long FindVisibleWindow(uint target) {
    long best = 0;
    long bestArea = -1;
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid != target) return true;
      if (!IsWindowVisible(h)) return true;
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      long w = (long)r.R - (long)r.L;
      long hgt = (long)r.B - (long)r.T;
      long area = w * hgt;
      if (w > 0 && hgt > 0 && area > bestArea) { bestArea = area; best = h.ToInt64(); }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static bool Alive(long h) { return IsWindow(new IntPtr(h)); }
  public static bool Visible(long h) { return IsWindowVisible(new IntPtr(h)); }
  public static bool Hide(long h) { return ShowWindow(new IntPtr(h), 0); }
  public static bool Show(long h) { return ShowWindow(new IntPtr(h), 5); }
  public static bool CloseWindow(long h) { return PostMessageW(new IntPtr(h), 0x0010, IntPtr.Zero, IntPtr.Zero); }
}
'@
function Write-ProbeJson($value) {
  Write-Output ($value | ConvertTo-Json -Compress -Depth 4)
}
if ($Action -eq "find") {
  $found = [GbAudioProbeWin]::FindVisibleWindow([uint32]$Value)
  Write-ProbeJson @{ ok = $true; action = "find"; hwnd = $found; visible = ($found -ne 0) }
} elseif ($Action -eq "close") {
  $aliveBefore = [GbAudioProbeWin]::Alive($Value)
  $visibleBefore = [GbAudioProbeWin]::Visible($Value)
  $postReturned = $false
  if ($aliveBefore) { $postReturned = [GbAudioProbeWin]::CloseWindow($Value) }
  Start-Sleep -Milliseconds 200
  $visibleAfter = [GbAudioProbeWin]::Visible($Value)
  Write-ProbeJson @{ ok = ($aliveBefore -and -not $visibleAfter); action = "close"; hwnd = $Value; aliveBefore = $aliveBefore; visibleBefore = $visibleBefore; postReturned = $postReturned; visibleAfter = $visibleAfter }
} elseif ($Action -eq "hide") {
  $aliveBefore = [GbAudioProbeWin]::Alive($Value)
  $visibleBefore = [GbAudioProbeWin]::Visible($Value)
  $hideReturned = $false
  if ($aliveBefore) { $hideReturned = [GbAudioProbeWin]::Hide($Value) }
  Start-Sleep -Milliseconds 60
  $visibleAfter = [GbAudioProbeWin]::Visible($Value)
  Write-ProbeJson @{ ok = ($aliveBefore -and -not $visibleAfter); action = "hide"; hwnd = $Value; aliveBefore = $aliveBefore; visibleBefore = $visibleBefore; hideReturned = $hideReturned; visibleAfter = $visibleAfter }
} elseif ($Action -eq "show") {
  $aliveBefore = [GbAudioProbeWin]::Alive($Value)
  $visibleBefore = [GbAudioProbeWin]::Visible($Value)
  $showReturned = $false
  if ($aliveBefore) { $showReturned = [GbAudioProbeWin]::Show($Value) }
  Start-Sleep -Milliseconds 60
  $visibleAfter = [GbAudioProbeWin]::Visible($Value)
  Write-ProbeJson @{ ok = ($aliveBefore -and $visibleAfter); action = "show"; hwnd = $Value; aliveBefore = $aliveBefore; visibleBefore = $visibleBefore; showReturned = $showReturned; visibleAfter = $visibleAfter }
} elseif ($Action -eq "state") {
  Write-ProbeJson @{ ok = $true; action = "state"; hwnd = $Value; aliveBefore = [GbAudioProbeWin]::Alive($Value); visibleBefore = [GbAudioProbeWin]::Visible($Value); visibleAfter = [GbAudioProbeWin]::Visible($Value) }
} else {
  Write-ProbeJson @{ ok = $false; action = $Action; error = "unknown_action" }
}`;
}

export function parseWindowProbeOutput(stdout) {
  const text = String(stdout ?? "").trim();
  const lines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  const last = lines.length > 0 ? lines[lines.length - 1].trim() : "";
  let parsed;
  try {
    parsed = JSON.parse(last);
  } catch {
    throw new Error("window_probe_output_unparseable");
  }
  if (!isRecord(parsed)) throw new Error("window_probe_output_invalid");
  const hwnd = finiteOrNull(parsed.hwnd);
  return {
    ok: parsed.ok === true,
    action: typeof parsed.action === "string" ? parsed.action.slice(0, 32) : null,
    hwnd: hwnd !== null && hwnd > 0 ? hwnd : 0,
    visible: parsed.visible === true || parsed.visibleAfter === true,
    visibleBefore: parsed.visibleBefore === true,
    visibleAfter: parsed.visibleAfter === true,
    aliveBefore: parsed.aliveBefore === true,
    detail: parsed,
  };
}

function launchRestoreInstance(restoreLaunch, spawnImpl) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(restoreLaunch.command, Array.isArray(restoreLaunch.args) ? restoreLaunch.args : [], {
        cwd: restoreLaunch.cwd,
        env: restoreLaunch.env,
        stdio: "ignore",
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        launched: false,
        exited: false,
        error: String(error && error.message ? error.message : error).slice(0, 160),
      });
      return;
    }
    let settled = false;
    const finish = (info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(info);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ launched: true, pid: child.pid, exited: false, timedOut: true });
    }, 5_000);
    if (typeof timer.unref === "function") timer.unref();
    child.once("exit", (code, signal) => finish({ launched: true, pid: child.pid, exited: true, code, signal }));
    child.once("error", (error) =>
      finish({
        launched: true,
        pid: child.pid,
        exited: false,
        error: String(error && error.message ? error.message : error).slice(0, 160),
      }),
    );
  });
}

export function createWindowController({
  pid,
  scriptPath,
  execFileImpl = execFileAsync,
  restoreLaunch = null,
  spawnImpl = spawn,
} = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new RangeError("invalid_window_pid");
  if (typeof scriptPath !== "string" || scriptPath.length === 0) throw new RangeError("invalid_window_script_path");
  let hwnd = null;
  const run = async (action, value) => {
    const result = await execFileImpl(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, action, String(value)],
      { windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
    );
    const output = isRecord(result) && result.stdout !== undefined ? result.stdout : result;
    return parseWindowProbeOutput(output);
  };
  return {
    async findVisibleWindow() {
      const parsed = await run("find", pid);
      if (parsed.hwnd > 0) {
        hwnd = parsed.hwnd;
        return hwnd;
      }
      return null;
    },
    async hide() {
      let target = hwnd;
      for (let attempt = 0; attempt < 50 && !target; attempt += 1) {
        try {
          const parsed = await run("find", pid);
          if (parsed.hwnd > 0) target = parsed.hwnd;
        } catch {}
        if (!target) await delay(200);
      }
      if (!target)
        return { ok: false, reason: "main_window_handle_missing", hwnd: 0, visibleBefore: false, visibleAfter: false };
      hwnd = target;
      let parsed = await run("close", target);
      for (let attempt = 0; attempt < 20 && parsed.aliveBefore && parsed.visibleAfter; attempt += 1) {
        await delay(100);
        parsed = await run("state", target);
      }
      return {
        ok: parsed.aliveBefore && parsed.visibleAfter === false,
        hwnd: target,
        visibleBefore: parsed.visibleBefore,
        visibleAfter: parsed.visibleAfter,
        detail: parsed.detail,
      };
    },
    async show(targetHwnd = hwnd) {
      const target = targetHwnd || hwnd;
      if (!target)
        return { ok: false, reason: "missing_window_handle", hwnd: 0, visibleBefore: false, visibleAfter: false };
      let restoreLaunchResult = null;
      let parsed;
      if (restoreLaunch !== null) {
        restoreLaunchResult = await launchRestoreInstance(restoreLaunch, spawnImpl);
        parsed = await run("state", target);
        for (let attempt = 0; attempt < 50 && parsed.aliveBefore && !parsed.visibleAfter; attempt += 1) {
          await delay(100);
          parsed = await run("state", target);
        }
        if (!(parsed.aliveBefore && parsed.visibleAfter)) parsed = await run("show", target);
      } else {
        parsed = await run("show", target);
      }
      const result = {
        ok: parsed.aliveBefore && parsed.visibleAfter === true,
        hwnd: target,
        visibleBefore: parsed.visibleBefore,
        visibleAfter: parsed.visibleAfter,
        detail: parsed.detail,
      };
      if (restoreLaunchResult !== null) result.restoreLaunch = restoreLaunchResult;
      return result;
    },
  };
}

export function buildTaskkillArgs(pid) {
  if (!Number.isInteger(pid) || pid <= 0) throw new RangeError("invalid_taskkill_pid");
  return ["/PID", String(pid), "/T", "/F"];
}
