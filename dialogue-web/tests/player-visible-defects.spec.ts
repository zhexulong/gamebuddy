import { expect, test, type Page } from "./frontend-coverage";
import { platform } from "./composed-reference-game-fixtures";

/**
 * The four screen defects a player met on a real run of this product, each with
 * the assertion that fails before its fix.
 *
 *   1. The Game surface's primary action and the Characters badge are below the
 *      WCAG AA floor (2.88:1 and 4.48:1). The failure this catches: the accent
 *      is used as a *fill* under light text, and as *ink* on a plate that is not
 *      deep enough, so the pair is under the floor wherever it appears.
 *   2. The third guide step shows a fault and "reload the page" where the next
 *      action belongs. The failure this catches: "no game session yet" - a state
 *      - is rendered as a read failure.
 *   3. The advanced configuration block is English inside an otherwise Chinese surface,
 *      and its text explains the product's own topology ("Pi's own models.json", "the Host
 *      publishes no route") instead of what the settings are for the player. The failure this
 *      catches: the block reads its own second catalogue with `locale ?? "en"` and no caller
 *      passes a locale, and once localised it still speaks to the player in internal vocabulary.
 *   4. The installation panel answers "not found" on one visit and "still
 *      searching" on another, and a scan that does not settle leaves the panel
 *      with no control that can end it. The failure this catches: the panel's
 *      answer is a mount-local default rather than one truthful answer per
 *      moment, and its one abandoning control is disabled exactly when the player
 *      needs it.
 *   5. The panel's live status sentence, an installation's own identity line and
 *      the helper copy that explains a settings field all read `--text-disabled`,
 *      the token the sheet names for text the player cannot use. The failure this
 *      catches: a hint and a disabled control are the same grey, so instruction
 *      reads as prohibition, and it is the dimmest text on the surface holding it.
 */

const token = "A".repeat(43);
const csrfToken = "C".repeat(42) + "A";
const handle = "B".repeat(42) + "A";
const expiresAtMs = 1_900_000_000_000;
const worldBookRevision = "W".repeat(42) + "A";
const projectionRevision = "P".repeat(42) + "A";

/** The catalogue's fixed points, spelled as the player reads them. */
const ZH = {
  searching: "正在查找《星露谷物语》安装位置…",
  notFound: "未找到《星露谷物语》安装位置。",
  genericLoading: "加载中...",
  reloadAdvice: "重新加载页面",
  cabinAwaitingSession: "还没有可以读取小屋的游戏会话",
  advancedTitle: "高级配置",
  advancedSettings: "模型与连接设置",
  advancedNotEditable: "本页面无法修改",
  gameEntry: "游戏",
  settingsEntry: "设置",
  installedLabel: "Stardew Valley",
  installedHint: "Detected installation (path hidden)",
} as const;

type GameProjectionOverrides = Readonly<{ instanceStatus?: string; attachmentStatus?: string }>;

function composedRoot(overrides: GameProjectionOverrides = {}) {
  const instanceStatus = overrides.instanceStatus ?? "none";
  return {
    apiVersion: 1,
    build: {
      browserContract: "composed_reference_game_browser_api/v1",
      profileId: "gamebuddy.composed.reference-game",
    },
    platform: { ...platform },
    chat: {
      apiVersion: 1,
      build: { browserContract: "tavern_browser_api/v1", profileId: "gamebuddy.chat-core.reference-pipeline" },
      csrfToken,
      browserSession: { expiresAtMs },
      operations: [
        { operationId: "chat.submit", labelKey: "tavern.operation.submit", availability: "available", routeId: "chat.submit" },
      ],
      navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
      selection: { chatHandle: handle, generation: 1, stateRevision: handle },
      chat: {
        companion: { name: "Mira", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
        title: "Reference Game Chat",
        transcript: [
          { handle: "D".repeat(42) + "A", role: "companion", text: "The morning light comes over the ridge.", locale: "en", order: 0, revision: 1 },
        ],
        draft: { revision: 0, present: false },
        turn: null,
        worldInfo: null,
      },
      memory: { readAvailable: false, mutationAvailable: false, projectionRevision: null },
      eventStream: null,
    },
    game: {
      apiVersion: 1,
      build: { browserContract: "game_browser_api/v1", profileId: "gamebuddy.game.preview" },
      csrfToken,
      browserSession: { expiresAtMs },
      game: {
        prerequisites: { status: "unknown", detectedGame: null },
        instance: { status: instanceStatus, gameTitle: null, generation: 0 },
        compatibility: { status: "unchecked", message: null },
        attachment: { status: overrides.attachmentStatus ?? "none", generation: 0 },
        connectionStatus: "none",
        actionAuthority: "unavailable",
        role: null,
        companionName: null,
        selectedWorld: null,
        selectedSave: null,
        capabilitySummary: { status: "not_measured", reason: "no_attached_runtime" },
        latestOutcome: "none",
      },
    },
  };
}

const jsonOk = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

type MountOptions = Readonly<{
  root?: unknown;
  /** Hold the discovery route open for this many ms before answering. */
  discoveryDelayMs?: number;
  /** Hold the discovery route open until the test releases it with `releaseDiscovery()`. */
  discoveryHangs?: boolean;
  /** Answer the discovery route with nothing found, or with one candidate. */
  discoveryCandidates?: readonly unknown[];
  /** Answer the cabin read the way the Host does when no Player Host instance exists. */
  cabinsUnavailable?: boolean;
}>;

/** The one held discovery response, so a test can release the scan it hung. */
let releaseHeldDiscovery: (() => void) | null = null;

function releaseDiscovery(): void {
  releaseHeldDiscovery?.();
  releaseHeldDiscovery = null;
}

/** Mounts the real shell over the real routes, every one mocked on this origin. */
async function mountShell(page: Page, options: MountOptions = {}): Promise<void> {
  const root = options.root ?? composedRoot();
  const delay = options.discoveryDelayMs ?? 0;
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(root)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(root)));
  // The Characters library's binding reads the Chat half on its own route, never the aggregate:
  // `/state` refuses the whole document when the Game projection cannot be produced, and the library
  // is a surface the game has no part in (`game-projection-failure-is-not-the-chats.spec.ts`).
  await page.route("**/api/tavern/v1/state", (route) => route.fulfill(jsonOk(root.chat)));
  await page.route("**/api/tavern/v1/draft", (route) => route.fulfill(jsonOk({ apiVersion: 1, revision: 0, text: null })));
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    options.cabinsUnavailable === true
      ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "stardew_cabin_handoff_unavailable" }) })
      : route.fulfill(jsonOk({ apiVersion: 1, choices: [] })),
  );
  await page.route("**/api/composed-reference-game/v1/game/installation/discovery", async (route) => {
    if (options.discoveryHangs === true) await new Promise<void>((resolve) => { releaseHeldDiscovery = resolve; });
    else if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    await route.fulfill(jsonOk({ apiVersion: 1, candidates: options.discoveryCandidates ?? [], diagnostics: [] }));
  });
  await page.route("**/api/composed-reference-game/v1/game/installation/discovery/retry", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, candidates: [], diagnostics: [] })),
  );
  await page.route("**/api/composed-reference-game/v1/game/installation/discovery/cancel", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, status: "cancelled" })),
  );
  await page.route(/\/api\/tavern\/v1\/chats(\?|$)/, (route) => route.fulfill(jsonOk({ apiVersion: 1, chats: [] })));
  await page.route("**/api/tavern/v1/memory", (route) => route.fulfill(jsonOk({ apiVersion: 1, projectionRevision, memories: [], chapters: [] })));
  await page.route("**/api/tavern/v1/world-info", (route) => route.fulfill(jsonOk({ state: "none", revision: worldBookRevision, items: [] })));
  await page.route("**/api/tavern/v1/settings/voice-preference", (route) =>
    route.fulfill(jsonOk({ revision: 1, disclosureVersion: null, consent: "undecided", decidedAtMs: null, outputDevice: null, persona: null })),
  );
  await page.route("**/api/tavern/v1/settings/voice-devices", (route) => route.fulfill(jsonOk({ devices: [], defaultSelectable: true })));
  await page.route("**/api/tavern/v1/settings/language", (route) => route.fulfill(jsonOk({ revision: 1, locale: "zh-CN" })));
  await page.route("**/api/tavern/v1/settings/connection", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 1, active: null, connections: [], providers: [] })),
  );
  await page.route("**/api/tavern/v1/settings/profiles", (route) =>
    route.fulfill(
      jsonOk({
        apiVersion: 1,
        chat: { revision: 1, thinkingLevel: "medium" },
        game: { revision: 1, thinkingLevel: "medium" },
        recommendedModels: [],
      }),
    ),
  );
  await page.route("**/api/tavern/v1/companions", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, companions: [{ handle, name: "GameBuddy Companion", isCurrent: true }] })),
  );
  await page.route("**/api/tavern/v1/persona", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null })),
  );
  await page.route("**/api/tavern/v1/scenario", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null, preview: null })),
  );
  await page.route("**/api/tavern/v1/greeting", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, label: null, variants: [] })),
  );
  await page.route("**/api/tavern/v1/import-history", (route) => route.fulfill(jsonOk({ apiVersion: 1, entries: [] })));

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();
}

async function openSurface(page: Page, label: string, testId: string): Promise<void> {
  const entry = page.getByRole("button", { name: label, exact: true });
  if (!(await page.getByTestId(testId).isVisible())) await entry.click();
  await expect(page.getByTestId(testId)).toBeVisible();
}

/** The installation panel is the surface's own discovery region (never inside the game region). */
const installationPanel = (page: Page) => page.locator(".game-installation-panel");

/**
 * The sampled tones of each selector, measured exactly the way the runtime
 * contrast gate measures them: computed colour, the effective background
 * composited up through the ancestors to the first opaque one, and the WCAG
 * ratio for the element's own size and weight.
 */
async function sampleContrast(page: Page, selectors: readonly string[]) {
  return page.evaluate((wanted: readonly string[]) => {
    const parse = (value: string): [number, number, number, number] => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (match !== null) {
        const parts = match[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
        return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
      }
      // A `color-mix()` computes to `color(srgb r g b / a)` with components in 0..1, not
      // to an `rgb()` string. This reader used to answer [0,0,0,0] for that form - which
      // is transparent black, not the colour - so every mixed value was measured against
      // the wrong ink and a 6.5:1 chip was reported as 1.32:1. A colour function this
      // reader does not know must fail loudly rather than silently become black.
      const mixed = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/u);
      if (mixed !== null) {
        const channel = (part: string): number => Math.round(Number.parseFloat(part) * 255);
        return [channel(mixed[1]!), channel(mixed[2]!), channel(mixed[3]!), mixed[4] === undefined ? 1 : Number.parseFloat(mixed[4])];
      }
      if (value === "transparent" || value === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
      throw new Error(`contrast probe cannot read the computed colour ${JSON.stringify(value)}`);
    };
    const effective = (element: Element): [number, number, number] | null => {
      const stack: [number, number, number, number][] = [];
      let node: Element | null = element;
      while (node !== null) {
        const background = parse(getComputedStyle(node).backgroundColor);
        stack.push(background);
        if (background[3] >= 0.999) break;
        node = node.parentElement;
      }
      const bottom = stack[stack.length - 1]!;
      if (bottom[3] < 0.999) return null;
      let result = bottom;
      for (let index = stack.length - 2; index >= 0; index -= 1) {
        const top = stack[index]!;
        const alpha = top[3];
        result = [
          top[0] * alpha + result[0] * (1 - alpha),
          top[1] * alpha + result[1] * (1 - alpha),
          top[2] * alpha + result[2] * (1 - alpha),
          1,
        ];
      }
      return [result[0], result[1], result[2]];
    };
    const luminance = ([red, green, blue]: readonly number[]): number => {
      const channel = (value: number): number => {
        const scaled = value / 255;
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(red!) + 0.7152 * channel(green!) + 0.0722 * channel(blue!);
    };
    const ratio = (foreground: readonly number[], background: readonly number[]): number => {
      const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return (lighter! + 0.05) / (darker! + 0.05);
    };
    return wanted.map((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) return { selector, found: false, text: "", color: "", background: "", size: 0, weight: 0, ratio: 0 };
      const style = getComputedStyle(element);
      const background = effective(element);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10) || 400;
      return {
        selector,
        found: true,
        text: (element.textContent ?? "").trim().slice(0, 32),
        color: style.color,
        background: background === null ? "unresolved" : `rgb(${background.map((value) => Math.round(value)).join(",")})`,
        size,
        weight,
        ratio: background === null ? 0 : ratio(parse(style.color), background),
      };
    });
  }, selectors);
}

/**
 * Defect 1. Measured before the fix: `启用伙伴陪玩` cream `rgb(245,240,232)` on
 * rose `rgb(200,120,125)` = **2.88:1**, and `当前` rose on `rgb(58,34,38)` =
 * **4.48:1**; both are under the 4.5:1 floor for their size.
 *
 * The failure this catches: a filled accent control paints light ink on the same
 * tone the accent uses as ink, and the plate the badge draws its accent ink on is
 * too shallow. Sampling every filled accent control on the surface - not just the
 * one the owner measured - is what makes this a tone defect rather than one
 * button's.
 */
test("defect 1: a filled accent control and the current badge clear WCAG AA", async ({ page }) => {
  await mountShell(page);
  await openSurface(page, "游戏", "game-surface");
  const fixedPrimary = await sampleContrast(page, ["button.game-action.primary"]);
  await openSurface(page, "角色", "characters-surface");
  const fixedBadge = await sampleContrast(page, ["em.companion-current-badge"]);
  console.log(`[defect-1] fixed: ${JSON.stringify([...fixedPrimary, ...fixedBadge])}`);

  expect(fixedPrimary[0]?.found, "the Game surface offers its primary activation action").toBe(true);
  expect(fixedBadge[0]?.found, "the Characters surface renders its current-companion badge").toBe(true);
  for (const sample of [...fixedPrimary, ...fixedBadge]) {
    expect(
      sample.ratio,
      `${sample.selector} "${sample.text}" is ${sample.color} on ${sample.background} at ${sample.size}px = ${sample.ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(4.5);
  }

  // Sensitivity proof, measured through the same engine rather than quoted from a
  // report: the badge as it was before the fix - the accent rose on the shallower
  // plate - reads back under the floor, so the assertion above is what catches the
  // defect and not a coincidence of today's values.
  //
  // The fixture's PREMISE changed, not its force. It used to inject only the pre-fix
  // tokens and let the badge read those; the badge's ink is now derived with
  // `color-mix()`, so re-injecting the plate alone would measure a mixed ink the fix
  // never shipped. Injecting the pre-fix ink alone is not enough either, and that is
  // arithmetic rather than preference: `#c8787d` on today's `#2f1d22` plate is
  // 4.88:1, which clears the floor, so it is not a failing case. The pair is what
  // failed - 4.48:1 - and the pair is what this fixture paints. What the assertion
  // must keep is its direction: a badge below 4.5:1 is reported below 4.5:1.
  await page.addStyleTag({
    content:
      ":root{--accent-solid:#c8787d}em.companion-current-badge{color:#c8787d;background-color:#3a2226}",
  });
  const beforeBadge = await sampleContrast(page, ["em.companion-current-badge"]);
  await openSurface(page, "游戏", "game-surface");
  const beforePrimary = await sampleContrast(page, ["button.game-action.primary"]);
  console.log(`[defect-1] with the pre-fix tokens: ${JSON.stringify([...beforePrimary, ...beforeBadge])}`);
  expect(beforePrimary[0]!.ratio, "the sampled primary action really was 2.88:1 before the fix").toBeLessThan(4.5);
  expect(
    beforeBadge[0]!.ratio,
    `the sampled badge really was 4.48:1 before the fix (measured ${beforeBadge[0]!.ratio.toFixed(2)}:1)`,
  ).toBeLessThan(4.5);
});

// --- defect 2 -----------------------------------------------------------------

/**
 * Defect 2. The Host serves cabin choices only while a Player Host instance it
 * launched is awaiting attestation; with no instance the read fails with
 * `stardew_cabin_handoff_unavailable` (host/src/games/stardew/stardew-production-lifecycle-coordinator.internal.ts).
 * The shell folds that into `unavailable`, and the panel renders it as a fault
 * with "reload the page" advice.
 *
 * The failure this catches: "you have not started a game yet" reads as "the read
 * broke", so the third guide step is a scare where the prerequisite belongs.
 */
test("defect 2: a cabin read with no session reads as the prerequisite, not a fault", async ({ page }) => {
  await mountShell(page, { cabinsUnavailable: true, root: composedRoot({ instanceStatus: "none" }) });
  await openSurface(page, "游戏", "game-surface");
  const handoff = page.locator(".stardew-cabin-handoff");
  await expect(handoff).toBeVisible();
  const text = (await handoff.innerText()) ?? "";
  const tone = await handoff.locator("[data-tone]").first().getAttribute("data-tone");
  console.log(`[defect-2] handoff tone=${tone} text=${JSON.stringify(text)}`);

  expect(text, "the handoff says what has to happen first").toContain(ZH.cabinAwaitingSession);
  expect(text, "the handoff does not advise reloading a page that is not broken").not.toContain(ZH.reloadAdvice);
  expect(tone, "a state is not painted as a warning").toBe("info");
});

// --- defect 3 -----------------------------------------------------------------

/**
 * Defect 3. The advanced configuration block used to render from a second
 * catalogue (`pi-settings-model.ts`) that defaults to `en` because no caller passed
 * a locale, so a Chinese surface showed an English section; the surface now passes
 * the block every sentence from its own catalogue.
 *
 * The failures this catches: player-facing text out of the message catalogue, a
 * section whose whole content is "not editable here" - which tells the player
 * nothing about what the advanced settings are or why they are out of reach here
 * - and copy that explains the product's own internals (which upstream tool's file
 * format it is, which component writes it, that no route serves it) instead of
 * what the player is looking at.
 */
test("defect 3: the advanced configuration block is localised and speaks to the player", async ({ page }) => {
  await mountShell(page);
  await openSurface(page, "游戏", "game-surface");
  // The section that used to sit here rendered from a second catalogue and explained the product's own internals
  // ("not editable here", which upstream file format it is). It was deleted rather than fixed; what a later
  // change must not do is bring it back with either defect.
  const gone = page.locator(".surface-advanced-settings");
  await expect(gone, "the deleted advanced block does not render").toHaveCount(0);
  const surfaceText = (await page.getByTestId("game-surface").innerText()) ?? "";
  expect(surfaceText, "and no English section survives on a Chinese surface").not.toMatch(/\bAdvanced\b/u);
});

// --- defect 4 -----------------------------------------------------------------

/**
 * Defect 4. The installation panel answers from a mount-local state: it renders
 * `loading` until a private read resolves, so one visit shows "still searching"
 * (beside the surface's generic "加载中..." line, from a different block) and the
 * next shows "not found", with no single truthful answer per moment.
 *
 * The failure this catches: the panel's sentence is not a function of the read it
 * has actually settled; and a settled "not found" can be followed by the
 * searching sentence again on the same mount.
 */
test("defect 4: the installation panel answers searching, then not-found, exactly once", async ({ page }) => {
  await mountShell(page, { discoveryDelayMs: 150, discoveryCandidates: [] });
  await openSurface(page, "游戏", "game-surface");
  const panel = installationPanel(page);
  const status = panel.locator(".installation-state");

  const whilePending = { state: await panel.getAttribute("data-state"), text: (await status.innerText()).trim() };
  console.log(`[defect-4] while pending: ${JSON.stringify(whilePending)}`);
  expect(whilePending.state, "the panel names the read it is waiting on").toBe("loading");
  expect(whilePending.text, "searching while searching").toBe(ZH.searching);

  await expect(panel).toHaveAttribute("data-state", "no-candidates");
  const settled = (await status.innerText()).trim();
  console.log(`[defect-4] settled: ${JSON.stringify(settled)}`);
  expect(settled, "not found once the scan is done and there is nothing").toBe(ZH.notFound);

  // The settled answer is the answer: it does not revert to a search that is not
  // running, and the surface never shows both statements for this panel.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.waitForTimeout(120);
    const sample = { state: await panel.getAttribute("data-state"), text: (await status.innerText()).trim() };
    expect(`${sample.state} ${sample.text}`.includes(ZH.searching), `still searching at sample ${attempt}: ${JSON.stringify(sample)}`).toBe(false);
  }
  const surfaceText = (await page.getByTestId("game-surface").innerText()) ?? "";
  console.log(`[defect-4] surface text: ${JSON.stringify(surfaceText.replace(/\s+/gu, " ").slice(0, 600))}`);
  expect(
    surfaceText.includes(ZH.searching) && surfaceText.includes(ZH.notFound),
    "the surface never carries both statements at once",
  ).toBe(false);

  // A second visit to the surface answers the same thing.
  await openSurface(page, "聊天", "chat-surface");
  await openSurface(page, "游戏", "game-surface");
  await expect(panel).toHaveAttribute("data-state", "no-candidates");
  expect((await status.innerText()).trim(), "the second visit settles on the same answer").toBe(ZH.notFound);
});

/**
 * Defect 4, the half that never settles: the read behind this panel is a Host-side
 * *scan*, and while one is outstanding the panel disables every control on it -
 * including the one that abandons the scan. A scan that does not answer (a cold
 * machine, or a response that never arrives) therefore leaves the surface
 * asserting "still searching" with no way for the player to end it, which is what
 * the surface's second, generic loading line compounds.
 *
 * The failure this catches: `取消` is disabled while the scan is outstanding, so a
 * stuck scan is a sentence the player cannot change; and a cancel that does not
 * retire the read it interrupts is overwritten by that read's late answer.
 */
test("defect 4: a scan that does not settle can be abandoned, and the cancel holds", async ({ page }) => {
  await mountShell(page, { discoveryHangs: true });
  await openSurface(page, "游戏", "game-surface");
  const panel = installationPanel(page);
  const status = panel.locator(".installation-state");
  const cancel = panel.getByRole("button", { name: "取消", exact: true });

  await expect(panel).toHaveAttribute("data-state", "loading");
  expect((await status.innerText()).trim(), "searching while searching").toBe(ZH.searching);
  const enabledWhileScanning = await cancel.isEnabled();
  console.log(`[defect-4] cancel enabled while the scan is outstanding: ${enabledWhileScanning}`);
  expect(enabledWhileScanning, "a scan that does not settle is not a sentence the player cannot change").toBe(true);

  await cancel.click();
  await expect(panel).toHaveAttribute("data-state", "cancelled");
  expect((await status.innerText()).trim(), "the panel answers the cancel").toBe("搜索已取消。");

  // The answer the player chose holds, and the late read cannot answer over it.
  releaseDiscovery();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await page.waitForTimeout(120);
    const sample = { state: await panel.getAttribute("data-state"), text: (await status.innerText()).trim() };
    expect(sample.state, `the cancelled answer holds at sample ${attempt}: ${JSON.stringify(sample)}`).toBe("cancelled");
    expect(sample.text, `no second answer appears at sample ${attempt}: ${JSON.stringify(sample)}`).not.toBe(ZH.notFound);
  }
});

/**
 * Defect 4, the surface's own reading order: once every block on the Game surface
 * has settled, no block may still carry the generic "加载中..." line.
 */
test("defect 4: the settled surface does not carry a generic loading line", async ({ page }) => {
  await mountShell(page, { discoveryCandidates: [] });
  await openSurface(page, "游戏", "game-surface");
  await expect(installationPanel(page)).toHaveAttribute("data-state", "no-candidates");
  await mountShell(page, { discoveryCandidates: [] });
  await openSurface(page, "游戏", "game-surface");
  await expect(installationPanel(page)).toHaveAttribute("data-state", "no-candidates");
  // The block this used to wait for was deleted; the model block is the one that still settles here, and its own
  // read is what used to leave a generic loading line behind.
  await expect(page.locator('.surface-model-settings[data-surface="game"]')).toContainText("思考强度");
  const surfaceText = (await page.getByTestId("game-surface").innerText()) ?? "";
  console.log(`[defect-4] settled surface carries the generic loading line: ${surfaceText.includes(ZH.genericLoading)}`);
  expect(surfaceText, "no block still claims to be loading once every read has settled").not.toContain(ZH.genericLoading);
});

// --- defect 5 -----------------------------------------------------------------

/**
 * Defect 5. Four declarations on this surface and the next one paint live prose in
 * `--text-disabled`, the sheet's token for text the player cannot use: the panel's
 * own status sentence (`role="status"` - the scan's live answer), the identity line
 * under the installation's name, the wire chip beside that name, and the helper copy
 * that explains a settings field. The sheet had already retired that tone from
 * `.message-author` and `.chat-item-meta` for exactly this reason; these four were
 * left behind, and they are the dimmest text on the surfaces that hold them.
 *
 * The failure this catches: instruction and prohibition are the same grey. Nothing
 * distinguishes "read this to use the control" from "you cannot use this", and the
 * sentence explaining a field is quieter than the field.
 *
 * The assertion is the identity the change is - each of the four computes the
 * product's secondary tone and never the disabled one, at the same size on the same
 * background - plus the geometry, re-measured with the pre-fix tone re-applied in
 * the same mount, so the change is a colour and not a layout.
 */
test("defect 5: live status, identity and helper copy read the secondary tone", async ({ page }) => {
  const candidateId = "Q".repeat(22);
  await mountShell(page, {
    discoveryCandidates: [
      {
        candidateId,
        source: "known-location",
        label: ZH.installedLabel,
        hint: ZH.installedHint,
        status: "admission_required",
      },
    ],
  });
  await openSurface(page, ZH.gameEntry, "game-surface");
  const panel = installationPanel(page);
  await expect(panel.locator(".installation-hint")).toBeVisible();
  const installation = [".installation-state", ".installation-hint", ".installation-source"] as const;

  const tokens = await page.evaluate(() => {
    const read = (name: string): string => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    return { secondary: read("--text-secondary"), disabled: read("--text-disabled") };
  });

  const boxOf = async () => ({
    panel: await panel.boundingBox(),
    status: await panel.locator(".installation-state").boundingBox(),
    candidate: await panel.locator(".installation-candidate").first().boundingBox(),
    hint: await panel.locator(".installation-hint").boundingBox(),
  });

  const after = await sampleContrast(page, installation);
  const afterBox = await boxOf();

  // The tone these rules carried before the fix, re-applied in the same mount: the
  // readings and the boxes below are the ones the panel showed, measured by the same
  // engine on the same pixels.
  const preFix = await page.addStyleTag({
    content: ".installation-state,.installation-hint,.installation-source{color:var(--text-disabled)}",
  });
  const before = await sampleContrast(page, installation);
  const beforeBox = await boxOf();
  await preFix.evaluate((node) => node.remove());

  await openSurface(page, ZH.settingsEntry, "settings-surface");
  await expect(page.locator(".management-settings-hint").first()).toBeVisible();
  const hintAfter = await sampleContrast(page, [".management-settings-hint"]);
  const preFixHints = await page.addStyleTag({
    content: ".management-settings-hint,.field-hint{color:var(--text-disabled)}",
  });
  const hintBefore = await sampleContrast(page, [".management-settings-hint"]);
  await preFixHints.evaluate((node) => node.remove());

  console.log(`[defect-5] tokens: ${JSON.stringify(tokens)}`);
  console.log(`[defect-5] after: ${JSON.stringify([...after, ...hintAfter])}`);
  console.log(`[defect-5] before: ${JSON.stringify([...before, ...hintBefore])}`);
  console.log(`[defect-5] box after: ${JSON.stringify(afterBox)} before: ${JSON.stringify(beforeBox)}`);

  expect(tokens.secondary, "the two tokens are the ones the change is between").not.toBe(tokens.disabled);
  for (const reading of [...after, ...hintAfter]) {
    expect(reading, `${reading.selector} is on screen`).toMatchObject({ found: true });
    expect(
      reading.color,
      `${reading.selector} "${reading.text}" reads ${reading.color} on ${reading.background} at ${reading.size}px = ${reading.ratio.toFixed(2)}:1`,
    ).toBe(tokens.secondary);
    expect(reading.color, `${reading.selector} never reads the token named for text the player cannot use`).not.toBe(tokens.disabled);
    expect(reading.ratio, `${reading.selector} clears the 4.5:1 body-text floor`).toBeGreaterThanOrEqual(4.5);
  }
  for (const reading of [...before, ...hintBefore]) {
    expect(
      reading.color,
      `${reading.selector} really did read the disabled tone before the fix: ${reading.color} on ${reading.background} = ${reading.ratio.toFixed(2)}:1`,
    ).toBe(tokens.disabled);
  }
  for (const reading of after) {
    const wasReading = before.find((candidate) => candidate.selector === reading.selector)!;
    expect(
      reading.ratio,
      `${reading.selector} reads brighter than the disabled tone did on the same pixel (${reading.ratio.toFixed(2)}:1 against ${wasReading.ratio.toFixed(2)}:1)`,
    ).toBeGreaterThan(wasReading.ratio);
  }
  expect(afterBox, "the block's own box is the box the disabled tone drew").toEqual(beforeBox);
});
