import assert from "node:assert/strict";
import test from "node:test";

import { commitVerdictFrom, MIN_FREE_COMMIT_BYTES, readCommitCharge } from "./memory-headroom.mjs";

test("a machine with commit to spare passes, and the code says how much was left when it does not", () => {
  assert.equal(
    commitVerdictFrom({ state: "measured", freeBytes: MIN_FREE_COMMIT_BYTES }),
    null,
    "exactly at the threshold is room",
  );
  assert.equal(commitVerdictFrom({ state: "measured", freeBytes: MIN_FREE_COMMIT_BYTES + 1 }), null);
  assert.equal(
    commitVerdictFrom({ state: "measured", freeBytes: 8.29 * 1024 ** 3 }),
    null,
    "MEASURED: 8.29 GB free commit started the fixture by hand minutes after Windows refused it under a spike",
  );
  // THE FLOOR IS A MEASUREMENT OF A ROUND, NOT A ROUND NUMBER. Sampled through multiplayer-loop-460e2549 (2026-12-12): free
  // commit fell 7.71 -> 4.45 GiB of a 70.2 GiB limit, so a paired round spends about 3.3 GiB and peaks at 3.5 rounded up;
  // five leaves 1.5 GiB for the spikes the floor exists for. The cases below are that arithmetic, not a preference.
  assert.equal(
    commitVerdictFrom({ state: "measured", freeBytes: 4.45 * 1024 ** 3 }),
    "commit_below_threshold:4.5",
    "the measured peak of a real round is below the floor: a run starting there would have no headroom for a spike",
  );
  assert.equal(
    commitVerdictFrom({ state: "measured", freeBytes: 5.2 * 1024 ** 3 }),
    null,
    "1.5 GiB of headroom is enough",
  );
  assert.equal(commitVerdictFrom({ state: "measured", freeBytes: 4.2 * 1024 ** 3 }), "commit_below_threshold:4.2");
  assert.equal(commitVerdictFrom({ state: "measured", freeBytes: 0 }), "commit_below_threshold:0.0");
});

test("an unasked or unreadable machine is not a machine with room", () => {
  // The three zeros stay distinct: no reading, a failed reading, and a real shortage each have their own word.
  assert.equal(commitVerdictFrom({ state: "unmeasured" }), "commit_unmeasured");
  assert.equal(commitVerdictFrom(null), "commit_unmeasured");
  assert.equal(commitVerdictFrom({ state: "measured", freeBytes: Number.NaN }), "commit_unmeasured");
  assert.equal(readCommitCharge({ platform: "linux" }).state, "unmeasured", "only Windows exposes this to us");
});

test("the reader either measures the machine or says it could not", () => {
  const reading = readCommitCharge();
  assert.ok(reading.state === "measured" || reading.state === "unmeasured");
  if (reading.state === "measured") {
    assert.ok(reading.totalBytes > 0, "a total of zero is not a measurement");
    assert.ok(reading.freeBytes >= 0);
    assert.ok(reading.freeBytes <= reading.totalBytes, "free commit cannot exceed the limit");
  }
});
