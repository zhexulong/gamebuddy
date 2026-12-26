import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";

import { resolveWindowsNativeHelperExecutable } from "./windows-native-helper-client.js";
import { requireWindowsPowerShell } from "./windows-powershell-executable.js";
import { prepareWindowsPlayerLaunchedAiClientJobAssembly } from "./windows-player-launched-ai-client-job-assembly.js";

export type ContainedPlayerLaunchedAiClient = Readonly<{
  pid: number;
  creationDate: string;
  stop(): Promise<void>;
}>;

type LaunchSpec = Readonly<{
  executable: string;
  args: readonly string[];
  cwd: string;
  environment: Readonly<Record<string, string>>;
}>;

const START_TIMEOUT_MS = 15_000; // policy-anchor: host/src/composition/desktop-host-reclamation-budget.test.ts START_TIMEOUT_MS
const STOP_TIMEOUT_MS = 5_000; // policy-anchor: host/src/composition/desktop-host-reclamation-budget.test.ts STOP_TIMEOUT_MS

/**
 * Starts the isolated AI client inside a Windows Job Object whose only owner is
 * a short-lived helper. Closing the helper's stdin, the helper exiting, or this
 * Host closing the Job handle all terminate the AI client through
 * KILL_ON_JOB_CLOSE; the player's game process is never part of this Job.
 */
export async function startContainedPlayerLaunchedAiClient(spec: LaunchSpec): Promise<ContainedPlayerLaunchedAiClient> {
  if (process.platform !== "win32") throw new Error("windows_player_launched_containment_required");
  if (
    spec.executable.length === 0 ||
    spec.cwd.length === 0 ||
    Object.keys(spec.environment).some((key) => key.length === 0 || key.includes("\0"))
  )
    throw new Error("invalid_ai_client_launch_spec");
  const nativeHelperPath = resolveWindowsNativeHelperExecutable(process.env);
  let child: ChildProcessWithoutNullStreams;
  if (nativeHelperPath !== undefined) {
    child = spawn(nativeHelperPath, ["job-runner"], { stdio: "pipe", windowsHide: true });
  } else {
    const helperAsset = fileURLToPath(new URL("./windows-player-launched-ai-client-job.ps1", import.meta.url));
    const jobAssembly = prepareWindowsPlayerLaunchedAiClientJobAssembly(helperAsset);
    child = spawn(
      requireWindowsPowerShell(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        helperAsset,
        "-JobAssemblyPath",
        jobAssembly,
      ],
      { stdio: "pipe", windowsHide: true },
    );
  }
  const launchLine = JSON.stringify(spec);
  if (launchLine.length > 16 * 1024) {
    child.kill();
    throw new Error("ai_client_launch_spec_too_large");
  }
  child.stdin.write(`${launchLine}\n`);
  const response = await new Promise<{ ok: true; pid: number; creationDate: string } | { ok: false; code: string }>(
    (resolve) => {
      let buffer = "";
      let settled = false;
      const finish = (value: { ok: true; pid: number; creationDate: string } | { ok: false; code: string }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.stdout.off("data", onData);
        child.off("exit", onExit);
        resolve(value);
      };
      const onData = (chunk: Buffer): void => {
        buffer += chunk.toString("utf8");
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        try {
          const parsed = JSON.parse(line) as unknown;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            const value = parsed as Record<string, unknown>;
            if (
              value.ok === true &&
              typeof value.pid === "number" &&
              Number.isSafeInteger(value.pid) &&
              value.pid > 0 &&
              typeof value.creationDate === "string" &&
              value.creationDate.length > 0
            )
              finish({ ok: true, pid: value.pid, creationDate: value.creationDate });
            else finish({ ok: false, code: typeof value.code === "string" ? value.code : "launch_failed" });
          } else finish({ ok: false, code: "launch_failed" });
        } catch {
          finish({ ok: false, code: "launch_response_invalid" });
        }
      };
      const onExit = (): void => finish({ ok: false, code: "containment_helper_exited" });
      const timer = setTimeout(() => finish({ ok: false, code: "containment_helper_timeout" }), START_TIMEOUT_MS);
      child.stdout.on("data", onData);
      child.once("exit", onExit);
    },
  );
  if (!response.ok) {
    child.kill();
    throw new Error(response.code);
  }
  let stopPromise: Promise<void> | undefined;
  return Object.freeze({
    pid: response.pid,
    creationDate: response.creationDate,
    stop: async () => {
      if (stopPromise !== undefined) return stopPromise;
      stopPromise = (async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.stdin.end();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill();
            resolve();
          }, STOP_TIMEOUT_MS);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      })();
      return stopPromise;
    },
  });
}
