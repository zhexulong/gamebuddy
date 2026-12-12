// red-proof: history  the pre-fix emitter and renderer (HEAD `30ad89d0a`) make the last case here fail with
//   `machine_token_in_rendered_fact` and `(O)433 的种子手里还有 7 颗没种下去`, and the leaking-session case perform the
//   same violation in a fixture: `machine_token_in_run_text` naming the file and the line
// red-proof: history  a `MACHINE_TOKEN_CLASSES` without `unexpanded_localisation_markup` makes the case below find nothing in
//   `[LocalizedText Strings\\Buildings:Barn_Name]`, which is the value `multiplayer-loop-c0483a92`'s `doorTargets` rows
//   published and HEAD `1811a8457`'s `BuildingDisplayName` produced
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkRenderedFacts,
  declaredCodeWords,
  emittedShapes,
  expandShape,
  machineFieldHeads,
  machineTokenFindings,
  proseSegments,
  renderRun,
  renderStatic,
  scanRunSessions,
  sessionFiles,
} from "./check-agent-input-hygiene.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const readTree = (path) => readFileSync(resolve(REPOSITORY_ROOT, path), "utf8");

/** A producer with the declarations and the emitters a case needs. */
const producerWith = ({ kinds, emitters }) =>
  `export const SHORTFALL_FACT_KINDS = Object.freeze([${kinds.map((kind) => `"${kind}"`).join(", ")}]);\n${emitters}\n`;

/** A renderer that says the fact as itself: the pre-fix shape, where the machine spelling reached the sentence. */
const echoRender = (fact) => [fact];
/** A renderer that speaks a sentence and drops the machine half. */
const speakingRender = () => ["还差的：（一句中文）"];

/** A run directory holding one session record, written at `<run>/runtime-root/…/sessions/<name>.jsonl`. */
function runWith(records, name = "session.jsonl") {
  const run = mkdtempSync(join(tmpdir(), "input-hygiene-"));
  const sessions = join(run, "runtime-root", "contexts", "abc", "surface-sessions", "game-1", "sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, name), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  return run;
}

const message = (role, text) => ({ type: "message", message: { role, content: [{ type: "text", text }] } });

test("a machine token is named by its class, and a sentence that says the same thing in words is not one", () => {
  assert.deepEqual(machineTokenFindings("身上带着 5 份 防风草种子；07:00（清晨）；位置: 农场"), []);
  assert.deepEqual(
    machineTokenFindings("还差的：(O)433 的种子一颗不剩了").map((finding) => [finding.class, finding.token]),
    [["qualified_item_id", "(O)433"]],
    "a qualified item id in a sentence is the measured defect",
  );
  assert.deepEqual(
    machineTokenFindings("位置: FarmHouse9efb61e8-5dd2-4a23-a6ed-e13b9e6d249d；脚下: (3, 11)").map(
      (finding) => finding.token,
    ),
    ["FarmHouse9efb61e8-5dd2-4a23-a6ed-e13b9e6d249d"],
    "a runtime handle is named once, as the whole word a reader would grep",
  );
  assert.deepEqual(
    machineTokenFindings("石头 槽 6 slot=6；reasonCode=gift_given").map((finding) => finding.class),
    ["evidence_tail", "evidence_tail"],
    "the Mod's evidence literal is its own class",
  );
  assert.deepEqual(
    machineTokenFindings("还差的：nothing_sown", { codes: ["nothing_sown"] }).map((finding) => finding.token),
    ["nothing_sown"],
    "a declared code word is refused when the caller declares the vocabulary it is looking for",
  );
  assert.deepEqual(
    machineTokenFindings("还差的：nothing_sown"),
    [],
    "and with no declared vocabulary the same words are prose - which is why the run mode passes none",
  );
});

test("a building name that reached the model as unexpanded localisation markup is named by its own class", () => {
  const markup = "[LocalizedText Strings\\Buildings:Barn_Name]";
  assert.deepEqual(
    machineTokenFindings(`门通往 ${markup}`).map((finding) => [finding.class, finding.token]),
    [["unexpanded_localisation_markup", markup]],
    "a `Data` row's name is token text until the engine parses it, and the whole markup is the token a reader would grep",
  );
  assert.deepEqual(
    machineTokenFindings("门通往 谷仓"),
    [],
    "the word the same row shows is a label, so the class must not swallow the parsed name",
  );

  const source = producerWith({ kinds: ["seed_ledger"], emitters: "const line = `seed_ledger:${item}`;" });
  const leaking = checkRenderedFacts({ kinds: ["seed_ledger"], source, render: () => [`还差的：${markup}`] });
  assert.deepEqual(
    leaking.findings.map((finding) => [finding.class, finding.token]),
    [["unexpanded_localisation_markup", markup]],
    "the static population renders through the same token set, so a producer that forgets to parse is red here",
  );
  const lines = [];
  assert.equal(renderStatic(leaking, { out: { write: (line) => lines.push(line) } }), 1);
  assert.match(
    lines.join(""),
    /machine_token_in_rendered_fact:seed_ledger · unexpanded_localisation_markup/u,
    "the line names the class and the fact that leaked",
  );

  const heads = machineFieldHeads(readTree("host/src/fact-brief.ts"));
  const run = runWith([message("user", `门通往 ${markup}`)]);
  const reading = scanRunSessions({ runDirectory: run, heads });
  assert.deepEqual(
    reading.findings.map((finding) => [finding.line, finding.class]),
    [[1, "unexpanded_localisation_markup"]],
    "and a run whose prose carried it is named by file and line",
  );
});

test("the address heads come from the composer's own declaration, and an absent one blocks rather than passes", () => {
  const heads = machineFieldHeads(readTree("host/src/fact-brief.ts"));
  assert.ok(
    Array.isArray(heads) && heads.length >= 2,
    `the composer declares the heads it fills with addresses: ${heads}`,
  );
  assert.equal(
    machineFieldHeads("export const ADDRESSABLE_ROWS_HEAD = 可指代的行：\n"),
    null,
    "an unresolvable head is null",
  );

  const prose = proseSegments(
    [
      "还差的：(O)433 的种子一颗不剩了",
      `${heads[0]}石头 槽 6 (O)390；干草 槽 8 (O)178`,
      '{"qualifiedItemId":"(O)472"}',
      "reasonCode=gift_given;location=Farm;item=(O)472",
      "位置: 农场",
    ].join("\n"),
    heads,
  );
  assert.deepEqual(
    prose,
    ["还差的：(O)433 的种子一颗不剩了", "位置: 农场"],
    "an address, a payload and a k=v tail are not prose",
  );
});

test("the shapes come from the producer's own emitters, and an optional segment is sampled through both branches", () => {
  const source = producerWith({
    kinds: ["seed_ledger", "nothing_sown"],
    emitters: [
      "const line = (seed) =>",
      '  `seed_ledger:${seed.item}${seed.name === null ? "" : `:${seed.name}`}:sown=${seed.sown}` +',
      "  `;left=${seed.left}`;",
      'const blank = ["nothing_sown"];',
    ].join("\n"),
  });
  const shapes = emittedShapes(source, "seed_ledger");
  assert.equal(shapes.length, 1, `the two literals are one shape: ${shapes.join(" | ")}`);
  assert.deepEqual(
    expandShape(shapes[0]),
    ["seed_ledger:(O)433:sown=7;left=7", "seed_ledger:(O)433:混合种子:sown=7;left=7"],
    "the item is spelled the way the Mod spells it, and the optional name is sampled present and absent",
  );
  assert.deepEqual(emittedShapes(source, "nothing_sown"), ["nothing_sown"], "a bare literal is a shape too");
  assert.deepEqual(
    declaredCodeWords([{ kind: "seed_supply", fact: "seed_supply:no_shop_open@1830" }]),
    ["no_shop_open", "seed_supply"],
    "a payload word after a kind's colon is a code the producer declares",
  );
});

test("the declaration of kind names is not an emission, so no kind samples itself as a bare word", () => {
  const source = producerWith({ kinds: ["nothing_bought"], emitters: "const nothing = [];" });
  assert.deepEqual(emittedShapes(source, "nothing_bought"), []);
  const reading = checkRenderedFacts({ kinds: ["nothing_bought"], source, render: echoRender });
  assert.equal(reading.findings.length, 0, "a kind nothing emits is not rendered at all");
  assert.match(reading.blocked[0], /shortfall_fact_without_a_sample_shape:nothing_bought/u);
});

test("a renderer that echoes the fact puts a machine token in the sentence, and the gate names the kind and the line", () => {
  const source = producerWith({ kinds: ["seed_ledger"], emitters: "const line = `seed_ledger:${item}:sown=${n}`;" });
  const leaking = checkRenderedFacts({ kinds: ["seed_ledger"], source, render: echoRender });
  const codes = leaking.findings.map((finding) => `${finding.class}:${finding.token}`);
  assert.deepEqual(
    codes,
    ["qualified_item_id:(O)433", "evidence_tail:sown=7", "declared_code_word:seed_ledger"],
    "the id, the Mod's own count and the kind name are each named",
  );
  assert.equal(leaking.findings[0].kind, "seed_ledger", "and the fact that leaked is named");

  const speaking = checkRenderedFacts({ kinds: ["seed_ledger"], source, render: speakingRender });
  assert.deepEqual(speaking.findings, [], "a renderer that speaks the sentence passes");
  assert.equal(speaking.examined, 1);
  assert.equal(speaking.rendered, 1, "one kind, one shape, one rendered line");
});

test("a pass names its population, and a producer that declares no kind is blocked rather than green", () => {
  const passing = checkRenderedFacts({
    kinds: ["tilled_not_sown"],
    source: producerWith({ kinds: ["tilled_not_sown"], emitters: "const line = `tilled_not_sown:${n}`;" }),
    render: speakingRender,
  });
  const lines = [];
  assert.equal(renderStatic(passing, { out: { write: (line) => lines.push(line) } }), 0);
  assert.match(
    lines.join(""),
    /examined 1 kind\(s\) · rendered 1 · findings 0/u,
    "a zero finding count carries its population",
  );

  const empty = checkRenderedFacts({ kinds: [], source: "const nothing = 1;\n", render: speakingRender });
  const reasons = [];
  assert.equal(renderStatic(empty, { out: { write: (line) => reasons.push(line) } }), 2, "a zero population blocks");
  assert.match(reasons.join(""), /agent_input_hygiene_blocked:no_declared_fact_kind/u);
});

test("a leaking session is named by file and line, and the address rows and payloads beside it are not", () => {
  const heads = machineFieldHeads(readTree("host/src/fact-brief.ts"));
  const run = runWith([
    message("user", "还差的：(O)433 的种子一颗不剩了\n位置: FarmHouse9efb61e8"),
    message("user", `${heads[0]}石头 槽 6 (O)390`),
    message("toolResult", '{"answer":{"qualifiedItemId":"(O)472"}}'),
    message("assistant", "我刚才说：(O)999 只是我自己的话"),
  ]);
  const reading = scanRunSessions({ runDirectory: run, heads });
  assert.equal(reading.examined, 1, "one session file");
  assert.deepEqual(
    reading.findings.map((finding) => [finding.line, finding.class, finding.token]),
    [
      [1, "qualified_item_id", "(O)433"],
      [1, "internal_uuid_suffix", "FarmHouse9efb61e8"],
    ],
    "the address row, the JSON payload and the model's own output are outside the population",
  );
  assert.match(reading.findings[0].file, /sessions\/session\.jsonl$/u);

  const lines = [];
  const exit = renderRun(reading, { heads, runDirectory: run, out: { write: (line) => lines.push(line) } });
  assert.equal(exit, 1, "a finding exits red");
  assert.match(lines.join(""), /machine_token_in_run_text:.+session\.jsonl:1 · qualified_item_id `\(O\)433`/u);
});

test("a run with no session record, or a composer with no readable head, is blocked rather than passed", () => {
  const empty = mkdtempSync(join(tmpdir(), "input-hygiene-empty-"));
  const heads = machineFieldHeads(readTree("host/src/fact-brief.ts"));
  assert.deepEqual(sessionFiles(empty), []);
  const lines = [];
  const reading = scanRunSessions({ runDirectory: empty, heads });
  assert.equal(renderRun(reading, { heads, runDirectory: empty, out: { write: (line) => lines.push(line) } }), 2);
  assert.match(lines.join(""), /agent_input_hygiene_blocked:no_session_record/u);

  const run = runWith([message("user", "还差的：(O)433")]);
  const unreadable = [];
  assert.equal(
    renderRun(scanRunSessions({ runDirectory: run, heads: [] }), {
      heads: [],
      runDirectory: run,
      out: { write: (line) => unreadable.push(line) },
    }),
    2,
    "with no address head every address line would be read as prose, so the reading is not one",
  );
  assert.match(unreadable.join(""), /agent_input_hygiene_blocked:no_declared_address_head/u);
});

/**
 * THE TREE'S OWN PAIR, WHICH IS THE POINT OF THE GATE.
 *
 * The pre-fix renderer spoke `(O)433 的种子一颗不剩了` - measured in `multiplayer-loop-460e2549`, and reproduced by this
 * case on HEAD's bytes - and this case refuses it for every declared kind, not for the one id somebody remembered.
 */
test("every declared shortfall fact reaches the model as words, and the population is what the producer declares", () => {
  const reading = checkRenderedFacts();
  const report = [];
  renderStatic(reading, { out: { write: (line) => report.push(line) } });
  assert.deepEqual(reading.blocked, [], `every declared kind has a sample shape: ${reading.blocked.join(", ")}`);
  assert.ok(reading.examined >= 8, `the producer declares its kinds, so a zero here is a broken reading: ${report[0]}`);
  assert.ok(reading.rendered >= reading.examined, `every kind is rendered at least once: ${report[0]}`);
  assert.deepEqual(
    reading.findings.map((finding) => `machine_token_in_rendered_fact:${finding.kind}:${finding.token}`),
    [],
    `a shortfall sentence carried a machine token:\n${report.join("")}`,
  );
});
