// Every native helper pair the pin copies into a stage is verified by the builder that will CONSUME it.
// `required` decides whether an ABSENT pair fails the pin; it never decides whether a PRESENT one is
// checked.
//
// Measured 2026-11-22 (`D:\gb-lanes\deathproof-y`, commit 776f169f): the main checkout's helper pair
// held a manifest naming sha256 `b10eddbf…` beside an exe hashing `5d2cb694…` - the residue of two
// publishes into one shared root. The pin must verify a present pair with its own builder and name the
// refusal before the build phase pays for typecheck and the Mod build.
//
// This drives the real `pin.ps1` against a throwaway repository whose helper pair is poisoned exactly
// that way. The verdict comes from the builder module the pin is told to consult, copied into the
// fixture from the real tree: the acceptance rule stays in one place, and this test only supplies the
// repository the pin reads.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canonicalTestRoot, removeTestRoot } from "../../../lib/canonical-test-root.mjs";

const PIN_SCRIPT = fileURLToPath(new URL("./pin.ps1", import.meta.url));
const NON_WINDOWS = process.platform !== "win32" ? "pin.ps1 is a Windows PowerShell script" : false;
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const NATIVE_HELPER_BUILDER = join(REPO_ROOT, "host", "scripts", "build-windows-native-helper-rs.mjs");

/** A file the pin's materialization steps look for, committed so the worktree checks it out. */
function seedFile(path, body = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, "utf8");
}

/** The paths `pin.ps1` §1-§4b touches, as placeholders: the pair under test is §4c's. */
function seedMaterialization(repo) {
  seedFile(join(repo, "node_modules", ".gitkeep"));
  seedFile(join(repo, "host", "node_modules", "typescript", "lib", "tsc.js"));
  seedFile(join(repo, "dialogue-web", "node_modules", "vite", "bin", "vite.js"));
  for (const sibling of ["rolldown", "postcss", "esbuild", "picomatch", "tinyglobby", "jiti", "lightningcss", "yaml"])
    seedFile(join(repo, "node_modules", ".pnpm", "node_modules", sibling, ".gitkeep"));
  seedFile(join(repo, "vendor", "magic-context", "packages", "cli", ".gitkeep"));
  seedFile(join(repo, "vendor", "magic-context", "packages", "dashboard", ".gitkeep"));
}

/**
 * The builder module the pin will hand to `probes/verified-helper-pair.mjs`, copied from the real tree so
 * the acceptance rule is the product's, plus the poisoned pair it must refuse: a manifest naming one
 * helper beside another helper's bytes, which is what two publishes into one shared root leave behind.
 */
function seedPoisonedReclaimerPair(repo) {
  const scripts = join(repo, "host", "scripts", "build-windows-native-helper-rs.mjs");
  mkdirSync(dirname(scripts), { recursive: true });
  copyFileSync(NATIVE_HELPER_BUILDER, scripts);
  const pair = join(repo, "host", "native-rs", "gamebuddy-win-helper", ".dist", "win-x64");
  seedFile(join(pair, "gamebuddy-win-helper.exe"), "the helper some other publish wrote\n");
  seedFile(join(pair, "gamebuddy-win-helper.pdb"), "a publish residue a single-file publish never writes\n");
  seedFile(
    join(pair, "windows-native-helper.manifest.json"),
    '{"schemaVersion":"gamebuddy-win-helper-manifest/v1","schema":"gamebuddy-win-helper/v1","helperFileName":"gamebuddy-win-helper.exe","version":"0.1.0","target":"x86_64-pc-windows-msvc","crtStatic":true,"sizeBytes":1,"sha256":"b10eddbfb18436d1a7fb6bb95ff0a078a4d7dbf801ff91026e2d0b7264e7a1c9","commands":["version"]}\n',
  );
}

function runPin({ repo, stageRoot, worktree, logPath }) {
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        PIN_SCRIPT,
        "-Repo",
        repo,
        "-Worktree",
        worktree,
        "-StageRoot",
        stageRoot,
        "-Commit",
        "HEAD",
        "-Log",
        logPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("close", (code) => resolve({ code, output }));
  });
}

test(
  "a poisoned helper pair in the main checkout refuses the pin by name instead of being copied",
  {
    skip: NON_WINDOWS,
    timeout: 180_000,
  },
  async () => {
    const root = canonicalTestRoot("gb-pin-helper-pair-");
    const repo = join(root, "repo");
    const stageRoot = join(root, "shots.stage");
    const worktree = join(stageRoot, "worktree");
    const logPath = join(root, "pin.log");

    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init", "-q", repo], { windowsHide: true });
    execFileSync("git", ["-C", repo, "config", "core.autocrlf", "false"], { windowsHide: true });
    seedMaterialization(repo);
    seedPoisonedReclaimerPair(repo);
    execFileSync("git", ["-C", repo, "add", "-A", "--force"], { windowsHide: true });
    execFileSync(
      "git",
      ["-C", repo, "-c", "user.email=pin@test", "-c", "user.name=pin", "commit", "-q", "-m", "seed"],
      {
        windowsHide: true,
      },
    );

    try {
      const result = await runPin({ repo, stageRoot, worktree, logPath });
      const log = readFileSync(logPath, "utf8");

      // The defect this test exists for: the copy is handed on without asking the builder.
      assert.match(
        log,
        /native-rs\\gamebuddy-win-helper \.dist copied; win-x64 entries=\[/u,
        `the pin must have reached its helper-pair copy step; exit=${result.code}; it said:\n${log.slice(-2000)}\noutput:\n${result.output.slice(-2000)}`,
      );
      assert.match(
        log,
        /windows_native_helper_pair_invalid:/u,
        `a pair its builder refuses must be named before the build phase pays for it; the pin said:\n${log.slice(-2000)}`,
      );
      assert.match(log, /DONE-PIN-FAIL \(a native helper pair did not survive the copy\)/u);
      assert.equal(
        result.code,
        1,
        `the pin must refuse a pair its builder rejects; it said:\n${result.output.slice(-1500)}`,
      );

      // The refusal must arrive at the copy, not 137 s into a build: nothing downstream may have run.
      assert.doesNotMatch(log, /DONE-PIN$/mu, "the pin ended as a success with a helper its builder refuses");
      assert.doesNotMatch(log, /=== 5\. CONTAINMENT CHECK ===/u, "the pin went on past the copy it refuses");
    } finally {
      spawnSync("git", ["-C", repo, "worktree", "prune"], { windowsHide: true });
      removeTestRoot(root);
    }
  },
);
