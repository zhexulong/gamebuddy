// red-proof: inject  a `RequestLocal*` handler whose body carries neither `TryGetBoundActor(` nor a call to a derived
// seam -> `handler_actor_guard_grew:<file>#<handler>` and `status: "failed"`; the same site recorded in the ceiling and
// now guarded -> `handler_actor_guard_shrunk`; a revision holding no handler at all ->
// `handler_actor_guard_measured_nothing` and `status: "blocked"`
// (gates/stardew/audit-stardew-handler-actor-guard.test.mjs)
//
// The gate reads a revision's tree through `git`, which is the one thing a suite cannot own. Every case here hands
// `censusHandlers` a `git` that answers with one synthetic controller instead, so the fixture is the source text and
// nothing on disk or in the repository's history is touched.
import assert from "node:assert/strict";
import test from "node:test";

import { admissionSeams, censusHandlers, decide, handlersIn } from "./audit-stardew-handler-actor-guard.mjs";

const CONTROLLER = "integrations/stardew/farmhandexecutioncontroller.synthetic.cs";

/**
 * Four members of one controller: the shared admission, a handler that routes through it, a handler that proves the
 * actor itself, and a handler that does neither - the regression `decide` exists to name.
 */
const SOURCE = `
namespace GameBuddy.Stardew;

internal sealed class FarmhandExecutionController
{
    private bool AdmitLocalExecution(Farmer actor, string action)
    {
        return AdmitExecution(actor, action);
    }

    internal LocalExecutionReceipt RequestLocalUnguarded(Farmer actor)
    {
        return MoveLocalPlayer(actor);
    }

    internal LocalExecutionReceipt RequestLocalInlineGuarded(Farmer actor)
    {
        if (!TryGetBoundActor(actor, out ExecutionActorProof proof)) return null;
        return MoveLocalPlayer(actor);
    }

    internal LocalExecutionReceipt RequestLocalSeamGuarded(Farmer actor)
    {
        if (!AdmitLocalExecution(actor, "harvest")) return null;
        return MoveLocalPlayer(actor);
    }
}
`;

/** The revision read, replaced: one synthetic controller, no git process and no history. */
const git = (_command, args) => {
  if (args[0] === "ls-tree") return `${CONTROLLER}\n`;
  if (args[0] === "show") return SOURCE;
  throw new Error(`unexpected git invocation: ${args.join(" ")}`);
};

const census = () => censusHandlers({ revision: "synthetic", git });

test("a handler whose own body guards nothing is the regression the ratchet names", () => {
  const reading = census();
  assert.equal(reading.files, 1);
  assert.deepEqual(
    reading.sites.map((site) => `${site.handler}:${String(site.guarded)}`),
    ["RequestLocalUnguarded:false", "RequestLocalInlineGuarded:true", "RequestLocalSeamGuarded:true"],
    "the actor proof and the derived seam are both guarded, and the empty body is not",
  );

  const verdict = decide({ census: reading, baseline: new Set() });
  assert.equal(verdict.examined, 3);
  assert.equal(verdict.guarded, 2);
  assert.deepEqual(
    verdict.findings.map((finding) => `${finding.code}:${finding.detail}`),
    [`handler_actor_guard_grew:${CONTROLLER}#RequestLocalUnguarded`],
  );
  assert.equal(verdict.status, "failed");
});

test("a site the ceiling records and the tree now guards is a stale ceiling, not a pass", () => {
  const verdict = decide({
    census: census(),
    baseline: new Set([`${CONTROLLER}#RequestLocalInlineGuarded`]),
  });
  assert.deepEqual(
    verdict.findings.map((finding) => `${finding.code}:${finding.detail}`),
    [
      `handler_actor_guard_grew:${CONTROLLER}#RequestLocalUnguarded`,
      `handler_actor_guard_shrunk:${CONTROLLER}#RequestLocalInlineGuarded`,
    ],
    "both directions are named, because a ceiling that absorbs the next regression is the failure",
  );
  assert.equal(verdict.status, "failed");
});

test("a revision holding no handler is blocked, never a clean ratchet", () => {
  const verdict = decide({ census: { revision: "synthetic", files: 0, seams: [], sites: [] }, baseline: new Set() });
  assert.deepEqual(
    verdict.findings.map((finding) => finding.code),
    ["handler_actor_guard_measured_nothing"],
  );
  assert.equal(verdict.status, "blocked");
  assert.equal(verdict.examined, 0);
});

test("the seam set is derived from the bodies, not from a list of spellings", () => {
  assert.deepEqual([...admissionSeams([{ file: CONTROLLER, text: SOURCE }])].sort(), [
    "AdmitExecution",
    "AdmitLocalExecution",
    "RequestLocalInlineGuarded",
  ]);
});

test("a public handler is a wire handler, so no other handler can borrow its guard", () => {
  // Measured 2026-11-13: including public `RequestLocal*` members in the seam set made every dispatcher-shaped handler
  // read as guarded by the handler it forwarded to, which is the vacuous census this gate replaced.
  const publicHandler = SOURCE.replace(
    "internal LocalExecutionReceipt RequestLocalInlineGuarded",
    "public LocalExecutionReceipt RequestLocalInlineGuarded",
  );
  const seams = admissionSeams([{ file: CONTROLLER, text: publicHandler }]);
  assert.equal(seams.has("RequestLocalInlineGuarded"), false);
  assert.deepEqual(handlersIn(publicHandler).length, 3);
});
