import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
export const hostRoot = resolve(dirname(scriptPath), "..");
const repositoryRoot = resolve(hostRoot, "..");
export const defaultCrateRoot = resolve(hostRoot, "native-rs", "gamebuddy-win-helper");
export const defaultOutputRoot = resolve(defaultCrateRoot, ".dist", "win-x64");
export const outputRoot = defaultOutputRoot;
export const releaseBootstrapParent = resolve(defaultCrateRoot, ".release-bootstrap-helper");
export const WINDOWS_NATIVE_HELPER_RS_MANIFEST_SCHEMA = "gamebuddy-win-helper-manifest/v1";
export const HELPER_FILE_NAME = "gamebuddy-win-helper.exe";
export const MANIFEST_FILE_NAME = "windows-native-helper.manifest.json";
const HELPER_SCHEMA = "gamebuddy-win-helper/v1";
const TARGET = "x86_64-pc-windows-msvc";
const MANIFEST_KEYS = [
  "schemaVersion",
  "schema",
  "helperFileName",
  "version",
  "target",
  "crtStatic",
  "sizeBytes",
  "sha256",
  "commands",
];

function runBoundedProcess(command, args, { cwd, timeoutMs, outputLimitBytes }) {
  return new Promise((resolveRun, rejectRun) => {
    let child;
    let outputBytes = 0;
    let timedOut = false;
    let overflow = false;
    const stdout = [];
    const stderr = [];
    try {
      child = spawn(command, args, {
        cwd,
        env: process.env,
        shell: false,
        windowsHide: true,
        detached: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      rejectRun(error);
      return;
    }
    const collect = (target) => (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes <= outputLimitBytes) target.push(chunk);
      else {
        overflow = true;
        child.kill();
      }
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolveRun({
        code,
        signal,
        timedOut,
        overflow,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

function safeEntryName(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0")
  );
}

async function runCargoBuild(crateRoot) {
  let result;
  try {
    result = await runBoundedProcess("cargo", ["build", "--release", "--target", TARGET], {
      cwd: crateRoot,
      timeoutMs: 10 * 60_000,
      outputLimitBytes: 16 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error("windows_native_helper_cargo_spawn_failed", { cause: error });
  }
  if (result.timedOut) throw new Error("windows_native_helper_build_timeout");
  if (result.overflow) throw new Error("windows_native_helper_build_output_overflow");
  if (result.code !== 0 || result.signal) throw new Error("windows_native_helper_build_failed");
}

async function readHelperVersion(helperPath) {
  let result;
  try {
    result = await runBoundedProcess(helperPath, ["version"], {
      cwd: dirname(helperPath),
      timeoutMs: 30_000,
      outputLimitBytes: 64 * 1024,
    });
  } catch (error) {
    throw new Error("windows_native_helper_version_failed", { cause: error });
  }
  if (result.timedOut || result.overflow || result.code !== 0 || result.signal) {
    throw new Error("windows_native_helper_version_failed");
  }
  let reported;
  try {
    reported = JSON.parse(result.stdout);
  } catch {
    throw new Error("windows_native_helper_version_invalid");
  }
  if (reported === null || typeof reported !== "object" || Array.isArray(reported) || reported.ok !== true) {
    throw new Error("windows_native_helper_version_invalid");
  }
  if (reported.schema !== HELPER_SCHEMA) throw new Error("windows_native_helper_version_invalid");
  if (typeof reported.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(reported.version)) {
    throw new Error("windows_native_helper_version_invalid");
  }
  if (reported.target !== TARGET) throw new Error("windows_native_helper_version_invalid");
  if (typeof reported.crtStatic !== "boolean") throw new Error("windows_native_helper_version_invalid");
  if (reported.crtStatic !== true) throw new Error("windows_native_helper_crt_not_static");
  if (!Array.isArray(reported.commands) || reported.commands.length === 0) {
    throw new Error("windows_native_helper_version_invalid");
  }
  if (!reported.commands.every((command) => typeof command === "string" && command.length > 0)) {
    throw new Error("windows_native_helper_version_invalid");
  }
  return reported;
}

function validateManifest(manifest, expectedHelperFileName) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  const keys = Object.keys(manifest);
  if (keys.length !== MANIFEST_KEYS.length) throw new Error("windows_native_helper_manifest_invalid");
  for (const key of MANIFEST_KEYS) {
    if (!Object.hasOwn(manifest, key)) throw new Error("windows_native_helper_manifest_invalid");
  }
  for (const key of keys) {
    if (!MANIFEST_KEYS.includes(key)) throw new Error("windows_native_helper_manifest_invalid");
  }
  if (manifest.schemaVersion !== WINDOWS_NATIVE_HELPER_RS_MANIFEST_SCHEMA) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (manifest.schema !== HELPER_SCHEMA) throw new Error("windows_native_helper_manifest_invalid");
  if (manifest.helperFileName !== expectedHelperFileName) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (manifest.target !== TARGET) throw new Error("windows_native_helper_manifest_invalid");
  if (typeof manifest.crtStatic !== "boolean") throw new Error("windows_native_helper_manifest_invalid");
  if (manifest.crtStatic !== true) throw new Error("windows_native_helper_crt_not_static");
  if (!Array.isArray(manifest.commands) || manifest.commands.length === 0) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (!manifest.commands.every((command) => typeof command === "string" && command.length > 0)) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  if (typeof manifest.sizeBytes !== "number" || !Number.isSafeInteger(manifest.sizeBytes) || manifest.sizeBytes < 0) {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  return manifest;
}

export async function verifyWindowsNativeHelperRsPair({
  root,
  manifestFileName = MANIFEST_FILE_NAME,
  helperFileName = HELPER_FILE_NAME,
} = {}) {
  if (typeof root !== "string" || root.length === 0) throw new Error("windows_native_helper_pair_invalid");
  if (!safeEntryName(manifestFileName) || !safeEntryName(helperFileName)) {
    throw new Error("windows_native_helper_pair_invalid");
  }
  const resolvedRoot = resolve(root);
  const helperPath = resolve(resolvedRoot, helperFileName);
  const manifestPath = resolve(resolvedRoot, manifestFileName);

  let rootState;
  try {
    rootState = await lstat(resolvedRoot);
  } catch (error) {
    throw new Error("windows_native_helper_pair_invalid", { cause: error });
  }
  if (rootState.isSymbolicLink()) throw new Error("windows_native_helper_reparse_rejected");
  if (!rootState.isDirectory()) throw new Error("windows_native_helper_pair_invalid");

  const regularEntry = async (entryPath) => {
    let state;
    try {
      state = await lstat(entryPath);
    } catch (error) {
      throw new Error("windows_native_helper_pair_invalid", { cause: error });
    }
    if (state.isSymbolicLink()) throw new Error("windows_native_helper_reparse_rejected");
    if (!state.isFile()) throw new Error("windows_native_helper_pair_invalid");
    return state;
  };
  await regularEntry(helperPath);
  await regularEntry(manifestPath);

  let manifestText;
  try {
    manifestText = await readFile(manifestPath, "utf8");
  } catch (error) {
    throw new Error("windows_native_helper_pair_invalid", { cause: error });
  }
  let parsed;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    throw new Error("windows_native_helper_manifest_invalid");
  }
  const manifest = validateManifest(parsed, helperFileName);

  let helperBytes;
  try {
    helperBytes = await readFile(helperPath);
  } catch (error) {
    throw new Error("windows_native_helper_pair_invalid", { cause: error });
  }
  const actualSha256 = createHash("sha256").update(helperBytes).digest("hex");
  if (actualSha256 !== manifest.sha256) throw new Error("windows_native_helper_digest_mismatch");
  if (helperBytes.length !== manifest.sizeBytes) throw new Error("windows_native_helper_size_mismatch");

  return Object.freeze({
    root: resolvedRoot,
    helperPath,
    manifestPath,
    manifest,
    sha256: actualSha256,
    sizeBytes: helperBytes.length,
    schemaVersion: manifest.schemaVersion,
    schema: manifest.schema,
    helperFileName: manifest.helperFileName,
    version: manifest.version,
    target: manifest.target,
    crtStatic: manifest.crtStatic,
    commands: manifest.commands,
  });
}

export async function buildWindowsNativeHelperRs({ crateRoot = defaultCrateRoot, outputRoot, skipBuild = false } = {}) {
  if (process.platform !== "win32") throw new Error("windows_native_helper_build_requires_windows");
  if (typeof crateRoot !== "string" || crateRoot.length === 0) {
    throw new Error("windows_native_helper_build_input_invalid");
  }
  if (typeof skipBuild !== "boolean") throw new Error("windows_native_helper_build_input_invalid");
  if (outputRoot !== undefined && (typeof outputRoot !== "string" || outputRoot.length === 0)) {
    throw new Error("windows_native_helper_build_input_invalid");
  }
  const resolvedCrateRoot = resolve(crateRoot);
  const resolvedOutputRoot =
    outputRoot === undefined ? resolve(resolvedCrateRoot, ".dist", "win-x64") : resolve(outputRoot);

  if (!skipBuild) await runCargoBuild(resolvedCrateRoot);

  const builtHelperPath = resolve(resolvedCrateRoot, "target", TARGET, "release", HELPER_FILE_NAME);
  let builtState;
  try {
    builtState = await lstat(builtHelperPath);
  } catch (error) {
    throw new Error("windows_native_helper_build_output_missing", { cause: error });
  }
  if (builtState.isSymbolicLink()) throw new Error("windows_native_helper_reparse_rejected");
  if (!builtState.isFile()) throw new Error("windows_native_helper_build_output_missing");

  const reported = await readHelperVersion(builtHelperPath);
  const helperBytes = await readFile(builtHelperPath);
  const sha256 = createHash("sha256").update(helperBytes).digest("hex");
  const manifest = {
    schemaVersion: WINDOWS_NATIVE_HELPER_RS_MANIFEST_SCHEMA,
    schema: reported.schema,
    helperFileName: HELPER_FILE_NAME,
    version: reported.version,
    target: reported.target,
    crtStatic: reported.crtStatic,
    sizeBytes: helperBytes.length,
    sha256,
    commands: reported.commands,
  };
  const canonical = `${JSON.stringify(manifest)}\n`;

  await rm(resolvedOutputRoot, { recursive: true, force: true });
  await mkdir(resolvedOutputRoot, { recursive: true });
  const helperPath = resolve(resolvedOutputRoot, HELPER_FILE_NAME);
  const manifestPath = resolve(resolvedOutputRoot, MANIFEST_FILE_NAME);
  await copyFile(builtHelperPath, helperPath);
  await writeFile(manifestPath, canonical, { encoding: "utf8", flag: "wx" });
  const entries = (await readdir(resolvedOutputRoot)).sort();
  if (JSON.stringify(entries) !== JSON.stringify([HELPER_FILE_NAME, MANIFEST_FILE_NAME].sort())) {
    throw new Error("windows_native_helper_pair_invalid");
  }
  await access(manifestPath);
  const verified = await verifyWindowsNativeHelperRsPair({ root: resolvedOutputRoot });

  return Object.freeze({
    helperPath,
    manifestPath,
    manifest,
    sha256,
    sizeBytes: helperBytes.length,
    schemaVersion: manifest.schemaVersion,
    schema: manifest.schema,
    version: manifest.version,
    target: manifest.target,
    crtStatic: manifest.crtStatic,
    commands: manifest.commands,
    verified,
  });
}

export async function readVerifiedPair() {
  try {
    const verified = await verifyWindowsNativeHelperRsPair({ root: outputRoot });
    return Object.freeze({ raw: verified, sha256: verified.sha256, outputRoot });
  } catch {
    return undefined;
  }
}

export async function buildFreshWindowsReleaseBootstrapHelper() {
  if (process.platform !== "win32") throw new Error("windows_native_helper_build_requires_windows");
  await mkdir(releaseBootstrapParent, { recursive: true });
  const pairRoot = await mkdtemp(resolve(releaseBootstrapParent, "pair-"));
  try {
    const result = await buildWindowsNativeHelperRs({ outputRoot: pairRoot });
    return Object.freeze({ helperPath: result.helperPath, manifestPath: result.manifestPath, pairRoot });
  } catch (error) {
    try { await rm(pairRoot, { recursive: true, force: false }); }
    catch { throw new Error("windows_native_helper_release_bootstrap_cleanup_failed"); }
    throw error;
  }
}

if (process.argv[1] === scriptPath) {
  try {
    const result = await buildWindowsNativeHelperRs();
    process.stdout.write(`${JSON.stringify(result.manifest)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "windows_native_helper_build_failed"}\n`);
    process.exitCode = 1;
  }
}
