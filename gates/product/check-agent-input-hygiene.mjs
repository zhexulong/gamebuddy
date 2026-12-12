#!/usr/bin/env node
// red-proof: history  the pre-fix emitter and renderer (HEAD `30ad89d0a`, where `seedLedgerLine` carried the item id and
//   `renderShortfallFact` spoke it) -> exit 1 naming `machine_token_in_rendered_fact:seed_ledger` and quoting
//   `(O)433 的种子一颗不剩了`; the same shape measured live in `multiplayer-loop-460e2549`, whose session line 68 reads
//   `还差的：(O)433 的种子一颗不剩了；(O)472 的种子一颗不剩了` -> `machine_token_in_run_text`
// red-proof: history  HEAD `1811a8457`'s building-name reader (`farmhandexecutioncontroller.doortarget.cs`,
//   `BuildingDisplayName`) published a `Data/Buildings` row's `Name` unparsed, and `multiplayer-loop-c0483a92`'s
//   `doorTargets` rows carried `displayName` `[LocalizedText Strings\Buildings:Greenhouse_Name]` and two more - the
//   engine's own markup, read by her as a name -> `unexpanded_localisation_markup` in either mode
// red-proof: self-check  `gates/product/check-agent-input-hygiene.test.mjs` renders a leaking function and scans a leaking
//   session -> `machine_token_in_rendered_fact`, `machine_token_in_run_text` and `agent_input_hygiene_blocked`
/**
 * A LINE A MODEL READS IS PROSE - OR IT IS AN ADDRESS UNDER A HEAD.
 *
 * WHY (measured round 30, `multiplayer-loop-460e2549`). The wake line the model read at 12:30 said
 * `还差的：(O)433 的种子一颗不剩了；(O)472 的种子一颗不剩了` - two qualified item ids welded into a Chinese sentence
 * because `renderShortfallFact` printed the machine fact's own spelling into the sentence it composed. The shape already
 * has ONE case-level falsifier, `host/src/a-line-the-model-reads-is-not-a-machine-token.test.ts`, and its population is the
 * fact COMPOSER: the shortfall renderer, a `stardew_observe` summary and a run's own sessions were outside it, so the defect
 * class had a test and no gate. This is that gate.
 *
 * TWO MODES, because two populations need it and only one of them needs a run.
 *
 * STATIC (L0; no game, no run, no model). The population is the DECLARED fact producers, derived by reading the
 * declarations rather than typed here: every frozen array the producer module exports under a `SHORTFALL_*` name
 * (`SHORTFALL_FACT_KINDS` today), and for each kind every SHAPE the producer's own source emits for it - the template
 * literals its builders write (a `+` chain joined, an optional segment expanded through both of its branches, since a
 * renderer has to speak both) and the plain literals (`"nothing_sown"`, `"seed_supply:not_observed"`). Each shape is filled
 * from `SAMPLE_ATOMS` into the smallest fact that spells it, rendered through the REAL renderer (imported from the runner:
 * `morningStallNudgeLines` is the sink and `renderShortfallFact` is the only thing that decides what a fact reads as), and
 * refused if the output carries a machine token. None of `seed_ledger`'s regexes are restated here - a copy would be the
 * one that goes stale.
 *
 * RUN (`--run <directory>`). The population is the natural-language channels that reached a model in that run:
 * `sessions/*.jsonl`, `user` and `toolResult` text only (an `assistant` message is the model's own output, not its input).
 * What this repository already DECLARES structured is stripped first - the composer's own address heads
 * (`MACHINE_FIELD_HEADS` in `host/src/fact-brief.ts`, read from that declaration), a `k=v` evidence tail, and a payload that
 * is JSON, because JSON is what structured means - so an address is never mistaken for a sentence. Everything left is prose
 * the model read, and a token in it is a finding naming the file and the line.
 *
 * THE TOKEN SET IS ONE DECLARATION (`MACHINE_TOKEN_CLASSES`), and both modes read it. Static mode also passes the CODE WORDS
 * the producer declares: the kind names themselves, plus every word it writes after a kind's colon (`no_shop_open`,
 * `not_observed`). Run mode passes none, and that is a statement rather than an omission: a run carries no declaration of
 * the codes it was spoken with, so the structural classes - `(O)123`, an internal UUID and a `Data` row's
 * `[LocalizedText …]` markup - are the ones that need no vocabulary.
 *
 * WHAT THIS DOES NOT JUDGE. An id under an address head is not a finding - the model copies it into the next tool argument,
 * and deleting it would delete the step the line describes. A `k=v` tail is the Mod's evidence, printed verbatim by design
 * (`fact-brief.ts`'s `ADDRESSABLE_FACTS_HEAD`). A raw `reasonCode` in the fact brief's prose is the same defect class and
 * belongs to that producer's own falsifier; this gate's static population is the shortfall producer's sentences.
 *
 * A ZERO POPULATION BLOCKS. A producer that exports no kind, a kind whose shape this gate cannot read to a fact, or a run
 * directory with no readable session/`sessions/*.jsonl` is exit 2 naming the reason: a gate that measured nothing agrees
 * with itself.
 *
 * USAGE:
 *   node gates/product/check-agent-input-hygiene.mjs                 # the declared producers, this tree
 *   node gates/product/check-agent-input-hygiene.mjs --run <dir>     # one run's sessions
 */

// source-invariant: whether a rendered fact carries a machine token is a property of two ends no compiler relates - the
//   shapes `tools/lib/day-shortfall-facts.mjs` writes and the branches of the runner's `renderShortfallFact` - and whether
//   a run's prose carried one is a property of bytes on disk, so both readings are text.
// source-expiry: when the producer publishes each fact's shape beside `SHORTFALL_FACT_KINDS` as a descriptor a consumer
//   imports, read that descriptor and delete the template reading here.

export const gateDeclaration = {
  id: "check-agent-input-hygiene",
  domain: "product",
  tier: "l1",
  kind: "contract",
};

import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { morningStallNudgeLines } from "../../tools/run-stardew-native-local-player-paired-companion-live-run.mjs";
import * as shortfallProducer from "../../tools/lib/day-shortfall-facts.mjs";
import { withoutComments } from "./check-exhaustive-fact-renderers.mjs";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The producer whose declarations and shapes the static mode reads. */
export const PRODUCER_PATH = "tools/lib/day-shortfall-facts.mjs";
/** The runner that owns `renderShortfallFact`; the static mode renders through its exported sink, never through a copy. */
export const RENDERER_PATH = "tools/run-stardew-native-local-player-paired-companion-live-run.mjs";
/** The composer that declares which of its own lines are addresses rather than sentences. */
export const COMPOSER_PATH = "host/src/fact-brief.ts";

/** The day sentence a sample fact is spoken inside; its own words carry no token, so a finding is the fact's. */
const SAMPLE_DAY = "门口开一条长地";

//
// THE TOKEN SET - one declaration, read by both modes.
//

/**
 * A `k=v` field, as the Mod writes one: `slot=6`, `location=Farm`, `reasonCode=gift_given`.
 *
 * ONE SPELLING, TWO USES: the class below refuses it inside a rendered sentence, and the run mode strips it because
 * `ADDRESSABLE_FACTS_HEAD` says it is an address printed verbatim by design. Two copies of this shape would disagree the
 * first time the Mod added a separator.
 */
const EVIDENCE_FIELD = String.raw`[a-z][A-Za-z0-9_]*=(?:[^\s；;，,。：:()]|\([^)\s]*\))*`;

/** The classes of machine token a line must not carry, each with the producer that spells it that way. */
export const MACHINE_TOKEN_CLASSES = Object.freeze([
  Object.freeze({
    id: "qualified_item_id",
    pattern: /[(（][A-Z]{1,3}[)）][A-Za-z0-9_]+/gu,
    provenance:
      "the Mod's own qualification of an item or tool (`(O)472`, `(BC)130`, `(T)Hoe`) - bridge-v1's `qualifiedItemId`",
  }),
  Object.freeze({
    id: "internal_uuid_suffix",
    pattern: /(?<![\p{L}\p{N}_-])[\p{L}_][\p{L}\p{N}_-]*[0-9a-f]{8}(?![\p{L}\p{N}_-])/gu,
    provenance:
      "a runtime handle carrying its own hex identity (`FarmHouse9efb61e8-5dd2-…`, `plan_308_ce3c6d0a9df91b3e`) - a " +
      "location, a session or a plan key",
  }),
  Object.freeze({
    id: "evidence_tail",
    pattern: new RegExp(String.raw`(?:^|[^\p{L}\p{N}_])(${EVIDENCE_FIELD})`, "gu"),
    provenance:
      "the Mod's evidence literal, printed verbatim under an address head by design (`reasonCode=gift_given`)",
  }),
  Object.freeze({
    id: "unexpanded_localisation_markup",
    pattern: /\[LocalizedText[^\]\n]*\]?/gu,
    provenance:
      "the engine's own token text, never a label (`[LocalizedText Strings\\Buildings:Barn_Name]`) - a `Data` row names a " +
      "building or a place with markup, and only `TokenParser.ParseText` turns it into the word the game shows",
  }),
]);

/** The word a declared code is looked for as: bounded, so `seed_ledger` inside `seed_ledger_v2` is a different word. */
const codeWordPattern = (code) =>
  new RegExp(String.raw`(?<![\p{L}\p{N}_])${code.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\p{L}\p{N}_])`, "gu");

/**
 * Every machine token in one line of text.
 *
 * `codes` is the vocabulary the CALLER's own declaration calls machine-shaped; static mode passes the producer's kind names
 * and the payload words it writes after a colon, run mode passes nothing because a run declares no such list.
 */
export function machineTokenFindings(text, { codes = [] } = {}) {
  const findings = [];
  for (const entry of MACHINE_TOKEN_CLASSES)
    for (const match of String(text).matchAll(entry.pattern))
      findings.push({ class: entry.id, token: match[1] ?? match[0] });
  for (const code of codes)
    for (const match of String(text).matchAll(codeWordPattern(code)))
      findings.push({ class: "declared_code_word", token: match[0] });
  return findings;
}

//
// WHAT THIS REPOSITORY DECLARES STRUCTURED
//

/**
 * The composer's own list of the lines that carry an address rather than a sentence, read from `MACHINE_FIELD_HEADS`.
 *
 * The members are identifiers (`ADDRESSABLE_ROWS_HEAD`, `ADDRESSABLE_FACTS_HEAD`), so each is resolved to its literal in the
 * same file: a head this reader cannot resolve means the run mode cannot tell an address from a sentence, and `null` says so
 * rather than leaving every address line to be read as prose.
 */
export function machineFieldHeads(source) {
  const declaration = /export const MACHINE_FIELD_HEADS[^=]*=\s*Object\.freeze\(\[([^\]]*)\]/u.exec(source);
  if (declaration === null) return null;
  const heads = [];
  for (const identifier of declaration[1].matchAll(/[A-Za-z_][A-Za-z0-9_]*/gu)) {
    const literal = new RegExp(String.raw`export const ${identifier[0]}\s*=\s*"([^"]+)"`, "u").exec(source);
    if (literal === null) return null;
    heads.push(literal[1]);
  }
  return heads.length === 0 ? null : heads;
}

/** Is this text a payload rather than a sentence? A tool answer that is JSON is the machine's own spelling. */
function isPayload(text) {
  if (!(text.startsWith("{") || text.startsWith("["))) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The prose one channel carried, with what this repository declares structured taken out.
 *
 * Three exclusions, each a declaration rather than a judgement: an address line (a head above), a payload that is JSON, and
 * an `evidence_tail` - the Mod's own field literal, which `ADDRESSABLE_FACTS_HEAD` prints verbatim on purpose.
 */
export function proseSegments(text, heads) {
  const segments = [];
  for (const line of String(text).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (heads.some((head) => trimmed.startsWith(head))) continue;
    if (isPayload(trimmed)) continue;
    const stripped = trimmed
      .replace(new RegExp(EVIDENCE_FIELD, "gu"), "")
      .replace(/^[；;，,、\s]+|[；;，,、\s]+$/gu, "");
    if (stripped !== "") segments.push(stripped);
  }
  return segments;
}

//
// READING A SHAPE OUT OF THE PRODUCER'S OWN SOURCE
//

/** The pairs a template or an expression can open, so one reader can walk every one of them. */
const REGION_CLOSER = Object.freeze({ "{": "}", "(": ")", "[": "]", '"': '"', "'": "'", "`": "`" });

/**
 * One region of source, from the opener at `index` to just past its closer, or `null` when it does not close.
 *
 * A `${` inside a template is a region of its own, which is why the walk handles them together: a reader that stopped at
 * the first `}` would cut `seed_ledger`'s optional segment in half and sample a fact no builder writes.
 */
function regionEnd(text, index) {
  const opener = text[index];
  const closer = REGION_CLOSER[opener];
  if (closer === undefined) return null;
  const nested = opener === "{" || opener === "(" || opener === "[";
  let cursor = index + 1;
  while (cursor < text.length) {
    const character = text[cursor];
    if (character === "\\") {
      cursor += 2;
      continue;
    }
    if (character === closer) return cursor + 1;
    if (opener === "`" && character === "$" && text[cursor + 1] === "{") {
      const expression = regionEnd(text, cursor + 1);
      if (expression === null) return null;
      cursor = expression;
      continue;
    }
    if (nested) {
      const inner = regionEnd(text, cursor);
      if (inner !== null) {
        cursor = inner;
        continue;
      }
    }
    cursor += 1;
  }
  return null;
}

/** The three openers a quoted literal can have; every other character is not a literal. */
const QUOTED_OPENER = new Set(['"', "'", "`"]);

/** The text between a quote or a backtick and its closer, and where the closer sits. */
function readQuoted(source, index) {
  if (!QUOTED_OPENER.has(source[index])) return null;
  const end = regionEnd(source, index);
  return end === null ? null : { text: source.slice(index + 1, end - 1), end };
}

/** A template literal's text (placeholders intact) and where its closing backtick sits, or `null`. */
const readTemplate = readQuoted;

/**
 * The whole shape an emitter writes at `start`: the template there, joined with every literal the `+` chain continues with.
 *
 * `seedLedgerLine` is one shape in two literals (the counts continue on the next line), and half a shape is a fact no
 * renderer has a branch for - which would read as a rendering defect that is this reader's own.
 */
function readShapeChain(source, start) {
  const first = readTemplate(source, start);
  if (first === null) return null;
  let shape = first.text;
  let cursor = first.end;
  for (;;) {
    const join = /^\s*\+\s*/u.exec(source.slice(cursor));
    if (join === null) return shape;
    const next = cursor + join[0].length;
    const quoted = source[next] === "`" ? readTemplate(source, next) : readQuoted(source, next);
    if (quoted === null) return shape;
    shape += quoted.text;
    cursor = quoted.end;
  }
}

const startsShape = (text, kind) => text === kind || text.startsWith(`${kind}:`);

/** The kind-name declaration itself: a list of NAMES, so a literal inside it is not an emission. */
const DECLARATION_HEAD = "SHORTFALL_FACT_KINDS = Object.freeze([";

const withoutDeclaration = (code) => {
  const at = code.indexOf(DECLARATION_HEAD);
  if (at < 0) return code;
  const end = code.indexOf("])", at);
  return end < 0 ? code : `${code.slice(0, at)}${code.slice(end + 2)}`;
};

/**
 * The shapes the producer writes for one kind, as its own source spells them.
 *
 * THE DECLARATION IS CUT OUT FIRST. Every kind name appears as a literal inside `SHORTFALL_FACT_KINDS`, so a reader that
 * accepted any literal would let every kind "sample" itself as a bare word no builder ever emits, and the renderer would be
 * judged on a fact that cannot occur.
 */
export function emittedShapes(source, kind) {
  const body = withoutDeclaration(withoutComments(source));
  const shapes = new Set();
  let index = 0;
  while (index < body.length) {
    const character = body[index];
    const literal = character === "`" ? readTemplate(body, index) : readQuoted(body, index);
    if (literal === null) {
      index += 1;
      continue;
    }
    if (startsShape(literal.text, kind)) {
      const shape = character === "`" ? readShapeChain(body, index) : literal.text;
      if (shape !== null) shapes.add(shape);
    }
    index = literal.end;
  }
  return [...shapes].sort();
}

//
// SAMPLING A SHAPE
//

/**
 * The values a shape is sampled with, picked by what the placeholder's own expression names.
 *
 * `seed_ledger`'s item is the Mod's `item` field, so the smallest sample that is a REAL fact spells it the way the Mod does
 * (`(O)433`); a display name is a name; an hour is an hour; anything else is a small count. This is the one place a value is
 * chosen, and it is chosen from the producer's own vocabulary rather than from the renderer's.
 */
const SAMPLE_ATOMS = Object.freeze([
  Object.freeze({ role: "item", names: /item/iu, value: "(O)433" }),
  Object.freeze({ role: "name", names: /name/iu, value: "混合种子" }),
  Object.freeze({ role: "stamp", names: /stamp|hhmm/iu, value: "@1830" }),
  Object.freeze({ role: "count", names: /[\s\S]/u, value: "7" }),
]);

const atomFor = (expression) => SAMPLE_ATOMS.find((candidate) => candidate.names.test(expression))?.value ?? "7";

/**
 * The values a placeholder can take: one atom, or - when the placeholder is a conditional - every literal branch it offers.
 *
 * An optional segment (`seed.name === null ? "" : \`:${seed.name}\``) is spelled as a conditional, so the shape has two
 * forms and a renderer has a branch for each. Sampling only one would let the other leak a token unmeasured.
 */
function placeholderValues(expression) {
  const conditional = expression.indexOf("?");
  if (conditional < 0) return [atomFor(expression)];
  const values = [];
  for (let index = conditional; index < expression.length; ) {
    const character = expression[index];
    const literal = character === "`" ? readTemplate(expression, index) : readQuoted(expression, index);
    if (literal === null) {
      index += 1;
      continue;
    }
    values.push(...(character === "`" ? expandShape(literal.text) : [literal.text]));
    index = literal.end;
  }
  return values.length === 0 ? [atomFor(expression)] : values;
}

/**
 * Every fact one shape can be: each placeholder filled, and each conditional placeholder expanded through all its branches.
 *
 * An empty result means this reader could not parse the shape at all, which the caller reports by name rather than sampling
 * a fact no builder writes.
 */
export function expandShape(text) {
  const at = text.indexOf("${");
  if (at < 0) return [text];
  const end = regionEnd(text, at + 1);
  if (end === null) return [];
  const head = text.slice(0, at);
  const tail = text.slice(end);
  const facts = [];
  for (const value of placeholderValues(text.slice(at + 2, end - 1)))
    for (const rest of expandShape(tail)) facts.push(head + value + rest);
  return facts;
}

/**
 * The declared code words a rendered sentence must not carry: the kind names, plus the words each shape writes right after
 * a kind's colon (`seed_supply:no_shop_open@1830` -> `no_shop_open`).
 */
export function declaredCodeWords(samples) {
  const words = new Set();
  for (const { kind, fact } of samples) {
    words.add(kind);
    const payload = new RegExp(`^${kind}:([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`, "u").exec(fact);
    if (payload !== null) words.add(payload[1]);
  }
  return [...words].sort();
}

//
// STATIC MODE - the declared fact producers, rendered through the real renderer.
//

/** The frozen arrays of kind names the producer module declares, under any `SHORTFALL_*` name. */
const PRODUCER_TABLE = /^SHORTFALL_[A-Z0-9_]+$/u;

/** Every kind the producer's own declarations name, sorted so a reading is comparable across runs. */
export function declaredKinds(module) {
  const kinds = new Set();
  for (const [name, value] of Object.entries(module))
    if (PRODUCER_TABLE.test(name) && Array.isArray(value))
      for (const entry of value) if (typeof entry === "string") kinds.add(entry);
  return [...kinds].sort();
}

/** The real renderer, reached through the sink that puts a fact in front of the model. */
const defaultRender = (fact) => morningStallNudgeLines(SAMPLE_DAY, [fact]);

/** The samples one declared kind yields, and the reason it yielded none when that is the answer. */
function samplesOf(kind, producerSource) {
  const shapes = emittedShapes(producerSource, kind);
  if (shapes.length === 0)
    return {
      samples: [],
      blocked: `shortfall_fact_without_a_sample_shape:${kind}: ${PRODUCER_PATH} declares it and writes no literal that starts with it`,
    };
  const samples = [];
  for (const shape of shapes) {
    const facts = expandShape(shape);
    if (facts.length === 0) return { samples: [], blocked: `shortfall_fact_shape_unreadable:${kind}: ${shape}` };
    for (const fact of facts) samples.push({ kind, fact });
  }
  return { samples, blocked: null };
}

/**
 * The static reading: every declared kind, every shape it can be emitted in, rendered by the real renderer.
 *
 * `render`, `kinds` and `source` are injectable so the falsifier suite can drive a leaking renderer or an unreadable shape
 * through these same rules; the default is this tree's own producer and runner.
 */
export function checkRenderedFacts({ kinds, source, render = defaultRender } = {}) {
  const declared = kinds ?? declaredKinds(shortfallProducer);
  const producerSource = source ?? readFileSync(resolve(REPOSITORY_ROOT, PRODUCER_PATH), "utf8");
  const blocked = [];
  const samples = [];
  if (declared.length === 0)
    blocked.push(`agent_input_hygiene_blocked:no_declared_fact_kind: ${PRODUCER_PATH} exports no SHORTFALL_* table`);
  for (const kind of declared) {
    const reading = samplesOf(kind, producerSource);
    if (reading.blocked !== null) {
      blocked.push(`agent_input_hygiene_blocked:${reading.blocked}`);
      continue;
    }
    samples.push(...reading.samples);
  }
  const codes = declaredCodeWords(samples);
  const findings = [];
  for (const sample of samples)
    for (const line of render(sample.fact))
      for (const token of machineTokenFindings(line, { codes }))
        findings.push({ ...token, kind: sample.kind, fact: sample.fact, line });
  return { examined: declared.length, rendered: samples.length, samples, codes, findings, blocked };
}

//
// RUN MODE - the channels a model read in one run.
//

/** The roles whose text a model READ. An `assistant` message is what it wrote, so it is outside the population. */
const MODEL_CHANNEL_ROLES = Object.freeze(["user", "toolResult"]);
/** How deep a run directory is walked: `runtime-root/contexts/<id>/surface-sessions/<session>/sessions` is six. */
const RUN_WALK_DEPTH = 8;

/** Every `<...>/sessions/*.jsonl` under a run directory: the paired run's own session records. */
export function sessionFiles(runDirectory) {
  const files = [];
  const visit = (directory, depth) => {
    if (depth > RUN_WALK_DEPTH) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".jsonl") && basename(directory) === "sessions") files.push(path);
    }
  };
  visit(runDirectory, 0);
  return files.sort();
}

/** The text one session record handed the model, or none when the record is not a message on a channel it read. */
function channelTexts(record) {
  const message = record?.message;
  if (message === null || typeof message !== "object") return [];
  if (!MODEL_CHANNEL_ROLES.includes(message.role)) return [];
  const content = Array.isArray(message.content) ? message.content : [];
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).filter((text) => text !== "");
}

/** One run's sessions, scanned line by line with the structured parts stripped. */
export function scanRunSessions({ runDirectory, heads }) {
  const files = sessionFiles(runDirectory);
  const findings = [];
  let segments = 0;
  for (const file of files) {
    const path = relative(runDirectory, file).replaceAll("\\", "/");
    for (const [index, raw] of readFileSync(file, "utf8").split("\n").entries()) {
      if (raw.trim() === "") continue;
      let record;
      try {
        record = JSON.parse(raw);
      } catch {
        continue;
      }
      for (const text of channelTexts(record))
        for (const segment of proseSegments(text, heads)) {
          segments += 1;
          for (const token of machineTokenFindings(segment))
            findings.push({ ...token, file: path, line: index + 1, text: segment });
        }
    }
  }
  return { examined: files.length, segments, findings };
}

//
// THE VERDICTS, and the lines a reader sees.
//

const EXIT = Object.freeze({ passed: 0, failed: 1, blocked: 2 });

/** The three readings a run can end in, as one function so no expression nests a conditional. */
function statusOf({ blocked, findings }) {
  if (blocked) return "blocked";
  return findings > 0 ? "failed" : "passed";
}

/** The static mode as lines and an exit code, so the CLI and the falsifier suite cannot print two different verdicts. */
export function renderStatic(reading, { out = process.stdout } = {}) {
  out.write(
    `agent_input_hygiene examined ${reading.examined} kind(s) · rendered ${reading.rendered} · ` +
      `findings ${reading.findings.length}\n`,
  );
  for (const reason of reading.blocked) out.write(`${reason}\n`);
  for (const finding of reading.findings)
    out.write(
      `machine_token_in_rendered_fact:${finding.kind} · ${finding.class} \`${finding.token}\` in \`${finding.line}\`\n` +
        `  the fact \`${finding.fact}\` is rendered by ${RENDERER_PATH}: speak it in words, or keep the id on a line an ` +
        "address head declares\n",
    );
  const status = statusOf({ blocked: reading.blocked.length > 0, findings: reading.findings.length });
  out.write(`agent_input_hygiene_report findings=${reading.findings.length} examined=${reading.examined}\n`);
  out.write(`agent_input_hygiene: ${status}\n`);
  return EXIT[status];
}

/** The run mode as lines and an exit code, naming the file and the line each finding came from. */
export function renderRun(reading, { heads, runDirectory, out = process.stdout } = {}) {
  out.write(
    `agent_input_hygiene_run examined ${reading.examined} session file(s) · prose ${reading.segments} · ` +
      `findings ${reading.findings.length}\n`,
  );
  if (heads.length === 0 || reading.examined === 0)
    out.write(
      `agent_input_hygiene_blocked:${
        reading.examined === 0 ? "no_session_record" : "no_declared_address_head"
      }: ${runDirectory} carries ${reading.examined === 0 ? "no `sessions/*.jsonl`" : `no readable ${COMPOSER_PATH} head`}, ` +
        "so no prose the model read could be told from an address\n",
    );
  for (const finding of reading.findings)
    out.write(
      `machine_token_in_run_text:${finding.file}:${String(finding.line)} · ${finding.class} \`${finding.token}\` ` +
        `in \`${finding.text}\`\n`,
    );
  const blocked = heads.length === 0 || reading.examined === 0;
  const status = statusOf({ blocked, findings: reading.findings.length });
  out.write(`agent_input_hygiene_run_report findings=${reading.findings.length} examined=${reading.examined}\n`);
  out.write(`agent_input_hygiene_run: ${status}\n`);
  return EXIT[status];
}

function runMode(runDirectory, { out = process.stdout } = {}) {
  const heads = machineFieldHeads(readFileSync(resolve(REPOSITORY_ROOT, COMPOSER_PATH), "utf8")) ?? [];
  const resolved = resolve(runDirectory);
  return renderRun(scanRunSessions({ runDirectory: resolved, heads }), { heads, runDirectory: resolved, out });
}

function main(argv) {
  const runIndex = argv.indexOf("--run");
  if (runIndex >= 0) return runMode(argv[runIndex + 1] ?? ".");
  return renderStatic(checkRenderedFacts());
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
