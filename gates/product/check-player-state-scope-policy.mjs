#!/usr/bin/env node
/**
 * The gate for "a fact about another human player reached the wrong channel" - the defect family the `otherFarmers` row
 * belongs to.
 *
 * WHY. `otherFarmers` is the only snapshot family whose subject is a person, and adding one field to it is how all three
 * of its historical failures happened:
 *
 *   - a MOMENT (`hatDisplayName`) flattened into the per-turn `<world-state>` block, so the companion complimented the
 *     same straw hat every morning and the block stopped being cacheable;
 *   - a PRIVATE fact (a pack, a purse, exact stamina, a relationship ledger) published because it was readable on the
 *     game thread, which turns a companion into a wallhack;
 *   - a MAP-VISIBLE fact cut by the six-tile action radius, so a person waving from across the farm did not exist.
 *
 * The third one is a bound, and it is owned where the bound is applied (the Mod's own `DiscoverOtherFarmers` and Gate 3).
 * This gate owns the first two, as CLASSES: the classification is `PLAYER_STATE_POLICY` in
 * `host/src/player-state-policy.ts`, and the population is the wire's own declarations, so the next field a Mod author
 * adds is judged without an edit here.
 *
 * THE POPULATION, derived on every run:
 *   wire fields   the union of the two declarations that put a field on `otherFarmers` - the key list
 *                 `host/src/extensions/stardew/bridge/protocol.ts`'s `isOtherFarmerFact` accepts and the positional parameters of
 *                 `integrations/stardew/src/Core/Models/BridgeProtocolModels.cs`'s `BridgeOtherFarmerTarget`. The two
 *                 sides' AGREEMENT is owned by `host/src/declaration-agreement.test.ts` and is not restated here; the
 *                 union is what makes "a field added on either side is unclassified" a real question.
 *   policy        every member of `PLAYER_STATE_POLICY`, in slot order.
 *   restricted    the identifiers of every `edge_diff_only`, `on_demand_only` and `forbidden_passive` member.
 *
 * THE INVARIANTS, each naming its member:
 *   unclassified_player_field:<field>                     a wire field no policy member classifies. A field nobody
 *                                                        classified has no channel decision, which is how a moment
 *                                                        becomes a per-turn fact.
 *   player_policy_field_not_on_the_wire:<id>               a `world_state_precondition` / `edge_diff_only` member the wire
 *                                                        does not carry: the table describes a fact nothing publishes.
 *   private_player_family_on_the_wire:<member>:<name>       a `forbidden_passive` spelling published as a row field - the
 *                                                        other player's pack, purse, exact stamina, quest log or ledger.
 *   restricted_player_field_reaches_the_passive_block:<member>:<file>
 *                                                        a restricted identifier read by a passive renderer. The passive
 *                                                        block is `<world-state>`: `otherFarmerSuffix` in
 *                                                        `game-world-vocabulary.ts` (every restricted slot) and
 *                                                        `fact-brief.ts` (the moment and on-demand slots; the private
 *                                                        spellings are ALSO the local player's own facts there, so only
 *                                                        the other-farmer renderer is scanned for those).
 *
 * COMMENTS ARE STRIPPED before any identifier is matched: this file's own prose names the fields it restricts, and a gate
 * that counted its documentation as a read would name itself.
 *
 * BLOCKED, never green: a tree whose row declaration, passive renderers or policy population this reader cannot find
 * exits 2 (`player_state_scope_no_population`) - an empty population agrees with itself.
 *
 * Usage:
 *   node gates/product/check-player-state-scope-policy.mjs              # exit 1 on a finding, 2 when blocked
 *   node gates/product/check-player-state-scope-policy.mjs --json       # every member, slot and leak, machine-readable
 *   node gates/product/check-player-state-scope-policy.mjs --root <dir> # the gate's own fixture (a copied tree)
 *
 * red-proof: inject  a `redProofProbe` member added to the real `isOtherFarmerFact` key list in a copied tree -> exit 1,
 *            `unclassified_player_field:redProofProbe` (gates/product/check-player-state-scope-policy.test.mjs)
 * red-proof: inject  `hatDisplayName` read inside `otherFarmerSuffix` in a copied tree -> exit 1,
 *            `restricted_player_field_reaches_the_passive_block:hatDisplayName:host/src/game-world-vocabulary.ts` (the
 *            same suite) - the moment-flattening defect, on the field that motivated it
 * red-proof: inject  `stamina` published as a `BridgeOtherFarmerTarget` parameter in a copied tree -> exit 1,
 *            `private_player_family_on_the_wire:continuous_stamina:stamina` (the same suite)
 */

// source-invariant: the classification lives in `host/src/player-state-policy.ts` and the fields it classifies are
//   declared twice, in `host/src/extensions/stardew/bridge/protocol.ts`'s `isOtherFarmerFact` key list and in the Mod's `BridgeOtherFarmerTarget`
//   record. No compiler relates a policy table to either declaration, so the comparison is read here from the two
//   declarations themselves.
// source-expiry: when the wire publishes per-family field declarations as data (a manifest both languages generate from),
//   this gate reads the manifest instead of two source files. The classification stays a source read until then, because
//   the slot decision is a product judgement no generator can derive.

export const gateDeclaration = {
  id: "check-player-state-scope-policy",
  domain: "product",
  tier: "l1",
  kind: "totality",
};

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { runStructuredGateCli, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import {
  PLAYER_STATE_POLICY,
  PLAYER_STATE_SLOTS,
  WITNESSED_NPC_EVENT_KINDS,
  membersInSlot,
  restrictedNamesOf,
} from "../../host/src/player-state-policy.ts";

const PROTOCOL_SOURCE = "host/src/extensions/stardew/bridge/protocol.ts";
const SCHEMA_SOURCE = "protocol/bridge-v1.schema.json";
const MODELS_SOURCE = "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs";
const VOCABULARY_SOURCE = "host/src/game-world-vocabulary.ts";
const FACT_BRIEF_SOURCE = "host/src/fact-brief.ts";

/** The Mod's wire record for one `otherFarmers` row. */
const MOD_ROW_RECORD = "BridgeOtherFarmerTarget";
/** The Host's validator for one such row. */
const HOST_ROW_VALIDATOR = "isOtherFarmerFact";
/** The one function in the vocabulary that renders an other-farmer row into the per-turn block. */
const ROW_RENDERER = "otherFarmerSuffix";

/**
 * The passive renderers, and which restricted slots are scanned in each.
 *
 * `fact-brief.ts` is scanned for the MOMENT and ON-DEMAND identifiers only: `stamina`, `money` and `inventoryItemFacts`
 * are also the LOCAL player's own facts, printed there by design, so scanning that file for the private spellings would
 * name her own body as a leak. The other-farmer renderer is scanned for every restricted slot, because a private fact
 * printed about a person standing next to her is exactly the leak.
 */
const PASSIVE_RENDERERS = Object.freeze([
  Object.freeze({ path: VOCABULARY_SOURCE, function: ROW_RENDERER, slots: PLAYER_STATE_SLOTS }),
  Object.freeze({
    path: FACT_BRIEF_SOURCE,
    function: null,
    slots: Object.freeze(["edge_diff_only", "on_demand_only"]),
  }),
]);

/** `.NET`'s `JsonNamingPolicy.CamelCase`, as the Mod's serialiser declares it: the leading capital run comes down. */
export function wireName(propertyName) {
  const chars = [...propertyName];
  const upper = (character) => /[A-Z]/u.test(character ?? "");
  for (let index = 0; index < chars.length; index += 1) {
    if (index === 1 && !upper(chars[1])) break;
    const hasNext = index + 1 < chars.length;
    if (index > 0 && hasNext && !upper(chars[index + 1])) break;
    chars[index] = chars[index].toLowerCase();
  }
  return chars.join("");
}

/** The body of one function/method declaration, from its opening brace to its partner. */
function bodyOf(source, declarationIndex) {
  const open = source.indexOf("{", declarationIndex);
  if (open < 0) return null;
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  return null;
}

/** The string literals of the first `hasExactKeys(<value>, [ ... ])` call inside `body`. */
function exactKeyList(body) {
  const call = /\bhasExactKeys\s*\(/u.exec(body);
  if (call === null) return null;
  const open = body.indexOf("[", call.index + call[0].length);
  if (open < 0) return null;
  const close = body.indexOf("]", open);
  if (close < 0) return null;
  const keys = [...body.slice(open, close).matchAll(/"([^"\\]+)"/gu)].map((match) => match[1]);
  return keys.length === 0 ? null : keys;
}

/**
 * The `otherFarmers` row fields the HOST admits: the key list of the predicate `SNAPSHOT_FAMILY_RULES` binds to the
 * family, found by name so a renamed validator is a `null` reading rather than a stale list.
 */
export function hostRowFields(protocolSource) {
  const code = withoutComments(protocolSource);
  const rule = /field:\s*"otherFarmers"[\s\S]{0,120}?accepts:\s*([A-Za-z_$][\w$]*)/u.exec(code);
  if (rule === null) return null;
  const declaration = new RegExp(`function\\s+${rule[1]}\\s*\\(`, "u").exec(code);
  if (declaration === null) return null;
  const body = bodyOf(code, declaration.index);
  return body === null ? null : exactKeyList(body);
}

/** The row fields the MOD publishes: the positional parameters of its own wire record, in wire spelling. */
export function modRowFields(modelsSource) {
  const code = withoutComments(modelsSource);
  const declaration = new RegExp(`record\\s+${MOD_ROW_RECORD}\\s*\\(`, "u").exec(code);
  if (declaration === null) return null;
  const open = declaration.index + declaration[0].length - 1;
  let depth = 0;
  let close = -1;
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === "(") depth += 1;
    else if (code[index] === ")") {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0) return null;
  const parameters = [];
  let current = "";
  let nesting = 0;
  for (const character of code.slice(open + 1, close)) {
    if ("([{<".includes(character)) nesting += 1;
    if (")]}>".includes(character)) nesting -= 1;
    if (character === "," && nesting === 0) {
      parameters.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parameters.push(current);
  const names = [];
  for (const parameter of parameters) {
    // `[Attr] string Name = "x"` and `string Name` both end in the parameter's own name.
    const stripped = parameter
      .replace(/=[\s\S]*$/u, "")
      .replace(/^\s*\[[^\]]*\]\s*/u, "")
      .trim();
    const words = stripped.split(/\s+/u).filter((word) => word.length > 0);
    const name = words[words.length - 1];
    if (name === undefined || !/^[A-Za-z_]\w*$/u.test(name)) continue;
    names.push(wireName(name));
  }
  return names.length === 0 ? null : names;
}

/** The identifiers a source text reads, by name. `withoutComments` has already run, so prose cannot match. */
function readNames(source, name) {
  return new RegExp(`\\b${name}\\b`, "u").test(source);
}

/** Two value lists as sets: declaration order is spelling, membership is the fact. */
function sameValues(declared, expected) {
  if (!Array.isArray(declared)) return false;
  const left = [...declared].sort();
  const right = [...expected].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * The closed vocabularies, checked against the wire's own declaration.
 *
 * A word the schema lists and the policy does not is a value the Host validator refuses; a word the policy lists and the
 * schema does not is a value no consumer can rely on. Both are the same defect: one fact with two spellings.
 */
function vocabularyFindings(schema, policy) {
  const findings = [];
  const row = schema?.$defs?.otherFarmer?.properties ?? {};
  for (const member of policy) {
    if (member.vocabulary === undefined) continue;
    const declared = row[member.id]?.enum;
    if (!sameValues(declared, member.vocabulary))
      findings.push({
        code: `player_vocabulary_drift:${member.id}`,
        detail:
          `\`PLAYER_STATE_POLICY\` declares [${member.vocabulary.join(", ")}] for \`${member.id}\` and the wire schema's ` +
          `\`$defs.otherFarmer.properties.${member.id}.enum\` declares ${Array.isArray(declared) ? `[${declared.join(", ")}]` : "no enum"}. ` +
          "One closed set, two spellings: change the policy and regenerate the schema.",
      });
  }
  const eventKinds = schema?.$defs?.otherFarmerNpcEvent?.properties?.kind?.enum;
  if (!sameValues(eventKinds, WITNESSED_NPC_EVENT_KINDS))
    findings.push({
      code: "player_vocabulary_drift:witnessedNpcEvents.kind",
      detail:
        `the policy declares [${WITNESSED_NPC_EVENT_KINDS.join(", ")}] and \`$defs.otherFarmerNpcEvent.properties.kind.enum\` ` +
        `declares ${Array.isArray(eventKinds) ? `[${eventKinds.join(", ")}]` : "no enum"}.`,
    });
  return findings;
}

/**
 * The whole reading: the union of the wire's row fields against the policy, the closed vocabularies against the schema,
 * and the restricted identifiers against the passive renderers.
 */
export function auditPlayerStateScope({ root, policy = PLAYER_STATE_POLICY }) {
  const violations = [];
  const notMeasured = [];
  const read = (path) => {
    try {
      return readFileSync(join(root, path), "utf8");
    } catch {
      return null;
    }
  };

  const protocolSource = read(PROTOCOL_SOURCE);
  const modelsSource = read(MODELS_SOURCE);
  const hostFields = protocolSource === null ? null : hostRowFields(protocolSource);
  const modFields = modelsSource === null ? null : modRowFields(modelsSource);
  if (hostFields === null) notMeasured.push(`${PROTOCOL_SOURCE}: no \`${HOST_ROW_VALIDATOR}\` key list was read`);
  if (modFields === null) notMeasured.push(`${MODELS_SOURCE}: no \`${MOD_ROW_RECORD}\` parameter list was read`);

  const wireFields = [...new Set([...(hostFields ?? []), ...(modFields ?? [])])].sort();
  const wireMembers = policy.filter(
    (member) => member.slot === "world_state_precondition" || member.slot === "edge_diff_only",
  );
  const wireMemberIds = new Set(wireMembers.map((member) => member.id));

  for (const field of wireFields)
    if (!wireMemberIds.has(field))
      violations.push({
        code: `unclassified_player_field:${field}`,
        detail:
          `\`${field}\` is published on an \`otherFarmers\` row and no \`PLAYER_STATE_POLICY\` member classifies it. ` +
          "Add it to a slot in host/src/player-state-policy.ts: `world_state_precondition` if a companion cannot act " +
          "without it every turn, `edge_diff_only` if its value is the moment it changed, `forbidden_passive` if it is " +
          "another player's private business.",
      });
  for (const member of wireMembers)
    if (!wireFields.includes(member.id))
      violations.push({
        code: `player_policy_field_not_on_the_wire:${member.id}`,
        detail:
          `\`PLAYER_STATE_POLICY\` classifies \`${member.id}\` as \`${member.slot}\`, but neither ` +
          `\`${PROTOCOL_SOURCE}\`'s \`${HOST_ROW_VALIDATOR}\` nor the Mod's \`${MOD_ROW_RECORD}\` carries it: the table ` +
          "describes a fact nothing publishes. Delete the member or publish the field.",
      });

  for (const member of membersInSlot("forbidden_passive"))
    for (const name of restrictedNamesOf(member))
      if (wireFields.includes(name))
        violations.push({
          code: `private_player_family_on_the_wire:${member.id}:${name}`,
          detail:
            `\`${name}\` is a \`forbidden_passive\` spelling of \`${member.id}\` and it is published as an ` +
            "`otherFarmers` row member. Another player's background facts have no passive channel: publish the " +
            "classified fact (`staminaBand` rather than `stamina`) or leave it to the on-demand query.",
        });

  const restrictedBySlot = new Map();
  for (const slot of PLAYER_STATE_SLOTS)
    restrictedBySlot.set(
      slot,
      slot === "world_state_precondition"
        ? []
        : membersInSlot(slot).flatMap((member) => restrictedNamesOf(member).map((name) => ({ member, name }))),
    );

  const scanned = [];
  const schemaSource = read(SCHEMA_SOURCE);
  if (schemaSource === null) notMeasured.push(`${SCHEMA_SOURCE}: unreadable`);
  else {
    let schema = null;
    try {
      schema = JSON.parse(schemaSource);
    } catch {
      notMeasured.push(`${SCHEMA_SOURCE}: not JSON`);
    }
    if (schema !== null) violations.push(...vocabularyFindings(schema, policy));
  }
  for (const renderer of PASSIVE_RENDERERS) {
    const source = read(renderer.path);
    if (source === null) {
      notMeasured.push(`${renderer.path}: unreadable`);
      continue;
    }
    const code = withoutComments(source);
    let scope = code;
    if (renderer.function !== null) {
      const declaration = new RegExp(`function\\s+${renderer.function}\\s*\\(`, "u").exec(code);
      const body = declaration === null ? null : bodyOf(code, declaration.index);
      if (body === null) {
        notMeasured.push(`${renderer.path}: no \`${renderer.function}\` function body was read`);
        continue;
      }
      scope = body;
    }
    scanned.push(renderer.path);
    for (const slot of renderer.slots)
      for (const { member, name } of restrictedBySlot.get(slot) ?? [])
        if (readNames(scope, name))
          violations.push({
            code: `restricted_player_field_reaches_the_passive_block:${member.id}:${renderer.path}`,
            detail:
              `\`${name}\` (${slot}, member \`${member.id}\`) is read by ${renderer.path}` +
              `${renderer.function === null ? "" : `'s \`${renderer.function}\``}, which composes the per-turn ` +
              "`<world-state>` block. A moment belongs to the Track C edge queue and a private fact belongs nowhere: " +
              "remove the read, or reclassify the member if the fact truly is a per-turn precondition.",
          });
  }

  const examined = {
    wireFields: wireFields.length,
    policyMembers: policy.length,
    restrictedNames: [...restrictedBySlot.values()].flat().length,
    renderers: scanned.length,
    vocabularies: policy.filter((member) => member.vocabulary !== undefined).length + 1,
  };
  const blocked = wireFields.length === 0 || policy.length === 0 || scanned.length === 0 || notMeasured.length > 0;

  return {
    status: blocked ? "blocked" : violations.length > 0 ? "failed" : "passed",
    examined,
    wireFields,
    members: policy.map((member) => ({ id: member.id, slot: member.slot })),
    renderers: Object.freeze(scanned),
    violations,
    notMeasured,
  };
}

/**
 * The CLI: one `--root`/`--json` reader, and the one exit-code rule every structured gate shares.
 *
 * THE SHAPE IS `runStructuredGateCli`'s, not this file's, because the block that printed a summary, the findings and the
 * exit code was token-for-token the same in three gates (`clone_group:61tokens:3sites`) - a decision about how a gate
 * reports, which is the preamble's to make.
 */
runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: repositoryRoot(import.meta.url),
  evaluate: ({ root }) => {
    const reading = auditPlayerStateScope({ root });
    const count = (prefix) => reading.violations.filter((violation) => violation.code.startsWith(prefix)).length;
    return {
      ...reading,
      findings: reading.violations,
      report: {
        gate: "player_state_scope_policy/v1",
        status: reading.status,
        examined: reading.examined,
        checks: [
          {
            id: "every_wire_field_is_classified",
            status: count("unclassified_player_field") === 0 ? "passed" : "failed",
            detail: `${String(reading.examined.wireFields)} wire field(s) against ${String(reading.examined.policyMembers)} policy member(s)`,
          },
          {
            id: "no_private_family_on_the_wire",
            status: count("private_player_family_on_the_wire") === 0 ? "passed" : "failed",
            detail: `${String(reading.examined.restrictedNames)} restricted name(s)`,
          },
          {
            id: "no_restricted_field_in_the_passive_block",
            status: count("restricted_player_field_reaches_the_passive_block") === 0 ? "passed" : "failed",
            detail: `${String(reading.examined.renderers)} passive renderer(s) scanned`,
          },
          {
            id: "closed_vocabularies_agree_with_the_wire",
            status: count("player_vocabulary_drift") === 0 ? "passed" : "failed",
            detail: `${String(reading.examined.vocabularies)} closed vocabulary(ies)`,
          },
        ],
      },
    };
  },
  isBlocked: (report) => report.status === "blocked",
  blockedText: (report) =>
    `player_state_scope_no_population: the row declaration, the policy or the passive renderers were not read, so nothing can be judged (${report.notMeasured.join("; ")})`,
  summaryText: (report) =>
    `player state scope: wire fields examined ${String(report.examined.wireFields)} · policy members ` +
    `${String(report.examined.policyMembers)} · restricted names ${String(report.examined.restrictedNames)} · passive renderers ` +
    `${String(report.examined.renderers)} · vocabularies ${String(report.examined.vocabularies)} · status ${report.status}`,
  formatFinding: (finding) => `${finding.code}: ${finding.detail}`,
});
