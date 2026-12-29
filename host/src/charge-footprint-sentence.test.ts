import assert from "node:assert/strict";
import test from "node:test";

import {
  chargeFootprintSentence,
  TOOL_FOOTPRINT_TILES_BY_CHARGE,
} from "./extensions/stardew/tools/body-program-packing.js";
import { TILL_SOIL_DESCRIPTION, WATER_CROP_DESCRIPTION } from "./extensions/stardew/tools/game-tools.js";

/**
 * THE CHARGE LADDER REACHES THE MODEL, DERIVED FROM THE ONE TABLE THAT HOLDS IT.
 *
 * `till_soil` and `water_crop` both take a `charge` integer whose footprint is a static engine table (`Tool.cs:tilesAffected`).
 * Before this the model's only route to "what does charge 3 cover" was a refusal, which costs a turn per guess. The sentence
 * is generated from `TOOL_FOOTPRINT_TILES_BY_CHARGE`, so a change to the ladder cannot leave the mounted descriptions stating
 * the old one.
 */

const DESCRIPTIONS = Object.freeze({
  till_soil: TILL_SOIL_DESCRIPTION,
  water_crop: WATER_CROP_DESCRIPTION,
});

test("the sentence names every charge in the table, with the tiles it covers", () => {
  const sentence = chargeFootprintSentence();
  for (const [charge, shape] of TOOL_FOOTPRINT_TILES_BY_CHARGE.entries()) {
    const named =
      shape.tiles === 1
        ? new RegExp(`charge ${String(charge)} is the named tile alone`, "u")
        : new RegExp(`charge ${String(charge)} is .*${String(shape.tiles)} tiles`, "u");
    assert.match(
      sentence,
      named,
      `charge ${String(charge)} (${String(shape.tiles)} tiles) is missing from: ${sentence}`,
    );
  }
  assert.match(
    sentence,
    /facing axis/u,
    "the direction is stated, because the box reaches forward from the named tile",
  );
});

test("every description that takes a charge states the ladder the table holds", () => {
  const sentence = chargeFootprintSentence();
  for (const [action, description] of Object.entries(DESCRIPTIONS)) {
    assert.ok(description.includes(sentence), `${action} takes a charge but does not state the ladder`);
    // AND IT KEEPS SAYING IT IS A REFUSAL, NOT A CLAMP: the two halves of one rule, because a model that reads only the
    // ladder will try a charge the held tool cannot reach.
    assert.match(
      description,
      /refused by name, never clamped/u,
      `${action} stopped naming what an unreachable charge does`,
    );
  }
});
