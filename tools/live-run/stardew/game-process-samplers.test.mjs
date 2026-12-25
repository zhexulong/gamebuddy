import assert from "node:assert/strict";
import test from "node:test";

import { describeGameProcesses } from "./game-process-samplers.mjs";

/**
 * BOTH GAME INSTANCES ANSWER, AND THE SUM IS THE POINT.
 *
 * <p>
 * A paired round runs two Stardew processes - the MockPlayer's host and the AI client - and this sampler asked Windows for
 * `-First 1`, so the reading described whichever instance the operating system listed first while the machine's commit was
 * spent by both. MEASURED 2026-12-12: a round's own demand was ~3.3 GiB across two instances and two Hosts, and the attribute
 * that was collected to explain memory pressure could not account for it.
 * </p>
 *
 * red-proof: on the pre-fix bytes the query asked for one process, so a two-instance answer could not be produced at all -
 * these cases fail to import `describeGameProcesses` and the sum below is never computed.
 */
test("two instances are counted together, and their memory is summed", () => {
  const two = JSON.stringify([
    { Id: 11, Responding: true, CPU: 10, WorkingSet64: 300 * 1024 * 1024, PrivateMemorySize64: 400 * 1024 * 1024 },
    { Id: 22, Responding: true, CPU: 5, WorkingSet64: 200 * 1024 * 1024, PrivateMemorySize64: 100 * 1024 * 1024 },
  ]);

  const reading = describeGameProcesses(two);
  assert.equal(reading.instances, 2, "a paired round has two game processes");
  assert.equal(reading.workingSetMb, 500, "the working set is both instances, not the first one");
  assert.equal(reading.privateMb, 500, "and so is the private commit");
  assert.equal(reading.cpuSeconds, 15, "cpu is summed too, because two instances spend two instances' cpu");
  assert.equal(reading.responding, true, "both answering is the healthy reading");
});

test("one frozen instance beside a healthy one is not a healthy machine", () => {
  const oneFrozen = JSON.stringify([
    { Id: 11, Responding: false, CPU: 1, WorkingSet64: 1024, PrivateMemorySize64: 1024 },
    { Id: 22, Responding: true, CPU: 1, WorkingSet64: 1024, PrivateMemorySize64: 1024 },
  ]);

  assert.equal(
    describeGameProcesses(oneFrozen).responding,
    false,
    "reading only the first instance is how a freeze of the other one stayed invisible",
  );
});

test("an empty answer is no game, not a zero-byte game", () => {
  assert.equal(describeGameProcesses(""), null, "no process is the caller's `no_game_process`, never a measured zero");
  assert.equal(describeGameProcesses("  \n "), null);
  assert.equal(describeGameProcesses("[]"), null);
});

test("a single instance still reads as one, which is what every non-paired run produces", () => {
  const single = JSON.stringify({
    Id: 11,
    Responding: true,
    CPU: 2,
    WorkingSet64: 1024 * 1024,
    PrivateMemorySize64: 2 * 1024 * 1024,
  });
  const reading = describeGameProcesses(single);
  assert.equal(reading.instances, 1, "Windows answers an object, not an array, when exactly one process matches");
  assert.equal(reading.workingSetMb, 1);
  assert.equal(reading.privateMb, 2);
});
