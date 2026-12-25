/**
 * D8 End-to-End Test: Real Desktop UI (dialogue-web) <-> Real Compiled Host HTTP Server <-> Real SQLite & Disk Store.
 *
 * Unlike route-stubbed UI specs, every `/api/tavern/v1/*` request here is forwarded directly over HTTP to a real
 * compiled Host `startTavernManagementDialogueWebServer` process backed by real SQLite `context.db` and
 * `SharedPremisesStore` on disk, verifying UI read-backs AND database/file diffs for:
 *   1. list (pre-seeded SQLite companion memory + Historian shared premise)
 *   2. create & edit memory -> SQLite `memories` rows before vs after
 *   3. archive cancel (撤回 before commit) -> archive confirm -> Archived filter chip -> SQLite status diff
 *   4. shared_premises_edit (lock), shared_premises_pause (resume), shared_premises_lock (unlock) -> disk JSON diff
 *   5. profile.backup.export -> real HTTP 200 JSON export & UI saved notice
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "./frontend-coverage";
import { root as composedRootFixture } from "./composed-reference-game-fixtures";
import { openSettingsRegion, openSettingsTab, SETTINGS_TAB } from "./settings-tabs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const HOST_DIST_TEST = join(REPO_ROOT, "host", "dist-test");
const TOKEN = "E".repeat(43);
const SAVE_ID = "save_real_host_e2e";

type SpawnedHost = Readonly<{
  origin: string;
  runtimeCwd: string;
  dbPath: string;
  premisesPath: string;
  stop: () => Promise<void>;
}>;

async function startRealHostProcess(runtimeRoot: string): Promise<SpawnedHost> {
  const manifestPath = join(runtimeRoot, "manifest.json");
  const principal = {
    playerId: "player_d8_e2e",
    companionId: "companion_d8_e2e",
    continuityId: "continuity_d8_e2e",
  };
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal,
      bootstrapOperationId: "bootstrap_d8",
      authorityGeneration: 1,
    }),
    "utf8",
  );

  const script = `
    import { pathToFileURL } from "node:url";
    import { DatabaseSync } from "node:sqlite";
    const [distDir, manifestPath, token, saveId] = process.argv.slice(2);
    const u = (rel) => pathToFileURL(distDir + "/" + rel).href;
    const { bindWindowsStaleLockReclaimer } = await import(u("path-lock.js"));
    const { createBuildWindowsStaleLockReclaimer } = await import(u("windows-stale-lock-reclaimer/index.js"));
    await bindWindowsStaleLockReclaimer(await createBuildWindowsStaleLockReclaimer());
    const { loadHostDeploymentManifest } = await import(u("deployment-manifest.js"));
    const { createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest } = await import(
      u("continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js")
    );
    const { createMemoryManagementService } = await import(u("tavern/memory-management/memory-management.js"));
    const { composeTavernProfile } = await import(u("tavern/browser-contract/index.js"));
    const { resolveRuntimePaths } = await import(u("runtime.js"));
    const { SharedPremisesStore, sharedPremisesStorePath } = await import(u("shared-premises-store.js"));
    const { PlayerPreferenceStore, playerPreferencePath } = await import(u("settings/player-preference-store.js"));
    const { exportProfileBackup } = await import(u("profile-backup/profile-backup-export.js"));
    const { startTavernManagementDialogueWebServer } = await import(u("tavern-management-dialogue-web.js"));

    const manifest = await loadHostDeploymentManifest(manifestPath);
    const authority = await createFreshSemanticChatRuntimeProductionAuthorityFromDeploymentManifest(manifest);
    const lease = await authority.startMountedChatRuntime();
    const actualRuntimeCwd = resolveRuntimePaths(manifest.principal, manifest.runtimeRoot, lease.chatSurfaceSessionId).runtimeCwd;
    const dbPath = actualRuntimeCwd + "/data/cortexkit/magic-context/context.db";

    // Touch memory service once so SQLite schema is created, then seed one companion memory cleanly.
    const profile = composeTavernProfile({
      profileId: "gamebuddy.tavern-management.chat-list-title",
      releaseTier: "tavern_management",
      routeIds: [
        "bootstrap", "state.read", "draft.read", "draft.save", "draft.discard",
        "chat.list", "chat.rename", "memory.read", "memory.mutate",
        "world-info.read", "world-info.bind",
        "settings.voice.read", "settings.voice.consent",
        "profile.backup.export",
        "profile.backup.import",
      ],
      operationIds: [
        "draft.save", "draft.discard", "chat.rename", "memory.mutate",
        "world-info.bind", "settings.voice.read", "settings.voice.consent",
      ],
      navigationItemIds: ["chat", "memory"],
    });
    const service = createMemoryManagementService({ manifest, lease, profile });
    const initialRead = await service.read();
    await service.mutate({
      apiVersion: 1,
      operation: "create",
      expectedProjectionRevision: initialRead.projectionRevision,
      content: "下雨天只喝热姜茶，不端凉水。",
    });
    const db = new DatabaseSync(dbPath);
    db.prepare("UPDATE memories SET source_type = 'dreamer'").run();
    db.close();

    const premisesPath = sharedPremisesStorePath(actualRuntimeCwd);
    const store = new SharedPremisesStore(premisesPath);
    await store.applyHistorianUpdate(saveId, {
      premisesText: "农舍门口木椅留给傍晚歇脚。",
      canonicalEvidenceIds: ["world_fact:wf_seed"],
      latestEvidenceAtMs: 1,
      writtenAtTotalDays: 2,
    });

    const handle = "A".repeat(43);
    const facade = {
      read: async () => ({
        selection: { chatHandle: handle, generation: 1, stateRevision: handle },
        companionDisplayName: "琥珀",
        companionHandle: "D".repeat(42) + "A",
        title: "Real Host Memory E2E",
        transcript: [],
        draft: { revision: 0, text: null },
        turn: null,
        worldInfo: null,
        operations: [
          { operationId: "draft.save", labelKey: "tavern.operation.draft.save", availability: "available", routeId: "draft.save" },
          { operationId: "draft.discard", labelKey: "tavern.operation.draft.discard", availability: "available", routeId: "draft.discard" },
          { operationId: "chat.rename", labelKey: "tavern.operation.rename", availability: "available", routeId: "chat.rename" },
          { operationId: "memory.mutate", labelKey: "tavern.operation.memory.mutate", availability: "available", routeId: "memory.mutate" },
        ],
        eventStream: null,
      }),
      readDraft: async () => ({ apiVersion: 1, revision: 0, text: null }),
    };
    const noopService = {
      listChats: async () => ({ apiVersion: 1, chats: [{ handle, title: "Real Host Memory E2E", status: "active", managementRevision: 1, isSelected: true, updatedAtMs: 1 }] }),
      renameChatTitle: async () => ({ apiVersion: 1, title: "Real Host Memory E2E", managementRevision: 2 }),
      commitOpeningVariant: async () => { throw new Error("unused"); },
      transitionLifecycle: async () => { throw new Error("unused"); },
      readDraft: async () => ({ apiVersion: 1, revision: 0, text: null }),
      saveDraft: async () => ({ apiVersion: 1, revision: 1, text: "draft" }),
      discardDraft: async () => ({ apiVersion: 1, revision: 1, text: null }),
      close: async () => undefined,
    };
    const noopWorldInfo = {
      read: async () => ({ state: "none", revision: handle, items: [] }),
      bind: async () => ({ state: "none", revision: handle, items: [] }),
      close: async () => undefined,
    };
    const prefStore = new PlayerPreferenceStore(playerPreferencePath(actualRuntimeCwd));
    const server = await startTavernManagementDialogueWebServer({
      managementStateFacade: facade,
      managementService: noopService,
      memoryService: service,
      worldInfoService: noopWorldInfo,
      playerPreferenceStore: prefStore,
      profileBackupService: { export: () => exportProfileBackup({ deployment: manifest }) },
      profile,
      bootstrapToken: token,
    });
    process.stdout.write("HOST_READY " + JSON.stringify({ origin: server.origin, runtimeCwd: actualRuntimeCwd, dbPath, premisesPath }) + "\\n");
    process.stdin.resume();
    const shutdown = async () => {
      await server.close();
      await service.close();
      await lease.close();
      await authority.close();
      process.exit(0);
    };
    process.on("SIGTERM", () => { void shutdown(); });
    process.on("SIGINT", () => { void shutdown(); });
    process.stdin.on("end", () => { void shutdown(); });
  `;

  const hostScriptPath = join(runtimeRoot, "host-server.mjs");
  writeFileSync(hostScriptPath, script, "utf8");
  const child = spawn(process.execPath, [hostScriptPath, HOST_DIST_TEST, manifestPath, TOKEN, SAVE_ID], {
    cwd: REPO_ROOT,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const readyInfo = await new Promise<{ origin: string; runtimeCwd: string; dbPath: string; premisesPath: string }>(
    (resolveReady, rejectReady) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      const timer = setTimeout(() => {
        rejectReady(new Error(`host_child_timeout stdout=${stdoutBuf} stderr=${stderrBuf}`));
      }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        const line = stdoutBuf.split(/\r?\n/u).find((entry) => entry.startsWith("HOST_READY "));
        if (line) {
          clearTimeout(timer);
          resolveReady(JSON.parse(line.slice("HOST_READY ".length)));
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`host_child_exited:${String(code)} stdout=${stdoutBuf} stderr=${stderrBuf}`));
      });
    },
  );

  return {
    ...readyInfo,
    stop: async () => {
      child.stdin.end();
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          resolveExit();
        }, 3_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    },
  };
}

function readSqliteMemories(dbPath: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db
      .prepare("SELECT id, category, status, content, source_type FROM memories ORDER BY id ASC")
      .all() as Array<{ id: number; category: string; status: string; content: string; source_type: string | null }>;
  } finally {
    db.close();
  }
}

test("D8 real host HTTP server E2E: list, create, edit, archive/cancel, shared premises lock/pause, and backup export persist to SQLite and disk", async ({
  page,
}) => {
  const runtimeRoot = mkdtempSync(join(tmpdir(), "gb-d8-real-host-"));
  const host = await startRealHostProcess(runtimeRoot);
  let hostCookie = "";
  let backupPayloadText = "";
  let backupStatus = 0;

  try {
    await page.route("**/api/composed-reference-game/v1/bootstrap", async (route) => {
      const bootRes = await fetch(`${host.origin}/api/tavern/v1/bootstrap`, {
        method: "POST",
        headers: { Origin: host.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ apiVersion: 1, bootstrapToken: TOKEN }),
      });
      const setCookie = bootRes.headers.get("set-cookie");
      if (setCookie) hostCookie = setCookie.split(";", 1)[0] ?? "";
      const bootJson = (await bootRes.json()) as {
        csrfToken: string;
        browserSession: { expiresAtMs: number };
        operations?: unknown[];
      };
      const composedRoot = {
        ...composedRootFixture,
        platform: {
          ...composedRootFixture.platform,
          csrfToken: bootJson.csrfToken,
          browserSession: bootJson.browserSession,
        },
        chat: {
          ...composedRootFixture.chat,
          csrfToken: bootJson.csrfToken,
          browserSession: bootJson.browserSession,
          memory: { readAvailable: true, mutationAvailable: true, projectionRevision: null },
        },
        game: {
          ...composedRootFixture.game,
          csrfToken: bootJson.csrfToken,
          browserSession: bootJson.browserSession,
        },
      };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(composedRoot) });
    });

    await page.route("**/api/tavern/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const reqHeaders: Record<string, string> = {
        Origin: host.origin,
        Cookie: hostCookie,
        "Sec-Fetch-Site": "same-origin",
      };
      const contentType = request.headers()["content-type"];
      if (contentType) reqHeaders["Content-Type"] = contentType;
      const csrf = request.headers()["x-csrf-token"];
      if (csrf) reqHeaders["X-CSRF-Token"] = csrf;
      const upstream = await fetch(`${host.origin}${url.pathname}${url.search}`, {
        method: request.method(),
        headers: reqHeaders,
        body: request.method() === "GET" || request.method() === "HEAD" ? undefined : request.postData() ?? undefined,
      });
      const bodyText = await upstream.text();
      if (url.pathname === "/api/tavern/v1/profile/backup/export") {
        backupStatus = upstream.status;
        backupPayloadText = bodyText;
      }
      await route.fulfill({
        status: upstream.status,
        contentType: upstream.headers.get("content-type") ?? "application/json",
        body: bodyText,
      });
    });

    await page.goto(`/#profile=composed-reference-game&boot=${TOKEN}`);
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    const surface = page.getByTestId("memory-surface");
    await expect(surface).toBeVisible();

    // 1. LIST: pre-seeded SQLite memory + Historian shared premise render from real Host read.
    await expect(surface).toContainText("下雨天只喝热姜茶，不端凉水。");
    const premiseRow = surface.locator(`[data-memory-shared-premise="${SAVE_ID}"]`);
    await expect(premiseRow).toBeVisible();
    await expect(premiseRow.locator("[data-shared-premises-origin]")).toHaveText("Historian");
    const beforeMemories = readSqliteMemories(host.dbPath);
    expect(beforeMemories.length).toBe(1);

    // 2. CREATE: add new memory via real UI -> verify SQLite row count increases and content matches.
    await surface.locator("[data-memory-authoring-toggle]").click();
    const createdText = "玩家在矿洞口木箱留了两块救急面包。";
    await surface.getByRole("textbox", { name: "Memory content", exact: true }).fill(createdText);
    await surface.getByRole("button", { name: "Create", exact: true }).click();
    await expect(surface).toContainText(createdText);
    const afterCreateMemories = readSqliteMemories(host.dbPath);
    expect(afterCreateMemories.length).toBe(2);
    expect(afterCreateMemories.some((row) => row.content === createdText && row.status === "active")).toBe(true);

    // 3. EDIT: update newly created memory -> verify SQLite row content mutated in place or active replacement.
    const createdCardByText = surface.locator(".memory-item-card", { hasText: createdText });
    const createdHandle = await createdCardByText.getAttribute("data-memory-handle");
    expect(createdHandle).toBeTruthy();
    const createdCard = surface.locator(`.memory-item-card[data-memory-handle="${createdHandle}"]`);
    await createdCard.getByRole("button", { name: "Edit memory", exact: true }).click();
    const editedMemoryText = "矿洞口木箱留了十块急救面包和热茶。";
    await createdCard.locator("textarea").fill(editedMemoryText);
    await createdCard.getByRole("button", { name: "Save", exact: true }).click();
    await expect(surface).toContainText(editedMemoryText);
    const afterEditMemories = readSqliteMemories(host.dbPath);
    expect(afterEditMemories.some((row) => row.content === editedMemoryText && row.status === "active")).toBe(true);

    // 4. ARCHIVE CANCEL ("撤回" before committing) + ARCHIVE CONFIRM -> Archived filter -> SQLite status diff.
    const editedCard = surface.locator(".memory-item-card", { hasText: editedMemoryText });
    await editedCard.getByRole("button", { name: "Archive memory", exact: true }).click();
    await editedCard.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(readSqliteMemories(host.dbPath).some((row) => row.content === editedMemoryText && row.status === "active")).toBe(
      true,
    );

    await editedCard.getByRole("button", { name: "Archive memory", exact: true }).click();
    await editedCard.getByRole("button", { name: "Confirm archive", exact: true }).click();
    await expect(surface.locator('[data-memory-filter="archived"]')).toBeVisible();
    await surface.locator('[data-memory-filter="archived"]').click();
    await expect(surface).toContainText(editedMemoryText);
    const afterArchiveMemories = readSqliteMemories(host.dbPath);
    expect(afterArchiveMemories.some((row) => row.content === editedMemoryText && row.status === "archived")).toBe(true);

    // 4b. RESTORE archived row back to active -> archive again -> DELETE PERMANENTLY (SQLite row + embedding gone).
    const archivedCard = surface.locator(".memory-item-card", { hasText: editedMemoryText });
    await archivedCard.locator("[data-memory-restore]").click();
    await expect(surface.locator('[data-memory-filter="archived"]')).toHaveCount(0);
    expect(readSqliteMemories(host.dbPath).some((row) => row.content === editedMemoryText && row.status === "active")).toBe(
      true,
    );

    const dbForEmb = new DatabaseSync(host.dbPath);
    const targetRow = dbForEmb.prepare("SELECT id FROM memories WHERE content = ?").get(editedMemoryText) as {
      id: number;
    };
    dbForEmb
      .prepare("INSERT INTO memory_embeddings (memory_id, embedding, model_id) VALUES (?, ?, 'bge-small-zh')")
      .run(targetRow.id, new Uint8Array(8));
    dbForEmb.close();

    const restoredCard = surface.locator(".memory-item-card", { hasText: editedMemoryText });
    await restoredCard.locator("[data-memory-delete]").click();
    await restoredCard.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(readSqliteMemories(host.dbPath).some((row) => row.content === editedMemoryText)).toBe(true);

    await restoredCard.locator("[data-memory-delete]").click();
    await restoredCard.locator("[data-memory-delete-confirm-yes]").click();
    await expect(surface).not.toContainText(editedMemoryText);
    expect(readSqliteMemories(host.dbPath).some((row) => row.content === editedMemoryText)).toBe(false);
    const verifyEmbDb = new DatabaseSync(host.dbPath, { readOnly: true });
    expect(
      verifyEmbDb.prepare("SELECT COUNT(*) AS count FROM memory_embeddings WHERE memory_id = ?").get(targetRow.id),
    ).toEqual({ count: 0 });
    verifyEmbDb.close();

    // 5. SHARED PREMISES: edit+lock -> resume auto-update -> unlock -> verify JSON file on disk changed.
    const updatedPremise = "木椅留给傍晚歇脚；矿石和煤炭绝不乱卖。";
    await premiseRow.getByRole("textbox", { name: `Shared promise: ${SAVE_ID}` }).fill(updatedPremise);
    await premiseRow.getByRole("button", { name: "Save promise & lock", exact: true }).click();
    await expect(premiseRow.locator("[data-shared-premises-locked]")).toHaveText("Locked");
    await expect(premiseRow.locator("[data-shared-premises-paused]")).toHaveText("Auto-update paused");

    let diskStore = JSON.parse(readFileSync(host.premisesPath, "utf8")) as {
      entries: Record<string, { premisesText: string; origin: string; playerLocked: boolean; autoUpdatePaused: boolean }>;
    };
    expect(diskStore.entries[SAVE_ID]?.premisesText).toBe(updatedPremise);
    expect(diskStore.entries[SAVE_ID]?.origin).toBe("player");
    expect(diskStore.entries[SAVE_ID]?.playerLocked).toBe(true);
    expect(diskStore.entries[SAVE_ID]?.autoUpdatePaused).toBe(true);

    await premiseRow.getByRole("button", { name: "Resume auto-update", exact: true }).click();
    await expect(premiseRow.locator("[data-shared-premises-paused]")).toHaveText("Auto-update on");
    await premiseRow.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(premiseRow.locator("[data-shared-premises-locked]")).toHaveText("Unlocked");

    diskStore = JSON.parse(readFileSync(host.premisesPath, "utf8"));
    expect(diskStore.entries[SAVE_ID]?.playerLocked).toBe(false);
    expect(diskStore.entries[SAVE_ID]?.autoUpdatePaused).toBe(false);

    // 6. BACKUP EXPORT: click Settings -> Advanced -> Save backup file against real Host endpoint.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await openSettingsTab(page, SETTINGS_TAB.advanced);
    await openSettingsRegion(page, "[data-profile-backup-section]");
    await page.locator("[data-profile-backup-export]").click();
    await expect.poll(() => backupStatus).toBe(200);
    await expect(page.locator("[data-profile-backup-notice]")).toBeVisible();
    const outerBackup = JSON.parse(backupPayloadText) as { status: string; fileName: string; document: string };
    expect(outerBackup.status).toBe("saved");
    const archive = JSON.parse(outerBackup.document) as {
      authorities: Array<{ id: string; entries: Array<{ path: string; bytes: number; content: string }> }>;
    };
    const backedFiles = archive.authorities.flatMap((authority) => authority.entries);
    const premisesFile = backedFiles.find((file) => file.path.endsWith("shared-premises-by-save.json"));
    expect(premisesFile).toBeTruthy();
    expect(Buffer.from(premisesFile!.content, "base64").toString("utf8")).toContain(updatedPremise);
    const dbBackupFile = backedFiles.find((file) => file.path.endsWith("context.db"));
    expect(dbBackupFile).toBeTruthy();
    expect(dbBackupFile!.bytes).toBeGreaterThan(0);
  } finally {
    await host.stop();
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
});
