import { type Page, expect, test } from "./frontend-coverage";
import { composedRootFixture } from "./composed-reference-game-fixtures";
import { MAX_GAME_PROMPT_ADDITION_CHARS } from "../src/management-pipeline-api";

const token = "A".repeat(43);
const csrfToken = `${"C".repeat(42)}A`;
const chatHandle = `${"B".repeat(42)}A`;
const companionHandle = "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA";
const expiresAtMs = 1_900_000_000_000;

const composedRoot = {
  ...composedRootFixture({
    chat: {
      apiVersion: 1,
      build: { browserContract: "tavern_browser_api/v1", profileId: "gamebuddy.chat-core.reference-pipeline" },
      csrfToken,
      browserSession: { expiresAtMs },
      operations: [
        { operationId: "chat.submit", labelKey: "tavern.operation.submit", availability: "available", routeId: "chat.submit" },
      ],
      navigation: [{ itemId: "chat", labelKey: "tavern.nav.chat", availability: "available" }],
      selection: { chatHandle, generation: 1, stateRevision: chatHandle },
      chat: {
        companion: { name: "琥珀", handle: companionHandle },
        title: null,
        transcript: [],
        draft: { revision: 4, present: true },
        turn: null,
        worldInfo: null,
      },
      memory: { readAvailable: false, mutationAvailable: false, projectionRevision: null },
      eventStream: null,
    },
  }),
  platform: {
    apiVersion: 1,
    csrfToken,
    browserSession: { expiresAtMs },
    preference: { revision: 0, appearance: "system", locale: "zh-CN" },
    connection: "available",
  },
};

function json200(body: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

async function stubRoutes(page: Page, options: Readonly<{ rejectPromptSave?: boolean }> = {}) {
  let promptReads = 0;
  let profileReads = 0;
  const writes: Array<{ path: string; body: Record<string, unknown>; csrf: string | null }> = [];
  let currentHabitItems = [
    { id: "on_idle_tick:sit_seat:enter", text: "闲着时找张椅子坐下歇歇", disabled: false },
    { id: "on_weather_rain:express_emote:enter", text: "下雨天站在屋外冒个反应", disabled: false },
  ];

  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(json200(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(json200(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/game", (route) => route.fulfill(json200(composedRoot.game)));
  await page.route("**/api/composed-reference-game/v1/game/settings", (route) =>
    route.fulfill(json200({ apiVersion: 1, revision: 1, families: [], deniedFamilies: [], coopMinimumPlayers: 2, playerWindowMode: "minimized" })),
  );
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill(json200({ apiVersion: 1, revision: 4, text: "" })),
  );
  await page.route("**/api/tavern/v1/settings/profiles", (route) =>
    route.fulfill(json200({ apiVersion: 1, recommendedModels: [], chat: { revision: 0, thinkingLevel: "off" }, game: { revision: 0, thinkingLevel: "off" } })),
  );
  await page.route("**/api/tavern/v1/settings/game-prompt", async (route) => {
    const req = route.request();
    if (req.method() !== "PUT") {
      promptReads += 1;
      await route.fulfill(json200({ revision: 1, addition: "草莓留着进小桶。" }));
      return;
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    writes.push({ path: new URL(req.url()).pathname, body, csrf: req.headers()["x-csrf-token"] ?? null });
    if (options.rejectPromptSave) {
      await route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        body: JSON.stringify({ code: "revision_conflict", detail: "stale revision" }),
      });
      return;
    }
    await route.fulfill(json200({ revision: 2, addition: String(body.addition ?? "") }));
  });
  await page.route(`**/api/tavern/v1/companions/${companionHandle}/profile`, async (route) => {
    profileReads += 1;
    await route.fulfill(
      json200({
        apiVersion: 1,
        name: "琥珀",
        revision: 3,
        persona: { present: false, core: null, interactionStyle: null, expressionStyle: null },
        scenario: { present: false, name: null, description: null },
        greetings: { present: false, label: null, variants: [] },
        worldBook: { apiVersion: 1, present: false, revision: null, entries: [] },
        habits: { present: true, items: currentHabitItems, staleDisabledIds: [] },
      }),
    );
  });
  await page.route(`**/api/tavern/v1/companions/${companionHandle}/habits`, async (route) => {
    const req = route.request();
    const body = req.postDataJSON() as { disabledHookIds: string[]; expectedProfileRevision: number };
    writes.push({ path: new URL(req.url()).pathname, body, csrf: req.headers()["x-csrf-token"] ?? null });
    const disabled = new Set(body.disabledHookIds);
    currentHabitItems = currentHabitItems.map((item) => ({ ...item, disabled: disabled.has(item.id) }));
    await route.fulfill(json200({ apiVersion: 1, profileRevision: 4, items: currentHabitItems, staleDisabledIds: [] }));
  });

  return { getPromptReads: () => promptReads, getProfileReads: () => profileReads, writes };
}

test("Game surface exposes lazy everyday rules & habit switches with draft preservation on failure", async ({ page }) => {
  const stub = await stubRoutes(page);
  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=game`);

  const disclosure = page.getByTestId("game-companion-preferences");
  await expect(disclosure).toBeVisible();
  expect(stub.getPromptReads(), "closed disclosure does not fetch on boot").toBe(0);
  expect(stub.getProfileReads(), "closed disclosure does not fetch companion profile on boot").toBe(0);

  await disclosure.locator("summary").click();
  const field = disclosure.locator("#game-surface-prompt-addition");
  await expect(field).toHaveValue("草莓留着进小桶。");
  await expect(disclosure.locator("[data-game-preferences-count]")).toContainText(String(MAX_GAME_PROMPT_ADDITION_CHARS));
  await expect(disclosure.locator("[data-game-preferences-effective]")).toBeVisible();

  const updatedRule = "草莓留着进小桶，下雨天不急着出门。";
  await field.fill(updatedRule);
  await disclosure.locator("[data-game-preferences-save]").click();
  await expect.poll(() => stub.writes.some((w) => w.path === "/api/tavern/v1/settings/game-prompt")).toBe(true);
  const promptWrite = stub.writes.find((w) => w.path === "/api/tavern/v1/settings/game-prompt")!;
  expect(promptWrite.body).toEqual({ expectedRevision: 1, addition: updatedRule });
  expect(promptWrite.csrf).toBe(csrfToken);

  const habitSwitch = disclosure.locator("[data-companion-habit-id='on_weather_rain:express_emote:enter'] [data-companion-habit-switch]");
  await expect(habitSwitch).toBeChecked();
  await habitSwitch.click();
  await expect.poll(() => stub.writes.some((w) => w.path === `/api/tavern/v1/companions/${companionHandle}/habits`)).toBe(true);
  await expect(habitSwitch).not.toBeChecked();
});

test("Game surface everyday rule save failure keeps player draft intact", async ({ page }) => {
  const stub = await stubRoutes(page, { rejectPromptSave: true });
  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=game`);
  const disclosure = page.getByTestId("game-companion-preferences");
  await disclosure.locator("summary").click();

  const field = disclosure.locator("#game-surface-prompt-addition");
  await expect(field).toHaveValue("草莓留着进小桶。");
  const unsaved = "最后两排留给我，先别帮我动。";
  await field.fill(unsaved);
  await disclosure.locator("[data-game-preferences-save]").click();
  await expect.poll(() => stub.writes.length).toBe(1);
  await expect(disclosure.locator("[data-game-preferences-notice='problem']")).toBeVisible();
  await expect(field, "player words remain intact after failed save").toHaveValue(unsaved);
});
