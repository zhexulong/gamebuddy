import { expect, test, type Page } from "./frontend-coverage";
import { messages } from "../src/i18n";
import { composedRootFixture } from "./composed-reference-game-fixtures";

/**
 * The end-or-recover half of the Game surface, driven the way a player drives it.
 *
 * `tests/frontend-coverage-surface.md` ranked `GameStatePanel.tsx` first on the
 * strength of one fact: 54% of it was covered, and the uncovered half was
 * *entirely* the half a player needs **when things have gone wrong** - the Endgame
 * arm/confirm pair, a Stop that did not succeed, a Disconnect that did not
 * succeed, and the three ways out of a failed Resume. The gate in
 * `tests/game-lifecycle-launch-gate.test.mjs` now proves the state machine offers
 * every state a forward action; these journeys prove the controls that carry them
 * actually work over the real shell, and that the player reads what happened.
 *
 * Every test here asserts two things, and never one without the other: **the
 * sentence the player reads** and **what they can press next**. A journey that
 * only checks the sentence would pass over a state with nothing to press.
 */

const token = "A".repeat(43);
const csrfToken = `${"C".repeat(42)}A`;
const chatHandle = `${"B".repeat(42)}A`;
const companionHandle = `${"D".repeat(42)}A`;
const expiresAtMs = 1_900_000_000_000;

const jsonOk = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const chat = {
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
    companion: { name: "Mira", handle: companionHandle },
    title: null,
    transcript: [],
    draft: { revision: 4, present: true },
    turn: null,
    worldInfo: null,
  },
  memory: { readAvailable: true, mutationAvailable: true, projectionRevision: null },
  eventStream: null,
};

/** The Host's Game projection, as one mutable record the routes answer from. */
type GameFacts = Readonly<Record<string, unknown>>;

const ATTACHED_CONNECTED: GameFacts = {
  prerequisites: { status: "met", detectedGame: "Stardew Valley" },
  instance: { status: "running", gameTitle: "Stardew Valley", generation: 1 },
  compatibility: { status: "compatible", message: null },
  attachment: { status: "attached", generation: 1 },
  connectionStatus: "connected_idle",
  actionAuthority: "active",
  role: "companion",
  companionName: "Mira",
  selectedWorld: "The Farm",
  selectedSave: "Save One",
  capabilitySummary: { status: "not_measured", reason: "no_attached_runtime" },
  latestOutcome: "none",
};

function gameProjection(facts: GameFacts) {
  return {
    apiVersion: 1,
    build: { browserContract: "game_browser_api/v1", profileId: "gamebuddy.game.preview" },
    csrfToken,
    browserSession: { expiresAtMs },
    game: facts,
  };
}

function composedRoot(facts: GameFacts) {
  return {
    ...composedRootFixture(),
    chat,
    game: gameProjection(facts),
  };
}

/** The Host routes, answered from one mutable fact record so a journey can move it mid-run. */
async function stubHost(page: Page, facts: GameFacts): Promise<void> {
  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(composedRoot(facts))));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(composedRoot(facts))));
  // The panel's own reads are the Game slice's: `/state` above answers the mount's arrival read, and every
  // read a Game command takes - the confirmation read, the stale-generation reconciliation, the bounded
  // convergence of a resume or a reopen - arrives here.
  await page.route("**/api/composed-reference-game/v1/game", (route) => route.fulfill(jsonOk(gameProjection(facts))));
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "state_unavailable" }),
    }),
  );
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 4, text: "A durable delegated draft." })),
  );
}

const openGame = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Game", exact: true }).click();
  await expect(page.getByTestId("game-surface")).toBeVisible();
};

const panelOf = (page: Page) => page.getByTestId("game-state-panel");

/* ==========================================================================
   1. The live player-launched session: the mounted read is the only step,
      because the Host mounts no stop, disconnect or endgame operation.
   ========================================================================== */

test("a live attached player-launched session offers the mounted reread and none of the unmounted session mutations", async ({ page }) => {
  const mutationRequests: string[] = [];
  await stubHost(page, ATTACHED_CONNECTED);
  for (const command of ["stop", "disconnect", "endgame"])
    await page.route(`**/api/composed-reference-game/v1/game/${command}`, (route) => {
      mutationRequests.push(command);
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ code: "not_found" }),
      });
    });

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);
  await expect(panel.getByTestId("game-stop")).toHaveCount(0);
  await expect(panel.getByTestId("game-disconnect")).toHaveCount(0);
  await expect(panel.getByTestId("game-endgame")).toHaveCount(0);
  await expect(panel.getByTestId("game-endgame-open")).toHaveCount(0);
  const reread = panel.getByTestId("game-reread");
  await expect(reread).toBeVisible();
  await reread.click();
  await page.waitForTimeout(100);
  expect(mutationRequests, "no unmounted session mutation is sent").toEqual([]);
  await expect(panel).toContainText("ConnectionConnected");
});

/* ==========================================================================
   4. A failed Resume, and the three ways out. This is the one the coverage
      report called out as the explicit recovery surface, and the one where a
      wrong answer strands a player.
   ========================================================================== */

/**
 * A dropped connection with no attempt of this surface's own yet: the state the
 * `Resume game` control belongs to. `latestOutcome` stays `none` because the Host's
 * own failed outcome is a different fact - it withdraws the restore control rather
 * than offering it, which is the rule `deriveGameSessionControls` keeps.
 */
const attachedDropped: GameFacts = { ...ATTACHED_CONNECTED, connectionStatus: "failed" };

test("a failed Resume offers Retry, Cancel and Start new game, and each one carries the player forward", async ({
  page,
}) => {
  const resumeKeys: string[] = [];
  let cancelRequests = 0;
  let createRequests = 0;
  let facts: GameFacts = attachedDropped;
  await stubHost(page, attachedDropped);  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(composedRoot(facts))));
  await page.route("**/api/composed-reference-game/v1/game", (route) => route.fulfill(jsonOk(gameProjection(facts))));
  await page.route("**/api/composed-reference-game/v1/game/resume", async (route) => {
    const command = route.request().postDataJSON() as { idempotencyKey: string };
    resumeKeys.push(command.idempotencyKey);
    await route.fulfill(jsonOk({ apiVersion: 1, status: "unavailable" }));
  });
  await page.route("**/api/composed-reference-game/v1/game/resume/cancel", async (route) => {
    cancelRequests += 1;
    expect(route.request().postDataJSON()).toMatchObject({ expectedAttachmentGeneration: 1 });
    // The epoch is settled: the authoritative projection is the honest
    // disconnected shape, and the session stays resumable.
    facts = { ...ATTACHED_CONNECTED, connectionStatus: "disconnected" };
    await route.fulfill(jsonOk({ apiVersion: 1, status: "cancelled" }));
  });
  await page.route("**/api/composed-reference-game/v1/game/create", async (route) => {
    createRequests += 1;
    await route.fulfill(jsonOk({ apiVersion: 1, status: "unavailable", gameSessionId: null }));
  });

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);

  // The restore control is what a player presses first, and pressing it fails.
  await panel.getByTestId("game-resume").click();
  await expect.poll(() => resumeKeys.length).toBe(1);
  await expect(panel).toContainText("The game could not be resumed right now. Reload the page or try again later.");

  // Way out 1: Retry. It is the same command replayed under the same
  // generation-bound key, and the surface still offers the other two after.
  const retry = panel.getByTestId("game-resume");
  await expect(retry).toBeVisible();
  await expect(retry).toHaveText("Retry");
  await expect(panel.getByTestId("game-resume-cancel")).toBeVisible();
  await expect(panel.getByTestId("game-create")).toBeVisible();
  await retry.click();
  await expect.poll(() => resumeKeys.length).toBe(2);
  expect(resumeKeys[1], "Retry replays the exact attempt's key, not a second command").toBe(resumeKeys[0]);

  // Way out 2: Start new game. It opens the form, and the form's own failure keeps
  // the three ways out on screen - a failed create is not a one-way door either.
  await panel.getByTestId("game-create").click();
  await expect(panel.getByText("Start a new game session")).toBeVisible();
  await expect(panel.getByLabel("Continuity binding")).toBeVisible();
  await panel.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => createRequests).toBe(1);
  await expect(panel).toContainText("could not be created right now");
  await expect(panel.getByText("Retry", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("game-resume-cancel")).toBeVisible();
  await expect(panel.getByTestId("game-create")).toBeVisible();

  // Way out 3: Cancel. It settles the reconnect, and the surface comes back to a
  // resumable session rather than a blank panel.
  await panel.getByTestId("game-resume-cancel").click();
  await expect.poll(() => cancelRequests).toBe(1);
  await expect(panel).toContainText("ConnectionDisconnected");
  await expect(panel.getByText("Retry", { exact: true })).toHaveCount(0);
  await expect(panel.getByTestId("game-resume")).toHaveText("Resume game");
  await expect(panel).not.toContainText("could not be resumed");
});

test("Cancel failing still leaves the player a way forward, and says which one failed", async ({ page }) => {
  // The second-order failure: the recovery rollup itself refused. The surface must
  // not withdraw the controls on the strength of a failed cancel.
  await stubHost(page, attachedDropped);
  await page.route("**/api/composed-reference-game/v1/game/resume", async (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, status: "unavailable" })),
  );
  await page.route("**/api/composed-reference-game/v1/game/resume/cancel", async (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ code: "state_unavailable" }),
    }),
  );

  await page.goto(`#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);

  await panel.getByTestId("game-resume").click();
  await expect(panel.getByTestId("game-resume-cancel")).toBeVisible();
  await panel.getByTestId("game-resume-cancel").click();
  await expect(panel).toContainText(
    "The reconnect could not be cancelled. The latest authoritative game state is shown.",
  );

  // Every way out is still offered: the failed cancel did not consume them.
  await expect(panel.getByText("Retry", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("game-resume-cancel")).toBeVisible();
  await expect(panel.getByTestId("game-create")).toBeVisible();
});

/* ==========================================================================
   4b. The Start-new-game form is a region that one control shows and hides, so
       that control is a disclosure: it has to say which region it owns and
       whether the region is open. The region is read from the id the attribute
       names, so a later rename of the id keeps the assertion meaningful.
   ========================================================================== */
test("Start new game says which region it opens and whether that region is open", async ({ page }) => {
  await stubHost(page, attachedDropped);
  // The create control is the rollup's third way out of a resume this surface
  // watched fail, so the journey takes the same step a player does to reach it.
  await page.route("**/api/composed-reference-game/v1/game/resume", async (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, status: "unavailable" })),
  );

  await page.goto(`#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);
  await panel.getByTestId("game-resume").click();
  const control = panel.getByTestId("game-create");
  await expect(control).toBeVisible();
  const regionId = await control.getAttribute("aria-controls");

  // Closed: the region is not rendered at all, and the control still says which
  // region it would open and that it is not open.
  await expect(control).toHaveAttribute("aria-expanded", "false");
  expect(regionId, "the control names the region it opens").toBe("game-create-form");
  await expect(page.locator(`#${regionId}`)).toHaveCount(0);

  await control.click();

  // Open: the same control, the same region id, and the region that id names is
  // the create form itself - the fields the player fills in.
  await expect(control).toHaveAttribute("aria-expanded", "true");
  expect(await control.getAttribute("aria-controls"), "opening does not re-point the control").toBe(regionId);
  const region = page.locator(`#${regionId}`);
  await expect(region).toBeVisible();
  await expect(region.getByText("Start a new game session")).toBeVisible();
  await expect(region.getByLabel("Continuity binding")).toBeVisible();

  // Pressing it again closes the same region, and the control says so.
  await control.click();
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(`#${regionId}`)).toHaveCount(0);
});

/* ==========================================================================
   5. A launch that failed for good. The step out of it is a fresh GameBuddy,
      which is not a control on this page - so the surface has to say so.
   ========================================================================== */

test("a launch that failed for good names the only step out of it instead of a guide it cannot carry out", async ({
  page,
}) => {
  await stubHost(page, {
    ...ATTACHED_CONNECTED,
    instance: { status: "crashed", gameTitle: "Stardew Valley", generation: 0 },
    attachment: { status: "none", generation: 0 },
    connectionStatus: "none",
    actionAuthority: "unavailable",
    latestOutcome: "failed",
  });

  await page.goto(`#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);

  // The state says what happened and what the step is, in one sentence that names quitting
  // GameBuddy itself rather than a control that could only fail - and says that no control on this
  // page lifts the lock and that reloading does not either.
  const quarantined = panel.getByTestId("game-launch-quarantined");
  await expect(quarantined).toBeVisible();
  // The sentence names where the control is carried out (the tray icon), because the panel's own guide
  // used to say "quit GameBuddy itself" while offering no control that could do it.
  await expect(quarantined).toContainText("quit GameBuddy itself from its tray icon");
  await expect(quarantined).toContainText("no control on this page lifts it");
  await expect(quarantined).toContainText("no control on this page lifts it");
  await expect(quarantined).toContainText("reloading this page does not either");
  await expect(panel).toContainText("Last resultDid not complete");
  await expect(panel).toContainText("InstanceStardew Valley");

  // And the getting-going guide is held back: every control in it is refused for
  // the life of this Host process, so showing it would be the trap design/26 §1
  // rules out - a control that can only fail on press.
  await expect(panel.getByTestId("game-start-guide")).toHaveCount(0);
  await expect(panel.getByTestId("game-activate")).toHaveCount(0);
  await expect(panel.getByTestId("game-setup")).toHaveCount(0);
  await expect(panel.getByTestId("game-launch")).toHaveCount(0);
});

/* ==========================================================================
   5b. A game the player ended. The Host watched it end, so it holds an attempt it
       can hand back: the state shows the ending and offers the step that starts
       another one.
   ========================================================================== */

test("a game the player ended shows the ending and offers the step that starts another one", async ({ page }) => {
  await stubHost(page, {
    ...ATTACHED_CONNECTED,
    instance: { status: "stopped", gameTitle: "Stardew Valley", generation: 0, playerHostExitCode: 0 },
    attachment: { status: "none", generation: 0 },
    connectionStatus: "none",
    actionAuthority: "unavailable",
  });

  await page.goto(`#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);
  const en = messages("en");

  // The fact that selects this state is the exit the Host published: `stopped` is the OS's
  // normal termination reported by the Guardian, so the state says the game ended rather than
  // telling the player their launch failed.
  await expect(panel).toContainText("Ended (exit code 0)");

  // The attempt is over and the Host holds the ending, so the step is the one a first run starts
  // with: the press that hands attempt 1 back and stages the next instance
  // (`settleEndedAttempt`, then the reservation that takes the registration's next number).
  await expect(panel.getByTestId("game-start-guide")).toBeVisible();
  await expect(panel.getByTestId("game-activate")).toBeVisible();

  // …and the sentence that sent the player to quit GameBuddy is not borrowed: it asks them to close a
  // game that is already gone, and a restart is not the step here.
  await expect(panel.getByTestId("game-launch-quarantined")).toHaveCount(0);
  await expect(panel).not.toContainText(en.gameLaunchQuarantined);
});

/* ==========================================================================
   6. Waiting on the game. A state with no control is only safe when the
      surface says the wait is the wait.
   ========================================================================== */

test("a game that has not handed over a session says the wait, rather than showing a guide that cannot proceed", async ({
  page,
}) => {
  await stubHost(page, {
    ...ATTACHED_CONNECTED,
    instance: { status: "launching", gameTitle: "Stardew Valley", generation: 1 },
    attachment: { status: "none", generation: 0 },
    connectionStatus: "none",
    actionAuthority: "unavailable",
  });

  await page.goto(`#profile=composed-reference-game&boot=${token}`);
  await openGame(page);
  const panel = panelOf(page);

  const waiting = panel.getByTestId("game-waiting-for-game");
  await expect(waiting).toBeVisible();
  await expect(waiting).toContainText("Waiting for the game to hand this window your farm.");
});
