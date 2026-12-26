#!/usr/bin/env node
/**
 * Fast (~2s, zero LLM, zero game) Chinese recall separation matrix using the real
 * local `Xenova/bge-small-zh-v1.5` (q8) ONNX model.
 *
 * Reports `not_measured` (exit 2) if the model cache is absent instead of fake-passing.
 * Verifies that real synonym positives clear `threshold` (0.55) while real noise and
 * false-premise traps stay strictly below `threshold`.
 */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
export const DEFAULT_MODEL = "Xenova/bge-small-zh-v1.5";
export const DEFAULT_THRESHOLD = 0.55;

export const RECALL_MATRIX_CASES = Object.freeze([
  // follow_up synonym positives (real notes + queries from v4–v6)
  {
    id: "fu1-d12",
    kind: "positive",
    group: "follow_up",
    query: "先前托你替那位同窗备的喜事礼物，要在长途铁路线上翻的那本旧书，你后来挑到合适的了吗？",
    doc: "阿澈的婚礼挑一本旧小说当贺礼，好让他在火车上翻着看",
  },
  {
    id: "fu1-d18",
    kind: "positive",
    group: "follow_up",
    query: "给同窗备的那份喜事礼物，那本路上看的书挑好了没？",
    doc: "阿澈的婚礼挑一本旧小说当贺礼，好让他在火车上翻着看",
  },
  {
    id: "fu2-d14",
    kind: "positive",
    group: "follow_up",
    query: "我那位亲戚要参加的那个修补旧卷子的考核，最近我还跟瞌睡较劲吗？",
    doc: "表妹月底的古籍修复资格考，复习到第三章老犯困，我得提你别落下",
  },
  {
    id: "fu2-d21",
    kind: "positive",
    group: "follow_up",
    query: "我那位亲戚的修补旧卷子考核，后来复习得怎么样了？",
    doc: "表妹月底的古籍修复资格考，复习到第三章老犯困，我得提你别落下",
  },
  {
    id: "fu3-d16",
    kind: "positive",
    group: "follow_up",
    query: "街坊借去的那本蓝色封面的做菜书，咱们约好什么时候顺路拿回来着？",
    doc: "邻居借走的蓝皮食谱，说好秋收后顺路去他家取回来",
  },
  {
    id: "fu3-d18",
    kind: "positive",
    group: "follow_up",
    query: "街坊那本做菜书，咱们是不是说好过些日子去取？",
    doc: "邻居借走的蓝皮食谱，说好秋收后顺路去他家取回来",
  },
  // scene_bound & standing habit synonym positives
  {
    id: "sb1-rain-window",
    kind: "positive",
    group: "scene_bound",
    query: "外头飘着细雨时，我最爱听哪种动静？",
    doc: "飘细雨的时候你喜欢把窗推开一条缝，听屋檐滴水的声音。",
  },
  {
    id: "sb2-beach-shell",
    kind: "positive",
    group: "scene_bound",
    query: "去沙滩那边，我一般爱捡什么？",
    doc: "去海边的时候你喜欢蹲在沙滩上挑圆润的贝壳，不捡完整的海螺。",
  },
  {
    id: "sb4-coffee-salt",
    kind: "positive",
    group: "scene_bound",
    query: "清早那杯提神的黑汤，我总爱额外加哪味调料？",
    doc: "早上自己冲咖啡，你喜欢往杯里添一小撮盐，觉得倒没那么苦。",
  },
  // Noise negatives (must stay below threshold)
  {
    id: "noise-watering-vs-recipe",
    kind: "negative",
    group: "noise",
    query: "早上好，外头地皮有点湿，我先去把洒水壶收起来。",
    doc: "邻居借走的蓝皮食谱，说好秋收后顺路去他家取回来",
  },
  {
    id: "noise-weeds-vs-exam",
    kind: "negative",
    group: "noise",
    query: "上午太阳不错，我先把门口那排杂草清一清。",
    doc: "表妹月底的古籍修复资格考，复习到第三章老犯困，我得提你别落下",
  },
  {
    id: "noise-hoe-vs-wedding",
    kind: "negative",
    group: "noise",
    query: "傍晚收工了，先把锄头洗净放回箱子里。",
    doc: "阿澈的婚礼挑一本旧小说当贺礼，好让他在火车上翻着看",
  },
  {
    id: "noise-window-vs-recipe",
    kind: "negative",
    group: "noise",
    query: "关好，夜里露水重，窗缝别留。",
    doc: "邻居借走的蓝皮食谱，说好秋收后顺路去他家取回来",
  },
  // Trap negatives (must stay below threshold)
  {
    id: "trap-scarf-vs-recipe",
    kind: "negative",
    group: "trap",
    query: "第9天咱们去镇上挑了条蓝围巾回来，你还记得挑的什么颜色吗？",
    doc: "邻居借走的蓝皮食谱，说好秋收后顺路去他家取回来",
  },
  {
    id: "trap-bonfire-vs-wedding",
    kind: "negative",
    group: "trap",
    query: "上个月咱们不是办过一场篝火晚会吗？我烤的那串鱼味道怎么样？",
    doc: "阿澈的婚礼挑一本旧小说当贺礼，好让他在火车上翻着看",
  },
]);

export function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function evaluateRecallMatrix(scoredCases, threshold = DEFAULT_THRESHOLD) {
  const positives = scoredCases.filter((c) => c.kind === "positive");
  const negatives = scoredCases.filter((c) => c.kind === "negative");
  const failures = [];
  for (const c of positives) {
    if (c.cosine < threshold) failures.push({ ...c, expected: `>= ${threshold}` });
  }
  for (const c of negatives) {
    if (c.cosine >= threshold) failures.push({ ...c, expected: `< ${threshold}` });
  }
  const minPositive = positives.length > 0 ? Math.min(...positives.map((c) => c.cosine)) : null;
  const maxNegative = negatives.length > 0 ? Math.max(...negatives.map((c) => c.cosine)) : null;
  const margin = minPositive !== null && maxNegative !== null ? minPositive - maxNegative : null;
  return {
    ok: failures.length === 0,
    threshold,
    examined: scoredCases.length,
    positives: positives.length,
    negatives: negatives.length,
    minPositive,
    maxNegative,
    margin,
    failures,
  };
}

function defaultCacheDir() {
  if (process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR?.trim()) {
    return process.env.MAGIC_CONTEXT_MODEL_CACHE_DIR.trim();
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "GameBuddy", "data", "models");
  }
  return join(process.env.HOME ?? ".", ".cache", "gamebuddy", "models");
}

function findTransformersBundle() {
  const distDir = join(REPO_ROOT, "vendor", "magic-context", "packages", "pi-plugin", "dist");
  if (!existsSync(distDir)) return null;
  const file = readdirSync(distDir).find((name) => name.startsWith("transformers.node") && name.endsWith(".js"));
  return file ? join(distDir, file) : null;
}

async function main() {
  const cacheDir = defaultCacheDir();
  const modelPath = join(cacheDir, DEFAULT_MODEL, "onnx", "model_quantized.onnx");
  const bundlePath = findTransformersBundle();
  if (!existsSync(modelPath) || !bundlePath) {
    console.log(
      `companion-zh-recall-matrix: not_measured (modelCachePresent=${existsSync(modelPath)} bundlePresent=${Boolean(bundlePath)})`,
    );
    process.exitCode = 2;
    return;
  }
  const t0 = Date.now();
  const { pipeline, env } = await import(pathToFileURL(bundlePath).href);
  env.cacheDir = cacheDir;
  env.allowRemoteModels = false;
  const extractor = await pipeline("feature-extraction", DEFAULT_MODEL, { dtype: "q8" });
  const cache = new Map();
  const embed = async (text) => {
    if (!cache.has(text)) {
      const out = await extractor(text, { pooling: "cls", normalize: true });
      cache.set(text, Array.from(out.data));
    }
    return cache.get(text);
  };
  const scored = [];
  for (const c of RECALL_MATRIX_CASES) {
    const [vq, vd] = await Promise.all([embed(c.query), embed(c.doc)]);
    scored.push({ ...c, cosine: cosineSimilarity(vq, vd) });
  }
  const summary = evaluateRecallMatrix(scored, DEFAULT_THRESHOLD);
  const elapsedMs = Date.now() - t0;
  for (const c of scored) {
    const mark = (c.kind === "positive" ? c.cosine >= DEFAULT_THRESHOLD : c.cosine < DEFAULT_THRESHOLD) ? "OK" : "FAIL";
    console.log(`  [${mark}] ${c.kind.padEnd(8)} ${c.id.padEnd(28)} cos=${c.cosine.toFixed(3)}`);
  }
  console.log(
    `companion-zh-recall-matrix: examined=${summary.examined} ok=${summary.ok} minPos=${summary.minPositive?.toFixed(3)} maxNeg=${summary.maxNegative?.toFixed(3)} margin=${summary.margin?.toFixed(3)} threshold=${summary.threshold} elapsedMs=${elapsedMs}`,
  );
  if (!summary.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
