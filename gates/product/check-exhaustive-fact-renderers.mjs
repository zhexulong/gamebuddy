/**
// red-proof: history  this producer with the PRE-FIX renderer materialised under --root
//   (`git show d097daf88^:tools/run-stardew-native-local-player-paired-companion-live-run.mjs`) -> exit 1 naming
//   `unmapped_authority_fact:nothing_bought`, `:nothing_sown`, `:plot_short`, `:tile_proof_refused`; on this tree -> passed
//   (examined 8 fact kind(s) · handled 10)

export const gateDeclaration = {
  id: "check-exhaustive-fact-renderers",
  domain: "product",
  tier: "l0",
  kind: "totality",
};

// source-invariant: the kinds come from the producer's own `SHORTFALL_FACT_KINDS` declaration in
//   `tools/lib/day-shortfall-facts.mjs` and the handled set from `renderShortfallFact`'s branches, both read through
//   node:fs readFileSync with their comments stripped.
// source-expiry: when the renderer publishes the kinds it speaks as its own frozen descriptor, compare the two declarations
//   directly and retire this branch reading.

 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PRODUCER_PATH = "tools/lib/day-shortfall-facts.mjs";
export const RENDERER_PATH = "tools/run-stardew-native-local-player-paired-companion-live-run.mjs";

/** The builders whose output reaches her ear: the only places a fact kind may be minted for this gate's population. */
const BUILDER_FUNCTIONS = Object.freeze([
  "readDayShortfallFacts",
  "patchDayShortfallFacts",
  "plotDayShortfallFacts",
  "heldSeedShortfall",
  "seedSupplyUnused",
]);

/**
 * THE CODE WITHOUT ITS PROSE. A doc comment that explains `before_its_postcondition:<reasonCode>` names a Host code, not a kind
 * this producer emits; reading it as a fact makes the population a list of everything the file talks about.
 */
export function withoutComments(source) {
  return String(source ?? "")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .map((line) => line.replace(/\/\/[^\n]*$/u, ""))
    .join("\n");
}

/** The declared kinds, read from the producer's own frozen array. */
export function declaredKinds(producerSource) {
  const at = producerSource.indexOf("SHORTFALL_FACT_KINDS = Object.freeze([");
  if (at < 0) return null;
  const end = producerSource.indexOf("])", at);
  if (end < 0) return null;
  const kinds = new Set();
  for (const match of producerSource.slice(at, end).matchAll(/["']([a-z][a-z0-9_]{2,})["']/gu)) kinds.add(match[1]);
  return kinds;
}

/** Every `word:` literal the builders actually emit. */
export function emittedKinds(producerSource) {
  const emitted = new Set();
  for (const name of BUILDER_FUNCTIONS) {
    const at = producerSource.indexOf(`function ${name}(`);
    if (at < 0) continue;
    const rest = producerSource.slice(at);
    const end = rest.indexOf("\n}\n");
    const scope = end > 0 ? rest.slice(0, end) : rest;
    for (const match of scope.matchAll(/`([a-z][a-z0-9_]{2,})[:@]/gu)) emitted.add(match[1]);
  }
  return emitted;
}

/** The fact kinds the renderer branches on. */
export function handledKinds(rendererSource) {
  const handled = new Set();
  const at = rendererSource.indexOf("function renderShortfallFact");
  if (at < 0) return { handled, found: false };
  const rest = rendererSource.slice(at);
  const end = rest.indexOf("\n}\n");
  const scope = end > 0 ? rest.slice(0, end) : rest;
  for (const match of scope.matchAll(/(?:startsWith|===)\s*[`"']([a-z][a-z0-9_]{2,})[:`"']/gu)) handled.add(match[1]);
  for (const match of scope.matchAll(/case\s+[`"']([a-z][a-z0-9_]{2,})[`"']/gu)) handled.add(match[1]);
  // THE SAME SENTENCE, SPELLED AS A PATTERN. Most branches here are `/^seed_ledger:(.+):sown=/` rather than
  // `startsWith`, so a reader that only looked for string prefixes called seven handled kinds four.
  for (const match of scope.matchAll(/\/\^([a-z][a-z0-9_]{2,})[:@(\/]/gu)) handled.add(match[1]);
  for (const match of scope.matchAll(/[`"']([a-z][a-z0-9_]{2,}):[`"']/gu)) handled.add(match[1]);
  return { handled, found: true };
}

export function checkFactRenderers(root = ".") {
  const producerPath = join(root, PRODUCER_PATH);
  const rendererPath = join(root, RENDERER_PATH);
  if (!existsSync(producerPath) || !existsSync(rendererPath)) {
    return { status: "blocked", findings: [], examined: 0, handled: 0, reason: "producer_or_renderer_not_found" };
  }
  const producerSource = withoutComments(readFileSync(producerPath, "utf8"));
  const rendererSource = withoutComments(readFileSync(rendererPath, "utf8"));
  const declared = declaredKinds(producerSource);
  if (declared === null || declared.size === 0) {
    return { status: "blocked", findings: [], examined: 0, handled: 0, reason: "no_shortfall_fact_kinds_declaration" };
  }
  const { handled, found } = handledKinds(rendererSource);
  if (!found) {
    return { status: "blocked", findings: [], examined: declared.size, handled: 0, reason: "renderer_not_found" };
  }
  const findings = [];
  for (const kind of [...declared].sort()) {
    if (handled.has(kind)) continue;
    findings.push({
      code: `unmapped_authority_fact:${kind}`,
      message: `${PRODUCER_PATH} declares ${kind} and renderShortfallFact has no branch for it; add the sentence in ${RENDERER_PATH}`,
    });
  }
  for (const kind of [...emittedKinds(producerSource)].sort()) {
    if (declared.has(kind)) continue;
    findings.push({
      code: `undeclared_authority_fact:${kind}`,
      message: `${PRODUCER_PATH} emits ${kind} and SHORTFALL_FACT_KINDS does not name it; declare it there so its renderer cannot be forgotten`,
    });
  }
  return {
    status: findings.length === 0 ? "passed" : "failed",
    findings,
    examined: declared.size,
    handled: handled.size,
    population: [...declared].sort(),
  };
}

function main(argv) {
  const index = argv.indexOf("--root");
  const root = index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : ".";
  const outcome = checkFactRenderers(root);
  console.log(
    JSON.stringify({
      gate: "exhaustive_fact_renderers/v1",
      status: outcome.status,
      examined: outcome.examined,
      handled: outcome.handled,
      reason: outcome.reason ?? null,
      findings: outcome.findings,
    }),
  );
  if (outcome.status === "blocked") return 2;
  if (outcome.status === "failed") return 1;
  return 0;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/gu, "/").replace(/^\//u, "")}`) {
  process.exitCode = main(process.argv.slice(2));
}
