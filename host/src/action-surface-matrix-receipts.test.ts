import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { judgeStardewCompletionEvidence } from "./extensions/stardew/stardew-completion-contracts.js";

const hostRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SURFACE = resolve(
  hostRoot,
  "../integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);

type MatrixReceipt = Readonly<{
  actionId: string;
  state: string;
  reasonCode: string;
  evidence: string;
}>;

const receiptPath = process.env.GAMEBUDDY_ACTION_SURFACE_MATRIX_RECEIPTS;

test("every succeeded deterministic matrix receipt is accepted by its Host completion contract", (t) => {
  if (receiptPath === undefined || receiptPath.length === 0) {
    t.skip(
      "BLOCKED: GAMEBUDDY_ACTION_SURFACE_MATRIX_RECEIPTS was not supplied, so the deterministic matrix receipts artifact cannot be read",
    );
    return;
  }
  const raw = readFileSync(receiptPath!, "utf8")
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as MatrixReceipt);
  const expected = (
    JSON.parse(readFileSync(SURFACE, "utf8")) as { actions: readonly { actionId: string; kind: string }[] }
  ).actions
    .filter((action) => action.kind === "execution")
    .map((action) => action.actionId)
    .sort();
  assert.deepEqual(
    raw.map((receipt) => receipt.actionId).sort(),
    expected,
    "the matrix receipt file must name every action-surface execution action exactly once",
  );
  const succeeded = raw.filter((receipt) => receipt.state === "Succeeded");
  assert.ok(
    succeeded.length > 0,
    "the matrix must produce at least one real succeeded receipt to cross the Host contract",
  );
  const findings: string[] = [];
  for (const receipt of succeeded) {
    const verdict = judgeStardewCompletionEvidence(receipt.actionId, {
      state: "succeeded",
      reasonCode: receipt.reasonCode,
      evidence: { detail: receipt.evidence },
    });
    if (!verdict.accepted)
      findings.push(`${receipt.actionId} (${receipt.reasonCode}): ${verdict.refusal ?? "completion contract refused"}`);
  }
  assert.equal(findings.length, 0, findings.join("\n"));
});

test("respond_level_up nothing_to_answer is a settlement only with the engine warrant", () => {
  const accepted = judgeStardewCompletionEvidence("respond_level_up", {
    state: "succeeded",
    reasonCode: "nothing_to_answer",
    evidence: { detail: "modal=none;settled_by=engine_flag:activeClickableMenu=none" },
  });
  assert.equal(accepted.accepted, true, accepted.refusal ?? "the no-op settlement must be readable");
  const absenceAlone = judgeStardewCompletionEvidence("respond_level_up", {
    state: "succeeded",
    reasonCode: "nothing_to_answer",
    evidence: { detail: "modal=none" },
  });
  assert.equal(absenceAlone.accepted, false, "an absence alone is not the evidence for itself");
  const contradictingWarrant = judgeStardewCompletionEvidence("respond_level_up", {
    state: "succeeded",
    reasonCode: "nothing_to_answer",
    evidence: { detail: "modal=none;settled_by=engine_flag:activeClickableMenu=some" },
  });
  assert.equal(
    contradictingWarrant.accepted,
    false,
    "a warrant whose value says a menu exists contradicts the terminal",
  );
});
