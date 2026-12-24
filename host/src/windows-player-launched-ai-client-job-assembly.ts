import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveWindowsSystemRoot } from "./windows-powershell-executable.js";

const COMPILER_PATH = ["Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"] as const;
const COMPILER_TIMEOUT_MS = 60_000; // policy-anchor: contracts/policy-bounds.v1.json COMPILER_TIMEOUT_MS=60000

export function prepareWindowsPlayerLaunchedAiClientJobAssembly(helperAsset: string): string {
  if (process.platform !== "win32") throw new Error("windows_required");
  const systemRoot = resolveWindowsSystemRoot();
  if (systemRoot === undefined) throw new Error("windows_powershell_unavailable");
  const compiler = join(systemRoot, ...COMPILER_PATH);
  const sourcePath = join(dirname(helperAsset), "windows-player-launched-ai-client-job.cs");
  const source = readFileSync(sourcePath);
  const digest = createHash("sha256").update(source).digest("hex");
  const cacheDirectory = join(tmpdir(), "gamebuddy-player-launched-ai-client-job");
  mkdirSync(cacheDirectory, { recursive: true });
  const assemblyPath = join(cacheDirectory, `${digest}.dll`);
  try {
    if (statSync(assemblyPath).isFile() && statSync(assemblyPath).size > 0) return assemblyPath;
  } catch {
    /* compile below */
  }
  const temporaryPath = join(cacheDirectory, `${digest}.${process.pid}.${Date.now()}.tmp.dll`);
  try {
    execFileSync(compiler, ["/nologo", "/target:library", `/out:${temporaryPath}`, sourcePath], {
      encoding: "utf8",
      timeout: COMPILER_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      renameSync(temporaryPath, assemblyPath);
    } catch {
      if (statSync(assemblyPath).isFile() && statSync(assemblyPath).size > 0) {
        rmSync(temporaryPath, { force: true });
        return assemblyPath;
      }
      throw new Error("windows_player_launched_job_assembly_publish_failed");
    }
    if (!statSync(assemblyPath).isFile() || statSync(assemblyPath).size === 0)
      throw new Error("windows_player_launched_job_assembly_missing");
    return assemblyPath;
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    if (error instanceof Error && error.message.startsWith("windows_player_launched_job_assembly")) throw error;
    throw new Error("windows_player_launched_job_assembly_compile_failed", { cause: error });
  }
}
