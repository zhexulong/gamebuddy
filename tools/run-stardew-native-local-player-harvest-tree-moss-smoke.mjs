import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { connectNativeLocalClient, readNativeClientConfig } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runAdjacentTreeToolSmoke, runAdjacentTreeToolSmokeCli } from "./lib/stardew-native-tree-tool-smoke.mjs";

const ACTION = "harvest_tree_moss";

/** Execute the harvest_tree_moss contract against an already-connected bridge session. */
export function runHarvestTreeMossSmoke(client, receipts, _config, { terminalTimeoutMs = 5_000 } = {}) {
  return runAdjacentTreeToolSmoke(client, receipts, {
    action: ACTION,
    targetFamily: "mossyTreeTargets",
    toolLabel: "(W)47",
    expectedReasonCode: "tree_moss_harvested",
    terminalTimeoutMs,
    verifyOutcome: (target, evidence) =>
      evidence.target === target.targetId &&
      evidence.type === "mossy_tree" &&
      evidence.tool === "scythe" &&
      evidence.moss_before === "true" &&
      evidence.moss_after === "false" &&
      evidence.moss_harvested === "true",
  });
}

await runAdjacentTreeToolSmokeCli(import.meta.main, runHarvestTreeMossSmoke, {
  readNativeClientConfig,
  connectNativeLocalClient,
  loadHostTestModule,
});
