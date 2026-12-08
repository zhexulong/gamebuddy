// red-proof: fixture  three real strings drive the injector itself - a reflowed anchor is still found, a vanished one throws -> `the anchor matched nothing`, and an ambiguous one throws -> `matched 2 times` instead of editing one site
// anchor is found, a vanished anchor throws naming the proof, and an ambiguous one throws instead of editing one site.
import assert from "node:assert/strict";
import test from "node:test";

import { anchorPattern, replaceAnchor } from "./source-injection.mjs";

test("a reindented, reflowed anchor is still found", () => {
  const reflowed = '  gameSettingsWindowModeHint: "A change takes effect the next time the world loads.",\n';
  const edited = replaceAnchor({
    text: reflowed,
    find: '    gameSettingsWindowModeHint: "A change takes effect the next time the world loads.",',
    replace: 'gameSettingsWindowModeHint: "A change lands within seconds.",',
    label: "copy-live",
  });
  assert.equal(edited.trim(), 'gameSettingsWindowModeHint: "A change lands within seconds.",');
});

test("an anchor spanning a line break matches the same code written on one line", () => {
  // Whitespace only: a trailing comma the one-line form drops is a PUNCTUATION change, which this helper deliberately
  // does not absorb - an anchor that ignores punctuation could land on a different call than the one it means.
  const oneLine = "const value = compute(a, b);\n";
  const edited = replaceAnchor({
    text: oneLine,
    find: "const value = compute(\n    a,\n    b\n);",
    replace: "const value = compute(a);",
    label: "call-shape",
  });
  assert.equal(edited.trim(), "const value = compute(a);");
});

test("an anchor that matched nothing throws, naming the proof", () => {
  assert.throws(
    () => replaceAnchor({ text: "const other = 1;\n", find: "const value = 2;", replace: "", label: "store-drop" }),
    /store-drop: the anchor matched nothing/u,
  );
});

test("an anchor that matched twice throws rather than editing one site", () => {
  assert.throws(
    () =>
      replaceAnchor({
        text: "const value = 1;\nconst value = 1;\n",
        find: "const value = 1;",
        replace: "const value = 2;",
        label: "two-sites",
      }),
    /two-sites: the anchor matched 2 times/u,
  );
});

test("the pattern is built from tokens, so a token containing a regex metacharacter is matched literally", () => {
  const pattern = anchorPattern("if (a === b) return;");
  assert.equal(pattern.test("if  (a === b)   return;"), true);
  assert.equal(pattern.test("if (a !== b) return;"), false);
});

test("a blank anchor is refused, because an empty pattern would match every position", () => {
  // `"".trim().split(/\s+/u)` is `[""]` - length 1 - so a length guard never fired and a blank anchor produced a pattern that
  // matches at every offset, editing whatever the first `replace` touched. The emptiness is about the string.
  for (const blank of ["", "   ", "\t\n "]) {
    assert.throws(
      () => anchorPattern(blank),
      /cannot be blank/u,
      `a blank anchor (${JSON.stringify(blank)}) must throw`,
    );
  }
  // The guard must not eat a real anchor: a single token still builds a usable pattern.
  assert.equal(anchorPattern("  const value  ").test("const   value"), true);
});
