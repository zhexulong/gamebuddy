import { win32 } from "node:path";

import type {
  DesktopGuardianRecovery,
  DesktopGuardianRecoveryTransport,
  GuardianRecoveryAck,
  GuardianRecoveryClassification,
  GuardianRecoveryRole,
} from "../../containment/auth/desktop-guardian-session.internal.js";
import { DESKTOP_BOOTSTRAP_REFUSAL_PREFIX } from "../../containment/auth/desktop-guardian-session.internal.js";
import {
  createDesktopProductComposition,
  prepareDesktopHostLaunch,
  type DesktopHostAssemblyInput,
  type DesktopPrivateHostComposition,
  type DesktopRootLayoutCapability,
} from "../../composition/desktop-host-composition.js";
import {
  boundedReclamationCode,
  buildDesktopHostExitReason,
  DESKTOP_HOST_DRAIN_DEADLINE_MS,
  DESKTOP_HOST_STEP_HANG_DEADLINE_MS,
  runDesktopHostReclamation,
  type DesktopHostExitReason,
  type DesktopHostReclamationOperation,
} from "../../composition/desktop-host-reclamation.js";
import { DESKTOP_HOST_EXIT_RECORD_DIRECTORY, recordDesktopHostExit } from "./desktop-host-exit-record.internal.js";
import { ContainmentRoleAlreadyContainedError } from "../../containment/runtime/contract/game-runtime.js";
import { loadHostDeploymentManifest } from "../../deployment-manifest.js";
import { createDesktopPresentationHandoffPublisher } from "../../desktop-presentation-handoff.internal.js";
import { parseStrictJson } from "../../strict-json-reader.js";
import { connectHealthyVoiceGateway } from "../../voice-bootstrap.js";
import type { VoiceSurfaceReader } from "../../tavern/reference-pipeline-state.js";
import {
  createPublishedWindowsReparseInspector,
  inspectWindowsPathIdentityChain,
  inspectWindowsPathSecurity,
  type WindowsPathObjectIdentity,
  type WindowsPathSecurity,
} from "../../windows-reparse-inspector/index.js";

const MAX_WIRE_BYTES = 32_768;

/**
 * The most one Guardian session frame may weigh, in either direction.
 *
 * It is exported because it is not this wire's private number: the Desktop broker that serves the
 * session reads and writes under its own `MaxWireBytes` (DesktopHostBootstrapBroker.cs:14), and a
 * frame this side would refuse is one that channel cannot carry either. A launch frame is the only
 * frame whose size the product's own data decides - it carries the role's encoded launch plan - so
 * the budget that keeps it inside this bound is stated where the plan is built and asserted against
 * this constant by a gate.
 */
export const MAX_GUARDIAN_WIRE_BYTES = 16_384;
const MAX_PRIVATE_FRAME_BYTES = 65_536;
const guardianSessionSchema = "gamebuddy-desktop-guardian-session/v1";
const bootstrapSchema = "gamebuddy-desktop-host-bootstrap/v1";
const statusSchema = "gamebuddy-desktop-host-bootstrap-status/v1";
const rootLayoutSchema = "gamebuddy-windows-root-layout/v1";
// One stage or waiting token: a bounded lowercase identifier. The launcher only has
// to tell this frame from the acknowledgement and read the two tokens, so nothing
// else may cross this channel - a path, a message or a count would all be new wire
// surface for no fact the operator needs.
const statusToken = /^[a-z][a-z0-9-]{0,63}$/;
const sha256 = /^[a-f0-9]{64}$/;
const generation = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
// The native recovery ingress parses the recovery actor and the binding
// revision as exact GUIDs, so a recovery actor that is not one can never be
// acknowledged as a recovery of this attempt.
const opaqueGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One bounded wait budget for arm/contain/recovery. A launch deadline is
// deliberately not reusable as a generic operation horizon.
const MAX_GUARDIAN_OPERATION_WAIT_BUDGET_MS = 300_000; // transport-limit: desktop/GameBuddy.Desktop/DesktopHostBootstrapBroker.cs MaximumDeadline
// The recovery wire answers four acknowledgements with one identical key set, and
// a recovery ack identifies the recovery actor instead of a containment role.
const recoveryAcknowledgementKeys = [
  "schema",
  "protocolVersion",
  "operation",
  "status",
  "bootstrapId",
  "generation",
  "inventoryDigest",
  "runtimeAdmissionSha256",
  "guardianInstanceId",
  "guardianEpoch",
  "attemptId",
  "recoveryInstanceId",
] as const;
// The durable role CAS reports "this record already holds this role as contained"
// with its own typed refusal instead of re-transitioning. Only that refusal is
// tolerated by the recovery conversation, and it is matched by the identity the
// platform contract exports rather than by the engine's message text: the engine
// belongs to a game composition while this wire is deliberately generic (the
// focused source-shape test refuses any occurrence of the game's name in this
// file), and a message literal only that engine can rename would silently turn
// the one refusal a resumed recovery tolerates back into a closed session.

type DesktopRootLayout = Readonly<{
  programRoot: string;
  dataRoot: string;
  operationalRoot: string;
  presentationRoot: string;
}>;

type DesktopHostBootstrapFrame = Readonly<{
  bootstrapId: string;
  generation: string;
  inventoryDigest: string;
  runtimeAdmissionSha256: string;
  rootLayout: DesktopRootLayout;
}>;

type DesktopGuardianSessionBinding = Omit<DesktopHostBootstrapFrame, "rootLayout">;

const desktopRootLayoutCapabilities = new WeakSet<object>();
const desktopRootLayouts = new WeakMap<object, DesktopRootLayout>();

/** One-shot private bootstrap sequence invoked only by the fixed host entry. */
export async function runDesktopHostBootstrap(artifactRoot: string): Promise<void> {
  if (process.platform !== "win32") throw unavailable("platform_not_windows");

  // Every status frame below precedes the acknowledgement and describes the step the
  // child is entering, so the launcher's silence watch can be re-armed by real facts
  // instead of by one timer guessing at the whole startup. They are informational: a
  // status frame that cannot be written never fails the bootstrap.
  await writeStatus("bootstrap-frame");
  // The launcher's controller channel is opened before anything else it drives, and it is closed
  // on EVERY way out of this function - including a refusal below that never reaches the exit
  // reclamation - because its handle is what would otherwise keep this process alive with no owner
  // left to ask it to stop.
  const controller = await openDesktopControllerChannel();
  try {
    await runAdmittedHostBootstrap(artifactRoot, controller);
  } finally {
    controller.close();
  }
}

/**
 * The admitted Host, from its bootstrap frame to its exit record.
 *
 * It is one function below `runDesktopHostBootstrap` because that function owns exactly one thing
 * this body must not: the controller channel's lifetime, which spans the whole run and ends on
 * every path this body can leave by.
 */
async function runAdmittedHostBootstrap(artifactRoot: string, controller: DesktopControllerChannel): Promise<void> {
  const frame = parseBootstrapFrame(controller.frame);
  await writeStatus("root-layout");
  const rootLayout = await validateRootLayout(frame.rootLayout, artifactRoot);
  await writeStatus("voice-surface");
  const voice = await connectOptionalVoiceSurface();
  await writeStatus("deployment-manifest");
  // The composed surface's readiness is one fact with two private observers: the
  // developer/QA composition gate, which reads it over this child's IPC channel and
  // is therefore a no-op in production, and the installed Desktop shell, which owns
  // the handoff pipe below and is absent in every gate. Neither is this child's to
  // address: it publishes on whichever of the two exists and never fails on either.
  const publishDesktopPresentationHandoff = createDesktopPresentationHandoffPublisher(frame.bootstrapId);
  const publishLaunchUrl = (launchUrl: string): void => {
    publishCompositionReady(launchUrl);
    publishDesktopPresentationHandoff(launchUrl);
  };
  const assemblyInput = await loadDesktopHostAssemblyInput(
    publishLaunchUrl,
    voice?.reader,
    voice?.speechSink,
    voice?.listOutputDevices,
  );
  // The composition root performs what a launch prepares and names the two stages it
  // announces; this wire publishes them on the status channel the launcher reads and never
  // learns what they are about - it names no game, no installation and no Mod, which is what
  // `tools/check-host-game-physical-seam.mjs` reads this file's imported names and call
  // sites for. The outcome is still the last announced stage, so an operator reads the same
  // diagnostic as before.
  const preparation = await prepareDesktopHostLaunch(artifactRoot, assemblyInput.manifest);
  await writeStatus(preparation.stage);
  await writeStatus(preparation.outcome);
  const rootAuthority = mintDesktopRootLayoutCapability(rootLayout);
  const composition = await createDesktopProductCompositionForBootstrap(rootAuthority, assemblyInput);
  // Everything from here on is a step of the exit reclamation, and every one of
  // them is named. The record is the operator-readable half: the process's own
  // terminal code can only say "this launch did not reclaim everything", so the
  // per-step outcome is written beside the deployment manifest instead.
  const exitRecordDirectory = win32.join(rootLayout.operationalRoot, DESKTOP_HOST_EXIT_RECORD_DIRECTORY);
  let exitFailure: unknown;
  let termination: ReturnType<typeof waitForTermination> | undefined;
  try {
    termination = waitForTermination();
    // ONE channel proves the Desktop which started this process still exists: the controller
    // channel, which the launcher holds open for the whole run and closes on a quit. Its EOF is
    // what a quit closes, and ADR-0012 §6.3/§9.3 makes it the only trigger this process has - no
    // signal, no IPC message.
    const armedTermination = termination;
    controller.onLost(() => armedTermination.request());
    await writeAcknowledgement(frame);
    await termination.promise;
  } catch (error) {
    exitFailure = error;
  }
  const reason = await reclaimDesktopHostExit(composition, voice, termination);
  if (reason.outcome === "clean" && exitFailure === undefined) return;
  await recordDesktopHostExit(exitRecordDirectory, {
    kind: exitFailure === undefined ? "incomplete_exit" : "crash",
    reason: exitFailure === undefined ? reason.reason : boundedReclamationCode(exitFailure),
    pid: process.pid,
    recordedAtUnixMs: Date.now(),
    steps: reason.steps,
  });
  if (exitFailure !== undefined) throw exitFailure;
  throw new Error(reason.reason);
}

/**
 * Runs the complete exit reclamation and returns its one report.
 *
 * The composition owns the steps its children are; this entry owns the two
 * resources it created itself - the optional Voice client and the termination
 * watchers. The composition runs first because
 * `release_termination_watchers` is what finally lets the process exit, and it may
 * only run once nothing is left that could still want to react to the owner
 * channel's end.
 */
async function reclaimDesktopHostExit(
  composition: DesktopPrivateHostComposition,
  voice: Awaited<ReturnType<typeof connectOptionalVoiceSurface>>,
  termination: ReturnType<typeof waitForTermination> | undefined,
): Promise<DesktopHostExitReason> {
  const compositionReason = await composition.close();
  const operations: DesktopHostReclamationOperation[] = [
    { step: "release_voice_client", ...(voice === undefined ? {} : { close: () => voice.close() }) },
    {
      step: "release_termination_watchers",
      ...(termination === undefined
        ? {}
        : {
            close: async () => {
              termination.dispose();
            },
          }),
    },
  ];
  const tail = await runDesktopHostReclamation(operations);
  return buildDesktopHostExitReason([...compositionReason.steps, ...tail]);
}

/**
 * The launcher's controller channel: this child's own standard input.
 *
 * Its first line is the bootstrap frame, exactly one LF-terminated document - the same framing
 * every other frame in this product uses. The channel then stays OPEN for the rest of the run,
 * and its end is the one live proof that the launcher which started this process is gone. That is
 * why it is not read to its end: a read that waited for the end would wait for the whole product
 * to stop, and the end itself is the fact being watched for.
 *
 * The reader is left flowing after the frame, because a paused stream never observes its own end.
 * Anything after the frame is not part of this channel's protocol (the launcher holds the only
 * write handle and writes one document), so it is read and discarded; the frame that was parsed
 * is the one the launcher wrote.
 */
type DesktopControllerChannel = Readonly<{
  frame: Buffer;
  /** Registers the one watcher the channel's end drives, and reports an end that already happened. */
  onLost(callback: () => void): void;
  /** Releases the handle, so nothing of this channel keeps the process alive past its exit. */
  close(): void;
}>;

function openDesktopControllerChannel(): Promise<DesktopControllerChannel> {
  return new Promise((resolveChannel, rejectChannel) => {
    let buffered = Buffer.alloc(0);
    let opened = false;
    let ended = false;
    let lost: (() => void) | undefined;
    const settleLoss = (): void => {
      const callback = lost;
      lost = undefined;
      callback?.();
    };
    const onEnd = (): void => {
      ended = true;
      settleLoss();
    };
    const fail = (code: string): void => {
      // Nothing will consume this channel any more, and a live handle on it would keep the process
      // alive after the refusal instead of letting it leave with its own bounded code.
      process.stdin.destroy();
      rejectChannel(unavailable(code));
    };
    const onData = (chunk: Buffer): void => {
      if (opened) return;
      buffered = Buffer.concat([buffered, chunk]);
      const newline = buffered.indexOf(10);
      if (newline < 0) {
        if (buffered.length > MAX_WIRE_BYTES) fail("wire_too_long");
        return;
      }
      if (newline + 1 !== buffered.length) {
        fail("wire_multiple_documents");
        return;
      }
      opened = true;
      resolveChannel(
        Object.freeze({
          frame: buffered,
          onLost: (callback: () => void): void => {
            if (ended) {
              callback();
              return;
            }
            lost = callback;
          },
          close: (): void => {
            process.stdin.destroy();
          },
        }),
      );
    };
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.once("error", onEnd);
  });
}

function parseBootstrapFrame(bytes: Buffer): DesktopHostBootstrapFrame {
  const value = parseOneWireDocument(bytes);
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "schema",
      "protocolVersion",
      "bootstrapId",
      "generation",
      "inventoryDigest",
      "runtimeAdmissionSha256",
      "rootLayout",
    ])
  )
    throw unavailable("bootstrap_frame_shape_invalid");
  if (
    value.schema !== bootstrapSchema ||
    value.protocolVersion !== 1 ||
    !validHex(value.bootstrapId) ||
    !validGeneration(value.generation) ||
    !validHex(value.inventoryDigest) ||
    !validHex(value.runtimeAdmissionSha256)
  )
    throw unavailable("bootstrap_frame_binding_invalid");
  const rootLayout = parseRootLayout(value.rootLayout);
  return Object.freeze({
    bootstrapId: value.bootstrapId,
    generation: value.generation,
    inventoryDigest: value.inventoryDigest,
    runtimeAdmissionSha256: value.runtimeAdmissionSha256,
    rootLayout,
  });
}

function parseOneWireDocument(bytes: Buffer): unknown {
  if (bytes.length === 0) throw unavailable("wire_empty");
  if (bytes.length > MAX_WIRE_BYTES) throw unavailable("wire_too_long");
  if (bytes.includes(0)) throw unavailable("wire_nul_byte");
  if (bytes.includes(13)) throw unavailable("wire_carriage_return");
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw unavailable("wire_bom");
  if (bytes.at(-1) !== 10) throw unavailable("wire_not_newline_terminated");
  if (bytes.subarray(0, -1).includes(10)) throw unavailable("wire_multiple_documents");
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1));
  } catch {
    throw unavailable("wire_not_utf8");
  }
  if (
    source.length === 0 ||
    source.charCodeAt(0) === 0xfeff ||
    source.includes("\r") ||
    source.includes("\n") ||
    source.includes("\u0000")
  )
    throw unavailable("wire_text_invalid");
  try {
    return parseStrictJson(source);
  } catch {
    throw unavailable("wire_not_json");
  }
}

function parseRootLayout(value: unknown): DesktopRootLayout {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["schema", "programRoot", "dataRoot", "operationalRoot", "presentationRoot"])
  )
    throw unavailable("root_layout_shape_invalid");
  if (
    value.schema !== rootLayoutSchema ||
    !validPath(value.programRoot) ||
    !validPath(value.dataRoot) ||
    !validPath(value.operationalRoot) ||
    !validPath(value.presentationRoot)
  )
    throw unavailable("root_layout_path_invalid");
  return Object.freeze({
    programRoot: value.programRoot,
    dataRoot: value.dataRoot,
    operationalRoot: value.operationalRoot,
    presentationRoot: value.presentationRoot,
  });
}

async function validateRootLayout(layout: DesktopRootLayout, artifactRoot: string): Promise<DesktopRootLayout> {
  const localAppData = process.env.LOCALAPPDATA;
  if (!validPath(localAppData)) throw unavailable("localappdata_invalid");
  const expected = Object.freeze({
    programRoot: win32.join(localAppData, "Programs", "GameBuddy"),
    dataRoot: win32.join(localAppData, "GameBuddy", "data"),
    operationalRoot: win32.join(localAppData, "GameBuddy", "operational"),
    presentationRoot: win32.join(localAppData, "GameBuddy", "presentation"),
  });
  if (
    layout.programRoot !== expected.programRoot ||
    layout.dataRoot !== expected.dataRoot ||
    layout.operationalRoot !== expected.operationalRoot ||
    layout.presentationRoot !== expected.presentationRoot
  )
    throw unavailable("root_layout_not_launcher_shaped");

  if (!strictlyContains(layout.programRoot, artifactRoot)) throw unavailable("program_root_missing");
  const inspector = await createPublishedWindowsReparseInspector(artifactRoot);
  const roots = [layout.programRoot, layout.dataRoot, layout.operationalRoot, layout.presentationRoot] as const;
  const [chains, securities] = await Promise.all([
    Promise.all(roots.map((root) => inspectWindowsPathIdentityChain(inspector, root))),
    Promise.all(roots.map((root) => inspectWindowsPathSecurity(inspector, root))),
  ]);
  const volume = chains[0]?.at(-1)?.volumeIdentity;
  if (
    volume === undefined ||
    chains.some(
      (chain, index) =>
        !validDirectoryChain(chain, expectedChainLength(roots[index]!)) || chain.at(-1)?.volumeIdentity !== volume,
    ) ||
    securities.some((security, index) => !validRootSecurity(security, chains[index]!.at(-1), volume))
  )
    throw unavailable("root_identity_chain_invalid");
  for (const mutableRoot of [layout.dataRoot, layout.operationalRoot, layout.presentationRoot]) {
    if (strictlyContains(artifactRoot, mutableRoot) || mutableRoot === artifactRoot)
      throw unavailable("artifact_overlaps_mutable");
  }
  for (let index = 0; index < roots.length; index += 1) {
    for (let other = index + 1; other < roots.length; other += 1) {
      if (overlaps(roots[index]!, roots[other]!)) throw unavailable("root_layout_overlap");
    }
  }
  if (
    overlaps(layout.programRoot, layout.dataRoot) ||
    overlaps(layout.programRoot, layout.operationalRoot) ||
    overlaps(layout.programRoot, layout.presentationRoot)
  )
    throw unavailable("program_root_overlaps_mutable");
  return layout;
}

function validDirectoryChain(chain: readonly WindowsPathObjectIdentity[], expectedLength: number): boolean {
  return (
    chain.length === expectedLength &&
    chain.every((identity) => identity.objectKind === "directory" && !identity.isReparsePoint)
  );
}

function validRootSecurity(
  security: WindowsPathSecurity,
  chainLeaf: WindowsPathObjectIdentity | undefined,
  expectedVolume: string,
): boolean {
  return (
    security.currentUserOwner &&
    security.objectKind === "directory" &&
    !security.isReparsePoint &&
    security.volumeIdentity === expectedVolume &&
    security.volumeIdentity === chainLeaf?.volumeIdentity &&
    security.fileId === chainLeaf?.fileId
  );
}

function strictlyContains(root: string, candidate: string): boolean {
  const remainder = win32.relative(root, candidate);
  return remainder !== "" && remainder !== ".." && !remainder.startsWith("..\\");
}

function expectedChainLength(path: string): number {
  return path.slice(3).split("\\").length + 1;
}

function overlaps(first: string, second: string): boolean {
  const relativeFirst = win32.relative(first, second);
  const relativeSecond = win32.relative(second, first);
  return (
    relativeFirst === "" ||
    relativeSecond === "" ||
    (!relativeFirst.startsWith("..\\") && relativeFirst !== "..") ||
    (!relativeSecond.startsWith("..\\") && relativeSecond !== "..")
  );
}

function mintDesktopRootLayoutCapability(layout: DesktopRootLayout): DesktopRootLayoutCapability {
  const capability = Object.freeze({}) as DesktopRootLayoutCapability;
  desktopRootLayoutCapabilities.add(capability);
  desktopRootLayouts.set(capability, layout);
  return capability;
}

function consumeDesktopRootLayoutCapability(capability: DesktopRootLayoutCapability): DesktopRootLayoutCapability {
  if (!desktopRootLayoutCapabilities.delete(capability)) throw unavailable("root_layout_capability_unknown");
  if (desktopRootLayouts.get(capability) === undefined) throw unavailable("root_layout_capability_unbound");
  desktopRootLayouts.delete(capability);
  return capability;
}

async function createDesktopProductCompositionForBootstrap(
  rootAuthority: DesktopRootLayoutCapability,
  assemblyInput: DesktopHostAssemblyInput,
): Promise<DesktopPrivateHostComposition> {
  const consumedRootAuthority = consumeDesktopRootLayoutCapability(rootAuthority);
  // The composition is a static binding so the release artifact retains the
  // whole entry closure at build time.
  //
  // This is the child's longest silent stretch by construction: one call opens the
  // durable stores, provisions the semantic authority, mounts the Chat lane, builds
  // the game owner and starts the presentation admission. The launcher's silence
  // budget is therefore measured from here, which is the fact this stage exists to
  // state.
  await writeStatus("provisioning");
  return await createDesktopProductComposition(consumedRootAuthority, assemblyInput);
}

async function loadDesktopHostAssemblyInput(
  publishLaunchUrl: (launchUrl: string) => void,
  voiceSurface?: VoiceSurfaceReader,
  speechSink?: import("../../voice.js").ChatVoiceSpeechPublisher,
  listVoiceOutputDevices?: () => Promise<readonly Readonly<{ id: string; name: string }>[]>,
): Promise<DesktopHostAssemblyInput> {
  const manifestPath = process.env.GAMEBUDDY_HOST_DEPLOYMENT_MANIFEST;
  const surface = process.env.GAMEBUDDY_HOST_SURFACE;
  const tavernNarrativeGateNonceSha256 = process.env.GAMEBUDDY_TAVERN_NARRATIVE_GATE_NONCE_SHA256;
  if (manifestPath === undefined || manifestPath.length === 0) throw unavailable("deployment_manifest_env_missing");
  if (
    surface !== undefined &&
    surface !== "composed-reference-game" &&
    surface !== "chat-only" &&
    surface !== "management"
  )
    throw unavailable("surface_env_invalid");
  if (tavernNarrativeGateNonceSha256 !== undefined && !/^[a-f0-9]{64}$/.test(tavernNarrativeGateNonceSha256))
    throw unavailable("narrative_gate_nonce_env_invalid");
  let manifest;
  try {
    manifest = await loadHostDeploymentManifest(manifestPath);
  } catch {
    throw unavailable("deployment_manifest_unreadable");
  }
  return Object.freeze({
    manifest,
    ...(surface === undefined ? {} : { surface }),
    ...(tavernNarrativeGateNonceSha256 === undefined ? {} : { tavernNarrativeGateNonceSha256 }),
    ...(voiceSurface === undefined ? {} : { voiceSurface }),
    ...(speechSink === undefined ? {} : { speechSink }),
    ...(listVoiceOutputDevices === undefined ? {} : { listVoiceOutputDevices }),
    publishLaunchUrl,
  });
}

/**
 * Optional Voice surface: when the operator configured a local Voice Gateway
 * (the same env the Voice Gateway executable itself reads, so host and gateway
 * share one token source), connect a healthy client and expose its surface
 * reader. Voice is an optional capability: any connection/health failure falls
 * back to no reader (browser shows no mic icon) and never blocks the Desktop
 * composition.
 */
async function connectOptionalVoiceSurface(): Promise<
  | Readonly<{
      reader: VoiceSurfaceReader;
      /** Host-owned streaming speech sink for the Chat presentation; absent when no voice client. */
      speechSink?: import("../../voice.js").ChatVoiceSpeechPublisher;
      /** Read-only output endpoint enumeration for the settings surface. */
      listOutputDevices?: () => Promise<readonly Readonly<{ id: string; name: string }>[]>;
      close(): Promise<void>;
    }>
  | undefined
> {
  const port = process.env.GAMEBUDDY_VOICE_PORT;
  const token = process.env.GAMEBUDDY_VOICE_TOKEN;
  if (port === undefined || token === undefined || !/^\d+$/.test(port) || !/^[A-Za-z0-9_-]{16,256}$/.test(token))
    return undefined;
  const gatewayPort = Number(port);
  if (!Number.isInteger(gatewayPort) || gatewayPort < 1 || gatewayPort > 65_535) return undefined;
  try {
    const client = await connectHealthyVoiceGateway({
      port: gatewayPort,
      token: token.trim(),
    });
    if (client === undefined) return undefined;
    return Object.freeze({
      reader: client.createVoiceSurfaceReader(),
      speechSink: client.createChatVoiceStreamingSink(),
      listOutputDevices: () => client.listOutputDevices(),
      close: async () => {
        client.close();
      },
    });
  } catch {
    return undefined;
  }
}

/**
 * Host-owned one-shot publication of the composed surface launch URL. The
 * desktop launcher consumes it over the child IPC channel; production Desktop
 * spawns without an IPC channel, so the publication is a no-op there and the
 * composition stays the sole owner of the launch URL. Gate evidence failure
 * never changes the already-running product composition.
 */
function publishCompositionReady(launchUrl: string): void {
  if (typeof process.send !== "function" || process.connected !== true) return;
  try {
    process.send(
      Object.freeze({
        schema: "gamebuddy-desktop-composition-ready/v1",
        protocolVersion: 1,
        launchUrl,
      }),
    );
  } catch {
    // Gate evidence publication is best-effort; the composition is already running.
  }
}

type GuardianRecoveryOperation =
  | "recover_attempt"
  | "recovery_post_cas"
  | "recovery_role_cas_ack"
  | "recovery_finalize_ack"
  | "release";
function matchesBinding(value: Record<string, unknown>, binding: DesktopGuardianSessionBinding): boolean {
  return (
    value.bootstrapId === binding.bootstrapId &&
    value.generation === binding.generation &&
    value.inventoryDigest === binding.inventoryDigest &&
    value.runtimeAdmissionSha256 === binding.runtimeAdmissionSha256
  );
}
function validOpaque(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024;
}
function validWaitBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647;
}
function guardianRecoveryFrame(
  operation: GuardianRecoveryOperation,
  binding: DesktopGuardianSessionBinding,
  input: DesktopGuardianRecovery,
  extra: Readonly<{ privateFrame?: Uint8Array; role?: GuardianRecoveryRole }> = {},
): Record<string, unknown> {
  return Object.freeze({
    schema: guardianSessionSchema,
    protocolVersion: 1,
    operation,
    bootstrapId: binding.bootstrapId,
    generation: binding.generation,
    inventoryDigest: binding.inventoryDigest,
    runtimeAdmissionSha256: binding.runtimeAdmissionSha256,
    operationWaitBudgetMs: input.operationWaitBudgetMs,
    guardianInstanceId: input.guardianInstanceId,
    guardianEpoch: input.guardianEpoch,
    attemptId: input.attemptId,
    recoveryInstanceId: input.recoveryInstanceId,
    ...(extra.privateFrame === undefined
      ? {}
      : { privateFrame: Buffer.from(extra.privateFrame).toString("base64url") }),
    ...(extra.role === undefined ? {} : { role: extra.role }),
  });
}

function validRecoveryInput(input: DesktopGuardianRecovery): boolean {
  if (
    !validOpaque(input.guardianInstanceId) ||
    !Number.isSafeInteger(input.guardianEpoch) ||
    input.guardianEpoch < 1 ||
    !validOpaque(input.attemptId)
  )
    return false;
  if (typeof input.recoveryInstanceId !== "string" || !opaqueGuid.test(input.recoveryInstanceId)) return false;
  if (
    !validWaitBudget(input.operationWaitBudgetMs) ||
    input.operationWaitBudgetMs > MAX_GUARDIAN_OPERATION_WAIT_BUDGET_MS
  )
    return false;
  if (
    !(input.preCasFrame instanceof Uint8Array) ||
    input.preCasFrame.byteLength === 0 ||
    input.preCasFrame.byteLength > MAX_PRIVATE_FRAME_BYTES
  )
    return false;
  return typeof input.beginRecovery === "function" && typeof input.roleContained === "function";
}

/**
 * The recovery wire answers four acknowledgements with one identical key set, so
 * the accepted statuses are a function of the position the conversation reached
 * rather than of the frame: the broker reports `unavailable` both for a gate it
 * refused to open and for a role it could not classify as contained.
 */
function recoveryAcknowledgementStatus(
  value: Record<string, unknown>,
  input: DesktopGuardianRecovery,
  binding: DesktopGuardianSessionBinding,
  expectedStatuses: readonly string[],
): string | undefined {
  if (
    !exactKeys(value, recoveryAcknowledgementKeys) ||
    value.schema !== guardianSessionSchema ||
    value.protocolVersion !== 1 ||
    value.operation !== "recover_attempt" ||
    typeof value.status !== "string" ||
    !expectedStatuses.includes(value.status) ||
    !matchesBinding(value, binding) ||
    value.guardianInstanceId !== input.guardianInstanceId ||
    value.guardianEpoch !== input.guardianEpoch ||
    value.attemptId !== input.attemptId ||
    value.recoveryInstanceId !== input.recoveryInstanceId
  )
    return undefined;
  return value.status;
}

function isRecoveryClassification(value: string): value is GuardianRecoveryClassification {
  return value === "unavailable" || value === "quarantined";
}

function roleClassified(role: GuardianRecoveryRole, classification: string | undefined): GuardianRecoveryAck {
  if (classification === undefined || !isRecoveryClassification(classification))
    throw unavailable("guardian_recovery_classification_invalid");
  return Object.freeze({ outcome: "role_classified", role, classification });
}

/**
 * Runs one durable role CAS, tolerating the one rejection a resumed recovery
 * legitimately meets.
 *
 * A recovery that crashed between a role's durable CAS and that role's CAS
 * acknowledgement comes back with the native side classifying the role
 * contained again while the durable record already says so too. The durable
 * engine reports exactly that case with its shared typed refusal instead of
 * re-transitioning, and the record agreeing with the native classification is
 * not a failure, so the conversation continues at the same acknowledgement
 * position.
 *
 * Nothing is retried to make that work and no frame is written twice: the
 * resume repeats no native step. Every other rejection is a live CAS failure
 * that must still close the session, because a role the durable record did not
 * accept is not a containment.
 */
async function recordRecoveredRole(input: DesktopGuardianRecovery, role: GuardianRecoveryRole): Promise<void> {
  try {
    await input.roleContained(role);
  } catch (error) {
    if (!(error instanceof ContainmentRoleAlreadyContainedError)) throw error;
  }
}

/**
 * Drives the complete bounded recovery conversation the Desktop broker serves.
 *
 * The broker answers two written frames with one acknowledgement (the post-CAS
 * binding and the native recover attempt both precede the first role
 * classification) and it only writes a role classification once the durable step
 * it belongs to has run, so the waiter for each acknowledgement is installed
 * before the frames it answers are written. A conversation that does not reach
 * its exact terminal acknowledgement fails closed: an uncertain native recovery
 * is never reported as containment. The one durable rejection it does accept is
 * a role the record already holds as contained, which is what a resumed recovery
 * meets and not an uncertainty.
 *
 * Exported for the focused protocol test; the frame order above only exists here.
 */
export async function driveGuardianRecoveryConversation(
  transport: DesktopGuardianRecoveryTransport,
  binding: DesktopGuardianSessionBinding,
  input: DesktopGuardianRecovery,
): Promise<GuardianRecoveryAck> {
  if (!validRecoveryInput(input)) throw unavailable("guardian_recovery_input_invalid");
  // Gate. The broker injects the native recovery token into this one frame, and
  // it opens the gate only while it holds the exact recorded lease binding.
  const gate = transport.receive();
  transport.write(guardianRecoveryFrame("recover_attempt", binding, input, { privateFrame: input.preCasFrame }));
  const gateStatus = recoveryAcknowledgementStatus(await gate, input, binding, ["recovery_accepted", "unavailable"]);
  // `unavailable` at this position is the gate refusing to open: nothing
  // downstream ran, no durable CAS may run, and the previous lease stays
  // authority.
  if (gateStatus === undefined) throw unavailable("guardian_recovery_gate_acknowledgement_invalid");
  if (gateStatus === "unavailable") return Object.freeze({ outcome: "gate_held" as const });
  // The durable recovering CAS may only run while the gate is held, and the
  // post-CAS binding it produces is validated against that exact gate, so it
  // cannot be an input.
  const postCasFrame = await input.beginRecovery();
  if (
    !(postCasFrame instanceof Uint8Array) ||
    postCasFrame.byteLength === 0 ||
    postCasFrame.byteLength > MAX_PRIVATE_FRAME_BYTES
  )
    throw unavailable("guardian_recovery_post_cas_frame_invalid");
  // One acknowledgement answers these two frames: the post-CAS binding and the
  // native recover attempt the broker rebuilds from the correlation alone.
  const player = transport.receive();
  transport.write(guardianRecoveryFrame("recovery_post_cas", binding, input, { privateFrame: postCasFrame }));
  transport.write(guardianRecoveryFrame("recover_attempt", binding, input));
  const playerStatus = recoveryAcknowledgementStatus(await player, input, binding, [
    "player_contained",
    "unavailable",
    "quarantined",
  ]);
  if (playerStatus === undefined) throw unavailable("guardian_recovery_player_acknowledgement_invalid");
  if (playerStatus !== "player_contained") return roleClassified("playerHost", playerStatus);
  await recordRecoveredRole(input, "playerHost");
  const ai = transport.receive();
  transport.write(guardianRecoveryFrame("recovery_role_cas_ack", binding, input, { role: "playerHost" }));
  const aiStatus = recoveryAcknowledgementStatus(await ai, input, binding, [
    "ai_contained",
    "unavailable",
    "quarantined",
  ]);
  if (aiStatus === undefined) throw unavailable("guardian_recovery_ai_acknowledgement_invalid");
  if (aiStatus !== "ai_contained") return roleClassified("aiClient", aiStatus);
  await recordRecoveredRole(input, "aiClient");
  const settled = transport.receive();
  transport.write(guardianRecoveryFrame("recovery_role_cas_ack", binding, input, { role: "aiClient" }));
  transport.write(guardianRecoveryFrame("recovery_finalize_ack", binding, input));
  // The release closes the native control pipe and the recovery gate, so it is
  // the last frame this conversation ever writes.
  transport.write(guardianRecoveryFrame("release", binding, input));
  const settledStatus = recoveryAcknowledgementStatus(await settled, input, binding, ["contained"]);
  if (settledStatus !== "contained") throw unavailable("guardian_recovery_settled_acknowledgement_invalid");
  return Object.freeze({ outcome: "contained" as const });
}

/**
 * Publishes one informational status frame on the SAME channel and the SAME framing as
 * the acknowledgement: one JSON object plus one newline, written before it.
 *
 * The acknowledgement keeps its exact meaning - ready for service - and stays the only
 * success signal. This frame exists because one binary signal plus a timer cannot
 * distinguish a child that is slow from one that is waiting for its player from one
 * that is wedged, and all three were being guessed at, wrongly, from the same silence.
 *
 * `waitingForPlayerInput` names the human decision the child is about to wait for,
 * which is the one fact that suspends the launcher's silence watch: a child waiting for
 * its player must never be killed for being quiet.
 */
async function writeStatus(stage: string, waitingForPlayerInput?: string): Promise<void> {
  if (!statusToken.test(stage) || (waitingForPlayerInput !== undefined && !statusToken.test(waitingForPlayerInput)))
    throw unavailable("status_stage_token_invalid");
  const bytes = Buffer.from(
    `${JSON.stringify({
      schema: statusSchema,
      protocolVersion: 1,
      stage,
      ...(waitingForPlayerInput === undefined ? {} : { waitingForPlayerInput }),
    })}\n`,
    "utf8",
  );
  if (bytes.length > MAX_WIRE_BYTES) throw unavailable("status_frame_too_long");
  await new Promise<void>((resolveWrite) => {
    // Informational only. The write is awaited so the frame cannot be reordered behind
    // the work it announces, and a broken status channel is swallowed here: what must
    // fail closed is the acknowledgement's own write, not this one. The listener is
    // removed on both paths, so nothing is left attached to the stream.
    const onError = (): void => {
      process.stdout.off("error", onError);
      resolveWrite();
    };
    process.stdout.once("error", onError);
    process.stdout.write(bytes, () => {
      process.stdout.off("error", onError);
      resolveWrite();
    });
  });
}

/**
 *
 * The composed root owns the process's single session, cookie and CSRF authority, and a delegated Tavern
 * mount refuses a second bootstrap chain by design - so every launched surface exchanges its one-time token
 * at the composed route, and the cookie it returns carries the /api/tavern/v1/* routes. Publishing that
 * here is what stops a client from reconstructing a route it merely used to know.
 */
function sessionEntryForSurface(_surface: string | undefined): Readonly<Record<string, unknown>> {
  return Object.freeze({
    kind: "http",
    method: "POST",
    route: "/api/composed-reference-game/v1/bootstrap",
    bodyKeys: Object.freeze(["apiVersion", "bootstrapToken"]),
  });
}

async function writeAcknowledgement(frame: DesktopHostBootstrapFrame): Promise<void> {
  const acknowledgement = Buffer.from(
    `${JSON.stringify({
      schema: bootstrapSchema,
      protocolVersion: 1,
      status: "accepted",
      bootstrapId: frame.bootstrapId,
      generation: frame.generation,
      inventoryDigest: frame.inventoryDigest,
      runtimeAdmissionSha256: frame.runtimeAdmissionSha256,
      rootLayoutSchema,
      // The whole exit reclamation's deadline, in milliseconds. The launcher waits this long
      // for this process to leave before it treats it as hung and terminates it, and this is
      // the only copy of that number: it is derived from the reclamation's own step table
      // (`desktop-host-reclamation.ts`), so a launcher constant cannot drift away from it.
      drainDeadlineMs: DESKTOP_HOST_DRAIN_DEADLINE_MS,
      // The point at which this process has already named a step as stuck if the step it is inside
      // is an ordinary one. The launcher shows its second closing copy - "still finishing" - from
      // here, and reads the number rather than keeping one: it comes from the same table as the
      // deadline above.
      stepHangDeadlineMs: DESKTOP_HOST_STEP_HANG_DEADLINE_MS,
      sessionEntry: sessionEntryForSurface(process.env.GAMEBUDDY_HOST_SURFACE),
    })}\n`,
    "utf8",
  );
  if (acknowledgement.length > MAX_WIRE_BYTES) throw unavailable("acknowledgement_too_long");
  await new Promise<void>((resolveWrite, rejectWrite) => {
    process.stdout.once("error", rejectWrite);
    process.stdout.end(acknowledgement, () => {
      process.stdout.off("error", rejectWrite);
      resolveWrite();
    });
  });
}

/**
 * The one wait a launched Host parks on, and the liveness handle that makes parking possible.
 *
 * ADR-0012 §6.3/§9.3: the controller channel's end is the SUFFICIENT AND ONLY trigger - no signal,
 * no IPC message, no second source. The launcher gives this child no console and no Node IPC
 * channel (the readiness publication over one is a no-op in production), so both of those were
 * paths nothing in the product could ever drive. `request()` is therefore one caller: `onLost`.
 */
function waitForTermination(): Readonly<{
  promise: Promise<void>;
  /**
   * Requests the clean shutdown the controller channel's end means. Its caller is
   * evidence the owner is gone, not a capability: it grants nothing a launcher could
   * not already do by terminating this process.
   */
  request: () => void;
  dispose: () => void;
}> {
  let request: () => void = () => {};
  let dispose: () => void = () => {};
  const promise = new Promise<void>((resolveTermination) => {
    const livenessHandle = setInterval(() => {}, 2_147_483_647);
    let settled = false;
    // Cleanup only - it does not itself terminate, so a caller that abandons the
    // wait (a failed acknowledgement, say) does not race the close path.
    dispose = () => {
      clearInterval(livenessHandle);
    };
    request = () => {
      if (settled) return;
      settled = true;
      clearInterval(livenessHandle);
      resolveTermination();
    };
  });
  return {
    promise,
    request,
    dispose,
  };
}

function validHex(value: unknown): value is string {
  return typeof value === "string" && sha256.test(value);
}

function validGeneration(value: unknown): value is string {
  return typeof value === "string" && generation.test(value);
}

function validPath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length < 4 ||
    value.length > 32 * 1024 ||
    value.includes("/") ||
    !/^[A-Za-z]:\\/.test(value) ||
    win32.normalize(value) !== value
  )
    return false;
  const components = value.slice(3).split("\\");
  return (
    components.length > 0 &&
    components.every(
      (component) =>
        component.length > 0 &&
        component !== "." &&
        component !== ".." &&
        !/[\\/:*?<>"|\u0000-\u001f]/.test(component) &&
        !component.endsWith(".") &&
        !component.endsWith(" "),
    )
  );
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The one refusal this wire throws, named by the check that refused.
 *
 * Every call site passes its own bounded token, so the launcher's
 * `dialogue_exited_before_ready:<code>:<stderr>` and an operator reading the
 * child's stderr learn WHICH admission refused instead of the single
 * `desktop_runtime_bootstrap_unavailable` twenty different causes all produced.
 * The wrapper is declared once, in the session contract both this wire and the
 * contained runtime read (`DESKTOP_BOOTSTRAP_REFUSAL_PREFIX`).
 */
function unavailable(reason: string): Error {
  return new Error(`${DESKTOP_BOOTSTRAP_REFUSAL_PREFIX}${reason}`);
}

/**
 * The same refusal, carrying the one fact `command` needs about it: it never reached the socket.
 *
 * The message is built by `unavailable`, so a caller's code and the launcher's
 * `dialogue_exited_before_ready:<code>:<stderr>` read exactly as they did before this distinction existed.
 */
