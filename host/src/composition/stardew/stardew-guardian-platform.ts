/**
 * Stardew Guardian platform adapter (composition-owned).
 *
 * ADR-0007 Shape B: the game-facing contract exposes only a typed game-facts
 * producer and must never expose `Uint8Array` or any other platform-frame
 * representation. Host composition privately binds the selected game producer
 * to the platform encoder and the authenticated session. This module is that
 * binding for the Stardew game adapter, which is why it lives under
 * `host/src/composition` and not under `games/stardew`.
 *
 * Nothing here is generic: the plan schema, the executable/environment rules
 * and the frame bytes mirror exactly what the native Guardian
 * `GuardianPrivateLaunchIngress` parses, and the platform transport is the
 * authenticated `DesktopGuardianSession`.
 */
import { randomUUID } from "node:crypto";

import type {
  DesktopGuardianSession,
  GuardianRoleExit,
} from "../../containment/auth/desktop-guardian-session.internal.js";
import type { ContainedGameRuntimePlatform } from "../../containment/runtime/core/contained-game-runtime.js";
import type {
  RecoverableContainedGameRuntime,
  RecoveryOperation,
  RedactedRecoveryOutcome,
  TypedPrivateGameFact,
  TypedPrivateGameFacts,
} from "../../containment/runtime/contract/game-runtime.js";
import {
  consumeStardewBootstrapGuardianOwnerBinding,
  createStardewBootstrapGuardianOwnerBinding,
  finalizeRecoveredPlayerHostAiSettledRuntimeAttempt,
  finalizeRecoveredPlayerHostContainedRuntimeAttempt,
  settleOwnedPlayerHostContainedRuntimeAttempt,
  type StardewBootstrapOwnerRecoveryDrive,
  type StardewPlayerHostRuntimeLaunchCollaborator,
} from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.core.internal.js";
import type { StardewOwnedPlayerHostBootstrap } from "../../games/stardew/lifecycle/stardew-private-bootstrap-composer.js";
import type {
  StardewOwnerRecoveryDriver,
  StardewOwnerRecoveryRequest,
} from "../../games/stardew/lifecycle/stardew-lifecycle-platform-ports.js";
import { STARDEW_NATIVE_ROLE_ENVIRONMENT_KEYS } from "./stardew-native-role-launch-plan.private.js";
import { createContainedGameRuntime } from "../../containment/runtime/core/contained-game-runtime.js";

/**
 * One bounded arm/contain wait budget for the Desktop product composition.
 * This transport/operation horizon is deliberately separate from the
 * lifecycle-created RoleLaunchOperation deadline (the launch decision owns
 * that; the deadline is never derived from a bootstrap/browser/owner timeout).
 */
export const DESKTOP_RUNTIME_OPERATION_WAIT_BUDGET_MS = 60_000;

type NativeRole = "player_host" | "ai_client";

const STARDEW_NATIVE_ENVIRONMENT_ALLOWLIST = new Set<string>(STARDEW_NATIVE_ROLE_ENVIRONMENT_KEYS);
const PLAN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NativeRoleLaunchPlan = Readonly<{
  readonly guardianInstanceId: string;
  readonly guardianEpoch: number;
  readonly attemptId: string;
  readonly planId: string;
  readonly role: NativeRole;
  readonly deadlineUnixMs: number;
  readonly executable: string;
  readonly cwd: string;
  readonly arguments: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
}>;

type NativeRoleLaunchPlanInput = Readonly<{
  readonly guardianInstanceId: string;
  readonly guardianEpoch: number;
  readonly attemptId: string;
  readonly role: NativeRole;
  readonly deadlineUnixMs: number;
  readonly executable: string;
  readonly cwd: string;
  readonly arguments: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
}>;

/** Fully qualified Windows drive path exactly as `Path.IsPathFullyQualified` plus size/NUL constraints. */
export function isFullyQualifiedWindowsPath(value: string): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 32_767 || value.includes("\0")) return false;
  return /^[A-Za-z]:[\\/]/.test(value);
}

/**
 * The widest positive integer the native Guardian accepts for an int32 field.
 *
 * The native reads these with `TryGetInt32` (`GuardianPrivateLaunchIngress.Int`
 * and `GuardianRecoveryIngress`), so a wider value would be emitted here and
 * then refused by the native as an invalid request. Bounding it on this side
 * keeps the failure where it can still carry a bounded code.
 */
const NATIVE_POSITIVE_INT32_MAX = 2_147_483_647;

/** Exactly the int32 domain the native parses for epoch and record revision. */
function isNativePositiveInt32(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= NATIVE_POSITIVE_INT32_MAX;
}

/**
 * Validates and freezes one exact native role launch plan. Every rule mirrors
 * `GuardianPrivateLaunchIngress.ParseLaunch`; any violation means the frame
 * would be rejected by the native Guardian, so the plan fails closed here.
 */
function modelNativeRoleLaunchPlan(input: NativeRoleLaunchPlanInput): NativeRoleLaunchPlan {
  if (
    typeof input.guardianInstanceId !== "string" ||
    input.guardianInstanceId.length === 0 ||
    input.guardianInstanceId.length > 1024
  )
    throw new Error("stardew_native_launch_plan_guardian_instance_invalid");
  if (!isNativePositiveInt32(input.guardianEpoch)) throw new Error("stardew_native_launch_plan_guardian_epoch_invalid");
  if (typeof input.attemptId !== "string" || input.attemptId.length === 0 || input.attemptId.length > 1024)
    throw new Error("stardew_native_launch_plan_attempt_invalid");
  if (
    !Number.isSafeInteger(input.deadlineUnixMs) ||
    input.deadlineUnixMs <= Date.now() ||
    input.deadlineUnixMs - Date.now() > 2_147_483_647
  )
    throw new Error("stardew_native_launch_plan_deadline_invalid");
  if (input.role !== "player_host" && input.role !== "ai_client")
    throw new Error("stardew_native_launch_plan_role_invalid");
  if (!isFullyQualifiedWindowsPath(input.executable)) throw new Error("stardew_native_launch_plan_executable_invalid");
  if (!isFullyQualifiedWindowsPath(input.cwd)) throw new Error("stardew_native_launch_plan_cwd_invalid");
  const args = Array.isArray(input.arguments) ? input.arguments : [...input.arguments];
  if (
    args.length > 128 ||
    args.some(
      (argument) =>
        typeof argument !== "string" || argument.length === 0 || argument.length > 4096 || argument.includes("\0"),
    )
  )
    throw new Error("stardew_native_launch_plan_arguments_invalid");
  if (typeof input.environment !== "object" || input.environment === null || Array.isArray(input.environment))
    throw new Error("stardew_native_launch_plan_environment_invalid");
  const environment: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(input.environment)) {
    if (!STARDEW_NATIVE_ENVIRONMENT_ALLOWLIST.has(name))
      throw new Error("stardew_native_launch_plan_environment_key_disallowed");
    if (seen.has(name.toLowerCase())) throw new Error("stardew_native_launch_plan_environment_duplicate");
    seen.add(name.toLowerCase());
    if (typeof value !== "string" || value.includes("\0"))
      throw new Error("stardew_native_launch_plan_environment_value_invalid");
    environment[name] = value;
  }
  for (const key of STARDEW_NATIVE_ROLE_ENVIRONMENT_KEYS) {
    if (!Object.hasOwn(environment, key)) throw new Error("stardew_native_launch_plan_environment_required_missing");
  }
  const planId = randomUUID();
  if (!(typeof planId === "string" && planId.length === 36 && PLAN_ID_PATTERN.test(planId)))
    throw new Error("stardew_native_launch_plan_id_invalid");
  return Object.freeze({
    guardianInstanceId: input.guardianInstanceId,
    guardianEpoch: input.guardianEpoch,
    attemptId: input.attemptId,
    planId,
    role: input.role,
    deadlineUnixMs: input.deadlineUnixMs,
    executable: input.executable,
    cwd: input.cwd,
    arguments: Object.freeze([...args]),
    environment: Object.freeze({ ...environment }),
  });
}

/** Encodes one modeled native plan as the exact Guardian JSON frame bytes. */
function encodeNativeRoleLaunchPlan(plan: NativeRoleLaunchPlan): Uint8Array {
  const encoded = JSON.stringify({
    guardianInstanceId: plan.guardianInstanceId,
    guardianEpoch: plan.guardianEpoch,
    attemptId: plan.attemptId,
    planId: plan.planId,
    role: plan.role,
    deadlineUnixMs: plan.deadlineUnixMs,
    executable: plan.executable,
    cwd: plan.cwd,
    arguments: plan.arguments,
    environment: plan.environment,
  });
  if (encoded === undefined) throw new Error("stardew_native_launch_plan_encoding_failed");
  return new TextEncoder().encode(encoded);
}

/** Native `GuardianRecoveryIngress` opaque-correlation shape (GUID "D"). */
const RECOVERY_OPAQUE_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Native `GuardianRecoveryIngress` lease/Job name shape (`Local\` + opaque leaf). */
const RECOVERY_GUARDIAN_NAME = /^Local\\[A-Za-z0-9_-]{1,128}$/;
/** Native `GuardianRecoveryIngress` role-state vocabulary. */
const RECOVERY_ROLE_STATES = new Set(["reserved", "armed", "active", "closing", "contained"]);

/**
 * Reads one typed recovery fact. The recovery bodies are exact key sets rather
 * than arbitrary bags, so a missing fact fails closed here instead of reaching
 * the authenticated session as a frame the native parser would reject.
 */
function requireRecoveryFact(facts: TypedPrivateGameFacts, key: string): TypedPrivateGameFact {
  const value = facts[key];
  if (value === undefined) throw new Error(`contained game runtime: recovery facts are missing ${key}`);
  return value;
}

function requireRecoveryOpaqueGuid(facts: TypedPrivateGameFacts, key: string): string {
  const value = requireRecoveryFact(facts, key);
  if (typeof value !== "string" || !RECOVERY_OPAQUE_GUID.test(value))
    throw new Error(`contained game runtime: recovery fact ${key} is not an opaque guid`);
  return value;
}

function requireRecoveryPositiveInteger(facts: TypedPrivateGameFacts, key: string): number {
  const value = requireRecoveryFact(facts, key);
  if (!isNativePositiveInt32(value))
    throw new Error(`contained game runtime: recovery fact ${key} is not a positive integer`);
  return value;
}

function requireRecoveryGuardianName(facts: TypedPrivateGameFacts, key: string): string {
  const value = requireRecoveryFact(facts, key);
  if (typeof value !== "string" || !RECOVERY_GUARDIAN_NAME.test(value))
    throw new Error(`contained game runtime: recovery fact ${key} is not a guardian name`);
  return value;
}

function requireRecoveryRoleState(facts: TypedPrivateGameFacts, key: string): string {
  const value = requireRecoveryFact(facts, key);
  if (typeof value !== "string" || !RECOVERY_ROLE_STATES.has(value))
    throw new Error(`contained game runtime: recovery fact ${key} is not a role state`);
  return value;
}

/**
 * Encodes one recovery body with the key order both bodies are documented in.
 *
 * That order is a convention rather than a gate: the only place it is checked is
 * the Desktop broker's tokenless pre-CAS check (which compares the five body keys
 * as an ordinal sequence), while the native parser is key-set based
 * (`GuardianProtocol.RequireExactKeys` compares the key count and the membership)
 * and nothing checks the order of the post-CAS body that
 * `GuardianRecoveryIngress.ParsePostCas` reads. Emitting it in this order keeps
 * both bodies readable and matches what the one order-checking consumer expects.
 */
function encodeRecoveryBody(body: Readonly<Record<string, string | number>>, name: string): Uint8Array {
  const encoded = JSON.stringify(body);
  if (encoded === undefined) throw new Error(`contained game runtime: ${name} encoding failed`);
  return new TextEncoder().encode(encoded);
}

/**
 * Tokenless pre-CAS gate body. The Desktop supervisor injects the recovery token
 * into this one frame (`InjectRecoveryToken`) and the broker accepts only these
 * five keys, so a token of the Host's own can never appear here.
 */
function encodeRecoveryPreCasFrame(
  correlation: Readonly<{ guardianInstanceId: string; guardianEpoch: number; attemptId: string }>,
  gateFacts: TypedPrivateGameFacts,
): Uint8Array {
  return encodeRecoveryBody(
    {
      guardianInstanceId: correlation.guardianInstanceId,
      guardianEpoch: correlation.guardianEpoch,
      attemptId: correlation.attemptId,
      bindingRevision: requireRecoveryOpaqueGuid(gateFacts, "bindingRevision"),
      leaseName: requireRecoveryGuardianName(gateFacts, "leaseName"),
    },
    "recovery gate frame",
  );
}

/**
 * Post-CAS binding body of the durable recovering successor. It is written to
 * the native pipe unchanged, so it carries exactly the keys `ParsePostCas`
 * reads; the native parser remains the authority on the gate correlation it must
 * still match.
 */
function encodeRecoveryPostCasFrame(
  correlation: Readonly<{
    guardianInstanceId: string;
    guardianEpoch: number;
    attemptId: string;
    recoveryInstanceId: string;
  }>,
  successorFacts: TypedPrivateGameFacts,
): Uint8Array {
  return encodeRecoveryBody(
    {
      guardianInstanceId: correlation.guardianInstanceId,
      guardianEpoch: correlation.guardianEpoch,
      attemptId: correlation.attemptId,
      recoveryInstanceId: correlation.recoveryInstanceId,
      bindingRevision: requireRecoveryOpaqueGuid(successorFacts, "bindingRevision"),
      ownerRecordRevision: requireRecoveryPositiveInteger(successorFacts, "ownerRecordRevision"),
      leaseName: requireRecoveryGuardianName(successorFacts, "leaseName"),
      playerJobName: requireRecoveryGuardianName(successorFacts, "playerJobName"),
      aiJobName: requireRecoveryGuardianName(successorFacts, "aiJobName"),
      playerHostState: requireRecoveryRoleState(successorFacts, "playerHostState"),
      aiClientState: requireRecoveryRoleState(successorFacts, "aiClientState"),
    },
    "recovery post-CAS frame",
  );
}

/**
 * The platform the Desktop composition binds to one authenticated Guardian
 * session: the generic contained-runtime transport plus the one fact about the
 * game process only the Guardian can know.
 *
 * `readPlayerHostRoleExit` answers the player-role exit the Guardian reported on
 * this exact session - the native exit code the game process ended with - or null
 * while none has been reported. Null is "unknown", never "still running": the
 * Guardian reports an exit when it observes one, and a session that carries no
 * such event has told this layer nothing about the process either way.
 */
export type DesktopGuardianGameRuntimePlatform = ContainedGameRuntimePlatform &
  Readonly<{ readPlayerHostRoleExit(): GuardianRoleExit | null }>;

/**
 * Reads the recovery half off a collaborator value.
 *
 * The collaborator a consumer receives is declared by the game layer, which
 * cannot name this half, so exactly one reader exists — next to the factory that
 * installs the member — instead of every consumer casting a shape it cannot
 * check. A collaborator that does not carry the member reads as `undefined`, and
 * its consumer must turn that into a refusal: a recovery that cannot be driven
 * must never be reported as one that ran.
 *
 * Both members are required, not just `recover`: a drive that cannot finalize is
 * not a usable recovery drive, because taking an attempt through its recovery
 * and then leaving it non-terminal is precisely the state that keeps the
 * registration occupied forever. Refusing such a collaborator here fails closed
 * BEFORE any native recovery runs, instead of after a native recovery has
 * already changed the attempt and cannot be repeated.
 */
export function readStardewOwnerRecoveryDriver(
  collaborator: StardewPlayerHostRuntimeLaunchCollaborator,
): StardewOwnerRecoveryDriver | undefined {
  const candidate = collaborator as Partial<StardewOwnerRecoveryDriver>;
  return typeof candidate.recover === "function" && typeof candidate.finalizeRecovered === "function"
    ? (candidate as StardewOwnerRecoveryDriver)
    : undefined;
}

/**
 * Runtime containment horizon for one owned Player Host attempt. It is invoked
 * only for roles launched through the contained runtime; the generic runtime
 * rejects contain of a role it never launched.
 */
export type StardewContainedRuntimeTeardown = Readonly<{
  containPlayerHost(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  containAiClient(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  settle(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
  recover(
    owner: StardewOwnedPlayerHostBootstrap,
    request: StardewOwnerRecoveryRequest,
  ): Promise<RedactedRecoveryOutcome>;
  finalizeRecovered(owner: StardewOwnedPlayerHostBootstrap, request: StardewOwnerRecoveryRequest): Promise<void>;
  finalizeRecoveredAiSettled(
    owner: StardewOwnedPlayerHostBootstrap,
    request: StardewOwnerRecoveryRequest,
  ): Promise<void>;
  close(owner: StardewOwnedPlayerHostBootstrap): Promise<void>;
}>;

/** The drive's own bounded refusal for a recovery whose native gate was HELD. */
export const STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL = "stardew_owner_recovery_gate_held";

/** The drive's own bounded refusal for the AI-side recovery terminal. */
export const STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED = "stardew_owner_recovery_ai_settled_player_preserved";

/** Adapts the composition collaborator's per-owner runtime into the lifetime-owned containment seam. */
export function containedRuntimeTeardownFromCollaborator(
  runtimeLaunch: StardewPlayerHostRuntimeLaunchCollaborator,
): StardewContainedRuntimeTeardown {
  const recoveryDriver = readStardewOwnerRecoveryDriver(runtimeLaunch);
  return Object.freeze({
    containPlayerHost: async (owner) => {
      const outcome = await runtimeLaunch.containPlayerHost(owner);
      if (outcome.status !== "succeeded") throw new Error("stardew_contained_player_host_contain_failed");
    },
    containAiClient: async (owner) => {
      const outcome = await runtimeLaunch.containAiClient(owner);
      if (outcome.status !== "succeeded") throw new Error("stardew_contained_ai_client_contain_failed");
    },
    recover: async (owner, request) => {
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      return recoveryDriver.recover(owner, request);
    },
    finalizeRecovered: async (owner, request) => {
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      await recoveryDriver.finalizeRecovered(owner, request);
    },
    finalizeRecoveredAiSettled: async (owner, request) => {
      if (recoveryDriver === undefined) throw new Error("stardew_contained_recovery_drive_unavailable");
      await finalizeRecoveredPlayerHostAiSettledRuntimeAttempt(owner, request.recoveryInstanceId);
    },
    close: async (owner) => runtimeLaunch.close(owner),
    settle: async (owner) => runtimeLaunch.settle(owner),
  });
}

/**
 * One bounded recovery of an attempt whose durable record is not terminal,
 * closed out in the same step: drive the existing per-owner recovery seam, and
 * when that recovery reached one of the two terminal outcomes the Host accepts
 * - containment, or the AI-side terminal where the player's world was
 * deliberately preserved - finalize it so the attempt's parent record becomes
 * terminal and its registration pointer is released. A recovery that reached
 * neither is not finalized at all.
 */
export async function driveStardewOwnedPlayerHostRecovery(
  teardown: StardewContainedRuntimeTeardown | undefined,
  owner: StardewOwnedPlayerHostBootstrap,
  request: StardewOwnerRecoveryRequest,
): Promise<void> {
  if (teardown === undefined) throw new Error("stardew_owner_recovery_seam_unavailable");
  const outcome = await teardown.recover(owner, request);
  if (outcome.status === "gate_held") throw new Error(STARDEW_OWNER_RECOVERY_GATE_HELD_REFUSAL);
  if (outcome.status === "ai_settled_player_preserved") {
    await teardown.finalizeRecoveredAiSettled(owner, request);
    throw new Error(STARDEW_OWNER_RECOVERY_AI_SETTLED_PLAYER_PRESERVED);
  }
  if (outcome.status !== "recovered") throw new Error("stardew_owner_recovery_unavailable");
  await teardown.finalizeRecovered(owner, request);
}

/**
 * Builds the composition-owned contained launch seam for both roles. The
 * runtime binding uses the Stardew owner's Guardian correlation
 * (guardianInstanceId/guardianEpoch/attemptId) plus the composition's fixed
 * arm/contain operation wait budget; the launch deadline arrives per
 * invocation from the lifecycle's RoleLaunchOperation and is never owned
 * here. One `ContainedGameRuntime` is bound per owner and retained: the
 * Player Host and AI-client roles share the exact arm/launch/contain/close
 * sequence on that runtime, so no owner ever reuses another owner's state
 * and the platform session closes exactly once.
 *
 * Every member of the returned collaborator that the contract declares to
 * resolve a `Promise` is `async`, so its guards (an unknown owner, a consumed
 * owner binding, a malformed recovery actor) refuse as a rejection. The
 * adapters that forward these members are themselves `async` and await them,
 * and their consumers await the result (or attach only a rejection handler), so
 * keeping the members `async` here is what puts every refusal on the returned
 * promise instead of letting it escape the consumer's frame as an unhandled
 * exception. The one member that is not a promise is the synchronous
 * `recovery(owner)` accessor, whose own refusal shape is unchanged.
 */
export function createStardewPlayerHostRuntimeLaunchCollaboratorFactory(
  platform: DesktopGuardianGameRuntimePlatform,
): StardewPlayerHostRuntimeLaunchCollaborator & StardewOwnerRecoveryDriver {
  // The Guardian owner binding is one-shot per owner; the contained runtime
  // for that owner is therefore bound once and retained here. A launch retry
  // after a pre-claim failure reuses the exact bound runtime, while a post-
  // claim failure is terminal in the owning lifecycle and never calls back here.
  const runtimesByOwner = new WeakMap<StardewOwnedPlayerHostBootstrap, RecoverableContainedGameRuntime>();
  // The arm frame the contained runtime needs and the durable transition port a
  // recovery drive needs are two halves of the same one-shot binding, so it is
  // consumed exactly once here and both halves are read from that single
  // consumption. That keeps one owner path, one durable read/write seam, and
  // makes the recovery drive reachable before any launch.
  const ownerBindings = new WeakMap<
    StardewOwnedPlayerHostBootstrap,
    ReturnType<typeof consumeStardewBootstrapGuardianOwnerBinding>
  >();
  const ownerBindingFor = (
    owner: StardewOwnedPlayerHostBootstrap,
  ): ReturnType<typeof consumeStardewBootstrapGuardianOwnerBinding> => {
    let binding = ownerBindings.get(owner);
    if (binding === undefined) {
      binding = consumeStardewBootstrapGuardianOwnerBinding(createStardewBootstrapGuardianOwnerBinding(owner));
      ownerBindings.set(owner, binding);
    }
    return binding;
  };
  const recoveryDrives = new WeakMap<StardewOwnedPlayerHostBootstrap, StardewBootstrapOwnerRecoveryDrive>();
  // One drive per owner, read from the same consumption the contained runtime
  // uses. Both the drive reader and the recovery drive go through this, so a
  // recovery and a later launch can never open two owner paths or two durable
  // seams for one attempt.
  const recoveryDriveFor = (owner: StardewOwnedPlayerHostBootstrap): StardewBootstrapOwnerRecoveryDrive => {
    let drive = recoveryDrives.get(owner);
    if (drive === undefined) {
      const { recoveryGateBinding, transitions } = ownerBindingFor(owner);
      drive = Object.freeze({ recoveryGateBinding, transitions });
      recoveryDrives.set(owner, drive);
    }
    return drive;
  };
  // Roles this attempt actually launched. Settlement must catch the durable
  // record up from `armed` through exactly these roles, never an invented one.
  const launchedRolesByOwner = new WeakMap<StardewOwnedPlayerHostBootstrap, Set<"playerHost" | "aiClient">>();
  const launchedRolesFor = (owner: StardewOwnedPlayerHostBootstrap): Set<"playerHost" | "aiClient"> => {
    let roles = launchedRolesByOwner.get(owner);
    if (roles === undefined) {
      roles = new Set<"playerHost" | "aiClient">();
      launchedRolesByOwner.set(owner, roles);
    }
    return roles;
  };
  const runtimeFor = (owner: StardewOwnedPlayerHostBootstrap): RecoverableContainedGameRuntime => {
    let runtime = runtimesByOwner.get(owner);
    if (runtime === undefined) {
      // The consumed binding is this composition seam's, and this seam is the
      // only layer that holds the exact owner, so it owns both the native
      // correlation and the durable owner-record transitions. The retired
      // game-layer Guardian owner seam did the same work from the wrong layer
      // and had no production consumer.
      const { armFrame } = ownerBindingFor(owner);
      const binding = Object.freeze({
        guardianInstanceId: armFrame.guardianInstanceId,
        guardianEpoch: armFrame.guardianEpoch,
        attemptId: armFrame.attemptId,
        operationWaitBudgetMs: DESKTOP_RUNTIME_OPERATION_WAIT_BUDGET_MS,
        // The four durable arm binding facts the native arm body carries. They
        // have no other production consumer (the correlation triple above is all
        // the launch/contain/settle path needs), so the arm encoder is their only
        // reader - and they come from the exact owner record the recovery and
        // launch paths read, never from a launch fact bag.
        armFacts: Object.freeze({
          revision: armFrame.revision,
          leaseName: armFrame.leaseName,
          playerJobName: armFrame.playerJobName,
          aiJobName: armFrame.aiJobName,
        }),
      });
      const core = createContainedGameRuntime(platform, binding);
      runtime = Object.freeze({
        ...core,
        /**
         * The owner-held recovery half of this runtime: the generic contract's
         * `recover` member bound to the exact owner this runtime was created
         * for. The platform owns the frame order and the bounded waits, the
         * operation carries the typed gate facts and the two durable steps, and
         * only the platform's terminal containment is reported as `recovered`.
         * The gate's own refusal is reported as `gate_held`, because it is the
         * only answer about the lease rather than about the recovery: a live
         * handle exists at the lease name, so the holder was NOT proven gone -
         * never that the owner is alive, since that handle may be a recovery
         * gate this Host itself opened. Every other position and every failure
         * is `unavailable`, and none of the three is retried here: an uncertain
         * native recovery may already have mutated the attempt, so a retry
         * would repeat a native effect this layer cannot prove. The generic
         * core cannot supply this member itself, because it holds no owner
         * binding and no durable transition port.
         *
         * A recovery drives an attempt that already crashed, so it runs before
         * any role launch on this runtime rather than interleaving with the
         * arm/launch/contain sequence the generic runtime serializes.
         */
        async recover(operation: RecoveryOperation): Promise<RedactedRecoveryOutcome> {
          try {
            const acknowledgement = await platform.recover({
              ...binding,
              recoveryInstanceId: operation.recoveryInstanceId,
              gateFacts: operation.gateFacts,
              beginRecovery: operation.beginRecovery,
              roleContained: operation.roleContained,
            });
            // The wire's terminal positions are not this contract's outcomes:
            // `contained` is the only containment, and a role the native
            // classified as not contained is exactly as unproven as a
            // conversation that failed outright - with ONE deliberate exception,
            // the broker's player-role early return mapped below. The gate's
            // refusal is the other position carried through under its own name,
            // because it is the only answer that reports on the lease instead of
            // on the recovery: a held gate says a live handle exists at the lease
            // name, so the holder was NOT proven gone - never that the owner is
            // alive, since that handle may be the recovery gate this Host itself
            // opened.
            if (acknowledgement.outcome === "gate_held") {
              return Object.freeze({ status: "gate_held" as const });
            }
            // The broker's player-role early return, reported under its own name
            // instead of as a generic failure.
            //
            // This mapping is exact, and it depends on the broker emitting
            // `unavailable` at the PLAYER-role position ONLY for that deliberate
            // path. The player classifier is a fixed `unavailable` by design
            // (host/native/windows-bootstrap-guardian/WindowsJobRecoveryClassifier.cs:33-40:
            // "Player world ownership is not an AI containment artifact.
            // Recovery must leave it untouched"), so a recovery never adopts the
            // player's world; and on that role the broker classifies the AI side
            // internally - consuming its kill-on-close cleanup - and then
            // acknowledges with the PLAYER's result and returns, emitting no
            // player CAS, no contained acknowledgement and no release settlement
            // for this path (desktop/GameBuddy.Desktop/DesktopHostBootstrapBroker.cs:198-215,
            // the `role == "playerHost"` early return whose comment states exactly
            // that). What the Host can establish from that reply is only that the
            // AI side is settled and the player's world was deliberately
            // preserved, so that - and only that - is what this outcome says.
            //
            // Every OTHER position keeps the generic `unavailable` below: any
            // other player-role classification, and every aiClient role position,
            // are exactly as unproven as a conversation that failed outright.
            if (
              acknowledgement.outcome === "role_classified" &&
              acknowledgement.role === "playerHost" &&
              acknowledgement.classification === "unavailable"
            ) {
              return Object.freeze({ status: "ai_settled_player_preserved" as const });
            }
            return Object.freeze({
              status: acknowledgement.outcome === "contained" ? ("recovered" as const) : ("unavailable" as const),
            });
          } catch {
            return Object.freeze({ status: "unavailable" as const });
          }
        },
      });
      runtimesByOwner.set(owner, runtime);
    }
    return runtime;
  };
  const requireRuntime = (owner: StardewOwnedPlayerHostBootstrap) => {
    const runtime = runtimesByOwner.get(owner);
    if (runtime === undefined) throw new Error("stardew_contained_runtime_for_owner_missing");
    return runtime;
  };
  return Object.freeze({
    async launchPlayerHost(owner: StardewOwnedPlayerHostBootstrap, operation, launch) {
      return runtimeFor(owner)
        .launchRole("player_host", operation, launch.provideAuthorization)
        .then((result) => {
          if (result.status === "succeeded") launchedRolesFor(owner).add("playerHost");
          return result;
        });
    },
    async launchAiClient(owner: StardewOwnedPlayerHostBootstrap, operation, launch) {
      return runtimeFor(owner)
        .launchRole("ai_client", operation, launch.provideAuthorization)
        .then((result) => {
          if (result.status === "succeeded") launchedRolesFor(owner).add("aiClient");
          return result;
        });
    },
    async containPlayerHost(owner: StardewOwnedPlayerHostBootstrap) {
      return requireRuntime(owner).containRole("player_host");
    },
    async containAiClient(owner: StardewOwnedPlayerHostBootstrap) {
      return requireRuntime(owner).containRole("ai_client");
    },
    /**
     * The player-role exit the Guardian reported, or null while none has been.
     *
     * It is read from the authenticated session the contained runtime already
     * speaks on, so it is the Guardian's own observation of the process it
     * launched rather than anything this layer inferred from a missing file.
     */
    readPlayerHostRoleExit(): GuardianRoleExit | null {
      return platform.readPlayerHostRoleExit();
    },
    /**
     * The exact owner's durable recovery drive, projected from the same one-shot
     * Guardian owner binding the contained runtime consumes. Reaching it needs
     * no launch, and a later launch on the same owner reuses the exact same
     * binding, so recovery and launch never open two owner paths or two durable
     * seams. The native recovery attempt itself stays with whoever holds the
     * Guardian recovery gate; this drive only owns the durable transitions.
     */
    recovery(owner: StardewOwnedPlayerHostBootstrap): StardewBootstrapOwnerRecoveryDrive {
      return recoveryDriveFor(owner);
    },
    /**
     * Drives one bounded recovery of the exact owner's non-terminal attempt.
     *
     * This is the product-reachable half of the recovery path: the gate binding
     * and both durable steps come from the same consumed one-shot Guardian owner
     * binding the contained runtime uses, the typed conversation goes through the
     * authenticated platform session (which owns the frame order, the bounded
     * waits and the durable CAS ordering), and the caller supplies only what it
     * alone holds — the recorded recovery actor and the post-CAS binding facts of
     * its own durable record. A request the durable engine cannot accept is
     * refused with a bounded error and nothing is driven; a recovery that the
     * platform cannot take to terminal containment reports `unavailable` - or,
     * when the recovery gate refused to open at all, the separate `gate_held`
     * that says the holder was not proven gone - and is never retried here.
     */
    async recover(
      owner: StardewOwnedPlayerHostBootstrap,
      request: StardewOwnerRecoveryRequest,
    ): Promise<RedactedRecoveryOutcome> {
      // The actor reaches a durable CAS and one native field the platform encodes
      // into a frame, so it is validated at this boundary: a malformed actor must
      // refuse here rather than turn into an uncertain native attempt. This
      // member is async for the same reason every member declared to resolve a
      // `Promise` is: a `.catch()`-only consumer must observe a rejection, and a
      // synchronous throw out of this seam would escape as an unhandled
      // exception instead. The adapter that forwards this member is itself
      // `async` and awaits it, so both halves of that guarantee hold.
      if (typeof request.recoveryInstanceId !== "string" || !RECOVERY_OPAQUE_GUID.test(request.recoveryInstanceId)) {
        throw new Error("stardew_owner_recovery_actor_invalid");
      }
      const { recoveryGateBinding, transitions } = recoveryDriveFor(owner);
      return runtimeFor(owner).recover({
        recoveryInstanceId: request.recoveryInstanceId,
        gateFacts: Object.freeze({ ...recoveryGateBinding }),
        beginRecovery: async () => {
          await transitions.beginRecovery(request.recoveryInstanceId);
          // The successor facts are read back after the CAS wrote them, never
          // before: they are the post-CAS binding the native ingress validates
          // against the exact gate this conversation already holds.
          return await request.readRecoveryBinding();
        },
        roleContained: async (role) => {
          // The durable engine speaks the two Guardian role tokens; the generic
          // contract only knows an opaque role, so an unknown one is refused
          // instead of being recorded as containment.
          if (role !== "playerHost" && role !== "aiClient") throw new Error("stardew_owner_recovery_role_invalid");
          await transitions.recoveryRoleContained(role, request.recoveryInstanceId);
        },
      });
    },
    /**
     * Closes out that same recovery on the same owner path: the durable parent
     * record advances to its terminal `contained` state and the bound
     * registration pointer is released, so the attempt stops occupying the
     * registration its own admission path refuses to reuse.
     *
     * Only the exact owner's consumed one-shot Guardian binding can finalize the
     * recovery it drove, so this member neither invents a recovery nor re-drives
     * the native one: the platform conversation is already settled by the time
     * this runs. A refusal here reports as the bounded error it is (or, when the
     * durable engine refuses the transition, through the recovery's own
     * quarantine closure), never as a fabricated success.
     */
    async finalizeRecovered(
      owner: StardewOwnedPlayerHostBootstrap,
      request: StardewOwnerRecoveryRequest,
    ): Promise<void> {
      // The actor reaches a durable CAS that must match the one the recovery
      // recorded, so it is validated at this boundary exactly like the recovery
      // actor above: a malformed actor refuses here instead of surfacing as an
      // opaque transition mismatch.
      if (typeof request.recoveryInstanceId !== "string" || !RECOVERY_OPAQUE_GUID.test(request.recoveryInstanceId)) {
        throw new Error("stardew_owner_recovery_actor_invalid");
      }
      await finalizeRecoveredPlayerHostContainedRuntimeAttempt(owner, request.recoveryInstanceId);
    },
    /**
     * Protected terminal settlement for the exact owner. The platform session is
     * released exactly once, then the durable Stardew owner attempt is advanced
     * to `contained` and the matching Guardian settlement proof releases the
     * bound registration pointer. Only the lifecycle owner's explicit endgame
     * reaches this; ordinary close, AI crash and controller EOF never do.
     */
    async settle(owner: StardewOwnedPlayerHostBootstrap) {
      const settled = await requireRuntime(owner).settle();
      if (settled.status !== "settled") throw new Error("stardew_contained_runtime_settlement_unavailable");
      await settleOwnedPlayerHostContainedRuntimeAttempt(owner, [...launchedRolesFor(owner)]);
    },
    async close(owner: StardewOwnedPlayerHostBootstrap) {
      return requireRuntime(owner).close();
    },
  });
}

/**
 * Composition-private bridge from typed game facts to the authenticated
 * platform session. Native frame bytes are created and consumed only here;
 * the generic runtime core never sees this transport representation.
 *
 * Arm frames are built from the attempt's native arm binding facts - the
 * composition's own arm frame (revision, lease and the two Job names) plus the
 * approved executable - and never from the launch facts bag; launch frames use
 * the native Stardew role-launch-plan encoder ("ParseLaunch" schema) so the
 * native Guardian receives the exact 10-key plan it expects. Recovery frames use
 * the two exact bodies `GuardianRecoveryIngress` parses: a tokenless pre-CAS gate
 * body (the Desktop supervisor injects the recovery token) and the post-CAS
 * binding body of the durable recovering successor.
 */
export function createDesktopGuardianGameRuntimePlatform(
  session: DesktopGuardianSession,
): DesktopGuardianGameRuntimePlatform {
  // The player-role exit the Guardian reports on this session. Recorded once and
  // read by the lifecycle, which is the only layer that can turn "the game process
  // is gone" into an answer the player can act on. A session that cannot carry the
  // event leaves this null, which reads as unknown and never as "still running".
  let playerHostRoleExit: GuardianRoleExit | null = null;
  session.onRoleExit?.((exit) => {
    if (exit.role === "player_host") playerHostRoleExit = exit;
  });
  // The platform session terminates exactly once per attempt. Settlement is the
  // deliberate terminal operation and the lifecycle owner's ordinary close may still run
  // afterwards on the same attempt, so both go through this single latch rather
  // than racing two `close()` calls onto one authenticated session. `arm` resets it:
  // a new attempt owns a new session (ADR-0015 §5.1 U4b).
  //
  // The latch is set only AFTER the close succeeds: `session.close()` can reject,
  // and the lifecycle owner retries close (`close()` clears `closePromise` when the
  // attempt rejected and the lifecycle is not yet `closed`). Latching before the
  // await would make that retry report success while the authenticated Guardian
  // session was still open, which the survival task forbids.
  let sessionClosed = false;
  let closeInFlight: Promise<void> | undefined;
  const closeSessionOnce = async (): Promise<void> => {
    if (sessionClosed) return;
    // A close already in flight is joined rather than duplicated, so concurrent
    // callers cannot race two closes onto one session.
    if (closeInFlight !== undefined) return await closeInFlight;
    closeInFlight = (async () => {
      await session.close();
      sessionClosed = true;
    })();
    try {
      await closeInFlight;
    } finally {
      // A rejected close stays retryable; a resolved one is latched above.
      if (!sessionClosed) closeInFlight = undefined;
    }
  };
  /**
   * The exact arm binding keys the native arm parser takes from the durable arm
   * frame beyond the correlation triple. `GuardianPrivateLaunchIngress.ParseArm`
   * requires `revision`, `leaseName`, `playerJobName` and `aiJobName` (its
   * `RequireExactKeys` is a count AND membership check).
   */
  const NATIVE_ARM_BINDING_KEYS = ["revision", "leaseName", "playerJobName", "aiJobName"] as const;

  /**
   * Encodes the exact eight-key body `GuardianPrivateLaunchIngress.ParseArm`
   * requires. The Desktop supervisor injects the single `token` key into this
   * frame, so the Host's body stays tokenless exactly as the recovery gate body
   * does.
   *
   * The body is built key by key from the attempt's arm binding facts plus the
   * approved executable; the launch facts bag is never spread into it. That is
   * the whole point: the native parser refuses a body whose key COUNT is off, so
   * a tempted `executable`/`cwd`/`arguments`/`environment` mirror here is
   * structurally fatal rather than cosmetic.
   */
  const encodeArmAuthorization = (
    correlation: Readonly<{ guardianInstanceId: string; guardianEpoch: number; attemptId: string }>,
    armFacts: TypedPrivateGameFacts,
    approvedExecutable: string,
  ): Uint8Array => {
    const body: Record<string, string | number> = {
      guardianInstanceId: correlation.guardianInstanceId,
      guardianEpoch: correlation.guardianEpoch,
      attemptId: correlation.attemptId,
    };
    for (const key of NATIVE_ARM_BINDING_KEYS) {
      const value = armFacts[key];
      if (typeof value !== "string" || value.length === 0)
        throw new Error(`contained game runtime: arm authorization is missing ${key}`);
      body[key] = value;
    }
    body.approvedExecutable = approvedExecutable;
    const encoded = JSON.stringify(body);
    if (encoded === undefined) throw new Error("contained game runtime: authorization encoding failed");
    return new TextEncoder().encode(encoded);
  };

  const makeLaunchPlanInput = (
    facts: TypedPrivateGameFacts,
    guardianInstanceId: string,
    guardianEpoch: number,
    attemptId: string,
    deadlineUnixMs: number,
    role: string,
  ): NativeRoleLaunchPlanInput => {
    if (typeof facts.executable !== "string")
      throw new Error("contained game runtime: launch authorization missing executable");
    if (typeof facts.cwd !== "string") throw new Error("contained game runtime: launch authorization missing cwd");
    if (!Array.isArray(facts.arguments) || !facts.arguments.every((a) => typeof a === "string"))
      throw new Error("contained game runtime: launch authorization invalid arguments");
    if (typeof facts.environment !== "object" || facts.environment === null || Array.isArray(facts.environment))
      throw new Error("contained game runtime: launch authorization invalid environment");
    if (role !== "player_host" && role !== "ai_client")
      throw new Error("contained game runtime: launch authorization invalid role");
    return Object.freeze({
      guardianInstanceId,
      guardianEpoch,
      attemptId,
      role,
      deadlineUnixMs,
      executable: facts.executable as string,
      cwd: facts.cwd as string,
      arguments: facts.arguments as readonly string[],
      environment: facts.environment as Readonly<Record<string, string>>,
    });
  };

  return Object.freeze({
    readPlayerHostRoleExit: (): GuardianRoleExit | null => playerHostRoleExit,
    async arm(input) {
      const { authorization, armFacts, ...transportInput } = input;
      // A new attempt takes the connection from here. The previous attempt's ending and
      // its closed session are its own: this attempt must neither inherit the exit it
      // will be judged by nor find a latch saying its own session is already gone. The
      // Host reconnects and re-hellos on the same pipe for this attempt, so `session` is
      // a different authenticated session than the one that just closed (ADR-0015 §5.1
      // U4b), and every fact below is per attempt rather than per Host run.
      playerHostRoleExit = null;
      sessionClosed = false;
      closeInFlight = undefined;
      // The attested installation executable is fixed at arm time and is later
      // enforced by the native Guardian's ParseLaunch. The Host wire mirrors the
      // native ParseArm/ParseLaunch executable constraints here (existence,
      // NUL, fully-qualified drive path, size bound) and fails closed before the
      // authenticated session sees a frame the native Guardian would reject;
      // the ordinal-ignore-case equality gate itself remains native-only. It is
      // the ONLY launch fact the arm body takes.
      const approvedExecutable = authorization.executable;
      if (typeof approvedExecutable !== "string" || !isFullyQualifiedWindowsPath(approvedExecutable))
        throw new Error("contained game runtime: arm authorization missing approved executable");
      await session.arm({
        ...transportInput,
        privateFrame: encodeArmAuthorization(transportInput, armFacts, approvedExecutable),
      });
    },
    async launch(input) {
      const { authorization, guardianInstanceId, guardianEpoch, attemptId, deadlineUnixMs, role } = input;
      const planInput = makeLaunchPlanInput(
        authorization,
        guardianInstanceId,
        guardianEpoch,
        attemptId,
        deadlineUnixMs,
        role,
      );
      const plan = modelNativeRoleLaunchPlan(planInput);
      const privateFrame = encodeNativeRoleLaunchPlan(plan);
      await session.launch({ guardianInstanceId, guardianEpoch, attemptId, deadlineUnixMs, role, privateFrame });
    },
    async contain(input) {
      await session.contain(input);
    },
    /**
     * One bounded recovery conversation. The Host owns only the two native
     * bodies; the Desktop supervisor injects the recovery token into the gate
     * frame and the session/broker keep every frame order, correlation check and
     * durable CAS acknowledgement, so no recovery ordering decision is made here.
     */
    async recover(input) {
      const { gateFacts, beginRecovery, roleContained, ...correlation } = input;
      const preCasFrame = encodeRecoveryPreCasFrame(correlation, gateFacts);
      return await session.recover({
        ...correlation,
        preCasFrame,
        // The durable recovering CAS may only run while the gate is held, so the
        // post-CAS body is produced inside the conversation, never supplied to it.
        beginRecovery: async () => encodeRecoveryPostCasFrame(correlation, await beginRecovery()),
        roleContained,
      });
    },
    /**
     * Terminal settlement. The durable Stardew meaning of a settlement (owner
     * record advancement, Guardian proof, registration pointer release) is
     * composition-owned and runs in the launch collaborator, which is the only
     * layer that holds the exact owner. Here the platform only performs its own
     * terminal transport step: releasing this attempt's authenticated session
     * exactly once. The Host keeps serving, and the next attempt's `arm` opens the
     * next session on the same pipe.
     */
    async settle() {
      await closeSessionOnce();
    },
    async close() {
      await closeSessionOnce();
    },
  });
}
