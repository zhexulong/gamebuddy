import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { loadPresetSpec } from "./companion-voice-rubric.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE_PATH = join(REPO_ROOT, "tools", "fixtures", "companion-partner-trace-windows.json");
const EXPECTED_SCHEMA = "gamebuddy-partner-trace-windows/v1";
const USAGE = `Usage: node tools/eval/companion-partner-trace-ab.mjs [options]
  --preset-a <spec>             Arm A preset path or git:<rev>:<path>
  --preset-b <spec>             Arm B preset path or git:<rev>:<path>
  --fixture <path>              Partner trace windows fixture JSON
  --samples <n> (default 2)     Number of paired samples per arm
  --order canonical|alternate   Arm execution order (default canonical)
  --dry-run                     Resolve fixture+arms, verify SHAs, print plan, no LLM
  --help`;

function resolveCompressorFactory(factory) {
  if (typeof factory === "function") return factory;
  if (factory && typeof factory.createObservationCompressor === "function") return factory.createObservationCompressor;
  return null;
}

export function loadTraceFixture(path) {
  const raw = readFileSync(resolve(REPO_ROOT, path), "utf8");
  const fixture = JSON.parse(raw);
  if (fixture.schema !== EXPECTED_SCHEMA) throw new Error(`trace_fixture_schema_invalid:${fixture.schema}`);
  if (!Array.isArray(fixture.windows)) throw new Error("trace_fixture_windows_missing");
  return { fixture, sha256: createHash("sha256").update(raw).digest("hex") };
}

export async function renderWindowDigest(window, compressorFactory) {
  const createCompressor =
    resolveCompressorFactory(compressorFactory) ??
    (await loadHostTestModule("observation-compressor.js")).createObservationCompressor;
  const compressor = createCompressor();
  let nowMs = 0;
  for (const snapshot of window.snapshots) {
    nowMs = snapshot.atMs;
    compressor.observeSnapshot(snapshot, nowMs);
  }
  const pendingEdges = compressor.pendingEdges(nowMs);
  const digest = compressor.formatDigest(nowMs);
  return { digest, pendingEdgeCount: pendingEdges.length, pendingEdges, utf8Bytes: Buffer.byteLength(digest, "utf8") };
}

export function buildPartnerTracePrompt(window, digest) {
  return `${window.sceneHeader}\n同伴动态(相对坐标 dx=对方x-你x,+x东,+y南): ${digest}`;
}

function parseArgs(argv) {
  const opts = {
    samples: 2,
    order: "canonical",
    fixture: DEFAULT_FIXTURE_PATH,
    presetA: null,
    presetB: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing_value:${arg}`);
      return value;
    };
    if (arg === "--samples") opts.samples = Math.max(1, Number(next()));
    else if (arg === "--order") opts.order = next();
    else if (arg === "--fixture") opts.fixture = next();
    else if (arg === "--preset-a") opts.presetA = next();
    else if (arg === "--preset-b") opts.presetB = next();
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  if (!["canonical", "alternate"].includes(opts.order)) throw new Error(`invalid_order:${opts.order}`);
  if (!Number.isFinite(opts.samples)) throw new Error("invalid_samples");
  return opts;
}

function armOrderFor(order, sample) {
  return order === "alternate" && sample % 2 === 0 ? ["B", "A"] : ["A", "B"];
}

function assertSha256(label, sha) {
  if (typeof sha !== "string" || !/^[a-f0-9]{64}$/u.test(sha)) throw new Error(`sha256_invalid:${label}`);
}

function windowPlanEntry(window, rendered) {
  return {
    id: window.id,
    source: window.source,
    salience: window.salience,
    snapshotCount: window.snapshots.length,
    ...(window.sourceRunId ? { sourceRunId: window.sourceRunId } : {}),
    digest: rendered ? rendered.digest : null,
    utf8Bytes: rendered ? rendered.utf8Bytes : null,
    pendingEdgeCount: rendered ? rendered.pendingEdgeCount : null,
    pendingEdges: rendered ? rendered.pendingEdges : null,
    prompt: rendered ? buildPartnerTracePrompt(window, rendered.digest) : null,
  };
}

function inspectAssistantTurn(messages) {
  const last = messages[messages.length - 1];
  const content = Array.isArray(last?.content) ? last.content : [];
  let text = "";
  for (const part of content) {
    if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") text += part.text;
  }
  const trimmed = text.trim();
  const textChars = [...trimmed].length;
  return { text: trimmed, textChars, spoke: textChars > 0, silent: textChars === 0 };
}

function spokeRate(records) {
  return records.length === 0 ? 0 : records.filter((r) => r.spoke).length / records.length;
}

function summarizeArm(records) {
  return {
    total: records.length,
    spoke: records.filter((r) => r.spoke).length,
    silent: records.filter((r) => r.silent).length,
    spokeRate: spokeRate(records),
    followSpokeRate: spokeRate(records.filter((r) => r.salience === "follow")),
    edgeSpokeRate: spokeRate(records.filter((r) => r.salience === "edge")),
    routineSpokeRate: spokeRate(records.filter((r) => r.salience === "routine")),
  };
}

function buildSideBySide(recordsA, recordsB) {
  const byKey = new Map(recordsB.map((r) => [`${r.sample}:${r.id}`, r]));
  const pairs = [];
  for (const a of recordsA) {
    const b = byKey.get(`${a.sample}:${a.id}`);
    if (!b) continue;
    pairs.push({
      sample: a.sample,
      id: a.id,
      salience: a.salience,
      aText: a.text,
      bText: b.text,
      aSpoke: a.spoke,
      bSpoke: b.spoke,
    });
  }
  return pairs;
}

async function runWindowTurn(deps, sampleIdx, armName, arm, window, rendered) {
  const root = await mkdtemp(join(tmpdir(), `gb-partner-trace-${window.id}-s${sampleIdx}-${armName}-`));
  try {
    const identity = {
      continuityId: `partner_trace_${window.id}_${sampleIdx}_${armName}`,
      playerId: "partner_trace_player",
      saveId: "partner_trace_save",
      worldId: "partner_trace_world",
      companionId: "partner_trace_amber",
    };
    await deps.seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);
    const paths = deps.resolveRuntimePaths(identity, root);
    await mkdir(paths.runtimeCwd, { recursive: true });
    await writeFile(join(paths.runtimeCwd, "preset.json"), arm.raw);
    const runtime = await deps.createCompanionRuntime(
      identity,
      root,
      undefined,
      { ...deps.DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: deps.thinkingLevel },
      undefined,
      undefined,
      false,
      undefined,
      `partner_trace_${window.id}_s${sampleIdx}_${armName}`,
      undefined,
      "game",
    );
    const messages = [];
    let error = null;
    const off = runtime.session.subscribe((event) => {
      if (event.type === "message_end" && event.message?.role === "assistant") messages.push(event.message);
    });
    try {
      await runtime.session.prompt(buildPartnerTracePrompt(window, rendered.digest));
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      off();
      runtime.session.dispose();
    }
    const obs = inspectAssistantTurn(messages);
    return {
      sample: sampleIdx,
      arm: armName,
      id: window.id,
      source: window.source,
      salience: window.salience,
      digest: rendered.digest,
      utf8Bytes: rendered.utf8Bytes,
      pendingEdgeCount: rendered.pendingEdgeCount,
      text: obs.text,
      textChars: obs.textChars,
      spoke: error === null && obs.spoke,
      silent: error === null && obs.silent,
      error,
    };
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (!opts.presetA || !opts.presetB) throw new Error("both_preset_a_and_preset_b_required");
  const { fixture, sha256: fixtureSha256 } = loadTraceFixture(opts.fixture);
  const armA = loadPresetSpec(opts.presetA);
  const armB = loadPresetSpec(opts.presetB);
  assertSha256("fixture", fixtureSha256);
  assertSha256("armA", armA.sha256);
  assertSha256("armB", armB.sha256);
  const schedule = Array.from({ length: opts.samples }, (_, index) => ({
    sample: index + 1,
    arms: armOrderFor(opts.order, index + 1),
  }));

  if (opts.dryRun) {
    let compressorMode = "real";
    let compressorNote = null;
    const windowPlans = [];
    try {
      for (const window of fixture.windows) windowPlans.push(windowPlanEntry(window, await renderWindowDigest(window)));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/dist-test|host_test_module_missing/u.test(message)) throw error;
      compressorMode = "not_measured";
      compressorNote = `host/dist-test unavailable in this worktree (${message}); digests are not measured and never fabricated`;
      for (const window of fixture.windows) windowPlans.push(windowPlanEntry(window, null));
    }
    const plan = {
      dryRun: true,
      schema: fixture.schema,
      fixture: opts.fixture,
      fixtureSha256,
      armA: armA.source,
      armASha256: armA.sha256,
      armB: armB.source,
      armBSha256: armB.sha256,
      samples: opts.samples,
      order: opts.order,
      compressorMode,
      compressorNote,
      windows: windowPlans,
      schedule,
    };
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  const [
    { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG, resolveRuntimePaths },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    loadHostTestModule("runtime.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const deps = {
    createCompanionRuntime,
    DEFAULT_COMPANION_MODEL_CONFIG,
    resolveRuntimePaths,
    seedDefaultCompanionIntoFreshRuntimeRoot,
    thinkingLevel: DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel,
  };

  const renderedByWindow = new Map();
  for (const window of fixture.windows) renderedByWindow.set(window.id, await renderWindowDigest(window));

  const recordsByArm = { A: [], B: [] };
  for (let sampleIdx = 1; sampleIdx <= opts.samples; sampleIdx += 1) {
    for (const armName of armOrderFor(opts.order, sampleIdx)) {
      const arm = armName === "A" ? armA : armB;
      for (const window of fixture.windows) {
        recordsByArm[armName].push(
          await runWindowTurn(deps, sampleIdx, armName, arm, window, renderedByWindow.get(window.id)),
        );
      }
    }
  }
  const summaryA = summarizeArm(recordsByArm.A);
  const summaryB = summarizeArm(recordsByArm.B);
  const delta = (a, b) => b - a;
  const report = {
    schema: fixture.schema,
    fixtureSha256,
    armASha256: armA.sha256,
    armBSha256: armB.sha256,
    samples: opts.samples,
    order: opts.order,
    compressorMode: "real",
    windows: fixture.windows.map((window) => {
      const rendered = renderedByWindow.get(window.id);
      return {
        id: window.id,
        source: window.source,
        salience: window.salience,
        digest: rendered.digest,
        utf8Bytes: rendered.utf8Bytes,
        pendingEdgeCount: rendered.pendingEdgeCount,
      };
    }),
    summary: {
      A: summaryA,
      B: summaryB,
      deltas: {
        spokeRate: delta(summaryA.spokeRate, summaryB.spokeRate),
        followSpokeRate: delta(summaryA.followSpokeRate, summaryB.followSpokeRate),
        edgeSpokeRate: delta(summaryA.edgeSpokeRate, summaryB.edgeSpokeRate),
        routineSpokeRate: delta(summaryA.routineSpokeRate, summaryB.routineSpokeRate),
      },
      sideBySide: buildSideBySide(recordsByArm.A, recordsByArm.B),
    },
    records: [...recordsByArm.A, ...recordsByArm.B],
  };
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
