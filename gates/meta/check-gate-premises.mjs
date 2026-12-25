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
 * The second one is the reason this file exists rather than a convention. `check-stardew-observation-gap.mjs` contains
 * no reference to the HUD at all - it runs `stardew-action-inventory-reconciliation.mjs`'s CLI, and THAT module reads
 * the deleted path in a default parameter, so the gate inherits a premise from a module it does not name. A registry of
 * "the files each gate reads" written by hand would have listed the first gate and missed the second, which is exactly
 * how the defect survived: nothing declared the input, so nothing could check it.
 *
 * WHY THE POPULATION IS NOW DERIVED (measured 2026-12-07). The hand-kept registry had grown to exactly five rows while
 * the repository published 217 gate scripts, so 212 gates' premises were unchecked - and a registry that says "these
 * five read files" answers a question nobody asked while the other 212 were free to name a path that no longer exists.
 * The population is now `gates/registry.mjs`'s own gate list, filtered to the gates that DECLARE a repository path, and
 * the imports are followed (up to `IMPORT_DEPTH`) so a gate that spawns a CLI or imports a declaration inherits that
 * module's inputs exactly as the hand-written `reads` rows used to spell out.
 *
 * WHAT A DECLARATION IS, and the three shapes read here:
 *
 *   export const HUD_SOURCE = "host/src/snapshot-hud.ts";      an UPPER_CASE constant holding a repo-relative path
 *   { path: "host/src/fact-brief.ts", audience: COMPANION }    a `path:` key in a declared renderer/table row
 *   export const REQUIRED_INPUTS = Object.freeze([...])        a frozen array of repo-relative paths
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
 *            reddens `gate_premise_missing:<gate>:host/src/games/stardew/bridge/protocol.ts` - the module-split shape this reading exists to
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

/**
 * One row per source gate that reads files, and the modules whose declarations it INHERITS.
 *
 * Kept only for the two cases the import walk cannot see: a gate that SPAWNS a module's CLI (no import to follow) and a
 * module whose declaration is read at run time through a path variable.
 */
export const GATE_PREMISES = Object.freeze([
  {
    gate: "gates/stardew/check-stardew-observation-gap.mjs",
    reads: ["integrations/stardew/action-development/src/analysis/stardew-action-inventory-reconciliation.mjs"],
  },
]);

/** A repo-relative path: the roots this tree's gates read from. A string outside these is prose, not an input. */
const REPO_PATH = /^(?:host|tools|integrations|dialogue-web|design|ref|protocol|desktop|docs|contracts|packages)\//u;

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

/** The gate's own declarations plus everything its import chain declares, up to `depth`. */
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
  registry = GATE_PREMISES,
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
  const fromRegistry = registry !== GATE_PREMISES;
  const population =
    gates ??
    [
      ...new Set(
        fromRegistry
          ? registry.map((entry) => entry.gate)
          : [...gateFiles({ root }), ...registry.map((entry) => entry.gate)],
      ),
    ].sort();
  if (population.length === 0) findings.push({ code: "gate_premise_registry_empty", detail: "no gate is registered" });
  const inherited = new Map(registry.map((entry) => [entry.gate, entry.reads ?? []]));

  for (const gate of population) {
    let gateSource = null;
    try {
      gateSource = read(gate);
    } catch {
      // A row from the hand-kept registry whose gate is gone; a gate file from the tree cannot be missing.
      if (inherited.has(gate))
        findings.push({
          code: `gate_premise_gate_missing:${gate}`,
          gate,
          detail: "the registry names a gate that is gone",
        });
      continue;
    }
    const { inputs, modulesRead } = inputsOfGate({ gate, read });
    const extra = new Set(inputs);
    for (const module of inherited.get(gate) ?? []) {
      try {
        for (const input of deriveInputs(read(module))) extra.add(input);
        modulesRead.push(module);
      } catch {
        findings.push({
          code: `gate_premise_gate_missing:${gate}`,
          gate,
          detail: `it reads ${module}, which is gone, so its own premise cannot be derived`,
        });
      }
    }
    const declared = [...extra].sort();
    if (declared.length === 0) {
      // A gate the REGISTER promises reads files, and declares none: its premise is unchecked. A gate from the tree's
      // own population that names no repository path is a different fact - a check that reads its subject through a
      // glob or holds everything it judges in memory - so it is simply not this reading's subject.
      if (inherited.has(gate))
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
    void gateSource;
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
