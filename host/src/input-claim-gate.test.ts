import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { GAME_SURFACE_INPUT_HEADER } from "./game-surface-prompt-floor.js";

/**
 * GATE `input_claim_stated_twice`: one instruction, one writer.
 *
 * <p>
 * THE DEFECT. The model input is assembled from six layers that grew independently - the shared floor, the Game floor,
 * the per-game conduct, the preset's post-history tail, the per-turn fact blocks and the tool descriptions - and each of
 * them acquired sentences that belong to another. The cost is not length: a claim written twice teaches the model that
 * the second copy is a separate rule, and when one copy is later corrected the other keeps the old behaviour alive. The
 * stance gate (`conversational-stance-gate.test.ts`) fixed this class one claim at a time - "when she speaks" - and it
 * had to be rewritten twice before it watched the rules instead of the phrasings.
 * </p>
 *
 * <p>
 * THE OWNERSHIP RULE this gate assumes, and the reason a claim is DELETED from the layer that does not own it rather
 * than reworded there:
 * </p>
 *
 * <ul>
 *   <li>card / worldbook - the authored character and lore;</li>
 *   <li>preset - the persona: tone, and every rule about when, whether or how much to speak;</li>
 *   <li>floor + conduct - what the blocks mean, what counts as an action, what the surface does, what may never be said;</li>
 *   <li>per-turn blocks - the world, and the machine's own report of it;</li>
 *   <li>tool descriptions - how to call the tool, never what to feel or when to speak.</li>
 * </ul>
 *
 * <p>
 * THE PROPERTY. Two sentences written by two different writers are the same claim when they are in the same language and
 *   (a) their normalised content words overlap by Dice >= 0.45 (the same sentence, reworded), or
 *   (b) they share at least three content words that occur in at most four claims of this corpus (the same distinctive
 *       subject named twice - "customer service", "one item back whole").
 * Normalisation strips markup, quote marks, punctuation and case, drops function words, and stems English plurals and
 * endings; CJK is compared as character bigrams. A pair that matches is a collision unless `RECORDED` names it, and
 * every record has to say why the two writers are not one claim stated twice.
 * </p>
 *
 * <p>
 * WHAT THIS GATE CANNOT SEE, stated so nobody mistakes green for clean: a paraphrase that keeps no distinctive word
 * ("say the first thing you want to say" vs "开口说你想说的第一句") is below both thresholds, and a claim repeated in a
 * third language is invisible to a same-language comparison. The tables in the change that added this gate carry those
 * pairs by hand; this gate holds the ones a machine can re-measure on every run.
 * </p>
 *
 * <p>
 * THE POPULATION is derived, never listed by hand: the surface block's lines come from `GAME_SURFACE_INPUT_HEADER`, the
 * desk protocol from the function that renders it, and every other writer is scanned out of its source file - every
 * string literal, attributed to the declaration that holds it. The personas and worldbooks are read from the files the
 * Game session mounts. Zero population is blocked, and the counts are printed on every run. `tool-surface.ts` is NOT a
 * writer here: the surface stopped rewriting a mounted tool's description by CLASS. The one writer of a tool description
 * above the extensions is `companion-archive-tool-descriptions.ts`, which names two tools, and it IS in the population -
 * its sentences reach the model every turn, so they belong in the corpus like every other writer's.
 * </p>
 */

const REPOSITORY_ROOT = (() => {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(directory, "integrations", "stardew", "action-development"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) throw new Error("repository_root_not_found");
    directory = parent;
  }
})();

/** One sentence one writer writes, with the writer named the way a failure names it. */
type Claim = Readonly<{ writer: string; text: string; language: "en" | "zh"; tokens: readonly string[] }>;

/** One unit of text a writer owns: a rule's text, a constant, an asset entry. */
type Unit = Readonly<{ writer: string; text: string }>;

/** English function words. A content word is what is left. */
const FUNCTION_WORDS = new Set(
  `a an the and or but if when while of to in on at by for with from into over under about as is are was were be been
   being it its this that these those there here you your yours yourself we our us i me my he she they them their his her
   do does did done doing not no never always must can could should would may might will shall have has had so than then
   too very just only also even more most less least all any some every each other another same such what which who whom
   whose where why how one two three four five out up down off again further once about both few`
    .split(/\s+/)
    .filter((word) => word.length > 0),
);

const CJK = /[\u3400-\u9fff]/;
const INSTRUCTION = /\byou\b|\byour\b|\byourself\b|\byou're\b|never|do not|don't|must|always|不要|别|不准|你/u;

/** The stem this gate compares on. Long enough to keep "says" and "said" apart from unrelated words, short enough to join them. */
function stem(word: string): string {
  if (word.length <= 4) return word;
  for (const suffix of ["ing", "ed", "es", "s"])
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  return word;
}

function wordsOf(sentence: string): readonly string[] {
  return sentence
    .toLowerCase()
    .replace(/[`*_>#"“”‘’()[\]{}<>]/gu, " ")
    .split(/[^a-z0-9\u3400-\u9fff]+/u)
    .filter((word) => word.length > 1 && !FUNCTION_WORDS.has(word) && !/^\d+$/u.test(word))
    .map(stem);
}

function bigramsOf(sentence: string): readonly string[] {
  const characters = [...sentence.toLowerCase()].filter((character) => CJK.test(character)).join("");
  const bigrams: string[] = [];
  for (let index = 0; index + 1 < characters.length; index++) bigrams.push(characters.slice(index, index + 2));
  return bigrams;
}

function languageOf(sentence: string): "en" | "zh" {
  const cjkChars = [...sentence].filter((character) => CJK.test(character)).length;
  const latinWords = sentence
    .replace(/[^A-Za-z ]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean).length;
  return cjkChars > latinWords ? "zh" : "en";
}

function sentencesOf(text: string): readonly string[] {
  return text
    .split(/(?<=[.!?;])\s+|(?<=[。！？；])/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

/** Every instruction this text states, as claims. A sentence that names no second person and no prohibition is not one. */
function claimsOf(writer: string, text: string): readonly Claim[] {
  const claims: Claim[] = [];
  for (const sentence of sentencesOf(text)) {
    if (!INSTRUCTION.test(sentence)) continue;
    const language = languageOf(sentence);
    const tokens = [...new Set([...(language === "zh" ? bigramsOf(sentence) : wordsOf(sentence))])];
    if (tokens.length < 6) continue;
    claims.push(Object.freeze({ writer, text: sentence, language, tokens: Object.freeze(tokens) }));
  }
  return claims;
}

/** Where a string literal sits: the declarations that hold it, outermost first, so a rule's text names its rule. */
function declarationPath(node: ts.Node): string {
  const names: string[] = [];
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) names.push(current.name.text);
    if (ts.isPropertyAssignment(current) && (ts.isIdentifier(current.name) || ts.isStringLiteral(current.name)))
      names.push(current.name.text);
    if (ts.isFunctionDeclaration(current) && current.name !== undefined) names.push(current.name.text);
    current = current.parent;
  }
  return names.slice(0, 2).reverse().join(".");
}

/**
 * Every string literal a source file hands the model, attributed to its declaration.
 *
 * `reason` and `detail` properties are skipped: they are the classification argument a reviewer reads, never text the
 * model receives, and a rule that restates itself in its own reason is not two writers stating one claim.
 */
function literalsOf(file: string): readonly Unit[] {
  const path = join(REPOSITORY_ROOT, file);
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
  const units: Unit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const holder = node.parent;
      const isArgument =
        holder !== undefined &&
        ts.isPropertyAssignment(holder) &&
        ts.isIdentifier(holder.name) &&
        (holder.name.text === "reason" || holder.name.text === "detail");
      const text = node.text;
      const prose =
        text.trim().split(/\s+/u).length >= 5 || [...text].filter((character) => CJK.test(character)).length >= 10;
      if (!isArgument && text.length >= 20 && prose)
        units.push(Object.freeze({ writer: `${file.replace(/^host\/src\//u, "")}:${declarationPath(node)}`, text }));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return units;
}

/** Every string an authored asset states, attributed to the entry that holds it. */
function assetUnits(file: string): readonly Unit[] {
  const units: Unit[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      const prose =
        value.trim().split(/\s+/u).length >= 5 || [...value].filter((character) => CJK.test(character)).length >= 10;
      if (value.length >= 20 && prose) units.push(Object.freeze({ writer: `${file}:${path}`, text: value }));
      return;
    }
    if (Array.isArray(value)) for (const item of value) walk(item, path);
    else if (value !== null && typeof value === "object")
      for (const [key, child] of Object.entries(value)) walk(child, path === "" ? key : `${path}.${key}`);
  };
  walk(JSON.parse(readFileSync(join(REPOSITORY_ROOT, file), "utf8")), "");
  return units;
}

function walkFiles(dir: string, predicate: (rel: string) => boolean): string[] {
  const results: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "dist-test") continue;
        visit(full);
      } else if (entry.isFile()) {
        const rel = relative(REPOSITORY_ROOT, full).replaceAll("\\", "/");
        if (predicate(rel)) results.push(rel);
      }
    }
  };
  visit(dir);
  return results.sort();
}

function discoverHostClaimFiles(): readonly string[] {
  return walkFiles(
    join(REPOSITORY_ROOT, "host", "src"),
    (rel) =>
      rel.endsWith(".ts") &&
      !rel.endsWith(".test.ts") &&
      !rel.endsWith(".test-support.ts") &&
      !rel.endsWith(".generated.ts") &&
      !rel.includes("/test-fixtures/") &&
      !rel.includes("/test-support/") &&
      !rel.startsWith("host/src/game-adapter-contract/") &&
      !rel.startsWith("host/src/tavern/browser-contract/"),
  ).filter((file) => {
    const text = readFileSync(join(REPOSITORY_ROOT, file), "utf8");
    return (
      /\bdefineTool\s*[<(]/u.test(text) ||
      /kind:\s*"world_fact"/u.test(text) ||
      /<<<[A-Z][A-Z _-]+/u.test(text) ||
      /export\s+const\s+(?:GAME_SURFACE_INPUT_HEADER|GAME_DELIVERY_READING_RULE|CHAT_SURFACE_DIVERGENCE|COMPANION_ARCHIVE_TOOL_DESCRIPTIONS|DEFAULT_IDENTITY_PROFILE|WORLD_FACT_KIND_ZH)\b/u.test(
        text,
      ) ||
      /\bexport\s+function\s+(?:lobbyChatInputText|partnerPresenceWake|stardewExperienceSummary)\b/u.test(text) ||
      file === "host/src/partner-presence-wake.ts" ||
      file === "host/src/composition/stardew/stardew-experience-summary.ts"
    );
  });
}

function discoverTopLevelPresetAssets(): readonly string[] {
  return readdirSync(join(REPOSITORY_ROOT, "assets", "tavern", "presets"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => `assets/tavern/presets/${entry.name}`)
    .sort();
}

/** The writers of model input this gate examines, derived from the declarations each layer owns. */
function population(): readonly Unit[] {
  const units: Unit[] = [];
  const surfaceLines = GAME_SURFACE_INPUT_HEADER.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (surfaceLines.length === 0)
    throw new Error(
      "input_claim_population_empty: the Game surface block installs no line, so the surface's own writers would be " +
        "absent from this corpus without saying so",
    );
  for (const [index, text] of surfaceLines.entries())
    units.push(Object.freeze({ writer: `game-surface-prompt-floor.ts:input_header_line_${String(index)}`, text }));
  for (const file of discoverHostClaimFiles()) units.push(...literalsOf(file));
  for (const file of discoverTopLevelPresetAssets()) units.push(...assetUnits(file));
  return units;
}

/** One claim stated by two writers, named the way a failure names it. */
type Collision = Readonly<{
  code: string;
  slug: string;
  firstWriter: string;
  secondWriter: string;
  first: Claim;
  second: Claim;
  dice: number;
  shared: readonly string[];
}>;

/** The slug a failure code carries: the claim's own first distinctive words, so a reader knows which sentence to open. */
function slugOf(claim: Claim): string {
  const words = claim.text
    .toLowerCase()
    .replace(/[`*_>#"“”‘’()[\]{}<>:;,.]/gu, " ")
    .split(/[^a-z0-9\u3400-\u9fff]+/u)
    .filter((word) => word.length > 1 && !FUNCTION_WORDS.has(word))
    .slice(0, 4);
  return words.length > 0 ? words.join("-") : "claim";
}

const DICE_FLOOR = 0.45;
const DISTINCTIVE_WORD_FLOOR = 3;
const DISTINCTIVE_WORD_CEILING = 4;

/** The pair's two writer names in one order, so a failure code reads the same however the claims were found. */
function sortedWriters(left: string, right: string): readonly [string, string] {
  return left < right ? [left, right] : [right, left];
}

function sourceFileOf(writer: string): string {
  const colon = writer.indexOf(":");
  return colon < 0 ? writer : writer.slice(0, colon);
}

/** Every pair of claims from two writers that state the same claim. */
function collisionsOf(claims: readonly Claim[]): readonly Collision[] {
  const occurrences = new Map<string, number>();
  for (const claim of claims)
    for (const token of claim.tokens) occurrences.set(token, (occurrences.get(token) ?? 0) + 1);

  const collisions: Collision[] = [];
  for (const left of claims)
    for (const right of claims) {
      if (left.writer === right.writer) continue;
      if (sourceFileOf(left.writer) === sourceFileOf(right.writer)) continue;
      if (left.language !== right.language) continue;
      if (left.text === right.text) continue;
      const [firstWriter, secondWriter] = sortedWriters(left.writer, right.writer);
      // One direction only: the pair is measured once, from the writer the failure code names first.
      if (firstWriter !== left.writer) continue;
      const rightTokens = new Set(right.tokens);
      const shared = left.tokens.filter((token) => rightTokens.has(token));
      if (shared.length < 2) continue;
      const dice = (2 * shared.length) / (left.tokens.length + right.tokens.length);
      const distinctive = shared.filter((token) => (occurrences.get(token) ?? 0) <= DISTINCTIVE_WORD_CEILING);
      if (dice < DICE_FLOOR && distinctive.length < DISTINCTIVE_WORD_FLOOR) continue;
      const named = left;
      const slug = slugOf(named);
      const collision = Object.freeze({
        code: `input_claim_stated_twice:${slug}:${firstWriter}:${secondWriter}`,
        slug,
        firstWriter,
        secondWriter,
        first: left,
        second: right,
        dice,
        shared: Object.freeze(shared),
      });
      // One pair is one finding however many sentences the two writers share: the ledger answers the PAIR.
      if (!collisions.some((existing) => existing.code === collision.code)) collisions.push(collision);
    }
  return collisions;
}

/**
 * The pairs this tree has already answered, and the answer.
 *
 * A RECORD IS NOT AN EXEMPTION. It says why two writers that share this vocabulary are not one claim stated twice, and
 * the second test below fails when a record no longer matches anything - so a record whose claim was finally deleted,
 * or whose sentence was reworded, has to leave this table instead of standing guard over nothing.
 */
const RECORDED: readonly Readonly<{
  slug: string;
  first: string;
  second: string;
  kind: "projection" | "distinct" | "pending";
  why: string;
  /** For `pending`: the file that owns the deletion, named so the next reader can hand it over. */
  owner?: string;
  /** For `pending`: what stops the deletion today, named by file and line. */
  blockedBy?: string;
}>[] = Object.freeze([
  Object.freeze({
    slug: "反全知与元语言边界-只说你自己的-user-的反应和选择都留给他自己",
    first: "assets/tavern/presets/amber-chat.json:prompts.content",
    second: "assets/tavern/presets/amber-game.json:prompts.content",
    kind: "distinct",
    why:
      "these are two ALTERNATIVE Main Prompts, never both mounted: a session binds exactly one preset, so the rule is the " +
      "preset's once and each document has to state it or a session on the other surface loses it.",
  }),
  Object.freeze({
    slug: "你跟-user-双双辞掉大厂后在鹈鹕镇的老农场扎下来过日子-手头精打细算",
    first: "assets/tavern/presets/amber-chat.json:prompts.content",
    second: "assets/tavern/presets/amber-game.json:prompts.content",
    kind: "distinct",
    why:
      "the shared PREMISE of two ALTERNATIVE Main Prompts: `amber-chat` and `amber-game` are the same companion on two " +
      "surfaces and a session binds exactly one, so the premise has to be in whichever document that session mounts.",
  }),
  Object.freeze({
    slug: "你和发小-user-正同在-星露谷物语",
    first: "assets/tavern/presets/amber-game.json:prompts.content",
    second: "assets/tavern/presets/worldbook-chat.json:alwaysOnPremise",
    kind: "distinct",
    why:
      "CROSS-SURFACE: the Game preset and the Chat worldbook are never mounted together - a Game session binds " +
      "`amber-game` with `worldbook-game`, a Chat session binds `amber-chat` with `worldbook-chat` - so the premise has to " +
      "exist on each surface or that surface's session has no premise at all.",
  }),
  Object.freeze({
    slug: "你跟-user-双双辞掉大厂后在鹈鹕镇的老农场扎下来过日子-手头精打细算",
    first: "assets/tavern/presets/amber-chat.json:prompts.content",
    second: "assets/tavern/presets/worldbook-chat.json:alwaysOnPremise",
    kind: "distinct",
    why:
      "the preset states the PREMISE in one clause (we quit the big-city jobs and settled on the old farm in Pelican Town, " +
      "tight budget, sharp tongue); the worldbook entry states the BACKSTORY behind it (four years of studio deadlines and " +
      "sick days in a shared flat, how she talks about it, what she does when the nightmares wake her). Same subject, two " +
      "facts - deleting either leaves the reader with an assertion she cannot explain or an explanation of an assertion " +
      "nobody made.",
  }),
]);

/**
 * The ledger a review can find by code, keyed the way a failure names it.
 *
 * `kind` is the ANSWER: `projection` - one writer renders the other (a language, a surface, an insertion point), so the
 * claim is stated once per reader and neither copy can be deleted; `distinct` - the two share vocabulary and state
 * different things, named in `why`.
 */
function recordedFor(collision: Collision): (typeof RECORDED)[number] | undefined {
  return RECORDED.find(
    (record) =>
      record.slug === collision.slug &&
      record.first === collision.firstWriter &&
      record.second === collision.secondWriter,
  );
}

function unrecorded(collisions: readonly Collision[]): readonly Collision[] {
  return collisions.filter((collision) => recordedFor(collision) === undefined);
}

const CLAIMS = population().flatMap((unit) => claimsOf(unit.writer, unit.text));
const COLLISIONS = collisionsOf(CLAIMS);

test("no instruction is stated twice across the writers of model input", () => {
  const writers = new Set(CLAIMS.map((claim) => claim.writer));
  process.stdout.write(
    `\ninput_claim_gate: writers examined ${String(writers.size)} · claims extracted ${String(CLAIMS.length)} · ` +
      `stated twice ${String(COLLISIONS.length)} · recorded ${String(COLLISIONS.length - unrecorded(COLLISIONS).length)}\n`,
  );
  for (const collision of COLLISIONS) {
    const record = recordedFor(collision);
    if (record !== undefined) continue;
    process.stdout.write(
      `  UNRECORDED ${collision.code}\n    A: ${collision.first.text.slice(0, 160)}\n    B: ${collision.second.text.slice(0, 160)}\n    shared: ${collision.shared.join(", ")}\n`,
    );
  }
  for (const record of RECORDED)
    if (record.kind === "pending")
      process.stdout.write(
        `  PENDING ${record.slug}\n    owner: ${String(record.owner)}\n    blocked by: ${String(record.blockedBy)}\n`,
      );
  assert.ok(
    writers.size >= 10,
    `input_claim_gate_population_too_small:${String(writers.size)}: the population is the writers, not a list of pairs`,
  );
  // THE FLOOR MOVED WITH THE CORPUS, AND IT IS STILL A FLOOR. It was 40 while the Game surface block was six conduct
  // rules; those rules left for the layers that own them on 2026-11-24, and a block that is now a two-line input header
  // is 30 claims of this corpus. 24 is below today's population and above the size at which a layer dropping out would go
  // unnoticed, so the guard still fails on a shrunken corpus rather than agreeing with it.
  assert.ok(
    CLAIMS.length >= 24,
    `input_claim_gate_claims_too_few:${String(CLAIMS.length)}: a corpus this thin would agree with itself`,
  );
  assert.deepEqual(
    unrecorded(COLLISIONS).map((collision) => collision.code),
    [],
    "two writers state one claim: delete it from the layer that does not own it, or record why the two are not one claim",
  );
});

test("the ledger only holds pairs this tree still contains", () => {
  const stale = RECORDED.filter(
    (record) =>
      !COLLISIONS.some(
        (collision) =>
          collision.slug === record.slug &&
          collision.firstWriter === record.first &&
          collision.secondWriter === record.second,
      ),
  );
  assert.deepEqual(
    stale.map((record) => `input_claim_record_stale:${record.slug}:${record.first}:${record.second}`),
    [],
    "a record that matches no collision is an exemption over nothing: delete it with the claim it described",
  );
});

test("a record names its mechanism, not its review", () => {
  // The supervision ruling this test encodes: a ledger entry that says "reviewed - distinct" is the allow-list every
  // other gate in this tree was written to delete, and it outlives its reason without anyone noticing. A projection has
  // to name what renders what; a pending has to name its owner and what blocks it.
  const PROJECTION_MECHANISM =
    /projection|render|per (language|surface|reader|insertion)|insertion point|derived from/iu;
  const findings: string[] = [];
  for (const record of RECORDED) {
    if (record.why.trim().split(/\s+/u).length < 12)
      findings.push(
        `input_claim_record_unargued:${record.slug}:${record.first}:${record.second}: the reason is a phrase`,
      );
    if (record.kind === "projection" && !PROJECTION_MECHANISM.test(record.why))
      findings.push(
        `input_claim_projection_unnamed:${record.slug}:${record.first}:${record.second}: say what renders what`,
      );
    if (record.kind === "pending" && (record.owner === undefined || record.blockedBy === undefined))
      findings.push(
        `input_claim_pending_unnamed:${record.slug}:${record.first}:${record.second}: name the owner and the block`,
      );
  }
  assert.deepEqual(
    findings,
    [],
    "every record states the mechanism, and a pending names who owns the deletion and why it is blocked",
  );
});

test("the reader turns red on one claim written twice, and green on a projection", () => {
  const duplicated = [
    ...claimsOf(
      "floor.ts:greeting",
      "Never greet the player with a customer-service line: you are a person in this world.",
    ),
    ...claimsOf(
      "tool.ts:greeting",
      "Never greet the player with a customer-service line: you are a person in this world, not staff.",
    ),
  ];
  assert.equal(duplicated.length, 2, "the synthetic pair has to read as two claims, or the falsifier proves nothing");
  const found = collisionsOf(duplicated);
  assert.equal(found.length, 1, "the same sentence in two writers must be one collision");
  const [onlyFound] = found;
  assert.ok(onlyFound !== undefined);
  assert.match(
    onlyFound.code,
    /^input_claim_stated_twice:greet-player-customer-service:floor.ts:greeting:tool.ts:greeting$/u,
  );

  const projection = [
    ...claimsOf("card.json:voice", "Speak in your own voice and never narrate the player's reactions for them."),
    ...claimsOf("preset.json:voice", "Speak in your own voice - never narrate the player's reactions."),
  ];
  assert.ok(
    collisionsOf(projection).length > 0,
    "a projection still has to be DETECTED; the record is what answers it, not the reader",
  );
  assert.deepEqual(
    unrecorded(collisionsOf(projection)),
    collisionsOf(projection),
    "an unrecorded projection is still a collision",
  );

  const differentLanguages = [
    ...claimsOf("floor.ts:a", "Never read the clock out as a status report."),
    ...claimsOf("preset.json:b", "不要把时间和天气念成播报。"),
  ];
  assert.deepEqual(
    collisionsOf(differentLanguages),
    [],
    "a same-language comparison cannot claim two languages state one claim",
  );
});

test("a corpus with no claims is blocked, not passed", () => {
  assert.deepEqual(claimsOf("quiet.ts:nothing", "the"), []);
  assert.deepEqual(
    collisionsOf([]),
    [],
    "an empty population agrees with itself; the population assertion above is what blocks it",
  );
});
