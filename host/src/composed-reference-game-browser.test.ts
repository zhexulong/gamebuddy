import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { composeReferenceGameBrowserProfile } from "./composed-browser-contract/index.js";
import {
  type ComposedReferenceGameBrowserReadContext,
  consumeComposedReferenceGameBrowserLifecycleActivationAdmission,
  createComposedReferenceGameBrowserRequestHandler,
  issueComposedReferenceGameBrowserLifecycleActivationAdmission,
} from "./composed-reference-game-browser.js";
import { composeGameProfile, GameBrowserFixtureV1 } from "./game-browser-contract/index.js";
import { createShellControlPort } from "./shell-control-port.js";
import { createGameEventStream } from "./game-browser/game-event-stream.js";
import { composeTavernProfile, TavernBrowserFixtureV1 } from "./tavern/browser-contract/index.js";
import { SettingsRevisionConflict } from "./settings/settings-revision-conflict.js";
import { createStardewBrowserSettings } from "./composition/stardew/browser/settings.js";
import { GAME_ADAPTER_CAPABILITIES } from "./game-adapter-contract/contract.js";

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
const gameProfileWithSettings = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read", "game.stardew.settings.read", "game.stardew.settings.update"],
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
    gameSettings: createStardewBrowserSettings({
      async readPlayerSettings(admission) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_read",
          () => current,
        )!;
      },
      async updatePlayerSettings(admission, command) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_update",
          () => {
            updates.push(command);
            // The store's own CAS rule, reproduced at the seam: a save that read an
            // older revision is refused and nothing is written.
            if (command.expectedRevision !== current.revision) throw new SettingsRevisionConflict();
            current = {
              ...settingsProjection(command.deniedActionFamilies, command.advanceDayMinimumOnlineFarmers),
              revision: current.revision + 1,
            };
            return current;
          },
        )!;
      },
    }),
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

test("the settings capability owns its route path, operation ids and refusal mapping", async () => {
  const operationIds = ["game.stardew.settings.read", "game.stardew.settings.update"] as const;
  const routePath = "/api/composed-reference-game/v1/game/example/settings";
  class CapabilityRefusal extends Error {}
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithSettings }),
    bootstrapToken,
    async readChat(context) {
      return stateForChat(context);
    },
    async readGame(context) {
      return stateForGame(context);
    },
    gameSettings: {
      operationIds,
      routePath,
      async read(admission) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_read",
          () => ({ ok: true }),
        )!;
      },
      async update(admission, command) {
        return consumeComposedReferenceGameBrowserLifecycleActivationAdmission(
          handler.lifecycleActivationIssuer,
          admission,
          "settings_update",
          () => {
            if ((command as { fail?: boolean }).fail === true) throw new CapabilityRefusal();
            return { ok: true };
          },
        )!;
      },
      problemCode(error) {
        return error instanceof CapabilityRefusal ? "stardew_settings_revision_conflict" : "state_unavailable";
      },
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const read = await fetch(`${server.origin}${routePath}`, { headers: { origin: server.origin, cookie } });
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { ok: true });
    const refused = await fetch(`${server.origin}${routePath}`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie,
        "content-type": "application/json",
        "x-csrf-token": root.chat.csrfToken,
      },
      body: JSON.stringify({ fail: true }),
    });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { code: "stardew_settings_revision_conflict" });
    const fixedPath = await fetch(`${server.origin}${SETTINGS_PATH}`, { headers: { origin: server.origin, cookie } });
    assert.equal(fixedPath.status, 404);
    assert.deepEqual(await fixedPath.json(), { code: "not_found" });
  } finally {
    await server.close();
  }
});

test("composed broker rotates with a short-lived single-use renewal token, slides active renewal, and bounds the previous-session grace window", async () => {
  let nowMs = 1_000_000;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    now: () => nowMs,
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
  const renewalBootstrap = async (updatedToken: string) =>
    await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { origin: server.origin, "content-type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: updatedToken }),
    });
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const initialRoot = (await initial.json()) as {
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
    };
    const oldCookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.equal(initialRoot.chat.browserSession.expiresAtMs, nowMs + 7_200_000);

    const firstRenewal = handler.issueRenewalBootstrapToken({ ttlMs: 2_000 });
    assert.notEqual(firstRenewal, bootstrapToken);
    nowMs += 1_000;
    const rotated = await renewalBootstrap(firstRenewal);
    assert.equal(rotated.status, 200);
    const rotatedRoot = (await rotated.json()) as {
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
    };
    const newCookie = rotated.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.notEqual(newCookie, oldCookie);
    assert.notEqual(rotatedRoot.chat.csrfToken, initialRoot.chat.csrfToken);
    assert.equal(rotatedRoot.chat.browserSession.expiresAtMs, nowMs + 7_200_000);
    assert.ok(rotatedRoot.chat.browserSession.expiresAtMs > initialRoot.chat.browserSession.expiresAtMs);

    // Single-use renewal replay and initial-token replay both answer the consumed branch.
    const replayRenewal = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: firstRenewal }),
    );
    assert.equal(replayRenewal.status, 401);
    assert.equal(replayRenewal.cause, "bootstrap_token_consumed");
    const replayInitial = await bootstrap(server.origin);
    assert.equal(replayInitial.status, 401);
    assert.equal(replayInitial.headers.get(BOOTSTRAP_CAUSE_HEADER), "bootstrap_token_consumed");

    // GET and established read routes accept the rotated-out cookie during the grace window.
    const oldRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: oldCookie },
    });
    assert.equal(oldRead.status, 200);
    const newRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: newCookie },
    });
    assert.equal(newRead.status, 200);

    // A mutation presenting the previous-session cookie is refused even with its matching CSRF token.
    const oldMutation = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/game/installation/discovery/confirm",
      {
        origin: server.origin,
        cookie: oldCookie,
        "x-csrf-token": initialRoot.chat.csrfToken,
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      JSON.stringify({ apiVersion: 1 }),
    );
    assert.equal(oldMutation.status, 401);
    assert.deepEqual(JSON.parse(oldMutation.body), { code: "unauthorized" });

    // The grace window expires on its exact boundary (30_000 ms default), not by wall-clock sleep.
    nowMs += 30_000;
    const expiredOldRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: oldCookie },
    });
    assert.equal(expiredOldRead.status, 401);
    const stillNewRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: newCookie },
    });
    assert.equal(stillNewRead.status, 200);

    // A renewal token past its TTL is refused; the default is 60 s and the ceiling clamps to 120 s.
    const shortLived = handler.issueRenewalBootstrapToken({ ttlMs: 1_000 });
    nowMs += 1_001;
    const expiredShort = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: shortLived }),
    );
    assert.equal(expiredShort.status, 401);
    assert.equal(expiredShort.cause, "bootstrap_token_expired");

    const defaultTtl = handler.issueRenewalBootstrapToken();
    nowMs += 60_001;
    const expiredDefault = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: defaultTtl }),
    );
    assert.equal(expiredDefault.status, 401);
    assert.equal(expiredDefault.cause, "bootstrap_token_expired");

    const clampedTtl = handler.issueRenewalBootstrapToken({ ttlMs: 999_999_999 });
    nowMs += 120_001;
    const expiredClamped = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: clampedTtl }),
    );
    assert.equal(expiredClamped.status, 401);
    assert.equal(expiredClamped.cause, "bootstrap_token_expired");
  } finally {
    await server.close();
  }
});

test("composed broker slides active renewal at 1h55m and 3h50m past hour 4 and rejects expired sessions", async () => {
  let nowMs = 1_000_000;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile: gameProfileWithDiscovery }),
    bootstrapToken,
    now: () => nowMs,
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
  const renewalBootstrap = async (updatedToken: string) =>
    await fetch(`${server.origin}/api/composed-reference-game/v1/bootstrap`, {
      method: "POST",
      headers: { origin: server.origin, "content-type": "application/json" },
      body: JSON.stringify({ apiVersion: 1, bootstrapToken: updatedToken }),
    });
  const readState = async (cookie: string) =>
    await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie },
    });
  try {
    const startMs = nowMs;
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const initialRoot = (await initial.json()) as {
      chat: { browserSession: { expiresAtMs: number } };
    };
    assert.equal(initialRoot.chat.browserSession.expiresAtMs, startMs + 7_200_000);
    const initialCookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;

    nowMs = startMs + 6_900_000;
    const firstRotated = await renewalBootstrap(handler.issueRenewalBootstrapToken({ ttlMs: 2_000 }));
    assert.equal(firstRotated.status, 200);
    const firstRoot = (await firstRotated.json()) as {
      chat: { browserSession: { expiresAtMs: number } };
    };
    assert.equal(firstRoot.chat.browserSession.expiresAtMs, nowMs + 7_200_000);
    assert.ok(firstRoot.chat.browserSession.expiresAtMs > startMs + 7_200_000);
    const firstCookie = firstRotated.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.equal((await readState(firstCookie)).status, 200);
    assert.equal((await readState(initialCookie)).status, 200);

    nowMs += 30_001;
    assert.equal((await readState(initialCookie)).status, 401);
    assert.equal((await readState(firstCookie)).status, 200);

    nowMs = startMs + 13_800_000;
    const secondRotated = await renewalBootstrap(handler.issueRenewalBootstrapToken({ ttlMs: 2_000 }));
    assert.equal(secondRotated.status, 200);
    const secondRoot = (await secondRotated.json()) as {
      chat: { browserSession: { expiresAtMs: number } };
    };
    assert.equal(secondRoot.chat.browserSession.expiresAtMs, nowMs + 7_200_000);
    assert.ok(secondRoot.chat.browserSession.expiresAtMs > startMs + 14_400_000);
    const secondCookie = secondRotated.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.equal((await readState(secondCookie)).status, 200);

    nowMs = startMs + 14_400_000;
    assert.equal((await readState(secondCookie)).status, 200);
    assert.equal((await readState(firstCookie)).status, 401);

    nowMs = secondRoot.chat.browserSession.expiresAtMs;
    assert.equal((await readState(secondCookie)).status, 401);
  } finally {
    await server.close();
  }
});

test("composed broker rejects the cross-port same-site vector on reads, mutations, and bootstrap", async () => {
  const calls: string[] = [];
  const handler = createComposedReferenceGameBrowserRequestHandler({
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
      retry: async () => ({ apiVersion: 1, candidates: [], diagnostics: [] }),
      cancel: async () => ({ apiVersion: 1, status: "cancelled" }),
      manualPicker: async () => ({ apiVersion: 1, status: "accepted" }),
    },
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const otherPortOrigin = "http://127.0.0.1:1";

    for (const headers of [
      { origin: otherPortOrigin, "sec-fetch-site": "same-site", cookie },
      { origin: server.origin, "sec-fetch-site": "same-site", cookie },
      { origin: server.origin, "sec-fetch-site": "cross-site", cookie },
      { origin: server.origin, "sec-fetch-site": "none", cookie },
    ]) {
      const read = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, { headers });
      assert.equal(read.status, 401);
      assert.deepEqual(await read.json(), { code: "unauthorized" });
    }

    for (const headers of [
      { origin: otherPortOrigin, "sec-fetch-site": "same-site" },
      { origin: server.origin, "sec-fetch-site": "same-site" },
      { origin: server.origin, "sec-fetch-site": "cross-site" },
    ]) {
      const mutation = await rawPost(
        server.origin,
        "/api/composed-reference-game/v1/game/installation/discovery/confirm",
        {
          cookie,
          "x-csrf-token": root.chat.csrfToken,
          "content-type": "application/json",
          ...headers,
        },
        JSON.stringify({ apiVersion: 1 }),
      );
      assert.equal(mutation.status, 401);
      assert.deepEqual(JSON.parse(mutation.body), { code: "unauthorized" });
    }
    assert.deepEqual(calls, []);

    const bootstrapAttack = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      {
        origin: otherPortOrigin,
        "sec-fetch-site": "same-site",
        "content-type": "application/json",
      },
      JSON.stringify({ apiVersion: 1, bootstrapToken }),
    );
    assert.equal(bootstrapAttack.status, 401);
    assert.equal(bootstrapAttack.cause, "bootstrap_origin_header_mismatch");

    const sameOriginHeaderAttack = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      {
        origin: server.origin,
        "sec-fetch-site": "same-site",
        "content-type": "application/json",
      },
      JSON.stringify({ apiVersion: 1, bootstrapToken }),
    );
    assert.equal(sameOriginHeaderAttack.status, 401);
    assert.equal(sameOriginHeaderAttack.cause, "bootstrap_fetch_site_rejected");
  } finally {
    await server.close();
  }
});

test("composed broker keeps 409 and the bootstrap cause on a renewal root failure without corrupting the active session", async () => {
  let nowMs = 2_000_000;
  let failChat = false;
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    now: () => nowMs,
    readChat: async (context) => {
      const snapshot = stateForChat(context);
      if (!failChat) {
        return snapshot;
      }
      let profileIdReads = 0;
      return {
        ...snapshot,
        build: new Proxy(snapshot.build, {
          get(target, property, receiver) {
            if (property === "profileId") {
              profileIdReads += 1;
              if (profileIdReads > 3) throw new Error("injected_chat_projection_failure");
            }
            return Reflect.get(target, property, receiver);
          },
        }),
      };
    },
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const oldCookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    await initial.json();

    const renewal = handler.issueRenewalBootstrapToken({ ttlMs: 5_000 });
    failChat = true;
    const failed = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: renewal }),
    );
    assert.equal(failed.status, 409);
    assert.deepEqual(JSON.parse(failed.body), {
      code: "state_unavailable",
      cause: "composed_root_projection_failed",
    });
    assert.equal(failed.cause, "composed_root_projection_failed");

    failChat = false;
    const oldStillActive = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: oldCookie },
    });
    assert.equal(oldStillActive.status, 200);

    const replayFailedRenewal = await rawPost(
      server.origin,
      "/api/composed-reference-game/v1/bootstrap",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify({ apiVersion: 1, bootstrapToken: renewal }),
    );
    assert.equal(replayFailedRenewal.status, 401);
    assert.equal(replayFailedRenewal.cause, "bootstrap_token_consumed");
  } finally {
    await server.close();
  }
});

test("POST /session/renew slides active session expiry past 2h and preserves 30s read-only grace", async () => {
  let nowMs = Date.UTC(2026, 11, 26, 10, 0, 0);
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    now: () => nowMs,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const oldCookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const initialBody = (await initial.json()) as {
      chat: { csrfToken: string; browserSession: { expiresAtMs: number } };
    };
    const oldCsrf = initialBody.chat.csrfToken;

    // 1h55m into play: session is still live and renews cleanly for another full 2h.
    nowMs += 115 * 60 * 1_000;
    const wrongCsrf = await fetch(`${server.origin}/api/composed-reference-game/v1/session/renew`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie: oldCookie,
        "content-type": "application/json",
        "x-csrf-token": "wrong-csrf-token",
      },
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(wrongCsrf.status, 401);

    const renewed = await fetch(`${server.origin}/api/composed-reference-game/v1/session/renew`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie: oldCookie,
        "content-type": "application/json",
        "x-csrf-token": oldCsrf,
      },
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(renewed.status, 200);
    const newCookie = renewed.headers.get("set-cookie")!.split(";", 1)[0]!;
    assert.notEqual(newCookie, oldCookie);
    const renewedBody = (await renewed.json()) as {
      apiVersion: number;
      csrfToken: string;
      browserSession: { expiresAtMs: number };
    };
    assert.equal(renewedBody.apiVersion, 1);
    assert.notEqual(renewedBody.csrfToken, oldCsrf);
    assert.equal(renewedBody.browserSession.expiresAtMs, nowMs + 7_200_000);

    // Rotated-out cookie keeps read grace for 30s, but cannot mutate.
    const oldRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: oldCookie },
    });
    assert.equal(oldRead.status, 200);
    const oldMutate = await fetch(`${server.origin}/api/composed-reference-game/v1/session/renew`, {
      method: "POST",
      headers: {
        origin: server.origin,
        cookie: oldCookie,
        "content-type": "application/json",
        "x-csrf-token": oldCsrf,
      },
      body: JSON.stringify({ apiVersion: 1 }),
    });
    assert.equal(oldMutate.status, 401);

    // Past the 30s grace window, old cookie is rejected; new cookie survives past original 2h mark.
    nowMs += 31_000;
    const oldExpiredRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: oldCookie },
    });
    assert.equal(oldExpiredRead.status, 401);

    nowMs += 10 * 60 * 1_000;
    const newAliveRead = await fetch(`${server.origin}/api/composed-reference-game/v1/state`, {
      headers: { origin: server.origin, cookie: newCookie },
    });
    assert.equal(newAliveRead.status, 200);
  } finally {
    await server.close();
  }
});

const EXTENSIONS_PATH = "/api/composed-reference-game/v1/extensions";

function extensionManifest(directoryName: string, overrides: Record<string, unknown> = {}) {
  return {
    schema: "gamebuddy-extension-manifest/v1",
    adapterId: directoryName,
    displayName: "Dialogue Only",
    version: "1.2.3",
    adapterProtocolVersion: 1,
    entrypoint: "index.js",
    capabilities: ["session", "observation", "speech"],
    minHostVersion: "0.1.0",
    ...overrides,
  };
}

function writeExtension(
  root: string,
  directoryName: string,
  document: unknown,
  entrypointSource = "export const loaded = false;\n",
): void {
  const extensionDir = join(root, directoryName);
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(
    join(extensionDir, "manifest.json"),
    typeof document === "string" ? document : JSON.stringify(document),
  );
  writeFileSync(join(extensionDir, "index.js"), entrypointSource);
}

async function withTempExtensionsRoot(run: (base: string, root: string) => Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), "gamebuddy-composed-extensions-"));
  try {
    await run(base, join(base, "extensions"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

async function readExtensions(origin: string, cookie: string) {
  return await fetch(`${origin}${EXTENSIONS_PATH}`, { headers: { origin, cookie } });
}

test("extensions route refuses an unauthenticated caller with 401", async () => {
  await withTempExtensionsRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "dialogue-only", extensionManifest("dialogue-only"));
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      extensionsRoot: root,
    });
    const server = await start(handler);
    try {
      const response = await fetch(`${server.origin}${EXTENSIONS_PATH}`, {
        headers: { origin: server.origin },
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { code: "unauthorized" });
    } finally {
      await server.close();
    }
  });
});

test("extensions route answers configured false when no extensions root is mounted", async () => {
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    readGame: async (context) => stateForGame(context),
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    await initial.json();
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const response = await readExtensions(server.origin, cookie);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      apiVersion: 1,
      configured: false,
      extensions: [],
      rejected: [],
    });
  } finally {
    await server.close();
  }
});

test("extensions route treats a missing extensions directory as an empty configured root", async () => {
  await withTempExtensionsRoot(async (_base, root) => {
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      extensionsRoot: root,
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      assert.equal(initial.status, 200);
      await initial.json();
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await readExtensions(server.origin, cookie);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        apiVersion: 1,
        configured: true,
        extensions: [],
        rejected: [],
      });
    } finally {
      await server.close();
    }
  });
});

test("extensions route projects a discovered extension safely as disabled without executing it", async () => {
  await withTempExtensionsRoot(async (base, root) => {
    const marker = join(base, "extension-code-executed.marker");
    mkdirSync(root, { recursive: true });
    writeExtension(
      root,
      "dialogue-only",
      extensionManifest("dialogue-only", {
        description: "Read-only manifest description",
        homepage: "https://example.com/extension",
        author: "Ada Lovelace",
      }),
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "executed");\n`,
    );
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      extensionsRoot: root,
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      assert.equal(initial.status, 200);
      await initial.json();
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await readExtensions(server.origin, cookie);
      assert.equal(response.status, 200);
      const capabilities = ["session", "observation", "speech"] as const;
      const body = (await response.json()) as Record<string, unknown>;
      assert.deepEqual(body, {
        apiVersion: 1,
        configured: true,
        extensions: [
          {
            adapterId: "dialogue-only",
            displayName: "Dialogue Only",
            version: "1.2.3",
            capabilities,
            permissionSummary: Object.fromEntries(
              GAME_ADAPTER_CAPABILITIES.map((capability) => [
                capability,
                (capabilities as readonly string[]).includes(capability),
              ]),
            ),
            enabled: false,
          },
        ],
        rejected: [],
      });
      const [extension] = body.extensions as Record<string, unknown>[];
      assert.ok(extension);
      assert.deepEqual(Object.keys(extension).sort(), [
        "adapterId",
        "capabilities",
        "displayName",
        "enabled",
        "permissionSummary",
        "version",
      ]);
      assert.equal(existsSync(marker), false, "extension entrypoint code must never execute during discovery");
    } finally {
      await server.close();
    }
  });
});

test("extensions route reports malformed and unsafe manifests while discovering sibling extensions", async () => {
  await withTempExtensionsRoot(async (_base, root) => {
    mkdirSync(root, { recursive: true });
    writeExtension(root, "sibling", extensionManifest("sibling"));
    writeExtension(root, "malformed", "{ not valid json");
    writeExtension(root, "unsafe", extensionManifest("unsafe", { entrypoint: "../outside.js" }));
    writeExtension(root, "wrong-directory", extensionManifest("wrong-directory", { adapterId: "another-extension" }));
    const handler = createComposedReferenceGameBrowserRequestHandler({
      profile: composeReferenceGameBrowserProfile({ tavernProfile, gameProfile }),
      bootstrapToken,
      readChat: async (context) => stateForChat(context),
      readGame: async (context) => stateForGame(context),
      extensionsRoot: root,
    });
    const server = await start(handler);
    try {
      const initial = await bootstrap(server.origin);
      assert.equal(initial.status, 200);
      await initial.json();
      const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
      const response = await readExtensions(server.origin, cookie);
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        extensions: { adapterId: string; enabled: boolean }[];
        rejected: unknown[];
      };
      assert.deepEqual(
        body.extensions.map((extension) => [extension.adapterId, extension.enabled]),
        [["sibling", false]],
      );
      assert.deepEqual(body.rejected, [
        { directoryName: "malformed", code: "extension_manifest_invalid" },
        { directoryName: "unsafe", code: "extension_path_unsafe", field: "entrypoint" },
        { directoryName: "wrong-directory", code: "extension_id_mismatch", field: "adapterId" },
      ]);
    } finally {
      await server.close();
    }
  });
});

test("composed broker serves shell update and diagnostics actions with session auth and CSRF", async () => {
  const diagnosticsDir = mkdtempSync(join(tmpdir(), "gamebuddy-shell-broker-"));
  const opened: string[] = [];
  const shellControlPort = createShellControlPort({
    currentVersion: "1.2.0",
    diagnosticsDir,
    openDirectory: (directory) => {
      opened.push(directory);
    },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          tag_name: "v1.2.0",
          html_url: "https://github.com/zhexulong/gamebuddy/releases/tag/v1.2.0",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  const handler = createComposedReferenceGameBrowserRequestHandler({
    profile: composeReferenceGameBrowserProfile({ tavernProfile }),
    bootstrapToken,
    readChat: async (context) => stateForChat(context),
    shellControlPort,
  });
  const server = await start(handler);
  try {
    const initial = await bootstrap(server.origin);
    assert.equal(initial.status, 200);
    const cookie = initial.headers.get("set-cookie")!.split(";", 1)[0]!;
    const root = (await initial.json()) as { chat: { csrfToken: string } };
    const shellRequest = (
      action: "check-update" | "open-diagnostics",
      headers: Readonly<Record<string, string>>,
    ): Promise<Response> =>
      fetch(`${server.origin}/api/shell/v1/${action}`, {
        method: "POST",
        headers: { origin: server.origin, ...headers },
      });

    const unauthenticated = await shellRequest("check-update", {});
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(await unauthenticated.json(), { ok: false, code: "unauthorized" });

    const missingCsrf = await shellRequest("check-update", { cookie });
    assert.equal(missingCsrf.status, 400);
    assert.deepEqual(await missingCsrf.json(), { ok: false, code: "invalid_request" });

    const wrongCsrf = await shellRequest("check-update", {
      cookie,
      "x-csrf-token": "wrong-csrf",
    });
    assert.equal(wrongCsrf.status, 403);
    assert.deepEqual(await wrongCsrf.json(), { ok: false, code: "csrf_failed" });

    const update = await shellRequest("check-update", {
      cookie,
      "x-csrf-token": root.chat.csrfToken,
    });
    assert.equal(update.status, 200);
    assert.deepEqual(await update.json(), {
      ok: true,
      action: "check-update",
      status: "completed",
      message: "当前已是最新版本 (v1.2.0)",
    });

    const diagnostics = await shellRequest("open-diagnostics", {
      cookie,
      "x-csrf-token": root.chat.csrfToken,
    });
    assert.equal(diagnostics.status, 200);
    assert.deepEqual(await diagnostics.json(), {
      ok: true,
      action: "open-diagnostics",
      status: "completed",
      message: "已打开诊断目录",
    });
    assert.deepEqual(opened, [diagnosticsDir]);
  } finally {
    await server.close();
    rmSync(diagnosticsDir, { recursive: true, force: true });
  }
});
