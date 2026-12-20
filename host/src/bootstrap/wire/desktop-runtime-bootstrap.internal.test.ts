import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { driveGuardianRecoveryConversation, MAX_GUARDIAN_WIRE_BYTES } from "./desktop-runtime-bootstrap.internal.js";
import type {
  DesktopGuardianRecovery,
  DesktopGuardianRecoveryTransport,
  GuardianRecoveryRole,
} from "../../containment/auth/desktop-guardian-session.internal.js";
import { ContainmentRoleAlreadyContainedError } from "../../containment/runtime/contract/game-runtime.js";
import { openRecoverableStardewBootstrapOwner } from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import { bindWindowsStaleLockReclaimer } from "../../path-lock.js";
import { createTestWindowsStaleLockReclaimer } from "../../windows-stale-lock-reclaimer/index.test-support.js";
import { assertStatementOrder, functionBody } from "../../test-support/function-body-order.test-support.js";
import { readSourceShape } from "../../test-support/source-shape.test-support.js";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = findPackageRoot(sourceDirectory);
const sourceRoot = resolve(packageRoot, "src");
const compiledRoot = resolve(sourceDirectory, "..", "..");
const nodeExecutable = process.env.GAMEBUDDY_HOST_TEST_NODE ?? process.execPath;
const CHILD_SETTLE_TIMEOUT_MS = 20_000;

function compiledArtifact(...segments: readonly string[]): string {
  const path = resolve(compiledRoot, ...segments);
  if (!existsSync(path)) throw new Error(`wire_fixture_compiled_artifact_missing:${path}`);
  return path;
}

const bootstrapSchema = "gamebuddy-desktop-host-bootstrap/v1";
const statusSchema = "gamebuddy-desktop-host-bootstrap-status/v1";
const bootstrapStages = [
  "bootstrap-frame",
  "root-layout",
  "voice-surface",
  "deployment-manifest",
  "companion-mod",
  "companion-mod-current",
  "provisioning",
] as const;

function schemaOf(line: string): string | undefined {
  try {
    const value = JSON.parse(line) as { schema?: unknown };
    return typeof value.schema === "string" ? value.schema : undefined;
  } catch {
    return undefined;
  }
}

const wireFixtureWorkerSource = `import { mock } from "node:test";
const fixture = JSON.parse(process.env.GAMEBUDDY_WIRE_FIXTURE);
const scenario = fixture.scenario;
if (scenario === "ack-write-failure") {
  process.stdout.end = () => {
    process.nextTick(() => process.stdout.emit("error", new Error("ack_write_failed")));
    return process.stdout;
  };
}
async function prepareDesktopHostLaunch() {
  return Object.freeze({ stage: "companion-mod", outcome: fixture.modOutcome ?? "companion-mod-current" });
}
const cleanExitReason = Object.freeze({ schema: "gamebuddy-desktop-host-exit/v1", outcome: "clean", reason: "clean_exit", steps: [] });
async function createDesktopProductComposition(_rootLayoutCapability, input) {
  if (fixture.scenario === "composition-failure") throw new Error("composition_construction_failed");
  process.stderr.write("wire_assembly_surface:" + (input?.surface === undefined ? "default" : input.surface) + "\\n");
  input?.publishLaunchUrl?.("http://127.0.0.1:4444/#profile=reference&boot=fixture");
  process.stderr.write("wire_publish_ready:called\\n");
  return { async close() { return cleanExitReason; } };
}
await mock.module(fixture.compositionUrl, { namedExports: { createDesktopProductComposition, prepareDesktopHostLaunch } });
const { runDesktopHostBootstrap } = await import(fixture.bootstrapUrl);
try {
  await runDesktopHostBootstrap(fixture.moduleDirectory);
} catch (error) {
  process.stderr.write(String(error instanceof Error ? error.message : error) + "\\n");
  process.exitCode = 1;
}
`;

type WireFixtureResult = Readonly<{
  acknowledgement: string | undefined;
  lines: readonly string[];
  statuses: readonly string[];
  stderr: string;
  messages: readonly Record<string, unknown>[];
  exitCode: number | null;
  exitCodeWhileServing: number | null;
}>;

async function runWireFixture(
  scenario:
    | "success"
    | "readiness-publication"
    | "composition-failure"
    | "ack-write-failure"
    | "invalid-surface"
    | "invalid-nonce",
  options: Readonly<{
    surface?: string;
    nonceSha256?: string;
    modOutcome?: string;
    inboundMessage?: boolean;
  }> = {},
): Promise<WireFixtureResult> {
  const fixtureRoot = await mkdtemp(join(await realpath(tmpdir()), "gamebuddy-wire-"));
  const bootstrapId = "d".repeat(64);
  const rootLayout = {
    schema: "gamebuddy-windows-root-layout/v1",
    programRoot: join(fixtureRoot, "Programs", "GameBuddy"),
    dataRoot: join(fixtureRoot, "GameBuddy", "data"),
    operationalRoot: join(fixtureRoot, "GameBuddy", "operational"),
    presentationRoot: join(fixtureRoot, "GameBuddy", "presentation"),
  };
  const moduleDirectory = join(rootLayout.programRoot, "generation");
  let worker: ReturnType<typeof spawn> | undefined;
  try {
    await Promise.all(
      [moduleDirectory, rootLayout.dataRoot, rootLayout.operationalRoot, rootLayout.presentationRoot].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    await mkdir(join(moduleDirectory, "bootstrap", "wire"), { recursive: true });
    await writeFile(
      join(moduleDirectory, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.js"),
      await readFile(compiledArtifact("bootstrap", "wire", "desktop-runtime-bootstrap.internal.js")),
    );
    await cp(compiledArtifact("windows-reparse-inspector"), join(moduleDirectory, "windows-reparse-inspector-real"), {
      recursive: true,
    });
    await mkdir(join(moduleDirectory, "windows-reparse-inspector"), { recursive: true });
    await writeFile(
      join(moduleDirectory, "windows-reparse-inspector", "index.js"),
      `import {
  createPublishedWindowsReparseInspector,
  inspectWindowsPathIdentityChain,
  inspectWindowsPathSecurity as inspectRealSecurity,
} from "../windows-reparse-inspector-real/index.js";
export { createPublishedWindowsReparseInspector, inspectWindowsPathIdentityChain };
export async function inspectWindowsPathSecurity(capability, absolutePath) {
  const security = await inspectRealSecurity(capability, absolutePath);
  return Object.freeze({ ...security, currentUserOwner: true });
}
`,
    );
    await cp(compiledArtifact("strict-json-reader.js"), join(moduleDirectory, "strict-json-reader.js"));
    await cp(
      compiledArtifact("composition", "desktop-host-reclamation.js"),
      join(moduleDirectory, "composition", "desktop-host-reclamation.js"),
    );
    await cp(
      compiledArtifact("bootstrap", "wire", "desktop-host-exit-record.internal.js"),
      join(moduleDirectory, "bootstrap", "wire", "desktop-host-exit-record.internal.js"),
    );
    await cp(
      compiledArtifact("containment", "runtime", "contract", "game-runtime.js"),
      join(moduleDirectory, "containment", "runtime", "contract", "game-runtime.js"),
    );
    await cp(
      compiledArtifact("containment", "auth", "desktop-guardian-session.internal.js"),
      join(moduleDirectory, "containment", "auth", "desktop-guardian-session.internal.js"),
    );
    await cp(compiledArtifact("deployment-manifest.js"), join(moduleDirectory, "deployment-manifest.js"));
    await cp(
      compiledArtifact("deployment-principal.generated.js"),
      join(moduleDirectory, "deployment-principal.generated.js"),
    );
    await cp(
      compiledArtifact("desktop-presentation-handoff.internal.js"),
      join(moduleDirectory, "desktop-presentation-handoff.internal.js"),
    );
    await mkdir(join(moduleDirectory, "composition"), { recursive: true });
    await writeFile(
      join(moduleDirectory, "composition", "desktop-host-composition.js"),
      "export async function prepareDesktopHostLaunch() { throw new Error('wire_fixture_stub_unused'); }\nexport async function createDesktopProductComposition() { throw new Error('wire_fixture_stub_unused'); }\n",
    );
    await writeFile(
      join(moduleDirectory, "voice-bootstrap.js"),
      'export async function connectHealthyVoiceGateway() { throw new Error("wire_fixture_voice_stub_unused"); }\nexport async function connectHealthyVoiceGatewayWith() { throw new Error("wire_fixture_voice_stub_unused"); }\n',
    );
    const manifestPath = join(fixtureRoot, "deployment-manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify({
        schemaVersion: 2,
        topology: "independent_chat_and_game_surfaces",
        runtimeRoot: fixtureRoot,
        principal: { continuityId: "continuity-wire", companionId: "companion-wire", playerId: "player-wire" },
        bootstrapOperationId: "bootstrap-wire",
        authorityGeneration: 1,
      })}\n`,
    );
    await cp(
      resolve(packageRoot, "native", "windows-reparse-inspector", ".dist", "win-x64"),
      join(moduleDirectory, "native", "windows-reparse-inspector", "win-x64"),
      { recursive: true },
    );
    const workerPath = join(fixtureRoot, "wire-fixture-worker.mjs");
    await writeFile(workerPath, wireFixtureWorkerSource);
    const wireFixture = {
      scenario,
      moduleDirectory,
      bootstrapUrl: pathToFileURL(join(moduleDirectory, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.js"))
        .href,
      compositionUrl: pathToFileURL(join(moduleDirectory, "composition", "desktop-host-composition.js")).href,
      modOutcome: options.modOutcome,
    };
    worker = spawn(nodeExecutable, ["--experimental-test-module-mocks", workerPath], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        GAMEBUDDY_WIRE_FIXTURE: JSON.stringify(wireFixture),
        LOCALAPPDATA: fixtureRoot,
        GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST: manifestPath,
        ...(options.surface === undefined ? {} : { GAMEBUDDY_HOST_SURFACE: options.surface }),
        ...(options.nonceSha256 === undefined
          ? {}
          : { GAMEBUDDY_TAVERN_NARRATIVE_GATE_NONCE_SHA256: options.nonceSha256 }),
      },
    });
    const messages: Record<string, unknown>[] = [];
    worker.on("message", (message: unknown) => {
      messages.push(message as Record<string, unknown>);
    });
    let stdout = "";
    let stderr = "";
    const lines: string[] = [];
    const statuses: string[] = [];
    let acknowledgement: string | undefined;
    worker.stderr!.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const ackOrExit = new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => rejectDone(new Error(`wire_fixture_timeout:${scenario}:${stderr}`)), 20_000);
      const check = () => {
        if (acknowledgement !== undefined || worker?.exitCode !== null) {
          clearTimeout(timer);
          resolveDone();
        }
      };
      worker!.stdout!.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        for (;;) {
          const newline = stdout.indexOf("\n");
          if (newline < 0) break;
          const line = stdout.slice(0, newline);
          stdout = stdout.slice(newline + 1);
          if (line.trim().length === 0) continue;
          lines.push(line);
          if (schemaOf(line) === statusSchema) {
            statuses.push(line);
            continue;
          }
          acknowledgement = line;
        }
        check();
      });
      worker!.once("error", rejectDone);
      worker!.once("close", check);
    });
    const frame = {
      schema: bootstrapSchema,
      protocolVersion: 1,
      bootstrapId,
      generation: "g-wire",
      inventoryDigest: "e".repeat(64),
      runtimeAdmissionSha256: "f".repeat(64),
      rootLayout,
    };
    worker.stdin!.write(`${JSON.stringify(frame)}\n`);
    await ackOrExit;
    let exitCodeWhileServing: number | null = null;
    if (acknowledgement !== undefined) {
      if (options.inboundMessage === true) {
        worker.send({ not: "an-order" });
        await new Promise((resolveWait) => setTimeout(resolveWait, 300));
        exitCodeWhileServing = worker.exitCode;
      }
      if (!worker.stdin!.destroyed) worker.stdin!.end();
    }
    if (worker.exitCode === null) {
      await new Promise<void>((resolveDone) => {
        const timer = setTimeout(() => {
          worker?.kill("SIGTERM");
          resolveDone();
        }, CHILD_SETTLE_TIMEOUT_MS);
        worker!.once("close", () => {
          clearTimeout(timer);
          resolveDone();
        });
      });
    }
    return {
      acknowledgement,
      lines,
      statuses,
      stderr,
      messages,
      exitCode: worker.exitCode,
      exitCodeWhileServing,
    };
  } finally {
    if (worker !== undefined && worker.exitCode === null) {
      worker.kill("SIGTERM");
      await new Promise<void>((resolveDone) => {
        const timer = setTimeout(resolveDone, 5_000);
        worker!.once("close", () => {
          clearTimeout(timer);
          resolveDone();
        });
      });
    }
    await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("desktop bootstrap helper seeds the composed surface from the Host env seam and publishes the launch URL", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  for (const surface of ["composed-reference-game", "chat-only", "management"]) {
    const result = await runWireFixture("success", { surface });
    assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
    assert.match(result.stderr, new RegExp(`wire_assembly_surface:${surface}\\n`));
  }
  const defaulted = await runWireFixture("success");
  assert.equal(JSON.parse(defaulted.acknowledgement!).status, "accepted");
  assert.match(defaulted.stderr, /wire_assembly_surface:default\n/);
  assert.match(defaulted.stderr, /wire_publish_ready:called\n/);
});

test("desktop bootstrap helper announces its bounded status stages before exactly one acknowledgement and nothing else", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const result = await runWireFixture("success");
  assert.equal(schemaOf(result.acknowledgement!), bootstrapSchema);
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.deepEqual(
    Object.keys(JSON.parse(result.acknowledgement!)),
    JSON.parse(
      readFileSync(resolve(packageRoot, "src", "bootstrap", "wire", "desktop-host-bootstrap-ack.keys.json"), "utf8"),
    ),
  );
  assert.deepEqual(
    result.lines.map((line) => schemaOf(line)),
    [...bootstrapStages.map(() => statusSchema), bootstrapSchema],
  );
  assert.deepEqual(
    result.statuses.map((line) => (JSON.parse(line) as { stage: string }).stage),
    [...bootstrapStages],
  );
  for (const [index, line] of result.statuses.entries()) {
    const frame = JSON.parse(line) as Record<string, unknown>;
    assert.deepEqual(Object.keys(frame), ["schema", "protocolVersion", "stage"]);
    assert.equal(frame.schema, statusSchema);
    assert.equal(frame.protocolVersion, 1);
    assert.equal(frame.stage, bootstrapStages[index]);
    assert.match(String(frame.stage), /^[a-z][a-z0-9-]{0,63}$/);
  }
  assert.equal(result.exitCode, 0);
});

test("desktop bootstrap helper publishes the ready frame the declaration beside it states", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const result = await runWireFixture("readiness-publication");
  assert.equal(result.messages.length, 1, "one ready frame, and nothing else, rides the readiness channel");
  assert.equal(result.messages[0]!.schema, "gamebuddy-desktop-composition-ready/v1");
  assert.deepEqual(
    Object.keys(result.messages[0]!),
    JSON.parse(
      readFileSync(resolve(packageRoot, "src", "bootstrap", "wire", "desktop-composition-ready.keys.json"), "utf8"),
    ),
  );
});

test("desktop bootstrap helper names a failed Mod step and still serves the player", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const result = await runWireFixture("success", { modOutcome: "companion-mod-smapi-not-installed" });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  const stages: string[] = [...bootstrapStages];
  stages[stages.indexOf("companion-mod-current")] = "companion-mod-smapi-not-installed";
  assert.deepEqual(
    result.statuses.map((line) => (JSON.parse(line) as { stage: string }).stage),
    stages,
  );
});

test("desktop bootstrap helper fails closed on an invalid composed surface or marker nonce before composition construction", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  for (const [scenario, options, reason] of [
    ["invalid-surface", { surface: "bogus" }, "surface_env_invalid"],
    ["invalid-nonce", { nonceSha256: "not-hex" }, "narrative_gate_nonce_env_invalid"],
  ] as const) {
    const result = await runWireFixture(scenario, options);
    assert.equal(result.acknowledgement, undefined);
    assert.doesNotMatch(result.stderr, /wire_assembly_surface/);
    assert.match(result.stderr, new RegExp(`(?:^|\\n)desktop_runtime_bootstrap_unavailable:${reason}\\n$`));
    assert.equal(result.exitCode, 1);
  }
});

test("desktop bootstrap helper closes its composition when acknowledgement writing fails", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const result = await runWireFixture("ack-write-failure");
  assert.equal(result.acknowledgement, undefined);
  assert.match(result.stderr, /ack_write_failed/);
  assert.equal(result.exitCode, 1);
});

test("desktop bootstrap helper ignores an inbound IPC message and stays up until the owner channel ends", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const result = await runWireFixture("success", { inboundMessage: true });
  assert.equal(result.exitCodeWhileServing, null);
  assert.equal(result.exitCode, 0);
});

test("desktop bootstrap helper remains private and has no entrypoint", async () => {
  const { raw: source, shape: sourceShape } = readSourceShape(
    resolve(sourceRoot, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.ts"),
  );
  assert.equal(MAX_GUARDIAN_WIRE_BYTES, 16_384);
  assert.match(sourceShape, /export async function runDesktopHostBootstrap\(artifactRoot: string\)/);
  assert.doesNotMatch(source, /import\.meta\.main/);
  assert.doesNotMatch(source, /desktop-host-entry.internal.js/);
  assert.match(source, /createDesktopProductCompositionForBootstrap\(\s*rootAuthority,\s*assemblyInput,?\s*\)/);
  assert.match(
    sourceShape,
    /const preparation = await prepareDesktopHostLaunch\(artifactRoot, assemblyInput\.manifest\);/,
  );
  assert.match(sourceShape, /await writeStatus\(preparation\.stage\);/);
  assert.match(sourceShape, /await writeStatus\(preparation\.outcome\);/);
  assert.match(source, /consumeDesktopRootLayoutCapability\(rootAuthority\)/);
  assert.match(source, /GAMEBUDDY_HOST_SURFACE/);
  assert.match(sourceShape, /surface !== "composed-reference-game"/);
  assert.match(source, /GAMEBUDDY_TAVERN_NARRATIVE_GATE_NONCE_SHA256/);
  assert.ok(source.includes("/^[a-f0-9]{64}$/.test(tavernNarrativeGateNonceSha256)"));
  assert.match(source, /gamebuddy-desktop-composition-ready\/v1/);
  assert.match(sourceShape, /typeof process\.send !== "function" \|\| process\.connected !== true\)/);
  assert.doesNotMatch(source, /DesktopGuardianSession\b/);
  assert.doesNotMatch(
    source,
    /createAuthenticatedDesktopGuardianSession|GuardianAttemptSessions|GuardianSessionClient|connectGuardianPipe/,
  );
  assert.doesNotMatch(source, /writeStatus\("guardian-session"\)/);
  assert.doesNotMatch(source, /stardew/);
  assert.match(
    sourceShape,
    /import \{ ContainmentRoleAlreadyContainedError \} from "\.\.\/\.\.\/containment\/runtime\/contract\/game-runtime\.js"/,
  );
  assert.doesNotMatch(source, /role_already_contained/);
  assert.doesNotMatch(source, /stardew-production-lifecycle-coordinator/);
  assert.doesNotMatch(source, /node:child_process/);
  const bootstrapBody = functionBody(source, "runAdmittedHostBootstrap");
  assertStatementOrder(
    bootstrapBody,
    ["createDesktopProductCompositionForBootstrap(", "await writeAcknowledgement(frame)"],
    "the composition must be built before bootstrap readiness is published",
  );
  const factoryBody = functionBody(source, "createDesktopProductCompositionForBootstrap");
  assert.match(factoryBody, /consumeDesktopRootLayoutCapability\(rootAuthority\)/);
  assert.doesNotMatch(bootstrapBody, /consumeDesktopRootLayoutCapability\(/);
  assert.match(sourceShape, /const statusSchema = "gamebuddy-desktop-host-bootstrap-status\/v1"/);
  assert.match(sourceShape, /const statusToken = \/\^\[a-z\]\[a-z0-9-\]\{0,63\}\$\//);
  assert.match(source, /process\.stdout\.end\(acknowledgement/);
  assertStatementOrder(
    bootstrapBody,
    [
      ...["root-layout", "voice-surface", "deployment-manifest"].map((stage) => `await writeStatus("${stage}")`),
      "prepareDesktopHostLaunch(artifactRoot, assemblyInput.manifest)",
      "createDesktopProductCompositionForBootstrap(",
      "await writeAcknowledgement(frame)",
    ],
    "every pre-acknowledgement step must precede the acknowledgement",
  );
  assertStatementOrder(
    functionBody(source, "runDesktopHostBootstrap"),
    [
      'await writeStatus("bootstrap-frame")',
      "const controller = await openDesktopControllerChannel()",
      "await runAdmittedHostBootstrap(artifactRoot, controller)",
    ],
    "the controller channel must be opened before anything reads it, and the admitted body must be the guarded call",
  );
  assert.match(
    functionBody(source, "runDesktopHostBootstrap"),
    /finally\s*\{\s*controller\.close\(\);\s*\}/,
    "the controller channel must be released on every path out of the bootstrap, not only the clean one",
  );
  assert.doesNotMatch(sourceShape, /for \([^)]*\)\s*\{[^}]*writeStatus\(/s);
  assert.doesNotMatch(source, /writeStatus\([^)]*,\s*"/);
  assert.doesNotMatch(sourceShape, /export (function|async function) (mint|create|consume)Desktop/);
  assert.match(sourceShape, /from "\.\.\/\.\.\/composition\/desktop-host-composition\.js"/);
  assert.doesNotMatch(sourceShape, /await import\("\.\.\/\.\.\/composition/);
});

function findPackageRoot(directory: string): string {
  let candidate = directory;
  while (!existsSync(resolve(candidate, "package.json"))) {
    const parent = dirname(candidate);
    if (parent === candidate) throw new Error("desktop_bootstrap_test_package_root_not_found");
    candidate = parent;
  }
  return candidate;
}

/**
 * The recovery conversation is a pure protocol: the five frames, their exact
 * ordinal key order, the four acknowledgement positions and the durable
 * callbacks are asserted against a recording transport, so no socket, named
 * pipe, Windows root layout or production artifact is involved.
 */
const recoveryBinding = Object.freeze({
  bootstrapId: "a".repeat(64),
  generation: "generation-1",
  inventoryDigest: "b".repeat(64),
  runtimeAdmissionSha256: "c".repeat(64),
});
const recoveryCorrelation = Object.freeze({
  guardianInstanceId: "11111111-1111-4111-8111-111111111111",
  guardianEpoch: 1,
  attemptId: "22222222-2222-4222-8222-222222222222",
});
const recoveryInstance = "33333333-3333-4333-8333-333333333333";
const recoveryPreCas = new TextEncoder().encode(
  '{"guardianInstanceId":"11111111-1111-4111-8111-111111111111","guardianEpoch":1,"attemptId":"22222222-2222-4222-8222-222222222222","bindingRevision":"44444444-4444-4444-8444-444444444444","leaseName":"Local\\GameBuddy-Lease-1"}',
);
const recoveryPostCas = new TextEncoder().encode('{"ownerRecordRevision":2}');

/** The exact ordinal key sequence `DesktopHostBootstrapBroker.ExactObject` compares. */
const recoveryFrameKeys = (...trailing: readonly string[]): readonly string[] => [
  "schema",
  "protocolVersion",
  "operation",
  "bootstrapId",
  "generation",
  "inventoryDigest",
  "runtimeAdmissionSha256",
  "operationWaitBudgetMs",
  "guardianInstanceId",
  "guardianEpoch",
  "attemptId",
  "recoveryInstanceId",
  ...trailing,
];

function recoveryAcknowledgement(
  status: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    schema: "gamebuddy-desktop-guardian-session/v1",
    protocolVersion: 1,
    operation: "recover_attempt",
    status,
    ...recoveryBinding,
    ...recoveryCorrelation,
    recoveryInstanceId: recoveryInstance,
    ...overrides,
  };
}

function recoveryHarness(acknowledgements: readonly Readonly<Record<string, unknown>>[]): Readonly<{
  transport: DesktopGuardianRecoveryTransport;
  events: string[];
  frames: Array<Record<string, unknown>>;
}> {
  const events: string[] = [];
  const frames: Array<Record<string, unknown>> = [];
  const pending = [...acknowledgements];
  const transport: DesktopGuardianRecoveryTransport = Object.freeze({
    write: (frame) => {
      events.push(`write:${String(frame.operation)}`);
      frames.push({ ...frame });
    },
    receive: () => {
      // Fails closed instead of hanging: a conversation that waits for an
      // acknowledgement the broker would never write is a protocol violation.
      events.push("receive");
      const acknowledgement = pending.shift();
      return acknowledgement === undefined
        ? Promise.reject(new Error("unexpected_receive"))
        : Promise.resolve(acknowledgement);
    },
  });
  return { transport, events, frames };
}

/** The conversation one test drives; every durable step is recorded in `events` in place. */
function recoveryInput(events: string[]): DesktopGuardianRecovery {
  return Object.freeze({
    guardianInstanceId: recoveryCorrelation.guardianInstanceId,
    guardianEpoch: recoveryCorrelation.guardianEpoch,
    attemptId: recoveryCorrelation.attemptId,
    operationWaitBudgetMs: 1_000,
    recoveryInstanceId: recoveryInstance,
    preCasFrame: recoveryPreCas,
    beginRecovery: async (): Promise<Uint8Array> => {
      events.push("beginRecovery");
      return recoveryPostCas;
    },
    roleContained: async (role: GuardianRecoveryRole): Promise<void> => {
      events.push(`roleContained:${role}`);
    },
  });
}

test("recovery conversation writes the five Desktop frames in exact ordinal key order and reaches containment", async () => {
  const harness = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("ai_contained"),
    recoveryAcknowledgement("contained"),
  ]);
  const outcome = await driveGuardianRecoveryConversation(
    harness.transport,
    recoveryBinding,
    recoveryInput(harness.events),
  );

  assert.deepEqual(outcome, { outcome: "contained" });
  assert.deepEqual(
    harness.frames.map((frame) => frame.operation),
    [
      "recover_attempt",
      "recovery_post_cas",
      "recover_attempt",
      "recovery_role_cas_ack",
      "recovery_role_cas_ack",
      "recovery_finalize_ack",
      "release",
    ],
  );
  const gate = harness.frames[0]!;
  const postCas = harness.frames[1]!;
  const recover = harness.frames[2]!;
  const playerCas = harness.frames[3]!;
  const aiCas = harness.frames[4]!;
  const finalize = harness.frames[5]!;
  const release = harness.frames[6]!;
  // The Desktop compares the key SEQUENCE, so the ordinal order is protocol, not
  // formatting: the bounded wait precedes the correlation, and the private body
  // or the role follows the recovery actor.
  assert.deepEqual(Object.keys(gate), recoveryFrameKeys("privateFrame"));
  assert.deepEqual(Object.keys(postCas), recoveryFrameKeys("privateFrame"));
  assert.deepEqual(Object.keys(recover), recoveryFrameKeys());
  assert.deepEqual(Object.keys(playerCas), recoveryFrameKeys("role"));
  assert.deepEqual(Object.keys(aiCas), recoveryFrameKeys("role"));
  assert.deepEqual(Object.keys(finalize), recoveryFrameKeys());
  assert.deepEqual(Object.keys(release), recoveryFrameKeys());
  // Only the two recovery bodies are private frames: the broker rebuilds the
  // native recover attempt from the correlation, so that frame carries none.
  assert.equal(Object.hasOwn(recover, "privateFrame"), false);
  assert.equal(Object.hasOwn(finalize, "privateFrame"), false);
  assert.equal(Object.hasOwn(release, "privateFrame"), false);
  // The bytes the native ingress validates are exactly the frames the durable
  // steps produced, not a re-encoding of them.
  assert.deepEqual(Buffer.from(String(gate.privateFrame), "base64url"), Buffer.from(recoveryPreCas));
  assert.deepEqual(Buffer.from(String(postCas.privateFrame), "base64url"), Buffer.from(recoveryPostCas));
  assert.equal(String(recover.privateFrame ?? ""), "");
  // The recovery wire names the OS roles `playerHost`/`aiClient`; the containment
  // spelling belongs to arm/launch/contain and must never appear here.
  assert.deepEqual(
    harness.frames.filter((frame) => frame.role !== undefined).map((frame) => frame.role),
    ["playerHost", "aiClient"],
  );
  // Every durable step runs in the only order the broker accepts: the recovering
  // CAS strictly after the gate acknowledgement, each role durably recorded
  // before its CAS acknowledgement, and the waiter installed before the frames it
  // answers. One acknowledgement answers the post-CAS and native recover frames,
  // which is why this conversation cannot use the single request/ack helper.
  assert.deepEqual(harness.events, [
    "receive",
    "write:recover_attempt",
    "beginRecovery",
    "receive",
    "write:recovery_post_cas",
    "write:recover_attempt",
    "roleContained:playerHost",
    "receive",
    "write:recovery_role_cas_ack",
    "roleContained:aiClient",
    "receive",
    "write:recovery_role_cas_ack",
    "write:recovery_finalize_ack",
    "write:release",
  ]);
});

/**
 * The durable role CAS refusal that means "this record already holds this role as
 * contained" (`containRecoveringRole`, stardew-private-bootstrap-composer.core.internal).
 * A resumed recovery meets it for every role the crashed conversation had already
 * recorded before its CAS acknowledgement was written, and it reaches the wire as
 * the platform contract's typed identity rather than as this message: the message
 * text carries no authority, so nothing here may depend on it.
 */
const recoveryRoleAlreadyContained = (): Error =>
  new ContainmentRoleAlreadyContainedError("stardew_bootstrap_owner_recovery_role_already_contained");

/** The same conversation input, with the durable role step replaced by the test's own. */
function resumedRecoveryInput(
  events: string[],
  roleContained: (role: GuardianRecoveryRole) => Promise<void>,
): DesktopGuardianRecovery {
  return Object.freeze({ ...recoveryInput(events), roleContained });
}

test("recovery completes a resume whose first role the record already holds as contained", async () => {
  const harness = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("ai_contained"),
    recoveryAcknowledgement("contained"),
  ]);
  // The crash happened after the Player role's durable CAS and before its CAS
  // acknowledgement, so the native side classifies that role contained again while
  // the durable record already holds it and refuses the transition.
  const outcome = await driveGuardianRecoveryConversation(
    harness.transport,
    recoveryBinding,
    resumedRecoveryInput(harness.events, async (role) => {
      harness.events.push(`roleContained:${role}`);
      if (role === "playerHost") throw recoveryRoleAlreadyContained();
    }),
  );

  assert.deepEqual(outcome, { outcome: "contained" });
  // The remaining role is still durably recorded, and the resume repeats nothing:
  // the frames and durable steps are exactly the ones an uninterrupted
  // conversation produces, so no native step and no frame is retried.
  assert.deepEqual(harness.events, [
    "receive",
    "write:recover_attempt",
    "beginRecovery",
    "receive",
    "write:recovery_post_cas",
    "write:recover_attempt",
    "roleContained:playerHost",
    "receive",
    "write:recovery_role_cas_ack",
    "roleContained:aiClient",
    "receive",
    "write:recovery_role_cas_ack",
    "write:recovery_finalize_ack",
    "write:release",
  ]);
  assert.deepEqual(
    harness.frames.map((frame) => frame.operation),
    [
      "recover_attempt",
      "recovery_post_cas",
      "recover_attempt",
      "recovery_role_cas_ack",
      "recovery_role_cas_ack",
      "recovery_finalize_ack",
      "release",
    ],
  );
});

test("recovery completes a resume whose every recorded role is already contained", async () => {
  // The crash happened after the AI role's durable CAS and before the finalize
  // acknowledgement, so both roles are already recorded and both are refused.
  const harness = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("ai_contained"),
    recoveryAcknowledgement("contained"),
  ]);
  const outcome = await driveGuardianRecoveryConversation(
    harness.transport,
    recoveryBinding,
    resumedRecoveryInput(harness.events, async (role) => {
      harness.events.push(`roleContained:${role}`);
      throw recoveryRoleAlreadyContained();
    }),
  );

  assert.deepEqual(outcome, { outcome: "contained" });
  assert.deepEqual(
    harness.frames.map((frame) => frame.operation),
    [
      "recover_attempt",
      "recovery_post_cas",
      "recover_attempt",
      "recovery_role_cas_ack",
      "recovery_role_cas_ack",
      "recovery_finalize_ack",
      "release",
    ],
  );
  assert.deepEqual(
    harness.events.filter((event) => event.startsWith("roleContained")),
    ["roleContained:playerHost", "roleContained:aiClient"],
  );
});

test("recovery still fails closed on a durable role CAS that was not already recorded", async () => {
  // A role the record never accepted is not a containment: the refused CAS must
  // stop the conversation before that role's acknowledgement and never reach a
  // terminal frame.
  const playerRefused = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("ai_contained"),
  ]);
  await assert.rejects(
    () =>
      driveGuardianRecoveryConversation(
        playerRefused.transport,
        recoveryBinding,
        resumedRecoveryInput(playerRefused.events, async (role) => {
          playerRefused.events.push(`roleContained:${role}`);
          throw new Error("stardew_bootstrap_owner_transition_mismatch");
        }),
      ),
    /stardew_bootstrap_owner_transition_mismatch/,
  );
  assert.deepEqual(
    playerRefused.frames.map((frame) => frame.operation),
    ["recover_attempt", "recovery_post_cas", "recover_attempt"],
  );
  assert.deepEqual(
    playerRefused.events.filter((event) => event.startsWith("roleContained")),
    ["roleContained:playerHost"],
  );

  // Tolerating the first role's already-recorded CAS must not make the second
  // role's refusal tolerable: the Player acknowledgement is written, and nothing
  // after it is.
  const aiRefused = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("ai_contained"),
  ]);
  await assert.rejects(
    () =>
      driveGuardianRecoveryConversation(
        aiRefused.transport,
        recoveryBinding,
        resumedRecoveryInput(aiRefused.events, async (role) => {
          aiRefused.events.push(`roleContained:${role}`);
          if (role === "aiClient") throw new Error("stardew_bootstrap_owner_transition_mismatch");
          throw recoveryRoleAlreadyContained();
        }),
      ),
    /stardew_bootstrap_owner_transition_mismatch/,
  );
  assert.deepEqual(
    aiRefused.frames.map((frame) => frame.operation),
    ["recover_attempt", "recovery_post_cas", "recover_attempt", "recovery_role_cas_ack"],
  );
  assert.deepEqual(
    aiRefused.events.filter((event) => event.startsWith("roleContained")),
    ["roleContained:playerHost", "roleContained:aiClient"],
  );
});

/**
 * The guard this lane exists for: the refusal the durable engine throws and the
 * refusal the recovery wire tolerates are connected by one test that runs both
 * real sides, not by two tests that each restate their own.
 *
 * The engine is driven against a real crashed record, the error it actually
 * throws drives the real recovery conversation, and the wire is then asked for
 * the same refusal rebuilt as a plain Error - exactly what the retired message
 * match accepted. Renaming the engine's refusal, re-typing it, or widening the
 * wire back to a message comparison fails here and nowhere else.
 */
test("the durable composer refusal and the recovery wire share one identity, not one message", async () => {
  // Every `withPathLock` the durable engine runs goes through the bound
  // stale-lock reclaimer capability, so the guard binds the test-only one.
  bindWindowsStaleLockReclaimer(createTestWindowsStaleLockReclaimer(simulatedLockHelper));
  const root = await mkdtemp(join(await realpath(tmpdir()), "gamebuddy-recovery-identity-"));
  const recoveryInstanceId = "66666666-6666-4666-8666-666666666666";
  try {
    const persistedOwner = join(root, "stardew-private-bootstrap", "bootstrap-1", "owner.json");
    await mkdir(dirname(persistedOwner), { recursive: true });
    // A crash that left the durable attempt mid-recovery with the Player role
    // already contained and its CAS acknowledgement unwritten: the exact predecessor
    // a resumed recovery opens, in the composer's strict v4 record shape.
    await writeFile(
      persistedOwner,
      JSON.stringify({
        schema: "gamebuddy-stardew-private-bootstrap-owner/v4",
        bootstrapId: "bootstrap-1",
        playerId: "player-1",
        companionId: "companion-1",
        guardian: {
          bindingRevision: "44444444-4444-4444-8444-444444444444",
          guardianInstanceId: "11111111-1111-4111-8111-111111111111",
          guardianEpoch: 1,
          leaseName: "Local\\GameBuddy-Lease-1",
          playerJobName: "Local\\GameBuddy-PlayerJob-1",
          aiJobName: "Local\\GameBuddy-AiJob-1",
        },
        ownerRecordRevision: 4,
        state: "recovering",
        guardianState: "recovering",
        playerHostState: "contained",
        aiClientState: "active",
        recoveryInstanceId,
        playerHost: { kind: "external_unattested" },
        aiClient: { kind: "launch_reserved", launchGeneration: "generation-1" },
        expiresAtMs: 1_000_000,
        cleanupDisposition: "pending",
        managedPaths: ["owner.json"],
      }),
      "utf8",
    );

    const opened = await openRecoverableStardewBootstrapOwner({
      transactionRoot: root,
      bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
    });
    let engineRefusal: ContainmentRoleAlreadyContainedError | undefined;
    try {
      await opened.transitions.recoveryRoleContained("playerHost", recoveryInstanceId);
    } catch (error) {
      assert.ok(
        error instanceof ContainmentRoleAlreadyContainedError,
        `the durable engine must refuse an already contained role with the shared platform identity, got ${String(error)}`,
      );
      // The published name is the token a reader greps for, and the message below is deliberately NOT the identity this
      // case turns on - so the identity is named here as both the class and its name, and never as text.
      assert.equal(error.name, "ContainmentRoleAlreadyContainedError");
      engineRefusal = error;
    }
    assert.ok(
      engineRefusal,
      "the durable engine must refuse an already contained role rather than containing it twice",
    );
    const engineRefusalMessage = engineRefusal.message;

    // The wire tolerates the refusal the engine really threw...
    const tolerated = recoveryHarness([
      recoveryAcknowledgement("recovery_accepted"),
      recoveryAcknowledgement("player_contained"),
      recoveryAcknowledgement("ai_contained"),
      recoveryAcknowledgement("contained"),
    ]);
    assert.deepEqual(
      await driveGuardianRecoveryConversation(
        tolerated.transport,
        recoveryBinding,
        resumedRecoveryInput(tolerated.events, async (role) => {
          tolerated.events.push(`roleContained:${role}`);
          if (role === "playerHost") throw engineRefusal;
        }),
      ),
      { outcome: "contained" },
    );

    // ...and only that identity: the same refusal rebuilt as a plain Error - what a
    // message comparison accepted - still closes the recovery session, before the
    // refused role's acknowledgement is written.
    const lookAlike = recoveryHarness([
      recoveryAcknowledgement("recovery_accepted"),
      recoveryAcknowledgement("player_contained"),
      recoveryAcknowledgement("ai_contained"),
    ]);
    await assert.rejects(
      () =>
        driveGuardianRecoveryConversation(
          lookAlike.transport,
          recoveryBinding,
          resumedRecoveryInput(lookAlike.events, async () => {
            throw new Error(engineRefusalMessage);
          }),
        ),
      (error: unknown) => error instanceof Error && error.message === engineRefusalMessage,
    );
    assert.deepEqual(
      lookAlike.frames.map((frame) => frame.operation),
      ["recover_attempt", "recovery_post_cas", "recover_attempt"],
    );
  } finally {
    bindWindowsStaleLockReclaimer(undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * Minimal stale-lock reclaimer helper process for the path-lock release step.
 *
 * The real helper is a signed native artifact; its protocol version 1 admits
 * `release_owned_lock` with the exact owning token, and the test-only capability
 * exists precisely so focused suites can stand in for it. Only the release step
 * of the guard's `withPathLock` reaches this, and it must delete the lock leaf
 * while the token still matches, so the helper speaks that one operation.
 */
function simulatedLockHelper(): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  child.stdin.on("data", (chunk: Buffer) => {
    void (async () => {
      const request = JSON.parse(chunk.toString("utf8")) as Readonly<{
        operation: string;
        token?: string;
        root: string;
        segments: readonly string[];
      }>;
      const lockPath = resolve(request.root, ...request.segments);
      let result = "indeterminate";
      try {
        const owner = JSON.parse(await readFile(lockPath, "utf8")) as Readonly<{ token?: unknown }>;
        if (request.operation === "release_owned_lock" && owner.token === request.token) {
          await rm(lockPath, { force: true });
          result = "released";
        } else {
          result = "kept_token_mismatch";
        }
      } catch (error) {
        result = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "kept_not_regular";
      }
      child.stdout.end(`{"schemaVersion":1,"result":"${result}"}\n`);
      child.stderr.end();
      queueMicrotask(() => child.emit("close", 0, null));
    })();
  });
  return child as unknown as ChildProcess;
}

test("recovery reads the shared `unavailable` status by position, never by its text", async () => {
  // At the gate position the same text means the Guardian refused to open the
  // gate: the previous lease stays authority and no durable CAS may run.
  const held = recoveryHarness([recoveryAcknowledgement("unavailable")]);
  assert.deepEqual(
    await driveGuardianRecoveryConversation(held.transport, recoveryBinding, recoveryInput(held.events)),
    { outcome: "gate_held" },
  );
  assert.deepEqual(
    held.frames.map((frame) => frame.operation),
    ["recover_attempt"],
  );
  assert.deepEqual(held.events, ["receive", "write:recover_attempt"]);

  // At a role position it is a native classification: the recovery ran and that
  // exact role was not contained.
  const playerFailed = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("unavailable"),
  ]);
  assert.deepEqual(
    await driveGuardianRecoveryConversation(
      playerFailed.transport,
      recoveryBinding,
      recoveryInput(playerFailed.events),
    ),
    { outcome: "role_classified", role: "playerHost", classification: "unavailable" },
  );
  assert.deepEqual(
    playerFailed.frames.map((frame) => frame.operation),
    ["recover_attempt", "recovery_post_cas", "recover_attempt"],
  );
  assert.deepEqual(
    playerFailed.events.filter((event) => event.startsWith("roleContained")),
    [],
  );

  const aiFailed = recoveryHarness([
    recoveryAcknowledgement("recovery_accepted"),
    recoveryAcknowledgement("player_contained"),
    recoveryAcknowledgement("quarantined"),
  ]);
  assert.deepEqual(
    await driveGuardianRecoveryConversation(aiFailed.transport, recoveryBinding, recoveryInput(aiFailed.events)),
    { outcome: "role_classified", role: "aiClient", classification: "quarantined" },
  );
  // Only the Player role was acknowledged, so only it reached durable
  // containment; the AI role's CAS acknowledgement is never written.
  assert.deepEqual(
    aiFailed.events.filter((event) => event.startsWith("roleContained")),
    ["roleContained:playerHost"],
  );
  assert.deepEqual(
    aiFailed.frames.map((frame) => frame.operation),
    ["recover_attempt", "recovery_post_cas", "recover_attempt", "recovery_role_cas_ack"],
  );
});

test("recovery rejects an acknowledgement the broker would never write at that position", async () => {
  const withoutActor = recoveryAcknowledgement("recovery_accepted");
  delete withoutActor.recoveryInstanceId;
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Readonly<Record<string, unknown>>>, string]> = [
    [
      "gate acknowledgement carrying a containment role",
      [recoveryAcknowledgement("recovery_accepted", { role: "player_host" })],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate acknowledgement without the recovery actor",
      [withoutActor],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate acknowledgement for another recovery actor",
      [recoveryAcknowledgement("recovery_accepted", { recoveryInstanceId: "55555555-5555-4555-8555-555555555555" })],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate acknowledgement for another attempt",
      [recoveryAcknowledgement("recovery_accepted", { attemptId: "66666666-6666-4666-8666-666666666666" })],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate acknowledgement for another guardian epoch",
      [recoveryAcknowledgement("recovery_accepted", { guardianEpoch: 2 })],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate acknowledgement from the role CAS operation",
      [recoveryAcknowledgement("recovery_accepted", { operation: "recovery_role_cas_ack" })],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "gate position answered with a role containment status",
      [recoveryAcknowledgement("player_contained")],
      "guardian_recovery_gate_acknowledgement_invalid",
    ],
    [
      "role position answered with a gate status",
      [recoveryAcknowledgement("recovery_accepted"), recoveryAcknowledgement("recovery_accepted")],
      "guardian_recovery_player_acknowledgement_invalid",
    ],
    [
      "terminal position answered with a role status",
      [
        recoveryAcknowledgement("recovery_accepted"),
        recoveryAcknowledgement("player_contained"),
        recoveryAcknowledgement("ai_contained"),
        recoveryAcknowledgement("ai_contained"),
      ],
      "guardian_recovery_settled_acknowledgement_invalid",
    ],
    [
      "terminal position answered with the gate-held status",
      [
        recoveryAcknowledgement("recovery_accepted"),
        recoveryAcknowledgement("player_contained"),
        recoveryAcknowledgement("ai_contained"),
        recoveryAcknowledgement("unavailable"),
      ],
      "guardian_recovery_settled_acknowledgement_invalid",
    ],
  ];
  for (const [label, acknowledgements, reason] of cases) {
    const harness = recoveryHarness(acknowledgements);
    await assert.rejects(
      () => driveGuardianRecoveryConversation(harness.transport, recoveryBinding, recoveryInput(harness.events)),
      new RegExp(`desktop_runtime_bootstrap_unavailable:${reason}$`),
      label,
    );
  }
});

test("recovery refuses malformed input and a missing post-CAS binding without inventing an outcome", async () => {
  const harness = recoveryHarness([recoveryAcknowledgement("recovery_accepted")]);
  const input = recoveryInput(harness.events);
  // A recovery actor the native ingress cannot parse, an empty gate body, and a
  // zero wait budget are all refused before any frame reaches the wire.
  await assert.rejects(
    () =>
      driveGuardianRecoveryConversation(harness.transport, recoveryBinding, {
        ...input,
        recoveryInstanceId: "gamebuddy-stardew-token",
      }),
    /desktop_runtime_bootstrap_unavailable:guardian_recovery_input_invalid$/,
  );
  await assert.rejects(
    () =>
      driveGuardianRecoveryConversation(harness.transport, recoveryBinding, {
        ...input,
        preCasFrame: new Uint8Array(0),
      }),
    /desktop_runtime_bootstrap_unavailable:guardian_recovery_input_invalid$/,
  );
  await assert.rejects(
    () => driveGuardianRecoveryConversation(harness.transport, recoveryBinding, { ...input, operationWaitBudgetMs: 0 }),
    /desktop_runtime_bootstrap_unavailable:guardian_recovery_input_invalid$/,
  );
  assert.deepEqual(harness.frames, []);
  assert.deepEqual(harness.events, []);

  // A durable CAS that produced no post-CAS binding cannot be continued: the
  // native ingress would refuse the frame, so the conversation stops after the
  // gate frame instead of writing an empty binding.
  const shortCas = recoveryHarness([recoveryAcknowledgement("recovery_accepted")]);
  await assert.rejects(
    () =>
      driveGuardianRecoveryConversation(shortCas.transport, recoveryBinding, {
        ...recoveryInput(shortCas.events),
        beginRecovery: async () => new Uint8Array(0),
      }),
    /desktop_runtime_bootstrap_unavailable:guardian_recovery_post_cas_frame_invalid$/,
  );
  assert.deepEqual(
    shortCas.frames.map((frame) => frame.operation),
    ["recover_attempt"],
  );
});
