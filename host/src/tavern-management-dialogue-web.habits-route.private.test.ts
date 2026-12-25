/**
 * `character.habits.read` / `character.habits.update` through the real dispatcher and the real save.
 *
 * Her habits are the rules her card gave her, and the switches are the player's override on the same
 * durable identity profile - the record her directive lives in - so the pair is addressed and CASed exactly like
 * `character.voice.*`: the mounted companion's handle resolves, any other handle is a 404, a read
 * is a same-origin fetch and a save is a CSRF-bound write against the profile revision the browser
 * read.
 *
 * The failure this file holds down is the one the lane started from: a durable field that reaches
 * the prompt (`renderIdentityProfile` renders these rows under `[Dialogue Examples]`, and the Chat
 * system prompt is built from that rendering) with no writer anywhere. The prompt reading itself is
 * `companion-examples-service.test.ts`'s; this is the wire's own half.
 */
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";

import {
  createIdentityProfileBinding,
  DEFAULT_IDENTITY_PROFILE,
  readIdentityProfile,
  validateIdentityProfile,
  writeIdentityProfile,
  writeIdentityProfileBinding,
} from "./identity-profile.js";
import { bindWindowsStaleLockReclaimer } from "./path-lock.js";
import { identityKey, resolveRuntimePaths, type CompanionIdentity } from "./runtime-identity.js";
import { canonicalTestRoot } from "./test-support/canonical-test-root.test-support.js";
import { type CompanionHabitsV1, composeTavernProfile } from "./tavern/browser-contract/index.js";
import { projectCompanionHabits, updateMountedCompanionHabits } from "./tavern/companion-habits-service.js";
import { startTavernManagementDialogueWebServer } from "./tavern-management-dialogue-web.js";
import { createBuildWindowsStaleLockReclaimer } from "./windows-stale-lock-reclaimer/index.js";

test.before(async () => {
  bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
});

test.after(() => {
  bindWindowsStaleLockReclaimer(undefined);
});

const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const handle = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const foreignHandle = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";
const profileRevision = 3;

const identity: CompanionIdentity = Object.freeze({
  continuityId: "continuity-habits-route",
  companionId: "companion-habits-route",
  playerId: "player-habits-route",
});

const CORE_ROUTES = [
  "bootstrap",
  "state.read",
  "draft.read",
  "draft.save",
  "draft.discard",
  "chat.list",
  "chat.rename",
  "world-info.read",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;

const CORE_OPERATIONS = [
  "draft.save",
  "draft.discard",
  "chat.rename",
  "world-info.bind",
  "settings.voice.read",
  "settings.voice.consent",
] as const;

const HABITS_ROUTES = ["character.habits.read", "character.habits.update"] as const;

const profile = composeTavernProfile({
  profileId: "gamebuddy.tavern-management.chat-list-title",
  releaseTier: "tavern_management",
  routeIds: [...CORE_ROUTES, ...HABITS_ROUTES],
  operationIds: [...CORE_OPERATIONS, ...HABITS_ROUTES],
  navigationItemIds: ["chat", "characters"],
});

/** The mounted companion's own rows, written where the composition reads them. */
async function seedProfile(root: string): Promise<{ profilePath: string; runtimeCwd: string }> {
  const paths = resolveRuntimePaths(identity, root, "surface-habits-route");
  const seeded = validateIdentityProfile({
    ...DEFAULT_IDENTITY_PROFILE,
    profileId: "gamebuddy.companion_habits_route",
    revision: profileRevision,
    identity: { ...DEFAULT_IDENTITY_PROFILE.identity, name: "Mira" },
    behaviourHooks: [
      { point: "on_idle_tick", actionId: "sit_seat", edge: "enter", debounceMs: 5000 },
      { point: "on_player_nearby", actionId: "accompany_player", edge: "enter", debounceMs: 3000 },
    ],
  });
  await writeIdentityProfile(paths.identityProfilePath, seeded, { containmentRoot: paths.root });
  await writeIdentityProfileBinding(
    paths.identityProfileBindingPath,
    createIdentityProfileBinding(identityKey(identity), seeded),
    { containmentRoot: paths.root },
  );
  return { profilePath: paths.identityProfilePath, runtimeCwd: paths.runtimeCwd };
}

/** The service the composition binds: the mounted handle only, exactly as the composition does it. */
function habitsServiceFor(root: string, seed: { profilePath: string; runtimeCwd: string }) {
  return Object.freeze({
    async read(candidate: string) {
      if (candidate !== handle) return null;
      const current = await readIdentityProfile(seed.profilePath);
      const projection = projectCompanionHabits(current);
      return Object.freeze({
        profileRevision: current.revision,
        items: projection.items,
        staleDisabledIds: projection.staleDisabledIds,
      });
    },
    async update(candidate: string, command: { expectedProfileRevision: number; disabledHookIds: readonly string[] }) {
      if (candidate !== handle) return null;
      const saved = await updateMountedCompanionHabits({
        identityProfilePath: seed.profilePath,
        runtimeCwd: seed.runtimeCwd,
        containmentRoot: root,
        identityKey: identityKey(identity),
        expectedProfileRevision: command.expectedProfileRevision,
        disabledHookIds: command.disabledHookIds,
        // Nothing pins this profile in a suite that mounts no Chat of hers: the re-pin is a no-op here.
        refreshThreadBindings: async () => 0,
      });
      const current = await readIdentityProfile(seed.profilePath);
      const projection = projectCompanionHabits(current);
      return Object.freeze({
        profileRevision: saved.profileRevision,
        items: projection.items,
        staleDisabledIds: projection.staleDisabledIds,
      });
    },
  });
}

async function bootstrap(origin: string): Promise<{ csrfToken: string; cookie: string }> {
  const response = await fetch(`${origin}/api/tavern/v1/bootstrap`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ apiVersion: 1, bootstrapToken: token }),
  });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return {
    csrfToken: (JSON.parse(body) as { csrfToken: string }).csrfToken,
    cookie: response.headers.get("set-cookie")!.split(";", 1)[0]!,
  };
}

function callHabits(
  origin: string,
  candidate: string,
  session: Readonly<{ csrfToken: string; cookie: string }>,
  body: unknown | null,
  options: Readonly<{ method?: string; csrf?: boolean; search?: string; origin?: string }> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Origin: options.origin ?? origin,
    Cookie: session.cookie,
    "Content-Type": "application/json",
  };
  if (options.csrf !== false) headers["x-csrf-token"] = session.csrfToken;
  return fetch(`${origin}/api/tavern/v1/companions/${candidate}/habits${options.search ?? ""}`, {
    method: options.method ?? (body === null ? "GET" : "PUT"),
    headers,
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  });
}

async function codeOf(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

/** The mounted management services the habits route does not use. */
function managementOptions(habitsService: ReturnType<typeof habitsServiceFor>) {
  return {
    managementStateFacade: Object.freeze({
      read: async () => ({
        selection: { chatHandle: handle, generation: 1, stateRevision: handle },
        companionDisplayName: "Mira",
        companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
        title: "Farm Chat",
        transcript: [],
        draft: { revision: 0, text: null },
        turn: null,
        operations: [],
        worldInfo: null,
      }),
      close: async () => undefined,
    }),
    managementService: Object.freeze({
      async listChats() {
        return { apiVersion: 1 as const, chats: [] };
      },
      async renameChatTitle() {
        throw new Error("rename_not_used");
      },
      async transitionLifecycle() {
        throw new Error("retention_not_used");
      },
      async commitOpeningVariant() {
        throw new Error("opening_variant_not_used");
      },
      async readDraft() {
        return { apiVersion: 1 as const, revision: 0, text: null };
      },
      async saveDraft() {
        throw new Error("draft_save_not_used");
      },
      async discardDraft() {
        throw new Error("draft_discard_not_used");
      },
      async close() {
        // no-op
      },
    }),
    worldInfoService: Object.freeze({
      async read() {
        return { state: "none" as const, revision: handle, items: [] };
      },
      async setBinding() {
        return { state: "none" as const, revision: handle, items: [] };
      },
      async detail() {
        throw new Error("unused_world_info_detail");
      },
      async create() {
        throw new Error("unused_world_info_create");
      },
      async update() {
        throw new Error("unused_world_info_update");
      },
      async delete() {
        throw new Error("unused_world_info_delete");
      },
      async close() {
        // no-op
      },
    }),
    playerPreferenceStore: Object.freeze({
      async read() {
        return {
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
        };
      },
      async update() {
        return {
          revision: 1,
          locale: null,
          disclosureVersion: null,
          consent: "revoked" as const,
          decidedAtMs: 1,
          outputDevice: null,
          persona: null,
          paced: false,
          gamePromptAddition: "",
          appearance: "system" as const,
        };
      },
    }),
    companionHabitsService: habitsService,
    profile,
    bootstrapToken: token,
  };
}

test("her habits are read as lines and saved as the player's own switches", async () => {
  const root = await canonicalTestRoot("tavern-habits-route-");
  const seed = await seedProfile(root);
  const server = await startTavernManagementDialogueWebServer(managementOptions(habitsServiceFor(root, seed)));
  try {
    const origin = server.origin;
    const session = await bootstrap(origin);

    // The read: one readable line per rule the card wrote, nothing switched off yet, and the revision the save CASes on.
    const read = await callHabits(origin, handle, session, null);
    assert.equal(read.status, 200);
    const readBody = (await read.json()) as CompanionHabitsV1;
    assert.equal(readBody.apiVersion, 1);
    assert.equal(readBody.profileRevision, profileRevision);
    assert.deepEqual(
      readBody.items.map((item) => item.text),
      ["闲下来的时候会找张椅子坐下歇歇", "你在旁边的时候会跟过来陪着你走"],
    );
    assert.deepEqual(
      readBody.items.map((item) => item.disabled),
      [false, false],
    );
    assert.deepEqual(readBody.staleDisabledIds, []);
    const firstId = readBody.items[0]!.id;

    // The save switches one off. The reply is the Host's own re-projection - advanced revision, the row marked - not an
    // echo of the request, so a panel that shows the reply cannot disagree with the file.
    const saved = await callHabits(origin, handle, session, {
      apiVersion: 1,
      expectedProfileRevision: profileRevision,
      disabledHookIds: [firstId],
    });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as CompanionHabitsV1;
    assert.equal(savedBody.profileRevision, profileRevision + 1);
    assert.deepEqual(
      savedBody.items.map((item) => item.disabled),
      [true, false],
    );

    // Durable, and the card's own rules are untouched: the switch is the OVERRIDE, so the card export still writes every
    // rule the author wrote.
    const durable = await readIdentityProfile(seed.profilePath);
    assert.deepEqual(durable.disabledBehaviourHooks, [firstId]);
    assert.equal(durable.behaviourHooks?.length, 2);

    // Restoring the card's own set removes the override rather than storing an empty list, which is the shape every reader
    // treats as "the card decides".
    const restored = await callHabits(origin, handle, session, {
      apiVersion: 1,
      expectedProfileRevision: profileRevision + 1,
      disabledHookIds: [],
    });
    assert.equal(restored.status, 200);
    assert.deepEqual(
      ((await restored.json()) as CompanionHabitsV1).items.map((item) => item.disabled),
      [false, false],
    );
    assert.equal((await readIdentityProfile(seed.profilePath)).disabledBehaviourHooks, undefined);

    // A save naming the revision it already replaced is the ordinary stale edit: refused by name, writing nothing.
    const stale = await callHabits(origin, handle, session, {
      apiVersion: 1,
      expectedProfileRevision: profileRevision + 1,
      disabledHookIds: [firstId],
    });
    assert.equal(stale.status, 409);
    assert.equal(await codeOf(stale), "companion_habits_conflict");
    assert.equal((await readIdentityProfile(seed.profilePath)).disabledBehaviourHooks, undefined);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("another companion's handle is 404, a write without CSRF is 403, and a malformed body is 400", async () => {
  const root = await canonicalTestRoot("tavern-habits-route-guards-");
  const seed = await seedProfile(root);
  const server = await startTavernManagementDialogueWebServer(managementOptions(habitsServiceFor(root, seed)));
  try {
    const origin = server.origin;
    const session = await bootstrap(origin);

    assert.equal((await callHabits(origin, foreignHandle, session, null)).status, 404);
    const foreignWrite = await callHabits(origin, foreignHandle, session, {
      apiVersion: 1,
      expectedProfileRevision: profileRevision,
      disabledHookIds: [],
    });
    assert.equal(foreignWrite.status, 404);
    assert.equal(await codeOf(foreignWrite), "companion_not_found");

    const noCsrf = await callHabits(
      origin,
      handle,
      session,
      {
        apiVersion: 1,
        expectedProfileRevision: profileRevision,
        disabledHookIds: [],
      },
      { csrf: false },
    );
    assert.equal(noCsrf.status, 403);
    assert.equal(await codeOf(noCsrf), "csrf_failed");

    // The command's shape is the contract's: an id that is not a string is refused before anything is written.
    const malformed = await callHabits(origin, handle, session, {
      apiVersion: 1,
      expectedProfileRevision: profileRevision,
      disabledHookIds: [7],
    });
    assert.equal(malformed.status, 400);
    assert.equal(await codeOf(malformed), "invalid_request");
    assert.equal((await readIdentityProfile(seed.profilePath)).disabledBehaviourHooks, undefined);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
