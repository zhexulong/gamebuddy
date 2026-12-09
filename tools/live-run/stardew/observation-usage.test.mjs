import assert from "node:assert/strict";
import test from "node:test";

import { readObservationUsage } from "./observation-usage.mjs";

const asObject = (value) => (typeof value === "string" ? JSON.parse(value) : value);
const call = (argumentsJson) =>
  JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", name: "stardew_observe", id: "call_1", arguments: asObject(argumentsJson) }],
    },
  });

test("a bare observe is an observe, not a rectangle question", () => {
  const usage = readObservationUsage([call({})].join("\n"));
  assert.equal(usage.state, "measured");
  assert.equal(usage.observeCalls, 1);
  assert.equal(usage.selectCalls, 0);
  assert.equal(usage.selectTiles, 0);
});

test("a rectangle select is counted with the tiles it named", () => {
  const usage = readObservationUsage(
    [call({ select: [{ x: { from: 42, to: 61 }, y: { from: 17, to: 19 }, kinds: ["soilTiles"] }], limit: 24 })].join(
      "\n",
    ),
  );
  assert.equal(usage.selectCalls, 1);
  assert.equal(usage.selectTiles, 60);
});

test("a stride is counted, and a kind-only entry names no tiles", () => {
  const usage = readObservationUsage(
    [call({ select: [{ x: { from: 60, to: 64, step: 2 }, y: { from: 10, to: 10 } }, { kinds: ["chests"] }] })].join(
      "\n",
    ),
  );
  assert.equal(usage.selectCalls, 1);
  assert.equal(usage.selectTiles, 3, "x 60,62,64 at y 10 is three tiles, and the kind filter adds none");
});

test("the tool result is not counted as a second call", () => {
  const result = JSON.stringify({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "stardew_observe",
      content: [{ type: "text", text: "选中（revision 1）：命名 60 格。" }],
    },
  });
  const usage = readObservationUsage(
    [call({ select: [{ x: { from: 1, to: 2 }, y: { from: 1, to: 2 } }] }), result].join("\n"),
  );
  assert.equal(usage.observeCalls, 1);
  assert.equal(usage.selectCalls, 1);
});

test("no session file is named, not zero", () => {
  assert.deepEqual(readObservationUsage(""), { state: "not_measured", reason: "session_file_absent" });
});
test("a rectangle with a kind filter is an ANSWER, not an unclassified call", () => {
  // MEASURED 2026-12-04 (\`multiplayer-loop-dd3a784b\`): 15 of that run's 21 rectangle calls carried \`kinds\` while she
  // looked for a machine, and every one was counted \`unclassified\` - a reading that said the question was not understood
  // about a call the tool answered with rows.
  const answer = JSON.stringify({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "stardew_observe",
      content: [{ type: "text", text: "选中（revision 1）：熔炉 2 行。" }],
      details: { selection: { rowType: "object", rows: [{}, {}] } },
    },
  });
  const usage = readObservationUsage(
    [call({ select: [{ x: { from: 1, to: 4 }, y: { from: 8, to: 12 }, kinds: ["worldObjectTargets"] }] }), answer].join(
      "\n",
    ),
  );
  assert.equal(usage.rectangleResults.unclassified, 0, "a call the tool answered is not an unclassified call");
  assert.equal(usage.rectangleResults.selectionAnswer, 1);
  assert.equal(usage.rectangleRowTypes.object, 1, "the row type is the fact a reader needs, and it is recorded");
  // A tile selection keeps its own name.
  assert.equal(usage.rectangleResults.tileAnswer, 0);
});
