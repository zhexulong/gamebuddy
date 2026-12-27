import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalTestRoot } from "../../test-support/canonical-test-root.test-support.js";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import {
  type ComposedReferenceGameBrowserReadContext,
  createComposedReferenceGameBrowserRequestHandler,
} from "../../composed-reference-game-browser.js";
import { readStardewInstallationRegistration } from "../../games/stardew/stardew-installation-registration.internal.js";
import { createStardewInstallationDiscoveryProvider } from "../../windows-stardew-installation-discovery/index.js";
import { probeStardewGameRoot } from "../../stardew-game-install/discovery.js";
import { createTestWindowsReparseInspector } from "../../windows-reparse-inspector/index.test-support.js";
import type { WindowsPathObjectIdentity } from "../../windows-reparse-inspector/index.js";
import { composeReferenceGameBrowserProfile } from "../../composed-browser-contract/index.js";
import {
  projectStardewModActionPolicy,
  projectStardewModActionPolicyFrame,
} from "../../games/stardew/stardew-mod-action-policy-projection.js";
import { STARDEW_ACTION_FAMILIES } from "../../games/stardew/stardew-action-families.js";
import { StardewPlayerSettingsStore } from "../../games/stardew/stardew-player-settings.js";
import { composeTavernProfile, TavernBrowserFixtureV1 } from "../../tavern/browser-contract/index.js";
import type { HostDeploymentManifest } from "../../deployment-manifest.js";
import { bindWindowsStaleLockReclaimer } from "../../path-lock.js";
import { createBuildWindowsStaleLockReclaimer } from "../../windows-stale-lock-reclaimer/index.js";
import { createPlayerLaunchedGamePresentation } from "./player-launched-game-presentation.js";
import { createStardewBrowserSettings } from "./browser/settings.js";

bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());

const LISTEN_TIMEOUT_MS = 5_000;

async function listenOnLoopback(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("listen_timeout")), LISTEN_TIMEOUT_MS);
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.listen(0, "127.0.0.1", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

test("player-launched game presentation projects an attached companion and honest idle state", async () => {
  const runtimeRoot = await canonicalTestRoot("gb-player-launched-presentation-");
  try {
    const manifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
      bootstrapOperationId: "bootstrap",
      authorityGeneration: 1,
    }) as HostDeploymentManifest;
    let live = false;
    const presentation = createPlayerLaunchedGamePresentation({
      manifest,
      artifactRoot: runtimeRoot,
      readState: () =>
        live
          ? Object.freeze({
              phase: "live",
              attached: true,
              generation: 1,
              connectionStatus: "connected_idle",
              actionAuthority: "active",
              capability: Object.freeze({ status: "published", count: 12 }),
              worldRef: "pl1_example",
              gameSessionId: "session",
              lastReason: "live",
            })
          : Object.freeze({
              phase: "idle",
              attached: false,
              generation: 0,
              connectionStatus: "none",
              actionAuthority: "unavailable",
              capability: Object.freeze({ status: "not_measured", reason: "no_attached_runtime" }),
              worldRef: null,
              gameSessionId: null,
              lastReason: "idle",
            }),
    });
    const context = { csrfToken: "A".repeat(22), browserSessionExpiresAtMs: Date.now() + 60_000 };
    const idle = await presentation.readGame(context);
    assert.equal(idle.game.attachment.status, "none");
    assert.equal(idle.game.actionAuthority, "unavailable");
    assert.equal(idle.game.capabilitySummary.status, "not_measured");

    live = true;
    const attached = await presentation.readGame(context);
    assert.equal(attached.game.attachment.status, "attached");
    assert.equal(attached.game.attachment.generation, 1);
    assert.equal(attached.game.connectionStatus, "connected_idle");
    assert.equal(attached.game.actionAuthority, "active");
    assert.equal(attached.game.selectedWorld, "pl1_example");
    assert.deepEqual(attached.game.capabilitySummary, { status: "published", count: 12 });
    assert.deepEqual(attached.game.prerequisites, { status: "met", detectedGame: "Stardew Valley" });
    presentation.close();
  } finally {
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("player-launched game presentation exposes durable Stardew settings read and update through the browser route", async () => {
  const runtimeRoot = await canonicalTestRoot("gb-player-launched-settings-");
  let server: ReturnType<typeof createServer> | undefined;
  let handler: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler> | undefined;
  try {
    const manifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
      bootstrapOperationId: "bootstrap",
      authorityGeneration: 1,
    }) as HostDeploymentManifest;
    const state = Object.freeze({
      phase: "idle" as const,
      attached: false,
      generation: 0,
      connectionStatus: "none" as const,
      actionAuthority: "unavailable" as const,
      capability: Object.freeze({ status: "not_measured" as const, reason: "no_attached_runtime" }),
      worldRef: null,
      gameSessionId: null,
      lastReason: "idle",
    });
    const pushedPolicies: unknown[] = [];
    const presentation = createPlayerLaunchedGamePresentation({
      manifest,
      artifactRoot: runtimeRoot,
      readState: () => state,
      pushActionPolicy: (policy) => {
        pushedPolicies.push(policy);
        return true;
      },
    });
    const bootstrapToken = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";
    const tavernProfile = composeTavernProfile({
      profileId: "gamebuddy.chat-core.reference-pipeline",
      releaseTier: "chat_core",
      routeIds: [
        "bootstrap",
        "state.read",
        "draft.read",
        "chat.submit",
        "chat.cancel",
        "chat.submission_status",
        "events",
      ],
      operationIds: ["chat.submit", "chat.cancel"],
      navigationItemIds: ["chat"],
    });
    const sink = presentation.lifecycleActivationBindingSink;
    const gameSettings =
      sink.readPlayerSettings !== undefined && sink.updatePlayerSettings !== undefined
        ? createStardewBrowserSettings({
            readPlayerSettings: sink.readPlayerSettings.bind(sink),
            updatePlayerSettings: sink.updatePlayerSettings.bind(sink),
          })
        : undefined;
    const gameDiscovery = sink.gameDiscovery;
    assert.ok(gameDiscovery !== undefined, "the player-launched presentation must expose its discovery owner");
    handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: presentation.gameProfile }),
      bootstrapToken,
      async readChat(context: ComposedReferenceGameBrowserReadContext) {
        const base = TavernBrowserFixtureV1.snapshot();
        return {
          ...base,
          build: { ...base.build, profileId: tavernProfile.profileId },
          csrfToken: context.csrfToken,
          browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
        };
      },
      async readGame(context) {
        return await presentation.readGame(context);
      },
      gameDiscovery,
      ...(gameSettings === undefined ? {} : { gameSettings }),
    });
    sink.bindBrowserAdmissionIssuer(handler.lifecycleActivationIssuer);
    server = createServer((request, response) =>
      handler!.handle(request, response, `http://127.0.0.1:${(server!.address() as { port: number }).port}`),
    );
    await listenOnLoopback(server!);
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const initial = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
    });
    assert.equal(initial.status, 200, await initial.clone().text());
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const path = `${origin}/api/composed-reference-game/v1/game/stardew/settings`;

    const readResponse = await fetch(path, { headers: { origin, cookie } });
    assert.equal(readResponse.status, 200, await readResponse.clone().text());
    const readBody = (await readResponse.json()) as {
      apiVersion: number;
      revision: number;
      families: { familyId: string; denied: boolean }[];
      advanceDayMinimumOnlineFarmers: number;
      windowMode: string;
      appliesToRunningGame: Record<string, string>;
    };
    assert.equal(readBody.apiVersion, 1);
    assert.equal(readBody.revision, 0);
    assert.deepEqual(
      readBody.families.map((family) => family.familyId),
      [...STARDEW_ACTION_FAMILIES],
    );
    assert.equal(
      readBody.families.every((family) => !family.denied),
      true,
    );
    assert.equal(readBody.advanceDayMinimumOnlineFarmers, 1);
    assert.equal(readBody.windowMode, "background");
    assert.deepEqual(readBody.appliesToRunningGame, {
      actionPolicy: "within_seconds",
      advanceDayMinimumOnlineFarmers: "next_world_load",
      windowMode: "next_world_load",
      deniedActions: "within_seconds",
    });

    const saveResponse = await fetch(path, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        expectedRevision: 0,
        deniedActionFamilies: ["farming_crops", "npc_social"],
        advanceDayMinimumOnlineFarmers: 3,
        windowMode: "visible",
        deniedActions: ["water_crop", "eat"],
      }),
    });
    assert.equal(saveResponse.status, 200, await saveResponse.clone().text());
    const saved = (await saveResponse.json()) as {
      revision: number;
      families: { familyId: string; denied: boolean }[];
      advanceDayMinimumOnlineFarmers: number;
      windowMode: string;
      deniedActions?: string[];
    };
    assert.equal(saved.revision, 1);
    assert.deepEqual(
      saved.families.filter((family) => family.denied).map((family) => family.familyId),
      ["farming_crops", "npc_social"],
    );
    assert.equal(saved.advanceDayMinimumOnlineFarmers, 3);
    assert.equal(saved.windowMode, "visible");
    assert.deepEqual(saved.deniedActions, ["eat", "water_crop"]);

    const persisted = await new StardewPlayerSettingsStore(runtimeRoot).read();
    assert.deepEqual(persisted, {
      revision: 1,
      deniedActionFamilies: ["farming_crops", "npc_social"],
      advanceDayMinimumOnlineFarmers: 3,
      windowMode: "visible",
      deniedActions: ["eat", "water_crop"],
    });
    assert.deepEqual(
      projectStardewModActionPolicy(persisted),
      {
        DeniedActions: ["eat", "water_crop"],
        DeniedActionFamilies: ["farming_crops", "npc_social"],
        AdvanceDayMinimumOnlineFarmers: 3,
        WindowMode: "visible",
      },
      "the durable record feeds the next AI client staging projection",
    );
    assert.deepEqual(pushedPolicies, [projectStardewModActionPolicyFrame(projectStardewModActionPolicy(persisted))]);

    const staleResponse = await fetch(path, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        expectedRevision: 0,
        deniedActionFamilies: [],
        advanceDayMinimumOnlineFarmers: 1,
      }),
    });
    assert.equal(staleResponse.status, 409);
    assert.deepEqual(await staleResponse.json(), { code: "stardew_settings_revision_conflict" });
    assert.equal(pushedPolicies.length, 1);
    assert.deepEqual(await new StardewPlayerSettingsStore(runtimeRoot).read(), persisted);
  } finally {
    if (handler !== undefined) await handler.close().catch(() => undefined);
    if (server !== undefined) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("player-launched game presentation confirms a discovered installation, registers it, and reports the Mod deployment", async () => {
  const runtimeRoot = await canonicalTestRoot("gb-player-launched-discovery-");
  let server: ReturnType<typeof createServer> | undefined;
  let handler: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler> | undefined;
  try {
    const installRoot = join(runtimeRoot, "Stardew Valley");
    await mkdir(installRoot, { recursive: true });
    await writeFile(join(installRoot, "Stardew Valley.exe"), "fixture", "utf8");
    await writeFile(join(installRoot, "StardewModdingAPI.exe"), "fixture", "utf8");
    const manifest = Object.freeze({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
      bootstrapOperationId: "bootstrap",
      authorityGeneration: 1,
    }) as HostDeploymentManifest;
    const state = Object.freeze({
      phase: "idle" as const,
      attached: false,
      generation: 0,
      connectionStatus: "none" as const,
      actionAuthority: "unavailable" as const,
      capability: Object.freeze({ status: "not_measured" as const, reason: "no_attached_runtime" }),
      worldRef: null,
      gameSessionId: null,
      lastReason: "idle",
    });
    const deployedTo: string[] = [];
    const provider = createStardewInstallationDiscoveryProvider({
      source: Object.freeze({ read: async () => Object.freeze({ roots: [], diagnostics: [] }) }),
      gog: Object.freeze({
        read: async () => Object.freeze({ roots: [installRoot], diagnostics: [] }),
        probe: probeStardewGameRoot,
      }),
      probe: probeStardewGameRoot,
    });
    let pickIndex = 0;
    const presentation = createPlayerLaunchedGamePresentation({
      manifest,
      artifactRoot: runtimeRoot,
      readState: () => state,
      installation: {
        discovery: provider,
        createInspector: async () => syntheticInspector(chainFor(installRoot)),
        selectFolder: async () => {
          pickIndex += 1;
          return pickIndex === 1
            ? Object.freeze({ status: "cancelled" as const })
            : Object.freeze({ status: "selected" as const, path: installRoot });
        },
        deployCompanionMod: async (locator) => {
          deployedTo.push(locator);
          return "companion-mod-installed";
        },
      },
    });
    const bootstrapToken = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";
    const tavernProfile = composeTavernProfile({
      profileId: "gamebuddy.chat-core.reference-pipeline",
      releaseTier: "chat_core",
      routeIds: [
        "bootstrap",
        "state.read",
        "draft.read",
        "chat.submit",
        "chat.cancel",
        "chat.submission_status",
        "events",
      ],
      operationIds: ["chat.submit", "chat.cancel"],
      navigationItemIds: ["chat"],
    });
    const sink = presentation.lifecycleActivationBindingSink;
    const gameDiscovery = sink.gameDiscovery;
    assert.ok(gameDiscovery !== undefined, "the player-launched presentation must expose its discovery owner");
    const gameSettings =
      sink.readPlayerSettings !== undefined && sink.updatePlayerSettings !== undefined
        ? createStardewBrowserSettings({
            readPlayerSettings: sink.readPlayerSettings.bind(sink),
            updatePlayerSettings: sink.updatePlayerSettings.bind(sink),
          })
        : undefined;
    assert.ok(gameSettings !== undefined, "the player-launched presentation must expose its settings owner");
    handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: presentation.gameProfile }),
      bootstrapToken,
      async readChat(context: ComposedReferenceGameBrowserReadContext) {
        const base = TavernBrowserFixtureV1.snapshot();
        return {
          ...base,
          build: { ...base.build, profileId: tavernProfile.profileId },
          csrfToken: context.csrfToken,
          browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
        };
      },
      async readGame(context) {
        return await presentation.readGame(context);
      },
      gameDiscovery,
      gameSettings,
    });
    sink.bindBrowserAdmissionIssuer(handler.lifecycleActivationIssuer);
    server = createServer((request, response) =>
      handler!.handle(request, response, `http://127.0.0.1:${(server!.address() as { port: number }).port}`),
    );
    await listenOnLoopback(server!);
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const initial = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
    });
    assert.equal(initial.status, 200, await initial.clone().text());
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const base = `${origin}/api/composed-reference-game/v1/game/installation/discovery`;
    const discovered = await fetch(base, { headers: { origin, cookie } });
    assert.equal(discovered.status, 200, await discovered.clone().text());
    const discoveryBody = (await discovered.json()) as {
      apiVersion: number;
      candidates: {
        candidateId: string;
        source: string;
        label: string;
        hint: string | null;
        location: string | null;
        status: string;
        modLoader?: string;
      }[];
      diagnostics: string[];
    };
    assert.equal(discoveryBody.apiVersion, 1);
    assert.equal(discoveryBody.candidates.length, 1);
    assert.equal(discoveryBody.candidates[0]?.source, "gog");
    assert.equal(discoveryBody.candidates[0]?.label, "Stardew Valley");
    assert.equal(discoveryBody.candidates[0]?.hint, "Detected installation (path hidden)");
    assert.equal(discoveryBody.candidates[0]?.modLoader, "present");
    assert.equal(discoveryBody.candidates[0]?.status, "admission_required");
    const mutationHeaders = {
      origin,
      cookie,
      "content-type": "application/json",
      "x-csrf-token": root.chat.csrfToken,
    };
    const confirmed = await fetch(`${base}/confirm`, {
      method: "POST",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1, candidateId: discoveryBody.candidates[0]!.candidateId }),
    });
    assert.equal(confirmed.status, 200, await confirmed.clone().text());
    assert.deepEqual(await confirmed.json(), {
      apiVersion: 1,
      status: "registered",
      companionMod: "companion-mod-installed",
    });
    assert.equal((await readStardewInstallationRegistration(runtimeRoot))?.locator, installRoot);
    assert.deepEqual(deployedTo, [installRoot]);
    const expired = await fetch(`${base}/confirm`, {
      method: "POST",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1, candidateId: discoveryBody.candidates[0]!.candidateId }),
    });
    assert.equal(expired.status, 200, await expired.clone().text());
    assert.deepEqual(await expired.json(), { apiVersion: 1, status: "expired" });
    const cancelled = await fetch(`${base}/manual-picker`, {
      method: "POST",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(cancelled.status, 200, await cancelled.clone().text());
    assert.deepEqual(await cancelled.json(), { apiVersion: 1, status: "cancelled" });
    const chosen = await fetch(`${base}/manual-picker`, {
      method: "POST",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(chosen.status, 200, await chosen.clone().text());
    assert.deepEqual(await chosen.json(), {
      apiVersion: 1,
      status: "registered",
      companionMod: "companion-mod-installed",
    });
    assert.equal((await readStardewInstallationRegistration(runtimeRoot))?.revision, 2);
    assert.deepEqual(deployedTo, [installRoot, installRoot]);
  } finally {
    if (handler !== undefined) await handler.close().catch(() => undefined);
    if (server !== undefined) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("player-launched game presentation advertises the installation discovery operations", () => {
  const manifest = Object.freeze({
    schemaVersion: 2,
    topology: "independent_chat_and_game_surfaces",
    runtimeRoot: "C:\\fixture-runtime",
    principal: Object.freeze({ continuityId: "continuity", companionId: "companion", playerId: "player" }),
    bootstrapOperationId: "bootstrap",
    authorityGeneration: 1,
  }) as HostDeploymentManifest;
  const state = Object.freeze({
    phase: "idle" as const,
    attached: false,
    generation: 0,
    connectionStatus: "none" as const,
    actionAuthority: "unavailable" as const,
    capability: Object.freeze({ status: "not_measured" as const, reason: "no_attached_runtime" }),
    worldRef: null,
    gameSessionId: null,
    lastReason: "idle",
  });
  const presentation = createPlayerLaunchedGamePresentation({
    manifest,
    artifactRoot: "C:\\fixture-artifact",
    readState: () => state,
  });
  assert.deepEqual(presentation.gameProfile.operationIds, [
    "game.state.read",
    "game.installation.discovery.read",
    "game.installation.discovery.confirm",
    "game.installation.discovery.retry",
    "game.installation.discovery.cancel",
    "game.installation.discovery.manual_picker",
    "game.stardew.settings.read",
    "game.stardew.settings.update",
  ]);
  presentation.close();
});

function chainFor(candidate: string): readonly WindowsPathObjectIdentity[] {
  const components = candidate.slice(3).split("\\").length;
  const expectedLength = components + 2;
  const volumeIdentity = "0123456789abcdef";
  return Object.freeze(
    Array.from({ length: expectedLength }, (_, index) =>
      Object.freeze({
        objectKind: index === expectedLength - 1 ? ("regular_file" as const) : ("directory" as const),
        isReparsePoint: false,
        volumeIdentity,
        fileId: String(index + 1).padStart(32, "0"),
      }),
    ),
  );
}

function syntheticInspector(chain: readonly WindowsPathObjectIdentity[]) {
  return createTestWindowsReparseInspector(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    child.stdin.on("data", () => {
      child.stdout.end(
        `${JSON.stringify({ schemaVersion: 2, operation: "inspect_path_chain_v2", status: "ok", components: chain })}\n`,
      );
      child.stderr.end();
      queueMicrotask(() => child.emit("close", 0, null));
    });
    return child as unknown as ChildProcess;
  });
}
