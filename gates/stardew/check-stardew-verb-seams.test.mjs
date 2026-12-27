import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { VERB_RULINGS, VERB_SEAMS, idsInsideMethod, seamDefects } from "./check-stardew-verb-seams.mjs";

// red-proof: inject the three bomb rulings removed, so the gate answers `verb_seam_unruled:(O)286:place` (measured 2026-12-06,
// the shape `59547c67` left behind: a crafted Cherry Bomb and no action that places one).

test("a method body is cut by brace depth, and its quoted item ids are the population", () => {
  const lines = [
    "class Object {",
    "    public virtual bool performUseAction(GameLocation location)",
    "    {",
    '        if (this.QualifiedItemId == "(O)681")',
    "        {",
    '            if (this.QualifiedItemId == "(O)999") return false;',
    "        }",
    '        switch (this.QualifiedItemId) { case "(O)79": break; }',
    "    }",
    "    public virtual bool placementAction(GameLocation location, int x, int y, Farmer who = null)",
    "    {",
    '        return this.QualifiedItemId == "(O)286";',
    "    }",
    "}",
  ];
  const use = idsInsideMethod(lines, VERB_SEAMS[0].method);
  assert.deepEqual(use?.ids, ["(O)681", "(O)79", "(O)999"], "every quoted id inside the body, and nothing past it");
  assert.equal(use?.lines, 8, "the body ends where its braces close");
  const place = idsInsideMethod(lines, VERB_SEAMS[1].method);
  assert.deepEqual(place?.ids, ["(O)286"], "the next method is a different seam");
  assert.equal(idsInsideMethod(lines, "public virtual bool doNotExist()"), null, "an absent seam is not a seam");
});

test("an unruled engine verb fails by name; a ruled one passes; an unpublished action is not a ruling", () => {
  const published = new Set(["cut_weeds"]);

  const ruled = seamDefects({
    seams: [{ verb: "use", ids: ["(O)1"] }],
    rulings: { "(O)1": { action: "cut_weeds" } },
    publishedActions: published,
  });
  assert.deepEqual(ruled.defects, []);
  assert.equal(ruled.examined, 1);

  const unruled = seamDefects({
    seams: [{ verb: "place", ids: ["(O)286"] }],
    rulings: {},
    publishedActions: published,
  });
  assert.deepEqual(
    unruled.defects,
    ["verb_seam_unruled:(O)286:place"],
    "the id the engine dispatches and no ruling covers is named with its verb",
  );

  const unpublished = seamDefects({
    seams: [{ verb: "use", ids: ["(O)2"] }],
    rulings: { "(O)2": { action: "use_bomb" } },
    publishedActions: published,
  });
  assert.deepEqual(unpublished.defects, ["verb_seam_names_an_unpublished_action:(O)2:use_bomb"]);

  const empty = seamDefects({
    seams: [{ verb: "use", ids: ["(O)3"] }],
    rulings: { "(O)3": {} },
    publishedActions: published,
  });
  assert.deepEqual(empty.defects, ["verb_seam_ruling_is_empty:(O)3"], "a row that says nothing is not a decision");
});

test("one id branched on by two seams is one id", () => {
  const verdict = seamDefects({
    seams: [
      { verb: "use", ids: ["(O)5"] },
      { verb: "place", ids: ["(O)5"] },
    ],
    rulings: { "(O)5": { notAnAction: "no gesture in this milestone" } },
    publishedActions: new Set(),
  });
  assert.equal(verdict.examined, 1);
  assert.deepEqual(verdict.defects, []);
});

test("the three bombs are ruled by the action that places them", () => {
  // The dead end this gate was built on: she could craft an explosive and nothing could put it into the world. The ruling
  // is the action now, and it has to be one the surface publishes - an id ruled by an action nobody can call is the same
  // dead end wearing a different word.
  for (const id of ["(O)286", "(O)287", "(O)288"]) {
    const ruling = VERB_RULINGS[id];
    assert.equal(ruling?.action, "use_bomb", `${id} names the action that places it`);
    assert.equal(ruling?.notAnAction, undefined, `${id} carries one ruling, not two`);
  }
});

test("predicate branches in condition expressions are extracted and caught when unruled", () => {
  const lines = [
    "class Object {",
    "    public virtual bool placementAction(GameLocation location, int x, int y, Farmer who = null)",
    "    {",
    "        if (IsSprinkler() && location != null) return false;",
    "        if (this.IsTapper()) return true;",
    "        return IsIgnoredHelper();",
    "    }",
    "}",
  ];
  const place = idsInsideMethod(lines, VERB_SEAMS[1].method);
  assert.deepEqual(
    place?.predicates,
    ["IsSprinkler", "IsTapper"],
    "only Is*() predicate calls inside branch conditions are collected",
  );
  const verdict = seamDefects({
    seams: [{ verb: "place", ids: [], predicates: place?.predicates ?? [] }],
    rulings: { IsTapper: { action: "place_owned_object" } },
    publishedActions: new Set(["place_owned_object"]),
  });
  assert.deepEqual(verdict.defects, ["verb_seam_unruled:IsSprinkler:place"]);
});

test("lowercase is* predicates, context tags, and category checks are extracted from conditions only", () => {
  const lines = [
    "class Object {",
    "    public virtual bool placementAction(GameLocation location, int x, int y, Farmer who = null)",
    "    {",
    "        if (isSapling()) return false;",
    "        if (other.isFoo()) return false;",
    '        if (other.HasContextTag("ignored_other_tag")) return false;',
    '        if (HasContextTag("sign_item")) return false;',
    '        if (this.HasContextTag("torch_item")) return false;',
    '        if (ItemContextTagManager.HasBaseTag(base.QualifiedItemId, "campfire_item")) return false;',
    '        // if (HasContextTag("commented_tag")) return false;',
    "        if (base.Category == -74 || this.Category != -19) return false;",
    "        if (who.ActiveObject.Category == -55) return false;",
    "        if (IsSprinkler()) return false;",
    "        return IsIgnoredHelper();",
    "    }",
    "}",
  ];
  const place = idsInsideMethod(lines, VERB_SEAMS[1].method);
  assert.deepEqual(
    place?.predicates,
    ["IsSprinkler", "isSapling"],
    "is*() on the item is collected, and other.isFoo() is ignored",
  );
  assert.deepEqual(
    place?.tags,
    ["tag:campfire_item", "tag:sign_item", "tag:torch_item"],
    "HasContextTag and HasBaseTag tag literals are normalized, deduplicated, and comment-safe",
  );
  assert.deepEqual(
    place?.categories,
    ["category:-19", "category:-74"],
    "Category on this/base is collected, and another receiver's Category is ignored",
  );
  const unruled = seamDefects({
    seams: [
      {
        verb: "place",
        ids: [],
        predicates: place?.predicates ?? [],
        tags: place?.tags ?? [],
        categories: place?.categories ?? [],
      },
    ],
    rulings: {},
    publishedActions: new Set(),
  });
  assert.deepEqual(unruled.defects, [
    "verb_seam_unruled:IsSprinkler:place",
    "verb_seam_unruled:isSapling:place",
    "verb_seam_unruled:tag:campfire_item:place",
    "verb_seam_unruled:tag:sign_item:place",
    "verb_seam_unruled:tag:torch_item:place",
    "verb_seam_unruled:category:-19:place",
    "verb_seam_unruled:category:-74:place",
  ]);
  const ruled = seamDefects({
    seams: [{ verb: "place", ids: [], tags: ["tag:sign_item"], categories: ["category:-74"] }],
    rulings: {
      "tag:sign_item": { action: "place_owned_object" },
      "category:-74": { action: "plant_seed" },
    },
    publishedActions: new Set(["place_owned_object", "plant_seed"]),
  });
  assert.deepEqual(ruled.defects, []);
});

test("--self-check proves both directions on the gate's own entry point", () => {
  const output = execFileSync(process.execPath, ["gates/stardew/check-stardew-verb-seams.mjs", "--self-check"], {
    encoding: "utf8",
  });
  assert.match(output, /6 cases, 0 deviations/u);
});
