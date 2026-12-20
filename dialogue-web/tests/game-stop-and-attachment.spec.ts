/**
 * The player-launched Game surface's live-session controls.
 *
 * The player-launched profile mounts only the Game state read, the Stardew settings routes and
 * discovery; `game.stop`, `game.disconnect` and `game.endgame` are unmounted. In-game stop owns
 * ending AI authority and GameBuddy never ends the player's world, so the live attached session
 * offers the mounted reread and none of those mutation controls.
 */
import { expect, test } from "./frontend-coverage";
import { draft, game, openGameDrawer, root, stubGameRead, token } from "./composed-reference-game-fixtures";

const attachedGame = {
  ...game,
  game: {
    ...game.game,
    attachment: { status: "attached", generation: 1 },
    connectionStatus: "connected_idle",
  },
};

test("a live attached session offers the mounted reread and stays independent from Chat", async ({ page }) => {
  let stopRequests = 0;
  let disconnectRequests = 0;
  let endgameRequests = 0;
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...root, game: attachedGame }) }),
  );
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ apiVersion: 1, choices: [] }) }),
  );
  await page.route("**/api/composed-reference-game/v1/game/stop", (route) => {
    stopRequests += 1;
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "not_found" }) });
  });
  await page.route("**/api/composed-reference-game/v1/game/disconnect", (route) => {
    disconnectRequests += 1;
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "not_found" }) });
  });
  await page.route("**/api/composed-reference-game/v1/game/endgame", (route) => {
    endgameRequests += 1;
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "not_found" }) });
  });
  await page.route("**/api/composed-reference-game/v1/state", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...root, game: attachedGame }) }),
  );
  const gameRead = await stubGameRead(page, attachedGame);
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(draft) }),
  );

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await openGameDrawer(page);
  const panel = page.getByRole("region", { name: "Game state" });
  await expect(panel.getByTestId("game-stop")).toHaveCount(0);
  await expect(panel.getByTestId("game-disconnect")).toHaveCount(0);
  await expect(panel.getByTestId("game-endgame")).toHaveCount(0);
  const reread = panel.getByTestId("game-reread");
  await expect(reread).toBeVisible();
  const before = gameRead.reads();
  await reread.click();
  await expect.poll(() => gameRead.reads()).toBeGreaterThan(before);
  await expect(panel).toContainText("ConnectionConnected");
  expect([stopRequests, disconnectRequests, endgameRequests], "no unmounted session mutation is sent").toEqual([0, 0, 0]);
  // The conversation is a peer surface, so proving it stayed independent of the
  // Game surface means returning to it and finding it untouched.
  await page.goBack();
  await expect(page.getByTestId("chat-surface")).toBeVisible();
  await expect(page.getByText("A durable delegated draft.")).toBeVisible();
});

test("a degraded attached projection still offers no unmounted Stop, Disconnect or Endgame", async ({ page }) => {
  const failedGame = {
    ...attachedGame,
    game: { ...attachedGame.game, connectionStatus: "failed" },
  };
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...root, game: failedGame }) }),
  );
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ apiVersion: 1, choices: [] }) }),
  );
  await page.route("**/api/composed-reference-game/v1/state", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...root, game: failedGame }) }),
  );
  await stubGameRead(page, failedGame);
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(draft) }),
  );

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await openGameDrawer(page);
  const panel = page.getByRole("region", { name: "Game state" });
  await expect(panel).toContainText("ConnectionConnection failed");
  await expect(panel.getByTestId("game-stop")).toHaveCount(0);
  await expect(panel.getByTestId("game-disconnect")).toHaveCount(0);
  await expect(panel.getByTestId("game-endgame")).toHaveCount(0);
  await expect(panel.getByTestId("game-resume")).toBeVisible();
});
