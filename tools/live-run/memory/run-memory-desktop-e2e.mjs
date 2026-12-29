#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DIALOGUE_WEB_DIR = join(REPO_ROOT, "dialogue-web");
const DIALOGUE_WEB_DIST = join(DIALOGUE_WEB_DIR, "dist");
const requireFromDialogueWeb = createRequire(join(DIALOGUE_WEB_DIR, "package.json"));

function ensureDialogueWebDist() {
  if (existsSync(join(DIALOGUE_WEB_DIST, "tavern-browser-artifact-manifest.json"))) return;
  const viteEntry = join(DIALOGUE_WEB_DIR, "node_modules", "vite", "bin", "vite.js");
  const built = spawnSync(process.execPath, [viteEntry, "build"], {
    cwd: DIALOGUE_WEB_DIR,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (built.status !== 0 || !existsSync(join(DIALOGUE_WEB_DIST, "tavern-browser-artifact-manifest.json"))) {
    throw new Error(`dialogue_web_build_failed:${String(built.status)}:${String(built.stderr || built.stdout).trim()}`);
  }
}

async function loadModules() {
  const hostModule = (relPath) => import(`../../../host/dist-test/${relPath}`);
  const [
    { bindWindowsStaleLockReclaimer },
    { createBuildWindowsStaleLockReclaimer },
    { createSharedSemanticProductionAuthorityFromDeploymentManifest },
    { createChatSemanticFacadeFromSharedAuthority },
    { startTavernManagementPresentationAdmission },
    { createChatEventStream },
    { SharedPremisesStore, sharedPremisesStorePath },
    { resolveRuntimePaths },
    { loadHostDeploymentManifest },
    { BUILD_ARTIFACT_REPARSE_INSPECTION },
    playwright,
  ] = await Promise.all([
    hostModule("path-lock.js"),
    hostModule("windows-stale-lock-reclaimer/index.js"),
    hostModule("continuity-semantic-production-coordinator/continuity-semantic-production-coordinator.js"),
    hostModule("continuity-semantic-deployment-composition/continuity-semantic-chat-facade.internal.js"),
    hostModule("composition/desktop-presentation-admission-owner.js"),
    hostModule("tavern/chat-event-stream.js"),
    hostModule("shared-premises-store.js"),
    hostModule("runtime.js"),
    hostModule("deployment-manifest.js"),
    hostModule("windows-reparse-inspector/index.js"),
    Promise.resolve(requireFromDialogueWeb("@playwright/test")),
  ]);
  return {
    bindWindowsStaleLockReclaimer,
    createBuildWindowsStaleLockReclaimer,
    createSharedSemanticProductionAuthorityFromDeploymentManifest,
    createChatSemanticFacadeFromSharedAuthority,
    startTavernManagementPresentationAdmission,
    createChatEventStream,
    SharedPremisesStore,
    sharedPremisesStorePath,
    resolveRuntimePaths,
    loadHostDeploymentManifest,
    BUILD_ARTIFACT_REPARSE_INSPECTION,
    chromium: playwright.chromium,
  };
}

export async function runMemoryDesktopRealE2E() {
  const mods = await loadModules();
  await mods.bindWindowsStaleLockReclaimer(await mods.createBuildWindowsStaleLockReclaimer());

  const workRoot = await mkdtemp(join(tmpdir(), "gamebuddy-d8-real-e2e-"));
  const runtimeRoot = join(workRoot, "runtime");
  const hostArtifactRoot = join(workRoot, "host-artifact");
  const browserArtifactDir = join(hostArtifactRoot, "browser", "tavern", "v1");
  const manifestPath = join(workRoot, "deployment-manifest.json");
  await mkdir(runtimeRoot, { recursive: true });
  await mkdir(browserArtifactDir, { recursive: true });
  ensureDialogueWebDist();
  await cp(DIALOGUE_WEB_DIST, browserArtifactDir, { recursive: true });

  const principal = Object.freeze({
    playerId: "d8_player",
    companionId: "d8_companion",
    continuityId: "d8_continuity",
  });
  await writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 2,
      topology: "independent_chat_and_game_surfaces",
      runtimeRoot,
      principal,
      bootstrapOperationId: `d8_e2e_${randomBytes(8).toString("hex")}`,
      authorityGeneration: 1,
    }),
    "utf8",
  );
  const manifest = await mods.loadHostDeploymentManifest(manifestPath);

  let shared;
  let chatFacade;
  let mountedLease;
  let admission;
  let browser;
  try {
    shared = await mods.createSharedSemanticProductionAuthorityFromDeploymentManifest(manifest);
    chatFacade = await mods.createChatSemanticFacadeFromSharedAuthority(shared.chat);
    mountedLease = await chatFacade.startMountedChatRuntime();

    const runtimePaths = mods.resolveRuntimePaths(
      manifest.principal,
      manifest.runtimeRoot,
      mountedLease.chatSurfaceSessionId,
    );
    const storePath = mods.sharedPremisesStorePath(runtimePaths.runtimeCwd);
    const seededStore = new mods.SharedPremisesStore(storePath);
    await seededStore.applyHistorianUpdate("save_e2e", {
      premisesText: "靠窗那张木椅傍晚留给两个人歇脚。",
      canonicalEvidenceIds: ["world_fact:wf_e2e_seed"],
      latestEvidenceAtMs: Date.now(),
      writtenAtTotalDays: 3,
    });

    admission = await mods.startTavernManagementPresentationAdmission({
      manifest,
      hostArtifactRoot,
      inspector: await mods.BUILD_ARTIFACT_REPARSE_INSPECTION.create(),
      bootstrapToken: randomBytes(32).toString("base64url"),
      eventStream: mods.createChatEventStream(),
      lease: mountedLease,
      chatSelection: shared.chat,
      chatCatalog: shared.catalog,
    });

    browser = await mods.chromium.launch({ headless: true });
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(admission.launchUrl, { waitUntil: "domcontentloaded" });

    // 1. Open Memory tab and verify seeded shared premises from real Host.
    const memoryTab = page.getByRole("button", { name: /^(Memory|记忆)$/u });
    await memoryTab.click();
    const premiseTextbox = () =>
      page
        .locator('[data-memory-shared-premise="save_e2e"]')
        .getByRole("textbox", { name: /^(Shared promise text|共同约定正文)$/u });
    const premiseInput = premiseTextbox();
    await premiseInput.waitFor({ state: "visible", timeout: 15_000 });
    const initialPremise = await premiseInput.inputValue();
    if (initialPremise !== "靠窗那张木椅傍晚留给两个人歇脚。") {
      throw new Error(`unexpected_initial_premise:${initialPremise}`);
    }

    // 2. Create a durable memory via the real Host API & UI form.
    await page.locator("[data-memory-authoring-toggle]").click();
    const createField = page.locator(".memory-authoring textarea.form-textarea");
    await createField.fill("雨天先泡姜茶再下矿");
    await page.locator(".memory-authoring button.small-button.primary").click();
    const createdCard = page.locator("[data-memory-handle]", { hasText: "雨天先泡姜茶再下矿" }).first();
    await createdCard.waitFor({ state: "visible", timeout: 10_000 });
    const createdHandle = await createdCard.getAttribute("data-memory-handle");
    if (!createdHandle) throw new Error("created_memory_handle_missing");

    // 3. Edit that created memory in place.
    const targetCard = page.locator(`[data-memory-handle="${createdHandle}"]`);
    await targetCard.locator("[data-draft-revealer]").click();
    await targetCard.locator("textarea.form-textarea").fill("雨天先泡黑糖姜茶再下矿");
    await targetCard.getByRole("button", { name: /^(Save|保存)$/u }).click();
    await page.locator(`[data-memory-handle="${createdHandle}"]`, { hasText: "雨天先泡黑糖姜茶再下矿" }).waitFor({
      state: "visible",
      timeout: 10_000,
    });

    // 4. Edit & Lock shared premises (which also pauses auto-update), then toggle Resume and Pause.
    await premiseInput.fill("木椅留给傍晚歇脚，矿镐别堆上面。");
    await page.getByRole("button", { name: /^(Save promise & lock|保存约定并锁定)$/u }).click();
    await page.getByRole("button", { name: /^(Unlock|解锁)$/u }).waitFor({ state: "visible", timeout: 10_000 });
    await page.getByRole("button", { name: /^(Resume auto-update|恢复自动改写)$/u }).waitFor({
      state: "visible",
      timeout: 10_000,
    });
    await page.getByRole("button", { name: /^(Resume auto-update|恢复自动改写)$/u }).click();
    await page.getByRole("button", { name: /^(Pause auto-update|暂停自动改写)$/u }).waitFor({
      state: "visible",
      timeout: 10_000,
    });
    await page.getByRole("button", { name: /^(Pause auto-update|暂停自动改写)$/u }).click();
    await page.getByRole("button", { name: /^(Resume auto-update|恢复自动改写)$/u }).waitFor({
      state: "visible",
      timeout: 10_000,
    });

    // 5. Reload browser cleanly (without re-seeding) and prove real Host persistence.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^(Memory|记忆)$/u }).click();
    const persistedCard = page.locator("[data-memory-handle]", { hasText: "雨天先泡黑糖姜茶再下矿" }).first();
    await persistedCard.waitFor({ state: "visible", timeout: 10_000 });
    const reloadedHandle = await persistedCard.getAttribute("data-memory-handle");
    if (!reloadedHandle) throw new Error("reloaded_memory_handle_missing");
    const reloadedPremise = await premiseTextbox().inputValue();
    if (reloadedPremise !== "木椅留给傍晚歇脚，矿镐别堆上面。") {
      throw new Error(`premise_did_not_persist_across_reload:${reloadedPremise}`);
    }

    // 6. Archive (withdraw) the created memory via armed confirmation, verify it moves to Archived filter.
    const reloadedCard = page.locator(`[data-memory-handle="${reloadedHandle}"]`);
    await reloadedCard.getByRole("button", { name: /^(Archive memory|归档记忆)$/u }).click();
    await reloadedCard.getByRole("button", { name: /^(Confirm archive|确认归档)$/u }).click();
    await reloadedCard.waitFor({ state: "detached", timeout: 10_000 });
    await page.locator('[data-memory-filter="archived"]').click();
    await page.locator("[data-memory-handle]", { hasText: "雨天先泡黑糖姜茶再下矿" }).first().waitFor({
      state: "visible",
      timeout: 10_000,
    });

    // 7. Open Settings -> Advanced tab and trigger real profile backup download from the Host.
    await page.getByRole("button", { name: /^(Settings|设置)$/u }).click();
    await page.locator("#settings-tab-advanced").click();
    const backupSection = page.locator("[data-profile-backup-section]");
    await backupSection.locator("summary").click();
    const downloadPromise = page.waitForEvent("download", { timeout: 10_000 }).catch(() => null);
    await backupSection.locator("[data-profile-backup-export]").click();
    const download = await downloadPromise;
    if (download === null) {
      const noticeText = await backupSection
        .locator("[data-profile-backup-notice]")
        .textContent()
        .catch(() => null);
      throw new Error(`backup_download_not_triggered:notice=${String(noticeText)}`);
    }
    const downloadPath = join(workRoot, download.suggestedFilename() || "backup.json");
    await download.saveAs(downloadPath);
    const backupRaw = await readFile(downloadPath, "utf8");
    const backupDoc = JSON.parse(backupRaw);
    if (backupDoc?.manifest?.format !== "gamebuddy.profile-backup/v1" || !Array.isArray(backupDoc?.authorities)) {
      throw new Error("invalid_profile_backup_download");
    }

    const memoryAuthority = backupDoc.authorities.find((entry) => entry?.id === "memory");
    const memoryEntries = Array.isArray(memoryAuthority?.entries) ? memoryAuthority.entries : [];
    for (const entry of memoryEntries) {
      const rawBytes = Buffer.from(String(entry?.content ?? ""), "base64");
      const actualSha = createHash("sha256").update(rawBytes).digest("hex");
      if (rawBytes.length !== entry?.bytes || actualSha !== entry?.sha256) {
        throw new Error(`backup_entry_checksum_mismatch:${String(entry?.path)}`);
      }
    }
    const dbBackupEntry = memoryEntries.find((entry) => String(entry?.path ?? "").endsWith("/context.db"));
    if (!dbBackupEntry) throw new Error("backup_missing_memory_context_db");
    const restoredDbPath = join(workRoot, "restored-context.db");
    await writeFile(restoredDbPath, Buffer.from(dbBackupEntry.content, "base64"));
    const restoredDb = new DatabaseSync(restoredDbPath, { readOnly: true });
    let backedUpMemoryCount = 0;
    try {
      const rows = restoredDb
        .prepare("SELECT content, status FROM memories WHERE content LIKE '%雨天先泡黑糖姜茶再下矿%'")
        .all();
      backedUpMemoryCount = rows.length;
      if (rows.length === 0 || rows[0]?.status !== "archived") {
        throw new Error(`backup_memory_content_missing_or_wrong_status:${JSON.stringify(rows)}`);
      }
    } finally {
      restoredDb.close();
    }
    const premisesBackupEntry = memoryEntries.find((entry) =>
      String(entry?.path ?? "").endsWith("/shared-premises-by-save.json"),
    );
    if (!premisesBackupEntry) throw new Error("backup_missing_shared_premises");
    const backedUpPremises = JSON.parse(Buffer.from(premisesBackupEntry.content, "base64").toString("utf8"));
    const backedUpSave = backedUpPremises?.entries?.save_e2e;
    if (
      backedUpSave?.premisesText !== "木椅留给傍晚歇脚，矿镐别堆上面。" ||
      backedUpSave?.playerLocked !== true ||
      backedUpSave?.autoUpdatePaused !== true
    ) {
      throw new Error(`backup_shared_premises_roundtrip_mismatch:${JSON.stringify(backedUpSave)}`);
    }

    // 8. Verify SharedPremisesStore durable disk record matches UI mutations.
    const diskEntries = await new mods.SharedPremisesStore(storePath).list();
    const savedEntry = diskEntries.find((entry) => entry.saveId === "save_e2e");
    if (
      !savedEntry ||
      savedEntry.record.premisesText !== "木椅留给傍晚歇脚，矿镐别堆上面。" ||
      savedEntry.record.playerLocked !== true ||
      savedEntry.record.autoUpdatePaused !== true ||
      savedEntry.record.origin !== "player"
    ) {
      throw new Error(`disk_shared_premises_mismatch:${JSON.stringify(savedEntry)}`);
    }

    return Object.freeze({
      ok: true,
      createdHandle,
      sharedPremisesRevision: savedEntry.record.revision,
      backupAuthorities: backupDoc.authorities.length,
      backupFilename: download.suggestedFilename(),
      backedUpMemoryCount,
      backedUpSharedPremisesVerified: true,
    });
  } finally {
    await browser?.close().catch(() => {});
    await admission?.close().catch(() => {});
    await mountedLease?.close().catch(() => {});
    await chatFacade?.close().catch(() => {});
    await shared?.close().catch(() => {});
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runMemoryDesktopRealE2E();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
