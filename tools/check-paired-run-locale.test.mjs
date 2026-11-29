// red-proof: fixture  `paired-verify-26`/`-27`'s two client logs beside a run root naming slot `_447088730` ->
//   `paired_client_ran_in_another_locale:SMAPI-latest.txt:expected zh-CN, saw en-US`, exit 1
// red-proof: fixture  the same tree with both clients in `zh-CN` has no finding, and a run whose manifest carries no
//   `observedSaveSlot` (or whose log directory holds nothing) is `not_measured` exit 2 rather than a pass
// The gate that turns "this run's client spoke another language" into a red reading, and its falsifiers.
//
// Every fixture here is a run directory tree plus the SMAPI logs its two clients wrote, because the property is about what
// those files say AFTER the run: `paired-verify-26`/`-27` loaded the save in English beside a Chinese farmhand and nothing
// said so. No game, no `%APPDATA%` of this machine.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const GATE = join(import.meta.dirname, "check-paired-run-locale.mjs");
const SAVE = "GameBuddyFixturePaired_447088730";
const SLOT = "_447088730";

const MAIN_ENGLISH = [
  `[19:41:48 TRACE SMAPI] Context: loaded save '${SAVE}', starting spring 1 Y1, locale set to . Main player with 1 player online.`,
];
const FARMHAND_CHINESE = [
  "[19:41:58 TRACE SMAPI] Context: locale set to zh (zh-CN).",
  `[19:42:01 TRACE SMAPI] Context: loaded save '${SLOT}', starting spring 5 Y1, locale set to zh-CN. Farmhand with 2 players online.`,
];

function area() {
  const root = mkdtempSync(join(tmpdir(), "paired-locale-gate-"));
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** The run root the launcher writes, holding the farmhand manifest that names the save slot this run loaded. */
function runRoot(parent, observedSaveSlot = SLOT) {
  const directory = join(parent, "paired-verify-27");
  mkdirSync(join(directory, "session"), { recursive: true });
  const manifest = observedSaveSlot === null ? { schema: "stardew-farmhand-manifest/v1" } : { observedSaveSlot };
  writeFileSync(join(directory, "session", "stardew-farmhand-manifest.json"), `${JSON.stringify(manifest)}\n`);
  return directory;
}

/** The machine-global `%APPDATA%` root, holding the engine's `StardewValley/ErrorLogs` one SMAPI log per client. */
function logs(parent, clients) {
  const directory = join(parent, "StardewValley", "ErrorLogs");
  mkdirSync(directory, { recursive: true });
  for (const [name, lines] of clients) writeFileSync(join(directory, name), `${lines.join("\n")}\n`, "utf8");
  return parent;
}

function run(root, smapiDirectory) {
  const result = spawnSync(process.execPath, [GATE, "--run-root", root, "--smapi-dir", smapiDirectory], {
    encoding: "utf8",
  });
  const reading = JSON.parse(result.stdout.trim().split(/\r?\n/u).pop() ?? "{}");
  return { status: result.status, reading };
}

test("a client that applied another locale is named, and the run is red", () => {
  const fixture = area();
  try {
    const root = runRoot(fixture.root);
    const smapi = logs(fixture.root, [
      ["SMAPI-latest.txt", MAIN_ENGLISH],
      ["SMAPI-latest.player-2.txt", FARMHAND_CHINESE],
    ]);
    const { status, reading } = run(root, smapi);
    assert.equal(status, 1, "a client in the wrong locale is a red reading, not a note");
    assert.equal(reading.status, "failed");
    assert.equal(reading.examined, 2);
    assert.equal(reading.saveSlot, SLOT);
    assert.deepEqual(
      reading.findings.map((finding) => finding.code),
      ["paired_client_ran_in_another_locale:SMAPI-latest.txt:expected zh-CN, saw en-US"],
      "the host client is the one that drifted, and its own log line is quoted",
    );
  } finally {
    fixture.remove();
  }
});

test("both clients in the run's locale pass, and the sibling that drifted is the only difference", () => {
  const fixture = area();
  try {
    const root = runRoot(fixture.root);
    const agreeing = logs(fixture.root, [
      ["SMAPI-latest.txt", MAIN_ENGLISH],
      ["SMAPI-latest.player-2.txt", FARMHAND_CHINESE],
    ]);
    assert.equal(run(root, agreeing).status, 1, "the fixture's control is the same tree with the host in English");

    writeFileSync(
      join(agreeing, "StardewValley", "ErrorLogs", "SMAPI-latest.txt"),
      `${FARMHAND_CHINESE.join("\n")}\n`,
      "utf8",
    );
    const { status, reading } = run(root, agreeing);
    assert.equal(status, 0);
    assert.equal(reading.status, "passed");
    assert.deepEqual(reading.findings, []);
  } finally {
    fixture.remove();
  }
});

test("nothing to compare is not a pass", () => {
  const fixture = area();
  try {
    const emptyLogs = logs(fixture.root, []);
    const { status, reading } = run(runRoot(fixture.root), emptyLogs);
    assert.equal(reading.status, "not_measured");
    assert.equal(status, 2, "a run with no attributed log examined nothing, and zero examined is not green");

    const noSlot = runRoot(fixture.root, null);
    const blocked = run(noSlot, logs(fixture.root, [["SMAPI-latest.txt", MAIN_ENGLISH]]));
    assert.equal(blocked.reading.status, "not_measured");
    assert.match(blocked.reading.detail, /no observedSaveSlot/u);
    assert.equal(blocked.status, 2);
  } finally {
    fixture.remove();
  }
});

test("another run's log is not attributed to this one", () => {
  const fixture = area();
  try {
    const root = runRoot(fixture.root);
    const smapi = logs(fixture.root, [
      ["SMAPI-latest.txt", MAIN_ENGLISH],
      [
        "SMAPI-latest.player-2.txt",
        [
          "[19:42:01 TRACE SMAPI] Context: loaded save 'OtherFarm_991', starting spring 5 Y1, locale set to en-US. Farmhand with 2 players online.",
        ],
      ],
    ]);
    const { status, reading } = run(root, smapi);
    assert.equal(reading.examined, 2, "both logs were read");
    assert.deepEqual(
      reading.findings.map((finding) => finding.log),
      ["SMAPI-latest.txt"],
      "the English log that loaded another save says nothing about this run's locale",
    );
    assert.equal(status, 1);
  } finally {
    fixture.remove();
  }
});
