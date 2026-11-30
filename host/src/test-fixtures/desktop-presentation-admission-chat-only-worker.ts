import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { TavernBrowserFixtureV1 } from "../tavern/browser-contract/index.js";
import { createChatEventStream } from "../tavern/chat-event-stream.js";
import { createTestWindowsReparseInspector } from "../windows-reparse-inspector/index.test-support.js";

/**
 * Hermetic fixture for the composition-owned Chat Core presentation entry
 * point. It is spawned by desktop-presentation-admission-owner.private.test.ts with
 * `--experimental-test-module-mocks`: only the mounted-Chat lane builders (the
 * durable state facade and the Chat pipeline service) are mocked by URL, so the
 * real composed static shell composition still verifies a real browser artifact
 * and serves a real loopback listener. No game projection is ever supplied, so
 * the variant constructs no Game authority. The worker prints one JSON line of
 * observations; the test owns every assertion.
 *
 * It releases no path lock, so it binds no Windows stale-lock reclaimer: every
 * durable builder it would reach is mocked by URL, and nothing under
 * `host/src/test-fixtures` imports `path-lock` at all. Measured by running it alone -
 * `node --experimental-test-module-mocks dist-test/test-fixtures/
 * desktop-presentation-admission-chat-only-worker.js start-close` with no `--import` - which
 * exits 0.
 */

const scenario = process.argv[2] ?? "";
const bootstrapToken = `${"A".repeat(42)}A`;
const constructionFailure = new Error("chat_only_lane_construction_failed");
const counts = { facadeCreated: 0, serviceCreated: 0, serviceClosed: 0 };
let tavernProfileIdObservedByFacade: string | null = null;
let tavernProfileIdObservedByService: string | null = null;
let facadeSawSharedStream = false;
let serviceSawSharedStream = false;
let voiceSurfaceObservedByFacade: boolean | null = null;
let eventStream: ReturnType<typeof createChatEventStream> | undefined;

const handle = `${"B".repeat(42)}A`;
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
      // The fixture mirrors the real facade projection: the voice surface
      // reader supplied to construction surfaces as the additive snapshot field.
      voice: voiceSurfaceObservedByFacade === true ? Object.freeze({ state: "ready" }) : null,
    }),
  readDraft: async () => Object.freeze({ apiVersion: 1, revision: 1, text: "Saved draft" }),
  // The real facade owns its store and releases it on close; the composition
  // owner's close chain calls this, so the fixture must model it.
  close: async () => undefined,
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
  const hostArtifactRoot = await mkdtemp(join(tmpdir(), "gamebuddy-chat-only-admission-"));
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

/**
 * The one shared semantic Chat-selection capability the composed surface mounts
 * `chat.select` from. The production profile declares that route, so an
 * admission without this capability fails closed at composition; the fixture
 * never calls it, so every operation refuses rather than fabricating a switch.
 */
const chatSelectionStub = Object.freeze({
  async requestChatSelection(): Promise<never> {
    throw new Error("chat_selection_unused");
  },
  async startMountedChatRuntime(): Promise<never> {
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

/**
 * The one management-domain service the fixture's mocked builders return. The
 * entry point constructs the management domains over the mounted Chat lane, so
 * a hermetic fixture must supply them; the test asserts nothing about them, so
 * every operation refuses rather than fabricating a management result.
 */
const fakeDomainService = Object.freeze({
  listChats: async () => {
    throw new Error("unused_list");
  },
  renameChatTitle: async () => {
    throw new Error("unused_rename");
  },
  transitionLifecycle: async () => {
    throw new Error("unused_lifecycle");
  },
  commitOpeningVariant: async () => {
    throw new Error("unused_opening");
  },
  readDraft: async () => {
    throw new Error("unused_draft_read");
  },
  saveDraft: async () => {
    throw new Error("unused_draft_save");
  },
  discardDraft: async () => {
    throw new Error("unused_draft_discard");
  },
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
  mutate: async () => {
    throw new Error("unused_mutate");
  },
  setBinding: async () => {
    throw new Error("unused_bind");
  },
  create: async () => {
    throw new Error("unused_create");
  },
  test: async () => {
    throw new Error("unused_test");
  },
  activate: async () => {
    throw new Error("unused_activate");
  },
  selectModel: async () => {
    throw new Error("unused_model");
  },
  remove: async () => {
    throw new Error("unused_remove");
  },
  close: async () => undefined,
});

async function main(): Promise<void> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  await mock.module(pathToFileURL(join(moduleDirectory, "..", "tavern", "reference-pipeline-state.js")).href, {
    namedExports: {
      createReferencePipelineStateFacade: async (
        _manifest: unknown,
        _lease: unknown,
        profile: { readonly profileId?: string } | undefined,
        stream: unknown,
        voiceSurface: unknown,
      ) => {
        if (scenario === "facade-failure") throw constructionFailure;
        counts.facadeCreated += 1;
        tavernProfileIdObservedByFacade = profile?.profileId ?? null;
        facadeSawSharedStream = stream === eventStream;
        // The optional voice reader is handed through to the facade; when it
        // is present the fake facade projects the additive snapshot field.
        voiceSurfaceObservedByFacade = typeof voiceSurface === "function" && voiceSurface()?.state === "ready";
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
          submitAfterResponseCommit: async () => {
            throw new Error("unused_submit");
          },
          readSubmissionStatus: async () => {
            throw new Error("unused_status");
          },
          cancel: async () => {
            throw new Error("unused_cancel");
          },
          close: async () => {
            counts.serviceClosed += 1;
          },
        });
      },
    },
  });
  const chatSnapshot = async () =>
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
    });
  const worldInfoState = async () =>
    Object.freeze({ state: "none" as const, revision: `${"E".repeat(42)}A`, items: Object.freeze([]) });
  // The memory service's own read publishes the content-fingerprint revision the snapshot's `memory` member carries.
  const memoryState = async () =>
    Object.freeze({
      revision: `${`F`.repeat(42)}A`,
      projectionRevision: `${`F`.repeat(42)}A`,
      entries: Object.freeze([]),
    });
  const connectionState = async () =>
    Object.freeze({ active: null, connections: Object.freeze([]), revision: `${"G".repeat(42)}A` });

  // Each domain gets the shape its own `read` projects: the composed root reads the world-info library as well as the
  // Chat snapshot, and one stub cannot answer both. The mocked export set is NOT hand-maintained: every name the real
  // module publishes is republished and only the one factory is replaced, so a module that grows an export cannot make
  // the shell that imports it die on a SyntaxError that says nothing about this fixture.
  for (const [relativePath, builder, reader] of [
    [join("tavern", "chat-management", "chat-management-service.js"), "createChatManagementService", chatSnapshot],
    [join("tavern", "memory-management", "memory-management.js"), "createMemoryManagementService", memoryState],
    [
      join("tavern", "world-info-binding", "world-info-binding-management-service.js"),
      "createWorldInfoBindingManagementService",
      worldInfoState,
    ],
    [join("tavern", "connection-service.js"), "createTavernConnectionService", connectionState],
  ] as const) {
    const moduleUrl = pathToFileURL(join(moduleDirectory, "..", relativePath)).href;
    const real = await import(moduleUrl);
    await mock.module(moduleUrl, {
      namedExports: { ...real, [builder]: () => Object.freeze({ ...fakeDomainService, read: reader }) },
    });
  }
  await mock.module(
    pathToFileURL(join(moduleDirectory, "..", "tavern", "world-info-management", "world-info-management.js")).href,
    { namedExports: { createWorldInfoManagementRepository: () => Object.freeze({}) } },
  );

  // The branch seam validates the mounted lease it is handed, and this fixture supplies a STRUCTURAL lane rather
  // than a minted one - the same reason the domain factories above are replaced. Its export set is republished
  // whole, so a module that grows one cannot break this fixture.
  const forkModuleUrl = pathToFileURL(join(moduleDirectory, "..", "tavern", "chat-fork-service.js")).href;
  const realChatForkService = await import(forkModuleUrl);
  await mock.module(forkModuleUrl, {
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

  const { startChatOnlyPresentationAdmission } = await import(
    pathToFileURL(join(moduleDirectory, "..", "composition", "desktop-presentation-admission-owner.js")).href
  );
  const fixture = await artifactFixture(scenario !== "unverified-artifact");
  eventStream = createChatEventStream();
  const observations: Record<string, unknown> = {
    scenario,
    shellRefusal: null as string | null,
  };
  let admission: Awaited<ReturnType<typeof startChatOnlyPresentationAdmission>> | undefined;
  try {
    try {
      admission = await startChatOnlyPresentationAdmission({
        manifest: Object.freeze({
          runtimeRoot: "E:/fixture/runtime-root",
          principal: Object.freeze({
            playerId: "player_fixture",
            companionId: "companion_fixture",
            continuityId: "continuity_fixture",
          }),
        }) as never,
        hostArtifactRoot: fixture.hostArtifactRoot,
        bootstrapToken,
        eventStream,
        lease: Object.freeze({}) as never,
        chatSelection: chatSelectionStub,
        chatCatalog: chatCatalogStub,
        inspector: inspector(),
        // Voice surface reader: exercises the additive v1 `voice` projection
        // through the real facade + real bootstrap route.
        voiceSurface: () => Object.freeze({ state: "ready" }),
      });
      observations.outcome = "resolved";
    } catch (error) {
      observations.outcome = "rejected";
      observations.propagatedOriginalFailure = error === constructionFailure;
      observations.errorMessage = error instanceof Error ? error.message : String(error);
    }
    if (admission !== undefined) {
      const origin = new URL(admission.launchUrl).origin;
      observations.launchUrlMatchesToken =
        admission.launchUrl === `${origin}/#profile=composed-reference-game&boot=${bootstrapToken}`;
      const shell = await fetch(`${origin}/`);
      observations.shellStatus = shell.status;
      // A non-200 here is the whole failure, and the body is what names the reason: the static surface has several
      // refusals and they were indistinguishable from the status alone.
      const shellBody = await shell.text();
      if (shell.status !== 200) observations.shellRefusal = shellBody.slice(0, 400);
      observations.shellServesArtifact = shellBody.includes("app-abcdef12.js");
      // The one app bootstraps through the composed broker; the nested Chat
      // projection still carries the reference Chat Core profile identity.
      const bootstrap = await fetch(`${origin}/api/composed-reference-game/v1/bootstrap`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ apiVersion: 1, bootstrapToken }),
      });
      observations.bootstrapStatus = bootstrap.status;
      observations.bootstrapCause = bootstrap.headers.get("x-gamebuddy-bootstrap-cause");
      if (bootstrap.status === 200) {
        const root = (await bootstrap.json()) as {
          chat: { build: { profileId: string }; voice?: { state: string } | null };
        };
        observations.profileId = root.chat.build.profileId;
        // The additive voice surface must project into the frozen Chat snapshot
        // through the real facade + the composed bootstrap route.
        observations.voiceStateObserved = root.chat.voice?.state ?? null;
      }
      await Promise.all([admission.close(), admission.close()]);
      observations.listenerClosedAfterClose = await fetch(`${origin}/`).then(
        () => false,
        () => true,
      );
      observations.serviceClosedAfterClose = counts.serviceClosed;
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
      tavernProfileIdObservedByFacade,
      tavernProfileIdObservedByService,
      facadeSawSharedStream,
      serviceSawSharedStream,
      voiceSurfaceObservedByFacade,
      ...observations,
    })}\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? String(error.stack ?? error) : String(error));
  process.exit(1);
});
