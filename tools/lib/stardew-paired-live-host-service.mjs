/**
 * Paired-live harness Host service for the player-launched topology.
 *
 * The external player's Mod uses the env-gated `PlayerLaunchProbe` service mode:
 * it reads the same-user discovery record, probes setup, sends an authenticated
 * `request_session` with `confirmed: true`, and arms `PlayerLaunchedHosting`
 * with the material this service returns. The service is the Host's own
 * `PlayerLaunchedCompanionSessionService` and current-user named pipe server;
 * only the target differs from production: this harness target launches the
 * paired AI client and hands its bridge configuration to the action smoke
 * runner, which is the single bridge consumer on this topology. It never
 * fabricates a discovery record, a session reply, a Mod confirmation, or an
 * action receipt.
 */
import { loadHostTestModule } from "./host-test-module.mjs";

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;

export async function defaultLoadHostServiceModules() {
  const session = await loadHostTestModule("player-launched-companion-session.js");
  const pipe = await loadHostTestModule("player-launched-companion-pipe-server.js");
  return Object.freeze({
    PlayerLaunchedCompanionSessionService: session.PlayerLaunchedCompanionSessionService,
    startPlayerLaunchedCompanionPipeServer: pipe.startPlayerLaunchedCompanionPipeServer,
  });
}

function validCompanion(companion) {
  return (
    companion !== null &&
    typeof companion === "object" &&
    typeof companion.id === "string" &&
    IDENTIFIER.test(companion.id) &&
    typeof companion.farmhandName === "string" &&
    companion.farmhandName.length >= 1 &&
    companion.farmhandName.length <= 64 &&
    typeof companion.favoriteThing === "string" &&
    companion.favoriteThing.length >= 1 &&
    companion.favoriteThing.length <= 32 &&
    typeof companion.integrationVersion === "string" &&
    companion.integrationVersion.length >= 1 &&
    companion.integrationVersion.length <= 32
  );
}

/**
 * Starts the real player-launched session service and discovery pipe server.
 * The returned `close()` closes the pipe server (which removes the discovery
 * record) before the session service, and the service stops any active AI
 * client through the target's `stopAiClient`.
 */
export async function startPairedLiveHostService({
  sessionRoot,
  discoveryPath,
  companion,
  launchAiClient,
  stopAiClient = async () => undefined,
  loadModules = defaultLoadHostServiceModules,
} = {}) {
  if (typeof sessionRoot !== "string" || !sessionRoot || sessionRoot.includes("\0"))
    throw new Error("paired_live_host_session_root_invalid");
  if (typeof discoveryPath !== "string" || !discoveryPath || discoveryPath.includes("\0"))
    throw new Error("paired_live_host_discovery_path_invalid");
  if (!validCompanion(companion)) throw new Error("paired_live_host_companion_invalid");
  if (typeof launchAiClient !== "function") throw new Error("paired_live_host_launch_ai_client_unavailable");
  if (typeof stopAiClient !== "function") throw new Error("paired_live_host_stop_ai_client_unavailable");
  const modules = await loadModules();
  if (
    typeof modules?.PlayerLaunchedCompanionSessionService !== "function" ||
    typeof modules?.startPlayerLaunchedCompanionPipeServer !== "function"
  )
    throw new Error("paired_live_host_service_modules_invalid");

  const active = new Map();
  const target = Object.freeze({
    readSetupStatus: async () =>
      Object.freeze({
        ready: true,
        missing: Object.freeze([]),
        companion: Object.freeze({
          id: companion.id,
          farmhandName: companion.farmhandName,
          favoriteThing: companion.favoriteThing,
          integrationVersion: companion.integrationVersion,
        }),
      }),
    startAiClient: async (material) => {
      const result = await launchAiClient(material);
      if (result?.ok === true) active.set(material.sessionId, material);
      return result;
    },
    stopAiClient: async (sessionId, reason) => {
      const material = active.get(sessionId);
      if (material === undefined) return;
      active.delete(sessionId);
      await stopAiClient(material, reason);
    },
    isSessionLive: (sessionId) => active.has(sessionId),
  });

  const service = new modules.PlayerLaunchedCompanionSessionService({ sessionRoot, target });
  let pipeServer;
  try {
    pipeServer = await modules.startPlayerLaunchedCompanionPipeServer(service, { discoveryPath });
  } catch (error) {
    await service.close().catch(() => undefined);
    throw error;
  }
  let closePromise;
  return Object.freeze({
    serviceInstanceId: service.serviceInstanceId,
    discoveryPath,
    close: () => {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        let closed = true;
        try {
          await pipeServer.close();
        } catch {
          closed = false;
        }
        try {
          await service.close();
        } catch {
          closed = false;
        }
        return closed;
      })();
      return closePromise;
    },
  });
}
