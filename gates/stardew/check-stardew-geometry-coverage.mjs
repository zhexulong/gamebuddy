#!/usr/bin/env node
/**
 * Does `stardew_look_up` (`integrations/stardew/ContentDataQuery.cs`) expose the
 * engine's spatial/geometry helpers for objects and items (sprinkler tile coverage,
 * scarecrow protection radius, and any future area-of-effect method)?
 *
 * Population is derived directly from the decompiled Stardew Valley source tree
 * under `ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley`,
 * never from a hand-maintained list of items.
 *
 * Missing decompiled tree -> `stardew_geometry_coverage_skipped:` + exit 0 (counted `not_measured` by `check-ci-coverage.mjs`), never a fake pass.
 *
 * red-proof: inject  synthetic temp tree with an unexposed `Object.GetSprinklerTiles`
 *   fails with `geometry_method_unexposed:Object.GetSprinklerTiles` (and running
 *   against the live repo before `3fa46de5c` flagged the 4 real unexposed sprinkler/scarecrow
 *   methods).
 */
// source-invariant: Stardew's compiled game assembly exposes geometry rules as virtual methods on `Object`, `Farmer`, and `Utility`; checking coverage against `ContentDataQuery.cs` reads those declarations from the decompiled tree.
// source-expiry: retire when `ContentDataQuery` generates its geometry fields directly from reflection or a shared contract checked by the C# compiler.

export const gateDeclaration = {
  id: "check-stardew-geometry-coverage",
  domain: "stardew",
  tier: "l2",
  kind: "totality",
};

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_DECOMPILED_SUBDIR = "ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley";
export const DEFAULT_CONTENT_QUERY_PATH = "integrations/stardew/ContentDataQuery.cs";

const GEOMETRY_METHOD_RE =
  /\bpublic\s+(?:virtual\s+|static\s+|override\s+)?(?:int|float|double|List<Vector2>|IEnumerable<Vector2>|Rectangle|Vector2\[\])\s+(\w*(?:Radius|SprinklerTiles|AreaOfEffect|Coverage)\w*)\s*\(/g;

/**
 * Closed-kind exclusions for engine methods that match the geometry name pattern
 * but are NOT object/item placement coverage facts owed by `ContentDataQuery.cs`.
 * Each entry is validated in both directions: stale entries fail.
 */
export const GEOMETRY_METHOD_EXCLUSIONS = Object.freeze({
  "Farmer.GetAppliedMagneticRadius": {
    kind: "not_an_object_property",
    reason: "player magnetic pickup ring radius, not a placed object or crop layout coverage area",
  },
  "Utility.getNumberOfCharactersInRadius": {
    kind: "not_an_object_property",
    reason: "general entity count helper, not a farm item or placement geometry fact",
  },
});

const ALLOWED_EXCLUSION_KINDS = new Set(["not_an_object_property", "derived_in_action"]);

function collectCsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectCsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".cs")) out.push(full);
  }
  return out.sort();
}

export function discoverGeometryMethods(decompiledDir) {
  const found = [];
  const seen = new Set();
  for (const file of collectCsFiles(decompiledDir)) {
    const ownerType = path.basename(file, ".cs");
    const text = withoutComments(readFileSync(file, "utf8"));
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      GEOMETRY_METHOD_RE.lastIndex = 0;
      let match;
      while ((match = GEOMETRY_METHOD_RE.exec(line)) !== null) {
        const methodName = match[1];
        const key = `${ownerType}.${methodName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({
          key,
          ownerType,
          methodName,
          file: path.relative(decompiledDir, file).replace(/\\/g, "/"),
          line: i + 1,
        });
      }
    }
  }
  return found.sort((a, b) => a.key.localeCompare(b.key));
}

export function evaluateGeometryCoverage({ decompiledDir, contentQueryPath, exclusions = GEOMETRY_METHOD_EXCLUSIONS }) {
  if (!existsSync(decompiledDir)) {
    return {
      status: "not_measured",
      reason: `decompiled_root_missing:${decompiledDir}`,
      examined: 0,
      exposed: [],
      excluded: [],
      findings: [],
    };
  }
  if (!existsSync(contentQueryPath)) {
    return {
      status: "blocked",
      reason: `content_query_missing:${contentQueryPath}`,
      examined: 0,
      exposed: [],
      excluded: [],
      findings: [`content_query_missing:${contentQueryPath}`],
    };
  }

  const methods = discoverGeometryMethods(decompiledDir);
  if (methods.length === 0) {
    return {
      status: "blocked",
      reason: "zero_geometry_methods_discovered",
      examined: 0,
      exposed: [],
      excluded: [],
      findings: ["zero_geometry_methods_discovered"],
    };
  }

  const querySource = withoutComments(readFileSync(contentQueryPath, "utf8"));
  const discoveredKeys = new Set(methods.map((m) => m.key));
  const exposed = [];
  const excluded = [];
  const findings = [];

  for (const [key, entry] of Object.entries(exclusions)) {
    if (!ALLOWED_EXCLUSION_KINDS.has(entry?.kind) || typeof entry?.reason !== "string" || entry.reason.length < 20) {
      findings.push(`invalid_geometry_exclusion:${key}`);
      continue;
    }
    if (!discoveredKeys.has(key)) {
      findings.push(`stale_geometry_exclusion:${key}`);
    }
  }

  for (const method of methods) {
    const refRe = new RegExp(`\\b${method.methodName}\\s*\\(`);
    if (refRe.test(querySource)) {
      exposed.push(method.key);
      continue;
    }
    const exclusion = exclusions[method.key];
    if (exclusion && ALLOWED_EXCLUSION_KINDS.has(exclusion.kind) && exclusion.reason.length >= 20) {
      excluded.push(`${method.key}(${exclusion.kind})`);
      continue;
    }
    findings.push(`geometry_method_unexposed:${method.key} (${method.file}:${method.line})`);
  }

  return {
    status: findings.length === 0 ? "passed" : "failed",
    examined: methods.length,
    exposed,
    excluded,
    findings,
  };
}

function main() {
  const args = process.argv.slice(2);
  let decompiledDir = path.join(REPO_ROOT, DEFAULT_DECOMPILED_SUBDIR);
  let contentQueryPath = path.join(REPO_ROOT, DEFAULT_CONTENT_QUERY_PATH);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--decompiled-dir" && args[i + 1]) decompiledDir = path.resolve(args[++i]);
    else if (args[i] === "--content-query" && args[i + 1]) contentQueryPath = path.resolve(args[++i]);
  }

  const result = evaluateGeometryCoverage({ decompiledDir, contentQueryPath });
  if (result.status === "not_measured") {
    process.stdout.write(`stardew_geometry_coverage_skipped: ${result.reason}\n`);
    process.exit(0);
  }
  process.stdout.write(
    `stardew_geometry_coverage: examined ${result.examined} · exposed ${result.exposed.length} · excluded ${result.excluded.length} · findings ${result.findings.length}\n`,
  );
  for (const f of result.findings) process.stdout.write(`  - ${f}\n`);
  process.exit(result.status === "passed" ? 0 : 1);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) main();
