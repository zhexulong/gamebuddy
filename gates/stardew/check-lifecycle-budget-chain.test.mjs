// red-proof: fixture  the pure rule is driven with a synthetic chain whose inner stages sum to 105_000 while the parent holds 90_000,
// producing `timing_chain_inverted:probe: parent=90000 < ...=105000`; the committed tree still declares the remaining chains.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CHAINS, declaredMs, deriveChainVerdict } from "./check-lifecycle-budget-chain.mjs";

const sources = (values) => (file) => values[file] ?? "";

const PATH = "host/src/composition/stardew/player-launched-companion-target.ts";

test("a declared relation that holds is checked, not merely read", () => {
  const verdict = deriveChainVerdict({
    read: sources({ [PATH]: "const A = 150_000;\nconst B = 45_000;\nconst C = 60_000;\n" }),
    chains: [
      {
        id: "probe",
        parent: { file: PATH, name: "A" },
        children: [
          { file: PATH, name: "B" },
          { file: PATH, name: "C" },
        ],
      },
    ],
  });
  assert.equal(verdict.checked, 1);
  assert.deepEqual(verdict.findings, []);
});

test("an outer budget shorter than its stages is inverted, and both sides are printed", () => {
  const verdict = deriveChainVerdict({
    read: sources({ [PATH]: "const A = 90_000;\nconst B = 45_000;\nconst C = 60_000;\n" }),
    chains: [
      {
        id: "probe",
        parent: { file: PATH, name: "A" },
        children: [
          { file: PATH, name: "B" },
          { file: PATH, name: "C" },
        ],
      },
    ],
  });
  assert.deepEqual(verdict.findings, [
    { code: "timing_chain_inverted", detail: "probe: parent=90000 < B=45000 + C=60000=105000" },
  ]);
});

test("equality is not an inversion, and neither is a one-millisecond margin", () => {
  for (const parent of [105_000, 105_001]) {
    const verdict = deriveChainVerdict({
      read: sources({ [PATH]: `const A = ${String(parent)};\nconst B = 45_000;\nconst C = 60_000;\n` }),
      chains: [
        {
          id: "probe",
          parent: { file: PATH, name: "A" },
          children: [
            { file: PATH, name: "B" },
            { file: PATH, name: "C" },
          ],
        },
      ],
    });
    assert.deepEqual(verdict.findings, [], `parent ${String(parent)} exactly covers its stages`);
  }
});

test("a stage that cannot be read is reported, never treated as satisfied", () => {
  const verdict = deriveChainVerdict({
    read: sources({ [PATH]: "const A = 150_000;\n" }),
    chains: [
      {
        id: "probe",
        parent: { file: PATH, name: "A" },
        children: [{ file: PATH, name: "GONE" }],
      },
    ],
  });
  assert.equal(verdict.checked, 0);
  assert.deepEqual(verdict.findings, [{ code: "chain_stage_unreadable", detail: "probe:GONE" }]);
});

test("the shipped chains are read from the producers and hold on the committed tree", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const verdict = deriveChainVerdict({ chains: CHAINS, read: (file) => readFileSync(resolve(root, file), "utf8") });
  assert.ok(verdict.checked >= 1, "the committed tree must still declare the relation this gate owns");
  assert.deepEqual(verdict.findings, []);
});

test("the reader takes the declaration's own spelling, underscores and all", () => {
  assert.equal(declaredMs("const A = 45_000;", "A"), 45_000);
  assert.equal(declaredMs("export const A: number = 150000;", "A"), 150_000);
  assert.equal(declaredMs("const OTHER = 1;", "A"), null);
});

test("a comment quoting an older value does not become the value", () => {
  // Measured: a doc comment is where this tree records that a bound changed, so `// A = 1` above `const A = 150000` read as 1
  // and the relation was judged against a number that appears nowhere in the code.
  assert.equal(declaredMs("// A = 1\nconst A = 150000;", "A"), 150_000);
  assert.equal(declaredMs("/* A = 2 */\nconst A = 150_000;", "A"), 150_000);
  assert.equal(declaredMs("const A = 45_000; // was 90_000", "A"), 45_000);
});
