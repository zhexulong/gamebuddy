import assert from "node:assert/strict";
import test from "node:test";

import { declaredOccupantKinds, litterAnsweredByPlayerFixture, litterRouteCheck } from "./live-run-litter-route.mjs";

test("the declaration is read from the catalogue row that owns the action", () => {
  // The reading is line-scoped on purpose: one action is one `E("id", ...)` row, and the kinds it clears appear on it.
  assert.deepEqual([...declaredOccupantKinds("clear_twig")], ["twig"]);
  assert.deepEqual([...declaredOccupantKinds("remove_placed_item")], []);
  const tree = declaredOccupantKinds("chop_tree");
  assert.ok(tree.has("tree"), "a felled tree is chop_tree's");
  assert.ok(tree.has("treestump"), "and so is the stump, on the same row");
  assert.equal(
    declaredOccupantKinds("no_such_action_exists"),
    null,
    "an action the table does not name is not_measured - reading it as 'declares nothing' would fail every action a parser stops recognising",
  );
});

test("a clearer that declares the kind is the row the catalogue routes to, not an offender", () => {
  // THE FALSIFIER FOR THE OLD RULE. `clear_twig` sits in `worldObjectTargets` and declares `TileOccupantKind.Twig`
  // with the axe branch (`IsTwig() && t is Axe`) written beside the declaration.
  assert.equal(
    litterAnsweredByPlayerFixture("blocker_occupant=twig@65,28;clears_with=clear_twig", declaredOccupantKinds),
    null,
  );

  const check = litterRouteCheck([
    {
      actionId: "clear_twig",
      detail: "location=Farm;tile=48,12;item=(O)294;type=Litter;tool=(T)Axe;swings=1;removed=true;drops=(O)388 ×1",
    },
  ]);
  assert.equal(check.status, "passed", "the catalogue doing what it says is not the defect");
  assert.match(check.reading, /receipts examined 1 · offenders 0/u);
});

test("remove_placed_item no longer has a claim on wild twig litter", () => {
  const check = litterRouteCheck([
    {
      actionId: "remove_placed_item",
      detail: "location=Farm;tile=48,12;item=(O)294;type=Litter;tool=(T)Axe;swings=1;removed=true",
    },
  ]);
  assert.equal(check.status, "failed");
  assert.match(check.detail, /remove_placed_item answered twig/u);
});

test("an action that declares no occupant has no claim on a wild object", () => {
  const check = litterRouteCheck([
    { actionId: "chop_tree", detail: "location=Farm;tile=9,9;item=(O)294;type=Litter;tool=(T)Axe;removed=true" },
  ]);
  assert.equal(
    check.status,
    "passed",
    "chop_tree declares tree and treestump, and declares them - so this is a twig question",
  );

  const liar = litterRouteCheck([
    { actionId: "sweep_scythe", detail: "location=Farm;tile=9,9;item=(O)294;type=Litter;tool=(T)Scythe;removed=true" },
  ]);
  assert.equal(liar.status, "failed", "an action whose row declares no wild subject took one");
  assert.match(liar.detail, /sweep_scythe answered twig/u);
});

test("a refusal that names a clearer with no claim on that kind is still the defect", () => {
  const offender = litterAnsweredByPlayerFixture(
    "blocker_occupant=twig@65,28;clears_with=sweep_scythe",
    declaredOccupantKinds,
  );
  assert.deepEqual({ ...offender }, { litter: "twig", clearer: "sweep_scythe" });
  const check = litterRouteCheck([
    { actionId: "sweep_scythe", detail: "blocker_occupant=twig@65,28;clears_with=sweep_scythe" },
  ]);
  assert.equal(check.status, "failed");
});

test("a receipt that names no litter, or no clearer, says nothing", () => {
  assert.equal(litterAnsweredByPlayerFixture("target=4,3;reason=none", declaredOccupantKinds), null);
  assert.equal(litterAnsweredByPlayerFixture("blocker_occupant=twig@65,28", declaredOccupantKinds), null);
  assert.equal(
    litterAnsweredByPlayerFixture(
      "blocker_occupant=furniture@4,3;clears_with=remove_placed_item",
      declaredOccupantKinds,
    ),
    null,
    "furniture is exactly what that action is for",
  );
});

test("an action whose row cannot be found is counted, not convicted", () => {
  const check = litterRouteCheck([
    { actionId: "mystery_action", detail: "location=Farm;tile=9,9;item=(O)294;type=Litter;removed=true" },
  ]);
  assert.equal(check.status, "passed");
  assert.match(check.reading, /actions without a declaration 1/u, "the gap is printed, not swallowed");
});

test("the population is the receipts it examined, and it says so", () => {
  const check = litterRouteCheck([
    { actionId: "clear_twig", detail: "location=Farm;tile=48,12;type=Litter;removed=true" },
    { actionId: "break_rock", detail: "location=Farm;tile=48,11;type=Stone;removed=true" },
    { actionId: "cut_weeds", detail: "location=Farm;tile=48,10;type=Weeds;removed=true" },
  ]);
  assert.equal(check.status, "passed");
  assert.match(check.reading, /receipts examined 3/u);
  assert.equal(check.id, "natural_litter_is_only_cleared_by_an_action_that_declares_it");
});
