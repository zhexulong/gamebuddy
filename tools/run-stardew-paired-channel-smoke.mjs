import { connectBridgeClient } from "./lib/stardew-multiplayer-agent-runtime.mjs";
import { runLiveChannelSmoke } from "./lib/stardew-paired-channel-smoke.mjs";
import { statSync } from "node:fs";
import { readNativeClientConfig } from "./lib/stardew-native-smoke-harness-v1.mjs";

/**
 * The 0-LLM co-op channel smoke, as a `--runner` for `run-stardew-multiplayer-live-loop.mjs`.
 *
 * <p>
 * WHY IT IS A RUNNER AND NOT A SCRIPT OF ITS OWN. The loop already owns the two-process bring-up (Host world,
 * attachment, the bound Cabin, the LAN server) and the per-run evidence directory; a second launcher would be a second
 * spelling of that whole arrangement. What this adds is only the part the loop must not know about: three beats that
 * prove the wires, with no model in the loop.
 * </p>
 *
 * <p>
 * THE SEAM IT PROVES is the product's own: the Host player speaks through his script, HER client publishes the
 * reception as `multiplayer_chat`, `client.execute` runs an action and returns a receipt, and a night crosses once both
 * bodies are in bed. A red verdict here means the infrastructure, never "she was slow" - which is exactly the reading a
 * ten-minute model run could never give.
 * </p>
 */
function readOptions(argv = process.argv) {
  const value = (name) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
  };
  return Object.freeze({
    traceDir:
      value("trace-dir") ?? process.env.GAMEBUDDY_PAIRED_TRACE_DIR ?? process.env.GAMEBUDDY_LOOP_TRACE_DIR ?? null,
    hostPlayerScript: value("host-player-script") ?? process.env.GAMEBUDDY_PAIRED_HOST_PLAYER_SCRIPT ?? null,
    hostPlayerScriptRecords:
      value("host-player-script-records") ?? process.env.GAMEBUDDY_PAIRED_HOST_PLAYER_SCRIPT_RECORDS ?? null,
    budgetMs: Number(value("smoke-budget-ms") ?? 0) || 90_000,
  });
}

const options = readOptions();
if (typeof options.hostPlayerScript !== "string" || options.hostPlayerScript.length === 0) {
  console.log(
    `PAIRED_RESULT ${JSON.stringify({ state: "blocked", reasonCode: "channel_smoke_host_script_required" })}`,
  );
  process.exitCode = 2;
} else {
  // THE CONFIG MAY STILL BE REWRITTEN BY THE GAME. Measured 2026-11-26: the same file carried `pipe=gamebuddy-stardew-ai` when the
  // driver wrote it and `pipe=gamebuddy_shared_…` after her Mod started; a reader that took the first copy connected to a pipe
  // nobody listens on (`bridge_not_authenticated`). Wait for the file to stop moving, bounded.
  const configPath = process.argv[process.argv.indexOf("--client-config") + 1] ?? "";
  const settleDeadline = Date.now() + 30_000;
  let lastStamp = null;
  let stablePolls = 0;
  while (Date.now() < settleDeadline && stablePolls < 3) {
    const stamp = (() => {
      try {
        return statSync(configPath).mtimeMs;
      } catch {
        return null;
      }
    })();
    stablePolls = stamp !== null && stamp === lastStamp ? stablePolls + 1 : 0;
    lastStamp = stamp;
    if (stablePolls < 3) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const config = await readNativeClientConfig();
  let verdict;
  try {
    verdict = await runLiveChannelSmoke({
      // The loop's own client seam: one connection, closed in this call's `finally`.
      // THE BARE BRIDGE: no model profile, no strategy, no subagent - this runner dispatches through `client.execute`.
      openSession: async ({ onFact }) => {
        // WHAT THIS RUN SENDS, beside what her side says it listens on: the only way to tell a stale file from a wrong pipe.
        console.log(
          `PAIRED_SMOKE_SCOPE ${JSON.stringify({
            pipe: config.PipeName ?? null,
            token: typeof config.BridgeToken === "string" ? config.BridgeToken.slice(0, 8) : null,
            saveId: config.SaveId ?? null,
            worldId: config.WorldId ?? null,
            playerId: config.PlayerId ?? null,
          })}`,
        );
        const connection = await connectBridgeClient(config, onFact);
        // THE STATE THE SESSION HANDS OVER, and the moment it is disposed: `connect` only returns after `hello`
        // (`host/src/extensions/stardew/local-stardew-bridge.ts:438-444`), so a first `observe()` that reports `bridge_not_authenticated`
        // means the connection was closed between the two - and only this pair of lines can say which.
        console.log(
          `PAIRED_SMOKE_SESSION ${JSON.stringify({ connected: connection.client.state.connected, authenticated: connection.client.state.authenticated })}`,
        );
        // THE CLIENT'S OWN ACCOUNT OF WHAT HAPPENED TO IT: `onDiagnostic` is the listener the production client already feeds
        // (`host/src/extensions/stardew/local-stardew-bridge.ts:971`), and it is the one party in this handshake nobody had heard from.
        connection.client.onDiagnostic?.((diagnostic) =>
          console.log(`PAIRED_SMOKE_DIAGNOSTIC ${JSON.stringify(diagnostic)}`),
        );
        return {
          client: connection.client,
          dispose: () => {
            console.log("PAIRED_SMOKE_SESSION_DISPOSE");
            connection.close("channel_smoke_done");
          },
        };
      },
      hostPlayerScript: options.hostPlayerScript,
      hostPlayerScriptRecords: options.hostPlayerScriptRecords,
      budgetMs: options.budgetMs,
    });
  } catch (error) {
    // EVERY FAILURE PRINTS A VERDICT: an exit code alone left the first two smoke runs with no readable cause.
    verdict = Object.freeze({
      state: "failed",
      reasonCode: `channel_smoke_threw:${String(error?.message ?? error)}`,
      beats: [],
    });
  }
  console.log(`PAIRED_SMOKE ${JSON.stringify(verdict)}`);
  // `PAIRED_RESULT` is the shape the loop reads for every runner, so one smoke is one run's verdict.
  console.log(
    `PAIRED_RESULT ${JSON.stringify({
      state: verdict.state,
      reasonCode: verdict.reasonCode,
      slices: [{ slice: "channel_smoke", state: verdict.state, reasonCode: verdict.reasonCode }],
    })}`,
  );
  // The product runtime keeps handles open (bridge socket, timers), the same reason the paired runner exits itself.
  process.exit(verdict.state === "passed" ? 0 : 1);
}
