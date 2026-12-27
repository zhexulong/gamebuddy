// source-invariant: blocks recurring visual-seam defects caught across Benchmarker v10/v11
// source-expiry: 2027-06-30 — replace CSS text checks with real-window computed-style checks once OS resize runner lands
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const SRC = join(import.meta.dirname, "..", "src");

function polishCssFiles() {
  return readdirSync(SRC)
    .filter((name) => name.startsWith("ui-") && name.endsWith(".css"))
    .sort()
    .map((name) => ({ name, content: readFileSync(join(SRC, name), "utf8") }));
}

test("visual-seam.1: rounded chat cards do not use inset edge stripes that cut border-radius", () => {
  const files = polishCssFiles();
  assert.ok(files.length >= 1, "expected at least one ui-*.css stylesheet");
  const hits = [];
  for (const file of files) {
    const matches = file.content.matchAll(/box-shadow\s*:\s*inset\s+\d+px\s+0\s+0\s+0/gu);
    for (const match of matches) {
      hits.push(`${file.name}: ${match[0]}`);
    }
  }
  assert.deepEqual(
    hits,
    [],
    "use a rounded ::before accent pill inset from top/bottom corners instead of box-shadow: inset Npx 0 0 0",
  );
});

test("visual-seam.2: opening picker highlights the whole card rather than only the inner text region", () => {
  const v10 = readFileSync(join(SRC, "ui-polish-v10.css"), "utf8");
  assert.match(v10, /\.opening-option-card:hover\s*\{[^}]*background-color\s*:/su);
  assert.match(v10, /\.opening-option:hover\s*\{[^}]*background-color\s*:\s*transparent/su);
});

test("visual-seam.3: message overflow menu only wraps 2+ actions (never a single-item popover)", () => {
  const bubble = readFileSync(join(SRC, "components", "MessageBubble.tsx"), "utf8");
  assert.match(bubble, /moreItems\.length\s*===\s*1/, "single offered action must render inline in the strip");
  assert.match(bubble, /moreItems\.length\s*>=\s*2/, "overflow menu must only open when 2+ actions exist");
});

test("visual-seam.4: Characters roster row flattens inner avatar and current-badge borders", () => {
  const v10 = readFileSync(join(SRC, "ui-polish-v10.css"), "utf8");
  assert.match(
    v10,
    /\.characters-workbench\s+\[data-companion-entry\]\s+\.avatar\.avatar-small\s*\{[^}]*border\s*:\s*none/su,
    "roster avatar inside bordered entry row must not add a third nested border",
  );
  assert.match(
    v10,
    /\.companion-current-badge\s*\{[^}]*border\s*:\s*none/su,
    "current companion badge must use a borderless tonal pill rather than a button-like outline",
  );
});
