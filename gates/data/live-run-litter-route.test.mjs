// red-proof: history `multiplayer-loop-13221e7b` at 602 s: `sweep_scythe answered twig with remove_placed_item` -> the litter route check fails and names both
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { litterAnsweredByPlayerFixture, litterRouteCheck, playerFixtureActions } from "./live-run-litter-route.mjs";

test("the population is the surface's own family, and the stash runner reads eight actions", () => {
  const actions = playerFixtureActions();
  assert.ok(actions.size >= 8, `expected the surface's worldObjectTargets family, got ${String(actions.size)}`);
  assert.ok(actions.has("remove_placed_item"));
  assert.ok(!actions.has("cut_weeds"), "a weed clearer is not a player-fixture action");
});

test("a wild twig answered with remove_placed_item is the defect, quoted from the run that measured it", () => {
  // MEASURED 2026-12-04 (multiplayer-loop-13221e7b, 602 s), the receipt verbatim:
  const detail = "target=65,28;blocker_occupant=twig@65,28;clears_with=remove_placed_item;blocked_by=terrain:twig";
  const answered = litterAnsweredByPlayerFixture(detail, playerFixtureActions());
  assert.deepEqual({ ...answered }, { litter: "twig", clearer: "remove_placed_item" });

  const check = litterRouteCheck([{ actionId: "sweep_scythe", detail }], playerFixtureActions());
  assert.equal(check.status, "failed");
  assert.match(check.detail, /sweep_scythe answered twig with remove_placed_item/u);
});

test("a litter tile answered by its own clearer, or a player's own fixture, is not an offender", () => {
  const fixture = playerFixtureActions();
  // A stone answered by the pickaxe action is the route the catalog declares.
  assert.equal(litterAnsweredByPlayerFixture("blocker_occupant=stone@4,3;clears_with=break_rock", fixture), null);
  // A placed object answered by remove_placed_item is exactly what that action is for.
  assert.equal(
    litterAnsweredByPlayerFixture("blocker_occupant=furniture@4,3;clears_with=remove_placed_item", fixture),
    null,
  );
  // A receipt that names neither fact cannot be judged, and must not be reported as the defect.
  assert.equal(litterAnsweredByPlayerFixture("target=4,3;reason=none", fixture), null);
});

test("the family comes from a surface the caller names, so a fixture can drive it without the repository", () => {
  const directory = mkdtempSync(join(tmpdir(), "litter-route-"));
  try {
    const surface = join(directory, "surface.json");
    writeFileSync(
      surface,
      JSON.stringify({ actions: [{ actionId: "remove_placed_item", targetFamily: "worldObjectTargets" }] }),
      "utf8",
    );
    const fixture = playerFixtureActions(surface);
    assert.deepEqual([...fixture], ["remove_placed_item"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the real surface this repository ships declares the family the gate reads", () => {
  const surface = JSON.parse(
    readFileSync("integrations/stardew/action-development/contracts/generated/action-surface.v1.json", "utf8"),
  );
  const families = new Set((surface.actions ?? []).map((action) => action.targetFamily));
  assert.ok(families.has("worldObjectTargets"), "the family name is a fact of the producer, not of this test");
});

test("the ACCEPTED shape is the same defect: a fixture action clearing a wild-litter tile", () => {
  // MEASURED 2026-12-05 (`multiplayer-loop-cea1e9a5`), the receipt verbatim - `type=Litter` is the Mod's own word for the
  // wild subject, and this receipt SUCCEEDED, so a refusal-only population could not see it.
  const detail =
    "target=placed_item_e5bbeb118a50b90f;location=Farm;tile=48,12;item=(O)294;type=Litter;tool=(T)Axe;swings=1;removed=true";
  const check = litterRouteCheck([{ actionId: "remove_placed_item", detail }], playerFixtureActions());
  assert.equal(check.status, "failed", "an accepted clear of a wild twig is still the wrong route");
  assert.match(check.detail, /remove_placed_item answered twig with remove_placed_item/u);
});

test("an accepted receipt about a placed object is not the defect", () => {
  const detail = "target=placed_item_abc;location=Farm;tile=48,13;item=(BC)13;type=Keg;tool=(T)Axe;removed=true";
  const check = litterRouteCheck([{ actionId: "remove_placed_item", detail }], playerFixtureActions());
  assert.equal(check.status, "passed");
});
