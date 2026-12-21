/**
 * Gate: refusal_informativeness/v1
 *
 * The defect class this exists for: a refusal the companion could not act on. Each one of those was
 * found by spending a live run - `body_program_preflight_rejected` with nothing after it,
 * `invalid_tool_selector` carrying `evidence: null`, `unknown_action:cut_weeds` for an action the
 * runtime really enforces. The catalogs that define those refusals are readable offline, so ONE
 * gate can find all of them at once instead of one per run.
 *
 * What it reads (nothing else, and nothing is written):
 *   - the published action surface (`action-surface.v1.json`): every action, its arguments, its
 *     `tool:<category>` claim and whether it names `expectedTargetId`;
 *   - every refusal site in the Mod's C# sources (`ExecutionState.Rejected` receipts);
 *   - the Body Program authority's own refusal vocabulary (`PreconditionForCode`) and diagnostic
 *     construction sites (`Error(...)` / `Reject(...)` / `Rejected(...)`);
 *   - the Host plan compiler's refusals (`refused(...)` / `refusePlan(...)` / `reasonCode:`);
 *   - the Host body-hold remedy table (`remedyForBodyHold`);
 *   - the one seam that binds a refused receipt to its action (`BridgeSession.TryProjectReceipt`).
 *
 * What it asserts, per refusal class:
 *   1. the reason code is a CLOSED vocabulary - a declared family, not a free-form string;
 *   2. the refusal names the ACTION it was about;
 *   3. a failed precondition carries the two values that disagree (`expected` / `actual`);
 *   4. a class the caller can act on carries a remediation;
 *   5. a refusal that names a PRICE names the comparison it made: the currency the price is in and the
 *     amount of it the player holds (`price=` -> `currency=` + `held=`), never one side alone.
 *
 * It reports a matrix (action x refusal class -> informative / not) so the gap is visible on one
 * page. It reports; it does not fix: the Mod and the Host are out of its scope by design.
 *
 * Limits, stated rather than hidden:
 *   - A receipt site whose reason-code argument is an identifier the resolver cannot follow is
 *     reported as `unattributed` and is NOT judged. It follows two shapes: a name assigned a literal
 *     (or a member that returns one), and an `out string` carrier filled by the callee that owns the
 *     literals. A code read through an object (`resolution.ReasonCode`) is beyond it. The count is
 *     printed, so a rising number is visible rather than silent.
 *   - Price evidence built by a member is followed ONE hop into that member's own literals, and only
 *     for the price comparison: the tokens a helper renders are the tokens the caller receives, but
 *     widening every evidence check that way would let a helper's prose satisfy checks written for the
 *     wire.
 *   - A refusal whose reason code or evidence sits behind two hops (a local assigned from a call that
 *     calls a helper) is out of reach, exactly as the reason-code resolver is; it is a known ceiling,
 *     not a silent pass on the site the price check was written for.
 *   - The classes are assigned by the code's own words (the family table below). A code that
 *     matches no family is a finding, not a default: a new kind of refusal needs a decision.
 *   - Remediation is checked at the seam that OWNS it for each class, so a class whose seam is
 *     silent reports it by name (`*_remediation_missing`, `target_remediation_absent`).
 *   - A tile-kind refusal that makes a VERDICT about a place must carry a fact beside the tile the
 *     caller named (`refusal_names_nothing_actionable`), and the kind of every family's target is
 *     declared rather than exempted by code (`refusal_target_kind_undeclared`).
 * red-proof: inject  a Mod price refusal whose evidence drops `held=` ->
 * *                    `price_comparison_missing <file>:868 - ... names price= but not held=`, exit 1
 * *                    (gates/product/check-refusal-informativeness.mjs, the price rule this marker names)
 * red-proof: history  the shipped `soil_not_diggable` evidence before the soil-guidance commit, replayed by
 * *                    removing `{DescribeSoilGuidance(...)}` from its line ->
 * *                    `refusal_names_nothing_actionable soil_not_diggable:<file>:<line>`, exit 1
 * *                    (gates/product/check-refusal-informativeness.test.mjs, "FALSIFIER: the measured soil verdict")
 */

export const gateDeclaration = {
  id: "check-refusal-informativeness",
  domain: "product",
  tier: "l0",
  kind: "contract",
};

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { blankCommentsAndStrings, braceEnd, stripComments } from "../../tools/lib/gate-preamble.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const GATE = "refusal_informativeness/v1";

export const SOURCES = Object.freeze({
  surface: "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
  modRoot: "integrations/stardew",
  programAuthority: "integrations/stardew/src/Core/BodyPrograms/OpenBodyProgramJournalAuthority.cs",
  programModels: "integrations/stardew/src/Core/BodyPrograms/BodyProgramModels.cs",
  bridgeSession: "integrations/stardew/BridgeSession.cs",
  planScript: "host/src/games/stardew/tools/body-program-script.ts",
  remedy: "host/src/games/stardew/stardew-action-remedy.ts",
});
/** Directories under the Mod root that are not shipped refusal sites. */
const NOT_SHIPPED = new Set(["obj", "bin", "tests", "action-development"]);

// ---------------------------------------------------------------------------
// The closed vocabulary: one family per class, matched on the code's own words.
// ---------------------------------------------------------------------------

/**
 * Every class a refusal can belong to. `needs.remediation` names the seam that must carry the
 * countermeasure for that class; `null` means the class is reported, not actioned.
 */
export const REFUSAL_CLASSES = Object.freeze([
  Object.freeze({
    id: "program",
    rationale:
      "The program authority refused a submitted program: its shape, its graph, its bindings, or an action it cannot register/project.",
    needs: Object.freeze({ actionId: true, valuePair: true, remediation: "plan_vocabulary" }),
  }),
  Object.freeze({
    id: "body",
    rationale: "The actor's body is held or unavailable, so no action could start.",
    needs: Object.freeze({ actionId: true, valuePair: false, remediation: "body_remedy" }),
  }),
  Object.freeze({
    id: "tool",
    rationale: "The tool the request needs is not in hand, or not in the slot it named.",
    needs: Object.freeze({ actionId: true, valuePair: true, remediation: "tool_requirement" }),
  }),
  Object.freeze({
    id: "target",
    rationale: "The world target the request named is gone, changed, or was never valid there.",
    needs: Object.freeze({ actionId: true, valuePair: true, remediation: "target_reobservation" }),
  }),
  Object.freeze({
    id: "argument",
    rationale: "An argument the caller supplied does not match what the surface declares or the pack holds.",
    needs: Object.freeze({ actionId: true, valuePair: true, remediation: "plan_vocabulary" }),
  }),
  Object.freeze({
    id: "state",
    rationale:
      "The world, the inventory or the lifecycle is not in a state this action can run in. Reported with its code and its action; the caller has no argument to change.",
    needs: Object.freeze({ actionId: true, valuePair: false, remediation: null }),
  }),
]);

/** Family matchers, in decision order. A family matches when ANY of its patterns does; the report prints the winning family. */
const FAMILY_MATCHERS = Object.freeze([
  [
    "program",
    [
      /^(?:plan_|policy_identity_)/u,
      /^(?:authority_unavailable|invalid_program|invalid_node|invalid_dependency|cycle|invalid_binding|resource_conflict|tool_requirement_undeclared|execution_mismatch|no_matching_execution)$/u,
      /^(?:unknown_action|action_not_enabled|invalid_arguments)/u,
    ],
  ],
  [
    "body",
    [
      /^(?:body_owned|body_release|actor_held_by)/u,
      /^(?:actor_passed_out|cutscene_active|transient_busy|player_not_actionable|event_has_no_dialogue_box)$/u,
    ],
  ],
  ["tool", [/(?:tool)|(?:equipped)/u, /^golden_scythe_grab_override$/u]],
  [
    "target",
    [
      /(?:target)|(?:site_)/u,
      /(?:tile_occupied|tile_not_placeable|soil_|pedestal_locked|destination_|door_|warp_|mine_|location_changed|not_a_container|not_refillable|observation_binding_)/u,
    ],
  ],
  [
    "argument",
    [
      /^(?:invalid_|unsupported_|missing_|unexpected_)/u,
      /(?:not_owned_in_slot|not_owned_in_exact_slot|not_held_in_requested_slot|slot_changed|slot_occupied|item_mismatch|body_slot_mismatch|not_wearable|not_consumable|not_shippable|not_sold_here|not_giftable|not_a_warp_totem|not_usable_here|not_dyeable|no_colour|insufficient_money|out_of_stock|name_invalid|response_key|recipe_unknown|recipe_not_learned|ingredients_missing|ingredients_unavailable|quantity_mismatch|choice_for_ordinary_level|clothing_|tailoring_)/u,
    ],
  ],
  [
    "state",
    [
      /^(?:world_not_ready|farm_required|lifecycle_|no_driver|vault_not_completed|hands_not_empty|inventory_full|stamina_available|invalid_deadline|chat_egress_unavailable|chat_multiplayer_only|chat_rate_limited|level_up_|actor_moving|modal_open|no_modal_present|modal_not_|emote_busy|player_cannot_move|player_menu_open|gift_rejected_|gift_declined|gift_unanswered)/u,
      /_riding_horse$/u,
      /(?:^|_)(?:player_gone|no_farmer_at_tile|refused|not_handled|not_available|not_adjacent|not_owned|not_ready|not_started|not_found|not_current_location|not_pending|not_offered|not_riding|not_sitting|not_adjacent|no_standing_room|nothing_held|riding|seated|not_carryable|rider_mismatch|out_of_range|out_of_reach|out_of_service|unavailable|already_at_destination|already_in_progress|already_current|already_set|already_watered|already_pending|already_tilled|already_read|empty|full|locked|busy|settling|expired|invalid|unreadable|disagree|present_before|required|limit|divorced|dumped|interference|override|rejected_|unaffordable|not_built|under_construction|precondition_failed|not_purchasable|requires_dialogue|not_shakeable_today|not_consumable_here|not_refillable_here)$/u,
    ],
  ],
]);

/**
 * Codes whose words point at one class but whose meaning is another. Kept as a list of deliberate
 * decisions rather than reordered matchers, because ordering one family before another for a single
 * code leaves the next such code to be discovered by a reader instead of by this gate.
 */
export const EXPLICIT_CLASSES = Object.freeze(
  new Map([
    ["missing_expected_target_id", "argument"],
    ["missing_expected_item", "argument"],
    ["invalid_deadline", "state"],
    // THE GUARD IS ABOUT THE TILE IT REFUSES TO LOSE, not about the tool that would have swung: the scythe is in hand
    // and the argument is right, and what stops it is an immature crop or a placed thing standing there
    // (`farmhandexecutioncontroller.resourcetoolactions.cs:1516`). Its remedy is every target refusal's: another tile.
    ["sweep_would_destroy", "target"],
    // THE ACTION'S OWN DECLARATION IS WHAT IS MISSING, so this is the program class: the body wrote natively without the
    // action declaring it (`BodyHold.cs:107`), and the fix is in the registration, not in the caller's arguments or world.
    ["undeclared_native_writer", "program"],
    // THE WATER THIS CAST NAMED CANNOT BE FISHED FROM (`farmhandexecutioncontroller.fishingactions.cs:85`,
    // `:233` both carry the reason and the tile), so it is a target refusal: another spot, not another rod.
    ["water_not_fishable", "target"],
    // EVERY ENTRY BELOW IS DECIDED BY WHAT THE CODE IS ABOUT, not by the words it happens to use: `REFUSAL_CLASSES[*]`
    // above carries what each class means, and `design/operations/paired-live-instrumentation.md` the same decision beside
    // the site that emits it. Nothing counts this list any more - an undecided code is `unclassified_reason_code`.
    ["bait_not_accepted_by_pot", "argument"],
    ["building_unreachable", "target"],
    ["charged_use_would_destroy", "target"],
    ["fish_tank_rejects_item", "argument"],
    ["geode_menu_not_opened", "state"],
    ["geode_spot_not_reached", "target"],
    ["hollow_ring_no_step_out", "target"],
    ["hollow_ring_step_out_failed", "target"],
    ["item_not_owned_in_pack", "argument"],
    ["item_sold_by_another_counter", "state"],
    ["machine_load_input_not_owned_in_pack", "argument"],
    ["machine_load_unsupported_input", "argument"],
    ["native_body_timer", "body"],
    ["native_sleep_prompt_owned_by_sleep", "state"],
    ["native_world_transient", "state"],
    ["no_bait_available", "tool"],
    ["not_home", "state"],
    ["npc_interaction_out_of_reach_after_approach", "target"],
    ["npc_relationship_out_of_reach_after_approach", "target"],
    ["out_of_stamina", "state"],
    ["pedestal_occupied", "target"],
    ["pedestal_rejects_item", "argument"],
    ["program_stopped_with_unknown_dispatch", "program"],
    ["sapling_not_owned_in_pack", "argument"],
    ["shop_item_absent_from_sale", "target"],
    ["sweep_needs_cardinal_stance", "target"],
    // THE EXPLOSIVE FAMILY (`use_bomb`, `farmhandexecutioncontroller.explosiveactions.cs`). Six codes, and the classes are
    // decided by what each one is ABOUT, like the block above:
    //   argument - the pack does not hold the explosive the caller named;
    //   target   - the named place will not take it, or the blast would reach something the product refuses to destroy
    //              (another farmer, a building, a machine) - a place is protected, which is the target class' own line;
    //   state    - the world did not let the fuse finish, so nothing was detonated.
    ["bomb_not_held", "argument"],
    ["bomb_no_escape_path", "target"],
    ["bomb_target_out_of_map", "target"],
    ["bomb_target_not_standable", "target"],
    ["bomb_would_catch_a_farmer", "target"],
    ["bomb_would_catch_a_building", "target"],
    ["bomb_fuse_interrupted", "state"],
    ["use_bomb_target_changed", "target"],
    // THE GIFT-PROPOSAL FAMILY (`GiftProposalAuthority.cs`): the pack holding no such item is the ARGUMENT's question;
    // a peer absent from this lobby, our own offer unanswered and `SendProposal` throwing are the WORLD's - state.
    ["gift_item_not_held", "argument"],
    ["gift_proposal_failed", "state"],
    ["proposal_already_in_flight", "state"],
    ["recipient_not_present", "state"],
  ]),
);

/** A reason code on the wire: `snake_case`, optionally `head:parameter`. Prose fails this. */
const CODE_SHAPE = /^[a-z][a-z0-9_]*(?::[A-Za-z0-9_.,:-]+)?$/u;

/** Program codes whose refusal is about one ACTION, so the wire code has to carry its id. */
const ACTION_SCOPED_PROGRAM_CODES =
  /^(?:unknown_action|action_not_enabled|invalid_arguments|invalid_binding|resource_conflict)$/u;

/**
 * Codes whose two disagreeing values are not both in the Mod's hands.
 *
 * `policy_identity_stale` is the Host's adopted identity against the Mod's published one: the Mod
 * sees only its own half, so demanding it name both would make it invent the other. The refusal
 * still names the precondition, which is the actionable half.
 */
export const VALUE_PAIR_EXEMPT = Object.freeze(
  new Set(["authority_unavailable", "policy_identity_invalid", "policy_identity_stale"]),
);

/**
 * Plan refusals whose remedy is a smaller plan rather than a vocabulary answer. The code already
 * carries the bound (`:${state.calls}`, `:${nodes}`), so a requirement would repeat it.
 */
export const PLAN_VOCABULARY_EXEMPT = Object.freeze(
  new Set([
    "plan_script_call_cap",
    "plan_cap_exceeded",
    "plan_script_timeout",
    // An unknown action name is answered by the shape tool's own legal vocabulary, checked once below.
    "plan_script_unknown_action",
    "plan_shape_unknown_action",
    "plan_shape_unknown_family",
    // The remedy is a read call before the observation is asked for. The code names the read that was empty and the plan
    // tool's description carries the call shape; a requirement object here would name an ACTION's arguments, not a call.
    "plan_reads_an_empty_observation",
    // Same category as the line above and the same reason: no action is involved, so there is no action vocabulary to
    // teach - the rectangle the session last read belongs to another map, which the code names beside both its maps.
    "plan_observed_is_from_another_map",
  ]),
);

/**
 * The class a reason code belongs to, or null when the code names a family nothing declares.
 * The `:parameter` suffix is stripped first: `unknown_action:cut_weeds` classifies as `unknown_action`.
 */
export function classifyReasonCode(code) {
  const head = code.split(":", 1)[0];
  if (!CODE_SHAPE.test(code)) return null;
  const explicit = EXPLICIT_CLASSES.get(head);
  if (explicit !== undefined) return explicit;
  for (const [id, matchers] of FAMILY_MATCHERS) if (matchers.some((matcher) => matcher.test(head))) return id;
  return null;
}

/** A reason family is the code without its parameter, so one family covers every action it names. */
export function reasonFamilyOf(code) {
  return code.split(":", 1)[0];
}

/** `expectedTargetId` -> `expected_target_id`, so a code and a surface argument compare in one spelling. */
export function toSnakeCase(name) {
  return name.replace(/([a-z0-9])([A-Z])/gu, "$1_$2").toLowerCase();
}

/**
 * True when the reason code's own words already name an argument the published surface declares.
 * `missing_expected_target_id` tells the caller which argument is missing; `invalid_tool_selector`
 * does not, because `tool` is not the argument the request named.
 */
export function namesSurfaceArgument(code, argumentNames) {
  const family = reasonFamilyOf(code);
  for (const name of argumentNames) if (name.length >= 4 && family.includes(name)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Tokenizer (comments and strings), balanced groups, top-level splits.
// ---------------------------------------------------------------------------

const OPENERS = Object.freeze({ "(": ")", "[": "]", "{": "}", "<": ">" });

export function tokenize(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      const next = source.indexOf("\n", index + 2);
      index = next < 0 ? source.length : next;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      index = close < 0 ? source.length : close + 2;
      continue;
    }
    if (char === "$" && source[index + 1] === '"') {
      const start = index;
      index += 2;
      let value = "";
      while (index < source.length && source[index] !== '"') {
        if (source[index] === "\\") index += 1;
        value += source[index] ?? "";
        index += 1;
      }
      index += 1;
      tokens.push({ type: "interpolated", value, offset: start });
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      const start = index;
      index += 1;
      let value = "";
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\") index += 1;
        value += source[index] ?? "";
        index += 1;
      }
      index += 1;
      tokens.push({ type: quote === "`" ? "template" : "string", value, offset: start });
      continue;
    }
    if (/[A-Za-z_$]/u.test(char)) {
      const start = index;
      index += 1;
      while (/[A-Za-z0-9_$]/u.test(source[index] ?? "")) index += 1;
      tokens.push({ type: "word", value: source.slice(start, index), offset: start });
      continue;
    }
    tokens.push({ type: "punct", value: char, offset: index });
    index += 1;
  }
  return tokens;
}

function lineAt(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

function splitTopLevel(tokens, separator) {
  const groups = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (OPENERS[value] !== undefined) depth += 1;
    else if (value === ")" || value === "]" || value === "}") depth -= 1;
    else if (depth === 0 && value === separator) {
      groups.push(tokens.slice(start, index));
      start = index + 1;
    }
  }
  groups.push(tokens.slice(start));
  return groups;
}

function matchingClose(tokens, openIndex) {
  const open = tokens[openIndex]?.value;
  const close = OPENERS[open];
  if (close === undefined) return -1;
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === open) depth += 1;
    else if (value === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The `(` that opens the call whose argument list contains `at`, or -1. */
function enclosingCallOpen(tokens, at) {
  let depth = 0;
  for (let index = at - 1; index >= 0; index -= 1) {
    const value = tokens[index].value;
    if (value === ")" || value === "]" || value === "}") depth += 1;
    else if (value === "(" || value === "[" || value === "{") {
      if (depth === 0) return tokens[index].value === "(" ? index : -1;
      depth -= 1;
    }
  }
  return -1;
}

/** A reason-code expression as source text, e.g. `"unknown_action"` or `$"unknown_action:{id}"`. */
function expressionText(tokens) {
  return tokens
    .map((token) =>
      token.type === "string" || token.type === "interpolated" || token.type === "template"
        ? `${token.type === "interpolated" ? "$" : ""}"${token.value}"`
        : token.value,
    )
    .join(" ");
}

/** The code a literal or interpolated expression names, with parameters normalised to `<param>`. */
function literalCodeOf(token) {
  if (token?.type === "string" || token?.type === "template") return { code: token.value, parameterised: false };
  if (token?.type !== "interpolated") return null;
  const head = token.value.split(":", 1)[0];
  return { code: `${head}:<param>`, parameterised: token.value.includes(":") };
}

// ---------------------------------------------------------------------------
// Reads: the published action surface.
// ---------------------------------------------------------------------------

export function readActionSurface(source) {
  const parsed = JSON.parse(source);
  const actions = (parsed.actions ?? []).map((action) => {
    const argumentNames = Object.keys(action.argumentSchema ?? {});
    const claims = action.resourceTemplate?.claims ?? [];
    const toolClaim = claims.find((claim) => typeof claim.key === "string" && claim.key.startsWith("tool:"));
    return {
      actionId: action.actionId,
      lifecycle: action.lifecycle,
      argumentNames,
      targetBound: argumentNames.includes("expectedTargetId"),
      toolCategory: toolClaim === undefined ? null : toolClaim.key.slice("tool:".length),
      toolUpgradeRequirement: toolClaim === undefined ? null : toolClaim.value,
    };
  });
  if (actions.length === 0) throw new Error("action surface publishes no actions");
  return actions;
}

// ---------------------------------------------------------------------------
// Reads: the Mod's rejected-receipt sites.
// ---------------------------------------------------------------------------

/** The C# control keywords whose parenthesised condition is not an argument list. */
const CONTROL_KEYWORDS = Object.freeze(
  new Set(["if", "while", "for", "foreach", "switch", "catch", "using", "lock", "fixed", "when"]),
);

/**
 * True when the `(` at `open` opens an ARGUMENT LIST rather than a grouping or a control condition: the token before it
 * must name a callee. `receipt.State != ExecutionState.Rejected` inside an `if`, and `(a && b == ExecutionState.Rejected)`
 * inside a boolean group, both look like `( ... )` to a balance scanner and each invented a "receipt site" whose reason
 * code was empty.
 */
function isCallParenthesis(tokens, open) {
  const before = tokens[open - 1];
  if (before === undefined) return false;
  if (before.type === "word") return !CONTROL_KEYWORDS.has(before.value);
  return before.value === ")" || before.value === "]" || before.value === ">";
}

/**
 * Every place the Mod answers with a rejected receipt: the reason code it names, the evidence it carries, and the
 * member it is HANDED to. An evidence argument of `null` is the shape that cost a live run to discover.
 */
/**
 * The state spellings the Mod's own `enum ExecutionState` declares, lower-cased. Read from the declaration, because a
 * success word is not a refusal and a resolver's answer type may carry both.
 */
export function executionStateSpellings(sources) {
  const spellings = new Set();
  for (const source of Object.values(sources)) {
    const enumBody = /enum\s+ExecutionState\s*\{([\s\S]*?)\}/u.exec(source)?.[1];
    if (enumBody === undefined) continue;
    for (const member of enumBody.matchAll(/\b([A-Z]\w*)\b/gu)) spellings.add(member[1].toLowerCase());
  }
  return spellings;
}

/**
 * HOW MANY reject sites this reader still cannot follow, as a RATCHET rather than a silent count.
 *
 * Each one forwards a code through an expression (`answer.Refusal!.Value.Evidence`, a receipt field) that names no
 * vocabulary the reader can enumerate. The count is printed, the ceiling is printed beside it, and the verdict blocks when
 * the count RISES: a new unreadable shape is red, and lowering the ceiling is the work. A ceiling of zero would mean the
 * reader follows every forwarding shape; measured 2026-12-04 that is 92 sites across the Mod, and requiring zero made this
 * gate unpassable for as long as it has existed.
 */
export const UNREADABLE_CEILING = Object.freeze({
  sites: 92,
  why: "codes forwarded through an expression the extractor cannot resolve to a vocabulary it owns",
});

/**
 * The reason-code vocabularies a TYPE declares, and the bound that keeps this a reading rather than an inference.
 *
 * `<local>.ReasonCode` is how a handler forwards a resolver's answer, and the answer's own type is where the codes live
 * (`TileTargetResolution.Refused("animal_door_target_changed")`). A type is admitted only when its body holds between one
 * and `RESOLVER_LITERAL_BOUND` snake-case literals AND all of them belong to one class: an unbounded carrier such as
 * `LocalExecutionReceipt` holds every code in the Mod, and attributing a site to that set would judge it by a vocabulary it
 * does not own. Measured 2026-12-04: an unbounded version of this hop inflated the population from 490 sites / 335 codes to
 * 5276 / 940 and turned a nearly-clean gate into 17 findings, which is why the bound is part of the rule.
 */
export const RESOLVER_LITERAL_BOUND = 12;

export function resolverTypeVocabularies(sources, classify = classifyReasonCode) {
  const states = executionStateSpellings(sources);
  const vocabularies = new Map();
  for (const source of Object.values(sources)) {
    const code = stripComments(source);
    const masked = blankCommentsAndStrings(code);
    for (const match of masked.matchAll(/\b(?:record\s+struct|record|class|struct)\s+([A-Z]\w*)\b[^{;]*\{/gu)) {
      const close = braceEnd(masked, match.index + match[0].length - 1);
      if (close < 0) continue;
      const body = code.slice(match.index, close);
      const literals = new Set(
        [...body.matchAll(/"([a-z][a-z0-9_]{2,})"/gu)]
          .map((literal) => literal[1])
          .filter((literal) => !states.has(literal)),
      );
      if (literals.size === 0 || literals.size > RESOLVER_LITERAL_BOUND) continue;
      if (vocabularies.has(match[1])) continue;
      const classes = new Set([...literals].map((literal) => classify(literal)));
      if (classes.size !== 1) continue;
      vocabularies.set(match[1], { literals, classId: [...classes][0] });
    }
  }
  return vocabularies;
}

/** The type a local was declared as, from the declarator the file spells: `TileTargetResolution resolution = ...`. */
function localDeclaredType(tokens, name) {
  for (let index = 1; index < tokens.length; index += 1) {
    if (tokens[index].value !== name || tokens[index].type !== "word") continue;
    const previous = tokens[index - 1];
    if (previous?.type !== "word" || !/^[A-Z]/u.test(previous.value)) continue;
    if (tokens[index + 1]?.value !== "=" && tokens[index + 1]?.value !== ";") continue;
    return previous.value;
  }
  return null;
}

export function extractModReceiptSites(sources) {
  const sites = [];
  const unattributed = [];
  const outParamMethods = outParamCodeCarriers(sources);
  const resolverVocabularies = resolverTypeVocabularies(sources);
  const methodLiterals = methodCodeLiterals(sources);
  const tokenized = new Map();
  for (const [relativePath, source] of Object.entries(sources)) tokenized.set(relativePath, tokenize(source));
  // ONE evidence-literal map for the whole Mod, not one per file. A helper that renders a code or an evidence string may
  // be declared in a sibling file - `DescribeSoilRefusalCode` lives in `farmhandexecutioncontroller.cs` and is called from
  // `.resourcetoolactions.cs` - and a per-file map made such a site invisible to both readers that follow a helper. The
  // family the located-refusal rule exists for was exactly the family the gate could not see.
  const memberLiterals = new Map();
  for (const tokens of tokenized.values())
    for (const [name, literals] of methodStringLiterals(tokens))
      if (!memberLiterals.has(name)) memberLiterals.set(name, literals);
  for (const [relativePath, source] of Object.entries(sources)) {
    const tokens = tokenized.get(relativePath) ?? tokenize(source);
    const perFile = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type !== "word" || token.value !== "ExecutionState") continue;
      if (tokens[index + 1]?.value !== "." || tokens[index + 2]?.value !== "Rejected") continue;
      const open = enclosingCallOpen(tokens, index);
      if (open < 0 || !isCallParenthesis(tokens, open)) continue;
      const close = matchingClose(tokens, open);
      if (close < 0) continue;
      const args = splitTopLevel(tokens.slice(open + 1, close), ",");
      const stateAt = args.findIndex((group) => group.some((item) => item.value === "ExecutionState"));
      if (stateAt < 0) continue;
      const codeGroup = args[stateAt + 1] ?? [];
      const evidenceGroup = args[stateAt + 2] ?? [];
      const location = { path: relativePath, line: lineAt(source, token.offset) };
      // WHICH MEMBER RECEIVES THE CODE, read from the call whose argument list holds the refusal: the ledger funnel
      // (`RememberTerminal`) writes the receipt, while a decision record (`new ShopPurchaseOutcome(...)`) returns a value
      // its consumer settles. A bare token means different things in those two places, so the site says which it is.
      const enclosingCallee = tokens[open - 1]?.type === "word" ? tokens[open - 1].value : null;
      const evidence = evidenceText(evidenceGroup, memberLiterals);
      const literal = codeGroup.length === 1 ? literalCodeOf(codeGroup[0]) : null;
      if (literal !== null) {
        sites.push({
          ...location,
          enclosingCallee,
          code: literal.code,
          codeExpression: literal.code,
          parameterised: literal.parameterised,
          evidence,
          resolvedBy: "literal",
        });
        continue;
      }
      const name = codeGroup
        .filter((item) => item.type === "word")
        .map((item) => item.value)
        .at(-1);
      perFile.push({ location, enclosingCallee, evidence, name, expression: expressionText(codeGroup) });
    }
    // Only the names a site actually uses as a reason code are followed, one hop, in this file.
    const literalsByName = resolveCodeNames(
      tokens,
      new Set(perFile.map((entry) => entry.name).filter((name) => name !== undefined)),
    );
    for (const entry of perFile) {
      const resolved =
        entry.name === undefined
          ? undefined
          : (literalsByName.get(entry.name) ?? carriedLiterals(entry.name, outParamMethods, methodLiterals));
      // THE BOUNDED THIRD HOP, before the site is called unreadable: `resolution.ReasonCode` where the local's type is a
      // small single-class vocabulary answers with that vocabulary.
      const forwarded = /^([A-Za-z_]\w*)\s*\.\s*(?:ReasonCode|RefusalReasonCode)$/u.exec(
        (entry.expression ?? "").trim(),
      );
      const forwardedLiterals =
        (resolved === undefined || resolved.size === 0) && forwarded !== null
          ? resolverVocabularies.get(localDeclaredType(tokens, forwarded[1]) ?? "")?.literals
          : undefined;
      if (forwardedLiterals !== undefined && forwardedLiterals.size > 0) {
        for (const code of forwardedLiterals)
          sites.push({
            ...entry.location,
            enclosingCallee: entry.enclosingCallee,
            code,
            codeExpression: entry.expression,
            parameterised: false,
            evidence: entry.evidence,
            resolvedBy: `forwarded:${forwarded[1]}`,
          });
        continue;
      }
      if (resolved === undefined || resolved.size === 0) {
        unattributed.push({
          ...entry.location,
          enclosingCallee: entry.enclosingCallee,
          expression: entry.expression,
          codeExpression: entry.expression,
          evidence: entry.evidence,
        });
        continue;
      }
      for (const code of resolved)
        sites.push({
          ...entry.location,
          enclosingCallee: entry.enclosingCallee,
          code,
          // The expression the site SPELLS, which is what a bare-evidence ledger classifies on: a
          // carrier such as `scopeReason` is one decision even when it resolves to six literals.
          codeExpression: entry.expression,
          parameterised: false,
          evidence: entry.evidence,
          resolvedBy: `name:${entry.name}`,
        });
    }
  }
  return { sites, unattributed, helperCodes: helperCodeFamilies(memberLiterals) };
}

/**
 * A reason code a site never spells: `out string scopeReason` is filled by the callee, whose own body
 * holds the literals. This is the second (and last) hop the resolver follows - the caller must hand
 * the code to the name, so the name and the callee are one fact.
 */
function outParamCodeCarriers(sources) {
  const carriers = new Map();
  for (const source of Object.values(sources)) {
    const tokens = tokenize(source);
    for (let index = 0; index < tokens.length; index += 1) {
      if (tokens[index].value !== "out" || tokens[index + 1]?.value !== "string") continue;
      const name = tokens[index + 2]?.value;
      if (tokens[index + 2]?.type !== "word") continue;
      const open = enclosingCallOpen(tokens, index);
      if (open < 1) continue;
      const callee = tokens[open - 1]?.type === "word" ? tokens[open - 1].value : null;
      if (callee !== null) carriers.set(name, callee);
    }
  }
  return carriers;
}

/** Every reason-code literal inside each member body, keyed by member name. */
function methodCodeLiterals(sources) {
  const byName = new Map();
  for (const source of Object.values(sources)) {
    const tokens = tokenize(source);
    for (let index = 0; index < tokens.length; index += 1) {
      if (tokens[index].type !== "word" || tokens[index + 1]?.value !== "(") continue;
      if (tokens[index - 1]?.value === "." || tokens[index - 1]?.value === "new") continue;
      const codes = codeLiteralsInUnit(tokens, index);
      if (codes.length === 0) continue;
      const bucket = byName.get(tokens[index].value) ?? new Set();
      for (const code of codes) bucket.add(code);
      byName.set(tokens[index].value, bucket);
    }
  }
  return byName;
}

function carriedLiterals(name, outParamMethods, methodLiterals) {
  const callee = outParamMethods.get(name);
  return callee === undefined ? undefined : methodLiterals.get(callee);
}

/**
 * The reason-code families a helper CALL renders, keyed by helper name, for the callers that need one.
 *
 * A site that hands its reason code to a shared renderer holds a string the caller receives, and this file's resolver stops
 * at the call: `DescribeSoilRefusalCode(soilRefusal)` is `unattributed`, so the family the located-refusal rule exists for
 * was exactly the family the gate could not see. The helper is read rather than trusted - the families come from its OWN
 * literals - and a helper naming more than one family is left out rather than guessed at.
 */
function helperCodeFamilies(memberLiterals) {
  const families = new Map();
  for (const [name, rendered] of memberLiterals) {
    // A literal token's value arrives WITHOUT its quotes, and an interpolated one carries `{...}` places: the family is the
    // part before the first `:`, and a candidate carrying `=` is a field rather than a code.
    const found = new Set(
      rendered
        .split(/[\s;]+/u)
        .filter((candidate) => candidate.length > 0 && !candidate.includes("="))
        .map((candidate) => candidate.split(":", 1)[0])
        .filter((family) => /^[a-z][a-z0-9_]*$/u.test(family) && classifyReasonCode(family) !== null),
    );
    if (found.size === 1) families.set(name, [...found][0]);
  }
  return families;
}

/** The helper a code expression CALLS, or `null` when the expression is not a single call. */
function calledHelper(expression) {
  const call = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(expression ?? "");
  return call === null ? null : call[1];
}

/** `null` / absent / `default` are the three ways a site says nothing about the world. */
function evidenceText(group, memberLiterals = new Map()) {
  const meaningful = group.filter((item) => item.type !== "punct" || item.value !== ",");
  if (meaningful.length === 0) return { kind: "absent" };
  if (meaningful.length === 1 && meaningful[0].type === "word") {
    const word = meaningful[0].value;
    const kind = word === "null" || word === "default" ? "absent" : "expression";
    return { kind, text: word };
  }
  const text = expressionText(meaningful);
  // One hop into the members this site calls: the detail a helper renders IS the string the caller
  // receives, so a site that hands its evidence to `ShopPurchaseAffordabilityEvidence(...)` names the
  // same tokens an inline literal would. Only the price comparison reads `expanded`; every other check
  // keeps judging the wire text alone (see the limits in this file's header).
  const rendered = [];
  for (const [name, literals] of memberLiterals) {
    if (new RegExp("\\b" + name + "\\s*\\(", "u").test(text)) rendered.push(literals);
  }
  return rendered.length === 0
    ? { kind: "expression", text }
    : { kind: "expression", text, expanded: text + " " + rendered.join(" ") };
}

/**
 * One-hop resolution of the reason-code identifiers a site uses: a literal assignment to the name,
 * or the member that returns the code whose body holds the literals. Deeper indirection is
 * reported as unattributed, never guessed.
 */
function resolveCodeNames(tokens, names) {
  const byName = new Map();
  for (const name of names) {
    const codes = new Set();
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type !== "word" || token.value !== name) continue;
      if (tokens[index + 1]?.value === "=") {
        const literal = literalCodeOf(tokens[index + 2]);
        if (literal !== null && classifyReasonCode(literal.code) !== null) codes.add(literal.code);
        continue;
      }
      if (tokens[index + 1]?.value === "(" && declaredReturnsString(tokens, index))
        for (const code of codeLiteralsInUnit(tokens, index)) codes.add(code);
    }
    if (codes.size > 0) byName.set(name, codes);
  }
  return byName;
}

/** True when `name(` is a member declaration whose return type is a string. */
function declaredReturnsString(tokens, index) {
  for (let back = index - 1; back >= Math.max(0, index - 6); back -= 1) {
    const value = tokens[back]?.value;
    if (value === "string") return true;
    if (value === ";" || value === "{" || value === "}" || value === ")") return false;
  }
  return false;
}

/** The token body of the member declared at `nameIndex`, or null when it has none (expression body, stub). */
function unitBody(tokens, nameIndex) {
  let open = -1;
  for (let index = nameIndex + 1; index < tokens.length; index += 1) {
    if (tokens[index].value === "{") {
      open = index;
      break;
    }
    if (tokens[index].value === ";") return null;
  }
  if (open < 0) return null;
  const close = matchingClose(tokens, open);
  if (close < 0) return null;
  const unit = tokens.slice(open + 1, close);
  return unit.length > 4000 ? null : unit;
}

/** Every reason-code literal inside one method/local-function body (one hop, bounded). */
function codeLiteralsInUnit(tokens, nameIndex) {
  const unit = unitBody(tokens, nameIndex);
  if (unit === null) return [];
  const codes = [];
  for (const token of unit) {
    const literal = literalCodeOf(token);
    if (literal === null) continue;
    if (classifyReasonCode(literal.code) !== null) codes.push(literal.code);
  }
  return codes;
}

/**
 * Every string literal inside each declared member body, keyed by member name: the evidence a helper
 * renders. A declaration is recognised by `declaredReturnsString`, so a CALL of the same shape cannot
 * lend its neighbouring block's literals to an unrelated site.
 */
/**
 * The token run of an EXPRESSION-bodied member (`string X(...) => $"..."`), or null when the member has a block body.
 *
 * The one spelling several refusal families are built with is an arrow body - `DescribeSoilRefusalCode` renders
 * `$"soil_not_diggable:{refusal}"` - and reading only block bodies made every such family invisible to the two readers that
 * follow a helper: the evidence expansion and the code resolver. Bounded by the statement's own `;`.
 */
function expressionBody(tokens, nameIndex) {
  const collected = [];
  for (let index = nameIndex + 1; index < tokens.length && collected.length < 400; index += 1) {
    if (tokens[index].value === ";") return collected;
    if (tokens[index].value === "{") return null;
    collected.push(tokens[index]);
  }
  return null;
}

function methodStringLiterals(tokens) {
  const byName = new Map();
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].type !== "word" || tokens[index + 1]?.value !== "(") continue;
    if (tokens[index - 1]?.value === "." || tokens[index - 1]?.value === "new") continue;
    if (!declaredReturnsString(tokens, index)) continue;
    const unit = unitBody(tokens, index) ?? expressionBody(tokens, index);
    if (unit === null) continue;
    const literals = unit
      .filter((token) => token.type === "string" || token.type === "interpolated" || token.type === "template")
      .map((token) => token.value);
    if (literals.length === 0) continue;
    byName.set(tokens[index].value, literals.join(" "));
  }
  return byName;
}

// ---------------------------------------------------------------------------
// Reads: the Body Program authority's diagnostics.
// ---------------------------------------------------------------------------

/** The closed vocabulary `PreconditionForCode` declares, plus the families it matches by prefix. */
export function extractPreconditionVocabulary(source) {
  const tokens = tokenize(source);
  const at = tokens.findIndex((token) => token.type === "word" && token.value === "PreconditionForCode");
  if (at < 0) throw new Error("PreconditionForCode not found");
  let open = -1;
  for (let index = at + 1; index < tokens.length; index += 1) {
    if (tokens[index].value === "{") {
      open = index;
      break;
    }
  }
  const close = matchingClose(tokens, open);
  const body = tokens.slice(open + 1, close);
  const codes = [];
  const prefixes = [];
  for (let index = 0; index < body.length; index += 1) {
    if (body[index].type === "string") codes.push(body[index].value);
    if (body[index].type === "word" && body[index].value === "StartsWith" && body[index + 2]?.type === "string") {
      prefixes.push(body[index + 2].value);
    }
  }
  return Object.freeze({ codes: Object.freeze([...new Set(codes)]), prefixes: Object.freeze([...new Set(prefixes)]) });
}

/**
 * Every diagnostic the verifier builds. `valuePair` is true when the site supplies the two values
 * that disagree (the `expected, actual` overload) or a message that interpolates them.
 */
export function extractProgramDiagnosticSites(relativePath, source) {
  const tokens = tokenize(source);
  const sites = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "word") continue;
    if (token.value !== "Error" && token.value !== "Reject" && token.value !== "Rejected") continue;
    if (tokens[index + 1]?.value !== "(") continue;
    // The helper declarations themselves are not refusals.
    if (declaredReturnsString(tokens, index) || tokens[index - 1]?.value === "static") continue;
    const close = matchingClose(tokens, index + 1);
    if (close < 0) continue;
    const args = splitTopLevel(tokens.slice(index + 2, close), ",").filter((group) => group.length > 0);
    if (args.length === 0) continue;
    const codeGroup = args[0];
    const named = new Map();
    for (const group of args)
      if (group[0]?.type === "word" && group[1]?.value === ":") named.set(group[0].value, group.slice(2));
    // `Named("code", actionId)` names the action inside the wire code.
    const namedCall = codeGroup[0]?.value === "Named" && codeGroup[2]?.type === "string";
    const literalCode = codeGroup.length === 1 && codeGroup[0].type === "string" ? codeGroup[0].value : null;
    const code = namedCall ? codeGroup[2].value : literalCode;
    if (code === null) continue;
    // The overloads: (code,node,path) bare; (code,node,path,message) message only;
    // (code,node,path,expected,actual) and (…,message,precondition,expected,actual) carry the pair.
    const namesBothValues = named.has("expected") && named.has("actual");
    const positionalValuePair = token.value === "Error" && (args.length === 5 || args.length >= 7);
    sites.push({
      path: relativePath,
      line: lineAt(source, token.offset),
      helper: token.value,
      code,
      namesAction: namedCall,
      valuePair: namesBothValues || positionalValuePair,
      namesValues: args.length === 4 ? hasInterpolated(args) : false,
    });
  }
  return sites;
}

function hasInterpolated(groups) {
  return groups.some((group) => group.some((token) => token.type === "interpolated"));
}

/** The diagnostic rendering: the cause must reach the wire inside the message. */
export function extractDiagnosticRendering(source) {
  const wire = source.match(/WireMessage\s*=>[\s\S]*?;/u)?.[0] ?? "";
  return Object.freeze({
    rendersPrecondition: /failed_precondition=/u.test(wire),
    rendersExpected: /expected=/u.test(wire),
    rendersActual: /actual=/u.test(wire),
  });
}

// ---------------------------------------------------------------------------
// Reads: the Host plan compiler and the body-hold remedy table.
// ---------------------------------------------------------------------------

/** `refused(...)` / `refusePlan(...)` / `reasonCode: ...` — the plan compiler's refusals. */
export function extractPlanRefusalSites(source) {
  const tokens = tokenize(source);
  const sites = [];
  const push = (invocationIndex, openIndex, kind) => {
    const close = matchingClose(tokens, openIndex);
    if (close < 0) return;
    const args = splitTopLevel(tokens.slice(openIndex + 1, close), ",").filter((group) => group.length > 0);
    const codeToken = args[0]?.length === 1 ? args[0][0] : null;
    const literal = literalCodeOf(codeToken);
    if (literal === null) return;
    sites.push({
      path: SOURCES.planScript,
      line: lineAt(source, tokens[invocationIndex].offset),
      kind,
      code: literal.code,
      carriesRemediation:
        args.length >= 3 || /requirement|legal/i.test(source.slice(tokens[openIndex].offset, tokens[close].offset)),
    });
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token.type === "word" &&
      (token.value === "refused" || token.value === "refusePlan") &&
      tokens[index + 1]?.value === "("
    ) {
      push(index, index + 1, token.value);
      continue;
    }
    if (token.type === "word" && token.value === "reasonCode" && tokens[index + 1]?.value === ":") {
      const group = [tokens[index + 2]].filter((item) => item !== undefined);
      const literal = group.length === 1 ? literalCodeOf(group[0]) : null;
      if (literal === null) continue;
      // Only a refusal answer: `{ ok: false as const, reasonCode: ... }`. A shape declaration's default
      // (`reasonCode: "tool_requirement_undeclared"`) names a state, not a refusal site.
      const before = tokens.slice(Math.max(0, index - 8), index);
      if (!before.some((item) => item.value === "ok")) continue;
      // `legalActionIds`/`legalFamilies` are the vocabulary answer that makes this code actionable.
      const window = tokens.slice(index, index + 40);
      sites.push({
        path: SOURCES.planScript,
        line: lineAt(source, token.offset),
        kind: "reasonCode",
        code: literal.code,
        carriesRemediation: window.some((item) => item.value === "legalActionIds" || item.value === "legalFamilies"),
      });
    }
  }
  return sites;
}

/** The shape answer's legal vocabulary: the remediation an unknown action/family name needs. */
export function extractPlanLexicon(source) {
  return Object.freeze({
    unknownActionAnswersWithIds: /plan_shape_unknown_action[\s\S]{0,200}legalActionIds/u.test(source),
    unknownFamilyAnswersWithFamilies: /plan_shape_unknown_family[\s\S]{0,200}legalFamilies/u.test(source),
  });
}

/** The reason codes the body-hold remedy table answers, plus the prefix fallback it declares. */
export function extractRemedyVocabulary(source) {
  const cases = [...source.matchAll(/case\s+"([a-z0-9_]+)"\s*:/gu)].map((match) => match[1]);
  const fallback = source.match(/startsWith\("([a-z0-9_]+)"\)/u)?.[1] ?? null;
  return Object.freeze({ cases: Object.freeze([...new Set(cases)]), fallbackPrefix: fallback });
}

/** The one seam that binds a refused receipt to the action it was about. */
export function extractActionIdProjection(source) {
  return Object.freeze({
    resolvesFromReceiptOrBinding:
      /resolvedActionId\s*=\s*actionId\s*\?\?\s*receipt\.ActionId\s*\?\?\s*binding\?\.ActionId/u.test(source),
    refusesUnresolved:
      /!\w*I?BridgeProtocol\.IsOpaqueId\(resolvedActionId\)/u.test(source) ||
      /!BridgeProtocol\.IsOpaqueId\(resolvedActionId\)/u.test(source),
    projectsResolved: /TryProjectReceipt\(\s*receipt,\s*resolvedActionId/u.test(source),
  });
}

// ---------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------

function finding(id, subject, detail, classId = null) {
  return Object.freeze({ id, subject, detail, class: classId });
}

/**
 * @param {{ root?: string, overrides?: Record<string, string>, modSources?: Record<string, string> }} options
 * `modSources` replaces the whole C# walk: a test that wants one synthetic refusal site should not have
 * to reproduce the shipped tree to exercise it.
 */
export function checkRefusalInformativeness({ root = REPOSITORY_ROOT, overrides = {}, modSources = null } = {}) {
  const read = (relativePath) => overrides[relativePath] ?? readFileSync(path.join(root, relativePath), "utf8");
  const readModSources = () => {
    const directory = path.join(root, SOURCES.modRoot);
    const sources = {};
    const walk = (current) => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        const relative = path.relative(root, full).split(path.sep).join("/");
        if (entry.isDirectory()) {
          if (NOT_SHIPPED.has(entry.name)) continue;
          walk(full);
        } else if (entry.isFile() && entry.name.endsWith(".cs")) {
          sources[relative] = stripComments(overrides[relative] ?? readFileSync(full, "utf8"));
        }
      }
    };
    if (statSync(directory).isDirectory()) walk(directory);
    return sources;
  };

  const readCode = (relativePath) => stripComments(read(relativePath));
  const actions = readActionSurface(read(SOURCES.surface));
  const shippedModSources = modSources ?? readModSources();
  const receiptSites = extractModReceiptSites(shippedModSources);
  const programAuthoritySource = readCode(SOURCES.programAuthority);
  const preconditionVocabulary = extractPreconditionVocabulary(programAuthoritySource);
  const programSites = extractProgramDiagnosticSites(SOURCES.programAuthority, programAuthoritySource);
  const rendering = extractDiagnosticRendering(readCode(SOURCES.programModels));
  const planSites = extractPlanRefusalSites(readCode(SOURCES.planScript));
  const planLexicon = extractPlanLexicon(readCode(SOURCES.planScript));
  const remedy = extractRemedyVocabulary(readCode(SOURCES.remedy));
  const projection = extractActionIdProjection(readCode(SOURCES.bridgeSession));

  const codes = collectVocabulary({ receiptSites, preconditionVocabulary, programSites, planSites, remedy });
  const priceSites = priceRefusalSites(receiptSites.sites);
  const classOf = (code) => codes.get(reasonFamilyOf(code))?.class ?? classifyReasonCode(reasonFamilyOf(code));
  const classNeeds = new Map(REFUSAL_CLASSES.map((entry) => [entry.id, entry.needs]));
  const bareRefusals = checkBareRefusals(receiptSites);
  const located = checkLocatedRefusals({
    sites: receiptSites.sites,
    unattributed: receiptSites.unattributed,
    helperCodes: receiptSites.helperCodes,
  });

  const findings = [
    ...checkClosedVocabulary(codes),
    ...checkActionIdentity(projection),
    ...checkProgramDiagnostics({ programSites, rendering, classOf, classNeeds }),
    ...checkReceiptFacts({
      sites: receiptSites.sites,
      classOf,
      classNeeds,
      argumentNames: surfaceArgumentNames(actions),
    }),
    ...checkRemediation({
      codes,
      classOf,
      classNeeds,
      planSites,
      remedy,
      planLexicon,
      toolActions: actions.filter((action) => action.toolCategory !== null),
      targetSites: receiptSites.sites,
      modSources: shippedModSources,
    }),
    ...checkPriceComparison(priceSites),
    ...bareRefusals.findings,
    ...located.findings,
  ];

  const classStatus = new Map();
  for (const refusalClass of REFUSAL_CLASSES) classStatus.set(refusalClass.id, classVerdict(refusalClass.id, findings));

  const matrix = buildMatrix(actions, classStatus);
  const tally = (verdict) =>
    matrix.reduce((total, row) => total + Object.values(row.cells).filter((cell) => cell === verdict).length, 0);
  const informative = tally("informative");
  const notInformative = tally("not_informative");

  return Object.freeze({
    gate: GATE,
    verdict:
      findings.length === 0 && receiptSites.unattributed.length <= UNREADABLE_CEILING.sites ? "passed" : "blocked",
    unreadableCeiling: UNREADABLE_CEILING,
    classVerdicts: Object.freeze(Object.fromEntries([...classStatus.entries()])),
    actions: Object.freeze(actions.map((action) => action.actionId)),
    vocabulary: Object.freeze(
      [...codes.values()]
        .map((entry) =>
          Object.freeze({
            family: entry.family,
            class: entry.class,
            codes: Object.freeze([...entry.codes].sort()),
            provenance: Object.freeze([...entry.provenance].sort()),
          }),
        )
        .sort((left, right) => left.family.localeCompare(right.family)),
    ),
    unattributed: Object.freeze(receiptSites.unattributed.sort((left, right) => left.path.localeCompare(right.path))),
    bareAllowed: Object.freeze(bareRefusals.bareAllowed),
    bareUnaccounted: Object.freeze(
      bareRefusals.unaccounted.sort((left, right) =>
        `${left.path}:${left.line}`.localeCompare(`${right.path}:${right.line}`),
      ),
    ),
    located: Object.freeze({
      examined: located.counts.examined,
      unreadable: located.counts.unreadable,
      observationShaped: located.counts.observationShaped,
      undeclared: located.counts.undeclared,
      kinds: located.counts.kinds,
    }),
    counts: Object.freeze({
      actions: actions.length,
      receiptSites: receiptSites.sites.length,
      priceRefusals: priceSites.length,
      programSites: programSites.length,
      planSites: planSites.length,
      reasonFamilies: codes.size,
      reasonCodes: [...codes.values()].reduce((total, entry) => total + entry.codes.size, 0),
      bareRefusals: bareRefusals.counts.sites,
      bareAllowed: bareRefusals.counts.allowed,
      bareUnaccounted: bareRefusals.counts.unaccounted,
      locatedRefusals: located.counts.examined,
      locatedUnreadable: located.counts.unreadable,
    }),
    findings: Object.freeze(
      dedupe(findings).sort((left, right) =>
        `${left.id}:${left.subject}`.localeCompare(`${right.id}:${right.subject}`),
      ),
    ),
    matrix: Object.freeze(matrix),
    summary: Object.freeze({ informative, notInformative, cells: informative + notInformative }),
  });
}

/** One finding per distinct (id, subject, detail): two sites on one line are one fact to the reader. */
function dedupe(items) {
  const seen = new Set();
  const kept = [];
  for (const item of items) {
    const key = `${item.id}:${item.subject}:${item.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(item);
  }
  return kept;
}

/** Every reason family the tree declares, with the layer that declares it. */
function collectVocabulary({ receiptSites, preconditionVocabulary, programSites, planSites, remedy }) {
  const codes = new Map();
  const remember = (code, provenance) => {
    const family = reasonFamilyOf(code);
    const entry = codes.get(family) ?? {
      family,
      class: classifyReasonCode(family),
      codes: new Set(),
      provenance: new Set(),
    };
    entry.codes.add(code);
    entry.provenance.add(provenance);
    codes.set(family, entry);
  };
  for (const site of receiptSites.sites) remember(site.code, `mod_receipt:${site.path}`);
  for (const code of preconditionVocabulary.codes) remember(code, "program_authority:vocabulary");
  for (const prefix of preconditionVocabulary.prefixes) remember(`${prefix}<param>`, "program_authority:vocabulary");
  for (const site of programSites) remember(site.code, `program_authority:${site.helper}`);
  for (const site of planSites) remember(site.code, `plan:${site.kind}`);
  for (const code of remedy.cases) remember(code, "body_remedy:case");
  return codes;
}

/** 1. The closed vocabulary: a code a caller cannot reason about is a finding, not a default. */
function checkClosedVocabulary(codes) {
  const findings = [];
  for (const [family, entry] of codes) {
    const provenance = [...entry.provenance].sort().slice(0, 3).join(", ");
    if (!CODE_SHAPE.test(family))
      findings.push(finding("free_form_reason_code", family, `a reason code that is not a code at all: ${provenance}`));
    else if (entry.class === null)
      findings.push(
        finding(
          "unclassified_reason_code",
          family,
          `no declared family matches it (${provenance}): decide which class it belongs to`,
        ),
      );
  }
  return findings;
}

/** 2. The action the refusal was about: one seam owns this for receipts. */
function checkActionIdentity(projection) {
  if (projection.resolvesFromReceiptOrBinding && projection.refusesUnresolved && projection.projectsResolved) return [];
  return [
    finding(
      "action_id_projection",
      SOURCES.bridgeSession,
      "a refused receipt must reach the caller bound to an action id: the projection has to resolve `actionId ?? receipt.ActionId ?? binding?.ActionId` and refuse to project when it cannot",
    ),
  ];
}

/** 3. A failed precondition carries the two values that disagree, rendered into the wire message. */
function checkProgramDiagnostics({ programSites, rendering, classOf, classNeeds }) {
  const findings = [];
  for (const site of programSites) {
    const exempt = VALUE_PAIR_EXEMPT.has(reasonFamilyOf(site.code));
    if (site.valuePair || site.namesValues || exempt) continue;
    if (classNeeds.get(classOf(site.code) ?? "program")?.valuePair === false) continue;
    findings.push(
      finding(
        "program_value_pair_missing",
        `${site.path}:${site.line}`,
        `${site.code} is emitted with no expected/actual pair, so the refusal renders expected=unspecified actual=unspecified`,
        "program",
      ),
    );
  }
  for (const [name, ok] of [
    ["failed_precondition", rendering.rendersPrecondition],
    ["expected", rendering.rendersExpected],
    ["actual", rendering.rendersActual],
  ]) {
    if (!ok)
      findings.push(
        finding(
          "diagnostic_rendering_missing",
          SOURCES.programModels,
          `WireMessage never renders ${name}=, so the cause stays inside the Mod`,
          "program",
        ),
      );
  }
  for (const site of programSites) {
    if (classOf(site.code) !== "program" || site.namesAction) continue;
    if (!ACTION_SCOPED_PROGRAM_CODES.test(reasonFamilyOf(site.code))) continue;
    findings.push(
      finding(
        "program_action_named_missing",
        `${site.path}:${site.line}`,
        `${site.code} does not name the action it refused; the caller cannot tell which node to fix`,
        "program",
      ),
    );
  }
  return findings;
}

/** 4. A class the caller can act on carries the fact it must change. */
function checkReceiptFacts({ sites, classOf, classNeeds, argumentNames }) {
  const findings = [];
  for (const site of sites) {
    const needs = classNeeds.get(classOf(site.code));
    if (needs === undefined || needs.valuePair === false) continue;
    if (site.evidence.kind !== "absent") continue;
    // An argument refusal whose own words name the surface argument already says what to fix.
    if (classOf(site.code) === "argument" && namesSurfaceArgument(site.code, argumentNames)) continue;
    if (classOf(site.code) === "argument" && reasonFamilyOf(site.code).startsWith("missing_")) continue;
    findings.push(
      finding(
        "receipt_fact_missing",
        `${site.path}:${site.line}`,
        `${site.code} is a ${classOf(site.code)} refusal with no evidence: the caller is told it failed and not what the world had`,
        classOf(site.code),
      ),
    );
  }
  return findings;
}

/**
 * The refusals ALLOWED to carry no evidence, one line per reason-code expression, each stating why that expression is
 * the whole of what the site knew.
 *
 * The defect class this list exists for: a handler reads a value to make a decision and then throws it away, so the
 * caller is told the action failed and not what the world had - `watering_can_empty` with no `water_left=`, a
 * `farm_required` that never names the location it just tested. Every entry below is a family whose code IS the fact
 * ("the save is not loaded", "a different soul holds the body"), and every other bare site in the tree now publishes
 * what its guard read.
 *
 * The list EXPIRES: an entry whose expression no bare site uses any more fails as
 * `refusal_allow_list_entry_expired`, so a family that gets fixed cannot leave its excuse behind, and an entry cannot rot
 * into a blanket permission nobody re-read.
 *
 * An entry that names the member the code is handed to (`handedTo`) is SCOPED: it excuses only a site whose own call hands
 * the code to that member, so the same token written to the ledger funnel beside no evidence is still
 * `refusal_drops_a_fact_it_read`. That is the shape of a DECISION record - a value its consumer settles - and it is the
 * only shape a scope may name.
 */
export const BARE_REFUSALS_WITH_NOTHING_TO_SAY = Object.freeze([
  Object.freeze({
    code: "scopeReason",
    why: "the scope proof's own refusal word: WHICH identity fact refused is the whole answer, and on the failing branch there is no actor to describe",
  }),
  Object.freeze({
    code: "guardReason",
    why: "the same carrier on the request-shaped handlers: the code names the identity fact and the failing branch holds no value to publish",
  }),
  Object.freeze({
    code: "world_not_ready",
    why: "the save is not loaded: there is no world value in scope to publish, and the code is the entire fact",
  }),
  Object.freeze({
    code: "missing_expected_target_id",
    why: "the argument was blank or absent, and the empty argument IS the fact the code names",
  }),
  Object.freeze({
    code: "missing_expected_item",
    why: "the same for the item argument: nothing was named, so there is nothing to quote back",
  }),
  Object.freeze({
    code: "vault_not_completed",
    why: "the save's own mail flag ccVault is absent, and the code names the missing flag",
  }),
  Object.freeze({
    code: "no_driver",
    why: "the save's own canDriveYourselfToday and the driver-on-duty test are both false: one fact, named",
  }),
  Object.freeze({
    code: "location_unavailable",
    why: "the actor's currentLocation is null, so there is no location to name",
  }),
  Object.freeze({
    code: "purchaseRefusal",
    handedTo: "ShopPurchaseOutcome",
    why:
      "the code is handed to the ONE record that decides a purchase's state, whose consumer writes the receipt at the " +
      "ledger funnel with the purchase receipt beside it (shopactions.cs RequestLocalShopPurchase: money_before/after, " +
      "owned_before/after, stock, clicks, drops), and the code itself names what refused it - the engine's own reason or " +
      "the item id",
  }),
]);

/**
 * A bare refusal is honest only when its code says everything the site knew.
 *
 * The population is every rejected-receipt site the Mod ships, taken from the same extraction the rest of this gate
 * reads - no second walk and no hand-written action list. A site whose evidence argument is `null` must be accounted
 * for by {@link BARE_REFUSALS_WITH_NOTHING_TO_SAY}; one that is not read a value and then refused anyway. The failure
 * names the exact site as `refusal_drops_a_fact_it_read:<file>:<line>:<code>`, which is a one-line change while the
 * handler is still open.
 *
 * A scoped entry excuses only the member it names: a site that hands the same code to anything else - the ledger funnel
 * above all - is still a finding, so adding an entry for a decision seam cannot excuse a receipt written with no fact.
 */
export function checkBareRefusals({ sites, unattributed }) {
  const findings = [];
  const allowed = new Map(BARE_REFUSALS_WITH_NOTHING_TO_SAY.map((entry) => [entry.code, entry]));
  const used = new Map();
  const unaccounted = [];
  const everySite = [...sites, ...unattributed.map((entry) => ({ ...entry, code: entry.codeExpression }))];
  for (const site of everySite) {
    if (site.evidence?.kind !== "absent") continue;
    const expression = site.codeExpression ?? site.code;
    const entry = allowed.get(expression);
    // A scoped exemption covers the member it names and nothing else: the same token at the funnel is a receipt with no
    // fact, which is exactly what this rule exists to catch.
    const covered = entry !== undefined && (entry.handedTo === undefined || entry.handedTo === site.enclosingCallee);
    if (!covered) {
      unaccounted.push({ path: site.path, line: site.line, code: expression });
      findings.push(
        finding(
          "refusal_drops_a_fact_it_read",
          `${site.path}:${site.line}:${expression}`,
          entry === undefined
            ? `${expression} refuses with no evidence and is not on the list of codes that ARE the fact: publish what the guard read as bounded key=value fields, or state here why there is nothing to say`
            : `${expression} is exempt only where it is handed to ${entry.handedTo}, and this site hands it to ${site.enclosingCallee ?? "no member"}: publish what the guard read as bounded key=value fields`,
        ),
      );
      continue;
    }
    used.set(expression, (used.get(expression) ?? 0) + 1);
  }
  const bareAllowed = [];
  for (const entry of BARE_REFUSALS_WITH_NOTHING_TO_SAY) {
    const count = used.get(entry.code) ?? 0;
    if (count === 0) {
      findings.push(
        finding(
          "refusal_allow_list_entry_expired",
          entry.code,
          `no bare refusal uses ${entry.code} any more, so this exemption has outlived the site it was written for: delete it, or the next bare site of that shape will hide behind it`,
        ),
      );
      continue;
    }
    bareAllowed.push({ code: entry.code, handedTo: entry.handedTo ?? null, sites: count, why: entry.why });
  }
  const allowedSites = [...used.values()].reduce((total, count) => total + count, 0);
  return {
    findings,
    unaccounted,
    bareAllowed,
    counts: { sites: allowedSites + unaccounted.length, allowed: allowedSites, unaccounted: unaccounted.length },
  };
}

/** 6. A refusal that names a price names the comparison it made. */

/**
 * The tokens a price refusal owes its caller: the price is one side, and the other side is the amount
 * held in the currency that price is denominated in.
 *
 * Measured round42 (live): `shop_purchase` rejected `insufficient_money` eight times on
 * `shop=SeedShop;item=(O)474;price=80;currency=money;available=20` - goods, price, currency and the
 * "available" amount all named, and the balance never named AS a balance, because `available=` beside
 * `price=` reads as stock. The companion could not tell whether she was 5g or 5000g short. The sibling
 * fixed the round before (`shop_counter_out_of_reach`, naming `owner_tile` ... `actor_tile` ...
 * `radius=`) is the same family: naming one side of a comparison is half a refusal, not one.
 *
 * The population is every Mod refusal whose evidence names `price=`, read from the shipped sources, so a
 * price refusal written tomorrow is covered by construction and an empty population is a blocked reading
 * rather than a pass.
 */
const PRICE_TOKEN = /(?:^|[;|,{}]\s*)price=/u;
const PRICE_COMPANIONS = Object.freeze([
  Object.freeze({
    token: "currency",
    matcher: /(?:^|[;|,{}]\s*)currency=/u,
    requirement: "the currency the price is denominated in",
  }),
  Object.freeze({
    token: "held",
    matcher: /(?:^|[;|,{}]\s*)held=/u,
    requirement: "the amount of that currency the player holds",
  }),
]);

/** Every Mod refusal site whose evidence states a price, read from the sources rather than a list. */
export function priceRefusalSites(sites) {
  return sites.filter(
    (site) =>
      site.evidence.kind === "expression" && PRICE_TOKEN.test(site.evidence.expanded ?? site.evidence.text ?? ""),
  );
}

function checkPriceComparison(priceSites) {
  if (priceSites.length === 0)
    return [
      finding(
        "price_refusal_population_empty",
        SOURCES.modRoot,
        "no Mod refusal names price=, so the price comparison was not measured: zero population is a blocked reading, not a pass",
        "argument",
      ),
    ];
  const findings = [];
  for (const site of priceSites) {
    const text = site.evidence.expanded ?? site.evidence.text ?? "";
    for (const companion of PRICE_COMPANIONS) {
      if (companion.matcher.test(text)) continue;
      findings.push(
        finding(
          "price_comparison_missing",
          `${site.path}:${site.line}`,
          `${site.code} names price= but not ${companion.token}= (${companion.requirement}): the refusal states one side of the comparison it made, so the caller cannot act on it`,
          "argument",
        ),
      );
    }
  }
  return findings;
}

/** 5. Remediation, at the seam that owns it for each class. */
function checkRemediation({
  codes,
  classOf,
  classNeeds,
  planSites,
  remedy,
  planLexicon,
  toolActions,
  targetSites,
  modSources,
}) {
  const findings = [];
  const bodyCodes = [...codes.values()].filter(
    (entry) => entry.class === "body" || (entry.class === "state" && entry.family.startsWith("body_")),
  );
  for (const entry of bodyCodes) {
    if (remedy.cases.includes(entry.family)) continue;
    if (remedy.fallbackPrefix !== null && entry.family.startsWith(remedy.fallbackPrefix)) continue;
    findings.push(
      finding(
        "body_remediation_missing",
        entry.family,
        "no remedy case answers this hold, so the caller is told the body is held and not how to release it",
        "body",
      ),
    );
  }
  for (const site of planSites) {
    if (classNeeds.get(classOf(site.code))?.remediation !== "plan_vocabulary") continue;
    if (site.carriesRemediation) continue;
    if (PLAN_VOCABULARY_EXEMPT.has(reasonFamilyOf(site.code))) continue;
    findings.push(
      finding(
        "plan_remediation_missing",
        `${site.path}:${site.line}`,
        `${site.code} refuses a caller-actionable request without the vocabulary that would let one attempt teach it`,
        classOf(site.code),
      ),
    );
  }
  for (const action of toolActions) {
    if (typeof action.toolUpgradeRequirement === "string" && action.toolUpgradeRequirement.length > 0) continue;
    findings.push(
      finding(
        "tool_requirement_missing",
        action.actionId,
        "the surface declares a tool category but no upgrade requirement, so a tool refusal cannot say which tool satisfies it",
        "tool",
      ),
    );
  }
  for (const [ok, detail] of [
    [
      planLexicon.unknownActionAnswersWithIds,
      "an unknown action name is refused without the legal action ids, so the caller learns its guess was wrong and not what to name",
    ],
    [
      planLexicon.unknownFamilyAnswersWithFamilies,
      "an unknown family name is refused without the legal families, so the caller learns its guess was wrong and not what to name",
    ],
  ]) {
    if (!ok) findings.push(finding("plan_lexicon_missing", SOURCES.planScript, detail, "program"));
  }
  const targetRemediation = targetReobservationSeam(targetSites, classOf, modSources);
  if (!targetRemediation.present)
    findings.push(
      finding(
        "target_remediation_absent",
        targetRemediation.subject,
        "a stale/changed target refusal names the target and stops: nothing in the refusal path tells the caller to re-observe and use the freshly published id",
        "target",
      ),
    );
  return findings;
}

/**
 * 7. A refusal about a PLACE says where the caller can act - and the KIND of its target decides whether that demand
 * applies, so the rule is a property of the target rather than twenty exemptions.
 *
 * THE DEFECT. Measured 2026-11-10 (run A6): `soil_not_diggable:not_map_diggable` reached the companion with
 * `target=13,10` - the tile she had just named - and nothing else. So "this ground is dead" and "aim somewhere else"
 * were the same token, she hand-wrote 33 coordinates outside the strip, and 27 of them came back the same way: the
 * evidence echoed the request, so every field it carried was a field she already had.
 *
 * THE PROPERTY, per tile-kind refusal that makes a VERDICT about the tile: the evidence must carry at least one fact
 * beside the requested tile - which tile the action WOULD take, how many it would take, or what the tile actually holds.
 * A verdict that only repeats the question teaches nothing.
 *
 * THE EXEMPTIONS ARE SHAPES AND KINDS, NOT CODES. A `*_changed` / `*_gone` / `*_not_found` refusal is an OBSERVATION:
 * the world moved, and the remedy is a fresh read, which `checkRemediation` already demands for this class
 * (`target_reobservation`). The `entity`, `destination` and `none` kinds are exempt as KINDS with the reason attached to
 * the kind: an NPC, a mine floor and a warp destination are not places, so no position exists to publish.
 *
 * POPULATION, from the authority: every rejected-receipt site the same extraction reads, filtered by the declared kind of
 * its family, so a refusal written tomorrow is judged by what its own code says about its target and nothing here needs an
 * edit. A family whose words declare no kind is a finding of its own (`refusal_target_kind_undeclared`): the taxonomy
 * has to stay total, and a new kind of target needs a decision rather than a default.
 *
 * LIMIT, stated rather than hidden: a site whose evidence is rendered by a helper call or is a bare member chain is not
 * judged, because the fields the caller receives live in another function. The count is printed as `unreadable`, so a
 * handled site cannot hide inside it silently.
 */
export const TARGET_KINDS = Object.freeze([
  Object.freeze({
    id: "tile",
    rationale: "a place on a map: a tile, the ground on it, or the crop, object or container standing there",
  }),
  Object.freeze({
    id: "entity",
    rationale: "a named thing rather than a place - an NPC, a farm animal, a pack item, a machine's own identity",
  }),
  Object.freeze({
    id: "destination",
    rationale: "a place named by a transition rather than by coordinates - a warp target, a mine floor, a door",
  }),
  Object.freeze({
    id: "none",
    rationale: "the refusal is about the pack, the body or the world state, so it has no target to locate",
  }),
]);

/**
 * Decision order: a travel word wins over a creature word, and a tile is what a target-class refusal is about by default.
 *
 * THE LINE THE TWO KINDS ARE SPLIT ON, because every group below turns on it: a TILE is a place the caller can answer with
 * ANOTHER POSITION - the caller's remedy is expressed in coordinates, so the refusal owes a coordinate beside the one it
 * was handed. An ENTITY is a thing the request bound by ID - an NPC, an animal, a machine, a pack item - so its remedy is
 * another id or a fresh read, and no position exists for it to publish. A word joins the tile list when the shipped site
 * refuses a POSITION (the tile, the ground, the thing standing on it) rather than a binding.
 */
const TARGET_KIND_MATCHERS = Object.freeze([
  [
    "destination",
    [/(?:destination|warp|door|mine_(?:elevator|entrance|exit|ladder)|obelisk|route|selector|transition)/u],
  ],
  [
    "entity",
    [
      /(?:npc|animal|pet_|_pet|horse|shop|tailoring|machine|wearable|name_entity|level_up|pedestal|prize|item|watering_can|_rod)/u,
    ],
  ],
  [
    "tile",
    [
      /(?:tile|soil|ground|grass|weed|crop|plant|seed|sapling|fertil|harvest|forage|rock|stone|tree|stump|debris|clump|bush|pan_site|raft|refill|fence|crab_pot|bait|container|artifact_spot|place_owned|remove_placed|furniture|cask|sign|silo|shipping_bin|mannequin|trough|bowl|target|sweep|color|door_gate)/u,
      // WHAT A CHARGED USE WOULD DESTROY IS THE THING STANDING ON A TILE, and the code says so itself: it carries the
      // occupant's kind and tile (`charged_use_would_destroy:keg:58,9`, farmhandexecutioncontroller.resourcetoolactions.cs:730).
      // The caller answers with another tile or with the occupant moved off this one, so the target is the place - the same
      // answer as its sibling `sweep_would_destroy`, whose evidence names the tiles it protects.
      /(?:would_destroy)/u,
      // A SPOT THE ROOM FURNISHES RATHER THAN THE MAP - the blacksmith's counter tile `open_geode` needs, and the artifact
      // spot `dig_artifact_spot` needs. `geode_spot_not_reached` refuses when that counter tile is absent, Clint is not in
      // the room, or the actor does not stand below it (farmhandexecutioncontroller.geodeactions.cs:ExecuteOpenGeode), so the
      // subject is a position, not an entity the request bound.
      /(?:spot)/u,
      // THE STEP OUT OF THE TILE THE ACTOR OCCUPIES: `hollow_ring_no_step_out` refuses when the target is the tile she stands
      // on and no neighbour admits her, and `hollow_ring_step_out_failed` when the walk out of it did not move her
      // (farmhandexecutioncontroller.resourcetoolactions.cs:TryBeginToolApproach and farmhandexecutioncontroller.resourcetoolactions.cs:CompleteToolApproach). Both name the target tile and its ring.
      /(?:step_out)/u,
      // A BODY OF WATER IS GROUND THE CAST NAMES BY TILE: `water_not_fishable` carries `location=;tile=x,y` for the water it
      // will not fish (farmhandexecutioncontroller.fishingactions.cs:85,:233-239), so fishing from it is a place refusal.
      // `watering_can_not_refillable` keeps the entity kind it already had, because a creature word is asked first.
      /(?:water)/u,
      // A BUILDING'S TARGET IS ITS FOOTPRINT AND THE TILES BESIDE IT: `building_unreachable` refuses when the contact tiles
      // are empty - "there is nothing to stand beside" (farmhandexecutioncontroller.facilityactions.cs:TryBeginBuildingApproach and farmhandexecutioncontroller.facilityactions.cs:BuildingApproachTargets) -
      // which is the tile kind's own question, the same one `silo_*` and `crab_pot_*` answer.
      /(?:building)/u,
    ],
  ],
]);

/**
 * The declared kind of a family's target, or `null` when its words declare none. A family outside the target class has
 * no target to locate, which is the `none` kind rather than an absence of an answer.
 */
export function declaredTargetKind(family) {
  if (classifyReasonCode(family) !== "target") return "none";
  for (const [id, matchers] of TARGET_KIND_MATCHERS) if (matchers.some((matcher) => matcher.test(family))) return id;
  return null;
}

/** The kind of target a reason code is about, or `null` when its family declares none. */
export function targetKindOf(code) {
  return declaredTargetKind(reasonFamilyOf(code));
}

/**
 * A refusal whose whole subject is the world MOVING: its remedy is a fresh observation, which `checkRemediation` owns for
 * this class, so demanding a replacement position here would answer a question the code has already answered.
 */
const OBSERVATION_SHAPED_TARGET =
  /_(?:changed|changed_under_us|moved|gone|missing|not_found|unavailable|not_available|not_bound)$/u;

/** The keys that carry back the tile the CALLER named - a refusal made only of these has said nothing new. */
const REQUEST_ECHO_KEYS = Object.freeze(
  new Set(["target", "targets", "tile", "published", "expected", "expected_target_id", "actual", "live", "identity"]),
);

/** One `key=` in a Mod evidence expression, C# interpolation and literals alike. */
const EVIDENCE_FIELD = /(?:^|[;|,{(\s])([A-Za-z_][A-Za-z0-9_]*)\s*=/gu;

/**
 * The keys whose value is a place or a population: a position (`k=x,y`), a reach or a distance, a count of tiles. Both
 * spellings are what the Mod's own refusals already publish (`target=58,9`, `standable_tiles=0`, `closest=49,14`,
 * `diggable_nearest=58,9`).
 */
const POSITION_OR_COUNT =
  /(?:tiles|_count|rows|_found|in_area|nearest|closest|distance|stand_at|standable|radius|reach|_tile|actor|owner)/u;

/**
 * A refusal evidence expression this gate can read: a helper call is read through that helper's own literals (the fields
 * the caller receives ARE the helper's tokens), so a call is only unreadable when nothing could be followed. A bare member
 * chain (`this . revision`) is another function's value and is not judged.
 */
function readableEvidence(evidence) {
  const text = evidence?.expanded ?? evidence?.text;
  if (typeof text !== "string" || text.length === 0) return false;
  if (text.includes("(") && evidence?.expanded === undefined) return false;
  return !/^[A-Za-z_][A-Za-z0-9_]*(\s*\.\s*[A-Za-z_][A-Za-z0-9_]*)+$/u.test(text.trim());
}

/** The evidence text this rule judges: the helper-expanded form when one was read, the site's own expression otherwise. */
function judgeableEvidence(evidence) {
  return evidence?.expanded ?? evidence?.text ?? "";
}

/** The facts one evidence expression publishes besides the tile the request already named. */
function factsBeyondRequest(text) {
  const facts = [];
  for (const match of text.matchAll(EVIDENCE_FIELD)) {
    const key = match[1];
    if (REQUEST_ECHO_KEYS.has(key)) continue;
    facts.push(POSITION_OR_COUNT.test(key) ? `${key} (position/count)` : key);
  }
  return facts;
}

/**
 * Every tile-kind VERDICT refusal must carry a fact beyond the tile it was asked about.
 *
 * Population: the rejected-receipt sites, filtered by the declared kind of their family and then by the observation shape
 * of their code - both derived, neither a list. An empty population is reported as a blocked reading instead of a pass,
 * because a rule that examined nothing has proved nothing.
 */
export function checkLocatedRefusals({ sites, unattributed = [], helperCodes = new Map() }) {
  const findings = [];
  const kinds = new Map();
  const counts = { examined: 0, unreadable: 0, observationShaped: 0, undeclared: 0 };
  // TWO WAYS A SITE NAMES ITS FAMILY: the resolved code it carries, and the helper whose single family the resolver could
  // not follow (`DescribeSoilRefusalCode`). Both are read from the sources; neither is a list.
  const judged = [
    ...sites.map((site) => ({ ...site, family: reasonFamilyOf(site.code) })),
    ...unattributed.flatMap((entry) => {
      const helper = calledHelper(entry.expression);
      const family = helper === null ? undefined : helperCodes.get(helper);
      return family === undefined
        ? []
        : [{ ...entry, code: family, family, resolvedBy: `helper:${helper}`, codeExpression: entry.expression }];
    }),
  ];
  for (const site of judged) {
    const family = site.family;
    const kind = declaredTargetKind(family);
    if (kind === null) {
      counts.undeclared += 1;
      findings.push(
        finding(
          "refusal_target_kind_undeclared",
          family,
          `${family} is a target refusal whose words declare no target kind ` +
            `(${TARGET_KINDS.map((entry) => entry.id).join("/")}): decide what its target IS, so the position rule knows ` +
            "whether it applies",
        ),
      );
      continue;
    }
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (kind !== "tile") continue;
    if (OBSERVATION_SHAPED_TARGET.test(family)) {
      counts.observationShaped += 1;
      continue;
    }
    if (site.evidence?.kind === "absent") continue;
    if (!readableEvidence(site.evidence)) {
      counts.unreadable += 1;
      continue;
    }
    counts.examined += 1;
    if (factsBeyondRequest(judgeableEvidence(site.evidence)).length > 0) continue;
    findings.push(
      finding(
        "refusal_names_nothing_actionable",
        `${site.code}:${site.path}:${site.line}`,
        `${site.code} is a verdict on ground and its evidence repeats only the tile the caller named: publish where the ` +
          "action WOULD work, how many tiles it would work, or what the tile actually holds",
        "target",
      ),
    );
  }
  if (counts.examined + counts.unreadable === 0)
    findings.push(
      finding(
        "located_refusal_population_empty",
        SOURCES.modRoot,
        "no tile-kind verdict refusal was found to judge, so the position rule examined nothing: zero population is a " +
          "blocked reading, not a pass",
      ),
    );
  return { findings, counts: Object.freeze({ ...counts, kinds: Object.freeze(Object.fromEntries(kinds)) }) };
}

/** Which classes can reach each published action, and how each class reads. */
function buildMatrix(actions, classStatus) {
  return actions.map((action) => {
    const cells = {};
    for (const refusalClass of REFUSAL_CLASSES)
      cells[refusalClass.id] =
        cellApplies(refusalClass.id, action) === false ? "n/a" : classStatus.get(refusalClass.id);
    return Object.freeze({
      actionId: action.actionId,
      targetBound: action.targetBound,
      toolCategory: action.toolCategory,
      cells: Object.freeze(cells),
    });
  });
}

/** Every argument name the surface declares, in the spelling a reason code uses. */
function surfaceArgumentNames(actions) {
  return new Set(actions.flatMap((action) => action.argumentNames.map(toSnakeCase)));
}

/** Whether a class can reach this action at all. `undefined` means "every action can". */
function cellApplies(classId, action) {
  if (classId === "tool") return action.toolCategory !== null;
  if (classId === "target") return action.targetBound;
  return undefined;
}

/**
 * Per-class verdict from the findings that belong to it. A vocabulary or action-identity finding is
 * global: an unclassified code could be any class, and a refusal that names no action breaks every
 * class at once.
 */
function classVerdict(classId, findings) {
  return findings.some((item) => item.class === classId || GLOBAL_FINDINGS.has(item.id))
    ? "not_informative"
    : "informative";
}

/** Findings that are about the contract as a whole rather than one class. */
const GLOBAL_FINDINGS = Object.freeze(
  new Set([
    "free_form_reason_code",
    "unclassified_reason_code",
    "action_id_projection",
    "refusal_target_kind_undeclared",
    "located_refusal_population_empty",
  ]),
);

/**
 * The seam that would tell a caller to re-observe after a stale target. It is looked for in the
 * refusal path itself, not in a tool description the caller may never re-read.
 *
 * TWO HOMES, because the remedy has two. A site can say it in its own evidence, and the refusal TYPE can say it once for
 * every site that forwards the type - the better place when all sixty-odd tile-target actions owe the same sentence. The
 * type is found by its declaration and read to the end of its body, so the check follows the seam that owns the fact
 * instead of demanding the same literal sixty times.
 */
function targetReobservationSeam(sites, classOf, sources = []) {
  const targetSites = sites.filter((site) => classOf(site.code) === "target");
  const naming = targetSites.filter(
    (site) => site.evidence.kind === "expression" && /target|expected|actual/iu.test(site.evidence.text ?? ""),
  );
  if (targetSites.length === 0) return { present: true, subject: "none" };
  const carry = /remediate|re-?observe|fresh|reobserve/iu;
  const typeSeam = (Array.isArray(sources) ? sources : Object.values(sources ?? {}))
    .map(
      (text) =>
        /record\s+(?:struct\s+|class\s+)?T[A-Za-z_]*Refusal\s*\([^)]*\)[\s\S]{0,900}?\n\s*\};?/u.exec(text)?.[0] ?? "",
    )
    .find((candidate) => candidate.length > 0);
  const carriesRemedy =
    targetSites.some((site) => carry.test(site.evidence.text ?? "")) ||
    (typeSeam !== undefined && carry.test(typeSeam));
  return {
    present: carriesRemedy,
    subject: `${naming.length}/${targetSites.length} target refusals name the target${typeSeam === undefined ? "" : ", and the refusal type is where the remedy is checked"}`,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function renderReport(report) {
  const lines = [];
  lines.push(`${report.gate} verdict=${report.verdict}`);
  lines.push(
    `actions=${report.counts.actions} reasonFamilies=${report.counts.reasonFamilies} reasonCodes=${report.counts.reasonCodes} receiptSites=${report.counts.receiptSites} priceRefusals=${report.counts.priceRefusals} programSites=${report.counts.programSites} planSites=${report.counts.planSites} unattributed=${report.unattributed.length} ceiling=${report.unreadableCeiling.sites}`,
  );
  lines.push(
    `bareRefusals=${report.counts.bareRefusals} allowed=${report.counts.bareAllowed} unaccounted=${report.counts.bareUnaccounted}`,
  );
  lines.push(
    `locatedRefusals=${report.counts.locatedRefusals} unreadable=${report.counts.locatedUnreadable} observationShaped=${report.located.observationShaped} kinds=${Object.entries(
      report.located.kinds,
    )
      .map(([kind, count]) => `${kind}:${count}`)
      .join(",")}`,
  );
  for (const entry of report.bareAllowed)
    lines.push(
      `  allowed ${entry.code} x${entry.sites}${entry.handedTo === null ? "" : ` only-where-handed-to ${entry.handedTo}`} - ${entry.why}`,
    );
  for (const site of report.bareUnaccounted)
    lines.push(`  refusal_drops_a_fact_it_read:${site.path}:${site.line}:${site.code}`);
  const classColumns = REFUSAL_CLASSES.map((entry) => entry.id);
  lines.push("");
  lines.push(`class verdicts: ${classColumns.map((id) => `${id}=${report.classVerdicts[id]}`).join(" ")}`);
  lines.push("");
  lines.push(`action x class  (${classColumns.map((id) => `${id}=${id.slice(0, 4)}`).join(" ")})`);
  lines.push(`  ${"action".padEnd(32)} ${classColumns.map((id) => id.slice(0, 4).padStart(5)).join("")}`);
  const mark = { informative: " ok ", not_informative: "BAD ", "n/a": "  - " };
  for (const row of report.matrix)
    lines.push(`  ${row.actionId.padEnd(32)} ${classColumns.map((id) => mark[row.cells[id]].padStart(5)).join("")}`);
  lines.push("");
  lines.push(`cells informative=${report.summary.informative} not_informative=${report.summary.notInformative}`);
  if (report.unattributed.length > 0) {
    lines.push("");
    lines.push(`unattributed sites (not judged; one-hop resolver stopped here): ${report.unattributed.length}`);
    for (const site of report.unattributed.slice(0, 20)) lines.push(`  ${site.path}:${site.line} ${site.expression}`);
  }
  if (report.findings.length === 0) {
    lines.push("");
    lines.push(
      "no findings: every enumerated refusal is a classified code that names its action, its failing values and its remedy",
    );
    return `${lines.join("\n")}\n`;
  }
  lines.push("");
  lines.push(`findings=${report.findings.length}`);
  for (const item of report.findings) lines.push(`  ${item.id} ${item.subject} - ${item.detail}`);
  return `${lines.join("\n")}\n`;
}

export function main() {
  const report = checkRefusalInformativeness();
  process.stdout.write(renderReport(report));
  return report.verdict === "passed" ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
