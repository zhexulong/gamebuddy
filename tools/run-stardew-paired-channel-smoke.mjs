import { openAgentDrivenSession } from "./lib/stardew-multiplayer-agent-runtime.mjs";
import { runLiveChannelSmoke } from "./lib/paired-channel-smoke.mjs";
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
  const config = await readNativeClientConfig();
  let verdict;
  try {
    verdict = await runLiveChannelSmoke({
      // The loop's own client seam: one connection, closed in this call's `finally`.
      openSession: ({ onFact }) =>
        openAgentDrivenSession({
          config,
          traceDir: options.traceDir ?? ".live-runs/paired-channel-smoke",
          onFact,
          // The smoke calls `client.execute` directly: it needs the bridge, never the path that turns her intent into
          // bridge calls.
          gameplaySubagentEnabled: false,
        }),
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
