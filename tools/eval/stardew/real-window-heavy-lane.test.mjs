import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runRealWindowHeavyLane } from "./real-window-heavy-lane.mjs";

test("Stage E heavy lane refuses a missing game install before launching or preparing any fixture", async () => {
  const result = await runRealWindowHeavyLane({
    gamePath: join(tmpdir(), "gamebuddy-no-such-stardew-install"),
    resultPath: null,
  });
  assert.equal(result.state, "blocked");
  assert.equal(result.reasonCode, "game_path_missing");
  assert.equal(result.itemListMenu.status, "blocked");
});
