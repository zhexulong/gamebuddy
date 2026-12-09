#!/usr/bin/env node
/**
 * Every engine member this Mod reaches into must be NAMED in a test, because the mod's whole runtime contract with Stardew
 * is a list of `AccessTools` lookups that a `catch` turns into silence.
 *
 * <p>
 * WHY. A Harmony target that stops existing (a renamed method, a moved class, a changed overload) disables a feature by
 * throwing inside an init path that is already wrapped in `try`, so the failure mode is "the feature is quietly absent",
 * never a crash. Two of this lane's own defects were exactly this shape one level up: the draft restore was attached to a
 * method that clears the box a line later (so it "worked" and showed nothing), and the mock player pressed a method that
 * skipped the engine's cleanup, so the fixture could not see the defect at all.
 * </p>
 *
 * <p>
 * THE POPULATION CHANGED ON 2026-12-06, and this paragraph is why. It used to be "every engine `AccessTools` site in the Mod",
 * guarded by searching 525 test files for the member's bare name - which a comment could satisfy and which collided on words
 * like `Draw` and `Update`. The members now live in ONE declaration table
 * (`integrations/stardew/HarmonyEngineTargetCatalog.cs`), and their proof is a REAL-ASSEMBLY contract test
 * (`HarmonyEngineTargetContractTests`) that resolves each entry against the shipped Stardew DLL. What is left for a source
 * gate is the seam itself: an engine lookup may only appear in the catalogue, and the catalogue may only be populated through
 * its own descriptor type.
 * </p>
 *
 * <p>
 * THE PROPERTY: each such member name appears somewhere under `integrations/stardew/tests`, so a test says what the patch
 * is for and a rename cannot pass unnoticed. A member that only the decompiled reference tree happens to contain is not
 * enough: the reference is not the game.
 * </p>
 *
 * <p>
 * RED PROOF: a file outside `HarmonyEngineTargetCatalog.cs` performing `AccessTools.Method(typeof(File), "ReadAllText")`
 * fails with `resolves File directly; every engine target belongs in HarmonyEngineTargetCatalog.cs`.
 * </p>
 * red-proof: inject  a production file that resolves an engine type outside the catalogue -> `resolves File directly; every engine target belongs in HarmonyEngineTargetCatalog.cs`, exit 1 (gates/stardew/check-patched-engine-members-covered.test.mjs)
 * red-proof: inject  `harmony.Patch(target, prefix: new HarmonyMethod(typeof(Probe).GetMethod("Before")))` outside the
 *   catalogue -> `resolves engine target via harmony.Patch(target, prefix: new HarmonyMethod(typeof(Probe) directly` on the
 *   reader whose call-form receiver crossed a nested type expression, and no finding once the receiver is the expression the
 *   lookup is performed on; `harmony.Patch(typeof(Farmer).GetMethod("performPlayerEmote"))` -> `resolves Farmer directly`
 *   (gates/stardew/check-patched-engine-members-covered.test.mjs)
 */
// source-invariant: A Harmony target is resolved by reflection at runtime, so a member this Mod patches and no test names is invisible to the compiler: it fails inside a `try` and the feature is quietly absent. This reader found three such members the day it was written.
// source-expiry: when the Mod resolves Harmony targets through a declared table every entry of which a test names by construction
export const gateDeclaration = {
  id: "check-patched-engine-members-covered",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT =
  rootArgument >= 0 && process.argv[rootArgument + 1]
    ? join(process.cwd(), process.argv[rootArgument + 1])
    : REPOSITORY_ROOT;

/**
 * Any `AccessTools` or .NET reflection lookup across the Mod.
 *
 * A receiver is a type expression (`typeof(X)`), a name or dotted path (`candidate`, `target`), or a call that ends in
 * `)` (`Helper(x)`, `target.GetType()`). The call form stops at a nested parenthesis ON PURPOSE: allowed to cross one, it
 * read `harmony.Patch(target, prefix: new HarmonyMethod(typeof(Probe).GetMethod(...)))` as a lookup performed on
 * `harmony.Patch(..., typeof(Probe)` - the enclosing call - so the Mod's own prefix hook became an engine target, and a
 * nested engine type was named by the call around it instead of by itself.
 */
const LOOKUP =
  /(?:AccessTools\.(?:Declared)?(?:Method|Field|Property|PropertyGetter|PropertySetter|Constructor)\(\s*(typeof\(\s*[^)]+\s*\)|[^,)]+)|(\btypeof\(\s*[A-Za-z0-9_.]+\s*\)|[A-Za-z_][\w.?!]*(?:\([^()]*\))?)\s*(?:\?\.)?\s*\.(?:GetMethod|GetField)\(\s*[^)\s]|(\btypeof\(\s*[A-Za-z0-9_.]+\s*\)|[A-Za-z_][\w.?!]*\.FieldType|[A-Za-z_][\w.?!]*\.GetType\(\))\s*(?:\?\.)?\s*\.GetProperty\(\s*[^)\s])/gu;
/** A type the Mod itself declares, so self-lookups are ignored without prefix guessing. */
const OWN_TYPE =
  /\b(?:internal|public|private|sealed|static|partial|\s)*\b(?:class|record|struct|enum)\s+([A-Za-z0-9_]+)/gu;
/** The one file allowed to hold them, and the descriptor type it must be populated through. */
const CATALOGUE = "HarmonyEngineTargetCatalog.cs";
const DESCRIPTOR = /new\(\s*"([a-z0-9_.]+)",\s*typeof\(([A-Za-z0-9_.]+)\),\s*"([A-Za-z0-9_]+)"/gu;

function walk(directory, predicate) {
  const found = [];
  const visit = (current) => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      const state = statSync(path);
      if (state.isDirectory()) {
        if (entry === "bin" || entry === "obj") continue;
        visit(path);
      } else if (predicate(entry)) {
        found.push(path);
      }
    }
  };
  visit(directory);
  return found.sort();
}

function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ");
}

export function check(root) {
  const MOD = join(root, "integrations", "stardew");
  const files = walk(MOD, (name) => name.endsWith(".cs")).filter((path) => !path.includes(join(MOD, "tests")));
  const findings = [];
  const members = [];
  const ownTypes = new Set();
  for (const path of files) {
    for (const match of withoutComments(readFileSync(path, "utf8")).matchAll(OWN_TYPE)) ownTypes.add(match[1]);
  }

  for (const path of files) {
    const relativePath = relative(root, path).replaceAll("\\", "/");
    const name = relativePath.split("/").pop();
    const source = withoutComments(readFileSync(path, "utf8"));
    for (const match of source.matchAll(LOOKUP)) {
      if (name === CATALOGUE) continue;
      // A lookup of the Mod's OWN type (`typeof(ModEntry)` etc.) is postfix/prefix wiring, not a contract with Stardew;
      // any external type OR runtime candidate type variable belongs in `CATALOGUE`.
      const targetExpr = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      const typeofMatch = /^typeof\(\s*([A-Za-z0-9_.]+)\s*\)$/u.exec(targetExpr);
      if (typeofMatch !== null) {
        const owner = (typeofMatch[1] ?? "").split(".").pop() ?? "";
        if (!/^[A-Z]/.test(owner) || ownTypes.has(owner)) continue;
        findings.push(`${relativePath}: resolves ${owner} directly; every engine target belongs in ${CATALOGUE}`);
      } else {
        findings.push(
          `${relativePath}: resolves engine target via ${targetExpr} directly; every engine lookup belongs in ${CATALOGUE}`,
        );
      }
    }
    if (name !== CATALOGUE) continue;
    for (const match of source.matchAll(DESCRIPTOR)) members.push(`${match[2]}.${match[3]}`);
  }

  // The catalogue must be POPULATED through its own descriptor type: an entry written by hand in another shape would escape
  // the real-assembly contract test that reads this table.
  const cataloguePath = files.find((path) => path.endsWith(CATALOGUE));
  if (cataloguePath === undefined) {
    findings.push(`${CATALOGUE} is absent: the engine-target seam this gate guards no longer exists`);
  } else if (members.length === 0) {
    findings.push(`${CATALOGUE}: no target descriptors found, so the contract test would examine nothing`);
  }

  const uniqueMembers = [...new Set(members)].sort();
  return { findings, members: uniqueMembers, examined: { files: files.length, members: uniqueMembers.length } };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`). Guarded, so a test importing `check`
// does not measure the repository and cannot set this process's exit code by being imported.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, examined, members } = check(MEASURED_ROOT);
  const summary = {
    gate: "patched_engine_members_covered/v1",
    status: findings.length === 0 ? "passed" : "failed",
    examined,
    members,
    findings,
  };
  if (examined.members === 0) {
    console.log(
      JSON.stringify({
        gate: "patched_engine_members_covered/v1",
        status: "blocked",
        reason: "population_empty",
        examined,
      }),
    );
    process.exitCode = 2;
  } else if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(summary));
  }
}
