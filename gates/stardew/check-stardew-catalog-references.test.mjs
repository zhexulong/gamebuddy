import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { declaredMembers, unruled } from "./check-stardew-catalog-references.mjs";

/**
 * The gate that names a caller committed without the member it calls.
 *
 * <p>
 * MEASURED 2026-12-07 on `6e3e82ec3`: a clean worktree at HEAD cannot build the Mod - five `CS0117`s say
 * `HarmonyEngineTargetCatalog` does not contain `ShippingMenuOkClicked`, `LevelUpMenuCurrentSkill`,
 * `LevelUpMenuCurrentLevel` or `ResolveField`, and the tree that committed those call sites compiled only because the
 * catalog was still uncommitted there. Nothing on a hosted runner compiles the Mod, so the break was green.
 * </p>
 *
 * <p>
 * red-proof: history  run the gate inside a worktree at HEAD `6e3e82ec3` -> `failed · 4 member(s) … ShipShippingMenuOkClicked`
 *   [the real line reads `catalog_member_undeclared:ShippingMenuOkClicked`, `LevelUpMenuCurrentSkill`,
 *   `LevelUpMenuCurrentLevel`, `ResolveField`], matching the four names the compiler rejected in the same tree.
 * </p>
 */

const CATALOG = `
internal static class HarmonyEngineTargetCatalog
{
    internal static readonly HarmonyEngineTarget ShippingMenuOkClicked = new("ShippingMenu", "okClicked", HarmonyEngineTargetKind.Method);
    internal const string RowName = "row";
    internal static MethodInfo? Resolve(HarmonyEngineTarget target) => target.Kind switch { _ => null };
    internal static FieldInfo? ResolveField(HarmonyEngineTarget target) => null;
}
`;

test("the table's rows and its resolvers are both declarations", () => {
  const declared = declaredMembers(CATALOG);
  for (const name of ["ShippingMenuOkClicked", "RowName", "Resolve", "ResolveField"])
    assert.ok(declared.has(name), `${name} is a member a call site may name`);
});

test("a name the catalog does not declare is the one reported, with its file and line", () => {
  const declared = declaredMembers(CATALOG);
  const missing = unruled(
    declared,
    new Map([
      ["ShippingMenuOkClicked", ["a.cs:1"]],
      ["LevelUpMenuCurrentSkill", ["farmhandexecutioncontroller.modalactions.cs:484"]],
    ]),
  );
  // THE MISSING SET IS THE AUTHORITY: the declared map above names which member is absent, so the population is compared
  // by name instead of counted.
  assert.deepEqual(
    missing.map((entry) => entry.name),
    ["LevelUpMenuCurrentSkill"],
    "a declared member is not reported",
  );
  assert.deepEqual(missing[0].rows, ["farmhandexecutioncontroller.modalactions.cs:484"]);
});

test("the gate runs on this tree", () => {
  const out = execFileSync(process.execPath, ["gates/stardew/check-stardew-catalog-references.mjs", "--self-check"], {
    encoding: "utf8",
  });
  assert.match(out, /self-check: declarations read, a missing member named/u);
});
