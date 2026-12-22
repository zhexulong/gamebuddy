import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  blockedDeterministicBootstrapComposition,
  verifyDeterministicBootstrapComposition,
} from "./stardew-companion-production-bootstrap.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
function valid() {
  const challengeSha256 = "a".repeat(64);
  const runtimeInstanceId = "runtime";
  const handoff = {
    schema: "gamebuddy-production-control-capability/v1",
    protocolVersion: 1,
    pipeName: "pipe",
    launchToken: "token",
    launchBinding: digest("binding"),
  };
  return {
    challengeSha256,
    handoffs: [handoff],
    evidence: {
      schema: "gamebuddy-companion-bootstrap-evidence/v1",
      evidenceClass: "deterministic_bootstrap_composition",
      challengeSha256,
      protocolVersion: 1,
      launchBindingSha256: handoff.launchBinding,
      runtimeInstanceSha256: digest(runtimeInstanceId),
      controlReady: true,
    },
    mutationCalls: 0,
  };
}
test("D0 verifier accepts only redacted unique deterministic composition", () =>
  assert.equal(verifyDeterministicBootstrapComposition(valid()), "deterministic_bootstrap_composition_passed"));
test("D0 verifier rejects duplicate, wrong correlation, leaks, mutation, and is never live", () => {
  for (const patch of [
    { handoffs: [] },
    { handoffs: [valid().handoffs[0], valid().handoffs[0]] },
    { mutationCalls: 1 },
    { evidence: { ...valid().evidence, challengeSha256: "b".repeat(64) } },
    { evidence: { ...valid().evidence, raw: "token" } },
  ])
    assert.equal(
      verifyDeterministicBootstrapComposition({ ...valid(), ...patch }),
      "deterministic_bootstrap_composition_failed",
    );
  assert.equal(blockedDeterministicBootstrapComposition(), "deterministic_bootstrap_composition_blocked");
});

test("D0 verifier refuses shape drift, non-redacted visibility leaks and null input", () => {
  const validInput = valid();
  const evidence = validInput.evidence;
  const handoff = validInput.handoffs[0];
  const cases = [
    null,
    { ...validInput, challengeSha256: "not-a-sha", evidence: { ...evidence, challengeSha256: "not-a-sha" } },
    { ...validInput, handoffs: [{ ...handoff, schema: "other" }] },
    { ...validInput, handoffs: [{ ...handoff, protocolVersion: 2 }] },
    { ...validInput, handoffs: [{ ...handoff, pipeName: null }] },
    { ...validInput, handoffs: [{ ...handoff, launchToken: null }] },
    {
      ...validInput,
      handoffs: [{ ...handoff, launchBinding: "short" }],
      evidence: { ...evidence, launchBindingSha256: "short" },
    },
    { ...validInput, evidence: { ...evidence, schema: "other" } },
    { ...validInput, evidence: { ...evidence, evidenceClass: "live" } },
    { ...validInput, evidence: { ...evidence, protocolVersion: 2 } },
    { ...validInput, evidence: { ...evidence, controlReady: false } },
    { ...validInput, evidence: { ...evidence, runtimeInstanceSha256: "short" } },
    { ...validInput, evidence: { ...evidence, launchBindingSha256: "c".repeat(64) } },
    { ...validInput, evidence: { ...evidence, extra: "x" } },
  ];
  for (const [index, input] of cases.entries())
    assert.equal(
      verifyDeterministicBootstrapComposition(input),
      "deterministic_bootstrap_composition_failed",
      `case ${index} must be refused`,
    );

  assert.equal(
    verifyDeterministicBootstrapComposition({
      ...validInput,
      handoffs: [{ ...handoff, launchToken: evidence.runtimeInstanceSha256 }],
    }),
    "deterministic_bootstrap_composition_failed",
    "a launch token that appears verbatim in the public evidence is a leak",
  );
  assert.equal(
    verifyDeterministicBootstrapComposition({
      ...validInput,
      handoffs: [{ ...handoff, pipeName: evidence.challengeSha256 }],
    }),
    "deterministic_bootstrap_composition_failed",
    "a pipe name that appears verbatim in the public evidence is a leak",
  );
});
