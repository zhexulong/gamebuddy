function assertCase(condition, message) {
  if (!condition) throw new Error(message);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function finishCheck(id, cases, detail = undefined) {
  const status = cases.length > 0 && cases.every((entry) => entry.ok === true) ? "passed" : "failed";
  const result = { id, status, cases };
  if (detail !== undefined) result.detail = detail;
  return result;
}

function caseSync(name, fn) {
  try {
    const detail = fn();
    return detail === undefined ? { name, ok: true } : { name, ok: true, detail };
  } catch (error) {
    return { name, ok: false, error: errorMessage(error) };
  }
}

async function caseAsync(name, fn) {
  try {
    const detail = await fn();
    return detail === undefined ? { name, ok: true } : { name, ok: true, detail };
  } catch (error) {
    return { name, ok: false, error: errorMessage(error) };
  }
}

function makeSyntheticBlocks({
  phase,
  startSeq,
  count,
  startMs,
  quanta = 8,
  intervalMs = (128 / 48_000) * 1000,
  gapAtBlock = -1,
  gapMs = 0,
  sampleRate = 48_000,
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
      firstFrame: index * quanta * 128,
      lastFrame: index * quanta * 128 + (quanta - 1) * 128,
      quanta,
      maxGapMs: index === gapAtBlock ? intervalMs + gapMs : intervalMs,
      maxGapAtMs: start,
      sumGapMs: (quanta - 1) * intervalMs + (index === gapAtBlock ? gapMs : 0),
      gapCount: quanta - 1,
      gapsOver50Ms: index === gapAtBlock && gapMs > 50 ? 1 : 0,
      sampleRate,
    });
    cursor = end + intervalMs;
  }
  return { blocks, nextSeq: seq, nextMs: cursor };
}

function healthyPhaseInputs({ hiddenGapMs = 0, hiddenCount = 350, interPhaseGapMs = 0 } = {}) {
  const intervalMs = (128 / 48_000) * 1000;
  const visible = makeSyntheticBlocks({ phase: "visible", startSeq: 0, count: 150, startMs: 1_000, intervalMs });
  const hidden = makeSyntheticBlocks({
    phase: "hidden",
    startSeq: visible.nextSeq,
    count: hiddenCount,
    startMs: visible.nextMs + interPhaseGapMs,
    intervalMs,
    gapAtBlock: hiddenGapMs > 0 ? 100 : -1,
    gapMs: hiddenGapMs,
  });
  const restored = makeSyntheticBlocks({
    phase: "restored",
    startSeq: hidden.nextSeq,
    count: 90,
    startMs: hidden.nextMs + interPhaseGapMs,
    intervalMs,
  });
  const blocks = [...visible.blocks, ...hidden.blocks, ...restored.blocks];
  const contextSamples = [
    { phase: "visible", perfNowMs: 1_000, state: "running", currentTime: 1.0, baseLatency: 0.01, outputLatency: 0.02 },
    { phase: "visible", perfNowMs: 5_000, state: "running", currentTime: 5.0, baseLatency: 0.01, outputLatency: 0.02 },
    { phase: "hidden", perfNowMs: 6_000, state: "running", currentTime: 6.0, baseLatency: 0.01, outputLatency: 0.02 },
    { phase: "hidden", perfNowMs: 15_000, state: "running", currentTime: 15.0, baseLatency: 0.01, outputLatency: 0.02 },
    {
      phase: "restored",
      perfNowMs: 15_500,
      state: "running",
      currentTime: 15.5,
      baseLatency: 0.01,
      outputLatency: 0.02,
    },
    {
      phase: "restored",
      perfNowMs: 18_000,
      state: "running",
      currentTime: 18.0,
      baseLatency: 0.01,
      outputLatency: 0.02,
    },
  ];
  const summary = {
    audioOk: true,
    phase: "restored",
    phases: { visibleMs: 4_500, hiddenMs: 9_000, restoredMs: 2_500 },
    errors: [],
    timers: {
      expectedMs: 20,
      perPhase: {
        visible: { ticks: 220, maxGapMs: 24, sumAbsDriftMs: 440, maxDriftMs: 4, minDriftMs: -4 },
        hidden: { ticks: 9, maxGapMs: 1_005, sumAbsDriftMs: 8_760, maxDriftMs: 985, minDriftMs: 980 },
        restored: { ticks: 122, maxGapMs: 25, sumAbsDriftMs: 300, maxDriftMs: 5, minDriftMs: -5 },
      },
    },
  };
  return { blocks, contextSamples, summary };
}

export async function runWebview2AudioProbeCheck(main, { repoRoot } = {}) {
  const root = repoRoot ?? main.REPO_ROOT;
  const checks = [];
  checks.push(await evaluateCliCheck(main));
  checks.push(await evaluateBootstrapCheck(main));
  checks.push(await evaluateServerPhaseCheck(main));
  checks.push(evaluateWorkletCheck(main));
  checks.push(evaluateTimerCheck(main));
  checks.push(await evaluateWindowControllerCheck(main));
  checks.push(evaluateSileroCheck(main, root));
  checks.push(evaluateCapabilitiesCheck(main, root));
  const status = checks.every((check) => check.status === "passed") ? "passed" : "failed";
  return {
    schema: main.REPORT_SCHEMA,
    mode: main.MODE_CHECK,
    evidenceLevel: main.CHECK_EVIDENCE_LEVEL,
    status,
    checks,
  };
}

async function evaluateCliCheck(main) {
  const cases = [];
  cases.push(
    caseSync("parse_cli_contract", () => {
      const parsed = main.parseCliArgs(["--mode", "check", "--json"]);
      assertCase(
        parsed.mode === "check" && parsed.json === true && parsed.outPath === null && parsed.binaryPath === null,
        "check args shape drift",
      );
      const probe = main.parseCliArgs([
        "--mode=probe",
        "--json",
        "--out",
        "C:\\tmp\\probe.json",
        "--binary",
        "C:\\tmp\\tauri.exe",
      ]);
      assertCase(
        probe.mode === "probe" && probe.outPath === "C:\\tmp\\probe.json" && probe.binaryPath === "C:\\tmp\\tauri.exe",
        "probe args shape drift",
      );
      assertCase(main.parseCliArgs(["--help"]).help === true, "help flag drift");
      return { mode: parsed.mode };
    }),
  );
  cases.push(
    caseSync("reject_bad_cli", () => {
      assertCase(main.parseCliArgs([]).error === "invalid_mode", "missing mode accepted");
      assertCase(
        main.parseCliArgs(["--mode", "check", "--bogus"]).error === "unknown_argument",
        "unknown arg accepted",
      );
      assertCase(main.parseCliArgs(["--mode", "probe", "--out"]).error === "missing_out_path", "missing out accepted");
      assertCase(
        main.parseCliArgs(["--mode", "check", "--binary"]).error === "missing_binary_path",
        "missing binary accepted",
      );
      assertCase(main.parseCliArgs(["--mode", "nope"]).error === "invalid_mode", "bad mode accepted");
    }),
  );
  cases.push(
    caseSync("resolve_binary_order", () => {
      const configured = main.resolveProbeBinary({
        repoRoot: "R",
        configuredPath: "C:\\custom\\tauri.exe",
        exists: (p) => p.endsWith("custom\\tauri.exe") || p.includes("debug"),
      });
      assertCase(configured.available && configured.source === "configured", "configured path not preferred");
      const release = main.resolveProbeBinary({
        repoRoot: "R",
        configuredPath: "C:\\missing\\tauri.exe",
        exists: (p) => p.includes("release") || p.includes("debug"),
      });
      assertCase(release.available && release.source === "release", "release not preferred over debug");
      const debug = main.resolveProbeBinary({ repoRoot: "R", exists: (p) => p.includes("debug") });
      assertCase(debug.available && debug.source === "debug", "debug fallback missing");
      const none = main.resolveProbeBinary({ repoRoot: "R", exists: () => false });
      assertCase(
        none.available === false && none.reasonCode === "webview2_probe_binary_unavailable",
        "missing binary reason drift",
      );
      assertCase(none.candidates.length === 2, "binary candidate population drift");
      const noneConfigured = main.resolveProbeBinary({
        repoRoot: "R",
        configuredPath: "C:\\missing\\tauri.exe",
        exists: () => false,
      });
      assertCase(
        noneConfigured.candidates.length === 3 && noneConfigured.candidates[0].present === false,
        "configured candidate population drift",
      );
      assertCase(main.exitCodeForReport({ status: "passed" }) === 0, "passed exit drfit");
      assertCase(main.exitCodeForReport({ status: "failed" }) === 1, "failed exit drift");
      assertCase(main.exitCodeForReport({ status: "not_measured" }) === 2, "not_measured exit drift");
      const notMeasured = main.buildNotMeasuredProbeReport("webview2_probe_binary_unavailable");
      assertCase(notMeasured.status === "not_measured" && notMeasured.mode === "probe", "not_measured report drift");
    }),
  );
  return finishCheck("cli_and_binary_resolution_contract", cases);
}

async function evaluateBootstrapCheck(main) {
  const cases = [];
  const token = "probe-bootstrap-token-0123456789";
  const session = "probe-session-value-0123456789";
  const port = 43_111;
  cases.push(
    caseSync("launch_url_shape", () => {
      const url = main.buildProbeLaunchUrl(port, token);
      const validated = main.validateLaunchUrlShape(url);
      assertCase(
        validated.ok === true && validated.port === port && validated.profile === "probe",
        "built launch URL violates Rust contract",
      );
      assertCase(validated.cleanUrl === `http://127.0.0.1:${port}/#profile=probe`, "clean URL drift");
      assertCase(
        main.redactLaunchUrl(url) === `http://127.0.0.1:${port}/#profile=probe&boot=<redacted>`,
        "boot token not redacted",
      );
      const rejected = [
        [`http://localhost:43111/#profile=probe&boot=${token}`, "non_loopback_host"],
        [`http://127.0.0.1:80/#profile=probe&boot=${token}`, "default_port_not_allowed"],
        [`http://127.0.0.1:43111/?x=1#profile=probe&boot=${token}`, "query_not_allowed"],
        [`http://127.0.0.1:43111/path#profile=probe&boot=${token}`, "path_not_allowed"],
        ["http://127.0.0.1:43111/#profile=probe&boot=short", "invalid_bot_token"],
        [`http://127.0.0.1:43111/#profile=bad%20profile&boot=${token}`, "invalid_profile"],
        [`https://127.0.0.1:43111/#profile=probe&boot=${token}`, "scheme_not_http"],
      ];
      for (const [candidate, expectedCode] of rejected) {
        assertCase(
          main.validateLaunchUrlShape(candidate).code === expectedCode,
          `expected ${expectedCode} for ${candidate}`,
        );
      }
      return { cleanUrl: validated.cleanUrl };
    }),
  );
  cases.push(
    caseSync("strict_session_cookie", () => {
      const parsed = main.parseStrictSessionCookie(
        `${main.SESSION_COOKIE_NAME}=${session}; HttpOnly; SameSite=Strict; Path=/`,
      );
      assertCase(parsed.ok === true && parsed.name === main.SESSION_COOKIE_NAME, "canonical cookie rejected");
      const rejected = [
        [`${main.SESSION_COOKIE_NAME}=${session}; SameSite=Strict; Path=/`, "missing_httponly"],
        [`${main.SESSION_COOKIE_NAME}=${session}; HttpOnly; Path=/`, "missing_samesite"],
        [`${main.SESSION_COOKIE_NAME}=${session}; HttpOnly; SameSite=Lax; Path=/`, "invalid_samesite"],
        [`other=${session}; HttpOnly; SameSite=Strict; Path=/`, "wrong_name"],
        [
          `${main.SESSION_COOKIE_NAME}=${session}; HttpOnly; SameSite=Strict; Path=/; Domain=127.0.0.1`,
          "attribute_not_allowed",
        ],
      ];
      for (const [header, expectedCode] of rejected) {
        assertCase(main.parseStrictSessionCookie(header).code === expectedCode, `cookie policy drift: ${expectedCode}`);
      }
    }),
  );
  cases.push(
    caseSync("page_and_worklet_templates", () => {
      const html = main.buildProbePageHtml();
      assertCase(html.includes('<script src="/probe-page.js"></script>'), "page script tag drift");
      const script = main.buildProbePageScript();
      assertCase(
        script.includes("AudioWorkletNode") && script.includes('addModule("/probe-worklet.js")'),
        "AudioWorkletNode contract missing",
      );
      assertCase(script.includes("getUserMedia") && script.includes("performance.now()"), "telemetry contract missing");
      const worklet = main.buildWorkletSource();
      assertCase(
        worklet.includes('registerProcessor("probe-processor"') &&
          worklet.includes("currentFrame") &&
          worklet.includes("performance.now()"),
        "worklet contract missing",
      );
      return { csp: main.PROBE_CSP };
    }),
  );
  cases.push(
    await caseAsync("live_loopback_routes", async () => {
      const server = await main.startProbeServer({
        windowController: null,
        hiddenDurationMs: 60,
        bootstrapToken: token,
        sessionValue: session,
      });
      try {
        const good = await fetch(`${server.origin}${main.PROBE_BOOTSTRAP_PATH}`, {
          method: "POST",
          headers: { Origin: server.origin, "Content-Type": "application/json" },
          body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
        });
        assertCase(good.status === 200, `bootstrap status ${good.status}`);
        assertCase(
          main.parseStrictSessionCookie(good.headers.get("set-cookie")).ok === true,
          "bootstrap cookie rejected",
        );
        const goodBody = await good.json();
        assertCase(goodBody.apiVersion === 1 && goodBody.status === "ok", "bootstrap body drift");
        const badToken = await fetch(`${server.origin}${main.PROBE_BOOTSTRAP_PATH}`, {
          method: "POST",
          headers: { Origin: server.origin, "Content-Type": "application/json" },
          body: JSON.stringify({ apiVersion: 1, bootstrapToken: "wrong-token-0123456789012345" }),
        });
        assertCase(
          badToken.status === 403 && (await badToken.json()).cause === "bootstrap_token_mismatch",
          "bad token not rejected",
        );
        const badOrigin = await fetch(`${server.origin}${main.PROBE_BOOTSTRAP_PATH}`, {
          method: "POST",
          headers: { Origin: "http://127.0.0.1:43112", "Content-Type": "application/json" },
          body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
        });
        assertCase(
          badOrigin.status === 403 && (await badOrigin.json()).cause === "origin_mismatch",
          "bad origin not rejected",
        );
        const page = await fetch(`${server.origin}/`);
        assertCase(
          page.status === 200 && page.headers.get("content-security-policy") === main.PROBE_CSP,
          "CSP header drift",
        );
        const html = await page.text();
        assertCase(html.includes("/probe-page.js") && !html.includes(token), "page html drift or boot token leak");
        const pageScript = await fetch(`${server.origin}/probe-page.js`);
        assertCase(
          pageScript.status === 200 && (await pageScript.text()).includes("getUserMedia"),
          "page script route drift",
        );
        const worklet = await fetch(`${server.origin}/probe-worklet.js`);
        assertCase(
          worklet.status === 200 && (await worklet.text()).includes("registerProcessor"),
          "worklet route drift",
        );
        assertCase(
          server.state.bootstrapAccepted === 1 && server.state.bootstrapRejected === 2,
          "bootstrap counter drift",
        );
        return { port: server.port };
      } finally {
        await server.close();
      }
    }),
  );
  return finishCheck("launch_url_and_bootstrap_contract", cases);
}

async function evaluateServerPhaseCheck(main) {
  const cases = [];
  const calls = { hide: 0, show: 0, shownHwnd: null };
  const controller = {
    async hide() {
      calls.hide += 1;
      return { ok: true, hwnd: 4242, visibleBefore: true, visibleAfter: false };
    },
    async show(hwnd) {
      calls.show += 1;
      calls.shownHwnd = hwnd;
      return { ok: true, hwnd, visibleBefore: false, visibleAfter: true };
    },
  };
  const server = await main.startProbeServer({ windowController: controller, hiddenDurationMs: 60 });
  try {
    cases.push(
      await caseAsync("hide_then_auto_restore", async () => {
        const hide = await fetch(`${server.origin}/api/probe/hide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phase: "visible" }),
        });
        assertCase(hide.status === 200, `hide status ${hide.status}`);
        const hideBody = await hide.json();
        assertCase(
          hideBody.ok === true &&
            hideBody.hwnd === 4242 &&
            hideBody.visibleAfter === false &&
            typeof hideBody.hiddenAtNodeMs === "number",
          "hide response drift",
        );
        const conflict = await fetch(`${server.origin}/api/probe/hide`, { method: "POST", body: "{}" });
        assertCase(conflict.status === 409, "duplicate hide not rejected");
        await new Promise((resolve) => setTimeout(resolve, 160));
        assertCase(
          calls.hide === 1 && calls.show === 1 && calls.shownHwnd === 4242,
          "auto restore not called exactly once",
        );
        assertCase(
          server.state.phase === "restored" &&
            server.state.restoreOk === true &&
            typeof server.state.restoredAtNodeMs === "number",
          "restore state drift",
        );
        return { hideCount: calls.hide, showCount: calls.show };
      }),
    );
    cases.push(
      await caseAsync("telemetry_event_summary_pipeline", async () => {
        const block = makeSyntheticBlocks({ phase: "hidden", startSeq: 0, count: 1, startMs: 1_000 }).blocks[0];
        const telemetry = await fetch(`${server.origin}/api/probe/telemetry`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phase: "hidden",
            blocks: [block],
            context: { phase: "hidden", perfNowMs: 1_000, state: "running", currentTime: 1.0 },
          }),
        });
        assertCase(telemetry.status === 200, "telemetry status drift");
        const telemetryBody = await telemetry.json();
        assertCase(
          telemetryBody.serverPhase === "restored" && telemetryBody.blocksStored === 1,
          "telemetry restore signal drift",
        );
        const event = await fetch(`${server.origin}/api/probe/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "phase_change",
            phase: "hidden",
            from: "visible",
            to: "hidden",
            perfNowMs: 1_000,
          }),
        });
        assertCase(event.status === 200 && server.state.events.length === 1, "event route drift");
        const summaryPromise = fetch(`${server.origin}/api/probe/summary`, {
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
        assertCase(summary.phase === "restored" && (await summaryPromise).status === 200, "summary promise drift");
        return { blocks: server.state.blocks.length, contextSamples: server.state.contextSamples.length };
      }),
    );
  } finally {
    await server.close();
  }
  const failing = await main.startProbeServer({
    windowController: {
      async hide() {
        return { ok: false, reason: "main_window_handle_missing", hwnd: 0 };
      },
    },
    hiddenDurationMs: 60,
  });
  try {
    cases.push(
      await caseAsync("hide_failure_is_observable", async () => {
        const response = await fetch(`${failing.origin}/api/probe/hide`, { method: "POST", body: "{}" });
        assertCase(response.status === 500, "hide failure status drift");
        const body = await response.json();
        assertCase(body.ok === false && body.reason === "main_window_handle_missing", "hide failure reason drift");
        assertCase(
          failing.state.phase === "visible" && failing.state.hideError === "main_window_handle_missing",
          "hide failure state drift",
        );
      }),
    );
  } finally {
    await failing.close();
  }
  return finishCheck("probe_server_phase_contract", cases);
}

function evaluateWorkletCheck(main) {
  const cases = [];
  const healthy = healthyPhaseInputs();
  const healthyAggregate = main.aggregateWorkletBlocks(healthy.blocks);
  const healthyContext = main.summarizeContextSamples(healthy.contextSamples);
  cases.push(
    caseSync("aggregate_healthy_cadence", () => {
      const hidden = healthyAggregate.phases.hidden;
      const visible = healthyAggregate.phases.visible;
      const restored = healthyAggregate.phases.restored;
      assertCase(
        healthyAggregate.blockCount === 590 && healthyAggregate.missingSeqCount === 0,
        "block population drift",
      );
      assertCase(
        hidden.blockCount === 350 && visible.blockCount === 150 && restored.blockCount === 90,
        "phase block counts drift",
      );
      assertCase(
        hidden.maxRenderGapMs !== null && hidden.maxRenderGapMs <= 3,
        `healthy hidden gap ${hidden.maxRenderGapMs}`,
      );
      assertCase(
        hidden.quantumRateRatio !== null && hidden.quantumRateRatio > 0.99 && hidden.quantumRateRatio < 1.01,
        `healthy rate ratio ${hidden.quantumRateRatio}`,
      );
      assertCase(
        hidden.meanIntervalMs !== null && hidden.meanIntervalMs >= 2.6 && hidden.meanIntervalMs <= 2.8,
        `mean interval ${hidden.meanIntervalMs}`,
      );
      const decision = main.classifyWebview2Probe({
        blockAggregate: healthyAggregate,
        contextSummary: healthyContext,
        summary: healthy.summary,
      });
      assertCase(
        decision.verdict === "go" && decision.fatalReasons.length === 0 && decision.noGoReasons.length === 0,
        `healthy verdict ${decision.verdict}`,
      );
      return { maxGapMs: hidden.maxRenderGapMs, rate: hidden.quantumRateRatio };
    }),
  );
  cases.push(
    caseSync("detect_hidden_render_gap_and_rate_drop", () => {
      const gapped = healthyPhaseInputs({ hiddenGapMs: 1_200 });
      const aggregate = main.aggregateWorkletBlocks(gapped.blocks);
      const context = main.summarizeContextSamples(gapped.contextSamples);
      const hidden = aggregate.phases.hidden;
      assertCase(
        hidden.maxRenderGapMs !== null && hidden.maxRenderGapMs >= 1_200,
        `gap not detected: ${hidden.maxRenderGapMs}`,
      );
      assertCase(
        hidden.quantumRateRatio !== null && hidden.quantumRateRatio < 0.9,
        `rate drop not detected: ${hidden.quantumRateRatio}`,
      );
      assertCase(hidden.gapsOver50MsCount >= 1, "gapsOver50Ms not counted");
      const decision = main.classifyWebview2Probe({
        blockAggregate: aggregate,
        contextSummary: context,
        summary: gapped.summary,
      });
      assertCase(decision.verdict === "no_go", `gapped verdict ${decision.verdict}`);
      const codes = decision.noGoReasons.map((entry) => entry.code);
      assertCase(
        codes.includes("hidden_render_gap_exceeds_ceiling") && codes.includes("hidden_quantum_rate_below_floor"),
        `missing reason codes: ${codes}`,
      );
      return { maxGapMs: hidden.maxRenderGapMs, rate: hidden.quantumRateRatio };
    }),
  );
  cases.push(
    caseSync("detect_audio_clock_stall_and_context_not_running", () => {
      const stalledContext = main.summarizeContextSamples(
        healthy.contextSamples.map((sample) =>
          sample.phase === "hidden" && sample.perfNowMs === 15_000 ? { ...sample, currentTime: 6.2 } : sample,
        ),
      );
      const stalled = main.classifyWebview2Probe({
        blockAggregate: healthyAggregate,
        contextSummary: stalledContext,
        summary: healthy.summary,
      });
      assertCase(
        stalled.verdict === "no_go" && stalled.noGoReasons.some((entry) => entry.code === "hidden_audio_clock_stalled"),
        "stalled clock not no_go",
      );
      const suspendedContext = main.summarizeContextSamples(
        healthy.contextSamples.map((sample, index) =>
          index === 3 ? { ...sample, state: "suspended", currentTime: 6.0 } : sample,
        ),
      );
      const suspended = main.classifyWebview2Probe({
        blockAggregate: healthyAggregate,
        contextSummary: suspendedContext,
        summary: healthy.summary,
      });
      assertCase(suspended.verdict === "no_go", "suspended context not no_go");
      const codes = suspended.noGoReasons.map((entry) => entry.code);
      assertCase(
        codes.includes("hidden_audio_context_not_running") && codes.includes("hidden_audio_clock_stalled"),
        `suspended codes ${codes}`,
      );
    }),
  );
  cases.push(
    caseSync("detect_zero_hidden_quanta_suspension", () => {
      const intervalMs = (128 / 48_000) * 1000;
      const visible = makeSyntheticBlocks({ phase: "visible", startSeq: 0, count: 150, startMs: 1_000, intervalMs });
      const restored = makeSyntheticBlocks({
        phase: "restored",
        startSeq: visible.nextSeq,
        count: 90,
        startMs: visible.nextMs + 9_000,
        intervalMs,
      });
      const blocks = [...visible.blocks, ...restored.blocks];
      const aggregate = main.aggregateWorkletBlocks(blocks);
      assertCase(aggregate.phases.hidden.blockCount === 0, "hidden blocks unexpectedly present");
      assertCase(
        aggregate.maxInterPhaseGapMs !== null && aggregate.maxInterPhaseGapMs >= 9_000,
        `interphase gap ${aggregate.maxInterPhaseGapMs}`,
      );
      const context = main.summarizeContextSamples([
        { phase: "visible", perfNowMs: 1_000, state: "running", currentTime: 1.0 },
        { phase: "hidden", perfNowMs: 2_000, state: "running", currentTime: 2.0 },
        { phase: "hidden", perfNowMs: 8_000, state: "running", currentTime: 2.0 },
        { phase: "restored", perfNowMs: 9_000, state: "running", currentTime: 2.0 },
        { phase: "restored", perfNowMs: 11_000, state: "running", currentTime: 4.0 },
      ]);
      const decision = main.classifyWebview2Probe({
        blockAggregate: aggregate,
        contextSummary: context,
        summary: healthy.summary,
      });
      assertCase(decision.verdict === "no_go", `zero hidden quanta verdict ${decision.verdict}`);
      const codes = decision.noGoReasons.map((entry) => entry.code);
      assertCase(
        codes.includes("hidden_audio_suspended_no_hidden_quanta") && codes.includes("hidden_audio_clock_stalled"),
        `zero hidden codes ${codes}`,
      );
    }),
  );
  cases.push(
    caseSync("threshold_boundaries_and_inconclusive", () => {
      const makeAggregate = ({ hiddenGapMs = 250, hiddenRate = 0.9 } = {}) => ({
        phases: {
          visible: { blockCount: 10, maxRenderGapMs: 2 },
          hidden: { blockCount: 10, maxRenderGapMs: hiddenGapMs, quantumRateRatio: hiddenRate },
          restored: { blockCount: 10, maxRenderGapMs: 2 },
        },
        maxInterPhaseGapMs: 2,
      });
      const summary = { audioOk: true, phase: "restored", phases: { hiddenMs: 9_000 }, errors: [] };
      const makeContext = ({ progressRatio = 0.85, statesSeen = ["running"] } = {}) => ({
        phases: { hidden: { sampleCount: 2, progressRatio, statesSeen } },
      });
      const exact = main.classifyWebview2Probe({
        blockAggregate: makeAggregate(),
        contextSummary: makeContext(),
        summary,
      });
      assertCase(exact.verdict === "go", `exact threshold should pass: ${exact.verdict}`);
      const overGap = main.classifyWebview2Probe({
        blockAggregate: makeAggregate({ hiddenGapMs: 250.1 }),
        contextSummary: makeContext(),
        summary,
      });
      assertCase(
        overGap.verdict === "no_go" && overGap.noGoReasons[0].code === "hidden_render_gap_exceeds_ceiling",
        "gap ceiling boundary drift",
      );
      const underRate = main.classifyWebview2Probe({
        blockAggregate: makeAggregate({ hiddenRate: 0.899 }),
        contextSummary: makeContext(),
        summary,
      });
      assertCase(
        underRate.verdict === "no_go" && underRate.noGoReasons[0].code === "hidden_quantum_rate_below_floor",
        "rate floor boundary drift",
      );
      const underClock = main.classifyWebview2Probe({
        blockAggregate: makeAggregate(),
        contextSummary: makeContext({ progressRatio: 0.849 }),
        summary,
      });
      assertCase(
        underClock.verdict === "no_go" && underClock.noGoReasons[0].code === "hidden_audio_clock_stalled",
        "clock floor boundary drift",
      );
      const notHidden = main.classifyWebview2Probe({
        blockAggregate: makeAggregate(),
        contextSummary: makeContext(),
        summary: { audioOk: true, phase: "visible", phases: { hiddenMs: null }, errors: [] },
      });
      assertCase(
        notHidden.verdict === "inconclusive" && notHidden.fatalReasons.includes("hidden_phase_not_observed"),
        "hidden not observed not inconclusive",
      );
      const missingAudio = main.classifyWebview2Probe({
        blockAggregate: makeAggregate(),
        contextSummary: makeContext(),
        summary: {
          audioOk: false,
          phase: "restored",
          phases: { hiddenMs: 9_000 },
          errors: ["audio_worklet_unavailable"],
        },
      });
      assertCase(
        missingAudio.verdict === "inconclusive" && missingAudio.fatalReasons.includes("audio_setup_failed"),
        "audio failure not inconclusive",
      );
    }),
  );
  return finishCheck("worklet_aggregation_and_verdict_contract", cases);
}

function evaluateTimerCheck(main) {
  const cases = [];
  const timers = {
    expectedMs: 20,
    perPhase: {
      visible: { ticks: 200, maxGapMs: 21, sumAbsDriftMs: 200, maxDriftMs: 2, minDriftMs: -2 },
      hidden: { ticks: 9, maxGapMs: 1_005, sumAbsDriftMs: 8_800, maxDriftMs: 985, minDriftMs: 980 },
      restored: { ticks: 120, maxGapMs: 23, sumAbsDriftMs: 360, maxDriftMs: 3, minDriftMs: -2 },
    },
  };
  const summary = main.summarizeTimers(timers, { visibleMs: 4_000, hiddenMs: 9_000, restoredMs: 2_400 });
  cases.push(
    caseSync("timer_throttle_visible_vs_hidden", () => {
      assertCase(
        summary.perPhase.visible.coverageRatio === 1,
        `visible coverage ${summary.perPhase.visible.coverageRatio}`,
      );
      assertCase(
        summary.perPhase.visible.throttled === false && summary.perPhase.visible.meanAbsDriftMs === 1,
        "visible timer falsely throttled",
      );
      assertCase(
        summary.perPhase.hidden.coverageRatio === 0.02,
        `hidden coverage ${summary.perPhase.hidden.coverageRatio}`,
      );
      assertCase(
        summary.perPhase.hidden.throttled === true && summary.hiddenTimerThrottled === true,
        "hidden timer throttle not detected",
      );
      assertCase(
        summary.perPhase.hidden.maxGapMs === 1_005 && summary.perPhase.hidden.meanAbsDriftMs === 977.778,
        `hidden drift ${summary.perPhase.hidden.meanAbsDriftMs}`,
      );
      assertCase(
        summary.perPhase.restored.throttled === false && summary.perPhase.restored.coverageRatio === 1,
        "restored timer falsely throttled",
      );
      return {
        hiddenCoverageRatio: summary.perPhase.hidden.coverageRatio,
        hiddenMeanAbsDriftMs: summary.perPhase.hidden.meanAbsDriftMs,
      };
    }),
  );
  cases.push(
    caseSync("timer_missing_and_zero_cases", () => {
      const zero = main.summarizeTimers(
        { expectedMs: 20, perPhase: { hidden: { ticks: 0, maxGapMs: null, sumAbsDriftMs: 0 } } },
        { hiddenMs: 9_000 },
      );
      assertCase(
        zero.perPhase.hidden.ticks === 0 &&
          zero.perPhase.hidden.coverageRatio === 0 &&
          zero.perPhase.hidden.throttled === true,
        "zero ticks hidden not throttled",
      );
      const missing = main.summarizeTimers(null, null);
      assertCase(
        missing.perPhase.visible.ticks === 0 &&
          missing.perPhase.visible.coverageRatio === null &&
          missing.perPhase.visible.throttled === false,
        "missing timer shape drift",
      );
    }),
  );
  return finishCheck("timer_drift_aggregation_contract", cases);
}

async function evaluateWindowControllerCheck(main) {
  const cases = [];
  cases.push(
    caseSync("window_script_and_parser", () => {
      const script = main.buildWindowProbeScript();
      assertCase(script.includes("EnumWindows") && script.includes("FindVisibleWindow"), "window discovery missing");
      assertCase(
        script.includes("ShowWindow(new IntPtr(h), 0)") && script.includes("ShowWindow(new IntPtr(h), 5)"),
        "SW_HIDE/SW_SHOW drift",
      );
      assertCase(
        script.includes("PostMessageW") && script.includes("CloseWindow") && script.includes("0x0010"),
        "WM_CLOSE hide-to-tray path missing",
      );
      assertCase(
        !/taskkill|Stop-Process|Get-Process/u.test(script),
        "window script must not kill or image-filter processes",
      );
      const hide = main.parseWindowProbeOutput(
        '{"ok":true,"action":"hide","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":false}\r\n',
      );
      assertCase(
        hide.ok === true &&
          hide.hwnd === 77 &&
          hide.visibleBefore === true &&
          hide.visibleAfter === false &&
          hide.aliveBefore === true,
        "hide parse drift",
      );
      const show = main.parseWindowProbeOutput(
        'noise\n{"ok":true,"action":"show","hwnd":77,"aliveBefore":true,"visibleBefore":false,"visibleAfter":true}\n',
      );
      assertCase(show.ok === true && show.visibleAfter === true, "show parse drift");
      let threw = false;
      try {
        main.parseWindowProbeOutput("not-json");
      } catch {
        threw = true;
      }
      assertCase(threw === true, "garbage output accepted");
    }),
  );
  cases.push(
    caseSync("taskkill_exact_pid_only", () => {
      assertCase(
        JSON.stringify(main.buildTaskkillArgs(1234)) === JSON.stringify(["/PID", "1234", "/T", "/F"]),
        "taskkill args drift",
      );
      for (const invalid of [0, -1, 1.5, "1234"]) {
        let threw = false;
        try {
          main.buildTaskkillArgs(invalid);
        } catch {
          threw = true;
        }
        assertCase(threw === true, `invalid pid ${invalid} accepted`);
      }
    }),
  );
  const calls = [];
  const spawnCalls = [];
  const fakeExec = async (command, args) => {
    const action = args[args.length - 2];
    calls.push({ command, args });
    if (action === "find") return { stdout: '{"ok":true,"action":"find","hwnd":77,"visible":true}\n', stderr: "" };
    if (action === "close")
      return {
        stdout: '{"ok":true,"action":"close","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":false}\n',
        stderr: "",
      };
    if (action === "hide")
      return {
        stdout: '{"ok":true,"action":"hide","hwnd":77,"aliveBefore":true,"visibleBefore":true,"visibleAfter":false}\n',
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
    return { stdout: '{"ok":false,"action":"other"}\n', stderr: "" };
  };
  const fakeSpawn = (command, args, options) => {
    spawnCalls.push({ command, args, options });
    return {
      pid: 999,
      kill() {},
      once(name, fn) {
        if (name === "exit") setImmediate(() => fn(0, null));
      },
      on() {},
    };
  };
  cases.push(
    await caseAsync("controller_wm_close_and_restore_sequence", async () => {
      const controller = main.createWindowController({
        pid: 4321,
        scriptPath: "C:\\tmp\\win-probe.ps1",
        execFileImpl: fakeExec,
      });
      const found = await controller.findVisibleWindow();
      assertCase(found === 77, "find returned wrong hwnd");
      const hidden = await controller.hide();
      assertCase(
        hidden.ok === true && hidden.visibleBefore === true && hidden.visibleAfter === false && hidden.hwnd === 77,
        "hide result drift",
      );
      const shown = await controller.show(77);
      assertCase(shown.ok === true && shown.visibleAfter === true && shown.hwnd === 77, "show result drift");
      assertCase(
        calls.every((entry) => entry.command === "powershell.exe"),
        "non-powershell command used",
      );
      assertCase(
        calls.some(
          (entry) => entry.args.includes("C:\\tmp\\win-probe.ps1") && entry.args[entry.args.length - 2] === "close",
        ),
        "WM_CLOSE invocation missing",
      );
      const restoring = main.createWindowController({
        pid: 4321,
        scriptPath: "C:\\tmp\\win-probe.ps1",
        execFileImpl: fakeExec,
        spawnImpl: fakeSpawn,
        restoreLaunch: {
          command: "C:\\tauri.exe",
          args: ["--launch-url", "http://127.0.0.1:43111/#profile=probe&boot=hidden"],
          cwd: ".",
          env: {},
        },
      });
      const restored = await restoring.show(77);
      assertCase(restored.ok === true && restored.restoreLaunch?.exited === true, "secondary-instance restore drift");
      assertCase(spawnCalls.length === 1 && spawnCalls[0].args.includes("--launch-url"), "restore launch not spawned");
      let invalid = false;
      try {
        main.createWindowController({ pid: 0, scriptPath: "x" });
      } catch {
        invalid = true;
      }
      assertCase(invalid === true, "invalid pid accepted");
    }),
  );
  return finishCheck("window_controller_contract", cases);
}

function evaluateSileroCheck(main, root) {
  const cases = [];
  cases.push(
    caseSync("ring_buffer_budget_math", () => {
      const budget = main.computeRingBufferBudget();
      assertCase(budget.bytesPerSecond === 64_000, `bytesPerSecond ${budget.bytesPerSecond}`);
      const expected = new Map([
        [2, 128_000],
        [5, 320_000],
        [8, 512_000],
        [10, 640_000],
      ]);
      for (const entry of budget.windows) {
        assertCase(entry.bytes === expected.get(entry.seconds), `window ${entry.seconds}s bytes ${entry.bytes}`);
      }
      assertCase(budget.windows.find((entry) => entry.seconds === 2).kib === 125, "2s kib drift");
      assertCase(budget.stateElements === 256 && budget.stateBytes === 1_024, `state bytes ${budget.stateBytes}`);
      assertCase(budget.renderQuantumBytes === 512 && budget.window512Bytes === 2_048, "worklet buffer bytes drift");
      return { twoSecondsBytes: 128_000, tenSecondsBytes: 640_000, stateBytes: budget.stateBytes };
    }),
  );
  cases.push(
    caseSync("wasm_candidate_selection", () => {
      const fixture = [
        { name: "ort-wasm-simd-threaded.wasm", bytes: 12_942_611 },
        { name: "ort-wasm-simd-threaded.jsep.wasm", bytes: 26_101_073 },
        { name: "ort-wasm-simd-threaded.asyncify.wasm", bytes: 23_567_050 },
        { name: "ort-wasm-simd-threaded.jspi.wasm", bytes: 14_555_814 },
        { name: "ort.wasm.min.mjs", bytes: 50_069 },
        { name: "ort.min.mjs", bytes: 360_011 },
        { name: "ort-wasm-simd-threaded.mjs", bytes: 24_180 },
      ];
      const summary = main.summarizeWasmCandidateEntries(fixture);
      assertCase(summary.recommendedFiles.length === 2, "recommended files incomplete");
      assertCase(summary.recommendedTotalBytes === 12_992_680, `recommended total ${summary.recommendedTotalBytes}`);
      assertCase(summary.excludedHeavyWasm.length === 2, "heavy wasm exclusion drift");
      const partial = main.summarizeWasmCandidateEntries([{ name: "ort-wasm-simd-threaded.wasm", bytes: 1 }]);
      assertCase(partial.recommendedTotalBytes === null, "partial candidate set must not claim total");
      const local = main.auditLocalSileroVadFootprint(root);
      assertCase(local.ringBufferBudget.windows.length === 4, "local audit budget missing");
      if (local.selected !== null) {
        const names = local.selected.summary.recommendedFiles.map((entry) => entry.name);
        assertCase(names.includes("ort-wasm-simd-threaded.wasm"), "local audit missing simd wasm");
      }
      return { localAvailable: local.available, selectedPackage: local.selected?.packageDir ?? null };
    }),
  );
  return finishCheck("silero_vad_budget_contract", cases);
}

function evaluateCapabilitiesCheck(main, root) {
  const cases = [];
  cases.push(
    caseSync("capabilities_default_permissions_empty", () => {
      const audit = main.readCapabilitiesAudit(root);
      assertCase(audit.readable === true, `capabilities unreadable: ${audit.error}`);
      assertCase(
        audit.permissionsEmpty === true && Array.isArray(audit.permissions) && audit.permissions.length === 0,
        "capabilities permissions must stay []",
      );
      assertCase(Array.isArray(audit.windows) && audit.windows.includes("main"), "capability window drift");
      assertCase(audit.remoteUrlsDeclared === false, "remote URLs unexpectedly declared");
      return { permissions: audit.permissions, windows: audit.windows };
    }),
  );
  cases.push(
    caseSync("capabilities_unreadable_is_reported", () => {
      const audit = main.readCapabilitiesAudit("Z:\\definitely\\missing\\repo");
      assertCase(audit.readable === false && audit.permissionsEmpty === false, "unreadable capabilities not reported");
    }),
  );
  return finishCheck("capabilities_zero_ipc_contract", cases);
}
