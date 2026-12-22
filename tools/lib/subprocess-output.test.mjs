import assert from "node:assert/strict";
import test from "node:test";

import { cleanOutputLines } from "./subprocess-output.mjs";

test("cursor and erase CSI escapes are stripped, not only SGR colour", () => {
  const raw = "\u001b[1A\u001b[2KMEASURE one\n\u001b[1A\u001b[2K  MEASURE two  \n";
  assert.deepEqual(cleanOutputLines(raw), ["MEASURE one", "MEASURE two", ""]);
});

test("colour SGR sequences are stripped from each line", () => {
  const raw = "\u001b[32mok\u001b[0m\n\u001b[1;31mfailed\u001b[0m";
  assert.deepEqual(cleanOutputLines(raw), ["ok", "failed"]);
});

test("CRLF, bare CR and LF are each one boundary, and CRLF never yields an empty line between", () => {
  assert.deepEqual(cleanOutputLines("a\r\nb\rc\nd"), ["a", "b", "c", "d"]);
  assert.deepEqual(cleanOutputLines("first\r\nsecond"), ["first", "second"]);
});

test("each line is trimmed and a missing or empty capture is one empty line, not a throw", () => {
  assert.deepEqual(cleanOutputLines("  one \t\n\t two  "), ["one", "two"]);
  assert.deepEqual(cleanOutputLines(""), [""]);
  assert.deepEqual(cleanOutputLines(undefined), [""]);
  assert.deepEqual(cleanOutputLines(null), [""]);
});
