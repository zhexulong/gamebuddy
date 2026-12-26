import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PLAYER_LAUNCHED_PROTOCOL_VERSION,
  type PlayerLaunchedCompanionSessionService,
} from "./player-launched-companion-session.js";
import { resolveWindowsNativeHelperExecutable } from "./windows-native-helper-client.js";
import { requireWindowsPowerShell } from "./windows-powershell-executable.js";

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_LINE_BYTES = 16 * 1024;

export type PlayerLaunchedCompanionPipeServer = Readonly<{
  pipeName: string;
  discoveryPath: string;
  close(): Promise<void>;
}>;

export type PlayerLaunchedCompanionPipeServerTestDependencies = Readonly<{
  platform?: NodeJS.Platform;
  spawnHelper?: () => ChildProcessWithoutNullStreams;
  nativeHelperPath?: string;
}>;

type HelperFrame = Readonly<{ connectionId: string; line: string }>;

/**
 * Serves the player-launched session handshake on a same-user Windows named pipe.
 * The ACL and SID revalidation belong to the shared current-user pipe helper;
 * the pipe name is random per service start and published only in the
 * same-user discovery record read by the Mod, so no fixed name can be squatted.
 */
export async function startPlayerLaunchedCompanionPipeServer(
  service: PlayerLaunchedCompanionSessionService,
  options: Readonly<{ discoveryPath: string; pipeNameFactory?: () => string }>,
  testDependencies?: PlayerLaunchedCompanionPipeServerTestDependencies,
): Promise<PlayerLaunchedCompanionPipeServer> {
  if ((testDependencies?.platform ?? process.platform) !== "win32")
    throw new Error("windows_player_launched_service_required");
  if (options.discoveryPath.length === 0) throw new Error("invalid_player_launched_discovery_path");
  const pipeName = (options.pipeNameFactory ?? (() => `gamebuddy-player-launch-${randomUUID().replaceAll("-", "")}`))();
  if (!IDENTIFIER.test(pipeName)) throw new Error("invalid_player_launched_pipe_name");
  await mkdir(dirname(options.discoveryPath), { recursive: true });
  const temporaryDiscovery = `${options.discoveryPath}.${randomUUID().replaceAll("-", "")}.tmp`;
  await writeFile(
    temporaryDiscovery,
    `${JSON.stringify({
      schemaVersion: 1,
      protocolVersion: PLAYER_LAUNCHED_PROTOCOL_VERSION,
      pipeName,
      serviceInstanceId: service.serviceInstanceId,
    })}\n`,
    "utf8",
  );
  await rename(temporaryDiscovery, options.discoveryPath);

  const helperAsset = fileURLToPath(new URL("./windows-current-user-control-pipe.ps1", import.meta.url));
  let child: ChildProcessWithoutNullStreams;
  if (testDependencies?.spawnHelper !== undefined) {
    child = testDependencies.spawnHelper();
  } else {
    const nativeHelperPath =
      testDependencies?.nativeHelperPath ?? resolveWindowsNativeHelperExecutable(process.env, import.meta.url);
    if (nativeHelperPath !== undefined) {
      child = spawn(nativeHelperPath, ["control-pipe", "--pipe-name", pipeName], {
        stdio: "pipe",
        windowsHide: true,
      });
    } else {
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
          "-PipeName",
          pipeName,
        ],
        { stdio: "pipe", windowsHide: true },
      );
    }
  }
  let closed = false;
  let helperProtocolFailed = false;
  let closedPromise: Promise<void> | undefined;
  const connections = new Set<string>();
  const write = (connectionId: string, reply: unknown): void => {
    if (closed || child.stdin.destroyed) return;
    const payload = JSON.stringify({ connectionId, reply });
    if (Buffer.byteLength(payload, "utf8") > MAX_LINE_BYTES) return;
    child.stdin.write(`${payload}\n`);
  };
  const markHelperUnavailable = (): void => {
    for (const connectionId of connections) service.endConnection(connectionId);
    connections.clear();
  };
  const failHelperProtocol = (): void => {
    if (closed || helperProtocolFailed) return;
    helperProtocolFailed = true;
    markHelperUnavailable();
    if (!child.killed) child.kill();
  };
  child.stdout.on("error", markHelperUnavailable);
  child.on("error", markHelperUnavailable);
  child.stdout.once("end", markHelperUnavailable);
  child.stdout.once("close", markHelperUnavailable);
  child.stdin.on("error", markHelperUnavailable);
  const readline = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
  readline.on("error", markHelperUnavailable);
  readline.once("close", markHelperUnavailable);
  readline.on("line", (line) => {
    if (closed || helperProtocolFailed) return;
    let frame: HelperFrame;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        typeof (parsed as HelperFrame).connectionId !== "string" ||
        !IDENTIFIER.test((parsed as HelperFrame).connectionId) ||
        typeof (parsed as HelperFrame).line !== "string" ||
        Buffer.byteLength((parsed as HelperFrame).line, "utf8") > MAX_LINE_BYTES
      )
        throw new Error("invalid_helper_frame");
      frame = parsed as HelperFrame;
    } catch {
      failHelperProtocol();
      return;
    }
    connections.add(frame.connectionId);
    void service
      .handleLine(frame.connectionId, frame.line)
      .then((reply) => write(frame.connectionId, reply))
      .catch(() => write(frame.connectionId, { ok: false, code: "service_request_failed" }));
  });

  return Object.freeze({
    pipeName,
    discoveryPath: options.discoveryPath,
    close: async () => {
      if (closedPromise !== undefined) return closedPromise;
      closed = true;
      closedPromise = (async () => {
        await rm(options.discoveryPath, { force: true }).catch(() => undefined);
        markHelperUnavailable();
        if (!child.killed) child.kill();
        await new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          const timer = setTimeout(resolve, 1_000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      })();
      return closedPromise;
    },
  });
}

export function playerLaunchedDiscoveryPath(dataRoot: string): string {
  return join(dataRoot, "player-launched-service.json");
}
