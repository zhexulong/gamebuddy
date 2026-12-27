#!/usr/bin/env node
/**
 * Which engine VERBS has the product left unruled?
 *
 * <p>
 * Every other coverage gate in this directory counts something we already publish: `check-action-coverage` counts
 * dispatches of the action catalog, the state audit counts the engine's busy states, the property and collection
 * audits count nouns. None of them has a population that contains "a verb the engine offers and we never named", so a
 * verb can be missing for months and every gate stays green. That is not a hypothetical: measured `59547c67` the
 * companion crafted a Cherry Bomb (`craft_item` receipt `recipe=Cherry Bomb; output=(O)286`) and no action anywhere can
 * place one, so the copper went into an item she could never use - and nothing in this repository could say so.
 * </p>
 *
 * <h2>The population, and why it is these two methods</h2>
 * <p>
 * The engine dispatches an item's world-changing behaviour from two seams in `Object.cs`: `performUseAction` (use it
 * where you stand) and `placementAction` (put it into the world). Both branch over `QualifiedItemId` ids,
 * `Is*()`/`is*()` item-family predicates, item context tags, and item `Category` values, so the population is the ids
 * and condition branches those bodies actually dispatch on, read out of the decompiled tree - never a list kept here.
 * </p>
 *
 * <h2>What each id must say</h2>
 * <p>
 * Either `action` - the published action that performs this verb, which must exist in the generated action surface - or
 * `notAnAction` with one sentence of reason (a product decision, e.g. a bomb has no placement action because the
 * milestone does not open that gesture). An unmapped id fails the gate and names the item, so the next id the engine
 * adds arrives as a red line rather than as a bug six weeks later.
 * </p>
 *
 * <h2>Usage</h2>
 * <pre>
 *   node gates/stardew/check-stardew-verb-seams.mjs             # the real tree
 *   node gates/stardew/check-stardew-verb-seams.mjs --self-check
 * </pre>
 *
 * red-proof: `Object.placementAction` branches on `(O)286`/`(O)287`/`(O)288` and no action places a bomb ->
 * *          `verb_seam_unruled:(O)286`, `(O)287`, `(O)288` (measured 2026-12-06); its `Is*()` condition branches
 * *          without rulings -> `verb_seam_unruled:Is*` (measured 2026-12-27)
 */
// source-invariant: the two seam names are the engine's own method names in `StardewValley.Object`, and the item ids,
// `Is*()`/`is*()` predicate names, context tag names, and category values are read out of the decompiled bodies rather
// than listed by hand.
// source-expiry: retire this gate when `Object` stops carrying item behaviour in `performUseAction`/`placementAction`,
// or when the action surface publishes a placement verb so the ruling table has nothing left to decide. The tree read is
// `ref/external/StardewValleyDecompiled/**`; an absent tree answers `not_measured`, never a pass.

export const gateDeclaration = {
  id: "check-stardew-verb-seams",
  domain: "stardew",
  tier: "l0",
  kind: "totality",
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { blankCommentsAndStrings, braceEnd, withoutComments } from "../../tools/lib/gate-preamble.mjs";

const REPO_ROOT = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, "$1");
const OBJECT_CS = join(REPO_ROOT, "ref/external/StardewValleyDecompiled/Stardew Valley/StardewValley/Object.cs");
const ACTION_SURFACE = join(
  REPO_ROOT,
  "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

/** The two seams, and what each one means to a caller. */
export const VERB_SEAMS = Object.freeze([
  Object.freeze({ method: "public virtual bool performUseAction(GameLocation location)", verb: "use" }),
  Object.freeze({
    method: "public virtual bool placementAction(GameLocation location, int x, int y, Farmer who = null)",
    verb: "place",
  }),
]);

/**
 * One ruling per engine-dispatched item id, predicate branch, context tag, or category check.
 *
 * <p>
 * `action` names a published action; `notAnAction` is the product's own sentence about why the engine's verb has no
 * gesture in this milestone. Neither is a silent absence: any of these keys with no row here fails the gate by name.
 * </p>
 */
/**
 * The milestone's answer for the engine's other item verbs, written once because it is one decision.
 *
 * `#3648` fixes this milestone's scope at the action families it publishes (farming, foraging, movement, crafting,
 * machines, fishing); the engine's own `performUseAction`/`placementAction` arms for these ids have no gesture in that
 * set, and each is reachable only by a published action that does not exist yet. Writing the same sentence twenty-one
 * times would be twenty-one spellings of one decision; naming the constant says which decision it is.
 */
export const NOT_IN_THIS_MILESTONE =
  "the engine dispatches a use/place verb for this item and this milestone publishes no gesture for it: one decision for the " +
  "verbs outside the action families #3648 scopes, revisited row by row when one is opened";

export const VERB_RULINGS = Object.freeze({
  // The one family measured as a live dead end: she could craft a bomb (an ordinary crafting recipe) and nothing could
  // place it, so the copper it cost bought her nothing. It is an action now: `use_bomb` places the item through the
  // engine's own `placementAction` and reports `bomb_detonated` only when the engine's fuse ran out.
  "(O)286": Object.freeze({ action: "use_bomb" }),
  "(O)287": Object.freeze({ action: "use_bomb" }),
  "(O)288": Object.freeze({ action: "use_bomb" }),
  // The use seam's ten ids and the placement seam's non-explosive id arms. Ids only: this file does not invent item
  // names, and the id is what the engine branches on.
  "(O)79": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)261": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)681": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)688": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)689": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)690": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)842": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)879": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)886": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)911": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)297": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)368": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)369": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)419": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)710": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)805": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)893": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)894": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)895": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)913": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "(O)926": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  // The placement seam's `Is*()` item-family predicate branches, ruled against the published action surface:
  // `place_owned_object` handles bigCraftable/Furniture plus `IsSprinkler()`, `IsTapper()`, and `(BC)TextSign`;
  // `plant_sapling` handles wild tree seeds; `place_wood_fence` handles `(O)322` (other fence ids stay outside it).
  // `IsFloorPathItem`, `IsFruitTreeSapling`, and `IsTeaSapling` have no placement action in this milestone yet.
  IsSprinkler: Object.freeze({ action: "place_owned_object" }),
  IsTapper: Object.freeze({ action: "place_owned_object" }),
  IsTextSign: Object.freeze({ action: "place_owned_object" }),
  IsWildTreeSapling: Object.freeze({ action: "plant_sapling" }),
  IsFenceItem: Object.freeze({ action: "place_wood_fence" }),
  IsFloorPathItem: Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  IsFruitTreeSapling: Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  IsTeaSapling: Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  // `isSapling()` is the union of tea, wild-tree, and fruit-tree saplings (Object.cs:5975-5982), and its placement
  // branch (Object.cs:6888) handles all three. `plant_sapling` accepts only wild tree seeds (`IsWildTreeSeedItem`,
  // farmingconstructionactions.cs:907-909), already ruled under `IsWildTreeSapling`; tea and fruit-tree saplings have
  // no placement action in this milestone. Binding this composite guard to `plant_sapling` would claim refused families.
  isSapling: Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  // `performUseAction`'s book branches call `readBook(location)` for `base.Category == -102` / `-103`
  // (Object.cs:3471-3474). `use_item` only consumes edible objects through `Farmer.eatHeldObject`
  // (farmhandexecutioncontroller.machinesanimalsitemsactions.cs:426-453), and no published action reads a book.
  "category:-102": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  "category:-103": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  // `HasContextTag("sign_item")` (Object.cs:6585) is inside the bigCraftable/Furniture `else` branch
  // (Object.cs:6564), and `place_owned_object` admits every bigCraftable/Furniture stack
  // (`IsPlaceableOwnedObject`, farmhandexecutioncontroller.worldobjectactions.cs:1044-1046) while driving the same
  // native `Object.placementAction`.
  "tag:sign_item": Object.freeze({ action: "place_owned_object" }),
  // `torch_item` is checked in the ordinary-object branch at Object.cs:6244 (`HasBaseTag(...)`) and again in the
  // bigCraftable branch at Object.cs:6595. `place_owned_object` rejects ordinary objects (`IsPlaceableOwnedObject`
  // requires bigCraftable, Furniture, or `IsSprinkler()`), and no published action drives the ordinary-object torch
  // placement arm.
  "tag:torch_item": Object.freeze({ notAnAction: NOT_IN_THIS_MILESTONE }),
  // `Object.fertilizerCategory = -19` (Object.cs:221); `fertilize_tile` admits exactly that category
  // (`IsFertilizerItem`, farmingconstructionactions.cs:914-916) and drives `fertilizer.placementAction` (line 1285).
  "category:-19": Object.freeze({ action: "fertilize_tile" }),
  // `Object.SeedsCategory = -74` (Object.cs:205); `plant_seed` admits exactly that category
  // (`IsPlantableSeed`, farmingconstructionactions.cs:903-905) and drives `seed.placementAction` (line 876).
  "category:-74": Object.freeze({ action: "plant_seed" }),
});

const PREDICATE_CALL = /(?<![A-Za-z0-9_.])(?:this\.)?((?:Is|is)[A-Z][A-Za-z0-9_]*)\s*\(\s*\)/gu;
const CONTEXT_TAG_CALL = /(?<![A-Za-z0-9_.])(?:this\.)?HasContextTag\s*\(/gu;
const BASE_TAG_CALL = /(?<![A-Za-z0-9_.])ItemContextTagManager\.HasBaseTag\s*\(/gu;
const CATEGORY_CHECK = /(?<![A-Za-z0-9_.])(?:(?:this|base)\.)?Category\s*(?:==|!=)\s*(-?\d+)/gu;

/** The offsets of every `if`/`switch`/`while`/`for` and ternary condition inside one blanked method body. */
function conditionRanges(blankedBody) {
  const conditions = [];
  for (const match of blankedBody.matchAll(/\b(?:if|switch|while|for)\s*\(/gu)) {
    const openParen = blankedBody.indexOf("(", match.index);
    let depth = 0;
    for (let index = openParen; index < blankedBody.length; index += 1) {
      if (blankedBody[index] === "(") depth += 1;
      else if (blankedBody[index] === ")") {
        depth -= 1;
        if (depth === 0) {
          conditions.push({ start: openParen + 1, end: index });
          break;
        }
      }
    }
  }
  for (let index = 0; index < blankedBody.length; index += 1) {
    if (blankedBody[index] !== "?") continue;
    const previous = blankedBody[index - 1] ?? "";
    const next = blankedBody[index + 1] ?? "";
    if (previous === "?" || next === "?" || next === "." || next === "[") continue;
    let start = index - 1;
    while (start >= 0 && !";{},".includes(blankedBody[start])) start -= 1;
    conditions.push({ start: start + 1, end: index });
  }
  return conditions;
}

function matchingCloseParen(blanked, openParen) {
  let depth = 0;
  for (let index = openParen; index < blanked.length; index += 1) {
    if (blanked[index] === "(") depth += 1;
    else if (blanked[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function topLevelArgumentSpans(blanked, start, end) {
  const spans = [];
  let depth = 0;
  let argumentStart = start;
  for (let index = start; index < end; index += 1) {
    const character = blanked[index];
    if (character === "(" || character === "[" || character === "{") depth += 1;
    else if (character === ")" || character === "]" || character === "}") depth -= 1;
    else if (character === "," && depth === 0) {
      spans.push({ start: argumentStart, end: index });
      argumentStart = index + 1;
    }
  }
  spans.push({ start: argumentStart, end });
  return spans;
}

/** A plain string literal's contents, or null when the argument is not a single literal. */
function readStringLiteral(sourceSpan) {
  const trimmed = sourceSpan.trim();
  const match = /^(?:\$@|@\$|\$|@)?"((?:[^"\\]|\\.)*)"$/u.exec(trimmed);
  return match === null ? null : match[1];
}

/** The tag names checked by `HasContextTag` / `this.HasContextTag` / `ItemContextTagManager.HasBaseTag`. */
function contextTagsInCondition(blankedCondition, sourceCondition) {
  const tags = [];
  for (const [callPattern, argumentIndex] of [
    [CONTEXT_TAG_CALL, 0],
    [BASE_TAG_CALL, 1],
  ]) {
    for (const match of blankedCondition.matchAll(callPattern)) {
      const openParen = blankedCondition.indexOf("(", match.index);
      const closeParen = matchingCloseParen(blankedCondition, openParen);
      if (closeParen < 0) continue;
      const argument = topLevelArgumentSpans(blankedCondition, openParen + 1, closeParen)[argumentIndex];
      if (argument === undefined) continue;
      const tag = readStringLiteral(sourceCondition.slice(argument.start, argument.end));
      if (tag !== null && tag !== "") tags.push(tag);
    }
  }
  return tags;
}

/** Every quoted `(O)` item id, `Is*()`/`is*()` predicate, context tag, and `Category` check in one method body. */
export function idsInsideMethod(lines, signature) {
  const source = withoutComments(lines.join("\n"));
  const startOffset = source.indexOf(signature);
  if (startOffset < 0) return null;
  const blanked = blankCommentsAndStrings(source);
  const openBrace = blanked.indexOf("{", startOffset + signature.length);
  if (openBrace < 0) return null;
  const closeEnd = braceEnd(blanked, openBrace);
  if (closeEnd < 0) return null;
  const bodySource = source.slice(openBrace, closeEnd);
  const bodyBlanked = blanked.slice(openBrace, closeEnd);
  const spanLines = source.slice(startOffset, closeEnd).split("\n").length;
  const ids = new Set();
  for (const match of bodySource.matchAll(/"\(O\)(\d+)"/gu)) ids.add(`(O)${match[1]}`);
  const predicates = new Set();
  const tags = new Set();
  const categories = new Set();
  for (const range of conditionRanges(bodyBlanked)) {
    const blankedCondition = bodyBlanked.slice(range.start, range.end);
    const sourceCondition = bodySource.slice(range.start, range.end);
    for (const match of blankedCondition.matchAll(PREDICATE_CALL)) predicates.add(match[1]);
    for (const match of blankedCondition.matchAll(CATEGORY_CHECK)) categories.add(`category:${match[1]}`);
    for (const tag of contextTagsInCondition(blankedCondition, sourceCondition)) tags.add(`tag:${tag}`);
  }
  return {
    ids: [...ids].sort(),
    predicates: [...predicates].sort(),
    tags: [...tags].sort(),
    categories: [...categories].sort(),
    lines: spanLines,
  };
}

/** What is wrong with one population, as named codes - the whole verdict in one place. */
export function seamDefects({ seams, rulings, publishedActions }) {
  const defects = [];
  const seen = new Set();
  for (const seam of seams) {
    const facts = [...seam.ids, ...(seam.predicates ?? []), ...(seam.tags ?? []), ...(seam.categories ?? [])];
    for (const id of facts) {
      if (seen.has(id)) continue;
      seen.add(id);
      const ruling = rulings[id];
      if (ruling === undefined) {
        defects.push(`verb_seam_unruled:${id}:${seam.verb}`);
        continue;
      }
      if (ruling.action !== undefined && !publishedActions.has(ruling.action))
        defects.push(`verb_seam_names_an_unpublished_action:${id}:${ruling.action}`);
      if (ruling.action === undefined && ruling.notAnAction === undefined)
        defects.push(`verb_seam_ruling_is_empty:${id}`);
    }
  }
  return Object.freeze({ examined: seen.size, defects: Object.freeze(defects) });
}

const OPTIONS = parseArgs(process.argv.slice(2));

// THE CLI RUNS ONLY WHEN THIS FILE IS THE ENTRY POINT. Importing it for its functions used to run the whole gate and
// `process.exit` in the middle of the caller (`node --test` reported one test instead of six), which is the same shape as
// a module that does work at import time.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();

function main() {
  if (OPTIONS["self-check"] === true) {
    const published = new Set(["cut_weeds"]);
    const clean = seamDefects({
      seams: [{ verb: "use", ids: ["(O)1"] }],
      rulings: { "(O)1": { action: "cut_weeds" } },
      publishedActions: published,
    });
    assertSelfCheck(clean.defects.length === 0, "a ruled id passes");
    const unruled = seamDefects({
      seams: [{ verb: "place", ids: ["(O)286"] }],
      rulings: {},
      publishedActions: published,
    });
    assertSelfCheck(
      unruled.defects[0] === "verb_seam_unruled:(O)286:place",
      `an unruled bomb fails by name, got ${JSON.stringify(unruled.defects)}`,
    );
    const unruledPredicate = seamDefects({
      seams: [{ verb: "place", ids: [], predicates: ["IsSprinkler"] }],
      rulings: {},
      publishedActions: published,
    });
    assertSelfCheck(
      unruledPredicate.defects[0] === "verb_seam_unruled:IsSprinkler:place",
      `an unruled predicate branch fails by name, got ${JSON.stringify(unruledPredicate.defects)}`,
    );
    const unruledTag = seamDefects({
      seams: [{ verb: "place", ids: [], tags: ["tag:sign_item"] }],
      rulings: {},
      publishedActions: published,
    });
    assertSelfCheck(
      unruledTag.defects[0] === "verb_seam_unruled:tag:sign_item:place",
      `an unruled context tag branch fails by name, got ${JSON.stringify(unruledTag.defects)}`,
    );
    const unruledCategory = seamDefects({
      seams: [{ verb: "place", ids: [], categories: ["category:-74"] }],
      rulings: {},
      publishedActions: published,
    });
    assertSelfCheck(
      unruledCategory.defects[0] === "verb_seam_unruled:category:-74:place",
      `an unruled category branch fails by name, got ${JSON.stringify(unruledCategory.defects)}`,
    );
    const unpublished = seamDefects({
      seams: [{ verb: "use", ids: ["(O)2"] }],
      rulings: { "(O)2": { action: "use_bomb" } },
      publishedActions: published,
    });
    assertSelfCheck(
      unpublished.defects[0] === "verb_seam_names_an_unpublished_action:(O)2:use_bomb",
      "an action that is not in the surface is not a ruling",
    );
    process.stdout.write("verb-seam gate self-check: 6 cases, 0 deviations\n");
    process.exit(0);
  }

  if (!existsSync(OBJECT_CS)) {
    process.stdout.write(
      "not_measured: no decompiled tree at ref/external/StardewValleyDecompiled - the population cannot be read, and an empty population is not a pass\n",
    );
    process.exit(0);
  }
  const lines = readFileSync(OBJECT_CS, "utf8").split(/\r?\n/u);
  const seams = [];
  for (const seam of VERB_SEAMS) {
    const found = idsInsideMethod(lines, seam.method);
    if (found === null) {
      process.stdout.write(`not_measured: seam ${seam.verb} not found in Object.cs\n`);
      process.exit(0);
    }
    seams.push({
      verb: seam.verb,
      ids: found.ids,
      predicates: found.predicates,
      tags: found.tags,
      categories: found.categories,
      bodyLines: found.lines,
    });
  }
  const surface = JSON.parse(readFileSync(ACTION_SURFACE, "utf8"));
  const publishedActions = new Set((surface.actions ?? []).map((action) => action.actionId));
  const verdict = seamDefects({ seams, rulings: VERB_RULINGS, publishedActions });

  process.stdout.write(
    `examined ${String(verdict.examined)} engine-dispatched item ids, predicate, tag and category branches across ${String(
      seams.length,
    )} seams (${seams
      .map(
        (seam) =>
          `${seam.verb}:${String(seam.ids.length)} ids/${String(seam.predicates.length)} predicates/${String(seam.tags.length)} tags/${String(seam.categories.length)} categories ${String(seam.bodyLines)} lines`,
      )
      .join(" · ")})\n`,
  );
  for (const defect of verdict.defects) process.stdout.write(`${defect}\n`);
  if (verdict.examined === 0)
    process.stdout.write("blocked: the population came back empty, which is a defect, not a pass\n");
  // A REPORT UNTIL THE LAST RULING LANDS, exactly like `check-action-coverage`: the measurement is printed on every
  // prelive run, and `--fail-on-unruled` is what turns it into a gate once an owner has ruled the 21 ids the engine offers
  // today. Blocking CI on a decision nobody has made would make the gate a wall, not a measurement.
  const enforce = OPTIONS["fail-on-unruled"] === true;
  const clean = verdict.defects.length === 0 && verdict.examined > 0;
  process.stdout.write(
    clean ? "passed\n" : `report: unruled ${String(verdict.defects.length)}${enforce ? "" : " (not enforced)"}\n`,
  );
  process.exit(clean || !enforce ? 0 : 1);
}

function assertSelfCheck(condition, message) {
  if (!condition) {
    process.stderr.write(`self-check failed: ${message}\n`);
    process.exit(1);
  }
}

function parseArgs(argv) {
  const options = {};
  for (const argument of argv) {
    if (!argument.startsWith("--")) continue;
    const [key, value] = argument.slice(2).split("=", 2);
    options[key] = value === undefined ? true : value;
  }
  return options;
}
