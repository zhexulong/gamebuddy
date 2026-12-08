/**
 * The falsifiers for `check-player-state-scope-policy.mjs`.
 *
 * Every case points the gate at a COPY of the files it reads and changes one thing - or hands it a synthetic policy -
 * so what is measured is the gate's own reading, not a re-implementation of it. The claims under test:
 *
 *   1. THE TREE IS FULLY CLASSIFIED, and the population comes from the two declarations that put a field on the wire
 *      rather than from a list here: the key list `isOtherFarmerFact` accepts and the Mod's `BridgeOtherFarmerTarget`
 *      parameters.
 *   2. A FIELD NOBODY CLASSIFIED IS NAMED. Adding an unclassified member to either declaration is
 *      `unclassified_player_field:<field>` - the defect the next player-state field arrives as.
 *   3. A MOMENT OR A PRIVATE FACT IN THE PER-TURN BLOCK IS NAMED, by member and by file:
 *      `restricted_player_field_reaches_the_passive_block:hatDisplayName:host/src/game-world-vocabulary.ts` is the
 *      "compliment the same straw hat every morning" defect, injected into the real renderer.
 *   4. A PRIVATE FAMILY ON THE WIRE IS NAMED, by member and by spelling:
 *      `private_player_family_on_the_wire:continuous_stamina:stamina` is the wallhack defect.
 *   5. A POLICY MEMBER NOTHING PUBLISHES IS NAMED rather than silently tolerated.
 *   6. A TREE WHOSE DECLARATIONS CANNOT BE READ IS BLOCKED (exit 2), never green.
 *
 * red-proof: inject  a `redProofProbe` member added to the real `isOtherFarmerFact` key list in a copied tree ->
 *   `unclassified_player_field:redProofProbe` (this suite)
 * red-proof: inject  `hatDisplayName` read inside `otherFarmerSuffix` in a copied tree ->
 *   `restricted_player_field_reaches_the_passive_block:hatDisplayName:host/src/game-world-vocabulary.ts` (this suite)
 * red-proof: inject  `stamina` published as a `BridgeOtherFarmerTarget` parameter in a copied tree ->
 *   `private_player_family_on_the_wire:continuous_stamina:stamina` (this suite)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { auditPlayerStateScope, hostRowFields, modRowFields, wireName } from "./check-player-state-scope-policy.mjs";
import { PLAYER_STATE_POLICY } from "../../host/src/player-state-policy.ts";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const GATE = fileURLToPath(new URL("./check-player-state-scope-policy.mjs", import.meta.url));

/** The files the gate reads. A fixture is a copy of exactly these, so an injected defect is the only difference. */
const READ_FILES = Object.freeze([
  "host/src/protocol.ts",
  "host/src/game-world-vocabulary.ts",
  "host/src/fact-brief.ts",
  "protocol/bridge-v1.schema.json",
  "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs",
]);

/** A copied tree the gate can be pointed at. */
function fixtureTree(t) {
  const root = mkdtempSync(join(tmpdir(), "player-state-scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const relative of READ_FILES) {
    mkdirSync(join(root, dirname(relative)), { recursive: true });
    writeFileSync(join(root, relative), readFileSync(join(REPOSITORY_ROOT, relative)));
  }
  return root;
}

/** Replace `from` with `to` in one fixture file, asserting the splice landed so a stale case reds as itself. */
function splice(root, relative, from, to) {
  const path = join(root, relative);
  const source = readFileSync(path, "utf8");
  const present = from instanceof RegExp ? from.test(source) : source.includes(from);
  assert.ok(present, `the fixture no longer contains the text this case edits in ${relative}: ${String(from)}`);
  writeFileSync(path, source.replace(from, to));
}

/** The gate as a command, so the exit code is measured rather than read off the module. */
function runGate(root) {
  const result = spawnSync(process.execPath, [GATE, "--root", root], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const codes = (reading) => reading.violations.map((violation) => violation.code);

test("the real tree is fully classified, with the population derived from both wire declarations", () => {
  const reading = auditPlayerStateScope({ root: REPOSITORY_ROOT });
  assert.equal(reading.status, "passed", `findings: ${codes(reading).join(", ")}`);
  assert.ok(reading.examined.wireFields >= 9, `blocked: examined ${String(reading.examined.wireFields)} wire field(s)`);
  assert.ok(reading.examined.renderers === 2, "both passive renderers were scanned");
  assert.deepEqual(reading.notMeasured, [], "nothing the gate reads was missing from the real tree");
  // The two declarations are the population, and they agree on the nine members the family shipped with.
  const host = hostRowFields(readFileSync(join(REPOSITORY_ROOT, "host/src/protocol.ts"), "utf8"));
  const mod = modRowFields(
    readFileSync(join(REPOSITORY_ROOT, "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs"), "utf8"),
  );
  assert.ok(Array.isArray(host) && host.length > 0, "the Host's `isOtherFarmerFact` key list was read");
  assert.ok(Array.isArray(mod) && mod.length > 0, "the Mod's `BridgeOtherFarmerTarget` parameters were read");
  assert.deepEqual([...host].sort(), [...mod].sort(), "the two declarations name the same row fields");
});

test("a field added to either wire declaration and classified nowhere is named", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "host/src/protocol.ts",
    /("witnessedNpcEvents",\n\s*\]\))/u,
    '"witnessedNpcEvents",\n      "redProofProbe",\n    ])',
  );
  const reading = auditPlayerStateScope({ root });
  assert.ok(codes(reading).includes("unclassified_player_field:redProofProbe"), codes(reading).join(", "));
  assert.equal(runGate(root).status, 1, "the command exits 1 on an unclassified field");
});

test("a moment rendered into the per-turn block is named, by member and by file", (t) => {
  const root = fixtureTree(t);
  // The real renderer, with one restricted read spliced into `otherFarmerSuffix`'s body.
  splice(
    root,
    "host/src/game-world-vocabulary.ts",
    "function otherFarmerSuffix(candidate: Record<string, unknown>): string {\n  const parts: string[] = [];",
    "function otherFarmerSuffix(candidate: Record<string, unknown>): string {\n  const parts: string[] = [];\n  rowText(candidate.hatDisplayName);",
  );
  const reading = auditPlayerStateScope({ root });
  assert.ok(
    codes(reading).includes(
      "restricted_player_field_reaches_the_passive_block:hatDisplayName:host/src/game-world-vocabulary.ts",
    ),
    codes(reading).join(", "),
  );
});

test("a private family published as a row member is named, by member and by spelling", (t) => {
  const root = fixtureTree(t);
  splice(
    root,
    "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs",
    "    IReadOnlyList<BridgeOtherFarmerNpcEvent> WitnessedNpcEvents);",
    "    IReadOnlyList<BridgeOtherFarmerNpcEvent> WitnessedNpcEvents,\n    float Stamina);",
  );
  const reading = auditPlayerStateScope({ root });
  assert.ok(
    codes(reading).includes("private_player_family_on_the_wire:continuous_stamina:stamina"),
    codes(reading).join(", "),
  );
});

test("a policy member nothing publishes is named rather than tolerated", (t) => {
  const root = fixtureTree(t);
  const reading = auditPlayerStateScope({
    root,
    policy: Object.freeze([...PLAYER_STATE_POLICY, Object.freeze({ id: "shoesDisplayName", slot: "edge_diff_only" })]),
  });
  assert.ok(codes(reading).includes("player_policy_field_not_on_the_wire:shoesDisplayName"), codes(reading).join(", "));
});

test("a closed vocabulary the wire schema disagrees with is named", (t) => {
  const root = fixtureTree(t);
  splice(root, "protocol/bridge-v1.schema.json", /"low",\n\s+"exhausted",/u, '"exhausted",');
  const reading = auditPlayerStateScope({ root });
  assert.ok(codes(reading).includes("player_vocabulary_drift:staminaBand"), codes(reading).join(", "));
});

test("a tree whose declarations cannot be read is blocked, never green", (t) => {
  const root = fixtureTree(t);
  rmSync(join(root, "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs"));
  const result = runGate(root);
  assert.equal(result.status, 2, "a tree with no Mod row declaration has no population to judge");
  assert.match(`${result.stdout}${result.stderr}`, /player_state_scope_no_population/u);
});

test("the .NET camel-case mapping reads the names the Mod's serialiser writes", () => {
  assert.equal(wireName("HatDisplayName"), "hatDisplayName");
  assert.equal(wireName("HeldQualifiedItemId"), "heldQualifiedItemId");
  assert.equal(wireName("WitnessedNpcEvents"), "witnessedNpcEvents");
  assert.equal(wireName("X"), "x");
});
