// red-proof: history  the producer's exporter bytes and the generated action-surface, action-deadline-windows and action-handler-groups artifacts drifted, and each case names the artifact that drifted
// red-proof-debt: this suite re-measures the generated artifacts against the producer's exporter bytes - it reads two
//   files and compares them - so it cannot write a drift into the tree without editing a committed artifact. The three
//   drifts it names were caught in production history, not injected here.
// red-proof-expiry: when a case regenerates an artifact into a throwaway directory with a mutated exporter and asserts
//   the drift is named
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const EXPORT_DLL = path.join(
  TEST_DIRECTORY,
  "bin",
  "Debug",
  "net6.0",
  "GameBuddy.Stardew.ActionDevelopmentActionSurfaceExport.dll",
);
const EXPORT_PROJECT = path.join(TEST_DIRECTORY, "actiondevelopmentactionsurfaceexport.csproj");
const GENERATED_ARTIFACT = path.join(
  TEST_DIRECTORY,
  "..",
  "..",
  "action-development",
  "contracts",
  "generated",
  "action-surface.v1.json",
);
const GENERATED_DEADLINE_WINDOWS = path.join(
  TEST_DIRECTORY,
  "..",
  "..",
  "action-development",
  "contracts",
  "generated",
  "action-deadline-windows.v1.json",
);
const GENERATED_HANDLER_GROUPS = path.join(
  TEST_DIRECTORY,
  "..",
  "..",
  "action-development",
  "contracts",
  "generated",
  "action-handler-groups.v1.json",
);

function runExporter(args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn("dotnet", [EXPORT_DLL, ...args], {
      cwd: TEST_DIRECTORY,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];

    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => {
      const result = Object.freeze({
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
      if (code !== 0 || signal || result.stderr.length !== 0) {
        reject(new Error(
          `action_surface_export_failed:${code ?? "none"}:${signal ?? "none"}:${result.stderr.toString("utf8")}`,
        ));
        return;
      }
      resolve(result.stdout);
    });
  });
}

test("the exporter is built from the current catalog before its bytes are compared", async () => {
  // MEASURED 2026-12-08: this suite passed while a brand-new action was in the catalog and in NONE of the three artifacts, because
  // it ran a Debug DLL built before the catalog edit - stale bytes on both sides compare equal, so the gate reported a fresh tree while
  // the tree was three artifacts behind. Building here closes that class: the comparison can only be between the current sources and the
  // committed artifacts.
  const build = new Promise((resolve, reject) => {
    const child = spawn("dotnet", ["build", EXPORT_PROJECT, "-c", "Debug", "--nologo", "-v", "q"], {
      cwd: TEST_DIRECTORY,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderr = [];
    child.stdout.on("data", () => undefined);
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stderr: Buffer.concat(stderr) }));
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    // A `dotnet build` that never returns must fail this test BY NAME rather than hold the suite open: the build can sit
    // on a locked output directory, and this runs on every commit that touches the catalog. The timer is cleared when
    // the build settles so a fast build does not hold the runner's event loop open for the full budget.
    timer = setTimeout(() => reject(new Error("action_surface_export_build_timeout:180000ms")), 180_000);
  });
  let result;
  try {
    result = await Promise.race([build, timeout]);
  } finally {
    clearTimeout(timer);
  }

  assert.equal(
    result.code,
    0,
    `action_surface_export_build_failed:${result.code ?? "none"}:${result.signal ?? "none"}:` +
      `the exporter must be built from the catalog this run before its bytes are trusted: ${result.stderr.toString("utf8")}`,
  );
});

test("producer exporter bytes do not drift from the generated action-surface artifact", async () => {
  const [exported, artifact] = await Promise.all([
    runExporter(),
    readFile(GENERATED_ARTIFACT),
  ]);

  assert.equal(exported[0], 0x7b, "export must start with UTF-8 JSON, not a BOM");
  assert.equal(exported.includes(0x0a), false, "export must not contain a newline");
  assert.equal(exported.includes(0x0d), false, "export must not contain a carriage return");
  assert.equal(artifact[0], 0x7b, "artifact must start with UTF-8 JSON, not a BOM");
  assert.equal(artifact.includes(0x0a), false, "artifact must not contain a newline");
  assert.equal(artifact.includes(0x0d), false, "artifact must not contain a carriage return");
  assert.deepEqual(exported, artifact, "producer export bytes differ from the generated artifact");
});

/**
 * The admitted deadline windows a sender outside the Mod reads. `tools/check-action-deadline-agreement.mjs` compares
 * every gate runner's declared deadline against this file, so a stale copy would let a sender be judged against a
 * window the Mod no longer admits - and a receiver-side change that the export never followed would make the gate
 * pass on a number nobody admits.
 */
test("producer exporter bytes do not drift from the generated action-deadline-windows artifact", async () => {
  const [exported, artifact] = await Promise.all([
    runExporter(["--deadline-windows"]),
    readFile(GENERATED_DEADLINE_WINDOWS),
  ]);

  assert.equal(exported[0], 0x7b, "export must start with UTF-8 JSON, not a BOM");
  assert.equal(exported.includes(0x0a), false, "export must not contain a newline");
  assert.equal(exported.includes(0x0d), false, "export must not contain a carriage return");
  assert.equal(artifact[0], 0x7b, "artifact must start with UTF-8 JSON, not a BOM");
  assert.deepEqual(exported, artifact, "the committed windows differ from the producer's own output");
});

/**
 * The handler group each dispatchable registration belongs to, which
 * `integrations/stardew/action-development/src/action-source-projection-producer.mjs` reads as
 * `nativeOwnership`. The producer used to match the quoted arm labels of `Handlers/*.cs` as text, so a family
 * respelled as a dictionary entry emptied itself out of the projection with nothing raised. The artifact must stay the
 * harness's own output: a hand-edited copy would be a second spelling of a catalog fact, which is the defect this
 * reader exists to remove.
 */
test("producer exporter bytes do not drift from the generated action-handler-groups artifact", async () => {
  const [exported, artifact] = await Promise.all([
    runExporter(["--handler-groups"]),
    readFile(GENERATED_HANDLER_GROUPS),
  ]);

  assert.equal(exported[0], 0x7b, "export must start with UTF-8 JSON, not a BOM");
  assert.equal(exported.includes(0x0a), false, "export must not contain a newline");
  assert.equal(exported.includes(0x0d), false, "export must not contain a carriage return");
  assert.equal(artifact[0], 0x7b, "artifact must start with UTF-8 JSON, not a BOM");
  assert.deepEqual(exported, artifact, "the committed handler groups differ from the producer's own output");
});
