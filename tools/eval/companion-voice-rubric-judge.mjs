import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const UNPARSED = Object.freeze({ winner: "unparsed", reason: "unparsed" });

export function buildBlindJudgePrompt({ slice, candidateOne, candidateTwo }) {
  if (!slice || typeof slice.prompt !== "string" || slice.prompt.length === 0)
    throw new Error("blind_judge_slice_prompt_missing");
  const first = typeof candidateOne === "string" ? candidateOne.trim() : "";
  const second = typeof candidateTwo === "string" ? candidateTwo.trim() : "";
  const render = (text) => (text.length > 0 ? text : "（保持沉默，没有回复）");
  return [
    "你是一位严格的盲评裁判。下面给出同一段情境与玩家输入，以及两条候选回复。请判断哪一条更像真实、自然、有人味的陪伴角色。",
    "评判重点：像真人一样说话而不是客服腔；该沉默时保持沉默，该接话时自然接话；只依据给定情境与已知事实，不编造；没有机器人式旁白、步骤汇报或机械总结。",
    `情境与玩家输入：\n${slice.prompt}`,
    `回复 1：\n${render(first)}`,
    `回复 2：\n${render(second)}`,
    '请只输出严格 JSON，不要代码块或额外文字：{"winner":"1"|"2"|"tie","reason":"<简短中文理由>"}',
  ].join("\n\n");
}

export function parseBlindJudgeVerdict(rawText) {
  if (typeof rawText !== "string") return { ...UNPARSED };
  let payload = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(payload);
  if (fenced) payload = fenced[1].trim();
  let value;
  try {
    value = JSON.parse(payload);
  } catch {
    return { ...UNPARSED };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { ...UNPARSED };
  const keys = Object.keys(value);
  if (!keys.every((key) => key === "winner" || key === "reason")) return { ...UNPARSED };
  if (!["1", "2", "tie"].includes(value.winner)) return { ...UNPARSED };
  if (typeof value.reason !== "string" || value.reason.trim().length === 0) return { ...UNPARSED };
  return { winner: value.winner, reason: value.reason.trim() };
}

const FORWARD_WINNER = Object.freeze({ 1: "A", 2: "B", tie: "tie" });
const REVERSE_WINNER = Object.freeze({ 1: "B", 2: "A", tie: "tie" });

export function aggregateSwappedJudgeVerdicts(forwardVerdict, reverseVerdict) {
  const forwardWinner = forwardVerdict?.winner;
  const reverseWinner = reverseVerdict?.winner;
  if (forwardWinner === "unparsed" || reverseWinner === "unparsed") return { ...UNPARSED };
  const forward = FORWARD_WINNER[forwardWinner];
  const reverse = REVERSE_WINNER[reverseWinner];
  if (forward === undefined || reverse === undefined) return { ...UNPARSED };
  if (forward === reverse && forward !== "tie") {
    return { winner: forward, reason: `${forwardVerdict.reason} | ${reverseVerdict.reason}` };
  }
  if (forward === "tie" && reverse === "tie") {
    return { winner: "tie", reason: `${forwardVerdict.reason} | ${reverseVerdict.reason}` };
  }
  return {
    winner: "tie",
    reason: `位置互换后结论不一致（顺向=${forward}，反向=${reverse}）：${forwardVerdict.reason} | ${reverseVerdict.reason}`,
  };
}

export async function openHostModelJudge({ createCompanionRuntime, modelConfig }) {
  if (typeof createCompanionRuntime !== "function") throw new Error("judge_create_runtime_missing");
  if (!modelConfig || typeof modelConfig.provider !== "string" || typeof modelConfig.modelId !== "string")
    throw new Error("judge_model_config_missing");
  const root = await mkdtemp(join(tmpdir(), "gb-rubric-judge-"));
  const identity = {
    playerId: "rubric_judge",
    companionId: "rubric_judge_companion",
    continuityId: "rubric_judge_continuity",
  };
  let runtime;
  const dispose = async () => {
    try {
      runtime?.session?.dispose?.();
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  };
  try {
    runtime = await createCompanionRuntime(
      identity,
      root,
      undefined,
      modelConfig,
      undefined,
      undefined,
      false,
      undefined,
      "rubric_judge_surface",
      undefined,
      "chat",
      { loadExtension: false },
    );
    const registry = runtime.session.extensionRunner?.getModelRegistry?.();
    const model = runtime.session.agent?.state?.model ?? registry?.find?.(modelConfig.provider, modelConfig.modelId);
    if (registry === undefined || typeof registry.complete !== "function")
      throw new Error("judge_model_registry_unavailable");
    if (model === undefined || model === null)
      throw new Error(`judge_model_unavailable:${modelConfig.provider}/${modelConfig.modelId}`);
    const complete = async (prompt) => {
      let message;
      try {
        message = await registry.complete(model, {
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        });
      } catch (error) {
        throw new Error(`judge_completion_failed:${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
      if (message?.stopReason === "error" || message?.stopReason === "aborted")
        throw new Error(`judge_completion_failed:${message.errorMessage ?? message.stopReason}`);
      const text = (Array.isArray(message?.content) ? message.content : [])
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("");
      if (text.trim().length === 0) throw new Error("judge_completion_empty");
      return text;
    };
    return {
      model: `${modelConfig.provider}/${modelConfig.modelId}`,
      complete,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export async function runBlindJudgePairs({ fixture, recordsByArm, completeJudge }) {
  const sliceById = new Map(fixture.slices.map((slice) => [slice.id, slice]));
  const keyOf = (record) => `${record.sample}:${record.id}`;
  const recordsB = new Map(recordsByArm.B.map((record) => [keyOf(record), record]));
  const verdicts = [];
  for (const armA of recordsByArm.A) {
    const armB = recordsB.get(keyOf(armA));
    if (armB === undefined) throw new Error(`judge_pair_missing:${keyOf(armA)}`);
    if (armA.surface !== armB.surface) throw new Error(`judge_pair_surface_mismatch:${keyOf(armA)}`);
    const slice = sliceById.get(armA.id);
    if (slice === undefined) throw new Error(`judge_slice_missing:${armA.id}`);
    const textA = String(armA.text ?? "");
    const textB = String(armB.text ?? "");
    const forward = parseBlindJudgeVerdict(
      await completeJudge(buildBlindJudgePrompt({ slice, candidateOne: textA, candidateTwo: textB })),
    );
    const reverse = parseBlindJudgeVerdict(
      await completeJudge(buildBlindJudgePrompt({ slice, candidateOne: textB, candidateTwo: textA })),
    );
    const aggregate = aggregateSwappedJudgeVerdicts(forward, reverse);
    verdicts.push({
      sample: armA.sample,
      id: armA.id,
      surface: armA.surface,
      forward,
      reverse,
      aggregate,
    });
  }
  const summary = { pairs: verdicts.length, A: 0, B: 0, tie: 0, unparsed: 0 };
  for (const verdict of verdicts) summary[verdict.aggregate.winner] += 1;
  return { swapsPerPair: 2, verdicts, summary };
}
