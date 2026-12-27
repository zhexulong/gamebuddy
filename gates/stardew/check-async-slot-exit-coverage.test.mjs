// red-proof: inject  the pre-fix FishingRod settle branch on a76a04a97^ -> unhandled_engine_exit for isFishing, isReeling, lastCatchWasJunk; synthetic GhostSlot and stale disposition -> unmapped_async_slot and stale_exit_disposition, exit 1
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  ASYNC_SLOT_BINDINGS,
  auditAsyncSlotExitCoverage,
  deriveActiveBodySlots,
  ROOT,
} from "./check-async-slot-exit-coverage.mjs";

test("check-async-slot-exit-coverage passes cleanly on HEAD across all ActiveBodySlots", async () => {
  const result = await auditAsyncSlotExitCoverage({ root: ROOT });
  assert.equal(result.examined, 18, "all 18 BodySlot<T> members in ActiveBodySlots.cs must be examined");
  assert.equal(result.engineBackedCount, 5);
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test("check-async-slot-exit-coverage catches the real pre-fix fish_here defect on a76a04a97^", async () => {
  const preFixFishing = execFileSync(
    "git",
    ["show", "a76a04a97^:integrations/stardew/farmhandexecutioncontroller.fishingactions.cs"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const result = await auditAsyncSlotExitCoverage({
    root: ROOT,
    sourceOverrides: {
      "integrations/stardew/farmhandexecutioncontroller.fishingactions.cs": preFixFishing,
    },
  });
  assert.equal(result.ok, false);
  const missingSignals = result.findings
    .filter((f) => f.code === "unhandled_engine_exit" && f.slot === "Fishing")
    .map((f) => f.signal)
    .sort();
  assert.deepEqual(missingSignals, ["isFishing", "isReeling", "lastCatchWasJunk"]);
});

test("check-async-slot-exit-coverage flags unmapped slots and stale dispositions", async () => {
  const syntheticSlots =
    "this.Fishing = new BodySlot<LocalFishingCastSpec>();\nthis.GhostSlot = new BodySlot<object>();\n";
  const result = await auditAsyncSlotExitCoverage({
    root: ROOT,
    sourceOverrides: { "integrations/stardew/ActiveBodySlots.cs": syntheticSlots },
    bindings: {
      Fishing: {
        ...ASYNC_SLOT_BINDINGS.Fishing,
        dispositions: {
          ...ASYNC_SLOT_BINDINGS.Fishing.dispositions,
          nonexistentEngineFlag: "stale test entry",
          lastCatchWasJunk: "already read directly by TrySettleNonBobberBarFishingCatch",
        },
      },
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(deriveActiveBodySlots(syntheticSlots), ["Fishing", "GhostSlot"]);
  assert.ok(result.findings.some((f) => f.code === "unmapped_async_slot" && f.slot === "GhostSlot"));
  assert.ok(result.findings.some((f) => f.code === "stale_exit_disposition" && f.signal === "nonexistentEngineFlag"));
  assert.ok(result.findings.some((f) => f.code === "stale_exit_disposition" && f.signal === "lastCatchWasJunk"));
});
