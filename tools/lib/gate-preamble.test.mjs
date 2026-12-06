import assert from "node:assert/strict";
import test from "node:test";
import { blankCommentsAndStrings, stripComments, withoutComments } from "./gate-preamble.mjs";

test("withoutComments removes both whole-line and inline trailing comments while keeping newlines", () => {
  const src = [
    "// leading comment",
    "const x = 1; // trailing IsWalkableTile()",
    "/* block\n   comment */",
    'const url = "https://example.com/a/*b*/";',
  ].join("\n");
  const stripped = withoutComments(src);
  assert.equal(stripped.includes("leading"), false);
  assert.equal(stripped.includes("trailing"), false);
  assert.equal(stripped.includes("IsWalkableTile"), false);
  assert.equal(stripped.includes("block"), false);
  assert.ok(stripped.includes('"https://example.com/a/*b*/"'));
  assert.equal(stripped.split("\n").length, src.split("\n").length);
});

test("stripComments preserves template literals, regex literals with quotes, and strips comments inside ${...}", () => {
  const src = [
    'const re = /[^"]*/u; // trailing quote inside regex must not open string',
    "const tpl = `https://example.com/${foo /* inside */ + bar} // kept`; // outside",
  ].join("\n");
  const stripped = stripComments(src);
  assert.equal(stripped.includes("trailing quote"), false);
  assert.equal(stripped.includes("inside"), false);
  assert.equal(stripped.includes("outside"), false);
  assert.ok(stripped.includes("https://example.com/"));
  assert.ok(stripped.includes("// kept`"));
});

test("blankCommentsAndStrings preserves C# verbatim strings and interpolated expressions", () => {
  const src = 'var s = $@"path\\//keep {Foo()} /*comment*/"; // end';
  const blanked = blankCommentsAndStrings(src);
  assert.ok(blanked.includes("Foo()"));
  assert.equal(blanked.includes("keep"), false);
  assert.equal(blanked.includes("end"), false);
  assert.equal(blanked.length, src.length);
});
