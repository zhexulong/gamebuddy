import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createDesktopPttControlPipePath,
  encodePttControlFrame,
  PTT_CONTROL_FRAME_SCHEMA,
  PTT_CONTROL_PROTOCOL_VERSION,
} from "../../desktop-ptt-control-pipe.internal.js";

import { assertStatementOrder, functionBody } from "../../test-support/function-body-order.test-support.js";
import { readSourceShape } from "../../test-support/source-shape.test-support.js";

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = findPackageRoot(sourceDirectory);
const sourceRoot = resolve(packageRoot, "src");
const compiledRoot = resolve(sourceDirectory, "..", "..");
const nodeExecutable = process.env.GAMEBUDDY_HOST_TEST_NODE ?? process.execPath;
const CHILD_SETTLE_TIMEOUT_MS = 20_000;

function requireWindowsRootAdmission(t: TestContext): boolean {
  if (process.platform === "win32") return true;
  t.skip("Windows-only root admission");
  return false;
}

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
const renewal = fixture.renewal === true;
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
  if (fixture.probeVoiceInputDevices === true) {
    const readInputDevices = input?.listVoiceInputDevices;
    process.stderr.write("wire_voice_input_devices:" + (typeof readInputDevices === "function" ? JSON.stringify(await readInputDevices()) : "missing") + "\\n");
  }
  if (fixture.probeVoiceIngress === true) {
    const ingress = input?.voiceIngress;
    if (ingress === undefined) {
      process.stderr.write("wire_voice_ingress:missing\\n");
    } else {
      const detachFinal = ingress.onFinalTranscript(() => undefined);
      const detachPartial = ingress.onPartialTranscript(() => undefined);
      const detachFailure = ingress.onAsrFailure(() => undefined);
      await ingress.bootstrapSession();
      await ingress.pollEvents();
      detachFinal();
      detachPartial();
      detachFailure();
      process.stderr.write("wire_voice_ingress:ok\\n");
    }
  }
  process.stderr.write("wire_assembly_surface:" + (input?.surface === undefined ? "default" : input.surface) + "\\n");
  input?.publishLaunchUrl?.(renewal ? "http://127.0.0.1:4444/#profile=composed-reference-game&boot=fixture-bootstrap-token-0123456789" : "http://127.0.0.1:4444/#profile=reference&boot=fixture");
  if (renewal) input?.publishRenewalBootstrapTokenIssuer?.(() => "fixture-renewal-token-0123456789abcdef");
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

const voiceBootstrapStubSource = `import { connect } from "node:net";
const fixture = JSON.parse(process.env.GAMEBUDDY_WIRE_FIXTURE ?? "{}");
const log = (line) => process.stderr.write(line + "\\n");
export async function connectHealthyVoiceGateway() {
  if (fixture.voice !== true) throw new Error("wire_fixture_voice_stub_unused");
  return {
    createVoiceSurfaceReader: () => () => ({ state: "ready" }),
    createChatVoiceStreamingSink: () => ({
      begin: async () => {},
      append: async () => {},
      finalize: async () => {},
      cancel: async () => {},
    }),
    listOutputDevices: async () => [],
    listInputDevices: async () => [{ id: "wasapi:{0.0.1.00000000}.{wire}", name: "Wire Mic", isLoopback: false }],
    bootstrapSession: async (sessionId) => {
      log("wire_voice_bootstrap_session:" + sessionId);
    },
    pollEvents: async (sessionId) => {
      log("wire_voice_poll_events:" + sessionId);
    },
    onFinalTranscript: () => () => {},
    onPartialTranscript: () => () => {},
    onAsrFailure: () => () => {},
    waitForSpeechQuietBeforeCapture: async (options) => {
      log("wire_voice_wait_quiet:" + options.timeoutMs);
      return fixture.voiceQuietOk === false
        ? { ok: false, reason: "speech_stop_timeout" }
        : { ok: true, reason: "no_active_job" };
    },
    pttStart: async (options) => {
      log("wire_voice_ptt_start:" + options.sessionId);
    },
    pttStop: async () => {
      log("wire_voice_ptt_stop");
    },
    close: async () => {
      if (typeof fixture.pttPipePath === "string") {
        const probe = await new Promise((resolveProbe) => {
          const socket = connect(fixture.pttPipePath);
          const timer = setTimeout(() => {
            socket.destroy();
            resolveProbe("timeout");
          }, 500);
          socket.once("connect", () => {
            clearTimeout(timer);
            socket.destroy();
            resolveProbe("open");
          });
          socket.once("error", () => {
            clearTimeout(timer);
            resolveProbe("closed");
          });
        });
        log("wire_voice_close:ptt_pipe_" + probe);
      } else {
        log("wire_voice_close");
      }
    },
  };
}
export async function connectHealthyVoiceGatewayWith() {
  throw new Error("wire_fixture_voice_stub_unused");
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
  liveMarkerPresentWhileServing: boolean | null;
  liveMarkerPresentAfterExit: boolean;
  discoveryPresentWhileServing: boolean | null;
  discoveryRecordWhileServing: Record<string, unknown> | undefined;
  discoveryPresentAfterExit: boolean;
  revocationEndpointPresentWhileServing: boolean | null;
  revocationEndpointRecordWhileServing: Record<string, unknown> | undefined;
  revocationEndpointRawWhileServing: string | undefined;
  revocationEndpointPresentAfterExit: boolean;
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
    renewal?: boolean;
    voice?: boolean;
    voiceQuietOk?: boolean;
    pttControlPipe?: string;
    revocationToken?: string;
    probeVoiceInputDevices?: boolean;
    probeVoiceIngress?: boolean;
    duringServing?: (state: Readonly<{ stderr: () => string }>) => Promise<void>;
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
      compiledArtifact("windows-native-helper-manifest.js"),
      join(moduleDirectory, "windows-native-helper-manifest.js"),
    );
    await cp(
      compiledArtifact("composition", "desktop-host-reclamation.js"),
      join(moduleDirectory, "composition", "desktop-host-reclamation.js"),
    );
    await cp(
      compiledArtifact("bootstrap", "wire", "desktop-host-exit-record.internal.js"),
      join(moduleDirectory, "bootstrap", "wire", "desktop-host-exit-record.internal.js"),
    );
    await cp(
      compiledArtifact("bootstrap", "wire", "desktop-diagnostic-log.internal.js"),
      join(moduleDirectory, "bootstrap", "wire", "desktop-diagnostic-log.internal.js"),
    );
    await cp(compiledArtifact("deployment-manifest.js"), join(moduleDirectory, "deployment-manifest.js"));
    await cp(
      compiledArtifact("deployment-manifest-top-level-keys.generated.js"),
      join(moduleDirectory, "deployment-manifest-top-level-keys.generated.js"),
    );
    await cp(
      compiledArtifact("deployment-principal.generated.js"),
      join(moduleDirectory, "deployment-principal.generated.js"),
    );
    await cp(
      compiledArtifact("profile-backup-restore-refusal-reasons.generated.js"),
      join(moduleDirectory, "profile-backup-restore-refusal-reasons.generated.js"),
    );
    await cp(compiledArtifact("runtime-identity.js"), join(moduleDirectory, "runtime-identity.js"));
    await cp(
      compiledArtifact("profile-backup", "profile-backup-restore.js"),
      join(moduleDirectory, "profile-backup", "profile-backup-restore.js"),
    );
    await cp(
      compiledArtifact("profile-backup", "profile-backup-authorities.js"),
      join(moduleDirectory, "profile-backup", "profile-backup-authorities.js"),
    );
    await cp(
      compiledArtifact("profile-backup", "profile-backup-limits.js"),
      join(moduleDirectory, "profile-backup", "profile-backup-limits.js"),
    );
    await writeFile(
      join(moduleDirectory, "shared-premises-store.js"),
      'export const SHARED_PREMISES_STORE_FILE = "shared-premises-by-save.json";\n',
    );
    await cp(
      compiledArtifact("desktop-presentation-handoff.internal.js"),
      join(moduleDirectory, "desktop-presentation-handoff.internal.js"),
    );
    await cp(
      compiledArtifact("desktop-bootstrap-renewal.internal.js"),
      join(moduleDirectory, "desktop-bootstrap-renewal.internal.js"),
    );
    await cp(
      compiledArtifact("desktop-ptt-control-pipe.internal.js"),
      join(moduleDirectory, "desktop-ptt-control-pipe.internal.js"),
    );
    await cp(
      compiledArtifact("desktop-consent-revocation-stream.internal.js"),
      join(moduleDirectory, "desktop-consent-revocation-stream.internal.js"),
    );
    await cp(compiledArtifact("voice-ingress.js"), join(moduleDirectory, "voice-ingress.js"));
    await cp(compiledArtifact("voice.js"), join(moduleDirectory, "voice.js"));
    await cp(compiledArtifact("voice-polling.js"), join(moduleDirectory, "voice-polling.js"));
    await cp(
      compiledArtifact("windows-native-helper-client.js"),
      join(moduleDirectory, "windows-native-helper-client.js"),
    );
    const nativeHelperArtifact = resolve(
      compiledRoot,
      "native",
      "windows-native-helper",
      "win-x64",
      "gamebuddy-win-helper.exe",
    );
    if (existsSync(nativeHelperArtifact)) {
      await mkdir(join(moduleDirectory, "native", "windows-native-helper", "win-x64"), { recursive: true });
      await cp(
        nativeHelperArtifact,
        join(moduleDirectory, "native", "windows-native-helper", "win-x64", "gamebuddy-win-helper.exe"),
      );
    }
    await mkdir(join(moduleDirectory, "composition"), { recursive: true });
    await writeFile(
      join(moduleDirectory, "composition", "desktop-host-composition.js"),
      "export async function prepareDesktopHostLaunch() { throw new Error('wire_fixture_stub_unused'); }\nexport async function createDesktopProductComposition() { throw new Error('wire_fixture_stub_unused'); }\n",
    );
    await mkdir(join(moduleDirectory, "settings"), { recursive: true });
    await writeFile(
      join(moduleDirectory, "settings", "player-preference-store.js"),
      `export function playerPreferencePath(runtimeRoot) { return runtimeRoot + "/settings/player-preference.json"; }\n` +
        `const preference = Object.freeze({ revision: 0, consent: "undecided", disclosureVersion: null, micConsent: "undecided", micDisclosureVersion: null });\n` +
        `export class PlayerPreferenceStore {\n` +
        `  constructor(path) { this.path = path; }\n` +
        `  async read() { return preference; }\n` +
        `  subscribeRevision() { return () => undefined; }\n` +
        `}\n`,
    );
    await writeFile(join(moduleDirectory, "voice-bootstrap.js"), voiceBootstrapStubSource);
    await writeFile(
      join(moduleDirectory, "voice-playback-bridge.js"),
      `export const VOICE_PLAYBACK_BRIDGE_URL_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_URL";\n` +
        `export const VOICE_PLAYBACK_BRIDGE_TOKEN_ENV = "GAMEBUDDY_VOICE_PLAYBACK_BRIDGE_TOKEN";\n` +
        `export const VOICE_PLAYBACK_BRIDGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;\n` +
        `export function parseVoicePlaybackBridgeUrl(raw) { const u = new URL(raw); return Object.freeze({ host: "127.0.0.1", port: Number(u.port) }); }\n` +
        `export function createVoicePlaybackCapabilityRegistry() { return Object.freeze({ async close() {} }); }\n` +
        `export async function startVoicePlaybackBridgeIngest() { return Object.freeze({ url: "tcp://127.0.0.1:1", async close() {} }); }\n`,
    );
    await writeFile(
      join(moduleDirectory, "extension-loader.js"),
      "export async function loadInstalledExtensionBindingsFromRoots() { return { loaded: [], rejected: [] }; }\n",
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
      resolve(packageRoot, "dist-test", "native", "windows-native-helper", "win-x64"),
      join(moduleDirectory, "native", "windows-native-helper", "win-x64"),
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
      renewal: options.renewal === true,
      voice: options.voice === true,
      voiceQuietOk: options.voiceQuietOk,
      pttPipePath: options.pttControlPipe,
      probeVoiceInputDevices: options.probeVoiceInputDevices === true,
      probeVoiceIngress: options.probeVoiceIngress === true,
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
        ...(options.voice === true
          ? { GAMEBUDDY_VOICE_PORT: "6553", GAMEBUDDY_VOICE_TOKEN: "voice_wire_token_0123456789" }
          : {}),
        ...(options.pttControlPipe === undefined ? {} : { GAMEBUDDY_DESKTOP_PTT_CONTROL_PIPE: options.pttControlPipe }),
        ...(options.revocationToken === undefined
          ? {}
          : { GAMEBUDDY_DESKTOP_REVOCATION_TOKEN: options.revocationToken }),
      },
    });
    const liveMarkerPath = join(rootLayout.operationalRoot, "host-live.json");
    const discoveryPath = join(rootLayout.operationalRoot, "host-discovery.json");
    const revocationEndpointPath = join(rootLayout.operationalRoot, "consent-revocation-endpoint.json");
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
    let liveMarkerPresentWhileServing: boolean | null = null;
    let discoveryPresentWhileServing: boolean | null = null;
    let discoveryRecordWhileServing: Record<string, unknown> | undefined;
    let revocationEndpointPresentWhileServing: boolean | null = null;
    let revocationEndpointRecordWhileServing: Record<string, unknown> | undefined;
    let revocationEndpointRawWhileServing: string | undefined;
    if (acknowledgement !== undefined) {
      liveMarkerPresentWhileServing = existsSync(liveMarkerPath);
      discoveryPresentWhileServing = existsSync(discoveryPath);
      if (discoveryPresentWhileServing) {
        discoveryRecordWhileServing = JSON.parse(readFileSync(discoveryPath, "utf8")) as Record<string, unknown>;
      }
      revocationEndpointPresentWhileServing = existsSync(revocationEndpointPath);
      if (revocationEndpointPresentWhileServing) {
        revocationEndpointRawWhileServing = readFileSync(revocationEndpointPath, "utf8");
        revocationEndpointRecordWhileServing = JSON.parse(revocationEndpointRawWhileServing) as Record<string, unknown>;
      }
      if (options.inboundMessage === true) {
        worker.send({ not: "an-order" });
        await new Promise((resolveWait) => setTimeout(resolveWait, 300));
        exitCodeWhileServing = worker.exitCode;
      }
      if (options.duringServing !== undefined) {
        await options.duringServing({ stderr: () => stderr });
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
      liveMarkerPresentWhileServing,
      liveMarkerPresentAfterExit: existsSync(liveMarkerPath),
      discoveryPresentWhileServing,
      discoveryRecordWhileServing,
      discoveryPresentAfterExit: existsSync(discoveryPath),
      revocationEndpointPresentWhileServing,
      revocationEndpointRecordWhileServing,
      revocationEndpointRawWhileServing,
      revocationEndpointPresentAfterExit: existsSync(revocationEndpointPath),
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
  assert.equal(defaulted.liveMarkerPresentWhileServing, true);
  assert.equal(defaulted.liveMarkerPresentAfterExit, false);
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
    assert.equal(result.liveMarkerPresentAfterExit, false);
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
  const runtimeShape = readSourceShape(
    resolve(sourceRoot, "bootstrap", "wire", "desktop-runtime-bootstrap.internal.ts"),
  );
  const source = runtimeShape.raw;
  const sourceShape = runtimeShape.shape;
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
  assert.doesNotMatch(source, /containment\/(?:runtime|auth)/);
  assert.doesNotMatch(source, /gamebuddy-desktop-guardian-session\/v1/);
  assert.doesNotMatch(source, /driveGuardianRecoveryConversation/);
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
  assert.match(sourceShape, /from "\.\.\/\.\.\/desktop-bootstrap-renewal\.internal\.js"/);
  assert.match(source, /await renewal\?\.close\(\);/);
  assert.doesNotMatch(sourceShape, /await import\("\.\.\/\.\.\/composition/);
});

test("desktop bootstrap helper publishes the renewal discovery record while serving and removes it on close", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only root admission");
  const nativeHelperArtifact = resolve(
    compiledRoot,
    "native",
    "windows-native-helper",
    "win-x64",
    "gamebuddy-win-helper.exe",
  );
  if (!existsSync(nativeHelperArtifact)) return t.skip("Windows native helper artifact unavailable");
  const result = await runWireFixture("success", { renewal: true });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.equal(result.discoveryPresentWhileServing, true);
  const record = result.discoveryRecordWhileServing;
  assert.ok(record !== undefined);
  assert.deepEqual(Object.keys(record), [
    "schema",
    "owner",
    "root",
    "pid",
    "creationTime",
    "executablePath",
    "port",
    "launchGeneration",
    "protocolVersion",
    "handoffControlPipe",
    "recordedAtUnixMs",
  ]);
  assert.equal(record.schema, "gamebuddy-desktop-host-discovery/v1");
  assert.equal(record.owner, "spawned");
  assert.match(String(record.root), /GameBuddy\\data$/u);
  assert.equal(typeof record.pid, "number");
  assert.equal((record.pid as number) > 0, true);
  assert.equal(typeof record.creationTime, "number");
  assert.equal((record.creationTime as number) > 0, true);
  assert.equal(record.executablePath, process.execPath);
  assert.equal(record.port, 4444);
  assert.equal(record.launchGeneration, "g-wire");
  assert.equal(record.protocolVersion, 1);
  assert.match(String(record.handoffControlPipe), /^\\\\\.\\pipe\\gamebuddy-renewal-[a-f0-9]{16,64}$/u);
  assert.equal(typeof record.recordedAtUnixMs, "number");
  assert.equal(result.discoveryPresentAfterExit, false);

  const failed = await runWireFixture("ack-write-failure", { renewal: true });
  assert.equal(failed.acknowledgement, undefined);
  assert.match(failed.stderr, /ack_write_failed/);
  assert.equal(failed.discoveryPresentAfterExit, false);
});

test("desktop bootstrap helper forwards the voice input-device enumeration into the composition assembly input", async (t) => {
  if (!requireWindowsRootAdmission(t)) return;
  const result = await runWireFixture("success", { voice: true, probeVoiceInputDevices: true });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.ok(
    result.stderr.includes(
      'wire_voice_input_devices:[{"id":"wasapi:{0.0.1.00000000}.{wire}","name":"Wire Mic","isLoopback":false}]',
    ),
    result.stderr,
  );
});

test("desktop bootstrap helper forwards the narrow voice ingress bridge into the composition assembly input", async (t) => {
  if (!requireWindowsRootAdmission(t)) return;
  const result = await runWireFixture("success", { voice: true, probeVoiceIngress: true });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.ok(result.stderr.includes("wire_voice_bootstrap_session:desktop_ptt"), result.stderr);
  assert.ok(result.stderr.includes("wire_voice_poll_events:desktop_ptt"), result.stderr);
  assert.ok(result.stderr.includes("wire_voice_ingress:ok"), result.stderr);
});

test("desktop bootstrap helper rejects PTT start while speech is not quiet and reclaims the control pipe before closing voice", async (t) => {
  if (!requireWindowsRootAdmission(t)) return;
  const pipePath = createDesktopPttControlPipePath();
  const result = await runWireFixture("success", {
    voice: true,
    voiceQuietOk: false,
    pttControlPipe: pipePath,
    duringServing: async ({ stderr }) => {
      const socket = await openWirePipe(pipePath);
      try {
        socket.write(
          encodePttControlFrame({
            schema: PTT_CONTROL_FRAME_SCHEMA,
            protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
            type: "ptt_start",
            triggeredAtMs: 1_000,
          }),
        );
        await waitForWireStderr(stderr, /wire_voice_wait_quiet:3000/);
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        assert.doesNotMatch(stderr(), /wire_voice_ptt_start/);
        socket.write(
          encodePttControlFrame({
            schema: PTT_CONTROL_FRAME_SCHEMA,
            protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
            type: "ptt_stop",
            triggeredAtMs: 1_100,
          }),
        );
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
        assert.doesNotMatch(stderr(), /wire_voice_ptt_stop/);
      } finally {
        socket.destroy();
      }
    },
  });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.match(result.stderr, /wire_voice_close:ptt_pipe_closed/);
  await assert.rejects(() => openWirePipe(pipePath), /ENOENT|ECONNREFUSED|connect/i);
});

test("desktop bootstrap helper drives PTT start after speech is quiet and stop through the voice client", async (t) => {
  if (!requireWindowsRootAdmission(t)) return;
  const pipePath = createDesktopPttControlPipePath();
  const result = await runWireFixture("success", {
    voice: true,
    pttControlPipe: pipePath,
    duringServing: async ({ stderr }) => {
      const socket = await openWirePipe(pipePath);
      try {
        socket.write(
          encodePttControlFrame({
            schema: PTT_CONTROL_FRAME_SCHEMA,
            protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
            type: "ptt_start",
            triggeredAtMs: 1_000,
          }),
        );
        await waitForWireStderr(stderr, /wire_voice_ptt_start:desktop_ptt/);
        const startedLog = stderr();
        assert.match(startedLog, /wire_voice_wait_quiet:3000/);
        assert.ok(
          startedLog.indexOf("wire_voice_wait_quiet:3000") < startedLog.indexOf("wire_voice_ptt_start:desktop_ptt"),
        );
        socket.write(
          encodePttControlFrame({
            schema: PTT_CONTROL_FRAME_SCHEMA,
            protocolVersion: PTT_CONTROL_PROTOCOL_VERSION,
            type: "ptt_stop",
            triggeredAtMs: 1_100,
          }),
        );
        await waitForWireStderr(stderr, /wire_voice_ptt_stop/);
      } finally {
        socket.destroy();
      }
    },
  });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.match(result.stderr, /wire_voice_close:ptt_pipe_closed/);
});

test("desktop bootstrap helper serves the consent revocation endpoint for a valid env token and removes it on exit", async (t) => {
  if (!requireWindowsRootAdmission(t)) return;
  const token = "b".repeat(64);
  const result = await runWireFixture("success", { revocationToken: token });
  assert.equal(JSON.parse(result.acknowledgement!).status, "accepted");
  assert.equal(result.revocationEndpointPresentWhileServing, true);
  assert.equal(result.revocationEndpointPresentAfterExit, false);
  assert.equal(result.revocationEndpointRawWhileServing?.includes(token), false);
  const endpoint = result.revocationEndpointRecordWhileServing!;
  assert.deepEqual(Object.keys(endpoint), ["schema", "pid", "port", "recordedAtUnixMs"]);
  assert.equal(endpoint.schema, "gamebuddy-desktop-consent-revocation-endpoint/v1");
  assert.equal(typeof endpoint.pid, "number");
  assert.equal(Number.isInteger(endpoint.pid) && (endpoint.pid as number) > 0, true);
  assert.equal(typeof endpoint.port, "number");
  assert.equal((endpoint.port as number) > 0, true);
  assert.equal(typeof endpoint.recordedAtUnixMs, "number");

  for (const invalid of ["not-hex", "", "a".repeat(16)]) {
    const refused = await runWireFixture("success", { revocationToken: invalid });
    assert.equal(refused.acknowledgement, undefined);
    assert.match(refused.stderr, /(?:^|\n)desktop_runtime_bootstrap_unavailable:revocation_token_env_invalid\n$/);
    assert.equal(refused.exitCode, 1);
    assert.equal(refused.revocationEndpointPresentAfterExit, false);
  }
});

async function openWirePipe(pipePath: string): Promise<Socket> {
  return await new Promise<Socket>((resolvePipe, rejectPipe) => {
    const socket = connect(pipePath);
    const timer = setTimeout(() => {
      socket.destroy();
      rejectPipe(new Error("wire_ptt_pipe_connect_timeout"));
    }, 5_000);
    const onError = (error: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      rejectPipe(error);
    };
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.on("error", () => undefined);
      resolvePipe(socket);
    });
    socket.once("error", onError);
  });
}

async function waitForWireStderr(read: () => string, pattern: RegExp, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pattern.test(read())) {
    if (Date.now() > deadline) throw new Error(`wire_stderr_wait_timeout:${pattern.source}:${read()}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
}

function findPackageRoot(directory: string): string {
  let candidate = directory;
  while (!existsSync(resolve(candidate, "package.json"))) {
    const parent = dirname(candidate);
    if (parent === candidate) throw new Error("desktop_bootstrap_test_package_root_not_found");
    candidate = parent;
  }
  return candidate;
}
