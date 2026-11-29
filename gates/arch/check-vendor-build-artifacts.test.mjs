/**
 * The gate's falsifiers. Each case builds a throwaway workspace tree, so the assertion is about what the gate READS,
 * not about this repository's current state (which the CLI run covers).
 *
 * red-proof: inject  point the consumer's `node_modules/@scope/plugin` at a copy without `dist/tavern` ->
 *            `vendor_artifact_unresolvable:<the consumer manifest>:@scope/plugin:./tavern:./dist/tavern/index.js`, status
 *            `failed` - the CI shape of run 42463460197, where the source tree was complete, the gate said
 *            `0 violations`, and `host build:test` failed with 32 TS2307 because the installed copy was stale.
 */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkVendorBuildArtifacts } from "./check-vendor-build-artifacts.mjs";

const conditionalExports = {
  ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  "./tavern": { types: "./dist/tavern/index.d.ts", import: "./dist/tavern/index.js" },
};
const everythingBuilt = ["dist/index.d.ts", "dist/index.js", "dist/tavern/index.d.ts", "dist/tavern/index.js"];

/** A workspace root with one `file:` dependency, and a consumer that resolves it the way pnpm links it. */
function workspace({ exports, files, declaration = "file:../vendor/plugin", link = "junction" }) {
  const root = mkdtempSync(join(tmpdir(), "vendor-artifacts-"));
  mkdirSync(join(root, "host"), { recursive: true });
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - host\n", "utf8");
  writeFileSync(
    join(root, "host/package.json"),
    JSON.stringify({ name: "host", dependencies: { "@scope/plugin": declaration } }, null, 2),
    "utf8",
  );
  mkdirSync(join(root, "vendor/plugin"), { recursive: true });
  writeFileSync(
    join(root, "vendor/plugin/package.json"),
    JSON.stringify({ name: "@scope/plugin", exports }, null, 2),
    "utf8",
  );
  for (const file of files) {
    const absolute = join(root, "vendor/plugin", file);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, "export const shipped = true;\n", "utf8");
  }
  if (link !== "none") {
    mkdirSync(join(root, "host/node_modules/@scope"), { recursive: true });
    const target = join(root, "host/node_modules/@scope/plugin");
    if (link === "junction") symlinkSync(join(root, "vendor/plugin"), target, "junction");
    if (link === "copy") cpSync(join(root, "vendor/plugin"), target, { recursive: true });
  }
  return root;
}

test("a built package whose consumer resolves every promised path passes, and the population is counted", () => {
  const root = workspace({ exports: conditionalExports, files: everythingBuilt });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "passed");
    assert.equal(result.examined, 1, "the one file: dependency was examined");
    assert.equal(result.files, 4, "four promised paths were resolved");
    assert.deepEqual(result.violations, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an installed copy the rebuild never reached fails by name, even though both files exist", () => {
  const root = workspace({ exports: conditionalExports, files: everythingBuilt, link: "copy" });
  try {
    // pnpm's `file:` protocol snapshots the package at INSTALL time and never re-copies a rebuilt `dist`, so the
    // source tree and the copy the consumer resolves can hold the same path with different bytes. Measured
    // 2026-11-29: `ceiling_nudge` was in the vendor dist and absent from the installed copy, and a 25-minute
    // paired live run then reported readings for a build nobody had changed.
    writeFileSync(join(root, "vendor/plugin/dist/index.js"), "export const shipped = 'rebuilt';\n", "utf8");
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed", "a stale installed copy passed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["vendor_artifact_stale:host/package.json:@scope/plugin:dist/index.js"],
    );
    assert.equal(result.violations[0].detail.differing, 1, "one shipped file differs, and the count is published");
    assert.equal(result.violations[0].detail.examined, 5, "four built paths and the manifest, not the export list");
    assert.match(result.violations[0].produce, /sync-declared-magic-context-artifact/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shipped file the current build no longer produces fails by name", () => {
  const root = workspace({ exports: conditionalExports, files: everythingBuilt, link: "copy" });
  try {
    // A rebuild that renamed every content-hashed chunk leaves the consumer holding files the build does not produce,
    // and no shared path has to differ for that to be the wrong build.
    writeFileSync(
      join(root, "host/node_modules/@scope/plugin/dist/index-OLDHASH.js"),
      "export const stale = true;\n",
      "utf8",
    );
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.equal(result.violations[0].detail.absentFromBuild, 1);
    assert.equal(
      result.violations[0].code,
      "vendor_artifact_stale:host/package.json:@scope/plugin:dist/index-OLDHASH.js",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a subpath whose build output is absent fails by name, naming the file and the command that produces it", () => {
  const root = workspace({
    exports: conditionalExports,
    // Exactly the shape a fresh checkout has: the package's own entry exists, the built subpath does not.
    files: ["dist/index.d.ts", "dist/index.js"],
  });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      [
        "vendor_artifact_missing:@scope/plugin:./tavern:./dist/tavern/index.d.ts",
        "vendor_artifact_missing:@scope/plugin:./tavern:./dist/tavern/index.js",
        // Both places are named on purpose: the source tree is where the build output belongs, and the installed copy
        // is what the compiler reads. Two places, two facts, and one repair command each.
        "vendor_artifact_unresolvable:host/package.json:@scope/plugin:./tavern:./dist/tavern/index.d.ts",
        "vendor_artifact_unresolvable:host/package.json:@scope/plugin:./tavern:./dist/tavern/index.js",
      ],
    );
    assert.match(result.violations[0].produce, /node tools\/build-magic-context\.mjs/u);
    assert.deepEqual(result.violations[0].declaredBy, ["host/package.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the CI shape: the source tree is complete and the installed copy is not", () => {
  const root = workspace({
    exports: conditionalExports,
    files: everythingBuilt,
    // A copy taken before the build: the package's own entry is there, the built subpath is not.
    link: "none",
  });
  try {
    const target = join(root, "host/node_modules/@scope/plugin");
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, "vendor/plugin"), target, { recursive: true });
    rmSync(join(target, "dist/tavern"), { recursive: true, force: true });

    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      [
        "vendor_artifact_unresolvable:host/package.json:@scope/plugin:./tavern:./dist/tavern/index.d.ts",
        "vendor_artifact_unresolvable:host/package.json:@scope/plugin:./tavern:./dist/tavern/index.js",
      ],
      "the source tree is clean, so only the copy the consumer reads may be named",
    );
    assert.match(result.violations[0].produce, /install after the build/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a dependency that was never linked for its consumer is named as such, once", () => {
  const root = workspace({ exports: conditionalExports, files: everythingBuilt, link: "none" });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["vendor_artifact_not_installed:host/package.json:@scope/plugin"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exports map written as a bare string is one entry point, not one per character", () => {
  // Measured 2026-11-07: `@gamebuddy/voice-protocol` declares `exports` as a string, `Object.entries` of it yields
  // its characters, and the gate reported fifteen missing files named `0`, `1`, `11`, `j`, `s`.
  const root = workspace({ exports: "./dist/index.js", files: ["dist/index.js"] });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "passed");
    assert.equal(result.files, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workspace with no file: dependency is blocked, not passed", () => {
  const root = mkdtempSync(join(tmpdir(), "vendor-artifacts-none-"));
  mkdirSync(join(root, "host"), { recursive: true });
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - host\n", "utf8");
  writeFileSync(join(root, "host/package.json"), JSON.stringify({ name: "host" }), "utf8");
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "blocked");
    assert.equal(result.examined, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an export that escapes its own package is named rather than silently resolved", () => {
  const root = workspace({ exports: { ".": "../../elsewhere/dist/index.js" }, files: [] });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["vendor_artifact_target_outside:@scope/plugin:.:../../elsewhere/dist/index.js"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a package that declares no exports is a statement, not a pass", () => {
  const root = workspace({ exports: undefined, files: [] });
  try {
    const result = checkVendorBuildArtifacts({ root });
    assert.equal(result.status, "failed");
    assert.deepEqual(
      result.violations.map((violation) => violation.code),
      ["vendor_artifact_no_exports:@scope/plugin"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
