import { expect, test } from "./frontend-coverage";
import { characterLabels } from "../src/components/character-domain-labels";
import { COMPANION_WORLD_BOOK_ENTRY_KEYS, COMPANION_WORLD_BOOK_ENTRY_OPTIONAL_KEYS } from "../src/management-pipeline-api";
import { hostWorldBookReply } from "./host-world-book-reply";
import { composedRootFixture } from "./composed-reference-game-fixtures";

/**
 * The companion's OWN world book on the Characters surface.
 *
 * The defect (audit `shots-final7`, commit 6c447329): the surface's 世界书 block
 * read the managed World Info LIBRARY (`GET /world-info`) - the artifacts a
 * conversation may attach - while it was labelled "该角色的对话所读取的世界书。". In a
 * fresh product that library is empty, so the surface printed
 * `暂时没有可用的世界书。` beside a companion that durably HAS a world book: the
 * shipped default companion carries seven keyed entries, and a card imported with
 * `character_book.entries[].keys` persists its trigger words (`bc848292`). A
 * player who had just imported a card was told, in effect, that nothing was kept.
 *
 * The two lists are different things and are now rendered as such: the
 * companion's own book (this file) with its entries and their trigger words, and
 * the attachable library separately (`[data-world-book]`, covered by the
 * management-surface and composed-reference-game journeys).
 *
 * The assertions, and the failure each one catches:
 *  - a companion whose book carries keyed entries shows the COUNT as text and
 *    each entry's TRIGGER WORDS: catches the entries being projected but not
 *    shown, or shown as titles with the words that actually reach them dropped;
 *  - a companion with no book renders NO block at all: catches an empty box (or a
 *    "nothing here" sentence) standing in for a book that was never kept;
 *  - a book that is present but carries no entries says so in words: catches a
 *    bare zero that a player reads as a book whose entries were lost.
 */

const token = "A".repeat(43);
const handle = "B".repeat(42) + "A";
const worldInfoItemHandle = "V".repeat(42) + "A";
const csrfToken = "C".repeat(42) + "A";
const expiresAtMs = 1_900_000_000_000;

const composedRoot = {
  ...composedRootFixture(),
  chat: {
    apiVersion: 1,
    build: { browserContract: "tavern_browser_api/v1", profileId: "gamebuddy.chat-core.reference-pipeline" },
    csrfToken,
    browserSession: { expiresAtMs },
    operations: [],
    navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
    selection: { chatHandle: handle, generation: 1, stateRevision: handle },
    chat: {
      companion: { name: "琥珀", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
      title: null,
      transcript: [],
      draft: { revision: 0, present: false },
      turn: null,
      // The mount's own World Info: the Host projects it from the same read its
      // `GET /world-info` answers from, so the surface reads this snapshot and not
      // the route. Empty is where a fresh product starts.
      worldInfo: { state: "none", revision: handle, items: [] },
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

const jsonOk = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
/** The Host's own problem envelope, for the reads under test that fail. */
const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ type: "about:blank", title: code, status, code, requestId: csrfToken, retryable: true }),
});

/**
 * Everything the Characters surface reads once on mount, with the companion's own
 * world book under test. `null` serves `present: false` (this companion has no
 * book); the attachable library stays empty here, which is the state the audit
 * measured.
 */
async function stubCharacters(
  page: import("@playwright/test").Page,
  worldBook: Record<string, unknown> | null,
): Promise<void> {
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(composedRoot)));
  // The managed World Info library's binding reads the Chat half on its own route, not the
  // aggregate: a Game projection that cannot be read refuses the whole `/state` document, and the
  // library is a surface the game has no part in (`game-projection-failure-is-not-the-chats.spec.ts`).
  await page.route("**/api/tavern/v1/state", (route) => route.fulfill(jsonOk(composedRoot.chat)));
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 0, text: null })),
  );
  await page.route("**/api/tavern/v1/companions", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, companions: [{ handle, name: "琥珀", isCurrent: true }] })),
  );
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, (route) =>
    route.fulfill(
      jsonOk(hostWorldBookReply(worldBook ?? { apiVersion: 1, present: false, revision: null, entries: [] })),
    ),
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
  await page.route("**/api/tavern/v1/import-history", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, entries: [] })),
  );
}

async function openCharacters(
  page: import("@playwright/test").Page,
  navLabel: string,
): Promise<import("@playwright/test").Locator> {
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await page.getByRole("button", { name: navLabel, exact: true }).click();
  const surface = page.getByTestId("characters-surface");
  await expect(surface).toBeVisible();
  await surface.locator("#characters-tab-worldbook").click();
  return surface;
}

/**
 * Open one authored row the way a player opens it.
 *
 * The editor's entries are folds, and a field inside a shut fold is not on screen - so a journey that
 * types into a field opens its row first, which is also the press a player makes. `open` is the
 * browser's own attribute, so reading it is how this helper avoids closing a row it meant to open.
 */
async function openEntry(editor: import("@playwright/test").Locator, index = 0): Promise<void> {
  const row = editor.locator("[data-companion-world-book-entry-draft]").nth(index);
  if ((await row.getAttribute("open")) === null) await row.locator("summary").first().click();
}

test("a companion who has a world book shows its count and its trigger words", async ({ page }) => {
  // The audit's own shape: a card imported with two keyed entries persisted
  // `keys = [温室,玻璃房] [洒水器,灌溉]` in the companion's worldbook.json.
  await stubCharacters(page, {
    apiVersion: 1,
    present: true,
    revision: 7,
    entries: [
      {
        title: "温室",
        keys: ["温室", "玻璃房"],
        constant: false,
        enabled: true,
        content: "温室的玻璃是她去年冬天换的,她说这样开春就能提前育苗。",
      },
      {
        title: "洒水器",
        keys: ["洒水器", "灌溉"],
        constant: false,
        enabled: true,
        content: "洒水器是她修好的,管子接在井边。",
      },
    ],
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await expect(block).toBeVisible();
  await expect(block.locator("h3")).toHaveText("专属世界书");
  // The count is text a player reads, not only an attribute or a list header.
  await expect(block.locator("[data-companion-world-book-count]")).toHaveText(
    "她自己的世界书里有 2 条词条",
  );

  const entries = block.locator("[data-companion-world-book-entry]");
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("温室");
  await expect(entries.first()).toContainText("触发词：温室、玻璃房");
  await expect(entries.nth(1)).toContainText("洒水器");
  await expect(entries.nth(1)).toContainText("触发词：洒水器、灌溉");

  // Each entry's own text is readable, one fold down. A row that shows which words
  // reach it but not what it says is a row the player can deliberately reach and
  // still cannot read - the half the earlier "the body is not projected" decision
  // left in place. The list itself is a disclosure, so it opens first; the entry's
  // own fold is what the text hides behind.
  await block.locator("[data-companion-world-book-disclosure] > summary").click();
  const firstText = entries.first().locator("[data-companion-world-book-entry-text]");
  await expect(firstText).toBeVisible();
  await firstText.locator("> summary").click();
  await expect(firstText).toContainText("温室的玻璃是她去年冬天换的");
  // …and the Host renders the card's macros before the browser ever sees the body,
  // so no placeholder can be painted here.
  await expect(block).not.toContainText("{{");

  // The attachable library is a DIFFERENT list and is empty here: it says so and
  // offers its own create control. Empty is now its own state rather than no
  // block at all - a fresh product's library is always empty, and a panel that
  // renders nothing there leaves the whole authoring path unreachable.
  const library = surface.locator("[data-world-book]");
  await expect(library.locator("[data-world-book-empty]")).toHaveText("你的世界书库还是空的。");
  await expect(library.locator("[data-world-book-create]")).toBeVisible();
});

test("a companion who has no world book renders no block for her own book", async ({ page }) => {
  await stubCharacters(page, null);
  const surface = await openCharacters(page, "Characters");

  await expect(surface).toBeVisible();
  await expect(surface.locator("[data-companion-world-book]")).toHaveCount(0);
  // The attachable library is a different list with its own block, and on a fresh
  // product it is empty: it states that and offers create instead of rendering
  // nothing (which is how the authoring path used to be unreachable).
  const library = surface.locator("[data-world-book]");
  await expect(library.locator("[data-world-book-empty]")).toHaveText("Your world book library is empty.");
  await expect(library.locator("[data-world-book-create]")).toBeVisible();
  // The surface itself is not lost with the block: the library and its own
  // sections are still there.
  await expect(surface.getByRole("heading", { name: "Companions" })).toBeVisible();
});

test("a world book that carries no entries says so instead of showing a zero", async ({ page }) => {
  await stubCharacters(page, { apiVersion: 1, present: true, revision: 7, entries: [] });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await expect(block).toBeVisible();
  await expect(block.locator("[data-companion-world-book-empty]")).toHaveText(
    "她的世界书已在这里，但里面还没有词条。",
  );
  await expect(block.locator("[data-companion-world-book-count]")).toHaveCount(0);
  await expect(block.locator("[data-companion-world-book-entry]")).toHaveCount(0);
});


/**
 * The trigger list is a wall at the narrow width. Measured on the shipped set
 * (`shots-final10`, d-characters-swipe): at 400x800 the Characters surface is a
 * single column, `[data-companion-world-book-list]` alone was 714 px of unwrapped
 * trigger words with no way to fold it, and the surface's content scrolled 2810 px
 * in a 682 px region. The entries are a disclosure now (closed by default), so the
 * count is what the section costs until the player asks for the words - and the
 * rows are still in the DOM, so nothing was deleted to make it fit.
 */
test("the companion's trigger list folds into a disclosure at 400x800", async ({ page }) => {
  const entries = Array.from({ length: 8 }, (_, index) => ({
      title: `词条 ${index}`,
      keys: ["料理", "做饭", "黑莓脆皮乐", "土豆饼", "绿茶", "防风草", "清晨", "拓荒"],
      constant: false,
      enabled: true,
      content: `第 ${index} 条正文。`,
    }));
  await stubCharacters(page, { apiVersion: 1, present: true, revision: 7, entries });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  await page.setViewportSize({ width: 400, height: 800 });
  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=characters`);
  const surface = page.getByTestId("characters-surface");
  await expect(surface).toBeVisible();
  await surface.locator("#characters-tab-worldbook").click();

  const block = surface.locator("[data-companion-world-book]");
  await expect(block).toBeVisible();
  const disclosure = block.locator("[data-companion-world-book-disclosure]");
  await expect(disclosure).toBeVisible();
  // The count is the disclosure's own summary, and it is visible while closed.
  await expect(block.locator("[data-companion-world-book-count]")).toBeVisible();
  await expect(block.locator("[data-companion-world-book-count]")).toHaveText("她自己的世界书里有 8 条词条");

  // Closed by default: every row is still in the DOM, none of them is painted.
  const rows = block.locator("[data-companion-world-book-entry]");
  await expect(rows).toHaveCount(8);
  await expect(rows.first()).toBeHidden();
  const collapsed = await block.evaluate((node) => Math.round(node.getBoundingClientRect().height));

  await disclosure.locator("> summary").click();
  await expect(rows.first()).toBeVisible();
  const expanded = await block.evaluate((node) => Math.round(node.getBoundingClientRect().height));
  console.log(`[world-book-disclosure] collapsed=${collapsed} expanded=${expanded}`);
  expect(expanded, "opening the disclosure reveals the trigger list").toBeGreaterThan(collapsed + 200);
});

/**
 * The companion's own trigger list is the card/list layer, measured against the
 * bindable library's rows IN THE SAME MOUNT.
 *
 * The measured defect (`shots-final10`, 10-角色-1440x900): the two lists render
 * one above the other on the Characters surface, and only the library's rows had
 * stylesheet rules - `[data-world-book-list]`, used by
 * `CharactersSurfacePanel.tsx:230` - while the companion's own list
 * (`data-companion-world-book-list`, `:124`, shipped by 6c447329) matched no rule
 * at all. So the seven entries at the foot of the surface painted as bare,
 * squeezed text: transparent, no border, no padding, no row floor, and 14 px
 * body copy beside 13 px sibling rows.
 *
 * The comparison is geometry and typography read off the live cascade, not a
 * class or attribute check, and both rows are measured in one page: the
 * companion's first entry against the library's first (attachable) row. The
 * properties compared are the ones the card/list layer declares for both.
 */
test("the companion's own trigger list draws the same card rows as the bindable library beside it", async ({ page }) => {
  await stubCharacters(page, {
    apiVersion: 1,
    present: true,
    revision: 7,
    entries: [
      {
        title: "温室",
        keys: ["温室", "玻璃房"],
        constant: false,
        enabled: true,
        content: "温室的玻璃是她去年冬天换的,她说这样开春就能提前育苗。",
      },
      {
        title: "洒水器",
        keys: ["洒水器", "灌溉"],
        constant: false,
        enabled: true,
        content: "洒水器是她修好的,管子接在井边。",
      },
    ],
  });
  // The attachable library is non-empty here, so its own row is the comparison.
  // Registered after `stubCharacters`, which is what makes it win the match: the
  // library reaches the surface through the Chat half, and that half now arrives on
  // its own route (`/api/tavern/v1/state`), so the override is that route and not a
  // second read of `/world-info`.
  await page.route("**/api/tavern/v1/state", (route) =>
    route.fulfill(
      jsonOk({
        ...composedRoot.chat,
        chat: {
          ...composedRoot.chat.chat,
          worldInfo: {
            state: "none",
            revision: handle,
            items: [
              { handle: worldInfoItemHandle, title: "Pelican Town", summary: null, selected: false, pending: false },
            ],
          },
        },
      }),
    ),
  );
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await expect(block).toBeVisible();
  const disclosure = block.locator("[data-companion-world-book-disclosure]");
  await disclosure.locator("> summary").click();
  await expect(block.locator("[data-companion-world-book-entry]").first()).toBeVisible();
  await expect(surface.locator("[data-world-book-list] > [role=listitem]").first()).toBeVisible();

  const measured = await surface.evaluate((node) => {
    const readList = (selector: string) => {
      const list = node.querySelector<HTMLElement>(selector);
      if (list === null) return null;
      const style = getComputedStyle(list);
      return {
        display: style.display,
        direction: style.flexDirection,
        gap: style.rowGap,
        listStyle: style.listStyleType,
        marker: style.listStylePosition,
      };
    };
    const read = (selector: string) => {
      const row = node.querySelector<HTMLElement>(selector);
      if (row === null) return null;
      const style = getComputedStyle(row);
      const strong = row.querySelector<HTMLElement>("strong");
      const strongStyle = strong === null ? null : getComputedStyle(strong);
      const rect = row.getBoundingClientRect();
      return {
        height: Math.round(rect.height),
        background: style.backgroundColor,
        borderWidth: style.borderTopWidth,
        borderStyle: style.borderTopStyle,
        borderColor: style.borderTopColor,
        radius: style.borderTopLeftRadius,
        padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`,
        listStyle: style.listStyleType,
        strongFontSize: strongStyle?.fontSize ?? null,
        strongFontWeight: strongStyle?.fontWeight ?? null,
        strongColor: strongStyle?.color ?? null,
      };
    };
    return {
      companion: read("[data-companion-world-book-list] > [data-companion-world-book-entry]"),
      library: read("[data-world-book-list] > [role=listitem]"),
      companionList: readList("[data-companion-world-book-list]"),
      libraryList: readList("[data-world-book-list]"),
    };
  });
  console.log(`[companion-world-book-list] measured: ${JSON.stringify(measured)}`);

  const { companion, library, companionList, libraryList } = measured;
  expect(companion, "the companion's own entry row renders").not.toBeNull();
  expect(library, "the bindable library's own row renders").not.toBeNull();
  // One card treatment for both rows: the same tone, hairline, radius, padding
  // and row floor, measured in one mount.
  expect(companion!.background, "the companion's entry is a card, not bare text").toBe(library!.background);
  expect(companion!.background, "the card tone, not the surface behind it").not.toBe("rgba(0, 0, 0, 0)");
  expect({ width: companion!.borderWidth, style: companion!.borderStyle, color: companion!.borderColor }).toEqual({
    width: library!.borderWidth,
    style: library!.borderStyle,
    color: library!.borderColor,
  });
  expect(companion!.radius).toBe(library!.radius);
  expect(companion!.padding).toBe(library!.padding);
  expect(companion!.height, "the entry clears the 52 px row floor").toBeGreaterThanOrEqual(52);
  // The typography of both rows, not only the container.
  expect(companion!.strongFontSize).toBe(library!.strongFontSize);
  expect(companion!.strongFontWeight).toBe(library!.strongFontWeight);
  expect(companion!.strongColor).toBe(library!.strongColor);
  // A `role="list"` of drawers/cards paints no markers either way, and the two
  // containers are the same column with the same 8 px cadence.
  expect(companion!.listStyle).toBe(library!.listStyle);
  expect(companionList).toEqual(libraryList);
  expect(companionList!.display, "the list itself is a column").toBe("flex");
  expect(companionList!.listStyle, "no marker from the container").toBe("none");
});

/**
 * The book is the player's to edit, and the save is the Host's own answer.
 *
 * The whole entry list goes back on one `PUT`, CASed on the revision the read carried,
 * because the durable `entryId` is a storage fact the browser is never handed: the row
 * keys are the rendered facts the player read. The proof is the request the surface
 * actually sent (the revision and the edited text, field by field) and what the list
 * shows after the Host answered with its own re-projection - a surface that re-rendered
 * from a local guess would pass a screenshot and fail this.
 */
test("editing an entry's text and trigger words sends the revision it read, and the list shows the Host's reply", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 7,
    entries: [
      { title: "温室", keys: ["温室", "玻璃房"], constant: false, enabled: true, content: "温室的玻璃是她去年冬天换的。" },
      { title: "洒水器", keys: ["洒水器"], constant: false, enabled: true, content: "洒水器是她修好的。" },
    ],
  };
  await stubCharacters(page, book);
  const sent: { method: string; expectedRevision?: number; content?: string; keys?: readonly string[] }[] = [];
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(book));
      return;
    }
    const body = JSON.parse(route.request().postData() ?? "null") as {
      expectedRevision: number;
      entries: readonly { title: string; keys: readonly string[]; content: string }[];
    };
    sent.push({ method: "PUT", expectedRevision: body.expectedRevision });
    sent[0]!.content = body.entries[0]!.content;
    sent[0]!.keys = body.entries[0]!.keys;
    // The Host's own reply: the same list at the next revision, already rendered.
    await route.fulfill(
      jsonOk(
        hostWorldBookReply({
          apiVersion: 1,
          present: true,
          revision: 8,
          entries: body.entries.map((entry) => ({ ...entry, content: entry.content })),
        }),
      ),
    );
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  await expect(editor.locator("h3")).toHaveText("编辑专属世界书");
  await openEntry(editor);

  const firstBody = editor.locator("textarea").first();
  await firstBody.fill("{{user}}说这扇玻璃是她挑的。");
  await editor.locator('input[type="text"]').nth(1).fill("温室、玻璃房、花房");
  await editor.locator("[data-companion-world-book-save]").click();

  // The request the surface sent: the revision it read, the player's own words, her keys.
  await expect(block.locator("[data-companion-world-book-notice]")).toHaveText("已保存。");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.expectedRevision).toBe(7);
  expect(sent[0]!.content).toBe("{{user}}说这扇玻璃是她挑的。");
  expect(sent[0]!.keys).toEqual(["温室", "玻璃房", "花房"]);

  // …and the editor closed onto the list the Host returned.
  await expect(editor).toHaveCount(0);
  await block.locator("[data-companion-world-book-disclosure] > summary").click();
  const rows = block.locator("[data-companion-world-book-entry]");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("触发词：温室、玻璃房、花房");
});

/**
 * The one fact about an entry that is a switch rather than a string.
 *
 * An entry marked always with her is carried whether or not the player's words reach it,
 * and the draft carried that flag, the save sent it and the read-side badge printed it -
 * but no control in the editor could set it. A player who wrote her own entry could
 * therefore never make it always-on, while a managed-library entry could say the same
 * thing by leaving its trigger words empty.
 *
 * The proof is the request the surface actually sent and the list it re-rendered from the
 * Host's own answer: a control that only painted a local check would pass a screenshot
 * and fail here.
 */
test("an entry marked always with her keeps that fact through the Host round trip", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 3,
    entries: [
      { title: "温室", keys: ["温室"], constant: false, enabled: true, content: "温室的玻璃是她去年冬天换的。" },
      { title: "洒水器", keys: ["洒水器"], constant: false, enabled: true, content: "洒水器是她修好的。" },
    ],
  };
  await stubCharacters(page, book);
  const sent: { expectedRevision?: number; constant?: boolean; keys?: readonly string[] }[] = [];
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(book));
      return;
    }
    const body = JSON.parse(route.request().postData() ?? "null") as {
      expectedRevision: number;
      entries: readonly { title: string; keys: readonly string[]; constant: boolean; content: string }[];
    };
    sent.push({ expectedRevision: body.expectedRevision, constant: body.entries[0]!.constant, keys: body.entries[0]!.keys });
    // The Host's own reply: what it kept, at the next revision.
    await route.fulfill(jsonOk(hostWorldBookReply({ apiVersion: 1, present: true, revision: 4, entries: body.entries })));
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  await openEntry(editor);

  // The switch sits beside the trigger words it overrides, and its own row is the target
  // the product gives every control - the checkbox's own 18 px of ink is not a target.
  const constant = editor.locator("[data-companion-world-book-entry-constant]").first();
  const row = editor.locator(".companion-world-book-constant").first();
  await expect(constant).not.toBeChecked();
  await expect(row).toContainText("始终随行");
  const rowBox = await row.boundingBox();
  expect(rowBox).not.toBeNull();
  expect(Math.round(rowBox!.height), `the switch's own row is ${rowBox!.height}px tall`).toBeGreaterThanOrEqual(44);
  // …and that row is where the thumb actually lands. The row's HEIGHT is a rule; this is the
  // browser's own hit test, walked outward from the box's centre: the label the box sits in is what
  // answers, so the reading is the control's real target rather than the 20 px square it paints.
  const switchHit = await constant.evaluate((element) => {
    element.scrollIntoView({ block: "center", inline: "center" });
    const owner = element.closest("label") ?? element;
    const rect = element.getBoundingClientRect();
    const centreX = Math.round(rect.left + rect.width / 2);
    const centreY = Math.round(rect.top + rect.height / 2);
    const owns = (node: Element | null) => node !== null && (node === owner || owner.contains(node));
    const walk = (dy: number) => {
      let distance = 0;
      while (distance < 80 && owns(document.elementFromPoint(centreX, centreY + dy * (distance + 1)))) distance += 1;
      return distance;
    };
    return { up: walk(-1), down: walk(1), painted: Math.round(rect.height) };
  });
  console.log(
    `[world-book-switch] painted=${switchHit.painted} hit=${switchHit.up + switchHit.down} ` +
      `up=${switchHit.up} down=${switchHit.down}`,
  );
  expect(
    switchHit.up + switchHit.down,
    `the always-with-her switch answers a hit ${switchHit.up} px above and ${switchHit.down} px below its centre, ` +
      `while it paints ${switchHit.painted}px`,
  ).toBeGreaterThanOrEqual(44);

  await constant.check();
  // The state is painted as well as announced: the box is the product's own surface
  // until it is on and its accent fill after it is.
  const onPaint = await constant.evaluate((element) => getComputedStyle(element).backgroundColor);
  await constant.uncheck();
  const offPaint = await constant.evaluate((element) => getComputedStyle(element).backgroundColor);
  await constant.check();
  expect(onPaint, `the box is ${onPaint} on and ${offPaint} off`).not.toBe(offPaint);
  await editor.locator("[data-companion-world-book-save]").click();

  // The fact the player set is the fact the Host was asked to keep, on the revision the
  // editor was opened on, and the words she did not touch travel as they were.
  await expect(block.locator("[data-companion-world-book-notice]")).toHaveText("已保存。");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.expectedRevision).toBe(3);
  expect(sent[0]!.constant).toBe(true);
  expect(sent[0]!.keys).toEqual(["温室"]);

  // …and the list is the Host's answer: the row reads as always with her now, instead of
  // naming words that no longer decide anything.
  await block.locator("[data-companion-world-book-disclosure] > summary").click();
  const rows = block.locator("[data-companion-world-book-entry]");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("始终随行");
  await expect(rows.nth(1)).toContainText("触发词：洒水器");
});

/**
 * An edit is invisible to a conversation that is already running, and the panel says so.
 *
 * The runtime publishes its authored catalog once, at mount, so a mounted Chat keeps the
 * background it loaded and picks an edit up when it mounts again. That is a fact about
 * the product a player has to be able to read before she presses save, not a silence -
 * the hint is asserted here in the same words the editor shows.
 */
test("the editor says when an edit reaches a conversation, because a running one keeps what it loaded", async ({ page }) => {
  await stubCharacters(page, {
    apiVersion: 1,
    present: true,
    revision: 7,
    entries: [{ title: "温室", keys: ["温室"], constant: false, enabled: true, content: "温室的玻璃。" }],
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  await expect(block.locator("[data-companion-world-book-draft]")).toContainText(
    "正在进行的对话仍使用已经载入的背景，改动会在对话重新开始时生效。",
  );
});

/**
 * A save the Host refused because the book moved on says THAT, and a re-read that returns the same
 * revision keeps the save refused - a refusal is never turned into a silent success.
 */
test("a save refused because the book changed says the book changed, not that it failed", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 7,
    entries: [{ title: "温室", keys: ["温室"], constant: false, enabled: true, content: "温室的玻璃是她去年冬天换的。" }],
  };
  await stubCharacters(page, book);
  let attempts = 0;
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(book));
      return;
    }
    attempts += 1;
    // The Host's own problem body: `type`/`title`/`status`/`code`/`requestId`/`retryable`,
    // which is what the client validates before it reads `code` at all.
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        type: "about:blank",
        title: "World book revision conflict",
        status: 409,
        code: "companion_world_book_conflict",
        requestId: csrfToken,
        retryable: false,
      }),
    });
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  await openEntry(block.locator("[data-companion-world-book-draft]"));
  await block.locator("[data-companion-world-book-draft] textarea").first().fill("改过了。");
  await block.locator("[data-companion-world-book-save]").click();

  const notice = block.locator("[data-companion-world-book-notice]");
  await expect(notice).toContainText("她的世界书在你读取之后已被改动");
  await expect(notice).toContainText("没有保存");
  await expect(notice).not.toContainText("无法保存");

  // And it is the draft's own column, not the region's: the authoring form takes
  // the management measure and centres itself, and the sentence that reports its
  // outcome has to be the same box. Measured at 1440x900 before this, the draft sat
  // at 400..1040 and this banner at 16..1424 - the region's whole width, 768 px
  // wider than the form it was about.
  const draftBox = await block.locator("[data-companion-world-book-draft]").boundingBox();
  const noticeBox = await notice.boundingBox();
  console.log(`[world-book-notice] draft=${JSON.stringify(draftBox)} notice=${JSON.stringify(noticeBox)}`);
  expect(draftBox, "the draft is on screen to compare against").not.toBeNull();
  expect(Math.round(noticeBox!.x), "the refusal sits on the draft's own column").toBe(Math.round(draftBox!.x));
  expect(Math.round(noticeBox!.width), "and takes the draft's own measure").toBe(Math.round(draftBox!.width));

  // The read-back is the truth: the list shows the book that is actually there, and the revision
  // the next save CASes on follows it. This stub never moves the book on, so the re-read hands back
  // revision 7 again and the second save is refused for the same reason - what the editor inherited
  // is the latest revision, never a refusal reported as a success. (A conflict the book DOES move
  // under is the retry journey in `world-book-conflict-retry.spec.ts`.)
  await expect(block.locator("[data-companion-world-book-count]")).toHaveText("她自己的世界书里有 1 条词条");
  await block.locator("[data-companion-world-book-save]").click();
  await expect(notice).toContainText("她的世界书在你读取之后已被改动");
  expect(attempts).toBe(2);
});

/**
 * The editor at both widths, measured rather than eyeballed.
 *
 * The Characters surface is one column at 400x800 and six stacked sections; an editor
 * that overflows its column is what the earlier measurements in this file are about
 * (`[data-companion-world-book-list]` alone was 714 px of unwrapped trigger words). The
 * editor is four fields per row - a title, the trigger words, the always-with-her switch
 * and the text - so its own geometry is measured at both widths, and after a save the list
 * is asserted to be the book the Host returned.
 */
test("the editor fits its column at 1440x900 and at 400x800, and removing a row needs a confirmation", async ({ page }) => {
  const entries = Array.from({ length: 3 }, (_, index) => ({
    title: `词条 ${index}`,
    keys: ["料理", "做饭"],
    constant: false,
    enabled: true,
    content: `第 ${index} 条正文。`,
  }));
  const book = { apiVersion: 1, present: true, revision: 7, entries };
  await stubCharacters(page, book);
  let sentEntries: readonly { title: string; content: string }[] | null = null;
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(book));
      return;
    }
    const body = JSON.parse(route.request().postData() ?? "null") as {
      entries: readonly { title: string; content: string }[];
    };
    sentEntries = body.entries;
    await route.fulfill(jsonOk(hostWorldBookReply({ apiVersion: 1, present: true, revision: 8, entries: body.entries })));
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));

  const surface = page.getByTestId("characters-surface");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=characters`);
  await expect(surface).toBeVisible();
  await surface.locator("#characters-tab-worldbook").click();
  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  // The geometry below is every row's, so every row is opened: a shut row has no layout to measure.
  for (let index = 0; index < entries.length; index += 1) await openEntry(editor, index);

  // The same open editor at both widths: the geometry is what is being measured, so one
  // mount is measured twice rather than two mounts compared - a second navigation would
  // measure a different page load and, worse, would measure an editor that is not open.
  const measure = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect(editor).toBeVisible();
    return await editor.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const inputs = [...node.querySelectorAll<HTMLElement>("input, textarea, select")].map((field) =>
        Math.round(field.getBoundingClientRect().width),
      );
      return { width: Math.round(rect.width), right: Math.round(rect.right), fields: inputs.length, widest: Math.max(...inputs) };
    });
  };

  const wide = await measure(1440, 900);
  const narrow = await measure(400, 800);
  console.log(`[world-book-editor] wide=${JSON.stringify(wide)} narrow=${JSON.stringify(narrow)}`);
  for (const [label, measured, viewport] of [
    ["1440x900", wide, 1440],
    ["400x800", narrow, 400],
  ] as const) {
    expect(measured.width, `${label}: the editor has a width`).toBeGreaterThan(0);
    expect(measured.right, `${label}: the editor stays inside its viewport`).toBeLessThanOrEqual(viewport);
    // The editor gives each entry seven fields - a title, the trigger words, the second condition words,
    // the mode those are combined by, the always-with-her switch, the switch that decides whether the
    // entry takes part at all, and the text - so its field count is the fixture's entry count times
    // seven. `12` pinned that product at the four fields an entry had before `efbff381` added its own
    // on/off switch, and `15` at the five it had before the card's second condition became editable,
    // so a fixture of a different size would have measured a different editor and read as a layout
    // defect.
    expect(measured.fields, `${label}: seven fields per entry`).toBe(entries.length * 7);
    expect(measured.widest, `${label}: no field is collapsed to nothing`).toBeGreaterThan(40);
  }

  // Removing a row is armed first: a bare delete beside the save control is a control a
  // player fires by accident, and her entry is not recoverable after the save.
  //
  // The pair also keeps the keyboard's place, at the three moments that matter: arming REPLACES the
  // control that was pressed (`armed-confirmation.ts`), so focus has to be moved into the
  // confirmation by hand and given back when it closes.
  const focusedPair = async (): Promise<string> =>
    await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active === null || active === document.body) return "body";
      for (const state of ["remove", "remove-yes", "remove-no"])
        if (active.hasAttribute(`data-companion-world-book-${state}`)) return state;
      return `${active.tagName.toLowerCase()}.${active.className}`;
    });

  await editor.locator("[data-companion-world-book-remove]").first().focus();
  expect(await focusedPair(), "before the pair opens, focus is the removal control").toBe("remove");
  await page.keyboard.press("Enter");
  await expect(editor.locator("[data-companion-world-book-remove-yes]")).toBeVisible();
  expect(await focusedPair(), "the confirmation takes focus, on its cancel answer").toBe("remove-no");
  await editor.locator("[data-companion-world-book-remove-no]").click();
  await expect(editor.locator("[data-companion-world-book-remove-yes]")).toHaveCount(0);
  expect(await focusedPair(), "cancelling gives the removal control back").toBe("remove");
  console.log(`[world-book-editor] removal focus: ${await focusedPair()}`);
  await expect(editor.locator("[data-companion-world-book-entry-draft]")).toHaveCount(3);

  // Escape is the same dismissal from the keyboard, and it belongs to the pair: the surface it sits
  // on stays open.
  await editor.locator("[data-companion-world-book-remove]").first().focus();
  await page.keyboard.press("Enter");
  await expect(editor.locator("[data-companion-world-book-remove-yes]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor.locator("[data-companion-world-book-remove-yes]")).toHaveCount(0);
  expect(await focusedPair(), "Escape dismisses the pair and returns focus too").toBe("remove");
  await expect(editor).toBeVisible();

  await editor.locator("[data-companion-world-book-remove]").first().click();
  await editor.locator("[data-companion-world-book-remove-yes]").click();
  await expect(editor.locator("[data-companion-world-book-entry-draft]")).toHaveCount(2);
  await editor.locator("[data-companion-world-book-save]").click();
  await expect(block.locator("[data-companion-world-book-notice]")).toHaveText("已保存。");
  expect(sentEntries!.map((entry) => entry.title)).toEqual(["词条 1", "词条 2"]);
});

/**
 * The trigger-words helper sat under the wrong field.
 *
 * `companionWorldBookEntryKeysHint` - "用逗号分隔。在对话里，当你说到这些词时…" - explains the 触发词
 * input, but it was emitted *after* the 始终随行 switch, so in the editor it read as that switch's
 * caption while the field it describes sat two controls above it. A stray `{" "}` followed it.
 *
 * The assertion is the reading order, measured: the sentence comes after its own field's bottom
 * edge and before the next field's top edge, and it is that field's next sibling in the DOM, so no
 * later control can be mistaken for what it explains. Before: `hint.top` sat below
 * `.companion-world-book-constant`'s bottom (the switch was at 611..655 and the sentence began at
 * 659), i.e. it was the switch's caption.
 */
test("the trigger-words sentence sits under the field it describes, not under the switch below it", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 5,
    entries: [{ title: "温室", keys: ["温室", "玻璃房"], constant: false, enabled: true, content: "温室的玻璃是她去年冬天换的。" }],
  };
  await stubCharacters(page, book);
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  await openEntry(editor);

  const measured = await editor.evaluate((node) => {
    const row = node.querySelector<HTMLElement>("[data-companion-world-book-entry-draft]");
    if (row === null) return null;
    const keys = row.querySelector<HTMLInputElement>('input[id$="-keys"]');
    const constant = row.querySelector<HTMLElement>(".companion-world-book-constant");
    const hint = [...row.querySelectorAll<HTMLElement>("p.management-settings-hint")].find((element) =>
      (element.textContent ?? "").startsWith("用逗号分隔"),
    );
    if (keys === null || constant === null || hint === undefined) return null;
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
    };
    return {
      hint: (hint.textContent ?? "").trim(),
      keys: box(keys),
      switch: box(constant),
      sentence: box(hint),
      followsItsField: keys.nextElementSibling === hint,
      fieldBetween: keys.nextElementSibling === constant,
      order: [...row.children].map((child) => child.tagName.toLowerCase() + "." + (child.className || "-")),
    };
  });
  console.log(`[world-book-keys-hint] ${JSON.stringify(measured)}`);
  expect(measured, "the entry row carries a keys field, the switch and the sentence").not.toBeNull();

  // The sentence describes the trigger words, so it is that field's own next sentence…
  expect(measured!.followsItsField, `the sentence follows the keys field directly: ${JSON.stringify(measured!.order)}`)
    .toBe(true);
  expect(measured!.fieldBetween, "nothing sits between the keys field and its sentence").toBe(false);
  // …it is painted below that field's edge and above the next control's…
  expect(
    measured!.sentence.top,
    `the sentence starts below the keys field (${measured!.sentence.top} vs ${measured!.keys.bottom})`,
  ).toBeGreaterThanOrEqual(measured!.keys.bottom);
  expect(
    measured!.sentence.top,
    `and above the always-with-her switch (${measured!.sentence.top} vs ${measured!.switch.top})`,
  ).toBeLessThan(measured!.switch.top);
  // …and it is closer to the field it explains than to the switch it used to caption.
  const toItsField = measured!.sentence.top - measured!.keys.bottom;
  const toTheSwitch = measured!.switch.top - measured!.keys.bottom;
  expect(
    toItsField,
    `the sentence belongs to the field above it (${toItsField} px away, the switch ${toTheSwitch} px)`,
  ).toBeLessThan(toTheSwitch);
});

/**
 * Her own book that could not be READ is a fact of its own, with the read again beside it.
 *
 * The view collapsed a failed read into `absent` - "she has no book" - and `absent` renders no
 * block, so a read the Host never answered looked exactly like a companion whose card carried no
 * world book at all: the section was simply not there, and nothing said where it went. The two
 * facts now render differently, and the retry performs the read that failed.
 */
test("her own world book that could not be read says so, and offers the read again", async ({ page }) => {
  const labels = characterLabels("en");
  const book = {
    apiVersion: 1,
    present: true,
    revision: 3,
    entries: [{ title: "Greenhouse", keys: ["greenhouse"], constant: false, enabled: true, content: "Her greenhouse." }],
  };
  await stubCharacters(page, book);
  let failing = true;
  // Registered after the stub, so it answers first; the retry falls through to the real projection.
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, (route) =>
    failing ? route.fulfill(problem(503, "runtime_unavailable")) : route.fallback(),
  );

  const surface = await openCharacters(page, "Characters");
  const failed = surface.locator("[data-companion-world-book-failed]");
  await expect(failed).toBeVisible();
  await expect(failed).toContainText(labels.companionWorldBookReadFailed);

  failing = false;
  const reread = page.waitForRequest((request) => request.url().includes(`/companions/${handle}/worldbook`));
  await failed.locator("[data-companion-world-book-retry]").click();
  await reread;
  await expect(surface.locator("[data-companion-world-book-failed]")).toHaveCount(0);
  await expect(surface.locator("[data-companion-world-book-count]")).toHaveText(
    labels.companionWorldBookCount.replace("{{count}}", "1"),
  );
});

/**
 * A Host that answered 200 with a book this app cannot parse is a DIFFERENT fact from a Host that
 * refused the read, and the surface says which one it is.
 *
 * `readOnce` caught every failure into one `failed` view, so a legitimate 200 whose body the client
 * mirror refuses (an entry the contract says must carry `enabled`, and this one does not) was told to
 * the player as "her own world book could not be read" - the sentence for a read the Host refused or
 * never served. Two different faults, one sentence, and the one the player needs to act on ("update
 * GameBuddy": the Host is newer than this browser) is indistinguishable from the one she should
 * simply retry.
 *
 * The mirror being strict is the point and is not relaxed here: the contract makes `enabled` required,
 * and a client that accepted a book missing it would render every such entry as switched off. What is
 * wrong is REPORTING a parse failure as a read failure.
 */
test("a read the Host refused and a reply this app cannot read are two different states", async ({ page }) => {
  const labels = characterLabels("en");
  const book = {
    apiVersion: 1,
    present: true,
    revision: 3,
    entries: [{ title: "Greenhouse", keys: ["greenhouse"], constant: false, enabled: true, content: "Her greenhouse." }],
  };
  await stubCharacters(page, book);
  // What the Host answers once the read is allowed through: the same book, with the entry's
  // `enabled` key dropped - a shape the published contract says the Host cannot produce, and the
  // one a stale browser meeting a newer Host would be handed.
  const malformed = {
    apiVersion: 1,
    present: true,
    revision: 3,
    entries: [{ title: "Greenhouse", keys: ["greenhouse"], constant: false, content: "Her greenhouse." }],
  };
  let answer: "refused" | "unreadable" = "refused";
  // Registered after the stub, so it answers first.
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, (route) =>
    route.fulfill(answer === "refused" ? problem(503, "runtime_unavailable") : jsonOk(malformed)),
  );

  const surface = await openCharacters(page, "Characters");

  // The Host said no: the read-failed state, its own sentence, and not the unreadable one.
  const failed = surface.locator("[data-companion-world-book-failed]");
  await expect(failed).toBeVisible();
  await expect(failed).toContainText(labels.companionWorldBookReadFailed);
  await expect(surface.locator("[data-companion-world-book-unreadable]")).toHaveCount(0);

  // The Host said yes and the reply is not one this app can read: its own state and its own
  // sentence, and it must NOT claim the read failed.
  answer = "unreadable";
  const reread = page.waitForRequest((request) => request.url().includes(`/companions/${handle}/worldbook`));
  await failed.locator("[data-companion-world-book-retry]").click();
  await reread;
  const unreadable = surface.locator("[data-companion-world-book-unreadable]");
  await expect(unreadable).toBeVisible();
  await expect(unreadable).toContainText(labels.companionWorldBookReplyUnreadable);
  await expect(unreadable).not.toContainText(labels.companionWorldBookReadFailed);
  await expect(surface.locator("[data-companion-world-book-failed]")).toHaveCount(0);
  // The retry is offered on this state too: it is the one action that can tell the two apart.
  await expect(unreadable.locator("[data-companion-world-book-retry]")).toBeVisible();
});

/**
 * The attachable World Info LIBRARY is the other list on this surface, and its failed read had the
 * same defect pointing the other way: `error` and `unavailable` shared one sentence, so a read that
 * failed was told to the player as "the world book is temporarily unavailable" with no way to ask
 * again but reloading the page. The failed read says what failed and offers that read.
 */
test("a world book library that could not be read says so, and offers the read again", async ({ page }) => {
  const labels = characterLabels("en");
  await stubCharacters(page, null);
  let failing = true;
  // The panel reads the Chat half's own route for the library, so this is the read under test.
  await page.route("**/api/tavern/v1/state", (route) =>
    failing ? route.fulfill(problem(503, "runtime_unavailable")) : route.fallback(),
  );

  const surface = await openCharacters(page, "Characters");
  const failed = surface.locator("[data-world-book-read-failed]");
  await expect(failed).toBeVisible();
  await expect(failed).toContainText(labels.worldBookReadFailed);
  await expect(failed).not.toContainText(labels.worldBookUnavailable);

  failing = false;
  const reread = page.waitForRequest((request) => request.url().endsWith("/api/tavern/v1/state"));
  await failed.locator("[data-world-book-retry]").click();
  await reread;
  await expect(surface.locator("[data-world-book-read-failed]")).toHaveCount(0);
  await expect(surface.locator("[data-world-book]")).toBeVisible();
});

/**
 * A save carries EVERY field the entry's contract declares, and the fields the player did not touch
 * come back byte-identical.
 *
 * The round trip is the assertion, not the edit: the whole entry set goes back on one `PUT`, so a
 * field the editor forgets to pack does not fail the save - it silently rewrites every entry of the
 * book without it. `enabled` was lost that way once (`new-companion-service.ts` names it), and a
 * hand-written row is how it happened, so the population compared here is derived: the body's entry
 * must carry exactly the keys the client mirror declares for the contract's entry
 * (`COMPANION_WORLD_BOOK_ENTRY_KEYS`, itself held to the Host's own schema by
 * `contract-mirror-keys-gate`), and every entry the player did not edit must deep-equal the one the
 * read served.
 *
 * The one entry the player DID edit is compared field by field, so the edit is visible in the same
 * assertion that holds the rest still - a save that resent the served list unchanged would pass the
 * deep-equal and fail this.
 */
test("a save carries every declared entry field and changes nothing the player did not edit", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 11,
    entries: [
      {
        title: "温室",
        keys: ["温室", "玻璃房"],
        // The card's second condition, which the player is NOT editing here: it has to ride back
        // with the row untouched, and this is the fixture that makes the key set below non-vacuous.
        secondaryKeys: ["mood:quiet"],
        selectiveLogic: 1,
        constant: false,
        enabled: true,
        content: "温室的玻璃是她去年冬天换的。",
      },
      {
        title: "洒水器",
        keys: ["洒水器", "灌溉"],
        constant: true,
        enabled: false,
        content: "洒水器是她修好的，管子接在井边。",
      },
    ],
  };
  const served = hostWorldBookReply(book);
  await stubCharacters(page, book);
  const sent: unknown[] = [];
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(served));
      return;
    }
    const body = JSON.parse(route.request().postData() ?? "null") as { entries: readonly Record<string, unknown>[] };
    sent.push(body);
    // The Host's own reply: the list it kept, at the next revision.
    await route.fulfill(jsonOk(hostWorldBookReply({ ...book, revision: 12, entries: body.entries })));
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  await openEntry(editor);

  // One field, one entry: the row she typed in, and nothing else.
  const edited = "{{user}}说这扇玻璃是她挑的。";
  await editor.locator("textarea").first().fill(edited);
  await editor.locator("[data-companion-world-book-save]").click();
  await expect(block.locator("[data-companion-world-book-notice]")).toHaveText("已保存。");

  expect(sent).toHaveLength(1);
  const body = sent[0] as { expectedRevision: number; entries: readonly Record<string, unknown>[] };
  console.log(`[world-book-save-body] ${JSON.stringify(body)}`);
  expect(body.expectedRevision, "the save CASes on the revision the read carried").toBe(11);
  expect(body.entries).toHaveLength(served.entries.length);

  // Every entry the save sends carries exactly the contract's declared keys - the required ones,
  // plus the second condition the entry it came from carried, which is what makes this population
  // derive rather than name a hand-written list.
  for (const [index, entry] of body.entries.entries())
    expect(Object.keys(entry).sort(), "the save packs every declared field and invents none").toEqual(
      [
        ...COMPANION_WORLD_BOOK_ENTRY_KEYS,
        ...COMPANION_WORLD_BOOK_ENTRY_OPTIONAL_KEYS.filter((key) => key in served.entries[index]!),
      ].sort(),
    );

  // … the entry she did not touch comes back byte-identical …
  expect(body.entries[1]).toEqual({ ...served.entries[1] });

  // … and the entry she did edit differs in exactly one field.
  expect(body.entries[0]).toEqual({ ...served.entries[0], content: edited });

  // The list re-renders from the Host's reply, which is the same list: the round trip closes.
  await expect(editor).toHaveCount(0);
});

/**
 * The card's second condition, on the surface and through the wire: read, edited, saved, drawn back.
 *
 * `secondaryKeys`/`selectiveLogic` are the half of an entry's firing rule this surface could not
 * state at all, and the Host's own write path re-attached the card's copy over every save because of
 * it. Once the panel can state them, that carry is a second authority over one fact - so the whole
 * path is asserted here as one journey: what the row READS, what the editor OPENS ON, what the save
 * SENDS, and what the row reads after the Host's reply.
 *
 * What a browser journey cannot assert is which entry a turn selects afterwards - the selector runs
 * in the Host, over the durable book. `companion-world-book-service.player-gate.test.ts` proves that
 * half on the real selector, from the entry the save wrote.
 */
test("the second condition a card imported is read, opened, edited, saved and drawn back", async ({ page }) => {
  const book = {
    apiVersion: 1,
    present: true,
    revision: 6,
    entries: [
      {
        title: "温室",
        keys: ["温室"],
        secondaryKeys: ["mood:quiet"],
        selectiveLogic: 1,
        constant: false,
        enabled: true,
        content: "温室的玻璃是她去年冬天换的。",
      },
      { title: "洒水器", keys: ["洒水器"], constant: false, enabled: true, content: "洒水器是她修好的。" },
    ],
  };
  await stubCharacters(page, book);
  const sent: unknown[] = [];
  await page.route(`**/api/tavern/v1/companions/${handle}/worldbook`, async (route) => {
    if (route.request().method() !== "PUT") {
      await route.fulfill(jsonOk(hostWorldBookReply(book)));
      return;
    }
    const body = JSON.parse(route.request().postData() ?? "null") as {
      entries: readonly Record<string, unknown>[];
    };
    sent.push(body.entries);
    // The Host's own reply: the list it kept, at the next revision.
    await route.fulfill(jsonOk(hostWorldBookReply({ ...book, revision: 7, entries: body.entries })));
  });
  await page.addInitScript(() => localStorage.setItem("gamebuddy.tavern.ui-locale", "zh-CN"));
  const surface = await openCharacters(page, "角色");

  const block = surface.locator("[data-companion-world-book]");
  await block.locator("[data-companion-world-book-disclosure] > summary").click();
  const rows = block.locator("[data-companion-world-book-entry]");
  // The rule the card authored is READABLE before it is editable: the words and the mode that
  // combines them, in the same sentences the editor's choice offers.
  await expect(rows.first().locator("[data-companion-world-book-entry-second-condition]")).toHaveText(
    "附加条件：mood:quiet（并非每个词都出现）",
  );
  // …and an entry with no second condition says nothing rather than drawing an empty line.
  await expect(rows.nth(1).locator("[data-companion-world-book-entry-second-condition]")).toHaveCount(0);

  await block.locator("[data-companion-world-book-edit]").click();
  const editor = block.locator("[data-companion-world-book-draft]");
  await expect(editor).toBeVisible();
  await openEntry(editor);
  // The editor opens on the card's own rule, not on two empty controls: a save from empty controls
  // would be the act that erased it.
  const secondKeys = editor.locator("[data-companion-world-book-entry-secondary-keys]").first();
  const logic = editor.locator("[data-companion-world-book-entry-selective-logic]").first();
  await expect(secondKeys).toHaveValue("mood:quiet");
  await expect(logic).toHaveValue("1");
  // Both are the product's own pointer targets: the field paints a line box, and the floor the
  // stylesheet declares (`--touch-target-min`) is what makes it pressable.
  for (const [name, control] of [
    ["the second-condition field", secondKeys],
    ["the mode choice", logic],
  ] as const) {
    const box = await control.boundingBox();
    expect(box, `${name} has a box`).not.toBeNull();
    expect(Math.round(box!.height), `${name} is ${box!.height}px tall`).toBeGreaterThanOrEqual(44);
  }

  // The player's edit: other words, and the opposite mode over them.
  await secondKeys.fill("mood:loud");
  await logic.selectOption("3");
  await editor.locator("[data-companion-world-book-save]").click();
  await expect(block.locator("[data-companion-world-book-notice]")).toHaveText("已保存。");

  // The save SENT the player's rule, on the revision the editor opened on, and the row she did not
  // touch sent no second condition at all rather than an empty one.
  expect(sent).toHaveLength(1);
  const [edited, untouched] = sent[0] as readonly Record<string, unknown>[];
  expect(edited!.secondaryKeys).toEqual(["mood:loud"]);
  expect(edited!.selectiveLogic).toBe(3);
  expect(Object.hasOwn(untouched!, "secondaryKeys")).toBe(false);
  expect(Object.hasOwn(untouched!, "selectiveLogic")).toBe(false);

  // …and the row is drawn from the Host's own reply, so the list the player reads back is the rule
  // she just wrote.
  await block.locator("[data-companion-world-book-disclosure] > summary").click();
  const reread = block.locator("[data-companion-world-book-entry]");
  await expect(reread.first().locator("[data-companion-world-book-entry-second-condition]")).toHaveText(
    "附加条件：mood:loud（每个词都出现）",
  );
});
