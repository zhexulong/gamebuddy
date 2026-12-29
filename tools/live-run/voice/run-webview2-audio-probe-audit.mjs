import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const SILERO_VAD_BUDGET_SPEC = Object.freeze({
  sampleRate: 16_000,
  channels: 1,
  bytesPerSample: 4,
  windowSamples: 512,
  stateShape: [2, 1, 128],
  renderQuantumFrames: 128,
  ringWindowSeconds: [2, 5, 8, 10],
});

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value, digits = 3) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function safeErrorName(error) {
  const text = error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return text.replace(/[^A-Za-z0-9_.: -]/gu, "?").slice(0, 160);
}

export function computeRingBufferBudget(spec = SILERO_VAD_BUDGET_SPEC) {
  const bytesPerSecond = spec.sampleRate * spec.channels * spec.bytesPerSample;
  const windows = spec.ringWindowSeconds.map((seconds) => {
    const bytes = seconds * bytesPerSecond;
    return {
      seconds,
      bytes,
      kib: round(bytes / 1024, 2),
      mib: round(bytes / (1024 * 1024), 4),
    };
  });
  const stateElements = spec.stateShape.reduce((left, right) => left * right, 1);
  return {
    sampleRate: spec.sampleRate,
    channels: spec.channels,
    bytesPerSample: spec.bytesPerSample,
    bytesPerSecond,
    windowSamples: spec.windowSamples,
    windows,
    stateShape: spec.stateShape,
    stateElements,
    stateBytes: stateElements * spec.bytesPerSample,
    renderQuantumFrames: spec.renderQuantumFrames,
    renderQuantumBytes: spec.renderQuantumFrames * spec.bytesPerSample,
    window512Bytes: spec.windowSamples * spec.bytesPerSample,
  };
}

export function summarizeWasmCandidateEntries(entries) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter(
      (entry) =>
        isRecord(entry) && typeof entry.name === "string" && finiteOrNull(entry.bytes) !== null && entry.bytes >= 0,
    )
    .map((entry) => ({
      name: entry.name,
      bytes: entry.bytes,
      kib: round(entry.bytes / 1024, 2),
      mib: round(entry.bytes / (1024 * 1024), 3),
    }));
  const byName = new Map(list.map((entry) => [entry.name, entry.bytes]));
  const wasmNames = [
    "ort-wasm-simd-threaded.wasm",
    "ort-wasm-simd-threaded.jsep.wasm",
    "ort-wasm-simd-threaded.asyncify.wasm",
    "ort-wasm-simd-threaded.jspi.wasm",
  ];
  const jsNames = ["ort.wasm.min.mjs", "ort.wasm.min.js", "ort.min.mjs", "ort.min.js", "ort-wasm-simd-threaded.mjs"];
  const wasm = wasmNames
    .filter((name) => byName.has(name))
    .map((name) => ({ name, bytes: byName.get(name), mib: round(byName.get(name) / (1024 * 1024), 3) }));
  const js = jsNames
    .filter((name) => byName.has(name))
    .map((name) => ({ name, bytes: byName.get(name), mib: round(byName.get(name) / (1024 * 1024), 3) }));
  const recommendedNames = ["ort-wasm-simd-threaded.wasm", "ort.wasm.min.mjs"];
  const recommendedFiles = recommendedNames
    .filter((name) => byName.has(name))
    .map((name) => ({ name, bytes: byName.get(name) }));
  const recommendedComplete = recommendedFiles.length === recommendedNames.length;
  const recommendedTotalBytes = recommendedComplete
    ? recommendedFiles.reduce((sum, entry) => sum + entry.bytes, 0)
    : null;
  return {
    entries: list,
    wasm,
    js,
    recommendedFiles,
    recommendedTotalBytes,
    recommendedMib: recommendedTotalBytes === null ? null : round(recommendedTotalBytes / (1024 * 1024), 3),
    excludedHeavyWasm: wasm.filter((entry) => entry.name.includes("jsep") || entry.name.includes("asyncify")),
  };
}

export function auditLocalSileroVadFootprint(repoRoot = REPO_ROOT) {
  const budget = computeRingBufferBudget();
  const pnpmDir = join(repoRoot, "node_modules", ".pnpm");
  let candidates = [];
  try {
    for (const entry of readdirSync(pnpmDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("onnxruntime-web@")) continue;
      const distDir = join(pnpmDir, entry.name, "node_modules", "onnxruntime-web", "dist");
      if (!existsSync(distDir)) continue;
      const files = [];
      for (const file of readdirSync(distDir)) {
        if (!/\.(?:wasm|mjs|js)$/u.test(file)) continue;
        const info = statSync(join(distDir, file));
        if (info.isFile()) files.push({ name: file, bytes: info.size });
      }
      candidates.push({
        packageDir: entry.name,
        distDir: `${entry.name}/node_modules/onnxruntime-web/dist`,
        fileCount: files.length,
        summary: summarizeWasmCandidateEntries(files),
      });
    }
  } catch (error) {
    return {
      available: false,
      reasonCode: "onnxruntime_web_not_present",
      error: safeErrorName(error),
      ringBufferBudget: budget,
      modelFootprintNote:
        "Silero VAD ONNX model footprint is measured in design/research/2026-12-28-webview2-audio-probe.md",
    };
  }
  candidates = candidates.slice().sort((left, right) => left.packageDir.localeCompare(right.packageDir));
  const selected = candidates.find((entry) => entry.summary.recommendedTotalBytes !== null) ?? candidates[0] ?? null;
  return {
    available: candidates.length > 0,
    candidates,
    selected,
    ringBufferBudget: budget,
    modelFootprintNote:
      "Silero VAD ONNX model footprint is measured in design/research/2026-12-28-webview2-audio-probe.md",
  };
}
