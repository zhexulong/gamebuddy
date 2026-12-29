import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ActionRegistration, Snapshot } from "./bridge/protocol.js";
import { type CompiledPlan, compilePlanScript, planActionsFromRegistrations } from "./tools/body-program-script.js";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SURFACE_PATH = resolve(
  REPO_ROOT,
  "integrations/stardew/action-development/contracts/generated/action-surface.v1.json",
);
const CORE_TEST_PROJECT = resolve(
  REPO_ROOT,
  "integrations/stardew/tests/GameBuddy.Stardew.Core.Tests/GameBuddy.Stardew.Core.Tests.csproj",
);
const JOURNAL_TEST =
  "FullyQualifiedName=GameBuddy.Stardew.Core.Tests.WateringCanDependencyJournalGateTests.CompiledRefillFailureSkipsDownstreamWaterConsumers";
const WATER_EFFECT_SUBJECT = "watering_can_water";
const DOTNET_BUDGET_MS = 120_000;
const STDIO_DRAIN_MS = 5_000;

type SurfaceAction = Readonly<{
  actionId: string;
  lifecycle: string;
  kind: string;
  argumentSchema?: Readonly<Record<string, { type: string; resolvedAtExecution?: boolean }>>;
  outputFacts?: Readonly<Record<string, string>>;
  resourceTemplate?: Readonly<{ claims: readonly Readonly<{ key: string; value: string }>[] }>;
  targetFamily?: string;
  approach?: Readonly<{ relation: string; withinTiles?: number }>;
  effects?: Readonly<{
    declared: readonly Readonly<{
      class: "moves_actor" | "requires_place" | "produces" | "consumes";
      subject: string;
      observedBy: string;
    }>[];
    none?: string;
  }>;
}>;

const SURFACE = (JSON.parse(await readFile(SURFACE_PATH, "utf8")) as { actions: readonly SurfaceAction[] }).actions;
const CONSUMERS = SURFACE.filter((action) =>
  (action.effects?.declared ?? []).some(
    (effect) => effect.class === "consumes" && effect.subject === WATER_EFFECT_SUBJECT,
  ),
);

function registrationOf(action: SurfaceAction): ActionRegistration {
  return Object.freeze({
    actionId: action.actionId,
    familyId: "fixture_family",
    identityVersion: 1,
    lifecycle: action.lifecycle as ActionRegistration["lifecycle"],
    kind: action.kind as ActionRegistration["kind"],
    ...(action.argumentSchema === undefined
      ? {}
      : {
          descriptor: {
            argumentSchema: action.argumentSchema,
            outputFacts: action.outputFacts ?? {},
            ...(action.resourceTemplate === undefined ? {} : { resourceTemplate: action.resourceTemplate }),
            ...(action.targetFamily === undefined ? {} : { targetFamily: action.targetFamily }),
            ...(action.approach === undefined ? {} : { approach: action.approach }),
            ...(action.effects === undefined ? {} : { effects: action.effects }),
          },
        }),
  });
}

const REGISTRATIONS = SURFACE.map(registrationOf);
const ACTIONS = planActionsFromRegistrations(REGISTRATIONS);
const PACKABLE_WATER_ACTION_ID = "water_crop_packable_fixture";
const PACKABLE_SOURCE = SURFACE.find((action) => action.actionId === "water_crop");
assert.ok(PACKABLE_SOURCE?.argumentSchema, "the published water_crop declaration carries a charged rectangle schema");
const PACKABLE_DECLARATION: SurfaceAction = {
  ...PACKABLE_SOURCE,
  actionId: PACKABLE_WATER_ACTION_ID,
  argumentSchema: Object.fromEntries(
    Object.entries(PACKABLE_SOURCE.argumentSchema).filter(([name]) => name !== "expectedTargetId"),
  ),
};
const PACKABLE_ACTIONS = planActionsFromRegistrations([...REGISTRATIONS, registrationOf(PACKABLE_DECLARATION)]);

const ALL_IDS = ["refill_watering_can", ...CONSUMERS.map((action) => action.actionId), PACKABLE_WATER_ACTION_ID];

function targetIdFor(actionId: string): string {
  if (actionId === "water_pet_bowl") return "pet_60";
  if (actionId === "water_slime_hutch_trough") return "trough_60";
  return "crop_60";
}

function snapshotFor(extraCrops: readonly Readonly<{ targetId: string; x: number; y: number }>[] = []): Snapshot {
  const crop = (targetId: string, x: number, y: number) => ({
    targetId,
    x,
    y,
    cropId: "spring_onion",
    displayName: "Parsnip",
    watered: false,
  });
  return {
    revision: 11,
    location: "Farm",
    tile: { x: 10, y: 10 },
    discoveryRadius: 40,
    stamina: 100,
    health: 100,
    actionable: true,
    exhausted: false,
    capabilities: [],
    catalogRevision: 1,
    enabledActionIds: ALL_IDS,
    presentationLocale: "en-US",
    timeOfDay: 600,
    dayOfMonth: 1,
    seasonIndex: 0,
    year: 1,
    weather: "sunny",
    toolSlots: [{ slot: 4, label: "Watering Can", category: "watering_can", upgradeLevel: 3 }],
    wateringCanFacts: [{ slot: 4, water: 0, max: 200 }],
    cropTargets: [crop("crop_60", 60, 18), ...extraCrops],
    petBowlTargets: [{ targetId: "pet_60", x: 60, y: 18 }],
    slimeHutchTroughTargets: [{ targetId: "trough_60", x: 60, y: 18 }],
    refillWateringCanTargets: [{ targetId: "refill_1", x: 60, y: 20 }],
  } as unknown as Snapshot;
}

function consumerArguments(action: SurfaceAction): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const name of Object.keys(action.argumentSchema ?? {})) {
    if (name === "x") args.x = 60;
    else if (name === "y") args.y = 18;
    else if (name === "expectedTargetId") args.expectedTargetId = targetIdFor(action.actionId);
    else if (name === "charge") args.charge = 0;
    else if (name === "slot") args.slot = 4;
  }
  return args;
}

function compile(
  script: string,
  snapshot: Snapshot,
  actions: readonly ReturnType<typeof planActionsFromRegistrations>[number][] = ACTIONS,
): CompiledPlan {
  return compilePlanScript({ script }, { snapshot, actions });
}

function refusalOf(plan: CompiledPlan): string {
  return plan.status === "refused" ? plan.reasonCode : plan.status;
}

function compiledOrFail(plan: CompiledPlan): Extract<CompiledPlan, { program: unknown }> {
  if (plan.status === "refused") throw new Error(`compile refused: ${plan.reasonCode}`);
  return plan;
}

test("every published water consumer depends on the refill before it", () => {
  assert.ok(CONSUMERS.length > 0, "the published surface must declare at least one water-consuming action");
  const violations: string[] = [];
  for (const action of CONSUMERS) {
    const script =
      'builder.refill_watering_can({ x: 60, y: 20, slot: 4, expectedTargetId: "refill_1" });\n' +
      `builder.${action.actionId}(${JSON.stringify(consumerArguments(action))});`;
    const plan = compile(script, snapshotFor());
    if (plan.status === "refused") {
      violations.push(`${action.actionId}: compile refused ${plan.reasonCode}`);
      continue;
    }
    const refill = plan.program.nodes.find((node) => node.actionId === "refill_watering_can");
    const consumer = plan.program.nodes.find((node) => node.actionId === action.actionId);
    if (refill === undefined || consumer === undefined) {
      violations.push(`${action.actionId}: missing refill or consumer node`);
      continue;
    }
    if (!consumer.dependsOn.includes(refill.nodeId))
      violations.push(
        `${action.actionId}: dependsOn=${consumer.dependsOn.join(",")} does not include ${refill.nodeId}`,
      );
  }
  process.stderr.write(`water dependency action families examined ${String(CONSUMERS.length)}\n`);
  assert.deepEqual(violations, [], violations.join("\n"));
});

test("packing and reordering a powered watered rectangle preserves the refill dependency on every covering use", () => {
  const extra = [];
  for (let x = 60; x <= 62; x += 1)
    for (let y = 18; y <= 20; y += 1)
      if (x !== 60 || y !== 18) extra.push({ targetId: `crop_${String(x)}_${String(y)}`, x, y });
  const calls = [
    'builder.refill_watering_can({ x: 60, y: 20, slot: 4, expectedTargetId: "refill_1" });',
    `for (let x = 60; x <= 62; x += 1) for (let y = 18; y <= 20; y += 1) builder.${PACKABLE_WATER_ACTION_ID}({ x, y, charge: 3 });`,
  ].join("\n");
  const plan = compiledOrFail(compile(calls, snapshotFor(extra), PACKABLE_ACTIONS));
  assert.equal(refusalOf(plan), "compiled");
  const nodes = plan.program.nodes;
  const refill = nodes.find((node) => node.actionId === "refill_watering_can");
  assert.ok(refill, "the refill node exists");
  const waterNodes = nodes.filter((node) => node.actionId === PACKABLE_WATER_ACTION_ID);
  assert.ok(waterNodes.length > 0, "covering water uses exist");
  assert.ok(
    nodes.length < 10,
    `the 3x3 rectangle packed into fewer uses than nine authored calls: ${String(nodes.length)}`,
  );
  for (const node of waterNodes) {
    assert.ok(
      node.dependsOn.includes(refill.nodeId),
      `${node.nodeId} packed use must depend on ${refill.nodeId}, got dependsOn=${node.dependsOn.join(",")}`,
    );
  }
});

test("a compiled refill failure through OpenBodyProgramJournalAuthority skips every downstream water consumer", async () => {
  const script =
    'builder.refill_watering_can({ x: 60, y: 20, slot: 4, expectedTargetId: "refill_1" });\n' +
    "builder.water_crop({ x: 60, y: 18, charge: 0 });\n" +
    "builder.water_crop({ x: 63, y: 18, charge: 0 });";
  const plan = compiledOrFail(compile(script, snapshotFor([{ targetId: "crop_63", x: 63, y: 18 }])));
  assert.equal(refusalOf(plan), "compiled");
  const usedIds = new Set(plan.program.nodes.map((node) => node.actionId));
  const actions = SURFACE.filter((action) => usedIds.has(action.actionId)).map((action) => ({
    actionId: action.actionId,
    arguments: Object.entries(action.argumentSchema ?? {}).map(([name, declared]) => ({
      name,
      kind: declared.type,
      resolvedAtExecution: declared.resolvedAtExecution === true,
    })),
    claims: action.resourceTemplate?.claims ?? [],
  }));
  const nodes = plan.program.nodes.map((node) => ({
    nodeId: node.nodeId,
    actionId: node.actionId,
    arguments: Object.fromEntries(
      Object.entries(node.arguments).map(([name, value]) => [
        name,
        { type: value.type, canonicalValue: "canonicalValue" in value ? value.canonicalValue : null },
      ]),
    ),
    dependsOn: [...node.dependsOn],
    orderedAfter: [...(node.orderedAfter ?? [])],
  }));
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-water-dependency-"));
  const inputPath = join(root, "compiled-water-program.json");
  try {
    await writeFile(inputPath, JSON.stringify({ actions, nodes }), "utf8");
    await runJournalTest(inputPath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function runJournalTest(inputPath: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("dotnet", ["test", CORE_TEST_PROJECT, "--filter", JOURNAL_TEST, "--no-restore"], {
      cwd: REPO_ROOT,
      env: { ...process.env, GAMEBUDDY_WATER_DEPENDENCY_PROGRAM: inputPath },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const collect = (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size <= 256 * 1024) chunks.push(chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const failure = (detail: string, code: number | null, signal: NodeJS.Signals | null) => {
      const output = Buffer.concat(chunks).toString("utf8");
      return new Error(
        `water dependency journal gate failed (code=${String(code)}, signal=${String(signal)})${detail}: ${output}`,
      );
    };
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (drain !== undefined) clearTimeout(drain);
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (error === undefined) resolvePromise();
      else reject(error);
    };
    timer = setTimeout(() => {
      child.kill();
      settle(new Error(`water dependency journal gate exceeded ${String(DOTNET_BUDGET_MS)}ms`));
    }, DOTNET_BUDGET_MS);
    child.once("error", (error) => settle(error));
    child.once("exit", (code, signal) => {
      drain = setTimeout(() => settle(failure(" (stdio stayed open after exit)", code, signal)), STDIO_DRAIN_MS);
    });
    child.once("close", (code, signal) => {
      if (code === 0 && signal === null) settle();
      else settle(failure("", code, signal));
    });
  });
}
