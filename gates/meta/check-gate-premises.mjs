#!/usr/bin/env node
/**
 * Every source gate's INPUTS exist. A gate whose premise was deleted is red for a reason nobody can see, so the
 * premise itself is the thing measured here.
 *
 * WHY (measured 2026-11-13). `host/src/snapshot-hud.ts` was retired on purpose (`213cde50`: the `[State HUD: …]` block
 * was deleted and its facts were split by audience). Two source gates still named it, and both had been red ever since:
 *
 *   tools/check-stardew-observation-consumers.mjs   blocked  missing_input:host/src/snapshot-hud.ts
 *   tools/check-stardew-observation-gap.mjs         failed   ENOENT: host/src/snapshot-hud.ts, from the analyzer it spawns
 *
 * The second one is the reason this file exists rather than a convention. That gate contains no reference to the HUD
 * at all - it runs `stardew-action-inventory-reconciliation.mjs`'s CLI, and THAT module reads the deleted path in a
 * default parameter, so the gate inherits a premise from a module it does not name. A registry of "the files each
 * gate reads" written by hand would have listed the first gate and missed the second, which is exactly how the defect
 * survived: nothing declared the input, so nothing could check it.
 *
 * WHY THE POPULATION IS NOW DERIVED (measured 2026-12-07). The hand-kept registry had grown to exactly five rows while
 * the repository published 217 gate scripts, so 212 gates' premises were unchecked - and a registry that says "these
 * five read files" answers a question nobody asked while the other 212 were free to name a path that no longer exists.
 * The population is now `gates/registry.mjs`'s own gate list, filtered to the gates that DECLARE a repository path, and
 * the imports are followed (up to `IMPORT_DEPTH`). A CLI script a gate spawns is discovered automatically from its
 * declared constants and `spawnSync`/`execFileSync` arguments, resolved through those constants, and followed the same
 * way - so a spawner inherits the spawned module's declarations without a hand-written registry row.
 *
 * WHAT A DECLARATION IS, and the three shapes read here:
 *
 *   export const HUD_SOURCE = "host/src/snapshot-hud.ts";      an UPPER_CASE constant holding a repo-relative path
 *   { path: "host/src/fact-brief.ts", audience: COMPANION }    a `path:` key in a declared renderer/table row
 *   export const REQUIRED_INPUTS = Object.freeze([...])        a frozen array of repo-relative paths
 *
 * A spawned CLI is discovered the same way a declaration is: a repo-relative `.mjs`/`.cjs`/`.js` path held by a
 * declared constant (including a template literal resolved through those constants) or passed to `spawnSync`,
 * `execFileSync`, `execSync`, `spawn` or `execFile`, including a constant or array constant used as an argument.
 *
 * An input added to a gate joins this check without an edit here, and an input deleted from the tree reddens it without
 * an edit either. A glob (`tools/lib/**`) is expanded and must match at least one file: a pattern that matches nothing
 * is a missing input, not an empty set.
 *
 * THE DEBT, AND WHY IT IS RECORDED RATHER THAN IGNORED. Widening the population from 5 gates to every gate that names a
 * path surfaced inputs that were already missing before this reading existed - a `path:` row naming an artifact a
 * `--update` run writes, a fixture root only a live run creates. Each is recorded in
 * `tools/gate-premises-baseline.json` as `<gate>::<path>` with the reason it is not a deleted premise, and the record is
 * a RATCHET: an entry whose path now exists is `gate_premise_baseline_stale` and must be deleted, so the exemption
 * expires on its own. Anything missing and unrecorded is the original finding.
 *
 * FINDINGS, all naming the gate and the path, because the reader has to open the file:
 *   `gate_premise_missing:<gate>:<path>`       the input is gone; the gate is red for a reason that is not its subject
 *   `gate_premise_gate_missing:<gate>`         the gate itself is gone; a registry row that outlived its gate
 *   `gate_premise_unread:<gate>`               the gate declares no input this reader can find - a check that examined
 *                                              nothing agrees with itself, so it is reported rather than passed
 *   `gate_premise_baseline_stale:<gate>::<path>` a recorded exemption whose premise is back; delete the record
 *   `gate_premise_registry_empty`              no gate is registered at all
 *
 * ZERO POPULATION IS BLOCKED, never green: the verdict line prints `gates examined N · inputs checked M · missing K`,
 * and `examined 0` exits 2 with a named reason. `missing 0` means nothing without the first two numbers.
 *
 *   node gates/meta/check-gate-premises.mjs            # the verdict; exit 1 on a missing input, 2 on no population
 *   node gates/meta/check-gate-premises.mjs --root DIR # the same reading of a copied tree
 *   node gates/meta/check-gate-premises.mjs --json     # every gate's derived input list, machine-readable
 *
 * red-proof: history  the deletion commit's own copy of a consumer gate still declares the HUD module it deleted, and
 *            this gate reddens on that text with `gate_premise_missing` - replayed from git, not from a fixture
 *            (gates/meta/check-gate-premises.test.mjs, "the deletion commit's own gate text").
 * red-proof: inject  a gate that declares `protocol.ts` while the file is split into `protocol-action-descriptor.ts`
 *            reddens `gate_premise_missing:<gate>:host/src/extensions/stardew/bridge/protocol.ts` - the module-split shape this reading exists to
 *            catch (the same suite, "a split source module reddens the gate that still names the old path").
 * red-proof: inject  a copied tree in which one gate declares a path that is not on disk reddens
 *            `gate_premise_missing:<gate>:<path>`; a recorded exemption whose path returns reddens
 *            `gate_premise_baseline_stale:<gate>::<path>` (the same suite).
 */

export const gateDeclaration = {
  id: "check-gate-premises",
  domain: "meta",
  tier: "l0",
  kind: "totality",
};

import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rootFromArgv, withoutComments } from "../../tools/lib/gate-preamble.mjs";
import { gateFiles } from "../registry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASELINE = "tools/gate-premises-baseline.json";

/** Checkouts without private/derived documentation or decompiled-game mounts skip only those declared paths. */
const OPTIONAL_EXTERNAL_MOUNTS = Object.freeze(["design", "ref/external/StardewValleyDecompiled"]);

/** How far an import chain is followed: a gate, the declarations it imports, and the declarations those import. */
const IMPORT_DEPTH = 3;

/** A repo-relative path: the roots this tree's gates read from. A string outside these is prose, not an input. */
const REPO_PATH = /^(?:host|tools|integrations|dialogue-web|design|ref|protocol|desktop|docs|contracts|packages)\//u;

/** A repo-relative CLI script a gate may spawn, including a sibling gate path under `gates/`. */
const REPO_SCRIPT_PATH =
  /^(?:gates|host|tools|integrations|dialogue-web|design|ref|protocol|desktop|docs|contracts|packages)\/[A-Za-z0-9_@./*-]+\.(?:mjs|cjs|js)$/u;
const SPAWN_CALL = /\b(?:spawnSync|execFileSync|execSync|spawn|execFile)\s*\(/gu;
const QUOTED_STRING = /"([^"\n]*)"|'([^'\n]*)'/gu;
const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;

/**
 * A value that can be a PATH at all: no whitespace, no quote, and a shape a path can have.
 *
 * Without this the frozen-array reading collected prose fragments out of a `redProofs`-style table - `tools/x.test.mjs:
 * a new hold kind with no declared end is named` - and reported them as deleted premises, which is a gate red for a
 * sentence.
 */
const PATH_SHAPE = /^[A-Za-z0-9_@./*-]+$/u;
const isPathLike = (value) => PATH_SHAPE.test(value) && !value.endsWith("/");

const normalize = (path) => path.replaceAll("\\", "/");

/**
 * The repo-relative paths a module DECLARES it reads.
 *
 * Comments are stripped first, so a header that discusses a path does not become an input. Only declaration positions
 * are read: an UPPER_CASE constant, a `path:` key, or a frozen array of quoted paths. A path mentioned inside a message
 * ("render it in `host/src/fact-brief.ts`") is not a declaration, and counting it would redden a gate for its prose.
 */
export function deriveInputs(source) {
  const code = withoutComments(source);
  const inputs = new Set();
  const add = (value) => {
    if (REPO_PATH.test(value) && isPathLike(value)) inputs.add(value);
  };
  for (const match of code.matchAll(/^\s*(?:export\s+)?const\s+[A-Z][A-Z0-9_]*\s*=\s*"([^"]+)"/gmu)) add(match[1]);
  for (const match of code.matchAll(/\bpath:\s*"([^"]+)"/gu)) add(match[1]);
  for (const match of code.matchAll(
    /^\s*(?:export\s+)?const\s+[A-Z][A-Z0-9_]*\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/gmu,
  ))
    for (const entry of match[1].matchAll(/"([^"]+)"/gu)) add(entry[1]);
  return [...inputs].sort();
}

/** Every string-valued constant declaration in a source, so a spawn argument can be resolved through its name. */
function stringConstants(code) {
  const values = new Map();
  for (const match of code.matchAll(
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/gmu,
  ))
    values.set(match[1], match[2] ?? match[3]);
  return values;
}

/** String-list constant declarations, so a spawn argument that spreads one is resolved to its entries. */
function stringArrayConstants(code) {
  const values = new Map();
  for (const match of code.matchAll(
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:Object\.freeze\(\s*)?\[\s*(?:(?:"[^"\n]*"|'[^'\n]*')\s*,?\s*)*\]\s*\)?/gmu,
  ))
    values.set(
      match[1],
      [...match[0].matchAll(QUOTED_STRING)].map((entry) => entry[1] ?? entry[2]),
    );
  return values;
}

/** A template literal's path when every `${NAME}` interpolation resolves to a declared string constant. */
function expandTemplate(template, constants) {
  let resolved = true;
  const text = template.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/gu, (_, name) => {
    if (!constants.has(name)) {
      resolved = false;
      return "";
    }
    return constants.get(name);
  });
  return resolved && !text.includes("${") ? text : null;
}

function skipQuoted(code, index) {
  const quote = code[index];
  let cursor = index + 1;
  while (cursor < code.length) {
    if (code[cursor] === "\\") cursor += 2;
    else if (code[cursor] === quote) return cursor + 1;
    else cursor += 1;
  }
  return code.length;
}

function skipTemplate(code, index) {
  let cursor = index + 1;
  let depth = 0;
  while (cursor < code.length) {
    const ch = code[cursor];
    if (ch === "\\") {
      cursor += 2;
      continue;
    }
    if (depth > 0 && (ch === '"' || ch === "'")) {
      cursor = skipQuoted(code, cursor);
      continue;
    }
    if (ch === "$" && code[cursor + 1] === "{") {
      depth += 1;
      cursor += 2;
      continue;
    }
    if (depth > 0 && ch === "}") {
      depth -= 1;
      cursor += 1;
      continue;
    }
    if (depth === 0 && ch === "`") return cursor + 1;
    cursor += 1;
  }
  return code.length;
}

/** Every template literal's body in code, skipping backticks that sit inside a quoted string. */
function templateLiterals(code) {
  const literals = [];
  let index = 0;
  while (index < code.length) {
    const ch = code[index];
    if (ch === '"' || ch === "'") index = skipQuoted(code, index);
    else if (ch === "`") {
      const end = skipTemplate(code, index);
      literals.push(code.slice(index + 1, end - 1));
      index = end;
    } else index += 1;
  }
  return literals;
}

/** The argument text of every child-process capture or spawn call in a gate. */
function spawnArgumentTexts(code) {
  const arguments_ = [];
  for (const match of code.matchAll(SPAWN_CALL)) {
    let cursor = match.index + match[0].length;
    const start = cursor;
    let depth = 1;
    while (cursor < code.length && depth > 0) {
      const ch = code[cursor];
      if (ch === '"' || ch === "'") cursor = skipQuoted(code, cursor);
      else if (ch === "`") cursor = skipTemplate(code, cursor);
      else {
        if (ch === "(") depth += 1;
        else if (ch === ")") depth -= 1;
        cursor += 1;
      }
    }
    if (depth === 0) arguments_.push(code.slice(start, cursor - 1));
  }
  return arguments_;
}

/**
 * The repo-relative CLI scripts a source spawns, from its declared constants and child-process call arguments.
 *
 * Pure, so a falsifier can drive it with source text. A template literal resolves `${CONST}` against declared
 * constants; a `spawnSync` / `execFileSync` call contributes its literal/template argument paths and any constant or
 * constant-array it names, which is how a gate that builds `args` in a table and hands that variable to the call is
 * still read.
 */
export function deriveSpawnedScripts(source) {
  const code = withoutComments(source);
  const constants = stringConstants(code);
  const arrays = stringArrayConstants(code);
  const scripts = new Set();
  const consider = (value) => {
    if (value === null || value === undefined) return;
    if (!REPO_SCRIPT_PATH.test(value) || !isPathLike(value) || value.includes("node_modules/")) return;
    scripts.add(value);
  };
  for (const template of templateLiterals(code)) consider(expandTemplate(template, constants));
  for (const arguments_ of spawnArgumentTexts(code)) {
    for (const quoted of arguments_.matchAll(QUOTED_STRING)) consider(quoted[1] ?? quoted[2]);
    for (const template of templateLiterals(arguments_)) consider(expandTemplate(template, constants));
    for (const identifier of arguments_.matchAll(IDENTIFIER)) {
      if (constants.has(identifier[0])) consider(constants.get(identifier[0]));
      for (const entry of arrays.get(identifier[0]) ?? []) consider(entry);
    }
  }
  return [...scripts].sort();
}

/** The repository-relative module paths a source imports, are they inside this tree. */
export function localImports(source) {
  const code = withoutComments(source);
  const found = new Set();
  for (const match of code.matchAll(/(?:from|import)\s+"(\.[^"]+)"/gu)) found.add(match[1]);
  return [...found];
}

/** Resolve one relative import against the importing file's own directory, as a repo-relative path. */
function resolveImport(fromFile, specifier) {
  const joined = normalize(`${dirname(fromFile)}/${specifier}`);
  const parts = [];
  for (const part of joined.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** Whether a declared input is there: a file, a directory, or a glob with at least one match under `root`. */
export function inputExists({ root = ROOT, path, exists = (target) => existsSync(target) } = {}) {
  if (path.includes("*")) return globSync(path, { cwd: root }).length > 0;
  return exists(resolve(root, path));
}

/** The gate's own declarations plus everything its import and spawn chains declare, up to `depth`. */
function inputsOfGate({ gate, read, depth = IMPORT_DEPTH }) {
  const seen = new Set();
  const inputs = new Set();
  const walk = (file, remaining) => {
    if (seen.has(file) || remaining < 0) return;
    seen.add(file);
    let source;
    try {
      source = read(file);
    } catch {
      return;
    }
    for (const input of deriveInputs(source)) inputs.add(input);
    for (const script of deriveSpawnedScripts(source)) {
      inputs.add(script);
      walk(script, remaining - 1);
    }
    for (const specifier of localImports(source)) walk(resolveImport(file, specifier), remaining - 1);
  };
  walk(gate, depth);
  return { inputs: [...inputs].sort(), modulesRead: [...seen].sort() };
}

function readBaseline(read) {
  try {
    const parsed = JSON.parse(read(BASELINE));
    return new Map((parsed.recorded ?? []).map((entry) => [`${entry.gate}::${entry.path}`, entry]));
  } catch {
    return new Map();
  }
}

/**
 * The verdict. `read` and `exists` are injected so the suite can drive the mechanism without a tree, and `root` so the
 * CLI can read a copy - one function, so the CLI and its tests cannot read the tree two ways.
 */
export function checkPremises({
  root = ROOT,
  registry = null,
  gates,
  read = (path) => readFileSync(resolve(root, path), "utf8"),
  exists = (path) => inputExists({ root, path }),
  baseline = null,
} = {}) {
  const findings = [];
  const derived = [];
  const skippedExternal = [];
  let checkedInputs = 0;
  const recorded = baseline ?? readBaseline(read);
  // WHOSE POPULATION? The repository's, unless the caller handed a registry of its own - a falsifier that injects
  // `read` must not also be handed 228 gate files it never asked about, or its assertion silently becomes a reading of
  // the whole tree.
  const fromRegistry = registry !== null;
  const population =
    gates ?? [...new Set(fromRegistry ? registry.map((entry) => entry.gate) : gateFiles({ root }))].sort();
  if (population.length === 0) findings.push({ code: "gate_premise_registry_empty", detail: "no gate is registered" });

  for (const gate of population) {
    try {
      read(gate);
    } catch {
      // A row from an explicit registry whose gate is gone; a gate file from the tree cannot be missing.
      if (fromRegistry)
        findings.push({
          code: `gate_premise_gate_missing:${gate}`,
          gate,
          detail: "the registry names a gate that is gone",
        });
      continue;
    }
    const { inputs, modulesRead } = inputsOfGate({ gate, read });
    const declared = [...inputs].sort();
    if (declared.length === 0) {
      // A gate the REGISTER promises reads files, and declares none: its premise is unchecked. A gate from the tree's
      // own population that names no repository path is a different fact - a check that reads its subject through a
      // glob or holds everything it judges in memory - so it is simply not this reading's subject.
      if (fromRegistry)
        findings.push({
          code: `gate_premise_unread:${gate}`,
          gate,
          detail: "no declared input this reader can find, so the gate's premise is unchecked",
        });
      continue;
    }
    const skippedForGate = [];
    for (const path of declared) {
      const key = `${gate}::${path}`;
      // Private documentation and decompiled-game reference mounts are absent in a public checkout; when a mount is
      // present, a deleted premise under it is still a missing premise.
      if (
        OPTIONAL_EXTERNAL_MOUNTS.some((mount) => (path === mount || path.startsWith(mount + "/")) && !exists(mount))
      ) {
        skippedForGate.push({ gate, path });
        continue;
      }
      checkedInputs += 1;
      const there = exists(path);
      if (!(there || recorded.has(key)))
        findings.push({
          code: `gate_premise_missing:${gate}:${path}`,
          gate,
          path,
          detail:
            "the gate reads it and it is not in the tree; a gate red for a deleted input is not measuring its subject",
        });
      if (there && recorded.has(key))
        findings.push({
          code: `gate_premise_baseline_stale:${key}`,
          gate,
          path,
          detail: "the recorded exemption's premise is back, so the record must go",
        });
    }
    derived.push({ gate, inputs: declared, skippedExternal: skippedForGate, modulesRead });
    skippedExternal.push(...skippedForGate);
  }
  return {
    status: findings.length === 0 ? (derived.length === 0 ? "blocked" : "passed") : "failed",
    gates: derived.length,
    population: population.length,
    inputs: checkedInputs,
    skippedExternal: skippedExternal.length,
    skippedExternalInputs: skippedExternal,
    missing: findings.filter((finding) => typeof finding.path === "string").length,
    findings,
    derived,
  };
}

/** The lines a reader sees, and the exit code, as data - so a falsifier can assert them without a subprocess. */
export function report(result, { write = (text) => process.stdout.write(`${text}\n`) } = {}) {
  write(
    `gate_premises: gates examined ${result.gates} of ${result.population} · inputs checked ${result.inputs} · missing ${result.missing} · skipped external mounts ${result.skippedExternal ?? 0}`,
  );
  for (const finding of result.findings) write(`${finding.code}: ${finding.detail}`);
  if (result.gates === 0) {
    write("gate_premises: no gate was examined, so nothing can be judged; a green run reads gates examined >= 1");
    return 2;
  }
  write(`gate_premises: ${result.status}`);
  return result.status === "passed" ? 0 : 1;
}

function main(argv) {
  const root = rootFromArgv(argv, ROOT);
  const result = checkPremises({ root });
  if (argv.includes("--json")) {
    process.stdout.write(
      `${JSON.stringify({
        gate: "gate-premises",
        status: result.status,
        population: result.inputs,
        gates: result.gates,
        examined: result.population,
        missing: result.missing,
        skippedExternal: result.skippedExternal,
        derived: result.derived,
      })}\n`,
    );
  }
  process.exitCode = report(result);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
