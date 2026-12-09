import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appendHostPlayerScriptIfAlive,
  HOST_PLAYER_SCRIPT_SCHEMA,
  hostPlayerScriptStoppedReply,
  preparePairedHostPlayerChannel,
} from "./stardew-host-player-script.mjs";

test("preparePairedHostPlayerChannel creates missing trace dirs and seeds empty v2 script and clean records jsonl", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-host-script-prep-"));
  const nestedDir = join(dir, "fresh-run", "trace");
  const hostPlayerScript = join(nestedDir, "host-player-script.json");
  const hostPlayerScriptRecords = join(nestedDir, "host-player-script-records.jsonl");
  try {
    preparePairedHostPlayerChannel({ hostPlayerScript, hostPlayerScriptRecords });
    const doc = JSON.parse(readFileSync(hostPlayerScript, "utf8"));
    assert.deepEqual(doc, { schema: HOST_PLAYER_SCRIPT_SCHEMA, sealed: false, steps: [] });
    assert.equal(readFileSync(hostPlayerScriptRecords, "utf8"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hostPlayerScriptStoppedReply & appendHostPlayerScriptIfAlive fail fast on channel rejection", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-script-stop-"));
  const scriptPath = join(dir, "host-player-script.json");
  const recordsPath = join(dir, "host-player-script-records.jsonl");
  try {
    preparePairedHostPlayerChannel({ hostPlayerScript: scriptPath, hostPlayerScriptRecords: recordsPath });
    writeFileSync(
      recordsPath,
      `${JSON.stringify({ action: "script", state: "rejected", reasonCode: "script_absent", detail: "path=missing" })}\n`,
      "utf8",
    );

    const armed = appendHostPlayerScriptIfAlive(scriptPath, recordsPath, [{ stepId: "s1", action: "say", text: "hi" }]);
    assert.deepEqual(armed, { ok: false, reason: "host_player_script_stopped:script_absent", seqs: [] });

    assert.deepEqual(hostPlayerScriptStoppedReply({ speak: { ok: true }, recordsPath }), {
      arrived: false,
      text: null,
      reasonCode: "host_player_script_stopped:script_absent",
    });

    writeFileSync(
      recordsPath,
      `${JSON.stringify({ action: "placement", state: "placed", reasonCode: "ok" })}\n`,
      "utf8",
    );
    assert.equal(hostPlayerScriptStoppedReply({ speak: { ok: true }, recordsPath }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
