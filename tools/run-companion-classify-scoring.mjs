#!/usr/bin/env node
/**
 * Real provider gate for the COMPANION CLASSIFY SCALE.
 *
 * The historian probe answers "can the model author a durable line". This one answers the next question the plan asks:
 * when the model scores a pool, does a nickname, a taught song and a stated boundary land in the protect band the
 * companion scale reserves for them, and do the afternoon's chores stay low? The prompt alone cannot answer that — a
 * deterministic test can only prove what the prompt SAYS — so this drives the real classify system prompt, the real
 * classify task prompt and the real manifest parser through the same embedded no-tool model path the dream window uses.
 *
 * It prints counts, importance values and band membership. Never a memory's text, never a raw model response, never a
 * credential. The synthetic pool is written for this probe and no production store is touched.
 *
 * Fails closed with named codes: an unreadable manifest is a measurement failure, not a distribution of zero; and the
 * gate is red when an anchor misses the protect band, a trivia row is lifted above the low band, or any row is marked
 * shareable (a companion memory describes one player's relationship).
 *
 * Usage: node tools/run-companion-classify-scoring.mjs [--repeats N]
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repeats = (() => {
  const index = process.argv.indexOf("--repeats");
  if (index < 0) return 1;
  const raw = process.argv[index + 1];
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 5) throw new Error(`invalid_repeats:${String(raw)}`);
  return parsed;
})();

const timeoutMs = 45_000;
const repo = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
let exitCode = 0;

const root = await mkdtemp(join(tmpdir(), "gamebuddy-classify-scoring-"));
const priorNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "test";
try {
  const { runtimeModule, artifact } = await loadHostRuntimeModule();
  const { runCompanionClassifyScoringForTest } = await import(
    "../vendor/magic-context/packages/pi-plugin/dist/embedded-historian-gate.js"
  );
  const { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG } = runtimeModule;
  const runtime = await createCompanionRuntime(
    {
      playerId: "classify_gate_player",
      companionId: "classify_gate_companion",
      continuityId: "classify_gate_continuity",
    },
    root,
    undefined,
    DEFAULT_COMPANION_MODEL_CONFIG,
    undefined,
    undefined,
    false,
    undefined,
    "classify_gate_surface",
    undefined,
    "chat",
  );
  try {
    const registry = runtime.session.extensionRunner.getModelRegistry();
    const readings = [];
    for (let run = 1; run <= repeats; run += 1) {
      const reading = await runCompanionClassifyScoringForTest({
        registry,
        model: `${DEFAULT_COMPANION_MODEL_CONFIG.provider}/${DEFAULT_COMPANION_MODEL_CONFIG.modelId}`,
        thinkingLevel: DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel,
        timeoutMs,
      });
      readings.push(reading);
    }
    const misses = readings.flatMap((reading) => reading.anchorsBelowProtectBand);
    const lifted = readings.flatMap((reading) => reading.triviaAboveLowBand);
    const shared = readings.filter((reading) => reading.shareableAnywhere).length;
    const first = readings[0];
    console.log(
      JSON.stringify({
        state: misses.length === 0 && lifted.length === 0 && shared === 0 ? "passed" : "failed",
        artifact,
        authoring: "embedded-sdk-only",
        runs: repeats,
        distribution: first.rows,
        anchorsBelowProtectBand: misses,
        triviaAboveLowBand: lifted,
        runsWithShareable: shared,
        parsedCount: first.parsedCount,
      }),
    );
    if (misses.length > 0 || lifted.length > 0 || shared > 0) exitCode = 2;
  } finally {
    runtime.session.dispose();
  }
} catch (error) {
  console.error(JSON.stringify({ state: "failed", reasonCode: classifyReasonCode(error) }));
  exitCode = 2;
} finally {
  if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = priorNodeEnv;
  await Promise.race([
    rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }),
    new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000)),
  ]);
  process.exit(exitCode);
}

/** Never serialize an error message: provider and SDK errors can carry raw request/response text. */
function classifyReasonCode(error) {
  const message = error instanceof Error ? error.message : "";
  if (/^embedded_classify_gate_model_failed:/u.test(message)) return "classify_gate_model_failed";
  if (/manifest|classify|memory/u.test(message)) return "classify_gate_manifest_unreadable";
  if (/^invalid_repeats/u.test(message)) return "invalid_repeats";
  return "classify_gate_execution_failed";
}

/**
 * The Host composition this probe drives: the immutable production generation when one is selected, otherwise the
 * repository's own compiled test tree. The fallback is not a bypass — selecting a production generation needs the pinned
 * bundled-runtime input only the controlled release job downloads — and the report names which artifact produced the
 * numbers.
 */
async function loadHostRuntimeModule() {
  const { loadHostProductionModule } = await import("./lib/host-production-module.mjs");
  try {
    return { runtimeModule: await loadHostProductionModule("runtime.js"), artifact: "production-generation" };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (!/verified_bundled_runtime_input_required|production_artifact|ENOENT|not_found/u.test(code)) throw error;
    if (process.env.GAMEBUDDY_PROBE_HOST_BOOTSTRAP !== "1") await reexecUnderTestBootstrap();
    const runtimeModule = await import(pathToFileURL(resolve(repo, "host", "dist-test", "runtime.js")).href);
    return { runtimeModule, artifact: "compiled-test-artifact" };
  }
}

/**
 * Re-runs this probe with the suite bootstrap imported first, so the Host composition it loads can release its durable
 * path locks on Windows (`host/scripts/compiled-test-bootstrap.mjs` binds the verified reclaimer pair for the process).
 */
async function reexecUnderTestBootstrap() {
  const { spawn } = await import("node:child_process");
  const bootstrap = pathToFileURL(resolve(repo, "host", "scripts", "compiled-test-bootstrap.mjs")).href;
  const child = spawn(
    process.execPath,
    ["--import", bootstrap, fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    {
      stdio: "inherit",
      env: { ...process.env, GAMEBUDDY_PROBE_HOST_BOOTSTRAP: "1" },
    },
  );
  const code = await new Promise((resolveCode) =>
    child.once("exit", (value, signal) => resolveCode(value ?? (signal ? 2 : 1))),
  );
  process.exit(code);
}
