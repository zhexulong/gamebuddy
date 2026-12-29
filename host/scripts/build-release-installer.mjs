/**
 * Assembles the artifact a player downloads, and binds it to the generation it installs.
 *
 * The release lane used to stop after verifying the Host generation. Everything downstream of that - the
 * launcher stage, the payload seal, the installer assembly, and a manifest naming what the player actually
 * receives - happened only by hand.
 *
 * This script is the missing link, and it is deliberately one command rather than four steps a caller could
 * run in the wrong order:
 *
 *   1. the generation must already be built and published (`host/dist`), and its `current.json` is what the
 *      manifest binds to;
 *   2. the Rust Tauri shell is staged as the player launcher entry;
 *   3. the payload is sealed by `package-player-distribution.mjs`, which is the existing completeness and
 *      leak authority - this script does not re-walk that closure;
 *   4. the Rust `desktop/setup-rs` installer binary is assembled with the payload trailer;
 *   5. a manifest is written that names the installer's bytes, the generation, the payload digest and the
 *      signer, so the download entry and any later updater can bind to one artifact instead of a filename.
 *
 * Failures carry one bounded code each (`release_installer_failed:<reason>`), because a release that half
 * succeeded must be named precisely enough to fix without re-reading the logs of five steps.
 */

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageGenerationForDistribution } from "./package-player-distribution.mjs";
import { reportPackagingCompleteness } from "./verify-self-contained-generation.mjs";
import { checkVendoredBundleLeaks } from "../../gates/arch/check-vendored-bundle-leaks.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const hostRoot = resolve(dirname(scriptPath), "..");
const repositoryRoot = resolve(hostRoot, "..");

const MANIFEST_SCHEMA = "gamebuddy-player-release-manifest/v1";
const INSTALLER_FILE = "GameBuddy.Setup.exe";
const DEFAULT_TAURI_SHELL = join(
  repositoryRoot,
  "desktop-tauri",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-desktop.exe",
);
const DEFAULT_SETUP_RS = join(
  repositoryRoot,
  "desktop",
  "setup-rs",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-setup.exe",
);
const SETUP_RS_MANIFEST = join(repositoryRoot, "desktop", "setup-rs", "Cargo.toml");
const SETUP_RS_TARGET = "x86_64-pc-windows-msvc";
const DEFAULT_TIMESTAMP_URL = "http://timestamp.digicert.com";
export const SETUP_RS_TRAILER_MAGIC = "GBPAYLD1";
const SETUP_RS_TRAILER_BYTES = 16;
export const SETUP_RS_MAX_PAYLOAD_BYTES = 1_073_741_824;
const SETUP_RS_MAGIC_BYTES = Buffer.from(SETUP_RS_TRAILER_MAGIC, "ascii");

function fail(reason) {
  throw new Error(`release_installer_failed:${reason}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: options.capture === true ? "pipe" : "inherit",
    cwd: options.cwd ?? repositoryRoot,
    env: options.env ?? process.env,
    windowsHide: true,
  });
  if (result.error) fail(`${options.label ?? command}_spawn_failed:${result.error.message}`);
  if (result.status !== 0) {
    const detail = options.capture === true ? `\n${(result.stdout ?? "") + (result.stderr ?? "")}` : "";
    fail(`${options.label ?? command}_exit_${result.status}${detail}`);
  }
  return result;
}

async function sha256(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

async function sizeOf(path) {
  try {
    return (await stat(path)).size;
  } catch {
    fail(`artifact_missing:${path}`);
  }
}

function byteView(value, reason) {
  if (!(value instanceof Uint8Array)) fail(reason);
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

function validateSetupPayloadLength(length, maxPayloadBytes) {
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes <= 0 || maxPayloadBytes > SETUP_RS_MAX_PAYLOAD_BYTES) {
    fail(`setup_trailer_limit_invalid:${String(maxPayloadBytes)}`);
  }
  if (length === 0) fail("setup_trailer_payload_empty");
  if (length > maxPayloadBytes) fail(`setup_trailer_payload_too_large:${length}`);
}

function setupTrailerFor(payloadLength) {
  const trailer = Buffer.alloc(SETUP_RS_TRAILER_BYTES);
  SETUP_RS_MAGIC_BYTES.copy(trailer, 0);
  trailer.writeBigUInt64LE(BigInt(payloadLength), 8);
  return trailer;
}

async function regularFilePath(path) {
  try {
    const state = await stat(path);
    return state.isFile();
  } catch {
    return false;
  }
}

async function windowsKitsSignToolCandidates(root) {
  const candidates = [];
  const direct = join(root, "x64", "signtool.exe");
  if (await regularFilePath(direct)) candidates.push(direct);
  let topEntries;
  try {
    topEntries = await readdir(root, { withFileTypes: true });
  } catch {
    return candidates;
  }
  for (const entry of topEntries) {
    if (!entry.isDirectory()) continue;
    const versioned = join(root, entry.name, "x64", "signtool.exe");
    if (await regularFilePath(versioned)) candidates.push(versioned);
  }
  return candidates;
}

/**
 * The repository Authenticode signer policy (`gamebuddy-windows-signer-policy/v1`): an explicit
 * option or `GAMEBUDDY_SIGNTOOL`, otherwise the newest x64 `signtool.exe` under Windows Kits 10.
 */
export async function resolveSignTool({
  signToolPath = undefined,
  environment = process.env,
  platform = process.platform,
} = {}) {
  const explicit = signToolPath ?? environment.GAMEBUDDY_SIGNTOOL;
  if (typeof explicit === "string" && explicit.length > 0) {
    const resolved = resolve(explicit);
    if (!(await regularFilePath(resolved))) fail("installer_signing_tool_unavailable");
    return resolved;
  }
  if (platform !== "win32") fail("installer_signing_tool_unavailable");
  const roots = new Set();
  for (const name of ["ProgramFiles", "PROGRAMFILES", "ProgramFiles(x86)", "PROGRAMFILES(X86)"]) {
    const value = environment[name];
    if (typeof value === "string" && value.length > 0) {
      roots.add(join(value, "Windows Kits", "10", "bin"));
    }
  }
  const candidates = [];
  for (const root of roots) candidates.push(...(await windowsKitsSignToolCandidates(root)));
  candidates.sort((left, right) => right.localeCompare(left));
  if (candidates.length === 0) fail("installer_signing_tool_unavailable");
  return resolve(candidates[0]);
}

function resolvedTimestampUrl(timestampUrl) {
  return typeof timestampUrl === "string" && timestampUrl.length > 0 ? timestampUrl : DEFAULT_TIMESTAMP_URL;
}

function signAuthenticode({ spawn, signToolPath, thumbprint, timestampUrl, target, label }) {
  spawn(
    signToolPath,
    ["sign", "/fd", "SHA256", "/tr", timestampUrl, "/td", "SHA256", "/sha1", thumbprint, target],
    { label },
  );
}

function verifyAuthenticode({ spawn, signToolPath, target, label }) {
  spawn(signToolPath, ["verify", "/pa", "/all", target], { label });
}

async function defaultBuildEmbeddedSetup({ payloadPath, spawn, environment = process.env }) {
  spawn(
    "cargo",
    [
      "build",
      "--manifest-path",
      SETUP_RS_MANIFEST,
      "--release",
      "--target",
      SETUP_RS_TARGET,
    ],
    {
      label: "setup_rs_build",
      cwd: dirname(SETUP_RS_MANIFEST),
      env: { ...environment, GAMEBUDDY_SETUP_PAYLOAD: payloadPath },
    },
  );
  return DEFAULT_SETUP_RS;
}

export async function appendSetupRsTrailer({
  setupBinary,
  payload,
  outputPath,
  maxPayloadBytes = SETUP_RS_MAX_PAYLOAD_BYTES,
} = {}) {
  const setupBytes = byteView(setupBinary, "setup_binary_required");
  if (setupBytes.length === 0) fail("setup_binary_empty");
  const payloadBytes = byteView(payload, "setup_payload_required");
  validateSetupPayloadLength(payloadBytes.length, maxPayloadBytes);
  if (typeof outputPath !== "string" || outputPath.length === 0) fail("setup_output_path_required");
  const resolvedOutput = resolve(outputPath);
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const installerBytes = Buffer.concat([setupBytes, payloadBytes, setupTrailerFor(payloadBytes.length)]);
  const temporary = `${resolvedOutput}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await writeFile(temporary, installerBytes, { flag: "wx" });
    await rename(temporary, resolvedOutput);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
    fail("setup_output_write_failed");
  }
  return Object.freeze({
    outputPath: resolvedOutput,
    setupBinaryBytes: setupBytes.length,
    payloadBytes: payloadBytes.length,
    installerBytes: installerBytes.length,
    trailerBytes: SETUP_RS_TRAILER_BYTES,
  });
}

export async function readSetupRsTrailer({ installerPath } = {}) {
  if (typeof installerPath !== "string" || installerPath.length === 0) fail("setup_installer_path_required");
  let installerBytes;
  try {
    installerBytes = await readFile(resolve(installerPath));
  } catch {
    fail("setup_installer_unreadable");
  }
  if (installerBytes.length < SETUP_RS_TRAILER_BYTES) fail("setup_trailer_missing");
  const trailerOffset = installerBytes.length - SETUP_RS_TRAILER_BYTES;
  if (!installerBytes.subarray(trailerOffset, trailerOffset + 8).equals(SETUP_RS_MAGIC_BYTES)) {
    fail("setup_trailer_magic_invalid");
  }
  const declaredLength = installerBytes.readBigUInt64LE(trailerOffset + 8);
  if (declaredLength === 0n) fail("setup_trailer_payload_empty");
  if (declaredLength > BigInt(SETUP_RS_MAX_PAYLOAD_BYTES)) fail("setup_trailer_payload_too_large");
  if (declaredLength > BigInt(trailerOffset)) fail("setup_trailer_length_out_of_bounds");
  const payloadLength = Number(declaredLength);
  const payloadOffset = trailerOffset - payloadLength;
  return Object.freeze({
    payload: Buffer.from(installerBytes.subarray(payloadOffset, trailerOffset)),
    setupBinaryBytes: payloadOffset,
    payloadBytes: payloadLength,
    installerBytes: installerBytes.length,
    trailerBytes: SETUP_RS_TRAILER_BYTES,
  });
}

async function assertOrdinaryFile(path, reason) {
  let state;
  try {
    state = await lstat(path);
  } catch {
    fail(`${reason}_missing`);
  }
  if (state.isSymbolicLink() || !state.isFile()) fail(`${reason}_not_regular_file`);
}

async function stageAtomicFile(sourcePath, destinationPath, reason) {
  await mkdir(dirname(destinationPath), { recursive: true });
  const temporary = `${destinationPath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await copyFile(sourcePath, temporary);
    await rename(temporary, destinationPath);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
    fail(reason);
  }
}

/**
 * The generation a release is bound to: whatever `current.json` names, read from the tree that was built.
 *
 * Read here rather than passed in, because the manifest's whole value is that the generation it names is the
 * one inside the installer - and a caller-supplied id could disagree with the payload it sealed.
 */
async function readPublishedGeneration(generationOutputRoot) {
  const pointerPath = join(generationOutputRoot, "current.json");
  let pointer;
  try {
    pointer = JSON.parse(await readFile(pointerPath, "utf8"));
  } catch {
    fail("current_pointer_unreadable");
  }
  for (const field of ["generation", "inventoryDigest", "runtimeAdmissionSha256"]) {
    if (typeof pointer?.[field] !== "string" || pointer[field].length === 0) {
      fail(`current_pointer_field_missing:${field}`);
    }
  }
  return Object.freeze({
    generation: pointer.generation,
    inventoryDigest: pointer.inventoryDigest,
    runtimeAdmissionSha256: pointer.runtimeAdmissionSha256,
  });
}

/** Release metadata every published artifact has to carry, and which nothing may invent. */
export function releaseIdentity({ version, repository, tagUrlPattern = undefined }) {
  // A tag is `v0.1.0` and a version is `0.1.0`; accepting both keeps the workflow from stripping a prefix in YAML,
  // where a typo would name the release `vv0.1.0`.
  const normalized = typeof version === "string" ? version.replace(/^v(?=\d)/u, "") : version;
  if (typeof normalized !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(normalized)) {
    fail(`version_invalid:${String(version)}`);
  }
  if (typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/u.test(repository)) {
    fail(`repository_invalid:${repository}`);
  }
  return Object.freeze({
    version: normalized,
    repository,
    downloadUrl: `https://github.com/${repository}/releases/download/v${normalized}/${INSTALLER_FILE}`,
    ...(tagUrlPattern === undefined ? {} : { downloadUrlPattern: tagUrlPattern }),
  });
}

/**
 * Reports what a release would be assembled from, and refuses if any of it is unusable.
 *
 * This is the half of the chain that can run without a certificate and without the protected environment: the pointer is
 * readable, the generation carries every piece the packaging step requires, and no shipped bundle names the build
 * machine. It writes nothing and spawns nothing.
 */
export async function dryRunPlayerRelease({
  generationOutputRoot,
  version,
  repository,
  vendorRoot = join(repositoryRoot, "vendor"),
} = {}) {
  if (typeof generationOutputRoot !== "string" || generationOutputRoot.length === 0) {
    fail("generation_output_root_required");
  }
  const identity = releaseIdentity({ version, repository });
  const resolvedGenerationRoot = resolve(generationOutputRoot);
  const published = await readPublishedGeneration(resolvedGenerationRoot);
  const generationRoot = join(resolvedGenerationRoot, "generations", published.generation);

  const packaging = await reportPackagingCompleteness({ outputRoot: resolvedGenerationRoot, generationRoot });
  // The launcher is staged by the packaging step itself, so a generation cannot carry it yet. Everything else reported
  // `absent` means the generation really is unusable as a release source.
  const incomplete = Object.entries(packaging)
    .filter(([piece, value]) => value === "absent" && piece !== "desktopBundle")
    .map(([piece]) => piece);

  const leaks = await checkVendoredBundleLeaks({ vendorRoot });

  return Object.freeze({
    version: identity.version,
    downloadUrl: identity.downloadUrl,
    generation: published.generation,
    packaging: Object.freeze(packaging),
    incomplete: Object.freeze(incomplete),
    leaks: Object.freeze({
      examined: leaks.examined,
      roots: leaks.roots.length,
      blocking: Object.freeze(leaks.blocking.map((finding) => ({
        file: finding.file,
        line: finding.line,
        value: finding.value,
      }))),
    }),
  });
}

/**
 * Assembles the player release.
 *
 * `signingThumbprint` is required in protected mode and is never defaulted: a signature identifies the
 * publisher, so a value nobody chose cannot stand in for one.
 */
export async function buildPlayerRelease({
  generationOutputRoot,
  outputDirectory,
  version,
  repository,
  signingThumbprint = undefined,
  timestampUrl = undefined,
  protectedRelease = true,
  shell = "tauri",
  tauriShellPath = undefined,
  setupRsPath = undefined,
  signToolPath = undefined,
  launcherBundleRoot = join(repositoryRoot, "desktop", "dist", "launcher"),
  payloadPath = undefined,
  buildEmbeddedSetup = defaultBuildEmbeddedSetup,
  environment = process.env,
  spawn = run,
} = {}) {
  if (typeof generationOutputRoot !== "string" || generationOutputRoot.length === 0) {
    fail("generation_output_root_required");
  }
  if (typeof outputDirectory !== "string" || outputDirectory.length === 0) fail("output_directory_required");
  const identity = releaseIdentity({ version, repository });
  const resolvedOutput = resolve(outputDirectory);
  const resolvedGenerationRoot = resolve(generationOutputRoot);
  const shellMode = shell ?? "tauri";
  if (shellMode !== "tauri") fail(`shell_unsupported:${String(shellMode)}`);
  if (protectedRelease && (signingThumbprint === undefined || signingThumbprint.length === 0)) {
    fail("signing_identity_required");
  }

  const published = await readPublishedGeneration(resolvedGenerationRoot);

  const resolvedTauriShell = resolve(tauriShellPath ?? DEFAULT_TAURI_SHELL);
  const resolvedSetupRs = resolve(setupRsPath ?? DEFAULT_SETUP_RS);
  await assertOrdinaryFile(resolvedTauriShell, "tauri_shell");
  if (!protectedRelease) await assertOrdinaryFile(resolvedSetupRs, "setup_rs");

  const timestampUrlResolved = resolvedTimestampUrl(timestampUrl);
  const resolvedSignTool = protectedRelease
    ? await resolveSignTool({ signToolPath, environment, platform: process.platform })
    : undefined;

  await mkdir(resolvedOutput, { recursive: true });

  if (typeof launcherBundleRoot !== "string" || launcherBundleRoot.length === 0) fail("launcher_bundle_required");
  const stagedShellPath = join(resolve(launcherBundleRoot), "GameBuddy.Desktop.exe");
  await stageAtomicFile(resolvedTauriShell, stagedShellPath, "tauri_shell_stage_failed");
  if (protectedRelease) {
    signAuthenticode({
      spawn,
      signToolPath: resolvedSignTool,
      thumbprint: signingThumbprint,
      timestampUrl: timestampUrlResolved,
      target: stagedShellPath,
      label: "tauri_shell_sign",
    });
    verifyAuthenticode({
      spawn,
      signToolPath: resolvedSignTool,
      target: stagedShellPath,
      label: "tauri_shell_signature_verify",
    });
  }

  // 2. Payload: the existing completeness + leak authority seals it.
  const resolvedPayload = resolve(payloadPath ?? join(resolvedOutput, "payload.zip"));
  await packageGenerationForDistribution({
    generationOutputRoot: resolvedGenerationRoot,
    artifactPath: resolvedPayload,
    launcherBundleRoot,
  });

  const installerPath = join(resolvedOutput, INSTALLER_FILE);
  if (protectedRelease) {
    const builtSetup = await buildEmbeddedSetup({
      payloadPath: resolvedPayload,
      spawn,
      environment,
    });
    if (typeof builtSetup !== "string" || builtSetup.length === 0) fail("setup_rs_built_absent");
    const builtSetupPath = resolve(builtSetup);
    await assertOrdinaryFile(builtSetupPath, "setup_rs_built");
    await stageAtomicFile(builtSetupPath, installerPath, "setup_rs_stage_failed");
    signAuthenticode({
      spawn,
      signToolPath: resolvedSignTool,
      thumbprint: signingThumbprint,
      timestampUrl: timestampUrlResolved,
      target: installerPath,
      label: "installer_sign",
    });
    verifyAuthenticode({
      spawn,
      signToolPath: resolvedSignTool,
      target: installerPath,
      label: "installer_signature_verify",
    });
  } else {
    await appendSetupRsTrailer({
      setupBinary: await readFile(resolvedSetupRs),
      payload: await readFile(resolvedPayload),
      outputPath: installerPath,
    });
  }

  // 4. The artifact that is actually downloaded, described by its own bytes.
  const payload = Object.freeze({ sha256: await sha256(resolvedPayload), bytes: await sizeOf(resolvedPayload) });
  const installer = Object.freeze({
    file: INSTALLER_FILE,
    bytes: await sizeOf(installerPath),
    sha256: await sha256(installerPath),
  });
  if (installer.bytes < payload.bytes) {
    // A single-file installer embeds the payload, so it cannot be smaller than it. This is a cheap structural
    // check that the Release build really carried the archive instead of producing a bare host.
    fail("installer_smaller_than_payload");
  }

  // Release refuses to exist unsigned, so the configuration IS the claim: a Release artifact is signed or absent,
  // and a Debug artifact is one this manifest says nobody may publish.
  const configuration = protectedRelease ? "Release" : "Debug";
  const signed = protectedRelease;
  const manifest = Object.freeze({
    schema: MANIFEST_SCHEMA,
    version: identity.version,
    repository: identity.repository,
    downloadUrl: identity.downloadUrl,
    generation: published.generation,
    inventoryDigest: published.inventoryDigest,
    runtimeAdmissionSha256: published.runtimeAdmissionSha256,
    shell: shellMode,
    payload,
    configuration,
    installer,
    signed,
    signature: Object.freeze({
      required: protectedRelease,
      scheme: protectedRelease ? "authenticode+timestamp/v1" : "none",
      thumbprint: protectedRelease ? signingThumbprint : null,
    }),
  });
  const manifestPath = join(resolvedOutput, "release-manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return Object.freeze({ manifest, manifestPath, installerPath, payloadPath: resolvedPayload });
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name.startsWith("--")) fail(`argument_invalid:${name}`);
    switch (name) {
      case "--generation-output":
        options.generationOutputRoot = value;
        index += 1;
        break;
      case "--out":
        options.outputDirectory = value;
        index += 1;
        break;
      case "--version":
        options.version = value;
        index += 1;
        break;
      case "--repository":
        options.repository = value;
        index += 1;
        break;
      case "--signing-thumbprint":
        options.signingThumbprint = value;
        index += 1;
        break;
      case "--timestamp-url":
        options.timestampUrl = value;
        index += 1;
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--unsigned":
        // Only for a build nobody publishes: a developer check, or a clean-machine run of the installer.
        options.protectedRelease = false;
        break;
      case "--shell":
        if (typeof value !== "string" || value.length === 0) fail("argument_value_required:--shell");
        options.shell = value;
        index += 1;
        break;
      default:
        fail(`argument_unknown:${name}`);
    }
  }
  return options;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  try {
    const options = parseArguments(process.argv.slice(2));
    if (options.dryRun === true) {
      // Reports and refuses, writes nothing: the half of the chain that needs neither a certificate nor the protected
      // environment.
      const plan = await dryRunPlayerRelease({
        generationOutputRoot: options.generationOutputRoot ?? join(hostRoot, "dist"),
        version: options.version ?? process.env.GAMEBUDDY_RELEASE_VERSION,
        repository: options.repository ?? process.env.GAMEBUDDY_RELEASE_REPOSITORY ?? "zhexulong/gamebuddy",
      });
      const lines = [
        `dry_run:version=${plan.version}`,
        `dry_run:downloadUrl=${plan.downloadUrl}`,
        `dry_run:generation=${plan.generation}`,
        ...Object.entries(plan.packaging).map(([piece, value]) => `dry_run:packaging:${piece}=${value}`),
        `dry_run:leaks:examined=${plan.leaks.examined} roots=${plan.leaks.roots} blocking=${plan.leaks.blocking.length}`,
        ...plan.leaks.blocking.map(
          (finding) => `dry_run:leak:${relative(repositoryRoot, finding.file).replaceAll("\\", "/")}:${finding.line}`,
        ),
      ];
      process.stdout.write(`${lines.join("\n")}\n`);
      if (plan.incomplete.length > 0) fail(`dry_run_incomplete:${plan.incomplete.join(",")}`);
      if (plan.leaks.blocking.length > 0) fail(`dry_run_leaks:${plan.leaks.blocking.length}`);
      process.stdout.write("dry_run_ok\n");
      process.exit(0);
    }

    const result = await buildPlayerRelease({
      generationOutputRoot: options.generationOutputRoot ?? join(hostRoot, "dist"),
      outputDirectory: options.outputDirectory ?? join(repositoryRoot, "desktop", "dist", "release"),
      version: options.version ?? process.env.GAMEBUDDY_RELEASE_VERSION,
      repository: options.repository ?? process.env.GAMEBUDDY_RELEASE_REPOSITORY ?? "zhexulong/gamebuddy",
      signingThumbprint: options.signingThumbprint ?? process.env.GAMEBUDDY_SIGNING_THUMBPRINT,
      timestampUrl: options.timestampUrl ?? process.env.GAMEBUDDY_TIMESTAMP_URL,
      protectedRelease: options.protectedRelease ?? true,
      shell: options.shell ?? "tauri",
    });
    process.stdout.write(
      `release_installer_ready:${result.manifestPath} installer=${result.manifest.installer.sha256} generation=${result.manifest.generation}\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
