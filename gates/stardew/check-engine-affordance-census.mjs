#!/usr/bin/env node
/**
 * Does the companion reach the things the PLAYER can invoke? This census takes the ENGINE as its population.
 *
 * <h2>Why this file exists (measured)</h2>
 * Every coverage tool the repository already had measures our catalog against our own tasks. Measured together on
 * 2026-11-20:
 *
 *   <pre>
 *   tools/check-stardew-task-action-coverage.mjs   actions examined 103 · covered 97 · excluded 6 · tasks 23
 *   tools/derive-stardew-native-action-architecture-map.mjs   derives from OUR handlers
 *   tools/audit-totality.mjs   declared ↔ produced, inside our own tree
 *   </pre>
 *
 * All three share one blind spot: an engine affordance nobody wrote an action for is in no population at all, so
 * its absence has no reporter. That is how "there is no way to open Clint's menu" stayed invisible for months.
 * Clint's counter is a map-`Action` string (`Blacksmith`) dispatched by `GameLocation.performAction`
 * (`GameLocation.cs:9873`), which answers with the Shop / Upgrade / Process question; the Upgrade branch opens the
 * tool-upgrade shop (`GameLocation.cs:12342`, `Utility.TryOpenShopMenu("ClintUpgrade", …)`). No action claims
 * `performAction`, so nothing in the catalog could see the missing importer.
 *
 * <h2>The unit</h2>
 * One player-invocation entry, identified as `<owner type>::<marker>`. The markers are the engine's own input
 * entries, and they are a closed list because each one is a distinct way the player's world reaches game code:
 *
 *   world / object / NPC / tool   checkAction, checkForAction, performToolAction, performObjectDropInAction,
 *                                 performUseAction, performAction
 *   a question the game asked     answerDialogue
 *   a click                      receiveLeftClick, receiveRightClick
 *
 * Overloads of one marker on one type are ONE unit with several declaration sites (the count of sites is
 * evidence, not population). Grouping by type is what makes the row player-facing: `LibraryMuseum::checkAction`
 * is "the museum interior", `ShopMenu::receiveLeftClick` is "a shop's buy list", and
 * `PLAYER_FACING` names the ones whose type name does not say it.
 *
 * <h2>Derivation</h2>
 * The population is read from the decompiled tree with the repository's pinned C# grammar
 * (`web-tree-sitter` + `@vscode/tree-sitter-wasm`), never from a list: a hand-written list can only catch what
 * its author remembered and fails open the moment the game grows a menu. `activeClickableMenu = new X` is read as
 * the evidence that a type is a menu a player opens, which is what lets a `receiveLeftClick` row be read as "the
 * unmistakable click inside that menu" rather than as internal UI plumbing.
 *
 * <h2>The coverage edge, reused rather than re-derived</h2>
 * The action→engine edge is the `native-multiplayer-sensitivity` register
 * (`integrations/stardew/action-development/contracts/generated/native-multiplayer-sensitivity.v1.json`): every
 * action already records the exact `(file, signature)` of the native seam it reaches, and that register is
 * re-validated against the exact source by its own gate. So an affordance is COVERED when some action's native
 * seam is the same file and the same member — and a seam the Mod reaches through a private wrapper counts,
 * because the register records the seam the wrapper reaches (`UseNativeToolOnTile` → `DoFunction`,
 * `RideMinecart` → `MinecartWarp`). A second action↔engine mapping in this file would be a second spelling of a
 * fact the register already owns, and the two would disagree the first time one of them learned about a hop.
 *
 * A seam need not be a marker. `Object.placementAction` and `LibraryMuseum.getRewardsForPlayer` are engine calls
 * an entry reaches — they are not player entries themselves, so they are not population rows, and the fact that
 * an action claims one does not make the type's own entries reachable.
 *
 * <h2>Refusals, named and reasoned</h2>
 * An unreachable affordance is reported bare as `engine_affordance_unreachable:<type>:<marker>`, or it carries a
 * declaration whose reason comes from ONE of three kinds — never free-form prose chosen to fit:
 *
 *   <pre>
 *   not_a_player_interaction                 the marker is declared by the engine but nothing the player does
 *                                            reaches it (no detail)
 *   out_of_demo_scope:&lt;why&gt;                  a product scope decision; &lt;why&gt; must name the concrete
 *                                            impossibility, not "not needed" (40 characters minimum)
 *   reached_through_a_different_action:&lt;id&gt; the player entry is bypassed because an action drives the seam
 *                                            behind it; &lt;id&gt; must be an action in the register whose seam is a
 *                                            member of THIS type, so the reason is checkable rather than
 *                                            asserted (the gate refuses a reason it cannot verify)
 *   </pre>
 *
 * A declaration is validated in both directions, so the table cannot rot into a list nobody looked at: a reason
 * for an affordance that is covered, unknown, or declared twice fails the run. Growth is therefore visible as
 * growth of a KIND, which is the point of a closed vocabulary — a table of 200 free-form sentences hides a
 * decision, three kinds do not.
 *
 * <h2>The reading leads with the groups</h2>
 * The default run prints the census line, the per-marker breakdown, the population questions the marker set invites,
 * and the unreachable set grouped by owning type, largest first. The grouping is not decoration: 264 keys under 178
 * owner types, the largest owing three, reads as a gap in BREADTH, while 264 under six types would read as one surface
 * nobody built. The baseline stays per affordance, because a key is what a fix retires.
 *
 * The population lines exist so the marker set cannot be tuned inch by inch until the number looks comfortable. Two
 * tightenings of this same population are COMPUTED (a menu counted once; `performAction` split by its `Action`
 * selector) and they disagree by more than 2x, which is the honest state of a derivation whose unit is a decision.
 *
 * <h2>Ratchet, not a wall</h2>
 * `tools/engine-affordance-baseline.json` records today's unreachable set as keys. A run fails on any affordance
 * that is unreachable and absent from the baseline (`engine_affordance_unreachable:<type>:<marker>`) and on any
 * marker whose unreachable count grew (`affordance_kind_grew:<marker>:<from>->&lt;to&gt;`). The set only shrinks:
 * `--record-shrinks` writes the smaller set and refuses to add a key, so accepting a NEW unreachable is a hand
 * edit a reviewer sees in the diff and never something a flag does quietly. An ABSENT baseline is the first
 * recording, which is how the census is adopted; a present one can only shrink. A baseline key that is no longer
 * unreachable is `stale_affordance_baseline:<key>` until the shrink is recorded, which is what keeps the two
 * readings (today's tree, the pinned set) from drifting apart.
 *
 * <h2>What this census does not see</h2>
 *   - a menu with no mouse entry and no world marker is invisible here: the census derives 53 menu types the game
 *     assigns to `activeClickableMenu`, and 6 of them have no `receiveLeftClick`/`receiveRightClick` row
 *     (`SaveGameMenu`, `ReadyCheckDialog`, `PendingProposalDialog`, `LocalCoopJoinMenu`, `ServerConnectionDialog`,
 *     `InviteCodeDialog`). `--report` lists them.
 *   - the selector labels inside a `performAction` dispatcher (`Blacksmith`, `Mine`, `Buy`, …) are printed as
 *     evidence on the dispatcher's row, not as population: the dispatcher is the unit, so a new selector inside an
 *     already-unreachable dispatcher is not a new affordance.
 *   - reachability is what an action's seam CLAIMS, re-validated by that gate's own Axis 3. This census does not
 *     re-prove that the Mod's handler calls the seam; two readings of one fact is the defect this file avoids.
 *
 * <h2>Usage</h2>
 *   <pre>
 *   node tools/check-engine-affordance-census.mjs [--report]
 *   node tools/check-engine-affordance-census.mjs --record-shrinks
 *   node tools/check-engine-affordance-census.mjs --source-root &lt;tree&gt; --register &lt;json&gt; --baseline &lt;json&gt;
 *   </pre>
 *
 * `--declarations &lt;json&gt;` replaces the authored table, which is what lets the falsifier hand the census a
 * population that has none of the types the real table explains.
 *
 * Exit 0 clean, 1 on a finding, 2 BLOCKED (no decompiled tree, empty population, unreadable register or
 * baseline). An absent tree is the normal state of a checkout — `ref/` is gitignored — so the same reading is
 * `blocked` on a developer machine without the decompile and in CI, never `passed`.
 *
 * red-proof: inject  a marker declaration in a copy of the tree that no action's seam claims ->
 *   `engine_affordance_unreachable:Furnace::performToolAction` + `affordance_kind_grew:performToolAction:0->1`,
 *   exit 1 (tools/check-engine-affordance-census.test.mjs)
 * red-proof: inject  a tree with C# sources and no marker declaration -> `engine_affordance_population_empty`,
 *   exit 2 (tools/check-engine-affordance-census.test.mjs)
 * red-proof: history  `LibraryMuseum::checkAction` (the museum interior the player walks up to) and
 *   `MuseumMenu::receiveLeftClick`/`receiveRightClick` (the donation grid) are unreachable today while
 *   `claim_museum_reward` cites `LibraryMuseum.getRewardsForPlayer`, so the reward desk's deeper method is claimed
 *   and the player's own way in is not (tools/check-engine-affordance-census.test.mjs, against the exact tree)
 */

export const gateDeclaration = {
  id: "check-engine-affordance-census",
  domain: "stardew",
  tier: "l0",
  kind: "ratchet",
};

import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import { Language, Parser } from "web-tree-sitter";
import {
  assertStardewDecompileRoot,
  STARDEW_DECOMPILE_ROOT_RELATIVE_PATH,
} from "../../packages/stardew-tooling/src/stardew-decompile-root.mjs";
import { fail } from "../../tools/lib/gate-preamble.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

const REPOSITORY_ROOT = repositoryRoot(import.meta.url);
const require = createRequire(import.meta.url);
const CSHARP_GRAMMAR = require.resolve("@vscode/tree-sitter-wasm/wasm/tree-sitter-c-sharp.wasm");

/** The register that already owns the action→engine edge. Read, never re-derived. */
export const DEFAULT_REGISTER =
  "integrations/stardew/action-development/contracts/generated/native-multiplayer-sensitivity.v1.json";

/** The recorded unreachable set. */
export const DEFAULT_BASELINE = "tools/engine-affordance-baseline.json";

/**
 * The nine player-invocation entries, one per way the player's world reaches game code. Closed on purpose: adding
 * a tenth is a decision about what "the player can invoke" means, and it re-derives the whole population.
 */
export const AFFORDANCE_MARKERS = Object.freeze([
  "answerDialogue",
  "checkAction",
  "checkForAction",
  "performAction",
  "performObjectDropInAction",
  "performToolAction",
  "performUseAction",
  "receiveLeftClick",
  "receiveRightClick",
]);

/**
 * What a type is, in the player's words, where the type name does not say it. Labels only: they have no effect on
 * covered / unreachable / declared, and the falsifier asserts every key here is still a type the census derives.
 */
export const PLAYER_FACING = Object.freeze({
  GameLocation: "the map-Action tile dispatcher: every `Action` string a map tile carries",
  LibraryMuseum: "the museum/library interior (the Gunther reward desk and the donation book)",
  MuseumMenu: "the museum donation grid",
  ShopMenu: "a shop's buy/sell list (Pierre, Clint, the desert trader, Krobus, …)",
  PrizeTicketMenu: "the prize-ticket machine's counter",
  DiscreteColorPicker: "the colour palette for a placed object",
  CarpenterMenu: "Robin's build/upgrade/renovate menu",
  ForgeMenu: "the volcano forge (cinder shard combined with a weapon/ring)",
  MineElevatorMenu: "the mine elevator floor list",
  JunimoNoteMenu: "a community-centre bundle room",
  SpecialOrdersBoard: "the special-orders board",
  TailoringMenu: "Emily's sewing machine",
  InventoryMenu: "the player's own inventory grid",
  ItemGrabMenu: "a container's contents (a chest on the ground, a fridge, a shipping bin)",
});

/** The closed reason vocabulary. A growth of the table is visible as a growth of one of these. */
export const REASON_KINDS = Object.freeze([
  "not_a_player_interaction",
  "out_of_demo_scope",
  "reached_through_a_different_action",
]);

/** A `<why>` has to name something: this is the floor below which it names nothing. */
const MINIMUM_WHY_LENGTH = 40;

/**
 * Unreachable affordances whose disposition is a decision, so the census prints the decision instead of a bare
 * key. Three shapes only:
 *
 *   - `reached_through_a_different_action:<action>` — the player entry is bypassed because the action drives the
 *     seam behind it. Validated: `<action>` must be in the register AND must own a seam that is a member of this
 *     type, so a reason cannot be asserted about an action that does not reach the type at all.
 *   - `out_of_demo_scope:<why>` — a product boundary, with a why that names the concrete impossibility.
 *   - `not_a_player_interaction` — nothing the player does reaches this declaration.
 */
export const AFFORDANCE_DECLARATIONS = Object.freeze([
  Object.freeze({
    affordance: "InventoryMenu::receiveLeftClick",
    reason: "reached_through_a_different_action:shop_purchase",
  }),
  Object.freeze({
    affordance: "DialogueBox::receiveLeftClick",
    reason: "reached_through_a_different_action:dismiss_modal",
  }),
  Object.freeze({
    affordance: "LevelUpMenu::receiveLeftClick",
    reason: "reached_through_a_different_action:respond_level_up",
  }),
  Object.freeze({
    affordance: "TailoringMenu::receiveLeftClick",
    reason: "reached_through_a_different_action:tailor_clothing",
  }),
  Object.freeze({
    affordance: "TailoringMenu::receiveRightClick",
    reason: "reached_through_a_different_action:dye_clothing_with_item",
  }),
  Object.freeze({
    affordance: "CarpenterMenu::receiveLeftClick",
    reason:
      "out_of_demo_scope:a build/upgrade decision is a menu transaction with a price preview and a confirm step, and build_farm_building reaches the placed structure through GameLocation.buildStructure instead of negotiating that menu",
  }),
  Object.freeze({
    affordance: "BobberBar::receiveLeftClick",
    reason:
      "out_of_demo_scope:the fishing bar is a frame-level minigame that must be clicked within a window of game updates, and fish_here owns the native FishingRod path without an input arbiter for that window",
  }),
]);

/**
 * Interactive sub-branches inside `StardewValley.TerrainFeatures/*.cs :: performToolAction` covered by published actions.
 * Every action named here must exist in the sensitivity register; removing an action or adding a new engine branch turns
 * the census red instead of hiding inside a flat `<Type>::performToolAction` baseline entry.
 */
export const TERRAIN_BRANCH_ACTIONS = Object.freeze({
  "Grass::performToolAction[(meleeWeapon!=null&&meleeWeapon.type.Value!=2)||explosion>0]": ["cut_grass"],
  "HoeDirt::performToolAction[t is Hoe]": ["till_soil"],
  "HoeDirt::performToolAction[t is Pickaxe]": ["clear_hoedirt"],
  "HoeDirt::performToolAction[t is WateringCan]": ["water_crop"],
  "HoeDirt::performToolAction[t.isScythe()]": ["harvest_crop"],
  "ResourceClump::performToolAction[health.Value<=0f]": ["break_resource_clump"],
  "Tree::performToolAction[else(!growthStage.Value>=1)]": ["chop_tree"],
  "Tree::performToolAction[growthStage.Value>=1&&t is Axe||t is Pickaxe||t is Hoe||t is MeleeWeapon]": ["chop_tree"],
  "Tree::performToolAction[growthStage.Value>=3]": ["chop_tree"],
  "Tree::performToolAction[growthStage.Value>=5&&hasMoss.Value]": ["harvest_tree_moss"],
  "Tree::performToolAction[growthStage.Value>=5&&t is Axe]": ["chop_tree"],
});

/**
 * Non-Tree TerrainFeature sub-branches explicitly deferred out of current demo scope (or not yet implemented).
 * `Tree` sub-branches are intentionally NOT listed here: every Tree stage/state branch must be covered by an action.
 */
export const TERRAIN_BRANCH_OUT_OF_SCOPE = Object.freeze({
  "Bush::performToolAction[explosion>0]": "explosion/bomb clearing on bushes is out of farm companion scope",
  'Bush::performToolAction[size.Value==3&&t is MeleeWeapon { ItemId: "66" }]':
    "iridium scythe cut on tea bush is out of farm companion scope",
  "Bush::performToolAction[t is Axe axe&&isDestroyable()]":
    "destroyable bush chopping is not yet an exposed companion action",
  "CosmeticPlant::performToolAction[(t is MeleeWeapon meleeWeapon&&meleeWeapon.type.Value!=2)||explosion>0]":
    "cosmetic plant clearing is out of farm companion scope",
  "Flooring::performToolAction[(t!=null||damage>0)&&(damage>0||t is Pickaxe||t is Axe)]":
    "placed flooring removal is deferred until path building edits are supported",
  "FruitTree::performToolAction[growthStage.Value>=4&&t is Axe]":
    "fruit tree felling/removal is deferred out of current companion scope",
  "FruitTree::performToolAction[growthStage.Value>=3]":
    "fruit tree sapling clearing is deferred out of current companion scope",
  "FruitTree::performToolAction[growthStage.Value>=1&&t is Axe||t is Pickaxe||t is Hoe||t is MeleeWeapon]":
    "fruit tree sprout clearing is deferred out of current companion scope",
  "FruitTree::performToolAction[else(!growthStage.Value>=1)]":
    "fruit tree seed clearing is deferred out of current companion scope",
  "GiantCrop::performToolAction[shakeTimer<=0f]": "giant crop shake effect is deferred with giant crop chopping",
  "GiantCrop::performToolAction[health.Value<=0f]": "giant crop chopping is deferred out of current companion scope",
  "Tent::performToolAction[invincTimer<=0]": "tent destruction is not yet an exposed companion action",
});

const OWNER_KINDS = new Set(["class_declaration", "struct_declaration", "record_declaration", "interface_declaration"]);
const MENU_ASSIGNMENT = /activeClickableMenu\s*=\s*new\s+(?:StardewValley(?:\.Menus)?\.)?([A-Za-z_][\w.]*)/g;
const SELECTOR_LABEL = /case\s+"([^"\n]+)"\s*:/g;

/** The marker a census key names: the half after `::`. */
function markerOf(key) {
  return key.slice(key.lastIndexOf("::") + 2);
}

/** How many keys name each marker. */
function histogram(keys) {
  const counts = new Map();
  for (const key of keys) {
    const marker = markerOf(key);
    counts.set(marker, (counts.get(marker) ?? 0) + 1);
  }
  return counts;
}

let parserPromise = null;

/** The repository's pinned C# grammar, loaded once per process. */
async function csharpParser() {
  if (parserPromise === null)
    parserPromise = (async () => {
      await Parser.init();
      const parser = new Parser();
      parser.setLanguage(await Language.load(CSHARP_GRAMMAR));
      return parser;
    })();
  return parserPromise;
}

/** Every `.cs` file under `directory`, as paths relative to it with `/` separators, sorted. */
async function listSources(directory, prefix = "", out = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await listSources(path.join(directory, entry.name), relative, out);
    else if (entry.isFile() && entry.name.endsWith(".cs")) out.push(relative);
  }
  return out.sort();
}

/** The nearest enclosing type declaration of a member — what the row is grouped by. */
function ownerOf(node) {
  let owner = node.parent;
  while (owner && !OWNER_KINDS.has(owner.type)) owner = owner.parent;
  return owner;
}

/** Record every marker declaration of one parsed source into `units`, or a collision it found. */
function collectMarkerUnits({ tree, source, relativePath, units, collisions }) {
  const stack = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop();
    for (const child of node.children) if (child.isNamed) stack.push(child);
    if (node.type !== "method_declaration") continue;
    const marker = node.childForFieldName("name")?.text;
    if (!AFFORDANCE_MARKERS.includes(marker)) continue;
    const owner = ownerOf(node);
    const type = owner?.childForFieldName("name")?.text ?? "<no-owner>";
    const key = `${type}::${marker}`;
    const existing = units.get(key);
    if (existing && existing.file !== relativePath) {
      collisions.push({ key, files: Object.freeze([existing.file, relativePath]) });
      continue;
    }
    const unit = existing ?? { key, type, marker, file: relativePath, sites: [], selectors: [] };
    unit.sites.push(node.startPosition.row + 1);
    const body = node.childForFieldName("body");
    if (body) {
      for (const label of source.slice(body.startIndex, body.endIndex).matchAll(SELECTOR_LABEL))
        if (!unit.selectors.includes(label[1])) unit.selectors.push(label[1]);
    }
    units.set(key, unit);
  }
}

/** One row per unit, with the label and menu evidence the report needs, sorted by key. */
function freezeUnits(units, menuTypes) {
  return [...units.values()]
    .map((unit) =>
      Object.freeze({
        ...unit,
        sites: Object.freeze([...unit.sites].sort((left, right) => left - right)),
        selectors: Object.freeze([...unit.selectors].sort()),
        playerFacing: PLAYER_FACING[unit.type] ?? null,
        opensAsMenu: menuTypes.has(unit.type),
      }),
    )
    .sort((left, right) => left.key.localeCompare(right.key));
}

/** Normalize a C# AST condition expression into a compact stable branch token. */
function normalizeBranchCondition(text) {
  return String(text ?? "")
    .replace(/\s*([<>!=&|]+)\s*/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

function isPureReturnFalse(node) {
  if (!node) return false;
  const compact = node.text.replace(/\s+/gu, " ").trim();
  return compact === "{ return false; }" || compact === "return false;";
}

function directChildIfStatements(blockNode) {
  if (!blockNode) return [];
  const items = blockNode.type === "block" ? blockNode.namedChildren : [blockNode];
  return items.filter((child) => child.type === "if_statement");
}

function nonGuardToolSubBranches(consequence, outerCond) {
  const subs = [];
  for (const sub of directChildIfStatements(consequence)) {
    const cond = normalizeBranchCondition(sub.childForFieldName("condition")?.text);
    const body = sub.childForFieldName("consequence");
    if (cond === "" || isPureReturnFalse(body)) continue;
    if (
      /^(?:explosion>0|t==null|t!=null|health\.Value<=0f|shaving|lastPlayerToHit)/iu.test(cond) ||
      cond.includes("hasEnchantmentOfType")
    )
      continue;
    if (
      cond === "hasMoss.Value" ||
      cond.includes("is Axe") ||
      cond.includes("isScythe") ||
      cond.includes("WateringCan")
    )
      subs.push({ cond: `${outerCond}&&${cond}`, site: sub.startPosition.row + 1 });
  }
  return subs;
}

/**
 * Derive sub-branches of `StardewValley.TerrainFeatures/*.cs :: performToolAction` from the C# AST.
 * Ensures multi-stage or multi-tool engine methods (`Tree`, `HoeDirt`, etc.) cannot hide missing gameplay
 * affordances behind a single baseline method key.
 */
function collectTerrainFeatureBranches({ tree, relativePath, terrainBranches }) {
  if (!/(?:^|\/)StardewValley\.TerrainFeatures\/[^/]+\.cs$/u.test(relativePath)) return;
  const stack = [tree.rootNode];
  while (stack.length > 0) {
    const node = stack.pop();
    for (const child of node.children) if (child.isNamed) stack.push(child);
    if (node.type !== "method_declaration") continue;
    const marker = node.childForFieldName("name")?.text;
    if (marker !== "performToolAction") continue;
    const owner = ownerOf(node);
    const type = owner?.childForFieldName("name")?.text ?? "<no-owner>";
    if (type === "TerrainFeature" || type === "LargeTerrainFeature") continue;
    const body = node.childForFieldName("body");
    if (!body) continue;

    const addBranch = (label, site) => {
      terrainBranches.push(
        Object.freeze({
          key: `${type}::${marker}[${label}]`,
          type,
          marker,
          branch: label,
          file: relativePath,
          site,
        }),
      );
    };

    if (type === "Tree" || type === "FruitTree") {
      // Walk the outer `growthStage` `if / else if / else` ladder and any nested tool/state sub-guards inside it.
      const visitStageChain = (ifNode) => {
        if (!ifNode || ifNode.type !== "if_statement") return;
        const cond = normalizeBranchCondition(ifNode.childForFieldName("condition")?.text);
        const cons = ifNode.childForFieldName("consequence");
        const alt = ifNode.childForFieldName("alternative");
        if (cond.includes("growthStage")) {
          const subs = nonGuardToolSubBranches(cons, cond);
          if (subs.length > 0) for (const sub of subs) addBranch(sub.cond, sub.site);
          else if (!isPureReturnFalse(cons)) addBranch(cond, ifNode.startPosition.row + 1);
        }
        if (!alt) return;
        if (alt.type === "if_statement") visitStageChain(alt);
        else if (!isPureReturnFalse(alt)) addBranch(`else(!${cond})`, alt.startPosition.row + 1);
      };
      for (const stmt of directChildIfStatements(body)) visitStageChain(stmt);
      continue;
    }

    if (type === "HoeDirt") {
      const bodyText = body.text;
      if (bodyText.includes("t is Hoe")) addBranch("t is Hoe", node.startPosition.row + 1);
      if (bodyText.includes("t is Pickaxe")) addBranch("t is Pickaxe", node.startPosition.row + 1);
      if (bodyText.includes("t is WateringCan")) addBranch("t is WateringCan", node.startPosition.row + 1);
      if (bodyText.includes("isScythe()")) addBranch("t.isScythe()", node.startPosition.row + 1);
      continue;
    }

    // Other concrete TerrainFeatures (`Bush`, `CosmeticPlant`, `Flooring`, `GiantCrop`, `Grass`, `ResourceClump`, `Tent`)
    let emitted = 0;
    const visitChain = (stmt) => {
      if (!stmt) return;
      if (stmt.type === "if_statement") {
        const cond = normalizeBranchCondition(stmt.childForFieldName("condition")?.text);
        const cons = stmt.childForFieldName("consequence");
        const alt = stmt.childForFieldName("alternative");
        if (cond !== "" && !isPureReturnFalse(cons) && !cond.includes("hasEnchantmentOfType")) {
          addBranch(cond, stmt.startPosition.row + 1);
          emitted += 1;
        }
        if (alt) visitChain(alt);
      } else if (!isPureReturnFalse(stmt)) {
        addBranch("default", stmt.startPosition.row + 1);
        emitted += 1;
      }
    };
    for (const stmt of directChildIfStatements(body)) visitChain(stmt);
    if (emitted === 0) addBranch("body", node.startPosition.row + 1);
  }
}

/**
 * The population: one row per (owner type, marker), with every declaration site that produced it.
 *
 * Read-only against the tree. `collisions` is returned rather than merged, because two types of the same simple
 * name declaring the same marker would silently become one row and halve a count — that has to fail loudly instead.
 */
export async function deriveEngineAffordances({ sourceRoot }) {
  const parser = await csharpParser();
  const units = new Map();
  const collisions = [];
  const menuTypes = new Set();
  const terrainBranches = [];
  const files = await listSources(sourceRoot);

  for (const relativePath of files) {
    const source = await readFile(path.join(sourceRoot, relativePath), "utf8");
    for (const match of source.matchAll(MENU_ASSIGNMENT)) menuTypes.add(match[1]);
    const tree = parser.parse(source);
    collectMarkerUnits({ tree, source, relativePath, units, collisions });
    collectTerrainFeatureBranches({ tree, relativePath, terrainBranches });
  }

  const affordances = freezeUnits(units, menuTypes);
  // A menu the game opens that has no mouse entry and no world marker: the one shape this census cannot see.
  const typed = new Set(affordances.map((affordance) => affordance.type));
  return Object.freeze({
    filesExamined: files.length,
    affordances: Object.freeze(affordances),
    terrainBranches: Object.freeze(terrainBranches.sort((a, b) => a.key.localeCompare(b.key))),
    collisions: Object.freeze(collisions),
    menusWithoutAnEntry: Object.freeze([...menuTypes].filter((type) => !typed.has(type)).sort()),
  });
}

/**
 * The action→engine edge, read from the register: `<file>::<member>` → the actions that claim it.
 *
 * The register writes a seam as an exact signature (`public virtual bool checkAction`, `public void eatObject(`,
 * `public TItem Equip<TItem>(…) where TItem : Item`), so the member is the last parenthesised identifier, and the
 * generic parameter list is stripped first — otherwise `Equip<TItem>` yields the first parameter's TYPE.
 */
export function readRegisterSeams(register) {
  if (!(register && Array.isArray(register.actions)))
    fail("engine_affordance_register_invalid", "The register has no actions array.");
  const seams = new Map();
  for (const action of register.actions) {
    for (const seam of action.seams ?? []) {
      if ((seam.kind ?? "native") !== "native") continue;
      const member = nativeMemberOf(String(seam.signature ?? ""));
      if (member === "") continue;
      const key = `${seam.file}::${member}`;
      const actions = seams.get(key) ?? [];
      if (!actions.includes(action.actionId)) actions.push(action.actionId);
      seams.set(key, actions);
    }
  }
  return seams;
}

/** Remove balanced generic argument lists, including nested ones, from a signature. */
function withoutGenericArguments(text) {
  const source = String(text);
  let result = "";
  let genericStart = -1;
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === "<") {
      if (depth === 0) genericStart = index;
      depth += 1;
      continue;
    }
    if (character === ">" && depth > 0) {
      depth -= 1;
      if (depth === 0) genericStart = -1;
      continue;
    }
    if (depth === 0) result += character;
  }
  if (depth > 0 && genericStart >= 0) result += source.slice(genericStart);
  return result;
}

/** The member name of a register signature. Two spellings occur in the register and both must parse. */
function nativeMemberOf(signature) {
  const withoutGenerics = withoutGenericArguments(signature);
  const withParens = [...withoutGenerics.matchAll(/([A-Za-z_]\w*)\s*\(/g)];
  if (withParens.length > 0) return withParens[withParens.length - 1][1];
  const tokens = withoutGenerics.trim().split(/\s+/);
  return tokens[tokens.length - 1].replace(/\(.*$/, "");
}

/** The register's actions, so a declaration's `<action>` can be proved to exist. */
export function readRegisterActionIds(register) {
  return new Set((register?.actions ?? []).map((action) => action.actionId));
}

/**
 * Split a declaration reason into its kind and detail, refusing anything the vocabulary does not carry.
 * Returns `{ kind, detail }` or throws `engine_affordance_declaration_reason_invalid`.
 */
export function parseDeclarationReason(reason) {
  const text = String(reason ?? "");
  const separator = text.indexOf(":");
  const kind = separator < 0 ? text : text.slice(0, separator);
  const detail = separator < 0 ? "" : text.slice(separator + 1);
  if (!REASON_KINDS.includes(kind))
    fail("engine_affordance_declaration_reason_invalid", `\`${text}\` is not one of ${REASON_KINDS.join(", ")}.`, {
      reason: text,
    });
  if (kind === "out_of_demo_scope" && detail.trim().length < MINIMUM_WHY_LENGTH)
    fail(
      "engine_affordance_declaration_reason_invalid",
      `\`out_of_demo_scope\` needs a why that names the impossibility (${MINIMUM_WHY_LENGTH} characters minimum), got \`${detail}\`.`,
      { reason: text },
    );
  if (kind === "reached_through_a_different_action" && detail.trim() === "")
    fail(
      "engine_affordance_declaration_reason_invalid",
      "`reached_through_a_different_action` must name the action id that reaches the seam.",
      { reason: text },
    );
  return Object.freeze({ kind, detail });
}

/** Split the population by whether an action's native seam is the same file and member. */
function splitByCoverage(affordances, seams) {
  const covered = [];
  const unreachable = [];
  for (const affordance of affordances) {
    const actions = seams.get(`${affordance.file}::${affordance.marker}`);
    if (actions) covered.push(Object.freeze({ ...affordance, actions: Object.freeze([...actions]) }));
    else unreachable.push(affordance);
  }
  return { covered, unreachable };
}

/** Does `actionId` own a native seam in the file this affordance lives in? */
function reachesTheType({ seams, actionId, file }) {
  return [...seams.entries()].some(
    ([seamKey, actions]) => seamKey.slice(0, seamKey.lastIndexOf("::")) === file && actions.includes(actionId),
  );
}

/** Why one declaration explains nothing, or null when it stands. */
function declarationRejection({ byKey, unreachableKeys, seams, actionIds, key, parsed }) {
  if (!byKey.has(key))
    return {
      code: `affordance_declaration_names_an_unknown_affordance:${key}`,
      detail: "No player entry with this key exists in the tree, so the declaration explains nothing.",
    };
  if (!unreachableKeys.has(key))
    return {
      code: `affordance_declared_but_covered:${key}`,
      detail: "An action's seam already reaches this entry. Delete the declaration.",
    };
  if (parsed.kind !== "reached_through_a_different_action") return null;
  const actionId = parsed.detail.trim();
  if (!actionIds.has(actionId))
    return {
      code: `affordance_declaration_names_an_unknown_action:${key}:${actionId}`,
      detail: `\`${actionId}\` is not an action in the register.`,
    };
  if (reachesTheType({ seams, actionId, file: byKey.get(key).file })) return null;
  return {
    code: `affordance_declaration_reason_unverified:${key}:${actionId}`,
    detail: `\`${actionId}\` owns no seam in ${byKey.get(key).file}, so it does not reach this type.`,
  };
}

/** Resolve the authored declarations against the population, recording a finding for each that explains nothing. */
function resolveDeclarations({ byKey, unreachableKeys, seams, actionIds, declarations, findings }) {
  const declaredByKey = new Map();
  for (const declaration of declarations) {
    const key = declaration.affordance;
    if (typeof key !== "string" || key.trim() === "") {
      findings.push({ code: "engine_affordance_declaration_invalid", detail: "A declaration has no affordance key." });
      continue;
    }
    if (declaredByKey.has(key)) findings.push({ code: `affordance_declared_twice:${key}`, detail: null });
    const parsed = parseDeclarationReason(declaration.reason);
    const rejection = declarationRejection({ byKey, unreachableKeys, seams, actionIds, key, parsed });
    if (rejection !== null) {
      findings.push(rejection);
      continue;
    }
    declaredByKey.set(key, parsed);
  }
  return declaredByKey;
}

/** The ratchet: a key that is not recorded, a marker whose count grew, and a recorded key that stopped being true. */
function ratchetFindings({ unreachableKeys, byKey, baseline, findings }) {
  const baselineKeys = new Set(baseline?.unreachable ?? []);
  const baselineKinds = histogram(baselineKeys);
  const currentKinds = histogram(unreachableKeys);
  for (const key of unreachableKeys) {
    if (baselineKeys.has(key)) continue;
    const affordance = byKey.get(key);
    findings.push({
      code: `engine_affordance_unreachable:${key}`,
      detail: affordance === undefined ? null : `${affordance.file}:${String(affordance.sites[0])}`,
    });
  }
  for (const [marker, count] of currentKinds) {
    const recorded = baselineKinds.get(marker) ?? 0;
    if (count > recorded) findings.push({ code: `affordance_kind_grew:${marker}:${recorded}->${count}`, detail: null });
  }
  for (const key of baselineKeys) {
    if (unreachableKeys.has(key)) continue;
    findings.push({
      code: `stale_affordance_baseline:${key}`,
      detail: "This affordance is no longer unreachable. Record the shrink with --record-shrinks.",
    });
  }
  return currentKinds;
}

/** The per-marker breakdown, in the declared marker order, with any marker the derivation met beyond that list. */
function kindRows({ affordances, currentKinds, rows }) {
  const extra = [...currentKinds.keys()].filter((marker) => !AFFORDANCE_MARKERS.includes(marker));
  return Object.freeze(
    AFFORDANCE_MARKERS.concat(extra).map((marker) => {
      const examined = affordances.filter((affordance) => affordance.marker === marker).length;
      const unreachable = currentKinds.get(marker) ?? 0;
      const declared = rows.filter((row) => row.marker === marker && row.declaration !== null).length;
      return Object.freeze({ marker, examined, covered: examined - unreachable, unreachable, declared });
    }),
  );
}

/**
 * The unreachable set grouped by owning type, most affordances first.
 *
 * This is the reading, and the flat list is the evidence: 264 keys spread over 178 types is a gap in BREADTH (the
 * largest type owes three), while 264 keys under six types would be a gap in depth. The baseline stays per
 * affordance - a key is what a fix retires - but a reader triaging the debt needs the groups first.
 */
function groupUnreachableByType(rows) {
  const byType = new Map();
  for (const row of rows) byType.set(row.type, [...(byType.get(row.type) ?? []), row]);
  return Object.freeze(
    [...byType.entries()]
      .map(([type, group]) =>
        Object.freeze({
          type,
          count: group.length,
          markers: Object.freeze(group.map((row) => row.marker)),
          keys: Object.freeze(group.map((row) => row.key)),
        }),
      )
      .sort((left, right) => right.count - left.count || left.type.localeCompare(right.type)),
  );
}

const MOUSE_MARKERS = Object.freeze(["receiveLeftClick", "receiveRightClick"]);

/**
 * The shape of the population, so the reading can ask out loud whether 264 is a capability gap or a coarse unit.
 *
 * Two tightenings of the same population are computed rather than argued, and they disagree: counting a menu once
 * (its mouse entries as one input surface) shrinks the population, while splitting `performAction` by the `Action`
 * selector it dispatches grows it. That disagreement is the reason the marker set is declared here and printed on
 * every run instead of being tuned to whatever number a reader finds comfortable.
 */
function populationShape({ affordances, rows }) {
  const mouseRows = rows.filter((row) => MOUSE_MARKERS.includes(row.marker));
  const mouseAffordances = affordances.filter((affordance) => MOUSE_MARKERS.includes(affordance.marker));
  const openableMenuTypes = new Set(affordances.filter((affordance) => affordance.opensAsMenu).map((a) => a.type));
  // One set per side of the tightening: the menu types that own a mouse row, and how many of those are unreachable.
  const menuTypesWithMouseRows = new Set(mouseAffordances.filter((row) => row.opensAsMenu).map((row) => row.type));
  const unreachableMenuTypesWithMouseRows = new Set(mouseRows.filter((row) => row.opensAsMenu).map((row) => row.type));
  const dispatchers = rows.filter((row) => row.marker === "performAction");
  const dispatcherSelectors = new Set(dispatchers.flatMap((row) => row.selectors));
  return Object.freeze({
    mouse: Object.freeze({
      examined: mouseAffordances.length,
      unreachable: mouseRows.length,
      insideOpenableMenus: mouseRows.filter((row) => row.opensAsMenu).length,
      openableMenuTypes: openableMenuTypes.size,
    }),
    dispatcher: Object.freeze({ rows: dispatchers.length, selectors: dispatcherSelectors.size }),
    menuCountedOnce: Object.freeze({
      examined: affordances.length - mouseAffordances.length + menuTypesWithMouseRows.size,
      unreachable: rows.length - mouseRows.length + unreachableMenuTypesWithMouseRows.size,
    }),
    splitBySelector: Object.freeze({
      examined: affordances.length - dispatchers.length + dispatcherSelectors.size,
      unreachable: rows.length - dispatchers.length + dispatcherSelectors.size,
    }),
  });
}

/**
 * The census, as data: today's tree, the register's edge, the authored declarations and the recorded baseline.
 *
 * Pure, so the falsifier can hand it a population the repository does not have. `affordances` is the derivation's
 * output; `seams` is `readRegisterSeams`'s map; `baseline` is `{ unreachable: [keys] }` or null.
 */
/**
 * Evaluate sub-branches derived from `StardewValley.TerrainFeatures/*.cs :: performToolAction`.
 * Every branch must either be claimed by a registered action in `TERRAIN_BRANCH_ACTIONS`, declared in
 * `TERRAIN_BRANCH_OUT_OF_SCOPE` (for non-Tree deferred terrain features), or else it fails by name.
 * Stale keys in either table also fail so the mapping cannot rot when game source changes.
 */
export function evaluateTerrainFeatureBranches({
  terrainBranches = [],
  actionIds = new Set(),
  coveredMap = TERRAIN_BRANCH_ACTIONS,
  outOfScopeMap = TERRAIN_BRANCH_OUT_OF_SCOPE,
}) {
  const findings = [];
  const seenKeys = new Set();
  let coveredCount = 0;
  let outOfScopeCount = 0;
  for (const branch of terrainBranches) {
    seenKeys.add(branch.key);
    const coveredActions = coveredMap[branch.key];
    if (Array.isArray(coveredActions) && coveredActions.length > 0) {
      const missingActions = coveredActions.filter((actionId) => !actionIds.has(actionId));
      if (missingActions.length > 0) {
        findings.push({
          code: `engine_affordance_branch_action_missing:${branch.key}`,
          detail: `${branch.file}:${branch.site} references unregistered action(s): ${missingActions.join(", ")}`,
        });
      } else {
        coveredCount += 1;
      }
      continue;
    }
    if (typeof outOfScopeMap[branch.key] === "string" && outOfScopeMap[branch.key].trim().length > 0) {
      outOfScopeCount += 1;
      continue;
    }
    findings.push({
      code: `engine_affordance_branch_uncovered:${branch.key}`,
      detail: `${branch.file}:${branch.site} has no covering action in TERRAIN_BRANCH_ACTIONS and no out-of-scope declaration`,
    });
  }
  if (terrainBranches.length > 0) {
    for (const key of Object.keys(coveredMap)) {
      if (!seenKeys.has(key))
        findings.push({
          code: `engine_affordance_branch_stale:${key}`,
          detail: "Branch key in TERRAIN_BRANCH_ACTIONS was not found in StardewValley.TerrainFeatures AST.",
        });
    }
    for (const key of Object.keys(outOfScopeMap)) {
      if (!seenKeys.has(key))
        findings.push({
          code: `engine_affordance_branch_stale:${key}`,
          detail: "Branch key in TERRAIN_BRANCH_OUT_OF_SCOPE was not found in StardewValley.TerrainFeatures AST.",
        });
    }
  }
  return Object.freeze({
    examined: terrainBranches.length,
    covered: coveredCount,
    outOfScope: outOfScopeCount,
    findings: Object.freeze(findings),
  });
}

export function evaluateEngineAffordanceCensus({
  affordances,
  terrainBranches = [],
  collisions = [],
  seams,
  actionIds = new Set(),
  declarations = AFFORDANCE_DECLARATIONS,
  baseline,
}) {
  const findings = collisions.map((collision) => ({
    code: `affordance_identity_collision:${collision.key}`,
    detail: `Two types named ${collision.key.split("::")[0]} both declare this marker: ${collision.files.join(", ")}.`,
  }));
  const byKey = new Map(affordances.map((affordance) => [affordance.key, affordance]));
  const { covered, unreachable } = splitByCoverage(affordances, seams);
  const unreachableKeys = new Set(unreachable.map((affordance) => affordance.key));
  const declaredByKey = resolveDeclarations({
    byKey,
    unreachableKeys,
    seams,
    actionIds,
    declarations,
    findings,
  });
  const currentKinds = ratchetFindings({ unreachableKeys, byKey, baseline, findings });
  const branchReading = evaluateTerrainFeatureBranches({ terrainBranches, actionIds });
  findings.push(...branchReading.findings);

  const rows = unreachable.map((affordance) =>
    Object.freeze({ ...affordance, declaration: declaredByKey.get(affordance.key) ?? null }),
  );

  return Object.freeze({
    examined: affordances.length,
    covered: covered.length,
    unreachable: Object.freeze(rows),
    declared: rows.filter((row) => row.declaration !== null).length,
    coveredRows: Object.freeze(covered),
    terrainBranches: branchReading,
    kinds: kindRows({ affordances, currentKinds, rows }),
    ownerGroups: groupUnreachableByType(rows),
    population: populationShape({ affordances, rows }),
    findings: Object.freeze(findings),
    hasNewUnreachable: findings.some((finding) => finding.code.startsWith("engine_affordance_unreachable:")),
  });
}

/** The baseline document `--record-shrinks` writes. One fact: the current unreachable set. */
export function baselineDocument(reading) {
  return Object.freeze({
    schemaVersion: 1,
    artifactKind: "stardew_engine_affordance_baseline",
    note:
      "The engine affordances no action reaches today, as `<owner type>::<marker>` keys. The census fails on a key " +
      "that is not here and on a marker whose count grew; --record-shrinks lowers this set and never raises it, so " +
      "accepting a new unreachable is a diff a reviewer reads.",
    unreachable: Object.freeze(
      reading.unreachable.map((row) => row.key).sort((left, right) => left.localeCompare(right)),
    ),
  });
}

function parseArgs(argv) {
  const parsed = { report: false, "record-shrinks": false };
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === "--report") {
      parsed.report = true;
      continue;
    }
    if (option === "--record-shrinks") {
      parsed["record-shrinks"] = true;
      continue;
    }
    if (!option.startsWith("--")) fail("engine_affordance_arguments_invalid", `Unexpected argument ${option}.`);
    const value = argv[++index];
    if (!value || value.startsWith("--")) fail("engine_affordance_arguments_invalid", `Missing value for ${option}.`);
    parsed[option.slice(2)] = value;
  }
  return parsed;
}

function describe(affordance) {
  const site = `${affordance.file}:${String(affordance.sites[0])}`;
  const label = affordance.playerFacing === null ? "" : ` — ${affordance.playerFacing}`;
  // `activeClickableMenu = new X` is the derivation's evidence that this type is a menu a player opens.
  const menu = affordance.opensAsMenu ? " [a menu the player opens]" : "";
  return `${affordance.key} (${site})${label}${menu}`;
}

function censusLine(reading) {
  return (
    `engine_affordance_census: affordances examined ${String(reading.examined)} · covered ${String(reading.covered)} · ` +
    `unreachable ${String(reading.unreachable.length)} · declared-out-of-scope ${String(reading.declared)}`
  );
}

function kindLines(reading) {
  return reading.kinds
    .filter((kind) => kind.examined > 0)
    .map(
      (kind) =>
        `  marker ${kind.marker}: examined ${String(kind.examined)} · covered ${String(kind.covered)} · ` +
        `unreachable ${String(kind.unreachable)} · declared ${String(kind.declared)}`,
    );
}

/**
 * The population question, asked out loud on every run: is this count a capability gap, or a coarse unit?
 * Every number here is derived from the reading, so the sentences change with the tree instead of going stale.
 */
function populationLines(reading) {
  const { mouse, dispatcher, menuCountedOnce, splitBySelector } = reading.population;
  const largest = reading.ownerGroups[0]?.count ?? 0;
  return [
    `  population: ${String(mouse.examined)} of the ${String(reading.examined)} rows are mouse input ` +
      `(receiveLeftClick, receiveRightClick) and ${String(mouse.unreachable)} of the ` +
      `${String(reading.unreachable.length)} unreachable ones are, because every menu, settings screen and minigame ` +
      `declares its own handlers; ${String(mouse.insideOpenableMenus)} of those sit inside the ` +
      `${String(mouse.openableMenuTypes)} menus the game assigns to activeClickableMenu.`,
    `  population: performAction is the opposite shape — ${String(dispatcher.rows)} rows for ` +
      `${String(dispatcher.rows)} dispatchers that between them switch on ${String(dispatcher.selectors)} distinct ` +
      "`Action` selectors, so one row can hide twenty entries.",
    `  population: two tightenings of this same population disagree — counting a menu once (its mouse entries as one ` +
      `input surface) would read ${String(menuCountedOnce.examined)} examined / ` +
      `${String(menuCountedOnce.unreachable)} unreachable, while splitting performAction by selector would read ` +
      `${String(splitBySelector.examined)} / ${String(splitBySelector.unreachable)}. Neither is applied: the ` +
      "population is the engine's, and the marker set is declared and printed rather than tuned to a comfortable number.",
    `  population: the ${String(reading.unreachable.length)} unreachable affordances are spread over ` +
      `${String(reading.ownerGroups.length)} owner types, the largest owing ${String(largest)}, so this reads as a gap ` +
      "in breadth rather than one type hiding a surface.",
  ];
}

/** The triage view: the unreachable set by owning type, largest group first. */
function groupLines(reading, { top }) {
  const groups = top === null ? reading.ownerGroups : reading.ownerGroups.slice(0, top);
  const scope = top === null ? "all" : `the ${String(groups.length)} largest`;
  return [
    `  unreachable by owner type: ${String(reading.ownerGroups.length)} groups over ` +
      `${String(reading.unreachable.length)} affordances, ${scope}`,
    ...groups.map((group) => `    ${group.type} (${String(group.count)}): ${group.markers.join(", ")}`),
  ];
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT")
      throw Object.assign(new Error(`Cannot read ${file}.`), {
        code: "engine_affordance_input_missing",
        details: { file },
      });
    throw Object.assign(new Error(`Cannot parse ${file}: ${error.message}`), {
      code: "engine_affordance_input_invalid",
      details: { file },
    });
  }
}

/** A baseline that is absent is the first recording; one that is present but unreadable is an error. */
async function readOptionalJson(file) {
  try {
    return await readJson(file);
  } catch (error) {
    if (error.code === "engine_affordance_input_missing") return null;
    throw error;
  }
}

/** How an unreachable row is reported: the bare finding, or the decision someone recorded for it. */
function dispositionOf(row) {
  if (row.declaration === null) return `engine_affordance_unreachable:${row.key}`;
  const { kind, detail } = row.declaration;
  return detail === "" ? kind : `${kind}:${detail}`;
}

/** The `--report` body: every row with its site, its label, its disposition and the selectors it dispatches. */
function reportBody({ reading, derivation }) {
  const lines = [];
  for (const affordance of reading.coveredRows)
    lines.push(`  covered ${describe(affordance)} via ${affordance.actions.join(", ")}`);
  for (const row of reading.unreachable) {
    const selectors = row.selectors.length > 0 ? ` selectors: ${row.selectors.join(",")}` : "";
    lines.push(`  unreachable ${describe(row)} — ${dispositionOf(row)}${selectors}`);
  }
  if (derivation.menusWithoutAnEntry.length > 0)
    lines.push(
      `  menus the game opens with no mouse entry and no world marker (invisible to this census): ` +
        derivation.menusWithoutAnEntry.join(", "),
    );
  return lines;
}

/** Why a recording run refused, so the reader knows which of the two refusals fired. */
function recordRefusal({ reading, existingBaseline, blocking }) {
  if (reading.hasNewUnreachable && existingBaseline !== null)
    return (
      "engine_affordance_baseline_can_only_shrink: --record-shrinks refuses to record a new unreachable " +
      "affordance. Declare it, or make an action reach it."
    );
  return (
    `engine_affordance_baseline_record_refused: ${String(blocking.length)} finding(s) other than a stale ` +
    "baseline entry. Fix them, then record the shrink."
  );
}

/**
 * Record the shrink a stale entry names. The flag has one meaning, so a recording run cannot exit 0 over a red
 * reading: anything other than a stale baseline entry is refused before anything is written.
 */
async function recordShrinks({ reading, existingBaseline, baselinePath, lines }) {
  const blocking = reading.findings.filter((finding) => !finding.code.startsWith("stale_affordance_baseline:"));
  if (blocking.length > 0) {
    console.log(lines.join("\n"));
    console.error(recordRefusal({ reading, existingBaseline, blocking }));
    process.exitCode = 1;
    return;
  }
  const document = baselineDocument(reading);
  await writeFile(baselinePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  console.log(
    `engine_affordance_baseline_recorded: ${String(document.unreachable.length)} unreachable affordances → ` +
      path.relative(REPOSITORY_ROOT, baselinePath),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const registerPath = path.resolve(REPOSITORY_ROOT, args.register ?? DEFAULT_REGISTER);
  const baselinePath = path.resolve(REPOSITORY_ROOT, args.baseline ?? DEFAULT_BASELINE);

  let sourceRoot;
  try {
    sourceRoot = assertStardewDecompileRoot(
      path.resolve(REPOSITORY_ROOT, args["source-root"] ?? STARDEW_DECOMPILE_ROOT_RELATIVE_PATH),
    );
  } catch (error) {
    console.error(`blocked: engine_affordance_tree_unavailable — ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const [register, derivation, existingBaseline, declarations] = await Promise.all([
    readJson(registerPath),
    deriveEngineAffordances({ sourceRoot }),
    readOptionalJson(baselinePath),
    args.declarations ? readJson(path.resolve(REPOSITORY_ROOT, args.declarations)) : AFFORDANCE_DECLARATIONS,
  ]);
  if (!Array.isArray(declarations))
    fail("engine_affordance_input_invalid", "The --declarations file must hold an array of {affordance, reason}.");

  if (derivation.affordances.length === 0) {
    console.error(
      `blocked: engine_affordance_population_empty — ${String(derivation.filesExamined)} C# sources under ${sourceRoot} ` +
        `declared none of the ${String(AFFORDANCE_MARKERS.length)} player entries. A population of zero agrees with ` +
        "itself, so this is blocked rather than passed.",
    );
    process.exitCode = 2;
    return;
  }

  const reading = evaluateEngineAffordanceCensus({
    affordances: derivation.affordances,
    terrainBranches: derivation.terrainBranches,
    collisions: derivation.collisions,
    seams: readRegisterSeams(register),
    actionIds: readRegisterActionIds(register),
    baseline: existingBaseline,
    declarations,
  });

  const lines = [
    censusLine(reading),
    `terrain_feature_branches: examined ${String(reading.terrainBranches.examined)} · covered ${String(reading.terrainBranches.covered)} · out-of-scope ${String(reading.terrainBranches.outOfScope)}`,
    ...kindLines(reading),
    ...populationLines(reading),
  ];
  lines.push(...groupLines(reading, { top: args.report ? null : 10 }));
  if (args.report) lines.push(...reportBody({ reading, derivation }));
  for (const finding of reading.findings)
    lines.push(`  finding ${finding.code}${finding.detail === null ? "" : ` — ${finding.detail}`}`);

  if (args["record-shrinks"]) {
    await recordShrinks({ reading, existingBaseline, baselinePath, lines });
    return;
  }

  console.log(lines.join("\n"));
  if (reading.findings.length > 0) process.exitCode = 1;
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const code = error.code ?? "engine_affordance_census_failed";
    if (code === "engine_affordance_input_missing" || code === "engine_affordance_input_invalid")
      console.error(`blocked: ${code} — ${error.message}`);
    else console.error(`${code}: ${error.message}`);
    if (error.details && Object.keys(error.details).length > 0) console.error(JSON.stringify(error.details));
    process.exitCode = 2;
  }
}
