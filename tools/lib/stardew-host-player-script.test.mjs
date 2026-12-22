import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appendHostPlayerScript,
  appendHostPlayerScriptIfAlive,
  awaitHostPlayerRecords,
  HOST_PLAYER_SCRIPT_SCHEMA,
  hostPlayerScriptStoppedReply,
  normalizeHostRecord,
  preparePairedHostPlayerChannel,
  readHostPlayerRecords,
  sealHostPlayerScript,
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

test("appended steps continue the document's sequence, and a sealed script refuses further steps", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-host-script-append-"));
  const scriptPath = join(dir, "host-player-script.json");
  const recordsPath = join(dir, "host-player-script-records.jsonl");
  try {
    preparePairedHostPlayerChannel({ hostPlayerScript: scriptPath, hostPlayerScriptRecords: recordsPath });
    assert.deepEqual(appendHostPlayerScript(scriptPath, [{ stepId: "s1", action: "walk" }]), {
      ok: true,
      reason: null,
      seqs: [1],
    });
    assert.deepEqual(appendHostPlayerScriptIfAlive(scriptPath, recordsPath, [{ stepId: "s2", action: "say" }]), {
      ok: true,
      reason: null,
      seqs: [2],
    });
    const document = JSON.parse(readFileSync(scriptPath, "utf8"));
    assert.deepEqual(
      document.steps.map((step) => [step.stepId, step.seq]),
      [
        ["s1", 1],
        ["s2", 2],
      ],
    );
    assert.equal(document.sealed, false);

    assert.deepEqual(sealHostPlayerScript(scriptPath), { ok: true, reason: null, seqs: [] });
    const refused = appendHostPlayerScript(scriptPath, [{ stepId: "s3", action: "say" }]);
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "host_player_script_sealed");
    assert.deepEqual(refused.seqs, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable or mismatched script document is refused by name instead of overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-host-script-invalid-"));
  const scriptPath = join(dir, "host-player-script.json");
  try {
    writeFileSync(scriptPath, "{not json", "utf8");
    assert.equal(appendHostPlayerScript(scriptPath, []).reason, "host_player_script_unreadable");
    writeFileSync(scriptPath, JSON.stringify({ schema: "another-schema", sealed: false, steps: [] }), "utf8");
    assert.equal(appendHostPlayerScript(scriptPath, []).reason, "host_player_script_schema_mismatch");
    writeFileSync(scriptPath, JSON.stringify({ schema: HOST_PLAYER_SCRIPT_SCHEMA, sealed: false, steps: {} }), "utf8");
    assert.equal(appendHostPlayerScript(scriptPath, []).reason, "host_player_script_steps_missing");
    assert.equal(appendHostPlayerScript("", []).reason, "host_player_script_not_configured");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("awaitHostPlayerRecords ends at once on a channel refusal and reports its own timed-out records", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-host-script-await-"));
  const recordsPath = join(dir, "host-player-script-records.jsonl");
  try {
    const refusal = { action: "script", state: "rejected", reasonCode: "script_absent" };
    writeFileSync(recordsPath, `${JSON.stringify(refusal)}\n`, "utf8");
    const stopped = await awaitHostPlayerRecords({ path: recordsPath, seqs: [7], timeoutMs: 5_000, pollMs: 0 });
    assert.equal(stopped.timedOut, false, "a refusal settles the wait without spending its budget");
    assert.deepEqual(
      stopped.records.map((record) => [record.action, record.state, record.reasonCode]),
      [["script", "rejected", "script_absent"]],
    );

    writeFileSync(
      recordsPath,
      `${JSON.stringify({ seq: 1, stepId: "walk", action: "walk_to_tile", state: "succeeded" })}\n`,
      "utf8",
    );
    const timedOut = await awaitHostPlayerRecords({ path: recordsPath, seqs: [1, 2], timeoutMs: 1, pollMs: 0 });
    assert.equal(timedOut.timedOut, true);
    assert.deepEqual(
      timedOut.records.map((record) => record.seq),
      [1],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable record line is kept and named, and normalizeHostRecord drops invalid coordinates", () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-host-script-records-"));
  const recordsPath = join(dir, "host-player-script-records.jsonl");
  try {
    writeFileSync(recordsPath, "not-json\n\n", "utf8");
    const records = readHostPlayerRecords(recordsPath);
    assert.deepEqual(
      records.map((record) => [record.state, record.reasonCode]),
      [["unreadable", "host_player_record_unreadable"]],
      "an unparsable line is kept as one unreadable record, not silently dropped",
    );

    const normalized = normalizeHostRecord({ seq: 1.5, x: 2.5, y: 3, action: "walk_to_tile" });
    assert.equal(normalized.seq, null, "a non-safe-integer sequence is not matched by position");
    assert.equal(normalized.targetTile, null, "a fractional coordinate is not a tile");
    assert.equal(normalizeHostRecord(null).action, "unknown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
