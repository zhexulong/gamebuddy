import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import test from "node:test";
import { composeReferenceGameBrowserProfile } from "./composed-browser-contract/index.js";
import {
  type ComposedReferenceGameBrowserLifecycleActivationAdmission,
  type ComposedReferenceGameBrowserLifecycleActivationIssuer,
  type ComposedReferenceGameBrowserReadContext,
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  createComposedReferenceGameBrowserRequestHandler,
  issueComposedReferenceGameBrowserLifecycleActivationAdmission,
} from "./composed-reference-game-browser.js";
import { composeGameProfile, GameBrowserFixtureV1 } from "./game-browser-contract/index.js";
import { createGameEventStream } from "./game-browser/game-event-stream.js";
import { composeTavernProfile, TavernBrowserFixtureV1 } from "./tavern/browser-contract/index.js";
import { StardewPlayerSettingsRevisionConflict } from "./games/stardew/stardew-player-settings.js";

const bootstrapToken = "QWxhZGRpbjpvcGVuIHNlc2FtZQ";
const tavernProfile = composeTavernProfile({
  profileId: "gamebuddy.chat-core.reference-pipeline",
  releaseTier: "chat_core",
  routeIds: ["bootstrap", "state.read", "draft.read", "chat.submit", "chat.cancel", "chat.submission_status", "events"],
  operationIds: ["chat.submit", "chat.cancel"],
  navigationItemIds: ["chat"],
});
const gameProfile = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read"],
  navigationItemIds: ["game"],
});
const gameProfileWithSetup = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.prerequisites.setup"],
  navigationItemIds: ["game"],
});
const gameProfileWithDisconnect = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.disconnect"],
  navigationItemIds: ["game"],
});
const gameProfileWithStop = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.stop"],
  navigationItemIds: ["game"],
});
const gameProfileWithResume = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.resume"],
  navigationItemIds: ["game"],
});
const gameProfileWithResumeCancel = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.resume.cancel"],
  navigationItemIds: ["game"],
});
const gameProfileWithCreate = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.create"],
  navigationItemIds: ["game"],
});
const gameProfileWithReopen = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.reopen"],
  navigationItemIds: ["game"],
});
const gameProfileWithLaunch = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.launch"],
  navigationItemIds: ["game"],
});
const gameProfileWithEndgame = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.endgame"],
  navigationItemIds: ["game"],
});
const gameProfileWithSettings = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.stardew.settings.read", "game.stardew.settings.update"],
  navigationItemIds: ["game"],
});
const gameProfileWithCabins = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: [
    "game.state.read",
    "game.stardew.cabins.read",
    "game.stardew.cabins.confirm",
    "game.stardew.cabins.occupancy",
  ],
  navigationItemIds: ["game"],
});
const gameProfileWithCabinReadOnly = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.stardew.cabins.read"],
  navigationItemIds: ["game"],
});
const gameProfileWithCabinConfirmOnly = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.stardew.cabins.confirm"],
  navigationItemIds: ["game"],
});
const gameProfileWithDiscovery = composeGameProfile({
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
});

/** The coordinator's own bounded code shape: the only nested message that may cross. */
const BOUNDED_COORDINATOR_CODE = /^stardew_[a-z0-9_]+$/;

/**
 * A lifecycle refusal's exact body. A refusal whose composed code is itself generic - the
 * `game_unavailable` / `state_unavailable` pair, and the cabin press's
 * `stardew_manifest_handoff_uncertain`, which stands for a cabin publication, an expired join and
 * the composer's own admission stages alike - carries the bounded coordinator code as `cause` (that
 * is what keeps distinct faults distinct); a refusal whose code already names its fault keeps
 * exactly the body it had, and a message that is not one of the coordinator's own bounded codes is
 * never projected at all.
 */
function lifecycleProblemBody(internalMessage: string, expectedCode: string) {
  const generic =
    expectedCode === "game_unavailable" ||
    expectedCode === "state_unavailable" ||
    expectedCode === "stardew_manifest_handoff_uncertain";
  return generic && BOUNDED_COORDINATOR_CODE.test(internalMessage)
    ? { code: expectedCode, cause: internalMessage }
    : { code: expectedCode };
}

function stateForChat(context: ComposedReferenceGameBrowserReadContext) {
  const base = TavernBrowserFixtureV1.snapshot();
  return {
    ...base,
    build: { ...base.build, profileId: tavernProfile.profileId },
    csrfToken: context.csrfToken,
    browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
  };
}

function stateForGame(context: ComposedReferenceGameBrowserReadContext) {
  const base = GameBrowserFixtureV1.state();
  return {
    ...base,
    build: { ...base.build, profileId: gameProfile.profileId },
    csrfToken: context.csrfToken,
    browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
  };
}

async function start(handler: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>) {
  const server = createServer((request, response) =>
    handler.handle(request, response, `http://127.0.0.1:${(server.address() as { port: number }).port}`),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    origin,
    server,
    async close() {
      await handler.close();
      await closeServer(server);
    },
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function bootstrap(origin: string) {
  return fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
  });
}

function lifecycleRequest(
  origin: string,
  cookie: string,
  csrfToken: string,
  overrides: Partial<Pick<IncomingMessage, "method" | "url">> & {
    headers?: IncomingMessage["headers"];
  } = {},
): IncomingMessage {
  const originUrl = new URL(origin);
  return {
    method: overrides.method ?? "POST",
    url: overrides.url ?? "/api/composed-reference-game/v1/lifecycle/activate",
    headers: {
      host: originUrl.host,
      origin,
      "content-type": "application/json",
      cookie,
      "x-csrf-token": csrfToken,
      ...overrides.headers,
    },
  } as unknown as IncomingMessage;
}

test("installation discovery confirms a legal opaque candidate and invokes each operation once", async () => {
  const calls: string[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDiscovery: {
      read: async (admission) =>
        consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "discovery_read",
          () => {
            calls.push("read");
            return { apiVersion: 1 as const, candidates: [], diagnostics: [] };
          },
        )!,
      confirm: async (admission, command) =>
        consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "discovery_confirm",
          () => {
            calls.push("confirm");
            assert.deepEqual(command, { apiVersion: 1, candidateId: "Q".repeat(42) + "A" });
            return { apiVersion: 1 as const, status: "registered" as const };
          },
        )!,
      retry: async (admission) =>
        consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "discovery_retry",
          () => {
            calls.push("retry");
            return { apiVersion: 1 as const, candidates: [], diagnostics: [] };
          },
        )!,
      cancel: async (admission) =>
        consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "discovery_cancel",
          () => {
            calls.push("cancel");
            return { apiVersion: 1 as const, status: "cancelled" as const };
          },
        )!,
      manualPicker: async (admission) =>
        consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "discovery_picker",
          () => {
            calls.push("manual-picker");
            return { apiVersion: 1 as const, status: "accepted" as const };
          },
        )!,
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const discoveryPath = `${server.origin}/api/composed-reference-game/v1/game/installation/discovery`;
    const read = await fetch(discoveryPath, { headers: { origin: server.origin, cookie } });
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { apiVersion: 1, candidates: [], diagnostics: [] });
    const candidateId = "Q".repeat(42) + "A";
    const confirmation = await fetch(`${discoveryPath}/confirm`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiVersion: 1, candidateId }),
    });
    assert.equal(confirmation.status, 200);
    assert.deepEqual(await confirmation.json(), { apiVersion: 1, status: "registered" });
    for (const [name, path] of [
      ["retry", "retry"],
      ["cancel", "cancel"],
      ["manual-picker", "manual-picker"],
    ] as const) {
      const response = await fetch(
        `${server.origin}/api/composed-reference-game/v1/game/installation/discovery/${path}`,
        {
          method: "POST",
          headers: {
            origin: server.origin,
            cookie,
            "x-csrf-token": root.chat.csrfToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({ apiVersion: 1 }),
        },
      );
      assert.equal(response.status, 200);
      assert.deepEqual(
        await response.json(),
        name === "retry"
          ? { apiVersion: 1, candidates: [], diagnostics: [] }
          : { apiVersion: 1, status: name === "cancel" ? "cancelled" : "accepted" },
      );
    }
    assert.deepEqual(calls, ["read", "confirm", "retry", "cancel", "manual-picker"]);
  } finally {
    await server.close();
  }
});

/**
 * The discovery reply carries the diagnostics its own scan produced.
 *
 * The panel can only tell "we could not read a source" from "we read everything and
 * found nothing" if the route publishes the provider's diagnostics verbatim. A
 * projection that dropped them would leave the surface deriving its sentence from
 * `candidates.length` alone - which told a player with the game installed that no
 * installation exists. A scan that throws answers a typed refusal, never an empty scan.
 */
test("installation discovery publishes the scan's own diagnostics", async () => {
  const replies = [
    {
      apiVersion: 1 as const,
      candidates: [],
      diagnostics: ["registry-unavailable", "source-unavailable", "no-candidates"],
    },
    { apiVersion: 1 as const, candidates: [], diagnostics: ["no-candidates"] },
  ];
  let reads = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDiscovery: {
      read: async () => {
        const reply = replies[reads++];
        if (reply === undefined) throw new Error("stardew_installation_discovery_unavailable");
        return reply;
      },
      confirm: async () => ({ apiVersion: 1, status: "unavailable" as const }),
      retry: async () => replies[0]!,
      cancel: async () => ({ apiVersion: 1, status: "cancelled" as const }),
      manualPicker: async () => ({ apiVersion: 1, status: "unavailable" as const }),
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const discoveryPath = `${server.origin}/api/composed-reference-game/v1/game/installation/discovery`;
    for (const reply of replies) {
      const read = await fetch(discoveryPath, { headers: { origin: server.origin, cookie } });
      assert.equal(read.status, 200);
      assert.deepEqual(await read.json(), reply);
    }
    const refused = await fetch(discoveryPath, { headers: { origin: server.origin, cookie } });
    assert.equal(refused.status, 503);
    assert.deepEqual(
      await refused.json(),
      lifecycleProblemBody("stardew_installation_discovery_unavailable", "game_unavailable"),
    );
  } finally {
    await server.close();
  }
});

test("installation discovery boundary rejects unexpected query, wrong content type, and method drift", async () => {
  const calls: string[] = [];
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDiscovery: {
      read: async () => {
        calls.push("read");
        return { apiVersion: 1, candidates: [], diagnostics: [] };
      },
      confirm: async () => {
        calls.push("confirm");
        return { apiVersion: 1, status: "registered" };
      },
      retry: async () => {
        calls.push("retry");
        return { apiVersion: 1, candidates: [], diagnostics: [] };
      },
      cancel: async () => {
        calls.push("cancel");
        return { apiVersion: 1, status: "cancelled" };
      },
      manualPicker: async () => {
        calls.push("manual-picker");
        return { apiVersion: 1, status: "accepted" };
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const base = `${server.origin}/api/composed-reference-game/v1/game/installation/discovery`;
    const authHeaders = {
      origin: server.origin,
      cookie,
      "x-csrf-token": root.chat.csrfToken,
      "content-type": "application/json",
    };
    const query = await fetch(`${base}?unexpected=1`, { headers: authHeaders });
    assert.equal(query.status, 409);
    assert.deepEqual(await query.json(), { code: "malformed_request" });
    const wrongContentType = await fetch(`${base}/retry`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "text/plain" },
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(wrongContentType.status, 401);
    const wrongMethod = await fetch(base, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(wrongMethod.status, 404);
    const wrongMutationMethod = await fetch(`${base}/retry`, {
      method: "GET",
      headers: { origin: server.origin, cookie, "sec-fetch-site": "same-origin" },
    });
    assert.equal(wrongMutationMethod.status, 404);
    assert.deepEqual(calls, []);
  } finally {
    await server.close();
  }
});

test("installation discovery mutation requests reject empty, malformed, wrong-version, and extra fields", async () => {
  const calls: string[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDiscovery: {
      read: async () => ({ apiVersion: 1, candidates: [], diagnostics: [] }),
      confirm: async () => {
        calls.push("confirm");
        return { apiVersion: 1, status: "registered" };
      },
      retry: async () => {
        calls.push("retry");
        return { apiVersion: 1, candidates: [], diagnostics: [] };
      },
      cancel: async () => {
        calls.push("cancel");
        return { apiVersion: 1, status: "cancelled" };
      },
      manualPicker: async () => {
        calls.push("manual-picker");
        return { apiVersion: 1, status: "accepted" };
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    for (const path of ["confirm", "retry", "cancel", "manual-picker"] as const)
      for (const body of ["", "{", JSON.stringify({ apiVersion: 2 }), JSON.stringify({ apiVersion: 1, extra: true })]) {
        const response = await fetch(
          `${server.origin}/api/composed-reference-game/v1/game/installation/discovery/${path}`,
          {
            method: "POST",
            headers: {
              origin: server.origin,
              cookie,
              "x-csrf-token": root.chat.csrfToken,
              "content-type": "application/json",
            },
            body,
          },
        );
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { code: "malformed_request" });
      }
    assert.equal(calls.length, 0);
  } finally {
    await server.close();
  }
});

test("installation discovery admissions bind exact operation, expire, and consume once", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDiscovery: {
      read: async () => ({ apiVersion: 1, candidates: [], diagnostics: [] }),
      confirm: async () => ({ apiVersion: 1, status: "registered" }),
      retry: async () => ({ apiVersion: 1, candidates: [], diagnostics: [] }),
      cancel: async () => ({ apiVersion: 1, status: "cancelled" }),
      manualPicker: async () => ({ apiVersion: 1, status: "accepted" }),
    },
  });
  const server = await start(handler);
  const originalDateNow = Date.now;
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string; browserSession: { expiresAtMs: number } } };
    const request = lifecycleRequest(server.origin, cookie, root.chat.csrfToken, {
      method: "GET",
      url: "/api/composed-reference-game/v1/game/installation/discovery",
    });
    const issuer = handler.lifecycleActivationIssuer;
    const admission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(issuer, request, server.origin);
    assert.ok(admission);
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        admission,
        "discovery_confirm",
        () => "wrong-operation",
      ),
      undefined,
    );
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        admission,
        "discovery_read",
        () => "read",
      ),
      "read",
    );
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        admission,
        "discovery_read",
        () => "replayed",
      ),
      undefined,
    );
    const expired = issueComposedReferenceGameBrowserLifecycleActivationAdmission(issuer, request, server.origin);
    assert.ok(expired);
    Date.now = () => root.chat.browserSession.expiresAtMs;
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        expired,
        "discovery_read",
        () => "expired",
      ),
      undefined,
    );
  } finally {
    Date.now = originalDateNow;
    await server.close();
  }
});
test("installation discovery read and retry reject mutation projections", async () => {
  for (const operation of ["read", "retry"] as const) {
    const wrongProjection = { apiVersion: 1, status: "accepted" };
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameDiscovery: {
        read: async () => wrongProjection as never,
        confirm: async () => ({ apiVersion: 1, status: "registered" }),
        retry: async () => wrongProjection as never,
        cancel: async () => ({ apiVersion: 1, status: "cancelled" }),
        manualPicker: async () => ({ apiVersion: 1, status: "accepted" }),
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const base = `${server.origin}/api/composed-reference-game/v1/game/installation/discovery`;
      const response =
        operation === "read"
          ? await fetch(base, { headers: { origin: server.origin, cookie } })
          : await fetch(`${base}/retry`, {
              method: "POST",
              headers: {
                origin: server.origin,
                cookie,
                "x-csrf-token": root.chat.csrfToken,
                "content-type": "application/json",
              },
              body: JSON.stringify({ apiVersion: 1 }),
            });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { code: "state_unavailable" });
    } finally {
      await server.close();
    }
  }
});

test("game.prerequisites.setup mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithSetup }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /setup operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameSetup: async () => undefined,
      }),
    /setup operation is mismounted/,
  );
});

test("authenticated game.prerequisites.setup is one-shot, schema-bound, and returns an empty completion", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithSetup }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameSetup: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_setup",
        (facts) => {
          calls.push({ command, facts });
          return true;
        },
      );
      if (consumed !== true) throw new Error("setup_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/prerequisites/setup`;
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w" };
    const completed = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(completed.status, 204);
    assert.equal(await completed.text(), "");
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);

    for (const request of [
      {
        headers: {
          origin: server.origin,
          cookie: "gb_composed_reference_game_session=wrong",
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: command,
      },
      {
        headers: {
          origin: "http://127.0.0.1:1",
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: command,
      },
      {
        headers: { origin: server.origin, cookie, "x-csrf-token": "wrong", "content-type": "application/json" },
        body: command,
      },
      {
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: { ...command, path: "C:\\Games\\Stardew Valley" },
      },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify(request.body),
      });
      assert.equal(response.status, request.body === command ? 401 : 409);
    }
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.launch mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithLaunch }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /launch operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameLaunch: async () => undefined,
      }),
    /launch operation is mismounted/,
  );
});

test("authenticated game.launch is one-shot, schema-bound, and returns an empty completion", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithLaunch }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameLaunch: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_launch",
        (facts) => {
          calls.push({ command, facts });
          return true;
        },
      );
      if (consumed !== true) throw new Error("launch_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/launch`;
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedInstanceGeneration: 1 };
    const launched = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(launched.status, 204);
    assert.equal(await launched.text(), "");
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);

    for (const request of [
      {
        headers: {
          origin: server.origin,
          cookie: "gb_composed_reference_game_session=wrong",
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: command,
      },
      {
        headers: {
          origin: "http://127.0.0.1:1",
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: command,
      },
      {
        headers: { origin: server.origin, cookie, "x-csrf-token": "wrong", "content-type": "application/json" },
        body: command,
      },
      {
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: { ...command, expectedInstanceGeneration: 0 },
      },
      {
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: { ...command, expectedInstanceGeneration: 1, path: "C:\\Games\\Stardew Valley" },
      },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify(request.body),
      });
      assert.equal(response.status, request.body === command ? 401 : 409);
    }
    assert.equal(calls.length, 1);

    const unlaunched = await fetch(`${server.origin}/api/composed-reference-game/v1/game/prerequisites/setup`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w" }),
    });
    assert.equal(unlaunched.status, 404);
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.launch maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_instance_generation_conflict", "game_instance_not_found"],
    ["stardew_game_launch_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_launch_in_progress", "game_operation_in_progress"],
    ["stardew_game_setup_in_progress", "game_operation_in_progress"],
    ["stardew_player_host_launch_not_staged", "game_prerequisites_missing"],
    ["stardew_player_host_launch_failed", "game_unavailable"],
    ["stardew_player_host_launch_quarantined", "game_unavailable"],
    // A reported exit is knowledge, so the launch refused after one keeps the code that
    // names the ending instead of the generic "GameBuddy does not know" answer.
    ["stardew_player_host_exited", "stardew_player_host_exited"],
    ["stardew_lifecycle_closing", "game_unavailable"],
    ["private-launch-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithLaunch }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameLaunch: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/launch`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedInstanceGeneration: 1,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

/** Issues one launch on a fresh composed surface whose launch throws `thrown`. */
async function launchRefusal(thrown: unknown): Promise<string> {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithLaunch }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameLaunch: async () => {
      throw thrown;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/launch`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedInstanceGeneration: 1 }),
    });
    assert.equal(response.status, 409);
    return await response.text();
  } finally {
    await server.close();
  }
}

test("the launch wrapper's distinct causes stop collapsing into one masked answer", async () => {
  // The failure this test exists for: `game_unavailable` stood for a quarantined
  // lifecycle, a closing lifecycle, a wrapper whose cause named an absent runtime
  // collaborator, and a wrapper whose cause was an OS-level spawn failure - so the
  // player, the client and the person fixing it all got the same unactionable
  // answer. Every case below must now answer distinguishably.
  const wrapped = (cause: unknown) => new Error("stardew_player_host_launch_failed", { cause });
  const nested = new Error("native role launch failed");
  (nested as { cause?: unknown }).cause = new Error("stardew_contained_runtime_arm_unavailable");
  const osLevel = new Error("spawn E:\\Steam\\Stardew Valley\\StardewModdingAPI.exe ENOENT");

  const cases: readonly (readonly [Error, Record<string, string>])[] = [
    // A known cause with an honest existing composed code of its own: the code itself
    // now names the fault, so nothing is stacked on top of it.
    [wrapped(new Error("stardew_player_host_launch_runtime_unavailable")), { code: "game_runtime_unavailable" }],
    // An unknown cause keeps the wrapper's code and is told apart by its own bounded name.
    [
      wrapped(new Error("stardew_owned_player_host_bootstrap_owner_quarantined")),
      { code: "game_unavailable", cause: "stardew_owned_player_host_bootstrap_owner_quarantined" },
    ],
    [
      wrapped(new Error("stardew_installation_admission_failed")),
      { code: "game_unavailable", cause: "stardew_installation_admission_failed" },
    ],
    // The bounded code may sit deeper than the first cause.
    [wrapped(nested), { code: "game_unavailable", cause: "stardew_contained_runtime_arm_unavailable" }],
    // The contained launch decision's two shapes (`.tmp/lane-launchdetail.md`): the refusal the runtime's
    // launch step kept is the DECISION's message, with the seam's own class code on the chain behind it.
    // A Guardian transport refusal is the class `game_launch_unreachable` already names; any other bounded
    // refusal reaches the player as the cause of the generic wrapper, instead of one word standing for every
    // failed role launch.
    [
      wrapped(
        new Error("guardian_command_acknowledgement_invalid", {
          cause: new Error("stardew_contained_player_host_launch_failed"),
        }),
      ),
      { code: "game_launch_unreachable" },
    ],
    [
      wrapped(
        new Error("stardew_native_launch_plan_executable_invalid", {
          cause: new Error("stardew_contained_player_host_launch_failed"),
        }),
      ),
      { code: "game_unavailable", cause: "stardew_native_launch_plan_executable_invalid" },
    ],
    // An OS-level failure is not a coordinator code: only the wrapper may cross.
    [wrapped(osLevel), { code: "game_unavailable", cause: "stardew_player_host_launch_failed" }],
    // Refusals that carry no cause fall back to their own bounded name.
    [
      new Error("stardew_player_host_launch_quarantined"),
      { code: "game_unavailable", cause: "stardew_player_host_launch_quarantined" },
    ],
    [new Error("stardew_lifecycle_closing"), { code: "game_unavailable", cause: "stardew_lifecycle_closing" }],
  ];

  const observed = new Set<string>();
  for (const [thrown, expectedBody] of cases) {
    const text = await launchRefusal(thrown);
    assert.deepEqual(JSON.parse(text), expectedBody);
    // Nothing but bounded tokens may cross: no OS text, no path, no raw cause message.
    assert.equal(text.includes("Steam"), false);
    assert.equal(text.includes("ENOENT"), false);
    assert.equal(text.includes("native role launch failed"), false);
    observed.add(text);
  }
  assert.equal(observed.size, cases.length, "two collapsed launch faults still answer identically");

  // `guardian_wire_too_long` answers the SAME composed code, so it is asserted here rather than added
  // to the list above: the list is one entry per answer, and "the launch never reached the game" is
  // one answer for the whole family. The frame was never written, which makes this the strongest
  // member - no native side effect can exist - and it used to be invisible: the runtime's crossing
  // rule rejected the wire's `<wrapper><code>` spelling, so the panel read `game_unavailable`.
  const refusedBeforeWriting = await launchRefusal(
    wrapped(
      new Error("guardian_wire_too_long", {
        cause: new Error("stardew_contained_player_host_launch_failed"),
      }),
    ),
  );
  assert.deepEqual(JSON.parse(refusedBeforeWriting), { code: "game_launch_unreachable" });
});

test("the bounded-cause walk terminates on a cyclic cause chain", async () => {
  // A `cause` chain is attacker-shaped in the general case, so the walk is
  // depth-limited: a cycle must not make the projection unbounded, and the
  // refusal's own bounded message is what such a chain falls back to.
  const first = new Error("native role launch failed");
  const second = new Error("another unbounded producer message");
  (first as { cause?: unknown }).cause = second;
  (second as { cause?: unknown }).cause = first;
  const text = await launchRefusal(new Error("stardew_player_host_launch_failed", { cause: first }));
  assert.deepEqual(JSON.parse(text), {
    code: "game_unavailable",
    cause: "stardew_player_host_launch_failed",
  });
});

/**
 * The launch's Guardian session is one attempt's own connection, and it can end at any moment: the
 * peer refuses the arm, the pipe closes mid-command, or the Desktop Guardian goes away. The measured
 * run (`w-game-launch.txt`, 2026-11-15) answered that with a dead Host - `/game/launch` and every
 * later `/state` read came back `net::ERR_CONNECTION_REFUSED` - so this holds the two things the
 * panel needs from the surface while the process half is fixed where the exit is armed.
 */
test("a launch whose Guardian session is lost answers a named refusal and the Host keeps serving", async () => {
  // The process corner of this handler's boundary: nothing in the request path may ask the process
  // to leave. Recorded rather than reasoned about, because "the handler returned" is not the same
  // claim as "it never called exit".
  const exits: unknown[] = [];
  const realExit = process.exit;
  process.exit = ((code?: string | number | null) => {
    exits.push(code ?? null);
  }) as unknown as typeof process.exit;
  let launchCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithLaunch }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameLaunch: async () => {
      launchCalls += 1;
      // Exactly what the coordinator wraps an arm refused by a lost session in
      // (`runPlayerHostLaunch`): the wrapper on the message, the wire's own code on the cause.
      if (launchCalls === 1)
        throw new Error("stardew_player_host_launch_failed", { cause: new Error("guardian_session_closed") });
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedInstanceGeneration: 1 };
    const launch = () =>
      fetch(`${server.origin}/api/composed-reference-game/v1/game/launch`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify(command),
      });

    const refused = await launch();
    // (a) The answer is a code, and it is the code that says nothing was started - not the generic
    // wrapper whose cause the panel would print at the player.
    assert.equal(refused.status, 409);
    assert.deepEqual(JSON.parse(await refused.text()), { code: "game_launch_unreachable" });

    // (b) The Host is still serving: the surface behind the failed launch answers the next read.
    const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(state.status, 200);
    assert.equal(
      ((await state.json()) as { game: { build: { profileId: string } } }).game.build.profileId,
      gameProfile.profileId,
    );

    // The next attempt is still admitted: a surface that closed itself behind one refused launch
    // would answer `503 closed` here, and the player's retry would be impossible.
    const retried = await launch();
    assert.equal(retried.status, 204);
    assert.equal(launchCalls, 2);

    // (c) Nothing along the way asked this process to leave.
    assert.deepEqual(exits, [], "the launch path requested a process exit");
  } finally {
    process.exit = realExit;
    await server.close();
  }
});

test("game.stop mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithStop }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /stop operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameStop: async () => undefined,
      }),
    /stop operation is mismounted/,
  );
});

test("authenticated game.stop is one-shot, schema-bound, and returns an empty completion", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithStop }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameStop: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_stop",
        (facts) => {
          calls.push({ command, facts });
          return true;
        },
      );
      if (consumed !== true) throw new Error("stop_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedAttachmentGeneration: 1 };
    const stopped = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stop`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(stopped.status, 204);
    assert.equal(await stopped.text(), "");
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);
    const malformed = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stop`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...command, expectedAttachmentGeneration: 0 }),
    });
    assert.equal(malformed.status, 409);
    assert.deepEqual(await malformed.json(), { code: "malformed_request" });
    assert.equal(calls.length, 1);
    const unauthorized = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stop`, {
      method: "POST",
      headers: { origin: server.origin, cookie, "x-csrf-token": "invalid", "content-type": "application/json" },
      body: JSON.stringify(command),
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("Chat-only broker issues one session and leaves game route unavailable", async () => {
  let received: ComposedReferenceGameBrowserReadContext | undefined;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    async readChat(context) {
      received = context;
      return stateForChat(context);
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as {
      game: null;
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
    };
    assert.equal(root.game, null);
    assert.equal(root.chat.csrfToken, received!.csrfToken);
    assert.equal(root.chat.browserSession.expiresAtMs, received!.browserSessionExpiresAtMs);
    const game = await fetch(`${server.origin}/api/composed-reference-game/v1/game`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(game.status, 404);
  } finally {
    await server.close();
  }
});

test("mounted game shares the exact minted read context and bootstrap remains one-time", async () => {
  const contexts: ComposedReferenceGameBrowserReadContext[] = [];
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      contexts.push(context);
      return stateForChat(context);
    },
    async readGame(context) {
      contexts.push(context);
      return stateForGame(context);
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.equal(contexts.length, 2);
    assert.deepEqual(contexts[0], contexts[1]);
    const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(state.status, 200);
    assert.equal((await state.json()).game.build.profileId, gameProfile.profileId);
    const game = await fetch(`${server.origin}/api/composed-reference-game/v1/game`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(game.status, 200);
    assert.deepEqual((await game.json()).browserSession.expiresAtMs, contexts[0]!.browserSessionExpiresAtMs);
    assert.equal((await bootstrap(server.origin)).status, 401);
  } finally {
    await server.close();
  }
});

test("broker fails closed when the supplied origin is not a literal loopback origin", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
  });
  const server = createServer((request, response) => handler.handle(request, response, "http://localhost:12345"));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const actualOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const response = await fetch(`${actualOrigin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { origin: "http://localhost:12345", "content-type": "application/json", host: "localhost:12345" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
    });
    assert.equal(response.status, 401);
  } finally {
    await handler.close();
    await closeServer(server);
  }
});

test("broker fail-closes invalid origin, cookie, producer output, and close", async () => {
  const profile = composeReferenceGameBrowserProfile({ tavernProfile });
  const invalidProducer = createComposedReferenceGameBrowserRequestHandler({
    profile,
    bootstrapToken,
    async readChat(context) {
      return { ...stateForChat(context), csrfToken: "wrong" };
    },
  });
  const badServer = await start(invalidProducer);
  try {
    // An unpublishable Chat projection is a root without that half, not a refusal of the document: the
    // half's own producer is what failed, and the session it was read on is still the page's
    // (`readChatHalf`). The Game half's equivalent reading is the same shape.
    const opened = await bootstrap(badServer.origin);
    assert.equal(opened.status, 200);
    const root = (await opened.json()) as Record<string, unknown>;
    assert.equal(Object.hasOwn(root, "chat"), false);
    assert.ok(opened.headers.get("set-cookie") !== null);
  } finally {
    await badServer.close();
  }

  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile,
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
  });
  const server = await start(handler);
  try {
    assert.equal(
      (
        await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
          method: "POST",
          headers: { origin: "http://wrong", "content-type": "application/json" },
          body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
        })
      ).status,
      401,
    );
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.equal(
      (
        await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
          headers: { origin: server.origin, cookie: "gb_composed_reference_game_session=wrong" },
        })
      ).status,
      401,
    );
    await handler.close();
    assert.equal(
      (
        await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
          headers: { origin: server.origin, cookie },
        })
      ).status,
      503,
    );
  } finally {
    await closeServer(server.server);
  }
});

test("lifecycle activation admission is fieldless, exact-session-bound, and one-shot", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as {
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
    };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const issuer = handler.lifecycleActivationIssuer;
    const admission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      lifecycleRequest(server.origin, cookie, root.chat.csrfToken),
      server.origin,
    );

    assert.ok(admission);
    assert.deepEqual(Object.keys(issuer), []);
    assert.deepEqual(Object.keys(admission), []);
    assert.equal(JSON.stringify(issuer), "{}");
    assert.equal(JSON.stringify(admission), "{}");
    assert.equal("cookie" in issuer, false);
    assert.equal("csrfToken" in admission, false);
    assert.equal("sessionId" in admission, false);
    assert.equal("principal" in admission, false);
    assert.equal("path" in admission, false);
    assert.equal("request" in admission, false);

    const secondAdmission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      lifecycleRequest(server.origin, cookie, root.chat.csrfToken),
      server.origin,
    );
    assert.ok(secondAdmission);

    const cabinReadAdmission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      lifecycleRequest(server.origin, cookie, root.chat.csrfToken, {
        method: "GET",
        url: "/api/composed-reference-game/v1/game/stardew/cabins",
      }),
      server.origin,
    );
    assert.ok(cabinReadAdmission);
    let wrongOperationCallbackCalls = 0;
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        cabinReadAdmission,
        "lifecycle_activation",
        () => {
          wrongOperationCallbackCalls += 1;
          return "wrong-operation";
        },
      ),
      undefined,
    );
    assert.equal(wrongOperationCallbackCalls, 0);
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        cabinReadAdmission,
        "cabin_read",
        () => "cabin-read",
      ),
      "cabin-read",
    );

    let callbackCalls = 0;
    let firstBrowserSessionId: string | undefined;
    const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      admission,
      "lifecycle_activation",
      (facts) => {
        callbackCalls += 1;
        assert.deepEqual(Object.keys(facts).sort(), ["browserSessionId", "expiresAtMs"]);
        assert.equal(Object.isFrozen(facts), true);
        assert.equal(facts.expiresAtMs, root.chat.browserSession.expiresAtMs);
        assert.match(facts.browserSessionId, /^[A-Za-z0-9_-]{43}$/);
        assert.notEqual(facts.browserSessionId, root.chat.csrfToken);
        assert.notEqual(facts.browserSessionId, cookie.split("=", 2)[1]);
        assert.equal(JSON.stringify(root).includes(facts.browserSessionId), false);
        assert.equal("browserSessionId" in issuer, false);
        assert.equal("browserSessionId" in admission, false);
        firstBrowserSessionId = facts.browserSessionId;
        assert.equal(
          consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
            issuer,
            admission,
            "lifecycle_activation",
            () => "reentered",
          ),
          undefined,
        );
        return "activated";
      },
    );
    assert.equal(consumed, "activated");
    assert.equal(callbackCalls, 1);
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        secondAdmission,
        "lifecycle_activation",
        (facts) => facts.browserSessionId,
      ),
      firstBrowserSessionId,
    );
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        admission,
        "lifecycle_activation",
        () => "replayed",
      ),
      undefined,
    );
  } finally {
    await server.close();
  }
});

test("lifecycle admission rejects malformed auth, foreign and forged authority", async () => {
  const makeHandler = () =>
    createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile }),
      bootstrapToken,
      async readChat(context) {
        return stateForChat(context);
      },
    });
  const handler = makeHandler();
  const foreignHandler = makeHandler();
  const server = await start(handler);
  const foreignServer = await start(foreignHandler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const issuer = handler.lifecycleActivationIssuer;
    const validRequest = lifecycleRequest(server.origin, cookie, root.chat.csrfToken);
    const issue = (request: IncomingMessage, origin = server.origin) =>
      issueComposedReferenceGameBrowserLifecycleActivationAdmission(issuer, request, origin);

    assert.equal(issue(lifecycleRequest(server.origin, cookie, root.chat.csrfToken, { method: "GET" })), null);
    assert.equal(
      issue(
        lifecycleRequest(server.origin, cookie, root.chat.csrfToken, { headers: { "content-type": "text/plain" } }),
      ),
      null,
    );
    assert.equal(
      issue(lifecycleRequest(server.origin, "gb_composed_reference_game_session=wrong", root.chat.csrfToken)),
      null,
    );
    assert.equal(issue(lifecycleRequest(server.origin, cookie, "wrong")), null);
    assert.equal(
      issue(
        lifecycleRequest(server.origin, cookie, root.chat.csrfToken, { headers: { origin: "http://127.0.0.1:1" } }),
      ),
      null,
    );
    assert.equal(issue(validRequest, "http://localhost:1"), null);
    assert.equal(
      issueComposedReferenceGameBrowserLifecycleActivationAdmission(
        Object.freeze({}) as ComposedReferenceGameBrowserLifecycleActivationIssuer,
        validRequest,
        server.origin,
      ),
      null,
    );

    const admission = issue(validRequest);
    assert.ok(admission);
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        foreignHandler.lifecycleActivationIssuer,
        admission,
        "lifecycle_activation",
        () => "foreign",
      ),
      undefined,
    );
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        Object.freeze({}) as ComposedReferenceGameBrowserLifecycleActivationAdmission,
        "lifecycle_activation",
        () => "forged",
      ),
      undefined,
    );
    let browserSessionId: string | undefined;
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        admission,
        "lifecycle_activation",
        (facts) => {
          browserSessionId = facts.browserSessionId;
          return "rightful";
        },
      ),
      "rightful",
    );

    const foreignInitial = await bootstrap(foreignServer.origin);
    const foreignRoot = (await foreignInitial.json()) as { chat: { csrfToken: string } };
    const foreignCookie = foreignInitial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const foreignAdmission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      foreignHandler.lifecycleActivationIssuer,
      lifecycleRequest(foreignServer.origin, foreignCookie, foreignRoot.chat.csrfToken),
      foreignServer.origin,
    );
    assert.ok(foreignAdmission);
    const foreignBrowserSessionId = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
      foreignHandler.lifecycleActivationIssuer,
      foreignAdmission,
      "lifecycle_activation",
      (facts) => facts.browserSessionId,
    );
    assert.match(foreignBrowserSessionId!, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(foreignBrowserSessionId, browserSessionId);
  } finally {
    await server.close();
    await foreignServer.close();
  }
});

test("lifecycle admission fails after expiry or broker close and publishes no route", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
  });
  const server = await start(handler);
  const realDateNow = Date.now;
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as {
      apiVersion: number;
      build: unknown;
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
      game: null;
    };
    assert.deepEqual(Object.keys(root).sort(), ["apiVersion", "build", "chat", "game"]);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const request = lifecycleRequest(server.origin, cookie, root.chat.csrfToken);
    const issuer = handler.lifecycleActivationIssuer;
    const expiringAdmission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      request,
      server.origin,
    );
    const closedAdmission = issueComposedReferenceGameBrowserLifecycleActivationAdmission(
      issuer,
      request,
      server.origin,
    );
    assert.ok(expiringAdmission);
    assert.ok(closedAdmission);
    Date.now = () => root.chat.browserSession.expiresAtMs;
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        expiringAdmission,
        "lifecycle_activation",
        () => "expired",
      ),
      undefined,
    );
    assert.equal(issueComposedReferenceGameBrowserLifecycleActivationAdmission(issuer, request, server.origin), null);
    Date.now = realDateNow;

    const route = await fetch(`${server.origin}/api/composed-reference-game/v1/game.launch`, {
      method: "POST",
      headers: {
        origin: server.origin,
        "content-type": "application/json",
        cookie,
        "x-csrf-token": root.chat.csrfToken,
      },
      body: "{}",
    });
    assert.equal(route.status, 404);
    await handler.close();
    assert.equal(
      consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        issuer,
        closedAdmission,
        "lifecycle_activation",
        () => "closed",
      ),
      undefined,
    );
  } finally {
    Date.now = realDateNow;
    await handler.close();
    await closeServer(server.server);
  }
});

test("authenticated Stardew cabin routes dispatch only exact frozen wire contracts", async () => {
  const choiceHandle = "A".repeat(43);
  const idempotencyKey = "A".repeat(22);
  const rawCabinId = "raw-cabin-id-must-not-cross-wire";
  let readCalls = 0;
  let confirmCalls = 0;
  let occupancyCalls = 0;
  /** The answer the press hands back: a stale document's own refusal, with the clocks that say so. */
  const observedOccupancy = Object.freeze({
    apiVersion: 1 as const,
    occupancy: Object.freeze({
      answer: "unknown" as const,
      reason: "session_document_stale" as const,
      cabinId: null,
      boundBy: null,
      publishedAtUnixMs: 1_000,
      observedAtUnixMs: 2_000,
    }),
    release: "not_licensed" as const,
  });
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    stardewCabins: {
      async read(admission) {
        readCalls += 1;
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "cabin_read",
          () => ({
            apiVersion: 1 as const,
            choices: [
              {
                displayLabel: "Cabin 1",
                availability: "available" as const,
                choiceHandle,
                expiresAtMs: Date.now() + 60_000,
              },
            ],
          }),
        )!;
      },
      async confirm(admission, command) {
        confirmCalls += 1;
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "cabin_confirm",
          () => {
            assert.deepEqual(command, {
              apiVersion: 1,
              idempotencyKey,
              choiceHandle,
              confirmed: true,
            });
            return Object.freeze({ apiVersion: 1 as const, status: "manifest_admitted" as const });
          },
        )!;
      },
      async occupancy(admission) {
        occupancyCalls += 1;
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "cabin_occupancy",
          () => observedOccupancy,
        )!;
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const cabinPath = `${server.origin}/api/composed-reference-game/v1/game/stardew/cabins`;

    const choicesResponse = await fetch(cabinPath, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(choicesResponse.status, 200);
    const choicesText = await choicesResponse.text();
    assert.deepEqual(JSON.parse(choicesText), {
      apiVersion: 1,
      choices: [
        {
          displayLabel: "Cabin 1",
          availability: "available",
          choiceHandle,
          expiresAtMs: JSON.parse(choicesText).choices[0].expiresAtMs,
        },
      ],
    });
    assert.equal(readCalls, 1);
    for (const forbidden of [rawCabinId, "cabinId", "companionId", "ownerFarmhandId", "AI", "Bridge", "ready"])
      assert.equal(choicesText.includes(forbidden), false);

    const command = { apiVersion: 1, idempotencyKey, choiceHandle, confirmed: true };
    const confirmResponse = await fetch(`${cabinPath}/confirm`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify(command),
    });
    assert.equal(confirmResponse.status, 200);
    const confirmationText = await confirmResponse.text();
    assert.deepEqual(JSON.parse(confirmationText), { apiVersion: 1, status: "manifest_admitted" });
    assert.equal(confirmCalls, 1);
    for (const forbidden of [rawCabinId, "cabinId", "companionId", "ownerFarmhandId", "AI", "Bridge", "ready"])
      assert.equal(confirmationText.includes(forbidden), false);

    // The press the surface offers: a POST (the answer can license one release), no body, CSRF-bound.
    const occupancyResponse = await fetch(`${cabinPath}/occupancy`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
    });
    assert.equal(occupancyResponse.status, 200);
    assert.deepEqual(await occupancyResponse.json(), observedOccupancy);
    assert.equal(occupancyCalls, 1);
    // A press without the CSRF header is not the player's: the broker refuses it before the seam runs.
    const unbound = await fetch(`${cabinPath}/occupancy`, {
      method: "POST",
      headers: { origin: server.origin, cookie },
    });
    assert.equal(unbound.status, 401);
    assert.equal(occupancyCalls, 1);
  } finally {
    await server.close();
  }
});

test("Stardew cabin routes reject wrong auth, origin, CSRF, and DTO before lifecycle callbacks", async () => {
  let lifecycleCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    stardewCabins: {
      async read() {
        lifecycleCalls += 1;
        throw new Error("must-not-dispatch");
      },
      async confirm() {
        lifecycleCalls += 1;
        throw new Error("must-not-dispatch");
      },
      async occupancy() {
        lifecycleCalls += 1;
        throw new Error("must-not-dispatch");
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const cabinPath = `${server.origin}/api/composed-reference-game/v1/game/stardew/cabins`;
    const exactCommand = {
      apiVersion: 1,
      idempotencyKey: "A".repeat(22),
      choiceHandle: "A".repeat(43),
      confirmed: true,
    };

    assert.equal(
      (
        await fetch(cabinPath, {
          headers: { origin: server.origin, cookie: "gb_composed_reference_game_session=wrong" },
        })
      ).status,
      401,
    );
    assert.equal((await fetch(cabinPath, { headers: { origin: "http://127.0.0.1:1", cookie } })).status, 401);
    assert.equal(
      (
        await fetch(`${cabinPath}/confirm`, {
          method: "POST",
          headers: { origin: server.origin, cookie, "content-type": "application/json", "x-csrf-token": "wrong" },
          body: JSON.stringify(exactCommand),
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await fetch(`${cabinPath}/confirm`, {
          method: "POST",
          headers: {
            origin: server.origin,
            cookie,
            "content-type": "application/json",
            "x-csrf-token": root.chat.csrfToken,
          },
          body: JSON.stringify({ ...exactCommand, cabinId: "forbidden-raw-id" }),
        })
      ).status,
      409,
    );
    assert.equal(lifecycleCalls, 0);
  } finally {
    await server.close();
  }
});

test("game.prerequisites.setup maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_setup_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_setup_in_progress", "game_operation_in_progress"],
    ["stardew_game_setup_failed", "game_unavailable"],
    ["stardew_player_host_launch_not_staged", "game_prerequisites_missing"],
    ["private-setup-sensitive-C:\\Games\\Stardew Valley", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithSetup }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameSetup: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/prerequisites/setup`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w" }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
      assert.equal(text.includes("Stardew Valley"), false);
    } finally {
      await server.close();
    }
  }
});

test("game.stop maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_attachment_generation_conflict", "game_attachment_conflict"],
    ["stardew_game_runtime_unavailable", "game_runtime_unavailable"],
    ["stardew_game_stop_idempotency_conflict", "idempotency_conflict"],
    ["private-stop-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithStop }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameStop: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stop`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedAttachmentGeneration: 1,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("game.disconnect maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_attachment_generation_conflict", "game_attachment_conflict"],
    ["stardew_game_runtime_unavailable", "game_runtime_unavailable"],
    ["stardew_game_disconnect_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_disconnect_in_progress", "game_operation_in_progress"],
    ["private-disconnect-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDisconnect }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameDisconnect: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/disconnect`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedAttachmentGeneration: 1,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("Stardew cabin confirmation maps only frozen typed outcomes", async () => {
  const cases = [
    ["stardew_cabin_choice_expired", "stardew_cabin_choice_stale"],
    // The press's other answer, and the same player-facing fact: the offer the player pressed is not the
    // world's offer any more, so the panel reads the offers again. Each row is a fact the world refuses on.
    ["cabin_missing", "stardew_cabin_choice_stale"],
    ["target_farmhand_busy", "stardew_cabin_choice_stale"],
    ["cabin_bound_to_other_companion", "stardew_cabin_choice_stale"],
    ["stardew_session_expired", "stardew_cabin_choice_stale"],
    ["stardew_session_changed", "stardew_cabin_choice_stale"],
    ["stardew_cabin_idempotency_conflict", "idempotency_conflict"],
    ["stardew_cabin_confirmation_conflict", "game_operation_in_progress"],
    ["stardew_cabin_publication_uncertain", "stardew_manifest_handoff_uncertain"],
    ["stardew_farmhand_join_deadline_exceeded", "stardew_manifest_handoff_uncertain"],
    ["private-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
      bootstrapToken,
      async readChat(context) {
        return stateForChat(context);
      },
      async readGame(context) {
        return stateForGame(context);
      },
      stardewCabins: {
        async read() {
          return Object.freeze({ apiVersion: 1 as const, choices: [] });
        },
        async confirm() {
          throw new Error(internalMessage);
        },
        async occupancy() {
          throw new Error("unused");
        },
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stardew/cabins/confirm`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "content-type": "application/json",
          "x-csrf-token": root.chat.csrfToken,
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "A".repeat(22),
          choiceHandle: "A".repeat(43),
          confirmed: true,
        }),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), lifecycleProblemBody(internalMessage, expectedCode));
    } finally {
      await server.close();
    }
  }
});

test("a cabin press refused by the manifest admission carries the stage that refused it", async () => {
  // The coordinator wraps the composer's refusal; the composer names which of its post-publication
  // questions answered no. Run r19 captured `cause: null` here, so its own artifacts could not say
  // whether the Mod's manifest was rejected, the owner had moved, or the Player Host generation had.
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    stardewCabins: {
      async read() {
        return Object.freeze({ apiVersion: 1 as const, choices: [] });
      },
      async confirm() {
        throw new Error("stardew_cabin_publication_uncertain", {
          cause: new Error("stardew_manifest_handoff_manifest_not_admitted"),
        });
      },
      async occupancy() {
        throw new Error("unused");
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stardew/cabins/confirm`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "A".repeat(22),
        choiceHandle: "A".repeat(43),
        confirmed: true,
      }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      code: "stardew_manifest_handoff_uncertain",
      cause: "stardew_manifest_handoff_manifest_not_admitted",
    });
  } finally {
    await server.close();
  }
});

test("a cabin press refused inside the Game runtime enter names that refusal, not the wrapper again", async () => {
  // Run r21 (`D:/gb-modcheck/frontend--r21`) answered `cause: stardew_cabin_publication_uncertain` - the coordinator
  // wrapper's own name, echoed back - while the refusal underneath it had its own bounded code. The reason was a
  // vocabulary, not a missing cause: the projection walked `stardew_*` only, and the Game runtime enter it now reaches
  // names its refusals `semantic_game_*` and `invalid_stardew_*`. Every case below is one of those codes, and each must
  // reach the wire while an unbounded message still may not.
  const cases = [
    // The code the enter path actually throws for a Farmhand launch whose identity carries no continuity (measured
    // in-process against the real materializer: see `local-stardew-bridge-attestation.test.ts`).
    [new Error("invalid_stardew_recovery_binding_context"), "invalid_stardew_recovery_binding_context"],
    // Facade codes reach the wire the same way, and the walk still stops at the first bounded one on the chain.
    [new Error("semantic_game_connected_ingress_unavailable"), "semantic_game_connected_ingress_unavailable"],
    [
      new Error("semantic_game_enter_failure_not_recovered", {
        cause: new Error("semantic_game_pi_session_unavailable"),
      }),
      "semantic_game_enter_failure_not_recovered",
    ],
  ] as const;
  for (const [thrown, expectedCause] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
      bootstrapToken,
      async readChat(context) {
        return stateForChat(context);
      },
      async readGame(context) {
        return stateForGame(context);
      },
      stardewCabins: {
        async read() {
          return Object.freeze({ apiVersion: 1 as const, choices: [] });
        },
        async confirm() {
          throw new Error("stardew_cabin_publication_uncertain", { cause: thrown });
        },
        async occupancy() {
          throw new Error("unused");
        },
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stardew/cabins/confirm`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "content-type": "application/json",
          "x-csrf-token": root.chat.csrfToken,
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "A".repeat(22),
          choiceHandle: "A".repeat(43),
          confirmed: true,
        }),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), {
        code: "stardew_manifest_handoff_uncertain",
        cause: expectedCause,
      });
    } finally {
      await server.close();
    }
  }

  // The widening is a vocabulary, not a hole: an OS message, a path and a human sentence still never cross, and the
  // body such a chain produces is exactly the one it produced before.
  const unbounded = "ENOENT: no such file or directory, open 'E:\\Steam\\Stardew Valley\\manifest.json'";
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    stardewCabins: {
      async read() {
        return Object.freeze({ apiVersion: 1 as const, choices: [] });
      },
      async confirm() {
        throw new Error("stardew_cabin_publication_uncertain", { cause: new Error(unbounded) });
      },
      async occupancy() {
        throw new Error("unused");
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stardew/cabins/confirm`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "A".repeat(22),
        choiceHandle: "A".repeat(43),
        confirmed: true,
      }),
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), {
      code: "stardew_manifest_handoff_uncertain",
      cause: "stardew_cabin_publication_uncertain",
    });
    assert.equal(text.includes("ENOENT"), false);
    assert.equal(text.includes("Steam"), false);
  } finally {
    await server.close();
  }
});

test("the cabin READ keeps the missing-cabin cause, which the confirm route already did", async () => {
  // `stardew_player_host_cabin_unavailable` is not a fault: it is the fact that this host world has no cabin the
  // companion may use, and its cure is the guidance the product already gives - have Robin build one. The read
  // branch flattened it to `state_unavailable` until 2026-10-28, so the panel could say only "unavailable" and a
  // player in that state retried a read that would never change on its own.
  //
  // The assertion is the DISTINCTION, not the sentence: this cause must survive, and a genuine read failure must
  // still land on `state_unavailable`.
  const cases = [
    ["stardew_player_host_cabin_unavailable", "stardew_player_host_cabin_missing"],
    ["stardew_cabin_handoff_unavailable", "state_unavailable"],
    ["stardew_cabin_handoff_revision_changed", "state_unavailable"],
    ["private-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
      bootstrapToken,
      async readChat(context) {
        return stateForChat(context);
      },
      async readGame(context) {
        return stateForGame(context);
      },
      stardewCabins: {
        async read() {
          throw new Error(internalMessage);
        },
        async confirm() {
          throw new Error("unused");
        },
        async occupancy() {
          throw new Error("unused");
        },
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/stardew/cabins`, {
        headers: { origin: server.origin, cookie, "x-csrf-token": root.chat.csrfToken },
      });
      assert.equal(response.status, 409, internalMessage);
      assert.deepEqual(await response.json(), lifecycleProblemBody(internalMessage, expectedCode), internalMessage);
    } finally {
      await server.close();
    }
  }
});
test("construction rejects fake or mismounted capabilities", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: {} as never,
        bootstrapToken,
        async readChat() {
          return TavernBrowserFixtureV1.snapshot();
        },
      }),
    /Invalid composed/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        async readChat() {
          return TavernBrowserFixtureV1.snapshot();
        },
      }),
    /game reader/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile }),
        bootstrapToken: "short",
        async readChat() {
          return TavernBrowserFixtureV1.snapshot();
        },
      }),
    /bootstrap token/,
  );

  for (const gameProfile of [gameProfileWithCabinReadOnly, gameProfileWithCabinConfirmOnly]) {
    assert.throws(
      () =>
        createComposedReferenceGameBrowserRequestHandler({
          profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
          bootstrapToken,
          async readChat(context) {
            return stateForChat(context);
          },
          async readGame(context) {
            return stateForGame(context);
          },
          stardewCabins: {
            read: async () => ({ apiVersion: 1, choices: [] }),
            confirm: async () => ({ apiVersion: 1, status: "manifest_admitted" }),
            occupancy: async () => ({
              apiVersion: 1,
              occupancy: {
                answer: "unknown",
                reason: "session_document_missing",
                cabinId: null,
                boundBy: null,
                publishedAtUnixMs: null,
                observedAtUnixMs: 0,
              },
              release: "not_licensed",
            }),
          },
        }),
      /cabin operations are mismounted/,
    );
  }

  for (const stardewCabins of [
    { read: async () => ({ apiVersion: 1, choices: [] }) },
    { confirm: async () => ({ apiVersion: 1, status: "manifest_admitted" as const }) },
    { occupancy: async () => ({}) },
  ]) {
    assert.throws(
      () =>
        createComposedReferenceGameBrowserRequestHandler({
          profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCabins }),
          bootstrapToken,
          async readChat(context) {
            return stateForChat(context);
          },
          async readGame(context) {
            return stateForGame(context);
          },
          stardewCabins: stardewCabins as never,
        }),
      /cabin operations are mismounted/,
    );
  }
});

test("authenticated game.disconnect is schema-bound, admission-bound, and returns 204 empty", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDisconnect }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameDisconnect: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_disconnect",
        (facts) => {
          calls.push({ command, facts });
          return true;
        },
      );
      if (consumed !== true) throw new Error("disconnect_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedAttachmentGeneration: 1 };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/disconnect`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
    assert.equal(calls.length, 1);
    const malformed = await fetch(`${server.origin}/api/composed-reference-game/v1/game/disconnect`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...command, extra: true }),
    });
    assert.equal(malformed.status, 409);
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("composed state gate admits a resume-phase paused action-authority snapshot", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      const base = GameBrowserFixtureV1.connectedState();
      // Resume-phase facts: the fresh attachment is connected_idle while the
      // coordinator-owned action authority stays paused until an explicit
      // Game instruction reopens it.
      return {
        ...base,
        build: { ...base.build, profileId: gameProfile.profileId },
        csrfToken: context.csrfToken,
        browserSession: { expiresAtMs: context.browserSessionExpiresAtMs },
        game: { ...base.game, actionAuthority: "paused" as const },
      };
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(state.status, 200);
    const root = (await state.json()) as { game: { game: { connectionStatus: string; actionAuthority: string } } };
    assert.equal(root.game.game.connectionStatus, "connected_idle");
    assert.equal(root.game.game.actionAuthority, "paused");
  } finally {
    await server.close();
  }
});

test("game.resume mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResume }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /resume operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameResume: async () => ({ apiVersion: 1, status: "accepted" }),
      }),
    /resume operation is mismounted/,
  );
});

test("authenticated game.resume is one-shot, schema-bound, and returns a strict typed result", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResume }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    // Transport-only fixture: it reports that the attempt was admitted, it
    // never claims a native Resume attachment.
    gameResume: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_resume",
        (facts) => {
          calls.push({ command, facts });
          return Object.freeze({ apiVersion: 1 as const, status: "accepted" as const });
        },
      );
      if (consumed === undefined) throw new Error("resume_admission_invalid");
      return consumed;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/resume`;
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedAttachmentGeneration: 2 };
    const resumed = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(resumed.status, 200);
    const text = await resumed.text();
    assert.deepEqual(JSON.parse(text), { apiVersion: 1, status: "accepted" });
    for (const forbidden of [
      "pid",
      "process",
      "path",
      "token",
      "lease",
      "digest",
      "receipt",
      "attestation",
      "generation",
    ])
      assert.equal(text.includes(forbidden), false);
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);
    assert.equal((calls[0] as { facts: { browserSessionId: string } }).facts.browserSessionId.length, 43);

    for (const headers of [
      {
        origin: server.origin,
        cookie: "gb_composed_reference_game_session=wrong",
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      { origin: "http://127.0.0.1:1", cookie, "x-csrf-token": root.chat.csrfToken, "content-type": "application/json" },
      { origin: server.origin, cookie, "x-csrf-token": "wrong", "content-type": "application/json" },
    ]) {
      const response = await fetch(path, { method: "POST", headers, body: JSON.stringify(command) });
      assert.equal(response.status, 401);
    }
    for (const body of [
      { ...command, expectedAttachmentGeneration: 0 },
      { ...command, path: "C:\\Games\\Stardew Valley" },
      { ...command, extra: true },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { code: "malformed_request" });
    }
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.resume rejects forged callback results without leaking native claims", async () => {
  let resumeCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResume }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameResume: async () => {
      resumeCalls += 1;
      return { apiVersion: 1, status: "attached", generation: 3, token: "leak-me" } as never;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), { code: "state_unavailable" });
    assert.equal(text.includes("attached"), false);
    assert.equal(text.includes("leak-me"), false);
    assert.equal(text.includes("generation"), false);
    assert.equal(resumeCalls, 1);
  } finally {
    await server.close();
  }
});

test("game.resume maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_attachment_generation_conflict", "game_attachment_conflict"],
    ["stardew_game_runtime_unavailable", "game_runtime_unavailable"],
    ["stardew_game_resume_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_resume_in_progress", "game_operation_in_progress"],
    ["private-resume-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResume }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameResume: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedAttachmentGeneration: 2,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("unmounted game.resume route stays unavailable", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});
test("game.reopen mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithReopen }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /reopen operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameReopen: async () => ({ apiVersion: 1, status: "reopened" }),
      }),
    /reopen operation is mismounted/,
  );
});

test("authenticated game.reopen is one-shot, schema-bound, and returns a strict typed result", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithReopen }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    // Transport-only fixture: it reports that the authority was reopened; it
    // never claims any native work.
    gameReopen: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_reopen",
        (facts) => {
          calls.push({ command, facts });
          return Object.freeze({ apiVersion: 1 as const, status: "reopened" as const });
        },
      );
      if (consumed === undefined) throw new Error("reopen_admission_invalid");
      return consumed;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/reopen`;
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedAttachmentGeneration: 2 };
    const reopened = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(reopened.status, 200);
    const text = await reopened.text();
    assert.deepEqual(JSON.parse(text), { apiVersion: 1, status: "reopened" });
    for (const forbidden of [
      "pid",
      "process",
      "path",
      "token",
      "lease",
      "digest",
      "receipt",
      "attestation",
      "generation",
    ])
      assert.equal(text.includes(forbidden), false);
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);
    assert.equal((calls[0] as { facts: { browserSessionId: string } }).facts.browserSessionId.length, 43);

    for (const headers of [
      {
        origin: server.origin,
        cookie: "gb_composed_reference_game_session=wrong",
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      { origin: "http://127.0.0.1:1", cookie, "x-csrf-token": root.chat.csrfToken, "content-type": "application/json" },
      { origin: server.origin, cookie, "x-csrf-token": "wrong", "content-type": "application/json" },
    ]) {
      const response = await fetch(path, { method: "POST", headers, body: JSON.stringify(command) });
      assert.equal(response.status, 401);
    }
    for (const body of [
      { ...command, expectedAttachmentGeneration: 0 },
      { ...command, path: "C:\\Games\\Stardew Valley" },
      { ...command, extra: true },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { code: "malformed_request" });
    }
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.reopen rejects forged callback results without leaking native claims", async () => {
  let reopenCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithReopen }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameReopen: async () => {
      reopenCalls += 1;
      return { apiVersion: 1, status: "reopened", generation: 3, token: "leak-me" } as never;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/reopen`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), { code: "state_unavailable" });
    assert.equal(text.includes("reopened"), false);
    assert.equal(text.includes("leak-me"), false);
    assert.equal(text.includes("generation"), false);
    assert.equal(reopenCalls, 1);
  } finally {
    await server.close();
  }
});

test("game.reopen maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_action_authority_not_paused", "game_operation_in_progress"],
    ["stardew_game_reopen_idempotency_conflict", "idempotency_conflict"],
    // A reopen carrying the attachment generation a reconnect has already moved
    // past is a STALE controller, and that is the one thing the browser must be
    // able to read from the refusal: which attachment identity was refused. It is
    // the same identity every other attachment-epoch command reports, so the four
    // verbs cannot disagree about what a stale epoch is.
    ["stardew_game_attachment_generation_conflict", "game_attachment_conflict"],
    ["private-reopen-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithReopen }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameReopen: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/reopen`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedAttachmentGeneration: 2,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("unmounted game.reopen route stays unavailable", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/reopen`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
}); // ─── game.create and game.resume.cancel ─────────────────────────────────────

test("game.create mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCreate }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /create operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameCreate: async () => ({ apiVersion: 1, status: "unavailable", gameSessionId: null }),
      }),
    /create operation is mismounted/,
  );
});

test("authenticated game.create is one-shot, schema-bound, and returns a strict typed result", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCreate }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameCreate: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_create",
        (facts) => {
          calls.push({ command, facts });
          return Object.freeze({
            apiVersion: 1 as const,
            status: "accepted" as const,
            gameSessionId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          });
        },
      );
      if (consumed === undefined) throw new Error("create_admission_invalid");
      return consumed;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/create`;
    const command = {
      apiVersion: 1,
      idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
      integrationId: "stardew",
      continuityIdentityId: null,
    };
    const created = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(created.status, 200);
    const text = await created.text();
    assert.deepEqual(JSON.parse(text), {
      apiVersion: 1,
      status: "accepted",
      gameSessionId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    });
    for (const forbidden of [
      "pid",
      "process",
      "path",
      "token",
      "lease",
      "digest",
      "receipt",
      "attestation",
      "generation",
      "bootstrap",
    ])
      assert.equal(text.includes(forbidden), false);
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);
    assert.equal((calls[0] as { facts: { browserSessionId: string } }).facts.browserSessionId.length, 43);

    for (const headers of [
      {
        origin: server.origin,
        cookie: "gb_composed_reference_game_session=wrong",
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      { origin: "http://127.0.0.1:1", cookie, "x-csrf-token": root.chat.csrfToken, "content-type": "application/json" },
      { origin: server.origin, cookie, "x-csrf-token": "wrong", "content-type": "application/json" },
    ]) {
      const response = await fetch(path, { method: "POST", headers, body: JSON.stringify(command) });
      assert.equal(response.status, 401);
    }
    for (const body of [
      { ...command, continuityIdentityId: undefined },
      { ...command, extra: true },
      { ...command, expectedAttachmentGeneration: 1 },
      { ...command, gameSessionId: "session-abc" },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { code: "malformed_request" });
    }
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.create rejects forged callback results without leaking native claims", async () => {
  let createCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCreate }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameCreate: async () => {
      createCalls += 1;
      return {
        apiVersion: 1,
        status: "attached",
        gameSessionId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        launchGeneration: 4,
        token: "leak-me",
      } as never;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/create`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        integrationId: "stardew",
        continuityIdentityId: null,
      }),
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), { code: "state_unavailable" });
    assert.equal(text.includes("attached"), false);
    assert.equal(text.includes("leak-me"), false);
    assert.equal(text.includes("launchGeneration"), false);
    assert.equal(createCalls, 1);
  } finally {
    await server.close();
  }
});

test("game.create maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_create_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_create_in_progress", "game_operation_in_progress"],
    ["stardew_game_runtime_unavailable", "game_runtime_unavailable"],
    ["stardew_game_create_integration_conflict", "game_unavailable"],
    ["stardew_game_create_failed", "game_storage_unavailable"],
    // The two refusals a player can answer, which the coordinator re-raises as themselves after
    // it settled the durable failure. Each keeps its own code because their fixes are opposite
    // ones: the world held by the player is resumed, a slot held by an earlier attempt of this
    // product's own has to be closed out. Both read as `state_unavailable` until now, whose
    // "reload and try again" invites a retry that fails identically.
    ["stardew_game_create_world_held_by_player_resume_required", "stardew_game_create_world_held_by_player"],
    ["stardew_game_create_slot_holder_not_proven_gone", "stardew_game_create_slot_held_by_earlier_attempt"],
    // The negative that keeps the two apart from a create that simply could not happen: a
    // composition without the create seam keeps the generic outcome, WITH its bounded cause.
    ["stardew_game_world_creation_unavailable", "state_unavailable"],
    ["private-create-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithCreate }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameCreate: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/create`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          integrationId: "stardew",
          continuityIdentityId: null,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("unmounted game.create route stays unavailable", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/create`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        integrationId: "stardew",
        continuityIdentityId: null,
      }),
    });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});

test("game.resume.cancel mount is exact and cannot drift from its production callback", () => {
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResumeCancel }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
      }),
    /resume cancel operation is mismounted/,
  );
  assert.throws(
    () =>
      createComposedReferenceGameBrowserRequestHandler({
        profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
        bootstrapToken,
        readChat: async (context) => stateForChat(context),
        readGame: async (context) => stateForGame(context),
        gameResumeCancel: async () => ({ apiVersion: 1, status: "cancelled" }),
      }),
    /resume cancel operation is mismounted/,
  );
});

test("authenticated game.resume.cancel is one-shot, schema-bound, and returns the single cancelled literal", async () => {
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResumeCancel }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameResumeCancel: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_resume_cancel",
        (facts) => {
          calls.push({ command, facts });
          return Object.freeze({ apiVersion: 1 as const, status: "cancelled" as const });
        },
      );
      if (consumed === undefined) throw new Error("cancel_admission_invalid");
      return consumed;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/resume/cancel`;
    const command = { apiVersion: 1, idempotencyKey: "ABEiM0RVZneImaq7zN3u_w", expectedAttachmentGeneration: 2 };
    const cancelled = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(cancelled.status, 200);
    const text = await cancelled.text();
    assert.deepEqual(JSON.parse(text), { apiVersion: 1, status: "cancelled" });
    for (const forbidden of ["attachmentGeneration", "generation", "pid", "token", "lease", "receipt", "attestation"])
      assert.equal(text.includes(forbidden), false);
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);
    assert.equal((calls[0] as { facts: { browserSessionId: string } }).facts.browserSessionId.length, 43);
    for (const body of [
      { ...command, expectedAttachmentGeneration: 0 },
      { ...command, extra: true },
      { ...command, gameSessionId: "session-abc" },
    ]) {
      const response = await fetch(path, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { code: "malformed_request" });
    }
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("game.resume.cancel rejects forged callback results without leaking native claims", async () => {
  let cancelCalls = 0;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResumeCancel }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameResumeCancel: async () => {
      cancelCalls += 1;
      return { apiVersion: 1, status: "cancelled", attachmentGeneration: 2, token: "leak-me" } as never;
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume/cancel`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.deepEqual(JSON.parse(text), { code: "state_unavailable" });
    assert.equal(text.includes("cancelled"), false);
    assert.equal(text.includes("leak-me"), false);
    assert.equal(cancelCalls, 1);
  } finally {
    await server.close();
  }
});

test("game.resume.cancel maps only frozen typed outcomes without leaking internal errors", async () => {
  const cases = [
    ["stardew_game_resume_cancel_idempotency_conflict", "idempotency_conflict"],
    ["stardew_game_resume_cancel_unavailable", "game_unavailable"],
    ["stardew_game_resume_cancel_conflict", "game_attachment_conflict"],
    ["stardew_game_attachment_generation_conflict", "game_attachment_conflict"],
    ["private-cancel-sensitive-detail", "state_unavailable"],
  ] as const;
  for (const [internalMessage, expectedCode] of cases) {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithResumeCancel }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      gameResumeCancel: async () => {
        throw new Error(internalMessage);
      },
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const root = (await initial.json()) as { chat: { csrfToken: string } };
      const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume/cancel`, {
        method: "POST",
        headers: {
          origin: server.origin,
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          apiVersion: 1,
          idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
          expectedAttachmentGeneration: 2,
        }),
      });
      assert.equal(response.status, 409);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), lifecycleProblemBody(internalMessage, expectedCode));
      // An unbounded internal message must still be provably absent from the body.
      if (!BOUNDED_COORDINATOR_CODE.test(internalMessage)) assert.equal(text.includes(internalMessage), false);
    } finally {
      await server.close();
    }
  }
});

test("unmounted game.resume.cancel route stays unavailable", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/resume/cancel`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
      }),
    });
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});

test("authenticated game.endgame writes the settlement's own bytes and measured length", async () => {
  // Failure caught: the endgame route answering through the shared JSON writer instead of writing the settlement it
  // was handed - a different content type and no measured length - which is the one reply on this wire that is not
  // re-checked against a result schema beside it.
  const calls: unknown[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithEndgame }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameEndgame: async (admission, command) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_endgame",
        (facts) => {
          calls.push({ command, facts });
          return true;
        },
      );
      if (consumed !== true) throw new Error("endgame_admission_invalid");
      return { apiVersion: 1, status: "gameended" };
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/game/endgame`;
    const command = {
      apiVersion: 1,
      idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
      expectedAttachmentGeneration: 2,
      confirm: true,
    };
    const response = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(command),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const text = await response.text();
    assert.equal(response.headers.get("content-length"), String(Buffer.byteLength(text, "utf8")));
    assert.deepEqual(JSON.parse(text), { apiVersion: 1, status: "gameended" });
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0] as { command: unknown }).command, command);

    const malformed = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...command, confirm: "yes" }),
    });
    assert.equal(malformed.status, 409);
    assert.deepEqual(await malformed.json(), { code: "malformed_request" });
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test("unmounted game.endgame route stays unavailable", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/game/endgame`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        apiVersion: 1,
        idempotencyKey: "ABEiM0RVZneImaq7zN3u_w",
        expectedAttachmentGeneration: 2,
        confirm: true,
      }),
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { code: "not_found" });
  } finally {
    await server.close();
  }
});

test("the lifecycle activation route stages through the mounted owner seam and refuses every other caller", async () => {
  // Failure caught: the route the admission vocabulary already issues for
  // `POST /api/composed-reference-game/v1/lifecycle/activate` having no dispatch branch, so the
  // browser's first activation step answers 404 not_found and the product can never leave
  // `inactive`; and a branch that would accept an unauthenticated caller or a body that tries to
  // say what to activate when the admission is the only thing that names it.
  const calls: string[] = [];
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameActivate: async (admission) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "lifecycle_activation",
        () => {
          calls.push("activate");
          return Object.freeze({ schemaVersion: 1, state: "staged" });
        },
      );
      if (consumed === undefined) throw new Error("stardew_lifecycle_activation_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const path = `${server.origin}/api/composed-reference-game/v1/lifecycle/activate`;

    const unauthenticated = await fetch(path, {
      method: "POST",
      headers: { origin: server.origin, "content-type": "application/json" },
    });
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(calls, []);

    const withBody = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(withBody.status, 409);
    assert.deepEqual(calls, []);

    const activated = await fetch(path, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
    });
    assert.equal(activated.status, 204);
    assert.equal(await activated.text(), "");
    assert.deepEqual(calls, ["activate"]);
  } finally {
    await server.close();
  }
});

/**
 * The bounded, non-secret cause header the composed bootstrap route adds to its exact
 * problem DTO. The body is the same `unauthorized` / `state_unavailable` every other
 * refusal sends; this header is the only place the branch that fired is readable,
 * because the page has no session, no other route, and no other way to ask.
 */
const BOOTSTRAP_CAUSE_HEADER = "x-gamebuddy-bootstrap-cause";

/** A raw request, so a test can move the facts Node's `fetch` fixes for it (Host, Origin). */
function rawPost(
  origin: string,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string; cause: string | undefined }> {
  return new Promise((settle, reject) => {
    const target = new URL(path, origin);
    const request = httpRequest(
      { hostname: target.hostname, port: target.port, path: target.pathname + target.search, method: "POST", headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const cause = response.headers[BOOTSTRAP_CAUSE_HEADER];
          settle({
            status: response.statusCode!,
            body: Buffer.concat(chunks).toString("utf8"),
            cause: typeof cause === "string" ? cause : undefined,
          });
        });
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

async function bootstrapRefusal(
  origin: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; cause: string | undefined }> {
  return rawPost(
    origin,
    "/api/composed-reference-game/v1/bootstrap",
    { origin, "content-type": "application/json", ...headers },
    body,
  );
}

function chatOnlyHandler(readChat: (context: ComposedReferenceGameBrowserReadContext) => Promise<unknown>) {
  return createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    readChat: readChat as (
      context: ComposedReferenceGameBrowserReadContext,
    ) => Promise<ReturnType<typeof stateForChat>>,
  });
}

test("the bootstrap route names the branch of every origin and token refusal, and the body stays exactly the problem it was", async () => {
  // Failure caught: the launch that could not be diagnosed. A bootstrap refusal said
  // only `unauthorized` whichever of its five branches fired - a foreign host, a
  // foreign Origin, a malformed request, a token this server never minted, or a
  // one-shot token already spent - so there was nothing to read but "it did not open".
  const handler = chatOnlyHandler(async (context) => stateForChat(context));
  const server = await start(handler);
  try {
    const foreignHost = await bootstrapRefusal(server.origin, JSON.stringify({ apiVersion: 1, bootstrapToken }), {
      host: "127.0.0.1:1",
    });
    assert.equal(foreignHost.status, 401);
    assert.deepEqual(JSON.parse(foreignHost.body), { code: "unauthorized" });
    assert.equal(foreignHost.cause, "bootstrap_origin_rejected");

    const foreignOrigin = await bootstrapRefusal(server.origin, JSON.stringify({ apiVersion: 1, bootstrapToken }), {
      origin: "http://127.0.0.1:1",
    });
    assert.equal(foreignOrigin.status, 401);
    assert.deepEqual(JSON.parse(foreignOrigin.body), { code: "unauthorized" });
    assert.equal(foreignOrigin.cause, "bootstrap_origin_header_mismatch");

    const malformed = await bootstrapRefusal(
      server.origin,
      JSON.stringify({ apiVersion: 1, bootstrapToken, extra: true }),
    );
    assert.equal(malformed.status, 401);
    assert.deepEqual(JSON.parse(malformed.body), { code: "unauthorized" });
    assert.equal(malformed.cause, "bootstrap_request_malformed");

    const wrongShape = await bootstrapRefusal(
      server.origin,
      JSON.stringify({ apiVersion: 1, bootstrapToken: "short" }),
    );
    assert.equal(wrongShape.status, 401);
    assert.deepEqual(JSON.parse(wrongShape.body), { code: "unauthorized" });
    assert.equal(wrongShape.cause, "bootstrap_token_shape_invalid");

    // A token this server never minted, in the exact shape a real one has: the
    // refusal may say that much and no more.
    const mismatched = await bootstrapRefusal(
      server.origin,
      JSON.stringify({ apiVersion: 1, bootstrapToken: "A".repeat(bootstrapToken.length) }),
    );
    assert.equal(mismatched.status, 401);
    assert.deepEqual(JSON.parse(mismatched.body), { code: "unauthorized" });
    assert.equal(mismatched.cause, "bootstrap_token_mismatch");

    const redeemed = await bootstrap(server.origin);
    assert.equal(redeemed.status, 200);
    const second = await bootstrap(server.origin);
    assert.equal(second.status, 401);
    assert.deepEqual(await second.json(), { code: "unauthorized" });
    assert.equal(second.headers.get(BOOTSTRAP_CAUSE_HEADER), "bootstrap_token_consumed");
  } finally {
    await server.close();
  }
});

test("the bootstrap route names the malformed-request branches without changing their statuses", async () => {
  const handler = chatOnlyHandler(async (context) => stateForChat(context));
  const server = await start(handler);
  try {
    const query = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap?unexpected=1",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken }),
    );
    assert.equal(query.status, 409);
    assert.deepEqual(JSON.parse(query.body), { code: "malformed_request" });
    assert.equal(query.cause, "bootstrap_query_rejected");

    const contentType = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "text/plain" },
      JSON.stringify({ apiVersion: 1, bootstrapToken }),
    );
    assert.equal(contentType.status, 409);
    assert.deepEqual(JSON.parse(contentType.body), { code: "malformed_request" });
    assert.equal(contentType.cause, "bootstrap_content_type_rejected");
  } finally {
    await server.close();
  }
});

test("a Chat half this Host cannot read answers a root without it, and the session it minted survives", async () => {
  // Failure caught: the launch whose one-shot token was spent by a root projection that then threw,
  // AND whose session was retired with it - so the page had no conversation, no game surface and no
  // session for the Chat half's own route to answer on. The two halves of a composed root are two
  // producer seams, so a Chat fault costs the Chat half's member and nothing else: the Game half, the
  // session and the Game surface keep their places (`composed-reference-game-browser.game-half.test.ts`
  // holds the same rule from the Game side, and the pair is what makes the two surfaces peers).
  const cases: readonly Readonly<{
    name: string;
    readChat: (context: ComposedReferenceGameBrowserReadContext) => ReturnType<typeof stateForChat>;
  }>[] = [
    {
      name: "a projection of another profile",
      readChat: (context) => ({
        ...stateForChat(context),
        build: { ...stateForChat(context).build, profileId: "gamebuddy.chat-core.other" },
      }),
    },
    {
      name: "a producer that names its own check",
      readChat: () => {
        throw new Error("composed_reference_game_chat_snapshot_invalid");
      },
    },
    {
      name: "a producer that names nothing projectable",
      readChat: () => {
        throw new Error("C:\\Users\\player\\AppData\\Local\\GameBuddy\\chat.db is locked");
      },
    },
  ];
  for (const testCase of cases) {
    const server = await start(chatOnlyHandler(async (context) => testCase.readChat(context)));
    try {
      const opened = await bootstrap(server.origin);
      assert.equal(opened.status, 200, `${testCase.name}: a Chat fault is not the document's`);
      const root = (await opened.json()) as Record<string, unknown>;
      assert.equal(Object.hasOwn(root, "chat"), false, `${testCase.name}: the Chat half is absent`);
      const cookie = opened.headers.get("set-cookie");
      assert.ok(cookie !== null, `${testCase.name}: the session is minted and published`);
      const state = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
        headers: { origin: server.origin, cookie: cookie.split(";", 1)[0]! },
      });
      assert.equal(state.status, 200, `${testCase.name}: the root read answers on that session`);
      assert.equal(Object.hasOwn((await state.json()) as Record<string, unknown>, "chat"), false);
    } finally {
      await server.close();
    }
  }

  // The GAME half never reaches this body: a Game projection that breaks answers a root with no
  // `game` member and a session that stays alive, so there is no refusal for a game fault to name
  // (`composed-reference-game-browser.game-half.test.ts` holds that direction).
});

test("a Chat half that cannot be read is answered on /state too, and no other refusal body gained a field", async () => {
  // Failure caught: a page that could not tell which half broke. Both root routes - the bootstrap that
  // mints the session and the authenticated `/state` - used to refuse the WHOLE document for a Chat
  // fault, so the game surface beside it was refused as well. Now each half's fault costs that half's
  // member (`readChatHalf`), on both routes, and every other refusal on this surface keeps exactly the
  // body it had: no cause, no second spelling.
  let chatFails = false;
  const handler = chatOnlyHandler(async (context) => {
    if (chatFails) throw new Error("composed_reference_game_chat_snapshot_invalid");
    return stateForChat(context);
  });
  const server = await start(handler);
  try {
    const session = await bootstrap(server.origin);
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";", 1)[0]!;
    const healthy = (await session.json()) as Record<string, unknown>;
    assert.equal(Object.hasOwn(healthy, "chat"), true, "a Chat half that reads is published");

    // The same session, still alive, asking again while the Chat producer is broken: the answer is the
    // root without its Chat half - not a refusal the page has to classify.
    chatFails = true;
    const broken = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(broken.status, 200);
    assert.equal(broken.headers.get(BOOTSTRAP_CAUSE_HEADER), null);
    assert.equal(Object.hasOwn((await broken.json()) as Record<string, unknown>, "chat"), false);
    chatFails = false;

    // A session that is not there is still the closed body it always was, on the same route.
    const unauthorized = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, "sec-fetch-site": "same-origin" },
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get(BOOTSTRAP_CAUSE_HEADER), null);
    assert.deepEqual(await unauthorized.json(), { code: "unauthorized" });

    const unknown = await fetch(`${server.origin}/api/composed-reference-game/v1/unknown`, {
      headers: { origin: server.origin },
    });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.get(BOOTSTRAP_CAUSE_HEADER), null);
    assert.deepEqual(await unknown.json(), { code: "not_found" });
  } finally {
    await server.close();
  }

  // The one other root read in this surface is the Game half's own, and its refusal is not the
  // composed root's: it keeps the closed body, with no cause and no branch header.
  //
  // The refusal is raised AFTER the bootstrap, and it has to be: the bootstrap composes the whole
  // root, so a `readGame` that throws cannot mint a session at all (it answers the root's own 409,
  // which is the pair asserted above). Sequencing it here is what makes the `/game` route the thing
  // under test rather than a bootstrap that never completed.
  let gameReadFails = false;
  const failingGame = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => {
      if (gameReadFails) throw new Error("stardew_player_host_launch_runtime_unavailable");
      return stateForGame(context);
    },
  });
  const gameServer = await start(failingGame);
  try {
    const session = await bootstrap(gameServer.origin);
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";", 1)[0]!;
    gameReadFails = true;
    const game = await fetch(`${gameServer.origin}/api/composed-reference-game/v1/game`, {
      headers: { origin: gameServer.origin, cookie },
    });
    assert.equal(game.status, 409);
    assert.equal(game.headers.get(BOOTSTRAP_CAUSE_HEADER), null);
    assert.deepEqual(await game.json(), { code: "state_unavailable" });
  } finally {
    await gameServer.close();
  }
});

test("the lifecycle activation route refuses an admission issued for another operation", async () => {
  // Failure caught: activation reachable through a grant that was issued for a different
  // operation, which would let the browser stage a player host with an admission that never
  // named staging. The mounted seam consumes the exact `lifecycle_activation` operation, so an
  // admission the route issues for anything else is refused before any staging could start.
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameActivate: async (admission) => {
      const consumed = consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
        handler.lifecycleActivationIssuer,
        admission,
        "game_setup",
        () => "staged",
      );
      if (consumed === undefined) throw new Error("stardew_lifecycle_activation_admission_invalid");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/lifecycle/activate`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: "unauthorized" });
  } finally {
    await server.close();
  }
});

test("an activation that cannot hand the ended attempt back answers with the registration it still holds", async () => {
  // Failure caught: the press a surface offers after a game ended is the activation that hands the
  // attempt back and stages the next one, and when that settle refuses the ended attempt still holds
  // the durable registration pointer (`stardew_player_host_attempt_settle_refused`,
  // stardew-production-lifecycle-coordinator.internal.ts). Answered as the generic `state_unavailable`
  // the player read "The game is not available right now ... reload the page", which names neither the
  // holder nor the two things that free it. It is the SAME fact the reservation reports by name, so it
  // answers with the same word.
  let handler!: ReturnType<typeof createComposedReferenceGameBrowserRequestHandler>;
  handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
    gameActivate: async () => {
      throw new Error("stardew_player_host_attempt_settle_refused");
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/lifecycle/activate`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "x-csrf-token": root.chat.csrfToken,
        "content-type": "application/json",
      },
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: "stardew_bootstrap_registration_held" });
  } finally {
    await server.close();
  }
});

/** The exact settings projection the coordinator publishes, for the route tests. */
function settingsProjection(
  denied: readonly string[],
  minimum: number,
): Readonly<{
  apiVersion: 1;
  revision: number;
  families: { familyId: string; denied: boolean }[];
  advanceDayMinimumOnlineFarmers: number;
  windowMode: "background" | "visible";
  appliesToRunningGame: {
    actionPolicy: "within_seconds";
    advanceDayMinimumOnlineFarmers: "next_world_load";
    windowMode: "next_world_load";
    deniedActions: "within_seconds";
  };
}> {
  return {
    apiVersion: 1,
    revision: 1,
    families: [
      { familyId: "farming_crops", denied: denied.includes("farming_crops") },
      { familyId: "npc_social", denied: denied.includes("npc_social") },
    ],
    advanceDayMinimumOnlineFarmers: minimum,
    windowMode: "background",
    appliesToRunningGame: {
      actionPolicy: "within_seconds",
      advanceDayMinimumOnlineFarmers: "next_world_load",
      windowMode: "next_world_load",
      deniedActions: "within_seconds",
    },
  };
}

const SETTINGS_PATH = "/api/composed-reference-game/v1/game/stardew/settings";

test("the settings route reads and writes only the player-owned fields, and refuses a stale revision", async () => {
  let current: ReturnType<typeof settingsProjection> = settingsProjection([], 1);
  const updates: unknown[] = [];
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithSettings }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    stardewSettings: {
      async read(admission) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_read",
          () => current,
        )!;
      },
      async update(admission, command) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_update",
          () => {
            updates.push(command);
            // The store's own CAS rule, reproduced at the seam: a save that read an
            // older revision is refused and nothing is written.
            if (command.expectedRevision !== current.revision) throw new StardewPlayerSettingsRevisionConflict();
            current = {
              ...settingsProjection(command.deniedActionFamilies, command.advanceDayMinimumOnlineFarmers),
              revision: current.revision + 1,
            };
            return current;
          },
        )!;
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;

    const readResponse = await fetch(`${server.origin}${SETTINGS_PATH}`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(readResponse.status, 200);
    const readBody = (await readResponse.json()) as { revision: number; advanceDayMinimumOnlineFarmers: number };
    assert.equal(readBody.revision, 1);
    assert.equal(readBody.advanceDayMinimumOnlineFarmers, 1);

    // A save the surface really sends: one family switched off and the co-op floor raised.
    const saveResponse = await fetch(`${server.origin}${SETTINGS_PATH}`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        expectedRevision: 1,
        deniedActionFamilies: ["farming_crops"],
        advanceDayMinimumOnlineFarmers: 2,
      }),
    });
    assert.equal(saveResponse.status, 200);
    const saved = (await saveResponse.json()) as {
      revision: number;
      families: { familyId: string; denied: boolean }[];
      advanceDayMinimumOnlineFarmers: number;
      appliesToRunningGame: Record<string, string>;
    };
    assert.equal(saved.revision, 2);
    assert.deepEqual(
      saved.families.filter((family) => family.denied).map((family) => family.familyId),
      ["farming_crops"],
    );
    assert.equal(saved.advanceDayMinimumOnlineFarmers, 2);
    // The per-field promise the surface renders, straight off the wire.
    assert.deepEqual(saved.appliesToRunningGame, {
      actionPolicy: "within_seconds",
      advanceDayMinimumOnlineFarmers: "next_world_load",
      windowMode: "next_world_load",
      deniedActions: "within_seconds",
    });
    assert.deepEqual(updates, [
      {
        apiVersion: 1,
        expectedRevision: 1,
        deniedActionFamilies: ["farming_crops"],
        advanceDayMinimumOnlineFarmers: 2,
      },
    ]);

    // The same revision again is the stale save: refused by name, nothing written.
    const staleResponse = await fetch(`${server.origin}${SETTINGS_PATH}`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        expectedRevision: 1,
        deniedActionFamilies: [],
        advanceDayMinimumOnlineFarmers: 1,
      }),
    });
    assert.equal(staleResponse.status, 409);
    assert.deepEqual(await staleResponse.json(), { code: "stardew_settings_revision_conflict" });
    // The route cannot know a revision, so a stale save really does reach the seam -
    // and the record's CAS is what refuses it, after which nothing is written.
    assert.equal(updates.length, 2);
    assert.equal(current.revision, 2);

    // A body naming anything beside those two fields is not this route's to accept.
    const foreignResponse = await fetch(`${server.origin}${SETTINGS_PATH}`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({
        apiVersion: 1,
        expectedRevision: 2,
        deniedActionFamilies: [],
        advanceDayMinimumOnlineFarmers: 1,
        ExperimentalActions: ["native_express_emote_v1"],
      }),
    });
    assert.equal(foreignResponse.status, 409);
    assert.deepEqual(await foreignResponse.json(), { code: "malformed_request" });
    // Unlike a stale revision, a field this route does not own never reaches the
    // seam at all: the body is refused as malformed before dispatch.
    assert.equal(updates.length, 2);
  } finally {
    await server.close();
  }
});

test("the settings routes are absent when the profile does not declare them", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    await initial.json();
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const response = await fetch(`${server.origin}${SETTINGS_PATH}`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { code: "not_found" });
  } finally {
    await server.close();
  }
});

/**
 * The Game surface's own push route.
 *
 * These are the transport's own facts - the epoch and cursor the snapshot carries, a frame arriving on a live
 * connection, and the one answer a cursor the stream cannot serve gets. What the frames mean to a player is the
 * mounted journeys' subject (`dialogue-web/tests/`); what they are is this.
 */
function parseSseFrame(block: string): { id: string; event: string; data: unknown } | null {
  let id = "";
  let event = "";
  let data = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("id: ")) id = line.slice(4);
    else if (line.startsWith("event: ")) event = line.slice(7);
    else if (line.startsWith("data: ")) data = line.slice(6);
  }
  if (event === "" || data === "") return null;
  return { id, event, data: JSON.parse(data) as unknown };
}

/** One open event connection: the status it answered, the frames it delivered, and its own end. */
function openGameEvents(origin: string, headers: Record<string, string>, path: string) {
  const frames: Array<{ id: string; event: string; data: unknown }> = [];
  const waiters: Array<{ count: number; resolve: (value: typeof frames) => void }> = [];
  let resolveStatus!: (status: number) => void;
  const status = new Promise<number>((resolve) => {
    resolveStatus = resolve;
  });
  const url = new URL(path, origin);
  const request = httpRequest(
    {
      host: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: { ...headers, host: url.host },
    },
    (response) => {
      resolveStatus(response.statusCode ?? 0);
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffer += chunk;
        for (let boundary = buffer.indexOf("\n\n"); boundary >= 0; boundary = buffer.indexOf("\n\n")) {
          const frame = parseSseFrame(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          if (frame === null) continue;
          frames.push(frame);
          for (const waiter of [...waiters]) {
            if (frames.length < waiter.count) continue;
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(frames);
          }
        }
      });
    },
  );
  request.end();
  return {
    frames,
    status,
    waitFor(count: number): Promise<typeof frames> {
      if (frames.length >= count) return Promise.resolve(frames);
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
    close() {
      request.destroy();
    },
  };
}

test("the game event route streams a fact change and carries the epoch/cursor the snapshot published", async () => {
  const stream = createGameEventStream();
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      const base = stateForGame(context);
      return { ...base, eventStream: { epoch: stream.epoch, cursor: stream.cursor } };
    },
    gameEventStream: stream,
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    await initial.json();
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;

    const snapshot = await fetch(`${server.origin}/api/composed-reference-game/v1/game`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(snapshot.status, 200);
    const { eventStream } = (await snapshot.json()) as { eventStream: { epoch: string; cursor: string } };
    assert.equal(eventStream.epoch, stream.epoch);

    // The cursor the snapshot carried replays nothing (it IS the stream's position) and leaves a live
    // subscription behind: the frame below is published after the connection is open.
    const connection = openGameEvents(
      server.origin,
      { origin: server.origin, cookie },
      `/api/composed-reference-game/v1/events?cursor=${encodeURIComponent(eventStream.cursor)}`,
    );
    assert.equal(await connection.status, 200);
    stream.publish({ fact: "selectedWorld", game: { selectedWorld: "Farm_1" } });
    const frames = await connection.waitFor(1);
    connection.close();

    assert.equal(frames[0]!.event, "game.fact_changed");
    assert.deepEqual((frames[0]!.data as { payload: unknown }).payload, {
      fact: "selectedWorld",
      game: { selectedWorld: "Farm_1" },
    });
    assert.deepEqual(stream.decodeCursor(frames[0]!.id), { epoch: stream.epoch, sequence: 1 });
  } finally {
    await server.close();
  }
});

test("a game event cursor this stream cannot serve is answered with one resync frame naming the reason", async () => {
  const stream = createGameEventStream(2);
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    gameEventStream: stream,
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    await initial.json();
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const headers = { origin: server.origin, cookie };
    const readReason = async (cursor: string): Promise<string> => {
      const connection = openGameEvents(
        server.origin,
        headers,
        `/api/composed-reference-game/v1/events?cursor=${encodeURIComponent(cursor)}`,
      );
      assert.equal(await connection.status, 200);
      const frames = await connection.waitFor(1);
      connection.close();
      assert.equal(frames[0]!.event, "game.stream_resync_required");
      assert.equal(frames.length, 1);
      return (frames[0]!.data as { payload: { reason: string } }).payload.reason;
    };

    // A cursor minted by another process epoch: this stream never held that position.
    assert.equal(await readReason(stream.encodeCursor({ epoch: "Z".repeat(43), sequence: 0 })), "epoch_changed");
    // A cursor that is not this stream's encoding at all.
    assert.equal(await readReason("not-a-cursor"), "ambiguous_cursor");
    // A position ahead of anything this stream published.
    assert.equal(await readReason(stream.encodeCursor({ epoch: stream.epoch, sequence: 9 })), "ambiguous_cursor");

    // A position the bounded window no longer holds: three frames into a two-frame ring.
    for (const world of ["Farm_1", "Farm_2", "Farm_3"]) {
      stream.publish({ fact: "selectedWorld", game: { selectedWorld: world } });
    }
    assert.equal(await readReason(stream.encodeCursor({ epoch: stream.epoch, sequence: 0 })), "gap");
  } finally {
    await server.close();
  }
});

test("the game event route is not mounted on a handler that holds no stream", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    await initial.json();
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const response = await fetch(`${server.origin}/api/composed-reference-game/v1/events`, {
      headers: { origin: server.origin, cookie },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { code: "not_found" });
  } finally {
    await server.close();
  }
});
