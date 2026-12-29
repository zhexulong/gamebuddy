// red-proof: inject  removing containment from the game-free generic layer set -> `✖ reports exact generic-to-game and
//   Stardew raw-module violations` (gates/product/check-host-game-physical-seam.test.mjs)
// red-proof: history the tree before this rule's own unit, where
//   `host/src/containment/runtime/contract/game-runtime.ts` declared
//   `FarmhandBridgeConnectionNotAvailableError` -> `generic_runtime_names_game` naming that
//   file, its line and the identifier, token `farmhand` (re-run of the checker on that tree)
// red-proof: inject  `tsPreCompilationDeps: true` written into .dependency-cruiser.host-production.cjs ->
//   `✖ the module graph declares the type-only edges it cannot see` names the option and the
//   circular violations turning it on costs (gates/product/check-host-game-physical-seam.test.mjs)
// red-proof: inject  an `import type` from `../games/stardew/...` into a temp host/src/game-browser source ->
//   `game_browser_imports_game` naming the exact importer and target (gates/product/check-host-game-physical-seam.test.mjs)
// red-proof: inject  a host/src/game-browser identifier naming Stardew or a game proper noun ->
//   `game_browser_names_game_identity` naming the identifier and token (gates/product/check-host-game-physical-seam.test.mjs)
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { checkHostGamePhysicalSeam } from "./check-host-game-physical-seam.mjs";

async function withFixture(files, run) {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-game-seam-"));
  try {
    await Promise.all(
      Object.entries(files).map(async ([path, source]) => {
        const target = join(root, path);
        await mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
        await writeFile(target, source);
      }),
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const roots = {
  "host/src/bootstrap/entry.ts": "export { value } from '../games/stardew/value.js';\n",
  "host/src/containment/reverse.ts": "import '../games/stardew/value.js';\n",
  // composition is the composition root: ADR-0007 allows it to import one
  // selected game adapter, so this edge is legal and must not be reported.
  "host/src/composition/selected-adapter.ts": "export * from '../games/stardew/value.js';\n",
  "host/src/games/stardew/value.ts": "export const value = 1;\n",
};

test("passes the relocated production graph with no game-to-generic exemption", () => {
  const report = checkHostGamePhysicalSeam();
  assert.equal(report.verdict, "passed");
  assert.equal(report.violations.length, 0);
  assert.ok(report.gameBrowser.examined > 0, `examined ${report.gameBrowser.examined} game-browser source(s)`);
  assert.equal(report.gameBrowser.gameImports, 0);
  assert.equal(report.gameBrowser.exemptions.stale, 0);
  assert.equal(report.gameBrowser.exemptions.matched, report.gameBrowser.exemptions.total);
  assert.deepEqual(report.gameBrowser.namedIdentifiers, []);
});

test("a host/src holding no production module is blocked, never passed over zero files", async () => {
  await withFixture({ "host/src/app.test.ts": "export const value = 1;\n" }, (root) => {
    const report = checkHostGamePhysicalSeam({ root });
    assert.equal(report.verdict, "blocked");
    assert.match(report.blocked[0], /host_game_physical_seam_read_nothing: examined 0 production module/u);
  });
});

// The removed allowance must not silently come back. A game-layer import of the
// containment auth transport is blocked, including a type-only import.
test("blocks a game-layer import of the containment auth transport", async () => {
  await withFixture(
    {
      "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.internal.ts": [
        "import type { DesktopGuardianSession } from '../../../containment/auth/desktop-guardian-session.internal.js';",
        "export const owner = {} as unknown as DesktopGuardianSession;\n",
      ].join("\n"),
      "host/src/containment/auth/desktop-guardian-session.internal.ts":
        "export type DesktopGuardianSession = unknown;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations.length, 1);
      assert.equal(report.violations[0]?.kind, "game_imports_generic_layer");
    },
  );
});

test("allows Stardew installation registration mutation only from its player-launched owner", async () => {
  await withFixture(
    {
      "host/src/composition/stardew/player-launched-installation-owner.ts":
        "import { withStardewLifecycleInstallationRegistrationOwner } from '../../games/stardew/stardew-installation-registration.internal.js';\nexport const owner = withStardewLifecycleInstallationRegistrationOwner;\n",
      "host/src/games/stardew/stardew-installation-registration.internal.ts":
        "export function withStardewLifecycleInstallationRegistrationOwner() {}\n",
    },
    (root) => {
      assert.equal(checkHostGamePhysicalSeam({ root }).verdict, "passed");
    },
  );
});

test("allows read-only Stardew installation registration from the player-launched composition", async () => {
  await withFixture(
    {
      "host/src/composition/stardew/player-launched-game-presentation.ts":
        "import { readStardewInstallationRegistration } from '../../games/stardew/stardew-installation-registration.internal.js';\nexport const owner = readStardewInstallationRegistration;\n",
      "host/src/games/stardew/stardew-installation-registration.internal.ts":
        "export function readStardewInstallationRegistration() {}\nexport function withStardewLifecycleInstallationRegistrationOwner() {}\n",
    },
    (root) => assert.equal(checkHostGamePhysicalSeam({ root }).verdict, "passed"),
  );
});

test("rejects Stardew installation registration mutation outside its player-launched owner", async () => {
  await withFixture(
    {
      "host/src/games/stardew/lifecycle/other.ts":
        "import { withStardewLifecycleInstallationRegistrationOwner } from '../stardew-installation-registration.internal.js';\n",
      "host/src/games/stardew/stardew-installation-registration.internal.ts":
        "export function withStardewLifecycleInstallationRegistrationOwner() {}\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations[0].kind, "stardew_registration_import_not_owner");
    },
  );
});

test("rejects detectable aliases and re-exports of the Stardew registration mutation facade", async () => {
  await withFixture(
    {
      "host/src/games/stardew/lifecycle/alias.ts":
        "import { withStardewLifecycleInstallationRegistrationOwner as mutation } from '../stardew-installation-registration.internal.js';\n",
      "host/src/games/stardew/lifecycle/reexport.ts":
        "export { withStardewLifecycleInstallationRegistrationOwner as mutation } from '../stardew-installation-registration.internal.js';\n",
      "host/src/games/stardew/stardew-installation-registration.internal.ts":
        "export function withStardewLifecycleInstallationRegistrationOwner() {}\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations.filter(({ kind }) => kind === "stardew_registration_import_not_owner").length, 2);
    },
  );
});

test("rejects raw builtins and staging provenance from non-owner Stardew lifecycle siblings", async () => {
  await withFixture(
    {
      "host/src/games/stardew/lifecycle/other.ts":
        "import 'node:child_process';\nimport { createProductionStagingDependencies } from '../../../bootstrap/roots/stardew-private-mod-profile-staging.js';\n",
      "host/src/bootstrap/roots/stardew-private-mod-profile-staging.ts":
        "export function createProductionStagingDependencies() {}\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations.filter(({ kind }) => kind === "game_imports_desktop_raw_module").length, 1);
      assert.equal(report.violations.filter(({ kind }) => kind === "game_imports_generic_layer").length, 1);
    },
  );
});

test("rejects the approved provenance exception outside the Stardew lifecycle", async () => {
  await withFixture(
    {
      "host/src/games/game2/owner.ts":
        "import { createProductionStagingDependencies } from '../../bootstrap/roots/stardew-private-mod-profile-staging.js';\n",
      "host/src/bootstrap/roots/stardew-private-mod-profile-staging.ts":
        "export function createProductionStagingDependencies() {}\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations[0].kind, "game_imports_generic_layer");
    },
  );
});

test("reports exact generic-to-game and Stardew raw-module violations", async () => {
  await withFixture(
    {
      ...roots,
      "host/src/games/stardew/raw.ts": [
        "import '../../windows-bootstrap-guardian/index.js';",
        "import 'node:child_process';",
      ].join("\n"),
      "host/src/windows-bootstrap-guardian/index.ts": "export const raw = true;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations.map(({ kind, importer, specifier, line, detail }) => ({
          kind,
          importer: importer.replace(/^.*?host\//, "host/"),
          specifier,
          line,
          detail,
        })),
        [
          {
            kind: "game_imports_desktop_raw_module",
            importer: "host/src/games/stardew/raw.ts",
            specifier: "node:child_process",
            line: 2,
            detail: "stardew_must_not_import_desktop_guardian_process_or_native_modules",
          },
          {
            kind: "generic_layer_imports_game",
            importer: "host/src/bootstrap/entry.ts",
            specifier: "../games/stardew/value.js",
            line: 1,
            detail: "bootstrap_containment_and_composition_must_not_import_games",
          },
          {
            kind: "generic_layer_imports_game",
            importer: "host/src/containment/reverse.ts",
            specifier: "../games/stardew/value.js",
            line: 1,
            detail: "bootstrap_containment_and_composition_must_not_import_games",
          },
          {
            kind: "game_imports_desktop_raw_module",
            importer: "host/src/games/stardew/raw.ts",
            specifier: "../../windows-bootstrap-guardian/index.js",
            line: 1,
            detail: "stardew_must_not_import_desktop_guardian_process_or_native_modules",
          },
        ],
      );
    },
  );
});

test("protects arbitrary game under games/ (e.g. games/game2) with equal compliance rules", async () => {
  await withFixture(
    {
      "host/src/bootstrap/entry.ts": "export { value } from '../../games/game2/value.js';\n",
      "host/src/containment/reverse.ts": "import '../games/game2/value.js';\n",
      "host/src/composition/reverse.ts": "export * from '../../games/game2/value.js';\n",
      "host/src/games/game2/value.ts": "export const value = 2;\n",
      "host/src/games/game2/raw.ts": "import 'child_process';\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      const kinds = report.violations.map((v) => v.kind);
      assert.ok(kinds.includes("generic_layer_imports_game"));
      assert.ok(kinds.includes("game_imports_desktop_raw_module"));
      assert.equal(report.inspectedFiles.length, 5);
    },
  );
});

test("rejects explicit desktop, guardian, windows, and native raw path variants", async () => {
  const variants = ["desktop", "guardian", "windows", "native"];
  await withFixture(
    Object.fromEntries([
      ...variants.map((name) => [`host/src/games/stardew/${name}.ts`, `import '../../${name}/entry.js';`]),
      ...variants.map((name) => [`host/src/${name}/entry.ts`, "export const raw = true;\n"]),
    ]),
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(
        report.violations.filter(({ kind }) => kind === "game_imports_desktop_raw_module").length,
        variants.length,
      );
    },
  );
});

test("excludes test-support and fixture directories from production traversal", async () => {
  await withFixture(
    {
      "host/src/games/stardew/real.ts": "export const value = 1;\n",
      "host/src/games/stardew/test-support/ignored.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/test-fixtures/ignored.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/__fixtures__/ignored.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/fixture/ignored.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/fixtures/ignored.ts": "import '../../bootstrap/entry.js';\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "passed");
      assert.deepEqual(report.inspectedFiles, ["host/src/games/stardew/real.ts"]);
    },
  );
});

test("excludes test and test-support sources from production traversal", async () => {
  await withFixture(
    {
      "host/src/games/stardew/real.ts": "export const value = 1;\n",
      "host/src/games/stardew/ignored.test.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/ignored.test-support.ts": "import '../../bootstrap/entry.js';\n",
      "host/src/games/stardew/ignored.test-support-internal.ts": "import '../../bootstrap/entry.js';\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "passed");
      assert.deepEqual(report.inspectedFiles, ["host/src/games/stardew/real.ts"]);
    },
  );
});

test("resolves supported source extensions, index modules, require and import-equals edges", async () => {
  await withFixture(
    {
      "host/src/games/stardew/entry.ts": [
        "import value from './folder/index.mjs';",
        "import alias = require('./alias.cjs');",
        "export { value as other } from './other.jsx';",
        "const loaded = require('./loaded.mts');",
      ].join("\n"),
      "host/src/games/stardew/folder/index.mjs": "export default 1;\n",
      "host/src/games/stardew/alias.cjs": "module.exports = 1;\n",
      "host/src/games/stardew/other.jsx": "export const value = 1;\n",
      "host/src/games/stardew/loaded.mts": "export const value = 1;\n",
    },
    (root) => assert.equal(checkHostGamePhysicalSeam({ root }).verdict, "passed"),
  );
});

test("fails closed for unresolved, ambiguous, escaped, and non-relative internal edges", async () => {
  await withFixture(
    {
      "host/src/games/stardew/entry.ts": [
        "import './missing.js';",
        "import './ambiguous.js';",
        "import '../../../outside.js';",
        "import 'host/internal.js';",
      ].join("\n"),
      "host/src/games/stardew/ambiguous.ts": "export const a = 1;\n",
      "host/src/games/stardew/ambiguous.js": "export const a = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations.map(({ kind }) => kind),
        [
          "unresolved_relative_import",
          "ambiguous_relative_import",
          "relative_import_escapes_source_root",
          "unresolved_non_relative_import",
        ],
      );
    },
  );
});

test("fails closed on dynamic imports and require calls in the inspected production seam", async () => {
  await withFixture(
    {
      "host/src/games/stardew/dynamic.ts": [
        "export async function load(name: string) { return import(name); }",
        "export function requireLoaded(name: string) { return require(name); }",
        "export function computed(name: string) { return import('./' + name); }",
      ].join("\n"),
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.violations.length, 3);
      assert.ok(
        report.violations.every(
          ({ kind, detail }) =>
            kind === "unresolved_dynamic_import" && detail === "dynamic_imports_are_not_statically_resolvable",
        ),
      );
    },
  );
});

// A type-only `import("path").Type` is an architecture edge like any other. The
// checker recorded import/export declarations, import-equals and `require`/`import`
// calls but not `ImportTypeNode`, so this spelling was a full blind spot: the same
// forbidden layer was blocked one way and reported `passed` the other.
test("blocks a game-layer type-only import() of a generic layer", async () => {
  await withFixture(
    {
      "host/src/games/stardew/lifecycle/probe.ts": [
        "export type X = import('../../../containment/runtime/core/contained-game-runtime.js').ContainedGameRuntime;",
        "export type Y = import('../../../containment/auth/desktop-guardian-session.internal.js').DesktopGuardianSession;",
      ].join("\n"),
      "host/src/containment/runtime/core/contained-game-runtime.ts": "export type ContainedGameRuntime = unknown;\n",
      "host/src/containment/auth/desktop-guardian-session.internal.ts":
        "export type DesktopGuardianSession = unknown;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      const kinds = report.violations.map((violation) => violation.kind);
      assert.ok(
        kinds.includes("game_imports_generic_layer"),
        `expected a generic-layer violation, got ${JSON.stringify(kinds)}`,
      );
    },
  );
});

// The registration plan's gate 10 requires production import tests to reject
// registration-core/storage imports from flat host/src producers (run manifest,
// operational gate evidence, the launcher, ...). Those modules are directly under
// host/src, so while the inspected set was limited to the three generic layers plus
// games they were traversed for placement only and never evaluated as importers --
// the registration rule could not fire for them at all.
test("inspects flat host/src producers and rejects a non-owner registration import", async () => {
  await withFixture(
    {
      "host/src/run-manifest.ts":
        "import { withStardewLifecycleInstallationRegistrationOwner } from './games/stardew/stardew-installation-registration.internal.js';\nexport const owner = withStardewLifecycleInstallationRegistrationOwner;\n",
      "host/src/games/stardew/stardew-installation-registration.internal.ts":
        "export function withStardewLifecycleInstallationRegistrationOwner() {}\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.ok(
        report.inspectedFiles.includes("host/src/run-manifest.ts"),
        `a flat host/src producer must be inspected, got ${JSON.stringify(report.inspectedFiles)}`,
      );
      const kinds = report.violations.map((violation) => violation.kind);
      assert.ok(
        kinds.includes("stardew_registration_import_not_owner"),
        `expected a registration-owner violation, got ${JSON.stringify(kinds)}`,
      );
    },
  );
});

// The generic runtime's README says the layer "Does not know: Game names, game rules,
// installation or recipe facts". A source that cannot import a game can still NAME one,
// which is exactly how `FarmhandBridgeConnectionNotAvailableError` - a refusal about one
// game's bridge connection authority - ended up in the contract every game shares.
test("names the generic runtime source that uses the game's own vocabulary", async () => {
  await withFixture(
    {
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
      "host/src/containment/runtime/contract/game-runtime.ts": [
        "export class FarmhandBridgeConnectionNotAvailableError extends Error {}",
        'export const code = "stardew_farmhand_bridge_connection_not_available";',
      ].join("\n"),
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.vocabulary.examined, 1);
      assert.deepEqual(report.vocabulary.gameIdentities, ["stardew"]);
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "generic_runtime_names_game")
          .map(({ importer, line, detail, token, identifier }) => ({ importer, line, detail, token, identifier })),
        [
          {
            importer: "host/src/containment/runtime/contract/game-runtime.ts",
            line: 1,
            detail: "containment_runtime_must_not_name_a_game",
            token: "farmhand",
            identifier: "FarmhandBridgeConnectionNotAvailableError",
          },
          {
            importer: "host/src/containment/runtime/contract/game-runtime.ts",
            line: 2,
            detail: "containment_runtime_must_not_name_a_game",
            token: "stardew",
            identifier: "stardew_farmhand_bridge_connection_not_available",
          },
        ],
      );
    },
  );
});

// The vocabulary is read from `games/`, not listed, so a second game is covered the day
// its directory exists rather than the day someone remembers to add it.
test("derives the game identity from games/, so a second game needs no new word in this gate", async () => {
  await withFixture(
    {
      "host/src/games/game2/value.ts": "export const value = 2;\n",
      "host/src/containment/runtime/core/run-state.ts": 'export const phase = "game2_transition";\n',
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(report.vocabulary.gameIdentities, ["game2"]);
      assert.deepEqual(
        report.violations.map(({ kind, token, identifier }) => ({ kind, token, identifier })),
        [{ kind: "generic_runtime_names_game", token: "game2", identifier: "game2_transition" }],
      );
    },
  );
});

test("a generic runtime holding no production source is blocked, never passed over zero files", async () => {
  await withFixture(
    {
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
      // Containment exists, its runtime layer does not: that is the rule having no
      // population under a tree that carries the layer, not a fixture modelling none.
      "host/src/containment/auth/guardian.ts": "export const guardian = 1;\n",
      "host/src/containment/runtime/idle.test.ts": "export const value = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.vocabulary.examined, 0);
      assert.match(
        report.blocked[0],
        /generic_runtime_vocabulary_read_nothing: examined 0 production source\(s\) under host\/src\/containment\/runtime\//u,
      );
    },
  );
});

// The stated limit, held: comments are outside the semantic surface, so the layer may
// still explain which fact is NOT its own - `contained-game-runtime.ts` does exactly that
// about an unlaunched role's empty Job.
test("a comment that names the game to say the layer does not own the fact is not the defect", async () => {
  await withFixture(
    {
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
      "host/src/containment/runtime/core/run-state.ts": [
        "/** A stardew fact: the cabin owner owns the empty Job, and this layer does not. */",
        "export const phase = 1;",
      ].join("\n"),
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "passed");
      assert.equal(report.vocabulary.examined, 1);
    },
  );
});

// The other gate that polices this boundary is `check:host-module-graph`
// (dependency-cruiser, .dependency-cruiser.host-production.cjs). Its rule
// `games-must-not-import-unapproved-generic-layers` is the same rule, but its graph is
// built by transpiling TypeScript to JavaScript, so `import type` edges are erased before
// the graph exists: it reported `passed` over the games -> containment/auth edge that this
// file caught (1634c8cc). Enabling `tsPreCompilationDeps` is not free -- measured 2026-11-25
// it reads 272 modules against 261 and finds 31 circular violations against 2, and 24 of
// them survive restricting that rule to non-type-only edges -- so the split is declared
// instead of flipped, and the three tests below hold the two gates to one policy so neither
// can drift away from the other in silence.
const requireFromRepository = createRequire(import.meta.url);
// From `gates/product/`, two levels up: the config lives at the repository root.
const moduleGraphConfig = requireFromRepository("../../.dependency-cruiser.host-production.cjs");
const moduleGraphBoundaryRule = moduleGraphConfig.forbidden.find(
  (rule) => rule.name === "games-must-not-import-unapproved-generic-layers",
);
const GENERIC_TARGET = /^host\/src\/(?:bootstrap|containment|composition)\//u;
const GAME_MODULE = /^host\/src\/games\//u;

/** What `check:host-module-graph`'s rule says about a `games/** -> <module>` edge, read from its own rule. */
function moduleGraphForbidsGameImport(module) {
  const pathNot = moduleGraphBoundaryRule.to.pathNot;
  return (
    new RegExp(moduleGraphBoundaryRule.to.path, "u").test(module) &&
    (pathNot === undefined || !new RegExp(pathNot, "u").test(module))
  );
}

/** The `./`-relative specifier one fixture module uses to reach another, as the checker resolves it. */
function specifierTo(importer, target) {
  const relativePath = relative(dirname(importer), target)
    .replaceAll("\\", "/")
    .replace(/\.(?:[cm]?ts|tsx)$/u, ".js");
  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

/** Every layer-relative production module, taken from the checker's own inspected population. */
function inspectedProductionModules() {
  const report = checkHostGamePhysicalSeam();
  return {
    genericTargets: report.inspectedFiles.filter((path) => GENERIC_TARGET.test(path)),
    gameModules: report.inspectedFiles.filter((path) => GAME_MODULE.test(path)),
  };
}

// A fixture root needs one generic runtime source: the checker also reads that layer's
// vocabulary and blocks a tree where the layer holds no production source at all. The stub
// declares nothing, so it neither satisfies nor hides anything these tests assert.
const GENERIC_RUNTIME_SOURCE = "host/src/containment/runtime/seam-authority-port.ts";
const GENERIC_RUNTIME_STUB = "export type SeamAuthorityPort = unknown;\n";

test("the module graph declares the type-only edges it cannot see", () => {
  assert.equal(
    moduleGraphConfig.options.tsPreCompilationDeps,
    false,
    [
      "check:host-module-graph builds its graph by transpiling TypeScript to JavaScript, so `import type`",
      "edges are erased before any rule sees them: `games-must-not-import-unapproved-generic-layers` is",
      "blind to them and gates/product/check-host-game-physical-seam.mjs is their authority. Turning",
      "tsPreCompilationDeps on adds 11 modules and 399 edges and makes 31 circular violations red (24 of",
      "them survive restricting that rule to non-type-only edges; measured 2026-11-25), so it may only be",
      "flipped together with that rule's reconciliation, never with a baseline entry.",
    ].join(" "),
  );
  assert.ok(moduleGraphBoundaryRule, "the module graph no longer carries the game-boundary rule at all");
  assert.equal(moduleGraphBoundaryRule.severity, "error");
});

test("both boundary gates agree on every generic module a game may and may not reach", async () => {
  const { genericTargets, gameModules } = inspectedProductionModules();
  assert.ok(genericTargets.length > 0, "examined 0 generic target(s): the layers moved");
  assert.ok(gameModules.length > 0, "examined 0 game module(s): the layer moved");

  // One fixture holding the whole generic population, reached by a game module that owns no
  // exemption, so the checker's verdict per target is its general one.
  const probeImporter = "host/src/games/stardew/probe.ts";
  const probeFiles = { [GENERIC_RUNTIME_SOURCE]: GENERIC_RUNTIME_STUB };
  for (const target of genericTargets) probeFiles[target] = "export const value = 1;\n";
  probeFiles[probeImporter] = genericTargets
    .map((target) => `import '${specifierTo(probeImporter, target)}';`)
    .join("\n");
  let seamForbidden = new Set();
  await withFixture(probeFiles, (root) => {
    const report = checkHostGamePhysicalSeam({ root });
    seamForbidden = new Set(
      report.violations
        .filter((violation) => violation.kind === "game_imports_generic_layer")
        .map((violation) => violation.target),
    );
  });

  const drifting = [];
  for (const target of genericTargets) {
    if (moduleGraphForbidsGameImport(target)) {
      if (!seamForbidden.has(target)) drifting.push(`${target}: the module graph forbids it, the seam allowed it`);
      continue;
    }
    // The module graph exempts this target. An exemption is only legitimate when some real
    // game module may actually import it: the seam gate narrows the staging provenance
    // contract to its one lifecycle importer, and a forbidden rule cannot say that, so the
    // target-level exemption has to stay live rather than widen into a directory.
    if (!(await seamAllowsSomeGameModule(target, gameModules)))
      drifting.push(`${target}: the module graph exempts it, no game module may import it`);
  }
  assert.deepEqual(drifting, []);
});

/** Whether at least one real game module is allowed to import this generic target. */
async function seamAllowsSomeGameModule(target, gameModules) {
  const files = { [target]: "export const value = 1;\n", [GENERIC_RUNTIME_SOURCE]: GENERIC_RUNTIME_STUB };
  for (const module of gameModules) files[module] = `import '${specifierTo(module, target)}';\n`;
  let allowed = false;
  await withFixture(files, (root) => {
    const report = checkHostGamePhysicalSeam({ root });
    const blocked = new Set(
      report.violations
        .filter((violation) => violation.kind === "game_imports_generic_layer")
        .map((violation) => violation.importer),
    );
    allowed = gameModules.some((module) => !blocked.has(module));
  });
  return allowed;
}

// The edge that started this: a type-only import of the containment auth transport from the
// game layer. The module graph cannot see it, so this checker has to name it exactly -- the
// importer, the target and the line -- and the module graph's rule has to want to forbid the
// same target, so the two disagree about extraction and never about policy.
test("names the type-only game import the module graph cannot see, which its own rule would forbid", async () => {
  const importer = "host/src/games/stardew/lifecycle/stardew-private-bootstrap-composer.internal.ts";
  const target = "host/src/containment/auth/desktop-guardian-session.internal.ts";
  await withFixture(
    {
      [importer]: [
        "import type { DesktopGuardianSession } from '../../../containment/auth/desktop-guardian-session.internal.js';",
        "export const owner = {} as unknown as DesktopGuardianSession;\n",
      ].join("\n"),
      [target]: "export type DesktopGuardianSession = unknown;\n",
      [GENERIC_RUNTIME_SOURCE]: GENERIC_RUNTIME_STUB,
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.deepEqual(
        report.violations.map((violation) => [violation.kind, violation.importer, violation.target, violation.line]),
        [["game_imports_generic_layer", importer, target, 1]],
      );
    },
  );
  assert.equal(
    moduleGraphForbidsGameImport(target),
    true,
    "the module graph's rule must forbid exactly the target this checker blocks, or the split is a hole",
  );
});

// The wire's own names, read as the brief states the property: a game-free layer may publish
// a stage token the composition root named, but it may not name the game, the installation or
// the Mod it prepares. The defect this catches shipped: the wire awaited
// `deployCompanionGameMod` from the generic composition root, so the import-path rule had a
// generic target to look at and reported nothing.
const WIRE = "host/src/bootstrap/wire/desktop-runtime-bootstrap.internal.ts";
const COMPOSITION_ROOT = "host/src/composition/desktop-host-composition.ts";

test("blocks a wire that names the game, the installation or the Mod in an imported symbol", async () => {
  await withFixture(
    {
      [WIRE]: [
        "import { deployCompanionGameMod } from '../../composition/desktop-host-composition.js';",
        "export async function run(): Promise<string> { return await deployCompanionGameMod('/artifact'); }",
      ].join("\n"),
      [COMPOSITION_ROOT]: [
        "export type CompanionGameModDeploymentOutcome = string;",
        "export async function deployCompanionGameMod(_root: string): Promise<CompanionGameModDeploymentOutcome> {",
        "  return 'companion-mod-current';",
        "}",
      ].join("\n"),
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "bootstrap_names_game_symbol")
          .map(({ importer, identifier, token }) => [importer, identifier, token]),
        [[WIRE, "deployCompanionGameMod", "game"]],
      );
      const typed = report.violations.filter(({ kind }) => kind === "bootstrap_calls_game_typed_value");
      assert.equal(typed.length, 1);
      assert.equal(typed[0]?.declared, "Promise<CompanionGameModDeploymentOutcome>");
      assert.ok(report.wire.callSites > 0, `call sites ${report.wire.callSites}`);
    },
  );
});

test("blocks a renamed wire call whose declared type is still the game's, so a rename is not a fix", async () => {
  await withFixture(
    {
      [WIRE]: [
        "import { installCompanionContent } from '../../composition/desktop-host-composition.js';",
        "export async function run(): Promise<string> { return await installCompanionContent('/artifact'); }",
      ].join("\n"),
      [COMPOSITION_ROOT]: [
        "export type CompanionGameModDeploymentOutcome = string;",
        "export async function installCompanionContent(_root: string): Promise<CompanionGameModDeploymentOutcome> {",
        "  return 'companion-mod-current';",
        "}",
      ].join("\n"),
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      // The name is neutral and the type is not: this is the half a vocabulary-only rule misses.
      assert.equal(report.violations.filter(({ kind }) => kind === "bootstrap_names_game_symbol").length, 0);
      assert.deepEqual(
        report.violations.map(({ kind, identifier }) => [kind, identifier]),
        [["bootstrap_calls_game_typed_value", "installCompanionContent"]],
      );
    },
  );
});

test("allows a wire that publishes a preparation the composition root named", async () => {
  await withFixture(
    {
      [WIRE]: [
        "import { prepareDesktopHostLaunch } from '../../composition/desktop-host-composition.js';",
        "export async function run(artifactRoot: string): Promise<readonly string[]> {",
        "  const preparation = await prepareDesktopHostLaunch(artifactRoot);",
        "  return [preparation.stage, preparation.outcome];",
        "}",
      ].join("\n"),
      [COMPOSITION_ROOT]: [
        "export type DesktopHostLaunchPreparation = Readonly<{ stage: string; outcome: string }>;",
        "export async function prepareDesktopHostLaunch(_root: string): Promise<DesktopHostLaunchPreparation> {",
        "  return { stage: 'companion-mod', outcome: 'companion-mod-current' };",
        "}",
      ].join("\n"),
      "host/src/games/stardew/value.ts": "export const value = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.deepEqual(report.violations, []);
      assert.equal(report.verdict, "passed");
      assert.equal(report.wire.callSites > 0, true);
    },
  );
});

const GAME_MODULE_TARGET = "host/src/games/stardew/value.ts";

test("blocks a new import type from game-browser into a game module naming importer and target", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export type ReaderValue = string;\n",
      "host/src/game-browser/probe.ts":
        "import type { ReaderValue } from '../games/stardew/value.js';\nexport type Probe = ReaderValue;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.gameBrowser.gameImports, 1);
      const gameImport = report.violations.find(
        ({ kind, importer, target, specifier, line }) =>
          kind === "game_browser_imports_game" &&
          importer === "host/src/game-browser/probe.ts" &&
          target === GAME_MODULE_TARGET &&
          specifier === "../games/stardew/value.js" &&
          line === 1,
      );
      assert.ok(gameImport, `expected the exact importer and target, got ${JSON.stringify(report.violations)}`);
    },
  );
});

test("blocks an inline import() type reference from game-browser into a game module", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export type ReaderValue = string;\n",
      "host/src/game-browser/inline.ts": "export type Probe = import('../games/stardew/value.js').ReaderValue;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      const gameImport = report.violations.find(
        ({ kind, importer, target, line }) =>
          kind === "game_browser_imports_game" &&
          importer === "host/src/game-browser/inline.ts" &&
          target === GAME_MODULE_TARGET &&
          line === 1,
      );
      assert.ok(gameImport, `expected the inline import() target, got ${JSON.stringify(report.violations)}`);
    },
  );
});

test("blocks a new derived game identity identifier in game-browser", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      "host/src/game-browser/new-reader.ts": "export type StardewReader = string;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "game_browser_names_game_identity")
          .map(({ importer, line, identifier, token }) => ({ importer, line, identifier, token })),
        [
          {
            importer: "host/src/game-browser/new-reader.ts",
            line: 1,
            identifier: "StardewReader",
            token: "stardew",
          },
        ],
      );
    },
  );
});

test("blocks a game proper-noun identifier in game-browser", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      "host/src/game-browser/new-reader.ts":
        "export type CabinReader = string;\nexport type Attachment = { cabinId: string; label: string };\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "game_browser_names_game_identity")
          .map(({ importer, line, identifier, token }) => ({ importer, line, identifier, token })),
        [
          { importer: "host/src/game-browser/new-reader.ts", line: 1, identifier: "CabinReader", token: "cabin" },
          { importer: "host/src/game-browser/new-reader.ts", line: 2, identifier: "cabinId", token: "cabin" },
        ],
      );
    },
  );
});

test("blocks every retired StardewGameSurface* reader identifier in game-browser", async () => {
  const identifiers = [
    "StardewGameSurfaceActionAuthorityReader",
    "StardewGameSurfaceActionAuthorityView",
    "StardewGameSurfaceAttachmentCabinView",
    "StardewGameSurfaceAttachmentReader",
    "StardewGameSurfaceAttachmentView",
    "StardewGameSurfaceCapabilityReader",
    "StardewGameSurfaceCapabilityView",
    "StardewGameSurfaceInstallationReader",
    "StardewGameSurfaceLaunchReadinessReader",
    "StardewGameSurfaceLaunchReadinessView",
    "StardewGameSurfaceWorldBindingReader",
    "StardewGameSurfaceWorldBindingView",
  ];
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      "host/src/game-browser/game-surface-reader-types.ts":
        identifiers.map((identifier) => `export type ${identifier} = unknown;`).join("\n") + "\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "game_browser_names_game_identity")
          .map(({ importer, line, identifier, token }) => ({ importer, line, identifier, token })),
        identifiers.map((identifier, index) => ({
          importer: "host/src/game-browser/game-surface-reader-types.ts",
          line: index + 1,
          identifier,
          token: "stardew",
        })),
      );
    },
  );
});

test("a host/src/game-browser holding no production source is blocked, never passed over zero files", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      "host/src/game-browser/ignored.test.ts": "export const value = 1;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.gameBrowser.examined, 0);
      assert.ok(
        report.blocked.some((entry) =>
          /game_browser_seam_read_nothing: examined 0 production source\(s\) under host\/src\/game-browser/u.test(
            entry,
          ),
        ),
        JSON.stringify(report.blocked),
      );
    },
  );
});

test("a game-browser import of a game module is blocked and the Stardew reader name is not exempt", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export type StardewGameSurfaceAttachmentView = unknown;\n",
      "host/src/game-browser/game-browser-state-provider.ts":
        "import type { StardewGameSurfaceAttachmentView } from '../games/stardew/value.js';\nexport type Probe = StardewGameSurfaceAttachmentView;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      const naming = report.violations.filter(({ kind }) => kind === "game_browser_names_game_identity");
      assert.equal(naming.length, 2, JSON.stringify(report.violations));
      assert.ok(
        naming.every(
          ({ importer, identifier, token }) =>
            importer === "host/src/game-browser/game-browser-state-provider.ts" &&
            identifier === "StardewGameSurfaceAttachmentView" &&
            token === "stardew",
        ),
      );
      assert.ok(
        report.violations.some(
          ({ kind, importer, target }) =>
            kind === "game_browser_imports_game" &&
            importer === "host/src/game-browser/game-browser-state-provider.ts" &&
            target === GAME_MODULE_TARGET,
        ),
        JSON.stringify(report.violations),
      );
    },
  );
});

const COMPOSITION_STARDEW_TARGET = "host/src/composition/stardew/browser/settings.ts";

test("blocks a new game-browser import of the Stardew composition extension even when the target resolves", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      [COMPOSITION_STARDEW_TARGET]: "export type Settings = unknown;\n",
      "host/src/game-browser/extension-probe.ts":
        "import type { Settings } from '../composition/stardew/browser/settings.js';\nexport type Probe = Settings;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.equal(report.gameBrowser.gameImports, 1);
      assert.ok(
        report.violations.some(
          ({ kind, importer, target, line }) =>
            kind === "game_browser_imports_game" &&
            importer === "host/src/game-browser/extension-probe.ts" &&
            target === COMPOSITION_STARDEW_TARGET &&
            line === 1,
        ),
        JSON.stringify(report.violations),
      );
    },
  );
});

test("blocks an inline import() type reference from game-browser into the Stardew composition extension", async () => {
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      [COMPOSITION_STARDEW_TARGET]: "export type Settings = unknown;\n",
      "host/src/game-browser/extension-inline.ts":
        "export type Probe = import('../composition/stardew/browser/settings.js').Settings;\n",
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.ok(
        report.violations.some(
          ({ kind, importer, target, line }) =>
            kind === "game_browser_imports_game" &&
            importer === "host/src/game-browser/extension-inline.ts" &&
            target === COMPOSITION_STARDEW_TARGET &&
            line === 1,
        ),
        JSON.stringify(report.violations),
      );
    },
  );
});

test("blocks every retired StardewGameSurface* reader use in the provider file", async () => {
  const identifiers = [
    "StardewGameSurfaceActionAuthorityReader",
    "StardewGameSurfaceActionAuthorityView",
    "StardewGameSurfaceAttachmentCabinView",
    "StardewGameSurfaceAttachmentReader",
    "StardewGameSurfaceAttachmentView",
    "StardewGameSurfaceCapabilityReader",
    "StardewGameSurfaceCapabilityView",
    "StardewGameSurfaceInstallationReader",
    "StardewGameSurfaceLaunchReadinessReader",
    "StardewGameSurfaceLaunchReadinessView",
    "StardewGameSurfaceWorldBindingReader",
    "StardewGameSurfaceWorldBindingView",
  ];
  await withFixture(
    {
      [GAME_MODULE_TARGET]: "export const value = 1;\n",
      "host/src/game-browser/game-browser-state-provider.ts": `export type Providers = [${identifiers.join(", ")}];\n`,
    },
    (root) => {
      const report = checkHostGamePhysicalSeam({ root });
      assert.equal(report.verdict, "blocked");
      assert.deepEqual(
        report.violations
          .filter(({ kind }) => kind === "game_browser_names_game_identity")
          .map(({ importer, identifier, token }) => ({ importer, identifier, token })),
        identifiers.map((identifier) => ({
          importer: "host/src/game-browser/game-browser-state-provider.ts",
          identifier,
          token: "stardew",
        })),
      );
    },
  );
});
