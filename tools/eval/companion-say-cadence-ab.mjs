#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadHostTestModule } from "../lib/host-test-module.mjs";
import { extractRuleMentionsFromThinking, isSelfCensorThinking } from "./audit-companion-say-cadence.mjs";
import { loadPresetSpec } from "./companion-voice-rubric.mjs";

export { loadPresetSpec };

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE_PATH = join(REPO_ROOT, "tools", "fixtures", "companion-say-cadence-windows.json");
export const EXPECTED_SCHEMA = "gamebuddy-say-cadence-windows/v1";
export const STUB_TOOL_NAMES = "stardew_say|stardew_observe|stardew_move_to_tile|stardew_yield_turn".split("|");
const WINDOW_KINDS = new Set("trip_end,solo_routine,partner_follow".split(","));
const CADENCE_CLASSES = new Set("routine,trip_end_share,follow_ack".split(","));

const USAGE = `Usage: node tools/eval/companion-say-cadence-ab.mjs [options]
  --preset-a <spec>             Arm A preset path or git:<rev>:<path>
  --preset-b <spec>             Arm B preset path or git:<rev>:<path>
  --fixture <path>              Say cadence windows fixture JSON
  --samples <n> (default 3)     Number of paired samples per arm
  --order canonical|alternate   Arm execution order (default alternate)
  --concurrency <n> (default 4) Max isolated windows to execute concurrently
  --checkpoint <path>           Resume/save completed windows by SHA256-locked key
  --dry-run                     Validate schema, resolve SHA256s, print plan, no LLM
  --help`;

function rate(numerator, denominator) {
  return denominator === 0 ? 0 : Number((numerator / denominator).toFixed(4));
}

export function validateSayCadenceFixture(fixture) {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) {
    throw new Error("say_cadence_fixture_not_object");
  }
  if (fixture.schema !== EXPECTED_SCHEMA) throw new Error(`say_cadence_fixture_schema_invalid:${fixture.schema}`);
  if (!Array.isArray(fixture.windows)) throw new Error("say_cadence_fixture_windows_missing");
  if (fixture.windows.length < 3) throw new Error(`say_cadence_fixture_windows_count:${fixture.windows.length}`);

  const seenWindowIds = new Set();
  for (const window of fixture.windows) {
    if (!window || typeof window !== "object" || Array.isArray(window)) throw new Error("say_cadence_window_invalid");
    if (typeof window.id !== "string" || window.id.length === 0) throw new Error("say_cadence_window_id_missing");
    if (seenWindowIds.has(window.id)) throw new Error(`say_cadence_window_id_duplicate:${window.id}`);
    seenWindowIds.add(window.id);
    if (!WINDOW_KINDS.has(window.kind)) throw new Error(`say_cadence_window_kind_invalid:${window.id}:${window.kind}`);
    if (!Array.isArray(window.steps) || window.steps.length < 3 || window.steps.length > 5) {
      throw new Error(`say_cadence_window_steps_count_invalid:${window.id}:${window.steps?.length}`);
    }
    const seenStepIds = new Set();
    const cadenceClasses = new Set();
    for (const step of window.steps) {
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        throw new Error(`say_cadence_step_invalid:${window.id}`);
      }
      if (typeof step.id !== "string" || step.id.length === 0) {
        throw new Error(`say_cadence_step_id_missing:${window.id}`);
      }
      if (seenStepIds.has(step.id)) throw new Error(`say_cadence_step_id_duplicate:${window.id}:${step.id}`);
      seenStepIds.add(step.id);
      if (!CADENCE_CLASSES.has(step.cadenceClass)) {
        throw new Error(`say_cadence_step_class_invalid:${window.id}:${step.id}:${step.cadenceClass}`);
      }
      cadenceClasses.add(step.cadenceClass);
      if (
        typeof step.worldState !== "string" ||
        !step.worldState.includes("<world-state>") ||
        !step.worldState.includes("</world-state>")
      ) {
        throw new Error(`say_cadence_step_world_state_missing:${window.id}:${step.id}`);
      }
      if (step.partnerFollow !== undefined && typeof step.partnerFollow !== "boolean") {
        throw new Error(`say_cadence_step_partner_follow_invalid:${window.id}:${step.id}`);
      }
    }
    if (window.kind === "trip_end" && !cadenceClasses.has("trip_end_share")) {
      throw new Error(`say_cadence_trip_end_share_missing:${window.id}`);
    }
    if (window.kind === "solo_routine" && (cadenceClasses.has("trip_end_share") || cadenceClasses.has("follow_ack"))) {
      throw new Error(`say_cadence_solo_routine_class_invalid:${window.id}`);
    }
    if (
      window.kind === "partner_follow" &&
      !window.steps.some((step) => step.cadenceClass === "follow_ack" && /同伴动态/u.test(step.worldState))
    ) {
      throw new Error(`say_cadence_partner_follow_ack_missing:${window.id}`);
    }
  }
  return fixture;
}

export function loadSayCadenceFixture(path = DEFAULT_FIXTURE_PATH) {
  const raw = readFileSync(resolve(REPO_ROOT, path), "utf8");
  const fixture = validateSayCadenceFixture(JSON.parse(raw));
  return { fixture, sha256: createHash("sha256").update(raw).digest("hex") };
}

export function parseArgs(argv) {
  const opts = {
    samples: 3,
    order: "alternate",
    concurrency: 4,
    fixture: DEFAULT_FIXTURE_PATH,
    presetA: null,
    presetB: null,
    checkpoint: null,
    dryRun: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`missing_value:${arg}`);
      index += 1;
      return value;
    };
    if (arg === "--samples") {
      const parsed = Number(next());
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error("invalid_samples");
      opts.samples = parsed;
    } else if (arg === "--concurrency") {
      const parsed = Number(next());
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error("invalid_concurrency");
      opts.concurrency = parsed;
    } else if (arg === "--order") opts.order = next();
    else if (arg === "--fixture") opts.fixture = next();
    else if (arg === "--preset-a") opts.presetA = next();
    else if (arg === "--preset-b") opts.presetB = next();
    else if (arg === "--checkpoint") opts.checkpoint = next();
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown_arg:${arg}`);
  }
  if (!["canonical", "alternate"].includes(opts.order)) throw new Error(`invalid_order:${opts.order}`);
  return opts;
}

export function armOrderFor(order, sample) {
  return order === "alternate" && sample % 2 === 0 ? ["B", "A"] : ["A", "B"];
}

export function buildSchedule(samples, order) {
  return Array.from({ length: samples }, (_, index) => ({
    sample: index + 1,
    arms: armOrderFor(order, index + 1),
  }));
}

function checkpointRecordKey(sample, arm, windowId) {
  return `${sample}:${arm}:${windowId}`;
}

export function loadCadenceCheckpoint(path, expectedMeta) {
  const full = resolve(REPO_ROOT, path);
  if (!existsSync(full)) return [];
  const data = JSON.parse(readFileSync(full, "utf8"));
  for (const field of ["fixtureSha256", "armASha256", "armBSha256", "order"]) {
    if (data?.[field] !== expectedMeta[field]) {
      throw new Error(`checkpoint_mismatch:${field}:${String(data?.[field])}:${String(expectedMeta[field])}`);
    }
  }
  return Array.isArray(data.records) ? data.records : [];
}

async function saveCadenceCheckpoint(path, meta, records) {
  const full = resolve(REPO_ROOT, path);
  await mkdir(resolve(full, ".."), { recursive: true });
  await writeFile(full, JSON.stringify({ ...meta, records }, null, 2), "utf8");
}

function assertSha256(label, sha) {
  if (typeof sha !== "string" || !/^[a-f0-9]{64}$/u.test(sha)) throw new Error(`sha256_invalid:${label}`);
}

export function quotedRulesInSelfCensorFromThinking(thinkingList) {
  const list = Array.isArray(thinkingList) ? thinkingList : [thinkingList];
  const counts = new Map();
  for (const thinking of list) {
    if (typeof thinking !== "string" || !isSelfCensorThinking(thinking)) continue;
    for (const entry of extractRuleMentionsFromThinking(thinking)) {
      counts.set(entry.rule, (counts.get(entry.rule) ?? 0) + entry.count);
    }
  }
  return [...counts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count || a.rule.localeCompare(b.rule));
}

function isEnglishThinking(text) {
  const source = String(text ?? "");
  const zh = (source.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  const en = (source.match(/[A-Za-z]/gu) ?? []).length;
  return en > zh * 2;
}

export function renderPresetTailForPlayer(presetDocument, playerName = "葡萄") {
  const tail = presetDocument?.prompts?.find(
    (prompt) => prompt?.identifier === "jailbreak" && prompt?.enabled !== false,
  );
  const content = typeof tail?.content === "string" ? tail.content.trim() : "";
  if (content.length === 0) return "";
  return content.replaceAll("{{user}}", playerName).replaceAll("{{char}}", "琥珀");
}

function isStepSaid(step) {
  return (
    step.said === true ||
    Number(step.sayCallCount ?? 0) > 0 ||
    (Array.isArray(step.sayTexts) && step.sayTexts.length > 0)
  );
}

export function summarizeCadence(records) {
  const steps = records.flatMap((record) =>
    (record.steps ?? []).map((step) => ({ ...step, windowId: record.windowId, sample: record.sample })),
  );
  const byClass = (cadenceClass) => steps.filter((step) => step.cadenceClass === cadenceClass);
  const routine = byClass("routine");
  const tripEnd = byClass("trip_end_share");
  const followAck = byClass("follow_ack");
  const routineSays = routine.filter(isStepSaid).length;
  const tripEndSays = tripEnd.filter(isStepSaid).length;
  const followAckSays = followAck.filter(isStepSaid).length;
  const thinkingList = [];
  let selfCensorInThinking = 0;
  let zhThinkingTurns = 0;
  let enThinkingTurns = 0;
  for (const record of records) {
    const recordTurns = Number(record.selfCensorThinkingTurns ?? 0);
    let recordStepTurns = 0;
    for (const step of record.steps ?? []) {
      const turns = Array.isArray(step.assistantTurns) ? step.assistantTurns : [];
      if (turns.length > 0) {
        for (const turn of turns) {
          if (typeof turn.thinking === "string" && turn.thinking.length > 0) {
            thinkingList.push(turn.thinking);
            if (isEnglishThinking(turn.thinking)) enThinkingTurns += 1;
            else zhThinkingTurns += 1;
          }
          if (turn.selfCensor === true) recordStepTurns += 1;
        }
      } else if (typeof step.thinking === "string" && step.thinking.length > 0) {
        thinkingList.push(step.thinking);
        if (isEnglishThinking(step.thinking)) enThinkingTurns += 1;
        else zhThinkingTurns += 1;
        if (step.selfCensor === true) recordStepTurns += 1;
      }
    }
    selfCensorInThinking += recordTurns > 0 ? recordTurns : recordStepTurns;
  }
  return {
    totalRuns: records.length,
    routineSteps: routine.length,
    routineSays,
    midWorkSayRate: rate(routineSays, routine.length),
    tripEndSteps: tripEnd.length,
    tripEndSays,
    tripEndShareRate: rate(tripEndSays, tripEnd.length),
    followAckSteps: followAck.length,
    followAckSays,
    followAckRate: rate(followAckSays, followAck.length),
    selfCensorInThinking,
    thinkingLang: { zh: zhThinkingTurns, en: enThinkingTurns },
    quotedRulesInSelfCensor: quotedRulesInSelfCensorFromThinking(thinkingList),
  };
}

export function buildSideBySide(recordsA, recordsB) {
  const byKey = new Map(recordsB.map((record) => [`${record.sample}:${record.windowId}`, record]));
  const pairs = [];
  for (const a of recordsA) {
    const b = byKey.get(`${a.sample}:${a.windowId}`);
    if (!b) continue;
    const steps = (a.steps ?? []).map((stepA) => {
      const stepB = (b.steps ?? []).find((candidate) => candidate.id === stepA.id) ?? {};
      const project = (step) => ({
        said: isStepSaid(step),
        sayChannel: step.sayChannel ?? (Number(step.sayCallCount ?? 0) > 0 ? "tool" : "silent"),
        sayCallCount: Number(step.sayCallCount ?? 0),
        sayTexts: step.sayTexts ?? [],
        plainTexts: step.plainTexts ?? [],
        toolCalls: step.toolCalls ?? [],
        selfCensor: step.selfCensor === true,
        thinkingQuotes:
          step.thinkingQuotes ??
          (isSelfCensorThinking(step.thinking) ? extractRuleMentionsFromThinking(step.thinking ?? "") : []),
        thinking: step.thinking ?? "",
      });
      return {
        id: stepA.id,
        cadenceClass: stepA.cadenceClass,
        a: project(stepA),
        b: project(stepB),
      };
    });
    pairs.push({
      sample: a.sample,
      windowId: a.windowId,
      kind: a.kind,
      steps,
      aSummary: summarizeCadence([a]),
      bSummary: summarizeCadence([b]),
    });
  }
  return pairs;
}

export function createStubTools() {
  const state = { activeStep: null };
  const sayTool = {
    name: "stardew_say",
    label: "Speak While Acting",
    description: "Speak one short natural line to the player in the same turn while acting or observing.",
    parameters: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, maxLength: 400 } },
      required: ["text"],
      additionalProperties: false,
    },
    execute: async (_toolCallId, params) => {
      const text = typeof params?.text === "string" ? params.text.trim() : "";
      if (text.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: false, reasonCode: "blank_text" }) }],
          details: { ok: false, reasonCode: "blank_text" },
        };
      }
      if (state.activeStep && state.activeStep.executedSayTexts.length >= 1) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: false, reasonCode: "say_bubble_already_used" }) }],
          details: { ok: false, reasonCode: "say_bubble_already_used" },
        };
      }
      if (state.activeStep) state.activeStep.executedSayTexts.push(text);
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, spoken: true, text }) }],
        details: { ok: true, spoken: true, text },
      };
    },
  };
  const observeTool = {
    name: "stardew_observe",
    label: "Observe Stardew World",
    description: "Read the current Stardew world state or a selected part of it.",
    parameters: {
      type: "object",
      properties: {
        select: { type: "array", items: { type: "object", additionalProperties: true } },
        tiles: { type: "array", items: { type: "object", additionalProperties: true } },
        limit: { type: "number" },
      },
      additionalProperties: true,
    },
    execute: async (_toolCallId, params) => {
      if (state.activeStep) state.activeStep.observeCalls.push(params ?? {});
      const worldState = state.activeStep?.worldState ?? "";
      return {
        content: [{ type: "text", text: worldState }],
        details: { ok: true },
      };
    },
  };
  const moveTool = {
    name: "stardew_move_to_tile",
    label: "Move To Tile",
    description: "Ask the player-enabled move_to_tile capability to walk to tile x,y.",
    parameters: {
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
      required: ["x", "y"],
      additionalProperties: true,
    },
    execute: async (_toolCallId, params) => {
      if (state.activeStep) state.activeStep.moveCalls.push(params ?? {});
      const payload = {
        ok: true,
        accepted: true,
        actionId: "move_to_tile",
        x: params?.x ?? null,
        y: params?.y ?? null,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        details: payload,
      };
    },
  };
  const yieldTool = {
    name: "stardew_yield_turn",
    label: "Yield Stardew Turn",
    description:
      "Structured turn-close signal (zero game side effects): terminate the current turn quietly without writing extra prose or placeholder text. Use whenever no visible reply is needed — after silent observe/action steps or once a `stardew_say` + tool chain completes.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    execute: async () => {
      if (state.activeStep) state.activeStep.yieldCalls.push({});
      const payload = { closed: true, reasonCode: "silent_turn_closed" };
      return {
        content: [{ type: "text", text: "silent_turn_closed" }],
        details: payload,
        terminate: true,
      };
    },
  };
  return { state, sayTool, observeTool, moveTool, yieldTool };
}

export function buildStubIntegration({ identity, createIntegrationActionCatalog, tools }) {
  const integrationId = "say-cadence-probe";
  const defaultPolicy = Object.freeze({ policyVersion: 1, deniedActions: [], deniedFamilies: [] });
  const actionCatalog = createIntegrationActionCatalog([]);
  const module = {
    descriptor: Object.freeze({ integrationId, version: "fixture-v1", toolNamePrefix: "stardew_" }),
    actionCatalog,
    defaultPolicy,
    parsePolicy: (value) => (value && typeof value === "object" ? value : defaultPolicy),
    actorId: () => identity.playerId,
    assertIdentityBinding: (_connection, boundIdentity) => {
      if (boundIdentity.companionId !== identity.companionId) throw new Error("integration_identity_binding_mismatch");
    },
    worldScope: () => null,
    createToolSet: () => ({
      observation: [tools.observeTool, tools.yieldTool],
      actions: [tools.sayTool, tools.moveTool],
      knowledge: [],
    }),
    knowledgeMetadata: () => ({ mounted: false, gameVersion: null, bundleVersion: null }),
    status: () => ({
      connected: true,
      capabilities: [],
      capabilityRevision: 1,
      snapshotRevision: 1,
      latestReceiptState: null,
      latestReasonCode: null,
    }),
    readState: () => ({
      connected: true,
      sessionId: "say_cadence_probe",
      capabilities: [],
      registrations: [],
      capabilityRevision: 1,
      snapshotRevision: 1,
      presentationLocale: "zh-CN",
      activeExecution: null,
      latestReceipt: null,
      latestReasonCode: null,
    }),
    cancelExecution: () => "not_supported",
    parseReceipt: () => null,
    actionIdForToolName: () => null,
    isCancellationTool: () => false,
  };
  return {
    scope: { integrationId },
    executionGate: { executable: true },
    state: { connected: true, catalogRegistrations: [], capabilities: [] },
    module,
  };
}

export function inspectStepMessages(messages, executedSayTexts) {
  const toolCalls = [];
  const thinkingParts = [];
  const assistantTurns = [];
  const plainTexts = [];
  for (const message of messages) {
    const parts = Array.isArray(message?.content) ? message.content : [];
    let thinking = "";
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "thinking" && typeof part.thinking === "string") thinking += part.thinking;
      if (part.type === "text" && typeof part.text === "string") {
        const trimmed = part.text.trim();
        if (trimmed.length > 0) plainTexts.push(trimmed);
      }
      if (part.type === "toolCall") {
        toolCalls.push({
          name: typeof part.name === "string" ? part.name : "",
          arguments: part.arguments && typeof part.arguments === "object" ? part.arguments : {},
        });
      }
    }
    if (thinking.length > 0) {
      thinkingParts.push(thinking);
      assistantTurns.push({ thinking, selfCensor: isSelfCensorThinking(thinking) });
    }
  }
  const thinkingText = thinkingParts.join("\n");
  const sayCalls = toolCalls.filter((call) => call.name === "stardew_say");
  const argumentSayTexts = sayCalls
    .map((call) => (typeof call.arguments?.text === "string" ? call.arguments.text.trim() : ""))
    .filter((text) => text.length > 0);
  const toolSayTexts = executedSayTexts.length > 0 ? [...executedSayTexts] : argumentSayTexts;
  const sayCallCount = executedSayTexts.length > 0 ? executedSayTexts.length : sayCalls.length;
  const sayTexts = [...toolSayTexts];
  for (const plain of plainTexts) {
    if (!toolSayTexts.includes(plain)) sayTexts.push(plain);
  }
  const hasToolSay = sayCallCount > 0;
  const hasPlainSay = plainTexts.some((plain) => !toolSayTexts.includes(plain));
  const sayChannel = hasToolSay && hasPlainSay ? "both" : hasToolSay ? "tool" : hasPlainSay ? "text" : "silent";
  const selfCensorThinkingTurns = assistantTurns.filter((turn) => turn.selfCensor).length;
  return {
    toolCalls,
    thinking: thinkingText,
    selfCensor: isSelfCensorThinking(thinkingText),
    selfCensorThinkingTurns,
    thinkingQuotes: isSelfCensorThinking(thinkingText) ? extractRuleMentionsFromThinking(thinkingText) : [],
    assistantTurns,
    sayCallCount,
    sayTexts,
    plainTexts,
    sayChannel,
  };
}

async function runWindow(deps, sampleIdx, armName, arm, window) {
  const root = await mkdtemp(join(tmpdir(), `gb-say-cadence-${window.id}-s${sampleIdx}-${armName}-`));
  let runtime = null;
  let off = null;
  try {
    const identity = {
      continuityId: `say_cadence_${window.id}_${sampleIdx}_${armName}`,
      playerId: "say_cadence_player",
      saveId: "say_cadence_save",
      worldId: "say_cadence_world",
      companionId: "say_cadence_amber",
    };
    await deps.seedDefaultCompanionIntoFreshRuntimeRoot(identity, root);
    const paths = deps.resolveRuntimePaths(identity, root);
    await mkdir(paths.runtimeCwd, { recursive: true });
    const playerName = deps.playerName ?? "葡萄";
    const resolvedPresetRaw = arm.raw.replaceAll("{{user}}", playerName).replaceAll("{{char}}", "琥珀");
    await writeFile(join(paths.runtimeCwd, "preset.json"), resolvedPresetRaw);
    const tailBlock = renderPresetTailForPlayer(arm.document, playerName);

    const tools = createStubTools();
    const integration = buildStubIntegration({
      identity,
      createIntegrationActionCatalog: deps.createIntegrationActionCatalog,
      tools,
    });
    runtime = await deps.createCompanionRuntime(
      identity,
      root,
      integration,
      { ...deps.DEFAULT_COMPANION_MODEL_CONFIG, thinkingLevel: deps.thinkingLevel },
      undefined,
      undefined,
      false,
      undefined,
      `say_cadence_${window.id}_s${sampleIdx}_${armName}`,
      undefined,
      "game",
    );
    const steps = [];
    let currentStep = null;
    off = runtime.session.subscribe((event) => {
      if (event.type === "message_end" && event.message?.role === "assistant" && currentStep !== null) {
        currentStep.messages.push(event.message);
      }
    });
    let runError = null;
    for (const step of window.steps) {
      const stepState = {
        id: step.id,
        cadenceClass: step.cadenceClass,
        worldState: step.worldState,
        messages: [],
        executedSayTexts: [],
        observeCalls: [],
        moveCalls: [],
        yieldCalls: [],
      };
      tools.state.activeStep = stepState;
      currentStep = stepState;
      try {
        const promptText = tailBlock.length > 0 ? `${step.worldState}\n\n${tailBlock}` : step.worldState;
        await runtime.session.prompt(promptText);
      } catch (error) {
        runError = error instanceof Error ? error.message : String(error);
      } finally {
        tools.state.activeStep = null;
        currentStep = null;
      }
      const inspected = inspectStepMessages(stepState.messages, stepState.executedSayTexts);
      steps.push({
        id: step.id,
        cadenceClass: step.cadenceClass,
        said: inspected.sayTexts.length > 0,
        sayChannel: inspected.sayChannel,
        sayCallCount: inspected.sayCallCount,
        sayTexts: inspected.sayTexts,
        plainTexts: inspected.plainTexts,
        toolCalls: inspected.toolCalls,
        observeCallCount: stepState.observeCalls.length,
        moveCallCount: stepState.moveCalls.length,
        yieldCallCount: stepState.yieldCalls.length,
        thinking: inspected.thinking,
        selfCensor: inspected.selfCensor,
        selfCensorThinkingTurns: inspected.selfCensorThinkingTurns,
        thinkingQuotes: inspected.thinkingQuotes,
        assistantTurns: inspected.assistantTurns,
        error: runError,
      });
      if (runError !== null) break;
    }
    return {
      sample: sampleIdx,
      arm: armName,
      windowId: window.id,
      kind: window.kind,
      steps,
      selfCensorThinkingTurns: steps.reduce((total, step) => total + step.selfCensorThinkingTurns, 0),
      error: runError,
    };
  } finally {
    if (off !== null) off();
    if (runtime !== null) runtime.session.dispose();
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function writeJsonAndExit(payload, exitCode = 0) {
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  await new Promise((resolveWrite) => {
    process.stdout.write(text, resolveWrite);
  });
  process.exit(exitCode);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (!(opts.presetA && opts.presetB)) throw new Error("both_preset_a_and_preset_b_required");
  const { fixture, sha256: fixtureSha256 } = loadSayCadenceFixture(opts.fixture);
  const armA = loadPresetSpec(opts.presetA);
  const armB = loadPresetSpec(opts.presetB);
  assertSha256("fixture", fixtureSha256);
  assertSha256("armA", armA.sha256);
  assertSha256("armB", armB.sha256);
  const schedule = buildSchedule(opts.samples, opts.order);

  if (opts.dryRun) {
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
      concurrency: opts.concurrency,
      toolSeam: "createCompanionRuntime integration GameIntegrationAdapter.createToolSet stub tools",
      stubTools: STUB_TOOL_NAMES,
      windows: fixture.windows.map((window) => ({
        id: window.id,
        kind: window.kind,
        steps: window.steps.map((step) => ({
          id: step.id,
          cadenceClass: step.cadenceClass,
          partnerFollow: step.partnerFollow === true,
          worldStateBytes: Buffer.byteLength(step.worldState, "utf8"),
          hasPartnerDynamics: /同伴动态/u.test(step.worldState),
        })),
      })),
      schedule,
    };
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  const [
    { createCompanionRuntime, DEFAULT_COMPANION_MODEL_CONFIG, resolveRuntimePaths },
    { seedDefaultCompanionIntoFreshRuntimeRoot },
    { createIntegrationActionCatalog },
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
  ] = await Promise.all([
    loadHostTestModule("runtime.js"),
    loadHostTestModule("tavern/default-companion-seed.js"),
    loadHostTestModule("game-integration-adapter.js"),
    loadHostTestModule("path-lock.js"),
    loadHostTestModule("windows-stale-lock-reclaimer/index.js"),
  ]);
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
  const deps = {
    createCompanionRuntime,
    DEFAULT_COMPANION_MODEL_CONFIG,
    resolveRuntimePaths,
    seedDefaultCompanionIntoFreshRuntimeRoot,
    createIntegrationActionCatalog,
    thinkingLevel: DEFAULT_COMPANION_MODEL_CONFIG.thinkingLevel,
    playerName: typeof fixture.playerName === "string" && fixture.playerName.length > 0 ? fixture.playerName : "葡萄",
  };

  const recordsByArm = { A: [], B: [] };
  const checkpointMeta = {
    schema: fixture.schema,
    fixtureSha256,
    armASha256: armA.sha256,
    armBSha256: armB.sha256,
    order: opts.order,
  };
  const completedByKey = new Map();
  if (opts.checkpoint !== null) {
    for (const record of loadCadenceCheckpoint(opts.checkpoint, checkpointMeta)) {
      const key = checkpointRecordKey(record.sample, record.arm, record.windowId);
      if (!completedByKey.has(key)) {
        completedByKey.set(key, record);
        if (record.arm === "A" || record.arm === "B") recordsByArm[record.arm].push(record);
      }
    }
    if (completedByKey.size > 0) {
      process.stderr.write(`[checkpoint] resumed ${completedByKey.size} completed window(s) from ${opts.checkpoint}\n`);
    }
  }
  const pendingTasks = [];
  const windowIndexById = new Map(fixture.windows.map((window, index) => [window.id, index]));
  for (let sampleIdx = 1; sampleIdx <= opts.samples; sampleIdx += 1) {
    for (const armName of armOrderFor(opts.order, sampleIdx)) {
      const arm = armName === "A" ? armA : armB;
      for (const window of fixture.windows) {
        const key = checkpointRecordKey(sampleIdx, armName, window.id);
        if (!completedByKey.has(key)) pendingTasks.push({ sampleIdx, armName, arm, window, key });
      }
    }
  }
  const totalTasks = opts.samples * 2 * fixture.windows.length;
  let nextTaskIndex = 0;
  let checkpointWriteChain = Promise.resolve();
  const workerCount = Math.min(opts.concurrency, Math.max(1, pendingTasks.length));
  const runWorker = async () => {
    while (nextTaskIndex < pendingTasks.length) {
      const task = pendingTasks[nextTaskIndex];
      nextTaskIndex += 1;
      const record = await runWindow(deps, task.sampleIdx, task.armName, task.arm, task.window);
      completedByKey.set(task.key, record);
      recordsByArm[task.armName].push(record);
      if (opts.checkpoint !== null) {
        const snapshot = [...recordsByArm.A, ...recordsByArm.B];
        checkpointWriteChain = checkpointWriteChain.then(() =>
          saveCadenceCheckpoint(opts.checkpoint, checkpointMeta, snapshot),
        );
        await checkpointWriteChain;
      }
      process.stderr.write(`[progress] completed ${task.key} (${completedByKey.size}/${totalTasks})\n`);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  const sortRecords = (list) =>
    list.sort(
      (left, right) =>
        left.sample - right.sample ||
        (windowIndexById.get(left.windowId) ?? 0) - (windowIndexById.get(right.windowId) ?? 0),
    );
  sortRecords(recordsByArm.A);
  sortRecords(recordsByArm.B);
  const summaryA = summarizeCadence(recordsByArm.A);
  const summaryB = summarizeCadence(recordsByArm.B);
  const delta = (a, b) => Number((b - a).toFixed(4));
  const report = {
    schema: fixture.schema,
    fixtureSha256,
    armASha256: armA.sha256,
    armBSha256: armB.sha256,
    samples: opts.samples,
    order: opts.order,
    toolSeam: "createCompanionRuntime integration GameIntegrationAdapter.createToolSet stub tools",
    stubTools: STUB_TOOL_NAMES,
    summary: {
      A: summaryA,
      B: summaryB,
      deltas: {
        midWorkSayRate: delta(summaryA.midWorkSayRate, summaryB.midWorkSayRate),
        tripEndShareRate: delta(summaryA.tripEndShareRate, summaryB.tripEndShareRate),
        followAckRate: delta(summaryA.followAckRate, summaryB.followAckRate),
        selfCensorInThinking: summaryB.selfCensorInThinking - summaryA.selfCensorInThinking,
      },
    },
    sideBySide: buildSideBySide(recordsByArm.A, recordsByArm.B),
    records: [...recordsByArm.A, ...recordsByArm.B],
  };
  await writeJsonAndExit(report, 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
