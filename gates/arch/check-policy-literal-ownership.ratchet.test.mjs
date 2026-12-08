import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { evaluatePolicyLiteralOwnership } from "./check-policy-literal-ownership.mjs";

/**
 * `heuristic_retry` may only shrink. The contract said so in prose and nothing enforced it: a fresh `barTimeoutMs = 9999`
 * pointed at any file that states a bound, bucketed `heuristic_retry`, passed the gate. These cases pin the ratchet.
 */
const KEY = "host/src/adapter.ts::REQUEST_TIMEOUT_MS=12345";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "policy-ratchet-"));
  for (const [rel, text] of Object.entries(files)) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, text);
  }
  return root;
}

async function findingsFor({ files, bounds, ratchet, recorded = [KEY] }) {
  const root = tree({
    ...files,
    "tools/ledger.json": JSON.stringify({ recorded }),
    "contracts/policy-bounds.v1.json": JSON.stringify({ bounds, ratchet }),
  });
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

const SOURCE = { "host/src/adapter.ts": "export const REQUEST_TIMEOUT_MS = 12345;\n" };

test("a heuristic literal the ratchet does not record is growth, and it is named", async () => {
  // The escape this closes: add a number AND a marker AND a bucket row, and the gate used to pass.
  const findings = await findingsFor({
    files: SOURCE,
    bounds: [{ key: KEY, bucket: "heuristic_retry" }],
    ratchet: { heuristic_retry: [] },
  });
  assert.deepEqual(findings, [`policy_heuristic_bucket_grew:${KEY}`]);
});

test("the same literal recorded in the ratchet passes, which is what makes the check a ratchet and not a wall", async () => {
  const findings = await findingsFor({
    files: SOURCE,
    bounds: [{ key: KEY, bucket: "heuristic_retry" }],
    ratchet: { heuristic_retry: [KEY] },
  });
  assert.deepEqual(findings, []);
});

test("a ratchet row whose literal is gone must be deleted, or the slot could regrow", async () => {
  const findings = await findingsFor({
    files: { "host/src/adapter.ts": "export const nothing = 1;\n" },
    bounds: [],
    recorded: [],
    ratchet: { heuristic_retry: [KEY] },
  });
  assert.deepEqual(findings, [`policy_heuristic_bucket_stale:${KEY}`]);
});

test("a literal in a NON-ratcheted bucket is not growth, so the bucket still decides the rule", async () => {
  for (const bucket of ["safeguard_cap", "external_abi", "domain_chain"]) {
    const findings = await findingsFor({
      files: SOURCE,
      bounds: [{ key: KEY, bucket }],
      ratchet: { heuristic_retry: [] },
    });
    assert.deepEqual(findings, [], `${bucket} must not be governed by the heuristic ratchet`);
  }
});

test("the committed contract's ratchet covers exactly the heuristic rows it declares", () => {
  const contract = JSON.parse(readFileSync("contracts/policy-bounds.v1.json", "utf8"));
  const heuristic = (contract.bounds ?? [])
    .filter((row) => row.bucket === "heuristic_retry")
    .map((row) => row.key)
    .sort();
  assert.deepEqual((contract.ratchet?.heuristic_retry ?? []).slice().sort(), heuristic);
});
