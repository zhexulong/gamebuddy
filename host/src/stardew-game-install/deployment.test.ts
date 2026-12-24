import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";

import { MOD_BUNDLE_FILE_NAMES } from "../stardew-mod-bundle.test-support.js";

import * as publicBarrel from "./index.js";
import {
  decideStardewCompanionModDeployment,
  isCanonicalWindowsDirectory,
  type StardewCompanionModDeploymentFailure,
  type StardewCompanionModDeploymentResult,
  type StardewCompanionModPackage,
  type StardewCompanionModTargetState,
} from "./index.js";
import { deployStardewCompanionMod, writeStardewCompanionModPackage } from "./deployment.js";

const UNIQUE_ID = "zhexulong.GameBuddy";
const MOD_ENTRIES = MOD_BUNDLE_FILE_NAMES;

function decision(target: StardewCompanionModTargetState, version = "0.1.0") {
  return decideStardewCompanionModDeployment(target, Object.freeze({ uniqueId: UNIQUE_ID, version }));
}

test("the deployment decision names every target state", () => {
  assert.deepEqual(decision({ kind: "absent" }), { kind: "install" });
  assert.deepEqual(decision({ kind: "unreadable" }), { kind: "target_unreadable" });
  // Already correct is version AND bytes: the installed manifest reading as our
  // version is not enough to skip the write.
  assert.deepEqual(decision({ kind: "installed", uniqueId: UNIQUE_ID, version: "0.1.0", contentMatches: true }), {
    kind: "current",
  });
  assert.deepEqual(decision({ kind: "installed", uniqueId: UNIQUE_ID, version: "0.1.0", contentMatches: false }), {
    kind: "update",
  });
  assert.deepEqual(decision({ kind: "installed", uniqueId: UNIQUE_ID, version: "0.0.9", contentMatches: false }), {
    kind: "replace_requires_consent",
    installedVersion: "0.0.9",
  });
  assert.deepEqual(
    decision({ kind: "installed", uniqueId: "someone.else.Mod", version: "0.1.0", contentMatches: true }),
    { kind: "foreign_mod_present", uniqueId: "someone.else.Mod" },
  );
});

test("only canonical drive-rooted directories are acceptable game roots", () => {
  assert.equal(isCanonicalWindowsDirectory("C:\\Games\\Stardew Valley"), true);
  assert.equal(isCanonicalWindowsDirectory("C:\\"), true);
  assert.equal(isCanonicalWindowsDirectory("c:\\Games"), true);
  assert.equal(isCanonicalWindowsDirectory("relative\\Games"), false);
  assert.equal(isCanonicalWindowsDirectory("\\\\server\\share"), false);
  assert.equal(isCanonicalWindowsDirectory("C:/Games"), false);
  assert.equal(isCanonicalWindowsDirectory("C:\\Games\\..\\Other"), false);
  assert.equal(isCanonicalWindowsDirectory("C:\\Games\\bad<name"), false);
  assert.equal(isCanonicalWindowsDirectory(undefined), false);
});

test("an invalid package is refused before any installation is touched", async () => {
  // The package is caller-supplied and validated at the boundary, so a hand-built
  // value is exactly the case under test.
  const handBuilt = (value: unknown): StardewCompanionModPackage => value as StardewCompanionModPackage;
  const result = await deployStardewCompanionMod({
    installRoot: "C:\\Games\\Stardew Valley",
    package: handBuilt({ root: "C:\\pkg", entries: [], uniqueId: UNIQUE_ID, version: "0.1.0" }),
  });
  assert.deepEqual(result, { kind: "failed", failure: "mod_package_invalid" });
  // A package that names entries without the shipped bytes' digests cannot be
  // compared with an installed directory, so it is refused rather than installed.
  const undigested = await deployStardewCompanionMod({
    installRoot: "C:\\Games\\Stardew Valley",
    package: handBuilt({ root: "C:\\pkg", entries: MOD_ENTRIES, uniqueId: UNIQUE_ID, version: "0.1.0" }),
  });
  assert.deepEqual(undigested, { kind: "failed", failure: "mod_package_invalid" });
});

function isFailure(
  result: StardewCompanionModDeploymentResult,
  failure: StardewCompanionModDeploymentFailure,
): boolean {
  return result.kind === "failed" && result.failure === failure;
}

async function temporaryDirectory(prefix: string): Promise<string> {
  return await mkdtemp(join(await realpath(tmpdir()), prefix));
}

async function writePackage(
  directory: string,
  version: string,
  uniqueId = UNIQUE_ID,
): Promise<StardewCompanionModPackage> {
  await mkdir(directory, { recursive: true });
  const digests: Record<string, string> = {};
  for (const entry of MOD_ENTRIES.slice(0, 3)) {
    const bytes = `${entry}:${version}`;
    await writeFile(join(directory, entry), bytes);
    digests[entry] = sha256(bytes);
  }
  const manifest = JSON.stringify({
    Name: "GameBuddy",
    Author: "GameBuddy contributors",
    UniqueID: uniqueId,
    Version: version,
    EntryDll: "GameBuddy.Stardew.dll",
  });
  await writeFile(join(directory, "manifest.json"), manifest);
  digests["manifest.json"] = sha256(manifest);
  return Object.freeze({ root: directory, entries: MOD_ENTRIES, digests: Object.freeze(digests), uniqueId, version });
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeGameRoot(prefix: string, withSmapi = true, withMods = true): Promise<string> {
  const root = await temporaryDirectory(prefix);
  await writeFile(join(root, "Stardew Valley.exe"), "game");
  if (withSmapi) await writeFile(join(root, "StardewModdingAPI.exe"), "smapi");
  if (withMods) await mkdir(join(root, "Mods"));
  return root;
}

async function installedManifestVersion(gameRoot: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(join(gameRoot, "Mods", "GameBuddy", "manifest.json"), "utf8")) as {
      Version?: unknown;
    };
    return typeof manifest.Version === "string" ? manifest.Version : undefined;
  } catch {
    return undefined;
  }
}

test("a first install copies the package and is not a link", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-install-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-install-package-");
  try {
    const result = await deployStardewCompanionMod({
      installRoot: gameRoot,
      package: await writePackage(packageRoot, "0.1.0"),
    });
    assert.deepEqual(result, { kind: "installed", version: "0.1.0" });
    assert.equal(await installedManifestVersion(gameRoot), "0.1.0");
    for (const entry of MOD_ENTRIES) {
      const state = await lstat(join(gameRoot, "Mods", "GameBuddy", entry));
      assert.equal(state.isFile(), true);
      assert.equal(state.isSymbolicLink(), false);
    }
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("re-deploying the same version and the same bytes writes nothing", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-update-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-update-package-");
  try {
    const mod = await writePackage(packageRoot, "0.1.0");
    assert.deepEqual(await deployStardewCompanionMod({ installRoot: gameRoot, package: mod }), {
      kind: "installed",
      version: "0.1.0",
    });
    const installedDll = join(gameRoot, "Mods", "GameBuddy", "GameBuddy.Stardew.dll");
    const installedAt = (await stat(installedDll)).mtimeMs;
    const result = await deployStardewCompanionMod({ installRoot: gameRoot, package: mod });
    assert.deepEqual(result, { kind: "current", version: "0.1.0" });
    assert.equal(
      (await stat(installedDll)).mtimeMs,
      installedAt,
      "an installed directory that already carries the shipped version and bytes must not be touched",
    );
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("the same version with different bytes is rewritten from the shipped package", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-repair-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-repair-package-");
  try {
    const mod = await writePackage(packageRoot, "0.1.0");
    await deployStardewCompanionMod({ installRoot: gameRoot, package: mod });
    const installedDll = join(gameRoot, "Mods", "GameBuddy", "GameBuddy.Stardew.dll");
    // The manifest still reads as our version; the bytes are not ours.
    await writeFile(installedDll, "replaced-by-something-else");
    const result = await deployStardewCompanionMod({ installRoot: gameRoot, package: mod });
    assert.deepEqual(result, { kind: "updated", installedVersion: "0.1.0", version: "0.1.0" });
    assert.equal(await readFile(installedDll, "utf8"), "GameBuddy.Stardew.dll:0.1.0");
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("a different installed version is never replaced without consent", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-consent-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-consent-package-");
  try {
    await deployStardewCompanionMod({ installRoot: gameRoot, package: await writePackage(packageRoot, "0.1.0") });
    const newer = await writePackage(packageRoot, "0.2.0");
    const refused = await deployStardewCompanionMod({ installRoot: gameRoot, package: newer });
    assert.equal(isFailure(refused, "existing_mod_version_requires_consent"), true);
    assert.equal(await installedManifestVersion(gameRoot), "0.1.0");
    const consented = await deployStardewCompanionMod({
      installRoot: gameRoot,
      package: newer,
      allowReplaceDifferentVersion: true,
    });
    assert.deepEqual(consented, { kind: "updated", installedVersion: "0.1.0", version: "0.2.0" });
    assert.equal(await installedManifestVersion(gameRoot), "0.2.0");
    assert.deepEqual(await readdir(join(gameRoot, "Mods")), ["GameBuddy"]);
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("another author's Mod directory is never touched", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-foreign-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-foreign-package-");
  try {
    await mkdir(join(gameRoot, "Mods", "GameBuddy"), { recursive: true });
    await writeFile(
      join(gameRoot, "Mods", "GameBuddy", "manifest.json"),
      JSON.stringify({ UniqueID: "someone.else.Mod", Version: "9.9.9" }),
    );
    const result = await deployStardewCompanionMod({
      installRoot: gameRoot,
      package: await writePackage(packageRoot, "0.1.0"),
    });
    assert.equal(isFailure(result, "foreign_mod_present"), true);
    assert.equal(await installedManifestVersion(gameRoot), "9.9.9");
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("a Mod directory that cannot be read as our manifest is refused", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const gameRoot = await writeGameRoot("gamebuddy-mod-unreadable-root-");
  const packageRoot = await temporaryDirectory("gamebuddy-mod-unreadable-package-");
  try {
    await mkdir(join(gameRoot, "Mods", "GameBuddy"), { recursive: true });
    await writeFile(join(gameRoot, "Mods", "GameBuddy", "manifest.json"), "{not json");
    const result = await deployStardewCompanionMod({
      installRoot: gameRoot,
      package: await writePackage(packageRoot, "0.1.0"),
    });
    assert.equal(isFailure(result, "installed_mod_manifest_unreadable"), true);
  } finally {
    await rm(gameRoot, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

test("an absent game or loader is named, while a folder that merely lacks Mods is created", async (t) => {
  if (process.platform !== "win32") {
    t.skip(
      "not measured on a POSIX host: every Mod path here is built with path.win32 and the target must be a canonical drive-rooted Windows directory, so a POSIX temporary root is refused as game_installation_not_found before any write; CI's windows-latest `pnpm test` job is where it runs.",
    );
    return;
  }
  const packageRoot = await temporaryDirectory("gamebuddy-mod-precondition-package-");
  const noSmapi = await writeGameRoot("gamebuddy-mod-no-smapi-", false, true);
  const noMods = await writeGameRoot("gamebuddy-mod-no-mods-", true, false);
  const missing = join(await realpath(tmpdir()), "gamebuddy-mod-never-created");
  const notAGame = await temporaryDirectory("gamebuddy-mod-not-a-game-");
  try {
    const mod = await writePackage(packageRoot, "0.1.0");
    assert.equal(
      isFailure(await deployStardewCompanionMod({ installRoot: noSmapi, package: mod }), "smapi_not_installed"),
      true,
    );
    // A loader without a `Mods` folder is a loader that has not run yet: the folder is created and the Mod lands.
    const created = await deployStardewCompanionMod({ installRoot: noMods, package: mod });
    assert.equal(created.kind, "installed");
    assert.equal((await lstat(join(noMods, "Mods", "GameBuddy", "manifest.json"))).isFile(), true);
    // And a second deployment is `current`: the created folder is a normal installation from then on.
    assert.equal((await deployStardewCompanionMod({ installRoot: noMods, package: mod })).kind, "current");
    assert.equal(
      isFailure(await deployStardewCompanionMod({ installRoot: missing, package: mod }), "game_installation_not_found"),
      true,
    );
    assert.equal(
      isFailure(
        await deployStardewCompanionMod({ installRoot: notAGame, package: mod }),
        "game_installation_not_found",
      ),
      true,
    );
    assert.equal(
      isFailure(
        await deployStardewCompanionMod({ installRoot: "relative\\Stardew Valley", package: mod }),
        "game_installation_not_found",
      ),
      true,
    );
  } finally {
    await rm(noSmapi, { recursive: true, force: true });
    await rm(noMods, { recursive: true, force: true });
    await rm(notAGame, { recursive: true, force: true });
    await rm(packageRoot, { recursive: true, force: true });
  }
});

const execFileAsync = promisify(execFile);
const PRODUCTION_SOURCE_EXCLUSIONS = [
  ".test.ts",
  ".test-support.ts",
  ".test-fixtures.ts",
  "fixture-worker.ts",
] as const;

function isProductionHostSource(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized.endsWith(".ts") &&
    !normalized.includes("test-fixtures/") &&
    !PRODUCTION_SOURCE_EXCLUSIONS.some((suffix) => normalized.endsWith(suffix))
  );
}

async function collectFiles(
  directory: string,
  out: string[],
  accept: (relativePath: string) => boolean,
): Promise<void> {
  if (!directory) return;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "test-fixtures") await collectFiles(path, out, accept);
    } else if (entry.isFile() && accept(relative(directory, path).replaceAll("\\", "/"))) out.push(path);
  }
}

function referencesIdentifier(sourceFile: ts.SourceFile, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

test("the public barrel does not expose the raw Mod directory writer", () => {
  assert.equal("deployStardewCompanionMod" in publicBarrel, false);
});

test("only desktop-entry-mod-deployment is a production caller of the raw Mod writer", async () => {
  const repositoryRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
  const sourceRoot = resolve(repositoryRoot, "host", "src");
  const sourcePaths: string[] = [];
  await collectFiles(sourceRoot, sourcePaths, (path) => path.endsWith(".ts") && isProductionHostSource(path));
  for (const rootName of ["tools", "gates"]) {
    await collectFiles(
      resolve(repositoryRoot, rootName),
      sourcePaths,
      (path) => /\.(?:mjs|js|cjs)$/u.test(path) && !path.includes(".test."),
    );
  }
  const referencing: string[] = [];
  for (const path of sourcePaths) {
    const text = await readFile(path, "utf8");
    if (!text.includes("deployStardewCompanionMod")) continue;
    const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    if (referencesIdentifier(sourceFile, "deployStardewCompanionMod"))
      referencing.push(relative(repositoryRoot, path).replaceAll("\\", "/"));
  }
  assert.deepEqual(
    referencing.filter((path) => path !== "host/src/stardew-game-install/deployment.ts"),
    ["host/src/stardew-game-install/desktop-entry-mod-deployment.ts"],
    "the raw Mod directory writer must be reached only through desktop-entry-mod-deployment",
  );
});

test("the shared package writer re-verifies digests and writes manifest last", async (t) => {
  if (process.platform !== "win32") {
    t.skip("not measured on a POSIX host: package paths are built with path.win32");
    return;
  }
  const root = await temporaryDirectory("gamebuddy-mod-writer-root-");
  const packageRoot = join(root, "package");
  const targetRoot = join(root, "written");
  await mkdir(packageRoot, { recursive: true });
  const entries = ["manifest.json", "GameBuddy.Stardew.dll"] as const;
  const bytes: Record<string, string> = {
    "manifest.json": JSON.stringify({ UniqueID: UNIQUE_ID, Version: "0.1.0" }),
    "GameBuddy.Stardew.dll": "writer-bytes",
  };
  for (const entry of entries) await writeFile(join(packageRoot, entry), bytes[entry]!);
  const digests = {
    "manifest.json": sha256(bytes["manifest.json"]!),
    "GameBuddy.Stardew.dll": sha256(bytes["GameBuddy.Stardew.dll"]!),
  };
  try {
    const valid = Object.freeze({
      root: packageRoot,
      entries: Object.freeze([...entries]),
      digests: Object.freeze(digests),
      uniqueId: UNIQUE_ID,
      version: "0.1.0",
    });
    assert.equal(await writeStardewCompanionModPackage(valid, targetRoot), undefined);
    for (const entry of entries) assert.equal(await readFile(join(targetRoot, entry), "utf8"), bytes[entry]);
    assert.deepEqual((await readdir(targetRoot)).sort(), [...entries].sort());

    const mismatchedRoot = join(root, "mismatched");
    const mismatched = Object.freeze({
      root: packageRoot,
      entries: Object.freeze([...entries]),
      digests: Object.freeze({
        ...digests,
        "manifest.json": sha256("not-the-manifest"),
      }),
      uniqueId: UNIQUE_ID,
      version: "0.1.0",
    });
    assert.equal(await writeStardewCompanionModPackage(mismatched, mismatchedRoot), "mod_deployment_incomplete");
    assert.deepEqual(await readdir(mismatchedRoot), ["GameBuddy.Stardew.dll"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function deployWithRenameFault(
  mode: "staging_write_failure" | "swap_second_rename_failure",
  installRoot: string,
  mod: StardewCompanionModPackage,
): Promise<StardewCompanionModDeploymentResult> {
  const deploymentUrl = new URL("./deployment.js", import.meta.url).href;
  const script = `
    import { mock } from "node:test";
    const [deploymentUrl, installRoot, packageJson, mode] = process.argv.slice(1);
    const filesystem = await import("node:fs/promises");
    const realRename = filesystem.rename;
    let stagingEntryRenames = 0;
    await mock.module("node:fs/promises", {
      namedExports: {
        ...filesystem,
        rename: async (from, to) => {
          const fromText = String(from);
          const toText = String(to);
          if (mode === "staging_write_failure" && toText.includes(".staging")) {
            stagingEntryRenames += 1;
            if (stagingEntryRenames === 2) throw new Error("synthetic_staging_write_failure");
          }
          if (
            mode === "swap_second_rename_failure" &&
            fromText.includes(".staging") &&
            !toText.includes(".staging")
          )
            throw new Error("synthetic_swap_failure");
          return await realRename(from, to);
        },
      },
    });
    const { deployStardewCompanionMod } = await import(deploymentUrl);
    const result = await deployStardewCompanionMod({
      installRoot,
      package: JSON.parse(packageJson),
      allowReplaceDifferentVersion: true,
    });
    process.stdout.write(JSON.stringify(result));
  `;
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--input-type=module",
      "--eval",
      script,
      deploymentUrl,
      installRoot,
      JSON.stringify(mod),
      mode,
    ],
    { windowsHide: true },
  );
  return JSON.parse(stdout) as StardewCompanionModDeploymentResult;
}

for (const mode of ["staging_write_failure", "swap_second_rename_failure"] as const) {
  test(`a ${mode} leaves the installed Mod on one complete version`, async (t) => {
    if (process.platform !== "win32") {
      t.skip("not measured on a POSIX host: package paths are built with path.win32");
      return;
    }
    const gameRoot = await writeGameRoot(`gamebuddy-mod-${mode}-root-`);
    const packageRoot = await temporaryDirectory(`gamebuddy-mod-${mode}-package-`);
    try {
      const oldMod = await writePackage(packageRoot, "0.1.0");
      assert.equal((await deployStardewCompanionMod({ installRoot: gameRoot, package: oldMod })).kind, "installed");
      const oldBytes: Record<string, string> = {};
      for (const entry of MOD_ENTRIES.slice(0, 3)) {
        oldBytes[entry] = await readFile(join(gameRoot, "Mods", "GameBuddy", entry), "utf8");
      }
      const oldManifest = await readFile(join(gameRoot, "Mods", "GameBuddy", "manifest.json"), "utf8");
      const newMod = await writePackage(packageRoot, "0.2.0");
      const result = await deployWithRenameFault(mode, gameRoot, newMod);
      assert.equal(isFailure(result, "mod_deployment_incomplete"), true);
      assert.equal(await installedManifestVersion(gameRoot), "0.1.0");
      assert.equal(await readFile(join(gameRoot, "Mods", "GameBuddy", "manifest.json"), "utf8"), oldManifest);
      for (const entry of MOD_ENTRIES.slice(0, 3)) {
        assert.equal(await readFile(join(gameRoot, "Mods", "GameBuddy", entry), "utf8"), oldBytes[entry]);
      }
      assert.deepEqual(await readdir(join(gameRoot, "Mods")), ["GameBuddy"]);
    } finally {
      await rm(gameRoot, { recursive: true, force: true });
      await rm(packageRoot, { recursive: true, force: true });
    }
  });
}
