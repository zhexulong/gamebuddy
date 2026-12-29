/**
 * The other HUMAN PLAYERS, on the per-turn world line.
 *
 * <p>
 * THE FACT THIS FILE EXISTS FOR. `<world-state>` covered crops, weeds, objects, chests, animals, villagers, buildings and
 * ground, and nothing in it was the person standing next to her: `Game1.otherFarmers` was never read, so a co-op session
 * with a human at (33,17), facing left with a watering can in hand, was indistinguishable from an empty farm. This file
 * drives the real composer (`composeWorldState`) over the wire shape the Mod publishes, so what it asserts is the line the
 * model reads rather than a rendering written for the test.
 * </p>
 *
 * <p>
 * AND WHAT THE FAMILY NO LONGER IS - a RECORDED LOSS, NOT A DRIFTED READER. This file was written when the family was
 * perception-only: "no published action takes a human player as its target, so a row carries no address". That premise
 * ENDED on purpose (`cb051b1f8`): `playerId` is `Farmer.UniqueMultiplayerID`, `offer_gift_to_player` publishes
 * `expectedPlayerId` and copies exactly that property, and the wire states it where the family is published
 * (`$defs.snapshot.properties.otherFarmers`: "this family has an address, not only a fact"). So the assertion this file
 * used to carry - no field of the row ends in `Id` - was NOT re-pointed. "A row carries no address" is simply false
 * now, and an assertion relaxed until it passes would have recorded nothing at all.
 * </p>
 *
 * <p>
 * WHAT REPLACED IT, and it is a property rather than a relaxation: the row's address and the action's argument are ONE
 * fact with ONE owner. The last test below holds `$defs.otherFarmer`'s own `*Id` fields against the surface's own
 * `addressingDeclarations` derivation - an address the row publishes must be an argument some published action
 * declares, every action declaring it must name THIS family as the one that supplies it, and any `*Id` the row carries
 * that no action declares is red with the field named. That derivation lives in
 * `stardew-addressing-arguments.test-support.ts` and is shared with `stardew-observation-budget-reachability.test.ts`,
 * which holds the other half of the same fact (no elision may remove an address from an addressable row), so the
 * prefix rule has one home instead of two spellings.
 * </p>
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { composeWorldState } from "./fact-brief.js";
import { FARMER_DOING_WORDS, FARMER_FACING_WORDS, TARGET_FAMILY_LABELS } from "./game-world-vocabulary.js";
import { PLAYER_DOING_VALUES } from "./player-state-policy.js";
import type { Snapshot } from "./extensions/stardew/bridge/protocol.js";
import { type ActionSurfaceCatalog, addressingDeclarations } from "./stardew-addressing-arguments.test-support.js";

/**
 * The wire's declarations this file reads: a row definition's properties, and a snapshot family's own row reference.
 *
 * One type for both because `$defs` holds both shapes - `snapshot` points at its families through `items.$ref`, and
 * each family definition carries the `properties` the row is made of.
 */
type SchemaDefinition = Readonly<{
  properties?: Readonly<Record<string, Readonly<{ items?: Readonly<{ $ref?: string }> }>>>;
  items?: Readonly<{ $ref?: string }>;
}>;

const WIRE_SCHEMA: Readonly<{ $defs: Readonly<Record<string, SchemaDefinition>> }> = JSON.parse(
  readFileSync(new URL("../../protocol/bridge-v1.schema.json", import.meta.url), "utf8"),
);

/** The generated catalogue: the one place an action states its own arguments and the family that supplies its target. */
const ACTION_SURFACE: ActionSurfaceCatalog = JSON.parse(
  readFileSync(
    new URL(
      "../../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

/** The snapshot family this file is about: the wire's field, an action's `targetFamily`, and the label table's key. */
const FAMILY = "otherFarmers";

/**
 * The family's row, resolved through the reference the wire publishes for the family itself.
 *
 * Through the reference rather than by the definition's own name, because `otherFarmers` (the snapshot field an action
 * names as its target) and `otherFarmer` (the definition) are two spellings of one family, and only the first is the
 * one a published action can name. Resolving it here keeps the family name above the only spelling this file states.
 */
function familyRow(family: string): Readonly<Record<string, unknown>> {
  const reference = WIRE_SCHEMA.$defs.snapshot?.properties?.[family]?.items?.$ref;
  if (reference === undefined)
    throw new Error(`the wire publishes no row of the family \`${family}\`, so nothing below has a shape to hold`);
  return WIRE_SCHEMA.$defs[reference.slice(reference.lastIndexOf("/") + 1)]?.properties ?? {};
}

/** The wire's own declaration of the family's row: the shape every assertion below is measured against. */
const OTHER_FARMER_ROW = familyRow(FAMILY);

/** Row property -> every published argument that names it, and the family each of those actions declares. */
const ADDRESSING_DECLARATIONS = addressingDeclarations(ACTION_SURFACE);

/** The label this file holds to the row shape, read from the one table the renderer prints families from. */
const LABEL = TARGET_FAMILY_LABELS[FAMILY] ?? "";

/** The one row the fixtures publish: a human one tile away, facing left, holding a watering can, mid-swing. */
const BESIDE_HER = Object.freeze({
  location: "Farm",
  x: 33,
  y: 17,
  name: "阿明",
  facing: "left" as const,
  heldQualifiedItemId: "(T)WateringCan",
  heldDisplayName: "洒水壶",
  doing: "using_tool" as const,
  emote: "none" as const,
  caughtDisplayName: "none",
});

/** The smallest snapshot the composer accepts, so each case varies only the family under test. */
const BASE: Snapshot = {
  revision: 12,
  location: "Farm",
  discoveryRadius: 6,
  tile: { x: 32, y: 17 },
  stamina: 250,
  health: 100,
  actionable: true,
  capabilities: [],
  catalogRevision: 3,
  enabledActionIds: [],
  presentationLocale: "zh-CN",
  exhausted: false,
  timeOfDay: 900,
  dayOfMonth: 3,
  seasonIndex: 0,
  year: 1,
  weather: "sunny",
} as unknown as Snapshot;

/** The block the model is handed for one snapshot: the real composer, not a rendering written for this test. */
function blockOf(snapshot: Snapshot): string {
  return composeWorldState({
    snapshot,
    revision: snapshot.revision,
    ageTurns: 0,
    ageMs: 0,
    contentAgeMs: 0,
  });
}

test("a human standing beside her reaches the world line with every fact the engine answered", () => {
  const block = blockOf({ ...BASE, otherFarmers: [BESIDE_HER], otherFarmersOmitted: 0 } as unknown as Snapshot);

  // The label first: the row is printed under a word that says what it is and what it is not.
  assert.ok(LABEL.length > 0, "the family must have a label, or the row reaches the line under no name at all");
  assert.match(block, new RegExp(`${LABEL} \\(33,17\\)`, "u"), `the row names the tile the human stands on: ${block}`);
  // Position, name, facing, held thing, what they are doing - the five halves of the row.
  assert.ok(block.includes("阿明"), `the row names the player: ${block}`);
  assert.ok(block.includes(`朝向 ${FARMER_FACING_WORDS.left}`), `the row says which way they look: ${block}`);
  assert.ok(block.includes("拿 洒水壶"), `the row says what they hold: ${block}`);
  assert.ok(block.includes(`在做 ${FARMER_DOING_WORDS.using_tool}`), `the row says what they are doing: ${block}`);
  // The world line's own shape: the family costs one segment of the paragraph, not a block of its own.
  assert.equal(
    block.split("\n").filter((line) => line.startsWith(LABEL)).length,
    1,
    `the family prints once: ${block}`,
  );
});

test("empty hands are told apart from a hand that was not measured", () => {
  const empty = blockOf({
    ...BASE,
    otherFarmers: [{ ...BESIDE_HER, heldQualifiedItemId: "none", heldDisplayName: "none", doing: "idle" }],
    otherFarmersOmitted: 0,
  } as unknown as Snapshot);
  assert.equal(empty.includes("空手"), true, `a measured "no item in hand" prints as a fact: ${empty}`);
  assert.equal(
    empty.includes(`在做 ${FARMER_DOING_WORDS.idle}`),
    true,
    `and a body all four predicates answered no about: ${empty}`,
  );

  // A row whose doing was NOT measured prints the word for that, never the idle claim.
  const unmeasured = blockOf({
    ...BASE,
    otherFarmers: [{ ...BESIDE_HER, doing: "not_measured" }],
    otherFarmersOmitted: 0,
  } as unknown as Snapshot);
  assert.equal(
    unmeasured.includes(`在做 ${FARMER_DOING_WORDS.not_measured}`),
    true,
    `a fact the engine could not answer says so: ${unmeasured}`,
  );
});

test("a human across the farm is withheld AND counted, so the line never says nobody is here", () => {
  // The window published no row and counted the one it withheld - the state a companion must not read as "I am alone".
  const block = blockOf({ ...BASE, otherFarmers: [], otherFarmersOmitted: 1 } as unknown as Snapshot);

  assert.match(
    block,
    new RegExp(`${LABEL} 这一带没有（Mod 那边还有 1 处没发出来）`, "u"),
    `the withheld farmer is a sentence with a number, not silence: ${block}`,
  );
  assert.equal(
    block.includes(`这一带没有：${LABEL}`),
    false,
    `and it is not also listed as a family with nothing in it: ${block}`,
  );

  // The other zero: a family the observation did not carry at all is NOT measured, and prints nothing at all.
  const absent = blockOf({ ...BASE } as unknown as Snapshot);
  assert.equal(absent.includes(LABEL), false, `an unmeasured family stays silent: ${absent}`);
});

test("the label names nearby humans factually, over the facts the row declares", () => {
  assert.equal(LABEL, "旁边的人");
  assert.doesNotMatch(
    LABEL,
    /不是目标|不能把他当作动作目标|不是动作的目标/u,
    `world state label should stay factual without target-refusal disclaimers: ${LABEL}`,
  );
  // And the facts the label promises are the facts the row declares: position, facing, held thing, what they are doing.
  for (const field of ["x", "y", "name", "facing", "heldQualifiedItemId", "heldDisplayName", "doing", "emote"])
    assert.ok(field in OTHER_FARMER_ROW, `the row the label is printed over declares ${field}`);

  const emoting = blockOf({
    ...BASE,
    otherFarmers: [{ ...BESIDE_HER, doing: "emoting", emote: "heart" }],
    otherFarmersOmitted: 0,
  } as unknown as Snapshot);
  assert.ok(
    emoting.includes(`在做 ${FARMER_DOING_WORDS.emoting}（heart）`),
    `active emote kind reaches world state: ${emoting}`,
  );
});

/**
 * The row's ADDRESSES: a field ending in `Id` that does not name the thing in that farmer's hand.
 *
 * `heldQualifiedItemId` is a fact about the row's CONTENTS - the qualified item id of the item that player holds, spelled
 * in the item vocabulary every family shares - and it names an item rather than the row. An address names the row, which
 * is what lets a published action be dispatched at it; the same distinction is why `expectedQualifiedItemId` and
 * `chestId` are copyable ids but not the address of the family their action names.
 *
 * So this is the ROW side of the crossing, and deliberately not "every argument the family's own actions declare":
 * `offer_gift_to_player` also takes `expectedQualifiedItemId`, which names the item she offers out of her own pack, and a
 * pack slot is not a row of this family. The row's own `*Id` fields are the only population that can be held to an
 * address, and the surface side is what that population is held to.
 */
const ROW_ADDRESSES = Object.keys(OTHER_FARMER_ROW)
  .filter((field) => /Id$/u.test(field) && !field.startsWith("held"))
  .sort();

test("the row's address and the published action's argument are one fact with one owner", () => {
  assert.ok(
    ROW_ADDRESSES.length > 0,
    `\`${FAMILY}\` publishes no address, so no published action can be dispatched at a human and the row is a ` +
      `perception fact again (fields: ${Object.keys(OTHER_FARMER_ROW).join(", ")})`,
  );

  const problems: string[] = [];
  for (const address of ROW_ADDRESSES) {
    const declarations = ADDRESSING_DECLARATIONS.get(address) ?? [];
    // THE NEGATIVE HALF. A `*Id` the row publishes and no action declares is an identifier the model is handed and cannot
    // spend: a second name for something, or a name for nothing. The message names the field.
    if (declarations.length === 0) {
      problems.push(
        `\`${FAMILY}\` publishes \`${address}\`, and no published action declares it. A \`*Id\` on a row is a name the ` +
          `model can only COPY, so a property nothing takes is an identifier it is handed and cannot spend: either a ` +
          `published action takes it as its \`expected*\` argument, or the row must not publish it`,
      );
      continue;
    }
    // THE POSITIVE HALF, and it is not the same as "declared": the action that takes the address must say THIS family
    // supplies it, or the row and the argument are one fact with two owners - an argument pointing at one family's rows
    // and an address published by another's.
    for (const declaration of declarations) {
      if (declaration.family === FAMILY) continue;
      problems.push(
        `\`${declaration.actionId}\` declares \`${declaration.argument}\` for \`${address}\`, and declares ` +
          `${declaration.family === null ? "no targetFamily at all" : `\`${declaration.family}\` as the family that supplies it`}. ` +
          `\`${FAMILY}\` is the family whose rows carry \`${address}\`, so the argument and the row would be two facts ` +
          `with two owners`,
      );
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

test("every closed doing value has one natural Chinese gloss and renders on the world line", () => {
  assert.deepEqual(
    Object.keys(FARMER_DOING_WORDS).sort(),
    [...PLAYER_DOING_VALUES].sort(),
    "FARMER_DOING_WORDS must be the total record over PLAYER_DOING_VALUES",
  );
  const glosses = PLAYER_DOING_VALUES.map((doing) => FARMER_DOING_WORDS[doing]);
  for (const doing of PLAYER_DOING_VALUES) {
    const gloss = FARMER_DOING_WORDS[doing];
    assert.ok(
      gloss.length > 0 && /[\u4e00-\u9fff]/u.test(gloss),
      `${doing}: expected a natural Chinese gloss, got ${gloss}`,
    );
    assert.notEqual(gloss, doing, `${doing}: the gloss must not repeat the wire token`);
  }
  assert.equal(new Set(glosses).size, glosses.length, "two doings must not share one gloss");

  for (const doing of PLAYER_DOING_VALUES) {
    const block = blockOf({
      ...BASE,
      otherFarmers: [{ ...BESIDE_HER, doing, emote: "none", caughtDisplayName: "none" }],
      otherFarmersOmitted: 0,
    } as unknown as Snapshot);
    assert.ok(
      block.includes(`在做 ${FARMER_DOING_WORDS[doing]}`),
      `${doing} reaches the world line through its gloss: ${block}`,
    );
  }
});
