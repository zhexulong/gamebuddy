/**
 * The seam three gates share: one directory's entries, in name order, with an unreadable directory being no entries.
 *
 * The properties that matter are the two the call sites depend on and cannot see: the ORDER (every one of those gates
 * sorts its own output, so a walk that returned the filesystem's own order would make a report depend on the machine)
 * and the ERROR RULE (each of them treats `ENOENT`/`EACCES` as "nothing under here", never as a crash and never as a
 * pass on an empty tree, which is the blocked-versus-genuine-zero distinction the gate prints).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sortedDirents } from "./directory-entries.mjs";

const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), "gamebuddy-directory-entries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test("a directory's entries come back in name order, whatever order the reader hands them over", () => {
  const unsorted = [{ name: "charlie" }, { name: "alpha" }, { name: "bravo" }];
  const names = sortedDirents("/somewhere", { readdir: () => unsorted }).map((entry) => entry.name);
  assert.deepEqual(names, ["alpha", "bravo", "charlie"]);
});

test("the reader is asked for dirents, because every caller branches on isDirectory and isFile", () => {
  const calls = [];
  sortedDirents("/somewhere", {
    readdir: (directory, options) => {
      calls.push({ directory, options });
      return [];
    },
  });
  assert.deepEqual(calls, [{ directory: "/somewhere", options: { withFileTypes: true } }]);
});

test("a directory that cannot be read is no entries, not a throw - every caller returns on that error", (t) => {
  const root = fixture(t);
  assert.deepEqual(sortedDirents(join(root, "absent")), []);
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
  assert.deepEqual(
    sortedDirents("/somewhere", {
      readdir: () => {
        throw denied;
      },
    }),
    [],
    "a permission failure is the same empty reading as an absent directory",
  );
});

test("an existing directory is read, and its subdirectories stay entries rather than being descended here", (t) => {
  const root = fixture(t);
  mkdirSync(join(root, "zeta"));
  writeFileSync(join(root, "alpha.txt"), "");
  const entries = sortedDirents(root);
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.isDirectory()]),
    [
      ["alpha.txt", false],
      ["zeta", true],
    ],
  );
});
