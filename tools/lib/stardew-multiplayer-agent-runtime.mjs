/**
 * The AGENT-driven multiplayer live loop: the product's own Game runtime, materialized on the ONE bridge
 * consumer, with a human player's own Stardew on the other side of the same world.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * The plan-driven loop proved the world, the pipe and the recording, and it never ran the Agent: `agentTurns: 0`,
 * every dispatch written by the harness. An independent audit said so plainly (and the audit was right), and it named
 * the consequence: a plan-driven run cannot support any claim about the companion's behaviour OR about the machinery
 * that decides it -- including our own authored-context (Magic Context) publication, which a plan-driven run never
 * touches and therefore can never fail.
 *
 * This module closes that gap by doing exactly what the single-process ladder does, in the multiplayer topology:
 *
 *   authenticated bridge client  ->  launch handle  ->  persona provisioning  ->  deployment manifest  ->
 *   game runtime binding  ->  materializer (`materializeEnter`)  ->  `runtime.connected.host` tools  ->  Agent turn
 *
 * The order and the call shapes are the ladder's (`run-stardew-native-local-agent-ab-live.mjs:1046-1198`), because
 * that is the only path on this machine that is PROVEN to end in a live Agent turn -- `connectLocalCompanion` is not a
 * candidate: it loads `local-bootstrap.js`, which exists in neither `host/dist-test` nor the installed generation.
 *
 * Two properties are inherited deliberately rather than re-implemented:
 *   * the materializer PUBLISHES the card's authored catalog into Magic Context
 *     (`continuity-semantic-game-runtime-materializer.ts:804-835`) and DISPOSES the runtime if that publication
 *     fails, so an authored-context regression fails this loop loudly instead of passing it;
 *   * persona mounting is ASSERTED, not assumed (`assertLiveRunPersonaMounted`), including "the compiled profile's
 *     name is the card's" -- the check that catches a run presenting as the placeholder "GameBuddy Companion".
 *
 * The allocation stays free-form and optional: tasks are handed to the Agent, never dispatched by the harness, and an
 * empty allocation means "do whatever you think is worth doing".
 */

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHostTestModule } from "./host-test-module.mjs";

import { assertLiveRunPersonaMounted, provisionLiveRunPersona } from "./live-run-persona.mjs";
import { submitPlayerPrompt } from "./live-run-player-input-admission.mjs";
import { OPERATOR_GATEWAY_PROVIDER_ID } from "./operator-gateway.mjs";
import {
  DEFAULT_PAIRED_AIRP_GAME_ADDITION,
  provisionPairedAirpCustomizations,
} from "./paired-companion-chat-cross-surface.mjs";

/**
 * THE EMITTED MODULES, THROUGH THE ONE SEAM.
 *
 * This block used to build `file://` URLs off `host/dist-test` and import them by name, which pinned it to the flat layout:
 * the moment the game's modules moved under `host/src/extensions/stardew/`, the first import threw `ERR_MODULE_NOT_FOUND` inside
 * the AI client's child process and the whole paired run died with `action_failed` and no report at all. `loadHostTestModule`
 * resolves a name from the tree that exists, refuses a missing or ambiguous one, and refuses a stale artifact.
 */
async function loadHostBuild() {
  const [
    { LocalStardewBridgeClient },
    { STARDEW_GAME_INTEGRATION_ADAPTER },
    { createStardewIntegrationLaunchHandleFromAuthenticatedBridge, STARDEW_INTEGRATION_LAUNCHER },
    { createGameRuntimeBindingFromReceiptBackedLaunch },
    { reserveGameRuntimeMaterialization, withConsumedBindingExecution },
    { createHostGameRuntimeMaterializer },
    { loadHostDeploymentManifest },
    { resolveRuntimePaths, identityKey },
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { readIdentityProfile },
    { STARDEW_ACTION_ADAPTERS },
    { cancelSafeHookActionIdsFromAdapters, effectiveBehaviourHooks, validateBehaviourHooks },
    { SaveVisitStore, saveVisitStorePath },
  ] = await Promise.all([
    loadHostTestModule("extensions/stardew/local-stardew-bridge.js"),
    loadHostTestModule("extensions/stardew/stardew-game-integration-adapter.js"),
    loadHostTestModule("extensions/stardew/stardew-integration-launcher.js"),
    loadHostTestModule(
      "extensions/stardew/continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.js",
    ),
    loadHostTestModule(
      "extensions/stardew/continuity-semantic-game-runtime-binding/continuity-semantic-game-runtime-binding.internal.js",
    ),
    loadHostTestModule(
      "extensions/stardew/continuity-semantic-game-runtime-materializer/continuity-semantic-game-runtime-materializer.js",
    ),
    loadHostTestModule("deployment-manifest.js"),
    loadHostTestModule("runtime-identity.js"),
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
    loadHostTestModule("identity-profile.js"),
    loadHostTestModule("extensions/stardew/tools/action-registry.js"),
    loadHostTestModule("behaviour-hooks.js"),
    loadHostTestModule("save-visit-store.js"),
  ]);
  return Object.freeze({
    LocalStardewBridgeClient,
    STARDEW_GAME_INTEGRATION_ADAPTER,
    createStardewIntegrationLaunchHandleFromAuthenticatedBridge,
    STARDEW_INTEGRATION_LAUNCHER,
    createGameRuntimeBindingFromReceiptBackedLaunch,
    reserveGameRuntimeMaterialization,
    withConsumedBindingExecution,
    createHostGameRuntimeMaterializer,
    loadHostDeploymentManifest,
    resolveRuntimePaths,
    identityKey,
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
    readIdentityProfile,
    STARDEW_ACTION_ADAPTERS,
    cancelSafeHookActionIdsFromAdapters,
    effectiveBehaviourHooks,
    validateBehaviourHooks,
    SaveVisitStore,
    saveVisitStorePath,
  });
}

/**
 * The runtime root this run uses, with its principal already decided.
 *
 * ONE runtime root = ONE deployment identity, and the product's authority marker binds the `bootstrapOperationId`
 * that provisioned it: a SECOND run on an existing root must reuse the stored manifest instead of minting a fresh id,
 * and a stored manifest for a different principal is refused by name rather than silently re-provisioned
 * (the ladder learned both at `:1082-1106`).
 */
async function prepareRuntimeRoot({ root, runtimeRoot, identity }) {
  await mkdir(join(runtimeRoot, "settings"), { recursive: true });
  const manifestPath = join(root, "manifest.json");
  const stored = await readFile(manifestPath, "utf8").then(
    (text) => JSON.parse(text),
    () => null,
  );
  if (stored === null) {
    await writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 2,
        topology: "independent_chat_and_game_surfaces",
        runtimeRoot,
        principal: {
          continuityId: identity.continuityId,
          companionId: identity.companionId,
          playerId: identity.playerId,
        },
        bootstrapOperationId: `multiplayer-loop-${Date.now()}`,
        authorityGeneration: 1,
      }),
      "utf8",
    );
  } else {
    const principal = stored?.principal;
    const same =
      principal?.continuityId === identity.continuityId &&
      principal?.companionId === identity.companionId &&
      principal?.playerId === identity.playerId;
    if (!same)
      throw new Error(
        `runtime_root_principal_mismatch: the root was provisioned for continuity ${String(principal?.continuityId)} / companion ${String(principal?.companionId)} / player ${String(principal?.playerId)}; refusing to reuse it for ${identity.continuityId}`,
      );
  }
  return manifestPath;
}

/** Fill missing model-profile fields (providerId/modelId/thinkingLevel) matching the single-player runtime without clobbering explicit choices. */
async function ensurePairedModelProfile(runtimeRoot) {
  const path = join(runtimeRoot, "settings", "model-profiles.json");
  const existing = await readFile(path, "utf8").then(
    (text) => JSON.parse(text),
    () => null,
  );
  const needsGap = (surface) =>
    existing === null || existing[surface]?.providerId === undefined || existing[surface]?.modelId === undefined;
  if (!(needsGap("chat") || needsGap("game"))) return false;
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      chat: {
        revision: existing?.chat?.revision ?? 0,
        providerId: existing?.chat?.providerId ?? OPERATOR_GATEWAY_PROVIDER_ID,
        modelId: existing?.chat?.modelId ?? "deepseek-v4.1-flash",
        thinkingLevel: existing?.chat?.thinkingLevel ?? "high",
      },
      game: {
        revision: existing?.game?.revision ?? 0,
        providerId: existing?.game?.providerId ?? OPERATOR_GATEWAY_PROVIDER_ID,
        modelId: existing?.game?.modelId ?? "deepseek-v4.1-flash",
        thinkingLevel: existing?.game?.thinkingLevel ?? "high",
      },
    }),
    "utf8",
  );
  return true;
}

/** The provider credential the runtime reads from its agent dir; absent is a named refusal, never a silent degrade. */
async function writeAgentCredential(runtimePaths) {
  const key = process.env.CPA_OAI_API_KEY;
  if (typeof key !== "string" || key.length === 0) throw new Error("CPA_OAI_API_KEY_missing");
  await mkdir(runtimePaths.agentDir, { recursive: true });
  await writeFile(
    join(runtimePaths.agentDir, "auth.json"),
    JSON.stringify({ [OPERATOR_GATEWAY_PROVIDER_ID]: { type: "api_key", key } }),
    "utf8",
  );
}

/** A prompt built from the free allocation; an empty allocation means "do whatever you think is worth doing". */
function allocationPrompt(allocation) {
  const tasks = Array.isArray(allocation)
    ? allocation.filter((task) => typeof task === "string" && task.trim() !== "")
    : [];
  // The footer must not contradict the character card. It used to say brackets are for feelings and to avoid ASTERISK
  // actions, while the card says a parenthesised BODY ACTION is never performed -- and a real session produced
  // `（甩了甩发酸的手腕）` right after a successful emote, reasoning from exactly that wording. Brackets are for tone;
  // movement goes through the action, in any notation.
  const footer =
    "你是陪玩家一起玩的伙伴，不是任务播报员——不要每一步都插旁白，也不要用清单式汇报。括号里只写语气或情绪（同伴会把它演成语气，不会念出来）；所有身体动作都要调用 express_emote / face_direction 等游戏内动作，不要写进括号，也不要用星号。";
  if (tasks.length === 0)
    return `现在是星露谷的一天，你独自在农场里。今天没有人给你派活——你自己看看周围，想做什么就做什么，能做几件做几件（地里的农活、农场上的杂物、屋里的箱子和机器都算）。做完之后用两三句话跟玩家说说：哪些做成了、哪些做不了或者卡住了、卡在哪里（总共控制在 120 字以内）。${footer}`;
  return `现在是星露谷的一天。玩家交给你的任务是：\n- ${tasks.join("\n- ")}\n用游戏工具一步步按真实结果完成；做完后用两三句话跟玩家说说结果与卡住的地方（总共控制在 120 字以内）。${footer}`;
}

/**
 * Open the product's Game runtime on the ONE authenticated bridge consumer, and keep it open.
 *
 * Why this is separate from `runAgentDrivenLoop`: a paired run needs SEVERAL Agent turns on ONE session (one per slice,
 * plus the next-day question) and it needs the connected client in its own hands while a model turn is in flight,
 * because the player-side probe dispatches through that same client rather than opening a second connection (two
 * writers on one pipe is the shape that produced `journal_key_owned_by_another_process`).
 *
 * `continuityId` and `runtimeRoot` are what make a session REBUILD a memory boundary instead of an amnesia: a caller
 * that opens a second session with the same two values gets a fresh Pi session (a new game runtime session id) under
 * the same durable identity, so the conversation is gone and long-term memory is not. A caller that passes neither gets
 * the disposable behaviour every other entry point has: a fresh temp root and a new identity per session.
 *
 * Why it connects its OWN client instead of the smoke harness's: the launch handle needs a client that was connected
 * WITH the integration adapter, and the harness calls `LocalStardewBridgeClient.connect(scope, pipe, token)` with three
 * arguments (`stardew-native-smoke-harness-v1.mjs:438`) while the ladder passes the adapter as the fourth. Reusing the
 * harness's client here would fail at launch-handle creation, so this path connects exactly as the ladder does.
 */
/**
 * HER BRIDGE, AND NOTHING ELSE.
 *
 * `openAgentDrivenSession` builds a whole runtime (model profile, strategy, subagent mounting) because a model turn needs
 * it. A caller that dispatches through `client.execute` itself - the 0-LLM channel smoke - needs the connection and must
 * NOT build the rest: the runtime's own composition refuses to construct the subagent without a model config and a live
 * integration, so building it to throw it away is a failure mode with no upside. This is that connection, from the one
 * implementation both paths already share.
 */
export async function connectBridgeClient(config, onFact) {
  const host = await loadHostBuild();
  const scope = Object.freeze({
    integrationId: "stardew",
    saveId: config.SaveId,
    worldId: config.WorldId,
    playerId: config.PlayerId,
    companionId: config.CompanionId,
  });
  const client = await host.LocalStardewBridgeClient.connect(
    scope,
    config.PipeName,
    config.BridgeToken,
    host.STARDEW_GAME_INTEGRATION_ADAPTER,
  );
  const unsubscribe = typeof onFact === "function" ? client.onFact(onFact) : () => {};
  return Object.freeze({
    client,
    close(reason) {
      try {
        unsubscribe();
      } catch {
        // A failed unsubscribe has already dropped what it could; the close below is what matters.
      }
      client.close(reason);
    },
  });
}

export async function openAgentDrivenSession({
  config,
  traceDir,
  onFact,
  onCompanionTextPresented = undefined,
  onProviderEvent = undefined,
  onLaunchCreated = undefined,
  runtimeRoot: configuredRuntimeRoot = process.env.GAMEBUDDY_LOOP_RUNTIME_ROOT ?? undefined,
  companionLocale = "zh-CN",
  // THE CALLER DECIDES WHETHER THE EXECUTION PATH IS MOUNTED: a smoke that drives `client.execute` itself needs the
  // client and NOT the subagent, which refuses to construct without a model config and a live integration.
  gameplaySubagentEnabled = true,
  continuityId = `multiplayer-loop-${Date.now()}`,
  seedLastVisitedTotalDays = process.env.GAMEBUDDY_PAIRED_SCENARIO_VARIANT === "reunion_presence_probe" ? 1 : null,
}) {
  const host = await loadHostBuild();
  const stderrChunks = [];
  const MAX_STDERR_CHUNKS = 2_000;
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, encoding, callback) => {
    if (stderrChunks.length < MAX_STDERR_CHUNKS) {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    }
    return originalStderrWrite(chunk, encoding, callback);
  };
  const restoreStderr = () => {
    if (process.stderr.write !== originalStderrWrite) process.stderr.write = originalStderrWrite;
  };
  const scope = Object.freeze({
    integrationId: "stardew",
    saveId: config.SaveId,
    worldId: config.WorldId,
    playerId: config.PlayerId,
    companionId: config.CompanionId,
  });
  let client;
  let unsubscribeFact = () => {};
  let unsubscribeConnection = () => {};
  try {
    client = await host.LocalStardewBridgeClient.connect(
      scope,
      config.PipeName,
      config.BridgeToken,
      host.STARDEW_GAME_INTEGRATION_ADAPTER,
    );
    unsubscribeFact = typeof onFact === "function" ? client.onFact(onFact) : () => {};
    // Connection state is a SEPARATE channel (`local-stardew-bridge.ts:571` vs `:575`). A live agent session dropped its
    // bridge mid-run (`bridge_not_authenticated` for the rest of the run) and the Agent itself reported "农场这边就断线
    // 了" -- but nothing in the trace named WHY, because this loop subscribed only to facts. The reason code is the
    // cheapest decisive measurement for that drop.
    const connectionSubscribed = typeof onFact === "function" && typeof client.onConnectionFact === "function";
    unsubscribeConnection = connectionSubscribed
      ? client.onConnectionFact((fact) => onFact({ type: "bridge_connection", payload: fact }))
      : () => {};
    if (!connectionSubscribed && typeof onFact === "function")
      // Recorded, so a trace with zero connection facts still distinguishes "the pipe stayed up" from "nobody listened".
      onFact({ type: "bridge_connection_unavailable", payload: { reason: "onConnectionFact_missing" } });
    const disposable = typeof configuredRuntimeRoot !== "string" || configuredRuntimeRoot.length === 0;
    const root = disposable ? await mkdtemp(join(tmpdir(), "gamebuddy-multiplayer-agent-")) : configuredRuntimeRoot;
    const runtimeRoot = disposable ? join(root, "runtime") : root;
    await mkdir(join(runtimeRoot, "settings"), { recursive: true });
    const identity = Object.freeze({
      playerId: config.PlayerId,
      companionId: config.CompanionId,
      continuityId,
      saveId: config.SaveId,
      worldId: config.WorldId,
    });
    const manifestPath = await prepareRuntimeRoot({ root, runtimeRoot, identity });
    await ensurePairedModelProfile(runtimeRoot);
    await provisionPairedAirpCustomizations({
      runtimeRoot,
      gamePromptAddition: DEFAULT_PAIRED_AIRP_GAME_ADDITION,
    });
    // The context directory is `contexts/<identityKey>` — the product's own derivation, NOT the raw continuity id.
    // Measured: using `continuityId` directly made `provisionLiveRunPersona` refuse with
    // `live_run_persona_runtime_cwd_mismatch` (`persona.mjs:220`), because that module resolves the path itself and
    // compares it with the cwd it was handed. The ladder does the same thing at its own call site.
    const personaCwd = join(runtimeRoot, "contexts", host.identityKey(identity));
    await mkdir(personaCwd, { recursive: true });
    if (Number.isSafeInteger(seedLastVisitedTotalDays) && seedLastVisitedTotalDays > 0) {
      const storePath = host.saveVisitStorePath(personaCwd);
      if (!existsSync(storePath)) {
        await new host.SaveVisitStore(storePath).recordSaveVisitTotalDays(config.SaveId, seedLastVisitedTotalDays);
      }
    }
    await provisionLiveRunPersona(personaCwd, { identity, root: runtimeRoot });
    const personaMounted = await assertLiveRunPersonaMounted(personaCwd, { identity, root: runtimeRoot });
    if (!personaMounted.ok) throw new Error(`live_run_persona_not_mounted:${personaMounted.problems.join(",")}`);

    const materialized = await materializeGameRuntime({
      client,
      identity,
      config,
      runtimeRoot,
      manifestPath,
      companionLocale,
      onCompanionTextPresented,
      onProviderEvent,
      onHostMintedFact:
        typeof onFact === "function"
          ? (fact) => {
              const kind = fact?.payload?.kind ?? fact?.semanticKind ?? fact?.kind;
              onFact({
                type: "world_fact",
                payload: {
                  ...(fact?.payload ?? {}),
                  kind,
                  semanticKind: fact?.semanticKind ?? kind,
                  source: fact?.source ?? null,
                },
              });
            }
          : undefined,
      onLaunchCreated,
      loadHostBuild: async () => host,
      hostBuild: host,
      gameplaySubagentEnabled,
    });
    const promptOf = (allocation) => allocationPrompt(allocation);
    return Object.freeze({
      // The connected client, published because the paired probe sends through it: it is the ONE consumer the Mod
      // admits, and a second connection would be a second writer on the same pipe.
      client,
      // THE RAW ARTIFACTS THIS SESSION WRITES, published so the caller can run the same monitors the single-player
      // run runs (`readToolTiming`, the delivery/activity/stall accounts, the cost account): they were reachable only
      // from inside this module, so the paired side measured nothing of the kind (round 100, 2026-11-27).
      artifacts: Object.freeze({
        runtimeRoot,
        // Where the Pi writes the session record (`readAgentTurns` already finds it), so a caller reads the SAME file
        // this module reads instead of guessing at a path.
        sessionJsonlPath: () => findAgentSessionJsonl({ runtimeRoot, piSessionId: materialized.runtime?.piSessionId }),
        piSessionId: materialized.runtime?.piSessionId ?? null,
        // The Host half: both the Node Host process stderr (DELIVERY/ACTIVITY/STALL) and the SMAPI log.
        hostStderrText: () => stderrChunks.join(""),
        hostStdoutPath: process.env.GAMEBUDDY_LOOP_HOST_STDOUT ?? null,
        hostStderrPath: process.env.GAMEBUDDY_LOOP_HOST_STDERR ?? null,
        traceDir,
      }),
      personaMounted: Object.freeze({
        name: personaMounted.name,
        worldBookEntries: personaMounted.worldBookEntries,
        macroTokens: personaMounted.macroTokens,
      }),
      promptOf,
      /** One Agent turn through the runtime's own player-input channel. */
      async runTurn(allocation, { timeoutMs = 600_000 } = {}) {
        const prompt = promptOf(allocation);
        const turn = await runAgentTurnWithTools(materialized.runtime, prompt, {
          runtimeRoot,
          timeoutMs,
        });
        return Object.freeze({ ...turn, prompt });
      },
      dispose() {
        restoreStderr();
        unsubscribeFact();
        unsubscribeConnection();
      },
      async closeRuntime() {
        try {
          await materialized?.runtime?.close?.();
        } finally {
          client?.close?.("paired_session_restart");
        }
      },
    });
  } catch (error) {
    restoreStderr();
    unsubscribeFact();
    unsubscribeConnection();
    throw error;
  }
}

/** The single-turn caller: the session above, opened and disposed around one Agent turn. */
export async function runAgentDrivenLoop({
  config,
  allocation,
  traceDir,
  onFact,
  runtimeRoot: configuredRuntimeRoot = process.env.GAMEBUDDY_LOOP_RUNTIME_ROOT ?? undefined,
  companionLocale = "zh-CN",
  turnTimeoutMs = 600_000,
}) {
  const session = await openAgentDrivenSession({
    config,
    traceDir,
    onFact,
    runtimeRoot: configuredRuntimeRoot,
    companionLocale,
  });
  try {
    const turn = await session.runTurn(allocation, { timeoutMs: turnTimeoutMs });
    return Object.freeze({
      agentTurns: Object.freeze(turn.turns),
      personaMounted: session.personaMounted,
      prompt: turn.prompt,
      admitted: turn.admitted,
      settled: turn.settled,
    });
  } finally {
    session.dispose();
  }
}

export async function materializeGameRuntime({
  client,
  identity,
  config,
  runtimeRoot,
  manifestPath,
  companionLocale,
  onCompanionTextPresented,
  onProviderEvent = undefined,
  onHostMintedFact = undefined,
  onLaunchCreated = undefined,
  // THE SUBAGENT IS THE CALLER'S DECISION, threaded through to the options below.
  gameplaySubagentEnabled = true,
  loadHostBuild: injectedHostBuild,
  hostBuild,
  deadlineMs = Date.now() + 600_000,
}) {
  if (typeof manifestPath !== "string" || manifestPath.length === 0)
    throw new Error("agent_runtime_manifest_path_required");
  // `hostBuild` is the LOADED module object; `loadHostBuild` is the loader. An earlier version injected the loader
  // under a name it then used as the object, which surfaced as `host.createBuildWindowsStaleLockReclaimer is not a
  // function` on the first real Agent run.
  const host = hostBuild ?? injectedHostBuild ?? (await loadHostBuild());
  host.bindWindowsStaleLockReclaimer(await host.createBuildWindowsStaleLockReclaimer());

  const launch = await host.createStardewIntegrationLaunchHandleFromAuthenticatedBridge(client, identity, {
    module: host.STARDEW_GAME_INTEGRATION_ADAPTER,
  });
  if (typeof onLaunchCreated === "function") {
    await onLaunchCreated({ client, launch, snapshot: client?.state?.snapshot ?? null });
  }
  const deploymentManifest = await host.loadHostDeploymentManifest(manifestPath);
  const gameSessionId = `game-${randomUUID()}`;
  const runtimePaths = host.resolveRuntimePaths(identity, runtimeRoot, gameSessionId);
  await mkdir(runtimePaths.agentDir, { recursive: true });
  await writeAgentCredential(runtimePaths);

  const binding = await host.createGameRuntimeBindingFromReceiptBackedLaunch({
    manifest: deploymentManifest,
    launcher: host.STARDEW_INTEGRATION_LAUNCHER,
    launch,
    expectedWorld: Object.freeze({ saveId: config.SaveId, worldId: config.WorldId }),
  });

  const runtime = await binding.executeWithBinding((bindingToken) =>
    host.withConsumedBindingExecution(bindingToken, (execution) => {
      const permit = Object.freeze({
        principal: execution.principal,
        operationId: `op-${Date.now()}`,
        requestId: `req-${Date.now()}`,
        kind: "enter",
        gameSessionId,
        world: execution.world,
        bindingDigest: execution.bindingFacts.bindingDigest,
        owner: execution.bindingFacts.owner,
        deadlineAtMs: deadlineMs,
        expected: Object.freeze({ partitionRevision: 1, gameRevision: 0, leaseRevision: 0, fenceEpoch: 1 }),
        payloadDigest: "a".repeat(64),
        fenceToken: `fence-${Date.now()}`,
        prepared: Object.freeze({ partitionRevision: 2, gameRevision: 0, leaseRevision: 1, fenceEpoch: 2 }),
      });
      return host
        .createHostGameRuntimeMaterializer({
          gameOperationalGateNonceSha256: "a".repeat(64),
          companionLocale,
          onCompanionTextPresented,
          onProviderEvent,
          onHostMintedFact,
          // THE SUBAGENT IS THE CALLER'S DECISION: it is the path that turns her intent into bridge execution, and a
          // caller that drives `client.execute` itself (the channel smoke) must not mount it - it refuses to construct
          // without a model config and a live integration. Measured 2026-11-26 with it off on the daily run: one slice
          // produced nine `navigation_observe` requests and ZERO execution requests, so S1/S2/S3 measured her silence.
          gameplaySubagentEnabled,
        })
        .materializeEnter(host.reserveGameRuntimeMaterialization(execution), permit);
    }),
  );
  if (runtime.connected === undefined) throw new Error("agent_runtime_not_connected");
  // `materializeEnter` may hand back either the runtime itself or a `{ runtime, turnTracker, clearAuthoredContext }`
  // envelope. Measured on a real run: assuming the envelope made `runtime.session.subscribe` throw while the pipe
  // handshake had ALREADY completed, so the failure looked like a connection problem when it was a shape assumption.
  // Unwrapping tolerantly is the honest fix; guessing one shape is what produced the bug.
  const connectedRuntime =
    runtime.connected === undefined && runtime.runtime?.connected !== undefined ? runtime.runtime : runtime;
  if (connectedRuntime.connected === undefined) throw new Error("agent_runtime_not_connected");
  if (typeof connectedRuntime.connected.activateIngress !== "function") {
    throw new Error("agent_runtime_ingress_activation_unavailable");
  }
  connectedRuntime.connected.activateIngress();
  if (typeof client?.pushBehaviourHooks === "function") {
    let hooks = [];
    try {
      const profile = await host.readIdentityProfile(runtimePaths.identityProfilePath);
      const verdict = host.validateBehaviourHooks(profile.behaviourHooks, {
        cancelSafeActionIds: host.cancelSafeHookActionIdsFromAdapters(host.STARDEW_ACTION_ADAPTERS),
      });
      if (verdict.ok) {
        hooks = host.effectiveBehaviourHooks(verdict.hooks, profile.disabledBehaviourHooks ?? []).hooks;
      }
    } catch {
      // Absent or unreadable profile pushes an empty table, matching production coordinator behavior.
    }
    client.pushBehaviourHooks({ hooks: hooks.map((hook) => ({ ...hook })) });
  }
  return Object.freeze({ runtime: connectedRuntime, envelope: runtime, binding, gameSessionId, launch });
}

/**
 * One Agent turn, through the runtime's OWN input channel.
 *
 * The channel is `tools.acceptPlayerText(text, locale)` -- the same entry a human player's chat reaches
 * (`run-stardew-native-local-agent-ab-live.mjs:680-685`) -- NOT a session subscription. Measured: assuming a
 * `runtime.session` cost three live runs, because the materialized runtime's real keys are `receipt, piSessionId,
 * connected, teardownClose, close` (memory #4325). The transcript is read from the Pi session file the runtime
 * wrote, so what the rubric grades is what the Agent actually said.
 */
async function runAgentTurnWithTools(
  runtime,
  prompt,
  { runtimeRoot, locale = "zh-CN", timeoutMs = 900_000, quietMs = 20_000 } = {},
) {
  const tools = runtime.connected?.host;
  if (tools === undefined) throw new Error(`agent_runtime_tools_missing:keys=${Object.keys(runtime).join(",")}`);
  const admission = await submitPlayerPrompt({
    accept: (text, promptLocale) => tools.acceptPlayerText(text, promptLocale),
    text: prompt,
    locale,
    timeoutMs: Math.min(timeoutMs, 90_000),
  });
  if (admission.accepted !== true)
    return Object.freeze({ admitted: false, refusal: admission.lastRefusal ?? "unknown", turns: Object.freeze([]) });
  // Wait for the turn to settle and then for the session to go QUIET: a terminal receipt can make the Agent act
  // again (the ladder learned this at `:723-729`), so stopping at the first activity would cut a recovering turn
  // short. The quiet test is the transcript growing, which is the only Agent-authored signal available here.
  const startedAtMs = Date.now();
  let lastGrowthAtMs = startedAtMs;
  let seen = 0;
  while (Date.now() - startedAtMs < timeoutMs) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
    const turns = readAgentTurns({ runtimeRoot, piSessionId: runtime.piSessionId });
    if (turns.length !== seen) {
      seen = turns.length;
      lastGrowthAtMs = Date.now();
      continue;
    }
    if (Date.now() - lastGrowthAtMs >= quietMs) break;
  }
  const turns = readAgentTurns({ runtimeRoot, piSessionId: runtime.piSessionId });
  return Object.freeze({ admitted: true, turns: Object.freeze(turns), settled: turns.length > 0, prompt });
}

/**
 * The Pi session record this runtime wrote, or null when it cannot be named.
 *
 * `readAgentTurns` already answers this question for reading; a caller that wants to MEASURE the record (tool timing,
 * model turns, plan calls) needs the path itself, and a second lookup with a second rule would be the second spelling of
 * "which file is this run's".
 */
function findAgentSessionJsonl({ runtimeRoot, piSessionId }) {
  const candidates = collectSessionJsonl(runtimeRoot);
  if (typeof piSessionId === "string" && piSessionId.length > 0) {
    const scoped = candidates.filter((path) => path.includes(piSessionId));
    if (scoped.length > 0) return scoped.sort().at(-1) ?? null;
  }
  return candidates.sort().at(-1) ?? null;
}

/** Every `.jsonl` under the two directories a runtime keeps its session records in, once, for both readers. */
function collectSessionJsonl(runtimeRoot) {
  const candidates = [];
  const collect = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.name.endsWith(".jsonl")) candidates.push(path);
    }
  };
  for (const base of [join(runtimeRoot, "surface-sessions"), join(runtimeRoot, "contexts")]) {
    if (existsSync(base)) collect(base);
  }
  return candidates;
}

/**
 * The Agent's own spoken lines, read from the Pi session files under the runtime cwd
 * (recursive .jsonl files under surface-sessions; the ladder's `findAgentSessionJsonl` does the same lookup).
 */
function readAgentTurns({ runtimeRoot, piSessionId }) {
  const candidates = collectSessionJsonl(runtimeRoot);
  const scoped =
    typeof piSessionId === "string" && piSessionId.length > 0
      ? candidates.filter((path) => path.includes(piSessionId))
      : [];
  const pool = scoped.length > 0 ? scoped : candidates;
  const turns = [];
  for (const path of pool) {
    let content;
    try {
      content = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const line of content.split(/\r?\n/u)) {
      if (line.trim() === "") continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      // MEASURED shape: the transcript nests the turn under `message`
      // (`{"type":"message","message":{"role","content"}}`), and `content` may be a string or a parts array. Guessing
      // either wrong is what made an earlier reader report zero spoken turns while the file was full of them.
      if (record?.type !== "message") continue;
      const envelope = record.message ?? record;
      if (envelope?.role !== "assistant") continue;
      const parts = Array.isArray(envelope.content) ? envelope.content : [];
      const spoken = (
        typeof envelope.content === "string"
          ? envelope.content
          : parts
              .filter((part) => part?.type === "text" && typeof part.text === "string")
              .map((part) => part.text)
              .join(" ")
      ).trim();
      if (spoken === "") continue;
      turns.push({ turnId: `agent_${turns.length + 1}`, text: spoken });
    }
  }
  return turns;
}
