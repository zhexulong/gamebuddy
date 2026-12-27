import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { composeReferenceGameBrowserProfile } from "../composed-browser-contract/index.js";
import {
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationIssuer,
} from "../composed-reference-game-browser.js";
import { composeGameProfile, GameBrowserFixtureV1 } from "../game-browser-contract/index.js";
import {
  composeReferenceTavernProfile,
  composeTavernProfile,
  TavernBrowserFixtureV1,
} from "./browser-contract/index.js";
import { createChatEventStream } from "./chat-event-stream.js";
import type { ChatPipelineService, SubmitResultV1 } from "./chat-pipeline-service.js";
import type { ReferencePipelineStateFacade } from "./reference-pipeline-state.js";
import { createTestWindowsReparseInspector } from "../windows-reparse-inspector/index.test-support.js";
import {
  startComposedReferenceGameStaticShellComposition,
  type ComposedReferenceGameStaticShellComposition,
  type ComposedReferenceGameStaticShellCompositionOptions,
} from "./composed-reference-game-static-shell-composition.js";

const token = `${"A".repeat(42)}A`;
const handle = `${"B".repeat(42)}A`;
const tavernProfile = composeTavernProfile({
  profileId: "gamebuddy.chat-core.reference-pipeline",
  releaseTier: "chat_core",
  routeIds: ["bootstrap", "state.read", "draft.read", "chat.submit", "chat.cancel", "chat.submission_status", "events"],
  operationIds: ["chat.submit", "chat.cancel"],
  navigationItemIds: ["chat"],
});
const profile = composeReferenceGameBrowserProfile({ tavernProfile });
const discoveryProfile = composeReferenceGameBrowserProfile({
  tavernProfile,
  gameProfile: composeGameProfile({
    profileId: "gamebuddy.game.preview",
    releaseTier: "game_preview",
    operationIds: [
      "game.state.read",
      "game.installation.discovery.read",
      "game.installation.discovery.confirm",
      "game.installation.discovery.retry",
      "game.installation.discovery.cancel",
      "game.installation.discovery.manual_picker",
    ],
    navigationItemIds: ["game"],
  }),
});
const script = Buffer.from("console.log('shell');\n", "utf8");
const eventStream = createChatEventStream();

function fakeReadState() {
  const base = TavernBrowserFixtureV1.snapshot();
  return {
    selection: Object.freeze({ chatHandle: handle, generation: 1, stateRevision: handle }),
    companionDisplayName: "Mira",
    companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
    title: "Exact Chat",
    transcript: Object.freeze([
      Object.freeze({
        handle,
        role: "player" as const,
        text: "Durable text",
        locale: "und" as const,
        order: 0,
        revision: 1,
      }),
    ]),
    draft: Object.freeze({ revision: 2, text: "Saved draft" }),
    turn: null,
    operations: base.operations,
    eventStream: null,
    // The mounted facade always names its voice projection, and it is null when no
    // Host voice surface is attached - the shape a launch actually has. A fixture
    // that omits the field entirely hides exactly the projected-shape faults this
    // file is supposed to catch.
    voice: null,
  };
}

const fakeFacade = Object.freeze({
  read: async () => fakeReadState(),
  readDraft: async () => Object.freeze({ apiVersion: 1, revision: 2, text: "Saved draft" }),
});

async function artifactFixture(): Promise<{ root: string; dispose(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "gamebuddy-composed-shell-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "index.html"), '<!doctype html><script src="/assets/app-abcdef12.js"></script>', "utf8");
  await writeFile(join(root, "assets", "app-abcdef12.js"), script);
  await writeFile(
    join(root, "tavern-browser-artifact-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      browserContract: "tavern_browser_api/v1",
      profileId: "gamebuddy.tavern.browser.v1",
      entryHtml: "index.html",
      assets: [
        {
          path: "assets/app-abcdef12.js",
          sha256: createHash("sha256").update(script).digest("hex"),
          bytes: script.length,
          mime: "text/javascript",
        },
      ],
    }),
  );
  return { root, dispose: async () => await rm(root, { recursive: true, force: true }) };
}

function inspector() {
  return createTestWindowsReparseInspector(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    child.stdin.on("data", () => {
      child.stdout.end('{"schemaVersion":1,"result":"regular"}\n');
      child.stderr.end();
      queueMicrotask(() => child.emit("close", 0, null));
    });
    return child as unknown as ChildProcess;
  });
}

test("composed shell serves the production profile's Swipe and Regenerate over the one listener", async () => {
  const fixture = await artifactFixture();
  const swipeMessage = {
    handle,
    role: "companion" as const,
    text: "variant two",
    locale: "en" as const,
    order: 0,
    revision: 1,
  };
  const regenerated: SubmitResultV1 = Object.freeze({
    apiVersion: 1,
    disposition: "accepted",
    message: Object.freeze({ handle, role: "companion", text: "regenerated", locale: "en", order: 1, revision: 1 }),
    turn: Object.freeze({ handle, state: "queued", projectionRevision: 1, canCancel: false }),
  });
  const recorder = { swipes: 0, regenerations: 0 };
  const pipelineService = Object.freeze({
    async submitAfterResponseCommit() {
      throw new Error("not_used");
    },
    async readSubmissionStatus() {
      throw new Error("not_used");
    },
    async cancel() {
      throw new Error("not_used");
    },
    async selectSwipe() {
      recorder.swipes += 1;
      return Object.freeze({ apiVersion: 1 as const, message: Object.freeze(swipeMessage) });
    },
    async regenerate() {
      recorder.regenerations += 1;
      return regenerated;
    },
    async close() {},
  }) as unknown as ChatPipelineService;
  const server = await startComposedReferenceGameStaticShellComposition({
    profile: composeReferenceGameBrowserProfile({ tavernProfile: composeReferenceTavernProfile() }),
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as unknown as ReferencePipelineStateFacade,
    pipelineService,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  });
  try {
    const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    assert.equal(bootstrap.status, 200);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = await bootstrap.json();

    const swipe = await fetch(`${server.origin}/api/tavern/v1/messages/swipe`, {
      method: "POST",
      headers: {
        Origin: server.origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-CSRF-Token": root.chat.csrfToken,
      },
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, messageHandle: handle, direction: "next" }),
    });
    const swipeBody = await swipe.text();
    assert.equal(swipe.status, 200, `swipe must be served, got ${swipe.status} ${swipeBody}`);
    assert.deepEqual(JSON.parse(swipeBody), { apiVersion: 1, message: swipeMessage });

    const regenerate = await fetch(`${server.origin}/api/tavern/v1/messages/regenerate`, {
      method: "POST",
      headers: {
        Origin: server.origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-CSRF-Token": root.chat.csrfToken,
        "Idempotency-Key": "A".repeat(22),
      },
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, messageHandle: handle }),
    });
    const regenerateBody = await regenerate.text();
    assert.equal(regenerate.status, 202, `regenerate must be served, got ${regenerate.status} ${regenerateBody}`);
    assert.deepEqual(JSON.parse(regenerateBody), regenerated);
    assert.deepEqual(recorder, { swipes: 1, regenerations: 1 });
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("composed shell serves static artifact and composed broker on one origin", async () => {
  const fixture = await artifactFixture();
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  });
  try {
    assert.match(
      server.launchUrl,
      new RegExp(
        `^${server.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/#profile=composed-reference-game&boot=${token}$`,
      ),
    );
    // Static artifact serves the shell.
    const shell = await fetch(`${server.origin}/`);
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /app-abcdef12\.js/);
    // Composed broker bootstrap returns the composed root.
    const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    assert.equal(bootstrap.status, 200);
    const root = await bootstrap.json();
    assert.equal(root.apiVersion, 1);
    assert.equal(root.build.browserContract, "composed_reference_game_browser_api/v1");
    assert.equal(root.game, null);
    assert.notEqual(root.chat, null);
    // Composed broker state returns the same shape.
    const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
    const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(state.status, 200);
    const stateRoot = await state.json();
    assert.equal(stateRoot.build.profileId, "gamebuddy.composed.reference-game");
    assert.equal(stateRoot.game, null);
    // The nested chat snapshot is a valid TavernStateSnapshotV1.
    assert.equal(stateRoot.chat.build.profileId, tavernProfile.profileId);
    // No management bundle is mounted, so this origin serves no Memory route: the snapshot says so
    // in a named cause rather than a literal (`memory-state-projection.ts`), which is the reading the
    // paired test below contradicts by mounting the bundle.
    assert.deepEqual(stateRoot.chat.memory, {
      readAvailable: false,
      mutationAvailable: false,
      projectionRevision: null,
    });
    // Reference pipeline API is reachable for chat operations via broker auth.
    // The delegated handler does not serve its own bootstrap.
    const refBootstrap = await fetch(`${server.origin}/api/tavern/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    assert.equal(refBootstrap.status, 404);
    // No second Set-Cookie was emitted.
    assert.equal(refBootstrap.headers.get("set-cookie"), null);

    // Tavern state with the broker cookie succeeds using the broker's session.
    const tavernState = await fetch(`${server.origin}/api/tavern/v1/state`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(tavernState.status, 200);
    const tavernSnapshot = await tavernState.json();
    assert.equal(tavernSnapshot.build.profileId, tavernProfile.profileId);
    // No second Set-Cookie header on the delegated response.
    assert.equal(tavernState.headers.get("set-cookie"), null);
    // The CSRF token matches the broker's CSRF token.
    assert.equal(tavernSnapshot.csrfToken, root.chat.csrfToken);

    // Wrong cookie fails for Tavern routes.
    const wrongCookie = await fetch(`${server.origin}/api/tavern/v1/state`, {
      headers: { Cookie: "gb_composed_reference_game_session=wrong", "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(wrongCookie.status, 401);

    // Missing cookie fails for Tavern routes.
    const noCookie = await fetch(`${server.origin}/api/tavern/v1/state`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(noCookie.status, 401);

    // Game route is not available in Chat-only mode.
    const game = await fetch(`${server.origin}/api/composed-reference-game/v1/game`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(game.status, 404);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("composed shell delegates Tavern operations with broker CSRF and fails on wrong credential", async () => {
  const fixture = await artifactFixture();
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  });
  try {
    // Bootstrap the composed broker.
    const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    assert.equal(bootstrap.status, 200);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = await bootstrap.json();
    const brokerCsrf = root.chat.csrfToken;

    // Tavern state with broker cookie succeeds.
    const state = await fetch(`${server.origin}/api/tavern/v1/state`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(state.status, 200);
    assert.equal(state.headers.get("set-cookie"), null);
    const snapshot = await state.json();
    assert.equal(snapshot.csrfToken, brokerCsrf);

    // Tavern state with wrong CSRF in broker cookie context still works
    // (state is GET, no CSRF check). But operations with wrong CSRF fail.
    // Without pipelineService, mutation routes return 503.
    const submit = await fetch(`${server.origin}/api/tavern/v1/messages`, {
      method: "POST",
      headers: {
        Origin: server.origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-CSRF-Token": "wrong",
        "Idempotency-Key": "A".repeat(22),
      },
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, text: "Hello", locale: "en" }),
    });
    // CSRF mismatch gives 403.
    assert.equal(submit.status, 403);

    // Correct CSRF but no pipelineService gives 503.
    const noService = await fetch(`${server.origin}/api/tavern/v1/messages`, {
      method: "POST",
      headers: {
        Origin: server.origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        "X-CSRF-Token": brokerCsrf,
        "Idempotency-Key": "A".repeat(22),
      },
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, text: "Hello", locale: "en" }),
    });
    assert.equal(noService.status, 503);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("composed shell wires all discovery callbacks through authenticated HTTP", async () => {
  const fixture = await artifactFixture();
  const candidateId = "Q".repeat(42) + "A";
  const calls: string[] = [];
  let issuer: ComposedReferenceGameBrowserLifecycleActivationIssuer | undefined;
  const discovery = {
    read: async (admission: any) => {
      calls.push("read");
      return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer!,
        admission,
        "discovery_read",
        () => ({ apiVersion: 1 as const, candidates: [], diagnostics: [] }),
      )!;
    },
    confirm: async (admission: any, command: any) => {
      calls.push("confirm");
      return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer!,
        admission,
        "discovery_confirm",
        () => {
          assert.deepEqual(command, { apiVersion: 1, candidateId });
          return { apiVersion: 1 as const, status: "registered" as const };
        },
      )!;
    },
    retry: async (admission: any) => {
      calls.push("retry");
      return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer!,
        admission,
        "discovery_retry",
        () => ({ apiVersion: 1 as const, candidates: [], diagnostics: [] }),
      )!;
    },
    cancel: async (admission: any) => {
      calls.push("cancel");
      return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer!,
        admission,
        "discovery_cancel",
        () => ({ apiVersion: 1 as const, status: "cancelled" as const }),
      )!;
    },
    manualPicker: async (admission: any) => {
      calls.push("manual-picker");
      return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer!,
        admission,
        "discovery_picker",
        () => ({ apiVersion: 1 as const, status: "accepted" as const }),
      )!;
    },
  };
  const sink = {
    bindBrowserAdmissionIssuer(value: ComposedReferenceGameBrowserLifecycleActivationIssuer) {
      issuer = value;
    },
    gameDiscovery: discovery,
  };
  const server = await startComposedReferenceGameStaticShellComposition({
    profile: discoveryProfile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    readGame: async (context) => ({
      ...GameBrowserFixtureV1.state(),
      csrfToken: context.csrfToken,
      browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
      build: { ...GameBrowserFixtureV1.state().build, profileId: discoveryProfile.gameProfile!.profileId },
    }),
    artifactRoot: fixture.root,
    inspector: inspector(),
    lifecycleActivationBindingSink: sink as any,
  });
  try {
    const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    const root = await bootstrap.json();
    const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
    const readHeaders = { Origin: server.origin, Cookie: cookie };
    const mutationHeaders = {
      Origin: server.origin,
      Cookie: cookie,
      "X-CSRF-Token": root.chat.csrfToken,
      "Content-Type": "application/json",
    };
    const base = `${server.origin}/api/composed-reference-game/v1/game/installation/discovery`;
    assert.equal((await fetch(base, { headers: readHeaders })).status, 200);
    for (const [path, body] of [
      ["confirm", { apiVersion: 1, candidateId }],
      ["retry", { apiVersion: 1 }],
      ["cancel", { apiVersion: 1 }],
      ["manual-picker", { apiVersion: 1 }],
    ] as const)
      assert.equal(
        (await fetch(`${base}/${path}`, { method: "POST", headers: mutationHeaders, body: JSON.stringify(body) }))
          .status,
        200,
      );
    assert.deepEqual(calls, ["read", "confirm", "retry", "cancel", "manual-picker"]);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("composed shell does not listen when private lifecycle issuer binding fails", async () => {
  const fixture = await artifactFixture();
  try {
    await assert.rejects(
      startComposedReferenceGameStaticShellComposition({
        profile,
        bootstrapToken: token,
        referenceStateFacade: fakeFacade as any,
        eventStream,
        artifactRoot: fixture.root,
        inspector: inspector(),
        lifecycleActivationBindingSink: Object.freeze({
          bindBrowserAdmissionIssuer() {
            throw new Error("binding-rejected");
          },
        }),
      }),
      /binding-rejected/,
    );
  } finally {
    await fixture.dispose();
  }
});

test("composed shell closes and drains both handlers including delegated Tavern routes", async () => {
  const fixture = await artifactFixture();
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  });
  try {
    // Bootstrap to prove the shell was alive.
    const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
    });
    assert.equal(bootstrap.status, 200);

    // Close resolves without error, draining both handlers.
    await server.close();

    // The server is no longer listening; a new connection attempt fails.
    // The handlers' closed flags are set before the server closes, so the
    // close order is correct: reject → drain → release.
    await assert.rejects(
      () =>
        fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
          method: "POST",
          headers: { Origin: server.origin, "Content-Type": "application/json" },
          body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
        }),
      (error: unknown) =>
        error instanceof Error &&
        (error.cause instanceof AggregateError ||
          error.message.includes("fetch") ||
          error.message.includes("connect") ||
          error.message.includes("ECONNREFUSED") ||
          error.message.includes("socket")),
    );
  } finally {
    await server.close().catch(() => {});
    await fixture.dispose();
  }
}); // ─── game.resume / game.create / game.resume.cancel wiring (B-path gap) ────

/**
 * The other half of the drain: a request that was already accepted is ANSWERED before any socket
 * is destroyed.
 *
 * The measured run (`w-game-launch.txt`, 2026-11-15) lost exactly this answer - the launch was in
 * flight when the Host began to leave, `close()` destroyed the connection before the route had
 * written its refusal, and the panel recorded one request with no answer followed by nine
 * `net::ERR_CONNECTION_REFUSED` `/state` reads. The order inside `close()` is what decides it, so
 * the reading here is a real socket's bytes: the request is accepted, the close starts while the
 * route is still inside its own call, and only then does the route learn it failed.
 */
const managementTavernProfile = composeTavernProfile({
  profileId: "gamebuddy.tavern-management.chat-list-title",
  releaseTier: "tavern_management",
  routeIds: [
    "bootstrap",
    "state.read",
    "draft.read",
    "draft.save",
    "draft.discard",
    "chat.list",
    "chat.rename",
    "memory.read",
    "memory.mutate",
    "world-info.read",
    "world-info.bind",
    "settings.voice.read",
    "settings.voice.consent",
  ],
  operationIds: [
    "draft.save",
    "draft.discard",
    "chat.rename",
    "memory.mutate",
    "world-info.bind",
    "settings.voice.read",
    "settings.voice.consent",
  ],
  navigationItemIds: ["chat", "memory", "characters"],
});

type ManagementBundle = NonNullable<ComposedReferenceGameStaticShellCompositionOptions["management"]>;

const managedDraft = (revision: number, text: string | null) =>
  Object.freeze({ apiVersion: 1 as const, revision, text });

/** The core management services the profile above declares; all of them bound. */
function managementBundle(): ManagementBundle {
  return Object.freeze({
    profile: managementTavernProfile,
    managementService: Object.freeze({
      listChats: async () =>
        Object.freeze({
          apiVersion: 1 as const,
          chats: [
            Object.freeze({
              handle,
              title: "Managed Chat",
              status: "active" as const,
              managementRevision: 1,
              isSelected: true,
              updatedAtMs: 1_760_000_000_000,
              preview: "The parsnips took.",
            }),
          ],
        }),
      renameChatTitle: async () => Object.freeze({ apiVersion: 1 as const, title: "Renamed", managementRevision: 2 }),
      commitOpeningVariant: async () => {
        throw new Error("unused_opening_variant");
      },
      transitionLifecycle: async () => {
        throw new Error("unused_lifecycle");
      },
      readDraft: async () => managedDraft(2, null),
      saveDraft: async () => managedDraft(3, "Managed draft"),
      discardDraft: async () => managedDraft(4, null),
      close: async () => undefined,
    }),
    memoryService: Object.freeze({
      read: async () => Object.freeze({ apiVersion: 1 as const, projectionRevision: handle, memories: [] }),
      mutate: async () => {
        throw new Error("unused_memory_mutate");
      },
      close: async () => undefined,
    }),
    worldInfoService: Object.freeze({
      read: async () => Object.freeze({ state: "none" as const, revision: handle, items: [] }),
      setBinding: async () => {
        throw new Error("unused_bind");
      },
      detail: async () => {
        throw new Error("unused_world_info_detail");
      },
      create: async () => {
        throw new Error("unused_world_info_create");
      },
      update: async () => {
        throw new Error("unused_world_info_update");
      },
      delete: async () => {
        throw new Error("unused_world_info_delete");
      },
      close: async () => undefined,
    }),
    playerPreferenceStore: Object.freeze({
      read: async () =>
        Object.freeze({
          revision: 0,
          locale: null,
          disclosureVersion: null,
          consent: "undecided" as const,
          decidedAtMs: null,
          outputDevice: null,
          persona: null,
          paced: false,
          gamePromptAddition: "",
          appearance: "system" as const,
        }),
      update: async () => {
        throw new Error("unused_preference_update");
      },
    }),
  });
}

/** One-time composed broker bootstrap; returns the broker cookie and CSRF token. */
async function bootstrapBroker(server: ComposedReferenceGameStaticShellComposition) {
  const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
    method: "POST",
    headers: { Origin: server.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
  });
  assert.equal(bootstrap.status, 200);
  const root = (await bootstrap.json()) as { chat: { csrfToken: string } };
  return {
    cookie: bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!,
    csrfToken: root.chat.csrfToken,
  };
}

test("composed shell serves the mounted management domains under the one broker session", async () => {
  const fixture = await artifactFixture();
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
    management: managementBundle(),
  });
  try {
    const { cookie, csrfToken } = await bootstrapBroker(server);
    const mutationHeaders = {
      Origin: server.origin,
      Cookie: cookie,
      "Content-Type": "application/json",
      "X-CSRF-Token": csrfToken,
    };
    // draft.save and draft.discard are declared by the management profile and
    // were answered 404 by the frozen Chat contract before the management
    // domains were mounted; they are served now, from the injected service,
    // under the composed broker's own session and CSRF token.
    const saved = await fetch(`${server.origin}/api/tavern/v1/draft`, {
      method: "PUT",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, expectedRevision: 2, text: "Managed draft" }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { apiVersion: 1, revision: 3, text: "Managed draft" });

    const discarded = await fetch(`${server.origin}/api/tavern/v1/draft`, {
      method: "DELETE",
      headers: mutationHeaders,
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, expectedRevision: 3 }),
    });
    assert.equal(discarded.status, 200);
    assert.deepEqual(await discarded.json(), { apiVersion: 1, revision: 4, text: null });

    // A management read route reaches the same service through the same mount,
    // with the query the frozen `chat.list` contract requires.
    const chats = await fetch(`${server.origin}/api/tavern/v1/chats?apiVersion=1`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(chats.status, 200);
    const chatsBody = (await chats.json()) as { chats: readonly { title: string }[] };
    assert.deepEqual(
      chatsBody.chats.map((chat) => chat.title),
      ["Managed Chat"],
    );

    // The Chat routes the frozen contract owns still answer from the Chat
    // dispatcher: the two profiles coexist on the one prefix.
    const draft = await fetch(`${server.origin}/api/tavern/v1/draft`, {
      headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(draft.status, 200);
    assert.deepEqual(await draft.json(), { apiVersion: 1, revision: 2, text: "Saved draft" });

    // Management routes their own session can never reach without the broker.
    const unauthenticated = await fetch(`${server.origin}/api/tavern/v1/draft`, {
      method: "PUT",
      headers: { Origin: server.origin, "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, expectedRevision: 2, text: "Managed draft" }),
    });
    assert.equal(unauthenticated.status, 401);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("the composed root's Chat half carries the exact World Info the route serves, from one authority", async () => {
  const fixture = await artifactFixture();
  const townItem = `${"E".repeat(42)}A`;
  const mineItem = `${"F".repeat(42)}A`;
  const firstRevision = `${"H".repeat(42)}A`;
  const secondRevision = `${"J".repeat(42)}A`;
  // The one mutable library both projections read. `reads` counts the service
  // calls, so a cached copy or a second read path shows up as a wrong number.
  let reads = 0;
  let library: {
    state: "selected" | "pending";
    revision: string;
    items: readonly Readonly<{
      handle: string;
      title: string;
      summary: string | null;
      selected: boolean;
      pending: boolean;
    }>[];
  } = {
    state: "selected",
    revision: firstRevision,
    items: [
      Object.freeze({ handle: townItem, title: "Pelican Town", summary: null, selected: true, pending: false }),
      Object.freeze({ handle: mineItem, title: "The Mines", summary: "Deep.", selected: false, pending: false }),
    ],
  };
  const base = managementBundle();
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
    management: Object.freeze({
      ...base,
      worldInfoService: Object.freeze({
        ...base.worldInfoService!,
        read: async () => {
          reads += 1;
          return library;
        },
      }),
    }),
  });
  try {
    const { cookie } = await bootstrapBroker(server);
    const readRoot = async () => {
      const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
        headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      });
      assert.equal(state.status, 200);
      const root = (await state.json()) as { chat: { chat: { worldInfo: unknown } } };
      return root.chat.chat.worldInfo;
    };
    const readRoute = async () => {
      const route = await fetch(`${server.origin}/api/tavern/v1/world-info`, {
        headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      });
      assert.equal(route.status, 200);
      return await route.json();
    };

    // The snapshot's projection IS the route's payload: same state, same
    // revision, same item handles in the same order - not a second shape that
    // happens to agree today.
    const snapshotWorldInfo = await readRoot();
    const routeWorldInfo = await readRoute();
    assert.deepEqual(snapshotWorldInfo, routeWorldInfo);
    assert.deepEqual(
      (snapshotWorldInfo as { items: readonly { handle: string }[] }).items.map((item) => item.handle),
      [townItem, mineItem],
    );
    assert.equal((snapshotWorldInfo as { revision: string }).revision, firstRevision);

    // A library change moves both, and the snapshot follows it on the next read:
    // there is no cached projection inside the shell.
    library = {
      state: "pending",
      revision: secondRevision,
      items: [
        Object.freeze({ handle: mineItem, title: "The Mines", summary: "Deeper.", selected: false, pending: true }),
      ],
    };
    const changedSnapshot = await readRoot();
    assert.deepEqual(changedSnapshot, await readRoute());
    assert.deepEqual(changedSnapshot, library);
    // One service read per projection taken - the bootstrap root, two `/state`
    // reads and two route reads, five in all - so a cached copy, a second read
    // path, or a projection that reads the library twice would move this number.
    assert.equal(reads, 5);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("the composed snapshot's memory capability is the Memory route's own answer", async () => {
  const fixture = await artifactFixture();
  const revision = `${"M".repeat(42)}A`;
  const base = managementBundle();
  let reads = 0;
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
    management: Object.freeze({
      ...base,
      memoryService: Object.freeze({
        ...base.memoryService!,
        read: async () => {
          reads += 1;
          return Object.freeze({
            apiVersion: 1 as const,
            projectionRevision: revision,
            memories: [],
            chapters: [],
            notes: [],
          });
        },
      }),
    }),
  });
  try {
    const { cookie } = await bootstrapBroker(server);
    const read = async (path: string) => {
      const response = await fetch(`${server.origin}${path}`, {
        headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      });
      assert.equal(response.status, 200);
      return await response.json();
    };
    const snapshot = (await read("/api/composed-reference-game/v1/state")) as {
      chat: { memory: { readAvailable: boolean; mutationAvailable: boolean; projectionRevision: string | null } };
    };
    const route = (await read("/api/tavern/v1/memory")) as { projectionRevision: string };
    // One authority: the flag and the revision are the read the route beside it answers from, so a
    // hardcoded capability projection - the defect a live run printed as `memory.read=false` beside a
    // 200 route - fails here on the field's own name.
    assert.equal(
      snapshot.chat.memory.readAvailable,
      true,
      "the snapshot projects memory.readAvailable=false while GET /api/tavern/v1/memory answered 200 on this same origin: derive it from the Memory service in memory-state-projection.ts instead of writing a capability literal",
    );
    assert.equal(
      snapshot.chat.memory.mutationAvailable,
      true,
      "the snapshot projects memory.mutationAvailable=false while this mount serves memory.mutate: derive it from the route the Host mounts (memoryMutationServed)",
    );
    assert.equal(
      snapshot.chat.memory.projectionRevision,
      route.projectionRevision,
      "the snapshot's Memory projection revision is not the one the Memory route answers with, so the flag is not the read it claims to be",
    );
    assert.equal(snapshot.chat.memory.projectionRevision, revision);
    // The Chat half's own route answers the same capability: `state.read` stays with the reference
    // dispatcher, so a shell that reads the conversation from there must not be told a different
    // Memory answer than the composed root gives it.
    const chatHalf = (await read("/api/tavern/v1/state")) as {
      memory: { readAvailable: boolean; mutationAvailable: boolean; projectionRevision: string | null };
    };
    assert.deepEqual(chatHalf.memory, snapshot.chat.memory);
    // One probe per projection taken - the bootstrap root, this `/state` read, the Memory route read
    // beside it, and the Chat half's own `/state` - so a cached copy or a flag written without
    // reading would move this number.
    assert.equal(reads, 4);
  } finally {
    await server.close();
    await fixture.dispose();
  }
});

test("composed shell fails closed for management routes whose services were not given", async () => {
  const fixture = await artifactFixture();
  const shared = {
    profile,
    bootstrapToken: token,
    referenceStateFacade: fakeFacade as any,
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  };
  try {
    // A profile that advertises a route whose exact service was not given fails
    // closed before the listener starts: the shell never mounts a management
    // route it cannot serve, never a disabled lookalike. `memory.read` is
    // declared, and the Memory service is exactly what this mount omits.
    const partial = managementBundle();
    await assert.rejects(
      () =>
        startComposedReferenceGameStaticShellComposition({
          ...shared,
          management: {
            profile: managementTavernProfile,
            managementService: partial.managementService!,
            worldInfoService: partial.worldInfoService!,
            playerPreferenceStore: partial.playerPreferenceStore!,
          },
        }),
      /tavern_management_composition_unavailable/,
    );

    // With no management domains at all, the same routes stay exactly as absent
    // as they were: the frozen Chat contract owns this prefix and answers 404.
    const server = await startComposedReferenceGameStaticShellComposition(shared);
    try {
      const { cookie, csrfToken } = await bootstrapBroker(server);
      const saved = await fetch(`${server.origin}/api/tavern/v1/draft`, {
        method: "PUT",
        headers: {
          Origin: server.origin,
          Cookie: cookie,
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, expectedRevision: 2, text: "Managed draft" }),
      });
      assert.equal(saved.status, 404);
      assert.equal(((await saved.json()) as { code: string }).code, "profile_operation_unavailable");

      const chats = await fetch(`${server.origin}/api/tavern/v1/chats?apiVersion=1`, {
        headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      });
      assert.equal(chats.status, 404);
    } finally {
      await server.close();
    }
  } finally {
    await fixture.dispose();
  }
});

test("the composed Chat snapshot carries the voice surface where the snapshot contract puts it", async () => {
  // Failure caught: the composed projection wrote `voice` INSIDE the snapshot's `chat`
  // object, which is a strict object of six named fields. Every non-null Chat snapshot
  // therefore failed its own validator, so the composed bootstrap consumed its one-shot
  // token and answered `state_unavailable` - and every retry, the token now spent,
  // answered `unauthorized`. The product could only report that it did not open. The
  // field belongs to the snapshot itself, exactly where the reference projection and
  // the browser client read it.
  const fixture = await artifactFixture();
  for (const voice of [{ state: "ready" as const }, null]) {
    const server = await startComposedReferenceGameStaticShellComposition({
      profile,
      bootstrapToken: `${"C".repeat(42)}A`,
      referenceStateFacade: Object.freeze({
        read: async () => ({ ...fakeReadState(), voice }),
        readDraft: async () => Object.freeze({ apiVersion: 1, revision: 2, text: "Saved draft" }),
      }) as unknown as ComposedReferenceGameStaticShellCompositionOptions["referenceStateFacade"],
      eventStream,
      artifactRoot: fixture.root,
      inspector: inspector(),
    });
    try {
      const bootstrap = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
        method: "POST",
        headers: { Origin: server.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ apiVersion: 1, bootstrapToken: `${"C".repeat(42)}A` }),
      });
      assert.equal(bootstrap.status, 200);
      const root = (await bootstrap.json()) as { chat: { chat: Record<string, unknown>; voice?: unknown } };
      assert.equal(Object.hasOwn(root.chat.chat, "voice"), false);
      if (voice === null) {
        // Absent, not null: the client renders no mic icon for an absent field.
        assert.equal(Object.hasOwn(root.chat, "voice"), false);
      } else {
        assert.deepEqual(root.chat.voice, { state: "ready" });
      }
    } finally {
      await server.close();
    }
  }
  await fixture.dispose();
});

test("composed shell exposes the renewal bootstrap token seam with single-use rotation", async () => {
  const fixture = await artifactFixture();
  const launchToken = `${"D".repeat(42)}A`;
  const server = await startComposedReferenceGameStaticShellComposition({
    profile,
    bootstrapToken: launchToken,
    referenceStateFacade:
      fakeFacade as unknown as ComposedReferenceGameStaticShellCompositionOptions["referenceStateFacade"],
    eventStream,
    artifactRoot: fixture.root,
    inspector: inspector(),
  });
  try {
    const initial = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: launchToken }),
    });
    assert.equal(initial.status, 200);
    const initialCookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;

    const renewal = server.issueRenewalBootstrapToken({ ttlMs: 5_000 });
    assert.notEqual(renewal, launchToken);
    const rotated = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: renewal }),
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.headers.get("set-cookie")!.split(";", 1)[0]!, initialCookie);

    const replay = await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: renewal }),
    });
    assert.equal(replay.status, 401);
    assert.equal(replay.headers.get("x-gamebuddy-bootstrap-cause"), "bootstrap_token_consumed");
  } finally {
    await server.close();
    await fixture.dispose();
  }
});
