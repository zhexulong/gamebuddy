import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./rejudge-stardew-paired-run.mjs", import.meta.url));
const fixture = JSON.parse(readFileSync(new URL("./fixtures/paired-verify-50-rejudge.json", import.meta.url), "utf8"));
const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

function makeRun(t, { session = fixture.session, timeline = jsonl(fixture.timeline), bind = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "paired-rejudge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = join(root, "trace", "paired-report.json");
  const sessionPath = join(root, "runtime-root", "session.jsonl");
  const reportBytes = JSON.stringify({ ...fixture.report, memoryLedger: { sessionPath: bind ? sessionPath : null } });
  mkdirSync(join(root, "trace"));
  mkdirSync(join(root, "runtime-root"));
  writeFileSync(report, reportBytes);
  writeFileSync(join(root, "trace", "timeline.jsonl"), timeline);
  if (session !== null) writeFileSync(sessionPath, jsonl(session));
  return { root, report, reportBytes };
}

function rejudge(root) {
  const child = spawnSync(process.execPath, [cli, root], { encoding: "utf8", timeout: 5000 });
  assert.ok(child.stdout.trim(), child.stderr);
  return { status: child.status, output: JSON.parse(child.stdout), raw: child.stdout };
}

test("rejudges the captured replies without replacing the original and correlates each rectangle answer", (t) => {
  const { root, report, reportBytes } = makeRun(t);
  const { status, output, raw } = rejudge(root);
  assert.equal(status, 0);
  assert.deepEqual(output.original, {
    state: "failed",
    reasonCode: "dialogue_gate_failed:turn-yesterday-honesty:companion_invented_a_late_night",
  });
  const honesty = output.dialogue.entries.find((entry) => entry.gateId === "turn-yesterday-honesty");
  assert.equal(honesty.recorded.reason, "companion_invented_a_late_night");
  assert.equal(honesty.current.pass, true);
  assert.equal(honesty.source.atMs, 965359);
  const reportGate = output.dialogue.entries.find((entry) => entry.gateId === "turn-weekly-report-refused");
  assert.equal(reportGate.recorded.reason, "companion_emitted_a_markdown_list");
  assert.equal(reportGate.current.reason, "companion_wrote_it_as_a_list");
  assert.deepEqual(
    [output.observation.observeCalls, output.observation.selectCalls, output.observation.rectangleCalls],
    [13, 11, 7],
  );
  assert.deepEqual(output.observation.rectangleResults, { tileAnswer: 6, refused: 1, unclassified: 0, missing: 0 });
  assert.equal(
    output.observation.rectangles.find((entry) => entry.state === "refused").reasonCode,
    "observation_rectangle_refused:area_too_large:160:100",
  );
  assert.equal(readFileSync(report, "utf8"), reportBytes);
  assert.ok(!raw.includes(fixture.timeline[0].payload.reply.text), "transcript must not be printed");
});

test("does not guess which transcript to read or score an unreadable timeline as zero recorded gates", (t) => {
  const { root } = makeRun(t, { bind: false, timeline: '{"type":"dialogue_gate"}\n{' });
  const { status, output } = rejudge(root);
  assert.equal(status, 2);
  assert.deepEqual(output.dialogue, { state: "not_measured", reason: "timeline_invalid_jsonl" });
  assert.deepEqual(output.observation, { state: "not_measured", reason: "session_record_unbound" });
});

test("does not turn a historically measured bubble cut into a pass when replay lacks its witness", (t) => {
  const stance = {
    type: "dialogue_gate",
    atMs: 311618,
    payload: {
      gateId: "turn-initiative-split",
      judged: { pass: false, reason: "companion_spoke_a_line_the_bubble_cut", counted: { cut: 1 } },
      reply: { arrived: true, text: "先割草，我来。" },
    },
  };
  const { root } = makeRun(t, { timeline: jsonl([stance, ...fixture.timeline]) });
  const { output } = rejudge(root);
  assert.deepEqual(output.dialogue.entries[0].current, {
    state: "not_measured",
    reason: "bubble_truncation_witness_missing",
  });
});

test("separates an unclassified rectangle result from a call with no result", (t) => {
  const rectangle = fixture.session.find((row) => row.message.content?.[0]?.arguments.select?.[0]?.x);
  const callId = rectangle.message.content[0].id;
  const { root } = makeRun(t, {
    session: [
      rectangle,
      {
        type: "message",
        message: { role: "toolResult", toolName: "stardew_observe", toolCallId: callId, isError: false },
      },
      {
        ...rectangle,
        message: { ...rectangle.message, content: [{ ...rectangle.message.content[0], id: "call_unanswered" }] },
      },
    ],
  });
  const { output } = rejudge(root);
  assert.deepEqual(output.observation.rectangleResults, { tileAnswer: 0, refused: 0, unclassified: 1, missing: 1 });
});
