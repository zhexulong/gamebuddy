// red-proof: inject  the full flag set plus a dev-only override (`--fixture-adapter`), which the P7 CLI must refuse
//  -> `{"state":"blocked","evidenceClass":"production_admission_preflight","reasonCode":"admission_cli_forbidden_override"}`, exit 2; the same flag set without the override exits 0

export const gateDeclaration = {
  id: "check-stardew-companion-production-admission",
  domain: "stardew",
  tier: "l0",
  kind: "contract",
};

import {
  parseProductionAdmissionInvocation,
  runProductionAdmissionPreflight,
  writeProductionAdmissionRecord,
} from "../../tools/lib/stardew-companion-production-admission.mjs";

// The objects this preflight judges are the flags it was handed; a run with none is the `required flag missing` block,
// and the count is printed before it so `blocked` over zero flags cannot read as a judgement about an invocation.
const flags = process.argv.slice(2);
process.stdout.write(`invocation flags examined ${flags.length}\n`);

try {
  const invocation = parseProductionAdmissionInvocation(flags);
  const record = await runProductionAdmissionPreflight(invocation);
  await writeProductionAdmissionRecord(invocation.outputPath, record);
  console.log(JSON.stringify(record));
} catch (error) {
  console.error(
    JSON.stringify({
      state: "blocked",
      evidenceClass: "production_admission_preflight",
      reasonCode: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 2;
}
