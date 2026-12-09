// source-invariant: the plan's node bound is declared once on each side of the bridge - `BodyProgramValidation.MaximumNodes`
//   in the Mod's verifier sources and `MAX_PLAN_NODES` in `body-program-script.ts` - and neither is generated from the other.
// source-expiry: delete this file when the bound is generated from the same manifest the compiler reads (a shared
//   contract), instead of being a number written on each side of the bridge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import test from "node:test";

import { MAX_PLAN_NODES } from "./games/stardew/tools/body-program-script.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MODELS = resolve(hostRoot, "../integrations/stardew/src/Core/BodyPrograms/BodyProgramModels.cs");
const VERIFIER = resolve(
  hostRoot,
  "../integrations/stardew/src/Core/BodyPrograms/OpenBodyProgramJournalAuthority.cs",
);

/**
 * The one node bound the Mod declares, read out of the constant its own verifier enforces.
 *
 * A CORRUPTION BOUND ON BOTH SIDES, and the same number on purpose: the Mod refuses a candidate above it
 * (`BodyProgramValidation.MaximumNodes`) and the compiler stops a script at it (`MAX_PLAN_NODES`, through
 * `builder.isFull()` and `plan_cap_exceeded`). Two numbers that can drift apart is the defect this pins - the compiler
 * would publish a ceiling the receiver throws the whole program away for, after a full round trip.
 */
function declaredModNodeBound(): number {
  const declared = /internal const int MaximumNodes = (\d+);/u.exec(readFileSync(MODELS, "utf8"));
  assert.ok(
    declared !== null,
    `BodyProgramValidation declares its node bound as 'internal const int MaximumNodes = N': ${MODELS}`,
  );
  return Number(declared[1]);
}

test("the compiler's node bound is the number the Mod's verifier enforces", () => {
  assert.equal(
    declaredModNodeBound(),
    MAX_PLAN_NODES,
    "a node bound the compiler publishes that the receiver does not enforce (or the reverse) is the defect this pins",
  );
});

test("the verifier's only program-size clause is that node count, never a total of edges", () => {
  const source = readFileSync(VERIFIER, "utf8");
  assert.match(
    source,
    /candidate\.Nodes is not \{ Count: >= 1 and <= BodyProgramValidation\.MaximumNodes \}/u,
    "the verifier refuses a candidate on its NODE count, against the numeric constant read above",
  );
  // A PROGRAM'S EDGES ARE NOT A SIZE. `BodyProgramVerifier` summed every node's `DependsOn.Count + OrderedAfter.Count`
  // and refused above 32; the compiler writes one ordering edge per step, so that clause was a 33-step ceiling - an
  // action-count budget wearing a graph's clothes, which refused every 3x20 field (sixty tiles, fifty-nine edges) and the
  // 57- and 58-step programs of `paired-verify-50`. It is named here so the number cannot come back under another name.
  assert.doesNotMatch(
    source,
    /too_many_edges/u,
    "an aggregate edge bound refuses a program for having many steps, which is a gameplay budget this product does not have",
  );
});
