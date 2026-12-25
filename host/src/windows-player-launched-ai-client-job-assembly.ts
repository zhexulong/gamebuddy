import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveWindowsSystemRoot } from "./windows-powershell-executable.js";

const COMPILER_PATH = ["Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"] as const;
const COMPILER_TIMEOUT_MS = 60_000; // policy-anchor: contracts/policy-bounds.v1.json COMPILER_TIMEOUT_MS=60000
const ASSEMBLY_HASH = /^[a-f0-9]{64}$/u;
const sha256 = (contents: Buffer): string => createHash("sha256").update(contents).digest("hex");

export function resolveWindowsPlayerLaunchedJobCompiler(environment: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = resolveWindowsSystemRoot(environment);
  if (systemRoot === undefined) throw new Error("windows_dotnet_framework_unavailable");
  const compiler = join(systemRoot, ...COMPILER_PATH);
  if (!existsSync(compiler)) throw new Error("windows_dotnet_framework_compiler_unavailable");
  return compiler;
}

export function findValidCachedJobAssembly(cacheDirectory: string, sourceDigest: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(cacheDirectory);
  } catch {
    return undefined;
  }
  const prefix = `${sourceDigest}.`;
  for (const name of names.sort()) {
    if (!(name.startsWith(prefix) && name.endsWith(".dll"))) continue;
    const contentDigest = name.slice(prefix.length, -".dll".length);
    if (!ASSEMBLY_HASH.test(contentDigest)) continue;
    const candidate = join(cacheDirectory, name);
    try {
      const info = statSync(candidate);
      if (!info.isFile() || info.size === 0) continue;
      if (sha256(readFileSync(candidate)) === contentDigest) return candidate;
    } catch {}
  }
  return undefined;
}

export function prepareWindowsPlayerLaunchedAiClientJobAssembly(helperAsset: string): string {
  if (process.platform !== "win32") throw new Error("windows_required");
  const sourcePath = join(dirname(helperAsset), "windows-player-launched-ai-client-job.cs");
  const sourceDigest = sha256(readFileSync(sourcePath));
  const cacheDirectory = join(tmpdir(), "gamebuddy-player-launched-ai-client-job");
  mkdirSync(cacheDirectory, { recursive: true });
  const cached = findValidCachedJobAssembly(cacheDirectory, sourceDigest);
  if (cached !== undefined) return cached;
  const compiler = resolveWindowsPlayerLaunchedJobCompiler();
  const temporaryPath = join(cacheDirectory, `${sourceDigest}.${process.pid}.${Date.now()}.tmp.dll`);
  try {
    execFileSync(compiler, ["/nologo", "/target:library", `/out:${temporaryPath}`, sourcePath], {
      encoding: "utf8",
      timeout: COMPILER_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const temporaryInfo = statSync(temporaryPath);
    if (!temporaryInfo.isFile() || temporaryInfo.size === 0)
      throw new Error("windows_player_launched_job_assembly_missing");
    const outputDigest = sha256(readFileSync(temporaryPath));
    const finalPath = join(cacheDirectory, `${sourceDigest}.${outputDigest}.dll`);
    try {
      renameSync(temporaryPath, finalPath);
    } catch {
      const existing = findValidCachedJobAssembly(cacheDirectory, sourceDigest);
      if (existing !== undefined) {
        rmSync(temporaryPath, { force: true });
        return existing;
      }
      try {
        rmSync(finalPath, { force: true });
        renameSync(temporaryPath, finalPath);
      } catch (retryError) {
        throw new Error("windows_player_launched_job_assembly_publish_failed", { cause: retryError });
      }
    }
    const published = findValidCachedJobAssembly(cacheDirectory, sourceDigest);
    if (published === undefined) throw new Error("windows_player_launched_job_assembly_missing");
    return published;
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    if (
      error instanceof Error &&
      (error.message.startsWith("windows_player_launched_job_assembly") ||
        error.message.startsWith("windows_dotnet_framework_"))
    )
      throw error;
    throw new Error("windows_player_launched_job_assembly_compile_failed", { cause: error });
  }
}
