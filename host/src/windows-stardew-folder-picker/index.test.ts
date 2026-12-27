import assert from "node:assert/strict";
import { type ChildProcess, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPublishedWindowsStardewFolderPicker, selectStardewFolder } from "./index.js";
import { createTestWindowsStardewFolderPicker } from "./index.test-support.js";

function child(
  outcome:
    | "selected"
    | "cancelled"
    | "malformed"
    | "overflow"
    | "stderr"
    | "nonzero"
    | "timeout"
    | "extra-key"
    | "extra-line"
    | "bom"
    | "unc"
    | "relative",
): ChildProcess {
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => {
      queueMicrotask(() => process.emit("close", null, "SIGTERM"));
      return true;
    },
  });
  queueMicrotask(() => {
    if (outcome === "timeout") return;
    if (outcome === "selected") process.stdout.end('{ "ok": true, "selectedPath": "C:\\\\Games\\\\Stardew Valley" }\n');
    else if (outcome === "cancelled") process.stdout.end('{ "ok": true, "selectedPath": null, "cancelled": true }\n');
    else if (outcome === "overflow") process.stdout.end(Buffer.alloc(16 * 1024 + 1));
    else if (outcome === "extra-key")
      process.stdout.end('{ "ok": true, "selectedPath": null, "cancelled": true, "path": "C:\\\\secret" }\n');
    else if (outcome === "extra-line")
      process.stdout.end('{ "ok": true, "selectedPath": null, "cancelled": true }\n{}\n');
    else if (outcome === "bom") process.stdout.end('\ufeff{ "ok": true, "selectedPath": null, "cancelled": true }\n');
    else if (outcome === "unc") process.stdout.end('{ "ok": true, "selectedPath": "\\\\\\\\server\\\\share" }\n');
    else if (outcome === "relative") process.stdout.end('{ "ok": true, "selectedPath": "Games\\\\Stardew Valley" }\n');
    else process.stdout.end('{ "ok": true, "selectedPath": "candidate" }\n');
    process.stderr.end(outcome === "stderr" ? "secret path" : "");
    queueMicrotask(() => process.emit("close", outcome === "nonzero" ? 1 : 0, null));
  });
  return process as unknown as ChildProcess;
}

test("folder picker invokes the unified helper with the fixed pick-folder command argument", async () => {
  const observed: Array<{ command: string; args: readonly string[] }> = [];
  const capability = createTestWindowsStardewFolderPicker((command, args) => {
    observed.push({ command, args: [...args] });
    return child("selected");
  });
  await selectStardewFolder(capability);
  assert.deepEqual(observed, [{ command: "test-only-helper", args: ["pick-folder"] }]);
});

test("folder picker returns one untrusted selected candidate or cancellation", async () => {
  assert.deepEqual(await selectStardewFolder(createTestWindowsStardewFolderPicker(() => child("selected"))), {
    status: "selected",
    path: "C:\\Games\\Stardew Valley",
  });
  assert.deepEqual(await selectStardewFolder(createTestWindowsStardewFolderPicker(() => child("cancelled"))), {
    status: "cancelled",
  });
});

for (const outcome of [
  "malformed",
  "overflow",
  "stderr",
  "nonzero",
  "timeout",
  "extra-key",
  "extra-line",
  "bom",
  "unc",
  "relative",
] as const) {
  test(`folder picker fails closed on ${outcome}`, async () => {
    await assert.rejects(
      selectStardewFolder(createTestWindowsStardewFolderPicker(() => child(outcome), 10)),
      /windows_stardew_folder_picker_unavailable/,
    );
  });
}

test("folder picker waits for helper termination before settling a timeout", async () => {
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killCalls: 0,
    kill() {
      this.killCalls += 1;
      return true;
    },
  });
  const result = selectStardewFolder(createTestWindowsStardewFolderPicker(() => process as unknown as ChildProcess, 5));
  let settled = false;
  void result.catch(() => {
    settled = true;
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  assert.equal(process.killCalls, 1);
  assert.equal(settled, false);
  process.emit("close", null, "SIGTERM");
  await assert.rejects(result, /windows_stardew_folder_picker_unavailable/);
});

test("folder picker does not claim timeout cleanup before the helper closes", async () => {
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killCalls: 0,
    kill() {
      this.killCalls += 1;
      return true;
    },
  });
  const result = selectStardewFolder(createTestWindowsStardewFolderPicker(() => process as unknown as ChildProcess, 5));
  const observation = await Promise.race([
    result.then(
      () => "resolved",
      () => "rejected",
    ),
    new Promise<"pending">((resolveWait) => setTimeout(() => resolveWait("pending"), 30)),
  ]);
  assert.equal(process.killCalls, 1);
  assert.equal(observation, "pending");
});

test("folder picker budgets a player choosing a folder, not a machine answering", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killCalls: 0,
    kill() {
      this.killCalls += 1;
      return true;
    },
  });
  const result = selectStardewFolder(createTestWindowsStardewFolderPicker(() => process as unknown as ChildProcess));
  void result.catch(() => {});
  t.mock.timers.tick(299_999);
  assert.equal(
    process.killCalls,
    0,
    "a dialog still open on the player's screen must not be killed before the human budget expires",
  );
  t.mock.timers.tick(1);
  assert.equal(process.killCalls, 1, "the human budget must end the dialog instead of leaving the helper running");
  process.emit("close", null, "SIGTERM");
  await assert.rejects(result, /windows_stardew_folder_picker_unavailable/);
});

test("folder picker fails closed on spawn failure and forged capability without path disclosure", async () => {
  const capability = createTestWindowsStardewFolderPicker(() => {
    throw new Error("C:\\secret");
  });
  await assert.rejects(
    selectStardewFolder(capability),
    (error: unknown) => error instanceof Error && error.message === "windows_stardew_folder_picker_unavailable",
  );
  await assert.rejects(selectStardewFolder({} as never), /windows_stardew_folder_picker_unavailable/);
});

const publishedDestination = "native/windows-native-helper/win-x64";
const publishedHelper = "gamebuddy-win-helper.exe";
const publishedManifest = "windows-native-helper.manifest.json";

function inventory(helperHash: string, manifestHash: string) {
  const origin = {
    kind: "verified_windows_native_helper",
    destination: publishedDestination,
    helper: publishedHelper,
    manifest: publishedManifest,
    helperSha256: helperHash,
  };
  return {
    schema: "gamebuddy-host-production-inventory/v4",
    entries: [
      { path: `${publishedDestination}/${publishedHelper}`, type: "file", sha256: helperHash, origin },
      { path: `${publishedDestination}/${publishedManifest}`, type: "file", sha256: manifestHash, origin },
    ],
  };
}

async function publishedFixture() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "gamebuddy-folder-picker-published-")));
  const pairRoot = resolve(root, ...publishedDestination.split("/"));
  await mkdir(pairRoot, { recursive: true });
  const helperPath = resolve(pairRoot, publishedHelper);
  const manifestPath = resolve(pairRoot, publishedManifest);
  const inventoryPath = resolve(root, "production-inventory.json");
  const helperBytes = Buffer.from("fixture folder picker bytes");
  const helperHash = createHash("sha256").update(helperBytes).digest("hex");
  const manifestBytes = Buffer.from(
    `${JSON.stringify({
      schemaVersion: "gamebuddy-win-helper-manifest/v1",
      schema: "gamebuddy-win-helper/v1",
      helperFileName: publishedHelper,
      version: "0.4.0",
      target: "x86_64-pc-windows-msvc",
      crtStatic: true,
      sizeBytes: helperBytes.length,
      sha256: helperHash,
      commands: ["version", "pick-folder"],
    })}\n`,
  );
  await writeFile(helperPath, helperBytes);
  await writeFile(manifestPath, manifestBytes);
  await writeFile(
    inventoryPath,
    JSON.stringify(inventory(helperHash, createHash("sha256").update(manifestBytes).digest("hex"))),
  );
  return { root, helperPath, inventoryPath };
}

test("published folder picker binds the exact generation inventory and rechecks before spawn", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: the published picker binds a real Windows x64 folder-picker pair against the generation inventory, and only a Windows host can build and run that pair; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const fixture = await publishedFixture();
  try {
    const capability = await createPublishedWindowsStardewFolderPicker(fixture.root);
    await writeFile(fixture.helperPath, "tampered helper path must not execute");
    await assert.rejects(selectStardewFolder(capability), /windows_stardew_folder_picker_unavailable/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("published folder picker rejects duplicate and mismatched inventory origins", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: the published picker binds a real Windows x64 folder-picker pair against the generation inventory, and only a Windows host can build and run that pair; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const fixture = await publishedFixture();
  try {
    const original = JSON.parse(await readFile(fixture.inventoryPath, "utf8"));
    original.entries.push(original.entries[0]);
    await writeFile(fixture.inventoryPath, JSON.stringify(original));
    await assert.rejects(
      createPublishedWindowsStardewFolderPicker(fixture.root),
      /windows_stardew_folder_picker_unavailable/,
    );

    original.entries.pop();
    original.entries[0].origin.kind = "typescript_emit";
    await writeFile(fixture.inventoryPath, JSON.stringify(original));
    await assert.rejects(
      createPublishedWindowsStardewFolderPicker(fixture.root),
      /windows_stardew_folder_picker_unavailable/,
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test("published folder picker binds the real gamebuddy-win-helper.exe pair", async (t) => {
  if (process.platform !== "win32") {
    t.skip("not measured on a POSIX host: the published picker binds the real Windows x64 unified helper pair");
    return;
  }
  const hostRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const sourcePairRoot = resolve(hostRoot, "native-rs", "gamebuddy-win-helper", ".dist", "win-x64");
  const realHelper = resolve(sourcePairRoot, publishedHelper);
  const realManifest = resolve(sourcePairRoot, publishedManifest);
  const [helperState, manifestState] = await Promise.all([
    lstat(realHelper).catch(() => undefined),
    lstat(realManifest).catch(() => undefined),
  ]);
  if (
    helperState === undefined ||
    !helperState.isFile() ||
    helperState.isSymbolicLink() ||
    manifestState === undefined ||
    !manifestState.isFile() ||
    manifestState.isSymbolicLink()
  ) {
    t.skip("BLOCKED: exact helper publication is unavailable; real published-pair control cannot be claimed");
    return;
  }
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "gamebuddy-folder-picker-real-published-")));
  try {
    const pairRoot = resolve(root, ...publishedDestination.split("/"));
    await mkdir(pairRoot, { recursive: true });
    const helperBytes = await readFile(realHelper);
    const manifestBytes = await readFile(realManifest);
    const helperHash = createHash("sha256").update(helperBytes).digest("hex");
    await writeFile(resolve(pairRoot, publishedHelper), helperBytes);
    await writeFile(resolve(pairRoot, publishedManifest), manifestBytes);
    await writeFile(
      resolve(root, "production-inventory.json"),
      JSON.stringify(inventory(helperHash, createHash("sha256").update(manifestBytes).digest("hex"))),
    );
    const capability = await createPublishedWindowsStardewFolderPicker(root);
    assert.equal(typeof capability, "object");
    const dryRun = spawnSync(realHelper, ["pick-folder", "--dry-run-init"], {
      encoding: "utf8",
      shell: false,
      windowsHide: true,
    });
    assert.equal(dryRun.status, 0);
    assert.equal(dryRun.stderr, "");
    const observed = JSON.parse(dryRun.stdout) as Record<string, unknown>;
    assert.equal(observed.ok, true);
    assert.equal(observed.dryRunInit, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("published folder picker rejects a linked generation inventory", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: the published picker binds a real Windows x64 folder-picker pair against the generation inventory, and only a Windows host can build and run that pair; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const fixture = await publishedFixture();
  try {
    const outside = resolve(fixture.root, "outside-inventory.json");
    await writeFile(outside, await readFile(fixture.inventoryPath));
    await rm(fixture.inventoryPath);
    try {
      await symlink(outside, fixture.inventoryPath, "file");
    } catch (error: any) {
      if (error?.code === "EPERM") {
        t.skip("Windows file symlink unavailable");
        return;
      }
      throw error;
    }
    await assert.rejects(
      createPublishedWindowsStardewFolderPicker(fixture.root),
      /windows_stardew_folder_picker_unavailable/,
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
