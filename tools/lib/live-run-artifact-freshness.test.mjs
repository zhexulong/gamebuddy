// red-proof: inject  one byte changed in an input `build-manifest.json` records ->
//   `artifact_content_mismatch:<the edited input>`; a recorded input the tree no longer has ->
//   `artifact_input_missing:<that input>`; an input the build never read -> `artifact_input_unrecorded:<that input>`
//   (tools/lib/live-run-artifact-freshness.test.mjs)
//
// The comparison is pure - a recorded manifest against the inputs read now - so the file system is not needed: each
// case hands `findTestArtifactInputDrift` the two sides it compares. The verdict around it (`current` / `STALE`) is
// driven from these codes, which is why the codes are what a falsifier has to name.
import assert from "node:assert/strict";
import test from "node:test";

import { findTestArtifactInputDrift } from "./live-run-artifact-freshness.mjs";

const recorded = (inputs) => ({ schema: 1, inputs });
const read = (entries) => entries.map(([path, sha256]) => ({ path, sha256 }));

test("an input edited after the build is the drift the live run must refuse", () => {
  // The measured shape: a lane edits one Host source and copies another tree's `host/dist-test` in beside it.
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/tavern/provider-catalog.ts": "aa11" }),
    inputs: read([["host/src/tavern/provider-catalog.ts", "bb22"]]),
  });
  assert.deepEqual(drift, [{ code: "artifact_content_mismatch", path: "host/src/tavern/provider-catalog.ts" }]);
});

test("a recorded input the tree no longer has is its own cause, not the same message", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/deleted.ts": "aa11" }),
    inputs: read([]),
  });
  assert.deepEqual(drift, [{ code: "artifact_input_missing", path: "host/src/deleted.ts" }]);
});

test("an input the build never read is unrecorded, which is the other half of an added file", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/kept.ts": "aa11" }),
    inputs: read([
      ["host/src/kept.ts", "aa11"],
      ["host/src/added.ts", "cc33"],
    ]),
  });
  assert.deepEqual(drift, [{ code: "artifact_input_unrecorded", path: "host/src/added.ts" }]);
});

test("every drifting input is named once, in one stable order, so the message does not depend on the walk", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/b.ts": "22", "host/src/a.ts": "11" }),
    inputs: read([
      ["host/src/c.ts", "33"],
      ["host/src/a.ts", "99"],
    ]),
  });
  assert.deepEqual(
    drift.map((entry) => `${entry.code}:${entry.path}`),
    [
      "artifact_content_mismatch:host/src/a.ts",
      "artifact_input_missing:host/src/b.ts",
      "artifact_input_unrecorded:host/src/c.ts",
    ],
  );
});

test("an artifact whose inputs are byte-identical is current, so the gate is not red on every tree", () => {
  const drift = findTestArtifactInputDrift({
    manifest: recorded({ "host/src/kept.ts": "aa11" }),
    inputs: read([["host/src/kept.ts", "aa11"]]),
  });
  assert.deepEqual(drift, []);
});
