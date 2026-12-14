import { expect, test, type Locator, type Page } from "./frontend-coverage";
import { hostWorldBookReply } from "./host-world-book-reply";
import { platform } from "./composed-reference-game-fixtures";

/**
 * The read-only companion inspector: what a roster companion carries, and what she
 * was provisioned without.
 *
 * `companion-in-play.spec.ts` holds the surface's PROMISE (nothing claims to switch
 * the in-play companion, and opening the inspector issues reads only). This file
 * holds the CONTENT: the projection `companion.profile.read` returns is shown group
 * by group, absence is stated in words rather than as an empty box, "present and
 * empty" is told apart from "made without one", and the drawer's only write is her
 * picture - the four groups it shows are reads, with no editor of their own.
 *
 * The three facts each assertion is built on:
 *
 *  - an archived companion's authored facts live on disk and no other route reads
 *    them: the persona/scenario/opening/directive editors all read the MOUNTED
 *    companion, and `persona.read` is the PLAYER's own record, so before this route
 *    her scenario, her openings and her persona were unreadable;
 *  - the projection renders the card's macros at the read seam, so the drawer shows
 *    the player words, not `{{user}}` - and the drawer must therefore show exactly
 *    what the Host sent, neither rewriting nor dropping it;
 *  - a group the companion was provisioned without is a different fact from a group
 *    that exists and is empty, and the projection carries the difference as `present`.
 */

const token = "A".repeat(43);
const currentHandle = "B".repeat(42) + "A";
const otherHandle = "D".repeat(42) + "A";
const csrfToken = "C".repeat(42) + "A";
const expiresAtMs = 1_900_000_000_000;

const composedRoot = {
  apiVersion: 1,
  build: {
    browserContract: "composed_reference_game_browser_api/v1",
    profileId: "gamebuddy.composed.reference-game",
  },
  platform: { ...platform },
  // The platform member the shell paints the session, the appearance and the interface language from; without it the
  // page states that it and the GameBuddy answering it do not agree on what a root is.
  platform: {
    apiVersion: 1,
    csrfToken,
    browserSession: { expiresAtMs },
    preference: { revision: 0, appearance: "system", locale: null },
    connection: "available",
  },
  chat: {
    apiVersion: 1,
    build: { browserContract: "tavern_browser_api/v1", profileId: "gamebuddy.chat-core.reference-pipeline" },
    csrfToken,
    browserSession: { expiresAtMs },
    operations: [],
    navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
    selection: { chatHandle: currentHandle, generation: 1, stateRevision: currentHandle },
    chat: {
      companion: { name: "Mira", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
      title: null,
      transcript: [],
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

type ListedCompanion = Readonly<{ handle: string; name: string; isCurrent: boolean }>;
type Projection = Readonly<Record<string, unknown>>;

/** The roster, the mounted companion's own reads, and the inspector's projection. */
async function stubCharacters(
  page: Page,
  companions: readonly ListedCompanion[],
  profiles: Readonly<Record<string, Projection>>,
): Promise<void> {
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(composedRoot)));
  await page.route("**/api/tavern/v1/draft", (route) => route.fulfill(jsonOk({ apiVersion: 1, revision: 0, text: null })));
  await page.route("**/api/tavern/v1/companions", (route) => route.fulfill(jsonOk({ apiVersion: 1, companions })));
  await page.route("**/api/tavern/v1/companions/*/worldbook", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, entries: [] })),
  );
  await page.route("**/api/tavern/v1/companions/*/profile", (route) => {
    const handle = route.request().url().split("/companions/")[1]!.split("/")[0]!;
    return route.fulfill(jsonOk(profiles[handle] ?? absentProfile("Unknown")));
  });
  await page.route("**/api/tavern/v1/persona", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null })),
  );
  await page.route("**/api/tavern/v1/scenario", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, name: null, description: null, preview: null })),
  );
  await page.route("**/api/tavern/v1/greeting", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, present: false, revision: null, label: null, variants: [] })),
  );
  await page.route("**/api/tavern/v1/world-info", (route) =>
    route.fulfill(jsonOk({ state: "none", revision: currentHandle, items: [] })),
  );
  await page.route("**/api/tavern/v1/import-history", (route) => route.fulfill(jsonOk({ apiVersion: 1, entries: [] })));
}

/** The honest "she was made without one" shape, for every group. */
function absentProfile(name: string): Projection {
  return {
    apiVersion: 1,
    name,
    revision: 1,
    persona: { present: false, core: null, interactionStyle: null, expressionStyle: null },
    scenario: { present: false, name: null, description: null },
    greetings: { present: false, label: null, variants: [] },
    worldBook: { apiVersion: 1, present: false, revision: null, entries: [] },
    habits: { present: false, items: [], staleDisabledIds: [] },
  };
}

async function openCharacters(page: Page): Promise<Locator> {
  await page.addInitScript((value) => localStorage.setItem("gamebuddy.tavern.ui-locale", value), "en");
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await page.getByRole("button", { name: "Characters", exact: true }).click();
  const surface = page.getByTestId("characters-surface");
  await expect(surface).toBeVisible();
  return surface;
}

async function openInspector(page: Page, name: string): Promise<Locator> {
  const surface = page.getByTestId("characters-surface");
  await surface.locator(`[data-companion-entry] [data-companion-inspect][aria-label*="${name}"]`).click();
  const drawer = page.getByTestId("companion-inspector");
  await expect(drawer).toBeVisible();
  // The drawer is ready when its own read has landed: the loading line is the one
  // thing every other assertion would otherwise be racing.
  await expect(drawer.locator(".loading-text")).toHaveCount(0);
  return drawer;
}

/**
 * HER HABITS SWITCHES: what she does on her own, and the player's answer to it.
 *
 * The read half is the Host's (a route suite drives the real dispatcher and a real profile file); this is the half the
 * player touches. Three facts the assertions are built on:
 *
 *  - the list is DERIVED, so two rules show as two readable lines and the panel adds nothing of its own;
 *  - a switch sends the WHOLE disabled set with the revision the panel read, and the panel re-renders from the Host's
 *    reply rather than from the click - a switch the file did not take must not look taken;
 *  - "restore" is the empty set, which the Host turns into "the card decides again".
 */
test("a habit switches off through the write route, and restore hands her back to her card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const profile: Projection = {
    ...absentProfile("Keeper"),
    name: "Keeper",
    revision: 4,
    habits: {
      present: true,
      items: [
        { id: "on_idle_tick:sit_seat:enter", text: "闲下来的时候会找张椅子坐下歇歇", disabled: false },
        { id: "on_player_nearby:accompany_player:enter", text: "你在旁边的时候会跟过来陪着你走", disabled: false },
      ],
      staleDisabledIds: [],
    },
  };

  // The write route: the FIRST answer is the Host's re-projection after switching the first rule off, the SECOND is the
  // restore. Every request body is recorded so the assertions can read what the panel actually asked for.
  const bodies: unknown[] = [];
  let calls = 0;
  await page.route("**/api/tavern/v1/companions/*/habits", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill(jsonOk({ apiVersion: 1, profileRevision: 4, ...(profile.habits as object) }));
    bodies.push(JSON.parse(route.request().postData() ?? "null"));
    calls += 1;
    const items = (profile.habits as { items: readonly Readonly<{ id: string; text: string; disabled: boolean }>[] }).items;
    const disabled = calls === 1 ? [items[0]!.id] : [];
    return route.fulfill(
      jsonOk({
        apiVersion: 1,
        profileRevision: 4 + calls,
        items: items.map((item) => ({ ...item, disabled: disabled.includes(item.id) })),
        staleDisabledIds: [],
      }),
    );
  });

  await stubCharacters(
    page,
    [{ handle: currentHandle, name: "Keeper", isCurrent: true }],
    { [currentHandle]: profile },
  );
  await openCharacters(page);
  const drawer = await openInspector(page, "Keeper");

  const section = drawer.locator("[data-companion-inspector-habits]");
  const rows = section.locator("[data-companion-habit-id]");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("闲下来的时候会找张椅子坐下歇歇");

  // Pressing the first switch off: the whole set travels, with the revision the panel read.
  // A CONTROLLED box: its state is the Host's, so a press sends the save and the row changes when the reply lands.
  await rows.first().locator("[data-companion-habit-switch]").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({
    apiVersion: 1,
    expectedProfileRevision: 4,
    disabledHookIds: ["on_idle_tick:sit_seat:enter"],
  });

  // The row shows what the Host said, and the restore control appears because something IS switched off now.
  await expect(rows.first()).toHaveAttribute("data-companion-habit-disabled", "true");
  await expect(section.locator("[data-companion-habits-restore]")).toBeVisible();

  // Restore: the empty set, which the Host turns into "the card decides again".
  await section.locator("[data-companion-habits-restore]").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toEqual({ apiVersion: 1, expectedProfileRevision: 5, disabledHookIds: [] });
  await expect(rows.first()).toHaveAttribute("data-companion-habit-disabled", "false");
  await expect(section.locator("[data-companion-habits-restore]")).toHaveCount(0);
});
