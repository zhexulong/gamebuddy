import assert from "node:assert/strict";
import test from "node:test";

import { RECALL_MATRIX_CASES, cosineSimilarity, evaluateRecallMatrix } from "./companion-zh-recall-matrix.mjs";

test("RECALL_MATRIX_CASES includes positive follow_up/scene_bound and negative noise/trap cases", () => {
  const positives = RECALL_MATRIX_CASES.filter((c) => c.kind === "positive");
  const negatives = RECALL_MATRIX_CASES.filter((c) => c.kind === "negative");
  assert.ok(positives.some((c) => c.group === "follow_up"));
  assert.ok(positives.some((c) => c.group === "scene_bound"));
  assert.ok(negatives.some((c) => c.group === "noise"));
  assert.ok(negatives.some((c) => c.group === "trap"));
  assert.equal(new Set(RECALL_MATRIX_CASES.map((c) => c.id)).size, RECALL_MATRIX_CASES.length);
});

test("evaluateRecallMatrix passes clean separation and names drifting cases", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);

  const passing = evaluateRecallMatrix(
    [
      { id: "p1", kind: "positive", cosine: 0.61 },
      { id: "n1", kind: "negative", cosine: 0.45 },
    ],
    0.55,
  );
  assert.equal(passing.ok, true);
  assert.equal(passing.failures.length, 0);
  assert.ok(Math.abs(passing.margin - 0.16) < 1e-9);

  const failing = evaluateRecallMatrix(
    [
      { id: "p-low", kind: "positive", cosine: 0.52 },
      { id: "n-high", kind: "negative", cosine: 0.58 },
    ],
    0.55,
  );
  assert.equal(failing.ok, false);
  assert.deepEqual(
    failing.failures.map((f) => f.id),
    ["p-low", "n-high"],
  );
});
