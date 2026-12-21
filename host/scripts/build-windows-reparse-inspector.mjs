import { createHash } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assertLockedSdk, runBoundedDotnet } from "./windows-native-dotnet.mjs";

const scriptPath = fileURLToPath(import.meta.url);
export const hostRoot = resolve(dirname(scriptPath), "..");
export const repositoryRoot = resolve(hostRoot, "..");
export const projectRoot = resolve(hostRoot, "native", "windows-reparse-inspector");
export const projectFile = resolve(projectRoot, "GameBuddy.WindowsReparseInspector.csproj");
export const outputRoot = resolve(projectRoot, ".dist", "win-x64");
export const helperFileName = "GameBuddy.WindowsReparseInspector.exe";
export const manifestFileName = "windows-reparse-inspector.manifest.json";
export const protocolVersion = 1;
export const manifestSchemaVersion = 1;
export const rid = "win-x64";
const dotnetRun = Object.freeze({ repositoryRoot, temporaryDirectoryName: "windows-reparse-inspector", errorPrefix: "windows_reparse", timeoutMs: 5 * 60_000, outputLimitBytes: 64 * 1024 });
const trustedDotnetPath = "C:\\Program Files\\dotnet\\dotnet.exe";

function contained(root, value) {
  const remainder = relative(root, value);
  return remainder === "" || (!isAbsolute(remainder) && remainder !== ".." && !remainder.startsWith(`..${sep}`));
}

/** Resolves only the repository policy's fixed Windows SDK host. */
export async function resolveRepositoryDotnet() {
  const state = await lstat(trustedDotnetPath).catch(() => undefined);
  if (!state?.isFile() || state.isSymbolicLink() || !contained("C:\\", trustedDotnetPath)) throw new Error("windows_reparse_dotnet_missing");
  return trustedDotnetPath;
}

export function canonicalManifest(sha256) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("windows_reparse_helper_hash_invalid");
  return `{"schemaVersion":${manifestSchemaVersion},"protocolVersion":${protocolVersion},"rid":"${rid}","helperFileName":"${helperFileName}","sha256":"${sha256}"}\n`;
}

async function publishInspectorPair(destination) {
  const dotnet = await resolveRepositoryDotnet();
  await assertLockedSdk(dotnet, dotnetRun);
  const args = ["publish", projectFile, "--configuration", "Release", "--runtime", rid, "--self-contained", "true", "--output", destination, "-p:PublishSingleFile=true", "-p:PublishTrimmed=false", "-p:DebugType=None", "-p:DebugSymbols=false", "-p:Deterministic=true", "-p:ContinuousIntegrationBuild=true", "-p:UseAppHost=true", "--nologo"];
  await runBoundedDotnet(dotnet, args, dotnetRun);
  const helperPath = resolve(destination, helperFileName);
  const helperState = await lstat(helperPath).catch(() => undefined);
  if (!helperState?.isFile() || helperState.isSymbolicLink()) throw new Error("windows_reparse_helper_missing");
  const sha256 = createHash("sha256").update(await readFile(helperPath)).digest("hex");
  const manifestPath = resolve(destination, manifestFileName);
  await writeFile(manifestPath, canonicalManifest(sha256), { encoding: "utf8", flag: "wx" });
  const entries = (await readdir(destination)).sort();
  if (JSON.stringify(entries) !== JSON.stringify([helperFileName, manifestFileName].sort())) throw new Error("windows_reparse_helper_pair_invalid");
  await access(manifestPath);
  return Object.freeze({ helperPath, manifestPath, sha256 });
}

export async function buildWindowsReparseInspector() {
  if (process.platform !== "win32") throw new Error("windows_reparse_build_requires_windows");
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  return await publishInspectorPair(outputRoot);
}

/** Internal release-only builder. Its fresh leaf is never replaced or reused. */
export async function buildFreshWindowsReleaseBootstrapInspector() {
  if (process.platform !== "win32") throw new Error("windows_reparse_build_requires_windows");
  const parent = resolve(projectRoot, ".release-bootstrap-inspector");
  await mkdir(parent, { recursive: true });
  const pairRoot = await mkdtemp(resolve(parent, "pair-"));
  try {
    const pair = await publishInspectorPair(pairRoot);
    return Object.freeze({ ...pair, pairRoot });
  } catch (error) {
    try { await rm(pairRoot, { recursive: true, force: false }); }
    catch { throw new Error("windows_reparse_release_bootstrap_cleanup_failed"); }
    throw error;
  }
}

if (process.argv[1] === scriptPath) {
  try {
    const result = await buildWindowsReparseInspector();
    process.stdout.write(`${canonicalManifest(result.sha256)}`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "windows_reparse_build_failed"}\n`);
    process.exitCode = 1;
  }
}
