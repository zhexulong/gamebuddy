import assert from "node:assert/strict";
import test from "node:test";

import { auditConsumption, hostMentions, modKinds } from "./check-world-fact-consumption.mjs";

/**
 * A FACT NOBODY READS IS A FEATURE THAT LOOKS FINISHED.
 *
 * red-proof: history  MEASURED 2026-12-07 before `49360df2f` wired them up, the gate's own reading on this tree was
 * `examined 6 fact kind(s) · consumed 4 · unconsumed 2`, naming `crop_field_ledger` and `noticed_critter`; after the wiring
 * the same population reads `consumed 6 · unconsumed 0`. The cases below pin both directions without needing a live tree.
 *
 * Measured 2026-12-07: `crop_field_ledger` (shipped in `3018bea5a`) and `noticed_critter` (shipped in `7dbd15c43`) were both
 * published by the Mod and named by no Host file. Two units reported "the Mod publishes it" as done, and both facts reached
 * the bridge and then nothing.
 */

const kinds = (...names) => new Map(names.map((name, index) => [name, `Sensory/File${String(index)}.cs`]));

test("a kind with a reader passes, and the reading counts both sides", () => {
  const all = new Set(["day_started", "crop_field_ledger"]);
  const report = auditConsumption({
    kinds: kinds("day_started", "crop_field_ledger"),
    mentions: all,
    rendered: all,
    woke: new Set(),
  });
  assert.equal(report.status, "passed");
  assert.equal(report.examined, 2);
  assert.equal(report.consumed, 2);
  assert.deepEqual(report.unconsumed, []);
});

test("a kind nobody reads is named, with the file that declares it", () => {
  const report = auditConsumption({
    kinds: kinds("day_started", "noticed_critter"),
    mentions: new Set(["day_started", "noticed_critter"]),
    rendered: new Set(["day_started"]),
    woke: new Set(),
  });
  assert.equal(report.unconsumed[0].rendered, false, "a kind only mentioned is not rendered");
  assert.equal(report.status, "failed");
  assert.deepEqual(
    report.unconsumed.map((row) => row.kind),
    ["noticed_critter"],
  );
  assert.match(report.unconsumed[0].file, /Sensory/u);
});

test("no declarations at all is a blocked zero, not a pass", () => {
  assert.equal(
    auditConsumption({ kinds: new Map(), mentions: new Set(["x"]), rendered: new Set(), woke: new Set() }).status,
    "blocked",
  );
});

test("a kind the pump can wake on counts as consumed even when the brief never prints it", () => {
  const report = auditConsumption({
    kinds: kinds("noticed_critter"),
    mentions: new Set(["noticed_critter"]),
    rendered: new Set(),
    woke: new Set(["noticed_critter"]),
  });
  assert.equal(report.status, "passed");
});

test("the real tree is read from the Mod's declarations and the Host's production sources", () => {
  const declared = modKinds();
  assert.ok(declared.kinds.size > 0, "the Mod declares no fact kind: the population is unreadable");
  const mentions = hostMentions();
  assert.ok(mentions.size > 0, "the Host sources mention no kind: the reader side is unreadable");
  // The gate's own contract: every row it prints came from a declaration, never from a list here.
  for (const [kind, file] of declared.kinds) {
    assert.equal(typeof kind, "string");
    assert.match(file, /\.cs/u, `${kind} is attributed to a file: ${file}`);
  }
});
