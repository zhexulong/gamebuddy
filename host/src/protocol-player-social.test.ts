/**
 * The Host half of the on-demand social query: the two request shapes, the answer's closed statuses, and the bound.
 *
 * WHY THIS FILE. `PlayerSocialQueryProtocolTests` proves the MOD writes the members the Host validates; this proves the Host
 * refuses everything else. The two are the two sides of one wire, and the failure they guard is the same one
 * `check-player-social-privacy-boundary.mjs` names at the source level: a read that answers a name nobody has a record with
 * as if it were a friendship of zero points, an answer that grows past its bound, or a status the vocabulary does not hold.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  PLAYER_SOCIAL_OVERVIEW_LIMIT,
  PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES,
  validatePlayerSocialQueryRequest,
  validatePlayerSocialQueryResult,
} from "./extensions/stardew/bridge/protocol-player-social.js";

const ROW = Object.freeze({
  npcName: "Penny",
  hasRecord: false,
  friendshipStatus: "not_recorded",
  friendshipPoints: 0,
  talkedToToday: false,
  giftsToday: 0,
  giftsThisWeek: 0,
});

const ANSWER = Object.freeze({
  playerName: "Mika",
  location: "Farm",
  spouse: "none",
  relationships: Object.freeze([ROW]),
  omitted: 0,
});

const RESULT = Object.freeze({ status: "answered", detail: null, revision: 3, players: Object.freeze([ANSWER]) });

test("the overview and the named question are the only two request shapes", () => {
  assert.equal(validatePlayerSocialQueryRequest({}), null, "an empty frame asks for the overview");
  assert.equal(validatePlayerSocialQueryRequest({ npcName: "Penny" }), null);
  for (const refused of [{ npcName: "" }, { npcName: null }, { npcName: 7 }, { npcName: "Penny", playerName: "Mika" }])
    assert.notEqual(
      validatePlayerSocialQueryRequest(refused),
      null,
      `${JSON.stringify(refused)} mixes two questions or carries no name, and one answer could not be attributed`,
    );
});

test("an answered result is valid, and its measured absences are answers rather than gaps", () => {
  assert.equal(validatePlayerSocialQueryResult({ ...RESULT }), null);
  // `detail: null` on an answered read is not a refusal; a status outside the vocabulary is not a status.
  assert.notEqual(validatePlayerSocialQueryResult({ ...RESULT, status: "unknown" }), null);
  for (const status of PLAYER_SOCIAL_QUERY_REFUSAL_STATUSES)
    assert.equal(
      validatePlayerSocialQueryResult({ status, detail: "nobody else is on this map", revision: 3, players: [] }),
      null,
      `${status} is an answer and must be admissible with no players`,
    );
  // `no_other_player` is a MEASUREMENT, so it carries no reason and still admits no rows: an empty ledger would be the
  // wrong reading of an empty scene, which is why the two are one status apart.
  assert.equal(
    validatePlayerSocialQueryResult({ status: "no_other_player", detail: null, revision: 3, players: [] }),
    null,
    "nobody else on the map needs no reason",
  );
  assert.notEqual(
    validatePlayerSocialQueryResult({ status: "no_other_player", detail: "nobody", revision: 3, players: [ANSWER] }),
    null,
    "a measured absence carries no player rows",
  );
});

test("the overview bound is the wire's, and a summary that dropped rows must say how many", () => {
  const many = Array.from({ length: PLAYER_SOCIAL_OVERVIEW_LIMIT + 1 }, (_, index) => ({
    ...ROW,
    npcName: `Villager${String(index)}`,
  }));
  assert.notEqual(
    validatePlayerSocialQueryResult({ ...RESULT, players: [{ ...ANSWER, relationships: many, omitted: 0 }] }),
    null,
    "a list over the bound is refused rather than silently truncated by the Host",
  );
  assert.equal(
    validatePlayerSocialQueryResult({
      ...RESULT,
      players: [{ ...ANSWER, relationships: many.slice(0, PLAYER_SOCIAL_OVERVIEW_LIMIT), omitted: 1 }],
    }),
    null,
    "a bounded list with its dropped count is the shape the overview answers with",
  );
});

test("a relationship row carries its record flag, and a counter that is not an integer is refused", () => {
  for (const broken of [
    { ...ROW, hasRecord: "false" },
    { ...ROW, friendshipPoints: 1.5 },
    { ...ROW, npcName: "" },
  ])
    assert.notEqual(
      validatePlayerSocialQueryResult({ ...RESULT, players: [{ ...ANSWER, relationships: [broken] }] }),
      null,
      `${JSON.stringify(broken)} is not a relationship row`,
    );
});
