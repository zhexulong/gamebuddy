import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { composeGameProfile, GameBrowserFixtureV1 } from "../game-browser-contract/index.js";
import { DEFAULT_IDENTITY_PROFILE, identityProfileHash, validateIdentityProfile } from "../identity-profile.js";
import { resolveRuntimePaths } from "../runtime-identity.js";
import type { BrowserMessageV1 } from "../tavern/browser-contract/index.js";
import type { FinalVoiceInput } from "../voice.js";
import type { VoiceAsrFailure, VoicePartialTranscript } from "../voice-gateway-client.js";
import { createDesktopVoiceIngress, type DesktopVoiceIngressPort } from "../voice-ingress.js";
import {
  attemptPresentationAdmission,
  probePresentationAdmission,
} from "./desktop-presentation-admission-worker-shared.js";
import { sliceBrowserMessagesPage, type ChatMessagesPageQuery } from "../tavern/chat-messages-page.js";
import { searchBrowserMessages, type ChatMessagesSearchQuery } from "../tavern/chat-messages-search.js";
import type { GamePresentationProjection } from "../integration-catalog.js";
import { TavernBrowserFixtureV1 } from "../tavern/browser-contract/index.js";
import * as realChatManagementService from "../tavern/chat-management/chat-management-service.js";
import { createChatEventStream } from "../tavern/chat-event-stream.js";
import { createTestWindowsReparseInspector } from "../windows-reparse-inspector/index.test-support.js";

/**
 * Hermetic fixture for the composition-owned presentation admission owner. It is
 * spawned by desktop-presentation-admission-owner.private.test.ts with
 * `--experimental-test-module-mocks`: only the two mounted-Chat lane builders
 * (the durable state facade and the Chat pipeline service) are mocked by URL,
 * so the real composed static shell composition still verifies a real browser
 * artifact and serves a real loopback listener. The worker prints one JSON line
 * of observations; the test owns every assertion.
 *
 * It releases no path lock, so it binds no Windows stale-lock reclaimer: every
 * durable builder it would reach is mocked by URL, and nothing under
 * `host/src/test-fixtures` imports `path-lock` at all. Measured by running it alone -
 * `node --experimental-test-module-mocks dist-test/test-fixtures/
 * desktop-presentation-admission-owner-worker.js start-close` with no `--import` - which
 * exits 0.
 */

const scenario = process.argv[2] ?? "";
const bootstrapToken = `${"A".repeat(42)}A`;
const constructionFailure = new Error("presentation_lane_construction_failed");
const counts = {
  facadeCreated: 0,
  serviceCreated: 0,
  serviceClosed: 0,
  readGameCalls: 0,
  managementCreated: 0,
  memoryCreated: 0,
  worldInfoCreated: 0,
  repositoryCreated: 0,
  connectionCreated: 0,
  managementClosed: 0,
  memoryClosed: 0,
  worldInfoClosed: 0,
  connectionClosed: 0,
};
const observedProfileIds: Record<string, string | null> = {
  management: null,
  memory: null,
  worldInfo: null,
};
let tavernProfileIdObservedByFacade: string | null = null;
let tavernProfileIdObservedByService: string | null = null;
let facadeSawSharedStream = false;
let serviceSawSharedStream = false;
let issuerBound = false;
let eventStream: ReturnType<typeof createChatEventStream> | undefined;

/**
 * The lane the `switch-during-read` scenario swaps out from under a live management read. The read is
 * held inside the real `ChatThreadStore` the fake management service is built on, so a lane closed
 * before the read resumes refuses it with the store's own error - nothing here invents a closed-store
 * message, and the ordering is the composition's own.
 */
const laneChatHandle = `${"C".repeat(42)}A`;
const fixturePrincipal = Object.freeze({
  playerId: "player_fixture",
  companionId: "companion_fixture",
  continuityId: "continuity_fixture",
});
const laneSeeded = Object.freeze({
  chatThreadId: `chat-${"1".repeat(16)}`,
  chatSurfaceSessionId: `surface-${"1".repeat(16)}`,
});
const laneMounted = Object.freeze({
  chatThreadId: `chat-${"2".repeat(16)}`,
  chatSurfaceSessionId: `surface-${"2".repeat(16)}`,
});
let laneThreads: ReturnType<typeof import("../tavern/chat-thread-store.js").createChatThreadStore> | undefined;
let laneCloseCount = 0;
let laneClosesBeforeReadResume = 0;
let laneReadResumedAfterLaneClose = false;
let laneReadFailure: string | null = null;
const voiceDraft: { revision: number; text: string | null; reads: number } = { revision: 1, text: null, reads: 0 };
const voiceSubmittedCommands: unknown[] = [];
const closeOrder: string[] = [];
const voiceMounted = Object.freeze({
  chatThreadId: `chat-${"3".repeat(16)}`,
  chatSurfaceSessionId: `surface-${"3".repeat(16)}`,
});
let voiceActiveGeneration = 1;
let voiceSelectionReads = 0;
let laneReadEntered: () => void = () => undefined;
const laneReadEnteredGate = new Promise<void>((resolve) => {
  laneReadEntered = resolve;
});
let laneReadRelease: () => void = () => undefined;
const laneReadReleasedGate = new Promise<void>((resolve) => {
  laneReadRelease = resolve;
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A structural lane for the switch scenario. Its services are mocked by URL (as in every scenario here),
 * but the select route reads the mounted lease's own generation and handle projection, so those two
 * facts must be real enough for the route to resolve the Chat the browser named.
 */
function structuralLane(chatThreadId: string, chatSurfaceSessionId: string, selectionGeneration = 1): never {
  return Object.freeze({
    chatThreadId,
    chatSurfaceSessionId,
    browserProjection: Object.freeze({
      chatHandle: laneChatHandle,
      selectionGeneration,
      selectionStateRevision: "lane-state-revision",
      projectChatHandle: () => laneChatHandle,
      projectCompanionHandle: () => "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
      projectMessageHandle: () => "message-lane",
      projectTurnHandle: () => "turn-lane",
    }),
    attachPresentation: () => () => undefined,
    close: async () => undefined,
  }) as never;
}

const handle = `${"B".repeat(42)}A`;
const routeTranscript: readonly BrowserMessageV1[] = Object.freeze([
  Object.freeze({
    handle: Buffer.alloc(32, 1).toString("base64url"),
    role: "companion" as const,
    text: "İstanbul",
    locale: "und" as const,
    order: 0,
    revision: 1,
  }),
  Object.freeze({
    handle: Buffer.alloc(32, 2).toString("base64url"),
    role: "player" as const,
    text: "Meet me in İstanbul tomorrow",
    locale: "und" as const,
    order: 1,
    revision: 1,
  }),
]);

function routeReachabilityLane(): never {
  return Object.freeze({
    chatThreadId: `chat-${"4".repeat(16)}`,
    chatSurfaceSessionId: `surface-${"4".repeat(16)}`,
    browserProjection: Object.freeze({
      chatHandle: handle,
      selectionGeneration: 1,
      selectionStateRevision: handle,
      projectChatHandle: (chatThreadId: string, chatSurfaceSessionId: string) =>
        createHash("sha256").update(`chat:${chatThreadId}\u001f${chatSurfaceSessionId}`, "utf8").digest("base64url"),
      projectCompanionHandle: (companionId: string) =>
        createHash("sha256").update(`companion:${companionId}`, "utf8").digest("base64url"),
      projectMessageHandle: () => handle,
      projectTurnHandle: () => "turn-lane",
    }),
    attachPresentation: () => () => undefined,
    close: async () => undefined,
  }) as never;
}

const base = TavernBrowserFixtureV1.snapshot();
const fakeFacade = Object.freeze({
  read: async () =>
    Object.freeze({
      selection: Object.freeze({ chatHandle: handle, generation: 1, stateRevision: handle }),
      companionDisplayName: "Mira",
      companionHandle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA",
      title: "Exact Chat",
      transcript: Object.freeze([]),
      draft: Object.freeze({ revision: 1, text: null }),
      turn: null,
      operations: base.operations,
      eventStream: null,
    }),
  readDraft: async () => Object.freeze({ apiVersion: 1, revision: 1, text: "Saved draft" }),
  readMessagesPage: async (chatHandle: string, query: ChatMessagesPageQuery) =>
    sliceBrowserMessagesPage(chatHandle, routeTranscript, query),
  searchMessages: async (chatHandle: string, query: ChatMessagesSearchQuery) =>
    searchBrowserMessages(chatHandle, routeTranscript, query),
  // The real facade owns its store and releases it on close; the composition
  // owner's close chain calls this, so the fixture must model it.
  close: async () => undefined,
});

/**
 * The management domains the composed admission must mount for the shell's
 * Chats/Characters/Game/Settings/Memory/World Info panels. Only their creation
 * is observed here; one read route is driven end to end below.
 */
const fakeChatList = Object.freeze({
  apiVersion: 1 as const,
  chats: [
    Object.freeze({
      handle,
      title: "Exact Chat",
      status: "active" as const,
      managementRevision: 1,
      isSelected: true,
      updatedAtMs: 1_760_000_000_000,
      preview: "The parsnips took.",
    }),
  ],
});
const fakeManagementService = Object.freeze({
  listChats: async () => {
    if (scenario === "switch-during-read") {
      // The read the switch must not outrun. It holds until the fixture releases it, then reads the
      // same real store this lane's close closes - so the observation is the store's own verdict.
      laneReadEntered();
      await laneReadReleasedGate;
      laneClosesBeforeReadResume = laneCloseCount;
      laneReadResumedAfterLaneClose = laneCloseCount !== 0;
      try {
        await laneThreads!.listThreads!();
      } catch (error) {
        laneReadFailure = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }
    return fakeChatList;
  },
  renameChatTitle: async () => {
    throw new Error("unused_rename");
  },
  readDraft: async () => {
    voiceDraft.reads += 1;
    return Object.freeze({ apiVersion: 1, revision: voiceDraft.revision, text: voiceDraft.text });
  },
  saveDraft: async () => {
    throw new Error("unused_draft_save");
  },
  discardDraft: async () => {
    throw new Error("unused_draft_discard");
  },
  close: async () => {
    closeOrder.push("management-close");
    laneCloseCount += 1;
    laneThreads?.close?.();
    counts.managementClosed += 1;
  },
});
const fakeMemoryService = Object.freeze({
  read: async () => Object.freeze({ projectionRevision: handle, memories: [] }),
  mutate: async () => {
    throw new Error("unused_memory_mutate");
  },
  close: async () => {
    counts.memoryClosed += 1;
  },
});
const fakeWorldInfoService = Object.freeze({
  read: async () => Object.freeze({ state: "none", revision: handle, items: [] }),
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
  close: async () => {
    counts.worldInfoClosed += 1;
  },
});
const fakeConnectionService = Object.freeze({
  read: async () => {
    throw new Error("unused_connection_read");
  },
  create: async () => {
    throw new Error("unused_connection_create");
  },
  test: async () => {
    throw new Error("unused_connection_test");
  },
  activate: async () => {
    throw new Error("unused_connection_activate");
  },
  selectModel: async () => {
    throw new Error("unused_connection_model");
  },
  remove: async () => {
    throw new Error("unused_connection_remove");
  },
  close: async () => {
    counts.connectionClosed += 1;
  },
});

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

async function artifactFixture(withManifest = true): Promise<{ hostArtifactRoot: string; dispose(): Promise<void> }> {
  const hostArtifactRoot = await mkdtemp(join(tmpdir(), "gamebuddy-presentation-admission-"));
  const root = join(hostArtifactRoot, "browser", "tavern", "v1");
  await mkdir(join(root, "assets"), { recursive: true });
  if (withManifest) {
    const script = Buffer.from("console.log('shell');\n", "utf8");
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
  }
  return {
    hostArtifactRoot,
    dispose: async () => await rm(hostArtifactRoot, { recursive: true, force: true }),
  };
}

const gameProfile = composeGameProfile({
  profileId: "gamebuddy.game.preview",
  releaseTier: "game_preview",
  operationIds: ["game.state.read"],
  navigationItemIds: ["game"],
});

const presentation: GamePresentationProjection = Object.freeze({
  gameProfile,
  async readGame(context) {
    counts.readGameCalls += 1;
    // The composed broker requires the game state to carry the exact broker
    // session facts, so the fixture projects the read context it was handed.
    const state = GameBrowserFixtureV1.state();
    return Object.freeze({
      ...state,
      csrfToken: context.csrfToken,
      browserSession: Object.freeze({ expiresAtMs: context.browserSessionExpiresAtMs }),
    });
  },
  // This fixture holds no Game push channel: it is a Game surface that only ever answers the snapshot, which is a
  // legal mount, and its producer's end still has to exist.
  close: () => undefined,
  lifecycleActivationBindingSink: Object.freeze({
    bindBrowserAdmissionIssuer: () => {
      issuerBound = true;
    },
  }),
});

/**
 * The one shared semantic Chat-selection capability the composed surface mounts
 * `chat.select` from. The production profile declares that route, so an
 * admission without this capability fails closed at composition; the fixture
 * never calls it, so every operation refuses rather than fabricating a switch.
 */
const chatSelectionStub = Object.freeze({
  async requestChatSelection() {
    if (scenario === "switch-during-read") return Object.freeze({ apiVersion: 1, status: "switched" });
    throw new Error("chat_selection_unused");
  },
  async startMountedChatRuntime() {
    if (scenario === "switch-during-read")
      return structuralLane(laneMounted.chatThreadId, laneMounted.chatSurfaceSessionId);
    if (scenario === "voice-ingress") {
      voiceSelectionReads += 1;
      return structuralLane(voiceMounted.chatThreadId, voiceMounted.chatSurfaceSessionId, voiceActiveGeneration);
    }
    throw new Error("chat_selection_unused");
  },
});

/**
 * The semantic catalog observation the retention guard reads. This fixture serves no Chat removal,
 * so the guard never asks it anything; an empty catalog is the honest answer to that.
 */
const chatCatalogStub = Object.freeze({
  async readChatCatalog() {
    return Object.freeze({ threads: Object.freeze([]), expectedSelection: null });
  },
  async recordExpectedSelection() {
    return false;
  },
});

const voiceListeners = {
  final: new Set<(input: FinalVoiceInput) => void>(),
  partial: new Set<(partial: VoicePartialTranscript) => void>(),
  asr: new Set<(failure: VoiceAsrFailure) => void>(),
};
const voiceState = {
  bootstrapCalls: 0,
  pollCalls: 0,
  unsubscribeCalls: { final: 0, partial: 0, asr: 0 },
};
let voiceDetachRecorded = false;
function recordVoiceDetach(): void {
  if (voiceDetachRecorded) return;
  voiceDetachRecorded = true;
  closeOrder.push("voice-stop");
}
const voicePort: DesktopVoiceIngressPort = {
  bootstrapSession: async () => {
    voiceState.bootstrapCalls += 1;
  },
  pollEvents: async () => {
    voiceState.pollCalls += 1;
  },
  onFinalTranscript: (listener) => {
    voiceListeners.final.add(listener);
    return () => {
      voiceListeners.final.delete(listener);
      voiceState.unsubscribeCalls.final += 1;
      recordVoiceDetach();
    };
  },
  onPartialTranscript: (listener) => {
    voiceListeners.partial.add(listener);
    return () => {
      voiceListeners.partial.delete(listener);
      voiceState.unsubscribeCalls.partial += 1;
      recordVoiceDetach();
    };
  },
  onAsrFailure: (listener) => {
    voiceListeners.asr.add(listener);
    return () => {
      voiceListeners.asr.delete(listener);
      voiceState.unsubscribeCalls.asr += 1;
      recordVoiceDetach();
    };
  },
};
const voiceIngress = createDesktopVoiceIngress(voicePort, "desktop_ptt");

function voiceFinalInput(inputId: string, text: string): FinalVoiceInput {
  return {
    sessionId: "desktop_ptt",
    sourceEventId: `source_${inputId}`,
    inputId,
    text,
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    timestampMs: 10,
    actualFormat: { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" },
  };
}

function voiceAsrFailure(): VoiceAsrFailure {
  return {
    sessionId: "desktop_ptt",
    inputId: "voice_input_001",
    locale: "zh-CN",
    providerId: "fake-asr",
    modelRevision: "v1",
    reasonCode: "asr_no_speech",
    timestampMs: 10,
    noSpeech: true,
  };
}

async function waitForVoice(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`voice_fixture_wait_timeout:${label}`);
    await sleep(10);
  }
}

async function main(): Promise<void> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "tavern", "reference-pipeline-state.js")).href, {
    namedExports: {
      createReferencePipelineStateFacade: async (
        _manifest: unknown,
        _lease: unknown,
        profile: { readonly profileId?: string } | undefined,
        stream: unknown,
      ) => {
        if (scenario === "facade-failure") throw constructionFailure;
        counts.facadeCreated += 1;
        tavernProfileIdObservedByFacade = profile?.profileId ?? null;
        facadeSawSharedStream = stream === eventStream;
        return fakeFacade;
      },
    },
  });
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-pipeline-service.js")).href, {
    namedExports: {
      createChatPipelineService: (options: {
        readonly profile?: { readonly profileId?: string };
        readonly eventStream?: unknown;
      }) => {
        counts.serviceCreated += 1;
        tavernProfileIdObservedByService = options?.profile?.profileId ?? null;
        serviceSawSharedStream = options?.eventStream === eventStream;
        return Object.freeze({
          submitAfterResponseCommit: async (command: unknown) => {
            if (scenario !== "voice-ingress") throw new Error("unused_submit");
            voiceSubmittedCommands.push(command);
          },
          readSubmissionStatus: async () => {
            throw new Error("unused_status");
          },
          cancel: async () => {
            throw new Error("unused_cancel");
          },
          close: async () => {
            closeOrder.push("pipeline-close");
            counts.serviceClosed += 1;
          },
        });
      },
    },
  });

  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "tavern", "world-info-management", "world-info-management.js")).href,
    {
      namedExports: {
        createWorldInfoManagementRepository: () => {
          counts.repositoryCreated += 1;
          return Object.freeze({});
        },
      },
    },
  );
  await mock.module(
    pathToFileURL(
      join(moduleDirectory, "..", "tavern", "world-info-binding", "world-info-binding-management-service.js"),
    ).href,
    {
      namedExports: {
        createWorldInfoBindingManagementService: (options: { readonly profile?: { readonly profileId?: string } }) => {
          counts.worldInfoCreated += 1;
          observedProfileIds.worldInfo = options?.profile?.profileId ?? null;
          return fakeWorldInfoService;
        },
      },
    },
  );
  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-management", "chat-management-service.js")).href,
    {
      namedExports: {
        // The export set is NOT hand-maintained: every name the real module publishes is republished here and only
        // the one factory is overridden. A hand-written list drifts the moment the module grows, and the shell that
        // imports the new name (0482b6e2 added `ChatExportTooLargeError`) dies on a SyntaxError in eight tests that
        // say nothing about it.
        ...realChatManagementService,
        createChatManagementService: (options: { readonly profile?: { readonly profileId?: string } }) => {
          counts.managementCreated += 1;
          observedProfileIds.management = options?.profile?.profileId ?? null;
          return fakeManagementService;
        },
      },
    },
  );
  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "tavern", "memory-management", "memory-management.js")).href,
    {
      namedExports: {
        createMemoryManagementService: (options: { readonly profile?: { readonly profileId?: string } }) => {
          counts.memoryCreated += 1;
          observedProfileIds.memory = options?.profile?.profileId ?? null;
          return fakeMemoryService;
        },
      },
    },
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "tavern", "connection-service.js")).href, {
    namedExports: {
      createTavernConnectionService: () => {
        counts.connectionCreated += 1;
        return fakeConnectionService;
      },
    },
  });

  // The branch seam validates the mounted lease it is handed, and this fixture supplies a STRUCTURAL lane rather
  // than a minted one - the same reason the domain factories above are replaced. Its export set is republished
  // whole, so a module that grows one cannot break this fixture.
  const realChatForkService = await import(
    pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-fork-service.js")).href
  );
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-fork-service.js")).href, {
    namedExports: {
      ...realChatForkService,
      createChatForkService: () =>
        Object.freeze({
          async fork() {
            throw new Error("chat_fork_not_used");
          },
        }),
    },
  });

  const { startDesktopPresentationAdmission } = await import(
    pathToFileURL(join(moduleDirectory, "..", "composition", "desktop-presentation-admission-owner.js")).href
  );
  const fixture = await artifactFixture(scenario !== "unverified-artifact");
  eventStream = createChatEventStream();
  const observations: Record<string, unknown> = {
    scenario,
    runtimeRoot:
      scenario === "switch-during-read" || scenario === "route-reachability"
        ? join(fixture.hostArtifactRoot, "runtime-root")
        : "E:/fixture/runtime-root",
  };
  if (scenario === "route-reachability") {
    const routePaths = resolveRuntimePaths(fixturePrincipal, observations.runtimeRoot as string);
    await mkdir(dirname(routePaths.identityProfilePath), { recursive: true });
    const routeProfile = validateIdentityProfile({
      ...DEFAULT_IDENTITY_PROFILE,
      profileId: "gamebuddy.fixture_companion_route",
      identity: { ...DEFAULT_IDENTITY_PROFILE.identity, name: "Mira" },
    });
    await writeFile(
      routePaths.identityProfilePath,
      JSON.stringify({ ...routeProfile, canonicalHash: identityProfileHash(routeProfile) }),
      "utf8",
    );
  }
  if (scenario === "switch-during-read") {
    // One durable Chat exists in this root before the admission mounts: the select route resolves the
    // handle the browser named against the store's own rows, so a switch needs a row to select.
    const { createChatThreadStore, createProfileAwareChatThreadCreationCapability } = await import(
      pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-thread-store.js")).href
    );
    const { identityKey } = await import(pathToFileURL(join(moduleDirectory, "..", "runtime.js")).href);
    await mkdir(observations.runtimeRoot as string, { recursive: true });
    laneThreads = createChatThreadStore(
      observations.runtimeRoot as string,
      identityKey(fixturePrincipal),
    ) as typeof laneThreads;
    await createProfileAwareChatThreadCreationCapability(laneThreads!, {
      async readExact() {
        return { profileId: "profile", revision: 1, canonicalHash: "a".repeat(64) };
      },
    }).createExplicit({
      ...laneSeeded,
      companionId: fixturePrincipal.companionId,
      continuityId: fixturePrincipal.continuityId,
      opening: "blank",
    });
  }
  let admission: Awaited<ReturnType<typeof startDesktopPresentationAdmission>> | undefined;
  try {
    admission = await attemptPresentationAdmission(observations, constructionFailure, () =>
      startDesktopPresentationAdmission({
        manifest: Object.freeze({
          runtimeRoot: observations.runtimeRoot,
          principal: fixturePrincipal,
        }) as never,
        hostArtifactRoot: fixture.hostArtifactRoot,
        bootstrapToken,
        eventStream,
        lease:
          scenario === "switch-during-read"
            ? structuralLane(laneMounted.chatThreadId, laneMounted.chatSurfaceSessionId)
            : scenario === "route-reachability"
              ? routeReachabilityLane()
              : scenario === "voice-ingress"
                ? structuralLane(voiceMounted.chatThreadId, voiceMounted.chatSurfaceSessionId, 1)
                : (Object.freeze({}) as never),
        chatSelection: chatSelectionStub,
        chatCatalog: chatCatalogStub,
        presentation,
        inspector: inspector(),
        ...(scenario === "voice-ingress" ? { voiceIngress } : {}),
      }),
    );
    if (admission !== undefined) {
      const { origin, shellBody } = await probePresentationAdmission(observations, admission, bootstrapToken);
      observations.shellServesArtifact = shellBody.includes("app-abcdef12.js");
      const bootstrap = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
      });
      observations.bootstrapStatus = bootstrap.status;
      if (bootstrap.status === 200) {
        const root = (await bootstrap.json()) as {
          build: { profileId: string };
          chat: { build: { profileId: string }; csrfToken?: string };
          game: { build: { profileId: string } } | null;
        };
        observations.composedProfileId = root.build.profileId;
        observations.chatProfileId = root.chat.build.profileId;
        observations.gameProfileId = root.game?.build.profileId ?? null;
        const cookie = bootstrap.headers.get("set-cookie")!.split(";", 1)[0]!;
        if (scenario === "route-reachability") {
          const jsonl = [
            JSON.stringify({ user_name: "Kai", character_name: "Mira" }),
            JSON.stringify({
              name: "Kai",
              is_user: true,
              is_system: false,
              send_date: 1_700_000_000_000,
              mes: "Hello there",
            }),
            JSON.stringify({
              name: "Mira",
              is_user: false,
              is_system: false,
              send_date: 1_700_000_001_000,
              mes: "Welcome.",
            }),
          ].join("\n");
          const importBody = JSON.stringify({ apiVersion: 1, jsonl, title: "Imported" });
          const importKey = "D".repeat(22);
          const unauth = await fetch(`${origin}/api/tavern/v1/chat/import`, {
            method: "POST",
            headers: { Origin: origin, "Content-Type": "application/json", "idempotency-key": importKey },
            body: importBody,
          });
          observations.unauthImportStatus = unauth.status;
          observations.unauthImportCode = ((await unauth.json()) as { code?: string }).code ?? null;
          const imported = await fetch(`${origin}/api/tavern/v1/chat/import`, {
            method: "POST",
            headers: {
              Origin: origin,
              Cookie: cookie,
              "Content-Type": "application/json",
              "x-csrf-token": root.chat.csrfToken ?? "",
              "idempotency-key": importKey,
            },
            body: importBody,
          });
          observations.importStatus = imported.status;
          observations.importBody = await imported.text();
          const page = await fetch(`${origin}/api/tavern/v1/chats/${handle}/messages?apiVersion=1`, {
            headers: { Origin: origin, Cookie: cookie },
          });
          observations.messagesStatus = page.status;
          observations.messagesBody = await page.text();
          const search = await fetch(`${origin}/api/tavern/v1/chats/${handle}/messages/search?apiVersion=1&q=l`, {
            headers: { Origin: origin, Cookie: cookie },
          });
          observations.searchStatus = search.status;
          observations.searchBody = await search.text();
        }
        if (scenario === "switch-during-read") {
          // A management read is admitted on the mounted lane and held inside it; the switch then runs
          // the real `switchChatLane()` through the real select route. Whichever order the composition
          // chooses, the read's own status is the proof of it.
          const read = fetch(`${origin}/api/tavern/v1/chats?apiVersion=1`, {
            headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
          });
          await laneReadEnteredGate;
          const select = fetch(`${origin}/api/tavern/v1/chat/select`, {
            method: "PUT",
            headers: {
              Origin: origin,
              Cookie: cookie,
              "Sec-Fetch-Site": "same-origin",
              "Content-Type": "application/json",
              "X-CSRF-Token": root.chat.csrfToken ?? "",
            },
            body: JSON.stringify({ apiVersion: 1, selectionGeneration: 1, chatHandle: laneChatHandle }),
          });
          // Release the read once the switch has had its chance to close that lane: bounded only so a
          // switch that waits for the reader cannot hang the fixture.
          await Promise.race([
            select.then(
              () => undefined,
              () => undefined,
            ),
            sleep(400),
          ]);
          laneReadRelease();
          const readResponse = await read;
          observations.laneReadStatus = readResponse.status;
          observations.laneReadBody = readResponse.status === 200 ? null : await readResponse.text();
          observations.laneReadResumedAfterLaneClose = laneReadResumedAfterLaneClose;
          observations.laneClosesBeforeReadResume = laneClosesBeforeReadResume;
          observations.laneReadFailure = laneReadFailure;
          const selectResponse = await select;
          observations.laneSelectStatus = selectResponse.status;
          observations.laneSelectBody = await selectResponse.text();
        }
        // The management domains are mounted on this same origin: one of their
        // read routes answers from the injected service under broker auth, which
        // is the route the shell previously answered 404 for.
        if (scenario !== "switch-during-read") {
          const chats = await fetch(`${origin}/api/tavern/v1/chats?apiVersion=1`, {
            headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
          });
          observations.managementChatsStatus = chats.status;
          observations.managementChatsBody = chats.status === 200 ? await chats.json() : null;
        }
      }
      if (scenario === "voice-ingress") {
        await waitForVoice(() => voiceState.bootstrapCalls === 1 && voiceState.pollCalls >= 1, "voice-bootstrap-poll");
        observations.voiceBootstrapCalls = voiceState.bootstrapCalls;
        observations.voicePollCallsBeforeEvents = voiceState.pollCalls;
        observations.voiceListenersBeforeClose = {
          final: voiceListeners.final.size,
          partial: voiceListeners.partial.size,
          asr: voiceListeners.asr.size,
        };
        for (const listener of [...voiceListeners.partial]) {
          listener({ sessionId: "desktop_ptt", inputId: "voice_input_001", text: "最新中间态" });
        }
        for (const listener of [...voiceListeners.asr]) listener(voiceAsrFailure());
        const replay = eventStream!.subscribe({ epoch: eventStream!.epoch, after: 0, generation: 1 });
        observations.voiceEventTypes = replay.kind === "replay" ? replay.events.map((event) => event.eventType) : null;

        for (const listener of [...voiceListeners.final]) listener(voiceFinalInput("voice_input_001", "去农场看看"));
        await waitForVoice(() => voiceSubmittedCommands.length === 1, "voice-submit");
        const submitted = voiceSubmittedCommands[0] as {
          readonly apiVersion?: unknown;
          readonly selectionGeneration?: unknown;
          readonly text?: unknown;
          readonly locale?: unknown;
          readonly expectedDraftRevision?: unknown;
        };
        observations.voiceSubmittedCommand = {
          apiVersion: submitted.apiVersion,
          selectionGeneration: submitted.selectionGeneration,
          text: submitted.text,
          locale: submitted.locale,
          expectedDraftRevision: submitted.expectedDraftRevision,
        };
        observations.voiceDraftReadsAfterSubmit = voiceDraft.reads;

        voiceDraft.revision = 2;
        voiceDraft.text = "玩家草稿";
        for (const listener of [...voiceListeners.final]) listener(voiceFinalInput("voice_input_002", "不要覆盖草稿"));
        await waitForVoice(() => voiceDraft.reads >= 2, "voice-kept-non-empty-draft");
        await sleep(20);
        observations.voiceSubmittedCountAfterNonEmptyDraft = voiceSubmittedCommands.length;
        observations.voiceDraftAfterNonEmpty = { revision: voiceDraft.revision, text: voiceDraft.text };

        const draftReadsBeforeStale = voiceDraft.reads;
        voiceActiveGeneration = 2;
        for (const listener of [...voiceListeners.final]) listener(voiceFinalInput("voice_input_003", "过期语音"));
        await waitForVoice(() => voiceSelectionReads >= 3, "voice-stale-selection-read");
        await sleep(20);
        observations.voiceSubmittedCountAfterStale = voiceSubmittedCommands.length;
        observations.voiceDraftReadsDuringStale = voiceDraft.reads - draftReadsBeforeStale;
        observations.voiceSelectionReads = voiceSelectionReads;
      }
      observations.issuerBoundBeforeClose = issuerBound;
      await Promise.all([admission.close(), admission.close()]);
      observations.listenerClosedAfterClose = await fetch(`${origin}/`).then(
        () => false,
        () => true,
      );
      observations.serviceClosedAfterClose = counts.serviceClosed;
      if (scenario === "voice-ingress") {
        const pollsAtClose = voiceState.pollCalls;
        await sleep(260);
        observations.voiceCloseOrder = closeOrder;
        observations.voiceUnsubscribeCalls = voiceState.unsubscribeCalls;
        observations.voiceListenerCountsAfterClose = {
          final: voiceListeners.final.size,
          partial: voiceListeners.partial.size,
          asr: voiceListeners.asr.size,
        };
        observations.voicePollCallsAfterCloseWait = voiceState.pollCalls;
        observations.voicePollCallsAtClose = pollsAtClose;
        observations.voicePollingStoppedAfterClose = voiceState.pollCalls === pollsAtClose;
        observations.voiceSubmittedCountAfterClose = voiceSubmittedCommands.length;
      }
    }
  } finally {
    if (admission === undefined) {
      try {
        await rm(fixture.hostArtifactRoot, { recursive: true, force: true });
      } catch {
        // The fixture root is disposable.
      }
    } else {
      await fixture.dispose();
    }
  }
  process.stdout.write(
    `${JSON.stringify({
      ...counts,
      observedProfileIds,
      tavernProfileIdObservedByFacade,
      tavernProfileIdObservedByService,
      facadeSawSharedStream,
      serviceSawSharedStream,
      ...observations,
    })}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? String(error.stack ?? error) : String(error));
  process.exit(1);
});
