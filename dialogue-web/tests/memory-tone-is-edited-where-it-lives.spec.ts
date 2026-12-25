import { expect, test } from "./frontend-coverage";
import { csrfToken, draft, root, token } from "./composed-reference-game-fixtures";

/**
 * WHERE THE RELATIONSHIP TONE LIVES IS WHERE IT IS EDITED (Gate D, Slice 3.3).
 *
 * <p>
 * The tone is not a second store: it is the interaction memory the player PINNED, and the panel that lists memories is
 * therefore its only editor. The Host side of that claim is asserted elsewhere (`relationship-tone.test.ts` for the
 * refusals, `relationship-tone-source.test.ts` for the newest-valid-pinned-row read through the real managed service).
 * What only a browser can say is that the row is legible as her standing stance on the panel, and that a player's edit
 * travels through the same `memory.mutate` line every other memory does.
 * </p>
 * <p>
 * The failure this holds down: a tone the panel renders but cannot save (a read-only projection), or a save that posts a
 * hand-written command instead of the panel's - either way the player would "edit" her stance and nothing would reach the
 * record the prompt reads.
 * </p>
 */

const projectionRevision = `${"M".repeat(42)}A`;
const nextProjectionRevision = `${"P".repeat(42)}A`;
const toneHandle = `${"N".repeat(42)}A`;
const toneTitle = "How we stand with each other";
const toneText = "她最近说话比平时更直接，也总先问一句你今天怎么样。";
const editedText = "她学会在忙的时候也回一句，不再一声不响地走开。";

test("her own tone is legible on the panel and edited through memory.mutate", async ({ page }) => {
  const writes: Array<{ body: unknown; csrf: string | undefined }> = [];
  let memories: ReadonlyArray<Record<string, unknown>> = [
    {
      handle: toneHandle,
      title: toneTitle,
      content: toneText,
      category: "interaction",
      status: "permanent",
      origin: "companion",
      pinned: true,
    },
  ];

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
        body: JSON.stringify({ apiVersion: 1, projectionRevision, memories, chapters: [], notes: [] }),
      });
      return;
    }
    writes.push({ body: request.postDataJSON(), csrf: request.headers()["x-csrf-token"] });
    // The validated mutation response IS the durable read-back: the row comes back as the store holds it.
    memories = [{ ...memories[0], content: editedText }] as ReadonlyArray<Record<string, unknown>>;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ apiVersion: 1, projectionRevision: nextProjectionRevision, memories, chapters: [], notes: [] }),
    });
  });

  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const surface = page.getByTestId("memory-surface");
  await expect(surface).toBeVisible();

  // Legible as her stance: the row the Host holds is drawn with the interaction badge and its own words.
  const row = surface.locator(`[data-memory-handle="${toneHandle}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator(`[data-memory-category="interaction"]`)).toBeVisible();
  await expect(row).toContainText(toneText);

  // Editable in place, through the panel's own line: the whole command travels, with the revision it read and the
  // broker's CSRF token - so a second panel cannot silently overwrite this one.
  await row.locator("[data-draft-revealer]").click();
  const field = row.getByRole("textbox", { name: `Memory content: ${toneTitle}` });
  await field.fill(editedText);
  await row.getByRole("button", { name: "Save", exact: true }).click();

  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]?.body).toEqual({
    apiVersion: 1,
    operation: "update",
    expectedProjectionRevision: projectionRevision,
    handle: toneHandle,
    content: editedText,
  });
  expect(writes[0]?.csrf).toBe(csrfToken);

  // The panel shows the Host's read-back, not what was typed into the box.
  await expect(row).toContainText(editedText);
  await expect(row).not.toContainText(toneText);
});
