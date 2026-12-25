/**
 * Guest-side real-page journey for the Windows Sandbox: called by ui-loop.ps1 with a portable node.exe and
 * playwright-core, against the packaged GameBuddy.Desktop.exe's own Host on a clean machine with no .NET/Node.
 *
 * export phase: open the real launch URL, create a memory in the Memory panel, lock/unlock it, export the whole-profile
 *   backup from Settings while the row is active, archive the row (so durable state differs from the archive), then import
 *   that same file (queued for the next start).
 * verify phase: open the fresh launch URL after the launcher restart, and assert the archived memory is back
 *   in its active/lockable state — the staged restore was applied by the real Host before it mounted stores.
 *
 * Evidence lands in the shared folder: ui-result-1.json / ui-result-2.json and screenshots. The launch URL
 * carries the one-time boot token in its fragment and is never printed or written to the shared folder.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const phase = process.env.GB_UI_PHASE ?? "export";
const launchUrlFile = process.env.GB_UI_LAUNCH_URL_FILE ?? "C:\\launch-url.txt";
const outDir = process.env.GB_UI_OUT ?? "C:\\gamebuddy-share";
const backupPath = process.env.GB_UI_BACKUP ?? "C:\\gamebuddy-share\\sandbox-backup.json";
const SENTINEL = "SANDBOX_RESTORE_MEMORY the spare watering can lives by the cabin door.";
const EDGE_CANDIDATES = [
  process.env.GB_EDGE_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);

const result = {
  phase,
  ok: false,
  steps: [],
  consoleErrors: [],
  pageErrors: [],
};
const note = (step, detail = {}) => result.steps.push({ step, at: new Date().toISOString(), ...detail });

function saveResult(name) {
  writeFileSync(join(outDir, name), JSON.stringify(result, null, 2), "utf8");
}

async function waitUntil(predicate, timeoutMs, message) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(message);
}

async function openShell(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page
    .locator('.tavern-app-shell[data-profile="composed-reference-game"]')
    .waitFor({ state: "visible", timeout: 120_000 });
}

async function openMemory(page) {
  const nav = page.getByRole("button", { name: /^(Memory|记忆)$/u }).first();
  await nav.waitFor({ state: "visible", timeout: 60_000 });
  await nav.click();
  const panel = page.locator("[data-memory-panel]");
  await panel.waitFor({ state: "visible", timeout: 60_000 });
  return panel;
}

function sentinelRow(panel) {
  return panel.locator("[data-memory-handle]").filter({ hasText: SENTINEL }).first();
}

async function openSettingsAdvanced(page) {
  await page
    .getByRole("button", { name: /^(Settings|设置)$/u })
    .first()
    .click();
  await page.locator('[id="settings-tab-advanced"]').waitFor({ state: "visible", timeout: 30_000 });
  await page.locator('[id="settings-tab-advanced"]').click();
  const section = page.locator("[data-profile-backup-section]");
  await section.waitFor({ state: "visible", timeout: 30_000 });
  if ((await section.getAttribute("open")) === null) await section.locator("summary").click();
  return section;
}

async function exportPhase(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "en-US",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text().slice(0, 300));
  });
  page.on("pageerror", (error) => result.pageErrors.push(String(error).slice(0, 300)));

  await openShell(page, url);
  note("shell-visible");
  const panel = await openMemory(page);
  note("memory-panel-open");

  // Create the player's own memory through the real form in the real Host.
  await panel.locator("[data-memory-authoring-toggle]").click();
  const field = panel.locator("[data-memory-authoring] textarea");
  await field.waitFor({ state: "visible", timeout: 20_000 });
  await field.fill(SENTINEL);
  await panel.locator("[data-memory-authoring] button.primary").click();
  await sentinelRow(panel).waitFor({ state: "visible", timeout: 30_000 });
  const handle = await sentinelRow(panel).getAttribute("data-memory-handle");
  result.handle = handle;
  note("memory-created", { handle });

  // Lock and unlock the row: the player's lock is a real Host mutation (permanent <-> active).
  await sentinelRow(panel).locator("[data-memory-lock]").click();
  await sentinelRow(panel).locator("[data-memory-lock-release]").waitFor({ state: "visible", timeout: 20_000 });
  result.lockSeen = true;
  note("memory-locked");
  await sentinelRow(panel).locator("[data-memory-lock-release]").click();
  await sentinelRow(panel).locator("[data-memory-lock]").waitFor({ state: "visible", timeout: 20_000 });
  note("memory-unlocked");

  // Export first, while the row is active: this archive is the state the restore must bring back.
  let section = await openSettingsAdvanced(page);
  await page.screenshot({ path: join(outDir, "ui-export-before.png"), fullPage: false }).catch(() => undefined);
  const downloadPromise = page.waitForEvent("download", { timeout: 20_000 });
  await section.locator("[data-profile-backup-export]").click();
  let download;
  try {
    download = await downloadPromise;
  } catch (error) {
    const noticeEl = page.locator("[data-profile-backup-notice]");
    const noticeVisible = await noticeEl.isVisible().catch(() => false);
    result.exportNoticeVisible = noticeVisible;
    result.exportNotice = noticeVisible ? (await noticeEl.innerText().catch(() => "")).trim() : null;
    result.exportNoticeClass = noticeVisible ? await noticeEl.getAttribute("class").catch(() => null) : null;
    await page.screenshot({ path: join(outDir, "ui-export-failed.png"), fullPage: false }).catch(() => undefined);
    throw error;
  }
  await download.saveAs(backupPath);
  const exported = readFileSync(backupPath, "utf8");
  const parsed = JSON.parse(exported);
  result.backupBytes = exported.length;
  result.backupAuthorities = Array.isArray(parsed.authorities) ? parsed.authorities.length : -1;
  result.backupEntries = Array.isArray(parsed.authorities)
    ? parsed.authorities.reduce((total, authority) => total + (authority.entries?.length ?? 0), 0)
    : -1;
  if (result.backupAuthorities !== 8)
    throw new Error(`exported archive lists ${result.backupAuthorities} authorities, expected 8`);
  note("backup-exported", { bytes: result.backupBytes, authorities: result.backupAuthorities });

  // Archive after the export: the durable state is now different from the archive, so only a real restore
  // applied at the next Host start brings the row back to active.
  const memoryPanel = await openMemory(page);
  await sentinelRow(memoryPanel)
    .getByRole("button", { name: /^(Archive memory|归档记忆)$/u })
    .click();
  await sentinelRow(memoryPanel)
    .getByRole("button", { name: /^(Confirm archive|确认归档)$/u })
    .click();
  await waitUntil(
    async () => {
      const row = sentinelRow(memoryPanel);
      if ((await row.count()) === 0) return false;
      const text = await row.innerText();
      return /Archived|已归档/u.test(text) && (await row.locator("[data-memory-lock]").count()) === 0;
    },
    30_000,
    "memory row did not reach the archived state after Confirm archive",
  );
  result.archived = true;
  note("memory-archived");

  section = await openSettingsAdvanced(page);
  const notice = page.locator("[data-profile-backup-notice]").filter({ hasText: /Restart|重启/u });
  await section.locator("[data-profile-backup-import-input]").setInputFiles(backupPath);
  await notice.waitFor({ state: "visible", timeout: 60_000 });
  const noticeText = (await notice.innerText()).trim();
  const noticeClass = (await notice.getAttribute("class")) ?? "";
  result.importNotice = noticeText;
  result.importNoticeClass = noticeClass;
  if (!noticeClass.includes("success-banner"))
    throw new Error(`import notice was not a queued-restore success: ${noticeClass} :: ${noticeText}`);
  note("backup-import-staged");

  await page.screenshot({ path: join(outDir, "ui-1.png"), fullPage: false }).catch(() => undefined);
  await context.close();
  result.ok = true;
}

async function verifyPhase(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "en-US",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") result.consoleErrors.push(message.text().slice(0, 300));
  });
  page.on("pageerror", (error) => result.pageErrors.push(String(error).slice(0, 300)));

  await openShell(page, url);
  note("shell-visible-after-restart");
  const panel = await openMemory(page);
  note("memory-panel-open-after-restart");
  await sentinelRow(panel).waitFor({ state: "visible", timeout: 30_000 });
  const restoredText = await sentinelRow(panel).innerText();
  const restoredStatus = (await sentinelRow(panel).getAttribute("data-memory-handle")) ?? null;
  const hasActiveLock = (await sentinelRow(panel).locator("[data-memory-lock]").count()) > 0;
  result.restoredHandle = restoredStatus;
  result.restoredText = restoredText;
  result.restoredActiveLock = hasActiveLock;
  if (!restoredText.includes(SENTINEL) || !hasActiveLock || /Archived|已归档/u.test(restoredText))
    throw new Error(`restored row is not active after restart: ${restoredText}`);
  note("memory-restored-active");

  await page.screenshot({ path: join(outDir, "ui-2.png"), fullPage: false }).catch(() => undefined);
  await context.close();
  result.ok = true;
}

const edge = EDGE_CANDIDATES.find((candidate) => existsSync(candidate));
if (!edge) throw new Error("no_edge_executable_found");
const url = readFileSync(launchUrlFile, "utf8").trim();
if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\//u.test(url)) throw new Error("launch_url_not_loopback_http");
const browser = await chromium.launch({
  executablePath: edge,
  headless: true,
  args: ["--no-first-run", "--disable-features=msEdgeSidebarV2"],
});
try {
  if (phase === "export") await exportPhase(browser, url);
  else if (phase === "verify") await verifyPhase(browser, url);
  else throw new Error(`unknown GB_UI_PHASE: ${phase}`);
} catch (error) {
  result.ok = false;
  result.error = String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 1200);
  saveResult(phase === "export" ? "ui-result-1.json" : "ui-result-2.json");
  await browser.close().catch(() => undefined);
  process.exit(1);
}
saveResult(phase === "export" ? "ui-result-1.json" : "ui-result-2.json");
await browser.close().catch(() => undefined);
