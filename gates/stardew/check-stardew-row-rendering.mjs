#!/usr/bin/env node
// source-invariant: the published field list comes from the wire schema's own `$defs` and the renderer list from the vocabulary's declarations, so a family added tomorrow joins the population without this file changing
// source-expiry: when the vocabulary declares its rendered fields as data (`ROW_FAMILY_FIELDS`), read that map instead
/**
 * Every field this tree PUBLISHES on a target row must reach the sparse `物体 状态` prose the model reads.
 *
 * <p>
 * This gate exists because its half of `check-stardew-instance-property-coverage.mjs` could not run on the ladder: that gate
 * derives a population from the decompiled engine, so on a checkout without `ref/external/StardewValleyDecompiled` it
 * reports `not_measured` - and the rendering question needs no engine at all. It was reachable only through
 * `--render-only`, by hand, and it sat at 13 unrendered fields: `Tree.health`, `Grass.numberOfWeeds`,
 * `FarmAnimal.friendshipTowardFarmer` and ten others were published on the wire and printed nowhere, so the companion paid
 * for facts it could never read.
 * </p>
 * <p>
 * The population is the verdict table crossed with the Host vocabulary, both already owned: `published` verdicts whose
 * field is not an address, a handle, or an identity say "this fact reaches the model", and this gate asks the renderer for
 * each one. Nothing here is a list of names to check.
 * </p>
 */
// red-proof: history before the renderers were extended, `verdict_published_field_not_rendered:FarmAnimal.friendshipTowardFarmer`
//   named `farmAnimalPetTargets.friendship` -> exit 1 (measured 2026-12-04, examined=28 rendered=15 findings=13). The
//   falsifiers are `gates/stardew/check-stardew-row-rendering.test.mjs`.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  HOST_LOOKUP_PATH,
  HOST_VOCABULARY_PATH,
  OBSERVATION_SCHEMA_PATH,
  judgePublishedRowRendering,
  readVerdictTable,
} from "./check-stardew-instance-property-coverage.mjs";
import { repositoryRoot } from "../../tools/lib/repository-root.mjs";

export const gateDeclaration = {
  id: "check-stardew-row-rendering",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

const ROOT = repositoryRoot(import.meta.url);

/** The vocabulary and wire schema documents the row-rendering reading is judged against. */
export function loadRowRenderingSources({ root = ROOT, read = (path) => readFileSync(path, "utf8") } = {}) {
  const lookupPath = resolve(root, HOST_LOOKUP_PATH);
  return {
    vocabularySource: read(resolve(root, HOST_VOCABULARY_PATH)),
    schemaText: read(resolve(root, OBSERVATION_SCHEMA_PATH)),
    lookupSource: existsSync(lookupPath) ? read(lookupPath) : "",
  };
}

export function evaluateRowRendering({ root = ROOT, read = (path) => readFileSync(path, "utf8"), tableText } = {}) {
  // `tableText` is for a caller that already holds the table (a falsifier with a synthetic one): the reader resolves the
  // real path against this module's repository root, so a fixture cannot be redirected by handing it a different `read`.
  const reading = tableText === undefined ? readVerdictTable({ read }) : readVerdictTable({ read: () => tableText });
  if (reading.table === null) {
    return { blocked: reading.reason, checked: 0, rendered: 0, findings: [] };
  }
  const { vocabularySource, schemaText, lookupSource } = loadRowRenderingSources({ root, read });
  return {
    blocked: null,
    ...judgePublishedRowRendering({ verdicts: reading.table.verdicts, vocabularySource, schemaText, lookupSource }),
  };
}

function main() {
  const report = evaluateRowRendering();
  if (report.blocked !== null) {
    process.stdout.write(`stardew_row_rendering_blocked:${report.blocked}\n`);
    return 2;
  }
  process.stdout.write(
    `stardew_row_rendering examined=${String(report.checked)} rendered=${String(report.rendered)} findings=${String(report.findings.length)}\n`,
  );
  if (report.checked === 0) {
    // A population of nothing agrees with every assertion below it.
    process.stdout.write("stardew_row_rendering_blocked:no published row state field was examined\n");
    return 2;
  }
  for (const finding of report.findings)
    process.stdout.write(`${finding.code}:${finding.property}:${finding.detail}\n`);
  return report.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
