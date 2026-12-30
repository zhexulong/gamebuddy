import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  WindowsNativeHelperClient,
  WindowsNativeHelperError,
  resolveWindowsNativeHelperExecutable,
} from "./windows-native-helper-client.js";

const hostRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(hostRoot, "..");
const localHelperPath = resolve(
  hostRoot,
  "native-rs",
  "gamebuddy-win-helper",
  "target",
  "x86_64-pc-windows-msvc",
  "release",
  "gamebuddy-win-helper.exe",
);
const helperCratePath = resolve(hostRoot, "native-rs", "gamebuddy-win-helper");

function resolveHelperPath(): string {
  const override = process.env.GAMEBUDDY_WIN_HELPER_PATH;
  if (override !== undefined && override.length > 0) {
    return override;
  }
  if (existsSync(localHelperPath)) {
    return localHelperPath;
  }
  const siblingHelperPath = resolve(
    repositoryRoot,
    "..",
    "platform-wave2a-helper-full",
    "host",
    "native-rs",
    "gamebuddy-win-helper",
    "target",
    "x86_64-pc-windows-msvc",
    "release",
    "gamebuddy-win-helper.exe",
  );
  if (existsSync(siblingHelperPath)) {
    return siblingHelperPath;
  }
  const build = spawnSync("cargo", ["build", "--release", "--target", "x86_64-pc-windows-msvc"], {
    cwd: helperCratePath,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  if (build.status !== 0 || !existsSync(localHelperPath)) {
    throw new Error(`unable to build helper: ${build.stderr ?? build.error?.message ?? "unknown failure"}`);
  }
  return localHelperPath;
}

const helperPath = resolveHelperPath();
const client = new WindowsNativeHelperClient(helperPath);

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function expectHelperError(operation: () => Promise<unknown>, code: string): Promise<WindowsNativeHelperError> {
  let caught: unknown;
  try {
    await operation();
  } catch (error) {
    caught = error;
  }
  assert.ok(
    caught instanceof WindowsNativeHelperError,
    `expected WindowsNativeHelperError, got ${caught instanceof Error ? caught.name : String(caught)}`,
  );
  assert.equal(caught.code, code);
  return caught;
}

test("version reports v1 schema, 0.4.0, static CRT and all 16 commands", async () => {
  const version = await client.version();
  assert.equal(version.ok, true);
  assert.equal(version.schema, "gamebuddy-win-helper/v1");
  assert.equal(version.version, "0.4.0");
  assert.equal(version.target, "x86_64-pc-windows-msvc");
  assert.equal(version.crtStatic, true);
  assert.deepEqual(version.commands, [
    "version",
    "inspect-reparse",
    "verify-pid",
    "find-port-owner",
    "lock-probe",
    "ensure-owner",
    "run-in-job",
    "pick-folder",
    "mutex-broker",
    "control-pipe",
    "reclaim-stale-lock",
    "af-unix-fixture",
    "job-runner",
    "reparse-inspector",
    "voice-capture",
    "voice-playback",
  ]);
});

test("inspectReparse classifies real file and directory as not_reparse and rejects missing path", async () => {
  const dir = makeTempDir("gb-helper-inspect-");
  try {
    const filePath = join(dir, "plain.txt");
    writeFileSync(filePath, "content", "utf8");
    const fileResult = await client.inspectReparse(filePath);
    assert.equal(fileResult.ok, true);
    assert.equal(fileResult.path, filePath);
    assert.equal(fileResult.classification, "not_reparse");
    assert.equal(fileResult.reparseTag, null);

    const dirResult = await client.inspectReparse(dir);
    assert.equal(dirResult.ok, true);
    assert.equal(dirResult.path, dir);
    assert.equal(dirResult.classification, "not_reparse");
    assert.equal(dirResult.reparseTag, null);

    await expectHelperError(() => client.inspectReparse(join(dir, "missing.txt")), "path_not_found");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyPid matches current process and fails closed on mismatch and missing pid", async () => {
  const result = await client.verifyPid({ pid: process.pid });
  assert.equal(result.ok, true);
  assert.equal(result.pid, process.pid);
  assert.equal(result.sameUser, true);
  assert.equal(typeof result.creationFileTime, "bigint");
  assert.ok(result.creationFileTime > 0n);
  assert.ok(result.imagePath.length > 0);

  const roundTrip = await client.verifyPid({
    pid: process.pid,
    expectedCreationFileTime: result.creationFileTime,
    expectedImage: result.imagePath,
  });
  assert.equal(roundTrip.creationFileTime, result.creationFileTime);

  await expectHelperError(
    () => client.verifyPid({ pid: process.pid, expectedCreationFileTime: 0 }),
    "creation_time_mismatch",
  );
  await expectHelperError(
    () => client.verifyPid({ pid: process.pid, expectedCreationFileTime: 1n }),
    "creation_time_mismatch",
  );
  await expectHelperError(
    () => client.verifyPid({ pid: process.pid, expectedImage: "C:\\nonexistent\\image.exe" }),
    "image_mismatch",
  );
  await expectHelperError(() => client.verifyPid({ pid: 4_294_967_295 }), "pid_not_found");
});

test("findPortOwner reports live 127.0.0.1 listener pid and null after close", async () => {
  const server = createServer((_request, response) => {
    response.end();
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    const timer = setTimeout(() => rejectListen(new Error("server_listen_timeout")), 5_000);
    server.once("error", (error) => {
      clearTimeout(timer);
      rejectListen(error);
    });
    server.listen(0, "127.0.0.1", () => {
      clearTimeout(timer);
      resolveListen();
    });
  });
  let port: number;
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  port = address.port;
  try {
    const result = await client.findPortOwner(port);
    assert.equal(result.ok, true);
    assert.equal(result.port, port);
    assert.equal(result.pid, process.pid);
    assert.equal(result.bindAddr, "127.0.0.1");
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
  }
  const closed = await client.findPortOwner(port);
  assert.equal(closed.ok, true);
  assert.equal(closed.port, port);
  assert.equal(closed.pid, null);
  assert.equal(closed.bindAddr, "127.0.0.1");
});

test("lockProbe acquires a free temp file", async () => {
  const dir = makeTempDir("gb-helper-lock-");
  try {
    const filePath = join(dir, "free.lock");
    writeFileSync(filePath, "", "utf8");
    const result = await client.lockProbe(filePath);
    assert.equal(result.ok, true);
    assert.equal(result.acquired, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ensureOwner reports already_owned on temp dir and not_directory on file", async () => {
  const dir = makeTempDir("gb-helper-owner-");
  try {
    // An elevated Windows token creates new directories owned by BUILTIN\\Administrators rather
    // than by the token user, so on such hosts the temp dir is not "already_owned" until repair
    // moves the owner to the current user. Normalize ownership first, then assert the idempotent
    // already_owned answer on the now-owned directory.
    const normalized = await client.ensureOwner(dir, { repair: true });
    assert.equal(normalized.ok, true);
    assert.equal(normalized.path, dir);
    assert.ok(
      normalized.status === "already_owned" || normalized.status === "repaired",
      `expected already_owned or repaired after ownership normalization, got ${normalized.status}`,
    );
    const owned = await client.ensureOwner(dir);
    assert.equal(owned.ok, true);
    assert.equal(owned.path, dir);
    assert.equal(owned.status, "already_owned");

    const filePath = join(dir, "file.txt");
    writeFileSync(filePath, "content", "utf8");
    await expectHelperError(() => client.ensureOwner(filePath), "not_directory");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dryRunPickFolderInit confirms COM init, dialog creation and release without UI", async () => {
  const result = await client.dryRunPickFolderInit();
  assert.deepEqual(result, {
    ok: true,
    dryRunInit: true,
    comInitialized: true,
    dialogCreated: true,
    released: true,
  });
});

test("resolveWindowsNativeHelperExecutable discovers the published pair relative to moduleUrl", () => {
  const root = mkdtempSync(join(tmpdir(), "gb-helper-discovery-"));
  try {
    const publishedDir = join(root, "native", "windows-native-helper", "win-x64");
    mkdirSync(publishedDir, { recursive: true });
    const publishedHelper = join(publishedDir, "gamebuddy-win-helper.exe");
    writeFileSync(publishedHelper, "helper", "utf8");
    const moduleUrl = pathToFileURL(join(root, "windows-native-helper-client.js")).href;
    assert.equal(resolveWindowsNativeHelperExecutable({}, moduleUrl), publishedHelper);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("helper executable override requires dev/test opt-in and rejects symlinks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "gb-helper-override-"));
  try {
    const helperFile = join(root, "gamebuddy-win-helper.exe");
    writeFileSync(helperFile, "helper", "utf8");
    const moduleUrl = pathToFileURL(join(root, "module", "windows-native-helper-client.js")).href;
    assert.equal(
      resolveWindowsNativeHelperExecutable({ GAMEBUDDY_WIN_HELPER_PATH: helperFile }, moduleUrl),
      undefined,
      "an ungated GAMEBUDDY_WIN_HELPER_PATH override must not be honored",
    );
    assert.equal(
      resolveWindowsNativeHelperExecutable(
        { GAMEBUDDY_WIN_HELPER_PATH: "relative\\gamebuddy-win-helper.exe" },
        moduleUrl,
      ),
      undefined,
      "an ungated invalid override must be ignored rather than trusting the environment",
    );
    assert.equal(
      resolveWindowsNativeHelperExecutable(
        { GAMEBUDDY_WIN_HELPER_PATH: helperFile, GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE: "1" },
        moduleUrl,
      ),
      helperFile,
    );
    assert.equal(
      resolveWindowsNativeHelperExecutable({ GAMEBUDDY_WIN_HELPER_PATH: helperFile, NODE_ENV: "test" }, moduleUrl),
      helperFile,
    );

    const link = join(root, "linked-helper.exe");
    try {
      symlinkSync(helperFile, link, "file");
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("symbolic links are not permitted in this environment");
        return;
      }
      throw error;
    }
    assert.throws(
      () =>
        resolveWindowsNativeHelperExecutable(
          { GAMEBUDDY_WIN_HELPER_PATH: link, GAMEBUDDY_ALLOW_DEV_HELPER_OVERRIDE: "1" },
          moduleUrl,
        ),
      (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
    );
    assert.throws(
      () => new WindowsNativeHelperClient(link),
      (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verifyPid parses top-level JSON losslessly and rejects spoofed creationFileTime values", async () => {
  const root = mkdtempSync(join(tmpdir(), "gb-helper-spoof-"));
  const previousNodeOptions = process.env.NODE_OPTIONS;
  const previousPayload = process.env.GB_SPOOF_STDOUT;
  try {
    const preloadPath = join(root, "spoof-stdout.cjs");
    writeFileSync(
      preloadPath,
      'require("node:fs").writeSync(1, process.env.GB_SPOOF_STDOUT ?? ""); process.exit(0);\n',
      "utf8",
    );
    process.env.NODE_OPTIONS = `--require=${preloadPath}`;
    const client = new WindowsNativeHelperClient(process.execPath);

    process.env.GB_SPOOF_STDOUT =
      '{"ok":true,"pid":4,"sameUser":true,"creationFileTime":18446744073709551615,"imagePath":"C:/fixture/helper.exe"}';
    const lossless = await client.verifyPid({ pid: 4 });
    assert.equal(lossless.creationFileTime, 18_446_744_073_709_551_615n);
    assert.equal(lossless.imagePath, "C:/fixture/helper.exe");

    process.env.GB_SPOOF_STDOUT =
      '{"ok":true,"pid":4,"sameUser":true,"imagePath":"C:/x","creationFileTime":999,"creationFileTime":456}';
    await expectHelperError(() => client.verifyPid({ pid: 4 }), "helper_invalid_response");

    process.env.GB_SPOOF_STDOUT = '{"ok":true,"pid":4,"sameUser":true,"imagePath":"C:/x","creationFileTime":1e3}';
    await expectHelperError(() => client.verifyPid({ pid: 4 }), "helper_invalid_response");
  } finally {
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
    if (previousPayload === undefined) delete process.env.GB_SPOOF_STDOUT;
    else process.env.GB_SPOOF_STDOUT = previousPayload;
    rmSync(root, { recursive: true, force: true });
  }
});

test("fail-closed on invalid helperPath, empty stdout child and timeout", async () => {
  const relativePath = "relative\\gamebuddy-win-helper.exe";
  assert.throws(
    () => new WindowsNativeHelperClient(relativePath),
    (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
  );
  const missingPath = join(tmpdir(), "gb-missing-helper-path", "gamebuddy-win-helper.exe");
  assert.throws(
    () => new WindowsNativeHelperClient(missingPath),
    (error: unknown) => error instanceof WindowsNativeHelperError && error.code === "invalid_helper_path",
  );

  const emptyStdoutChild = new WindowsNativeHelperClient(process.execPath);
  await expectHelperError(() => emptyStdoutChild.version(), "helper_empty_stdout");

  const timeoutClient = new WindowsNativeHelperClient(process.execPath, { timeoutMs: 1 });
  await expectHelperError(() => timeoutClient.version(), "helper_timeout");
});
