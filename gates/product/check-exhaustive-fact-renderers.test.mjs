// red-proof: inject  each case builds a producer/renderer pair whose drift the gate must name; the tree-level red proof is d097daf88^'s renderer under --root.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkFactRenderers,
  withoutComments,
  declaredKinds,
  handledKinds,
} from "./check-exhaustive-fact-renderers.mjs";

const PRODUCER = "tools/lib/day-shortfall-facts.mjs";
const RENDERER = "tools/run-stardew-native-local-player-paired-companion-live-run.mjs";

function fixture(producer, renderer) {
  const root = mkdtempSync(join(tmpdir(), "fact-renderers-"));
  mkdirSync(join(root, "tools", "lib"), { recursive: true });
  writeFileSync(join(root, PRODUCER), producer);
  if (renderer !== null) writeFileSync(join(root, RENDERER), renderer);
  return root;
}

const producerWith = (
  ...kinds
) => `export const SHORTFALL_FACT_KINDS = Object.freeze([${kinds.map((k) => `"${k}"`).join(", ")}]);

function patchDayShortfallFacts() {
  return [\`tilled_not_sown:\${n}\`];
}
`;

const rendererWith = (...branches) => `function renderShortfallFact(factor) {
${branches.map((branch) => `  if (factor === "${branch}") return "…";`).join("\n")}
  return factor;
}
`;

test("a declared kind with no branch is named, with the file to change", () => {
  const root = fixture(producerWith("tilled_not_sown", "nothing_sown"), rendererWith("tilled_not_sown"));
  const outcome = checkFactRenderers(root);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(
    outcome.findings.map((finding) => finding.code),
    ["unmapped_authority_fact:nothing_sown"],
    "the drifting member is named, and nothing else is",
  );
  assert.match(outcome.findings[0].message, /renderShortfallFact has no branch/u);
});

test("a kind the producer emits without declaring it is named too, so the declaration cannot lag", () => {
  // The declaration names one kind and the builder mints another: the renderer speaks both, so the only complaint left is the
  // declaration lagging behind the fact.
  const root = fixture(producerWith("nothing_sown"), rendererWith("nothing_sown", "tilled_not_sown"));
  const outcome = checkFactRenderers(root);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(
    outcome.findings.map((finding) => finding.code),
    ["undeclared_authority_fact:tilled_not_sown"],
    "a fact minted in a builder must be declared before its renderer can be forgotten",
  );
});

test("an ordinary pass names its population instead of saying nothing", () => {
  const root = fixture(producerWith("tilled_not_sown"), rendererWith("tilled_not_sown"));
  const outcome = checkFactRenderers(fixture(producerWith("tilled_not_sown"), rendererWith("tilled_not_sown")));
  assert.equal(outcome.status, "passed", JSON.stringify(outcome.findings));
  assert.equal(outcome.examined, 1);
  void root;
});

test("a producer with no declaration is blocked, never a green zero", () => {
  const root = fixture("function patchDayShortfallFacts() { return []; }\n", rendererWith("tilled_not_sown"));
  const outcome = checkFactRenderers(root);
  assert.equal(outcome.status, "blocked");
  assert.equal(outcome.reason, "no_shortfall_fact_kinds_declaration");
});

test("a renderer that does not exist is blocked, not passed", () => {
  const root = fixture(producerWith("tilled_not_sown"), null);
  const outcome = checkFactRenderers(root);
  assert.equal(outcome.status, "blocked");
  assert.equal(outcome.reason, "producer_or_renderer_not_found");
});

test("prose is not a kind, and a pattern branch is a sentence", () => {
  const producer = `/**
 * It says \`before_its_postcondition:<reasonCode>\` and nothing else.
 */
export const SHORTFALL_FACT_KINDS = Object.freeze(["seed_ledger"]);
function patchDayShortfallFacts() {
  return [\`seed_ledger:\${id}:sown=\${sown}\`];
}
`;
  const renderer = `function renderShortfallFact(factor) {
  const seedLedger = /^seed_ledger:(.+):sown=/u.exec(factor);
  if (seedLedger !== null) return "…";
  return factor;
}
`;
  const stripped = withoutComments(producer);
  assert.equal(stripped.includes("before_its_postcondition"), false, "the comment is gone");
  const declared = declaredKinds(stripped);
  assert.deepEqual([...declared], ["seed_ledger"]);
  const handled = handledKinds(withoutComments(renderer));
  assert.equal(handled.handled.has("seed_ledger"), true, "a /^kind:/ branch counts");
  assert.equal(checkFactRenderers(fixture(producer, renderer)).status, "passed");
});
