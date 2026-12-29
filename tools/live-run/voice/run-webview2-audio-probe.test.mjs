import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BINARY_ENV,
  CHECK_EVIDENCE_LEVEL,
  CHECK_IDS,
  EXIT_FAILED,
  EXIT_NOT_MEASURED,
  EXIT_PASSED,
  MODE_CHECK,
  MODE_PROBE,
  PROBE_BOOTSTRAP_PATH,
  PROBE_CSP,
  PROBE_EVIDENCE_LEVEL,
  PROBE_PROFILE,
  REPORT_SCHEMA,
  RENDER_QUANTUM_FRAMES,
  SESSION_COOKIE_NAME,
  SILERO_VAD_BUDGET_SPEC,
  STATUS_FAILED,
  STATUS_NOT_MEASURED,
  STATUS_PASSED,
  V2_BASELINE,
  aggregateWorkletBlocks,
  auditLocalSileroVadFootprint,
  buildNotMeasuredProbeReport,
  buildProbeLaunchUrl,
  buildProbePageHtml,
  buildProbePageScript,
  buildTaskkillArgs,
  buildWindowProbeScript,
  buildWorkletSource,
  classifyWebview2Probe,
  computeRingBufferBudget,
  createWindowController,
  exitCodeForReport,
  formatReportText,
  parseCliArgs,
  parseStrictSessionCookie,
  parseWindowProbeOutput,
  redactLaunchUrl,
  resolveProbeBinary,
  runCliAsync,
  runWebview2AudioProbe,
  runWebview2AudioProbeCheck,
  sanitizeContextSample,
  sanitizeProbeEvent,
  sanitizeWorkletBlock,
  startProbeServer,
  summarizeContextSamples,
  summarizeTimers,
  summarizeWasmCandidateEntries,
  validateLaunchUrlShape,
} from "./run-webview2-audio-probe.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./run-webview2-audio-probe.mjs", import.meta.url));
const TOKEN = "probe-bootstrap-token-0123456789";
const SESSION = "probe-session-value-0123456789";

function makeBlocks({
  phase,
  startSeq,
  count,
  startMs,
  quanta = 8,
  intervalMs = (RENDER_QUANTUM_FRAMES / 48_000) * 1000,
  gapAtBlock = -1,
  gapMs = 0,
}) {
  const blocks = [];
  let cursor = startMs;
  let seq = startSeq;
  for (let index = 0; index < count; index += 1) {
    if (index === gapAtBlock) cursor += gapMs;
    const start = cursor;
    const end = start + (quanta - 1) * intervalMs;
    blocks.push({
      kind: "worklet_block",
      seq: seq++,
      phase,
      startMs: start,
      endMs: end,
      firstFrame: index * quanta * RENDER_QUANTUM_FRAMES,
      lastFrame: index * quanta * RENDER_QUANTUM_FRAMES + (quanta - 1) * RENDER_QUANTUM_FRAMES,
      quanta,
      maxGapMs: index === gapAtBlock ? intervalMs + gapMs : intervalMs,
      maxGapAtMs: start,
      sumGapMs: (quanta - 1) * intervalMs + (index === gapAtBlock ? gapMs : 0),
      gapCount: quanta - 1,
      gapsOver50Ms: index === gapAtBlock && gapMs > 50 ? 1 : 0,
      sampleRate: 48_000,
      clockSource: "Date.now",
    });
    cursor = end + intervalMs;
  }
  return { blocks, nextSeq: seq, nextMs: cursor };
}

function healthyInputs({ hiddenGapMs = 0 } = {}) {
  const intervalMs = (RENDER_QUANTUM_FRAMES / 48_000) * 1000;
  const visible = makeBlocks({ phase: "visible", startSeq: 0, count: 150, startMs: 1_000, intervalMs });
  const hidden = makeBlocks({
    phase: "hidden",
    startSeq: visible.nextSeq,
    count: 350,
    startMs: visible.nextMs,
    intervalMs,
    gapAtBlock: hiddenGapMs > 0 ? 100 : -1,
    gapMs: hiddenGapMs,
  });
  const restored = makeBlocks({
    phase: "restored",
    startSeq: hidden.nextSeq,
    count: 90,
    startMs: hidden.nextMs,
    intervalMs,
  });
  const blocks = [...visible.blocks, ...hidden.blocks, ...restored.blocks];
  const contextSamples = [
    { phase: "visible", perfNowMs: 1_000, state: "running", currentTime: 1.0 },
    { phase: "visible", perfNowMs: 5_000, state: "running", currentTime: 5.0 },
    { phase: "hidden", perfNowMs: 6_000, state: "running", currentTime: 6.0 },
    { phase: "hidden", perfNowMs: 15_000, state: "running", currentTime: 15.0 },
    { phase: "restored", perfNowMs: 15_500, state: "running", currentTime: 15.5 },
    { phase: "restored", perfNowMs: 18_000, state: "running", currentTime: 18.0 },
  ];
  const summary = {
    audioOk: true,
    phase: "restored",
    phases: { visibleMs: 4_500, hiddenMs: 9_000, restoredMs: 2_500 },
    errors: [],
  };
  return { blocks, contextSamples, summary };
}

test("check mode CLI emits a passing JSON contract report with every check id", () => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, "--mode", "check", "--json"], {
    encoding: "utf8",
    timeout: 30_000,
    env: process.env,
  });
  assert.equal(result.status, EXIT_PASSED, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema, REPORT_SCHEMA);
  assert.equal(report.mode, MODE_CHECK);
  assert.equal(report.evidenceLevel, CHECK_EVIDENCE_LEVEL);
  assert.equal(report.status, STATUS_PASSED);
  assert.deepEqual(
    report.checks.map((check) => check.id),
    [...CHECK_IDS],
  );
  for (const check of report.checks) {
    assert.equal(check.status, STATUS_PASSED, `${check.id} failed: ${JSON.stringify(check.cases)}`);
    assert.ok(check.cases.length > 0, `${check.id} has no cases`);
    for (const entry of check.cases) assert.equal(entry.ok, true, `${check.id}/${entry.name}: ${entry.error}`);
  }
});

test("check suite passes when invoked directly through the library entry point", async () => {
  const report = await runWebview2AudioProbeCheck();
  assert.equal(report.status, STATUS_PASSED);
  assert.equal(report.checks.length, CHECK_IDS.length);
  for (const check of report.checks) assert.equal(check.status, STATUS_PASSED);
  assert.ok(formatReportText(report).includes("status=passed"));
});

test("CLI help and malformed usage return documented exit codes", async () => {
  let out = "";
  let err = "";
  const capture = {
    write(text) {
      out += text;
      return true;
    },
  };
  const errCapture = {
    write(text) {
      err += text;
      return true;
    },
  };
  assert.equal(await runCliAsync(["--help"], { stdout: capture, stderr: errCapture }), EXIT_PASSED);
  assert.ok(out.includes("--mode check|probe"));
  out = "";
  assert.equal(await runCliAsync(["--mode", "bogus"], { stdout: capture, stderr: errCapture }), EXIT_NOT_MEASURED);
  assert.ok(err.includes("invalid_mode"));
  assert.deepEqual(parseCliArgs(["--mode", "probe", "--json", "--out", "a.json", "--binary", "b.exe"]), {
    mode: MODE_PROBE,
    json: true,
    outPath: "a.json",
    binaryPath: "b.exe",
  });
});

test("CLI --mode check --json --out writes the same JSON report to disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gb-webview2-probe-test-"));
  try {
    const outPath = join(dir, "nested", "check-report.json");
    let emitted = "";
    let errors = "";
    const code = await runCliAsync(["--mode", "check", "--json", "--out", outPath], {
      stdout: {
        write(text) {
          emitted += text;
          return true;
        },
      },
      stderr: {
        write(text) {
          errors += text;
          return true;
        },
      },
    });
    assert.equal(code, EXIT_PASSED, errors);
    assert.deepEqual(JSON.parse(readFileSync(outPath, "utf8")), JSON.parse(emitted));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("probe mode reports not_measured for unsupported platform and missing binary", async () => {
  const unsupported = await runWebview2AudioProbe({ platform: "linux" });
  assert.equal(unsupported.status, STATUS_NOT_MEASURED);
  assert.equal(unsupported.reasonCode, "windows_platform_required");
  assert.equal(unsupported.verdict, null);
  assert.equal(exitCodeForReport(unsupported), EXIT_NOT_MEASURED);
  const missing = await runWebview2AudioProbe({ platform: "win32", repoRoot: "Z:\\missing", exists: () => false });
  assert.equal(missing.status, STATUS_NOT_MEASURED);
  assert.equal(missing.reasonCode, "webview2_probe_binary_unavailable");
  assert.equal(exitCodeForReport(missing), EXIT_NOT_MEASURED);
  const report = buildNotMeasuredProbeReport("webview2_probe_binary_unavailable");
  assert.equal(report.mode, MODE_PROBE);
  assert.equal(report.evidenceLevel, PROBE_EVIDENCE_LEVEL);
  assert.equal(report.probe.measured, false);
  assert.equal(exitCodeForReport({ status: STATUS_FAILED }), EXIT_FAILED);
  assert.equal(exitCodeForReport({ status: STATUS_PASSED }), EXIT_PASSED);
  assert.equal(exitCodeForReport({ status: "unknown" }), EXIT_NOT_MEASURED);
  assert.equal(resolveProbeBinary({ repoRoot: "R", exists: () => false }).candidates.length, 2);
  assert.equal(
    resolveProbeBinary({ repoRoot: "R", configuredPath: "C:\\x.exe", exists: () => false }).candidates.length,
    3,
  );
  assert.equal(BINARY_ENV, "GAMEBUDDY_TAURI_PROBE_EXE");
});

test("launch URL builder and shape validator follow desktop-tauri bootstrap rules", () => {
  const url = buildProbeLaunchUrl(43_111, TOKEN);
  assert.equal(url, `http://127.0.0.1:43111/#profile=${PROBE_PROFILE}&boot=${TOKEN}`);
  assert.deepEqual(validateLaunchUrlShape(url), {
    ok: true,
    port: 43_111,
    profile: PROBE_PROFILE,
    tokenLength: TOKEN.length,
    cleanUrl: "http://127.0.0.1:43111/#profile=probe",
  });
  assert.equal(redactLaunchUrl(url), "http://127.0.0.1:43111/#profile=probe&boot=<redacted>");
  const minToken = "a".repeat(22);
  const maxToken = "A".repeat(128);
  assert.equal(validateLaunchUrlShape(buildProbeLaunchUrl(43_111, minToken)).ok, true);
  assert.equal(validateLaunchUrlShape(buildProbeLaunchUrl(43_111, maxToken)).ok, true);
  assert.equal(
    validateLaunchUrlShape(`http://127.0.0.1:43111/#profile=probe&boot=${"a".repeat(21)}`).code,
    "invalid_bot_token",
  );
  assert.equal(
    validateLaunchUrlShape(`http://127.0.0.1:43111/#profile=probe&boot=${"a".repeat(129)}`).code,
    "invalid_bot_token",
  );
  const invalidUrls = [
    ["http://localhost:43111/#profile=probe&boot=" + TOKEN, "non_loopback_host"],
    ["http://127.0.0.1:80/#profile=probe&boot=" + TOKEN, "default_port_not_allowed"],
    ["http://127.0.0.1:43111/?q=1#profile=probe&boot=" + TOKEN, "query_not_allowed"],
    ["http://127.0.0.1:43111/path#profile=probe&boot=" + TOKEN, "path_not_allowed"],
    ["http://user@127.0.0.1:43111/#profile=probe&boot=" + TOKEN, "userinfo_not_allowed"],
    ["https://127.0.0.1:43111/#profile=probe&boot=" + TOKEN, "scheme_not_http"],
    ["http://127.0.0.1:43111/#profile=bad%20id&boot=" + TOKEN, "invalid_profile"],
    ["http://127.0.0.1:43111/#profile=probe", "malformed_fragment"],
  ];
  for (const [candidate, code] of invalidUrls) assert.equal(validateLaunchUrlShape(candidate).code, code, candidate);
  assert.throws(() => buildProbeLaunchUrl(0, TOKEN), /invalid_probe_port/);
  assert.throws(() => buildProbeLaunchUrl(80, TOKEN), /invalid_probe_port/);
  assert.throws(() => buildProbeLaunchUrl(43_111, "short"), /invalid_bootstrap_token/);
  assert.throws(() => buildProbeLaunchUrl(43_111, TOKEN, "bad profile"), /invalid_probe_profile/);
});

test("strict session cookie parser mirrors the Rust strict Set-Cookie policy", () => {
  const canonical = `${SESSION_COOKIE_NAME}=${SESSION}; HttpOnly; SameSite=Strict; Path=/`;
  const parsed = parseStrictSessionCookie(canonical);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.name, SESSION_COOKIE_NAME);
  assert.equal(parseStrictSessionCookie(`${canonical}; Secure`).ok, true);
  const rejected = [
    [`${SESSION_COOKIE_NAME}=${SESSION}; SameSite=Strict; Path=/`, "missing_httponly"],
    [`${SESSION_COOKIE_NAME}=${SESSION}; HttpOnly; Path=/`, "missing_samesite"],
    [`${SESSION_COOKIE_NAME}=${SESSION}; HttpOnly; SameSite=Lax; Path=/`, "invalid_samesite"],
    [`${SESSION_COOKIE_NAME}=${SESSION}; HttpOnly; SameSite=Strict; Path=/x`, "invalid_path"],
    [`other=${SESSION}; HttpOnly; SameSite=Strict; Path=/`, "wrong_name"],
    [`${SESSION_COOKIE_NAME}=${SESSION}; HttpOnly; SameSite=Strict; Path=/; Domain=127.0.0.1`, "attribute_not_allowed"],
    [`${SESSION_COOKIE_NAME}=bad value; HttpOnly; SameSite=Strict; Path=/`, "invalid_value"],
  ];
  for (const [header, code] of rejected) assert.equal(parseStrictSessionCookie(header).code, code, header);
});

test("probe server serves exact bootstrap, CSP page, page script and worklet routes", async () => {
  const server = await startProbeServer({
    windowController: null,
    hiddenDurationMs: 60,
    bootstrapToken: TOKEN,
    sessionValue: SESSION,
  });
  try {
    assert.equal(validateLaunchUrlShape(server.launchUrl).ok, true);
    assert.equal(server.launchUrl.includes(TOKEN), true);
    const bootstrap = await fetch(`${server.origin}${PROBE_BOOTSTRAP_PATH}`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: TOKEN }),
    });
    assert.equal(bootstrap.status, 200);
    assert.equal(parseStrictSessionCookie(bootstrap.headers.get("set-cookie")).ok, true);
    assert.deepEqual(await bootstrap.json(), { apiVersion: 1, status: "ok" });
    const wrongToken = await fetch(`${server.origin}${PROBE_BOOTSTRAP_PATH}`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: "wrong-token-0123456789012345" }),
    });
    assert.equal(wrongToken.status, 403);
    assert.equal((await wrongToken.json()).cause, "bootstrap_token_mismatch");
    const wrongOrigin = await fetch(`${server.origin}${PROBE_BOOTSTRAP_PATH}`, {
      method: "POST",
      headers: { Origin: "http://127.0.0.1:43112", "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: TOKEN }),
    });
    assert.equal(wrongOrigin.status, 403);
    assert.equal((await wrongOrigin.json()).cause, "origin_mismatch");
    const page = await fetch(`${server.origin}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("content-security-policy"), PROBE_CSP);
    const html = await page.text();
    assert.equal(html, buildProbePageHtml());
    assert.equal(html.includes(TOKEN), false);
    const pageScript = await fetch(`${server.origin}/probe-page.js`);
    assert.equal(pageScript.status, 200);
    assert.equal(await pageScript.text(), buildProbePageScript({ hiddenDurationMs: 60 }));
    const worklet = await fetch(`${server.origin}/probe-worklet.js`);
    assert.equal(worklet.status, 200);
    assert.equal(await worklet.text(), buildWorkletSource());
    assert.equal(server.state.bootstrapAccepted, 1);
    assert.equal(server.state.bootstrapRejected, 2);
  } finally {
    await server.close();
  }
});

test("probe server hides via control API, auto-restores, and accepts telemetry/events/summary", async () => {
  const calls = { hide: 0, show: 0, hwnd: null };
  const controller = {
    async hide() {
      calls.hide += 1;
      return { ok: true, hwnd: 4242, visibleBefore: true, visibleAfter: false };
    },
    async show(hwnd) {
      calls.show += 1;
      calls.hwnd = hwnd;
      return { ok: true, hwnd, visibleBefore: false, visibleAfter: true };
    },
  };
  const server = await startProbeServer({ windowController: controller, hiddenDurationMs: 50 });
  try {
    const hide = await fetch(`${server.origin}/api/probe/hide`, { method: "POST", body: "{}" });
    assert.equal(hide.status, 200);
    const hideBody = await hide.json();
    assert.equal(hideBody.ok, true);
    assert.equal(hideBody.hwnd, 4242);
    assert.equal(hideBody.visibleAfter, false);
    const conflict = await fetch(`${server.origin}/api/probe/hide`, { method: "POST", body: "{}" });
    assert.equal(conflict.status, 409);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(calls.hide, 1);
    assert.equal(calls.show, 1);
    assert.equal(calls.hwnd, 4242);
    assert.equal(server.state.phase, "restored");
    assert.equal(server.state.restoreOk, true);
    const block = makeBlocks({ phase: "hidden", startSeq: 0, count: 1, startMs: 1_000 }).blocks[0];
    const telemetry = await fetch(`${server.origin}/api/probe/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phase: "hidden",
        blocks: [block, { kind: "worklet_block", phase: "bogus" }],
        context: { phase: "hidden", perfNowMs: 1_000, state: "running", currentTime: 1.0 },
      }),
    });
    const telemetryBody = await telemetry.json();
    assert.equal(telemetryBody.serverPhase, "restored");
    assert.equal(telemetryBody.blocksStored, 1);
    assert.equal(server.state.contextSamples.length, 1);
    assert.equal(server.state.firstRestoredObservedAtNodeMs !== null, true);
    const event = await fetch(`${server.origin}/api/probe/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "phase_change", phase: "hidden", from: "visible", to: "hidden", perfNowMs: 1_000 }),
    });
    assert.equal(event.status, 200);
    assert.equal(server.state.events.length, 1);
    const summaryFetch = fetch(`${server.origin}/api/probe/summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioOk: true,
        phase: "restored",
        phases: { visibleMs: 1, hiddenMs: 2, restoredMs: 3 },
        errors: [],
      }),
    });
    const summary = await server.summaryPromise;
    assert.equal(summary.phase, "restored");
    assert.equal((await summaryFetch).status, 200);
  } finally {
    await server.close();
  }
  const failing = await startProbeServer({
    windowController: {
      async hide() {
        return { ok: false, reason: "main_window_handle_missing", hwnd: 0 };
      },
    },
    hiddenDurationMs: 50,
  });
  try {
    const response = await fetch(`${failing.origin}/api/probe/hide`, { method: "POST", body: "{}" });
    assert.equal(response.status, 500);
    assert.equal((await response.json()).reason, "main_window_handle_missing");
    assert.equal(failing.state.phase, "visible");
    assert.equal(failing.state.hideError, "main_window_handle_missing");
  } finally {
    await failing.close();
  }
});

test("sanitizers accept canonical probe records and reject malformed shapes", () => {
  const block = makeBlocks({ phase: "visible", startSeq: 7, count: 1, startMs: 100 }).blocks[0];
  const cleanBlock = sanitizeWorkletBlock({ ...block, clockSource: "Date.now" });
  assert.equal(cleanBlock.seq, 7);
  assert.equal(cleanBlock.clockSource, "Date.now");
  assert.equal(sanitizeWorkletBlock({ ...block, phase: "bogus" }), null);
  assert.equal(sanitizeWorkletBlock({ ...block, quanta: 0 }), null);
  assert.equal(sanitizeWorkletBlock({ ...block, maxGapMs: -1 }), null);
  assert.equal(sanitizeWorkletBlock({ ...block, quanta: "8" }), null);
  assert.deepEqual(
    sanitizeContextSample({ phase: "hidden", perfNowMs: 10, state: "running", currentTime: 1 }, "visible"),
    {
      phase: "hidden",
      perfNowMs: 10,
      state: "running",
      currentTime: 1,
      baseLatency: null,
      outputLatency: null,
    },
  );
  assert.equal(sanitizeContextSample({ phase: "bogus", perfNowMs: 10 }, "bogus"), null);
  const event = sanitizeProbeEvent(
    { type: "phase_change", phase: "hidden", perfNowMs: 12, from: "visible", to: "hidden", unknown: "x" },
    99,
  );
  assert.equal(event.type, "phase_change");
  assert.equal(event.nodeAtMs, 99);
  assert.equal(Object.hasOwn(event, "unknown"), false);
  assert.equal(sanitizeProbeEvent({ type: "" }, 99), null);
});

test("healthy worklet cadence aggregates and classifies Go", () => {
  const { blocks, contextSamples, summary } = healthyInputs();
  const aggregate = aggregateWorkletBlocks(blocks);
  assert.equal(aggregate.sampleRate, 48_000);
  assert.equal(aggregate.clockSource, "Date.now");
  assert.equal(aggregate.blockCount, 590);
  assert.equal(aggregate.missingSeqCount, 0);
  assert.equal(aggregate.phases.visible.blockCount, 150);
  assert.equal(aggregate.phases.hidden.blockCount, 350);
  assert.equal(aggregate.phases.restored.blockCount, 90);
  const hidden = aggregate.phases.hidden;
  assert.ok(hidden.maxRenderGapMs <= 3, `hidden max gap ${hidden.maxRenderGapMs}`);
  assert.ok(hidden.quantumRateRatio > 0.99 && hidden.quantumRateRatio < 1.01, `rate ratio ${hidden.quantumRateRatio}`);
  assert.ok(hidden.meanIntervalMs >= 2.6 && hidden.meanIntervalMs <= 2.8);
  assert.equal(hidden.gapsOver50MsCount, 0);
  const context = summarizeContextSamples(contextSamples);
  assert.equal(context.phases.hidden.sampleCount, 2);
  assert.equal(context.phases.hidden.progressRatio, 1);
  const decision = classifyWebview2Probe({ blockAggregate: aggregate, contextSummary: context, summary });
  assert.equal(decision.verdict, "go");
  assert.deepEqual(decision.fatalReasons, []);
  assert.deepEqual(decision.noGoReasons, []);
  assert.deepEqual(decision.thresholds, V2_BASELINE);
});

test("aggregate detects missing sequence numbers and block ordering by seq", () => {
  const { blocks } = healthyInputs();
  const sparse = blocks.filter((block) => block.seq !== 5).reverse();
  const aggregate = aggregateWorkletBlocks(sparse);
  assert.equal(aggregate.missingSeqCount, 1);
  assert.equal(aggregate.phases.visible.blockCount, 149);
});

test("hidden render gap and quantum rate drop produce No-Go with named reason codes", () => {
  const { blocks, contextSamples, summary } = healthyInputs({ hiddenGapMs: 1_200 });
  const aggregate = aggregateWorkletBlocks(blocks);
  const hidden = aggregate.phases.hidden;
  assert.ok(hidden.maxRenderGapMs >= 1_200, `gap ${hidden.maxRenderGapMs}`);
  assert.ok(hidden.quantumRateRatio < 0.9, `rate ${hidden.quantumRateRatio}`);
  assert.ok(hidden.gapsOver50MsCount >= 1);
  assert.ok(hidden.topGaps.some((entry) => entry.gapMs >= 1_200));
  const decision = classifyWebview2Probe({
    blockAggregate: aggregate,
    contextSummary: summarizeContextSamples(contextSamples),
    summary,
  });
  assert.equal(decision.verdict, "no_go");
  assert.deepEqual(decision.noGoReasons.map((entry) => entry.code).sort(), [
    "hidden_quantum_rate_below_floor",
    "hidden_render_gap_exceeds_ceiling",
  ]);
});

test("audio clock stall and non-running AudioContext produce No-Go", () => {
  const { blocks, contextSamples, summary } = healthyInputs();
  const aggregate = aggregateWorkletBlocks(blocks);
  const stalledSamples = contextSamples.map((sample) =>
    sample.phase === "hidden" && sample.perfNowMs === 15_000 ? { ...sample, currentTime: 6.2 } : sample,
  );
  const stalled = classifyWebview2Probe({
    blockAggregate: aggregate,
    contextSummary: summarizeContextSamples(stalledSamples),
    summary,
  });
  assert.equal(stalled.verdict, "no_go");
  assert.ok(stalled.noGoReasons.some((entry) => entry.code === "hidden_audio_clock_stalled"));
  const suspendedSamples = contextSamples.map((sample, index) =>
    index === 3 ? { ...sample, state: "suspended", currentTime: 6.0 } : sample,
  );
  const suspended = classifyWebview2Probe({
    blockAggregate: aggregate,
    contextSummary: summarizeContextSamples(suspendedSamples),
    summary,
  });
  assert.equal(suspended.verdict, "no_go");
  const codes = suspended.noGoReasons.map((entry) => entry.code);
  assert.ok(codes.includes("hidden_audio_context_not_running"));
  assert.ok(codes.includes("hidden_audio_clock_stalled"));
});

test("zero hidden quanta with a multi-second interphase gap classify as suspended No-Go", () => {
  const intervalMs = (RENDER_QUANTUM_FRAMES / 48_000) * 1000;
  const visible = makeBlocks({ phase: "visible", startSeq: 0, count: 150, startMs: 1_000, intervalMs });
  const restored = makeBlocks({
    phase: "restored",
    startSeq: visible.nextSeq,
    count: 90,
    startMs: visible.nextMs + 9_000,
    intervalMs,
  });
  const aggregate = aggregateWorkletBlocks([...visible.blocks, ...restored.blocks]);
  assert.equal(aggregate.phases.hidden.blockCount, 0);
  assert.ok(aggregate.maxInterPhaseGapMs >= 9_000);
  const context = summarizeContextSamples([
    { phase: "visible", perfNowMs: 1_000, state: "running", currentTime: 1.0 },
    { phase: "hidden", perfNowMs: 2_000, state: "running", currentTime: 2.0 },
    { phase: "hidden", perfNowMs: 8_000, state: "running", currentTime: 2.0 },
    { phase: "restored", perfNowMs: 9_000, state: "running", currentTime: 2.0 },
    { phase: "restored", perfNowMs: 11_000, state: "running", currentTime: 4.0 },
  ]);
  const decision = classifyWebview2Probe({
    blockAggregate: aggregate,
    contextSummary: context,
    summary: { audioOk: true, phase: "restored", phases: { hiddenMs: 9_000 }, errors: [] },
  });
  assert.equal(decision.verdict, "no_go");
  const codes = decision.noGoReasons.map((entry) => entry.code);
  assert.ok(codes.includes("hidden_audio_suspended_no_hidden_quanta"));
  assert.ok(codes.includes("hidden_audio_clock_stalled"));
});

test("Go/No-Go thresholds treat exact boundary values as Go and over-ceiling values as No-Go", () => {
  const boundaryAggregate = ({ hiddenGapMs = 250, hiddenRate = 0.9 } = {}) => ({
    phases: {
      visible: { blockCount: 10, maxRenderGapMs: 2 },
      hidden: { blockCount: 10, maxRenderGapMs: hiddenGapMs, quantumRateRatio: hiddenRate },
      restored: { blockCount: 10, maxRenderGapMs: 2 },
    },
    maxInterPhaseGapMs: 2,
  });
  const summary = { audioOk: true, phase: "restored", phases: { hiddenMs: 9_000 }, errors: [] };
  const context = ({ progressRatio = 0.85, statesSeen = ["running"] } = {}) => ({
    phases: { hidden: { sampleCount: 2, progressRatio, statesSeen } },
  });
  assert.equal(V2_BASELINE.hiddenMaxRenderGapMsCeiling, 250);
  assert.equal(V2_BASELINE.minHiddenQuantumRateRatio, 0.9);
  assert.equal(V2_BASELINE.minAudioClockProgressRatio, 0.85);
  assert.equal(
    classifyWebview2Probe({ blockAggregate: boundaryAggregate(), contextSummary: context(), summary }).verdict,
    "go",
  );
  const overGap = classifyWebview2Probe({
    blockAggregate: boundaryAggregate({ hiddenGapMs: 250.1 }),
    contextSummary: context(),
    summary,
  });
  assert.equal(overGap.verdict, "no_go");
  assert.equal(overGap.noGoReasons[0].code, "hidden_render_gap_exceeds_ceiling");
  const underRate = classifyWebview2Probe({
    blockAggregate: boundaryAggregate({ hiddenRate: 0.8999 }),
    contextSummary: context(),
    summary,
  });
  assert.equal(underRate.verdict, "no_go");
  assert.equal(underRate.noGoReasons[0].code, "hidden_quantum_rate_below_floor");
  const underClock = classifyWebview2Probe({
    blockAggregate: boundaryAggregate(),
    contextSummary: context({ progressRatio: 0.8499 }),
    summary,
  });
  assert.equal(underClock.verdict, "no_go");
  assert.equal(underClock.noGoReasons[0].code, "hidden_audio_clock_stalled");
  const custom = classifyWebview2Probe({
    blockAggregate: boundaryAggregate({ hiddenGapMs: 60 }),
    contextSummary: context(),
    summary,
    thresholds: { ...V2_BASELINE, hiddenMaxRenderGapMsCeiling: 50 },
  });
  assert.equal(custom.verdict, "no_go");
  const notHidden = classifyWebview2Probe({
    blockAggregate: boundaryAggregate(),
    contextSummary: context(),
    summary: { audioOk: true, phase: "visible", phases: { hiddenMs: null }, errors: [] },
  });
  assert.equal(notHidden.verdict, "inconclusive");
  assert.ok(notHidden.fatalReasons.includes("hidden_phase_not_observed"));
  const audioFailed = classifyWebview2Probe({
    blockAggregate: boundaryAggregate(),
    contextSummary: context(),
    summary: { audioOk: false, phase: "restored", phases: { hiddenMs: 9_000 }, errors: ["audio_worklet_unavailable"] },
  });
  assert.equal(audioFailed.verdict, "inconclusive");
  assert.ok(audioFailed.fatalReasons.includes("audio_setup_failed"));
  const unstableVisible = classifyWebview2Probe({
    blockAggregate: {
      phases: {
        visible: { blockCount: 10, maxRenderGapMs: 251 },
        hidden: { blockCount: 10, maxRenderGapMs: 2, quantumRateRatio: 1 },
        restored: { blockCount: 10, maxRenderGapMs: 2 },
      },
    },
    contextSummary: context(),
    summary,
  });
  assert.equal(unstableVisible.verdict, "inconclusive");
  assert.ok(unstableVisible.fatalReasons.includes("visible_baseline_render_gap_unstable"));
});

test("timer drift aggregation detects hidden throttling and handles zero or missing data", () => {
  const timers = {
    expectedMs: 20,
    perPhase: {
      visible: { ticks: 200, maxGapMs: 21, sumAbsDriftMs: 200, maxDriftMs: 2, minDriftMs: -2 },
      hidden: { ticks: 9, maxGapMs: 1_005, sumAbsDriftMs: 8_800, maxDriftMs: 985, minDriftMs: 980 },
      restored: { ticks: 120, maxGapMs: 23, sumAbsDriftMs: 360, maxDriftMs: 3, minDriftMs: -2 },
    },
  };
  const summary = summarizeTimers(timers, { visibleMs: 4_000, hiddenMs: 9_000, restoredMs: 2_400 });
  assert.equal(summary.perPhase.visible.coverageRatio, 1);
  assert.equal(summary.perPhase.visible.meanAbsDriftMs, 1);
  assert.equal(summary.perPhase.visible.throttled, false);
  assert.equal(summary.perPhase.hidden.coverageRatio, 0.02);
  assert.equal(summary.perPhase.hidden.maxGapMs, 1_005);
  assert.equal(summary.perPhase.hidden.meanAbsDriftMs, 977.778);
  assert.equal(summary.perPhase.hidden.throttled, true);
  assert.equal(summary.hiddenTimerThrottled, true);
  assert.equal(summary.perPhase.restored.throttled, false);
  const zero = summarizeTimers({ expectedMs: 20, perPhase: { hidden: { ticks: 0 } } }, { hiddenMs: 9_000 });
  assert.equal(zero.perPhase.hidden.coverageRatio, 0);
  assert.equal(zero.perPhase.hidden.throttled, true);
  const missing = summarizeTimers(null, null);
  assert.equal(missing.perPhase.visible.coverageRatio, null);
  assert.equal(missing.perPhase.visible.throttled, false);
  assert.equal(missing.hiddenTimerThrottled, false);
});

test("window controller script uses WM_CLOSE hide-to-tray then product show restore, with exact-pid cleanup", async () => {
  const script = buildWindowProbeScript();
  assert.ok(script.includes("EnumWindows") && script.includes("FindVisibleWindow"));
  assert.ok(script.includes("PostMessageW") && script.includes("CloseWindow") && script.includes("0x0010"));
  assert.ok(script.includes("ShowWindow(new IntPtr(h), 0)") && script.includes("ShowWindow(new IntPtr(h), 5)"));
  assert.equal(/taskkill|Stop-Process|Get-Process/u.test(script), false);
  assert.equal(
    parseWindowProbeOutput(
      '{"ok":true,"action":"close","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":false}\n',
    ).visibleAfter,
    false,
  );
  assert.equal(
    parseWindowProbeOutput(
      '{"ok":true,"action":"show","hwnd":77,"aliveBefore":true,"visibleBefore":false,"visibleAfter":true}\n',
    ).visibleAfter,
    true,
  );
  assert.throws(() => parseWindowProbeOutput("garbage"), /window_probe_output_unparseable/);
  assert.deepEqual(buildTaskkillArgs(1234), ["/PID", "1234", "/T", "/F"]);
  assert.throws(() => buildTaskkillArgs(0), /invalid_taskkill_pid/);
  assert.throws(() => buildTaskkillArgs("1234"), /invalid_taskkill_pid/);
  const calls = [];
  const fakeExec = async (command, args) => {
    const action = args[args.length - 2];
    calls.push({ command, action });
    if (action === "find") return { stdout: '{"ok":true,"action":"find","hwnd":77,"visible":true}\n', stderr: "" };
    if (action === "close")
      return {
        stdout: '{"ok":true,"action":"close","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":false}\n',
        stderr: "",
      };
    if (action === "state")
      return {
        stdout: '{"ok":true,"action":"state","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":true}\n',
        stderr: "",
      };
    if (action === "show")
      return {
        stdout: '{"ok":true,"action":"show","hwnd":77,"aliveBefore":true,"visibleBefore":false,"visibleAfter":true}\n',
        stderr: "",
      };
    throw new Error(`unexpected_action:${action}`);
  };
  const controller = createWindowController({
    pid: 4321,
    scriptPath: "C:\\tmp\\win-probe.ps1",
    execFileImpl: fakeExec,
  });
  assert.equal(await controller.findVisibleWindow(), 77);
  const hidden = await controller.hide();
  assert.deepEqual(
    { ok: hidden.ok, hwnd: hidden.hwnd, visibleBefore: hidden.visibleBefore, visibleAfter: hidden.visibleAfter },
    {
      ok: true,
      hwnd: 77,
      visibleBefore: true,
      visibleAfter: false,
    },
  );
  const shown = await controller.show(77);
  assert.equal(shown.ok, true);
  assert.equal(shown.visibleAfter, true);
  assert.deepEqual(
    calls.map((entry) => entry.action),
    ["find", "close", "show"],
  );
  const spawnCalls = [];
  const restoring = createWindowController({
    pid: 4321,
    scriptPath: "C:\\tmp\\win-probe.ps1",
    execFileImpl: fakeExec,
    restoreLaunch: {
      command: "C:\\tauri.exe",
      args: ["--launch-url", "http://127.0.0.1:43111/#profile=probe&boot=x"],
      cwd: ".",
      env: {},
    },
    spawnImpl: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return {
        pid: 999,
        kill() {},
        once(name, fn) {
          if (name === "exit") setImmediate(() => fn(0, null));
        },
        on() {},
      };
    },
  });
  const restored = await restoring.show(77);
  assert.equal(restored.ok, true);
  assert.equal(restored.restoreLaunch.exited, true);
  assert.equal(spawnCalls.length, 1);
  assert.deepEqual(spawnCalls[0].args, ["--launch-url", "http://127.0.0.1:43111/#profile=probe&boot=x"]);
  assert.throws(() => createWindowController({ pid: 0, scriptPath: "x" }), /invalid_window_pid/);
});

test("Silero VAD ring buffer budget and WASM/ONNX footprint candidates are exact", () => {
  const budget = computeRingBufferBudget(SILERO_VAD_BUDGET_SPEC);
  assert.equal(budget.bytesPerSecond, 64_000);
  assert.deepEqual(
    budget.windows.map((entry) => [entry.seconds, entry.bytes]),
    [
      [2, 128_000],
      [5, 320_000],
      [8, 512_000],
      [10, 640_000],
    ],
  );
  assert.equal(budget.windows[0].kib, 125);
  assert.equal(budget.stateElements, 256);
  assert.equal(budget.stateBytes, 1_024);
  assert.equal(budget.renderQuantumBytes, 512);
  assert.equal(budget.window512Bytes, 2_048);
  const fixture = [
    { name: "ort-wasm-simd-threaded.wasm", bytes: 12_942_611 },
    { name: "ort-wasm-simd-threaded.jsep.wasm", bytes: 26_101_073 },
    { name: "ort-wasm-simd-threaded.asyncify.wasm", bytes: 23_567_050 },
    { name: "ort-wasm-simd-threaded.jspi.wasm", bytes: 14_555_814 },
    { name: "ort.wasm.min.mjs", bytes: 50_069 },
    { name: "ort.min.mjs", bytes: 360_011 },
    { name: "ort-wasm-simd-threaded.mjs", bytes: 24_180 },
  ];
  const summary = summarizeWasmCandidateEntries(fixture);
  assert.equal(summary.recommendedTotalBytes, 12_992_680);
  assert.deepEqual(
    summary.recommendedFiles.map((entry) => entry.name),
    ["ort-wasm-simd-threaded.wasm", "ort.wasm.min.mjs"],
  );
  assert.equal(summary.excludedHeavyWasm.length, 2);
  assert.equal(
    summary.excludedHeavyWasm.every((entry) => entry.name.includes("jsep") || entry.name.includes("asyncify")),
    true,
  );
  assert.equal(
    summarizeWasmCandidateEntries([{ name: "ort-wasm-simd-threaded.wasm", bytes: 1 }]).recommendedTotalBytes,
    null,
  );
  const local = auditLocalSileroVadFootprint();
  assert.equal(local.ringBufferBudget.bytesPerSecond, 64_000);
  if (local.selected) {
    assert.ok(local.selected.summary.recommendedFiles.some((entry) => entry.name === "ort-wasm-simd-threaded.wasm"));
    assert.equal(local.selected.summary.recommendedTotalBytes, 12_992_680);
  }
});

test("formatReportText summarizes both check and probe reports without throwing", () => {
  const notMeasured = formatReportText(buildNotMeasuredProbeReport("windows_platform_required"));
  assert.ok(notMeasured.includes("mode=probe") && notMeasured.includes("status=not_measured"));
  assert.ok(notMeasured.includes("reason=windows_platform_required"));
  const probeLike = {
    schema: REPORT_SCHEMA,
    mode: MODE_PROBE,
    evidenceLevel: PROBE_EVIDENCE_LEVEL,
    status: STATUS_PASSED,
    verdict: "go",
    probe: {
      audio: {
        ok: true,
        context: { statesSeen: ["running"] },
        blocks: {
          phases: { visible: { blockCount: 1, maxRenderGapMs: 3, quantumRateRatio: 1, gapsOver50MsCount: 0 } },
        },
      },
      permission: {
        getUserMedia: [
          { label: "visible", phaseAtStart: "visible", outcome: "rejected", errorName: "NotAllowedError" },
        ],
      },
      cleanup: { killed: true, tempDirRemoved: true },
    },
  };
  const text = formatReportText(probeLike);
  assert.ok(text.includes("verdict=go") && text.includes("phase visible"));
  assert.ok(text.includes('audioContextStates=["running"]'));
});
