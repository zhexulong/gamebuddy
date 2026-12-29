/**
 * THE TILE-BEARING RECEIPTS a Stardew criterion test hands the judge, built from the Host's OWN contract.
 *
 * <p>
 * WHY THIS IS A MODULE AND NOT A BLOCK IN ONE TEST FILE. `task-purpose.test.mjs` used to spell `till_soil`'s evidence by
 * hand, and the hand spelling drifted: `5a068fa9` gave the action `charge_requested`, `charge_applied`, `window`,
 * `tiles_changed`, `changed` and the three tool-selection keys, the fixture carried none of them, and because the Host's
 * rule is `required ⊆ emitted ⊆ required ∪ optional` every tilled tile became a REFUSED receipt - so eight criteria read
 * a patch day as work the run could not describe. A key list written beside the contract is a second spelling of the
 * contract, which is the same defect as a recorded count written beside its producer. The moment a second test file
 * needed the same tiles, the fixtures moved here rather than being copied: one reader of the contract, whichever file
 * asks.
 * </p>
 * <p>
 * WHAT IS DERIVED AND WHAT IS QUOTED. The KEY SET is read from `host/src/extensions/stardew/stardew-completion-contracts.ts`
 * through `readHostCompletionContracts`, the parser `tools/check-stardew-postcondition-delta.mjs` owns, so a key the
 * contract grows fails here NAMING that key instead of quietly leaving the receipt refused. The VALUES are what the
 * handler measured (`Farm`, `HoeDirt`, the stamina one swing cost) and cannot be derived from anything - they are
 * quoted, which is why this module takes them from the Mod's own postconditions rather than inventing them.
 * </p>
 */

import { readFileSync } from "node:fs";

import { readHostCompletionContracts } from "../../gates/stardew/check-stardew-postcondition-delta.mjs";

/** A receipt in the shape the run's fact log yields: action, terminal state, and the Mod's evidence block. */
export const receipt = (actionId, { reasonCode = "some_terminal", evidence = { detail: "target=opaque_1" } } = {}) =>
  Object.freeze({ actionId, state: "succeeded", reasonCode, evidence });

/** The Host's own completion contract: the file every key list in these fixtures is read out of. */
export const HOST_COMPLETION_CONTRACT = new URL(
  "../../host/src/extensions/stardew/stardew-completion-contracts.ts",
  import.meta.url,
);

/**
 * The KEY LIST a receipt of `actionId` must carry, read out of the file that declares it, with the parser's own findings
 * printed when it declares none - a row this reader cannot see must say so rather than build a receipt from nothing.
 */
export function declaredEvidenceKeys(actionId) {
  const keys = readableEvidenceKeys(actionId);
  if (keys.length === 0)
    throw new Error(
      `blocked: the Host's completion contract declares no evidence keys for ${actionId}, so this file's ${actionId} ` +
        `fixture would be built from nothing and no receipt it minted would prove a tile ` +
        `(parser findings: ${readHostCompletionContracts(readFileSync(HOST_COMPLETION_CONTRACT, "utf8")).findings.join(" | ") || "none"})`,
    );
  return keys;
}

/**
 * The same read, for a caller that can live with a row this parser cannot read: `[]` rather than a throw.
 *
 * `break_rock` folds a module constant into its row, which the parser does not follow, so a caller asking about ONE field
 * must be able to tell "the row does not carry it" from "the row is not readable here" - the three zeroes, told apart.
 */
export function readableEvidenceKeys(actionId) {
  const { contracts } = readHostCompletionContracts(readFileSync(HOST_COMPLETION_CONTRACT, "utf8"));
  return contracts.get(actionId)?.keys ?? [];
}

/**
 * One receipt's evidence: the contract's keys, filled with the values the Mod prints for ONE single-tile use.
 *
 * A key the contract grows that this map does not fill fails here NAMING that key, rather than quietly leaving the
 * receipt refused.
 */
export function contractEvidence(actionId, values) {
  const keys = declaredEvidenceKeys(actionId);
  const missing = keys.filter((key) => !(key in values));
  if (missing.length > 0)
    throw new Error(
      `blocked: the ${actionId} contract requires ${missing.join(", ")} and this fixture states no value for it; take ` +
        `the value from the Mod's handler instead of dropping the key from the receipt`,
    );
  return keys.map((key) => `${key}=${String(values[key])}`).join(";");
}

// The tile-bearing terminals. A patch day's evidence IS a coordinate: each of these actions names the tile it changed as
// part of its own postcondition, and the keys come from that postcondition rather than from this comment.
export const TILLED = (x, y, location = "Farm") =>
  receipt("till_soil", {
    reasonCode: "soil_tilled",
    evidence: {
      detail: contractEvidence("till_soil", {
        location,
        target: `${String(x)},${String(y)}`,
        tool_selected: "hoe",
        slot: "3",
        tool_before: "none",
        slot_before: "0",
        before: "none",
        after: "HoeDirt",
        // An uncharged tap, and the box ONE native use scanned. The contract refuses a `changed` tile outside it.
        charge_requested: "0",
        charge_applied: "0",
        window: `${String(x - 5)},${String(y - 5)}:${String(x + 5)},${String(y + 5)}`,
        tiles_changed: "1",
        changed: `${String(x)}:${String(y)}`,
        stamina_before: "100",
        stamina_after: "98",
        stamina_delta: "-2",
        expected_stamina_cost: "2",
        tool_restored: "none",
      }),
    },
  });

export const PLANTED = (x, y, location = "Farm") =>
  receipt("plant_seed", {
    reasonCode: "seed_planted",
    evidence: {
      detail: contractEvidence("plant_seed", {
        location,
        target: "soil_01",
        tile: `${String(x)},${String(y)}`,
        item: "(O)472",
        crop: "Parsnip",
        inventory_before: "2",
        inventory_after: "1",
      }),
    },
  });

/** A rectangle of tiles, as `[x, y]` pairs. */
export const rectangle = (width, height, originX = 12, originY = 4) => {
  const points = [];
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) points.push([originX + x, originY + y]);
  }
  return points;
};

/** The receipts a patch day's own history would leave: every tile tilled, then a seed put in it. */
export const patchReceipts = (points) => points.flatMap(([x, y]) => [TILLED(x, y), PLANTED(x, y)]);
