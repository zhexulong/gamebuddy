// source-invariant: the occupant words a tile publishes are declared in `TileOccupantKind.cs` and nowhere the Host can
// import - the wire publishes a string, not a union - so this file reads that declaration's own table instead of retyping
// it. The relation it checks (which action clears which word) is declared once on this side.
// source-expiry: when the wire publishes the occupant vocabulary and each action's clearing declaration (round-trip
// conformance in `gates/stardew/`), the population moves into the generated contract and this reading goes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  clearingActionsOf,
  OCCUPANT_CLEARING_ACTIONS,
  occupantClearingFromSurface,
  occupantClearingPairs,
  resolveActionSurfaceContractPath,
} from "./stardew-occupant-clearing.js";

/**
 * THE OCCUPANT-TO-VERB RELATION IS ONE DECLARATION, AND IT IS HELD TO THE TWO THINGS IT NAMES.
 *
 * <p>
 * MEASURED (`multiplayer-loop-1d1b05d0`): `sweep_scythe` was handed a `twig` and refused four times in a row, every answer
 * naming `remove_placed_item` and then a parenthetical list of the other clearing verbs - which a twig is not in. The
 * relation was prose inside one refusal, so the plan compiler could not read it and the model was taught a list.
 * </p>
 * <p>
 * BOTH HALVES HAVE AN OWNER. An occupant word is one `TileOccupantKind` publishes, and an action id is one the surface
 * publishes as a plan step; this file derives both populations from those declarations rather than listing them a second
 * time. What it cannot derive is which action clears which word - the wire publishes no clearing declaration - so that
 * half is the declaration under test, and its proof is the run's own refusal text below.
 * </p>
 */
const hostRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const repositoryRoot = resolve(hostRoot, "..");
const readHost = (relative: string): string => readFileSync(resolve(hostRoot, "src", relative), "utf8");
const readRepository = (relative: string): string => readFileSync(resolve(repositoryRoot, relative), "utf8");

/** `public const string Stone = "stone";` -> `{ Stone: "stone" }`, comments stripped so a quoted word is not a word. */
function occupantConstants(source: string): ReadonlyMap<string, string> {
  const code = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  const constants = new Map<string, string>();
  for (const match of code.matchAll(/\bconst\s+string\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"/gu))
    constants.set(match[1]!, match[2]!);
  return constants;
}

/** Every word the Mod's `Published` table names, resolved through the constants that declare them. */
function publishedOccupantWords(source: string): readonly string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  const table = /\bPublished\s*=\s*new\[\]\s*\{([\s\S]*?)\};/u.exec(code)?.[1];
  assert.ok(table !== undefined, "the Mod's own `Published` table must be readable from its vocabulary file");
  const constants = occupantConstants(source);
  const words: string[] = [];
  for (const name of table
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)) {
    const word = constants.get(name);
    assert.ok(word !== undefined, `TileOccupantKind.Published names ${name}, which must have a declared value`);
    words.push(word);
  }
  return words;
}

/** The action ids the surface publishes as plan steps: the population an occupant's clearer must belong to. */
function publishedActionIds(): readonly string[] {
  const surface = JSON.parse(
    readRepository("integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
  ) as { actions: readonly Readonly<{ actionId: string; kind: string; lifecycle: string }>[] };
  return surface.actions
    .filter((action) => action.kind !== "read_only" && action.lifecycle !== "draft")
    .map((action) => action.actionId);
}

test("the relation is derived from the generated action-surface contract, and a synthetic clearing declaration works without an edit here", () => {
  const surface = JSON.parse(
    readRepository("integrations/stardew/action-development/contracts/generated/action-surface.v1.json"),
  ) as { actions: readonly Readonly<{ actionId: string; clears?: readonly string[] }>[] };
  assert.deepEqual(
    OCCUPANT_CLEARING_ACTIONS,
    occupantClearingFromSurface(surface.actions),
    "the loaded relation must be the artifact's own `clears` projection, not a second table",
  );
  const synthetic = occupantClearingFromSurface([
    { actionId: "cut_weeds", clears: ["mystic_moss"] },
    { actionId: "chop_tree", clears: ["mystic_moss", "tree"] },
  ]);
  assert.deepEqual(synthetic, [
    { occupant: "mystic_moss", actions: ["cut_weeds", "chop_tree"] },
    { occupant: "tree", actions: ["chop_tree"] },
  ]);
});

test("every occupant the relation names is one the Mod publishes, and every verb is a published plan step", () => {
  const words = new Set(publishedOccupantWords(readRepository("integrations/stardew/src/Core/TileOccupantKind.cs")));
  const actions = new Set(publishedActionIds());
  assert.ok(words.size > 0, "examined 0 occupant words: the vocabulary file was not read, so nothing would be checked");
  assert.ok(actions.size > 0, "examined 0 published actions: the surface artifact was not read");
  const faults: string[] = [];
  for (const entry of OCCUPANT_CLEARING_ACTIONS) {
    if (!words.has(entry.occupant))
      faults.push(`${entry.occupant} is not a word TileOccupantKind publishes, so no tile can carry it`);
    if (entry.actions.length === 0)
      faults.push(`${entry.occupant} names no clearer, which is the silence this declaration replaces`);
    for (const action of entry.actions)
      if (!actions.has(action))
        faults.push(`${entry.occupant} names ${action}, which is not a plan step the surface publishes`);
  }
  assert.deepEqual(faults, [], faults.join("\n"));
});

test("the relation states each occupant once, and the pair line covers each action once", () => {
  const occupants = OCCUPANT_CLEARING_ACTIONS.map((entry) => entry.occupant);
  assert.deepEqual(
    occupants.filter((occupant, index) => occupants.indexOf(occupant) !== index),
    [],
    "an occupant declared twice is two answers to one question",
  );
  // EVERY ACTION THE DECLARATION NAMES APPEARS EXACTLY ONCE in the bounded pair line, which is why the line can stand in
  // for the declaration inside a sentence without growing with the tree phases and the nine clump words.
  const actions = [...new Set(OCCUPANT_CLEARING_ACTIONS.flatMap((entry) => entry.actions))];
  const pairs = occupantClearingPairs().split(", ");
  assert.equal(pairs.length, actions.length, `one pair per action: ${occupantClearingPairs()}`);
  for (const action of actions)
    assert.equal(
      pairs.filter((pair) => pair.endsWith(` -> ${action}`)).length,
      1,
      `${action} is stated once in ${occupantClearingPairs()}`,
    );
});

test("a twig is cleared by clear_twig and no other verb is named for it", () => {
  // THE MEASURED MISWRITE, as the run wrote it: `sweep_scythe` at a twig. The scythe is not a clearer of anything the
  // declaration answers here, and a twig's own clearer is the axe branch (`clear_twig`), which is the action the
  // Mod's refusals published beside the occupant.
  assert.deepEqual(clearingActionsOf("twig"), ["clear_twig"]);
  assert.deepEqual(clearingActionsOf("sweep_scythe"), [], "an action id is not an occupant word, and has no clearer");
  assert.equal(occupantClearingPairs().includes("twig -> clear_twig"), true);
  // A WORD NOTHING PUBLISHED OPENS ANSWERS EMPTY rather than inventing a step: the Mod declares those words and the reason
  // it keeps them standing (`TileOccupantKind.Unclearable`), so an empty answer is a fact a reader can stop on.
  assert.deepEqual(clearingActionsOf("bush"), []);
  assert.deepEqual(clearingActionsOf("none"), [], "the free-tile word is not an occupant, so no action clears it");
});

test("the contract resolves from the installed generation layout, not only from a repository checkout", () => {
  // rc.86 shipped without this: the packaged Host exited at module load with
  // `stardew_occupant_clearing_contract_unreadable` because the only candidate was a repository path that an
  // installed generation does not have. The generation now carries the contract beside its compiled modules.
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-occupant-clearing-"));
  try {
    const moduleDir = join(root, "extensions", "stardew");
    mkdirSync(moduleDir, { recursive: true });
    const contractDir = join(root, "integrations", "stardew", "action-development", "contracts", "generated");
    mkdirSync(contractDir, { recursive: true });
    const contract = join(contractDir, "action-surface.v1.json");
    writeFileSync(contract, JSON.stringify({ schema: "gamebuddy-action-descriptors/v1", actions: [] }));
    const moduleUrl = pathToFileURL(join(moduleDir, "stardew-occupant-clearing.js")).href;
    assert.equal(resolveActionSurfaceContractPath(moduleUrl), contract);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the source of the relation is this declaration, not a second reading of the remedy's own prose", () => {
  // The refusal table must not carry a verb list of its own: the measured defect WAS a list inside one refusal, and a list
  // that came back there would agree with nothing.
  const remedy = readHost("extensions/stardew/stardew-action-remedy.ts");
  assert.equal(
    /till_soil, chop_tree, break_rock, break_resource_clump/u.test(remedy),
    false,
    "the clearing verbs belong to the declaration, not to a sentence in the refusal table",
  );
  assert.equal(
    remedy.includes("clearingActionsOf"),
    true,
    "the refusal table reads the relation instead of restating it",
  );
});
