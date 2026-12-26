/**
 * Shared premises (Continuity × save) in the Memory surface: the player can read, edit and lock
 * the save-bound promise and pause/resume automatic rewriting, each through the panel's own
 * `memory.mutate` command.
 */
import { expect, test } from "./frontend-coverage";
import { token, draft, root } from "./composed-reference-game-fixtures";

const projectionRevision = `${"S".repeat(42)}A`;
const updatedProjectionRevision = `${"T".repeat(42)}A`;
const saveId = "save-shared-1";
const initialText = "农舍门口那张木椅留给两个人傍晚歇脚。";
const editedText = "木椅留给傍晚歇脚；小桶边上的位置别乱放工具。";

test("shared premises for one save are legible and editable through memory.mutate with lock and pause controls", async ({ page }) => {
  const writes: Array<{ body: unknown; csrf: string | undefined }> = [];
  let shared: Record<string, unknown> = {
    saveId,
    premisesText: initialText,
    origin: "historian",
    playerLocked: false,
    autoUpdatePaused: false,
    revision: 1,
  };
  let revision = projectionRevision;

  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(root) }),
  );
  await page.route("**/api/tavern/v1/draft", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(draft) }),
  );
  await page.route("**/api/tavern/v1/memory", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          apiVersion: 1,
          projectionRevision: revision,
          memories: [],
          chapters: [],
          notes: [],
          sharedPremises: [shared],
        }),
      });
      return;
    }
    const body = request.postDataJSON() as Record<string, unknown>;
    writes.push({ body, csrf: request.headers()["x-csrf-token"] });
    const nextRevision =
      typeof body.expectedProjectionRevision === "string" && body.expectedProjectionRevision !== revision
        ? (() => {
            throw new Error("unexpected_projection_revision");
          })()
        : updatedProjectionRevision;
    if (body.operation === "shared_premises_edit") {
      shared = {
        ...shared,
        premisesText: String(body.content),
        origin: "player",
        playerLocked: true,
        autoUpdatePaused: true,
        revision: Number(shared.revision) + 1,
      };
    } else if (body.operation === "shared_premises_lock") {
      shared = { ...shared, playerLocked: body.locked === true, revision: Number(shared.revision) + 1 };
    } else if (body.operation === "shared_premises_pause") {
      shared = { ...shared, autoUpdatePaused: body.paused === true, revision: Number(shared.revision) + 1 };
    }
    revision = nextRevision;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        apiVersion: 1,
        projectionRevision: revision,
        memories: [],
        chapters: [],
        notes: [],
        sharedPremises: [shared],
      }),
    });
  });

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const surface = page.getByTestId("memory-surface");
  await expect(surface).toBeVisible();
  const section = surface.locator("[data-memory-shared-premises]");
  await expect(section).toBeVisible();
  await expect(section).toContainText("Each save carries its own shared promise");
  const row = section.locator(`[data-memory-shared-premise="${saveId}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator("[data-shared-premises-origin]")).toHaveText("Historian");
  const field = row.getByRole("textbox", { name: `Shared promise: ${saveId}` });
  await expect(field).toHaveValue(initialText);

  await field.fill(editedText);
  await row.getByRole("button", { name: "Save promise & lock", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]?.body).toEqual({
    apiVersion: 1,
    operation: "shared_premises_edit",
    expectedProjectionRevision: projectionRevision,
    saveId,
    content: editedText,
  });
  await expect(row).toContainText(editedText);
  await expect(row.locator("[data-shared-premises-locked]")).toHaveText("Locked");
  await expect(row.locator("[data-shared-premises-paused]")).toHaveText("Auto-update paused");

  await row.getByRole("button", { name: "Resume auto-update", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]?.body).toEqual({
    apiVersion: 1,
    operation: "shared_premises_pause",
    expectedProjectionRevision: updatedProjectionRevision,
    saveId,
    paused: false,
  });
  await expect(row.locator("[data-shared-premises-paused]")).toHaveText("Auto-update on");

  await row.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]?.body).toEqual({
    apiVersion: 1,
    operation: "shared_premises_lock",
    expectedProjectionRevision: updatedProjectionRevision,
    saveId,
    locked: false,
  });
  await expect(row.locator("[data-shared-premises-locked]")).toHaveText("Unlocked");
});
