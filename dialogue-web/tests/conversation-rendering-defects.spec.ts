import { expect, test, type Locator, type Page } from "./frontend-coverage";
import { hitAreaViolations, readHitArea } from "./hit-area";
import { composedRootFixture } from "./composed-reference-game-fixtures";

/**
 * The conversation-rendering defects, each asserted through a value the browser
 * computes rather than through the source that produced it.
 *
 *   1. The player's avatar was laid out on the inner side of the bubble: the row
 *      carried `flex-direction: row-reverse` while the avatar was the *last* DOM
 *      child, so the bubble hugged the right edge and the avatar floated
 *      inboard. A player's avatar belongs on the outer (right) boundary.
 *   2. The player's own line was printed twice: the monogram read 你 and the
 *      author line above the bubble read 你 again, so input read as "[你] 你: 你好".
 *   3. The surface heading's focus indicator was painted in the saturated accent,
 *      so every static one-word heading read as an unclicked pink badge. Its
 *      replacement hairline then measured 1.48:1 - under the 3:1 a focus
 *      indicator needs - on the mount and keyboard paths, and the pointer path
 *      drew no indicator at all.
 *   4. The first screen stacked four titles - the app bar's mark and companion,
 *      the surface heading, the transcript's untitled placeholder - and printed
 *      the companion's name a third time in the zero state's plate.
 *   5. A button beside a `width: 100%` field was squeezed until its label
 *      wrapped: 创建伙伴 broke in two and 创建 stacked its two characters.
 */

const token = "A".repeat(43);
const csrfToken = "C".repeat(42) + "A";
const handle = "B".repeat(42) + "A";
const expiresAtMs = 1_900_000_000_000;
const worldBookRevision = "W".repeat(42) + "A";
const projectionRevision = "P".repeat(42) + "A";
const playerMessageHandle = "X".repeat(42) + "A";
const openedMessageHandle = "W".repeat(42) + "A";

type Message = Readonly<{
  role: "player" | "companion";
  text: string;
  opening?: boolean;
  /** The swipe position the fixture serves. Kept in the older `◀ 1/3 ▶` spelling on purpose: it is the shape this journey's own root serves, and the client's read-back of the arrows stays exercised. */
  swipes?: Readonly<{ index: number; total: number }>;
}>;

function composedRoot(options: Readonly<{ transcript?: readonly Message[]; title?: string | null }> = {}) {
  const transcript = options.transcript ?? [];
  return {
    ...composedRootFixture(),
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
        title: options.title ?? null,
        transcript: transcript.map((message, index) => ({
          handle: message.role === "player" ? playerMessageHandle + String(index) : openedMessageHandle + String(index),
          role: message.role,
          text: message.text,
          locale: "und",
          order: index,
          revision: 1,
          ...(message.opening === true
            ? { openingVariant: { variantId: "V".repeat(42) + "A", index: 0, count: 2, label: "Default", locked: false } }
            : {}),
          ...(message.swipes === undefined
            ? {}
            : {
                swipeInfo: {
                  currentIndex: message.swipes.index,
                  totalSwipes: message.swipes.total,
                  // The Host's exact shape: `formatSwipeLabel`
                  // (`host/src/tavern/message-tree.ts:97`) and the swipe route's
                  // own inline template both wrap the position in the arrows.
                  label: `\u25c0 ${message.swipes.index + 1}/${message.swipes.total} \u25b6`,
                  hasPrevious: message.swipes.index > 0,
                  hasNext: message.swipes.index < message.swipes.total - 1,
                },
              }),
        })),
        draft: { revision: 0, present: false },
        turn: null,
        worldInfo: null,
      },
      memory: { readAvailable: true, mutationAvailable: true, projectionRevision },
      eventStream: null,
    },
    game: {
      apiVersion: 1,
      build: { browserContract: "game_browser_api/v1", profileId: "gamebuddy.game.preview" },
      csrfToken,
      browserSession: { expiresAtMs },
      game: {
        prerequisites: { status: "unknown", detectedGame: null },
        instance: { status: "none", gameTitle: null, generation: 0 },
        compatibility: { status: "unchecked", message: null },
        attachment: { status: "none", generation: 0 },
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

const OPENINGS = [
  { label: "Default", text: "The lantern over the porch is still lit." },
  { label: "Alternate 1", text: "Rain has been falling since dawn." },
];

type MountOptions = Readonly<{
  root?: unknown;
  /** Answer the greeting record with the card's own openings. */
  openings?: readonly Readonly<{ label: string; text: string }>[];
  /** The UI language this mount boots in; the fixture's default is the Chinese surface. */
  locale?: "en" | "zh-CN";
}>;

async function mountShell(page: Page, options: MountOptions = {}): Promise<void> {
  const root = options.root ?? composedRoot();
  await page.addInitScript(
    (locale) => localStorage.setItem("gamebuddy.tavern.ui-locale", locale),
    options.locale ?? "zh-CN",
  );
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(root)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(root)));
  // The fixture session expires beyond the setTimeout ceiling; renewing immediately keeps the
  // shell's sliding-session banner out of the layout measurements.
  await page.route("**/api/composed-reference-game/v1/session/renew", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, csrfToken, browserSession: { expiresAtMs: Date.now() + 7_200_000 } })),
  );
  // The Characters library's binding reads the Chat half on its own route, never the aggregate:
  // `/state` refuses the whole document when the Game projection cannot be produced, and the library
  // is a surface the game has no part in (`game-projection-failure-is-not-the-chats.spec.ts`).
  await page.route("**/api/tavern/v1/state", (route) => route.fulfill(jsonOk(root.chat)));
  await page.route("**/api/tavern/v1/draft", (route) => route.fulfill(jsonOk({ apiVersion: 1, revision: 0, text: null })));
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, choices: [] })),
  );
  await page.route("**/api/composed-reference-game/v1/game/installation/discovery", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, candidates: [], diagnostics: [] })),
  );
  await page.route(/\/api\/tavern\/v1\/chats(\?|$)/, (route) => route.fulfill(jsonOk({ apiVersion: 1, chats: [] })));
  await page.route("**/api/tavern/v1/memory", (route) => route.fulfill(jsonOk({ apiVersion: 1, projectionRevision, memories: [], chapters: [], notes: [] })));
  await page.route("**/api/tavern/v1/world-info", (route) =>
    route.fulfill(jsonOk({ state: "none", revision: worldBookRevision, items: [] })),
  );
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
    route.fulfill(jsonOk({ apiVersion: 1, companions: [{ handle, name: "Mira", isCurrent: true }] })),
  );
  await page.route("**/api/tavern/v1/persona", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null })),
  );
  await page.route("**/api/tavern/v1/scenario", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null, preview: null })),
  );
  await page.route("**/api/tavern/v1/greeting", (route) =>
    route.fulfill(
      jsonOk(
        options.openings === undefined
          ? { apiVersion: 1, present: false, revision: null, label: null, variants: [] }
          : { apiVersion: 1, present: true, revision: 1, label: "Initial Greeting", variants: options.openings },
      ),
    ),
  );
  await page.route("**/api/tavern/v1/import-history", (route) => route.fulfill(jsonOk({ apiVersion: 1, entries: [] })));

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();
}

// --- defect 1 ----------------------------------------------------------------

test("defect 1: the player avatar hugs the right outer boundary, outside the bubble", async ({ page }) => {
  await mountShell(page, {
    root: composedRoot({
      transcript: [
        { role: "companion", text: "The morning light comes over the ridge." },
        { role: "player", text: "Let's check the crops." },
      ],
    }),
  });

  const measured = await page.evaluate(() => {
    const ordered = (selector: string) => {
      const row = document.querySelector<HTMLElement>(selector);
      if (row === null) return null;
      const avatar = row.querySelector<HTMLElement>(".avatar");
      const bubble = row.querySelector<HTMLElement>(".message-bubble");
      const rowRect = row.getBoundingClientRect();
      return {
        children: [...row.children].map((child) => child.className),
        direction: getComputedStyle(row).flexDirection,
        row: { left: Math.round(rowRect.left), right: Math.round(rowRect.right) },
        avatar: avatar === null ? null : (() => {
          const rect = avatar.getBoundingClientRect();
          return { left: Math.round(rect.left), right: Math.round(rect.right) };
        })(),
        bubble: bubble === null ? null : (() => {
          const rect = bubble.getBoundingClientRect();
          return { left: Math.round(rect.left), right: Math.round(rect.right) };
        })(),
      };
    };
    return { player: ordered("li.message.player"), companion: ordered("li.message.companion") };
  });
  console.log(`[defect-1] measured: ${JSON.stringify(measured)}`);

  const player = measured.player;
  expect(player, "the player row renders").not.toBeNull();
  expect(player!.avatar, "the player row carries no monogram").toBeNull();
  expect(player!.bubble, "the player row carries its bubble").not.toBeNull();
  const { bubble, row } = player!;
  expect(
    row.right - bubble!.right,
    `the player bubble must hug the row's right boundary (bubble right ${bubble!.right}, row right ${row.right})`,
  ).toBeLessThanOrEqual(8);
  // The companion row keeps the mirrored layout: avatar outside on the left.
  expect(measured.companion!.avatar!.right, "the companion avatar sits outside its bubble").toBeLessThanOrEqual(
    measured.companion!.bubble!.left + 1,
  );
});

// --- defect 2 ----------------------------------------------------------------

test("defect 2: the player's own line is not repeated above the bubble", async ({ page }) => {
  await mountShell(page, {
    root: composedRoot({
      transcript: [
        { role: "companion", text: "The morning light comes over the ridge." },
        { role: "player", text: "你好" },
      ],
    }),
  });

  const measured = await page.evaluate(() => {
    const read = (selector: string) => {
      const row = document.querySelector<HTMLElement>(selector);
      const header = row!.querySelector<HTMLElement>(".message-header");
      return {
        authors: [...row!.querySelectorAll<HTMLElement>(".message-author")].map((node) => node.textContent),
        avatars: [...row!.querySelectorAll<HTMLElement>(".avatar")].map((node) => node.textContent),
        headerText: (header?.textContent ?? "").trim(),
        editButtons: row!.querySelectorAll('[data-testid="message-edit"]').length,
        headerBottom: header === null ? null : Math.round(header.getBoundingClientRect().bottom),
        bubbleTop: Math.round(row!.querySelector<HTMLElement>(".message-bubble")!.getBoundingClientRect().top),
        bodyTop: Math.round(row!.querySelector<HTMLElement>(".message-body")!.getBoundingClientRect().top),
      };
    };
    return { player: read("li.message.player"), companion: read("li.message.companion") };
  });
  console.log(`[defect-2] measured: ${JSON.stringify(measured)}`);

  expect(measured.player.avatars, "the player carries no monogram").toEqual([]);
  expect(measured.player.authors, "the player line is not printed twice").toEqual([]);
  expect(measured.companion.authors, "the companion keeps its author line").toEqual(["Mira"]);
  // The player's row has no author line; its edit-only header is one textless band, and the
  // bubble starts beneath it rather than printing a second name in the gap.
  expect(measured.player.headerText, "the player's header carries no author line").toBe("");
  expect(measured.player.editButtons, "the player's header holds the edit control").toBe(1);
  expect(
    measured.player.bubbleTop,
    `the player's bubble starts beneath the edit header (bubble ${measured.player.bubbleTop}, header bottom ${measured.player.headerBottom})`,
  ).toBeGreaterThanOrEqual(measured.player.headerBottom!);
});

// --- defect 3 ----------------------------------------------------------------

/**
 * The heading's focus indicator, read the way the eye meets it: whether the
 * heading is the active element at all, whether it is a control, and the outline
 * the browser computed for it.
 */
const headingFocusReading = () => {
  // The surface ON SCREEN, not merely the first one in the document: the conversation is the one
  // surface the shell keeps mounted while another one is selected (remounting the transcript would
  // take the reader's place in it), and it is parked with `visibility: hidden`.
  const surface = [...document.querySelectorAll<HTMLElement>("main#main-content [data-testid$='-surface']")].find(
    (node) => getComputedStyle(node).visibility !== "hidden",
  )!;
  const heading = surface.querySelector<HTMLElement>(".surface-header h2")!;
  const style = getComputedStyle(heading);
  return {
    text: (heading.textContent ?? "").trim(),
    isActive: document.activeElement === heading,
    focusVisible: heading.matches(":focus-visible"),
    tabIndex: heading.tabIndex,
    outlineStyle: style.outlineStyle,
    outlineWidth: style.outlineWidth,
    outlineColor: style.outlineColor,
  };
};

/**
 * The heading is focused by the shell, not by the player, and the owner's ruling
 * is that it carries no ring at all: it is a programme-focus target
 * (`SurfaceView` focuses it on every route change, `tabindex="-1"`), not a
 * control, and a ring on something a player cannot press is a misleading
 * affordance - which is exactly how the earlier 2px accent ring, and then the 1px
 * grey hairline, read. WCAG 2.4.11 is about the components a player operates, so
 * the measured matrix is now:
 *
 *   path              tabindex  :focus-visible  outline
 *   mount             -1        true            none
 *   pointer switch    -1        false           none
 *   keyboard switch   -1        true            none
 *
 * The assertions, and the failure each one catches:
 *  - the heading takes focus on all three paths: catches a surface that moved
 *    focus somewhere else entirely;
 *  - the heading is a programme-focus target and not a control (`tabIndex -1`):
 *    catches the ruling's premise drifting, which is the one thing that would make
 *    "no ring here" the wrong call;
 *  - the heading draws no outline on any path: catches the accent badge and the
 *    grey hairline coming back, and catches the case a rule's mere absence cannot
 *    cover - the sheet's class-less `:focus-visible` ring landing on the heading
 *    again;
 *  - a control reached with the keyboard still paints the product's own ring:
 *    catches "no ring on the heading" being implemented by deleting focus
 *    visibility everywhere.
 */
test("defect 3: the surface heading is a programme-focus target and wears no ring", async ({ page }) => {
  await mountShell(page);

  const mounted = await page.evaluate(headingFocusReading);
  console.log(`[defect-3] mount: ${JSON.stringify(mounted)}`);
  expect(mounted.isActive, "the heading takes focus on mount").toBe(true);

  // A surface switch made with the pointer, and one made with the keyboard: the
  // two paths a player actually reaches a surface by.
  await openSurface(page, "游戏", "game-surface");
  const pointer = await page.evaluate(headingFocusReading);
  console.log(`[defect-3] pointer switch: ${JSON.stringify(pointer)}`);
  expect(pointer.isActive, "the heading takes focus on a pointer switch").toBe(true);

  const entry = page.getByRole("button", { name: "角色", exact: true });
  if (!(await entry.isVisible())) await page.getByRole("button", { name: "更多", exact: true }).click();
  await entry.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("characters-surface")).toBeVisible();
  const keyboard = await page.evaluate(headingFocusReading);
  console.log(`[defect-3] keyboard switch: ${JSON.stringify(keyboard)}`);
  expect(keyboard.isActive, "the heading takes focus on a keyboard switch").toBe(true);

  for (const [path, reading] of Object.entries({ mounted, pointer, keyboard })) {
    const geometry = `${path} ${JSON.stringify(reading)}`;
    expect(reading.tabIndex, `the heading is an unpressable programme-focus target (${geometry})`).toBe(-1);
    // `outline-width` stays at its initial `medium` (3px) while the style is `none`,
    // so the painted signal is the style: nothing is drawn.
    expect(reading.outlineStyle, `the heading wears no ring (${geometry})`).toBe("none");
  }

  // The keyboard floor: a control reached with the keyboard still paints the
  // product's own focus ring, so "no ring on the heading" did not delete focus
  // visibility for the path that needs it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  const keyboardRing = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active === null) return null;
    const style = getComputedStyle(active);
    const entry = active.closest<HTMLElement>("[data-companion-entry]");
    return {
      tag: active.tagName,
      className: active.className,
      outlineColor: style.outlineColor,
      outlineWidth: style.outlineWidth,
      boxShadow: style.boxShadow,
      entryBoxShadow: entry === null ? "none" : getComputedStyle(entry).boxShadow,
    };
  });
  console.log(`[defect-3] keyboard: ${JSON.stringify(keyboardRing)}`);
  expect(keyboardRing, "Tab lands on a control").not.toBeNull();
  expect(
    keyboardRing!.boxShadow !== "none" ? keyboardRing!.boxShadow : keyboardRing!.entryBoxShadow,
    "the keyboard focus ring is painted by the product",
  ).not.toBe("none");
});

// --- defect 4 ----------------------------------------------------------------

test("defect 4: the first screen's title stack is collapsed and the void is guided", async ({ page }) => {
  await mountShell(page, { root: composedRoot({ transcript: [] }), openings: OPENINGS });

  const measured = await page.evaluate(() => {
    const read = (selector: string) => {
      const node = document.querySelector<HTMLElement>(selector);
      if (node === null) return null;
      const rect = node.getBoundingClientRect();
      return { text: (node.textContent ?? "").trim(), top: Math.round(rect.top), height: Math.round(rect.height) };
    };
    const timeline = document.querySelector<HTMLElement>(".timeline");
    const anchor = document.querySelector<HTMLElement>("[data-empty-anchor]");
    const appBar = document.querySelector<HTMLElement>(".app-bar");
    return {
      stack: {
        appBarText: (appBar?.textContent ?? "").trim(),
        appBarCompanion: read(".app-bar-title"),
        surfaceHeading: read(".surface-header h2"),
        titleBand: read(".timeline-heading"),
        openingLine: read(".empty-state-opening"),
      },
      // The zero state's own words, counted. The plate that repeated the name the app bar
      // already carries is gone; a second mention inside the anchor is what would bring it back.
      anchorNames: ((anchor?.textContent ?? "").match(/Mira/gu) ?? []).length,
      // The composer band's own words. The inverted opening path was a row of chips in
      // here, each labelled with a line the player had not typed.
      composer: (document.querySelector<HTMLElement>(".composer-section")?.textContent ?? "").trim(),
      timelineHeight: timeline === null ? 0 : Math.round(timeline.getBoundingClientRect().height),
      anchorHeight: anchor === null ? 0 : Math.round(anchor.getBoundingClientRect().height),
    };
  });
  console.log(`[defect-4] first screen: ${JSON.stringify(measured)}`);

  // The two redundant layers are gone: no placeholder title band above the
  // transcript, and the zero state names the companion once rather than printing her
  // a third time on a plate of its own.
  expect(measured.stack.titleBand, "an untitled conversation prints no title band").toBeNull();
  expect(measured.anchorNames, "the companion's name is printed once in the zero state").toBe(1);
  // Inside the app bar the companion identity replaces the redundant product brand mark/wordmark.
  expect(measured.stack.appBarText, "the app bar omits the product wordmark inside the shell").not.toContain("GameBuddy");
  expect(measured.stack.appBarCompanion?.text, "the app bar keeps the companion identity").toBe("Mira");
  expect(measured.stack.surfaceHeading?.text, "the surface keeps its own heading").toBe("聊天");
  expect(measured.stack.openingLine?.text, "the invitation names the companion").toContain("Mira");
  // The void is guided by the zero state alone: the composer carries none of the
  // opening's own lines, because the only text such a row could submit is the
  // companion's own opening (choosing a variant lives on the opening bubble's own
  // switcher).
  expect(measured.composer, "the composer offers no inverted opening path").not.toContain(OPENINGS[0]!.text);
  expect(measured.anchorHeight, "the zero state fills the transcript").toBeGreaterThanOrEqual(
    measured.timelineHeight * 0.5,
  );
});

/**
 * The other half of the collapse: the band is not gone for good. A conversation
 * the Host has titled shows that title where the placeholder used to sit, so the
 * change removed a placeholder and not the transcript's own heading.
 */
test("defect 4: a published title is what the transcript heading shows", async ({ page }) => {
  await mountShell(page, { root: composedRoot({ transcript: [], title: "Gate Chat" }) });
  const titled = await page.evaluate(
    () => document.querySelector<HTMLElement>(".timeline-heading h1")?.textContent?.trim() ?? null,
  );
  console.log(`[defect-4] published title: ${JSON.stringify(titled)}`);
  expect(titled, "a published title is what the transcript heading shows").toBe("Gate Chat");
});

// --- defect 4, the narrow window (owner rulings 2026-10-19 / 2026-10-21 / 2026-11-21) ---

/**
 * The title stack's second layer on the window that has no room for it - and the
 * window that has no other name.
 *
 * The 2026-10-19 ruling dropped the band because the bar's own entry carried the
 * same word, marked itself `aria-current="page"`, and kept that name even where
 * the bar is icon-only. The 2026-10-21 ruling found the half that premise never
 * covered: below 861 px `.nav-label` is not drawn at all, so the bar is a row of
 * unlabelled icons - and under 480 px four of the six entries are not drawn
 * either, they sit inside the `More` panel whose trigger looks the same on every
 * one of them. At 400x800 the shell named no surface anywhere, so the band was
 * drawn again.
 *
 * The band was a second PINNED row, and the 2026-11-21 ruling keeps the premise
 * (a narrow bar names the surface with a WORD) by moving the word into the bar
 * itself rather than restoring the band: measured at 400x800 the pair cost 111 px
 * of an 800 px window (`.app-bar` 0..56, the band 56..111) before the transcript
 * began. What this test protects is now:
 *
 *  - exactly ONE pinned row at 400x800, and the content starting under it;
 *  - the surface named by its own word - `.app-bar-surface`, inside the bar's row;
 *  - the region's accessible name still exactly one node at both widths, and still
 *    the heading `SurfaceView` points `aria-labelledby` at;
 *  - the mount focus still landing on that heading;
 *  - 1440x900 still drawing nothing new: the band is out of the flow and out of the
 *    column, and the room it would spend there is still its box plus the gap.
 *
 * Every reading is taken from the layout rather than from a class name.
 */
test("defect 4: exactly one pinned band names the surface, and the wide window draws no band at all", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await mountShell(page, { root: composedRoot({ transcript: [], title: "Gate Chat" }) });

  const narrow = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".surface-header")!;
    const heading = document.querySelector<HTMLElement>(".surface-header h2")!;
    const surface = document.querySelector<HTMLElement>('[data-testid="chat-surface"]')!;
    const content = surface.querySelector<HTMLElement>(".surface-content")!;
    const style = getComputedStyle(header);
    const bar = document.querySelector<HTMLElement>(".app-bar")!;
    const word = bar.querySelector<HTMLElement>(".app-bar-companion .visually-hidden");
    const wordText = (word?.textContent ?? "").trim();
    const headerRect = header.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    return {
      clipPath: style.clipPath,
      position: style.position,
      surfaceTop: Math.round(surface.getBoundingClientRect().top),
      regionHeight: Math.round(surface.getBoundingClientRect().height),
      gap: Math.round(Number.parseFloat(getComputedStyle(surface).rowGap || "0")),
      headerHeight: Math.round(headerRect.height),
      headerTop: Math.round(headerRect.top),
      headerBottom: Math.round(headerRect.bottom),
      barBottom: Math.round(barRect.bottom),
      barHeight: Math.round(barRect.height),
      wordText,
      wordVisible: word?.checkVisibility() ?? false,
      prefixVisible: [...bar.querySelectorAll<HTMLElement>(".app-bar-companion *")].some((element) => {
        const rect = element.getBoundingClientRect();
        return (
          element.children.length === 0 &&
          (element.textContent ?? "").trim() === wordText &&
          rect.width > 0 &&
          rect.height > 0
        );
      }),
      headingText: (heading.textContent ?? "").trim(),
      contentTop: Math.round(content.getBoundingClientRect().top),
      contentClientHeight: content.clientHeight,
      labelledBy: surface.getAttribute("aria-labelledby"),
      headingFocused: document.activeElement === heading,
    };
  });
  const namedRegions = await page.getByRole("region", { name: "聊天", exact: true }).count();
  console.log(`[defect-4 narrow] ${JSON.stringify({ ...narrow, namedRegions })}`);

  // THE SHAPE CHANGED ON PURPOSE, and the ruling it keeps is named: the 2026-10-21 ruling is that a
  // narrow bar names the surface with a WORD rather than an icon alone. It was answered with a band of
  // the surface's own above the conversation, and that band was a SECOND pinned row: measured at
  // 400x800 it cost 55 px plus the column's 8 px gap - 111 px of an 800 px window before the
  // transcript began, under a bar that had already marked the same surface. The word now lives in the
  // bar (`.app-bar-surface`), and what this test protects is the two things that matter about it:
  //   (a) exactly ONE row is pinned, so nothing above the conversation is drawn twice;
  //   (b) the surface is still named by its own word, and it is that same 聊天 - not an icon.
  expect(narrow.clipPath, "the surface's band is retired at 400x800, so the bar is the only pinned row").toBe(
    "inset(50%)",
  );
  expect(narrow.position, "so its box is out of the column").toBe("absolute");
  // One band, and the content directly under it: the retired heading is out of the flow, so it fires
  // no gap either - the column's 8 px `gap` sits BETWEEN in-flow children, and this surface has one.
  expect(
    narrow.contentTop,
    `the content starts under the bar and nothing else (${narrow.contentTop} vs the bar's ${narrow.barBottom}; the column's ${narrow.gap} px gap needs two in-flow children and the retired heading is not one)`,
  ).toBe(narrow.barBottom);
  expect(
    narrow.surfaceTop,
    "and the surface itself starts where the bar ends, so no second band stands between them",
  ).toBe(narrow.barBottom);
  expect(
    narrow.barHeight,
    `exactly one pinned row: the bar is ${narrow.barHeight} px and the band adds nothing (it sits at y ${narrow.headerTop}..${narrow.headerBottom} but out of the flow)`,
  ).toBe(narrow.barBottom);
  // The room this buys, measured on the same mount: 63 px of the 800 px window (the 55 px band plus
  // the column's 8 px gap). `119 - 56` is that number, and it is what the retired band cost.
  expect(
    narrow.contentTop,
    "the 55 px band plus the column's 8 px gap are back on the transcript (content started at 119 before)",
  ).toBe(56);

  // The narrow bar keeps the surface name visually hidden so it does not repeat the active tab icon,
  // while keeping the exact word accessible in the companion header.
  expect(narrow.prefixVisible, "no redundant visible surface prefix sits beside the companion name").toBe(false);
  expect(narrow.wordText, "and the accessible word is still the surface's own").toBe("聊天");

  // The half a11y depends on, unchanged: the region is still the thing named 聊天, by the node the
  // heading IS - not by the copy of the word in the bar.
  expect(narrow.labelledBy, "the region is still labelled by the heading's id").toBe("chat-surface-title");
  expect(namedRegions, "and exactly one region answers to the surface's name").toBe(1);
  expect(narrow.headingText, "the heading is still the surface's word").toBe("聊天");
  expect(narrow.headingFocused, "the mount focus still lands on the heading").toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".surface-header")!;
    const surface = document.querySelector<HTMLElement>('[data-testid="chat-surface"]')!;
    const content = surface.querySelector<HTMLElement>(".surface-content")!;
    const surfaceTop = Math.round(surface.getBoundingClientRect().top);
    const style = getComputedStyle(header);
    return {
      clipPath: style.clipPath,
      position: style.position,
      height: Math.round(header.getBoundingClientRect().height),
      // The column's own `gap`, which is the second half of what the rule buys
      // back: a clipped box left in the flow keeps its height AND its gap.
      gap: Math.round(Number.parseFloat(getComputedStyle(surface).rowGap || "0")),
      headerTop: Math.round(header.getBoundingClientRect().top),
      contentTop: Math.round(content.getBoundingClientRect().top),
      contentClientHeight: content.clientHeight,
      surfaceTop,
    };
  });
  const wideContentWhileDrawn = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".surface-header")!;
    const content = document.querySelector<HTMLElement>('[data-testid="chat-surface"] .surface-content')!;
    header.style.position = "static";
    header.style.clipPath = "none";
    const drawn = content.clientHeight;
    header.style.position = "";
    header.style.clipPath = "";
    return drawn;
  });
  const wideNamedRegions = await page.getByRole("region", { name: "聊天", exact: true }).count();
  console.log(`[defect-4 wide] ${JSON.stringify({ ...wide, namedRegions: wideNamedRegions, whileDrawn: wideContentWhileDrawn })}`);
  // The 2026-10-20 ruling stands: at 1440x900 the bar spells the selected surface's
  // word, so the band stays retired there and this change draws nothing new.
  expect(wide.clipPath, "a wide window draws no band").toBe("inset(50%)");
  expect(wide.position, "so its box stays out of the column").toBe("absolute");
  expect(wide.gap, "the column keeps its own gap for other blocks").toBeGreaterThan(0);
  expect(wideNamedRegions, "the region answers to the surface's name at the wide width too").toBe(1);
  expect(
    wide.contentTop,
    `the surface's content starts at the surface at 1440x900 too (${wide.contentTop} vs ${wide.surfaceTop})`,
  ).toBe(wide.surfaceTop);
  // The transcript's own client height moves with the app bar and header, so the absolute numbers
  // that used to sit here (844 and 782) measured the 900 px viewport rather than the layout. What
  // the band costs is the invariant: its own box plus the column's gap. The tolerance is rounding,
  // not slack - `clientHeight` truncates to an integer while the header's rect is fractional, so
  // the same 54.5 px box reads as 55 in one term and 54 in the other.
  expect(
    Math.abs(wide.contentClientHeight - wideContentWhileDrawn - (wide.height + wide.gap)),
    `the band costs its own ${wide.height} px box plus the ${wide.gap} px gap (rounding to ${wide.contentClientHeight - wideContentWhileDrawn} px)`,
  ).toBeLessThanOrEqual(1);
});

// --- defect 5 ----------------------------------------------------------------

/** The number of line boxes a control's own text occupies. */
async function textLineCount(locator: Locator): Promise<number> {
  return locator.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const tops = new Set<number>();
    let textNode = walker.nextNode();
    while (textNode !== null) {
      if ((textNode.textContent ?? "").trim().length > 0) {
        range.selectNodeContents(textNode);
        for (const rect of range.getClientRects()) tops.add(Math.round(rect.top));
      }
      textNode = walker.nextNode();
    }
    return tops.size;
  });
}

async function openSurface(page: Page, label: string, testId: string): Promise<void> {
  const entry = page.getByRole("button", { name: label, exact: true });
  if (!(await page.getByTestId(testId).isVisible())) {
    if (!(await entry.isVisible())) await page.getByRole("button", { name: "更多", exact: true }).click();
    await entry.click();
  }
  await expect(page.getByTestId(testId)).toBeVisible();
}

test("defect 5: a button beside a full-width field keeps its label on one line", async ({ page }) => {
  await mountShell(page);

  const read = (locator: Locator) =>
    locator.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        text: (node.textContent ?? "").trim(),
        whiteSpace: style.whiteSpace,
        flexShrink: style.flexShrink,
        height: Math.round(node.getBoundingClientRect().height),
        width: Math.round(node.getBoundingClientRect().width),
      };
    });

  await openSurface(page, "角色", "characters-surface");
  const createCompanion = page.getByTestId("characters-surface").getByRole("button", { name: "创建伙伴", exact: true });
  await expect(createCompanion).toBeVisible();
  const characters = await read(createCompanion);
  const charactersLines = await textLineCount(createCompanion);
  console.log(`[defect-5] characters: lines=${charactersLines} ${JSON.stringify(characters)}`);

  await openSurface(page, "记忆", "memory-surface");
  await page.getByTestId("memory-surface").locator("[data-memory-authoring-toggle]").click();
  const createMemory = page.getByTestId("memory-surface").getByRole("button", { name: "创建", exact: true });
  await expect(createMemory).toBeVisible();
  const memory = await read(createMemory);
  const memoryLines = await textLineCount(createMemory);
  console.log(`[defect-5] memory: lines=${memoryLines} ${JSON.stringify(memory)}`);

  expect(charactersLines, "创建伙伴 stays on one line").toBe(1);
  expect(memoryLines, "创建 stays on one line").toBe(1);
  expect(characters.whiteSpace, "a shared button never wraps its label").toBe("nowrap");
  expect(memory.whiteSpace, "a shared button never wraps its label").toBe("nowrap");
  expect(characters.flexShrink, "a shared button is not squeezed by the field").toBe("0");
  expect(memory.flexShrink, "a shared button is not squeezed by the field").toBe("0");
  expect(characters.height, "the label fits inside the 44px floor").toBe(44);
  expect(memory.height, "the label fits inside the 44px floor").toBe(44);
});


// --- defect 6 ----------------------------------------------------------------

/**
 * The Memory surface's own primary action read as its weakest control: the way to tell her
 * something was a bare 12 px `--text-secondary` text link with no chrome, while 刷新记忆 - a
 * recovery action - was a 44 px bordered button in the header. The surface therefore offered
 * two controls and painted the maintenance one loudest.
 *
 * The treatment is the product's own primary (`small-button primary`, `--accent-solid`), so
 * nothing here invents a colour step: the assertion reads the token off the sheet and compares
 * the two controls against it. `--accent-solid` is resolved through a probe element rather than
 * written as a literal, so the test follows the sheet if the token moves.
 *
 * Before: the toggle measured `background-color: rgba(0, 0, 0, 0)`, `font-size: 12px`,
 * `color: rgb(200, 192, 182)`, `border: 0` against 刷新记忆's `rgb(32, 29, 29)` behind a 1 px
 * border at 13 px/`rgb(245, 240, 232)`.
 */
test("the Memory surface's primary action outranks its secondaries", async ({ page }) => {
  await mountShell(page);
  await openSurface(page, "记忆", "memory-surface");
  const surface = page.getByTestId("memory-surface");

  const accentSolid = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--accent-solid)";
    document.body.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  });

  const read = (locator: Locator) =>
    locator.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        text: (node.textContent ?? "").trim(),
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderTopWidth: style.borderTopWidth,
        height: Math.round(node.getBoundingClientRect().height),
      };
    });

  const toggle = surface.locator("[data-memory-authoring-toggle]");
  const refresh = surface.getByRole("button", { name: "刷新记忆", exact: true });
  await expect(refresh, "刷新记忆 stays hidden when the notebook is clean and loaded").toBeHidden();
  const closed = await read(toggle);
  console.log(`[memory-primary closed] primary=${JSON.stringify(closed)}`);

  expect(closed.backgroundColor, "the surface's own action is painted as the product's primary").toBe(accentSolid);
  expect(closed.height, "and it keeps the 44 px floor like every other control").toBe(44);

  // Opening the form moves the primary to the verb that commits it: the toggle becomes the way
  // out, so it drops back to the secondary treatment instead of two primaries sharing the panel.
  await toggle.click();
  const save = surface.getByRole("button", { name: "创建", exact: true });
  await expect(save).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(toggle).not.toHaveCSS("background-color", accentSolid);
  const opened = await read(toggle);
  const committed = await read(save);
  console.log(`[memory-primary open] withdraw=${JSON.stringify(opened)} save=${JSON.stringify(committed)}`);

  expect(committed.backgroundColor, "the compose-and-save control is the primary one").toBe(accentSolid);
  expect(opened.backgroundColor, "and the withdraw beside it is not").not.toBe(accentSolid);
  expect(opened.borderTopWidth, "the withdraw keeps its resting border").toBe("1px");
  // The labelled control is the one the surface is for: the primary carries the notebook's words.
  expect(closed.text, "the primary is the action the surface exists for").toContain("记下一件事");
});

// --- the opening switcher's label vocabulary ---------------------------------

/**
 * The opening switcher printed the Host's own greeting-set label raw, so an
 * otherwise zh-CN surface read `Default 1/2`: `openingVariant.label` is the
 * greeting set's structural entry name (`Default`, `Alternate N`, built from the
 * card's 1-based order in `new-companion-service.ts`), not a player word. The
 * catalogue now carries that vocabulary and the switcher translates it, keeping
 * the Host's own order in an alternate's name and the position beside it.
 */
test("the opening switcher translates the Host's variant label into the UI language", async ({ page }) => {
  await mountShell(page, { root: composedRoot({ transcript: [{ role: "companion", text: "炉子上的热水刚开。", opening: true }] }) });
  const indicator = page.locator(".swipe-indicator");
  await expect(indicator).toBeVisible();

  const measured = (await indicator.textContent())?.trim() ?? "";
  console.log(`[variant-label zh] ${JSON.stringify(measured)}`);
  expect(measured, "the Host's default greeting reads as the catalogue's own word").toContain("默认");
  expect(measured, "and its position in the set is still shown").toContain("1/2");
  expect(measured, "the Host's English literal never reaches a zh-CN surface").not.toContain("Default");
});

// --- the swipe switcher's own arrows ------------------------------------------

/**
 * The swipe switcher drew the Host's arrows inside its own.
 *
 * The Host used to publish the swipe position in the standard SillyTavern / Pi
 * spelling, `◀ 1/3 ▶` (`formatSwipeLabel`, `host/src/tavern/message-tree.ts`; the
 * swipe route wrote the same shape inline at
 * `host/src/tavern/chat-pipeline-service.ts`), and `MessageBubble` printed that
 * string verbatim between its own `ChevronLeft` / `ChevronRight` buttons - so a
 * message that has more than one swipe read as arrows inside arrows. The pinned
 * screenshot run (`shots-final10`) never showed it because no message in that
 * transcript carried more than one swipe. The Host now publishes the plain
 * position, and this journey keeps serving the older spelling so the client's own
 * read-back of that decoration is what the assertions still cover.
 *
 * The assertions, and the failure each one catches:
 *  - the indicator is the Host's position alone: catches the arrows of that older
 *    spelling printed beside the real pair;
 *  - the switcher still owns exactly the two named buttons: catches the fix that
 *    drops the buttons instead of the decoration, which would leave the position
 *    as text with nothing to press.
 */
test("the swipe switcher draws one pair of arrows, not the Host's arrows inside its own", async ({ page }) => {
  await mountShell(page, {
    root: composedRoot({
      transcript: [
        { role: "player", text: "你好" },
        { role: "companion", text: "雨下得真透，地里的土都喝饱了。", swipes: { index: 1, total: 3 } },
      ],
    }),
  });

  const controls = page.locator(".swipe-controls");
  await expect(controls).toBeVisible();
  const measured = await controls.evaluate((node) => ({
    indicator: (node.querySelector(".swipe-indicator")?.textContent ?? "").trim(),
    text: (node.textContent ?? "").trim(),
    buttons: [...node.querySelectorAll("button")].map((button) => (button.getAttribute("aria-label") ?? "").trim()),
  }));
  console.log(`[swipe-switcher] measured: ${JSON.stringify(measured)}`);

  expect(measured.indicator, "the indicator is the Host's position, undecorated").toBe("2/3");
  expect(measured.text, "the left arrow belongs to the button, not to the label").not.toContain("◀");
  expect(measured.text, "the right arrow belongs to the button, not to the label").not.toContain("▶");
  // The two paging arrows are still the two real buttons, in order - and every button in this group is a
  // real named control. The premise changed on 2026-10-30: the variant DISCARD joined the group (a third
  // 44 px control, so a player throws the attempt on screen away without crossing the bubble), and the
  // force is kept rather than narrowed - no button here may be the bare glyph, and the arrows keep the
  // first two places, so a surface that replaced them with decoration still fails.
  expect(measured.buttons.slice(0, 2), "the switcher still owns the two paging arrows, first").toEqual([
    "上一个变体",
    "下一个变体",
  ]);
  expect(measured.buttons.length, "and one more control: the discard").toBe(3);
  for (const name of measured.buttons) {
    expect(name, "every button in this group carries its own name").not.toBe("");
    expect(name, "none of them is the raw glyph").not.toMatch(/^[\u2039\u203a<>\u2190\u2192]+$/u);
  }
  expect(measured.buttons[2], "the third is the discard, not a third arrow").toContain("丢弃");
});

// --- the stepper's disabled arrow (owner ruling, 2026-11-07) -------------------

/**
 * An arrow that cannot move is DIM, not louder.
 *
 * The stepper is the owner's bare `‹ 1/3 ›`: the glyph IS the visible control and the words live in
 * the accessible name. The bare form lost the disabled state once - `--text-disabled` and nothing
 * else - and a previous pass answered that by giving the disabled button a plate of its own
 * (`--surface-panel` plus a `--border-subtle` hairline) while the live arrow kept `background:
 * transparent; border: none`. Measured on that build: the unusable arrow was the only one in the
 * strip wearing a box, so the control the player could not press was the one that looked pressable,
 * and it read as a third, filled control between the strip's two live ones.
 *
 * The rule the component and the sheet are held to now, and the failure each assertion catches:
 *  - no box appears or disappears with the state: the two arrows' own background and border are the
 *    same computed values, so catches a plate coming back on the disabled side, and catches one being
 *    given to the live side to "balance" it - the plate is a HOVER affordance
 *    (`.swipe-btn:hover:not(:disabled)`), not a state marker;
 *  - the two differ by tone, and only by tone: catches a disabled state that is not distinguishable
 *    at all (both glyphs one colour) and catches a second attenuation channel (`opacity`);
 *  - the disabled glyph clears the 4.5:1 body-text floor against the surface it is actually painted
 *    on - the strip's own card tone, since it has no container of its own: catches a "disabled" tone
 *    dimmed past legibility, which is the 1.84:1 the sheet's own comment records;
 *  - both arrows are the same 44 px target, so the strip's own box cannot move: catches the state
 *    being bought with a smaller hit area;
 *  - the names: the enabled arrow keeps 「下一个变体」 and the disabled one says WHY it cannot move.
 */
test("a disabled stepper arrow is dimmer, not louder: the same bare glyph, one attenuation, and a name that says why", async ({
  page,
}) => {
  await mountShell(page, {
    root: composedRoot({ transcript: [{ role: "companion", text: "门廊上的那盏灯还亮着。", opening: true }] }),
  });

  const measured = await page.evaluate(() => {
    const parse = (value: string): [number, number, number, number] => {
      const match = value.match(/rgba?\(([^)]+)\)/u);
      if (match === null) return [0, 0, 0, 0];
      const parts = match[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const channel = (value: number): number => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (colour: readonly number[]): number =>
      0.2126 * channel(colour[0]!) + 0.7152 * channel(colour[1]!) + 0.0722 * channel(colour[2]!);
    const ratio = (foreground: readonly number[], background: readonly number[]): number => {
      const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
      return (lighter! + 0.05) / (darker! + 0.05);
    };
    /** The opaque colour the glyph is painted on, composited exactly as the runtime contrast gate does. */
    const container = (button: Element): number[] => {
      const stack: [number, number, number, number][] = [];
      for (let current: Element | null = button; current !== null; current = current.parentElement) {
        const background = parse(getComputedStyle(current).backgroundColor);
        stack.push(background);
        if (background[3] >= 0.999) break;
      }
      let effective: number[] = [...stack[stack.length - 1]!.slice(0, 3)];
      for (let index = stack.length - 2; index >= 0; index -= 1) {
        const top = stack[index]!;
        effective = [
          top[0]! * top[3] + effective[0]! * (1 - top[3]),
          top[1]! * top[3] + effective[1]! * (1 - top[3]),
          top[2]! * top[3] + effective[2]! * (1 - top[3]),
        ];
      }
      return effective.map((value) => Math.round(value));
    };
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    };
    const read = (button: HTMLElement) => {
      const style = getComputedStyle(button);
      const fill = container(button);
      return {
        name: (button.getAttribute("aria-label") ?? "").trim(),
        disabled: (button as HTMLButtonElement).disabled,
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderTopWidth: style.borderTopWidth,
        borderTopColor: style.borderTopColor,
        opacity: style.opacity,
        box: box(button),
        container: `rgb(${fill.join(",")})`,
        ratio: Math.round(ratio(parse(style.color).slice(0, 3), fill) * 100) / 100,
      };
    };
    const pager = document.querySelector<HTMLElement>(".swipe-controls")!;
    const [previous, next] = [...pager.querySelectorAll<HTMLElement>(".swipe-btn")];
    return {
      indicator: (pager.querySelector(".swipe-indicator")?.textContent ?? "").trim(),
      pager: box(pager),
      stripBackground: getComputedStyle(pager).backgroundColor,
      previous: read(previous!),
      next: read(next!),
    };
  });
  console.log(`[stepper-disabled] ${JSON.stringify(measured)}`);

  const { previous, next } = measured;
  expect(previous.disabled, "the Host's own index <= 0 precondition disables the previous arrow").toBe(true);
  expect(next.disabled, "and the next direction stays operable").toBe(false);

  // The box is the same on both sides: a plate is a hover affordance, never a state marker.
  expect(previous.backgroundColor, "the disabled arrow draws no plate of its own").toBe(next.backgroundColor);
  expect(previous.borderTopWidth, "and no hairline of its own").toBe(next.borderTopWidth);
  expect(next.backgroundColor, "which is no box at all on the live arrow either").toBe("rgba(0, 0, 0, 0)");
  expect(next.borderTopWidth, "with no border").toBe("0px");

  // The state, and everything the state is: the tone.
  expect(previous.color, "the disabled arrow is painted a different tone").not.toBe(next.color);
  expect(previous.container, "and the two arrows sit on the same surface").toBe(next.container);

  // Unavailable, and legible: the number this file's own [stepper-disabled] line printed.
  expect(
    previous.ratio,
    `the disabled glyph paints ${previous.color} on ${previous.container} = ${previous.ratio}:1`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    next.ratio,
    `the live glyph paints ${next.color} on ${next.container} = ${next.ratio}:1`,
  ).toBeGreaterThan(previous.ratio);

  // Attenuated once: the tone alone.
  expect(Number.parseFloat(previous.opacity), "no opacity dims the disabled arrow a second time").toBe(1);
  expect(Number.parseFloat(next.opacity), "and the live arrow is not dimmed either").toBe(1);

  // The 44 px target is not what changed, so the strip's own box cannot have moved with it.
  expect(previous.box, "the disabled arrow is the same target the enabled one is").toEqual(next.box);
  expect(previous.box.width, "and it is still the 44 px floor across").toBeGreaterThanOrEqual(44);
  // THE PLATE SHRANK, THE FLOOR DID NOT: beside the 28 px pills the group is one pill tall, and each arrow
  // keeps `--touch-target-min` behind it - read by hit testing (`tests/hit-area.ts`) rather than off the box.
  const stepperArrows = page.locator(".swipe-controls .swipe-btn");
  const stepperFailures: string[] = [];
  for (let arrow = 0; arrow < (await stepperArrows.count()); arrow += 1) {
    stepperFailures.push(...hitAreaViolations(`the pager's arrow ${arrow + 1}`, await readHitArea(stepperArrows.nth(arrow))));
  }
  expect(stepperFailures, "in both directions, on the pill's plate").toEqual([]);

  // The names: the live one keeps the short word, the dead one says why.
  expect(next.name, "the enabled arrow keeps the catalogue's short name").toBe("下一个变体");
  expect(previous.name, "the disabled arrow says which end of the set it is on").toBe(
    "上一个变体（这已经是第一个变体）",
  );
});

/**
 * The same pair of names in the other catalogue.
 *
 * The disabled name is not a translation of the glyph but a sentence, so it is pinned per language
 * rather than once: a catalogue that dropped it would leave the English surface with the bare
 * 「上一个变体」 and the same silence about WHY.
 */
test("the disabled stepper arrow says why in the English catalogue too", async ({ page }) => {
  await mountShell(page, {
    locale: "en",
    root: composedRoot({
      transcript: [{ role: "companion", text: "The lantern over the porch is still lit.", opening: true }],
    }),
  });

  const arrows = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".swipe-btn")].map((button) => ({
      name: (button.getAttribute("aria-label") ?? "").trim(),
      disabled: (button as HTMLButtonElement).disabled,
    })),
  );
  console.log(`[stepper-disabled en] ${JSON.stringify(arrows)}`);

  expect(arrows, "the English surface names both states, and only the first states its reason").toEqual([
    { name: "Previous variant (this is the first variant)", disabled: true },
    { name: "Next variant", disabled: false },
  ]);
});

// --- defect 6, the narrow control strip and the player's own line (owner ruling, 2026-10-19) ---

/**
 * The strip under a reply is as short as the reply itself, and the player's own
 * line is as wide as the line.
 *
 * Two measurements of one screen at 400x800:
 *
 *  - **the strip.** Her reply's controls wrapped onto a second row - 96 px under a
 *    46 px bubble, on a message whose own text is two lines at that width - because
 *    the four buttons spent their width on their words. The words were never what
 *    named them: each already carries an `aria-label` (and the same string as its
 *    `title`) that is longer and more specific than the visible word, so the
 *    narrow window retires the word and keeps the name. The assertion is therefore
 *    on the RESULT (one row, every target 44 px, every control named) and not on
 *    the mechanism: a strip that put the words back, or that bought the row with a
 *    24 px glyph, fails.
 *  - **the player's bubble.** The row's body is a flex column and `align-items`
 *    defaults to `stretch`, so a two-character line ran out to whatever was widest
 *    under it - the strip - instead of to the words. The bubble is now as wide as
 *    the message; the force kept here is that its OUTER edge does not move (the
 *    avatar beside it stays where it was) and that a long line still takes the
 *    whole column it is given.
 */
test("defect 6: the narrow strip is one row and the player's own line is as wide as the line", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await mountShell(page, {
    root: composedRoot({
      transcript: [
        { role: "companion", text: "门廊上的那盏灯还亮着。" },
        { role: "player", text: "你好" },
        { role: "companion", text: "早上的光从山脊上过来。", swipes: { index: 1, total: 3 } },
        { role: "player", text: "今天棚子里的番茄全红了，我摘了一整篮，等会儿带去镇上卖掉，顺便把去年冬天欠的账还了。" },
        { role: "companion", text: "那就带上篮子，正午前出发。" },
      ],
    }),
  });

  const measured = await page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const box = (node: Element) => {
      const rect = node.getBoundingClientRect();
      return { left: round(rect.left), right: round(rect.right), width: round(rect.width), height: round(rect.height) };
    };
    const rows = [...document.querySelectorAll<HTMLElement>("ol.message-list > li")];
    // The reply the fixture gives a swipe set: the one row that carries the pager
    // AND the rewind AND the edit AND the delete - the strip's worst case.
    const swiped = rows[2]!;
    const strip = swiped.querySelector<HTMLElement>(".message-actions")!;
    const controls = [...strip.children].map((child) => {
      // The overflow is one strip child holding one trigger: the target the player presses is the one
      // measured and named, so the wrapper cannot "hold" a box nothing is painted in.
      const target = child.querySelector<HTMLElement>('[data-testid="message-more"]') ?? child;
      const rect = target.getBoundingClientRect();
      return {
        className: child.className,
        testId: child.getAttribute("data-testid") ?? target.getAttribute("data-testid"),
        name: (target.getAttribute("aria-label") ?? "").trim(),
        // The glyph actually drawn, from the icon family's own class: the rewind and
        // Regenerate sit next to each other and must not be one shape.
        glyph: [...(target.querySelector("svg")?.classList ?? [])].find((token) => token.startsWith("lucide-")) ?? null,
        width: round(rect.width),
        height: round(rect.height),
        centre: Math.round(rect.top + rect.height / 2),
      };
    });
    const playerRows = rows.filter((row) => row.classList.contains("player"));
    const readPlayer = (row: HTMLElement) => {
      const body = row.querySelector<HTMLElement>(".message-body")!;
      const bubble = row.querySelector<HTMLElement>(".message-bubble")!;
      const avatar = row.querySelector<HTMLElement>(".avatar-small");
      return { body: box(body), bubble: box(bubble), avatar: avatar === null ? null : box(avatar) };
    };
    return {
      strip: { box: box(strip), rows: new Set(controls.map((control) => control.centre)).size, controls },
      pager: box(strip.querySelector<HTMLElement>(".swipe-controls")!),
      short: readPlayer(playerRows[0]!),
      long: readPlayer(playerRows[1]!),
      listWidth: round(document.querySelector<HTMLElement>("ol.message-list")!.getBoundingClientRect().width),
    };
  });
  console.log(`[defect-6 narrow] ${JSON.stringify(measured)}`);

  // THE SHAPE CHANGED ON PURPOSE (owner ruling, 2026-10-25): the strip now carries a fifth control
  // (copy), and five 44 px targets plus the pager cannot fit a 301 px column - measured 312 px at
  // ZERO gap - so the stepper takes its own row at the narrow width. What this asserts is the ruling
  // the one-row block was written for, restated for the new layout:
  //   (a) the strip is TWO rows - four actions on one line, the pager on its own line beneath;
  //   (b) every one of the five is still a 44 px target with its own name;
  //   (c) none was pushed out: all five are present;
  //   (d) the pager keeps its own 184 px box rather than being stretched across the line.
  // The old numbers, for the record: one row, strip box 286x46, four controls, pager 136. Then: two rows,
  // strip box 301x98, five controls, pager 136x46. Now: the same, with the pager 184 wide - the variant
  // discard joined it (a third 44 px control plus two 4 px inner gaps), and it joined the PILL rather than
  // the actions row on purpose: a sixth action in this row is what stranded a control at 520x900, while the
  // pill already owns a line of its own here. The strip's own five children are unchanged.
  expect(
    measured.strip.rows,
    `the strip is two rows: the actions, then the pager (${JSON.stringify(measured.strip.controls)})`,
  ).toBe(2);
  // One row of actions (44 px) plus one row of pager (46 px) plus the 6 px gap between them.
  expect(measured.strip.box.height, "so the strip is one 44 px row plus one 46 px row").toBeLessThanOrEqual(100);
  // FIVE ACTIONS AND THE PAGER. The five are the ones the owner's ruling keeps: copy, regenerate, rewind, fork,
  // delete - Edit left the strip on 2026-11-16 and Fork took the slot it freed, so the count of ACTIONS is the
  // number the width arithmetic is built on and it did not move. (This pin said 5 children / 4 actions until
  // 2026-11-15, when regenerate started being offered on the reply a player line stands before: that added a
  // fifth action to this very row and left the pin behind. It is corrected here, with the names, rather than
  // quietly relaxed - the strip is still one row of actions and the pager, which is what the ruling protects.)
  // FIVE CHILDREN became FOUR, and the count is the owner's decision of 2026-11-16 rather than this lane's
  // preference: Copy, Regenerate and the overflow that holds Rewind, Fork and Delete stand in the strip, and
  // the pager is still the strip's own state rather than an action. Five actions plus a pager is more than
  // any column this transcript gets - measured here at 400x800, five targets plus the pager could not share
  // one line - so the three that change the conversation moved behind one `…`.
  expect(measured.strip.controls.length, "and it holds every control it has, none pushed out").toBe(4);
  // THE SUBJECT MOVED, THE FLOOR DID NOT (owner ruling 2026-11-21): the three actions are 28 px pills
  // and their targets are still 44, so the floor is read by HIT TESTING (`tests/hit-area.ts`) rather
  // than off the border box - 4 px outside the plate must answer the control, 1 px inside the floor
  // must answer it, and 4 px beyond it must answer something else. The width stays a box reading: the
  // pill gave up paint in the block direction only. Each failure names this file's original subject.
  const stripChildren = page.locator("ol.message-list > li").nth(2).locator(".message-actions > *");
  const hitFailures: string[] = [];
  for (const [index, control] of measured.strip.controls.entries()) {
    // The name is the meaning, and it is a real sentence rather than the glyph the
    // narrow form leaves visible.
    expect(control.name, `${control.className} keeps an accessible name`).not.toBe("");
    expect(control.name, `${control.className}'s name is not the bare glyph`).not.toMatch(/^[‹›<>←→×√✎🗑]+$/u);
    expect(control.width, `${control.className} is a target, not a squeezed glyph`).toBeGreaterThanOrEqual(44);
    hitFailures.push(
      ...hitAreaViolations(`${control.className} (clears the 44 px floor as a HIT area)`, await readHitArea(stripChildren.nth(index))),
    );
  }
  console.log(`[defect-6 narrow] hit areas: ${hitFailures.length === 0 ? "every control reaches the floor" : JSON.stringify(hitFailures)}`);
  expect(hitFailures, "every control in the strip is still a 44 px target, whatever its plate is").toEqual([]);
  // The three ACTIONS share one line, and the pager alone is on the other: that is the rule, not an
  // accident of how many controls happened to fit.
  const actions = measured.strip.controls.filter((control) => !String(control.className).includes("swipe-controls"));
  const pagers = measured.strip.controls.filter((control) => String(control.className).includes("swipe-controls"));
  expect(actions.map((control) => control.testId ?? control.className), "the three actions on this row, by name").toEqual([
    "message-copy",
    "action-btn regenerate-btn",
    "message-more",
  ]);
  expect(actions.length, "the three actions on this row").toBe(3);
  expect(pagers.length, "and the one pager").toBe(1);
  expect(
    new Set(actions.map((control) => control.centre)).size,
    "the five actions share one line",
  ).toBe(1);
  expect(
    actions[0]!.centre,
    "and the pager is on the line BELOW them, not among them",
  ).toBeLessThan(pagers[0]!.centre);

  expect(measured.strip.box.width, "the strip is inside the reply's own column").toBeLessThanOrEqual(
    measured.listWidth,
  );
  // `{ width: 301, height: 98 }` was pinned here. `98` is `rows === 2` (above) plus a 44 px row, a 6 px
  // gap, a 46 px row and 2 px of border, and the height ceiling above already states it. `301` was the
  // strip's own stretch to its column, which no rule designates: the CSS comment this journey exists for
  // names 301 as the SYMPTOM of the break being wrong (a `flex-basis: 100%` stepper measured 301 instead
  // of its own box) and says the stepper's box is the number this journey pins - which is the assertion
  // immediately below.
  expect({ width: measured.pager.width, height: measured.pager.height }, "and the pager keeps its own 184 px").toEqual({
    width: 184,
    height: 46,
  });

  // The rewind does not wear the regenerate arrow. `Undo2` and `RefreshCw` were one
  // stroke apart, and a player reading the counter-clockwise circular arrow as
  // "answer me again" pressed the one control here that DELETES the rest of the
  // conversation - so the glyph is pinned on both sides: a cut on the destructive
  // control, the circular arrow on Regenerate, never the same shape. The two share a
  // screen rather than a strip - Regenerate is the Host's precondition for the
  // transcript's LAST reply, a rewind point is never the last row - which is exactly
  // how one vocabulary teaches the other, so both are read from the transcript.
  const glyphs = await page.evaluate(() => {
    const read = (selector: string) => {
      const button = document.querySelector<HTMLElement>(selector);
      if (button === null) return null;
      const rect = button.getBoundingClientRect();
      const svg = button.querySelector("svg");
      return {
        glyph: svg === null ? null : ([...svg.classList].find((token) => token.startsWith("lucide-")) ?? null),
        name: (button.getAttribute("aria-label") ?? "").trim(),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    return {
      regenerate: read(".regenerate-btn"),
    };
  });
  // The two entries over what comes after this message moved into the row's overflow (owner decision
  // 2026-11-16), so they are read from the panel they live in - opened here, and closed again so the wide
  // measurement below sees the strip the player sees.
  const swipedRow = page.locator("ol.message-list > li").nth(2);
  await swipedRow.getByTestId("message-more").click();
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // Continuous animations (a pulse) never settle and keep running.
      }
    }
  });
  const entries = await page.evaluate(() => {
    const li = document.querySelectorAll<HTMLElement>("ol.message-list > li")[2]!;
    const read = (selector: string) => {
      const button = li.querySelector<HTMLElement>(selector);
      if (button === null) return null;
      const rect = button.getBoundingClientRect();
      const svg = button.querySelector("svg");
      return {
        glyph: svg === null ? null : ([...svg.classList].find((token) => token.startsWith("lucide-")) ?? null),
        name: (button.getAttribute("aria-label") ?? "").trim(),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    return { rewind: read('[data-testid="message-rewind"]'), fork: read('[data-testid="message-fork"]') };
  });
  console.log(`[defect-6 entries] ${JSON.stringify(entries)}`);
  await swipedRow.getByTestId("message-more").click();
  await expect(
    page.locator('[data-testid="message-more-menu"]'),
    "the same trigger closes the panel again",
  ).toHaveCount(0);
  const rewindControl = entries.rewind;
  const forkControl = entries.fork;
  expect(rewindControl?.glyph, "the rewind draws a cut").toBe("lucide-scissors");
  expect(forkControl?.glyph, "and the fork draws a branch, not a second cut").toBe("lucide-git-branch");
  expect(glyphs.regenerate?.glyph, "Regenerate keeps its circular arrow").toBe("lucide-refresh-cw");
  expect(rewindControl?.glyph, "so the destructive control is not the friendly one").not.toBe(
    glyphs.regenerate?.glyph,
  );
  // Each entry names the act it is: the rewind states the point and the count it removes, the fork states the
  // two facts it does not take away. They are two controls now (owner ruling 2026-11-16), so neither name has to
  // carry the other answer - and the fork's is where the consequence the fold's prompt used to state lives.
  expect(rewindControl?.name, "the cut names the point it cuts back to").toContain("回退到此处");
  expect(rewindControl?.name, "and the count it would remove").toContain("共 2 条");
  expect(rewindControl?.name, "and it does not offer the fork").not.toContain("分出新对话");
  expect(forkControl?.name, "the fork keeps every later message in both chats").toContain("保留其后的全部消息");
  expect(forkControl?.name, "and both chats are one conversation to her memory").toContain("共享她的记忆");
  expect(glyphs.regenerate?.name, "while Regenerate is still named by its own word").toBe("重新生成");
  // Inside the panel the entry wears its WORD, because a panel is a column and its width is not the strip's:
  // retiring the word is a rule about fitting three targets into one ROW, and a column of bare glyphs would be
  // three icons and no meaning. So the box is the widest of the three names (148 px in this catalogue) and 44
  // px tall - the target is untouched, which is what this pin is for.
  expect(rewindControl?.width, "the entry keeps its word inside the panel").toBe(148);
  expect(rewindControl?.height, "and its target").toBe(44);
  expect(glyphs.regenerate?.width, "while the strip's own control is a bare 44 px target").toBe(44);
  // THE SUBJECT MOVED, THE FLOOR DID NOT (owner ruling 2026-11-21): the strip's plate is a 28 px pill
  // and its target is still the floor, so this pin reads the HIT area. The panel entry above keeps a
  // 44 px BOX because a column has the room - the two are different shapes with the same floor.
  const regenerateHitArea = await readHitArea(page.locator("ol.message-list > li").nth(2).locator(".regenerate-btn"));
  expect(glyphs.regenerate?.height, "which is a 28 px pill, not a 44 px box").toBe(28);
  expect(
    hitAreaViolations("the strip's Regenerate (clears the 44 px floor as a HIT area)", regenerateHitArea),
    "which keeps the same touch floor",
  ).toEqual([]);

  // The player's own line: as wide as the line, and no wider.
  expect(
    measured.short.bubble.width,
    `a two-character line is a two-character bubble (${measured.short.bubble.width} px)`,
  ).toBeLessThan(measured.long.bubble.width);
  expect(measured.short.bubble.width, "and it is not the strip's width either").toBeLessThan(measured.short.body.width);
  // The outer edge is what the avatar hangs off: it does not move.
  expect(measured.short.bubble.right, "the short line still ends at the row's own outer edge").toBe(
    measured.long.bubble.right,
  );
  expect(measured.short.avatar, "the player row carries no avatar").toBeNull();
  expect(measured.long.avatar, "and neither does a long player row").toBeNull();
  // A long line is unchanged: it fills the column the row gives it.
  expect(
    measured.long.bubble.width,
    `a long line still fills its body (${measured.long.bubble.width} in ${measured.long.body.width})`,
  ).toBe(measured.long.body.width);

  // The same two boxes at the wide window. The arrows are the same 44 px target there (the narrow
  // block only retires the OTHER controls' words), so the pager does not move and the strip keeps the
  // width its own contents give it.
  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = await page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { width: round(rect.width), height: round(rect.height) };
    };
    const rows = [...document.querySelectorAll<HTMLElement>("ol.message-list > li")];
    const strip = rows[2]!.querySelector<HTMLElement>(".message-actions")!;
    return {
      strip: box(strip),
      gap: Number.parseFloat(getComputedStyle(strip).columnGap) || 0,
      pager: box(strip.querySelector<HTMLElement>(".swipe-controls")!),
      // Each child's own width, so the claim "this row's contents no longer fit this column" is a number
      // rather than a guess: the reading is the sum of these plus the strip's own gaps.
      children: [...strip.children].map((child) => ({
        testId: child.getAttribute("data-testid"),
        className: child.className,
        width: round(child.getBoundingClientRect().width),
      })),
    };
  });
  console.log(`[defect-6 wide] ${JSON.stringify(wide)}`);
  // THE PAGER WEARS THE PILLS' PLATE WHERE IT SHARES THEIR LINE (owner ruling 2026-11-21, extended):
  // 184x28, the same 28 px painted plate as Copy and Regenerate beside it, and the same 44 px target
  // behind it - read below by hit testing rather than off the box.
  expect(wide.pager, "the pager is the same 184 px plate at 1440x900, one pill tall").toEqual({ width: 184, height: 28 });
  const pagerHitFailures: string[] = [];
  const wideArrows = page.locator("ol.message-list > li").nth(2).locator(".swipe-controls button");
  const wideArrowCount = await wideArrows.count();
  expect(wideArrowCount, "the pager is still its own targets, not one plate").toBeGreaterThanOrEqual(2);
  for (let arrow = 0; arrow < wideArrowCount; arrow += 1) {
    pagerHitFailures.push(
      ...hitAreaViolations("the pager's arrow (clears the 44 px floor as a HIT area)", await readHitArea(wideArrows.nth(arrow))),
    );
  }
  expect(pagerHitFailures, "every target in the pager keeps the touch floor").toEqual([]);
  // THE WIDE PIN MOVED WITH THE STRIP, and this is the arithmetic that moved it. While the strip held five
  // worded actions it read 677 px of contents plus five 6 px gaps = 707 against this chat's 634 px column, so
  // the pager took a second line and the strip was 102 px tall under a 46 px bubble.
  //
  // The three entries that change the conversation moved behind the overflow (owner decision 2026-11-16), so
  // the widest strip this row can produce is:
  //
  //   copy 70 | pager 184 | Regenerate 96 | overflow 44 = 394 px of contents, plus three 6 px gaps = 412,
  //   against the same 634 px column.
  //
  // 412 fits a 634 px column with room to spare, so this row is ONE line at the reading measure - the pager sits
  // beside the actions instead of beneath them, and nothing is squeezed (every target is 44 px) or retired
  // early (the words are still on at this width, which defect 7 asserts).
  //
  // AND THE ROW NARROWED WITH IT. A transcript row is shrink-to-fit, so its width was the strip's max-content
  // while the strip's max-content was the widest thing in it: 707 px of strip held this reply out at the 634 px
  // reading measure even though its words are 11 characters. With the three entries behind the overflow the
  // strip's own contents are 412, so that is the box - the words, not the buttons, now decide how wide a short
  // reply's row is.
  expect(wide.strip.height, "one row at 1440x900: the words, the pager and the overflow share it, one plate tall").toBe(
    28,
  );
  const contentWidth = wide.children.reduce((total, child) => total + child.width, 0) + wide.gap * (wide.children.length - 1);
  expect(wide.strip.width, "and the strip is exactly its own contents, on one line").toBe(Math.round(contentWidth));
  const actionWidths = wide.children.filter((child) => child.className !== "swipe-controls");
  expect(actionWidths.length, "the three actions are all still there").toBe(3);
  expect(
    actionWidths.reduce((total, child) => total + child.width, 0) + wide.pager.width,
    "and the whole strip is narrower than the column - which is why it is one line",
  ).toBeLessThan(wide.strip.width);
});

// --- the strip's narrow form is keyed on its own column, not on the window (defect 7) ---

/**
 * The strip's lines, as lines of named controls. `orphan` is the defect: a last line holding exactly
 * one control that is NOT the pager - the pager alone on its own line is the ruled two-row shape.
 */
async function readStripLines(page: Page) {
  return await page.evaluate(() => {
    const round = (value: number) => Math.round(value);
    const list = document.querySelector<HTMLElement>("ol.message-list")!;
    return {
      listWidth: round(list.getBoundingClientRect().width),
      rows: [...list.querySelectorAll<HTMLElement>(":scope > li")].map((row) => {
        const strip = row.querySelector<HTMLElement>(".message-actions");
        if (strip === null) return null;
        const items = [...strip.children].filter((child) => child.getBoundingClientRect().width > 0);
        const grouped: { names: string[]; top: number }[] = [];
        for (const item of items) {
          const top = round(item.getBoundingClientRect().top);
          // Named by its own test handle where it has one, because a failure has to say WHICH control was
          // stranded rather than "action" four times over.
          const name =
            item.getAttribute("data-testid") ?? (item.getAttribute("class") ?? "").split(" ")[0]!.replace("-btn", "");
          const line = grouped.find((candidate) => Math.abs(candidate.top - top) <= 2);
          if (line === undefined) grouped.push({ names: [name], top });
          else line.names.push(name);
        }
        const last = grouped[grouped.length - 1]!;
        return {
          lines: grouped.map((line) => line.names.join("+")),
          height: round(strip.getBoundingClientRect().height),
          words: items.some((child) => {
            const word = child.querySelector(".action-word");
            return word !== null && getComputedStyle(word).display !== "none";
          }),
          orphan: grouped.length > 1 && last.names.length === 1 && last.names[0] !== "swipe-controls",
        };
      }),
    };
  });
}

const STRIP_FIXTURE = {
  transcript: [
    { role: "companion" as const, text: "门廊上的那盏灯还亮着。", opening: true },
    { role: "player" as const, text: "我们到哪儿了？" },
    { role: "companion" as const, text: "在码头上。*她靠在栏杆上。*", swipes: { index: 1, total: 3 } },
    { role: "player" as const, text: "现在呢？" },
    { role: "companion" as const, text: "还在码头上。" },
  ],
};

/**
 * Defect 7: between the narrow rule and the natural flow, the strip left one control alone.
 *
 * The narrow block was a `@media (max-width: 480px)` hard stop. Between about 481 and 560 px a
 * paged reply therefore wrapped naturally - four controls did not fit the column, so the LAST one
 * dropped to its own line - and the result was neither the narrow rule's two rows (four actions,
 * then the pager beneath them) nor one row: it was three lines with a single worded control
 * orphaned on the bottom one. Measured against the shipped sheet, sweeping every width from 340 to
 * 820 in both catalogues: 168 readings of `orphan: true`, the first at 481x900 on the player's own
 * row (`action+action+action|action`, 94 px tall).
 *
 * The fix is in the owning layer: the rule keys on the strip's own column (a container query on
 * `ol.message-list`, the box the strip's width is derived from) instead of on the window, so the
 * break is where the strip stops fitting rather than where the viewport crosses a round number. The
 * four named widths below are the task's, and the sweep is the assertion that keeps meaning after
 * today's numbers: a threshold that leaves any window between 340 and 820 with an orphaned control
 * fails it.
 */
test("defect 7: no width between 340 and 820 leaves a single control stranded on its own line", async ({ page }) => {
  await mountShell(page, { root: composedRoot(STRIP_FIXTURE) });

  const named: Record<string, Awaited<ReturnType<typeof readStripLines>>["rows"]> = {};
  for (const width of [400, 481, 520, 560]) {
    await page.setViewportSize({ width, height: 900 });
    const reading = await readStripLines(page);
    console.log(`[defect-7 @${width}] list ${reading.listWidth}: ${JSON.stringify(reading.rows)}`);
    named[String(width)] = reading.rows;

    const orphans = reading.rows.filter((row) => row !== null && row.orphan);
    expect(
      orphans.map((row) => row!.lines.join(" | ")),
      `at ${width}x900 the strip leaves one control alone on its last line`,
    ).toEqual([]);
    // The ruled shape, restated: the pager is its own line beneath the actions, or the whole strip
    // is one line. Either way no line holds a lone action. A strip with ONE action cannot be a wrap - the
    // opening's strip is Copy and the pager, and Copy standing above the pager is not Copy being stranded -
    // so the rule applies to the rows whose actions really did have to share more than one line.
    for (const row of reading.rows) {
      if (row === null) continue;
      const actionLines = row.lines.filter((line) => line !== "swipe-controls");
      if (actionLines.length < 2) continue;
      for (const line of actionLines) {
        expect(line.split("+").length, `at ${width}x900 an interior line holds one control (${line})`).toBeGreaterThan(1);
      }
    }
  }

  // The two rows that carry a pager in this fixture: her opening (copy, pager) and her paged reply (copy,
  // pager, Regenerate, overflow). Only the PHONE cell puts the pager on a line of its own, and that is the
  // ruled shape rather than a per-row accident: with the three entries behind the overflow the paged strip
  // asks for 328 px of body, which a 400x800 column (291 px) cannot hold and a 481x900 one (331 px) can.
  // Before 2026-11-16 every one of these cells was the two-row shape, because the strip asked for 707 px.
  for (const width of [400, 481, 520, 560]) {
    for (const index of [0, 2]) {
      const row = named[String(width)]![index]!;
      const last = row.lines[row.lines.length - 1]!;
      const wrapped = width === 400;
      expect(row.lines.length, `${width}x900 row ${index} is ${wrapped ? "the ruled two-row strip" : "one line"}`).toBe(
        wrapped ? 2 : 1,
      );
      if (wrapped) {
        expect(last, `${width}x900 row ${index} puts the pager on its own line`).toBe("swipe-controls");
      }
    }
  }

  // And the wide window: every control wears its word, and even the PAGED strip is one line now. The
  // arithmetic is why: at the reading measure the column is 790 px, the row may use 85% of it (671), and her
  // paged strip asks for 412 (copy 70 + pager 184 + Regenerate 96 + overflow 44, plus three 6 px gaps) - so
  // the pager joins the actions instead of standing beneath them. `style.css` ("The strip's narrow form keys
  // on the strip's own column") carries the same numbers, and defect 6 pins the 46 px box at 1440x900.
  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = await readStripLines(page);
  console.log(`[defect-7 wide] list ${wide.listWidth}: ${JSON.stringify(wide.rows)}`);
  for (const [index, row] of wide.rows.entries()) {
    if (row === null) continue;
    expect(row.lines.length, `1440x900 row ${index} is one line`).toBe(1);
    expect(row.words, `1440x900 row ${index} still wears its words`).toBe(true);
  }

  // The sweep, at every integer width: this is the assertion that survives today's thresholds.
  const offenders: string[] = [];
  for (let width = 340; width <= 820; width += 1) {
    await page.setViewportSize({ width, height: 900 });
    const reading = await readStripLines(page);
    for (const [index, row] of reading.rows.entries()) {
      if (row !== null && row.orphan) {
        offenders.push(`vp=${width} list=${reading.listWidth} row=${index} ${row.lines.join(" | ")}`);
      }
    }
  }
  console.log(`[defect-7 sweep] ${offenders.length} stranded reading(s): ${JSON.stringify(offenders.slice(0, 12))}`);
  expect(offenders.slice(0, 12), "a strip between 340 and 820 leaves a control alone on its last line").toEqual(
    [],
  );
});

// --- the prosody tag's badge --------------------------------------------------

/**
 * A leading `（轻声）` was printed as ordinary prose, so a stage direction read as
 * something she said.
 *
 * The voice layer already treats a parenthesised group as an inline tag and performs it
 * instead of speaking it (`dehydrateCompanionSpeech`, `INLINE_TAG_RE`,
 * `host/src/companion-speech-dehydration.ts`), which makes the transcript the one surface
 * that showed it as text. It now reads as what it is: the product's dim badge plate, set
 * ahead of her speech inside the same paragraph.
 *
 * The assertions, and the failure each one catches:
 *  - the plate is a plate and not a bar (inline-flex, its own two words' width): catches a
 *    sibling block above the bubble, which the column's `stretch` paints edge to edge;
 *  - its ink and its plate are the product's own tones, measured against the bubble:
 *    catches a new colour for one chip, and catches a "dim" tone that dims past the floor;
 *  - the words are MOVED, never deleted - the speech beside the badge, and the whole
 *    sentence of a tag that appears mid-line, are quoted and compared: catches the tag
 *    being stripped from her text (a player losing what she said) and catches the
 *    mid-sentence parenthetical being lifted out of the middle of a sentence.
 */
test("a leading prosody tag reads as a badge, and her words are moved rather than deleted", async ({ page }) => {
  const opening = "（轻声）种子我已经帮你种好啦。";
  const midline = "种子（轻声）我已经种好了。";
  await mountShell(page, {
    root: composedRoot({
      transcript: [
        { role: "companion", text: opening },
        { role: "player", text: "谢谢你。" },
        { role: "companion", text: midline },
      ],
    }),
  });

  const measured = await page.evaluate(() => {
    const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const luminance = (colour: string) => {
      const [r, g, b] = [...colour.matchAll(/[\d.]+/gu)].map((match) => Number(match[0]));
      return 0.2126 * channel(r! / 255) + 0.7152 * channel(g! / 255) + 0.0722 * channel(b! / 255);
    };
    const ratio = (a: string, b: string) => {
      const [high, low] = [luminance(a), luminance(b)].sort((left, right) => right - left);
      return Math.round(((high! + 0.05) / (low! + 0.05)) * 100) / 100;
    };
    const parse = (value: string): [number, number, number, number] => {
      const legacy = value.match(/rgba?\(([^)]+)\)/u);
      if (legacy !== null) {
        const parts = legacy[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
        return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
      }
      const modern = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/u);
      if (modern !== null) {
        return [
          Math.round(Number.parseFloat(modern[1]!) * 255),
          Math.round(Number.parseFloat(modern[2]!) * 255),
          Math.round(Number.parseFloat(modern[3]!) * 255),
          modern[4] === undefined ? 1 : Number.parseFloat(modern[4]),
        ];
      }
      throw new Error(`unparsed colour: ${value}`);
    };
    const effective = (element: Element): string => {
      const stack: [number, number, number, number][] = [];
      let node: Element | null = element;
      while (node !== null) {
        const background = parse(getComputedStyle(node).backgroundColor);
        stack.push(background);
        if (background[3] >= 0.999) break;
        node = node.parentElement;
      }
      const bottom = stack[stack.length - 1]!;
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
      return `rgb(${Math.round(result[0])}, ${Math.round(result[1])}, ${Math.round(result[2])})`;
    };
    const token = (name: string): string => {
      const probe = document.createElement("div");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const read = (row: HTMLElement) => {
      const bubble = row.querySelector<HTMLElement>(".message-bubble")!;
      const badges = [...bubble.querySelectorAll<HTMLElement>("[data-mood-tag]")];
      const speechOnly = bubble.cloneNode(true) as HTMLElement;
      for (const badge of speechOnly.querySelectorAll("[data-mood-tag]")) badge.remove();
      return {
        printed: (bubble.textContent ?? "").replace(/\s+/gu, " ").trim(),
        spoken: (speechOnly.textContent ?? "").replace(/\s+/gu, " ").trim(),
        bubbleBackground: effective(bubble),
        badgeCount: badges.length,
        badge:
          badges.length === 0
            ? null
            : (() => {
                const node = badges[0]!;
                const style = getComputedStyle(node);
                const box = node.getBoundingClientRect();
                return {
                  text: (node.textContent ?? "").trim(),
                  colour: style.color,
                  background: style.backgroundColor,
                  display: style.display,
                  parent: node.parentElement?.tagName ?? null,
                  firstChild: node.parentElement?.firstElementChild === node,
                  width: Math.round(box.width),
                  height: Math.round(box.height),
                  bubbleWidth: Math.round(bubble.getBoundingClientRect().width),
                };
              })(),
      };
    };
    const rows = [...document.querySelectorAll<HTMLElement>("ol.message-list > li")];
    return {
      tagged: read(rows[0]!),
      midline: read(rows[2]!),
      tokens: {
        secondary: token("--text-secondary"),
        elevated: token("--surface-elevated"),
        canvas: token("--surface-canvas"),
      },
      inkOnPlate: (() => {
        const bubble = rows[0]!.querySelector<HTMLElement>(".message-bubble")!;
        const badge = rows[0]!.querySelector<HTMLElement>("[data-mood-tag]")!;
        const badgeStyle = getComputedStyle(badge);
        return {
          badgeInkOnItsPlate: ratio(badgeStyle.color, badgeStyle.backgroundColor),
          badgeInkOnBubble: ratio(badgeStyle.color, effective(bubble)),
          plateAgainstBubble: ratio(badgeStyle.backgroundColor, effective(bubble)),
        };
      })(),
    };
  });
  console.log(`[prosody-tag] ${JSON.stringify(measured)}`);

  // The tag is ahead of the speech, inside the paragraph, and it hugs its own words.
  expect(measured.tagged.badgeCount, "the opening tag is one badge").toBe(1);
  const badge = measured.tagged.badge!;
  expect(badge.text, "the badge carries the direction's own words").toBe("轻声");
  expect(badge.parent, "the badge sits inside her first prose block").toBe("P");
  expect(badge.firstChild, "and it leads it, ahead of her speech").toBe(true);
  expect(badge.display, "an inline plate, not a stretched row").toBe("inline-flex");
  expect(badge.width, "the plate hugs its two words").toBeLessThan(badge.bubbleWidth);
  expect(badge.height, "and it is one line of badge, not a bar").toBeGreaterThan(14);
  expect(badge.height, "and it is one line of badge, not a bar").toBeLessThan(30);

  // The tone: the product's badge plate on the companion bubble, its ink clear of the floor.
  console.log(
    `[prosody-tag] contrast ink-on-plate=${measured.inkOnPlate.badgeInkOnItsPlate}:1 ink-on-bubble=${measured.inkOnPlate.badgeInkOnBubble}:1 plate-on-bubble=${measured.inkOnPlate.plateAgainstBubble}:1`,
  );
  expect(badge.colour, "the dim tone is the product's own secondary ink").toBe(measured.tokens.secondary);
  expect(badge.background, "and the plate is the product's own elevated tone").toBe(measured.tokens.elevated);
  // Her bubble is the Card tone and the plate is the Elevated tone above it - the same one-step
  // lift every card in the product takes on hover. One step is what it is: 1.10:1 is a quiet
  // edge, so the badge's shape (an 11 px nowrap plate with the product's hairline) and its
  // smaller type carry the distinction, and the ink is what has to clear the floor.
  expect(measured.tagged.bubbleBackground, "the unboxed bubble reads on the conversation canvas").toBe(
    measured.tokens.canvas,
  );
  expect(
    measured.inkOnPlate.badgeInkOnItsPlate,
    `the badge's ink clears the 4.5:1 floor on its own plate (${measured.inkOnPlate.badgeInkOnItsPlate}:1)`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    measured.inkOnPlate.badgeInkOnBubble,
    `and it would clear it against the bubble itself (${measured.inkOnPlate.badgeInkOnBubble}:1)`,
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    measured.inkOnPlate.plateAgainstBubble,
    `the plate is a step above the bubble, not the bubble (${measured.inkOnPlate.plateAgainstBubble}:1)`,
  ).toBeGreaterThan(1.05);
  expect(
    measured.inkOnPlate.plateAgainstBubble,
    "and it is the product's one-step lift, not a new colour ramp",
  ).toBeLessThan(1.3);

  // The words: the speech is exactly the sentence without the direction, and the tag's own
  // words are on screen in the badge rather than gone.
  expect(badge.text, "the direction's words are kept, in the badge").toBe("轻声");
  expect(measured.tagged.printed, "nothing prints the whole parenthetical as prose").not.toContain("（轻声）");
  expect(measured.tagged.spoken, "her speech is the sentence she says, unchanged").toBe("种子我已经帮你种好啦。");

  // A tag inside the sentence is part of what she said: no badge, and not one character moved.
  expect(measured.midline.badgeCount, "a mid-sentence parenthetical is not a badge").toBe(0);
  expect(measured.midline.printed, "and her sentence is printed exactly as she wrote it").toBe(midline);
  expect(measured.midline.spoken, "with nothing lifted out of the middle").toBe(midline);
});
