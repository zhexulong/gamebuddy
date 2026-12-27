import { join } from "node:path";
import { expect, test } from "./frontend-coverage";
import { draft, jsonOk, root, token } from "./composed-reference-game-fixtures";

test("pending/awaiting rows stay aligned with message-list reading column and use calm shimmer without flashing avatar", async ({
  page,
}) => {
  const shotDir = process.env.PENDING_ALIGN_SHOT_DIR;
  const composedRoot = {
    ...root,
    chat: {
      ...root.chat,
      chat: {
        ...root.chat.chat,
        title: "Alignment Check",
        transcript: [
          {
            handle: Buffer.alloc(32, 1).toString("base64url"),
            role: "companion" as const,
            text: "醒了？外面风挺凉快，今天想出去转转，还是在院子里待着？",
            locale: "und" as const,
            order: 0,
            revision: 1,
          },
          {
            handle: Buffer.alloc(32, 2).toString("base64url"),
            role: "player" as const,
            text: "你好",
            locale: "und" as const,
            order: 1,
            revision: 1,
          },
        ],
        turn: {
          handle: Buffer.alloc(32, 9).toString("base64url"),
          state: "running" as const,
          projectionRevision: 2,
          canCancel: true,
        },
      },
    },
  };

  await page.route("**/api/composed-reference-game/v1/bootstrap", (route) => route.fulfill(jsonOk(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/state", (route) => route.fulfill(jsonOk(composedRoot)));
  await page.route("**/api/composed-reference-game/v1/game/stardew/cabins", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, choices: [] })),
  );
  await page.route("**/api/tavern/v1/draft", (route) => route.fulfill(jsonOk({ ...draft, text: "" })));
  await page.route("**/api/tavern/v1/settings/connection", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 1, active: null, connections: [] })),
  );
  await page.route("**/api/tavern/v1/settings/profiles", (route) =>
    route.fulfill(jsonOk({ apiVersion: 1, revision: 1, active: null, profiles: [] })),
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/#profile=composed-reference-game&boot=${token}`);
  await expect(page.getByTestId("chat-surface")).toBeVisible();
  const waitingRow = page.getByTestId("companion-awaiting-reply");
  await expect(waitingRow).toBeVisible();

  const layout = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".message-list")!;
    const pending = document.querySelector<HTMLElement>('[data-testid="companion-awaiting-reply"]')!;
    const listAvatar = list.querySelector<HTMLElement>(".avatar-small")!;
    const pendingAvatar = pending.querySelector<HTMLElement>(".avatar-small")!;
    const waitText = pending.querySelector<HTMLElement>(".message-waiting")!;
    const listRect = list.getBoundingClientRect();
    const pendingRect = pending.getBoundingClientRect();
    const listAvatarRect = listAvatar.getBoundingClientRect();
    const pendingAvatarRect = pendingAvatar.getBoundingClientRect();
    const pendingStyle = getComputedStyle(pending);
    const waitStyle = getComputedStyle(waitText);
    return {
      containerLeftDelta: Math.abs(Math.round(listRect.left - pendingRect.left)),
      containerWidthDelta: Math.abs(Math.round(listRect.width - pendingRect.width)),
      avatarLeftDelta: Math.abs(Math.round(listAvatarRect.left - pendingAvatarRect.left)),
      pendingIterationCount: pendingStyle.animationIterationCount,
      waitAnimationName: waitStyle.animationName,
    };
  });
  expect(layout.containerLeftDelta, "waiting row container must share exact left edge with message-list").toBe(0);
  expect(layout.containerWidthDelta, "waiting row container must share exact width with message-list").toBe(0);
  expect(layout.avatarLeftDelta, "waiting avatar must line up vertically with companion reply avatars").toBe(0);
  expect(layout.pendingIterationCount, "whole pending row must not loop-fade the avatar").not.toBe("infinite");
  expect(layout.waitAnimationName, "status word uses calm shimmer").toBe("companion-wait-shimmer");

  if (shotDir) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shotDir, "waiting-aligned-1440.png") });
    await page.setViewportSize({ width: 400, height: 800 });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(shotDir, "waiting-aligned-400.png") });
  }
});
