/**
 * One durable model-profile authority and one UI editor authority, and whether they can disagree.
 *
 * `ModelProfileStore` (`<runtimeRoot>/settings/model-profiles.json`) is the one
 * record; the Settings surface's `ModelProfilesPanel` is the one UI authority for
 * both surfaces' thinking levels (`GET`/`PUT /api/tavern/v1/settings/profiles`):
 *
 *  - the **Game** surface carries no duplicate editor;
 *  - the **Chat** composer's right drawer is a read-only context summary, with no
 *    duplicate editor (testid `chat-model-drawer`);
 *  - the **Settings** surface's `ModelProfilesPanel` holds one editor per surface
 *    (management-panels.tsx).
 *
 * These journeys pin the single authority: saves land on the Settings editors, the
 * other surfaces mount no duplicate editor, and each Settings editor displays its
 * own durable read-back for its own key.
 */
import { type Page, expect, test } from "./frontend-coverage";
import { composedRootFixture } from "./composed-reference-game-fixtures";

const token = "A".repeat(43);
const csrfToken = `${"C".repeat(42)}A`;
const chatHandle = `${"B".repeat(42)}A`;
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
    selection: { chatHandle, generation: 1, stateRevision: chatHandle },
    chat: {
      companion: { name: "Mira", handle: "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDA" },
      title: null,
      transcript: [],
      draft: { revision: 4, present: false },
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

const recommendedModels = [
  {
    providerId: "deepseek",
    providerLabel: "DeepSeek",
    modelId: "deepseek-v4",
    modelLabel: "DeepSeek V4",
    allowedThinkingLevels: ["off", "low", "high", "max"],
    defaultThinkingLevel: "low",
  },
];

function json200(body: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

type Surface = "chat" | "game";
/** The one field a profile still holds: how much that surface reasons before it answers. */
type SurfaceThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** One mounted Host session's model-profile store, at the wire the product uses. */
type ProfileMount = Readonly<{
  store: Record<Surface, { revision: number; thinkingLevel: string }>;
  puts: ReadonlyArray<Record<string, unknown>>;
  gets: { count: number };
}>;

/**
 * Mounts the composed shell with a mutable profile store behind
 * `/api/tavern/v1/settings/profiles`, and the readiness stubs the nav needs.
 * Every GET is counted, so "did it re-read" is a measurement rather than a guess.
 */
async function mountWithProfiles(page: Page, seed: { chat: SurfaceThinkingLevel; game: SurfaceThinkingLevel }): Promise<ProfileMount> {
  const store: ProfileMount["store"] = {
    chat: { revision: 1, thinkingLevel: seed.chat },
    game: { revision: 1, thinkingLevel: seed.game },
  };
  const puts: Array<Record<string, unknown>> = [];
  const gets = { count: 0 };
  const profilesBody = () => ({ apiVersion: 1, chat: store.chat, game: store.game, recommendedModels });

  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(json200(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(json200(composedRoot)));
  await page.route("**/api/tavern/v1/draft", (route) => route.fulfill(json200({ apiVersion: 1, revision: 4, text: null })));
  await page.route("**/api/tavern/v1/settings/language", (route) => route.fulfill(json200({ revision: 1, locale: "en-US" })));
  await page.route("**/api/tavern/v1/settings/voice-preference", (route) =>
    route.fulfill(
      json200({ revision: 1, disclosureVersion: null, consent: "undecided", decidedAtMs: null, outputDevice: null, persona: null }),
    ),
  );
  await page.route("**/api/tavern/v1/settings/voice-devices", (route) => route.fulfill(json200({ devices: [], defaultSelectable: true })));
  // A mounted profile without the connection routes: the Settings surface still
  // renders its model profiles (the read-probe is per group).
  await page.route("**/api/tavern/v1/settings/connection", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "unavailable" }) }),
  );
  await page.route("**/api/tavern/v1/settings/profiles", async (route) => {
    if (route.request().method() === "GET") {
      gets.count += 1;
      await route.fulfill(json200(profilesBody()));
      return;
    }
    const command = route.request().postDataJSON() as {
      surface: Surface;
      expectedRevision: number;
      thinkingLevel: string;
    };
    puts.push(command);
    const current = store[command.surface];
    if (command.expectedRevision !== current.revision) {
      await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "settings_revision_conflict" }) });
      return;
    }
    store[command.surface] = { revision: current.revision + 1, thinkingLevel: command.thinkingLevel };
    await route.fulfill(json200(profilesBody()));
  });

  return { store, puts, gets };
}

/** The Game surface's own editor, read through the DOM the player sees. */
function gameSurfaceEditor(page: Page) {
  return page.getByTestId("game-surface").locator('.surface-model-settings[data-surface="game"]');
}

/** The Chat drawer's read-only context summary. */
function chatDrawerContext(page: Page) {
  return page.getByTestId("chat-model-drawer").locator("[data-chat-drawer-context]");
}

/** The Settings surface's per-surface editors. */
function settingsEditor(page: Page, surface: Surface) {
  return page.getByTestId("settings-surface").locator(`.model-profile-editor[data-model-profile-surface="${surface}"]`);
}

/**
 * The Game entry and the Settings entry both write `"game"`.
 *
 * Sequence: Settings saves `game` → Game surface; Game surface saves `game` →
 * Settings. The value each entry shows after the switch is the durable one, and
 * each switch is one fresh read (the counter proves the remount).
 */
test("the Settings game profile auto-saves independently and Game surface has no duplicate editor", async ({ page }) => {
  const mount = await mountWithProfiles(page, { chat: "low", game: "low" });

  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=settings`);
  const settings = page.getByTestId("settings-surface");
  await expect(settings).toBeVisible();
  const gameEditor = settingsEditor(page, "game");
  await expect(gameEditor).toBeVisible();
  await expect(gameEditor.locator("h3")).toHaveText("Game companion");
  await expect(gameEditor.locator("#model-profile-level-game")).toHaveCount(0);
  await expect(gameEditor.getByRole("button", { name: "Save Game companion" })).toHaveCount(0);
  await expect(gameEditor.getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  const readsBeforeSettingsSave = mount.gets.count;

  await gameEditor.getByRole("button", { name: "High", exact: true }).click();
  await expect.poll(() => mount.puts.length).toBe(1);
  expect(mount.puts[0]).toEqual({
    apiVersion: 1,
    surface: "game",
    expectedRevision: 1,
    thinkingLevel: "high",
  });
  await expect(gameEditor.getByRole("button", { name: "High", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(mount.gets.count, "the Settings entry re-read after its own save").toBe(readsBeforeSettingsSave);

  await page.getByRole("button", { name: "Game", exact: true }).click();
  await expect(page.getByTestId("game-surface")).toBeVisible();
  await expect(gameSurfaceEditor(page)).toHaveCount(0);

  const readsBeforeSettingsReturn = mount.gets.count;
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const returnedGameEditor = settingsEditor(page, "game");
  await expect(returnedGameEditor.locator("#model-profile-level-game")).toHaveCount(0);
  await expect(returnedGameEditor.getByRole("button", { name: "High", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(mount.gets.count, "the Settings entry issued its own fresh read on remount").toBeGreaterThan(readsBeforeSettingsReturn);
});

/**
 * The Chat drawer is a pure read-only summary and the Settings editor is the one
 * authority for the chat profile.
 */
test("the Chat drawer is a read-only summary and the Settings chat editor owns its profile", async ({ page }) => {
  const mount = await mountWithProfiles(page, { chat: "low", game: "low" });

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  const chatSurface = page.getByTestId("chat-surface");
  await expect(chatSurface).toBeVisible();
  await page.getByTestId("chat-model-trigger").click();
  const drawer = page.getByTestId("chat-model-drawer");
  await expect(drawer).toBeVisible();
  await expect(chatDrawerContext(page)).toBeVisible();
  await expect(drawer.locator(".surface-model-settings"), "the drawer mounts no duplicate model editor").toHaveCount(0);
  await expect(drawer.getByLabel("Thinking level"), "the drawer is read-only and offers no thinking level control").toHaveCount(0);
  await expect(drawer.locator("select, input, textarea"), "the drawer holds no editable field").toHaveCount(0);

  // The drawer is modal, so the AppBar cannot switch surfaces while it is open.
  let appBarReachable = true;
  try {
    await page.getByRole("button", { name: "Settings", exact: true }).click({ trial: true, timeout: 1_500 });
  } catch {
    appBarReachable = false;
  }
  expect(appBarReachable, "the modal drawer must intercept the AppBar entry while it is open").toBe(false);

  // Escape closes the drawer.
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  const readsBeforeSettings = mount.gets.count;
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const chatEditor = settingsEditor(page, "chat");
  await expect(chatEditor.locator("h3")).toHaveText("Chat");
  await expect(chatEditor.locator("#model-profile-level-chat")).toHaveCount(0);
  await expect(chatEditor.getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(mount.gets.count, "the Settings entry issued its own fresh read on mount").toBeGreaterThan(readsBeforeSettings);

  await chatEditor.getByRole("button", { name: "High", exact: true }).click();
  await expect.poll(() => mount.puts.length).toBe(1);
  expect(mount.puts[0]).toEqual({
    apiVersion: 1,
    surface: "chat",
    expectedRevision: 1,
    thinkingLevel: "high",
  });
  await expect(chatEditor.getByRole("button", { name: "High", exact: true })).toHaveAttribute("aria-pressed", "true");
  console.log("[profile-freshness] settings->chat editor: settings chat profile saves; drawer holds no duplicate editor");
});

/**
 * The entries edit their own key: a save on one surface never bleeds into the
 * other's displayed profile.
 */
test("each entry edits its own key and a save on one surface leaves the other's displayed profile untouched", async ({ page }) => {
  const mount = await mountWithProfiles(page, { chat: "low", game: "low" });

  await page.goto(`/#profile=composed-reference-game&boot=${token}&panel=settings`);
  const settings = page.getByTestId("settings-surface");
  await expect(settings).toBeVisible();
  await expect(settingsEditor(page, "chat").locator("#model-profile-level-chat")).toHaveCount(0);
  await expect(settingsEditor(page, "chat").getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(settingsEditor(page, "game").locator("#model-profile-level-game")).toHaveCount(0);
  await expect(settingsEditor(page, "game").getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  // The panel is on the Settings surface, and each editor names the surface it
  // edits, so "Game companion" here is the same key the Game surface edits - not
  // a second, mislabelled profile.
  await expect(settingsEditor(page, "game").locator("h3")).toHaveText("Game companion");

  // A Settings write to `game` only moves the `game` profile.
  await settingsEditor(page, "game").getByRole("button", { name: "Max", exact: true }).click();
  await expect.poll(() => mount.puts.length).toBe(1);
  expect(mount.puts[0]).toMatchObject({ surface: "game" });
  await expect(settingsEditor(page, "chat").getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(mount.store.chat.thinkingLevel).toBe("low");
  expect(mount.store.game.thinkingLevel).toBe("max");

  // The chat profile is untouched and its Settings editor still shows it; the Chat
  // drawer is a read-only summary with no duplicate editor to disagree with it.
  await expect(settingsEditor(page, "chat").getByRole("button", { name: "Low", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByTestId("chat-model-trigger").click();
  const drawer = page.getByTestId("chat-model-drawer");
  await expect(drawer).toBeVisible();
  await expect(chatDrawerContext(page)).toBeVisible();
  await expect(drawer.locator(".surface-model-settings")).toHaveCount(0);
  expect(mount.store.chat.thinkingLevel).toBe("low");
  console.log("[profile-freshness] cross-key: game-only write leaves chat profile low and drawer read-only");
});
