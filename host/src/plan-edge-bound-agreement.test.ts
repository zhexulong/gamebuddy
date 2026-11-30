// source-invariant: the receiver's edge bound is declared once, in the Mod's verifier, as `edges > <n>`.
// source-expiry: delete this file when the bound is generated from the same manifest the compiler reads
// (a shared contract), instead of being a number on each side of the bridge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import test from "node:test";

import { MAX_PROGRAM_EDGES, MAX_SERIALIZED_PROGRAM_STEPS } from "./body-program-script.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const VERIFIER = resolve(
  hostRoot,
  "../integrations/stardew/src/Core/BodyPrograms/OpenBodyProgramJournalAuthority.cs",
);

test("the compiler's edge bound is the number the Mod's verifier enforces", () => {
  const source = readFileSync(VERIFIER, "utf8");
  const declared = /if \(edges > (\d+)\)/u.exec(source);
  assert.ok(declared !== null, `the verifier's edge bound is declared as 'if (edges > N)': ${VERIFIER}`);
  assert.equal(
    Number(declared[1]),
    MAX_PROGRAM_EDGES,
    "a bound the compiler checks that the receiver does not enforce (or the reverse) is the defect this pins",
  );
});

test("the published step ceiling is the step count that bound admits", () => {
  // One ordering edge per step after the first (`planPathOrderedProgram`), so N steps carry at least N-1 edges
  // and the last acceptable program is the one whose steps are MAX_PROGRAM_EDGES + 1.
  assert.equal(MAX_SERIALIZED_PROGRAM_STEPS, MAX_PROGRAM_EDGES + 1);
});
