/**
 * The player-launched Game surface has no Stop, Disconnect or Endgame controls.
 *
 * In-game stop/disarm owns ending AI authority and GameBuddy never ends the player's world; the
 * player-launched Host mounts none of `game.stop`, `game.disconnect` or `game.endgame`. Offering
 * those controls sent the press to an unmounted route, answered 404, and told the player to
 * restart GameBuddy. The live session's step is the mounted Game read instead.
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

test("a live session offers the mounted reread and no unmounted stop, disconnect or endgame command", async ({ page }) => {
  const mutationRequests: string[] = [];
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...root, game: attachedGame }) }),
  );
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ apiVersion: 1, choices: [] }) }),
  );
  for (const command of ["stop", "disconnect", "endgame"])
    await page.route(`**/api/composed-reference-game/v1/game/${command}`, (route) => {
      mutationRequests.push(command);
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
  await expect(panel.getByTestId("game-endgame-open")).toHaveCount(0);
  const reread = panel.getByTestId("game-reread");
  await expect(reread).toBeVisible();
  const before = gameRead.reads();
  await reread.click();
  await expect.poll(() => gameRead.reads()).toBeGreaterThan(before);
  expect(mutationRequests, "a read-only live session sends no unmounted session mutation").toEqual([]);
  await expect(panel).toContainText("ConnectionConnected");
});
