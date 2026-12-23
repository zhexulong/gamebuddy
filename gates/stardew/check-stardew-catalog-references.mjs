#!/usr/bin/env node
/**
 * A caller committed without the member it calls.
 *
 * <p>
 * MEASURED 2026-12-07 on `6e3e82ec3`: a clean worktree at HEAD cannot build the Mod -
 * `farmhandexecutioncontroller.modalactions.cs` calls `HarmonyEngineTargetCatalog.Resolve`,
 * `.ResolveField`, `.ShippingMenuOkClicked`, `.LevelUpMenuCurrentSkill` and `.LevelUpMenuCurrentLevel`, and HEAD's
 * `HarmonyEngineTargetCatalog.cs` declares none of them (`error CS0117` × 5, twice). The tree on the machine that
 * committed it compiled because the catalog was still uncommitted there.
 * </p>
 * <p>
 * WHY NOTHING CAUGHT IT: `.github/workflows/ci.yml` builds the Mod only when `GAMEBUDDY_STARDEW_GAME_PATH` is set,
 * because the game-attached build package needs a licensed game folder - so on a hosted runner the Mod is never
 * compiled at all, and a commit that breaks it is green. That is a structural gap, not a missing test; this gate closes
 * the narrow half of it that needs no game: a reference to a catalog member the catalog does not declare.
 * </p>
 * <p>
 * THE TWO POPULATIONS ARE BOTH DECLARATIONS. The references come from our own source text (every
 * `HarmonyEngineTargetCatalog.<Name>` outside the catalog itself); the declared set comes from the catalog's own member
 * declarations. It is not a compiler and does not pretend to be one - a member can exist and still not typecheck - but it
 * names the exact commit-time mistake that made HEAD unbuildable, and it says which file and line to fix.
 * </p>
 *
 * red-proof: history HEAD `6e3e82ec3` with a clean worktree - building the Mod project
 *   answers `CS0117: HarmonyEngineTargetCatalog does not contain ShippingMenuOkClicked / LevelUpMenuCurrentSkill /
 *   LevelUpMenuCurrentLevel / ResolveField` (×2 each), and this gate names the same four for
 *   `integrations/stardew/farmhandexecutioncontroller.modalactions.cs` while the tree that committed them was green.
 */

// source-invariant: one engine-name catalog, `integrations/stardew/HarmonyEngineTargetCatalog.cs` (and any partial that
//   declares the same class), declares the reflection member names the Mod branches on; every call site must reference a
//   member one of those files declares. Both populations are derived - references from our own source, declarations from
//   the catalog's own files - never from a hand-kept list.
// source-expiry: delete this gate when CI compiles the Mod on a hosted runner (a compile-only project split or an
//   unlicensed build path), because then the compiler owns this fact and this file is a second spelling of it.

export const gateDeclaration = {
  id: "check-stardew-catalog-references",
  domain: "stardew",
  tier: "l1",
  kind: "contract",
};

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { withoutComments } from "../../tools/lib/gate-preamble.mjs";

const ROOT = "integrations/stardew";
const CATALOG = `${ROOT}/HarmonyEngineTargetCatalog.cs`;
const SKIP = new Set(["bin", "obj", "tests", "node_modules", "action-development"]);

function sources(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      sources(join(dir, entry.name), found);
    } else if (entry.name.endsWith(".cs")) found.push(join(dir, entry.name));
  }
  return found;
}

/** The catalog's own member declarations: engine-target table rows plus the resolvers that read them. */
export function declaredMembers(text) {
  const names = new Set();
  // `internal static readonly HarmonyEngineTarget ShippingMenuOkClicked = ...` and `const string X = ...` are the same
  // kind of declaration: a name a call site may put after `HarmonyEngineTargetCatalog.`.
  for (const match of text.matchAll(/\b(?:const|static\s+readonly)\s+[\w.<>?[\]]+\s+(\w+)\s*=/gu)) names.add(match[1]);
  for (const match of text.matchAll(/\b(?:internal\s+|public\s+|private\s+)?static\s+[\w.<>?[\]]+\s+(\w+)\s*[(<]/gu))
    names.add(match[1]);
  return names;
}

/** Every `HarmonyEngineTargetCatalog.<Name>` a call site names, with the file and line that named it. */
export function referencedMembers(files) {
  const references = new Map();
  for (const file of files) {
    const text = withoutComments(readFileSync(file, "utf8"));
    text.split(/\r?\n/u).forEach((line, index) => {
      for (const match of line.matchAll(/HarmonyEngineTargetCatalog\.(\w+)/gu)) {
        const key = match[1];
        const rows = references.get(key) ?? [];
        rows.push(`${file}:${String(index + 1)}`);
        references.set(key, rows);
      }
    });
  }
  return references;
}

export function unruled(declared, references) {
  return [...references].filter(([name]) => !declared.has(name)).map(([name, rows]) => ({ name, rows }));
}

/** THE CATALOG IS PARTIAL: every file that declares `class HarmonyEngineTargetCatalog` holds part of the same answer. */
export function declarationFiles(files) {
  return files.filter((file) =>
    /(?:partial\s+)?class\s+HarmonyEngineTargetCatalog\b/u.test(withoutComments(readFileSync(file, "utf8"))),
  );
}

function main() {
  if (process.argv.includes("--self-check")) {
    const declared = declaredMembers(
      'internal static class C { private const string A = "a"; internal static MethodInfo? Resolve(string n) => null; }',
    );
    if (!(declared.has("A") && declared.has("Resolve")))
      throw new Error(`self-check: declarations not read (${[...declared].join(",")})`);
    const missing = unruled(
      declared,
      new Map([
        ["A", ["x.cs:1"]],
        ["Missing", ["y.cs:2"]],
      ]),
    );
    if (missing.length !== 1 || missing[0].name !== "Missing")
      throw new Error("self-check: a missing member was not named");
    process.stdout.write("self-check: declarations read, a missing member named\n");
    return 0;
  }

  const files = sources(ROOT);
  const declaring = declarationFiles(files);
  const declared = new Set(
    declaring.flatMap((file) => [...declaredMembers(withoutComments(readFileSync(file, "utf8")))]),
  );
  const references = referencedMembers(files.filter((file) => !declaring.includes(file)));
  const missing = unruled(declared, references);
  process.stdout.write(
    `examined ${String(references.size)} referenced catalog members across ${String(files.length)} source file(s) · ` +
      `declared ${String(declared.size)} in ${String(declaring.length)} partial file(s)\n`,
  );
  if (missing.length === 0) {
    process.stdout.write("passed\n");
    return 0;
  }
  for (const entry of missing) {
    process.stdout.write(`catalog_member_undeclared:${entry.name} at ${entry.rows.slice(0, 3).join(", ")}\n`);
  }
  process.stdout.write(
    `\nfailed · ${String(missing.length)} member(s) a call site names and the catalog does not declare: the Mod cannot ` +
      `compile at this revision. Declare them in ${CATALOG} and commit both sides together.\n`,
  );
  return 1;
}

// ONLY AS A SCRIPT. The suite imports `declaredMembers` and `unruled` to test them, and a module that calls
// `process.exit` on import would end the test process after its first case (measured: `tests 1`).
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
