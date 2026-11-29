import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { gameLocalesForSave, localeMismatchesForRun, smapiLogPaths } from "./game-locale-attribution.mjs";

const SAVE = "GameBuddyFixturePaired_447088730";

/** One client's SMAPI log, as the engine writes it for that process. */
function log(directory, name, lines) {
  const path = join(directory, name);
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
  return path;
}

const MAIN_ENGLISH = [
  "[19:41:48 TRACE SMAPI] Context: loaded save 'GameBuddyFixturePaired_447088730', starting spring 1 Y1, locale set to . Main player with 1 player online.",
];
const FARMHAND_CHINESE = [
  "[19:41:58 TRACE SMAPI] Context: locale set to zh (zh-CN).",
  "[19:42:01 TRACE SMAPI] Context: loaded save '_447088730', starting spring 5 Y1, locale set to zh-CN. Farmhand with 2 players online.",
];

test("each client's own save line answers which language it ran in", () => {
  const directory = mkdtempSync(join(tmpdir(), "game-locale-"));
  try {
    const paths = [
      log(directory, "SMAPI-latest.txt", MAIN_ENGLISH),
      log(directory, "SMAPI-latest.player-2.txt", FARMHAND_CHINESE),
    ];
    const clients = gameLocalesForSave(paths, SAVE);
    assert.deepEqual(
      clients.map((client) => [client.log, client.locale]),
      [
        ["SMAPI-latest.txt", "en-US"],
        ["SMAPI-latest.player-2.txt", "zh-CN"],
      ],
      "the host client answers en-US (its locale is empty) and the farmhand answers zh-CN",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the client that drifted is named, and the one that agrees is not", () => {
  const directory = mkdtempSync(join(tmpdir(), "game-locale-"));
  try {
    const paths = [
      log(directory, "SMAPI-latest.txt", MAIN_ENGLISH),
      log(directory, "SMAPI-latest.player-2.txt", FARMHAND_CHINESE),
    ];
    const findings = localeMismatchesForRun({ paths, saveName: SAVE, expected: "zh-CN" });
    assert.deepEqual(
      findings.map((finding) => finding.log),
      ["SMAPI-latest.txt"],
      "one client ran in another locale, and it is the host's own log",
    );
    assert.equal(findings[0].code, "paired_client_ran_in_another_locale:SMAPI-latest.txt:expected zh-CN, saw en-US");
    assert.match(findings[0].line, /locale set to \./u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("another run's log is not attributed to this one", () => {
  const directory = mkdtempSync(join(tmpdir(), "game-locale-"));
  try {
    const paths = [
      log(directory, "SMAPI-latest.txt", [
        "[18:00:00 TRACE SMAPI] Context: loaded save 'GameBuddyFixtureOther_111', starting spring 1 Y1, locale set to . Single-player.",
      ]),
      log(directory, "SMAPI-latest.player-2.txt", [
        "[19:00:00 TRACE SMAPI] Context: loaded save '_999999999', starting spring 5 Y1, locale set to zh-CN. Farmhand with 2 players online.",
      ]),
    ];
    assert.deepEqual(gameLocalesForSave(paths, SAVE), [], "no log carries this run's save name");
    assert.deepEqual(localeMismatchesForRun({ paths, saveName: SAVE, expected: "zh-CN" }), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a run configured for no locale has nothing to compare, and a missing directory is not a crash", () => {
  assert.deepEqual(localeMismatchesForRun({ paths: [], saveName: SAVE, expected: "" }), []);
  assert.deepEqual(smapiLogPaths(join(tmpdir(), "no-such-appdata-9381")), []);
});
