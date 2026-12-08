import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FarmhandBridgeConnectionNotAvailableError } from "./stardew-private-bootstrap-composer.core.internal.js";
import { bindWindowsStaleLockReclaimer, pathLockPath, withPathLock } from "../../../path-lock.js";
import { PlayerPreferenceStore, playerPreferencePath } from "../../../settings/player-preference-store.js";
import type {
  StardewAiClientLaunchReservation,
  StardewAiClientProcessProbe,
  StardewAiClientProcessSpawn,
} from "../../../stardew-ai-client-process-owner.js";
import { StardewAttachmentFlow } from "../../../stardew-attachment.js";
import { type AdmittedStardewInstallation, admitStardewInstallation } from "../../../stardew-installation-admission.js";
import {
  publishStardewInstallationRegistration,
  readStardewInstallationRegistration,
} from "../../../stardew-installation-registration.internal.js";
import type { StardewPlayerHostBootstrapClaim } from "../../../stardew-player-host-bootstrap.js";
import type { StardewPlayerHostLaunchReservation } from "../../../stardew-player-host-process-owner.js";
import { readSourceShape } from "../../../test-support/source-shape.test-support.js";
import { createTestWindowsStaleLockReclaimer } from "../../../windows-stale-lock-reclaimer/index.test-support.js";
import { projectStardewModActionPolicy } from "../stardew-mod-action-policy-projection.js";
import { StardewPlayerSettingsStore } from "../stardew-player-settings.js";
import * as productionCore from "./stardew-private-bootstrap-composer.core.internal.js";
import * as internalComposer from "./stardew-private-bootstrap-composer.internal.js";
import { consumeOwnedPlayerHostBootstrap } from "./stardew-private-bootstrap-composer.internal.js";
import type {
  StardewOwnedPlayerHostBootstrap,
  StardewPrivateBootstrapComposition,
} from "./stardew-private-bootstrap-composer.js";
import * as productionComposer from "./stardew-private-bootstrap-composer.js";
import type { CapturedLaunch, SpawnCall } from "./stardew-private-bootstrap-composer.test-fixtures.js";
import {
  admissionCandidate,
  admissionChain,
  admissionExecutable,
  admissionInspector,
  admitForStageC,
  assertAttemptFixtureUnchanged,
  assertFieldlessFrozen,
  changedAdmissionAt,
  createAttachmentFactoryFixture,
  createHarness,
  createOwnerTransitions,
  createRoot,
  createStageBPackage,
  createStageBTestHarness,
  expectedGuardianBinding,
  expectedOwnedRecord,
  expectedRecord,
  helperChild,
  isNodeError,
  manifestForAttachment,
  mintOwnedTriple,
  mintPair,
  OWNER_FILE,
  ownerPath,
  ownerTestView,
  prepareLaunchedAiClientFixture,
  prepareManifestHandoffFixture,
  prepareMaterializedAiClientFixture,
  readDirectory,
  requestPath,
  reserveFresh,
  signedAttachmentSession,
  signedAttachmentValue,
  simulatedLockHelper,
  stageCStageB,
  stageCStaging,
  temporaryRoots,
  waitFor,
  waitForPublishedAttachmentRequest,
  writeRegistrationAttemptFixture,
} from "./stardew-private-bootstrap-composer.test-fixtures.js";
import type {
  StardewGuardianNamedObjectAnswer,
  StardewGuardianNamedObjectProbe,
} from "./stardew-guardian-object-presence.js";
import * as composerTestSupport from "./stardew-private-bootstrap-composer.test-support.js";
import {
  bindStardewPrivateBootstrapOwnerTestSupport,
  consumeStagedOwnedPlayerHostProfileForTesting,
  createStardewPrivateBootstrapComposerTestSupport,
  launchStagedPlayerHostForTesting,
} from "./stardew-private-bootstrap-composer.test-support.js";
import * as composerTestSupportInternal from "./stardew-private-bootstrap-composer.test-support-internal.js";
import {
  consumeOwnedFarmhandBridgeConnectionForTesting,
  createStardewPrivateBootstrapCompositionForTesting,
  launchMaterializedAiClientForTesting,
  materializeAiClientProfileAfterManifestAdmissionForTesting,
} from "./stardew-private-bootstrap-composer.test-support-internal.js";

// StardewOwnedPlayerHostStageCResult is the return type of
// launchStagedPlayerHostForTesting, derived from the test-support import.
type Assert<T extends true> = T;
type HasExactKeys<T, TKeys extends PropertyKey> = Exclude<keyof T, TKeys> extends never
  ? Exclude<TKeys, keyof T> extends never
    ? true
    : false
  : false;
type ProductionInternalComposition = ReturnType<typeof internalComposer.createStardewPrivateBootstrapComposition>;
// Exported so `noUnusedLocals` keeps these compile-time contract assertions: an
// alias that stops holding still fails the build, it is just never reported as
// an unused local.
export type _ProductionInternalCompositionHasExactKeys = Assert<
  HasExactKeys<
    ProductionInternalComposition,
    | "composition"
    | "createOwnedPlayerHostAttachmentFlow"
    | "readAndCorrelateOwnedPlayerHostSession"
    | "createOwnedPlayerHostManifestHandoffCoordinator"
    | "materializeAiClientProfileAfterManifestAdmission"
    | "launchMaterializedAiClient"
    | "launchMaterializedAiClientContained"
    | "consumeOwnedFarmhandBridgeConnection"
    | "prepareFreshFarmhandAiClientActivation"
    | "abandonFarmhandAiClientActivation"
    | "launchStagedPlayerHost"
    | "launchStagedPlayerHostContained"
    | "replaceStagedInstallationLocator"
    | "reserveOwnedPlayerHostBootstrapForActivation"
    | "stageOwnedPlayerHostProfile"
    | "terminalizeOwnedPlayerHostOwner"
    | "quarantineOwnedPlayerHostOwner"
    | "forgetOwnedPlayerHostMaterial"
    | "noteAttemptEnded"
    | "projectPlayerActionPolicyIntoOwnedAttempt"
    | "reconcileHeldBootstrapRegistration"
    | "settleOwnedPlayerHostContainedRuntimeAttempt"
  >
>;
export type _ProductionInternalCompositionRetainsPublicComposition = Assert<
  ProductionInternalComposition["composition"] extends StardewPrivateBootstrapComposition ? true : false
>;

const EXE = process.platform === "win32" ? "C:\\GameBuddy\\ai-client.exe" : "/gamebuddy/ai-client";
// Fixture factories (signedAttachmentSession, ownerTestView,
// signedAttachmentValue, manifestForAttachment, prepareManifestHandoffFixture,
// prepareMaterializedAiClientFixture, prepareLaunchedAiClientFixture,
// assertFieldlessFrozen, createStageBTestHarness) moved verbatim to
// ./stardew-private-bootstrap-composer.test-fixtures.ts.

test.beforeEach(() => bindWindowsStaleLockReclaimer(createTestWindowsStaleLockReclaimer(simulatedLockHelper)));
test.after(() => bindWindowsStaleLockReclaimer(undefined));
test.after(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

test("activation reservation atomically compensates Player Host when AI generation fails", async () => {
  const harness = createHarness({ launchGenerations: [""] });
  const internal = createStardewPrivateBootstrapCompositionForTesting(harness.dependencies);
  const browserSessionId = "browser-session-activation-compensation";
  const claim = internal.composition.broker
    .confirm({
      playerId: "player-1",
      companionId: "companion-1",
      browserSessionId,
      expiresAtMs: 10_000,
    })
    .consume(browserSessionId);

  await assert.rejects(
    internal.reserveOwnedPlayerHostBootstrapForActivation(await createRoot(), claim),
    /invalid_launch_generation/,
  );
  assert.deepEqual(internal.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(internal.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  await assert.rejects(
    internal.reserveOwnedPlayerHostBootstrapForActivation(await createRoot(), claim),
    /stardew_bootstrap_claim_not_available/,
  );
});

test("normal activation fails closed without adopting or cleaning prepared registration state", async () => {
  // The prepare-and-bind transaction has four internal persistence points, so a
  // crash between them can leave four distinguishable residues. Each must be a
  // barrier: the pair is either absent or complete, and a one-sided half must
  // never be adopted, repaired or consumed into a successor. A clean root is not
  // a crash case (it succeeds), so it is not listed.
  const cases = [
    // after writeMarker, before the owner is persisted.
    {
      name: "prepare marker",
      marker: true,
      activeAttempt: false,
      owner: false,
      refusal: /stardew_bootstrap_registration_unavailable/u,
    },
    // after the owner is persisted, before the pointer is bound: the owner half
    // exists but the registration half does not.
    {
      name: "prepared owner with no bound pointer",
      marker: true,
      activeAttempt: false,
      owner: true,
      refusal: /stardew_bootstrap_registration_unavailable/u,
    },
    // after bindPreparedPointer, before clearMarker: the matching pair.
    {
      name: "matching prepared owner and active attempt",
      marker: true,
      activeAttempt: true,
      owner: true,
      refusal: /stardew_bootstrap_registration_unavailable/u,
    },
    // a pointer with no prepared owner: the other one-sided half. The registration
    // itself is intact, so this is the held one and not the missing one.
    {
      name: "active attempt with missing prepared owner",
      marker: false,
      activeAttempt: true,
      owner: false,
      refusal: /stardew_bootstrap_registration_held/u,
    },
  ] as const;

  for (const scenario of cases) {
    const harness = createHarness();
    const root = await createRoot(`gamebuddy-normal-prepare-${scenario.name.replaceAll(" ", "-")}-`);
    const fixture = await writeRegistrationAttemptFixture(root, scenario);
    const browserSessionId = `browser-${scenario.name.replaceAll(" ", "-")}`;
    const claim = harness.composition.broker
      .confirm({
        playerId: "player-1",
        companionId: "companion-1",
        browserSessionId,
        expiresAtMs: 5_000,
      })
      .consume(browserSessionId);

    await assert.rejects(
      harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim),
      scenario.refusal,
      scenario.name,
    );
    await assertAttemptFixtureUnchanged(fixture);
    assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
    assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  }
});
// SpawnCall / CapturedLaunch types moved verbatim to
// ./stardew-private-bootstrap-composer.test-fixtures.ts.

// Fixture factories (createHarness, createAttachmentFactoryFixture,
// defaultStagingDependencies, createRoot, mintOwnedTriple, mintPair,
// reserveFresh, ownerPath, createOwnerTransitions, expectedGuardianBinding,
// expectedOwnedRecord, expectedRecord, writeRegistrationAttemptFixture,
// assertAttemptFixtureUnchanged) moved verbatim to
// ./stardew-private-bootstrap-composer.test-fixtures.ts.

test("v4 owner transition CAS enforces legal lifecycle transitions, immutable fences, and exact revisions", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const transitions = createOwnerTransitions(harness, {
    ownerPath: ownerPath(root),
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const armed = await transitions.arm(1);
  assert.equal(armed.ownerRecordRevision, 2);
  assert.equal(armed.guardianState, "armed");
  assert.equal(armed.playerHostState, "armed");
  assert.equal(armed.aiClientState, "armed");
  const active = await transitions.activate("playerHost", 2);
  assert.equal(active.ownerRecordRevision, 3);
  assert.equal(active.playerHostState, "active");
  const closing = await transitions.beginControlledClose(3);
  assert.equal(closing.ownerRecordRevision, 4);
  const playerContained = await transitions.containControlledRole("playerHost", 4);
  assert.equal(playerContained.ownerRecordRevision, 5);
  await assert.rejects(transitions.finalizeControlledContained(5), /transition_invalid/);
  const bothContained = await transitions.containControlledRole("aiClient", 5);
  const final = await transitions.finalizeControlledContained(bothContained.ownerRecordRevision);
  assert.equal(final.ownerRecordRevision, 7);
  assert.equal(final.state, "contained");
  await assert.rejects(transitions.arm(1), /transition_mismatch/);
  await assert.rejects(transitions.beginRecovery(7, "recovery-1"), /transition_invalid/);
});

test("the production settlement path advances the owner to contained and releases the bound registration pointer", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await publishStardewInstallationRegistration(root, null, {
    schema: "gamebuddy-stardew-installation-registration/v1",
    binding: { rootLayoutVersion: 1 },
    revision: 1,
    state: "ready",
    locator: "C:\\Games\\Stardew Valley",
    activeAttempt: null,
    instanceGeneration: 0,
  });
  const claim = harness.composition.broker
    .confirm({
      playerId: "player-1",
      companionId: "companion-1",
      browserSessionId: "browser-1",
      expiresAtMs: 5_000,
    })
    .consume("browser-1");
  // The activation reservation is the production prepare-and-bind seam: it
  // binds the registration active attempt to this exact owner.
  const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim);
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: "bootstrap-1",
  });
  // The production settlement path drives the durable record to contained and
  // releases the pointer through the matching Guardian settlement proof.
  await harness.testCore.settleOwnedPlayerHostRegistrationForTesting(owner, ["playerHost", "aiClient"]);
  const released = await readStardewInstallationRegistration(root);
  assert.equal(released?.activeAttempt, null);
  const record = JSON.parse(await readFile(ownerPath(root), "utf8")) as Record<string, unknown>;
  assert.equal(record.state, "contained");
  assert.equal(record.guardianState, "contained");
  assert.equal(record.playerHostState, "contained");
  assert.equal(record.aiClientState, "contained");
});

/**
 * The durable blocker that makes `launch_quarantined` a declared trapped terminal.
 *
 * `STARDEW_GAME_LIFECYCLE_TRAPPED_TERMINALS` explains that state by naming a fact about THIS engine -
 * that the settlement's first durable transition (`arm`) requires the `reserved` predecessor a
 * quarantine has already consumed, so settlement cannot reach a quarantined record at all - and that
 * claim is what makes the missing egress a missing proof kind rather than a missing button. A comment
 * cannot keep it true, so it is driven here against the real composition: the exact settlement path a
 * discard would reuse is asked to settle an attempt a quarantine already claimed, and the engine
 * refuses it at its first transition with the pointer still bound and no byte of the record changed.
 *
 * The reading that would let such an operation exist is therefore red here rather than in prose: an
 * owner in `quarantined` is not an accepted predecessor of `arm` - nor of any other transition in the
 * engine - and the registration release therefore never runs. The exit that does become possible is a
 * different proof (`never_spawned`: no runtime was ever created for this owner), and it lands with its
 * own two-direction proof here together with the removal of the trapped entry: one unit, not two.
 */
test("only a `reserved` predecessor can be settled: a quarantined attempt is refused at its first transition and keeps the pointer bound", async (t) => {
  const prepareAttempt = async () => {
    const harness = createHarness();
    const root = await createRoot();
    await publishStardewInstallationRegistration(root, null, {
      schema: "gamebuddy-stardew-installation-registration/v1",
      binding: { rootLayoutVersion: 1 },
      revision: 1,
      state: "ready",
      locator: "C:\\Games\\Stardew Valley",
      activeAttempt: null,
      instanceGeneration: 0,
    });
    const claim = harness.composition.broker
      .confirm({
        playerId: "player-1",
        companionId: "companion-1",
        browserSessionId: "browser-1",
        expiresAtMs: 5_000,
      })
      .consume("browser-1");
    const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim);
    return { harness, root, owner };
  };
  const recordOf = async (root: string) =>
    JSON.parse(await readFile(ownerPath(root), "utf8")) as Record<string, unknown>;

  // The FALSIFIER reading, and the reason the refusal below is a fact about the predecessor instead
  // of about the call: the same settlement, on an attempt a quarantine has not claimed, advances the
  // record to `contained` and releases the pointer.
  const reserved = await prepareAttempt();
  await reserved.harness.testCore.settleOwnedPlayerHostRegistrationForTesting(reserved.owner, [
    "playerHost",
    "aiClient",
  ]);
  assert.equal((await recordOf(reserved.root)).state, "contained");
  assert.equal((await readStardewInstallationRegistration(reserved.root))?.activeAttempt, null);

  // The property. `launch_quarantined` is the lifecycle's name for this durable attempt, and the
  // settlement path a discard would reuse cannot move it.
  const quarantined = await prepareAttempt();
  await quarantined.harness.testCore.quarantineOwnedPlayerHostOwner(quarantined.owner);
  const before = await recordOf(quarantined.root);
  assert.equal(before.state, "quarantined");
  assert.deepEqual((await readStardewInstallationRegistration(quarantined.root))?.activeAttempt, {
    bootstrapCorrelation: "bootstrap-1",
  });

  await assert.rejects(
    quarantined.harness.testCore.settleOwnedPlayerHostRegistrationForTesting(quarantined.owner, [
      "playerHost",
      "aiClient",
    ]),
    /stardew_bootstrap_owner_transition_invalid/,
    "the settlement's first transition (`arm`) requires the `reserved` predecessor a quarantine consumed",
  );

  // A refusal that released, mutated or half-advanced anything would be the same trap with a
  // quieter failure mode: the attempt must be exactly where the quarantine left it, pointer included.
  const after = await recordOf(quarantined.root);
  assert.equal(after.state, "quarantined");
  assert.equal(after.guardianState, "quarantined");
  assert.equal(after.ownerRecordRevision, before.ownerRecordRevision);
  assert.deepEqual((await readStardewInstallationRegistration(quarantined.root))?.activeAttempt, {
    bootstrapCorrelation: "bootstrap-1",
  });
  t.diagnostic(
    `reserved => contained, pointer released; quarantined => ${String(after.state)} at revision ` +
      `${String(after.ownerRecordRevision)}, pointer still bound to ${String(JSON.stringify((await readStardewInstallationRegistration(quarantined.root))?.activeAttempt))}`,
  );
});
test("settlement rejects a terminal owner replacement unless its exact fence and revision are restored", async () => {
  // The four mutations the release rule must reject: any change to the immutable
  // fence (player, companion, guardian) or to the exact terminal revision means
  // the proof no longer describes this attempt, so the pointer must stay bound.
  for (const mutate of [
    (record: Record<string, unknown>) => {
      record.playerId = "replacement-player";
    },
    (record: Record<string, unknown>) => {
      record.companionId = "replacement-companion";
    },
    (record: Record<string, unknown>) => {
      (record.guardian as Record<string, unknown>).bindingRevision = "replacement-revision";
    },
    (record: Record<string, unknown>) => {
      record.ownerRecordRevision = (record.ownerRecordRevision as number) + 1;
    },
  ]) {
    const harness = createHarness();
    const root = await createRoot();
    await publishStardewInstallationRegistration(root, null, {
      schema: "gamebuddy-stardew-installation-registration/v1",
      binding: { rootLayoutVersion: 1 },
      revision: 1,
      state: "ready",
      locator: "C:\\Games\\Stardew Valley",
      activeAttempt: null,
      instanceGeneration: 0,
    });
    const claim = harness.composition.broker
      .confirm({
        playerId: "player-1",
        companionId: "companion-1",
        browserSessionId: "browser-1",
        expiresAtMs: 5_000,
      })
      .consume("browser-1");
    const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim);
    const proof = await harness.testCore.settleOwnedPlayerHostToContainedForTesting(owner, ["playerHost", "aiClient"]);
    const path = ownerPath(root);
    const terminal = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    const replacement = JSON.parse(JSON.stringify(terminal)) as Record<string, unknown>;
    mutate(replacement);
    await writeFile(path, `${JSON.stringify(replacement)}\n`, "utf8");
    await assert.rejects(
      harness.testCore.releaseOwnedPlayerHostRegistrationForTesting(owner, proof),
      /stardew_bootstrap_registration_unavailable/,
    );
    // The pointer is still bound: a tampered terminal record cannot free it.
    assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
      bootstrapCorrelation: "bootstrap-1",
    });
    // Restoring the exact bytes lets the same proof release it.
    await writeFile(path, `${JSON.stringify(terminal)}\n`, "utf8");
    await harness.testCore.releaseOwnedPlayerHostRegistrationForTesting(owner, proof);
    assert.equal((await readStardewInstallationRegistration(root))?.activeAttempt, null);
  }
});

test("a settlement proof is one-shot and cannot be replayed", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await publishStardewInstallationRegistration(root, null, {
    schema: "gamebuddy-stardew-installation-registration/v1",
    binding: { rootLayoutVersion: 1 },
    revision: 1,
    state: "ready",
    locator: "C:\\Games\\Stardew Valley",
    activeAttempt: null,
    instanceGeneration: 0,
  });
  const claim = harness.composition.broker
    .confirm({
      playerId: "player-1",
      companionId: "companion-1",
      browserSessionId: "browser-1",
      expiresAtMs: 5_000,
    })
    .consume("browser-1");
  const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim);
  const proof = await harness.testCore.settleOwnedPlayerHostToContainedForTesting(owner, ["playerHost", "aiClient"]);
  await harness.testCore.releaseOwnedPlayerHostRegistrationForTesting(owner, proof);
  assert.equal((await readStardewInstallationRegistration(root))?.activeAttempt, null);
  await assert.rejects(
    harness.testCore.releaseOwnedPlayerHostRegistrationForTesting(owner, proof),
    /settlement_proof_unavailable/,
  );
});

test("settlement releases an active registration after its owner-authorized locator replacement", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await publishStardewInstallationRegistration(root, null, {
    schema: "gamebuddy-stardew-installation-registration/v1",
    binding: { rootLayoutVersion: 1 },
    revision: 1,
    state: "ready",
    locator: "C:\\Games\\Stardew Valley",
    activeAttempt: null,
    instanceGeneration: 0,
  });
  const claim = harness.composition.broker
    .confirm({
      playerId: "player-1",
      companionId: "companion-1",
      browserSessionId: "browser-1",
      expiresAtMs: 5_000,
    })
    .consume("browser-1");
  const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, claim);
  const proof = await harness.testCore.settleOwnedPlayerHostToContainedForTesting(owner, ["playerHost", "aiClient"]);
  // A locator replacement advances the registration revision; the release must
  // still bind to the current record, not the one observed at mint time.
  await harness.testCore.replaceStagedInstallationLocator(owner, 2, "D:\\Games\\Replacement Stardew Valley");
  await harness.testCore.releaseOwnedPlayerHostRegistrationForTesting(owner, proof);
  assert.deepEqual(await readStardewInstallationRegistration(root), {
    schema: "gamebuddy-stardew-installation-registration/v1",
    binding: { rootLayoutVersion: 1 },
    revision: 4,
    state: "ready",
    locator: "D:\\Games\\Replacement Stardew Valley",
    activeAttempt: null,
    instanceGeneration: 1,
  });
});

test("v4 recovery CAS binds the exact recovery actor and only finalizes both contained roles", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: ownerPath(root),
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.beginRecovery(1, "recovery-1");
  const partial = await transition.containRecoveringRole("playerHost", 2, "recovery-1");
  assert.equal(partial.playerHostState, "contained");
  assert.equal(partial.aiClientState, "reserved");
  await assert.rejects(transition.containRecoveringRole("aiClient", 3, "recovery-2"), /transition_mismatch/);
  await assert.rejects(transition.finalizeRecoveredContained(3, "recovery-1"), /transition_invalid/);
  const both = await transition.containRecoveringRole("aiClient", 3, "recovery-1");
  const final = await transition.finalizeRecoveredContained(both.ownerRecordRevision, "recovery-1");
  assert.equal(final.state, "contained");
  assert.equal(final.ownerRecordRevision, 5);
});

test("v4 recovery quarantine requires its exact actor, preserves contained roles, and clears it only in terminal successor", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const recovering = await transition.beginRecovery(1, "recovery-1");
  const partial = await transition.containRecoveringRole("playerHost", recovering.ownerRecordRevision, "recovery-1");
  const preservedBytes = await readFile(path, "utf8");
  await assert.rejects(transition.quarantine(partial.ownerRecordRevision), /transition_invalid/);
  assert.equal(await readFile(path, "utf8"), preservedBytes, "generic quarantine must not rewrite recovery bytes");
  await assert.rejects(transition.quarantineRecovery(partial.ownerRecordRevision, "recovery-2"), /transition_mismatch/);
  assert.equal(await readFile(path, "utf8"), preservedBytes, "wrong recovery actor must not rewrite bytes");
  await assert.rejects(
    transition.quarantineRecovery(partial.ownerRecordRevision - 1, "recovery-1"),
    /transition_mismatch/,
  );
  assert.equal(await readFile(path, "utf8"), preservedBytes, "stale recovery revision must not rewrite bytes");
  const quarantined = await transition.quarantineRecovery(partial.ownerRecordRevision, "recovery-1");
  assert.deepEqual(
    {
      state: quarantined.state,
      guardian: quarantined.guardianState,
      player: quarantined.playerHostState,
      ai: quarantined.aiClientState,
      recovery: quarantined.recoveryInstanceId,
    },
    { state: "quarantined", guardian: "quarantined", player: "contained", ai: "quarantined", recovery: null },
  );
});

test("v4 CAS rejects stale, v3, altered-fence, illegal in-memory successors, and unreachable bytes without changing prior bytes", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const initialBytes = await readFile(path, "utf8");
  await assert.rejects(transition.activate("playerHost", 1), /transition_invalid/);
  assert.equal(await readFile(path, "utf8"), initialBytes, "illegal successor must not write");
  await assert.rejects(transition.arm(2), /transition_mismatch/);
  assert.equal(await readFile(path, "utf8"), initialBytes, "stale revision must not write");
  await writeFile(path, initialBytes.replace("/v4", "/v3"), "utf8");
  const v3Bytes = await readFile(path, "utf8");
  await assert.rejects(transition.arm(1), /invalid_stardew_bootstrap_owner/);
  assert.equal(await readFile(path, "utf8"), v3Bytes, "explicit v3 is never rewritten");
  await writeFile(path, initialBytes, "utf8");
  await writeFile(
    path,
    initialBytes.replace('"bindingRevision":"revision-1"', '"bindingRevision":"altered-guardian"'),
    "utf8",
  );
  const alteredBytes = await readFile(path, "utf8");
  await assert.rejects(transition.arm(1), /transition_mismatch/);
  assert.equal(await readFile(path, "utf8"), alteredBytes, "immutable-fence mismatch must not write");
  for (const unreachable of [
    {
      ...expectedRecord(),
      state: "recovering",
      guardianState: "recovering",
      recoveryInstanceId: "recovery-1",
      playerHostState: "reserved",
      aiClientState: "active",
    },
    {
      ...expectedRecord(),
      state: "recovering",
      guardianState: "recovering",
      recoveryInstanceId: "recovery-1",
      playerHostState: "armed",
      aiClientState: "closing",
    },
    {
      ...expectedRecord(),
      state: "recovering",
      guardianState: "recovering",
      recoveryInstanceId: "recovery-1",
      playerHostState: "closing",
      aiClientState: "active",
    },
    { ...expectedRecord(), guardianState: "armed", playerHostState: "reserved", aiClientState: "armed" },
  ]) {
    await writeFile(path, `${JSON.stringify(unreachable)}\n`, "utf8");
    const unreachableBytes = await readFile(path, "utf8");
    await assert.rejects(transition.quarantine(1), /invalid_stardew_bootstrap_owner/);
    assert.equal(await readFile(path, "utf8"), unreachableBytes, "unreachable predecessor is never rewritten");
  }
});

test("v4 recovery CAS rejects takeover and requires its exact actor for every recovery mutation", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: ownerPath(root),
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const recovering = await transition.beginRecovery(1, "recovery-1");
  await assert.rejects(transition.beginRecovery(recovering.ownerRecordRevision, "recovery-2"), /transition_invalid/);
  await assert.rejects(
    transition.containRecoveringRole("playerHost", recovering.ownerRecordRevision, "recovery-2"),
    /transition_mismatch/,
  );
  await assert.rejects(
    transition.finalizeRecoveredContained(recovering.ownerRecordRevision, "recovery-2"),
    /transition_mismatch/,
  );
});

test("v4 recovery names an already-contained role instead of the generic invalid-transition error", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const recovering = await transition.beginRecovery(1, "recovery-1");
  const contained = await transition.containRecoveringRole("playerHost", recovering.ownerRecordRevision, "recovery-1");
  const containedBytes = await readFile(path, "utf8");
  // A recovery driver that resumed a crashed recovery must be able to tell
  // "this role is already contained" from "this is the wrong state", so the
  // refusal is its own error and it never rewrites the byte it refuses.
  await assert.rejects(
    transition.containRecoveringRole("playerHost", contained.ownerRecordRevision, "recovery-1"),
    /stardew_bootstrap_owner_recovery_role_already_contained/,
  );
  assert.equal(
    await readFile(path, "utf8"),
    containedBytes,
    "re-containing a contained role never rewrites the record",
  );
});

test("recoverable owner opener adopts a crashed record's exact revision and recorded recovery actor", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  // A crash mid-recovery: the Guardian armed, one role active, and a recovery
  // actor already durably recorded in a non-terminal, non-pristine record.
  await transition.arm(1);
  await transition.activate("playerHost", 2);
  await transition.beginRecovery(3, "recovery-1");

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  assert.equal(opened.ownerPath, path);
  assert.equal(opened.ownerRecordRevision, 4);
  assert.equal(opened.recoveryInstanceId, "recovery-1");

  // The handed-out transitions are the real durable CAS surface: the recovery
  // resumes from exactly the opened revision under its recorded actor.
  await opened.transitions.recoveryRoleContained("playerHost", "recovery-1");
  await opened.transitions.recoveryRoleContained("aiClient", "recovery-1");
  await opened.transitions.finalizeRecoveredContained("recovery-1");
  const persisted = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  assert.deepEqual(
    {
      state: persisted.state,
      guardian: persisted.guardianState,
      player: persisted.playerHostState,
      ai: persisted.aiClientState,
      recovery: persisted.recoveryInstanceId,
      revision: persisted.ownerRecordRevision,
    },
    { state: "contained", guardian: "contained", player: "contained", ai: "contained", recovery: null, revision: 7 },
  );
});

test("recoverable owner opener reports a null recovery actor for a crash that never began one", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  // Crashed after arming the Guardian but before any recovery actor existed.
  await transition.arm(1);

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  assert.equal(opened.ownerRecordRevision, 2);
  assert.equal(opened.recoveryInstanceId, null);
  // The opener never mints one; the caller mints a fresh actor explicitly.
  await opened.transitions.beginRecovery("recovery-fresh");
  const persisted = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  assert.equal(persisted.recoveryInstanceId, "recovery-fresh");
  assert.equal(persisted.state, "recovering");
});

test("recoverable owner opener refuses a contained terminal record without rewriting it", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.arm(1);
  await transition.activate("playerHost", 2);
  await transition.activate("aiClient", 3);
  await transition.beginControlledClose(4);
  await transition.containControlledRole("playerHost", 5);
  await transition.containControlledRole("aiClient", 6);
  await transition.finalizeControlledContained(7);
  const containedBytes = await readFile(path, "utf8");

  await assert.rejects(
    productionCore.openRecoverableStardewBootstrapOwner({
      transactionRoot: root,
      bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
    }),
    /stardew_bootstrap_owner_recovery_terminal/,
  );
  assert.equal(await readFile(path, "utf8"), containedBytes, "a contained record is never reopened or rewritten");
});

test("recoverable owner opener refuses a quarantined terminal record without rewriting it", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.quarantine(1);
  const quarantinedBytes = await readFile(path, "utf8");

  await assert.rejects(
    productionCore.openRecoverableStardewBootstrapOwner({
      transactionRoot: root,
      bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
    }),
    /stardew_bootstrap_owner_recovery_terminal/,
  );
  assert.equal(await readFile(path, "utf8"), quarantinedBytes, "a quarantined record is never reopened or rewritten");
});

test("recoverable owner opener refuses a foreign principal and a CAS-inconsistent predecessor without rewriting it", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.arm(1);
  const crashedBytes = await readFile(path, "utf8");

  for (const bootstrapFacts of [
    { bootstrapId: "bootstrap-1", playerId: "player-2", companionId: "companion-1" },
    { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-2" },
  ]) {
    await assert.rejects(
      productionCore.openRecoverableStardewBootstrapOwner({ transactionRoot: root, bootstrapFacts }),
      /stardew_bootstrap_owner_recovery_principal_mismatch/,
    );
  }
  assert.equal(await readFile(path, "utf8"), crashedBytes, "a principal mismatch never rewrites the record");

  // The opener uses the same strict v4 validator that guards every CAS
  // successor, so a persisted predecessor the transition engine itself would
  // reject can never be handed out as a half-usable drive.
  for (const inconsistent of [
    { ...expectedRecord(), guardianState: "armed", playerHostState: "reserved", aiClientState: "armed" },
    {
      ...expectedRecord(),
      state: "recovering",
      guardianState: "recovering",
      recoveryInstanceId: "recovery-1",
      playerHostState: "reserved",
      aiClientState: "active",
    },
  ]) {
    await writeFile(path, `${JSON.stringify(inconsistent)}\n`, "utf8");
    const inconsistentBytes = await readFile(path, "utf8");
    await assert.rejects(
      productionCore.openRecoverableStardewBootstrapOwner({
        transactionRoot: root,
        bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
      }),
      /invalid_stardew_bootstrap_owner/,
    );
    assert.equal(await readFile(path, "utf8"), inconsistentBytes, "a CAS-rejected predecessor is never rewritten");
  }
});

/**
 * The recovery binding projection is the one read a crash-recovery drive needs
 * before it can build a request, and it is the same strict v4 read the opener
 * itself performs: the attempt's CURRENT record -- here the post-CAS successor a
 * `recovering` CAS wrote -- projected into exactly the facts the platform
 * encodes into its post-CAS frame. The values below are the ones the platform's
 * own test obtains by reading this same durable record, asserted field for field
 * and then against the literals the fixture wrote, so neither side of the
 * comparison can drift into agreeing on a wrong record.
 */
test("the recovery binding projection returns the strict record's post-CAS binding facts and nothing wider", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  // A crash mid-recovery: the durable `recovering` CAS ran, one role is already
  // classified contained while the other is still active, so the record is
  // exactly the post-CAS successor the platform reads its classification
  // binding from before it writes the one-shot post-CAS frame.
  const actor = "5c8e1f2b-0a4d-4e7c-9b31-6d2f8a3c7e50";
  await transition.arm(1);
  await transition.activate("playerHost", 2);
  await transition.activate("aiClient", 3);
  await transition.beginRecovery(4, actor);
  await transition.containRecoveringRole("playerHost", 5, actor);

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  const binding = await productionCore.readRecoverableStardewBootstrapOwnerRecoveryBinding(opened);

  // The record exactly as it stands on disk, read directly here.
  const persisted = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  const guardian = persisted.guardian as Record<string, unknown>;
  assert.equal(binding.bindingRevision, guardian.bindingRevision);
  assert.equal(binding.ownerRecordRevision, persisted.ownerRecordRevision);
  assert.equal(binding.leaseName, guardian.leaseName);
  assert.equal(binding.playerJobName, guardian.playerJobName);
  assert.equal(binding.aiJobName, guardian.aiJobName);
  assert.equal(binding.playerHostState, persisted.playerHostState);
  assert.equal(binding.aiClientState, persisted.aiClientState);
  assert.deepEqual(binding, {
    bindingRevision: "revision-1",
    ownerRecordRevision: 6,
    leaseName: "Local\\GameBuddy-Test-Lease-1",
    playerJobName: "Local\\GameBuddy-Test-PlayerJob-1",
    aiJobName: "Local\\GameBuddy-Test-AiJob-1",
    playerHostState: "contained",
    aiClientState: "active",
  });
  // Exactly the fact set the drive's contract consumes. No owner path, no
  // transaction directory, no launch generation, no Guardian instance identity
  // and no lease secret: a recovery driver that could see those would be seeing
  // durable material the native frame has no reader for.
  assert.deepEqual(Object.keys(binding).sort(), [
    "aiClientState",
    "aiJobName",
    "bindingRevision",
    "leaseName",
    "ownerRecordRevision",
    "playerHostState",
    "playerJobName",
  ]);
  assert.equal(Object.isFrozen(binding), true);
});

/**
 * A terminal record is never read as a recoverable one, even when the credential
 * was handed out while the attempt was still live: the projection re-checks the
 * CURRENT record rather than trusting what the opener saw.
 */
test("the recovery binding projection refuses a record that went terminal after the opener handed out its credential", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.arm(1);
  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  // The attempt is closed out underneath the credential, exactly as a competing
  // recovery or the explicit endgame would.
  await transition.beginControlledClose(2);
  await transition.containControlledRole("playerHost", 3);
  await transition.containControlledRole("aiClient", 4);
  await transition.finalizeControlledContained(5);
  const containedBytes = await readFile(path, "utf8");

  await assert.rejects(
    () => productionCore.readRecoverableStardewBootstrapOwnerRecoveryBinding(opened),
    (error: unknown) => error instanceof Error && error.message === "stardew_bootstrap_owner_recovery_terminal",
    "a contained record is refused with the boundedly named terminal code",
  );
  assert.equal(await readFile(path, "utf8"), containedBytes, "a refused binding read rewrites nothing");
});

test("the recovery binding projection refuses a quarantined record", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  await transition.arm(1);
  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  await transition.quarantine(2);
  const quarantinedBytes = await readFile(path, "utf8");

  await assert.rejects(
    () => productionCore.readRecoverableStardewBootstrapOwnerRecoveryBinding(opened),
    (error: unknown) => error instanceof Error && error.message === "stardew_bootstrap_owner_recovery_terminal",
    "a quarantined record is refused with the boundedly named terminal code",
  );
  assert.equal(await readFile(path, "utf8"), quarantinedBytes, "a refused binding read rewrites nothing");
});

/**
 * The credential, not the path the handle exposes, is what the read is bound to.
 * A handle that names another attempt's `owner.json` therefore still projects
 * the attempt its credential stands for, so no caller can turn this projection
 * into a reader for a record it does not own.
 */
test("the recovery binding projection reads the credential's own attempt instead of the path a handle names", async () => {
  const first = createHarness({
    guardianLeaseNames: ["Local\\GameBuddy-First-Lease"],
    guardianPlayerJobNames: ["Local\\GameBuddy-First-PlayerJob"],
    guardianAiJobNames: ["Local\\GameBuddy-First-AiJob"],
  });
  const second = createHarness({
    guardianLeaseNames: ["Local\\GameBuddy-Second-Lease"],
    guardianPlayerJobNames: ["Local\\GameBuddy-Second-PlayerJob"],
    guardianAiJobNames: ["Local\\GameBuddy-Second-AiJob"],
  });
  const firstRoot = await createRoot();
  const secondRoot = await createRoot();
  await reserveFresh(first, firstRoot);
  await reserveFresh(second, secondRoot);
  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: firstRoot,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });

  const binding = await productionCore.readRecoverableStardewBootstrapOwnerRecoveryBinding({
    ...opened,
    ownerPath: ownerPath(secondRoot),
  });

  assert.equal(binding.leaseName, "Local\\GameBuddy-First-Lease");
  assert.equal(binding.playerJobName, "Local\\GameBuddy-First-PlayerJob");
  assert.equal(binding.aiJobName, "Local\\GameBuddy-First-AiJob");
});

/**
 * The second half of a recovery, on the durable engine: a finalize the engine
 * refuses is never turned into a terminal record by invention. The recovery's
 * own failure closure quarantines it instead, and the bounded refusal travels
 * back to the caller.
 *
 * The assertion below reads the record back off disk, so it also fixes the other
 * half of the cleanup contract: an attempt that could not be recovered keeps its
 * transaction exactly where it was. The quarantined disposition is
 * `retry_required`, which is precisely the residue the successful path must not
 * be able to claim it cleaned.
 */
test("a refused recovery finalization quarantines the recovery instead of inventing a terminal record", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(owner),
  );
  const actor = "3d0f6b1e-5a72-4c18-9e34-7b2d8f0a1c65";
  await transitions.beginRecovery(actor);
  // Only one role reached containment, so the parent record is not finalizable.
  await transitions.recoveryRoleContained("playerHost", actor);

  await assert.rejects(
    productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(owner, actor),
    /stardew_bootstrap_owner_recovery_finalize_failed/,
  );
  const persisted = JSON.parse(await readFile(ownerPath(root), "utf8")) as Record<string, unknown>;
  assert.deepEqual(
    {
      state: persisted.state,
      guardian: persisted.guardianState,
      playerHost: persisted.playerHostState,
      aiClient: persisted.aiClientState,
      recovery: persisted.recoveryInstanceId,
      cleanup: persisted.cleanupDisposition,
      revision: persisted.ownerRecordRevision,
    },
    {
      state: "quarantined",
      guardian: "quarantined",
      playerHost: "contained",
      aiClient: "quarantined",
      recovery: null,
      cleanup: "retry_required",
      revision: 4,
    },
  );

  // The same construction, driven to the AI-side terminal instead: a recovery
  // that recorded a role containment is NOT the outcome that terminal describes
  // (its transition refuses a predecessor carrying a containment, because the
  // record may not claim a containment the recovery never observed), so its
  // finalize refuses and its own failure closure quarantines too. This is the
  // half that keeps the new terminal from being a loophole around the refusal
  // asserted above, and it is deliberately pinned on the same one-role-contained
  // outcome so the two terminals cannot drift apart.
  const aiHarness = createHarness();
  const aiRoot = await createRoot();
  const aiTriple = mintOwnedTriple(aiHarness.composition);
  const aiOwner = await aiHarness.composition.reserveOwnedPlayerHostBootstrap(
    aiRoot,
    aiTriple.claim,
    aiTriple.playerHostReservation,
    aiTriple.aiClientReservation,
  );
  const aiTransitions = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(aiOwner),
  ).transitions;
  const aiActor = "9c2d4a86-1f57-4e02-8b39-5a7c0e1d6f28";
  await aiTransitions.beginRecovery(aiActor);
  await aiTransitions.recoveryRoleContained("playerHost", aiActor);

  await assert.rejects(
    productionCore.finalizeRecoveredPlayerHostAiSettledRuntimeAttempt(aiOwner, aiActor),
    /stardew_bootstrap_owner_recovery_finalize_failed/,
  );
  const aiPersisted = JSON.parse(await readFile(ownerPath(aiRoot), "utf8")) as Record<string, unknown>;
  assert.deepEqual(
    {
      state: aiPersisted.state,
      guardian: aiPersisted.guardianState,
      playerHost: aiPersisted.playerHostState,
      aiClient: aiPersisted.aiClientState,
      recovery: aiPersisted.recoveryInstanceId,
      cleanup: aiPersisted.cleanupDisposition,
      revision: aiPersisted.ownerRecordRevision,
    },
    {
      state: "quarantined",
      guardian: "quarantined",
      playerHost: "contained",
      aiClient: "quarantined",
      recovery: null,
      cleanup: "retry_required",
      revision: 4,
    },
  );
});

/**
 * The recovery half of Loop 5 ends by releasing the attempt: the durable parent
 * record reaches its terminal `contained` state, the registration pointer this
 * attempt's own reservation bound is released, and the attempt's declared
 * transaction artifacts are consumed.
 *
 * The pointer and the consumed transaction are the pair asserted here, because
 * only that pair returns the system to a usable state: a terminal record with a
 * still-bound pointer keeps refusing the next reservation, and a successfully
 * recovered attempt that keeps its whole transaction directory on disk is the
 * leak this path exists to stop. The parent record itself is not read back any
 * more: it is a declared managed path of its own attempt and the finalization
 * consumes it, so its terminal successor is established by the release (the
 * settlement re-reads the persisted record and requires the exact terminal
 * revision before it releases anything) and by the port-level transitions tests.
 */
test("finalizing a recovered attempt releases the bound registration pointer and consumes the attempt's declared transaction", async () => {
  const harness = createHarness();
  const root = await createRoot();
  // The crash residual this recovery exists for: the attempt's own reservation
  // had already bound the registration pointer when the process died.
  await writeRegistrationAttemptFixture(root, { marker: false, activeAttempt: true, owner: false });
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(owner),
  );
  const actor = "3d0f6b1e-5a72-4c18-9e34-7b2d8f0a1c65";
  await transitions.beginRecovery(actor);
  await transitions.recoveryRoleContained("playerHost", actor);
  await transitions.recoveryRoleContained("aiClient", actor);

  await productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(owner, actor);

  const registration = await readStardewInstallationRegistration(root);
  assert.equal(registration?.state, "ready");
  assert.equal(registration?.activeAttempt, null);
  assert.equal(registration?.revision, 3);
  // This attempt had staged nothing yet, so its whole declaration is the record
  // itself, and the record is what the cleanup consumes.
  await assert.rejects(
    readFile(ownerPath(root), "utf8"),
    { code: "ENOENT" },
    "a finalized attempt's declared transaction is consumed",
  );

  // The finalization is not repeatable: the exact actor is cleared with the
  // terminal successor, so a second call refuses instead of fabricating a
  // second terminal transition, and neither the released registration nor the
  // consumed transaction is touched by it.
  await assert.rejects(
    productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(owner, actor),
    /stardew_bootstrap_owner_recovery_finalize_failed/,
  );
  await assert.rejects(
    readFile(ownerPath(root), "utf8"),
    { code: "ENOENT" },
    "a repeated finalization rewrites nothing",
  );
  assert.equal((await readStardewInstallationRegistration(root))?.revision, 3);
});

/**
 * The AI-side recovery terminal, on the durable engine.
 *
 * It is the terminal for the recovery OUTCOME where the gate opened, the broker
 * classified the player role as not contained (the player's world is
 * deliberately left untouched) and settled the AI side by its own
 * classification, so the conversation returned before any role CAS. The test
 * pins the three things that make it honest rather than convenient:
 *
 * - it is reachable from `recovering` and from nowhere else;
 * - the successor it writes is a shape the strict v4 validator accepts (proved
 *   the only way a successor can be proved: the opener re-reads and validates the
 *   persisted record before it decides anything, so reaching its terminal refusal
 *   means the record passed that validator);
 * - it records what the recovery observed and nothing more: no role containment,
 *   the recovery actor cleared, and the recovery disposition left `pending`
 *   rather than an invented retry debt.
 */
test("the AI-side recovery terminal is reachable only from `recovering` and records no role containment", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: path,
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const actor = "7f4b2e91-6c05-4a3d-b8e7-1d9a0f3c5b62";
  // Not reachable from a predecessor that is not `recovering`. On such a record
  // the transition's own actor precondition fires first (a record that never began
  // a recovery has no recorded actor), and on an armed one the terminal refusal
  // follows; both are bounded codes and both leave the bytes exactly as they were.
  const before = await readFile(path, "utf8");
  await assert.rejects(
    transition.finalizeRecoveredAiSettledPlayerPreserved(1, actor),
    /stardew_bootstrap_owner_transition_(?:invalid|mismatch)/,
  );
  assert.equal(await readFile(path, "utf8"), before, "a refused terminal transition rewrites nothing");

  // The crashed attempt's own residue: the durable `recovering` CAS ran and then
  // the conversation returned at the player position, so no role CAS followed.
  await transition.beginRecovery(1, actor);
  const terminal = await transition.finalizeRecoveredAiSettledPlayerPreserved(2, actor);
  assert.deepEqual(
    {
      state: terminal.state,
      guardian: terminal.guardianState,
      playerHost: terminal.playerHostState,
      aiClient: terminal.aiClientState,
      recovery: terminal.recoveryInstanceId,
      cleanup: terminal.cleanupDisposition,
      revision: terminal.ownerRecordRevision,
    },
    {
      state: "ai_settled_player_preserved",
      guardian: "ai_settled_player_preserved",
      playerHost: "reserved",
      aiClient: "reserved",
      recovery: null,
      cleanup: "pending",
      revision: 3,
    },
    "the terminal records the observed outcome: no role contained, no actor, no retry debt",
  );

  // The terminal is not a state the same recovery can step out of, and the
  // opener - the ONE sanctioned opening path - refuses it AS terminal, which
  // also proves the persisted record satisfied the strict validator. The repeat
  // refuses because the terminal cleared the recovered actor, which is the same
  // bounded precondition an unstarted recovery meets.
  await assert.rejects(
    transition.finalizeRecoveredAiSettledPlayerPreserved(3, actor),
    /stardew_bootstrap_owner_transition_(?:invalid|mismatch)/,
  );
  const terminalBytes = await readFile(path, "utf8");
  await assert.rejects(
    productionCore.openRecoverableStardewBootstrapOwner({
      transactionRoot: root,
      bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
    }),
    /stardew_bootstrap_owner_recovery_terminal/,
  );
  assert.equal(await readFile(path, "utf8"), terminalBytes, "a terminal record is never reopened or rewritten");
});

/**
 * The AI-side terminal's validator shape, attacked from the outside.
 *
 * The terminal is a terminal the recovery OBSERVED, not a containment it did
 * not: every shape that would let a record wearing it claim more than that is
 * rejected by the same strict v4 validator every CAS successor goes through. The
 * honest shape is written first as the positive control - the opener refuses it
 * as TERMINAL, which is only reachable after validation - so the rejections
 * below cannot be passing for the wrong reason.
 */
test("no shape of the AI-side recovery terminal can claim a containment the recovery did not observe", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const path = ownerPath(root);
  const terminalShape = {
    state: "ai_settled_player_preserved",
    guardianState: "ai_settled_player_preserved",
  };

  await writeFile(path, `${JSON.stringify({ ...expectedRecord(), ...terminalShape })}\n`, "utf8");
  await assert.rejects(
    productionCore.openRecoverableStardewBootstrapOwner({
      transactionRoot: root,
      bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
    }),
    /stardew_bootstrap_owner_recovery_terminal/,
    "the honest terminal shape passes the validator and is then refused as terminal",
  );

  for (const forged of [
    // A containment in either role: the AI side is a fact the broker never
    // reported to the Host, and the player's world is deliberately preserved.
    { ...expectedRecord(), ...terminalShape, playerHostState: "contained" },
    { ...expectedRecord(), ...terminalShape, aiClientState: "contained" },
    // The retry-required debt this terminal must never carry: the AI side really
    // was cleaned up and the player's world needs no retry.
    { ...expectedRecord(), ...terminalShape, cleanupDisposition: "retry_required" },
    // A recovery actor that outlived the terminal, or a parent/guardian pair
    // that disagrees.
    { ...expectedRecord(), ...terminalShape, recoveryInstanceId: "recovery-forged" },
    { ...expectedRecord(), ...terminalShape, guardianState: "contained" },
    // A role state that is not even a role state.
    { ...expectedRecord(), ...terminalShape, playerHostState: "settled" },
  ]) {
    await writeFile(path, `${JSON.stringify(forged)}\n`, "utf8");
    const forgedBytes = await readFile(path, "utf8");
    await assert.rejects(
      productionCore.openRecoverableStardewBootstrapOwner({
        transactionRoot: root,
        bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
      }),
      /invalid_stardew_bootstrap_owner/,
      `a forged terminal shape must be rejected: ${JSON.stringify(forged)}`,
    );
    assert.equal(await readFile(path, "utf8"), forgedBytes, "a rejected record is never rewritten");
  }
});

/**
 * Closing out the AI-side terminal is one contract unit, and this is its whole
 * product effect: the durable parent record reaches its terminal successor, the
 * registration pointer the crashed attempt had bound is released, the attempt's
 * declared transaction is consumed - and the activation reservation the attempt
 * used to refuse now succeeds.
 *
 * The reservation is asserted on BOTH sides of the finalize because "the pointer
 * was released" is not the claim that matters: the claim is that the exact
 * reservation every later lifecycle's create AND resume depend on stopped being
 * refused. No flag is read here; the real reservation path runs twice.
 */
test("finalizing an AI-side recovery terminal releases the pointer, consumes the attempt and stops refusing the next reservation", async () => {
  const harness = createHarness();
  const root = await createRoot();
  // The crash residual this terminal exists for: the attempt's own reservation
  // had already bound the registration pointer when the process died.
  await writeRegistrationAttemptFixture(root, { marker: false, activeAttempt: true, owner: false });
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(owner),
  );
  const actor = "3e8a1c64-7b29-4d05-9f83-2c5e0a7b61d4";
  // A bare activation claim: the reservation path this test drives must not be
  // pre-bound to a role launch, because it reserves the roles itself.
  const mintActivationClaim = (composition: StardewPrivateBootstrapComposition, browserSessionId: string) =>
    composition.broker
      .confirm({
        playerId: "player-1",
        companionId: "companion-1",
        browserSessionId,
        expiresAtMs: 5_000,
      })
      .consume(browserSessionId);
  // The broker's player-role early return: the durable `recovering` CAS ran and
  // then the conversation stopped, so no role CAS ever followed.
  await transitions.beginRecovery(actor);

  // BEFORE: the attempt still occupies the registration, so a real activation
  // reservation - the exact point both the next create and the next resume are
  // refused at - is refused with the registration code. It is driven on its own
  // composition because one composition owns at most one Player Host launch
  // registration for its whole lifetime; the reservation PATH is the same
  // production one on both sides of the finalize.
  const beforeHarness = createHarness();
  await assert.rejects(
    beforeHarness.testCore.reserveOwnedPlayerHostBootstrapForActivation(
      root,
      mintActivationClaim(beforeHarness.composition, "browser-before"),
    ),
    /stardew_bootstrap_registration_held/,
  );

  await productionCore.finalizeRecoveredPlayerHostAiSettledRuntimeAttempt(owner, actor);

  const registration = await readStardewInstallationRegistration(root);
  assert.equal(registration?.state, "ready");
  assert.equal(registration?.activeAttempt, null);
  assert.equal(registration?.revision, 3);
  // The disposition is CONSUMED here, not left as a retry-required debt: the AI
  // side really was cleaned up and the player's world needs no retry, so the
  // attempt's whole declared transaction is gone.
  await assert.rejects(
    readFile(ownerPath(root), "utf8"),
    { code: "ENOENT" },
    "an AI-side terminal consumes its attempt's declared transaction",
  );

  // AFTER: the same reservation the crashed attempt refused now succeeds and
  // binds the pointer itself - the product outcome this terminal exists for.
  const afterHarness = createHarness();
  const next = await afterHarness.testCore.reserveOwnedPlayerHostBootstrapForActivation(
    root,
    mintActivationClaim(afterHarness.composition, "browser-after"),
  );
  assert.notEqual(next, undefined);
  const rebound = await readStardewInstallationRegistration(root);
  assert.equal(rebound?.revision, 4, "the reservation took the pointer past the release it found");
  assert.equal(rebound?.activeAttempt?.bootstrapCorrelation, "bootstrap-1");

  // Not repeatable: the terminal cleared the recovered actor, so a second
  // finalize refuses instead of fabricating a second terminal transition.
  await assert.rejects(
    productionCore.finalizeRecoveredPlayerHostAiSettledRuntimeAttempt(owner, actor),
    /stardew_bootstrap_owner_recovery_finalize_failed/,
  );
});

/**
 * The credential the opener hands out is what makes a crashed attempt reachable
 * at all: it is a composer owner handle registered in the same owner-facts
 * singleton every other owner uses, so the recovery drive, the settlement and
 * the post-recovery cleanup resolve it through one owner path. Its Guardian
 * binding is minted and consumed by the same single production consumption site
 * every other owner's binding goes through -- one binding per handle, refused as
 * soon as it exists, so no second in-process authority can appear for the
 * attempt.
 */
test("the opener's credential drives a recovery through the one owner binding and releases the same attempt's registration", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await writeRegistrationAttemptFixture(root, { marker: false, activeAttempt: true, owner: false });
  const triple = mintOwnedTriple(harness.composition);
  await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  // The credential alone closes out nothing: the recovery has to have been
  // driven through the one produced owner binding, so a finalize that no
  // consumed binding stands behind refuses instead of inventing a terminal
  // transition for a recovery that never ran.
  await assert.rejects(
    productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(
      opened.owner,
      "6f1c0a52-8d3b-4c77-9a10-2f5e6b7c8d90",
    ),
    /stardew_bootstrap_guardian_owner_binding_not_registered/,
  );
  const binding = productionCore.createStardewBootstrapGuardianOwnerBinding(opened.owner);
  // The handle carries the crashed attempt's own Guardian correlation: that is
  // what a native recovery conversation has to present, and it is read from the
  // tokenless arm frame this handle makes available.
  assert.deepEqual(productionCore.readStardewBootstrapGuardianNativeArmFrame(binding), {
    bootstrapId: "bootstrap-1",
    guardianInstanceId: "guardian-instance-1",
    guardianEpoch: 1,
    attemptId: "bootstrap-1",
    revision: "revision-1",
    leaseName: "Local\\GameBuddy-Test-Lease-1",
    playerJobName: "Local\\GameBuddy-Test-PlayerJob-1",
    aiJobName: "Local\\GameBuddy-Test-AiJob-1",
  });
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(binding);
  // One handle, one binding: minting a second one for the same handle refuses
  // instead of handing out a second Guardian owner authority for the attempt.
  assert.throws(
    () => productionCore.createStardewBootstrapGuardianOwnerBinding(opened.owner),
    /stardew_bootstrap_guardian_owner_binding_unavailable/,
  );

  const actor = "6f1c0a52-8d3b-4c77-9a10-2f5e6b7c8d90";
  await transitions.beginRecovery(actor);
  await transitions.recoveryRoleContained("playerHost", actor);
  await transitions.recoveryRoleContained("aiClient", actor);
  await productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(opened.owner, actor);

  const registration = await readStardewInstallationRegistration(root);
  assert.equal(registration?.state, "ready");
  assert.equal(registration?.activeAttempt, null);
  assert.equal(registration?.revision, 3);
  await assert.rejects(readFile(ownerPath(root), "utf8"), { code: "ENOENT" });
});

/**
 * The recovery handle is not a launch owner. It exists so a crashed attempt can
 * be driven to a terminal state; the attempt's launch reservations died with the
 * process that held them, so nothing may launch through it, and no composition
 * may claim it as one of its own owners.
 */
test("the recovery credential owns no launch authority and no composition accepts it as a live owner", async () => {
  const harness = createHarness();
  const root = await createRoot();
  // An attempt whose reserving process died before it could even stage a
  // profile: the credential still has to exist and still has to refuse launches.
  await reserveFresh(harness, root);

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  // Module-level owner seams resolve the handle (it is a real composer owner),
  // and the lifecycle binding refuses it because a recovered attempt is never a
  // fresh bootstrap owner.
  assert.throws(
    () => productionCore.consumeOwnedPlayerHostBootstrap(opened.owner, () => undefined),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  await assert.rejects(
    productionCore.stageOwnedPlayerHostProfile(opened.owner),
    /stardew_private_mod_profile_staging_dependencies_missing/,
  );
  // And no composition owns it, so every composition-bound launch surface (the
  // test view is the same binder the composition seams use) refuses it.
  assert.throws(() => ownerTestView(opened.owner), /stardew_owned_player_host_bootstrap_owner_not_registered/);
});

/**
 * The managed path vocabulary the composer is allowed to declare for a staged
 * Player Host attempt, deepest entries last. Kept literal here on purpose: it is
 * a frozen declaration this test reads as data, and a change to it has to be a
 * deliberate change on both sides.
 */
const PHASE_B_MANAGED_PATHS = [
  OWNER_FILE,
  "player-host",
  "player-host/Mods",
  "player-host/Mods/GameBuddy",
  "player-host/Mods/GameBuddy/config.json",
  "player-host/Mods/GameBuddy/GameBuddy.Stardew.Core.dll",
  "player-host/Mods/GameBuddy/GameBuddy.Stardew.deps.json",
  "player-host/Mods/GameBuddy/GameBuddy.Stardew.dll",
  "player-host/Mods/GameBuddy/manifest.json",
] as const;

/**
 * The owner ruling: the companion world persists across bootstrap attempts, so an
 * attempt's delete surface may never name a Stardew save. The declaration is
 * admitted only as contained relative paths, so anything that would reach
 * outside the attempt's own transaction directory -- an absolute or
 * drive-qualified save folder, a UNC share, or any `..` traversal -- fails
 * loudly when the set is authored rather than when it is consumed.
 */
test("an attempt's managed path declaration can never name a path outside its own transaction directory", () => {
  const declared = productionCore.ownedManagedPathSet([...PHASE_B_MANAGED_PATHS] as const);
  assert.deepEqual([...declared], [...PHASE_B_MANAGED_PATHS]);
  for (const escape of [
    "C:/Users/player/AppData/Roaming/StardewValley/Saves/GameBuddyFarm_445094166",
    "C:\\Users\\player\\AppData\\Roaming\\StardewValley\\Saves\\GameBuddyFarm_445094166",
    "/stardew-valley/Saves/GameBuddyFarm_445094166",
    "//server/share/StardewValley/Saves/GameBuddyFarm_445094166",
    "../../../StardewValley/Saves/GameBuddyFarm_445094166",
    "player-host/../../../StardewValley/Saves/GameBuddyFarm_445094166",
    "player-host/./Mods",
    "player-host//Mods",
    "",
  ]) {
    assert.throws(
      () => productionCore.ownedManagedPathSet([OWNER_FILE, escape]),
      /stardew_bootstrap_managed_path_not_contained/,
      `declared escape ${JSON.stringify(escape)} must be refused`,
    );
  }
});

/**
 * D5: the cleanup consumes exactly the record's own declaration. A declared file
 * is gone, a declared path that was never written is not an error, and nothing
 * undeclared is touched -- not the file an undeclared writer left inside a
 * declared directory (which therefore keeps that directory alive, because the
 * cleanup never recurses into what the record did not declare) and not the
 * AI-client subtree this attempt never declared.
 */
test("finalization deletes exactly the declared managed paths and refuses to widen the delete surface", async () => {
  const root = await createRoot();
  await writeRegistrationAttemptFixture(root, { marker: false, activeAttempt: true, owner: false });
  const transaction = join(root, "stardew-private-bootstrap", "bootstrap-1");
  const hostModDirectory = join(transaction, "player-host", "Mods", "GameBuddy");
  await mkdir(hostModDirectory, { recursive: true });
  await mkdir(join(transaction, "session"), { recursive: true });
  await mkdir(join(transaction, "ai-client", "Mods", "GameBuddy"), { recursive: true });
  const undeclared = new Map([
    [join(hostModDirectory, "undeclared-notes.txt"), "undeclared-file"],
    [join(transaction, "session", "stardew-farmhand-manifest.json"), "undeclared-subtree"],
    [join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "undeclared-subtree"],
  ]);
  await writeFile(join(hostModDirectory, "config.json"), "declared-file", "utf8");
  await writeFile(join(hostModDirectory, "manifest.json"), "declared-file", "utf8");
  for (const [path, content] of undeclared) await writeFile(path, content, "utf8");
  // The crash left the staged declaration behind; the four package entries were
  // declared but never written, which the cleanup has to tolerate.
  await writeFile(
    ownerPath(root),
    JSON.stringify({
      ...expectedOwnedRecord(),
      managedPaths: [...PHASE_B_MANAGED_PATHS],
    }),
    "utf8",
  );

  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: root,
    bootstrapFacts: { bootstrapId: "bootstrap-1", playerId: "player-1", companionId: "companion-1" },
  });
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(opened.owner),
  );
  const actor = "9c2b7d41-6e58-4a93-8f27-1b0d4c5e6a73";
  await transitions.beginRecovery(actor);
  await transitions.recoveryRoleContained("playerHost", actor);
  await transitions.recoveryRoleContained("aiClient", actor);
  await productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(opened.owner, actor);

  assert.equal((await readStardewInstallationRegistration(root))?.activeAttempt, null);
  await assert.rejects(readFile(join(hostModDirectory, "config.json"), "utf8"), { code: "ENOENT" });
  await assert.rejects(readFile(join(hostModDirectory, "manifest.json"), "utf8"), { code: "ENOENT" });
  await assert.rejects(readFile(ownerPath(root), "utf8"), { code: "ENOENT" });
  for (const [path, content] of undeclared) {
    assert.equal(await readFile(path, "utf8"), content, `${path} is undeclared and must survive the cleanup`);
  }
});

/**
 * The owner ruling: the companion world persists across bootstrap attempts, so no
 * exit of an attempt may reach a `GameBuddyFarm_*` slot in the Stardew saves
 * root. The attempt does own its own transaction directory, and exactly one exit
 * consumes it -- the crash/recovery cleanup. This drives the two exits this file
 * can reach while a companion world exists and asserts that world is
 * byte-identical after each:
 *
 * - endgame settlement reaches the attempt's terminal `contained` record and
 *   releases the bound registration, but consumes no declaration, so even the
 *   attempt's own transaction survives it;
 * - the crash/recovery finalization is the one exit that deletes, and it deletes
 *   exactly the paths the record declares, relative to the attempt's own
 *   directory -- never a sibling of it, and never anything in a saves root.
 *
 * The ordinary-close exit cannot be driven from this file: `close` is the
 * contained runtime's own member (`StardewGuardianPlatform.close` forwards to
 * `runtime.close()`), and no materialized contained runtime is built here. What
 * makes it safe is asserted where it is decidable instead -- the close path never
 * reaches the durable attempt, let alone a cleanup -- and the only consumer of an
 * attempt's declaration is `consumeRecoveredAttemptCleanup`, exercised below.
 */
test("no attempt exit can reach a companion world in the Stardew saves root", async (t) => {
  const harness = createHarness();
  const savesRoot = await createRoot("gamebuddy-stardew-saves-");
  t.after(() => rm(savesRoot, { recursive: true, force: true }));
  // A world a companion session created, with the identity the native game gives
  // it: farm name `GameBuddy Farm` sanitized to the folder basename, plus the
  // game's own unique id and the SaveGameInfo the native save list reads.
  const companionSlot = "GameBuddyFarm_451234657";
  const companion = join(savesRoot, companionSlot);
  await mkdir(companion, { recursive: true });
  await writeFile(join(companion, companionSlot), "companion-save-body", "utf8");
  await writeFile(join(companion, "SaveGameInfo"), "companion-save-info", "utf8");
  const snapshotCompanion = async (): Promise<readonly string[]> => {
    const leaves = (await readdir(companion, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    const snapshot: string[] = [];
    for (const leaf of leaves) snapshot.push(`${leaf}:${(await readFile(join(companion, leaf))).toString("base64")}`);
    return snapshot;
  };
  const companionBefore = await snapshotCompanion();

  // Exit 1 -- endgame settlement.
  const endgameRoot = await createRoot();
  await writeRegistrationAttemptFixture(endgameRoot, { marker: false, activeAttempt: true, owner: false });
  const endgameTriple = mintOwnedTriple(harness.composition);
  const endgameOwner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    endgameRoot,
    endgameTriple.claim,
    endgameTriple.playerHostReservation,
    endgameTriple.aiClientReservation,
  );
  productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(endgameOwner),
  );
  await productionCore.settleOwnedPlayerHostContainedRuntimeAttempt(endgameOwner, ["playerHost", "aiClient"]);
  const settled = JSON.parse(await readFile(ownerPath(endgameRoot), "utf8")) as Record<string, unknown>;
  assert.equal(settled.state, "contained");
  assert.equal((await readStardewInstallationRegistration(endgameRoot))?.activeAttempt, null);
  assert.deepEqual(await snapshotCompanion(), companionBefore, "endgame settlement must not touch a companion world");

  // Exit 2 -- the crash/recovery cleanup, the only exit that deletes anything.
  // It runs on its own composition because a composition's Player Host launch
  // slot is one-at-a-time and the endgame above never launched its reservation.
  const recoveryHarness = createHarness();
  const recoveryRoot = await createRoot();
  await writeRegistrationAttemptFixture(recoveryRoot, { marker: false, activeAttempt: true, owner: false });
  const recoveryTriple = mintOwnedTriple(recoveryHarness.composition);
  const recoveryOwner = await recoveryHarness.composition.reserveOwnedPlayerHostBootstrap(
    recoveryRoot,
    recoveryTriple.claim,
    recoveryTriple.playerHostReservation,
    recoveryTriple.aiClientReservation,
  );
  const { transitions } = productionCore.consumeStardewBootstrapGuardianOwnerBinding(
    productionCore.createStardewBootstrapGuardianOwnerBinding(recoveryOwner),
  );
  const actor = "6f1a9c04-2b7e-4d51-9a83-0c5e7d41b28f";
  await transitions.beginRecovery(actor);
  await transitions.recoveryRoleContained("playerHost", actor);
  await transitions.recoveryRoleContained("aiClient", actor);
  await productionCore.finalizeRecoveredPlayerHostContainedRuntimeAttempt(recoveryOwner, actor);
  await assert.rejects(
    readFile(ownerPath(recoveryRoot), "utf8"),
    { code: "ENOENT" },
    "the recovery cleanup is the exit that consumes the attempt's declaration",
  );
  assert.deepEqual(await snapshotCompanion(), companionBefore, "the recovery cleanup must not touch a companion world");
});

test("v4 owner quarantine is monotonic, fence-bound, preserves contained roles, and strict-rereads", async () => {
  const harness = createHarness();
  const root = await createRoot();
  await reserveFresh(harness, root);
  const transition = createOwnerTransitions(harness, {
    ownerPath: ownerPath(root),
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding(),
    },
  });
  const quarantined = await transition.quarantine(1);
  assert.equal(quarantined.ownerRecordRevision, 2);
  assert.equal(quarantined.state, "quarantined");
  assert.equal(quarantined.cleanupDisposition, "retry_required");
  await assert.rejects(transition.quarantine(1), /transition_mismatch/);
  const alteredFence = createOwnerTransitions(harness, {
    ownerPath: ownerPath(root),
    containmentRoot: root,
    immutableFence: {
      bootstrapId: "bootstrap-1",
      playerId: "player-1",
      companionId: "companion-1",
      guardian: expectedGuardianBinding({ revision: "other" }),
    },
  });
  await assert.rejects(alteredFence.quarantine(2), /transition_mismatch/);
  assert.equal(Object.isFrozen(quarantined), true);
  assert.equal(Object.isFrozen(quarantined.guardian), true);
});

test("public composer declaration excludes guardian native record facts", async () => {
  const source = await readFile(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "..",
      "src",
      "games",
      "stardew",
      "lifecycle",
      "stardew-private-bootstrap-composer.ts",
    ),
    "utf8",
  );
  for (const forbidden of [
    "StardewGuardianBinding",
    "StardewPrivateBootstrapOwnerRecord",
    "StardewExternalPlayerHostPhaseAOwnerOwnerRecord",
    "StardewOwnedPlayerHostBootstrapOwnerRecord",
    "leaseName",
    "playerJobName",
    "aiJobName",
    "ownerRecordRevision",
    "schema",
  ])
    assert.equal(source.includes(forbidden), false, forbidden);
});

test("production composer exports no testing or Player Host profile staging staging entry", () => {
  assert.deepEqual(Object.keys(productionComposer), ["createStardewPrivateBootstrapComposition"]);
  for (const forbidden of ["Testing", "testing", "Stage", "stage", "Dependencies", "dependencies"]) {
    assert.equal(
      Object.keys(productionComposer).some((key) => key.includes(forbidden)),
      false,
    );
  }
});

test("production core namespace has no injectable owner-transition testing factory", () => {
  assert.equal("createStardewBootstrapOwnerTransitionPrimitivesForTesting" in productionCore, false);
  assert.equal(
    Object.keys(productionCore).some((key) => /OwnerTransitionPersistence|TransitionPrimitivesForTesting/.test(key)),
    false,
  );
});

test("production internal exports no testing constructor, raw owner view, or binder", () => {
  assert.deepEqual(Object.keys(internalComposer).sort(), [
    "consumeOwnedPlayerHostBootstrap",
    "createStardewPrivateBootstrapComposition",
    "settleOwnedPlayerHostRegistrationAttempt",
    "stageOwnedPlayerHostProfile",
    "terminalizeOwnedPlayerHostBootstrap",
  ]);
  for (const forbidden of ["Testing", "testing", "Test", "test", "View", "view", "Bind", "bind", "Raw", "raw"]) {
    assert.equal(
      Object.keys(internalComposer).some((key) => key.includes(forbidden)),
      false,
    );
  }
  assert.equal(internalComposer.stageOwnedPlayerHostProfile.length, 1);
  assert.equal("createOwnedPlayerHostAttachmentFlow" in internalComposer, false);
  assert.equal("createOwnedPlayerHostAttachmentFlow" in productionComposer, false);
  assert.equal("launchStagedPlayerHost" in internalComposer, false);
  assert.equal("launchStagedPlayerHost" in productionComposer, false);
  assert.equal("materializeAiClientProfileAfterManifestAdmission" in internalComposer, false);
  assert.equal("materializeAiClientProfileAfterManifestAdmission" in productionComposer, false);
  assert.equal("launchStagedPlayerHostForTesting" in internalComposer, false);
  assert.equal("launchStagedPlayerHostForTesting" in productionComposer, false);
  assert.deepEqual(Object.keys(composerTestSupport).sort(), [
    "bindStardewPrivateBootstrapOwnerTestSupport",
    "consumeStagedOwnedPlayerHostProfileForTesting",
    "createStardewPrivateBootstrapComposerTestSupport",
    "launchStagedPlayerHostForTesting",
  ]);
  assert.deepEqual(Object.keys(composerTestSupportInternal).sort(), [
    "bindStardewPrivateBootstrapOwnerTestSupport",
    "consumeOwnedFarmhandBridgeConnectionForTesting",
    "consumeStagedOwnedPlayerHostProfileForTesting",
    "createOwnerTransitionsForTesting",
    "createStardewPrivateBootstrapCompositionForTesting",
    "launchMaterializedAiClientContainedForTesting",
    "launchMaterializedAiClientForTesting",
    "launchStagedPlayerHostForTesting",
    "materializeAiClientProfileAfterManifestAdmissionForTesting",
    "replaceStagedInstallationLocatorForTesting",
  ]);
  assert.equal("materializeAiClientProfileAfterManifestAdmissionForTesting" in composerTestSupport, false);
  assert.equal("materializeAiClientProfileAfterManifestAdmissionForTesting" in composerTestSupportInternal, true);
  assert.equal(
    typeof composerTestSupportInternal.materializeAiClientProfileAfterManifestAdmissionForTesting,
    "function",
  );
});

test("only the production internal and dedicated test-only adapter import the composer core", async () => {
  const sourceRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "..",
    "src",
    "games",
    "stardew",
    "lifecycle",
  );
  // This test is one of the three files allowed to import the core, so it names itself from the running module
  // rather than from a literal path: a rename of this file must not weaken the assertion, and any fourth importer
  // still fails it.
  const thisTestLeaf = basename(fileURLToPath(import.meta.url)).replace(/\.js$/u, ".ts");
  const leaves = (await readdir(sourceRoot, { recursive: true }))
    .map((leaf) => leaf.replaceAll("\\", "/"))
    .filter((leaf) => leaf.endsWith(".ts"));
  const coreImporters: string[] = [];
  const testInternalImporters: string[] = [];
  for (const leaf of leaves) {
    const source = await readFile(join(sourceRoot, leaf), "utf8");
    if (/from\s+["'][^"']*stardew-private-bootstrap-composer\.core\.internal\.js["']/.test(source)) {
      coreImporters.push(leaf);
    }
    if (/from\s+["'][^"']*stardew-private-bootstrap-composer\.test-support-internal\.js["']/.test(source)) {
      testInternalImporters.push(leaf);
    }
  }
  const { shape: publicComposerSource } = readSourceShape(join(sourceRoot, "stardew-private-bootstrap-composer.ts"));
  assert.match(publicComposerSource, /return Object\.freeze\(\{/);
  for (const member of [
    "broker: composition.broker",
    "playerHostProcessOwner: composition.playerHostProcessOwner",
    "aiClientProcessOwner: composition.aiClientProcessOwner",
    "createRoleLifecycleFacade: composition.createRoleLifecycleFacade",
    "reserveExternalPlayerHostPhaseA: composition.reserveExternalPlayerHostPhaseA",
    "reserveOwnedPlayerHostBootstrap: composition.reserveOwnedPlayerHostBootstrap",
  ])
    assert.equal(publicComposerSource.includes(member), true, member);
  assert.equal(publicComposerSource.includes("...composition"), false);
  assert.equal(publicComposerSource.includes("as StardewPrivateBootstrapComposition"), false);
  assert.equal(publicComposerSource.includes("launchStagedPlayerHost"), false);

  assert.deepEqual(
    coreImporters.sort(),
    [
      // The cabin-quarantine release suite drives the composer's own refusal names, so it reads the core's
      // exported classifier instead of spelling them again.
      "stardew-cabin-quarantine-release.private.test.ts",
      "stardew-private-bootstrap-composer.internal.ts",
      "stardew-private-bootstrap-composer.test-support-internal.ts",
      thisTestLeaf,
    ].sort(),
  );
  assert.deepEqual(
    testInternalImporters.sort(),
    [
      "stardew-private-bootstrap-composer.test-fixtures.ts",
      "stardew-private-bootstrap-composer.test-support.ts",
      thisTestLeaf,
    ].sort(),
  );
  const productionCoreSource = await readFile(
    join(sourceRoot, "stardew-private-bootstrap-composer.core.internal.ts"),
    "utf8",
  );
  const productionInternal = await readFile(join(sourceRoot, "stardew-private-bootstrap-composer.internal.ts"), "utf8");
  assert.doesNotMatch(productionCoreSource, /from\s+["'][^"']*stardew-bootstrap-guardian\.private\.js["']/);
  assert.doesNotMatch(
    productionCoreSource,
    /export\s+(?:type\s+)?(?:function|type)\s+(?:createStardewBootstrapOwnerTransitionPrimitivesForTesting|OwnerTransitionPersistence)/,
  );
  assert.doesNotMatch(productionInternal, /test-support|ForTesting|TestView|TestingComposition/);
});

test("production internal composition exposes only the private C1 materializer while public facade remains unchanged", (t) => {
  if (process.platform !== "win32") return t.skip("the private bootstrap composition is Windows-only");
  const internal = internalComposer.createStardewPrivateBootstrapComposition();
  assert.deepEqual(
    Object.keys(internal).sort(),
    [
      "abandonFarmhandAiClientActivation",
      "composition",
      "consumeOwnedFarmhandBridgeConnection",
      "createOwnedPlayerHostAttachmentFlow",
      "createOwnedPlayerHostManifestHandoffCoordinator",
      "forgetOwnedPlayerHostMaterial",
      "launchMaterializedAiClient",
      "launchMaterializedAiClientContained",
      "launchStagedPlayerHost",
      "launchStagedPlayerHostContained",
      "materializeAiClientProfileAfterManifestAdmission",
      "noteAttemptEnded",
      "prepareFreshFarmhandAiClientActivation",
      "projectPlayerActionPolicyIntoOwnedAttempt",
      "quarantineOwnedPlayerHostOwner",
      "readAndCorrelateOwnedPlayerHostSession",
      "reconcileHeldBootstrapRegistration",
      "replaceStagedInstallationLocator",
      "reserveOwnedPlayerHostBootstrapForActivation",
      "settleOwnedPlayerHostContainedRuntimeAttempt",
      "stageOwnedPlayerHostProfile",
      "terminalizeOwnedPlayerHostOwner",
    ].sort(),
  );
  assert.equal(typeof internal.materializeAiClientProfileAfterManifestAdmission, "function");
  assert.equal(typeof internal.quarantineOwnedPlayerHostOwner, "function");
  assert.equal(typeof internal.forgetOwnedPlayerHostMaterial, "function");
  assert.deepEqual(Object.keys(internal.composition).sort(), [
    "aiClientProcessOwner",
    "broker",
    "createRoleLifecycleFacade",
    "playerHostProcessOwner",
    "reserveExternalPlayerHostPhaseA",
    "reserveOwnedPlayerHostBootstrap",
  ]);
  assert.equal("quarantineOwnedPlayerHostOwner" in productionComposer, false);
  assert.equal("quarantineOwnedPlayerHostOwner" in internal.composition, false);
  assert.equal("materializeAiClientProfileAfterManifestAdmission" in productionComposer, false);
});

test("closed composition has exact public keys and no registrar, launch, or persistence callback", () => {
  const { composition } = createHarness();

  assert.equal(Object.isFrozen(composition), true);
  assert.deepEqual(Object.keys(composition).sort(), [
    "aiClientProcessOwner",
    "broker",
    "createRoleLifecycleFacade",
    "playerHostProcessOwner",
    "reserveExternalPlayerHostPhaseA",
    "reserveOwnedPlayerHostBootstrap",
  ]);
  for (const forbidden of ["register", "registrar", "persist", "launch", "rawSpawn", "rawProbe"]) {
    assert.equal(forbidden in composition, false);
  }
  assert.deepEqual(Object.keys(composition.broker).sort(), ["close", "confirm"]);
  assert.deepEqual(Object.keys(composition.aiClientProcessOwner).sort(), [
    "noteAiClientEnded",
    "readOwnedAiClientGeneration",
    "readStatus",
    "reserveAiClientLaunch",
    "stopOwnedAiClient",
  ]);
  assert.deepEqual(Object.keys(composition.playerHostProcessOwner).sort(), [
    "notePlayerHostEnded",
    "readStatus",
    "reservePlayerHostLaunch",
    "stopOwnedPlayerHost",
  ]);
});

test("role lifecycle facade closes over this composition's exact AI owner", async () => {
  const left = createHarness();
  const right = createHarness();
  const attachment = new StardewAttachmentFlow({
    sessionDirectory: await createRoot("gamebuddy-lifecycle-attachment-"),
    sessionToken: "session-token-012345",
    companionId: "companion-1",
    nowMs: () => 1_000,
  });
  const facade = left.composition.createRoleLifecycleFacade(attachment);

  assert.deepEqual(Reflect.ownKeys(facade), []);
  assert.equal("aiClientProcessOwner" in facade, false);
  assert.equal("reserveAiClientLaunch" in facade, false);
  assert.equal("launch" in facade, false);
  assert.deepEqual((await facade.readRoleLifecycleView()).aiClient, {
    state: "not_started",
    ownership: "none",
  });

  const rightOwner = await reserveFresh(right, await createRoot("gamebuddy-lifecycle-right-"));
  rightOwner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["right"] }));
  assert.deepEqual((await facade.readRoleLifecycleView()).aiClient, {
    state: "not_started",
    ownership: "none",
  });

  const leftOwner = await reserveFresh(left, await createRoot("gamebuddy-lifecycle-left-"));
  leftOwner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["left"] }));
  assert.deepEqual((await facade.readRoleLifecycleView()).aiClient, {
    state: "awaiting_attestation",
    ownership: "gamebuddy_direct_spawn",
    lastStopOutcome: "none",
  });

  assert.deepEqual(facade.stopOwnedAiClient(), { kind: "terminated", killed: true });
  assert.deepEqual((await facade.readRoleLifecycleView()).aiClient, {
    state: "stopped",
    ownership: "gamebuddy_direct_spawn",
  });
});

test("test-support accepts only raw OS, identity, and clock dependencies", () => {
  const base = {
    rawSpawn: (() => {
      throw new Error("unused");
    }) as StardewAiClientProcessSpawn,
    rawProbe: (() => null) as StardewAiClientProcessProbe,
    rawPlayerHostSpawn: (() => {
      throw new Error("unused");
    }) as StardewAiClientProcessSpawn,
    rawPlayerHostProbe: (() => null) as StardewAiClientProcessProbe,
    createBootstrapIdentity: () => "bootstrap-1",
    createGuardianRevision: () => "revision-1",
    createGuardianInstanceId: () => "guardian-instance-1",
    createGuardianEpoch: () => 1,
    createGuardianLeaseName: () => "Local\\GameBuddy-Test-Lease-1",
    createGuardianPlayerJobName: () => "Local\\GameBuddy-Test-PlayerJob-1",
    createGuardianAiJobName: () => "Local\\GameBuddy-Test-AiJob-1",
    createLaunchGeneration: () => "generation-1",
    createPlayerHostLaunchGeneration: () => "player-generation-1",
    nowMs: () => 1_000,
  };

  assert.throws(
    () => createStardewPrivateBootstrapComposerTestSupport({ ...base, persist: () => undefined } as never),
    /invalid_stardew_private_bootstrap_testing_dependencies/,
  );
  assert.throws(
    () => createStardewPrivateBootstrapComposerTestSupport({ ...base, registrar: () => undefined } as never),
    /invalid_stardew_private_bootstrap_testing_dependencies/,
  );
  assert.throws(
    () =>
      createStardewPrivateBootstrapComposerTestSupport({
        ...base,
        staging: {
          readPackage: async () => ({ root: resolve("/verified-package"), entries: [] }),
          createSecret: () => "session-secret-012345",
          createPipeName: () => "legacy-bridge-pipe",
          nowMs: () => 1_000,
        },
      } as never),
    /invalid_stardew_private_bootstrap_testing_dependencies/,
  );
  const composition = createStardewPrivateBootstrapComposerTestSupport(base);
  assert.deepEqual(Object.keys(composition).sort(), [
    "aiClientProcessOwner",
    "broker",
    "createRoleLifecycleFacade",
    "playerHostProcessOwner",
    "reserveExternalPlayerHostPhaseA",
    "reserveOwnedPlayerHostBootstrap",
  ]);
});

test("exact internal claim/reservation pair writes only the v4 external-player/manager-generation record", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const owner = await reserveFresh(harness, root);

  const persisted = JSON.parse(await readFile(ownerPath(root), "utf8"));
  assert.deepEqual(persisted, expectedRecord());
  assert.equal(Object.isFrozen(owner), true);
  assert.deepEqual(Reflect.ownKeys(owner).sort(), ["consumeAiClientLaunch", "quarantine"]);
  for (const forbidden of ["record", "transactionDirectory", "guardian", "leaseName", "playerJobName", "aiJobName"]) {
    assert.equal(forbidden in owner, false);
  }
});

test("owner persistence generates exact single-separator Local guardian names before its durable reread", async () => {
  const harness = createHarness({
    guardianRevisions: ["guardian-revision-1"],
    guardianLeaseNames: ["Local\\lease_name"],
    guardianPlayerJobNames: ["Local\\player_job_name"],
    guardianAiJobNames: ["Local\\ai_job_name"],
  });
  const root = await createRoot();
  await reserveFresh(harness, root);

  assert.deepEqual(JSON.parse(await readFile(ownerPath(root), "utf8")).guardian, {
    bindingRevision: "guardian-revision-1",
    guardianInstanceId: "guardian-instance-1",
    guardianEpoch: 1,
    leaseName: "Local\\lease_name",
    playerJobName: "Local\\player_job_name",
    aiJobName: "Local\\ai_job_name",
  });
});

test("owner persistence rejects invalid or non-distinct Guardian identities before writing owner.json", async () => {
  for (const input of [
    { guardianLeaseNames: ["Local\\\\double_separator"] },
    { guardianPlayerJobNames: ["Global\\wrong_namespace"] },
    { guardianAiJobNames: ["Local\\lease_name"], guardianLeaseNames: ["Local\\lease_name"] },
  ]) {
    const harness = createHarness(input);
    const root = await createRoot();
    await assert.rejects(reserveFresh(harness, root), /invalid_stardew_guardian_binding/);
    await assert.rejects(readFile(ownerPath(root), "utf8"), /ENOENT/);
  }
});

test("owned Player Host bootstrap reservation binds exact nominal triple and durably rereads both manager generations", async () => {
  const harness = createHarness({
    launchGenerations: ["ai-exact-generation"],
    playerHostLaunchGenerations: ["player-exact-generation"],
  });
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const expected = expectedOwnedRecord({
    playerHostGeneration: "player-exact-generation",
    aiGeneration: "ai-exact-generation",
  });

  assert.deepEqual(ownerTestView(owner).record, expected);
  assert.equal(Object.isFrozen(owner), true);
  assert.equal(Object.isFrozen(ownerTestView(owner).record.playerHost), true);
  assert.equal(Object.isFrozen(ownerTestView(owner).record.aiClient), true);
  assert.deepEqual(JSON.parse(await readFile(ownerPath(root), "utf8")), expected);
  assert.deepEqual(Reflect.ownKeys(owner), []);
  assert.equal(Object.getPrototypeOf(owner), Object.prototype);
  const serialized = JSON.stringify(ownerTestView(owner).record);
  for (const forbidden of ["browserSessionId", "pid", "creationDate", "executable", "args"]) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test("internal owned quarantine is exact-composition, retryable after persistence uncertainty, and absent publicly", async () => {
  const leftHarness = createHarness();
  const rightHarness = createHarness({ bootstrapIds: ["right-quarantine-bootstrap"] });
  const left = createStardewPrivateBootstrapCompositionForTesting(leftHarness.dependencies);
  const right = createStardewPrivateBootstrapCompositionForTesting(rightHarness.dependencies);
  const root = await createRoot();
  const triple = mintOwnedTriple(left.composition);
  const owner = await left.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  assert.throws(
    () => right.quarantineOwnedPlayerHostOwner(owner),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.throws(
    () => left.quarantineOwnedPlayerHostOwner(Object.freeze({}) as StardewOwnedPlayerHostBootstrap),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );

  const expectedReserved = expectedOwnedRecord();
  await writeFile(ownerPath(root), "{corrupt", "utf8");
  const first = left.quarantineOwnedPlayerHostOwner(owner);
  const concurrent = left.quarantineOwnedPlayerHostOwner(owner);
  assert.equal(first, concurrent);
  await assert.rejects(first, /invalid_strict_json_file|Unexpected token|JSON/);
  await assert.rejects(concurrent, /invalid_strict_json_file|Unexpected token|JSON/);

  const ownerView = left.bindOwnedPlayerHostPhaseAOwner(owner);
  assert.equal(ownerView.hasPrivateMaterial(), false);
  assert.throws(() => ownerView.consumePlayerHostLaunch(() => undefined), /stardew_player_host_launch_not_available/);
  assert.throws(() => ownerView.consumeAiClientLaunch(() => undefined), /stardew_ai_client_launch_not_available/);

  await writeFile(ownerPath(root), `${JSON.stringify(expectedReserved)}\n`, "utf8");
  await left.quarantineOwnedPlayerHostOwner(owner);
  assert.deepEqual(JSON.parse(await readFile(ownerPath(root), "utf8")), expectedOwnedRecord({ state: "quarantined" }));
  await left.quarantineOwnedPlayerHostOwner(owner);

  assert.equal("quarantineOwnedPlayerHostOwner" in left.composition, false);
  assert.equal("quarantineOwnedPlayerHostOwner" in productionComposer, false);
});

test("owned public owner is frozen, empty, and has no record, path, quarantine, or raw launch reachability", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  assert.equal(Object.isFrozen(owner), true);
  assert.deepEqual(Reflect.ownKeys(owner), []);
  for (const forbidden of [
    "record",
    "transactionDirectory",
    "quarantine",
    "consumePlayerHostLaunch",
    "consumeAiClientLaunch",
  ])
    assert.equal(forbidden in owner, false);
  assert.equal(JSON.stringify(owner), "{}");
});

test("bound test support rejects forged and cross-composition owners before raw spawn", async () => {
  const left = createHarness();
  const right = createHarness();
  const triple = mintOwnedTriple(left.composition);
  const owner = await left.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  assert.throws(
    () => bindStardewPrivateBootstrapOwnerTestSupport(Object.freeze({}) as typeof owner, left.composition),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.throws(
    () => bindStardewPrivateBootstrapOwnerTestSupport(owner, right.composition),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.deepEqual(left.playerHostSpawnCalls, []);
  assert.deepEqual(right.playerHostSpawnCalls, []);
});

test("owned Player Host bootstrap reservation rejects structural and cross-composition identities for all three inputs", async () => {
  const left = createHarness({ bootstrapIds: ["left-bootstrap"] });
  const right = createHarness({ bootstrapIds: ["right-bootstrap"] });
  const leftTriple = mintOwnedTriple(left.composition);
  const rightTriple = mintOwnedTriple(right.composition);
  const structuralClaim = Object.freeze({}) as StardewPlayerHostBootstrapClaim;
  const structuralPlayer = Object.freeze({}) as StardewPlayerHostLaunchReservation;
  const structuralAi = Object.freeze({}) as StardewAiClientLaunchReservation;

  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      structuralClaim,
      leftTriple.playerHostReservation,
      leftTriple.aiClientReservation,
    ),
    /stardew_bootstrap_claim_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      leftTriple.claim,
      structuralPlayer,
      leftTriple.aiClientReservation,
    ),
    /stardew_player_host_reservation_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      leftTriple.claim,
      leftTriple.playerHostReservation,
      structuralAi,
    ),
    /stardew_ai_client_reservation_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      rightTriple.claim,
      leftTriple.playerHostReservation,
      leftTriple.aiClientReservation,
    ),
    /stardew_bootstrap_claim_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      leftTriple.claim,
      rightTriple.playerHostReservation,
      leftTriple.aiClientReservation,
    ),
    /stardew_player_host_reservation_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      leftTriple.claim,
      leftTriple.playerHostReservation,
      rightTriple.aiClientReservation,
    ),
    /stardew_ai_client_reservation_not_registered/,
  );
});

test("owned Player Host bootstrap reservation returns only after durable reread and rejects malformed persisted bytes", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const path = ownerPath(root);
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolveGate) => {
    releaseRead = resolveGate;
  });
  let rereadObserved = false;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await rm(requestPath(request), { force: true });
          await writeFile(path, "{not-json", "utf8");
          rereadObserved = true;
          await readGate;
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );
  const triple = mintOwnedTriple(harness.composition);
  let settled = false;
  const pending = harness.composition
    .reserveOwnedPlayerHostBootstrap(root, triple.claim, triple.playerHostReservation, triple.aiClientReservation)
    .finally(() => {
      settled = true;
    });

  await waitFor(() => rereadObserved);
  assert.equal(settled, false);
  releaseRead();
  await assert.rejects(pending, /invalid_strict_json_file|Unexpected token|JSON/);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("owned Player Host bootstrap reservation synchronously binds exact triple so concurrent reserve has one winner", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const results = await Promise.allSettled([
    harness.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    ),
    harness.composition.reserveOwnedPlayerHostBootstrap(
      await createRoot(),
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    ),
  ]);

  // THE STATUS LIST IS THE POPULATION: two calls, one of each outcome, and the rejected one is matched by reason below.
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  assert.match(String(rejected?.reason), /stardew_bootstrap_claim_not_available/);
});

test("cross-topology race binds one exact AI reservation to only one durable transaction", async () => {
  const harness = createHarness({
    bootstrapIds: ["owned-bootstrap", "external-bootstrap"],
    launchGenerations: ["shared-ai-generation"],
    playerHostLaunchGenerations: ["owned-player-generation"],
  });
  const ownedClaim = harness.composition.broker
    .confirm({
      playerId: "owned-player",
      companionId: "owned-companion",
      browserSessionId: "owned-browser",
      expiresAtMs: 5_000,
    })
    .consume("owned-browser");
  const externalClaim = harness.composition.broker
    .confirm({
      playerId: "external-player",
      companionId: "external-companion",
      browserSessionId: "external-browser",
      expiresAtMs: 5_000,
    })
    .consume("external-browser");
  const playerHostReservation = harness.composition.playerHostProcessOwner.reservePlayerHostLaunch();
  const sharedAiReservation = harness.composition.aiClientProcessOwner.reserveAiClientLaunch();
  const ownedRoot = await createRoot();
  const externalRoot = await createRoot();

  const results = await Promise.allSettled([
    harness.composition.reserveOwnedPlayerHostBootstrap(
      ownedRoot,
      ownedClaim,
      playerHostReservation,
      sharedAiReservation,
    ),
    harness.composition.reserveExternalPlayerHostPhaseA(externalRoot, externalClaim, sharedAiReservation),
  ]);

  // THE STATUS LIST IS THE POPULATION: the case made two calls, and which one settles is the property under test.
  assert.deepEqual(
    results.map((result) => result.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(results[0]?.status, "fulfilled");
  assert.equal(results[1]?.status, "rejected");
  if (results[0]?.status !== "fulfilled" || results[1]?.status !== "rejected") {
    assert.fail("owned topology must synchronously bind the shared reservation first");
  }
  assert.match(String(results[1].reason), /stardew_ai_client_reservation_not_available/);
  assert.deepEqual(
    JSON.parse(await readFile(ownerPath(ownedRoot, "owned-bootstrap"), "utf8")),
    expectedOwnedRecord({
      bootstrapId: "owned-bootstrap",
      playerId: "owned-player",
      companionId: "owned-companion",
      playerHostGeneration: "owned-player-generation",
      aiGeneration: "shared-ai-generation",
    }),
  );
  await assert.rejects(readFile(ownerPath(externalRoot, "external-bootstrap"), "utf8"), { code: "ENOENT" });
  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(await createRoot(), externalClaim, sharedAiReservation),
    /stardew_ai_client_reservation_not_available/,
  );

  ownerTestView(results[0].value).consumePlayerHostLaunch(() => undefined);
  ownerTestView(results[0].value).consumeAiClientLaunch(() => undefined);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
});

test("owned launch consumers are independently one-shot and escaped callbacks cannot replay", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let escapedPlayer: import("./stardew-private-bootstrap-composer.js").StardewPlayerHostLaunch | undefined;
  let escapedAi: import("./stardew-private-bootstrap-composer.js").StardewAiClientLaunch | undefined;

  ownerTestView(owner).consumePlayerHostLaunch((launch) => {
    escapedPlayer = launch;
  });
  ownerTestView(owner).consumeAiClientLaunch((launch) => {
    escapedAi = launch;
  });
  assert.throws(
    () => escapedPlayer?.({ executable: EXE, args: ["escaped-player"] }),
    /stardew_player_host_launch_callback_not_active/,
  );
  assert.throws(
    () => escapedAi?.({ executable: EXE, args: ["escaped-ai"] }),
    /stardew_ai_client_launch_callback_not_active/,
  );
  assert.throws(
    () => ownerTestView(owner).consumePlayerHostLaunch(() => undefined),
    /stardew_player_host_launch_not_available/,
  );
  assert.throws(
    () => ownerTestView(owner).consumeAiClientLaunch(() => undefined),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
});

test("owned quarantine synchronously closes both launches, including reentrant callback", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let releasePersistence!: () => void;
  const persistenceGate = new Promise<void>((resolveGate) => {
    releasePersistence = resolveGate;
  });
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await persistenceGate;
          await rm(requestPath(request), { force: true });
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );

  let quarantine!: Promise<void>;
  ownerTestView(owner).consumePlayerHostLaunch((launch) => {
    quarantine = ownerTestView(owner).quarantine();
    assert.equal(ownerTestView(owner).quarantine(), quarantine);
    assert.throws(
      () => launch({ executable: EXE, args: ["reentrant-player"] }),
      /stardew_player_host_launch_callback_not_active/,
    );
    assert.throws(
      () => ownerTestView(owner).consumeAiClientLaunch(() => undefined),
      /stardew_ai_client_launch_not_available/,
    );
  });
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  releasePersistence();
  await quarantine;
  assert.deepEqual(ownerTestView(owner).record, expectedOwnedRecord({ state: "quarantined" }));
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("owned expiry after persistence quarantines record and revokes both roles", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition, { expiresAtMs: 1_500 });
  let ownerWritten = false;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await rm(requestPath(request), { force: true });
          if (!ownerWritten) {
            ownerWritten = true;
            harness.setNow(1_500);
          }
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );

  await assert.rejects(
    harness.composition.reserveOwnedPlayerHostBootstrap(
      root,
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    ),
    /stardew_bootstrap_claim_expired_after_persistence/,
  );
  assert.deepEqual(
    JSON.parse(await readFile(ownerPath(root), "utf8")),
    expectedOwnedRecord({ expiresAtMs: 1_500, state: "quarantined" }),
  );
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
});

test("owned expiry before either callback permanently revokes both roles", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition, { expiresAtMs: 1_500 });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  harness.setNow(1_500);

  assert.throws(() => ownerTestView(owner).consumePlayerHostLaunch(() => undefined), /stardew_bootstrap_owner_expired/);
  assert.throws(
    () => ownerTestView(owner).consumePlayerHostLaunch(() => undefined),
    /stardew_player_host_launch_not_available/,
  );
  // The role-specific expiry closes the consumed Player Host authority; the
  // other exact role remains independently consumable until quarantine or its
  // own expiry check, which then permanently revokes it too.
  assert.throws(() => ownerTestView(owner).consumeAiClientLaunch(() => undefined), /stardew_bootstrap_owner_expired/);
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("owned Player Host bootstrap reservation binding permits only one successful consumer across independent session launcher instances", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolveGate) => {
    releaseFirst = resolveGate;
  });
  const first = consumeOwnedPlayerHostBootstrap(owner, async () => {
    await firstGate;
    return "first";
  });

  assert.throws(
    () => consumeOwnedPlayerHostBootstrap(owner, () => "second"),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  releaseFirst();
  assert.equal(await first, "first");
  assert.throws(
    () => consumeOwnedPlayerHostBootstrap(owner, () => "replay"),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
});

test("failed owned Player Host bootstrap reservation binding restores its exact owner only after settlement for a complete retry", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let rejectFirst!: (error: Error) => void;
  const failed = consumeOwnedPlayerHostBootstrap(
    owner,
    () =>
      new Promise<never>((_resolve, reject) => {
        rejectFirst = reject;
      }),
  );

  assert.throws(
    () => consumeOwnedPlayerHostBootstrap(owner, () => "while-binding"),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  rejectFirst(new Error("transient binding failure"));
  await assert.rejects(failed, /transient binding failure/);
  assert.equal(
    consumeOwnedPlayerHostBootstrap(owner, () => "retry"),
    "retry",
  );
});

test("independently-created private Stage-B fixtures permit one owner binding, reject reentry, and retry only after failure settles", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let releasePre!: () => void;
  const preGate = new Promise<void>((resolveGate) => {
    releasePre = resolveGate;
  });
  const firstPlanner = createStageBTestHarness({
    recheck: async (phase) => {
      if (phase === "pre") await preGate;
    },
    verifyPackage: async () => undefined,
  });
  const secondPlanner = createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  });

  const first = firstPlanner.bindOwnedPlayerHostBootstrap(owner);
  await assert.rejects(secondPlanner.bindOwnedPlayerHostBootstrap(owner), /stardew_private_stage_b_failed/);
  releasePre();
  await first;
  await assert.rejects(secondPlanner.bindOwnedPlayerHostBootstrap(owner), /stardew_private_stage_b_failed/);

  const retryHarness = createHarness();
  const retryTriple = mintOwnedTriple(retryHarness.composition, { browserSessionId: "browser-retry" });
  const retryOwner = await retryHarness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    retryTriple.claim,
    retryTriple.playerHostReservation,
    retryTriple.aiClientReservation,
  );
  let rejectPre!: (error: Error) => void;
  const failedPlanner = createStageBTestHarness({
    recheck: async () =>
      new Promise<void>((_resolve, reject) => {
        rejectPre = reject;
      }),
    verifyPackage: async () => undefined,
  });
  const failed = failedPlanner.bindOwnedPlayerHostBootstrap(retryOwner);
  await assert.rejects(secondPlanner.bindOwnedPlayerHostBootstrap(retryOwner), /stardew_private_stage_b_failed/);
  rejectPre(new Error("transient precheck failure"));
  await assert.rejects(failed, /stardew_private_stage_b_failed/);
  await secondPlanner.bindOwnedPlayerHostBootstrap(retryOwner);

  const postHarness = createHarness();
  const postTriple = mintOwnedTriple(postHarness.composition, { browserSessionId: "browser-post" });
  const postOwner = await postHarness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    postTriple.claim,
    postTriple.playerHostReservation,
    postTriple.aiClientReservation,
  );
  const rejectedPostPlanner = createStageBTestHarness({
    recheck: async (phase) => {
      if (phase === "post") throw new Error("post rejected");
    },
    verifyPackage: async () => undefined,
  });
  await assert.rejects(rejectedPostPlanner.bindOwnedPlayerHostBootstrap(postOwner), /stardew_private_stage_b_failed/);
});

test("owned Player Host launch fresh-checks exact expiry inside its active callback", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition, { expiresAtMs: 1_500 });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  ownerTestView(owner).consumePlayerHostLaunch((launch) => {
    harness.setNow(1_500);
    assert.throws(() => launch({ executable: EXE, args: ["expired-player"] }), /stardew_bootstrap_owner_expired/);
  });

  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.throws(
    () => ownerTestView(owner).consumePlayerHostLaunch(() => undefined),
    /stardew_player_host_launch_not_available/,
  );
});

test("owned AI launch fresh-checks exact expiry inside its active callback", async () => {
  const harness = createHarness();
  const triple = mintOwnedTriple(harness.composition, { expiresAtMs: 1_500 });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  ownerTestView(owner).consumeAiClientLaunch((launch) => {
    harness.setNow(1_500);
    assert.throws(() => launch({ executable: EXE, args: ["expired-ai"] }), /stardew_bootstrap_owner_expired/);
  });

  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.throws(
    () => ownerTestView(owner).consumeAiClientLaunch(() => undefined),
    /stardew_ai_client_launch_not_available/,
  );
});

test("owned quarantine persistence failure keeps the error primary and revokes both launches", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await writeFile(ownerPath(root), "{corrupt", "utf8");

  const first = ownerTestView(owner).quarantine();
  const second = ownerTestView(owner).quarantine();
  assert.equal(first, second);
  await assert.rejects(first, /invalid_strict_json_file|Unexpected token|JSON/);
  await assert.rejects(second, /invalid_strict_json_file|Unexpected token|JSON/);
  assert.throws(
    () =>
      ownerTestView(owner).consumePlayerHostLaunch((launch) =>
        launch({ executable: EXE, args: ["after-failure-player"] }),
      ),
    /stardew_player_host_launch_not_available/,
  );
  assert.throws(
    () =>
      ownerTestView(owner).consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["after-failure-ai"] })),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("owned Player Host bootstrap reservation rejects a reparse-like transaction boundary without touching target", async (t) => {
  const harness = createHarness();
  const root = await createRoot();
  const outside = await createRoot("gamebuddy-owned-bootstrap-outside-");
  await mkdir(join(root, "stardew-private-bootstrap"), { recursive: true });
  const link = join(root, "stardew-private-bootstrap", "bootstrap-1");
  try {
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (isNodeError(error) && (error.code === "EPERM" || error.code === "EACCES")) {
      t.skip("symlink/junction creation is unavailable");
      return;
    }
    throw error;
  }
  const triple = mintOwnedTriple(harness.composition);

  await assert.rejects(
    harness.composition.reserveOwnedPlayerHostBootstrap(
      root,
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    ),
    /unsafe_path_boundary/,
  );
  assert.deepEqual(await readDirectory(outside), []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("owned Player Host bootstrap reservation fails closed on occupied owner path without replacing bytes", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition);
  await mkdir(dirname(ownerPath(root)), { recursive: true });
  await writeFile(ownerPath(root), "foreign-owned-record", "utf8");

  await assert.rejects(
    harness.composition.reserveOwnedPlayerHostBootstrap(
      root,
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    ),
    /stardew_bootstrap_owner_occupied/,
  );
  assert.equal(await readFile(ownerPath(root), "utf8"), "foreign-owned-record");
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("structural empty lookalikes and cross-composition identities are rejected", async () => {
  const left = createHarness({ bootstrapIds: ["left-bootstrap"], launchGenerations: ["left-generation"] });
  const right = createHarness({ bootstrapIds: ["right-bootstrap"], launchGenerations: ["right-generation"] });
  const root = await createRoot();
  const leftPair = mintPair(left.composition);
  const rightPair = mintPair(right.composition);

  await assert.rejects(
    left.composition.reserveExternalPlayerHostPhaseA(
      root,
      Object.freeze({}) as StardewPlayerHostBootstrapClaim,
      leftPair.reservation,
    ),
    /stardew_bootstrap_claim_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveExternalPlayerHostPhaseA(
      root,
      leftPair.claim,
      Object.freeze({}) as StardewAiClientLaunchReservation,
    ),
    /stardew_ai_client_reservation_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveExternalPlayerHostPhaseA(root, rightPair.claim, leftPair.reservation),
    /stardew_bootstrap_claim_not_registered/,
  );
  await assert.rejects(
    left.composition.reserveExternalPlayerHostPhaseA(root, leftPair.claim, rightPair.reservation),
    /stardew_ai_client_reservation_not_registered/,
  );
});

test("consumed claim cannot replay even when paired with a fresh reservation", async () => {
  const harness = createHarness();
  const pair = mintPair(harness.composition);
  const owner = await harness.composition.reserveExternalPlayerHostPhaseA(
    await createRoot(),
    pair.claim,
    pair.reservation,
  );
  owner.consumeAiClientLaunch(() => undefined);
  const freshReservation = harness.composition.aiClientProcessOwner.reserveAiClientLaunch();

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(await createRoot(), pair.claim, freshReservation),
    /stardew_bootstrap_claim_not_available/,
  );
});

test("consumed reservation cannot replay even when paired with a fresh claim", async () => {
  const harness = createHarness();
  const pair = mintPair(harness.composition);
  const owner = await harness.composition.reserveExternalPlayerHostPhaseA(
    await createRoot(),
    pair.claim,
    pair.reservation,
  );
  owner.consumeAiClientLaunch(() => undefined);
  const freshClaim = harness.composition.broker
    .confirm({
      playerId: "player-2",
      companionId: "companion-2",
      browserSessionId: "browser-2",
      expiresAtMs: 5_000,
    })
    .consume("browser-2");

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(await createRoot(), freshClaim, pair.reservation),
    /stardew_ai_client_reservation_not_available/,
  );
});

test("concurrent reserve of the exact pair has one durable winner", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const otherRoot = await createRoot();
  const pair = mintPair(harness.composition);

  const results = await Promise.allSettled([
    harness.composition.reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation),
    harness.composition.reserveExternalPlayerHostPhaseA(otherRoot, pair.claim, pair.reservation),
  ]);
  // THE STATUS LIST IS THE POPULATION: two calls, one of each outcome, and the rejected one is matched by reason below.
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  assert.match(String(rejected?.reason), /stardew_bootstrap_claim_not_available/);
});

test("owner is returned only after durable owner.json reread and malformed persisted bytes fail closed", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const path = ownerPath(root);
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolveGate) => {
    releaseRead = resolveGate;
  });
  let rereadObserved = false;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await rm(requestPath(request), { force: true });
          await writeFile(path, "{not-json", "utf8");
          rereadObserved = true;
          await readGate;
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );
  const pair = mintPair(harness.composition);
  let settled = false;
  const pending = harness.composition
    .reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation)
    .finally(() => {
      settled = true;
    });

  await waitFor(() => rereadObserved);
  assert.equal(settled, false, "join must not resolve before the durable reread");
  releaseRead();
  await assert.rejects(pending, /invalid_strict_json_file|Unexpected token|JSON/);
});

test("durable write failure permanently consumes the pair and revokes manager reservation", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const pair = mintPair(harness.composition);
  let sabotaged = false;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock" && !sabotaged) {
          sabotaged = true;
          const transactionDirectory = dirname(requestPath(request));
          const movedDirectory = `${transactionDirectory}-moved`;
          await rename(transactionDirectory, movedDirectory);
          await writeFile(transactionDirectory, "blocks-safe-directory-recreation", "utf8");
          return "missing";
        }
        return "indeterminate";
      }),
    ),
  );

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation),
    /durable_path_lock_release_failed|ENOTDIR|unsafe_path_boundary/,
  );
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(await createRoot(), pair.claim, pair.reservation),
    /stardew_bootstrap_claim_not_available/,
  );
  const replacement = harness.composition.aiClientProcessOwner.reserveAiClientLaunch();
  assert.deepEqual(Reflect.ownKeys(replacement), []);
});

test("expiry after durable owner persistence quarantines, never spawns, and permanently revokes", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const pair = mintPair(harness.composition, { expiresAtMs: 1_500 });
  let ownerWritten = false;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await rm(requestPath(request), { force: true });
          if (!ownerWritten) {
            ownerWritten = true;
            harness.setNow(1_500);
          }
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation),
    /stardew_bootstrap_claim_expired_after_persistence/,
  );
  assert.deepEqual(
    JSON.parse(await readFile(ownerPath(root), "utf8")),
    expectedRecord({
      expiresAtMs: 1_500,
      state: "quarantined",
    }),
  );
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("consume launch callback is one-shot and escaped launch authority cannot replay", async () => {
  const harness = createHarness();
  const owner = await reserveFresh(harness, await createRoot());
  let escaped: ((input: { executable: string; args: readonly string[] }) => unknown) | undefined;

  const callbackResult = owner.consumeAiClientLaunch((launch) => {
    escaped = launch;
    return "callback-result";
  });
  assert.equal(callbackResult, "callback-result");
  assert.deepEqual(harness.spawnCalls, []);
  assert.throws(
    () => escaped?.({ executable: EXE, args: ["escaped"] }),
    /stardew_ai_client_launch_callback_not_active/,
  );
  assert.throws(
    () => owner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["replay"] })),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("launch callback permits exactly one invocation even before callback returns", async () => {
  const harness = createHarness();
  const owner = await reserveFresh(harness, await createRoot());

  owner.consumeAiClientLaunch((launch) => {
    const first = launch({ executable: EXE, args: ["first"] });
    assert.deepEqual(first, { status: { kind: "awaiting_ai_client_attestation" } });
    assert.throws(() => launch({ executable: EXE, args: ["second"] }), /stardew_ai_client_launch_callback_not_active/);
  });
  assert.equal(harness.spawnCalls.length, 1);
});

test("direct Stardew child launches use the exact six-key environment and exclude poisoned ambient values", async () => {
  const poisonName = "GAMEBUDDY_STARDEW_POISON_ENV";
  const previousPoison = process.env[poisonName];
  process.env[poisonName] = "must-not-cross-process-owner-boundary";
  const captured: CapturedLaunch[] = [];
  try {
    const harness = createHarness({
      spawn: (executable, args, options) => {
        captured.push(
          Object.freeze({
            executable,
            args: [...args],
            cwd: options.cwd,
            environment: Object.freeze({ ...options.env }),
          }),
        );
        return Object.freeze({ pid: 4321, kill: () => true });
      },
      playerHostSpawn: (executable, args, options) => {
        captured.push(
          Object.freeze({
            executable,
            args: [...args],
            cwd: options.cwd,
            environment: Object.freeze({ ...options.env }),
          }),
        );
        return Object.freeze({ pid: 5432, kill: () => true });
      },
    });
    const root = await createRoot();
    const triple = mintOwnedTriple(harness.composition);
    const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
      root,
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    );
    ownerTestView(owner).consumePlayerHostLaunch((launch) =>
      launch({
        executable: EXE,
        args: ["exact-player-environment"],
        cwd: "C:\\GameBuddy\\player-host",
      }),
    );
    ownerTestView(owner).consumeAiClientLaunch((launch) =>
      launch({
        executable: EXE,
        args: ["exact-ai-environment"],
        cwd: "C:\\GameBuddy\\ai-client",
      }),
    );

    const expectedBase = {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
    };
    assert.deepEqual(captured, [
      {
        executable: EXE,
        args: ["exact-player-environment"],
        cwd: "C:\\GameBuddy\\player-host",
        environment: { ...expectedBase, GAMEBUDDY_STARDEW_LAUNCH_GENERATION: "player-generation-1" },
      },
      {
        executable: EXE,
        args: ["exact-ai-environment"],
        cwd: "C:\\GameBuddy\\ai-client",
        environment: { ...expectedBase, GAMEBUDDY_STARDEW_LAUNCH_GENERATION: "generation-1" },
      },
    ]);
  } finally {
    if (previousPoison === undefined) delete process.env[poisonName];
    else process.env[poisonName] = previousPoison;
  }
});

test("owner absolute expiry before callback revokes without spawn", async () => {
  const harness = createHarness();
  const owner = await reserveFresh(harness, await createRoot(), { expiresAtMs: 1_500 });
  harness.setNow(1_500);

  assert.throws(
    () => owner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["late"] })),
    /stardew_bootstrap_owner_expired/,
  );
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.throws(() => owner.consumeAiClientLaunch(() => undefined), /stardew_ai_client_launch_not_available/);
});

test("external AI launch fresh-checks exact expiry inside its active callback", async () => {
  const harness = createHarness();
  const owner = await reserveFresh(harness, await createRoot(), { expiresAtMs: 1_500 });

  owner.consumeAiClientLaunch((launch) => {
    harness.setNow(1_500);
    assert.throws(() => launch({ executable: EXE, args: ["expired-external-ai"] }), /stardew_bootstrap_owner_expired/);
  });

  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.throws(() => owner.consumeAiClientLaunch(() => undefined), /stardew_ai_client_launch_not_available/);
});

test("quarantine inside an active consume callback synchronously rejects launch without spawning", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const owner = await reserveFresh(harness, root);
  let releasePersistence!: () => void;
  const persistenceGate = new Promise<void>((resolveGate) => {
    releasePersistence = resolveGate;
  });
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          await persistenceGate;
          await rm(requestPath(request), { force: true });
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );

  let pendingQuarantine!: Promise<void>;
  owner.consumeAiClientLaunch((launch) => {
    pendingQuarantine = owner.quarantine();
    assert.equal(owner.quarantine(), pendingQuarantine);
    assert.throws(
      () => launch({ executable: EXE, args: ["quarantined-in-callback"] }),
      /stardew_ai_client_launch_callback_not_active/,
    );
  });

  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(
    harness.composition.aiClientProcessOwner.readStatus(),
    { kind: "ai_client_launch_pending" },
    "registration must remain reserved until quarantine persistence settles",
  );
  releasePersistence();
  await pendingQuarantine;
  assert.deepEqual(JSON.parse(await readFile(ownerPath(root), "utf8")), expectedRecord({ state: "quarantined" }));
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.throws(() => owner.consumeAiClientLaunch(() => undefined), /stardew_ai_client_launch_not_available/);
});

test("quarantine synchronously closes launch authority before its first await and repeated calls share one promise", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const owner = await reserveFresh(harness, root);
  let releasePersistence!: () => void;
  const persistenceGate = new Promise<void>((resolveGate) => {
    releasePersistence = resolveGate;
  });
  let quarantineWriteRelease = 0;
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "release_owned_lock") {
          quarantineWriteRelease += 1;
          if (quarantineWriteRelease === 1) await persistenceGate;
          await rm(requestPath(request), { force: true });
          return "released";
        }
        return "indeterminate";
      }),
    ),
  );

  const first = owner.quarantine();
  const second = owner.quarantine();
  assert.equal(first, second);
  assert.throws(
    () => owner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["raced"] })),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.spawnCalls, []);
  releasePersistence();
  await first;
  await owner.quarantine();
  assert.deepEqual(JSON.parse(await readFile(ownerPath(root), "utf8")), expectedRecord({ state: "quarantined" }));
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("quarantine persistence failure preserves primary error and permanently closes/revokes", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const owner = await reserveFresh(harness, root);
  await writeFile(ownerPath(root), "{corrupt", "utf8");

  const first = owner.quarantine();
  const second = owner.quarantine();
  assert.equal(first, second);
  await assert.rejects(first, /invalid_strict_json_file|Unexpected token|JSON/);
  await assert.rejects(second, /invalid_strict_json_file|Unexpected token|JSON/);
  assert.throws(
    () => owner.consumeAiClientLaunch((launch) => launch({ executable: EXE, args: ["after-failure"] })),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test(
  "occupied owner directory and occupied lock both fail closed without replacing bytes",
  { timeout: 15_000 },
  async () => {
    const occupiedHarness = createHarness();
    const occupiedRoot = await createRoot();
    const occupiedPair = mintPair(occupiedHarness.composition);
    await mkdir(dirname(ownerPath(occupiedRoot)), { recursive: true });
    await writeFile(ownerPath(occupiedRoot), "foreign-owner", "utf8");
    await assert.rejects(
      occupiedHarness.composition.reserveExternalPlayerHostPhaseA(
        occupiedRoot,
        occupiedPair.claim,
        occupiedPair.reservation,
      ),
      /stardew_bootstrap_owner_occupied/,
    );
    assert.equal(await readFile(ownerPath(occupiedRoot), "utf8"), "foreign-owner");

    const lockHarness = createHarness({ bootstrapIds: ["locked-bootstrap"] });
    const lockRoot = await createRoot();
    const lockPair = mintPair(lockHarness.composition);
    const lockedPath = ownerPath(lockRoot, "locked-bootstrap");
    await mkdir(dirname(lockedPath), { recursive: true });
    await writeFile(pathLockPath(lockedPath), "stale-malformed-lock", "utf8");
    const stale = new Date(Date.now() - 6 * 60_000);
    const { utimes } = await import("node:fs/promises");
    await utimes(pathLockPath(lockedPath), stale, stale);
    bindWindowsStaleLockReclaimer(
      createTestWindowsStaleLockReclaimer(() =>
        helperChild(async (request) => {
          if (request.operation === "reclaim_stale_lock") return "indeterminate";
          return "indeterminate";
        }),
      ),
    );
    await assert.rejects(
      lockHarness.composition.reserveExternalPlayerHostPhaseA(lockRoot, lockPair.claim, lockPair.reservation),
      /durable_path_lock_timeout/,
    );
    assert.equal(await readFile(pathLockPath(lockedPath), "utf8"), "stale-malformed-lock");
  },
);

test("expiry while waiting under an occupied lock fails closed before owner write", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const path = ownerPath(root);
  const pair = mintPair(harness.composition, { expiresAtMs: 1_500 });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(pathLockPath(path), "stale-malformed-lock", "utf8");
  const stale = new Date(Date.now() - 6 * 60_000);
  const { utimes } = await import("node:fs/promises");
  await utimes(pathLockPath(path), stale, stale);
  bindWindowsStaleLockReclaimer(
    createTestWindowsStaleLockReclaimer(() =>
      helperChild(async (request) => {
        if (request.operation === "reclaim_stale_lock") {
          harness.setNow(1_500);
          await rm(requestPath(request), { force: true });
          return "reclaimed";
        }
        await rm(requestPath(request), { force: true });
        return "released";
      }),
    ),
  );

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation),
    /stardew_bootstrap_claim_expired/,
  );
  await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" });
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("Player Host profile staging staging creates only the Player Host bootstrap without consuming either launch", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const stageB = createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  });

  await stageB.bindOwnedPlayerHostBootstrap(owner);
  // Test support can observe only presence: the retained material stays in the
  // private owner WeakMap and is not a config-recovery or public API surface.
  assert.equal(ownerTestView(owner).hasPrivateMaterial(), true);
  const transaction = ownerTestView(owner).transactionDirectory;
  const hostModDirectory = join(transaction, "player-host", "Mods", "GameBuddy");
  const host = JSON.parse(await readFile(join(hostModDirectory, "config.json"), "utf8"));
  assert.deepEqual(host, {
    HostFarmhandProvisioning: {
      Enable: true,
      SessionDirectory: join(transaction, "session"),
      SessionToken: "session-secret-012345",
      IntegrationVersion: "0.1.0",
      ManifestLifetimeSeconds: 120,
      AuthorizedCompanionIds: ["companion-1"],
    },
    // Creation is requested, never named: the staged form carries no save/slot
    // identity, only the one-shot creation request whose observed physical slot
    // basename stays the single world-identity authority.
    WorldCreation: {
      Enable: true,
      FarmName: "GameBuddy Farm",
      PlayerName: "GameBuddy",
      FavoriteThing: "Companion",
      CreateOnce: true,
    },
  });
  assert.deepEqual((await readdir(transaction)).sort(), [OWNER_FILE, "player-host"]);
  assert.deepEqual(await readdir(join(transaction, "player-host")), ["Mods"]);
  assert.deepEqual(await readdir(join(transaction, "player-host", "Mods")), ["GameBuddy"]);
  assert.deepEqual((await readdir(hostModDirectory)).sort(), ["config.json", ...entries].sort());
  for (const entry of entries) {
    assert.equal(await readFile(join(hostModDirectory, entry), "utf8"), `fixed-${entry}`);
  }
  const serializedConfig = JSON.stringify(host);
  for (const forbidden of [
    "BridgeToken",
    "PipeName",
    "FarmhandProvisioner",
    "ManifestPath",
    "EnableLocalBridge",
    "SaveId",
    "WorldId",
    "PlayerId",
    "FarmhandId",
    "endpoint",
    "Endpoint",
    "launchGeneration",
  ])
    assert.equal(serializedConfig.includes(forbidden), false);
  assert.equal("CompanionId" in host.HostFarmhandProvisioning, false);
  assert.deepEqual(ownerTestView(owner).record.managedPaths, [
    OWNER_FILE,
    "player-host",
    "player-host/Mods",
    "player-host/Mods/GameBuddy",
    "player-host/Mods/GameBuddy/config.json",
    "player-host/Mods/GameBuddy/GameBuddy.Stardew.Core.dll",
    "player-host/Mods/GameBuddy/GameBuddy.Stardew.deps.json",
    "player-host/Mods/GameBuddy/GameBuddy.Stardew.dll",
    "player-host/Mods/GameBuddy/manifest.json",
  ]);
  assert.deepEqual(ownerTestView(owner).record.playerHost, {
    kind: "launch_reserved",
    launchGeneration: "player-generation-1",
  });
  assert.deepEqual(ownerTestView(owner).record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: "generation-1",
  });
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "player_host_launch_pending" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
});

test("the chosen companion language also reaches the Player Host config the world entry waits on", async () => {
  // The AI-client document above is where the companion's text is presented from. This one is the
  // world's: the Mod holds its formal native world entry until the live game locale is this language,
  // because Stardew applies startup_preferences.languageCode asynchronously from the title-menu
  // update. Measured 2026-11-16: without the key the Player Host entered its world one second after
  // the main menu and stayed English for the whole session, around a zh-CN product (`locale set to .`
  // in the launched game's own SMAPI log).
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-locale");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition);
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const stageB = createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  });
  // The player's own choice, at the one path the Host reads it from, before the world's profile is staged.
  await new PlayerPreferenceStore(playerPreferencePath(root)).update(0, { action: "setLocale", locale: "en-US" });

  await stageB.bindOwnedPlayerHostBootstrap(owner);

  const transaction = ownerTestView(owner).transactionDirectory;
  const host = JSON.parse(
    await readFile(join(transaction, "player-host", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(host.PresentationLocale, "en-US");
  // The rest of the staged form is unchanged: the projection adds a key, it does not move one.
  assert.deepEqual(host.WorldCreation, {
    Enable: true,
    FarmName: "GameBuddy Farm",
    PlayerName: "GameBuddy",
    FavoriteThing: "Companion",
    CreateOnce: true,
  });
});

test("partial Player Host package write rolls back without AI artifacts or launch consumption", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-rollback");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) {
    await writeFile(join(packageRoot, entry), entry === "GameBuddy.Stardew.dll" ? "" : `fixed-${entry}`, "utf8");
  }
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-rollback-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-rollback" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  const stageB = createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  });

  await assert.rejects(stageB.bindOwnedPlayerHostBootstrap(owner), /stardew_private_stage_b_failed/);
  assert.equal(ownerTestView(owner).hasPrivateMaterial(), false);
  const transaction = ownerTestView(owner).transactionDirectory;
  const transactionEntries = await readdir(transaction);
  assert.equal(transactionEntries.includes("ai-client"), false);
  assert.equal(transactionEntries.includes("session"), false);
  for (const stagedFile of ["config.json", "GameBuddy.Stardew.Core.dll", "GameBuddy.Stardew.deps.json"]) {
    await assert.rejects(readFile(join(transaction, "player-host", "Mods", "GameBuddy", stagedFile), "utf8"), {
      code: "ENOENT",
    });
  }
  assert.deepEqual(ownerTestView(owner).record.playerHost, {
    kind: "launch_reserved",
    launchGeneration: "player-generation-1",
  });
  assert.deepEqual(ownerTestView(owner).record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: "generation-1",
  });
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("second package reread holds the owner lock through rollback before quarantine", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-reread-failure");
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  const stagedFiles = ["config.json", ...entries];
  await mkdir(packageRoot);
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  let packageReads = 0;
  let transaction = "";
  let releaseSecondReread!: () => void;
  const secondRereadGate = new Promise<void>((resolveGate) => {
    releaseSecondReread = resolveGate;
  });
  let signalSecondReread!: () => void;
  const secondRereadObserved = new Promise<void>((resolveObserved) => {
    signalSecondReread = resolveObserved;
  });
  const harness = createHarness({
    staging: {
      readPackage: async () => {
        packageReads += 1;
        if (packageReads === 2) {
          const hostModDirectory = join(transaction, "player-host", "Mods", "GameBuddy");
          for (const stagedFile of stagedFiles) {
            assert.equal((await readFile(join(hostModDirectory, stagedFile))).length > 0, true);
          }
          await writeFile(join(hostModDirectory, "unmanaged.marker"), "preserve", "utf8");
          signalSecondReread();
          await secondRereadGate;
          throw new Error("package_reread_failed");
        }
        return { root: packageRoot, entries };
      },
      createSecret: () => "session-secret-reread-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-reread-failure" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  transaction = ownerTestView(owner).transactionDirectory;
  const stageB = createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  });

  const staging = stageB.bindOwnedPlayerHostBootstrap(owner);
  await secondRereadObserved;
  let competingLockEntered = false;
  const competingLock = withPathLock(
    ownerPath(root),
    async () => {
      competingLockEntered = true;
    },
    { containmentRoot: root },
  );
  await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
  assert.equal(competingLockEntered, false);
  releaseSecondReread();
  await assert.rejects(staging, /stardew_private_stage_b_failed/);
  await competingLock;
  assert.equal(competingLockEntered, true);
  assert.equal(packageReads, 2);
  const hostModDirectory = join(transaction, "player-host", "Mods", "GameBuddy");
  for (const stagedFile of stagedFiles) {
    await assert.rejects(readFile(join(hostModDirectory, stagedFile)), { code: "ENOENT" });
  }
  assert.equal(await readFile(join(hostModDirectory, "unmanaged.marker"), "utf8"), "preserve");
  const transactionEntries = await readdir(transaction);
  assert.equal(transactionEntries.includes("ai-client"), false);
  assert.equal(transactionEntries.includes("session"), false);
  assert.deepEqual(ownerTestView(owner).record.playerHost, {
    kind: "launch_reserved",
    launchGeneration: "player-generation-1",
  });
  assert.deepEqual(ownerTestView(owner).record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: "generation-1",
  });
  const durable = JSON.parse(await readFile(ownerPath(root), "utf8"));
  assert.equal(durable.state, "quarantined");
  assert.equal(durable.cleanupDisposition, "retry_required");
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("final post recheck after actual Player Host profile staging write quarantines durable owner and terminalizes binding", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-final-post");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-final-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-final-post" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let postChecks = 0;
  const stageB = createStageBTestHarness({
    recheck: async (phase) => {
      if (phase === "post" && ++postChecks === 2) throw new Error("final_post_recheck_failed");
    },
    verifyPackage: async () => undefined,
  });

  await assert.rejects(
    stageB.bindOwnedPlayerHostBootstrap(owner),
    (error: unknown) =>
      error instanceof Error && error.message === "stardew_private_stage_b_failed" && !("cause" in error),
  );
  const transaction = ownerTestView(owner).transactionDirectory;
  const config = await readFile(join(transaction, "player-host", "Mods", "GameBuddy", "config.json"), "utf8");
  assert.equal(config !== "", true);
  assert.deepEqual((await readdir(transaction)).sort(), [OWNER_FILE, "player-host"]);
  for (const forbidden of ["BridgeToken", "PipeName", "FarmhandProvisioner", "ManifestPath"]) {
    assert.equal(config.includes(forbidden), false);
  }
  const durable = JSON.parse(await readFile(ownerPath(root), "utf8"));
  assert.deepEqual(durable.playerHost, {
    kind: "launch_reserved",
    launchGeneration: "player-generation-1",
  });
  assert.deepEqual(durable.aiClient, {
    kind: "launch_reserved",
    launchGeneration: "generation-1",
  });
  assert.equal(durable.state, "quarantined");
  assert.equal(durable.cleanupDisposition, "retry_required");
  assert.throws(
    () => consumeOwnedPlayerHostBootstrap(owner, () => undefined),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.throws(
    () => ownerTestView(owner).consumePlayerHostLaunch(() => undefined),
    /stardew_player_host_launch_not_available/,
  );
  assert.throws(
    () => ownerTestView(owner).consumeAiClientLaunch(() => undefined),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("final post failure terminalizes owner after quarantine persistence failure without spawn", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-final-post-corrupt" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  let postChecks = 0;
  const stageB = createStageBTestHarness({
    recheck: async (phase) => {
      if (phase === "post" && ++postChecks === 2) {
        await writeFile(ownerPath(root), "{corrupt", "utf8");
        throw new Error("final_post_recheck_failed");
      }
    },
    verifyPackage: async () => undefined,
  });

  await assert.rejects(stageB.bindOwnedPlayerHostBootstrap(owner), /stardew_private_stage_b_failed/);
  const transaction = ownerTestView(owner).transactionDirectory;
  const config = await readFile(join(transaction, "player-host", "Mods", "GameBuddy", "config.json"), "utf8");
  assert.deepEqual((await readdir(transaction)).sort(), [OWNER_FILE, "player-host"]);
  for (const forbidden of ["BridgeToken", "PipeName", "FarmhandProvisioner", "ManifestPath"]) {
    assert.equal(config.includes(forbidden), false);
  }
  assert.deepEqual(ownerTestView(owner).record.playerHost, {
    kind: "launch_reserved",
    launchGeneration: "player-generation-1",
  });
  assert.deepEqual(ownerTestView(owner).record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: "generation-1",
  });
  assert.throws(
    () => consumeOwnedPlayerHostBootstrap(owner, () => undefined),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.throws(
    () => ownerTestView(owner).consumePlayerHostLaunch(() => undefined),
    /stardew_player_host_launch_not_available/,
  );
  assert.throws(
    () => ownerTestView(owner).consumeAiClientLaunch(() => undefined),
    /stardew_ai_client_launch_not_available/,
  );
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("Player Host profile staging staging occupied and expiry failures quarantine the owner without launch", async () => {
  for (const mode of ["occupied", "expired"] as const) {
    const root = await createRoot();
    const harness = createHarness({
      staging: {
        readPackage: async () => {
          const packageRoot = join(root, `package-${mode}`);
          const entries = [
            "GameBuddy.Stardew.Core.dll",
            "GameBuddy.Stardew.deps.json",
            "GameBuddy.Stardew.dll",
            "manifest.json",
          ];
          await mkdir(packageRoot, { recursive: true });
          for (const entry of entries) await writeFile(join(packageRoot, entry), entry);
          return { root: packageRoot, entries };
        },
        createSecret: () => "session-secret-012345",
        nowMs: () => (mode === "expired" ? 5_000 : 1_000),
      },
    });
    const triple = mintOwnedTriple(harness.composition, { browserSessionId: `browser-${mode}` });
    const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
      root,
      triple.claim,
      triple.playerHostReservation,
      triple.aiClientReservation,
    );
    if (mode === "occupied") await mkdir(join(ownerTestView(owner).transactionDirectory, "foreign"));
    if (mode === "expired") harness.setNow(5_000);
    const stageB = createStageBTestHarness({
      recheck: async () => undefined,
      verifyPackage: async () => undefined,
    });
    await assert.rejects(stageB.bindOwnedPlayerHostBootstrap(owner));
    assert.equal(ownerTestView(owner).record.state, "quarantined");
    const transactionEntries = await readdir(ownerTestView(owner).transactionDirectory);
    assert.equal(transactionEntries.includes("ai-client"), false);
    assert.equal(transactionEntries.includes("session"), false);
    assert.deepEqual(ownerTestView(owner).record.playerHost, {
      kind: "launch_reserved",
      launchGeneration: "player-generation-1",
    });
    assert.deepEqual(ownerTestView(owner).record.aiClient, {
      kind: "launch_reserved",
      launchGeneration: "generation-1",
    });
    assert.deepEqual(harness.playerHostSpawnCalls, []);
    assert.deepEqual(harness.spawnCalls, []);
    assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
    assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  }
});

test("owned attachment factory constructs a signed compatibility reader without mutation", async () => {
  const fixture = await createAttachmentFactoryFixture();
  const transactionDirectory = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const sessionDirectory = join(transactionDirectory, "session");
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, "stardew-session.json"),
    JSON.stringify(signedAttachmentSession("session-secret-stagec-012345")),
  );
  const recordBefore = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record;
  const attachmentFlow = fixture.testCore.createOwnedPlayerHostAttachmentFlow(fixture.owner);
  assert.equal(attachmentFlow instanceof StardewAttachmentFlow, true);
  const compatibility = await attachmentFlow.readCompatibilityOutcome();
  assert.equal(compatibility.status, "compatible_unverified");
  assert.equal(compatibility.attachmentAllowed, true);
  assert.deepEqual(fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record, recordBefore);
  assert.deepEqual(fixture.harness.playerHostSpawnCalls, []);
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.equal(fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).hasPrivateMaterial(), true);
});
test("owned attachment factory rejects forged and cross-composition owners", async () => {
  const left = await createAttachmentFactoryFixture();
  const right = await createAttachmentFactoryFixture();
  assert.throws(
    () => left.testCore.createOwnedPlayerHostAttachmentFlow(Object.freeze({}) as StardewOwnedPlayerHostBootstrap),
    /stardew_private_launch_admission_failed/,
  );
  assert.throws(
    () => right.testCore.createOwnedPlayerHostAttachmentFlow(left.owner),
    /stardew_private_launch_admission_failed/,
  );
  assert.deepEqual(left.harness.playerHostSpawnCalls, []);
  assert.deepEqual(right.harness.playerHostSpawnCalls, []);
});

test("owned attachment factory rejects owners without private material or after expiry", async () => {
  const missing = await createAttachmentFactoryFixture();
  assert.throws(
    () => missing.testCore.createOwnedPlayerHostAttachmentFlow(Object.freeze({}) as StardewOwnedPlayerHostBootstrap),
    /stardew_private_launch_admission_failed/,
  );
  const expired = await createAttachmentFactoryFixture();
  expired.harness.setNow(5_000);
  assert.throws(
    () => expired.testCore.createOwnedPlayerHostAttachmentFlow(expired.owner),
    /stardew_private_launch_admission_failed/,
  );
});

test("owned attachment factory rejects quarantined owners", async () => {
  const fixture = await createAttachmentFactoryFixture();
  await fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).quarantine();
  assert.throws(
    () => fixture.testCore.createOwnedPlayerHostAttachmentFlow(fixture.owner),
    /stardew_private_launch_admission_failed/,
  );
});

test("staged Player Host profile staging owner is consumed exactly once with no launch or durable mutation", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-consume");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-consume-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-consume" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );

  // Timing: before the binder completes, the owner is not yet consumable.
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_owner_not_bound/,
  );

  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);

  const recordBefore = ownerTestView(owner).record;
  assert.doesNotThrow(() => consumeStagedOwnedPlayerHostProfileForTesting(owner));

  // One-shot: the same staged authority cannot be consumed again.
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );
  assert.deepEqual(ownerTestView(owner).record, recordBefore);
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "player_host_launch_pending" });
  assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
});

test("staged Player Host profile staging consume is composition-bound: foreign consume rejects before side effects, own consumes once, replay drains", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-composition-bound");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const left = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-composition-bound-012345",
      nowMs: () => 1_000,
    },
  });
  const right = createHarness();
  const triple = mintOwnedTriple(left.composition, { browserSessionId: "browser-composition-bound" });
  const owner = await left.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);

  // Composition B's test-only bound consume is rejected by the composition
  // bind before the owner's staged marker, record, or any spawn side effect.
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner, right.composition),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.equal(ownerTestView(owner).record.state, "reserved");
  assert.deepEqual(right.playerHostSpawnCalls, []);
  assert.deepEqual(right.spawnCalls, []);

  // The rejected foreign consume left the staged marker intact: composition A
  // then consumes the staged profile exactly once...
  assert.doesNotThrow(() => consumeStagedOwnedPlayerHostProfileForTesting(owner, left.composition));
  // ...and a replay of the same staged authority is permanently drained.
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner, left.composition),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );
  assert.deepEqual(left.playerHostSpawnCalls, []);
  assert.deepEqual(left.spawnCalls, []);
  assert.deepEqual(left.composition.playerHostProcessOwner.readStatus(), { kind: "player_host_launch_pending" });
  assert.deepEqual(left.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
});

test("staged Player Host profile staging consumption rejects a bound owner that never staged", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-nonstaged");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-nonstaged-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-nonstaged" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await consumeOwnedPlayerHostBootstrap(owner, async () => Object.freeze({}));
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );
});

test("staged Player Host profile staging consumption rejects expired owners", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-expired-consume");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-expired-consume-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-expired-consume" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);
  harness.setNow(6_000);
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_owner_expired/,
  );
});

test("staged Player Host profile staging consumption rejects quarantined owners", async () => {
  const root = await createRoot();
  const packageRoot = join(root, "verified-package-quarantined-consume");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) await writeFile(join(packageRoot, entry), `fixed-${entry}`, "utf8");
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-quarantined-consume-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-quarantined-consume" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);
  await ownerTestView(owner).quarantine();
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_owner_quarantined/,
  );
});

test("staged Player Host profile staging consumption rejects forged and failed-staging owners", async () => {
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(Object.freeze({}) as StardewOwnedPlayerHostBootstrap),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(null as unknown as StardewOwnedPlayerHostBootstrap),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );

  const root = await createRoot();
  const packageRoot = join(root, "verified-package-consume-failure");
  await mkdir(packageRoot);
  const entries = [
    "GameBuddy.Stardew.Core.dll",
    "GameBuddy.Stardew.deps.json",
    "GameBuddy.Stardew.dll",
    "manifest.json",
  ];
  for (const entry of entries) {
    await writeFile(join(packageRoot, entry), entry === "GameBuddy.Stardew.dll" ? "" : `fixed-${entry}`, "utf8");
  }
  const harness = createHarness({
    staging: {
      readPackage: async () => ({ root: packageRoot, entries }),
      createSecret: () => "session-secret-consume-failure-012345",
      nowMs: () => 1_000,
    },
  });
  const triple = mintOwnedTriple(harness.composition, { browserSessionId: "browser-consume-failure" });
  const owner = await harness.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await assert.rejects(
    createStageBTestHarness({
      recheck: async () => undefined,
      verifyPackage: async () => undefined,
    }).bindOwnedPlayerHostBootstrap(owner),
    /stardew_private_stage_b_failed/,
  );
  assert.equal(ownerTestView(owner).record.state, "quarantined");
  assert.throws(
    () => consumeStagedOwnedPlayerHostProfileForTesting(owner),
    /stardew_owned_player_host_bootstrap_owner_not_bound/,
  );
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.playerHostSpawnCalls, []);
});

test("symlink or reparse-like transaction boundary is rejected without touching target", async (t) => {
  const harness = createHarness();
  const root = await createRoot();
  const outside = await createRoot("gamebuddy-private-bootstrap-outside-");
  await mkdir(join(root, "stardew-private-bootstrap"), { recursive: true });
  const link = join(root, "stardew-private-bootstrap", "bootstrap-1");
  try {
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (isNodeError(error) && (error.code === "EPERM" || error.code === "EACCES")) {
      t.skip("symlink/junction creation is unavailable");
      return;
    }
    throw error;
  }
  const pair = mintPair(harness.composition);

  await assert.rejects(
    harness.composition.reserveExternalPlayerHostPhaseA(root, pair.claim, pair.reservation),
    /unsafe_path_boundary/,
  );
  assert.deepEqual(await readDirectory(outside), []);
  assert.deepEqual(harness.spawnCalls, []);
});

// ---------------------------------------------------------------------------
// staged Player Host: launch of the staged Player Host profile against an admitted
// installation. The closed-core primitive is reached only through the exact
// test composition; the public and production-internal facades never export it.
// ---------------------------------------------------------------------------

// Admission fixtures (admissionIdentity, admissionChain, changedAdmissionAt,
// admissionRequest, admissionResponse, admissionInspector, admitForStageC,
// createStageBPackage, stageCStaging, stageCStageB) and their constants moved
// verbatim to ./stardew-private-bootstrap-composer.test-fixtures.ts.

test("staged Player Host starts exactly one direct Player Host with the admitted recipe and redacted status", async () => {
  const root = await createRoot();
  const packageSource = await createStageBPackage();
  const harness = createHarness({ staging: stageCStaging(packageSource) });
  const owner = await stageCStageB(harness, root);
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const transaction = ownerTestView(owner).transactionDirectory;
  const recordBefore = ownerTestView(owner).record;

  const result = await launchStagedPlayerHostForTesting(owner, installation);

  // staged Player Host consumes only the Player Host reservation; future closed materialized AI Client
  // still has its same-composition material while the AI reservation remains.
  assert.equal(ownerTestView(owner).hasPrivateMaterial(), true);
  assert.deepEqual(result, {
    status: { kind: "awaiting_player_host_attestation" },
    // The admitted fixture root carries no `Mods` folder of its own.
    modsRoot: { kind: "empty", reason: "player_mods_root_absent" },
  });
  assert.deepEqual(harness.playerHostSpawnCalls, [
    {
      executable: admissionExecutable,
      args: ["--mods-path", join(transaction, "player-host", "Mods")],
      cwd: admissionCandidate,
      environmentGeneration: "player-generation-1",
    },
  ]);
  assert.deepEqual(harness.spawnCalls, []);
  assert.equal(harness.playerHostSpawnCalls.length, 1);
  assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), {
    kind: "awaiting_player_host_attestation",
  });
  assert.deepEqual(ownerTestView(owner).record, recordBefore);

  // The staged marker drains permanently after the launch consumer runs.
  await assert.rejects(
    launchStagedPlayerHostForTesting(owner, installation),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );
  assert.equal(harness.playerHostSpawnCalls.length, 1);

  const stopped = harness.composition.playerHostProcessOwner.stopOwnedPlayerHost();
  assert.equal(stopped.kind, "terminated");
  assert.deepEqual(harness.playerHostKillCalls, [5432]);
});

test("staged Player Host returns only a redacted status and the mods population, and leaks no child, recipe, or generation", async () => {
  const packageSource = await createStageBPackage();
  const harness = createHarness({ staging: stageCStaging(packageSource) });
  const owner = await stageCStageB(harness, await createRoot());
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const recordBefore = ownerTestView(owner).record;

  const result = await launchStagedPlayerHostForTesting(owner, installation);

  assert.deepEqual(Reflect.ownKeys(result), ["status", "modsRoot"]);
  assert.deepEqual(Reflect.ownKeys(result.status), ["kind"]);
  assert.deepEqual(result.modsRoot, { kind: "empty", reason: "player_mods_root_absent" });
  const serialized = JSON.stringify(result);
  for (const forbidden of [
    "pid",
    "5432",
    "generation",
    "executable",
    "args",
    "cwd",
    "StardewModdingAPI",
    "Mods",
    "\\",
    "/",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  const status = harness.composition.playerHostProcessOwner.readStatus();
  assert.deepEqual(Reflect.ownKeys(status), ["kind"]);
  assert.deepEqual(ownerTestView(owner).record, recordBefore);
  harness.composition.playerHostProcessOwner.stopOwnedPlayerHost();
});

test("staged Player Host rejects forged and cross-composition owners before any spawn", async () => {
  const packageSource = await createStageBPackage();
  const left = createHarness({ staging: stageCStaging(packageSource) });
  const right = createHarness();
  const owner = await stageCStageB(left, await createRoot());
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);

  await assert.rejects(
    launchStagedPlayerHostForTesting(Object.freeze({}) as StardewOwnedPlayerHostBootstrap, installation),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  await assert.rejects(
    launchStagedPlayerHostForTesting(null as unknown as StardewOwnedPlayerHostBootstrap, installation),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  await assert.rejects(
    launchStagedPlayerHostForTesting(owner, installation, right.composition),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.deepEqual(left.playerHostSpawnCalls, []);
  assert.deepEqual(left.spawnCalls, []);
  assert.deepEqual(right.playerHostSpawnCalls, []);
  assert.deepEqual(right.spawnCalls, []);

  // Rejection happens before the closed-core primitive: the staged marker
  // remains intact for the exact owning composition.
  assert.doesNotThrow(() => consumeStagedOwnedPlayerHostProfileForTesting(owner, left.composition));
});

test("staged Player Host rejects unbound and never-staged owners before any spawn", async () => {
  const packageSource = await createStageBPackage();
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);

  // Each owner needs its own harness because the Player-Host process owner
  // allows only one outstanding reservation at a time.
  const unboundHarness = createHarness({ staging: stageCStaging(packageSource) });
  const unboundTriple = mintOwnedTriple(unboundHarness.composition);
  const unbound = await unboundHarness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    unboundTriple.claim,
    unboundTriple.playerHostReservation,
    unboundTriple.aiClientReservation,
  );
  await assert.rejects(
    launchStagedPlayerHostForTesting(unbound, installation),
    /stardew_owned_player_host_bootstrap_owner_not_bound/,
  );

  const boundHarness = createHarness({ staging: stageCStaging(packageSource) });
  const boundTriple = mintOwnedTriple(boundHarness.composition);
  const bound = await boundHarness.composition.reserveOwnedPlayerHostBootstrap(
    await createRoot(),
    boundTriple.claim,
    boundTriple.playerHostReservation,
    boundTriple.aiClientReservation,
  );
  await consumeOwnedPlayerHostBootstrap(bound, async () => Object.freeze({}));
  await assert.rejects(
    launchStagedPlayerHostForTesting(bound, installation),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );

  assert.deepEqual(unboundHarness.playerHostSpawnCalls, []);
  assert.deepEqual(boundHarness.playerHostSpawnCalls, []);
  assert.deepEqual(unboundHarness.composition.playerHostProcessOwner.readStatus(), {
    kind: "player_host_launch_pending",
  });
  assert.deepEqual(boundHarness.composition.playerHostProcessOwner.readStatus(), {
    kind: "player_host_launch_pending",
  });
  assert.deepEqual(unboundHarness.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(boundHarness.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
});

test("staged Player Host rejects expired and quarantined owners before any spawn", async () => {
  const packageSource = await createStageBPackage();
  for (const mode of ["expired", "quarantined"] as const) {
    const harness = createHarness({ staging: stageCStaging(packageSource) });
    const owner = await stageCStageB(harness, await createRoot());
    const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
    if (mode === "expired") harness.setNow(6_000);
    else await ownerTestView(owner).quarantine();

    await assert.rejects(
      launchStagedPlayerHostForTesting(owner, installation),
      mode === "expired"
        ? /stardew_owned_player_host_bootstrap_owner_expired/
        : /stardew_owned_player_host_bootstrap_owner_quarantined/,
    );
    assert.deepEqual(harness.playerHostSpawnCalls, []);
    assert.deepEqual(harness.spawnCalls, []);
    if (mode === "expired") {
      assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "player_host_launch_pending" });
      assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
    } else {
      assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
      assert.deepEqual(harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
    }
  }
});

test("staged Player Host forged admission capability fails closed with zero spawn and keeps the staged marker", async () => {
  const packageSource = await createStageBPackage();
  const harness = createHarness({ staging: stageCStaging(packageSource) });
  const owner = await stageCStageB(harness, await createRoot());

  await assert.rejects(
    launchStagedPlayerHostForTesting(owner, Object.freeze({}) as AdmittedStardewInstallation),
    /stardew_installation_admission_failed/,
  );
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.doesNotThrow(() => consumeStagedOwnedPlayerHostProfileForTesting(owner));
});

test("staged Player Host changed admission identity means zero spawn and restores the staged marker retryable", async () => {
  const root = await createRoot();
  const packageSource = await createStageBPackage();
  const harness = createHarness({ staging: stageCStaging(packageSource) });
  const owner = await stageCStageB(harness, root);
  const transaction = ownerTestView(owner).transactionDirectory;
  const installation = await admitForStageC([
    admissionChain(),
    admissionChain(),
    changedAdmissionAt(2),
    admissionChain(),
  ]);

  await assert.rejects(launchStagedPlayerHostForTesting(owner, installation), /stardew_installation_admission_failed/);
  assert.deepEqual(harness.playerHostSpawnCalls, []);
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(ownerTestView(owner).record.state, "reserved");

  // A complete retry of the exact launch succeeds once now that the identity
  // chain is stable: exactly one direct Player Host spawn with the exact recipe.
  const retried = await launchStagedPlayerHostForTesting(owner, installation);
  assert.deepEqual(retried, {
    status: { kind: "awaiting_player_host_attestation" },
    modsRoot: { kind: "empty", reason: "player_mods_root_absent" },
  });
  assert.deepEqual(harness.playerHostSpawnCalls, [
    {
      executable: admissionExecutable,
      args: ["--mods-path", join(transaction, "player-host", "Mods")],
      cwd: admissionCandidate,
      environmentGeneration: "player-generation-1",
    },
  ]);
  assert.deepEqual(harness.spawnCalls, []);
  assert.equal(harness.playerHostSpawnCalls.length, 1);
  await assert.rejects(
    launchStagedPlayerHostForTesting(owner, installation),
    /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
  );
  assert.equal(harness.playerHostSpawnCalls.length, 1);
  harness.composition.playerHostProcessOwner.stopOwnedPlayerHost();
});

test("staged Player Host spawn and probe failures keep one-shot marker drain and create no owned process", async () => {
  for (const mode of ["spawn-failure", "probe-failure"] as const) {
    const packageSource = await createStageBPackage();
    const attemptedSpawns: SpawnCall[] = [];
    const harness = createHarness({
      staging: stageCStaging(packageSource),
      playerHostSpawn: (executable, args, options) => {
        attemptedSpawns.push({
          executable,
          args: [...args],
          cwd: options.cwd,
          environmentGeneration: options.env.GAMEBUDDY_STARDEW_LAUNCH_GENERATION,
        });
        if (mode === "spawn-failure") throw new Error("player_host_spawn_failed");
        return Object.freeze({ pid: 5432, kill: () => true });
      },
      ...(mode === "probe-failure" ? { playerHostProbe: () => null } : {}),
    });
    const owner = await stageCStageB(harness, await createRoot());
    const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);

    await assert.rejects(
      launchStagedPlayerHostForTesting(owner, installation),
      mode === "spawn-failure" ? /player_host_spawn_failed/ : /player_host_probe_failed_no_process/,
    );
    assert.equal(attemptedSpawns.length, 1);
    assert.deepEqual(harness.spawnCalls, []);
    // The established process-owner semantics are unchanged: no process is
    // owned, nothing is killable, and the one-shot staged marker drains.
    assert.deepEqual(harness.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
    assert.deepEqual(harness.composition.playerHostProcessOwner.stopOwnedPlayerHost(), {
      kind: "no_owned_player_host",
      killed: false,
    });
    await assert.rejects(
      launchStagedPlayerHostForTesting(owner, installation),
      /stardew_owned_player_host_bootstrap_player_host_profile_staging_not_staged/,
    );
    assert.equal(attemptedSpawns.length, 1);
  }
});

// readDirectory, HelperRequest, requestPath, simulatedLockHelper, helperChild,
// waitFor, waitForPublishedAttachmentRequest, isRecord and isNodeError moved
// verbatim to ./stardew-private-bootstrap-composer.test-fixtures.ts.

test("manifest handoff composes exact verifier chain and returns only fieldless admission", async () => {
  const fixture = await prepareManifestHandoffFixture();
  const selection = await fixture.coordinator.select(fixture.owner, "cabin-attachment-factory");
  assertFieldlessFrozen(selection);
  const requestPending = fixture.coordinator.confirmAndAdmit(selection, { confirmed: true });
  const request = await waitForPublishedAttachmentRequest(fixture.sessionDirectory);
  const requestId = request.requestId as string;
  assert.equal(typeof requestId, "string");
  const response = signedAttachmentValue(
    {
      schemaVersion: 1,
      requestId,
      state: "ready",
      reasonCode: "manifest_issued",
      updatedAtUnixMs: 2_100,
      manifestPath: "stardew-farmhand-manifest.json",
      signature: "",
    },
    fixture.token,
  );
  await writeFile(join(fixture.sessionDirectory, "stardew-attachment-response.json"), JSON.stringify(response));
  await writeFile(
    join(fixture.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: fixture.token,
        requestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
      }),
    ),
  );
  const admission = await requestPending;
  assertFieldlessFrozen(admission);
  assert.equal("requestId" in admission, false);
  assert.equal("manifest" in admission, false);
  assert.deepEqual(fixture.harness.playerHostSpawnCalls, []);
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.deepEqual(fixture.testCore.composition.playerHostProcessOwner.readStatus(), {
    kind: "player_host_launch_pending",
  });
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });
});

test("manifest handoff rejects forged and cross-composition selections without request publication", async () => {
  const left = await prepareManifestHandoffFixture();
  const right = await prepareManifestHandoffFixture();
  const selection = await left.coordinator.select(left.owner, "cabin-attachment-factory");
  await assert.rejects(
    () => right.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  const forged = Object.freeze(Object.create(null)) as Parameters<typeof left.coordinator.confirmAndAdmit>[0];
  await assert.rejects(
    () => left.coordinator.confirmAndAdmit(forged, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  await assert.rejects(readFile(join(left.sessionDirectory, "stardew-attachment-request.json"), "utf8"), {
    code: "ENOENT",
  });
  assert.deepEqual(left.harness.playerHostSpawnCalls, []);
  assert.deepEqual(right.harness.playerHostSpawnCalls, []);
});

test("manifest handoff binds literal confirmation and rejects replay or concurrent confirmation", async () => {
  const fixture = await prepareManifestHandoffFixture();
  const selection = await fixture.coordinator.select(fixture.owner, "cabin-attachment-factory");
  for (const confirmation of [undefined, { confirmed: false }, { confirmed: "true" }] as unknown[]) {
    await assert.rejects(
      () => fixture.coordinator.confirmAndAdmit(selection, confirmation as Readonly<{ confirmed: true }>),
      /user_confirmation_required/,
    );
  }
  const first = fixture.coordinator.confirmAndAdmit(selection, { confirmed: true });
  await assert.rejects(
    () => fixture.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  const request = await waitForPublishedAttachmentRequest(fixture.sessionDirectory);
  const requestId = request.requestId as string;
  const response = signedAttachmentValue(
    {
      schemaVersion: 1,
      requestId,
      state: "rejected",
      reasonCode: "binding_readback_mismatch",
      updatedAtUnixMs: 2_100,
      signature: "",
    },
    fixture.token,
  );
  await writeFile(join(fixture.sessionDirectory, "stardew-attachment-response.json"), JSON.stringify(response));
  await assert.rejects(first, /stardew_manifest_handoff_manifest_not_admitted/);
  await assert.rejects(
    () => fixture.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
});

test("manifest handoff fails closed on owner expiry or quarantine before request", async () => {
  const expired = await prepareManifestHandoffFixture();
  const expiredSelection = await expired.coordinator.select(expired.owner, "cabin-attachment-factory");
  expired.harness.setNow(5_000);
  await assert.rejects(
    () => expired.coordinator.confirmAndAdmit(expiredSelection, { confirmed: true }),
    /stardew_manifest_handoff_not_admissible/,
  );
  await assert.rejects(readFile(join(expired.sessionDirectory, "stardew-attachment-request.json"), "utf8"), {
    code: "ENOENT",
  });

  const quarantined = await prepareManifestHandoffFixture();
  const quarantinedSelection = await quarantined.coordinator.select(quarantined.owner, "cabin-attachment-factory");
  await quarantined.testCore.bindOwnedPlayerHostPhaseAOwner(quarantined.owner).quarantine();
  await assert.rejects(
    () => quarantined.coordinator.confirmAndAdmit(quarantinedSelection, { confirmed: true }),
    /stardew_manifest_handoff_not_admissible/,
  );
  await assert.rejects(readFile(join(quarantined.sessionDirectory, "stardew-attachment-request.json"), "utf8"), {
    code: "ENOENT",
  });
});

test("C1 materialization admits genuine manifest and writes exact AI-client profile", async () => {
  const fixture = await prepareManifestHandoffFixture();
  const selection = await fixture.coordinator.select(fixture.owner, "cabin-attachment-factory");
  const pending = fixture.coordinator.confirmAndAdmit(selection, { confirmed: true });
  const request = await waitForPublishedAttachmentRequest(fixture.sessionDirectory);
  const requestId = request.requestId as string;
  await writeFile(
    join(fixture.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        fixture.token,
      ),
    ),
  );
  await writeFile(
    join(fixture.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: fixture.token,
        requestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
      }),
    ),
  );
  const admission = await pending;
  await fixture.testCore.materializeAiClientProfileAfterManifestAdmission(fixture.owner, admission);
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const aiModDirectory = join(transaction, "ai-client", "Mods", "GameBuddy");
  const config = JSON.parse(await readFile(join(aiModDirectory, "config.json"), "utf8"));
  assert.deepEqual(config, {
    EnableLocalBridge: true,
    PipeName: "gamebuddy-stardew-test-bridge",
    BridgeToken: "test-bridge-token-0123456789",
    SaveId: "save-attachment-factory",
    WorldId: "world-attachment-factory",
    PlayerId: "12345",
    CompanionId: "companion-1",
    ActionPolicyVersion: 1,
    DeniedActions: [],
    DeniedActionFamilies: [],
    AdvanceDayMinimumOnlineFarmers: 1,
    FarmhandProvisioner: {
      Enable: true,
      ManifestPath: join(fixture.sessionDirectory, "stardew-farmhand-manifest.json"),
      SessionToken: fixture.token,
      IntegrationVersion: "0.1.0",
      TimeoutSeconds: 45,
    },
  });
  assert.deepEqual((await readdir(join(transaction, "ai-client"))).sort(), ["Mods"]);
  assert.deepEqual((await readdir(join(transaction, "ai-client", "Mods"))).sort(), ["GameBuddy"]);
  assert.deepEqual(fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record.managedPaths.slice(-8), [
    "ai-client",
    "ai-client/Mods",
    "ai-client/Mods/GameBuddy",
    "ai-client/Mods/GameBuddy/config.json",
    "ai-client/Mods/GameBuddy/GameBuddy.Stardew.Core.dll",
    "ai-client/Mods/GameBuddy/GameBuddy.Stardew.deps.json",
    "ai-client/Mods/GameBuddy/GameBuddy.Stardew.dll",
    "ai-client/Mods/GameBuddy/manifest.json",
  ]);
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });
  await assert.rejects(
    () => fixture.testCore.materializeAiClientProfileAfterManifestAdmission(fixture.owner, admission),
    /stardew_ai_client_profile_materialization_not_admissible/,
  );
});

test("C1 materialization rejects forged and cross-composition admissions without writes or reservation consumption", async () => {
  const left = await prepareManifestHandoffFixture();
  const right = await prepareManifestHandoffFixture();
  const selection = await left.coordinator.select(left.owner, "cabin-attachment-factory");
  const pending = left.coordinator.confirmAndAdmit(selection, { confirmed: true });
  const request = await waitForPublishedAttachmentRequest(left.sessionDirectory);
  const requestId = request.requestId as string;
  await writeFile(
    join(left.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        left.token,
      ),
    ),
  );
  await writeFile(
    join(left.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: left.token,
        requestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
      }),
    ),
  );
  const admission = await pending;
  await assert.rejects(
    () => right.testCore.materializeAiClientProfileAfterManifestAdmission(right.owner, admission),
    /stardew_ai_client_profile_materialization_not_admissible/,
  );
  await assert.rejects(
    () =>
      left.testCore.materializeAiClientProfileAfterManifestAdmission(
        left.owner,
        Object.freeze(Object.create(null)) as typeof admission,
      ),
    /stardew_ai_client_profile_materialization_not_admissible/,
  );
  assert.deepEqual(left.harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(right.harness.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(
    (await readdir(left.testCore.bindOwnedPlayerHostPhaseAOwner(left.owner).transactionDirectory)).sort(),
    ["owner.json", "player-host", "session"],
  );
});

test("C1 materialization failure quarantines, rolls back AI artifacts, and permanently consumes admission", async () => {
  const fixture = await prepareManifestHandoffFixture();
  const selection = await fixture.coordinator.select(fixture.owner, "cabin-attachment-factory");
  const pending = fixture.coordinator.confirmAndAdmit(selection, { confirmed: true });
  const request = await waitForPublishedAttachmentRequest(fixture.sessionDirectory);
  const requestId = request.requestId as string;
  await writeFile(
    join(fixture.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        fixture.token,
      ),
    ),
  );
  await writeFile(
    join(fixture.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: fixture.token,
        requestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
      }),
    ),
  );
  const admission = await pending;
  await writeFile(join(fixture.root, "verified-package", "GameBuddy.Stardew.dll"), "", "utf8");
  await assert.rejects(
    () => fixture.testCore.materializeAiClientProfileAfterManifestAdmission(fixture.owner, admission),
    /stardew_ai_client_profile_materialization_package_invalid/,
  );
  assert.equal(fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record.state, "quarantined");
  assert.deepEqual(
    (await readdir(fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory)).sort(),
    ["owner.json", "player-host", "session"],
  );
  await assert.rejects(
    () =>
      materializeAiClientProfileAfterManifestAdmissionForTesting(fixture.owner, admission, fixture.harness.composition),
    /stardew_ai_client_profile_materialization_not_admissible/,
  );
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
});

test("manifest handoff uses production response and manifest verification for mismatch and signature failures", async () => {
  const mismatch = await prepareManifestHandoffFixture();
  const mismatchSelection = await mismatch.coordinator.select(mismatch.owner, "cabin-attachment-factory");
  const mismatchPending = mismatch.coordinator.confirmAndAdmit(mismatchSelection, { confirmed: true });
  const mismatchRequest = await waitForPublishedAttachmentRequest(mismatch.sessionDirectory);
  const mismatchRequestId = mismatchRequest.requestId as string;
  await writeFile(
    join(mismatch.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId: "different-request",
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        mismatch.token,
      ),
    ),
  );
  await assert.rejects(mismatchPending, /stardew_manifest_handoff_manifest_not_admitted/);
  assert.equal(mismatchRequestId.length > 0, true);

  const tampered = await prepareManifestHandoffFixture();
  const tamperedSelection = await tampered.coordinator.select(tampered.owner, "cabin-attachment-factory");
  const tamperedPending = tampered.coordinator.confirmAndAdmit(tamperedSelection, { confirmed: true });
  const tamperedRequest = await waitForPublishedAttachmentRequest(tampered.sessionDirectory);
  const tamperedRequestId = tamperedRequest.requestId as string;
  await writeFile(
    join(tampered.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId: tamperedRequestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        tampered.token,
      ),
    ),
  );
  await writeFile(
    join(tampered.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: tampered.token,
        requestId: tamperedRequestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
        signatureOverride: "tampered-manifest-signature",
      }),
    ),
  );
  await assert.rejects(tamperedPending, /stardew_manifest_handoff_manifest_not_admitted/);
});

test("manifest handoff rejects a wrong player-host launch generation and quarantines before selection", async () => {
  const fixture = await createAttachmentFactoryFixture();
  const transactionDirectory = ownerTestView(fixture.owner).transactionDirectory;
  const sessionDirectory = join(transactionDirectory, "session");
  const token = "session-secret-stagec-012345";
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, "stardew-session.json"),
    JSON.stringify(signedAttachmentSession(token, "player-generation-wrong")),
  );
  const coordinator = fixture.testCore.createOwnedPlayerHostManifestHandoffCoordinator();

  await assert.rejects(
    () => coordinator.select(fixture.owner, "cabin-attachment-factory"),
    /stardew_player_host_generation_mismatch/,
  );
  assert.equal(ownerTestView(fixture.owner).record.state, "quarantined");
  assert.deepEqual(fixture.harness.playerHostSpawnCalls, []);
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.deepEqual(fixture.testCore.composition.playerHostProcessOwner.readStatus(), { kind: "idle" });
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
  await assert.rejects(() => readFile(join(sessionDirectory, "stardew-attachment-request.json"), "utf8"), {
    code: "ENOENT",
  });
});

test("manifest handoff names which question refused it, instead of one code for all of them", async () => {
  // A. The manifest the Mod published is not one this side can accept.
  const manifestRefused = await prepareManifestHandoffFixture();
  const manifestSelection = await manifestRefused.coordinator.select(manifestRefused.owner, "cabin-attachment-factory");
  const manifestPending = manifestRefused.coordinator.confirmAndAdmit(manifestSelection, { confirmed: true });
  const manifestRequestId = (await waitForPublishedAttachmentRequest(manifestRefused.sessionDirectory))
    .requestId as string;
  await writeFile(
    join(manifestRefused.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId: manifestRequestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        manifestRefused.token,
      ),
    ),
  );
  await writeFile(
    join(manifestRefused.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: manifestRefused.token,
        requestId: manifestRequestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
        signatureOverride: "tampered-manifest-signature",
      }),
    ),
  );
  await assert.rejects(manifestPending, /stardew_manifest_handoff_manifest_not_admitted/);

  // B. The owner stopped being admissible between the published request and its answer.
  const ownerRefused = await prepareManifestHandoffFixture();
  const ownerSelection = await ownerRefused.coordinator.select(ownerRefused.owner, "cabin-attachment-factory");
  const ownerPending = ownerRefused.coordinator.confirmAndAdmit(ownerSelection, { confirmed: true });
  const ownerRequestId = (await waitForPublishedAttachmentRequest(ownerRefused.sessionDirectory)).requestId as string;
  await ownerTestView(ownerRefused.owner).quarantine();
  await writeFile(
    join(ownerRefused.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId: ownerRequestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        ownerRefused.token,
      ),
    ),
  );
  await writeFile(
    join(ownerRefused.sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: ownerRefused.token,
        requestId: ownerRequestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
      }),
    ),
  );
  await assert.rejects(ownerPending, /stardew_manifest_handoff_owner_not_admissible/);

  // The family the lifecycle coordinator treats as "the published request's fate is unknown", taken
  // from the one declaration that mints it: a stage added there without being recognised fails here.
  for (const refusal of productionCore.STARDEW_MANIFEST_HANDOFF_UNCERTAIN_REFUSALS)
    assert.equal(productionCore.isManifestHandoffUncertainRefusal(new Error(refusal)), true, refusal);
  // The refusal that happens BEFORE the request is written is not in the family: nothing is unknown
  // there, so the cabin press may be made again.
  assert.equal(
    productionCore.isManifestHandoffUncertainRefusal(new Error("stardew_manifest_handoff_not_admissible")),
    false,
  );
  assert.equal(productionCore.isManifestHandoffUncertainRefusal(new Error("stardew_manifest_handoff_failed")), false);
});

test("manifest handoff concurrent replay and cross-composition failures preserve an unconsumed AI reservation", async () => {
  const left = await prepareManifestHandoffFixture();
  const right = await prepareManifestHandoffFixture();
  const selection = await left.coordinator.select(left.owner, "cabin-attachment-factory");

  await assert.rejects(
    () => right.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  const first = left.coordinator.confirmAndAdmit(selection, { confirmed: true });
  await assert.rejects(
    () => left.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  const request = await waitForPublishedAttachmentRequest(left.sessionDirectory);
  await writeFile(
    join(left.sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId: request.requestId as string,
          state: "rejected",
          reasonCode: "binding_readback_mismatch",
          updatedAtUnixMs: 2_100,
          signature: "",
        },
        left.token,
      ),
    ),
  );
  await assert.rejects(first, /stardew_manifest_handoff_manifest_not_admitted/);
  await assert.rejects(
    () => left.coordinator.confirmAndAdmit(selection, { confirmed: true }),
    /invalid_stardew_manifest_handoff_selection/,
  );
  assert.deepEqual(left.harness.playerHostSpawnCalls, []);
  assert.deepEqual(left.harness.spawnCalls, []);
  assert.deepEqual(left.testCore.composition.playerHostProcessOwner.readStatus(), {
    kind: "player_host_launch_pending",
  });
  assert.deepEqual(left.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(right.harness.playerHostSpawnCalls, []);
  assert.deepEqual(right.harness.spawnCalls, []);
  assert.deepEqual(right.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
});

test("materialized AI Client rejects pre-materialization and cross-composition owners without consuming AI launch", async () => {
  const left = await prepareManifestHandoffFixture();
  const right = await prepareMaterializedAiClientFixture();
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);

  await assert.rejects(
    () => launchMaterializedAiClientForTesting(left.owner, installation),
    /stardew_ai_client_profile_not_materialized/,
  );
  await assert.rejects(
    () => launchMaterializedAiClientForTesting(right.owner, installation, left.harness.composition),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );
  assert.deepEqual(left.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(right.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(left.harness.spawnCalls, []);
  assert.deepEqual(right.harness.spawnCalls, []);
});

/**
 * The round trip the settings surface depends on: a player's answer is stored once,
 * durably, and the composer projects it into the very config the Mod reads. Without
 * this the surface would be a checkbox whose value the next bootstrap forgets - and
 * the Mod would publish every family the player thought they had switched off.
 */
test("the player's stored action policy reaches the config the Mod reads", async () => {
  const fixture = await prepareMaterializedAiClientFixture({}, async (runtimeRoot) => {
    await new StardewPlayerSettingsStore(runtimeRoot).update(0, {
      deniedActionFamilies: ["npc_social", "farming_crops"],
      advanceDayMinimumOnlineFarmers: 2,
    });
  });
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const config = JSON.parse(
    await readFile(join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  // The Mod refuses the whole policy when a denial names a family it does not
  // declare, so what it receives must be exactly what the surface offered.
  assert.deepEqual(config.DeniedActionFamilies, ["farming_crops", "npc_social"]);
  assert.equal(config.AdvanceDayMinimumOnlineFarmers, 2);
  assert.deepEqual(config.DeniedActions, []);
  // Everything the composer owns beside them is untouched.
  assert.equal(config.BridgeToken, "test-bridge-token-0123456789");
  assert.equal(config.EnableLocalBridge, true);
});

/**
 * The companion language has one configuration point (the Tavern language
 * setting), and the Mod was reading a config key nobody wrote: it fell back to
 * the live game locale, so a player who chose English and plays in Chinese got
 * Chinese lines - or, worse, a presentation the Mod refused as a locale
 * mismatch. The bootstrap now projects the player's own choice.
 */
test("the player's chosen companion language reaches the config the Mod presents from", async () => {
  const fixture = await prepareMaterializedAiClientFixture({}, async (runtimeRoot) => {
    await new PlayerPreferenceStore(playerPreferencePath(runtimeRoot)).update(0, {
      action: "setLocale",
      locale: "en-US",
    });
  });
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const config = JSON.parse(
    await readFile(join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(config.PresentationLocale, "en-US");
  // The projection adds a key; it does not change the ones already proven.
  assert.deepEqual(config.DeniedActionFamilies, []);
  assert.equal(config.BridgeToken, "test-bridge-token-0123456789");
});

/**
 * A player who never chose a language must keep today's behaviour exactly: the key
 * is absent from the document, and the Mod's own resolution order (configured
 * locale, else the live game locale) decides.
 */
test("a player with no chosen language gets no PresentationLocale at all", async () => {
  const fixture = await prepareMaterializedAiClientFixture();
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const config = JSON.parse(
    await readFile(join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(Object.hasOwn(config, "PresentationLocale"), false);
});

test("a live save reaches the owned attempt's config and leaves its credentials alone", async () => {
  const fixture = await prepareMaterializedAiClientFixture();
  const transaction = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const saved = await new StardewPlayerSettingsStore(fixture.root).update(0, {
    deniedActionFamilies: ["shops_economy"],
    advanceDayMinimumOnlineFarmers: 3,
  });
  const written = await fixture.testCore.projectPlayerActionPolicyIntoOwnedAttempt(
    fixture.owner,
    projectStardewModActionPolicy(saved),
  );
  assert.deepEqual(written, { written: true });
  const config = JSON.parse(
    await readFile(join(transaction, "ai-client", "Mods", "GameBuddy", "config.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.deepEqual(config.DeniedActionFamilies, ["shops_economy"]);
  assert.equal(config.AdvanceDayMinimumOnlineFarmers, 3);
  assert.equal(config.BridgeToken, "test-bridge-token-0123456789");
  assert.deepEqual(config.FarmhandProvisioner !== undefined, true);
});

test("materialized AI Client fresh installation mismatch spawns nothing and a new admission can retry", async () => {
  const fixture = await prepareMaterializedAiClientFixture();
  const stale = await admitForStageC([admissionChain(), admissionChain(), changedAdmissionAt(2)]);
  await assert.rejects(
    () => fixture.testCore.launchMaterializedAiClient(fixture.owner, stale),
    /stardew_installation_admission_failed/,
  );
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });

  const fresh = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const result = await fixture.testCore.launchMaterializedAiClient(fixture.owner, fresh);
  assert.deepEqual(result, { status: { kind: "awaiting_ai_client_attestation" } });
  assert.equal(fixture.harness.spawnCalls.length, 1);
});

test("materialized AI Client rejects Bridge config replaced during installation reread before consuming AI launch", async () => {
  const fixture = await prepareMaterializedAiClientFixture();
  const transactionDirectory = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const configPath = join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json");
  const canonicalConfig = await readFile(configPath, "utf8");
  const inspector = admissionInspector(
    [admissionChain(), admissionChain(), admissionChain(), admissionChain()],
    async (readIndex) => {
      if (readIndex === 3) await writeFile(configPath, JSON.stringify({ EnableLocalBridge: false }));
    },
  );
  const installation = await admitStardewInstallation(inspector, admissionCandidate);

  await assert.rejects(
    () => fixture.testCore.launchMaterializedAiClient(fixture.owner, installation),
    /stardew_ai_client_bridge_config_mismatch/,
  );
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });

  await writeFile(configPath, canonicalConfig);
  const result = await fixture.testCore.launchMaterializedAiClient(fixture.owner, installation);
  assert.deepEqual(result, { status: { kind: "awaiting_ai_client_attestation" } });
  assert.equal(fixture.harness.spawnCalls.length, 1);
});

test("materialized AI Client rejects replaced private Bridge config before consuming AI launch authority", async () => {
  const fixture = await prepareMaterializedAiClientFixture();
  const transactionDirectory = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const configPath = join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json");
  await writeFile(configPath, JSON.stringify({ EnableLocalBridge: false }));
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);

  await assert.rejects(
    () => fixture.testCore.launchMaterializedAiClient(fixture.owner, installation),
    /stardew_ai_client_bridge_config_mismatch/,
  );
  assert.deepEqual(fixture.harness.spawnCalls, []);
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });
});

/**
 * The Mod's own write must not refuse a binding that is intact.
 *
 * `PersistVerifiedFarmhandScope` -> `Helper.WriteConfig` replaces this document
 * whole from the Mod's config class, so what a live AI client leaves behind is
 * pretty-printed, carries the class's default members, and has dropped the one key
 * only this Host knows (`ActionPolicyVersion`). r20's ai-client document is exactly
 * that shape, written 4 s after the Host refused it as byte-different. The binding
 * was the same attempt's all along.
 */
test("the Mod's whole-document rewrite of the AI client config keeps this attempt's binding", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  const transactionDirectory = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
  const configPath = join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json");
  await writeFile(configPath, JSON.stringify(modWrittenAiClientConfig(await readFile(configPath, "utf8")), null, 2));

  let seen: { pipeName: string; companionId: string } | undefined;
  await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, (connection) => {
    seen = { pipeName: connection.pipeName, companionId: connection.scope.companionId };
    return Object.freeze({ close: () => undefined });
  });
  assert.deepEqual(seen, {
    pipeName: JSON.parse(await readFile(configPath, "utf8")).PipeName,
    companionId: fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record.companionId,
  });
});

test("an AI client config naming another pipe, token, player or companion is refused, not read past", async () => {
  const replacements: readonly (readonly [string, string])[] = [
    ["PipeName", "gamebuddy-stardew-someone-elses-pipe"],
    ["BridgeToken", "someone-elses-token"],
    ["SaveId", "another-save"],
    ["WorldId", "another-world"],
    ["PlayerId", "123456789012345678"],
    ["CompanionId", "someone-elses-companion"],
  ];
  for (const [key, replacement] of replacements) {
    const fixture = await prepareLaunchedAiClientFixture();
    const transactionDirectory = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).transactionDirectory;
    const configPath = join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json");
    const document = modWrittenAiClientConfig(await readFile(configPath, "utf8"));
    document[key] = replacement;
    await writeFile(configPath, JSON.stringify(document));

    let callbacks = 0;
    await assert.rejects(
      () =>
        fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () => {
          callbacks += 1;
          return Object.freeze({ close: () => undefined });
        }),
      /stardew_ai_client_bridge_config_mismatch/,
    );
    assert.equal(callbacks, 0, `${key} was accepted`);
  }
});

/**
 * The document the Mod's own `Helper.WriteConfig` leaves: the Host's values, every
 * member of the Mod's config class, and no `ActionPolicyVersion` (the Mod's class
 * does not carry it). Derived from the document the composer staged, so the two
 * writers cannot drift here without this fixture changing.
 */
function modWrittenAiClientConfig(staged: string): Record<string, unknown> {
  const { ActionPolicyVersion: _hostOnlyKey, ...authored } = JSON.parse(staged) as Record<string, unknown>;
  return {
    ...authored,
    WindowMode: "visible",
    NativeLocalPlayerFixture: null,
    FarmhandProvisioningProbe: null,
    SleepModalProbe: null,
    SleepLifecycle: null,
    HostFarmhandProvisioning: null,
    HostAutomation: null,
    WorldCreation: null,
    ExperimentalActions: [],
  };
}

test("materialized AI Client spawn and probe failures consume the exact AI launch authority", async () => {
  for (const mode of ["spawn", "probe"] as const) {
    const attempted: SpawnCall[] = [];
    const fixture = await prepareMaterializedAiClientFixture({
      spawn: (executable, args, options) => {
        attempted.push({
          executable,
          args: [...args],
          cwd: options.cwd,
          environmentGeneration: options.env.GAMEBUDDY_STARDEW_LAUNCH_GENERATION,
        });
        if (mode === "spawn") throw new Error("materialized_ai_client_spawn_failed");
        return Object.freeze({ pid: 4321, kill: () => true });
      },
      ...(mode === "probe" ? { probe: () => null } : {}),
    });
    const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
    // `assert.rejects` is the falsifier the capture-and-match this replaces was imitating: a launch that RESOLVED left a
    // ready AI Client owned by nobody, and the capture reported that as `String(undefined)` failing a regex rather than
    // as the launch that should have been refused.
    await assert.rejects(
      () => fixture.testCore.launchMaterializedAiClient(fixture.owner, installation),
      mode === "spawn" ? /materialized_ai_client_spawn_failed/u : /probe_failed_no_process/u,
    );
    assert.equal(attempted.length, 1);
    assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "idle" });
    const retry = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
    await assert.rejects(
      () => fixture.testCore.launchMaterializedAiClient(fixture.owner, retry),
      /stardew_ai_client_launch_not_available/,
    );
    assert.equal(attempted.length, 1);
  }
});

test("private Farmhand Bridge connection binds exact scope and generation once", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let observed: unknown;
  const first = fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, async (connection) => {
    observed = connection;
    await gate;
    return Object.freeze({ close: () => undefined });
  });

  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
        Object.freeze({ close: () => undefined }),
      ),
    /stardew_farmhand_bridge_connection_not_available/,
  );
  release();
  assert.equal(typeof (await first).close, "function");
  assert.deepEqual(observed, {
    scope: {
      integrationId: "stardew",
      saveId: "save-attachment-factory",
      worldId: "world-attachment-factory",
      playerId: "12345",
      companionId: "companion-1",
    },
    pipeName: "gamebuddy-stardew-test-bridge",
    token: "test-bridge-token-0123456789",
    launchGeneration: "generation-1",
  });
  assert.equal(Object.isFrozen(observed), true);
  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
        Object.freeze({ close: () => undefined }),
      ),
    /stardew_farmhand_bridge_connection_not_available/,
  );
});

test("private Farmhand Bridge connection retries only callback-local transient failure", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  let attempts = 0;
  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () => {
        attempts += 1;
        throw new Error("pipe_not_ready");
      }),
    /pipe_not_ready/,
  );
  const connected = await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () => {
    attempts += 1;
    return Object.freeze({ close: () => undefined });
  });
  assert.equal(typeof connected.close, "function");
  assert.equal(attempts, 2);
});

test("private Farmhand Bridge connection awaits async cleanup when AI stops after callback", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  let releaseClose!: () => void;
  const closeGate = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  let signalCloseEntered!: () => void;
  const closeEntered = new Promise<void>((resolve) => {
    signalCloseEntered = resolve;
  });
  let settled = false;
  const consuming = fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () => {
    fixture.testCore.composition.aiClientProcessOwner.stopOwnedAiClient();
    return Object.freeze({
      close: async () => {
        signalCloseEntered();
        await closeGate;
      },
    });
  });
  void consuming
    .finally(() => {
      settled = true;
    })
    .catch(() => undefined);
  await Promise.race([
    closeEntered,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("async_close_not_entered")), 5_000)),
  ]);
  try {
    assert.equal(settled, false);
  } finally {
    releaseClose();
  }
  await assert.rejects(consuming, /stardew_farmhand_bridge_ai_client_not_awaiting_attestation/);
  assert.equal(settled, true);
});

test("private Farmhand Bridge connection rejects wrong owner, tamper, and stopped AI before callback", async () => {
  const left = await prepareLaunchedAiClientFixture();
  const right = await prepareLaunchedAiClientFixture();
  let callbacks = 0;
  await assert.rejects(
    () =>
      consumeOwnedFarmhandBridgeConnectionForTesting(
        left.owner,
        () => {
          callbacks += 1;
          return Object.freeze({ close: () => undefined });
        },
        right.harness.composition,
      ),
    /stardew_owned_player_host_bootstrap_owner_not_registered/,
  );

  const transactionDirectory = left.testCore.bindOwnedPlayerHostPhaseAOwner(left.owner).transactionDirectory;
  await writeFile(
    join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json"),
    JSON.stringify({ EnableLocalBridge: false }),
  );
  await assert.rejects(
    () =>
      left.testCore.consumeOwnedFarmhandBridgeConnection(left.owner, () => {
        callbacks += 1;
        return Object.freeze({ close: () => undefined });
      }),
    /stardew_ai_client_bridge_config_mismatch/,
  );
  assert.equal(callbacks, 0);

  right.testCore.composition.aiClientProcessOwner.stopOwnedAiClient();
  await assert.rejects(
    () =>
      right.testCore.consumeOwnedFarmhandBridgeConnection(right.owner, () => {
        callbacks += 1;
        return Object.freeze({ close: () => undefined });
      }),
    /stardew_farmhand_bridge_ai_client_not_awaiting_attestation/,
  );
  assert.equal(callbacks, 0);
});

test("fresh Farmhand activation re-arms the one-shot authority with a fresh durable generation per activation", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  const ownerView = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner);
  const ownerPath = join(ownerView.transactionDirectory, "owner.json");

  // Initial activation: launch generation 1 and one bridge connection.
  let firstGeneration: string | undefined;
  await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, (connection) => {
    firstGeneration = connection.launchGeneration;
    return Object.freeze({ close: () => undefined });
  });
  assert.equal(firstGeneration, "generation-1");
  assert.equal(fixture.harness.spawnCalls[0]!.environmentGeneration, "generation-1");
  assert.deepEqual(ownerView.record.aiClient.launchGeneration, "generation-1");
  assert.equal(JSON.parse(await readFile(ownerPath, "utf8")).aiClient.launchGeneration, "generation-1");

  // The one-shot connection stays consumed until a fresh activation is armed.
  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
        Object.freeze({ close: () => undefined }),
      ),
    /stardew_farmhand_bridge_connection_not_available/,
  );

  // First fresh activation: the ended AI is stopped, generation 2 is reserved
  // and durably rotated, and both per-activation states re-arm.
  const prepared = await fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner);
  assert.deepEqual(prepared, { launchGeneration: "generation-2" });
  assert.deepEqual(ownerView.record.aiClient.launchGeneration, "generation-2");
  assert.equal(JSON.parse(await readFile(ownerPath, "utf8")).aiClient.launchGeneration, "generation-2");
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "ai_client_launch_pending",
  });
  assert.deepEqual(fixture.harness.killCalls, [4321]);

  // An armed activation cannot be re-armed before its fresh launch/consume ran.
  await assert.rejects(
    () => fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner),
    /stardew_farmhand_bridge_connection_not_available/,
  );

  // Fresh launch under the new reservation, then the re-armed connection
  // consume binds the fresh generation end-to-end.
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const launch = await fixture.testCore.launchMaterializedAiClient(fixture.owner, installation);
  assert.deepEqual(launch, { status: { kind: "awaiting_ai_client_attestation" } });
  assert.equal(fixture.harness.spawnCalls[1]!.environmentGeneration, "generation-2");
  let secondGeneration: string | undefined;
  await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, (connection) => {
    secondGeneration = connection.launchGeneration;
    return Object.freeze({ close: () => undefined });
  });
  assert.equal(secondGeneration, "generation-2");
  assert.equal(fixture.harness.spawnCalls.length, 2);

  // The machine is per-activation: a second fresh activation repeats the cycle
  // with a third generation and never reuses the second activation's objects.
  const second = await fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner);
  assert.deepEqual(second, { launchGeneration: "generation-3" });
  assert.deepEqual(ownerView.record.aiClient.launchGeneration, "generation-3");
  assert.equal(JSON.parse(await readFile(ownerPath, "utf8")).aiClient.launchGeneration, "generation-3");
  assert.deepEqual(fixture.harness.killCalls, [4321, 4321]);
});

test("fresh Farmhand activation refuses to arm without an ended activation and abandon restores the consumed base", async () => {
  // A never-consumed (or in-flight) activation cannot be superseded.
  const neverEnded = await prepareMaterializedAiClientFixture();
  await assert.rejects(
    () => neverEnded.testCore.prepareFreshFarmhandAiClientActivation(neverEnded.owner),
    /stardew_farmhand_bridge_connection_not_available/,
  );

  const fixture = await prepareLaunchedAiClientFixture();
  await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
    Object.freeze({ close: () => undefined }),
  );

  const armed = await fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner);
  assert.deepEqual(armed, { launchGeneration: "generation-2" });
  // An abandoned fresh activation returns to the fully consumed base so a
  // later resume can prepare again.
  await fixture.testCore.abandonFarmhandAiClientActivation(fixture.owner);
  assert.deepEqual(fixture.testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_stopped" });
  const record = fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record;
  assert.deepEqual(record.aiClient.launchGeneration, "generation-2");
  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
        Object.freeze({ close: () => undefined }),
      ),
    /stardew_farmhand_bridge_connection_not_available/,
  );
  const rearmed = await fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner);
  assert.deepEqual(rearmed, { launchGeneration: "generation-3" });
  assert.deepEqual(
    fixture.testCore.bindOwnedPlayerHostPhaseAOwner(fixture.owner).record.aiClient.launchGeneration,
    "generation-3",
  );
  await fixture.testCore.abandonFarmhandAiClientActivation(fixture.owner);
});

/**
 * The one message text `stardew_farmhand_bridge_connection_not_available` is
 * reported by two different probes, and each Host-side reader classifies its own
 * reading of it: the connection consume is read as "this attach cannot be built
 * here", the fresh-activation arm as "the previous activation never ended". The
 * shared typed identity from the platform contract is what keeps those two
 * readings independent of the text, so every site reporting the code must carry
 * it -- including the consume refusal, whose reader still matches the text today
 * and would silently stop deferring a resume attach if the class here were ever
 * replaced by a plain Error.
 */
test("a host world that advertises no cabin leaves the AI-client launch reservation unconsumed", async () => {
  // The gate the bridge session never opens onto: the AI client is launched only
  // after a confirmed cabin handoff, and a handoff exists only for a cabin the
  // live advertisement actually carries. A world created without its native
  // co-op cabin layout advertises none, so no selection can exist, no manifest
  // admission can be consumed, and the AI client's one-shot `launch_reserved`
  // generation stays exactly where the durable owner record left it.
  const playerHostGeneration = "cabinless-player-generation";
  const aiClientGeneration = "cabinless-ai-generation";
  const companionId = "cabinless-companion";
  const packageSource = await createStageBPackage();
  const harness = createHarness({
    launchGenerations: [aiClientGeneration],
    playerHostLaunchGenerations: [playerHostGeneration],
    staging: stageCStaging(packageSource),
  });
  const testCore = createStardewPrivateBootstrapCompositionForTesting(harness.dependencies);
  const root = await createRoot("gamebuddy-cabinless-host-");
  const triple = mintOwnedTriple(testCore.composition, { playerId: "cabinless-player", companionId });
  const owner = await testCore.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);

  const ownerView = testCore.bindOwnedPlayerHostPhaseAOwner(owner);
  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const launchResult = await testCore.launchStagedPlayerHost(owner, installation);
  assert.deepEqual(launchResult, {
    status: { kind: "awaiting_player_host_attestation" },
    modsRoot: { kind: "empty", reason: "player_mods_root_absent" },
  });

  const sessionDirectory = join(ownerView.transactionDirectory, "session");
  const sessionToken = "session-secret-stagec-012345";
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, "stardew-session.json"),
    JSON.stringify(signedAttachmentSession(sessionToken, playerHostGeneration, [])),
  );

  const coordinator = testCore.createOwnedPlayerHostManifestHandoffCoordinator();
  assert.deepEqual(await coordinator.list(owner), []);
  // No cabin can be selected, so the only door to the AI-client profile
  // materialization and its launch stays shut.
  await assert.rejects(() => coordinator.select(owner, "cabin-attachment-factory"), /cabin_missing/);
  assert.deepEqual(ownerView.record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: aiClientGeneration,
  });
  assert.deepEqual(testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(harness.spawnCalls, []);
  assert.equal((await readdir(sessionDirectory)).includes("stardew-attachment-request.json"), false);
  assert.equal((await readdir(sessionDirectory)).includes("stardew-farmhand-manifest.json"), false);
});

test("both Farmhand Bridge connection refusals carry the platform contract's typed identity", async () => {
  const fixture = await prepareLaunchedAiClientFixture();
  // (a) Arming a fresh activation is refused because no activation ended yet.
  await assert.rejects(
    () => fixture.testCore.prepareFreshFarmhandAiClientActivation(fixture.owner),
    (error: unknown) => error instanceof FarmhandBridgeConnectionNotAvailableError,
  );
  // (b) Consuming the bridge connection is refused once the one-shot connection
  // was consumed by the first activation.
  const consumed = await fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
    Object.freeze({ close: () => undefined }),
  );
  assert.equal(typeof consumed.close, "function");
  await assert.rejects(
    () =>
      fixture.testCore.consumeOwnedFarmhandBridgeConnection(fixture.owner, () =>
        Object.freeze({ close: () => undefined }),
      ),
    (error: unknown) => error instanceof FarmhandBridgeConnectionNotAvailableError,
  );
});

test("connected no-live C1 composition privately provisions Bridge scope before exact AI launch", async () => {
  const playerHostGeneration = "connected-player-generation";
  const aiClientGeneration = "connected-ai-generation";
  const companionId = "connected-companion";
  const packageSource = await createStageBPackage();
  const harness = createHarness({
    launchGenerations: [aiClientGeneration],
    playerHostLaunchGenerations: [playerHostGeneration],
    staging: stageCStaging(packageSource),
  });
  const testCore = createStardewPrivateBootstrapCompositionForTesting(harness.dependencies);
  const root = await createRoot("gamebuddy-connected-c1-");
  const triple = mintOwnedTriple(testCore.composition, {
    playerId: "connected-player",
    companionId,
  });
  const owner = await testCore.composition.reserveOwnedPlayerHostBootstrap(
    root,
    triple.claim,
    triple.playerHostReservation,
    triple.aiClientReservation,
  );
  await createStageBTestHarness({
    recheck: async () => undefined,
    verifyPackage: async () => undefined,
  }).bindOwnedPlayerHostBootstrap(owner);

  const ownerView = testCore.bindOwnedPlayerHostPhaseAOwner(owner);
  assert.deepEqual(ownerView.record.playerHost, {
    kind: "launch_reserved",
    launchGeneration: playerHostGeneration,
  });
  assert.deepEqual(ownerView.record.aiClient, {
    kind: "launch_reserved",
    launchGeneration: aiClientGeneration,
  });
  assert.equal(ownerView.hasPrivateMaterial(), true);
  assert.deepEqual(testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });

  const installation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const launchResult = await testCore.launchStagedPlayerHost(owner, installation);
  assert.deepEqual(launchResult, {
    status: { kind: "awaiting_player_host_attestation" },
    modsRoot: { kind: "empty", reason: "player_mods_root_absent" },
  });
  assert.equal(harness.playerHostSpawnCalls.length, 1);
  assert.equal(harness.playerHostSpawnCalls[0]?.environmentGeneration, playerHostGeneration);
  assert.deepEqual(testCore.composition.playerHostProcessOwner.readStatus(), {
    kind: "awaiting_player_host_attestation",
  });
  assert.deepEqual(testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(harness.spawnCalls, []);

  const transactionDirectory = ownerView.transactionDirectory;
  const sessionDirectory = join(transactionDirectory, "session");
  const sessionToken = "session-secret-stagec-012345";
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, "stardew-session.json"),
    JSON.stringify(signedAttachmentSession(sessionToken, playerHostGeneration)),
  );

  const coordinator = testCore.createOwnedPlayerHostManifestHandoffCoordinator();
  const selection = await coordinator.select(owner, "cabin-attachment-factory");
  assertFieldlessFrozen(selection);
  const admissionPending = coordinator.confirmAndAdmit(selection, { confirmed: true });
  const request = await waitForPublishedAttachmentRequest(sessionDirectory);
  const requestId = request.requestId as string;
  assert.equal(request.companionId, companionId);
  assert.equal(request.cabinId, "cabin-attachment-factory");
  assert.equal(request.endpoint, undefined);

  await writeFile(
    join(sessionDirectory, "stardew-attachment-response.json"),
    JSON.stringify(
      signedAttachmentValue(
        {
          schemaVersion: 1,
          requestId,
          state: "ready",
          reasonCode: "manifest_issued",
          updatedAtUnixMs: 2_100,
          manifestPath: "stardew-farmhand-manifest.json",
          signature: "",
        },
        sessionToken,
      ),
    ),
  );
  await writeFile(
    join(sessionDirectory, "stardew-farmhand-manifest.json"),
    JSON.stringify(
      manifestForAttachment({
        token: sessionToken,
        requestId,
        saveId: "save-attachment-factory",
        worldId: "world-attachment-factory",
        nonce: "nonce-attachment-factory",
        companionId,
      }),
    ),
  );
  const admission = await admissionPending;
  assertFieldlessFrozen(admission);

  const publicProjection = JSON.stringify({
    launchResult,
    selection,
    admission,
    playerHostStatus: testCore.composition.playerHostProcessOwner.readStatus(),
    aiClientStatus: testCore.composition.aiClientProcessOwner.readStatus(),
  });
  for (const forbidden of [
    "BridgeToken",
    "PipeName",
    "EnableLocalBridge",
    "SessionToken",
    "SessionDirectory",
    "ManifestPath",
    "publicSecret",
    "ready",
    "connected",
    "generation",
    playerHostGeneration,
    aiClientGeneration,
    sessionToken,
    transactionDirectory,
  ]) {
    assert.equal(publicProjection.includes(forbidden), false, forbidden);
  }

  await testCore.materializeAiClientProfileAfterManifestAdmission(owner, admission);
  assert.deepEqual(testCore.composition.aiClientProcessOwner.readStatus(), { kind: "ai_client_launch_pending" });
  assert.deepEqual(harness.spawnCalls, []);
  assert.deepEqual(harness.playerHostSpawnCalls[0]?.environmentGeneration, playerHostGeneration);

  const aiInstallation = await admitForStageC([admissionChain(), admissionChain(), admissionChain()]);
  const aiLaunchResult = await testCore.launchMaterializedAiClient(owner, aiInstallation);
  assert.deepEqual(aiLaunchResult, { status: { kind: "awaiting_ai_client_attestation" } });
  assert.deepEqual(testCore.composition.aiClientProcessOwner.readStatus(), {
    kind: "awaiting_ai_client_attestation",
  });
  assert.equal(harness.spawnCalls.length, 1);
  const aiSpawn = harness.spawnCalls[0] as SpawnCall | undefined;
  assert.ok(aiSpawn);
  assert.equal(aiSpawn.executable, admissionExecutable);
  assert.equal(aiSpawn.cwd, admissionCandidate);
  assert.deepEqual(aiSpawn.args, ["--mods-path", join(transactionDirectory, "ai-client", "Mods")]);
  assert.equal(aiSpawn.environmentGeneration, aiClientGeneration);

  const hostConfig = await readFile(
    join(transactionDirectory, "player-host", "Mods", "GameBuddy", "config.json"),
    "utf8",
  );
  const aiConfigPath = join(transactionDirectory, "ai-client", "Mods", "GameBuddy", "config.json");
  const aiConfig = JSON.parse(await readFile(aiConfigPath, "utf8")) as Record<string, unknown>;
  assert.deepEqual(aiConfig, {
    EnableLocalBridge: true,
    PipeName: "gamebuddy-stardew-test-bridge",
    BridgeToken: "test-bridge-token-0123456789",
    SaveId: "save-attachment-factory",
    WorldId: "world-attachment-factory",
    PlayerId: "12345",
    CompanionId: companionId,
    ActionPolicyVersion: 1,
    DeniedActions: [],
    DeniedActionFamilies: [],
    AdvanceDayMinimumOnlineFarmers: 1,
    FarmhandProvisioner: {
      Enable: true,
      ManifestPath: join(sessionDirectory, "stardew-farmhand-manifest.json"),
      SessionToken: sessionToken,
      IntegrationVersion: "0.1.0",
      TimeoutSeconds: 45,
    },
  });
  assert.equal(hostConfig.includes("BridgeToken"), false);
  assert.equal(hostConfig.includes("PipeName"), false);
  assert.equal(hostConfig.includes("EnableLocalBridge"), false);
});

/**
 * One stub of the OS boundary: the reconcile only ever learns about the Guardian's
 * objects through the injected probe, so a test states the OS answer it wants and
 * nothing about the reconcile changes.
 */
function guardianObjectProbe(
  playerJob: StardewGuardianNamedObjectAnswer,
  lease: StardewGuardianNamedObjectAnswer,
): StardewGuardianNamedObjectProbe {
  return async () => ({ playerJob, lease });
}

/** One ready registration in a fresh root, with no attempt bound yet. */
async function publishReadyRegistration(root: string): Promise<void> {
  await publishStardewInstallationRegistration(root, null, {
    schema: "gamebuddy-stardew-installation-registration/v1",
    binding: { rootLayoutVersion: 1 },
    revision: 1,
    state: "ready",
    locator: "C:\\Games\\Stardew Valley",
    activeAttempt: null,
    instanceGeneration: 0,
  });
}

/** One bounded activation reservation: the production prepare-and-bind seam. */
function activationClaim(harness: ReturnType<typeof createHarness>, browserSessionId: string) {
  return harness.composition.broker
    .confirm({ playerId: "player-1", companionId: "companion-1", browserSessionId, expiresAtMs: 5_000 })
    .consume(browserSessionId);
}

/**
 * The state every ordinary close and every crash leaves behind: an attempt whose
 * owner record reached a terminal state while the registration's pointer stayed
 * bound, because only the explicit endgame's Guardian settlement releases it.
 */
async function heldTerminalAttempt(
  harness: ReturnType<typeof createHarness>,
  root: string,
): Promise<Readonly<{ bootstrapCorrelation: string }>> {
  await publishReadyRegistration(root);
  const owner = await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(
    root,
    activationClaim(harness, "browser-held"),
  );
  const bound = (await readStardewInstallationRegistration(root))?.activeAttempt?.bootstrapCorrelation;
  assert.equal(typeof bound, "string", "the activation reservation binds the pointer to this attempt");
  const bootstrapCorrelation = bound as string;
  await harness.testCore.settleOwnedPlayerHostToContainedForTesting(owner, ["playerHost", "aiClient"]);
  assert.equal(
    (await readStardewInstallationRegistration(root))?.activeAttempt?.bootstrapCorrelation,
    bootstrapCorrelation,
    "the settlement proof is minted but NOT consumed: the pointer stays bound",
  );
  return { bootstrapCorrelation };
}

/**
 * The next Host boot: a fresh composition over the same durable root. A real
 * second launch is a new process, so it owns fresh role reservations; reusing the
 * first harness would refuse on its own in-process reservation before the
 * registration is ever read.
 */
async function nextLaunch(root: string): Promise<unknown> {
  const next = createHarness({ bootstrapIds: ["bootstrap-2"] });
  return await next.testCore.reserveOwnedPlayerHostBootstrapForActivation(root, activationClaim(next, "browser-next"));
}

/**
 * The state a crash leaves behind: the registration pointer bound to an attempt
 * whose owner record never reached a terminal, because the process that would have
 * driven it there died first.
 */
async function heldCrashedAttempt(
  harness: ReturnType<typeof createHarness>,
  root: string,
): Promise<Readonly<{ bootstrapCorrelation: string; recordPath: string }>> {
  await publishReadyRegistration(root);
  await harness.testCore.reserveOwnedPlayerHostBootstrapForActivation(
    root,
    activationClaim(harness, "browser-crashed"),
  );
  const bound = (await readStardewInstallationRegistration(root))?.activeAttempt?.bootstrapCorrelation;
  assert.equal(typeof bound, "string", "the activation reservation binds the pointer to this attempt");
  const bootstrapCorrelation = bound as string;
  return { bootstrapCorrelation, recordPath: ownerPath(root, bootstrapCorrelation) };
}

/** The durable record as persisted, so a test reads the record itself and not a projection of it. */
async function readPersistedOwner(recordPath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(recordPath, "utf8")) as Record<string, unknown>;
}

test("a crashed attempt the OS proves gone is finalised to the AI-side terminal at boot, and the next launch is admitted", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const crashed = await heldCrashedAttempt(harness, root);
  const crashedRecord = await readPersistedOwner(crashed.recordPath);
  assert.deepEqual(
    {
      state: crashedRecord.state,
      playerHost: crashedRecord.playerHostState,
      aiClient: crashedRecord.aiClientState,
      recovery: crashedRecord.recoveryInstanceId,
    },
    { state: "reserved", playerHost: "reserved", aiClient: "reserved", recovery: null },
    "a crash leaves the record exactly reserved: no role, and no recovery actor to adopt",
  );

  // The negative half, on that same crashed shape and through the same production
  // seam the boot path uses. `contained` requires BOTH roles contained, so the
  // durable engine refuses to construct it from this evidence at all: the only
  // terminal this path may write is the AI-side one, and no role CAS is ever run
  // to invent the containment a `contained` record would have to claim.
  const refusedRoot = await createRoot();
  const refused = await heldCrashedAttempt(createHarness(), refusedRoot);
  const opened = await productionCore.openRecoverableStardewBootstrapOwner({
    transactionRoot: refusedRoot,
    bootstrapFacts: {
      bootstrapId: refused.bootstrapCorrelation,
      playerId: "player-1",
      companionId: "companion-1",
    },
  });
  await opened.transitions.beginRecovery("recovery-contained-refused");
  await assert.rejects(
    opened.transitions.finalizeRecoveredContained("recovery-contained-refused"),
    /stardew_bootstrap_owner_transition_invalid/u,
    "the player role is never written `contained` on this path: the terminal that needs it is refused here",
  );

  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("not_found", "not_found"),
  );

  assert.deepEqual(report, {
    examined: 1,
    released: 0,
    finalised: 1,
    records: [
      {
        bootstrapCorrelation: crashed.bootstrapCorrelation,
        outcome: "finalised",
        finalisation: "ai_settled_player_preserved",
      },
    ],
  });
  const released = await readStardewInstallationRegistration(root);
  assert.equal(released?.activeAttempt, null);
  assert.equal(released?.revision, 3);
  await assert.rejects(
    readFile(crashed.recordPath, "utf8"),
    /ENOENT/u,
    "the closed-out attempt consumes its own transaction record, so nothing is left to find",
  );

  // A second boot has nothing left to do: the attempt it finalised is gone from
  // disk, so it is not examined, not released and not finalised again.
  assert.deepEqual(
    await harness.testCore.reconcileHeldBootstrapRegistration(root, guardianObjectProbe("not_found", "not_found")),
    { examined: 0, released: 0, finalised: 0, records: [] },
  );

  // The point of finalising at boot: the next ordinary launch is admitted instead
  // of being refused forever after one crash.
  await nextLaunch(root);
  const admitted = (await readStardewInstallationRegistration(root))?.activeAttempt?.bootstrapCorrelation;
  assert.equal(typeof admitted, "string", "the next launch bound its own attempt");
  assert.notEqual(admitted, crashed.bootstrapCorrelation);
});

test("a crashed attempt whose Guardian-owned objects still exist is never finalised, and the next launch is refused by name", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const crashed = await heldCrashedAttempt(harness, root);
  const before = await readFile(crashed.recordPath, "utf8");

  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("opened", "opened"),
  );

  assert.deepEqual(report, {
    examined: 1,
    released: 0,
    finalised: 0,
    records: [
      {
        bootstrapCorrelation: crashed.bootstrapCorrelation,
        outcome: "kept_objects_present",
        finalisation: null,
      },
    ],
  });
  assert.equal(await readFile(crashed.recordPath, "utf8"), before, "a live attempt's record is not written at all");
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: crashed.bootstrapCorrelation,
  });
  await assert.rejects(nextLaunch(root), /stardew_bootstrap_registration_held/u);
});

test("a presence answer that is not a measurement leaves a crashed attempt untouched and is named", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const crashed = await heldCrashedAttempt(harness, root);
  const before = await readFile(crashed.recordPath, "utf8");

  // ACCESS_DENIED on the Job and a genuinely absent lease: the Job may still own
  // the player's world, so one absent object proves nothing.
  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("unclassified", "not_found"),
  );

  assert.deepEqual(report, {
    examined: 1,
    released: 0,
    finalised: 0,
    records: [
      {
        bootstrapCorrelation: crashed.bootstrapCorrelation,
        outcome: "kept_presence_unverifiable",
        finalisation: null,
      },
    ],
  });
  assert.equal(await readFile(crashed.recordPath, "utf8"), before, "an unprovable attempt is left exactly as it was");
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: crashed.bootstrapCorrelation,
  });
  await assert.rejects(nextLaunch(root), /stardew_bootstrap_registration_held/u);
});

test("a crash that left one role contained is quarantined by the finaliser's own closure, and the pointer is still freed in that boot", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const crashed = await heldCrashedAttempt(harness, root);
  // The residue of a controlled close that never finished: the player role was
  // already contained by that close, the AI role never was, and the attempt died in
  // `closing`. The AI-side terminal is unreachable from here, which is exactly the
  // case its own failure closure owns.
  const persisted = await readPersistedOwner(crashed.recordPath);
  await writeFile(
    crashed.recordPath,
    `${JSON.stringify({
      ...persisted,
      ownerRecordRevision: 2,
      state: "closing",
      guardianState: "closing",
      playerHostState: "contained",
      aiClientState: "closing",
    })}\n`,
    "utf8",
  );

  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("not_found", "not_found"),
  );

  assert.equal(report.examined, 1);
  assert.equal(report.finalised, 1);
  assert.equal(report.released, 0);
  assert.equal(report.records[0]?.outcome, "finalised");
  assert.match(
    String(report.records[0]?.finalisation),
    /^quarantined:stardew_bootstrap_owner_recovery_finalize_failed\/stardew_bootstrap_owner_transition_invalid$/u,
    "the report names the terminal it used AND the reason that pushed the attempt into it",
  );
  // Quarantine is a terminal, so the player is freed in this same boot rather than
  // waiting for a second one.
  assert.equal((await readStardewInstallationRegistration(root))?.activeAttempt, null);

  // This pass added no containment, and its record says so: the player role is
  // `contained` only because the EARLIER close recorded it, and the AI role is
  // `quarantined`, never `contained`. A `quarantined` attempt keeps its declared
  // residue, which is why the record is still here to be read.
  const after = await readPersistedOwner(crashed.recordPath);
  assert.deepEqual(
    {
      state: after.state,
      guardian: after.guardianState,
      playerHost: after.playerHostState,
      aiClient: after.aiClientState,
      recovery: after.recoveryInstanceId,
      cleanup: after.cleanupDisposition,
    },
    {
      state: "quarantined",
      guardian: "quarantined",
      playerHost: "contained",
      aiClient: "quarantined",
      recovery: null,
      cleanup: "retry_required",
    },
  );
});

test("a held terminal pointer is released once the OS proves both Guardian-owned objects gone, and the next launch is admitted", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const held = await heldTerminalAttempt(harness, root);

  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("not_found", "not_found"),
  );

  assert.deepEqual(report, {
    examined: 1,
    released: 1,
    finalised: 0,
    records: [{ bootstrapCorrelation: held.bootstrapCorrelation, outcome: "released", finalisation: null }],
  });
  const released = await readStardewInstallationRegistration(root);
  assert.equal(released?.activeAttempt, null);
  assert.equal(released?.revision, 3);

  // The point of the release: the next ordinary launch is admitted instead of
  // being refused forever after one ordinary close.
  await nextLaunch(root);
  const admitted = (await readStardewInstallationRegistration(root))?.activeAttempt?.bootstrapCorrelation;
  assert.equal(typeof admitted, "string", "the next launch bound its own attempt");
  assert.notEqual(admitted, held.bootstrapCorrelation);
});

test("a held terminal pointer stays bound while the Guardian-owned objects exist, and the next launch is refused by name", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const held = await heldTerminalAttempt(harness, root);

  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("opened", "opened"),
  );

  assert.deepEqual(report, {
    examined: 1,
    released: 0,
    finalised: 0,
    records: [{ bootstrapCorrelation: held.bootstrapCorrelation, outcome: "kept_objects_present", finalisation: null }],
  });
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: held.bootstrapCorrelation,
  });
  await assert.rejects(nextLaunch(root), /stardew_bootstrap_registration_held/u);
});

test("a Guardian object that exists but cannot be opened releases nothing and is named", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const held = await heldTerminalAttempt(harness, root);

  // ACCESS_DENIED on the Job and a genuinely absent lease: the Job may still own
  // the player's world, so one absent object proves nothing.
  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("unclassified", "not_found"),
  );

  assert.deepEqual(report.records, [
    { bootstrapCorrelation: held.bootstrapCorrelation, outcome: "kept_presence_unverifiable", finalisation: null },
  ]);
  assert.equal(report.released, 0);
  assert.equal(report.finalised, 0);
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: held.bootstrapCorrelation,
  });
  await assert.rejects(nextLaunch(root), /stardew_bootstrap_registration_held/u);
});

test("a probe that could not run is named as such and still refuses the next launch", async () => {
  const harness = createHarness();
  const root = await createRoot();
  const held = await heldTerminalAttempt(harness, root);

  // A Host whose measurement vehicle cannot run - a blocked in-box `csc.exe` behind
  // PowerShell 5.1's `Add-Type`, a policy that forbids the interpreter - says nothing
  // about the two objects, so nothing may be released. It is reported by its own name,
  // because "we could not check" and "the objects are still there" ask the player for
  // different things even though both refuse the next launch.
  const report = await harness.testCore.reconcileHeldBootstrapRegistration(root, async () => {
    throw new Error("windows_guardian_object_probe_unavailable");
  });

  assert.deepEqual(report.records, [
    { bootstrapCorrelation: held.bootstrapCorrelation, outcome: "kept_probe_unavailable", finalisation: null },
  ]);
  assert.equal(report.released, 0);
  assert.equal(report.finalised, 0);
  assert.deepEqual((await readStardewInstallationRegistration(root))?.activeAttempt, {
    bootstrapCorrelation: held.bootstrapCorrelation,
  });
  await assert.rejects(nextLaunch(root), /stardew_bootstrap_registration_held/u);
});

test("an empty root reports a counted zero, and a pointer that names no record is nothing to do", async () => {
  const harness = createHarness();
  assert.deepEqual(
    await harness.testCore.reconcileHeldBootstrapRegistration(
      await createRoot(),
      guardianObjectProbe("not_found", "not_found"),
    ),
    { examined: 0, released: 0, finalised: 0, records: [] },
  );

  // A record that exists but is not the bound attempt: the pass reports it and
  // touches nothing, because the registration's pointer does not name it.
  const root = await createRoot();
  await reserveFresh(harness, root);
  await publishReadyRegistration(root);
  const report = await harness.testCore.reconcileHeldBootstrapRegistration(
    root,
    guardianObjectProbe("not_found", "not_found"),
  );
  assert.equal(report.examined, 1);
  assert.equal(report.released, 0);
  assert.equal(report.finalised, 0);
  assert.equal(report.records[0]?.outcome, "kept_not_bound");
});
