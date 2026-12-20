/*
 * red-proof: inject  `worldInvocations` returning the shared list alone (no per-owner invocations), and this
 * suite fails on
 *
 *   "every roster driver runs in exactly one invocation, and a world-owning one runs alone"
 *     AssertionError: x-game-death ends or occupies the world it is measured on and this runner gives it no
 *     mount of its own: the next state driver arrives at a world it did not launch (world_not_owned_by_this_driver)
 *
 * The population is the ROSTER (`phases/drivers.mjs`), imported rather than copied, so a state driver added
 * tomorrow is covered without editing this file - and the two flags that decide the split are the roster's own.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { DRIVERS } from "../phases/drivers.mjs";
import { describeWorldInvocations, worldInvocations } from "./world-invocations.mjs";

const ROSTER = worldInvocations(DRIVERS);
const OWNERS = DRIVERS.filter((driver) => driver.ownWorld === true).map((driver) => driver.key);
const FIXTURE_DRIVERS = Object.freeze([
  { key: "a-surfaces" },
  { key: "w-launch", requiresGame: true },
  { key: "x-death", requiresGame: true, ownWorld: true },
  { key: "y-endgame", requiresGame: true, ownWorld: true },
]);
const FIXTURE = worldInvocations(FIXTURE_DRIVERS);
const FIXTURE_OWNERS = FIXTURE_DRIVERS.filter((driver) => driver.ownWorld === true).map((driver) => driver.key);

test("the invocations are the roster's own world-owning drivers, split from its flags", () => {
  assert.ok(
    FIXTURE_OWNERS.length > 0,
    "the synthetic roster is the population that keeps the world-split branch exercised",
  );
  assert.deepEqual(
    FIXTURE.invocations.map((invocation) => invocation.driver),
    FIXTURE_OWNERS,
    "the invocations are the roster's world-owning drivers, in roster order",
  );
  assert.deepEqual(FIXTURE.problems, [], `the synthetic split is refused: ${JSON.stringify(FIXTURE.problems)}`);
  assert.deepEqual(
    ROSTER.invocations.map((invocation) => invocation.driver),
    OWNERS,
    "the real roster's invocations are its own world-owning drivers, in roster order",
  );
  assert.deepEqual(ROSTER.problems, [], `the roster's own split is refused: ${JSON.stringify(ROSTER.problems)}`);
  assert.deepEqual(
    ROSTER.shared,
    DRIVERS.filter((driver) => driver.ownWorld !== true).map((driver) => driver.key),
    "every driver that does not own a world runs in the shared invocation",
  );
  assert.deepEqual(
    ROSTER.bringers,
    DRIVERS.filter((driver) => driver.requiresGame === true && driver.ownWorld !== true).map((driver) => driver.key),
    "the launch chain is the roster's own requiresGame drivers that do not own a world",
  );
});

test("every roster driver runs in exactly one invocation, and a world-owning one runs alone", () => {
  for (const [drivers, reading] of [
    [DRIVERS, ROSTER],
    [FIXTURE_DRIVERS, FIXTURE],
  ]) {
    const runs = new Map();
    const record = (key, where) => runs.set(key, [...(runs.get(key) ?? []), where]);
    for (const key of reading.shared) record(key, "shared");
    for (const invocation of reading.invocations) for (const key of invocation.drivers) record(key, invocation.driver);
    for (const driver of drivers) {
      const places = runs.get(driver.key) ?? [];
      assert.equal(
        places.length > 0,
        true,
        `${driver.key} (${driver.file ?? "synthetic"}) runs in no invocation at all`,
      );
      if (driver.ownWorld === true) {
        assert.deepEqual(
          places,
          [driver.key],
          `${driver.key} ends or occupies the world it is measured on and this runner gives it no mount of its own: the next state driver arrives at a world it did not launch (world_not_owned_by_this_driver)`,
        );
        continue;
      }
      /*
       * A driver that owns no world runs in the shared invocation, and a LAUNCH-CHAIN driver runs again in every
       * world invocation - that is what brings those worlds up. Any other second appearance is a driver paid for
       * twice with nothing to show for it.
       */
      assert.equal(places[0], "shared", `${driver.key} does not own a world and does not run in the shared invocation`);
      const repeats = places.slice(1);
      if (reading.bringers.includes(driver.key))
        assert.deepEqual(
          repeats,
          reading.invocations.map((invocation) => invocation.driver),
          `${driver.key} brings the world up for every world-owning driver, and its invocations are ${JSON.stringify(repeats)}`,
        );
      else
        assert.deepEqual(
          repeats,
          [],
          `${driver.key} does not own a world and is not a launch-chain driver, yet it runs again`,
        );
    }
  }
});

const assertWorldInvocationOrder = (reading, owners, label) => {
  for (const invocation of reading.invocations) {
    const inside = invocation.drivers.filter((key) => owners.includes(key));
    assert.deepEqual(
      inside,
      [invocation.driver],
      `${label}: ${invocation.driver}'s invocation carries more than one world-owning driver`,
    );
    assert.deepEqual(
      invocation.drivers.slice(0, -1),
      reading.bringers,
      `${label}: ${invocation.driver}'s invocation does not run the launch-chain driver(s) ${JSON.stringify(reading.bringers)} before it: a state driver alone on a fresh mount settles at attachment=none and measures nothing (2026-11-22, lane YZOWN)`,
    );
    assert.equal(
      invocation.drivers.at(-1),
      invocation.driver,
      `${label}: ${invocation.driver} is not the last driver of its own invocation`,
    );
  }
};

test("a world invocation runs the launch chain first and the world-owning driver last", () => {
  assert.ok(FIXTURE.invocations.length > 0, "the synthetic roster must exercise the world-invocation ordering");
  assert.ok(FIXTURE.bringers.length > 0, "the synthetic roster names a launch chain (`requiresGame`, not `ownWorld`)");
  assertWorldInvocationOrder(FIXTURE, FIXTURE_OWNERS, "synthetic");
  assertWorldInvocationOrder(ROSTER, OWNERS, "roster");
});

test("a world-owning driver with no launch chain is refused by name, never mounted and measured empty", () => {
  const reading = worldInvocations([
    { key: "w-launch", requiresGame: true },
    { key: "x-alone", requiresGame: true, ownWorld: true },
  ]);
  assert.deepEqual(reading.bringers, ["w-launch"]);
  assert.deepEqual(reading.problems, [], "a roster that HAS a launch chain refuses nothing");

  const refused = worldInvocations([{ key: "x-alone", requiresGame: true, ownWorld: true }]);
  assert.equal(refused.problems.length, 1, `expected one refusal, got ${JSON.stringify(refused.problems)}`);
  assert.equal(refused.problems[0].code, "world_owner_without_launch_chain");
  assert.match(refused.problems[0].detail, /x-alone/u, "the refusal must name the driver it is about");
});

test("the split is printed with its population and its cost before the mounts are paid for", () => {
  const fixtureLine = describeWorldInvocations(FIXTURE);
  for (const owner of FIXTURE_OWNERS)
    assert.match(fixtureLine, new RegExp(owner, "u"), `the printed split does not name ${owner}`);
  assert.match(
    fixtureLine,
    new RegExp(String(FIXTURE_OWNERS.length), "u"),
    "the printed split does not state how many mounts it costs",
  );
  const line = describeWorldInvocations(ROSTER);
  if (OWNERS.length === 0)
    assert.match(
      line,
      /no roster driver owns a world/u,
      "a roster with no world-owning driver says so instead of printing an empty sentence",
    );
  else {
    for (const owner of OWNERS) assert.match(line, new RegExp(owner, "u"), `the printed split does not name ${owner}`);
    assert.match(
      line,
      new RegExp(String(OWNERS.length), "u"),
      "the printed split does not state how many mounts it costs",
    );
  }
});
