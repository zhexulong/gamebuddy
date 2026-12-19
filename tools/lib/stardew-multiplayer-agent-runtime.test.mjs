import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { materializeGameRuntime } from "./stardew-multiplayer-agent-runtime.mjs";

test("materializeGameRuntime activates the attach ingress so arrival and visit timeline reach the Host", async () => {
  const root = await mkdtemp(join(tmpdir(), "stardew-agent-runtime-"));
  const previousKey = process.env.CPA_OAI_API_KEY;
  process.env.CPA_OAI_API_KEY = "test-key";
  try {
    let activated = 0;
    const host = {
      bindWindowsStaleLockReclaimer() {},
      createBuildWindowsStaleLockReclaimer() {
        return {};
      },
      createStardewIntegrationLaunchHandleFromAuthenticatedBridge: async () => ({}),
      loadHostDeploymentManifest: async () => ({}),
      resolveRuntimePaths: () => ({
        agentDir: join(root, "pi-agent"),
        identityProfilePath: join(root, "identity-profile.json"),
      }),
      createGameRuntimeBindingFromReceiptBackedLaunch: async () => ({
        executeWithBinding: async (run) => run("binding"),
      }),
      withConsumedBindingExecution: (_token, run) =>
        run({
          principal: {},
          world: { saveId: "save", worldId: "world" },
          bindingFacts: { bindingDigest: "digest", owner: {} },
        }),
      createHostGameRuntimeMaterializer: () => ({
        materializeEnter: () => ({
          connected: {
            activateIngress: () => {
              activated += 1;
            },
            host: {},
          },
        }),
      }),
      reserveGameRuntimeMaterialization: () => ({ reserved: true }),
    };
    const result = await materializeGameRuntime({
      client: {},
      identity: { playerId: "p", companionId: "c", continuityId: "cont", saveId: "save", worldId: "world" },
      config: { SaveId: "save", WorldId: "world", PlayerId: "p", CompanionId: "c" },
      runtimeRoot: root,
      manifestPath: join(root, "manifest.json"),
      hostBuild: host,
    });
    assert.equal(activated, 1, "the paired live harness must activate ingress once after materializeEnter");
    assert.equal(typeof result.runtime.connected.activateIngress, "function");
  } finally {
    if (previousKey === undefined) delete process.env.CPA_OAI_API_KEY;
    else process.env.CPA_OAI_API_KEY = previousKey;
    await rm(root, { recursive: true, force: true });
  }
});
