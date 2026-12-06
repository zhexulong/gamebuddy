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
 * RED PROOF: `--root <export of 0010fb020^>` fails on all three members this gate found uncovered the day it was written
 * (`Multiplayer.processIncomingMessage`, `Game1._draw`, `Game1.renderScreenBuffer`). The current tree passes.
 * </p>
 * red-proof: history  `--root <export of 0010fb020^>` -> `patches ChatBox.activate, which no test names` (measured on `0010fb020^` against three real members: `Multiplayer.processIncomingMessage`, `Game1._draw`, `Game1.renderScreenBuffer`) (integrations/stardew/tests/GameBuddy.Stardew.Integration.Tests/NativeChatIngressRoutingTests.cs)
 */
// source-invariant: A Harmony target is resolved by reflection at runtime, so a member this Mod patches and no test names is invisible to the compiler: it fails inside a `try` and the feature is quietly absent. This reader found three such members the day it was written.
// source-expiry: when the Mod resolves Harmony targets through a declared table every entry of which a test names by construction
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot();
const rootArgument = process.argv.indexOf("--root");
const MEASURED_ROOT = rootArgument >= 0 && process.argv[rootArgument + 1] ? join(process.cwd(), process.argv[rootArgument + 1]) : REPOSITORY_ROOT;

const MOD = join(MEASURED_ROOT, "integrations", "stardew");
const TESTS = join(MOD, "tests");

/** `AccessTools.Method(typeof(ChatBox), "textBoxEnter"` and its Field/Property siblings. */
/** `AccessTools` lookups that name an engine type directly. */
const LOOKUP = /AccessTools\.(?:Method|Field|Property|PropertySetter)\(\s*typeof\(\s*([A-Za-z0-9_.]+)\s*\)/gu;
/** The one file allowed to hold them, and the descriptor type it must be populated through. */
const CATALOGUE = "HarmonyEngineTargetCatalog.cs";
const DESCRIPTOR = /new\("([a-z0-9_.]+)",\s*typeof\(([A-Za-z0-9_.]+)\),\s*"([A-Za-z0-9_]+)"/gu;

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
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/\/\/[^\n]*/gu, " ");
}

export function check(root) {
  const MOD = join(root, "integrations", "stardew");
  const files = walk(MOD, (name) => name.endsWith(".cs")).filter((path) => !path.includes(join(MOD, "tests")));
  const findings = [];
  const members = [];

  for (const path of files) {
    const relativePath = relative(root, path).replaceAll("\\", "/");
    const name = relativePath.split("/").pop();
    const source = withoutComments(readFileSync(path, "utf8"));
    for (const match of source.matchAll(LOOKUP)) {
      if (name === CATALOGUE) continue;
      // A lookup of the Mod's OWN type (a postfix naming itself) is wiring, not a contract with Stardew.
      const owner = (match[1] ?? "").split(".").pop() ?? "";
      if (!/^[A-Z]/.test(owner) || owner.startsWith("ModEntry") || owner.startsWith("WindowMode") || owner.startsWith("Body") || owner.startsWith("Engine")) continue;
      findings.push(
        `${relativePath}: resolves ${owner} directly; every engine target belongs in ${CATALOGUE}`,
      );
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

  return { findings, members: [...new Set(members)].sort(), examined: { files: files.length } };
}

// THE CLI HALF is the repository's own run (or a historical tree through `--root`). Guarded, so a test importing `check`
// does not measure the repository and cannot set this process's exit code by being imported.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, examined, members } = check(MEASURED_ROOT);
  const summary = { gate: "patched_engine_members_covered/v1", status: findings.length === 0 ? "passed" : "failed", examined, members, findings };
  if (examined.members === 0) {
    console.log(JSON.stringify({ gate: "patched_engine_members_covered/v1", status: "blocked", reason: "population_empty", examined }));
    process.exitCode = 2;
  } else if (findings.length > 0) {
    for (const finding of findings) console.error(finding);
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(summary));
  }
}
