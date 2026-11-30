import assert from "node:assert/strict";
import test from "node:test";

import { describeWorkRange } from "./game-work-range.js";

const rect = { x: { from: 42, to: 44 }, y: { from: 17, to: 18 } };
const allRead = (["42", "43", "44"] as const).flatMap((x) => ["17", "18"].map((y) => `${x},${y}`));

test("the marks come from her receipts, the published soil and what stands on the tile", () => {
  const described = describeWorkRange({
    rect,
    worked: ["42,17"],
    soil: [
      { x: 43, y: 17, hoeDirt: false, blockX: 40, blockY: 17, blockW: 3, blockH: 2 },
      { x: 44, y: 18, hoeDirt: true },
      { x: 42, y: 18, hoeDirt: false },
    ],
    blockers: [{ x: 44, y: 17, occupant: "tree" }],
    read: allRead,
  });
  assert.equal(described.tiles, 6);
  assert.equal(described.worked, 1, "worked comes from the receipts, not from the snapshot");
  assert.equal(described.alreadyTilled, 1, "hoeDirt and not worked by these receipts is already tilled");
  assert.deepEqual(described.blocked, [{ x: 44, y: 17, occupant: "tree" }]);
  assert.equal(described.notSoil, 1, "42,17 is read, not soil, nothing on it: not diggable here");
  assert.deepEqual(described.todo, [
    { x: 43, y: 17 },
    { x: 42, y: 18 },
  ]);
  assert.deepEqual(described.shape, ["#.B", ".xT"]);
});

test("a tile the observation never covered is unread, not empty", () => {
  // paired-verify-50's shape: the same rectangle answered 60 tiles, 59 unread outside the publication window.
  const described = describeWorkRange({ rect, read: ["42,17"], soil: [{ x: 42, y: 17, hoeDirt: false }] });
  assert.equal(described.unread, 5);
  assert.equal(described.notSoil, 0, "nothing unread is counted as not soil");
  assert.match(described.population, /unread 5/u);
});

test("the strips the range touches are named, largest landmark first", () => {
  const described = describeWorkRange({
    rect,
    read: allRead,
    soil: [
      // the strip she wants: 3 wide, 2 rows here, one tillable tile each row blocked in the world
      { x: 42, y: 17, hoeDirt: false, blockX: 42, blockY: 17, blockW: 3, blockH: 2 },
      { x: 43, y: 17, hoeDirt: true, blockX: 42, blockY: 17, blockW: 3, blockH: 2 },
      { x: 42, y: 18, hoeDirt: false, blockX: 42, blockY: 17, blockW: 3, blockH: 2 },
      // a wider, shorter neighbour that is not the strip
      { x: 44, y: 18, hoeDirt: false, blockX: 44, blockY: 18, blockW: 5, blockH: 1 },
    ],
  });
  assert.deepEqual(described.blocks, [
    { blockX: 42, blockY: 17, blockW: 3, blockH: 2, tillable: 3 },
    { blockX: 44, blockY: 18, blockW: 5, blockH: 1, tillable: 1 },
  ]);
});

test("the names are bounded while the counts stay whole", () => {
  const described = describeWorkRange({
    rect,
    read: allRead,
    soil: allRead.map((key) => {
      const [x, y] = key.split(",").map(Number) as [number, number];
      return { x, y, hoeDirt: false };
    }),
    limit: 2,
  });
  assert.equal(described.todo.length, 2, "two tiles are named");
  assert.equal(described.todoOmitted, 4, "the other four are counted, not named");
});

test("the rectangle is normalized, so a caller that wrote it backwards gets the same answer", () => {
  const forwards = describeWorkRange({ rect });
  const backwards = describeWorkRange({ rect: { x: { from: 44, to: 42 }, y: { from: 18, to: 17 } } });
  assert.deepEqual(backwards.shape, forwards.shape);
  assert.deepEqual(backwards.rect, forwards.rect);
});

test("work outside the declared range is not this range's work", () => {
  const described = describeWorkRange({ rect: { x: { from: 5, to: 5 }, y: { from: 5, to: 5 } }, worked: ["9,9"] });
  assert.equal(described.tiles, 1);
  assert.equal(described.worked, 0);
  assert.deepEqual(described.shape, ["?"], "a one-tile range nothing covered is unread, not empty");
});
