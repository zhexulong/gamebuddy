import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bound, numberOrNull } from "./live-action-completion-contract.mjs";
import { describeSaveAt } from "../live-action.mjs";

function hasLoneSurrogate(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      const prev = text.charCodeAt(index - 1);
      if (!(prev >= 0xd800 && prev <= 0xdbff)) return true;
    }
  }
  return false;
}

test("numberOrNull accepts only finite integers or strict integer strings", () => {
  for (const value of [
    null,
    undefined,
    "",
    "   ",
    true,
    false,
    [],
    [5],
    {},
    { toString: () => "7" },
    "1.0",
    "1e3",
    "0x10",
    "NaN",
    "Infinity",
    1.5,
    NaN,
    Infinity,
    -Infinity,
  ]) {
    assert.equal(numberOrNull(value), null, `${JSON.stringify(value)} must read as absent, not a number`);
  }
  assert.equal(numberOrNull(0), 0);
  assert.equal(numberOrNull(7), 7);
  assert.equal(numberOrNull("7"), 7);
  assert.equal(numberOrNull(" 7 "), 7);
  assert.equal(numberOrNull("-3"), -3);
  assert.equal(numberOrNull("007"), 7);
});

test("describeSaveAt keeps absent XML calendar tags as null instead of coercing them to zero", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "describe-save-at-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const saveName = "SaveGameInfo";
  writeFileSync(
    join(directory, saveName),
    "<SaveGame><currentSeason>spring</currentSeason><dayOfMonth>3</dayOfMonth></SaveGame>",
    "utf8",
  );
  const absent = describeSaveAt({ directory, saveName });
  assert.equal(absent.present, true);
  assert.deepEqual(absent.calendar, { season: "spring", year: null, dayOfMonth: 3, daysPlayed: null });

  writeFileSync(
    join(directory, saveName),
    "<SaveGame><currentSeason>spring</currentSeason><year>2</year><dayOfMonth>3</dayOfMonth><string>daysPlayed</string></key><value><unsignedInt>14</unsignedInt></value></SaveGame>",
    "utf8",
  );
  const whole = describeSaveAt({ directory, saveName });
  assert.deepEqual(whole.calendar, { season: "spring", year: 2, dayOfMonth: 3, daysPlayed: 14 });
});

test("bound never splits a UTF-16 surrogate pair", () => {
  const splitBoundary = `${"b".repeat(511)}😀tail`;
  const bounded = bound(splitBoundary, 512);
  assert.equal(bounded, `${"b".repeat(511)}…`);
  assert.equal(hasLoneSurrogate(bounded), false);

  const afterPair = `${"b".repeat(510)}😀tail`;
  assert.equal(hasLoneSurrogate(bound(afterPair, 512)), false);
  assert.equal(bound("short", 10), "short");
  assert.equal(bound(null, 10), null);
  assert.equal(bound("abcdef", 3), "abc…");
});
