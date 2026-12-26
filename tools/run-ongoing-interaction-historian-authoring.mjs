#!/usr/bin/env node
import { spawn } from "node:child_process";
/**
 * Real provider gate for the embedded Historian authoring pipeline.
 * Runs only in a fresh GameBuddy-owned Node process with an in-memory test DB.
 * It never reads system Pi state and never creates a browser surface. It drives
 * the same embedded-SDK, no-tool, one-shot pipeline the product's Historian uses,
 * without waiting for the production context-pressure scheduler.
 *
 * WHAT IT PROVES:
 *   - the durable-category scenarios (semantic / interaction) prove the real model
 *     can author each category the companion domain holds;
 *   - `emotional-anchor` is a tool-heavy synthetic afternoon whose only durable
 *     content is an agreed nickname: the real model must author it, and the shared
 *     admission lifecycle must WRITE it (so the anchor survives the noise).
 *
 * The scenarios run with the gate's TEST-ONLY promotion activation so the
 * emitted-vs-written pair is observable; with promotion off, nothing is written.
 * The product flag is reported beside the result, never asserted.
 *
 * The Host composition is loaded from the immutable production generation when one
 * exists; a developer checkout with no such generation (the release-only bundled
 * runtime input is what the production builder requires) runs the same source
 * compiled into `host/dist-test`, and the report names which artifact produced the
 * evidence. Credentials never leave the SDK: this prints counts and outcomes only.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadHostProductionModule } from "./lib/host-production-module.mjs";

const timeoutMs = 45_000;
let exitCode = 0;
const priorNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "test";
// The composition is resolved BEFORE the temp root exists: the compiled-test fallback needs the suite
// bootstrap (the handle-bound Windows lock reclaimer is bound there), and that is a RE-EXEC rather than
// an in-process import so the bootstrap owns the whole process's capability exactly as `pnpm test` has it.
const { runtimeModule, artifact } = await loadHostRuntimeModule();
const root = await mkdtemp(join(tmpdir(), "gamebuddy-ongoing-historian-authoring-"));
try {
  const { runEmbeddedHistorianAuthoringGateInMemoryForTest } = await import(
    "../vendor/magic-context/packages/pi-plugin/dist/embedded-historian-gate.js"
  );
  const { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG, MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED } = runtimeModule;
  const runtime = await Promise.race([
    createCompanionRuntime(
      {
        playerId: "historian_gate_player",
        companionId: "historian_gate_companion",
        continuityId: "historian_gate_continuity",
      },
      root,
      undefined,
      DEFAULT_COMPANION_MODEL_CONFIG,
      undefined,
      undefined,
      false,
      undefined,
      "historian_gate_surface",
      undefined,
      "chat",
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error("runtime_boot_timeout")), 20_000)),
  ]);
  try {
    const registry = runtime.session.extensionRunner.getModelRegistry();
    const runScenario = (scenario) =>
      Promise.race([
        runEmbeddedHistorianAuthoringGateInMemoryForTest({
          registry,
          directory: runtime.paths.runtimeCwd,
          model: `${DEFAULT_COMPANION_MODEL_CONFIG.provider}/${DEFAULT_COMPANION_MODEL_CONFIG.modelId}`,
          thinkingLevel: DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel,
          timeoutMs,
          scenario,
          // TEST-ONLY ACTIVATION of the shared promotion/admission transaction. This is what the
          // three durable scenarios below measure: a fact the model authored has to pass admission
          // before it becomes a row, so "the model refused" and "the gate refused" are told apart
          // by the emitted-vs-written pair rather than being the same reading.
          testAutoPromote: true,
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`historian_gate_timeout:${scenario}`)), timeoutMs + 5_000),
        ),
      ]);
    const [semantic, interaction, ordinaryProcess, emotionalAnchor] = await Promise.all([
      runScenario("semantic"),
      runScenario("interaction"),
      runScenario("ordinary-process"),
      runScenario("emotional-anchor"),
    ]);
    for (const [name, result] of Object.entries({
      semantic,
      interaction,
      ordinaryProcess,
      emotionalAnchor,
    })) {
      if (result.compartmentCount < 1 || result.testAutoPromote !== true) {
        throw new Error(`unexpected_${name}_result`);
      }
    }
    const readings = {
      semantic: redactScenarioResult(semantic),
      interaction: redactScenarioResult(interaction),
      ordinaryProcess: redactScenarioResult(ordinaryProcess),
      emotionalAnchor: redactScenarioResult(emotionalAnchor),
    };
    const healthy = Object.entries(readings).every(([, reading]) => reading.compartmentCount >= 1);
    if (!healthy) {
      throw Object.assign(new Error("historian_gate_unexpected_aggregate"), {
        readings,
      });
    }
    // Every scenario must publish a compartment (the runner and parser work). All fact
    // counts are measurements of the model's choice of words plus the shared admission gate.
    console.log(
      JSON.stringify({
        state: "passed",
        artifact,
        authoring: "embedded-sdk-only",
        scenarios: readings,
        productAutoPromote: MAGIC_CONTEXT_AUTO_PROMOTE_ENABLED,
      }),
    );
  } finally {
    runtime.session.dispose();
  }
} catch (error) {
  // Never serialize an error message: provider and SDK errors can carry raw
  // request/response text. Keep the public report to an allowlisted outcome.
  const reasonCode = historianGateReasonCode(error);
  // The per-scenario counts travel with a failure too: a probe that redacts its readings on red
  // makes "the model said nothing" and "the gate refused it" the same report. Counts and outcomes
  // are all this ever prints - never a fact's text.
  const readings = error && typeof error === "object" ? error.readings : undefined;
  const observedCategoryCounts = historianGateObservedCategoryCounts(error);
  console.error(
    JSON.stringify({
      state: "failed",
      reasonCode,
      ...(readings === undefined ? {} : { scenarios: readings }),
      ...(observedCategoryCounts === undefined ? {} : { observedCategoryCounts }),
      autoPromote: false,
    }),
  );
  exitCode = 2;
} finally {
  if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = priorNodeEnv;
  await Promise.race([
    rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }),
    new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000)),
  ]);
  // Extension/database handles are intentionally retained by the embedded SDK;
  // this one-shot verifier must never wait for their process-global teardown.
  process.exit(exitCode);
}

/**
 * The Host composition this probe drives: the immutable production generation when
 * one is selected, otherwise the repository's own compiled test tree.
 *
 * <p>
 * THE FALLBACK IS NOT A BYPASS. Selecting a production generation is the release
 * builder's contract and it needs the pinned bundled-runtime input that only the
 * controlled release job downloads (`verified_bundled_runtime_input_required`).
 * `host/dist-test` is the same source compiled by `build-test-artifact.mjs`, which
 * `pnpm test` also runs against, so a developer probe measures the same composition
 * instead of reporting `not_measured` forever. The report names the artifact, so a
 * reader never has to guess which build produced the counts.
 * </p>
 */
async function loadHostRuntimeModule() {
  try {
    return { runtimeModule: await loadHostProductionModule("runtime.js"), artifact: "production-generation" };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (!/verified_bundled_runtime_input_required|production_artifact|ENOENT|not_found/u.test(code)) {
      throw error;
    }
    if (process.env.GAMEBUDDY_PROBE_HOST_BOOTSTRAP !== "1") {
      await reexecUnderTestBootstrap();
    }
    const compiledPath = resolve(hostRoot(), "dist-test", "runtime.js");
    const runtimeModule = await import(pathToFileURL(compiledPath).href);
    return { runtimeModule, artifact: "compiled-test-artifact" };
  }
}

/**
 * Re-runs this probe with the suite bootstrap imported first, so the Host composition it loads can
 * release its durable path locks on Windows.
 *
 * `<p>`
 * `host/scripts/compiled-test-bootstrap.mjs` binds the verified `GameBuddy.WindowsStaleLockReclaimer`
 * pair for the whole process, and `path-lock.ts` fails closed without it
 * (`windows_reclaimer_unavailable`). That is the same bootstrap `pnpm --dir host test` imports, so
 * this is the suite's own invocation rather than a new capability.
 * </p>
 */
async function reexecUnderTestBootstrap() {
  const bootstrap = pathToFileURL(resolve(hostRoot(), "scripts", "compiled-test-bootstrap.mjs")).href;
  const child = spawn(process.execPath, ["--import", bootstrap, fileURLToPath(import.meta.url)], {
    stdio: "inherit",
    env: { ...process.env, GAMEBUDDY_PROBE_HOST_BOOTSTRAP: "1" },
  });
  const code = await new Promise((resolveCode) =>
    child.once("exit", (value, signal) => resolveCode(value ?? (signal ? 2 : 1))),
  );
  process.exit(code);
}

function hostRoot() {
  return resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "host");
}

function historianGateReasonCode(error) {
  const message = error instanceof Error ? error.message : "";
  if (message === "runtime_boot_timeout") return message;
  if (message === "embedded_historian_gate_publication_missing") return "historian_gate_publication_missing";
  if (/^historian_gate_timeout:(semantic|interaction|ordinary-process|emotional-anchor)$/u.test(message)) {
    return "historian_gate_timeout";
  }
  if (/^unexpected_(semantic|interaction|ordinaryProcess|emotionalAnchor)_result$/u.test(message)) {
    return "historian_gate_unexpected_aggregate";
  }
  if (
    /^historian_gate_scenario_counts:(semantic|interaction|ordinary|emotional-anchor):semantic=\d+:interaction=\d+:written=\d+:admission=\d+$/u.test(
      message,
    )
  ) {
    return "historian_gate_unexpected_aggregate";
  }
  if (
    /^embedded_historian_gate_category_mismatch:(semantic|interaction|ordinary-process|emotional-anchor):semantic=\d+:interaction=\d+$/u.test(
      message,
    )
  ) {
    return "historian_gate_category_mismatch";
  }
  return "historian_gate_execution_failed";
}

function historianGateObservedCategoryCounts(error) {
  const message = error instanceof Error ? error.message : "";
  const match =
    /^(?:embedded_historian_gate_category_mismatch:(semantic|interaction|ordinary-process|emotional-anchor)|historian_gate_scenario_counts:(semantic|interaction|ordinary|emotional-anchor)):semantic=(\d+):interaction=(\d+)$/u.exec(
      message,
    );
  if (match === null) return undefined;
  return Object.freeze({
    scenario: match[1] ?? match[2],
    semanticMemoryCount: Number(match[3]),
    interactionEpisodeCount: Number(match[4]),
  });
}

function redactScenarioResult(result) {
  return Object.freeze({
    compartmentCount: result.compartmentCount,
    factsEmitted: result.factsEmitted,
    semanticFactsEmitted: result.semanticFactsEmitted,
    interactionEpisodeFactsEmitted: result.interactionEpisodeFactsEmitted,
    semanticMemoryCount: result.semanticMemoryCount,
    interactionEpisodeCount: result.interactionEpisodeCount,
    factsRejected: result.factsRejected,
    // Whether a fact reached the admission gate at all this run. A silent model and a refusing gate
    // are different facts about the product, and a reader must be able to tell them apart.
    gateExercised: result.factsEmitted > 0,
  });
}
