import assert from "node:assert/strict";
import test from "node:test";

import { sessionEntries, toolResultPayload } from "./session-jsonl.mjs";

const messageOf = (text) => ({ content: [{ type: "text", text }] });

test("toolResultPayload keeps valid JSON whose strings and keys carry a reminder tag", () => {
  const payloads = [
    { accepted: true, planStatus: "compiled", note: "<system-reminder>quoted</system-reminder>" },
    { ok: true, message: "text before <system-reminder" },
    { "<system-reminder>": 1 },
    { nested: { log: ["a", "<system-reminder>in array</system-reminder>"] } },
  ];
  for (const payload of payloads) {
    const text = JSON.stringify(payload);
    assert.deepEqual(toolResultPayload(messageOf(text)), payload, text);
  }
});

test("toolResultPayload still parses a JSON object followed by a trailing reminder block", () => {
  assert.deepEqual(toolResultPayload(messageOf('{"accepted":true}\n\n<system-reminder>tail</system-reminder>')), {
    accepted: true,
  });
  assert.deepEqual(
    toolResultPayload(
      messageOf(
        `${JSON.stringify({ note: "<system-reminder>quoted</system-reminder>" })}\n\n<system-reminder>tail</system-reminder>`,
      ),
    ),
    { note: "<system-reminder>quoted</system-reminder>" },
  );
});

test("toolResultPayload refuses non-object or malformed JSON and a leading reminder", () => {
  assert.equal(toolResultPayload(messageOf("")), null);
  assert.equal(toolResultPayload(messageOf("<system-reminder>only</system-reminder>")), null);
  assert.equal(toolResultPayload(messageOf("[]")), null);
  assert.equal(toolResultPayload(messageOf('{"broken":')), null);
  assert.equal(toolResultPayload(messageOf('{"ok":true} trailing')), null);
});

test("sessionEntries skips blank and half-written lines without repairing them", () => {
  const entries = sessionEntries('{"a":1}\n\n{"b":2\n{"c":3}\n');
  assert.deepEqual(entries, [{ a: 1 }, { c: 3 }]);
});
