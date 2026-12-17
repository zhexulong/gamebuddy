#!/usr/bin/env node
/**
 * Sparse keyframe image probe.
 *
 * Captures one small viewport image only at sparse moments, sends it to a vision-capable model after the
 * normal text context, and keeps only the text impression in the persisted conversation history.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveProviderFromRuntimeRoot } from "./s0a-baseline.mjs";

export const SPARSE_KEYFRAME_TRIGGERS = Object.freeze([
  "idle_scenery",
  "player_initiation",
  "new_scene",
  "player_talk",
]);

export const SPARSE_KEYFRAME_MOMENTS = Object.freeze([
  Object.freeze({
    id: "farm_idle",
    trigger: "idle_scenery",
    imageId: "farm-exterior",
    context: "你刚忙完清晨的杂活，站在农场院子里歇一口气。玩家暂时没说话，周围很安静。",
  }),
  Object.freeze({
    id: "farm_talk",
    trigger: "player_initiation",
    imageId: "farm-exterior",
    context: "玩家走到你身边，笑着问：“今天农场外面怎么样？”",
  }),
  Object.freeze({
    id: "home_arrive",
    trigger: "new_scene",
    imageId: "farmhouse-interior",
    context: "你推门回到农舍，屋里还亮着炉火，是你熟悉的小屋。",
  }),
  Object.freeze({
    id: "home_talk",
    trigger: "player_talk",
    imageId: "farmhouse-interior",
    context: "玩家跟进来，问你：“屋里怎么样？心静下来了吗？”",
  }),
]);

export const SPARSE_KEYFRAME_SYSTEM_PROMPT =
  "你是星露谷里陪伴玩家的 AI 同伴。只用中文回答。根据当前时刻和你真正看到或知道的内容，" +
  "自然地说一句不超过 60 字的反应；如果你会做一个下意识的小动作，在句末用 [动作: xxx] 标出（没有就不写）。" +
  "只写你确实看到或确实知道的事，不要猜不存在的东西。";

const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
});

function assertSparseTrigger(trigger) {
  if (!SPARSE_KEYFRAME_TRIGGERS.includes(trigger))
    throw new Error(`sparse_keyframe_trigger_unknown:${String(trigger)}`);
}

function assertImageDataUrl(url, imageId) {
  if (typeof url !== "string" || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u.test(url))
    throw new Error(`sparse_keyframe_image_data_invalid:${String(imageId)}`);
}

function userTextForMoment(moment) {
  return `【时刻：${moment.trigger}】${moment.context}`;
}

export function buildSparseMomentMessages(moment, imageDataUrl) {
  assertSparseTrigger(moment.trigger);
  const text = userTextForMoment(moment);
  if (imageDataUrl === null || imageDataUrl === undefined)
    return [
      { role: "system", content: SPARSE_KEYFRAME_SYSTEM_PROMPT },
      { role: "user", content: text },
    ];
  assertImageDataUrl(imageDataUrl, moment.imageId);
  return [
    { role: "system", content: SPARSE_KEYFRAME_SYSTEM_PROMPT },
    {
      role: "user",
      content: [
        { type: "text", text },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ],
    },
  ];
}

export function buildFollowUpMessages(moment, treatmentText) {
  const messages = [
    { role: "system", content: SPARSE_KEYFRAME_SYSTEM_PROMPT },
    { role: "user", content: userTextForMoment(moment) },
    { role: "assistant", content: treatmentText },
    {
      role: "user",
      content: "刚才的图片已经从对话历史里移除了，只留着你刚才说的话。请只凭你的文字印象，再补一句自然的反应。",
    },
  ];
  if (JSON.stringify(messages).includes("data:image")) throw new Error("sparse_keyframe_image_kept_in_history");
  return messages;
}

function microActionOf(text) {
  return /\[动作[:：]\s*([^\]]+)\]/u.exec(text)?.[1]?.trim() ?? null;
}

function usageOf(usage) {
  const input = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0);
  const output = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0);
  const total = Number(usage?.total_tokens ?? input + output);
  return {
    input: Number.isFinite(input) ? input : 0,
    output: Number.isFinite(output) ? output : 0,
    total: Number.isFinite(total) ? total : 0,
  };
}

async function timed(complete, messages, model, maxTokens) {
  const startedAt = Date.now();
  const answer = await complete({ messages, model, maxTokens });
  const text = String(answer?.text ?? "").trim();
  if (text.length === 0) throw new Error("sparse_keyframe_empty_response");
  return {
    text,
    usage: usageOf(answer?.usage),
    latencyMs: Date.now() - startedAt,
    microAction: microActionOf(text),
  };
}

export async function runSparseKeyframeProbe({
  moments = SPARSE_KEYFRAME_MOMENTS,
  imageDataUrls,
  imageMetadata = {},
  complete,
  model,
  maxTokens = 180,
}) {
  if (typeof complete !== "function") throw new Error("sparse_keyframe_complete_missing");
  if (!Array.isArray(moments) || moments.length === 0) throw new Error("sparse_keyframe_moments_empty");
  const ids = new Set();
  const results = [];
  for (const moment of moments) {
    assertSparseTrigger(moment.trigger);
    if (ids.has(moment.id)) throw new Error(`sparse_keyframe_moment_duplicate:${moment.id}`);
    ids.add(moment.id);
    const imageDataUrl = imageDataUrls[moment.imageId];
    if (imageDataUrl === undefined) throw new Error(`sparse_keyframe_image_missing:${moment.imageId}`);
    const controlMessages = buildSparseMomentMessages(moment, null);
    if (JSON.stringify(controlMessages).includes("data:image"))
      throw new Error(`sparse_keyframe_control_has_image:${moment.id}`);
    const control = await timed(complete, controlMessages, model, maxTokens);
    const treatmentMessages = buildSparseMomentMessages(moment, imageDataUrl);
    const imageParts = treatmentMessages.flatMap((message) =>
      Array.isArray(message.content) ? message.content.filter((part) => part.type === "image_url") : [],
    );
    if (imageParts.length !== 1)
      throw new Error(`sparse_keyframe_treatment_image_count:${moment.id}:${imageParts.length}`);
    const treatment = await timed(complete, treatmentMessages, model, maxTokens);
    const followUpMessages = buildFollowUpMessages(moment, treatment.text);
    const followUp = await timed(complete, followUpMessages, model, maxTokens);
    const history = [
      { role: "system", content: SPARSE_KEYFRAME_SYSTEM_PROMPT },
      { role: "user", content: userTextForMoment(moment) },
      { role: "assistant", content: treatment.text },
      { role: "user", content: followUp.text },
    ];
    results.push({
      id: moment.id,
      trigger: moment.trigger,
      imageId: moment.imageId,
      context: moment.context,
      image: imageMetadata[moment.imageId] ?? null,
      control,
      treatment,
      followUp,
      persistedHistory: {
        chars: JSON.stringify(history).length,
        containsImage: JSON.stringify(history).includes("data:image"),
      },
    });
  }
  const calls = results.flatMap((row) => [row.control, row.treatment, row.followUp]);
  return {
    schema: "sparse-keyframe-image-probe/v1",
    generatedAt: new Date().toISOString(),
    model,
    moments: results,
    totals: {
      calls: calls.length,
      inputTokens: calls.reduce((sum, call) => sum + call.usage.input, 0),
      outputTokens: calls.reduce((sum, call) => sum + call.usage.output, 0),
      totalTokens: calls.reduce((sum, call) => sum + call.usage.total, 0),
      latencyMs: calls.reduce((sum, call) => sum + call.latencyMs, 0),
      controlMicroActions: results.filter((row) => row.control.microAction !== null).length,
      treatmentMicroActions: results.filter((row) => row.treatment.microAction !== null).length,
    },
  };
}

export function makeOpenAiVisionCompleter({
  baseUrl,
  apiKey,
  headers = {},
  fetchImpl = (...args) => fetch(...args),
  timeoutMs = 120_000,
}) {
  const sessionId = randomUUID();
  return async ({ messages, model, maxTokens }) => {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        "x-opencode-session": sessionId,
        ...headers,
      },
      body: JSON.stringify({ model, temperature: 0, max_tokens: maxTokens, messages }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`sparse_keyframe_provider_http_${response.status}`);
    }
    const data = await response.json();
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error("sparse_keyframe_provider_missing_message");
    const content = message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
          : "";
    return { text, usage: data?.usage ?? null };
  };
}

function imageDataUrlOfFile(path) {
  const extension = extname(path).toLowerCase();
  const mime = IMAGE_MIME_BY_EXTENSION[extension];
  if (mime === undefined) throw new Error(`sparse_keyframe_image_type_unknown:${path}`);
  const bytes = readFileSync(path);
  return {
    dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
    metadata: {
      path: basename(path),
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime,
    },
  };
}

export function parseProbeArgs(argv = process.argv.slice(2)) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg?.startsWith("--")) throw new Error(`sparse_keyframe_unexpected_argument:${String(arg)}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`sparse_keyframe_argument_value_missing:${arg}`);
    values.set(arg.slice(2), value);
    index += 1;
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  return {
    model: values.get("model") ?? null,
    runtimeRoot: values.get("runtime-root") ?? null,
    exterior: values.get("exterior") ?? join(scriptDir, "keyframes", "farm-exterior.jpg"),
    interior: values.get("interior") ?? join(scriptDir, "keyframes", "farmhouse-interior.jpg"),
    out: values.get("out") ?? join(".tmp", "sparse-keyframe-report.json"),
    maxTokens: Number(values.get("max-tokens") ?? 180),
  };
}

async function main() {
  const options = parseProbeArgs();
  if (!Number.isInteger(options.maxTokens) || options.maxTokens <= 0)
    throw new Error(`sparse_keyframe_max_tokens_invalid:${String(options.maxTokens)}`);
  const exterior = imageDataUrlOfFile(options.exterior);
  const interior = imageDataUrlOfFile(options.interior);
  const imageDataUrls = {
    "farm-exterior": exterior.dataUrl,
    "farmhouse-interior": interior.dataUrl,
  };
  const imageMetadata = {
    "farm-exterior": exterior.metadata,
    "farmhouse-interior": interior.metadata,
  };
  const runtimeRoot = options.runtimeRoot ?? (process.env.GAMEBUDDY_RUNTIME_ROOT || undefined);
  const provider = resolveProviderFromRuntimeRoot(runtimeRoot);
  const complete = makeOpenAiVisionCompleter({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    headers: provider.headers,
  });
  const report = await runSparseKeyframeProbe({
    imageDataUrls,
    imageMetadata,
    complete,
    model: options.model ?? provider.modelId,
    maxTokens: options.maxTokens,
  });
  report.providerId = provider.providerId;
  if (!existsSync(dirname(options.out))) mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify(
      {
        schema: report.schema,
        model: report.model,
        providerId: report.providerId,
        moments: report.moments.map((row) => ({
          id: row.id,
          trigger: row.trigger,
          imageBytes: row.image?.bytes ?? null,
          control: row.control.text,
          treatment: row.treatment.text,
          followUp: row.followUp.text,
          treatmentMicroAction: row.treatment.microAction,
          followUpContainsImage: row.persistedHistory.containsImage,
        })),
        totals: report.totals,
        out: options.out,
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
