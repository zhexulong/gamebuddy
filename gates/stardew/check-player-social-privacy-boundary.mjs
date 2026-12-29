#!/usr/bin/env node
/**
 * The gate for "another player's private social ledger left its channel" - the isolation and read-only invariants the
 * on-demand social query belongs to.
 *
 * WHY. `otherFarmers` publishes what a scene SHOWS. A player's friendship points, gift history and spouse are not shown:
 * they are background facts from someone else's save. The three ways that boundary breaks are all one line of code:
 *
 *   1. a LEDGER VALUE put on a row or on a witnessed event, so every turn carries a number nobody shared (the wallhack);
 *   2. a READ THAT WRITES - the query "fills in" a zero row for a villager nobody met, changing the save it was asked to
 *      describe;
 *   3. a BOUND THAT IS NOT THE MAP - the witness scan reusing the six-tile action radius, so two people interacting across
 *      the farm are invisible, or a scan that follows a farmer to another map and peers through the wall.
 *
 * THE POPULATION, derived on every run:
 *   on-demand channels   every `on_demand_only` member of `PLAYER_STATE_POLICY`, whose tool name is `stardew_<id>` on this
 *                        surface (one authority, one derived spelling);
 *   witness producer     the Mod member that builds the witnessed-event rows, found by the record it constructs;
 *   vocabularies         the closed sets the Mod declares as constants, against the policy's own.
 *
 * THE INVARIANTS, each naming its member or its file:
 *   on_demand_channel_not_mounted:<id>          a classified on-demand channel with no mounted tool, no bridge seam, or no
 *                                              Mod frame - a channel the policy promises and nothing answers.
 *   read_creates_a_friendship_record:<file>     an assignment into `friendshipData` on a path that is supposed to be a read.
 *   witness_scan_uses_the_action_radius         the witness scan reads the six-tile window instead of the map.
 *   witness_scan_is_not_bounded_by_the_map       the same-map guard runs AFTER the witness call, or is gone.
 *   witness_event_carries_a_ledger_value:<field> a witnessed event carries a ledger counter, which turns one moment into a
 *                                              per-frame reading.
 *   player_social_vocabulary_drift:<what>       the Mod's closed set and the policy's (or the Host's) disagree.
 *   player_social_bound_drift:<what>            the Mod's overview/witness bound and the wire's disagree.
 *
 * BLOCKED, never green: a tree where no on-demand member, no witness producer or no player-social file can be read exits 2.
 *
 * Usage:
 *   node gates/stardew/check-player-social-privacy-boundary.mjs            # exit 1 on a finding, 2 when blocked
 *   node gates/stardew/check-player-social-privacy-boundary.mjs --json     # every reading, machine-readable
 *   node gates/stardew/check-player-social-privacy-boundary.mjs --root <dir>  # the gate's own fixture
 *
 * red-proof: inject  `friendshipData[npc.Name] = new Friendship()` into the query's named-record branch in a copied tree ->
 *            `read_creates_a_friendship_record:integrations/stardew/PlayerSocialQuery.cs` (the gate's own suite)
 * red-proof: inject  the same-map guard moved BELOW the witness call in a copied `farmhandtargetdiscovery.cs` (so a gift
 *            given on another map is witnessed) -> `witness_scan_is_not_bounded_by_the_map` (the same suite)
 * red-proof: inject  `points` added to `BridgeOtherFarmerNpcEvent` in a copied tree ->
 *            `witness_event_carries_a_ledger_value:points` (the same suite)
 */

// source-invariant: the channel classification lives in `host/src/player-state-policy.ts`, the answer in the Mod's
//   `PlayerSocialQuery.cs`, the witness producer in the Mod's `farmhandtargetdiscovery.cs` and the mounting in
//   `host/src/extensions/stardew/tools/game-tools.ts` / `host/src/extensions/stardew/local-stardew-bridge.ts`. Every one of these is a DECLARATION or a frozen
//   constant, and no compiler relates a policy table to a C# producer, so the comparison is read here.
// source-expiry: when the bridge publishes per-family field declarations and their channel as data, the classification half
//   becomes a manifest read; the read-only and same-map assertions stay source reads until the producers are generated.

export const gateDeclaration = {
  id: "check-player-social-privacy-boundary",
  domain: "stardew",
  tier: "l1",
  kind: "contract",
};

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";
import { runStructuredGateCli, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import {
  PLAYER_RELATIONSHIP_CHANNEL,
  PLAYER_STAMINA_BANDS,
  WITNESSED_NPC_EVENT_KINDS,
  membersInSlot,
} from "../../host/src/player-state-policy.ts";
import {
  PLAYER_SOCIAL_OVERVIEW_LIMIT,
  PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES,
} from "../../host/src/extensions/stardew/bridge/protocol-player-social.ts";
import { WITNESSED_NPC_EVENT_LIMIT } from "../../host/src/player-state-policy.ts";

const MODELS = "integrations/stardew/src/Core/Models/BridgeProtocolModels.cs";
const DISCOVERY = "integrations/stardew/farmhandtargetdiscovery.cs";
const ROW = "integrations/stardew/OtherFarmerRow.cs";
const ANSWER = "integrations/stardew/PlayerSocialQuery.cs";
const HOST_TOOLS = "host/src/extensions/stardew/tools/game-tools.ts";
const HOST_CONNECTION = "host/src/game-connection.ts";
const HOST_BRIDGE = "host/src/extensions/stardew/local-stardew-bridge.ts";
/**
 * THE FACADE THE AGENT ACTUALLY GETS. Every read-only route on `StardewBridgeConnection` is optional, so this wrapper can
 * drop one and still type-check while `game-tools.ts` refuses every call to it at runtime - measured twice, once for
 * `tileArea` and again for `playerSocial`.
 */
const HOST_FACADE = "host/src/extensions/stardew/stardew-integration-launcher-body-program.internal.ts";
const SCHEMA = "protocol/bridge-v1.schema.json";

/** The Mod record the witness producer builds, and the two counter fields a witness event must not carry. */
const WITNESS_EVENT_RECORD = "BridgeOtherFarmerNpcEvent";
/** The Mod member that computes the witnessed moments, by name, so a rename is a named reading rather than a silent pass. */
const WITNESS_PRODUCER = "DescribeOtherFarmerNpcEvents";
/** The engine's window the scan must NOT use, and the map collection it must. */
const ACTION_RADIUS = "TargetDiscoveryRadius";
const MAP_CHARACTERS = "location.characters";
/** The same-map guard: `ReferenceEquals(other.currentLocation, location)`. */
const SAME_MAP_GUARD = "ReferenceEquals(other.currentLocation, location)";
/** The ledger counters that make a witnessed moment a per-frame reading if they ever travel with it. */
const LEDGER_COUNTERS = Object.freeze(["points", "friendshipPoints", "giftsToday", "giftsThisWeek", "talkedToToday"]);

const read = (root, path) => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
};

/** One member's body, from its declaration's opening brace to its partner, with comments already stripped. */
function bodyOf(code, name) {
  const declaration = new RegExp(`\\b${name}\\s*\\(`, "u").exec(code);
  if (declaration === null) return null;
  const open = code.indexOf("{", declaration.index);
  if (open < 0) return null;
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === "{") depth += 1;
    else if (code[index] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open, index + 1);
    }
  }
  return null;
}

/** A C# file with its comments blanked, so a docblock that argues about a write is not read as one. */
const codeOf = (source) => (source === null ? null : withoutComments(source));

/** The string a C# `const string X = "y"` declares, or null. */
function constString(code, name) {
  const match = new RegExp(`const\\s+string\\s+${name}\\s*=\\s*"([^"]*)"`, "u").exec(code);
  return match === null ? null : match[1];
}

/** The integer a C# `const int X = n` declares, or null. */
function constInt(code, name) {
  const match = new RegExp(`const\\s+int\\s+${name}\\s*=\\s*(\\d+)`, "u").exec(code);
  return match === null ? null : Number(match[1]);
}

/** The positional parameters of one `public sealed record <Name>(...)` declaration, in wire spelling. */
function recordFields(code, name) {
  const declaration = new RegExp(`record\\s+${name}\\s*\\(`, "u").exec(code);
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
  const fields = [];
  let current = "";
  let nesting = 0;
  for (const character of code.slice(open + 1, close)) {
    if ("([{<".includes(character)) nesting += 1;
    if (")]}>".includes(character)) nesting -= 1;
    if (character === "," && nesting === 0) {
      fields.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  fields.push(current);
  const names = [];
  for (const field of fields) {
    const stripped = field.replace(/=[\s\S]*$/u, "").trim();
    const words = stripped.split(/\s+/u).filter((word) => word.length > 0);
    const last = words[words.length - 1];
    if (last === undefined) continue;
    names.push(last.charAt(0).toLowerCase() + last.slice(1));
  }
  return names;
}

/**
 * The whole reading: the on-demand channels against the code that mounts them, the read-only invariant on the query and
 * the snapshot producer, the map bound, and the two closed vocabularies against the policy.
 */
export function auditPlayerSocialPrivacyBoundary({ root, channels = membersInSlot("on_demand_only") }) {
  const violations = [];
  const notMeasured = [];
  const models = codeOf(read(root, MODELS));
  const discovery = codeOf(read(root, DISCOVERY));
  const rowDescriptor = codeOf(read(root, ROW));
  const answer = codeOf(read(root, ANSWER));
  const tools = codeOf(read(root, HOST_TOOLS));
  const connection = codeOf(read(root, HOST_CONNECTION));
  const bridge = codeOf(read(root, HOST_BRIDGE));
  const facade = codeOf(read(root, HOST_FACADE));
  const schemaSource = read(root, SCHEMA);

  for (const [path, code] of [
    [MODELS, models],
    [DISCOVERY, discovery],
    [ANSWER, answer],
    [HOST_TOOLS, tools],
    [HOST_CONNECTION, connection],
    [HOST_BRIDGE, bridge],
    [HOST_FACADE, facade],
    [SCHEMA, schemaSource],
  ])
    if (code === null) notMeasured.push(`${path}: unreadable`);

  // ---- 0. the launcher facade forwards EVERY optional read-only route the connection declares --------------
  //
  // THE POPULATION IS `StardewBridgeConnection`'s own optional members, so the next read-only route is judged the day it is
  // declared rather than the day somebody remembers: a member left in the connection but not forwarded here type-checks
  // (the seam is optional) and answers `read_only_refusal:<channel>` for every call at runtime.
  // THE POPULATION IS the connection's own optional REQUEST/ANSWER routes - the ones whose signature is
  // `(request: XRequest) => Promise<XResult>`. That shape is what makes a route a read this facade owes a line to, and it is
  // a declaration rather than a list: `executionGate`, `knowledge`, `gameVersion` and the dequeued `execute`/`cancel` are
  // not request/answer pairs (they are state, or variadic), so they are outside the question this invariant asks.
  const optionalRoutes =
    connection === null
      ? null
      : [...connection.matchAll(/readonly\s+(\w+)\?\s*:\s*\(\s*request:\s*\w+\s*\)\s*=>\s*Promise</gu)].map(
          (match) => match[1],
        );
  if (optionalRoutes === null) notMeasured.push(`${HOST_CONNECTION}: no optional route was read`);
  else if (optionalRoutes.length === 0) notMeasured.push(`${HOST_CONNECTION}: the optional route list is empty`);
  else if (facade !== null)
    for (const route of optionalRoutes)
      if (!new RegExp(`\\b${route}\\s*:\\s*\\(`, "u").test(facade))
        violations.push({
          code: `launcher_facade_drops_read_only_channel:${route}`,
          detail:
            `\`StardewBridgeConnection\` declares the optional route \`${route}\` and \`${HOST_FACADE}\` does not forward it. ` +
            "The seam is optional, so omitting it type-checks while `game-tools.ts` refuses every call to the route " +
            "synchronously at runtime - the two read-only routes this already happened to (`tileArea`, `playerSocial`) each " +
            "reached a testable tool with no runtime path. Forward it beside its siblings.",
        });

  // ---- 1. every on-demand channel is mounted, under the one derived spelling --------------------------------
  const channelIds = channels.map((channel) => channel.id);
  for (const id of channelIds) {
    const toolName = `stardew_${id}`;
    // THE NAME MAY BE DERIVED rather than written: `game-tools.ts` mounts `` `stardew_${PLAYER_RELATIONSHIP_CHANNEL}` ``,
    // which is one spelling instead of two. Both readings are accepted and the derived one is preferred, so a gate can hold
    // the policy against the mounting without demanding a second literal.
    const mounted =
      tools !== null &&
      (tools.includes(toolName) ||
        (id === PLAYER_RELATIONSHIP_CHANNEL && tools.includes(`\`stardew_\${PLAYER_RELATIONSHIP_CHANNEL}\``)));
    if (tools !== null && !mounted)
      violations.push({
        code: `on_demand_channel_not_mounted:${id}`,
        detail:
          `\`PLAYER_STATE_POLICY\` classifies \`${id}\` \`on_demand_only\` and no tool named \`${toolName}\` is mounted in ` +
          `\`${HOST_TOOLS}\`. The policy's channel id is the authority the tool name is derived from.`,
      });
    if (connection !== null && !connection.includes("playerSocial"))
      violations.push({
        code: `on_demand_channel_not_mounted:${id}`,
        detail: `the connection seam \`playerSocial\` does not exist in \`${HOST_CONNECTION}\`, so nothing can answer \`${id}\``,
      });
    if (bridge !== null && !bridge.includes("player_social_query_request"))
      violations.push({
        code: `on_demand_channel_not_mounted:${id}`,
        detail: `\`${HOST_BRIDGE}\` issues no \`player_social_query_request\`, so \`${id}\` has no wire`,
      });
    if (answer === null)
      violations.push({
        code: `on_demand_channel_not_mounted:${id}`,
        detail: `the Mod's answer file \`${ANSWER}\` is missing, so \`${id}\` is answered by nothing`,
      });
  }
  if (channelIds.length === 1 && channelIds[0] !== PLAYER_RELATIONSHIP_CHANNEL)
    violations.push({
      code: `player_social_vocabulary_drift:channel`,
      detail: `the policy's one on-demand channel is \`${channelIds[0]}\`, and the exported identity is \`${PLAYER_RELATIONSHIP_CHANNEL}\``,
    });

  // ---- 2. the query is a READ: no branch writes a friendship record ----------------------------------------
  if (answer !== null) {
    const writesRecord = /friendshipData\s*\[[^\]]*\]\s*=/u.test(answer) || /\bnew\s+Friendship\s*\(/u.test(answer);
    if (writesRecord)
      violations.push({
        code: `read_creates_a_friendship_record:${ANSWER}`,
        detail:
          `\`${ANSWER}\` assigns into or constructs a \`Friendship\`. A missing record is an ANSWER (\`hasRecord: false\`), and ` +
          "a read that writes one changes the save it was asked to describe.",
      });
  }

  // ---- 3. the snapshot producer witnesses INCREMENTS, bounded by the map ------------------------------------
  if (models !== null) {
    const eventFields = recordFields(models, WITNESS_EVENT_RECORD);
    if (eventFields === null) notMeasured.push(`${MODELS}: \`${WITNESS_EVENT_RECORD}\` was not read`);
    else
      for (const counter of LEDGER_COUNTERS)
        if (eventFields.some((field) => field.toLowerCase() === counter.toLowerCase()))
          violations.push({
            code: `witness_event_carries_a_ledger_value:${counter}`,
            detail:
              `\`${WITNESS_EVENT_RECORD}\` carries \`${counter}\`. A witnessed moment names WHO and WHAT and nothing else: a ` +
              "counter on the event re-reads another player's ledger on every frame, which is the channel this family does not have.",
          });
  }

  if (discovery !== null) {
    const producer = bodyOf(discovery, WITNESS_PRODUCER);
    if (producer === null) notMeasured.push(`${DISCOVERY}: \`${WITNESS_PRODUCER}\` was not read`);
    else {
      if (producer.includes(ACTION_RADIUS) || /DiscoverNpcRelationshipTargets\s*\(/u.test(producer))
        violations.push({
          code: "witness_scan_uses_the_action_radius",
          detail:
            `\`${WITNESS_PRODUCER}\` reads \`${ACTION_RADIUS}\` (or the six-tile relationship family). The witness bound is the ` +
            "whole current map: the engine makes the GIVER adjacent to the villager, never the companion.",
        });
      if (!producer.includes(MAP_CHARACTERS))
        violations.push({
          code: "witness_scan_uses_the_action_radius",
          detail: `\`${WITNESS_PRODUCER}\` does not walk \`${MAP_CHARACTERS}\`, so the map's own NPC list is not what it reads`,
        });
      if (/\bfriendshipData\s*\[[^\]]*\]\s*=/u.test(producer) || /\bnew\s+Friendship\s*\(/u.test(producer))
        violations.push({
          code: `read_creates_a_friendship_record:${DISCOVERY}`,
          detail: `\`${WITNESS_PRODUCER}\` writes a friendship record; a witness is a read of a counter that already moved`,
        });
    }

    // The same-map guard must run BEFORE the witness call: an event computed for a farmer on another map is the peek.
    // A ROW DESCRIPTOR IS STILL A CALL. `DescribeOtherFarmerNpcEvents` is reached through `OtherFarmerRow.Describe`,
    // which is what `DiscoverOtherFarmers` calls, so a reader that only looks for the producer's own name in the family
    // body reports `-1` and calls a correctly guarded path unbounded. The hop is resolved through the descriptor's own
    // body - a call that does NOT reach the producer is not a call this rule is about.
    const family = bodyOf(discovery, "DiscoverOtherFarmers");
    if (family === null) notMeasured.push(`${DISCOVERY}: \`DiscoverOtherFarmers\` was not read`);
    else {
      const guard = family.indexOf(SAME_MAP_GUARD);
      const direct = family.indexOf(`${WITNESS_PRODUCER}(`);
      const descriptor = family.indexOf("OtherFarmerRow.Describe(");
      const descriptorBody = rowDescriptor === null ? null : bodyOf(rowDescriptor, "Describe");
      const viaDescriptor = descriptorBody !== null && descriptorBody.includes(`${WITNESS_PRODUCER}(`);
      const call = direct >= 0 ? direct : viaDescriptor ? descriptor : -1;
      const hop = direct >= 0 ? "" : " through `OtherFarmerRow.Describe`";
      if (guard < 0 || call < 0 || guard > call)
        violations.push({
          code: "witness_scan_is_not_bounded_by_the_map",
          detail:
            `\`DiscoverOtherFarmers\` calls \`${WITNESS_PRODUCER}\`${hop} (at ${String(call)}) before or without its ` +
            `\`${SAME_MAP_GUARD}\` guard (at ${String(guard)}). A farmer on another map has no row of this family, and a gift ` +
            "handed over there must never be witnessed.",
        });
    }
  }

  // ---- 4. the closed vocabularies and bounds agree ---------------------------------------------------------
  if (discovery !== null) {
    const bands = [
      constString(discovery, "OtherFarmerStaminaNormal"),
      constString(discovery, "OtherFarmerStaminaLow"),
      constString(discovery, "OtherFarmerStaminaExhausted"),
      constString(discovery, "OtherFarmerNotMeasured"),
    ];
    const declared = bands.filter((band) => band !== null).sort();
    const expected = [...PLAYER_STAMINA_BANDS].sort();
    if (declared.length !== expected.length || declared.some((band, index) => band !== expected[index]))
      violations.push({
        code: "player_social_vocabulary_drift:staminaBand",
        detail: `the Mod declares [${declared.join(", ")}] and \`PLAYER_STAMINA_BANDS\` is [${expected.join(", ")}]`,
      });
    const kinds = [constString(discovery, "OtherFarmerWitnessGift"), constString(discovery, "OtherFarmerWitnessTalk")]
      .filter((kind) => kind !== null)
      .sort();
    const expectedKinds = [...WITNESSED_NPC_EVENT_KINDS].sort();
    if (kinds.length !== expectedKinds.length || kinds.some((kind, index) => kind !== expectedKinds[index]))
      violations.push({
        code: "player_social_vocabulary_drift:witnessedNpcEvents.kind",
        detail: `the Mod declares [${kinds.join(", ")}] and \`WITNESSED_NPC_EVENT_KINDS\` is [${expectedKinds.join(", ")}]`,
      });
    const witnessLimit = constInt(discovery, "OtherFarmerWitnessLimit");
    if (witnessLimit !== WITNESSED_NPC_EVENT_LIMIT)
      violations.push({
        code: "player_social_bound_drift:witnessLimit",
        detail: `the Mod's \`OtherFarmerWitnessLimit\` is ${String(witnessLimit)} and the Host's \`WITNESSED_NPC_EVENT_LIMIT\` is ${String(WITNESSED_NPC_EVENT_LIMIT)}`,
      });
  }

  if (answer !== null) {
    const statuses = [
      constString(answer, "StatusAnswered"),
      constString(answer, "StatusNoOtherPlayer"),
      constString(answer, "StatusWorldUnavailable"),
    ].filter((status) => status !== null);
    const expected = ["answered", ...PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES].sort();
    const declared = [...statuses].sort();
    if (declared.length !== expected.length || declared.some((status, index) => status !== expected[index]))
      violations.push({
        code: "player_social_vocabulary_drift:status",
        detail: `the Mod declares [${declared.join(", ")}] and the Host's set is [${expected.join(", ")}]`,
      });
    const overviewLimit = constInt(answer, "OverviewRelationshipLimit");
    if (overviewLimit !== PLAYER_SOCIAL_OVERVIEW_LIMIT)
      violations.push({
        code: "player_social_bound_drift:overviewLimit",
        detail: `the Mod's \`OverviewRelationshipLimit\` is ${String(overviewLimit)} and the Host's \`PLAYER_SOCIAL_OVERVIEW_LIMIT\` is ${String(PLAYER_SOCIAL_OVERVIEW_LIMIT)}`,
      });
  }

  if (schemaSource !== null) {
    let schema = null;
    try {
      schema = JSON.parse(schemaSource);
    } catch {
      notMeasured.push(`${SCHEMA}: not JSON`);
    }
    if (schema !== null) {
      const maxItems = schema.$defs?.playerSocialAnswer?.properties?.relationships?.maxItems;
      if (maxItems !== PLAYER_SOCIAL_OVERVIEW_LIMIT)
        violations.push({
          code: "player_social_bound_drift:overviewLimit.schema",
          detail: `the wire schema's \`playerSocialAnswer.relationships.maxItems\` is ${String(maxItems)} and the Host's bound is ${String(PLAYER_SOCIAL_OVERVIEW_LIMIT)}`,
        });
      const eventLimit = schema.$defs?.otherFarmer?.properties?.witnessedNpcEvents?.maxItems;
      if (eventLimit !== WITNESSED_NPC_EVENT_LIMIT)
        violations.push({
          code: "player_social_bound_drift:witnessLimit.schema",
          detail: `the wire schema's \`otherFarmer.witnessedNpcEvents.maxItems\` is ${String(eventLimit)} and the Host's bound is ${String(WITNESSED_NPC_EVENT_LIMIT)}`,
        });
    }
  }

  // COUNTS THAT ARE READINGS, NOT DECLARATIONS: the file count is how many of the sources this run actually opened, so a
  // source added to the read list without being read cannot hide behind a stale number.
  const examined = {
    channels: channelIds.length,
    vocabularies: 4,
    bounds: 3,
    files: [models, discovery, answer, tools, connection, bridge, facade, schemaSource].filter((code) => code !== null)
      .length,
    routes: optionalRoutes?.length ?? 0,
  };
  const blocked = channelIds.length === 0 || notMeasured.length > 0;
  return {
    status: blocked ? "blocked" : violations.length > 0 ? "failed" : "passed",
    examined,
    channels: channelIds,
    violations,
    notMeasured,
  };
}

/**
 * The CLI: one `--root`/`--json` reader, and the one exit-code rule every structured gate shares.
 *
 * THE SHAPE IS `runStructuredGateCli`'s, not this file's: the block that printed a summary, the findings and the exit code
 * was token-for-token the same in three gates (`clone_group:61tokens:3sites`), and how a gate reports is the preamble's
 * decision rather than each new gate's.
 */
runStructuredGateCli({
  moduleUrl: import.meta.url,
  repoRoot: repositoryRoot(import.meta.url),
  evaluate: ({ root }) => {
    const reading = auditPlayerSocialPrivacyBoundary({ root });
    return {
      ...reading,
      findings: reading.violations,
      report: {
        gate: "player_social_privacy_boundary/v1",
        status: reading.status,
        examined: reading.examined,
      },
    };
  },
  isBlocked: (report) => report.status === "blocked",
  blockedText: (report) =>
    `player_social_boundary_no_population: no on-demand channel or no producer could be read, so nothing can be judged (${report.notMeasured.join("; ")})`,
  summaryText: (report) =>
    `player social boundary: channels examined ${String(report.examined.channels)} · vocabularies ` +
    `${String(report.examined.vocabularies)} · bounds ${String(report.examined.bounds)} · files ` +
    `${String(report.examined.files)} · status ${report.status}`,
  formatFinding: (finding) => `${finding.code}: ${finding.detail}`,
});
