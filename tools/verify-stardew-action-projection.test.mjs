import assert from "node:assert/strict";
import test from "node:test";
import {
  hostPublishedProjection,
  parseModProjectionManifest,
  verifyStardewActionProjection,
} from "./verify-stardew-action-projection.mjs";

const action = Object.freeze({
  actionId: "move_to_tile",
  familyId: "movement_navigation",
  identityVersion: 1,
  lifecycle: "published",
  requiredCapability: "move_to_tile",
});
const manifest = (actions = [action]) => JSON.stringify({ schema: "farmhand_action_projection_manifest/v1", actions });
const host = (actions) => ({ PUBLISHED_STARDEW_ACTIONS: actions ?? [action] });

function fails(code, callback) {
  assert.throws(callback, new RegExp(`stardew_action_projection_${code}`));
}

test("verifies exact default Mod-to-Host projection bidirectionally", () => {
  assert.deepEqual(
    verifyStardewActionProjection(parseModProjectionManifest(manifest()), hostPublishedProjection(host())),
    { actionCount: 1 },
  );
});

test("rejects malformed JSON and schema violations", () => {
  fails("manifest_json", () => parseModProjectionManifest("{"));
  fails("manifest_schema", () => parseModProjectionManifest(JSON.stringify({ schema: "wrong", actions: [action] })));
  fails("manifest_action_shape", () => parseModProjectionManifest(manifest([{ ...action, extra: true }])));
});

test("rejects duplicate and missing actions in either projection", () => {
  fails("manifest_duplicate_action_id", () => parseModProjectionManifest(manifest([action, action])));
  fails("host_missing_move_to_tile", () =>
    verifyStardewActionProjection(parseModProjectionManifest(manifest()), hostPublishedProjection(host([]))),
  );
  fails("manifest_missing_move_to_tile", () =>
    verifyStardewActionProjection(parseModProjectionManifest(manifest([])), hostPublishedProjection(host())),
  );
});

test("rejects family, identity, lifecycle, and required-capability drift", () => {
  for (const [field, value] of [
    ["familyId", "other"],
    ["identityVersion", 2],
    ["lifecycle", "experimental"],
    ["requiredCapability", "other_capability"],
  ]) {
    const changed = { ...action, [field]: value };
    if (field === "lifecycle") {
      fails("manifest_action_fields", () => parseModProjectionManifest(manifest([changed])));
    } else {
      fails(`field_mismatch_move_to_tile_${field}`, () =>
        verifyStardewActionProjection(parseModProjectionManifest(manifest()), hostPublishedProjection(host([changed]))),
      );
    }
  }
});
