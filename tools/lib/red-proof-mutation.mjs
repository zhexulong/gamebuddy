/**
 * A red proof PERFORMED, not described: overwrite a real file, run the gate, watch it go red, put the file back.
 *
 * WHY THIS EXISTS. `gates/meta/audit-gate-red-proofs.mjs` reads two files - the gate's source graph and its falsifier
 * suite - and from them decides whether a `red-proof:` marker is a claim a program could perform. That reading cannot
 * tell a suite which asserts the failing code from a suite which asserts the same code it just built, and it never makes
 * a gate fail. Measured 2026-12-07: of 300 declared gates, the ones whose proof is a sentence are recorded as debt, and
 * the debt ledger grows because converting a sentence into an injection needed a hand-written falsifier per gate. This
 * module turns the claim into one run of one command: a mutation is a find/replace on a file the gate READS, the gate's
 * own command is executed against the mutated tree, and the claim holds only if the gate that was green is red.
 *
 * WHAT IS AND IS NOT TOUCHED. The overwrite is real - the gate is a child process and cannot see a mock - and it is
 * restored in a `finally` and again on `process.once("exit")`, so a throw between the two leaves the tree as it found it.
 * The finder must occur EXACTLY ONCE in its target: a replacement that matches two places mutates one of them and the
 * reading cannot say which, so it is refused as `stale` rather than run.
 *
 * OFFLINE. A mutation runs the gate the repository already runs. It opens no socket, starts no game, and reads nothing
 * outside `root`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The declaration file a gate keeps beside it, named after its own entry so one gate owns one spec. */
export const MUTATION_SPEC_SUFFIX = ".red-proof-mutations.json";
/** The schema the declaration carries, so a stale copy is a shape error rather than a silent empty set. */
export const MUTATION_SPEC_SCHEMA = "gamebuddy-red-proof-mutations/v1";

/** A count of the finder's occurrences: the mutation is unambiguous only at exactly one. */
function occurrences(text, find) {
  return text.split(find).length - 1;
}

/** The declaration beside a gate's entry, or `null` when the gate has written none. */
export function readMutationSpec({ root, entry }) {
  if (entry === undefined) return null;
  const path = `${entry.replace(/\.[a-z]+$/u, "")}${MUTATION_SPEC_SUFFIX}`;
  if (!existsSync(join(root, path))) return null;
  const parsed = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (parsed.schema !== MUTATION_SPEC_SCHEMA) throw new Error(`red_proof_mutations_schema:${path}`);
  return { path, gate: parsed.gate, mutations: parsed.mutations ?? [] };
}

/**
 * One mutation performed: the target restored, and the gate's answer under it.
 *
 * `status` is `red` (the gate failed and said what the mutation claimed it would), `unexpected` (it failed saying
 * something else), `green` (it passed, so the proof is a story) or `stale` (the finder no longer occurs exactly once, so
 * the mutation no longer describes this tree). Only `red` is a proof; the other three each name what to fix.
 */
export function runMutation({ root = process.cwd(), mutation, timeoutMs = 5 * 60_000, runner = null }) {
  const targetPath = join(root, mutation.target);
  const gatePath = join(root, mutation.gate);
  if (!existsSync(targetPath))
    return { name: mutation.name, status: "stale", detail: `${mutation.target} is not there` };
  if (!existsSync(gatePath)) return { name: mutation.name, status: "stale", detail: `${mutation.gate} is not there` };
  const original = readFileSync(targetPath, "utf8");
  const found = occurrences(original, mutation.find);
  if (found !== 1)
    return {
      name: mutation.name,
      status: "stale",
      detail: `the finder occurs ${String(found)} time(s) in ${mutation.target}, and a mutation is one place`,
    };

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    writeFileSync(targetPath, original, "utf8");
  };
  process.once("exit", restore);
  let result;
  try {
    writeFileSync(targetPath, original.replace(mutation.find, mutation.replace), "utf8");
    result = (runner ?? defaultRunner)({ root, gate: mutation.gate, timeoutMs });
  } finally {
    restore();
  }

  const said = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status === 0)
    return {
      name: mutation.name,
      status: "green",
      detail: `${mutation.gate} still passed with \`${mutation.target}\` mutated - the mutation injects nothing it checks`,
      output: said,
    };
  if (mutation.expect !== undefined && mutation.expect !== null && !said.includes(mutation.expect))
    return {
      name: mutation.name,
      status: "unexpected",
      detail: `${mutation.gate} failed but never said \`${mutation.expect}\`, so it refused for another reason`,
      output: said,
    };
  return { name: mutation.name, status: "red", detail: `exit ${String(result.status)}`, output: said };
}

/** The default way a mutation runs its gate: the command an operator types, in the tree the mutation wrote. */
function defaultRunner({ root, gate, timeoutMs }) {
  return spawnSync(process.execPath, [resolve(root, gate)], { cwd: root, encoding: "utf8", timeout: timeoutMs });
}

/** Every declared mutation of one gate, performed in order; the first non-`red` answer is the one worth printing. */
export function runMutations({ root = process.cwd(), spec, timeoutMs, runner = null }) {
  return (spec?.mutations ?? []).map((mutation) =>
    runMutation({ root, mutation: { ...mutation, gate: spec.gate }, timeoutMs, runner }),
  );
}
