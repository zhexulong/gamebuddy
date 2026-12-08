// red-proof: a recorded literal with no bucket row reports `policy_bound_unclassified` and names the five choices, a row whose
// bucket is `derived` while its declaration is still a bare integer reports `policy_bound_derived_cannot_be_literal`, a bucket
// naming a row the ledger no longer holds reports `policy_bound_bucket_stale`, and an unknown bucket name is refused rather than
// read as "close enough". MEASURED 2026-12-08: the first bucket pass classified eight Windows-specific TIMEOUTS as
// `external_abi` because their FILES declare a P/Invoke - the same mistake as keying a bound on its value, one level up - which
// is why every row now starts in `heuristic_retry` and leaving it needs a traced consumer.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { evaluatePolicyLiteralOwnership } from "./check-policy-literal-ownership.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "policy-bounds-"));
  for (const [rel, text] of Object.entries(files)) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
  return root;
}

async function findingsFor({ ledger, bounds, source = "export const REQUEST_TIMEOUT_MS = 12345;\n" }) {
  const files = {
    "host/src/adapter.ts": source,
    "tools/ledger.json": JSON.stringify({ recorded: ledger }),
  };
  if (bounds !== null) files["contracts/policy-bounds.v1.json"] = JSON.stringify({ bounds });
  const root = tree(files);
  try {
    const report = await evaluatePolicyLiteralOwnership({
      root,
      baselinePath: join(root, "tools", "ledger.json"),
      policyBucketsPath: join(root, "contracts", "policy-bounds.v1.json"),
    });
    return report.findings.map((finding) => `${finding.code}:${finding.detail}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const KEY = "host/src/adapter.ts::REQUEST_TIMEOUT_MS=12345";

test("a recorded literal with no bucket names the five choices instead of asking for a file path", async () => {
  const findings = await findingsFor({ ledger: [KEY], bounds: [] });
  assert.equal(findings.length, 1);
  assert.ok(findings[0].startsWith("policy_bound_unclassified:"), findings[0]);
  for (const bucket of ["derived", "domain_chain", "external_abi", "safeguard_cap", "heuristic_retry"])
    assert.ok(findings[0].includes(bucket), `the report must offer ${bucket}`);
});

test("a missing bucket contract blocks rather than passing over nothing", async () => {
  const findings = await findingsFor({ ledger: [KEY], bounds: null });
  assert.deepEqual(
    findings.map((finding) => finding.split(":")[0]),
    ["policy_bound_unclassified"],
    "an unreadable contract is not an exemption",
  );
});

test("`derived` while the declaration is still a bare integer is refused", async () => {
  const findings = await findingsFor({ ledger: [KEY], bounds: [{ key: KEY, bucket: "derived" }] });
  assert.deepEqual(findings, [`policy_bound_derived_cannot_be_literal:${KEY} -> declare it as a product`]);
});

test("`derived` on an expression is accepted, because the declaration then really computes it", async () => {
  const root = tree({
    "host/src/adapter.ts": "const TicksPerSecond = 60;\nexport const REQUEST_TIMEOUT_MS = 5 * TicksPerSecond;\n",
    "tools/ledger.json": JSON.stringify({ recorded: [] }),
    "contracts/policy-bounds.v1.json": JSON.stringify({ bounds: [] }),
  });
  try {
    const report = await evaluatePolicyLiteralOwnership({
      root,
      baselinePath: join(root, "tools", "ledger.json"),
      policyBucketsPath: join(root, "contracts", "policy-bounds.v1.json"),
    });
    assert.deepEqual(report.findings, [], "a budget written as a product is not a policy literal at all");
    assert.equal(report.examined, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unknown bucket name is refused rather than read as close enough", async () => {
  const findings = await findingsFor({ ledger: [KEY], bounds: [{ key: KEY, bucket: "probably_fine" }] });
  assert.deepEqual(findings, [`policy_bound_bucket_unknown:${KEY} -> probably_fine`]);
});

test("a bucket naming a row the ledger no longer holds is stale, so the table can only shrink with it", async () => {
  const findings = await findingsFor({
    ledger: [],
    source: "export const nothing = 1;\n",
    bounds: [{ key: KEY, bucket: "heuristic_retry" }],
  });
  assert.deepEqual(findings, [`policy_bound_bucket_stale:${KEY}`]);
});
