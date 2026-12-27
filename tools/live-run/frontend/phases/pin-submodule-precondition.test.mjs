// A bare worktree does not populate git submodules, and the pin must say so instead of letting an empty
// directory become a module error four steps later.
//
// Measured 2026-11-25 (round32 attempt 1, `D:\gb-runs\round32-out`, kit run FROM a bare worktree):
// `git worktree add --detach` left `vendor/magic-context` empty, `pin.ps1` §2 faithfully
// junctioned that empty directory into the stage worktree, and the first symptom was
//   code: 'ERR_MODULE_NOT_FOUND',
//   url: 'file:///D:/gb-runs/round32-out.stage/worktree/vendor/magic-context/packages/pi-plugin/dist/index.js'
// at generation-build step 4 - after the host typecheck, the Mod build and the reclaimer had all been
// paid for. Two live rounds were spent on it. The pin's §2/§2b now supply the submodule and compile the
// workspace voice packages from the pinned source, and these tests drive the real `pin.ps1` to prove it:
// an empty submodule is NAMED before any build, the supply at the recorded commit then succeeds end to
// end, and a submodule at a commit the pin does not record is refused with both commits named.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalTestRoot, removeTestRoot } from "../../../lib/canonical-test-root.mjs";

const PIN_SCRIPT = fileURLToPath(new URL("./pin.ps1", import.meta.url));
const NON_WINDOWS = process.platform !== "win32" ? "pin.ps1 and its junctions are Windows-only" : false;
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const HOST_TYPESCRIPT = join(REPO_ROOT, "host", "node_modules", "typescript");
const HOST_NODE_TYPES = join(REPO_ROOT, "host", "node_modules", "@types", "node");
const DOTNET_SDK_LOCK = join(REPO_ROOT, "host", "scripts", "dotnet-sdk-lock.mjs");
const WINDOWS_NATIVE_DOTNET = join(REPO_ROOT, "host", "scripts", "windows-native-dotnet.mjs");

/** The two native helpers §4c copies, each with the builder the pin hands to `verified-helper-pair.mjs`. */
const HELPERS = [
  { name: "windows-stale-lock-reclaimer", module: "build-windows-stale-lock-reclaimer.mjs" },
  { name: "windows-stardew-folder-picker", module: "build-windows-stardew-folder-picker.mjs" },
];

function seedFile(path, body = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, "utf8");
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { windowsHide: true, encoding: "utf8" }).trim();
}

function commitAll(repo, message) {
  git(repo, ["add", "-A", "--force"]);
  execFileSync("git", ["-C", repo, "-c", "user.email=pin@test", "-c", "user.name=pin", "commit", "-q", "-m", message], {
    windowsHide: true,
  });
  return git(repo, ["rev-parse", "HEAD"]);
}

/** A tiny repository standing in for one submodule origin, with one commit per version handed out. */
function seedSubmoduleOrigin(path, files) {
  mkdirSync(path, { recursive: true });
  git(path, ["init", "-q"]);
  for (const [relative, body] of Object.entries(files)) seedFile(join(path, relative), body);
  return commitAll(path, "origin");
}

/**
 * The pinned repository: everything `pin.ps1` §1-§4d reads from the main checkout, as placeholders, plus
 * the magic-context submodule as a real gitlink whose origin is a local path, and the two voice workspace
 * packages in their pinned source locations.
 *
 * `protocol.file.allow=always` is set in the fixture's config because a local-path submodule origin is
 * otherwise refused by this git; the live pin clones the real ssh urls.
 */
async function seedPinnedRepo(root) {
  const repo = join(root, "repo");
  const magicContextOrigin = join(root, "origin", "magic-context");
  seedSubmoduleOrigin(magicContextOrigin, {
    "packages/pi-plugin/package.json": '{"name":"@cortexkit/pi-magic-context","type":"module"}\n',
    "packages/pi-plugin/src/index.ts": 'export const plugin = "magic-context";\n',
  });

  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "core.autocrlf", "false"]);

  // The two voice workspace packages, compiled by pin §2b protocol-first.
  seedFile(
    join(repo, "packages", "voice-protocol", "package.json"),
    '{"name":"@gamebuddy/voice-protocol","private":true,"type":"module"}\n',
  );
  seedFile(
    join(repo, "packages", "voice-protocol", "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { target: "ES2024", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmitOnError: true, declaration: true, outDir: "dist", rootDir: "src", skipLibCheck: true }, include: ["src/**/*.ts"] }, null, 2)}\n`,
  );
  seedFile(join(repo, "packages", "voice-protocol", "src", "index.ts"), 'export const protocol = "v1";\n');
  seedFile(
    join(repo, "packages", "voice", "package.json"),
    '{"name":"@gamebuddy/voice","private":true,"type":"module"}\n',
  );
  seedFile(
    join(repo, "packages", "voice", "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { target: "ES2024", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmitOnError: true, outDir: "dist", rootDir: "src", skipLibCheck: true }, include: ["src/**/*.ts"] }, null, 2)}\n`,
  );
  seedFile(join(repo, "packages", "voice", "src", "main.ts"), 'export const main = "gateway";\n');

  // §1, §3, §4, §4b: the placeholders the pin junctions or copies.
  seedFile(join(repo, "node_modules", ".gitkeep"));
  seedFile(join(repo, "host", "node_modules", "typescript", "lib", "tsc.js"));
  seedFile(join(repo, "dialogue-web", "node_modules", "vite", "bin", "vite.js"));
  for (const sibling of ["rolldown", "postcss", "esbuild", "picomatch", "tinyglobby", "jiti", "lightningcss", "yaml"])
    seedFile(join(repo, "node_modules", ".pnpm", "node_modules", sibling, ".gitkeep"));

  // §4d: the launcher exports the pin refuses a commit without.
  seedFile(
    join(repo, "tools", "desktop-composition-launch.mjs"),
    `${[
      "launchDesktopCompositionGateChild",
      "desktopCompositionMutableRootPaths",
      "measureDesktopCompositionRunRoots",
      "assertDesktopCompositionRunRoots",
      "readDesktopCompositionRuntimeRoot",
      "readProductionPointer",
    ]
      .map((name) => `export function ${name}() {}`)
      .join("\n")}\n`,
  );

  // §4c: both helpers, each beside the pair ITS OWN builder accepts (`canonicalManifest`), so the
  // acceptance rule is never re-spelled here.
  seedFile(join(repo, "host", "scripts", "dotnet-sdk-lock.mjs"), readFileSync(DOTNET_SDK_LOCK, "utf8"));
  seedFile(join(repo, "host", "scripts", "windows-native-dotnet.mjs"), readFileSync(WINDOWS_NATIVE_DOTNET, "utf8"));
  for (const helper of HELPERS) {
    const builderPath = join(repo, "host", "scripts", helper.module);
    seedFile(builderPath, readFileSync(join(REPO_ROOT, "host", "scripts", helper.module), "utf8"));
    const builder = await import(pathToFileURL(builderPath).href);
    const binary = `the ${helper.name} this fixture published\n`;
    const pairRoot = join(repo, "host", "native", helper.name, ".dist", "win-x64");
    seedFile(join(pairRoot, builder.helperFileName), binary);
    seedFile(
      join(pairRoot, builder.manifestFileName),
      builder.canonicalManifest(createHash("sha256").update(binary).digest("hex")),
    );
  }

  git(repo, ["config", "protocol.file.allow", "always"]);
  git(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", magicContextOrigin, "vendor/magic-context"]);
  const pinnedSha = commitAll(repo, "pin");
  const recordedMagicContextPin = git(repo, ["rev-parse", `${pinnedSha}:vendor/magic-context`]);

  // A commit the pin does NOT record, fetched into the checkout's submodule clone so test 2 can leave
  // that checkout drifted forward while the gitlink still records the pinned commit.
  seedFile(join(magicContextOrigin, "packages/pi-plugin/src/index.ts"), 'export const plugin = "magic-context-2";\n');
  const magicContextSecond = commitAll(magicContextOrigin, "second");
  git(join(repo, "vendor", "magic-context"), ["fetch", "-q", "origin"]);

  // The candidate artifacts §2b consumes, in the checkout that holds the workspace packages: tsc and
  // node types from the repository's real install (so the fixture's compiles are real), and the
  // gitignored build output a `bun` run would have left behind.
  mkdirSync(join(repo, "packages", "voice", "node_modules"), { recursive: true });
  symlinkSync(HOST_TYPESCRIPT, join(repo, "packages", "voice", "node_modules", "typescript"), "junction");
  mkdirSync(join(repo, "packages", "voice", "node_modules", "@types"), { recursive: true });
  symlinkSync(HOST_NODE_TYPES, join(repo, "packages", "voice", "node_modules", "@types", "node"), "junction");
  seedFile(
    join(repo, "vendor", "magic-context", "packages", "pi-plugin", "dist", "index.js"),
    'export const plugin = "magic-context";\n',
  );

  return {
    repo,
    magicContextOrigin,
    magicContextPin: recordedMagicContextPin,
    magicContextSecond,
    stageRoot: join(root, "shots.stage"),
    worktree: join(root, "shots.stage", "worktree"),
    logPath: join(root, "pin.log"),
  };
}

function runPin(fixture) {
  // `GIT_ALLOW_PROTOCOL=file` is what lets the fixture's local-path submodule origins stand in for the
  // product's ssh urls: this git refuses the `file` transport by default, and the pin must not need to
  // know that. The live pin clones `git@github.com:...` and needs no such allowance.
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
        fixture.repo,
        "-Worktree",
        fixture.worktree,
        "-StageRoot",
        fixture.stageRoot,
        "-Commit",
        "HEAD",
        "-Log",
        fixture.logPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, GIT_ALLOW_PROTOCOL: "file" } },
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
  "an empty submodule is named before any build, and the supply at the recorded commit then succeeds",
  {
    skip: NON_WINDOWS,
    timeout: 300_000,
  },
  async () => {
    const root = canonicalTestRoot("gb-pin-submodule-");
    let fixture;
    try {
      fixture = await seedPinnedRepo(root);
      // The origin is away, so the supply cannot succeed: the state a machine with an unreachable
      // submodule url is in. It must be named at §2, not surface later as a module error.
      const hidden = `${fixture.magicContextOrigin}.away`;
      renameSync(fixture.magicContextOrigin, hidden);

      const refused = await runPin(fixture);
      const refusedLog = readFileSync(fixture.logPath, "utf8");

      assert.match(
        refusedLog,
        new RegExp(`submodule_empty: vendor/magic-context \\(the pin records ${fixture.magicContextPin}`, "u"),
        `the empty checkout must be named at the step that meets it; the pin said:\n${refusedLog.slice(-3000)}`,
      );
      assert.match(refusedLog, /submodule_supply_failed: vendor\/magic-context/u);
      assert.match(refusedLog, /DONE-PIN-FAIL \(a submodule the pin needs is not in the worktree\)/u);
      assert.equal(refused.code, 1, `the pin must refuse; it said:\n${refused.output.slice(-2000)}`);

      // The whole point: nothing downstream was paid for. Before this the first sign came at build
      // step 4, after the host typecheck, the Mod build and the reclaimer.
      for (const marker of [
        "=== 3. host/node_modules",
        "=== 4. dialogue-web/node_modules",
        "=== 4c. native helper pairs",
        "=== 5. CONTAINMENT CHECK ===",
      ]) {
        assert.ok(!refusedLog.includes(marker), `the pin ran past the empty submodule into "${marker}"`);
      }
      assert.doesNotMatch(refusedLog, /DONE-PIN$/mu, "the pin ended as a success with an empty submodule");

      // Recovery: the origin is back and the same --out succeeds. The stage still holds the failed run's
      // worktree, so this also exercises §1's re-create next to the new supply.
      renameSync(hidden, fixture.magicContextOrigin);
      const supplied = await runPin(fixture);
      const suppliedLog = readFileSync(fixture.logPath, "utf8");

      assert.equal(
        supplied.code,
        0,
        `the pin must succeed once the submodule can be supplied; it said:\n${supplied.output.slice(-3000)}`,
      );
      assert.doesNotMatch(
        suppliedLog,
        /submodule_supply_failed:/u,
        "a submodule the pin supplied was reported as failed",
      );
      assert.match(
        suppliedLog,
        new RegExp(`submodule_supplied: vendor/magic-context ${fixture.magicContextPin} \\(\\d+ files\\)`, "u"),
        `a supplied submodule must name its path, its commit and how much it supplied:\n${suppliedLog.slice(-3000)}`,
      );
      // §2b: the workspace voice packages compiled from the pinned tree, and the vendored dist supplied by proof.
      assert.match(
        suppliedLog,
        /voice_dist_compiled: voice-protocol exit=0 entry=packages\\voice-protocol\\dist\\index\.js/u,
      );
      assert.match(suppliedLog, /voice_dist_compiled: voice-gateway exit=0 entry=packages\\voice\\dist\\main\.js/u);
      assert.match(
        suppliedLog,
        new RegExp(
          `magic_context_dist_supplied: .*source_sha=${fixture.magicContextPin} pin=${fixture.magicContextPin} source_clean=yes \\(\\d+ files\\)`,
          "u",
        ),
        `the copied build output must carry the proof it was copied from:\n${suppliedLog.slice(-3000)}`,
      );
      assert.match(suppliedLog, /DONE-PIN$/mu);
      // The no-overlay proof still holds with a real submodule checkout, its build output and compiled
      // workspace packages in place.
      assert.match(suppliedLog, /worktree diff vs HEAD = \[\]/u);
    } finally {
      if (fixture)
        execFileSync("git", ["-C", fixture.repo, "worktree", "prune"], { windowsHide: true, stdio: "ignore" });
      removeTestRoot(root);
    }
  },
);

test(
  "a submodule at a commit the pin does not record is refused with both commits named",
  {
    skip: NON_WINDOWS,
    timeout: 300_000,
  },
  async () => {
    const root = canonicalTestRoot("gb-pin-submodule-sha-");
    let fixture;
    try {
      fixture = await seedPinnedRepo(root);
      // The candidate checkout's magic-context drifts forward: the gitlink still records the pinned commit
      // while the build output beside it was produced by a later one. Consuming that output is exactly
      // the unprovable supply this step exists to refuse.
      git(join(fixture.repo, "vendor", "magic-context"), ["checkout", "-q", fixture.magicContextSecond]);
      assert.equal(
        git(join(fixture.repo, "vendor", "magic-context"), ["rev-parse", "HEAD"]),
        fixture.magicContextSecond,
      );

      const result = await runPin(fixture);
      const log = readFileSync(fixture.logPath, "utf8");

      assert.match(
        log,
        new RegExp(
          `submodule_mismatch: .*vendor\\\\magic-context pin=${fixture.magicContextPin} checkout=${fixture.magicContextSecond}`,
          "u",
        ),
        `the drift must name both commits; the pin said:\n${log.slice(-3000)}`,
      );
      assert.match(log, /magic_context_dist_unavailable: .*examined \d+ checkout\(s\)/u);
      assert.equal(result.code, 1, `the pin must refuse; it said:\n${result.output.slice(-2000)}`);
      assert.match(log, /DONE-PIN-FAIL \(a submodule build output the pin needs is not on this machine\)/u);
      assert.ok(!log.includes("=== 3. host/node_modules"), "the pin ran past the unproven install into §3");
      assert.doesNotMatch(log, /DONE-PIN$/mu);
    } finally {
      if (fixture)
        execFileSync("git", ["-C", fixture.repo, "worktree", "prune"], { windowsHide: true, stdio: "ignore" });
      removeTestRoot(root);
    }
  },
);

test(
  "a pin run FROM a bare worktree takes the install and the dist from the main worktree, by proof",
  {
    skip: NON_WINDOWS,
    timeout: 300_000,
  },
  async () => {
    const root = canonicalTestRoot("gb-pin-from-worktree-");
    let fixture;
    let lane;
    try {
      fixture = await seedPinnedRepo(root);
      const main = fixture.repo;
      // The round31/round32 recipe (`.tmp/lane-round31.md` §5): run the kit FROM a detached worktree at
      // the same commit. Its own `vendor/magic-context` is an EMPTY stub - that is what round32's
      // pin junctioned into the stage, and what killed its generation build on a missing module - so the
      // install and the dist can only come from the main worktree, and only through this step's proof.
      // (The recipe also junctions the three `node_modules` by hand; the fixture commits those as
      // placeholders, so here they are already in the worktree.)
      lane = join(root, "lane");
      git(main, ["worktree", "add", "--detach", lane, "HEAD"]);
      assert.deepEqual(
        readdirSync(join(lane, "vendor", "magic-context")),
        [],
        "the lane worktree must start with an empty submodule",
      );

      const result = await runPin({ ...fixture, repo: lane });
      const log = readFileSync(fixture.logPath, "utf8");

      assert.equal(
        result.code,
        0,
        `the pin must succeed from a bare worktree; it said:\n${result.output.slice(-3000)}`,
      );
      assert.match(
        log,
        new RegExp(`submodule_supplied: vendor/magic-context ${fixture.magicContextPin} \\(\\d+ files\\)`, "u"),
      );
      assert.match(log, /voice_dist_compiled: voice-protocol exit=0/u);
      assert.match(log, /voice_dist_compiled: voice-gateway exit=0/u);
      assert.match(
        log,
        new RegExp(
          `magic_context_dist_supplied: ${main.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&")}\\\\vendor\\\\magic-context`,
          "u",
        ),
      );
      assert.match(log, /DONE-PIN$/mu);
    } finally {
      if (fixture) {
        if (lane)
          execFileSync("git", ["-C", fixture.repo, "worktree", "remove", "--force", lane], {
            windowsHide: true,
            stdio: "ignore",
          });
        execFileSync("git", ["-C", fixture.repo, "worktree", "prune"], { windowsHide: true, stdio: "ignore" });
      }
      removeTestRoot(root);
    }
  },
);
