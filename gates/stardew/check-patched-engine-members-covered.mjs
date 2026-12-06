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
 * THE POPULATION IS DERIVED from the source: every `AccessTools.Method/Field/Property(typeof(X), "name"` site in the Mod's
 * production files, where `X` is an ENGINE type (not one of the Mod's own types - a postfix that names itself is not a
 * contract with Stardew). Nothing here lists members by hand.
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
const LOOKUP = /AccessTools\.(?:Method|Field|Property)\(\s*typeof\(\s*([A-Za-z0-9_.]+)\s*\)\s*,\s*"([A-Za-z0-9_]+)"/gu;
/** A type the Mod itself declares, by the file that declares it: those lookups are wiring, not a game contract. */
const OWN_TYPE = /\b(?:internal|public|private|sealed|static|partial|\s)*\b(?:class|record|struct|enum)\s+([A-Za-z0-9_]+)/gu;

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

export function check(root) {
  const MOD = join(root, "integrations", "stardew");
  const TESTS = join(MOD, "tests");
  const productionFiles = walk(MOD, (name) => name.endsWith(".cs") && !relative(MOD, join(MOD, "tests")).startsWith(".."))
    .filter((path) => !path.includes(`${join(MOD, "tests")}`));
  const testFiles = walk(TESTS, (name) => name.endsWith(".cs"));
  // COMMENTS AND STRING LITERALS OUT: MEASURED BY REVIEW 2026-12-06 - a test whose only mention of a member was a comment
// satisfied this gate, and a comment is a sentence, not a test.
const withoutComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//gu, " ")
    .replace(/\/\/[^\n]*/gu, " ");
const testText = testFiles.map((path) => withoutComments(readFileSync(path, "utf8"))).join("\n");

  const ownTypes = new Set();
  for (const path of productionFiles) {
    for (const match of readFileSync(path, "utf8").matchAll(OWN_TYPE)) ownTypes.add(match[1]);
  }

  const findings = [];
  const examinedMembers = [];
  for (const path of productionFiles) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(LOOKUP)) {
      const [, owner, member] = match;
      const bareOwner = owner.split(".").pop() ?? owner;
      if (ownTypes.has(bareOwner)) continue;
      if (examinedMembers.some((entry) => entry.member === member && entry.owner === bareOwner)) continue;
      examinedMembers.push({ owner: bareOwner, member });
      // OWNER.MEMBER OR THE QUOTED NAME: a bare `Draw` or `Update` collides with every test in the tree, which is the hole the
    // first version had - the mention has to be the engine member, not a word that happens to appear.
    const named =
      new RegExp(`\\b${bareOwner}\\.${member}\\b`, "u").test(testText) ||
      new RegExp(`"${member}"`, "u").test(testText);
      if (!named) {
        findings.push(
          `${relative(root, path).replaceAll("\\", "/")}: patches ${bareOwner}.${member}, which no test names`,
        );
      }
    }
  }

  return { findings, examined: { files: productionFiles.length, testFiles: testFiles.length, members: examinedMembers.length }, members: examinedMembers.map((entry) => `${entry.owner}.${entry.member}`).sort() };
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
