import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appendSetupRsTrailer,
  buildPlayerRelease,
  readSetupRsTrailer,
  releaseIdentity,
  SETUP_RS_MAX_PAYLOAD_BYTES,
  SETUP_RS_TRAILER_MAGIC,
} from "./build-release-installer.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * The release assembly refuses before it builds, when it cannot sign.
 *
 * A protected release cannot be signed by the Tauri + setup-rs assembly, so it must refuse before spending time
 * publishing the launcher, sealing the payload, and writing an installer nobody may publish, and it has to say which
 * fact is missing.
 *
 * Proven here without a certificate and without spawning any build tool: the check runs before anything is spawned,
 * so a fake `spawn` records zero invocations.
 */

async function publishedGeneration() {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-release-build-"));
  const output = join(root, "dist");
  await mkdir(join(output, "generations", "g-mvv0x7l0-5804-8da51661227b48afb71fce58dd723b4a"), { recursive: true });
  await writeFile(
    join(output, "current.json"),
    JSON.stringify({
      schema: "gamebuddy-host-production-current/v2",
      generation: "g-mvv0x7l0-5804-8da51661227b48afb71fce58dd723b4a",
      inventoryDigest: "b".repeat(64),
      runtimeAdmissionSha256: "c".repeat(64),
    }),
    "utf8",
  );
  return { root, output };
}

test("a protected release refuses before building when no signing identity is configured", async () => {
  const { root, output } = await publishedGeneration();
  const spawned = [];
  await assert.rejects(
    buildPlayerRelease({
      generationOutputRoot: output,
      outputDirectory: join(root, "release"),
      version: "0.1.0",
      repository: "zhexulong/gamebuddy",
      protectedRelease: true,
      spawn: (command, args, options) => {
        spawned.push({ command, args, options });
        throw new Error("spawn must not be reached when the identity is absent");
      },
    }),
    /release_installer_failed:signing_identity_required/u,
  );
  assert.deepEqual(
    spawned.map((call) => call.command),
    [],
    "no build step may run before the identity check",
  );
});

test("a version that is not a version is refused, so the download URL cannot be invented", async () => {
  assert.throws(() => releaseIdentity({ version: "latest", repository: "zhexulong/gamebuddy" }), /version_invalid/u);
  assert.throws(() => releaseIdentity({ version: "0.1.0", repository: "not a repo" }), /repository_invalid/u);
  const identity = releaseIdentity({ version: "0.1.0-rc.1", repository: "zhexulong/gamebuddy" });
  assert.equal(
    identity.downloadUrl,
    "https://github.com/zhexulong/gamebuddy/releases/download/v0.1.0-rc.1/GameBuddy.Setup.exe",
  );
});

async function tauriReleaseFixture() {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-tauri-release-"));
  const output = join(root, "dist");
  const generation = "g-tauri-0-0123456789abcdef0123456789abcdef";
  const generationRoot = join(output, "generations", generation);
  await mkdir(join(generationRoot, "runtime"), { recursive: true });
  await mkdir(join(generationRoot, "native", "stardew-mod", "GameBuddy"), { recursive: true });
  await writeFile(join(generationRoot, "main.js"), "export {};\n");
  await writeFile(join(generationRoot, "runtime", "node.exe"), "runtime-bytes");
  await writeFile(join(generationRoot, "native", "stardew-mod", "GameBuddy", "GameBuddy.Stardew.dll"), "mod");
  await writeFile(
    join(output, "current.json"),
    JSON.stringify({
      schema: "gamebuddy-host-production-current/v2",
      generation,
      inventoryDigest: "b".repeat(64),
      runtimeAdmissionSha256: "c".repeat(64),
    }),
    "utf8",
  );
  const launcherBundleRoot = join(root, "launcher");
  await mkdir(launcherBundleRoot, { recursive: true });
  const tauriShellPath = join(root, "gamebuddy-desktop.exe");
  const setupRsPath = join(root, "gamebuddy-setup.exe");
  const tauriShellBytes = Buffer.from("MZ-tauri-shell-binary");
  const setupRsBytes = Buffer.from("MZ-setup-rs-binary");
  await writeFile(tauriShellPath, tauriShellBytes);
  await writeFile(setupRsPath, setupRsBytes);
  return { root, output, launcherBundleRoot, tauriShellPath, setupRsPath, tauriShellBytes, setupRsBytes };
}

test("appendSetupRsTrailer writes the exact 16-byte trailer and readSetupRsTrailer round-trips it", async () => {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-setup-trailer-"));
  try {
    const outputPath = join(root, "GameBuddy.Setup.exe");
    const setupBinary = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x01, 0x02, 0x03]);
    const payload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10, 0x20, 0x30]);
    const result = await appendSetupRsTrailer({ setupBinary, payload, outputPath });
    const written = await readFile(outputPath);
    assert.equal(written.length, setupBinary.length + payload.length + 16);
    assert.equal(result.installerBytes, written.length);
    assert.equal(result.trailerBytes, 16);
    assert.deepEqual(written.subarray(0, setupBinary.length), setupBinary);
    assert.deepEqual(written.subarray(setupBinary.length, setupBinary.length + payload.length), payload);
    const trailer = written.subarray(written.length - 16);
    assert.equal(trailer.subarray(0, 8).toString("ascii"), "GBPAYLD1");
    assert.equal(trailer.subarray(0, 8).toString("ascii"), SETUP_RS_TRAILER_MAGIC);
    assert.equal(trailer.readBigUInt64LE(8), BigInt(payload.length));
    const decoded = await readSetupRsTrailer({ installerPath: outputPath });
    assert.deepEqual(decoded.payload, payload);
    assert.equal(decoded.setupBinaryBytes, setupBinary.length);
    assert.equal(decoded.payloadBytes, payload.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("appendSetupRsTrailer refuses an empty payload and one over the payload.rs size limit", async () => {
  assert.equal(SETUP_RS_MAX_PAYLOAD_BYTES, 1_073_741_824);
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-setup-trailer-limit-"));
  try {
    const outputPath = join(root, "GameBuddy.Setup.exe");
    await assert.rejects(
      appendSetupRsTrailer({ setupBinary: Buffer.from("MZ"), payload: Buffer.alloc(17), outputPath, maxPayloadBytes: 16 }),
      /release_installer_failed:setup_trailer_payload_too_large:17/u,
    );
    await assert.rejects(
      appendSetupRsTrailer({ setupBinary: Buffer.from("MZ"), payload: Buffer.alloc(0), outputPath }),
      /release_installer_failed:setup_trailer_payload_empty/u,
    );
    await assert.rejects(lstat(outputPath), /ENOENT/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("tauri shell assembly produces GameBuddy.Setup.exe with a valid trailer and never spawns dotnet", async () => {
  const fixture = await tauriReleaseFixture();
  try {
    const spawned = [];
    const result = await buildPlayerRelease({
      generationOutputRoot: fixture.output,
      outputDirectory: join(fixture.root, "release"),
      version: "0.1.0",
      repository: "zhexulong/gamebuddy",
      shell: "tauri",
      protectedRelease: false,
      launcherBundleRoot: fixture.launcherBundleRoot,
      tauriShellPath: fixture.tauriShellPath,
      setupRsPath: fixture.setupRsPath,
      spawn: (command, args, options) => {
        spawned.push({ command, args, options });
        throw new Error("tauri assembly must not spawn dotnet");
      },
    });
    assert.deepEqual(spawned, []);
    const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
    assert.equal(manifest.shell, "tauri");
    assert.equal(manifest.signed, false);
    assert.equal(manifest.signature.required, false);
    assert.equal(manifest.signature.scheme, "none");
    assert.equal(manifest.signature.thumbprint, null);
    const payloadBytes = await readFile(result.payloadPath);
    const installerBytes = await readFile(result.installerPath);
    assert.equal(manifest.payload.bytes, payloadBytes.length);
    assert.equal(manifest.payload.sha256, sha256(payloadBytes));
    assert.equal(manifest.installer.bytes, installerBytes.length);
    assert.equal(manifest.installer.sha256, sha256(installerBytes));
    assert.equal(installerBytes.length, fixture.setupRsBytes.length + payloadBytes.length + 16);
    assert.deepEqual(installerBytes.subarray(0, fixture.setupRsBytes.length), fixture.setupRsBytes);
    const decoded = await readSetupRsTrailer({ installerPath: result.installerPath });
    assert.deepEqual(decoded.payload, payloadBytes);
    const stagedShell = await readFile(join(fixture.launcherBundleRoot, "GameBuddy.Desktop.exe"));
    assert.deepEqual(stagedShell, fixture.tauriShellBytes);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("tauri assembly fails closed when the tauri shell or setup-rs binary is missing or not regular", async () => {
  const fixture = await tauriReleaseFixture();
  try {
    const spawned = [];
    const base = {
      generationOutputRoot: fixture.output,
      version: "0.1.0",
      repository: "zhexulong/gamebuddy",
      shell: "tauri",
      protectedRelease: false,
      launcherBundleRoot: fixture.launcherBundleRoot,
      spawn: (command) => {
        spawned.push(command);
        throw new Error("tauri assembly must not spawn dotnet");
      },
    };
    await assert.rejects(
      buildPlayerRelease({
        ...base,
        outputDirectory: join(fixture.root, "release-missing-shell"),
        tauriShellPath: join(fixture.root, "absent-tauri-shell.exe"),
        setupRsPath: fixture.setupRsPath,
      }),
      /release_installer_failed:tauri_shell_missing/u,
    );
    await assert.rejects(
      buildPlayerRelease({
        ...base,
        outputDirectory: join(fixture.root, "release-missing-setup"),
        tauriShellPath: fixture.tauriShellPath,
        setupRsPath: join(fixture.root, "absent-setup-rs.exe"),
      }),
      /release_installer_failed:setup_rs_missing/u,
    );
    await assert.rejects(
      buildPlayerRelease({
        ...base,
        outputDirectory: join(fixture.root, "release-directory-shell"),
        tauriShellPath: fixture.root,
        setupRsPath: fixture.setupRsPath,
      }),
      /release_installer_failed:tauri_shell_not_regular_file/u,
    );
    assert.deepEqual(spawned, []);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

const SIGNING_THUMBPRINT = "a".repeat(40);

function signedSpawn(calls, overrides = {}) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    if (overrides.failWhen?.(command, args) === true) {
      throw new Error(`release_installer_failed:${options.label}_exit_1`);
    }
    return { error: undefined, status: 0, stdout: "", stderr: "" };
  };
}

async function signedFixture() {
  const fixture = await tauriReleaseFixture();
  const signToolPath = join(fixture.root, "signtool.exe");
  await writeFile(signToolPath, "MZ-signtool");
  const embeddedSetupBytes = Buffer.concat([Buffer.from("MZ-embedded-setup"), Buffer.alloc(8192, 0x41)]);
  return { ...fixture, signToolPath, embeddedSetupBytes };
}

test("a protected signed release signs the staged shell before sealing and signs the embedded setup installer", async () => {
  const fixture = await signedFixture();
  try {
    const calls = [];
    const buildCalls = [];
    const hook = async ({ payloadPath, environment }) => {
      buildCalls.push({ payloadPath, environment });
      const built = join(fixture.root, "embedded-setup.exe");
      await writeFile(built, fixture.embeddedSetupBytes);
      return built;
    };
    const result = await buildPlayerRelease({
      generationOutputRoot: fixture.output,
      outputDirectory: join(fixture.root, "release-signed"),
      version: "0.1.0",
      repository: "zhexulong/gamebuddy",
      shell: "tauri",
      protectedRelease: true,
      signingThumbprint: SIGNING_THUMBPRINT,
      signToolPath: fixture.signToolPath,
      launcherBundleRoot: fixture.launcherBundleRoot,
      tauriShellPath: fixture.tauriShellPath,
      setupRsPath: fixture.setupRsPath,
      buildEmbeddedSetup: hook,
      environment: { TEST_ENV: "1" },
      spawn: signedSpawn(calls),
    });
    const stagedShell = join(fixture.launcherBundleRoot, "GameBuddy.Desktop.exe");
    const installerPath = join(fixture.root, "release-signed", "GameBuddy.Setup.exe");
    assert.equal(buildCalls.length, 1);
    assert.equal(buildCalls[0].payloadPath, result.payloadPath);
    assert.equal(buildCalls[0].environment.TEST_ENV, "1");
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[0], {
      command: fixture.signToolPath,
      args: ["sign", "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256", "/sha1", SIGNING_THUMBPRINT, stagedShell],
      options: { label: "tauri_shell_sign" },
    });
    assert.deepEqual(calls[1], {
      command: fixture.signToolPath,
      args: ["verify", "/pa", "/all", stagedShell],
      options: { label: "tauri_shell_signature_verify" },
    });
    assert.deepEqual(calls[2], {
      command: fixture.signToolPath,
      args: ["sign", "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256", "/sha1", SIGNING_THUMBPRINT, installerPath],
      options: { label: "installer_sign" },
    });
    assert.deepEqual(calls[3], {
      command: fixture.signToolPath,
      args: ["verify", "/pa", "/all", installerPath],
      options: { label: "installer_signature_verify" },
    });
    const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
    assert.equal(manifest.configuration, "Release");
    assert.equal(manifest.signed, true);
    assert.equal(manifest.signature.required, true);
    assert.equal(manifest.signature.scheme, "authenticode+timestamp/v1");
    assert.equal(manifest.signature.thumbprint, SIGNING_THUMBPRINT);
    const installerBytes = await readFile(installerPath);
    assert.deepEqual(installerBytes, fixture.embeddedSetupBytes);
    assert.equal(manifest.installer.bytes, installerBytes.length);
    assert.equal(manifest.installer.sha256, sha256(installerBytes));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("a protected signed release uses the configured timestamp URL for every signature", async () => {
  const fixture = await signedFixture();
  try {
    const calls = [];
    await buildPlayerRelease({
      generationOutputRoot: fixture.output,
      outputDirectory: join(fixture.root, "release-stamped"),
      version: "0.1.0",
      repository: "zhexulong/gamebuddy",
      shell: "tauri",
      protectedRelease: true,
      signingThumbprint: SIGNING_THUMBPRINT,
      timestampUrl: "https://timestamp.example.test/rfc3161",
      signToolPath: fixture.signToolPath,
      launcherBundleRoot: fixture.launcherBundleRoot,
      tauriShellPath: fixture.tauriShellPath,
      setupRsPath: fixture.setupRsPath,
      buildEmbeddedSetup: async () => {
        const built = join(fixture.root, "embedded-setup-timestamp.exe");
        await writeFile(built, fixture.embeddedSetupBytes);
        return built;
      },
      spawn: signedSpawn(calls),
    });
    const signCalls = calls.filter((call) => call.args[0] === "sign");
    assert.equal(signCalls.length, 2);
    for (const call of signCalls) assert.equal(call.args[4], "https://timestamp.example.test/rfc3161");
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("a protected signed release fails closed before spawning when signtool is unavailable", async () => {
  const fixture = await signedFixture();
  try {
    const spawned = [];
    let built = 0;
    await assert.rejects(
      buildPlayerRelease({
        generationOutputRoot: fixture.output,
        outputDirectory: join(fixture.root, "release-no-signtool"),
        version: "0.1.0",
        repository: "zhexulong/gamebuddy",
        shell: "tauri",
        protectedRelease: true,
        signingThumbprint: SIGNING_THUMBPRINT,
        signToolPath: join(fixture.root, "absent-signtool.exe"),
        launcherBundleRoot: fixture.launcherBundleRoot,
        tauriShellPath: fixture.tauriShellPath,
        setupRsPath: fixture.setupRsPath,
        buildEmbeddedSetup: async () => {
          built += 1;
          return fixture.setupRsPath;
        },
        spawn: signedSpawn(spawned),
      }),
      /release_installer_failed:installer_signing_tool_unavailable/u,
    );
    assert.deepEqual(spawned, []);
    assert.equal(built, 0);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("a protected signed release fails closed when Authenticode verification fails", async () => {
  const fixture = await signedFixture();
  try {
    const calls = [];
    let built = 0;
    await assert.rejects(
      buildPlayerRelease({
        generationOutputRoot: fixture.output,
        outputDirectory: join(fixture.root, "release-bad-verify"),
        version: "0.1.0",
        repository: "zhexulong/gamebuddy",
        shell: "tauri",
        protectedRelease: true,
        signingThumbprint: SIGNING_THUMBPRINT,
        signToolPath: fixture.signToolPath,
        launcherBundleRoot: fixture.launcherBundleRoot,
        tauriShellPath: fixture.tauriShellPath,
        setupRsPath: fixture.setupRsPath,
        buildEmbeddedSetup: async () => {
          built += 1;
          return fixture.setupRsPath;
        },
        spawn: signedSpawn(calls, { failWhen: (_command, args) => args[0] === "verify" }),
      }),
      /release_installer_failed:tauri_shell_signature_verify_exit_1/u,
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[0].args[0], "sign");
    assert.equal(calls[1].args[0], "verify");
    assert.equal(built, 0, "a failed shell signature must stop before the payload and setup build");
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
