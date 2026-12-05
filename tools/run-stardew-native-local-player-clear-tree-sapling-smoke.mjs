import { loadHostTestModule } from "./lib/host-test-module.mjs";
import { connectNativeLocalClient, readNativeClientConfig } from "./lib/stardew-native-smoke-harness-v1.mjs";
import { runAdjacentTreeToolSmoke, runAdjacentTreeToolSmokeCli } from "./lib/stardew-native-tree-tool-smoke.mjs";

/** The growing phase of `chop_tree`: `clear_tree_sapling` retired into it, so the world is a sapling and the id is one. */
const ACTION = "chop_tree";

/** Execute chop_tree's growing phase against an already-connected bridge session. */
export function runClearTreeSaplingSmoke(client, receipts, _config, { terminalTimeoutMs = 5_000 } = {}) {
  return runAdjacentTreeToolSmoke(client, receipts, {
    action: ACTION,
    targetFamily: "treeChopSourceTargets",
    toolLabel: "(T)Axe",
    expectedReasonCode: "tree_sapling_cleared",
    terminalTimeoutMs,
    verifyOutcome: (target, evidence) =>
      evidence.target === target.targetId &&
      evidence.type === "tree_sapling" &&
      evidence.tool === "axe" &&
      evidence.sapling_removed === "true",
  });
}

await runAdjacentTreeToolSmokeCli(import.meta.main, runClearTreeSaplingSmoke, {
  readNativeClientConfig,
  connectNativeLocalClient,
  loadHostTestModule,
});
