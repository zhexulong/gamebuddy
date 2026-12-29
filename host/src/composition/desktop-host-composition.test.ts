import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readSourceShape } from "../test-support/source-shape.test-support.js";

import {
  createDesktopPrivateHostComposition,
  prepareDesktopHostLaunch,
  type DesktopHostCompositionChild,
  type DesktopPrivateHostComposition,
  type DesktopRootLayoutCapability,
} from "./desktop-host-composition.js";
import type { HostDeploymentManifest } from "../deployment-manifest.js";
import type { GameExtensionHostBinding } from "../extension-host.js";

const rootLayoutCapability = Object.freeze({}) as DesktopRootLayoutCapability;

type Assert<T extends true> = T;
type HasExactKeys<T, TKeys extends PropertyKey> = Exclude<keyof T, TKeys> extends never
  ? Exclude<TKeys, keyof T> extends never
    ? true
    : false
  : false;
type DesktopPrivateHostCompositionHasOnlyLifecycle = Assert<HasExactKeys<DesktopPrivateHostComposition, "close">>;
// The compile-time facade assertion above is only meaningful if it is
// evaluated; this binding keeps it in the emitted type check.
const facadeHasOnlyLifecycle: DesktopPrivateHostCompositionHasOnlyLifecycle = true;

test("desktop product composition builds the Stardew player-launched target and presentation through the shared authority", async () => {
  const sourcePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "src",
    "composition",
    "desktop-host-composition.ts",
  );
  const { shape: source } = readSourceShape(sourcePath);
  assert.match(source, /createPlayerLaunchedCompanionTarget\(\{[\s\S]*?game: shared\.game,/);
  assert.match(source, /createPlayerLaunchedGamePresentation\(\{[\s\S]*?readState: target\.readPresentationState,/);
  assert.match(source, /new PlayerLaunchedCompanionSessionService\(\{ sessionRoot, target \}\)/);
  assert.match(
    source,
    /startPlayerLaunchedCompanionPipeServer\(service, \{\s*discoveryPath: playerLaunchedDiscoveryPath\(input\.manifest\.runtimeRoot\),\s*\}\)/,
  );
  assert.doesNotMatch(source, /createStardewProductionLifecycleCoordinator\(/);
  assert.doesNotMatch(
    source,
    /createDesktopGuardianGameRuntimePlatform|createStardewPlayerHostRuntimeLaunchCollaboratorFactory/,
  );
  assert.doesNotMatch(source, /createLifecycleCoordinator\(|getProvider\("stardew"\)/);
  assert.doesNotMatch(source, /StardewBootstrapGuardianOwnerFactory|stardewBootstrapGuardianOwnerFactory/);
  assert.doesNotMatch(source, /createStardewBootstrapGuardianOwnerFromDesktopSession\(/);
  assert.match(source, /return Object\.freeze\(\{\s*close:/s);

  const composition = createDesktopPrivateHostComposition(rootLayoutCapability);

  assert.deepEqual(Object.keys(composition), ["close"]);
  assert.deepEqual(Reflect.ownKeys(composition), ["close"]);
  assert.equal("stardewBootstrapGuardianOwnerFactory" in composition, false);
  assert.equal(facadeHasOnlyLifecycle, true);
  const typedComposition: DesktopPrivateHostComposition = composition;
  assert.equal(typeof typedComposition.close, "function");
  const [first, second] = await Promise.all([composition.close(), composition.close()]);
  assert.deepEqual(first, second);
  assert.equal(first.outcome, "clean");
});

test("desktop product composition wires the semantic authority, Chat runtime, and player-launched Stardew target into reverse-order children", async () => {
  const { shape: source } = readSourceShape(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "composition", "desktop-host-composition.ts"),
  );
  assert.match(
    source,
    /createSharedSemanticProductionAuthorityFromDeploymentManifest\(\s*input\.manifest,\s*mountOptions,?\s*\)/,
  );
  // The mount this composition performs is the Host's own answer from the durable records in
  // the runtime root; nothing in the assembly input may name it.
  assert.doesNotMatch(source, /gameSessionMode|GAME_SESSION_MODE/);
  assert.match(source, /input\.publishLaunchUrl\?\.\(presentationAdmission\.launchUrl\)/);
  assert.match(source, /createChatSemanticFacadeFromSharedAuthority\(shared\.chat\)/);
  assert.match(source, /startMountedChatRuntime\(\)/);
  assert.match(source, /createPlayerLaunchedCompanionTarget\(/);
  assert.match(source, /createPlayerLaunchedGamePresentation\(/);
  assert.match(
    source,
    /await mountedFacade\.startMountedChatRuntime\(\);[\s\S]*?const target = extension\.createPlayerLaunchedCompanionTarget/s,
  );
  // The composed reference-game admission still derives the artifact root in place
  // (5086882f fixed the same two-levels-up derivation for the hoisted local the
  // chat-only/management variant shares), and 46160994 added `chatSelection` as its
  // last argument so the composed surface mounts `chat.select` over the same shared
  // authority the mounted Chat lane owns.
  assert.match(
    source,
    /presentationAdmission = await startDesktopPresentationAdmission\(\{\s*\.\.\.\(input\.voiceSurface === undefined \? \{\} : \{ voiceSurface: input\.voiceSurface \}\),\s*\.\.\.\(input\.speechSink === undefined \? \{\} : \{ speechSink: input\.speechSink \}\),\s*\.\.\.\(input\.listVoiceOutputDevices === undefined\s*\? \{\}\s*: \{ listVoiceOutputDevices: input\.listVoiceOutputDevices \}\),\s*manifest: input\.manifest,\s*hostArtifactRoot: resolve\(dirname\(fileURLToPath\(import\.meta\.url\)\), "\.\."\),\s*bootstrapToken: randomBytes\(32\)\.toString\("base64url"\),\s*eventStream: createChatEventStream\(\),\s*lease: mountedLease,\s*presentation,\s*gameSettings: stardewGameSettings,\s*chatSelection: shared\.chat,\s*chatCatalog: shared\.catalog,\s*\.\.\.diagnosticsOption,\s*\}\)/s,
  );
  // The presentation child is registered after the Game owner, the Chat runtime,
  // and the shared authority, so the reverse-order aggregation closes the one
  // listener before the Chat runtime, the Game owner, and the shared authority
  // it serves, mirroring the reference entry's server -> facade -> coordinator ->
  // shared close order.
  assert.match(
    source,
    /createDesktopPrivateHostComposition\(rootLayoutCapability, \[\s*\{ step: "release_shared_authority"[\s\S]*?\{ step: "drain_game_lifecycle", close: closePlayerLaunchedService \}[\s\S]*?\{ step: "stop_admission"[\s\S]*?\]\)/,
  );
  assert.match(source, /await presentationAdmission\?\.close\(\)/);
  assert.match(source, /await shared\?\.close\(\)/);
  // A construction failure drains the presentation child first, then the Chat
  // child (or its unmounted facade when the mount never completed), before the
  // lifecycle owner and the shared authority, preserving the construction error.
  assert.match(
    source,
    /await presentationAdmission\?\.close\(\);\s*\}\s*catch \{\s*\/\/ Preserve the product construction failure\.\s*\}\s*try \{\s*if \(chatRuntime !== undefined\) await chatRuntime\.close\(\);\s*else await chatFacade\?\.close\(\);[\s\S]*?await shared\?\.close\(\);/,
  );
  assert.doesNotMatch(source, /createStardewProductionLifecycleCoordinator\(/);
  assert.doesNotMatch(source, /createDesktopGuardianGameRuntimePlatform\(session\)/);
  assert.doesNotMatch(source, /games\/stardew\//);
  assert.doesNotMatch(source, /extensions\/stardew\//);
  // The bootstrap mode and principal come only from the Host-owned manifest
  // input; the composition never derives them from root layout/bootstrap facts.
  assert.doesNotMatch(source, /process\.env/);
  assert.doesNotMatch(source, /dataRoot|bootstrapId|programRoot|principal\s*:/);
  assert.doesNotMatch(source, /export\s*\{/);
  assert.doesNotMatch(
    source,
    /export\s+(?:type|interface|function|const)\s+(?:createSharedSemanticProductionAuthorityFromDeploymentManifest|createStardewProductionLifecycleCoordinator|DesktopGuardianSession|DesktopGuardianSessionBinding)/,
  );
});

test("composition facade close runs the presentation, Chat, Game, and shared children exactly once in reverse registration order", async () => {
  const calls: string[] = [];
  let chatCloseCalls = 0;
  let coordinatorCloseCalls = 0;
  let sharedCloseCalls = 0;
  let presentationCloseCalls = 0;
  const children: DesktopHostCompositionChild[] = [
    {
      step: "release_shared_authority",
      close: async () => {
        sharedCloseCalls += 1;
        calls.push("shared");
      },
    },
    {
      step: "drain_game_lifecycle",
      close: async () => {
        coordinatorCloseCalls += 1;
        calls.push("coordinator");
      },
    },
    {
      step: "drain_chat_runtime",
      close: async () => {
        chatCloseCalls += 1;
        calls.push("chat");
      },
    },
    {
      step: "stop_admission",
      close: async () => {
        presentationCloseCalls += 1;
        calls.push("presentation");
      },
    },
  ];
  const composition = createDesktopPrivateHostComposition(rootLayoutCapability, children);
  assert.deepEqual(Object.keys(composition), ["close"]);
  assert.deepEqual(Reflect.ownKeys(composition), ["close"]);
  await Promise.all([composition.close(), composition.close()]);
  // Chat and Game stay independent surfaces: the single facade close entry
  // invokes each child's own close once and only once - the presentation
  // admission (its listener and admitted Chat work) before the Chat runtime,
  // then the Game lifecycle owner, and the shared authority last - so closing
  // one surface never touches the other's runtime.
  assert.deepEqual(calls, ["presentation", "chat", "coordinator", "shared"]);
  assert.equal(presentationCloseCalls, 1);
  assert.equal(chatCloseCalls, 1);
  assert.equal(coordinatorCloseCalls, 1);
  assert.equal(sharedCloseCalls, 1);
});

type CompositionDrainFixtureResult = Readonly<{
  scenario: string;
  outcome: "unexpected_success" | "original_failure_propagated" | "different_failure" | "constructed";
  shared: number;
  lease: number;
  facade: number;
  target: number;
  targetCloses: number;
  presentationStarts: number;
  presentationCloses: number;
  providerLookups: number;
  mountOptionsNonce: string | null;
  readyPublished: number;
  readyUrl: string | null;
  errorMessage?: string;
}>;

type CompositionDrainFixtureScenario =
  | "coordinator-failure"
  | "mount-failure"
  | "presentation-failure"
  | "chat-only-surface"
  | "management-surface"
  | "gate-chat-only-surface"
  | "neutral-core-no-extension";

function runCompositionDrainFixture(scenario: CompositionDrainFixtureScenario): Promise<CompositionDrainFixtureResult> {
  const fixturePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "desktop-host-composition-drain-fixture-worker.js",
  );
  return new Promise<CompositionDrainFixtureResult>((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, ["--experimental-test-module-mocks", fixturePath, scenario], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      rejectResult(new Error(`composition_drain_fixture_timeout:${scenario}`));
    }, 30_000);
    timeout.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      rejectResult(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectResult(new Error(`composition_drain_fixture_exit_${String(code)}:${stderr || "<no stderr>"}`));
        return;
      }
      try {
        resolveResult(JSON.parse(output) as CompositionDrainFixtureResult);
      } catch {
        rejectResult(new Error(`composition_drain_fixture_output_invalid:${output || "<no output>"}`));
      }
    });
  });
}

test("desktop product composition drains the Chat child and shared owner when construction fails", async () => {
  // The real composition entry runs in a hermetic fixture worker with the
  // shared authority and Chat imports mocked to fail and an injected extension
  // binding; a construction failure must drain every already-succeeded child
  // and propagate the original error unchanged.
  for (const scenario of ["coordinator-failure", "mount-failure"] as const) {
    const result = await runCompositionDrainFixture(scenario);
    assert.equal(result.outcome, "original_failure_propagated");
    assert.equal(result.shared, 1);
    // Neither scenario reaches the presentation child, so no target
    // activation or presentation admission was ever constructed.
    assert.equal(result.target, 0);
    assert.equal(result.presentationStarts, 0);
    assert.equal(result.presentationCloses, 0);
    if (scenario === "coordinator-failure") {
      // The mounted Chat child is drained through its lease and facade close.
      assert.equal(result.lease, 1);
      assert.equal(result.facade, 1);
    } else {
      // The mount never completed; the facade alone drains the projection.
      assert.equal(result.lease, 0);
      assert.equal(result.facade, 1);
    }
  }
});

test("desktop product composition drains the presentation, Chat, and shared children when presentation construction fails", async () => {
  const result = await runCompositionDrainFixture("presentation-failure");
  assert.equal(result.outcome, "original_failure_propagated");
  assert.equal(result.presentationStarts, 0);
  assert.equal(result.presentationCloses, 0);
  assert.equal(result.lease, 1);
  assert.equal(result.facade, 1);
  assert.equal(result.target, 1);
  assert.equal(result.shared, 1);
});

test("desktop product composition forwards the gate marker nonce and publishes the launch URL once through the Host seam", async () => {
  // The gate-selected chat-only variant receives the Host-owned marker nonce
  // and publishes the composed launch URL exactly once through the assembly
  // input seam; the URL is never projected through the facade.
  const result = await runCompositionDrainFixture("gate-chat-only-surface");
  assert.equal(result.outcome, "constructed");
  assert.equal(result.target, 0);
  assert.equal(result.providerLookups, 0);
  assert.equal(result.presentationStarts, 1);
  assert.equal(result.presentationCloses, 1);
  assert.equal(result.lease, 1);
  assert.equal(result.mountOptionsNonce, "a".repeat(64));
  assert.equal(result.readyPublished, 1);
  assert.equal(result.readyUrl, "http://127.0.0.1:1/#profile=reference&boot=fixture");
});

test("desktop product composition builds the chat-only surface with the mounted Chat lane and no Stardew coordinator", async () => {
  // The surface-selected chat-only variant of the composition assembles the
  // Chat runtime and the chat-only presentation admission as siblings; the
  // Stardew provider is never looked up and no coordinator is constructed.
  const result = await runCompositionDrainFixture("chat-only-surface");
  assert.equal(result.outcome, "constructed");
  assert.equal(result.target, 0);
  assert.equal(result.providerLookups, 0);
  assert.equal(result.presentationStarts, 1);
  assert.equal(result.presentationCloses, 1);
  assert.equal(result.lease, 1);
  assert.equal(result.facade, 1);
  assert.equal(result.shared, 1);
});

test("desktop product composition builds the management surface with the mounted Chat lane and no Stardew coordinator", async () => {
  // The surface-selected management variant assembles the Chat runtime and the
  // management presentation admission as siblings; the Stardew provider is
  // never looked up and no coordinator is constructed.
  const result = await runCompositionDrainFixture("management-surface");
  assert.equal(result.outcome, "constructed");
  assert.equal(result.target, 0);
  assert.equal(result.providerLookups, 0);
  assert.equal(result.presentationStarts, 1);
  assert.equal(result.presentationCloses, 1);
  assert.equal(result.lease, 1);
  assert.equal(result.facade, 1);
  assert.equal(result.shared, 1);
});

test("desktop product composition falls back to neutral Chat-only Core when no game extension is mounted", async () => {
  const result = await runCompositionDrainFixture("neutral-core-no-extension");
  assert.equal(result.outcome, "constructed");
  assert.equal(result.target, 0);
  assert.equal(result.providerLookups, 0);
  assert.equal(result.presentationStarts, 1);
  assert.equal(result.presentationCloses, 1);
  assert.equal(result.lease, 1);
  assert.equal(result.facade, 1);
  assert.equal(result.shared, 1);
});

test("prepareDesktopHostLaunch returns companion-mod-unavailable without an extension and delegates when mounted", async () => {
  const manifest = {} as HostDeploymentManifest;
  const neutral = await prepareDesktopHostLaunch("E:\\artifact", manifest);
  assert.deepEqual(neutral, {
    stage: "companion-mod",
    outcome: "companion-mod-unavailable",
  });

  const seenCalls: Array<readonly [string, HostDeploymentManifest]> = [];
  const delegatedBinding = {
    async prepareLaunch(artifactRoot: string, receivedManifest: HostDeploymentManifest) {
      seenCalls.push([artifactRoot, receivedManifest]);
      return { stage: "companion-mod", outcome: "stardew-deployed" };
    },
  } as unknown as GameExtensionHostBinding;
  const delegated = await prepareDesktopHostLaunch("E:\\artifact", manifest, delegatedBinding);
  assert.deepEqual(delegated, { stage: "companion-mod", outcome: "stardew-deployed" });
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0]?.[0], "E:\\artifact");
  assert.equal(seenCalls[0]?.[1], manifest);
});

test("desktop product composition source selects the Chat-only/management variants without any Stardew coordinator assembly", async () => {
  const { shape: source } = readSourceShape(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "composition", "desktop-host-composition.ts"),
  );
  // The assembly input carries the surface selection; chat-only and management
  // never reach PRODUCT_INTEGRATION_CATALOG, and the composed-reference-game
  // surface keeps the single Stardew coordinator assembly.
  assert.match(source, /surface\?: DesktopHostSurface/);
  assert.match(source, /const surface = input\.surface \?\? "composed-reference-game";/);
  assert.match(source, /if \(surface === "chat-only" \|\| surface === "management"\) \{/);
  assert.match(
    source,
    /surface === "chat-only"\s*\? await startChatOnlyPresentationAdmission\(\{\s*\.\.\.variantInput,\s*\.\.\.\(input\.voiceSurface === undefined \? \{\} : \{ voiceSurface: input\.voiceSurface \}\),\s*\.\.\.\(input\.speechSink === undefined \? \{\} : \{ speechSink: input\.speechSink \}\),\s*\.\.\.\(input\.listVoiceOutputDevices === undefined\s*\? \{\}\s*: \{ listVoiceOutputDevices: input\.listVoiceOutputDevices \}\),?\s*\}\)\s*: await startTavernManagementPresentationAdmission\(\{\s*\.\.\.variantInput,\s*\.\.\.\(input\.listVoiceOutputDevices === undefined\s*\? \{\}\s*: \{ listVoiceOutputDevices: input\.listVoiceOutputDevices \}\),?\s*\}\)/,
  );
  assert.match(source, /startChatOnlyPresentationAdmission|startTavernManagementPresentationAdmission/);
  // The Chat-only variants register only the shared authority, Chat runtime,
  // and presentation admission as children; no game child participates.
  assert.match(
    source,
    /createDesktopPrivateHostComposition\(rootLayoutCapability, \[\s*\{ step: "release_shared_authority"[\s\S]*?\{ step: "stop_admission"[\s\S]*?\]\)/,
  );
  assert.doesNotMatch(source, /PRODUCT_INTEGRATION_CATALOG\.getProvider\("stardew"\)[\s\S]*?surface === "chat-only"/);
  assert.doesNotMatch(
    source,
    /createLifecycleCoordinator\(\{\s*manifest: input\.manifest,\s*game: shared\.game,\s*folderPicker,\s*runtimeCollaborator,?\s*\}\)[\s\S]*?surface === "chat-only"/,
  );
});
test("the Chat runtime's close ends the turn it is generating before it releases the mounted lane", async () => {
  const { shape: source } = readSourceShape(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "composition", "desktop-host-composition.ts"),
  );
  // The presentation port closed before this step, so an in-flight turn's stream has no reader:
  // the exit ends that turn through the same cancel seam a browser Stop uses, and only then
  // releases the lane whose close would otherwise wait for the model to stop generating.
  const abortAt = source.indexOf('abortMountedTurnThroughCancelSeam(input.manifest, mountedLease, "host_exit")');
  const leaseCloseAt = source.indexOf("await mountedLease.close();");
  assert.ok(abortAt >= 0, "the Chat runtime's close never ends the turn it is generating");
  assert.ok(leaseCloseAt >= 0, "the Chat runtime's close no longer releases the mounted lane");
  assert.ok(
    abortAt < leaseCloseAt,
    "the Chat runtime's close releases the mounted lane before ending the turn: the lane's close waits for that turn",
  );
  // The lane is released whatever the abort answered: a stranded turn must not strand the exit.
  assert.match(
    source,
    /try \{\s*await abortMountedTurnThroughCancelSeam\([\s\S]*?\} finally \{\s*await mountedLease\.close\(\);/,
  );
});
