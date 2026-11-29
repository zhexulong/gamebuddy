/**
 * The totality audit can fail.
 *
 * A gate nobody has seen go red is a gate that reports green for the wrong
 * reason, and this audit is the one place where that mistake would be
 * expensive: it exists to tell the owner how much is broken, and a check that
 * cannot fail reports "nothing is broken" with the same confidence as a real
 * one. So every class is proved twice on a scratch tree built for the purpose -
 * green on a tree that satisfies it, red after one injected violation, green
 * again once the injection is removed - and the injection is a real edit to a
 * real file, not a mocked predicate. Every class that owns a rule is proved
 * that way (`catalogue` is delegated to its own gate and proved there); a class
 * whose findings print but do not decide the run is proved as well, and
 * `ADVISORY` records the ruling its findings await, never a rule nobody could
 * read.
 *
 * The scratch tree is deliberately tiny and complete at the same time: it holds
 * the two browser contracts, the handler modules the audit reads codes out of,
 * the browser mirrors, and one catalogue. It is not a copy of the product, so a
 * class that only passes because today's tree happens to be shaped a certain way
 * fails here.
 *
 * red-proof: inject  the bounds pairing comparing only caps whose measure DISAGREES with the writer constant ->
 *                    `✖ bounds: the wire's cap and the writer's cap must agree in both directions`, `✖ bounds: one
 *                    property capped two ways is the drift the element type cannot name`, `✖ bounds: two properties
 *                    over one element type are two collections, not one cap`, exit 1; the unmodified audit passes,
 *                    exit 0 (gates/meta/audit-totality.test.mjs)
 * red-proof: inject  a capacity clamp that drops its tail and states nothing, and a read path that copies its
 *                    producer, beside an announced clamp and a clamped projection -> the announced pair is reported
 *                    `decided` and the silent pair stays open as `needs-declaration` / `cannot-prove`, in one run
 *                    (gates/meta/audit-totality.test.mjs)
 * red-proof: inject  a contract cap published as a constant that no Host code compares -> `needs-declaration`; add
 *                    the comparison -> the same site is `decided`, with no literal in either place
 *                    (gates/meta/audit-totality.test.mjs)
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  ADVISORY_READINGS,
  formatReport,
  runAudit,
  runAuditWithLedger,
  staleAdvisories,
  totals,
  unprovenReadings,
} from "./audit-totality.mjs";

function write(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function read(root, path) {
  return readFileSync(join(root, path), "utf8");
}

const TAVERN_CONTRACT = [
  "const strictObject = (properties: unknown) => properties;",
  "const Type = {",
  "  Array: (of: unknown, options: unknown) => ({ of, options }),",
  "  String: (options: unknown) => options,",
  "  Integer: (options: unknown) => options,",
  "};",
  "const NoteV1Schema = strictObject({",
  "  noteTitle: Type.String({ minLength: 1, maxLength: 64 }),",
  "  noteBody: Type.String({ minLength: 1, maxLength: 256 }),",
  "});",
  "const NoteListV1Schema = strictObject({",
  "  revision: Type.Integer({ minimum: 1 }),",
  "  notes: Type.Array(NoteV1Schema, { maxItems: 10 }),",
  "});",
  "const ProblemCode = [",
  '  "note_not_found",',
  '  "notes_too_many",',
  "];",
  "const BrowserTurnV1Schema = strictObject({",
  '  problemCode: { oneOf: ["note_not_found"] },',
  "});",
  "const route = <T extends object>(descriptor: T) => Object.freeze(descriptor);",
  "const RouteDescriptors = Object.freeze([",
  '  route({ routeId: "notes.read", method: "GET", path: "/api/tavern/v1/notes" }),',
  "]);",
  "export const TavernBrowserContractV1 = Object.freeze({ routes: RouteDescriptors });",
  "export const TavernBrowserValidatorsV1 = Object.freeze({ NoteListV1Schema });",
  "",
].join("\n");

const GAME_CONTRACT = [
  "const strictObject = (properties: unknown) => properties;",
  'const GameProblemCode = ["game_unavailable"];',
  "const GameStateV1Schema = strictObject({ connectionStatus: {} });",
  "export const GameBrowserValidatorsV1 = Object.freeze({ GameStateV1Schema });",
  "",
].join("\n");

/**
 * The tree as it should be: one cap that agrees with its writer, one fail-closed
 * read whose dependency tree cannot exceed the cap, every declared code mirrored,
 * every declared field produced and read, one plain catalogue sentence.
 */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "totality-audit-"));
  write(root, "host/src/tavern/browser-contract/index.ts", TAVERN_CONTRACT);
  write(root, "host/src/game-browser-contract/index.ts", GAME_CONTRACT);
  write(
    root,
    "host/src/reference-pipeline-dialogue-web.core.ts",
    [
      'export type ProblemCode = "payload_too_large";',
      "export function sendProblem(response: unknown, status: number, code: string): void {",
      "  void response;",
      "  void status;",
      "  void code;",
      "}",
      "",
    ].join("\n"),
  );
  write(root, "host/src/reference-pipeline-dialogue-web.ts", "export const referenceHandler = 0;\n");
  write(
    root,
    "host/src/tavern-management-dialogue-web.ts",
    [
      "export const turnDefaults = { problemCode: null };",
      "",
      "export function servesNotes(profile: { routeIds: readonly string[] }): boolean {",
      '  return profile.routeIds.includes("notes.read");',
      "}",
      "",
      "export function noteProblem(flag: boolean): { code: string } {",
      '  if (flag) return { code: "note_not_found" };',
      '  return { code: "notes_too_many" };',
      "}",
      "",
    ].join("\n"),
  );
  write(root, "host/src/composed-reference-game-browser.ts", "export const gameState = { connectionStatus: null };\n");
  write(
    root,
    "host/src/note-store.ts",
    [
      "const MAX_NOTES = 10;",
      "const MAX_NOTE_TITLE_LENGTH = 64;",
      "export const noteStoreReady = true;",
      "export type Note = { noteTitle: string; noteBody: string };",
      "",
      "export function acceptNotes(value: { notes: Note[]; revision: number }): void {",
      '  if (value.notes.length > MAX_NOTES) throw new Error("notes_too_many");',
      "  for (const note of value.notes) {",
      '    if (note.noteTitle.length > MAX_NOTE_TITLE_LENGTH) throw new Error("note_title_too_long");',
      "    void note.noteBody;",
      "  }",
      "  void value.revision;",
      "}",
      "",
    ].join("\n"),
  );
  write(
    root,
    "host/src/note-route.ts",
    [
      'import { MAX_NOTES } from "./note-store.js";',
      'import { TavernBrowserValidatorsV1 } from "./tavern/browser-contract/index.js";',
      "const NOTES_MAX = MAX_NOTES;",
      "",
      "export function readNotes(notes: unknown[], response: unknown): unknown {",
      "  const projected = { revision: 1, notes: notes.slice(0, NOTES_MAX) };",
      '  if (!TavernBrowserValidatorsV1.NoteListV1Schema.Check(projected)) throw new Error("projection_invalid");',
      "  void response;",
      "  return projected;",
      "}",
      "",
    ].join("\n"),
  );
  const mirror = [
    "export const PROBLEM_CODES = Object.freeze([",
    '  "note_not_found",',
    '  "notes_too_many",',
    '  "payload_too_large",',
    "]);",
    'export const TURN_PROBLEM_CODES = Object.freeze(["note_not_found"]);',
    "",
  ].join("\n");
  write(root, "dialogue-web/src/reference-pipeline-api.ts", mirror);
  write(root, "dialogue-web/src/management-pipeline-api.ts", mirror);
  write(
    root,
    "dialogue-web/src/composed-reference-game-browser-api.ts",
    'export const GAME_PROBLEM_CODES = Object.freeze(["game_unavailable"]);\n',
  );
  write(
    root,
    "dialogue-web/src/reference-shape.ts",
    [
      "export const noteShape = Object.freeze({",
      "  revision: 1,",
      "  notes: [],",
      '  noteTitle: "",',
      '  noteBody: "",',
      "  problemCode: null,",
      "  connectionStatus: null,",
      "});",
      "",
    ].join("\n"),
  );
  write(
    root,
    "dialogue-web/src/i18n.ts",
    [
      "export const en = Object.freeze({",
      '  appName: "GameBuddy",',
      '  emptyNotes: "No notes yet.",',
      "});",
      "export const zh = Object.freeze({",
      '  appName: "GameBuddy",',
      '  emptyNotes: "还没有笔记。",',
      "});",
      "",
    ].join("\n"),
  );
  // The hygiene class reads test importers under the two source roots only, so the test that keeps an export alive
  // has to live where the product's own tests live.
  write(root, "host/src/only-a-test.test.ts", 'import test from "node:test";\ntest("x", () => {});\n');
  return root;
}

/** One class's result against a root. */
function violationsOf(root, id) {
  const results = runAudit({ root, only: [id] });
  const result = results.find((entry) => entry.id === id);
  assert.notEqual(result, undefined, `${id} is not a class`);
  return result;
}

/** Green, red after one real edit, green again once the edit is undone. */
function prove(root, id, { file, before, after, expectWhere }) {
  const clean = violationsOf(root, id);
  assert.deepEqual(clean.violations, [], `${id} must be green before the injection:\n${clean.notes.join("\n")}`);
  const original = read(root, file);
  assert.ok(original.includes(before), `${id}: the injection anchor must exist in ${file}`);
  write(root, file, original.replace(before, after));
  try {
    const broken = violationsOf(root, id);
    assert.ok(broken.violations.length > 0, `${id} must go red after injecting a violation`);
    assert.ok(
      broken.violations.some((violation) => violation.where.includes(expectWhere)),
      `${id}: the violation must name ${expectWhere}, got ${broken.violations.map((violation) => violation.where).join(", ")}`,
    );
  } finally {
    write(root, file, original);
  }
  const restored = violationsOf(root, id);
  assert.deepEqual(restored.violations, [], `${id} must be green again after the injection is removed`);
  return clean;
}

test("read-path: a projection that can exceed its own schema is a blank surface", (t) => {
  const root = fixture();
  try {
    // The fixture's read handler projects at most `NOTES_MAX` rows and then validates that projection against the
    // contract's own `NoteListV1Schema`, whose `notes` is capped at 10. The handler's writer constant is what this
    // product got wrong four times over: a producer bounded above the schema it then validates against, so one row
    // over the cap and the fail-closed branch removes the whole surface. Raising that one constant is the injection.
    const clean = prove(root, "read-path", {
      file: "host/src/note-route.ts",
      before: "const NOTES_MAX = MAX_NOTES;",
      after: "const NOTES_MAX = 40;",
      expectWhere: "host/src/note-route.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bounds: the wire's cap and the writer's cap must agree in both directions", (t) => {
  const root = fixture();
  try {
    const truncating = prove(root, "bounds", {
      file: "host/src/note-store.ts",
      before: "const MAX_NOTES = 10;",
      after: "const MAX_NOTES = 40;",
      expectWhere: "note-store.ts",
    });
    t.diagnostic(truncating.notes.join(" | "));
    // The other direction: a writer stricter than the published bound refuses
    // data the contract says is acceptable.
    prove(root, "bounds", {
      file: "host/src/note-store.ts",
      before: "const MAX_NOTES = 10;",
      after: "const MAX_NOTES = 4;",
      expectWhere: "note-store.ts",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bounds: one property capped two ways is the drift the element type cannot name", (t) => {
  const root = fixture();
  const file = "host/src/tavern/browser-contract/index.ts";
  try {
    // `NoteListV1Schema.notes` is capped at 10. A second schema declaring the SAME property over the
    // SAME rows at another cap is what this rule exists for: one collection, two published ceilings, so
    // a projection legal under one schema is truncated or refused under the other. The injection is a
    // real second schema, not a mocked predicate.
    const original = read(root, file);
    write(
      root,
      file,
      original.replace(
        "const NoteListV1Schema = strictObject({",
        [
          "const NotePageV1Schema = strictObject({",
          "  notes: Type.Array(NoteV1Schema, { maxItems: 40 }),",
          "});",
          "const NoteListV1Schema = strictObject({",
        ].join("\n"),
      ),
    );
    try {
      const broken = violationsOf(root, "bounds");
      const drift = broken.violations.find((violation) => /capped 2 different ways/u.test(violation.message));
      assert.notEqual(drift, undefined, `one property capped twice is a finding:\n${broken.notes.join("\n")}`);
      assert.match(drift.message, /NoteListV1Schema=10/u, "the message must name every schema and its cap");
      assert.match(drift.message, /NotePageV1Schema=40/u);
      t.diagnostic(drift.message);
    } finally {
      write(root, file, original);
    }
    assert.deepEqual(violationsOf(root, "bounds").violations, [], "green again once the second schema is gone");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bounds: two properties over one element type are two collections, not one cap", (t) => {
  const root = fixture();
  const contract = "host/src/tavern/browser-contract/index.ts";
  const store = "host/src/note-store.ts";
  try {
    // The shape `deniedActions` (512) and `deniedActionFamilies` (64) have: one row type, two
    // properties, two caps the writer states on purpose - one constant per collection. An audit that
    // groups by the row type calls this drift and can never be green on correct code, so it must not.
    const originalContract = read(root, contract);
    const originalStore = read(root, store);
    write(
      root,
      contract,
      originalContract.replace(
        "const NoteListV1Schema = strictObject({",
        [
          "const NoteArchiveV1Schema = strictObject({",
          "  notes: Type.Array(NoteV1Schema, { maxItems: 10 }),",
          "  archivedNotes: Type.Array(NoteV1Schema, { maxItems: 40 }),",
          "});",
          "const NoteListV1Schema = strictObject({",
        ].join("\n"),
      ),
    );
    write(
      root,
      store,
      originalStore.replace("const MAX_NOTES = 10;", "const MAX_NOTES = 10;\nconst MAX_ARCHIVED_NOTES = 40;"),
    );
    try {
      const result = violationsOf(root, "bounds");
      assert.deepEqual(
        result.violations,
        [],
        `two collections over one row type are not one cap:\n${result.notes.join("\n")}`,
      );
    } finally {
      write(root, contract, originalContract);
      write(root, store, originalStore);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refusal: a const-bound predicate answers the question its caller names, and one that does not is a finding", (t) => {
  const root = fixture();
  const file = "host/src/note-store.ts";
  try {
    // The shape `MAX_GAME_PROMPT_ADDITION_CHARS` has: `const isX = (value: string): boolean => … length <= MAX`.
    // It is a predicate - `answersQuestion` counts it as named by its caller - and the reader has to see a
    // `const`-bound arrow at all for that branch to exist. Before it did, this comparison was reported as a
    // capacity enforced "with no bounded code", which pointed at the wrong layer: the code lives at the caller.
    const original = read(root, file);
    write(
      root,
      file,
      `${original}\nexport const isNotesBounded = (value: readonly string[]): boolean =>\n  value.length <= MAX_NOTES;\n`,
    );
    try {
      assert.deepEqual(
        violationsOf(root, "refusal").violations,
        [],
        "a boolean-returning const arrow is a predicate, so its caller names the refusal",
      );
    } finally {
      write(root, file, original);
    }
    // And the other direction: the same const arrow answering a non-boolean (a value it narrows) is not a
    // predicate, so its capacity comparison is a refusal the player meets unnamed - which must go red.
    write(
      root,
      file,
      `${original}\nexport const boundedNotes = (value: readonly string[]): readonly string[] =>\n  value.length <= MAX_NOTES ? value : [];\n`,
    );
    try {
      const broken = violationsOf(root, "refusal");
      assert.equal(
        broken.violations.length,
        1,
        `an unnamed capacity refusal is a finding:\n${broken.notes.join("\n")}`,
      );
      assert.match(broken.violations[0].message, /MAX_NOTES/u);
      t.diagnostic(broken.violations[0].message);
    } finally {
      write(root, file, original);
    }
    assert.deepEqual(violationsOf(root, "refusal").violations, [], "green again once the injection is removed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refusal: a cap that stops a list growing bounds the value instead of refusing it", (t) => {
  // The measured site (`host/src/game-world-vocabulary.ts:2095`, 2026-11-19): eight tile names are listed and the
  // ninth is not, while `tiles.unreadable` keeps the exact count. Nothing is refused, so no bounded code is owed -
  // and before `push` was a recognised bound this comparison was the one blocking violation in the whole audit.
  const root = fixture();
  const file = "host/src/note-store.ts";
  try {
    const original = read(root, file);
    write(
      root,
      file,
      `${original}\nexport function collectNotes(notes: readonly string[]): readonly string[] {\n  const named: string[] = [];\n  for (const note of notes) if (named.length < MAX_NOTES) named.push(note);\n  return named;\n}\n`,
    );
    try {
      const reading = violationsOf(root, "refusal");
      assert.deepEqual(
        reading.violations,
        [],
        `a list that stops growing at its cap refuses nothing:\n${reading.notes.join("\n")}`,
      );
      assert.match(
        reading.notes.join("\n"),
        /narrows - 1 comparison/u,
        "the comparison is reported as a bound, not swallowed",
      );
      t.diagnostic(reading.notes.join("\n"));
    } finally {
      write(root, file, original);
    }
    assert.deepEqual(violationsOf(root, "refusal").violations, [], "green again once the injection is removed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refusal: a capacity enforced without a named code is a generic failure", (t) => {
  const root = fixture();
  try {
    // `namedCodeIn` reads a code out of each way this tree refuses: a `{ code: "…" }` payload, a `sendProblem(...)`
    // call, and the first string of a constructor or function whose name ends in `Error`/`Failure` - so
    // `throw new Error("notes_too_many")` names its code and so does `throw new TavernConnectionInputError("…")`.
    // What this proof adds is the other half: a capacity refused with a sentence instead of a code is a finding, and
    // the fixture is green again once the injection is removed.
    const clean = prove(root, "refusal", {
      file: "host/src/note-route.ts",
      before: "  const projected = { revision: 1, notes: notes.slice(0, NOTES_MAX) };",
      after:
        '  if (notes.length > MAX_NOTES) throw new Error("Too many notes to project.");\n  const projected = { revision: 1, notes: notes.slice(0, NOTES_MAX) };',
      expectWhere: "host/src/note-route.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("codes: a mirror that is a stale subset fails", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "codes", {
      file: "dialogue-web/src/reference-pipeline-api.ts",
      before: '  "payload_too_large",\n',
      after: "",
      expectWhere: "reference-pipeline-api.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes: a declared route no dispatcher names is unreachable", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "routes", {
      file: "host/src/tavern-management-dialogue-web.ts",
      before: 'return profile.routeIds.includes("notes.read");',
      after: "return false;",
      expectWhere: "tavern/browser-contract/index.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fields: a declared field nothing reads is dead payload", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "fields", {
      file: "dialogue-web/src/reference-shape.ts",
      before: '  noteBody: "",\n',
      after: "",
      expectWhere: "tavern/browser-contract/index.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prompt: a catalogue sentence may not carry an engineering artefact", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "prompt", {
      file: "dialogue-web/src/i18n.ts",
      before: 'emptyNotes: "No notes yet.",',
      after: 'emptyNotes: "No notes yet (sha256 0123456789abcdef0123456789abcdef).",',
      expectWhere: "dialogue-web/src/i18n.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promises: a promise that names an unreachable capability fails", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "promises", {
      file: "dialogue-web/src/i18n.ts",
      before: 'emptyNotes: "No notes yet.",',
      after: 'emptyNotes: "You can restore it later.",',
      expectWhere: "dialogue-web/src/i18n.ts",
    });
    t.diagnostic(clean.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: a suppression directive and a test-only export are both findings", (t) => {
  const root = fixture();
  try {
    const clean = prove(root, "hygiene", {
      file: "host/src/note-store.ts",
      before: "const MAX_NOTES = 10;",
      after: "// @ts-ignore\nconst MAX_NOTES = 10;",
      expectWhere: "host/src/note-store.ts:1",
    });
    t.diagnostic(clean.notes.join(" | "));
    prove(root, "hygiene", {
      file: "host/src/only-a-test.test.ts",
      before: 'import test from "node:test";',
      after: 'import test from "node:test";\nimport { noteStoreReady } from "./note-store.js";\nvoid noteStoreReady;',
      expectWhere: "host/src/note-store.ts",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: what production reads stays green, what only a test reads goes red", (t) => {
  const root = fixture();
  const library = "host/src/hygiene-library.ts";
  try {
    // Three ways a production path reaches an export, all of them invisible to a scan that keys importers by
    // the bare name of an `import` declaration: another module in another directory importing it through a
    // re-export barrel, and the module that declares it naming it itself.
    write(
      root,
      library,
      [
        "export function readThroughBarrel(): number { return 1; }",
        "export function readInsideThisModule(): number { return 2; }",
        "export const CALLED_HERE = readInsideThisModule();",
        "export function readOnlyByTests(): number { return 3; }",
        "",
      ].join("\n"),
    );
    write(root, "host/src/hygiene-library-barrel.ts", 'export { readThroughBarrel } from "./hygiene-library.js";\n');
    write(
      root,
      "host/src/nested/hygiene-consumer.ts",
      'import { readThroughBarrel } from "../hygiene-library-barrel.js";\nexport const produced = readThroughBarrel();\n',
    );
    // ... and the two consumers that bind no name to import: a type written inline, and a namespace import.
    write(root, "host/src/hygiene-inline-type.ts", "export type InlineRead = { value: number };\n");
    write(root, "host/src/hygiene-namespaced.ts", "export const NAMESPACED = 1;\n");
    write(
      root,
      "host/src/nested/hygiene-unnamed-consumer.ts",
      [
        'import * as namespaced from "../hygiene-namespaced.js";',
        'export const read = (value: import("../hygiene-inline-type.js").InlineRead): number =>',
        "  value.value + namespaced.NAMESPACED;",
        "",
      ].join("\n"),
    );
    // The test reads the two unnamed-consumer exports by name, so a production consumer the scan failed to see
    // would surface them as findings instead of quietly leaving them unexamined.
    write(
      root,
      "host/src/hygiene-library.test.ts",
      [
        'import test from "node:test";',
        'import { readOnlyByTests } from "./hygiene-library.js";',
        'import { NAMESPACED } from "./hygiene-namespaced.js";',
        'import type { InlineRead } from "./hygiene-inline-type.js";',
        "void [readOnlyByTests, NAMESPACED];",
        "export type Probe = InlineRead;",
        'test("x", () => {});',
        "",
      ].join("\n"),
    );

    const broken = violationsOf(root, "hygiene");
    assert.deepEqual(
      broken.violations.map((violation) => violation.where),
      ["host/src/hygiene-library.ts:4"],
      `only the export a test alone reads is a finding:\n${broken.violations.map((v) => `${v.where} ${v.message}`).join("\n")}`,
    );
    t.diagnostic(broken.notes.join(" | "));

    // A production reader turns the red finding green - the same edit in the direction the class was blind to.
    write(
      root,
      "host/src/nested/hygiene-consumer.ts",
      'import { readThroughBarrel } from "../hygiene-library-barrel.js";\nimport { readOnlyByTests } from "../hygiene-library.js";\nexport const produced = readThroughBarrel() + readOnlyByTests;\n',
    );
    assert.deepEqual(violationsOf(root, "hygiene").violations, [], "a production importer must clear the finding");

    // ... and removing it makes the export test-only again, so the green is the reader's and not a silence.
    write(
      root,
      "host/src/nested/hygiene-consumer.ts",
      'import { readThroughBarrel } from "../hygiene-library-barrel.js";\nexport const produced = readThroughBarrel();\n',
    );
    assert.deepEqual(
      violationsOf(root, "hygiene").violations.map((violation) => violation.where),
      ["host/src/hygiene-library.ts:4"],
      "the finding returns once production stops reading the export",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: a module the tree names as test scaffolding has no production surface to report", (t) => {
  const root = fixture();
  const consumer = "host/src/scaffold.test.ts";
  try {
    write(root, "host/src/scaffold.test-fixtures.ts", "export function prepareThing(): number { return 1; }\n");
    write(root, "host/src/scaffold.test-support-internal.ts", "export function hatchThing(): number { return 2; }\n");
    write(root, "host/src/registrations-test-fixtures.ts", "export const TEST_REGISTRATIONS = [1];\n");
    write(root, "host/src/live-module.ts", "export function pinnedOnlyByItsTest(): number { return 3; }\n");
    write(
      root,
      consumer,
      [
        'import test from "node:test";',
        'import { prepareThing } from "./scaffold.test-fixtures.js";',
        'import { hatchThing } from "./scaffold.test-support-internal.js";',
        'import { TEST_REGISTRATIONS } from "./registrations-test-fixtures.js";',
        'import { pinnedOnlyByItsTest } from "./live-module.js";',
        "void [prepareThing, hatchThing, TEST_REGISTRATIONS, pinnedOnlyByItsTest];",
        'test("x", () => {});',
        "",
      ].join("\n"),
    );

    const result = violationsOf(root, "hygiene");
    assert.deepEqual(
      result.violations.map((violation) => violation.where),
      ["host/src/live-module.ts:1"],
      `the three scaffolding modules are not production surface, and the ordinary module still is:\n${result.violations.map((v) => `${v.where} ${v.message}`).join("\n")}`,
    );
    t.diagnostic(result.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: a harness that loads the module is a reader, a harness that only mentions the name is not", (t) => {
  const root = fixture();
  try {
    write(root, "host/src/harness-read.ts", "export function readByHarness(): number { return 1; }\n");
    write(
      root,
      "tools/probe.mjs",
      'import { readByHarness } from "../host/dist/harness-read.js";\nconsole.log(readByHarness());\n',
    );
    write(root, "host/src/mention-only.ts", "export function namedOnlyInProse(): number { return 2; }\n");
    write(
      root,
      "host/src/mention-only.test.ts",
      [
        'import test from "node:test";',
        'import { namedOnlyInProse } from "./mention-only.js";',
        "void namedOnlyInProse;",
        'test("x", () => {});',
        "",
      ].join("\n"),
    );
    write(
      root,
      "tools/notes.mjs",
      [
        "// host/src/mention-only.ts declares namedOnlyInProse, which this note is about.",
        "function namedOnlyInProse() { return 3; }",
        "console.log(namedOnlyInProse());",
        "",
      ].join("\n"),
    );
    write(root, "host/src/test-only-still.ts", "export function readOnlyByTest(): number { return 4; }\n");
    write(
      root,
      "host/src/test-only-still.test.ts",
      [
        'import test from "node:test";',
        'import { readOnlyByTest } from "./test-only-still.js";',
        "void readOnlyByTest;",
        'test("x", () => {});',
        "",
      ].join("\n"),
    );

    const result = violationsOf(root, "hygiene");
    assert.deepEqual(
      result.violations.map((violation) => violation.where),
      ["host/src/mention-only.ts:1", "host/src/test-only-still.ts:1"],
      `a harness import clears its module, a comment that shares the name does not:\n${result.violations.map((v) => `${v.where} ${v.message}`).join("\n")}`,
    );
    assert.match(result.notes.join("\n"), /1 reached only by an operator or build harness/u);
    t.diagnostic(result.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: a .private.test.ts declares the internal it pins, and a plain test does not", (t) => {
  const root = fixture();
  const plain = "host/src/pinned-plan.test.ts";
  const declaredName = "host/src/pinned-plan.private.test.ts";
  const pinning = [
    'import test from "node:test";',
    'import { modelPlan } from "./pinned-plan.js";',
    "void modelPlan;",
    'test("x", () => {});',
    "",
  ].join("\n");
  try {
    write(root, "host/src/pinned-plan.ts", "export function modelPlan(): number { return 1; }\n");
    write(root, plain, pinning);

    const broken = violationsOf(root, "hygiene");
    assert.deepEqual(
      broken.violations.map((violation) => violation.where),
      ["host/src/pinned-plan.ts:1"],
      `a plain test that reads an internal is a finding:\n${broken.violations.map((v) => v.message).join("\n")}`,
    );
    const message = broken.violations[0].message;
    assert.match(message, /modelPlan/u, "the finding names the symbol");
    assert.match(message, /host\/src\/pinned-plan\.test\.ts/u, "the finding names the test that reaches it");
    assert.match(message, /\.private\.test\.ts/u, "the finding names the declaration that would settle it");

    // The same import in a test that says what it is: no finding, and the declaration stays visible as a count.
    rmSync(join(root, plain));
    write(root, declaredName, pinning);
    const settled = violationsOf(root, "hygiene");
    assert.deepEqual(settled.violations, [], `a declared pin is not a finding:\n${settled.notes.join("\n")}`);
    assert.match(settled.notes.join("\n"), /1 declared as pinned by a \.private\.test\.ts/u);
    t.diagnostic(settled.notes.join(" | "));

    // ... and one plain witness withdraws the declaration for that export, so it is a per-export claim.
    write(root, plain, pinning);
    const witnessed = violationsOf(root, "hygiene");
    assert.deepEqual(
      witnessed.violations.map((violation) => violation.where),
      ["host/src/pinned-plan.ts:1"],
      "a plain test beside a declared one keeps the finding",
    );
    assert.doesNotMatch(witnessed.violations[0].message, /pinned-plan\.private\.test\.ts/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene: a test-support module declares an internal, but only in a module that names itself internal", (t) => {
  const root = fixture();
  const symbols = [
    'import test from "node:test";',
    'import { mintSession } from "./declared.internal.js";',
    'import { mintDouble } from "./bridge.js";',
    "void mintSession;",
    "void mintDouble;",
    "export function supportSession(): unknown {",
    "  return mintSession();",
    "}",
    "export function supportDouble(): unknown {",
    "  return mintDouble();",
    "}",
    'test("x", () => {});',
    "",
  ].join("\n");
  try {
    // The module that calls itself `internal` has said what its own name means: scaffolding may reach into it.
    write(root, "host/src/declared.internal.ts", "export function mintSession(): unknown {\n  return 1;\n}\n");
    // `bridge.ts` never said it, so a test-support module reaching it is the shape `eded0bd4` shipped: a test double
    // exported from a product module, kept alive by scaffolding. That must stay a finding.
    write(root, "host/src/bridge.ts", "export function mintDouble(): unknown {\n  return 2;\n}\n");
    write(root, "host/src/plan.test-support.ts", symbols);

    const reading = violationsOf(root, "hygiene");
    assert.deepEqual(
      reading.violations.map((violation) => violation.where),
      ["host/src/bridge.ts:1"],
      `the undeclared module keeps its finding and the declared one is settled:\n${reading.violations.map((v) => `${v.where} ${v.message}`).join("\n")}`,
    );
    assert.match(
      reading.violations[0].message,
      /test-support module reaches this internal, and host\/src\/bridge\.ts is not named internal/u,
      "the finding says which kind of declaration is missing",
    );
    assert.match(
      reading.notes.join("\n"),
      /1 declared by a test-support module reaching a module that names itself internal/u,
      "the settled export is counted beside the declaration that settled it",
    );

    // The declaration is per export and never per file: one plain test reaching the same export withdraws it.
    write(
      root,
      "host/src/declared.test.ts",
      'import test from "node:test";\nimport { mintSession } from "./declared.internal.js";\nvoid mintSession;\ntest("x", () => {});\n',
    );
    const witnessed = violationsOf(root, "hygiene");
    assert.deepEqual(
      witnessed.violations.map((violation) => violation.where).sort(),
      ["host/src/bridge.ts:1", "host/src/declared.internal.ts:1"],
      "a plain test withdraws the scaffolding declaration for that export",
    );
    t.diagnostic(witnessed.notes.join(" | "));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hygiene site defect blocks while the test-only export reading does not", () => {
  const root = fixture();
  try {
    // Two findings of two kinds in ONE class, and the exit code has to separate them. The class used to be advisory as a
    // whole, so a hand-added `@ts-ignore` - a site that is wrong on its own terms - was printed and then ignored by the
    // exit code. That is the shape the complaint named.
    write(root, "host/src/suppressed-store.ts", "// @ts-ignore\nexport const suppressed = 1;\n");
    write(root, "host/src/only-a-test-exports.ts", "export const readOnlyByTests = 1;\n");
    write(
      root,
      "host/src/only-a-test-exports.test.ts",
      'import test from "node:test";\nimport { readOnlyByTests } from "./only-a-test-exports.js";\nvoid readOnlyByTests;\ntest("x", () => {});\n',
    );
    const results = runAudit({ root, only: ["hygiene"] });
    const summary = totals(results);
    const byKind = (kind) =>
      results.flatMap((result) => result.violations).filter((violation) => violation.kind === kind);
    assert.equal(byKind("suppression directive").length, 1, "the fixture must carry exactly one suppression directive");
    assert.equal(byKind("test-only export").length, 1, "and exactly one test-only export");
    assert.equal(summary.blocking, 1, `the site defect decides the run:\n${formatReport(results)}`);
    assert.equal(summary.advisory, 1, "the pending-ruling reading does not");
    assert.match(
      formatReport(results),
      /^\s+hygiene\s+1\s+advisory finding\(s\) of test-only export/mu,
      "the section names the advisory kind and its count, not the class alone",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the verdict and the exit code say the same thing, in both directions", () => {
  const root = fixture();
  try {
    // The reading that decides nothing: the fixture's one export is named only by a test, and the entry licensing
    // that reading is still waiting for its ruling. Exit 0 is right - and the report has to say so in words, because
    // the section below it is headed NOT CLEAN and a reader met the two as a contradiction.
    write(root, "host/src/only-a-test-exports.ts", "export const readOnlyByTests = 1;\n");
    write(
      root,
      "host/src/only-a-test-exports.test.ts",
      'import test from "node:test";\nimport { readOnlyByTests } from "./only-a-test-exports.js";\nvoid readOnlyByTests;\ntest("x", () => {});\n',
    );
    const quiet = runAudit({ root, only: ["hygiene"] });
    const quietReport = formatReport(quiet);
    assert.equal(totals(quiet).blocking, 0, "the advisory reading decides nothing");
    assert.match(
      quietReport,
      /^verdict: PASS - exit 0; no blocking finding/mu,
      `the verdict agrees with exit 0:\n${quietReport}`,
    );
    // The ladder prints the gate's first line for every rung and the first twenty on red, so the split has to be on
    // the line the ladder always shows: a green rung still states how many findings print without deciding it.
    assert.match(quietReport.split("\n")[0], /\(0 blocking, 1 advisory\)/u, quietReport.split("\n")[0]);

    // The other direction: a site defect decides the run, and the verdict names the site rather than the class.
    write(root, "host/src/suppressed-store.ts", "// @ts-ignore\nexport const suppressed = 1;\n");
    const loud = runAudit({ root, only: ["hygiene"] });
    const loudReport = formatReport(loud);
    assert.equal(totals(loud).blocking, 1, "the suppression decides it");
    assert.match(
      loudReport,
      /^verdict: RED - exit 1; the 1 blocking finding\(s\) below decide it: hygiene:host\/src\/suppressed-store\.ts:1$/mu,
      `the verdict names the finding that decided the run:\n${loudReport}`,
    );
    assert.match(
      loudReport,
      /^advisory: hygiene\/test-only export - 1 finding\(s\)/mu,
      "and the advisory count stays printed on a red run, so it cannot go unseen",
    );
    assert.doesNotMatch(
      loudReport,
      /so these do not decide the run/u,
      "a line that says 'do not decide' beside exit 1 is the disagreement itself",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every advisory reading names its owner, the ruling that would make it decide, and its expiry", () => {
  // An advisory reading is an exemption: it prints, decides nothing, and licenses the next finding of its kind. An
  // exemption that names no owner, no ruling and no expiry is the one nobody ever ends.
  for (const entry of ADVISORY_READINGS) {
    assert.match(entry.owner, /^[a-z][a-z-]+$/u, `${entry.className}/${entry.kind} names an owner, not a placeholder`);
    assert.ok(entry.ruling.length > 40, `${entry.className}/${entry.kind} states the ruling that would make it decide`);
    assert.match(
      entry.expires,
      /^expires when /u,
      `${entry.className}/${entry.kind} states the condition that ends it`,
    );
  }
  const root = fixture();
  try {
    write(root, "host/src/only-a-test-exports.ts", "export const readOnlyByTests = 1;\n");
    write(
      root,
      "host/src/only-a-test-exports.test.ts",
      'import test from "node:test";\nimport { readOnlyByTests } from "./only-a-test-exports.js";\nvoid readOnlyByTests;\ntest("x", () => {});\n',
    );
    const report = formatReport(runAudit({ root, only: ["hygiene"] }));
    const [entry] = ADVISORY_READINGS;
    const line = report.split("\n").find((row) => row.startsWith("advisory:"));
    assert.notEqual(line, undefined, `the report carries the advisory ledger:\n${report}`);
    assert.ok(line.includes(entry.owner), line);
    assert.ok(line.includes(entry.ruling), line);
    assert.ok(line.includes(entry.expires), `the expiry prints verbatim, so the two cannot drift:\n${line}`);
    assert.match(line, /1 finding\(s\)/u, line);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an advisory entry whose population is gone is a stale exemption, and decides the run", () => {
  const root = fixture();
  try {
    // The fixture has no export that only a test names, so the entry licenses nothing here - and an entry left in
    // place would make the next such export advisory with nobody having decided it should be.
    const results = runAudit({ root, only: ["hygiene"] });
    assert.deepEqual(results[0].violations, [], "the fixture itself has nothing to report");
    const stale = staleAdvisories(results);
    assert.equal(stale.length, 1, JSON.stringify(stale));
    assert.match(stale[0].message, /reports 0 finding/u, stale[0].message);
    assert.match(stale[0].message, /ADVISORY_READINGS/u, "the message names the entry to delete");
    assert.equal(stale[0].advisory, undefined, "it is not advisory: an expiry that decides nothing is not an expiry");
    // The command's own path, so the red that ends an exemption is the red a reader meets.
    const withLedger = runAuditWithLedger({ root, only: ["hygiene"] });
    assert.equal(totals(withLedger).blocking, 1, formatReport(withLedger));
    assert.match(
      formatReport(withLedger),
      /^verdict: RED - exit 1; the 1 blocking finding\(s\) below decide it: hygiene:gates\/meta\/audit-totality\.mjs$/mu,
    );

    // And the entry is not stale while it still has a population.
    write(root, "host/src/only-a-test-exports.ts", "export const readOnlyByTests = 1;\n");
    write(
      root,
      "host/src/only-a-test-exports.test.ts",
      'import test from "node:test";\nimport { readOnlyByTests } from "./only-a-test-exports.js";\nvoid readOnlyByTests;\ntest("x", () => {});\n',
    );
    assert.deepEqual(staleAdvisories(runAudit({ root, only: ["hygiene"] })), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the audit says out loud what it cannot call clean, so its output cannot be read as a pass", (t) => {
  const root = fixture();
  try {
    // The complaint that produced this section: the scanner said NOT clean in a note among thirty other notes and
    // exited 0, so a reader - or an agent - took "exit 0" for "nothing is wrong". The section is now a place in the
    // report with its own heading, one line per class and reading, and a count on every line.
    const results = runAudit({ root });
    const report = formatReport(results);
    assert.match(report, /^NOT CLEAN - readings this run walked but cannot prove:$/mu);
    const summary = totals(results);
    assert.match(
      report.split("\n")[0],
      new RegExp(`\\(${summary.blocking} blocking, ${summary.advisory} advisory\\)`, "u"),
      "the summary line must separate what blocks from what does not, instead of printing one total",
    );

    // The fixture's own readings: it declares a cap with a paired writer, so `bounds` has nothing unpaired, and it
    // has no test-only export, so `hygiene` has nothing pending. Every line the section prints must therefore be one
    // of the fixture's real gaps - and when it has none, it says so in words rather than printing an empty list.
    const section = report.slice(report.indexOf("NOT CLEAN"));
    const rows = section
      .split("\n")
      .slice(1)
      .filter((line) => /^\s{2}\S/u.test(line) && !line.includes("note") && !line.includes("(none:"));
    for (const row of rows)
      assert.match(
        row,
        /^\s{2}\S+\s+\d+\s+\S/u,
        `every unproven line names its class, its count and its reading: ${row}`,
      );

    // The other direction: a reading that acquires a count must appear here with THAT count. The injection is a real
    // unpaired cap - the fixture's `notes` cap loses its writer constant - so the section has to move.
    const store = "host/src/note-store.ts";
    const original = read(root, store);
    write(root, store, original.replace("const MAX_NOTES = 10;", "const SOMETHING_ELSE = 10;"));
    try {
      const broken = runAudit({ root });
      const brokenRows = unprovenReadings(broken);
      const boundsRow = brokenRows.find((row) => row.className === "bounds");
      assert.notEqual(
        boundsRow,
        undefined,
        `an unpaired cap must be named in the unproven section:\n${formatReport(broken)}`,
      );
      assert.ok(boundsRow.count > 0, "the row carries the count it walked, never a bare label");
      assert.match(boundsRow.reading, /no writer constant paired/u);
      t.diagnostic(`${boundsRow.className}: ${boundsRow.count} -> ${boundsRow.reading}`);
    } finally {
      write(root, store, original);
    }
    assert.deepEqual(
      unprovenReadings(runAudit({ root })).filter((row) => row.className === "bounds"),
      [],
      "the section empties again once the writer constant is restored, so it is a reading and not a permanent line",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refusal: a clamp that states what it dropped is decided, and a silent one is reported as a declaration", (t) => {
  const root = fixture();
  try {
    // Both comparisons are capacity clamps rather than refusals, and the reading used to print both as "not audited".
    // The first states its cost with an ellipsis in the template's tail, the second drops the tail and says nothing:
    // one of them is answerable from the code in front of the audit, the other is a declaration the branch owes.
    write(
      root,
      "host/src/bounded-text.ts",
      [
        "const MAX_EXCERPT_CHARS = 40;",
        "const MAX_LABEL_CHARS = 8;",
        "export function excerpt(value: string): string {",
        "  return value.length <= MAX_EXCERPT_CHARS ? value : `${value.slice(0, MAX_EXCERPT_CHARS)}…`;",
        "}",
        "export function labelOf(value: string): string {",
        "  return value.length <= MAX_LABEL_CHARS ? value : value.slice(0, MAX_LABEL_CHARS);",
        "}",
        "",
      ].join("\n"),
    );
    const results = runAudit({ root, only: ["refusal"] });
    assert.deepEqual(results[0].violations, [], "a clamp is not a missing code");
    const row = unprovenReadings(results).find(
      (entry) => entry.className === "refusal" && entry.reading.includes("trim"),
    );
    assert.notEqual(row, undefined, "the trim reading remains a reading");
    assert.equal(row.walked, 2, "both clamps are walked");
    assert.equal(row.classification.decided, 1, "the announced clamp is decided");
    assert.equal(row.count, 1, "the silent clamp is what is still open");
    const open = row.sites.filter((site) => site.category !== "decided");
    assert.equal(open.length, 1);
    assert.ok(open[0].label.includes("MAX_LABEL_CHARS"), `the open site names its clamp: ${open[0].label}`);
    assert.match(open[0].why, /without saying so/u, "and says what declaration closes it");
    const decided = row.sites.find((site) => site.category === "decided");
    assert.match(decided.why, /states what it dropped/u, "the decided site names the fact that decided it");
    // The report prints the population and the split, so the two clamps cannot read as one number.
    const report = formatReport(results);
    assert.match(report, /2 walked \(1 decided by this run, 1 need a declaration, 0 cannot be proved statically\)/u);
    t.diagnostic(report.slice(report.indexOf("NOT CLEAN")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("read-path: a projection clamped where it validates is decided, and one that copies its producer is not", (t) => {
  const root = fixture();
  const contract = "host/src/tavern/browser-contract/index.ts";
  const original = read(root, contract);
  try {
    // No Host constant names `rows`, so nothing pairs with the cap by name. One read path slices its own projection to
    // the cap before validating it and cannot exceed it; the other copies whatever its producer handed over, and only
    // a run that feeds 13 rows through it decides that one.
    write(
      root,
      contract,
      `${original}\nconst NotePageV1Schema = strictObject({\n  rows: Type.Array(NoteV1Schema, { maxItems: 12 }),\n});\nexport const PageValidators = Object.freeze({ NotePageV1Schema });\n`,
    );
    write(
      root,
      "host/src/page-route.ts",
      [
        'import { PageValidators } from "./tavern/browser-contract/index.js";',
        "export function readPage(rows: unknown[]): unknown {",
        "  const projected = { rows: rows.slice(0, 12) };",
        '  if (!PageValidators.NotePageV1Schema.Check(projected)) throw new Error("page_invalid");',
        "  return projected;",
        "}",
        "export function readPageCopied(rows: unknown[]): unknown {",
        "  const projected = { rows };",
        '  if (!PageValidators.NotePageV1Schema.Check(projected)) throw new Error("page_invalid");',
        "  return projected;",
        "}",
        "",
      ].join("\n"),
    );
    const results = runAudit({ root, only: ["read-path"] });
    assert.deepEqual(results[0].violations, [], "a clamp at or below the cap is not a finding");
    const row = unprovenReadings(results).find((entry) => entry.className === "read-path");
    assert.notEqual(row, undefined);
    assert.equal(row.walked, 2);
    assert.equal(row.classification.decided, 1, "the clamped projection is decided");
    const decided = row.sites.find((site) => site.category === "decided");
    assert.match(decided.why, /clamps rows to 12/u, "the decided site names the clamp that decided it");
    const open = row.sites.find((site) => site.category !== "decided");
    assert.match(open.why, /a run that feeds 13 rows/u, "the open site names the evidence that would decide it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bounds: a cap the contract publishes as a constant is decided once a writer compares it", (t) => {
  const root = fixture();
  const contract = "host/src/tavern/browser-contract/index.ts";
  const store = "host/src/note-store.ts";
  const originalContract = read(root, contract);
  try {
    // The contract states the ceiling as a constant, so there is one number rather than two. Nothing compares it yet,
    // which is a declaration the writer owes; the moment a Host comparison names that constant, the reading decides the
    // site and stops counting it as unproven - without a literal in either place to pair.
    write(
      root,
      contract,
      `${originalContract}const PUBLISHED_ENTRY_CEILING = 10;\nconst NoteFeedV1Schema = strictObject({\n  entries: Type.Array(NoteV1Schema, { maxItems: PUBLISHED_ENTRY_CEILING }),\n});\nexport const FeedValidators = Object.freeze({ NoteFeedV1Schema });\n`,
    );
    const site = () =>
      unprovenReadings([violationsOf(root, "bounds")])
        .flatMap((row) => row.sites)
        .find((entry) => entry.label.startsWith("NoteFeedV1Schema.entries"));
    const before = site();
    assert.notEqual(before, undefined, "the cap must be walked as unpaired");
    assert.equal(before.category, "needs-declaration");
    assert.match(before.why, /nothing compares against it/u);
    write(
      root,
      store,
      `${read(root, store)}\nexport function acceptFeed(entries: readonly unknown[]): void {\n  if (entries.length > PUBLISHED_ENTRY_CEILING) throw new Error("entries_too_many");\n}\n`,
    );
    const after = site();
    assert.equal(after.category, "decided", "the published constant compared by its writer decides the cap");
    assert.match(after.why, /the cap IS PUBLISHED_ENTRY_CEILING/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the verdict names every survey reading's walk, not only what is left over", () => {
  const root = fixture();
  try {
    // A reading that decided all of its sites and a reading that decided none are the same number if the report prints
    // only what is left over. The survey line and each row's own line carry walked, decided and the two open categories.
    write(
      root,
      "host/src/bounded-text.ts",
      [
        "const MAX_EXCERPT_CHARS = 40;",
        "export function excerpt(value: string): string {",
        "  return value.length <= MAX_EXCERPT_CHARS ? value : `${value.slice(0, MAX_EXCERPT_CHARS)}…`;",
        "}",
        "",
      ].join("\n"),
    );
    const results = runAudit({ root, only: ["refusal"] });
    const report = formatReport(results);
    assert.match(
      report,
      /^survey: \d+ reading\(s\) walked sites this run had to classify - refusal 1 \(1 decided, 0 need a declaration, 0 cannot be proved\)$/mu,
      `the survey line names the population and its split:\n${report}`,
    );
    assert.match(
      report,
      /^\s+1 walked \(1 decided by this run, 0 need a declaration, 0 cannot be proved statically\)$/mu,
      "and the row repeats it in words, so a decided reading cannot read as an empty one",
    );
    assert.match(
      report,
      /^walked and decided by this run \(not counted above, and not counted as clean either\):$/mu,
      "a fully decided reading prints under its own heading, never as part of what is still open",
    );
    assert.match(
      report,
      /^\s+decided  1 site\(s\)$/mu,
      "a fully decided reading still prints the site that decided it",
    );
    assert.equal(totals(results).unproven, 0, "nothing is left open, and the header says zero rather than two");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hygiene reports by kind with a bounded sample, and the unbounded reading keeps every site", () => {
  const root = fixture();
  try {
    // Twelve findings of one kind - three times the sample bound, so the bound has to bite. The real tree reads the
    // same way at 400: one pattern, one dead line. `main` maps `--verbose` and `--all-findings` to this `all` option.
    const names = Array.from({ length: 12 }, (_, index) => `onlyTest${index}`);
    write(
      root,
      "host/src/only-a-test-exports.ts",
      `${names.map((name, index) => `export const ${name} = ${index};`).join("\n")}\n`,
    );
    write(
      root,
      "host/src/only-a-test-exports.test.ts",
      `import test from "node:test";\nimport { ${names.join(", ")} } from "./only-a-test-exports.js";\nvoid [${names.join(", ")}];\ntest("x", () => {});\n`,
    );
    const results = runAudit({ root, only: ["hygiene"] });
    assert.equal(totals(results).violations, 12, "aggregation reports the count it found, not the number it prints");
    const report = formatReport(results).split("\n");
    assert.ok(
      report.some((line) => /test-only export - 12 finding\(s\)/u.test(line)),
      `the kind line must carry its count:\n${report.join("\n")}`,
    );
    assert.equal(
      report.filter((line) => /onlyTest\d+/u.test(line)).length,
      10,
      "the report prints at most ten sites of one kind",
    );
    assert.ok(
      report.some((line) => /2 more site\(s\) of this kind/u.test(line)),
      "the report says how many sites the sample left out",
    );
    const every = formatReport(results, { all: true }).split("\n");
    assert.equal(every.filter((line) => /onlyTest\d+/u.test(line)).length, 12, "--all-findings keeps every site");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the audit reports its own shape and --only narrows the run", () => {
  const root = fixture();
  try {
    const all = runAudit({ root });
    assert.deepEqual(
      all.map((entry) => entry.id),
      [
        "read-path",
        "bounds",
        "refusal",
        "codes",
        "routes",
        "fields",
        "catalogue",
        "prompt",
        "promises",
        "hygiene",
        "duplication",
      ],
      "the class list is the audit's own contract",
    );
    assert.deepEqual(
      runAudit({ root, only: ["bounds"] }).map((entry) => entry.id),
      ["bounds"],
    );
    const summary = totals(all);
    assert.equal(summary.classes, 11);
    assert.ok(summary.declared > 0, "the audit must walk something");
    assert.deepEqual(
      ADVISORY_READINGS.map((entry) => `${entry.className}: ${entry.kind}`),
      ["hygiene: test-only export"],
      "a reading leaves ADVISORY_READINGS when its findings stop being a ruling the owner has not taken",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real tree is audited without throwing, and its findings are reported", (t) => {
  const results = runAudit({
    only: [
      "read-path",
      "bounds",
      "refusal",
      "codes",
      "routes",
      "fields",
      "prompt",
      "promises",
      "hygiene",
      "duplication",
    ],
  });
  const summary = totals(results);
  t.diagnostic(
    `real tree: ${summary.classes} classes, ${summary.declared} declared items, ${summary.violations} violations`,
  );
  for (const result of results)
    t.diagnostic(`${result.id}: ${result.declared} declared, ${result.violations.length} violation(s)`);
  assert.equal(results.length, 10);
  assert.ok(summary.declared > 100, "the real tree declares far more than a hundred audited items");
  const duplication = results.find((result) => result.id === "duplication");
  assert.ok(duplication.declared > 10, "the duplication class walks the tree's own decision-verb functions");
});

test("bounds: a cap that names its own constant is not re-paired with an unrelated same-named one", (t) => {
  // Measured 2026-11-29 on the real tree: `PresetEntrySetEnabledCommandV1Schema.identifier` capped at 256 through its own
  // constant was scored against `MAX_IDENTIFIER_LENGTH` (128) in `companion-interruption.ts` - a STOP/source-event id in a
  // module that has nothing to do with a Tavern world-book entry - and the false pair decided the whole audit as a blocking
  // `bounds` disagreement. A cap that names a constant IS the declaration; nothing may overrule it by name affinity.
  const root = fixture();
  try {
    // The unrelated constant a name-affinity pairing would choose for `identifier`, in a module of its own.
    write(root, "host/src/interruption-ids.ts", "const MAX_IDENTIFIER_LENGTH = 128;\n");
    const contractPath = "host/src/tavern/browser-contract/index.ts";
    const contract = read(root, contractPath);
    write(
      root,
      contractPath,
      contract.replace(
        "const NoteV1Schema = strictObject({",
        [
          "const MAX_ENTRY_IDENTIFIER_LENGTH = 256;",
          "const EntryV1Schema = strictObject({",
          "  identifier: Type.String({ minLength: 1, maxLength: MAX_ENTRY_IDENTIFIER_LENGTH }),",
          "});",
          "const NoteV1Schema = strictObject({",
        ].join("\n"),
      ),
    );
    const named = violationsOf(root, "bounds");
    assert.deepEqual(
      named.violations,
      [],
      `a cap naming its own constant must not be compared with another module's constant:\n${named.notes.join("\n")}`,
    );
    // The same cap as a bare literal IS paired by name - which is the reading this exception is narrow to.
    write(
      root,
      contractPath,
      read(root, contractPath).replace("maxLength: MAX_ENTRY_IDENTIFIER_LENGTH", "maxLength: 256"),
    );
    const bare = violationsOf(root, "bounds");
    assert.ok(
      bare.violations.some((violation) => violation.where.includes("interruption-ids.ts")),
      `a bare literal is still paired by name, got ${bare.violations.map((violation) => violation.where).join(", ")}`,
    );
    t.diagnostic("named cap: no pair; bare literal: paired with the same-named constant");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
