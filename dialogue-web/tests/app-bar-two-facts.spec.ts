/**
 * The app bar carries two facts, each with its own name: the model behind the conversation and the
 * game behind the companion.
 *
 * THE DEFECT (audit item 4). The bar had one badge, and everything it knew was the conversation's
 * model route (`appBarStatus`). A game that disconnected or crashed left the bar reading "Online" -
 * the one claim the player would check when the companion stopped answering in game - because the
 * game's own connection was never a fact the badge carried: `ComposedReferenceGameApp` says the
 * Game connection "has its own drawer ... it is not announced from here".
 *
 * WHAT IS ASSERTED:
 *
 *   1. an active connection and a connected game are TWO badges with two different accessible
 *      names - so a reader that hears "Online" is hearing about the model, and the game fact is
 *      its own word rather than the same light painted twice;
 *   2. a crashed game is stated as disconnected WHILE the model keeps its own word: the pair is
 *      independent, which is the whole point of splitting it;
 *   3. no game session draws no game dot at all (`game.connectionStatus === "none"`): an unlit
 *      badge and a green one must not be the only choices when the fact is "there is no game".
 */
import { type Page, expect, test } from "./frontend-coverage";
import { game, jsonOk, root, token } from "./composed-reference-game-fixtures";
import { messages } from "../src/i18n";
import { MIN_WINDOW } from "./viewport-policy";

const catalogue = messages("en");
const connectionId = `${"E".repeat(42)}A`;

const ACTIVE_CONNECTION = {
  connectionId,
  label: "DeepSeek",
  providerLabel: "DeepSeek",
  modelId: "deepseek-v4-pro",
  modelLabel: "DeepSeek V4 Pro",
  thinkingLevel: "high",
  readiness: "ready",
  baseUrl: null,
  failure: null,
  lastCheckedAtMs: null,
};

const ACTIVE_CONNECTION_ROW = {
  connectionId,
  label: "DeepSeek",
  providerId: "deepseek",
  providerLabel: "DeepSeek",
  configured: true,
  readiness: "ready",
  active: true,
  modelId: "deepseek-v4-pro",
  modelLabel: "DeepSeek V4 Pro",
  thinkingLevel: "high",
  allowedThinkingLevels: ["high", "max"],
  modelIds: null,
  baseUrl: null,
  failure: null,
  lastCheckedAtMs: null,
};

const MODEL_PROFILES = {
  apiVersion: 1,
  recommendedModels: [],
  chat: { revision: 0, thinkingLevel: "high" },
  game: { revision: 0, thinkingLevel: "high" },
};

/** The composed root with the game in one connection state, the conversation's model always active. */
const rootWithGame = (connectionStatus: string) => ({
  ...root,
  game: { ...game, game: { ...game.game, connectionStatus } },
});

async function stub(page: Page, connectionStatus: string): Promise<void> {
  const projection = rootWithGame(connectionStatus);
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(projection)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(projection)));
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 0, text: null })),
  );
  await page.route("**/api/tavern/v1/settings/connection", (route) =>
    route.fulfill(
      jsonOk({
        apiVersion: 1,
        revision: 3,
        active: ACTIVE_CONNECTION,
        connections: [ACTIVE_CONNECTION_ROW],
        providers: [],
      }),
    ),
  );
  await page.route("**/api/tavern/v1/settings/profiles", (route) => route.fulfill(jsonOk(MODEL_PROFILES)));
}

const modelBadge = (page: Page) => page.getByTestId("app-bar-model-status");
const gameBadge = (page: Page) => page.getByTestId("app-bar-game-status");

/** The success paint for the game dot, resolved from the token rather than transcribed. */
async function successPaint(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--success)";
    document.body.appendChild(probe);
    const success = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return success;
  });
}

test("a connected game renders its badge while an idle model stays hidden", async ({ page }) => {
  await stub(page, "connected_idle");
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();

  await expect(modelBadge(page), "idle online status is hidden instead of permanent noise").toHaveCount(0);
  await expect(gameBadge(page)).toHaveAttribute("aria-label", catalogue.gameStatusConnected);
  // The game's own light: the shared success paint is the "connected" claim in the other channel.
  const success = await successPaint(page);
  const gameDot = gameBadge(page).locator(".status-dot");
  await expect(gameDot).toHaveCount(1);
  expect(await gameDot.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(success);
  console.log(
    `[app-bar-two-facts] model="hidden(idle)" game="${await gameBadge(page).getAttribute("aria-label")}"`,
  );

  // THE PHONE CELL: the redundant surface prefix is visually hidden so the companion name keeps room,
  // while staying accessible and keeping the game badge intact.
  await page.setViewportSize(MIN_WINDOW);
  const phone = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".app-bar")!;
    const word = bar.querySelector<HTMLElement>(".app-bar-companion .visually-hidden");
    const name = document.querySelector<HTMLElement>(".app-bar-title")!;
    const wordText = (word?.textContent ?? "").trim();
    return {
      // Name-agnostic sweep: a visible spelling of the surface's word anywhere in the row would be
      // the redundant prefix whatever class it were given.
      prefixVisible: [...bar.querySelectorAll<HTMLElement>(".app-bar-companion *")].some((element) => {
        const rect = element.getBoundingClientRect();
        return (
          element.children.length === 0 &&
          (element.textContent ?? "").trim() === wordText &&
          rect.width > 0 &&
          rect.height > 0
        );
      }),
      wordText,
      nameDrawn: name.checkVisibility(),
      modelDots: document.querySelectorAll('[data-testid="app-bar-model-status"] .status-dot').length,
      gameDots: document.querySelectorAll('[data-testid="app-bar-game-status"] .status-dot').length,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  console.log(`[app-bar-two-facts] min-window ${JSON.stringify(phone)}`);
  expect(phone.prefixVisible, "no redundant visible surface prefix sits beside the companion name").toBe(false);
  expect(phone.wordText, "and the accessible word is still the selected surface's own word").toBe(catalogue.chatPanel);
  expect(phone.nameDrawn, "the companion's name is still drawn beside it").toBe(true);
  expect(phone.modelDots, "idle model renders no green corner dot").toBe(0);
  expect(phone.gameDots, "the game's own light survives the surface's word").toBe(1);
  await expect(modelBadge(page)).toHaveCount(0);
  await expect(gameBadge(page)).toHaveAttribute("aria-label", catalogue.gameStatusConnected);
  expect(phone.pageOverflowX, "and the row still fits the window").toBeLessThanOrEqual(0);
});

test("a crashed game is disconnected while the idle model stays hidden", async ({ page }) => {
  await stub(page, "failed");
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();

  await expect(gameBadge(page)).toHaveAttribute("aria-label", catalogue.gameStatusDisconnected);
  await expect(modelBadge(page)).toHaveCount(0);
  await expect(gameBadge(page).locator(".status-dot")).toHaveAttribute("data-tone", "danger");
});

test("no game session and an idle model hide both status badges", async ({ page }) => {
  await stub(page, "none");
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();

  await expect(gameBadge(page), "no game session renders no permanent badge noise").toHaveCount(0);
  await expect(modelBadge(page), "an idle model renders no permanent badge noise").toHaveCount(0);
  await expect(page.getByTestId("chat-surface")).toHaveAttribute("data-surface", "chat");
});
